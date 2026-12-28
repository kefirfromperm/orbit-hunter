import * as THREE from 'three';
import type { Gun } from './baseDamage';

// The lasers of an alien base, mounted on its outer layer: those shot off with it fire no more. From afar
// the base only sees the ship by the glow of its reactor at work, that is while the main engine or the lasers of the
// ship are on; from close by it always sees it. It goes on firing a little after it has lost the ship. It aims badly:
// from afar it hardly ever hits.

const KM_PER_AU = 149597870.7;

/** A pulse goes off anywhere within this angle of the ship, radians. */
const AIM_ERROR = THREE.MathUtils.degToRad(1);
/** The beams are this wide, in radius: the ship is hit if it is inside. */
const BEAM_RADIUS = 1 / KM_PER_AU;
/** At this distance a base with all its lasers hits a ship it goes on seeing after this many seconds, on average. */
const DEADLY_DISTANCE = 1000 / KM_PER_AU;
const DEADLY_SECONDS = 10;
/** Of those, how long it has to see the ship before it opens fire: its lasers have to turn there first. */
const TURN_SECONDS = 1.5;
/** Pulses per second that takes, of all the lasers facing the ship together. */
const PULSE_RATE = ((DEADLY_DISTANCE * Math.sin(AIM_ERROR)) / BEAM_RADIUS) ** 2 / (DEADLY_SECONDS - TURN_SECONDS);
/** The base goes on firing this long after it has lost the ship, seconds, as long as nothing comes in between; then it has to turn its lasers anew. */
const LINGER_SECONDS = 1;
/** Lasers face the ship if the cosine of the angle to it, seen from the base's centre, is at least this. */
const FACING = -0.1;

/** Time constant with which a beam fades, and how long it is drawn, seconds. */
const PULSE_FADE = 0.06;
const PULSE_SECONDS = 0.25;
/** Only the beam's bright core is drawn: all of it would fill the view, cut off at the camera's near plane. */
const CORE_RADIUS = 0.15 * BEAM_RADIUS;
const BEAM_COLOR = 0xb45cff;

const UP = new THREE.Vector3(0, 1, 0);
const LINE = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), UP]);
const TUBE = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, 0.5, 0);

/** One laser's beam, along +y from its muzzle, of length 1 until scaled. */
class Beam {
  readonly group = new THREE.Group();
  /** The muzzle, from the base's centre, when it fired. */
  readonly muzzle = new THREE.Vector3();
  private readonly materials: THREE.Material[];
  /** Seconds since the last pulse. */
  private age = Infinity;

  constructor() {
    const look = { color: BEAM_COLOR, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
    // The line keeps the beam visible where it is thinner than a pixel.
    const thin = new THREE.LineBasicMaterial(look), wide = new THREE.MeshBasicMaterial(look);
    const line = new THREE.Line(LINE, thin), tube = new THREE.Mesh(TUBE, wide);
    line.frustumCulled = tube.frustumCulled = false;
    this.materials = [thin, wide];
    this.group.add(line, tube);
    this.group.visible = false;
  }

  /** Fires from the muzzle, with the base at some place from the ship; returns whether that hits the ship. */
  fire(base: THREE.Vector3): boolean {
    this.age = 0;
    const direction = base.clone().add(this.muzzle).negate(), distance = direction.length();
    direction.divideScalar(distance);
    // Evenly over the disc of that angular radius around the ship.
    const error = AIM_ERROR * Math.sqrt(Math.random());
    direction.applyAxisAngle(new THREE.Vector3().randomDirection().cross(direction).normalize(), error);
    // Well past the ship.
    this.group.scale.set(CORE_RADIUS, 3 * distance, CORE_RADIUS);
    this.group.quaternion.setFromUnitVectors(UP, direction);
    return distance * Math.sin(error) < BEAM_RADIUS;
  }

  update(base: THREE.Vector3, seconds: number): void {
    this.group.position.copy(base).add(this.muzzle);
    this.group.visible = this.age < PULSE_SECONDS;
    for (const material of this.materials) material.opacity = Math.exp(-this.age / PULSE_FADE);
    this.age += seconds;
  }

  hide(): void {
    this.age = Infinity;
    this.group.visible = false;
  }
}

export class BaseLasers {
  readonly group = new THREE.Group();
  private readonly guns: Gun[];
  private readonly radius: number;
  private readonly beams: Beam[];
  /** Seconds since the base last saw the ship. */
  private unseen = Infinity;
  /** How long it has seen the ship, seconds, since it last lost it for good. */
  private seen = 0;
  /** The part of the next pulse that is due already, and the laser that fired last. */
  private due = 0;
  private last = 0;
  /** Whether it has been firing in the last step. */
  firing = false;

  /** The guns are in the base's frame, in base radii. */
  constructor(guns: Gun[], radius: number) {
    this.guns = guns;
    this.radius = radius;
    this.beams = guns.map(() => new Beam());
    this.group.add(...this.beams.map((beam) => beam.group));
  }

  /**
   * Call every step, seconds of real time long, with where the base is from the ship and how it is turned,
   * whether anything keeps it from firing at the ship, and whether it sees the ship. The lasers facing the ship
   * take turns. Returns whether a pulse is fired in this step, and whether one hits the ship.
   */
  update(base: THREE.Vector3, turn: THREE.Quaternion, clear: boolean, sees: boolean, seconds: number): 'hit' | 'miss' | null {
    this.unseen = sees ? 0 : this.unseen + seconds;
    if (sees) this.seen += seconds;
    else if (this.unseen >= LINGER_SECONDS || !clear) this.seen = 0;
    let result: 'hit' | 'miss' | null = null;
    const toShip = base.clone().normalize().negate().applyQuaternion(turn.clone().invert());
    const facing = this.guns.flatMap((gun, i) => (gun.at.dot(toShip) >= FACING * gun.at.length() ? [i] : []));
    const working = facing.filter((i) => this.guns[i].works());
    this.firing = clear && this.seen >= TURN_SECONDS && this.unseen < LINGER_SECONDS && working.length > 0;
    if (this.firing) {
      // Every laser keeps its own pace, so the base fires the less, the fewer are left.
      this.due += (seconds * PULSE_RATE * working.length) / facing.length;
      for (; this.due >= 1; this.due--) {
        this.last = working.find((i) => i > this.last) ?? working[0];
        const beam = this.beams[this.last];
        beam.muzzle.copy(this.guns[this.last].at).multiplyScalar(this.radius).applyQuaternion(turn);
        if (beam.fire(base)) result = 'hit';
        else result ??= 'miss';
      }
    }
    return result;
  }

  /** Shows the beams. Call every frame, seconds of real time long, with where the base is drawn. */
  draw(base: THREE.Vector3, seconds: number): void {
    for (const beam of this.beams) beam.update(base, seconds);
  }

  hide(): void {
    this.unseen = Infinity;
    this.seen = 0;
    this.firing = false;
    for (const beam of this.beams) beam.hide();
  }
}
