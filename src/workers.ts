import type { GuidancePhase, GuidanceStatus, Thrust } from './guidance';
import type { Impact } from './predict';
import type { GuideResult, PathResult, Request, Setup } from './worker';
// Inlined into the bundle: a page opened from disk may not load a worker from a file.
import SimWorker from './worker?worker&inline';

/**
 * The heavy calculations, each in a web worker of its own, off the thread that draws: the ship's
 * two predicted paths and the guidance. Every frame in which the ship moved asks for new results and draws the latest
 * ones there are, usually the previous frame's, brought forward to where the ship is now. A
 * worker that is still busy is asked again at the next such frame, so a long calculation delays only itself.
 */

interface Ship {
  readonly pos: Float64Array;
  readonly vel: Float64Array;
}

/** A worker doing one thing at a time. */
class Job<Result> {
  latest: Result | null = null;
  private readonly worker = new SimWorker();
  private busy = false;

  constructor(setup: Setup) {
    this.worker.onmessage = (e: MessageEvent<Result>) => {
      this.latest = e.data;
      this.busy = false;
    };
    this.worker.onerror = (e) => console.error('Worker failed:', e.message);
    this.worker.postMessage(setup);
  }

  /** Sends the request, unless the worker is still busy with the last one. */
  request(make: () => Request): void {
    if (this.busy) return;
    this.busy = true;
    const message = make();
    this.worker.postMessage(message, [message.pos.buffer, message.vel.buffer]);
  }
}

/**
 * Copies a path computed for the ship at from to out, relative to the ship at now instead: it
 * starts at the ship and goes on with the points from index next. Returns the number of points.
 */
function rebase(
  points: Float64Array, next: number, count: number,
  from: ArrayLike<number>, now: ArrayLike<number>, out: Float32Array | Float64Array,
): number {
  const dx = from[0] - now[0], dy = from[1] - now[1], dz = from[2] - now[2];
  out[0] = out[1] = out[2] = 0;
  let n = 1;
  for (let j = next; j < count; j++, n++) {
    out[3 * n] = points[3 * j] + dx;
    out[3 * n + 1] = points[3 * j + 1] + dy;
    out[3 * n + 2] = points[3 * j + 2] + dz;
  }
  return n;
}

/** The ship's path under a constant push from the engine (see predictPath). */
export class PathPredictor {
  private readonly job: Job<PathResult>;
  private readonly pointEvery: number;

  constructor(setup: Setup) {
    this.job = new Job(setup);
    this.pointEvery = setup.pointEvery;
  }

  request(step: number, ship: Ship, push: [number, number, number]): void {
    this.job.request(() => ({ type: 'path', step, pos: ship.pos.slice(), vel: ship.vel.slice(), push }));
  }

  /**
   * Writes the latest path to out, relative to the ship now, at the given step: its position, then
   * a point at every later multiple of pointEvery. Returns the number of points, 0 if none yet.
   */
  read(step: number, ship: Ship, out: Float32Array): number {
    const { latest } = this.job;
    if (!latest) return 0;
    // Point j >= 1 is at the j-th multiple after latest.step; skip those the ship has passed.
    const passed = Math.floor(step / this.pointEvery) - Math.floor(latest.step / this.pointEvery);
    return rebase(latest.points, 1 + passed, latest.count, latest.pos, ship.pos, out);
  }

  /** The latest path's first impact on a body, its steps counted from the given step; null if none. */
  impact(step: number): Impact | null {
    const { latest } = this.job;
    if (!latest?.impact) return null;
    const { body, steps, speed } = latest.impact;
    return { body, steps: Math.max(0, latest.step + steps - step), speed };
  }
}

/** The main thread's view of the Guidance running in a worker; the fields are as there. */
export class GuidanceClient {
  status: GuidanceStatus = 'none';
  readonly direction = new Float64Array(3);
  phase: GuidancePhase = 'accelerate';
  orbits = false;
  unstable = false;
  threat = -1;
  fire = false;
  push: -1 | 0 | 1 = 0;
  next: Thrust | null = null;
  change = Infinity;
  late = false;
  time = 0;
  /** The planned path relative to the ship now, pathCount points. */
  readonly path: Float32Array;
  pathCount = 0;

  private readonly job: Job<GuideResult>;
  private readonly dt: number;
  private target: number | null = null;
  private selection = 0;

  /** capacity: the most points a planned path can have. */
  constructor(setup: Setup, capacity: number) {
    this.job = new Job(setup);
    this.dt = setup.dt;
    this.path = new Float32Array(3 * capacity);
  }

  select(target: number | null): void {
    this.target = target;
    this.selection++;
    this.status = target === null ? 'none' : 'failed';
    this.pathCount = 0;
  }

  /** Takes over the latest solution, for the ship now, at the given step, and, if ask is set, asks for the next: once per step, for the guidance counts its failures. axis: the ship's main axis; engine: whether it fires; pushing: which way the thrusters push. */
  update(step: number, ship: Ship, axis: [number, number, number], engine: boolean, pushing: number, ask: boolean): void {
    const { target, selection } = this;
    if (target === null) return;
    const { latest } = this.job;
    // A solution for an earlier selection is no longer wanted.
    if (latest && latest.selection === selection) {
      const elapsed = (step - latest.step) * this.dt;
      this.status = latest.status;
      this.direction.set(latest.direction);
      this.fire = latest.fire;
      this.push = latest.push;
      this.next = latest.next;
      this.phase = latest.phase;
      this.orbits = latest.orbits;
      this.unstable = latest.unstable;
      this.threat = latest.threat;
      this.change = Math.max(0, latest.change - elapsed);
      this.late = latest.late;
      this.time = Math.max(0, latest.time - elapsed);
      let next = 0;
      while (next < latest.count && latest.times[next] <= elapsed) next++;
      this.pathCount = latest.count === 0 ? 0
        : rebase(latest.points, next, latest.count, latest.pos, ship.pos, this.path);
    }
    if (!ask) return;
    this.job.request(() => ({
      type: 'guide', step, pos: ship.pos.slice(), vel: ship.vel.slice(), target, selection, axis, engine, pushing,
    }));
  }
}
