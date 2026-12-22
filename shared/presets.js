// Shared pitch presets, formations, and Top 22 Legends (2000-Present) with individual
// playing styles, celebrations, and realistic likeness traits!

export const FORMAT_CONFIGS = {
  '5v5': {
    id: '5v5',
    label: '5v5 Office Arena',
    playersPerTeam: 5,
    length: 66,
    width: 42,
    goalWidth: 6.4,
    goalHeight: 2.5,
    goalDepth: 2.4,
    penaltyDepth: 11.5,
    penaltyWidth: 22,
    centerRadius: 6.5,
    formation: [
      { role: 'GK',  fx: 0.04, fz: 0.0 },
      { role: 'DEF', fx: 0.26, fz: -0.38 },
      { role: 'DEF', fx: 0.26, fz: 0.38 },
      { role: 'MID', fx: 0.50, fz: 0.0 },
      { role: 'FWD', fx: 0.72, fz: 0.0 },
    ],
  },
  '7v7': {
    id: '7v7',
    label: '7v7 Championship',
    playersPerTeam: 7,
    length: 82,
    width: 52,
    goalWidth: 7.0,
    goalHeight: 2.6,
    goalDepth: 2.6,
    penaltyDepth: 13.5,
    penaltyWidth: 28,
    centerRadius: 7.5,
    formation: [
      { role: 'GK',  fx: 0.035, fz: 0.0 },
      { role: 'DEF', fx: 0.24,  fz: -0.44 },
      { role: 'DEF', fx: 0.24,  fz: 0.44 },
      { role: 'MID', fx: 0.46,  fz: -0.58 },
      { role: 'MID', fx: 0.44,  fz: 0.0 },
      { role: 'MID', fx: 0.46,  fz: 0.58 },
      { role: 'FWD', fx: 0.72,  fz: 0.0 },
    ],
  },
  '11v11': {
    id: '11v11',
    label: '11v11 Full Stadium',
    playersPerTeam: 11,
    length: 104,
    width: 66,
    goalWidth: 7.6,
    goalHeight: 2.7,
    goalDepth: 2.8,
    penaltyDepth: 16.5,
    penaltyWidth: 38,
    centerRadius: 9.15,
    formation: [
      { role: 'GK',  fx: 0.03, fz: 0.0 },
      { role: 'DEF', fx: 0.22, fz: -0.68 },
      { role: 'DEF', fx: 0.20, fz: -0.24 },
      { role: 'DEF', fx: 0.20, fz: 0.24 },
      { role: 'DEF', fx: 0.22, fz: 0.68 },
      { role: 'MID', fx: 0.44, fz: -0.46 },
      { role: 'MID', fx: 0.40, fz: 0.0 },
      { role: 'MID', fx: 0.44, fz: 0.46 },
      { role: 'FWD', fx: 0.68, fz: -0.60 },
      { role: 'FWD', fx: 0.74, fz: 0.0 },
      { role: 'FWD', fx: 0.68, fz: 0.60 },
    ],
  },
};

export const SKIN_TONES = [
  '#f2c9a0', '#e0ac69', '#c68642', '#8d5524', '#d8a47f', '#f5d5b8',
];

export const HAIR_COLORS = [
  '#1b1714', '#3b281c', '#6a4a2e', '#d6b05e', '#262626', '#4a2c2a',
];

// Gameplay & Biomechanical Playing Styles
// - low_gravity:    tight close-control dribble, ultra-fast turns, quick agile stride (Messi, Iniesta, Modric)
// - power_athlete:  explosive sprint, booming power shots, tall upright stride (C. Ronaldo, Mbappe, R9, Haaland)
// - flair_maestro:  silky rhythmic sway, wicked Magnus curve spin, expressive arms (Ronaldinho, Zidane, Neymar, Marcelo)
// - deep_playmaker: pinpoint rocket passes, head-up gliding posture (Xavi, Pirlo, De Bruyne, Kroos)
// - stopper_rock:   extended clean tackle reach, powerful defensive stance (Ramos, Maldini, Van Dijk, Puyol)
// - sweeper_keeper: aggressive off-line sweeping & reflex diving (Neuer, Buffon, Casillas)
export const PLAY_STYLES = {
  low_gravity: {
    dribbleTightness: 0.78,
    turnRateMult: 1.42,
    shotPowerMult: 1.04,
    curveMult: 1.25,
    passSpeedMult: 1.05,
    tackleReachMult: 1.0,
    strideFreq: 1.22,
    torsoLean: 0.22,
  },
  power_athlete: {
    dribbleTightness: 1.08,
    turnRateMult: 1.02,
    shotPowerMult: 1.13,
    curveMult: 1.05,
    passSpeedMult: 1.02,
    tackleReachMult: 1.04,
    strideFreq: 0.96,
    torsoLean: 0.11,
  },
  flair_maestro: {
    dribbleTightness: 0.88,
    turnRateMult: 1.28,
    shotPowerMult: 1.05,
    curveMult: 1.32,
    passSpeedMult: 1.06,
    tackleReachMult: 1.0,
    strideFreq: 1.06,
    torsoLean: 0.12,
  },
  deep_playmaker: {
    dribbleTightness: 0.92,
    turnRateMult: 1.18,
    shotPowerMult: 1.04,
    curveMult: 1.18,
    passSpeedMult: 1.14,
    tackleReachMult: 1.02,
    strideFreq: 1.02,
    torsoLean: 0.08,
  },
  stopper_rock: {
    dribbleTightness: 1.05,
    turnRateMult: 1.0,
    shotPowerMult: 1.06,
    curveMult: 0.96,
    passSpeedMult: 1.02,
    tackleReachMult: 1.20,
    strideFreq: 0.95,
    torsoLean: 0.14,
  },
  sweeper_keeper: {
    dribbleTightness: 1.0,
    turnRateMult: 1.05,
    shotPowerMult: 1.05,
    curveMult: 1.0,
    passSpeedMult: 1.10,
    tackleReachMult: 1.12,
    strideFreq: 1.0,
    torsoLean: 0.10,
  },
};

export const CELEBRATION_LABELS = {
  siuuu: 'SIUUU! 180° Leap',
  sky_point: 'Double Sky Point',
  arms_crossed: 'Icy Arms Crossed',
  samba: 'Brazilian Samba Dance',
  knee_slide: 'Stadium Knee Slide',
  airplane: 'Airplane Glide',
  fist_pump: 'Captain Roar',
};

// Top 22 Most Famous Footballers (2000-Present) + 2 Bonus Legend Squads!
// Traits: style, celebration, height (0.91..1.10), build (0.92..1.08), skin, hair ('short'|'wavy'|'spiky'|'long'|'afro'|'bald'), hairColor, beard, bootColor
export const DEFAULT_TEAMS = [
  {
    id: 'legends-xi',
    name: 'Legends XI',
    shortName: 'LEG',
    primaryColor: '#1d6bff',
    secondaryColor: '#ffffff',
    shortsColor: '#0e244d',
    gkColor: '#f59e0b',
    roster: [
      { name: 'Buffon',       number: 1,  role: 'GK',  pace: 76, shoot: 58, pass: 82, style: 'sweeper_keeper', celebration: 'fist_pump',  height: 1.07, build: 1.03, foot: 'R', weakFoot: 3, strength: 84, skin: '#efc5a1', hair: 'wavy',  hairColor: '#241c18', beard: true,  bootColor: '#f59e0b' },
      { name: 'Sergio Ramos', number: 4,  role: 'DEF', pace: 85, shoot: 78, pass: 83, style: 'stopper_rock',   celebration: 'knee_slide', height: 1.02, build: 1.04, foot: 'R', weakFoot: 4, strength: 91, skin: '#e5b58a', hair: 'short', hairColor: '#281d17', beard: true,  bootColor: '#ffffff' },
      { name: 'Maldini',      number: 3,  role: 'DEF', pace: 86, shoot: 70, pass: 84, style: 'stopper_rock',   celebration: 'fist_pump',  height: 1.04, build: 1.01, foot: 'R', weakFoot: 5, strength: 90, skin: '#edc09a', hair: 'wavy',  hairColor: '#241a15', beard: false, bootColor: '#111827' },
      { name: 'Marcelo',      number: 12, role: 'DEF', pace: 88, shoot: 78, pass: 86, style: 'flair_maestro',  celebration: 'samba',      height: 0.96, build: 1.00, foot: 'L', weakFoot: 4, strength: 78, skin: '#b97a4b', hair: 'afro',  hairColor: '#171412', beard: false, bootColor: '#38bdf8' },
      { name: 'Dani Alves',   number: 2,  role: 'DEF', pace: 88, shoot: 77, pass: 86, style: 'deep_playmaker', celebration: 'samba',      height: 0.95, build: 0.96, foot: 'R', weakFoot: 3, strength: 75, skin: '#c48653', hair: 'short', hairColor: '#181412', beard: true,  bootColor: '#facc15' },
      { name: 'Zidane',       number: 5,  role: 'MID', pace: 84, shoot: 88, pass: 95, style: 'flair_maestro',  celebration: 'airplane',   height: 1.03, build: 1.02, foot: 'R', weakFoot: 5, strength: 88, skin: '#ecc29d', hair: 'bald',  hairColor: '#2a221d', beard: false, bootColor: '#ffffff' },
      { name: 'Iniesta',      number: 8,  role: 'MID', pace: 85, shoot: 82, pass: 95, style: 'low_gravity',    celebration: 'airplane',   height: 0.94, build: 0.93, foot: 'R', weakFoot: 4, strength: 70, skin: '#f4cfb0', hair: 'short', hairColor: '#241c17', beard: false, bootColor: '#ef4444' },
      { name: 'Xavi',         number: 6,  role: 'MID', pace: 82, shoot: 78, pass: 96, style: 'deep_playmaker', celebration: 'airplane',   height: 0.94, build: 0.95, foot: 'R', weakFoot: 4, strength: 72, skin: '#eec29b', hair: 'short', hairColor: '#201914', beard: false, bootColor: '#111827' },
      { name: 'Messi',        number: 10, role: 'FWD', pace: 94, shoot: 96, pass: 95, style: 'low_gravity',    celebration: 'sky_point',  height: 0.93, build: 0.95, foot: 'L', weakFoot: 4, strength: 74, skin: '#f1c7a2', hair: 'wavy',  hairColor: '#2d2017', beard: true,  bootColor: '#00f5a0' },
      { name: 'Ronaldo R9',   number: 9,  role: 'FWD', pace: 95, shoot: 95, pass: 84, style: 'power_athlete',  celebration: 'knee_slide', height: 1.01, build: 1.06, foot: 'R', weakFoot: 5, strength: 92, skin: '#c88c58', hair: 'bald',  hairColor: '#1a1512', beard: false, bootColor: '#38bdf8' },
      { name: 'Neymar Jr',    number: 11, role: 'FWD', pace: 93, shoot: 89, pass: 90, style: 'flair_maestro',  celebration: 'samba',      height: 0.96, build: 0.92, foot: 'R', weakFoot: 5, strength: 68, skin: '#d19866', hair: 'spiky', hairColor: '#1d1814', beard: false, bootColor: '#facc15' },
    ],
  },
  {
    id: 'icons-utd',
    name: 'Icons United',
    shortName: 'ICO',
    primaryColor: '#e62e3d',
    secondaryColor: '#ffe066',
    shortsColor: '#18181b',
    gkColor: '#22c55e',
    roster: [
      { name: 'Neuer',          number: 1,  role: 'GK',  pace: 78, shoot: 62, pass: 86, style: 'sweeper_keeper', celebration: 'fist_pump',    height: 1.08, build: 1.05, foot: 'R', weakFoot: 4, strength: 88, skin: '#f4cfb2', hair: 'short', hairColor: '#b99358', beard: false, bootColor: '#22c55e' },
      { name: 'Van Dijk',       number: 4,  role: 'DEF', pace: 86, shoot: 74, pass: 84, style: 'stopper_rock',   celebration: 'fist_pump',    height: 1.08, build: 1.07, foot: 'R', weakFoot: 3, strength: 95, skin: '#a86e44', hair: 'short', hairColor: '#191412', beard: true,  bootColor: '#ef4444' },
      { name: 'Roberto Carlos', number: 3,  role: 'DEF', pace: 94, shoot: 88, pass: 82, style: 'power_athlete',  celebration: 'airplane',     height: 0.92, build: 1.07, foot: 'L', weakFoot: 2, strength: 89, skin: '#ba7e4d', hair: 'bald',  hairColor: '#1b1613', beard: false, bootColor: '#facc15' },
      { name: 'Puyol',          number: 5,  role: 'DEF', pace: 83, shoot: 68, pass: 80, style: 'stopper_rock',   celebration: 'fist_pump',    height: 0.99, build: 1.06, foot: 'R', weakFoot: 3, strength: 93, skin: '#e8b88d', hair: 'long',  hairColor: '#2a1e16', beard: false, bootColor: '#ffffff' },
      { name: 'Cafu',           number: 2,  role: 'DEF', pace: 90, shoot: 74, pass: 84, style: 'deep_playmaker', celebration: 'samba',        height: 0.98, build: 0.99, foot: 'R', weakFoot: 4, strength: 82, skin: '#9d6239', hair: 'short', hairColor: '#161311', beard: false, bootColor: '#111827' },
      { name: 'Modric',         number: 19, role: 'MID', pace: 84, shoot: 83, pass: 95, style: 'low_gravity',    celebration: 'airplane',     height: 0.94, build: 0.92, foot: 'R', weakFoot: 4, strength: 71, skin: '#f3ccb0', hair: 'wavy',  hairColor: '#a47d47', beard: false, bootColor: '#38bdf8' },
      { name: 'De Bruyne',      number: 17, role: 'MID', pace: 84, shoot: 89, pass: 95, style: 'deep_playmaker', celebration: 'airplane',     height: 1.00, build: 0.99, foot: 'R', weakFoot: 5, strength: 83, skin: '#f7d6bc', hair: 'short', hairColor: '#c98a42', beard: false, bootColor: '#ff4d6d' },
      { name: 'Kaka',           number: 22, role: 'MID', pace: 92, shoot: 88, pass: 90, style: 'flair_maestro',  celebration: 'sky_point',    height: 1.03, build: 0.98, foot: 'R', weakFoot: 4, strength: 82, skin: '#efc49f', hair: 'wavy',  hairColor: '#2c1f16', beard: false, bootColor: '#ffffff' },
      { name: 'C. Ronaldo',     number: 7,  role: 'FWD', pace: 95, shoot: 96, pass: 86, style: 'power_athlete',  celebration: 'siuuu',        height: 1.04, build: 1.05, foot: 'R', weakFoot: 5, strength: 91, skin: '#e6b589', hair: 'spiky', hairColor: '#1c1613', beard: false, bootColor: '#ff4d6d' },
      { name: 'Ronaldinho',     number: 10, role: 'FWD', pace: 92, shoot: 90, pass: 93, style: 'flair_maestro',  celebration: 'samba',        height: 1.00, build: 0.98, foot: 'R', weakFoot: 4, strength: 84, skin: '#b97b4c', hair: 'long',  hairColor: '#151210', beard: false, bootColor: '#facc15' },
      { name: 'Mbappe',         number: 9,  role: 'FWD', pace: 96, shoot: 92, pass: 85, style: 'power_athlete',  celebration: 'arms_crossed', height: 0.99, build: 0.99, foot: 'R', weakFoot: 4, strength: 82, skin: '#8d5630', hair: 'short', hairColor: '#151210', beard: false, bootColor: '#38bdf8' },
    ],
  },
  {
    id: 'galactic-fc',
    name: 'Galacticos FC',
    shortName: 'GAL',
    primaryColor: '#00c2a8',
    secondaryColor: '#0c1b2a',
    shortsColor: '#f8fafc',
    gkColor: '#ec4899',
    roster: [
      { name: 'Casillas',    number: 1,  role: 'GK',  pace: 76, shoot: 56, pass: 81, style: 'sweeper_keeper', celebration: 'fist_pump',  height: 1.02, build: 1.00, foot: 'L', weakFoot: 3, strength: 80, skin: '#edc29c', hair: 'short', hairColor: '#251c16', beard: true,  bootColor: '#ffffff' },
      { name: 'Lahm',        number: 21, role: 'DEF', pace: 85, shoot: 71, pass: 87, style: 'deep_playmaker', celebration: 'fist_pump',  height: 0.93, build: 0.93, foot: 'R', weakFoot: 4, strength: 74, skin: '#f4cfb2', hair: 'short', hairColor: '#563c26', beard: false, bootColor: '#111827' },
      { name: 'Cannavaro',   number: 5,  role: 'DEF', pace: 84, shoot: 66, pass: 80, style: 'stopper_rock',   celebration: 'fist_pump',  height: 0.96, build: 1.04, foot: 'R', weakFoot: 3, strength: 90, skin: '#e9ba91', hair: 'bald',  hairColor: '#241c17', beard: false, bootColor: '#ffffff' },
      { name: 'Nesta',       number: 13, role: 'DEF', pace: 83, shoot: 65, pass: 82, style: 'stopper_rock',   celebration: 'fist_pump',  height: 1.04, build: 1.01, foot: 'R', weakFoot: 3, strength: 91, skin: '#eec29c', hair: 'wavy',  hairColor: '#231a14', beard: false, bootColor: '#111827' },
      { name: 'Ashley Cole', number: 3,  role: 'DEF', pace: 88, shoot: 72, pass: 83, style: 'stopper_rock',   celebration: 'knee_slide', height: 0.97, build: 0.98, foot: 'L', weakFoot: 3, strength: 81, skin: '#9d643c', hair: 'short', hairColor: '#161311', beard: false, bootColor: '#38bdf8' },
      { name: 'Pirlo',       number: 21, role: 'MID', pace: 78, shoot: 84, pass: 96, style: 'deep_playmaker', celebration: 'fist_pump',  height: 0.98, build: 0.96, foot: 'R', weakFoot: 4, strength: 74, skin: '#efc49f', hair: 'long',  hairColor: '#2b1e16', beard: true,  bootColor: '#111827' },
      { name: 'Toni Kroos',  number: 8,  role: 'MID', pace: 78, shoot: 84, pass: 95, style: 'deep_playmaker', celebration: 'airplane',   height: 1.01, build: 0.99, foot: 'R', weakFoot: 5, strength: 80, skin: '#f5d2b6', hair: 'short', hairColor: '#b38d53', beard: false, bootColor: '#ffffff' },
      { name: 'Gerrard',     number: 4,  role: 'MID', pace: 84, shoot: 89, pass: 89, style: 'power_athlete',  celebration: 'knee_slide', height: 1.02, build: 1.02, foot: 'R', weakFoot: 4, strength: 88, skin: '#f3ccb0', hair: 'short', hairColor: '#3a271b', beard: false, bootColor: '#ef4444' },
      { name: 'Henry',       number: 14, role: 'FWD', pace: 95, shoot: 93, pass: 87, style: 'power_athlete',  celebration: 'knee_slide', height: 1.04, build: 1.01, foot: 'R', weakFoot: 4, strength: 86, skin: '#7d4b29', hair: 'bald',  hairColor: '#161311', beard: true,  bootColor: '#ef4444' },
      { name: 'Ibrahimovic', number: 9,  role: 'FWD', pace: 84, shoot: 94, pass: 85, style: 'power_athlete',  celebration: 'arms_crossed', height: 1.09, build: 1.07, foot: 'R', weakFoot: 4, strength: 95, skin: '#ecc29c', hair: 'long',  hairColor: '#2b2019', beard: true,  bootColor: '#facc15' },
      { name: 'Rooney',      number: 10, role: 'FWD', pace: 87, shoot: 90, pass: 86, style: 'power_athlete',  celebration: 'knee_slide', height: 0.97, build: 1.07, foot: 'R', weakFoot: 4, strength: 90, skin: '#f5d2b6', hair: 'short', hairColor: '#4c3424', beard: false, bootColor: '#ef4444' },
    ],
  },
  {
    id: 'modern-stars',
    name: 'Modern Stars',
    shortName: 'STR',
    primaryColor: '#f59e0b',
    secondaryColor: '#111827',
    shortsColor: '#111827',
    gkColor: '#3b82f6',
    roster: [
      { name: 'Courtois',    number: 1,  role: 'GK',  pace: 75, shoot: 55, pass: 80, style: 'sweeper_keeper', celebration: 'fist_pump',    height: 1.10, build: 1.02, foot: 'L', weakFoot: 3, strength: 85, skin: '#f4cfb2', hair: 'short', hairColor: '#483322', beard: true,  bootColor: '#38bdf8' },
      { name: 'Hakimi',      number: 2,  role: 'DEF', pace: 94, shoot: 76, pass: 83, style: 'power_athlete',  celebration: 'airplane',     height: 1.00, build: 0.97, foot: 'R', weakFoot: 4, strength: 80, skin: '#d8a274', hair: 'short', hairColor: '#1b1613', beard: false, bootColor: '#00f5a0' },
      { name: 'Ruben Dias',  number: 3,  role: 'DEF', pace: 81, shoot: 68, pass: 82, style: 'stopper_rock',   celebration: 'fist_pump',    height: 1.04, build: 1.05, foot: 'R', weakFoot: 4, strength: 92, skin: '#e9ba91', hair: 'short', hairColor: '#251c16', beard: true,  bootColor: '#ffffff' },
      { name: 'Saliba',      number: 4,  role: 'DEF', pace: 85, shoot: 66, pass: 82, style: 'stopper_rock',   celebration: 'fist_pump',    height: 1.07, build: 1.05, foot: 'R', weakFoot: 3, strength: 91, skin: '#8c5530', hair: 'short', hairColor: '#161311', beard: false, bootColor: '#38bdf8' },
      { name: 'Theo',        number: 19, role: 'DEF', pace: 93, shoot: 78, pass: 82, style: 'power_athlete',  celebration: 'knee_slide',   height: 1.02, build: 1.02, foot: 'L', weakFoot: 3, strength: 88, skin: '#efc49f', hair: 'spiky', hairColor: '#d9c582', beard: false, bootColor: '#ff4d6d' },
      { name: 'Bellingham',  number: 5,  role: 'MID', pace: 86, shoot: 87, pass: 88, style: 'power_athlete',  celebration: 'airplane',     height: 1.03, build: 1.01, foot: 'R', weakFoot: 4, strength: 88, skin: '#b37649', hair: 'short', hairColor: '#191512', beard: false, bootColor: '#ffffff' },
      { name: 'Rodri',       number: 16, role: 'MID', pace: 79, shoot: 82, pass: 91, style: 'deep_playmaker', celebration: 'fist_pump',    height: 1.06, build: 1.04, foot: 'R', weakFoot: 4, strength: 92, skin: '#f0c6a2', hair: 'short', hairColor: '#2e2219', beard: false, bootColor: '#38bdf8' },
      { name: 'Pedri',       number: 8,  role: 'MID', pace: 84, shoot: 79, pass: 91, style: 'low_gravity',    celebration: 'airplane',     height: 0.95, build: 0.92, foot: 'R', weakFoot: 4, strength: 70, skin: '#efc49f', hair: 'short', hairColor: '#261c16', beard: false, bootColor: '#00f5a0' },
      { name: 'Haaland',     number: 9,  role: 'FWD', pace: 92, shoot: 95, pass: 78, style: 'power_athlete',  celebration: 'knee_slide',   height: 1.09, build: 1.08, foot: 'L', weakFoot: 4, strength: 95, skin: '#f8d8be', hair: 'long',  hairColor: '#e2c572', beard: false, bootColor: '#00f5a0' },
      { name: 'Salah',       number: 11, role: 'FWD', pace: 93, shoot: 91, pass: 86, style: 'low_gravity',    celebration: 'sky_point',    height: 0.96, build: 0.98, foot: 'L', weakFoot: 3, strength: 81, skin: '#cc915f', hair: 'afro',  hairColor: '#191512', beard: true,  bootColor: '#facc15' },
      { name: 'Vinicius Jr', number: 7,  role: 'FWD', pace: 96, shoot: 87, pass: 85, style: 'flair_maestro',  celebration: 'samba',        height: 0.97, build: 0.95, foot: 'R', weakFoot: 4, strength: 73, skin: '#7c4a28', hair: 'short', hairColor: '#141210', beard: false, bootColor: '#ff4d6d' },
    ],
  },
];

export function sanitizeHexColor(val, fallback) {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

export function sanitizeTeam(raw, fallbackIndex = 0) {
  const base = DEFAULT_TEAMS[fallbackIndex % DEFAULT_TEAMS.length];
  if (!raw || typeof raw !== 'object') {
    return structuredClone(base);
  }
  const name = String(raw.name || base.name).trim().slice(0, 24) || base.name;
  const shortName = String(raw.shortName || name.slice(0, 3))
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 3) || base.shortName;

  const roster = [];
  const rawRoster = Array.isArray(raw.roster) ? raw.roster : base.roster;
  for (let i = 0; i < 11; i++) {
    const fb = base.roster[i] || {
      name: `Player ${i + 1}`,
      number: i + 1,
      role: i === 0 ? 'GK' : i <= 4 ? 'DEF' : i <= 7 ? 'MID' : 'FWD',
      pace: 80,
      shoot: 78,
      pass: 78,
      style: i === 0 ? 'sweeper_keeper' : 'power_athlete',
      celebration: 'knee_slide',
      height: 1.0,
      build: 1.0,
      skin: SKIN_TONES[i % SKIN_TONES.length],
      hair: 'short',
      hairColor: HAIR_COLORS[i % HAIR_COLORS.length],
      beard: false,
      bootColor: '#00f5a0',
    };
    const src = rawRoster[i] || fb;
    const pName = String(src.name || fb.name).trim().slice(0, 16) || fb.name;
    const num = Math.max(1, Math.min(99, parseInt(src.number, 10) || fb.number));
    const clampStat = (v, d) => Math.max(55, Math.min(96, parseInt(v, 10) || d));
    roster.push({
      name: pName,
      number: num,
      role: src.role || fb.role,
      pace: clampStat(src.pace, fb.pace),
      shoot: clampStat(src.shoot, fb.shoot),
      pass: clampStat(src.pass, fb.pass),
      style: PLAY_STYLES[src.style] ? src.style : fb.style,
      celebration: CELEBRATION_LABELS[src.celebration] ? src.celebration : fb.celebration,
      height: typeof src.height === 'number' ? Math.max(0.9, Math.min(1.12, src.height)) : fb.height,
      build: typeof src.build === 'number' ? Math.max(0.88, Math.min(1.12, src.build)) : fb.build,
      foot: src.foot === 'L' || src.foot === 'R' ? src.foot : (fb.foot || 'R'),
      weakFoot: Math.max(1, Math.min(5, parseInt(src.weakFoot, 10) || fb.weakFoot || 4)),
      strength: clampStat(src.strength, fb.strength || Math.round(70 + ((fb.build || 1.0) - 0.9) * 140)),
      skin: sanitizeHexColor(src.skin, fb.skin),
      hair: src.hair || fb.hair,
      hairColor: sanitizeHexColor(src.hairColor, fb.hairColor),
      beard: typeof src.beard === 'boolean' ? src.beard : fb.beard,
      bootColor: sanitizeHexColor(src.bootColor, fb.bootColor),
    });
  }

  return {
    id: String(raw.id || base.id).slice(0, 24),
    name,
    shortName,
    primaryColor: sanitizeHexColor(raw.primaryColor, base.primaryColor),
    secondaryColor: sanitizeHexColor(raw.secondaryColor, base.secondaryColor),
    shortsColor: sanitizeHexColor(raw.shortsColor, base.shortsColor),
    gkColor: sanitizeHexColor(raw.gkColor, base.gkColor),
    roster,
  };
}
