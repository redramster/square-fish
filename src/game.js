import * as THREE from 'three';
import { circleContact, circleHits, worldShape } from './level.js';
import { createBit, createFish, createFishBone } from './models.js';

// All positions are in pixels of the original 1136 x 640 game screen, y up.
const SCREEN_H = 640;
// Buildbox stores velocities in physics units and the project file does not give
// their size in pixels. This value is tuned by feel; "?speed=1.2" in the page
// address multiplies it for trying other values.
const UNIT = 12 * (Number(new URLSearchParams(location.search).get('speed')) || 1);
// Degrees per second for one unit of angular velocity. The project file holds
// values such as 22.5, 160 and 240, which read as plain degrees per second.
// "?spin=20" in the page address tries another value.
const SPIN = Number(new URLSearchParams(location.search).get('spin')) || 1;
// A loose physics object bounces a little and grips what it lands on (estimates).
const BOUNCE = 0.2;
const GRIP = 1;
// How fast a push fades, per second. "?drag=2" in the page address tries a longer glide.
const PUSH_DRAG = Number(new URLSearchParams(location.search).get('drag')) || 3;
// Speed of a held press as a share of the first push. "?hold=0.7" tries another value.
const HOLD_SPEED = Number(new URLSearchParams(location.search).get('hold')) || 0.5;
// Slowest and fastest forward speed the player can ask for, as shares of normal.
const PACE_MIN = 0.5;
const PACE_MAX = 1.6;
// Screen pixels of sideways drag: ignored at first, then full effect after DRAG_FULL more.
const DRAG_DEAD = 30;
const DRAG_FULL = 90;
const FISH_SCREEN_X = 0.28; // share of the view width left of the fish
const FISH_SIZE = 68; // edge of the 3D body cube, to match the original sprite
const START_WIDTH = 1136; // the first section is laid as one screen
const WAKE_MARGIN = 250; // objects start to move this far right of the view

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export class Game {
  constructor(container, ui, levels, firstLevel = 0) {
    this.ui = ui;
    this.levels = levels;
    this.levelIndex = firstLevel;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // The original is flat 2D, so an orthographic camera keeps sprite sizes exact.
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000);
    this.camera.position.z = 2000;

    this.scene.add(new THREE.AmbientLight(0xffffff, 2.3));
    const sun = new THREE.DirectionalLight(0xffffff, 1.3);
    sun.position.set(-2, 5, 4);
    this.scene.add(sun);

    this.fish = createFish();
    this.fish.group.scale.setScalar(FISH_SIZE / 2);
    this.scene.add(this.fish.group);
    this.bone = createFishBone();
    this.bone.scale.setScalar(FISH_SIZE / 2);
    this.bone.visible = false;
    this.scene.add(this.bone);

    this.objects = [];
    this.bits = [];
    this.chains = [];
    this.parallax = [];
    this.buildBackdrop();
    this.useLevel(firstLevel);

    this.state = 'title';
    this.time = 0;
    this.best = Number(localStorage.getItem('squarefish.best') || 0);
    this.resize();
    this.resetRun();
    this.reset();
    this.bindInput();
    addEventListener('resize', () => { this.resize(); this.updateCamera(); });
    this.renderer.setAnimationLoop(() => this.frame());
  }

  resize() {
    this.renderer.setSize(innerWidth, innerHeight);
    this.viewW = SCREEN_H * (innerWidth / innerHeight);
    this.camera.left = 0;
    this.camera.right = this.viewW;
    this.camera.top = SCREEN_H;
    this.camera.bottom = 0;
    this.camera.updateProjectionMatrix();
    // The backdrop image covers the view at any aspect ratio.
    const scale = Math.max(this.viewW / 1136, 1);
    this.backdrop.scale.set(1136 * scale, SCREEN_H * scale, 1);
  }

  // ---- Input ----------------------------------------------------------------

  bindInput() {
    this.pointerY = null; // world y of the held pointer, or null
    this.dragX = 0; // how far the held pointer moved sideways from where it went down
    this.keys = new Set();
    const worldY = (e) => (1 - e.clientY / innerHeight) * SCREEN_H;
    const el = this.renderer.domElement;
    const begin = () => {
      if (this.state === 'title') this.start();
      else if ((this.state === 'over' || this.state === 'won') && this.time - this.endedAt > 0.6) this.restart();
    };
    el.addEventListener('pointerdown', (e) => {
      begin();
      this.pointerY = worldY(e);
      this.dragFrom = e.clientX;
      this.dragX = 0;
      this.push(this.pointerY > this.fishY ? 1 : -1);
    });
    el.addEventListener('pointermove', (e) => {
      if (this.pointerY === null) return;
      this.pointerY = worldY(e);
      this.dragX = e.clientX - this.dragFrom;
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      el.addEventListener(type, () => { this.pointerY = null; this.dragX = 0; });
    }
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.push(1);
      if (e.code === 'ArrowDown' || e.code === 'KeyS') this.push(-1);
      if (['Space', 'Enter', 'ArrowUp', 'ArrowDown', 'KeyW', 'KeyS'].includes(e.code)) begin();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    this.ui.replay.addEventListener('click', () => this.restart());
  }

  /** -1 to 1: the direction a held key or pointer asks the fish to swim. */
  held() {
    if (this.keys.has('ArrowUp') || this.keys.has('KeyW')) return 1;
    if (this.keys.has('ArrowDown') || this.keys.has('KeyS')) return -1;
    if (this.pointerY === null) return 0;
    // Close to the finger the fish eases off, so it settles there and does not shake.
    return THREE.MathUtils.clamp((this.pointerY - this.fishY) / 40, -1, 1);
  }

  /** -1 to 1: slow down or speed up. Keys, or a held pointer dragged left or right. */
  throttle() {
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) return 1;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) return -1;
    // A small sideways move is part of a normal tap, so the first pixels do nothing.
    const beyond = Math.max(0, Math.abs(this.dragX) - DRAG_DEAD) / DRAG_FULL;
    return Math.sign(this.dragX) * Math.min(1, beyond);
  }

  /**
   * One tap or key press pushes the fish up (1) or down (-1). The push fades, so
   * the fish slows down and holds its height when the press ends.
   */
  push(direction) {
    if (this.state !== 'playing') return;
    this.fishVy = direction * this.swimSpeed;
    this.level.play(this.level.uiSounds[direction > 0 ? 'swim up' : 'swim down'], { volume: 0.5 });
  }

  // ---- State ----------------------------------------------------------------

  reset() {
    for (const o of this.objects) this.scene.remove(o.group);
    for (const b of this.bits) this.scene.remove(b.obj);
    this.objects = [];
    this.bits = [];
    this.chains = [];
    this.fishVy = 0;
    this.mouth = 0.1;
    this.chomp = 0;
    this.strikeUntil = 0;
    this.magnetUntil = 0;
    this.lastSection = null;
    this.laidTo = 0;
    this.fish.group.visible = true;
    this.bone.visible = false;

    const first = this.level.sections.find((s) => s.init);
    const spawn = first.objects.find((o) => o.role === 'character');
    this.fishX = spawn.x;
    this.fishY = spawn.y;
    this.layDown(first, START_WIDTH);
    this.updateCamera();
    this.fish.group.position.set(this.fishX, this.fishY, 0);
  }

  /** Score, diamonds and pearls last for one run, which can cross several worlds. */
  resetRun() {
    this.score = 0;
    this.gems = 0;
    this.pearls = 0;
  }

  /** Switches to a world: its backdrop, speeds and music. */
  useLevel(index) {
    this.levelIndex = index % this.levels.length;
    const level = this.levels[this.levelIndex];
    this.level = level;
    this.fishRadius = level.assets[level.character].shape.r;
    const warp = level.settings.timeWarp || 1;
    this.forwardSpeed = level.settings.maxSpeed[0] * UNIT * warp;
    this.pace = 1; // share of forwardSpeed the fish swims at now
    this.swimSpeed = level.settings.maxSpeed[1] * UNIT * warp;
    this.velocityScale = UNIT * warp;
    // Time warp speeds the whole simulation up, so it applies twice to an acceleration.
    this.fullGravity = level.settings.gravity[1] * UNIT * warp * warp;
    // The fish sinks with a small share of the level's gravity, set by feel.
    // "?gravity=0.2" in the page address tries another share.
    this.gravity = this.fullGravity * (Number(new URLSearchParams(location.search).get('gravity')) || 0.08);
    this.sinkSpeed = this.swimSpeed * 0.18;

    const [image, ...layers] = level.backgrounds;
    this.backdrop.material.map = level.textures[image.frames[0]];
    this.backdrop.material.needsUpdate = true;
    // Faint plants that scroll slower than the level, repeated along x.
    for (const { copies } of this.parallax) for (const copy of copies) this.scene.remove(copy.group);
    this.parallax = layers.map((layer) => {
      const asset = this.addBackgroundAsset(layer);
      const copies = [0, 1, 2].map((i) => {
        const sprite = level.createSprite({ asset, z: -900 });
        this.scene.add(sprite.group);
        return { ...sprite, index: i };
      });
      return { layer, copies };
    });
    if (this.music) this.playMusic();
  }

  playMusic() {
    this.music?.pause();
    this.music = this.level.play(this.level.music, { loop: true, volume: 0.45 });
    if (!this.ambience) this.ambience = this.level.play(this.level.uiSounds['170101_Sea Bubbles_BG'], { loop: true, volume: 0.3 });
  }

  start() {
    this.state = 'playing';
    this.ui.show('playing');
    this.ui.setScore(this.score, this.gems);
    // Browsers allow sound only after a tap, so the music starts with the first run.
    // After a game over the music starts again from the top.
    if (!this.music || this.music.paused) this.playMusic();
    if (this.ambience?.paused) this.ambience.play().catch(() => {});
  }

  /** After a death the same world starts again. After a win the next world starts. */
  restart() {
    if (this.state === 'won') this.useLevel(this.levelIndex + 1);
    else this.resetRun();
    this.reset();
    this.start();
  }

  die(by) {
    if (this.state !== 'playing') return;
    this.state = 'dying';
    this.endedAt = this.time;
    this.fish.group.visible = false;
    this.bone.visible = true;
    this.bone.position.set(this.fishX, this.fishY, 0);
    this.bone.rotation.set(0, 0, 0);
    this.boneVy = 320;
    this.burst(this.fishX, this.fishY, [0xe6e3f3, 0xe6e3f3, 0xff8fa0, 0x8ec41a], 18, 480);
    this.music?.pause();
    this.ambience?.pause();
    this.level.play(by?.asset.sounds.hit);
    this.level.play(this.level.assets[this.level.character].sounds.defeated);
  }

  finish(won) {
    this.state = won ? 'won' : 'over';
    this.endedAt = this.time;
    this.best = Math.max(this.best, this.score);
    localStorage.setItem('squarefish.best', String(this.best));
    const total = Number(localStorage.getItem('squarefish.diamonds') || 0) + this.gems;
    localStorage.setItem('squarefish.diamonds', String(total));
    this.ui.showOver({ won, score: this.score, gems: this.gems, pearls: this.pearls, best: this.best });
  }

  // ---- Level --------------------------------------------------------------------

  buildBackdrop() {
    this.backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ depthWrite: false }),
    );
    this.backdrop.renderOrder = -1000;
    this.scene.add(this.backdrop);

    // The original fills the water with small square particles.
    this.bubbles = [];
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false });
    for (let i = 0; i < 40; i++) {
      const bubble = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      bubble.scale.setScalar(rand(3, 9));
      bubble.renderOrder = 400;
      this.scene.add(bubble);
      this.bubbles.push({ obj: bubble, x: Math.random(), y: rand(0, SCREEN_H), rise: rand(15, 60), depth: rand(0.3, 0.9) });
    }
  }

  /** Registers a background layer as an asset so it draws like any other sprite. */
  addBackgroundAsset(layer) {
    const id = `background-${layer.frames[0]}`;
    this.level.assets[id] = {
      name: id,
      layers: [{ x: 0, y: 0, sx: 1, sy: 1, rot: 0, z: 0, opacity: layer.opacity, duration: layer.duration, frames: layer.frames }],
      sounds: {},
    };
    return id;
  }

  /** Adds the objects of one section at the end of the level built so far. */
  layDown(section, width = section.width) {
    const x0 = this.laidTo;
    const byId = new Map();
    const jointed = new Set((section.joints ?? []).flat());
    for (const data of section.objects) {
      if (data.role === 'character') continue;
      const asset = this.level.assets[data.asset];
      const sprite = data.asset ? this.level.createSprite(data) : null;
      const collides = data.role === 'powerup' || data.role === 'exit' || (data.role === 'enemy' && data.solid);
      // A solid platform with no sprite still holds up loose physics objects.
      const blocks = data.role === 'platform' && data.solid;
      // So does a moving object with a joint: it may carry other objects.
      const carries = jointed.has(data.id) && (data.v || data.spin);
      if (!sprite && !collides && !blocks && !carries) continue;
      const o = {
        data, asset, sprite, role: data.role,
        x: x0 + data.x, y: data.y, rot: data.rot,
        vx: (data.v?.[0] ?? 0) * this.velocityScale, vy: (data.v?.[1] ?? 0) * this.velocityScale,
        spin: (data.spin ?? 0) * SPIN,
        group: sprite?.group ?? new THREE.Group(),
        awake: false,
      };
      o.group.scale.set(data.sx, data.sy, 1);
      if (data.opacity !== undefined && sprite) sprite.setOpacity(data.opacity);
      byId.set(data.id, o);
      // Sprites behind the fish sit behind it in depth too, so the 3D model covers them.
      o.group.position.z = data.z < 500 ? -300 : 300;
      this.place(o);
      this.scene.add(o.group);
      this.objects.push(o);
    }
    this.addCarriers(section, byId);
    this.addChains(section, byId, x0);
    // Only a solid one falls: an object that touches nothing would drop out of the level at once.
    for (const o of byId.values()) if (o.data.physics && o.data.solid && !o.node) o.body = { vx: 0, vy: 0, spin: 0, r: bodyRadius(o) };
    this.laidTo = x0 + width;
    this.lastSection = section;
  }

  /**
   * A joint to an object that moves by itself is rigid: the other object rides
   * on it and turns around it. This holds for objects that are not physics
   * objects, such as the balls at the ends of a turning electric beam.
   */
  addCarriers(section, byId) {
    const drives = (o) => o.vx || o.vy || o.spin || o.carrier;
    let found = true;
    while (found) {
      found = false;
      for (const ids of section.joints ?? []) {
        const [a, b] = ids.map((id) => byId.get(id));
        if (!a || !b || a.data.physics || b.data.physics) continue;
        // The first object of a joint carries the second when both could.
        const [carrier, rider] = drives(a) ? [a, b] : [b, a];
        if (!drives(carrier) || rider.carrier || rider.vx || rider.vy) continue;
        let root = carrier;
        while (root.carrier) root = root.carrier;
        if (root === rider) continue;
        rider.carrier = carrier;
        rider.seat = { x: rider.x - carrier.x, y: rider.y - carrier.y, rot: rider.rot - carrier.rot };
        found = true;
      }
    }
  }

  /** Puts a carried object where its carrier now holds it. */
  ride(o) {
    const c = o.carrier;
    if (c.carrier) this.ride(c);
    const turn = THREE.MathUtils.degToRad(c.data.rot - c.rot);
    o.x = c.x + o.seat.x * Math.cos(turn) - o.seat.y * Math.sin(turn);
    o.y = c.y + o.seat.x * Math.sin(turn) + o.seat.y * Math.cos(turn);
    o.rot = c.rot + o.seat.rot;
    this.place(o);
  }

  /** Velocity of the surface of an object at one point, from its own or its carrier's movement. */
  surfaceVelocity(o, x, y) {
    let root = o;
    while (root.carrier) root = root.carrier;
    if (!root.awake) return [0, 0];
    const turn = THREE.MathUtils.degToRad(-root.spin);
    return [root.vx - turn * (y - root.y), root.vy + turn * (x - root.x)];
  }

  /**
   * A solid physics object with no joint is loose: it falls, rests on solid objects
   * and is pushed by the ones that move. It is simulated as a ball of about its size.
   */
  updateBodies(dt) {
    const steps = 4;
    const h = dt / steps;
    for (const o of this.objects) {
      const body = o.body;
      if (!body || !o.awake || o.dead) continue;
      const solids = this.objects.filter((c) => c !== o && c.shape && c.data.solid && !c.body && (!c.node || c.node.fixed) && (c.role === 'enemy' || c.role === 'platform'));
      for (let step = 0; step < steps; step++) {
        body.vy += this.fullGravity * h;
        o.x += body.vx * h;
        o.y += body.vy * h;
        o.rot += body.spin * h;
        for (const c of solids) {
          const hit = circleContact(o.x, o.y, body.r, c.shape);
          if (!hit) continue;
          o.x += hit.nx * hit.depth;
          o.y += hit.ny * hit.depth;
          const [sx, sy] = this.surfaceVelocity(c, hit.x, hit.y);
          const rx = body.vx - sx;
          const ry = body.vy - sy;
          const toward = rx * hit.nx + ry * hit.ny;
          if (toward >= 0) continue;
          const push = -(1 + BOUNCE) * toward;
          // Friction takes away sideways speed, up to a share of the push.
          const along = -rx * hit.ny + ry * hit.nx;
          const drag = Math.sign(along) * Math.min(Math.abs(along), GRIP * push);
          body.vx += hit.nx * push + hit.ny * drag;
          body.vy += hit.ny * push - hit.nx * drag;
          let root = c;
          while (root.carrier) root = root.carrier;
          body.spin += ((root.awake ? root.spin : 0) - body.spin) * 0.2;
        }
      }
      // A speed limit, so one hard hit cannot throw the object through a wall in one step.
      const speed = Math.hypot(body.vx, body.vy);
      if (speed > 6000) { body.vx *= 6000 / speed; body.vy *= 6000 / speed; }
      if (o.y < -2000) o.dead = true;
      this.place(o);
    }
  }

  /**
   * Physics objects joined to each other swing as a chain: fishing lines with a
   * hook at the end. Each joint keeps the distance its two objects start with.
   * An object that is not a physics object is a fixed anchor.
   */
  addChains(section, byId, x0) {
    const point = (id) => {
      const data = section.objects.find((d) => d.id === id);
      const o = byId.get(id);
      if (o && !o.node) o.node = { x: o.x, y: o.y, px: o.x, py: o.y, fixed: !data.physics, o };
      // A hidden anchor has no object in the scene, only a fixed position.
      return o ? o.node : { x: x0 + data.x, y: data.y, fixed: true };
    };
    const links = [];
    for (const [idA, idB] of section.joints ?? []) {
      const a = point(idA);
      const b = point(idB);
      if (a.fixed && b.fixed) continue;
      links.push({ a, b, length: Math.hypot(b.x - a.x, b.y - a.y) });
    }
    if (links.length) this.chains.push({ links, x: x0, awake: false });
  }

  updateChains(dt) {
    const viewRight = this.camX + this.viewW;
    this.chains = this.chains.filter((chain) => chain.x > this.camX - 3000);
    for (const chain of this.chains) {
      if (!chain.awake && chain.links[0].a.x < viewRight + WAKE_MARGIN) chain.awake = true;
      if (!chain.awake) continue;
      const nodes = new Set(chain.links.flatMap((l) => [l.a, l.b]).filter((n) => !n.fixed));
      // Verlet step: the last move repeats, with a little drag, plus gravity.
      for (const n of nodes) {
        const vx = (n.x - n.px) * 0.995;
        const vy = (n.y - n.py) * 0.995;
        n.px = n.x;
        n.py = n.y;
        n.x += vx;
        n.y += vy + this.fullGravity * dt * dt;
      }
      for (let pass = 0; pass < 12; pass++) {
        for (const { a, b, length } of chain.links) {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const gap = Math.hypot(dx, dy) || 1;
          const push = (gap - length) / gap;
          const shareA = a.fixed ? 0 : b.fixed ? 1 : 0.5;
          if (!a.fixed) { a.x += dx * push * shareA; a.y += dy * push * shareA; }
          if (!b.fixed) { b.x -= dx * push * (1 - shareA); b.y -= dy * push * (1 - shareA); }
        }
      }
      for (const { a, b } of chain.links) {
        if (!b.o || b.fixed) continue;
        b.o.x = b.x;
        b.o.y = b.y;
        // The object hangs from its joint, so its "down" follows the line above it.
        b.o.rot = b.o.data.rot - THREE.MathUtils.radToDeg(Math.atan2(b.x - a.x, a.y - b.y));
        this.place(b.o);
      }
    }
  }

  place(o) {
    o.group.position.x = o.x;
    o.group.position.y = o.y;
    o.group.rotation.z = THREE.MathUtils.degToRad(-o.rot);
    // The exit is a tall trigger with no asset of its own.
    const shape = o.role === 'exit' ? { type: 'poly', points: [[-20, -60], [20, -60], [20, 60], [-20, 60]] } : o.asset?.shape;
    o.shape = worldShape(shape, o.x, o.y, o.data.sx, o.data.sy, o.rot);
  }

  /** Keeps the level built one screen ahead of the view. */
  extendLevel() {
    while (this.laidTo < this.camX + this.viewW + 1136) {
      // Section ranges start at distance 1; the first section owns distance 0.
      const distance = Math.max(1, this.laidTo - START_WIDTH);
      let options = this.level.sections.filter((s) => !s.init && s.start <= distance && distance < s.end);
      if (!options.length) return; // past the last section
      if (options.length > 1) options = options.filter((s) => s !== this.lastSection);
      this.layDown(pick(options));
    }
  }

  updateCamera() {
    this.camX = this.fishX - this.viewW * FISH_SCREEN_X;
    this.camera.position.x = this.camX;
    this.backdrop.position.set(this.camX + this.viewW / 2, SCREEN_H / 2, -1500);
  }

  // ---- Effects ------------------------------------------------------------------

  burst(x, y, colors, count, power) {
    for (let i = 0; i < count; i++) {
      const obj = createBit(pick(colors));
      obj.scale.setScalar(rand(5, 11));
      obj.position.set(x, y, 350);
      this.scene.add(obj);
      const a = rand(0, Math.PI * 2);
      const v = rand(0.3, 1) * power;
      this.bits.push({ obj, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rand(0.5, 0.9) });
    }
  }

  // ---- Frame --------------------------------------------------------------------

  frame() {
    const now = performance.now() / 1000;
    const dt = Math.min(0.05, now - (this.last ?? now));
    this.last = now;
    this.time += dt;

    if (this.state === 'playing') this.updatePlaying(dt);
    else if (this.state === 'dying') this.updateDying(dt);
    else if (this.state === 'title') this.updateTitle();

    this.updateWorld(dt);
    this.renderer.render(this.scene, this.camera);
  }

  updateTitle() {
    const y = this.fishY + Math.sin(this.time * 1.6) * 14;
    this.fish.group.position.set(this.fishX, y, 0);
    this.fish.group.rotation.z = Math.cos(this.time * 1.6) * 0.08;
    this.fish.pose(0.1, this.time * 7);
  }

  updatePlaying(dt) {
    // The pace eases to the asked speed, and back to normal when the player lets go.
    const throttle = this.throttle();
    const pace = throttle > 0 ? 1 + throttle * (PACE_MAX - 1) : 1 + throttle * (1 - PACE_MIN);
    this.pace += (pace - this.pace) * Math.min(1, dt * 2.5);
    this.fishX += this.forwardSpeed * this.pace * dt;
    // Swim toward the side the player holds. With no input the fish sinks under
    // gravity, slower than it can swim. Nothing stops it at the screen edges:
    // hidden kill planes of the level wait just outside the top and the bottom.
    // Water drag stops a push after about swimSpeed / PUSH_DRAG pixels.
    // A held press keeps the fish cruising at a share of the push speed.
    const cruise = this.held() * this.swimSpeed * HOLD_SPEED;
    this.fishVy = cruise + (this.fishVy - cruise) * Math.exp(-PUSH_DRAG * dt);
    // With no press the fish sinks slowly, up to sinkSpeed.
    if (!this.held()) this.fishVy = Math.max(this.fishVy + this.gravity * dt, Math.min(this.fishVy, -this.sinkSpeed));
    this.fishY += this.fishVy * dt;
    this.updateCamera();
    this.extendLevel();

    const striking = this.time < this.strikeUntil;
    const pulling = this.time < this.magnetUntil;
    let wantOpen = 0.1;
    for (const o of this.objects) {
      if (o.dead) continue;
      const dx = o.x - this.fishX;
      const food = o.role === 'powerup' && o.sprite;
      if (food && dx > -40 && dx < 330 && Math.abs(o.y - this.fishY) < 110) wantOpen = 0.95;
      if (food && pulling && o.asset.coins && Math.hypot(dx, o.y - this.fishY) < 420) {
        o.x += (this.fishX - o.x) * Math.min(1, dt * 9);
        o.y += (this.fishY - o.y) * Math.min(1, dt * 9);
        this.place(o);
      }
      if (!circleHits(this.fishX, this.fishY, this.fishRadius, o.shape)) continue;
      if (o.role === 'enemy') {
        if (!striking || !o.sprite) return this.die(o);
        o.dead = true;
        this.level.play(o.asset.sounds.hit, { volume: 0.6 });
        this.burst(o.x, o.y, [0x2b2f3a, 0xff2d78, 0x101014], 12, 420);
      } else if (o.role === 'powerup') {
        this.collect(o);
      } else if (o.role === 'exit') {
        return this.finish(true);
      }
    }
    this.chomp = Math.max(0, this.chomp - dt);
    if (this.chomp > 0) wantOpen = 0;
    this.mouth += (wantOpen - this.mouth) * Math.min(1, dt * 16);

    this.fish.group.position.set(this.fishX, this.fishY, 0);
    this.fish.group.rotation.z = THREE.MathUtils.clamp(this.fishVy / this.swimSpeed, -1, 1) * 0.4;
    // In the last second of the strike power-up the fish flashes as a warning.
    this.fish.group.visible = !striking || this.strikeUntil - this.time > 1 || Math.floor(this.time * 14) % 2 === 0;
    this.fish.pose(this.mouth, this.time * 16);
    this.ui.setScore(this.score, this.gems);
  }

  collect(o) {
    const { asset } = o;
    o.dead = true;
    this.score += asset.points;
    this.gems += asset.coins;
    this.level.play(asset.sounds.start, { volume: 0.7 });
    if (asset.powerup === 'kPowerupInvincibility') this.strikeUntil = this.time + asset.duration;
    if (asset.powerup === 'kPowerupMagnet') this.magnetUntil = this.time + asset.duration;
    if (!o.sprite) return; // an invisible trigger, such as the point for passing a mine
    this.chomp = 0.12;
    if (asset.name === 'Pearl') {
      this.pearls += 1;
      this.burst(o.x, o.y, [0xdfe9ff, 0xffffff], 14, 380);
    } else {
      this.burst(o.x, o.y, [0xffe100, 0xfff7a8], 6, 260);
    }
    this.ui.bump();
  }

  updateDying(dt) {
    this.boneVy -= 900 * dt;
    this.bone.position.y += this.boneVy * dt;
    this.bone.rotation.z += dt * 5;
    if (this.time - this.endedAt > 1.2) this.finish(false);
  }

  updateWorld(dt) {
    const moving = this.state === 'playing' || this.state === 'dying';
    const viewRight = this.camX + this.viewW;
    for (const o of this.objects) {
      if (!o.awake && moving && o.x < viewRight + WAKE_MARGIN) o.awake = true;
      if (o.awake && moving && o.carrier) {
        // A carried object can still turn by itself on its seat.
        o.seat.rot += o.spin * dt;
      } else if (o.awake && moving && (o.vx || o.vy || o.spin)) {
        o.x += o.vx * dt;
        o.y += o.vy * dt;
        o.rot += o.spin * dt;
        this.place(o);
      }
      o.sprite?.update(this.time);
      if (o.dead || o.x < this.camX - 1000) {
        o.dead = true;
        this.scene.remove(o.group);
      }
    }
    this.objects = this.objects.filter((o) => !o.dead);
    if (moving) {
      for (const o of this.objects) if (o.carrier) this.ride(o);
      this.updateBodies(Math.min(dt, 1 / 30));
      this.updateChains(Math.min(dt, 1 / 30));
    }

    for (const { layer, copies } of this.parallax) {
      const tile = layer.tile || 2000;
      // A layer with speed 0.8 moves 20% slower than the level.
      const shift = this.camX * (1 - layer.speed);
      const first = Math.floor((this.camX - shift) / tile);
      for (const copy of copies) {
        copy.group.position.set(shift + (first + copy.index) * tile + layer.x, layer.y, -1200);
        copy.update(this.time);
      }
    }

    for (const b of this.bubbles) {
      b.y += b.rise * dt;
      if (b.y > SCREEN_H + 10) b.y = -10;
      // Each bubble wraps across the view at its own parallax depth.
      const x = (((b.x * this.viewW - this.camX * b.depth) % this.viewW) + this.viewW) % this.viewW;
      b.obj.position.set(this.camX + x, b.y, 320);
    }

    for (const b of this.bits) {
      b.life -= dt;
      b.vy -= 500 * dt;
      b.obj.position.x += b.vx * dt;
      b.obj.position.y += b.vy * dt;
      b.obj.rotation.x += dt * 8;
      b.obj.rotation.z += dt * 6;
      if (b.life <= 0) this.scene.remove(b.obj);
    }
    this.bits = this.bits.filter((b) => b.life > 0);
  }
}

/** Radius of the ball that stands in for a loose physics object: same area as its shape. */
function bodyRadius(o) {
  const shape = o.asset?.shape;
  const scale = Math.sqrt(Math.abs(o.data.sx * o.data.sy));
  if (!shape) return 20 * scale;
  if (shape.type === 'circle') return shape.r * scale;
  let area = 0;
  shape.points.forEach(([x, y], i) => {
    const [nx, ny] = shape.points[(i + 1) % shape.points.length];
    area += x * ny - nx * y;
  });
  return Math.sqrt(Math.abs(area) / 2 / Math.PI) * scale;
}
