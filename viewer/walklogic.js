// Walk mode geometry: wall pieces (shared with the renderer), collision, routes through doors,
// where to hang photos. Pure functions over layout.json, ES2019 so Node 12 can test them.
//
// Plan coordinates: +x east, +z south, metres. Each room draws its own walls inside its box,
// WALL_T thick, with a gap wherever one of its doors is (same rule the scene uses to draw).

export const WALL_T = 0.1;
export const RADIUS = 0.22;        // the walker's body
export const EYE = 1.6;            // camera height
export const FRAME_W = 1.1;        // photo frame width (m)
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };
const START_PREFERENCE = ['entrance', 'hallway', 'living_room'];
const EPS = 1e-6;

function subtract(start, end, gaps) {
  let pieces = [[start, end]];
  gaps.forEach((g) => {
    const next = [];
    pieces.forEach((p) => {
      if (g[1] <= p[0] || g[0] >= p[1]) { next.push(p); return; }
      if (g[0] > p[0]) next.push([p[0], g[0]]);
      if (g[1] < p[1]) next.push([g[1], p[1]]);
    });
    pieces = next;
  });
  return pieces.filter((p) => p[1] - p[0] > 1e-3);
}

/**
 * A room's walls: for each side, the solid pieces and the door gaps along it.
 * Returns [{ side, horizontal, fixed, from, to, pieces: [[a, b]], gaps: [[a, b]] }].
 * "fixed" is the wall's centre line (x for east/west walls, z for north/south walls).
 */
export function wallPieces(room, doors) {
  const x = room.x, z = room.z, w = room.width, d = room.depth;
  const gaps = { north: [], south: [], east: [], west: [] };
  (doors || []).forEach((door) => {
    let side = null;
    if (door.a === room.id) side = door.wall;
    else if (door.b === room.id) side = OPPOSITE[door.wall];
    if (!side) return;
    const c = side === 'north' || side === 'south' ? door.x : door.z;
    const half = (door.width || 0.9) / 2;
    gaps[side].push([c - half, c + half]);
  });
  const sides = [
    { side: 'north', horizontal: true, fixed: z + WALL_T / 2, from: x, to: x + w },
    { side: 'south', horizontal: true, fixed: z + d - WALL_T / 2, from: x, to: x + w },
    { side: 'west', horizontal: false, fixed: x + WALL_T / 2, from: z + WALL_T, to: z + d - WALL_T },
    { side: 'east', horizontal: false, fixed: x + w - WALL_T / 2, from: z + WALL_T, to: z + d - WALL_T },
  ];
  return sides.map((s) => {
    const g = gaps[s.side].map((p) => [Math.max(p[0], s.from), Math.min(p[1], s.to)]).filter((p) => p[1] - p[0] > 1e-3);
    return { side: s.side, horizontal: s.horizontal, fixed: s.fixed, from: s.from, to: s.to,
      pieces: subtract(s.from, s.to, g), gaps: g };
  });
}

/** Solid wall boxes of a floor, for collision: [{ x0, z0, x1, z1 }]. Unplaced rooms have no walls. */
export function wallBoxes(floor) {
  const boxes = [];
  floor.rooms.forEach((room) => {
    if (room.unplaced) return;
    wallPieces(room, floor.doors).forEach((s) => {
      s.pieces.forEach((p) => {
        if (s.horizontal) boxes.push({ x0: p[0], x1: p[1], z0: s.fixed - WALL_T / 2, z1: s.fixed + WALL_T / 2 });
        else boxes.push({ x0: s.fixed - WALL_T / 2, x1: s.fixed + WALL_T / 2, z0: p[0], z1: p[1] });
      });
    });
  });
  return boxes;
}

/** Does a circle at (x, z) with radius r touch any box? */
export function collides(x, z, r, boxes) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const cx = Math.max(b.x0, Math.min(x, b.x1)), cz = Math.max(b.z0, Math.min(z, b.z1));
    const dx = x - cx, dz = z - cz;
    if (dx * dx + dz * dz < r * r - EPS) return true;
  }
  return false;
}

/** Move by (dx, dz), sliding along walls instead of stopping dead. Sub-steps keep fast moves honest. */
export function moveWithSlide(pos, dx, dz, r, boxes) {
  const dist = Math.hypot(dx, dz);
  const steps = Math.max(1, Math.ceil(dist / (r / 2)));
  let x = pos.x, z = pos.z;
  const sx = dx / steps, sz = dz / steps;
  for (let i = 0; i < steps; i++) {
    if (!collides(x + sx, z + sz, r, boxes)) { x += sx; z += sz; continue; }
    if (!collides(x + sx, z, r, boxes)) { x += sx; continue; }
    if (!collides(x, z + sz, r, boxes)) { z += sz; continue; }
    break; // stuck in a corner
  }
  return { x: x, z: z };
}

/** The (placed) room whose box contains (x, z), or null. */
export function roomAt(floor, x, z) {
  for (let i = 0; i < floor.rooms.length; i++) {
    const r = floor.rooms[i];
    if (!r.unplaced && x >= r.x - EPS && x <= r.x + r.width + EPS && z >= r.z - EPS && z <= r.z + r.depth + EPS) return r;
  }
  return null;
}

export function roomCenter(room) {
  return { x: room.x + room.width / 2, z: room.z + room.depth / 2 };
}

const NORMALS = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] };

/**
 * Waypoints from `from` to `to` through doors (breadth-first over the floor's doors):
 * for each door, a point just before it, its centre, and a point just after it; then `to`.
 * If either point is outside every room, or no route exists, returns [to] (walk straight).
 */
export function route(floor, from, to) {
  const a = roomAt(floor, from.x, from.z), b = roomAt(floor, to.x, to.z);
  if (!a || !b || a.id === b.id) return [to];
  const prev = {};
  prev[a.id] = null;
  const queue = [a.id];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === b.id) break;
    (floor.doors || []).forEach((d) => {
      const other = d.a === cur ? d.b : d.b === cur ? d.a : null;
      if (other && !(other in prev)) { prev[other] = { room: cur, door: d }; queue.push(other); }
    });
  }
  if (!(b.id in prev)) return [to];
  const hops = [];
  for (let id = b.id; prev[id]; id = prev[id].room) hops.unshift({ from: prev[id].room, door: prev[id].door });
  const pts = [];
  hops.forEach((h) => {
    const n = NORMALS[h.door.wall];
    const sign = h.door.a === h.from ? 1 : -1; // the normal points out of room a
    const off = WALL_T + RADIUS + 0.2;
    pts.push({ x: h.door.x - n[0] * sign * off, z: h.door.z - n[1] * sign * off });
    pts.push({ x: h.door.x, z: h.door.z });
    pts.push({ x: h.door.x + n[0] * sign * off, z: h.door.z + n[1] * sign * off });
  });
  pts.push(to);
  return pts;
}

/** Simulate walking along waypoints (used by tests; the viewer does the same per frame). */
export function walkPath(pos, waypoints, boxes, opts) {
  const step = (opts && opts.step) || 0.1;
  const maxSteps = (opts && opts.maxSteps) || 5000;
  let p = { x: pos.x, z: pos.z };
  let i = 0, n = 0;
  while (i < waypoints.length && n++ < maxSteps) {
    const t = waypoints[i];
    const dx = t.x - p.x, dz = t.z - p.z, dist = Math.hypot(dx, dz);
    if (dist < 0.05) { i++; continue; }
    const s = Math.min(step, dist);
    const q = moveWithSlide(p, (dx / dist) * s, (dz / dist) * s, RADIUS, boxes);
    if (Math.hypot(q.x - p.x, q.z - p.z) < 1e-4) { i++; continue; } // blocked: try the next point
    p = q;
  }
  return p;
}

/** Yaw (radians, 0 = facing north/-z, positive turns left) that looks from p towards q. */
export function yawTowards(p, q) {
  return Math.atan2(-(q.x - p.x), -(q.z - p.z));
}

/** Where a walk starts: centre of the entrance/hallway/living room, facing its main door. */
export function startPose(layout) {
  const floors = layout.floors.slice().sort((p, q) => p.level - q.level);
  const all = [];
  floors.forEach((f) => f.rooms.forEach((r) => { if (!r.unplaced) all.push({ room: r, floor: f }); }));
  if (!all.length) return null;
  let pick = null;
  START_PREFERENCE.some((t) => { pick = all.find((e) => e.room.room_type === t) || null; return Boolean(pick); });
  pick = pick || all[0];
  const c = roomCenter(pick.room);
  const doors = (pick.floor.doors || []).filter((d) => d.a === pick.room.id || d.b === pick.room.id)
    .sort((p, q) => (q.confidence || 0) - (p.confidence || 0));
  const yaw = doors.length ? yawTowards(c, { x: doors[0].x, z: doors[0].z }) : 0;
  return { level: pick.floor.level, x: c.x, z: c.z, yaw: yaw, roomId: pick.room.id };
}

/**
 * Where to hang up to `count` photos in a room: centred on solid wall pieces long enough for a
 * frame, longest pieces first, frames facing into the room.
 * Returns [{ x, z, yaw, side }] with x/z on the wall's inner face.
 */
export function frameSlots(room, doors, count) {
  const need = FRAME_W + 0.3;
  const spans = [];
  wallPieces(room, doors).forEach((s) => {
    s.pieces.forEach((p) => { if (p[1] - p[0] >= need) spans.push({ s: s, a: p[0], b: p[1], len: p[1] - p[0] }); });
  });
  spans.sort((p, q) => q.len - p.len || (p.s.side < q.s.side ? -1 : 1));
  const per = spans.map(() => 0);
  const out = [];
  // round-robin: one frame per span first, then more on spans with room left
  for (let round = 0; out.length < count && round < 8; round++) {
    let placedAny = false;
    spans.forEach((sp, i) => {
      if (out.length >= count) return;
      if ((per[i] + 1) * need > sp.len + 1e-6) return;
      per[i]++;
      placedAny = true;
    });
    if (!placedAny) break;
    out.length = 0;
    spans.forEach((sp, i) => {
      for (let k = 0; k < per[i] && out.length < count; k++) {
        const along = sp.a + (sp.len * (k + 1)) / (per[i] + 1);
        const inner = { north: WALL_T, south: -WALL_T, west: WALL_T, east: -WALL_T }[sp.s.side];
        const face = sp.s.horizontal
          ? { x: along, z: sp.s.fixed - (sp.s.side === 'north' ? WALL_T / 2 : -WALL_T / 2) + inner }
          : { x: sp.s.fixed - (sp.s.side === 'west' ? WALL_T / 2 : -WALL_T / 2) + inner, z: along };
        const yaw = { north: 0, south: Math.PI, west: Math.PI / 2, east: -Math.PI / 2 }[sp.s.side];
        out.push({ x: face.x, z: face.z, yaw: yaw, side: sp.s.side });
      }
    });
  }
  return out.slice(0, count);
}
