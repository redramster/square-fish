import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// viewer.html?model=Fish_01 shows public/models/Fish_01.glb
const name = new URLSearchParams(location.search).get('model') || 'Fish_01';
const info = document.getElementById('info');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
// Purple of the "bad barrels" world, to compare with the original render.
scene.background = new THREE.Color(new URLSearchParams(location.search).get('bg') === 'teal' ? 0x2a9aa3 : 0x7d3f8c);

const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.01, 1000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

// Flat, bright lighting like the original render: mostly ambient, so the
// material colours read close to their stored values, with a soft key light.
scene.add(new THREE.AmbientLight(0xffffff, 2.3));
const sun = new THREE.DirectionalLight(0xffffff, 1.3);
sun.position.set(-2, 5, 4);
scene.add(sun);

const pivot = new THREE.Group();
scene.add(pivot);
let spin = true;
renderer.domElement.addEventListener('pointerdown', () => { spin = false; });
if (new URLSearchParams(location.search).has('still')) spin = false;

new GLTFLoader().load(
  `/models/${name}.glb`,
  (gltf) => {
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    model.position.sub(center);
    pivot.add(model);

    const radius = size.length() / 2;
    camera.position.set(radius * 2.2, radius * 0.9, radius * 3.4);
    window.__viewer = { camera, controls, pivot, radius };
    camera.near = radius / 100;
    camera.far = radius * 100;
    camera.updateProjectionMatrix();

    let meshes = 0, tris = 0;
    const mats = new Set();
    model.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
      [].concat(o.material).forEach((m) => mats.add(m.name || m.uuid));
    });
    // One slider for each morph target name, driving every mesh that has it.
    const morphs = new Map();
    model.traverse((o) => {
      if (!o.isMesh || !o.morphTargetDictionary) return;
      for (const [key, index] of Object.entries(o.morphTargetDictionary)) {
        if (!morphs.has(key)) morphs.set(key, []);
        morphs.get(key).push({ mesh: o, index });
      }
    });
    const panel = document.getElementById('morphs');
    for (const [key, targets] of morphs) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      Object.assign(input, { type: 'range', min: 0, max: 1, step: 0.01 });
      input.value = targets[0].mesh.morphTargetInfluences[targets[0].index];
      input.addEventListener('input', () => {
        targets.forEach(({ mesh, index }) => { mesh.morphTargetInfluences[index] = +input.value; });
      });
      label.append(`${key} `, input);
      panel.append(label);
    }

    info.textContent =
      `${name}.glb\n${meshes} meshes, ${Math.round(tris)} triangles, ${mats.size} materials\n` +
      `size ${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)}\ndrag to orbit`;
    Object.assign(window.__viewer, { meshes, tris, materials: [...mats], size: size.toArray() });
  },
  undefined,
  (err) => {
    // One slider for each morph target name, driving every mesh that has it.
    const morphs = new Map();
    model.traverse((o) => {
      if (!o.isMesh || !o.morphTargetDictionary) return;
      for (const [key, index] of Object.entries(o.morphTargetDictionary)) {
        if (!morphs.has(key)) morphs.set(key, []);
        morphs.get(key).push({ mesh: o, index });
      }
    });
    const panel = document.getElementById('morphs');
    for (const [key, targets] of morphs) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      Object.assign(input, { type: 'range', min: 0, max: 1, step: 0.01 });
      input.value = targets[0].mesh.morphTargetInfluences[targets[0].index];
      input.addEventListener('input', () => {
        targets.forEach(({ mesh, index }) => { mesh.morphTargetInfluences[index] = +input.value; });
      });
      label.append(`${key} `, input);
      panel.append(label);
    }

    info.textContent = `could not load /models/${name}.glb\n${err.message || err}`;
  },
);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

renderer.setAnimationLoop(() => {
  if (spin) pivot.rotation.y += 0.008;
  controls.update();
  renderer.render(scene, camera);
});
