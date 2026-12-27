import * as THREE from 'three';
import type { Ephemeris } from './ephemeris';
import { accelerationAt } from './physics';

/** Angular acceleration from a held rotation key, radians per real second². */
const ANGULAR_ACCELERATION = 0.5;

/** Rotation keys pressed in a step: each value is -1, 0 or 1. */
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
  /** The main engine. */
  thrust: boolean;
  /** Maneuvering thrusters pushing forward (+1) or backward (-1) along the main axis, or not (0). */
  translate: number;
}

/**
 * What the attitude autopilot does. It steers only by pressing the rotation keys, exactly as the
 * pilot would, and lets go the moment the pilot presses one.
 * - stop: brakes all spin;
 * - prograde / retrograde: turns the main axis along / against the velocity.
 * Either way it turns itself off once the ship is still (and on target).
 */
export type Autopilot = 'off' | 'stop' | 'prograde' | 'retrograde';

/** The ship's state, to be saved. */
export interface ShipSave {
  pos: number[];
  vel: number[];
  /** x, y, z, w. */
  orientation: number[];
  /** In clicks: pitch, yaw, roll. */
  spin: number[];
  autopilot: Autopilot;
}

/**
 * A massless spaceship: gravity of every body acts on it, it acts on none. Its main axis is its
 * local -z, the direction the cockpit looks in and the engine pushes towards.
 */
export class Ship {
  readonly pos = new Float64Array(3);
  readonly vel = new Float64Array(3);
  readonly orientation = new THREE.Quaternion();
  /**
   * Spin in the ship's own frame (x: pitch, y: yaw, z: roll), radians per real second. Every step
   * a rotation key is pressed changes it by exactly one click, so it is always a whole number of
   * clicks per axis, kept in spin.
   */
  readonly angularVelocity = new THREE.Vector3();
  autopilot: Autopilot = 'off';
  /** The rotation keys the last step pressed, by the pilot or the autopilot: the thrusters firing. */
  readonly fired: RotationInput = { pitch: 0, yaw: 0, roll: 0 };

  /** Main engine acceleration, AU per simulated year². */
  readonly thrust: number;
  /** Real seconds per step. */
  private readonly stepSeconds: number;
  /** Spin change from one step of a pressed key, radians per real second. */
  private readonly click: number;
  /** Acceleration when the maneuvering thrusters push along the main axis, AU per simulated year². */
  private readonly push: number;
  /** Spin in clicks (pitch, yaw, roll). */
  private readonly spin = [0, 0, 0];
  private readonly press: RotationInput = { pitch: 0, yaw: 0, roll: 0 };

  private readonly gravity = new Float64Array(3);
  private readonly forward = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly inverse = new THREE.Quaternion();

  /** stepSeconds: the real time every step takes at the natural time speed. */
  constructor(thrust: number, push: number, stepSeconds: number) {
    this.thrust = thrust;
    this.stepSeconds = stepSeconds;
    this.click = ANGULAR_ACCELERATION * stepSeconds;
    this.push = push;
  }

  save(): ShipSave {
    return {
      pos: [...this.pos], vel: [...this.vel], orientation: this.orientation.toArray(),
      spin: [...this.spin], autopilot: this.autopilot,
    };
  }

  restore({ pos, vel, orientation, spin, autopilot }: ShipSave): void {
    this.pos.set(pos);
    this.vel.set(vel);
    this.orientation.fromArray(orientation);
    for (let k = 0; k < 3; k++) this.spin[k] = spin[k];
    this.angularVelocity.fromArray(spin).multiplyScalar(this.click);
    this.autopilot = autopilot;
  }

  /**
   * Gravity from the bodies' current positions, so call this before they advance: the ship then
   * takes the same symplectic Euler step as they do.
   */
  computeGravity(bodies: Ephemeris): void {
    accelerationAt(bodies.mass, bodies.positions, bodies.offset(0), this.pos[0], this.pos[1], this.pos[2], this.gravity);
  }

  /** Advances the ship by dt simulated years (stepSeconds of real time). */
  step(input: ShipInput, dt: number): void {
    // Attitude: keys change the spin, which persists until countered (real time). The pilot's
    // keys take over from the autopilot.
    const manual = input.pitch !== 0 || input.yaw !== 0 || input.roll !== 0;
    if (manual) this.autopilot = 'off';
    const keys = manual || this.autopilot === 'off' ? input : this.steer();
    this.fired.pitch = keys.pitch;
    this.fired.yaw = keys.yaw;
    this.fired.roll = keys.roll;
    const spin = this.spin;
    spin[0] += keys.pitch;
    spin[1] += keys.yaw;
    spin[2] += keys.roll;
    this.angularVelocity.set(spin[0], spin[1], spin[2]).multiplyScalar(this.click);
    const angle = this.angularVelocity.length() * this.stepSeconds;
    if (angle > 0) {
      this.axis.copy(this.angularVelocity).normalize();
      this.orientation.multiply(this.turn.setFromAxisAngle(this.axis, angle)).normalize();
    }

    // Translation: kick with gravity and thrust, then drift (simulated time).
    const thrust = (input.thrust ? this.thrust : 0) + this.push * input.translate;
    this.mainAxis(this.forward);
    for (let k = 0; k < 3; k++) {
      this.vel[k] += this.gravity[k] * dt + thrust * dt * this.forward.getComponent(k);
      this.pos[k] += this.vel[k] * dt;
    }
  }

  /** The rotation keys the autopilot presses in this step. */
  private steer(): RotationInput {
    const [pitch, yaw, roll] = this.spin;
    // The turn still to go, as a rotation vector in the ship's frame (its z part is always 0).
    let toPitch = 0, toYaw = 0;
    const [vx, vy, vz] = this.vel;
    const speed = Math.hypot(vx, vy, vz);
    if (this.autopilot !== 'stop' && speed > 0) {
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
    // Still and nothing left to press: there, so let go.
    const { press } = this;
    if (pitch === 0 && yaw === 0 && roll === 0 && press.pitch === 0 && press.yaw === 0 && press.roll === 0) {
      this.autopilot = 'off';
    }
    return press;
  }

  /**
   * The key press (-1, 0 or 1) on one axis for the fastest turn by angle radians that still stops
   * exactly there: it heads for the highest spin from which braking one click per step, as the
   * pilot would, covers no more than the angle, and holds it until braking has to begin.
   */
  private towards(angle: number, spin: number): number {
    // With n clicks of spin after this step's press, this step and braking turn by
    // n + (n - 1) + ... + 1 = n(n + 1) / 2 steps' worth of one click.
    const perClick = this.click * this.stepSeconds;
    const n = Math.floor((Math.sqrt(1 + (8 * Math.abs(angle)) / perClick) - 1) / 2);
    return Math.sign(Math.sign(angle) * n - spin);
  }

  /** The orientation the given part of a step, 0 to 1, before now, into out. */
  orientationBefore(part: number, out: THREE.Quaternion): THREE.Quaternion {
    const angle = this.angularVelocity.length() * this.stepSeconds * part;
    out.copy(this.orientation);
    if (angle === 0) return out;
    this.axis.copy(this.angularVelocity).normalize();
    return out.multiply(this.turn.setFromAxisAngle(this.axis, -angle));
  }

  /** Unit vector of the main axis (where the cockpit looks and the engine pushes), into out. */
  mainAxis(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0, -1).applyQuaternion(this.orientation);
  }
}
