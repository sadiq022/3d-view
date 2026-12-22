"""Photo tour: navigation rules in viewer/tourlogic.js, tested with Node on the demo flat."""
import shutil
import subprocess

import pytest

from flattour.cli import main
from flattour.config import REPO_ROOT

NODE = shutil.which("node")


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_tour_logic_js(tmp_path):
    out = tmp_path / "demo"
    assert main(["run-all", str(REPO_ROOT / "samples" / "demo-flat"), "--provider", "mock", "--out", str(out)]) == 0
    proc = subprocess.run([NODE, str(REPO_ROOT / "tests" / "js" / "tour_tests.mjs"), str(out / "layout.json")],
                          capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "passed" in proc.stdout


def test_tour_markup_present():
    html = (REPO_ROOT / "viewer" / "index.html").read_text()
    for needed in ['id="tour"', 'id="btn-tour"', 'id="tour-hotspots"', 'id="tour-map"', "Arrows are estimated"]:
        assert needed in html
