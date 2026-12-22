from flattour.grouping import (
    group_photos, hub_fallback_connections, infer_connections_from_exits, rule_group,
)
from flattour.providers.base import Provider
from flattour.schemas import PhotoLabel


def L(pid, rt, dist="", exits=(), other=False):
    return PhotoLabel(photo_id=pid, room_type=rt, distinguishing=dist, is_exterior_or_other=other,
                      visible_exits=[{"kind": k, "side": "left", "leads_to_guess": t, "confidence": c}
                                     for k, t, c in exits])


def test_two_bedrooms_split_by_distinguishing(cfg):
    labels = [
        L("p1", "bedroom", "blue accent wall, double bed, striped curtains"),
        L("p2", "bedroom", "white walls, single bed, study desk"),
        L("p3", "bedroom", "blue accent wall, wardrobe, striped curtains"),
        L("p4", "bedroom", "white walls, single bed, plant"),
    ]
    res = rule_group(labels, cfg)
    assert [(r.name, r.photo_ids) for r in res.rooms] == [
        ("Bedroom 1", ["p1", "p3"]), ("Bedroom 2", ["p2", "p4"]),
    ]


def test_single_instance_types_merge(cfg):
    labels = [L("p1", "kitchen", "white cabinets"), L("p2", "kitchen", "black hob close-up")]
    res = rule_group(labels, cfg)
    assert len(res.rooms) == 1 and res.rooms[0].name == "Kitchen"
    assert res.rooms[0].photo_ids == ["p1", "p2"]


def test_exterior_and_other_unassigned(cfg):
    labels = [L("p1", "exterior", other=True), L("p2", "other"), L("p3", "bathroom", "green tiles")]
    res = rule_group(labels, cfg)
    assert [r.room_type for r in res.rooms] == ["bathroom"]
    assert res.unassigned_photo_ids == ["p1", "p2"]


def test_connections_from_exits(cfg):
    labels = [
        L("p1", "hallway", "white", exits=[("door", "bedroom", 0.5), ("opening", "living_room", 0.7)]),
        L("p2", "living_room", "beige"),
        L("p3", "bedroom", "blue", exits=[("door", "hallway", 0.6), ("window", "unknown", 0.9)]),
        L("p4", "bedroom", "white bed desk", exits=[("door", "hallway", 0.65)]),
    ]
    res = rule_group(labels, cfg)
    conns = infer_connections_from_exits(res.rooms, labels)
    names = {r.id: r.name for r in res.rooms}
    got = {frozenset((names[c.a], names[c.b])): c.confidence for c in conns}
    # hallway->"bedroom" is ambiguous (two bedrooms) so only the bedroom side counts
    assert got == {
        frozenset(("Hallway", "Living room")): 0.7,
        frozenset(("Hallway", "Bedroom 1")): 0.6,
        frozenset(("Hallway", "Bedroom 2")): 0.65,
    }


def test_hub_fallback(cfg):
    labels = [L("p1", "living_room"), L("p2", "kitchen"), L("p3", "hallway"), L("p4", "bathroom")]
    res = rule_group(labels, cfg)
    conns = hub_fallback_connections(res.rooms)
    hub = next(r.id for r in res.rooms if r.room_type == "hallway")
    assert len(conns) == 3 and all(c.a == hub and c.confidence < 0.5 for c in conns)


class _BadProvider(Provider):
    name = "bad"

    def label_photo(self, image_bytes, prompt, meta=None):
        raise NotImplementedError

    def group_rooms(self, photo_labels):
        return {"rooms": [{"id": "r1", "name": "X", "room_type": "bedroom", "photo_ids": ["nope"]}]}


def test_invalid_provider_grouping_falls_back(cfg):
    labels = [L("p1", "hallway"), L("p2", "bedroom", "blue"), L("p3", "kitchen")]
    res = group_photos(labels, _BadProvider(), cfg, log=lambda m: None)
    assert res.method == "rules-fallback"
    assert len(res.rooms) == 3 and len(res.connections) == 2
