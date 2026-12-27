"""Local web server for Pagewright. Listens on this computer only."""
import json
import os
import re
import threading
import time
import uuid
from collections import OrderedDict
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

import pymupdf as fitz
from flask import Flask, Response, abort, jsonify, request, send_file

from . import fonts, pdf_ops

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parent / ".data"
KEEP_HOURS = 48
ID = re.compile(r"^[0-9a-f]{32}$")
LOCAL_HOSTS = {"localhost", "127.0.0.1"}

app = Flask(__name__, static_folder=str(ROOT / "static"), static_url_path="/static")
lock = threading.RLock()  # MuPDF is not thread-safe
open_docs = OrderedDict()
renders = OrderedDict()
font_cache = {}


def remember(cache, key, value, limit):
    cache[key] = value
    cache.move_to_end(key)
    while len(cache) > limit:
        cache.popitem(last=False)
    return value


def path_for(kind, ident):
    if not ID.match(ident or ""):
        abort(404)
    p = DATA / f"{ident}.{kind}"
    if not p.exists():
        abort(404, "That file is no longer available. Open the PDF again.")
    return p


def fresh(doc_id):
    return fitz.open(str(path_for("pdf", doc_id)), filetype="pdf")


def shared(doc_id):
    """A cached document for read-only use."""
    doc = open_docs.get(doc_id)
    return remember(open_docs, doc_id, doc or fresh(doc_id), 6)


def embedded_font(doc_id, xref):
    key = (doc_id, xref)
    if key not in font_cache:
        font_cache[key] = fonts.rebuild_embedded(shared(doc_id), xref)
    return font_cache[key]


def rotation():
    rot = request.args.get("rot", 0, int) % 360
    return rot if rot in (0, 90, 180, 270) else 0


@app.before_request
def only_this_computer():
    """Refuse requests other websites try to send to this local server."""
    if urlsplit("//" + request.host).hostname not in LOCAL_HOSTS:
        abort(403)
    origin = request.headers.get("Origin")
    if origin and urlsplit(origin).netloc != request.host:
        abort(403)


@app.errorhandler(Exception)
def failed(e):
    code = getattr(e, "code", None)
    if not isinstance(code, int):
        code = 400 if isinstance(e, (ValueError, fitz.FileDataError)) else 500
        app.logger.exception("request failed")
    return jsonify(error=getattr(e, "description", None) or str(e) or "Something went wrong."), code


@app.get("/")
def home():
    return send_file(ROOT / "static" / "index.html")


@app.post("/api/docs")
def upload():
    f = request.files["file"]
    ident = uuid.uuid4().hex
    data = f.read()
    if b"%PDF" not in data[:2048]:
        abort(400, "That file is not a PDF.")
    with lock:
        try:
            info = pdf_ops.import_pdf(data, request.form.get("password"), str(DATA / f"{ident}.pdf"))
        except pdf_ops.NeedsPassword:
            return jsonify(needPassword=True, tried=bool(request.form.get("password"))), 401
    return jsonify(id=ident, name=f.filename, **info)


@app.get("/api/docs/<doc_id>/pages/<int:n>/info")
def info(doc_id, n):
    rot = rotation()
    with lock:
        doc = fresh(doc_id) if rot else shared(doc_id)
        if n >= len(doc):
            abort(404)
        return jsonify(pdf_ops.page_info(doc, n, rot))


@app.get("/api/docs/<doc_id>/pages/<int:n>.png")
def image(doc_id, n):
    rot, scale = rotation(), min(max(request.args.get("scale", 1.0, float), 0.1), 6)
    boxes = lambda name: [[float(v) for v in r.split(",")] for r in request.args.get(name, "").split(";") if r]
    erase, art = boxes("erase"), boxes("eart")
    images = [int(x) for x in request.args.get("eimg", "").split(",") if x]
    annots = [int(x) for x in request.args.get("dannot", "").split(",") if x]
    key = request.full_path
    with lock:
        png = renders.get(key)
        if png is None:
            doc = fresh(doc_id) if (rot or erase or images or annots or art) else shared(doc_id)
            if n >= len(doc):
                abort(404)
            png = pdf_ops.render(doc, n, scale, rot, erase, images, annots, art)
        remember(renders, key, png, 80)
    return Response(png, mimetype="image/png", headers={"Cache-Control": "private, max-age=86400"})


@app.post("/api/docs/<doc_id>/pages/<int:n>/grab")
def grab(doc_id, n):
    b = request.get_json()
    with lock:
        png = pdf_ops.grab_images(fresh(doc_id), n, int(b["rot"]), [int(x) for x in b["xrefs"]], b["box"])
    return jsonify(id=save_asset(png))


@app.post("/api/docs/<doc_id>/pages/<int:n>/art")
def lift_art(doc_id, n):
    b = request.get_json()
    with lock:
        parts = pdf_ops.lift_art(fresh(doc_id), n, int(b["rot"]), b["box"], b.get("erased") or ())
    return jsonify(parts=parts)


@app.get("/api/docs/<doc_id>/fonts/<int:xref>")
def font_info(doc_id, xref):
    with lock:
        built = embedded_font(doc_id, xref)
    return jsonify(chars=built[1] if built else "")


@app.get("/api/docs/<doc_id>/fonts/<int:xref>.bin")
def font_file(doc_id, xref):
    with lock:
        built = embedded_font(doc_id, xref)
    if not built:
        abort(404)
    return Response(built[0], mimetype="font/otf")


@app.get("/api/docs/<doc_id>/attachment")
def attachment(doc_id):
    name = request.args["name"]
    with lock:
        doc = shared(doc_id)
        if name not in doc.embfile_names():
            abort(404)
        data = doc.embfile_get(name)
    return send_file(BytesIO(data), as_attachment=True, download_name=os.path.basename(name) or "attachment")


def save_asset(data):
    ident = uuid.uuid4().hex
    (DATA / f"{ident}.asset").write_bytes(data)
    return ident


@app.post("/api/assets")
def add_asset():
    return jsonify(id=save_asset(request.files["file"].read()))


@app.get("/api/assets/<ident>")
def get_asset(ident):
    data = path_for("asset", ident).read_bytes()
    kind = next((m for sig, m in ((b"\x89PNG", "image/png"), (b"\xff\xd8", "image/jpeg")) if data.startswith(sig)),
                "application/octet-stream")
    return Response(data, mimetype=kind, headers={"Cache-Control": "private, max-age=86400",
                                                  "X-Content-Type-Options": "nosniff"})


@app.post("/api/export")
def export():
    spec = json.loads(request.data)
    with lock:
        data = pdf_ops.Exporter(fresh, lambda i: path_for("asset", i).read_bytes(), embedded_font).run(spec)
    return Response(data, mimetype="application/pdf")


def tidy():
    """Drop working copies left by earlier sessions."""
    DATA.mkdir(exist_ok=True)
    for f in DATA.iterdir():
        if f.suffix in (".pdf", ".asset") and time.time() - f.stat().st_mtime > KEEP_HOURS * 3600:
            f.unlink(missing_ok=True)


tidy()
