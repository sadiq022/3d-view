"""Step 2: one model call per photo -> validated JSON labels (labels.json)."""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from pydantic import ValidationError

from .prepare import load_index
from .prompts import LABEL_PROMPT, RETRY_SUFFIX
from .providers import InvalidJSON, PhotoMeta, Provider, ProviderError
from .schemas import PhotoLabel

LABELS_FILE = "labels.json"


@dataclass
class LabelOutcome:
    label: PhotoLabel | None
    first_try_valid: bool
    attempts: int
    latency_s: float
    errors: list[str] = field(default_factory=list)


def _short(err: Exception) -> str:
    return str(err).splitlines()[0][:200]


def label_one(provider: Provider, image_bytes: bytes, meta: PhotoMeta) -> LabelOutcome:
    """Call the provider; on invalid JSON / schema retry once with a stricter prompt."""
    errors: list[str] = []
    t0 = time.perf_counter()
    for attempt, prompt in enumerate((LABEL_PROMPT, LABEL_PROMPT + RETRY_SUFFIX), start=1):
        try:
            raw = provider.label_photo(image_bytes, prompt, meta)
            label = PhotoLabel.model_validate({**raw, "photo_id": meta.photo_id})
            return LabelOutcome(label, attempt == 1, attempt, time.perf_counter() - t0, errors)
        except (InvalidJSON, ValidationError) as e:
            errors.append(f"attempt {attempt}: {_short(e)}")
        except ProviderError as e:  # transport-level failure: providers already retried
            errors.append(f"attempt {attempt}: {_short(e)}")
            break
    return LabelOutcome(None, False, len(errors), time.perf_counter() - t0, errors)


def label_project(project: Path, provider: Provider, log=print) -> dict:
    project = Path(project)
    index = load_index(project)
    labels: dict[str, dict] = {}
    stats: dict[str, dict] = {}
    failed: list[str] = []
    for pid, entry in index["photos"].items():
        image = (project / entry["file"]).read_bytes()
        out = label_one(provider, image, PhotoMeta(pid, entry.get("original", "")))
        stats[pid] = {"first_try_valid": out.first_try_valid, "attempts": out.attempts,
                      "latency_s": round(out.latency_s, 3), "errors": out.errors}
        if out.label is None:
            failed.append(pid)
            log(f"label: {pid} ({entry.get('original', '')}) label_failed: {'; '.join(out.errors)}")
        else:
            labels[pid] = out.label.model_dump()
    doc = {
        "provider": provider.name,
        "model": provider.model,
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "labels": labels,
        "failed": failed,
        "stats": stats,
    }
    (project / LABELS_FILE).write_text(json.dumps(doc, indent=2), encoding="utf-8")
    log(f"label: {len(labels)} labelled, {len(failed)} failed ({provider.name}/{provider.model})")
    return doc


def load_labels(project: Path) -> dict:
    path = Path(project) / LABELS_FILE
    if not path.is_file():
        raise FileNotFoundError(f"{path} not found: run `label` first")
    return json.loads(path.read_text(encoding="utf-8"))
