// Tests for viewer/model.js. Run by tests/test_editor.py:
//   node tests/js/model_tests.mjs <layout.json from the pipeline> <where to write the edited layout>
// Plain assert + a tiny runner, so it works on old Node versions too.
import assert from 'assert';
import fs from 'fs';
import * as M from '../../viewer/model.js';

const [src, out] = process.argv.slice(2);
const original = JSON.parse(fs.readFileSync(src, 'utf8'));
const fresh = () => M.clone(original);
const byName = (layout, name) => M.allRooms(layout).find((r) => r.name === name);
const doorPairs = (layout) => layout.floors.flatMap
  ? layout.floors.flatMap((f) => f.doors.map((d) => [d.a, d.b].sort().join('|'))).sort()
  : [].concat.apply([], layout.floors.map((f) => f.doors.map((d) => [d.a, d.b].sort().join('|')))).sort();

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('recomputeDoors matches the Python layout exactly', () => {
  const L = fresh();
  const before = M.clone(L.floors.map((f) => f.doors));
  M.recomputeDoors(L);
  const norm = (doors) => doors.map((d) => [d.a, d.b, d.wall, d.x, d.z, d.width].join(',')).sort();
  L.floors.forEach((f, i) => assert.deepStrictEqual(norm(f.doors), norm(before[i])));
  L.connections.forEach((c, i) => assert.strictEqual(c.has_door, original.connections[i].has_door));
});

test('moving a room away removes its door; undo brings it back', () => {
  const L = fresh();
  const h = new M.History();
  const balcony = byName(L, 'Balcony');
  const living = byName(L, 'Living room');
  h.push(L);
  M.moveRoom(L, balcony.id, 30, 30);
  const conn = L.connections.find((c) => [c.a, c.b].includes(balcony.id));
  assert.strictEqual(conn.has_door, false);
  assert.ok(!doorPairs(L).includes([balcony.id, living.id].sort().join('|')));
  const restored = h.undo(L);
  assert.deepStrictEqual(doorPairs(restored), doorPairs(original));
  const again = h.redo(restored);
  assert.strictEqual(byName(again, 'Balcony').x, 30);
});

test('snapMove: grid snap, then flush against a neighbouring wall', () => {
  const L = fresh();
  const living = byName(L, 'Living room');
  const balcony = byName(L, 'Balcony');
  // drop the balcony 0.2 m east of the living room's east wall, roughly level with it
  const target = M.snapMove(L, balcony.id, living.x + living.width + 0.2, living.z + 1.07);
  assert.strictEqual(target.x, living.x + living.width);           // pulled flush
  assert.strictEqual(target.z, M.snapGrid(living.z + 1.07));       // grid on the other axis
  // far from everything: plain grid
  assert.deepStrictEqual(M.snapMove(L, balcony.id, 40.11, -20.38), { x: 40, z: -20.5 });
});

test('moving a room flush against a connected room creates the door', () => {
  const L = fresh();
  const balcony = byName(L, 'Balcony');
  const living = byName(L, 'Living room');
  M.moveRoom(L, balcony.id, 40, 40);
  const t = M.snapMove(L, balcony.id, living.x + living.width + 0.1, living.z + 0.5);
  M.moveRoom(L, balcony.id, t.x, t.z);
  const door = L.floors[0].doors.find((d) => [d.a, d.b].includes(balcony.id));
  assert.ok(door, 'door expected');
  assert.ok(door.x === living.x + living.width || door.z === living.z + living.depth);
});

test('resize snaps to the grid and keeps a minimum size', () => {
  const L = fresh();
  const k = byName(L, 'Kitchen');
  M.resizeRoom(L, k.id, 3.62, 0.1);
  assert.strictEqual(k.width, 3.5);
  assert.strictEqual(k.depth, M.MIN_SIZE);
});

test('rename and retype; bad input is refused', () => {
  const L = fresh();
  const b = byName(L, 'Bedroom 2');
  M.updateRoom(L, b.id, { name: '  Kids room ', room_type: 'study' });
  assert.strictEqual(b.name, 'Kids room');
  assert.strictEqual(b.room_type, 'study');
  assert.throws(() => M.updateRoom(L, b.id, { name: '   ' }));
  assert.throws(() => M.updateRoom(L, b.id, { room_type: 'garage' }));
});

test('changing floor moves the room and drops doors to the old floor', () => {
  const L = fresh();
  const bath = byName(L, 'Bathroom');
  M.setRoomFloor(L, bath.id, 1);
  assert.deepStrictEqual(L.floors.map((f) => f.level), [0, 1]);
  assert.ok(L.floors[1].rooms.some((r) => r.id === bath.id));
  assert.ok(!L.floors[0].rooms.some((r) => r.id === bath.id));
  const conn = L.connections.find((c) => [c.a, c.b].includes(bath.id));
  assert.strictEqual(conn.has_door, false);
  M.setRoomFloor(L, bath.id, 0); // and back: the empty floor 1 disappears
  assert.deepStrictEqual(L.floors.map((f) => f.level), [0]);
});

test('photos move between rooms and to other photos, never duplicated', () => {
  const L = fresh();
  const from = byName(L, 'Kitchen'), to = byName(L, 'Living room');
  const pid = from.photo_ids[0];
  M.movePhoto(L, pid, to.id);
  assert.ok(!from.photo_ids.includes(pid) && to.photo_ids.includes(pid));
  M.movePhoto(L, pid, null);
  assert.ok(!to.photo_ids.includes(pid) && L.unassigned_photo_ids.includes(pid));
  M.movePhoto(L, pid, from.id);
  const count = M.allRooms(L).filter((r) => r.photo_ids.includes(pid)).length + L.unassigned_photo_ids.filter((p) => p === pid).length;
  assert.strictEqual(count, 1);
  assert.throws(() => M.movePhoto(L, 'p999', to.id));
});

test('add and remove a connection; touching rooms get a door', () => {
  const L = fresh();
  const bath = byName(L, 'Bathroom'), b1 = byName(L, 'Bedroom 1');
  const touching = M.sharedWall(bath, b1);
  M.addConnection(L, bath.id, b1.id, 'door');
  const c = L.connections.find((x) => [x.a, x.b].sort().join('|') === [bath.id, b1.id].sort().join('|'));
  assert.strictEqual(c.confidence, 1);
  assert.strictEqual(c.has_door, Boolean(touching && touching.length >= M.DOOR_WIDTH));
  M.addConnection(L, b1.id, bath.id, 'opening'); // same pair: updated, not duplicated
  assert.strictEqual(L.connections.filter((x) => [x.a, x.b].includes(bath.id) && [x.a, x.b].includes(b1.id)).length, 1);
  M.removeConnection(L, b1.id, bath.id);
  assert.ok(!L.connections.some((x) => [x.a, x.b].includes(bath.id) && [x.a, x.b].includes(b1.id)));
  assert.throws(() => M.addConnection(L, bath.id, bath.id));
});

test('add a room without overlaps; delete one keeps its photos', () => {
  const L = fresh();
  const id = M.addRoom(L, 0, 'study');
  const study = M.findRoom(L, id).room;
  assert.deepStrictEqual([study.width, study.depth], M.DEFAULT_SIZES.study);
  assert.strictEqual(M.findOverlaps(L).length, 0);
  const k = byName(L, 'Kitchen');
  const photos = k.photo_ids.slice();
  M.deleteRoom(L, k.id);
  assert.ok(!M.findRoom(L, k.id));
  photos.forEach((p) => assert.ok(L.unassigned_photo_ids.includes(p)));
  assert.ok(!L.connections.some((c) => c.a === k.id || c.b === k.id));
});

test('overlaps are reported', () => {
  const L = fresh();
  const a = byName(L, 'Kitchen'), b = byName(L, 'Bedroom 2');
  M.moveRoom(L, a.id, b.x + 0.5, b.z + 0.5);
  const pairs = M.findOverlaps(L).map((p) => p.map((r) => r.name).sort().join('+'));
  assert.ok(pairs.includes('Bedroom 2+Kitchen'));
});

test('checkLayout accepts a real layout and rejects broken ones', () => {
  M.checkLayout(fresh());
  assert.throws(() => M.checkLayout({}), /floors/);
  assert.throws(() => M.checkLayout({ floors: [{ level: 0, rooms: [{ id: 'r1', x: 0, z: 0, width: 0, depth: 2 }] }] }), /positive/);
  assert.throws(() => M.checkLayout({ floors: [{ level: 0, rooms: [{ id: 'r1', x: 'a', z: 0, width: 1, depth: 2 }] }] }), /number/);
});

test('history keeps a limit and clears redo after a new change', () => {
  const h = new M.History(3);
  const s = (n) => ({ n: n });
  h.push(s(1)); h.push(s(2)); h.push(s(3)); h.push(s(4));
  assert.strictEqual(h.past.length, 3);
  const back = h.undo(s(5));
  assert.strictEqual(back.n, 4);
  assert.ok(h.canRedo);
  h.push(s(6));
  assert.ok(!h.canRedo);
});

// ---------------------------------------------------------------- run
let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log('ok   ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (err && err.message));
  }
}

// An edited layout for Python to validate against its schema.
if (out) {
  const L = fresh();
  const living = byName(L, 'Living room');
  M.moveRoom(L, byName(L, 'Balcony').id, living.x + living.width, living.z + 2);
  M.updateRoom(L, byName(L, 'Bedroom 2').id, { name: 'Kids room', room_type: 'study' });
  M.movePhoto(L, byName(L, 'Kitchen').photo_ids[0], null);
  M.addConnection(L, byName(L, 'Bathroom').id, byName(L, 'Bedroom 1').id, 'door');
  M.addRoom(L, 1, 'storage');
  fs.writeFileSync(out, JSON.stringify(L, null, 2));
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
