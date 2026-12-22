"""Prompts sent to vision / text models."""

LABEL_PROMPT = """You are labelling one photo of a flat for a home-tour app.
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
Only describe what is visible. If unsure, say "unknown" and lower the confidence."""

RETRY_SUFFIX = "\n\nYour previous answer was not valid JSON. Return only valid JSON."

GROUP_PROMPT = """You are grouping labelled photos of one flat into rooms for a home-tour app.
Below is a JSON list of per-photo labels (no images). Photos of the same physical room
usually share room_type and similar "distinguishing" text.

Return ONLY valid JSON, no other text, of this shape:
{{"rooms": [{{"id": "r1", "name": "Living room", "room_type": "living_room",
             "photo_ids": ["p001"], "floor": 0}}],
 "connections": [{{"a": "r1", "b": "r2", "kind": "door|opening|stairs",
                   "confidence": 0.0-1.0, "evidence": "which photo shows it"}}]}}

Rules:
- Every photo_id appears in at most one room. Leave out exterior/other photos.
- Name duplicates "Bedroom 1", "Bedroom 2" and so on.
- floor is 0 for the entrance level; use 1, 2 only if the photos show stairs to another level.
- Only add a connection when a label suggests it (visible_exits, visible_through).
  Use low confidence (< 0.5) when you are guessing.

A rule-based first guess at the grouping (may be wrong):
{rule_guess}

Labels:
{labels}"""
