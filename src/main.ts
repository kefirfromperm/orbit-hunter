import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { generateSystem, type Kind } from './generate';
import { NBody } from './physics';

/** Bodies far from the camera are drawn no smaller than this many pixels in radius. */
const MIN_PIXEL_RADIUS: Record<Kind, number> = { star: 4, planet: 2.5, moon: 1.5 };

const system = generateSystem();
const { bodies } = system;
const sim = new NBody(
  bodies.map((b) => b.mass),
  bodies.flatMap((b) => b.pos),
  bodies.flatMap((b) => b.vel),
);

// Rendering.
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 1e-7, 1e4);
const extent = system.outermostPlanetDistance;
camera.position.set(0, extent, 1.8 * extent);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.zoomSpeed = 2;
controls.minDistance = 1e-6;
controls.maxDistance = 1e3;

scene.add(new THREE.AmbientLight(0xffffff, 0.08));
const sphere = new THREE.SphereGeometry(1, 32, 16);
const meshes = bodies.map((b) => {
  const material =
    b.kind === 'star'
      ? new THREE.MeshBasicMaterial({ color: b.color })
      : new THREE.MeshLambertMaterial({ color: b.color });
  const mesh = new THREE.Mesh(sphere, material);
  if (b.kind === 'star') mesh.add(new THREE.PointLight(b.color, 1.5, 0, 0));
  scene.add(mesh);
  return mesh;
});

// Everything is drawn relative to the followed body (or the barycentre), which stays at the
// origin. That keeps the camera and nearby bodies at small coordinates, where float32 is precise.
let followed = -1;

function follow(index: number): void {
  followed = index;
  const distance = index < 0 ? camera.position.length() : bodies[index].viewDistance;
  camera.position.setLength(distance);
  controls.target.set(0, 0, 0);
}

const raycaster = new THREE.Raycaster();
const pointerDown = new THREE.Vector2();
renderer.domElement.addEventListener('pointerdown', (e) => pointerDown.set(e.clientX, e.clientY));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 4) return; // a drag
  const ndc = new THREE.Vector2(
    (e.clientX / window.innerWidth) * 2 - 1,
    -(e.clientY / window.innerHeight) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const [hit] = raycaster.intersectObjects(meshes, false);
  if (hit) follow(meshes.findIndex((m) => m === hit.object));
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') follow(-1);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));

function updateMeshes(): void {
  const { pos } = sim;
  const o = 3 * followed;
  const ox = followed < 0 ? 0 : pos[o];
  const oy = followed < 0 ? 0 : pos[o + 1];
  const oz = followed < 0 ? 0 : pos[o + 2];
  const worldPerPixelPerDistance = (2 * tanHalfFov) / window.innerHeight;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    mesh.position.set(pos[3 * i] - ox, pos[3 * i + 1] - oy, pos[3 * i + 2] - oz);
    const distance = mesh.position.distanceTo(camera.position);
    const minRadius = MIN_PIXEL_RADIUS[bodies[i].kind] * worldPerPixelPerDistance * distance;
    mesh.scale.setScalar(Math.max(bodies[i].radius, minRadius));
  }
}

// Exactly one integration step per rendered frame.
renderer.setAnimationLoop(() => {
  sim.step(system.dt);
  controls.update();
  updateMeshes();
  renderer.render(scene, camera);
});
