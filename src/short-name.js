// Short labels for operator names on the map grid, so most names fit inside a chip.
// Order of rules:
//   1. A nickname people already use (Hoshiguma -> Hoshi, Tragodia -> Trag).
//   2. An alternate version gets its number from the operator id
//      (Ch'en the Dawnstreak -> Ch'en 3, Hoshiguma the Breacher -> Hoshi 2).
//      The base is the name before " the ", or the first word for names like
//      "Kal'tsit Esperanta". If the original operator's name sits at the end of the
//      alter's name (Monster Hunter collabs: "Violet Mizutsune Orchid"), that name
//      is the base: Orchid 2, Noir Corne 2, Catapult 2.
//      If no operator has the base name, the number is dropped (Vina Victoria -> Vina).
//   3. Otherwise first word plus the first letter of the last word (Justice Knight -> Justice K.).
// The full name stays in the squad bar, the editor and the tooltip (title / aria-label).

const MAX_CHIP_CHARS = 12;

// Keys are lower-case names from the data. Add or change nicknames here.
const NICKNAMES = {
  'hoshiguma': 'Hoshi',
  'exusiai': 'Exu',
  'eyjafjalla': 'Eyja',
  'goldenglow': 'GG',
  'wiš\'adel': 'Walter',
  'wis\'adel': 'Walter',
  'civilight eterna': 'Theresa',
  'tragodia': 'Trag',
  'noir corne': 'Corne',
  'kirin r yato': 'Yato 2',
  '予愿安洁莉娜': 'Angelina 2',
};

// Ids that end in a number but are not alternate versions of another operator.
const NOT_ALTER = new Set(['char_286_cast3', 'char_285_medic2', 'char_4025_aprot2', 'char_617_sharp2']);

// lower-case operator name -> how many operators use it
let nameCounts = null;
// lower-case operator name -> the name with its normal capital letters
let nameDisplay = new Map();

export function setOperatorNames(ops) {
  nameCounts = new Map();
  nameDisplay = new Map();
  for (const op of ops || []) {
    const seen = new Map();
    for (const raw of [op?.nameEn, op?.name, op?.nameZh]) {
      const name = String(raw || '').trim();
      if (name) seen.set(name.toLowerCase(), name);
    }
    for (const [n, shown] of seen) {
      nameCounts.set(n, (nameCounts.get(n) || 0) + 1);
      if (!nameDisplay.has(n)) nameDisplay.set(n, shown);
    }
  }
}

// True when needle appears in haystack as a whole word (or words), not inside a longer word.
function containsWhole(haystack, needle) {
  if (!needle) return false;
  const isWordChar = (ch) => ch != null && /[\p{L}\p{N}]/u.test(ch);
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) return false;
    if (!isWordChar(haystack[i - 1]) && !isWordChar(haystack[i + needle.length])) return true;
    from = i + 1;
  }
}

// The longest operator name that appears whole inside key (not counting key itself).
function originalNameIn(key) {
  let best = '';
  for (const other of nameDisplay.keys()) {
    if (other === key || other.length < 3 || other.length <= best.length) continue;
    if (containsWhole(key, other)) best = other;
  }
  return best;
}

export function chipName(name, max = MAX_CHIP_CHARS) {
  const full = String(name || '').trim().replace(/\s+/g, ' ');
  if (full.length <= max) return full;
  // "Reserve Operator - Medic" and "Reserve Operator - Melee" must not share one label.
  const reserve = /^reserve operator\s*-\s*(.+)$/i.exec(full);
  if (reserve) {
    const cls = reserve[1].trim();
    const withCls = `Res. ${cls}`;
    return withCls.length <= max ? withCls : `Res. ${cls.slice(0, 4)}.`;
  }
  // Split on spaces, slashes and full stops. Keep hyphens inside a word ("Nine-Colored").
  const words = full.replace(/\./g, '. ').split(/[\s/]+/).filter((w) => /\p{L}/u.test(w)).filter((w) => w.toLowerCase() !== 'the');
  if (!words.length) return full;
  const first = words[0];
  if (words.length >= 2) {
    const last = words[words.length - 1];
    const short = `${first} ${last[0].toUpperCase()}.`;
    if (short.length <= max) return short;
  }
  if (first.length <= max) return first;
  // One very long word: keep it whole. The chip scrolls it when it is wider than the box.
  return full;
}

function labelFor(key, fallback) {
  return NICKNAMES[key] || fallback;
}

export function opChipName(op, displayName) {
  const full = String(displayName || op?.nameEn || op?.name || op?.nameZh || op?.id || '').trim().replace(/\s+/g, ' ');
  const key = full.toLowerCase();
  if (NICKNAMES[key]) return NICKNAMES[key];
  const id = String(op?.id || '');
  const m = /(\d+)$/.exec(id);
  const n = m ? Number(m[1]) : 0;
  if (n >= 2 && !NOT_ALTER.has(id)) {
    // The base name: text before " the ", or the first word for names like "Kal'tsit Esperanta".
    const base = full.includes(' the ') ? full.split(' the ')[0].trim() : full.split(' ')[0];
    const baseKey = base.toLowerCase();
    if (base) {
      // Count how many operators carry this base name, not counting this operator itself.
      let count = 1;
      if (nameCounts) count = (nameCounts.get(baseKey) || 0) - (key === baseKey ? 1 : 0);
      if (count > 0) return `${labelFor(baseKey, base)} ${n}`;
      // Alters like "Violet Mizutsune Orchid" keep the original operator's name at the end.
      const original = originalNameIn(key);
      if (original) return `${labelFor(original, nameDisplay.get(original))} ${n}`;
      // No "X 1" exists: drop the number (Vina Victoria -> Vina).
      return labelFor(baseKey, base);
    }
  }
  return chipName(full);
}
