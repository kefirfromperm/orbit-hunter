import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AlienBase } from './baseDamage';

// What an alien base can look like: a torus, broken spheres, a Sierpinski pyramid, an icosahedron or
// a dodecahedron, each built round a glowing energy centre from parts that can be shot off, see
// baseDamage.ts. Every design fits a sphere of radius 1,
// give or take a lamp, with the energy centre at the origin.

type Geo = THREE.BufferGeometry;
type V3 = [number, number, number];
const TAU = 2 * Math.PI, rad = THREE.MathUtils.degToRad;

/** A steady pseudo-random number, 0..1. */
const hash = (n: number) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

function tint(g: Geo, shade: number, color = 0xffffff): Geo {
  const c = new THREE.Color(color).multiplyScalar(shade), n = g.attributes.position.count;
  const a = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], 3 * i);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g.index ? g.toNonIndexed() : g;
}

/** A solid block bent by f, which maps the unit cube, 0..1 each way. */
function bent(nu: number, nv: number, f: (u: number, v: number, w: number) => V3): Geo {
  const g = new THREE.BoxGeometry(1, 1, 1, nu, nv, 1).translate(0.5, 0.5, 0.5);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, ...f(p.getX(i), p.getY(i), p.getZ(i)));
  const at = (u: number, v: number, w: number) => new THREE.Vector3(...f(u, v, w));
  const o = at(0.5, 0.5, 0.5), e = 1e-3;
  const mirrored = at(0.5 + e, 0.5, 0.5).sub(o).cross(at(0.5, 0.5 + e, 0.5).sub(o)).dot(at(0.5, 0.5, 0.5 + e).sub(o)) < 0;
  if (mirrored) { const x = g.index!; for (let i = 0; i < x.count; i += 3) { const t = x.getX(i); x.setX(i, x.getX(i + 1)); x.setX(i + 1, t); } }
  g.computeVertexNormals();
  return g;
}

function rod(a: THREE.Vector3, b: THREE.Vector3, r: number, sides = 8, r2 = r): Geo {
  const d = b.clone().sub(a), g = new THREE.CylinderGeometry(r2, r, d.length(), sides);
  return g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()))
    .translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

/** Hull metal: sunlit as usual, and lit by the energy centre on the sides that face it. */
function hullMaterial(glow: number, strength: number, reach: number, specular = 0x778899): THREE.MeshPhongMaterial {
  const m = new THREE.MeshPhongMaterial({ vertexColors: true, specular, shininess: 45 });
  m.onBeforeCompile = (s) => {
    s.uniforms.coreGlow = { value: new THREE.Color(glow).multiplyScalar(strength) };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying vec3 vN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = transformed; vN = partTurn(normal);');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying vec3 vN; uniform vec3 coreGlow;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float far = length(vAt) / ${reach.toFixed(3)};
        totalEmissiveRadiance += coreGlow * vColor.rgb * max(0.0, dot(normalize(vN), -normalize(vAt))) / (1.0 + far * far);`);
  };
  m.customProgramCacheKey = () => `hull${reach}`;
  return m;
}

/** The energy centre: a white-hot ball in a halo that thins out to nothing. */
function energy(radius: number, halo: number, color: number): THREE.Mesh[] {
  const ball = new THREE.Mesh(new THREE.SphereGeometry(radius, 40, 20),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.75) }));
  const cloud = new THREE.Mesh(new THREE.SphereGeometry(halo, 48, 24), new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) } },
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 n; varying vec3 v;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); n = normalMatrix * normal; v = -mv.xyz;
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 color; varying vec3 n; varying vec3 v;
      void main() {
        #include <logdepthbuf_fragment>
        gl_FragColor = vec4(color, 0.95 * pow(max(0.0, dot(normalize(n), normalize(v))), 3.5));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  return [ball, cloud];
}

/** A ring round the y axis at height y, in separate pieces. */
const hoop = (radius: number, tube: number, y: number, pieces: number): Geo[] => Array.from({ length: pieces }, (_, k) =>
  new THREE.TorusGeometry(radius, tube, 8, Math.ceil(96 / pieces), TAU / pieces).rotateZ(k * TAU / pieces).rotateX(Math.PI / 2).translate(0, y, 0));
const bulb = (x: number, y: number, z: number, r: number) => new THREE.SphereGeometry(r, 8, 6).translate(x, y, z);

/** A plated ring on spokes round a caged energy centre. */
function torusBase(): AlienBase {
  const R = 0.84, r = 0.15, N = 24, M = 8, hull: Geo[] = [], lamps: Geo[] = [];
  const ring = (a: number, t: number, s: number): V3 => [(R + s * Math.cos(t)) * Math.cos(a), s * Math.sin(t), (R + s * Math.cos(t)) * Math.sin(a)];
  for (let i = 0; i < N; i++) hull.push(tint(bent(5, 16, (u, v, w) => ring((i + u) / N * TAU, v * TAU, r * 0.88 * w)), 0.13));
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
    const k = hash(i * M + j), a0 = (i + 0.03) / N * TAU, a1 = (i + 0.97) / N * TAU, t0 = (j + 0.05) / M * TAU, t1 = (j + 0.95) / M * TAU;
    const top = r * (k > 0.8 ? 1.06 : 0.99);
    hull.push(tint(bent(5, 4, (u, v, w) => ring(a0 + (a1 - a0) * u, t0 + (t1 - t0) * v, r * 0.8 + (top - r * 0.8) * w)), 0.42 + 0.3 * k, 0xc9d3e0));
  }
  for (let i = 0; i < 6; i++) {
    const a = (i + 0.5) / 6 * TAU, d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const inner = d.clone().multiplyScalar(0.3), outer = d.clone().multiplyScalar(R - r * 0.9);
    hull.push(tint(rod(inner, outer, 0.022, 10, 0.04), 0.5, 0xc9d3e0));
    for (const s of [-1, 1]) hull.push(tint(rod(new THREE.Vector3(0, s * 0.36, 0), outer, 0.008, 6), 0.4, 0xc9d3e0));
    // A thick collar where the spoke meets the ring.
    hull.push(tint(bent(6, 24, (u, v, w) => ring(a + (u - 0.5) * 0.13, v * TAU, r * (0.9 + 0.27 * w))), 0.34, 0xc9d3e0));
  }
  for (const y of [-0.2, 0, 0.2]) {
    const s = Math.sqrt(0.3 ** 2 - y * y);
    hull.push(...hoop(s, y ? 0.012 : 0.026, y, 6).map((g) => tint(g, 0.5, 0xc9d3e0)));
  }
  for (const s of [-1, 1]) hull.push(tint(rod(new THREE.Vector3(0, s * 0.24, 0), new THREE.Vector3(0, s * 0.5, 0), 0.085, 16, 0.015), 0.5, 0xc9d3e0));
  for (let i = 0; i < 72; i++) if (hash(i + 900) > 0.25) for (const t of [rad(22), rad(-22)]) lamps.push(bulb(...ring((i + 0.5) / 72 * TAU, t, r * 0.99), 0.0085));
  return new AlienBase(hull, hullMaterial(0x35c8ff, 2.2, 0.6), lamps, 0xffc27a, energy(0.13, 0.34, 0x35c8ff), 0.13);
}

/** Pieces of two broken spheres, one inside the other, round an energy centre. */
function shellBase(): AlienBase {
  const hull: Geo[] = [], lamps: Geo[] = [];
  const on = (lon: number, lat: number, s: number) => new THREE.Vector3(s * Math.cos(lat) * Math.cos(lon), s * Math.sin(lat), s * Math.cos(lat) * Math.sin(lon));
  const shell = (radius: number, thick: number, pieces: number, share: number, cols: number, rows: number, latMax: number, tilt: THREE.Euler, seed: number, missing: number) => {
    for (let p = 0; p < pieces; p++) for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const k = hash(seed + p * 100 + i * 10 + j), edge = i === 0 || i === cols - 1 || j === 0 || j === rows - 1;
      if (edge && k < missing) continue;
      const w0 = share * TAU / pieces, lon = p * TAU / pieces + w0 * (i + 0.02) / cols, dLon = w0 * 0.96 / cols;
      const lat = rad(latMax) * (2 * (j + 0.02) / rows - 1), dLat = rad(latMax) * 2 * 0.96 / rows, top = radius - (k > 0.75 ? 0 : thick * 0.2);
      hull.push(tint(bent(6, 6, (u, v, w) => on(lon + dLon * u, lat + dLat * v, top - thick * (1 - w)).toArray() as V3).applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(tilt)), 0.4 + 0.32 * hash(k * 91), 0xd8cfc4));
      if (radius > 0.9 && hash(k * 37) > 0.35) for (let q = 1; q < 5; q++) lamps.push(bulb(...on(lon + dLon * q / 5, lat + dLat * 0.12, top).toArray() as V3, 0.008));
    }
  };
  shell(1, 0.06, 4, 0.68, 4, 7, 72, new THREE.Euler(), 3, 0.3);
  shell(0.58, 0.04, 3, 0.6, 3, 5, 62, new THREE.Euler(rad(62), 0, rad(24)), 700, 0.25);
  // The girders that hold the pieces together.
  hull.push(...hoop(0.915, 0.017, 0, 12).map((g) => tint(g, 0.4, 0xd8cfc4)));
  for (const s of [-1, 1]) {
    hull.push(...hoop(0.915 * Math.cos(rad(62)), 0.014, s * 0.915 * Math.sin(rad(62)), 8).map((g) => tint(g, 0.4, 0xd8cfc4)));
    hull.push(tint(rod(new THREE.Vector3(0, s * 0.26, 0), new THREE.Vector3(0, s * 0.98, 0), 0.05, 12, 0.012), 0.5, 0xd8cfc4));
    for (let i = 0; i < 4; i++) hull.push(tint(rod(new THREE.Vector3(0, s * 0.8, 0), on((i + 0.34) * TAU / 4, s * rad(62), 0.93), 0.01, 6), 0.45, 0xd8cfc4));
  }
  return new AlienBase(hull, hullMaterial(0xff7a22, 3, 0.8), lamps, 0x9fe8ff, energy(0.2, 0.5, 0xff7a22), 0.2);
}

/** A Sierpinski pyramid: tetrahedra of tetrahedra, with the energy centre in the hollow of the largest. */
function sierpinskiBase(depth = 4): AlienBase {
  const hull: Geo[] = [], lamps: Geo[] = [];
  const y = -1 / 3, q = Math.sqrt(8) / 3;
  const corners = [new THREE.Vector3(0, 1, 0), ...[0, 1, 2].map((k) => new THREE.Vector3(q * Math.cos(k * TAU / 3), y, q * Math.sin(k * TAU / 3)))];
  let count = 0;
  const grow = (c: THREE.Vector3[], level: number, into: Geo[]) => {
    if (level === 0) {
      const mid = c.reduce((s, v) => s.add(v), new THREE.Vector3()).divideScalar(4), points: THREE.Vector3[] = [];
      for (const [a, b, d] of [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]]) {
        const out = c[b].clone().sub(c[a]).cross(c[d].clone().sub(c[a])).dot(c[a].clone().sub(mid)) > 0;
        points.push(c[a], ...(out ? [c[b], c[d]] : [c[d], c[b]]));
      }
      const g = new THREE.BufferGeometry().setFromPoints(points);
      g.computeVertexNormals();
      into.push(tint(g, 0.42 + 0.3 * hash(count++), 0xc4c8dc));
      return;
    }
    if (level === depth - 2) for (const v of c) lamps.push(bulb(v.x, v.y, v.z, 0.014));
    // The four smallest pyramids of a group make one part.
    const group: Geo[] = level === 1 ? [] : into;
    for (const v of c) grow(c.map((o) => o.clone().add(v).multiplyScalar(0.5)), level - 1, group);
    if (level === 1) into.push(mergeGeometries(group)!);
  };
  grow(corners, depth, hull);
  // Conduits from the centre to the six points where the four quarters meet.
  for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
    const m = corners[a].clone().add(corners[b]).multiplyScalar(0.5);
    hull.push(tint(rod(m.clone().multiplyScalar(0.24), m, 0.014, 8, 0.008), 0.6, 0xc4c8dc));
  }
  return new AlienBase(hull, hullMaterial(0x9a4dff, 4, 0.7), lamps, 0xd9a8ff, energy(0.13, 0.36, 0x9a4dff), 0.13);
}

const PHI = (1 + Math.sqrt(5)) / 2;
const cyclic = (a: number, b: number) => [-1, 1].flatMap((s) => [-1, 1].flatMap((t) =>
  [[0, s * a, t * b], [s * a, t * b, 0], [t * b, 0, s * a]])).map((p) => new THREE.Vector3(...(p as V3)).normalize());
const ICOSA = cyclic(1, PHI);
const DODECA = [...cyclic(PHI, 1 / PHI), ...[-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new THREE.Vector3(x, y, z).normalize())))];

/** The faces of a regular solid, corners in order round each; its dual's corners are the faces' directions. */
function solidFaces(corners: THREE.Vector3[], dual: THREE.Vector3[]): { centre: THREE.Vector3; ring: THREE.Vector3[] }[] {
  return dual.map((n) => {
    const most = Math.max(...corners.map((c) => c.dot(n))), ring = corners.filter((c) => c.dot(n) > most - 1e-6);
    const centre = n.clone().multiplyScalar(most), x = ring[0].clone().sub(centre), y = n.clone().cross(x);
    const angle = (c: THREE.Vector3) => Math.atan2(c.clone().sub(centre).dot(y), c.clone().sub(centre).dot(x));
    return { centre, ring: ring.sort((a, b) => angle(a) - angle(b)) };
  });
}

/** One side of a face as a plate: from fraction outer to fraction inner of the way out from its centre, between radial scales low and high. */
function sidePlate(centre: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, outer: number, inner: number, low: number, high: number): Geo {
  return bent(1, 1, (u, v, w) => a.clone().lerp(b, 0.012 + 0.976 * u).sub(centre).multiplyScalar(outer + (inner - outer) * v)
    .add(centre).multiplyScalar(low + (high - low) * w).toArray() as V3);
}

/** The edges of a solid: pairs of corners at the least distance. */
function edges(corners: THREE.Vector3[]): [THREE.Vector3, THREE.Vector3][] {
  const least = Math.min(...corners.slice(1).map((c) => c.distanceTo(corners[0])));
  return corners.flatMap((a, i) => corners.slice(i + 1).filter((b) => a.distanceTo(b) < least + 1e-6).map((b): [THREE.Vector3, THREE.Vector3] => [a, b]));
}

/** An icosahedral lattice: girders between twelve nodes, some faces armoured, and a smaller one inside. */
function icosahedronBase(): AlienBase {
  const hull: Geo[] = [], lamps: Geo[] = [], color = 0xc4d6cc;
  for (const [a, b] of edges(ICOSA)) {
    hull.push(tint(rod(a.clone().multiplyScalar(0.95), b.clone().multiplyScalar(0.95), 0.026, 8), 0.5, color));
    hull.push(tint(rod(a.clone().multiplyScalar(0.42), b.clone().multiplyScalar(0.42), 0.012, 6), 0.6, color));
    for (const t of [0.3, 0.5, 0.7]) { const p = a.clone().lerp(b, t).multiplyScalar(0.95); p.setLength(p.length() + 0.027); lamps.push(bulb(p.x, p.y, p.z, 0.009)); }
  }
  for (const c of ICOSA) {
    hull.push(tint(new THREE.IcosahedronGeometry(0.075, 0).translate(c.x * 0.93, c.y * 0.93, c.z * 0.93), 0.45, color));
    hull.push(tint(rod(c.clone().multiplyScalar(0.18), c.clone().multiplyScalar(0.9), 0.009, 6, 0.014), 0.5, color));
  }
  solidFaces(ICOSA, DODECA).forEach(({ centre, ring }, i) => ring.forEach((a, j) => {
    const b = ring[(j + 1) % 3], shade = 0.4 + 0.3 * hash(i * 3 + j);
    hull.push(tint(sidePlate(centre, a, b, 0.86, 0.7, 0.9, 0.94), shade, color));
    if (hash(i + 40) > 0.8) hull.push(tint(sidePlate(centre, a, b, 0.66, 0.02, 0.9, 0.93), shade * 0.85, color));
  }));
  return new AlienBase(hull, hullMaterial(0x2dff8a, 2.2, 0.7, 0x2a3036), lamps, 0xd6ffe0, energy(0.15, 0.4, 0x2dff8a), 0.15);
}

/** An armoured dodecahedron: twelve stepped pentagonal gates, open onto the energy centre. */
function dodecahedronBase(): AlienBase {
  const hull: Geo[] = [], lamps: Geo[] = [], color = 0xd6c8cc;
  solidFaces(DODECA, ICOSA).forEach(({ centre, ring }, i) => ring.forEach((a, j) => {
    const b = ring[(j + 1) % 5], shade = (k: number) => 0.38 + 0.3 * hash(i * 5 + j + k);
    hull.push(tint(sidePlate(centre, a, b, 0.97, 0.78, 0.88, 0.98), shade(0), color));
    hull.push(tint(sidePlate(centre, a, b, 0.8, 0.65, 0.85, 0.93), shade(100), color));
    hull.push(tint(sidePlate(centre, a, b, 0.67, 0.54, 0.8, 0.88), shade(200), color));
    for (const t of [0.35, 0.5, 0.65]) { const p = a.clone().lerp(b, t).sub(centre).multiplyScalar(0.88).add(centre).multiplyScalar(0.982); lamps.push(bulb(p.x, p.y, p.z, 0.009)); }
  }));
  for (const c of DODECA) hull.push(tint(rod(c.clone().multiplyScalar(0.2), c.clone().multiplyScalar(0.98), 0.012, 6, 0.024), 0.5, color));
  return new AlienBase(hull, hullMaterial(0xff2848, 3, 0.8, 0x1c2026), lamps, 0xffd0b0, energy(0.22, 0.55, 0xff2848), 0.22);
}

/** The designs, and what a base of each is called. */
const DESIGNS: [string, () => AlienBase][] = [
  ['Torus', torusBase],
  ['Sphere', shellBase],
  ['Sierpinski', sierpinskiBase],
  ['Icosahedron', icosahedronBase],
  ['Dodecahedron', dodecahedronBase],
];
const METALS = [
  'Titanium', 'Tungsten', 'Iridium', 'Osmium', 'Platinum', 'Palladium', 'Rhodium', 'Cobalt', 'Nickel', 'Chromium',
  'Vanadium', 'Niobium', 'Tantalum', 'Molybdenum', 'Zirconium', 'Hafnium', 'Rhenium', 'Ruthenium', 'Beryllium',
  'Copper', 'Silver', 'Gold', 'Iron', 'Zinc', 'Bismuth', 'Uranium', 'Thorium',
];
const shuffled = <T>(items: T[], rng: () => number): T[] =>
  items.map((item) => ({ item, rank: rng() })).sort((a, b) => a.rank - b.rank).map(({ item }) => item);

/**
 * Some alien bases, of different designs as long as there are enough of them, each named after its
 * design and a metal of its own: "Torus Titanium". rng gives the random numbers they are picked by.
 */
export function createBases(count: number, rng: () => number = Math.random): { name: string; alien: AlienBase }[] {
  const order = shuffled(DESIGNS, rng), metals = shuffled(METALS, rng);
  return Array.from({ length: count }, (_, k) => {
    const [type, design] = order[k % order.length];
    return { name: `${type} ${metals[k % metals.length]}`, alien: design() };
  });
}
