// Photo tour: full-screen photos with arrows through the doors, a mini floor plan, and Back.
// Navigation rules live in tourlogic.js; this file only draws and handles input.
import * as T from 'flattour/tourlogic.js';
import { ROOM_COLORS, prettyType } from 'flattour/scene.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ARROWS = { // chevrons pointing the way you would walk
  left: 'M15 5 L8 12 L15 19', right: 'M9 5 L16 12 L9 19', front: 'M5 15 L12 8 L19 15', back: 'M5 9 L12 16 L19 9',
};
const SIDE_TEXT = { left: 'on the left', right: 'on the right', front: 'ahead', back: 'behind you' };
const KIND_TEXT = { door: 'Door to', opening: 'Opening to', stairs: 'Stairs to' };

/** ctx: { state, el, $, photoUrl(pid), onClose(roomId) } */
export function createTour(ctx) {
  const { state, el, $ } = ctx;
  const tour = { isOpen: false, roomId: null, pid: null, history: [] };
  let swipe = null;

  const rooms = () => T.roomIndex(state.layout);
  const roomName = (id) => rooms()[id]?.room.name ?? id;

  function arrow(side) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ARROWS[side] || ARROWS.front);
    svg.append(path);
    return svg;
  }

  // ---------------------------------------------------------------- navigation

  function go(roomId, pid, { push = true, how = 'walk' } = {}) {
    const idx = rooms();
    if (!idx[roomId]) return;
    if (push && tour.roomId) tour.history.push({ roomId: tour.roomId, pid: tour.pid });
    const photos = idx[roomId].room.photo_ids || [];
    tour.roomId = roomId;
    tour.pid = pid && photos.includes(pid) ? pid : (photos[0] ?? null);
    render(how);
  }

  function walkTo(targetId) {
    go(targetId, T.entryPhoto(state.layout, tour.roomId, targetId), { how: 'walk' });
  }

  function look(step) {
    const photos = rooms()[tour.roomId]?.room.photo_ids || [];
    if (photos.length < 2) return;
    const i = Math.max(0, photos.indexOf(tour.pid));
    tour.pid = photos[(i + step + photos.length) % photos.length];
    render('look');
  }

  function back() {
    const prev = tour.history.pop();
    if (prev) go(prev.roomId, prev.pid, { push: false, how: 'back' });
  }

  // ---------------------------------------------------------------- drawing

  function render(how) {
    const idx = rooms();
    const entry = idx[tour.roomId];
    const room = entry.room;
    const photos = room.photo_ids || [];
    const stage = $('#tour-stage');
    const img = $('#tour-img');

    $('#tour-room').textContent = room.name;
    const floorText = state.layout.floors.length > 1 ? (entry.level === 0 ? 'Ground floor · ' : `Floor ${entry.level} · `) : '';
    $('#tour-count').textContent = photos.length
      ? `${floorText}${prettyType(room.room_type)} · photo ${photos.indexOf(tour.pid) + 1} of ${photos.length}`
      : `${floorText}${prettyType(room.room_type)} · no photos`;
    $('#tour-back').disabled = !tour.history.length;
    $('#tour-prev').hidden = $('#tour-next').hidden = photos.length < 2;

    // photo (or an empty card), with a short transition
    stage.classList.remove('walk', 'look', 'back');
    void stage.offsetWidth; // restart the CSS animation
    stage.classList.add(how || 'look');
    if (tour.pid) {
      img.hidden = false;
      img.src = ctx.photoUrl(tour.pid);
      img.alt = `${room.name}, photo ${photos.indexOf(tour.pid) + 1} of ${photos.length}`;
      $('#tour-empty').hidden = true;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
      const empty = $('#tour-empty');
      empty.hidden = false;
      empty.replaceChildren(el('strong', {}, room.name), el('span', {}, 'No photos of this room. It was inferred from the other photos, not photographed.'));
    }
    const label = tour.pid ? state.layout.photos?.[tour.pid]?.label : null;
    $('#tour-caption').textContent = label?.distinguishing ? label.distinguishing : '';

    // arrows on the photo
    const exits = T.exitsForPhoto(state.layout, tour.roomId, tour.pid);
    const spots = $('#tour-hotspots');
    spots.replaceChildren();
    for (const slot of exits.placed) {
      const group = el('div', { className: `hotspot side-${slot.side}` });
      for (const t of slot.targets) {
        const low = t.confidence < T.LOW_CONFIDENCE;
        const btn = el('button', {
          type: 'button', className: `spot${low ? ' low' : ''}`,
          title: `${KIND_TEXT[slot.kind] || 'Door to'} ${roomName(t.id)} (${SIDE_TEXT[slot.side]}, confidence ${t.confidence.toFixed(2)})`,
          onClick: () => walkTo(t.id),
        }, arrow(slot.side), el('span', { className: 'spot-text' },
          el('b', {}, roomName(t.id)),
          el('small', {}, slot.side === 'back' ? 'behind you' : low ? 'check this way' : (KIND_TEXT[slot.kind] || 'Door to').split(' ')[0].toLowerCase())));
        group.append(btn);
      }
      spots.append(group);
    }

    // other ways out (always complete)
    const ways = $('#tour-ways');
    ways.replaceChildren();
    if (exits.others.length) {
      ways.append(el('span', { className: 'ways-label' }, exits.placed.length ? 'Other ways from here:' : 'Ways from here:'));
      for (const o of exits.others) {
        const low = o.confidence < T.LOW_CONFIDENCE;
        ways.append(el('button', { type: 'button', className: `way${low ? ' low' : ''}`, onClick: () => walkTo(o.id),
          title: `confidence ${o.confidence.toFixed(2)}` }, `${KIND_TEXT[o.kind] || 'Door to'} ${roomName(o.id)}`));
      }
    } else if (!exits.placed.length) {
      ways.append(el('span', { className: 'ways-label' }, 'No connection from this room yet. Use the plan to jump, or connect it in the editor.'));
    }

    renderMap(entry.level);
    preload(exits);
  }

  function preload(exits) {
    const ids = exits.placed.flatMap((p) => p.targets.map((t) => t.id)).concat(exits.others.map((o) => o.id));
    for (const id of ids) {
      const pid = T.entryPhoto(state.layout, tour.roomId, id);
      if (pid) new Image().src = ctx.photoUrl(pid);
    }
  }

  function renderMap(level) {
    const floor = state.layout.floors.find((f) => f.level === level);
    const box = $('#tour-map');
    box.replaceChildren();
    if (!floor || !floor.rooms.length) return;
    const pad = 0.6;
    const minX = Math.min(...floor.rooms.map((r) => r.x)) - pad, minZ = Math.min(...floor.rooms.map((r) => r.z)) - pad;
    const maxX = Math.max(...floor.rooms.map((r) => r.x + r.width)) + pad, maxZ = Math.max(...floor.rooms.map((r) => r.z + r.depth)) + pad;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `${minX} ${minZ} ${maxX - minX} ${maxZ - minZ}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Floor plan, you are in ${roomName(tour.roomId)}`);
    for (const r of floor.rooms) {
      const rect = document.createElementNS(SVG_NS, 'rect');
      Object.entries({ x: r.x, y: r.z, width: r.width, height: r.depth }).forEach(([k, v]) => rect.setAttribute(k, v));
      rect.setAttribute('fill', ROOM_COLORS[r.room_type] || ROOM_COLORS.other);
      rect.setAttribute('class', r.id === tour.roomId ? 'here' : r.unplaced ? 'unplaced' : '');
      const title = document.createElementNS(SVG_NS, 'title');
      title.textContent = r.id === tour.roomId ? `${r.name} (you are here)` : `Go to ${r.name}`;
      rect.append(title);
      if (r.id !== tour.roomId) rect.addEventListener('click', () => walkTo(r.id));
      svg.append(rect);
    }
    for (const d of floor.doors || []) {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', d.x); c.setAttribute('cy', d.z); c.setAttribute('r', 0.22);
      c.setAttribute('class', 'door');
      svg.append(c);
    }
    const here = floor.rooms.find((r) => r.id === tour.roomId);
    if (here) {
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', here.x + here.width / 2); dot.setAttribute('cy', here.z + here.depth / 2);
      dot.setAttribute('r', Math.max(0.35, Math.min(here.width, here.depth) * 0.12));
      dot.setAttribute('class', 'you');
      svg.append(dot);
    }
    box.append(svg, el('span', { className: 'map-label' }, state.layout.floors.length > 1 ? (level === 0 ? 'Ground floor' : `Floor ${level}`) : 'Floor plan'));
  }

  // ---------------------------------------------------------------- open / close

  tour.open = function open({ roomId = null, pid = null } = {}) {
    const start = roomId || (pid && T.roomOfPhoto(state.layout, pid)) || T.startRoom(state.layout);
    if (!start) return;
    tour.isOpen = true;
    tour.history = [];
    tour.roomId = null;
    $('#tour').hidden = false;
    document.body.classList.add('touring');
    go(start, pid, { push: false, how: 'walk' });
    $('#tour-close').focus();
  };

  tour.close = function close() {
    if (!tour.isOpen) return;
    tour.isOpen = false;
    $('#tour').hidden = true;
    document.body.classList.remove('touring');
    ctx.onClose?.(tour.roomId);
  };

  tour.walkTo = walkTo;
  tour.look = look;
  tour.back = back;

  tour.setup = function setup() {
    $('#tour-close').addEventListener('click', tour.close);
    $('#tour-plan').addEventListener('click', tour.close);
    $('#tour-back').addEventListener('click', back);
    $('#tour-prev').addEventListener('click', () => look(-1));
    $('#tour-next').addEventListener('click', () => look(1));
    $('#tour-img').addEventListener('click', () => {
      const photos = rooms()[tour.roomId]?.room.photo_ids || [];
      ctx.openLightbox?.(photos, Math.max(0, photos.indexOf(tour.pid)));
    });
    const stage = $('#tour-stage');
    stage.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') swipe = { x: e.clientX, y: e.clientY }; });
    stage.addEventListener('pointerup', (e) => {
      if (!swipe) return;
      const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
      swipe = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) look(dx < 0 ? 1 : -1);
    });
    document.addEventListener('keydown', (e) => {
      if (!tour.isOpen || state.lightbox || e.target.closest?.('input, select, textarea')) return;
      const actions = {
        Escape: () => tour.close(), ArrowLeft: () => look(-1), ArrowRight: () => look(1), Backspace: back, b: back, B: back,
      };
      const act = actions[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // handled here: the plan's own Esc must not also deselect
      act();
    });
  };

  return tour;
}
