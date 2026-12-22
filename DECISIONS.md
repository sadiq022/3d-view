# Decisions

Choices made where the spec was open or had to be adapted. Newest at the bottom.

## Setup (agreed with the user, 2026-12-22)
- **Python 3.10, not 3.11+.** The machine has 3.10.12 and the user chose not to install another
  Python. `requires-python = ">=3.10"`; code avoids 3.11-only features (`tomllib`, `typing.Self`).
- **Project root is `3D-view/`** (not a `flat-tour/` subfolder). Dependencies live only in `.venv/`.
- **Three.js will be vendored** into `viewer/vendor/` so the exported tour works offline.
- **Real provider order:** Groq `qwen/qwen3.8-27b` first (key verified, image input works), then the
  user's local llama.cpp server (`http://localhost:8000/v1`, `models/Qwen3.8-27B-UD-Q4_K_XL.gguf`,
  vision enabled) as fallback. The spec's Ollama default was replaced by this server.

## Milestone 1
- **Project folder.** `prepare`/`run-all` take a photo folder and write to `--out`
  (default `projects/<folder name>`, or the folder itself if it is already inside `projects/`).
  The source folder is never modified. Other commands take the project folder.
- **`labels.mock.json`** is keyed by original filename (photo id or stem also accepted), may carry
  `floor` and `true_room` (used only by mock/tests). It is copied into the project by `prepare`.
- **Remote providers are refused without `--confirm-send`** (spec says "print a warning"; refusing is
  safer). `mock` and `local` never need it because nothing leaves the machine.
- **Lenient label validation.** Room-type synonyms are mapped (`lounge` → `living_room`, `WC` →
  `toilet`), unknown types become `other`, confidences are clamped to 0..1, bad exit sides become
  `front`. A missing/empty `room_type` is invalid and triggers the retry.
- **Grouping.** Token-overlap (Jaccard) of `distinguishing` ≥ 0.4 joins a room. `living_room`,
  `kitchen`, `hallway`, `entrance`, `dining_room` are single-instance by default (all photos merge),
  configurable. `exterior`/`other` photos and failed labels go to `unassigned_photo_ids`.
- **Connections from exits (rules).** A door/opening whose `leads_to_guess` matches exactly one room
  of that type on the same floor becomes a connection; ambiguous ones (e.g. "bedroom" with two
  bedrooms) are skipped. Windows are ignored. This is what the mock provider uses.
- **Layout coordinates.** `x, z` is a room's min corner; +x = east, +z = south; door `x, z` is the
  centre of the opening and `wall` is the wall of room `a`. Each floor's hub is at the origin.
- **Placement.** Candidates are grid-snapped positions touching the parent with ≥ 1 m shared wall;
  the one giving the smallest bounding box wins (ties: shorter perimeter, longer shared wall).
- **Doors only where walls are shared.** A connection that closes a cycle may not end up adjacent;
  it then has `has_door: false` in `layout.connections` instead of a door.
- **Stairs** connections are kept but not used for placement; each floor is laid out separately.
- **Unplaced rooms** sit in a row 2 m below the plan with `unplaced: true`.

## Milestone 2
- **Rotation before stripping.** The EXIF orientation tag is applied to the pixels first, then all
  metadata (EXIF incl. GPS and camera info, XMP, ICC profile) is dropped by copying the pixels into
  a fresh image. Without this, phone photos would come out sideways.
- **No upscaling.** Images smaller than `max_long_side_px` keep their size.
- **Transparency** (PNG/WebP with alpha) is flattened onto white, since JPEG has no alpha.
- **Unreadable images are skipped**, listed under `skipped` in `photo_index.json`, and the run
  continues. Ids stay consecutive (`p001`, `p002`, ...) over the photos that were read. If none can
  be read, `prepare` fails.
- **Only the top level of the folder is scanned** (no subfolders); sorting is by filename,
  case-insensitive. Videos are ignored until milestone 8.
- **Re-running `prepare` into the same project** overwrites `p001.jpg ...` and rewrites
  `photo_index.json`; leftover higher-numbered files from an earlier, larger run are not deleted,
  but nothing reads them because `photo_index.json` is the source of truth.

## Milestone 3
- **Placement scoring** (replaces the milestone 1 rule). For each room, candidate spots touch any
  already-placed room it connects to, in both orientations. The winner is chosen by, in order:
  1. most door-wide shared walls with connected rooms (so loops like living-dining-kitchen close);
  2. one-step look-ahead: most rooms still to come that keep a free spot next to it (and next to
     their other placed neighbour, for loops). Without this, the compact plan boxed rooms in and a
     30-room chain lost 12 rooms;
  3. smallest bounding box, then shortest perimeter;
  4. default orientation, longest shared walls, candidate order (deterministic).
- **Rooms may be rotated 90°** (width and depth swapped) when that fits better. Sizes are still the
  defaults from `config.yaml`.
- **Hallways grow with their doors.** A hallway with more than 4 connections gets 1.5 m extra length
  per extra door (a 3BHK hallway with 6 doors becomes 1.5 x 7 m). Corridor length is unknown from
  photos anyway, and without this the default 1.5 x 4 m hallway could not hold a 3BHK. Other room
  types never change size.
- **Rooms that cannot fit next to any connected room** (e.g. 12 bedrooms around a small bathroom) are
  flagged `unplaced` and parked below the plan, rather than "pushed outward" to a spot with no
  shared wall. A visible "unplaced" flag tells the user to fix it; a far-away room would not.
- **Duplicate connections** (A-B reported twice) are merged, keeping the most confident one.
- **A "door" between rooms on different floors** is kept as a connection but never drawn.
- **Fixtures** live in `tests/fixtures/*.json` as `rooms.json`-style documents, so the viewer can
  load them too.

## Milestone 4
- **Three.js 0.188.0** (MIT) is vendored in `viewer/vendor/three/`: `three.module.js`,
  `three.core.js`, `OrbitControls`, `CSS2DRenderer` (about 2.2 MB, unminified because this release
  ships no minified build). No CDN is used anywhere.
- **Bare import specifiers.** Viewer modules import `three`, `three/addons/...` and
  `flattour/...` through an import map, never relative paths, so `export` can swap in inlined
  copies.
- **`serve` port is 8765** (8000 is the local model server) and binds to 127.0.0.1 by default.
  It serves only the viewer folder, `layout.json` and `photos/<file>`; labels, the photo index,
  sources and `.env` are not reachable (tested, including `..` tricks).
  On this machine, use `http://127.0.0.1:8765/` from Windows; browsers also accept `localhost`.
- **Walls** are drawn by each room inside its own box (0.1 m thick), so a shared wall is two thin
  walls side by side and never flickers. Door gaps are cut in both rooms' walls, with a lintel
  above 2.1 m in full-height mode.
- **"Low walls" is on by default** (walls at 45 % height, no lintels) so rooms are visible in 3D.
- **Connection lines** go room centre → door → room centre: solid when confidence ≥ 0.5, orange
  dashed below 0.5, red dashed when the rooms do not touch (no door), purple dashed for stairs.
- **Unplaced rooms** are translucent with a red dashed outline and an "unplaced" tag.
  **Rooms without photos** get a "no photos" tag and say so in the panel.
- **Several floors** open on the ground floor. "All floors" puts the floors side by side (in both
  views) with a heading each; stacking them hid one behind the other from every useful angle.
- **Rendering is on demand** (only when something changes), so an idle viewer does not keep the
  GPU busy next to the model server.
- **The legend is collapsed by default**: unplaced rooms are parked bottom-left, where an open
  legend would cover them.
- **Room names and labels are inserted as text, never as HTML**, since they come from a model.

## Milestone 5
- **Rooms and connections are the source of truth; doors are derived.** After every edit the doors
  are recomputed with the same rule as the Python layout (a connection gets a 0.9 m door centred
  on a shared wall of at least 0.9 m). So "add a door" means "add a connection"; the gap appears
  once the rooms touch. A test checks the JS and Python rules give identical doors.
- **The editing logic is a separate pure module** (`viewer/model.js`, no DOM, no three.js), written
  in ES2019 so the Node 12 in WSL can test it (`tests/js/model_tests.mjs`, run from pytest and
  skipped if Node is missing). `viewer/package.json` only marks the folder as ES modules for Node.
- **Dragging and the resize handle work in the top view only.** In 3D, the panel's numeric fields
  still work. Entering edit mode switches to the top view.
- **Snapping**: 0.25 m grid, then flush against (or aligned with) a neighbouring room's edge when
  within 0.3 m. Overlaps are allowed but reported in the status line and the room's panel.
- **Moving an unplaced room clears its "unplaced" flag.**
- **Undo/redo** keeps full snapshots of the layout (up to 100); cheap at flat sizes.
- **Save writes to the project** through `PUT /layout.json`: validated against the stricter
  `Layout` schema (unique ids, valid references, positive sizes, each photo listed once), written
  atomically, previous file kept as `layout.backup.json` (one backup, replaced on each save).
  Only same-origin `application/json` requests are accepted, so another website open in the
  browser cannot overwrite it. **Download** and **Load** work everywhere, including the exported file.
- **Delete room** asks for a second click instead of a dialog, and can be undone.
- **`?selftest=1`** loads `viewer/selftest.js`, an in-browser check that drives the real UI with
  synthetic events (22 checks, including Save). It is never loaded otherwise.

## Photo tour (user request, before milestone 6)
- **The user chose option B** of four (A walk the box model, B photo tour, C 360° photos, D 3D
  from video): real photos with arrows from room to room, no new input needed from owners.
  A, C and D stay possible later.
- **Arrows come from data we already have**: each photo's `visible_exits` (side + room type it
  leads to) matched against the room's connections. A side pointing at a type with two connected
  rooms (e.g. "bedroom" from the hallway) shows both. Windows, "unknown" and types with no
  connection give no arrow. Stairs never become arrows (the photos can't say where they are);
  they are listed under "other ways".
- **Every connection is always reachable** from every photo ("other ways from here"), so poor
  labels never trap the visitor. A test checks this for every photo of the demo flat.
- **Arrival photo**: prefer the photo whose exit back to where you came from is "back" (the door
  is behind the camera), then any photo that doesn't show that door, then the first photo.
- **Arrow positions are fixed screen zones** (left edge, right edge, centre for "front", bottom
  centre for "back"), not points on the image: the labels give a side, not coordinates.
- **Navigation logic is pure** (`viewer/tourlogic.js`, ES2019) and tested with Node
  (`tests/js/tour_tests.mjs`, 11 tests); `viewer/tour.js` only draws.
- **Keys handled by the tour stop there** (Esc closes the tour without also clearing the plan's
  selection, a bug the browser self-test caught).
- Per-photo arrow editing (moving an arrow to another side) is not built yet; fixing connections
  in the editor is the way to correct where arrows lead.

## Walk view (user request: option A, the spec's milestone 8 walk mode, pulled forward)
- **One source of truth for walls.** `viewer/walklogic.js` `wallPieces()` computes each room's
  wall pieces and door gaps; the scene draws exactly those and walk mode collides with exactly
  those, so what you see is what stops you.
- **Collision**: the walker is a 0.22 m circle against axis-aligned wall boxes, with sliding along
  walls and sub-steps so a fast move cannot tunnel through a 0.1 m wall. Door gaps are 0.9 m.
- **Click the floor to walk there**: a breadth-first route over the floor's doors, with a point
  just before and after each door so the walker lines up with the gap. Tests walk every door of
  the demo and of the 1BHK/2BHK/3BHK/duplex fixtures in both directions, and check that rooms
  sharing a wall without a door stay separate.
- **Drag to look** instead of pointer lock: works the same with a mouse and a finger, needs no
  permission, and leaves the cursor free for clicking photos and buttons.
- **Start**: centre of the entrance / hallway / living room, facing its most confident door.
- **Photos on the walls**: up to 6 per room, 1.1 m wide frames centred on solid wall pieces at
  1.5 m height, longest walls first, never over a door; textures load only when the walk view
  first shows that floor.
- **Walk view look**: walls switch from plan grey to warm off-white, ceilings appear, labels and
  connection lines hide; floors keep their room-type colours so the plan's legend still applies.
- **Stairs** are buttons that move you to the connected room on the other floor (there is no
  stair geometry to walk on).
- **Rendering**: the walk runs an animation loop only while the walk view is open, and draws only
  when you move or look.
- **Closing the photo tour from the walk** puts you in the room where the tour ended.
