"""`serve`: a tiny local web server for the viewer and one project's layout + photos.

Only these are served:
  /                 -> viewer/index.html
  /<viewer file>    -> files inside viewer/ (JS, CSS, vendored three.js)
  /layout.json      -> <project>/layout.json
  /photos/<name>    -> <project>/photos/<name>
Nothing else from the project (labels, sources, .env) is reachable.

The editor's "Save" sends PUT /layout.json. It is checked against the Layout schema, the
previous file is kept as layout.backup.json, and only same-origin JSON requests are accepted
(another website open in the browser cannot overwrite it).
"""
from __future__ import annotations

import json
import mimetypes
import os
import posixpath
import re
import shutil
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from pydantic import ValidationError

from .config import REPO_ROOT
from .schemas import Layout

VIEWER_DIR = REPO_ROOT / "viewer"
DEFAULT_PORT = 8765  # 8000 is taken by the local model server
MAX_LAYOUT_BYTES = 5 * 1024 * 1024
_PHOTO_RE = re.compile(r"^[A-Za-z0-9_.-]+\.(jpg|jpeg|png|webp)$", re.IGNORECASE)

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


def resolve(url_path: str, project: Path, viewer: Path = VIEWER_DIR) -> Path | None:
    """Map a URL path to a file, or None if it is not allowed / does not exist."""
    path = posixpath.normpath(unquote(urlsplit(url_path).path))
    if path in ("/", "."):
        path = "/index.html"
    if "\x00" in path or "\\" in path:
        return None
    if path == "/layout.json":
        candidate = project / "layout.json"
    elif path.startswith("/photos/"):
        name = path[len("/photos/"):]
        if not _PHOTO_RE.match(name):
            return None
        candidate = project / "photos" / name
    else:
        candidate = viewer / path.lstrip("/")
        try:
            candidate.resolve().relative_to(viewer.resolve())
        except ValueError:
            return None
    return candidate if candidate.is_file() else None


class Handler(BaseHTTPRequestHandler):
    server_version = "flattour"

    def __init__(self, *args, project: Path, quiet: bool = False, **kwargs):
        self.project = project
        self.quiet = quiet
        super().__init__(*args, **kwargs)

    def _send(self, head_only: bool) -> None:
        target = resolve(self.path, self.project)
        if target is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        data = target.read_bytes()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store" if target.name == "layout.json" else "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if not head_only:
            self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        self._send(head_only=False)

    def do_HEAD(self):  # noqa: N802
        self._send(head_only=True)

    def _reply_json(self, status: HTTPStatus, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _same_origin(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is None:  # non-browser clients (curl, tests) send no Origin
            return True
        return urlsplit(origin).netloc == self.headers.get("Host", "")

    def do_PUT(self):  # noqa: N802
        if posixpath.normpath(urlsplit(self.path).path) != "/layout.json":
            self._reply_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "only /layout.json can be saved"})
            return
        if not self._same_origin():
            self._reply_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "cross-origin save refused"})
            return
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            self._reply_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"ok": False, "error": "send application/json"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 < length <= MAX_LAYOUT_BYTES:
            self._reply_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"ok": False, "error": "layout too large or empty"})
            return
        try:
            layout = Layout.model_validate_json(self.rfile.read(length))
        except ValidationError as e:
            first = e.errors()[0]
            where = ".".join(str(p) for p in first.get("loc", ()))
            self._reply_json(HTTPStatus.UNPROCESSABLE_ENTITY,
                             {"ok": False, "error": f"invalid layout: {first.get('msg')} {('at ' + where) if where else ''}".strip()})
            return
        target = self.project / "layout.json"
        if target.is_file():
            shutil.copyfile(target, self.project / "layout.backup.json")
        tmp = self.project / "layout.json.tmp"
        tmp.write_text(json.dumps(layout.model_dump(), indent=2), encoding="utf-8")
        os.replace(tmp, target)
        n_rooms = sum(len(f.rooms) for f in layout.floors)
        self._reply_json(HTTPStatus.OK, {"ok": True, "rooms": n_rooms, "backup": "layout.backup.json"})

    def log_message(self, fmt, *args):
        if not self.quiet:
            super().log_message(fmt, *args)


def make_server(project: Path, host: str = "127.0.0.1", port: int = DEFAULT_PORT, quiet: bool = False):
    project = Path(project)
    if not (project / "layout.json").is_file():
        raise FileNotFoundError(f"{project / 'layout.json'} not found: run `layout` or `run-all` first")
    return ThreadingHTTPServer((host, port), partial(Handler, project=project, quiet=quiet))


def serve(project: Path, host: str = "127.0.0.1", port: int = DEFAULT_PORT, log=print) -> None:
    httpd = make_server(project, host, port)
    log(f"serving {project} at http://{'localhost' if host in ('127.0.0.1', '0.0.0.0') else host}:{httpd.server_port}/  (Ctrl+C to stop)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        log("stopped")
    finally:
        httpd.server_close()
