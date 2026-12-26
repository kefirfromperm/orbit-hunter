import { G } from './physics';

/** Which bodies a person can put the ship into a low orbit around, and with which engine. */

const KM_PER_AU = 149597870.7;
/** The least altitude of the orbit the guidance leads to, AU: 100 km. */
export const ORBIT_ALTITUDE = 100 / KM_PER_AU;
/**
 * It is higher by this fraction of the body's radius: a frame of the engine too much brings the other side of a
 * low orbit down by hundreds of kilometres. But no farther out than this fraction of the Hill radius.
 */
const ORBIT_LIFT = 0.08;
const LIFT_HILL = 0.42;
/** Within this fraction of the Hill radius the orbit goes round the way everything else does; farther out only the other way holds. */
const PROGRADE_HILL = 0.3;

/** The radius of the orbit the guidance leads to, around a body whose Hill radius is hill. */
export function orbitRadius(radius: number, hill: number): number {
  const low = radius + ORBIT_ALTITUDE;
  return low + Math.min(ORBIT_LIFT * radius, Math.max(0, LIFT_HILL * hill - low));
}

/** Which way round it goes: 1 as the body itself goes around what it orbits, and as moons and bases go around it, or -1. */
export function orbitWay(radius: number, hill: number): 1 | -1 {
  return orbitRadius(radius, hill) < PROGRADE_HILL * hill ? 1 : -1;
}
/** Real time covered by one integration step at the natural time speed, whatever the frame rate. */
export const STEP_SECONDS = 1 / 60;
/**
 * Main engine thrust, as a multiple of the star(s)' gravity at the innermost planet's orbit, so the
 * ship can climb out from anywhere among the planets.
 */
const THRUST_PER_INNER_GRAVITY = 2;

/** The main engine's acceleration, AU/year². */
export function engineAcceleration(starMass: number, innermostPlanetDistance: number): number {
  return (THRUST_PER_INNER_GRAVITY * G * starMass) / innermostPlanetDistance ** 2;
}

/**
 * The thrusters' push, as a fraction of the main engine's, but within these limits, km/s² of real
 * time: more could not be timed by hand to stop near an alien base, less would take ages.
 */
const PUSH_FRACTION = 0.1;
const PUSH_LIMITS = [150, 600];

/** The thrusters' acceleration along the main axis, AU/year², for a main engine of thrust and steps of dt years. */
export function pushAcceleration(thrust: number, dt: number): number {
  const unit = KM_PER_AU * (dt / STEP_SECONDS) ** 2;
  return Math.min(PUSH_LIMITS[1], Math.max(PUSH_LIMITS[0], PUSH_FRACTION * thrust * unit)) / unit;
}

/** Staying above the gate or not getting to orbit needs thrust this many times the gravity. */
const MIN_THRUST_TO_WEIGHT = 1.3;
/** An engine can be timed by hand if it takes at least this long, real seconds, to the orbit's speed. */
const MIN_ORBIT_BURN = 0.4;
/** The same for the thrusters. They are too weak if they take longer than the second: the ship would fall past before they are done. */
const MIN_PUSH_BURN = 0.35;
const MAX_PUSH_BURN = 6;
/** They also have to push this many times as hard as the body pulls at its Hill radius: about what tides do there. */
const PUSH_TO_TIDES = 6;
/**
 * The orbit has to be within this fraction of the body's Hill radius: beyond, what the body orbits
 * takes the ship away. Moons are close to their planet, which is in the way too.
 */
const MAX_ORBIT_HILL = 0.66;
const MAX_MOON_ORBIT_HILL = 0.45;

/** Whether the engine is too weak against the body's gravity to get into the orbit. */
export function tooHeavy(body: { mass: number; radius: number }, thrust: number): boolean {
  return thrust < (MIN_THRUST_TO_WEIGHT * G * body.mass) / (body.radius + ORBIT_ALTITUDE) ** 2;
}

export type OrbitMeans =
  /** By the main engine, or the maneuvering thrusters where that is too strong. */
  | 'engine' | 'thrusters'
  /** What the body orbits would take the ship away. */
  | 'unstable'
  /** The main engine is too strong, and the thrusters are too weak, or too strong as well. */
  | 'untimed'
  /** The main engine is too weak against its gravity. */
  | 'heavy';

/** How a person gets into a low orbit around a planet or moon whose Hill radius is hill, if at all. */
export function orbitMeans(body: { kind: string; mass: number; radius: number }, hill: number, thrust: number, dt: number): OrbitMeans {
  if (tooHeavy(body, thrust)) return 'heavy';
  const low = body.radius + ORBIT_ALTITUDE;
  if (low >= (body.kind === 'moon' ? MAX_MOON_ORBIT_HILL : MAX_ORBIT_HILL) * hill) return 'unstable';
  const speed = Math.sqrt((G * body.mass) / low), second = dt / STEP_SECONDS;
  if (speed / thrust >= MIN_ORBIT_BURN * second) return 'engine';
  const push = pushAcceleration(thrust, dt), burn = speed / push / second;
  if (push < (PUSH_TO_TIDES * G * body.mass) / hill ** 2) return 'untimed';
  return burn >= MIN_PUSH_BURN && burn <= MAX_PUSH_BURN ? 'thrusters' : 'untimed';
}

/** Whether a person can get into a low orbit around it. */
export function canOrbit(...args: Parameters<typeof orbitMeans>): boolean {
  const means = orbitMeans(...args);
  return means === 'engine' || means === 'thrusters';
}
