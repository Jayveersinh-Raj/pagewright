"""Font handling: system faces for new text, rebuilt embedded faces for edited text."""
import io
import logging
import os
from collections import defaultdict
from functools import lru_cache, partial

import pymupdf as fitz
from fontTools import subset
from fontTools.fontBuilder import FontBuilder
from fontTools.misc.psCharStrings import T2WidthExtractor
from fontTools.ttLib import TTFont, newTable

logging.getLogger("fontTools").setLevel(logging.ERROR)

FONT_DIR = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")

# family -> (regular, bold, italic, bold italic) files, plus the base-14 stand-ins
# used when those files are missing (for example on another operating system).
EMBEDDED = ("ttf", "otf", "cff", "cid")  # font programs that can be rebuilt

FAMILIES = {
    "Arial": (("arial", "arialbd", "ariali", "arialbi"), ("helv", "hebo", "heit", "hebi")),
    "Times New Roman": (("times", "timesbd", "timesi", "timesbi"), ("tiro", "tibo", "tiit", "tibi")),
    "Courier New": (("cour", "courbd", "couri", "courbi"), ("cour", "cobo", "coit", "cobi")),
    "Georgia": (("georgia", "georgiab", "georgiai", "georgiaz"), ("tiro", "tibo", "tiit", "tibi")),
    "Verdana": (("verdana", "verdanab", "verdanai", "verdanaz"), ("helv", "hebo", "heit", "hebi")),
    "Calibri": (("calibri", "calibrib", "calibrii", "calibriz"), ("helv", "hebo", "heit", "hebi")),
    "Trebuchet MS": (("trebuc", "trebucbd", "trebucit", "trebucbi"), ("helv", "hebo", "heit", "hebi")),
}

# Scripts whose letters change shape or order; these need a real text shaper.
COMPLEX_RANGES = ((0x0590, 0x08FF), (0x0900, 0x0DFF), (0x0E00, 0x0FFF), (0x1000, 0x109F), (0x1780, 0x17FF))


def needs_shaping(text):
    return any(lo <= ord(c) <= hi for c in text for lo, hi in COMPLEX_RANGES)


def guess_family(name, flags):
    n = name.lower().replace(" ", "")
    for key, family in (
        ("georgia", "Georgia"), ("verdana", "Verdana"), ("calibri", "Calibri"), ("carlito", "Calibri"),
        ("trebuc", "Trebuchet MS"), ("cour", "Courier New"), ("mono", "Courier New"), ("consol", "Courier New"),
        ("arial", "Arial"), ("helv", "Arial"), ("times", "Times New Roman"), ("sans", "Arial"),
        ("serif", "Times New Roman"),
    ):
        if key in n:
            return family
    if flags & 8:
        return "Courier New"
    return "Times New Roman" if flags & 4 else "Arial"


def is_bold(name, flags):
    n = name.lower()
    return bool(flags & 16) or any(k in n for k in ("bold", "black", "heavy", "semibd"))


def is_italic(name, flags):
    n = name.lower()
    return bool(flags & 2) or "italic" in n or "oblique" in n


def system_font(family, bold, italic, text):
    """A fitz.Font holding just the glyphs `text` needs, so exports stay small."""
    files, base14 = FAMILIES.get(family, FAMILIES["Arial"])
    i = (1 if bold else 0) + (2 if italic else 0)
    path = os.path.join(FONT_DIR, files[i] + ".ttf")
    if not os.path.exists(path):
        return fitz.Font(base14[i])
    return fitz.Font(fontbuffer=_subset(path, "".join(sorted(set(text)))))


@lru_cache(maxsize=64)
def _subset(path, chars):
    opts = subset.Options()
    opts.layout_features = []
    opts.hinting = False
    opts.notdef_outline = True
    opts.name_IDs = [1, 2, 4, 6]
    opts.drop_tables += ["GSUB", "GPOS", "GDEF", "DSIG", "kern", "MERG", "meta"]
    font = subset.load_font(path, opts)
    s = subset.Subsetter(opts)
    s.populate(text=chars + " ")
    s.subset(font)
    out = io.BytesIO()
    font.save(out)
    font.close()
    return out.getvalue()


def _inner_names(doc, xref):
    """Names stored inside an embedded font, which can differ from the PDF's name for it."""
    cache = doc.__dict__.setdefault("_inner_names", {})
    if xref not in cache:
        names = set()
        data = doc.extract_font(xref)[3]
        try:
            names.add(fitz.Font(fontbuffer=data).name)
            names.update(str(n) for n in TTFont(io.BytesIO(data), lazy=True)["name"].names if n.nameID in (1, 4, 6))
        except Exception:
            pass  # bare CFF fonts and stripped subsets have no name table
        cache[xref] = names - {"", None}
    return cache[xref]


def font_xrefs(page):
    """Map font names used on a page to an embedded font file, skipping ambiguous names."""
    seen = defaultdict(set)
    for xref, ext, _type, base, *_ in page.get_fonts(full=True):
        if ext in EMBEDDED:
            seen[base].add(xref)
            for name in _inner_names(page.parent, xref):
                seen[name].add(xref)
    return {name: next(iter(x)) for name, x in seen.items() if len(x) == 1}


def rebuild_embedded(doc, xref, max_pages=80):
    """Turn an embedded (usually subset) font into one a browser will load.

    PDF subsets normally lack a character map, so it is recovered from the glyphs
    the document really draws. Returns (font bytes, usable characters) or None.
    """
    base, ext, _type, data = doc.extract_font(xref)
    if not data or ext not in EMBEDDED:
        return None
    gids, seen = {}, []
    for page in doc.pages(0, min(len(doc), max_pages)):
        names = font_xrefs(page)
        wanted = [n for n, x in names.items() if x == xref]
        if not wanted:
            continue
        for span in page.get_texttrace():
            if span["font"] in wanted:
                for uni, gid, *_ in span["chars"]:
                    if uni >= 32 and gid > 0 and uni != 0xFFFD:
                        gids.setdefault(uni, gid)
                if abs(span["dir"][0] - 1) < 0.001:
                    seen.append([(c[0], (c[3][2] - c[3][0]) / span["size"]) for c in span["chars"]])
    if not gids:
        return None
    # The numbers a PDF uses for letters are either positions in the font or codes of
    # the font's own, and files do not say which. The letter widths on the page do.
    builders = [_patch_sfnt] if ext in ("ttf", "otf") else [partial(_wrap_cff, by_code=True), partial(_wrap_cff, by_code=False)]
    for build in builders:
        try:
            out = io.BytesIO()
            build(data, gids).save(out)
            check = fitz.Font(fontbuffer=out.getvalue())
            chars = sorted(chr(u) for u in gids if check.has_glyph(u))
            if chars and _widths_agree(check, seen):
                return out.getvalue(), "".join(chars)
        except Exception:
            continue
    return None  # unusual font program: the caller uses a system lookalike instead


def _widths_agree(font, seen):
    """Whether letters in a rebuilt font are as wide as the page shows them to be."""
    good = total = 0
    for span in seen:
        ratios = [w / a for u, w in span if font.has_glyph(u) and (a := font.glyph_advance(u)) > 0]
        if not ratios:
            continue
        # Stretched text is fine as long as the whole piece is stretched alike.
        usual = sorted(ratios)[len(ratios) // 2] if len(ratios) >= 5 else 1
        total += len(ratios)
        good += sum(min(abs(r - 1), abs(r / usual - 1)) < 0.05 for r in ratios)
    return total > 0 and good / total > 0.9


def _finish(fb, cmap, ascent, descent):
    fb.setupCharacterMap(cmap)
    fb.setupNameTable({"familyName": "Embedded", "styleName": "Regular", "psName": "Embedded-Regular"})
    fb.setupOS2(sTypoAscender=ascent, sTypoDescender=descent, usWinAscent=ascent, usWinDescent=-descent)
    fb.setupPost(keepGlyphNames=False)
    return fb.font


def _patch_sfnt(data, gids):
    font = TTFont(io.BytesIO(data))
    order = font.getGlyphOrder()
    cmap = {u: order[g] for u, g in gids.items() if g < len(order)}
    for tag in ("cmap", "OS/2", "name", "post", "GSUB", "GPOS", "GDEF", "kern", "DSIG"):
        if tag in font:
            del font[tag]
    fb = FontBuilder(font=font)
    asc, desc = font["hhea"].ascent, font["hhea"].descent
    if asc <= 0 or desc >= 0:
        upm = font["head"].unitsPerEm
        asc, desc = int(upm * 0.9), -int(upm * 0.22)
        font["hhea"].ascent, font["hhea"].descent = asc, desc
    return _finish(fb, cmap, asc, desc)


def _wrap_cff(data, gids, by_code):
    fb = FontBuilder(1000, isTTF=False)
    fb.font.sfntVersion = "OTTO"  # marks the outlines as CFF
    table = newTable("CFF ")
    table.decompile(data, fb.font)
    top = table.cff.topDictIndex[0]
    order = list(top.charset)
    if order[0] != ".notdef" or (by_code and not hasattr(top, "ROS")):
        raise ValueError("unexpected glyph order")
    if by_code:
        names = {g: f"cid{g:05d}" for g in gids.values()}
        cmap = {u: names[g] for u, g in gids.items() if names[g] in top.CharStrings}
    else:
        cmap = {u: order[g] for u, g in gids.items() if g < len(order)}
    if hasattr(top, "ROS"):
        # Codes of the font's own would be applied a second time by PDF viewers, so
        # renumber the glyphs to match their positions.
        fresh = {name: f"cid{i:05d}" if i else name for i, name in enumerate(order)}
        cmap = {u: fresh[n] for u, n in cmap.items()}
        top.CharStrings.charStrings = {fresh[n]: v for n, v in top.CharStrings.charStrings.items()}
        order = list(fresh.values())
        top.charset = order
    fb.setupGlyphOrder(order)
    fb.font["CFF "] = table
    metrics = {}
    for name in order:
        cs, sel = top.CharStrings.getItemAndSelector(name)
        private = top.FDArray[sel].Private if sel is not None else top.Private
        cs.decompile()
        ex = T2WidthExtractor(getattr(private, "Subrs", []), table.cff.GlobalSubrs,
                              private.nominalWidthX, private.defaultWidthX)
        ex.execute(cs)
        metrics[name] = (int(ex.width), 0)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=900, descent=-220)
    return _finish(fb, cmap, 900, -220)
