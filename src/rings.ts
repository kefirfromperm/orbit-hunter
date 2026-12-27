import * as THREE from 'three';
import { isGiant, type Body } from './generate';

// Rings around some gas giants: decoration only, with no mass and nothing to crash into.
//
// A ring is drawn as a flat annulus, a child of its planet's mesh, so it moves, turns and scales
// with the planet; its geometry is in the planet's frame, with the planet's radius as the unit.
// Its brightness and opacity vary with the distance from the planet, from a band profile made
// once per ring. Real rings lie in their planet's equator, but these planets are tidally locked,
// with their equator in their orbit and so edge-on to the star(s): the rings are tilted out of it
// so that the starlight falls on them. The planet's shadow, cast away from the star along its -x
// axis, darkens the rings behind it.

/** Share of gas giants that get rings. */
const RING_CHANCE = 0.5;
/** Ranges of the inner and outer edge, in planet radii. */
const INNER_EDGE = [1.2, 1.5];
const OUTER_EDGE = [2.0, 2.7];
/** The rings end at most this fraction of the way to the nearest moon. */
const MOON_CLEARANCE = 0.8;
/** Rings narrower than this, in planet radii, are left out. */
const MIN_WIDTH = 0.3;
/** Range of the tilt out of the equator, degrees. */
const TILT = [15, 35];
/** Samples in a band profile, from the inner edge to the outer. */
const PROFILE_SIZE = 512;
const SEGMENTS = 256;

let random: () => number = Math.random;
const rand = (a: number, b: number) => a + random() * (b - a);

const VERTEX_PARS = /* glsl */ `
varying vec3 vRingPos;
`;
const VERTEX_MAIN = /* glsl */ `
vRingPos = position;
`;
const FRAGMENT_PARS = /* glsl */ `
/** The point on the ring, in its planet's frame, in planet radii. */
varying vec3 vRingPos;
`;
// Starlight comes along the planet's +x axis: points behind the planet (x < 0) within one radius
// of that axis are in its shadow, with a slightly soft edge.
const FRAGMENT_SHADOW = /* glsl */ `
#include <lights_fragment_end>
{
  float shade = vRingPos.x < 0.0 ? smoothstep(0.96, 1.04, length(vRingPos.yz)) : 1.0;
  reflectedLight.directDiffuse *= shade;
}
`;

/**
 * A band profile: colour and opacity from the inner edge (u = 0) to the outer (u = 1). Ringlets
 * of every width, a few dark gaps, and edges that fade in.
 */
function bandProfile(base: THREE.Color): THREE.DataTexture {
  const data = new Uint8Array(4 * PROFILE_SIZE);
  // Sums of sines of random wavelengths give ringlets without any visible period.
  const waves = Array.from({ length: 12 }, (_, k) => ({
    freq: rand(3, 6) * 1.6 ** k,
    phase: rand(0, 2 * Math.PI),
    amp: 0.8 ** k,
  }));
  const gaps = Array.from({ length: Math.floor(rand(1, 4)) }, () => ({
    at: rand(0.25, 0.85),
    width: rand(0.005, 0.03),
  }));
  const tint = base.clone().lerp(new THREE.Color(0xd8d0c0), rand(0.4, 0.75));
  const shade = new THREE.Color();
  for (let i = 0; i < PROFILE_SIZE; i++) {
    const u = i / (PROFILE_SIZE - 1);
    let wave = 0, norm = 0;
    for (const { freq, phase, amp } of waves) {
      wave += amp * Math.sin(freq * u * 2 * Math.PI + phase);
      norm += amp;
    }
    wave /= norm; // about -1..1
    let alpha = THREE.MathUtils.clamp(0.55 + 0.9 * wave, 0.05, 0.95);
    for (const { at, width } of gaps) alpha *= THREE.MathUtils.smoothstep(Math.abs(u - at), width * 0.5, width);
    alpha *= THREE.MathUtils.smoothstep(u, 0, 0.08) * THREE.MathUtils.smoothstep(1 - u, 0, 0.04);
    shade.copy(tint).multiplyScalar(0.75 + 0.35 * wave);
    data.set([shade.r, shade.g, shade.b, alpha].map((c) => Math.round(255 * THREE.MathUtils.clamp(c, 0, 1))), 4 * i);
  }
  const texture = new THREE.DataTexture(data, PROFILE_SIZE, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Rings for the body at index i of bodies, or null if it gets none. They stay clear of the
 * planet's moons, where those are at the start. rng gives the random numbers they are made up from.
 */
export function planetRings(bodies: Body[], i: number, rng: () => number = Math.random): THREE.Mesh | null {
  random = rng;
  const planet = bodies[i];
  if (!isGiant(planet) || random() >= RING_CHANCE) return null;

  let nearestMoon = Infinity;
  for (const b of bodies) {
    if (b.parent !== i) continue;
    const d = Math.hypot(b.pos[0] - planet.pos[0], b.pos[1] - planet.pos[1], b.pos[2] - planet.pos[2]);
    nearestMoon = Math.min(nearestMoon, d / planet.radius);
  }
  const inner = rand(INNER_EDGE[0], INNER_EDGE[1]);
  const outer = Math.min(rand(OUTER_EDGE[0], OUTER_EDGE[1]), MOON_CLEARANCE * nearestMoon);
  if (outer - inner < MIN_WIDTH) return null;

  const geometry = new THREE.RingGeometry(inner, outer, SEGMENTS, 1);
  // Texture coordinates across the ring, not across its bounding square.
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let k = 0; k < position.count; k++) {
    const r = Math.hypot(position.getX(k), position.getY(k));
    uv.setXY(k, (r - inner) / (outer - inner), 0.5);
  }
  // Into the equator (normal along +y, the spin axis), then tilted so that the normal leans
  // towards the star at +x: the side facing north, where the ship starts, is the lit one.
  geometry.rotateX(-Math.PI / 2);
  geometry.rotateZ(-THREE.MathUtils.degToRad(rand(TILT[0], TILT[1])));

  const material = new THREE.MeshLambertMaterial({
    map: bandProfile(new THREE.Color(planet.color)),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <lights_fragment_end>', FRAGMENT_SHADOW);
  };
  material.customProgramCacheKey = () => 'rings';
  return new THREE.Mesh(geometry, material);
}
