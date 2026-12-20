import * as THREE from 'three';
import { generateSystem, STEP_SECONDS, type Kind } from './generate';
import { Ephemeris } from './ephemeris';
import { apsides, G, NBody } from './physics';
import { Ship, type Autopilot, type ShipInput } from './ship';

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
const KM_PER_AU = 149597870.7;
/** Gap between a body's disc and its label, pixels. */
const LABEL_GAP = 6;
/** Size of a label character, pixels; must match the .label font in index.html. */
const LABEL_CHAR_WIDTH = 6.7;
const LABEL_LINE_HEIGHT = 13;
/** Label numbers are rewritten once per this many frames, so they can be read. */
const LABEL_TEXT_EVERY = 6;
/** Discs at least this many pixels in radius keep labels off them. */
const LABEL_BLOCKING_DISC = 6;
/** Field of view of the cockpit, vertical degrees. */
const COCKPIT_FOV = 50;
/** Field of view of the monitors, vertical degrees. */
const MONITOR_FOV = 60;
/** Monitor width and height as a fraction of the window's: monitors are the screen scaled down. */
const MONITOR_SIZE = 1 / 6;
/** Gap between a monitor and the window edge, pixels. */
const MONITOR_MARGIN = 12;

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
  STEP_SECONDS,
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
renderer.setScissorTest(true);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(COCKPIT_FOV, window.innerWidth / window.innerHeight, 1e-7, 1e4);

/**
 * Monitors around the cockpit view, each looking along another of the ship's axes. turn rotates
 * the cockpit's view (along -z, +y up) into the monitor's: up and down view tilt the head back and
 * forward, so the top of the up view is towards the back and the top of the down view forward.
 */
type Slot = 'top' | 'bottom' | 'left' | 'right' | 'bottomLeft';
interface Monitor {
  slot: Slot;
  turn: THREE.Quaternion;
  camera: THREE.PerspectiveCamera;
  frame: HTMLDivElement;
  /** Position in CSS pixels from the window's top left. */
  rect: { left: number; top: number; width: number; height: number };
}
const MONITOR_VIEWS: { label: string; slot: Slot; pitch: number; yaw: number }[] = [
  { label: 'up', slot: 'top', pitch: 90, yaw: 0 },
  { label: 'down', slot: 'bottom', pitch: -90, yaw: 0 },
  { label: 'left', slot: 'left', pitch: 0, yaw: 90 },
  { label: 'right', slot: 'right', pitch: 0, yaw: -90 },
  { label: 'back', slot: 'bottomLeft', pitch: 0, yaw: 180 },
];
const monitors: Monitor[] = MONITOR_VIEWS.map(({ label, slot, pitch, yaw }) => {
  const frame = document.createElement('div');
  frame.className = 'monitor';
  frame.innerHTML = `<span>${label}</span>`;
  document.body.appendChild(frame);
  const turn = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(THREE.MathUtils.degToRad(pitch), THREE.MathUtils.degToRad(yaw), 0),
  );
  const monitorCamera = new THREE.PerspectiveCamera(MONITOR_FOV, camera.aspect, camera.near, camera.far);
  return { slot, turn, camera: monitorCamera, frame, rect: { left: 0, top: 0, width: 0, height: 0 } };
});

function layoutMonitors(): void {
  const W = window.innerWidth, H = window.innerHeight, m = MONITOR_MARGIN;
  const width = Math.round(MONITOR_SIZE * W);
  const height = Math.round(MONITOR_SIZE * H);
  const centerX = Math.round((W - width) / 2), centerY = Math.round((H - height) / 2);
  const corner: Record<Slot, [number, number]> = {
    top: [centerX, m],
    bottom: [centerX, H - m - height],
    left: [m, centerY],
    right: [W - m - width, centerY],
    bottomLeft: [m, H - m - height],
  };
  for (const monitor of monitors) {
    const [left, top] = corner[monitor.slot];
    monitor.rect = { left, top, width, height };
    monitor.camera.aspect = width / height;
    monitor.camera.updateProjectionMatrix();
    Object.assign(monitor.frame.style, {
      left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
    });
  }
}
layoutMonitors();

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
const AUTOPILOT_LABEL: Record<Autopilot, string> = {
  off: '',
  stop: '   stopping spin',
  prograde: '   holding prograde',
  retrograde: '   holding retrograde',
};
function updateHud(): void {
  const speed = Math.hypot(ship.vel[0], ship.vel[1], ship.vel[2]) * KM_S_PER_AU_YEAR;
  const w = ship.angularVelocity;
  hud.innerHTML =
    `speed  ${speed.toFixed(2).padStart(9)} km/s\n` +
    `pitch  ${degPerSecond(w.x)}\n` +
    `yaw    ${degPerSecond(w.y)}\n` +
    `roll   ${degPerSecond(w.z)}${AUTOPILOT_LABEL[ship.autopilot]}\n` +
    `<span class="coast">━━ path, engine off</span>\n` +
    `<span class="burn">━━ path, engine on</span>\n` +
    `radius the body's radius\n` +
    `dist distance from you to the body's centre\n` +
    `v1 circular orbit, v2 escape, at the surface\n` +
    `rel your speed relative to the body\n` +
    `peri, apo your closest and farthest point to the\n` +
    `  body, if only it pulled you (two-body orbit)`;
}

/**
 * Labels next to the bodies in the cockpit view: name, radius, distance, first (circular orbit) and second
 * (escape) cosmic velocity at the body's surface, the ship's speed relative to the body, and the
 * periapsis and apoapsis of the ship's orbit around the body alone (the two-body problem).
 * Bodies that pull the ship harder get their label first, to the right of the body or else to its
 * left; a label that would cover one of those, a large disc, a monitor or the HUD is hidden.
 */
interface Rect { left: number; top: number; width: number; height: number }
interface Label { el: HTMLDivElement; info: HTMLSpanElement; width: number; height: number; shown: boolean }
const labels: Label[] = bodies.map((b) => {
  const el = document.createElement('div');
  el.className = `label ${b.kind}`;
  const name = document.createElement('b');
  name.textContent = b.name;
  const info = document.createElement('span');
  el.append(name, info);
  document.body.appendChild(el);
  return { el, info, width: 0, height: 0, shown: true };
});

const formatSpeed = (kmS: number) => kmS.toFixed(kmS < 1 ? 3 : kmS < 100 ? 2 : 1);
/** Distance in km, digits grouped by three: 384 400 km. */
const formatDistance = (au: number) =>
  `${Math.round(au * KM_PER_AU).toString().replace(/\B(?=(\d{3})+$)/g, ' ')} km`;

const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width && b.left < a.left + a.width &&
  a.top < b.top + b.height && b.top < a.top + a.height;

const labelOrder = bodies.map((_, i) => i);
const pull = new Float64Array(bodies.length);
const projected = new THREE.Vector3();
/** Where each body is drawn in the cockpit view: centre and disc radius, pixels; NaN when not. */
const screenX = new Float64Array(bodies.length);
const screenY = new Float64Array(bodies.length);
const screenR = new Float64Array(bodies.length);
let labelFrame = 0;

function updateLabels(): void {
  const W = window.innerWidth, H = window.innerHeight;
  const refreshText = labelFrame++ % LABEL_TEXT_EVERY === 0;
  const occupied: Rect[] = monitors.map((m) => m.rect);
  const hudRect = hud.getBoundingClientRect();
  occupied.push({ left: hudRect.left, top: hudRect.top, width: hudRect.width, height: hudRect.height });
  camera.updateMatrixWorld();
  const perPixel = worldPerPixelPerDistance(camera.fov, H);
  const vel = ephemeris.velocity;
  const pos = ephemeris.positions, now = ephemeris.offset(0);

  for (let i = 0; i < bodies.length; i++) {
    const d = meshes[i].position.length();
    pull[i] = bodies[i].mass / (d * d);
    screenX[i] = screenY[i] = screenR[i] = NaN;
    projected.copy(meshes[i].position).applyMatrix4(camera.matrixWorldInverse);
    if (projected.z >= 0) continue; // behind
    projected.applyMatrix4(camera.projectionMatrix);
    const x = ((projected.x + 1) / 2) * W, y = ((1 - projected.y) / 2) * H;
    if (x < 0 || x > W || y < 0 || y > H) continue;
    const r = Math.max(MIN_PIXEL_RADIUS[bodies[i].kind], bodies[i].radius / (perPixel * d));
    screenX[i] = x; screenY[i] = y; screenR[i] = r;
    if (r >= LABEL_BLOCKING_DISC) occupied.push({ left: x - r, top: y - r, width: 2 * r, height: 2 * r });
  }
  labelOrder.sort((a, b) => pull[b] - pull[a]);

  for (const i of labelOrder) {
    const body = bodies[i], label = labels[i];
    const d = meshes[i].position.length();
    if (refreshText) {
      const v1 = Math.sqrt((G * body.mass) / body.radius) * KM_S_PER_AU_YEAR;
      // The ship's position and velocity relative to the body.
      const p = now + 3 * i;
      const rx = ship.pos[0] - pos[p], ry = ship.pos[1] - pos[p + 1], rz = ship.pos[2] - pos[p + 2];
      const vx = ship.vel[0] - vel[3 * i], vy = ship.vel[1] - vel[3 * i + 1], vz = ship.vel[2] - vel[3 * i + 2];
      const rel = Math.hypot(vx, vy, vz) * KM_S_PER_AU_YEAR;
      const { periapsis, apoapsis } = apsides(G * body.mass, rx, ry, rz, vx, vy, vz);
      const lines = [
        `radius ${formatDistance(body.radius)}`,
        `dist ${formatDistance(d)}`,
        `v1 ${formatSpeed(v1)}  v2 ${formatSpeed(v1 * Math.SQRT2)} km/s`,
        `rel ${formatSpeed(rel)} km/s`,
        `peri ${formatDistance(periapsis)}${periapsis < body.radius ? ' (impact)' : ''}`,
        `apo  ${apoapsis === Infinity ? '∞ (escape)' : formatDistance(apoapsis)}`,
      ];
      label.info.textContent = '\n' + lines.join('\n');
      const chars = Math.max(body.name.length, ...lines.map((l) => l.length));
      label.width = chars * LABEL_CHAR_WIDTH;
      label.height = (lines.length + 1) * LABEL_LINE_HEIGHT;
    }

    let show = false;
    const x = screenX[i], y = screenY[i], r = screenR[i];
    if (!Number.isNaN(x)) {
      // The name line is centred on the body's centre, beside its disc.
      const top = y - LABEL_LINE_HEIGHT / 2;
      for (const left of [x + r + LABEL_GAP, x - r - LABEL_GAP - label.width]) {
        const rect = { left, top, width: label.width, height: label.height };
        if (left < 0 || left + rect.width > W || top + rect.height > H) continue;
        if (occupied.some((o) => overlaps(o, rect))) continue;
        occupied.push(rect);
        label.el.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
        show = true;
        break;
      }
    }
    if (show !== label.shown) {
      label.el.style.display = show ? '' : 'none';
      label.shown = show;
    }
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  layoutMonitors();
});

// Controls (laid out like the numpad): arrows pitch and yaw, PgUp and PgDn roll, Space thrusts.
// Autopilot, which steers with the same keys: 5 stops all rotation, Home turns the nose along the
// direction of motion and End against it.
const held = new Set<string>();
const CONTROL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ']);
const AUTOPILOT_KEYS = new Map<string, Autopilot>([['Home', 'prograde'], ['End', 'retrograde']]);
window.addEventListener('keydown', (e) => {
  const autopilot = e.code === 'Digit5' || e.code === 'Numpad5' ? 'stop' : AUTOPILOT_KEYS.get(e.key);
  if (autopilot) {
    e.preventDefault();
    ship.autopilot = autopilot;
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
    roll: axis('PageUp', 'PageDown'),
    thrust: held.has(' '),
  };
}

/**
 * Everything is drawn relative to the ship, which stays at the origin. That keeps the cameras and
 * nearby bodies at small coordinates, where float32 is precise.
 */
function updateMeshes(): void {
  const pos = ephemeris.positions;
  const now = ephemeris.offset(0);
  const [ox, oy, oz] = ship.pos;
  for (let i = 0; i < meshes.length; i++) {
    const p = now + 3 * i;
    meshes[i].position.set(pos[p] - ox, pos[p + 1] - oy, pos[p + 2] - oz);
  }
  camera.quaternion.copy(ship.orientation);
  for (const monitor of monitors) monitor.camera.quaternion.multiplyQuaternions(ship.orientation, monitor.turn);
}

/** Size one pixel covers, per unit of distance, in a view fov degrees high drawn heightPixels high. */
const worldPerPixelPerDistance = (fov: number, heightPixels: number) =>
  (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2))) / heightPixels;

/** Scales the bodies for a view fov degrees high drawn heightPixels high (see MIN_PIXEL_RADIUS). */
function fitMeshes(fov: number, heightPixels: number): void {
  const perPixel = worldPerPixelPerDistance(fov, heightPixels);
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const minRadius = MIN_PIXEL_RADIUS[bodies[i].kind] * perPixel * mesh.position.length();
    mesh.scale.setScalar(Math.max(bodies[i].radius, minRadius));
  }
}

/** Draws the cockpit view over the whole window, then every monitor over its part of it. */
function render(): void {
  const W = window.innerWidth, H = window.innerHeight;
  fitMeshes(camera.fov, H);
  renderer.setViewport(0, 0, W, H);
  renderer.setScissor(0, 0, W, H);
  renderer.render(scene, camera);
  for (const { camera: monitorCamera, rect } of monitors) {
    // WebGL counts y from the bottom.
    const y = H - rect.top - rect.height;
    fitMeshes(monitorCamera.fov, rect.height);
    renderer.setViewport(rect.left, y, rect.width, rect.height);
    renderer.setScissor(rect.left, y, rect.width, rect.height);
    renderer.render(scene, monitorCamera);
  }
}

// Exactly one integration step per rendered frame.
renderer.setAnimationLoop(() => {
  ship.computeGravity(ephemeris);
  ship.step(readInput(), system.dt);
  ephemeris.advance();
  updateMeshes();
  updateTrajectory(coastLine, false);
  updateTrajectory(burnLine, true);
  updateHud();
  render();
  updateLabels();
});
