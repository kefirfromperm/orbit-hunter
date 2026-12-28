# The spaceship

A small one-seat ship in the spirit of the Starfury, the Earth fighter from *Babylon 5*: a glass
cockpit in the nose and four wings in an X with thrusters at their tips. Unlike the Starfury, it has
a long hull, straight wings and a single main engine in the stern.

![The ship from ahead, on its left side](images/spaceship-front.png)

![The ship from behind, on its right side, with the main engine firing](images/spaceship-rear.png)

## Layout

![Front, side, rear and top views](images/spaceship-plan.png)

| | |
|---|---|
| Length | 14 m |
| Width and height across the wings | 8 m |
| Crew | 1 |
| Main engine | 1, in the stern |
| Maneuvering thrusters | 16, four on each wing tip |
| Cameras | 5: up, down, left, right, back |
| Weapons | 4 lasers, one on each wing |

1. **Cockpit.** The nose is a faceted glass cage, with nothing ahead of it to block the view. The
   pilot looks along the ship's main axis.
2. **Main engine.** One large nozzle on the main axis, held by four struts. It pushes the ship
   straight ahead and is either on or off. It cannot brake: to slow down much, turn the ship around
   and fire against the motion. For small changes the maneuvering thrusters push both ways.
3. **Wings.** Four, straight and unswept, perpendicular to the hull and to each other. They are not
   for flying in air: they hold the thrusters far from the main axis, where a small push turns the
   ship better, and the dark panels on them radiate heat.
4. **Thruster pods.** One on each wing tip, with a nozzle forward, one aft and one to each side.
5. **Propellant tanks.** Four, along the hull between the wings.
6. **Cameras.** One on each tank and one on a mast above the engine; they feed the cockpit's
   monitors. The wings stand on the diagonals, where the up, down, left and right views meet, so
   they block none of them.
7. **Hatches.** One on each side, behind the cockpit.
8. **Lasers.** One on each wing, beside the thruster pod, firing straight ahead, parallel to the
   main axis. From the cockpit the beams run from the corners of the 90° view to its centre.

The hull is light grey with orange bands. The navigation lights on the wing tips are red on the left
and green on the right.

## How it turns

To turn the ship the thrusters fire in balanced groups, so they do not push it anywhere. Nothing slows a spin down but the opposite thrusters.

| Turn | Keys | Nozzles that fire |
|---|---|---|
| Nose up | W, ↑ | forward ones on the upper wings, aft ones on the lower |
| Nose down | S, ↓ | aft ones on the upper wings, forward ones on the lower |
| Nose left | A, ← | forward ones on the left wings, aft ones on the right |
| Nose right | D, → | aft ones on the left wings, forward ones on the right |
| Roll left, right | Q, E or PgUp, PgDn | one side nozzle on every wing |

## How it trims its orbit

The same thrusters also push the ship along its main axis, forward or backward, without turning it.
Four nozzles fire. They push with a tenth of the main engine's thrust, but within limits that let a
pilot time them by hand (`pushAcceleration` in `src/reach.ts`). The guidance uses them for the
last part of the way to an alien base, to 1000 - 2000 km from it, and to go into orbit around
planets and moons too light for the main engine: that brings the ship to a stop nearby, the
thrusters do the rest. `orbitMeans` in `src/reach.ts` tells which bodies can be orbited and how;
around some moons no low orbit holds, and a few are too light even for the thrusters. The alien
bases are only around planets that can be orbited, and around moons of those that can be orbited too.
With the nose along the motion (Z or Home), R or Ins raises the far side of the orbit and F or Del lowers it.
Around heavier bodies the main engine does the insertion, and the thrusters the short burns after
that: a moment too long matters much less with them.

The way to a base goes over an orbit around the planet or moon the base orbits. From there, or anywhere
near the base (`HOP_SECONDS` in `src/guidance.ts`), `src/approach.ts` leads to it: a burn, a coast and
a burn that stops the ship, each with the thrusters, or with the main engine where they would take too
long. When there is no way yet, the ship waits in its orbit; when it is coming down, it goes into a
safe orbit first.

A base behind a planet, a moon or a star is not to be seen at all: no signal, label, distance or speed.
The guidance to a base already selected goes on to its orbit meanwhile.

| Push | Keys | Nozzles that fire |
|---|---|---|
| Forward | R, Ins | aft ones on every wing |
| Backward | F, Del | forward ones on every wing |

They work together with turning, the autopilot, the main engine and the lasers.

## Lasers

Hold L or Enter to fire all four, ten pulses a second. The beams are instant, reach endlessly far and can
fire for as long as the pilot likes. The lasers and the main engine cannot work at the same time: while one works, the
key of the other does nothing until the first is released.

## In the game

- The ship's axes are those of `Ship` in `src/ship.ts`: the nose is at -z, up is +y, right is +x.
- The game does not draw the ship yet: the player only sees out of it.
- Its size and mass play no part in the physics: it is a point that gravity pulls but that pulls
  nothing itself. Touching any body is a crash, and there is no landing gear.
- Propellant is unlimited.
- The lasers only harm the alien bases: every pulse is one hit, and every layer takes two at the same
  spot: the first cracks it, the second breaks it out. Two open the outer layer, two more the middle one, and two
  on the energy centre set it off, like a hydrogen bomb. Where a base is open to its energy centre, two are enough.
- The bases fire back with 12 lasers each, mounted on the outer layer and shot off with it. Those facing the ship
  fire about 36 pulses a second together. A base sees the ship within 1,000,000 km while its main engine or
  lasers work, and closer than 1000 km always, as long as nothing is in the way. It takes 1.5 seconds
  to turn its lasers to the ship before it opens fire, and goes on firing for a second after it has lost the
  ship. The maneuvering thrusters do not give the ship away from farther off.
  The bases aim to within 1 degree, and their beams are 2 km wide: from 1000 km they hit a ship they go on seeing
  after 10 seconds on average, from 2000 km after 35, and from afar next to never. One hit destroys the
  ship. See `src/baseLasers.ts`.
- The engine's thrust depends on the star system: twice the gravity of its star or stars at the
  innermost planet's orbit.

## The drawings

They are rendered from a three.js model, `spaceship-model/ship.js`, which is not part of the game.
After changing it, run `docs/spaceship-model/render.sh` to redraw them.
