"""Walk mode: collision, doors and routes (viewer/walklogic.js), tested with Node.

Runs the full suite on the demo flat, and the generic checks (every door walkable both ways,
no walking through walls without a door, free start) on the 1BHK/2BHK/3BHK/duplex fixtures.
"""
import json
import shutil
import subprocess

import pytest

from flattour.cli import main
from flattour.config import REPO_ROOT, load_config
from flattour.layout import build_layout
from flattour.schemas import GroupResult

NODE = shutil.which("node")
SCRIPT = REPO_ROOT / "tests" / "js" / "walk_tests.mjs"
pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")


def run(layout_path, *extra):
    proc = subprocess.run([NODE, str(SCRIPT), str(layout_path), *extra], capture_output=True, text=True, timeout=120)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "passed" in proc.stdout


def test_walk_logic_demo_flat(tmp_path):
    out = tmp_path / "demo"
    assert main(["run-all", str(REPO_ROOT / "samples" / "demo-flat"), "--provider", "mock", "--out", str(out)]) == 0
    run(out / "layout.json")


@pytest.mark.parametrize("name", ["1bhk", "2bhk", "3bhk", "duplex"])
def test_walk_logic_fixtures(name, tmp_path):
    group = GroupResult.model_validate(json.loads((REPO_ROOT / "tests" / "fixtures" / f"{name}.json").read_text()))
    layout = build_layout(group, load_config(REPO_ROOT / "config.yaml"))
    path = tmp_path / "layout.json"
    path.write_text(json.dumps(layout.model_dump()))
    run(path, "--generic")
