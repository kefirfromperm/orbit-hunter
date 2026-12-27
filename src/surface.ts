import * as THREE from 'three';
import { GREEN_HUES, isGiant, MAX_OTHER_COLORS, PALE_GREEN, type Body } from './generate';

// Planet and moon surfaces, drawn procedurally on the GPU: every pixel computes its colour from 3D
// noise at its point on the body, in the body's own frame, so the surface turns with the body,
// has no seams or stretched poles, and gains detail without limit as the ship comes closer.
//
// Rocky bodies (rocky planets and moons): provinces of lighter and darker rock, dark maria,
// craters of every size down to a few pixels, sometimes volcanoes and canyons, all of it lit with bump-mapped relief. Where the rock
// is hot enough it melts: glowing cracks first, then lava lakes in the lowlands.
// Some of the cooler ones carry ice: caps on the poles whose glaciers reach down
// the lowlands, or a shell all over, crossed by long cracks and
// patches of broken plates, after Europa and Enceladus. Real ice could not last on worlds this hot;
// it is there for its looks, but never where the rock is molten.
// Gas giants: cloud bands broken up by eddies, storms, sometimes a great one. Where hot enough, lava
// glows in the colour of a black body, and gas in the colour of its clouds.
//
// Planets are tidally locked with their +x axis towards the star(s), so the dayside around +x is
// hotter than the nightside.

const MAX_STORMS = 8;
const MAX_VOLCANOES = 5;
const MAX_CANYONS = 3;

const VERTEX_PARS = /* glsl */ `
varying vec3 vSurfacePos;
varying float vSurfaceScale;
`;

const VERTEX_MAIN = /* glsl */ `
vSurfacePos = position;
vSurfaceScale = length((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
`;

const FRAGMENT_PARS = /* glsl */ `
#define MAX_STORMS ${MAX_STORMS}
#define MAX_VOLCANOES ${MAX_VOLCANOES}
#define MAX_CANYONS ${MAX_CANYONS}
#define MAX_OTHER_COLORS ${MAX_OTHER_COLORS}
/** The point on the body, in its own frame, on the unit sphere once normalized. */
varying vec3 vSurfacePos;
/** Length in view space of one unit of the body's frame: the radius it is drawn at. */
varying float vSurfaceScale;

uniform float uGiant;
uniform vec3 uSeed;
uniform vec3 uLow;
uniform vec3 uMid;
uniform vec3 uHigh;
/**
 * Parts of a planet in its other main colours: caps, each over the ones before it. Direction of the
 * middle, and where along it the cap starts (-1..1; 2 for none); and the shades of each.
 */
uniform vec4 uParts[MAX_OTHER_COLORS];
uniform vec3 uPartLow[MAX_OTHER_COLORS];
uniform vec3 uPartMid[MAX_OTHER_COLORS];
uniform vec3 uPartHigh[MAX_OTHER_COLORS];
uniform float uCraters;
uniform float uMaria;
uniform float uRelief;
uniform float uTemperature;
uniform float uDayside;
/** Where ice starts, from the warmest (0) to the coldest (1) places; below 0 all over, 2 nowhere. */
uniform float uIceEdge;
/** Colour of the cracks in the ice. */
uniform vec3 uIceStain;
uniform float uBands;
/** How much eddies tear at the bands; 1 is like Jupiter. */
uniform float uTurbulence;
/** Size of the lands of a rocky body: larger is smaller lands. */
uniform float uTerrain;
/** Colour of the fallout round an erupting volcano. */
uniform vec3 uFallout;
/** Storms of a gas giant: direction of the centre, and size; size 0 for none. */
uniform vec4 uStorms[MAX_STORMS];
uniform vec3 uStormColors[MAX_STORMS];
/** Volcanoes: direction of the summit, and radius of the foot; radius 0 for none. */
uniform vec4 uVolcanoes[MAX_VOLCANOES];
/** Whether the volcanoes erupt. */
uniform float uEruption;
/** Canyons: direction of the middle, and half the length; length 0 for none. */
uniform vec4 uCanyons[MAX_CANYONS];
/** Pole of the great circle a canyon follows, and half its width. */
uniform vec4 uCanyonPoles[MAX_CANYONS];

/** Size of a pixel on the body, in its frame: noise finer than that is faded out, not aliased. */
float srfFootprint;
/** Surface height above the mean, in the body's frame (radius 1). */
float srfHeight;
vec3 srfGlow;
vec3 srfLow;
vec3 srfMid;
vec3 srfHigh;

// 3D simplex noise, after Ashima Arts and Stefan Gustavson (MIT licence); range about -1..1.
vec4 srfPermute(vec4 x) { return mod(((x * 34.0) + 10.0) * x, 289.0); }
float srfNoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p = srfPermute(srfPermute(srfPermute(
      i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  vec3 ns = 0.142857142857 * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = 1.79284291400159 - 0.85373472095314 * vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

/** Fractal noise from features 1/freq across down to the pixel; range about -1..1. */
float srfFbm(vec3 p, float freq, int octaves) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 12; i++) {
    if (i >= octaves) break;
    float fade = 1.0 - smoothstep(0.15, 0.4, freq * srfFootprint);
    if (fade <= 0.0) break;
    sum += amp * fade * srfNoise(p * freq + uSeed);
    freq *= 2.0;
    amp *= 0.5;
  }
  return sum;
}

// Hash without sine, after Dave Hoskins (MIT licence): three numbers in 0..1.
vec3 srfHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

/** Craters in cells 1/freq across, at most one each: a bowl a fifth as deep as wide, and a rim. */
float srfCraterLayer(vec3 p, float freq) {
  vec3 q = p * freq;
  vec3 cell = floor(q);
  float h = 0.0;
  for (int x = -1; x <= 1; x++)
  for (int y = -1; y <= 1; y++)
  for (int z = -1; z <= 1; z++) {
    vec3 c = cell + vec3(x, y, z);
    vec3 r = srfHash(c + uSeed);
    if (r.x > uCraters) continue;
    vec3 centre = c + srfHash(c.zxy + uSeed.yzx + 17.0);
    float radius = mix(0.12, 0.45, r.y * r.y);
    float d = length(q - centre) / radius;
    if (d > 2.0) continue;
    // Meets the rim without a kink, which bump mapping would show as a line.
    float bowl = -pow(max(1.0 - d * d, 0.0), 1.5);
    float rim = 0.45 * exp(-6.0 * (d - 1.0) * (d - 1.0));
    // Older craters (r.z small) are worn shallower.
    h += (bowl + rim) * 0.4 * radius * mix(0.3, 1.0, r.z);
  }
  return h / freq;
}

float srfCraters(vec3 p) {
  if (uCraters <= 0.0) return 0.0;
  float h = 0.0, freq = 4.0;
  for (int i = 0; i < 5; i++) {
    float fade = 1.0 - smoothstep(0.04, 0.12, freq * srfFootprint);
    if (fade <= 0.0) break;
    h += fade * srfCraterLayer(p, freq);
    freq *= 2.5;
  }
  return h;
}

/** Colour of a black body at temperature t (K), at its brightest channel 1; linear RGB. */
vec3 srfBlackbody(float t) {
  vec3 lambda = vec3(610.0, 550.0, 465.0);
  vec3 b = 1.0 / (pow(lambda / 550.0, vec3(5.0)) * (exp(1.4388e7 / (lambda * max(t, 500.0))) - 1.0));
  return b / max(b.r, max(b.g, b.b));
}

/** How brightly a surface at temperature t (K) glows: dimly red from 1000 K, bright by 3500 K. */
float srfGlowStrength(float t) { return 1.2 * pow(smoothstep(1000.0, 3500.0, t), 2.0); }

/**
 * Local temperature: on a tidally locked planet hottest under the star, coolest on the nightside.
 * Under polar caps it is always cold enough for ice.
 */
float srfTemperature(vec3 n) {
  if (uDayside < 0.5) return uTemperature;
  float t = uTemperature * mix(0.75, 1.3, sqrt(max(n.x, 0.0)));
  bool caps = uIceEdge >= 0.0 && uIceEdge < 1.5;
  return caps ? mix(t, min(t, 1200.0), smoothstep(uIceEdge - 0.25, uIceEdge - 0.05, abs(n.y))) : t;
}

/** The palette at a point: that of its part of the planet, with ragged borders between them. */
void srfPalette(vec3 n) {
  srfLow = uLow;
  srfMid = uMid;
  srfHigh = uHigh;
  if (uParts[0].w > 1.5) return;
  float ragged = 0.14 * srfFbm(n + 13.1, 2.0, 7);
  for (int i = 0; i < MAX_OTHER_COLORS; i++) {
    float part = smoothstep(-0.02, 0.02, dot(n, uParts[i].xyz) - uParts[i].w + ragged);
    srfLow = mix(srfLow, uPartLow[i], part);
    srfMid = mix(srfMid, uPartMid[i], part);
    srfHigh = mix(srfHigh, uPartHigh[i], part);
  }
}

/** Ice plates in cells 1/freq across: x, distance to the nearest crack in cells; y, the plate's shade 0..1. */
vec2 srfPlates(vec3 p, float freq) {
  vec3 q = p * freq;
  vec3 cell = floor(q);
  float d1 = 9.0, d2 = 9.0, shade = 0.0;
  for (int x = -1; x <= 1; x++)
  for (int y = -1; y <= 1; y++)
  for (int z = -1; z <= 1; z++) {
    vec3 c = cell + vec3(x, y, z);
    float d = length(q - c - srfHash(c + uSeed));
    if (d < d1) { d2 = d1; d1 = d; shade = srfHash(c.yzx + uSeed.zxy).x; }
    else if (d < d2) d2 = d;
  }
  return vec2(d2 - d1, shade);
}

/** Long thin arcs across an ice shell, as on Europa: how much of the pixel they cover, 0..1. */
float srfLineae(vec3 p) {
  float lines = 0.0;
  for (int i = 0; i < 18; i++) {
    vec3 r = srfHash(uSeed + float(i) * 7.31);
    vec3 s = srfHash(uSeed.yzx + float(i) * 3.17);
    float width = mix(0.002, 0.012, r.x * r.x);
    float d = abs(dot(p, normalize(s - 0.5)) - 1.4 * (r.y - 0.5));
    if (d > width + srfFootprint) continue;
    // Each arc runs only part of the way round, and one thinner than a pixel is fainter.
    float reach = smoothstep(-0.2, 0.2, srfNoise(p * 0.9 + 20.0 * r));
    lines = max(lines, reach * (1.0 - smoothstep(0.5 * width, width + srfFootprint, d)) * min(1.0, 2.0 * width / srfFootprint));
  }
  return lines;
}

/** Covers the rock of colour col with ice where it is cold; changes srfHeight to that of the ice. */
vec3 srfIce(vec3 n, vec3 col, float land, float detail, float t) {
  float cold = abs(n.y);
  // Ice reaches farther down the lowlands, as glaciers, than over high ground.
  float cover = cold - uIceEdge - 0.5 * land - 0.15 * detail;
  float ice = smoothstep(0.0, 0.03 + srfFootprint, cover) * (1.0 - smoothstep(1350.0, 1550.0, t));
  if (ice <= 0.0) return col;

  bool shell = uIceEdge < 0.0;
  vec3 w = n + 0.05 * vec3(srfFbm(n + 2.1, 2.0, 4), srfFbm(n + 4.3, 2.0, 4), srfFbm(n + 6.5, 2.0, 4));
  // Broken plates, in patches, as in Europa's chaos terrain; on caps, crevasses seen from near.
  float freq = shell ? 16.0 : 30.0;
  float chaos = smoothstep(0.05, 0.25, srfFbm(n + 8.7, 1.8, 4)) * (1.0 - smoothstep(0.1, 0.4, freq * srfFootprint));
  vec2 plate = vec2(1.0, 0.5);
  if (chaos > 0.0) plate = srfPlates(w, freq);
  float crack = 0.6 * chaos * (1.0 - smoothstep(0.03, 0.12, plate.x));
  float stain = 0.0;
  if (shell) {
    crack = max(crack, srfLineae(w));
    stain = 0.45 * smoothstep(-0.1, 0.5, srfFbm(n + 12.9, 1.5, 7));
  }

  // White ice with a breath of the planet's own colour, which is stronger in cracks and stains.
  vec3 sheet = mix(vec3(0.88, 0.94, 1.0), srfHigh, shell ? 0.25 : 0.08);
  sheet *= 1.0 + 0.15 * detail + 0.15 * chaos * (plate.y - 0.5);
  vec3 deep = mix(uIceStain, srfLow, 0.35);
  // The ice levels the ground under it out.
  srfHeight = mix(srfHeight, 0.3 * srfHeight + uRelief * (0.004 + 0.001 * chaos * plate.y - 0.0015 * crack), ice);
  return mix(col, mix(sheet, deep, max(0.8 * crack, stain)), ice);
}

/** Rifts with ragged, layered walls, after Valles Marineris; carves them into srfHeight. */
vec3 srfCanyons(vec3 n, vec3 col) {
  if (uCanyons[0].w <= 0.0) return col;
  // The noise is slow, so only where a canyon is near.
  bool near = false;
  for (int i = 0; i < MAX_CANYONS; i++) {
    if (uCanyons[i].w > 0.0 && dot(n, uCanyons[i].xyz) > 0.0 && abs(dot(n, uCanyonPoles[i].xyz)) < 0.05 + 2.0 * uCanyonPoles[i].w) near = true;
  }
  if (!near) return col;
  float bend = 0.05 * srfFbm(n + 1.7, 2.5, 6);
  float ragged = 1.0 + 0.9 * srfFbm(n + 15.1, 9.0, 6);
  for (int i = 0; i < MAX_CANYONS; i++) {
    vec4 middle = uCanyons[i], pole = uCanyonPoles[i];
    if (middle.w <= 0.0) break;
    middle.w = max(middle.w, 1e-3);
    pole.w = max(pole.w, 1e-3);
    if (dot(n, middle.xyz) < 0.0) continue;
    float along = abs(dot(n, cross(pole.xyz, middle.xyz))) / middle.w;
    float width = pole.w * ragged * sqrt(max(1.0 - along, 0.0));
    if (width <= 0.0) continue;
    // 0 at the brink, 1 on the floor.
    float depth = 1.0 - smoothstep(0.45, 1.0, abs(dot(n, pole.xyz) + bend) / max(width, 1e-5));
    if (depth <= 0.0) continue;
    float strata = 0.5 + 0.5 * sin(depth * 22.0);
    vec3 wall = mix(srfLow * 0.7, srfHigh, 0.7 * strata);
    col = mix(col, mix(wall, srfLow * 0.55, smoothstep(0.8, 1.0, depth)), smoothstep(0.0, 0.15, depth));
    srfHeight -= 0.3 * pole.w * (0.85 * depth + 0.15 * floor(depth * 4.0 + 0.5) / 4.0) * min(1.0, width / pole.w);
  }
  return col;
}

/**
 * Shield volcanoes, after Olympus Mons: gentle slopes streaked with old flows, a cliff at the foot,
 * a sunken caldera. Erupting ones, after Io's: lava in the caldera and flows, a ring of red fallout.
 * lava is set to how much of the point is molten.
 */
vec3 srfVolcanoes(vec3 n, vec3 col, out float lava) {
  lava = 0.0;
  for (int i = 0; i < MAX_VOLCANOES; i++) {
    vec4 v = uVolcanoes[i];
    if (v.w <= 0.0) break;
    v.w = max(v.w, 1e-3);
    vec3 offset = n - v.xyz;
    if (dot(offset, offset) > 5.0 * v.w * v.w) continue;
    float d = length(offset) / v.w * (1.0 + 0.25 * srfFbm(n + 17.3, 0.8 / v.w, 4));
    vec3 outward = offset / max(length(offset), 1e-5);
    float flows = srfNoise(outward * 5.0 + 2.0 * d + uSeed) + 0.5 * srfNoise(outward * 13.0 + 3.0 * d + uSeed);
    if (uEruption > 0.5) {
      float ring = smoothstep(0.9, 1.25, d) * (1.0 - smoothstep(1.35, 1.9, d));
      col = mix(col, uFallout, 0.65 * ring);
    }
    float cone = clamp(1.0 - d, 0.0, 1.0);
    float foot = 1.0 - smoothstep(0.94, 1.0, d);
    float caldera = 1.0 - smoothstep(0.13, 0.17, d);
    srfHeight += v.w * (0.16 * cone + 0.012 * foot + 0.006 * flows * foot * smoothstep(0.15, 0.4, d) - 0.05 * caldera);
    vec3 slope = mix(srfLow * 0.6, srfMid, clamp(0.35 + 0.45 * flows + 0.3 * d, 0.0, 1.0));
    col = mix(col, slope, 0.85 * foot);
    col = mix(col, srfLow * 0.3, caldera);
    if (uEruption > 0.5) {
      float stream = smoothstep(0.75, 0.95, flows) * smoothstep(0.1, 0.2, d) * (1.0 - smoothstep(0.5, 0.95, d));
      lava = max(lava, max(caldera * (0.65 + 0.5 * srfFbm(n, 3.0 / v.w, 5)), stream));
    }
  }
  return col;
}

vec3 srfRocky(vec3 n) {
  float land = srfFbm(n, 1.2 * uTerrain, 4);
  float detail = srfFbm(n, 6.0, 9);
  float mare = smoothstep(0.05, 0.25, srfFbm(n + 3.7, 0.9 * uTerrain, 3)) * uMaria;
  float craters = srfCraters(n);
  srfHeight = uRelief * (0.02 * land + 0.006 * detail - 0.004 * mare) + craters;

  float tone = clamp(0.5 + land + 0.5 * detail, 0.0, 1.0);
  vec3 col = mix(srfLow, srfMid, smoothstep(0.0, 0.6, tone));
  col = mix(col, srfHigh, smoothstep(0.6, 1.0, tone));
  col = mix(col, srfLow * 0.8, mare);

  float eruption;
  col = srfCanyons(n, col);
  col = srfVolcanoes(n, col, eruption);

  float t = srfTemperature(n);
  // Heat scorches the rock darker, but leaves its colour recognizable.
  col = mix(col, col * 0.9, smoothstep(800.0, 1600.0, t));
  if (uIceEdge < 1.5) col = srfIce(n, col, land, detail, t);
  float melt = smoothstep(1300.0, 2400.0, t);
  if (melt > 0.0) {
    vec3 w = n + 0.15 * vec3(srfNoise(n * 3.0 + uSeed), srfNoise(n * 3.0 + uSeed + 11.0), srfNoise(n * 3.0 + uSeed + 23.0));
    float fine = 1.0 - smoothstep(0.03, 0.08, 17.0 * srfFootprint);
    float cracks = max(1.0 - abs(srfNoise(w * 6.0 + uSeed)), fine * (1.0 - abs(srfNoise(w * 17.0 + uSeed.zxy))));
    float width = 0.03 + 0.03 * melt;
    float lava = smoothstep(1.0 - width, 1.0 - 0.5 * width, cracks);
    // The more melts, the higher the lava floods the lowlands; never all of the land, or every hot
    // planet would look the same.
    // Its surface is level, so the height stays continuous and the bump mapping draws no seams.
    float level = uRelief * 0.02 * mix(-0.7, -0.3, melt);
    float edge = uRelief * 0.0004;
    lava = max(lava, 1.0 - smoothstep(level - edge, level + edge, srfHeight));
    lava *= smoothstep(0.0, 0.15, melt);
    col = mix(col, vec3(0.06, 0.025, 0.015), lava);
    srfHeight = max(srfHeight, level);
    // Cooler crust floats on the lava in patches.
    float crust = 0.6 + 0.8 * srfFbm(n + 7.3, 10.0, 4);
    srfGlow = lava * crust * srfBlackbody(t) * srfGlowStrength(t);
  }
  col = mix(col, vec3(0.06, 0.025, 0.015), eruption);
  srfGlow = max(srfGlow, eruption * vec3(1.0, 0.24, 0.03));
  return col;
}

vec3 srfGas(vec3 n) {
  // Eddies drag the bands about; noise squeezed along the axis stretches them along the bands.
  vec3 warp = vec3(srfFbm(n, 2.0, 4), srfFbm(n + 5.2, 2.0, 4), srfFbm(n + 9.1, 2.0, 4));
  vec3 m = n + 0.08 * uTurbulence * warp * vec3(1.0, 0.35, 1.0);
  float streaks = srfFbm(n * vec3(1.0, 5.0, 1.0), 3.0, 7);

  // Bands part around storms, and churn in the wake to one side of them.
  float storm = 0.0, collar = 0.0, wake = 0.0;
  vec3 stormColor = vec3(0.0);
  for (int i = 0; i < MAX_STORMS; i++) {
    vec4 c = uStorms[i];
    if (c.w <= 0.0) break;
    c.w = max(c.w, 1e-3);
    vec3 offset = n - c.xyz;
    if (dot(offset, offset) > 30.0 * c.w * c.w) continue;
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), c.xyz));
    // In storm sizes; storms are ovals, longer along the bands.
    vec2 q = vec2(dot(offset, east), 1.8 * dot(offset, cross(c.xyz, east))) / c.w;
    float d = length(q) * (1.0 + 0.1 * streaks);
    m.y -= 0.75 * q.y * c.w / 1.8 * exp(-0.6 * d * d);
    wake = max(wake, smoothstep(0.6, 1.6, q.x) * (1.0 - smoothstep(2.5, 5.0, q.x)) * exp(-1.5 * q.y * q.y));
    collar = max(collar, smoothstep(0.85, 1.05, d) * (1.0 - smoothstep(1.1, 1.5, d)));
    float inside = 1.0 - smoothstep(0.88, 1.0, d);
    if (inside > storm) {
      storm = inside;
      // Arms wind into the eye.
      float arms = sin(2.0 * atan(q.y, q.x + 1e-5) + 11.0 * d + 3.0 * streaks);
      stormColor = uStormColors[i] * (0.88 + 0.2 * arms * smoothstep(0.0, 0.4, d));
    }
  }
  if (wake > 0.0) m.y += 0.05 * wake * srfFbm(n * vec3(1.0, 1.8, 1.0) + 0.3 * warp, 7.0, 3);

  // Belts and zones of uneven width, and thin lines between them.
  float y = m.y * uBands + 0.3 * uTurbulence * streaks;
  float belts = srfNoise(vec3(uSeed.x, y, uSeed.z));
  float lines = srfNoise(vec3(uSeed.z, 3.7 * y, uSeed.y));
  float fine = 1.0 - smoothstep(0.15, 0.4, 3.7 * uBands * srfFootprint);
  vec3 col = mix(srfMid, srfLow, smoothstep(0.02, 0.22, belts));
  col = mix(col, srfHigh, smoothstep(0.05, 0.3, -belts));
  col = mix(col, srfLow * 0.75, 0.75 * fine * smoothstep(0.3, 0.5, lines));
  col = mix(col, srfHigh, 0.7 * fine * smoothstep(0.35, 0.55, -lines));
  col *= 1.0 + 0.25 * streaks;
  col = mix(col, srfHigh, 0.7 * collar);
  col = mix(col, stormColor, storm);
  col *= mix(1.0, 0.7, smoothstep(0.75, 1.0, abs(n.y)));
  srfHeight = 0.0;
  float t = srfTemperature(n);
  // Glows through its clouds, so in their colour: a black body's would hide it.
  srfGlow = 0.6 * col * srfGlowStrength(t);
  return col;
}
`;

const FRAGMENT_COLOR = /* glsl */ `
{
  srfFootprint = length(fwidth(vSurfacePos));
  srfHeight = 0.0;
  srfGlow = vec3(0.0);
  vec3 n = normalize(vSurfacePos);
  srfPalette(n);
  diffuseColor.rgb = uGiant > 0.5 ? srfGas(n) : srfRocky(n);
}
`;

// Bump mapping from the screen-space slope of the height, after Mikkelsen, "Bump Mapping
// Unparametrized Surfaces on the GPU" (2010), with the height in view-space units.
const FRAGMENT_NORMAL = /* glsl */ `
{
  float h = srfHeight * vSurfaceScale;
  vec2 dh = vec2(dFdx(h), dFdy(h));
  vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
  vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
  float det = dot(dpx, r1) * faceDirection;
  vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
  if (uGiant < 0.5 && abs(det) > 0.0) normal = normalize(abs(det) * normal - grad);
}
`;

const FRAGMENT_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += srfGlow;
`;

let random: () => number = Math.random;
const rand = (a: number, b: number) => a + random() * (b - a);
/** Each colour of a two-coloured planet covers at least this share of its surface. */
const MIN_COLOR_SHARE = 0.3;
const WHITE = new THREE.Color(1, 1, 1);

/**
 * Unused places of a feature: size 0, but still a proper direction. Some GPU drivers run the shader's
 * loops past their break, and a NaN from an unused place would then spoil the whole surface; for the
 * same reason the shader never divides by a size of 0.
 */
const none = (count: number) => Array.from({ length: count }, () => new THREE.Vector4(0, 0, 1, 0));
/** Direction from a body's centre to a point on it, with the size of a feature there. */
const direction = (lat: number, lon: number, size: number) =>
  new THREE.Vector4(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon), size);

/** Longitude of the k-th feature of a kind: the first is on a planet's dayside, to be seen. */
const longitude = (k: number) => (k === 0 ? rand(-1.2, 1.2) : rand(0, 2 * Math.PI));

/** uIceEdge of a body without ice. */
const NO_ICE = 2;
/** Picks where the ice of a rocky body starts: see uIceEdge. */
function iceEdge(body: Body): number {
  const kind = random();
  if (body.kind === 'planet') {
    // The dayside is hotter than the mean, so only cooler planets can be icy all over.
    if (kind < 0.15 && body.temperature < 1100) return -1;
    // The hottest are molten all over; the rest often have polar caps.
    return kind < 0.75 && body.temperature < 2600 ? rand(0.65, 0.88) : NO_ICE;
  }
  if (body.temperature > 1400) return NO_ICE;
  if (kind < 0.35) return -1;
  return kind < 0.75 ? rand(0.45, 0.8) : NO_ICE;
}

/** Lays out the parts of a planet in its other colours: see uParts. */
function colorParts(count: number, giant: boolean): THREE.Vector4[] {
  const parts = Array.from({ length: MAX_OTHER_COLORS }, () => new THREE.Vector4(0, 1, 0, 2));
  // The part of a sphere beyond height h along an axis is (1 - h) / 2 of its surface.
  if (giant) {
    // Zones along the cloud bands, from south to north.
    const shares = Array.from({ length: count + 1 }, () => rand(MIN_COLOR_SHARE, 1 - MIN_COLOR_SHARE));
    const total = shares.reduce((a, b) => a + b, 0);
    let covered = 0;
    for (let k = 0; k < count; k++) {
      covered += shares[k] / total;
      parts[k].w = 2 * covered - 1;
    }
    return parts;
  }
  // Regions around the point under the star, so the dayside shows all the colours.
  const turn = rand(0, 2 * Math.PI);
  for (let k = 0; k < count; k++) {
    const angle = turn + (2 * Math.PI * (k + rand(-0.15, 0.15))) / count;
    const share = count === 1 ? rand(MIN_COLOR_SHARE, 1 - MIN_COLOR_SHARE) : rand(0.2, 0.36);
    parts[k].set(0, Math.cos(angle), Math.sin(angle), 1 - 2 * share);
  }
  return parts;
}

/** How the shades of a surface differ from its colour: hue shifts, darkening and lightening. */
interface Contrast {
  lowHue: number;
  highHue: number;
  low: number;
  high: number;
}
/** Chance that the dark, or the light, shade of a body has a hue of its own. */
const OWN_HUE_CHANCE = 0.12;
function randomContrast(giant: boolean): Contrast {
  // Few shades get a hue of their own, so most bodies are of one main colour.
  const hue = () => (random() < OWN_HUE_CHANCE ? rand(0.08, 0.35) * (random() < 0.5 ? -1 : 1) : rand(-0.04, 0.04));
  return {
    lowHue: hue(),
    highHue: hue(),
    low: giant ? rand(0.15, 0.55) : rand(0.35, 0.8),
    high: giant ? rand(0.35, 0.8) : rand(0.1, 0.5),
  };
}
/** Belts of a pale green gas giant are at least this bright, relative to its colour, or they look plain green. */
const MIN_PALE_GREEN_LOW = 0.55;
/** Turns a colour of a gas giant, if green, into the pale green they may have; returns whether it was. */
function paleGreen(color: THREE.Color): boolean {
  const { h, s, l } = color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
  if (h <= GREEN_HUES[0] || h >= GREEN_HUES[1]) return false;
  const { hue, saturation, lightness } = PALE_GREEN;
  color.setHSL(
    THREE.MathUtils.clamp(h, hue[0], hue[1]),
    Math.min(s, saturation[1]),
    Math.max(l, lightness[0]),
    THREE.SRGBColorSpace,
  );
  return true;
}
/** Darkest, middle and lightest shade of a surface of the given colour. */
function shades(color: number, contrast: Contrast, giant: boolean): [THREE.Color, THREE.Color, THREE.Color] {
  const base = new THREE.Color(color);
  const low = base.clone().offsetHSL(contrast.lowHue, 0, 0);
  const high = base.clone().offsetHSL(contrast.highHue, 0, 0);
  let dark = contrast.low;
  if (giant) {
    // The shift may have turned them green.
    if (paleGreen(low)) dark = Math.max(dark, MIN_PALE_GREEN_LOW);
    paleGreen(high);
  }
  return [low.multiplyScalar(dark), base, high.lerp(WHITE, contrast.high)];
}
const randomColor = (saturation: number, lightness: number) =>
  new THREE.Color().setHSL(random(), saturation, lightness, THREE.SRGBColorSpace);

/** The material a body is drawn with: stars glow evenly, planets and moons get a surface, made up from the random numbers of rng. */
export function surfaceMaterial(body: Body, rng: () => number = Math.random): THREE.Material {
  random = rng;
  if (body.kind === 'star') return new THREE.MeshBasicMaterial({ color: body.color });

  const giant = isGiant(body);
  const contrast = randomContrast(giant);
  const [low, mid, high] = shades(body.color, contrast, giant);
  const parts = colorParts(body.otherColors.length, giant);
  const partShades = parts.map((_, k) => shades(body.otherColors[k] ?? body.color, contrast, giant));
  const uniforms = {
    uGiant: { value: giant ? 1 : 0 },
    uSeed: { value: new THREE.Vector3(rand(0, 100), rand(0, 100), rand(0, 100)) },
    uLow: { value: low },
    uMid: { value: mid },
    uHigh: { value: high },
    uParts: { value: parts },
    uPartLow: { value: partShades.map((p) => p[0]) },
    uPartMid: { value: partShades.map((p) => p[1]) },
    uPartHigh: { value: partShades.map((p) => p[2]) },
    uCraters: { value: 0 },
    uMaria: { value: 0 },
    uRelief: { value: 1 },
    uTemperature: { value: body.temperature },
    uDayside: { value: body.kind === 'planet' ? 1 : 0 },
    uIceEdge: { value: giant ? NO_ICE : iceEdge(body) },
    // Europa's cracks are rusty and Enceladus's blue; others can be anything.
    uIceStain: { value: randomColor(0.35, 0.45) },
    uTurbulence: { value: Math.exp(rand(Math.log(0.4), Math.log(2.2))) },
    uTerrain: { value: Math.exp(rand(Math.log(0.6), Math.log(2.5))) },
    // Sulphur red like Io's, or another colour.
    uFallout: { value: random() < 0.4 ? new THREE.Color(0xcd6545) : randomColor(0.5, 0.55) },
    uBands: { value: Math.exp(rand(Math.log(2.5), Math.log(16))) },
    uStorms: { value: none(MAX_STORMS) },
    uStormColors: { value: Array.from({ length: MAX_STORMS }, () => new THREE.Color()) },
    uVolcanoes: { value: none(MAX_VOLCANOES) },
    uEruption: { value: 0 },
    uCanyons: { value: none(MAX_CANYONS) },
    uCanyonPoles: { value: none(MAX_CANYONS) },
  };
  if (body.kind === 'moon') {
    uniforms.uCraters.value = rand(0.6, 0.9);
    uniforms.uMaria.value = random() < 0.6 ? rand(0.3, 1) : 0;
    uniforms.uRelief.value = rand(1, 2);
  } else if (!giant) {
    // Molten rock fills old craters: hotter planets keep fewer.
    uniforms.uCraters.value = body.temperature < 1000 ? rand(0.2, 0.5) : rand(0.05, 0.2);
    uniforms.uMaria.value = rand(0, 1);
    uniforms.uRelief.value = rand(0.5, 1.8);
  } else {
    // Often one great storm, like Jupiter's red spot, and always some small ones, mostly white.
    const great = random() < 0.65;
    const count = Math.floor(rand(3, MAX_STORMS + 1));
    for (let k = 0; k < count; k++) {
      const isGreat = great && k === 0;
      const lat = isGreat ? rand(0.2, 0.5) * (random() < 0.5 ? -1 : 1) : rand(-0.9, 0.9);
      const size = isGreat ? rand(0.18, 0.3) : rand(0.03, 0.08);
      uniforms.uStorms.value[k].copy(direction(lat, longitude(k), size));
      uniforms.uStormColors.value[k] = isGreat
        ? random() < 0.4 ? mid.clone().lerp(new THREE.Color(0xd9583a), 0.65) : randomColor(0.5, rand(0.35, 0.75))
        : random() < 0.75 ? high.clone().lerp(WHITE, 0.5) : low.clone();
      if (isGreat) paleGreen(uniforms.uStormColors.value[k]);
    }
  }
  // An ice shell buries whatever relief the rock has.
  if (!giant && uniforms.uIceEdge.value >= 0) {
    const planet = body.kind === 'planet';
    if (random() < (planet ? 0.65 : 0.3)) {
      uniforms.uEruption.value = random() < 0.6 ? 1 : 0;
      const count = Math.floor(rand(1, MAX_VOLCANOES + 1));
      for (let k = 0; k < count; k++) {
        uniforms.uVolcanoes.value[k].copy(direction(Math.asin(rand(-0.9, 0.9)), longitude(k), rand(0.1, 0.28)));
      }
    }
    if (random() < (planet ? 0.6 : 0.2)) {
      const count = Math.floor(rand(1, MAX_CANYONS + 1));
      for (let k = 0; k < count; k++) {
        const middle = direction(Math.asin(rand(-0.7, 0.7)), longitude(k), rand(0.35, 0.8));
        const m = new THREE.Vector3(middle.x, middle.y, middle.z);
        const pole = new THREE.Vector3().setFromSphericalCoords(1, Math.acos(rand(-1, 1)), rand(0, 2 * Math.PI)).cross(m).normalize();
        uniforms.uCanyons.value[k].copy(middle);
        uniforms.uCanyonPoles.value[k].set(pole.x, pole.y, pole.z, rand(0.03, 0.07));
      }
    }
  }

  const material = new THREE.MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <color_fragment>', FRAGMENT_COLOR)
      .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL)
      .replace('#include <emissivemap_fragment>', FRAGMENT_EMISSIVE);
  };
  // One program serves every planet and moon; only the uniforms differ.
  material.customProgramCacheKey = () => 'surface';
  return material;
}
