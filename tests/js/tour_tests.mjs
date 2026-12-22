// Tests for viewer/tourlogic.js on the demo flat. Run by tests/test_tour.py:
//   node tests/js/tour_tests.mjs <layout.json of the demo flat>
import assert from 'assert';
import fs from 'fs';
import * as T from '../../viewer/tourlogic.js';

const layout = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const idx = T.roomIndex(layout);
const id = (name) => Object.keys(idx).find((k) => idx[k].room.name === name);
const name = (rid) => idx[rid].room.name;
const pidOf = (original) => Object.keys(layout.photos).find((p) => layout.photos[p].original === original);

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('tour starts in the hallway', () => {
  assert.strictEqual(name(T.startRoom(layout)), 'Hallway');
});

test('hallway_a: living room ahead, two bedrooms on the left, bathroom as another way', () => {
  const ex = T.exitsForPhoto(layout, id('Hallway'), pidOf('hallway_a.jpg'));
  const sides = ex.placed.map((p) => [p.side, p.targets.map((t) => name(t.id)).sort().join('+')]);
  assert.deepStrictEqual(sides, [['left', 'Bedroom 1+Bedroom 2'], ['front', 'Living room']]);
  assert.deepStrictEqual(ex.others.map((o) => name(o.id)), ['Bathroom']);
});

test('hallway_b: bathroom on the right, living room becomes another way', () => {
  const ex = T.exitsForPhoto(layout, id('Hallway'), pidOf('hallway_b.jpg'));
  const right = ex.placed.find((p) => p.side === 'right');
  assert.deepStrictEqual(right.targets.map((t) => name(t.id)), ['Bathroom']);
  assert.ok(ex.others.some((o) => name(o.id) === 'Living room'));
});

test('every connection is reachable from every photo of a room', () => {
  Object.keys(idx).forEach((rid) => {
    const conns = T.connectionsOf(layout, rid).map((c) => c.id).sort();
    const photos = idx[rid].room.photo_ids.length ? idx[rid].room.photo_ids : [null];
    photos.forEach((pid) => {
      const ex = T.exitsForPhoto(layout, rid, pid);
      const reach = [].concat.apply([], ex.placed.map((p) => p.targets.map((t) => t.id))).concat(ex.others.map((o) => o.id));
      assert.deepStrictEqual(Array.from(new Set(reach)).sort(), conns, name(rid) + ' / ' + pid);
    });
  });
});

test('windows and unknown exits never become arrows', () => {
  const ex = T.exitsForPhoto(layout, id('Living room'), pidOf('living_room_a.jpg'));
  assert.ok(ex.placed.every((p) => p.targets.length > 0));
  assert.ok(!ex.placed.some((p) => p.side === 'front' && p.targets.length === 0));
});

test('low-confidence connection is marked on its arrow', () => {
  const ex = T.exitsForPhoto(layout, id('Living room'), pidOf('living_room_c.jpg'));
  const toBalcony = ex.placed.find((p) => p.targets.some((t) => name(t.id) === 'Balcony'));
  assert.ok(toBalcony && toBalcony.confidence < T.LOW_CONFIDENCE);
});

test('entering the living room from the hallway: the photo with the hallway behind you', () => {
  assert.strictEqual(T.entryPhoto(layout, id('Hallway'), id('Living room')), pidOf('living_room_a.jpg'));
});

test('entering Bedroom 1: the photo that does not look back at the door', () => {
  assert.strictEqual(T.entryPhoto(layout, id('Hallway'), id('Bedroom 1')), pidOf('bedroom_1_b.jpg'));
});

test('room without photos: no entry photo, but all its ways out', () => {
  const L = JSON.parse(JSON.stringify(layout));
  const hall = L.floors[0].rooms.find((r) => r.name === 'Hallway');
  hall.photo_ids = [];
  assert.strictEqual(T.entryPhoto(L, id('Living room'), hall.id), null);
  assert.strictEqual(T.exitsForPhoto(L, hall.id, null).others.length, T.connectionsOf(L, hall.id).length);
  assert.notStrictEqual(name(T.startRoom(L)), 'Hallway'); // prefers a start room with photos
});

test('stairs are offered as another way, never as an arrow', () => {
  const L = JSON.parse(JSON.stringify(layout));
  L.floors.push({ level: 1, rooms: [{ id: 'up1', name: 'Landing', room_type: 'hallway', x: 0, z: 0, width: 1.5, depth: 4, photo_ids: [] }], doors: [] });
  L.connections.push({ a: id('Hallway'), b: 'up1', kind: 'stairs', confidence: 0.7, has_door: false });
  const ex = T.exitsForPhoto(L, id('Hallway'), pidOf('hallway_a.jpg'));
  assert.ok(ex.others.some((o) => o.id === 'up1' && o.kind === 'stairs'));
  assert.ok(!ex.placed.some((p) => p.targets.some((t) => t.id === 'up1')));
});

test('roomOfPhoto', () => {
  assert.strictEqual(name(T.roomOfPhoto(layout, pidOf('kitchen_b.jpg'))), 'Kitchen');
  assert.strictEqual(T.roomOfPhoto(layout, 'p999'), null);
});

let failed = 0;
for (const [n, fn] of tests) {
  try { fn(); console.log('ok   ' + n); } catch (err) { failed++; console.log('FAIL ' + n + '\n     ' + (err && err.message)); }
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
