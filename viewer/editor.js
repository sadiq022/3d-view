// Editor: edit mode, undo/redo, save/load, and the editing controls shown in the side panel.
// Every change goes through commit(), which records history, recomputes doors and redraws.
import * as M from 'flattour/model.js';
import { prettyType } from 'flattour/scene.js';

/**
 * ctx: { state, el, $, rebuild(opts), select(id), canSaveToServer }
 * state.layout is the document being edited.
 */
export function createEditor(ctx) {
  const { state, el, $ } = ctx;
  const history = new M.History(100);
  const ed = { editing: false, dirty: false };

  // ---------------------------------------------------------------- core

  function setStatus(text, kind = '') {
    const s = $('#edit-status');
    s.textContent = text;
    s.className = kind;
  }

  function refreshStatus() {
    const overlaps = M.findOverlaps(state.layout);
    if (overlaps.length) {
      const names = overlaps.slice(0, 2).map(([a, b]) => `${a.name} / ${b.name}`).join(', ');
      setStatus(`Overlapping: ${names}${overlaps.length > 2 ? ` (+${overlaps.length - 2})` : ''}`, 'warn');
    } else if (ed.dirty) {
      setStatus(ctx.canSaveToServer ? 'Unsaved changes' : 'Changed: download to keep', 'dirty');
    } else {
      setStatus(ed.editing && state.view === 'orbit' ? 'Switch to Top to drag rooms' : '');
    }
    $('#btn-undo').disabled = !history.canUndo;
    $('#btn-redo').disabled = !history.canRedo;
  }

  /** Apply one change. fn mutates state.layout; errors are shown, not thrown. */
  ed.commit = function commit(fn, { keepView = true } = {}) {
    const before = M.clone(state.layout);
    try {
      fn(state.layout);
    } catch (err) {
      state.layout = before;
      setStatus(String(err.message || err), 'warn');
      return false;
    }
    M.recomputeDoors(state.layout);
    history.push(before);
    ed.dirty = true;
    ctx.rebuild({ keepView });
    refreshStatus();
    return true;
  };

  ed.undo = function undo() {
    const prev = history.undo(state.layout);
    if (!prev) return;
    state.layout = prev;
    ed.dirty = true;
    ctx.rebuild({ keepView: true });
    refreshStatus();
  };

  ed.redo = function redo() {
    const next = history.redo(state.layout);
    if (!next) return;
    state.layout = next;
    ed.dirty = true;
    ctx.rebuild({ keepView: true });
    refreshStatus();
  };

  ed.setEditing = function setEditing(on) {
    ed.editing = on;
    $('#btn-edit').setAttribute('aria-pressed', String(on));
    $('#btn-edit').textContent = on ? 'Done editing' : 'Edit';
    $('#edit-tools').hidden = !on;
    document.body.classList.toggle('editing', on);
    ctx.onEditingChange?.(on);
    refreshStatus();
  };

  ed.refreshStatus = refreshStatus;

  // ---------------------------------------------------------------- save / load

  async function saveToServer() {
    setStatus('Saving…');
    try {
      const res = await fetch('layout.json', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.layout),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || `HTTP ${res.status}`);
      ed.dirty = false;
      refreshStatus();
      setStatus('Saved to the project (previous version kept as layout.backup.json)', 'ok');
    } catch (err) {
      setStatus(`Not saved: ${err.message}. Use Download instead.`, 'warn');
    }
  }

  function download() {
    const blob = new Blob([JSON.stringify(state.layout, null, 2)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: 'layout.json' });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    if (!ctx.canSaveToServer) ed.dirty = false;
    refreshStatus();
  }

  async function loadFile(file) {
    try {
      const data = M.checkLayout(JSON.parse(await file.text()));
      const before = M.clone(state.layout);
      state.layout = data;
      history.push(before);
      ed.dirty = true;
      ctx.rebuild({ keepView: false });
      refreshStatus();
      setStatus(`Loaded ${file.name}`, 'ok');
    } catch (err) {
      setStatus(`Could not load ${file.name}: ${err.message}`, 'warn');
    }
  }

  // ---------------------------------------------------------------- toolbar wiring

  ed.setupToolbar = function setupToolbar() {
    $('#btn-edit').addEventListener('click', () => ed.setEditing(!ed.editing));
    $('#btn-undo').addEventListener('click', ed.undo);
    $('#btn-redo').addEventListener('click', ed.redo);
    $('#btn-save').hidden = !ctx.canSaveToServer;
    $('#btn-save').addEventListener('click', saveToServer);
    $('#btn-download').addEventListener('click', download);
    $('#file-load').addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) loadFile(f);
      e.target.value = '';
    });
    const add = $('#add-room');
    add.replaceChildren(el('option', { value: '' }, 'Add room…'),
      ...M.ROOM_TYPES.filter((t) => t !== 'exterior').map((t) => el('option', { value: t }, prettyType(t))));
    add.addEventListener('change', () => {
      const type = add.value;
      add.value = '';
      if (!type) return;
      const level = state.floorSel === 'all' || state.floorSel == null ? 0 : Number(state.floorSel);
      let id = null;
      if (ed.commit((L) => { id = M.addRoom(L, level, type); })) ctx.select(id);
    });
    document.addEventListener('keydown', (e) => {
      if (!ed.editing || e.target.closest?.('input, select, textarea')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); ed.undo(); }
      else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); ed.redo(); }
    });
    window.addEventListener('beforeunload', (e) => {
      if (ed.dirty && ctx.canSaveToServer) { e.preventDefault(); e.returnValue = ''; }
    });
    refreshStatus();
  };

  // ---------------------------------------------------------------- panel controls

  const field = (label, input) => el('label', { className: 'field' }, el('span', {}, label), input);

  /** Name, type, floor, size and position of the selected room. */
  ed.roomForm = function roomForm(room) {
    const levels = state.layout.floors.map((f) => f.level);
    const newLevel = Math.max(...levels) + 1;
    const name = el('input', { type: 'text', id: 'ed-name', value: room.name, maxlength: '60', autocomplete: 'off' });
    name.addEventListener('change', () => ed.commit((L) => M.updateRoom(L, room.id, { name: name.value })));
    const type = el('select', { id: 'ed-type' }, M.ROOM_TYPES.map((t) =>
      el('option', { value: t, selected: t === room.room_type }, prettyType(t))));
    type.addEventListener('change', () => ed.commit((L) => M.updateRoom(L, room.id, { room_type: type.value })));
    const floor = el('select', { id: 'ed-floor' },
      levels.map((l) => el('option', { value: String(l), selected: l === room.level }, l === 0 ? 'Ground (0)' : `Floor ${l}`)),
      el('option', { value: String(newLevel) }, `New floor (${newLevel})`));
    floor.addEventListener('change', () => ed.commit((L) => M.setRoomFloor(L, room.id, floor.value)));
    const num = (id, value, min) => el('input', { type: 'number', id, value: String(value), step: '0.25', min: min ?? null, inputmode: 'decimal' });
    const w = num('ed-width', room.width, M.MIN_SIZE), d = num('ed-depth', room.depth, M.MIN_SIZE);
    const x = num('ed-x', room.x), z = num('ed-z', room.z);
    const resize = () => ed.commit((L) => M.resizeRoom(L, room.id, Number(w.value), Number(d.value)));
    const move = () => ed.commit((L) => M.moveRoom(L, room.id, M.snapGrid(Number(x.value)), M.snapGrid(Number(z.value))));
    w.addEventListener('change', resize);
    d.addEventListener('change', resize);
    x.addEventListener('change', move);
    z.addEventListener('change', move);

    const overlapping = M.findOverlaps(state.layout)
      .filter(([a, b]) => a.id === room.id || b.id === room.id)
      .map(([a, b]) => (a.id === room.id ? b.name : a.name));

    return el('div', { className: 'edit-form' },
      field('Name', name),
      el('div', { className: 'row2' }, field('Type', type), field('Floor', floor)),
      el('div', { className: 'row2' }, field('Width (m)', w), field('Depth (m)', d)),
      el('div', { className: 'row2' }, field('x (m, east)', x), field('z (m, south)', z)),
      el('p', { className: 'hint' }, state.view === 'top'
        ? 'In the top view, drag the room to move it, or the orange corner to resize. It snaps to a 0.25 m grid and to nearby walls.'
        : 'Switch to the Top view to drag or resize rooms.'),
      overlapping.length ? el('p', { className: 'note danger' }, `Overlaps ${overlapping.join(', ')}. Move one of them.`) : null);
  };

  /** "Move this photo to…" for the photo shown in the carousel. */
  ed.photoMove = function photoMove(room, pid) {
    const sel = el('select', { id: 'ed-photo-move', 'aria-label': 'Move this photo to another room' },
      el('option', { value: '' }, 'Move this photo to…'),
      M.allRooms(state.layout).filter((r) => r.id !== room.id).map((r) => el('option', { value: r.id }, r.name)),
      el('option', { value: '__other' }, 'Other photos (no room)'));
    sel.addEventListener('change', () => {
      if (!sel.value) return;
      const to = sel.value === '__other' ? null : sel.value;
      ed.commit((L) => M.movePhoto(L, pid, to));
    });
    return el('div', { className: 'edit-inline' }, sel);
  };

  /** Pick a photo from "other photos" (or another room) to add to this room. */
  ed.photoAdd = function photoAdd(room) {
    const others = state.layout.unassigned_photo_ids || [];
    if (!others.length) return null;
    const sel = el('select', { id: 'ed-photo-add', 'aria-label': 'Add a photo to this room' },
      el('option', { value: '' }, `Add one of the other photos (${others.length})…`),
      others.map((pid) => el('option', { value: pid }, `${pid} · ${state.layout.photos?.[pid]?.original || ''}`)));
    sel.addEventListener('change', () => { if (sel.value) ed.commit((L) => M.movePhoto(L, sel.value, room.id)); });
    return el('div', { className: 'edit-inline' }, sel);
  };

  ed.removeConnectionButton = function removeConnectionButton(c) {
    return el('button', { type: 'button', className: 'mini danger', title: 'Remove this connection',
      onClick: () => ed.commit((L) => M.removeConnection(L, c.a, c.b)) }, 'Remove');
  };

  ed.addConnectionRow = function addConnectionRow(room) {
    const target = el('select', { id: 'ed-conn-room', 'aria-label': 'Connect to room' },
      el('option', { value: '' }, 'Connect to…'),
      M.allRooms(state.layout).filter((r) => r.id !== room.id).map((r) => el('option', { value: r.id }, r.name)));
    const kind = el('select', { id: 'ed-conn-kind', 'aria-label': 'Connection kind' },
      el('option', { value: 'door' }, 'Door'), el('option', { value: 'opening' }, 'Opening'), el('option', { value: 'stairs' }, 'Stairs'));
    const add = el('button', { type: 'button', className: 'mini', onClick: () => {
      if (target.value) ed.commit((L) => M.addConnection(L, room.id, target.value, kind.value));
    } }, 'Add');
    return el('div', { className: 'edit-inline conn-add' }, target, kind, add,
      el('p', { className: 'hint' }, 'A door is drawn once the two rooms share at least 0.9 m of wall.'));
  };

  ed.deleteRoomButton = function deleteRoomButton(room) {
    let armed = false;
    const btn = el('button', { type: 'button', className: 'mini danger wide', onClick: () => {
      if (!armed) { armed = true; btn.textContent = `Click again to delete ${room.name}`; return; }
      if (ed.commit((L) => M.deleteRoom(L, room.id))) ctx.select(null);
    } }, 'Delete room');
    return el('div', { className: 'edit-delete' }, btn,
      el('p', { className: 'hint' }, 'Its photos move to Other photos. Undo brings it back.'));
  };

  // callbacks for the scene's drag and resize
  ed.sceneCallbacks = {
    snapMove: (id, x, z) => M.snapMove(state.layout, id, x, z),
    snapSize: (w, d) => M.snapSize(w, d),
    onRoomMove: (id, x, z) => ed.commit((L) => M.moveRoom(L, id, x, z)),
    onRoomResize: (id, w, d) => ed.commit((L) => M.resizeRoom(L, id, w, d)),
  };

  return ed;
}
