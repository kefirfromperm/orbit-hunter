import type { Body } from './generate';
import type { Future } from './guidance';
import { accelerationAt, apsides, G } from './physics';
import { ORBIT_ALTITUDE, orbitRadius, orbitWay, STEP_SECONDS } from './reach';

/**
 * The last part of the guidance: from anywhere on a bound path near a planet into a circular orbit
 * of orbitRadius, flown by a person. The engine only fires flat out, and one
 * frame of it moves the far side of a low orbit by hundreds of kilometres, so there is no steering
 * to the orbit in one go. Instead the ship coasts, and makes short burns planned well ahead:
 * - a trim changes the periapsis to the orbit's altitude;
 * - an insertion, centred on the periapsis, slows the ship to the circular speed there. What is
 *   left of the apoapsis is taken down on the next passes.
 * A planned burn's direction and start never change, and the start leaves the pilot the time to
 * turn. Of a burn too short to time by hand the surplus goes sideways, across the orbit's plane,
 * which tilts the plane and hardly does anything else: so mistiming it by a tenth spoils a tenth of
 * the correction, not many times all of it.
 *
 * Where the main engine is too strong for that, the maneuvering thrusters do it instead. They push
 * both ways along the main axis, so the end of it that is nearer is turned. The ship may then begin
 * at rest well outside the body's own gravity, so there is one more burn before those:
 * - a transfer sends it to pass the body at the orbit's altitude.
 *
 * Paths are predicted with the simulation's own steps through the bodies' known future; past that,
 * as two-body orbits.
 */

/**
 * That is what it aims for, but an orbit higher up will do when it is easier to get: the periapsis
 * may be lower, down to half of ORBIT_ALTITUDE or this fraction of the altitude, or higher by this fraction of the
 * target's radius.
 */
const LOW_FRACTION = 0.35;
const HIGH = 0.12;
/** Once round, this much higher will do. */
const HIGHEST = 0.6;
/** So will one a little elliptic: its farthest point at most this many times as far out as its nearest. */
const ROUND = 1.15;
/** Tides bend an orbit; it may be more elliptic by this times the cube of its radius over the target's Hill radius. */
const TIDES = 0.5;
/** Tides also make it dip: aim higher by this fraction of the target's radius, times the same cube. */
const TIDE_LIFT = 0.25;
/** The guidance asks for turns no faster than this, radians per real second at normal time speed. */
export const TURN_RATE = (10 * Math.PI) / 180;
/** The time a pilot gets to settle on a new direction, beyond the turn itself, real seconds. */
export const SETTLE = 2;
/**
 * The pilot starts and stops the engine this much later than told, real seconds. So the guidance tells it this
 * much earlier, and counts on what the engine still does, or does not do yet, until the pilot reacts.
 */
export const REACTION = 0.3;
/** Burns are at least this long, real seconds, or this fraction of what the orbital speed takes. */
const MIN_BURN = 0.4;
const MIN_BURN_FRACTION = 0.15;
/** A burn not finished this long after it should be, real seconds, is planned anew. */
const GRACE = 1;
/** With the periapsis below this altitude the ship is about to crash. */
const SAFE = 0.2 * ORBIT_ALTITUDE;
/** How well a pilot flies a burn: off by this many frames in its length, and radians in direction. */
const PILOT_STEPS = 4;
const PILOT_ANGLE = (1.5 * Math.PI) / 180;
/** Steps between looks for a trim, and the least time to the periapsis, real seconds, to wait for one. */
const WAIT = 60;
const LAST_TRIM = 25;
/** Steps after the engine stops before planning the next burn: the pilot may let go of it a little late. */
const QUIET = 12;
/** Getting away from the target this many radii from it, the ship is lost to it: it has to fly there again. */
const LOST = 6;
/**
 * Where the main engine does the insertion, the thrusters do the burns that take them no longer than this, real
 * seconds, nor than this fraction of the period of the orbit there: a frame of theirs matters much less.
 */
const LONGEST_PUSH = 8;
const PUSH_PERIOD = 0.15;
/** Steps ahead for which the free fall is kept, to tell what the engine did since. */
const MEMORY = 64;

/** From this many radii out, a transfer is planned rather than a trim. */
const FAR = 5;
/** Coasts tried for a transfer, times what the thrusters take over that distance. */
const COASTS = [1, 1.4, 2, 2.8, 4];
/** Steps of a transfer's prediction: this fraction of the time scale of the fall, and at most so many of the simulation's. */
const FALL_FRACTION = 0.05;
const LONGEST_STEP = 12;
/** An insertion with the thrusters sweeps at most this angle, radians, if the body holds the ship then: the rest is for the next passes. */
const MAX_ARC = 1.2;
/** The body holds the ship if that stays within this fraction of its Hill radius. */
const HELD = 0.45;

const STEPS_PER_SECOND = 1 / STEP_SECONDS;
const REACTION_STEPS = Math.round(REACTION * STEPS_PER_SECOND);

interface Vec extends Array<number> {}
const dot3 = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / n, a[1] / n, a[2] / n];
};
const combine = (a: Vec, s: number, b: Vec, t: number): Vec =>
  [s * a[0] + t * b[0], s * a[1] + t * b[1], s * a[2] + t * b[2]];

/** The ship k steps from now, as the simulation keeps it. */
interface State { k: number; pos: Vec; vel: Vec }

/** The ship's motion relative to the target, and its two-body orbit. */
interface Relative {
  r: Vec; v: Vec;
  distance: number; speed: number;
  /** Speed away from the target. */
  climb: number;
  periapsis: number; apoapsis: number;
}

interface Periapsis {
  /** Steps from now. */
  k: number;
  distance: number;
  /** The motion there, if it is within the known future. */
  at: Relative | null;
}

interface Burn {
  direction: Vec;
  /** Absolute steps. */
  start: number;
  steps: number;
  /** Speed to gain along direction, and gained so far. */
  gain: number;
  gained: number;
  /** With the thrusters, a burn that raises the periapsis goes on until it is this high. */
  raise?: number;
}

export type OrbitOutcome = 'flying' | 'arrived' | 'lost';

export class OrbitInsertion {
  /** Where the main axis should point. */
  aim: Vec = [0, 0, 1];
  /** Whether it is time to fire. */
  fire = false;
  /** Which way along the main axis the push is: always forward, 1, but for the thrusters. */
  sign: 1 | -1 = 1;
  /** Steps until the engine goes on, or off when firing; Infinity when not known yet. */
  change = Infinity;
  /** Steps until the insertion, about. */
  left = 0;

  private burn: Burn | null = null;
  /** The step before which not to look for a trim again. */
  private retry = 0;
  /** The step before which not to check again whether the ship is in the orbit. */
  private survey = 0;
  /** The step before which not to plan. */
  private quiet = 0;
  private hill = Infinity;
  /** Getting farther than this from the target, the ship is lost to it. */
  private farthest = 0;
  private target = 0;
  private mu = 0;
  private radius = 0;
  /** The most the orbit's farthest point may be out, times its nearest. */
  private round = ROUND;
  /** The distance from the target's centre to aim for, and the least that will do. */
  private orbit = 0;
  private lowest = 0;
  private step = 0;
  private future!: Future;
  /** Velocities in free fall from the last update on, and the step of that. */
  private readonly fall = new Float64Array(3 * MEMORY);
  private fallStep = -Infinity;
  private readonly gravity = new Float64Array(3);
  private readonly mass: Float64Array;

  /** Whether the burn is, or the next one is to be, with the thrusters, and the acceleration of it. */
  thrusters = false;
  private thrust = 0;

  /**
   * engine, push: the accelerations, AU/year², of the main engine and the thrusters; light: whether the target is
   * too light for the main engine, and the thrusters do it all.
   */
  constructor(private readonly bodies: Body[], private readonly engine: number, private readonly push: number, private readonly dt: number, private readonly light = false) {
    this.use(light);
    this.mass = Float64Array.from(bodies, (b) => b.mass);
  }

  private use(thrusters: boolean): void {
    this.thrusters = thrusters;
    this.thrust = thrusters ? this.push : this.engine;
    if (!thrusters) this.sign = 1;
  }

  /** Whether the thrusters are quick enough for the burn just planned. */
  private gentle(rel: Relative, next: Periapsis | null): boolean {
    const { burn } = this;
    if (!burn) return true;
    const period = (2 * Math.PI * Math.sqrt(rel.distance ** 3 / this.mu)) / this.dt;
    if (burn.steps > Math.min(LONGEST_PUSH * STEPS_PER_SECOND, PUSH_PERIOD * period)) return false;
    // All of it before the ship hits the ground.
    return !next || next.distance >= this.radius + SAFE || burn.start + burn.steps - this.step < 0.9 * next.k;
  }

  /** hill: the target's Hill radius; step: now; engine: whether the engine fires; distance: from the target. */
  begin(target: number, hill: number, step: number, engine: boolean, distance: number): void {
    this.target = target;
    this.hill = hill;
    this.mu = G * this.bodies[target].mass;
    this.radius = this.bodies[target].radius;
    const tides = ((this.radius + ORBIT_ALTITUDE) / hill) ** 3;
    this.round = ROUND + TIDES * tides;
    this.orbit = orbitRadius(this.radius, hill) + TIDE_LIFT * tides * this.radius;
    this.lowest = this.radius + Math.max(ORBIT_ALTITUDE / 2, LOW_FRACTION * (this.orbit - this.radius));
    this.farthest = Math.max(LOST * this.radius, this.light ? 2 * distance : 0);
    this.burn = null;
    this.use(this.light);
    this.retry = 0;
    this.survey = 0;
    this.step = 0;
    this.quiet = engine ? step + REACTION_STEPS + QUIET : 0;
    this.fallStep = -Infinity;
  }

  /**
   * Updates aim, fire, change and left for the ship at the absolute step, with its main axis along
   * axis.
   */
  update(future: Future, pos: ArrayLike<number>, vel: ArrayLike<number>, step: number, axis: ArrayLike<number>): OrbitOutcome {
    this.future = future;
    this.step = step;
    const now: State = { k: 0, pos: Array.from(pos), vel: Array.from(vel) };
    this.account(now);
    const rel = this.relative(now);
    this.fire = false;
    this.change = Infinity;

    const { orbit } = this;
    // Out of the target's hold no plan is good any more.
    if (!this.light && rel.climb > 0 && rel.distance > this.farthest && (rel.apoapsis === Infinity || rel.distance > HELD * this.hill)) return 'lost';
    if (this.burn) {
      const { burn } = this;
      this.point(burn.direction, axis);
      const perStep = this.thrust * this.dt;
      // Told to fire at told, the pilot does after REACTION; told to stop now, too: what the engine
      // does until then is as good as done.
      const told = burn.start - REACTION_STEPS;
      let remaining = (burn.gain - burn.gained) / perStep - Math.max(0, Math.min(REACTION_STEPS, step - told));
      const late = step - burn.start - burn.steps;
      if (burn.raise !== undefined && step > told + REACTION_STEPS) {
        const { state, rel: then } = this.after(now, axis);
        const p = this.periapsis(state, then);
        if ((p ? p.distance : then.periapsis) >= burn.raise) remaining = 0;
        else remaining = Math.max(remaining, 2);
      }
      if (remaining > 0 && late < Math.max(burn.steps, GRACE * STEPS_PER_SECOND)) {
        this.fire = step >= told;
        this.change = this.fire ? remaining : told - step;
        this.left = Math.max(0, burn.start + burn.steps - step);
        // Well before it, see now and then whether it is needed, and whether the ship gets there.
        if (burn.start - step < WAIT || step < this.survey) return 'flying';
        this.survey = step + WAIT;
        if (rel.apoapsis < 1.1 * this.round * rel.periapsis && rel.distance < orbit * (1 + HIGHEST) && this.stays(now, rel)) return 'arrived';
        if (!this.reaches(now, burn.start - step)) this.burn = null;
        else return 'flying';
      } else {
        this.burn = null;
        // Until the pilot has let go of the engine, there is no telling where the ship will go.
        this.quiet = step + REACTION_STEPS + QUIET;
      }
      this.retry = this.survey = 0;
    }
    if (step < this.quiet) return 'flying';

    const next = this.periapsis(now, rel);
    if (this.light && rel.distance > FAR * this.radius && this.strays(next, rel)) {
      if (rel.distance > this.farthest) return 'lost';
      if (step < this.retry && this.retry - step < WAIT) return 'flying';
      if (this.planTransfer(now, axis)) return 'flying';
      this.retry = step + WAIT / 2;
      if (!next) return 'flying';
    }
    // On its way out of the target's hold it would not come back as planned.
    if (!next || (!this.light && rel.climb > 0 && rel.apoapsis > Math.max(HELD * this.hill, 1.5 * rel.distance))) {
      if (rel.distance > this.farthest) return 'lost';
      this.use(this.light);
      this.planCapture(now, axis);
      return 'flying';
    }
    const low = next.distance < this.lowest, high = next.distance > orbit + HIGH * this.radius;
    if (!low && next.distance < orbit + HIGHEST * this.radius && rel.apoapsis < 1.1 * this.round * next.distance && step >= this.survey) {
      if (this.stays(now, rel)) return 'arrived';
      this.survey = step + WAIT;
    }
    this.left = next.k;
    if (low || high) {
      // Looking for a burn takes a while; when there was none a moment ago, there is none now.
      if (step < this.retry && this.retry - step < WAIT) return 'flying';
      this.use(true);
      let found = this.planTrim(now, rel, next, axis);
      if (!this.light && (found === 'none' || !this.gentle(rel, next))) {
        this.burn = null;
        this.use(false);
        found = this.planTrim(now, rel, next, axis);
      }
      if (found === 'burn') return 'flying';
      this.retry = step + WAIT;
      // Wait while there is time for another burn and the turn after it. When not, higher up than
      // wanted will do for now.
      if (low || (found === 'wait' && next.k > LAST_TRIM * STEPS_PER_SECOND)) {
        this.aimInsertion(rel, axis);
        return 'flying';
      }
    }
    this.use(true);
    this.planInsertion(next, rel, axis);
    // Without a burn yet, by the engine: the aim is for that.
    if (!this.light && !(this.burn && this.gentle(rel, null))) {
      this.burn = null;
      this.use(false);
      this.planInsertion(next, rel, axis);
    }
    return 'flying';
  }

  /** The ship once the pilot has let go of the thrusters, if told to now. */
  private after(now: State, axis: ArrayLike<number>): { state: State; rel: Relative } {
    const state: State = { k: 0, pos: now.pos.slice(), vel: now.vel.slice() };
    const push = [this.sign * axis[0], this.sign * axis[1], this.sign * axis[2]];
    while (state.k < REACTION_STEPS) this.advance(state, push);
    return { state, rel: this.relative(state) };
  }

  /** Whether the ship, falling freely, is still above the ground after steps. */
  private reaches(now: State, steps: number): boolean {
    const state: State = { k: 0, pos: now.pos.slice(), vel: now.vel.slice() };
    while (state.k < Math.min(steps, this.future.length - 2)) {
      this.advance(state);
      if (this.height(state) < SAFE) return false;
    }
    return true;
  }

  private height({ k, pos }: State): number {
    const P = this.future.positions, o = this.future.offset(k) + 3 * this.target;
    return Math.hypot(pos[0] - P[o], pos[1] - P[o + 1], pos[2] - P[o + 2]) - this.radius;
  }

  /** Whether a whole orbit from now is good enough: next to a star, tides bend it. */
  private stays(now: State, rel: Relative): boolean {
    const period = (2 * Math.PI * Math.sqrt(((rel.periapsis + rel.apoapsis) / 2) ** 3 / this.mu)) / this.dt;
    let nearest = rel.distance, farthest = rel.distance;
    const state: State = { k: 0, pos: now.pos.slice(), vel: now.vel.slice() };
    while (state.k < Math.min(1.1 * period, this.future.length - 2)) {
      this.advance(state);
      const d = this.radius + this.height(state);
      nearest = Math.min(nearest, d);
      farthest = Math.max(farthest, d);
      if (d < this.lowest || farthest > this.round * nearest) return false;
    }
    return true;
  }

  /** Slows a ship that is getting away down to the circular speed, as soon as the pilot can. */
  private planCapture(now: State, axis: ArrayLike<number>): void {
    let centre = SETTLE * STEPS_PER_SECOND;
    for (let pass = 0; pass < 3; pass++) {
      const { v, speed, distance } = this.relative(this.fly(now, Math.round(centre)));
      const gain = Math.max(this.minGain(), speed - Math.sqrt(this.mu / distance));
      const back = combine(v, -1 / speed, v, 0);
      const soonest = this.lead(axis, back) + gain / (this.thrust * this.dt) / 2;
      if (pass === 2) this.setBurn(back, soonest, gain, axis);
      centre = soonest;
    }
  }

  /** Steps to turn the main axis from where it points to d and settle there. */
  private lead(axis: ArrayLike<number>, d: Vec): number {
    const cos = dot3(Array.from(axis), d);
    const angle = Math.acos(Math.max(-1, Math.min(1, this.thrusters ? Math.abs(cos) : cos)));
    return Math.ceil((angle / TURN_RATE + SETTLE) * STEPS_PER_SECOND);
  }

  /** Aims the main axis for a push along d: with the thrusters, the end of it that is nearer. */
  private point(d: Vec, axis: ArrayLike<number>): void {
    if (this.thrusters) {
      // About across it, no change of mind about which end.
      const cos = dot3(Array.from(axis), d);
      if (Math.abs(cos) > 0.2) this.sign = cos > 0 ? 1 : -1;
    }
    this.aim = combine(d, this.sign, d, 0);
  }

  /** Whether a ship far away does not pass the target about where it should. */
  private strays(next: Periapsis | null, rel: Relative): boolean {
    return !next?.at || Math.abs(next.distance - this.orbit) > Math.min(0.1 * rel.distance, 0.5 * this.orbit);
  }

  /**
   * Plans the burn after which the ship passes the target at the orbit's altitude, the soonest that
   * leaves a pass slow enough to stop at. Returns whether there is one worth it.
   */
  private planTransfer(now: State, axis: ArrayLike<number>): boolean {
    const perStep = this.thrust * this.dt, { orbit, future, target } = this;
    const parent = this.bodies[target].parent;
    const P = future.positions, V = future.velocity, o = future.offset(0) + 3 * target;
    const from = (A: Float64Array, a: number, b: number) => [0, 1, 2].map((k) => A[a + k] - (parent === null ? 0 : A[b + k]));
    const away = from(P, o, future.offset(0) + 3 * (parent ?? 0));
    const around = cross(away, from(V, 3 * target, 3 * (parent ?? 0)));
    const spin = combine(around, orbitWay(this.radius, this.hill), around, 0);
    let best: { direction: Vec; centre: number; gain: number } | null = null, least = Infinity;
    const distance = this.relative(now).distance;
    for (const f of COASTS) {
      let centre = SETTLE * STEPS_PER_SECOND;
      const coast = Math.round((f * Math.sqrt(distance / this.thrust)) / this.dt);
      for (let pass = 0; pass < 4; pass++) {
        const at = this.fly(now, Math.round(centre));
        const rel = this.relative(at);
        if (rel.distance < 0.8 * FAR * this.radius) break;
        const found = this.passing(rel, at.k, coast, spin);
        if (!found) break;
        const dv = combine(found.v, 1, rel.v, -1), gain = Math.hypot(...dv);
        // As good as it gets: the trims do the rest.
        if (gain < 3 * perStep) return false;
        const soonest = this.lead(axis, unit(dv)) + gain / perStep / 2;
        if (soonest > centre + 2 && pass < 3) {
          centre = soonest + 1;
          continue;
        }
        const burn = gain / perStep;
        if (burn > 1.2 * coast) break;
        const stop = (found.speed - Math.sqrt(this.mu / orbit)) / perStep;
        // How far round the ship is swept while it stops.
        const arc = (stop * this.dt * found.speed) / orbit;
        const time = (centre + coast + stop) * STEP_SECONDS + 15 * Math.max(0, arc - MAX_ARC);
        if (time < least) {
          least = time;
          best = { direction: unit(dv), centre: Math.max(centre, soonest), gain };
        }
        break;
      }
    }
    if (!best) return false;
    this.setBurn(best.direction, best.centre, best.gain, axis);
    return true;
  }

  /**
   * The velocity at start, k0 steps from now, with which the ship is at its periapsis, at the
   * orbit's altitude, steps later, going round about along spin; and its speed there.
   */
  private passing(start: Relative, k0: number, steps: number, spin: Vec): { v: Vec; speed: number } | null {
    if (k0 + steps > this.future.length - 2) return null;
    const T = steps * this.dt;
    const inward = combine(start.r, -1 / start.distance, start.r, 0);
    let normal = combine(spin, 1, inward, -dot3(spin, inward));
    if (Math.hypot(...normal) < 0.05 * Math.hypot(...spin)) normal = cross(inward, Math.abs(inward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    normal = unit(normal);
    const wide = this.orbit * Math.sqrt(1 + (2 * this.mu * T * T) / (this.orbit * start.distance ** 2));
    let v = combine(combine(inward, start.distance, unit(cross(inward, normal)), wide), 1 / T, inward, 0);
    const fly = (u: Vec) => {
      const end = this.fall3(start.r, u, k0, steps);
      const across = unit(cross(end.v, normal));
      return { miss: combine(end.r, 1, across, -this.orbit), end };
    };
    let last = fly(v), size = Math.hypot(...last.miss);
    for (let i = 0; i < 12 && size > 0.03 * this.orbit; i++) {
      const probe = 1e-4 * Math.hypot(...v);
      const [a, b, c] = [0, 1, 2].map((n) => {
        const w = v.slice();
        w[n] += probe;
        return combine(fly(w).miss, 1 / probe, last.miss, -1 / probe);
      });
      const det = dot3(a, cross(b, c));
      if (!det) return null;
      const m = last.miss;
      const step = [dot3(m, cross(b, c)) / det, dot3(a, cross(m, c)) / det, dot3(a, cross(b, m)) / det];
      let better = false;
      for (let s = 1; s > 0.05 && !better; s /= 2) {
        const w = combine(v, 1, step, -s), trial = fly(w), n = Math.hypot(...trial.miss);
        if (n < size) {
          v = w; last = trial; size = n; better = true;
        }
      }
      if (!better) return null;
    }
    if (!(size <= 0.03 * this.orbit) || last.end.hit) return null;
    return { v, speed: Math.hypot(...last.end.v) };
  }

  /**
   * The free fall relative to the target from r, v, k0 steps from now, for steps, in larger steps than
   * the simulation's. hit: whether it runs into another body.
   */
  private fall3(r0: Vec, v0: Vec, k0: number, steps: number): { r: Vec; v: Vec; hit: boolean } {
    const { bodies, future, target, mu, dt, mass } = this, P = future.positions;
    const r = r0.slice(), v = v0.slice(), a = [0, 0, 0];
    let hit = false;
    const pull = (k: number) => {
      const o = future.offset(k), t = o + 3 * target;
      const d = Math.max(Math.hypot(r[0], r[1], r[2]), 0.3 * this.radius), g = -mu / d ** 3;
      a[0] = g * r[0]; a[1] = g * r[1]; a[2] = g * r[2];
      for (let j = 0; j < mass.length; j++) {
        if (j === target || bodies[j].kind === 'base') continue;
        const x = P[o + 3 * j] - P[t], y = P[o + 3 * j + 1] - P[t + 1], z = P[o + 3 * j + 2] - P[t + 2];
        const ex = x - r[0], ey = y - r[1], ez = z - r[2];
        const e2 = ex * ex + ey * ey + ez * ez, s2 = x * x + y * y + z * z;
        if (e2 < (1.1 * bodies[j].radius) ** 2) hit = true;
        const near = (G * mass[j]) / (e2 * Math.sqrt(e2)), there = (G * mass[j]) / (s2 * Math.sqrt(s2));
        a[0] += near * ex - there * x; a[1] += near * ey - there * y; a[2] += near * ez - there * z;
      }
    };
    pull(k0);
    for (let k = 0; k < steps;) {
      const scale = (FALL_FRACTION * Math.sqrt(Math.max(Math.hypot(r[0], r[1], r[2]), 0.3 * this.radius) ** 3 / mu)) / dt;
      const n = Math.min(steps - k, Math.max(1, Math.min(LONGEST_STEP, Math.floor(scale)))), h = n * dt;
      for (let c = 0; c < 3; c++) {
        v[c] += (a[c] * h) / 2;
        r[c] += v[c] * h;
      }
      k += n;
      pull(k0 + k);
      for (let c = 0; c < 3; c++) v[c] += (a[c] * h) / 2;
    }
    return { r, v, hit };
  }

  private minGain(): number {
    const circular = Math.sqrt(this.mu / (this.radius + ORBIT_ALTITUDE));
    return Math.min(MIN_BURN * STEPS_PER_SECOND * this.thrust * this.dt, MIN_BURN_FRACTION * circular);
  }

  private setBurn(direction: Vec, centre: number, gain: number, axis: ArrayLike<number>): void {
    const steps = Math.max(1, Math.round(gain / (this.thrust * this.dt)));
    const start = this.step + Math.max(0, Math.round(centre - steps / 2));
    this.burn = { direction, start, steps, gain, gained: 0 };
    this.point(direction, axis);
    this.change = Math.max(0, start - REACTION_STEPS - this.step);
  }

  /** The way across the orbit's plane that is nearer to the main axis. */
  private sideways(rel: Relative, axis: ArrayLike<number>): Vec {
    const n = unit(cross(rel.r, rel.v));
    return dot3(n, Array.from(axis)) < 0 ? combine(n, -1, n, 0) : n;
  }

  /** Aims about where the insertion will be, opposite to the motion at the two-body orbit's periapsis. */
  private aimInsertion(rel: Relative, axis: ArrayLike<number>): void {
    const n = unit(cross(rel.r, rel.v));
    const e = combine(cross(rel.v, cross(rel.r, rel.v)), 1 / this.mu, rel.r, -1 / rel.distance);
    if (Math.hypot(...e) > 0.02) this.point(unit(cross(e, n)), axis);
  }

  /** Slows down to the circular speed at the next periapsis, if there is time to turn. */
  private planInsertion(next: Periapsis, rel: Relative, axis: ArrayLike<number>): void {
    if (!next.at) {
      this.aimInsertion(rel, axis);
      return;
    }
    const { speed, v, distance } = next.at;
    const circular = Math.sqrt(this.mu / distance);
    const back = combine(v, -1 / speed, v, 0);
    const perStep = this.thrust * this.dt;
    const min = this.minGain();
    let direction = back;
    let gain = speed - circular;
    // Not all the way: slowed down too much, the ship would come down on the other side.
    for (let i = 0; i < 3; i++) {
      const goal = circular + (PILOT_STEPS / 2) * perStep * Math.max(0.2, dot3(direction, back)) + PILOT_ANGLE * gain;
      gain = Math.max(min, speed - goal);
      // |v + gain·d| = goal, with d turned out of the plane as far as it takes.
      const c = Math.max(-1, Math.min(1, (speed * speed + gain * gain - goal * goal) / (2 * speed * gain)));
      direction = unit(combine(back, c, this.sideways(next.at, axis), Math.sqrt(1 - c * c)));
    }
    if (this.light) {
      // The speed at which the farthest point is as far as the target holds the ship.
      const far = Math.max(HELD * this.hill, 1.5 * distance);
      const held = Math.sqrt((2 * this.mu * far) / (distance * (distance + far)));
      const most = Math.max(speed - held, (MAX_ARC * distance * this.thrust) / speed);
      if (gain > most) {
        gain = most;
        direction = back;
      }
    }
    this.point(direction, axis);
    const half = gain / (this.thrust * this.dt) / 2;
    // Not in time for this pass: the turn is made, and the next pass will be in time.
    if (next.k - half >= this.lead(axis, direction)) this.setBurn(direction, next.k, gain, axis);
  }

  /**
   * Plans a burn that moves the periapsis to the orbit's altitude, or as near above it as the pilot
   * can be trusted to get it from here: the lower the ship, the less a mistake matters. On the way
   * up, or when low but safe, the burn is at the apoapsis, where it takes least; else as soon as
   * the pilot can. Returns 'wait' when a burn later will do better, 'none' when there is no time.
   */
  private planTrim(now: State, rel: Relative, next: Periapsis, axis: ArrayLike<number>): 'burn' | 'wait' | 'none' {
    const { orbit } = this;
    const raise = next.distance < orbit;
    const crashing = next.distance < this.radius + SAFE;
    const min = this.minGain();
    const perStep = this.thrust * this.dt;
    const window = this.future.length - 2;
    const atApoapsis = rel.climb > 0 || (raise && !crashing);
    let centre = (crashing ? SETTLE : Math.PI / 2 / TURN_RATE) * STEPS_PER_SECOND;
    if (atApoapsis) {
      const period = (2 * Math.PI * Math.sqrt(((rel.periapsis + rel.apoapsis) / 2) ** 3 / this.mu)) / this.dt;
      let apoapsis = this.toApoapsis(rel);
      if (apoapsis < centre + SETTLE * STEPS_PER_SECOND && !crashing) apoapsis += rel.climb > 0 && !raise ? centre : period;
      centre = Math.max(centre, apoapsis);
    }
    // Before the ship hits the ground.
    if (crashing) centre = Math.min(centre, 0.8 * next.k);
    if (centre > window) return 'wait';
    // The burn's direction depends on when it is, and that on how far the turn is.
    for (let pass = 0; ; pass++) {
      const at = this.fly(now, Math.round(centre));
      const there = this.relative(at);
      const { speed } = there;
      const side = this.sideways(there, axis);
      const heightAfter = (dv: Vec): number => {
        const kick: State = { k: at.k, pos: at.pos, vel: combine(at.vel, 1, dv, 1) };
        const after = this.relative(kick);
        const p = this.periapsis(kick, after);
        return p ? p.distance : after.periapsis;
      };
      // The direction in the orbit's plane that raises the periapsis the most: forward high up,
      // outward low down.
      const forward = combine(there.v, 1 / speed, side, 0);
      const outward = cross(forward, side);
      const probe = 0.005 * speed;
      const slopes = [forward, outward].map(
        (d) => heightAfter(combine(d, probe, d, 0)) - heightAfter(combine(d, -probe, d, 0)));
      let along = unit(combine(forward, slopes[0], outward, slopes[1]));
      const burnFor = (s: number): { d: Vec; gain: number } => {
        const gain = Math.max(min, Math.abs(s));
        const across = Math.sqrt(Math.max(0, gain * gain - s * s));
        return { d: unit(combine(along, s, side, across)), gain };
      };
      // The periapsis rises with s.
      const height = (s: number): number => {
        const { d, gain } = burnFor(s);
        return heightAfter(combine(d, gain, d, 0));
      };
      const solve = (goal: number): number => {
        // Secant steps kept inside the bracket they build up.
        let lo = -0.8 * speed, hi = 0.6 * speed;
        let s0 = 0, h0 = height(0) - goal;
        let s1 = (h0 < 0 ? 0.02 : -0.02) * speed;
        for (let i = 0; i < 12; i++) {
          if (h0 < 0) lo = Math.max(lo, s0);
          else hi = Math.min(hi, s0);
          const h1 = height(s1) - goal;
          if (Math.abs(h1) < 0.02 * ORBIT_ALTITUDE) return s1;
          if (h1 < 0) lo = Math.max(lo, s1);
          else hi = Math.min(hi, s1);
          let s2 = s1 - (h1 * (s1 - s0)) / (h1 - h0);
          if (!(s2 > lo && s2 < hi)) s2 = (lo + hi) / 2;
          s0 = s1; h0 = h1; s1 = s2;
        }
        return s1;
      };
      let s = solve(orbit);
      // Not at the price of an orbit that leaves the target's hold.
      const { d: way, gain: size } = burnFor(s);
      const { apoapsis } = this.relative({ k: at.k, pos: at.pos, vel: combine(at.vel, 1, way, size) });
      if (!crashing && apoapsis > Math.max(HELD * this.hill, there.distance) && apoapsis > 1.2 * there.apoapsis) {
        along = forward;
        s = solve(orbit);
      }
      // How far off the pilot may well end up.
      const e = 0.01 * speed;
      const slope = Math.abs(height(s + e) - height(s - e)) / (2 * e);
      const error = slope * (PILOT_STEPS * perStep * Math.max(0.2, Math.abs(s) / burnFor(s).gain) + PILOT_ANGLE * burnFor(s).gain);
      const margin = Math.max(0, error - (orbit - this.lowest));
      if (margin > 0) s = solve(orbit + margin);
      if (!crashing && Math.abs(next.distance - orbit - margin) < error) return 'wait';
      const { d, gain } = burnFor(s);
      const half = gain / perStep / 2;
      const soonest = this.lead(axis, d) + half;
      if (!crashing && (centre > next.k || soonest > next.k) && !atApoapsis) return 'none';
      if (soonest <= centre + 1 || pass === 2 || crashing && pass === 1) {
        this.setBurn(d, crashing ? Math.min(centre, 0.8 * next.k) : centre, gain, axis);
        if (this.thrusters && raise) this.burn!.raise = orbit + margin;
        return 'burn';
      }
      centre = soonest + 1;
    }
  }

  /** Steps until the apoapsis of the two-body orbit. */
  private toApoapsis(rel: Relative): number {
    const a = (rel.periapsis + rel.apoapsis) / 2;
    return this.meanTime(rel, a, Math.PI);
  }

  /** Steps until the two-body orbit, of semi-major axis a, next reaches the mean anomaly M. */
  private meanTime(rel: Relative, a: number, M: number): number {
    const ecosE = 1 - rel.distance / a, esinE = (rel.distance * rel.climb) / Math.sqrt(this.mu * a);
    const mean = Math.atan2(esinE, ecosE) - esinE;
    const turn = 2 * Math.PI;
    const ahead = (((M - mean) % turn) + turn) % turn;
    return (ahead * Math.sqrt(a ** 3 / this.mu)) / this.dt;
  }

  /** The next periapsis of a free fall; null when the ship leaves without one. */
  private periapsis(from: State, start: Relative): Periapsis | null {
    const state: State = { k: from.k, pos: from.pos.slice(), vel: from.vel.slice() };
    let rel = start;
    let falling = rel.climb < 0;
    const last = this.future.length - 2;
    while (state.k < last) {
      if (!falling && rel.apoapsis === Infinity) return null;
      this.advance(state);
      const after = this.relative(state);
      if (falling && after.climb >= 0) return { k: state.k, distance: after.periapsis, at: after };
      // Under the surface the fall is over; how deep it would go is what matters.
      if (after.distance < this.radius) return { k: state.k, distance: after.periapsis, at: after };
      falling = after.climb < 0;
      rel = after;
    }
    if (rel.apoapsis === Infinity) return null;
    const a = (rel.periapsis + rel.apoapsis) / 2;
    return { k: state.k + this.meanTime(rel, a, 0), distance: rel.periapsis, at: null };
  }

  /** The free fall for steps from from. */
  private fly(from: State, steps: number): State {
    const state: State = { k: from.k, pos: from.pos.slice(), vel: from.vel.slice() };
    while (state.k < steps && state.k < this.future.length - 2) this.advance(state);
    return state;
  }

  /** One step of the simulation, with the engine firing along push if given. */
  private advance(s: State, push?: Vec): void {
    const { gravity, dt } = this;
    accelerationAt(this.mass, this.future.positions, this.future.offset(s.k), s.pos[0], s.pos[1], s.pos[2], gravity);
    for (let c = 0; c < 3; c++) {
      s.vel[c] += (gravity[c] + (push ? this.thrust * push[c] : 0)) * dt;
      s.pos[c] += s.vel[c] * dt;
    }
    s.k++;
  }

  /**
   * The motion relative to the target. The simulation kicks, then drifts, so its velocities are
   * those half a step ago; the target's pull over that half step brings them up to the positions.
   */
  relative({ k, pos, vel }: State): Relative {
    const { future, target, dt, mu } = this;
    const P = future.positions, o = future.offset(k) + 3 * target;
    const b = k > 0 ? future.offset(k - 1) + 3 * target : 0;
    const r = [0, 0, 0], v = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      r[c] = pos[c] - P[o + c];
      v[c] = vel[c] - (k > 0 ? (P[o + c] - P[b + c]) / dt : future.velocity[3 * target + c]);
    }
    const distance = Math.hypot(r[0], r[1], r[2]);
    const pull = (mu / distance ** 3) * (dt / 2);
    for (let c = 0; c < 3; c++) v[c] -= pull * r[c];
    const { periapsis, apoapsis } = apsides(mu, r[0], r[1], r[2], v[0], v[1], v[2]);
    return { r, v, distance, speed: Math.hypot(v[0], v[1], v[2]), climb: dot3(r, v) / distance, periapsis, apoapsis };
  }

  /** Adds up what the engine did since the last update, and predicts the free fall from here. */
  private account(now: State): void {
    const passed = this.step - this.fallStep;
    if (this.burn && passed > 0 && passed < MEMORY) {
      const { direction } = this.burn;
      for (let c = 0; c < 3; c++) this.burn.gained += direction[c] * (now.vel[c] - this.fall[3 * passed + c]);
    }
    if (passed === 0) return;
    const state: State = { k: 0, pos: now.pos.slice(), vel: now.vel.slice() };
    for (let k = 1; k < MEMORY; k++) {
      this.advance(state);
      this.fall.set(state.vel, 3 * k);
    }
    this.fallStep = this.step;
  }

  /**
   * Writes the planned path to out, relative to the ship now, and its times in years from now:
   * the planned burn, then on for about one more orbit. Returns the number of points, at most max.
   */
  path(pos: ArrayLike<number>, vel: ArrayLike<number>, out: Float64Array, times: Float64Array, max: number): number {
    const state: State = { k: 0, pos: Array.from(pos), vel: Array.from(vel) };
    const { burn } = this;
    const { orbit } = this;
    const period = (2 * Math.PI * Math.sqrt(orbit ** 3 / this.mu)) / this.dt;
    const end = Math.min(this.future.length - 2, Math.ceil((this.left || 0) + period));
    const every = Math.max(1, Math.ceil(end / (max - 1)));
    let on = burn ? Math.max(0, Math.round((burn.gain - burn.gained) / (this.thrust * this.dt))) : 0;
    let n = 0;
    for (let k = 0; k <= end && n < max; k++) {
      if (k % every === 0) {
        for (let c = 0; c < 3; c++) out[3 * n + c] = state.pos[c] - pos[c];
        times[n++] = k * this.dt;
      }
      const push = burn && on > 0 && this.step + k >= burn.start;
      if (push) on--;
      this.advance(state, push ? burn.direction : undefined);
    }
    return n;
  }
}
