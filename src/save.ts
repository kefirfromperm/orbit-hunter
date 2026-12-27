import type { BaseDamage } from './baseDamage';
import type { StarSystem } from './generate';
import type { ShipSave } from './ship';

/**
 * A saved game, in the browser's storage. The game sets everything up once, as the page loads,
 * so a saved game is loaded by loading the page anew, with a note to itself to do that.
 *
 * What passes in a moment is not saved: pulses in flight, explosions, and whether a base sees the ship.
 */
export interface SavedGame {
  version: number;
  /** When, milliseconds since 1970. */
  savedAt: number;
  /** The star system as the game began; the bodies are now at pos and move at vel, interleaved x, y, z. */
  system: StarSystem;
  pos: number[];
  vel: number[];
  /** What the looks of the bodies and the designs of the bases are made from. */
  seed: number;
  ship: ShipSave;
  /** The alien bases, in the order of the bodies. */
  bases: BaseDamage[];
  selected: number | null;
  timeWarp: number;
}

/** To be raised when older saved games no longer fit: when what is saved changes, or the parts of the bases do. */
const VERSION = 1;
/** Every saved game is under a key of its own: this and when it was saved. */
const SAVE_PREFIX = 'orbit-hunter.save.';
/** The key of the saved game to load is noted under this one. */
const LOAD_KEY = 'orbit-hunter.load';

/** A saved game in the list to choose from. */
export interface SaveEntry {
  key: string;
  /** The star(s), and when it was saved: "Sol and Sirius, 2026-12-27 18:05:09". */
  name: string;
  savedAt: number;
  basesLeft: number;
  bases: number;
}

/** Saves the game beside those saved before; returns whether the browser let it. */
export function saveGame(game: Omit<SavedGame, 'version' | 'savedAt'>): boolean {
  try {
    const savedAt = Date.now();
    const saved: SavedGame = { version: VERSION, savedAt, ...game };
    localStorage.setItem(SAVE_PREFIX + savedAt, JSON.stringify(saved));
    return true;
  } catch (error) {
    console.error('The game was not saved:', error);
    return false;
  }
}

/** The game saved under a key, or null if there is none that this version of the game can load. */
function readGame(key: string): SavedGame | null {
  try {
    const game = JSON.parse(localStorage.getItem(key) ?? 'null') as SavedGame | null;
    return game?.version === VERSION ? game : null;
  } catch (error) {
    console.error('The saved game cannot be read:', error);
    return null;
  }
}

/** Date and time, local: 2026-12-27 18:05:09. */
function formatTime(ms: number): string {
  const t = new Date(ms), two = (n: number) => n.toString().padStart(2, '0');
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}:${two(t.getMinutes())}:${two(t.getSeconds())}`;
}

/** The saved games this version of the game can load, the latest first. */
export function savedGames(): SaveEntry[] {
  let keys: string[];
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(SAVE_PREFIX));
  } catch {
    return []; // the browser allows no storage
  }
  return keys.flatMap((key) => {
    const game = readGame(key);
    if (!game) return [];
    const stars = game.system.bodies.filter((b) => b.kind === 'star').map((b) => b.name).join(' and ');
    return [{
      key, savedAt: game.savedAt, name: `${stars}, ${formatTime(game.savedAt)}`,
      basesLeft: game.bases.filter((base) => !base.destroyed).length, bases: game.bases.length,
    }];
  }).sort((a, b) => b.savedAt - a.savedAt);
}

export function deleteGame(key: string): void {
  localStorage.removeItem(key);
}

/** Loads the page anew, to go on with a saved game; returns false if that cannot be done. */
export function loadGame(key: string): boolean {
  if (!readGame(key)) return false;
  try {
    sessionStorage.setItem(LOAD_KEY, key);
  } catch (error) {
    console.error('The game cannot be loaded:', error);
    return false;
  }
  location.reload();
  return true;
}

/** The saved game if the page was loaded to go on with one, or null for a new game. Only the first call tells. */
export function takeLoadedGame(): SavedGame | null {
  let key: string | null;
  try {
    key = sessionStorage.getItem(LOAD_KEY);
    sessionStorage.removeItem(LOAD_KEY);
  } catch {
    return null;
  }
  return key === null ? null : readGame(key);
}

/** Random numbers, 0..1, always the same ones for a seed, a 32-bit integer (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
