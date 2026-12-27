import * as THREE from 'three';

// The distant stars: decoration only, too far away to move as the ship flies. The camera stays at
// the scene's origin, so a sphere of points around it needs no updates: it costs the CPU one draw
// call per view, and the GPU a few pixels per star. Some stars are spread evenly, some gather
// towards the plane of the galaxy, like the Milky Way seen from the Earth, and some to globular clusters.

const FIELD_STARS = 3000;
const BAND_STARS = 16000;
const GLOBULARS = 6;
/** Stars in each globular cluster. */
const GLOBULAR_STARS = 260;
/** Only so many of the brightest are drawn in the monitors: all of them would crowd so small a picture. */
const MONITOR_STARS = 2500;
/** The width of a star, CSS pixels: smaller than any planet or moon is ever drawn. */
const STAR_PIXELS = 1.5;
/** The brightness of the dimmest stars, linear, 0..1; the band's are dimmer, being farther. */
const DIMMEST = 0.025;
const BAND_DIMMEST = 0.02;
/** How far from the galaxy's plane the band's stars lie, radians, one standard deviation. */
const BAND_WIDTH = 0.11;
/** Share of the band's stars that gather towards the galaxy's centre, and how far from it along the band, as above. */
const CENTRAL_SHARE = 0.25;
const CENTRAL_LENGTH = 0.8;
/** Range of the radius of a globular cluster's dense core, radians; its stars thin out to CLUSTER_EXTENT cores. */
const CORE = [0.011, 0.018];
const CLUSTER_EXTENT = 6;
/** The tints of the coolest and the hottest stars; the others are between them, around white. */
const COOL = new THREE.Color(0xffd0a0);
const HOT = new THREE.Color(0xb0c8ff);
const WHITE = new THREE.Color(0xffffff);

/** The starry sky. rng gives the random numbers it is made up from. */
export function starrySky(rng: () => number): THREE.Points {
  const stars: { at: THREE.Vector3; color: THREE.Color; brightness: number }[] = [];
  /** A normally distributed number. */
  const normal = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  const direction = () => new THREE.Vector3(normal(), normal(), normal()).normalize();
  /** Adds a star; heat is from -1, the coolest, to 1, the hottest. */
  const add = (at: THREE.Vector3, dimmest: number, heat: number) => {
    // As with stars spread evenly through space, those brighter than F number as F^-1.5: few are bright.
    const brightness = Math.min(1, dimmest * (1 - rng()) ** (-2 / 3));
    const color = WHITE.clone().lerp(heat < 0 ? COOL : HOT, Math.abs(heat)).multiplyScalar(brightness);
    stars.push({ at, color, brightness });
  };

  for (let i = 0; i < FIELD_STARS; i++) add(direction(), DIMMEST, 2 * rng() - 1);

  // The galaxy's plane is turned at random; its centre is along x and its pole along z before that.
  const galaxy = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction())
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 2 * Math.PI * rng()));
  for (let i = 0; i < BAND_STARS; i++) {
    const longitude = rng() < CENTRAL_SHARE ? CENTRAL_LENGTH * normal() : 2 * Math.PI * rng();
    const latitude = BAND_WIDTH * normal();
    const at = new THREE.Vector3(
      Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude),
    ).applyQuaternion(galaxy);
    add(at, BAND_DIMMEST, 2 * rng() - 1);
  }

  for (let k = 0; k < GLOBULARS; k++) {
    const centre = direction(), core = CORE[0] + rng() * (CORE[1] - CORE[0]);
    for (let i = 0; i < GLOBULAR_STARS; i++) {
      // Plummer's law: the share of the stars within r cores, as seen on the sky, is r^2 / (1 + r^2).
      const share = rng() * CLUSTER_EXTENT ** 2 / (1 + CLUSTER_EXTENT ** 2);
      const angle = core * Math.sqrt(share / (1 - share));
      const side = direction().cross(centre).normalize();
      add(centre.clone().addScaledVector(side, Math.tan(angle)).normalize(), 0.9 * DIMMEST, rng() - 0.9);
    }
  }

  // The brightest come first, so that the first so many can be drawn alone.
  stars.sort((a, b) => b.brightness - a.brightness);
  const geometry = new THREE.BufferGeometry().setFromPoints(stars.map((s) => s.at));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(stars.flatMap((s) => s.color.toArray()), 3));
  const sky = new THREE.Points(geometry, new THREE.PointsMaterial({
    size: STAR_PIXELS, sizeAttenuation: false, vertexColors: true, depthTest: false, depthWrite: false,
    // Overlapping stars add up, or the dim ones would cover the bright in the clusters. Not marked transparent:
    // those are drawn after the planets, but the stars are to be drawn before, so that the planets cover them.
    blending: THREE.AdditiveBlending,
  }));
  // Drawn before everything else, which then covers it whatever the distance.
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  return sky;
}

/** Sets the sky up for the view to be drawn next: the cockpit's or a monitor's. */
export function fitSky(sky: THREE.Points, inMonitor: boolean): void {
  sky.geometry.setDrawRange(0, inMonitor ? MONITOR_STARS : Infinity);
}
