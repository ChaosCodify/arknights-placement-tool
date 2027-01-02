import {
  planStage, attachDeployCosts, classifyOperator, chooseRangeId, getRangeOffsets, rangeTileIndices,
  buildStageContext, ROLE_INFO, rangeSummary,
} from './planner.js';
import { initMarquees } from './marquee.js';
import { rowLetter, colNumber, tileRef } from './coords.js';
import { bindContextMenu, showMenu } from './ctxmenu.js';
import { opChipName, setOperatorNames } from './short-name.js';
import { isTokenOp, attachStageTokens, nextFreeTokenId, nextFreeTokenIdForInstance, tokenSummary } from './tokens.js';

// ---------------------------------------------------------------------------
// Constants and state
// ---------------------------------------------------------------------------

const ROLE_KEYS = ['lane', 'healer', 'dps'];
const ROLE_COLORS = { lane: '#ffb224', healer: '#2ee6a6', dps: '#ff6b9d' };
// No blue or cyan in the map accents: markers and ranges stay distinct from tiles and each other.
const ROUTE_COLORS = ['#ffa24a', '#3fd0b0', '#ff8fc7', '#c8e06a', '#c39bff', '#ffd166', '#7fe0a8', '#ff7a7a', '#e8c47a', '#e6a8ff'];
const MANUAL_COLORS = ['#ffb224', '#2ee6a6', '#ff6b9d', '#c792ff', '#ffe45e', '#ff8450', '#b6f05a', '#f2f0e6', '#e6a15c', '#ff5e5e', '#9fe870', '#e6b8ff'];
const MANUAL_STORE_KEY = 'stagewise.manual.v2';
const LEGACY_MANUAL_KEY = 'stagewise.manual.v1';
const FACING_LABELS = ['right', 'down', 'left', 'up'];
const SQUAD_STORE_KEY = 'stagewise.squad.v1';
const SQUAD_MAX = 12;
const SEED_PREFIX = 'SW1-';
const CLASS_ABBR = { Vanguard: 'V', Guard: 'G', Defender: 'D', Sniper: 'S', Caster: 'C', Medic: 'M', Supporter: 'U', Specialist: 'X' };
const STARTER_NAMES = ['Fang', 'Cuora', 'Melantha', 'Kroos', 'Ansel', 'Lava'];
const TABS = [
  { key: 'plan', label: 'Placement plan' },
  { key: 'waves', label: 'Wave timeline' },
  { key: 'intel', label: 'Stage intel' },
];

const state = {
  stageId: null, stage: null, stageMeta: null, groupId: 'all', stageQuery: '',
  mode: 'roster', roster: [], oneOp: null, rangeByOp: {},
  selected: null, selectedRoute: null, selectedEnemy: null, selectedSpawnKey: null,
  showRoutes: true, showReach: true, activeTab: 'plan',
  plan: null, view: false,
  manualByStage: {}, manualOp: null, manualSelected: null, manualQuery: '', opMenuOpen: false, panelHelp: false, squadByStage: {}, pendingStrat: null,
  moving: null, showPins: false,
};
const D = { operators: [], opMap: {}, ranges: {}, enemies: {}, index: [], groups: [], categories: [], meta: null, curation: { operators: {}, stages: {} }, starterIds: [] };
const ui = { picker: null, editKind: 'stage', ctxCache: null, manualSuggestCache: null, suppressClick: false };
let dataCtx = null;

// ---------------------------------------------------------------------------
// Basic helpers
// ---------------------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attr = esc;
const stars = (n) => '★'.repeat(Math.max(0, Number(n) || 0));
const signed = (n) => (n >= 0 ? '+' : '') + n;
const pct = (n, d = 0) => `${Number(n).toFixed(d)}%`;
const timeText = (t) => `${Number(t).toFixed(1)}s`;
const roleColor = (role) => ROLE_COLORS[role] || '#f2b45f';
const rolePill = (role, extra = '') => `<span class="role-pill ${role}">${extra || ROLE_INFO[role]?.short || role}</span>`;
const classAbbr = (op) => CLASS_ABBR[op.className] || String(op.className || '?').slice(0, 2).toUpperCase();
const nl2br = (s) => esc(s || '').replace(/\n/g, '<br>');

const fileDate = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };

function debounce(fn, ms) {
  let timer = null;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

function toast(message, ms = 3200) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), ms);
}

async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

function writeHash() {
  const p = new URLSearchParams();
  if (state.stageId) p.set('stage', state.stageId);
  p.set('mode', state.mode);
  if (state.mode === 'manual') {
    const list = getManual();
    if (list.length || getSquad().length) p.set('strat', encodeManualSeed(state.stageId, list));
  } else {
    if (state.mode === 'roster') p.set('roster', state.roster.join(','));
    else if (state.oneOp) {
      p.set('op', state.oneOp);
      if (state.rangeByOp[state.oneOp]) p.set('range', state.rangeByOp[state.oneOp]);
    }
    if (state.selected) p.set('sel', state.selected);
  }
  if (state.activeTab !== 'plan') p.set('tab', state.activeTab);
  if (state.view) p.set('view', '1');
  const hash = p.toString();
  if (location.hash.slice(1) !== hash) history.replaceState(null, '', `${location.pathname}${location.search}#${hash}`);
}

function parseHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.toString()) return false;
  const stageId = p.get('stage');
  if (stageId && D.index.some((s) => s.id === stageId)) state.stageId = stageId;
  const mode = p.get('mode');
  if (mode === 'roster' || mode === 'one' || mode === 'manual') state.mode = mode;
  state.view = p.get('view') === '1';
  if (p.has('strat')) { state.pendingStrat = p.get('strat'); state.mode = 'manual'; }
  if (p.has('roster')) {
    const ids = p.get('roster').split(',').map((s) => s.trim()).filter((id) => D.opMap[id] && !D.opMap[id].token);
    state.roster = [...new Set(ids)];
  }
  const op = p.get('op');
  if (op && D.opMap[op] && !D.opMap[op].token) state.oneOp = op;
  const range = p.get('range');
  if (range && state.oneOp && D.opMap[state.oneOp]?.rangeIds?.includes(range) && D.ranges[range]) state.rangeByOp[state.oneOp] = range;
  const sel = p.get('sel');
  if (sel && state.mode !== 'manual') state.selected = sel;
  if (state.mode === 'manual') state.selected = null;
  const tab = p.get('tab');
  if (TABS.some((t) => t.key === tab)) state.activeTab = tab;
  return true;
}

// ---------------------------------------------------------------------------
// Derived data and planning
// ---------------------------------------------------------------------------

function curatedOp(opId) {
  const c = D.curation?.operators?.[opId];
  return c && typeof c === 'object' ? c : null;
}

function currentGroups() {
  if (state.mode === 'one') {
    const op = D.opMap[state.oneOp];
    const groups = { lane: [], healer: [], dps: [] };
    if (op) groups[classifyOperator(op, D.ranges)].push(op);
    return { groups, single: true, alternatives: 3 };
  }
  const groups = { lane: [], healer: [], dps: [] };
  for (const id of state.roster) {
    const op = D.opMap[id];
    if (op && !op.token) groups[classifyOperator(op, D.ranges)].push(op);
  }
  return { groups, single: false, alternatives: 1 };
}

function recompute({ keepSelection = true } = {}) {
  if (!state.stage) return;
  attachStageTokens(D.opMap, state.stage);
  if (state.mode === 'manual') {
    state.plan = null;
    state.selected = null;
    if (state.pendingStrat) {
      const raw = state.pendingStrat;
      state.pendingStrat = null;
      const payload = decodeManualSeed(raw);
      if (!payload) toast('This shared setup seed is not valid.');
      else if (payload.s !== state.stageId) toast('This shared setup is for another stage. Paste it with Load seed.');
      else {
        const res = buildManualFromPayload(payload);
        if (res.ok) toast(`Shared setup loaded: ${res.count} on the map, ${res.squad} in the squad${res.skipped ? ` · ${res.skipped} invalid step${res.skipped === 1 ? '' : 's'} skipped` : ''}.`);
        else toast('This shared setup could not be loaded for this stage.');
      }
    }
    const list = getManual();
    if (state.manualSelected && !list.some((p) => p.opId === state.manualSelected)) state.manualSelected = null;
    if (!state.manualSelected) state.opMenuOpen = false;
    return;
  }
  state.manualOp = null;
  const { groups, single, alternatives } = currentGroups();
  const limit = state.stage.deployLimit || 8;
  if (state.roster.length > limit) state.roster = state.roster.slice(0, limit);
  const plan = planStage({
    stage: state.stage, enemies: D.enemies, ranges: D.ranges, groups,
    rangeByOp: single ? { [state.oneOp]: chooseRangeId(D.opMap[state.oneOp], D.ranges, state.rangeByOp[state.oneOp]) } : {},
    single, alternatives,
  });
  attachDeployCosts(plan, D.opMap);
  state.plan = plan;
  const all = allSuggestions();
  if (!keepSelection || !all.some((p) => p.id === state.selected)) {
    state.selected = (plan.groups.lane[0] || plan.groups.healer[0] || plan.groups.dps[0])?.id || null;
  }
}

function allSuggestions() {
  if (!state.plan) return [];
  const out = [];
  for (const role of ROLE_KEYS) out.push(...(state.plan.groups[role] || []));
  return out;
}

// ---------------------------------------------------------------------------
// Manual setups: local storage, share seeds, placement helpers, mini suggestions
// ---------------------------------------------------------------------------

function b64UrlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlDecode(text) {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// Skill index rule: an operator always equips S1, S2 or S3. There is no "base" skill.
// The map range comes from the equipped skill when the data gives that skill its own range;
// otherwise the operator's Elite 2 base range applies.
function skillRangeId(op, skillIndex) {
  const base = op?.ranges?.E2 || chooseRangeId(op, D.ranges);
  const sk = op?.skills?.[skillIndex];
  if (sk && sk.rangeId && D.ranges[sk.rangeId]) return sk.rangeId;
  return base;
}

function manualRangeId(op, p) {
  if (p && Number.isInteger(p.skill) && op?.skills?.[p.skill]) return skillRangeId(op, p.skill);
  if (op?.skills?.length) return skillRangeId(op, 0);
  return chooseRangeId(op, D.ranges, p?.rangeId || state.rangeByOp[op?.id]);
}

// Squad: up to 12 operators for the stage (on map + bench). The stage deploy limit caps
// how many can be on the map at once; everyone else waits on the bench.
function squadCap() {
  return Math.max(SQUAD_MAX, state.stage?.deployLimit || 8);
}

function getSquad() {
  if (!state.stage) return [];
  const cap = squadCap();
  const out = [];
  const add = (id) => {
    if (typeof id !== 'string' || !D.opMap[id] || D.opMap[id].token || out.includes(id) || out.length >= cap) return;
    out.push(id);
  };
  for (const p of getManual()) add(p.opId);
  const stored = state.squadByStage[state.stageId];
  if (Array.isArray(stored)) for (const id of stored) add(id);
  state.squadByStage[state.stageId] = out;
  return out;
}

function getBenchOps() {
  const placed = new Set(getManual().map((p) => p.opId));
  return getSquad().filter((id) => !placed.has(id)).map((id) => D.opMap[id]).filter(Boolean);
}

function loadSquadStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(SQUAD_STORE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

function saveSquadStore() {
  try { localStorage.setItem(SQUAD_STORE_KEY, JSON.stringify(state.squadByStage || {})); } catch { /* storage can be disabled */ }
}

function addToSquad(opId, { silent = false } = {}) {
  const op = D.opMap[opId];
  if (!op || state.mode !== 'manual') return false;
  const squad = getSquad();
  if (squad.includes(opId)) {
    if (!silent) toast(`${operatorDisplayName(op)} is already in the squad.`);
    return false;
  }
  const cap = squadCap();
  if (squad.length >= cap) { toast(`Squad is full (${cap}). Remove someone first.`); return false; }
  squad.push(opId);
  state.squadByStage[state.stageId] = squad;
  ui.manualSuggestCache = null;
  saveSquadStore(); writeHash(); renderAll();
  if (!silent) toast(`${operatorDisplayName(op)} added to the bench.`);
  return true;
}

function armManualOp(opId) {
  const op = D.opMap[opId];
  if (!op || !state.stage) return;
  const st = state.stage;
  const limit = st.deployLimit || 8;
  if (getManual().length >= limit) { toast(`Map is full: this stage puts ${limit} operators on the map. Retreat one to the bench first.`); return; }
  state.manualOp = opId;
  state.manualSelected = null;
  state.opMenuOpen = false;
  ui.manualSuggestCache = null;
  renderAll();
  toast(`${operatorDisplayName(op)} is ready. Click a glowing tile.`);
}

function armNextToken(tokenId) {
  if (state.view || state.mode !== 'manual' || !state.stage) return;
  const list = getManual();
  const limit = state.stage.deployLimit || 8;
  const next = nextFreeTokenId(state.stage, tokenId, list, D.opMap);
  if (!next) { toast('All roadblocks are placed.'); return; }
  if (state.manualOp === next) { state.manualOp = null; state.showPins = false; renderAll(); return; }
  if (list.length >= limit) { toast(`Map is full: this stage puts ${limit} units on the map. Remove one first.`); return; }
  state.manualOp = next; state.manualSelected = null; state.moving = null; state.opMenuOpen = false; state.showPins = false;
  ui.manualSuggestCache = null;
  renderAll();
  toast(`${operatorDisplayName(D.opMap[next])} is ready. Click a ground tile.`);
}

function removeFromSquad(opId) {
  const op = D.opMap[opId];
  if (!op) return;
  const list = getManual();
  const i = list.findIndex((p) => p.opId === opId);
  if (i >= 0) {
    list.splice(i, 1);
    state.manualByStage[state.stageId] = list;
    if (state.manualSelected === opId) { state.manualSelected = list[Math.min(i, list.length - 1)]?.opId || null; state.opMenuOpen = false; }
  }
  const squad = getSquad().filter((id) => id !== opId);
  state.squadByStage[state.stageId] = squad;
  ui.manualSuggestCache = null;
  saveManualStore(); saveSquadStore(); writeHash(); renderAll();
  toast(`${operatorDisplayName(op)} removed from the squad.`);
}

function clearSquad() {
  if (!getSquad().length && !getManual().length) return;
  state.squadByStage[state.stageId] = [];
  state.manualByStage[state.stageId] = [];
  state.manualSelected = null; state.manualOp = null; state.opMenuOpen = false; state.pendingStrat = null;
  ui.manualSuggestCache = null;
  saveManualStore(); saveSquadStore(); writeHash(); renderAll();
  toast('Squad and map cleared.');
}

function encodeManualSeed(stageId, placements) {
  const payload = { v: 2, s: stageId, p: placements.map((p) => {
    const row = [p.opId, p.r, p.c, Number.isInteger(p.facing) ? p.facing : 0, Number.isInteger(p.skill) ? p.skill : 0];
    if (p.note) row.push(p.note);
    return row;
  }) };
  const squad = stageId === state.stageId ? getSquad() : [];
  if (squad.length) payload.q = squad;
  return SEED_PREFIX + b64UrlEncode(JSON.stringify(payload));
}

function decodeManualSeed(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text) || text.includes('#')) {
    const hash = text.includes('#') ? text.slice(text.indexOf('#') + 1) : (text.split('?')[1] || '');
    const s = new URLSearchParams(hash).get('strat');
    if (s) text = s.trim();
  }
  if (!text.startsWith(SEED_PREFIX)) return null;
  try {
    const payload = JSON.parse(b64UrlDecode(text.slice(SEED_PREFIX.length)));
    if (!payload || (payload.v !== 1 && payload.v !== 2) || typeof payload.s !== 'string' || !Array.isArray(payload.p)) return null;
    const p = payload.p.map((row) => {
      if (!Array.isArray(row)) return null;
      const [opId, r, c, a, b, note] = row;
      if (payload.v === 1) return { opId, r: Number(r), c: Number(c), time: a, skill: b, facing: 0, note: '' };
      return { opId, r: Number(r), c: Number(c), time: null, skill: b == null ? 0 : b, facing: Number(a) || 0, note: typeof note === 'string' ? note : '' };
    }).filter(Boolean);
    const q = Array.isArray(payload.q) ? payload.q.filter((id) => typeof id === 'string') : [];
    return { v: payload.v, s: payload.s, p, q };
  } catch { return null; }
}

function loadManualStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(MANUAL_STORE_KEY) || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length) return raw;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_MANUAL_KEY) || '{}');
    return legacy && typeof legacy === 'object' && !Array.isArray(legacy) ? legacy : {};
  } catch { return {}; }
}

function saveManualStore() {
  try { localStorage.setItem(MANUAL_STORE_KEY, JSON.stringify(state.manualByStage || {})); } catch { /* storage can be disabled */ }
}

function manualTileOk(op, idx) {
  const st = state.stage;
  if (!st || !op || !Number.isInteger(idx) || idx < 0 || idx >= st.tiles.length) return false;
  const tile = st.tiles[idx];
  if (!tile) return false;
  const build = tile.build || 'none';
  if (!['melee', 'ranged', 'all'].includes(build)) return false;
  if (op.position === 'MELEE') return build === 'melee' || build === 'all';
  if (op.position === 'RANGED') return build === 'ranged' || build === 'all';
  return true;
}

function normalizeManualPlacements(raw) {
  if (!Array.isArray(raw)) return [];
  const st = state.stage;
  const limit = st?.deployLimit || 8;
  const out = [], seenOps = new Set(), seenTiles = new Set();
  if (!st) return out;
  for (const item of raw) {
    if (!item) continue;
    const opId = Array.isArray(item) ? item[0] : item.opId;
    const r = Number(Array.isArray(item) ? item[1] : item.r);
    const c = Number(Array.isArray(item) ? item[2] : item.c);
    const rawTime = Array.isArray(item) ? item[3] : item.time;
    const rawSkill = Array.isArray(item) ? item[4] : (item.skill != null ? item.skill : item.rangeId);
    if (typeof opId !== 'string' || seenOps.has(opId) || !D.opMap[opId]) continue;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= st.height || c >= st.width) continue;
    const idx = r * st.width + c;
    if (seenTiles.has(idx) || !manualTileOk(D.opMap[opId], idx)) continue;
    let time = rawTime == null || rawTime === '' ? null : Number(rawTime);
    time = Number.isFinite(time) && time >= 0 ? Math.round(time * 10) / 10 : null;
    const op = D.opMap[opId];
    const skills = op.skills || [];
    let skill = null;
    if (Number.isInteger(rawSkill) && rawSkill >= 0 && rawSkill < skills.length) skill = rawSkill;
    else if (typeof rawSkill === 'string' && rawSkill) {
      // Older setups stored a range id. Map it to the first skill that uses that range.
      const k = skills.findIndex((_, j) => skillRangeId(op, j) === rawSkill);
      if (k >= 0) skill = k;
    }
    if (skill == null && skills.length) skill = 0;
    let facing = Number(item.facing);
    if (![0, 1, 2, 3].includes(facing)) facing = 0;
    const note = typeof item.note === 'string' ? item.note.trim().slice(0, 80) : '';
    const entry = { opId, r, c, time, facing, note };
    if (skill != null) entry.skill = skill;
    out.push(entry);
    seenOps.add(opId); seenTiles.add(idx);
    if (out.length >= limit) break;
  }
  return out;
}

function getManual() {
  if (!state.stage) return [];
  const id = state.stageId;
  const norm = normalizeManualPlacements(state.manualByStage[id]);
  state.manualByStage[id] = norm;
  return norm;
}

function manualColor(orderIndex) { return MANUAL_COLORS[orderIndex % MANUAL_COLORS.length]; }

function rotateOffsets(offsets, facing) {
  let arr = (offsets || [[0, 0]]).map(([dr, dc]) => [Number(dr), Number(dc)]);
  for (let k = 0; k < (facing || 0); k++) arr = arr.map(([dr, dc]) => [dc, -dr]);
  return arr;
}

function facingRangeSet(op, rangeId, idx, facing, w, h) {
  const { offsets } = getRangeOffsets(op, D.ranges, rangeId);
  const r = Math.floor(idx / w), c = idx % w;
  const set = new Set();
  for (const [dr, dc] of rotateOffsets(offsets, facing)) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && cc >= 0 && rr < h && cc < w) set.add(rr * w + cc);
  }
  return set;
}

function manualView(p, orderIndex) {
  const st = state.stage, op = D.opMap[p.opId];
  if (!st || !op) return null;
  const role = classifyOperator(op, D.ranges);
  const rangeId = manualRangeId(op, p);
  const idx = p.r * st.width + p.c;
  const facing = [0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0;
  return {
    id: `manual:${p.opId}`, opId: p.opId, opName: operatorDisplayName(op), role, order: orderIndex + 1, skill: Number.isInteger(p.skill) ? p.skill : null,
    tile: { r: p.r, c: p.c, idx }, rangeId, rangeSet: facingRangeSet(op, rangeId, idx, facing, st.width, st.height),
    color: manualColor(orderIndex), time: p.time, score: null, isManual: true, facing, note: p.note || '',
    shortReason: `Manual deploy step ${orderIndex + 1}${p.time != null ? ` · ${timeText(p.time)}` : ''}`,
  };
}

function buildManualFromPayload(payload) {
  if (!payload || payload.s !== state.stageId) return { ok: false };
  const raw = payload.p.map((item) => ({ opId: item?.opId, r: Number(item?.r), c: Number(item?.c), time: item?.time, skill: item?.skill, facing: item?.facing, note: item?.note }));
  const placements = normalizeManualPlacements(raw);
  state.manualByStage[state.stageId] = placements;
  state.manualSelected = placements[0]?.opId || null;
  state.manualOp = null;
  state.opMenuOpen = false;
  state.pendingStrat = null;
  state.squadByStage[state.stageId] = Array.isArray(payload.q) ? payload.q.filter((id) => typeof id === 'string' && D.opMap[id]) : [];
  getSquad();
  saveSquadStore();
  ui.manualSuggestCache = null;
  saveManualStore();
  return { ok: true, count: placements.length, squad: getSquad().length, skipped: Math.max(0, raw.length - placements.length) };
}

async function loadManualSeed(raw) {
  const payload = decodeManualSeed(raw);
  if (!payload) { toast('That seed is not valid. Copy the whole SW1-... code or an Arknights Placement Tool link.'); return false; }
  if (!D.index.some((s) => s.id === payload.s)) { toast('That seed is for a stage that is not in this build.'); return false; }
  closeModal();
  if (state.stageId !== payload.s) {
    let st;
    try { st = await loadJSON(`data/stages/${payload.s}.json`); } catch (err) { toast(`Could not load that stage: ${err.message}`); return false; }
    state.stageId = payload.s;
    state.stage = st;
    state.stageMeta = buildRouteMeta(st);
    attachStageTokens(D.opMap, st);
    state.groupId = st.groupId || 'all';
    state.selected = null; state.selectedRoute = null; state.selectedEnemy = null; state.selectedSpawnKey = null;
    state.stageQuery = '';
    state.activeTab = 'plan';
  }
  state.mode = 'manual';
  state.manualOp = null;
  const res = buildManualFromPayload(payload);
  if (!res.ok) { toast('That seed could not be loaded for this stage.'); return false; }
  recompute();
  renderAll();
  toast(`Setup loaded: ${res.count} on the map, ${res.squad} in the squad${res.skipped ? ` · ${res.skipped} invalid step${res.skipped === 1 ? '' : 's'} skipped` : ''}.`);
  return true;
}

function placeManualAt(idx) {
  const st = state.stage;
  if (!st || state.view) return;
  const list = getManual();
  const r = Math.floor(idx / st.width), c = idx % st.width;
  const existing = list.find((p) => p.r === r && p.c === c);
  if (existing) {
    state.manualSelected = existing.opId; state.manualOp = null; state.opMenuOpen = false; state.moving = null; state.showPins = false; ui.manualSuggestCache = null;
    renderAll();
    return;
  }
  const op = D.opMap[state.manualOp];
  if (!op) { toast('Choose an operator first, then click a highlighted tile.'); return; }
  if (op.token && !nextFreeTokenIdForInstance(op, st, list, D.opMap) && list.some((p) => p.opId === op.id)) { toast('All roadblocks are placed.'); state.manualOp = null; renderAll(); return; }
  const limit = st.deployLimit || 8;
  if (list.some((p) => p.opId === op.id)) { toast(`${operatorDisplayName(op)} is already placed. Remove it first or select its marker.`); state.manualOp = null; renderAll(); return; }
  if (list.length >= limit) { toast(`Map is full: this stage puts ${limit} operators on the map. Retreat one to the bench first.`); return; }
  if (!manualTileOk(op, idx)) { toast(`${operatorDisplayName(op)} needs a ${op.position === 'RANGED' ? 'high-ground' : 'ground'} tile.`); return; }
  const entry = { opId: op.id, r, c, time: null, facing: 0, note: '' };
  if (op.skills?.length) entry.skill = 0;
  list.push(entry);
  state.manualByStage[state.stageId] = list;
  const nextToken = nextFreeTokenIdForInstance(op, st, list, D.opMap);
  state.manualSelected = nextToken ? null : op.id;
  state.manualOp = nextToken;
  state.opMenuOpen = false;
  state.moving = null; state.showPins = false;
  ui.manualSuggestCache = null;
  saveManualStore();
  writeHash();
  renderAll();
  toast(`${operatorDisplayName(op)} placed at ${tileRef(r, c, state.stage.height)}.`);
}

function removeManual(opId) {
  if (state.view) return;
  const list = getManual();
  const i = list.findIndex((p) => p.opId === opId);
  if (i < 0) return;
  const removed = list.splice(i, 1)[0];
  state.manualByStage[state.stageId] = list;
  if (state.manualSelected === opId) state.manualSelected = list[Math.min(i, list.length - 1)]?.opId || null;
  state.opMenuOpen = false;
  state.moving = null; state.showPins = false;
  state.squadByStage[state.stageId] = getSquad(); // the operator stays in the squad, now on the bench
  ui.manualSuggestCache = null;
  saveManualStore(); saveSquadStore(); writeHash(); renderAll();
  const op = D.opMap[removed.opId];
  toast(`${op ? operatorDisplayName(op) : 'Operator'} retreated to the bench.`);
}

function moveManual(opId, dir) {
  const list = getManual();
  const i = list.findIndex((p) => p.opId === opId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  state.manualByStage[state.stageId] = list;
  state.manualSelected = opId; state.showPins = false;
  ui.manualSuggestCache = null;
  saveManualStore(); writeHash(); renderAll();
  const op = D.opMap[opId];
  toast(`${op ? operatorDisplayName(op) : 'Operator'} moved to deploy step ${j + 1}.`);
}

function setManualTime(opId, value) {
  const list = getManual();
  const p = list.find((x) => x.opId === opId);
  if (!p) return;
  if (value == null || String(value).trim() === '') p.time = null;
  else {
    const n = Number(value);
    p.time = Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : null;
  }
  saveManualStore(); writeHash(); renderAll();
}

function clearManual() {
  const list = getManual();
  if (!list.length) return;
  const squad = getSquad();
  state.manualByStage[state.stageId] = [];
  state.manualSelected = null; state.manualOp = null; state.opMenuOpen = false; state.pendingStrat = null;
  state.moving = null; state.showPins = false;
  state.squadByStage[state.stageId] = squad; // everyone moves to the bench
  ui.manualSuggestCache = null;
  saveManualStore(); saveSquadStore(); writeHash(); renderAll();
  toast('Map cleared. Squad members moved to the bench.');
}

function setManualSkill(opId, skillIndex) {
  const list = getManual();
  const p = list.find((x) => x.opId === opId);
  const op = D.opMap[opId];
  const sk = op?.skills?.[skillIndex];
  if (!p || !op || !sk) return;
  p.skill = skillIndex;
  state.manualSelected = opId;
  state.manualOp = null;
  state.opMenuOpen = true;
  ui.manualSuggestCache = null;
  saveManualStore(); writeHash(); renderAll();
  const own = skillRangeId(op, skillIndex) !== (op.ranges?.E2 || skillRangeId(op, skillIndex));
  toast(`${operatorDisplayName(op)}: S${skillIndex + 1} ${sk.name}${own ? ' — skill range shown on the map' : ' — keeps the base range'}.`);
}

// In-game style operator menu for a placed operator on the map.
function opMenuHtml() {
  if (state.mode !== 'manual' || !state.opMenuOpen || !state.manualSelected || !state.stage) return '';
  const list = getManual();
  const i = list.findIndex((p) => p.opId === state.manualSelected);
  if (i < 0) return '';
  const p = list[i], v = manualView(p, i);
  const op = D.opMap[p.opId];
  if (!v || !op) return '';
  if (op.token) {
    return `<div class="op-menu" id="op-menu" role="group" aria-label="${attr(`Roadblock menu for ${v.opName}`)}" style="--manual-color:${v.color}">
    <div class="op-menu-head">
      <span class="manual-marker" style="--manual-color:${v.color}">${esc(ROLE_INFO[v.role].letter)}${v.order}</span>
      <div class="op-menu-title"><strong>${esc(v.opName)}</strong><span>Roadblock · tile ${tileRef(p.r, p.c, state.stage.height)}${p.time != null ? ` · ${Number(p.time).toFixed(1)}s` : ''}</span></div>
    </div>
    <div class="op-menu-skillinfo"><span>A roadblock blocks the ground path. It has no skill and no facing. It uses one deploy slot.</span></div>
    <div class="op-menu-row">
      <button class="op-menu-btn retreat" type="button" data-action="manual-remove" data-op="${attr(p.opId)}" title="Remove this roadblock from the map."><strong>Remove</strong><span>off map</span></button>
      <button class="op-menu-btn small" type="button" data-action="manual-up" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} title="Move earlier in deploy order" aria-label="Move earlier">↑</button>
      <button class="op-menu-btn small" type="button" data-action="manual-down" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} title="Move later in deploy order" aria-label="Move later">↓</button>
      <button class="op-menu-btn small" type="button" data-action="manual-menu-close" title="Close menu (Esc)" aria-label="Close operator menu">×</button>
    </div>
  </div>`;
  }
  const skills = op.skills || [];
  const activeSkill = Number.isInteger(p.skill) && skills[p.skill] ? p.skill : (skills.length ? 0 : null);
  const baseId = op.ranges?.E2 || v.rangeId;
  const typeLabel = { PASSIVE: 'Passive · always on', AUTO: 'Auto trigger', MANUAL: 'Manual tap' };
  const skillBtns = skills.map((s, k) => {
    const own = skillRangeId(op, k) !== baseId;
    const tip = `S${k + 1} · ${s.name || 'Skill'} · ${typeLabel[s.skillType] || s.skillType || 'Skill'}${own ? ' · own attack range' : ' · keeps the base range'}`;
    return `<button class="op-menu-btn skill ${k === activeSkill ? 'active' : ''}" type="button" data-action="manual-skill" data-op="${attr(p.opId)}" data-skill="${k}" aria-pressed="${k === activeSkill}" aria-label="${attr(tip)}" title="${attr(tip)}">S${k + 1}</button>`;
  }).join('');
  const sk = activeSkill != null ? skills[activeSkill] : null;
  const skillInfo = sk
    ? `<div class="op-menu-skillinfo"><strong>S${activeSkill + 1} · ${esc(sk.name || 'Skill')}</strong><span>${esc(typeLabel[sk.skillType] || sk.skillType || 'Skill')}${sk.description ? ` · ${esc(String(sk.description).slice(0, 110))}` : ''}</span></div>`
    : '<div class="op-menu-skillinfo"><span>No skill in the data for this operator. Base range is shown.</span></div>';
  const meta = `${ROLE_INFO[v.role].label} · DP ${op.stats?.dp ?? '?'} · Block ${op.stats?.block ?? 0}`;
  return `<div class="op-menu" id="op-menu" role="group" aria-label="${attr(`Operator menu for ${v.opName}`)}" style="--manual-color:${v.color}">
    <div class="op-menu-head">
      <span class="manual-marker" style="--manual-color:${v.color}">${esc(ROLE_INFO[v.role].letter)}${v.order}</span>
      <div class="op-menu-title"><strong>${esc(v.opName)}</strong><span>${esc(meta)} · tile ${tileRef(p.r, p.c, state.stage.height)}${p.time != null ? ` · ${Number(p.time).toFixed(1)}s` : ''}</span></div>
    </div>
    ${skills.length ? `<div class="op-menu-label">Skill on the map</div><div class="op-menu-skills">${skillBtns}</div>${skillInfo}` : skillInfo}
    <div class="op-menu-row">
      <button class="op-menu-btn retreat" type="button" data-action="manual-remove" data-op="${attr(p.opId)}" title="Retreat: take this operator off the map. They stay in the squad on the bench."><strong>Retreat</strong><span>off map · to bench</span></button>
      <button class="op-menu-btn small" type="button" data-action="manual-up" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} title="Move earlier in deploy order" aria-label="Move earlier">↑</button>
      <button class="op-menu-btn small" type="button" data-action="manual-down" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} title="Move later in deploy order" aria-label="Move later">↓</button>
      <button class="op-menu-btn small" type="button" data-action="manual-menu-close" title="Close menu (Esc)" aria-label="Close operator menu">×</button>
    </div>
  </div>`;
}

function positionOpMenu() {
  const wrap = $('#map-wrap'), menu = $('#op-menu');
  if (!wrap || !menu) return;
  const marker = wrap.querySelector('.manual-placement.selected');
  if (!marker) return;
  const wr = wrap.getBoundingClientRect(), mr = marker.getBoundingClientRect();
  const mw = menu.offsetWidth || 248, mh = menu.offsetHeight || 190;
  const scrollL = wrap.scrollLeft, scrollT = wrap.scrollTop;
  let left = (mr.right - wr.left) + scrollL + 10;
  if (left + mw > wrap.scrollWidth - 4) left = (mr.left - wr.left) + scrollL - mw - 10;
  left = Math.max(scrollL + 4, Math.min(left, Math.max(scrollL + 4, wrap.scrollWidth - mw - 4)));
  let top = (mr.top - wr.top) + scrollT - 10;
  const minTop = scrollT + 4;
  const maxTop = Math.max(minTop, Math.min(scrollT + wrap.clientHeight - mh - 4, wrap.scrollHeight - mh - 4));
  top = Math.max(minTop, Math.min(top, maxTop));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function manualSuggestions() {
  const op = D.opMap[state.manualOp];
  if (state.mode !== 'manual' || !op || !state.stage) return [];
  if (op.token) return [];
  const list = getManual();
  const limit = state.stage.deployLimit || 8;
  if (list.length >= limit || list.some((p) => p.opId === op.id)) return [];
  const w = state.stage.width, h = state.stage.height;
  const rangeId = manualRangeId(op, null);
  const key = [state.stageId, op.id, rangeId, list.map((p) => `${p.opId}:${p.r},${p.c}`).join(';')].join('|');
  if (ui.manualSuggestCache?.key === key) return ui.manualSuggestCache.items;
  const occupied = new Set(list.map((p) => p.r * w + p.c));
  const role = classifyOperator(op, D.ranges);
  let items = [];
  if (role === 'healer') {
    const targets = list.filter((p) => { const t = D.opMap[p.opId]; return t && classifyOperator(t, D.ranges) === 'lane'; });
    const fallback = targets.length ? targets : list;
    const ctx = getCtx();
    const arr = [];
    state.stage.tiles.forEach((tile, idx) => {
      if (occupied.has(idx) || !manualTileOk(op, idx)) return;
      const set = rangeTileIndices(op, D.ranges, rangeId, idx, w, h);
      const covered = fallback.filter((t) => set.has(t.r * w + t.c));
      if (fallback.length && !covered.length) return;
      const safe = !(ctx.underFire?.[idx] > 0);
      const coverScore = fallback.length ? 75 * covered.length / fallback.length : 0;
      const score = Math.round(coverScore + (safe ? (fallback.length ? 25 : 55) : (fallback.length ? 12 : 35)));
      const why = fallback.length
        ? `Covers ${covered.length}/${fallback.length} placed fighter${fallback.length === 1 ? '' : 's'}${safe ? ' and stays out of enemy reach' : '; inside enemy reach'}`
        : (safe ? 'Safe high-ground tile. Place a fighter nearby to extend coverage.' : 'High-ground tile inside enemy reach. Place a fighter nearby.');
      arr.push({ idx, r: Math.floor(idx / w), c: idx % w, score, safe, why });
    });
    arr.sort((a, b) => b.score - a.score || Number(b.safe) - Number(a.safe) || Math.abs(a.r - h / 2) + Math.abs(a.c - w / 2) - (Math.abs(b.r - h / 2) + Math.abs(b.c - w / 2)) || a.r - b.r || a.c - b.c);
    items = arr.slice(0, 3);
  } else {
    const groups = { lane: [], healer: [], dps: [] };
    groups[role].push(op);
    let plan = null;
    try { plan = planStage({ stage: state.stage, enemies: D.enemies, ranges: D.ranges, groups, rangeByOp: { [op.id]: rangeId }, single: true, alternatives: 12 }); } catch { plan = null; }
    items = (plan?.groups?.[role] || []).filter((p) => !occupied.has(p.tile.r * w + p.tile.c)).slice(0, 3)
      .map((p) => ({ idx: p.tile.r * w + p.tile.c, r: p.tile.r, c: p.tile.c, score: p.score, safe: p.metrics?.safe !== false, why: p.shortReason }));
  }
  ui.manualSuggestCache = { key, items };
  return items;
}

function selectedPlacement() {
  if (state.mode === 'manual') {
    const list = getManual();
    const i = list.findIndex((p) => p.opId === state.manualSelected);
    return i >= 0 ? manualView(list[i], i) : null;
  }
  return allSuggestions().find((p) => p.id === state.selected) || null;
}

function primaryPlacements() {
  if (!state.plan) return [];
  const all = allSuggestions();
  return state.plan.single ? all.filter((p) => p.rank === 1) : all;
}

function getCtx() {
  if (!ui.ctxCache || ui.ctxCache.stageId !== state.stageId) {
    ui.ctxCache = { stageId: state.stageId, ctx: buildStageContext(state.stage, D.enemies) };
  }
  return ui.ctxCache.ctx;
}

function buildRouteMeta(stage) {
  const geoms = [];
  const byKey = new Map();
  for (const rt of stage.routes || []) {
    const key = (rt.path || []).map((p) => p.join(',')).join(';');
    let g = byKey.get(key);
    if (!g) { g = { key, path: rt.path, ids: [], approx: Boolean(rt.approx), color: ROUTE_COLORS[geoms.length % ROUTE_COLORS.length] }; byKey.set(key, g); geoms.push(g); }
    g.ids.push(rt.id);
    g.approx = g.approx || Boolean(rt.approx);
  }
  const byId = new Map();
  for (const g of geoms) for (const id of g.ids) byId.set(id, g);
  return { geoms, byId };
}

function routeColor(routeId) {
  return state.stageMeta?.byId.get(routeId)?.color || ROUTE_COLORS[0];
}

function rangeOptionList(op, ranges) {
  const list = [{ id: op.ranges.E2, label: 'Elite 2 range' }];
  const seen = new Set([op.ranges.E2]);
  op.skills.forEach((s, i) => {
    if (s.rangeId && !seen.has(s.rangeId) && ranges[s.rangeId]) {
      seen.add(s.rangeId);
      list.push({ id: s.rangeId, label: `Skill ${i + 1} range · ${s.name}` });
    }
  });
  return list;
}

function rangeLabel(op, rangeId) {
  if (!op || !rangeId) return '';
  const option = rangeOptionList(op, D.ranges).find((x) => x.id === rangeId);
  if (option) return option.label;
  if (op.ranges.E0 === rangeId) return 'Elite 0 range';
  return 'Selected range';
}

function rangeMiniSvg(offsets, color, originNeeded = true, cellOverride = null) {
  const cells = new Set((offsets || [[0, 0]]).map(([r, c]) => `${Number(r)},${Number(c)}`));
  if (originNeeded) cells.add('0,0');
  const arr = [...cells].map((s) => s.split(',').map(Number));
  const rs = arr.map(([r]) => r), cs = arr.map(([, c]) => c);
  const minR = Math.min(...rs), maxR = Math.max(...rs), minC = Math.min(...cs), maxC = Math.max(...cs);
  const cols = maxC - minC + 1, rows = maxR - minR + 1;
  const cell = cellOverride || ((cols > 6 || rows > 6) ? 7 : 9);
  const gap = 1.5, pad = 3;
  const width = cols * cell + (cols - 1) * gap + pad * 2;
  const height = rows * cell + (rows - 1) * gap + pad * 2;
  let out = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Attack range preview">`;
  for (const [r, c] of arr) {
    const x = pad + (c - minC) * (cell + gap), y = pad + (r - minR) * (cell + gap);
    const isOrigin = r === 0 && c === 0;
    const inRange = (offsets || []).some(([dr, dc]) => Number(dr) === r && Number(dc) === c);
    if (isOrigin) out += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="${cell > 7 ? 2 : 1.5}" fill="${color}" fill-opacity="${inRange ? 0.95 : 0.18}" stroke="${color}" stroke-width="1.2"/>`;
    else out += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="${cell > 7 ? 2 : 1.5}" fill="${color}" fill-opacity="0.72"/>`;
  }
  out += '</svg>';
  return out;
}

// ---------------------------------------------------------------------------
// Controls sidebar
// ---------------------------------------------------------------------------

function matchStageQuery(s, q) {
  const tokens = q.split(/\s+/).filter(Boolean);
  const hay = `${s.code} ${s.name} ${s.nameZh} ${s.nameEn || ''} ${s.id} ${s.group} ${s.groupZh || ''} ${s.categoryName}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

function filteredStages() {
  const q = state.stageQuery.trim().toLowerCase();
  // Search always looks at every stage. The group filter only applies to browsing.
  if (q) return D.index.filter((s) => matchStageQuery(s, q));
  if (state.groupId === 'all') return D.index;
  return D.index.filter((s) => s.groupId === state.groupId);
}

function stageOptionLabel(s, withGroup = false) {
  const name = s.code ? `${s.code} — ${s.name}` : s.name;
  return withGroup ? `${name} · ${s.group}` : name;
}

// Enter on the search box: an exact code ("1-7", "TR-EX-1") wins, else the first match.
function searchPick(stages = filteredStages()) {
  const q = state.stageQuery.trim().toLowerCase();
  return stages.find((s) => String(s.code || '').toLowerCase() === q) || stages[0] || null;
}

function stageOptionsHtml(stages = filteredStages()) {
  if (!stages.length) return '<option value="" disabled selected>No stages match</option>';
  const q = state.stageQuery.trim();
  if (state.groupId === 'all' && !q) {
    // Browsing all groups: keep the option list in category and group order.
    return D.categories.map((cat) => {
      const set = new Set(D.groups.filter((g) => g.category === cat.id).map((g) => g.id));
      const arr = stages.filter((s) => set.has(s.groupId));
      if (!arr.length) return '';
      return `<optgroup label="${attr(cat.name)}">${arr.map((s) => `<option value="${attr(s.id)}" ${s.id === state.stageId ? 'selected' : ''}>${esc(s.group)} · ${esc(s.code ? `${s.code} — ${s.name}` : s.name)}</option>`).join('')}</optgroup>`;
    }).join('');
  }
  const withGroup = Boolean(q) || state.groupId === 'all';
  return stages.map((s) => `<option value="${attr(s.id)}" ${s.id === state.stageId ? 'selected' : ''}>${esc(stageOptionLabel(s, withGroup))}</option>`).join('');
}

function operatorDisplayName(op) {
  return op.name || op.nameZh || op.id;
}

function roleCountsText(groups) {
  return ROLE_KEYS.map((r) => `${groups[r]?.length || 0} ${ROLE_INFO[r].short.toLowerCase()}`).join(' · ');
}

function renderControls() {
  const el = $('#controls');
  if (!el || !state.stage) return;
  const st = state.stage;
  const limit = st.deployLimit || 8;
  const groupMenu = D.categories.map((cat) => ({ cat, groups: D.groups.filter((g) => g.category === cat.id) })).filter((x) => x.groups.length);
  const stages = filteredStages();
  const curGroup = state.groupId && state.groupId !== 'all' ? state.groupId : (st.groupId || '');
  const shownStages = stages;
  const groups = currentGroups().groups;
  const oneOp = D.opMap[state.oneOp];
  const oneRange = oneOp ? chooseRangeId(oneOp, D.ranges, state.rangeByOp[oneOp.id]) : null;
  const rosterHtml = state.mode === 'roster' ? `
    <div class="control-row" style="margin-top:10px">
      <span class="slot-count grow">${state.roster.length} of ${limit} slots used</span>
    </div>
    ${state.roster.length ? `<div class="roster-list">
      ${state.roster.map((id) => {
        const op = D.opMap[id];
        if (!op) return '';
        const role = classifyOperator(op, D.ranges);
        return `<div class="roster-item">
          <span class="class-badge" title="${attr(op.className)}">${esc(classAbbr(op))}</span>
          <span class="op-main"><span class="op-name">${esc(operatorDisplayName(op))}${op.nameEn ? '' : '<span class="cn-tag">中文</span>'}</span><span class="op-sub">${esc(op.className)} · ${esc(op.subclassName)} · ${esc(op.afk.label)}</span></span>
          ${rolePill(role)}
          <button class="btn tiny ghost" type="button" data-action="remove-op" data-op="${attr(id)}" aria-label="Remove ${attr(operatorDisplayName(op))}">×</button>
        </div>`;
      }).join('')}
    </div>` : '<div class="roster-empty">Your roster is empty. Add operators, or try the starter lineup.</div>'}
    <div class="role-dots">
      ${ROLE_KEYS.map((r) => `<span class="role-pill ${r}">${ROLE_INFO[r].letter} ${groups[r].length} ${ROLE_INFO[r].short}</span>`).join('')}
    </div>
    <div class="control-row" style="margin-top:9px">
      <button class="btn small grow" type="button" data-action="starter">Try the starter lineup</button>
      ${state.roster.length ? '<button class="btn small ghost" type="button" data-action="clear-roster">Clear</button>' : ''}
    </div>
    <p class="roster-hint">The starter lineup is six low-rarity operators: Fang, Cuora, Melantha, Kroos, Ansel and Lava. They are easy to read while you learn the map.</p>
    <p class="roster-hint">Slots come from this stage's deploy limit. Any missing role is simply skipped.</p>
  ` : state.mode === 'manual' ? renderManualPanel() : `
    <button class="btn block" type="button" data-action="pick-op" style="margin-top:10px">${oneOp ? 'Change operator' : 'Choose an operator'}</button>
    ${oneOp ? renderOpCard(oneOp, { rangeSelect: true, rangeId: oneRange }) : '<div class="roster-empty">Pick one operator to see their three best tiles for this stage.</div>'}
  `;

  el.innerHTML = `
    <div class="control-block">
      <div class="block-kicker">1 · Pick a stage</div>
      <div class="stage-picks">
        <select id="ch-select" aria-label="Chapter">
          ${groupMenu.map(({ cat, groups: gs }) => `<optgroup label="${attr(cat.name)}">${gs.map((g) => `<option value="${attr(g.id)}" ${curGroup === g.id ? 'selected' : ''}>${esc(g.name)} (${g.count})</option>`).join('')}</optgroup>`).join('')}
        </select>
        <select id="num-select" aria-label="Stage">${stageOptionsHtml(shownStages)}</select>
      </div>
      <input id="stage-find" class="side-input" type="search" placeholder="Search: TR-EX-1, 1-7, or a name" aria-label="Search stages by code or name" value="${attr(state.stageQuery)}" autocomplete="off">
      <div class="seed-row">
        <input id="seed-quick" class="side-input" type="text" placeholder="Seed" aria-label="Paste a seed or share link" spellcheck="false" autocomplete="off">
        <button class="ed-btn" type="button" data-action="seed-quick-load" title="Load this seed">Load</button>
      </div>
      <div class="side-meta stage-meta-line"><span>Showing <strong>${shownStages.length}</strong> of ${D.index.length}</span><span>${esc(st.code || st.group || '')}</span></div>
      ${state.stageQuery ? '<button class="side-clear" type="button" data-action="stage-find-clear">Clear search</button>' : ''}
    </div>

    <div class="control-block">
      <div class="block-kicker">2 · Pick who to place</div>
      <div class="side-row">
        <button class="ed-btn primary" type="button" data-action="tech-suggest" title="Auto-place the squad. Beta and very experimental.">Suggest</button>
        <button class="ed-btn" type="button" data-action="open-ops" title="Add an operator">+ Add operator</button>
      </div>
      <p class="side-hint side-warn">Suggest is Beta and very experimental. Check every tile and facing.</p>
      <div class="mode-switch" role="group" aria-label="Placement mode">
        <button type="button" data-mode="roster" class="${state.mode === 'roster' ? 'active' : ''}" aria-pressed="${state.mode === 'roster'}">Roster</button>
        <button type="button" data-mode="one" class="${state.mode === 'one' ? 'active' : ''}" aria-pressed="${state.mode === 'one'}">One operator</button>
        <button type="button" data-mode="manual" class="${state.mode === 'manual' ? 'active' : ''}" aria-pressed="${state.mode === 'manual'}">Manual</button>
      </div>
      ${rosterHtml}
    </div>

    <div class="control-block">
      <div class="block-kicker">AFK-first rules</div>
      <p class="roster-hint">Scores favour low-input play: auto or passive skills get a small edge, and every tap-dependent operator is marked. Ground blockers, healers and ranged damage are placed separately, then ordered so the last operator down is the one enemy ranged attacks hit.</p>
    </div>
  `;
  if (state.mode === 'manual') renderManualQuickList();
}

function renderManualPanel() {
  const st = state.stage;
  const limit = st.deployLimit || 8;
  const list = getManual();
  const squad = getSquad();
  const benchOps = getBenchOps();
  const cap = squadCap();
  const armed = D.opMap[state.manualOp];
  const roads = tokenSummary(st, list, D.opMap);
  const roadHtml = roads.length ? `<div class="token-box">
    <div class="quick-op-head">Roadblocks this stage gives you — Place arms one, then click a ground tile</div>
    ${roads.map((t) => `<div class="squad-item token-item">
      <span class="class-badge" title="Roadblock">RB</span>
      <span class="op-main"><span class="op-name">${esc(t.name)}</span><span class="op-sub">${t.left} of ${t.count} left · ground tile · uses one deploy slot</span></span>
      <span class="role-pill lane">Block</span>
      ${state.view ? '' : `<button class="btn tiny" type="button" data-action="token-place" data-token="${attr(t.id)}" ${t.left <= 0 || list.length >= limit ? 'disabled' : ''} title="Arm the next ${attr(t.name)}">${armed && armed.token && armed.tokenId === t.id ? 'Ready' : 'Place'}</button>`}
    </div>`).join('')}
  </div>` : '';
  const rows = list.map((p, i) => {
    const v = manualView(p, i);
    if (!v) return '';
    const selected = state.manualSelected === p.opId;
    const name = v.opName;
    return `<div class="manual-item ${selected ? 'selected' : ''}" style="--manual-color:${v.color}">
      <button class="manual-marker" type="button" data-action="manual-select" data-op="${attr(p.opId)}" aria-label="Select ${attr(name)}, deploy step ${i + 1}" aria-pressed="${selected}">${esc(ROLE_INFO[v.role].letter)}${i + 1}</button>
      <span class="op-main"><span class="op-name">${esc(name)}</span><span class="op-sub">${tileRef(p.r, p.c, state.stage.height)} · step ${i + 1}${i === list.length - 1 ? ' · last' : ''}</span></span>
      <input class="manual-time" type="number" inputmode="decimal" min="0" step="0.1" placeholder="time" value="${p.time == null ? '' : attr(p.time)}" data-manual-time="${attr(p.opId)}" aria-label="Deploy time in seconds for ${attr(name)}" title="Optional deploy time in seconds">
      <span class="manual-item-btns">
        <button class="btn tiny ghost" type="button" data-action="manual-up" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${attr(name)} earlier" title="Move earlier">↑</button>
        <button class="btn tiny ghost" type="button" data-action="manual-down" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Move ${attr(name)} later" title="Move later">↓</button>
        <button class="btn tiny ghost" type="button" data-action="manual-remove" data-op="${attr(p.opId)}" aria-label="Retreat ${attr(name)} to the bench" title="Retreat to bench">×</button>
      </span>
    </div>`;
  }).join('');
  return `
    <div class="quick-op-box">
      <label class="field-label" for="manual-op-search">1 · Search an operator to place</label>
      <input id="manual-op-search" type="search" placeholder="Type a name, e.g. Cuora or 蛇屠箱" autocomplete="off" aria-label="Search an operator to place" value="${attr(state.manualQuery || '')}">
      <div id="manual-quick-list" class="quick-op-list" aria-label="Operator search results"></div>
    </div>
    ${roadHtml}
    ${armed ? `<div class="armed-note"><strong>${esc(operatorDisplayName(armed))}</strong> is ready. Click a glowing tile or a pin. <button class="btn tiny ghost" type="button" data-action="manual-cancel-op">Cancel</button></div>` : ''}
    <div class="control-row" style="margin-top:9px">
      <span class="slot-count grow">On map ${list.length}/${limit} · Squad ${squad.length}/${cap}</span>
      <button class="btn tiny ghost help-btn" type="button" data-action="manual-help" aria-expanded="${state.panelHelp}" aria-controls="manual-help-box" title="What do these mean?" aria-label="Manual help">?</button>
      ${list.length ? '<button class="btn tiny ghost" type="button" data-action="manual-clear" title="Take everyone off the map; the squad stays">Clear map</button>' : ''}
    </div>
    ${state.panelHelp ? `<div class="help-pop" id="manual-help-box">
      <p><strong>Squad:</strong> up to ${cap} operators. This stage puts ${limit} on the map at once. The rest wait on the bench.</p>
      <p><strong>Place:</strong> click a search result to arm it, then click a glowing tile or a pin. Or drag it onto the map. <strong>+</strong> adds an operator to the bench only.</p>
      <p><strong>Menu:</strong> click a badge for S1/S2/S3, skill range, deploy order and Retreat. Retreat (or Delete / ×) takes an operator off the map and back to the bench.</p>
      <p><strong>Bench:</strong> right-click a portrait or badge (long-press on touch) to place, retreat or remove it from the squad.</p>
      <p><strong>Clear map</strong> moves the squad to the bench. <strong>Clear squad</strong> removes the whole squad. Hover a glowing tile to preview the range.</p>
    </div>` : ''}
    ${list.length ? `<div class="manual-list">${rows}</div>` : '<div class="roster-empty">No operators on the map.</div>'}
    <div class="squad-box">
      <div class="squad-head">
        <strong>Squad</strong><span>${squad.length} of ${cap} · bench ${benchOps.length}</span>
        ${squad.length ? '<button class="btn tiny ghost danger" type="button" data-action="squad-clear" title="Remove everyone from the squad and the map">Clear squad</button>' : ''}
      </div>
      ${benchOps.length ? `<div class="squad-list">${benchOps.map((op) => {
        const role = classifyOperator(op, D.ranges);
        const nm = operatorDisplayName(op);
        return `<div class="squad-item">
          <span class="class-badge" title="${attr(op.className)}">${esc(classAbbr(op))}</span>
          <span class="op-main"><span class="op-name">${esc(nm)}${op.nameEn ? '' : '<span class="cn-tag">中文</span>'}</span><span class="op-sub">Bench · ${esc(op.subclassName)}</span></span>
          ${rolePill(role)}
          <button class="btn tiny" type="button" data-action="squad-place" data-op="${attr(op.id)}" title="Arm to place on the map" aria-label="Place ${attr(nm)} on the map">Place</button>
          <button class="btn tiny ghost" type="button" data-action="squad-remove" data-op="${attr(op.id)}" title="Remove from squad" aria-label="Remove ${attr(nm)} from the squad">×</button>
        </div>`;
      }).join('')}</div>` : ''}
    </div>
    <div class="control-row" style="margin-top:9px">
      <button class="btn small grow" type="button" data-action="manual-copy-link">Copy share link</button>
      <button class="btn small" type="button" data-action="manual-copy-seed">Copy seed</button>
    </div>
    <div class="control-row" style="margin-top:6px">
      <button class="btn small grow" type="button" data-action="manual-load-seed">Load seed</button>
      <button class="btn small" type="button" data-action="download-image">Save PNG</button>
    </div>
    <button class="btn small block" type="button" data-action="copy-brief" style="margin-top:6px" title="Copy a plain-text brief of this stage and setup to paste into any AI chat">Copy for AI</button>
  `;
}

function manualQuickResults() {
  const q = (state.manualQuery || '').trim().toLowerCase();
  if (!q) return D.starterIds.map((id) => D.opMap[id]).filter(Boolean);
  const tokens = q.split(/\s+/).filter(Boolean);
  return D.operators.filter((op) => tokens.every((t) => (op.search || '').includes(t) || (op.nameZh || '').includes(t) || String(op.nameEn || '').toLowerCase().includes(t)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)))
    .slice(0, 8);
}

function renderManualQuickList() {
  const el = $('#manual-quick-list');
  if (!el || !state.stage) return;
  const q = (state.manualQuery || '').trim();
  const results = manualQuickResults();
  const list = getManual();
  const limit = state.stage.deployLimit || 8;
  const placedIds = new Set(list.map((p) => p.opId));
  const squadIds = new Set(getSquad());
  const cap = squadCap();
  const squadFull = squadIds.size >= cap;
  if (!results.length) {
    el.innerHTML = '<div class="quick-op-empty">No operator matches. Try fewer words or the Chinese name.</div>';
    return;
  }
  const head = q ? `${results.length} match${results.length === 1 ? '' : 'es'} — click to arm, + to bench` : 'Starter operators — click to arm, + to bench';
  el.innerHTML = `<div class="quick-op-head">${esc(head)}</div>` + results.map((op) => {
    const role = classifyOperator(op, D.ranges);
    const placed = placedIds.has(op.id);
    const armed = state.manualOp === op.id;
    const full = list.length >= limit && !placed;
    const canDrag = !placed && !full;
    const inSquad = squadIds.has(op.id);
    return `<div class="quick-op ${placed ? 'placed' : ''} ${armed ? 'armed' : ''}" role="button" tabindex="0" draggable="${canDrag}" data-quick-op="${attr(op.id)}" aria-label="${attr(`${operatorDisplayName(op)}, ${ROLE_INFO[role].label}${placed ? ', placed' : inSquad ? ', in squad, bench' : ''}`)}" title="${placed ? 'Click to select it on the map' : full ? 'Map is full — use + to add to the squad (bench)' : 'Click to arm, or drag onto a map tile'}">
      <span class="class-badge" title="${attr(op.className)}">${esc(classAbbr(op))}</span>
      <span class="quick-op-main"><span class="quick-op-name">${esc(operatorDisplayName(op))}${op.nameEn ? '' : '<span class="cn-tag">中文</span>'}</span><span class="quick-op-sub">${esc(op.subclassName)}${op.nameZh && op.nameZh !== op.name ? ` · ${esc(op.nameZh)}` : ''}</span></span>
      ${rolePill(role)}
      ${placed ? '<span class="tag">Placed</span>' : armed ? '<span class="tag warn">Ready</span>' : inSquad ? '<span class="tag">Squad</span>' : `<button class="btn tiny ghost quick-add" type="button" data-action="squad-add" data-op="${attr(op.id)}" ${squadFull ? 'disabled' : ''} title="${squadFull ? `Squad is full (${cap})` : 'Add to squad without placing (bench)'}" aria-label="Add ${attr(operatorDisplayName(op))} to the squad">+</button>`}
    </div>`;
  }).join('');
}

function renderOpCard(op, { rangeSelect = false, rangeId = null } = {}) {
  const role = classifyOperator(op, D.ranges);
  const curRange = rangeId || chooseRangeId(op, D.ranges, state.rangeByOp[op.id]);
  const { offsets } = getRangeOffsets(op, D.ranges, curRange);
  const s = op.stats;
  const curated = curatedOp(op.id);
  const outliers = [...(op.outliers || [])];
  if (curated?.note) outliers.unshift(curated.note);
  const tags = curated?.tags || [];
  const options = rangeOptionList(op, D.ranges);
  const color = roleColor(role);
  return `
    <div class="op-card">
      <div class="op-card-head">
        <span class="class-badge lg" title="${attr(op.className)}">${esc(classAbbr(op))}</span>
        <div class="op-title">
          <h3>${esc(operatorDisplayName(op))}${op.nameEn ? '' : ' <span class="cn-tag">中文 name</span>'}</h3>
          <p>${esc(op.className)} · ${esc(op.subclassName)} · <span class="rarity">${stars(op.rarity)}</span>${op.nameEn && op.nameZh && op.nameZh !== op.nameEn ? ` · <span lang="zh-CN">${esc(op.nameZh)}</span>` : ''}</p>
        </div>
      </div>
      ${op.description ? `<p class="op-desc">${nl2br(op.description)}</p>` : ''}
      <div class="insight-op-meta">
        ${rolePill(role, ROLE_INFO[role].label)}
        <span class="chip">${esc(op.position === 'RANGED' ? 'High-ground unit' : op.position === 'MELEE' ? 'Ground unit' : 'Ground or high ground')}</span>
        ${op.block ? `<span class="chip">Block ${op.block}</span>` : ''}
      </div>
      <div class="stat-grid">
        <div class="stat"><span>HP</span><strong>${s.hp}</strong></div>
        <div class="stat"><span>ATK</span><strong>${s.atk}</strong></div>
        <div class="stat"><span>DEF</span><strong>${s.def}</strong></div>
        <div class="stat"><span>RES</span><strong>${s.res}</strong></div>
        <div class="stat"><span>DP cost</span><strong>${s.dp}</strong></div>
        <div class="stat"><span>Interval</span><strong>${s.interval}s</strong></div>
        <div class="stat"><span>Block</span><strong>${s.block}</strong></div>
        <div class="stat"><span>Redeploy</span><strong>${s.redeploy}s</strong></div>
      </div>
      <div class="range-mini">
        ${rangeMiniSvg(offsets, color, true)}
        <div class="range-info"><strong>Attack range · ${esc(rangeLabel(op, curRange))}</strong>Elite 2, max level base stats. The operator stands on the outlined tile and faces right. Use the map to check the real tile fit.</div>
      </div>
      ${rangeSelect ? `
        <label class="field-label" for="range-select">Range used for the plan</label>
        <select id="range-select">
          ${options.map((o) => `<option value="${attr(o.id)}" ${o.id === curRange ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select>` : ''}
      <div class="afk-box ${op.afk.score < 60 ? 'taps' : ''}"><strong>${esc(op.afk.label)}:</strong> ${esc(op.afk.reason)}</div>
      ${outliers.length ? `<div class="outlier-box">
        <strong>${curated?.note ? 'Class outlier note' : 'Outlier check'}</strong>
        ${outliers.map((x) => `<div style="margin-top:4px">${esc(x)}</div>`).join('')}
        ${tags.length ? `<div class="enemy-traits" style="margin-top:6px">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
        ${curated?.contributor ? `<div class="subtle" style="margin-top:4px;font-size:11px">Note: ${esc(curated.contributor)}</div>` : ''}
      </div>` : ''}
      <div class="skill-list">
        ${op.skills.length ? op.skills.map((sk, i) => {
          const st = sk.stats;
          const hitText = (st.attackScale !== 1 || st.hits > 1) ? ` · Hit ${st.atk} × ${st.attackScale}${st.hits > 1 ? ` × ${st.hits} hits` : ''}` : '';
          const typeCls = sk.skillType === 'AUTO' ? 'good' : sk.skillType === 'PASSIVE' ? 'blue' : 'warn';
          return `<details class="skill-item">
            <summary><span class="skill-name">S${i + 1} · ${esc(sk.name)}</span><span class="tag ${typeCls}">${esc(sk.skillType)}</span><span class="tag">${esc(sk.levelLabel)}</span>${sk.afk ? '<span class="tag">No taps</span>' : '<span class="tag red">Needs tap</span>'}</summary>
            <div class="skill-body">
              <div class="skill-stats">HP ${st.hp} · ATK ${st.atk} · DEF ${st.def} · RES ${st.res} · Block ${st.block} · Interval ${st.interval}s${hitText}${st.targets ? ` · Targets ${st.targets}` : ''}${sk.duration ? ` · Duration ${sk.duration}s` : ''}${sk.spCost ? ` · SP ${sk.spCost}` : ''}</div>
              ${sk.description ? `<div class="skill-desc">${nl2br(sk.description)}</div>` : ''}
              ${rangeSelect && sk.rangeId && D.ranges[sk.rangeId] && sk.rangeId !== curRange ? `<div style="margin-top:6px"><button class="btn tiny" type="button" data-action="use-skill-range" data-range="${attr(sk.rangeId)}">Use this skill's range</button></div>` : ''}
            </div>
          </details>`;
        }).join('') : '<div class="empty-note">No active skill in the data.</div>'}
      </div>
      <p class="roster-hint">Skill stats apply direct skill changes to Elite 2 max-level base stats. Summons, talents and conditional effects are not included.</p>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Stage header and map
// ---------------------------------------------------------------------------

function renderStageHead() {
  const st = state.stage;
  const el = $('#stage-head');
  if (!el || !st) return;
  const hasCnName = !st.nameEn && /[\u3400-\u9fff]/.test(st.nameZh || st.name || '');
  const groupZh = st.groupZh && st.groupZh !== st.group && !String(st.group || '').includes(st.groupZh) ? ` · ${st.groupZh}` : '';
  el.innerHTML = `
    <div class="stage-title-row">
      <div>
        <div class="stage-title">
          <span class="code-badge">${esc(st.code || '—')}</span>
          <div>
            <h1>${esc(st.name)}${hasCnName ? ' <span class="cn-tag">中文 name</span>' : ''}</h1>
            ${st.nameZh && st.nameZh !== st.name ? `<div class="stage-zh" lang="zh-CN">${esc(st.nameZh)}</div>` : ''}
          </div>
        </div>
        ${st.description ? `<p class="stage-desc">${nl2br(st.description)}</p>` : ''}
      </div>
    </div>
    <div class="chips">
      <span class="chip group-chip">${esc((st.group || '') + groupZh)}</span>
      <span class="chip"><strong>${st.totalEnemies}</strong> enemies</span>
      <span class="chip"><strong>${st.waves.length}</strong> wave${st.waves.length === 1 ? '' : 's'}</span>
      <span class="chip"><strong>${st.deployLimit}</strong> deploy slots</span>
      ${(st.tokens || []).length ? `<span class="chip"><strong>${st.tokens.reduce((a, t) => a + (Number(t.count) || 0), 0)}</strong> roadblocks</span>` : ''}
      <span class="chip"><strong>${st.initialCost}</strong> starting DP</span>
      <span class="chip"><strong>${st.routes.length}</strong> route record${st.routes.length === 1 ? '' : 's'} · ${state.stageMeta.geoms.length} path${state.stageMeta.geoms.length === 1 ? '' : 's'}</span>
      ${state.mode === 'manual' ? '<span class="chip warn">Manual setup</span>' : '<span class="chip good">AFK-first advice</span>'}
    </div>
  `;
}

function renderMapToggles() {
  const el = $('#map-toggles');
  if (!el || !state.stage) return;
  const hasRanged = getCtx().rangedSpawns.length > 0;
  el.innerHTML = `
    <label class="toggle ${state.showRoutes ? 'on' : ''}" title="Show enemy routes"><input type="checkbox" data-toggle="routes" ${state.showRoutes ? 'checked' : ''}> Routes</label>
    <label class="toggle ${state.showReach ? 'on' : ''} ${hasRanged ? '' : 'subtle'}" title="${hasRanged ? 'Show tiles that ranged enemies can hit' : 'No ranged enemy on this stage'}"><input type="checkbox" data-toggle="reach" ${state.showReach ? 'checked' : ''}> Enemy reach</label>
    <button class="btn small" type="button" data-action="download-image" title="Save the map and placements as a PNG image">Save image</button>
  `;
}

function renderMapLegend() {
  const el = $('#map-legend');
  if (!el || !state.stage) return;
  const sel = selectedPlacement();
  const hasRanged = getCtx().rangedSpawns.length > 0;
  const legend = [
    ['ground', 'Ground (melee)'], ['high', 'High ground (ranged)'], ['path', 'Enemy path (no deploy)'], ['wall', 'Non-deployable'],
    ['spawn', 'Spawn'], ['goal', 'Goal'], ['hole', 'Hole'], ['heal', 'Healing tile'],
  ];
  if (hasRanged) legend.push(['reach', 'Enemy reach']);
  if (state.showRoutes) legend.push(['route', 'Enemy route']);
  if (sel) legend.push(['range', `${ROLE_INFO[sel.role].short} range`]);
  const swatches = legend.map(([k, label]) => {
    const style = k === 'range' && state.mode === 'manual' && sel ? ` style="background:${esc(sel.color)}33;outline:1px solid ${esc(sel.color)}"` : '';
    return `<span class="legend-item"><span class="legend-swatch ${k}"${style}></span>${label}</span>`;
  }).join('');
  const roleLegend = state.mode === 'manual'
    ? '<span class="legend-item"><span class="legend-swatch manual-dot"></span>Marker colour = deploy step</span>'
    : `<span class="legend-item"><span class="role-pill lane">L</span> lane</span>`
      + `<span class="legend-item"><span class="role-pill healer">H</span> healer</span>`
      + `<span class="legend-item"><span class="role-pill dps">R</span> ranged</span>`;
  el.innerHTML = swatches + roleLegend
    + '<span class="legend-item"><span class="role-pill red">!</span> red dot = last deployed</span>';
}

function tileLabel(t) {
  switch (t.kind) {
    case 'ground': return ['G', ''];
    case 'high': return ['H', ''];
    case 'flex': return ['F', ''];
    case 'path': return ['·', ''];
    case 'spawn': return ['S', 'spawn'];
    case 'goal': return ['★', 'goal'];
    case 'hole': return ['○', 'special'];
    case 'heal': return ['+', 'special'];
    case 'teleport': return ['T', 'special'];
    default: return ['', ''];
  }
}

function renderMap() {
  const wrap = $('#map-wrap');
  const sub = $('#map-sub');
  const st = state.stage, plan = state.plan;
  if (!wrap || !st || (state.mode !== 'manual' && !plan)) return;
  const ctx = getCtx();
  const w = st.width, h = st.height, cell = 64;
  const padL = 34, padT = 30, padR = 10, padB = 10;
  const W = padL + w * cell + padR, H = padT + h * cell + padB;
  const cx = (c) => padL + c * cell + cell / 2;
  const cy = (r) => padT + r * cell + cell / 2;
  const sel = selectedPlacement();
  const selId = sel?.id || null;
  const baitId = plan?.bait?.placementId || null;
  wrap.classList.toggle('manual', state.mode === 'manual');

  if (sub) sub.textContent = `${w} × ${h} tiles · ${state.stageMeta.geoms.length} enemy path${state.stageMeta.geoms.length === 1 ? '' : 's'} · ${ctx.rangedSpawns.length} ranged spawn${ctx.rangedSpawns.length === 1 ? '' : 's'}`;
  const hint = $('#map-hint');
  if (hint) hint.textContent = state.mode === 'manual'
    ? 'Manual: pick an operator, click a glowing tile or pin. Click a badge for its menu. Columns are numbers from left to right, rows are letters from the bottom up.'
    : 'Click a badge to see why that tile scored well. Columns are numbers from left to right, rows are letters from the bottom up.';

  const hasHot = state.selectedRoute != null || state.selectedEnemy != null;
  const enemyRouteIds = state.selectedEnemy ? new Set(st.spawns.filter((s) => s.e === state.selectedEnemy).map((s) => s.route)) : null;
  const isHotGeom = (g) => state.selectedRoute != null ? g.ids.includes(state.selectedRoute) : (enemyRouteIds ? g.ids.some((id) => enemyRouteIds.has(id)) : false);

  let svg = `<svg id="map-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Map of stage ${attr(st.code)} with tile types, enemy routes and ${state.mode === 'manual' ? 'your manual placements' : 'suggested placements'}">
    <defs>
      <pattern id="fireHatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="8" height="8" fill="rgba(255,120,120,.06)"></rect>
        <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(255,120,120,.42)" stroke-width="2"></line>
      </pattern>
      <pattern id="holePattern" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(135)">
        <line x1="0" y1="0" x2="0" y2="7" stroke="#2b3442" stroke-width="2"></line>
      </pattern>
    </defs>`;

  // Column and row labels.
  for (let c = 0; c < w; c++) svg += `<text class="grid-label" x="${cx(c)}" y="${padT - 12}" text-anchor="middle">${colNumber(c)}</text>`;
  for (let r = 0; r < h; r++) svg += `<text class="grid-label" x="${padL - 15}" y="${cy(r) + 3}" text-anchor="end">${rowLetter(r, h)}</text>`;

  // Tile layer.
  st.tiles.forEach((t, idx) => {
    const r = Math.floor(idx / w), c = idx % w;
    const x = padL + c * cell, y = padT + r * cell;
    svg += `<rect class="tile-rect tile-${t.kind}" x="${x}" y="${y}" width="${cell}" height="${cell}" data-idx="${idx}"></rect>`;
    if (t.kind === 'hole') svg += `<rect x="${x + 1}" y="${y + 1}" width="${cell - 2}" height="${cell - 2}" fill="url(#holePattern)" pointer-events="none"></rect>`;
    const [label, labelCls] = tileLabel(t);
    if (label) svg += `<text class="tile-label ${labelCls}" x="${x + 7}" y="${y + 14}" pointer-events="none">${esc(label)}</text>`;
  });

  // Derived enemy ranged reach.
  if (state.showReach) {
    for (let idx = 0; idx < ctx.N; idx++) {
      if (ctx.underFire[idx] > 0) {
        const r = Math.floor(idx / w), c = idx % w;
        svg += `<rect class="fire-reach" x="${padL + c * cell}" y="${padT + r * cell}" width="${cell}" height="${cell}" fill="url(#fireHatch)"></rect>`;
      }
    }
  }

  // Routes.
  if (state.showRoutes) {
    const geoms = [...state.stageMeta.geoms].sort((a, b) => Number(isHotGeom(a)) - Number(isHotGeom(b)));
    for (const g of geoms) {
      const hot = hasHot && isHotGeom(g);
      const dim = hasHot && !hot;
      if (!g.path?.length) continue;
      const pts = g.path.map(([r, c]) => `${cx(c)},${cy(r)}`).join(' ');
      svg += `<polyline class="route-line ${hot ? 'hot' : ''} ${dim ? 'dim' : ''}" points="${pts}" stroke="${g.color}" stroke-width="${hot ? 7.5 : 4.5}" opacity="${hot ? 0.98 : 0.68}" style="color:${g.color}"></polyline>`;
    }
    for (const g of geoms) {
      const hot = hasHot && isHotGeom(g);
      const dim = hasHot && !hot;
      const opacity = dim ? 0.22 : 1;
      const first = g.path[0], last = g.path[g.path.length - 1];
      const [sr, sc] = first, [gr, gc] = last;
      svg += `<g opacity="${opacity}"><title>Route ${g.ids.join(', ')}: spawn ${tileRef(sr, sc, state.stage.height)} to goal ${tileRef(gr, gc, state.stage.height)}</title>
        <circle class="route-spawn" cx="${cx(sc)}" cy="${cy(sr)}" r="${hot ? 12 : 10}" fill="${g.color}"></circle>
        <text class="route-spawn-label" x="${cx(sc)}" y="${cy(sr) + 3.5}" text-anchor="middle">${g.ids[0]}</text>
        <rect class="goal-mark" x="${cx(gc) - 6}" y="${cy(gr) - 6}" width="12" height="12" rx="2" transform="rotate(45 ${cx(gc)} ${cy(gr)})" fill="${g.color}"></rect>
      </g>`;
    }
  }

  // Selected range.
  if (sel) {
    const col = sel.isManual ? sel.color : roleColor(sel.role);
    for (const idx of sel.rangeSet || []) {
      const r = Math.floor(idx / w), c = idx % w;
      if (sel.isManual) {
        svg += `<rect class="range-cell manual-range" x="${padL + c * cell + 3}" y="${padT + r * cell + 3}" width="${cell - 6}" height="${cell - 6}" rx="11" fill="${col}" stroke="${col}" fill-opacity="0.2" stroke-opacity="0.85" stroke-width="1.8"></rect>`;
      } else {
        svg += `<rect class="range-cell ${sel.role}" x="${padL + c * cell + 3}" y="${padT + r * cell + 3}" width="${cell - 6}" height="${cell - 6}" rx="11" fill-opacity="0.24" stroke-opacity="0.78" stroke-width="1.7"></rect>`;
      }
    }
    // Targets this operator covers, or friendly tiles that cover the selected tile. (Auto plans only.)
    if (!sel.isManual) {
      const marks = sel.role === 'lane' ? (sel.coveredBy || []) : (sel.covers || []);
      for (const q of marks) {
        const qx = cx(q.tile.c), qy = cy(q.tile.r);
        if (sel.role === 'lane') {
          svg += `<circle class="cover-ring" cx="${qx}" cy="${qy}" r="22" stroke="${roleColor(q.role)}"></circle>`;
        } else {
          const c2 = q.role === 'lane' ? roleColor('lane') : '#ffffff';
          svg += `<circle class="target-ring" cx="${qx}" cy="${qy}" r="21" stroke="${c2}" opacity="0.9"></circle>`;
        }
      }
    }
    const tx = padL + sel.tile.c * cell, ty = padT + sel.tile.r * cell;
    svg += `<rect class="selected-tile" x="${tx + 2}" y="${ty + 2}" width="${cell - 4}" height="${cell - 4}" rx="10"></rect>`;
  }

  // Placement badges.
  if (state.mode === 'manual') {
    const list = getManual();
    const limit = st.deployLimit || 8;
    const actingId = !state.view ? (state.moving || state.manualOp) : null;
    const armed = D.opMap[actingId];
    const occupied = new Set(list.filter((p) => p.opId !== state.moving).map((p) => p.r * w + p.c));
    if (armed && (state.moving || (list.length < limit && !list.some((p) => p.opId === armed.id)))) {
      st.tiles.forEach((t, idx) => {
        if (occupied.has(idx) || !manualTileOk(armed, idx)) return;
        const r = Math.floor(idx / w), c = idx % w;
        svg += `<rect class="place-hint" x="${padL + c * cell + 4}" y="${padT + r * cell + 4}" width="${cell - 8}" height="${cell - 8}" rx="10" pointer-events="none"></rect>`;
      });
    }
    if (armed && state.manualOp && state.showPins && !state.view && list.length < limit && !list.some((p) => p.opId === armed.id)) {
      manualSuggestions().forEach((s, i) => {
        const x = cx(s.c), y = cy(s.r);
        svg += `<g class="suggest-marker" data-manual-suggest-idx="${s.idx}" transform="translate(${x}, ${y})" tabindex="0" role="button" aria-label="${attr(`Suggested tile ${i + 1}, ${tileRef(s.r, s.c, state.stage.height)}, score ${s.score}`)}">
          <title>${esc(`Suggested tile ${i + 1} ${tileRef(s.r, s.c, state.stage.height)} · score ${s.score} · ${s.why || ''}`)}</title>
          <circle r="15"></circle>
          <text x="0" y="4.5" text-anchor="middle">${i + 1}</text>
        </g>`;
      });
    }
  } else {
    const suggestions = allSuggestions();
    for (const p of suggestions) {
      const info = ROLE_INFO[p.role];
      const x = cx(p.tile.c), y = cy(p.tile.r);
      const mw = 44, mh = 30;
      const selected = p.id === selId;
      const isBait = p.id === baitId;
      svg += `<g class="placement ${selected ? 'selected' : ''}" data-suggestion-id="${attr(p.id)}" transform="translate(${x - mw / 2}, ${y - mh / 2})" tabindex="0" role="button" aria-label="${attr(`${p.opName}, ${info.label}, tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}, score ${p.score}`)}">
        <title>${esc(`${p.opName} · ${info.label} · tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)} · score ${p.score}`)}</title>
        <rect class="marker-bg" width="${mw}" height="${mh}" rx="9" fill="${info.color}"></rect>
        <text class="marker-text" x="${mw / 2}" y="20" text-anchor="middle">${info.letter}${p.rank}</text>
        ${isBait ? `<circle class="bait-dot" cx="${mw - 2}" cy="2" r="7.5"></circle><text class="bait-label" x="${mw - 2}" y="5" text-anchor="middle">!</text>` : ''}
      </g>`;
    }
  }

  svg += '</svg>';
  wrap.innerHTML = `<div class="tech-map-inner">${svg}<div id="tech-markers"></div></div>`;
  renderTechMarkers();
  renderTechEditor();
}

// ---------------------------------------------------------------------------
// Same placement system as the simple view: chips, drag facing, squad bar, card
// ---------------------------------------------------------------------------

const debouncedTechPersist = debounce(() => { saveManualStore(); writeHash(); }, 250);

function techFacingName(f) { return FACING_LABELS[[0, 1, 2, 3].includes(Number(f)) ? Number(f) : 0]; }

function renderTechMarkers() {
  const el = $('#tech-markers'), st = state.stage;
  if (!el || !st) return;
  if (state.mode !== 'manual') { el.innerHTML = ''; return; }
  const w = st.width, h = st.height;
  const W = 34 + w * 64 + 10, H = 30 + h * 64 + 10;
  const px = (c) => `${(((34 + c * 64 + 32) / W) * 100).toFixed(3)}%`;
  const py = (r) => `${(((30 + r * 64 + 32) / H) * 100).toFixed(3)}%`;
  el.innerHTML = getManual().map((p, i) => {
    const op = D.opMap[p.opId];
    if (!op) return '';
    const role = classifyOperator(op, D.ranges);
    const f = [0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0;
    const sel = state.manualSelected === p.opId ? 'selected' : '';
    const token = isTokenOp(op);
    const nm = operatorDisplayName(op);
    return `<button class="op-chip ${sel}" type="button" data-manual-id="${attr(p.opId)}" style="left:${px(p.c)};top:${py(p.r)};--role-color:${ROLE_COLORS[role]}" title="${attr(nm)}" aria-label="${attr(token ? `${nm}, roadblock, deploy step ${i + 1}` : `${nm}, deploy step ${i + 1}, facing ${techFacingName(f)}`)}"><span class="op-chip-order">${i + 1}</span><span class="op-chip-name">${esc(opChipName(op, nm))}</span>${token ? '' : `<svg class="face-arrow" viewBox="0 0 10 10" style="transform:rotate(${f * 90}deg)" aria-hidden="true"><path d="M1.5 1 L9 5 L1.5 9 Z"></path></svg>`}</button>`;
  }).join('');
  const inner = el.parentElement;
  if (inner && inner.clientWidth > 0) {
    const scale = inner.clientWidth / W;
    inner.style.setProperty('--chip-max', `${Math.round(Math.max(84, Math.min(140, 64 * scale * 2.2)))}px`);
    initMarquees(el);
  }
}

function renderTechEditor() {
  const el = $('#tech-overlays');
  if (!el) return;
  if (state.view || state.mode !== 'manual' || !state.stage) { el.innerHTML = ''; return; }
  if (state.moving) {
    const op = D.opMap[state.moving];
    if (!op) { state.moving = null; el.innerHTML = ''; return; }
    el.innerHTML = `<div class="op-editor"><div class="editor-head"><strong class="editor-name">${esc(operatorDisplayName(op))}</strong><span class="editor-sub">Tap a new tile</span><button class="ed-x" type="button" data-action="tech-close" aria-label="Cancel">×</button></div></div>`;
    return;
  }
  const list = getManual();
  const i = state.manualSelected ? list.findIndex((p) => p.opId === state.manualSelected) : -1;
  if (i >= 0) {
    const p = list[i], op = D.opMap[p.opId];
    if (!op) { el.innerHTML = ''; return; }
    const role = classifyOperator(op, D.ranges);
    if (op.token) {
      el.innerHTML = `<div class="op-editor" style="--role-color:${ROLE_COLORS[role]}">
      <div class="editor-head"><span class="editor-order">${i + 1}</span><strong class="editor-name">${esc(operatorDisplayName(op))}</strong><span class="editor-sub">Roadblock · ${tileRef(p.r, p.c, state.stage.height)}</span><button class="ed-x" type="button" data-action="tech-close" aria-label="Close">×</button></div>
      <div class="editor-row"><span class="ed-hint">Roadblocks do not face and do not use skills.</span></div>
      <input class="editor-note" type="text" maxlength="80" placeholder="Note" value="${attr(p.note || '')}" data-tech-note="${attr(p.opId)}" aria-label="Note for ${attr(operatorDisplayName(op))}" autocomplete="off">
      <div class="editor-row actions"><button class="ed-btn" type="button" data-action="tech-earlier" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} title="Earlier" aria-label="Move earlier">◀</button><button class="ed-btn" type="button" data-action="tech-later" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} title="Later" aria-label="Move later">▶</button><button class="ed-btn" type="button" data-action="tech-move" data-op="${attr(p.opId)}">Move</button><button class="ed-btn danger" type="button" data-action="tech-retreat" data-op="${attr(p.opId)}" title="Remove this roadblock">Remove</button></div>
    </div>`;
      return;
    }
    const skills = op.skills || [];
    const activeSkill = Number.isInteger(p.skill) && skills[p.skill] ? p.skill : (skills.length ? 0 : null);
    const sk = activeSkill != null ? skills[activeSkill] : null;
    const typeLabel = { PASSIVE: 'Passive · always on', AUTO: 'Auto trigger', MANUAL: 'Manual tap' };
    const f = [0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0;
    const skillBtns = skills.map((s, k) => {
      const tip = `S${k + 1} · ${s.name || 'Skill'} · ${typeLabel[s.skillType] || s.skillType || 'Skill'}`;
      return `<button class="ed-btn ${k === activeSkill ? 'active' : ''}" type="button" data-action="tech-skill" data-op="${attr(p.opId)}" data-skill="${k}" title="${attr(tip)}" aria-pressed="${k === activeSkill}">S${k + 1}</button>`;
    }).join('');
    const zh = op.nameZh && op.nameZh !== operatorDisplayName(op) ? op.nameZh : '';
    el.innerHTML = `<div class="op-editor" style="--role-color:${ROLE_COLORS[role]}">
      <div class="editor-head"><span class="editor-order">${i + 1}</span><strong class="editor-name">${esc(operatorDisplayName(op))}</strong>${zh ? `<span class="editor-sub">${esc(zh)}</span>` : ''}<button class="ed-x" type="button" data-action="tech-close" aria-label="Close">×</button></div>
      <div class="editor-row"><span class="ed-label">Facing</span>${[[3, '↑', 'Up'], [2, '←', 'Left'], [0, '→', 'Right'], [1, '↓', 'Down']].map(([fv, ch, lab]) => `<button class="ed-btn face ${f === fv ? 'active' : ''}" type="button" data-action="tech-facing" data-op="${attr(p.opId)}" data-facing="${fv}" aria-label="Face ${lab}" title="Face ${lab}">${ch}</button>`).join('')}<span class="ed-hint">or drag on the map</span></div>
      ${skills.length ? `<div class="editor-row"><span class="ed-label">Skill</span>${skillBtns}<span class="ed-skillname">${sk ? esc(`S${activeSkill + 1} ${sk.name || ''}`) : ''}</span></div><div class="editor-skilltype">${sk ? esc(typeLabel[sk.skillType] || sk.skillType || '') : ''}</div>` : ''}
      <input class="editor-note" type="text" maxlength="80" placeholder="Note" value="${attr(p.note || '')}" data-tech-note="${attr(p.opId)}" aria-label="Note for ${attr(operatorDisplayName(op))}" autocomplete="off">
      <div class="editor-row actions"><button class="ed-btn" type="button" data-action="tech-earlier" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} title="Earlier" aria-label="Move earlier">◀</button><button class="ed-btn" type="button" data-action="tech-later" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} title="Later" aria-label="Move later">▶</button><button class="ed-btn" type="button" data-action="tech-move" data-op="${attr(p.opId)}">Move</button><button class="ed-btn danger" type="button" data-action="tech-retreat" data-op="${attr(p.opId)}" title="Retreat this operator">Retreat</button></div>
    </div>`;
    return;
  }
  if (state.manualOp) {
    const op = D.opMap[state.manualOp];
    if (!op) { el.innerHTML = ''; return; }
    if (op.token) { el.innerHTML = `<div class="op-editor"><div class="editor-head"><strong class="editor-name">${esc(operatorDisplayName(op))}</strong><span class="editor-sub">Tap a ground tile</span><button class="ed-x" type="button" data-action="tech-close" aria-label="Cancel">×</button></div></div>`; return; }
    el.innerHTML = `<div class="op-editor"><div class="editor-head"><strong class="editor-name">${esc(operatorDisplayName(op))}</strong><span class="editor-sub">Tap a tile</span><button class="ed-x" type="button" data-action="tech-close" aria-label="Cancel">×</button></div><div class="editor-row actions"><button class="ed-btn ${state.showPins ? 'active' : ''}" type="button" data-action="tech-pins" aria-pressed="${state.showPins}">Archetypes might go here</button><button class="ed-btn danger" type="button" data-action="tech-squad-remove" data-op="${attr(op.id)}">Remove</button></div></div>`;
    return;
  }
  el.innerHTML = '';
}

function renderTechSquadBar() {
  const el = $('#tech-squad-bar'), st = state.stage;
  if (!el) return;
  if (!st || state.mode !== 'manual') { el.innerHTML = ''; return; }
  const list = getManual();
  const placedIdx = new Map(list.map((p, i) => [p.opId, i]));
  const bench = getBenchOps();
  const canEdit = !state.view;
  const parts = [];
  for (const [opId, i] of placedIdx) {
    const op = D.opMap[opId];
    if (!op) continue;
    const role = classifyOperator(op, D.ranges);
    const cls = ['portrait', 'placed', state.manualSelected === opId ? 'selected' : '', state.manualOp === opId ? 'armed' : ''].join(' ');
    parts.push(`<button class="${cls}" type="button" style="--role-color:${ROLE_COLORS[role]}" data-tech-squad-op="${attr(opId)}" ${canEdit ? 'data-placed="1"' : ''} aria-label="${attr(`${operatorDisplayName(op)}, deploy ${i + 1}`)}"><span class="p-order">${i + 1}</span><span class="p-name">${esc(operatorDisplayName(op))}</span></button>`);
  }
  for (const op of bench) {
    const cls = ['portrait', 'bench', state.manualOp === op.id && canEdit ? 'armed' : ''].join(' ');
    parts.push(`<button class="${cls}" type="button" data-tech-squad-op="${attr(op.id)}" aria-label="${attr(`${operatorDisplayName(op)}, bench`)}"><span class="p-name">${esc(operatorDisplayName(op))}</span></button>`);
  }
  if (canEdit) {
    const armedOp = D.opMap[state.manualOp];
    for (const t of tokenSummary(st, list, D.opMap)) {
      if (t.left <= 0) continue;
      const armed = isTokenOp(armedOp) && armedOp.tokenId === t.id;
      parts.push(`<button class="portrait token-add ${armed ? 'armed' : ''}" type="button" data-action="token-place" data-token="${attr(t.id)}" aria-label="${attr(`${t.name}, ${t.left} of ${t.count} left`)}" title="${attr(`${t.name}: ${t.left} of ${t.count} left. Tap, then tap a ground tile.`)}"><span class="p-token-count">×${t.left}</span><span class="p-name">${esc(t.name)}</span></button>`);
    }
  }
  const addBtn = canEdit ? '<button class="portrait add" type="button" data-action="tech-open-op" aria-label="Add operator">+</button>' : '';
  const suggestBtn = canEdit ? '<button class="bar-btn" type="button" data-action="tech-suggest" title="Auto-place the squad. Beta and very experimental.">Suggest</button>' : '';
  el.innerHTML = `${suggestBtn}<div class="squad-strip" id="tech-squad-strip">${parts.join('')}${addBtn}</div>`;
}

function selectManualOp(opId, { toggle = false } = {}) {
  const list = getManual();
  if (state.view) {
    if (list.some((p) => p.opId === opId)) { state.manualSelected = opId; state.opMenuOpen = false; renderAll(); }
    return;
  }
  if (toggle && state.manualSelected === opId && !state.moving) {
    state.manualSelected = null; state.showPins = false; state.opMenuOpen = false; renderAll(); return;
  }
  state.manualSelected = opId; state.manualOp = null; state.moving = null; state.showPins = false; state.opMenuOpen = false;
  renderAll();
}

// Right-click / long-press menu for squad bar portraits and map badges.
function openSquadContextMenu(el, x, y) {
  if (state.view || state.mode !== 'manual') return false;
  const opId = el.dataset.techSquadOp || el.dataset.manualId;
  if (!opId || !D.opMap[opId]) return false;
  const placed = getManual().some((p) => p.opId === opId);
  if (isTokenOp(D.opMap[opId])) {
    if (!placed) return false;
    return showMenu([
      { key: 'edit', label: 'Edit on map' },
      null,
      { key: 'retreat', label: 'Remove from map', danger: true },
    ], x, y, (key) => {
      if (key === 'edit') selectManualOp(opId);
      else if (key === 'retreat') removeManual(opId);
    });
  }
  const items = placed
    ? [
        { key: 'edit', label: 'Edit on map' },
        { key: 'retreat', label: 'Retreat to bench' },
        null,
        { key: 'remove', label: 'Remove from squad', danger: true },
      ]
    : [
        { key: 'place', label: 'Place on map' },
        null,
        { key: 'remove', label: 'Remove from squad', danger: true },
      ];
  return showMenu(items, x, y, (key) => {
    if (key === 'edit') selectManualOp(opId);
    else if (key === 'retreat') removeManual(opId);
    else if (key === 'place') armManualOp(opId);
    else if (key === 'remove') techRemoveFromSquad(opId);
  });
}

function onTechPortraitClick(opId) {
  if (ui.suppressClick) return;
  const list = getManual();
  const i = list.findIndex((p) => p.opId === opId);
  if (state.view) { selectManualOp(opId); return; }
  if (i >= 0) { selectManualOp(opId, { toggle: true }); return; }
  if (state.manualOp === opId) { state.manualOp = null; state.showPins = false; renderAll(); return; }
  if (list.length >= (state.stage.deployLimit || 8)) { toast('Map is full. Remove or move an operator first.'); return; }
  state.manualOp = opId; state.manualSelected = null; state.moving = null; state.opMenuOpen = false; state.showPins = false;
  if (!getSquad().includes(opId)) state.squadByStage[state.stageId] = [...getSquad(), opId];
  ui.manualSuggestCache = null;
  renderAll();
}

function techTileClick(idx) {
  const st = state.stage;
  if (!st || state.mode !== 'manual' || !Number.isInteger(idx)) return;
  const list = getManual();
  const r = Math.floor(idx / st.width), c = idx % st.width;
  const occ = list.find((p) => p.r === r && p.c === c);
  if (state.view) {
    if (occ) { state.manualSelected = occ.opId; state.opMenuOpen = false; renderAll(); }
    return;
  }
  if (state.moving) {
    const mId = state.moving, op = D.opMap[mId], i = list.findIndex((p) => p.opId === mId);
    if (!op || i < 0) { state.moving = null; state.manualSelected = null; renderAll(); return; }
    if (!manualTileOk(op, idx)) { toast(`${operatorDisplayName(op)} needs a ${op.position === 'RANGED' ? 'high-ground' : 'ground'} tile.`); return; }
    if (list.some((p) => p.r === r && p.c === c && p.opId !== mId)) { toast('That tile is taken.'); return; }
    list[i].r = r; list[i].c = c;
    state.manualByStage[state.stageId] = list;
    state.moving = null; state.manualSelected = mId; state.opMenuOpen = false; state.showPins = false;
    ui.manualSuggestCache = null;
    saveManualStore(); renderAll();
    toast('Moved.');
    return;
  }
  if (state.manualOp) {
    const op = D.opMap[state.manualOp];
    if (!op) { state.manualOp = null; renderAll(); return; }
    if (occ) { state.manualOp = null; state.showPins = false; selectManualOp(occ.opId); return; }
    if (!manualTileOk(op, idx)) { toast(`${operatorDisplayName(op)} needs a ${op.position === 'RANGED' ? 'high-ground' : 'ground'} tile.`); return; }
    if (list.length >= (st.deployLimit || 8)) { toast('Map is full.'); return; }
    placeManualAt(idx);
    return;
  }
  if (occ) { selectManualOp(occ.opId); return; }
  if (state.manualSelected) { state.manualSelected = null; state.showPins = false; renderAll(); }
}

function techRemoveFromSquad(opId) {
  if (state.view) return;
  state.manualByStage[state.stageId] = getManual().filter((p) => p.opId !== opId);
  state.squadByStage[state.stageId] = getSquad().filter((id) => id !== opId);
  if (state.manualOp === opId) state.manualOp = null;
  if (state.manualSelected === opId) state.manualSelected = null;
  if (state.moving === opId) state.moving = null;
  state.showPins = false;
  ui.manualSuggestCache = null;
  saveSquadStore(); saveManualStore(); renderAll();
  const op = D.opMap[opId];
  toast(`${op ? operatorDisplayName(op) : 'Operator'} removed.`);
}

function setTechFacing(opId, facing) {
  const p = getManual().find((x) => x.opId === opId);
  if (!p || ![0, 1, 2, 3].includes(facing)) return;
  p.facing = facing;
  saveManualStore(); renderAll();
}

function setTechSkill(opId, skillIndex) {
  const list = getManual();
  const p = list.find((x) => x.opId === opId);
  const op = D.opMap[opId];
  if (!p || !op || !op.skills?.[skillIndex]) return;
  p.skill = skillIndex;
  state.manualSelected = opId; state.manualOp = null; state.showPins = false;
  ui.manualSuggestCache = null;
  saveManualStore(); renderAll();
}

function techMoveTo(opId, toIndex) {
  const list = getManual();
  const from = list.findIndex((p) => p.opId === opId);
  if (from < 0) return;
  const to = Math.max(0, Math.min(list.length - 1, toIndex));
  if (from === to) return;
  const [p] = list.splice(from, 1);
  list.splice(to, 0, p);
  state.manualByStage[state.stageId] = list;
  state.manualSelected = opId; state.showPins = false;
  ui.manualSuggestCache = null;
  saveManualStore(); renderAll();
  toast(`Step ${to + 1}.`);
}

function techRouteWeights() {
  if (ui.routeW && ui.routeW.stageId === state.stageId) return ui.routeW.arr;
  const st = state.stage, w = st.width, N = w * st.height;
  const arr = new Float64Array(N);
  for (const rt of st.routes || []) for (const [r, c] of rt.path || []) arr[r * w + c] += 1;
  ui.routeW = { stageId: state.stageId, arr };
  return arr;
}

function techBestFacing(op, r, c, rangeId) {
  const weights = techRouteWeights(), st = state.stage;
  let best = 0, bestScore = -1;
  for (let f = 0; f < 4; f++) {
    let score = 0;
    for (const idx of facingRangeSet(op, rangeId, r * st.width + c, f, st.width, st.height)) score += weights[idx] || 0;
    if (score > bestScore + 1e-9) { bestScore = score; best = f; }
  }
  return best;
}

function techSuggest() {
  if (state.view) return;
  const st = state.stage;
  if (!st) return;
  const limit = st.deployLimit || 8;
  const squad = getSquad().slice(0, limit).map((id) => D.opMap[id]).filter(Boolean);
  if (!squad.length) { toast('Add operators first.'); return; }
  const groups = { lane: [], healer: [], dps: [] };
  for (const op of squad) groups[classifyOperator(op, D.ranges)].push(op);
  let plan;
  try { plan = planStage({ stage: st, enemies: D.enemies, ranges: D.ranges, groups, single: false, alternatives: 1 }); } catch { toast('Could not plan this stage.'); return; }
  const all = [];
  for (const role of ['lane', 'healer', 'dps']) all.push(...(plan.groups?.[role] || []));
  const seen = new Set();
  const out = [];
  for (const s of plan.deployOrder || []) {
    if (!D.opMap[s.opId] || seen.has(s.opId)) continue;
    const op = D.opMap[s.opId];
    const pl = (plan.groups?.[s.role] || []).find((x) => x.id === s.placementId) || all.find((x) => x.opId === s.opId);
    const rangeId = pl?.rangeId || chooseRangeId(op, D.ranges);
    out.push({ opId: s.opId, r: s.tile.r, c: s.tile.c, time: null, facing: techBestFacing(op, s.tile.r, s.tile.c, rangeId), skill: op.skills?.length ? 0 : null, note: '' });
    seen.add(s.opId);
  }
  if (!out.length) { toast('No tiles found for this squad.'); return; }
  const prev = new Map(getManual().map((p) => [p.opId, p]));
  for (const p of out) {
    const old = prev.get(p.opId);
    if (old && old.r === p.r && old.c === p.c) {
      if (old.note) p.note = old.note;
      if (old.skill != null) p.skill = old.skill;
    }
  }
  // Roadblocks stay where they are and keep their deploy slots.
  const tokenKeep = getManual().filter((p) => isTokenOp(D.opMap[p.opId]));
  const placed = [...out.slice(0, Math.max(0, limit - tokenKeep.length)), ...tokenKeep];
  state.manualByStage[state.stageId] = placed;
  state.manualSelected = placed[0]?.opId || null;
  state.manualOp = null; state.moving = null; state.showPins = false; state.opMenuOpen = false;
  ui.manualSuggestCache = null;
  saveManualStore(); renderAll();
  toast(`Placed ${placed.length - tokenKeep.length} of ${squad.length}. Suggest is very experimental: check every tile.`, 3600);
}

// Drag a map chip to set facing, like Arknights.
const techFaceDrag = { opId: null, el: null, active: false, startX: 0, startY: 0, facing: -1 };
function clearTechFaceDrag() {
  techFaceDrag.el?.classList.remove('dragging-face');
  techFaceDrag.opId = null; techFaceDrag.el = null; techFaceDrag.active = false; techFaceDrag.facing = -1;
}
function onTechMarkerDown(e) {
  if (state.view || state.mode !== 'manual' || state.moving) return;
  const el = e.target.closest('.op-chip[data-manual-id]');
  if (!el) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const p = getManual().find((x) => x.opId === el.dataset.manualId);
  if (!p) return;
  const op = D.opMap[p.opId];
  if (!op || op.token) return;
  techFaceDrag.opId = p.opId; techFaceDrag.el = el; techFaceDrag.active = false;
  techFaceDrag.startX = e.clientX; techFaceDrag.startY = e.clientY; techFaceDrag.facing = [0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0;
}
function onTechMarkerMove(e) {
  if (!techFaceDrag.opId) return;
  const dx = e.clientX - techFaceDrag.startX, dy = e.clientY - techFaceDrag.startY;
  const dist = Math.hypot(dx, dy);
  if (!techFaceDrag.active) {
    if (dist < 8) return;
    techFaceDrag.active = true;
    if (state.manualSelected !== techFaceDrag.opId) {
      state.manualSelected = techFaceDrag.opId; state.manualOp = null; state.moving = null; state.showPins = false; state.opMenuOpen = false;
    }
  }
  if (e.cancelable) e.preventDefault();
  if (dist < 8) return;
  const f = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
  if (f === techFaceDrag.facing) return;
  const p = getManual().find((x) => x.opId === techFaceDrag.opId);
  if (!p) return;
  p.facing = f; techFaceDrag.facing = f;
  saveManualStore(); renderAll();
  techFaceDrag.el = document.querySelector(`#tech-markers .op-chip[data-manual-id="${CSS.escape(techFaceDrag.opId)}"]`);
  techFaceDrag.el?.classList.add('dragging-face');
  debouncedTechPersist();
}
function onTechMarkerUp() {
  if (!techFaceDrag.opId) return;
  const active = techFaceDrag.active;
  clearTechFaceDrag();
  if (!active) return;
  ui.suppressClick = true;
  setTimeout(() => { ui.suppressClick = false; }, 60);
  saveManualStore(); renderAll();
}

// Drag a placed portrait in the squad bar to reorder the deploy order.
const techDrag = { active: null, el: null, opId: null, startX: 0, startY: 0, target: -1 };
function clearTechDropMarks() { $$('#tech-squad-bar .portrait.drop-target').forEach((x) => x.classList.remove('drop-target')); }
function endTechDrag(cancelled) {
  if (!techDrag.opId) return;
  const { el, opId, active, target } = techDrag;
  el?.classList.remove('dragging');
  clearTechDropMarks();
  techDrag.opId = null; techDrag.active = null; techDrag.el = null;
  if (cancelled || !active) return;
  ui.suppressClick = true;
  setTimeout(() => { ui.suppressClick = false; }, 80);
  const list = getManual();
  const from = list.findIndex((p) => p.opId === opId);
  if (from < 0 || target < 0 || target >= list.length || target === from) return;
  techMoveTo(opId, target);
}
function onTechPortraitDown(e) {
  if (state.view || state.mode !== 'manual') return;
  const el = e.target.closest('.portrait.placed[data-tech-squad-op]');
  if (!el) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  techDrag.opId = el.dataset.techSquadOp; techDrag.el = el; techDrag.active = false;
  techDrag.startX = e.clientX; techDrag.startY = e.clientY;
  techDrag.target = getManual().findIndex((p) => p.opId === techDrag.opId);
}
function onTechPortraitMove(e) {
  if (!techDrag.opId) return;
  const dx = e.clientX - techDrag.startX, dy = e.clientY - techDrag.startY;
  if (!techDrag.active) {
    if (Math.hypot(dx, dy) < 8) return;
    techDrag.active = true;
    techDrag.el.classList.add('dragging');
  }
  if (e.cancelable) e.preventDefault();
  const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('.portrait.placed[data-tech-squad-op]');
  clearTechDropMarks();
  if (under && under !== techDrag.el) {
    under.classList.add('drop-target');
    techDrag.target = getManual().findIndex((p) => p.opId === under.dataset.techSquadOp);
  }
}
function onTechPortraitUp() { endTechDrag(false); }
function onTechPortraitCancel() { endTechDrag(true); }

// ---------------------------------------------------------------------------
// Sharing and views
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tabs: placement plan
// ---------------------------------------------------------------------------

function renderTabs() {
  const tabs = $('#tabs');
  if (!tabs) return;
  const counts = {
    plan: state.mode === 'manual' ? getManual().length : (state.plan ? (state.plan.single ? 1 : allSuggestions().length) : 0),
    waves: state.stage?.totalEnemies || 0,
    intel: state.stage ? Object.keys(state.stage.enemyCounts || {}).length : 0,
  };
  tabs.innerHTML = TABS.map((t) => `<button class="tab-btn ${state.activeTab === t.key ? 'active' : ''}" type="button" role="tab" aria-selected="${state.activeTab === t.key}" data-tab="${t.key}">${esc(t.label)}<span class="count">${counts[t.key]}</span></button>`).join('');
  renderTabContent();
}

function renderTabContent() {
  const el = $('#tab-content');
  if (!el || !state.stage) return;
  if (state.mode === 'manual') {
    if (state.activeTab === 'waves') el.innerHTML = renderWavesTab();
    else if (state.activeTab === 'intel') el.innerHTML = renderIntelTab();
    else el.innerHTML = renderManualPlanTab();
    return;
  }
  if (!state.plan) return;
  if (state.activeTab === 'waves') el.innerHTML = renderWavesTab();
  else if (state.activeTab === 'intel') el.innerHTML = renderIntelTab();
  else el.innerHTML = renderPlanTab();
}

function suggestionCard(p) {
  const info = ROLE_INFO[p.role];
  const selected = p.id === state.selected;
  const isBait = p.id === state.plan.bait?.placementId;
  return `<button class="suggestion-card ${selected ? 'selected' : ''}" type="button" data-suggestion-id="${attr(p.id)}" style="--role-color:${info.color}">
    <span class="suggestion-head"><span class="mini-marker">${info.letter}${p.rank}</span><span class="suggestion-name">${esc(p.opName)} · ${tileRef(p.tile.r, p.tile.c, state.stage.height)}</span><span class="score-pill">${p.score}</span></span>
    <span class="suggestion-short">${esc(p.shortReason)}</span>
    <span class="suggestion-meta"><span>${esc(p.afkLabel)}</span><span>·</span><span>${p.coveredBy?.length ? `covered by ${p.coveredBy.map((x) => x.opName).join(', ')}` : 'no other cover'}</span>${isBait ? '<span class="bait-flag">· last deployed</span>' : ''}</span>
  </button>`;
}

function renderPlanTab() {
  const plan = state.plan, st = state.stage;
  const single = plan.single;
  const warnings = [...new Set(plan.warnings || [])];
  const steps = plan.deployOrder || [];
  const activeRoles = single ? ROLE_KEYS.filter((r) => plan.groups[r].length) : ROLE_KEYS;
  const roleBlurbs = {
    lane: 'Ground tiles on or next to enemy routes. The strongest holder gets the highest-traffic tile.',
    healer: 'High-ground tiles that cover fighters and stay out of enemy reach.',
    dps: 'High-ground tiles that cover enemy travel, weighted by how dangerous each enemy is.',
  };
  const emptyNotes = {
    lane: 'No ground blocker in this plan. Add a Guard, Defender, Vanguard or other blocking operator.',
    healer: 'No healer in this plan. Add a Medic to get tiles that cover fighters from safety.',
    dps: 'No ranged damage in this plan. Add a Sniper, Caster or other ranged operator.',
  };
  return `
    <div class="plan-top">
      <div>
        <h3>${single ? `${esc(D.opMap[state.oneOp]?.name || 'Operator')}: best tiles` : `Team plan for ${esc(st.code)}`}</h3>
        <p>${single ? 'Three best tiles for this operator. Badge numbers 1–3 are ranks.' : `${plan.deployOrder.length} operators placed. Each badge is one operator's assigned tile.`} A score of 100 means the best available tile for that operator or role on this map. Scores are relative, not a win chance.</p>
      </div>
    </div>
    <div class="insight-actions" style="margin-top:0;margin-bottom:10px">
      <button class="btn small" type="button" data-action="copy-brief" title="Copy a plain-text brief of this stage and plan to paste into any AI chat">Copy for AI</button>
      <button class="btn small" type="button" data-action="download-image">Save image</button>
    </div>
    ${warnings.length ? `<div class="warning-list">${warnings.map((w) => `<div class="warning-item">${esc(w)}</div>`).join('')}</div>` : ''}

    <div class="deploy-section" style="margin-top:0;padding-top:0;border-top:0">
      <div class="role-section-head"><h4>Deploy order</h4><span class="blurb">Last operator down = the one enemy fire is meant to hit</span></div>
      ${steps.length ? `<div class="deploy-list">
        ${steps.map((s) => `<button class="deploy-step ${s.isBait ? 'last' : ''} ${s.placementId === state.selected ? 'selected' : ''}" type="button" data-suggestion-id="${attr(s.placementId)}">
          <span class="step-num">${s.n}</span>
          <span class="step-body">
            <span class="step-title">${esc(s.opName)} ${rolePill(s.role)} ${s.isBait ? `<span class="role-pill red">${s.fire > 0 ? 'Last · takes ranged fire' : 'Last · takes first contact'}</span>` : ''}<span class="cost">${s.cost ? `${s.cost} DP` : ''}${s.cost ? ' · ' : ''}${tileRef(s.tile.r, s.tile.c, state.stage.height)}</span></span>
            <span class="step-reason">${esc(s.reason)}</span>
          </span>
        </button>`).join('')}
      </div>` : '<div class="no-suggestion">No operators are placed yet. Add an operator to the roster or switch to one-operator mode.</div>'}
      <p class="deploy-note">How the last slot is picked: first by how much enemy ranged fire can reach the tile, then by distance to the firing route. If no ranged enemy can hit your side, the ground blocker closest to the enemy route goes last. DP costs are shown; the order assumes you can afford each step when you place it.</p>
    </div>

    ${ROLE_KEYS.filter((r) => activeRoles.includes(r)).map((role) => {
      const info = ROLE_INFO[role];
      const arr = plan.groups[role] || [];
      return `<div class="role-section" style="--role-color:${info.color}">
        <div class="role-section-head"><h4>${rolePill(role, `${info.letter} · ${info.label}`)} ${single && arr.length > 1 ? `${arr.length} ranked tiles` : `${arr.length || 0} placed`}</h4><span class="blurb">${roleBlurbs[role]}</span></div>
        ${arr.length ? `<div class="suggestion-grid">${arr.map((p) => suggestionCard(p)).join('')}</div>` : `<div class="no-suggestion">${emptyNotes[role]}${single ? ` This operator is handled as ${ROLE_INFO[classifyOperator(D.opMap[state.oneOp], D.ranges)].label.toLowerCase()}.` : ''}</div>`}
      </div>`;
    }).join('')}
  `;
}

function renderManualPlanTab() {
  const st = state.stage;
  const list = getManual();
  const squad = getSquad();
  const benchOps = getBenchOps();
  const steps = list.map((p, i) => {
    const v = manualView(p, i);
    if (!v) return '';
    const last = i === list.length - 1;
    return `<button class="deploy-step ${last ? 'last' : ''} ${state.manualSelected === p.opId ? 'selected' : ''}" type="button" data-action="manual-select" data-op="${attr(p.opId)}">
      <span class="step-num" style="background:${v.color};color:#111720">${i + 1}</span>
      <span class="step-body">
        <span class="step-title">${esc(v.opName)} ${rolePill(v.role)} ${last ? '<span class="role-pill red">Last deployed</span>' : ''}<span class="cost">${tileRef(p.r, p.c, state.stage.height)}${p.time != null ? ` · ${Number(p.time).toFixed(1)}s` : ''}</span></span>
        <span class="step-reason">Deploy step ${i + 1}${p.time != null ? ` at ${Number(p.time).toFixed(1)}s` : ' · no time set'} · ${esc(ROLE_INFO[v.role].label)}</span>
      </span>
    </button>`;
  }).join('');
  return `
    <div class="plan-top">
      <div>
        <h3>Manual setup for ${esc(st.code || st.name)}</h3>
        <p>On map ${list.length}/${st.deployLimit || 8} · Squad ${squad.length}/${squadCap()} · Bench ${benchOps.length}. List order is deploy order.</p>
      </div>
    </div>
    ${list.length ? `<div class="deploy-list">${steps}</div>` : '<div class="no-suggestion">Pick an operator in the Manual panel, then click a tile or a pin.</div>'}
    ${benchOps.length ? `<div class="role-section"><div class="role-section-head"><h4>Bench</h4><span class="blurb">In squad, not on the map</span></div><div class="squad-list">${benchOps.map((op) => `<div class="squad-item"><span class="class-badge" title="${attr(op.className)}">${esc(classAbbr(op))}</span><span class="op-main"><span class="op-name">${esc(operatorDisplayName(op))}</span><span class="op-sub">Bench · not on the map</span></span>${rolePill(classifyOperator(op, D.ranges))}<button class="btn tiny" type="button" data-action="squad-place" data-op="${attr(op.id)}" title="Arm to place on the map">Place</button></div>`).join('')}</div></div>` : ''}
    <div class="insight-actions">
      <button class="btn small" type="button" data-action="manual-copy-link">Copy share link</button>
      <button class="btn small" type="button" data-action="manual-copy-seed">Copy seed</button>
      <button class="btn small" type="button" data-action="manual-load-seed">Load seed</button>
      <button class="btn small" type="button" data-action="download-image">Save image (PNG)</button>
      <button class="btn small" type="button" data-action="copy-brief" title="Copy a plain-text brief of this stage and setup to paste into any AI chat">Copy for AI</button>
      ${list.length ? '<button class="btn small ghost" type="button" data-action="manual-clear">Clear map</button>' : ''}
      ${squad.length ? '<button class="btn small ghost danger" type="button" data-action="squad-clear">Clear squad</button>' : ''}
    </div>
    <p class="deploy-note">Share link and seed carry the setup. Setups are saved in this browser per stage.</p>
  `;
}

// ---------------------------------------------------------------------------
// Tabs: wave timeline and stage intel
// ---------------------------------------------------------------------------

function enemyColor(e) {
  if (!e) return '#8fa3ba';
  if (e.traits?.includes('boss')) return '#ff7878';
  if (e.traits?.includes('tanky')) return '#f2b45f';
  if (e.traits?.includes('ranged')) return '#b99cff';
  if (e.traits?.includes('flying')) return '#66d7e6';
  if (e.traits?.includes('stealth')) return '#a8b0bd';
  if (e.traits?.includes('fast')) return '#8fe089';
  return '#8fa3ba';
}

function renderWavesTab() {
  const st = state.stage;
  const spawns = st.spawns || [];
  const maxT = Math.max(10, ...spawns.map((s) => s.t));
  const waves = st.waves || [];
  const selectedKey = state.selectedSpawnKey;
  const trackHtml = waves.map((wv) => {
    const evs = spawns.filter((s) => s.wave === wv.index);
    if (!evs.length) return '';
    const byRoute = new Map();
    for (const s of evs) {
      if (!byRoute.has(s.route)) byRoute.set(s.route, []);
      byRoute.get(s.route).push(s);
    }
    const rows = [...byRoute.entries()].sort((a, b) => a[0] - b[0]).map(([routeId, list]) => {
      const col = routeColor(routeId);
      const dots = list.map((s) => {
        const left = Math.max(1.5, Math.min(98.5, (s.t / maxT) * 100));
        const key = `${s.wave}:${s.route}:${s.t}:${s.e}`;
        const enemy = D.enemies[s.e];
        return `<button class="track-dot ${selectedKey === key ? 'selected' : ''}" type="button" style="left:${left}%;--dot-color:${enemyColor(enemy)}" data-action="pick-spawn" data-route="${s.route}" data-enemy="${attr(s.e)}" data-wave="${s.wave}" data-key="${attr(key)}" title="${timeText(s.t)} · ${attr(enemy?.name || s.e)} · route ${s.route}" aria-label="${timeText(s.t)}, ${attr(enemy?.name || s.e)}, route ${s.route}"></button>`;
      }).join('');
      return `<div class="track-row"><span class="track-label"><span class="track-swatch" style="background:${col}"></span>Route ${routeId}</span><div class="track">${dots}</div></div>`;
    }).join('');
    return `<div class="timeline-wave">
      <div class="timeline-wave-head"><h4>Wave ${wv.index + 1}</h4><span>${evs.length} spaw${evs.length === 1 ? 'n' : 'ns'} · first at ${timeText(Math.min(...evs.map((s) => s.t)))} · ${byRoute.size} route${byRoute.size === 1 ? '' : 's'}</span></div>
      ${rows}
      <div class="track-axis"><span>0s</span><span>${timeText(maxT / 2)}</span><span>${timeText(maxT)}</span></div>
    </div>`;
  }).join('');

  const list = spawns.map((s) => {
    const key = `${s.wave}:${s.route}:${s.t}:${s.e}`;
    const enemy = D.enemies[s.e];
    const col = routeColor(s.route);
    return `<button class="spawn-event ${selectedKey === key ? 'selected' : ''}" type="button" data-action="pick-spawn" data-route="${s.route}" data-enemy="${attr(s.e)}" data-wave="${s.wave}" data-key="${attr(key)}">
      <span class="ev-time">${timeText(s.t)}</span>
      <span class="ev-route" style="--route-color:${col}">${s.route}</span>
      <span class="ev-name">${esc(enemy?.name || s.e)}${s.random ? ' <span class="approx-tag">random</span>' : ''}</span>
      <span class="ev-meta">wave ${s.wave + 1} · ${enemy?.traits?.length ? enemy.traits.slice(0, 2).join(', ') : 'standard'}</span>
    </button>`;
  }).join('');

  const routeRows = state.stageMeta.geoms.map((g) => {
    const first = g.path[0], last = g.path[g.path.length - 1];
    const used = (st.spawns || []).filter((s) => g.ids.includes(s.route)).length;
    return `<div class="route-row"><span class="route-id" style="background:${g.color}">${g.ids[0]}</span><span><strong>${g.ids.length > 1 ? `Route records ${g.ids.join(', ')}` : `Route ${g.ids[0]}`}</strong> <span class="route-path">(${first[0]}, ${first[1]}) → (${last[0]}, ${last[1]}) · ${g.path.length} tiles</span></span><span class="route-note">${used} spawn${used === 1 ? '' : 's'}${g.approx ? ' · <span class="approx-tag">path estimated</span>' : ''}${state.selectedRoute != null && g.ids.includes(state.selectedRoute) ? ' · selected' : ''}</span></div>`;
  }).join('');

  return `
    <p class="timeline-note"><strong>Click any dot or spawn row</strong> to highlight that route and enemy on the map. Dot colours group enemy types: red = boss, amber = tanky, violet = ranged, cyan = flying, green = fast. Times come from wave, fragment and action delays. Times across multiple waves are estimated.</p>
    ${trackHtml || '<div class="no-suggestion">No spawn events in this stage file.</div>'}
    <div class="role-section"><div class="role-section-head"><h4>Spawn list</h4><span class="blurb">${spawns.length} individual enemies · times are estimated</span></div><div class="spawn-events">${list}</div></div>
    <div class="role-section"><div class="role-section-head"><h4>Route paths</h4><span class="blurb">Spawn point → goal point</span></div><div class="route-table">${routeRows}</div></div>
  `;
}

function renderIntelTab() {
  const st = state.stage;
  const counts = st.enemyCounts || {};
  const enemies = Object.keys(counts).map((id) => ({ id, count: counts[id], e: D.enemies[id] })).filter((x) => x.e)
    .sort((a, b) => b.count - a.count || b.e.weight - a.e.weight || a.e.name.localeCompare(b.e.name));
  const traitOrder = ['boss', 'tanky', 'armored', 'ranged', 'flying', 'stealth', 'fast', 'heals'];
  const traitCls = (t) => t === 'boss' ? 'red' : t === 'tanky' ? 'warn' : ['ranged', 'flying'].includes(t) ? 'blue' : '';
  const cards = enemies.map(({ id, count, e }) => {
    const traits = traitOrder.filter((t) => e.traits?.includes(t)).concat((e.traits || []).filter((t) => !traitOrder.includes(t)));
    const selected = state.selectedEnemy === id;
    return `<button class="enemy-card ${selected ? 'selected' : ''}" type="button" data-action="pick-enemy" data-enemy="${attr(id)}">
      <span class="enemy-head"><span class="enemy-name">${esc(e.name)}${e.english ? '' : ' <span class="cn-tag">中文</span>'}</span><span class="enemy-count">×${count}</span></span>
      ${e.nameZh && e.nameZh !== e.name ? `<span class="enemy-zh" lang="zh-CN">${esc(e.nameZh)}</span>` : ''}
      ${traits.length ? `<span class="enemy-traits">${traits.map((t) => `<span class="tag ${traitCls(t)}">${esc(t)}</span>`).join('')}</span>` : '<span class="enemy-traits"><span class="tag">standard</span></span>'}
      <span class="enemy-stats"><span>HP <strong>${e.hp}</strong></span><span>ATK <strong>${e.atk}</strong></span><span>DEF <strong>${e.def}</strong></span><span>RES <strong>${e.res}</strong></span><span>SPD <strong>${e.speed}</strong></span><span>INT <strong>${e.interval}s</strong></span>${e.reach ? `<span>Reach <strong>${e.reach}</strong></span>` : ''}</span>
      <span class="weight-line">Threat weight <strong>×${e.weight}</strong>${e.weightReasons?.length ? ` · ${e.weightReasons.map(esc).join(', ')}` : ' · baseline'}</span>
      ${e.description ? `<span class="enemy-desc">${esc(e.description)}</span>` : ''}
    </button>`;
  }).join('');

  const curatedStage = D.curation?.stages?.[st.id];
  const tips = curatedStage?.tips || [];
  const tileCounts = {};
  for (const t of st.tiles) tileCounts[t.kind] = (tileCounts[t.kind] || 0) + 1;
  const tileSummary = ['ground', 'high', 'flex', 'path', 'spawn', 'goal', 'hole', 'heal'].filter((k) => tileCounts[k]).map((k) => `${tileCounts[k]} ${k === 'high' ? 'high ground' : k === 'ground' ? 'ground' : k}`).join(' · ');

  return `
    <p class="intel-summary"><strong>${st.totalEnemies} enemies in ${enemies.length} types</strong> across ${st.waves.length} wave${st.waves.length === 1 ? '' : 's'}. Click an enemy to highlight its routes on the map and in the timeline. Enemy weight drives ranged-tile scoring: bosses and tanky units count more because they take longer to kill; ranged and flying units count more because they are harder to stop.</p>
    <div class="enemy-grid">${cards}</div>

    ${tips.length ? `<div class="community-box"><h4>Community tips for ${esc(st.code)}</h4>${tips.map((t) => `<div class="community-note">${nl2br(typeof t === 'string' ? t : t.text || '')}${typeof t === 'object' && t.author ? `<span class="source">— ${esc(t.author)}</span>` : ''}</div>`).join('')}</div>` : ''}

    <div class="intel-columns">
      <div class="intel-box">
        <h4>Tiles on this map</h4>
        <p>${esc(tileSummary || 'No tile data')}.</p>
        <p style="margin-top:6px">Ground tiles take operators with block. High-ground tiles take healers and ranged damage. Tiles marked with diagonal red hatching are inside the estimated reach of at least one ranged enemy.</p>
      </div>
      <div class="intel-box">
        <h4>Stage numbers</h4>
        <ul>
          <li>Deploy limit: ${st.deployLimit} operators</li>
          <li>Starting DP: ${st.initialCost} · max DP: ${st.maxCost}</li>
          <li>Life points: ${st.maxLife}</li>
          <li>Map size: ${st.width} × ${st.height} tiles</li>
          <li>Data file: <span class="mono">${esc(st.levelFile)}</span></li>
        </ul>
      </div>
      <div class="intel-box">
        <h4>Read this before trusting a score</h4>
        <ul>
          <li>Routes are rebuilt between recorded checkpoints, not read from the game engine.</li>
          <li>Enemy reach is a radius around each route point. It does not model walls, gates or targeting.</li>
          <li>Scores do not simulate blocking, skills, healing or timing. They rank tiles from real range, tile, route, wave and stat data.</li>
          <li>Skill numbers use the highest skill level and direct stat changes only. Summons and talents are not modelled.</li>
        </ul>
      </div>
    </div>
    <div class="insight-actions"><button class="btn small" type="button" data-action="edit" data-kind="stage">Suggest a tip or correction for this stage</button></div>
  `;
}

// ---------------------------------------------------------------------------
// Insight panel
// ---------------------------------------------------------------------------

function coverRow(x) {
  const info = ROLE_INFO[x.role];
  const what = x.kind === 'heal' ? 'Heals this tile' : x.kind === 'fire' ? 'Range covers this tile' : x.kind === 'near' ? 'Within its range' : 'Covers this tile';
  return `<div class="cover-row"><span class="class-badge" style="color:${info.color}">${info.letter}</span><span class="cover-text"><strong>${esc(x.opName)}</strong><span>${esc(what)} · ${tileRef(x.tile.r, x.tile.c, state.stage.height)}</span></span>${x.score != null ? `<span class="cover-score">${x.score}</span>` : ''}</div>`;
}

function renderManualInsight(el) {
  el.style.removeProperty('--role-color');
  const st = state.stage;
  const list = getManual();
  const p = selectedPlacement();
  if (!list.length) {
    const armed = D.opMap[state.manualOp];
    el.innerHTML = '<div class="insight-empty"><strong>Manual setup</strong>Choose an operator, then click a highlighted tile on the map to place them. Each badge shows the operator\'s role letter and deploy step, and its colour matches the deploy list. You can reorder the list, add optional deploy times, copy a share link or seed, and save the setup as a PNG.</div>'
      + (armed ? `<div class="armed-note" style="margin-top:10px"><strong>${esc(operatorDisplayName(armed))}</strong> is ready to place. Numbered pins mark suggested tiles.</div>` : '');
    return;
  }
  if (!p) {
    el.innerHTML = '<div class="insight-empty"><strong>No operator selected</strong>Click a badge on the map or an operator in the deploy list to see its range, time and enemy reach.</div>';
    return;
  }
  const info = ROLE_INFO[p.role];
  const op = D.opMap[p.opId];
  if (op?.token) {
    const isLast = p.order === list.length;
    const ctx = getCtx();
    const underFire = (ctx.underFire?.[p.tile.idx] || 0) > 0;
    el.innerHTML = `
    <div class="insight-kicker"><span>Manual setup</span><span>Step ${p.order} of ${list.length}</span></div>
    <div class="insight-title-row">
      <span class="role-avatar">${esc(info.letter)}${p.order}</span>
      <div class="title-main"><h2>${esc(p.opName)}</h2><div class="sub"><span class="role-pill lane">Roadblock</span> <span class="mono">· tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}</span></div></div>
    </div>
    ${isLast ? '<div class="warning-item" style="margin-top:10px">This roadblock is last in your deploy order. Enemy ranged attacks tend to aim here.</div>' : ''}
    <div class="selected-short">Deploy step ${p.order} · ${p.time != null ? `time ${timeText(p.time)}` : 'no time set'} · blocks the ground path · no facing or skill</div>
    ${p.note ? `<div class="selected-short">Note: ${esc(p.note)}</div>` : ''}
    <div class="insight-section">
      <h3>Enemy fire</h3>
      ${underFire ? '<div class="warning-item">This tile is inside the estimated reach of a ranged enemy. Enemy ranged attacks can break the roadblock.</div>' : '<p class="empty-note">This tile is outside the estimated reach of ranged enemies on this stage.</p>'}
    </div>
    <div class="insight-section">
      <div class="insight-actions">
        <button class="btn small" type="button" data-action="manual-up" data-op="${attr(p.opId)}" ${p.order <= 1 ? 'disabled' : ''}>↑ Earlier</button>
        <button class="btn small" type="button" data-action="manual-down" data-op="${attr(p.opId)}" ${isLast ? 'disabled' : ''}>↓ Later</button>
        <button class="btn small ghost danger" type="button" data-action="manual-remove" data-op="${attr(p.opId)}">Remove</button>
      </div>
    </div>
  `;
    return;
  }
  const col = p.color;
  el.style.setProperty('--role-color', col);
  const offsets = rotateOffsets(getRangeOffsets(op, D.ranges, p.rangeId).offsets, p.facing || 0);
  const isLast = p.order === list.length;
  const ctx = getCtx();
  const underFire = (ctx.underFire?.[p.tile.idx] || 0) > 0;
  const covered = list.map((q, i) => ({ q, i })).filter(({ q }) => q.opId !== p.opId && p.rangeSet.has(q.r * st.width + q.c))
    .map(({ q, i }) => {
      const qo = D.opMap[q.opId];
      if (!qo) return '';
      const qRole = classifyOperator(qo, D.ranges);
      return `<div class="cover-row"><span class="manual-marker" style="--manual-color:${manualColor(i)};min-width:26px;height:22px;font-size:11px">${esc(ROLE_INFO[qRole].letter)}${i + 1}</span><span class="cover-text"><strong>${esc(operatorDisplayName(qo))}</strong><span>tile ${tileRef(q.r, q.c, state.stage.height)} · step ${i + 1}${q.time != null ? ` · ${Number(q.time).toFixed(1)}s` : ''}</span></span></div>`;
    }).join('');
  const afk = op.afk;
  const curated = curatedOp(op.id);
  el.innerHTML = `
    <div class="insight-kicker"><span>Manual setup</span><span>Step ${p.order} of ${list.length}</span></div>
    <div class="insight-title-row">
      <span class="role-avatar">${esc(info.letter)}${p.order}</span>
      <div class="title-main">
        <h2>${esc(p.opName)}</h2>
        <div class="sub">${rolePill(p.role, info.label)} <span class="mono">· tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}</span></div>
      </div>
    </div>
    ${isLast ? '<div class="warning-item" style="margin-top:10px">This operator is last in your deploy order. Enemy ranged attacks tend to aim here.</div>' : ''}
    <div class="selected-short">Deploy step ${p.order} · ${p.time != null ? `time ${timeText(p.time)}` : 'no time set'} · faces ${esc(FACING_LABELS[p.facing || 0])} · range ${esc(rangeLabel(op, p.rangeId))}</div>
    ${p.note ? `<div class="selected-short">Note: ${esc(p.note)}</div>` : ''}
    <div class="insight-section">
      <h3>Your range covers</h3>
      ${covered ? `<div class="cover-list">${covered}</div>` : `<p class="empty-note">${list.length > 1 ? 'No other placed operator is inside this range from this tile.' : 'No other operator is placed yet. Add one to check coverage.'}</p>`}
    </div>
    <div class="insight-section">
      <h3>Enemy fire</h3>
      ${underFire ? '<div class="warning-item">This tile is inside the estimated reach of a ranged enemy. Add a healer or a bait if that matters.</div>' : '<p class="empty-note">This tile is outside the estimated reach of ranged enemies on this stage.</p>'}
    </div>
    <div class="insight-section">
      <h3>Operator and range</h3>
      <div class="insight-op-meta">
        <span class="class-badge">${esc(classAbbr(op))}</span>
        <span class="chip"><span class="rarity">${stars(op.rarity)}</span></span>
        <span class="chip">${esc(op.className)} · ${esc(op.subclassName)}</span>
        <span class="chip">${op.stats.dp} DP</span>
        <span class="chip">Block ${op.stats.block}</span>
      </div>
      <div class="range-wrap">
        <div class="range-title"><strong>${esc(rangeLabel(op, p.rangeId))}</strong><span>${rangeSummary(offsets).cells} tiles</span></div>
        ${rangeMiniSvg(offsets, col, true, 15).replace('<svg ', '<svg style="max-width:280px" ')}
      </div>
      <div class="afk-box ${afk.score < 60 ? 'taps' : ''}"><strong>${esc(afk.label)}:</strong> ${esc(afk.reason || '')}</div>
      ${curated?.note ? `<div class="outlier-box"><strong>Class outlier note</strong><div style="margin-top:4px">${esc(curated.note)}</div></div>` : ''}
      <div class="insight-actions">
        <button class="btn small" type="button" data-action="manual-up" data-op="${attr(p.opId)}" ${p.order <= 1 ? 'disabled' : ''}>↑ Earlier</button>
        <button class="btn small" type="button" data-action="manual-down" data-op="${attr(p.opId)}" ${isLast ? 'disabled' : ''}>↓ Later</button>
        <button class="btn small ghost danger" type="button" data-action="manual-remove" data-op="${attr(p.opId)}">Remove</button>
      </div>
    </div>
  `;
}

function renderInsight() {
  const el = $('#insight');
  if (!el) return;
  if (state.mode === 'manual') { renderManualInsight(el); return; }
  const p = selectedPlacement();
  el.style.removeProperty('--role-color');
  if (!p) {
    el.innerHTML = `<div class="insight-empty"><strong>No tile selected</strong>Add an operator first. Then click any L, H or R badge on the map, or any suggestion card, to see why that tile scored well and what covers it.</div>`;
    return;
  }
  const info = ROLE_INFO[p.role];
  const op = D.opMap[p.opId];
  const col = roleColor(p.role);
  el.style.setProperty('--role-color', col);
  const offsets = getRangeOffsets(op, D.ranges, p.rangeId).offsets;
  const isBait = state.plan.bait?.placementId === p.id;
  const breakdown = (p.breakdown || []).map((b) => `<div class="breakdown-row"><span class="label">${esc(b.label)}</span><span class="val">${b.value}/100 · ${Math.round(b.weight * 100)}% weight</span><span class="bar"><i style="width:${Math.max(0, Math.min(100, b.value))}%"></i></span></div>`).join('');
  const why = (p.why || []).map((w) => `<li>${esc(w)}</li>`).join('');
  const coveredBy = p.coveredBy || [];
  const covers = p.covers || [];
  const targetTiles = (p.metrics?.targetTiles || []).filter((t) => !t.opId);
  const hasCoversSection = p.role !== 'lane';
  const coverSection = hasCoversSection ? `
    <div class="insight-section">
      <h3>What this tile covers</h3>
      ${covers.length ? `<div class="cover-list">${covers.map(coverRow).join('')}</div>` : targetTiles.length ? `<div class="cover-list">${targetTiles.slice(0, 6).map((t) => `<div class="cover-row"><span class="class-badge" style="color:${col}">${info.letter}</span><span class="cover-text"><strong>Route-side ground tile</strong><span>${tileRef(Math.floor(t.idx / state.stage.width), t.idx % state.stage.width, state.stage.height)}</span></span></div>`).join('')}</div>` : `<p class="empty-note">${state.plan.single ? 'Single-operator mode. Add a roster to see which fighters this tile covers.' : 'Nothing else is in this operator\'s range in the current plan.'}</p>`}
    </div>` : '';
  const coveredSection = `
    <div class="insight-section">
      <h3>What covers this tile</h3>
      ${coveredBy.length ? `<div class="cover-list">${coveredBy.map(coverRow).join('')}</div>` : `<p class="empty-note">${p.role === 'lane' ? (state.plan.single ? 'Single-operator mode. Add a roster to see which healer or ranged unit covers this tile.' : 'No healer or ranged unit in this plan reaches this tile. If the stage has ranged enemies or heavy pressure here, consider swapping in a healer who can reach it.') : (state.plan.single ? 'Single-operator mode. Add a roster to see what covers this tile.' : 'No other suggested operator covers this tile. Healers and ranged units are placed to stay out of reach where possible.')}</p>`}
    </div>`;
  const afk = op?.afk || { label: p.afkLabel, reason: '', score: p.afkScore };
  el.innerHTML = `
    <div class="insight-kicker"><span>Why this tile</span><span>${isBait ? 'Last deployed' : `Rank ${p.rank}`}</span></div>
    <div class="insight-title-row">
      <span class="role-avatar">${info.letter}${p.rank}</span>
      <div class="title-main">
        <h2>${esc(p.opName)}</h2>
        <div class="sub">${rolePill(p.role, info.label)} <span class="mono">· tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}</span></div>
      </div>
      <div class="score-big"><strong>${p.score}</strong><span>score / 100</span></div>
    </div>
    ${isBait ? '<div class="warning-item" style="margin-top:10px">This operator is last in the deploy order. Enemy ranged attacks are meant to aim here.</div>' : ''}
    <div class="selected-short">${esc(p.shortReason)}</div>

    <div class="insight-section">
      <h3>Score breakdown</h3>
      <div class="breakdown">${breakdown}</div>
    </div>

    <div class="insight-section">
      <h3>Why this tile scored well</h3>
      <ul class="why-list">${why}</ul>
    </div>
    ${coverSection}
    ${coveredSection}

    <div class="insight-section">
      <h3>Operator and range</h3>
      <div class="insight-op-meta">
        <span class="class-badge">${esc(classAbbr(op))}</span>
        <span class="chip"><span class="rarity">${stars(op.rarity)}</span></span>
        <span class="chip">${esc(op.className)} · ${esc(op.subclassName)}</span>
        <span class="chip">${op.stats.dp} DP</span>
        <span class="chip">${op.stats.hp} HP · ${op.stats.atk} ATK</span>
        <span class="chip">Block ${op.stats.block}</span>
      </div>
      <div class="range-wrap">
        <div class="range-title"><strong>${esc(rangeLabel(op, p.rangeId))}</strong><span>${rangeSummary(offsets).cells} tiles</span></div>
        ${rangeMiniSvg(offsets, col, true, 15).replace('<svg ', '<svg style="max-width:280px" ')}
      </div>
      <div class="afk-box ${afk.score < 60 ? 'taps' : ''}"><strong>${esc(afk.label)}:</strong> ${esc(afk.reason || '')}</div>
      ${curatedOp(op.id)?.note ? `<div class="outlier-box"><strong>Class outlier note</strong><div style="margin-top:4px">${esc(curatedOp(op.id).note)}</div></div>` : ''}
      <div class="insight-actions">
        <button class="btn small" type="button" data-action="edit" data-kind="operator">Suggest an edit for this operator</button>
        ${state.mode === 'one' ? '<button class="btn small ghost" type="button" data-action="pick-op">Change operator</button>' : ''}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Footer and data pill
// ---------------------------------------------------------------------------

function renderDataPill() {
  const el = $('#data-pill');
  if (el && D.meta) el.textContent = `${D.meta.counts.stages} stages · ${D.meta.counts.operators} operators · ${D.meta.counts.enemies} enemies`;
}

function renderFooter() {
  const el = $('#footer');
  if (!el) return;
  const when = D.meta?.generatedAt ? new Date(D.meta.generatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown';
  const cfg = window.SITE_CONFIG || {};
  const repo = (cfg.repoUrl || 'https://github.com/ChaosCodify/arknights-placement-tool').replace(/\/$/, '');
  const tipUrl = /^https?:\/\//i.test(cfg.tipUrl || '') ? cfg.tipUrl : '';
  el.innerHTML = `
    <p><strong>Data:</strong> ${esc(D.meta?.sources?.base || '')} (base, Chinese ids) with optional English labels from ${esc(D.meta?.sources?.english || '')}. Built ${esc(when)}. Everything is bundled in local JSON, so the page makes no network calls after it loads.</p>
    <p>Arknights Placement Tool is a fan-made planning aid. Arknights is owned by Hypergryph and Studio Montagne. This is not a combat solver: read each score's reasons and limits.</p>
    ${tipUrl ? `<p class="foot-tip"><a class="foot-link" href="${attr(tipUrl)}" target="_blank" rel="noopener">Optional tip</a> (tip jar: thanks only. Not needed to keep the tool up.)</p>` : ''}
    <p><a class="foot-link" href="${attr(repo)}#readme" target="_blank" rel="noopener">Source code and README on GitHub</a> · Built with AI help (agentic coding). Check the code before you rely on it.</p>
  `;
}

function renderViewBar() {
  const el = $('#tech-view-bar');
  const toggle = $('#view-toggle');
  if (toggle) toggle.href = `index.html${location.hash || ''}`;
  if (!el) return;
  if (!state.view) { el.innerHTML = ''; return; }
  const list = getManual();
  if (!list.length) {
    el.innerHTML = `<div class="tech-view-inner"><div class="tech-view-main"><strong>${esc(state.stage?.name || '')}</strong><span class="tech-view-note">No placements</span></div><button class="tech-view-btn primary" type="button" data-action="tech-edit-copy">Edit a copy</button></div>`;
    return;
  }
  let idx = list.findIndex((p) => p.opId === state.manualSelected);
  if (idx < 0) idx = 0;
  const p = list[idx];
  const op = D.opMap[p.opId];
  const name = op ? operatorDisplayName(op) : '';
  const facing = FACING_LABELS[[0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0];
  el.innerHTML = `<div class="tech-view-inner">
    <button class="tech-view-btn nav" type="button" data-action="tech-view-prev" ${idx <= 0 ? 'disabled' : ''} aria-label="Previous step">‹</button>
    <div class="tech-view-main"><span class="tech-view-step">${idx + 1}/${list.length}</span><strong>${esc(name)}</strong><span class="tech-view-note">${esc(p.note || `${tileRef(p.r, p.c, state.stage.height)} · faces ${facing}`)}</span></div>
    <button class="tech-view-btn nav" type="button" data-action="tech-view-next" ${idx >= list.length - 1 ? 'disabled' : ''} aria-label="Next step">›</button>
    <button class="tech-view-btn primary" type="button" data-action="tech-edit-copy">Edit a copy</button>
  </div>`;
}

// ---------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------

const THEMES = [
  { id: 'day', name: 'Day', desc: 'White cards, sky-blue Store button and an orange line.' },
  { id: 'night', name: 'Night', desc: 'Indigo panels, cyan and violet, a starry sky.' },
  { id: 'misty-city', name: 'Misty City', desc: 'Dark olive, gold lines and fog.' },
  { id: 'silverfrost', name: 'Silverfrost', desc: 'Pale ice, teal accents and snow.' },
  { id: 'siege', name: 'Siege', desc: 'Charcoal and bronze with gold trim.' },
  { id: 'flavors', name: 'Flavors', desc: 'Warm cream, maroon red and gold.' },
  { id: 'offerings-of-oath', name: 'Offerings of Oath', desc: 'Charcoal, ember crimson and gold.' },
  { id: 'poly-vision', name: 'Poly Vision', desc: 'Black arcade with neon lime, pink and cyan.' },
  { id: 'dahuang', name: 'Dahuang', desc: 'Beige parchment and harvest orange.' },
  { id: 'old-dream', name: 'Old Dream', desc: 'Pastel pink and sky blue.' },
  { id: 'imagination', name: 'Imagination', desc: 'White, hot pink and a yellow pop.' },
  { id: 'destiny', name: 'Destiny', desc: 'Black masquerade with crimson and silver.' },
  { id: 'gathered-together', name: 'Gathered Together', desc: 'Pastel pink, blue and cream.' },
  { id: 'envisioning', name: 'Envisioning', desc: 'Cream, burnt orange and teal.' },
  { id: 'reconstruction', name: 'Reconstruction', desc: 'Charcoal with lime-yellow marks.' },
  { id: 'hunt', name: 'Hunt', desc: 'Dark forest green with orange and lime.' },
  { id: 'lone-trail', name: 'Lone Trail', desc: 'Rhine Lab concrete, cream panels, black HUD bars and orange, yellow and teal stripes.' },
  { id: 'christmas', name: 'Christmas', desc: 'Evergreen, gold and red. Candy-cane bars, snow and a red toast.' }
];
const THEME_COLORS = { 'day': '#e9eef3', 'night': '#0b0e1c', 'misty-city': '#0f1210', 'silverfrost': '#e6eef4', 'siege': '#14100c', 'flavors': '#f2e8d7', 'offerings-of-oath': '#120e0d', 'poly-vision': '#0a0c12', 'dahuang': '#efe7d6', 'old-dream': '#f0e8f2', 'imagination': '#f6e2ee', 'destiny': '#0c0709', 'gathered-together': '#eaf2fb', 'envisioning': '#e9e6d6', 'reconstruction': '#101110', 'hunt': '#0b110c', 'lone-trail': '#e8e4dc', 'christmas': '#06130e' };

function currentTheme() {
  const t = document.documentElement.dataset.theme;
  return THEMES.some((x) => x.id === t) ? t : 'day';
}

function applyTheme(id) {
  if (!THEMES.some((t) => t.id === id)) id = 'day';
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem('stagewise.theme.v1', id); } catch { /* storage can be disabled */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[id]);
}

function themePickerHtml() {
  const cur = currentTheme();
  return `<div class="theme-list">${THEMES.map((t) => `<button class="theme-opt ${t.id === cur ? 'current' : ''}" type="button" data-action="set-theme" data-theme-id="${t.id}" aria-pressed="${t.id === cur}"><span class="theme-swatch sw-${t.id}" aria-hidden="true"><i></i><i></i><i></i></span><span class="theme-main"><strong>${esc(t.name)}</strong><span>${esc(t.desc)}</span></span>${t.id === cur ? '<span class="theme-check" aria-hidden="true">✓</span>' : ''}</button>`).join('')}</div><p class="modal-note">The theme is saved on this device. Links and setups stay the same.</p>`;
}

function openThemeModal() {
  openModal(`<div class="modal-inner">
    <div class="modal-head"><h2 id="modal-title">Theme</h2><button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button></div>
    <div class="modal-body">${themePickerHtml()}</div>
  </div>`);
}

function renderAll() {
  if (!state.stage) return;
  renderDataPill();
  renderControls();
  renderStageHead();
  renderMapToggles();
  renderMapLegend();
  renderMap();
  renderAsciiCard();
  renderTabs();
  renderInsight();
  renderFooter();
  writeHash();
  document.body.classList.toggle('viewing', Boolean(state.view));
  renderViewBar();
  renderTechSquadBar();
  initMarquees();
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

function openModal(html) {
  const modal = $('#modal');
  modal.innerHTML = html;
  if (!modal.open) modal.showModal();
}

function closeModal() {
  const modal = $('#modal');
  if (modal.open) modal.close();
  ui.picker = null;
}

function pickerTitle() {
  if (ui.picker?.mode === 'manual') return 'Choose an operator to place';
  return ui.picker?.mode === 'roster' ? 'Add an operator to your roster' : 'Choose one operator';
}

function openSeedModal() {
  openModal(`
    <div class="modal-inner">
      <div class="modal-head">
        <div class="modal-title"><h2 id="modal-title">Load a setup seed</h2><p>Paste an <span class="mono">SW1-...</span> seed or an Arknights Placement Tool share link. If the seed is for another stage, that stage opens in Manual mode.</p></div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <label class="form-label" for="seed-input">Seed or share link</label>
        <textarea id="seed-input" placeholder="SW1-eyJ2IjoxLC..." autocomplete="off" spellcheck="false"></textarea>
        <p class="form-help">Loading a seed replaces the current manual setup for its stage. Invalid steps are skipped.</p>
      </div>
      <div class="modal-foot">
        <button class="btn" type="button" data-action="modal-close">Cancel</button>
        <button class="btn primary" type="button" data-action="manual-load-seed-apply">Load setup</button>
      </div>
    </div>
  `);
  const ta = $('#seed-input');
  if (ta) setTimeout(() => ta.focus(), 30);
}

function openPicker(mode) {
  const limit = state.stage?.deployLimit || 8;
  if (mode === 'roster' && state.roster.length >= limit) {
    toast(`Roster is full: this stage has ${limit} deploy slots. Remove one operator first.`);
    return;
  }
  if (mode === 'manual' && getManual().length >= limit) {
    toast(`Setup is full: this stage has ${limit} deploy slots. Remove one operator first.`);
    return;
  }
  ui.picker = { mode, query: '', className: 'All' };
  openModal(`
    <div class="modal-inner">
      <div class="modal-head">
        <div class="modal-title"><h2 id="modal-title">${pickerTitle()}</h2><p>${mode === 'roster' ? 'Pick an operator to add. The roster uses this stage\'s deploy slot limit.' : mode === 'manual' ? 'Pick an operator to place on the map. You can change the tile, order and time after.' : 'Pick one operator to see their best tiles and range options.'} Search by English name, Chinese name, class or subclass.</p></div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <input id="picker-search" class="picker-search" type="search" placeholder="Search operators, e.g. SilverAsh, 能天使, Medic…" autocomplete="off" aria-label="Search operators">
        <div class="filter-row" id="picker-filters"></div>
        <div class="picker-list" id="picker-list"></div>
      </div>
    </div>
  `);
  renderPickerFilters();
  renderPickerList();
  const input = $('#picker-search');
  if (input) setTimeout(() => input.focus(), 30);
}

function pickerClasses() {
  const classes = ['All', 'Vanguard', 'Guard', 'Defender', 'Sniper', 'Caster', 'Medic', 'Supporter', 'Specialist'];
  return classes.filter((c) => c === 'All' || D.operators.some((o) => o.className === c));
}

function renderPickerFilters() {
  const el = $('#picker-filters');
  if (!el || !ui.picker) return;
  el.innerHTML = pickerClasses().map((c) => `<button class="filter-chip ${ui.picker.className === c ? 'active' : ''}" type="button" data-pick-class="${attr(c)}">${esc(c)}${c === 'All' ? '' : ` <span class="subtle">${D.operators.filter((o) => o.className === c).length}</span>`}</button>`).join('');
}

function pickerResults() {
  if (!ui.picker) return [];
  const q = ui.picker.query.trim().toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  return D.operators.filter((op) => {
    if (ui.picker.className !== 'All' && op.className !== ui.picker.className) return false;
    if (!tokens.length) return true;
    return tokens.every((t) => op.search.includes(t) || (op.nameZh || '').includes(t));
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function renderPickerList() {
  const el = $('#picker-list');
  if (!el || !ui.picker) return;
  const results = pickerResults();
  if (!results.length) {
    el.innerHTML = '<div class="picker-empty">No operator matches. Try fewer words or another class.</div>';
    return;
  }
  const isRoster = ui.picker.mode === 'roster';
  const isManual = ui.picker.mode === 'manual';
  const placed = isManual ? new Set(getManual().map((p) => p.opId)) : null;
  const limit = state.stage?.deployLimit || 8;
  const rows = [];
  let lastClass = null;
  for (const op of results) {
    if (op.className !== lastClass) {
      rows.push(`<div class="picker-group-label">${esc(op.className)}</div>`);
      lastClass = op.className;
    }
    const role = classifyOperator(op, D.ranges);
    const added = isRoster && state.roster.includes(op.id);
    const full = isRoster && state.roster.length >= limit;
    const isPlaced = isManual && placed.has(op.id);
    const chosen = isManual ? state.manualOp === op.id : (!isRoster && state.oneOp === op.id);
    rows.push(`<button class="picker-item ${added || isPlaced || chosen ? 'added' : ''}" type="button" data-pick-id="${attr(op.id)}" ${added || isPlaced || full ? 'disabled' : ''}>
      <span class="class-badge" title="${attr(op.className)}">${esc(classAbbr(op))}</span>
      <span class="picker-main"><span class="picker-name">${esc(operatorDisplayName(op))}${op.nameEn ? '' : '<span class="cn-tag">中文</span>'}${added ? '<span class="tag">In roster</span>' : ''}${isPlaced ? '<span class="tag">Placed</span>' : ''}${chosen ? '<span class="tag">Current</span>' : ''}</span><span class="picker-sub">${esc(op.subclassName)} · ${op.block ? `block ${op.block}` : 'no block'} · ${esc(op.afk.label)}${op.nameZh && op.nameZh !== op.name ? ` · ${esc(op.nameZh)}` : ''}</span></span>
      <span class="picker-side"><span class="rarity">${stars(op.rarity)}</span>${rolePill(role)}</span>
    </button>`);
  }
  el.innerHTML = rows.join('');
  initMarquees(el);
}

function openHowModal() {
  openModal(`
    <div class="modal-inner">
      <div class="modal-head">
        <div class="modal-title"><h2 id="modal-title">How Arknights Placement Tool works</h2><p>An AFK-first placement helper for Arknights. It turns public stage and operator data into ranked tiles with reasons you can check.</p></div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <div class="how-grid">
          <div class="how-card"><span class="how-num">1</span><h3>Pick a stage</h3><p>Use the section and group list, the stage list, or search for a code like 4-10 or SL-7. Groups follow access order: main story, events by release date, supplies, annihilation, training, SSS, IS, RA, then other modes. Search always covers every stage. Names use the global English title when one exists, and the Chinese title stays as the alternate. The map shows ground tiles, high ground, blocked tiles, spawns, goals, holes, healing tiles and enemy routes.</p></div>
          <div class="how-card"><span class="how-num">2</span><h3>Pick a team or one operator</h3><p>Roster mode splits your team into ground blockers, healers and ranged damage. One-operator mode gives the three best tiles for that operator. The starter lineup is six low-rarity units.</p></div>
          <div class="how-card"><span class="how-num">3</span><h3>Read the badges</h3><p><strong>L</strong> = ground blocker (a ground operator with block). <strong>H</strong> = healer on high ground. <strong>R</strong> = ranged damage on high ground. The number is the pick order within that role. A red dot marks the last operator deployed.</p></div>
          <div class="how-card"><span class="how-num">4</span><h3>Click for the reason</h3><p>Click any badge or card. The panel shows the score breakdown, why the tile scored well, which friendly tiles cover it, its attack range, and the enemies that matter there.</p></div>
          <div class="how-card"><span class="how-num">5</span><h3>Build your own setup</h3><p>Switch to <strong>Manual</strong>. Type an operator name in the search box, click it to arm it, then click a glowing tile or a numbered pin. On a computer you can also drag the operator name onto a tile. Hover a glowing tile to preview the range. Click a badge to select it and open the operator menu: pick <strong>S1</strong>, <strong>S2</strong> or <strong>S3</strong> to equip that skill and show its range on the map, hit <strong>Retreat</strong> to take the operator off the map, or move it in the deploy order. Add an optional deploy time. The <strong>squad</strong> holds up to 12 operators: press <strong>+</strong> on a search result to add someone to the bench without placing them, then <strong>Place</strong> when you need them. The stage deploy limit is the number allowed on the map at once; the rest wait on the bench. Enemy routes stay on the map. Copy the share link, the seed, or a <strong>Copy for AI</strong> brief; save the setup as a PNG.</p></div>
        </div>
        <div class="how-copy">
          <p><strong>What the scores mean.</strong> A score of 100 is the best available tile for that operator or role on this map; other tiles are relative to it. Ground tiles score on weighted enemy traffic, chokepoint value and how well the blocker's durability fits the heaviest enemy there. Healer tiles score on how many ground blockers they cover and whether ranged enemies can reach them. Ranged tiles score on weighted time enemies spend in range, how many enemies are hit, and safety. Stronger ground blockers are paired with higher-value tiles.</p>
          <p><strong>The deploy order.</strong> Vanguards go first for DP, then ground blockers, healers and ranged damage. The last slot is the bait: the operator enemy ranged attacks are meant to hit. We pick by how much enemy fire reaches each non-healer tile, then by distance to the firing route; if the stage has no ranged enemies, the ground blocker closest to the route goes last.</p>
          <p><strong>AFK-first.</strong> Auto and passive skills get a small edge, and every operator is marked as no-taps or needs-taps. The planner does not simulate skill timing, blocking, targeting, healing or RNG. It is a starting plan, not a guaranteed clear.</p>
          <p><strong>Manual setups and mini suggestions.</strong> In Manual mode the armed operator's legal tiles glow, and hovering a legal tile shows the range from that tile. Every placed operator equips S1, S2 or S3 (S1 by default); the active skill row shows the skill type (passive, auto or manual) and its short effect. A squad holds up to 12 operators for the stage, with the rest on the bench; the squad order and bench travel in the seed and the AI brief. Numbered pins are quick picks: for ground blockers and ranged damage the planner runs for that operator alone on this map, minus occupied tiles; for healers the pin covers the most placed fighters while staying out of enemy reach. Pins are suggestions only — you can place anywhere legal. Setups are saved in this browser per stage. A share link carries the setup in its URL; a seed is the same data as an <span class="mono">SW1-...</span> code. Marker and range colours avoid blue so they stay distinct from tiles and enemy routes.</p>
          <p><strong>Brainstorm with an AI.</strong> <strong>Copy for AI</strong> copies a plain-text brief: the stage numbers, an ASCII map, every enemy route, wave spawns, your deploy order with times and ranges, which placed tiles are in ranged-enemy reach, and the seed and link. Paste it into any AI chat and ask for changes in terms of tile (like C3), deploy step and time. The brief is read-only text; it does not contain game data beyond this stage.</p>
          <p><strong>Limits.</strong> The stage list covers story, events, IS, RA, SSS and side modes. Maps without enemy spawns (cutscenes, base building, some minigames) are left out. Mode rules such as IS relics, RA building, SSS equipment and auto-chess rules are not modelled; those maps use the same tile planner. Routes are rebuilt between checkpoints. Enemy reach is a radius around route points. Spawn times use recorded delays, with gaps between waves estimated. Skill stats are direct changes at max skill level. Summons, talents and conditional effects are not modelled. A tile marked risky may still work with good play.</p>
          <p><strong>Adding or fixing content.</strong> The site is static and forkable. Curated outlier notes and stage tips live in <span class="mono">community/curation.json</span>; game data is rebuilt by <span class="mono">scripts/build-data.mjs</span>. Use <strong>Suggest an edit</strong> to prepare a note for a GitHub issue or pull request. If you fork the project, set the repository URL in <span class="mono">site-config.js</span> to turn on one-click issue links.</p>
        </div>
      </div>
      <div class="modal-foot"><button class="btn primary" type="button" data-action="modal-close">Got it</button></div>
    </div>
  `);
}

function openMenuModal() {
  openModal(`
    <div class="modal-inner">
      <div class="modal-head">
        <div class="modal-title"><h2 id="modal-title">More</h2><p>The same tools as the simple view.</p></div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <div class="menu-list">
          <button class="btn" type="button" data-action="menu-how">How it works</button>
          <button class="btn" type="button" data-action="menu-edit">Suggest an edit</button>
          <button class="btn" type="button" data-action="menu-brief">Copy for AI</button>
          <button class="btn" type="button" data-action="menu-seed">Load seed</button>
        </div>
      </div>
      <div class="modal-foot"><button class="btn" type="button" data-action="modal-close">Close</button></div>
    </div>
  `);
}

function openHelpModal() {
  const counts = D.meta?.counts || {};
  openModal(`
    <div class="modal-inner">
      <div class="modal-head">
        <div class="modal-title"><h2 id="modal-title">Help</h2><p>Arknights Placement Tool, technical view. Same stage picker and same placing as the simple view, with the busy info turned on.</p></div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <div class="help-block"><h3>How to use it</h3><p>Pick a chapter and stage on the left, or search a code like 1-7. Pick who to place: tap an operator, then tap a glowing tile on the map. Click a badge to change facing, skill or group order, or to retreat. Right-click a portrait or badge (long-press on touch) to place, retreat or remove it from the squad.</p><p><strong>Suggest</strong> (Beta, very experimental) places the whole squad for you. Check every tile and facing before you use it.</p></div>
        <div class="help-block"><h3>What the busy info adds</h3><p>Map column numbers and row letters, tile letters, enemy reach hatching, the legend, stage stats, wave and intel tabs, the score panel on the right, and the Roster / One operator modes for auto plans.</p></div>
        <div class="help-block"><h3>Stage list</h3><p>Groups follow access order: main story, events by release date, supplies, annihilation, training, SSS, IS, RA, then other modes. Event and mode names use the English global name when one exists. Newer or untranslated content keeps the Chinese name. Search always covers every stage.</p></div>
        <div class="help-block"><h3>Data</h3><p>${Number(counts.stages || 0)} stages · ${Number(counts.operators || 0)} operators · ${Number(counts.enemies || 0)} enemies. Everything loads from local files; no network calls after the page loads.</p></div>
      </div>
      <div class="modal-foot"><button class="btn primary" type="button" data-action="modal-close">Got it</button></div>
    </div>
  `);
}

function readEditForm() {
  const typeEl = $('#edit-type');
  const opEl = $('#edit-operator');
  const textEl = $('#edit-text');
  const authorEl = $('#edit-author');
  return {
    kind: typeEl?.value || ui.editKind,
    operator: opEl?.value.trim() || '',
    text: textEl?.value || '',
    author: authorEl?.value.trim() || '',
  };
}

function editDraftKey() { return 'stagewise.editDraft.v1'; }

function saveEditDraft() {
  try { localStorage.setItem(editDraftKey(), JSON.stringify({ ...readEditForm(), stageId: state.stageId })); } catch { /* storage can be disabled */ }
}

function openEditModal(kind = null) {
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(editDraftKey()) || 'null'); } catch { draft = null; }
  const sel = selectedPlacement();
  const selectedOp = sel ? D.opMap[sel.opId] : null;
  const chosenKind = kind || (state.mode === 'one' && D.opMap[state.oneOp] ? 'operator' : 'stage');
  const useDraft = draft && draft.stageId === state.stageId && draft.text;
  const opDefault = draft && draft.stageId === state.stageId && draft.operator ? draft.operator : (selectedOp ? `${operatorDisplayName(selectedOp)} (${selectedOp.id})` : '');
  ui.editKind = chosenKind;
  const cfg = window.SITE_CONFIG || {};
  openModal(`
    <div class="modal-inner">
      <div class="modal-head">
        <div class="modal-title"><h2 id="modal-title">Suggest an edit</h2><p>Write a stage tip, an operator note or a data correction. No account is needed. Copy the note and send it as a GitHub issue, or fork the JSON files and open a pull request.</p></div>
        <button class="modal-close" type="button" data-action="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <div class="edit-context">
          <span class="chip">Stage <strong>${esc(state.stage.code)}</strong> · ${esc(state.stage.name)}</span>
          ${selectedOp ? `<span class="chip">Selected <strong>${esc(operatorDisplayName(selectedOp))}</strong></span>` : ''}
        </div>
        <label class="form-label" for="edit-type">What kind of edit is this?</label>
        <select id="edit-type">
          <option value="stage" ${chosenKind === 'stage' ? 'selected' : ''}>Stage tip or correction</option>
          <option value="operator" ${chosenKind === 'operator' ? 'selected' : ''}>Operator outlier note or AFK note</option>
          <option value="data" ${chosenKind === 'data' ? 'selected' : ''}>Game data correction</option>
          <option value="general" ${chosenKind === 'general' ? 'selected' : ''}>General feedback</option>
        </select>
        <label class="form-label" for="edit-operator">Operator name and id (optional)</label>
        <input id="edit-operator" type="text" placeholder="e.g. Cuora (char_150_snakek)" value="${attr(opDefault)}" autocomplete="off">
        <label class="form-label" for="edit-text">Your note</label>
        <textarea id="edit-text" placeholder="Example: Use a tank on the left lane and save a healer for the second wave. Or: this operator's kit is different from the rest of the class because…">${esc(useDraft ? draft.text : '')}</textarea>
        <label class="form-label" for="edit-author">Your name or handle (optional)</label>
        <input id="edit-author" type="text" placeholder="So the wiki can credit you" value="${attr(useDraft ? draft.author || '' : '')}" autocomplete="off">
        <p class="form-help">Notes are saved as a draft in this browser. A maintainer reviews every edit. For an operator note, the target is <span class="mono">community/curation.json → operators.&lt;id&gt;</span>. For a stage tip, it is <span class="mono">community/curation.json → stages.&lt;stageId&gt;.tips</span>.</p>
        ${cfg.repoUrl ? `<p class="form-help">GitHub issues are enabled for this copy of Arknights Placement Tool.</p>` : '<p class="form-help">This copy has no repository URL yet. Add it in <span class="mono">site-config.js</span> to enable one-click issue links, or use <strong>Copy note</strong> and send it to the maintainer.</p>'}
      </div>
      <div class="modal-foot">
        <button class="btn" type="button" data-action="download-edit">Download .md</button>
        ${cfg.repoUrl ? '<button class="btn" type="button" data-action="open-issue">Open GitHub issue</button>' : ''}
        <button class="btn primary" type="button" data-action="copy-edit">Copy note</button>
      </div>
    </div>
  `);
  if (useDraft && draft.kind) $('#edit-type').value = draft.kind;
}

function buildEditNote() {
  const form = readEditForm();
  const sel = selectedPlacement();
  const label = form.kind === 'stage' ? 'Stage tip or correction' : form.kind === 'operator' ? 'Operator note' : form.kind === 'data' ? 'Game data correction' : 'General feedback';
  const target = form.kind === 'operator'
    ? 'community/curation.json → operators.<operator id>.note (and tags/AFK note if useful)'
    : form.kind === 'stage' ? `community/curation.json → stages.${state.stageId}.tips`
      : form.kind === 'data' ? `data files rebuilt by scripts/build-data.mjs, or the importer in scripts/build-data.mjs`
        : 'Maintainer inbox / project issue tracker';
  const title = `Arknights Placement Tool edit: ${label} — ${state.stage.code}${form.operator ? ` — ${form.operator}` : ''}`;
  const body = [
    `## ${label}`, '',
    `- Stage: ${state.stage.code} (${state.stage.name}) · id \`${state.stageId}\``,
    `- Operator: ${form.operator || 'not specified'}`,
    sel ? (sel.isManual ? `- Context: manual deploy step ${sel.order} for ${sel.opName} at ${tileRef(sel.tile.r, sel.tile.c, state.stage.height)}` : `- Context: selected suggestion ${sel.opName} at ${tileRef(sel.tile.r, sel.tile.c, state.stage.height)}, score ${sel.score}`) : null,
    form.author ? `- Submitted by: ${form.author}` : null,
    '', '### Note', '', form.text.trim() || '(write your note here)', '',
    '### Where it belongs', '', target, '',
    '_Prepared with Arknights Placement Tool. Please check against the current game data before merging._',
  ].filter((x) => x !== null).join('\n');
  return { title, body, label };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      return true;
    } catch { return false; }
  }
}

async function handleCopyEdit() {
  const { title, body } = buildEditNote();
  const ok = await copyText(`${title}\n\n${body}`);
  saveEditDraft();
  toast(ok ? 'Edit note copied. Paste it in a GitHub issue or send it to the maintainer.' : 'Copy failed. Select the text in your note and copy it manually.', ok ? 3600 : 5000);
}

function buildAiBrief() {
  const st = state.stage;
  if (!st) return '';
  const manual = state.mode === 'manual';
  const list = manual ? getManual() : [];
  const items = manual ? list.map((p, i) => manualView(p, i)).filter(Boolean) : primaryPlacements();
  const w = st.width, h = st.height;
  const sym = { ground: '.', high: '^', flex: '%', path: ':', wall: '#', blocked: 'x', hole: 'O', spawn: 'S', goal: 'G', heal: '+', teleport: 'T' };
  const lines = [];
  lines.push(`# Arknights Placement Tool brief — ${st.code ? `${st.code} — ` : ''}${st.name}${st.nameZh && st.nameZh !== st.name ? ` (${st.nameZh})` : ''}`);
  lines.push(`Stage id: ${state.stageId} · Group: ${st.group || 'unknown'}${st.groupZh && st.groupZh !== st.group ? ` (${st.groupZh})` : ''}`);
  lines.push(`Mode: ${manual ? 'manual setup' : state.mode === 'one' ? 'one-operator plan' : 'roster plan'} · Map: ${w} x ${h} tiles · Deploy slots: ${st.deployLimit || 8} · Start DP: ${st.initialCost} · Enemies: ${st.totalEnemies} · Waves: ${st.waves?.length || 0}`);
  lines.push('');
  lines.push('## Map');
  lines.push('Tiles are named by row letter then column number (for example C3): row A is the bottom row, column 1 is the left column. Legend: . ground, ^ high ground, % either, : enemy path, # blocked, x no deploy, O hole, S spawn, G goal, + heal, T teleport');
  lines.push(`   ${Array.from({ length: w }, (_, c) => String(colNumber(c)).padStart(3, ' ')).join('')}`);
  for (let r = 0; r < h; r++) {
    let row = '';
    for (let c = 0; c < w; c++) row += String(sym[st.tiles[r * w + c]?.kind] || '?').padStart(3, ' ');
    lines.push(`${rowLetter(r, h)}  ${row}`);
  }
  lines.push('');
  lines.push('## Enemy routes (tiles in order)');
  const geoms = state.stageMeta?.geoms || [];
  if (!geoms.length) lines.push('- No routes in this stage file.');
  geoms.forEach((g) => {
    const path = g.path || [];
    if (!path.length) return;
    const used = (st.spawns || []).filter((s) => g.ids.includes(s.route)).length;
    lines.push(`- Route ${g.ids.join(', ')}${g.approx ? ' (estimated)' : ''} · ${used} spawn${used === 1 ? '' : 's'}: ${path.map(([r, c]) => tileRef(r, c, state.stage.height)).join(' -> ')}`);
  });
  lines.push('');
  lines.push('## Enemy waves (count x enemy, route, time)');
  let spawnRows = 0;
  (st.waves || []).forEach((wv) => {
    const evs = (st.spawns || []).filter((s) => s.wave === wv.index);
    if (!evs.length || spawnRows >= 24) return;
    const groups = new Map();
    for (const s of evs) {
      const name = D.enemies[s.e]?.name || s.e;
      const key = `${s.route}|${name}`;
      const g = groups.get(key) || { route: s.route, name, n: 0, t0: s.t, t1: s.t };
      g.n += 1; g.t0 = Math.min(g.t0, s.t); g.t1 = Math.max(g.t1, s.t);
      groups.set(key, g);
    }
    const parts = [...groups.values()].sort((a, b) => a.t0 - b.t0).map((g) => `${g.n}x ${g.name} on route ${g.route} at ${g.t0.toFixed(1)}s${g.t1 > g.t0 ? `-${g.t1.toFixed(1)}s` : ''}`);
    spawnRows += 1;
    lines.push(`- Wave ${wv.index + 1}: ${parts.join('; ')}`);
  });
  if (!spawnRows) lines.push('- No spawn events in this stage file.');
  lines.push('');
  lines.push(manual ? '## Deploy order' : '## Placements');
  if (!items.length) lines.push('- No operators placed yet.');
  items.forEach((p) => {
    const op = D.opMap[p.opId];
    if (manual && op?.token) {
      lines.push(`${p.order}. ${p.opName} (roadblock) — tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}${p.time != null ? `, time ${Number(p.time).toFixed(1)}s` : ''}${p.note ? `, note: ${p.note}` : ''}${p.order === items.length ? ' — last deployed (bait)' : ''}`);
      return;
    }
    const skillText = p.skill != null && op?.skills?.[p.skill] ? `S${p.skill + 1} ${op.skills[p.skill].name}` : 'none';
    lines.push(manual
      ? `${p.order}. ${p.opName} [${p.opId}] — ${ROLE_INFO[p.role].label} at tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}, facing ${FACING_LABELS[p.facing || 0]}, time ${p.time != null ? `${Number(p.time).toFixed(1)}s` : 'not set'}, skill ${skillText}, range ${rangeLabel(op, p.rangeId)} (${p.rangeSet?.size || 0} tiles)${p.note ? `, note: ${p.note}` : ''}${p.order === items.length ? ' — last deployed (bait)' : ''}`
      : `- ${p.opName} [${p.opId}] — ${ROLE_INFO[p.role].label} at tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}, range ${rangeLabel(op, p.rangeId)} (${p.rangeSet?.size || 0} tiles)${p.score != null ? `, score ${p.score}` : ''}`);
  });
  lines.push('');
  if (manual && (st.tokens || []).length) {
    lines.push('## Roadblocks (deployable stage items)');
    tokenSummary(st, list, D.opMap).forEach((t) => lines.push(`- ${t.name}: the stage gives ${t.count}, ${t.left} not placed. Place on a ground tile; uses one deploy slot.`));
    lines.push('');
  }
  lines.push('## Enemy reach for placed tiles');
  const ctx = getCtx();
  if (!items.length) lines.push('- No placed tiles.');
  items.forEach((p) => {
    lines.push(`- ${p.opName} ${tileRef(p.tile.r, p.tile.c, state.stage.height)}: ${(ctx.underFire?.[p.tile.idx] || 0) > 0 ? 'inside estimated ranged-enemy reach' : 'outside ranged-enemy reach'}`);
  });
  if (manual) {
    const squad = getSquad();
    lines.push('');
    lines.push(`## Squad (${squad.length} of ${squadCap()}; on-map limit for this stage: ${st.deployLimit || 8})`);
    if (!squad.length) lines.push('- No squad members yet.');
    squad.forEach((id) => {
      const op = D.opMap[id];
      if (!op) return;
      const pi = list.findIndex((p) => p.opId === id);
      const roleLbl = ROLE_INFO[classifyOperator(op, D.ranges)].label;
      lines.push(`- ${operatorDisplayName(op)} [${id}] — ${roleLbl}, ${pi >= 0 ? `on map at deploy step ${pi + 1}` : 'bench (not on map)'}`);
    });
  }
  if (manual && (list.length || getSquad().length)) {
    lines.push('');
    lines.push('## Share');
    writeHash();
    lines.push(`Seed: ${encodeManualSeed(state.stageId, list)}`);
    lines.push(`Link: ${location.href}`);
  }
  lines.push('');
  lines.push('_Generated by Arknights Placement Tool. Tiles and routes are rebuilt from game data; enemy reach is an estimate. Reply with changes as tile (like C3), deploy step and time._');
  return lines.join('\n');
}

function buildAsciiMap() {
  const st = state.stage;
  if (!st) return '';
  const w = st.width, h = st.height;
  const sym = { ground: '.', high: '^', flex: '%', path: ':', wall: '#', blocked: 'x', hole: 'O', spawn: 'S', goal: 'G', heal: '+', teleport: 'T' };
  const cells = [];
  for (let i = 0; i < w * h; i++) cells.push(sym[st.tiles[i]?.kind] || '?');
  const marks = '123456789abc';
  let items = [];
  if (state.mode === 'manual') items = getManual();
  else if (state.plan) items = primaryPlacements();
  const placed = items.map((p, i) => {
    const op = D.opMap[p.opId];
    return { r: p.tile ? p.tile.r : p.r, c: p.tile ? p.tile.c : p.c, ch: marks[i] || '?', name: op ? operatorDisplayName(op) : (p.opName || p.opId) };
  }).filter((p) => Number.isInteger(p.r) && Number.isInteger(p.c) && p.r >= 0 && p.r < h && p.c >= 0 && p.c < w);
  placed.forEach((p) => { cells[p.r * w + p.c] = p.ch; });
  const lines = [];
  lines.push(`   ${Array.from({ length: w }, (_, c) => String(colNumber(c)).padStart(3, ' ')).join('')}`);
  for (let r = 0; r < h; r++) {
    const row = cells.slice(r * w, r * w + w).map((ch) => String(ch).padStart(3, ' ')).join('');
    lines.push(`${rowLetter(r, h)}  ${row}`);
  }
  lines.push('');
  lines.push('Legend: . ground  ^ high ground  % either  : enemy path  # blocked  x no deploy');
  lines.push('        O hole  S spawn  G goal  + heal  T teleport');
  if (placed.length) lines.push(`Deploy order: ${placed.map((p, i) => `${marks[i] || '?'} ${p.name}`).join(', ')}`);
  return lines.join('\n');
}

function renderAsciiCard() {
  const el = $('#ascii-map');
  if (!el) return;
  el.textContent = buildAsciiMap();
}

async function handleCopyBrief() {
  const text = buildAiBrief();
  if (!text) { toast('Open a stage first.'); return; }
  const ok = await copyText(text);
  toast(ok ? 'AI brief copied. Paste it into any AI chat to brainstorm this setup.' : 'Copy failed. Try Save image instead.', ok ? 3600 : 5000);
}

function handleDownloadEdit() {
  const { title, body } = buildEditNote();
  saveEditDraft();
  const blob = new Blob([`# ${title}\n\n${body}\n`], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `arknights-placement-tool-edit-${state.stageId}-${fileDate()}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Edit note downloaded as a Markdown file.');
}

function handleOpenIssue() {
  const cfg = window.SITE_CONFIG || {};
  if (!cfg.repoUrl) { toast('No repository URL configured. Use Copy note instead.'); return; }
  const { title, body } = buildEditNote();
  saveEditDraft();
  const url = `${cfg.repoUrl.replace(/\/$/, '')}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  window.open(url, '_blank', 'noopener');
}

// Hover range preview, quick-add drag and drop -------------------------------

function clearHoverRange() {
  $('#map-svg #hover-range')?.remove();
}

function drawHoverRange(idx) {
  const st = state.stage, svg = $('#map-svg');
  const op = D.opMap[state.manualOp];
  if (state.view || state.mode !== 'manual' || !st || !op || !svg) return;
  clearHoverRange();
  const list = getManual();
  if (list.some((p) => p.r * st.width + p.c === idx) || !manualTileOk(op, idx)) return;
  const w = st.width, h = st.height, cell = 64, padL = 34, padT = 30;
  const col = roleColor(classifyOperator(op, D.ranges));
  const rangeId = chooseRangeId(op, D.ranges, state.rangeByOp[op.id]);
  const set = rangeTileIndices(op, D.ranges, rangeId, idx, w, h);
  let out = '<g id="hover-range" pointer-events="none">';
  for (const i of set) {
    const r = Math.floor(i / w), c = i % w;
    out += `<rect x="${padL + c * cell + 3}" y="${padT + r * cell + 3}" width="${cell - 6}" height="${cell - 6}" fill="${col}" fill-opacity="0.15" stroke="${col}" stroke-opacity="0.65" stroke-width="1.5" stroke-dasharray="4 3"></rect>`;
  }
  out += `<rect x="${padL + (idx % w) * cell + 2}" y="${padT + Math.floor(idx / w) * cell + 2}" width="${cell - 4}" height="${cell - 4}" fill="none" stroke="#ffffff" stroke-width="2"></rect></g>`;
  svg.insertAdjacentHTML('beforeend', out);
}

function onMapHover(e) {
  if (state.mode !== 'manual' || !state.manualOp) { clearHoverRange(); return; }
  if (!e.target.closest?.('#map-svg')) {
    if (e.type === 'mouseout') clearHoverRange();
    return;
  }
  if (e.type === 'mouseout') {
    if (!e.relatedTarget?.closest?.('#map-svg [data-idx]')) clearHoverRange();
    return;
  }
  const tile = e.target.closest('#map-svg [data-idx]');
  if (tile) drawHoverRange(Number(tile.dataset.idx));
}

function onQuickDragStart(e) {
  const quick = e.target.closest?.('[data-quick-op]');
  if (!quick || state.mode !== 'manual' || state.view) return;
  if (quick.getAttribute('draggable') !== 'true') { e.preventDefault(); return; }
  e.dataTransfer.setData('text/plain', quick.dataset.quickOp);
  e.dataTransfer.effectAllowed = 'copy';
}

function onMapDragOver(e) {
  if (state.mode !== 'manual' || state.view) return;
  if (![...(e.dataTransfer?.types || [])].includes('text/plain')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
}

function onMapDrop(e) {
  if (state.mode !== 'manual' || state.view) return;
  e.preventDefault();
  const id = e.dataTransfer?.getData('text/plain');
  const op = D.opMap[id];
  const svg = $('#map-svg'), st = state.stage;
  if (!op || !svg || !st) return;
  const ctm = svg.getScreenCTM();
  if (!ctm) return;
  const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
  const sp = pt.matrixTransform(ctm.inverse());
  const c = Math.floor((sp.x - 34) / 64), r = Math.floor((sp.y - 30) / 64);
  if (r < 0 || c < 0 || r >= st.height || c >= st.width) return;
  const list = getManual();
  if (list.some((p) => p.opId === id)) {
    state.manualSelected = id; state.manualOp = null; state.opMenuOpen = true; ui.manualSuggestCache = null;
    renderAll();
    toast(`${operatorDisplayName(op)} is already placed. Selected it on the map.`);
    return;
  }
  if (list.length >= (st.deployLimit || 8)) { toast(`Map is full: this stage puts ${st.deployLimit || 8} operators on the map. Retreat one to the bench first.`); return; }
  state.manualSelected = null;
  state.manualOp = id;
  ui.manualSuggestCache = null;
  placeManualAt(r * st.width + c);
}

// ---------------------------------------------------------------------------
// Setup image export (PNG)
// ---------------------------------------------------------------------------

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(255, 178, 36, ${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function roundRectPath(g, x, y, w, h, r) {
  const rr = 0; // boxy corners in exports too
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

function wrapCanvasText(g, text, maxWidth) {
  const tokens = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  const push = () => { if (line) { lines.push(line); line = ''; } };
  for (const tok of tokens) {
    if (g.measureText(tok).width > maxWidth) {
      for (const ch of tok) {
        if (line && g.measureText(line + ch).width > maxWidth) push();
        line += ch;
      }
      continue;
    }
    const test = line ? `${line} ${tok}` : tok;
    if (line && g.measureText(test).width > maxWidth) { push(); line = tok; } else line = test;
  }
  push();
  return lines.length ? lines : [''];
}

function buildSetupCanvas() {
  const st = state.stage;
  if (!st) return null;
  const manual = state.mode === 'manual';
  const list = manual ? getManual() : [];
  const items = manual ? list.map((p, i) => manualView(p, i)).filter(Boolean) : primaryPlacements();
  const sel = selectedPlacement();
  const ordered = manual ? items : [...items].sort((a, b) => (a.rank || 0) - (b.rank || 0) || String(a.opName).localeCompare(String(b.opName)));
  const seedList = manual ? list : items.map((p) => ({
    opId: p.opId, r: p.tile.r, c: p.tile.c,
    facing: [0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0,
    skill: Number.isInteger(p.skill) ? p.skill : 0, note: p.note || '',
  }));
  const seed = (seedList.length || getSquad().length) ? encodeManualSeed(state.stageId, seedList) : '';
  const placedEarly = new Set(ordered.map((p) => p.opId));
  const squadEarly = manual ? getSquad() : [...new Set([...ordered.map((p) => p.opId), ...getSquad(), ...(state.roster || [])])];
  const restCount = squadEarly.filter((id) => !placedEarly.has(id)).length;
  const w = st.width, h = st.height, cell = 54;
  const padL = 30, padT = 24, pad = 20, sideW = 300, headH = 78;
  const footH = 72;
  const mapW = padL + w * cell + 8, mapH = padT + h * cell + 8;
  const rowsH = 44 + ordered.reduce((a, p) => a + (manual && (p.time != null || p.note) ? 56 : 44), 0) + restCount * 40 + 8;
  const bodyH = Math.max(mapH, rowsH, 150);
  const W = pad * 2 + mapW + 16 + sideW;
  const H = headH + bodyH + footH + pad;
  const scale = 2;
  const cv = document.createElement('canvas');
  cv.width = Math.round(W * scale); cv.height = Math.round(H * scale);
  const g = cv.getContext('2d');
  if (!g) return null;
  g.scale(scale, scale);
  const sans = '"Avenir Next", "Segoe UI", system-ui, sans-serif';
  const mono = 'ui-monospace, Consolas, "Liberation Mono", monospace';
  const cssVar = (name, fallback) => { try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; } catch { return fallback; } };
  g.fillStyle = cssVar('--bg', '#0b0f15'); g.fillRect(0, 0, W, H);

  // Header.
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillStyle = cssVar('--text', '#e9eef6'); g.font = `700 22px ${sans}`;
  g.fillText(`${st.code ? `${st.code} — ` : ''}${st.name}`, pad, 34);
  g.fillStyle = cssVar('--muted', '#95a5ba'); g.font = `12px ${sans}`;
  g.fillText(`${st.group || ''} · ${w} × ${h} tiles · ${st.deployLimit} deploy slots · ${st.totalEnemies} enemies`, pad, 54);
  g.fillStyle = manual ? cssVar('--amber', '#ffb224') : cssVar('--green', '#61d6a3'); g.font = `700 12px ${sans}`;
  g.fillText(manual ? `Arknights Placement Tool · Manual setup · ${list.length}/${st.deployLimit || 8} placed` : `Arknights Placement Tool · Placement plan · ${items.length} operators`, pad, 72);

  const ox = pad, oy = headH;
  const cx = (c) => ox + padL + c * cell + cell / 2;
  const cy = (r) => oy + padT + r * cell + cell / 2;

  // Tiles.
  const tileFill = { ground: '#6f5946', high: '#584b6b', flex: '#526154', path: '#252b35', wall: '#141a23', blocked: '#0f141c', hole: '#090d13', heal: '#2b7359', spawn: '#843e45', goal: '#2f7f74', teleport: '#443568' };
  st.tiles.forEach((t, idx) => {
    const r = Math.floor(idx / w), c = idx % w;
    g.fillStyle = tileFill[t.kind] || '#1a2230';
    g.fillRect(ox + padL + c * cell, oy + padT + r * cell, cell, cell);
    g.strokeStyle = 'rgba(8, 12, 18, .85)'; g.lineWidth = 1.5;
    g.strokeRect(ox + padL + c * cell, oy + padT + r * cell, cell, cell);
  });

  // Enemy reach hatch.
  const ctx = getCtx();
  if (state.showReach) {
    g.save(); g.strokeStyle = 'rgba(255, 120, 120, .34)'; g.lineWidth = 2;
    for (let idx = 0; idx < ctx.N; idx++) {
      if (!(ctx.underFire[idx] > 0)) continue;
      const r = Math.floor(idx / w), c = idx % w;
      const x = ox + padL + c * cell, y = oy + padT + r * cell;
      g.save(); g.beginPath(); g.rect(x, y, cell, cell); g.clip();
      for (let d = -cell; d < cell; d += 8) { g.beginPath(); g.moveTo(x + d, y + cell); g.lineTo(x + d + cell, y); g.stroke(); }
      g.restore();
    }
    g.restore();
  }

  // Enemy routes.
  if (state.showRoutes) {
    for (const geo of state.stageMeta.geoms) {
      if (!geo.path?.length) continue;
      g.strokeStyle = geo.color; g.globalAlpha = 0.75; g.lineWidth = 4; g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      geo.path.forEach(([r, c], i) => { if (i === 0) g.moveTo(cx(c), cy(r)); else g.lineTo(cx(c), cy(r)); });
      g.stroke(); g.globalAlpha = 1;
      const [sr, sc] = geo.path[0], [gr, gc] = geo.path[geo.path.length - 1];
      g.fillStyle = geo.color; g.beginPath(); g.arc(cx(sc), cy(sr), 9, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#0b1018'; g.font = `800 10px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(geo.ids[0]), cx(sc), cy(sr) + 0.5);
      g.fillStyle = geo.color; g.fillRect(cx(gc) - 5, cy(gr) - 5, 10, 10);
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    }
  }

  // Selected range.
  if (sel) {
    const col = sel.isManual ? sel.color : roleColor(sel.role);
    for (const idx of sel.rangeSet || []) {
      const r = Math.floor(idx / w), c = idx % w;
      g.fillStyle = hexA(col, 0.22); g.strokeStyle = hexA(col, 0.88); g.lineWidth = 1.6;
      roundRectPath(g, cx(c) - cell / 2 + 3, cy(r) - cell / 2 + 3, cell - 6, cell - 6, 10);
      g.fill(); g.stroke();
    }
  }

  // Placement markers: one number only. It matches the squad list.
  const numOf = new Map(ordered.map((q, i) => [q.id, i + 1]));
  for (const p of items) {
    const info = ROLE_INFO[p.role];
    const col = p.isManual ? p.color : info.color;
    const x = cx(p.tile.c), y = cy(p.tile.r), r = 15;
    const num = p.isManual ? p.order : (numOf.get(p.id) || 0);
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = col; g.fill();
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2; g.stroke();
    if ((p.isManual && p.opId === state.manualSelected) || (!p.isManual && p.id === sel?.id)) {
      g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke();
    }
    g.fillStyle = '#111720'; g.font = `800 15px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(num), x, y + 1);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    if (p.isManual && p.order === list.length) {
      g.fillStyle = '#ff7878'; g.beginPath(); g.arc(x + r - 3, y - r + 3, 6.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = `800 9px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('!', x + r - 3, y - r + 3.5);
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    }
    if (p.isManual && p.time != null) {
      g.fillStyle = cssVar('--text', '#e9eef6'); g.font = `700 11px ${sans}`; g.textAlign = 'center';
      g.fillText(`${Number(p.time).toFixed(1)}s`, x, y + r + 14);
      g.textAlign = 'left';
    }
  }

  // Squad column: placed operators in deploy order, then the rest of the squad.
  const sx = pad + mapW + 16;
  const CT = cssVar('--text', '#e9eef6');
  const CM = cssVar('--muted', '#95a5ba');
  const CL = cssVar('--line', '#2a374a');
  const maxY = oy + bodyH;
  const fit = (text, maxW) => {
    let t = String(text);
    if (g.measureText(t).width <= maxW) return t;
    while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  };
  const ARROWS = ['→', '↓', '←', '↑'];
  const skillName = (op, skillIndex) => {
    if (op?.token) return 'Roadblock';
    const k = Number.isInteger(skillIndex) ? skillIndex : 0;
    const sk = op?.skills?.[k];
    const nm = sk?.nameEn || sk?.name || sk?.nameZh || '';
    return `S${k + 1}${nm ? ` ${nm}` : ''}`;
  };
  const opById = (id) => D.opMap[id] || (D.operators || []).find((o) => o.id === id) || null;
  const placedIds = new Set(ordered.map((p) => p.opId));
  const squadIds = manual ? getSquad() : [...new Set([...ordered.map((p) => p.opId), ...getSquad(), ...(state.roster || [])])];
  const rest = squadIds.filter((id) => !placedIds.has(id)).map(opById).filter(Boolean);
  g.fillStyle = CT; g.font = `700 14px ${sans}`;
  g.fillText(`Squad (${squadIds.length})`, sx, oy + 12);
  g.fillStyle = CM; g.font = `10.5px ${sans}`;
  g.fillText(!ordered.length ? 'No numbered operators on the map yet.' : ordered.length === 1 ? 'Place the numbered operator. It matches the map.' : 'Place the numbered operators in order 1 → ' + ordered.length + '.', sx, oy + 26);
  g.textBaseline = 'alphabetic';
  let yy = oy + 36;
  if (!ordered.length && !rest.length) {
    g.fillStyle = CM; g.font = `12px ${sans}`;
    g.fillText(manual ? 'No operators placed yet.' : 'No placements to show.', sx, yy + 6);
    yy += 20;
  }
  for (let oi = 0; oi < ordered.length; oi++) {
    const p = ordered[oi];
    const op = p.isManual ? D.opMap[p.opId] : opById(p.opId);
    const extra = p.isManual && (p.time != null || p.note) ? `${p.time != null ? `Deploy at ${Number(p.time).toFixed(1)}s` : ''}${p.time != null && p.note ? ' · ' : ''}${p.note ? `Note: ${p.note}` : ''}` : '';
    const h = extra ? 56 : 44;
    if (yy + h > maxY) break;
    const info = ROLE_INFO[p.role];
    const col = p.isManual ? p.color : info.color;
    g.fillStyle = col; roundRectPath(g, sx, yy, 28, 26, 7); g.fill();
    g.fillStyle = '#111720'; g.font = `800 14px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(p.isManual ? p.order : oi + 1), sx + 14, yy + 13.5);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = CT; g.font = `700 13.5px ${sans}`;
    g.fillText(fit(`${p.opName}${p.isManual && p.order === list.length ? ' · last' : ''}`, sideW - 42), sx + 36, yy + 12);
    g.fillStyle = CT; g.font = `600 11px ${sans}`;
    const facing = [0, 1, 2, 3].includes(Number(p.facing)) ? Number(p.facing) : 0;
    const subline = op?.token ? `Tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)} · Roadblock` : `Tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)} ${ARROWS[facing]} · ${skillName(op, p.skill)}`;
    g.fillText(fit(subline, sideW - 36), sx + 36, yy + 27);
    if (extra) {
      g.fillStyle = CM; g.font = `10px ${sans}`;
      g.fillText(fit(extra, sideW - 36), sx + 36, yy + 40);
    }
    yy += h;
  }
  for (const op of rest) {
    if (yy + 40 > maxY) break;
    g.fillStyle = cssVar('--panel-3', '#243043'); roundRectPath(g, sx, yy, 28, 26, 7); g.fill();
    g.fillStyle = CM; g.font = `800 10px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(classAbbr(op), sx + 14, yy + 13.5);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = CT; g.font = `600 12.5px ${sans}`;
    g.fillText(fit(operatorDisplayName(op), sideW - 42), sx + 36, yy + 12);
    g.fillStyle = CM; g.font = `600 11px ${sans}`;
    g.fillText(fit(`Not placed · ${skillName(op, null)}`, sideW - 36), sx + 36, yy + 27);
    yy += 40;
  }

  // Share seed footer: the seed and the link, printed in full so the image works on its own.
  {
    const fy = headH + bodyH + 6;
    g.strokeStyle = CL; g.lineWidth = 1; g.beginPath(); g.moveTo(pad, fy); g.lineTo(W - pad, fy); g.stroke();
    g.fillStyle = CM; g.font = `700 11px ${sans}`;
    g.fillText('Seed · paste in the Seed box, or in Manual → Load seed', pad, fy + 16);
    const outSeed = seed;
    if (outSeed) {
      g.fillStyle = cssVar('--text', '#e9eef6'); g.font = `11px ${mono}`;
      wrapCanvasText(g, outSeed, W - pad * 2).slice(0, 2).forEach((ln, i) => g.fillText(ln, pad, fy + 32 + i * 13));
    } else {
      g.fillStyle = cssVar('--muted', '#95a5ba'); g.font = `11.5px ${sans}`;
      g.fillText('No placements or squad yet.', pad, fy + 32);
    }
    try {
      // The seed is enough to rebuild the setup, so the link line is only the page address.
      const link = `${location.origin}${location.pathname}`;
      g.fillStyle = CM; g.font = `700 11px ${sans}`;
      g.fillText('Link', pad, fy + 62);
      g.fillStyle = CM; g.font = `9px ${mono}`;
      g.fillText(link, pad + 36, fy + 62);
    } catch { /* ignore */ }
  }
  return cv;
}

function handleDownloadImage() {
  let cv = null;
  try { cv = buildSetupCanvas(); } catch (err) { cv = null; }
  if (!cv) { toast('Could not build the image for this stage.'); return; }
  try {
    cv.toBlob((blob) => {
      if (!blob) { toast('Could not build the image for this stage.'); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `arknights-placement-tool-${state.stageId}-${state.mode === 'manual' ? 'manual-setup' : 'plan'}-${fileDate()}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Setup image saved as PNG.');
    }, 'image/png');
  } catch (err) {
    toast('Could not build the image for this stage.');
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

async function switchStage(id) {
  if (!id || (id === state.stageId && state.stage)) return;
  if (!D.index.some((s) => s.id === id)) return;
  let st;
  try { st = await loadJSON(`data/stages/${id}.json`); } catch (err) { toast(`Could not load stage ${id}: ${err.message}`); return; }
  state.stageId = id; state.stage = st; state.stageMeta = buildRouteMeta(st);
  const limit = st.deployLimit || 8;
  if (state.roster.length > limit) { state.roster = state.roster.slice(0, limit); toast(`Roster trimmed to this stage's ${limit} deploy slots.`); }
  state.selected = null; state.selectedRoute = null; state.selectedEnemy = null; state.selectedSpawnKey = null;
  state.manualOp = null; state.manualSelected = null; state.manualQuery = ''; state.opMenuOpen = false; ui.manualSuggestCache = null;
  state.stageQuery = '';
  recompute();
  renderAll();
}

function selectSuggestion(id, { fromMap = false } = {}) {
  if (!allSuggestions().some((p) => p.id === id)) return;
  state.selected = id;
  renderMap(); renderMapLegend(); renderTabs(); renderInsight(); writeHash();
  if (fromMap && window.matchMedia('(max-width: 940px)').matches) {
    $('#insight')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function pickSpawn(el) {
  const route = Number(el.dataset.route), enemy = el.dataset.enemy, key = el.dataset.key || null;
  const same = state.selectedSpawnKey === key;
  state.selectedRoute = same ? null : route;
  state.selectedEnemy = same ? null : enemy;
  state.selectedSpawnKey = same ? null : key;
  renderMap(); renderTabContent();
}

function toggleEnemy(id) {
  const same = state.selectedEnemy === id && state.selectedRoute == null;
  state.selectedEnemy = same ? null : id;
  state.selectedRoute = null; state.selectedSpawnKey = null;
  renderMap(); renderTabContent();
}

const debouncedDraftSave = debounce(saveEditDraft, 350);

async function onClick(e) {
  const modal = $('#modal');
  if (e.target === modal) { closeModal(); return; }
  const squadAddBtn = e.target.closest('[data-action="squad-add"]');
  if (squadAddBtn && state.mode === 'manual') { addToSquad(squadAddBtn.dataset.op); return; }
  const quickOp = e.target.closest('[data-quick-op]');
  if (quickOp && state.mode === 'manual' && !state.view) {
    const id = quickOp.dataset.quickOp;
    const op = D.opMap[id];
    if (op) {
      const list = getManual();
      const limit = state.stage?.deployLimit || 8;
      if (list.some((p) => p.opId === id)) {
        state.manualSelected = id; state.manualOp = null; state.opMenuOpen = false; state.moving = null; state.showPins = false; ui.manualSuggestCache = null;
        renderAll();
        if (window.matchMedia('(max-width: 940px)').matches) $('#insight')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (list.length >= limit) {
        toast(`Map is full: this stage puts ${limit} operators on the map. Retreat one to the bench first.`);
      } else {
        state.manualOp = id; state.manualSelected = null; state.moving = null; state.opMenuOpen = false; state.showPins = false; ui.manualSuggestCache = null;
        renderAll();
        toast(`${operatorDisplayName(op)} is ready. Click a glowing tile.`);
      }
    }
    return;
  }
  const techSquadOp = e.target.closest('[data-tech-squad-op]');
  if (techSquadOp) { onTechPortraitClick(techSquadOp.dataset.techSquadOp); return; }
  const manualMarker = e.target.closest('[data-manual-id]');
  if (manualMarker) {
    if (ui.suppressClick) return;
    selectManualOp(manualMarker.dataset.manualId, { toggle: !state.view && state.manualSelected === manualMarker.dataset.manualId });
    if (!state.view && window.matchMedia('(max-width: 940px)').matches) $('#insight')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const ghostPin = e.target.closest('[data-manual-suggest-idx]');
  if (ghostPin && state.mode === 'manual') { placeManualAt(Number(ghostPin.dataset.manualSuggestIdx)); return; }
  const mapTile = e.target.closest('#map-svg [data-idx]');
  if (mapTile && state.mode === 'manual') { techTileClick(Number(mapTile.dataset.idx)); return; }
  const pickClass = e.target.closest('[data-pick-class]');
  if (pickClass && ui.picker) {
    ui.picker.className = pickClass.dataset.pickClass;
    renderPickerFilters(); renderPickerList();
    return;
  }
  const pick = e.target.closest('[data-pick-id]');
  if (pick) {
    if (pick.disabled) return;
    const id = pick.dataset.pickId;
    const op = D.opMap[id];
    if (!op || !ui.picker) return;
    if (ui.picker.mode === 'manual') {
      const limit = state.stage?.deployLimit || 8;
      const list = getManual();
      if (list.some((p) => p.opId === id)) { toast(`${operatorDisplayName(op)} is already placed.`); return; }
      if (list.length >= limit) { toast(`Map is full: this stage puts ${limit} operators on the map. Retreat one to the bench first.`); return; }
      state.manualOp = id;
      state.manualSelected = null;
      ui.manualSuggestCache = null;
      closeModal(); renderAll();
      toast(`${operatorDisplayName(op)} is ready. Click a highlighted tile, or a numbered suggestion pin.`);
    } else if (ui.picker.mode === 'roster') {
      const limit = state.stage?.deployLimit || 8;
      if (state.roster.includes(id)) return;
      if (state.roster.length >= limit) { toast(`Roster is full: this stage has ${limit} deploy slots.`); return; }
      state.roster.push(id);
      closeModal();
      recompute(); renderAll();
      toast(`Added ${operatorDisplayName(op)} to the roster.`);
    } else {
      state.oneOp = id;
      state.rangeByOp[id] = chooseRangeId(op, D.ranges, state.rangeByOp[id]);
      state.selected = null;
      closeModal();
      recompute(); renderAll();
    }
    return;
  }
  const modeBtn = e.target.closest('[data-mode]');
  if (modeBtn) {
    const mode = modeBtn.dataset.mode;
    if (mode !== state.mode) {
      state.mode = mode;
      if (mode === 'one' && !state.oneOp) {
        const preferred = D.opMap.char_172_svrash || D.starterIds[0] || D.operators[0];
        state.oneOp = preferred?.id || null;
        if (state.oneOp) state.rangeByOp[state.oneOp] = chooseRangeId(D.opMap[state.oneOp], D.ranges, state.rangeByOp[state.oneOp]);
      }
      state.selected = null;
      state.manualOp = null; state.manualSelected = null; state.opMenuOpen = false; ui.manualSuggestCache = null;
      recompute(); renderAll();
    }
    return;
  }
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    state.activeTab = tab.dataset.tab;
    renderTabs(); writeHash();
    return;
  }
  const suggestion = e.target.closest('[data-suggestion-id]');
  if (suggestion) {
    selectSuggestion(suggestion.dataset.suggestionId, { fromMap: suggestion.closest('#map-wrap') != null });
    return;
  }
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) return; // handled by change event
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (state.view && ['manual-skill','manual-up','manual-down','manual-remove','manual-clear','squad-clear','squad-add','squad-place','squad-remove','manual-load-seed','manual-load-seed-apply','manual-cancel-op','manual-copy-seed','clear-roster','starter','add-op','pick-op','remove-op','use-skill-range','tech-facing','tech-skill','tech-earlier','tech-later','tech-move','tech-retreat','tech-pins','tech-squad-remove','tech-suggest','tech-open-op','token-place'].includes(action)) return;
  switch (action) {
    case 'how': openHowModal(); break;
    case 'copy-link': {
      writeHash();
      const url = `${location.origin}${location.pathname}${location.search}${location.hash}`;
      const ok = await copyText(url);
      toast(ok ? 'Link copied.' : 'Copy failed. Copy the address bar link instead.', ok ? 2400 : 5000);
      break;
    }
    case 'open-menu': openMenuModal(); break;
    case 'open-help': openHelpModal(); break;
    case 'menu-how': closeModal(); openHowModal(); break;
    case 'menu-edit': closeModal(); openEditModal(); break;
    case 'menu-brief': closeModal(); await handleCopyBrief(); break;
    case 'menu-seed': closeModal(); openSeedModal(); break;
    case 'open-ops': openPicker(state.mode === 'manual' ? 'manual' : state.mode === 'one' ? 'one' : 'roster'); break;
    case 'seed-quick-load': { const sv = ($('#seed-quick')?.value || '').trim(); if (sv) await loadManualSeed(sv); break; }
    case 'stage-find-clear': state.stageQuery = ''; renderControls(); break;
    case 'theme': openThemeModal(); break;
    case 'set-theme': {
      const id = actionEl.dataset.themeId;
      applyTheme(id);
      const t = THEMES.find((x) => x.id === id);
      openThemeModal();
      toast(`${t ? t.name : 'Theme'} theme.`);
      break;
    }
    case 'edit': openEditModal(actionEl.dataset.kind || null); break;
    case 'modal-close': closeModal(); break;
    case 'add-op': openPicker('roster'); break;
    case 'pick-op': openPicker('one'); break;
    case 'remove-op': {
      state.roster = state.roster.filter((id) => id !== actionEl.dataset.op);
      state.selected = null; recompute(); renderAll(); break;
    }
    case 'starter': {
      const limit = state.stage?.deployLimit || 8;
      state.mode = 'roster';
      state.roster = D.starterIds.slice(0, limit);
      state.selected = null; recompute(); renderAll();
      toast('Starter lineup loaded: Fang, Cuora, Melantha, Kroos, Ansel and Lava.');
      break;
    }
    case 'clear-roster': state.roster = []; state.selected = null; recompute(); renderAll(); break;
    case 'stage-search-go': {
      const list = filteredStages();
      if (!list.length) { toast('No stage matches that search. Try a code like 1-7 or part of a stage name.'); break; }
      const pickStage = searchPick(list);
      state.groupId = pickStage.groupId;
      await switchStage(pickStage.id);
      break;
    }
    case 'pick-spawn': pickSpawn(actionEl); break;
    case 'pick-enemy': toggleEnemy(actionEl.dataset.enemy); break;
    case 'copy-edit': await handleCopyEdit(); break;
    case 'download-edit': handleDownloadEdit(); break;
    case 'open-issue': handleOpenIssue(); break;
    case 'manual-pick-op': openPicker('manual'); break;
    case 'manual-cancel-op': state.manualOp = null; ui.manualSuggestCache = null; renderAll(); break;
    case 'manual-select': {
      const id = actionEl.dataset.op;
      if (getManual().some((p) => p.opId === id)) {
        state.manualSelected = id; state.manualOp = null; state.opMenuOpen = false; state.moving = null; state.showPins = false; ui.manualSuggestCache = null;
        renderAll();
      }
      break;
    }
    case 'tech-facing': setTechFacing(actionEl.dataset.op, Number(actionEl.dataset.facing)); break;
    case 'tech-skill': setTechSkill(actionEl.dataset.op, Number(actionEl.dataset.skill)); break;
    case 'tech-earlier': moveManual(actionEl.dataset.op, -1); break;
    case 'tech-later': moveManual(actionEl.dataset.op, 1); break;
    case 'tech-move': {
      const op = actionEl.dataset.op;
      if (op && getManual().some((p) => p.opId === op)) {
        state.moving = op; state.manualOp = null; state.showPins = false; state.manualSelected = op; state.opMenuOpen = false;
        renderAll();
      }
      break;
    }
    case 'tech-retreat': state.moving = null; removeManual(actionEl.dataset.op); break;
    case 'tech-close': state.manualSelected = null; state.manualOp = null; state.moving = null; state.showPins = false; renderAll(); break;
    case 'tech-pins': state.showPins = !state.showPins; renderAll(); break;
    case 'tech-squad-remove': techRemoveFromSquad(actionEl.dataset.op); break;
    case 'tech-open-op': openPicker('manual'); break;
    case 'tech-suggest': techSuggest(); break;
    case 'manual-skill': setManualSkill(actionEl.dataset.op, Number(actionEl.dataset.skill)); break;
    case 'manual-help': state.panelHelp = !state.panelHelp; renderAll(); break;
    case 'squad-add': addToSquad(actionEl.dataset.op); break;
    case 'token-place': armNextToken(actionEl.dataset.token); break;
    case 'squad-place': armManualOp(actionEl.dataset.op); break;
    case 'squad-remove': removeFromSquad(actionEl.dataset.op); break;
    case 'squad-clear': clearSquad(); break;
    case 'manual-menu-close': state.opMenuOpen = false; renderAll(); break;
    case 'manual-up': moveManual(actionEl.dataset.op, -1); break;
    case 'manual-down': moveManual(actionEl.dataset.op, 1); break;
    case 'manual-remove': removeManual(actionEl.dataset.op); break;
    case 'manual-clear': clearManual(); break;
    case 'manual-copy-link': {
      writeHash();
      const p = new URLSearchParams(location.hash.slice(1));
      p.set('view', '1');
      const url = `${location.origin}${location.pathname}${location.search}#${p.toString()}`;
      const ok = await copyText(url);
      toast(ok ? 'Share link copied. It opens in view mode.' : 'Copy failed. Copy the address bar link instead.', ok ? 3600 : 5000);
      break;
    }
    case 'tech-view-prev': case 'tech-view-next': {
      const list = getManual();
      if (!list.length) break;
      let idx = list.findIndex((p) => p.opId === state.manualSelected);
      if (idx < 0) idx = 0;
      idx = Math.max(0, Math.min(list.length - 1, idx + (action === 'tech-view-next' ? 1 : -1)));
      state.manualSelected = list[idx].opId; state.opMenuOpen = false;
      renderAll();
      break;
    }
    case 'tech-edit-copy':
      state.view = false;
      writeHash(); renderAll();
      toast('You can edit this copy.');
      break;
    case 'manual-copy-seed': {
      const list = getManual();
      if (!list.length) { toast('Place at least one operator first, then copy the seed.'); break; }
      const ok = await copyText(encodeManualSeed(state.stageId, list));
      toast(ok ? 'Setup seed copied. Paste it into Load seed.' : 'Copy failed. Try Copy share link instead.', ok ? 3600 : 5000);
      break;
    }
    case 'manual-load-seed': openSeedModal(); break;
    case 'manual-load-seed-apply': await loadManualSeed($('#seed-input')?.value || ''); break;
    case 'download-image': handleDownloadImage(); break;
    case 'copy-brief': await handleCopyBrief(); break;
    case 'copy-ascii': {
      const map = buildAsciiMap();
      if (!map) { toast('Open a stage first.'); break; }
      const ok = await copyText(map);
      toast(ok ? 'Text map copied. Paste it where you post the setup.' : 'Copy failed. Select the map and copy it.', ok ? 3000 : 4500);
      break;
    }
    case 'use-skill-range': {
      const op = D.opMap[state.oneOp];
      const range = actionEl.dataset.range;
      if (op && range && op.rangeIds.includes(range)) {
        state.rangeByOp[op.id] = range; state.selected = null; recompute(); renderAll();
        toast(`Plan now uses ${rangeLabel(op, range)}.`);
      }
      break;
    }
    default: break;
  }
}

async function onChange(e) {
  const t = e.target;
  if (t.id === 'ch-select' || t.id === 'group-select') {
    state.groupId = t.value;
    state.stageQuery = '';
    const list = filteredStages();
    if (state.groupId !== 'all' && !list.some((s) => s.id === state.stageId) && list[0]) {
      await switchStage(list[0].id);
    } else renderControls();
    return;
  }
  if (t.id === 'num-select' || t.id === 'stage-select') { await switchStage(t.value); return; }
  if (t.id === 'range-select') {
    const op = D.opMap[state.oneOp];
    if (op && D.ranges[t.value] && op.rangeIds.includes(t.value)) {
      state.rangeByOp[op.id] = t.value; state.selected = null; recompute(); renderAll();
    }
    return;
  }
  if (t.id === 'edit-type') { ui.editKind = t.value; saveEditDraft(); return; }
  if (t.dataset?.manualTime) { setManualTime(t.dataset.manualTime, t.value); return; }
  const toggle = t.closest('[data-toggle]');
  if (toggle) {
    if (toggle.dataset.toggle === 'routes') state.showRoutes = toggle.checked;
    if (toggle.dataset.toggle === 'reach') state.showReach = toggle.checked;
    renderMapToggles(); renderMapLegend(); renderMap();
    return;
  }
}

function onInput(e) {
  const t = e.target;
  if (t.id === 'stage-find' || t.id === 'stage-search') {
    state.stageQuery = t.value;
    const sel = $('#num-select') || $('#stage-select');
    const list = filteredStages();
    if (sel) {
      sel.innerHTML = stageOptionsHtml(list);
      if (list.some((s) => s.id === state.stageId)) sel.value = state.stageId;
      else if (list[0]) sel.value = list[0].id;
    }
    const meta = $('.stage-meta-line');
    if (meta) meta.innerHTML = `<span>Showing <strong>${list.length}</strong> of ${D.index.length}</span><span>Enter to open</span>`;
    return;
  }
  if (t.id === 'manual-op-search') {
    state.manualQuery = t.value;
    renderManualQuickList();
    return;
  }
  if (t.id === 'picker-search' && ui.picker) {
    ui.picker.query = t.value;
    renderPickerList();
    return;
  }
  if (t.dataset?.techNote) {
    const p = getManual().find((x) => x.opId === t.dataset.techNote);
    if (p) { p.note = t.value.trim().slice(0, 80); debouncedTechPersist(); }
    return;
  }
  if (['edit-text', 'edit-operator', 'edit-author'].includes(t.id)) {
    debouncedDraftSave();
    return;
  }
}

function onKeydown(e) {
  if (e.key === 'Enter' && (e.target.id === 'stage-find' || e.target.id === 'stage-search')) {
    e.preventDefault();
    $('[data-action="stage-search-go"]')?.click();
    if (!$('[data-action="stage-search-go"]')) {
      const pick = searchPick();
      if (pick) { state.groupId = pick.groupId; switchStage(pick.id); }
      else toast('No stage matches that search. Try a code like 1-7 or part of a stage name.');
    }
    return;
  }
  const modalOpen = Boolean($('#modal')?.open);
  if (state.mode === 'manual' && !state.view && (e.key === 'Delete' || e.key === 'Backspace') && state.manualSelected && !modalOpen && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')) {
    e.preventDefault();
    removeManual(state.manualSelected);
    return;
  }
  if (e.key === 'Escape' && state.mode === 'manual' && !modalOpen) {
    if (state.moving) { state.moving = null; renderAll(); return; }
    if (state.showPins) { state.showPins = false; renderAll(); return; }
    if (state.manualOp) { state.manualOp = null; ui.manualSuggestCache = null; renderAll(); return; }
    if (state.manualSelected) { state.manualSelected = null; renderAll(); return; }
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-suggestion-id], [data-manual-id], [data-manual-suggest-idx], [data-quick-op]')) {
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
}

async function applyHashChange() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.toString() || !state.stage) return;
  const prevStage = state.stageId;
  // Clear per-stage selections first; parseHash then fills them only if the new
  // shared link names them.
  state.selected = null; state.selectedRoute = null; state.selectedEnemy = null; state.selectedSpawnKey = null;
  state.manualOp = null; state.manualSelected = null; state.opMenuOpen = false; ui.manualSuggestCache = null;
  parseHash();
  if (state.stageId !== prevStage && D.index.some((s) => s.id === state.stageId)) {
    try {
      state.stage = await loadJSON(`data/stages/${state.stageId}.json`);
      state.stageMeta = buildRouteMeta(state.stage);
      state.groupId = state.stage.groupId || 'all';
    } catch {
      // Keep the previous stage if the shared link points to a broken file.
      state.stageId = prevStage;
    }
  }
  const limit = state.stage?.deployLimit || 8;
  if (state.roster.length > limit) state.roster = state.roster.slice(0, limit);
  recompute(); renderAll();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  try {
    const [opData, enemyData, indexData, meta, curation] = await Promise.all([
      loadJSON('data/operators.json'), loadJSON('data/enemies.json'), loadJSON('data/stages-index.json'),
      loadJSON('data/meta.json'), loadJSON('community/curation.json').catch(() => ({ operators: {}, stages: {} })),
    ]);
    D.operators = opData.operators || [];
    D.opMap = Object.fromEntries(D.operators.map((o) => [o.id, o]));
    setOperatorNames(D.operators);
    D.ranges = opData.ranges || {};
    D.enemies = enemyData.enemies || {};
    D.index = indexData.stages || [];
    D.groups = indexData.groups || [];
    D.categories = indexData.categories || [];
    D.meta = meta;
    D.curation = { operators: curation.operators || {}, stages: curation.stages || {} };
    D.starterIds = STARTER_NAMES.map((n) => D.operators.find((o) => o.nameEn === n || o.name === n)?.id).filter(Boolean);
  } catch (err) {
    const controls = $('#controls');
    if (controls) controls.innerHTML = `<div class="warning-item">Could not load the local data files.<br>${esc(err.message)}<br><br>Run <span class="mono">node scripts/build-data.mjs</span> in the project folder, then start the local server with <span class="mono">npm start</span> or <span class="mono">node scripts/serve.mjs</span>.</div>`;
    return;
  }

  // Defaults, then apply a shared link if present.
  state.stageId = D.index.some((s) => s.id === 'main_01-07') ? 'main_01-07' : D.index[0]?.id || null;
  state.roster = [...D.starterIds];
  state.oneOp = D.opMap.char_172_svrash?.id || D.starterIds.find((id) => classifyOperator(D.opMap[id], D.ranges) === 'dps') || D.operators[0]?.id || null;
  state.manualByStage = loadManualStore();
  state.squadByStage = loadSquadStore();
  state.manualOp = null; state.manualSelected = null; state.opMenuOpen = false; ui.manualSuggestCache = null;
  const hadHash = parseHash();
  if (!state.stageId) {
    $('#controls').innerHTML = '<div class="warning-item">No stages were found in data/stages-index.json. Run node scripts/build-data.mjs first.</div>';
    return;
  }
  try {
    state.stage = await loadJSON(`data/stages/${state.stageId}.json`);
  } catch (err) {
    const fallback = D.index.find((s) => s.id !== state.stageId);
    if (!fallback) { $('#controls').innerHTML = `<div class="warning-item">Could not load the stage file: ${esc(err.message)}</div>`; return; }
    state.stageId = fallback.id;
    state.stage = await loadJSON(`data/stages/${fallback.id}.json`);
  }
  state.stageMeta = buildRouteMeta(state.stage);
  const limit = state.stage.deployLimit || 8;
  if (state.roster.length > limit) state.roster = state.roster.slice(0, limit);
  if (state.oneOp) state.rangeByOp[state.oneOp] = chooseRangeId(D.opMap[state.oneOp], D.ranges, state.rangeByOp[state.oneOp]);
  state.groupId = state.stage.groupId || 'all';
  recompute();
  renderAll();

  document.addEventListener('click', onClick);
  document.addEventListener('change', onChange);
  document.addEventListener('input', onInput);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('dragstart', onQuickDragStart);
  document.addEventListener('mouseover', onMapHover);
  document.addEventListener('mouseout', onMapHover);
  const mapWrapEl = $('#map-wrap');
  if (mapWrapEl) {
    mapWrapEl.addEventListener('dragover', onMapDragOver);
    mapWrapEl.addEventListener('drop', onMapDrop);
    mapWrapEl.addEventListener('pointerdown', onTechMarkerDown);
  }
  bindContextMenu(document, '.portrait[data-tech-squad-op], .op-chip[data-manual-id]', openSquadContextMenu);
  const tbar = $('#tech-squad-bar');
  if (tbar) {
    tbar.addEventListener('pointerdown', onTechPortraitDown);
    tbar.addEventListener('dragstart', (e) => { if (e.target.closest('.portrait')) e.preventDefault(); });
  }
  window.addEventListener('pointermove', (e) => { onTechPortraitMove(e); onTechMarkerMove(e); }, { passive: false });
  window.addEventListener('pointerup', () => { onTechPortraitUp(); onTechMarkerUp(); });
  window.addEventListener('pointercancel', () => { onTechPortraitCancel(); clearTechFaceDrag(); });
  window.addEventListener('resize', positionOpMenu);
  window.addEventListener('hashchange', applyHashChange);
  // If the shared link named a selection, keep it; otherwise recompute already picked #1.
  if (hadHash) writeHash();
}

boot();
