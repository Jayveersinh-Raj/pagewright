"""Start Pagewright: python run.py [port]"""
import logging
import sys
import threading
import webbrowser

from werkzeug.serving import WSGIRequestHandler

from pagewright.server import app

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a.isdigit()]
    port = int(args[0]) if args else 8765
    url = f"http://localhost:{port}"
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    print(f"Pagewright is running at {url}  (Ctrl+C to stop)", flush=True)
    if "--no-browser" not in sys.argv:
        threading.Timer(1, webbrowser.open, [url]).start()
    WSGIRequestHandler.protocol_version = "HTTP/1.1"  # reuse connections: much faster page loading
    app.run("127.0.0.1", port, threaded=True)
