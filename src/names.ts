// Names of the bodies of a system: stars after a Greek letter and an animal, planets after the
// gods of one pagan pantheon, moons after characters of novels.

const GREEK_LETTERS = [
  'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda',
  'Mu', 'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega',
];

const ANIMALS = [
  'Mongoose', 'Lynx', 'Heron', 'Jackal', 'Ibis', 'Wolverine', 'Otter', 'Badger', 'Falcon', 'Viper',
  'Gazelle', 'Raven', 'Marten', 'Ocelot', 'Tapir', 'Stoat', 'Kestrel', 'Panther', 'Coyote', 'Hyena',
  'Lemur', 'Narwhal', 'Pelican', 'Scorpion', 'Tortoise', 'Walrus', 'Caracal', 'Dingo', 'Ermine',
  'Ferret', 'Gecko', 'Ibex', 'Kudu', 'Mantis', 'Oryx', 'Puma', 'Serval', 'Bison', 'Condor', 'Okapi',
];

/** Each pantheon has at least as many gods as a system has planets (10). */
const PANTHEONS: string[][] = [
  // Greek
  ['Zeus', 'Hera', 'Poseidon', 'Demeter', 'Athena', 'Apollo', 'Artemis', 'Ares', 'Aphrodite',
    'Hephaestus', 'Hermes', 'Dionysus', 'Hades', 'Hestia', 'Persephone', 'Helios', 'Selene', 'Kronos'],
  // Roman, without the gods the Sun's planets are named after
  ['Janus', 'Vesta', 'Minerva', 'Diana', 'Vulcan', 'Bacchus', 'Faunus', 'Pomona', 'Quirinus',
    'Bellona', 'Fortuna', 'Flora', 'Terminus', 'Aurora', 'Sol', 'Luna'],
  // Norse
  ['Odin', 'Thor', 'Freyja', 'Frigg', 'Loki', 'Tyr', 'Baldr', 'Heimdall', 'Njord', 'Freyr', 'Idun',
    'Bragi', 'Skadi', 'Hel', 'Vidar', 'Sif'],
  // Egyptian
  ['Ra', 'Osiris', 'Isis', 'Horus', 'Set', 'Anubis', 'Thoth', 'Ptah', 'Hathor', 'Sekhmet', 'Bastet',
    'Sobek', 'Nut', 'Geb', 'Amun', 'Khonsu'],
  // Slavic
  ['Perun', 'Veles', 'Svarog', 'Dazhbog', 'Mokosh', 'Stribog', 'Khors', 'Simargl', 'Lada', 'Morana',
    'Jarilo', 'Svetovid', 'Triglav', 'Rod', 'Zorya'],
  // Celtic
  ['Lugh', 'Dagda', 'Brigid', 'Morrigan', 'Nuada', 'Danu', 'Belenus', 'Cernunnos', 'Epona', 'Ogma',
    'Manannan', 'Taranis', 'Arawn', 'Rhiannon'],
  // Aztec
  ['Quetzalcoatl', 'Tezcatlipoca', 'Huitzilopochtli', 'Tlaloc', 'Xipe Totec', 'Chalchiuhtlicue',
    'Mictlantecuhtli', 'Xochiquetzal', 'Tonatiuh', 'Coatlicue', 'Ehecatl', 'Centeotl', 'Mixcoatl'],
  // Mesopotamian
  ['Anu', 'Enlil', 'Enki', 'Inanna', 'Utu', 'Nanna', 'Ereshkigal', 'Marduk', 'Nabu', 'Ninurta',
    'Nergal', 'Tiamat', 'Ninhursag', 'Dumuzi', 'Ashur'],
  // Finnish
  ['Ukko', 'Akka', 'Ilmatar', 'Tapio', 'Mielikki', 'Ahti', 'Vellamo', 'Tuoni', 'Tuonetar', 'Kalma',
    'Pellervo', 'Hiisi', 'Kuutar', 'Otso'],
  // Inca
  ['Viracocha', 'Inti', 'Mama Quilla', 'Pachamama', 'Pachacamac', 'Illapa', 'Mama Cocha',
    'Mama Sara', 'Supay', 'Kon', 'Urcuchillay', 'Axomamma', 'Chasca', 'Ekeko'],
  // Canaanite and Phoenician
  ['El', 'Baal', 'Asherah', 'Anat', 'Astarte', 'Yam', 'Mot', 'Dagon', 'Resheph', 'Shapash',
    'Yarikh', 'Kothar', 'Eshmun', 'Melqart', 'Tanit'],
  // Polynesian, mostly by their Maori names
  ['Tangaroa', 'Tane', 'Rongo', 'Tu', 'Tawhiri', 'Rangi', 'Papa', 'Haumia', 'Ruaumoko', 'Whiro',
    'Hina', 'Maui', 'Pele', 'Hiro', 'Oro'],
  // Japanese
  ['Amaterasu', 'Tsukuyomi', 'Susanoo', 'Izanagi', 'Izanami', 'Inari', 'Raijin', 'Fujin',
    'Hachiman', 'Ebisu', 'Kagutsuchi', 'Ryujin', 'Takemikazuchi', 'Uzume', 'Sarutahiko', 'Omoikane'],
];

/** At least as many as a system can have moons (5 per planet). */
const NOVEL_CHARACTERS = [
  'Ahab', 'Ishmael', 'Queequeg', 'Gatsby', 'Holden', 'Raskolnikov', 'Sonya', 'Myshkin', 'Natasha',
  'Pierre', 'Levin', 'Oblomov', 'Bazarov', 'Pechorin', 'Margarita', 'Woland', 'Azazello', 'Emma',
  'Darcy', 'Heathcliff', 'Rochester', 'Pip', 'Estella', 'Havisham', 'Fagin', 'Scrooge', 'Gulliver',
  'Crusoe', 'Friday', 'Quixote', 'Sancho', 'Dulcinea', 'Candide', 'Pangloss', 'Dantes', 'Athos',
  'Porthos', 'Aramis', 'Valjean', 'Javert', 'Cosette', 'Quasimodo', 'Esmeralda', 'Bovary',
  'Werther', 'Dorian', 'Frankenstein', 'Dracula', 'Nemo', 'Fogg', 'Passepartout', 'Ivanhoe', 'Huck',
  'Alice', 'Gregor', 'Siddhartha', 'Aureliano', 'Ursula', 'Meursault', 'Gavroche', 'Svejk', 'Tess',
  'Bathsheba', 'Kurtz', 'Marlow', 'Yossarian', 'Ignatius', 'Atticus', 'Scout', 'Karenina',
  'Rastignac', 'Zorba', 'Orlando', 'Chichikov', 'Akaky', 'Ophelia', 'Hester',
  'Vronsky', 'Bolkonsky', 'Karamazov', 'Alyosha', 'Stavrogin', 'Zhivago', 'Behemoth',
  'Bender', 'Onegin', 'Lensky', 'Taras', 'Marmeladov', 'Starbuck', 'Stubb',
  'Daisy', 'Joad', 'Santiago', 'Sawyer', 'Tarzan', 'Hawkeye', 'Uncas',
  'Copperfield', 'Micawber', 'Magwitch', 'Bennet', 'Wickham', 'Knightley', 'Dashwood', 'Eyre',
  'Cathy', 'Moreau', 'Griffin', 'Jekyll', 'Hyde', 'Sherlock', 'Watson', 'Moriarty', 'Poirot',
  'Marple', 'Jeeves', 'Wooster', 'Dalloway', 'Dedalus', 'Winston', 'Rebecca', 'Rowena',
  'Milady', 'Rochefort', 'Mercedes', 'Fantine', 'Swann', 'Albertine', 'Nana', 'Sorel', 'Emile',
  'Aronnax', 'Conseil', 'Paganel', 'Pantagruel', 'Gargantua', 'Mephisto', 'Lotte', 'Castorp',
  'Settembrini', 'Joseph K', 'Harry Haller', 'Pinocchio', 'Geppetto', 'Melquiades', 'Remedios',
  'Pedro Paramo', 'Genji', 'Murasaki', 'Wukong', 'Okonkwo',
];

/** Hands out names for one system; every name it returns is different. */
export class Namer {
  private readonly random: () => number;
  private readonly gods: string[];
  private readonly characters: string[];

  constructor(random: () => number) {
    this.random = random;
    this.gods = this.shuffled(PANTHEONS[Math.floor(random() * PANTHEONS.length)]);
    this.characters = this.shuffled(NOVEL_CHARACTERS);
  }

  /** Names for count stars: one animal, consecutive Greek letters ("Gamma Mongoose", "Delta Mongoose"). */
  stars(count: number): string[] {
    const animal = ANIMALS[Math.floor(this.random() * ANIMALS.length)];
    const first = Math.floor(this.random() * (GREEK_LETTERS.length - count + 1));
    return Array.from({ length: count }, (_, k) => `${GREEK_LETTERS[first + k]} ${animal}`);
  }

  planet(): string {
    return this.gods.pop()!;
  }

  moon(): string {
    return this.characters.pop()!;
  }

  private shuffled(items: string[]): string[] {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
}
