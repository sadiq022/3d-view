"""Pydantic models for photo labels, room grouping and the layout file.

Validation is lenient where models commonly drift (synonyms, out-of-range confidences)
and strict where the pipeline would break (missing room_type, dangling room references).
"""
from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ROOM_TYPES = (
    "living_room", "bedroom", "kitchen", "bathroom", "toilet", "balcony", "hallway",
    "dining_room", "study", "storage", "entrance", "exterior", "other",
)
RoomType = Literal[
    "living_room", "bedroom", "kitchen", "bathroom", "toilet", "balcony", "hallway",
    "dining_room", "study", "storage", "entrance", "exterior", "other",
]

_SYNONYMS = {
    "living": "living_room", "livingroom": "living_room", "lounge": "living_room",
    "sitting_room": "living_room", "family_room": "living_room", "drawing_room": "living_room",
    "bed_room": "bedroom", "master_bedroom": "bedroom", "guest_bedroom": "bedroom",
    "kids_room": "bedroom", "wc": "toilet", "restroom": "toilet", "powder_room": "toilet",
    "washroom": "bathroom", "bath": "bathroom", "ensuite": "bathroom", "en_suite": "bathroom",
    "corridor": "hallway", "hall": "hallway", "passage": "hallway", "foyer": "entrance",
    "entryway": "entrance", "entry": "entrance", "office": "study", "home_office": "study",
    "dining": "dining_room", "terrace": "balcony", "veranda": "balcony", "patio": "balcony",
    "closet": "storage", "utility": "storage", "utility_room": "storage", "laundry": "storage",
    "pantry": "storage", "outside": "exterior", "facade": "exterior", "building": "exterior",
}


def _norm_token(value: Any) -> str:
    return str(value or "").strip().lower().replace("-", "_").replace(" ", "_")


def normalize_room_type(value: Any) -> str:
    """Map a model's room type to the allowed list; anything unrecognised becomes 'other'."""
    s = _norm_token(value)
    if s in ROOM_TYPES:
        return s
    return _SYNONYMS.get(s, "other")


def normalize_exit_target(value: Any) -> str:
    s = _norm_token(value)
    if s in ROOM_TYPES:
        return s
    return _SYNONYMS.get(s, "unknown")


def clamp01(value: Any, default: float = 0.5) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    if v != v:  # NaN
        return default
    return max(0.0, min(1.0, v))


def _str_list(value: Any) -> List[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [s.strip() for s in value.split(",") if s.strip()]
    if isinstance(value, (list, tuple)):
        return [str(v).strip() for v in value if str(v).strip()]
    return [str(value)]


# ---------------------------------------------------------------- labels

class VisibleExit(BaseModel):
    model_config = ConfigDict(extra="ignore")

    kind: Literal["door", "opening", "window"] = "door"
    side: Literal["left", "right", "front", "back"] = "front"
    leads_to_guess: str = "unknown"
    confidence: float = 0.5

    @field_validator("kind", mode="before")
    @classmethod
    def _kind(cls, v: Any) -> str:
        s = _norm_token(v)
        if s in ("door", "opening", "window"):
            return s
        return "window" if "window" in s else ("door" if "door" in s else "opening")

    @field_validator("side", mode="before")
    @classmethod
    def _side(cls, v: Any) -> str:
        s = _norm_token(v)
        return s if s in ("left", "right", "front", "back") else "front"

    @field_validator("leads_to_guess", mode="before")
    @classmethod
    def _target(cls, v: Any) -> str:
        return normalize_exit_target(v)

    @field_validator("confidence", mode="before")
    @classmethod
    def _conf(cls, v: Any) -> float:
        return clamp01(v)


class PhotoLabel(BaseModel):
    model_config = ConfigDict(extra="ignore")

    photo_id: str
    room_type: RoomType
    features: List[str] = Field(default_factory=list)
    visible_exits: List[VisibleExit] = Field(default_factory=list)
    visible_through: List[str] = Field(default_factory=list)
    distinguishing: str = ""
    is_exterior_or_other: bool = False
    confidence: float = 0.5

    @field_validator("room_type", mode="before")
    @classmethod
    def _room_type(cls, v: Any) -> str:
        if v is None or (isinstance(v, str) and not v.strip()):
            raise ValueError("room_type is required")
        return normalize_room_type(v)

    @field_validator("features", "visible_through", mode="before")
    @classmethod
    def _lists(cls, v: Any) -> List[str]:
        return _str_list(v)

    @field_validator("visible_exits", mode="before")
    @classmethod
    def _exits(cls, v: Any) -> list:
        if v is None:
            return []
        if isinstance(v, dict):
            return [v]
        return [e for e in v if isinstance(e, dict)] if isinstance(v, list) else []

    @field_validator("distinguishing", mode="before")
    @classmethod
    def _dist(cls, v: Any) -> str:
        if isinstance(v, list):
            return ", ".join(str(x) for x in v)
        return str(v or "").strip()

    @field_validator("confidence", mode="before")
    @classmethod
    def _conf(cls, v: Any) -> float:
        return clamp01(v)


# ---------------------------------------------------------------- grouping

ConnectionKind = Literal["door", "opening", "stairs"]


class Room(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    name: str
    room_type: RoomType
    photo_ids: List[str] = Field(default_factory=list)
    floor: int = 0

    @field_validator("room_type", mode="before")
    @classmethod
    def _room_type(cls, v: Any) -> str:
        return normalize_room_type(v)


class Connection(BaseModel):
    model_config = ConfigDict(extra="ignore")

    a: str
    b: str
    kind: ConnectionKind = "door"
    confidence: float = 0.5
    evidence: str = ""

    @field_validator("kind", mode="before")
    @classmethod
    def _kind(cls, v: Any) -> str:
        s = _norm_token(v)
        if s in ("door", "opening", "stairs"):
            return s
        return "stairs" if "stair" in s else ("opening" if "open" in s or "arch" in s else "door")

    @field_validator("confidence", mode="before")
    @classmethod
    def _conf(cls, v: Any) -> float:
        return clamp01(v)


class GroupResult(BaseModel):
    model_config = ConfigDict(extra="ignore")

    rooms: List[Room]
    connections: List[Connection] = Field(default_factory=list)
    unassigned_photo_ids: List[str] = Field(default_factory=list)
    method: str = "rules"

    @model_validator(mode="after")
    def _check_refs(self) -> "GroupResult":
        ids = [r.id for r in self.rooms]
        if len(ids) != len(set(ids)):
            raise ValueError("room ids must be unique")
        seen: set[str] = set()
        for r in self.rooms:
            for pid in r.photo_ids:
                if pid in seen:
                    raise ValueError(f"photo {pid} is assigned to more than one room")
                seen.add(pid)
        idset = set(ids)
        for c in self.connections:
            if c.a not in idset or c.b not in idset:
                raise ValueError(f"connection {c.a}-{c.b} references an unknown room")
            if c.a == c.b:
                raise ValueError(f"connection {c.a}-{c.b} connects a room to itself")
        return self


# ---------------------------------------------------------------- layout

Wall = Literal["north", "south", "east", "west"]


class LayoutRoom(BaseModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    room_type: RoomType
    x: float  # min corner; +x = east
    z: float  # min corner; +z = south
    width: float = Field(gt=0)  # along x
    depth: float = Field(gt=0)  # along z
    height: float = Field(default=2.6, gt=0)
    photo_ids: List[str] = Field(default_factory=list)
    unplaced: bool = False


class Door(BaseModel):
    a: str
    b: str
    x: float  # centre of the opening
    z: float
    wall: Wall  # which wall of room `a` the door is in
    width: float = 0.9
    confidence: float = 0.5


class Floor(BaseModel):
    level: int
    rooms: List[LayoutRoom] = Field(default_factory=list)
    doors: List[Door] = Field(default_factory=list)


class LayoutConnection(BaseModel):
    a: str
    b: str
    kind: ConnectionKind = "door"
    confidence: float = 0.5
    evidence: str = ""
    has_door: bool = False


class PhotoEntry(BaseModel):
    file: str
    original: str = ""
    label: Optional[Dict[str, Any]] = None
    label_failed: bool = False


class Layout(BaseModel):
    version: int = 1
    estimated: Literal[True] = True
    floors: List[Floor]
    connections: List[LayoutConnection] = Field(default_factory=list)
    photos: Dict[str, PhotoEntry] = Field(default_factory=dict)
    unassigned_photo_ids: List[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check_refs(self) -> "Layout":
        """Catch broken files (hand edits, editor bugs) before they are saved or exported."""
        ids: set[str] = set()
        for floor in self.floors:
            for r in floor.rooms:
                if r.id in ids:
                    raise ValueError(f"room id {r.id} is used twice")
                ids.add(r.id)
        for floor in self.floors:
            for d in floor.doors:
                if d.a not in ids or d.b not in ids:
                    raise ValueError(f"door {d.a}-{d.b} references an unknown room")
        for c in self.connections:
            if c.a not in ids or c.b not in ids or c.a == c.b:
                raise ValueError(f"connection {c.a}-{c.b} references an unknown room")
        if self.photos:
            seen: set[str] = set()
            refs = [p for f in self.floors for r in f.rooms for p in r.photo_ids] + self.unassigned_photo_ids
            for pid in refs:
                if pid not in self.photos:
                    raise ValueError(f"photo {pid} is not in the photos list")
                if pid in seen:
                    raise ValueError(f"photo {pid} is listed more than once")
                seen.add(pid)
        return self
