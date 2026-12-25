import { hitTime } from './collision';
import type { Ephemeris } from './ephemeris';
import { accelerationAt } from './physics';

const gravity = new Float64Array(3);

/** Where a predicted path first hits a body. */
export interface Impact {
  body: number;
  /** When, in steps from the start of the path. */
  steps: number;
  /** The ship's speed relative to the body, AU/year. */
  speed: number;
}

/**
 * Predicts the ship's path over the bodies' known future, from its position and velocity now, with
 * a constant acceleration push from the engine on top of gravity. Writes the current position and
 * then the position at every step k ahead where the absolute step is a multiple of pointEvery, to
 * out as x, y, z relative to the ship's current position. Returns the number of points written, and the path's first impact on a
 * body (of the given radii), if any; the points go on past it as if the body were not solid.
 */
export function predictPath(
  bodies: Ephemeris, radii: ArrayLike<number>, pos: ArrayLike<number>, vel: ArrayLike<number>, push: ArrayLike<number>,
  dt: number, pointEvery: number, out: Float64Array,
): { count: number; impact: Impact | null } {
  const x0 = pos[0], y0 = pos[1], z0 = pos[2];
  let x = x0, y = y0, z = z0;
  let vx = vel[0], vy = vel[1], vz = vel[2];
  const tx = push[0], ty = push[1], tz = push[2];
  const phase = bodies.step;
  let points = 0;
  let impact: Impact | null = null;
  for (let k = 0; k < bodies.length && 3 * points < out.length; k++) {
    if (k === 0 || (phase + k) % pointEvery === 0) {
      out[3 * points] = x - x0; out[3 * points + 1] = y - y0; out[3 * points + 2] = z - z0;
      points++;
    }
    accelerationAt(bodies.mass, bodies.positions, bodies.offset(k), x, y, z, gravity);
    vx += (gravity[0] + tx) * dt; vy += (gravity[1] + ty) * dt; vz += (gravity[2] + tz) * dt;
    const px = x, py = y, pz = z;
    x += vx * dt; y += vy * dt; z += vz * dt;
    // The bodies' positions after the last step are not known.
    if (!impact && k + 1 < bodies.length) impact = findImpact(bodies, radii, k, px, py, pz, x, y, z, dt);
  }
  return { count: points, impact };
}

/** The first body hit in the step from k to k + 1, which takes the ship from p to q, if any. */
function findImpact(
  bodies: Ephemeris, radii: ArrayLike<number>, k: number,
  px: number, py: number, pz: number, qx: number, qy: number, qz: number, dt: number,
): Impact | null {
  const { positions } = bodies;
  const before = bodies.offset(k), after = bodies.offset(k + 1);
  let impact: Impact | null = null;
  for (let i = 0; i < radii.length; i++) {
    const b = before + 3 * i, a = after + 3 * i;
    const ax = px - positions[b], ay = py - positions[b + 1], az = pz - positions[b + 2];
    const dx = qx - positions[a] - ax, dy = qy - positions[a + 1] - ay, dz = qz - positions[a + 2] - az;
    const t = hitTime(ax, ay, az, dx, dy, dz, radii[i]);
    if (t < 0 || (impact && impact.steps <= k + t)) continue;
    impact = { body: i, steps: k + t, speed: Math.hypot(dx, dy, dz) / dt };
  }
  return impact;
}
