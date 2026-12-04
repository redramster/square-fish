import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { assetUrl } from './assets.js';

// Models converted from the original .max files (see tools/convert_max.py).
// Everything else in the game is a sprite of the original Buildbox project.
const CONVERTED = ['Fish_01', 'fishBone'];
const loaded = {};

export async function loadModels() {
  const loader = new GLTFLoader();
  await Promise.all(CONVERTED.map(async (name) => {
    const gltf = await loader.loadAsync(assetUrl(`models/${name}.glb`));
    gltf.scene.traverse((o) => {
      if (o.isMesh) [].concat(o.material).forEach((m) => { m.roughness = 1; m.metalness = 0; });
    });
    loaded[name] = gltf.scene;
  }));
}

function mat(color, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: 0, flatShading: true, ...extra });
}

const BODY_SIZE = 19.685; // edge of the fish body cube in model units

/** The player fish. Returns the object and a function that poses it. */
export function createFish() {
  const model = loaded.Fish_01.clone(true);
  const scale = 2 / BODY_SIZE;
  model.scale.setScalar(scale);
  // The model faces +Z. Turn it to swim toward +X, angled a little to the camera.
  model.rotation.y = Math.PI / 2 - 0.5;
  model.updateMatrixWorld(true);

  const node = (name) => model.getObjectByName(name);
  const morphs = [];
  model.traverse((o) => {
    if (o.isMesh && o.morphTargetDictionary && 'kill' in o.morphTargetDictionary) {
      // A cloned mesh shares its influences array with the source.
      o.morphTargetInfluences = o.morphTargetInfluences.slice();
      morphs.push({ mesh: o, kill: o.morphTargetDictionary.kill, open: o.morphTargetDictionary.open });
    }
  });

  // The upper lip and upper teeth are stored only at the wide-open position.
  // To close the mouth they move down along the model's up axis. "up" is found
  // in each part's parent space because the parts have different parents.
  const modelInverse = model.matrixWorld.clone().invert();
  const movable = (name) => {
    const obj = node(name);
    if (!obj) return null;
    const parentInModel = modelInverse.clone().multiply(obj.parent.matrixWorld);
    const up = new THREE.Vector3(0, 1, 0).applyMatrix3(new THREE.Matrix3().setFromMatrix4(parentInModel.invert()));
    return { obj, base: obj.position.clone(), baseScale: obj.scale.clone(), up, baseQuat: obj.quaternion.clone() };
  };
  const upperLip = movable('Box005');
  const upperTeeth = ['Box022', 'Box023', 'Box024', 'Box025', 'Box026'].map(movable).filter(Boolean);
  const lowerTeeth = ['Box017', 'Box018', 'Box019', 'Box020', 'Box021'].map(movable).filter(Boolean);
  const tail = movable('Rectangle004');
  const UPPER_LIP_TRAVEL = 11.4; // model units from wide open down to closed

  const group = new THREE.Group();
  group.add(model);

  const q = new THREE.Quaternion();
  /** mouth: 0 closed to 1 wide open. swim: phase of the tail wag in radians. */
  function pose(mouth, swim) {
    for (const m of morphs) {
      m.mesh.morphTargetInfluences[m.kill] = mouth;
      if (m.open !== undefined) m.mesh.morphTargetInfluences[m.open] = 0;
    }
    const drop = -(1 - mouth) * UPPER_LIP_TRAVEL;
    if (upperLip) upperLip.obj.position.copy(upperLip.base).addScaledVector(upperLip.up, drop);
    const show = THREE.MathUtils.smoothstep(mouth, 0.3, 0.75);
    for (const t of upperTeeth) {
      t.obj.position.copy(t.base).addScaledVector(t.up, drop);
      t.obj.scale.copy(t.baseScale).multiplyScalar(Math.max(show, 0.001));
    }
    for (const t of lowerTeeth) t.obj.scale.copy(t.baseScale).multiplyScalar(Math.max(show, 0.001));
    if (tail) {
      q.setFromAxisAngle(tail.up.clone().normalize(), Math.sin(swim) * 0.35);
      tail.obj.quaternion.copy(q).multiply(tail.baseQuat);
    }
  }
  pose(0.1, 0);
  return { group, pose };
}

export function createFishBone() {
  const model = loaded.fishBone.clone(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  model.position.sub(box.getCenter(new THREE.Vector3()));
  const group = new THREE.Group();
  group.add(model);
  group.scale.setScalar(3 / Math.max(size.x, size.y, size.z));
  group.rotation.z = -Math.PI / 2; // the skeleton is stored head up
  const holder = new THREE.Group();
  holder.add(group);
  return holder;
}

const geo = { box: new THREE.BoxGeometry(1, 1, 1) };

export function createBit(color) {
  return new THREE.Mesh(geo.box, mat(color));
}
