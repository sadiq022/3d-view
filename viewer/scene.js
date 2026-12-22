// Three.js scene for layout.json: floors, walls with door gaps, labels, connections, picking,
// and (in edit mode, top view) dragging and resizing rooms.
// Plan coordinates map straight to world x/z (metres): +x east, +z south, y up.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { WALL_T, FRAME_W, frameSlots, wallPieces } from 'flattour/walklogic.js';
import { WalkController } from 'flattour/walk.js';

export const ROOM_COLORS = {
  living_room: '#f4c67a', bedroom: '#8fb8e8', kitchen: '#f29e8e', bathroom: '#7fd1c7',
  toilet: '#a8ddd5', balcony: '#a8d88a', hallway: '#d9d4cc', dining_room: '#f7d9a8',
  study: '#c3a6e0', storage: '#bfb8ae', entrance: '#cfc7bb', exterior: '#b5c99a', other: '#d0d0d0',
};
export const LOW_CONFIDENCE = 0.5;

const DOOR_H = 2.1;          // door opening height
const FRAME_Y = 1.5;         // photo frame centre height in walk view
const MAX_FRAMES = 6;        // photos hung per room
const CUTAWAY = 0.45;        // wall height factor for "low walls"
const SIDE_GAP = 3.0;        // spacing between floors shown side by side
const TOOLBAR_PAD_PX = 70;   // keep the plan clear of the toolbar when framing the top view
const HANDLE = 0.45;         // resize handle size (m)
const DRAG_START_PX = 4;     // movement before a press becomes a drag
const COLORS = {
  wall: '#a7a19a', select: '#e8730c', line: '#3b3733', low: '#e8730c', missing: '#c62f2f',
  stairs: '#7a5cc2', bg: '#f4f1ec', handle: '#e8730c',
};

export const prettyType = (t) => (t || 'other').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export class TourScene {
  /**
   * callbacks: onRoomClick(id|null); and for editing: snapMove(id, x, z) -> {x, z},
   * snapSize(w, d) -> {width, depth}, onRoomMove(id, x, z), onRoomResize(id, w, d).
   */
  constructor(container, callbacks = {}) {
    this.container = container;
    this.cb = callbacks;
    this.view = 'top';
    this.floorSel = 'all';
    this.showConnections = true;
    this.cutaway = true;
    this.editable = false;
    this.selectedId = null;
    this.rooms = new Map();      // id -> { room, level, group, walls, floorMesh, outline, handle, label, pickables }
    this.floorGroups = new Map(); // level -> THREE.Group

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);
    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = 'label-layer';
    container.appendChild(this.labelRenderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COLORS.bg);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d0c4, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(6, 14, 9);
    this.scene.add(sun);
    this.world = new THREE.Group();
    this.scene.add(this.world);

    this.persp = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
    this.walkCam = new THREE.PerspectiveCamera(70, 1, 0.05, 200);
    this.walkCam.rotation.order = 'YXZ';
    this.walkLevel = 0;
    this.textureLoader = new THREE.TextureLoader();
    this.ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 500);
    this.ortho.up.set(0, 0, -1); // north (-z) at the top of the screen
    this.orthoHalfH = 10;

    const dom = this.renderer.domElement;
    // Edit drags are handled first (capture), so OrbitControls never starts a pan under them.
    dom.addEventListener('pointerdown', (e) => this._editDown(e), { capture: true });
    dom.addEventListener('pointermove', (e) => this._editMove(e));
    dom.addEventListener('pointerup', (e) => this._editUp(e), { capture: true });
    dom.addEventListener('pointercancel', () => this._cancelDrag());

    this.orbitControls = new OrbitControls(this.persp, dom);
    this.orbitControls.maxPolarAngle = Math.PI * 0.47;
    this.topControls = new OrbitControls(this.ortho, dom);
    this.topControls.enableRotate = false;
    this.topControls.screenSpacePanning = true;
    this.topControls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.topControls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
    for (const c of [this.orbitControls, this.topControls]) c.addEventListener('change', () => this.requestRender());

    this.raycaster = new THREE.Raycaster();
    this.ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._down = null;
    this._drag = null;
    dom.addEventListener('pointerdown', (e) => { this._down = { x: e.clientX, y: e.clientY }; });
    dom.addEventListener('pointerup', (e) => {
      if (!this._down) return;
      const moved = Math.hypot(e.clientX - this._down.x, e.clientY - this._down.y);
      this._down = null;
      if (moved < 5) this._pick(e);
    });

    this.walker = new WalkController(this);

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(container);
    this._applyView();
    this.resize();
  }

  get camera() { return this.view === 'top' ? this.ortho : this.view === 'walk' ? this.walkCam : this.persp; }

  // ------------------------------------------------------------ building

  /** Build the scene. keepView: keep the camera where it is (after an edit). */
  setLayout(layout, { keepView = false } = {}) {
    const selected = this.selectedId;
    this.layout = layout;
    this._cancelDrag();
    this._clearWorld();

    for (const floor of layout.floors) {
      const group = new THREE.Group();
      group.userData.level = floor.level;
      for (const room of floor.rooms) this._addRoom(room, floor, group);
      group.userData.connections = this._buildConnections(floor);
      group.add(group.userData.connections);
      group.userData.bounds = this._floorBounds(floor);
      // floor heading, shown only when several floors are visible at once
      const b = group.userData.bounds;
      const heading = new CSS2DObject(Object.assign(document.createElement('div'), {
        className: 'floor-heading', textContent: floor.level === 0 ? 'Ground floor' : `Floor ${floor.level}`,
      }));
      heading.center.set(0, 1);
      heading.position.set(b.minX, 0.1, b.minZ - 0.4);
      group.add(heading);
      group.userData.heading = heading;
      this.floorGroups.set(floor.level, group);
      this.world.add(group);
    }
    if (this.floorSel !== 'all' && !this.floorGroups.has(Number(this.floorSel))) this.floorSel = 'all';
    this.stairsGroup = new THREE.Group();
    this.world.add(this.stairsGroup);
    this._applyFloors();
    this._applyWallMode();
    this._applyConnections();
    this._applyWalkVisibility();
    if (this.view === 'walk') this.walker.onLayoutChanged();
    if (keepView) {
      if (selected && this.rooms.has(selected)) this.selectRoom(selected);
    } else {
      this.frame();
    }
  }

  _clearWorld() {
    this.world.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material?.map) o.material.map.dispose();
      if (o.material && !o.material.userData?.shared) o.material.dispose?.();
      if (o.isCSS2DObject) o.element.remove();
    });
    this.world.clear();
    this.rooms.clear();
    this.floorGroups.clear();
    this.selectedId = null;
  }

  _material(key, make) {
    this._mats ||= new Map();
    if (!this._mats.has(key)) {
      const m = make();
      m.userData.shared = true;
      this._mats.set(key, m);
    }
    return this._mats.get(key);
  }

  _addRoom(room, floor, floorGroup) {
    const { x, z, width: w, depth: d } = room;
    const h = room.height || 2.6;
    const cx = x + w / 2, cz = z + d / 2;
    const color = ROOM_COLORS[room.room_type] || ROOM_COLORS.other;
    const group = new THREE.Group(); // moved as a whole while dragging
    floorGroup.add(group);

    const floorMat = new THREE.MeshStandardMaterial({
      color, roughness: 0.9, transparent: room.unplaced, opacity: room.unplaced ? 0.45 : 1,
      emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0,
    });
    const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(cx, 0.005, cz);
    floorMesh.userData.roomId = room.id;
    group.add(floorMesh);
    const pickables = [floorMesh];

    // walls: each room draws its own, inside its box, with gaps where doors are. The pieces come
    // from walklogic.wallPieces, the same function walk mode uses for collision.
    const walls = new THREE.Group();
    group.add(walls);
    const wallMat = this._material('wall', () => new THREE.MeshStandardMaterial({ color: COLORS.wall, roughness: 0.8 }));
    const addBox = (s, a, b, y0, y1, isLintel) => {
      const len = b - a, mid = (a + b) / 2, hh = y1 - y0;
      const geo = s.horizontal ? new THREE.BoxGeometry(len, hh, WALL_T) : new THREE.BoxGeometry(WALL_T, hh, len);
      const mesh = new THREE.Mesh(geo, wallMat);
      if (s.horizontal) mesh.position.set(mid, y0 + hh / 2, s.fixed);
      else mesh.position.set(s.fixed, y0 + hh / 2, mid);
      mesh.userData.roomId = room.id;
      mesh.userData.isLintel = isLintel;
      walls.add(mesh);
      pickables.push(mesh);
    };
    if (!room.unplaced) {
      for (const s of wallPieces(room, floor.doors)) {
        for (const [a, b] of s.pieces) addBox(s, a, b, 0, h, false);
        if (h > DOOR_H) for (const [a, b] of s.gaps) addBox(s, a, b, DOOR_H, h, true);
      }
    }

    // ceiling (walk view only), facing down
    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(w, d),
      this._material('ceiling', () => new THREE.MeshBasicMaterial({ color: '#ebe7e0' })));
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(cx, h - 0.002, cz);
    ceiling.visible = false;
    group.add(ceiling);
    // photo frames are hung lazily (walk view only): see buildFrames()
    const frames = new THREE.Group();
    frames.visible = false;
    group.add(frames);

    // outline: dashed red for unplaced rooms, orange highlight for selection
    const ring = (y) => [
      new THREE.Vector3(x, y, z), new THREE.Vector3(x + w, y, z),
      new THREE.Vector3(x + w, y, z + d), new THREE.Vector3(x, y, z + d),
    ];
    if (room.unplaced) {
      const dashed = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring(0.02)),
        new THREE.LineDashedMaterial({ color: COLORS.missing, dashSize: 0.3, gapSize: 0.2 }));
      dashed.computeLineDistances();
      group.add(dashed);
    }
    const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring(0.03)),
      new THREE.LineBasicMaterial({ color: COLORS.select, depthTest: false }));
    outline.visible = false;
    outline.renderOrder = 10;
    group.add(outline);

    // resize handle (south-east corner), only in edit mode for the selected room
    const handle = new THREE.Mesh(new THREE.PlaneGeometry(HANDLE, HANDLE),
      this._material('handle', () => new THREE.MeshBasicMaterial({ color: COLORS.handle, depthTest: false })));
    handle.rotation.x = -Math.PI / 2;
    handle.position.set(x + w - HANDLE / 2, 0.05, z + d - HANDLE / 2);
    handle.renderOrder = 11;
    handle.visible = false;
    handle.userData.handleFor = room.id;
    group.add(handle);

    // label
    const el = document.createElement('div');
    el.className = 'room-label';
    el.dataset.roomId = room.id;
    el.appendChild(Object.assign(document.createElement('span'), { textContent: room.name }));
    const n = (room.photo_ids || []).length;
    el.appendChild(Object.assign(document.createElement('span'), {
      className: 'meta', textContent: `${prettyType(room.room_type)} · ${n} photo${n === 1 ? '' : 's'}`,
    }));
    if (room.unplaced) el.appendChild(Object.assign(document.createElement('span'), { className: 'tag unplaced', textContent: 'unplaced' }));
    else if (!n) el.appendChild(Object.assign(document.createElement('span'), { className: 'tag nophotos', textContent: 'no photos' }));
    el.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onRoomClick?.(room.id); });
    const label = new CSS2DObject(el);
    label.position.set(cx, 0.3, cz);
    group.add(label);

    this.rooms.set(room.id, { room, level: floor.level, doors: floor.doors, group, walls, floorMesh, outline, handle,
      label, pickables, ceiling, frames, framesBuilt: false });
  }

  /** Hang each room's photos on its walls (once per build), for the walk view. */
  buildFrames(level) {
    const borderMat = this._material('frame', () => new THREE.MeshStandardMaterial({ color: '#2b2622', roughness: 0.6 }));
    for (const [id, r] of this.rooms) {
      if (r.level !== level || r.framesBuilt || r.room.unplaced) continue;
      r.framesBuilt = true;
      const photos = (r.room.photo_ids || []).slice(0, MAX_FRAMES);
      const slots = frameSlots(r.room, r.doors, photos.length);
      slots.forEach((slot, i) => {
        const pid = photos[i];
        const holder = new THREE.Group();
        holder.position.set(slot.x, FRAME_Y, slot.z);
        holder.rotation.y = slot.yaw;
        const border = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), borderMat);
        border.position.z = 0.015;
        const photoMat = new THREE.MeshBasicMaterial({ color: '#cfcac2' });
        const photo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), photoMat);
        photo.position.z = 0.025;
        const fit = (aspect) => { // keep the photo's shape inside a FRAME_W-wide frame
          const pw = FRAME_W, ph = Math.min(FRAME_W / aspect, 1.0);
          const pw2 = ph * aspect < pw ? ph * aspect : pw;
          photo.scale.set(pw2, ph, 1);
          border.scale.set(pw2 + 0.08, ph + 0.08, 1);
        };
        fit(4 / 3);
        photo.userData = { photoId: pid, roomId: id };
        border.userData = { photoId: pid, roomId: id };
        holder.add(border, photo);
        r.frames.add(holder);
        const url = this.cb.photoUrl?.(pid);
        if (url) {
          this.textureLoader.load(url, (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            photoMat.map = tex;
            photoMat.color.set('#ffffff');
            photoMat.needsUpdate = true;
            if (tex.image?.width) fit(tex.image.width / tex.image.height);
            this.requestRender();
          });
        }
      });
    }
  }

  /** Frame meshes on a level (for clicking them in walk view). */
  frameMeshes(level) {
    const out = [];
    for (const r of this.rooms.values()) if (r.level === level) r.frames.traverse((o) => { if (o.isMesh) out.push(o); });
    return out;
  }

  /** Floor and wall meshes on a level (walk view clicks). */
  levelPickables(level) {
    const out = [];
    for (const r of this.rooms.values()) if (r.level === level) out.push(...r.pickables);
    return out;
  }

  _center(id) {
    const r = this.rooms.get(id)?.room;
    return r ? new THREE.Vector3(r.x + r.width / 2, 0, r.z + r.depth / 2) : null;
  }

  _line(points, { dashed = false, color = COLORS.line } = {}) {
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = dashed
      ? new THREE.LineDashedMaterial({ color, dashSize: 0.28, gapSize: 0.2, depthTest: false })
      : new THREE.LineBasicMaterial({ color, depthTest: false });
    const line = new THREE.Line(geo, mat);
    if (dashed) line.computeLineDistances();
    line.renderOrder = 5;
    return line;
  }

  _buildConnections(floor) {
    const group = new THREE.Group();
    const ids = new Set(floor.rooms.map((r) => r.id));
    const doorFor = new Map(floor.doors.map((d) => [[d.a, d.b].sort().join('|'), d]));
    const y = 0.06;
    for (const c of this.layout.connections || []) {
      if (!ids.has(c.a) || !ids.has(c.b) || c.kind === 'stairs') continue;
      const a = this._center(c.a).setY(y), b = this._center(c.b).setY(y);
      const door = doorFor.get([c.a, c.b].sort().join('|'));
      const low = c.confidence < LOW_CONFIDENCE;
      if (door) {
        const mid = new THREE.Vector3(door.x, y, door.z);
        group.add(this._line([a, mid, b], { dashed: low, color: low ? COLORS.low : COLORS.line }));
      } else {
        group.add(this._line([a, b], { dashed: true, color: COLORS.missing }));
      }
    }
    return group;
  }

  _floorBounds(floor) {
    const rs = floor.rooms;
    if (!rs.length) return { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
    return {
      minX: Math.min(...rs.map((r) => r.x)), minZ: Math.min(...rs.map((r) => r.z)),
      maxX: Math.max(...rs.map((r) => r.x + r.width)), maxZ: Math.max(...rs.map((r) => r.z + r.depth)),
    };
  }

  /** Lines between rooms on different floors (stairs), using the floors' current offsets. */
  _rebuildStairs() {
    const group = this.stairsGroup;
    group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
    group.clear();
    for (const c of this.layout?.connections || []) {
      const ra = this.rooms.get(c.a), rb = this.rooms.get(c.b);
      if (!ra || !rb || ra.level === rb.level) continue;
      const ga = this.floorGroups.get(ra.level), gb = this.floorGroups.get(rb.level);
      const a = this._center(c.a).add(ga.position).setY(ga.position.y + 0.1);
      const b = this._center(c.b).add(gb.position).setY(gb.position.y + 0.1);
      group.add(this._line([a, b], { dashed: true, color: COLORS.stairs }));
    }
  }

  // ------------------------------------------------------------ state

  setView(view) {
    const wasWalk = this.view === 'walk';
    this.view = view;
    if (wasWalk && view !== 'walk') this.walker.disable();
    this._applyView();
    if (view === 'walk') this.walker.enable(); // sets the walk level, builds frames
    this._applyFloors();
    this._applyWallMode();
    this._applyConnections();
    this._applyWalkVisibility();
    this._applyHandles();
    if (view !== 'walk') this.frame();
    this.requestRender();
  }
  setFloor(sel, { frame = true } = {}) { this.floorSel = sel; this._applyFloors(); if (frame) this.frame(); }
  setShowConnections(on) { this.showConnections = on; this._applyConnections(); }
  setCutaway(on) { this.cutaway = on; this._applyWallMode(); }
  setEditable(on) { this.editable = on; this._applyHandles(); this.renderer.domElement.style.cursor = ''; }

  _applyView() {
    this.topControls.enabled = this.view === 'top';
    this.orbitControls.enabled = this.view === 'orbit';
    this.requestRender();
  }

  /** Walk view: ceilings and photo frames on, plan-only things (labels, headings) off. */
  _applyWalkVisibility() {
    const walk = this.view === 'walk';
    for (const r of this.rooms.values()) {
      r.label.visible = !walk;
      r.ceiling.visible = walk;
      r.frames.visible = walk;
    }
    for (const g of this.floorGroups.values()) if (walk) g.userData.heading.visible = false;
    this.requestRender();
  }

  _applyFloors() {
    if (this.view === 'walk') { // only the floor being walked, in place
      for (const [level, g] of this.floorGroups) {
        g.visible = level === this.walkLevel;
        g.position.set(0, 0, 0);
        g.userData.heading.visible = false;
      }
      if (this.stairsGroup) this.stairsGroup.visible = false;
      this.requestRender();
      return;
    }
    const all = this.floorSel === 'all';
    const several = all && this.floorGroups.size > 1;
    // All floors: side by side, west to east, lowest first (stacking them hid one behind the
    // other from every useful camera angle). Each floor gets a heading.
    let offsetX = 0, firstMinX = null;
    const levels = [...this.floorGroups.keys()].sort((p, q) => p - q);
    for (const level of levels) {
      const g = this.floorGroups.get(level);
      const b = g.userData.bounds;
      g.visible = all || String(level) === String(this.floorSel);
      g.position.set(0, 0, 0);
      if (several) {
        if (firstMinX === null) firstMinX = b.minX;
        g.position.x = firstMinX + offsetX - b.minX;
        offsetX += (b.maxX - b.minX) + SIDE_GAP;
      }
      g.userData.heading.visible = several;
    }
    if (this.stairsGroup) {
      this._rebuildStairs();
      this.stairsGroup.visible = several && this.showConnections;
    }
    this.requestRender();
  }

  _applyConnections() {
    const show = this.showConnections && this.view !== 'walk';
    for (const g of this.floorGroups.values()) g.userData.connections.visible = show;
    if (this.stairsGroup) this.stairsGroup.visible = this.view !== 'walk' && this.floorSel === 'all' && this.floorGroups.size > 1 && show;
    this.requestRender();
  }

  _applyWallMode() {
    const low = this.cutaway && this.view !== 'walk'; // walls are always full height when walking
    // grey walls read well from above; at eye height a warm off-white looks like a home
    this._mats?.get('wall')?.color.set(this.view === 'walk' ? '#e4ded4' : COLORS.wall);
    for (const { walls } of this.rooms.values()) {
      walls.scale.y = low ? CUTAWAY : 1;
      for (const m of walls.children) if (m.userData.isLintel) m.visible = !low;
    }
    this.requestRender();
  }

  _applyHandles() {
    for (const [id, r] of this.rooms) r.handle.visible = this.editable && this.view === 'top' && id === this.selectedId;
    this.requestRender();
  }

  selectRoom(id) {
    const prev = this.rooms.get(this.selectedId);
    if (prev) {
      prev.outline.visible = false;
      prev.floorMesh.material.emissiveIntensity = 0;
      prev.label.element.classList.remove('selected');
    }
    this.selectedId = id;
    const cur = this.rooms.get(id);
    if (cur) {
      cur.outline.visible = true;
      cur.floorMesh.material.emissiveIntensity = 0.22;
      cur.label.element.classList.add('selected');
    }
    this._applyHandles();
  }

  // ------------------------------------------------------------ camera

  _visibleBounds() {
    const box = new THREE.Box3();
    for (const { room, level } of this.rooms.values()) {
      const g = this.floorGroups.get(level);
      if (!g?.visible) continue;
      const { x: ox, y, z: oz } = g.position;
      box.expandByPoint(new THREE.Vector3(room.x + ox, y, room.z + oz));
      box.expandByPoint(new THREE.Vector3(room.x + room.width + ox, y + (room.height || 2.6), room.z + room.depth + oz));
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 2.6, 5));
    return box;
  }

  frame() {
    const box = this._visibleBounds();
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const aspect = this._aspect || 1;
    // top view: fit width and depth with a margin, leaving room for the toolbar at the top
    const heightPx = Math.max(this.container.clientHeight, 1);
    const usable = Math.max(heightPx - TOOLBAR_PAD_PX, heightPx * 0.5) / heightPx;
    this.orthoHalfH = (Math.max(size.z / 2, size.x / 2 / aspect) * 1.12 + 0.6) / usable;
    const shiftZ = -(1 - usable) * this.orthoHalfH; // move the camera north so the plan sits lower
    this.ortho.position.set(c.x, box.max.y + 40, c.z + shiftZ);
    this.ortho.zoom = 1;
    this.topControls.target.set(c.x, 0, c.z + shiftZ);
    this._updateOrtho();
    this.ortho.lookAt(c.x, 0, c.z + shiftZ);
    // orbit view: fit width with the horizontal field of view and (foreshortened) depth with the vertical one
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    const tanH = tanV * aspect;
    const dist = Math.max(Math.max(size.x, 4) / (2 * tanH), Math.max(size.z * 0.8, 4) / (2 * tanV)) * 1.75;
    const dir = new THREE.Vector3(0.35, 0.85, 0.75).normalize();
    this.persp.position.copy(c).addScaledVector(dir, dist);
    this.orbitControls.target.copy(c);
    this.orbitControls.update();
    this.topControls.update();
    this.requestRender();
  }

  _updateOrtho() {
    const aspect = this._aspect || 1;
    this.ortho.top = this.orthoHalfH;
    this.ortho.bottom = -this.orthoHalfH;
    this.ortho.left = -this.orthoHalfH * aspect;
    this.ortho.right = this.orthoHalfH * aspect;
    this.ortho.updateProjectionMatrix();
  }

  resize() {
    const w = Math.max(this.container.clientWidth, 1), h = Math.max(this.container.clientHeight, 1);
    this._aspect = w / h;
    this.renderer.setSize(w, h);
    this.labelRenderer.setSize(w, h);
    this.persp.aspect = this._aspect;
    this.persp.updateProjectionMatrix();
    this.walkCam.aspect = this._aspect;
    this.walkCam.updateProjectionMatrix();
    this._updateOrtho();
    this.requestRender();
  }

  // ------------------------------------------------------------ picking

  _ray(e) {
    // meshes rebuilt after an edit have no world matrix until the next frame: compute it now
    this.scene.updateMatrixWorld();
    this.camera.updateMatrixWorld();
    return this.rayAt(e.clientX, e.clientY);
  }

  rayAt(clientX, clientY) {
    const e = { clientX, clientY };
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster;
  }

  _visiblePickables() {
    const out = [];
    for (const { level, pickables } of this.rooms.values()) {
      if (this.floorGroups.get(level)?.visible) out.push(...pickables.filter((m) => m.visible));
    }
    return out;
  }

  _pick(e) {
    if (this.view === 'walk') { this.walker.handleClick(e); return; }
    const hit = this._ray(e).intersectObjects(this._visiblePickables(), false)[0];
    this.cb.onRoomClick?.(hit ? hit.object.userData.roomId : null);
  }

  /** What an edit-mode press would grab: the selected room's resize handle, or a room. */
  _editTarget(e) {
    const ray = this._ray(e);
    const sel = this.rooms.get(this.selectedId);
    if (sel?.handle.visible && ray.intersectObject(sel.handle, false).length) return { type: 'resize', id: this.selectedId };
    const hit = ray.intersectObjects(this._visiblePickables(), false)[0];
    return hit ? { type: 'move', id: hit.object.userData.roomId } : null;
  }

  /** Point on the floor plane under the pointer, in the room's own floor coordinates. */
  _groundPoint(e, level) {
    const p = new THREE.Vector3();
    if (!this._ray(e).ray.intersectPlane(this.ground, p)) return null;
    const g = this.floorGroups.get(level);
    return p.sub(g.position);
  }

  // ------------------------------------------------------------ editing (top view)

  _editDown(e) {
    if (!this.editable || this.view !== 'top' || e.button !== 0) return;
    const target = this._editTarget(e);
    if (!target) return; // empty space: let the controls pan
    e.stopImmediatePropagation(); // no pan, no click-pick: this press belongs to the editor
    const r = this.rooms.get(target.id);
    const start = this._groundPoint(e, r.level);
    if (!start) return;
    try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* not capturable: drag still works inside the canvas */ }
    this._drag = { ...target, start, sx: e.clientX, sy: e.clientY, moved: false, pointerId: e.pointerId,
      room: { ...r.room }, result: null };
  }

  _editMove(e) {
    const drag = this._drag;
    if (!drag) {
      if (this.editable && this.view === 'top' && e.buttons === 0) {
        const t = this._editTarget(e);
        this.renderer.domElement.style.cursor = !t ? '' : t.type === 'resize' ? 'nwse-resize' : 'move';
      }
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < DRAG_START_PX) return;
    drag.moved = true;
    const r = this.rooms.get(drag.id);
    const p = this._groundPoint(e, r.level);
    if (!p) return;
    const dx = p.x - drag.start.x, dz = p.z - drag.start.z;
    const orig = drag.room;
    if (drag.type === 'move') {
      const snapped = this.cb.snapMove ? this.cb.snapMove(drag.id, orig.x + dx, orig.z + dz) : { x: orig.x + dx, z: orig.z + dz };
      r.group.position.set(snapped.x - orig.x, 0, snapped.z - orig.z);
      drag.result = snapped;
    } else {
      const s = this.cb.snapSize ? this.cb.snapSize(orig.width + dx, orig.depth + dz) : { width: orig.width + dx, depth: orig.depth + dz };
      this._showResizePreview(r, orig, s);
      drag.result = s;
    }
    this.requestRender();
  }

  _editUp(e) {
    const drag = this._drag;
    if (!drag) return;
    e.stopImmediatePropagation();
    this._drag = null;
    try { this.renderer.domElement.releasePointerCapture(drag.pointerId); } catch { /* already released */ }
    this._clearResizePreview();
    if (!drag.moved || !drag.result) {
      this.cb.onRoomClick?.(drag.id); // a press without movement is a click
      return;
    }
    if (drag.type === 'move') this.cb.onRoomMove?.(drag.id, drag.result.x, drag.result.z);
    else this.cb.onRoomResize?.(drag.id, drag.result.width, drag.result.depth);
  }

  _cancelDrag() {
    if (!this._drag) return;
    const r = this.rooms.get(this._drag.id);
    if (r) r.group.position.set(0, 0, 0);
    this._clearResizePreview();
    this._drag = null;
    this.requestRender();
  }

  _showResizePreview(r, orig, s) {
    this._clearResizePreview();
    const y = 0.07;
    const pts = [
      new THREE.Vector3(orig.x, y, orig.z), new THREE.Vector3(orig.x + s.width, y, orig.z),
      new THREE.Vector3(orig.x + s.width, y, orig.z + s.depth), new THREE.Vector3(orig.x, y, orig.z + s.depth),
    ];
    const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineDashedMaterial({ color: COLORS.select, dashSize: 0.25, gapSize: 0.15, depthTest: false }));
    line.computeLineDistances();
    line.renderOrder = 12;
    this.floorGroups.get(r.level).add(line);
    this._preview = line;
  }

  _clearResizePreview() {
    if (!this._preview) return;
    this._preview.removeFromParent();
    this._preview.geometry.dispose();
    this._preview.material.dispose();
    this._preview = null;
  }

  requestRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.renderNow();
    });
  }

  /** Draw immediately (normally rendering waits for the next animation frame). */
  renderNow() {
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
  }
}
