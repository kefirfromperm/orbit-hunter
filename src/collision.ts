/**
 * Within one step the ship and every body move in straight lines, so relative to a body the ship
 * moves along a segment, from a, where it was before the step, to a + d, where it is after; it
 * hits the body where that segment first comes within the body's radius. Testing the whole
 * segment, not just its end, catches the ship however many radii it moves in one step. Returns
 * when it hits, as a fraction of the step, or -1 if it does not.
 */
export function hitTime(
  ax: number, ay: number, az: number, dx: number, dy: number, dz: number, radius: number,
): number {
  // |a + t·d|² = r²  ⇔  t²(d·d) + 2t(a·d) + (a·a - r²) = 0; the smaller root is the entry.
  const C = ax * ax + ay * ay + az * az - radius * radius;
  if (C <= 0) return 0; // already inside
  const B = ax * dx + ay * dy + az * dz;
  if (B >= 0) return -1; // moving away
  const A = dx * dx + dy * dy + dz * dz;
  const disc = B * B - A * C;
  if (disc < 0) return -1; // passing wide
  const t = (-B - Math.sqrt(disc)) / A;
  return t <= 1 ? t : -1; // or not reached yet
}
