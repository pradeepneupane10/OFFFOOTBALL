// Shared pitch presets, formations, and Top 22 Legends (2000-Present) squads for OfficeFC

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
    // Normalized coords: fx from 0 (own goal) to 1 (opp goal), fz from -1 (top/left wing) to +1 (bottom/right wing)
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
    // Classic 4-3-3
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

// Top 22 Most Famous Footballers (2000-Present) split across Legends XI & Icons United,
// plus two bonus customizable squads!
export const DEFAULT_TEAMS = [
  {
    id: 'legends-xi',
    name: 'Legends XI',
    shortName: 'LEG',
    primaryColor: '#1d6bff',
    secondaryColor: '#ffffff',
    shortsColor: '#0e244d',
    gkColor: '#f59e0b',
    // Roster order: 1 GK, 4 DEF, 3 MID, 3 FWD (first players per role start in 5v5 & 7v7 too!)
    roster: [
      { name: 'Buffon',       number: 1,  role: 'GK',  pace: 76, shoot: 58, pass: 82 },
      { name: 'Sergio Ramos', number: 4,  role: 'DEF', pace: 85, shoot: 78, pass: 83 },
      { name: 'Maldini',      number: 3,  role: 'DEF', pace: 86, shoot: 70, pass: 84 },
      { name: 'Marcelo',      number: 12, role: 'DEF', pace: 88, shoot: 78, pass: 86 },
      { name: 'Dani Alves',   number: 2,  role: 'DEF', pace: 88, shoot: 77, pass: 86 },
      { name: 'Zidane',       number: 5,  role: 'MID', pace: 84, shoot: 88, pass: 95 },
      { name: 'Iniesta',      number: 8,  role: 'MID', pace: 85, shoot: 82, pass: 95 },
      { name: 'Xavi',         number: 6,  role: 'MID', pace: 82, shoot: 78, pass: 96 },
      { name: 'Messi',        number: 10, role: 'FWD', pace: 94, shoot: 96, pass: 95 },
      { name: 'Ronaldo R9',   number: 9,  role: 'FWD', pace: 95, shoot: 95, pass: 84 },
      { name: 'Neymar Jr',    number: 11, role: 'FWD', pace: 93, shoot: 89, pass: 90 },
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
      { name: 'Neuer',          number: 1,  role: 'GK',  pace: 78, shoot: 62, pass: 86 },
      { name: 'Van Dijk',       number: 4,  role: 'DEF', pace: 86, shoot: 74, pass: 84 },
      { name: 'Roberto Carlos', number: 3,  role: 'DEF', pace: 94, shoot: 88, pass: 82 },
      { name: 'Puyol',          number: 5,  role: 'DEF', pace: 83, shoot: 68, pass: 80 },
      { name: 'Cafu',           number: 2,  role: 'DEF', pace: 90, shoot: 74, pass: 84 },
      { name: 'Modric',         number: 19, role: 'MID', pace: 84, shoot: 83, pass: 95 },
      { name: 'De Bruyne',      number: 17, role: 'MID', pace: 84, shoot: 89, pass: 95 },
      { name: 'Kaka',           number: 22, role: 'MID', pace: 92, shoot: 88, pass: 90 },
      { name: 'C. Ronaldo',     number: 7,  role: 'FWD', pace: 95, shoot: 96, pass: 86 },
      { name: 'Ronaldinho',     number: 10, role: 'FWD', pace: 92, shoot: 90, pass: 93 },
      { name: 'Mbappe',         number: 9,  role: 'FWD', pace: 96, shoot: 92, pass: 85 },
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
      { name: 'Casillas',    number: 1,  role: 'GK',  pace: 76, shoot: 56, pass: 81 },
      { name: 'Lahm',        number: 21, role: 'DEF', pace: 85, shoot: 71, pass: 87 },
      { name: 'Cannavaro',   number: 5,  role: 'DEF', pace: 84, shoot: 66, pass: 80 },
      { name: 'Nesta',       number: 13, role: 'DEF', pace: 83, shoot: 65, pass: 82 },
      { name: 'Ashley Cole', number: 3,  role: 'DEF', pace: 88, shoot: 72, pass: 83 },
      { name: 'Pirlo',       number: 21, role: 'MID', pace: 78, shoot: 84, pass: 96 },
      { name: 'Toni Kroos',  number: 8,  role: 'MID', pace: 78, shoot: 84, pass: 95 },
      { name: 'Gerrard',     number: 4,  role: 'MID', pace: 84, shoot: 89, pass: 89 },
      { name: 'Henry',       number: 14, role: 'FWD', pace: 95, shoot: 93, pass: 87 },
      { name: 'Ibrahimovic', number: 9,  role: 'FWD', pace: 84, shoot: 94, pass: 85 },
      { name: 'Rooney',      number: 10, role: 'FWD', pace: 87, shoot: 90, pass: 86 },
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
      { name: 'Courtois',    number: 1,  role: 'GK',  pace: 75, shoot: 55, pass: 80 },
      { name: 'Hakimi',      number: 2,  role: 'DEF', pace: 94, shoot: 76, pass: 83 },
      { name: 'Ruben Dias',  number: 3,  role: 'DEF', pace: 81, shoot: 68, pass: 82 },
      { name: 'Saliba',      number: 4,  role: 'DEF', pace: 85, shoot: 66, pass: 82 },
      { name: 'Theo',        number: 19, role: 'DEF', pace: 93, shoot: 78, pass: 82 },
      { name: 'Bellingham',  number: 5,  role: 'MID', pace: 86, shoot: 87, pass: 88 },
      { name: 'Rodri',       number: 16, role: 'MID', pace: 79, shoot: 82, pass: 91 },
      { name: 'Pedri',       number: 8,  role: 'MID', pace: 84, shoot: 79, pass: 91 },
      { name: 'Haaland',     number: 9,  role: 'FWD', pace: 92, shoot: 95, pass: 78 },
      { name: 'Salah',       number: 11, role: 'FWD', pace: 93, shoot: 91, pass: 86 },
      { name: 'Vinicius Jr', number: 7,  role: 'FWD', pace: 96, shoot: 87, pass: 85 },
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
    const fallbackPlayer = base.roster[i] || {
      name: `Player ${i + 1}`,
      number: i + 1,
      role: i === 0 ? 'GK' : i <= 4 ? 'DEF' : i <= 7 ? 'MID' : 'FWD',
      pace: 80,
      shoot: 78,
      pass: 78,
    };
    const src = rawRoster[i] || fallbackPlayer;
    const pName = String(src.name || fallbackPlayer.name).trim().slice(0, 16) || fallbackPlayer.name;
    const num = Math.max(1, Math.min(99, parseInt(src.number, 10) || fallbackPlayer.number));
    const clampStat = (v, d) => Math.max(55, Math.min(96, parseInt(v, 10) || d));
    roster.push({
      name: pName,
      number: num,
      role: src.role || fallbackPlayer.role,
      pace: clampStat(src.pace, fallbackPlayer.pace),
      shoot: clampStat(src.shoot, fallbackPlayer.shoot),
      pass: clampStat(src.pass, fallbackPlayer.pass),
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
