import * as THREE from 'three';

/** Time from one pulse to the next, seconds. Every pulse is one hit. */
const PULSE_INTERVAL = 0.1;
/** Time constant with which a pulse's flash fades, seconds. */
const PULSE_FADE = 0.025;
/** A beam's radius and its distance from the main axis (as in docs/spaceship-model), metres. */
const BEAM_RADIUS = 0.06;
const BEAM_OFFSET = 4.15;
/** Beams are drawn at least this wide each way, pixels, so they stay visible up to the centre. */
const MIN_HALF_WIDTH_PIXELS = 0.5;

const vertexShader = `
  varying vec2 at;
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
    // The tangents of the angles from the main axis.
    at = position.xy / vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
  }`;

const fragmentShader = `
  uniform float brightness;
  varying vec2 at;
  void main() {
    // The four beams are the diagonals; fold them into one.
    vec2 q = abs(at);
    float across = abs(q.x - q.y) * 0.7071;
    // The point of the beam seen here, at the angle a from the main axis, is BEAM_OFFSET / tan(a)
    // ahead; the view shrinks the beam's radius by that distance.
    float tangent = (q.x + q.y) * 0.7071;
    float halfWidth = ${BEAM_RADIUS} * tangent / ${BEAM_OFFSET};
    float d = across / max(halfWidth, ${MIN_HALF_WIDTH_PIXELS} * fwidth(at.y));
    float core = exp(-d * d);
    float glow = exp(-1.2 * d);
    gl_FragColor = vec4(brightness * (vec3(1.0, 0.1, 0.12) * glow + vec3(1.0, 0.75, 0.75) * core), 1.0);
  }`;

/**
 * The four lasers on the wings, as the cockpit sees them. They fire rapid pulses, all four at once.
 * The beams are parallel to the main axis, instant and endless, so every pulse flashes along its
 * whole beam at once, and in perspective the beams run along the diagonals from the corners of the
 * 90 degree view to its very centre, ever thinner. The wings are metres long and bodies are
 * kilometres away, so a body ahead hides none of a beam that could be seen: they are drawn over
 * everything.
 */
export class Lasers {
  readonly mesh: THREE.Mesh;
  private readonly brightness = { value: 0 };
  /** Seconds since the last pulse. */
  private age = Infinity;

  constructor() {
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2), // the whole view, in clip space
      new THREE.ShaderMaterial({
        uniforms: { brightness: this.brightness },
        vertexShader,
        fragmentShader,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.mesh.visible = false;
  }

  /**
   * Call every frame, seconds of real time long, with whether the lasers fire. Returns whether a
   * pulse starts in this frame; the first one does as soon as they start firing, if the last is long enough ago.
   */
  update(firing: boolean, seconds: number): boolean {
    this.age += seconds;
    const pulse = firing && this.age >= PULSE_INTERVAL;
    // What is over the interval counts for the next pulse, so that they keep their rate.
    if (pulse) this.age = this.age < 2 * PULSE_INTERVAL ? this.age - PULSE_INTERVAL : 0;
    // A pulse flashes to its end, though the key was only tapped.
    this.mesh.visible = this.age < PULSE_INTERVAL;
    this.brightness.value = Math.exp(-this.age / PULSE_FADE);
    return pulse;
  }
}
