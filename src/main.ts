import * as THREE from 'three';
import { generateSystem, isGiant, type Body, type Kind } from './generate';
import { hitTime } from './collision';
import { Ephemeris } from './ephemeris';
import { apsides, G, NBody } from './physics';
import { Ship, type Autopilot, type ShipInput } from './ship';
import { planetRings } from './rings';
import { Lasers } from './lasers';
import { EngineSound } from './sound';
import { PATH_CAPACITY } from './guidance';
import { engineAcceleration, pushAcceleration, STEP_SECONDS, tooHeavy } from './reach';
import { fitSky, starrySky } from './sky';
import { surfaceMaterial } from './surface';
import { aimLasers, Detector, Explosion, impactSprite, inTheWay } from './base';
import { BaseLasers } from './baseLasers';
import type { AlienBase } from './baseDamage';
import { createBases } from './baseDesigns';
import { Path, SAMPLE_STEPS, sampleCapacity, sampleStep, type PathStyle } from './trajectory';
import { deleteGame, loadGame, savedGames, saveGame, seededRandom, takeLoadedGame, type SaveEntry } from './save';
import type { Setup } from './worker';
import { GuidanceClient, PathPredictor } from './workers';
import terminalFont from './fonts/VT323-Regular.woff?inline';

// The font is inlined in the bundle, so that it also loads when the page is opened from disk.
const vt323 = new FontFace('VT323', `url(${terminalFont})`);
document.fonts.add(vt323);
vt323.load().catch((error) => console.error('The terminal font did not load:', error));

/** Bodies far from the camera are drawn no smaller than this many pixels in radius. */
const MIN_PIXEL_RADIUS: Record<Kind, number> = { star: 4, planet: 2.5, moon: 1.5, base: 1.5 };
/** The ship starts at rest this many outermost-planet distances from the barycentre. */
const START_DISTANCE = 2;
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
const LABEL_CHAR_WIDTH = 6.4;
const LABEL_LINE_HEIGHT = 14;
/** Label numbers are rewritten once per this many seconds, so they can be read. */
const TEXT_SECONDS = 0.1;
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
/** Time speeds: integration steps taken per STEP_SECONDS of real time. */
const TIME_WARPS = [1, 2, 4, 8];
/** A frame counts as no longer than this, seconds: after a hitch or in a background tab the game does not jump ahead. */
const MAX_FRAME_SECONDS = 0.1;
/** A click within this many pixels of a body's disc picks it. */
const PICK_PIXELS = 10;
/** Size of the burn-direction marker, and the gap between a selected body's disc and its ring, pixels. */
const AIM_PIXELS = 26;
const RING_GAP_PIXELS = 6;
/** The crosshair's size, pixels, as in index.html: the background is measured over this square. */
const CROSSHAIR_PIXELS = 24;
/** The crosshair turns black over a background brighter than the second, and light again below the first, 0..1. */
const CROSSHAIR_BRIGHTNESS = [0.45, 0.55];
/** Seconds between the measurements: reading the picture back makes the GPU finish it first. */
const CROSSHAIR_SECONDS = 0.1;
/** The colour of the planned path, and of the marker when it is time to fire along it. */
const GUIDE_COLOR = 0x7dff9a;
/** The marker's colour when the ship is only to be turned there, the engine off, for the next burn. */
const TURN_COLOR = 0xffd84a;
const GUIDE_NEAR = 1;
const GUIDE_FAR = 0.3;
/** With the main axis this close to the burn direction, in degrees, the engine should fire. */
const ALIGNED_DEGREES = 5;
/** The time the whole bar at the top stands for, seconds at the natural time speed, x1. */
const BAR_SECONDS = 10;
/** The detector's circle can be seen up to this fraction of its radius; its label begins there. */
const CIRCLE_VISIBLE = 0.8;
/** An alien base is shown instead of the detector's circle, and its label and caption detail the relative speed, only this close to it, AU. */
const BASE_SIGHT = 1_000_000 / KM_PER_AU;
/** Closer than this a base sees the ship even if neither its main engine nor its lasers work, AU. */
const BASE_CLOSE_SIGHT = 1000 / KM_PER_AU;
/** Vertical field of view of the portrait of the selected body, degrees. */
const PORTRAIT_FOV = 30;
const EARTH_MASS = 3.00349e-6;
const M_S2_PER_AU_YEAR2 = (KM_PER_AU * 1000) / (365.25 * 86400) ** 2;
const STANDARD_GRAVITY = 9.80665;
/** How long a notice stays, seconds. */
const NOTICE_SECONDS = 4;

/** Tells when something done only every so many seconds of real time is due, however fast the frames come. */
class Timer {
  private readonly seconds: number;
  private last = -Infinity;

  constructor(seconds: number) {
    this.seconds = seconds;
  }

  /** Whether it is due; if so, the next time is that much later. */
  due(): boolean {
    const now = performance.now() / 1000;
    if (now - this.last < this.seconds) return false;
    this.last = now;
    return true;
  }

  /** Makes it due at once. */
  reset(): void {
    this.last = -Infinity;
  }
}

/** The saved game to go on with, or null to start a new one. */
const loaded = takeLoadedGame();
const system = loaded?.system ?? generateSystem();
/** Their pos and vel are those at the start of the game: the ephemeris knows where they are now. */
const { bodies } = system;
/** The bodies as they are when the page loads: a loaded game goes on from there. */
const bodiesNow: Body[] = !loaded ? bodies : bodies.map((b, i) => {
  const at = (all: number[]): [number, number, number] => [all[3 * i], all[3 * i + 1], all[3 * i + 2]];
  return { ...b, pos: at(loaded.pos), vel: at(loaded.vel) };
});
/** The random looks of the bodies and designs of the bases come from this seed, so that a loaded game has the same. */
const seed = loaded?.seed ?? Math.floor(Math.random() * 2 ** 32);
const looks = seededRandom(seed);
/** Makes the sky's seed differ from that of the looks: with its own numbers it leaves the looks of older saved games as they were. */
const SKY_SEED = 0x5afe5717;
// The simulation runs PREDICTION_SECONDS ahead; the ephemeris holds the bodies' positions until then.
const ephemeris = new Ephemeris(
  NBody.of(bodiesNow),
  system.dt,
  Math.round(PREDICTION_SECONDS / STEP_SECONDS),
);

// The ship starts at rest outside the system, a little above the planets' plane, facing the
// barycentre (the origin).
const shipThrust = engineAcceleration(system.starMass, system.innermostPlanetDistance);
const ship = new Ship(shipThrust, pushAcceleration(shipThrust, system.dt), STEP_SECONDS);
const start = new THREE.Vector3(0, 0.3, 1)
  .normalize()
  .multiplyScalar(START_DISTANCE * system.outermostPlanetDistance);
ship.pos.set([start.x, start.y, start.z]);
ship.orientation.setFromRotationMatrix(
  new THREE.Matrix4().lookAt(start, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)),
);

if (loaded) ship.restore(loaded.ship);

// The heavy calculations, in web workers.
const setup: Setup = {
  type: 'setup',
  bodies: bodiesNow,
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

/**
 * The logarithmic depth buffer stores log2(1 + distance), which hardly changes below a distance of 1:
 * here 1 AU, so that a whole alien base would share one depth step. Multiplying the distances by this,
 * in every material's shader, keeps the depth precise from the near plane to the far one.
 */
const DEPTH_SCALE = 1e8;
const CAMERA_NEAR = 1e-7;
const CAMERA_FAR = 1e4;
function patchChunk(name: 'logdepthbuf_vertex' | 'logdepthbuf_fragment', from: string, to: string): void {
  if (!THREE.ShaderChunk[name].includes(from)) throw new Error(`three.js has changed its ${name}`);
  THREE.ShaderChunk[name] = THREE.ShaderChunk[name].replace(from, to);
}
patchChunk('logdepthbuf_vertex', '1.0 + gl_Position.w', `1.0 + gl_Position.w * ${DEPTH_SCALE.toFixed(1)}`);
// three.js divides by log2(1 + far); this makes it log2(1 + far * DEPTH_SCALE).
patchChunk('logdepthbuf_fragment', 'logDepthBufFC * 0.5',
  `logDepthBufFC * ${(0.5 * Math.log2(1 + CAMERA_FAR) / Math.log2(1 + CAMERA_FAR * DEPTH_SCALE)).toFixed(9)}`);

// Rendering. The camera is the ship's cockpit, looking along the main axis.
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setScissorTest(true);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(COCKPIT_FOV, window.innerWidth / window.innerHeight, CAMERA_NEAR, CAMERA_FAR);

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

const sky = starrySky(seededRandom((seed ^ SKY_SEED) >>> 0));
scene.add(sky);
scene.add(new THREE.AmbientLight(0xffffff, 0.08));
// Fine enough that the horizon stays round with the ship close above a surface.
const sphere = new THREE.SphereGeometry(1, 128, 64);
/** A star's light: only tinted with its colour, or planets of other colours would look black. */
const starLight = (star: Body) =>
  new THREE.PointLight(new THREE.Color(star.color).lerp(new THREE.Color(0xffffff), 0.7), 3.3, 0, 0);
const baseIndices = bodies.flatMap((b, i) => (b.kind === 'base' ? [i] : []));
const alienBases = createBases(baseIndices.length, looks).map(({ name, alien }, k) => {
  bodies[baseIndices[k]].name = name;
  return alien;
});
const meshes = bodies.map((b, i) => {
  const mesh = b.kind === 'base' ? alienBases[baseIndices.indexOf(i)].mesh : new THREE.Mesh(sphere, surfaceMaterial(b, looks));
  if (b.kind === 'star') mesh.add(starLight(b));
  const rings = planetRings(bodies, i, looks);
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

/**
 * The alien bases. Far off, the detector's circle shows roughly where a base's signal comes from, while no
 * body is in the way. Within BASE_SIGHT the circle goes and the base is located: drawn, labelled and open to selection. Behind
 * another body nothing shows where it is. If it is selected, the guidance goes on to its orbit all the same, which
 * is known by then; only beyond BASE_SIGHT that is lost, too.
 */
interface BaseState {
  /** Its index in the bodies. */
  index: number;
  alien: AlienBase;
  detector: Detector;
  lasers: BaseLasers;
  /** The body it is hidden behind, its index in the bodies, or -1. */
  behind: number;
  signal: boolean;
  located: boolean;
  /** Whether it sees the ship, and so starts firing at it: while the ship's main engine or lasers work, or within BASE_CLOSE_SIGHT. */
  sees: boolean;
  destroyed: boolean;
}
const bases: BaseState[] = baseIndices.map((index, k) => {
  const detector = new Detector(start.length());
  const lasers = new BaseLasers(alienBases[k].guns, bodies[index].radius);
  scene.add(detector.mesh, lasers.group);
  const damage = loaded?.bases[k];
  if (damage) alienBases[k].restore(damage);
  return { index, alien: alienBases[k], detector, lasers, behind: -1, signal: false, located: false, sees: false, destroyed: damage?.destroyed ?? false };
});
/** The base at an index of the bodies; undefined for other bodies. */
const baseAt = (i: number): BaseState | undefined => bases[baseIndices.indexOf(i)];
/** Whether a body can be seen, picked and hit; a base only once located, and not once destroyed. */
const isShown = (i: number) => baseAt(i)?.located ?? true;
const isDestroyed = (i: number) => baseAt(i)?.destroyed ?? false;
const allDestroyed = () => bases.every((base) => base.destroyed);
let pathsShown = true;
const explosion = new Explosion();
scene.add(explosion.group, explosion.light);
/** The base that is blowing up, or did last. */
let exploding: BaseState | null = null;
/** The flash where a pulse of the lasers hits a base. */
const impact = impactSprite();
/** The last hit: seconds since then, the base, where on it, relative to its centre, and how large the flash is. */
const IMPACT_SECONDS = 0.45;
let impactAge = Infinity, impactBase = 0, impactSize = 0;
const impactAt = new THREE.Vector3();
scene.add(impact);
const victory = document.getElementById('victory')!;

const baseTurn = new THREE.Quaternion();
/** What the bases do in a step, seconds of real time long: which are located, see the ship and fire at it. */
function updateBases(seconds: number, glowing: boolean): void {
  const pos = ephemeris.positions, now = ephemeris.offset(0);
  for (const base of bases) {
    const { index } = base, p = now + 3 * index;
    const at = new THREE.Vector3(pos[p] - ship.pos[0], pos[p + 1] - ship.pos[1], pos[p + 2] - ship.pos[2]), d = at.length();
    base.behind = inTheWay(bodies, index, ship.pos, pos, now);
    base.signal = !base.destroyed && base.behind < 0;
    if (selected === index && d >= BASE_SIGHT) select(null);
    base.located = base.signal && d < BASE_SIGHT;
    base.sees = (glowing || d < BASE_CLOSE_SIGHT) && !ended && base.located;
    orient(index, pos, now, baseTurn);
    const shot = base.lasers.update(at, baseTurn, base.located && !ended, base.sees, seconds);
    if (shot) sound.laser(true);
    if (shot === 'hit') lose(`You were shot down by ${bodies[index].name}.`);
  }
}

/** Shows the bases and what happens to them. Call every frame, seconds long, once the meshes are in place. */
function drawBases(seconds: number): void {
  impactAge += seconds;
  impact.visible = impactAge < IMPACT_SECONDS;
  if (impact.visible) {
    impact.position.copy(meshes[impactBase].position).add(impactAt);
    impact.scale.setScalar(impactSize * (1 - impactAge / IMPACT_SECONDS));
  }
  for (const base of bases) {
    const { index, alien, detector } = base;
    const at = meshes[index].position;
    if (selected === index) selectionRing.visible = base.located;
    // Once it is destroyed, its parts fly off through the explosion.
    meshes[index].visible = base.located || (base === exploding && !explosion.over);
    bodyPaths[index].visible = pathsShown && base.located;
    detector.update(base.signal && !base.located ? at : null, bodies[index].radius, seconds);
    alien.update(seconds);
    base.lasers.draw(at, seconds);
  }
  if (!exploding) return;
  explosion.update(meshes[exploding.index].position, seconds);
  if (allDestroyed() && explosion.over) win();
}

const toBase = new THREE.Vector3();
const toBaseFrame = new THREE.Quaternion();
/**
 * One pulse of the lasers: it cracks or breaks out what it hits of the nearest base, or, the second time it gets
 * through to the energy centre, blows the whole base up.
 */
function shootBases(): void {
  const pos = ephemeris.positions, now = ephemeris.offset(0), axis = ship.mainAxis(mainAxis);
  let target: BaseState | null = null, aim: ReturnType<typeof aimLasers> = null, nearest = Infinity;
  for (const base of bases) {
    if (base.destroyed) continue;
    const p = now + 3 * base.index;
    toBase.set(pos[p] - ship.pos[0], pos[p + 1] - ship.pos[1], pos[p + 2] - ship.pos[2]);
    const d = toBase.length();
    if (d >= nearest) continue;
    const found = aimLasers(axis, toBase, bodies[base.index].radius);
    if (!found || inTheWay(bodies, base.index, ship.pos, pos, now) >= 0) continue;
    target = base; aim = found; nearest = d;
  }
  if (!target || !aim) return;
  const { index, alien } = target, { radius } = bodies[index], p = now + 3 * index;
  toBase.set(pos[p] - ship.pos[0], pos[p + 1] - ship.pos[1], pos[p + 2] - ship.pos[2]);
  orient(index, pos, now, toBaseFrame).invert();
  const ray = new THREE.Ray(
    toBase.clone().negate().divideScalar(radius).applyQuaternion(toBaseFrame),
    aim.direction.clone().applyQuaternion(toBaseFrame),
  );
  const hit = alien.shoot(ray, aim.helped);
  if (!hit) return;
  impactAge = 0;
  impactBase = index;
  impactSize = 0.9 * radius;
  impactAt.copy(aim.direction).multiplyScalar(hit.distance * radius).sub(toBase);
  if (hit.broke) sound.explosion(0.35);
  if (!hit.destroyed) return;
  target.destroyed = true;
  exploding = target;
  impactAge = Infinity;
  if (selected === index) select(null);
  alien.blowUp();
  explosion.start(nearest, radius);
  sound.explosion(1.8);
}

/** The pilot destroyed the last base and has seen it blow up: the game ends, won. */
function win(): void {
  ended = true;
  releaseKeys();
  coastPath.visible = burnPath.visible = false;
  updateGuide();
  sound.update(false, 0);
  lasers.update(false, Infinity);
  victory.style.display = '';
  document.getElementById('crosshair')!.style.display = 'none';
}

/** The detector's line in the HUD. */
function baseStatus(): string {
  const left = bases.filter((base) => !base.destroyed);
  if (left.length === 0) return '<span class="done">all alien bases destroyed</span>';
  const firing = left.find((base) => base.lasers.firing);
  if (firing) return `<span class="signal">${bodies[firing.index].name} ${firing.sees ? 'sees you and fires' : 'lost you, still firing'}!</span>`;
  const located = left.find((base) => base.located), signals = left.filter((base) => base.signal).length;
  const hidden = selected === null ? undefined : left.find((base) => base.index === selected && !base.located);
  const seen = hidden
    ? `<span class="signal">${bodies[hidden.index].name} is behind ${bodies[hidden.behind]?.name ?? 'a body'}</span>`
    : located
    ? `<span class="signal">${bodies[located.index].name} located${selected === located.index ? '' : ': click it'}</span>`
    : signals > 0 ? `<span class="signal">${signals} alien signal${signals > 1 ? 's' : ''}, see the red circles</span>` : 'no signal';
  return `${seen}  (${left.length} of ${bases.length} bases left)`;
}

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
/** Whether the maneuvering thrusters should push now. */
const pushOn = () => guidance.push !== 0 && offAim() <= ALIGNED_DEGREES;

/**
 * The bar at the top: the time left until the engine is to be started or stopped, green while it
 * should fire and yellow while it should not. The whole bar is BAR_SECONDS; it stays full while
 * there is more time than that, or the time is not known.
 */
const burnBar = document.getElementById('burn')!;
const burnFill = burnBar.querySelector<HTMLDivElement>('.fill')!;

function updateBurnBar(steering: boolean): void {
  burnBar.style.display = steering ? '' : 'none';
  if (!steering) return;
  burnFill.style.transform = `scaleX(${Math.min(1, naturalSeconds(guidance.change) / BAR_SECONDS)})`;
  burnBar.classList.toggle('on', engineOn() || pushOn());
}

/** What the pilot is to do now, and what comes after that. */
interface Order {
  now: string;
  then: string;
  /** Where that leads, and when, or what is wrong. */
  goal?: string;
  late?: boolean;
  /** on: a key is to be held; stop: one is to be released. */
  look?: 'on' | 'stop';
}

/** What the orders name, by what it does: the pilot has to know the keys. */
const ORDERS = {
  engine: { held: ' ', what: 'main engine' },
  forward: { held: 'Insert', what: 'thrusters forward' },
  backward: { held: 'Delete', what: 'thrusters backward' },
};

function currentOrder(): Order | null {
  if (ended || selected === null) return null;
  const order = nextOrder(selected);
  return order && { goal: goalText(selected), late: guidance.status === 'ok' && guidance.late, ...order };
}

/** Where the guidance leads to, and when the ship is there. */
function goalText(target: number): string | undefined {
  const { name } = bodies[target], base = baseAt(target);
  if (guidance.status === 'evade') return `about to hit ${bodies[guidance.threat]?.name ?? 'a body'}`;
  if (guidance.status === 'brake') return 'no path yet, too fast';
  if (guidance.status !== 'ok') return undefined;
  if (guidance.late) return 'behind the plan: keep the engine on';
  const warp = timeWarp > 1 ? ` at x${timeWarp}` : '';
  const when = Number.isFinite(guidance.time) ? ` in ${formatDuration(guidance.time)}${warp}` : '';
  if (base && !base.located) return `${name} is hidden: going on to its orbit`;
  if (guidance.phase === 'orbit') return `going into orbit around ${name}`;
  if (guidance.phase !== 'approach') return `${guidance.orbits ? `near ${name}, to go into orbit,` : `at rest near ${name}`}${when}`;
  if (when) return `1000 - 2000 km from ${name}${when}`;
  return guidance.change === Infinity ? 'in a safe orbit, waiting for the way to the base' : 'into a safe orbit first';
}

function nextOrder(selected: number): Order | null {
  const body = bodies[selected], base = baseAt(selected);
  if (tooHeavy(body, ship.thrust)) return { now: `CANNOT ORBIT ${body.name}`, then: 'your engine is too weak against its gravity: click another body', look: 'stop' };
  if (guidance.status === 'arrived') {
    if (base) {
      if (!base.located) return { now: `WAIT: ${body.name} IS HIDDEN`, then: 'next: fire when it comes out' };
      return { now: 'FIRE LASERS', then: 'aim at the glowing energy centre: two hits on one spot open a layer', look: 'on' };
    }
    // Only what can be seen from here counts.
    const seen = bases.filter((b) => b.located);
    const here = seen.find((b) => bodies[b.index].parent === selected);
    if (here) return { now: `${guidance.orbits ? 'IN ORBIT' : 'ARRIVED'}: CLICK ${bodies[here.index].name}`, then: 'next: fly to the base' };
    const near = seen.find((b) => bodies[bodies[b.index].parent!].parent === selected);
    if (near) return { now: `IN ORBIT: CLICK ${bodies[bodies[near.index].parent!].name}`, then: `next: go into orbit around it, ${bodies[near.index].name} is there` };
    const goal = guidance.orbits ? undefined
      : guidance.unstable ? `no low orbit would hold here: ${body.parent === null ? 'the star' : bodies[body.parent].name} pulls too hard`
      : 'no engine of yours is right to orbit it by hand';
    return { now: guidance.orbits ? 'IN ORBIT' : 'ARRIVED', goal, then: 'no base in sight: wait for one to come out, or click a planet in a red circle' };
  }
  if (guidance.status === 'failed') return { now: 'WAIT', then: 'searching for a path' };
  if (guidance.status !== 'ok' && guidance.status !== 'brake' && guidance.status !== 'evade') return null;
  const angle = offAim(), aligned = angle <= ALIGNED_DEGREES;
  const next = guidance.next ? ORDERS[guidance.next] : null;
  const burning = guidance.fire || guidance.push !== 0;
  const seconds = naturalSeconds(guidance.change) / timeWarp;
  const time = Number.isFinite(seconds) ? seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s` : formatDuration(guidance.change) : null;
  // A key held that should not be comes first.
  const wrong = Object.values(ORDERS).find((o) => isHeld(o.held) && !(burning && aligned && o === next));
  const turn = `TURN ${angle.toFixed(0)}° TO THE YELLOW MARKER`;
  if (wrong) return { now: `${wrong.what.toUpperCase()} OFF`, then: aligned ? 'next: keep on the yellow marker' : `next: turn ${angle.toFixed(0)}° to the yellow marker`, look: 'stop' };
  if (burning && next) {
    if (!aligned) return { now: turn, then: `next: ${next.what} at once` };
    return { now: next.what.toUpperCase(), then: time ? `next: off in ${time}` : 'next: off when told', look: 'on' };
  }
  const then = next && time ? `next: ${next.what} in ${time}` : 'next: wait for the plan';
  return { now: aligned ? 'WAIT ON THE YELLOW MARKER' : turn, then };
}

/** The order, under the bar. */
const orderBox = document.getElementById('order')!;
const orderNow = orderBox.querySelector('b')!, orderThen = orderBox.querySelector('.then')!, orderGoal = orderBox.querySelector('.goal')!;
function updateOrder(): void {
  const order = currentOrder();
  orderBox.style.display = order ? '' : 'none';
  if (!order) return;
  orderNow.textContent = order.now;
  orderThen.textContent = order.then;
  orderGoal.textContent = order.goal ?? '';
  orderBox.classList.toggle('late', order.late === true);
  orderBox.classList.toggle('on', order.look === 'on');
  orderBox.classList.toggle('stop', order.look === 'stop');
}

/** Shows the guidance's solution: the marker along the burn direction and the planned path. */
function updateGuide(): void {
  const steering = !ended && (guidance.status === 'ok' || guidance.status === 'brake' || guidance.status === 'evade');
  aimMarker.visible = steering;
  updateBurnBar(steering);
  updateOrder();
  aimMarker.material.color.set(engineOn() || pushOn() ? GUIDE_COLOR : TURN_COLOR);
  // Any distance inside the far plane does: the marker keeps its size and is drawn on top.
  const [dx, dy, dz] = guidance.direction;
  aimMarker.position.set(dx, dy, dz);
  // Braking, evading and the approach to a base have no path to show.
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

/** moved: whether the ship may have moved since the last frame; if not, the path is known already. */
function updateShipPath(path: Path, predictor: PathPredictor, thrust: number, moved: boolean): void {
  const { step } = ephemeris;
  path.update(predictor.read(step, ship, path.positions), step, ephemeris.length);
  if (!moved) return;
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
    `time   ${paused ? '   paused' : `x${timeWarp}`.padStart(9)}      (${helpShown ? 'H closes help' : savesShown ? 'Esc closes the list' : paused ? 'P resumes' : '+ and - change, P pauses'})\n` +
    `detector  ${baseStatus()}\n` +
    `<span class="hint">${selected === null ? 'click a body to fly to it' : 'Esc drops the target'}, H shows help</span>`;
}

/**
 * Labels next to the bodies in the cockpit view: name, radius, distance, first (circular orbit) and second
 * (escape) cosmic velocity at the body's surface, the ship's speed relative to the body, and the
 * periapsis and apoapsis of the ship's orbit around the body alone (the two-body problem).
 * Bodies that pull the ship harder get their label first, to the right of the body or else to its
 * left; a label that would cover one of those, a large disc, a monitor or the HUD is hidden. The
 * alien base comes first and may cover discs: before it is located, the signal's rough distance
 * beside the detector's circle, then its distance and speed.
 */
interface Rect { left: number; top: number; width: number; height: number }
interface Label { el: HTMLDivElement; name: HTMLElement; info: HTMLSpanElement; width: number; height: number; shown: boolean }
const labels: Label[] = bodies.map((b, i) => {
  const el = document.createElement('div');
  el.className = `label ${b.kind}`;
  const name = document.createElement('b');
  name.textContent = b.name;
  const info = document.createElement('span');
  el.append(name, info);
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    // The detector's circle is labelled too, but where in it to fly is not known yet.
    if (isShown(i)) select(i);
  });
  document.body.appendChild(el);
  return { el, name, info, width: 0, height: 0, shown: true };
});

const formatSpeed = (kmS: number) => kmS.toFixed(kmS < 1 ? 3 : kmS < 100 ? 2 : 1);
/** Distance in km, digits grouped by three: 384 400 km. */
const formatDistance = (au: number) =>
  `${Math.round(au * KM_PER_AU).toString().replace(/\B(?=(\d{3})+$)/g, ' ')} km`;

/**
 * The relative speed near the alien base, split into the parts along and across the line to it.
 * r and v: the ship's position and velocity relative to the base, AU and AU/year.
 */
function baseSpeedLines(r: number[], v: number[]): string[] {
  const d = Math.hypot(r[0], r[1], r[2]);
  if (d > BASE_SIGHT) return [];
  const away = (r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) / d;
  const across = Math.sqrt(Math.max(0, v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - away * away));
  return [
    `${away > 0 ? 'receding' : 'closing '} ${formatSpeed(Math.abs(away) * KM_S_PER_AU_YEAR)} km/s`,
    `sideways ${formatSpeed(across * KM_S_PER_AU_YEAR)} km/s`,
  ];
}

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
const labelTimer = new Timer(TEXT_SECONDS);

function updateLabels(): void {
  const W = window.innerWidth, H = window.innerHeight;
  const refreshText = labelTimer.due();
  const occupied: Rect[] = monitors.map((m) => m.rect);
  const hudRect = corner.getBoundingClientRect();
  occupied.push({ left: hudRect.left, top: hudRect.top, width: hudRect.width, height: hudRect.height });
  if (burnBar.style.display !== 'none') occupied.push(burnBar.getBoundingClientRect());
  if (orderBox.style.display !== 'none') occupied.push(orderBox.getBoundingClientRect());
  if (warningShown) occupied.push(warning.getBoundingClientRect());
  const panels = occupied.length;
  camera.updateMatrixWorld();
  const perPixel = worldPerPixelPerDistance(camera.fov, H);
  const vel = ephemeris.velocity;
  const pos = ephemeris.positions, now = ephemeris.offset(0);

  for (let i = 0; i < bodies.length; i++) {
    const d = meshes[i].position.length();
    pull[i] = bodies[i].mass / (d * d);
    screenX[i] = screenY[i] = screenR[i] = NaN;
    // Until the base is located, its label describes the signal, beside the detector's circle.
    const base = baseAt(i), signalOnly = base !== undefined && !base.located;
    if (signalOnly && !base.signal) continue;
    if (base) pull[i] = 1e30 / d; // the labels that matter most
    projected.copy(signalOnly ? base.detector.mesh.position : meshes[i].position).applyMatrix4(camera.matrixWorldInverse);
    if (projected.z >= 0) continue; // behind
    projected.applyMatrix4(camera.projectionMatrix);
    const x = ((projected.x + 1) / 2) * W, y = ((1 - projected.y) / 2) * H;
    if (x < 0 || x > W || y < 0 || y > H) continue;
    if (signalOnly) {
      // The circle is drawn at distance 1; its outer part has dissolved.
      screenX[i] = x; screenY[i] = y; screenR[i] = (CIRCLE_VISIBLE * base.detector.mesh.scale.x) / perPixel;
      continue;
    }
    const r = Math.max(MIN_PIXEL_RADIUS[bodies[i].kind], bodies[i].radius / (perPixel * d));
    screenX[i] = x; screenY[i] = y; screenR[i] = r;
    if (r >= LABEL_BLOCKING_DISC) occupied.push({ left: x - r, top: y - r, width: 2 * r, height: 2 * r });
  }
  // The base's label may cover discs: a base in front of its planet must be seen too.
  const discs = occupied.splice(panels);
  labelOrder.sort((a, b) => pull[b] - pull[a]);

  for (const i of labelOrder) {
    const body = bodies[i], label = labels[i], base = baseAt(i);
    const d = meshes[i].position.length();
    if (refreshText) {
      const v1 = Math.sqrt((G * body.mass) / body.radius) * KM_S_PER_AU_YEAR;
      // The ship's position and velocity relative to the body.
      const p = now + 3 * i;
      const rx = ship.pos[0] - pos[p], ry = ship.pos[1] - pos[p + 1], rz = ship.pos[2] - pos[p + 2];
      const vx = ship.vel[0] - vel[3 * i], vy = ship.vel[1] - vel[3 * i + 1], vz = ship.vel[2] - vel[3 * i + 2];
      const rel = Math.hypot(vx, vy, vz) * KM_S_PER_AU_YEAR;
      const { periapsis, apoapsis } = apsides(G * body.mass, rx, ry, rz, vx, vy, vz);
      const name = base && !base.located ? 'Alien signal' : body.name;
      label.name.textContent = name;
      const lines = base && !base.located ? [
        `dist ~${formatDistance(Number((d * KM_PER_AU).toPrecision(2)) / KM_PER_AU)}`,
      ] : base ? [
        `dist ${formatDistance(d)}`,
        `rel ${formatSpeed(rel)} km/s`,
        ...baseSpeedLines([rx, ry, rz], [vx, vy, vz]),
      ] : [
        `radius ${formatDistance(body.radius)}`,
        `dist ${formatDistance(d)}`,
        `v1 ${formatSpeed(v1)}  v2 ${formatSpeed(v1 * Math.SQRT2)} km/s`,
        `rel ${formatSpeed(rel)} km/s`,
        `peri ${formatDistance(periapsis)}${periapsis < body.radius ? ' (impact)' : ''}`,
        `apo  ${apoapsis === Infinity ? '∞ (escape)' : formatDistance(apoapsis)}`,
      ];
      label.info.textContent = '\n' + lines.join('\n');
      const chars = Math.max(name.length, ...lines.map((l) => l.length));
      label.width = chars * LABEL_CHAR_WIDTH;
      label.height = (lines.length + 1) * LABEL_LINE_HEIGHT;
    }

    let show = false;
    const x = screenX[i], y = screenY[i], r = screenR[i];
    if (!Number.isNaN(x)) {
      // The name line is centred on the body's centre, beside its disc.
      const top = y - LABEL_LINE_HEIGHT / 2;
      const right = x + r + LABEL_GAP, leftOf = x - r - LABEL_GAP - label.width;
      // The base's label covers a disc only when neither side is clear of them.
      const places = [[right, false], [leftOf, false], ...(base ? [[right, true], [leftOf, true]] : [])] as [number, boolean][];
      for (const [left, overDiscs] of places) {
        const rect = { left, top, width: label.width, height: label.height };
        if (left < 0 || left + rect.width > W || top + rect.height > H) continue;
        if (occupied.some((o) => overlaps(o, rect))) continue;
        if (!overDiscs && discs.some((o) => overlaps(o, rect))) continue;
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
    if (isDestroyed(i)) continue;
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
  let impact = ended || allDestroyed() ? null : (engineFiring ? burnPredictor : coastPredictor).impact(ephemeris.step);
  if (impact && isDestroyed(impact.body)) impact = null;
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

/** Whether the game is over, by a crash or a win: time stands still. */
let ended = false;
const gameOver = document.getElementById('gameover')!;

/** Puts the ship on the body's surface where it hit, and ends the game there. */
function crash({ body, at, speed }: Collision): void {
  const p = ephemeris.offset(0) + 3 * body;
  const { radius } = bodies[body];
  const altitude = Math.max(WRECK_ALTITUDE * radius, WRECK_MIN_ALTITUDE_IN_NEAR * camera.near);
  const lift = (radius + altitude) / Math.hypot(...at);
  for (let k = 0; k < 3; k++) {
    ship.pos[k] = ephemeris.positions[p + k] + lift * at[k];
    ship.vel[k] = ephemeris.velocity[3 * body + k];
  }
  lose(`You crashed into ${bodies[body].name} at ${formatSpeed(speed * KM_S_PER_AU_YEAR)} km/s.`);
}

/** The ship is lost: the game ends there, and says why. */
function lose(cause: string): void {
  ended = true;
  ship.angularVelocity.set(0, 0, 0);
  releaseKeys();
  lasers.update(false, Infinity);
  for (const base of bases) base.lasers.hide();
  coastPath.visible = burnPath.visible = false;
  updateGuide();
  sound.crash();
  gameOver.querySelector('.cause')!.textContent = cause;
  gameOver.querySelector<HTMLElement>('.saved')!.style.display = savedGames().length > 0 ? '' : 'none';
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
// direction of motion and End against it, each then letting go. LETTER_KEYS do the same with the left
// hand steering and the right one on the engine and the lasers. M mutes the sounds, T
// hides and shows the bodies' paths. + and - speed time up and slow it down: x1, x2, x4, x8.
// P pauses the game and resumes it. F2 saves it and F9 lists the saved games, which pauses the game too. H shows the help, which pauses the game too, and H or Esc closes it. After a crash or a win, Enter starts a new game in a new star system.
const sound = new EngineSound();
let timeWarp = TIME_WARPS[0];
/** Whether the player paused the game with P. It stays so when the help is closed. */
let pausedByPlayer = false;
let helpShown = false;
/** Whether the list of the saved games is shown. */
let savesShown = false;
/** Whether time stands still, for any of these reasons. */
let paused = false;
const pausedBanner = document.getElementById('paused')!;
const help = document.getElementById('help')!;
const savesBox = document.getElementById('saves')!;
function updatePause(): void {
  paused = pausedByPlayer || helpShown || savesShown;
  pausedBanner.style.display = pausedByPlayer && !helpShown && !savesShown && !ended ? '' : 'none';
  help.style.display = helpShown ? '' : 'none';
  savesBox.style.display = savesShown ? '' : 'none';
  updateHud();
}

const notice = document.getElementById('notice')!;
let noticeTimer = 0;
/** Tells the player something for a few seconds. */
function notify(text: string): void {
  notice.textContent = text;
  notice.style.display = '';
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => (notice.style.display = 'none'), 1000 * NOTICE_SECONDS);
}

function save(): void {
  // Once the last base is hit the game is won, though that is still blowing up.
  if (ended || allDestroyed()) {
    notify('The game is over: nothing to save');
    return;
  }
  const now = ephemeris.offset(0);
  const saved = saveGame({
    system, seed, timeWarp, selected,
    pos: [...ephemeris.positions.subarray(now, now + 3 * bodies.length)],
    vel: [...ephemeris.velocity],
    ship: ship.save(),
    bases: bases.map((base) => base.alien.damage),
  });
  notify(saved ? 'Game saved: F9 lists the saved games' : 'The browser did not let the game be saved');
}

/** The list of the saved games, the one chosen in it, and whether Delete was pressed once on that. */
const savesList = savesBox.querySelector<HTMLElement>('.list')!, savesHint = savesBox.querySelector<HTMLElement>('.hint')!;
let saves: SaveEntry[] = [];
let chosen = 0;
let deleting = false;

function showSaves(shown: boolean): void {
  if (shown) {
    saves = savedGames();
    if (saves.length === 0) {
      notify('No saved games');
      return;
    }
    helpShown = false;
  }
  savesShown = shown;
  updatePause();
  if (shown) chooseSave(0);
}

/** Chooses a game in the list, and draws the list. */
function chooseSave(i: number): void {
  chosen = THREE.MathUtils.clamp(i, 0, saves.length - 1);
  deleting = false;
  savesList.replaceChildren(...saves.map(({ name, basesLeft, bases }, k) => {
    const row = document.createElement('div'), left = document.createElement('span');
    row.classList.toggle('chosen', k === chosen);
    left.textContent = `${basesLeft} of ${bases} bases left`;
    row.append(name, left);
    row.addEventListener('click', () => loadSave(k));
    return row;
  }));
  savesList.children[chosen].scrollIntoView({ block: 'nearest' });
  updateSavesHint();
}

function updateSavesHint(): void {
  savesHint.textContent = deleting ? 'Press Del again to delete this game for good'
    : 'Up and Down choose, Enter or a click loads, Del deletes, Esc closes';
  savesHint.classList.toggle('warn', deleting);
}

function loadSave(i: number): void {
  if (!loadGame(saves[i].key)) notify('This game cannot be loaded');
}

/** A key pressed while the list is shown. */
function savesKey(e: KeyboardEvent): void {
  // The browser's own shortcuts.
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  const key = LETTER_KEYS.get(e.code) ?? e.key;
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    chooseSave(chosen + (key === 'ArrowUp' ? -1 : 1));
  } else if (e.repeat) {
    return;
  } else if (e.key === 'Escape' || e.code === 'F9') {
    showSaves(false);
  } else if (e.key === 'Enter') {
    loadSave(chosen);
  } else if (e.key === 'Delete') {
    if (!deleting) {
      deleting = true;
      updateSavesHint();
      return;
    }
    deleteGame(saves[chosen].key);
    saves.splice(chosen, 1);
    if (saves.length > 0) chooseSave(chosen);
    else showSaves(false);
  }
}

const FASTER_KEYS = new Set(['Equal', 'NumpadAdd']);
const SLOWER_KEYS = new Set(['Minus', 'NumpadSubtract']);
/** The control keys held down: which physical key (its code), and what it does, as in CONTROL_KEYS. */
const held = new Map<string, string>();
/**
 * What the control keys did that no step has taken in yet, in order, with when, milliseconds. Every
 * step takes in what came before its own moment, so the same presses do the same at any frame rate.
 */
type KeyEvent = { time: number; code: string } & (
  { act: 'press'; key: string } | { act: 'release' } | { act: 'autopilot'; autopilot: Autopilot }
);
const keyEvents: KeyEvent[] = [];
/** The keys pressed since the last step. */
const justPressed = new Set<string>();

/** Takes in the key events up to a time. A key is held for a step at least, however short the tap. */
function takeKeys(until: number): void {
  justPressed.clear();
  while (keyEvents.length > 0 && keyEvents[0].time <= until) {
    const event = keyEvents[0], { code } = event;
    if (event.act === 'release') {
      if (justPressed.has(code)) return; // the next step takes in the rest
      held.delete(code);
    } else if (event.act === 'autopilot') {
      ship.autopilot = event.autopilot;
    } else if (!held.has(code)) { // not a repeat
      held.set(code, event.key);
      justPressed.add(code);
    }
    keyEvents.shift();
  }
}

function releaseKeys(): void {
  held.clear();
  keyEvents.length = 0;
}
/** Letters, by their place on the keyboard whatever its layout, and the keys they stand for. */
const LETTER_KEYS = new Map([
  ['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown'], ['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight'],
  ['KeyQ', 'PageUp'], ['KeyE', 'PageDown'], ['KeyR', 'Insert'], ['KeyF', 'Delete'],
  ['KeyZ', 'Home'], ['KeyX', '5'], ['KeyC', 'End'],
  ['KeyK', ' '], ['KeyL', 'Enter'],
]);
const CONTROL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Insert', 'Delete', ' ', 'Enter']);
const AUTOPILOT_KEYS = new Map<string, Autopilot>([['Home', 'prograde'], ['End', 'retrograde']]);
window.addEventListener('keydown', (e) => {
  sound.unlock();
  if (savesShown) {
    savesKey(e);
    return;
  }
  if (e.code === 'KeyM') {
    if (!e.repeat) sound.toggleMute();
    return;
  }
  if (e.code === 'KeyT') {
    if (!e.repeat) {
      pathsShown = !pathsShown;
      bodyPaths.forEach((path, i) => (path.visible = pathsShown && isShown(i)));
      updateBodyPaths();
    }
    return;
  }
  // Not with Ctrl and the like: those are the browser's own shortcuts.
  const helpKey = e.code === 'KeyH' && !e.ctrlKey && !e.metaKey && !e.altKey;
  if (helpKey || (helpShown && e.key === 'Escape')) {
    if (!e.repeat) {
      helpShown = !helpShown;
      updatePause();
    }
    return;
  }
  if (e.code === 'F2' || e.code === 'F9') {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'F2') save();
    else showSaves(true);
    return;
  }
  if (e.key === 'Escape') {
    select(null);
    return;
  }
  if (ended) {
    // Not on repeat: the game may have ended with the lasers firing.
    if (e.key === 'Enter' && !e.repeat) location.reload();
    return;
  }
  if (e.code === 'KeyP') {
    if (!e.repeat && !helpShown) {
      pausedByPlayer = !pausedByPlayer;
      updatePause();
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
  const letter = LETTER_KEYS.get(e.code);
  // Ctrl+R and the like are the browser's.
  if (letter && (e.ctrlKey || e.metaKey || e.altKey)) return;
  const key = letter ?? e.key;
  const autopilot = key === '5' || e.code === 'Digit5' || e.code === 'Numpad5' ? 'stop' : AUTOPILOT_KEYS.get(key);
  if (autopilot) {
    e.preventDefault();
    if (!paused) keyEvents.push({ time: e.timeStamp, code: e.code, act: 'autopilot', autopilot });
    return;
  }
  if (!CONTROL_KEYS.has(key)) return;
  e.preventDefault();
  // Held through a pause, a key does nothing until the pause ends.
  keyEvents.push({ time: e.timeStamp, code: e.code, act: 'press', key });
});
window.addEventListener('keyup', (e) => keyEvents.push({ time: e.timeStamp, code: e.code, act: 'release' }));
window.addEventListener('blur', releaseKeys);

const isHeld = (key: string) => [...held.values()].includes(key);
const axis = (plus: string, minus: string) => (isHeld(plus) ? 1 : 0) - (isHeld(minus) ? 1 : 0);
/**
 * What the reactor powers, the engine or the lasers, never both: with both keys held, the one
 * pressed first (a Map keeps the order), until it is released.
 */
function powered(): 'engine' | 'lasers' | null {
  for (const key of held.values()) {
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

/** Where the bodies are drawn, interleaved x, y, z: at the moment drawn, see updateMeshes. */
const drawn = new Float64Array(3 * bodies.length);
/** From where the ship is drawn to where it is. */
const ahead = new THREE.Vector3();

/**
 * Everything is drawn relative to the ship, which stays at the origin. That keeps the cameras and
 * nearby bodies at small coordinates, where float32 is precise.
 *
 * Frames come at any rate, steps at a fixed one, so what is drawn is the moment behind steps, 0 to 1,
 * before the last one: that moves smoothly. A step moves everything by its new velocity times dt, and
 * turns the ship by its new spin, so going back along those is exact.
 */
function updateMeshes(behind: number): void {
  const pos = ephemeris.positions, vel = ephemeris.velocity;
  const now = ephemeris.offset(0), back = behind * system.dt;
  for (let k = 0; k < drawn.length; k++) drawn[k] = pos[now + k] - back * vel[k];
  ahead.fromArray(ship.vel).multiplyScalar(back);
  const [ox, oy, oz] = [0, 1, 2].map((k) => ship.pos[k] - back * ship.vel[k]);
  for (let i = 0; i < meshes.length; i++) {
    meshes[i].position.set(drawn[3 * i] - ox, drawn[3 * i + 1] - oy, drawn[3 * i + 2] - oz);
  }
  orientBodies();
  // The paths are relative to where the ship is.
  for (const path of paths) path.moveTo(ahead);
  guideLine.position.copy(ahead);
  ship.orientationBefore(behind, camera.quaternion);
  for (const monitor of monitors) monitor.camera.quaternion.multiplyQuaternions(camera.quaternion, monitor.turn);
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
  for (let i = 0; i < bodies.length; i++) {
    if (bodies[i].kind !== 'star') orient(i, drawn, 0, meshes[i].quaternion);
  }
}

/** How a body, not a star, is turned with the bodies at the positions from offset now on, into out. */
function orient(i: number, pos: Float64Array, now: number, out: THREE.Quaternion): THREE.Quaternion {
  const vel = ephemeris.velocity, { parent } = bodies[i];
  // The body's position and velocity relative to what it orbits: its parent, or the stars' centre of mass.
  const r = [0, 0, 0], v = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    r[k] = pos[now + 3 * i + k];
    v[k] = vel[3 * i + k];
    for (const j of parent === null ? starIndices : [parent]) {
      const f = parent === null ? bodies[j].mass / starMass : 1;
      r[k] -= f * pos[now + 3 * j + k];
      v[k] -= f * vel[3 * j + k];
    }
  }
  const [rx, ry, rz] = r, [vx, vy, vz] = v;
  lockX.set(-rx, -ry, -rz).normalize();
  // r × v is perpendicular to r, so the axes come out orthogonal.
  lockY.set(ry * vz - rz * vy, rz * vx - rx * vz, rx * vy - ry * vx).normalize();
  lockZ.crossVectors(lockX, lockY);
  return out.setFromRotationMatrix(lockBasis.makeBasis(lockX, lockY, lockZ));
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

const crosshair = document.getElementById('crosshair')!;
const crosshairTimer = new Timer(CROSSHAIR_SECONDS);
let crosshairPixels = new Uint8Array(0);

/**
 * Makes the crosshair black over a light background. It is to be called right after the cockpit
 * view is drawn: the picture is lost once the frame is shown.
 */
function updateCrosshair(): void {
  if (ended || !crosshairTimer.due()) return;
  const gl = renderer.getContext();
  const size = Math.round(CROSSHAIR_PIXELS * renderer.getPixelRatio());
  const length = 4 * size * size;
  if (crosshairPixels.length !== length) crosshairPixels = new Uint8Array(length);
  const x = Math.round((gl.drawingBufferWidth - size) / 2);
  const y = Math.round((gl.drawingBufferHeight - size) / 2);
  gl.readPixels(x, y, size, size, gl.RGBA, gl.UNSIGNED_BYTE, crosshairPixels);
  let sum = 0;
  for (let k = 0; k < length; k += 4) {
    sum += 0.2126 * crosshairPixels[k] + 0.7152 * crosshairPixels[k + 1] + 0.0722 * crosshairPixels[k + 2];
  }
  const brightness = sum / (255 * size * size);
  // Two thresholds, so that it does not flicker on a background between them.
  const [light, dark] = CROSSHAIR_BRIGHTNESS;
  crosshair.classList.toggle('dark', brightness > (crosshair.classList.contains('dark') ? light : dark));
}

/** Draws the cockpit view over the whole window, then every monitor over its part of it. */
function render(): void {
  const W = window.innerWidth, H = window.innerHeight;
  fitMeshes(camera, H);
  fitSky(sky, false);
  renderer.setViewport(0, 0, W, H);
  renderer.setScissor(0, 0, W, H);
  renderer.render(scene, camera);
  updateCrosshair();
  fitSky(sky, true);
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
  panelTimer.reset();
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
    if (!isShown(i)) continue;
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
portraitScene.add(new THREE.PointLight(0xffffff, 0, 0, 0)); // the explosion's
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
  portrait = new THREE.Mesh(meshes[i].geometry, meshes[i].material);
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

/** Real seconds that some simulated years take at the natural time speed, x1. */
const naturalSeconds = (years: number) => (years / system.dt) * STEP_SECONDS;

/** Real time, at the current time speed, that t simulated years take: "1 h 02 min", "3 min 07 s". */
function formatDuration(years: number): string {
  const seconds = naturalSeconds(years) / timeWarp;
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
  if (body.parent !== null) {
    const p = body.parent;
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
  kind === 'star' ? `${mass.toFixed(3)} Sun masses` : `${(mass / EARTH_MASS).toPrecision(3)} Earth masses`;

const panelTimer = new Timer(TEXT_SECONDS);
const mainAxis = new THREE.Vector3();

/** The selected body's portrait caption: what it is, its numbers, and how to get to it. */
function updatePanel(): void {
  if (selected === null || !panelTimer.due()) return;
  const i = selected, body = bodies[i];
  const kind = body.parent !== null
    ? `${body.kind === 'base' ? 'orbiting' : 'moon of'} ${bodies[body.parent].name}`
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
  const moons = bodies.filter((b) => b.kind === 'moon' && b.parent === i).length;
  const orbiting = orbit(i);
  const warp = timeWarp > 1 ? ` at x${timeWarp}` : '';
  const title = `<b class="${body.kind}">${body.name}</b>  ${kind}`;
  const base = baseAt(i);
  const hidden = base !== undefined && !base.located;
  const lines = hidden ? [title, `<span class="warn">lost from view behind ${bodies[base.behind]?.name ?? 'a body'}</span>`] : base ? [
    title,
    `hull     ${base.alien.intact} of ${base.alien.total} parts`,
  ] : [
    title,
    `mass     ${formatMass(body.kind, body.mass)}`,
    `radius   ${formatDistance(body.radius)}`,
    `gravity  ${(gravity * M_S2_PER_AU_YEAR2).toPrecision(3)} m/s² (${((gravity * M_S2_PER_AU_YEAR2) / STANDARD_GRAVITY).toPrecision(2)} g)`,
    `temp     ${Math.round(body.temperature)} K`,
    `v1 / v2  ${formatSpeed(v1)} / ${formatSpeed(v1 * Math.SQRT2)} km/s`,
  ];
  if (orbiting) lines.push(`orbit    ${formatDuration(orbiting.period)}${warp} around ${orbiting.around}`);
  if (body.kind === 'planet') lines.push(`moons    ${moons}`);
  if (!hidden) lines.push(
    `${base ? 'distance' : 'altitude'} ${formatDistance(Math.max(0, altitude))}`,
    `rel      ${formatSpeed(rel)} km/s`,
  );
  if (base && !hidden) lines.push(...baseSpeedLines(r, v));
  else if (!base) lines.push(
    `peri     ${formatDistance(Math.max(0, periapsis - body.radius))} up${periapsis < body.radius ? ' <span class="warn">(impact)</span>' : ''}`,
    `apo      ${apoapsis === Infinity ? '∞ (escape)' : `${formatDistance(apoapsis - body.radius)} up`}`,
  );
  panelInfo.innerHTML = lines.join('\n');
}

if (loaded) {
  // It waits for the player, paused, with the bases in sight already there.
  timeWarp = loaded.timeWarp;
  updateBases(0, false);
  select(loaded.selected);
  pausedByPlayer = true;
  updatePause();
} else if (savedGames().length > 0) {
  notify('F9 lists the saved games');
}

/** When the last frame was, milliseconds, and the part of the next step that has passed already. */
let lastFrame: number | null = null;
let stepPart = 0;

// timeWarp integration steps per STEP_SECONDS of real time, whatever the frame rate, until the ship
// crashes; then time stops. Every step is the same as at x1, so speeding time up changes nothing but
// how fast it passes. A pause takes no steps, but the view, labels and guidance still follow clicks.
renderer.setAnimationLoop((time: number) => {
  const passed = lastFrame === null ? 0 : THREE.MathUtils.clamp((time - lastFrame) / 1000, 0, MAX_FRAME_SECONDS);
  lastFrame = time;
  if (!ended) {
    if (paused) takeKeys(time);
    let input = readInput();
    const seconds = paused ? 0 : passed;
    /** Real time from one step to the next. */
    const interval = STEP_SECONDS / timeWarp;
    stepPart += seconds / interval;
    const steps = Math.floor(stepPart);
    stepPart -= steps;
    // On a fast screen many frames take no step: then there is nothing new to calculate.
    const moved = steps > 0 || paused;
    for (let n = 1; n <= steps && !ended; n++) {
      // The last step was stepPart of a step ago.
      takeKeys(time - 1000 * interval * (steps - n + stepPart));
      input = readInput();
      relativePositions(beforeStep);
      ship.computeGravity(ephemeris);
      ship.step(input, system.dt);
      ephemeris.advance();
      // The game is won once the last base goes: nothing can spoil it while that blows up.
      const collision = allDestroyed() ? null : findCollision();
      if (collision) {
        crash(collision);
        break;
      }
      if (lasers.update(powered() === 'lasers', interval)) {
        sound.laser();
        shootBases();
      }
      updateBases(interval, powered() !== null);
    }
    if (paused) {
      sound.update(false, 0);
    } else if (!ended) {
      const { pitch, yaw, roll } = ship.fired;
      sound.update(input.thrust, Math.abs(pitch) + Math.abs(yaw) + Math.abs(roll) + Math.abs(input.translate));
    }
    updateMeshes(ended ? 0 : 1 - stepPart);
    drawBases(seconds);
    if (moved) updateBodyPaths();
    if (!ended) {
      updateShipPath(coastPath, coastPredictor, 0, moved);
      updateShipPath(burnPath, burnPredictor, ship.thrust, moved);
      const { x, y, z } = ship.mainAxis(mainAxis);
      guidance.update(ephemeris.step, ship, [x, y, z], input.thrust, input.translate, moved);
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
