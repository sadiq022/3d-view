"""Milestone 3: layout algorithm on 1BHK / 2BHK / 3BHK / duplex fixtures plus edge cases.

Fixtures in tests/fixtures/*.json are GroupResult documents (rooms + connections).
"""
import json
from itertools import combinations
from pathlib import Path

import pytest

from flattour.grouping import pick_hub
from flattour.layout import EPS, Box, build_layout, shared_wall
from flattour.schemas import Connection, GroupResult, Room

FIXTURES = Path(__file__).parent / "fixtures"
FIXTURE_NAMES = ["1bhk", "2bhk", "3bhk", "duplex"]


def load_fixture(name: str) -> GroupResult:
    return GroupResult.model_validate(json.loads((FIXTURES / f"{name}.json").read_text()))


def _box(r):
    return Box(r.x, r.z, r.width, r.depth)


def check_invariants(group: GroupResult, layout, cfg, expect_all_placed=True):
    """Properties every layout must have. Returns {room id: LayoutRoom}."""
    assert layout.estimated is True
    rooms = {r.id: r for f in layout.floors for r in f.rooms}
    assert set(rooms) == {r.id for r in group.rooms}, "every room appears exactly once"
    floor_of = {r.id: r.floor for r in group.rooms}
    sizes = cfg["layout"]["room_sizes"]

    for floor in layout.floors:
        # hub of each floor at the origin
        hub = pick_hub([r for r in group.rooms if r.floor == floor.level])
        hub_room = next(r for r in floor.rooms if r.id == hub.id)
        assert (hub_room.x, hub_room.z) == (0, 0), f"floor {floor.level}: hub not at origin"
        assert not hub_room.unplaced
        # default sizes (possibly rotated); only hallways may grow, and only in length
        for r in floor.rooms:
            got, default = sorted([r.width, r.depth]), sorted(sizes[r.room_type])
            if r.room_type == "hallway":
                assert got[0] == default[0] and got[1] >= default[1]
            else:
                assert got == default, r.name
            assert floor_of[r.id] == floor.level
        # no overlaps (placed or parked)
        for a, b in combinations(floor.rooms, 2):
            assert not _box(a).overlaps(_box(b)), f"{a.name} overlaps {b.name}"
        # doors sit on the shared wall, centred, and fit in it
        for d in floor.doors:
            sw = shared_wall(_box(rooms[d.a]), _box(rooms[d.b]))
            assert sw is not None, f"door {d.a}-{d.b} between rooms that do not touch"
            wall, x, z, length = sw
            assert d.wall == wall and abs(d.x - x) < 1e-3 and abs(d.z - z) < 1e-3
            assert d.width <= length + EPS

    if expect_all_placed:
        assert not any(r.unplaced for r in rooms.values()), \
            [r.name for r in rooms.values() if r.unplaced]

    door_pairs = {frozenset((d.a, d.b)) for f in layout.floors for d in f.doors}
    for c in layout.connections:
        same_floor = floor_of[c.a] == floor_of[c.b]
        if c.kind == "stairs" or not same_floor:
            assert not c.has_door and frozenset((c.a, c.b)) not in door_pairs
        elif expect_all_placed:
            assert c.has_door, f"connection {rooms[c.a].name}-{rooms[c.b].name} has no door"
        assert c.has_door == (frozenset((c.a, c.b)) in door_pairs)
    return rooms


@pytest.mark.parametrize("name", FIXTURE_NAMES)
def test_fixture_layout(name, cfg):
    group = load_fixture(name)
    layout = build_layout(group, cfg)
    check_invariants(group, layout, cfg)


@pytest.mark.parametrize("name", FIXTURE_NAMES)
def test_layout_is_deterministic(name, cfg):
    group = load_fixture(name)
    assert build_layout(group, cfg).model_dump() == build_layout(group, cfg).model_dump()


def test_duplex_has_two_floors_with_stairs(cfg):
    group = load_fixture("duplex")
    layout = build_layout(group, cfg)
    assert [f.level for f in layout.floors] == [0, 1]
    stairs = [c for c in layout.connections if c.kind == "stairs"]
    assert len(stairs) == 1 and not stairs[0].has_door
    landing = next(r for r in layout.floors[1].rooms if r.name == "Landing")
    assert (landing.x, landing.z) == (0, 0)


def test_3bhk_loop_gets_all_doors(cfg):
    layout = build_layout(load_fixture("3bhk"), cfg)
    names = {r.id: r.name for f in layout.floors for r in f.rooms}
    loop = {frozenset(p) for p in [("Living room", "Dining room"), ("Dining room", "Kitchen"),
                                   ("Kitchen", "Living room")]}
    doors = {frozenset((names[c.a], names[c.b])) for c in layout.connections if c.has_door}
    assert loop <= doors


def test_shared_wall():
    a, b = Box(0, 0, 2, 2), Box(2, 1, 2, 2)
    assert shared_wall(a, b) == ("east", 2, 1.5, 1)
    assert shared_wall(b, a)[0] == "west"
    assert shared_wall(Box(0, 0, 2, 2), Box(0.5, 2, 1, 1))[:3] == ("south", 1.0, 2)
    assert shared_wall(Box(0.5, 2, 1, 1), Box(0, 0, 2, 2))[0] == "north"
    assert shared_wall(Box(0, 0, 1, 1), Box(5, 5, 1, 1)) is None
    assert shared_wall(Box(0, 0, 1, 1), Box(1, 1, 1, 1)) is None  # corner touch only


def test_disconnected_rooms_are_unplaced(cfg):
    rooms = [Room(id="r1", name="Hallway", room_type="hallway"),
             Room(id="r2", name="Bedroom", room_type="bedroom"),
             Room(id="r3", name="Storage", room_type="storage"),
             Room(id="r4", name="Study", room_type="study")]
    group = GroupResult(rooms=rooms, connections=[Connection(a="r1", b="r2")])
    layout = build_layout(group, cfg)
    rooms_out = check_invariants(group, layout, cfg, expect_all_placed=False)
    assert [r.name for r in rooms_out.values() if r.unplaced] == ["Storage", "Study"]
    placed_bottom = max(r.z + r.depth for r in rooms_out.values() if not r.unplaced)
    assert all(r.z >= placed_bottom + 1.0 for r in rooms_out.values() if r.unplaced)


def test_hallway_grows_with_its_doors(cfg):
    rooms = [Room(id="h", name="Hallway", room_type="hallway")] + [
        Room(id=f"b{i}", name=f"Bedroom {i}", room_type="bedroom") for i in range(1, 7)]
    group = GroupResult(rooms=rooms, connections=[Connection(a="h", b=r.id) for r in rooms[1:]])
    layout = build_layout(group, cfg)
    check_invariants(group, layout, cfg)
    hall = next(r for r in layout.floors[0].rooms if r.id == "h")
    assert (hall.width, hall.depth) == (1.5, 4.0 + 1.5 * 2)


def test_overcrowded_hub_flags_rooms_it_cannot_fit(cfg):
    # a small bathroom as the only hub: it cannot have 12 bedrooms around it
    rooms = [Room(id="h", name="Bathroom", room_type="bathroom")] + [
        Room(id=f"b{i:02d}", name=f"Bedroom {i}", room_type="bedroom") for i in range(1, 13)]
    conns = [Connection(a="h", b=r.id) for r in rooms[1:]]
    group = GroupResult(rooms=rooms, connections=conns)
    layout = build_layout(group, cfg)
    rooms_out = check_invariants(group, layout, cfg, expect_all_placed=False)
    placed_ids = {r.id for r in rooms_out.values() if not r.unplaced}
    # every placed bedroom has its door to the hub; the rest are flagged, not overlapping
    assert all(c.has_door for c in layout.connections if c.b in placed_ids)
    assert 2 <= len(placed_ids) < 13 and any(r.unplaced for r in rooms_out.values())


TYPES = ["bedroom", "bathroom", "kitchen", "study", "storage", "toilet", "balcony", "dining_room"]


def _many_rooms(n):
    return [Room(id="r00", name="Hallway", room_type="hallway")] + [
        Room(id=f"r{i:02d}", name=f"Room {i}", room_type=TYPES[i % len(TYPES)]) for i in range(1, n)]


def test_long_chain_with_loops_is_not_boxed_in(cfg):
    """Compact placement must keep a free side for rooms still to come (look-ahead)."""
    rooms = _many_rooms(30)
    ids = [r.id for r in rooms]
    conns = [Connection(a=ids[i], b=ids[i + 1]) for i in range(29)]
    conns += [Connection(a=ids[i], b=ids[i + 2], confidence=0.3) for i in range(0, 28, 3)]
    group = GroupResult(rooms=rooms, connections=conns)
    check_invariants(group, build_layout(group, cfg), cfg)


def test_fallback_star_places_everything(cfg):
    """The rule fallback connects every room to the hub; the hallway grows to take them all."""
    from flattour.grouping import hub_fallback_connections

    rooms = _many_rooms(20)
    group = GroupResult(rooms=rooms, connections=hub_fallback_connections(rooms))
    check_invariants(group, build_layout(group, cfg), cfg)


def test_duplicate_and_cross_floor_connections(cfg):
    rooms = [Room(id="r1", name="Hallway", room_type="hallway"),
             Room(id="r2", name="Bedroom", room_type="bedroom"),
             Room(id="r3", name="Attic", room_type="storage", floor=1)]
    conns = [Connection(a="r1", b="r2", confidence=0.3), Connection(a="r2", b="r1", confidence=0.8),
             Connection(a="r2", b="r3", kind="door")]  # a "door" between floors is not drawn
    group = GroupResult(rooms=rooms, connections=conns)
    layout = build_layout(group, cfg)
    check_invariants(group, layout, cfg)
    assert len(layout.connections) == 2
    assert len(layout.floors[0].doors) == 1 and layout.floors[0].doors[0].confidence == 0.8


def test_single_room_and_empty(cfg):
    layout = build_layout(GroupResult(rooms=[Room(id="r1", name="Studio", room_type="living_room")]), cfg)
    assert (layout.floors[0].rooms[0].x, layout.floors[0].rooms[0].z) == (0, 0)
    empty = build_layout(GroupResult(rooms=[]), cfg)
    assert [f.rooms for f in empty.floors] == [[]]
