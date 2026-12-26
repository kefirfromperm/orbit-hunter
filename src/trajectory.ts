import * as THREE from 'three';

/**
 * Paths through the known future, the ship's and the bodies'. They are sampled at now and then
 * once per SAMPLE_STEPS steps of absolute time (steps since the start), so a sample stays at the
 * same moment, and the same place, from frame to frame. For the same reason their dashes are
 * pinned to absolute time too: they stay put while the ship flies along them. An arrowhead at the
 * far end shows which way each path goes.
 */

/** Paths are sampled once per this many steps of absolute time. */
export const SAMPLE_STEPS = 10;
/** Dash patterns repeat a whole number of times per this many steps of absolute time. */
const PATTERN_STEPS = 600;
/** Arrowhead length, pixels, and its half width as a fraction of that. */
const ARROW_PIXELS = 4;
const ARROW_HALF_WIDTH = 0.5;

export interface PathStyle {
  color: number;
  /** Dash and gap lengths, in steps, their sum dividing PATTERN_STEPS; a solid line without them. */
  dash?: number;
  gap?: number;
  /** Brightness at now and at the far end, multiplying the colour: the line fades into the future. */
  near: number;
  far: number;
}

/** Steps from now of the path's j-th sample, given the absolute step now (phase). */
export function sampleStep(phase: number, j: number): number {
  return j === 0 ? 0 : SAMPLE_STEPS - (phase % SAMPLE_STEPS) + (j - 1) * SAMPLE_STEPS;
}

/** Most samples a path through length steps can have. */
export const sampleCapacity = (length: number) => Math.ceil(length / SAMPLE_STEPS) + 2;

export class Path {
  /** Sample positions, x, y, z relative to the ship's current position: write, then update(). */
  readonly positions: Float32Array;
  private readonly lineGeometry = new THREE.BufferGeometry();
  private readonly distances: Float32Array;
  private readonly colors: Float32Array;
  private readonly line: THREE.Line;
  private readonly arrowGeometry = new THREE.BufferGeometry();
  private readonly arrowPositions = new Float32Array(12);
  private readonly arrow: THREE.LineSegments;
  private count = 0;
  private readonly color: THREE.Color;
  private readonly near: number;
  private readonly far: number;

  constructor(scene: THREE.Scene, capacity: number, style: PathStyle) {
    this.color = new THREE.Color(style.color);
    this.near = style.near;
    this.far = style.far;

    this.positions = new Float32Array(3 * capacity);
    this.distances = new Float32Array(capacity);
    this.colors = new Float32Array(3 * capacity);
    this.lineGeometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.lineGeometry.setAttribute('lineDistance', new THREE.BufferAttribute(this.distances, 1));
    this.lineGeometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    const material = style.gap
      ? new THREE.LineDashedMaterial({ vertexColors: true, dashSize: style.dash, gapSize: style.gap })
      : new THREE.LineBasicMaterial({ vertexColors: true });
    this.line = new THREE.Line(this.lineGeometry, material);
    this.line.frustumCulled = false;
    scene.add(this.line);

    // Two segments, four vertices.
    this.arrowGeometry.setAttribute('position', new THREE.BufferAttribute(this.arrowPositions, 3));
    this.arrowGeometry.setDrawRange(0, 0);
    const arrowColor = this.color.clone().multiplyScalar(style.near);
    this.arrow = new THREE.LineSegments(this.arrowGeometry, new THREE.LineBasicMaterial({ color: arrowColor }));
    this.arrow.frustumCulled = false;
    scene.add(this.arrow);
  }

  set visible(visible: boolean) {
    this.line.visible = this.arrow.visible = visible;
  }

  get visible(): boolean {
    return this.line.visible;
  }

  /** Draws it from there on: where the positions are relative to. */
  moveTo(origin: THREE.Vector3): void {
    this.line.position.copy(origin);
    this.arrow.position.copy(origin);
  }

  /**
   * Takes the first count samples written to positions, the j-th at sampleStep(phase, j), of a
   * path through length steps.
   */
  update(count: number, phase: number, length: number): void {
    const { distances, colors, color, near, far } = this;
    const base = phase % PATTERN_STEPS;
    this.count = count;
    for (let j = 0; j < count; j++) {
      const k = sampleStep(phase, j);
      distances[j] = base + k;
      const brightness = near + (far - near) * (k / length);
      colors[3 * j] = color.r * brightness;
      colors[3 * j + 1] = color.g * brightness;
      colors[3 * j + 2] = color.b * brightness;
    }
    const { attributes } = this.lineGeometry;
    attributes.position.needsUpdate = attributes.lineDistance.needsUpdate = attributes.color.needsUpdate = true;
    this.lineGeometry.setDrawRange(0, count);
  }

  /**
   * Draws the arrowhead at the path's end, pointing the way it goes, ARROW_PIXELS long for a
   * camera at the ship's position (the origin) whose pixel covers perPixel per unit of distance.
   */
  fitArrow(perPixel: number): void {
    if (!this.visible) return;
    this.arrowGeometry.setDrawRange(0, 0);
    const p = this.positions, j = this.count - 1;
    if (j < 1) return;
    const x = p[3 * j], y = p[3 * j + 1], z = p[3 * j + 2];
    const d = Math.hypot(x, y, z);
    if (d === 0) return;
    // View direction to the tip.
    const vx = x / d, vy = y / d, vz = z / d;
    // The way the path goes: from the last sample that differs from the end.
    let i = j - 1;
    while (i > 0 && p[3 * i] === x && p[3 * i + 1] === y && p[3 * i + 2] === z) i--;
    let tx = x - p[3 * i], ty = y - p[3 * i + 1], tz = z - p[3 * i + 2];
    // Across the view: without its part along the line of sight.
    const length = Math.hypot(tx, ty, tz);
    const along = tx * vx + ty * vy + tz * vz;
    tx -= along * vx; ty -= along * vy; tz -= along * vz;
    const across = Math.hypot(tx, ty, tz);
    if (length === 0 || across < 1e-3 * length) return; // heading straight at us or away
    tx /= across; ty /= across; tz /= across;
    // Sideways on screen: view × direction.
    const sx = vy * tz - vz * ty, sy = vz * tx - vx * tz, sz = vx * ty - vy * tx;
    const size = ARROW_PIXELS * perPixel * d, half = ARROW_HALF_WIDTH * size;
    const bx = x - size * tx, by = y - size * ty, bz = z - size * tz;
    this.arrowPositions.set([
      x, y, z, bx + half * sx, by + half * sy, bz + half * sz,
      x, y, z, bx - half * sx, by - half * sy, bz - half * sz,
    ]);
    this.arrowGeometry.setDrawRange(0, 4);
    this.arrowGeometry.attributes.position.needsUpdate = true;
  }
}
