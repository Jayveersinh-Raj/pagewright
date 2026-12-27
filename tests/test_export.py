"""Checks that each kind of edit really lands in the saved PDF.
Run from the project folder:  .venv\\Scripts\\python -m unittest discover tests"""
import sys
import tempfile
import unittest
from pathlib import Path

import pymupdf as fitz

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from pagewright import fonts, pdf_ops  # noqa: E402

RED = "#ff0000"


def png(color=(200, 30, 30), size=40):
    p = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, size, size))
    p.set_rect(p.irect, color)
    return p.tobytes("png")


def sample():
    d = fitz.open()
    p = d.new_page()
    font = fonts.system_font("Georgia", False, False, "Invoice number 1234 Second line sits close below")
    tw = fitz.TextWriter(p.rect)
    tw.append((72, 100), "Invoice number 1234", font=font, fontsize=14)
    tw.append((72, 114), "Second line sits close below", font=font, fontsize=14)
    tw.write_text(p)
    p.insert_text((72, 200), "Visit our site", fontname="helv", fontsize=12)
    p.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(72, 188, 150, 204), "uri": "https://example.com/a"})
    logo = p.insert_image(fitz.Rect(400, 60, 460, 120), stream=png())
    for kind, name, box in (("TEXT", "fullname", (72, 260, 260, 280)), ("CHECKBOX", "agree", (72, 300, 86, 314))):
        w = fitz.Widget()
        w.field_type = getattr(fitz, "PDF_WIDGET_TYPE_" + kind)
        w.field_name, w.rect = name, fitz.Rect(box)
        p.add_widget(w)
    p.add_text_annot((500, 300), "old comment")
    q = d.new_page()
    q.insert_text((72, 100), "Page two text", fontname="helv", fontsize=12)
    q.insert_image(fitz.Rect(400, 60, 460, 120), xref=logo)
    r = d.new_page()
    r.insert_text((72, 100), "Sideways source", fontname="helv", fontsize=12)
    r.set_rotation(90)
    d.embfile_add("readme.txt", b"hello")
    return d.tobytes()


class ExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.path = str(Path(cls.tmp.name) / "a.pdf")
        cls.meta = pdf_ops.import_pdf(sample(), None, cls.path)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def open(self, _id="a"):
        return fitz.open("pdf", Path(self.path).read_bytes())

    def info(self, n=0, rot=0):
        return pdf_ops.page_info(self.open(), n, rot)

    def export(self, pages, **spec):
        ex = pdf_ops.Exporter(self.open, lambda i: png(), lambda s, x: fonts.rebuild_embedded(self.open(), x))
        return fitz.open("pdf", ex.run({"pages": pages, **spec}))

    def page(self, index=0, **kw):
        s = self.meta["pages"][index]
        return {"uid": f"p{index}", "src": "a", "index": index, "rot": 0, "w": s["w"], "h": s["h"], "objects": [], **kw}

    def one(self, *objects, **kw):
        return self.export([self.page(objects=list(objects), **kw)])

    @staticmethod
    def text(t, x=100, y=400, **kw):
        return {"type": "text", "x": x, "y": y, "w": 100, "h": 20, "rot": 0, "size": 14, "family": "Arial", "color": RED,
                "lines": [{"t": t, "x": 0, "y": 13}], "fx": None, **kw}

    def test_import_keeps_everything(self):
        self.assertEqual(len(self.meta["pages"]), 3)
        self.assertGreater(self.meta["pages"][2]["w"], self.meta["pages"][2]["h"])
        self.assertEqual(self.meta["attachments"], ["readme.txt"])

    def test_info(self):
        i = self.info()
        self.assertEqual([r["t"] for r in i["runs"]], ["Invoice number 1234", "Second line sits close below", "Visit our site"])
        self.assertEqual(i["runs"][0]["family"], "Georgia")
        self.assertEqual({w["name"]: w["kind"] for w in i["widgets"]}, {"fullname": "text", "agree": "checkbox"})
        self.assertEqual(len(i["images"]), 1)
        self.assertEqual(i["links"][0]["url"], "https://example.com/a")
        self.assertEqual([a["text"] for a in i["annots"]], ["old comment"])

    def test_edit_existing_text_in_original_font(self):
        run = self.info()["runs"][0]
        built = fonts.rebuild_embedded(self.open(), run["fx"])
        self.assertIsNotNone(built)
        self.assertTrue(set("Invoice1234") <= set(built[1]))
        o = self.text("Invoice number 4321", run["x"], run["y"] - 13, color=run["color"], fx={"src": "a", "xref": run["fx"]})
        out = self.one(o, erase=[run["strip"]])[0]
        text = out.get_text()
        self.assertIn("Invoice number 4321", text)
        self.assertNotIn("1234", text)
        self.assertIn("Second line sits close below", text.replace("\xa0", " "))
        self.assertEqual(out.get_links()[0]["uri"], "https://example.com/a")
        span = next(s for b in out.get_text("dict")["blocks"] for l in b.get("lines", []) for s in l["spans"] if "4321" in s["text"])
        self.assertAlmostEqual(span["origin"][1], run["y"], delta=0.1)

    def test_cff_font_is_reused(self):
        d = fitz.open()
        p = d.new_page()
        tw = fitz.TextWriter(p.rect)
        tw.append((72, 100), "Compact font sample 2026", font=fitz.Font("tiro"), fontsize=16)
        tw.write_text(p)
        d.subset_fonts()
        d = fitz.open("pdf", d.tobytes(garbage=3))
        run = pdf_ops.page_info(d, 0)["runs"][0]
        blob, chars = fonts.rebuild_embedded(d, run["fx"])
        self.assertTrue(set("Compactfontsample2026") <= set(chars))
        self.assertAlmostEqual(fitz.Font(fontbuffer=blob).text_length("sample", 16), fitz.Font("tiro").text_length("sample", 16), delta=0.2)

    def test_stretch_and_spacing_survive(self):
        d = fitz.open()
        p = d.new_page()
        tw = fitz.TextWriter(p.rect)
        tw.append((72, 100), "Squeezed", font=fitz.Font("helv"), fontsize=20)
        tw.write_text(p, morph=(fitz.Point(72, 100), fitz.Matrix(0.8, 1)))
        run = pdf_ops.page_info(fitz.open("pdf", d.tobytes()), 0)["runs"][0]
        natural = fitz.Font("helv").text_length("Squeezed", run["size"])
        ratio = run["ink"] / natural  # the reported size is the geometric mean of width and height
        self.assertAlmostEqual(ratio ** 2, 0.8, delta=0.01)
        self.assertAlmostEqual(run["size"] / ratio, 20, delta=0.1)
        out = self.one(self.text("Wi de", sx=1.5, ls=3, ws=6, size=20))[0]
        box = [b for b in out.get_text("blocks") if "W" in b[4]][0]
        expected = fonts.system_font("Arial", False, False, "Wide").text_length("Wi de", 20) * 1.5 + 4 * 3 + 6
        self.assertAlmostEqual(box[2] - box[0], expected, delta=1)

    def test_new_text_scripts(self):
        out = self.one(self.text("Total £5 naïve"), self.text("₹500 नमस्ते", y=450))
        text = out[0].get_text()
        self.assertIn("Total £5 naïve", text)
        self.assertIn("₹500", text)
        self.assertLess(len(out.tobytes()), 600_000)
        band = out[0].get_pixmap(clip=fitz.Rect(100, 450, 260, 470))
        self.assertFalse(band.is_unicolor)

    def test_rotated_text_reads_down_the_page(self):
        out = self.one(self.text("Turned", rot=90))[0]
        dirs = [l["dir"] for b in out.get_text("dict")["blocks"] for l in b.get("lines", []) if l["spans"][0]["text"] == "Turned"]
        self.assertAlmostEqual(dirs[0][1], 1, places=3)

    def test_cover_deletes_only_when_asked(self):
        o = {"type": "whiteout", "x": 60, "y": 185, "w": 120, "h": 25, "color": "#ffffff"}
        self.assertIn("Visit", self.one({**o, "redact": False})[0].get_text())
        gone = self.one({**o, "redact": True})[0]
        self.assertNotIn("Visit", gone.get_text())
        self.assertIn("Invoice", gone.get_text())

    def test_images(self):
        xref = self.info()["images"][0]["xref"]
        self.assertTrue(pdf_ops.grab_image(self.open(), 0, 0, xref, self.info()["images"][0]["box"]).startswith(b"\x89PNG"))
        spot = fitz.Rect(410, 70, 450, 110)
        d = self.export([self.page(0, eraseImages=[xref]), self.page(1)])
        self.assertEqual(d[0].get_pixmap(clip=spot).pixel(5, 5), (255, 255, 255))
        self.assertNotEqual(d[1].get_pixmap(clip=spot).pixel(5, 5), (255, 255, 255))
        new = self.one({"type": "image", "x": 100, "y": 500, "w": 50, "h": 30, "rot": 0, "asset": "x"})
        self.assertNotEqual(new[0].get_pixmap(clip=fitz.Rect(110, 505, 140, 525)).pixel(5, 5), (255, 255, 255))

    def test_drawings(self):
        base = {"stroke": RED, "width": 2}
        out = self.one(
            {"type": "rect", "x": 50, "y": 500, "w": 40, "h": 40, "fill": "#00ff00", "opacity": .5, **base},
            {"type": "ellipse", "x": 100, "y": 500, "w": 40, "h": 40, "fill": "none", "opacity": 1, **base},
            {"type": "line", "points": [[150, 500], [190, 540]], "arrow": True, **base},
            {"type": "ink", "points": [[200, 500], [210, 520], [240, 510]], "opacity": .4, **base},
            {"type": "ink", "points": [[245, 500]], "opacity": 1, **base},
            *({"type": "symbol", "symbol": s, "x": 250 + 20 * i, "y": 500, "w": 14, "h": 14, "color": RED} for i, s in enumerate(("cross", "check", "dot"))))[0]
        for x in (50, 100, 150, 200, 250, 270, 290):
            self.assertFalse(out.get_pixmap(clip=fitz.Rect(x, 500, x + 18, 540)).is_unicolor, x)

    def shapes_doc(self):
        """A shape under text, outlined lettering, and a line whose spaces use another font."""
        d = fitz.open()
        p = d.new_page()
        p.draw_rect(fitz.Rect(100, 100, 300, 130), color=None, fill=(1, .3, 0))
        p.insert_text((110, 120), "On the bar", fontsize=12, color=(1, 1, 1))
        s = p.new_shape()
        for i in range(40):
            s.draw_polyline([(100 + 5 * i, 200), (103 + 5 * i, 200), (103 + 5 * i, 210), (100 + 5 * i, 200)])
        s.finish(color=None, fill=(1, 0, 0))
        s.commit()
        p.draw_rect(fitz.Rect(100, 300, 300, 340), color=(0, 0, 0), width=1)
        x = 100
        for word in ("Labour", " ", "Charges"):
            name = "helv" if word == " " else "hebo"
            p.insert_text((x, 400), word, fontname=name, fontsize=12)
            x += fitz.get_text_length(word, name, 12)
        return d.tobytes()

    def test_shapes_can_be_picked_up(self):
        data = self.shapes_doc()
        doc = lambda *_: fitz.open("pdf", data)
        info = pdf_ops.page_info(doc(), 0)
        self.assertIn("Labour Charges", [r["t"] for r in info["runs"]])
        self.assertEqual([(a["letters"], a["hollow"]) for a in info["art"]], [(False, True), (False, False), (True, False)])
        bar = info["art"][1]
        self.assertGreater(next(r["z"] for r in info["runs"] if "bar" in r["t"]), bar["z"])
        for a in info["art"]:
            x, y, x2, y2 = a["box"]
            o = {"type": "art", "x": x, "y": y, "w": x2 - x, "h": y2 - y, "vw": x2 - x, "vh": y2 - y, "rot": 0,
                 "parts": pdf_ops.lift_art(doc(), 0, 0, a["box"])}
            run = lambda objs: fitz.open("pdf", pdf_ops.Exporter(doc, None, None).run({"pages": [
                {"uid": "p", "src": "a", "index": 0, "rot": 0, "w": 595, "h": 842, "eraseArt": [a["box"]], "objects": objs}]}))[0]
            clip = fitz.Rect(a["box"]) + (-3, -3, 3, 3)
            gone = run([])
            self.assertIn("Labour", gone.get_text())
            self.assertEqual(len(gone.get_drawings()), 2)
            if a is not bar:  # the bar is drawn over its text here; the editor lifts that text too
                self.assertEqual(run([o]).get_pixmap(clip=clip).samples, doc()[0].get_pixmap(clip=clip).samples)

    def test_markup_and_comments(self):
        r = self.info()["runs"][0]["box"]
        out = self.one(*({"type": "markup", "style": s, "color": "#ffe066", "rects": [r]} for s in ("highlight", "underline", "strike")),
                       {"type": "note", "x": 300, "y": 300, "text": "new comment"}, delAnnots=[0])[0]
        self.assertEqual([a.type[1] for a in out.annots()], ["Highlight", "Underline", "StrikeOut", "Text"])
        self.assertEqual([a.info["content"] for a in out.annots()][-1], "new comment")

    def test_fill_existing_fields(self):
        ids = {w["name"]: str(w["i"]) for w in self.info()["widgets"]}
        d = self.one(widgets={ids["fullname"]: {"value": "Asha Rao", "name": "person"}, ids["agree"]: {"checked": True}})
        got = {w["name"]: w for w in pdf_ops.page_info(d, 0)["widgets"]}
        self.assertEqual(got["person"]["value"], "Asha Rao")
        self.assertTrue(got["agree"]["checked"])
        self.assertIn("Asha Rao", d[0].get_text())
        d = self.one(widgets={ids["fullname"]: {"deleted": True}, ids["agree"]: {"box": [200, 300, 214, 314]}})
        got = pdf_ops.page_info(d, 0)["widgets"]
        self.assertEqual([w["name"] for w in got], ["agree"])
        self.assertAlmostEqual(got[0]["box"][0], 200, delta=0.5)

    def fields(self):
        f = lambda kind, y, **kw: {"type": "field", "kind": kind, "name": kind, "x": 300, "y": y, "w": 100, "h": 20, "size": 11, **kw}
        return [f("text", 300, value="hi"), f("multiline", 330), f("dropdown", 360, options=["A", "B"], value="B"),
                f("checkbox", 390, checked=True), f("signature", 420), f("radio", 450, value="one"), f("radio", 480, value="two", checked=True)]

    def test_new_fields(self):
        d = self.one(*self.fields())
        got = [w for w in pdf_ops.page_info(d, 0)["widgets"] if w["name"] not in ("fullname", "agree")]
        self.assertEqual([w["kind"] for w in got], ["text", "text", "dropdown", "checkbox", "signature", "radio", "radio"])
        self.assertTrue(got[1]["multiline"])
        self.assertEqual((got[2]["options"], got[2]["value"]), (["A", "B"], "B"))
        self.assertTrue(got[3]["checked"])
        self.assertEqual([(w["name"], w["value"], w["checked"]) for w in got[5:]], [("radio", "one", False), ("radio", "two", True)])
        # Open that file again and choose the other radio button.
        again = pdf_ops.Exporter(lambda _: fitz.open("pdf", d.tobytes()), None, None)
        one, two = got[5]["i"], got[6]["i"]
        r = fitz.open("pdf", again.run({"pages": [{**self.page(), "widgets": {str(one): {"checked": True}, str(two): {"checked": False}}}]}))
        state = {w["value"]: w["checked"] for w in pdf_ops.page_info(r, 0)["widgets"] if w["kind"] == "radio"}
        self.assertEqual(state, {"one": True, "two": False})

    def test_fields_on_blank_document(self):
        d = self.export([{"uid": "b", "src": None, "index": 0, "rot": 0, "w": 595, "h": 842, "objects": self.fields()}])
        self.assertEqual(len(list(d[0].widgets())), 7)
        self.assertTrue(d.is_form_pdf)

    def test_flatten(self):
        d = self.export([self.page(objects=self.fields())], flatten=True)
        self.assertEqual(list(d[0].widgets()), [])
        self.assertIn("hi", d[0].get_text())

    def test_links_follow_reordered_pages(self):
        links = [{"x": 10, "y": 10, "w": 50, "h": 20, "url": "https://example.org"}, {"x": 10, "y": 50, "w": 50, "h": 20, "target": "p1"}, {"x": 9, "y": 9, "w": 9, "h": 9}]
        d = self.export([self.page(1), self.page(0, links=links)])
        got = d[1].get_links()
        self.assertEqual(len(got), 2)
        self.assertEqual({l.get("uri") or l["page"] for l in got}, {"https://example.org", 0})

    def test_page_operations(self):
        blank = {"uid": "b", "src": None, "index": 0, "rot": 0, "w": 300, "h": 200, "objects": [self.text("On blank", y=50)]}
        dup = {**self.page(1), "uid": "dup", "objects": [self.text("only on copy", y=300)]}
        other = {**self.page(0, rot=90), "uid": "x"}
        d = self.export([self.page(1), blank, dup, self.page(2), other])
        self.assertEqual(len(d), 5)
        self.assertEqual(round(d[1].rect.width), 300)
        self.assertNotIn("only on copy", d[0].get_text())
        self.assertIn("only on copy", d[2].get_text())
        self.assertIn("Page two", d[2].get_text())
        self.assertIn("Sideways", d[3].get_text())
        self.assertGreater(d[4].rect.width, d[4].rect.height)

    def test_edits_on_rotated_page(self):
        run = self.info()["runs"][0]
        H = self.meta["pages"][0]["h"]
        x0, y0, x1, y1 = run["strip"]
        png_ = pdf_ops.render(self.open(), 0, 1, 90, [[H - y1, x0, H - y0, x1]])
        self.assertTrue(png_.startswith(b"\x89PNG"))
        d = self.one(rot=90, erase=[[H - y1, x0, H - y0, x1]])
        self.assertNotIn("Invoice", d[0].get_text())
        self.assertIn("Second", d[0].get_text())

    def test_attachments(self):
        d = self.export([self.page()], attachments={"remove": ["readme.txt"], "add": [{"name": "n.png", "asset": "x"}, {"name": "n.png", "asset": "x"}]})
        self.assertEqual(d.embfile_names(), ["n.png", "n (2).png"])

    def test_locked_pdf(self):
        d = fitz.open("pdf", sample())
        data = d.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="s3", owner_pw="s3")
        with self.assertRaises(pdf_ops.NeedsPassword):
            pdf_ops.import_pdf(data, "no", self.path + "x")
        self.assertTrue(pdf_ops.import_pdf(data, "s3", self.path + "x")["encrypted"])


if __name__ == "__main__":
    unittest.main()
