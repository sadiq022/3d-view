// Tests for viewer/walklogic.js on the demo flat. Run by tests/test_walk.py:
//   node tests/js/walk_tests.mjs <layout.json of the demo flat>
import assert from 'assert';
import fs from 'fs';
import * as W from '../../viewer/walklogic.js';

const layout = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const floor = layout.floors[0];
const boxes = W.wallBoxes(floor);
const room = (name) => floor.rooms.find((r) => r.name === name);

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('walls exist and leave door gaps', () => {
  assert.ok(boxes.length > floor.rooms.length * 4 - 1);
  const gaps = floor.rooms.reduce((n, r) => n + W.wallPieces(r, floor.doors).reduce((m, s) => m + s.gaps.length, 0), 0);
  assert.strictEqual(gaps, floor.doors.length * 2); // each door cuts both rooms' walls
});

test('the walk starts inside the hallway, free of walls, facing a door', () => {
  const s = W.startPose(layout);
  assert.strictEqual(W.roomAt(floor, s.x, s.z).name, 'Hallway');
  assert.ok(!W.collides(s.x, s.z, W.RADIUS, boxes));
  assert.ok(Number.isFinite(s.yaw));
});

test('walking into an outside wall stops in front of it', () => {
  const hall = room('Hallway');
  const c = W.roomCenter(hall);
  const end = W.moveWithSlide(c, 0, -20, W.RADIUS, boxes); // north, through the outer wall
  assert.ok(end.z >= hall.z + W.WALL_T + W.RADIUS - 1e-3, 'went through the wall: ' + end.z);
  assert.strictEqual(W.roomAt(floor, end.x, end.z).name, 'Hallway');
});

test('sliding: a diagonal push into a wall keeps moving along it', () => {
  const hall = room('Hallway');
  const start = { x: hall.x + hall.width / 2, z: hall.z + W.WALL_T + W.RADIUS + 0.01 };
  const end = W.moveWithSlide(start, 0, 0, W.RADIUS, boxes);
  const slid = W.moveWithSlide(start, 0.0, -0.5, W.RADIUS, boxes);
  assert.ok(Math.abs(slid.z - end.z) < 0.02);
  const diag = W.moveWithSlide({ x: hall.x + W.WALL_T + W.RADIUS + 0.3, z: start.z }, 0.2, -0.5, W.RADIUS, boxes);
  assert.ok(diag.x > hall.x + W.WALL_T + W.RADIUS + 0.45, 'did not slide east');
});

test('every pair of rooms joined by a door can be walked, centre to centre', () => {
  floor.doors.forEach((d) => {
    const A = floor.rooms.find((r) => r.id === d.a), B = floor.rooms.find((r) => r.id === d.b);
    [[A, B], [B, A]].forEach(([p, q]) => {
      const from = W.roomCenter(p), to = W.roomCenter(q);
      const end = W.walkPath(from, W.route(floor, from, to), boxes);
      const at = W.roomAt(floor, end.x, end.z);
      assert.ok(at && at.id === q.id, `${p.name} -> ${q.name} ended in ${at && at.name}`);
    });
  });
});

test('route finds multi-room paths (bathroom to kitchen through hallway and living room)', () => {
  const from = W.roomCenter(room('Bathroom')), to = W.roomCenter(room('Kitchen'));
  const pts = W.route(floor, from, to);
  assert.strictEqual(pts.length, 3 * 3 + 1); // three doors, then the target
  const end = W.walkPath(from, pts, boxes);
  assert.strictEqual(W.roomAt(floor, end.x, end.z).name, 'Kitchen');
});

test('rooms that touch without a door stay separate', () => {
  const pairs = [];
  floor.rooms.forEach((a, i) => floor.rooms.slice(i + 1).forEach((b) => {
    const joined = floor.doors.some((d) => (d.a === a.id && d.b === b.id) || (d.a === b.id && d.b === a.id));
    const touch = a.x <= b.x + b.width && b.x <= a.x + a.width && a.z <= b.z + b.depth && b.z <= a.z + a.depth;
    if (touch && !joined) pairs.push([a, b]);
  }));
  assert.ok(pairs.length > 0, 'the demo flat should have touching rooms without a door');
  pairs.forEach(([a, b]) => {
    const end = W.walkPath(W.roomCenter(a), [W.roomCenter(b)], boxes);
    assert.strictEqual(W.roomAt(floor, end.x, end.z).id, a.id, `walked from ${a.name} into ${b.name} through a wall`);
  });
});

test('photo frames hang inside the room, away from doors, facing in', () => {
  floor.rooms.forEach((r) => {
    const slots = W.frameSlots(r, floor.doors, 3);
    slots.forEach((s) => {
      assert.ok(s.x >= r.x - 1e-6 && s.x <= r.x + r.width + 1e-6 && s.z >= r.z - 1e-6 && s.z <= r.z + r.depth + 1e-6, r.name);
      floor.doors.filter((d) => d.a === r.id || d.b === r.id).forEach((d) => {
        const along = s.side === 'north' || s.side === 'south' ? Math.abs(s.x - d.x) : Math.abs(s.z - d.z);
        const sameWall = s.side === 'north' || s.side === 'south' ? Math.abs(s.z - d.z) < 0.2 : Math.abs(s.x - d.x) < 0.2;
        if (sameWall) assert.ok(along >= W.FRAME_W / 2 + d.width / 2 - 1e-6, `${r.name}: frame over a door`);
      });
    });
  });
  assert.strictEqual(W.frameSlots(room('Living room'), floor.doors, 3).length, 3);
  assert.ok(W.frameSlots(room('Living room'), floor.doors, 20).length < 20); // only what fits
});

test('roomAt outside the flat is null; yawTowards points the right way', () => {
  assert.strictEqual(W.roomAt(floor, -100, -100), null);
  assert.ok(Math.abs(W.yawTowards({ x: 0, z: 0 }, { x: 0, z: -1 })) < 1e-9);       // north
  assert.ok(Math.abs(W.yawTowards({ x: 0, z: 0 }, { x: -1, z: 0 }) - Math.PI / 2) < 1e-9); // west = left turn
});

// ---------------------------------------------------------------- generic checks, any layout, every floor
const generic = [];
generic.push(['[generic] every door can be walked through, both ways, on every floor', () => {
  layout.floors.forEach((f) => {
    const bx = W.wallBoxes(f);
    f.doors.forEach((d) => {
      const A = f.rooms.find((r) => r.id === d.a), B = f.rooms.find((r) => r.id === d.b);
      [[A, B], [B, A]].forEach(([p, q]) => {
        const from = W.roomCenter(p), to = W.roomCenter(q);
        const end = W.walkPath(from, W.route(f, from, to), bx);
        const at = W.roomAt(f, end.x, end.z);
        assert.ok(at && at.id === q.id, `floor ${f.level}: ${p.name} -> ${q.name} ended in ${at && at.name}`);
      });
    });
  });
}]);
generic.push(['[generic] no walking through a shared wall that has no door', () => {
  layout.floors.forEach((f) => {
    const bx = W.wallBoxes(f);
    f.rooms.forEach((a, i) => f.rooms.slice(i + 1).forEach((b) => {
      if (a.unplaced || b.unplaced) return;
      const joined = f.doors.some((d) => (d.a === a.id && d.b === b.id) || (d.a === b.id && d.b === a.id));
      // only rooms sharing a wall (overlap > 0.5 m along it); others may be reached via real doors
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const oz = Math.min(a.z + a.depth, b.z + b.depth) - Math.max(a.z, b.z);
      const share = (Math.abs(ox) < 1e-6 && oz > 0.5) || (Math.abs(oz) < 1e-6 && ox > 0.5);
      if (joined || !share) return;
      const end = W.walkPath(W.roomCenter(a), [W.roomCenter(b)], bx);
      const at = W.roomAt(f, end.x, end.z);
      assert.notStrictEqual(at && at.id, b.id, `floor ${f.level}: ${a.name} into ${b.name}`);
    }));
  });
}]);
generic.push(['[generic] start pose is free of walls', () => {
  const s = W.startPose(layout);
  const f = layout.floors.find((x) => x.level === s.level);
  assert.ok(!W.collides(s.x, s.z, W.RADIUS, W.wallBoxes(f)));
}]);

const onlyGeneric = process.argv.includes('--generic');
let failed = 0;
for (const [n, fn] of onlyGeneric ? generic : tests.concat(generic)) {
  try { fn(); console.log('ok   ' + n); } catch (err) { failed++; console.log('FAIL ' + n + '\n     ' + (err && err.message)); }
}
console.log(failed ? failed + ' failed' : 'all ' + (onlyGeneric ? generic.length : tests.length + generic.length) + ' passed');
process.exit(failed ? 1 : 0);
