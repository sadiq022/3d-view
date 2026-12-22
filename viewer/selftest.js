// In-browser smoke test of the editor. Loaded only with ?selftest=1 (never in normal use).
// It drives the real UI with synthetic pointer/keyboard events on the demo flat and writes the
// results into <pre id="selftest-results">; the page title becomes "SELFTEST <passed>/<total>".
// It saves to the served project, so run it on a throwaway copy, never on real work.
import * as THREE from 'three';

export async function runSelfTest({ state, scene, editor, select, tour }) {
  const results = [];
  const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: String(detail) });
  const $ = (s) => document.querySelector(s);
  const room = (name) => [...state.rooms.values()].find((r) => r.name === name);
  const conn = (a, b) => (state.layout.connections || []).find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a));
  const canvas = scene.renderer.domElement;
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const toScreen = (x, z, level) => {
    scene.scene.updateMatrixWorld();
    scene.camera.updateMatrixWorld();
    const g = scene.floorGroups.get(level);
    const v = new THREE.Vector3(x, 0, z).add(g.position).project(scene.camera);
    const rect = canvas.getBoundingClientRect();
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  };
  const fire = (type, p) => canvas.dispatchEvent(new PointerEvent(type, {
    clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 7, pointerType: 'mouse', isPrimary: true, bubbles: true, cancelable: true,
  }));
  const drag = (from, to) => {
    fire('pointerdown', from);
    for (let i = 1; i <= 6; i++) fire('pointermove', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
    fire('pointerup', to);
  };
  const key = (k, opts = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));
  const change = (sel, value) => { const e = $(sel); e.value = value; e.dispatchEvent(new Event('change', { bubbles: true })); };

  scene.renderNow(); // no waiting on animation frames: headless browsers may not deliver them
  try {
    // 0. photo tour (before any edits, on the original labels)
    const original = (pid) => state.layout.photos[pid]?.original;
    const spots = () => [...document.querySelectorAll('#tour-hotspots .spot')];
    tour.open();
    check('tour opens in the hallway', tour.isOpen && !$('#tour').hidden && $('#tour-room').textContent === 'Hallway', $('#tour-room').textContent);
    check('hallway photo shows 3 arrows (2 bedrooms left, living room ahead)',
      spots().length === 3 && spots().some((s) => s.closest('.side-front') && s.textContent.includes('Living room')),
      spots().map((s) => s.textContent).join(' | '));
    check('bathroom is offered under other ways', [...document.querySelectorAll('#tour-ways .way')].some((w) => w.textContent.includes('Bathroom')));
    spots().find((s) => s.textContent.includes('Living room')).click();
    check('arrow walks into the living room', $('#tour-room').textContent === 'Living room');
    check('lands on the photo with the hallway behind', original(tour.pid) === 'living_room_a.jpg', original(tour.pid));
    key('ArrowRight');
    check('ArrowRight looks at the next photo of the room', original(tour.pid) === 'living_room_b.jpg', original(tour.pid));
    check('low-confidence balcony arrow is marked', (() => { key('ArrowRight'); return spots().some((s) => s.classList.contains('low') && s.textContent.includes('Balcony')); })());
    $('#tour-back').click();
    check('Back returns to the hallway photo', $('#tour-room').textContent === 'Hallway' && original(tour.pid) === 'hallway_a.jpg', original(tour.pid));
    const kitchenRect = [...document.querySelectorAll('#tour-map rect')].find((r) => r.textContent === 'Go to Kitchen');
    kitchenRect.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    check('clicking the mini plan jumps to the kitchen', $('#tour-room').textContent === 'Kitchen');
    key('Escape');
    check('Esc closes the tour and selects where you were', $('#tour').hidden && state.rooms.get(state.selected)?.name === 'Kitchen');

    // 0b. walk view
    const walker = scene.walker;
    $('[data-view="walk"]').click();
    check('Walk button enters the walk view', walker.active && state.view === 'walk' && !$('#walk-hud').hidden && $('#panel').hidden);
    check('walk starts in the hallway', $('#walk-room').textContent === 'Hallway', $('#walk-room').textContent);
    check('photos hang on the walls', scene.frameMeshes(walker.level).length >= 2 * 5, scene.frameMeshes(walker.level).length);
    const p0 = { ...walker.pos };
    walker.hold('forward', true);
    for (let i = 0; i < 20; i++) walker.step(0.05);
    walker.hold('forward', false);
    const moved = Math.hypot(walker.pos.x - p0.x, walker.pos.z - p0.z);
    check('holding forward walks about 1.5 m', moved > 0.5 && moved < 1.6, moved.toFixed(2));
    walker.hold('turnLeft', true);
    walker.step(0.5);
    walker.hold('turnLeft', false);
    for (let i = 0; i < 200; i++) { walker.hold('forward', true); walker.step(0.05); }
    walker.hold('forward', false);
    check('walking into a wall stays inside the flat', ['Hallway', 'Bedroom 1', 'Bedroom 2', 'Bathroom', 'Living room'].includes($('#walk-room').textContent), $('#walk-room').textContent);
    // click-to-go across rooms: to the middle of the kitchen (two doors away)
    walker.reset();
    const kRoom = room('Kitchen');
    walker.goTo({ x: kRoom.x + kRoom.width / 2, z: kRoom.z + kRoom.depth / 2 });
    for (let i = 0; i < 1500 && walker.path.length; i++) walker.step(0.05);
    check('walking to a point finds the way through the doors', $('#walk-room').textContent === 'Kitchen', $('#walk-room').textContent);
    // click a photo on a wall: face the nearest frame, click its centre on screen
    const frames = scene.frameMeshes(walker.level).filter((m) => m.userData.roomId === kRoom.id && m.position.z > 0.02);
    const framePos = frames[0].getWorldPosition(new THREE.Vector3());
    walker.yaw = Math.atan2(-(framePos.x - walker.pos.x), -(framePos.z - walker.pos.z));
    walker.pitch = 0;
    walker._sync();
    scene.renderNow();
    scene.walkCam.updateMatrixWorld();
    const sp = framePos.clone().project(scene.walkCam);
    const rect = canvas.getBoundingClientRect();
    const at = { x: rect.left + ((sp.x + 1) / 2) * rect.width, y: rect.top + ((1 - sp.y) / 2) * rect.height };
    fire('pointerdown', at);
    fire('pointerup', at);
    check('clicking a photo on the wall opens it large', !$('#lightbox').hidden && state.lightbox?.ids.includes(frames[0].userData.photoId));
    key('Escape'); // closes the photo
    key('Escape'); // leaves the walk
    check('Esc closes the photo, then leaves the walk', $('#lightbox').hidden && state.view === 'top' && !walker.active && $('#walk-hud').hidden);

    editor.setEditing(true);
    check('edit mode shows the edit tools', !$('#edit-tools').hidden && state.view === 'top');

    // 1. drag a room
    const b0 = room('Balcony'), living = room('Living room');
    const c0 = conn(b0.id, living.id);
    check('balcony starts with a door to the living room', c0 && c0.has_door);
    select(b0.id);
    drag(toScreen(b0.x + b0.width / 2, b0.z + b0.depth / 2, b0.level),
      toScreen(b0.x + b0.width / 2 + 3, b0.z + b0.depth / 2 + 2, b0.level));
    const b1 = room('Balcony');
    check('drag moves the room about 3 m east, 2 m south', near(b1.x, b0.x + 3, 0.35) && near(b1.z, b0.z + 2, 0.35), `${b0.x},${b0.z} -> ${b1.x},${b1.z}`);
    check('moved room lands on the grid or a wall', [b1.x, b1.z].every((v) => near(v * 4, Math.round(v * 4), 1e-6)), `${b1.x},${b1.z}`);
    check('moving it away removes the door', !conn(b1.id, living.id).has_door);

    // 2. undo (keyboard) and redo (button)
    key('z', { ctrlKey: true });
    const b2 = room('Balcony');
    check('Ctrl+Z puts it back with its door', b2.x === b0.x && b2.z === b0.z && conn(b2.id, living.id).has_door);
    $('#btn-redo').click();
    check('Redo moves it again', room('Balcony').x === b1.x);
    $('#btn-undo').click();

    // 3. a press without movement selects
    const bed = room('Bedroom 1');
    const pc = toScreen(bed.x + bed.width / 2, bed.z + bed.depth / 2, bed.level);
    fire('pointerdown', pc);
    fire('pointerup', pc);
    check('click selects a room in edit mode', state.selected === bed.id, state.selected);

    // 4. resize with the corner handle
    const k0 = room('Kitchen');
    select(k0.id);
    drag(toScreen(k0.x + k0.width - 0.2, k0.z + k0.depth - 0.2, k0.level),
      toScreen(k0.x + k0.width - 0.2 + 1, k0.z + k0.depth - 0.2 + 0.5, k0.level));
    const k1 = room('Kitchen');
    check('corner handle resizes by +1 m x +0.5 m', near(k1.width, k0.width + 1, 0.13) && near(k1.depth, k0.depth + 0.5, 0.13), `${k0.width}x${k0.depth} -> ${k1.width}x${k1.depth}`);
    check('resize keeps the position', k1.x === k0.x && k1.z === k0.z);

    // 5. rename and retype through the panel form
    select(bed.id);
    change('#ed-name', 'Master bedroom');
    check('rename updates the room', room('Master bedroom')?.id === bed.id);
    scene.renderNow(); // labels are attached to the page when a frame is drawn
    check('rename updates the 3D label', [...document.querySelectorAll('.room-label')].some((l) => l.textContent.startsWith('Master bedroom')));
    change('#ed-type', 'study');
    check('type change applies', state.rooms.get(bed.id).room_type === 'study');

    // 6. move a photo to another room
    const pid = state.rooms.get(bed.id).photo_ids[0];
    const kitchen = room('Kitchen');
    change('#ed-photo-move', kitchen.id);
    check('photo moved to the kitchen', state.rooms.get(kitchen.id).photo_ids.includes(pid) && !state.rooms.get(bed.id).photo_ids.includes(pid));

    // 7. add a connection, then undo it
    const before = state.layout.connections.length;
    select(bed.id);
    change('#ed-conn-room', kitchen.id);
    $('#ed-conn-kind').value = 'door';
    [...document.querySelectorAll('.conn-add button')][0].click();
    check('connection added', state.layout.connections.length === before + 1 && conn(bed.id, kitchen.id));
    editor.undo();
    check('undo removes it', state.layout.connections.length === before);

    // 8. add a room, delete it (two clicks), undo the delete
    change('#add-room', 'study');
    const added = state.rooms.get(state.selected);
    check('Add room creates and selects a study', added && added.room_type === 'study');
    const del = () => [...document.querySelectorAll('.edit-delete button')][0];
    del().click();
    del().click();
    check('delete needs two clicks and removes the room', !state.rooms.has(added.id));
    editor.undo();
    check('undo restores the deleted room', state.rooms.has(added.id));

    // 9. overlap warning through the numeric fields
    select(kitchen.id);
    const target = state.rooms.get(bed.id);
    change('#ed-x', target.x + 0.5);
    change('#ed-z', target.z + 0.5);
    check('overlap is reported', /Overlapping/.test($('#edit-status').textContent), $('#edit-status').textContent);
    editor.undo();
    editor.undo();

    // 10. save to the project, read it back
    $('#btn-save').click();
    for (let i = 0; i < 60 && !/Saved|Not saved/.test($('#edit-status').textContent); i++) await sleep(50);
    check('Save reports success', /Saved/.test($('#edit-status').textContent), $('#edit-status').textContent);
    const saved = await (await fetch('layout.json', { cache: 'no-store' })).json();
    check('saved file has the edits', saved.floors.some((f) => f.rooms.some((r) => r.name === 'Master bedroom')));
  } catch (err) {
    check('no exception', false, err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err);
  }

  const passed = results.filter((r) => r.ok).length;
  const pre = document.createElement('pre');
  pre.id = 'selftest-results';
  pre.textContent = JSON.stringify({ passed, total: results.length, results }, null, 1);
  document.body.append(pre);
  document.title = `SELFTEST ${passed}/${results.length}`;
  return results;
}
