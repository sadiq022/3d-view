"""Offline, deterministic provider.

Labels come from `labels.mock.json` in the project folder (keyed by original filename or
photo id), or are derived from the filename, e.g. `bedroom_1_a.jpg` -> bedroom, instance 1.
"""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from ..schemas import ROOM_TYPES, PhotoLabel
from .base import PhotoMeta, Provider

MOCK_FILE = "labels.mock.json"
# Longest first so "living_room" wins over shorter matches.
_TYPES_BY_LEN = sorted(ROOM_TYPES, key=len, reverse=True)


def label_from_filename(name: str) -> dict:
    stem = Path(name).stem.lower().replace("-", "_").replace(" ", "_")
    for rt in _TYPES_BY_LEN:
        if stem == rt or stem.startswith(rt + "_"):
            rest = stem[len(rt):].strip("_")
            m = re.match(r"(\d+)", rest)
            instance = m.group(1) if m else ""
            return {
                "room_type": rt,
                "features": [],
                "visible_exits": [],
                "visible_through": [],
                "distinguishing": f"mock {rt} {instance}".strip(),
                "is_exterior_or_other": rt in ("exterior", "other"),
                "confidence": 0.9,
            }
    return {
        "room_type": "other", "features": [], "visible_exits": [], "visible_through": [],
        "distinguishing": f"mock unknown {stem}", "is_exterior_or_other": True, "confidence": 0.2,
    }


class MockProvider(Provider):
    name = "mock"
    model = "mock"

    def __init__(self, cfg: dict, project_dir: Path | None = None):
        self.cfg = cfg
        self.entries: dict[str, dict] = {}
        if project_dir is not None:
            path = Path(project_dir) / MOCK_FILE
            if path.is_file():
                data = json.loads(path.read_text(encoding="utf-8"))
                self.entries = data.get("photos", data)
        self._floor_by_photo: dict[str, int] = {}

    def _lookup(self, meta: PhotoMeta) -> dict | None:
        for key in (meta.original_name, meta.photo_id, Path(meta.original_name).stem):
            if key and key in self.entries:
                return self.entries[key]
        return None

    def label_photo(self, image_bytes: bytes, prompt: str, meta: PhotoMeta | None = None) -> dict:
        meta = meta or PhotoMeta(photo_id="p000")
        entry = self._lookup(meta)
        if entry is not None:
            label = {k: v for k, v in entry.items() if k != "floor"}
            self._floor_by_photo[meta.photo_id] = int(entry.get("floor", 0))
        else:
            label = label_from_filename(meta.original_name or meta.photo_id)
        label["photo_id"] = meta.photo_id
        return label

    def group_rooms(self, photo_labels: list[dict]) -> dict:
        # Imported here to avoid a circular import (grouping uses providers).
        from ..grouping import infer_connections_from_exits, rule_group

        labels = [PhotoLabel.model_validate(d) for d in photo_labels]
        result = rule_group(labels, self.cfg)
        for room in result.rooms:
            floors = [self._floor_by_photo.get(pid, 0) for pid in room.photo_ids]
            room.floor = Counter(floors).most_common(1)[0][0] if floors else 0
        result.connections = infer_connections_from_exits(result.rooms, labels)
        result.method = "mock"
        return result.model_dump()
