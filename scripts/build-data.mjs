#!/usr/bin/env node
// Build the trimmed, offline stage-planning data set.
// Base data: Kengxxiao/ArknightsGameData (zh_CN). English labels are optional
// overlays from ArknightsAssets/ArknightsGamedata (global en). IDs are never translated.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, '.cache', 'raw');
const LEVEL_CACHE = path.join(RAW, 'levels');
const OUT = path.join(ROOT, 'data');
const REFRESH = process.argv.includes('--refresh');

const Z = 'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata';
const EN = 'https://raw.githubusercontent.com/ArknightsAssets/ArknightsGamedata/master/en/gamedata';
const GH = 'https://api.github.com/repos/Kengxxiao/ArknightsGameData';
const SOURCES = {
  base: 'Kengxxiao/ArknightsGameData (zh_CN/gamedata)',
  english: 'ArknightsAssets/ArknightsGamedata (global en/gamedata) - optional global names, when present',
  baseUrl: Z,
  englishUrl: EN,
};

const CLASS_LABELS = {
  WARRIOR: 'Guard', SNIPER: 'Sniper', TANK: 'Defender', MEDIC: 'Medic',
  SUPPORT: 'Supporter', CASTER: 'Caster', SPECIAL: 'Specialist', PIONEER: 'Vanguard',
};

const CATEGORIES = [
  { id: 'main', name: 'Main story' },
  { id: 'events', name: 'Events & side stories' },
  { id: 'daily', name: 'Supplies & chips' },
  { id: 'annihilation', name: 'Annihilation' },
  { id: 'training', name: 'Training' },
  { id: 'sss', name: 'Stationary Security Service' },
  { id: 'is', name: 'Integrated Strategies' },
  { id: 'ra', name: 'Reclamation Algorithm' },
  { id: 'other', name: 'Special modes & archive' },
];
const CATEGORY_ORDER = Object.fromEntries(CATEGORIES.map((c, i) => [c.id, i]));

// Integrated Strategies: theme names in the CN table are Chinese only. The
// number and English names below are labels from the official theme names.
const IS_TOPICS = {
  rogue_0: { n: 1, en: "Ceobe's Fungimist", zh: '刻俄柏的灰蕈迷境', start: 1598328000 },
  rogue_1: { n: 2, en: 'Phantom & Crimson Solitaire', zh: '傀影与猩红孤钻', start: 1641369600 },
  rogue_2: { n: 3, en: 'Mizuki & Caerula Arbor', zh: '水月与深蓝之树', start: 1664251200 },
  rogue_3: { n: 4, en: "Expeditioner's Joklumarkar", zh: '探索者的银凇止境', start: 1689235200 },
  rogue_4: { n: 5, en: "Sarkaz's Furnaceside Fables", zh: '萨卡兹的无终奇语', start: 1721116800 },
  rogue_5: { n: 6, en: "Sui's Garden of Grotesqueries", zh: '岁的界园志异', start: 1752566400 },
  rogue_6: { n: 7, en: 'The Black Flow of the Drowning Seekers', zh: '沉沦者的黑流树海', start: 1784275200 },
};
const IS_BY_FOLDER = { ro1: 'rogue_1', ro2: 'rogue_2', ro3: 'rogue_3', ro4: 'rogue_4', ro5: 'rogue_5', ro6: 'rogue_6' };
const WEEKLY_INFO = {
  weekly_9: { order: 0, tag: 'CE' }, weekly_7: { order: 1, tag: 'LS' }, weekly_6: { order: 2, tag: 'CA' },
  weekly_8: { order: 3, tag: 'SK' }, weekly_5: { order: 4, tag: 'AP' }, weekly_1: { order: 5, tag: 'PR-A' },
  weekly_2: { order: 6, tag: 'PR-B' }, weekly_3: { order: 7, tag: 'PR-C' }, weekly_4: { order: 8, tag: 'PR-D' },
};

// Deployable blockers that some stages give the player as token cards. Each one
// takes a ground tile and counts toward the deploy limit, like an operator.
const BLOCKER_TOKENS = {
  trap_001_crate: 'Roadblock',
  trap_163_foolcrate: 'Roadblock',
  trap_405_xbroadblock: 'Urban Style Barrier',
  trap_120_rdblock: 'Shabby Fence',
  trap_208_mufrst: 'Concrete Roadblock',
  trap_1105_accrate: 'Barricade',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 2) => { const p = 10 ** d; return Math.round((n + Number.EPSILON) * p) / p; };
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

async function exists(file) {
  try { const st = await fs.stat(file); return st.isFile() && st.size > 32; } catch { return false; }
}

async function fetchText(url, { headers = {} } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      if (attempt === 2) throw err;
      await sleep(400 * (attempt + 1));
    }
  }
  return null;
}

async function fetchJsonCached(url, file, { required = true, headers = {} } = {}) {
  if (!REFRESH && await exists(file)) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* re-download */ }
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const data = JSON.parse(text);
      await fs.writeFile(file, text);
      return data;
    } catch (err) {
      if (attempt === 2) {
        if (required) throw new Error(`Could not fetch ${url}: ${err.message}`);
        return null;
      }
      await sleep(400 * (attempt + 1));
    }
  }
  return null;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function cleanText(value) {
  if (value == null) return '';
  let s = typeof value === 'string' ? value : '';
  s = s.replace(/<[^>]*>/g, '').replace(/\\n/g, '\n').replace(/\r/g, '');
  return s.replace(/\u00a0/g, ' ').trim();
}

function definedValue(v, fallback = 0) {
  if (v == null) return fallback;
  if (typeof v === 'object' && 'm_value' in v) return v.m_defined ? v.m_value : fallback;
  return v;
}

function prettify(id = '') {
  return String(id)
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const slugId = (v) => String(v ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'stage';
const dateLabel = (ts) => (ts ? new Date(ts * 1000).toISOString().slice(0, 7) : '');
const hasCjk = (s) => /[\u3400-\u9fff]/.test(String(s || ''));
// A global name is usable only when it is non-empty, has Latin letters and no CJK.
// Some global sandbox entries still ship Chinese names; those stay as the CN fallback.
const englishName = (v) => {
  // Angle brackets are literal in some global stage titles, such as <Collected Anecdotes>.
  // cleanText strips HTML-like tags, so keep a plain <...> wrapper intact here.
  let n = typeof v === 'string' ? v.trim() : '';
  n = /^<[^<>]+>$/.test(n) ? n.replace(/\u00a0/g, ' ') : cleanText(n);
  return n && !hasCjk(n) && /[A-Za-z]/.test(n) ? n : null;
};
const normLevelKey = (p) => String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^gamedata\//i, '').replace(/\.json$/i, '').toLowerCase();

function basenameOf(key) {
  return String(key || '').split('/').pop().replace(/\.json$/i, '');
}

function fileSuffix(key, ...prefixes) {
  let base = basenameOf(key).replace(/^level_/i, '');
  for (const p of prefixes.filter(Boolean)) {
    const re = new RegExp(`^${String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[_-]?`, 'i');
    if (re.test(base)) { base = base.replace(re, ''); break; }
  }
  return base.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || base;
}

function variantTag(key, baseKey) {
  const name = basenameOf(key);
  const baseName = baseKey ? basenameOf(baseKey) : '';
  let tail = baseName && name.toLowerCase().startsWith(baseName.toLowerCase()) ? name.slice(baseName.length) : '';
  if (!tail) tail = name.split('_').slice(-1)[0];
  return tail.replace(/^[_\-]+/, '') || 'variant';
}

// ---------------------------------------------------------------------------
// Routes and tiles
// ---------------------------------------------------------------------------

function makeTile(t) {
  // Older event files store these as numbers: buildable 0-3 = NONE/MELEE/RANGED/ALL,
  // passable 0-3 = NONE/WALK/FLY/ALL. Newer files use the enum strings.
  const rawBuild = t.buildableType;
  const rawPass = t.passableMask;
  const numOrNull = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)) ? Number(v) : null);
  const BUILD_ENUM = ['NONE', 'MELEE', 'RANGED', 'ALL'];
  const PASS_ENUM = ['NONE', 'WALK', 'FLY_ONLY', 'ALL'];
  const bNum = numOrNull(rawBuild), pNum = numOrNull(rawPass);
  const buildable = bNum != null ? (BUILD_ENUM[bNum] || 'NONE') : String(rawBuild || 'NONE');
  const pass = pNum != null ? (PASS_ENUM[pNum] || 'NONE') : String(rawPass || 'NONE');
  const height = t.heightType === 'HIGHLAND' || numOrNull(t.heightType) === 1 ? 1 : 0;

  const key = t.tileKey || 'tile_forbidden';
  const walk = !['tile_forbidden', 'tile_wall', 'tile_fence', 'tile_hole'].includes(key)
    && (pass === 'ALL' || pass.includes('WALK'));
  const fly = key !== 'tile_forbidden' && (pass === 'ALL' || pass.includes('FLY'));
  const build = buildable === 'ALL' ? 'all' : buildable === 'MELEE' ? 'melee' : buildable === 'RANGED' ? 'ranged' : 'none';
  let kind = 'blocked';
  let special = null;
  if (key === 'tile_hole' || /hole/i.test(key)) { kind = 'hole'; special = 'hole'; }
  else if (/heal/i.test(key)) { kind = 'heal'; special = 'healing'; }
  else if (/start/i.test(key)) { kind = 'spawn'; special = 'spawn'; }
  else if (key === 'tile_end' || /(^|_)end$/i.test(key)) { kind = 'goal'; special = 'goal'; }
  else if (/tel/i.test(key)) { kind = 'teleport'; special = 'teleport'; }
  else if (/forbidden/i.test(key)) kind = 'blocked';
  else if (build === 'melee') kind = 'ground';
  else if (build === 'ranged') kind = 'high';
  else if (build === 'all') kind = 'flex';
  else if (['tile_wall', 'tile_fence'].includes(key)) kind = 'wall';
  else if (walk) kind = 'path';
  const out = { key, kind, build, height, walk, fly };
  if (special) out.special = special;
  return out;
}

function findPath(start, goal, grid, w, h, fly) {
  const [sr, sc] = start, [gr, gc] = goal;
  if (sr === gr && sc === gc) return [start];
  const ok = (r, c) => r >= 0 && c >= 0 && r < h && c < w && grid[r * w + c] && (fly ? grid[r * w + c].fly : grid[r * w + c].walk);
  if (!ok(sr, sc) || !ok(gr, gc)) return null;
  const dirs = fly
    ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const hFn = fly ? (r, c) => Math.hypot(gr - r, gc - c) : (r, c) => Math.abs(gr - r) + Math.abs(gc - c);
  const startKey = sr * w + sc, goalKey = gr * w + gc;
  const gScore = new Map([[startKey, 0]]);
  const came = new Map();
  const open = [{ r: sr, c: sc, f: hFn(sr, sc) }];
  const closed = new Set();
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
    const cur = open.splice(bi, 1)[0];
    const ck = cur.r * w + cur.c;
    if (closed.has(ck)) continue;
    closed.add(ck);
    if (ck === goalKey) {
      const out = [];
      let k = goalKey;
      while (k !== undefined) { out.push([Math.floor(k / w), k % w]); k = came.get(k); }
      return out.reverse();
    }
    for (const [dr, dc] of dirs) {
      const nr = cur.r + dr, nc = cur.c + dc;
      if (!ok(nr, nc)) continue;
      if (dr && dc) { // do not cut through blocked corners when flying diagonally
        const a = ok(cur.r + dr, cur.c), b = ok(cur.r, cur.c + dc);
        if (!a || !b) continue;
      }
      const nk = nr * w + nc;
      if (closed.has(nk)) continue;
      const step = dr && dc ? Math.SQRT2 : 1;
      const ng = (gScore.get(ck) ?? Infinity) + step;
      if (ng < (gScore.get(nk) ?? Infinity)) {
        gScore.set(nk, ng);
        came.set(nk, ck);
        open.push({ r: nr, c: nc, f: ng + hFn(nr, nc) });
      }
    }
  }
  return null;
}

function lineFallback(a, b) {
  const out = [a];
  let [r, c] = a;
  let guard = 0;
  while ((r !== b[0] || c !== b[1]) && guard++ < 100) {
    if (r !== b[0]) r += Math.sign(b[0] - r);
    else if (c !== b[1]) c += Math.sign(b[1] - c);
    out.push([r, c]);
  }
  return out;
}

function posOf(p) {
  return p && Number.isFinite(p.row) && Number.isFinite(p.col) ? [p.row, p.col] : null;
}

function buildRoute(route, grid, w, h) {
  const start = posOf(route.startPosition), goal = posOf(route.endPosition);
  if (!start || !goal) return null;
  const fly = String(route.motionMode || '').toUpperCase() === 'FLY';
  let path = [start];
  const waits = [];
  let approx = false;
  let cur = start;

  const appendMove = (target) => {
    if (!target || (cur[0] === target[0] && cur[1] === target[1])) return;
    let seg = findPath(cur, target, grid, w, h, fly);
    if (!seg) { seg = lineFallback(cur, target); approx = true; }
    path.push(...seg.slice(1));
    cur = target;
  };

  for (const cp of route.checkpoints || []) {
    const type = String(cp.type || '').toUpperCase();
    const target = posOf(cp.position);
    if (type === 'WAIT_FOR_SECONDS') {
      const seconds = Number(cp.time) || 0;
      if (seconds > 0) waits.push({ at: path.length - 1, seconds });
    } else if (type === 'MOVE' && target) {
      appendMove(target);
    } else if (type === 'APPEAR_AT_POS' && target) {
      if (target[0] !== cur[0] || target[1] !== cur[1]) { path.push(target); cur = target; }
    }
  }
  appendMove(goal);
  // Drop duplicate consecutive points.
  path = path.filter((p, i) => i === 0 || p[0] !== path[i - 1][0] || p[1] !== path[i - 1][1]);
  return { path, waits, approx, motion: fly ? 'FLY' : 'WALK', spawn: start, goal };
}

function extractTileGrid(level, w, h) {
  const map = level.mapData?.map || [];
  const flat = new Array(w * h);
  const rawTiles = level.mapData?.tiles || [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const idx = map[r]?.[c];
      flat[r * w + c] = makeTile(rawTiles[idx] || { tileKey: 'tile_forbidden' });
    }
  }
  return flat;
}

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

function maxLevelStats(phase) {
  const frames = phase?.attributesKeyFrames || [];
  const last = frames[frames.length - 1]?.data || {};
  const f = (k) => Number(last[k]) || 0;
  return {
    hp: Math.round(f('maxHp')), atk: Math.round(f('atk')), def: Math.round(f('def')), res: Math.round(f('magicResistance')),
    block: Math.round(f('blockCnt')), interval: round(f('baseAttackTime'), 2), dp: Math.round(f('cost')),
    redeploy: Math.round(f('respawnTime')), attackSpeed: Math.round(f('attackSpeed')),
  };
}

function blackboardMap(level) {
  const out = {};
  for (const b of level?.blackboard || []) {
    const v = Number(b.value);
    if (b.key && Number.isFinite(v)) out[b.key] = v;
  }
  return out;
}

function fillSkillText(text, bb) {
  const lowerKeys = new Map(Object.keys(bb).map((k) => [k.toLowerCase(), k]));
  return cleanText(text).replace(/\{(-?)([A-Za-z0-9_@.\-]+)(?::([^}]+))?\}/g, (match, sign, key, fmt) => {
    if (!key) return match;
    let v = bb[key];
    if (v === undefined) v = bb[key.toLowerCase()];
    if (v === undefined && key.startsWith('attack@')) v = bb[key.slice(7)];
    if (v === undefined) {
      const realKey = lowerKeys.get(key.toLowerCase());
      if (realKey !== undefined) v = bb[realKey];
    }
    if (v === undefined) return match;
    if (sign === '-') v = -v;
    if (fmt && fmt.includes('%')) return `${round(v * 100, 1)}%`;
    return `${round(v, 2)}`;
  });
}

function skillStats(base, bb) {
  const pick = (...keys) => { for (const k of keys) if (Number.isFinite(bb[k])) return bb[k]; return 0; };
  const scale = pick('attack@atk_scale', 'atk_scale', 'attack@atk_scale_s2', 'attack@atk_scale_s3');
  const hits = Math.max(1, Math.round(pick('attack@times', 'times') || 1));
  const targets = Math.round(pick('attack@max_target', 'max_target') || 0);
  return {
    hp: Math.round(base.hp * (1 + pick('max_hp', 'hp'))),
    atk: Math.round(base.atk * (1 + pick('atk'))),
    def: Math.round(base.def * (1 + pick('def'))),
    res: Math.round(Math.max(0, base.res + pick('magic_resistance'))),
    block: Math.max(0, base.block + Math.round(pick('block_cnt'))),
    interval: round(Math.max(0.2, base.interval + pick('base_attack_time')), 2),
    attackScale: round(scale || 1, 2),
    hits,
    targets,
    dpsIndex: Math.round(Math.round(base.atk * (1 + pick('atk'))) * (scale || 1) * hits / Math.max(0.2, base.interval + pick('base_attack_time'))),
  };
}

function buildOperator(id, ch, enCh, skillTable, enSkillTable) {
  const phases = (ch.phases || []).map((p, idx) => ({
    elite: idx, maxLevel: p.maxLevel || 0, rangeId: p.rangeId || '1-1', stats: maxLevelStats(p),
  }));
  if (!phases.length) return null;
  const top = phases[phases.length - 1];
  const base = top.stats;
  const skills = [];
  for (const s of ch.skills || []) {
    const sv = skillTable?.[s.skillId];
    if (!sv?.levels?.length) continue;
    const lv = sv.levels[sv.levels.length - 1];
    const es = enSkillTable?.[s.skillId]?.levels;
    const elv = es?.[es.length - 1];
    const bb = blackboardMap(lv);
    skills.push({
      id: s.skillId,
      name: cleanText(elv?.name || lv.name) || skillIdLabel(s.skillId),
      nameZh: cleanText(lv.name), nameEn: cleanText(elv?.name) || null,
      description: fillSkillText(elv?.description || lv.description, bb),
      descriptionZh: fillSkillText(lv.description, bb),
      skillType: lv.skillType || 'MANUAL',
      durationType: lv.durationType || 'NONE',
      duration: Number(lv.duration) || 0,
      spType: lv.spData?.spType || null,
      spCost: Number(lv.spData?.spCost) || 0,
      initSp: Number(lv.spData?.initSp) || 0,
      rangeId: lv.rangeId || null,
      stats: skillStats(base, bb),
      blackboard: bb,
      afk: lv.skillType === 'AUTO' || lv.skillType === 'PASSIVE',
      levelLabel: es?.length ? 'M3' : 'Max',
    });
  }
  const passive = skills.find((s) => s.skillType === 'PASSIVE');
  const autos = skills.filter((s) => s.skillType === 'AUTO');
  const auto = autos[autos.length - 1];
  let afk;
  if (passive) afk = { score: 100, label: 'Fully passive', skillId: passive.id, reason: `Skill "${passive.name}" is always active. No taps needed.` };
  else if (auto) afk = { score: 88, label: 'Auto skill', skillId: auto.id, reason: `Skill "${auto.name}" auto-triggers. No taps needed.` };
  else if (skills.length) afk = { score: 42, label: 'Needs taps', skillId: skills[0].id, reason: 'All skills need manual taps. This plan works best if you time one.' };
  else afk = { score: 72, label: 'No skill', skillId: null, reason: 'No active skill. Pure stats and trait.' };

  const profession = ch.profession || 'SPECIAL';
  const subclass = ch.subProfessionId || 'unknown';
  const heals = profession === 'MEDIC' || ['bard'].includes(subclass);
  const block = base.block;
  // Automatic flags only use rules that are safe across the whole roster.
  // Ranged block values in the raw table are not reliable enough to flag by themselves;
  // curated notes in community/curation.json carry class outliers such as Pramanix the Prerita.
  const outliers = [];
  if (profession === 'MEDIC' && base.atk >= 550) outliers.push('High ATK for a Medic. Some of the kit may add damage or summons.');
  if (profession === 'PIONEER' && block === 0) outliers.push('Vanguard that cannot block. It is a support or DP unit, not a lane holder.');
  if ((ch.tagList || []).includes('SUMMON')) outliers.push('Uses summons. Placements for the base unit do not include summon tiles.');

  const nameZh = cleanText(ch.name) || id;
  const nameEn = cleanText(enCh?.name) || null;
  const allRanges = new Set(phases.map((p) => p.rangeId));
  for (const s of skills) if (s.rangeId) allRanges.add(s.rangeId);

  return {
    operator: {
      id, name: nameEn || nameZh, nameEn, nameZh, rarity: Number(ch.rarity) || 0,
      profession, className: CLASS_LABELS[profession] || prettify(profession),
      subclass, subclassName: prettify(subclass), position: ch.position || 'MELEE',
      block, heals, tags: ch.tagList || [],
      description: cleanText(enCh?.description || ch.description) || null,
      ranges: { E2: top.rangeId, E0: phases[0].rangeId, E1: (phases[1] || top).rangeId },
      stats: base, phases, skills, afk, outliers, rangeIds: [...allRanges],
      hasEnglish: Boolean(nameEn),
      search: [id, nameZh, nameEn, profession, subclass, ...(ch.tagList || [])].filter(Boolean).join(' ').toLowerCase(),
    },
    rangeIds: [...allRanges],
  };
}

function skillIdLabel(id) {
  const m = /^skchr_.+_(\d+)$/.exec(id || '');
  return m ? `Skill ${m[1]}` : 'Skill';
}

// ---------------------------------------------------------------------------
// Enemies
// ---------------------------------------------------------------------------

function enemyTraits(id, name, desc, d, tags) {
  const corpus = `${name || ''} ${desc || ''} ${(tags || []).join(' ')} ${id}`.toLowerCase();
  const motion = String(d.motion || 'WALK').toUpperCase();
  const applyWay = String(d.applyWay || 'MELEE').toUpperCase();
  const hp = Number(d.maxHp) || 0, atk = Number(d.atk) || 0, def = Number(d.def) || 0;
  const speed = Number(d.moveSpeed) || 0, rangeRadius = Number(d.rangeRadius) || 0;
  const traits = [];
  if (motion === 'FLY') traits.push('flying');
  if (applyWay === 'RANGED' || rangeRadius >= 1.5) traits.push('ranged');
  if (/invisib|stealth|camouflage|隐匿|无法被.*攻击|不可被.*攻击/.test(corpus)) traits.push('stealth');
  if (hp >= 5000 || def >= 600) traits.push('tanky');
  if (def >= 500) traits.push('armored');
  if (speed >= 1.15) traits.push('fast');
  if (/boss|领袖|首领/.test(corpus) || hp >= 25000 || (Number(d.lifePointReduce) || 1) >= 2) traits.push('boss');
  if (/heal|regen|恢复|治疗/.test(corpus)) traits.push('heals');
  return { traits, hp, atk, def, speed, rangeRadius, motion, applyWay };
}

function enemyWeight(traits, attrs, lifePointReduce) {
  let w = 1;
  const reasons = [];
  for (const [t, add, why] of [
    ['boss', 2.0, 'boss'], ['tanky', 0.7, 'takes time to kill'], ['ranged', 0.5, 'can hit your back line'],
    ['flying', 0.3, 'cannot be blocked'], ['stealth', 0.3, 'hard to target'], ['fast', 0.2, 'reaches the goal quickly'],
  ]) {
    if (traits.includes(t)) { w += add; reasons.push(why); }
  }
  if (lifePointReduce > 1) { w += 0.4 * (lifePointReduce - 1); reasons.push(`costs ${lifePointReduce} life points`); }
  return { weight: round(clamp(w, 1, 5)), reasons };
}

function buildEnemy(id, level, zhDb, enDb) {
  const zhList = zhDb?.[id] || [];
  const enList = enDb?.[id] || [];
  const zEntry = zhList.find((x) => x.level === level) || zhList[0];
  const eEntry = enList.find((x) => x.level === level) || enList[0];
  if (!zEntry?.enemyData) return null;
  const z = zEntry.enemyData, e = eEntry?.enemyData || {};
  const za = z.attributes || {}, ea = e.attributes || {};
  const pick = (key, fb = 0) => Number(definedValue(za[key], Number(definedValue(ea[key], fb)))) || 0;
  const text = (field) => {
    const zv = definedValue(z[field], null), ev = definedValue(e[field], null);
    return { zh: cleanText(zv), en: cleanText(ev) };
  };
  const name = text('name'), desc = text('description');
  const applyWay = String(definedValue(e.applyWay, definedValue(z.applyWay, 'MELEE')) || 'MELEE').toUpperCase();
  const motion = String(definedValue(z.motion, definedValue(e.motion, 'WALK')) || 'WALK').toUpperCase();
  const zTags = definedValue(z.enemyTags, null) || [], eTags = definedValue(e.enemyTags, null) || [];
  const tags = [...new Set([...(Array.isArray(zTags) ? zTags : []), ...(Array.isArray(eTags) ? eTags : [])])];
  const stats = {
    hp: Math.round(pick('maxHp')), atk: Math.round(pick('atk')), def: Math.round(pick('def')), res: Math.round(pick('magicResistance')),
    speed: round(pick('moveSpeed'), 2), interval: round(pick('baseAttackTime'), 2), attackSpeed: Math.round(pick('attackSpeed')),
    rangeRadius: round(pick('rangeRadius'), 2), block: Math.round(pick('blockCnt')), lifePointReduce: Math.round(pick('lifePointReduce', 1) || 1),
    mass: Math.round(pick('massLevel')),
  };
  const useName = name.en || name.zh || id;
  const useDesc = desc.en || desc.zh || '';
  const tr = enemyTraits(id, useName, useDesc, { maxHp: stats.hp, atk: stats.atk, def: stats.def, moveSpeed: stats.speed, rangeRadius: stats.rangeRadius, motion, applyWay, lifePointReduce: stats.lifePointReduce }, tags);
  const wt = enemyWeight(tr.traits, stats, stats.lifePointReduce);
  return {
    id, name: useName, nameEn: name.en || null, nameZh: name.zh || null,
    description: useDesc || null, english: Boolean(name.en),
    hp: stats.hp, atk: stats.atk, def: stats.def, res: stats.res, speed: stats.speed, interval: stats.interval,
    rangeRadius: stats.rangeRadius, lifePointReduce: stats.lifePointReduce, attackWay: applyWay, motion,
    reach: tr.traits.includes('ranged') ? Math.max(1.5, stats.rangeRadius || 1.5) : 0,
    tags, traits: tr.traits, weight: wt.weight, weightReasons: wt.reasons,
  };
}

// ---------------------------------------------------------------------------
// Stage catalog: map every level file to a group and a display name
// ---------------------------------------------------------------------------

const treePathToKey = (p) => String(p).toLowerCase().replace(/^gamedata\/levels\//, '');

function compareStageCodes(a, b) {
  const ma = /^([A-Z]*)(\d+)-(\d+)$/.exec(a.sortCode || '');
  const mb = /^([A-Z]*)(\d+)-(\d+)$/.exec(b.sortCode || '');
  if (ma && mb) {
    const order = { '': 0, S: 1, R: 2, M: 3, JT: 4, H: 5, TR: 6 };
    const ka = [Number(ma[2]), order[ma[1]] ?? 7, Number(ma[3])];
    const kb = [Number(mb[2]), order[mb[1]] ?? 7, Number(mb[3])];
    for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
  } else if (ma || mb) {
    return ma ? -1 : 1;
  }
  const ta = String(a.sortCode || '').split(/[-_ ]+/).filter(Boolean);
  const tb = String(b.sortCode || '').split(/[-_ ]+/).filter(Boolean);
  const tok = (t) => {
    if (/^\d+$/.test(t)) return [0, Number(t), ''];
    const u = t.toUpperCase();
    const rank = { EX: 1, S: 2, MO: 3, ST: 4, TR: 5, SP: 6 }[u];
    return [rank ?? 2, 0, u];
  };
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
    const x = tok(ta[i]), y = tok(tb[i]);
    if (x[0] !== y[0]) return x[0] - y[0];
    if (x[1] !== y[1]) return x[1] - y[1];
    if (x[2] !== y[2]) return x[2].localeCompare(y[2]);
  }
  if (ta.length !== tb.length) return ta.length - tb.length;
  return (a.tie ?? 0) - (b.tie ?? 0);
}

function buildCatalog(tables, treePaths) {
  const { zhStage, zhZone, zhActivity, zhRogue, zhSandbox, zhSandboxPerm, zhClimb, enStages } = tables;
  const zones = zhZone?.zones || {};
  const basicInfo = zhActivity?.basicInfo || {};
  const zoneToActivity = zhActivity?.zoneToActivity || {};
  const groups = new Map();
  const stages = new Map();
  let seq = 0;

  const fileKeys = new Set();
  const treeByKey = new Map();
  if (Array.isArray(treePaths)) {
    for (const p of treePaths) { const k = treePathToKey(p); fileKeys.add(k); treeByKey.set(k, p); }
  } else {
    const addLid = (lid) => {
      if (!lid) return;
      fileKeys.add(String(lid).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() + '.json');
    };
    for (const v of Object.values(zhStage?.stages || {})) addLid(v.levelId);
    for (const d of Object.values(zhRogue?.details || {})) {
      for (const s of Object.values(d.stages || {})) {
        addLid(s.levelId);
        let lr = s.levelReplaceIds;
        if (typeof lr === 'string') { try { lr = JSON.parse(lr); } catch { lr = []; } }
        for (const x of lr || []) addLid(x);
      }
    }
    for (const s of Object.values(zhSandbox?.sandboxActTables?.act1sandbox?.stageDatas || {})) addLid(s.levelId);
    for (const s of Object.values(zhSandboxPerm?.detail?.SANDBOX_V2?.sandbox_1?.stageData || {})) addLid(s.levelId);
    for (const s of Object.values(zhSandboxPerm?.detail?.SANDBOX_V3?.sandbox_2?.subStageData || {})) addLid(s.levelId);
  }

  const keyForLevelId = (lid) => {
    if (!lid) return null;
    const k = String(lid).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() + '.json';
    return fileKeys.has(k) ? k : null;
  };

  function ensureGroup(g) {
    if (!groups.has(g.id)) groups.set(g.id, { categoryName: CATEGORIES.find((c) => c.id === g.category)?.name || g.category, hasEnglish: true, chapter: null, nameZh: null, startTime: null, ...g });
    return groups.get(g.id);
  }

  function put(key, info, priority) {
    if (!key || !info) return;
    const prev = stages.get(key);
    if (prev && prev.priority <= priority) return;
    stages.set(key, { ...info, key, priority, tie: seq++, sortCode: info.sortCode || info.code || info.nameZh || info.id });
  }

  // --- Group helpers ---
  const mainGroup = (chapter, zoneId, fallbackTitle = '') => {
    const title = cleanText(zones[`main_${chapter}`]?.zoneNameSecond) || cleanText(fallbackTitle) || '';
    return ensureGroup({
      id: `main:${chapter}`, name: `Chapter ${chapter}${title ? ` · ${title}` : ''}`, nameZh: title || null,
      category: 'main', sortA: chapter, sortB: 0, chapter, hasEnglish: false,
    });
  };
  const chapterFromCode = (code) => { const m = /^[A-Z]*(\d+)-/.exec(String(code || '')); return m ? Number(m[1]) : null; };
  const chapterFromZone = (zid) => { const m = /^main_(\d+)$/.exec(String(zid || '')); return m ? Number(m[1]) : null; };

  const dailyGroup = (zid) => {
    const info = WEEKLY_INFO[zid] || { order: 50, tag: '' };
    const nameZh = cleanText(zones[zid]?.zoneNameSecond) || 'Supplies';
    return ensureGroup({
      id: `daily:${zid}`, name: `Supplies${info.tag ? ` · ${info.tag}` : ''} · ${nameZh}`, nameZh,
      category: 'daily', sortA: info.order, sortB: 0, hasEnglish: false,
    });
  };
  const annihilationGroup = () => ensureGroup({
    id: 'annihilation', name: 'Annihilation · 剿灭作战', nameZh: '剿灭作战', nameEn: 'Annihilation', category: 'annihilation', sortA: 0, sortB: 0,
  });
  const trainingGroup = () => ensureGroup({
    id: 'training', name: 'Training · 训练场', nameZh: '训练场', nameEn: 'Training', category: 'training', sortA: 0, sortB: 0,
  });

  const climbByStage = {};
  for (const tower of Object.values(zhClimb?.towers || {})) {
    for (const sid of tower.levels || []) climbByStage[sid] = { id: tower.id, name: cleanText(tower.name), sortId: Number(tower.sortId) || 900 };
  }
  const sssGroup = (tower, zid) => {
    if (tower) {
      const nameZh = tower.name || tower.id;
      return ensureGroup({
        id: `sss:${tower.id}`, name: `SSS · ${nameZh}`, nameZh, category: 'sss', sortA: tower.sortId, sortB: 0, hasEnglish: false,
      });
    }
    const nameZh = cleanText(zones[zid]?.zoneNameSecond) || 'Extra';
    return ensureGroup({ id: `sss:zone:${zid || 'extra'}`, name: `SSS · ${nameZh}`, nameZh, category: 'sss', sortA: 900, sortB: zid || '', hasEnglish: false });
  };

  const eventGroup = (zid, sidHint = '') => {
    let aid = zoneToActivity[zid] || String(zid || '').replace(/_zone\d+$/i, '');
    // A rerun can point the old zone at the rerun activity. When the stage id
    // still belongs to the original run (act25side_01), group it under the
    // original release so the date and name stay correct.
    if (sidHint) {
      const m = /^((?:act|guide)[a-z0-9]*?)_/i.exec(sidHint);
      const sidAid = m?.[1];
      if (sidAid && basicInfo[sidAid] && /sre$/i.test(aid) && !/sre$/i.test(sidAid)) aid = sidAid;
    }
    const b = basicInfo[aid] || {};
    const start = Number(b.startTime) || 0;
    const nameZh = cleanText(b.name) || cleanText(zones[zid]?.zoneNameSecond) || prettify(aid || zid);
    return ensureGroup({
      id: `event:${aid || zid}`, name: `${start ? `${dateLabel(start)} · ` : ''}${nameZh}`, nameZh,
      category: 'events', sortA: start || 0, sortB: 0, startTime: start || null, hasEnglish: false,
    });
  };

  const isGroup = (topic) => {
    const cfg = IS_TOPICS[topic];
    const topicInfo = zhRogue?.topics?.[topic] || {};
    const nameZh = cleanText(topicInfo.name) || cfg.zh;
    const start = topic === 'rogue_0'
      ? (Number(basicInfo.act12d6?.startTime) || cfg.start)
      : (Number(topicInfo.startTime) || cfg.start);
    return ensureGroup({
      id: `is:${topic}`, name: `IS ${cfg.n} · ${cfg.en || nameZh}`, nameEn: cfg.en || null, nameZh, category: 'is',
      sortA: start, sortB: cfg.n, startTime: start, hasEnglish: Boolean(cfg.en),
    });
  };

  const sandboxPerm = zhSandboxPerm?.basicInfo || {};
  const raTopic = (id, fallbackName, startFallback) => {
    const g = ensureGroup({
      id: `ra:${id}`, name: fallbackName, nameZh: fallbackName.replace(/^RA(?: \d+)? · /, ''),
      category: 'ra', sortA: 0, sortB: id, startTime: startFallback, hasEnglish: false,
    });
    return g;
  };
  const ra0Name = cleanText(basicInfo.act1sandbox?.name) || '生息演算：沙中之火';
  const ra0 = raTopic(0, `RA · ${ra0Name}`, Number(basicInfo.act1sandbox?.startTime) || 1674979200);
  const ra1Name = cleanText(sandboxPerm.sandbox_1?.topicName) || '沙洲遗闻';
  const ra1 = raTopic(1, `RA 1 · ${ra1Name}`, Number(sandboxPerm.sandbox_1?.topicStartTime) || 1706929200);
  const ra2Name = cleanText(sandboxPerm.sandbox_2?.topicName) || '重启锚点';
  const ra2 = raTopic(2, `RA 2 · ${ra2Name}`, Number(sandboxPerm.sandbox_2?.topicStartTime) || 1778832000);

  const otherActivityGroup = (actId) => {
    const b = basicInfo[actId];
    if (b?.name) {
      const start = Number(b.startTime) || 0;
      const nameZh = cleanText(b.name);
      return ensureGroup({
        id: `other:act:${actId}`, name: `${start ? `${dateLabel(start)} · ` : ''}${nameZh}`, nameZh,
        category: 'other', sortA: start || 9e15, sortB: 0, startTime: start || null, hasEnglish: false,
        shortName: nameZh,
      });
    }
    const label = prettify(actId);
    return ensureGroup({ id: `other:act:${actId}`, name: `Other · ${label}`, nameZh: label, category: 'other', sortA: 9e15, sortB: 0, shortName: label });
  };
  const otherStatic = (id, name, nameZh, shortName) => ensureGroup({
    id: `other:${id}`, name, nameEn: name.split(' · ')[0], nameZh, category: 'other', sortA: 9e15, sortB: 0, hasEnglish: true, shortName,
  });

  // --- 1. Stage-table entries, one representative per level file ---
  const bestByKey = new Map();
  let tableIndex = 0;
  for (const [sid, v] of Object.entries(zhStage?.stages || {})) {
    tableIndex++;
    if (!v.levelId) continue;
    const key = keyForLevelId(v.levelId);
    if (!key) continue;
    let score = ({ NORMAL: 0, FOUR_STAR: 1, SIX_STAR: 2 }[v.difficulty] ?? 3) * 1000;
    score += ({ MAIN: 0, ACTIVITY: 1, SUB: 2, CAMPAIGN: 3, DAILY: 4, CLIMB_TOWER: 5, GUIDE: 6, SPECIAL_STORY: 7 }[v.stageType] ?? 8) * 10;
    if (/sre/i.test(sid)) score += 100; // prefer the original run over a rerun with the same map
    if (v.isStoryOnly) score += 200;
    if (!v.name) score += 5;
    const cur = bestByKey.get(key);
    if (!cur || score < cur.score || (score === cur.score && tableIndex < cur.index)) bestByKey.set(key, { sid, v, score, index: tableIndex });
  }
  for (const [key, { sid, v }] of bestByKey) {
    const zid = v.zoneId || '';
    const z = zones[zid] || {};
    const lid = String(v.levelId || '').toLowerCase();
    let g;
    if (climbByStage[sid]) g = sssGroup(climbByStage[sid], zid);
    else if (z.type === 'WEEKLY' || lid.includes('/obt/weekly/')) g = dailyGroup(zid);
    else if (z.type === 'CAMPAIGN' || lid.includes('/obt/campaign/')) g = annihilationGroup();
    else if (z.type === 'GUIDE') g = trainingGroup();
    else if (['MAINLINE', 'CLIMB_TOWER'].includes(z.type) || lid.includes('/obt/main/') || lid.includes('/obt/hard/') || lid.includes('/obt/training/')) {
      let ch = chapterFromCode(v.code);
      if (ch == null) ch = chapterFromZone(zid);
      if (ch == null) ch = z.type === 'CLIMB_TOWER' ? 0 : (Number(String(zid).replace(/^main_/, '')) || 0);
      g = ch === 0 && z.type === 'CLIMB_TOWER' ? sssGroup(null, zid) : mainGroup(ch, zid);
    } else if (['ACTIVITY', 'MAINLINE_ACTIVITY', 'MAINLINE_RETRO'].includes(z.type)) {
      // Chapters 15+ ship as mainline activity zones (act2mainss, act3mainss, ...).
      const ch = chapterFromCode(v.code);
      if ((z.type === 'MAINLINE_ACTIVITY' || z.type === 'MAINLINE_RETRO') && ch != null && ch >= 15) g = mainGroup(ch, zid, z.zoneNameSecond);
      else g = eventGroup(zid, sid);
    } else g = eventGroup(zid || `unknown:${sid}`, sid);

    const rawCode = cleanText(v.code);
    const codeOut = rawCode === '???' || z.type === 'CAMPAIGN' ? '' : rawCode;
    let nameZh = cleanText(v.name);
    if (!nameZh || /^\?+$/.test(nameZh)) nameZh = z.type === 'GUIDE' ? `Tutorial ${String(sid).replace(/\D+/g, '') || '1'}` : (codeOut || sid);
    put(key, {
      id: slugId(sid), sourceId: sid, code: codeOut, nameZh,
      nameEn: null,
      description: cleanText(v.description) || null, levelId: v.levelId || null,
      groupId: g.id, source: 'stage',
    }, 0);
  }

  // --- 2. Integrated Strategies ---
  for (const [topic, det] of Object.entries(zhRogue?.details || {})) {
    if (!IS_TOPICS[topic]) continue;
    const g = isGroup(topic);
    const best = new Map();
    for (const s of Object.values(det.stages || {})) {
      const key = keyForLevelId(s.levelId);
      if (!key) continue;
      let score = s.difficulty === 'NORMAL' ? 0 : 5;
      if (!s.name) score += 2;
      if (s.code === ' ' || !s.code) score += 1;
      const cur = best.get(key);
      if (!cur || score < cur.score) best.set(key, { s, score });
    }
    const baseNameByKey = new Map();
    for (const [key, { s }] of best) {
      const cleanName = cleanText(s.name) || cleanText(s.id);
      baseNameByKey.set(key, cleanName);
      put(key, {
        id: slugId(s.id), sourceId: s.id, baseId: s.id, code: cleanText(s.code) || '', nameZh: cleanName, nameEn: null,
        description: cleanText(s.description) || null, levelId: s.levelId || null, groupId: g.id, source: 'roguelike',
      }, 0);
    }
    for (const s of Object.values(det.stages || {})) {
      const baseKey = keyForLevelId(s.levelId);
      let lr = s.levelReplaceIds;
      if (typeof lr === 'string') { try { lr = JSON.parse(lr); } catch { lr = []; } }
      for (const x of lr || []) {
        const key = keyForLevelId(x);
        if (!key || best.has(key)) continue;
        const tag = variantTag(key, baseKey);
        const baseName = cleanText(s.name) || cleanText(s.id);
        put(key, {
          id: slugId(`${s.id}_${tag}`), sourceId: s.id, baseId: s.id, code: '', nameZh: `${baseName} · ${/^dlc/i.test(tag) ? 'DLC' : 'variant'} ${tag.replace(/^dlc/i, '')}`,
          nameEn: null, description: cleanText(s.description) || null, levelId: x, groupId: g.id, source: 'roguelike',
          sortCode: `zz-${tag}`,
        }, 1);
      }
    }
    // Any roguelike level file in this topic folder that the stage list did not name.
    for (const key of fileKeys) {
      const m = /^obt\/roguelike\/(ro\d)\//i.exec(key);
      if (!m || IS_BY_FOLDER[m[1].toLowerCase()] !== topic || stages.has(key)) continue;
      put(key, {
        id: `is_${slugId(basenameOf(key).replace(/^level_/i, ''))}`, code: '', nameZh: `IS ${IS_TOPICS[topic].n} · ${fileSuffix(key, 'level')}`,
        nameEn: null, description: null, levelId: null, groupId: g.id, source: 'roguelike', sortCode: fileSuffix(key, 'level'),
      }, 2);
    }
  }
  // IS #1 (Ceobe's Fungimist) lives in the activity folder act12d6.
  {
    const g = isGroup('rogue_0');
    for (const key of fileKeys) {
      if (!key.startsWith('activities/act12d6/') || stages.has(key)) continue;
      const suffix = fileSuffix(key, 'act12d6');
      put(key, {
        id: `is_${slugId(basenameOf(key).replace(/^level_/i, ''))}`, code: '', nameZh: `IS 1 · ${suffix}`,
        nameEn: null, description: null, levelId: null, groupId: g.id, source: 'roguelike', sortCode: suffix,
      }, 2);
    }
  }

  // --- 3. Reclamation Algorithm ---
  for (const [sid, s] of Object.entries(zhSandbox?.sandboxActTables?.act1sandbox?.stageDatas || {})) {
    const key = keyForLevelId(s.levelId);
    if (!key) continue;
    put(key, {
      id: slugId(s.stageId || sid), sourceId: s.stageId || sid, code: cleanText(s.code) || '', nameZh: cleanText(s.name) || sid, nameEn: null,
      description: cleanText(s.description) || null, levelId: s.levelId || null, groupId: ra0.id, source: 'sandbox',
    }, 0);
  }
  for (const [sid, s] of Object.entries(zhSandboxPerm?.detail?.SANDBOX_V2?.sandbox_1?.stageData || {})) {
    const key = keyForLevelId(s.levelId);
    if (!key) continue;
    put(key, {
      id: slugId(s.stageId || sid), sourceId: s.stageId || sid, code: cleanText(s.code) || '', nameZh: cleanText(s.name) || sid, nameEn: null,
      description: cleanText(s.description) || null, levelId: s.levelId || null, groupId: ra1.id, source: 'sandbox',
    }, 0);
  }
  for (const [sid, s] of Object.entries(zhSandboxPerm?.detail?.SANDBOX_V3?.sandbox_2?.subStageData || {})) {
    const key = keyForLevelId(s.levelId);
    if (!key) continue;
    const suffix = fileSuffix(key, 'sandbox2', 'sandbox_2');
    put(key, {
      id: slugId(s.subStageId || sid), sourceId: s.subStageId || sid, code: '', nameZh: `RA 2 · ${suffix}`, nameEn: null,
      description: null, levelId: s.levelId || null, groupId: ra2.id, source: 'sandbox', sortCode: suffix,
    }, 0);
  }
  for (const key of fileKeys) {
    if (stages.has(key)) continue;
    if (key.startsWith('obt/sandbox/sandbox_1/')) {
      const suffix = fileSuffix(key, 'sandbox1', 'sandbox_1');
      put(key, { id: `ra_${slugId(basenameOf(key))}`, code: '', nameZh: `RA 1 · ${suffix}`, nameEn: null, description: null, levelId: null, groupId: ra1.id, source: 'sandbox', sortCode: suffix }, 2);
    } else if (key.startsWith('obt/sandbox/sandbox_2/')) {
      const suffix = fileSuffix(key, 'sandbox2', 'sandbox_2');
      put(key, { id: `ra_${slugId(basenameOf(key))}`, code: '', nameZh: `RA 2 · ${suffix}`, nameEn: null, description: null, levelId: null, groupId: ra2.id, source: 'sandbox', sortCode: suffix }, 2);
    } else if (key.startsWith('activities/act1sandbox/')) {
      const suffix = fileSuffix(key, 'act1sandbox', 'sandbox');
      put(key, { id: `ra_${slugId(basenameOf(key))}`, code: '', nameZh: `RA · ${suffix}`, nameEn: null, description: null, levelId: null, groupId: ra0.id, source: 'sandbox', sortCode: suffix }, 2);
    }
  }

  // --- 4. Every other level file: special modes, multiplayer maps and archive maps ---
  const staticMemory = otherStatic('memory', 'Memory archive · 回忆', '回忆', 'Memory');
  const staticCrisis = otherStatic('crisis', 'Crisis Contract · 危机合约', '危机合约', 'Crisis');
  const staticRune = otherStatic('rune', 'Rune trials · 合约词条', '合约词条', 'Rune');
  for (const key of fileKeys) {
    if (stages.has(key)) continue;
    const mRog = /^obt\/roguelike\/(ro\d)\//i.exec(key);
    if (mRog) {
      const topic = IS_BY_FOLDER[mRog[1].toLowerCase()];
      if (topic) {
        const g = isGroup(topic);
        const suffix = fileSuffix(key, 'level');
        put(key, { id: `is_${slugId(basenameOf(key).replace(/^level_/i, ''))}`, code: '', nameZh: `${g.name} · ${suffix}`, nameEn: null, description: null, levelId: null, groupId: g.id, source: 'roguelike', sortCode: suffix }, 2);
        continue;
      }
    }
    let g; let suffix; let label; let id;
    if (key.startsWith('obt/memory/')) {
      g = staticMemory; suffix = fileSuffix(key, 'memory'); label = `Memory · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/crisis/')) {
      g = staticCrisis; suffix = fileSuffix(key, 'crisis_v2', 'crisis'); label = `Crisis · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/rune/') || key.startsWith('obt/recalrune/')) {
      g = staticRune; suffix = fileSuffix(key, 'recalrune', 'rune'); label = `Rune · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/training/')) {
      g = trainingGroup(); suffix = fileSuffix(key, 'training', 'mechanism'); label = `Training · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/main/') || key.startsWith('obt/hard/')) {
      const m = /^obt\/(?:main|hard)\/level_(?:main|hard|sub|easy)_(\d+)-/.exec(key);
      const ch = m ? Number(m[1]) : 0;
      g = mainGroup(ch, `main_${ch}`); suffix = fileSuffix(key, 'level'); label = `Main ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/campaign/')) {
      g = annihilationGroup(); suffix = fileSuffix(key, 'camp'); label = `Annihilation · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/weekly/')) {
      g = dailyGroup('weekly_extra'); suffix = fileSuffix(key, 'weekly'); label = `Supplies · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('obt/legion/')) {
      g = sssGroup(null, 'extra'); suffix = fileSuffix(key, 'level'); label = `SSS · ${suffix}`; id = `x_${slugId(key)}`;
    } else if (key.startsWith('activities/')) {
      const actId = key.split('/')[1] || 'misc';
      g = otherActivityGroup(actId);
      suffix = fileSuffix(key, actId);
      label = `${g.shortName || g.nameZh || actId} · ${suffix}`;
      id = `x_${slugId(key)}`;
    } else {
      const dir = key.split('/')[1] || 'misc';
      g = otherStatic(`obt:${dir}`, `Other · ${prettify(dir)}`, prettify(dir), prettify(dir));
      suffix = fileSuffix(key, 'level');
      label = `Other · ${suffix}`;
      id = `x_${slugId(key)}`;
    }
    put(key, { id, code: '', nameZh: label, nameEn: null, description: null, levelId: null, groupId: g.id, source: 'extra', sortCode: suffix }, 2);
  }

  return { stages, groups, treeByKey, categoryList: CATEGORIES };
}

// ---------------------------------------------------------------------------
// Global English names (ArknightsAssets en/gamedata). Optional overlay.
// ---------------------------------------------------------------------------

function applyGlobalNames(catalog, en = {}) {
  const { stages, groups } = catalog;
  const enStages = en.enStages || {};
  const enBi = en.enActivity?.basicInfo || {};
  const enZones = en.enZone?.zones || {};
  const enRogue = en.enRogue?.details || {};
  const enClimb = en.enClimb?.towers || {};
  const enSandInfo = en.enSandboxPerm?.basicInfo || {};
  const enSandAct = en.enSandbox?.sandboxActTables || {};

  // --- Group names: keep CN nameZh as the alternate, use the global name when one exists. ---
  for (const g of groups.values()) {
    let enName = null, display = null;
    if (g.category === 'main' && g.chapter != null) {
      enName = englishName(enZones[`main_${g.chapter}`]?.zoneNameSecond);
      if (enName) display = `Chapter ${g.chapter} · ${enName}`;
    } else if (g.category === 'events') {
      enName = englishName(enBi[g.id.slice(6)]?.name);
      if (enName) display = `${g.startTime ? `${dateLabel(g.startTime)} · ` : ''}${enName}`;
    } else if (g.category === 'daily') {
      const zid = g.id.slice(6);
      enName = englishName(enZones[zid]?.zoneNameSecond);
      const tag = (WEEKLY_INFO[zid] || {}).tag;
      if (enName) display = `Supplies${tag ? ` · ${tag}` : ''} · ${enName}`;
    } else if (g.category === 'sss') {
      let extra = false;
      if (g.id.startsWith('sss:tower_')) {
        enName = englishName(enClimb[g.id.slice(4)]?.name);
      } else if (g.id.startsWith('sss:zone:')) {
        const zid = g.id.slice('sss:zone:'.length);
        enName = englishName(enClimb[zid]?.name) || englishName(enZones[zid]?.zoneNameSecond);
        extra = Boolean(englishName(enClimb[zid]?.name));
      }
      if (enName) display = `SSS · ${enName}${extra ? ' · Extra' : ''}`;
    } else if (g.category === 'ra') {
      const id = g.id.slice(3);
      enName = id === '0' ? englishName(enBi.act1sandbox?.name) : englishName(enSandInfo[`sandbox_${id}`]?.topicName);
      if (enName) display = `${id === '0' ? 'RA' : `RA ${id}`} · ${enName}`;
    } else if (g.category === 'other' && g.id.startsWith('other:act:')) {
      const actId = g.id.slice('other:act:'.length);
      enName = englishName(enBi[actId]?.name);
      if (enName) display = `${g.startTime ? `${dateLabel(g.startTime)} · ` : ''}${enName}`;
    } else if (g.category === 'is' && !g.nameEn) {
      const m = /^IS \d+ · (.+)$/.exec(g.name || '');
      if (m) g.nameEn = m[1];
    }
    if (enName) {
      g.nameEn = enName;
      if (display) g.name = display;
      g.hasEnglish = true;
      if (g.category === 'other' && g.shortName) g.shortName = enName;
    }
  }

  // --- Stage names ---
  const enByLevel = new Map();
  for (const v of Object.values(enStages)) {
    const n = englishName(v?.name), lk = normLevelKey(v?.levelId);
    if (n && lk && !enByLevel.has(lk)) enByLevel.set(lk, n);
  }
  const rogueById = {}, rogueByLevel = new Map();
  for (const [topic, det] of Object.entries(enRogue)) {
    rogueById[topic] = det.stages || {};
    const lm = new Map();
    for (const s of Object.values(rogueById[topic])) {
      const n = englishName(s.name), lk = normLevelKey(s.levelId);
      if (n && lk && !lm.has(lk)) lm.set(lk, n);
    }
    rogueByLevel.set(topic, lm);
  }
  const raNames = new Map();
  const addRa = (s) => {
    if (!s) return;
    const n = englishName(s.name);
    if (!n) return;
    for (const k of [s.stageId, s.subStageId, normLevelKey(s.levelId)]) if (k) raNames.set(String(k), n);
  };
  for (const s of Object.values(enSandAct?.act1sandbox?.stageDatas || {})) addRa(s);
  for (const det of Object.values(en.enSandboxPerm?.detail || {})) {
    for (const sub of Object.values(det || {})) {
      for (const k of ['stageData', 'subStageData']) {
        for (const s of Object.values(sub?.[k] || {})) addRa(s);
      }
    }
  }
  let named = 0;
  for (const info of stages.values()) {
    const sid = String(info.sourceId || info.id);
    const lk = normLevelKey(info.levelId || info.key);
    let n = englishName(enStages[sid]?.name) || (lk ? enByLevel.get(lk) : null) || null;
    if (info.source === 'roguelike') {
      const topic = String(info.groupId || '').replace(/^is:/, '');
      const suffix = / · ((?:variant|DLC) .+)$/.exec(info.nameZh || '')?.[0] || '';
      const direct = rogueById[topic]?.[info.id] || (suffix ? null : rogueById[topic]?.[sid]);
      n = englishName(direct?.name) || (lk ? rogueByLevel.get(topic)?.get(lk) : null) || null;
      if (!n && suffix) {
        const baseEn = englishName(rogueById[topic]?.[info.baseId || sid]?.name);
        if (baseEn) n = baseEn + suffix;
      }
    }
    if (!n && (info.source === 'sandbox' || String(info.groupId || '').startsWith('ra:'))) {
      n = raNames.get(sid) || raNames.get(String(info.id)) || (lk ? raNames.get(lk) : null) || null;
    }
    if (n) { info.nameEn = n; named++; }
  }
  return { named };
}

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

function buildStage(level, info) {
  const map = level.mapData?.map || [];
  const h = map.length, w = map[0]?.length || 0;
  if (!w || !h) return null;
  const tiles = extractTileGrid(level, w, h);
  const options = level.options || {};

  // Routes. Only routes referenced by an actual spawn are kept.
  const allRoutes = (level.routes || []).map((r) => (r ? buildRoute(r, tiles, w, h) : null));
  const usedRouteIds = new Set();
  const spawns = [];
  let waveStart = 0;
  let prevPost = 0;

  (level.waves || []).forEach((wave, wi) => {
    if (wi === 0) waveStart = Math.max(0, Number(wave.preDelay) || 0);
    else waveStart = Math.max(0, waveStart + prevPost + (Number(wave.preDelay) || 0));
    let waveEnd = waveStart;
    for (const frag of wave.fragments || []) {
      const fragStart = Math.max(0, waveStart + (Number(frag.preDelay) || 0));
      waveEnd = Math.max(waveEnd, fragStart);
      for (const action of frag.actions || []) {
        // Newer level files use the string "SPAWN"; older ones use the number 0.
        const actionType = String(action.actionType ?? '').toUpperCase();
        if (!(actionType === 'SPAWN' || action.actionType === 0 || actionType === '0')) continue;
        const routeIndex = Number(action.routeIndex);
        if (!Number.isInteger(routeIndex) || routeIndex < 0 || routeIndex >= allRoutes.length) continue;
        if (!allRoutes[routeIndex]) continue;
        if (!action.key) continue;
        const count = Math.max(1, Math.round(Number(action.count) || 1));
        const interval = Math.max(0, Number(action.interval) || 0);
        const pre = Math.max(0, Number(action.preDelay) || 0);
        usedRouteIds.add(routeIndex);
        for (let k = 0; k < count; k++) {
          spawns.push({
            t: round(fragStart + pre + k * interval, 2), e: action.key, route: routeIndex, wave: wi,
            random: action.randomType && action.randomType !== 'ALWAYS' ? action.randomType : null,
          });
        }
        waveEnd = Math.max(waveEnd, fragStart + pre + Math.max(0, count - 1) * interval);
      }
    }
    prevPost = Number(wave.postDelay) || 0;
    waveStart = waveEnd;
  });

  const routes = [];
  const routeMap = new Map();
  for (const ri of [...usedRouteIds].sort((a, b) => a - b)) {
    const r = allRoutes[ri];
    const idx = routes.length;
    routeMap.set(ri, idx);
    routes.push({ id: ri, spawn: r.spawn, goal: r.goal, path: r.path, waits: r.waits, motion: r.motion, approx: r.approx, cells: r.path.length });
  }
  for (const s of spawns) s.route = routeMap.get(s.route);
  spawns.sort((a, b) => a.t - b.t || a.wave - b.wave || a.route - b.route);

  // Roadblock-type token cards: the player can deploy up to initialCnt of each.
  const tokens = [];
  for (const pre of [level.predefines, level.hardPredefines]) {
    for (const card of pre?.tokenCards || []) {
      const id = card?.inst?.characterKey;
      const name = BLOCKER_TOKENS[id];
      const count = Math.round(Number(card?.initialCnt) || 0);
      if (!name || count <= 0) continue;
      const row = tokens.find((t) => t.id === id);
      if (row) row.count += count;
      else tokens.push({ id, name, count });
    }
  }

  const code = info.code || '';
  const nameZh = info.nameZh || code || info.id;
  const nameEn = info.nameEn || null;
  const counts = new Map();
  for (const s of spawns) counts.set(s.e, (counts.get(s.e) || 0) + 1);
  const waves = (level.waves || []).map((wv, wi) => {
    const own = spawns.filter((s) => s.wave === wi);
    return { index: wi, start: own.length ? round(Math.min(...own.map((s) => s.t)), 2) : 0, spawns: own.length, fragments: (wv.fragments || []).length };
  });

  return {
    id: info.id, code, name: nameEn || nameZh, nameZh, nameEn,
    groupId: info.groupId, chapter: info.chapter ?? null,
    levelId: info.levelId || '', levelFile: basenameOf(info.key), sourceFile: info.key, source: info.source,
    description: info.description || null,
    width: w, height: h,
    deployLimit: Number(options.characterLimit) || 8, maxLife: Number(options.maxLifePoint) || 3,
    initialCost: Number(options.initialCost) || 10, maxCost: Number(options.maxCost) || 99,
    tiles, routes, spawns, enemyCounts: Object.fromEntries(counts),
    totalEnemies: spawns.length, waves,
    ...(tokens.length ? { tokens } : {}),
    hasEnglish: Boolean(nameEn),
    sortCode: info.sortCode || code || nameZh, tie: info.tie ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function getLevelTree() {
  const cacheFile = path.join(RAW, 'zh_tree.json');
  if (!REFRESH && await exists(cacheFile)) {
    try {
      const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
      if (Array.isArray(cached.paths) && cached.paths.length > 1000) return cached.paths;
    } catch { /* re-fetch */ }
  }
  try {
    const headers = { 'User-Agent': 'Arknights-Placement-Tool/0.2', Accept: 'application/vnd.github+json' };
    const root = JSON.parse(await fetchText(`${GH}/git/trees/master`, { headers }));
    const zh = root.tree?.find((x) => x.path === 'zh_CN' && x.type === 'tree');
    if (!zh) throw new Error('zh_CN subtree not found');
    const tree = JSON.parse(await fetchText(`${GH}/git/trees/${zh.sha}?recursive=1`, { headers }));
    if (tree.truncated) console.warn('Warning: GitHub tree was truncated; some level files may be missing.');
    const paths = (tree.tree || [])
      .filter((x) => x.type === 'blob' && /^gamedata\/levels\/(obt|activities)\/.+\.json$/i.test(x.path))
      .map((x) => x.path);
    await fs.writeFile(cacheFile, JSON.stringify({ sha: zh.sha, fetchedAt: new Date().toISOString(), paths }));
    return paths;
  } catch (err) {
    console.warn(`Could not list all level files (${err.message}). Falling back to tables only.`);
    return null;
  }
}

async function main() {
  await fs.mkdir(RAW, { recursive: true });
  await fs.mkdir(LEVEL_CACHE, { recursive: true });
  console.log('Fetching base tables (Kengxxiao zh_CN)...');
  let [zhStage, zhChar, zhSkill, zhRange, zhEnemyDb, zhZone, zhActivity, zhRogue, zhSandbox, zhSandboxPerm, zhClimb] = await Promise.all([
    fetchJsonCached(`${Z}/excel/stage_table.json`, path.join(RAW, 'stage_table.zh.json')),
    fetchJsonCached(`${Z}/excel/character_table.json`, path.join(RAW, 'character_table.zh.json')),
    fetchJsonCached(`${Z}/excel/skill_table.json`, path.join(RAW, 'skill_table.zh.json')),
    fetchJsonCached(`${Z}/excel/range_table.json`, path.join(RAW, 'range_table.zh.json')),
    fetchJsonCached(`${Z}/levels/enemydata/enemy_database.json`, path.join(RAW, 'enemy_database.json')),
    fetchJsonCached(`${Z}/excel/zone_table.json`, path.join(RAW, 'zone_table.zh.json')),
    fetchJsonCached(`${Z}/excel/activity_table.json`, path.join(RAW, 'activity_table.zh.json')),
    fetchJsonCached(`${Z}/excel/roguelike_topic_table.json`, path.join(RAW, 'roguelike_topic_table.zh.json')),
    fetchJsonCached(`${Z}/excel/sandbox_table.json`, path.join(RAW, 'sandbox_table.zh.json')),
    fetchJsonCached(`${Z}/excel/sandbox_perm_table.json`, path.join(RAW, 'sandbox_perm_table.zh.json')),
    fetchJsonCached(`${Z}/excel/climb_tower_table.json`, path.join(RAW, 'climb_tower_table.zh.json')),
  ]);

  const treePaths = await getLevelTree();
  const tables = { zhStage, zhZone, zhActivity, zhRogue, zhSandbox, zhSandboxPerm, zhClimb };
  const catalog = buildCatalog(tables, treePaths);
  // Release the large CN tables before loading the optional global tables.
  zhStage = zhZone = zhActivity = zhRogue = zhSandbox = zhSandboxPerm = zhClimb = null;

  console.log('Fetching optional global English names (ArknightsAssets en)...');
  let [enStageTable, enChar, enSkill, enEnemyDb, enActivity, enZone, enRogue, enSandbox, enSandboxPerm, enClimb] = await Promise.all([
    fetchJsonCached(`${EN}/excel/stage_table.json`, path.join(RAW, 'en_stage_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/character_table.json`, path.join(RAW, 'en_character_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/skill_table.json`, path.join(RAW, 'en_skill_table.json'), { required: false }),
    fetchJsonCached(`${EN}/levels/enemydata/enemy_database.json`, path.join(RAW, 'en_enemy_database.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/activity_table.json`, path.join(RAW, 'en_activity_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/zone_table.json`, path.join(RAW, 'en_zone_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/roguelike_topic_table.json`, path.join(RAW, 'en_roguelike_topic_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/sandbox_table.json`, path.join(RAW, 'en_sandbox_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/sandbox_perm_table.json`, path.join(RAW, 'en_sandbox_perm_table.json'), { required: false }),
    fetchJsonCached(`${EN}/excel/climb_tower_table.json`, path.join(RAW, 'en_climb_tower_table.json'), { required: false }),
  ]);
  const enStages = enStageTable?.stages || {};
  const enChars = enChar || {};
  const enSkills = enSkill || {};
  const asEnemyMap = (db) => {
    const raw = db?.enemies ?? db ?? {};
    if (Array.isArray(raw)) return Object.fromEntries(raw.map((x) => [x.Key ?? x.key ?? x.id, x.Value ?? x.value ?? x.data]));
    return raw;
  };
  const zhEnemy = asEnemyMap(zhEnemyDb);
  const enEnemy = asEnemyMap(enEnemyDb);
  const enNamed = applyGlobalNames(catalog, { enStages, enActivity, enZone, enRogue, enSandbox, enSandboxPerm, enClimb });
  console.log(`Applied global English names to ${enNamed.named} stage entries before filtering.`);
  enStageTable = enActivity = enZone = enRogue = enSandbox = enSandboxPerm = enClimb = null;

  const keys = [...catalog.stages.keys()];
  console.log(`Fetching ${keys.length} level files (cached files are reused)...`);
  let done = 0, fetchedOk = 0;
  const built = await mapLimit(keys, 14, async (key) => {
    const treePath = catalog.treeByKey.get(key);
    const url = treePath ? `${Z}/${treePath.replace(/^gamedata\//, '')}` : `${Z}/levels/${key}`;
    const file = path.join(LEVEL_CACHE, key);
    const data = await fetchJsonCached(url, file, { required: false });
    done++;
    if (data) fetchedOk++;
    if (done % 250 === 0 || done === keys.length) console.log(`  level files: ${done}/${keys.length} (${fetchedOk} fetched)`);
    if (!data || !data.mapData) return null;
    const info = catalog.stages.get(key);
    const st = buildStage(data, info);
    if (!st) return null;
    const refs = new Map();
    for (const r of data.enemyDbRefs || []) refs.set(r.id, Number(r.level) || 0);
    return { key, st, refs };
  });
  const builtOk = built.filter(Boolean);
  // Free the big raw tables now that groups and names are settled.
  const missing = keys.length - builtOk.length;

  // Operators
  console.log('Building operators...');
  const ranges = {};
  for (const [id, rv] of Object.entries(zhRange || {})) {
    if (!rv?.grids) continue;
    ranges[id] = rv.grids.map((g) => [Number(g.row) || 0, Number(g.col) || 0]);
  }
  const operators = [];
  const usedRangeIds = new Set();
  for (const [id, ch] of Object.entries(zhChar)) {
    if (!['WARRIOR', 'SNIPER', 'TANK', 'MEDIC', 'SUPPORT', 'CASTER', 'SPECIAL', 'PIONEER'].includes(ch.profession)) continue;
    const builtOp = buildOperator(id, ch, enChars[id], zhSkill, enSkills);
    if (!builtOp) continue;
    operators.push(builtOp.operator);
    for (const rid of builtOp.rangeIds) usedRangeIds.add(rid);
  }
  operators.sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name));
  const rangeOut = {};
  for (const id of [...usedRangeIds].sort()) if (ranges[id]) rangeOut[id] = ranges[id];
  console.log(`Built ${operators.length} operators, ${Object.keys(rangeOut).length} range shapes.`);

  // Enemies actually referenced by at least one kept spawn.
  const enemyIds = new Set();
  const enemyLevel = new Map();
  for (const { st, refs } of builtOk) {
    for (const s of st.spawns) {
      enemyIds.add(s.e);
      if (!enemyLevel.has(s.e)) enemyLevel.set(s.e, refs.get(s.e) || 0);
    }
  }
  const enemyOut = {};
  for (const id of [...enemyIds].sort()) {
    const e = buildEnemy(id, enemyLevel.get(id) || 0, zhEnemy, enEnemy);
    if (e) enemyOut[id] = e;
  }
  console.log(`Built ${Object.keys(enemyOut).length} enemies.`);

  // Final stage list: drop unknown enemies, empty waves and empty maps.
  const stages = [];
  const seenIds = new Map();
  let droppedNoEnemies = 0;
  for (const { st } of builtOk) {
    const before = st.spawns.length;
    st.spawns = st.spawns.filter((s) => enemyOut[s.e]);
    if (!st.spawns.length) { droppedNoEnemies++; continue; }
    if (st.spawns.length !== before) {
      const counts = {};
      for (const s of st.spawns) counts[s.e] = (counts[s.e] || 0) + 1;
      st.enemyCounts = counts;
      // Reindex waves so the timeline has no empty rows.
      const keepWaves = [];
      const remap = new Map();
      for (const wv of st.waves) {
        const own = st.spawns.filter((s) => s.wave === wv.index);
        if (!own.length) continue;
        remap.set(wv.index, keepWaves.length);
        keepWaves.push({ index: keepWaves.length, start: round(Math.min(...own.map((s) => s.t)), 2), spawns: own.length, fragments: wv.fragments });
      }
      for (const s of st.spawns) s.wave = remap.get(s.wave);
      st.waves = keepWaves;
    }
    st.totalEnemies = st.spawns.length;
    let id = st.id;
    if (seenIds.has(id)) { const n = (seenIds.get(id) || 1) + 1; seenIds.set(st.id, n); id = `${st.id}_${n}`; st.id = id; }
    seenIds.set(id, seenIds.get(id) || 1);
    stages.push(st);
  }

  // Sort groups by access order, then stages inside each group.
  const groupList = [...catalog.groups.values()].filter((g) => stages.some((s) => s.groupId === g.id));
  groupList.sort((a, b) => {
    const ca = CATEGORY_ORDER[a.category] ?? 99, cb = CATEGORY_ORDER[b.category] ?? 99;
    if (ca !== cb) return ca - cb;
    if ((a.sortA ?? 0) !== (b.sortA ?? 0)) return (a.sortA ?? 0) - (b.sortA ?? 0);
    if ((a.sortB ?? 0) !== (b.sortB ?? 0)) return (a.sortB ?? 0) - (b.sortB ?? 0);
    return a.name.localeCompare(b.name);
  });
  groupList.forEach((g, i) => { g.order = i; g.count = 0; });
  const groupById = new Map(groupList.map((g) => [g.id, g]));
  for (const st of stages) {
    const g = groupById.get(st.groupId);
    st.group = g?.name || st.groupId;
    st.groupZh = g?.nameZh || null;
    st.category = g?.category || 'other';
    st.chapter = g?.chapter ?? st.chapter ?? null;
    if (g) g.count++;
  }
  stages.sort((a, b) => {
    const ga = groupById.get(a.groupId)?.order ?? 999, gb = groupById.get(b.groupId)?.order ?? 999;
    if (ga !== gb) return ga - gb;
    return compareStageCodes(a, b) || String(a.nameZh || a.name).localeCompare(String(b.nameZh || b.name)) || a.id.localeCompare(b.id);
  });

  // Write output.
  await fs.rm(path.join(OUT, 'stages'), { recursive: true, force: true });
  await fs.mkdir(path.join(OUT, 'stages'), { recursive: true });
  const stageIndex = [];
  await mapLimit(stages, 24, async (st, idx) => {
    const group = groupById.get(st.groupId);
    const entry = {
      id: st.id, code: st.code, name: st.name, nameZh: st.nameZh, nameEn: st.nameEn,
      groupId: st.groupId, group: st.group, groupZh: st.groupZh || null, category: st.category, categoryName: group?.categoryName || st.category,
      chapter: st.chapter, width: st.width, height: st.height, totalEnemies: st.totalEnemies,
      waves: st.waves.length, deployLimit: st.deployLimit, routes: st.routes.length,
      enemyTypes: Object.keys(st.enemyCounts).length, hasEnglish: st.hasEnglish, source: st.source,
    };
    stageIndex[idx] = entry;
    const outStage = { ...st };
    delete outStage.sortCode; delete outStage.tie;
    await fs.writeFile(path.join(OUT, 'stages', `${st.id}.json`), JSON.stringify(outStage));
  });
  const categoryList = CATEGORIES.filter((c) => groupList.some((g) => g.category === c.id));
  const indexGroups = groupList.map((g) => ({
    id: g.id, name: g.name, nameEn: g.nameEn || null, nameZh: g.nameZh || null, category: g.category, categoryName: g.categoryName, order: g.order,
    count: g.count, startTime: g.startTime ?? null, hasEnglish: Boolean(g.hasEnglish),
  }));
  await fs.writeFile(path.join(OUT, 'operators.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), sources: SOURCES, classes: CLASS_LABELS, ranges: rangeOut, operators,
  }));
  await fs.writeFile(path.join(OUT, 'enemies.json'), JSON.stringify({ generatedAt: new Date().toISOString(), sources: SOURCES, enemies: enemyOut }));
  await fs.writeFile(path.join(OUT, 'stages-index.json'), JSON.stringify({ generatedAt: new Date().toISOString(), categories: categoryList, groups: indexGroups, stages: stageIndex }));
  const notes = [
    'Stage keys are Kengxxiao zh_CN ids. English names are optional overlays and may be missing for newer content.',
    'One map is listed per level file. Difficulty variants that share a file (normal / challenge / hard flags) are merged under the preferred entry.',
    'Stage groups follow access order: main story, events by start time, supplies, annihilation, training, SSS, IS, RA, then other modes.',
    'English names come from the global ArknightsAssets en/gamedata tables when present; Chinese names stay as the alternate and are the fallback for newer or untranslated content.',
    'Event group names use the global activity name when available, otherwise the CN name. Stage names use global stage, roguelike and sandbox tables.',
    'Integrated Strategies stage names use the global roguelike topic table when present; IS 1 has no global table, so its file labels stay. Hard-mode variants that reuse a file are merged. IS 1 uses the act12d6 activity folder.',
    'Reclamation Algorithm stage names use the global sandbox tables. RA 0 stage names are still Chinese in the global table and RA 2 is not translated there yet, so those keep the CN names or file labels.',
    'Routes are reconstructed with grid pathfinding between recorded checkpoints. They are a close guide, not the game engine.',
    'Spawn times use recorded wave, fragment and action delays. Times across multiple waves are estimated.',
    'Skill stats apply direct blackboard changes to Elite 2 max-level base stats. Summons, talents and conditional effects are not included.',
    'Placement scores are a transparent planning heuristic, not a combat simulation.',
  ];
  const meta = {
    schema: 2, generatedAt: new Date().toISOString(), sources: SOURCES,
    counts: { operators: operators.length, stages: stages.length, enemies: Object.keys(enemyOut).length, ranges: Object.keys(rangeOut).length, groups: groupList.length },
    english: {
      stages: stages.filter((s) => s.hasEnglish).length,
      groups: groupList.filter((g) => g.hasEnglish).length,
      operators: operators.filter((o) => o.nameEn).length,
      enemies: Object.values(enemyOut).filter((e) => e.english).length,
      skills: operators.reduce((n, o) => n + o.skills.filter((s) => s.nameEn).length, 0),
      skillsTotal: operators.reduce((n, o) => n + o.skills.length, 0),
    },
    skipped: { levelFilesWithoutData: missing, mapsWithoutKnownEnemies: droppedNoEnemies },
    notes,
  };
  await fs.writeFile(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 2));
  console.log(`Built ${stages.length} stages in ${groupList.length} groups (${missing} files skipped, ${droppedNoEnemies} maps dropped for no known enemies).`);
  const byCat = {};
  for (const st of stageIndex) byCat[st.category] = (byCat[st.category] || 0) + 1;
  console.log('Stages by category:', byCat);
  console.log(JSON.stringify(meta.counts));
  console.log('English names:', JSON.stringify(meta.english));
  console.log('Done. Data is in', OUT);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
