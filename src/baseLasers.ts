import * as THREE from 'three';

// The lasers of an alien base. It only sees the ship by the glow of its reactor at work, that is while the
// main engine or the lasers of the ship are on, and aims badly: from afar it hardly ever hits.

const KM_PER_AU = 149597870.7;

/** Time from one pulse to the next, seconds. */
const PULSE_INTERVAL = 0.5;
/** Time constant with which a beam fades, and how long it is drawn, seconds. */
const PULSE_FADE = 0.12;
const PULSE_SECONDS = 0.45;
/** A pulse goes off anywhere within this angle of the ship, radians. */
const AIM_ERROR = THREE.MathUtils.degToRad(1);
/** The beams are this wide, in radius: the ship is hit if it is inside. */
const BEAM_RADIUS = 1 / KM_PER_AU;
/** Only its bright core is drawn: the whole beam would fill the view, cut off at the camera's near plane. */
const CORE_RADIUS = 0.15 * BEAM_RADIUS;
const BEAM_COLOR = 0xb45cff;

const UP = new THREE.Vector3(0, 1, 0);

export class BaseLasers {
  /** The beam, along +y from the origin, of length 1 until scaled. */
  readonly group = new THREE.Group();
  private readonly materials: (THREE.LineBasicMaterial | THREE.MeshBasicMaterial)[];
  private readonly direction = new THREE.Vector3();
  /** Seconds since the last pulse. */
  private age = Infinity;

  constructor() {
    const look = { color: BEAM_COLOR, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
    // The line keeps the beam visible where it is thinner than a pixel.
    const thin = new THREE.LineBasicMaterial(look);
    const wide = new THREE.MeshBasicMaterial(look);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), UP]), thin);
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, 0.5, 0), wide);
    line.frustumCulled = tube.frustumCulled = false;
    this.materials = [thin, wide];
    this.group.add(line, tube);
    this.group.visible = false;
  }

  /**
   * Call every frame, seconds of real time long, with where the base is from the ship, and whether it sees
   * the ship. Returns whether it fires a pulse in this frame, and whether that hits the ship.
   */
  update(base: THREE.Vector3, sees: boolean, seconds: number): 'hit' | 'miss' | null {
    this.age += seconds;
    const fires = sees && seconds > 0 && this.age >= PULSE_INTERVAL;
    let hit = false;
    if (fires) {
      this.age = 0;
      const distance = base.length();
      // Evenly over the disc of that angular radius around the ship.
      const error = AIM_ERROR * Math.sqrt(Math.random());
      this.direction.copy(base).divideScalar(-distance);
      const across = new THREE.Vector3().randomDirection().cross(this.direction).normalize();
      this.direction.applyAxisAngle(across, error);
      hit = distance * Math.sin(error) < BEAM_RADIUS;
      // Well past the ship.
      this.group.scale.set(CORE_RADIUS, 3 * distance, CORE_RADIUS);
      this.group.quaternion.setFromUnitVectors(UP, this.direction);
    }
    this.group.position.copy(base);
    this.group.visible = this.age < PULSE_SECONDS;
    for (const material of this.materials) material.opacity = Math.exp(-this.age / PULSE_FADE);
    return fires ? (hit ? 'hit' : 'miss') : null;
  }

  hide(): void {
    this.age = Infinity;
    this.group.visible = false;
  }
}
