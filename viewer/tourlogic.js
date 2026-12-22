// Photo tour navigation: which ways out a photo shows, and which photo you land on when you go
// through. Pure functions over layout.json (no DOM), ES2019 so Node 12 can test them.
//
// A photo's arrows come from its label's visible_exits ("door on the left leading to hallway"),
// matched against the rooms this room is actually connected to. Connected rooms that no exit on
// this photo points at are still offered as "other ways", so every connection stays reachable.

export const LOW_CONFIDENCE = 0.5;
const START_PREFERENCE = ['entrance', 'hallway', 'living_room'];
const SIDE_ORDER = { left: 0, front: 1, right: 2, back: 3 };

export function roomIndex(layout) {
  const out = {};
  layout.floors.forEach((f) => f.rooms.forEach((r) => { out[r.id] = { room: r, level: f.level }; }));
  return out;
}

/** Rooms connected to roomId: [{ id, kind, confidence, has_door }], most confident first. */
export function connectionsOf(layout, roomId) {
  const idx = roomIndex(layout);
  return (layout.connections || [])
    .filter((c) => (c.a === roomId || c.b === roomId) && idx[c.a] && idx[c.b])
    .map((c) => ({ id: c.a === roomId ? c.b : c.a, kind: c.kind || 'door',
      confidence: typeof c.confidence === 'number' ? c.confidence : 0.5, has_door: Boolean(c.has_door) }))
    .sort((p, q) => q.confidence - p.confidence || (p.id < q.id ? -1 : 1));
}

function labelOf(layout, pid) {
  const p = pid && layout.photos ? layout.photos[pid] : null;
  return p && p.label ? p.label : null;
}

/**
 * Ways out of roomId as seen on photo pid.
 * placed: [{ side, kind, targets: [{ id, kind, confidence }], confidence }] - arrows drawn on the photo
 * others: [{ id, kind, confidence }] - connected rooms this photo does not point at
 */
export function exitsForPhoto(layout, roomId, pid) {
  const idx = roomIndex(layout);
  const conns = connectionsOf(layout, roomId);
  const label = labelOf(layout, pid);
  const bySide = {};
  const used = {};
  ((label && label.visible_exits) || []).forEach((ex) => {
    if (!ex || ex.kind === 'window' || !ex.leads_to_guess || ex.leads_to_guess === 'unknown') return;
    const matches = conns.filter((c) => c.kind !== 'stairs' && idx[c.id].room.room_type === ex.leads_to_guess);
    if (!matches.length) return; // the photo shows a way to a room we have no connection to
    const side = SIDE_ORDER[ex.side] === undefined ? 'front' : ex.side;
    const slot = bySide[side] || (bySide[side] = { side: side, kind: ex.kind === 'opening' ? 'opening' : 'door', targets: [], confidence: 1 });
    matches.forEach((m) => {
      if (slot.targets.some((t) => t.id === m.id)) return;
      slot.targets.push({ id: m.id, kind: m.kind, confidence: m.confidence });
      slot.confidence = Math.min(slot.confidence, m.confidence);
      used[m.id] = true;
    });
  });
  const placed = Object.keys(bySide).map((k) => bySide[k]).sort((p, q) => SIDE_ORDER[p.side] - SIDE_ORDER[q.side]);
  const others = conns.filter((c) => !used[c.id]).map((c) => ({ id: c.id, kind: c.kind, confidence: c.confidence }));
  return { placed: placed, others: others };
}

function pointsTo(layout, pid, roomType) {
  const label = labelOf(layout, pid);
  return ((label && label.visible_exits) || []).filter((ex) => ex.kind !== 'window' && ex.leads_to_guess === roomType);
}

/**
 * The photo to show when walking from `fromId` into `toId`:
 * 1. one taken with the door you came through behind the camera (exit to fromId on the "back");
 * 2. otherwise one that does not show that door at all (looking into the room);
 * 3. otherwise the room's first photo. null if the room has no photos.
 */
export function entryPhoto(layout, fromId, toId) {
  const idx = roomIndex(layout);
  const to = idx[toId];
  if (!to || !(to.room.photo_ids || []).length) return null;
  const ids = to.room.photo_ids;
  const fromType = fromId && idx[fromId] ? idx[fromId].room.room_type : null;
  if (fromType) {
    const behind = ids.find((pid) => pointsTo(layout, pid, fromType).some((ex) => ex.side === 'back'));
    if (behind) return behind;
    const away = ids.find((pid) => pointsTo(layout, pid, fromType).length === 0);
    if (away) return away;
  }
  return ids[0];
}

/** Where a tour starts: entrance, hallway or living room (with photos if possible). */
export function startRoom(layout) {
  const rooms = [];
  layout.floors.slice().sort((p, q) => p.level - q.level).forEach((f) => f.rooms.forEach((r) => rooms.push(r)));
  if (!rooms.length) return null;
  const withPhotos = rooms.filter((r) => (r.photo_ids || []).length);
  for (const t of START_PREFERENCE) {
    const r = withPhotos.find((x) => x.room_type === t) || null;
    if (r) return r.id;
  }
  for (const t of START_PREFERENCE) {
    const r = rooms.find((x) => x.room_type === t);
    if (r) return r.id;
  }
  return (withPhotos[0] || rooms[0]).id;
}

/** Room that holds a photo, or null. */
export function roomOfPhoto(layout, pid) {
  for (const f of layout.floors) {
    for (const r of f.rooms) if ((r.photo_ids || []).indexOf(pid) !== -1) return r.id;
  }
  return null;
}
