"""Provider interface and shared helpers."""
from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass


class ProviderError(Exception):
    """A call failed (network, HTTP error, rate limit after retries...)."""


class ProviderUnavailable(ProviderError):
    """The provider cannot be used (missing API key, not implemented, server down)."""


class InvalidJSON(ProviderError):
    """The model answered, but not with a usable JSON object."""

    def __init__(self, message: str, raw: str = ""):
        super().__init__(message)
        self.raw = raw[:2000]  # never keep huge payloads around


@dataclass
class PhotoMeta:
    photo_id: str
    original_name: str = ""


class Provider(ABC):
    name: str = "base"
    model: str = ""

    @abstractmethod
    def label_photo(self, image_bytes: bytes, prompt: str, meta: PhotoMeta | None = None) -> dict:
        """Label one photo. Return the parsed JSON dict, or raise InvalidJSON / ProviderError."""

    @abstractmethod
    def group_rooms(self, photo_labels: list[dict]) -> dict:
        """Group labelled photos into rooms + connections. Return a dict shaped like GroupResult."""


_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)
_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


def parse_json_object(text: str) -> dict:
    """Extract one JSON object from a model reply (tolerates code fences and <think> blocks)."""
    if text is None:
        raise InvalidJSON("empty reply")
    s = _THINK_RE.sub("", str(text)).strip()
    s = _FENCE_RE.sub("", s).strip()
    try:
        obj = json.loads(s)
    except json.JSONDecodeError:
        start, end = s.find("{"), s.rfind("}")
        if start == -1 or end <= start:
            raise InvalidJSON("no JSON object found in reply", s)
        try:
            obj = json.loads(s[start:end + 1])
        except json.JSONDecodeError as e:
            raise InvalidJSON(f"invalid JSON: {e}", s) from e
    if not isinstance(obj, dict):
        raise InvalidJSON("reply is JSON but not an object", s)
    return obj
