import pytest
from pydantic import ValidationError

from flattour.providers.base import InvalidJSON, parse_json_object
from flattour.schemas import Connection, GroupResult, Layout, PhotoLabel, Room


def test_valid_label_parses():
    lab = PhotoLabel.model_validate({
        "photo_id": "p001", "room_type": "bedroom", "features": ["double bed", "window"],
        "visible_exits": [{"kind": "door", "side": "left", "leads_to_guess": "hallway", "confidence": 0.5}],
        "visible_through": ["bathroom door open on the right"],
        "distinguishing": "blue wall, wooden floor", "is_exterior_or_other": False, "confidence": 0.8,
    })
    assert lab.room_type == "bedroom"
    assert lab.visible_exits[0].leads_to_guess == "hallway"


@pytest.mark.parametrize("raw,expected", [
    ("Living Room", "living_room"), ("lounge", "living_room"), ("WC", "toilet"),
    ("corridor", "hallway"), ("spaceship", "other"), ("en-suite", "bathroom"),
])
def test_room_type_normalised(raw, expected):
    assert PhotoLabel(photo_id="p1", room_type=raw).room_type == expected


def test_missing_room_type_is_invalid():
    with pytest.raises(ValidationError):
        PhotoLabel.model_validate({"photo_id": "p1", "features": []})
    with pytest.raises(ValidationError):
        PhotoLabel.model_validate({"photo_id": "p1", "room_type": ""})


def test_lenient_fields():
    lab = PhotoLabel.model_validate({
        "photo_id": "p1", "room_type": "kitchen", "confidence": 7, "features": "hob, fridge",
        "visible_exits": [{"kind": "Doorway", "side": "up", "leads_to_guess": "garden", "confidence": "x"},
                          "not an exit"],
        "distinguishing": ["white", "tiles"],
    })
    assert lab.confidence == 1.0
    assert lab.features == ["hob", "fridge"]
    assert len(lab.visible_exits) == 1
    ex = lab.visible_exits[0]
    assert (ex.kind, ex.side, ex.leads_to_guess, ex.confidence) == ("door", "front", "unknown", 0.5)
    assert lab.distinguishing == "white, tiles"


def test_group_result_rejects_bad_refs():
    rooms = [Room(id="r1", name="A", room_type="bedroom"), Room(id="r2", name="B", room_type="kitchen")]
    GroupResult(rooms=rooms, connections=[Connection(a="r1", b="r2")])
    with pytest.raises(ValidationError):
        GroupResult(rooms=rooms, connections=[Connection(a="r1", b="r9")])
    with pytest.raises(ValidationError):
        GroupResult(rooms=rooms, connections=[Connection(a="r1", b="r1")])
    dup = [Room(id="r1", name="A", room_type="bedroom", photo_ids=["p1"]),
           Room(id="r2", name="B", room_type="bedroom", photo_ids=["p1"])]
    with pytest.raises(ValidationError):
        GroupResult(rooms=dup)


def test_layout_must_be_estimated():
    with pytest.raises(ValidationError):
        Layout(floors=[], estimated=False)


@pytest.mark.parametrize("text", [
    '{"room_type": "bedroom"}',
    '```json\n{"room_type": "bedroom"}\n```',
    '<think>hmm, a bed</think>{"room_type": "bedroom"}',
    'Sure! Here it is: {"room_type": "bedroom"} Hope that helps.',
])
def test_parse_json_object(text):
    assert parse_json_object(text) == {"room_type": "bedroom"}


@pytest.mark.parametrize("text", ["", "no json here", "[1, 2]", "{broken"])
def test_parse_json_object_invalid(text):
    with pytest.raises(InvalidJSON):
        parse_json_object(text)
