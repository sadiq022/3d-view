// Viewer UI: loads layout.json (or embedded data), wires the toolbar, side panel, lightbox and editor.
import { LOW_CONFIDENCE, ROOM_COLORS, TourScene, prettyType } from 'flattour/scene.js';
import { createEditor } from 'flattour/editor.js';
import { createTour } from 'flattour/tour.js';

const $ = (sel) => document.querySelector(sel);
const params = new URLSearchParams(location.search);

/** Small DOM helper: el('div', {className: 'x'}, 'text', child). Text is never parsed as HTML. */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// ------------------------------------------------------------------ data

async function loadData() {
  // `export` embeds everything in the page; `serve` provides layout.json next to index.html.
  if (window.FLATTOUR_DATA) return window.FLATTOUR_DATA;
  const url = params.get('layout') || 'layout.json';
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status}).`);
  return { layout: await res.json(), photoUrls: null };
}

const state = {
  layout: null,
  photoUrls: null,
  rooms: new Map(),       // id -> room (with .level)
  selected: null,
  carouselIndex: 0,
  lightbox: null,         // { ids, index }
  view: 'top',
  floorSel: 'all',
};

const photoUrl = (pid) => state.photoUrls?.[pid] ?? state.layout.photos?.[pid]?.file ?? '';

function photoCaption(pid) {
  const p = state.layout.photos?.[pid];
  const parts = [pid];
  if (p?.original) parts.push(p.original);
  return parts.join(' · ');
}

function indexRooms() {
  state.rooms = new Map();
  for (const f of state.layout.floors) for (const r of f.rooms) state.rooms.set(r.id, { ...r, level: f.level });
}

// ------------------------------------------------------------------ panel

function renderPanel() {
  const panel = $('#panel'), body = $('#panel-body');
  const room = state.rooms.get(state.selected);
  $('#app').classList.toggle('panel-open', Boolean(room)); // shrinks the 3D view beside the panel
  if (!room) { panel.hidden = true; return; }
  panel.hidden = false;
  body.replaceChildren();
  const editing = editor.editing;

  const color = ROOM_COLORS[room.room_type] || ROOM_COLORS.other;
  const floors = state.layout.floors.length;
  body.append(
    el('h2', {}, room.name),
    el('div', { className: 'sub' },
      el('span', { className: 'chip' }, el('span', { className: 'dot', style: `background:${color}` }), prettyType(room.room_type)),
      floors > 1 ? el('span', { className: 'chip' }, floorName(room.level)) : null,
      el('span', { className: 'chip', title: 'Default size for this room type, not a measurement' },
        `≈ ${fmt(room.width)} × ${fmt(room.depth)} m (estimate)`)),
    editing ? null : el('button', { type: 'button', className: 'tour-here', onClick: () => tour.open({ roomId: room.id }) },
      'Start photo tour here'),
  );
  if (room.unplaced) {
    body.append(el('p', { className: 'note danger' }, editing
      ? 'Unplaced: drag it next to the room it belongs to (top view).'
      : 'Unplaced: no connection to the rest of the plan was found, so this room is parked below it. Check where it belongs.'));
  }
  if (editing) body.append(editor.roomForm(room));

  body.append(el('h3', {}, `Photos (${room.photo_ids.length})`));
  if (!room.photo_ids.length) {
    body.append(el('div', { className: 'empty' }, 'No photos of this room. It was inferred, not photographed.'));
  } else {
    body.append(renderCarousel(room));
    if (editing) {
      const i = Math.min(state.carouselIndex, room.photo_ids.length - 1);
      body.append(editor.photoMove(room, room.photo_ids[i]));
    }
  }
  if (editing) body.append(editor.photoAdd(room) || '');

  const conns = (state.layout.connections || []).filter((c) => c.a === room.id || c.b === room.id);
  body.append(el('h3', {}, `Connections (${conns.length})`));
  if (!conns.length && !editing) {
    body.append(el('div', { className: 'empty' }, 'No connections found.'));
  } else if (conns.length) {
    const list = el('ul', { className: 'conn-list' });
    for (const c of conns.sort((p, q) => q.confidence - p.confidence)) {
      const otherId = c.a === room.id ? c.b : c.a;
      const other = state.rooms.get(otherId);
      const low = c.confidence < LOW_CONFIDENCE;
      const kind = c.kind === 'stairs' ? 'Stairs to' : c.kind === 'opening' ? 'Opening to' : 'Door to';
      list.append(el('li', {},
        editing ? editor.removeConnectionButton(c) : null,
        el('span', { className: `conf${low ? ' low' : ''}`, title: 'Model confidence (0 to 1)' },
          `${low ? 'check · ' : ''}${Number(c.confidence).toFixed(2)}`),
        `${kind} `,
        el('button', { type: 'button', className: 'link', onClick: () => select(otherId) }, other?.name ?? otherId),
        !c.has_door && c.kind !== 'stairs' ? el('span', { className: 'evidence' }, 'Rooms do not touch in this layout, so no door is drawn.') : null,
        c.evidence ? el('span', { className: 'evidence' }, c.evidence) : null));
    }
    body.append(list);
  }
  if (editing) {
    body.append(editor.addConnectionRow(room));
    body.append(editor.deleteRoomButton(room));
  }
}

function renderCarousel(room) {
  const ids = room.photo_ids;
  const i = Math.min(state.carouselIndex, ids.length - 1);
  const pid = ids[i];
  const go = (d) => { state.carouselIndex = (i + d + ids.length) % ids.length; renderPanel(); };
  const main = el('div', { className: 'main' },
    el('img', { src: photoUrl(pid), alt: `${room.name}, photo ${i + 1} of ${ids.length}`, onClick: () => openLightbox(ids, i) }),
    ids.length > 1 ? el('button', { type: 'button', className: 'nav prev', 'aria-label': 'Previous photo', onClick: () => go(-1) }, '‹') : null,
    ids.length > 1 ? el('button', { type: 'button', className: 'nav next', 'aria-label': 'Next photo', onClick: () => go(1) }, '›') : null,
    el('span', { className: 'counter' }, `${i + 1} / ${ids.length}`));
  const thumbs = ids.length > 1 ? el('div', { className: 'thumbs' }, ids.map((t, j) =>
    el('button', { type: 'button', 'aria-current': j === i ? 'true' : 'false', 'aria-label': `Photo ${j + 1}`,
      onClick: () => { state.carouselIndex = j; renderPanel(); } },
    el('img', { src: photoUrl(t), alt: '', loading: 'lazy' })))) : null;
  return el('div', { className: 'carousel' }, main, thumbs, photoMeta(pid));
}

function photoMeta(pid) {
  const label = state.layout.photos?.[pid]?.label;
  const box = el('div', { className: 'photo-meta' }, el('div', {}, photoCaption(pid)));
  if (state.layout.photos?.[pid]?.label_failed) box.append(el('div', {}, 'Labelling failed for this photo.'));
  if (label) {
    if (label.distinguishing) box.append(el('div', {}, el('b', {}, 'Looks like: '), label.distinguishing));
    if (label.features?.length) box.append(el('div', {}, el('b', {}, 'Features: '), label.features.join(', ')));
    box.append(el('div', {}, el('b', {}, 'Label confidence: '), Number(label.confidence ?? 0).toFixed(2)));
  }
  return box;
}

const fmt = (n) => (Math.round(n * 100) / 100).toString();
const floorName = (level) => (Number(level) === 0 ? 'Ground floor (0)' : `Floor ${level}`);

// ------------------------------------------------------------------ lightbox

function openLightbox(ids, index) {
  state.lightbox = { ids, index };
  renderLightbox();
}

function renderLightbox() {
  const box = $('#lightbox');
  if (!state.lightbox || !state.lightbox.ids.length) { state.lightbox = null; box.hidden = true; return; }
  const { ids, index } = state.lightbox;
  const pid = ids[index];
  box.hidden = false;
  $('#lightbox-img').src = photoUrl(pid);
  $('#lightbox-img').alt = photoCaption(pid);
  $('#lightbox-caption').textContent = `${index + 1} / ${ids.length} · ${photoCaption(pid)}`;
  $('#lightbox-prev').hidden = $('#lightbox-next').hidden = ids.length < 2;
}

function stepLightbox(d) {
  if (!state.lightbox) return;
  const n = state.lightbox.ids.length;
  state.lightbox.index = (state.lightbox.index + d + n) % n;
  renderLightbox();
}

// ------------------------------------------------------------------ legend & toolbar

function renderLegend() {
  const types = new Set();
  for (const f of state.layout.floors) for (const r of f.rooms) types.add(r.room_type);
  const rows = [...types].sort().map((t) =>
    el('div', { className: 'row' }, el('span', { className: 'swatch', style: `background:${ROOM_COLORS[t] || ROOM_COLORS.other}` }), prettyType(t)));
  $('#legend-body').replaceChildren(...rows, el('hr'),
    el('div', { className: 'row' }, el('span', { className: 'line' }), 'Connection'),
    el('div', { className: 'row' }, el('span', { className: 'line dashed' }), `Low confidence (< ${LOW_CONFIDENCE}): check`),
    el('div', { className: 'row' }, el('span', { className: 'line missing' }), 'Connected, but rooms do not touch'),
    el('div', { className: 'row' }, el('span', { className: 'swatch unplaced' }), 'Unplaced room'));
}

function renderFloorSelect() {
  const levels = state.layout.floors.map((f) => f.level);
  const select = $('#floor-select');
  $('#floor-picker').hidden = levels.length < 2;
  if (state.floorSel !== 'all' && !levels.map(String).includes(String(state.floorSel))) state.floorSel = 'all';
  select.replaceChildren(el('option', { value: 'all' }, 'All floors'),
    ...levels.map((l) => el('option', { value: String(l) }, floorName(l))));
  select.value = String(state.floorSel);
}

function renderOtherPhotosButton() {
  const other = state.layout.unassigned_photo_ids || [];
  const btn = $('#btn-other-photos');
  btn.hidden = !other.length;
  btn.textContent = `Other photos (${other.length})`;
}

function setView(v) {
  const walking = v === 'walk';
  if (walking && state.selected) select(null); // the walk view uses the whole screen
  state.view = v;
  document.body.classList.toggle('walking', walking);
  $('#walk-hud').hidden = !walking;
  scene.setView(v);
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
  editor.refreshStatus();
  if (editor.editing) renderPanel();
}

// ------------------------------------------------------------------ walk view HUD

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
  return n;
};
let walkMarker = null;
let walkMapLevel = null;

function renderWalkMap(level, roomId) {
  const floor = state.layout.floors.find((f) => f.level === level);
  const box = $('#walk-map');
  box.replaceChildren();
  walkMapLevel = level;
  walkMarker = null;
  if (!floor || !floor.rooms.length) return;
  const placed = floor.rooms.filter((r) => !r.unplaced);
  const pad = 0.6;
  const minX = Math.min(...placed.map((r) => r.x)) - pad, minZ = Math.min(...placed.map((r) => r.z)) - pad;
  const maxX = Math.max(...placed.map((r) => r.x + r.width)) + pad, maxZ = Math.max(...placed.map((r) => r.z + r.depth)) + pad;
  const svg = svgEl('svg', { viewBox: `${minX} ${minZ} ${maxX - minX} ${maxZ - minZ}`, role: 'img' });
  for (const r of placed) {
    const rect = svgEl('rect', { x: r.x, y: r.z, width: r.width, height: r.depth,
      fill: ROOM_COLORS[r.room_type] || ROOM_COLORS.other, class: r.id === roomId ? 'here' : '' });
    const t = svgEl('title');
    t.textContent = r.name;
    rect.append(t);
    svg.append(rect);
  }
  for (const d of floor.doors || []) svg.append(svgEl('circle', { cx: d.x, cy: d.z, r: 0.2, class: 'door' }));
  walkMarker = svgEl('g', { class: 'you' });
  walkMarker.append(svgEl('path', { d: 'M0 0 L-0.9 -1.8 L0.9 -1.8 Z' }), svgEl('circle', { r: 0.3 }));
  svg.append(walkMarker);
  box.append(svg, el('span', { className: 'map-label' }, state.layout.floors.length > 1 ? floorName(level) : 'Floor plan'));
}

function onWalkRoom(roomId, level) {
  const room = state.rooms.get(roomId);
  $('#walk-room').textContent = room ? room.name : 'a doorway';
  $('#walk-floor').textContent = state.layout.floors.length > 1 ? `· ${floorName(level)}` : '';
  $('#walk-photos').disabled = !room || !room.photo_ids.length;
  $('#walk-tour').disabled = !room;
  // stairs from this room to other floors
  const stairs = $('#walk-stairs');
  stairs.replaceChildren();
  if (room) {
    for (const c of state.layout.connections || []) {
      if (c.a !== roomId && c.b !== roomId) continue;
      const other = state.rooms.get(c.a === roomId ? c.b : c.a);
      if (!other || other.level === room.level) continue;
      stairs.append(el('button', { type: 'button', onClick: () => scene.walker.teleport(other.id) },
        `${other.level > room.level ? 'Upstairs' : 'Downstairs'} to ${other.name}`));
    }
  }
  renderWalkMap(level, roomId);
  const w = scene?.walker;
  if (w?.pos) onWalkPose({ x: w.pos.x, z: w.pos.z, yaw: w.yaw, level: w.level });
}

function onWalkPose({ x, z, yaw, level }) {
  if (level !== walkMapLevel || !walkMarker) return;
  walkMarker.setAttribute('transform', `translate(${x} ${z}) rotate(${(-yaw * 180) / Math.PI})`);
}

function setupWalkHud() {
  $('#walk-exit').addEventListener('click', () => setView('top'));
  $('#walk-restart').addEventListener('click', () => { scene.walker.reset(); scene.requestRender(); });
  $('#walk-photos').addEventListener('click', () => {
    const room = state.rooms.get(scene.walker.roomId);
    if (room?.photo_ids.length) openLightbox(room.photo_ids, 0);
  });
  $('#walk-tour').addEventListener('click', () => { if (scene.walker.roomId) tour.open({ roomId: scene.walker.roomId }); });
  document.querySelectorAll('#walk-pad [data-hold]').forEach((b) => {
    const on = (e) => { e.preventDefault(); b.classList.add('on'); scene.walker.hold(b.dataset.hold, true); };
    const off = () => { b.classList.remove('on'); scene.walker.hold(b.dataset.hold, false); };
    b.addEventListener('pointerdown', on);
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => b.addEventListener(t, off));
  });
}

function setFloor(sel) {
  state.floorSel = sel;
  $('#floor-select').value = String(sel);
  scene.setFloor(sel);
}

function setupToolbar() {
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $('#floor-select').addEventListener('change', (e) => setFloor(e.target.value));
  $('#toggle-connections').addEventListener('change', (e) => scene.setShowConnections(e.target.checked));
  $('#toggle-cutaway').addEventListener('change', (e) => scene.setCutaway(e.target.checked));
  $('#btn-fit').addEventListener('click', () => scene.frame());
  $('#btn-other-photos').title = 'Photos not assigned to any room (exterior, unclear, or labelling failed)';
  $('#btn-other-photos').addEventListener('click', () => openLightbox(state.layout.unassigned_photo_ids || [], 0));
  $('#btn-tour').addEventListener('click', () => tour.open());
  editor.setupToolbar();

  renderFloorSelect();
  renderOtherPhotosButton();
  // initial state from the URL: ?view=orbit&floor=1&room=r3&edit=1
  setupWalkHud();
  const view = params.get('view');
  if (view === 'orbit' || view === '3d') setView('orbit');
  else if (view === 'walk') setView('walk');
  // several floors: start on the lowest one (stacked floors hide each other); ?floor=all shows all
  const levels = state.layout.floors.map((f) => f.level);
  let floor = params.get('floor');
  if (!(floor === 'all' || levels.map(String).includes(floor))) floor = levels.length > 1 ? String(Math.min(...levels)) : null;
  if (floor) setFloor(floor);
}

// ------------------------------------------------------------------ main

let scene;
const editor = createEditor({
  state, el, $,
  canSaveToServer: !window.FLATTOUR_DATA,
  rebuild: ({ keepView = true } = {}) => {
    indexRooms();
    if (state.selected && !state.rooms.has(state.selected)) state.selected = null;
    // follow the selected room if an edit moved it to another floor
    const sel = state.rooms.get(state.selected);
    let floorChanged = false;
    if (sel && state.floorSel !== 'all' && String(sel.level) !== String(state.floorSel)) {
      state.floorSel = String(sel.level);
      floorChanged = true;
    }
    scene.setLayout(state.layout, { keepView: true });
    renderFloorSelect();
    scene.setFloor(state.floorSel, { frame: floorChanged || !keepView });
    scene.selectRoom(state.selected);
    renderLegend();
    renderOtherPhotosButton();
    renderPanel();
  },
  select: (id) => select(id),
  onEditingChange: (on) => {
    scene.setEditable(on);
    if (on && state.view !== 'top') setView('top');
    renderPanel();
  },
});

const tour = createTour({
  state, el, $,
  photoUrl: (pid) => photoUrl(pid),
  openLightbox: (ids, i) => openLightbox(ids, i),
  onClose: (roomId) => { // back where you were: in the walk, or selected on the plan
    if (!roomId) return;
    if (state.view === 'walk') { scene.walker.teleport(roomId); scene.requestRender(); } else select(roomId);
  },
});

function select(id) {
  if (id && !state.rooms.has(id)) id = null;
  if (id !== state.selected) state.carouselIndex = 0;
  state.selected = id;
  const room = state.rooms.get(id);
  if (room && state.floorSel !== 'all' && String(room.level) !== String(state.floorSel)) setFloor(String(room.level));
  scene.selectRoom(id);
  renderPanel();
}

function showMessage(...content) {
  const box = $('#message');
  box.hidden = false;
  box.replaceChildren(...content);
}

async function main() {
  try {
    const data = await loadData();
    state.layout = data.layout;
    state.photoUrls = data.photoUrls || null;
  } catch (err) {
    showMessage(el('strong', {}, 'No layout loaded. '), String(err.message || err), el('br'), el('br'),
      'Build one with ', el('code', {}, 'python -m flattour run-all <photos>'),
      ' and open it with ', el('code', {}, 'python -m flattour serve <project>'), '.');
    return;
  }
  indexRooms();

  try {
    scene = new TourScene($('#viewport'), {
      onRoomClick: (id) => select(id),
      ...editor.sceneCallbacks,
      photoUrl: (pid) => photoUrl(pid),
      onWalkRoom, onWalkPose,
      onWalkPhoto: (roomId, pid) => {
        const ids = state.rooms.get(roomId)?.photo_ids || [pid];
        openLightbox(ids, Math.max(0, ids.indexOf(pid)));
      },
      isWalkBlocked: () => tour.isOpen || Boolean(state.lightbox),
    });
  } catch (err) {
    showMessage(el('strong', {}, 'This browser could not start 3D graphics (WebGL). '), String(err.message || err));
    return;
  }
  scene.setLayout(state.layout);
  renderLegend();
  setupToolbar();

  tour.setup(); // before the keydown handler below, so Esc closes an open photo before the tour
  $('#panel-close').addEventListener('click', () => select(null));
  $('#lightbox-close').addEventListener('click', () => { state.lightbox = null; renderLightbox(); });
  $('#lightbox-prev').addEventListener('click', () => stepLightbox(-1));
  $('#lightbox-next').addEventListener('click', () => stepLightbox(1));
  $('#lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') { state.lightbox = null; renderLightbox(); } });
  document.addEventListener('keydown', (e) => {
    if (state.lightbox) {
      if (e.key === 'Escape') { state.lightbox = null; renderLightbox(); }
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
    } else if (tour.isOpen) {
      // the tour handles its own keys
    } else if (e.key === 'Escape' && state.view === 'walk' && !e.target.closest?.('input, select, textarea')) {
      setView('top');
    } else if (e.key === 'Escape' && !e.target.closest?.('input, select, textarea')) select(null);
  });

  if (params.get('edit') === '1') editor.setEditing(true);
  // deep links: ?room=r3 selects a room, ?photo=p004 also opens that photo large
  const photo = params.get('photo');
  const roomId = params.get('room') || (photo && [...state.rooms.values()].find((r) => r.photo_ids.includes(photo))?.id);
  if (roomId && state.view === 'walk') {
    scene.walker.teleport(roomId); // ?view=walk&room=r7 starts the walk in that room
  } else if (roomId) {
    select(roomId);
    await new Promise((r) => requestAnimationFrame(r)); // let the panel shrink the view, then fit
    scene.resize();
    scene.frame();
  }
  if (photo && state.layout.photos?.[photo] && !params.get('tour')) {
    const ids = state.rooms.get(state.selected)?.photo_ids || [photo];
    openLightbox(ids, Math.max(0, ids.indexOf(photo)));
  }
  // ?tour=1 starts the photo tour at the entrance; ?tour=r3 in a room; ?tour=p004 at a photo
  const tourParam = params.get('tour');
  if (tourParam) {
    if (state.layout.photos?.[tourParam]) tour.open({ pid: tourParam });
    else if (state.rooms.has(tourParam)) tour.open({ roomId: tourParam });
    else tour.open();
  }
  window.flattour = { state, scene, select, editor, tour }; // handy for debugging in the console
  document.body.dataset.ready = 'true';
  if (params.get('selftest') === '1') {
    const { runSelfTest } = await import('flattour/selftest.js');
    await runSelfTest({ state, scene, editor, select, tour });
  }
}

main();
