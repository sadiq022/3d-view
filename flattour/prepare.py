"""Step 1: resize photos, strip EXIF, assign ids p001, p002, ..."""
from __future__ import annotations

import io
import json
import shutil
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
INDEX_FILE = "photo_index.json"
MOCK_LABELS_FILE = "labels.mock.json"


def list_source_photos(src: Path) -> list[Path]:
    """Supported images directly inside src (not subfolders), sorted by filename."""
    return sorted(
        (p for p in src.iterdir() if p.is_file() and p.suffix.lower() in SUPPORTED_EXTS),
        key=lambda p: p.name.lower(),
    )


def process_image(data_or_path, max_long_side: int, quality: int) -> tuple[bytes, int, int]:
    """Return (jpeg_bytes, width, height): orientation applied, resized, no EXIF/metadata."""
    src = io.BytesIO(data_or_path) if isinstance(data_or_path, (bytes, bytearray)) else data_or_path
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)  # bake rotation in before EXIF is dropped
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            rgba = im.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[-1])
            im = bg
        else:
            im = im.convert("RGB")
        im.thumbnail((max_long_side, max_long_side), Image.LANCZOS)
        # Copy pixels into a fresh image so no metadata (EXIF, XMP, ICC) is carried over.
        clean = Image.new("RGB", im.size)
        clean.paste(im)
        buf = io.BytesIO()
        clean.save(buf, "JPEG", quality=quality, optimize=True)
        return buf.getvalue(), clean.width, clean.height


def prepare(src: Path, project: Path, cfg: dict, log=print) -> dict:
    """Process every photo in src into project/photos and write project/photo_index.json."""
    src, project = Path(src), Path(project)
    if not src.is_dir():
        raise FileNotFoundError(f"Photo folder not found: {src}")
    photos = list_source_photos(src)
    if not photos:
        raise ValueError(f"No jpg/jpeg/png/webp photos found in {src}")

    out_dir = project / "photos"
    out_dir.mkdir(parents=True, exist_ok=True)
    max_side = int(cfg["image"]["max_long_side_px"])
    quality = int(cfg["image"]["jpeg_quality"])

    index: dict = {"source": str(src), "photos": {}, "skipped": []}
    for path in photos:
        try:
            data, w, h = process_image(path, max_side, quality)
        except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as e:
            index["skipped"].append({"original": path.name, "reason": str(e).splitlines()[0][:200]})
            log(f"prepare: skipping unreadable image {path.name}")
            continue
        pid = f"p{len(index['photos']) + 1:03d}"
        rel = f"photos/{pid}.jpg"
        (project / rel).write_bytes(data)
        index["photos"][pid] = {"file": rel, "original": path.name, "width": w, "height": h}
    if not index["photos"]:
        raise ValueError(f"None of the {len(photos)} images in {src} could be read")
    (project / INDEX_FILE).write_text(json.dumps(index, indent=2), encoding="utf-8")

    mock_src = src / MOCK_LABELS_FILE
    if mock_src.is_file() and mock_src.resolve() != (project / MOCK_LABELS_FILE).resolve():
        shutil.copyfile(mock_src, project / MOCK_LABELS_FILE)

    skipped = f", {len(index['skipped'])} skipped" if index["skipped"] else ""
    log(f"prepare: {len(index['photos'])} photos{skipped} -> {out_dir}")
    return index


def load_index(project: Path) -> dict:
    path = Path(project) / INDEX_FILE
    if not path.is_file():
        raise FileNotFoundError(f"{path} not found: run `prepare` first")
    return json.loads(path.read_text(encoding="utf-8"))
