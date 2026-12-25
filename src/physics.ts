// Units: AU, solar masses, years. In these units G = 4π².
export const G = 4 * Math.PI * Math.PI;

/**
 * Gravitational acceleration, written to out, of a massless test particle at (x, y, z) from the
 * bodies with the given masses whose positions are interleaved in pos, starting at offset.
 */
export function accelerationAt(
  mass: Float64Array,
  pos: Float64Array,
  offset: number,
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): void {
  let ax = 0, ay = 0, az = 0;
  for (let j = 0; j < mass.length; j++) {
    const j3 = offset + 3 * j;
    const dx = pos[j3] - x, dy = pos[j3 + 1] - y, dz = pos[j3 + 2] - z;
    const r2 = dx * dx + dy * dy + dz * dz;
    const f = (G * mass[j]) / (r2 * Math.sqrt(r2));
    ax += dx * f; ay += dy * f; az += dz * f;
  }
  out[0] = ax; out[1] = ay; out[2] = az;
}

/** N material points with mutual Newtonian gravity, integrated with symplectic Euler. */
export class NBody {
  readonly n: number;
  readonly mass: Float64Array;
  /** Interleaved x, y, z. */
  readonly pos: Float64Array;
  readonly vel: Float64Array;
  private readonly acc: Float64Array;

  constructor(mass: ArrayLike<number>, pos: ArrayLike<number>, vel: ArrayLike<number>) {
    this.n = mass.length;
    this.mass = Float64Array.from(mass);
    this.pos = Float64Array.from(pos);
    this.vel = Float64Array.from(vel);
    this.acc = new Float64Array(3 * this.n);
  }

  static of(bodies: { mass: number; pos: number[]; vel: number[] }[]): NBody {
    return new NBody(bodies.map((b) => b.mass), bodies.flatMap((b) => b.pos), bodies.flatMap((b) => b.vel));
  }

  /** One symplectic (semi-implicit) Euler step: v += a(x)·dt, then x += v·dt. */
  step(dt: number): void {
    this.computeAccelerations();
    const { pos, vel, acc } = this;
    for (let k = 0; k < pos.length; k++) {
      vel[k] += acc[k] * dt;
      pos[k] += vel[k] * dt;
    }
  }

  private computeAccelerations(): void {
    const { n, mass, pos, acc } = this;
    acc.fill(0);
    for (let i = 0; i < n; i++) {
      const i3 = 3 * i;
      const xi = pos[i3], yi = pos[i3 + 1], zi = pos[i3 + 2];
      const gmi = G * mass[i];
      let axi = 0, ayi = 0, azi = 0;
      for (let j = i + 1; j < n; j++) {
        const j3 = 3 * j;
        const dx = pos[j3] - xi, dy = pos[j3 + 1] - yi, dz = pos[j3 + 2] - zi;
        const r2 = dx * dx + dy * dy + dz * dz;
        const invR3 = 1 / (r2 * Math.sqrt(r2));
        const fi = G * mass[j] * invR3;
        const fj = gmi * invR3;
        axi += dx * fi; ayi += dy * fi; azi += dz * fi;
        acc[j3] -= dx * fj; acc[j3 + 1] -= dy * fj; acc[j3 + 2] -= dz * fj;
      }
      acc[i3] += axi; acc[i3 + 1] += ayi; acc[i3 + 2] += azi;
    }
  }
}

/**
 * Periapsis and apoapsis distances, from the central body's centre, of a massless particle moving
 * under the gravity of that one body alone (the two-body problem), given the particle's position
 * r and velocity v relative to it and the body's gravitational parameter mu = G·M. apoapsis is
 * Infinity when the orbit is not an ellipse (parabola or hyperbola: the particle escapes).
 */
export function apsides(
  mu: number,
  rx: number, ry: number, rz: number,
  vx: number, vy: number, vz: number,
): { periapsis: number; apoapsis: number } {
  const r = Math.hypot(rx, ry, rz);
  const energy = (vx * vx + vy * vy + vz * vz) / 2 - mu / r;
  // Specific angular momentum h = r × v.
  const hx = ry * vz - rz * vy, hy = rz * vx - rx * vz, hz = rx * vy - ry * vx;
  const h2 = hx * hx + hy * hy + hz * hz;
  const e = Math.sqrt(Math.max(0, 1 + (2 * energy * h2) / (mu * mu)));
  // h² / (mu (1 + e)) holds for every conic, also where a = -mu / 2ε is infinite or negative.
  const periapsis = h2 / (mu * (1 + e));
  const apoapsis = energy < 0 ? (-mu / (2 * energy)) * (1 + e) : Infinity;
  return { periapsis, apoapsis };
}
