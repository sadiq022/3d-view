"""Step 3: cluster photos into rooms and guess connections (rules + optional LLM)."""
from __future__ import annotations

import json
import re
from pathlib import Path

from .schemas import Connection, GroupResult, PhotoLabel, Room

ROOMS_FILE = "rooms.json"
NON_ROOM_TYPES = ("exterior", "other")
HUB_PREFERENCE = ("hallway", "living_room", "entrance")
FALLBACK_CONFIDENCE = 0.3

_STOPWORDS = {
    "a", "an", "and", "the", "with", "of", "on", "in", "at", "to", "for", "by", "is",
    "room", "photo", "visible", "some", "small", "large", "big",
}


def tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", (text or "").lower()) if t not in _STOPWORDS}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a and not b:
        return 1.0
    return len(a & b) / len(a | b)


def pretty_type(room_type: str) -> str:
    return room_type.replace("_", " ").capitalize()


def pick_hub(rooms: list[Room]) -> Room | None:
    for rt in HUB_PREFERENCE:
        for r in rooms:
            if r.room_type == rt:
                return r
    return rooms[0] if rooms else None


def rule_group(labels: list[PhotoLabel], cfg: dict) -> GroupResult:
    """Same room_type + similar `distinguishing` text -> same room."""
    gcfg = cfg.get("grouping", {})
    threshold = float(gcfg.get("similarity_threshold", 0.4))
    single = set(gcfg.get("single_instance_types", []))

    clusters: list[dict] = []  # {"type", "photo_ids", "token_sets"}
    unassigned: list[str] = []
    for lab in sorted(labels, key=lambda l: l.photo_id):
        if lab.room_type in NON_ROOM_TYPES or lab.is_exterior_or_other:
            unassigned.append(lab.photo_id)
            continue
        toks = tokens(lab.distinguishing)
        same_type = [c for c in clusters if c["type"] == lab.room_type]
        target = None
        if same_type and lab.room_type in single:
            target = same_type[0]
        elif same_type:
            best_score, best = max(
                ((max(jaccard(toks, ts) for ts in c["token_sets"]), c) for c in same_type),
                key=lambda pair: pair[0],
            )
            if best_score >= threshold:
                target = best
        if target is None:
            target = {"type": lab.room_type, "photo_ids": [], "token_sets": []}
            clusters.append(target)
        target["photo_ids"].append(lab.photo_id)
        target["token_sets"].append(toks)

    counts: dict[str, int] = {}
    for c in clusters:
        counts[c["type"]] = counts.get(c["type"], 0) + 1
    seen: dict[str, int] = {}
    rooms = []
    for i, c in enumerate(clusters, start=1):
        seen[c["type"]] = seen.get(c["type"], 0) + 1
        name = pretty_type(c["type"])
        if counts[c["type"]] > 1:
            name = f"{name} {seen[c['type']]}"
        rooms.append(Room(id=f"r{i}", name=name, room_type=c["type"], photo_ids=c["photo_ids"]))
    return GroupResult(rooms=rooms, connections=[], unassigned_photo_ids=unassigned, method="rules")


def infer_connections_from_exits(rooms: list[Room], labels: list[PhotoLabel]) -> list[Connection]:
    """A visible door/opening whose `leads_to_guess` matches exactly one other room type -> connection."""
    by_id = {l.photo_id: l for l in labels}
    by_type: dict[str, list[Room]] = {}
    for r in rooms:
        by_type.setdefault(r.room_type, []).append(r)

    best: dict[frozenset, Connection] = {}
    for room in rooms:
        for pid in room.photo_ids:
            lab = by_id.get(pid)
            if lab is None:
                continue
            for ex in lab.visible_exits:
                if ex.kind == "window" or ex.leads_to_guess in ("unknown", room.room_type):
                    continue
                targets = [t for t in by_type.get(ex.leads_to_guess, []) if t.floor == room.floor]
                if len(targets) != 1:  # none, or ambiguous (e.g. "bedroom" with two bedrooms)
                    continue
                other = targets[0]
                key = frozenset((room.id, other.id))
                conn = Connection(
                    a=room.id, b=other.id,
                    kind="door" if ex.kind == "door" else "opening",
                    confidence=ex.confidence,
                    evidence=f"{pid} shows a {ex.kind} on the {ex.side} leading to {ex.leads_to_guess}",
                )
                if key not in best or conn.confidence > best[key].confidence:
                    best[key] = conn
    return sorted(best.values(), key=lambda c: (c.a, c.b))


def hub_fallback_connections(rooms: list[Room]) -> list[Connection]:
    """Every room connects to its floor's hub (hallway / living room), with low confidence."""
    conns = []
    for level in sorted({r.floor for r in rooms}):
        floor_rooms = [r for r in rooms if r.floor == level]
        hub = pick_hub(floor_rooms)
        for r in floor_rooms:
            if hub and r.id != hub.id:
                conns.append(Connection(a=hub.id, b=r.id, kind="door", confidence=FALLBACK_CONFIDENCE,
                                        evidence="fallback: assumed to connect to the hub room"))
    return conns


def _check_against_labels(result: GroupResult, labels: list[PhotoLabel]) -> GroupResult:
    known = {l.photo_id for l in labels}
    assigned: set[str] = set()
    for r in result.rooms:
        unknown = [p for p in r.photo_ids if p not in known]
        if unknown:
            raise ValueError(f"room {r.id} references unknown photos {unknown}")
        assigned.update(r.photo_ids)
    result.unassigned_photo_ids = sorted(known - assigned)
    return result


def group_photos(labels: list[PhotoLabel], provider, cfg: dict, log=print) -> GroupResult:
    """Ask the provider to group; if its answer is unusable, fall back to rules + hub connections."""
    try:
        raw = provider.group_rooms([l.model_dump() for l in labels])
        result = GroupResult.model_validate(raw)
        result = _check_against_labels(result, labels)
        if result.method == "rules":
            result.method = provider.name
        return result
    except Exception as e:  # noqa: BLE001 - any failure here means "use the fallback"
        log(f"group: provider grouping unusable ({str(e).splitlines()[0][:200]}); using rule-based fallback")
        result = rule_group(labels, cfg)
        result.connections = hub_fallback_connections(result.rooms)
        result.method = "rules-fallback"
        return result


def group_project(project: Path, provider, cfg: dict, log=print) -> GroupResult:
    from .labeling import load_labels

    doc = load_labels(project)
    labels = [PhotoLabel.model_validate(d) for d in doc["labels"].values()]
    result = group_photos(labels, provider, cfg, log=log)
    result.unassigned_photo_ids = sorted(set(result.unassigned_photo_ids) | set(doc.get("failed", [])))
    Path(project, ROOMS_FILE).write_text(json.dumps(result.model_dump(), indent=2), encoding="utf-8")
    log(f"group: {len(result.rooms)} rooms, {len(result.connections)} connections ({result.method})")
    return result


def load_rooms(project: Path) -> GroupResult:
    path = Path(project) / ROOMS_FILE
    if not path.is_file():
        raise FileNotFoundError(f"{path} not found: run `group` first")
    return GroupResult.model_validate_json(path.read_text(encoding="utf-8"))
