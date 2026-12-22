// Walk view: first-person movement through the estimated layout.
// Collision, routes and start pose come from walklogic.js; this file handles input and the camera.
// The scene calls enable()/disable() when the view changes, and handleClick() for clicks.
import * as W from 'flattour/walklogic.js';

const SPEED = 1.5;        // m/s walking
const RUN = 3.2;          // m/s with Shift
const TURN = 1.9;         // rad/s with arrow keys / Q E / turn buttons
const LOOK = 0.0035;      // rad per pixel of drag
const PITCH_MAX = 1.2;
const KEYMAP = {
  w: 'forward', arrowup: 'forward', s: 'back', arrowdown: 'back',
  a: 'strafeLeft', d: 'strafeRight', arrowleft: 'turnLeft', q: 'turnLeft', arrowright: 'turnRight', e: 'turnRight',
  shift: 'run',
};

export class WalkController {
  constructor(scene) {
    this.s = scene;
    this.active = false;
    this.held = new Set();      // actions held by keys or on-screen buttons
    this.pos = null;
    this.yaw = 0;
    this.pitch = -0.08;
    this.level = 0;
    this.roomId = null;
    this.path = [];
    this.boxes = [];
    this._drag = null;
    this._raf = null;
    this._last = 0;
    this._onKeyDown = (e) => this._key(e, true);
    this._onKeyUp = (e) => this._key(e, false);
    this._onBlur = () => this.held.clear();
    this._onDown = (e) => { if (this.active) this._drag = { x: e.clientX, y: e.clientY, moved: false }; };
    this._onMove = (e) => this._look(e);
    this._onUp = () => { this._drag = null; };
  }

  get layout() { return this.s.layout; }
  get cb() { return this.s.cb; }
  floor(level = this.level) { return this.layout?.floors.find((f) => f.level === level) || null; }

  // ---------------------------------------------------------------- lifecycle

  enable() {
    if (!this.layout) return;
    if (!this._poseValid()) this.reset();
    else this.setPose({ level: this.level, x: this.pos.x, z: this.pos.z, yaw: this.yaw });
    if (this.active) return;
    this.active = true;
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    const dom = this.s.renderer.domElement;
    dom.addEventListener('pointerdown', this._onDown);
    dom.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    this._last = performance.now();
    this._raf = requestAnimationFrame((t) => this._loop(t));
  }

  disable() {
    if (!this.active) return;
    this.active = false;
    this.held.clear();
    this.path = [];
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    const dom = this.s.renderer.domElement;
    dom.removeEventListener('pointerdown', this._onDown);
    dom.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  /** Back to the start: entrance / hallway / living room, facing its main door. */
  reset() {
    const p = W.startPose(this.layout);
    if (p) this.setPose(p);
  }

  setPose({ level, x, z, yaw }) {
    this.level = level;
    this.pos = { x, z };
    if (typeof yaw === 'number') this.yaw = yaw;
    this.path = [];
    const floor = this.floor();
    this.boxes = floor ? W.wallBoxes(floor) : [];
    this.s.walkLevel = level;
    this.s.buildFrames(level);
    this.s._applyFloors();
    this._sync();
    this._checkRoom(true);
  }

  /** After an edit: keep standing where you are if that is still inside a room. */
  onLayoutChanged() {
    if (!this._poseValid()) { this.reset(); return; }
    this.setPose({ level: this.level, x: this.pos.x, z: this.pos.z, yaw: this.yaw });
  }

  _poseValid() {
    const floor = this.pos && this.floor();
    return Boolean(floor && W.roomAt(floor, this.pos.x, this.pos.z) && !W.collides(this.pos.x, this.pos.z, W.RADIUS, W.wallBoxes(floor)));
  }

  /** Jump to a room's centre (used for stairs between floors), facing its main door. */
  teleport(roomId) {
    for (const f of this.layout.floors) {
      const room = f.rooms.find((r) => r.id === roomId);
      if (!room || room.unplaced) continue;
      const c = W.roomCenter(room);
      const door = (f.doors || []).find((d) => d.a === roomId || d.b === roomId);
      this.setPose({ level: f.level, x: c.x, z: c.z, yaw: door ? W.yawTowards(c, door) : this.yaw });
      this.s.requestRender();
      return true;
    }
    return false;
  }

  /** Walk (through doors) to a point on the current floor. */
  goTo(point) {
    const floor = this.floor();
    if (!floor || !this.pos) return;
    this.path = W.route(floor, this.pos, point);
  }

  /** Hold or release an action from an on-screen button: forward, back, turnLeft, turnRight... */
  hold(action, on) {
    if (on) this.held.add(action); else this.held.delete(action);
    if (on) this.path = [];
  }

  // ---------------------------------------------------------------- input

  _key(e, down) {
    if (!this.active || this.cb.isWalkBlocked?.() || e.target.closest?.('input, select, textarea')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const action = KEYMAP[e.key.toLowerCase()];
    if (!action) return;
    if (e.key.startsWith('Arrow')) e.preventDefault(); // no page scrolling
    if (down) { this.held.add(action); if (action !== 'run') this.path = []; } else this.held.delete(action);
  }

  _look(e) {
    const d = this._drag;
    if (!d || !this.active) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    d.x = e.clientX;
    d.y = e.clientY;
    this.yaw -= dx * LOOK;
    this.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, this.pitch - dy * LOOK));
    this._sync();
    this.s.requestRender();
  }

  /** A click (not a drag) in walk view: a photo on the wall opens it; the floor walks there. */
  handleClick(e) {
    const ray = this.s._ray(e);
    const frame = ray.intersectObjects(this.s.frameMeshes(this.level), false)[0];
    const solid = ray.intersectObjects(this.s.levelPickables(this.level), false)[0];
    if (frame && (!solid || frame.distance <= solid.distance + 0.05)) {
      this.cb.onWalkPhoto?.(frame.object.userData.roomId, frame.object.userData.photoId);
      return;
    }
    if (solid && solid.object.geometry.type === 'PlaneGeometry' && solid.point.y < 0.1) {
      this.goTo({ x: solid.point.x, z: solid.point.z });
    }
  }

  // ---------------------------------------------------------------- movement

  /** Advance dt seconds. Returns true if the view changed. Public so tests can drive it. */
  step(dt) {
    if (!this.pos) return false;
    const h = this.held;
    let changed = false;
    const turn = (h.has('turnLeft') ? 1 : 0) - (h.has('turnRight') ? 1 : 0);
    if (turn) { this.yaw += turn * TURN * dt; changed = true; }
    const fwd = (h.has('forward') ? 1 : 0) - (h.has('back') ? 1 : 0);
    const side = (h.has('strafeRight') ? 1 : 0) - (h.has('strafeLeft') ? 1 : 0);
    const speed = (h.has('run') ? RUN : SPEED) * dt;
    let dx = 0, dz = 0;
    if (fwd || side) {
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);   // facing
      const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);    // to the right
      dx = fx * fwd + rx * side;
      dz = fz * fwd + rz * side;
      const len = Math.hypot(dx, dz);
      dx = (dx / len) * speed;
      dz = (dz / len) * speed;
    } else if (this.path.length) {
      const t = this.path[0];
      const tx = t.x - this.pos.x, tz = t.z - this.pos.z, dist = Math.hypot(tx, tz);
      if (dist < 0.08) { this.path.shift(); return true; } // reached: next waypoint on the next frame
      const s = Math.min(speed, dist);
      dx = (tx / dist) * s;
      dz = (tz / dist) * s;
      // turn smoothly towards where we are walking
      const want = W.yawTowards(this.pos, t);
      let diff = want - this.yaw;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.yaw += diff * Math.min(1, dt * 6);
      changed = true;
    }
    if (dx || dz) {
      const next = W.moveWithSlide(this.pos, dx, dz, W.RADIUS, this.boxes);
      const moved = Math.hypot(next.x - this.pos.x, next.z - this.pos.z);
      if (moved > 1e-5) { this.pos = next; changed = true; }
      else if (this.path.length) this.path.shift(); // blocked: try the next waypoint
    }
    if (changed) {
      this._sync();
      this._checkRoom(false);
    }
    return changed;
  }

  _loop(t) {
    if (!this.active) return;
    const dt = Math.min(0.05, (t - this._last) / 1000);
    this._last = t;
    if (this.step(dt)) this.s.renderNow();
    this._raf = requestAnimationFrame((tt) => this._loop(tt));
  }

  _sync() {
    const cam = this.s.walkCam;
    cam.position.set(this.pos.x, W.EYE, this.pos.z);
    cam.rotation.set(this.pitch, this.yaw, 0);
    this.cb.onWalkPose?.({ x: this.pos.x, z: this.pos.z, yaw: this.yaw, level: this.level });
  }

  _checkRoom(force) {
    const floor = this.floor();
    const room = floor ? W.roomAt(floor, this.pos.x, this.pos.z) : null;
    const id = room ? room.id : null;
    if (force || id !== this.roomId) {
      this.roomId = id;
      this.cb.onWalkRoom?.(id, this.level);
    }
  }
}
