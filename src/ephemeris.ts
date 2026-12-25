import type { NBody } from './physics';

/**
 * Positions of all bodies for the current step and the next length - 1 steps. The simulation runs
 * that far ahead, so the bodies' future is known exactly, e.g. to predict where the ship will go.
 */
export class Ephemeris {
  readonly length: number;
  readonly mass: Float64Array;
  /** Positions of all bodies at each step, interleaved x, y, z; a ring of length steps. */
  readonly positions: Float64Array;
  /** Velocities of all bodies at the current step, interleaved x, y, z. */
  readonly velocity: Float64Array;
  /** Steps taken since the start: the absolute step of now. */
  step = 0;

  private readonly sim: NBody;
  private readonly dt: number;
  private readonly stride: number;
  private head = 0;

  /** Takes over sim, whose current state becomes step 0, and advances it length - 1 steps. */
  constructor(sim: NBody, dt: number, length: number) {
    this.sim = sim;
    this.dt = dt;
    this.length = length;
    this.mass = sim.mass;
    this.stride = sim.pos.length;
    this.positions = new Float64Array(length * this.stride);
    this.velocity = Float64Array.from(sim.vel);
    this.positions.set(sim.pos, 0);
    for (let k = 1; k < length; k++) {
      sim.step(dt);
      this.positions.set(sim.pos, k * this.stride);
    }
  }

  /** Offset in positions of the bodies k steps from now, 0 <= k < length. */
  offset(k: number): number {
    return ((this.head + k) % this.length) * this.stride;
  }

  /** Moves now one step forward. */
  advance(): void {
    // Symplectic Euler moves every body by its new velocity times dt, so the step's displacement
    // gives the velocity at the next step exactly.
    const now = this.offset(0), next = this.offset(1);
    for (let k = 0; k < this.stride; k++) {
      this.velocity[k] = (this.positions[next + k] - this.positions[now + k]) / this.dt;
    }
    this.step++;
    const freed = this.head;
    this.head = (this.head + 1) % this.length;
    this.sim.step(this.dt);
    this.positions.set(this.sim.pos, freed * this.stride);
  }
}
