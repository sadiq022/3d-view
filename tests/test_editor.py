"""Milestone 5: editor logic (viewer/model.js via Node), stricter layout schema, Save endpoint."""
import json
import shutil
import subprocess
import threading
import urllib.error
import urllib.request

import pytest
from pydantic import ValidationError

from flattour.cli import main
from flattour.config import REPO_ROOT
from flattour.schemas import Layout
from flattour.serve import make_server

DEMO = REPO_ROOT / "samples" / "demo-flat"
NODE = shutil.which("node")


@pytest.fixture(scope="module")
def demo_layout_path(tmp_path_factory):
    out = tmp_path_factory.mktemp("edit") / "demo"
    assert main(["run-all", str(DEMO), "--provider", "mock", "--out", str(out)]) == 0
    return out / "layout.json"


# ---------------------------------------------------------------- JS model

@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_model_js(demo_layout_path, tmp_path):
    edited = tmp_path / "edited.json"
    proc = subprocess.run([NODE, str(REPO_ROOT / "tests" / "js" / "model_tests.mjs"), str(demo_layout_path), str(edited)],
                          capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "passed" in proc.stdout
    # what the editor writes must be a valid layout for the Python side (export, re-load)
    layout = Layout.model_validate_json(edited.read_text())
    names = {r.name for f in layout.floors for r in f.rooms}
    assert "Kids room" in names and [f.level for f in layout.floors] == [0, 1]
    assert layout.estimated is True


# ---------------------------------------------------------------- schema

def _layout(demo_layout_path):
    return json.loads(demo_layout_path.read_text())


@pytest.mark.parametrize("breakage,match", [
    (lambda L: L["floors"][0]["rooms"][1].update(id=L["floors"][0]["rooms"][0]["id"]), "used twice"),
    (lambda L: L["connections"][0].update(b="r99"), "unknown room"),
    (lambda L: L["floors"][0]["doors"][0].update(a="r99"), "unknown room"),
    (lambda L: L["floors"][0]["rooms"][0]["photo_ids"].append("p999"), "not in the photos"),
    (lambda L: L["unassigned_photo_ids"].append(L["floors"][0]["rooms"][0]["photo_ids"][0]), "more than once"),
    (lambda L: L["floors"][0]["rooms"][0].update(width=0), "greater than 0"),
    (lambda L: L["floors"][0]["rooms"][0].update(name=""), "at least 1"),
    (lambda L: L.update(estimated=False), "True"),
])
def test_layout_schema_rejects_broken_files(demo_layout_path, breakage, match):
    L = _layout(demo_layout_path)
    Layout.model_validate(L)  # the real one is fine
    breakage(L)
    with pytest.raises(ValidationError, match=match):
        Layout.model_validate(L)


# ---------------------------------------------------------------- Save endpoint

@pytest.fixture
def server(demo_layout_path, tmp_path):
    project = tmp_path / "proj"
    shutil.copytree(demo_layout_path.parent, project)
    httpd = make_server(project, port=0, quiet=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_port}", project
    httpd.shutdown()
    httpd.server_close()


def put(url, body: bytes, headers=None):
    req = urllib.request.Request(url, data=body, method="PUT",
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def test_save_writes_layout_and_keeps_backup(server):
    base, project = server
    original = (project / "layout.json").read_text()
    L = json.loads(original)
    L["floors"][0]["rooms"][0]["name"] = "Sunny balcony"
    code, body = put(base + "/layout.json", json.dumps(L).encode())
    assert code == 200 and body["ok"] is True
    saved = Layout.model_validate_json((project / "layout.json").read_text())
    assert saved.floors[0].rooms[0].name == "Sunny balcony"
    assert (project / "layout.backup.json").read_text() == original
    assert not (project / "layout.json.tmp").exists()
    # the viewer reads the saved version
    with urllib.request.urlopen(base + "/layout.json", timeout=5) as r:
        assert json.loads(r.read())["floors"][0]["rooms"][0]["name"] == "Sunny balcony"


def test_save_refuses_invalid_layout_and_keeps_file(server):
    base, project = server
    before = (project / "layout.json").read_text()
    L = json.loads(before)
    L["connections"][0]["b"] = "r99"
    code, body = put(base + "/layout.json", json.dumps(L).encode())
    assert code == 422 and body["ok"] is False and "unknown room" in body["error"]
    code, _ = put(base + "/layout.json", b"{not json")
    assert code == 422
    assert (project / "layout.json").read_text() == before
    assert not (project / "layout.backup.json").exists()


def test_save_guards(server):
    base, project = server
    body = (project / "layout.json").read_bytes()
    assert put(base + "/layout.json", body, {"Content-Type": "text/plain"})[0] == 415
    assert put(base + "/layout.json", body, {"Origin": "http://evil.example"})[0] == 403
    assert put(base + "/layout.json", body, {"Origin": base})[0] == 200  # the viewer itself
    assert put(base + "/labels.json", body)[0] == 404
    # oversized: refused from the header alone, before any body is read
    import http.client
    from urllib.parse import urlsplit
    conn = http.client.HTTPConnection(urlsplit(base).netloc, timeout=5)
    conn.putrequest("PUT", "/layout.json")
    conn.putheader("Content-Type", "application/json")
    conn.putheader("Content-Length", str(5 * 1024 * 1024 + 1))
    conn.endheaders()
    assert conn.getresponse().status == 413
    conn.close()
