"""Milestone 1 acceptance: run-all on samples/demo-flat with the mock provider."""
import json

from flattour.cli import main
from flattour.config import REPO_ROOT
from flattour.schemas import Layout

DEMO = REPO_ROOT / "samples" / "demo-flat"


def test_run_all_demo_flat_mock(tmp_path):
    out = tmp_path / "demo"
    assert main(["run-all", str(DEMO), "--provider", "mock", "--out", str(out)]) == 0
    layout = Layout.model_validate_json((out / "layout.json").read_text())

    assert layout.estimated
    rooms = {r.name: r for f in layout.floors for r in f.rooms}
    assert set(rooms) == {"Hallway", "Living room", "Kitchen", "Bedroom 1", "Bedroom 2", "Bathroom", "Balcony"}
    assert (rooms["Hallway"].x, rooms["Hallway"].z) == (0, 0)
    assert not any(r.unplaced for r in rooms.values())
    assert len(layout.photos) == 14 and not layout.unassigned_photo_ids
    assert sum(len(r.photo_ids) for r in rooms.values()) == 14

    mock = json.loads((DEMO / "labels.mock.json").read_text())["photos"]
    for room in rooms.values():
        for pid in room.photo_ids:
            assert mock[layout.photos[pid].original]["true_room"] == room.name

    conns = {frozenset((c.a, c.b)): c for c in layout.connections}
    assert len(conns) == 6 and all(c.has_door for c in conns.values())
    balcony = conns[frozenset((rooms["Living room"].id, rooms["Balcony"].id))]
    assert balcony.confidence < 0.5  # drawn dashed in the viewer


def test_remote_provider_needs_confirm_send(tmp_path):
    assert main(["run-all", str(DEMO), "--provider", "groq", "--out", str(tmp_path / "x")]) == 2
    assert not (tmp_path / "x").exists()
