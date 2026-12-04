import * as THREE from 'three';
import { assetUrl } from './assets.js';

// Helper sprites of the Buildbox editor. The original game never shows them.
const HIDDEN = new Set(['Platform', 'ambient bubbles', 'guide', 'Score 1', 'PU magnet', 'Enemy', 'small_White_Circle']);
const quad = new THREE.PlaneGeometry(1, 1);

/** World data exported by tools/export_buildbox.py, with its textures and sounds. */
export class Level {
  static async load(dir) {
    const data = await (await fetch(assetUrl(`${dir}/level.json`))).json();
    const level = new Level(dir, data);
    const loader = new THREE.TextureLoader();
    await Promise.all(Object.keys(data.sprites).map(async (id) => {
      const texture = await loader.loadAsync(assetUrl(`${dir}/sprites/${id}.png`));
      texture.colorSpace = THREE.SRGBColorSpace;
      level.textures[id] = texture;
    }));
    return level;
  }

  constructor(dir, data) {
    Object.assign(this, data);
    this.dir = dir;
    this.textures = {};
    this.audio = {};
    this.muted = false;
  }

  /** Plays a sound of the original game by its id. Returns the audio element. */
  play(id, { loop = false, volume = 1 } = {}) {
    if (!id || this.muted) return null;
    const audio = new Audio(assetUrl(`${this.dir}/sounds/${id}.mp3`));
    audio.loop = loop;
    audio.volume = volume;
    audio.play().catch(() => {}); // browsers refuse sound before the first tap
    return audio;
  }

  /**
   * Builds the drawable for one placed object, or null when it has no visible sprite.
   * The result has update(time), which advances the sprite animation.
   */
  createSprite(object) {
    const asset = this.assets[object.asset];
    if (!asset || HIDDEN.has(asset.name) || !asset.layers.length) return null;
    const group = new THREE.Group();
    const layers = asset.layers.map((layer) => {
      const material = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: layer.opacity });
      const mesh = new THREE.Mesh(quad, material);
      mesh.rotation.z = THREE.MathUtils.degToRad(-layer.rot);
      mesh.renderOrder = object.z + layer.z * 0.01;
      group.add(mesh);
      return { layer, mesh, frame: -1 };
    });
    const update = (time) => {
      for (const item of layers) {
        const { layer, mesh } = item;
        const count = layer.frames.length;
        const frame = count > 1 ? Math.floor((time / layer.duration) * count) % count : 0;
        if (frame === item.frame) continue;
        item.frame = frame;
        const id = layer.frames[frame];
        const sprite = this.sprites[id];
        mesh.material.map = this.textures[id];
        // Frames are trimmed, so each has its own size and offset from the centre.
        mesh.scale.set(sprite.w * layer.sx, sprite.h * layer.sy, 1);
        mesh.position.set(layer.x + sprite.dx * layer.sx, layer.y + sprite.dy * layer.sy, 0);
      }
    };
    update(0);
    const setOpacity = (value) => { for (const { mesh, layer } of layers) mesh.material.opacity = layer.opacity * value; };
    return { group, update, setOpacity };
  }
}

/** Collision outline of a placed object in world space: a circle or a polygon. */
export function worldShape(shape, x, y, sx, sy, rotDegrees) {
  if (!shape) return null;
  // Buildbox rotates clockwise for positive angles.
  const a = THREE.MathUtils.degToRad(-rotDegrees);
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const place = (px, py) => [x + px * sx * cos - py * sy * sin, y + px * sx * sin + py * sy * cos];
  if (shape.type === 'circle') {
    const [cx, cy] = place(shape.x, shape.y);
    return { cx, cy, r: shape.r * (Math.abs(sx) + Math.abs(sy)) / 2 };
  }
  return { points: shape.points.map(([px, py]) => place(px, py)) };
}

/** True when a circle touches a shape made by worldShape. */
export function circleHits(cx, cy, r, shape) {
  if (!shape) return false;
  if (shape.points === undefined) return Math.hypot(cx - shape.cx, cy - shape.cy) < r + shape.r;
  const pts = shape.points;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[j];
    if ((ay > cy) !== (by > cy) && cx < ((bx - ax) * (cy - ay)) / (by - ay) + ax) inside = !inside;
    // Distance from the circle centre to this edge.
    const ex = bx - ax;
    const ey = by - ay;
    const t = Math.max(0, Math.min(1, ((cx - ax) * ex + (cy - ay) * ey) / (ex * ex + ey * ey || 1)));
    if (Math.hypot(cx - (ax + ex * t), cy - (ay + ey * t)) < r) return true;
  }
  return inside;
}

/**
 * Where a circle overlaps a shape made by worldShape, or null when they are apart.
 * (nx, ny) points out of the shape toward the circle, depth is the overlap along
 * it, and (x, y) is the touched point of the shape.
 */
export function circleContact(cx, cy, r, shape) {
  if (!shape) return null;
  if (shape.points === undefined) {
    const dx = cx - shape.cx;
    const dy = cy - shape.cy;
    const gap = Math.hypot(dx, dy) || 1e-6;
    if (gap >= r + shape.r) return null;
    const nx = dx / gap;
    const ny = dy / gap;
    return { nx, ny, depth: r + shape.r - gap, x: shape.cx + nx * shape.r, y: shape.cy + ny * shape.r };
  }
  const pts = shape.points;
  let inside = false;
  let best = Infinity;
  let x = 0;
  let y = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[j];
    if ((ay > cy) !== (by > cy) && cx < ((bx - ax) * (cy - ay)) / (by - ay) + ax) inside = !inside;
    const ex = bx - ax;
    const ey = by - ay;
    const t = Math.max(0, Math.min(1, ((cx - ax) * ex + (cy - ay) * ey) / (ex * ex + ey * ey || 1)));
    const gap = Math.hypot(cx - (ax + ex * t), cy - (ay + ey * t));
    if (gap < best) { best = gap; x = ax + ex * t; y = ay + ey * t; }
  }
  if (!inside && best >= r) return null;
  // With the centre inside the shape the way out is through the nearest edge.
  const sign = inside ? -1 : 1;
  const gap = best || 1e-6;
  return { nx: ((cx - x) / gap) * sign, ny: ((cy - y) / gap) * sign, depth: inside ? r + best : r - best, x, y };
}
