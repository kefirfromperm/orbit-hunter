import * as THREE from 'three';
import { generateSystem, STEP_SECONDS, type Kind } from './generate';
import { Ephemeris } from './ephemeris';
import { G, NBody } from './physics';
import { Ship, type ShipInput } from './ship';

/** Bodies far from the camera are drawn no smaller than this many pixels in radius. */
const MIN_PIXEL_RADIUS: Record<Kind, number> = { star: 4, planet: 2.5, moon: 1.5 };
/** The ship starts at rest this many outermost-planet distances from the barycentre. */
const START_DISTANCE = 2;
/**
 * Engine thrust, as a multiple of the star(s)' gravity at the innermost planet's orbit, so the
 * ship can climb out from anywhere among the planets.
 */
const THRUST_PER_INNER_GRAVITY = 2;
/** The predicted trajectories cover this much real time ahead. */
const PREDICTION_SECONDS = 120;
/** One trajectory point is drawn per this many steps. */
const PREDICTION_POINT_EVERY = 10;
const KM_S_PER_AU_YEAR = 4.740470463;

const system = generateSystem();
const { bodies } = system;
// The simulation runs PREDICTION_SECONDS ahead; the ephemeris holds the bodies' positions until then.
const ephemeris = new Ephemeris(
  new NBody(
    bodies.map((b) => b.mass),
    bodies.flatMap((b) => b.pos),
    bodies.flatMap((b) => b.vel),
  ),
  system.dt,
  Math.round(PREDICTION_SECONDS / STEP_SECONDS),
);

// The ship starts at rest outside the system, a little above the planets' plane, facing the
// barycentre (the origin).
const ship = new Ship(
  (THRUST_PER_INNER_GRAVITY * G * system.starMass) / system.innermostPlanetDistance ** 2,
);
const start = new THREE.Vector3(0, 0.3, 1)
  .normalize()
  .multiplyScalar(START_DISTANCE * system.outermostPlanetDistance);
ship.pos.set([start.x, start.y, start.z]);
ship.orientation.setFromRotationMatrix(
  new THREE.Matrix4().lookAt(start, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)),
);

// Rendering. The camera is the ship's cockpit, looking along the main axis.
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 1e-7, 1e4);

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

// Predicted trajectories: engine off, and engine firing along the current main axis.
function trajectoryLine(color: number) {
  const points = new Float32Array(3 * (Math.ceil(ephemeris.length / PREDICTION_POINT_EVERY) + 1));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
  const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color }));
  line.frustumCulled = false;
  scene.add(line);
  return { points, geometry };
}
const coastLine = trajectoryLine(0x4fd1ff);
const burnLine = trajectoryLine(0xff9a3c);

function updateTrajectory({ points, geometry }: ReturnType<typeof trajectoryLine>, thrusting: boolean) {
  const count = ship.predict(ephemeris, thrusting, system.dt, PREDICTION_POINT_EVERY, points);
  geometry.setDrawRange(0, count);
  geometry.attributes.position.needsUpdate = true;
}

const hud = document.getElementById('hud')!;
const degPerSecond = (radPerSecond: number) =>
  `${(THREE.MathUtils.radToDeg(radPerSecond)).toFixed(1).padStart(7)} °/s`;
function updateHud(): void {
  const speed = Math.hypot(ship.vel[0], ship.vel[1], ship.vel[2]) * KM_S_PER_AU_YEAR;
  const w = ship.angularVelocity;
  hud.innerHTML =
    `speed  ${speed.toFixed(2).padStart(9)} km/s\n` +
    `pitch  ${degPerSecond(w.x)}\n` +
    `yaw    ${degPerSecond(w.y)}\n` +
    `roll   ${degPerSecond(w.z)}${ship.stabilizing ? '   stabilizing' : ''}\n` +
    `<span class="coast">━━ path, engine off</span>\n` +
    `<span class="burn">━━ path, engine on</span>`;
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Controls: arrows pitch and yaw, Home and PgUp roll, Space thrusts, 5 stops all rotation.
const held = new Set<string>();
const CONTROL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'PageUp', ' ']);
window.addEventListener('keydown', (e) => {
  if (e.code === 'Digit5' || e.code === 'Numpad5') {
    e.preventDefault();
    ship.stabilizing = true;
    return;
  }
  if (!CONTROL_KEYS.has(e.key)) return;
  e.preventDefault();
  held.add(e.key);
});
window.addEventListener('keyup', (e) => held.delete(e.key));
window.addEventListener('blur', () => held.clear());

const axis = (plus: string, minus: string) => (held.has(plus) ? 1 : 0) - (held.has(minus) ? 1 : 0);
function readInput(): ShipInput {
  return {
    pitch: axis('ArrowUp', 'ArrowDown'),
    yaw: axis('ArrowLeft', 'ArrowRight'),
    roll: axis('Home', 'PageUp'),
    thrust: held.has(' '),
  };
}

const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));

/**
 * Everything is drawn relative to the ship, which stays at the origin. That keeps the camera and
 * nearby bodies at small coordinates, where float32 is precise.
 */
function updateMeshes(): void {
  const pos = ephemeris.positions;
  const now = ephemeris.offset(0);
  const [ox, oy, oz] = ship.pos;
  const worldPerPixelPerDistance = (2 * tanHalfFov) / window.innerHeight;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const p = now + 3 * i;
    mesh.position.set(pos[p] - ox, pos[p + 1] - oy, pos[p + 2] - oz);
    const minRadius = MIN_PIXEL_RADIUS[bodies[i].kind] * worldPerPixelPerDistance * mesh.position.length();
    mesh.scale.setScalar(Math.max(bodies[i].radius, minRadius));
  }
  camera.quaternion.copy(ship.orientation);
}

// Exactly one integration step per rendered frame.
renderer.setAnimationLoop(() => {
  ship.computeGravity(ephemeris);
  ship.step(readInput(), system.dt, STEP_SECONDS);
  ephemeris.advance();
  updateMeshes();
  updateTrajectory(coastLine, false);
  updateTrajectory(burnLine, true);
  updateHud();
  renderer.render(scene, camera);
});
