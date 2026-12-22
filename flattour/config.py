"""Load config.yaml merged over built-in defaults."""
from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parent.parent

DEFAULTS: dict[str, Any] = {
    "provider": "mock",
    "models": {},
    "local": {"base_url": "http://localhost:8000/v1"},
    "image": {"max_long_side_px": 1024, "jpeg_quality": 85},
    "retries": 3,
    "grouping": {
        "similarity_threshold": 0.4,
        "single_instance_types": ["living_room", "kitchen", "hallway", "entrance", "dining_room"],
    },
    "layout": {
        "room_height": 2.6,
        "door_width": 0.9,
        "min_shared_wall": 1.0,
        "grid": 0.25,
        "room_sizes": {
            "living_room": [5.0, 4.0],
            "bedroom": [3.5, 3.5],
            "kitchen": [3.0, 3.0],
            "bathroom": [2.0, 2.0],
            "toilet": [1.2, 1.5],
            "balcony": [3.0, 1.5],
            "hallway": [1.5, 4.0],
            "dining_room": [3.5, 3.5],
            "study": [3.0, 3.0],
            "storage": [1.5, 1.5],
            "entrance": [1.5, 1.5],
            "exterior": [2.0, 2.0],
            "other": [2.0, 2.0],
        },
    },
    "export": {"max_long_side_px": 800},
}


def deep_merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = deep_merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def load_config(path: Path | None = None) -> dict:
    """Return defaults merged with the first config.yaml found (explicit path, cwd, repo root)."""
    candidates = [path] if path else [Path.cwd() / "config.yaml", REPO_ROOT / "config.yaml"]
    for candidate in candidates:
        if candidate and candidate.is_file():
            with open(candidate, encoding="utf-8") as fh:
                return deep_merge(DEFAULTS, yaml.safe_load(fh) or {})
    if path:
        raise FileNotFoundError(f"Config file not found: {path}")
    return copy.deepcopy(DEFAULTS)
