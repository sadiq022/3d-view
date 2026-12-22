// Pure layout editing logic: no DOM, no three.js. Shared by the editor and its Node tests.
// Kept to ES2019 syntax so the old Node in WSL can run the tests too.
//
// The layout object is the layout.json document. Rooms and connections are the source of truth;
// doors are always recomputed from them: a connection gets a door when its two rooms share at
// least DOOR_WIDTH of wall, centred on the shared part (same rule as flattour/layout.py).

export const GRID = 0.25;
export const WALL_SNAP = 0.3;
export const DOOR_WIDTH = 0.9;
export const MIN_SIZE = 0.75;
export const ROOM_TYPES = [
  'living_room', 'bedroom', 'kitchen', 'bathroom', 'toilet', 'balcony', 'hallway',
  'dining_room', 'study', 'storage', 'entrance', 'exterior', 'other',
];
export const DEFAULT_SIZES = {
  living_room: [5, 4], bedroom: [3.5, 3.5], kitchen: [3, 3], bathroom: [2, 2], toilet: [1.2, 1.5],
  balcony: [3, 1.5], hallway: [1.5, 4], dining_room: [3.5, 3.5], study: [3, 3], storage: [1.5, 1.5],
  entrance: [1.5, 1.5], exterior: [2, 2], other: [2, 2],
};
const EPS = 1e-3;

export const clone = (obj) => JSON.parse(JSON.stringify(obj));
export const round3 = (v) => Math.round(v * 1000) / 1000;
export const snapGrid = (v, grid) => round3(Math.round(v / (grid || GRID)) * (grid || GRID));
const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

// ------------------------------------------------------------------ lookups

export function allRooms(layout) {
  const out = [];
  layout.floors.forEach((f) => f.rooms.forEach((r) => out.push(r)));
  return out;
}

export function findRoom(layout, id) {
  for (const f of layout.floors) {
    for (const r of f.rooms) if (r.id === id) return { room: r, floor: f };
  }
  return null;
}

function floorOf(layout, level) {
  let f = layout.floors.find((x) => x.level === level);
  if (!f) {
    f = { level: level, rooms: [], doors: [] };
    layout.floors.push(f);
    layout.floors.sort((p, q) => p.level - q.level);
  }
  return f;
}

// ------------------------------------------------------------------ geometry

/** Shared wall of a and b: {wall (of a), x, z (centre), length} or null. */
export function sharedWall(a, b) {
  const ax2 = a.x + a.width, az2 = a.z + a.depth, bx2 = b.x + b.width, bz2 = b.z + b.depth;
  if (Math.abs(ax2 - b.x) < EPS || Math.abs(bx2 - a.x) < EPS) {
    const lo = Math.max(a.z, b.z), hi = Math.min(az2, bz2);
    if (hi - lo > EPS) {
      const east = Math.abs(ax2 - b.x) < EPS;
      return { wall: east ? 'east' : 'west', x: east ? ax2 : a.x, z: (lo + hi) / 2, length: hi - lo };
    }
  }
  if (Math.abs(az2 - b.z) < EPS || Math.abs(bz2 - a.z) < EPS) {
    const lo = Math.max(a.x, b.x), hi = Math.min(ax2, bx2);
    if (hi - lo > EPS) {
      const south = Math.abs(az2 - b.z) < EPS;
      return { wall: south ? 'south' : 'north', x: (lo + hi) / 2, z: south ? az2 : a.z, length: hi - lo };
    }
  }
  return null;
}

export function overlaps(a, b) {
  return a.x < b.x + b.width - EPS && b.x < a.x + a.width - EPS &&
    a.z < b.z + b.depth - EPS && b.z < a.z + a.depth - EPS;
}

/** Pairs of overlapping rooms on each floor: [[roomA, roomB], ...]. */
export function findOverlaps(layout) {
  const out = [];
  for (const f of layout.floors) {
    for (let i = 0; i < f.rooms.length; i++) {
      for (let j = i + 1; j < f.rooms.length; j++) {
        if (overlaps(f.rooms[i], f.rooms[j])) out.push([f.rooms[i], f.rooms[j]]);
      }
    }
  }
  return out;
}

/** Recompute every floor's doors and every connection's has_door from rooms + connections. */
export function recomputeDoors(layout) {
  const where = {};
  layout.floors.forEach((f) => f.rooms.forEach((r) => { where[r.id] = { room: r, floor: f }; }));
  layout.floors.forEach((f) => { f.doors = []; });
  for (const c of layout.connections || []) {
    c.has_door = false;
    const A = where[c.a], B = where[c.b];
    if (!A || !B || A.floor !== B.floor || c.kind === 'stairs') continue;
    const sw = sharedWall(A.room, B.room);
    if (sw && sw.length + EPS >= DOOR_WIDTH) {
      A.floor.doors.push({ a: c.a, b: c.b, x: round3(sw.x), z: round3(sw.z), wall: sw.wall,
        width: DOOR_WIDTH, confidence: c.confidence });
      c.has_door = true;
    }
  }
  return layout;
}

// ------------------------------------------------------------------ snapping

/**
 * Where a room dragged to (x, z) should land: on the grid, and pulled flush against a
 * neighbouring wall (or aligned with its edge) when within WALL_SNAP.
 */
export function snapMove(layout, id, x, z) {
  const found = findRoom(layout, id);
  if (!found) return { x: snapGrid(x), z: snapGrid(z) };
  const me = found.room;
  let sx = snapGrid(x), sz = snapGrid(z);
  let bestX = null, bestZ = null;
  for (const o of found.floor.rooms) {
    if (o.id === id) continue;
    // candidate x positions: my west on its east, my east on its west, aligned edges
    const xs = [o.x + o.width, o.x - me.width, o.x, o.x + o.width - me.width];
    const zs = [o.z + o.depth, o.z - me.depth, o.z, o.z + o.depth - me.depth];
    // only snap along an axis when the rooms are near each other on the other axis
    const nearZ = z < o.z + o.depth + WALL_SNAP && z + me.depth > o.z - WALL_SNAP;
    const nearX = x < o.x + o.width + WALL_SNAP && x + me.width > o.x - WALL_SNAP;
    if (nearZ) xs.forEach((cx) => { const d = Math.abs(cx - x); if (d < WALL_SNAP && (bestX === null || d < bestX.d)) bestX = { v: cx, d: d }; });
    if (nearX) zs.forEach((cz) => { const d = Math.abs(cz - z); if (d < WALL_SNAP && (bestZ === null || d < bestZ.d)) bestZ = { v: cz, d: d }; });
  }
  if (bestX) sx = round3(bestX.v);
  if (bestZ) sz = round3(bestZ.v);
  return { x: sx, z: sz };
}

export function snapSize(w, d) {
  return { width: Math.max(MIN_SIZE, snapGrid(w)), depth: Math.max(MIN_SIZE, snapGrid(d)) };
}

// ------------------------------------------------------------------ operations (mutate layout)

export function moveRoom(layout, id, x, z) {
  const found = findRoom(layout, id);
  if (!found) throw new Error('No room ' + id);
  found.room.x = round3(x);
  found.room.z = round3(z);
  found.room.unplaced = false; // the user put it somewhere on purpose
  return recomputeDoors(layout);
}

export function resizeRoom(layout, id, width, depth) {
  const found = findRoom(layout, id);
  if (!found) throw new Error('No room ' + id);
  const s = snapSize(width, depth);
  found.room.width = s.width;
  found.room.depth = s.depth;
  return recomputeDoors(layout);
}

export function updateRoom(layout, id, changes) {
  const found = findRoom(layout, id);
  if (!found) throw new Error('No room ' + id);
  if (changes.name !== undefined) {
    const name = String(changes.name).trim();
    if (!name) throw new Error('A room needs a name');
    found.room.name = name;
  }
  if (changes.room_type !== undefined) {
    if (ROOM_TYPES.indexOf(changes.room_type) === -1) throw new Error('Unknown room type ' + changes.room_type);
    found.room.room_type = changes.room_type;
  }
  return layout;
}

export function setRoomFloor(layout, id, level) {
  const found = findRoom(layout, id);
  if (!found) throw new Error('No room ' + id);
  level = parseInt(level, 10);
  if (isNaN(level)) throw new Error('Floor must be a whole number');
  if (found.floor.level === level) return layout;
  found.floor.rooms = found.floor.rooms.filter((r) => r.id !== id);
  floorOf(layout, level).rooms.push(found.room);
  layout.floors = layout.floors.filter((f) => f.rooms.length > 0 || f.level === 0);
  return recomputeDoors(layout);
}

/** Move a photo to another room, or to "other photos" when toId is null. */
export function movePhoto(layout, pid, toId) {
  if (!layout.photos || !layout.photos[pid]) throw new Error('No photo ' + pid);
  allRooms(layout).forEach((r) => { r.photo_ids = (r.photo_ids || []).filter((p) => p !== pid); });
  layout.unassigned_photo_ids = (layout.unassigned_photo_ids || []).filter((p) => p !== pid);
  if (toId) {
    const found = findRoom(layout, toId);
    if (!found) throw new Error('No room ' + toId);
    found.room.photo_ids.push(pid);
  } else {
    layout.unassigned_photo_ids.push(pid);
  }
  return layout;
}

export function addConnection(layout, a, b, kind) {
  if (a === b) throw new Error('Pick two different rooms');
  if (!findRoom(layout, a) || !findRoom(layout, b)) throw new Error('Unknown room');
  kind = kind || 'door';
  layout.connections = layout.connections || [];
  const key = pairKey(a, b);
  const existing = layout.connections.find((c) => pairKey(c.a, c.b) === key);
  if (existing) {
    existing.kind = kind;
    existing.confidence = 1;
    existing.evidence = 'confirmed in the editor';
  } else {
    layout.connections.push({ a: a, b: b, kind: kind, confidence: 1, evidence: 'added in the editor', has_door: false });
  }
  return recomputeDoors(layout);
}

export function removeConnection(layout, a, b) {
  const key = pairKey(a, b);
  layout.connections = (layout.connections || []).filter((c) => pairKey(c.a, c.b) !== key);
  return recomputeDoors(layout);
}

function nextRoomId(layout) {
  const used = {};
  allRooms(layout).forEach((r) => { used[r.id] = true; });
  let n = 1;
  while (used['r' + n]) n++;
  return 'r' + n;
}

/** Add a room of a type with its default size, just east of the floor's rooms. Returns its id. */
export function addRoom(layout, level, roomType) {
  roomType = ROOM_TYPES.indexOf(roomType) === -1 ? 'other' : roomType;
  const f = floorOf(layout, parseInt(level, 10) || 0);
  const size = DEFAULT_SIZES[roomType];
  let x = 0, z = 0;
  if (f.rooms.length) {
    x = Math.max.apply(null, f.rooms.map((r) => r.x + r.width)) + 1;
    z = Math.min.apply(null, f.rooms.map((r) => r.z));
  }
  const sameType = allRooms(layout).filter((r) => r.room_type === roomType).length;
  const label = roomType.replace(/_/g, ' ');
  const name = label.charAt(0).toUpperCase() + label.slice(1) + (sameType ? ' ' + (sameType + 1) : '');
  const id = nextRoomId(layout);
  f.rooms.push({ id: id, name: name, room_type: roomType, x: snapGrid(x), z: snapGrid(z),
    width: size[0], depth: size[1], height: 2.6, photo_ids: [], unplaced: false });
  recomputeDoors(layout);
  return id;
}

/** Delete a room: its photos go to "other photos", its connections are removed. */
export function deleteRoom(layout, id) {
  const found = findRoom(layout, id);
  if (!found) throw new Error('No room ' + id);
  layout.unassigned_photo_ids = (layout.unassigned_photo_ids || []).concat(found.room.photo_ids || []);
  found.floor.rooms = found.floor.rooms.filter((r) => r.id !== id);
  layout.connections = (layout.connections || []).filter((c) => c.a !== id && c.b !== id);
  layout.floors = layout.floors.filter((f) => f.rooms.length > 0 || f.level === 0);
  return recomputeDoors(layout);
}

/** Basic shape check for a loaded file, so a wrong JSON fails with a clear message. */
export function checkLayout(data) {
  if (!data || !Array.isArray(data.floors)) throw new Error('Not a layout.json: "floors" is missing');
  const ids = {};
  for (const f of data.floors) {
    if (!Array.isArray(f.rooms)) throw new Error('Floor ' + f.level + ' has no "rooms" list');
    for (const r of f.rooms) {
      if (!r.id || ids[r.id]) throw new Error('Missing or repeated room id ' + r.id);
      ids[r.id] = true;
      ['x', 'z', 'width', 'depth'].forEach((k) => {
        if (typeof r[k] !== 'number' || !isFinite(r[k])) throw new Error('Room ' + r.id + ' has no number for ' + k);
      });
      if (!(r.width > 0 && r.depth > 0)) throw new Error('Room ' + r.id + ' needs a positive size');
      r.photo_ids = r.photo_ids || [];
    }
  }
  data.connections = data.connections || [];
  data.photos = data.photos || {};
  data.unassigned_photo_ids = data.unassigned_photo_ids || [];
  data.estimated = true; // edited or not, it stays an estimate
  return recomputeDoors(data);
}

// ------------------------------------------------------------------ history

export class History {
  constructor(limit) {
    this.limit = limit || 100;
    this.past = [];
    this.future = [];
  }
  /** Record the state before a change. */
  push(before) {
    this.past.push(clone(before));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  undo(current) {
    if (!this.past.length) return null;
    this.future.push(clone(current));
    return this.past.pop();
  }
  redo(current) {
    if (!this.future.length) return null;
    this.past.push(clone(current));
    return this.future.pop();
  }
}
