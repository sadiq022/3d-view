"""Step 4: rule-based estimate of room boxes and doors (no ML, deterministic).

Coordinates: metres, plan view. A room spans x..x+width (east is +x) and z..z+depth
(south is +z). The hub room of each floor sits at the origin.
"""
from __future__ import annotations

import json
from collections import deque
from dataclasses import dataclass
from pathlib import Path

from .grouping import pick_hub
from .schemas import (
    Connection, Door, Floor, GroupResult, Layout, LayoutConnection, LayoutRoom, PhotoEntry, Room,
)

LAYOUT_FILE = "layout.json"
EPS = 1e-6
SIDES = ("east", "south", "west", "north")
UNPLACED_GAP = 1.0


@dataclass
class Box:
    x: float
    z: float
    w: float
    d: float

    @property
    def x2(self) -> float:
        return self.x + self.w

    @property
    def z2(self) -> float:
        return self.z + self.d

    def overlaps(self, o: "Box") -> bool:
        return (self.x < o.x2 - EPS and o.x < self.x2 - EPS
                and self.z < o.z2 - EPS and o.z < self.z2 - EPS)


def shared_wall(a: Box, b: Box) -> tuple[str, float, float, float] | None:
    """If a and b touch along a wall, return (wall of a, door centre x, door centre z, length)."""
    if abs(a.x2 - b.x) < EPS or abs(b.x2 - a.x) < EPS:
        lo, hi = max(a.z, b.z), min(a.z2, b.z2)
        if hi - lo > EPS:
            wall, x = ("east", a.x2) if abs(a.x2 - b.x) < EPS else ("west", a.x)
            return wall, x, (lo + hi) / 2, hi - lo
    if abs(a.z2 - b.z) < EPS or abs(b.z2 - a.z) < EPS:
        lo, hi = max(a.x, b.x), min(a.x2, b.x2)
        if hi - lo > EPS:
            wall, z = ("south", a.z2) if abs(a.z2 - b.z) < EPS else ("north", a.z)
            return wall, (lo + hi) / 2, z, hi - lo
    return None


def _snap(v: float, grid: float) -> float:
    return round(round(v / grid) * grid, 6)


def _offsets(start: float, end: float, grid: float, preferred: list[float]) -> list[float]:
    """Grid positions in [start, end], preferred alignments first."""
    if end < start:  # parent wall shorter than min_shared: centre only
        return [preferred[1]] if len(preferred) > 1 else [start]
    out: list[float] = []
    for p in preferred:
        p = min(max(p, start), end)
        if p not in out:
            out.append(p)
    n = int((end - start) / grid + EPS)
    for i in range(n + 1):
        v = _snap(start + i * grid, grid)
        if start - EPS <= v <= end + EPS and v not in out:
            out.append(v)
    return out


def candidate_positions(parent: Box, w: float, d: float, min_shared: float, grid: float):
    """Positions where a w x d room touches `parent` sharing at least min_shared of wall."""
    for side in SIDES:
        if side in ("east", "west"):
            x = parent.x2 if side == "east" else parent.x - w
            start, end = parent.z - d + min_shared, parent.z2 - min_shared
            pref = [parent.z, parent.z + (parent.d - d) / 2, parent.z2 - d]
            for z in _offsets(start, end, grid, pref):
                yield side, Box(x, z, w, d)
        else:
            z = parent.z2 if side == "south" else parent.z - d
            start, end = parent.x - w + min_shared, parent.x2 - min_shared
            pref = [parent.x, parent.x + (parent.w - w) / 2, parent.x2 - w]
            for x in _offsets(start, end, grid, pref):
                yield side, Box(x, z, w, d)


def _bbox(boxes) -> tuple[float, float, float, float]:
    boxes = list(boxes)
    return (min(b.x for b in boxes), min(b.z for b in boxes),
            max(b.x2 for b in boxes), max(b.z2 for b in boxes))


def _orientations(w: float, d: float) -> list[tuple[float, float]]:
    return [(w, d)] if abs(w - d) < EPS else [(w, d), (d, w)]


def _candidates(anchors: list[Box], w: float, d: float, cfg_layout: dict):
    """(rotated, box) touching any anchor with at least min_shared_wall, both orientations."""
    grid = float(cfg_layout["grid"])
    for rotated, (ww, dd) in enumerate(_orientations(w, d)):
        for anchor in anchors:
            min_shared = min(float(cfg_layout["min_shared_wall"]), ww, dd, anchor.w, anchor.d)
            for _side, box in candidate_positions(anchor, ww, dd, min_shared, grid):
                yield rotated, box


def _door_walls(box: Box, anchors: list[Box], door_w: float) -> tuple[int, float]:
    lengths = [sw[3] for sw in (shared_wall(a, box) for a in anchors) if sw]
    return sum(1 for length in lengths if length + EPS >= door_w), sum(lengths)


def _can_follow(box: Box, need: tuple[float, float, list[Box]], placed: list[Box], cfg_layout: dict) -> bool:
    """Is there still a free spot for a pending room touching `box` (and, if it has any, one of
    its other already-placed neighbours, so loops can close)?"""
    w, d, others = need
    door_w = float(cfg_layout["door_width"])
    for _rot, cand in _candidates([box], w, d, cfg_layout):
        if cand.overlaps(box) or any(cand.overlaps(o) for o in placed):
            continue
        if not others or _door_walls(cand, others, door_w)[0] > 0:
            return True
    return False


def best_position(anchors: list[Box], w: float, d: float, placed: dict[str, Box],
                  cfg_layout: dict, pending: list[tuple[float, float, list[Box]]] = ()) -> Box | None:
    """Free spot touching at least one anchor (an already-placed connected room).

    Preference, in order:
    1. door-wide shared walls with as many anchors as possible (loops get all their doors);
    2. one-step look-ahead: keep a free spot for each `pending` room that must touch this one
       (and, for loops such as living-dining-kitchen, an already-placed room as well);
    3. the most compact plan (smallest bounding box, then perimeter);
    4. the default orientation, then the longest shared walls, then candidate order.
    """
    door_w = float(cfg_layout["door_width"])
    others = list(placed.values())
    best, best_key = None, None
    for order, (rotated, box) in enumerate(_candidates(anchors, w, d, cfg_layout)):
        if any(box.overlaps(o) for o in others):
            continue
        n_doors, total = _door_walls(box, anchors, door_w)
        if best_key is not None and -n_doors > best_key[0]:
            continue  # cannot win: skip the expensive look-ahead
        n_future = sum(_can_follow(box, need, others, cfg_layout) for need in pending)
        x1, z1, x2, z2 = _bbox([*others, box])
        key = (-n_doors, -n_future, round((x2 - x1) * (z2 - z1), 6), round((x2 - x1) + (z2 - z1), 6),
               rotated, -round(total, 6), order)
        if best_key is None or key < best_key:
            best, best_key = box, key
    return best


def dedupe_connections(connections: list[Connection]) -> list[Connection]:
    """One connection per room pair (the most confident one), in first-seen order."""
    best: dict[frozenset, Connection] = {}
    order: list[frozenset] = []
    for c in connections:
        key = frozenset((c.a, c.b))
        if key not in best:
            order.append(key)
            best[key] = c
        elif c.confidence > best[key].confidence:
            best[key] = c
    return [best[k] for k in order]


HALLWAY_BASE_DOORS = 4       # a default-size hallway comfortably takes this many doors
HALLWAY_EXTRA_PER_DOOR = 1.5  # metres of extra length for each door beyond that


def room_size(room: Room, cfg_layout: dict, n_connections: int = 0) -> tuple[float, float]:
    """Default size for the room type. Hallways get longer when many rooms open off them."""
    sizes = cfg_layout["room_sizes"]
    w, d = (float(v) for v in sizes.get(room.room_type, sizes.get("other", [2.0, 2.0])))
    if room.room_type == "hallway" and n_connections > HALLWAY_BASE_DOORS:
        grid = float(cfg_layout["grid"])
        d = _snap(d + HALLWAY_EXTRA_PER_DOOR * (n_connections - HALLWAY_BASE_DOORS), grid)
    return w, d


def layout_floor(rooms: list[Room], connections: list[Connection], cfg_layout: dict):
    """Return (placed: id -> Box, unplaced ids). BFS from the hub over the connection graph."""
    if not rooms:
        return {}, []
    adj: dict[str, list[tuple[float, str]]] = {r.id: [] for r in rooms}
    for c in connections:
        if c.a in adj and c.b in adj and c.kind != "stairs":
            adj[c.a].append((c.confidence, c.b))
            adj[c.b].append((c.confidence, c.a))
    size = {r.id: room_size(r, cfg_layout, len(adj[r.id])) for r in rooms}

    hub = pick_hub(rooms)
    w, d = size[hub.id]
    placed: dict[str, Box] = {hub.id: Box(0.0, 0.0, w, d)}
    queue = deque([hub.id])
    while queue:
        cur = queue.popleft()
        # Most confident connections first, then by id for determinism.
        for _conf, nb in sorted(adj[cur], key=lambda t: (-t[0], t[1])):
            if nb in placed:
                continue
            # cur first, then nb's other placed neighbours in a stable order
            others = sorted({x for _c, x in adj[nb] if x in placed and x != cur})
            anchors = [placed[cur]] + [placed[x] for x in others]
            # rooms still to come that must touch nb (and maybe something already placed: loops);
            # keeping a free side for them stops a compact plan from boxing them out
            pending = []
            for y in sorted({y for _c, y in adj[nb] if y not in placed}):
                y_anchors = [placed[z] for _c, z in adj[y] if z in placed]
                pending.append((*size[y], y_anchors))
            box = best_position(anchors, *size[nb], placed, cfg_layout, pending)
            if box is not None:
                placed[nb] = box
                queue.append(nb)
    unplaced = [r.id for r in rooms if r.id not in placed]
    return placed, unplaced


def build_layout(group: GroupResult, cfg: dict, photo_index: dict | None = None,
                 labels_doc: dict | None = None) -> Layout:
    lcfg = cfg["layout"]
    height = float(lcfg["room_height"])
    door_w = float(lcfg["door_width"])
    floors: list[Floor] = []
    has_door: set[frozenset] = set()
    all_conns = dedupe_connections(group.connections)

    for level in sorted({r.floor for r in group.rooms}) or [0]:
        rooms = [r for r in group.rooms if r.floor == level]
        ids = {r.id for r in rooms}
        conns = [c for c in all_conns if c.a in ids and c.b in ids and c.kind != "stairs"]
        placed, unplaced = layout_floor(rooms, conns, lcfg)

        out_rooms: list[LayoutRoom] = []
        boxes = dict(placed)
        if unplaced:  # park unconnected rooms in a row below the plan
            x1, _z1, _x2, z2 = _bbox(placed.values())
            cx, cz = x1, z2 + 2.0
            for rid in unplaced:
                w, d = room_size(next(r for r in rooms if r.id == rid), lcfg)
                boxes[rid] = Box(cx, cz, w, d)
                cx += w + UNPLACED_GAP
        for r in rooms:
            b = boxes[r.id]
            out_rooms.append(LayoutRoom(
                id=r.id, name=r.name, room_type=r.room_type,
                x=round(b.x, 3), z=round(b.z, 3), width=b.w, depth=b.d, height=height,
                photo_ids=list(r.photo_ids), unplaced=r.id in unplaced,
            ))

        doors: list[Door] = []
        for c in conns:
            if c.a not in placed or c.b not in placed:
                continue
            sw = shared_wall(placed[c.a], placed[c.b])
            if sw and sw[3] + EPS >= door_w:
                wall, x, z, _len = sw
                doors.append(Door(a=c.a, b=c.b, x=round(x, 3), z=round(z, 3), wall=wall,
                                  width=door_w, confidence=c.confidence))
                has_door.add(frozenset((c.a, c.b)))
        floors.append(Floor(level=level, rooms=out_rooms, doors=doors))

    connections = [
        LayoutConnection(a=c.a, b=c.b, kind=c.kind, confidence=c.confidence, evidence=c.evidence,
                         has_door=frozenset((c.a, c.b)) in has_door)
        for c in all_conns
    ]

    photos: dict[str, PhotoEntry] = {}
    labels = (labels_doc or {}).get("labels", {})
    failed = set((labels_doc or {}).get("failed", []))
    for pid, entry in ((photo_index or {}).get("photos", {})).items():
        photos[pid] = PhotoEntry(file=entry["file"], original=entry.get("original", ""),
                                 label=labels.get(pid), label_failed=pid in failed)

    return Layout(floors=floors, connections=connections, photos=photos,
                  unassigned_photo_ids=list(group.unassigned_photo_ids))


def layout_project(project: Path, cfg: dict, log=print) -> Layout:
    from .grouping import load_rooms
    from .labeling import load_labels
    from .prepare import load_index

    project = Path(project)
    layout = build_layout(load_rooms(project), cfg, load_index(project), load_labels(project))
    (project / LAYOUT_FILE).write_text(json.dumps(layout.model_dump(), indent=2), encoding="utf-8")
    n_rooms = sum(len(f.rooms) for f in layout.floors)
    n_unplaced = sum(r.unplaced for f in layout.floors for r in f.rooms)
    n_doors = sum(len(f.doors) for f in layout.floors)
    log(f"layout: {n_rooms} rooms on {len(layout.floors)} floor(s), {n_doors} doors, "
        f"{n_unplaced} unplaced -> {project / LAYOUT_FILE}")
    return layout
