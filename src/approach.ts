import type { Body } from './generate';
import type { Future } from './guidance';
import { REACTION, TURN_RATE } from './orbit';
import { G } from './physics';
import { pushAcceleration, STEP_SECONDS } from './reach';

/**
 * The last part of the guidance to an alien base: from a rough stop near it, or from an orbit around the
 * body the base orbits, to DISTANCE from it, flown by a person. The maneuvering thrusters push the ship
 * forward and backward along its main axis; the main engine, which only pushes forward, takes the burns
 * that would keep the thrusters long, as from a low orbit, if they are long enough to time by hand.
 *
 * It leads to a point on the base's own orbit, ahead of the base or behind it. A ship moving along
 * there orbits as the base does, so it keeps its distance by itself and the pilot is free to shoot.
 * One burn sends the ship there, the ship coasts and turns, and a second burn stops it. A new pair
 * is planned when that did not work out well enough.
 *
 * Inside, everything is relative to the body the base orbits, in km and real seconds at normal
 * time speed, and only that body's gravity counts.
 */

const KM_PER_AU = 149597870.7;
const KM_S_PER_AU_YEAR = 4.740470463;
/** Where it leads, and between which distances from the base the ship is there, km. */
const DISTANCE = 1500;
const NEAREST = 1000;
const FARTHEST = 2000;
/** And up to which speed relative to the base, true km/s. */
const MOST_SPEED = 5;
/** Next to a small moon the point is closer: at most this many radii of the base's orbit away. */
const MOST_CHORD = 1.3;
/** The ship has arrived when it also stays about between those distances for this long, s. */
const STAY = 8;
/** Having arrived, it has to come back only from this much farther out or closer in. */
const LEAVE = 1.4;

/** Time to settle on a direction beyond the turn itself, s. */
const SETTLE = 1.5;
/** During a burn the aim moves only this far from the axis, radians: farther, the pilot would stop to turn. */
const HOLD = 0.06;
/** With no way to the base from a safe orbit, look again after this long, s. */
const LOOK_AGAIN = 0.5;
/** Coasting times tried, s. */
const COASTS = [4, 6, 8, 10, 13, 16, 20, 25, 31, 38, 47, 58, 72, 90, 120];
/** The base's orbit is worked out every so many seconds, this many times. */
const TRACK_STEP = 0.4;
const TRACK = 400;
/** The main engine does a burn that would take the thrusters longer than the first, and it no less than the second, s. */
const ENGINE_FROM = 4;
const ENGINE_SHORTEST = 0.4;
/** The ship keeps this many radii from the centre of what the base orbits, and this far from the base, km. */
const CLEARANCE = 1.12;
const BASE_CLEARANCE = 400;
/** A coast that would miss by more than this, km, is planned anew, if this much time is left, s. */
const MISS = 450;
const LAST_CHANGE = 5;
/** Falling onto what the base orbits within this time, s, the ship is in danger. */
const DANGER = 15;
/** Danger is coming closer to its centre than this many of its radii, or, from a low orbit, to less than this fraction of the altitude. */
const FLOOR = 1.05;
const FLOOR_ALTITUDE = 0.5;
/** Leaving a low orbit, the ship has this long to climb to where it is to keep, s. */
const CLIMB = 3;
/** The safe orbit is entered a little faster than a circular one, to rise from there. */
const RISE = 1.05;
/** Ways out of danger: how steeply up, radians, and how many ways round. */
const ESCAPE_CLIMBS = [0, 0.4, 0.9];
const ESCAPE_WAYS = 8;
/** A burn by the main engine and one by the thrusters may take at most these fractions of the period of the orbit there: the ship moves on meanwhile. */
const MOST_BURN = 0.1;
const MOST_PUSH = 0.25;
/** An escape may take this much longer than planned, s. */
const ESCAPE_LATE = 5;
/** Burns shorter than this are not worth it, s. */
const SHORTEST = 0.12;
/** Farther from the base than this many times where the approach began, or the radius of its orbit, the ship has to fly there again. */
const LOST = 4;
const LOST_ORBITS = 4;

type Vec = [number, number, number];
const map = (f: (k: number) => number): Vec => [f(0), f(1), f(2)];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: ArrayLike<number>) => Math.hypot(a[0], a[1], a[2]);
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** The angle from the main axis to d: from its forward end only for the main engine, else from either. */
const turnTo = (axis: ArrayLike<number>, d: Vec, engine: boolean) => {
  const cos = dot(axis, d) / (length(d) || 1);
  return Math.acos(Math.max(-1, Math.min(1, engine ? cos : Math.abs(cos))));
};

interface State { p: Vec; v: Vec }

interface Plan {
  stage: 'first' | 'coast' | 'second';
  /** Real seconds, on the clock of the steps: the start of the first burn, and the arrival. */
  start: number;
  arrival: number;
  side: number;
  /** The velocity the first burn leads to, as last worked out. */
  after: Vec;
  /** How long the first burn should take, s, and whether the main engine does it, and the second. */
  burn: number;
  engine: boolean;
  engine2: boolean;
  /** When the second burn should be over at the latest. */
  end: number;
  /** Not to the point but only into a safe orbit, to plan from there: turned from the way round it goes and up by these angles, see circular. */
  escape: { angle: number; climb: number } | null;
}

/** From this close to the base, km, and with no more speed relative to it than so many seconds of push, the approach can begin. */
const BEGIN = 15000;
const BEGIN_PUSH = 5;

/** Whether an approach can begin: distance and speed relative to the base, AU and AU/year; push: see pushAcceleration. */
export function canApproach(distance: number, speed: number, push: number, second: number): boolean {
  return distance * KM_PER_AU < BEGIN && speed < BEGIN_PUSH * push * second;
}

export type ApproachOutcome = 'flying' | 'arrived' | 'lost';

export class Approach {
  /** Where the main axis should point. */
  aim: Vec = [0, 0, 1];
  /** Which way the thrusters should push along it: forward 1, backward -1, or 0. */
  push: -1 | 0 | 1 = 0;
  /** Whether the main engine should fire instead. */
  fire = false;
  /** Real seconds until that should start, or stop when under way. */
  change = Infinity;
  /** Whether the ship is about to hit what the base orbits. */
  danger = false;
  /** Real seconds until the arrival, about; Infinity while it only leads into a safe orbit. */
  left = 0;

  private target = 0;
  private plan: Plan | null = null;
  private there = false;
  private farthest = 0;
  /** The step before which not to plan: the pilot is still letting go. */
  private quiet = 0;
  /** The push along the axis the current burn uses. */
  private sign: -1 | 1 = 1;
  private readonly second: number;
  private readonly acceleration: number;
  /** The main engine's. */
  private readonly thrust: number;

  private mu = 0;
  private radius = 0;
  /** The base: where it is now and how it moves, and the axis of its orbit. */
  private base: State = { p: [0, 0, 0], v: [0, 0, 0] };
  private normal: Vec = [0, 0, 1];
  private chord = 0;
  /** How much later or earlier the base is at the point, s. */
  private shift = 0;
  /** The base's orbit from shift before now: position and velocity every TRACK_STEP. */
  private readonly track = new Float64Array(6 * TRACK);

  /** thrust: the main engine's; dt: years per step. */
  constructor(private readonly bodies: Body[], thrust: number, dt: number) {
    this.second = dt / STEP_SECONDS;
    this.acceleration = pushAcceleration(thrust, dt) * KM_PER_AU * this.second ** 2;
    this.thrust = thrust * KM_PER_AU * this.second ** 2;
  }

  /** Whether it is flying a plan. */
  get busy(): boolean {
    return this.plan !== null;
  }

  /** Whether the main engine should do a burn that changes the velocity by size. */
  private strong(size: number): boolean {
    return size > ENGINE_FROM * this.acceleration && size > ENGINE_SHORTEST * this.thrust;
  }

  /** The acceleration of a burn by the main engine, or the thrusters. */
  private power(engine: boolean): number {
    return engine ? this.thrust : this.acceleration;
  }

  /** distance: from the base now, AU. */
  begin(target: number, distance: number): void {
    this.target = target;
    this.plan = null;
    this.there = false;
    this.stop();
    this.quiet = 0;
    this.farthest = Math.max(LOST * Math.max(Math.min(distance * KM_PER_AU, BEGIN), 5 * FARTHEST), 1.5 * distance * KM_PER_AU);
  }

  /**
   * Updates aim, push, change and left for the ship at the absolute step, with its main axis along
   * axis, its main engine firing or not, and its thrusters pushing along that by pushing (-1, 0 or 1) now.
   */
  update(future: Future, pos: ArrayLike<number>, vel: ArrayLike<number>, step: number, axis: ArrayLike<number>, engine: boolean, pushing: number): ApproachOutcome {
    this.look(future);
    const acceleration = pushing * this.acceleration + (engine ? this.thrust : 0);
    const parent = this.bodies[this.target].parent!, o = future.offset(0) + 3 * parent;
    const speedUnit = KM_PER_AU * this.second;
    const now: State = {
      p: map((k) => (pos[k] - future.positions[o + k]) * KM_PER_AU),
      v: map((k) => (vel[k] - future.velocity[3 * parent + k]) * speedUnit),
    };
    const clock = step * STEP_SECONDS;
    const distance = length(minus(now.p, this.base.p));
    if (distance > Math.max(this.farthest, LOST_ORBITS * length(this.base.p))) return 'lost';

    // What the pilot is told now, happens after REACTION; until then the engines go on as they are.
    const next = this.coast(now, REACTION).end;
    for (let k = 0; k < 3; k++) {
      next.v[k] += acceleration * axis[k] * REACTION;
      next.p[k] += (acceleration * axis[k] * REACTION ** 2) / 2;
    }

    // Falling: into a circular orbit.
    this.danger = false;
    if (!this.safe(next, clock)) {
      if (!this.plan?.escape || !this.burning) this.plan = this.escape(next, clock, axis);
      this.danger = !this.burning && !this.saves(this.plan, next, clock);
    }
    const { plan } = this;
    if (plan) {
      const done = this.follow(plan, next, clock, axis);
      if (!done) return 'flying';
      this.plan = null;
      this.quiet = clock + REACTION + 0.1;
    }
    this.stop();
    this.change = Infinity;
    if (clock < this.quiet) return this.there ? 'arrived' : 'flying';

    const relative = (length(minus(now.v, this.base.v)) / speedUnit) * KM_S_PER_AU_YEAR;
    const near = Math.min(NEAREST, 0.75 * this.chord);
    this.there = this.there
      ? distance > near / LEAVE && distance < FARTHEST * LEAVE && relative < MOST_SPEED
      : distance > near && distance < FARTHEST && relative < MOST_SPEED && this.stays(now, near);
    if (this.there) {
      this.left = 0;
      this.aim = map((k) => (this.base.p[k] - now.p[k]) / distance);
      return 'arrived';
    }
    this.plan = this.makePlan(next, clock, axis);
    // In a safe orbit, a better moment will come.
    if (!this.plan && this.lasts(next) && this.coast(next, DANGER, REACTION).closest > Math.min(BASE_CLEARANCE, 0.5 * this.chord)) {
      this.quiet = clock + LOOK_AGAIN;
      this.left = Infinity;
      this.aim = map((k) => (this.base.p[k] - now.p[k]) / distance);
      return 'flying';
    }
    this.plan ??= this.escape(next, clock, axis);
    this.follow(this.plan, next, clock, axis);
    return 'flying';
  }

  /** Follows the plan from next, where the ship is REACTION after clock. Returns whether it is finished, or no good any more. */
  private follow(plan: Plan, next: State, clock: number, axis: ArrayLike<number>): boolean {
    const t = clock + REACTION;
    const togo = plan.arrival - t;
    this.left = plan.escape ? Infinity : Math.max(0, togo);
    if (plan.stage === 'first') {
      const acceleration = this.power(plan.engine);
      const wait = Math.max(0, plan.start - t);
      // As if at once, in the middle of what is left of the burn: the direction hardly changes then as it goes on.
      const middle = wait + Math.max(0, Math.min(plan.burn, this.burning ? this.change : Infinity, togo - wait)) / 2;
      const at = middle > 0 ? this.coast(next, middle).end : next;
      const need = plan.escape ? minus(this.circular(at, plan.escape.angle, plan.escape.climb), at.v) : this.needed(at, t + middle - clock, togo - middle, plan.side, plan.after)
        ?? minus(plan.after, at.v);
      plan.after = map((k) => at.v[k] + need[k]);
      const size = length(need);
      if (wait > 0) {
        this.point(need, axis, plan.engine);
        this.stop();
        this.change = wait;
        return false;
      }
      if (!this.burning) this.point(need, axis, plan.engine);
      const along = dot(need, this.aim) * this.sign;
      // What is left has to get less as the burn goes on; else the plan runs away from the ship.
      const late = plan.escape ? ESCAPE_LATE : 1 + 0.25 * plan.burn;
      if (along / acceleration > plan.burn - (t - plan.start) + late) return true;
      if (along > (plan.escape && !plan.engine ? 0.2 : SHORTEST / 4) * acceleration && togo > 0) {
        // Small leftovers point anywhere: keep the direction for them.
        if (size > 0.8 * acceleration || plan.engine) this.correct(need, axis, plan.engine);
        this.go(plan.engine);
        this.change = along / acceleration;
        return false;
      }
      this.stop();
      if (plan.escape) return true;
      plan.stage = 'coast';
    }
    if (plan.stage === 'coast') {
      const { end } = this.coast(next, Math.max(0, togo));
      const goal = this.goal(plan.arrival - clock, plan.side);
      const need = minus(goal.v, end.v);
      if (!plan.engine2 || length(need) < ENGINE_SHORTEST * this.thrust / 2) plan.engine2 = this.strong(length(need));
      const burn = length(need) / this.power(plan.engine2);
      this.stop();
      this.change = Math.max(0, togo - burn / 2);
      if (togo > burn / 2) {
        if (length(minus(goal.p, end.p)) > MISS && this.change > LAST_CHANGE) return true;
        this.point(need, axis, plan.engine2);
        // No time to turn for it: something else, as long as there is time for that.
        return this.change > 1 && turnTo(axis, need, plan.engine2) / TURN_RATE > this.change + 0.5;
      }
      this.point(need, axis, plan.engine2);
      plan.stage = 'second';
      plan.end = clock + 1.3 * burn + 1.5;
    }
    const acceleration = this.power(plan.engine2);
    const need = minus(this.goal(REACTION, plan.side).v, next.v);
    const along = dot(need, this.aim) * this.sign;
    if (along <= (SHORTEST / 4) * acceleration || clock > plan.end) return true;
    if (length(need) > 0.8 * acceleration || plan.engine2) this.correct(need, axis, plan.engine2);
    this.go(plan.engine2);
    this.change = along / acceleration;
    return false;
  }

  /** The next burn is with the thrusters, that way along the main axis, or 0 for the main engine. */
  get next(): -1 | 0 | 1 {
    const { plan } = this;
    return !plan || (plan.stage === 'first' ? plan.engine : plan.engine2) ? 0 : this.sign;
  }

  private get burning(): boolean {
    return this.fire || this.push !== 0;
  }

  /** The main engine is to fire, or the thrusters to push. */
  private go(engine: boolean): void {
    this.fire = engine;
    this.push = engine ? 0 : this.sign;
  }

  private stop(): void {
    this.fire = false;
    this.push = 0;
  }

  /** Points along need during a burn. */
  private correct(need: Vec, axis: ArrayLike<number>, engine: boolean): void {
    if (turnTo(axis, need, engine) > HOLD) return;
    this.point(need, axis, engine, this.sign);
  }

  /** Points the end of the main axis that is nearer, or the one for sign, along need; for the main engine the forward one. */
  private point(need: Vec, axis: ArrayLike<number>, engine: boolean, sign?: -1 | 1): void {
    const size = length(need);
    if (size === 0) return;
    // While turning, no change of mind about which end.
    const cos = dot(need, axis) / size;
    this.sign = engine ? 1 : sign ?? (Math.abs(cos) < 0.2 ? this.sign : cos >= 0 ? 1 : -1);
    this.aim = map((k) => (this.sign * need[k]) / size);
  }

  /** The soonest arrival the pilot has the time to turn for, if any. */
  private makePlan(next: State, clock: number, axis: ArrayLike<number>): Plan | null {
    let best: Plan | null = null, bestTime = Infinity;
    for (const side of [1, -1]) {
      let guess: Vec | undefined;
      for (const coast of COASTS) {
        if (coast >= bestTime) break;
        // The turn to the first burn depends on its direction, and that on when its middle is.
        let wait = SETTLE;
        for (let pass = 0; pass < 5; pass++) {
          const at = this.coast(next, wait).end;
          const need = this.needed(at, REACTION + wait, coast, side, guess);
          if (!need) break;
          const engine = this.strong(length(need)), first = length(need) / this.power(engine);
          const v = map((k) => at.v[k] + need[k]);
          guess = v;
          const soonest = turnTo(axis, need, engine) / TURN_RATE + SETTLE + first / 2;
          if (soonest > wait + 0.2) {
            wait = soonest + 0.1;
            continue;
          }
          const path = this.coast({ p: at.p, v }, coast);
          const stop = minus(this.goal(REACTION + wait + coast, side).v, path.end.v);
          const engine2 = this.strong(length(stop)), second = length(stop) / this.power(engine2);
          const ahead = engine || dot(axis, need) >= 0 ? 1 : -1;
          const between = turnTo(map((k) => (ahead * need[k]) / length(need)), stop, engine2) / TURN_RATE + SETTLE;
          const time = wait + coast + second / 2;
          const most = (d: number, strong: boolean) => (strong ? MOST_BURN : MOST_PUSH) * 2 * Math.PI * Math.sqrt(d ** 3 / this.mu);
          if (first > most(length(at.p), engine) || second > most(length(path.end.p), engine2)) break;
          if ((first + second) / 2 + between < coast && first < coast && time < bestTime &&
            this.flies(next, wait, coast, need, stop, first, second)) {
            bestTime = time;
            best = { stage: 'first', start: clock + REACTION + wait - first / 2, arrival: clock + REACTION + wait + coast, side, after: v, burn: first, engine, engine2, end: 0, escape: null };
          }
          break;
        }
      }
    }
    return best;
  }

  /** Whether the ship, falling freely, stays up for a whole orbit. */
  private lasts(next: State): boolean {
    const r = length(next.p), energy = dot(next.v, next.v) / 2 - this.mu / r;
    if (energy >= 0) return false;
    const a = -this.mu / (2 * energy), period = 2 * Math.PI * Math.sqrt(a ** 3 / this.mu);
    return this.coast(next, Math.min(period, 120), 0).lowest > this.floor(next, FLOOR);
  }

  /**
   * Whether a plan keeps clear of everything, with its burns as long as they really are: the middle
   * of the first, need, after wait, that of the second, stop, coast later. They take first and second seconds.
   */
  private flies(next: State, wait: number, coast: number, need: Vec, stop: Vec, first: number, second: number): boolean {
    const floor = this.floor(next, CLEARANCE);
    const apart = Math.min(BASE_CLEARANCE, 0.5 * this.chord, 0.7 * length(minus(next.p, this.base.p)));
    let state = next, t = REACTION;
    const legs: [number, Vec | undefined][] = [
      [wait - first / 2, undefined],
      [first, map((k) => need[k] / first)],
      [coast - (first + second) / 2, undefined],
      [second, map((k) => stop[k] / second)],
      [STAY / 2, undefined],
    ];
    for (const [i, [seconds, push]] of legs.entries()) {
      if (seconds < 0.01) continue;
      const leg = this.coast(state, seconds, t, push);
      // Before the first burn nothing can be done about it.
      if (leg.lowest < floor || (i > 0 && (leg.falling < CLEARANCE * this.radius || leg.closest < apart))) return false;
      state = leg.end;
      t += seconds;
    }
    return true;
  }

  /**
   * No way there from here: into a circular orbit first, the way the ship already goes round. When that is not
   * safe or takes long, any velocity will do that keeps the ship up, to plan from there: steeper, or another way round.
   */
  private escape(next: State, clock: number, axis: ArrayLike<number>): Plan {
    let best: Plan | null = null, bestCost = Infinity;
    for (const climb of ESCAPE_CLIMBS) {
      for (let n = 0; n < ESCAPE_WAYS; n++) {
        for (const engine of [false, true]) {
          let wait = SETTLE, plan: Plan | null = null, cost = 0;
          for (let pass = 0; pass < 5; pass++) {
            const at = this.coast(next, wait).end, angle = (2 * Math.PI * n) / ESCAPE_WAYS;
            const after = this.circular(at, angle, climb), need = minus(after, at.v), size = length(need);
            const burn = size / this.power(engine), start = clock + REACTION + Math.max(0, wait - burn / 2);
            plan = { stage: 'first', start, arrival: start + 60, side: 1, after, burn, engine, engine2: false, end: 0, escape: { angle, climb } };
            // An engine too strong or too weak for the burn only if nothing else helps.
            cost = wait + burn + (engine === this.strong(size) ? 0 : 30) + 20 * climb + 10 * (1 - Math.cos((2 * Math.PI * n) / ESCAPE_WAYS));
            const soonest = turnTo(axis, need, engine) / TURN_RATE + SETTLE / 2 + burn / 2;
            // The direction goes round while the ship turns: it may never catch up.
            cost += 10 * Math.max(0, soonest - wait - 0.3);
            if (Math.abs(soonest - wait) < 0.1) break;
            wait = soonest;
          }
          const lowest = this.lowest(plan!, next, clock);
          if (lowest < this.floor(next, FLOOR)) cost += 1000 - (100 * lowest) / this.radius;
          // No turning back and forth between two about as good.
          const old = this.plan?.escape;
          if (old && old.climb === climb && old.angle === plan!.escape!.angle && this.plan!.engine === engine) cost -= 3;
          if (cost < bestCost) {
            bestCost = cost;
            best = plan;
          }
        }
      }
    }
    return best!;
  }

  /** How low the ship may come: radii from the centre, but from a low orbit a fraction of its altitude there. */
  private floor(from: State, radii: number): number {
    const { radius } = this;
    return radius + Math.min((radii - 1) * radius, FLOOR_ALTITUDE * Math.max(0, length(from.p) - radius));
  }

  /** Whether the ship stays above what the base orbits for DANGER, or to its arrival if that is sooner, the burn under way or planned included. */
  private safe(next: State, clock: number): boolean {
    const { plan } = this, floor = this.floor(next, FLOOR), t = clock + REACTION;
    const low = (from: State, seconds: number) => this.coast(from, Math.min(DANGER, Math.max(0.1, seconds)), 0).lowest > floor;
    if (!plan) return low(next, DANGER);
    if (plan.stage === 'second') return low({ p: next.p, v: this.goal(REACTION, plan.side).v }, DANGER);
    const togo = plan.escape ? DANGER : plan.arrival - t;
    if (plan.stage === 'coast') return low(next, togo);
    if (this.burning) return low({ p: next.p, v: plan.after }, togo);
    if (plan.escape) return this.saves(plan, next, clock);
    const wait = plan.start - t;
    if (wait > DANGER) return low(next, DANGER);
    const way = this.coast(next, Math.max(0.1, wait), 0);
    return way.lowest > floor && low({ p: way.end.p, v: plan.after }, togo - wait);
  }

  /** Whether an escape works: the ship is still up when its burn begins, and at the middle of it, and then stays so. */
  private saves(plan: Plan, next: State, clock: number): boolean {
    return this.lowest(plan, next, clock) > this.floor(next, FLOOR);
  }

  /** How low the ship comes with an escape. */
  private lowest(plan: Plan, next: State, clock: number): number {
    const wait = Math.max(0.1, plan.start - clock - REACTION);
    const before = this.coast(next, wait, 0);
    const burn = length(minus(plan.after, before.end.v)) / this.power(plan.engine);
    const middle = this.coast(next, wait + burn / 2, 0);
    return Math.min(middle.lowest, this.coast({ p: middle.end.p, v: plan.after }, DANGER, 0).lowest);
  }

  /**
   * The velocity of a circular orbit where the ship is, the way it already goes round, or if it hardly does, the way
   * the base does; turned from that by an angle, radians, and up by the angle climb.
   */
  private circular({ p, v }: State, angle: number, climb: number): Vec {
    const r = length(p), speed = RISE * Math.sqrt(this.mu / r);
    const own = cross(p, v);
    const way = cross(length(own) > 0.25 * r * speed ? own : this.normal, p), size = length(way) || 1;
    const along = map((k) => way[k] / size), up = map((k) => p[k] / r), side = cross(up, along);
    const level = speed * Math.cos(climb), rise = speed * Math.sin(climb);
    return map((k) => level * (Math.cos(angle) * along[k] + Math.sin(angle) * side[k]) + rise * up[k]);
  }

  /**
   * The change of velocity at from, at seconds from now, that brings the ship to the point after
   * coast more; null when none is found. guess: the velocity to begin with.
   */
  private needed(from: State, at: number, coast: number, side: number, guess: Vec = from.v): Vec | null {
    if (coast <= 0.5) return null;
    const goal = this.goal(at + coast, side).p;
    let v: Vec = [guess[0], guess[1], guess[2]];
    for (let i = 0; i < 6; i++) {
      const miss = minus(goal, this.coast({ p: from.p, v }, coast).end.p);
      if (length(miss) < 15) return minus(v, from.v);
      // Newton: how the end moves with each part of the velocity.
      const probe = 1 + 0.001 * length(v);
      const end = map((k) => goal[k] - miss[k]);
      const columns = [0, 1, 2].map((c) => {
        const w: Vec = [v[0], v[1], v[2]];
        w[c] += probe;
        const moved = this.coast({ p: from.p, v: w }, coast).end.p;
        return map((k) => (moved[k] - end[k]) / probe);
      });
      const [a, b, c] = columns, det = dot(a, cross(b, c));
      if (Math.abs(det) < 1e-9) return null;
      v = [
        v[0] + dot(miss, cross(b, c)) / det,
        v[1] + dot(a, cross(miss, c)) / det,
        v[2] + dot(a, cross(b, miss)) / det,
      ];
      if (!Number.isFinite(v[0] + v[1] + v[2])) return null;
    }
    return null;
  }

  /** The free fall, or with the thrusters' acceleration push, for seconds. lowest: the least distance from the centre; falling: the least while coming down, after CLIMB; closest: from the base, if it begins at seconds from now. */
  private coast(from: State, seconds: number, at?: number, push?: Vec): { end: State; lowest: number; falling: number; closest: number } {
    const p: Vec = [from.p[0], from.p[1], from.p[2]], v: Vec = [from.v[0], from.v[1], from.v[2]];
    const n = Math.max(2, Math.ceil(Math.abs(seconds) / 0.3)), h = seconds / n;
    let lowest = Infinity, falling = Infinity, closest = Infinity;
    for (let i = 0; i < n; i++) {
      // Drift, kick, drift.
      for (let k = 0; k < 3; k++) p[k] += (v[k] * h) / 2;
      const d = Math.max(length(p), 0.3 * this.radius), pull = (-this.mu / d ** 3) * h;
      for (let k = 0; k < 3; k++) {
        v[k] += pull * p[k] + (push ? push[k] * h : 0);
        p[k] += (v[k] * h) / 2;
      }
      if (at !== undefined) {
        lowest = Math.min(lowest, d);
        if ((i + 1) * h > CLIMB && dot(p, v) < 0) falling = Math.min(falling, d);
        closest = Math.min(closest, length(minus(p, this.baseAt(at + (i + 1) * h).p)));
      }
    }
    return { end: { p, v }, lowest, falling, closest };
  }

  /** Whether the ship, falling freely, stays about where it should be. */
  private stays(now: State, near: number): boolean {
    for (const t of [STAY / 2, STAY]) {
      const d = length(minus(this.coast(now, t).end.p, this.baseAt(t).p));
      if (d < near / 1.1 || d > FARTHEST * 1.1) return false;
    }
    return true;
  }

  /** The point the approach leads to and how it moves, seconds from now: where the base will be a little later (side 1) or was (-1). */
  private goal(seconds: number, side: number): State {
    return this.baseAt(seconds + side * this.shift);
  }

  /** The base, seconds from now (or before, down to -shift). */
  private baseAt(seconds: number): State {
    const { track } = this, x = Math.min(TRACK - 1.001, Math.max(0, (seconds + this.shift) / TRACK_STEP));
    const i = Math.floor(x), f = x - i, a = 6 * i, b = a + 6;
    // A cubic through both ends with their velocities.
    const f2 = f * f, f3 = f2 * f, h = TRACK_STEP;
    return {
      p: map((k) => (2 * f3 - 3 * f2 + 1) * track[a + k] + (f3 - 2 * f2 + f) * h * track[a + 3 + k]
        + (3 * f2 - 2 * f3) * track[b + k] + (f3 - f2) * h * track[b + 3 + k]),
      v: map((k) => track[a + 3 + k] * (1 - f) + track[b + 3 + k] * f),
    };
  }

  /** Reads the base's orbit. */
  private look(future: Future): void {
    const { target, base } = this, parent = this.bodies[target].parent!;
    const P = future.positions, V = future.velocity, o = future.offset(0);
    const unit = KM_PER_AU * this.second;
    base.p = map((k) => (P[o + 3 * target + k] - P[o + 3 * parent + k]) * KM_PER_AU);
    base.v = map((k) => (V[3 * target + k] - V[3 * parent + k]) * unit);
    this.mu = G * this.bodies[parent].mass * KM_PER_AU ** 3 * this.second ** 2;
    this.radius = this.bodies[parent].radius * KM_PER_AU;
    const h = cross(base.p, base.v), r = length(base.p);
    this.normal = map((k) => h[k] / length(h));
    this.chord = Math.min(DISTANCE, MOST_CHORD * r);
    this.shift = (2 * Math.asin(this.chord / (2 * r)) * r ** 2) / length(h);
    let state = this.coast(base, -this.shift).end;
    for (let i = 0; i < TRACK; i++) {
      this.track.set(state.p, 6 * i);
      this.track.set(state.v, 6 * i + 3);
      state = this.coast(state, TRACK_STEP).end;
    }
  }
}
