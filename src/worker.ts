import { Ephemeris } from './ephemeris';
import { Guidance, type GuidancePhase, type GuidanceStatus, type Thrust } from './guidance';
import type { Body } from './generate';
import { NBody } from './physics';
import { predictPath, type Impact } from './predict';

/**
 * The worker side of workers.ts. Every worker runs its own copy of the simulation of the bodies:
 * it is deterministic and cheap, so the copies stay identical to the main thread's, and only the
 * ship's state has to be sent. (Shared memory is not available to a page opened from disk.)
 */

/** The first message to a worker: the system as the main thread's simulation starts from it. */
export interface Setup {
  type: 'setup';
  bodies: Body[];
  /** Simulated years per step, and how many steps ahead the paths' ephemeris reaches. */
  dt: number;
  length: number;
  /** The same for the guidance, which needs to see whole orbits. */
  guideLength: number;
  /** Engine acceleration, AU/year². */
  thrust: number;
  /** Paths have a point at every absolute step that is a multiple of this, and room for capacity. */
  pointEvery: number;
  capacity: number;
}

/** The ship at an absolute step. */
interface ShipState {
  step: number;
  pos: Float64Array;
  vel: Float64Array;
}

export interface PathRequest extends ShipState {
  type: 'path';
  /** The engine's acceleration, held all the way. */
  push: [number, number, number];
}

export interface PathResult {
  step: number;
  pos: Float64Array;
  /** Points relative to pos, and the first impact, see predictPath. */
  points: Float64Array;
  count: number;
  impact: Impact | null;
}

export interface GuideRequest extends ShipState {
  type: 'guide';
  target: number;
  /** The ship's main axis. */
  axis: [number, number, number];
  /** Whether its engine fires. */
  engine: boolean;
  /** Which way its maneuvering thrusters push along the axis: -1, 0 or 1. */
  pushing: number;
  /** Changes with every selection, so picking the same body again starts afresh. */
  selection: number;
}

export interface GuideResult {
  step: number;
  pos: Float64Array;
  selection: number;
  status: GuidanceStatus;
  phase: GuidancePhase;
  orbits: boolean;
  unstable: boolean;
  /** Index of the body to evade, or -1. */
  threat: number;
  direction: Float64Array;
  fire: boolean;
  push: -1 | 0 | 1;
  next: Thrust | null;
  change: number;
  late: boolean;
  time: number;
  /** Points relative to pos, and when the ship is there, years after step. */
  points: Float64Array;
  times: Float64Array;
  count: number;
}

export type Request = PathRequest | GuideRequest;

// The project compiles against the DOM's types, not a worker's.
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Setup | Request>) => void) | null;
  postMessage(message: PathResult | GuideResult, transfer: Transferable[]): void;
};

let setup: Setup;
let radii: number[];
let ephemeris: Ephemeris | undefined;
let guidance: Guidance | undefined;
let selection = -1;

scope.onmessage = ({ data }) => {
  if (data.type === 'setup') {
    setup = data;
    radii = setup.bodies.map((b) => b.radius);
    return;
  }
  // Every worker does one thing only: its first request tells which.
  ephemeris ??= new Ephemeris(NBody.of(setup.bodies), setup.dt, data.type === 'path' ? setup.length : setup.guideLength);
  while (ephemeris.step < data.step) ephemeris.advance();
  if (data.type === 'path') predict(ephemeris, data);
  else guide(ephemeris, data);
};

function predict(ephemeris: Ephemeris, { step, pos, vel, push }: PathRequest): void {
  const points = new Float64Array(3 * setup.capacity);
  const { count, impact } = predictPath(ephemeris, radii, pos, vel, push, setup.dt, setup.pointEvery, points);
  scope.postMessage({ step, pos, points, count, impact }, [pos.buffer, points.buffer]);
}

function guide(ephemeris: Ephemeris, request: GuideRequest): void {
  guidance ??= new Guidance(setup.bodies, setup.thrust, setup.dt);
  const { step, pos, vel } = request;
  if (request.selection !== selection) {
    selection = request.selection;
    guidance.select(request.target);
  }
  guidance.update(ephemeris, pos, vel, step, request.axis, request.engine, request.pushing);
  const { status, phase, orbits, unstable, threat, fire, push, next, change, late, time, pathCount: count } = guidance;
  const direction = guidance.direction.slice();
  const points = guidance.path.slice(0, 3 * count);
  const times = guidance.pathTimes.slice(0, count);
  scope.postMessage(
    { step, pos, selection, status, phase, orbits, unstable, threat, direction, fire, push, next, change, late, time, points, times, count },
    [pos.buffer, direction.buffer, points.buffer, times.buffer],
  );
}
