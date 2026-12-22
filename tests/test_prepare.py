"""Milestone 2: resize, EXIF strip, numbering."""
import json

import pytest
from PIL import Image

from flattour.prepare import list_source_photos, prepare, process_image

GPS_IFD = 0x8825
ORIENTATION = 0x0112
MAKE = 0x010F


def make_jpeg_with_exif(path, size=(4000, 3000), orientation=None):
    im = Image.new("RGB", size, (200, 30, 30))
    # Put a marker in the top-left so orientation can be checked after rotation.
    im.paste((0, 0, 255), (0, 0, size[0] // 4, size[1] // 4))
    exif = Image.Exif()
    exif[MAKE] = "SecretPhoneCo"
    if orientation:
        exif[ORIENTATION] = orientation
    gps = exif.get_ifd(GPS_IFD)
    gps[1], gps[2] = "N", (52.0, 31.0, 12.5)
    gps[3], gps[4] = "E", (13.0, 24.0, 2.0)
    im.save(path, "JPEG", exif=exif.tobytes())
    return path


def assert_no_metadata(path):
    raw = path.read_bytes()
    assert b"Exif" not in raw and b"SecretPhoneCo" not in raw and b"http://ns.adobe.com/xap" not in raw
    with Image.open(path) as im:
        assert len(im.getexif()) == 0
        assert "exif" not in im.info and "icc_profile" not in im.info and "xmp" not in im.info


def test_exif_and_gps_are_stripped(tmp_path, cfg):
    src = tmp_path / "src"
    src.mkdir()
    photo = make_jpeg_with_exif(src / "living.jpg")
    with Image.open(photo) as im:  # sanity: the input really has GPS + camera make
        assert im.getexif()[MAKE] == "SecretPhoneCo" and im.getexif().get_ifd(GPS_IFD)

    project = tmp_path / "proj"
    index = prepare(src, project, cfg, log=lambda m: None)
    out = project / index["photos"]["p001"]["file"]
    assert_no_metadata(out)
    with Image.open(out) as im:
        assert max(im.size) <= 1024 and im.format == "JPEG"
        assert im.size == (1024, 768)


def test_exif_orientation_is_applied_before_stripping(tmp_path):
    path = make_jpeg_with_exif(tmp_path / "rot.jpg", size=(2000, 1000), orientation=6)
    data, w, h = process_image(path, 1024, 85)
    assert (w, h) == (512, 1024)  # landscape pixels + "rotate 90" tag -> portrait output
    out = tmp_path / "out.jpg"
    out.write_bytes(data)
    assert_no_metadata(out)
    with Image.open(out) as im:
        # orientation 6 rotates the top-left marker to the top-right
        r, g, b = im.getpixel((w - 10, 10))
        assert b > 200 and r < 60


def test_png_alpha_and_webp(tmp_path, cfg):
    src = tmp_path / "src"
    src.mkdir()
    Image.new("RGBA", (300, 200), (0, 0, 0, 0)).save(src / "b.png")
    Image.new("RGB", (2048, 512), (10, 200, 10)).save(src / "c.webp")
    project = tmp_path / "proj"
    index = prepare(src, project, cfg, log=lambda m: None)
    p1, p2 = (project / index["photos"][p]["file"] for p in ("p001", "p002"))
    with Image.open(p1) as im:
        assert im.size == (300, 200)          # small images are not upscaled
        assert im.getpixel((5, 5))[0] > 240   # transparency -> white background
    with Image.open(p2) as im:
        assert im.size == (1024, 256)
        assert im.mode == "RGB" and im.format == "JPEG"


def test_numbering_sorting_and_filtering(tmp_path, cfg):
    src = tmp_path / "src"
    src.mkdir()
    for name in ["Kitchen.JPG", "bedroom_1_a.jpeg", "living_room_b.png", "Zbath.webp"]:
        Image.new("RGB", (64, 48)).save(src / name, format={"jpg": "JPEG", "jpeg": "JPEG"}.get(
            name.rsplit(".", 1)[1].lower(), name.rsplit(".", 1)[1].upper()))
    (src / "notes.txt").write_text("ignore me")
    (src / "video.mp4").write_bytes(b"\x00" * 10)
    (src / "sub").mkdir()
    Image.new("RGB", (64, 48)).save(src / "sub" / "hidden.jpg")
    (src / "labels.mock.json").write_text('{"photos": {}}')

    assert [p.name for p in list_source_photos(src)] == [
        "bedroom_1_a.jpeg", "Kitchen.JPG", "living_room_b.png", "Zbath.webp"]

    project = tmp_path / "proj"
    prepare(src, project, cfg, log=lambda m: None)
    index = json.loads((project / "photo_index.json").read_text())
    assert {pid: e["original"] for pid, e in index["photos"].items()} == {
        "p001": "bedroom_1_a.jpeg", "p002": "Kitchen.JPG", "p003": "living_room_b.png", "p004": "Zbath.webp"}
    assert sorted(p.name for p in (project / "photos").iterdir()) == [
        "p001.jpg", "p002.jpg", "p003.jpg", "p004.jpg"]
    assert (project / "labels.mock.json").is_file()


def test_unreadable_images_are_skipped(tmp_path, cfg):
    src = tmp_path / "src"
    src.mkdir()
    (src / "a_broken.jpg").write_bytes(b"not really a jpeg")
    Image.new("RGB", (64, 48)).save(src / "b_ok.jpg")
    messages = []
    index = prepare(src, tmp_path / "proj", cfg, log=messages.append)
    assert list(index["photos"]) == ["p001"] and index["photos"]["p001"]["original"] == "b_ok.jpg"
    assert index["skipped"][0]["original"] == "a_broken.jpg"
    assert any("a_broken.jpg" in m for m in messages)


def test_source_folder_is_not_modified(tmp_path, cfg):
    src = tmp_path / "src"
    src.mkdir()
    make_jpeg_with_exif(src / "x.jpg", size=(1200, 900))
    before = {p.name: p.read_bytes() for p in src.iterdir()}
    prepare(src, tmp_path / "proj", cfg, log=lambda m: None)
    assert {p.name: p.read_bytes() for p in src.iterdir()} == before


def test_errors(tmp_path, cfg):
    with pytest.raises(FileNotFoundError):
        prepare(tmp_path / "missing", tmp_path / "proj", cfg, log=lambda m: None)
    (tmp_path / "empty").mkdir()
    with pytest.raises(ValueError):
        prepare(tmp_path / "empty", tmp_path / "proj", cfg, log=lambda m: None)
    (tmp_path / "bad").mkdir()
    (tmp_path / "bad" / "x.jpg").write_bytes(b"junk")
    with pytest.raises(ValueError):
        prepare(tmp_path / "bad", tmp_path / "proj2", cfg, log=lambda m: None)


def test_max_side_comes_from_config(tmp_path, cfg):
    cfg["image"]["max_long_side_px"] = 500
    src = tmp_path / "src"
    src.mkdir()
    Image.new("RGB", (3000, 1500)).save(src / "a.jpg")
    index = prepare(src, tmp_path / "proj", cfg, log=lambda m: None)
    assert (index["photos"]["p001"]["width"], index["photos"]["p001"]["height"]) == (500, 250)
