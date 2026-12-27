import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// How the alien base comes apart. It is made of parts, each a solid of its own, in an outer and a middle
// layer round the energy centre. Every layer takes two direct hits of the lasers: the first
// cracks what it strikes first, which glows, and the second, if at the same spot, breaks it out, and the pieces drift
// away, tumbling and cooling. So two hits open the outer layer, two more the middle one, and two on the energy
// centre set it off. Where the base is open to begin with, two hits through the window do it.
//
// The parts share one geometry. Every vertex knows its part's centre and state, and the shaders move
// it, so the portrait of the base, which shares geometry and materials, shows the damage too.

/** What is hit farther than this from the centre, in base radii, is the outer layer, the rest is the middle one. */
const OUTER_LAYER = 0.65;
/** Hits it takes to set off the energy centre; a layer is cracked by the first hit and broken by the second. */
const CORE_HITS = 2;
/** How brightly cracked parts glow, 0..1. */
const CRACK_HEAT = 0.9;
/** And those only scorched. */
const SCORCH_HEAT = 0.75;
/** Two hits break the parts of their layer along the beam, and those with their centres this near, in base radii; others up to the second are left glowing. */
const BLAST_RADIUS = 0.36;
const SCORCH_RADIUS = 0.55;
/** Through a hole shot into the base, the beam passing this near the energy centre, in base radii, still sets it off; through a window it has to hit. */
const CORE_MARGIN = 0.08;
/** Lasers on a base, spread over its outer layer, their size in base radii, and their colour. */
const GUNS = 12;
const GUN_SIZE = 0.035;
const GUN_COLOR = 0xb45cff;
/** How fast parts drift off, base radii per second: broken off by the lasers, and blown off in the explosion. */
const DRIFT_SPEED = 0.25;
const BLAST_SPEED = 1.6;
/** Seconds after which a part broken off is gone, shrunk to nothing. */
const PART_SECONDS = 9;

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
    return partCentre + away * age * partSpeed + partTurn(v - partCentre) * (1.0 - smoothstep(5.0, ${PART_SECONDS.toFixed(1)}, age));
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
  guns: [number, number][];
  centre: THREE.Vector3;
  radius: number;
  heat: number;
  /** Hit once: the next hit breaks it off. */
  cracked: boolean;
  broken: boolean;
}

/** What a laser beam hits: how far along it, in base radii, whether parts came off, and whether the energy centre goes off. */
export interface Hit {
  distance: number;
  broke: boolean;
  destroyed: boolean;
}

/** What has been done to a base, to be saved. */
export interface BaseDamage {
  destroyed: boolean;
  coreHits: number;
  /** A digit per part: 0 whole, 1 scorched, 2 cracked, 3 broken off. */
  parts: string;
}

/** A laser of the base: its muzzle, in the base's frame, in base radii, and whether the part it is mounted on is still there. */
export interface Gun {
  at: THREE.Vector3;
  works: () => boolean;
}

const layerAt = (point: THREE.Vector3) => (point.length() > OUTER_LAYER ? 'outer' : 'middle');

export class AlienBase {
  /** The hull, of radius 1; the lamps and the energy centre are its children. */
  readonly mesh: THREE.Mesh;
  private readonly parts: Part[] = [];
  private readonly lamps: THREE.Mesh | null = null;
  private readonly gunMesh: THREE.Mesh;
  readonly guns: Gun[] = [];
  private readonly core: THREE.Mesh[];
  private readonly coreSphere: THREE.Sphere;
  private readonly time = { value: 0 };
  private readonly speed = { value: DRIFT_SPEED };
  /** Parts not broken off yet. */
  intact: number;
  private coreHits = 0;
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
      this.parts.push({ hull: [start, count], lamps: [], guns: [], centre, radius, heat: 0, cracked: false, broken: false });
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
    this.gunMesh = new THREE.Mesh(this.mountGuns(),
      forParts(new THREE.MeshPhongMaterial({ color: GUN_COLOR, emissive: GUN_COLOR, emissiveIntensity: 0.5 }), uniforms));
    this.addState(this.gunMesh.geometry, (part) => part.guns);
    this.mesh.add(this.gunMesh);
    // Parts drift out of the geometries' bounds.
    for (const mesh of [this.mesh, this.lamps, this.gunMesh]) if (mesh) mesh.frustumCulled = false;
    this.core = core;
    this.coreSphere = new THREE.Sphere(new THREE.Vector3(), coreRadius);
    this.mesh.add(...core);
  }

  get total(): number {
    return this.parts.length;
  }

  /** Call every frame, seconds long. */
  update(seconds: number): void {
    this.time.value += seconds;
    this.throb += 3 * seconds;
    for (const mesh of this.core) mesh.scale.setScalar(1 + 0.05 * Math.sin(this.throb));
  }

  /**
   * One hit of the lasers along a ray in the base's frame, in base radii. It cracks the layer it strikes
   * first, or breaks it out if it is cracked there already; with nothing in the way it hits the energy centre,
   * unless that is spared. Returns null for a miss.
   */
  shoot(ray: THREE.Ray, spareCore: boolean): Hit | null {
    const point = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const positions = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const sphere = new THREE.Sphere();
    sphere.copy(this.coreSphere);
    if (this.intact < this.total) sphere.radius += CORE_MARGIN;
    const inside = ray.intersectSphere(sphere, point);
    const core = inside ? inside.distanceTo(ray.origin) : Infinity;
    // Every part along the beam in front of the energy centre, and where it is struck.
    const struck: { part: Part; distance: number; layer: 'outer' | 'middle' }[] = [];
    for (const part of this.parts) {
      if (part.broken || !ray.intersectsSphere(sphere.set(part.centre, part.radius))) continue;
      const [start, count] = part.hull;
      let distance = core;
      for (let i = start; i < start + count; i += 3) {
        a.fromBufferAttribute(positions, i);
        b.fromBufferAttribute(positions, i + 1);
        c.fromBufferAttribute(positions, i + 2);
        if (ray.intersectTriangle(a, b, c, false, point)) distance = Math.min(distance, point.distanceTo(ray.origin));
      }
      if (distance < core) struck.push({ part, distance, layer: layerAt(ray.at(distance, point)) });
    }
    if (struck.length === 0) {
      if (core === Infinity) return null;
      return { distance: core, broke: false, destroyed: !spareCore && ++this.coreHits >= CORE_HITS };
    }
    const first = struck.reduce((x, y) => (y.distance < x.distance ? y : x));
    const spot = ray.at(first.distance, new THREE.Vector3());
    const middle = -ray.origin.dot(ray.direction);
    const broke = first.part.cracked;
    const damage = (part: Part) => (broke ? this.breakOff(part) : this.crack(part));
    for (const { part, distance, layer } of struck) {
      // Not those on the far side, unless the beam gets there first.
      if (part === first.part || (layer === first.layer && (distance < middle || first.distance >= middle))) damage(part);
    }
    for (const part of this.parts) {
      if (part.broken || layerAt(part.centre) !== first.layer) continue;
      const d = part.centre.distanceTo(spot);
      if (d < BLAST_RADIUS) damage(part);
      else if (d < SCORCH_RADIUS) this.scorch(part);
    }
    return { distance: first.distance, broke, destroyed: false };
  }

  private scorch(part: Part): void {
    part.heat = Math.max(part.heat, SCORCH_HEAT);
    this.writeState(part);
  }

  private crack(part: Part): void {
    part.cracked = true;
    part.heat = Math.max(part.heat, CRACK_HEAT);
    this.writeState(part);
  }

  private breakOff(part: Part): void {
    part.broken = true;
    this.intact--;
    this.writeState(part);
  }

  get damage(): BaseDamage {
    const parts = this.parts.map(({ heat, cracked, broken }) => (broken ? 3 : cracked ? 2 : heat > 0 ? 1 : 0)).join('');
    return { destroyed: !this.core[0].visible, coreHits: this.coreHits, parts };
  }

  /** Does saved damage to a base still whole. What was broken off is long gone. */
  restore({ destroyed, coreHits, parts }: BaseDamage): void {
    if (parts.length !== this.total) throw new Error(`The saved base has ${parts.length} parts, not ${this.total}`);
    this.coreHits = coreHits;
    this.parts.forEach((part, i) => {
      if (parts[i] === '3') this.breakOff(part);
      else if (parts[i] === '2') this.crack(part);
      else if (parts[i] === '1') this.scorch(part);
    });
    if (destroyed) this.blowUp();
    this.time.value += PART_SECONDS;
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

  /** Puts the lasers on parts of the outer layer, as far from each other as can be; returns their geometry. */
  private mountGuns(): THREE.BufferGeometry {
    const positions = this.mesh.geometry.attributes.position as THREE.BufferAttribute, v = new THREE.Vector3();
    // Each part could carry one where it reaches farthest out.
    const places = this.parts.filter((part) => layerAt(part.centre) === 'outer').map((part) => {
      const foot = new THREE.Vector3(), [start, count] = part.hull;
      for (let i = start; i < start + count; i++) {
        if (v.fromBufferAttribute(positions, i).lengthSq() > foot.lengthSq()) foot.copy(v);
      }
      return { part, foot, gap: Infinity };
    });
    const geometries: THREE.BufferGeometry[] = [];
    let start = 0;
    for (let n = 0; n < GUNS && places.length > 0; n++) {
      const place = places.reduce((a, b) => (b.gap > a.gap ? b : a));
      places.splice(places.indexOf(place), 1);
      const { part, foot } = place;
      for (const other of places) other.gap = Math.min(other.gap, other.foot.distanceTo(foot));
      // A ball with a barrel that points straight out.
      const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), foot.clone().normalize());
      const ball = new THREE.SphereGeometry(GUN_SIZE, 10, 8);
      const barrel = new THREE.CylinderGeometry(0.35 * GUN_SIZE, 0.5 * GUN_SIZE, 2 * GUN_SIZE, 8).translate(0, 1.5 * GUN_SIZE, 0);
      const gun = mergeGeometries([ball.toNonIndexed(), barrel.toNonIndexed()])!.applyQuaternion(turn).translate(foot.x, foot.y, foot.z);
      const count = gun.attributes.position.count;
      part.guns.push([start, count]);
      start += count;
      geometries.push(gun);
      this.guns.push({ at: foot.clone().setLength(foot.length() + 2.5 * GUN_SIZE), works: () => !part.broken });
    }
    return mergeGeometries(geometries)!;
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
    write(this.gunMesh, part.guns);
  }
}
