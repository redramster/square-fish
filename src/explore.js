// A free-swimming 3D toy: the fish in an open sea with the elements of the 2D
// game spread around it. It has no score, no death and no levels.
import * as THREE from 'three';
import { assetUrl } from './assets.js';
import { Level } from './level.js';
import { createFish, loadModels } from './models.js';

const PX = 1 / 34; // sprite pixels to world units: the fish body cube is 2 units
const FLOOR = -24;
const SURFACE = 24;
// The sea repeats every 2 * HALF units around the fish, so it has no border.
// The fog ends before the repeat distance and hides objects that jump across.
const HALF = 110;
const FOG_FAR = 95;
const CRUISE = 8;
const SPRINT = 19;
const SLOW = 1.5;
const FISH_R = 1.2;
const GRAVITY = 24; // pulls the fish down while it is out of the water

// Sprites to take from each exported world, by asset name.
const WANTED = [
  ['world1', ['bomb', 'hook', 'Crab', 'crabWithPearl', 'bonus', 'kipod', 'Pearl', 'bubble']],
  ['world2', ['jellyFish0001']],
  ['world4', ['blowFish_Small', 'blowupFish_big', 'ninjaStar_010001']],
];

// A seeded generator keeps the sea the same on every visit.
let seed = 20170101;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const rand = (a, b) => a + random() * (b - a);
const wrap = (value, centre, half) => centre + ((((value - centre + half) % (2 * half)) + 2 * half) % (2 * half)) - half;
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

/** Loads only the frames of the wanted assets. Returns name -> { level, id }. */
async function loadSprites() {
  const loader = new THREE.TextureLoader();
  const found = {};
  await Promise.all(WANTED.map(async ([dir, names]) => {
    const data = await (await fetch(assetUrl(`${dir}/level.json`))).json();
    const level = new Level(dir, data);
    const jobs = [];
    for (const [id, asset] of Object.entries(data.assets)) {
      if (!names.includes(asset.name) || found[asset.name]) continue;
      found[asset.name] = { level, id };
      for (const layer of asset.layers) {
        for (const frame of layer.frames) {
          if (level.textures[frame]) continue;
          level.textures[frame] = true; // marks the frame as requested
          jobs.push(loader.loadAsync(assetUrl(`${dir}/sprites/${frame}.png`)).then((texture) => {
            texture.colorSpace = THREE.SRGBColorSpace;
            level.textures[frame] = texture;
          }));
        }
      }
    }
    await Promise.all(jobs);
  }));
  return found;
}

function blockTexture(colors, cells = 8) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = cells;
  const ctx = canvas.getContext('2d');
  for (let x = 0; x < cells; x++) {
    for (let y = 0; y < cells; y++) {
      ctx.fillStyle = colors[Math.floor(random() * colors.length)];
      ctx.fillRect(x, y, 1, 1);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

function shaftTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const down = ctx.createLinearGradient(0, 0, 0, 128);
  down.addColorStop(0, 'rgba(255,255,255,1)');
  down.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = down;
  ctx.fillRect(0, 0, 32, 128);
  ctx.globalCompositeOperation = 'destination-in';
  const across = ctx.createLinearGradient(0, 0, 32, 0);
  across.addColorStop(0, 'rgba(255,255,255,0)');
  across.addColorStop(0.5, 'rgba(255,255,255,1)');
  across.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = across;
  ctx.fillRect(0, 0, 32, 128);
  return new THREE.CanvasTexture(canvas);
}

async function start() {
  const [sprites] = await Promise.all([loadSprites(), loadModels()]);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  document.getElementById('view').appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const deep = new THREE.Color(0x02505c);
  const shallow = new THREE.Color(0x12939a);
  scene.background = new THREE.Color();
  scene.fog = new THREE.Fog(0x04707a, 14, FOG_FAR);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 400);
  scene.add(new THREE.AmbientLight(0xffffff, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(-2, 6, 3);
  scene.add(sun);

  // ---- The fish. "body" carries yaw, pitch and bank; +X is forward.
  const fish = createFish();
  fish.group.children[0].rotation.y = Math.PI / 2; // face +X exactly, not angled to a 2D camera
  const body = new THREE.Group();
  body.rotation.order = 'YZX';
  body.add(fish.group);
  scene.add(body);

  // ---- Everything else. Each entity has a home position and an optional move(e, time, dt).
  const entities = [];
  const quadSide = THREE.DoubleSide;

  function addSprite(name, x, y, z, { size = 1, move = null, radius = 0, kind = name } = {}) {
    const { level, id } = sprites[name];
    const sprite = level.createSprite({ asset: id, z: 0 });
    sprite.group.scale.setScalar(PX * size);
    sprite.group.traverse((o) => { if (o.isMesh) o.material.side = quadSide; });
    const holder = new THREE.Group();
    holder.add(sprite.group);
    scene.add(holder);
    const entity = { kind, holder, sprite, home: new THREE.Vector3(x, y, z), pos: new THREE.Vector3(x, y, z), move, radius, phase: rand(0, 10), level, size };
    entities.push(entity);
    return entity;
  }

  const spot = () => [rand(-HALF, HALF), rand(-HALF, HALF)];
  const bob = (amount, speed) => (e, time) => { e.pos.y = e.home.y + Math.sin(time * speed + e.phase) * amount; };

  // Mines: loose fields, and rings to thread with a line of diamonds through the middle.
  for (let i = 0; i < 9; i++) {
    const [cx, cz] = spot();
    const cy = rand(FLOOR + 8, SURFACE - 8);
    for (let j = 0; j < 6; j++) addSprite('bomb', cx + rand(-12, 12), cy + rand(-7, 7), cz + rand(-12, 12), { move: bob(0.5, 0.9), radius: 1.9 });
  }
  for (let i = 0; i < 6; i++) {
    const [cx, cz] = spot();
    const cy = rand(FLOOR + 12, SURFACE - 12);
    const turn = rand(0, Math.PI);
    const ax = Math.cos(turn);
    const az = Math.sin(turn);
    for (let j = 0; j < 8; j++) {
      const a = (j / 8) * Math.PI * 2;
      addSprite('bomb', cx + ax * Math.cos(a) * 7.5, cy + Math.sin(a) * 7.5, cz + az * Math.cos(a) * 7.5, { move: bob(0.25, 0.9), radius: 1.9 });
    }
    for (let j = -4; j <= 4; j++) addSprite('bonus', cx - az * j * 3, cy, cz + ax * j * 3, { kind: 'diamond', radius: 1 });
  }

  // Diamonds: winding trails that invite a route.
  for (let i = 0; i < 16; i++) {
    const [cx, cz] = spot();
    const cy = rand(FLOOR + 8, SURFACE - 8);
    const heading = rand(0, Math.PI * 2);
    const twist = rand(0.25, 0.5);
    const wide = rand(2, 5);
    for (let j = 0; j < 14; j++) {
      const along = j * 2.6;
      const side = Math.sin(j * twist) * wide;
      addSprite('bonus', cx + Math.cos(heading) * along - Math.sin(heading) * side, cy + Math.cos(j * twist) * wide, cz + Math.sin(heading) * along + Math.cos(heading) * side, { kind: 'diamond', radius: 1 });
    }
  }

  // Hooks hang on lines from the surface.
  const lineMaterial = new THREE.MeshBasicMaterial({ color: 0xe8f6f4, transparent: true, opacity: 0.6 });
  const lineGeometry = new THREE.BoxGeometry(0.07, 1, 0.07);
  for (let i = 0; i < 34; i++) {
    const [x, z] = spot();
    const y = rand(-6, SURFACE - 6);
    const hook = addSprite('hook', x, y, z, { radius: 1.3, move: (e, time) => { e.pos.x = e.home.x + Math.sin(time * 0.7 + e.phase) * 0.8; } });
    const line = new THREE.Mesh(lineGeometry, lineMaterial);
    const top = 2.4; // the eye of the hook above the sprite centre
    line.scale.y = SURFACE - y - top;
    line.position.y = top + line.scale.y / 2;
    hook.holder.add(line);
  }

  // Jellyfish drift in swarms and pulse upward.
  for (let i = 0; i < 8; i++) {
    const [cx, cz] = spot();
    const cy = rand(FLOOR + 10, SURFACE - 10);
    for (let j = 0; j < 9; j++) {
      addSprite('jellyFish0001', cx + rand(-9, 9), cy + rand(-8, 8), cz + rand(-9, 9), {
        radius: 1.3,
        size: rand(0.8, 1.4),
        move: (e, time) => { e.pos.y = e.home.y + Math.sin(time * 0.6 + e.phase) * 2.5 + Math.abs(Math.sin(time * 1.9 + e.phase)) * 0.6; },
      });
    }
  }

  // Blowfish circle slowly. Ninja stars cross the sea in straight lines.
  for (let i = 0; i < 16; i++) {
    const [x, z] = spot();
    const big = i < 4;
    const circle = rand(5, 12);
    const speed = rand(0.15, 0.35) * (random() < 0.5 ? -1 : 1);
    addSprite(big ? 'blowupFish_big' : 'blowFish_Small', x, rand(FLOOR + 6, SURFACE - 6), z, {
      radius: big ? 3 : 1.2,
      move: (e, time) => {
        e.pos.x = e.home.x + Math.cos(time * speed + e.phase) * circle;
        e.pos.z = e.home.z + Math.sin(time * speed + e.phase) * circle;
        e.pos.y = e.home.y + Math.sin(time * 0.5 + e.phase) * 1.5;
      },
    });
  }
  for (let i = 0; i < 12; i++) {
    const [x, z] = spot();
    const heading = rand(0, Math.PI * 2);
    const speed = rand(5, 9);
    addSprite('ninjaStar_010001', x, rand(FLOOR + 5, SURFACE - 5), z, {
      move: (e, time, dt) => {
        e.home.x += Math.cos(heading) * speed * dt;
        e.home.z += Math.sin(heading) * speed * dt;
        e.pos.copy(e.home);
        e.spin = -time * 6;
      },
    });
  }

  // Bubbles rise from the floor to the surface and start again.
  for (let i = 0; i < 70; i++) {
    const [x, z] = spot();
    const speed = rand(1.5, 3.5);
    addSprite('bubble', x, rand(FLOOR, SURFACE), z, {
      size: rand(0.3, 0.9),
      move: (e, time, dt) => {
        e.home.y += speed * dt;
        if (e.home.y > SURFACE) e.home.y = FLOOR;
        e.pos.set(e.home.x + Math.sin(time * 2 + e.phase) * 0.3, e.home.y, e.home.z);
      },
    });
  }

  // The floor: crabs, urchins and pearls between the rocks.
  for (let i = 0; i < 22; i++) {
    const [x, z] = spot();
    const walk = rand(2, 5);
    addSprite(i % 2 ? 'Crab' : 'crabWithPearl', x, FLOOR + 2, z, { move: (e, time) => { e.pos.x = e.home.x + Math.sin(time * 0.5 + e.phase) * walk; } });
  }
  for (let i = 0; i < 45; i++) {
    const [x, z] = spot();
    addSprite('kipod', x, FLOOR + 1.5, z, { size: rand(0.8, 1.5) });
  }
  for (let i = 0; i < 14; i++) {
    const [x, z] = spot();
    addSprite('Pearl', x, FLOOR + 1.2, z, { kind: 'diamond', radius: 1 });
  }

  // Rocks are real boxes: the original rock sprite is a black cube. Each cluster
  // moves as one object; "boxes" keeps every box for collision.
  const rockMaterial = new THREE.MeshStandardMaterial({ color: 0x0c2026, roughness: 1, flatShading: true });
  const kelpMaterial = new THREE.MeshStandardMaterial({ color: 0x3fc6a4, roughness: 1, flatShading: true });
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const clusters = [];
  const kelp = [];
  function addBox(cluster, x, y, z, w, h, d) {
    const mesh = new THREE.Mesh(boxGeometry, rockMaterial);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.rotation.y = rand(0, Math.PI / 2);
    cluster.group.add(mesh);
    cluster.boxes.push({ x, y, z, hw: w / 2, hh: h / 2, hd: d / 2, cos: Math.cos(mesh.rotation.y), sin: Math.sin(mesh.rotation.y) });
  }
  for (let i = 0; i < 50; i++) {
    const [x, z] = spot();
    const cluster = { group: new THREE.Group(), home: new THREE.Vector3(x, FLOOR, z), boxes: [], reach: 16 };
    const kind = random();
    if (kind < 0.2) {
      // An arch to swim through.
      const span = rand(7, 10);
      const tall = rand(8, 16);
      addBox(cluster, -span / 2, tall / 2, 0, 3, tall, 3);
      addBox(cluster, span / 2, tall / 2, 0, 3, tall, 3);
      addBox(cluster, 0, tall + 1.5, 0, span + 5, 3, 3.5);
      cluster.group.children.forEach((m, n) => { m.rotation.y = 0; cluster.boxes[n].cos = 1; cluster.boxes[n].sin = 0; });
    } else if (kind < 0.4) {
      // A tower of stacked cubes.
      let y = 0;
      let size = rand(5, 8);
      while (size > 2 && y < 34) {
        addBox(cluster, rand(-1, 1), y + size / 2, rand(-1, 1), size, size, size);
        y += size;
        size *= rand(0.7, 0.95);
      }
    } else {
      for (let j = 0; j < 6; j++) {
        const size = rand(2, 6);
        addBox(cluster, rand(-7, 7), size / 2 - 0.3, rand(-7, 7), size, size, size);
      }
    }
    for (let j = 0; j < 5; j++) {
      const tall = rand(3, 9);
      const blade = new THREE.Mesh(boxGeometry, kelpMaterial);
      blade.scale.set(0.5, tall, 0.25);
      blade.position.y = tall / 2;
      const root = new THREE.Group();
      root.position.set(rand(-9, 9), 0, rand(-9, 9));
      root.rotation.y = rand(0, Math.PI);
      root.add(blade);
      root.userData.phase = rand(0, 10);
      cluster.group.add(root);
      kelp.push(root);
    }
    scene.add(cluster.group);
    clusters.push(cluster);
  }

  // The floor and the surface follow the fish. Their texture slides the other
  // way, so they look fixed in the world.
  const SHEET = 480;
  const REPEAT = 30;
  const floorTexture = blockTexture(['#06323a', '#083a43', '#0a444d', '#07363f']);
  floorTexture.repeat.set(REPEAT, REPEAT);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(SHEET, SHEET), new THREE.MeshBasicMaterial({ map: floorTexture }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = FLOOR;
  scene.add(floor);
  const surfaceTexture = blockTexture(['#8fe6dc', '#b9f4ec', '#6fd6cf', '#a4eee4']);
  surfaceTexture.repeat.set(REPEAT, REPEAT);
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(SHEET, SHEET), new THREE.MeshBasicMaterial({ map: surfaceTexture, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthWrite: false }));
  // The surface is see-through and does not write depth, so a fish in the air shows from below and the sea shows from above.
  surface.renderOrder = -1;
  surface.rotation.x = -Math.PI / 2;
  surface.position.y = SURFACE;
  scene.add(surface);

  // Shafts of light from the surface, as in the backdrop of the 2D game.
  const shafts = [];
  const shaftMap = shaftTexture();
  const shaftGeometry = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < 16; i++) {
    const [x, z] = spot();
    const mesh = new THREE.Mesh(shaftGeometry, new THREE.MeshBasicMaterial({ map: shaftMap, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    const tall = rand(26, 44);
    mesh.scale.set(rand(4, 9), tall, 1);
    mesh.rotation.z = rand(-0.2, 0.2);
    const holder = new THREE.Group();
    holder.add(mesh);
    mesh.position.y = -tall / 2;
    scene.add(holder);
    shafts.push({ holder, mesh, home: new THREE.Vector3(x, SURFACE, z) });
  }

  // Specks in the water show the speed of the fish where nothing else is near.
  const SPECKS = 700;
  const SPECK_HALF = 30;
  const speckPositions = new Float32Array(SPECKS * 3);
  for (let i = 0; i < SPECKS * 3; i++) speckPositions[i] = rand(-SPECK_HALF, SPECK_HALF);
  const speckGeometry = new THREE.BufferGeometry();
  speckGeometry.setAttribute('position', new THREE.BufferAttribute(speckPositions, 3));
  const specks = new THREE.Points(speckGeometry, new THREE.PointsMaterial({ color: 0xd9fffa, size: 0.14, transparent: true, opacity: 0.55, depthWrite: false }));
  specks.frustumCulled = false;
  scene.add(specks);

  // ---- Input: keys, or a drag anywhere as a stick (the same for mouse and touch).
  const keys = new Set();
  const stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
  const STICK_REACH = 70;
  const stickRing = document.getElementById('stick');
  const stickKnob = document.getElementById('knob');
  const boostButton = document.getElementById('boost');
  let boostHeld = false;
  let ambience = null;
  const sound = (id) => { if (ambience) sprites.bomb.level.play(id, { volume: 0.5 }); };
  const wake = () => { ambience ??= sprites.bomb.level.play('117619', { loop: true, volume: 0.35 }); };
  addEventListener('keydown', (e) => {
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    wake();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', (e) => {
    if (stick.id !== null) return;
    Object.assign(stick, { id: e.pointerId, ox: e.clientX, oy: e.clientY, x: 0, y: 0 });
    canvas.setPointerCapture(e.pointerId);
    for (const el of [stickRing, stickKnob]) { el.style.display = 'block'; el.style.left = `${e.clientX}px`; el.style.top = `${e.clientY}px`; }
    wake();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stick.id) return;
    let dx = (e.clientX - stick.ox) / STICK_REACH;
    let dy = (e.clientY - stick.oy) / STICK_REACH;
    const length = Math.hypot(dx, dy);
    if (length > 1) { dx /= length; dy /= length; }
    stick.x = dx;
    stick.y = -dy; // drag up to swim up
    stickKnob.style.left = `${stick.ox + dx * STICK_REACH}px`;
    stickKnob.style.top = `${stick.oy + dy * STICK_REACH}px`;
  });
  const release = (e) => {
    if (e.pointerId !== stick.id) return;
    Object.assign(stick, { id: null, x: 0, y: 0 });
    stickRing.style.display = stickKnob.style.display = 'none';
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  const setBoost = (on) => { boostHeld = on; boostButton.classList.toggle('on', on); };
  boostButton.addEventListener('pointerdown', (e) => { boostButton.setPointerCapture(e.pointerId); setBoost(true); wake(); });
  boostButton.addEventListener('pointerup', () => setBoost(false));
  boostButton.addEventListener('pointercancel', () => setBoost(false));
  addEventListener('contextmenu', (e) => e.preventDefault());

  function resize() {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  // ---- State of the swim.
  const sky = new THREE.Color(0xc9f3ee);
  const seaFromAbove = new THREE.Color(0x35b3b6);
  const white = new THREE.Color(0xffffff);
  const velocity = new THREE.Vector3(); // used only in the air
  const state = { air: false, airView: 0, jumps: 0, yaw: 0, pitch: 0, yawRate: 0, pitchRate: 0, speed: CRUISE, camYaw: 0, camPitch: 0, mouth: 0.1, swim: 0, eaten: 0 };
  const position = body.position.set(0, 0, 0);
  const knock = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const look = new THREE.Vector3();
  const clock = new THREE.Clock();
  let time = 0;

  // Drops thrown up where the fish breaks the surface.
  const drops = [];
  const dropMaterial = new THREE.MeshBasicMaterial({ color: 0xeafffb });
  for (let i = 0; i < 40; i++) {
    const mesh = new THREE.Mesh(boxGeometry, dropMaterial);
    mesh.visible = false;
    scene.add(mesh);
    drops.push({ mesh, velocity: new THREE.Vector3(), life: 0 });
  }
  let nextDrop = 0;
  function splash(strength) {
    for (let i = 0; i < 20; i++) {
      const drop = drops[nextDrop++ % drops.length];
      const turn = Math.random() * Math.PI * 2;
      const out = (0.2 + Math.random()) * strength * 0.25;
      drop.velocity.set(Math.cos(turn) * out, (0.4 + Math.random() * 0.6) * strength * 0.6, Math.sin(turn) * out);
      drop.mesh.position.set(position.x, SURFACE, position.z);
      drop.mesh.scale.setScalar(0.15 + Math.random() * 0.3);
      drop.mesh.visible = true;
      drop.life = 1.2;
    }
  }

  function pushOut(cx, cy, cz, reach, bounce) {
    offset.set(position.x - cx, position.y - cy, position.z - cz);
    const gap = offset.length() || 1e-6;
    if (gap >= reach) return false;
    offset.multiplyScalar(1 / gap);
    position.addScaledVector(offset, reach - gap);
    knock.addScaledVector(offset, bounce);
    return true;
  }

  function step(dt) {
    time += dt;

    // Steering. Right is +1 on x, up is +1 on y.
    const steerX = THREE.MathUtils.clamp(stick.x + (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0), -1, 1);
    const steerY = THREE.MathUtils.clamp(stick.y + (keys.has('ArrowUp') || keys.has('KeyW') ? 1 : 0) - (keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0), -1, 1);
    const sprint = boostHeld || keys.has('Space');
    const slow = keys.has('ShiftLeft') || keys.has('ShiftRight');
    state.yawRate += (-steerX * (state.air ? 0.8 : 1.9) - state.yawRate) * damp(6, dt);
    state.yaw += state.yawRate * dt;
    if (state.air) {
      // Out of the water the fish is a thrown object: it keeps its speed, gravity
      // bends its path, and its nose follows the path.
      velocity.y -= GRAVITY * dt;
      const flat = Math.hypot(velocity.x, velocity.z);
      velocity.x = flat * Math.cos(state.yaw);
      velocity.z = -flat * Math.sin(state.yaw);
      position.addScaledVector(velocity, dt);
      state.pitch = THREE.MathUtils.clamp(Math.atan2(velocity.y, flat), -1.4, 1.4);
      state.pitchRate = 0;
      forward.copy(velocity).normalize();
      if (position.y < SURFACE) {
        state.air = false;
        state.speed = Math.min(velocity.length(), SPRINT * 1.3);
        state.pitch = Math.max(state.pitch, -1.25);
        splash(-velocity.y);
        sound('171969');
      }
    } else {
      // With no up or down input the fish levels out slowly.
      const pitchTarget = steerY !== 0 ? steerY * 1.5 : -state.pitch * 0.5;
      state.pitchRate += (pitchTarget - state.pitchRate) * damp(6, dt);
      state.pitch = THREE.MathUtils.clamp(state.pitch + state.pitchRate * dt, -1.25, 1.25);
      state.speed += ((sprint ? SPRINT : slow ? SLOW : CRUISE) - state.speed) * damp(2.5, dt);
      forward.set(Math.cos(state.pitch) * Math.cos(state.yaw), Math.sin(state.pitch), -Math.cos(state.pitch) * Math.sin(state.yaw));
      position.addScaledVector(forward, state.speed * dt).addScaledVector(knock, dt);
      knock.multiplyScalar(Math.exp(-3 * dt));
      if (position.y > SURFACE) {
        state.air = true;
        state.jumps++;
        velocity.copy(forward).multiplyScalar(state.speed);
        velocity.y = Math.max(velocity.y, 3); // a shallow exit still clears the water
        splash(velocity.y);
        sound('189173');
      }
    }
    for (const drop of drops) {
      if (drop.life <= 0) continue;
      drop.life -= dt;
      drop.velocity.y -= GRAVITY * dt;
      drop.mesh.position.addScaledVector(drop.velocity, dt);
      if (drop.life <= 0 || drop.mesh.position.y < SURFACE - 0.5) { drop.life = 0; drop.mesh.visible = false; }
    }
    if (position.y < FLOOR + 1.3) { position.y = FLOOR + 1.3; state.pitch += (0.1 - state.pitch) * damp(4, dt); }

    // Entities: move, repeat around the fish, face the camera, collide.
    let mouthTarget = sprint ? 0.35 : 0.1;
    for (const e of entities) {
      if (e.gone) {
        if (time < e.gone) continue;
        e.gone = 0;
        e.holder.visible = true;
      }
      if (e.move) e.move(e, time, dt);
      const p = e.holder.position.set(wrap(e.pos.x, position.x, HALF), e.pos.y, wrap(e.pos.z, position.z, HALF));
      e.sprite.update(time + e.phase);
      if (e.bump > 0) {
        e.bump = Math.max(0, e.bump - dt * 3);
        e.holder.scale.setScalar(1 + Math.sin(e.bump * Math.PI) * 0.25);
      }
      if (!e.radius) continue;
      if (e.kind === 'diamond') {
        const gap = p.distanceTo(position);
        if (gap < 6) mouthTarget = 1;
        if (gap < FISH_R + e.radius) {
          e.gone = time + 25;
          e.holder.visible = false;
          state.eaten++;
          e.level.play('117665', { volume: 0.5 });
        }
      } else if (pushOut(p.x, p.y, p.z, FISH_R + e.radius * e.size, 9)) {
        e.bump = 1;
      }
    }
    state.mouth += (mouthTarget - state.mouth) * damp(10, dt);

    for (const cluster of clusters) {
      const g = cluster.group.position.set(wrap(cluster.home.x, position.x, HALF), FLOOR, wrap(cluster.home.z, position.z, HALF));
      if (Math.abs(g.x - position.x) > cluster.reach || Math.abs(g.z - position.z) > cluster.reach) continue;
      for (const b of cluster.boxes) {
        // The fish in the box's own axes; the nearest point of the box pushes it out.
        const dx = position.x - g.x - b.x;
        const dy = position.y - g.y - b.y;
        const dz = position.z - g.z - b.z;
        const lx = dx * b.cos - dz * b.sin;
        const lz = dx * b.sin + dz * b.cos;
        const nx = THREE.MathUtils.clamp(lx, -b.hw, b.hw);
        const ny = THREE.MathUtils.clamp(dy, -b.hh, b.hh);
        const nz = THREE.MathUtils.clamp(lz, -b.hd, b.hd);
        if (nx === lx && ny === dy && nz === lz) {
          // The centre is inside the box: leave through the top or the nearest side.
          position.y = g.y + b.y + b.hh + FISH_R;
          continue;
        }
        const wx = nx * b.cos + nz * b.sin;
        const wz = -nx * b.sin + nz * b.cos;
        pushOut(g.x + b.x + wx, g.y + b.y + ny, g.z + b.z + wz, FISH_R, 0);
      }
    }
    for (const root of kelp) root.rotation.z = Math.sin(time * 1.1 + root.userData.phase) * 0.18;

    // Pose the fish: bank into turns, wag faster at speed.
    body.rotation.set(-state.yawRate * 0.4, state.yaw, state.pitch);
    state.swim += dt * (4 + state.speed * 0.9);
    fish.pose(state.mouth, state.swim);

    // Chase camera: behind and a little above, turning later than the fish, so
    // the fish shows its side in a turn. It moves back and widens at a sprint.
    state.camYaw += (state.yaw - state.camYaw) * damp(3.2, dt);
    state.camPitch += (state.pitch * 0.75 - state.camPitch) * damp(3.2, dt);
    const fast = THREE.MathUtils.clamp((state.speed - CRUISE) / (SPRINT - CRUISE), 0, 1);
    const back = 12.5 + fast * 3;
    const cp = Math.cos(state.camPitch);
    offset.set(cp * Math.cos(state.camYaw), Math.sin(state.camPitch), -cp * Math.sin(state.camYaw));
    camera.position.copy(position).addScaledVector(offset, -back);
    // Under water the camera stays below the surface. During a jump it rises with the fish.
    state.airView += ((state.air ? 1 : 0) - state.airView) * damp(state.air ? 8 : 3, dt);
    const free = camera.position.y + 3.6;
    const under = THREE.MathUtils.clamp(free, FLOOR + 0.8, SURFACE - 0.5);
    camera.position.y = THREE.MathUtils.lerp(under, Math.max(free, under), state.airView);
    look.copy(position).addScaledVector(forward, 5);
    look.y += 1.6;
    camera.lookAt(look);
    const fov = 62 + fast * 12;
    if (Math.abs(fov - camera.fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
    for (const e of entities) {
      e.sprite.group.quaternion.copy(camera.quaternion);
      if (e.spin) e.sprite.group.rotateZ(e.spin);
    }

    // The water is lighter near the surface and darker near the floor.
    const above = camera.position.y > SURFACE;
    if (above) scene.background.copy(sky);
    else scene.background.lerpColors(deep, shallow, (camera.position.y - FLOOR) / (SURFACE - FLOOR));
    // From above, the fog keeps the colour of the water and the surface draws
    // last, so what is under it fades into the sea and not into the sky.
    scene.fog.color.copy(above ? shallow : scene.background);
    surface.material.color.copy(above ? seaFromAbove : white);
    surface.material.opacity = above ? 0.6 : 0.75;
    surface.renderOrder = above ? 1 : -1;
    specks.visible = !above;
    floor.position.set(position.x, FLOOR, position.z);
    surface.position.set(position.x, SURFACE, position.z);
    floorTexture.offset.set((position.x * REPEAT) / SHEET, (-position.z * REPEAT) / SHEET);
    surfaceTexture.offset.copy(floorTexture.offset);
    for (const shaft of shafts) {
      const p = shaft.holder.position.set(wrap(shaft.home.x, position.x, HALF), SURFACE, wrap(shaft.home.z, position.z, HALF));
      shaft.holder.rotation.y = Math.atan2(camera.position.x - p.x, camera.position.z - p.z);
      const far = Math.hypot(camera.position.x - p.x, camera.position.z - p.z);
      shaft.mesh.material.opacity = 0.16 * THREE.MathUtils.clamp(1 - far / FOG_FAR, 0, 1);
    }
    for (let i = 0; i < SPECKS * 3; i += 3) {
      speckPositions[i] = wrap(speckPositions[i], camera.position.x, SPECK_HALF);
      speckPositions[i + 1] = wrap(speckPositions[i + 1], camera.position.y, SPECK_HALF);
      speckPositions[i + 2] = wrap(speckPositions[i + 2], camera.position.z, SPECK_HALF);
    }
    speckGeometry.attributes.position.needsUpdate = true;

    renderer.render(scene, camera);
  }

  // For checks from the browser console.
  window.__explore = { state, position, velocity, entities, renderer, camera, step };
  document.getElementById('loading').remove();
  renderer.setAnimationLoop(() => step(Math.min(clock.getDelta(), 0.05)));
}

start();
