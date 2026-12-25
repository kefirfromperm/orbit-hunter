import * as THREE from 'three';
import { generateSystem, isGiant, STEP_SECONDS, type Body, type Kind } from './generate';
import { hitTime } from './collision';
import { Ephemeris } from './ephemeris';
import { apsides, G, NBody } from './physics';
import { Ship, type Autopilot, type ShipInput } from './ship';
import { planetRings } from './rings';
import { Lasers } from './lasers';
import { EngineSound } from './sound';
import { PATH_CAPACITY, tooHeavy } from './guidance';
import { surfaceMaterial } from './surface';
import { Path, SAMPLE_STEPS, sampleCapacity, sampleStep, type PathStyle } from './trajectory';
import type { Setup } from './worker';
import { GuidanceClient, PathPredictor } from './workers';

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
/** The guidance looks this much real time ahead: a good part of an orbit, next to a slow planet a whole one. */
const GUIDANCE_SECONDS = 600;
/** The ship's predicted paths: engine off dashed, engine on dotted; dashes in steps. */
const COAST_STYLE: PathStyle = { color: 0x4fd1ff, dash: 45, gap: 15, near: 1, far: 0.15 };
const BURN_STYLE: PathStyle = { color: 0xff9a3c, dash: 6, gap: 24, near: 1, far: 0.15 };
/** The bodies' paths are solid and dimmer than the ship's: this times the body's colour. */
const BODY_PATH_NEAR = 0.6;
const BODY_PATH_FAR = 0.08;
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
const COCKPIT_FOV = 90;
/** Field of view of the monitors, vertical degrees. */
const MONITOR_FOV = 90;
/**
 * Monitor side as a fraction of the window's height. Monitors are square and, with the cockpit,
 * see 90 degrees each way: together they cover every direction, like the faces of a cube.
 */
const MONITOR_SIZE = 1 / 4;
/** Gap between a monitor and the window edge, pixels. */
const MONITOR_MARGIN = 12;
/**
 * After a crash the wreck rests a little above the surface, so that the cameras, whose near plane
 * would cut the surface off, still show the body: this fraction of its radius up, and at least this
 * many times the near plane's distance (which matters for small moons).
 */
const WRECK_ALTITUDE = 0.05;
const WRECK_MIN_ALTITUDE_IN_NEAR = 4;
/** Time speeds: integration steps taken per rendered frame. */
const TIME_WARPS = [1, 2, 4, 8];
/** A click within this many pixels of a body's disc picks it. */
const PICK_PIXELS = 10;
/** Size of the burn-direction marker, and the gap between a selected body's disc and its ring, pixels. */
const AIM_PIXELS = 26;
const RING_GAP_PIXELS = 6;
/** The colour of the planned path, and of the marker when it is time to fire along it. */
const GUIDE_COLOR = 0x7dff9a;
/** The marker's colour when the ship is only to be turned there, the engine off, for the next burn. */
const TURN_COLOR = 0xffd84a;
const GUIDE_NEAR = 1;
const GUIDE_FAR = 0.3;
/** With the main axis this close to the burn direction, in degrees, the engine should fire. */
const ALIGNED_DEGREES = 5;
/** Vertical field of view of the portrait of the selected body, degrees. */
const PORTRAIT_FOV = 30;
const EARTH_MASS = 3.00349e-6;
const M_S2_PER_AU_YEAR2 = (KM_PER_AU * 1000) / (365.25 * 86400) ** 2;
const STANDARD_GRAVITY = 9.80665;

const system = generateSystem();
const { bodies } = system;
// The simulation runs PREDICTION_SECONDS ahead; the ephemeris holds the bodies' positions until then.
const ephemeris = new Ephemeris(
  NBody.of(bodies),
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

// The heavy calculations, in web workers.
const setup: Setup = {
  type: 'setup',
  bodies,
  dt: system.dt,
  length: ephemeris.length,
  guideLength: Math.round(GUIDANCE_SECONDS / STEP_SECONDS),
  thrust: ship.thrust,
  pointEvery: SAMPLE_STEPS,
  capacity: sampleCapacity(ephemeris.length),
};
const coastPredictor = new PathPredictor(setup);
const burnPredictor = new PathPredictor(setup);
/** Guidance into an orbit around the body selected with the mouse. */
const guidance = new GuidanceClient(setup, PATH_CAPACITY);

// Rendering. The camera is the ship's cockpit, looking along the main axis.
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setScissorTest(true);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(COCKPIT_FOV, window.innerWidth / window.innerHeight, 1e-7, 1e4);

/** Only the cockpit's camera sees this layer. */
const COCKPIT_LAYER = 1;
camera.layers.enable(COCKPIT_LAYER);
const lasers = new Lasers();
lasers.mesh.layers.set(COCKPIT_LAYER);
scene.add(lasers.mesh);

/**
 * Monitors around the cockpit view, each looking along another of the ship's axes. turn rotates
 * the cockpit's view (along -z, +y up) into the monitor's: up and down view tilt the head back and
 * forward, so the top of the up view is towards the back and the top of the down view forward.
 */
type Slot = 'topRight' | 'bottomRight' | 'left' | 'right' | 'bottomLeft';
interface Monitor {
  slot: Slot;
  turn: THREE.Quaternion;
  camera: THREE.PerspectiveCamera;
  frame: HTMLDivElement;
  /** Position in CSS pixels from the window's top left. */
  rect: { left: number; top: number; width: number; height: number };
}
const MONITOR_VIEWS: { label: string; slot: Slot; pitch: number; yaw: number }[] = [
  { label: 'up', slot: 'topRight', pitch: 90, yaw: 0 },
  { label: 'down', slot: 'bottomRight', pitch: -90, yaw: 0 },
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
  const width = Math.round(MONITOR_SIZE * H);
  const height = width;
  const centerY = Math.round((H - height) / 2);
  const corner: Record<Slot, [number, number]> = {
    topRight: [W - m - width, m],
    bottomRight: [W - m - width, H - m - height],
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
// Fine enough that the horizon stays round with the ship close above a surface.
const sphere = new THREE.SphereGeometry(1, 128, 64);
/** A star's light: only tinted with its colour, or planets of other colours would look black. */
const starLight = (star: Body) =>
  new THREE.PointLight(new THREE.Color(star.color).lerp(new THREE.Color(0xffffff), 0.7), 3.3, 0, 0);
const meshes = bodies.map((b, i) => {
  const mesh = new THREE.Mesh(sphere, surfaceMaterial(b));
  if (b.kind === 'star') mesh.add(starLight(b));
  const rings = planetRings(bodies, i);
  if (rings) mesh.add(rings);
  scene.add(mesh);
  return mesh;
});

// Predicted paths through the known future: the ship's, engine off and engine firing along the
// current main axis, and every body's.
const coastPath = new Path(scene, sampleCapacity(ephemeris.length), COAST_STYLE);
const burnPath = new Path(scene, sampleCapacity(ephemeris.length), BURN_STYLE);
const bodyPaths = bodies.map(
  (b) => new Path(scene, sampleCapacity(ephemeris.length), { color: b.color, near: BODY_PATH_NEAR, far: BODY_PATH_FAR }),
);
const paths = [coastPath, burnPath, ...bodyPaths];

/** A marker drawn on a canvas: a sprite of constant size on screen, always on top. */
function markerSprite(draw: (ctx: CanvasRenderingContext2D, size: number) => void): THREE.Sprite {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  // White, for the material to colour.
  ctx.strokeStyle = ctx.fillStyle = '#ffffff';
  draw(ctx, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true }),
  );
  sprite.renderOrder = 10;
  sprite.frustumCulled = false;
  sprite.visible = false;
  scene.add(sprite);
  return sprite;
}

/**
 * Where to point the main axis: green to fire there now, yellow to turn there with the engine off
 * and wait. A ring with four ticks and a dot, constant size on screen.
 */
const aimMarker = markerSprite((ctx, size) => {
  const c = size / 2;
  ctx.lineWidth = size / 14;
  ctx.beginPath();
  ctx.arc(c, c, size * 0.3, 0, 2 * Math.PI);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.moveTo(c + dx * size * 0.3, c + dy * size * 0.3);
    ctx.lineTo(c + dx * size * 0.48, c + dy * size * 0.48);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(c, c, size * 0.06, 0, 2 * Math.PI);
  ctx.fill();
});

/**
 * A circle around the selected body, a line one pixel wide; per view it faces the camera and
 * keeps a few pixels clear of the disc, see fitMeshes.
 */
const selectionRing = new THREE.LineLoop(
  new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 64 }, (_, k) => new THREE.Vector3(Math.cos((k / 32) * Math.PI), Math.sin((k / 32) * Math.PI), 0)),
  ),
  new THREE.LineBasicMaterial({ color: GUIDE_COLOR, depthTest: false, depthWrite: false, transparent: true }),
);
selectionRing.renderOrder = 10;
selectionRing.frustumCulled = false;
selectionRing.visible = false;
scene.add(selectionRing);

/** The planned path to the selected body, fading into the future. */
const guidePositions = new Float32Array(guidance.path.length);
const guideColors = new Float32Array(guidance.path.length);
const guideGeometry = new THREE.BufferGeometry();
guideGeometry.setAttribute('position', new THREE.BufferAttribute(guidePositions, 3));
guideGeometry.setAttribute('color', new THREE.BufferAttribute(guideColors, 3));
guideGeometry.setDrawRange(0, 0);
const guideLine = new THREE.Line(guideGeometry, new THREE.LineBasicMaterial({ vertexColors: true }));
guideLine.frustumCulled = false;
scene.add(guideLine);

/** The angle between the main axis and the direction the guidance wants, degrees. */
function offAim(): number {
  const [dx, dy, dz] = guidance.direction;
  const { x, y, z } = ship.mainAxis(mainAxis);
  return THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(x * dx + y * dy + z * dz, -1, 1)));
}

/** Whether the engine should fire now: it is time to, and the ship points the right way. */
const engineOn = () => guidance.fire && offAim() <= ALIGNED_DEGREES;

/** Shows the guidance's solution: the marker along the burn direction and the planned path. */
function updateGuide(): void {
  const steering = !crashed && (guidance.status === 'ok' || guidance.status === 'brake');
  aimMarker.visible = steering;
  aimMarker.material.color.set(engineOn() ? GUIDE_COLOR : TURN_COLOR);
  // Any distance inside the far plane does: the marker keeps its size and is drawn on top.
  const [dx, dy, dz] = guidance.direction;
  aimMarker.position.set(dx, dy, dz);
  // Braking has no path to show.
  if (!steering || guidance.status !== 'ok') {
    guideGeometry.setDrawRange(0, 0);
    return;
  }
  const count = guidance.pathCount;
  const color = new THREE.Color(GUIDE_COLOR);
  for (let j = 0; j < count; j++) {
    for (let k = 0; k < 3; k++) guidePositions[3 * j + k] = guidance.path[3 * j + k];
    const brightness = GUIDE_NEAR + ((GUIDE_FAR - GUIDE_NEAR) * j) / Math.max(1, count - 1);
    guideColors[3 * j] = color.r * brightness;
    guideColors[3 * j + 1] = color.g * brightness;
    guideColors[3 * j + 2] = color.b * brightness;
  }
  guideGeometry.attributes.position.needsUpdate = guideGeometry.attributes.color.needsUpdate = true;
  guideGeometry.setDrawRange(0, count);
}

function updateShipPath(path: Path, predictor: PathPredictor, thrust: number): void {
  const { step } = ephemeris;
  path.update(predictor.read(step, ship, path.positions), step, ephemeris.length);
  const { x, y, z } = ship.mainAxis(mainAxis);
  predictor.request(step, ship, [thrust * x, thrust * y, thrust * z]);
}

function updateBodyPaths(): void {
  if (!bodyPaths[0].visible) return;
  const phase = ephemeris.step, pos = ephemeris.positions;
  const [ox, oy, oz] = ship.pos;
  for (let i = 0; i < bodies.length; i++) {
    const out = bodyPaths[i].positions;
    let count = 0;
    for (let k = 0; k < ephemeris.length; k = sampleStep(phase, ++count)) {
      const p = ephemeris.offset(k) + 3 * i;
      out[3 * count] = pos[p] - ox; out[3 * count + 1] = pos[p + 1] - oy; out[3 * count + 2] = pos[p + 2] - oz;
    }
    bodyPaths[i].update(count, phase, ephemeris.length);
  }
}

const hud = document.getElementById('hud')!;
const corner = document.getElementById('corner')!;
const degPerSecond = (radPerSecond: number) =>
  `${(THREE.MathUtils.radToDeg(radPerSecond)).toFixed(1).padStart(7)} °/s`;
const AUTOPILOT_LABEL: Record<Autopilot, string> = {
  off: '',
  stop: '   stopping spin',
  prograde: '   turning prograde',
  retrograde: '   turning retrograde',
};
function updateHud(): void {
  const speed = Math.hypot(ship.vel[0], ship.vel[1], ship.vel[2]) * KM_S_PER_AU_YEAR;
  const w = ship.angularVelocity;
  hud.innerHTML =
    `speed  ${speed.toFixed(3).padStart(9)} km/s\n` +
    `pitch  ${degPerSecond(w.x)}\n` +
    `yaw    ${degPerSecond(w.y)}\n` +
    `roll   ${degPerSecond(w.z)}${AUTOPILOT_LABEL[ship.autopilot]}\n` +
    `time   ${paused ? '   paused' : `x${timeWarp}`.padStart(9)}      (${paused ? 'P resumes' : '+ and - change, P pauses'})\n` +
    `<span class="hint">${selected === null ? 'click a body to fly to it' : 'Esc drops the target'}</span>`;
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
const labels: Label[] = bodies.map((b, i) => {
  const el = document.createElement('div');
  el.className = `label ${b.kind}`;
  const name = document.createElement('b');
  name.textContent = b.name;
  const info = document.createElement('span');
  el.append(name, info);
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    select(i);
  });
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
  const hudRect = corner.getBoundingClientRect();
  occupied.push({ left: hudRect.left, top: hudRect.top, width: hudRect.width, height: hudRect.height });
  if (warningShown) occupied.push(warning.getBoundingClientRect());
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

/** The ship's position relative to every body before the step, to find collisions during it. */
const beforeStep = new Float64Array(3 * bodies.length);

/** The ship's position relative to every body, now, into out. */
function relativePositions(out: Float64Array): void {
  const pos = ephemeris.positions, now = ephemeris.offset(0);
  for (let k = 0; k < out.length; k++) out[k] = ship.pos[k % 3] - pos[now + k];
}

interface Collision {
  body: number;
  /** When, as a fraction of the step. */
  t: number;
  /** The ship's position relative to the body at impact, and its speed relative to it, AU/year. */
  at: [number, number, number];
  speed: number;
}

/** The first body the ship hit during the step that took it from beforeStep to now, if any. */
function findCollision(): Collision | null {
  const pos = ephemeris.positions, now = ephemeris.offset(0);
  let hit: Collision | null = null;
  for (let i = 0; i < bodies.length; i++) {
    const i3 = 3 * i;
    const ax = beforeStep[i3], ay = beforeStep[i3 + 1], az = beforeStep[i3 + 2];
    const dx = ship.pos[0] - pos[now + i3] - ax;
    const dy = ship.pos[1] - pos[now + i3 + 1] - ay;
    const dz = ship.pos[2] - pos[now + i3 + 2] - az;
    const t = hitTime(ax, ay, az, dx, dy, dz, bodies[i].radius);
    if (t < 0) continue;
    if (hit && hit.t <= t) continue;
    hit = { body: i, t, at: [ax + t * dx, ay + t * dy, az + t * dz], speed: Math.hypot(dx, dy, dz) / system.dt };
  }
  return hit;
}

/**
 * Warns, with a banner and an alarm, when the ship is going to hit a body within the predicted
 * PREDICTION_SECONDS if the main engine stays as it is: on along the current main axis, or off. The
 * maneuvering thrusters count only for what they have done so far.
 */
const warning = document.getElementById('warning')!;
const warningText = warning.querySelector('.cause')!;
let warningShown = false;

function updateWarning(engineFiring: boolean): void {
  const impact = crashed ? null : (engineFiring ? burnPredictor : coastPredictor).impact(ephemeris.step);
  if (warningShown !== (impact !== null)) {
    warningShown = impact !== null;
    warning.style.display = warningShown ? '' : 'none';
  }
  if (!impact) return;
  const warp = timeWarp > 1 ? ` at x${timeWarp}` : '';
  warningText.textContent =
    `${bodies[impact.body].name} in ${formatDuration(impact.steps * system.dt)}${warp}, ` +
    `${formatSpeed(impact.speed * KM_S_PER_AU_YEAR)} km/s`;
  if (!paused) sound.alarm((impact.steps * STEP_SECONDS) / timeWarp);
}

let crashed = false;
const gameOver = document.getElementById('gameover')!;

/** Puts the ship on the body's surface where it hit, and ends the game there. */
function crash({ body, at, speed }: Collision): void {
  crashed = true;
  const p = ephemeris.offset(0) + 3 * body;
  const { radius } = bodies[body];
  const altitude = Math.max(WRECK_ALTITUDE * radius, WRECK_MIN_ALTITUDE_IN_NEAR * camera.near);
  const lift = (radius + altitude) / Math.hypot(...at);
  for (let k = 0; k < 3; k++) {
    ship.pos[k] = ephemeris.positions[p + k] + lift * at[k];
    ship.vel[k] = ephemeris.velocity[3 * body + k];
  }
  ship.angularVelocity.set(0, 0, 0);
  held.clear();
  coastPath.visible = burnPath.visible = false;
  updateGuide();
  sound.crash();
  const kmS = speed * KM_S_PER_AU_YEAR;
  gameOver.querySelector('.cause')!.textContent =
    `You crashed into ${bodies[body].name} at ${formatSpeed(kmS)} km/s.`;
  gameOver.style.display = '';
  document.getElementById('crosshair')!.style.display = 'none';
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  layoutMonitors();
});

// Controls (laid out like the numpad): arrows pitch and yaw, PgUp and PgDn roll, Space thrusts,
// Ins and Del push gently forward and backward with the maneuvering thrusters, Enter fires the
// lasers. The main engine and the lasers never work together: see powered().
// Autopilot, which steers with the same keys: 5 stops all rotation, Home turns the nose along the
// direction of motion and End against it, each then letting go. M mutes the sounds, T
// hides and shows the bodies' paths. + and - speed time up and slow it down: x1, x2, x4, x8.
// P pauses the game and resumes it. After a crash, Enter starts a new game in a new star system.
const sound = new EngineSound();
let timeWarp = TIME_WARPS[0];
let paused = false;
const pausedBanner = document.getElementById('paused')!;
const FASTER_KEYS = new Set(['Equal', 'NumpadAdd']);
const SLOWER_KEYS = new Set(['Minus', 'NumpadSubtract']);
const held = new Set<string>();
const CONTROL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Insert', 'Delete', ' ', 'Enter']);
const AUTOPILOT_KEYS = new Map<string, Autopilot>([['Home', 'prograde'], ['End', 'retrograde']]);
window.addEventListener('keydown', (e) => {
  sound.unlock();
  if (e.code === 'KeyM') {
    if (!e.repeat) sound.toggleMute();
    return;
  }
  if (e.code === 'KeyT') {
    if (!e.repeat) {
      for (const path of bodyPaths) path.visible = !path.visible;
      updateBodyPaths();
    }
    return;
  }
  if (e.key === 'Escape') {
    select(null);
    return;
  }
  if (crashed) {
    // Not on repeat: the pilot may have crashed with the lasers firing.
    if (e.key === 'Enter' && !e.repeat) location.reload();
    return;
  }
  if (e.code === 'KeyP') {
    if (!e.repeat) {
      paused = !paused;
      pausedBanner.style.display = paused ? '' : 'none';
      updateHud();
    }
    return;
  }
  const faster = FASTER_KEYS.has(e.code), slower = SLOWER_KEYS.has(e.code);
  if (faster || slower) {
    e.preventDefault();
    const i = TIME_WARPS.indexOf(timeWarp) + (faster ? 1 : -1);
    timeWarp = TIME_WARPS[THREE.MathUtils.clamp(i, 0, TIME_WARPS.length - 1)];
    updateHud();
    return;
  }
  const autopilot = e.code === 'Digit5' || e.code === 'Numpad5' ? 'stop' : AUTOPILOT_KEYS.get(e.key);
  if (autopilot) {
    e.preventDefault();
    if (!paused) ship.autopilot = autopilot;
    return;
  }
  if (!CONTROL_KEYS.has(e.key)) return;
  e.preventDefault();
  // Held through a pause, a key does nothing until the pause ends.
  held.add(e.key);
});
window.addEventListener('keyup', (e) => held.delete(e.key));
window.addEventListener('blur', () => held.clear());

const axis = (plus: string, minus: string) => (held.has(plus) ? 1 : 0) - (held.has(minus) ? 1 : 0);
/**
 * What the reactor powers, the engine or the lasers, never both: with both keys held, the one
 * pressed first (a Set keeps the order), until it is released.
 */
function powered(): 'engine' | 'lasers' | null {
  for (const key of held) {
    if (key === ' ') return 'engine';
    if (key === 'Enter') return 'lasers';
  }
  return null;
}
function readInput(): ShipInput {
  return {
    pitch: axis('ArrowUp', 'ArrowDown'),
    yaw: axis('ArrowLeft', 'ArrowRight'),
    roll: axis('PageUp', 'PageDown'),
    thrust: powered() === 'engine',
    translate: axis('Insert', 'Delete'),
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
  orientBodies();
  camera.quaternion.copy(ship.orientation);
  for (const monitor of monitors) monitor.camera.quaternion.multiplyQuaternions(ship.orientation, monitor.turn);
}

/**
 * Every planet and moon is tidally locked: it turns once per orbit, keeping its +x axis towards
 * what it orbits (a planet the star(s)' centre of mass, a moon its planet), with its +y axis, the
 * spin axis, along the orbit's normal. The orientation follows the actual motion, so a body that
 * strays from a circle librates as real ones do.
 */
const starIndices = bodies.flatMap((b, i) => (b.kind === 'star' ? [i] : []));
const starMass = starIndices.reduce((sum, i) => sum + bodies[i].mass, 0);
const lockX = new THREE.Vector3(), lockY = new THREE.Vector3(), lockZ = new THREE.Vector3();
const lockBasis = new THREE.Matrix4();

function orientBodies(): void {
  const pos = ephemeris.positions, vel = ephemeris.velocity, now = ephemeris.offset(0);
  // The stars' centre of mass, position and velocity.
  const stars = [0, 0, 0, 0, 0, 0];
  for (const i of starIndices) {
    const f = bodies[i].mass / starMass;
    for (let k = 0; k < 3; k++) {
      stars[k] += f * pos[now + 3 * i + k];
      stars[3 + k] += f * vel[3 * i + k];
    }
  }
  for (let i = 0; i < bodies.length; i++) {
    const { kind, parent } = bodies[i];
    if (kind === 'star') continue;
    const p = now + 3 * i, v = 3 * i;
    // The body's position and velocity relative to what it orbits.
    let rx, ry, rz, vx, vy, vz;
    if (parent === null) {
      rx = pos[p] - stars[0]; ry = pos[p + 1] - stars[1]; rz = pos[p + 2] - stars[2];
      vx = vel[v] - stars[3]; vy = vel[v + 1] - stars[4]; vz = vel[v + 2] - stars[5];
    } else {
      const q = now + 3 * parent, w = 3 * parent;
      rx = pos[p] - pos[q]; ry = pos[p + 1] - pos[q + 1]; rz = pos[p + 2] - pos[q + 2];
      vx = vel[v] - vel[w]; vy = vel[v + 1] - vel[w + 1]; vz = vel[v + 2] - vel[w + 2];
    }
    lockX.set(-rx, -ry, -rz).normalize();
    // r × v is perpendicular to r, so the axes come out orthogonal.
    lockY.set(ry * vz - rz * vy, rz * vx - rx * vz, rx * vy - ry * vx).normalize();
    lockZ.crossVectors(lockX, lockY);
    meshes[i].quaternion.setFromRotationMatrix(lockBasis.makeBasis(lockX, lockY, lockZ));
  }
}

/** Size one pixel covers, per unit of distance, in a view fov degrees high drawn heightPixels high. */
const worldPerPixelPerDistance = (fov: number, heightPixels: number) =>
  (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2))) / heightPixels;

/**
 * Scales the bodies (see MIN_PIXEL_RADIUS), the paths' arrowheads and the guidance markers for a
 * view drawn heightPixels high, and turns the selection ring to face it.
 */
function fitMeshes(view: THREE.PerspectiveCamera, heightPixels: number): void {
  const perPixel = worldPerPixelPerDistance(view.fov, heightPixels);
  for (const path of paths) path.fitArrow(perPixel);
  aimMarker.scale.setScalar(AIM_PIXELS * perPixel);
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const minRadius = MIN_PIXEL_RADIUS[bodies[i].kind] * perPixel * mesh.position.length();
    mesh.scale.setScalar(Math.max(bodies[i].radius, minRadius));
  }
  if (selected !== null) {
    const mesh = meshes[selected];
    selectionRing.scale.setScalar(mesh.scale.x + RING_GAP_PIXELS * perPixel * mesh.position.length());
    selectionRing.quaternion.copy(view.quaternion);
  }
}

/** Draws the cockpit view over the whole window, then every monitor over its part of it. */
function render(): void {
  const W = window.innerWidth, H = window.innerHeight;
  fitMeshes(camera, H);
  renderer.setViewport(0, 0, W, H);
  renderer.setScissor(0, 0, W, H);
  renderer.render(scene, camera);
  for (const { camera: monitorCamera, rect } of monitors) {
    // WebGL counts y from the bottom.
    const y = H - rect.top - rect.height;
    fitMeshes(monitorCamera, rect.height);
    renderer.setViewport(rect.left, y, rect.width, rect.height);
    renderer.setScissor(rect.left, y, rect.width, rect.height);
    renderer.render(scene, monitorCamera);
  }
  if (portrait) {
    const rect = portraitFrame.getBoundingClientRect();
    const y = H - rect.bottom;
    renderer.setViewport(rect.left, y, rect.width, rect.height);
    renderer.setScissor(rect.left, y, rect.width, rect.height);
    renderer.render(portraitScene, portraitCamera);
  }
}

/**
 * Choosing a body to fly to: a click on it, or near it, in the cockpit view or a monitor, or on
 * its label. Esc drops it (a stray click on empty space does not).
 */
let selected: number | null = null;

function select(i: number | null): void {
  if (i === selected) return;
  if (selected !== null) labels[selected].el.classList.remove('selected');
  selected = i;
  guidance.select(i);
  selectionRing.visible = i !== null;
  if (i !== null) labels[i].el.classList.add('selected');
  showPortrait(i);
  updateGuide();
  updateHud();
  panelFrame = 0;
  updatePanel();
}

/** The body drawn at (clientX, clientY), if any: the one whose disc is closest, nearer first. */
function pickBody(clientX: number, clientY: number): number | null {
  const inside = (r: Rect) =>
    clientX >= r.left && clientX < r.left + r.width && clientY >= r.top && clientY < r.top + r.height;
  const monitor = monitors.find((m) => inside(m.rect));
  const view = monitor ? monitor.camera : camera;
  const rect = monitor ? monitor.rect : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  view.updateMatrixWorld();
  const perPixel = worldPerPixelPerDistance(view.fov, rect.height);
  let best: number | null = null, bestGap = Infinity, bestDistance = Infinity;
  for (let i = 0; i < bodies.length; i++) {
    projected.copy(meshes[i].position).applyMatrix4(view.matrixWorldInverse);
    if (projected.z >= 0) continue;
    projected.applyMatrix4(view.projectionMatrix);
    const x = rect.left + ((projected.x + 1) / 2) * rect.width;
    const y = rect.top + ((1 - projected.y) / 2) * rect.height;
    const d = meshes[i].position.length();
    const r = Math.max(MIN_PIXEL_RADIUS[bodies[i].kind], bodies[i].radius / (perPixel * d));
    const gap = Math.max(0, Math.hypot(x - clientX, y - clientY) - r);
    if (gap > PICK_PIXELS) continue;
    if (gap < bestGap || (gap === bestGap && d < bestDistance)) {
      best = i; bestGap = gap; bestDistance = d;
    }
  }
  return best;
}

renderer.domElement.addEventListener('click', (e) => {
  const i = pickBody(e.clientX, e.clientY);
  if (i !== null) select(i);
});

/**
 * The portrait of the selected body in the panel: the body itself, with its surface and rings,
 * drawn on its own, seen from three quarters of the way round from its star(s), which light it
 * from its +x side as they do in the sky.
 */
const portraitScene = new THREE.Scene();
portraitScene.add(new THREE.AmbientLight(0xffffff, 0.08));
// As many lights of the same kind as in the main scene, so the materials are shared unchanged.
for (const i of starIndices) {
  const light = starLight(bodies[i]);
  light.position.set(1000, 0, 0);
  portraitScene.add(light);
}
const portraitCamera = new THREE.PerspectiveCamera(PORTRAIT_FOV, 1, 0.01, 100);
const PORTRAIT_VIEW = new THREE.Vector3(Math.cos(0.9), 0.35, Math.sin(0.9)).normalize();
const targetPanel = document.getElementById('target')!;
const portraitFrame = targetPanel.querySelector<HTMLDivElement>('.portrait')!;
const panelInfo = targetPanel.querySelector<HTMLPreElement>('.info')!;
let portrait: THREE.Mesh | null = null;

function showPortrait(i: number | null): void {
  if (portrait) portraitScene.remove(portrait);
  portrait = null;
  targetPanel.style.display = i === null ? 'none' : '';
  if (i === null) return;
  portrait = new THREE.Mesh(sphere, meshes[i].material);
  let extent = 1;
  for (const child of meshes[i].children) {
    if (!(child instanceof THREE.Mesh)) continue;
    portrait.add(child.clone());
    child.geometry.computeBoundingSphere();
    extent = Math.max(extent, child.geometry.boundingSphere!.radius * child.scale.x);
  }
  portraitScene.add(portrait);
  const distance = (1.05 * extent) / Math.sin(THREE.MathUtils.degToRad(PORTRAIT_FOV / 2));
  portraitCamera.position.copy(PORTRAIT_VIEW).multiplyScalar(distance);
  portraitCamera.lookAt(0, 0, 0);
}

/** Real time, at the current time speed, that t simulated years take: "1 h 02 min", "3 min 07 s". */
function formatDuration(years: number): string {
  const seconds = ((years / system.dt) * STEP_SECONDS) / timeWarp;
  if (!Number.isFinite(seconds)) return '∞';
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const s = Math.floor(seconds % 60).toString().padStart(2, '0');
  const m = Math.floor(seconds / 60) % 60, h = Math.floor(seconds / 3600);
  return h > 0 ? `${h} h ${m.toString().padStart(2, '0')} min` : `${m} min ${s} s`;
}

/** Orbital period of a body around what it orbits, from its current motion; null if none. */
function orbit(i: number): { period: number; around: string } | null {
  const body = bodies[i], pos = ephemeris.positions, vel = ephemeris.velocity, now = ephemeris.offset(0);
  let around: string, mu: number;
  const r = [0, 0, 0], v = [0, 0, 0];
  if (body.kind === 'moon') {
    const p = body.parent!;
    around = bodies[p].name;
    mu = G * (bodies[p].mass + body.mass);
    for (let k = 0; k < 3; k++) {
      r[k] = pos[now + 3 * i + k] - pos[now + 3 * p + k];
      v[k] = vel[3 * i + k] - vel[3 * p + k];
    }
  } else if (body.kind === 'planet' || starIndices.length > 1) {
    // A planet around the stars' centre of mass; a star of a binary around the other star.
    const others = body.kind === 'star' ? starIndices.filter((j) => j !== i) : starIndices;
    const mass = others.reduce((sum, j) => sum + bodies[j].mass, 0);
    around = others.map((j) => bodies[j].name).join(' and ');
    mu = G * (mass + body.mass);
    for (let k = 0; k < 3; k++) {
      let cp = 0, cv = 0;
      for (const j of others) {
        cp += (bodies[j].mass / mass) * pos[now + 3 * j + k];
        cv += (bodies[j].mass / mass) * vel[3 * j + k];
      }
      r[k] = pos[now + 3 * i + k] - cp;
      v[k] = vel[3 * i + k] - cv;
    }
  } else {
    return null;
  }
  const energy = (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) / 2 - mu / Math.hypot(r[0], r[1], r[2]);
  if (energy >= 0) return null;
  const a = -mu / (2 * energy);
  return { period: 2 * Math.PI * Math.sqrt(a ** 3 / mu), around };
}

const formatMass = (kind: Kind, mass: number) =>
  kind === 'star' ? `${mass.toFixed(3)} M☉` : `${(mass / EARTH_MASS).toPrecision(3)} M⊕ (Earth = 1)`;

let panelFrame = 0;
const mainAxis = new THREE.Vector3();

/** The selected body's portrait caption: what it is, its numbers, and how to get to it. */
function updatePanel(): void {
  if (selected === null || panelFrame++ % LABEL_TEXT_EVERY !== 0) return;
  const i = selected, body = bodies[i];
  const kind = body.kind === 'moon'
    ? `moon of ${bodies[body.parent!].name}`
    : body.kind === 'planet' ? (isGiant(body) ? 'gas giant' : 'rocky planet') : 'star';
  const gravity = (G * body.mass) / body.radius ** 2;
  const v1 = Math.sqrt((G * body.mass) / body.radius) * KM_S_PER_AU_YEAR;
  const pos = ephemeris.positions, now = ephemeris.offset(0), vel = ephemeris.velocity;
  // The ship's position and velocity relative to the body, and its orbit around the body, were
  // the body alone (the two-body problem).
  const r = [0, 1, 2].map((k) => ship.pos[k] - pos[now + 3 * i + k]);
  const v = [0, 1, 2].map((k) => ship.vel[k] - vel[3 * i + k]);
  const altitude = Math.hypot(r[0], r[1], r[2]) - body.radius;
  const rel = Math.hypot(v[0], v[1], v[2]) * KM_S_PER_AU_YEAR;
  const { periapsis, apoapsis } = apsides(G * body.mass, r[0], r[1], r[2], v[0], v[1], v[2]);
  const moons = bodies.filter((b) => b.parent === i).length;
  const orbiting = orbit(i);
  const warp = timeWarp > 1 ? ` at x${timeWarp}` : '';
  const lines = [
    `<b class="${body.kind}">${body.name}</b>  ${kind}`,
    `mass     ${formatMass(body.kind, body.mass)}`,
    `radius   ${formatDistance(body.radius)}`,
    `gravity  ${(gravity * M_S2_PER_AU_YEAR2).toPrecision(3)} m/s² (${((gravity * M_S2_PER_AU_YEAR2) / STANDARD_GRAVITY).toPrecision(2)} g)`,
    `temp     ${Math.round(body.temperature)} K`,
    `v1 / v2  ${formatSpeed(v1)} / ${formatSpeed(v1 * Math.SQRT2)} km/s`,
  ];
  if (orbiting) lines.push(`orbit    ${formatDuration(orbiting.period)}${warp} around ${orbiting.around}`);
  if (body.kind === 'planet') lines.push(`moons    ${moons}`);
  lines.push(
    `altitude ${formatDistance(Math.max(0, altitude))}`,
    `rel      ${formatSpeed(rel)} km/s`,
    `peri     ${formatDistance(Math.max(0, periapsis - body.radius))} up${periapsis < body.radius ? ' <span class="warn">(impact)</span>' : ''}`,
    `apo      ${apoapsis === Infinity ? '∞ (escape)' : `${formatDistance(apoapsis - body.radius)} up`}`,
    '',
  );
  if (!crashed) {
    const { orbits } = guidance;
    if (tooHeavy(body, ship.thrust)) {
      lines.push(
        `<span class="warn">cannot orbit it low: your engine is too</span>`,
        `<span class="warn">weak against its gravity</span>`,
      );
    } else if (guidance.status === 'ok' || guidance.status === 'brake') {
      const angle = offAim();
      if (guidance.status === 'brake') {
        lines.push(`<span class="warn">no path yet, too fast: brake</span>`);
      } else {
        const goal = guidance.phase === 'orbit' ? 'next burn done'
          : orbits ? `near ${body.name}, to go into orbit,` : `at rest near ${body.name}`;
        lines.push(`<span class="guide">${goal} in ${formatDuration(guidance.time)}${warp}</span>`);
        if (guidance.late) lines.push(`<span class="warn">behind the plan: keep the engine on</span>`);
      }
      const change = Number.isFinite(guidance.change) ? ` in ${formatDuration(guidance.change)}${warp}` : '';
      if (engineOn()) {
        lines.push(`<span class="fire">▲ ENGINE ON: hold Space</span>${change && `, off${change}`}`);
      } else {
        lines.push(angle > ALIGNED_DEGREES
          ? `<span class="turn">turn ${angle.toFixed(0)}° to the yellow marker, engine off</span>`
          : `<span class="turn">engine off, keep on the yellow marker</span>`);
        if (!guidance.fire && change) lines.push(`engine on${change}`);
      }
    } else if (guidance.status === 'arrived') {
      lines.push(orbits
        ? `<span class="guide">arrived: you are in orbit</span>`
        : `<span class="guide">arrived: it is too light to orbit by hand</span>`);
    } else {
      lines.push('searching for a path…');
    }
  }
  panelInfo.innerHTML = lines.join('\n');
}

// timeWarp integration steps per rendered frame, until the ship crashes; then time stops. Every
// step is the same as at x1, so speeding time up changes nothing but how fast it passes. A pause
// takes no steps, but the view, labels and guidance still follow clicks.
renderer.setAnimationLoop(() => {
  if (!crashed) {
    const input = readInput();
    const steps = paused ? 0 : timeWarp;
    for (let n = 0; n < steps && !crashed; n++) {
      relativePositions(beforeStep);
      ship.computeGravity(ephemeris);
      ship.step(input, system.dt);
      ephemeris.advance();
      const collision = findCollision();
      if (collision) crash(collision);
    }
    if (lasers.update(!paused && !crashed && powered() === 'lasers', STEP_SECONDS)) sound.laser();
    if (paused) {
      sound.update(false, 0);
    } else if (!crashed) {
      const { pitch, yaw, roll } = ship.fired;
      sound.update(input.thrust, Math.abs(pitch) + Math.abs(yaw) + Math.abs(roll) + Math.abs(input.translate));
    }
    updateMeshes();
    updateBodyPaths();
    if (!crashed) {
      updateShipPath(coastPath, coastPredictor, 0);
      updateShipPath(burnPath, burnPredictor, ship.thrust);
      const { x, y, z } = ship.mainAxis(mainAxis);
      guidance.update(ephemeris.step, ship, [x, y, z]);
      updateGuide();
    }
    updateWarning(input.thrust);
    updateHud();
  }
  if (selected !== null) selectionRing.position.copy(meshes[selected].position);
  render();
  updateLabels();
  updatePanel();
});
