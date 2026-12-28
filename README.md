# Orbit Hunter

A free 3D space game for the browser. Fly a one-seat ship with real orbital mechanics through a new
star system every game, find the alien bases and destroy them.

**[▶ Play Orbit Hunter](https://kefirfromperm.github.io/orbit-hunter/)** – nothing to install; you need a keyboard and a mouse.

[![The view from the ship on its way to the planet Hel, with alien signals around](docs/images/screenshot.png)](https://kefirfromperm.github.io/orbit-hunter/)

## How to play

1. The red circles are alien signals: somewhere in each of them is a base, in orbit around a planet or a moon.
2. Click a planet or a moon in a circle to fly to it, and follow the orders at the top of the screen.
   Once you are close enough to a base, the detector locates it: click it to go on to it.
3. Shoot the base layer by layer, down to its energy centre.
4. The bases fire back, and one hit destroys your ship. They see you while your main engine or lasers
   work, not the maneuvering thrusters; closer than 1000 km they always see you.

Touching any planet, moon or star is a crash. Destroy all the bases to win.

Saved games are kept in your browser, named after the stars and the time. A loaded game starts paused.

## Controls

| Keys | or | |
|---|---|---|
| W S A D | Arrows | turn the nose up, down, left, right |
| Q E | PgUp PgDn | roll left, right |
| K | Space | main engine, while held |
| R F | Ins Del | push gently forward, backward |
| L | Enter | fire the lasers, while held; not together with the main engine |
| X | 5 | stop turning |
| Z | Home | turn the nose along the motion |
| C | End | turn the nose against the motion, to brake |
| Esc | | drop the target |
| + - | | speed time up, slow it down |
| P | | pause |
| F2 | | save the game |
| F9 | | saved games: load or delete one |
| T | | show or hide the paths of the bodies |
| M | | sound on or off |
| H | | help |

More about the ship, its engines and its lasers: [docs/spaceship.md](docs/spaceship.md).

## Building it

You need [Node.js](https://nodejs.org/) 20.19 or newer in the 20 line, or 22.12 or newer.

```sh
npm ci
npm run build
```

Then open `index.html` in a browser, straight from disk. `npm run watch` rebuilds the game on every
change. Every push to `master` publishes it to GitHub Pages.

The game is written in TypeScript with [three.js](https://threejs.org/).

## License

Copyright (C) 2026 Vitalii Samolovskikh

[GNU General Public License](LICENSE), version 3 or later. The VT323 font is under the
[SIL Open Font License](src/fonts/VT323-OFL.txt).
