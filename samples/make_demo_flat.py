"""Generate the placeholder demo flat (a 2BHK) used for offline testing.

Writes samples/demo-flat/*.jpg (simple drawn "rooms", clearly marked as placeholders)
and samples/demo-flat/labels.mock.json (what a perfect labeller would return).

    python samples/make_demo_flat.py
"""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent / "demo-flat"
W, H = 1600, 1200

# room key -> (display name, room_type, wall rgb, floor rgb, distinguishing, features)
ROOMS = {
    "hallway": ("Hallway", "hallway", (235, 235, 228), (150, 150, 150),
                "white walls, grey tiled floor, shoe rack", ["shoe rack", "coat hooks", "ceiling light"]),
    "living_room": ("Living room", "living_room", (226, 206, 170), (150, 110, 70),
                    "beige walls, grey sofa, wooden floor", ["grey sofa", "tv unit", "large window", "rug"]),
    "kitchen": ("Kitchen", "kitchen", (245, 245, 245), (70, 70, 70),
                "white cabinets, black countertop", ["white cabinets", "hob", "fridge", "black countertop"]),
    "bedroom_1": ("Bedroom 1", "bedroom", (95, 135, 200), (160, 120, 80),
                  "blue accent wall, double bed, striped curtains", ["double bed", "wardrobe", "window"]),
    "bedroom_2": ("Bedroom 2", "bedroom", (240, 240, 240), (175, 135, 95),
                  "white walls, single bed, study desk, plant", ["single bed", "study desk", "plant"]),
    "bathroom": ("Bathroom", "bathroom", (125, 185, 145), (205, 205, 205),
                 "green tiles, shower cabin, round mirror", ["shower cabin", "washbasin", "round mirror"]),
    "balcony": ("Balcony", "balcony", (185, 215, 240), (120, 120, 120),
                "potted plants, metal railing, city view", ["potted plants", "railing", "chair"]),
}

# photo file stem -> (room key, exits, floor)
# exits: (kind, side, leads_to_guess, confidence)
PHOTOS = {
    "hallway_a": ("hallway", [("opening", "front", "living_room", 0.7), ("door", "left", "bedroom", 0.5)]),
    "hallway_b": ("hallway", [("door", "right", "bathroom", 0.6), ("door", "left", "bedroom", 0.5)]),
    "living_room_a": ("living_room", [("opening", "back", "hallway", 0.7), ("window", "front", "unknown", 0.9)]),
    "living_room_b": ("living_room", [("opening", "right", "kitchen", 0.8)]),
    "living_room_c": ("living_room", [("door", "front", "balcony", 0.4)]),
    "kitchen_a": ("kitchen", [("opening", "left", "living_room", 0.8)]),
    "kitchen_b": ("kitchen", [("window", "front", "unknown", 0.8)]),
    "bedroom_1_a": ("bedroom_1", [("door", "left", "hallway", 0.6), ("window", "front", "unknown", 0.9)]),
    "bedroom_1_b": ("bedroom_1", []),
    "bedroom_2_a": ("bedroom_2", [("door", "front", "hallway", 0.6)]),
    "bedroom_2_b": ("bedroom_2", []),
    "bathroom_a": ("bathroom", [("door", "back", "hallway", 0.6)]),
    "bathroom_b": ("bathroom", []),
    "balcony_a": ("balcony", [("door", "back", "living_room", 0.4)]),
}


def font(size: int):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        return ImageFont.load_default()


def draw_photo(stem: str, room_key: str, exits) -> Image.Image:
    name, _rt, wall, floor, dist, _features = ROOMS[room_key]
    im = Image.new("RGB", (W, H), wall)
    d = ImageDraw.Draw(im)
    horizon = int(H * 0.68)
    d.rectangle([0, horizon, W, H], fill=floor)
    # perspective hints
    d.line([(0, H), (W * 0.2, horizon)], fill=(0, 0, 0), width=3)
    d.line([(W, H), (W * 0.8, horizon)], fill=(0, 0, 0), width=3)
    for kind, side, _to, _c in exits:
        x = {"left": 120, "right": W - 420, "front": W // 2 - 150, "back": W // 2 - 150}[side]
        if kind == "window":
            d.rectangle([x, 180, x + 300, 520], fill=(200, 230, 255), outline=(255, 255, 255), width=12)
        else:
            fill = (90, 60, 40) if kind == "door" else (30, 30, 30)
            d.rectangle([x, 260, x + 300, horizon], fill=fill)
    # a piece of "furniture" whose colour depends on the photo, so photos differ
    shade = sum(map(ord, stem)) % 80
    d.rounded_rectangle([W * 0.35, horizon - 160, W * 0.65, horizon + 120], radius=30,
                        fill=(60 + shade, 60 + shade, 70 + shade))
    d.rectangle([0, 0, W, 150], fill=(0, 0, 0))
    d.text((40, 30), "DEMO PLACEHOLDER PHOTO", font=font(48), fill=(255, 200, 0))
    d.text((40, 90), f"{name} - {stem}", font=font(40), fill=(255, 255, 255))
    d.rectangle([0, H - 90, W, H], fill=(0, 0, 0))
    d.text((40, H - 70), dist, font=font(40), fill=(255, 255, 255))
    return im


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    mock = {"_comment": "Ground-truth style labels for the mock provider. Keys are original filenames.",
            "photos": {}}
    for stem, (room_key, exits) in PHOTOS.items():
        draw_photo(stem, room_key, exits).save(OUT / f"{stem}.jpg", "JPEG", quality=85)
        name, rt, _w, _f, dist, features = ROOMS[room_key]
        mock["photos"][f"{stem}.jpg"] = {
            "room_type": rt,
            "features": features,
            "visible_exits": [{"kind": k, "side": s, "leads_to_guess": t, "confidence": c}
                              for k, s, t, c in exits],
            "visible_through": [],
            "distinguishing": dist,
            "is_exterior_or_other": False,
            "confidence": 0.9,
            "floor": 0,
            "true_room": name,
        }
    (OUT / "labels.mock.json").write_text(json.dumps(mock, indent=2), encoding="utf-8")
    print(f"wrote {len(PHOTOS)} photos + labels.mock.json to {OUT}")


if __name__ == "__main__":
    main()
