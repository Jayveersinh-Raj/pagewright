"""PDF reading, rendering and export. All coordinates are points from the top-left
of the page as the user sees it (page rotation is baked in on import)."""
import html
import math
import os
import re

import pymupdf as fitz

from . import fonts

fitz.TOOLS.set_subset_fontnames(True)
fitz.TOOLS.mupdf_display_errors(False)

WIDGET_TYPES = {
    fitz.PDF_WIDGET_TYPE_TEXT: "text",
    fitz.PDF_WIDGET_TYPE_CHECKBOX: "checkbox",
    fitz.PDF_WIDGET_TYPE_RADIOBUTTON: "radio",
    fitz.PDF_WIDGET_TYPE_COMBOBOX: "dropdown",
    fitz.PDF_WIDGET_TYPE_LISTBOX: "list",
    fitz.PDF_WIDGET_TYPE_SIGNATURE: "signature",
    fitz.PDF_WIDGET_TYPE_BUTTON: "button",
}


class NeedsPassword(Exception):
    pass


def rgb(value):
    """'#rrggbb' -> (r, g, b) floats; empty or 'none' -> None."""
    if not value or value == "none":
        return None
    v = value.lstrip("#")
    return tuple(int(v[i:i + 2], 16) / 255 for i in (0, 2, 4))


def import_pdf(data, password, dest):
    """Normalise an uploaded PDF (decrypt, bake rotation) and save it to `dest`."""
    doc = fitz.open(stream=data, filetype="pdf")
    encrypted = bool(doc.needs_pass)
    if encrypted and not doc.authenticate(password or ""):
        raise NeedsPassword()
    if len(doc) == 0:
        raise ValueError("This PDF has no pages.")
    for page in doc:
        if page.rotation:
            page.remove_rotation()
    doc.save(dest, encryption=fitz.PDF_ENCRYPT_NONE, garbage=1)
    sizes = [{"w": round(p.rect.width, 2), "h": round(p.rect.height, 2)} for p in doc]
    return {"pages": sizes, "encrypted": encrypted, "attachments": doc.embfile_names()}


def _remove_image(doc, page, xref):
    """Remove one image from one page, leaving other pages that share it alone."""
    names = [i[7] for i in page.get_images(full=True) if i[0] == xref and i[9] == 0]
    if not names:
        page.delete_image(xref)  # nested in a form: can only be blanked everywhere
        return
    page.clean_contents()
    names = [i[7] for i in page.get_images(full=True) if i[0] == xref and i[9] == 0]
    body = page.read_contents()
    for name in names:
        body = re.sub(rb"/" + re.escape(name.encode()) + rb"\s+Do\b", b"", body)
    contents = page.get_contents()
    doc.update_stream(contents[0], body)
    for extra in contents[1:]:
        doc.update_stream(extra, b" ")


def _redact(page, rects, fill=False, **modes):
    """Apply redactions, restoring links that MuPDF drops when they overlap."""
    before = page.get_links()
    for r in rects:
        page.add_redact_annot(fitz.Rect(r), fill=fill, cross_out=False)
    page.apply_redactions(**modes)
    left = {l.get("xref") for l in page.get_links()}
    for link in before:
        if link.get("xref") not in left and link["kind"] in (fitz.LINK_URI, fitz.LINK_GOTO):
            link.pop("xref", None)
            link.pop("id", None)
            page.insert_link(link)


def prepare(doc, index, rot=0, erase=(), erase_images=(), del_annots=(), erase_art=()):
    """Rotate a page and strip the text, images and shapes the user has edited or removed."""
    page = doc[index]
    if rot % 360:
        page.set_rotation(rot % 360)
        page.remove_rotation()
        page = doc.reload_page(page)
    if del_annots:  # numbered as in page_info
        for xref in [a.xref for i, a in enumerate(page.annots()) if i in set(del_annots)]:
            page.delete_annot(page.load_annot(xref))
    for xref in erase_images:
        _remove_image(doc, page, int(xref))
    if erase_art:
        _redact(page, [_grow(r) for r in erase_art], images=fitz.PDF_REDACT_IMAGE_NONE,
                graphics=fitz.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED, text=fitz.PDF_REDACT_TEXT_NONE)
    if erase:
        _redact(page, erase, images=fitz.PDF_REDACT_IMAGE_NONE,
                graphics=fitz.PDF_REDACT_LINE_ART_NONE, text=fitz.PDF_REDACT_TEXT_REMOVE)
    return page


def render(doc, index, scale, rot=0, erase=(), erase_images=(), del_annots=(), erase_art=()):
    page = prepare(doc, index, rot, erase, erase_images, del_annots, erase_art)
    # The editor shows live inputs for these, so leave their printed look out.
    live = [w.xref for w in page.widgets() if WIDGET_TYPES.get(w.field_type) not in ("signature", "button", None)]
    if live:
        for xref in live:
            doc.xref_set_key(xref, "F", "2")
        page = doc.reload_page(page)
    limit = math.sqrt(40e6 / max(1, page.rect.width * page.rect.height))
    s = min(scale, limit)
    return page.get_pixmap(matrix=fitz.Matrix(s, s), alpha=False).tobytes("png")


def page_info(doc, index, rot=0):
    page = prepare(doc, index, rot)
    xrefs = fonts.font_xrefs(page)
    runs = []
    # Drawing order, so the editor knows which text is printed on top of a shape or image.
    order = {(round(c[2][0], 1), round(c[2][1], 1)): t["seqno"] for t in page.get_texttrace() for c in t["chars"]}
    flags = fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES & ~fitz.TEXT_PRESERVE_LIGATURES
    for block in page.get_text("rawdict", flags=flags)["blocks"]:
        for line in block.get("lines", []):
            if abs(line["dir"][0] - 1) > 0.001:
                continue  # sideways text is displayed but not editable in place
            prev, gap, gap_width = None, "", 0
            for s in line["spans"]:
                s["text"] = "".join(c["c"] for c in s["chars"])
                # Widths of letters and of spaces, without any extra spacing between them.
                ink = sum(c["bbox"][2] - c["bbox"][0] for c in s["chars"] if c["c"].strip())
                blank = sum(c["bbox"][2] - c["bbox"][0] for c in s["chars"] if not c["c"].strip())
                if s.get("alpha", 255) == 0:
                    continue
                style = (s["font"], round(s["size"], 1), s["color"])
                if not s["text"].strip():
                    # Some programs set spaces in another font; that must not split a line.
                    if prev:
                        gap, gap_width = gap + s["text"], gap_width + blank
                    continue
                reach = s["size"] * 0.6 * (1 + len(gap))
                if prev and prev["_style"] == style and s["bbox"][0] - prev["box"][2] < reach:
                    prev["t"] += gap + s["text"]
                    prev["ink"] += ink
                    prev["blank"] += gap_width + blank
                    prev["box"][2] = s["bbox"][2]
                    gap, gap_width = "", 0
                    continue
                gap, gap_width = "", 0
                font = s["font"]
                prev = {
                    "_style": style, "t": s["text"], "ink": ink, "blank": blank,
                    "x": s["chars"][0]["origin"][0], "y": s["chars"][0]["origin"][1],
                    "box": list(s["bbox"]), "size": round(s["size"], 2), "color": "#%06x" % s["color"],
                    "bold": fonts.is_bold(font, s["flags"]), "italic": fonts.is_italic(font, s["flags"]),
                    "family": fonts.guess_family(font, s["flags"]), "fx": xrefs.get(font),
                }
                runs.append(prev)
    for r in runs:
        del r["_style"]
        x0, _, x1, _ = r["box"]
        # A thin band through the letters: enough to remove them, too thin to
        # touch the lines above and below.
        pad = min(0.5, (x1 - x0) / 4)
        r["strip"] = [round(v, 2) for v in
                      (x0 + pad, r["y"] - r["size"] * 0.30, x1 - pad, r["y"] - r["size"] * 0.18)]
        r["box"] = [round(v, 2) for v in r["box"]]
        r["ink"], r["blank"] = round(r["ink"], 2), round(r["blank"], 2)
        r["z"] = order.get((round(r["x"], 1), round(r["y"], 1)), -1)
        r["x"], r["y"] = round(r["x"], 2), round(r["y"], 2)

    images = []
    painted = [(n, box) for n, (kind, box, *_) in enumerate(page.get_bboxlog()) if "image" in kind]
    for im in page.get_image_info(xrefs=True):
        box = fitz.Rect(im["bbox"]) & page.rect
        if im["xref"] and not box.is_empty and box.width > 4 and box.height > 4:
            z = max((n for n, b in painted if max(abs(p - q) for p, q in zip(b, im["bbox"])) < 1), default=0)
            images.append({"xref": im["xref"], "box": [round(v, 2) for v in im["bbox"]], "z": z})

    links = []
    for l in page.get_links():
        item = {"box": [round(v, 2) for v in l["from"]]}
        if l["kind"] == fitz.LINK_URI:
            item["url"] = l["uri"]
        elif l["kind"] in (fitz.LINK_GOTO, fitz.LINK_NAMED) and l.get("page", -1) >= 0:
            item["page"] = l["page"]
        else:
            continue
        links.append(item)

    return {
        "w": round(page.rect.width, 2), "h": round(page.rect.height, 2), "runs": runs, "images": images,
        "art": _art_boxes(page), "links": links, "widgets": [_widget_info(i, w) for i, w in enumerate(page.widgets())],
        "words": [[round(v, 1) for v in w[:4]] + [w[5] * 10000 + w[6]] for w in page.get_text("words")],
        "annots": [{"i": i, "type": a.type[1], "box": [round(v, 2) for v in a.rect],
                    "text": a.info.get("content", "")}
                   for i, a in enumerate(page.annots()) if a.type[1] not in ("Popup", "Widget", "Link")],
    }


def _grow(box):
    return fitz.Rect(box) + (-0.5, -0.5, 0.5, 0.5)


def _drawings(page):
    """Vector shapes on a page with the box each really covers, line thickness included."""
    out = []
    for g in page.get_drawings():
        if g["type"] not in ("f", "s", "fs"):
            continue
        pad = (g.get("width") or 0) / 2 if "s" in g["type"] else 0
        r = g["rect"]
        out.append((fitz.Rect(r.x0 - pad, r.y0 - pad, r.x1 + pad, r.y1 + pad), g))
    return out


def _art_boxes(page):
    """Clickable boxes for the shapes on a page, largest first."""
    limit = page.rect.width * page.rect.height * 0.5
    found = []
    for box, g in _drawings(page):
        if box.width * box.height > limit or not box.intersects(page.rect):
            continue
        # Text turned into outlines: many small curves in a short, wide strip.
        letters = "f" in g["type"] and len(g["items"]) >= 40 and box.width > 3 * box.height and box.height < 80
        last = found[-1] if found else None
        if last and max(abs(a - b) for a, b in zip(last["r"], box)) < 1:
            last["r"] |= box  # the fill and outline of one shape
            last["z"] = g["seqno"]
            last["hollow"] = last["hollow"] and g["type"] == "s"
        elif (letters and last and last["letters"] and last["fill"] == g.get("fill")
              and abs(last["r"].y0 - box.y0) < box.height * 0.3 and abs(last["r"].y1 - box.y1) < box.height * 0.3
              and -1 < box.x0 - last["r"].x1 < box.height * 1.5):
            last["r"] |= box  # the next words on the same outlined line
            last["z"] = g["seqno"]
        else:
            found.append({"r": box, "letters": letters, "hollow": g["type"] == "s", "fill": g.get("fill"),
                          "z": g["seqno"]})
    found = found[:1500]
    found.sort(key=lambda f: -f["r"].width * f["r"].height)
    return [{"box": [round(v, 2) for v in f["r"]], "letters": f["letters"], "hollow": f["hollow"],
             "z": f["z"]} for f in found]


def _hex(color):
    return None if color is None else "#%02x%02x%02x" % tuple(round(v * 255) for v in color)


def lift_art(doc, index, rot, box, erased=()):
    """The shapes inside a box as editable parts, measured from its corner."""
    page = prepare(doc, index, rot, erase_art=erased)
    area = _grow(box)
    parts = []
    for r, g in _drawings(page):
        if not (area.x0 <= r.x0 and area.y0 <= r.y0 and r.x1 <= area.x1 and r.y1 <= area.y1):
            continue
        ops = []
        for kind, *pts in g["items"]:
            if kind == "re":
                kind, pts = "q", [pts[0].tl, pts[0].tr, pts[0].br, pts[0].bl]
            elif kind == "qu":
                kind, pts = "q", [pts[0].ul, pts[0].ur, pts[0].lr, pts[0].ll]
            ops.append([kind] + [round(v, 3) for p in pts for v in (p[0] - box[0], p[1] - box[1])])
        line = "s" in g["type"]
        opacity = [v for v in (g.get("fill_opacity"), g.get("stroke_opacity")) if v is not None]
        parts.append({"ops": ops, "fill": _hex(g.get("fill")) if "f" in g["type"] else None,
                      "stroke": _hex(g.get("color")) if line else None, "width": (g.get("width") or 0.5) if line else 0,
                      "opacity": min(opacity, default=1), "evenodd": bool(g.get("even_odd")),
                      "close": bool(g.get("closePath")) or all(o[0] == "q" for o in ops)})
    if not parts:
        raise ValueError("That shape could not be picked up.")
    return parts


def _widget_info(i, w):
    kind = WIDGET_TYPES.get(w.field_type, "button")
    info = {"i": i, "kind": kind, "name": w.field_name or "", "box": [round(v, 2) for v in w.rect],
            "value": w.field_value if isinstance(w.field_value, str) else "",
            "size": w.text_fontsize or 0, "readonly": bool((w.field_flags or 0) & 1)}
    if kind in ("checkbox", "radio"):
        info["value"] = str(w.on_state())
        state = w.parent.parent.xref_get_key(w.xref, "AS")[1].lstrip("/")
        info["checked"] = state not in ("Off", "null", "")
    if kind in ("dropdown", "list"):
        info["options"] = [c if isinstance(c, str) else c[1] for c in (w.choice_values or [])]
    if kind == "text":
        info["multiline"] = bool(w.field_flags & fitz.PDF_TX_FIELD_IS_MULTILINE)
        info["max"] = w.text_maxlen or 0
    return info


def grab_images(doc, index, rot, xrefs, box):
    """Images stacked in the same place, combined into one PNG."""
    layers = [grab_image(doc, index, 0 if n else rot, x, box) for n, x in enumerate(xrefs)]
    if len(layers) == 1:
        return layers[0]
    first = fitz.Pixmap(layers[0])
    tmp = fitz.open()
    pg = tmp.new_page(width=first.width, height=first.height)
    for data in layers:
        pg.insert_image(pg.rect, stream=data, keep_proportion=False)
    return pg.get_pixmap(alpha=True).tobytes("png")


def grab_image(doc, index, rot, xref, box):
    """An existing page image as PNG bytes, looking as it does on the page."""
    page = prepare(doc, index, rot)
    info = next((i for i in page.get_image_info(xrefs=True) if i["xref"] == xref
                 and max(abs(a - b) for a, b in zip(i["bbox"], box)) < 1), None)
    if not info:
        raise ValueError("That image could not be found on the page.")
    a, b, c, d, *_ = info["transform"]
    if abs(b) < 0.01 and abs(c) < 0.01 and a > 0 and d > 0:
        smask = doc.extract_image(xref).get("smask", 0)
        pix = fitz.Pixmap(doc, xref)
        if pix.colorspace and pix.colorspace.n != 3:
            pix = fitz.Pixmap(fitz.csRGB, pix)
        if smask and not pix.alpha:
            mask = fitz.Pixmap(doc, smask)
            if (mask.width, mask.height) == (pix.width, pix.height):
                pix = fitz.Pixmap(pix, mask)
        if pix.colorspace:  # stencil masks have none: use the rendered look below
            return pix.tobytes("png")
    return page.get_pixmap(matrix=fitz.Matrix(3, 3), clip=fitz.Rect(info["bbox"]), alpha=False).tobytes("png")


# ---------------------------------------------------------------- export

class Exporter:
    def __init__(self, open_doc, asset_bytes, embedded_font):
        self.open_doc = open_doc            # doc id -> a fresh fitz.Document
        self.asset_bytes = asset_bytes      # asset id -> bytes
        self.embedded_font = embedded_font  # (doc id, xref) -> (bytes, chars) or None

    def run(self, spec):
        pages = spec["pages"]
        if not pages:
            raise ValueError("The document has no pages left to save.")
        doc = self._assemble(pages)
        position = {p["uid"]: i for i, p in enumerate(pages)}
        for i, p in enumerate(pages):
            self._edit_page(doc, i, p)
        for i, p in enumerate(pages):  # after every page exists, so targets resolve
            if p.get("links") is not None:
                self._write_links(doc[i], p["links"], position)
        self._attachments(doc, spec.get("attachments") or {})
        if spec.get("flatten"):
            doc.bake(annots=False, widgets=True)
        # Unused objects (such as text that was edited out) always go. Merging duplicates
        # as well saves space but takes far too long on documents with many objects.
        return doc.tobytes(garbage=3 if doc.xref_length() < 4000 else 1, deflate=True)

    def _assemble(self, pages):
        """Build the page sequence, keeping the first source document's structure."""
        main = next((p["src"] for p in pages if p.get("src")), None)
        doc = self.open_doc(main) if main else fitz.open()
        others, order, used = {}, [], set()
        for p in pages:
            p["_native"] = p.get("src") == main and main is not None and p["index"] not in used
            if p["_native"]:
                used.add(p["index"])
                order.append(p["index"])
        if main and order != list(range(len(doc))):
            doc.select(order)
        for i, p in enumerate(pages):
            if p["_native"]:
                continue
            if p.get("src"):
                src = others.get(p["src"]) or others.setdefault(p["src"], self.open_doc(p["src"]))
                at = i if i < len(doc) else -1
                doc.insert_pdf(src, from_page=p["index"], to_page=p["index"], start_at=at)
            else:
                doc.new_page(i if i < len(doc) else -1, width=p["w"], height=p["h"])
        return doc

    def _edit_page(self, doc, i, p):
        objects = p.get("objects") or []
        if not (objects or p.get("rot") or p.get("erase") or p.get("eraseImages") or p.get("eraseArt")
                or p.get("delAnnots") or p.get("widgets")):
            return
        erase_images = list(p.get("eraseImages") or [])
        if erase_images and not p["_native"]:
            erase_images = self._translate_images(doc, i, p, erase_images)
        page = prepare(doc, i, p.get("rot", 0), p.get("erase") or (), erase_images, p.get("delAnnots") or (),
                       p.get("eraseArt") or ())
        self._existing_widgets(page, p.get("widgets") or {})
        covers = [o for o in objects if o["type"] == "whiteout" and o.get("redact")]
        for o in covers:
            _redact(page, [_box(o)], fill=rgb(o["color"]) or (1, 1, 1), images=fitz.PDF_REDACT_IMAGE_PIXELS,
                    graphics=fitz.PDF_REDACT_LINE_ART_NONE, text=fitz.PDF_REDACT_TEXT_REMOVE)
        if objects and not page.is_wrapped:
            page.wrap_contents()
        for o in objects:
            getattr(self, "_draw_" + o["type"])(page, o)

    def _translate_images(self, doc, i, p, xrefs):
        """Image numbers change when a page is copied between files; match by position."""
        src = self.open_doc(p["src"])
        a = src[p["index"]].get_image_info(xrefs=True)
        b = doc[i].get_image_info(xrefs=True)
        return [y["xref"] for x, y in zip(a, b) if x["xref"] in xrefs and y["xref"]]

    # existing form fields ------------------------------------------------
    def _existing_widgets(self, page, edits):
        doomed = []
        for i, w in enumerate(page.widgets()):
            e = edits.get(str(i))
            if not e:
                continue
            if e.get("deleted"):
                doomed.append(w.xref)
                continue
            if "box" in e:
                w.rect = fitz.Rect(e["box"])
            if "checked" in e:
                w.field_value = bool(e["checked"])
            elif "value" in e:
                w.field_value = e["value"]
            w.update()
            if e.get("name"):
                self._rename_field(page.parent, w.xref, e["name"])
            if "checked" in e:
                state = str(w.on_state()) if e["checked"] else "Off"
                page.parent.xref_set_key(w.xref, "AS", "/" + state)
                self._set_group_value(page.parent, w.xref, state, e["checked"])
        for xref in doomed:
            for w in page.widgets():
                if w.xref == xref:
                    page.delete_widget(w)
                    break

    @staticmethod
    def _rename_field(doc, xref, name):
        """The name sits on the field object, which may be the widget's parent."""
        if doc.xref_get_key(xref, "T")[0] == "null":
            kind, parent = doc.xref_get_key(xref, "Parent")
            if kind == "xref":
                xref = int(parent.split()[0])
        doc.xref_set_key(xref, "T", fitz.get_pdf_str(name))

    @staticmethod
    def _set_group_value(doc, xref, state, checked):
        kind, parent = doc.xref_get_key(xref, "Parent")
        holder = int(parent.split()[0]) if kind == "xref" else xref
        if checked:
            doc.xref_set_key(holder, "V", "/" + state)
        elif holder == xref:
            doc.xref_set_key(holder, "V", "/Off")

    # links and attachments -----------------------------------------------
    @staticmethod
    def _write_links(page, links, position):
        for l in page.get_links():
            if l["kind"] in (fitz.LINK_URI, fitz.LINK_GOTO, fitz.LINK_NAMED):
                page.delete_link(l)
        for l in links:
            box = fitz.Rect(l["x"], l["y"], l["x"] + l["w"], l["y"] + l["h"])
            if l.get("url"):
                page.insert_link({"kind": fitz.LINK_URI, "from": box, "uri": l["url"]})
            elif l.get("target") in position:
                page.insert_link({"kind": fitz.LINK_GOTO, "from": box, "page": position[l["target"]],
                                  "to": fitz.Point(0, 0)})

    def _attachments(self, doc, spec):
        for name in spec.get("remove") or []:
            if name in doc.embfile_names():
                doc.embfile_del(name)
        for a in spec.get("add") or []:
            name, n = a["name"], 1
            while name in doc.embfile_names():
                n += 1
                stem, ext = os.path.splitext(a["name"])
                name = f"{stem} ({n}){ext}"
            doc.embfile_add(name, self.asset_bytes(a["asset"]), filename=name)

    # new content -----------------------------------------------------------
    def _placed(self, page, o, draw):
        """Call draw(page, dx, dy); objects turned with their page go through a stamp."""
        rot = o.get("rot", 0) % 360
        if not rot:
            draw(page, o["x"], o["y"])
            return
        tmp = fitz.open()
        w, h = max(o["w"], 1), max(o["h"], 1)
        draw(tmp.new_page(width=w, height=h), 0, 0)
        cx, cy = o["x"] + o["w"] / 2, o["y"] + o["h"] / 2
        if rot in (90, 270):
            w, h = h, w
        page.show_pdf_page(fitz.Rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), tmp, 0,
                           rotate=-rot, keep_proportion=False)

    def _draw_text(self, page, o):
        lines = [l for l in o["lines"] if l["t"].strip()]
        text = "".join(l["t"] for l in lines)
        if not text:
            return
        font = None
        if o.get("fx"):
            built = self.embedded_font(o["fx"]["src"], o["fx"]["xref"])
            if built and set(text) <= set(built[1]) | {" "}:
                font = fitz.Font(fontbuffer=built[0])
        if font is None:
            font = fonts.system_font(o["family"], o.get("bold"), o.get("italic"), text)
        color = rgb(o["color"]) or (0, 0, 0)
        plain = not fonts.needs_shaping(text) and all(font.has_glyph(ord(c)) for c in text if c != " ")

        def draw(pg, dx, dy):
            if plain:
                stretch, spacing, word = o.get("sx") or 1, o.get("ls") or 0, o.get("ws") or 0
                for l in lines:
                    start = fitz.Point(dx + l["x"], dy + l["y"])
                    tw = fitz.TextWriter(pg.rect)
                    x = start.x
                    for piece in l["t"] if spacing or word else [l["t"]]:
                        tw.append((x, start.y), piece, font=font, fontsize=o["size"])
                        x += font.text_length(piece, o["size"]) + (spacing + (word if piece == " " else 0)) / stretch
                    tw.write_text(pg, color=color, morph=None if stretch == 1 else (start, fitz.Matrix(stretch, 1)))
            else:
                for l in lines:
                    _shaped_line(pg, dx + l["x"], dy + l["y"], l["t"], o)

        self._placed(page, o, draw)

    def _draw_image(self, page, o):
        data = self.asset_bytes(o["asset"])
        self._placed(page, o, lambda pg, dx, dy: pg.insert_image(
            fitz.Rect(dx, dy, dx + o["w"], dy + o["h"]), stream=data, keep_proportion=False))

    def _draw_art(self, page, o):
        kx, ky = o["w"] / (o["vw"] or 1), o["h"] / (o["vh"] or 1)

        def draw(pg, dx, dy):
            for part in o["parts"]:
                s = pg.new_shape()
                for kind, *v in part["ops"]:
                    pts = [fitz.Point(dx + v[i] * kx, dy + v[i + 1] * ky) for i in range(0, len(v), 2)]
                    if kind == "l":
                        s.draw_line(*pts)
                    elif kind == "c":
                        s.draw_bezier(*pts)
                    else:
                        s.draw_polyline(pts + pts[:1])
                s.finish(color=rgb(part["stroke"]), fill=rgb(part["fill"]), width=part["width"],
                         even_odd=part["evenodd"], closePath=part["close"],
                         fill_opacity=part["opacity"], stroke_opacity=part["opacity"])
                s.commit()

        self._placed(page, o, draw)

    def _draw_whiteout(self, page, o):
        if not o.get("redact"):
            page.draw_rect(_box(o), color=None, fill=rgb(o["color"]) or (1, 1, 1), width=0)

    def _draw_rect(self, page, o):
        self._shape(page, o, lambda s: s.draw_rect(_box(o)))

    def _draw_ellipse(self, page, o):
        self._shape(page, o, lambda s: s.draw_oval(_box(o)))

    @staticmethod
    def _shape(page, o, path):
        stroke, fill = rgb(o.get("stroke")), rgb(o.get("fill"))
        if not o.get("width"):
            stroke = None
        if stroke is None and fill is None:
            return
        s = page.new_shape()
        path(s)
        s.finish(color=stroke, fill=fill, width=o["width"] if stroke else 0,
                 stroke_opacity=o.get("opacity", 1), fill_opacity=o.get("opacity", 1))
        s.commit()

    @staticmethod
    def _polyline(page, points, color, width, opacity=1.0):
        pts = [fitz.Point(*pt) for pt in points]
        if len(pts) == 1:
            pts.append(pts[0] + (0.01, 0))
        s = page.new_shape()
        s.draw_polyline(pts)
        s.finish(color=color, width=width, lineCap=1, lineJoin=1, closePath=False, stroke_opacity=opacity)
        s.commit()

    def _draw_line(self, page, o):
        (x1, y1), (x2, y2) = o["points"]
        color, width = rgb(o["stroke"]) or (0, 0, 0), o["width"]
        self._polyline(page, [(x1, y1), (x2, y2)], color, width)
        if o.get("arrow"):
            size, a = 6 + width * 2.5, math.atan2(y2 - y1, x2 - x1)
            wings = [(x2 - size * math.cos(a + d), y2 - size * math.sin(a + d)) for d in (0.5, -0.5)]
            self._polyline(page, [wings[0], (x2, y2), wings[1]], color, width)

    def _draw_ink(self, page, o):
        self._polyline(page, o["points"], rgb(o["stroke"]) or (0, 0, 0), o["width"], o.get("opacity", 1))

    def _draw_symbol(self, page, o):
        x, y, w, h, color = o["x"], o["y"], o["w"], o["h"], rgb(o["color"]) or (0, 0, 0)
        at = lambda u, v: (x + u * w, y + v * h)
        if o["symbol"] == "dot":
            page.draw_oval(fitz.Rect(*at(.2, .2), *at(.8, .8)), color=None, fill=color, width=0)
        elif o["symbol"] == "check":
            self._polyline(page, [at(.12, .55), at(.4, .84), at(.9, .16)], color, w * .12)
        else:
            self._polyline(page, [at(.15, .15), at(.85, .85)], color, w * .12)
            self._polyline(page, [at(.85, .15), at(.15, .85)], color, w * .12)

    def _draw_markup(self, page, o):
        quads = [fitz.Rect(r).quad for r in o["rects"]]
        if not quads:
            return
        add = {"highlight": page.add_highlight_annot, "underline": page.add_underline_annot,
               "strike": page.add_strikeout_annot}[o["style"]]
        a = add(quads)
        a.set_colors(stroke=rgb(o["color"]))
        a.update()

    def _draw_note(self, page, o):
        a = page.add_text_annot((o["x"], o["y"]), o.get("text", ""), icon="Comment")
        a.set_colors(stroke=(1, 0.8, 0.3))
        a.update()

    def _draw_field(self, page, o):
        if o["kind"] in ("radio", "signature"):
            _raw_field(page, o)
            return
        w = fitz.Widget()
        w.rect = _box(o)
        w.field_name = o["name"]
        w.border_color, w.border_width = (0.45, 0.5, 0.55), 0.75
        w.text_font, w.text_fontsize = "Helv", o.get("size", 0) or 0
        if o["kind"] == "checkbox":
            w.field_type = fitz.PDF_WIDGET_TYPE_CHECKBOX
            w.field_value = bool(o.get("checked"))
        elif o["kind"] == "dropdown":
            w.field_type = fitz.PDF_WIDGET_TYPE_COMBOBOX
            w.choice_values = [c for c in o.get("options") or [] if c] or ["Option 1"]
            w.field_value = o.get("value") if o.get("value") in w.choice_values else w.choice_values[0]
        else:
            w.field_type = fitz.PDF_WIDGET_TYPE_TEXT
            w.field_value = o.get("value") or ""
            if o["kind"] == "multiline":
                w.field_flags = fitz.PDF_TX_FIELD_IS_MULTILINE
        page.add_widget(w)


def _box(o):
    return fitz.Rect(o["x"], o["y"], o["x"] + o["w"], o["y"] + o["h"])


def _shaped_line(page, x, y, text, o):
    """Draw text needing shaping or fallback glyphs, with its baseline at (x, y)."""
    css = "*{margin:0;padding:0;font-size:%spx;color:%s;font-weight:%s;font-style:%s;" % (
        o["size"], o["color"], "bold" if o.get("bold") else "normal", "italic" if o.get("italic") else "normal")
    archive = None
    if os.path.exists(os.path.join(fonts.FONT_DIR, "Nirmala.ttc")):
        archive = fitz.Archive(fonts.FONT_DIR)
        css = "@font-face{font-family:nirmala;src:url(Nirmala.ttc);}" + css + "font-family:nirmala;"
    w, h = len(text) * o["size"] * 1.6 + 20, o["size"] * 3
    tmp = fitz.open()
    pg = tmp.new_page(width=w, height=h)
    pg.insert_htmlbox(pg.rect, "<p>%s</p>" % html.escape(text), css=css + "}", archive=archive)
    lines = [l for b in pg.get_text("dict")["blocks"] for l in b.get("lines", [])]
    if not lines:
        return
    ox, oy = lines[0]["spans"][0]["origin"]
    tmp.subset_fonts()
    page.show_pdf_page(fitz.Rect(x - ox, y - oy, x - ox + w, y - oy + h), tmp, 0)


def _raw_field(page, o):
    """Radio buttons and signature boxes, which PyMuPDF cannot create itself."""
    doc = page.parent
    r = _box(o) * page.transformation_matrix
    rect = "[%g %g %g %g]" % (r.x0, r.y0, r.x1, r.y1)
    root = doc.pdf_catalog()
    kind, val = doc.xref_get_key(root, "AcroForm")
    if kind == "xref":
        form = int(val.split()[0])
    else:
        form = doc.get_new_xref()
        doc.update_object(form, val if kind == "dict" else "<</Fields[]/DA(/Helv 0 Tf 0 g)>>")
        doc.xref_set_key(root, "AcroForm", f"{form} 0 R")

    def append(xref, key, ref):
        k, v = doc.xref_get_key(xref, key)
        if k == "xref":
            arr = int(v.split()[0])
            doc.update_object(arr, doc.xref_object(arr, compressed=True).rstrip()[:-1] + f" {ref} 0 R]")
        else:
            doc.xref_set_key(xref, key, (v.rstrip()[:-1] if k == "array" else "[") + f" {ref} 0 R]")

    name = fitz.get_pdf_str(o["name"])
    xref = doc.get_new_xref()
    if o["kind"] == "signature":
        doc.update_object(xref, f"<</Type/Annot/Subtype/Widget/FT/Sig/T{name}/F 4/Rect{rect}"
                                f"/P {page.xref} 0 R/MK<</BC[.45 .5 .55]>>/BS<</W .75/S/S>>>>")
        append(form, "Fields", xref)
        append(page.xref, "Annots", xref)
        return

    group = None  # radio buttons with the same name share one parent field
    k, v = doc.xref_get_key(form, "Fields")
    if k == "xref":
        v = doc.xref_object(int(v.split()[0]), compressed=True)
    for ref in re.findall(r"(\d+) 0 R", v or ""):
        if doc.xref_get_key(int(ref), "T")[1] == o["name"] and doc.xref_get_key(int(ref), "Kids")[0] == "array":
            group = int(ref)
    if group is None:
        group = doc.get_new_xref()
        doc.update_object(group, f"<</FT/Btn/Ff 49152/T{name}/V/Off/Kids[]>>")
        append(form, "Fields", group)
    state = re.sub(r"[^A-Za-z0-9_-]", "_", o.get("value") or "choice")

    w, h, k4 = o["w"], o["h"], 0.5523
    def circle(cx, cy, rx, ry):
        return (f"{cx+rx:g} {cy:g} m {cx+rx:g} {cy+ry*k4:g} {cx+rx*k4:g} {cy+ry:g} {cx:g} {cy+ry:g} c "
                f"{cx-rx*k4:g} {cy+ry:g} {cx-rx:g} {cy+ry*k4:g} {cx-rx:g} {cy:g} c "
                f"{cx-rx:g} {cy-ry*k4:g} {cx-rx*k4:g} {cy-ry:g} {cx:g} {cy-ry:g} c "
                f"{cx+rx*k4:g} {cy-ry:g} {cx+rx:g} {cy-ry*k4:g} {cx+rx:g} {cy:g} c ")
    ring = f"q .45 .5 .55 RG .75 w {circle(w/2, h/2, w/2-.6, h/2-.6)} s Q "
    dot = f"q 0 g {circle(w/2, h/2, w/4, h/4)} f Q"
    forms = []
    for body in (ring + dot, ring):
        fx = doc.get_new_xref()
        doc.update_object(fx, f"<</Type/XObject/Subtype/Form/BBox[0 0 {w:g} {h:g}]>>")
        doc.update_stream(fx, body.encode())
        forms.append(fx)
    on = bool(o.get("checked"))
    doc.update_object(xref, f"<</Type/Annot/Subtype/Widget/F 4/Rect{rect}/P {page.xref} 0 R/Parent {group} 0 R"
                            f"/AS/{state if on else 'Off'}/MK<</CA(l)>>"
                            f"/AP<</N<</{state} {forms[0]} 0 R/Off {forms[1]} 0 R>>>>>>")
    if on:
        doc.xref_set_key(group, "V", "/" + state)
    append(group, "Kids", xref)
    append(page.xref, "Annots", xref)
