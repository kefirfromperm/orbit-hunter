import { Approach, canApproach } from './approach';
import type { Body } from './generate';
import { G } from './physics';
import { OrbitInsertion, REACTION, SETTLE, TURN_RATE } from './orbit';
import { ORBIT_ALTITUDE, orbitMeans, orbitRadius, orbitWay, pushAcceleration, STEP_SECONDS, tooHeavy } from './reach';

/**
 * Guidance to a chosen body, for a person to fly: into a circular orbit low above a
 * planet or moon, or to a stop near a body without a low orbit a person could fly. Many moons are too
 * light for the main engine (a tap on it is a good part of the orbital speed): there it leads to a
 * stop, and from that into the orbit with the maneuvering thrusters. It says where to point the main axis and when to fire.
 *
 * A person cannot turn fast, so the guidance never asks for that: while the engine is to fire the
 * direction hardly moves, and as soon as a burn is over it is the next burn's, with fire false and
 * the time in the plan to turn there from where the main axis points, at TURN_RATE at most.
 *
 * The flight there (the cruise) is two burns, each in a direction of its own: one to speed up, a
 * turn, one to slow down. With the first burn's direction and length a, and the second's b, that
 * is a shooting problem: find a and b such that the ship ends up at the gate, ρ(T) = r·w, where w
 * is across b, moving along -b at the speed v there (ρ the position relative to the body, r the
 * gate's radius). So the ship brakes on a line that passes beside the body, and is left moving
 * sideways, on an orbit that comes down to about orbitRadius: if it brakes badly it misses the
 * body. From there OrbitInsertion takes over. At a body too light for the main engine, v is 0.
 * Levenberg–Marquardt solves it, with the Jacobian by finite differences; paths into the target
 * before the end, or into any other body, are penalized.
 *
 * Once the first burn is over there is the turn's length to choose instead, and the direction of
 * the second burn may drift slowly over its length to make up for errors; faster drift is
 * penalized against missing the gate, which need not be met well.
 *
 * Each trial flight is integrated with RK4 under the gravity of the stars, the planets and the
 * target's family (its moons, or its planet and sibling moons). Where the bodies will be is known
 * exactly for the next couple of minutes (the simulation runs that far ahead); past that it is
 * extrapolated, not simulated: each body follows the Kepler orbit, around what it orbits, through
 * its last known position and velocity (stars around their centre of mass, which drifts in a
 * straight line; planets around that centre; moons around their planet). The extrapolation is
 * rough; but the solution is found again every frame from the actual state, warm-started from the
 * last one, so the errors are corrected on the way.
 */

/** RK4 steps per trial flight: the turn to the first burn, that burn, the turn to the second, and that. */
const AIM_STEPS = 32;
const BURN1_STEPS = 32;
const TURN_STEPS = 24;
const BURN2_STEPS = 64;
const STEPS = AIM_STEPS + BURN1_STEPS + TURN_STEPS + BURN2_STEPS;
/**
 * The extrapolation is tabulated once per frame, exactly (Kepler), then interpolated (cubic
 * Hermite, from positions and velocities): at least this many entries per orbital period of the
 * fastest body, over at least MIN_TABLE_SPAN times the current time to arrive.
 */
const TABLE_PER_PERIOD = 24;
const MIN_TABLE = 256;
const MAX_TABLE = 4096;
const MIN_TABLE_SPAN = 1.5;
/** Levenberg–Marquardt iterations: for a new target, and per frame afterwards. */
const COLD_ITERATIONS = 60;
const WARM_ITERATIONS = 4;
/** Finite-difference step for the Jacobian, relative to the unknowns' scale. */
const FD_STEP = 1e-6;
/** Residual norm below which a solution is shown: for the whole flight, and once braking. */
const TOLERANCE = 5e-3;
const BRAKE_TOLERANCE = 3;
/** The gate, in the target's radii from its centre, and at most this fraction of its Hill radius. */
const GATE_RADII = 2.5;
const GATE_HILL = 0.6;
const MIN_GATE_RADII = 1.25;
/** The same for the alien base, which is tiny: a stop at a safe distance to shoot from. */
const BASE_GATE_RADII = 12;
/** And from a base around a moon, farther than the moon's centre by this many of the moon's radii. */
const MOON_STOP_RADII = 2;
/**
 * A stop near a body too light for the main engine is at least as far from its surface as the engine takes
 * the ship in this time, real seconds, or this fraction of the way to a heavier body if that is
 * less; and the ship has stopped when the engine would do the rest in STOPPED real seconds.
 */
const STOP_SECONDS = 2;
const STOP_FRACTION = 0.2;
/**
 * Where the thrusters are to go on from there, it is at least this many radii out, for they need time
 * before the ship falls; but no farther than where tides pull this fraction of what the thrusters do.
 */
const PUSH_GATE_RADII = 8;
const PUSH_TIDE = 0.25;
const STOPPED = 0.25;
/**
 * A ship at rest this near, as far as the engine takes it in this time, real seconds, has arrived too: closer
 * in the engine is too strong for a pilot's reactions, and the maneuvering thrusters do better.
 */
const ENGINE_SECONDS = 1.2;
/**
 * A new flight of two burns to a base from closer than this is no use: its burns would be hardly longer
 * than the pilot's reactions, and miss by about as much as they cover. There the
 * approach begins at once, whatever the ship's motion. That is as far as the engine takes the ship in HOP_SECONDS, real seconds, but
 * no farther than the thrusters take it, there and stopping, in HOP_PUSH_SECONDS, nor than where
 * tides hardly bother them: this fraction of the Hill radius of what the base orbits, or where they pull
 * PUSH_TIDE of what the thrusters do. From an orbit around what the base orbits it is always so, up to HOP_ORBITS
 * times as far out as the base.
 */
const HOP_ORBITS = 3;
const HOP_SECONDS = 4.5;
const HOP_PUSH_SECONDS = 40;
const HOP_HILL = 0.4;
/**
 * The path keeps this many radii from the centre of every other body, stars farther. Going deeper
 * costs (in the residuals) the depth in radii, squared and summed over the nodes, so a path through
 * a body is pushed out; a path that still hits one is no solution.
 */
const CLEARANCE = 1.5;
const STAR_CLEARANCE = 2;
const TARGET_CLEARANCE = 1.3;
/** That is a preference; a path this many radii from every other body's centre is still good. */
const MIN_CLEARANCE = 1.1;
/** The path being flown is kept as long as it has this much. */
const KEEP_CLEARANCE = 1.03;
/** The clearance penalty's weight against the ends' misses: for the whole flight, and once braking. */
const INTRUSION_WEIGHT = 0.03;
const BRAKE_INTRUSION_WEIGHT = 1;
/** Until the first burn is over the plan has the second one begin early by this fraction of it: the pilot's reserve. */
const RESERVE = 0.1;
/** Drift of the braking direction, radians per real second, as bad as missing the gate by its tolerance. */
const DRIFT_RATE = (1 * Math.PI) / 180;
/** The gate's tolerance: fractions of its radius and of the circular speed there. */
const GATE_MISS = 0.1;
const GATE_SPEED_MISS = 0.1;
/** Far away the tolerance is this fraction of how far, and how fast, the engine takes the ship in the time left. */
const FAR_MISS = 1e-3;
/**
 * Braking starts with this much time to spare, real seconds and a fraction of the burn; it pauses
 * when there is SPARE_MAX times as much.
 */
const SPARE = 0.4;
const SPARE_FRACTION = 0.05;
const SPARE_MAX = 4;
/**
 * While the engine fires, the direction turns no faster than this, radians per real second; when
 * it would have to turn by more than MAX_SWING at once, the engine goes off for the turn.
 */
const FIRING_TURN_RATE = (3 * Math.PI) / 180;
const MAX_SWING = (10 * Math.PI) / 180;
/** The last of a burn, real seconds, is flown without changing direction any more. */
const HOLD_SECONDS = 3;
/** Within this many gate radii a bound ship goes for the orbit at once. */
const NEAR_GATE = 1.6;
/** The ship fires in a direction once it points within this angle of it, radians. */
const AIMED = (5 * Math.PI) / 180;
/**
 * The way the ship is heading must keep this many radii from the centre of every body but the target.
 * If it does not, the ship evades as soon as evading could no longer keep it EVADE_CLEARANCE radii away,
 * and until it coasts past at LEAVE_CLEARANCE radii.
 */
const HIT_CLEARANCE = 1.05;
const EVADE_CLEARANCE = 2;
/** In a low orbit, leaving it, no closer than this fraction of the altitude is close enough. */
const LOW_FRACTION = 0.5;
const lowered = (clearance: number, distance: number) => Math.min(clearance, 1 + LOW_FRACTION * Math.max(0, distance - 1));
const LEAVE_CLEARANCE = 1.12;
/** Another way out must be this many radii better than the one the ship already turns to. */
const EVADE_LOYALTY = 0.4;
/** How far ahead that looks, real seconds, and in how many steps. */
const EVADE_SECONDS = 20;
const EVADE_STEPS = 160;
/** The pilot may stop braking this many steps late. */
const LATE_STEPS = 6;
/**
 * Frames without a solution after which the solver starts afresh, from the next first guess; the
 * last solution stays shown for the first HOLD_FRAMES of them.
 */
const RETRY_FRAMES = 30;
const HOLD_FRAMES = 10;
/** Time scales of the successive first guesses, times the one the guess picks. */
const COLD_SCALES = [1, 1.5, 0.7, 2.5];
/** How far later attempts swing out sideways, as a fraction of the first burn. */
const SWING = 0.4;
/** Braking for want of a path starts at this many times the stopping distance. */
const BRAKE_MARGIN = 3;

/** a and b; or, once braking, b, the turn's length and the direction's drift. */
const UNKNOWNS = 7;
const CRUISE_UNKNOWNS = 6;
const RESIDUALS = 10;
const INTRUSION = 6;
/** The most points the planned path has. */
export const PATH_CAPACITY = 2 * STEPS + 1;

export type GuidanceStatus =
  /** No target. */
  | 'none'
  /** direction, time and path hold the solution. */
  | 'ok'
  /** The engine is too weak against the target's gravity for the orbit. */
  | 'weak'
  /** No solution found (yet). */
  | 'failed'
  /** In orbit, or stopped near a body without one to fly to: the rest is the pilot's, until select(). */
  | 'arrived'
  /**
   * No path found yet, and the ship closing on the target fast: direction is the way to brake,
   * against that motion. A slower ship is an easier problem; the planning goes on meanwhile.
   */
  | 'brake'
  /** About to hit a body, threat: direction is the way to evade it. */
  | 'evade';

/** What the ship is doing under status 'ok'. */
export type GuidancePhase = 'accelerate' | 'slow' | 'orbit' | 'approach';

/**
 * The bodies' known future (the Ephemeris): positions for now and the next length - 1 steps, and
 * velocities now.
 */
export interface Future {
  readonly length: number;
  readonly positions: Float64Array;
  readonly velocity: Float64Array;
  offset(k: number): number;
}

/** A body's extrapolated motion past the known future: a Kepler orbit around an anchor. */
interface Track {
  /** Index of the body. */
  body: number;
  /** Index of the anchor's track, earlier in the list; -1 for the stars' centre of mass. */
  anchor: number;
  /** Position and velocity relative to the anchor at the end of the known future. */
  r0: [number, number, number];
  v0: [number, number, number];
  /** Gravitational parameter of the relative orbit. */
  muOrbit: number;
  /** Orbital period, years; Infinity when unbound or still. */
  period: number;
  /** The body's own gravitational parameter and radius, and how far from its centre to keep. */
  mu: number;
  radius: number;
  keep: number;
  /** How many radii from it the ship is now. */
  now: number;
}

/** The main engine, or the thrusters, and which way they push. */
export type Thrust = 'engine' | 'forward' | 'backward';

export class Guidance {
  target: number | null = null;
  status: GuidanceStatus = 'none';
  phase: GuidancePhase = 'accelerate';
  /** Whether it leads into an orbit, not just to a stop. */
  orbits = false;
  /** If not, whether that is because no low orbit would hold. */
  unstable = false;
  /** Whether the main engine does it all the way; else the thrusters do the last part. */
  private byEngine = false;
  /** Whether those are decided for this target. */
  private judged = false;
  /** Unit vector, world frame: where to point the main axis for this burn or, when not firing, the next. */
  readonly direction = new Float64Array(3);
  /** Whether the engine should fire now, along direction (else coast, and turn there). */
  fire = false;
  /** Which way the maneuvering thrusters should push now: forward 1, backward -1, or 0. */
  push: -1 | 0 | 1 = 0;
  /** What the burn under way or, when there is none, the next one is done with; null when not known. */
  next: Thrust | null = null;
  /** Time until fire, or push, changes, simulated years; Infinity when not known. */
  change = Infinity;
  /** Whether the plan needs more than the engine has: the pilot fell behind it. */
  late = false;
  /** Time to arrive, simulated years. */
  time = 0;
  /** The planned path: positions relative to the ship now, world frame, pathCount of them. */
  readonly path = new Float64Array(3 * PATH_CAPACITY);
  /** When the ship is at each point of the path, simulated years from now. */
  readonly pathTimes = new Float64Array(PATH_CAPACITY);
  pathCount = 0;
  /** Residual norm of the last solve. */
  residual = NaN;

  private readonly bodies: Body[];
  /** The engine's thrust, AU/year². */
  private readonly thrust: number;
  private readonly dt: number;
  /** A real second at normal time speed, simulated years. */
  private readonly second: number;
  private readonly insertion: OrbitInsertion;
  /** The same with the thrusters. */
  private readonly gentle: OrbitInsertion;
  private readonly approach: Approach;

  /**
   * Unknowns. Accelerating: a (3) and b (3), the burns' directions times their lengths in years.
   * Slowing: b (3), the drift of its direction over its length (3), and the turn's length, years.
   */
  private readonly z = new Float64Array(UNKNOWNS);
  private readonly unknownScale = new Float64Array(UNKNOWNS);
  private unknowns = CRUISE_UNKNOWNS;
  private warm = false;
  private lastStep = 0;
  private failures = 0;
  private attempt = 0;
  /** The ship's main axis. */
  private axis: ArrayLike<number> = [0, 0, -1];
  /** The clearance penalty's weight; it falls while it is all that keeps a safe path from its end. */
  private intrusionWeight = INTRUSION_WEIGHT;
  /** The weighted clearance penalty of the last solution. */
  private intrusion = 0;
  /** Whether the ship is on the second burn, and not pausing it. */
  private braking = false;
  /** Whether the ship evades a body, and which, its index in the bodies, or -1. */
  private evading = false;
  threat = -1;
  /** Whether the engine fires now, and the step at which fire last changed. */
  private engine = false;
  private told = 0;

  // The problem being solved this frame.
  private tracks: Track[] = [];
  private targetTrack = 0;
  private readonly com0 = new Float64Array(3);
  private readonly comV = new Float64Array(3);
  private readonly shipPos = new Float64Array(3);
  private readonly shipVel = new Float64Array(3);
  private readonly rho0 = new Float64Array(3);
  private readonly sigma0 = new Float64Array(3);
  /** The gate: its radius, the speed there, the circular speed there, and the side of the body. */
  private radius = 0;
  private gateSpeed = 0;
  private circular = 0;
  private readonly side = new Float64Array(3);
  /** The target's Hill radius: how far its own gravity holds. */
  private hill = Infinity;
  /** How far from a base the approach begins without a flight there first; 0 for other targets. */
  private hop = 0;
  /** How far from it tides hardly bother the thrusters. */
  private calm = Infinity;
  /** Residual scales. */
  private lengthScale = 1;
  private speedScale = 1;
  /** The time a trial flight takes, and its turn. */
  private total = 1;
  private turn = 0;

  // The tabulated extrapolation: positions and velocities, every tableStep years, tableSize of them.
  private table = new Float64Array(0);
  private tableStep = 0;
  private tableSize = 0;
  private minPeriod = Infinity;

  private readonly pos: Float64Array;
  private readonly vel: Float64Array;
  private readonly a = new Float64Array(3);
  private relative = new Float64Array(0);
  /** The bodies' known future this frame, and how far it reaches, years. */
  private future!: Future;
  private window = 0;

  /** thrust: engine acceleration, AU/year²; dt: simulated years per step. */
  constructor(bodies: Body[], thrust: number, dt: number) {
    this.bodies = bodies;
    this.thrust = thrust;
    this.dt = dt;
    this.second = dt / STEP_SECONDS;
    this.insertion = new OrbitInsertion(bodies, thrust, pushAcceleration(thrust, dt), dt);
    this.gentle = new OrbitInsertion(bodies, thrust, pushAcceleration(thrust, dt), dt, true);
    this.approach = new Approach(bodies, thrust, dt);
    this.pos = new Float64Array(3 * bodies.length);
    this.vel = new Float64Array(3 * bodies.length);
  }

  select(target: number | null): void {
    this.target = target;
    this.judged = false;
    this.warm = false;
    this.failures = 0;
    this.attempt = 0;
    this.fire = false;
    this.push = 0;
    this.late = false;
    this.evading = false;
    this.threat = -1;
    this.phase = 'accelerate';
    this.status = target === null ? 'none' : 'failed';
    this.pathCount = 0;
  }

  /**
   * Solves for the current state: the bodies' known future, the ship's position and velocity, and
   * the absolute step, the ship's main axis, whether the engine fires, and which
   * way the thrusters push along that axis (-1, 0 or 1).
   */
  update(future: Future, shipPos: ArrayLike<number>, shipVel: ArrayLike<number>, step: number, axis: ArrayLike<number>, engine: boolean, pushing: number): void {
    const fire = this.fire;
    this.follow(future, shipPos, shipVel, step, axis, engine, pushing);
    if (this.fire !== fire) this.told = step;
    this.next = this.nextThrust();
  }

  /** What next is to say. */
  private nextThrust(): Thrust | null {
    const way = (sign: number): Thrust => (sign > 0 ? 'forward' : 'backward');
    if (this.status !== 'ok' && this.status !== 'brake' && this.status !== 'evade') return null;
    if (this.fire) return 'engine';
    if (this.push !== 0) return way(this.push);
    if (this.change === Infinity) return null;
    if (this.phase === 'approach') return this.approach.next === 0 ? 'engine' : way(this.approach.next);
    const insertion = this.byEngine ? this.insertion : this.gentle;
    return this.phase === 'orbit' && insertion.thrusters ? way(insertion.sign) : 'engine';
  }

  private follow(future: Future, shipPos: ArrayLike<number>, shipVel: ArrayLike<number>, step: number, axis: ArrayLike<number>, engine: boolean, pushing: number): void {
    this.axis = axis;
    this.engine = engine;
    const positions = future.positions, offset = future.offset(0), velocities = future.velocity;
    const { target } = this;
    // Near a base it goes on, for the ship may drift away again.
    if (target === null || (this.status === 'arrived' && this.phase !== 'approach')) return;
    const body = this.bodies[target];
    if (tooHeavy(body, this.thrust)) {
      this.status = 'weak';
      this.pathCount = 0;
      return;
    }
    const elapsed = Math.max(0, step - this.lastStep) * this.dt;
    this.lastStep = step;
    const p = offset + 3 * target;
    // Told to stop the engine, the pilot has not yet: what it does until then is as good as done.
    const lead = REACTION * this.second;
    const still = engine && !this.fire ? Math.max(0, lead - (step - this.told) * this.dt) : 0;
    for (let k = 0; k < 3; k++) {
      this.shipPos[k] = shipPos[k];
      this.shipVel[k] = shipVel[k] + still * this.thrust * axis[k];
      this.rho0[k] = shipPos[k] - positions[p + k];
      this.sigma0[k] = shipVel[k] - velocities[3 * target + k];
    }
    this.future = future;
    this.window = (future.length - 1) * this.dt;
    this.setGate(body, target);

    const distance = Math.hypot(...this.rho0), speed = Math.hypot(...this.sigma0);
    // The speed left if the pilot is told to stop the engine now.
    const stopping = engine && this.fire ? Math.hypot(...this.sigma0.map((x, k) => x + lead * this.thrust * axis[k])) : speed;
    const mu = G * body.mass;
    if (this.byEngine) {
      const bound = speed * speed < (1.8 * mu) / distance;
      const tight = speed * speed < (1.2 * mu) / distance;
      // Down to the speed for the way down from here: more braking would drop the ship on the body.
      const low = orbitRadius(body.radius, this.hill);
      const slow = speed < 1.05 * Math.sqrt((2 * mu * low) / (distance * (distance + low))) + LATE_STEPS * this.thrust * this.dt;
      if ((this.phase === 'accelerate' && bound && distance < NEAR_GATE * this.radius)
        || (this.phase === 'slow' && (slow || (tight && !this.braking)) && distance < 2 * NEAR_GATE * this.radius)) this.startOrbit(target);
    } else if (body.kind === 'base' && this.phase !== 'approach' && !this.evading && canApproach(distance, Math.min(speed, stopping), pushAcceleration(this.thrust, this.dt), this.second)) {
      this.phase = 'approach';
      this.approach.begin(target, distance);
    } else if (distance < this.hop && this.phase !== 'approach' && (!this.warm || this.status === 'failed')) {
      // A flight under way goes on; a new one is not worth it this near.
      this.evading = false;
      this.phase = 'approach';
      this.approach.begin(target, distance);
    } else if (distance < Math.max(NEAR_GATE * this.radius, this.hop, Math.min((this.thrust * (ENGINE_SECONDS * this.second) ** 2) / 2, this.orbits ? 2 * this.calm : Infinity)) && this.phase !== 'approach' && !this.evading
      && Math.min(speed, stopping) < STOPPED * this.thrust * this.second) {
      if (body.kind === 'base') {
        this.phase = 'approach';
        this.approach.begin(target, distance);
      } else if (!this.orbits) {
        this.arrive();
        return;
      } else if (this.phase !== 'orbit' && !this.slowing(engine)) this.startOrbit(target);
    } else if (this.orbits && this.phase !== 'orbit' && !this.evading && distance < 0.5 * this.hill && speed * speed < (1.6 * mu) / distance) {
      this.startOrbit(target);
    }
    if (this.phase === 'orbit') {
      if (this.steerOrbit(future, shipPos, shipVel, step)) return;
      // Thrown out: fly there again.
      this.push = 0;
      this.phase = 'accelerate';
      this.warm = false;
    }
    if (this.phase === 'approach') {
      if (this.steerApproach(future, shipPos, shipVel, step, pushing)) return;
      this.phase = 'accelerate';
      this.warm = false;
      this.push = 0;
    }
    this.cruise(elapsed, distance, speed);
    // (The cruise may have gone over to the orbit phase, which looks after itself.)
    if ((this.phase as GuidancePhase) !== 'orbit') this.evade();
  }

  /** Whether the main engine is still at braking the ship, and that still slows it: what it leaves takes the thrusters long. */
  private slowing(engine: boolean): boolean {
    if (!engine || !this.fire) return false;
    const left = this.sigma0.map((x, k) => x + REACTION * this.second * this.thrust * this.axis[k]);
    return left[0] * this.axis[0] + left[1] * this.axis[1] + left[2] * this.axis[2] < 0;
  }

  /**
   * Turns the ship away from a body it is about to hit, whatever the plan says: the plan may be late,
   * or there may be none. Only at the last moment, for most often a plan in time does better.
   */
  private evade(): void {
    const { bodies, future, shipPos, shipVel, second, axis } = this;
    const still = this.engine && !this.evading ? REACTION * second : 0;
    const offset = future.offset(0), P = future.positions, V = future.velocity;
    const planned = this.status === 'ok' || this.status === 'brake';
    let worst = Infinity, away: number[] | null = null, body = -1;
    for (let i = 0; i < bodies.length; i++) {
      if (i === this.target || bodies[i].kind === 'base') continue;
      const { radius, mass } = bodies[i];
      const r = [0, 1, 2].map((k) => shipPos[k] - P[offset + 3 * i + k]);
      const v = [0, 1, 2].map((k) => shipVel[k] - V[3 * i + k]);
      const d = Math.hypot(...r), s = Math.hypot(...v);
      // Out of reach.
      if (d - 2 * radius > (s + this.thrust * EVADE_SECONDS * second) * EVADE_SECONDS * second) continue;
      /** How close it gets, in radii, if the ship coasts, burns along u and coasts again. */
      const closest = (u: ArrayLike<number>, wait: number, burn: number, still = 0) => {
        const h = (EVADE_SECONDS * second) / EVADE_STEPS;
        let [x, y, z] = r, [vx, vy, vz] = v, least = d;
        // Until the pilot reacts the engine goes on as it is.
        vx += still * this.thrust * axis[0]; vy += still * this.thrust * axis[1]; vz += still * this.thrust * axis[2];
        for (let n = 0; n < EVADE_STEPS; n++) {
          const e = Math.hypot(x, y, z), g = (-G * mass) / (e * e * e), t = n * h;
          const a = t >= wait && t < wait + burn ? this.thrust : 0;
          vx += (g * x + a * u[0]) * h; vy += (g * y + a * u[1]) * h; vz += (g * z + a * u[2]) * h;
          // The closest point of the straight step.
          const w2 = vx * vx + vy * vy + vz * vz;
          const q = w2 > 0 ? Math.min(h, Math.max(0, -(x * vx + y * vy + z * vz) / w2)) : 0;
          least = Math.min(least, Math.hypot(x + q * vx, y + q * vy, z + q * vz));
          if (least < radius) break;
          x += vx * h; y += vy * h; z += vz * h;
        }
        return least / radius;
      };
      const turning = this.delay(this.direction);
      const heading = planned && !this.evading
        ? closest(this.direction, this.fire ? turning : Math.max(turning, this.change), this.fire ? this.change + REACTION * second : this.burnLeft())
        : closest(this.direction, 0, 0);
      if (heading >= lowered(this.evading ? LEAVE_CLEARANCE : HIT_CLEARANCE, d / radius) || heading >= worst) continue;
      // The ways out: up, across the motion, against it, and between those.
      const up = r.map((x) => x / d), back = v.map((x) => -x / (s || 1));
      const along = up[0] * back[0] + up[1] * back[1] + up[2] * back[2];
      const across = up.map((x, k) => x - along * back[k]), size = Math.hypot(...across) || 1;
      const side = across.map((x) => x / size);
      let best = -Infinity, way = up;
      // Across the motion on every side, for the nearest to where the ship points saves turning.
      const over = [back[1] * side[2] - back[2] * side[1], back[2] * side[0] - back[0] * side[2], back[0] * side[1] - back[1] * side[0]];
      const ways = [up, back];
      for (let n = 0; n < 12; n++) {
        const cos = Math.cos((n * Math.PI) / 6), sin = Math.sin((n * Math.PI) / 6);
        for (const c of [0, 0.6, 1.5]) ways.push(side.map((x, k) => (cos * x + sin * over[k] + c * back[k]) / Math.hypot(1, c)));
      }
      if (this.evading) ways.unshift(Array.from(this.direction));
      for (const u of ways) {
        const clearance = closest(u, this.delay(u), Infinity, still);
        if (clearance > best + 0.02) {
          // Rather go on the way it already turns than change it for little.
          best = this.evading && best === -Infinity ? clearance + EVADE_LOYALTY : clearance;
          way = u;
        }
      }
      if (!this.evading && best > EVADE_CLEARANCE) continue;
      worst = heading; away = way; body = i;
    }
    this.evading = away !== null;
    this.threat = body;
    if (!away) return;
    this.direction.set(away);
    this.fire = true;
    this.change = Infinity;
    this.late = false;
    this.status = 'evade';
    this.pathCount = 0;
    // Afterwards it plans afresh.
    this.warm = false;
    this.phase = 'accelerate';
    this.braking = false;
  }

  /** How long the next burn of the plan is, years. */
  private burnLeft(): number {
    return Math.hypot(this.z[0], this.z[1], this.z[2]);
  }

  private arrive(): void {
    this.status = 'arrived';
    this.fire = false;
    this.push = 0;
    this.pathCount = 0;
  }

  private startOrbit(target: number): void {
    this.phase = 'orbit';
    this.warm = false;
    this.late = false;
    this.fire = false;
    (this.byEngine ? this.insertion : this.gentle).begin(target, this.hill, this.lastStep, this.engine, Math.hypot(...this.rho0));
  }

  /** The gate for the target, and which side of it to pass. */
  private setGate(body: Body, target: number): void {
    const { bodies, future, rho0 } = this;
    const mu = G * body.mass;
    // The Hill radius against the bodies that pull the target most, and the gap to the nearest.
    const P = future.positions, now = future.offset(0);
    let hill = Infinity, gap = Infinity;
    // Next to a base around a moon there is no room to stop: the ship stops outside the moon and the base's orbit.
    const moon = body.kind === 'base' && body.parent !== null && bodies[body.parent].kind === 'moon' ? body.parent : null;
    let outside = 0;
    for (let j = 0; j < bodies.length; j++) {
      if (j === target || bodies[j].mass <= body.mass) continue;
      const d = Math.hypot(...[0, 1, 2].map((k) => P[now + 3 * j + k] - P[now + 3 * target + k]));
      if (j === moon) {
        outside = d + MOON_STOP_RADII * bodies[j].radius;
        continue;
      }
      hill = Math.min(hill, d * Math.cbrt(body.mass / (3 * bodies[j].mass)));
      gap = Math.min(gap, d - bodies[j].radius);
    }
    this.hop = 0;
    if (body.kind === 'base' && body.parent !== null) {
      const parent = bodies[body.parent];
      let hold = Infinity;
      for (const [j, other] of bodies.entries()) {
        if (other.mass <= parent.mass) continue;
        const d = Math.hypot(...[0, 1, 2].map((k) => P[now + 3 * j + k] - P[now + 3 * body.parent! + k]));
        hold = Math.min(hold, d * Math.cbrt(parent.mass / (3 * other.mass)));
      }
      const push = pushAcceleration(this.thrust, this.dt);
      this.hop = Math.min((this.thrust * (HOP_SECONDS * this.second) ** 2) / 2, push * (HOP_PUSH_SECONDS * this.second / 2) ** 2,
        Math.max(HOP_HILL * hold, (PUSH_TIDE * push * hold ** 3) / (G * parent.mass)));
      const out = (from: ArrayLike<number>) => Math.hypot(...[0, 1, 2].map((k) => from[k] - P[now + 3 * body.parent! + k]));
      if (out(this.shipPos) < Math.min(HOP_ORBITS * out([0, 1, 2].map((k) => P[now + 3 * target + k])), HOP_HILL * hold)) this.hop = Infinity;
    }
    const low = orbitRadius(body.radius, hill);
    // Decided once: the Hill radius changes a little on the way.
    if (!this.judged) {
      const means = body.kind === 'base' ? null : orbitMeans(body, hill, this.thrust, this.dt);
      this.byEngine = means === 'engine';
      this.orbits = this.byEngine || means === 'thrusters';
      this.unstable = means === 'unstable';
      this.judged = true;
    }
    if (this.byEngine) {
      this.radius = Math.max(MIN_GATE_RADII * body.radius, Math.min(GATE_RADII * body.radius, GATE_HILL * hill));
      this.radius = Math.max(this.radius, body.radius + 2 * ORBIT_ALTITUDE);
    } else {
      const far = Math.min((this.thrust * (STOP_SECONDS * this.second) ** 2) / 2, STOP_FRACTION * gap);
      if (this.orbits) {
        this.calm = (PUSH_TIDE * pushAcceleration(this.thrust, this.dt) * hill ** 3) / mu;
        this.radius = Math.max(GATE_RADII * body.radius, Math.min(Math.max(body.radius + far, PUSH_GATE_RADII * body.radius), this.calm, STOP_FRACTION * gap));
      } else this.radius = Math.max((body.kind === 'base' ? BASE_GATE_RADII : GATE_RADII) * body.radius, body.radius + far, outside);
    }
    this.hill = hill;
    this.circular = Math.sqrt(mu / this.radius);
    this.gateSpeed = this.byEngine ? this.circular * Math.sqrt((2 * low) / (this.radius + low)) : 0;
    if (this.warm || this.phase === 'orbit') return;
    // Pass on the side that puts the ship on an orbit the way round orbitWay says. Further attempts try the
    // other sides.
    const r = Math.hypot(...rho0);
    const inward = Array.from(rho0, (x) => -x / r);
    const centre = body.parent;
    const R = [0, 1, 2].map((k) => P[now + 3 * target + k] - (centre === null ? 0 : P[now + 3 * centre + k]));
    const V = [0, 1, 2].map((k) => future.velocity[3 * target + k] - (centre === null ? 0 : future.velocity[3 * centre + k]));
    const spin = [R[1] * V[2] - R[2] * V[1], R[2] * V[0] - R[0] * V[2], R[0] * V[1] - R[1] * V[0]];
    let across = [spin[1] * inward[2] - spin[2] * inward[1], spin[2] * inward[0] - spin[0] * inward[2], spin[0] * inward[1] - spin[1] * inward[0]];
    let length = Math.hypot(...across);
    if (!(length > 0.05 * Math.hypot(...spin))) {
      const axis = Math.abs(inward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      across = [axis[1] * inward[2] - axis[2] * inward[1], axis[2] * inward[0] - axis[0] * inward[2], axis[0] * inward[1] - axis[1] * inward[0]];
      length = Math.hypot(...across);
    }
    const u = across.map((x) => (-orbitWay(body.radius, hill) * x) / length);
    const w = [inward[1] * u[2] - inward[2] * u[1], inward[2] * u[0] - inward[0] * u[2], inward[0] * u[1] - inward[1] * u[0]];
    const angle = (Math.floor(this.attempt / COLD_SCALES.length) * Math.PI) / 2;
    for (let k = 0; k < 3; k++) this.side[k] = Math.cos(angle) * u[k] + Math.sin(angle) * w[k];
  }

  /** The orbit phase; returns whether it goes on. */
  private steerOrbit(future: Future, pos: ArrayLike<number>, vel: ArrayLike<number>, step: number): boolean {
    const insertion = this.byEngine ? this.insertion : this.gentle;
    if (!this.byEngine && this.engine) {
      this.letGo();
      return true;
    }
    const outcome = insertion.update(future, pos, vel, step, this.axis);
    if (outcome === 'lost') return false;
    if (outcome === 'arrived') {
      this.arrive();
      return true;
    }
    this.status = 'ok';
    this.direction.set(insertion.aim);
    this.fire = !insertion.thrusters && insertion.fire;
    this.push = insertion.thrusters && insertion.fire ? insertion.sign : 0;
    this.change = insertion.change * this.dt;
    this.time = insertion.left * this.dt;
    this.pathCount = insertion.path(pos, vel, this.path, this.pathTimes, PATH_CAPACITY);
    return true;
  }

  /** Until the pilot stops the main engine there is nothing to plan for the thrusters. */
  private letGo(): void {
    this.status = 'ok';
    this.late = this.fire = false;
    this.push = 0;
    this.change = Infinity;
    this.pathCount = 0;
  }

  /** The last way to a base. Returns whether that goes on. */
  private steerApproach(future: Future, pos: ArrayLike<number>, vel: ArrayLike<number>, step: number, pushing: number): boolean {
    const { approach } = this;
    // The engine still at the cruise's last burn: until the pilot stops it there is nothing to plan.
    if (this.engine && !approach.busy) {
      this.letGo();
      return true;
    }
    const outcome = approach.update(future, pos, vel, step, this.axis, this.engine, pushing);
    if (outcome === 'lost' || (approach.danger && !(Math.hypot(...this.rho0) < this.hop))) return false;
    this.status = outcome === 'arrived' ? 'arrived' : 'ok';
    this.late = false;
    this.fire = approach.fire;
    this.direction.set(approach.aim);
    this.push = approach.push;
    this.change = approach.change * this.second;
    this.time = approach.left * this.second;
    this.pathCount = 0;
    return true;
  }

  /** The two burns to the gate. */
  private cruise(elapsed: number, distance: number, speed: number): void {
    const fired = this.fire, before = this.direction.slice();
    this.plan(elapsed, distance, speed);
    if (fired && this.fire && this.phase !== 'orbit') this.steady(before, elapsed);
  }

  private plan(elapsed: number, distance: number, speed: number): void {
    const { z, second } = this;
    this.buildTracks();
    this.tableSize = 0;
    let iterations = WARM_ITERATIONS;
    if (this.warm) this.shift(elapsed);
    else {
      this.phase = 'accelerate';
      this.intrusionWeight = INTRUSION_WEIGHT;
      this.coldStart(COLD_SCALES[this.attempt++ % COLD_SCALES.length]);
      iterations = COLD_ITERATIONS;
    }
    if (this.phase === 'accelerate' && this.firstBurnOver()) {
      this.startSlowing();
      iterations = COLD_ITERATIONS;
    }

    const norm = this.solve(iterations);
    const miss = Math.sqrt(Math.max(0, norm * norm - this.intrusion ** 2));
    this.residual = miss;
    const clear = Number.isFinite(norm) && this.record();
    this.warm = Number.isFinite(norm);
    const slowing = this.phase === 'slow';
    if (clear && miss < (slowing ? BRAKE_TOLERANCE : TOLERANCE)) {
      const first = Math.hypot(z[0], z[1], z[2]);
      const wasOk = this.status === 'ok';
      this.status = 'ok';
      this.failures = 0;
      this.time = this.total;
      // The last of a burn keeps its direction.
      if (!(wasOk && first < HOLD_SECONDS * second)) this.point();
        if (slowing) {
        const lead = REACTION * second;
        const spare = SPARE * second + SPARE_FRACTION * first + (this.engine ? 0 : lead);
        const wait = z[6];
        this.late = wait < -2 * spare;
        this.braking = this.braking ? wait < SPARE_MAX * spare : wait < spare;
        this.fire = this.braking;
        this.change = this.braking ? Math.max(0, first - lead) : wait - spare;
        // Done braking, but not at the gate: whatever is left is for the orbit phase, or, if the
        // ship is not near, another flight.
        if (z[0] * this.direction[0] + z[1] * this.direction[1] + z[2] * this.direction[2] < (this.engine ? lead : 2 * this.dt)) {
          this.warm = false;
          this.braking = false;
          this.fire = false;
          if (this.byEngine && distance < 3 * this.radius && speed ** 2 < (1.95 * G * this.bodies[this.target!].mass) / distance) {
            this.startOrbit(this.target!);
          }
        }
      } else {
        this.late = false;
        this.fire = true;
        this.change = Math.max(0, first - REACTION * second);
      }
      return;
    }
    this.failures++;
    if (clear) this.intrusionWeight /= 2;
    if (this.failures >= RETRY_FRAMES) {
      this.warm = false;
      this.failures = 0;
    }
    if (this.status === 'ok' && this.failures > 0 && this.failures <= HOLD_FRAMES) {
      // Keep showing the last solution for a moment: a frame or two without one is no news.
      this.time -= elapsed;
        return;
    }
    this.status = 'failed';
    this.fire = false;
    this.pathCount = 0;
    this.brake(distance, speed);
  }

  /** Keeps direction from turning fast away from before, where it was while the engine fired. */
  private steady(before: Float64Array, elapsed: number): void {
    const { direction } = this;
    const cos = Math.max(-1, Math.min(1, dot(before, direction)));
    const angle = Math.acos(cos);
    if (angle > MAX_SWING) {
      this.fire = false;
      return;
    }
    const most = (FIRING_TURN_RATE * elapsed) / this.second;
    if (angle <= most) return;
    const sin = Math.sin(angle);
    for (let k = 0; k < 3; k++) direction[k] = (Math.sin(angle - most) * before[k] + Math.sin(most) * direction[k]) / sin;
  }

  /** Points direction along the plan's burn as it is now: the drift goes from half of it before the mean to half past it. */
  private point(): void {
    const { z, direction } = this;
    const n = Math.hypot(z[0], z[1], z[2]);
    const slowing = this.phase === 'slow';
    const along = slowing ? (z[3] * z[0] + z[4] * z[1] + z[5] * z[2]) / (n * n) : 0;
    for (let k = 0; k < 3; k++) direction[k] = z[k] / n - (slowing ? (z[3 + k] - along * z[k]) / 2 : 0);
    const length = Math.hypot(...direction);
    for (let k = 0; k < 3; k++) direction[k] /= length;
  }

  /** Whether the speed the first burn was to give is reached, along the direction it was flown. */
  private firstBurnOver(): boolean {
    const { z, direction: aim } = this;
    const length = Math.hypot(z[0], z[1], z[2]);
    // The pilot stops the engine that much later than told.
    const last = this.engine ? REACTION * this.second : 2 * this.dt;
    if (length < last) return true;
    return this.status === 'ok' && z[0] * aim[0] + z[1] * aim[1] + z[2] * aim[2] < last;
  }

  private startSlowing(): void {
    const { z } = this;
    this.phase = 'slow';
    this.braking = false;
    const [bx, by, bz] = z.slice(3, 6);
    const turn = this.turn;
    z.set([bx, by, bz, 0, 0, 0, turn]);
  }

  /**
   * Falls back to braking when the ship closes on the target so fast that it should be stopping
   * by now (within BRAKE_MARGIN of the stopping distance, and what it covers while it turns).
   */
  private brake(distance: number, speed: number): void {
    const { rho0, sigma0 } = this;
    const closing = -dot(rho0, sigma0) / distance;
    const turning = this.delay(Array.from(sigma0, (x) => -x / speed));
    if (closing <= this.circular || (BRAKE_MARGIN * closing * closing) / (2 * this.thrust) + closing * turning < distance - this.radius) return;
    for (let k = 0; k < 3; k++) this.direction[k] = -sigma0[k] / speed;
    this.fire = true;
    this.change = Infinity;
    this.status = 'brake';
  }

  /**
   * The extrapolation of the motion of the bodies that matter for the target, from where the
   * known future ends: the position at its last step, and the velocity that brought it there.
   */
  private buildTracks(): void {
    const { bodies, future } = this;
    const positions = future.positions, last = future.length - 1;
    const offset = future.offset(last), before = future.offset(last - 1);
    const velocities = new Float64Array(3 * bodies.length);
    for (let k = 0; k < velocities.length; k++) velocities[k] = (positions[offset + k] - positions[before + k]) / this.dt;
    const target = this.target!;
    // What the target orbits, and what that does, and everything but bases that shares one of those orbits.
    const families = new Set([target]);
    for (let i = bodies[target].parent; i !== null; i = bodies[i].parent) families.add(i);
    const included = bodies
      .map((b, i) => ({ b, i }))
      .filter(({ b, i }) => b.parent === null || i === target || (b.kind !== 'base' && families.has(b.parent)));
    // Stars, then planets, then moons, then the base: every anchor comes before what orbits it.
    const rank = { star: 0, planet: 1, moon: 2, base: 3 };
    included.sort((x, y) => rank[x.b.kind] - rank[y.b.kind]);

    let starMass = 0;
    this.com0.fill(0);
    this.comV.fill(0);
    bodies.forEach((b, i) => {
      if (b.kind !== 'star') return;
      starMass += b.mass;
      for (let k = 0; k < 3; k++) {
        this.com0[k] += b.mass * positions[offset + 3 * i + k];
        this.comV[k] += b.mass * velocities[3 * i + k];
      }
    });
    for (let k = 0; k < 3; k++) {
      this.com0[k] /= starMass;
      this.comV[k] /= starMass;
    }

    const trackOf = new Map<number, number>();
    this.tracks = [];
    for (const { b, i } of included) {
      const r0: [number, number, number] = [0, 0, 0], v0: [number, number, number] = [0, 0, 0];
      let anchor = -1, muOrbit: number;
      if (b.parent !== null) {
        anchor = trackOf.get(b.parent)!;
        muOrbit = G * (bodies[b.parent].mass + b.mass);
        for (let k = 0; k < 3; k++) {
          r0[k] = positions[offset + 3 * i + k] - positions[offset + 3 * b.parent + k];
          v0[k] = velocities[3 * i + k] - velocities[3 * b.parent + k];
        }
      } else {
        // A star in a binary orbits the centre of mass at the fraction m_other / M of the
        // separation, pulled by G·m_other³ / M² over its own distance squared.
        const other = starMass - b.mass;
        muOrbit = b.kind === 'star' ? (G * other ** 3) / starMass ** 2 : G * (starMass + b.mass);
        for (let k = 0; k < 3; k++) {
          r0[k] = positions[offset + 3 * i + k] - this.com0[k];
          v0[k] = velocities[3 * i + k] - this.comV[k];
        }
      }
      const energy = (v0[0] ** 2 + v0[1] ** 2 + v0[2] ** 2) / 2 - muOrbit / Math.hypot(...r0);
      const period = energy < 0 ? 2 * Math.PI * Math.sqrt((-muOrbit / (2 * energy)) ** 3 / muOrbit) : Infinity;
      trackOf.set(i, this.tracks.length);
      if (i === target) this.targetTrack = this.tracks.length;
      let keep = (b.kind === 'star' ? STAR_CLEARANCE : CLEARANCE) * b.radius;
      if (i === target) keep = Math.min(TARGET_CLEARANCE * b.radius, (b.radius + this.radius) / 2);
      if (i !== target) {
        // No wider than half the gap to the gate, or no path could keep out of it: a
        // target close by a star or its planet.
        const gap = Math.hypot(...[0, 1, 2].map((k) => positions[offset + 3 * i + k] - positions[offset + 3 * target + k]))
          - this.radius;
        // (A moon inside the gate, with a base around it, is no such case.)
        if (gap > 0) keep = Math.max(b.radius, Math.min(keep, b.radius + (gap - b.radius) / 2));
      }
      this.tracks.push({ body: i, anchor, r0, v0, muOrbit, period, mu: G * b.mass, radius: b.radius, keep,
        now: Math.hypot(...[0, 1, 2].map((k) => this.shipPos[k] - positions[future.offset(0) + 3 * i + k])) / b.radius });
    }
    this.minPeriod = Math.min(...this.tracks.map((t) => t.period));
    if (this.relative.length !== 3 * this.tracks.length) this.relative = new Float64Array(3 * this.tracks.length);
  }

  /**
   * Makes the table of the extrapolation reach t years past the known future, if it can: the step
   * is set when the table is started, from the span it is started for, and kept as it grows, so
   * every trial flight of the frame sees the same extrapolation.
   */
  private reach(t: number): boolean {
    const stride = 6 * this.tracks.length, half = stride / 2;
    if (this.tableSize === 0) {
      const span = Math.max(t, MIN_TABLE_SPAN * this.total - this.window, this.window);
      const size = Math.min(MAX_TABLE, Math.max(MIN_TABLE, Math.ceil((TABLE_PER_PERIOD * span) / this.minPeriod) + 1));
      this.tableStep = span / (size - 1);
    }
    const size = Math.ceil(t / this.tableStep) + 2;
    if (size <= this.tableSize) return true;
    if (size > 4 * MAX_TABLE) return false;
    if (this.table.length < size * stride) {
      const grown = new Float64Array(Math.max(size, 2 * this.tableSize) * stride);
      grown.set(this.table.subarray(0, this.tableSize * stride));
      this.table = grown;
    }
    for (let j = this.tableSize; j < size; j++) {
      this.extrapolate(j * this.tableStep);
      this.table.set(this.pos.subarray(0, half), j * stride);
      this.table.set(this.vel.subarray(0, half), j * stride + half);
    }
    this.tableSize = size;
    return true;
  }

  /**
   * The tracks' positions and velocities t years from now, into pos and vel: within the known
   * future, interpolated from it (Catmull–Rom, smooth from step to step); past it, from the
   * extrapolation's table.
   */
  private sample(t: number): void {
    if (t <= this.window) return this.recall(t);
    t -= this.window;
    const n = 3 * this.tracks.length, stride = 2 * n;
    // Too far ahead for the table: compute it exactly.
    if (!this.reach(t)) return this.extrapolate(t);
    const step = this.tableStep;
    const j = Math.min(this.tableSize - 2, Math.floor(t / step));
    const u = t / step - j, u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * step, h01 = 3 * u2 - 2 * u3, h11 = (u3 - u2) * step;
    const d00 = (6 * u2 - 6 * u) / step, d10 = 3 * u2 - 4 * u + 1, d01 = -d00, d11 = 3 * u2 - 2 * u;
    const tab = this.table, a = j * stride, b = a + stride;
    for (let k = 0; k < n; k++) {
      const p0 = tab[a + k], v0 = tab[a + n + k], p1 = tab[b + k], v1 = tab[b + n + k];
      this.pos[k] = h00 * p0 + h10 * v0 + h01 * p1 + h11 * v1;
      this.vel[k] = d00 * p0 + d10 * v0 + d01 * p1 + d11 * v1;
    }
  }

  /** The tracks' positions and velocities t years from now, within the known future. */
  private recall(t: number): void {
    const { future, tracks, pos, vel, dt } = this;
    const last = future.length - 1;
    const k = t / dt, j = Math.min(last - 1, Math.floor(k)), u = k - j, u2 = u * u, u3 = u2 * u;
    const o0 = future.offset(Math.max(0, j - 1)), o1 = future.offset(j);
    const o2 = future.offset(j + 1), o3 = future.offset(Math.min(last, j + 2));
    const P = future.positions;
    for (let n = 0; n < tracks.length; n++) {
      for (let c = 0; c < 3; c++) {
        const i = 3 * tracks[n].body + c;
        const p0 = P[o0 + i], p1 = P[o1 + i], p2 = P[o2 + i], p3 = P[o3 + i];
        const b = p2 - p0, cc = 2 * p0 - 5 * p1 + 4 * p2 - p3, d = 3 * (p1 - p2) + p3 - p0;
        pos[3 * n + c] = p1 + 0.5 * (b * u + cc * u2 + d * u3);
        vel[3 * n + c] = (0.5 * (b + 2 * cc * u + 3 * d * u2)) / dt;
      }
    }
  }

  /** The tracks' absolute positions and velocities t years past the known future, into pos and vel. */
  private extrapolate(t: number): void {
    const { tracks, pos, vel } = this;
    for (let n = 0; n < tracks.length; n++) {
      const { anchor, r0, v0, muOrbit } = tracks[n];
      kepler(r0, v0, muOrbit, t, pos, vel, 3 * n);
      for (let k = 0; k < 3; k++) {
        pos[3 * n + k] += anchor < 0 ? this.com0[k] + this.comV[k] * t : pos[3 * anchor + k];
        vel[3 * n + k] += anchor < 0 ? this.comV[k] : vel[3 * anchor + k];
      }
    }
  }

  /** Gravity at (x, y, z) t years from now. Inside a body it falls off linearly, so a trial path through it stays finite. */
  private pull(x: number, y: number, z: number): Float64Array {
    const { tracks, pos, a } = this;
    let ax = 0, ay = 0, az = 0;
    for (let m = 0, o = 0; m < tracks.length; m++, o += 3) {
      const { mu, radius } = tracks[m];
      const ex = pos[o] - x, ey = pos[o + 1] - y, ez = pos[o + 2] - z;
      const e2 = ex * ex + ey * ey + ez * ez;
      const g = mu / (e2 > radius * radius ? e2 * Math.sqrt(e2) : radius * radius * radius);
      ax += g * ex; ay += g * ey; az += g * ez;
    }
    a[0] = ax; a[1] = ay; a[2] = az;
    return a;
  }

  /**
   * Flies the plan z from now and writes the residuals to res. With record, also writes the path.
   * Returns whether the path misses every body.
   */
  private shoot(z: Float64Array, res: Float64Array, record = false): boolean {
    const slowing = this.phase === 'slow';
    const { side, second } = this;
    const la = slowing ? 0 : Math.hypot(z[0], z[1], z[2]);
    const o = slowing ? 0 : 3;
    const lb = Math.hypot(z[o], z[o + 1], z[o + 2]);
    const b = [z[o] / lb, z[o + 1] / lb, z[o + 2] / lb];
    // The drift counts across the burn only.
    let drift = [0, 0, 0];
    let turn: number;
    if (slowing) {
      const along = z[3] * b[0] + z[4] * b[1] + z[5] * b[2];
      drift = b.map((x, k) => z[3 + k] - along * x);
      turn = z[6];
    } else {
      const cos = la > 0 ? (z[0] * b[0] + z[1] * b[1] + z[2] * b[2]) / la : 1;
      turn = (Math.acos(Math.max(-1, Math.min(1, cos))) / TURN_RATE + SETTLE + SPARE) * second + RESERVE * lb;
    }
    // The engine cannot fire before the ship points along the first burn; meanwhile it coasts.
    const aim = la > 0 ? this.delay([z[0] / la, z[1] / la, z[2] / la]) : 0;
    if (record) {
      this.turn = turn;
      this.total = aim + la + turn + lb;
    }

    let [px, py, pz] = this.shipPos;
    let [vx, vy, vz] = this.shipVel;
    const least = this.status === 'ok' ? KEEP_CLEARANCE : MIN_CLEARANCE;
    let clear = true;
    let intrusion = 0;
    let t = 0;
    const last = this.relative;
    const check = (first: boolean) => {
      // pos holds the bodies now; the closest approach is on the straight segment between nodes.
      for (let m = 0, i = 0; m < this.tracks.length; m++, i += 3) {
        const { keep, radius, now } = this.tracks[m];
        const ex = px - this.pos[i], ey = py - this.pos[i + 1], ez = pz - this.pos[i + 2];
        let e2 = ex * ex + ey * ey + ez * ez;
        if (!first) {
          const fx = last[i], fy = last[i + 1], fz = last[i + 2];
          const dx = ex - fx, dy = ey - fy, dz = ez - fz;
          const d2 = dx * dx + dy * dy + dz * dz;
          const u = d2 > 0 ? Math.min(1, Math.max(0, -(fx * dx + fy * dy + fz * dz) / d2)) : 0;
          // (Short steps of a low orbit: the chord would cut a corner that the ship does not.)
          if (d2 > 0.15 * e2) e2 = Math.min(e2, (fx + u * dx) ** 2 + (fy + u * dy) ** 2 + (fz + u * dz) ** 2);
        }
        last[i] = ex; last[i + 1] = ey; last[i + 2] = ez;
        if (e2 < keep * keep) {
          intrusion += ((keep - Math.sqrt(e2)) / radius) ** 2;
          if (e2 < (m === this.targetTrack ? 1 : lowered(least, now) ** 2) * radius * radius) clear = false;
        }
      }
    };
    let n = 0;
    const note = () => {
      if (!record) return;
      this.pathTimes[n] = t;
      this.path[3 * n] = px - this.shipPos[0];
      this.path[3 * n + 1] = py - this.shipPos[1];
      this.path[3 * n + 2] = pz - this.shipPos[2];
      n++;
    };
    this.sample(0);
    check(true);
    note();
    for (let segment = -1; segment < 3; segment++) {
      const T = segment === -1 ? aim : segment === 0 ? la : segment === 1 ? turn : lb;
      if (T === 0) continue;
      const steps = segment === -1 ? AIM_STEPS : segment === 0 ? BURN1_STEPS : segment === 1 ? TURN_STEPS : BURN2_STEPS;
      const push = segment === 0 ? this.thrust / la : segment === 2 ? this.thrust : 0;
      const start = t;
      const fx = (u: number, k: number) => (segment === 0 ? z[k] : b[k] + drift[k] * (u - 0.5)) * push;
      for (let i = 0; i < steps; i++) {
        // The second burn's nodes get denser towards the end, where the target's gravity matters.
        const u0 = segment === 2 ? 1 - (1 - i / steps) ** 2 : i / steps;
        const u2 = segment === 2 ? 1 - (1 - (i + 1) / steps) ** 2 : (i + 1) / steps;
        const u1 = (u0 + u2) / 2;
        const h = (u2 - u0) * T;
        // pos already holds the bodies at u0.
        let g = this.pull(px, py, pz);
        const l1x = g[0] + fx(u0, 0), l1y = g[1] + fx(u0, 1), l1z = g[2] + fx(u0, 2);
        this.sample(Math.max(0, start + u1 * T));
        const mx = fx(u1, 0), my = fx(u1, 1), mz = fx(u1, 2);
        g = this.pull(px + (h / 2) * vx, py + (h / 2) * vy, pz + (h / 2) * vz);
        const l2x = g[0] + mx, l2y = g[1] + my, l2z = g[2] + mz;
        const v2x = vx + (h / 2) * l1x, v2y = vy + (h / 2) * l1y, v2z = vz + (h / 2) * l1z;
        g = this.pull(px + (h / 2) * v2x, py + (h / 2) * v2y, pz + (h / 2) * v2z);
        const l3x = g[0] + mx, l3y = g[1] + my, l3z = g[2] + mz;
        const v3x = vx + (h / 2) * l2x, v3y = vy + (h / 2) * l2y, v3z = vz + (h / 2) * l2z;
        this.sample(Math.max(0, start + u2 * T));
        g = this.pull(px + h * v3x, py + h * v3y, pz + h * v3z);
        const l4x = g[0] + fx(u2, 0), l4y = g[1] + fx(u2, 1), l4z = g[2] + fx(u2, 2);
        const v4x = vx + h * l3x, v4y = vy + h * l3y, v4z = vz + h * l3z;
        px += (h / 6) * (vx + 2 * v2x + 2 * v3x + v4x);
        py += (h / 6) * (vy + 2 * v2y + 2 * v3y + v4y);
        pz += (h / 6) * (vz + 2 * v2z + 2 * v3z + v4z);
        vx += (h / 6) * (l1x + 2 * l2x + 2 * l3x + l4x);
        vy += (h / 6) * (l1y + 2 * l2y + 2 * l3y + l4y);
        vz += (h / 6) * (l1z + 2 * l2z + 2 * l3z + l4z);
        t = start + u2 * T;
        check(false);
        note();
      }
    }
    if (record) this.pathCount = n;

    // The gate: beside the body, across the last thrust, moving against it.
    const e = b.map((x, k) => x + drift[k] / 2);
    const el = Math.hypot(e[0], e[1], e[2]);
    for (let k = 0; k < 3; k++) e[k] /= el;
    const along = side[0] * e[0] + side[1] * e[1] + side[2] * e[2];
    const w = [0, 1, 2].map((k) => side[k] - along * e[k]);
    const wl = Math.hypot(w[0], w[1], w[2]);
    const i = 3 * this.targetTrack;
    const P = [px, py, pz], V = [vx, vy, vz];
    for (let k = 0; k < 3; k++) {
      res[k] = (V[k] - this.vel[i + k] + this.gateSpeed * e[k]) / this.speedScale;
      res[3 + k] = (P[k] - this.pos[i + k] - (this.radius * w[k]) / wl) / this.lengthScale;
      // How fast the direction drifts, against how fast it may.
      res[7 + k] = slowing ? z[3 + k] / ((DRIFT_RATE * lb) / second + 0.02) : 0;
    }
    res[INTRUSION] = (slowing ? BRAKE_INTRUSION_WEIGHT : this.intrusionWeight) * intrusion;
    return clear;
  }

  /** Records the path of the current solution; returns whether it misses every body. */
  private record(): boolean {
    return this.shoot(this.z, new Float64Array(RESIDUALS), true);
  }

  /** How long the ship takes to turn its main axis along a unit vector, years; 0 once it is AIMED there. */
  private turnTime(direction: ArrayLike<number>): number {
    const { axis } = this;
    const cos = axis[0] * direction[0] + axis[1] * direction[1] + axis[2] * direction[2];
    return (Math.max(0, Math.acos(Math.max(-1, Math.min(1, cos))) - AIMED) / TURN_RATE) * this.second;
  }

  /** How long until the engine can fire along a unit vector, years. */
  private delay(direction: ArrayLike<number>): number {
    return this.turnTime(direction) + (this.engine ? 0 : REACTION * this.second);
  }

  /** Moves the plan elapsed years on, had the pilot flown it. */
  private shift(elapsed: number): void {
    const { z } = this;
    if (this.phase === 'slow' && !this.braking) {
      z[6] -= elapsed;
      return;
    }
    // Nothing is burnt while the ship still turns.
    if (!this.fire || !this.engine || this.turnTime(this.direction) > 0) return;
    const length = Math.hypot(z[0], z[1], z[2]);
    const left = Math.max(0.5 * this.dt, length - elapsed) / length;
    for (let k = 0; k < 3; k++) z[k] *= left;
  }

  /**
   * A first guess, ignoring gravity: the minimum-energy transfer to the gate, u(s) = A + B·s for
   * s = t/T, with T such that its root-mean-square acceleration is the engine's, times scale; its
   * two halves are the burns. Every attempt after the first also swings out to another side, to find
   * the ways around a star in between.
   */
  private coldStart(scale: number): void {
    const e = Array.from(this.rho0, (x, k) => x - this.radius * this.side[k]);
    const v = this.sigma0;
    const law = (T: number) => ({
      A: [0, 1, 2].map((k) => -(6 * e[k] + 4 * v[k] * T) / (T * T)),
      B: [0, 1, 2].map((k) => (12 * e[k] + 6 * v[k] * T) / (T * T)),
    });
    const meanSquare = (T: number) => {
      const { A, B } = law(T);
      let s = 0;
      for (let k = 0; k < 3; k++) s += A[k] * A[k] + A[k] * B[k] + (B[k] * B[k]) / 3;
      return s;
    };
    // Bisection on ln T: the acceleration needed falls as T grows.
    let lo = Math.log(this.dt), hi = Math.log(1e3);
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (meanSquare(Math.exp(mid)) > this.thrust ** 2) lo = mid;
      else hi = mid;
    }
    const T = scale * Math.exp(hi);
    const { A, B } = law(T);
    const f = T / this.thrust;
    for (let k = 0; k < 3; k++) {
      this.z[k] = f * (A[k] / 2 + B[k] / 8);
      this.z[3 + k] = f * (A[k] / 2 + (3 * B[k]) / 8);
    }
    if (this.attempt > 1) {
      const r = Math.hypot(...e);
      const n = [0, 1, 2].map((k) => e[k] / r);
      const u = Array.from(this.side);
      const w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
      const angle = (this.attempt * 3 * Math.PI) / 4, out = SWING * Math.hypot(this.z[0], this.z[1], this.z[2]);
      for (let k = 0; k < 3; k++) {
        const x = out * (Math.cos(angle) * u[k] + Math.sin(angle) * w[k]);
        this.z[k] += x;
        this.z[3 + k] -= x;
      }
    }
    this.z[6] = 0;
    this.total = T;
  }

  /** Levenberg–Marquardt; returns the residual norm reached. */
  private solve(iterations: number): number {
    const n = this.phase === 'slow' ? UNKNOWNS : CRUISE_UNKNOWNS;
    this.unknowns = n;
    const r = new Float64Array(RESIDUALS), trial = new Float64Array(RESIDUALS);
    const J = new Float64Array(RESIDUALS * n);
    const zt = new Float64Array(UNKNOWNS);
    const A = new Float64Array(n * n), g = new Float64Array(n);
    const step = new Float64Array(n);
    let lambda = 1e-3;
    for (let it = 0; it < iterations; it++) {
      // The scales follow the flight's length, so the cost is compared within an iteration only.
      this.setScales();
      this.shoot(this.z, r);
      const cost = dot(r, r);
      if (!Number.isFinite(cost)) return NaN;
      if (Math.sqrt(cost) < 1e-6) break;
      for (let j = 0; j < n; j++) {
        const h = FD_STEP * this.unknownScale[j];
        zt.set(this.z);
        zt[j] += h;
        this.shoot(zt, trial);
        for (let i = 0; i < RESIDUALS; i++) J[i * n + j] = (trial[i] - r[i]) / h;
      }
      // Normal equations: JᵀJ δ = -Jᵀr.
      for (let a = 0; a < n; a++) {
        let s = 0;
        for (let i = 0; i < RESIDUALS; i++) s += J[i * n + a] * r[i];
        g[a] = -s;
        for (let b = 0; b < n; b++) {
          let t = 0;
          for (let i = 0; i < RESIDUALS; i++) t += J[i * n + a] * J[i * n + b];
          A[a * n + b] = t;
        }
      }
      let accepted = false;
      for (let attempt = 0; attempt < 10 && !accepted; attempt++) {
        if (!solveDamped(A, g, lambda, step)) {
          lambda *= 10;
          continue;
        }
        // Keep steps modest: the problem is far from linear.
        let largest = 0;
        for (let j = 0; j < n; j++) largest = Math.max(largest, Math.abs(step[j]) / this.unknownScale[j]);
        const scale = Math.min(1, 0.3 / largest);
        for (let j = 0; j < n; j++) zt[j] = this.z[j] + scale * step[j];
        this.shoot(zt, trial);
        if (dot(trial, trial) < cost) {
          this.z.set(zt);
          lambda = Math.max(lambda / 3, 1e-12);
          accepted = true;
        } else {
          lambda *= 4;
        }
      }
      if (!accepted) break;
    }
    this.setScales();
    this.shoot(this.z, r);
    this.intrusion = r[INTRUSION];
    return Math.sqrt(dot(r, r));
  }

  /** The scales of the residuals and of the unknowns for the current plan. */
  private setScales(): void {
    const { z } = this;
    this.record();
    const T = Math.max(this.total, this.second);
    if (this.phase === 'slow') {
      this.lengthScale = Math.max(GATE_MISS * this.radius, FAR_MISS * this.thrust * T * T);
      this.speedScale = Math.max(GATE_SPEED_MISS * this.circular, this.byEngine ? 0 : (STOPPED / 3) * this.thrust * this.second, FAR_MISS * this.thrust * T);
      const length = Math.max(Math.hypot(z[0], z[1], z[2]), this.second);
      this.unknownScale.set([length, length, length, 1, 1, 1, T]);
    } else {
      this.lengthScale = this.thrust * T * T;
      this.speedScale = this.thrust * T;
      this.unknownScale.fill(T);
    }
  }
}

const dot = (a: Float64Array, b: Float64Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/** Stumpff functions C(z) and S(z), into out. */
function stumpff(z: number, out: number[]): void {
  if (z > 1e-6) {
    const s = Math.sqrt(z);
    out[0] = (1 - Math.cos(s)) / z;
    out[1] = (s - Math.sin(s)) / (s * z);
  } else if (z < -1e-6) {
    const s = Math.sqrt(-z);
    out[0] = (Math.cosh(s) - 1) / -z;
    out[1] = (Math.sinh(s) - s) / (s * -z);
  } else {
    out[0] = 1 / 2 - z / 24;
    out[1] = 1 / 6 - z / 120;
  }
}

const cs = [0, 0];

/**
 * Two-body (Kepler) propagation with the universal anomaly χ: position and velocity t from now of
 * a particle now at r0 with velocity v0 relative to a centre of gravitational parameter mu,
 * written to pos and vel at offset.
 */
function kepler(
  r0: ArrayLike<number>, v0: ArrayLike<number>, mu: number, t: number,
  pos: Float64Array, vel: Float64Array, offset: number,
): void {
  const r0n = Math.hypot(r0[0], r0[1], r0[2]);
  if (r0n === 0 || mu === 0 || t === 0) {
    for (let k = 0; k < 3; k++) {
      pos[offset + k] = r0[k] + v0[k] * t;
      vel[offset + k] = v0[k];
    }
    return;
  }
  const sqrtMu = Math.sqrt(mu);
  const v2 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2];
  const radial = (r0[0] * v0[0] + r0[1] * v0[1] + r0[2] * v0[2]) / r0n;
  const alpha = 2 / r0n - v2 / mu;
  // Newton on Kepler's equation in χ, from the guess exact for a circle.
  let chi = sqrtMu * Math.abs(alpha) * t;
  if (!(alpha > 0)) chi = (sqrtMu * t) / r0n;
  for (let i = 0; i < 30; i++) {
    const z = alpha * chi * chi;
    stumpff(z, cs);
    const [C, S] = cs;
    const chi2 = chi * chi;
    const F = ((r0n * radial) / sqrtMu) * chi2 * C + (1 - alpha * r0n) * chi2 * chi * S + r0n * chi - sqrtMu * t;
    const dF = ((r0n * radial) / sqrtMu) * chi * (1 - z * S) + (1 - alpha * r0n) * chi2 * C + r0n;
    const delta = F / dF;
    chi -= delta;
    if (Math.abs(delta) < 1e-13 * (1 + Math.abs(chi))) break;
  }
  const z = alpha * chi * chi;
  stumpff(z, cs);
  const [C, S] = cs;
  const f = 1 - ((chi * chi) / r0n) * C;
  const g = t - ((chi * chi * chi) / sqrtMu) * S;
  let rn = 0;
  for (let k = 0; k < 3; k++) {
    pos[offset + k] = f * r0[k] + g * v0[k];
    rn += pos[offset + k] ** 2;
  }
  rn = Math.sqrt(rn);
  const fDot = (sqrtMu / (rn * r0n)) * (z * S - 1) * chi;
  const gDot = 1 - ((chi * chi) / rn) * C;
  for (let k = 0; k < 3; k++) vel[offset + k] = fDot * r0[k] + gDot * v0[k];
}

/** Solves (A + λ·diag(A)) x = g by Gaussian elimination with partial pivoting. */
function solveDamped(A: Float64Array, g: Float64Array, lambda: number, x: Float64Array): boolean {
  const n = g.length, w = n + 1;
  const M = new Float64Array(n * w);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) M[i * w + j] = A[i * n + j];
    M[i * w + i] += lambda * (A[i * n + i] + 1e-12);
    M[i * w + n] = g[i];
  }
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(M[i * w + c]) > Math.abs(M[pivot * w + c])) pivot = i;
    if (Math.abs(M[pivot * w + c]) < 1e-300) return false;
    if (pivot !== c) {
      for (let j = 0; j < w; j++) {
        const t = M[c * w + j];
        M[c * w + j] = M[pivot * w + j];
        M[pivot * w + j] = t;
      }
    }
    for (let i = c + 1; i < n; i++) {
      const f = M[i * w + c] / M[c * w + c];
      for (let j = c; j < w; j++) M[i * w + j] -= f * M[c * w + j];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i * w + n];
    for (let j = i + 1; j < n; j++) s -= M[i * w + j] * x[j];
    x[i] = s / M[i * w + i];
  }
  return x.every(Number.isFinite);
}
