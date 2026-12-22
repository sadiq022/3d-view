# Flat Tour (prototype)

Turns a folder of photos of a flat into an **estimated, editable 3D home tour** in the browser.

> **Estimated layout. Edit to correct.** Room sizes are defaults, not measurements, and
> connections between rooms are guesses with confidence scores. This is not a scan.

Full build spec: [flat-tour-prototype-spec.md](flat-tour-prototype-spec.md). Choices made where the
spec was open: [DECISIONS.md](DECISIONS.md).

## Setup (WSL / Linux)

```bash
cd ~/3D-view
uv venv .venv --python /usr/bin/python3.10 --no-python-downloads   # uses the system Python
uv pip install --python .venv/bin/python -e ".[dev]"
cp .env.example .env        # then fill in only the keys you use
.venv/bin/python -m pytest -q
```

## Usage

```bash
# Whole pipeline, offline (writes projects/demo-flat/layout.json)
python -m flattour run-all ./samples/demo-flat --provider mock

# Step by step
python -m flattour prepare ~/photos/my-flat --out ./projects/my-flat
python -m flattour label ./projects/my-flat --provider groq --confirm-send
python -m flattour group ./projects/my-flat --provider groq
python -m flattour layout ./projects/my-flat

# Open the 3D viewer (then browse to http://127.0.0.1:8765/ in Chrome/Edge on Windows)
python -m flattour serve ./projects/my-flat        # --port to change; 8000 is the model server

# Coming in later milestones
python -m flattour export ./projects/my-flat       # milestone 6
python -m flattour eval ./eval/sets --providers mock,local,groq   # milestone 7
```

`--confirm-send` is required for any provider other than `mock` and `local`, because the photos
leave the machine.

### Project folder contents

| File | Written by | What |
|---|---|---|
| `photos/p001.jpg ...` | prepare | resized (long side ≤ 1024 px), EXIF stripped |
| `photo_index.json` | prepare | photo id → file, original filename, size |
| `labels.json` | label | per-photo labels, failures, per-photo stats (validity, latency) |
| `rooms.json` | group | rooms, connections with confidence + evidence |
| `layout.json` | layout | room boxes and doors per floor, photos, connections |

The demo flat in `samples/demo-flat/` is a set of drawn placeholder images (regenerate with
`python samples/make_demo_flat.py`) plus `labels.mock.json`, which the mock provider reads.

## Status

| Milestone | State |
|---|---|
| 1. Skeleton, schemas, mock provider, `run-all` | **done**: demo flat → 7 rooms, 6 doors, 0 unplaced |
| 2. Prepare step (resize, EXIF strip, numbering) | **done**: EXIF/GPS/XMP/ICC removed, EXIF rotation applied first, long side ≤ 1024, PNG/WebP/alpha handled, unreadable files skipped; 37 tests pass |
| 3. Layout algorithm | **done**: 1BHK, 2BHK, 3BHK (with a living-dining-kitchen loop) and duplex fixtures: no overlaps, every connected pair shares a wall with a door, hub at origin on each floor; 30-room stress cases place in < 0.1 s; 53 tests pass |
| 4. Viewer (read-only) | **done**: top-down and 3D views, walls with door gaps, floors coloured by room type, labels, banner; click a room for its photos (carousel + full-size view), connections with confidence and evidence; dashed low-confidence links, unplaced rooms and "no photos" rooms marked; floor picker; checked in Chrome on the demo flat and a duplex test layout; 68 tests pass |
| 5. Editor | **done**: drag rooms (0.25 m grid + snap to nearby walls), resize with a corner handle or numbers, rename, change type or floor, move photos, add/remove connections (doors appear where rooms share a wall), add/delete rooms, undo/redo, Save to the project (with backup), Download, Load; 13 Node model tests, 80 pytest tests, 22/22 in-browser self-test checks |
| 5b. Photo tour (added at the user's request, option B) | **done**: walk room to room through the real photos with arrows where the doors are, other ways out always listed, mini floor plan, Back; 11 Node tests, 32/32 in-browser self-test checks |
| 5c. Walk view (user request; the spec's milestone 8 walk mode, pulled forward) | **done**: first-person walk at 1.6 m through the estimated layout, solid walls, doors to pass through, click the floor to walk there (routes through doors), photos hung on the walls, stairs buttons, mini plan with your position; 12 Node test cases incl. every door on the demo and 4 fixtures, 40/40 in-browser self-test checks |
| 6. Export to `tour.html` | not started |
| 7. Real providers + eval harness | not started (Groq key verified: `qwen/qwen3.8-27b` accepts images) |
| 8. Stretch | not started |

What does not work yet: only the `mock` provider is implemented; `export` and `eval` print
"not implemented yet".

### Viewer controls

- **Top / 3D**: top view pans with the left mouse button, zooms with the wheel. 3D view rotates
  with the left button, pans with the right one.
- **Click a room** (or its label) for its photos and connections; click a photo to open it large
  (arrow keys to browse, Esc to close).
- **Floor**: shown for flats with several floors; "All floors" puts them side by side.
- **Low walls**: cut walls down so you can see into rooms in 3D.
- **Other photos**: photos not assigned to any room (exterior, unclear, labelling failed).
- Links: `?view=orbit`, `?floor=1`, `?room=r3`, `?photo=p004`, `?edit=1` open the viewer in that state.

### Walk view

Press **Walk** (or open `?view=walk`, or `?view=walk&room=r7` to start in a room). You stand at
eye height in the entrance/hallway, facing its main door.

- **Look**: drag with the mouse (or a finger).
- **Walk**: <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or the arrow keys (← → turn, ↑ ↓ walk),
  <kbd>Q</kbd>/<kbd>E</kbd> turn, <kbd>Shift</kbd> to go faster; on a phone, the arrow pad.
- **Click the floor** to walk there, even in another room: it finds the way through the doors.
- **Click a photo on a wall** to open it large. Each room shows up to 6 of its photos as frames.
- Walls are solid: you can only pass through the door gaps, so you cannot leave the flat.
- The panel shows **which room you are in**, buttons for **stairs** to other floors,
  **Photos of this room**, **Photo tour from here**, **Back to start** and **Exit walk** (or Esc).
- Rooms are the estimated boxes (default sizes, coloured floors): the walk shows how the flat
  flows, not what it looks like. The photos on the walls are the real look.

### Photo tour

Press **Photo tour** (starts at the entrance, hallway or living room) or **Start photo tour here**
in a room's panel. Links: `?tour=1`, `?tour=r3` (a room), `?tour=p004` (a photo).

- **Arrows on the photo** go through the doors the photo shows ("Bedroom 1, door, on the left").
  They come from each photo's `visible_exits` matched to the room's connections. Dashed orange
  arrows are low-confidence connections: check them.
- **You land facing into the room**: the photo taken with the door behind you if there is one,
  otherwise one that doesn't look back at the door.
- **Other ways from here** lists every connected room the photo doesn't show, so you can always
  continue; rooms without photos say so and still list their ways out (stairs included).
- **← / →** (or swipe) look at the room's other photos; **B** goes back; click the photo to open it
  large; click a room in the **mini plan** to jump there; **Esc** returns to the plan with that
  room selected.
- Fix wrong arrows by fixing connections in the editor; the tour always uses the current layout.

### Editing

Press **Edit** (it switches to the top view):

- **Move**: drag a room. It snaps to a 0.25 m grid and flush against walls within 0.3 m.
- **Resize**: drag the orange corner of the selected room, or type width and depth in the panel.
- **Rename, type, floor, position**: fields in the panel ("New floor" adds one).
- **Photos**: "Move this photo to…" under the carousel; "Add one of the other photos…" to pull
  in unassigned ones.
- **Connections**: "Remove" on each; "Connect to… / Add" to make one. A door is drawn as soon as
  the two rooms share at least 0.9 m of wall, so connect first, then drag them together.
- **Add room / Delete room** (delete needs a second click; its photos go to Other photos).
- **Undo / Redo** (Ctrl+Z, Ctrl+Y). The status shows overlapping rooms and unsaved changes.
- **Save** writes `layout.json` in the project (the previous one becomes `layout.backup.json`);
  **Download** gives you the file; **Load** opens a `layout.json`.

Developer check: `?selftest=1` drives the photo tour, the walk view and the editor in the browser
and prints 40 checks into the page. It saves, so only use it on a throwaway copy (e.g. `run-all ... --out projects/selftest-demo`).

## Known risks and honest limits

- Vision-language models label rooms well but guess spatial relations poorly. Connections are
  suggestions with confidence scores; low-confidence ones (< 0.5) will be drawn dashed.
- Room sizes are defaults, not measurements. Depth estimation is a possible later phase.
- Free-tier models can change, disappear or be rate-limited, and some free tiers may use prompts
  to improve their products.
- Photos may not cover every room; rooms with no photos are shown as such.
- Model names and prices come from research in December 2026 and may be out of date.
