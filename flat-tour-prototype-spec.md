# Flat Tour Prototype: build spec for the coding agent

You are building a prototype that turns a folder of photos of a flat into an **estimated, editable 3D home tour** in the browser. Read this whole file first, then build in the order given in "Milestones". Do not skip ahead.

## 1. Goal

Real estate owners send photos (sometimes videos) of a flat. It is hard to tell **where is what**. The prototype takes those photos and produces:

1. Each photo labelled (room type, features, visible exits).
2. Photos grouped into rooms.
3. An **estimated** floor layout (rooms as boxes, connected by doors).
4. A browser 3D view of that layout, where the user can click a room to see its photos, and edit the layout (drag, resize, rename, reconnect, reassign photos).
5. Export of the tour as a single standalone HTML file.

The product reference is TourByPhoto (estimated, editable layout from listing photos, exported as interactive HTML). We do not know what model or technique TourByPhoto uses. Do not claim to copy it.

### Honesty rule (important)
This is a layout **estimate**, not a scan. Vision-language models are known to be weak at spatial reasoning (room sizes, how rooms connect). The UI must say "Estimated layout. Edit to correct." in a visible place. Never present dimensions as measured.

## 2. Non-goals for this prototype
- No exact geometry, no photogrammetry, no Gaussian splats, no depth models (a later phase).
- No user accounts, payments, database, or deployment.
- No importing from listing-site links.
- No AR/VR headset support (later).

## 3. Key decision: model provider is pluggable

The API key is **not available yet**. Build everything so it runs end to end with a **mock provider**, then swap in real providers by config only.

Providers to implement behind one interface `label_photo(image_bytes, prompt) -> dict` and `group_rooms(photo_labels) -> dict`:

| Provider id | Purpose | Auth env var | Notes |
|---|---|---|---|
| `mock` | Default. Offline, deterministic. | none | Reads labels from a sidecar `labels.mock.json` next to the photos, or derives them from the filename (e.g. `bedroom_1_a.jpg`). Lets the whole pipeline and viewer be built and tested without any API. |
| `openai` | Main real provider once the key arrives | `OPENAI_API_KEY` | Use the OpenAI **Responses API**, image sent as a base64 data URL (`input_image`). Model ID comes from config, never hardcoded. |
| `openrouter` | Free/cheap comparison | `OPENROUTER_API_KEY` | OpenAI-compatible chat completions at `https://openrouter.ai/api/v1`. Image as `image_url` content part. |
| `groq` | Optional comparison | `GROQ_API_KEY` | OpenAI-compatible at `https://api.groq.com/openai/v1`. Max images per request is small (3 to 5), so always send one image per call. |
| `gemini` | Free-tier start (sample photos only) | `GEMINI_API_KEY` | Use the official `google-genai` SDK, or Google's OpenAI-compatible endpoint if available (verify in Google's docs). Free tier content may be used to improve Google's products. |
| `mistral` | Cheap paid / possible free tier | `MISTRAL_API_KEY` | `https://api.mistral.ai/v1/chat/completions`. Mistral's docs show `image_url` as a plain string in examples; support both the string and the OpenAI-style `{"url": ...}` shape. |
| `local` | Private, free, no per-image cost | none (or optional) | Any OpenAI-compatible server: Ollama (`http://localhost:11434/v1`), LM Studio (`http://localhost:1234/v1`), vLLM (`http://localhost:8000/v1`). Base URL and model name come from config. Requires a **vision-capable** model, not a text-only one. |

Implementation tip: write one generic `OpenAICompatProvider` (chat completions with `image_url`) and reuse it for `openrouter`, `groq`, `mistral`, `local` and, if the endpoint works, `gemini`. Keep `openai` on the Responses API. Do not rely on `response_format` / JSON mode being supported everywhere: always validate the JSON yourself and retry once.

Model IDs seen in research (December 2026). **They change often and I have not tested any on flat photos, so treat them as starting points and make them config values:**
- OpenAI: `gpt-6-astra` (documented with text + image input). Cheaper OpenAI models were recommended for fixed-schema extraction, but their exact API names are unverified: the user will run `python test_openai_vision.py list` to see what the key can use.
- OpenRouter free: `nvidia/nemotron-3.5-super-vl:free`, `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`. Free-tier rate limits are not documented, so add retry with backoff.
- Groq: `qwen/qwen3.6-27b` was listed as a Preview model with image input; `qwen/qwen3.8-27b` also appears in the docs. Groq's docs also list `meta-models/muse-spark-open` (131K tokens, up to 5 images per request); I have not verified it in practice. One guide says the Qwen3.6-27B page allows 3 images per request while the general guide says 5, so stay at one image per call.
- OpenRouter: besides the two NVIDIA free models above, `openrouter/free` is a router that picks a free model for you. Avoid it in the evaluation, because the model behind it can change between calls and results won't be comparable. OpenRouter also lists paid vision models; pick one via config if the free ones are too weak.
- Gemini (Google): a free tier exists, and the pricing page says free-tier content is used to improve Google's products while paid-tier content is not. Model names listed there include `gemini-3.5-flash`, `gemini-3.6-flash`, `gemini-3.7-flash`, `gemini-3.8-flash` and `gemini-3.1-flash-lite`, but **which of them have free access, and the exact rate limits, I could not confirm**: check the AI Studio rate-limit page. An older community post gave 10 requests per minute and 250 per day for Gemini 2.5 Flash on the free tier, which is not current for these models. Paid input prices on the page range from about $0.75 to $2.70 per 1M tokens depending on model, and some change on 1 January 2027.
- Mistral: its docs list vision input for `mistral-small-latest`, `ministral-14b-latest`, `ministral-8b-2512` and `ministral-3b-2512`. Mistral Small 4 (multimodal, open weights, about $0.15 input / $0.6 output per 1M tokens), Mistral Large 3 (multimodal, about $0.5 / $1.5) and Mistral Medium 3.5 (native vision, $1.5 / $7.5) are listed on its pricing pages. A free API tier was announced in 2024; I could not confirm it is unchanged today.
- Local / self-hosted (best for real owners' photos, because nothing leaves the machine):
  - **Qwen3-VL** on Ollama: sizes 2B, 4B, 8B, 30B, 32B, 235B (`ollama pull qwen3-vl:8b`; needs Ollama 0.12.7 or newer). The 8B is the usual starting point for a laptop or small GPU, the 30B and 32B need roughly 18 to 21 GB. It was released in October 2025, so newer vision models may exist.
  - **Gemma** vision models via Ollama: `gemma3:4b` for very small GPUs; a guide also lists `gemma4:26b` (about 18 GB) and `gemma4:31b` (about 20 GB). Check the Ollama library for the current tags.
  - InternVL3.5-72B was the best open-source model in one 2026 spatial-reasoning benchmark (SpatiaLab), but it is too large for most local setups. That benchmark did not test flat photos.
  - If you already run a local Qwen server for text, check that the model you run is a **VL** (vision) variant; plain text Qwen models cannot read images.

### Suggested order for the first real runs (no OpenAI key needed)
1. `mock` to finish and test the whole pipeline and viewer.
2. `local` with `qwen3-vl:8b` (or the biggest Qwen3-VL the machine can run). Free, private, safe for real photos.
3. `gemini` free tier and `openrouter` NVIDIA free models, **with sample or permission-cleared photos only** because free tiers may train on prompts.
4. `groq` Qwen as a speed comparison (rate limits and the 3-image cap apply).
5. `mistral` and `openai` (GPT-6 Astra) as paid comparisons when budget allows.
Run all of them through the same eval set (section 7) and keep the best price/accuracy winner. Do not assume a bigger or newer model wins: I have not tested any of them on flat photos.

Config file `config.yaml` (no secrets in it):

```yaml
provider: mock            # mock | openai | openrouter | groq
models:
  openai: "gpt-6-astra"
  openrouter: "nvidia/nemotron-3.5-super-vl:free"
  groq: "qwen/qwen3.6-27b"
  gemini: "gemini-3.5-flash"      # check AI Studio for which model has free access
  mistral: "mistral-small-latest"
  local: "qwen3-vl:8b"
local:
  base_url: "http://localhost:11434/v1"   # Ollama; LM Studio is :1234, vLLM is :8000
image:
  max_long_side_px: 1024
  jpeg_quality: 85
retries: 3
```

Secrets only in `.env` (loaded with python-dotenv), with `.env` in `.gitignore` and a `.env.example` committed. Variables: `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY`. The `local` provider needs none. A provider whose key is missing must be skipped with a clear message, not crash the run.

## 4. Privacy and safety rules
- Strip EXIF (GPS, device info) from every image before it is sent anywhere or exported.
- Never put an API key in frontend code or in the exported HTML. All model calls happen in the Python backend or CLI.
- Print a warning when provider is not `mock` and the photos have not been marked as "OK to send" (a `--confirm-send` flag). Free tiers may use prompts to improve their products, so real owners' photos should only go to a provider whose data terms were checked.
- Do not log full base64 images.

## 5. Pipeline

```
photos/ (and optional videos)
  -> 1. prepare   : (video: extract frames) resize, strip EXIF, number photos
  -> 2. label     : one VLM call per photo -> JSON labels
  -> 3. group     : cluster photos into rooms; infer floors and connections (text-only call + rules)
  -> 4. layout    : rule-based estimate of room boxes and doors
  -> 5. scene     : layout.json -> Three.js scene
  -> 6. edit      : user fixes layout in the browser
  -> 7. export    : single standalone tour.html
```

### 5.1 prepare
- Accept jpg, jpeg, png, webp. Sort by filename.
- Resize so the long side is at most `max_long_side_px`, convert to JPEG, strip EXIF.
- Assign ids `p001`, `p002`, ...
- Videos (stretch goal, Milestone 7): extract one frame every 2 seconds with ffmpeg, drop near-duplicates, then continue as photos.

### 5.2 label (one image per call)
Send one photo per call. Ask for JSON only. Validate with a schema (pydantic). On invalid JSON, retry once with "Return only valid JSON", then mark the photo `label_failed` and keep going.

Per-photo label schema:

```json
{
  "photo_id": "p001",
  "room_type": "bedroom",
  "features": ["double bed", "window", "wardrobe"],
  "visible_exits": [
    {"kind": "door", "side": "left", "leads_to_guess": "hallway", "confidence": 0.5}
  ],
  "visible_through": ["bathroom door open on the right"],
  "distinguishing": "blue wall, wooden floor, curtains with stripes",
  "is_exterior_or_other": false,
  "confidence": 0.8
}
```

`room_type` must be one of: `living_room, bedroom, kitchen, bathroom, toilet, balcony, hallway, dining_room, study, storage, entrance, exterior, other`.
The `distinguishing` field matters: it is what lets us tell "bedroom 1" from "bedroom 2".

Labelling prompt (use as is, then tune):

```
You are labelling one photo of a flat for a home-tour app.
Return ONLY valid JSON, no other text, with exactly these keys:
room_type (one of: living_room, bedroom, kitchen, bathroom, toilet, balcony,
hallway, dining_room, study, storage, entrance, exterior, other),
features (list of short strings),
visible_exits (list of {kind: door|opening|window, side: left|right|front|back,
leads_to_guess: a room_type or "unknown", confidence: 0..1}),
visible_through (list of short strings describing what is seen through doors/openings),
distinguishing (one short phrase: wall colour, floor, notable furniture, to tell this room apart from similar rooms),
is_exterior_or_other (boolean),
confidence (0..1).
Only describe what is visible. If unsure, say "unknown" and lower the confidence.
```

### 5.3 group (text-only call + rules)
Input: all per-photo labels (no images). Goal: assign each photo to a room instance, name rooms ("Bedroom 1", "Bedroom 2"), guess floor, and guess connections.

1. Rule step first: photos with the same `room_type` and similar `distinguishing` text go together. Use simple text similarity (token overlap) as the baseline.
2. LLM step (text-only, cheap): give it the labels and ask for JSON:

```json
{
  "rooms": [
    {"id": "r1", "name": "Living room", "room_type": "living_room", "photo_ids": ["p001","p002"], "floor": 0}
  ],
  "connections": [
    {"a": "r1", "b": "r2", "kind": "door", "confidence": 0.6, "evidence": "p001 shows a door on the right leading to bedroom"}
  ]
}
```

3. Always keep `evidence` and `confidence`. Low-confidence connections (< 0.5) are drawn dashed in the UI so the user knows to check them.
4. If the LLM output is invalid, fall back to the rule-based grouping with no connections except "everything connects to the hallway/living room".

### 5.4 layout (rule-based, v0)
No ML here. Deterministic and easy to test.

- Default room sizes in metres (width x depth), editable in config: living_room 5x4, bedroom 3.5x3.5, kitchen 3x3, bathroom 2x2, toilet 1.2x1.5, balcony 3x1.5, hallway 1.5x4, dining_room 3.5x3.5, study 3x3, storage 1.5x1.5, entrance 1.5x1.5.
- Pick a "hub" room (hallway if present, else living room). Place the hub at the origin.
- Place connected rooms around the hub, walking the connection graph breadth-first, choosing a free side and snapping edges so shared walls line up. Avoid overlaps (simple AABB check; if overlap, try next side, then push outward).
- Rooms with no connection go in a row at the end, flagged "unplaced" (highlighted in the UI).
- Doors: a 0.9 m opening centred on the shared wall of connected rooms.
- Output `layout.json`:

```json
{
  "version": 1,
  "estimated": true,
  "floors": [
    {
      "level": 0,
      "rooms": [
        {"id": "r1", "name": "Living room", "room_type": "living_room",
         "x": 0, "z": 0, "width": 5, "depth": 4, "height": 2.6,
         "photo_ids": ["p001","p002"]}
      ],
      "doors": [
        {"a": "r1", "b": "r2", "x": 2.5, "z": 1.0, "wall": "east", "confidence": 0.6}
      ]
    }
  ],
  "photos": {"p001": {"file": "photos/p001.jpg", "label": {}}}
}
```

### 5.5 viewer (browser)
Static front end, no build step needed: one `index.html` + ES modules, Three.js from a CDN or vendored locally. Load `layout.json` and photos.

Required features:
- Top-down overview and an orbit 3D view (toggle). Floors/rooms with walls (thin boxes or extruded outline), a floor plane coloured by room type, and a text label above each room.
- Door gaps in walls.
- Click a room: side panel with its name, type, and a photo carousel. Clicking a photo opens it large.
- A visible banner: "Estimated layout. Edit to correct."
- Unplaced rooms and dashed low-confidence connections are visibly different.
- Walk mode (stretch): first-person camera at 1.6 m, WASD + mouse, collide with walls.

Editor (milestone 5):
- Drag a room to move it (snap to 0.25 m grid, optional snap to neighbour walls).
- Resize a room with handles or numeric inputs (width, depth).
- Rename room, change type, change floor.
- Move a photo to another room (drag in the side panel or a dropdown).
- Add/remove a door between two rooms.
- Undo/redo (simple history stack).
- Save/load `layout.json` (download and file picker).

### 5.6 export
`python -m flattour export <project_dir>` creates one `tour.html` that embeds the viewer, `layout.json`, and photos as base64 (downscaled, e.g. 800 px long side) so it opens by double-click, with no server and no API key inside.

## 6. Project structure

```
flat-tour/
  README.md
  config.yaml
  .env.example
  .gitignore            # .env, projects/, __pycache__
  pyproject.toml        # python >= 3.11
  flattour/
    __init__.py
    cli.py              # commands: prepare, label, group, layout, export, run-all, eval
    prepare.py
    schemas.py          # pydantic models for labels, rooms, layout
    prompts.py
    providers/
      base.py           # Provider interface
      mock.py
      openai_provider.py
      openrouter_provider.py
      groq_provider.py
      gemini_provider.py
      mistral_provider.py
      local_provider.py      # Ollama / LM Studio / vLLM via OpenAI-compatible API
    grouping.py
    layout.py
    export.py
  viewer/
    index.html
    app.js
    scene.js
    editor.js
    style.css
  eval/
    run_eval.py
    README.md
  samples/
    demo-flat/          # a few royalty-free or generated placeholder images + labels.mock.json
  tests/
    test_schemas.py
    test_grouping.py
    test_layout.py      # no overlaps, doors on shared walls, hub at origin
```

CLI examples the README must document:

```
python -m flattour run-all ./samples/demo-flat --provider mock
python -m flattour label ./projects/my-flat --provider openai --confirm-send
python -m flattour eval ./eval/sets --providers mock,local,gemini,openrouter,groq,mistral,openai
python -m flattour serve ./projects/my-flat      # serves the viewer locally
python -m flattour export ./projects/my-flat
```

## 7. Evaluation harness (needed to choose the model later)

The key question is: which model labels rooms well enough? Build this early.

- Input: a folder of photos from one flat plus `ground_truth.json` (hand-made: for each photo, the true `room_type` and true room name).
- For each provider/model, run the label step and report:
  - Room-type accuracy (% of photos with the correct type).
  - JSON validity rate (% valid on first try).
  - Grouping accuracy (are photos of the same room grouped together; use a simple pairwise precision/recall).
  - Mean latency per photo and a cost estimate if token usage is returned.
- Output a markdown table and a CSV to `eval/results/`.
- **Decision point:** if the best model gets room-type accuracy of about 90% or more on 30+ real photos, the VLM step is good enough for an MVP. If not, switch to a stronger paid model before building more. (This 90% bar is our working target, not a published standard.)
- The mock provider must pass this harness trivially, so the harness itself can be tested without an API.

## 8. Milestones (build in this order, each with an acceptance test)

1. **Skeleton + schemas + mock provider.** `run-all` on `samples/demo-flat` produces `layout.json` with the mock provider. Tests pass.
2. **Prepare step.** Resize, EXIF strip, numbering. Test: output has no EXIF and long side <= 1024.
3. **Layout algorithm.** Test on several fixtures (1BHK, 2BHK, 3BHK, duplex with two floors): no overlapping rooms, every connected pair shares a wall with a door, hub at origin.
4. **Viewer (read-only).** Renders `layout.json` for the demo flat; click room shows photos; banner visible.
5. **Editor.** Drag, resize, rename, move photos, add/remove doors, undo/redo, save/load.
6. **Export.** `tour.html` opens offline with double-click and works fully.
7. **Real providers + eval harness.** Start with `local`, `gemini`, `openrouter` and `groq` (no OpenAI key needed), then `mistral` and `openai`. Adapters with retries, rate-limit backoff, one-image-per-call, JSON validation. Integration tests must be skipped automatically if the key is missing. Do not ask the user for the key; read it from `.env`.
8. **Stretch:** video frame extraction; walk mode; WhatsApp-friendly share link text; a second layout strategy that asks the model to propose positions (compare against the rule-based one in the eval).

Stop after Milestone 6 if no API key is configured, report what works, and wait.

## 9. Known risks and honest limits (put these in the README)
- VLMs label rooms well but guess spatial relations poorly. Connections are suggestions with confidence scores.
- Room sizes are defaults, not measurements. Depth estimation (e.g. Depth Anything 3) is a possible later phase to improve sizes.
- Free-tier models can change, disappear, or be rate-limited, and some free tiers may use prompts to improve products.
- Photos from a single flat may not cover every room; the UI should show "no photos" for rooms the model inferred but nobody photographed.
- Model names and prices in this file come from research in December 2026 and may be out of date. Verify before relying on them.

## 10. Rules for you (the agent)
- Read this file fully before writing code. Plan, then build milestone by milestone.
- Keep it simple: Python for the pipeline, plain HTML + Three.js for the viewer. Avoid heavy frameworks.
- Write tests for schemas, grouping and layout. Run them before moving on.
- Never hardcode secrets or model IDs. Never log image data.
- Everything must run offline with `--provider mock`.
- At the end of each milestone, update the README with what works and what does not.
- If something here is ambiguous, pick the simplest reasonable option, write it down in `DECISIONS.md`, and continue.
