import * as THREE from 'three';
import type { Body } from './generate';

// The alien orbital base: the detector's circle around where its signal comes from, how the lasers hit it, and its explosion. How it looks is in baseDesigns.ts.
// Its motion is that of any other body
// (see generate.ts), though its mass is too small to matter.

const KM_PER_AU = 149597870.7;

/** The index of a body in the way from the ship, at pos, to the one at index target; -1 if that is in direct view. */
export function inTheWay(bodies: Body[], target: number, pos: ArrayLike<number>, positions: Float64Array, now: number): number {
  const t = now + 3 * target;
  const dx = positions[t] - pos[0], dy = positions[t + 1] - pos[1], dz = positions[t + 2] - pos[2];
  const d2 = dx * dx + dy * dy + dz * dz;
  for (let i = 0; i < bodies.length; i++) {
    if (i === target) continue;
    const p = now + 3 * i;
    const x = positions[p] - pos[0], y = positions[p + 1] - pos[1], z = positions[p + 2] - pos[2];
    // The point of the line of sight nearest to the body's centre.
    const u = THREE.MathUtils.clamp((x * dx + y * dy + z * dz) / d2, 0, 1);
    if (Math.hypot(x - u * dx, y - u * dy, z - u * dz) < bodies[i].radius) return i;
  }
  return -1;
}

/** Within this distance the lasers' aim is corrected by up to this angle, radians: by hand a finer one is hopeless. */
const AIM_HELP_DISTANCE = 100_000 / KM_PER_AU;
const AIM_HELP = THREE.MathUtils.degToRad(0.3);

/**
 * Where lasers fired along the unit vector axis go, given a target of some radius at offset from the
 * ship: straight on if that hits its sphere, or, a little off a distant one, somewhere at random into
 * it, or null for a miss. The help is good for shooting parts off from afar, not for the energy centre.
 */
export function aimLasers(axis: THREE.Vector3, offset: THREE.Vector3, radius: number): { direction: THREE.Vector3; helped: boolean } | null {
  const d = offset.length(), angle = axis.angleTo(offset);
  if (angle <= Math.asin(Math.min(1, radius / d))) return { direction: axis.clone(), helped: false };
  if (d >= AIM_HELP_DISTANCE || angle > AIM_HELP) return null;
  const direction = new THREE.Vector3().randomDirection().multiplyScalar(0.9 * radius * Math.random()).add(offset).normalize();
  return { direction, helped: true };
}

/** At this distance, and closer, the detector is at its most precise. */
const DETECTOR_NEAR = 20_000 / KM_PER_AU;
/** The circle's angular radius, degrees, and the opacity of its centre, nearest and farthest. */
const CIRCLE_DEGREES = [1, 14];
const CIRCLE_OPACITY = [0.4, 0.1];
/** From this fraction of its radius outwards it dissolves, to nothing at the border. */
const CIRCLE_SOLID = 0.35;
/** How far off its centre the source can be, as a fraction of the radius, and how fast that slowly drifts, radians per second. */
const CIRCLE_ERROR = 0.65;
const DRIFT = [0.016, 0.023];

/**
 * The detector's circle, faint red, dissolving towards the border: the source is somewhere inside it, not in the middle. The farther the
 * source, the larger and the more transparent the circle.
 */
export class Detector {
  readonly mesh = new THREE.Mesh(
    new THREE.CircleGeometry(1, 96),
    new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color(0xff2418) }, opacity: { value: 1 } },
      vertexShader: `
        varying vec2 at;
        void main() {
          at = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 color;
        uniform float opacity;
        varying vec2 at;
        void main() {
          gl_FragColor = vec4(color, opacity * (1.0 - smoothstep(${CIRCLE_SOLID}, 1.0, length(at))));
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  /** The distance at which the circle is largest. */
  private readonly far: number;
  /** Which way the source is off the centre, and how far; it drifts. */
  private readonly phase = [Math.random() * 2 * Math.PI, Math.random() * 2 * Math.PI];
  private readonly direction = new THREE.Vector3();
  private readonly across = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  constructor(far: number) {
    this.far = far;
    this.mesh.frustumCulled = false;
    // Over the bodies and paths, under the markers.
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  /** Call every frame, seconds long, with the source's position relative to the ship, or null when there is no signal. */
  update(source: THREE.Vector3 | null, radius: number, seconds: number): void {
    this.mesh.visible = source !== null;
    if (!source) return;
    const { direction, across, up, phase } = this;
    const d = source.length();
    const t = THREE.MathUtils.clamp(Math.log(d / DETECTOR_NEAR) / Math.log(this.far / DETECTOR_NEAR), 0, 1);
    // Close by, the circle still goes round the whole source.
    const angle = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(CIRCLE_DEGREES[0], CIRCLE_DEGREES[1], t))
      + Math.asin(Math.min(0.9, radius / d));
    this.mesh.material.uniforms.opacity.value = THREE.MathUtils.lerp(CIRCLE_OPACITY[0], CIRCLE_OPACITY[1], t);
    phase[0] += DRIFT[0] * seconds;
    phase[1] += DRIFT[1] * seconds;
    direction.copy(source).divideScalar(d);
    across.set(0, 1, 0);
    if (Math.abs(direction.y) > 0.9) across.set(1, 0, 0);
    across.cross(direction).normalize();
    up.crossVectors(direction, across);
    const error = (CIRCLE_ERROR * Math.tan(angle)) / Math.SQRT2;
    direction.addScaledVector(across, error * Math.sin(phase[0])).addScaledVector(up, error * Math.sin(phase[1])).normalize();
    // Any distance does, as it is drawn on top. It faces the ship, so every view shows the same circle.
    this.mesh.position.copy(direction);
    this.mesh.scale.setScalar(Math.tan(angle));
    this.mesh.quaternion.setFromUnitVectors(up.set(0, 0, 1), direction.negate());
  }
}

/** A round glow for a sprite. */
function glowTexture(stops: [number, string][]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The glare where the lasers burn into the base. */
export function impactSprite(): THREE.Sprite {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture([[0, 'rgba(255,255,255,1)'], [0.15, 'rgba(255,225,170,0.9)'], [0.4, 'rgba(255,110,40,0.35)'], [1, 'rgba(255,40,10,0)']]),
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sprite.visible = false;
  return sprite;
}

const EXPLOSION_SECONDS = 10;
/** The fireball's final radius, the explosion's unit of length: this fraction of the distance, but at least this many base radii. */
const FIREBALL_DISTANCE_FRACTION = 0.42;
const FIREBALL_BASE_RADII = 1.7;
/** The fireball grows, and cools, with these time constants, seconds. */
const FIREBALL_GROWTH = 0.9;
const FIREBALL_COOLING = 2.4;
/** Speeds of the plasma shell, the ionized front ahead of it and the fastest sparks, fireball radii per second: nothing slows them. */
const SHELL_SPEED = 0.62;
const FRONT_SPEED = 1.3;
const SPARK_SPEED = 1;
const SPARKS = 1500;
/** The light it casts on the planets and moons, next to a star's 3.3. */
const FLASH_LIGHT = 25;

/**
 * How blinding the explosion is, seconds after its start: over 1 all is white. A thermonuclear bomb
 * flashes twice: first the small fission charge, then the fusion it sets off.
 */
function glare(age: number): number {
  const fission = 0.7 * Math.exp(-(((age - 0.04) / 0.04) ** 2));
  const fusion = age < 0.16 ? 0 : Math.min(1, (age - 0.16) / 0.06) * 2.6 * Math.exp(-(age - 0.16) / 0.75);
  return fission + fusion;
}

const PLASMA_VERTEX = `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec3 at;
  varying vec3 n;
  varying vec3 v;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    at = position;
    n = normalMatrix * normal;
    v = -mv.xyz;
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
  }`;
const plasmaFragment = (body: string) => `
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform float age;
  uniform float strength;
  varying vec3 at;
  varying vec3 n;
  varying vec3 v;
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float billows(vec3 p) { return 0.5 * noise(p) + 0.25 * noise(2.1 * p) + 0.15 * noise(4.3 * p) + 0.1 * noise(8.9 * p); }
  void main() {
    #include <logdepthbuf_fragment>
    // 1 where the sphere is seen face on, 0 at its border.
    float facing = abs(dot(normalize(n), normalize(v)));
    ${body}
    #include <colorspace_fragment>
  }`;

/**
 * The energy centre going off like a hydrogen bomb in space. With no air there is no mushroom and no
 * blast wave: a double flash that blinds the pilot and lights up the planets, a perfectly round
 * fireball that cools from white through yellow to a dull red, and thin shells of plasma that fly on
 * at a constant speed, past the ship.
 */
export class Explosion {
  readonly group = new THREE.Group();
  /** Always in the scene, dark, so that the materials need not be rebuilt for one more light. */
  readonly light = new THREE.PointLight(0xfff0dd, 0, 0, 0);
  private readonly uniforms = { age: { value: 0 } };
  private readonly fireball = this.plasma(`
    float t = billows(at * 3.5 + vec3(0.0, 0.0, 0.25 * age)) ;
    float heat = clamp(exp(-age / ${FIREBALL_COOLING.toFixed(2)}) * (0.55 + 0.9 * t) + 0.12 * facing, 0.0, 1.0);
    vec3 color = mix(vec3(0.25, 0.01, 0.03), vec3(1.0, 0.16, 0.02), smoothstep(0.05, 0.35, heat));
    color = mix(color, vec3(1.0, 0.62, 0.18), smoothstep(0.3, 0.6, heat));
    color = mix(color, vec3(1.0, 0.97, 0.9), smoothstep(0.55, 0.9, heat));
    float veins = smoothstep(0.35, 0.75, t);
    gl_FragColor = vec4(color * (0.55 + 0.9 * veins), strength * smoothstep(0.0, 0.55, facing));`);
  private readonly shell = this.plasma(`
    float t = billows(at * 6.0);
    float limb = pow(1.0 - facing, 3.0);
    gl_FragColor = vec4(mix(vec3(1.0, 0.35, 0.12), vec3(1.0, 0.8, 0.55), limb), strength * (0.04 + 1.3 * limb) * (0.4 + 1.2 * t));`);
  private readonly front = this.plasma(`
    float limb = pow(1.0 - facing, 5.0);
    gl_FragColor = vec4(mix(vec3(0.45, 0.2, 1.0), vec3(0.45, 0.8, 1.0), limb), strength * (0.03 + limb));`);
  private readonly blinding: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly sparks: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private age = Infinity;
  private unit = 0;

  constructor() {
    const direction = new THREE.Vector3();
    this.sparks = new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(
        Array.from({ length: SPARKS }, () => direction.randomDirection().multiplyScalar(0.15 + 0.85 * Math.random() ** 1.5).clone()),
      ),
      new THREE.PointsMaterial({
        color: 0xffc890, size: 2, sizeAttenuation: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }),
    );
    this.sparks.frustumCulled = false;
    // White over the whole view, whichever way it looks: nothing escapes that light.
    this.blinding = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { brightness: { value: 0 } },
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform float brightness; void main() { gl_FragColor = vec4(vec3(1.0, 0.96, 0.88) * brightness, 1.0); }',
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.blinding.frustumCulled = false;
    this.blinding.renderOrder = 999;
    this.group.add(this.sparks, this.blinding);
    this.group.visible = false;
  }

  /** Whether it has burnt out. */
  get over(): boolean {
    return this.age >= EXPLOSION_SECONDS;
  }

  /** Sets it off, distance away from the ship, in a base of the given radius. */
  start(distance: number, radius: number): void {
    this.age = 0;
    this.unit = Math.max(FIREBALL_DISTANCE_FRACTION * distance, FIREBALL_BASE_RADII * radius);
  }

  /** Call every frame, seconds long, with where the base would be relative to the ship. */
  update(at: THREE.Vector3, seconds: number): void {
    this.group.visible = this.age < EXPLOSION_SECONDS;
    this.light.intensity = 0;
    if (!this.group.visible) return;
    this.age += seconds;
    const { age } = this, left = Math.max(0, 1 - age / EXPLOSION_SECONDS), flash = glare(age);
    this.uniforms.age.value = age;
    this.group.position.copy(at);
    this.group.scale.setScalar(this.unit);
    this.light.position.copy(at);
    this.light.intensity = FLASH_LIGHT * flash / 2.6 + 3 * left * Math.exp(-age / FIREBALL_COOLING);
    this.blinding.material.uniforms.brightness.value = Math.min(2, flash);
    this.fireball.scale.setScalar(0.05 + 0.95 * (1 - Math.exp(-age / FIREBALL_GROWTH)));
    this.fireball.material.uniforms.strength.value = left ** 1.2;
    this.shell.scale.setScalar(0.05 + SHELL_SPEED * age);
    this.shell.material.uniforms.strength.value = left ** 2;
    this.front.scale.setScalar(0.05 + FRONT_SPEED * age);
    this.front.material.uniforms.strength.value = 0.8 * left ** 3;
    this.sparks.scale.setScalar(0.05 + SPARK_SPEED * age);
    this.sparks.material.opacity = left;
  }

  /** A sphere of glowing gas; the body of its shader sets gl_FragColor. */
  private plasma(body: string): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), new THREE.ShaderMaterial({
      uniforms: { age: this.uniforms.age, strength: { value: 0 } },
      vertexShader: PLASMA_VERTEX,
      fragmentShader: plasmaFragment(body),
      // Both sides, so that a shell is still seen once it has passed the ship.
      side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.group.add(mesh);
    return mesh;
  }
}
