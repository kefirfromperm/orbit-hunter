import { G } from './physics';
import { Namer } from './names';

// Units: AU, solar masses, years.

export type Kind = 'star' | 'planet' | 'moon';
type Vec = [number, number, number];

export interface Body {
  kind: Kind;
  name: string;
  mass: number;
  /** Physical radius: the body is drawn this size, and the ship crashes into it there. */
  radius: number;
  color: number;
  /** Main colours of a planet besides color, up to MAX_OTHER_COLORS; empty for a body of one colour. */
  otherColors: number[];
  /**
   * Stars: effective (surface) temperature. Planets and moons: equilibrium temperature, that of a
   * black body at the planet's distance from the star(s) that spreads the heat it gets evenly; K.
   */
  temperature: number;
  /**
   * Index in the bodies of the planet a moon orbits; null for planets, which orbit the star(s),
   * and for stars. Every planet and moon is tidally locked: it turns one face to what it orbits.
   */
  parent: number | null;
  pos: Vec;
  vel: Vec;
}

export interface StarSystem {
  bodies: Body[];
  /** Simulated years per integration step; one step is taken per rendered frame. */
  dt: number;
  outermostPlanetPeriod: number;
  outermostPlanetDistance: number;
  innermostPlanetDistance: number;
  starMass: number;
}

/** Real time covered by one integration step: one frame at 60 fps. */
export const STEP_SECONDS = 1 / 60;
/** The outermost (slowest) planet takes at least this many real seconds per orbit. */
const MIN_SECONDS_PER_OUTER_ORBIT = 3600;
/** Every orbit is resolved by at least this many steps, or symplectic Euler drifts. */
const MIN_STEPS_PER_ORBIT = 200;

const SUN_RADIUS = 0.00465047;
const SUN_TEMPERATURE = 5772;
/** Equilibrium temperature of a black body 1 AU from the Sun, K. */
const EQUILIBRIUM_TEMPERATURE_1AU = 278.6;
const EARTH_RADIUS = 4.26352e-5;
const EARTH_MASS = 3.00349e-6;
/** Mean density of moons (Earth's Moon), in solar masses per cubic AU. */
const RHO_MOON = 5.6e6;

/** Planet radii of one system lie in [r, SIZE_SPREAD·r]; so do the moon radii of one planet. */
const SIZE_SPREAD = 4;
/** Range of the smallest planet radius of a system, in Earth radii (largest planet: ~Jupiter). */
const MIN_PLANET_RADIUS = [0.4, 2.75];
/** Planets larger than this, in Earth radii, are gas giants. */
const GIANT_RADIUS = 2.5;
/** Range of the smallest moon radius of a planet, as a fraction of the planet's radius. */
const MIN_MOON_RADIUS_FRACTION = [0.01, 0.04];

// The stability limits below, with the circumbinary edge exactly at Holman–Wiegert, are the
// tightest measured to keep planets within 20% and moons within 50% of their initial orbital
// radius: 80 random systems over 30 outermost-planet orbits (30 hours of viewing), 48 over 100.
// A spacing of 7, or moons out to 0.40 Hill radii, already lost moons.
/** Neighbouring planets, and neighbouring moons of one planet, are this many mutual Hill radii apart. */
const SPACING_IN_MUTUAL_HILL_RADII = 8;
/** Moons orbit within this fraction of their planet's Hill radius. */
const MOON_MAX_HILL_FRACTION = 0.36;
/** Margin on the Roche-lobe contact separation of a binary. */
const BINARY_CONTACT_MARGIN = 1.05;

const STAR_COLORS = [0xffb46b, 0xfff1d0, 0xdde6ff];
/** Styles of planet colour: ranges of saturation and lightness (HSL). */
const COLOR_STYLES: { saturation: [number, number]; lightness: [number, number] }[] = [
  { saturation: [0.35, 0.6], lightness: [0.74, 0.84] }, // pastel
  { saturation: [0.4, 0.6], lightness: [0.5, 0.62] }, // strong
  { saturation: [0.25, 0.45], lightness: [0.32, 0.42] }, // deep
  { saturation: [0.12, 0.28], lightness: [0.55, 0.7] }, // dusty
];
export const MAX_OTHER_COLORS = 3;
/** How many other main colours a planet has, picked evenly from this list. */
const OTHER_COLOR_COUNTS = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3];

let random: () => number = Math.random;
const rand = (a: number, b: number) => a + random() * (b - a);
const randInt = (a: number, b: number) => Math.floor(rand(a, b + 1));
const logUniform = (a: number, b: number) => Math.exp(rand(Math.log(a), Math.log(b)));
/** Whether a body is a gas giant, which has no solid surface but bands of cloud. */
export const isGiant = (b: Body) => b.kind === 'planet' && b.radius > GIANT_RADIUS * EARTH_RADIUS;

const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
/** The items in random order. */
const shuffled = <T>(items: T[]): T[] => {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randInt(0, i);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};
/** RGB colour from hue, saturation and lightness, each 0..1; the hue wraps around. */
const hsl = (h: number, s: number, l: number) => {
  const channel = (n: number) => {
    const k = (((n + h * 12) % 12) + 12) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (channel(0) << 16) | (channel(8) << 8) | channel(4);
};
const styledColor = (hue: number) => {
  const { saturation, lightness } = pick(COLOR_STYLES);
  return hsl(hue, rand(...saturation), rand(...lightness));
};
/** Colours of the planets of one system: their hues are spread round the wheel, so none repeats. */
const planetPalette = (count: number) => {
  const start = random();
  const hues = shuffled(Array.from({ length: count }, (_, k) => start + (k + rand(-0.25, 0.25)) / count));
  return hues.map((hue) => {
    const others = pick(OTHER_COLOR_COUNTS);
    // The colours of one planet are spread round the wheel too.
    const otherColors = Array.from({ length: others }, (_, k) =>
      styledColor(hue + (k + 1 + rand(-0.25, 0.25)) / (others + 1)),
    );
    return { color: styledColor(hue), otherColors };
  });
};
const degrees = (d: number) => (d * Math.PI) / 180;

const density = (m: number, r: number) => m / ((4 / 3) * Math.PI * r ** 3);
const starRadius = (m: number) => SUN_RADIUS * m ** 0.8;
/** Main-sequence luminosity, in Suns, of a star of mass m (0.43–2 solar masses). */
const starLuminosity = (m: number) => m ** 4;
/** Stefan–Boltzmann: L ∝ R²T⁴. */
const starTemperature = (m: number) =>
  SUN_TEMPERATURE * Math.sqrt(Math.sqrt(starLuminosity(m)) / (starRadius(m) / SUN_RADIUS));
/**
 * Planet mass from radius, after Chen & Kipping (2017): rocky worlds follow R ∝ M^0.279,
 * larger, gas-rich ones R ∝ M^0.589; the two meet at 1.23 Earth radii.
 */
const planetMass = (r: number) => {
  const re = r / EARTH_RADIUS;
  const rocky = Math.min(re, 1.23) ** (1 / 0.279);
  return EARTH_MASS * (re <= 1.23 ? rocky : rocky * (re / 1.23) ** (1 / 0.589));
};
const period = (a: number, m: number) => 2 * Math.PI * Math.sqrt(a ** 3 / (G * m));
const distanceForPeriod = (p: number, m: number) => Math.cbrt(G * m * (p / (2 * Math.PI)) ** 2);
/** Fluid Roche limit: closest a satellite of density rhoS can orbit a primary of radius r, density rhoP. */
const rocheLimit = (r: number, rhoP: number, rhoS: number) => 2.44 * r * Math.cbrt(rhoP / rhoS);
/** Eggleton's Roche-lobe radius, as a fraction of the separation, for mass ratio q = m / mOther. */
const rocheLobe = (q: number) =>
  (0.49 * q ** (2 / 3)) / (0.6 * q ** (2 / 3) + Math.log(1 + Math.cbrt(q)));
/**
 * Factor between the semi-major axes of two neighbours spaced by the given number of mutual Hill
 * radii; Infinity when the pair is too heavy relative to the central mass for any such spacing.
 */
const hillSpacingRatio = (m1: number, m2: number, central: number) => {
  const k = (SPACING_IN_MUTUAL_HILL_RADII * Math.cbrt((m1 + m2) / (3 * central))) / 2;
  return k < 1 ? (1 + k) / (1 - k) : Infinity;
};

/** Relative position and velocity on a circular orbit of radius a around total mass m; y is up. */
function circularOrbit(a: number, m: number, inclination: number): { pos: Vec; vel: Vec } {
  const phase = rand(0, 2 * Math.PI);
  const node = rand(0, 2 * Math.PI);
  const v = Math.sqrt((G * m) / a);
  const orient = ([x, y, z]: Vec): Vec => {
    // Tilt about x by the inclination, then turn about y to the ascending node.
    const y1 = y * Math.cos(inclination) - z * Math.sin(inclination);
    const z1 = y * Math.sin(inclination) + z * Math.cos(inclination);
    return [x * Math.cos(node) + z1 * Math.sin(node), y1, -x * Math.sin(node) + z1 * Math.cos(node)];
  };
  const pos = orient([a * Math.cos(phase), 0, a * Math.sin(phase)]);
  const vel = orient([v * Math.sin(phase), 0, -v * Math.cos(phase)]);
  return { pos, vel };
}

/** Moves the bodies so that their centre of mass is at rest at the origin. */
function centre(bodies: Body[]): void {
  let m = 0;
  const p: Vec = [0, 0, 0];
  const v: Vec = [0, 0, 0];
  for (const b of bodies) {
    m += b.mass;
    for (let k = 0; k < 3; k++) {
      p[k] += b.mass * b.pos[k];
      v[k] += b.mass * b.vel[k];
    }
  }
  for (const b of bodies) {
    for (let k = 0; k < 3; k++) {
      b.pos[k] -= p[k] / m;
      b.vel[k] -= v[k] / m;
    }
  }
}

function translate(bodies: Body[], pos: Vec, vel: Vec): void {
  for (const b of bodies) {
    for (let k = 0; k < 3; k++) {
      b.pos[k] += pos[k];
      b.vel[k] += vel[k];
    }
  }
}

interface PlanetPlan {
  body: Body;
  density: number;
  distance: number;
}

/**
 * Builds a random system of 1–2 stars, 4–10 planets and up to 4 moons per planet, packed as tightly
 * as long-term stability allows: every orbit is circular and sits at the closest stable distance.
 * A planet gets only the moons that fit stably around it, so planets close to the star get fewer.
 * Also picks the integration step: the outermost planet takes at least an hour per orbit, and
 * every orbit is resolved by enough steps.
 */
export function generateSystem(rng: () => number = Math.random): StarSystem {
  random = rng;
  const namer = new Namer(rng);

  // Stars.
  const starMasses = Array.from({ length: randInt(1, 2) }, () => rand(0.5, 1.5));
  const starMass = starMasses.reduce((s, m) => s + m, 0);
  const starNames = namer.stars(starMasses.length);
  const luminosity = starMasses.reduce((s, m) => s + starLuminosity(m), 0);
  const equilibriumTemperature = (distance: number) =>
    (EQUILIBRIUM_TEMPERATURE_1AU * Math.sqrt(Math.sqrt(luminosity))) / Math.sqrt(distance);
  const stars: Body[] = starMasses.map((m, k) => ({
    kind: 'star',
    name: starNames[k],
    mass: m,
    radius: starRadius(m),
    color: m < 0.8 ? STAR_COLORS[0] : m < 1.2 ? STAR_COLORS[1] : STAR_COLORS[2],
    otherColors: [],
    temperature: starTemperature(m),
    parent: null,
    pos: [0, 0, 0],
    vel: [0, 0, 0],
  }));

  /** Closest stable orbit around the star(s) for a planet of the given density. */
  let innerEdge: (rhoPlanet: number) => number;
  let binaryPeriod = Infinity;
  if (stars.length === 1) {
    const [s] = stars;
    innerEdge = (rhoPlanet) => rocheLimit(s.radius, density(s.mass, s.radius), rhoPlanet);
  } else {
    const [a, b] = stars;
    // Closest separation at which neither star overflows its Roche lobe.
    const separation =
      BINARY_CONTACT_MARGIN *
      Math.max(a.radius / rocheLobe(a.mass / b.mass), b.radius / rocheLobe(b.mass / a.mass));
    const orbit = circularOrbit(separation, starMass, 0);
    for (const [star, sign] of [[a, b.mass / starMass], [b, -a.mass / starMass]] as const) {
      star.pos = orbit.pos.map((x) => x * sign) as Vec;
      star.vel = orbit.vel.map((x) => x * sign) as Vec;
    }
    binaryPeriod = period(separation, starMass);
    // Holman & Wiegert (1999) critical radius for circumbinary orbits, circular binary.
    const mu = Math.min(a.mass, b.mass) / starMass;
    const critical = (1.6 + 4.12 * mu - 5.09 * mu * mu) * separation;
    innerEdge = () => critical;
  }

  // Planets, each at the closest stable distance outside the previous one.
  const planets: PlanetPlan[] = [];
  const planetCount = randInt(4, 10);
  const palette = planetPalette(planetCount);
  const minPlanetRadius = EARTH_RADIUS * logUniform(MIN_PLANET_RADIUS[0], MIN_PLANET_RADIUS[1]);
  for (let p = 0; p < planetCount; p++) {
    const radius = minPlanetRadius * logUniform(1, SIZE_SPREAD);
    const mass = planetMass(radius);
    const rho = density(mass, radius);
    const { color, otherColors } = palette[p];
    const prev = planets[p - 1];
    const distance = prev
      ? prev.distance * hillSpacingRatio(prev.body.mass, mass, starMass)
      : innerEdge(rho);
    planets.push({
      body: {
        kind: 'planet',
        name: namer.planet(),
        mass,
        radius,
        color,
        otherColors,
        temperature: equilibriumTemperature(distance),
        parent: null,
        pos: [0, 0, 0],
        vel: [0, 0, 0],
      },
      density: rho,
      distance,
    });
  }

  // Integration step: an hour per outermost orbit, unless the binary or the innermost planet
  // would then get too few steps per orbit; then the whole system runs slower.
  const outermost = planets[planets.length - 1];
  const innermost = planets[0];
  const dt = Math.min(
    period(outermost.distance, starMass) / (MIN_SECONDS_PER_OUTER_ORBIT / STEP_SECONDS),
    binaryPeriod / MIN_STEPS_PER_ORBIT,
    period(innermost.distance, starMass) / MIN_STEPS_PER_ORBIT,
  );
  const shortestPeriod = MIN_STEPS_PER_ORBIT * dt;

  // Moons, then each planet with its moons on its orbit.
  const bodies: Body[] = [...stars];
  let enclosedMass = starMass;
  for (const { body: planet, density: rho, distance } of planets) {
    const subsystem: Body[] = [planet];
    // In the planet's frame: the first moon at the Roche limit (or farther, so its orbit gets
    // enough steps), the rest Hill-spaced outwards, as many as fit in the stable part of the
    // planet's Hill sphere.
    const maxMoonDistance =
      MOON_MAX_HILL_FRACTION * distance * Math.cbrt(planet.mass / (3 * starMass));
    let moonDistance = Math.max(
      rocheLimit(planet.radius, rho, RHO_MOON),
      distanceForPeriod(shortestPeriod, planet.mass),
    );
    let subsystemMass = planet.mass;
    let prevMoonMass = 0;
    const minMoonRadius =
      planet.radius * logUniform(MIN_MOON_RADIUS_FRACTION[0], MIN_MOON_RADIUS_FRACTION[1]);
    for (let k = 0, wanted = randInt(0, 4); k < wanted; k++) {
      const moonRadius = minMoonRadius * logUniform(1, SIZE_SPREAD);
      const moonMass = (4 / 3) * Math.PI * moonRadius ** 3 * RHO_MOON;
      if (k > 0) moonDistance *= hillSpacingRatio(prevMoonMass, moonMass, planet.mass);
      if (moonDistance > maxMoonDistance) break;
      subsystem.push({
        kind: 'moon',
        name: namer.moon(),
        mass: moonMass,
        radius: moonRadius,
        color: hsl(random(), rand(0, 0.3), rand(0.4, 0.78)),
        otherColors: [],
        temperature: planet.temperature,
        parent: bodies.length, // where the planet, subsystem[0], is about to go
        ...circularOrbit(moonDistance, subsystemMass + moonMass, degrees(rand(0, 2))),
      });
      subsystemMass += moonMass;
      prevMoonMass = moonMass;
    }
    centre(subsystem);

    const orbit = circularOrbit(distance, enclosedMass + subsystemMass, degrees(rand(0, 1)));
    translate(subsystem, orbit.pos, orbit.vel);
    bodies.push(...subsystem);
    enclosedMass += subsystemMass;
  }

  centre(bodies);
  return {
    bodies,
    dt,
    outermostPlanetPeriod: period(outermost.distance, starMass),
    outermostPlanetDistance: outermost.distance,
    innermostPlanetDistance: innermost.distance,
    starMass,
  };
}
