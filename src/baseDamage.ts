import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// How the alien base comes apart. It is made of parts, each a solid of its own. The lasers heat the
// part they hit first; held on it long enough they break it off, and it drifts away, tumbling and
// cooling, and leaves a hole to shoot through. Only fire on the energy centre blows the base up: it
// overloads, shaking off more parts one by one, until it goes off. All in all a base withstands
// about DESTROY_SECONDS of hits, wherever the first of them land.
//
// The parts share one geometry. Every vertex knows its part's centre and state, and the shaders move
// it, so the portrait of the base, which shares geometry and materials, shows the damage too.

/** Seconds of laser fire that break a part off: the first, plus the second times the part's radius. */
const BREAK_SECONDS = 1;
const BREAK_SECONDS_PER_RADIUS = 3;
const MAX_BREAK_SECONDS = 3;
/** Seconds of hits it takes to destroy a base; of those, at least the second on the energy centre. */
const DESTROY_SECONDS = 30;
const MIN_CORE_SECONDS = 5;
/** While the energy centre is under fire, a part comes off this often, seconds. */
const SHED_SECONDS = 0.7;
/** How fast parts drift off, base radii per second: broken off by the lasers, and blown off in the explosion. */
const DRIFT_SPEED = 0.1;
const BLAST_SPEED = 1.6;

/** Shader code that takes a point or a normal of a part to where the part is now. */
const PART_SHADER = `
  attribute vec3 partCentre;
  attribute vec2 partState; // heat, 0..1, and when it broke off, or -1
  uniform float partTime;
  uniform float partSpeed;
  varying float vHeat;
  varying float vBroken;
  float partAge() { return partState.y < 0.0 ? 0.0 : max(0.0, partTime - partState.y); }
  vec3 partTurn(vec3 v) {
    float angle = partAge() * (0.5 + 0.7 * fract(dot(partCentre, vec3(17.3, 31.7, 23.1))));
    vec3 axis = normalize(sin(partCentre * vec3(37.0, 51.0, 29.0)) + 0.01);
    return v * cos(angle) + cross(axis, v) * sin(angle) + axis * dot(axis, v) * (1.0 - cos(angle));
  }
  vec3 partAt(vec3 v) {
    float age = partAge();
    vec3 away = normalize(partCentre + 0.25 * sin(partCentre.zxy * 43.0) + 0.001);
    return partCentre + away * age * partSpeed + partTurn(v - partCentre) * (1.0 - smoothstep(5.0, 9.0, age));
  }
  void setPart() {
    vBroken = partState.y < 0.0 ? 0.0 : 1.0;
    vHeat = partState.y < 0.0 ? partState.x : exp(-0.5 * partAge());
  }`;

/** Lets a material's shaders move and heat the parts. */
function forParts<M extends THREE.Material>(material: M, uniforms: Record<string, THREE.IUniform>): M {
  const before = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PART_SHADER}`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = partTurn(objectNormal);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = partAt(transformed);\nsetPart();');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHeat;\nvarying float vBroken;')
      // The lamps of a part go out with it.
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vBroken > 0.5) diffuseColor.rgb *= 0.5;')
      .replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vHeat * vHeat * mix(vec3(1.0, 0.12, 0.02), vec3(1.0, 0.75, 0.4), vHeat) * 1.6;');
    before.call(material, shader, renderer);
  };
  material.customProgramCacheKey = () => `parts ${key}`;
  return material;
}

interface Part {
  /** Its vertices in the hull, three per triangle, and in the lamps' geometry, as [start, count]. */
  hull: [number, number];
  lamps: [number, number][];
  centre: THREE.Vector3;
  radius: number;
  heat: number;
  broken: boolean;
}

/** What a laser beam hits: how far along it, in base radii, whether a part came off, and whether the energy centre goes off. */
export interface Hit {
  distance: number;
  broke: boolean;
  destroyed: boolean;
}

export class AlienBase {
  /** The hull, of radius 1; the lamps and the energy centre are its children. */
  readonly mesh: THREE.Mesh;
  private readonly parts: Part[] = [];
  private readonly lamps: THREE.Mesh | null = null;
  private readonly core: THREE.Mesh[];
  private readonly coreSphere: THREE.Sphere;
  private readonly time = { value: 0 };
  private readonly speed = { value: DRIFT_SPEED };
  /** Parts not broken off yet. */
  intact: number;
  /** Seconds of hits on the parts and on the energy centre, and on the latter since it last shook a part off. */
  private partSeconds = 0;
  private coreSeconds = 0;
  private shedding = 0;
  private throb = 0;

  /** Every geometry in hull, none of them indexed, is a part; a lamp belongs to the part nearest to it. */
  constructor(
    hull: THREE.BufferGeometry[], hullMaterial: THREE.Material,
    lamps: THREE.BufferGeometry[], lampColor: number,
    core: THREE.Mesh[], coreRadius: number,
  ) {
    const uniforms = { partTime: this.time, partSpeed: this.speed };
    let start = 0;
    for (const g of hull) {
      g.computeBoundingSphere();
      const { center: centre, radius } = g.boundingSphere!;
      const count = g.attributes.position.count;
      this.parts.push({ hull: [start, count], lamps: [], centre, radius, heat: 0, broken: false });
      start += count;
    }
    this.intact = this.parts.length;
    this.mesh = new THREE.Mesh(mergeGeometries(hull)!, forParts(hullMaterial, uniforms));
    this.addState(this.mesh.geometry, (part) => [part.hull]);
    if (lamps.length > 0) {
      start = 0;
      for (const g of lamps) {
        g.computeBoundingSphere();
        const count = g.attributes.position.count;
        this.nearestPart(g.boundingSphere!.center).lamps.push([start, count]);
        start += count;
      }
      this.lamps = new THREE.Mesh(mergeGeometries(lamps)!, forParts(new THREE.MeshBasicMaterial({ color: lampColor }), uniforms));
      this.addState(this.lamps.geometry, (part) => part.lamps);
      this.mesh.add(this.lamps);
    }
    // Parts drift out of the geometries' bounds.
    for (const mesh of [this.mesh, this.lamps]) if (mesh) mesh.frustumCulled = false;
    this.core = core;
    this.coreSphere = new THREE.Sphere(new THREE.Vector3(), coreRadius);
    this.mesh.add(...core);
  }

  get total(): number {
    return this.parts.length;
  }

  /** How far the energy centre is overloaded, 0..1: at 1 it goes off. */
  get overload(): number {
    return Math.min(1, this.coreSeconds / Math.max(MIN_CORE_SECONDS, DESTROY_SECONDS - this.partSeconds));
  }

  /** Call every frame, seconds long. */
  update(seconds: number): void {
    this.time.value += seconds;
    // The energy centre swells and throbs, ever faster, as it overloads.
    const { overload } = this;
    this.throb += seconds * (3 + 22 * overload);
    for (const mesh of this.core) mesh.scale.setScalar(1 + overload * (0.35 + 0.15 * Math.sin(this.throb)));
  }

  /**
   * The lasers fire for some seconds along a ray in the base's frame, in base radii. The first part in
   * the way heats up and in the end breaks off; with none in the way the energy centre overloads, unless
   * it is spared. Returns null for a miss.
   */
  shoot(ray: THREE.Ray, seconds: number, spareCore: boolean): Hit | null {
    const point = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const positions = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const sphere = new THREE.Sphere();
    const inside = ray.intersectSphere(this.coreSphere, point);
    let distance = inside ? inside.distanceTo(ray.origin) : Infinity;
    let hit: Part | null = null;
    for (const part of this.parts) {
      if (part.broken || !ray.intersectsSphere(sphere.set(part.centre, part.radius))) continue;
      const [start, count] = part.hull;
      for (let i = start; i < start + count; i += 3) {
        a.fromBufferAttribute(positions, i);
        b.fromBufferAttribute(positions, i + 1);
        c.fromBufferAttribute(positions, i + 2);
        if (!ray.intersectTriangle(a, b, c, false, point)) continue;
        const d = point.distanceTo(ray.origin);
        if (d < distance) {
          distance = d;
          hit = part;
        }
      }
    }
    if (distance === Infinity) return null;
    if (!hit) {
      if (spareCore) return { distance, broke: false, destroyed: false };
      this.coreSeconds += seconds;
      this.shedding += seconds;
      const broke = this.shedding >= SHED_SECONDS && this.intact > 0;
      if (broke) {
        this.shedding = 0;
        const left = this.parts.filter((part) => !part.broken);
        this.breakOff(left[Math.floor(Math.random() * left.length)]);
      }
      return { distance, broke, destroyed: this.overload >= 1 };
    }
    this.partSeconds += seconds;
    hit.heat += seconds / Math.min(MAX_BREAK_SECONDS, BREAK_SECONDS + BREAK_SECONDS_PER_RADIUS * hit.radius);
    if (hit.heat >= 1) this.breakOff(hit);
    else this.writeState(hit);
    return { distance, broke: hit.broken, destroyed: false };
  }

  private breakOff(part: Part): void {
    part.broken = true;
    this.intact--;
    this.writeState(part);
  }

  /** The energy centre goes off: it is gone, and every part left flies off. */
  blowUp(): void {
    // Those broken off before jump ahead at the new speed, but the flash hides that.
    this.speed.value = BLAST_SPEED;
    for (const mesh of this.core) mesh.visible = false;
    for (const part of this.parts) {
      if (part.broken) continue;
      part.broken = true;
      this.writeState(part);
    }
    this.intact = 0;
  }

  private nearestPart(point: THREE.Vector3): Part {
    const positions = this.mesh.geometry.attributes.position as THREE.BufferAttribute, v = new THREE.Vector3();
    let nearest = this.parts[0], least = Infinity;
    for (const part of this.parts) {
      if (part.centre.distanceTo(point) - part.radius > least) continue;
      const [start, count] = part.hull;
      for (let i = start; i < start + count; i++) {
        const d = v.fromBufferAttribute(positions, i).distanceTo(point);
        if (d < least) {
          least = d;
          nearest = part;
        }
      }
    }
    return nearest;
  }

  private addState(geometry: THREE.BufferGeometry, ranges: (part: Part) => [number, number][]): void {
    const count = geometry.attributes.position.count;
    const centres = new Float32Array(3 * count), states = new Float32Array(2 * count);
    for (const part of this.parts) {
      for (const [start, size] of ranges(part)) {
        for (let i = start; i < start + size; i++) {
          part.centre.toArray(centres, 3 * i);
          states[2 * i + 1] = -1;
        }
      }
    }
    geometry.setAttribute('partCentre', new THREE.BufferAttribute(centres, 3));
    geometry.setAttribute('partState', new THREE.BufferAttribute(states, 2).setUsage(THREE.DynamicDrawUsage));
  }

  private writeState(part: Part): void {
    const write = (mesh: THREE.Mesh, ranges: [number, number][]) => {
      const state = mesh.geometry.attributes.partState as THREE.BufferAttribute;
      for (const [start, count] of ranges) {
        for (let i = start; i < start + count; i++) state.setXY(i, Math.min(1, part.heat), part.broken ? this.time.value : -1);
        state.addUpdateRange(2 * start, 2 * count);
      }
      if (ranges.length > 0) state.needsUpdate = true;
    };
    write(this.mesh, [part.hull]);
    if (this.lamps) write(this.lamps, part.lamps);
  }
}
