"""Milestone 4: viewer files and the local server (no browser needed)."""
import json
import re
import threading
import urllib.error
import urllib.request

import pytest

from flattour.cli import main
from flattour.config import REPO_ROOT
from flattour.serve import VIEWER_DIR, make_server, resolve

DEMO = REPO_ROOT / "samples" / "demo-flat"


@pytest.fixture(scope="module")
def demo_project(tmp_path_factory):
    out = tmp_path_factory.mktemp("proj") / "demo"
    assert main(["run-all", str(DEMO), "--provider", "mock", "--out", str(out)]) == 0
    (out / "secret.txt").write_text("do not serve")
    return out


@pytest.fixture(scope="module")
def server(demo_project):
    httpd = make_server(demo_project, port=0, quiet=True)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{httpd.server_port}"
    httpd.shutdown()
    httpd.server_close()


def get(url):
    with urllib.request.urlopen(url, timeout=5) as r:
        return r.status, r.headers.get("Content-Type", ""), r.read()


def status(url):
    try:
        return get(url)[0]
    except urllib.error.HTTPError as e:
        return e.code


def test_index_has_banner_and_import_map():
    html = (VIEWER_DIR / "index.html").read_text()
    assert "Estimated layout. Edit to correct." in html
    imap = json.loads(re.search(r'<script type="importmap">(.*?)</script>', html, re.S).group(1))
    for spec, target in imap["imports"].items():
        path = VIEWER_DIR / target
        assert path.exists(), f"import map target for {spec!r} missing: {target}"


def test_modules_only_import_mapped_specifiers():
    """Viewer modules use bare specifiers so `export` can inline them."""
    modules = sorted(p.name for p in VIEWER_DIR.glob("*.js"))
    assert {"app.js", "scene.js", "editor.js", "model.js", "tour.js", "tourlogic.js", "walk.js", "walklogic.js"} <= set(modules)
    for js in modules:
        src = (VIEWER_DIR / js).read_text()
        for spec in re.findall(r"from\s+'([^']+)'", src):
            assert spec == "three" or spec.startswith(("three/addons/", "flattour/")), (js, spec)
    # the pure modules stay free of DOM and three.js so Node can test them
    for pure in ["model.js", "tourlogic.js", "walklogic.js"]:
        src = (VIEWER_DIR / pure).read_text()
        assert not re.search(r"^\s*import\s", src, re.M), f"{pure} must not import anything"
        assert not re.search(r"\b(document|window)\.[A-Za-z]", src), f"{pure} must not touch the DOM"


def test_no_secrets_or_cdn_in_viewer():
    for path in VIEWER_DIR.glob("*.*"):
        text = path.read_text(errors="ignore")
        assert "API_KEY" not in text and "gsk_" not in text
        assert not re.search(r"https?://(cdn|unpkg|esm\.sh)", text), f"{path.name} uses a CDN"


def test_server_serves_viewer_layout_and_photos(server, demo_project):
    code, ctype, body = get(server + "/")
    assert code == 200 and "text/html" in ctype and b"Estimated layout" in body
    code, ctype, _ = get(server + "/app.js")
    assert code == 200 and "javascript" in ctype
    code, _, _ = get(server + "/vendor/three/three.module.js")
    assert code == 200
    code, ctype, body = get(server + "/layout.json")
    layout = json.loads(body)
    assert layout["estimated"] is True
    first = next(iter(layout["photos"].values()))["file"]
    code, ctype, body = get(f"{server}/{first}")
    assert code == 200 and ctype == "image/jpeg" and body[:2] == b"\xff\xd8"


@pytest.mark.parametrize("path", [
    "/secret.txt", "/labels.json", "/photo_index.json", "/../flattour/cli.py", "/%2e%2e/flattour/cli.py",
    "/photos/../labels.json", "/photos/..%2flabels.json", "/vendor/../../.env", "/nope.js",
])
def test_server_blocks_everything_else(server, path):
    assert status(server + path) == 404


def test_resolve_never_leaves_allowed_dirs(demo_project):
    assert resolve("/", demo_project) == VIEWER_DIR / "index.html"
    assert resolve("/layout.json?x=1", demo_project) == demo_project / "layout.json"
    assert resolve("/photos/p001.jpg", demo_project) == demo_project / "photos" / "p001.jpg"
    assert resolve("/photos/sub/p001.jpg", demo_project) is None
    assert resolve("/..\\..\\etc\\passwd", demo_project) is None


def test_serve_needs_a_layout(tmp_path):
    with pytest.raises(FileNotFoundError):
        make_server(tmp_path, port=0)
