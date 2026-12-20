import * as THREE from 'three';
import type { Ephemeris } from './ephemeris';
import { accelerationAt } from './physics';

/** Angular acceleration from a held rotation key, radians per real second². */
const ANGULAR_ACCELERATION = 0.5;

/** Rotation keys pressed this frame: each value is -1, 0 or 1. */
export interface RotationInput {
  /** Nose up (+1) or down (-1). */
  pitch: number;
  /** Nose left (+1) or right (-1). */
  yaw: number;
  /** Roll left (+1, right side up) or right (-1) around the main axis. */
  roll: number;
}

/** What the pilot is pressing. */
export interface ShipInput extends RotationInput {
  thrust: boolean;
}

/**
 * What the attitude autopilot does. It steers only by pressing the rotation keys, exactly as the
 * pilot would, and lets go the moment the pilot presses one.
 * - stop: brakes all spin, then turns itself off;
 * - prograde / retrograde: turns the main axis along / against the velocity and holds it there.
 */
export type Autopilot = 'off' | 'stop' | 'prograde' | 'retrograde';

/**
 * A massless spaceship: gravity of every body acts on it, it acts on none. Its main axis is its
 * local -z, the direction the cockpit looks in and the engine pushes towards.
 */
export class Ship {
  readonly pos = new Float64Array(3);
  readonly vel = new Float64Array(3);
  readonly orientation = new THREE.Quaternion();
  /**
   * Spin in the ship's own frame (x: pitch, y: yaw, z: roll), radians per real second. Every frame
   * a rotation key is pressed changes it by exactly one click, so it is always a whole number of
   * clicks per axis, kept in spin.
   */
  readonly angularVelocity = new THREE.Vector3();
  autopilot: Autopilot = 'off';

  /** Engine acceleration, AU per simulated year². */
  readonly thrust: number;
  /** Real seconds per step. */
  private readonly frameSeconds: number;
  /** Spin change from one frame of a pressed key, radians per real second. */
  private readonly click: number;
  /** Spin in clicks (pitch, yaw, roll). */
  private readonly spin = [0, 0, 0];
  private readonly press: RotationInput = { pitch: 0, yaw: 0, roll: 0 };

  private readonly gravity = new Float64Array(3);
  private readonly predictedGravity = new Float64Array(3);
  private readonly forward = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly inverse = new THREE.Quaternion();

  /** frameSeconds: the real time every step takes. */
  constructor(thrust: number, frameSeconds: number) {
    this.thrust = thrust;
    this.frameSeconds = frameSeconds;
    this.click = ANGULAR_ACCELERATION * frameSeconds;
  }

  /**
   * Gravity from the bodies' current positions, so call this before they advance: the ship then
   * takes the same symplectic Euler step as they do.
   */
  computeGravity(bodies: Ephemeris): void {
    accelerationAt(bodies.mass, bodies.positions, bodies.offset(0), this.pos[0], this.pos[1], this.pos[2], this.gravity);
  }

  /** Advances the ship by dt simulated years (one frame of real time). */
  step(input: ShipInput, dt: number): void {
    // Attitude: keys change the spin, which persists until countered (real time). The pilot's
    // keys take over from the autopilot.
    const manual = input.pitch !== 0 || input.yaw !== 0 || input.roll !== 0;
    if (manual) this.autopilot = 'off';
    const keys = manual || this.autopilot === 'off' ? input : this.steer();
    const spin = this.spin;
    spin[0] += keys.pitch;
    spin[1] += keys.yaw;
    spin[2] += keys.roll;
    this.angularVelocity.set(spin[0], spin[1], spin[2]).multiplyScalar(this.click);
    const angle = this.angularVelocity.length() * this.frameSeconds;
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

  /** The rotation keys the autopilot presses this frame. */
  private steer(): RotationInput {
    const [pitch, yaw, roll] = this.spin;
    // The turn still to go, as a rotation vector in the ship's frame (its z part is always 0).
    let toPitch = 0, toYaw = 0;
    const [vx, vy, vz] = this.vel;
    const speed = Math.hypot(vx, vy, vz);
    if (this.autopilot === 'stop') {
      if (pitch === 0 && yaw === 0 && roll === 0) this.autopilot = 'off';
    } else if (speed > 0) {
      const sign = this.autopilot === 'prograde' ? 1 : -1;
      const t = this.target
        .set(vx, vy, vz)
        .multiplyScalar(sign / speed)
        .applyQuaternion(this.inverse.copy(this.orientation).invert());
      // Turn the main axis (0, 0, -1) onto t: around main × t = (t.y, -t.x, 0), by the angle between.
      const sin = Math.hypot(t.x, t.y);
      const angle = Math.atan2(sin, -t.z);
      if (sin > 0) {
        toPitch = (t.y / sin) * angle;
        toYaw = (-t.x / sin) * angle;
      } else if (t.z > 0) {
        toPitch = Math.PI; // exactly backwards: flip over nose up
      }
    }
    // Roll does not move the main axis, so it is only braked.
    this.press.pitch = this.towards(toPitch, pitch);
    this.press.yaw = this.towards(toYaw, yaw);
    this.press.roll = this.towards(0, roll);
    return this.press;
  }

  /**
   * The key press (-1, 0 or 1) on one axis for the fastest turn by angle radians that still stops
   * exactly there: it heads for the highest spin from which braking one click per frame, as the
   * pilot would, covers no more than the angle, and holds it until braking has to begin.
   */
  private towards(angle: number, spin: number): number {
    // With n clicks of spin after this frame's press, this frame and braking turn by
    // n + (n - 1) + ... + 1 = n(n + 1) / 2 frames' worth of one click.
    const perClick = this.click * this.frameSeconds;
    const n = Math.floor((Math.sqrt(1 + (8 * Math.abs(angle)) / perClick) - 1) / 2);
    return Math.sign(Math.sign(angle) * n - spin);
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
