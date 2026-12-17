import * as THREE from 'three';
import type { Ephemeris } from './ephemeris';
import { accelerationAt } from './physics';

/** Angular acceleration from a held rotation key, radians per real second². */
const ANGULAR_ACCELERATION = 0.5;

const towardZero = (value: number, by: number) => Math.sign(value) * Math.max(Math.abs(value) - by, 0);

/** What the pilot is pressing: each value is -1, 0 or 1. */
export interface ShipInput {
  /** Nose up (+1) or down (-1). */
  pitch: number;
  /** Nose left (+1) or right (-1). */
  yaw: number;
  /** Roll left (+1) or right (-1) around the main axis. */
  roll: number;
  thrust: boolean;
}

/**
 * A massless spaceship: gravity of every body acts on it, it acts on none. Its main axis is its
 * local -z, the direction the cockpit looks in and the engine pushes towards.
 */
export class Ship {
  readonly pos = new Float64Array(3);
  readonly vel = new Float64Array(3);
  readonly orientation = new THREE.Quaternion();
  /** Spin in the ship's own frame (x: pitch, y: yaw, z: roll), radians per real second. */
  readonly angularVelocity = new THREE.Vector3();
  /** Braking all spin to zero; ends by itself when stopped, or when a rotation key is used. */
  stabilizing = false;

  /** Engine acceleration, AU per simulated year². */
  readonly thrust: number;

  private readonly gravity = new Float64Array(3);
  private readonly predictedGravity = new Float64Array(3);
  private readonly forward = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();

  constructor(thrust: number) {
    this.thrust = thrust;
  }

  /**
   * Gravity from the bodies' current positions, so call this before they advance: the ship then
   * takes the same symplectic Euler step as they do.
   */
  computeGravity(bodies: Ephemeris): void {
    accelerationAt(bodies.mass, bodies.positions, bodies.offset(0), this.pos[0], this.pos[1], this.pos[2], this.gravity);
  }

  /** Advances the ship by dt simulated years, which take realSeconds of real time. */
  step(input: ShipInput, dt: number, realSeconds: number): void {
    // Attitude: keys change the spin, which persists until countered (real time).
    const change = ANGULAR_ACCELERATION * realSeconds;
    if (input.pitch || input.yaw || input.roll) this.stabilizing = false;
    if (this.stabilizing) {
      // Same angular acceleration as the keys, against the spin on every axis.
      const w = this.angularVelocity;
      w.set(towardZero(w.x, change), towardZero(w.y, change), towardZero(w.z, change));
      if (w.x === 0 && w.y === 0 && w.z === 0) this.stabilizing = false;
    } else {
      this.angularVelocity.x += input.pitch * change;
      this.angularVelocity.y += input.yaw * change;
      this.angularVelocity.z += input.roll * change;
    }
    const angle = this.angularVelocity.length() * realSeconds;
    if (angle > 0) {
      this.axis.copy(this.angularVelocity).normalize();
      this.orientation.multiply(this.turn.setFromAxisAngle(this.axis, angle)).normalize();
    }

    // Translation: kick with gravity and thrust, then drift (simulated time).
    const thrust = input.thrust ? this.thrust : 0;
    this.mainAxis(this.forward);
    for (let k = 0; k < 3; k++) {
      this.vel[k] += (this.gravity[k] + thrust * this.forward.getComponent(k)) * dt;
      this.pos[k] += this.vel[k] * dt;
    }
  }

  /** Unit vector of the main axis (where the cockpit looks and the engine pushes), into out. */
  mainAxis(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0, -1).applyQuaternion(this.orientation);
  }

  /**
   * Predicts the ship's path over the bodies' known future, with the engine off or firing along
   * the current main axis the whole time (attitude held, spin ignored). Writes every
   * pointEvery-th position, starting with the current one, to out as x, y, z relative to the
   * ship's current position; returns the number of points written.
   */
  predict(bodies: Ephemeris, thrusting: boolean, dt: number, pointEvery: number, out: Float32Array): number {
    const [x0, y0, z0] = this.pos;
    let x = x0, y = y0, z = z0;
    let [vx, vy, vz] = this.vel;
    const thrust = thrusting ? this.thrust : 0;
    this.mainAxis(this.forward);
    const tx = thrust * this.forward.x, ty = thrust * this.forward.y, tz = thrust * this.forward.z;
    const g = this.predictedGravity;
    let points = 0;
    for (let k = 0; k < bodies.length && 3 * points < out.length; k++) {
      if (k % pointEvery === 0) {
        out[3 * points] = x - x0; out[3 * points + 1] = y - y0; out[3 * points + 2] = z - z0;
        points++;
      }
      accelerationAt(bodies.mass, bodies.positions, bodies.offset(k), x, y, z, g);
      vx += (g[0] + tx) * dt; vy += (g[1] + ty) * dt; vz += (g[2] + tz) * dt;
      x += vx * dt; y += vy * dt; z += vz * dt;
    }
    return points;
  }
}
