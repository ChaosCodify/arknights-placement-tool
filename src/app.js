import {
  planStage, classifyOperator, chooseRangeId, getRangeOffsets, buildStageContext, ROLE_INFO,
} from './planner.js';
import { initMarquees } from './marquee.js';
import { rowLetter, colNumber, tileRef } from './coords.js';
import { bindContextMenu, showMenu } from './ctxmenu.js';
import { opChipName, setOperatorNames } from './short-name.js';
import { isTokenOp, attachStageTokens, nextFreeTokenId, nextFreeTokenIdForInstance, tokenSummary } from './tokens.js';

// ---------------------------------------------------------------------------
// Constants and state
// ---------------------------------------------------------------------------

const SQUAD_MAX = 12;
const SEED_PREFIX = 'SW1-';
const MANUAL_STORE_KEY = 'stagewise.manual.v2';
const LEGACY_MANUAL_KEY = 'stagewise.manual.v1';
const SQUAD_STORE_KEY = 'stagewise.squad.v1';
const EDIT_DRAFT_KEY = 'stagewise.editDraft.v1';
const STARTER_NAMES = ['Fang', 'Cuora', 'Melantha', 'Kroos', 'Ansel', 'Lava'];
const ROLE_COLORS = { lane: '#ffb224', healer: '#2ee6a6', dps: '#ff6b9d' };
const ROUTE_COLORS = ['#ffa24a', '#3fd0b0', '#ff8fc7', '#c8e06a', '#c39bff', '#ffd166', '#7fe0a8', '#ff7a7a', '#e8c47a', '#e6a8ff'];
const FACING_LABELS = ['Right', 'Down', 'Left', 'Up'];
const FACING_ARROWS = ['→', '↓', '←', '↑'];
const fileDate = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };
const CELL = 64, PAD_L = 34, PAD_T = 30, PAD_R = 10, PAD_B = 10;

const state = {
  stageId: null, stage: null, stageMeta: null, groupId: null,
  mode: 'squad', oneOp: null, onePlan: null, oneSel: 0,
  view: false, viewStep: 0,
  placementsByStage: {}, squadByStage: {},
  selected: null, armed: null, moving: null, showPins: false,
  showRoutes: true, showReach: false,
  stageQuery: '', opQuery: '', opClass: 'All',
};
const D = { operators: [], opMap: {}, ranges: {}, enemies: {}, index: [], groups: [], categories: [], meta: null, curation: { operators: {}, stages: {} }, starterIds: [] };
const ui = { ctxCache: null, routeW: null, fit: null, modal: null, suppressClick: false };

// ---------------------------------------------------------------------------
// Basic helpers
// ---------------------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attr = esc;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function debounce(fn, ms) {
  let timer = null;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

function toast(message, ms = 2400) {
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

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    return true;
  } catch { return false; }
}

function operatorDisplayName(op) {
  const name = op?.nameEn || op?.name || op?.nameZh || op?.id || '';
  if (name.includes(' the ')) {
    const m = /(\d+)$/.exec(String(op.id || ''));
    const n = m ? Number(m[1]) : 0;
    if (n >= 2) return `${name.split(' the ')[0].trim()} ${n}`;
  }
  return name;
}

// ---------------------------------------------------------------------------
// Seed, storage, share links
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

function encodeSeed() {
  const list = getPlacements();
  const payload = {
    v: 2, s: state.stageId,
    p: list.map((p) => {
      const row = [p.opId, p.r, p.c, p.facing || 0, Number.isInteger(p.skill) ? p.skill : 0];
      if (p.note) row.push(p.note);
      return row;
    }),
    q: getSquad(),
  };
  return SEED_PREFIX + b64UrlEncode(JSON.stringify(payload));
}

function decodeSeed(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text) || text.includes('#')) {
    const hash = text.includes('#') ? text.slice(text.indexOf('#') + 1) : (text.split('?')[1] || '');
    const s = new URLSearchParams(hash).get('strat');
    if (s) text = s.trim();
  }
  if (!text.startsWith(SEED_PREFIX)) return null;
  let payload;
  try { payload = JSON.parse(b64UrlDecode(text.slice(SEED_PREFIX.length))); } catch { return null; }
  if (!payload || (payload.v !== 1 && payload.v !== 2) || typeof payload.s !== 'string' || !Array.isArray(payload.p)) return null;
  const placements = payload.p.map((row) => {
    if (!Array.isArray(row)) return null;
    const [opId, r, c, a, b, note] = row;
    if (payload.v === 1) return { opId, r: Number(r), c: Number(c), facing: 0, skill: a != null && b != null ? b : undefined, note: '' };
    return { opId, r: Number(r), c: Number(c), facing: Number(a) || 0, skill: b == null ? undefined : b, note: typeof note === 'string' ? note : '' };
  }).filter(Boolean);
  const squad = Array.isArray(payload.q) ? payload.q.filter((id) => typeof id === 'string') : [];
  return { s: payload.s, placements, squad };
}

function loadStore(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

function saveStores() {
  try {
    getSquad();
    localStorage.setItem(MANUAL_STORE_KEY, JSON.stringify(state.placementsByStage));
    localStorage.setItem(SQUAD_STORE_KEY, JSON.stringify(state.squadByStage));
  } catch { /* storage can be disabled */ }
}

function writeHash() {
  if (!state.stageId || !state.stage) return;
  const p = new URLSearchParams();
  p.set('stage', state.stageId);
  if (state.mode === 'one' && state.oneOp) p.set('op', state.oneOp);
  else if (getPlacements().length || getSquad().length) p.set('strat', encodeSeed());
  if (state.view) p.set('view', '1');
  const hash = p.toString();
  if (location.hash.slice(1) !== hash) history.replaceState(null, '', `${location.pathname}${location.search}#${hash}`);
}

function buildShareUrl() {
  const p = new URLSearchParams();
  p.set('stage', state.stageId);
  if (state.mode === 'one' && state.oneOp) p.set('op', state.oneOp);
  else p.set('strat', encodeSeed());
  p.set('view', '1');
  return `${location.origin}${location.pathname}${location.search}#${p.toString()}`;
}

// ---------------------------------------------------------------------------
// Placements, squad, ranges, facing
// ---------------------------------------------------------------------------

function tileOk(op, idx, st = state.stage) {
  if (!st || !op || !Number.isInteger(idx) || idx < 0 || idx >= st.tiles.length) return false;
  const build = st.tiles[idx]?.build || 'none';
  if (!['melee', 'ranged', 'all'].includes(build)) return false;
  if (op.position === 'MELEE') return build === 'melee' || build === 'all';
  if (op.position === 'RANGED') return build === 'ranged' || build === 'all';
  return true;
}

function normalizePlacements(raw, stage = state.stage) {
  if (!Array.isArray(raw) || !stage) return [];
  const limit = stage.deployLimit || 8;
  const out = [], seenOps = new Set(), seenTiles = new Set();
  for (const item of raw) {
    if (!item) continue;
    const op = D.opMap[item.opId];
    if (!op || seenOps.has(item.opId)) continue;
    const r = Number(item.r), c = Number(item.c);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= stage.height || c >= stage.width) continue;
    const idx = r * stage.width + c;
    if (seenTiles.has(idx) || !tileOk(op, idx, stage)) continue;
    let facing = Number(item.facing);
    if (![0, 1, 2, 3].includes(facing)) facing = 0;
    const skills = op.skills || [];
    let skill = 0;
    if (Number.isInteger(item.skill) && item.skill >= 0 && item.skill < skills.length) skill = item.skill;
    const note = typeof item.note === 'string' ? item.note.trim().slice(0, 80) : '';
    out.push({ opId: item.opId, r, c, facing, skill: skills.length ? skill : null, note });
    seenOps.add(item.opId); seenTiles.add(idx);
    if (out.length >= limit) break;
  }
  return out;
}

function getPlacements() {
  if (!state.stage) return [];
  const id = state.stageId;
  const norm = normalizePlacements(state.placementsByStage[id], state.stage);
  state.placementsByStage[id] = norm;
  return norm;
}

function squadCap() {
  return Math.max(SQUAD_MAX, state.stage?.deployLimit || 8);
}

function getSquad() {
  if (!state.stage) return [];
  const cap = squadCap();
  const out = [];
  const add = (id) => {
    if (typeof id === 'string' && D.opMap[id] && !D.opMap[id].token && !out.includes(id) && out.length < cap) out.push(id);
  };
  for (const p of getPlacements()) add(p.opId);
  const stored = state.squadByStage[state.stageId];
  const base = Array.isArray(stored) ? stored : D.starterIds;
  for (const id of base) add(id);
  state.squadByStage[state.stageId] = out;
  return out;
}

function getBenchOps() {
  const placed = new Set(getPlacements().map((p) => p.opId));
  return getSquad().filter((id) => !placed.has(id)).map((id) => D.opMap[id]).filter(Boolean);
}

function rangeIdFor(op, p) {
  if (p && Number.isInteger(p.skill) && op?.skills?.[p.skill]) {
    const sk = op.skills[p.skill];
    if (sk.rangeId && D.ranges[sk.rangeId]) return sk.rangeId;
  }
  return chooseRangeId(op, D.ranges);
}

function facingOffsets(offsets, facing) {
  let arr = (offsets || [[0, 0]]).map(([dr, dc]) => [Number(dr), Number(dc)]);
  for (let k = 0; k < (facing || 0); k++) arr = arr.map(([dr, dc]) => [dc, -dr]);
  return arr;
}

function rangeSetFor(op, r, c, rangeId, facing = 0) {
  const st = state.stage;
  const set = new Set();
  if (!st || !op) return set;
  const { offsets } = getRangeOffsets(op, D.ranges, rangeId);
  const w = st.width, h = st.height;
  for (const [dr, dc] of facingOffsets(offsets, facing)) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && cc >= 0 && rr < h && cc < w) set.add(rr * w + cc);
  }
  return set;
}

function routeWeights() {
  if (ui.routeW && ui.routeW.stageId === state.stageId) return ui.routeW.arr;
  const st = state.stage, w = st.width, N = w * st.height;
  const arr = new Float64Array(N);
  for (const rt of st.routes || []) for (const [r, c] of rt.path || []) arr[r * w + c] += 1;
  ui.routeW = { stageId: state.stageId, arr };
  return arr;
}

function bestFacing(op, r, c, rangeId) {
  const weights = routeWeights();
  let best = 0, bestScore = -1;
  for (let f = 0; f < 4; f++) {
    let score = 0;
    for (const idx of rangeSetFor(op, r, c, rangeId, f)) score += weights[idx] || 0;
    if (score > bestScore + 1e-9) { bestScore = score; best = f; }
  }
  return best;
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

// ---------------------------------------------------------------------------
// Placement actions
// ---------------------------------------------------------------------------

function selectOp(opId, { toggle = false } = {}) {
  const list = getPlacements();
  const i = list.findIndex((p) => p.opId === opId);
  if (toggle && state.selected === opId && !state.moving) {
    state.selected = null; state.showPins = false; renderAll(); return;
  }
  state.selected = opId; state.armed = null; state.moving = null; state.showPins = false;
  if (state.view && i >= 0) state.viewStep = i;
  renderAll();
}

function onPortraitClick(opId) {
  if (ui.suppressClick) return;
  const list = getPlacements();
  const i = list.findIndex((p) => p.opId === opId);
  if (state.view) { if (i >= 0) selectOp(opId); return; }
  if (i >= 0) { selectOp(opId, { toggle: true }); return; }
  if (state.armed === opId) { state.armed = null; state.showPins = false; renderAll(); return; }
  if (list.length >= (state.stage.deployLimit || 8)) { toast('Map is full. Remove or move an operator first.'); return; }
  state.armed = opId; state.selected = null; state.moving = null; state.showPins = false;
  if (!getSquad().includes(opId)) state.squadByStage[state.stageId] = [...getSquad(), opId];
  renderAll();
}

// Right-click / long-press menu for squad bar portraits and map badges.
function openSquadContextMenu(el, x, y) {
  if (state.view) return false;
  const opId = el.dataset.squadOp || el.dataset.op;
  if (!opId || !D.opMap[opId]) return false;
  const placed = getPlacements().some((p) => p.opId === opId);
  if (isTokenOp(D.opMap[opId])) {
    if (!placed) return false;
    return showMenu([
      { key: 'edit', label: 'Edit on map' },
      null,
      { key: 'retreat', label: 'Remove from map', danger: true },
    ], x, y, (key) => {
      if (key === 'edit') selectOp(opId);
      else if (key === 'retreat') removePlacement(opId);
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
    if (key === 'edit') selectOp(opId);
    else if (key === 'retreat') removePlacement(opId);
    else if (key === 'place') onPortraitClick(opId);
    else if (key === 'remove') removeFromSquad(opId);
  });
}

function handleTileClick(idx) {
  const st = state.stage;
  if (!st || state.mode !== 'squad' || !Number.isInteger(idx)) return;
  const list = getPlacements();
  const r = Math.floor(idx / st.width), c = idx % st.width;
  if (state.view) {
    const occ = list.find((p) => p.r === r && p.c === c);
    if (occ) selectOp(occ.opId);
    return;
  }
  if (state.moving) {
    const mId = state.moving;
    const op = D.opMap[mId];
    const i = list.findIndex((p) => p.opId === mId);
    if (!op || i < 0) { state.moving = null; state.selected = null; renderAll(); return; }
    if (!tileOk(op, idx, st)) { toast(`${operatorDisplayName(op)} needs a ${op.position === 'RANGED' ? 'high-ground' : 'ground'} tile.`); return; }
    if (list.some((p) => p.r === r && p.c === c && p.opId !== mId)) { toast('That tile is taken.'); return; }
    list[i].r = r; list[i].c = c;
    state.placementsByStage[state.stageId] = list;
    state.moving = null; state.selected = mId;
    saveStores(); renderAll();
    toast('Moved.');
    return;
  }
  if (state.armed) {
    const op = D.opMap[state.armed];
    if (!op) { state.armed = null; renderAll(); return; }
    const occ = list.find((p) => p.r === r && p.c === c);
    if (occ) { state.armed = null; state.showPins = false; selectOp(occ.opId); return; }
    if (!tileOk(op, idx, st)) { toast(`${operatorDisplayName(op)} needs a ${op.position === 'RANGED' ? 'high-ground' : 'ground'} tile.`); return; }
    if (list.length >= (st.deployLimit || 8)) { toast('Map is full.'); return; }
    const entry = { opId: op.id, r, c, facing: 0, skill: op.skills?.length ? 0 : null, note: '' };
    list.push(entry);
    state.placementsByStage[state.stageId] = list;
    state.armed = nextFreeTokenIdForInstance(op, st, list, D.opMap);
    state.showPins = false; state.selected = state.armed ? null : op.id;
    saveStores(); renderAll();
    toast(`${operatorDisplayName(op)} placed.`);
    return;
  }
  const occ = list.find((p) => p.r === r && p.c === c);
  if (occ) { selectOp(occ.opId); return; }
  if (state.selected) { state.selected = null; renderAll(); }
}

function placeFromPin(idx) {
  if (state.view || !state.armed) return;
  handleTileClick(idx);
}

function removePlacement(opId) {
  const list = getPlacements();
  const i = list.findIndex((p) => p.opId === opId);
  if (i < 0) return;
  list.splice(i, 1);
  state.placementsByStage[state.stageId] = list;
  if (state.selected === opId) state.selected = list[Math.min(i, list.length - 1)]?.opId || null;
  if (state.armed === opId) state.armed = null;
  state.moving = null; state.showPins = false;
  saveStores(); renderAll();
  const op = D.opMap[opId];
  if (isTokenOp(op)) toast(`${operatorDisplayName(op)} removed from the map.`);
  else toast(`${op ? operatorDisplayName(op) : 'Operator'} retreated.`);
}

function removeFromSquad(opId) {
  state.placementsByStage[state.stageId] = getPlacements().filter((p) => p.opId !== opId);
  state.squadByStage[state.stageId] = getSquad().filter((id) => id !== opId);
  if (state.armed === opId) state.armed = null;
  if (state.selected === opId) state.selected = null;
  state.showPins = false;
  saveStores(); renderAll();
  const op = D.opMap[opId];
  toast(`${op ? operatorDisplayName(op) : 'Operator'} removed.`);
}

function setFacing(opId, facing) {
  const p = getPlacements().find((x) => x.opId === opId);
  if (!p || ![0, 1, 2, 3].includes(facing)) return;
  p.facing = facing;
  saveStores(); renderAll();
}

function setSkill(opId, skillIndex) {
  const list = getPlacements();
  const p = list.find((x) => x.opId === opId);
  const op = D.opMap[opId];
  if (!p || !op || !op.skills?.[skillIndex]) return;
  p.skill = skillIndex;
  state.selected = opId;
  state.showPins = false;
  saveStores(); renderAll();
}

function movePlacement(opId, dir) {
  const list = getPlacements();
  const i = list.findIndex((p) => p.opId === opId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  state.placementsByStage[state.stageId] = list;
  state.selected = opId;
  saveStores(); renderAll();
  toast(`Step ${j + 1}.`);
}

function movePlacementTo(opId, toIndex) {
  const list = getPlacements();
  const from = list.findIndex((p) => p.opId === opId);
  if (from < 0) return;
  const to = clamp(toIndex, 0, list.length - 1);
  if (from === to) return;
  const [p] = list.splice(from, 1);
  list.splice(to, 0, p);
  state.placementsByStage[state.stageId] = list;
  state.selected = opId;
  saveStores(); renderAll();
  toast(`Step ${to + 1}.`);
}

function clearMap() {
  if (!getPlacements().length) return;
  state.placementsByStage[state.stageId] = [];
  state.selected = null; state.armed = null; state.moving = null; state.showPins = false;
  saveStores(); renderAll();
  toast('Map cleared.');
}

function clearSquad() {
  if (!getSquad().length && !getPlacements().length) return;
  state.placementsByStage[state.stageId] = [];
  state.squadByStage[state.stageId] = [];
  state.selected = null; state.armed = null; state.moving = null; state.showPins = false;
  saveStores(); renderAll();
  toast('Squad cleared.');
}

// ---------------------------------------------------------------------------
// Suggest, one-operator plan, archetype pins
// ---------------------------------------------------------------------------

function allPlanPlacements(plan) {
  const out = [];
  for (const role of ['lane', 'healer', 'dps']) out.push(...(plan.groups?.[role] || []));
  return out;
}

function suggest() {
  if (state.view) return;
  if (state.mode === 'one') { computeOnePlan(); renderAll(); return; }
  const st = state.stage;
  if (!st) return;
  const limit = st.deployLimit || 8;
  const squad = getSquad().slice(0, limit).map((id) => D.opMap[id]).filter(Boolean);
  if (!squad.length) { toast('Add operators first.'); return; }
  const groups = { lane: [], healer: [], dps: [] };
  for (const op of squad) groups[classifyOperator(op, D.ranges)].push(op);
  let plan;
  try { plan = planStage({ stage: st, enemies: D.enemies, ranges: D.ranges, groups, single: false, alternatives: 1 }); } catch { toast('Could not plan this stage.'); return; }
  const all = allPlanPlacements(plan);
  const seen = new Set();
  const out = [];
  for (const s of plan.deployOrder || []) {
    if (!D.opMap[s.opId] || seen.has(s.opId)) continue;
    const op = D.opMap[s.opId];
    const p = (plan.groups?.[s.role] || []).find((x) => x.id === s.placementId) || all.find((x) => x.opId === s.opId);
    const rangeId = p?.rangeId || chooseRangeId(op, D.ranges);
    out.push({ opId: s.opId, r: s.tile.r, c: s.tile.c, facing: bestFacing(op, s.tile.r, s.tile.c, rangeId), skill: op.skills?.length ? 0 : null, note: '' });
    seen.add(s.opId);
  }
  if (!out.length) { toast('No tiles found for this squad.'); return; }
  const prev = new Map(getPlacements().map((p) => [p.opId, p]));
  for (const p of out) {
    const old = prev.get(p.opId);
    if (old && old.r === p.r && old.c === p.c) {
      if (old.note) p.note = old.note;
      if (old.skill != null) p.skill = old.skill;
    }
  }
  // Roadblocks stay where they are and keep their deploy slots.
  const tokenKeep = getPlacements().filter((p) => isTokenOp(D.opMap[p.opId]));
  const placed = [...out.slice(0, Math.max(0, limit - tokenKeep.length)), ...tokenKeep];
  state.placementsByStage[state.stageId] = placed;
  state.selected = placed[0]?.opId || null;
  state.armed = null; state.moving = null; state.showPins = false;
  saveStores(); renderAll();
  toast(`Placed ${placed.length - tokenKeep.length} of ${squad.length}. Suggest is very experimental: check every tile.`, 3600);
}

function pinsFor(opId) {
  const op = D.opMap[opId], st = state.stage;
  if (!op || !st || state.mode !== 'squad' || isTokenOp(op)) return [];
  const list = getPlacements();
  const limit = st.deployLimit || 8;
  if (list.length >= limit || list.some((p) => p.opId === opId)) return [];
  const w = st.width;
  const occupied = new Set(list.map((p) => p.r * w + p.c));
  const role = classifyOperator(op, D.ranges);
  const rangeId = chooseRangeId(op, D.ranges);
  if (role === 'healer') {
    const fighters = list.filter((p) => { const t = D.opMap[p.opId]; return t && classifyOperator(t, D.ranges) === 'lane'; });
    const targets = fighters.length ? fighters : list;
    const ctx = getCtx();
    const arr = [];
    for (let idx = 0; idx < st.tiles.length; idx++) {
      if (occupied.has(idx) || !tileOk(op, idx, st)) continue;
      const r = Math.floor(idx / w), c = idx % w;
      const set = rangeSetFor(op, r, c, rangeId, 0);
      const covered = targets.filter((t) => set.has(t.r * w + t.c));
      if (targets.length && !covered.length) continue;
      const safe = !(ctx.underFire?.[idx] > 0);
      const score = (targets.length ? 75 * covered.length / targets.length : 0) + (safe ? (targets.length ? 25 : 55) : (targets.length ? 12 : 35));
      arr.push({ idx, r, c, score, safe });
    }
    arr.sort((a, b) => b.score - a.score || Number(b.safe) - Number(a.safe) || Math.abs(a.r - st.height / 2) + Math.abs(a.c - w / 2) - (Math.abs(b.r - st.height / 2) + Math.abs(b.c - w / 2)) || a.r - b.r || a.c - b.c);
    return arr.slice(0, 3);
  }
  const groups = { lane: [], healer: [], dps: [] };
  groups[role].push(op);
  let plan = null;
  try { plan = planStage({ stage: st, enemies: D.enemies, ranges: D.ranges, groups, rangeByOp: { [op.id]: rangeId }, single: true, alternatives: 12 }); } catch { plan = null; }
  return (plan?.groups?.[role] || []).filter((p) => !occupied.has(p.tile.r * w + p.tile.c)).slice(0, 3)
    .map((p) => ({ idx: p.tile.r * w + p.tile.c, r: p.tile.r, c: p.tile.c }));
}

function computeOnePlan() {
  state.onePlan = [];
  if (state.mode !== 'one' || !state.stage || !state.oneOp) return;
  const op = D.opMap[state.oneOp];
  if (!op) return;
  const role = classifyOperator(op, D.ranges);
  const groups = { lane: [], healer: [], dps: [] };
  groups[role].push(op);
  try {
    const plan = planStage({ stage: state.stage, enemies: D.enemies, ranges: D.ranges, groups, single: true, alternatives: 3 });
    state.onePlan = plan.groups?.[role] || [];
  } catch { state.onePlan = []; }
  if (!(state.oneSel >= 0 && state.oneSel < state.onePlan.length)) state.oneSel = 0;
}

async function setOneOp(opId) {
  const op = D.opMap[opId];
  if (!op) return;
  state.mode = 'one'; state.oneOp = opId; state.oneSel = 0;
  state.selected = null; state.armed = null; state.moving = null; state.showPins = false; state.view = false;
  closeModal();
  renderAll();
}

function backToSquad() {
  state.mode = 'squad'; state.oneOp = null; state.onePlan = null;
  state.selected = null; state.armed = null; state.moving = null;
  renderAll();
}

// ---------------------------------------------------------------------------
// Rendering: top bar
// ---------------------------------------------------------------------------

const ICON_SEARCH = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.8"/></svg>';

function matchStageQuery(s, q) {
  const tokens = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const hay = `${s.code || ''} ${s.name || ''} ${s.nameZh || ''} ${s.nameEn || ''} ${s.id} ${s.group || ''} ${s.groupZh || ''} ${s.categoryName || ''}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

function groupIdForStage(id) {
  return D.index.find((s) => s.id === id)?.groupId || state.groupId || null;
}

function stageOptionsFor(list) {
  if (!list.length) return '<option value="" disabled selected>No stage found</option>';
  return list.map((s) => `<option value="${attr(s.id)}" ${s.id === state.stageId ? 'selected' : ''}>${esc(s.code ? `${s.code} — ${s.name}` : s.name)}</option>`).join('');
}

function renderControls() {
  const el = $('#controls'), st = state.stage;
  if (!el || !st) return;
  const q = (state.stageQuery || '').trim();
  const stages = q ? D.index.filter((s) => matchStageQuery(s, q)) : D.index.filter((s) => s.groupId === state.groupId);
  const groupMenu = D.categories.map((cat) => ({ cat, groups: D.groups.filter((g) => g.category === cat.id) })).filter((x) => x.groups.length);
  const list = getPlacements();
  const canEdit = !state.view;
  el.innerHTML = `
    <div class="side-block">
      <div class="side-kicker">1 · Pick a stage</div>
      <div class="stage-picks">
        <select id="ch-select" aria-label="Chapter">
          ${groupMenu.map(({ cat, groups }) => `<optgroup label="${attr(cat.name)}">${groups.map((g) => `<option value="${attr(g.id)}" ${state.groupId === g.id ? 'selected' : ''}>${esc(g.name)} (${g.count})</option>`).join('')}</optgroup>`).join('')}
        </select>
        <select id="num-select" aria-label="Stage">${stageOptionsFor(stages)}</select>
      </div>
      <input id="stage-find" class="side-input" type="search" placeholder="Search: TR-EX-1, 1-7, or a name" aria-label="Search stages by code or name" value="${attr(state.stageQuery)}" autocomplete="off">
      <div class="seed-row">
        <input id="seed-quick" class="side-input" type="text" placeholder="Seed" aria-label="Paste a seed or share link" spellcheck="false" autocomplete="off">
        <button class="ed-btn" type="button" data-action="seed-quick-load" title="Load this seed">Load</button>
      </div>
      <div class="side-meta"><span>Showing <strong>${stages.length}</strong> of ${D.index.length}</span><span>${esc(st.code || '')}</span></div>
      ${q ? '<button class="side-clear" type="button" data-action="stage-find-clear">Clear search</button>' : ''}
    </div>
    <div class="side-block">
      <div class="side-kicker">2 · Pick who to place</div>
      ${canEdit ? `<div class="side-row">
        <button class="ed-btn primary" type="button" data-action="suggest" title="Auto-place the squad. Beta and very experimental.">Suggest</button>
        <button class="ed-btn" type="button" data-action="open-ops">+ Add operator</button>
      </div>
      <p class="side-hint side-warn">Suggest is Beta and very experimental. Check every tile and facing.</p><p class="side-hint">Tap a portrait below, then tap a tile on the map. Drag a placed operator to set facing.</p><p class="side-hint">Right-click a portrait (long-press on touch) to place, retreat or remove it.</p>` : '<p class="side-hint">View only. Use Edit a copy on the map to change it.</p>'}
      <p class="side-hint">On map ${list.length}/${st.deployLimit || 8} · Squad ${getSquad().length}/${squadCap()}</p>
      ${(st.tokens || []).length ? `<p class="side-hint side-road">Roadblocks: ${tokenSummary(st, list, D.opMap).map((t) => `${esc(t.name)} ${t.placed}/${t.count} on map`).join(' · ')}. Tap Roadblock in the bar, then a ground tile. They use deploy slots.</p>` : ''}
    </div>`;
}

function renderTopbar() {
  const el = $('#topbar'), st = state.stage;
  if (!el || !st) return;
  el.innerHTML = `
    <a class="brand" href="./" aria-label="Arknights Placement Tool (Beta) home">
      <img class="brand-mark" src="icon.svg" width="26" height="26" alt="">
      <span class="brand-text"><strong>Arknights</strong><span class="brand-sub">Placement Tool</span></span>
      <span class="beta-tag" title="Beta build">Beta</span>
    </a>
    <div class="topbar-actions">
      <button class="tbtn" type="button" data-action="copy-link" title="Copy a link to this setup">Copy link</button>
      <button class="tbtn" type="button" data-action="save-image" title="Save the map as an image">Save image</button>
      <button class="tbtn" type="button" data-action="open-theme" title="Change theme">Theme</button>
      <button class="tbtn" type="button" data-action="open-tech" title="Switch to the technical view">Technical View</button>
      <button class="tbtn icon" type="button" data-action="open-menu" aria-label="More" title="More">⋯</button>
      <button class="tbtn icon" type="button" data-action="open-help" aria-label="Help" title="Help">?</button>
    </div>`;
}

// ---------------------------------------------------------------------------
// Rendering: map, markers, overlays
// ---------------------------------------------------------------------------

function renderToggles() {
  const el = $('#map-toolbar');
  if (!el) return;
  el.innerHTML = `
    <button class="toggle ${state.showRoutes ? 'on' : ''}" type="button" data-action="toggle-routes" aria-pressed="${state.showRoutes}">Routes</button>
    <button class="toggle ${state.showReach ? 'on' : ''}" type="button" data-action="toggle-reach" aria-pressed="${state.showReach}">Enemy reach</button>`;
}

function currentRangeView() {
  const st = state.stage;
  if (!st) return null;
  if (state.mode === 'one') {
    const p = state.onePlan?.[state.oneSel];
    if (!p) return null;
    const op = D.opMap[p.opId];
    if (!op) return null;
    const role = classifyOperator(op, D.ranges);
    return {
      set: rangeSetFor(op, p.tile.r, p.tile.c, p.rangeId, 0),
      color: ROLE_COLORS[role], r: p.tile.r, c: p.tile.c,
    };
  }
  if (!state.selected) return null;
  const p = getPlacements().find((x) => x.opId === state.selected);
  if (!p) return null;
  const op = D.opMap[p.opId];
  if (!op) return null;
  const role = classifyOperator(op, D.ranges);
  return {
    set: rangeSetFor(op, p.r, p.c, rangeIdFor(op, p), p.facing || 0),
    color: ROLE_COLORS[role], r: p.r, c: p.c,
  };
}

function renderMap() {
  const st = state.stage, svg = $('#map-svg');
  if (!st || !svg) return;
  const w = st.width, h = st.height;
  const W = PAD_L + w * CELL + PAD_R, H = PAD_T + h * CELL + PAD_B;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const cx = (c) => PAD_L + c * CELL + CELL / 2;
  const cy = (r) => PAD_T + r * CELL + CELL / 2;
  const ctx = getCtx();
  let s = `<defs>
    <pattern id="fireHatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="8" height="8" fill="rgba(255,120,120,.06)"></rect>
      <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(255,120,120,.42)" stroke-width="2"></line>
    </pattern>
    <pattern id="holePattern" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(135)">
      <line x1="0" y1="0" x2="0" y2="7" stroke="#2b3442" stroke-width="2"></line>
    </pattern>
  </defs>`;

  // Grid names: columns are numbers, rows are letters.
  for (let c = 0; c < w; c++) s += `<text class="grid-label" x="${cx(c)}" y="${PAD_T - 12}" text-anchor="middle">${colNumber(c)}</text>`;
  for (let r = 0; r < h; r++) s += `<text class="grid-label" x="${PAD_L - 15}" y="${cy(r) + 3}" text-anchor="end">${rowLetter(r, h)}</text>`;

  // Tiles.
  st.tiles.forEach((t, idx) => {
    const r = Math.floor(idx / w), c = idx % w;
    const x = PAD_L + c * CELL, y = PAD_T + r * CELL;
    s += `<rect class="tile-rect tile-${t.kind}" x="${x}" y="${y}" width="${CELL}" height="${CELL}" data-idx="${idx}"></rect>`;
    if (t.kind === 'hole') s += `<rect x="${x + 1}" y="${y + 1}" width="${CELL - 2}" height="${CELL - 2}" fill="url(#holePattern)" pointer-events="none"></rect>`;
  });

  // Enemy reach.
  if (state.showReach) {
    for (let idx = 0; idx < ctx.N; idx++) {
      if (ctx.underFire[idx] > 0) {
        const r = Math.floor(idx / w), c = idx % w;
        s += `<rect class="fire-reach" x="${PAD_L + c * CELL}" y="${PAD_T + r * CELL}" width="${CELL}" height="${CELL}" fill="url(#fireHatch)"></rect>`;
      }
    }
  }

  // Routes.
  if (state.showRoutes) {
    const geoms = state.stageMeta?.geoms || [];
    for (const g of geoms) {
      if (!g.path?.length) continue;
      const pts = g.path.map(([r, c]) => `${cx(c)},${cy(r)}`).join(' ');
      s += `<polyline class="route-line" points="${pts}" stroke="${g.color}" stroke-width="4.5" opacity="0.68"></polyline>`;
    }
    for (const g of geoms) {
      if (!g.path?.length) continue;
      const [sr, sc] = g.path[0], [gr, gc] = g.path[g.path.length - 1];
      s += `<g pointer-events="none"><title>Route ${g.ids.join(', ')}</title>
        <circle class="route-spawn" cx="${cx(sc)}" cy="${cy(sr)}" r="10" fill="${g.color}"></circle>
        <text class="route-spawn-label" x="${cx(sc)}" y="${cy(sr) + 3.5}" text-anchor="middle">${g.ids[0]}</text>
        <rect class="goal-mark" x="${cx(gc) - 6}" y="${cy(gr) - 6}" width="12" height="12" fill="${g.color}" transform="rotate(45 ${cx(gc)} ${cy(gr)})"></rect>
      </g>`;
    }
  }

  // Selected range.
  const rv = currentRangeView();
  if (rv) {
    for (const idx of rv.set) {
      const r = Math.floor(idx / w), c = idx % w;
      s += `<rect class="range-cell" x="${PAD_L + c * CELL + 3}" y="${PAD_T + r * CELL + 3}" width="${CELL - 6}" height="${CELL - 6}" fill="${rv.color}" stroke="${rv.color}" fill-opacity="0.22" stroke-opacity="0.85" stroke-width="1.8"></rect>`;
    }
    s += `<rect class="selected-tile" x="${PAD_L + rv.c * CELL + 2}" y="${PAD_T + rv.r * CELL + 2}" width="${CELL - 4}" height="${CELL - 4}"></rect>`;
  }

  // Legal tiles for the armed or moving operator.
  const actingId = !state.view && state.mode === 'squad' ? (state.moving || state.armed) : null;
  if (actingId) {
    const op = D.opMap[actingId];
    const list = getPlacements();
    const occ = new Set(list.filter((p) => p.opId !== state.moving).map((p) => p.r * w + p.c));
    const room = state.moving ? true : list.length < (st.deployLimit || 8);
    if (op && room) {
      st.tiles.forEach((t, idx) => {
        if (occ.has(idx) || !tileOk(op, idx, st)) return;
        const r = Math.floor(idx / w), c = idx % w;
        s += `<rect class="place-hint" x="${PAD_L + c * CELL + 4}" y="${PAD_T + r * CELL + 4}" width="${CELL - 8}" height="${CELL - 8}" pointer-events="none"></rect>`;
      });
    }
  }

  svg.innerHTML = s;
  renderMarkers();
}

function renderMarkers() {
  const el = $('#markers'), st = state.stage;
  if (!el || !st) return;
  const w = st.width, h = st.height;
  const W = PAD_L + w * CELL + PAD_R, H = PAD_T + h * CELL + PAD_B;
  const px = (c) => `${(((PAD_L + c * CELL + CELL / 2) / W) * 100).toFixed(3)}%`;
  const py = (r) => `${(((PAD_T + r * CELL + CELL / 2) / H) * 100).toFixed(3)}%`;
  let html = '';
  if (state.mode === 'one') {
    (state.onePlan || []).forEach((p, i) => {
      const op = D.opMap[p.opId];
      if (!op) return;
      html += `<button class="pin-chip ${i === state.oneSel ? 'selected' : ''}" type="button" data-one-idx="${i}" style="left:${px(p.tile.c)};top:${py(p.tile.r)}" title="${attr(op.nameEn || op.name || op.nameZh || op.id)}" aria-label="${attr(`${op.nameEn || op.name || op.nameZh || op.id}, tile ${tileRef(p.tile.r, p.tile.c, state.stage.height)}`)}"><span class="pin-rank">${i + 1}</span><span class="pin-name">${esc(opChipName(op, operatorDisplayName(op)))}</span></button>`;
    });
    el.innerHTML = html;
    return;
  }
  const list = getPlacements();
  list.forEach((p, i) => {
    const op = D.opMap[p.opId];
    if (!op) return;
    const role = classifyOperator(op, D.ranges);
    const f = p.facing || 0;
    const token = isTokenOp(op);
    const name = operatorDisplayName(op);
    html += `<button class="op-chip ${state.selected === p.opId ? 'selected' : ''}" type="button" data-op="${attr(p.opId)}" style="left:${px(p.c)};top:${py(p.r)};--role-color:${ROLE_COLORS[role]}" title="${attr(name)}" aria-label="${attr(token ? `${name}, roadblock, deploy step ${i + 1}, tile ${tileRef(p.r, p.c, h)}` : `${name}, deploy step ${i + 1}, facing ${FACING_LABELS[f]}`)}"><span class="op-chip-order">${i + 1}</span><span class="op-chip-name">${esc(opChipName(op, name))}</span>${token ? '' : `<svg class="face-arrow" viewBox="0 0 10 10" style="transform:rotate(${f * 90}deg)" aria-hidden="true"><path d="M1.5 1 L9 5 L1.5 9 Z"></path></svg>`}</button>`;
  });
  if (!state.view && state.armed && state.showPins) {
    pinsFor(state.armed).forEach((p, i) => {
      html += `<button class="tile-pin" type="button" data-suggest-idx="${p.idx}" style="left:${px(p.c)};top:${py(p.r)}" aria-label="Suggested tile ${i + 1}">${i + 1}</button>`;
    });
  }
  el.innerHTML = html;
}

function editorHtml() {
  if (state.view || state.mode !== 'squad') return '';
  if (state.moving) {
    const op = D.opMap[state.moving];
    if (!op) return '';
    return `<div class="op-editor"><div class="editor-head"><strong class="editor-name">${esc(operatorDisplayName(op))}</strong><span class="editor-sub">Tap a new tile</span><button class="ed-x" type="button" data-action="editor-close" aria-label="Cancel">×</button></div></div>`;
  }
  if (state.selected) {
    const list = getPlacements();
    const i = list.findIndex((p) => p.opId === state.selected);
    const p = list[i];
    const op = p ? D.opMap[p.opId] : null;
    if (!p || !op) return '';
    const role = classifyOperator(op, D.ranges);
    if (isTokenOp(op)) {
      return `<div class="op-editor" style="--role-color:${ROLE_COLORS[role]}">
      <div class="editor-head">
        <span class="editor-order">${i + 1}</span>
        <strong class="editor-name">${esc(operatorDisplayName(op))}</strong>
        <span class="editor-sub">Roadblock · ${tileRef(p.r, p.c, state.stage.height)}</span>
        <button class="ed-x" type="button" data-action="editor-close" aria-label="Close">×</button>
      </div>
      <div class="editor-row"><span class="ed-hint">Roadblocks do not face and do not use skills.</span></div>
      <input class="editor-note" type="text" maxlength="80" placeholder="Note" value="${attr(p.note || '')}" data-note="${attr(p.opId)}" aria-label="Note for ${attr(operatorDisplayName(op))}" autocomplete="off">
      <div class="editor-row actions">
        <button class="ed-btn" type="button" data-action="op-earlier" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} title="Earlier" aria-label="Move earlier">◀</button>
        <button class="ed-btn" type="button" data-action="op-later" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} title="Later" aria-label="Move later">▶</button>
        <button class="ed-btn" type="button" data-action="op-move" data-op="${attr(p.opId)}">Move</button>
        <button class="ed-btn danger" type="button" data-action="op-remove" data-op="${attr(p.opId)}" title="Remove this roadblock">Remove</button>
      </div>
    </div>`;
    }
    const skills = op.skills || [];
    const activeSkill = Number.isInteger(p.skill) && skills[p.skill] ? p.skill : (skills.length ? 0 : null);
    const sk = activeSkill != null ? skills[activeSkill] : null;
    const typeLabel = { PASSIVE: 'Passive · always on', AUTO: 'Auto trigger', MANUAL: 'Manual tap' };
    const skillBtns = skills.map((s, k) => {
      const tip = `S${k + 1} · ${s.name || 'Skill'} · ${typeLabel[s.skillType] || s.skillType || 'Skill'}`;
      return `<button class="ed-btn ${k === activeSkill ? 'active' : ''}" type="button" data-action="set-skill" data-op="${attr(p.opId)}" data-skill="${k}" title="${attr(tip)}" aria-pressed="${k === activeSkill}">S${k + 1}</button>`;
    }).join('');
    const zh = op.nameZh && op.nameZh !== operatorDisplayName(op) ? op.nameZh : '';
    return `<div class="op-editor" style="--role-color:${ROLE_COLORS[role]}">
      <div class="editor-head">
        <span class="editor-order">${i + 1}</span>
        <strong class="editor-name">${esc(operatorDisplayName(op))}</strong>
        ${zh ? `<span class="editor-sub">${esc(zh)}</span>` : ''}
        <button class="ed-x" type="button" data-action="editor-close" aria-label="Close">×</button>
      </div>
      <div class="editor-row">
        <span class="ed-label">Facing</span>
        ${[[3, '↑', 'Up'], [2, '←', 'Left'], [0, '→', 'Right'], [1, '↓', 'Down']].map(([f, ch, lab]) => `<button class="ed-btn face ${(p.facing || 0) === f ? 'active' : ''}" type="button" data-action="set-facing" data-op="${attr(p.opId)}" data-facing="${f}" aria-label="Face ${lab}" title="Face ${lab}">${ch}</button>`).join('')}
        <span class="ed-hint">or drag on the map</span>
      </div>
      ${skills.length ? `<div class="editor-row"><span class="ed-label">Skill</span>${skillBtns}<span class="ed-skillname">${sk ? esc(`S${activeSkill + 1} ${sk.name || ''}`) : ''}</span></div><div class="editor-skilltype">${sk ? esc(typeLabel[sk.skillType] || sk.skillType || '') : ''}</div>` : ''}
      <input class="editor-note" type="text" maxlength="80" placeholder="Note" value="${attr(p.note || '')}" data-note="${attr(p.opId)}" aria-label="Note for ${attr(operatorDisplayName(op))}" autocomplete="off">
      <div class="editor-row actions">
        <button class="ed-btn" type="button" data-action="op-earlier" data-op="${attr(p.opId)}" ${i === 0 ? 'disabled' : ''} title="Earlier" aria-label="Move earlier">◀</button>
        <button class="ed-btn" type="button" data-action="op-later" data-op="${attr(p.opId)}" ${i === list.length - 1 ? 'disabled' : ''} title="Later" aria-label="Move later">▶</button>
        <button class="ed-btn" type="button" data-action="op-move" data-op="${attr(p.opId)}">Move</button>
        <button class="ed-btn danger" type="button" data-action="op-remove" data-op="${attr(p.opId)}" title="Retreat this operator">Retreat</button>
      </div>
    </div>`;
  }
  if (state.armed) {
    const op = D.opMap[state.armed];
    if (!op) return '';
    if (isTokenOp(op)) {
      return `<div class="op-editor">
      <div class="editor-head">
        <strong class="editor-name">${esc(operatorDisplayName(op))}</strong>
        <span class="editor-sub">Tap a ground tile</span>
        <button class="ed-x" type="button" data-action="editor-close" aria-label="Cancel">×</button>
      </div>
    </div>`;
    }
    return `<div class="op-editor">
      <div class="editor-head">
        <strong class="editor-name">${esc(operatorDisplayName(op))}</strong>
        <span class="editor-sub">Tap a tile</span>
        <button class="ed-x" type="button" data-action="editor-close" aria-label="Cancel">×</button>
      </div>
      <div class="editor-row actions">
        <button class="ed-btn ${state.showPins ? 'active' : ''}" type="button" data-action="toggle-pins" aria-pressed="${state.showPins}">Archetypes might go here</button>
        <button class="ed-btn danger" type="button" data-action="squad-remove" data-op="${attr(op.id)}">Remove</button>
      </div>
    </div>`;
  }
  return '';
}

function viewBarHtml() {
  if (!state.view) return '';
  const list = getPlacements();
  if (!list.length) {
    return `<div class="view-bar"><strong>${esc(state.stage?.name || '')}</strong><span class="view-empty">No placements</span><button class="ed-btn primary" type="button" data-action="edit-copy">Edit a copy</button></div>`;
  }
  let idx = list.findIndex((p) => p.opId === state.selected);
  if (idx < 0) idx = clamp(state.viewStep, 0, list.length - 1);
  state.viewStep = idx;
  const p = list[idx];
  const op = D.opMap[p.opId];
  const name = op ? operatorDisplayName(op) : '';
  return `<div class="view-bar">
    <button class="ed-btn nav" type="button" data-action="view-prev" ${idx <= 0 ? 'disabled' : ''} aria-label="Previous step">‹</button>
    <div class="view-main">
      <span class="view-step">${idx + 1}/${list.length}</span>
      <strong>${esc(name)}</strong>
      ${p.note ? `<span class="view-note">${esc(p.note)}</span>` : ''}
    </div>
    <button class="ed-btn nav" type="button" data-action="view-next" ${idx >= list.length - 1 ? 'disabled' : ''} aria-label="Next step">›</button>
    <button class="ed-btn primary" type="button" data-action="edit-copy">Edit a copy</button>
  </div>`;
}

function renderOverlays() {
  const el = $('#overlays');
  if (!el) return;
  const empty = !state.view && state.mode === 'squad' && !getPlacements().length && !state.armed && !state.moving;
  el.innerHTML = (empty ? '<div class="map-hint-box">Tap a portrait, then a tile.</div>' : '') + editorHtml() + viewBarHtml();
}

function fitMap() {
  const st = state.stage, wrap = $('#map-fit-wrap'), fit = $('#map-fit');
  if (!st || !wrap || !fit) return;
  const W = PAD_L + st.width * CELL + PAD_R, H = PAD_T + st.height * CELL + PAD_B;
  const rect = wrap.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return;
  const availW = Math.max(100, rect.width - 10), availH = Math.max(100, rect.height - 10);
  const scale = Math.min(availW / W, availH / H);
  fit.style.width = `${Math.floor(W * scale)}px`;
  fit.style.height = `${Math.floor(H * scale)}px`;
  fit.style.setProperty('--chip-max', `${Math.round(Math.max(78, Math.min(150, CELL * scale * 2.4)))}px`);
  ui.fit = { W, H, scale };
}

function renderMapArea() {
  renderToggles();
  renderMap();
  renderOverlays();
  fitMap();
  initMarquees();
}

// ---------------------------------------------------------------------------
// Rendering: squad bar
// ---------------------------------------------------------------------------

function renderSquadBar() {
  const el = $('#squad-bar'), st = state.stage;
  if (!el || !st) return;
  if (state.mode === 'one') {
    const op = D.opMap[state.oneOp];
    el.innerHTML = `<div class="squad-strip">
      ${op ? `<button class="portrait one" type="button" data-action="pick-one" title="Change operator"><span class="p-name">${esc(operatorDisplayName(op))}</span></button>` : ''}
      <button class="portrait add" type="button" data-action="pick-one" aria-label="Pick operator">+</button>
    </div>
    <button class="bar-btn ghost" type="button" data-action="back-to-squad">Squad</button>`;
    return;
  }
  const list = getPlacements();
  const placedIdx = new Map(list.map((p, i) => [p.opId, i]));
  const bench = getSquad().filter((id) => !placedIdx.has(id));
  const canEdit = !state.view;
  const parts = [];
  for (const [opId, i] of placedIdx) {
    const op = D.opMap[opId];
    if (!op) continue;
    const role = classifyOperator(op, D.ranges);
    const cls = ['portrait', 'placed', state.selected === opId ? 'selected' : '', state.armed === opId ? 'armed' : ''].join(' ');
    parts.push(`<button class="${cls}" type="button" style="--role-color:${ROLE_COLORS[role]}" data-squad-op="${attr(opId)}" ${canEdit ? 'data-placed="1"' : ''} aria-label="${attr(`${operatorDisplayName(op)}, deploy ${i + 1}`)}"><span class="p-order">${i + 1}</span><span class="p-name">${esc(operatorDisplayName(op))}</span></button>`);
  }
  for (const opId of bench) {
    const op = D.opMap[opId];
    if (!op) continue;
    const cls = ['portrait', 'bench', state.armed === opId && canEdit ? 'armed' : ''].join(' ');
    parts.push(`<button class="${cls}" type="button" data-squad-op="${attr(opId)}" aria-label="${attr(`${operatorDisplayName(op)}, bench`)}"><span class="p-name">${esc(operatorDisplayName(op))}</span></button>`);
  }
  if (canEdit) {
    for (const t of tokenSummary(st, list, D.opMap)) {
      if (t.left <= 0) continue;
      const armedOp = D.opMap[state.armed];
      const armed = isTokenOp(armedOp) && armedOp.tokenId === t.id;
      parts.push(`<button class="portrait token-add ${armed ? 'armed' : ''}" type="button" data-token-arm="${attr(t.id)}" aria-label="${attr(`${t.name}, ${t.left} of ${t.count} left`)}" title="${attr(`${t.name}: ${t.left} of ${t.count} left. Tap, then tap a ground tile.`)}"><span class="p-token-count">×${t.left}</span><span class="p-name">${esc(t.name)}</span></button>`);
    }
  }
  const addBtn = canEdit ? '<button class="portrait add" type="button" data-action="open-ops" aria-label="Add operator">+</button>' : '';
  const suggestBtn = canEdit && state.mode === 'squad' ? '<button class="bar-btn" type="button" data-action="suggest" title="Auto-place the squad. Beta and very experimental.">Suggest</button>' : '';
  el.innerHTML = `${suggestBtn}<div class="squad-strip" id="squad-strip">${parts.join('')}${addBtn}</div>`;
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
  ui.modal = null;
}

function modalShell(title, body, foot = '') {
  return `<div class="modal-inner">
    <div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button class="modal-x" type="button" data-action="modal-close" aria-label="Close">×</button></div>
    <div class="modal-body">${body}</div>
    ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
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
  ui.modal = 'theme';
  openModal(modalShell('Theme', themePickerHtml()));
}

function openStageModal() {
  ui.modal = 'stage'; state.stageQuery = '';
  openModal(modalShell('Stage', `<input id="stage-pick-search" class="pick-search" type="search" placeholder="Search stage" aria-label="Search stage" autocomplete="off"><div id="stage-pick-list" class="pick-list"></div>`));
  renderStagePickList();
  setTimeout(() => $('#stage-pick-search')?.focus(), 30);
}

function renderStagePickList() {
  const el = $('#stage-pick-list');
  if (!el) return;
  const q = (state.stageQuery || '').trim().toLowerCase();
  let list;
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    list = D.index.filter((s) => {
      const hay = `${s.code || ''} ${s.name || ''} ${s.nameZh || ''} ${s.group || ''} ${s.id}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  } else {
    list = D.index.slice(0, 80);
  }
  list = list.slice(0, 80);
  if (!list.length) { el.innerHTML = '<div class="pick-empty">No stage found</div>'; return; }
  el.innerHTML = list.map((s) => `<button class="pick-row ${s.id === state.stageId ? 'current' : ''}" type="button" data-pick-stage="${attr(s.id)}"><span class="pick-code">${esc(s.code || '—')}</span><span class="pick-main"><strong>${esc(s.name)}</strong><span>${esc(s.group || '')}</span></span></button>`).join('');
  initMarquees(el);
}

const OP_CLASSES = ['All', 'Vanguard', 'Guard', 'Defender', 'Sniper', 'Caster', 'Medic', 'Supporter', 'Specialist'];

function openOpModal(kind) {
  ui.modal = kind; state.opQuery = ''; state.opClass = 'All';
  const title = kind === 'pick-one' ? 'One operator' : 'Add operator';
  openModal(modalShell(title, `<input id="op-pick-search" class="pick-search" type="search" placeholder="Search operator" aria-label="Search operator" autocomplete="off"><div class="filter-row" id="op-pick-filters"></div><div id="op-pick-list" class="pick-list"></div>`));
  renderOpPickFilters();
  renderOpPickList();
  setTimeout(() => $('#op-pick-search')?.focus(), 30);
}

function renderOpPickFilters() {
  const el = $('#op-pick-filters');
  if (!el) return;
  const classes = OP_CLASSES.filter((c) => c === 'All' || D.operators.some((o) => o.className === c));
  el.innerHTML = classes.map((c) => `<button class="filter-chip ${state.opClass === c ? 'active' : ''}" type="button" data-pick-class="${attr(c)}">${esc(c)}</button>`).join('');
}

function renderOpPickList() {
  const el = $('#op-pick-list');
  if (!el) return;
  const q = (state.opQuery || '').trim().toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  const squad = new Set(getSquad());
  let list = D.operators.filter((op) => {
    if (state.opClass !== 'All' && op.className !== state.opClass) return false;
    if (ui.modal === 'pick-op' && squad.has(op.id)) return false;
    if (!tokens.length) return true;
    return tokens.every((t) => (op.search || '').includes(t) || (op.nameZh || '').includes(t));
  }).sort((a, b) => String(operatorDisplayName(a)).localeCompare(String(operatorDisplayName(b))) || String(a.id).localeCompare(String(b.id)));
  list = list.slice(0, 80);
  if (!list.length) { el.innerHTML = '<div class="pick-empty">No operator found</div>'; return; }
  el.innerHTML = list.map((op) => {
    const nm = operatorDisplayName(op);
    const zh = op.nameZh && op.nameZh !== nm ? op.nameZh : '';
    return `<button class="pick-row" type="button" data-pick-op="${attr(op.id)}"><span class="pick-code">${esc(op.className.slice(0, 3).toUpperCase())}</span><span class="pick-main"><strong>${esc(nm)}</strong>${zh ? `<span lang="zh-CN">${esc(zh)}</span>` : ''}</span></button>`;
  }).join('');
  initMarquees(el);
}

function addToSquad(opId) {
  const op = D.opMap[opId];
  if (!op) return;
  const squad = getSquad();
  if (squad.includes(opId)) { toast(`${operatorDisplayName(op)} is already in the squad.`); return; }
  if (squad.length >= squadCap()) { toast(`Squad is full (${squadCap()}).`); return; }
  state.squadByStage[state.stageId] = [...squad, opId];
  state.selected = null;
  if (getPlacements().length < (state.stage.deployLimit || 8)) state.armed = opId; else state.armed = null;
  state.showPins = false;
  saveStores(); closeModal(); renderAll();
  toast(`${operatorDisplayName(op)} added.`);
}

function openMenu() {
  const one = state.mode === 'one';
  const items = [
    ['menu-waves', 'Waves'],
    ['menu-intel', 'Stage intel'],
    [one ? 'menu-squad' : 'menu-one', one ? 'Squad plan' : 'One-operator plan'],
    ['menu-brief', 'Copy for AI'],
    ['menu-seed', 'Load seed'],
    ['menu-edit', 'Suggest an edit'],
  ];
  const tail = [['menu-clear-map', 'Clear map'], ['menu-clear-squad', 'Clear squad']];
  openModal(modalShell('More', `<div class="menu-list">${items.map(([a, l]) => `<button class="menu-item" type="button" data-action="${a}">${esc(l)}</button>`).join('')}</div><div class="menu-list" style="margin-top:8px">${tail.map(([a, l]) => `<button class="menu-item danger" type="button" data-action="${a}">${esc(l)}</button>`).join('')}</div>`));
}

function openHelp() {
  openModal(modalShell('How to use', `
    <ol class="help-list">
      <li><b>1</b><span>Pick a chapter and a stage on the left. Or type a stage code. Or paste a seed next to the stage bar.</span></li>
      <li><b>2</b><span>Tap a portrait, then tap a tile. Drag the placed operator on the map to set facing. Right-click a portrait (long-press on touch) to place, retreat or remove it from the squad.</span></li>
      <li><b>3</b><span>Tap a placed operator to move, retreat, change skill or add a note.</span></li>
      <li><b>4</b><span>Drag portraits, or use ◀ ▶, to change deploy order.</span></li>
      <li><b>5</b><span><strong>Suggest (Beta, very experimental)</strong> places the whole squad for you. Check every tile and facing before you use it.</span></li>
      <li><b>6</b><span><strong>Copy link</strong> shares the setup. A shared link opens in view mode with step buttons and <strong>Edit a copy</strong>.</span></li>
    </ol>
    <p class="help-note">Suggest is Beta and very experimental. Enemy reach and suggested tiles are estimates from stage data. Skills use max-level data; summons and talents are not modelled.</p>`));
}

function wavesHtml() {
  const st = state.stage;
  const waves = (st.waves || []).map((wv) => {
    const evs = (st.spawns || []).filter((s) => s.wave === wv.index);
    if (!evs.length) return '';
    const rows = evs.map((s) => {
      const e = D.enemies[s.e];
      return `<div class="wave-row"><span class="wv-time">${Number(s.t).toFixed(1)}s</span><span class="wv-route" style="background:${routeColor(s.route)}">${s.route}</span><span class="wv-name">${esc(e?.name || s.e)}</span></div>`;
    }).join('');
    return `<section class="wave-block"><h3>Wave ${wv.index + 1}<span>${evs.length}</span></h3>${rows}</section>`;
  }).join('');
  return `<p class="modal-note">${st.totalEnemies} enemies · ${(st.waves || []).length} waves</p>${waves || '<div class="pick-empty">No spawn data.</div>'}`;
}

function intelHtml() {
  const st = state.stage;
  const counts = st.enemyCounts || {};
  const enemies = Object.keys(counts).map((id) => ({ id, count: counts[id], e: D.enemies[id] })).filter((x) => x.e)
    .sort((a, b) => b.count - a.count || b.e.weight - a.e.weight);
  const cards = enemies.map(({ count, e }) => `<div class="intel-row">
      <div class="intel-head"><strong>${esc(e.name)}</strong><span>×${count}</span></div>
      ${e.traits?.length ? `<div class="intel-traits">${e.traits.slice(0, 4).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="intel-stats">HP ${e.hp} · ATK ${e.atk} · DEF ${e.def} · RES ${e.res}${e.reach ? ` · Reach ${e.reach}` : ''}</div>
      ${e.description ? `<div class="intel-desc">${esc(e.description)}</div>` : ''}
    </div>`).join('');
  const curated = D.curation?.stages?.[st.id];
  const tips = curated?.tips || [];
  const tipHtml = tips.length ? `<div class="intel-tips">${tips.map((t) => {
    const text = typeof t === 'string' ? t : t.text || '';
    const author = typeof t === 'object' && t.author ? ` — ${t.author}` : '';
    return `<p>${esc(text)}${esc(author)}</p>`;
  }).join('')}</div>` : '';
  const roads = st.tokens || [];
  const roadNote = roads.length ? ` · Roadblocks: ${roads.map((t) => `${esc(t.name)} ×${t.count} (ground tiles, use deploy slots)`).join(', ')}` : '';
  return `<p class="modal-note">${st.deployLimit || 8} deploy slots · ${st.initialCost} start DP · ${st.maxLife} life · ${st.width}×${st.height}${roadNote}</p>${tipHtml}${cards || '<div class="pick-empty">No enemy data.</div>'}`;
}

function openSeedModal() {
  openModal(modalShell('Load seed',
    `<label class="form-label" for="seed-input">Seed or link</label><textarea id="seed-input" placeholder="SW1-..." spellcheck="false" autocomplete="off"></textarea>`,
    `<button class="ed-btn" type="button" data-action="modal-close">Cancel</button><button class="ed-btn primary" type="button" data-action="seed-apply">Load</button>`));
  setTimeout(() => $('#seed-input')?.focus(), 30);
}

async function loadSeedQuick(raw) {
  const text = String(raw || '').trim();
  if (!text) { toast('Paste a seed or a share link first.'); return; }
  const seed = decodeSeed(text);
  if (!seed) { toast('That seed is not valid. Paste SW1-... or a share link.'); return; }
  await loadSeedText(text);
  const inp = $('#seed-quick');
  if (inp) inp.value = '';
}

async function loadSeedText(raw) {
  const seed = decodeSeed(raw);
  if (!seed) { toast('That seed is not valid.'); return; }
  if (!D.index.some((s) => s.id === seed.s)) { toast('This seed is for another stage that is not here.'); return; }
  if (state.stageId !== seed.s) {
    try { state.stage = await loadJSON(`data/stages/${seed.s}.json`); } catch { toast('Could not load that stage.'); return; }
    state.stageId = seed.s;
    state.stageMeta = buildRouteMeta(state.stage);
    attachStageTokens(D.opMap, state.stage);
    ui.ctxCache = null; ui.routeW = null;
  }
  state.groupId = groupIdForStage(state.stageId);
  state.stageQuery = '';
  const list = normalizePlacements(seed.placements, state.stage);
  state.placementsByStage[state.stageId] = list;
  if (seed.squad.length) state.squadByStage[state.stageId] = seed.squad.filter((id) => D.opMap[id]);
  state.mode = 'squad'; state.oneOp = null; state.onePlan = null;
  state.view = false; state.viewStep = 0;
  state.selected = list[0]?.opId || null; state.armed = null; state.moving = null; state.showPins = false;
  getSquad(); saveStores(); closeModal(); renderAll();
  toast(`Loaded ${list.length} placement${list.length === 1 ? '' : 's'}.`);
}

// ---------------------------------------------------------------------------
// Edit note, AI brief, PNG export
// ---------------------------------------------------------------------------

const EDIT_DRAFT_KEY_LOCAL = EDIT_DRAFT_KEY;

function readDraft() {
  try { return JSON.parse(localStorage.getItem(EDIT_DRAFT_KEY_LOCAL) || 'null'); } catch { return null; }
}

function readEditForm() {
  return {
    kind: $('#edit-type')?.value || 'stage',
    operator: $('#edit-operator')?.value.trim() || '',
    text: $('#edit-text')?.value || '',
    author: $('#edit-author')?.value.trim() || '',
  };
}

function saveDraft() {
  try { localStorage.setItem(EDIT_DRAFT_KEY_LOCAL, JSON.stringify({ ...readEditForm(), stageId: state.stageId })); } catch { /* ignore */ }
}
const debouncedDraft = debounce(saveDraft, 350);

function openEditModal(kind = null) {
  const draft = readDraft();
  const selectedOp = state.selected ? D.opMap[state.selected] : null;
  const chosen = kind || (state.mode === 'one' && D.opMap[state.oneOp] ? 'operator' : 'stage');
  const useDraft = draft && draft.stageId === state.stageId && draft.text;
  const opDefault = draft && draft.stageId === state.stageId && draft.operator ? draft.operator : (selectedOp ? `${operatorDisplayName(selectedOp)} (${selectedOp.id})` : '');
  const cfg = window.SITE_CONFIG || {};
  openModal(modalShell('Suggest an edit', `
      <label class="form-label" for="edit-type">Kind</label>
      <select id="edit-type">
        <option value="stage" ${chosen === 'stage' ? 'selected' : ''}>Stage tip</option>
        <option value="operator" ${chosen === 'operator' ? 'selected' : ''}>Operator note</option>
        <option value="data" ${chosen === 'data' ? 'selected' : ''}>Game data fix</option>
        <option value="general" ${chosen === 'general' ? 'selected' : ''}>General feedback</option>
      </select>
      <label class="form-label" for="edit-operator">Operator (optional)</label>
      <input id="edit-operator" type="text" value="${attr(opDefault)}" autocomplete="off">
      <label class="form-label" for="edit-text">Note</label>
      <textarea id="edit-text">${esc(useDraft ? draft.text : '')}</textarea>
      <label class="form-label" for="edit-author">Name (optional)</label>
      <input id="edit-author" type="text" value="${attr(useDraft ? draft.author || '' : '')}" autocomplete="off">
      <p class="form-help">Notes are saved as a draft in this browser.${cfg.repoUrl ? '' : ' GitHub issues are off for this copy, so copy the note and send it to the maintainer.'}</p>`,
    `${cfg.repoUrl ? '<button class="ed-btn" type="button" data-action="open-issue">Open GitHub issue</button>' : ''}<button class="ed-btn" type="button" data-action="download-edit">Download .md</button><button class="ed-btn primary" type="button" data-action="copy-edit">Copy note</button>`));
  if (useDraft && draft.kind) { const el = $('#edit-type'); if (el) el.value = draft.kind; }
}

function buildEditNote() {
  const form = readEditForm();
  const pact = getPlacements().find((p) => p.opId === state.selected) || null;
  const selOp = state.selected ? D.opMap[state.selected] : null;
  const label = form.kind === 'stage' ? 'Stage tip' : form.kind === 'operator' ? 'Operator note' : form.kind === 'data' ? 'Game data fix' : 'General feedback';
  const title = `Arknights Placement Tool edit: ${label} — ${state.stage.code || state.stage.name}${form.operator ? ` — ${form.operator}` : ''}`;
  const body = [
    `## ${label}`, '',
    `- Stage: ${state.stage.code || ''} ${state.stage.name} · id \`${state.stageId}\``,
    form.operator ? `- Operator: ${form.operator}` : null,
    pact && selOp ? `- Context: ${operatorDisplayName(selOp)} at ${tileRef(pact.r, pact.c, state.stage.height)}${pact.note ? ` · note: ${pact.note}` : ''}` : null,
    form.author ? `- Submitted by: ${form.author}` : null,
    '', '### Note', '', form.text.trim() || '(write your note here)', '',
    '_Prepared with Arknights Placement Tool._',
  ].filter((x) => x !== null).join('\n');
  return { title, body };
}

async function handleCopyEdit() {
  const { title, body } = buildEditNote();
  const ok = await copyText(`${title}\n\n${body}`);
  saveDraft();
  toast(ok ? 'Edit note copied.' : 'Copy failed.');
}

function handleDownloadEdit() {
  const { title, body } = buildEditNote();
  saveDraft();
  const blob = new Blob([`# ${title}\n\n${body}\n`], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `arknights-placement-tool-edit-${state.stageId}-${fileDate()}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Edit note downloaded.');
}

function handleOpenIssue() {
  const cfg = window.SITE_CONFIG || {};
  if (!cfg.repoUrl) { toast('No repository URL set.'); return; }
  const { title, body } = buildEditNote();
  saveDraft();
  window.open(`${cfg.repoUrl.replace(/\/$/, '')}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`, '_blank', 'noopener');
}

function buildAiBrief() {
  const st = state.stage;
  if (!st) return '';
  const list = state.mode === 'one' ? (state.onePlan || []).map((p) => ({ opId: p.opId, r: p.tile.r, c: p.tile.c, facing: 0, note: '', rangeId: p.rangeId })) : getPlacements();
  const w = st.width, h = st.height;
  const sym = { ground: '.', high: '^', flex: '%', path: ':', wall: '#', blocked: 'x', hole: 'O', spawn: 'S', goal: 'G', heal: '+', teleport: 'T' };
  const lines = [];
  lines.push(`# Arknights Placement Tool brief — ${st.code ? `${st.code} — ` : ''}${st.name}`);
  lines.push(`Stage id: ${state.stageId} · Map: ${w} x ${h} · Deploy slots: ${st.deployLimit || 8} · Start DP: ${st.initialCost} · Enemies: ${st.totalEnemies} · Waves: ${(st.waves || []).length}`);
  lines.push('');
  lines.push('## Map');
  lines.push('Legend: . ground, ^ high ground, % either, : path, # wall, x blocked, O hole, S spawn, G goal, + heal, T teleport. Tiles are named by row letter then column number (for example C3): row A is the bottom row, column 1 is the left column.');
  lines.push(`   ${Array.from({ length: w }, (_, c) => String(colNumber(c)).padStart(3, ' ')).join('')}`);
  for (let r = 0; r < h; r++) {
    let row = '';
    for (let c = 0; c < w; c++) row += String(sym[st.tiles[r * w + c]?.kind] || '?').padStart(3, ' ');
    lines.push(`${rowLetter(r, h)}  ${row}`);
  }
  lines.push('');
  lines.push('## Enemy routes (tiles in order)');
  const geoms = state.stageMeta?.geoms || [];
  if (!geoms.length) lines.push('- No routes.');
  geoms.forEach((g) => {
    if (!g.path?.length) return;
    lines.push(`- Route ${g.ids.join(', ')}${g.approx ? ' (estimated)' : ''}: ${g.path.map(([r, c]) => tileRef(r, c, state.stage.height)).join(' -> ')}`);
  });
  lines.push('');
  lines.push('## Waves (count x enemy, route, time)');
  let rows = 0;
  (st.waves || []).forEach((wv) => {
    const evs = (st.spawns || []).filter((s) => s.wave === wv.index);
    if (!evs.length || rows >= 24) return;
    const groups = new Map();
    for (const s of evs) {
      const name = D.enemies[s.e]?.name || s.e;
      const key = `${s.route}|${name}`;
      const g = groups.get(key) || { route: s.route, name, n: 0, t0: s.t, t1: s.t };
      g.n += 1; g.t0 = Math.min(g.t0, s.t); g.t1 = Math.max(g.t1, s.t);
      groups.set(key, g);
    }
    rows += 1;
    lines.push(`- Wave ${wv.index + 1}: ${[...groups.values()].sort((a, b) => a.t0 - b.t0).map((g) => `${g.n}x ${g.name} route ${g.route} at ${g.t0.toFixed(1)}s${g.t1 > g.t0 ? `-${g.t1.toFixed(1)}s` : ''}`).join('; ')}`);
  });
  if (!rows) lines.push('- No spawn events.');
  lines.push('');
  const roadSum = tokenSummary(st, list, D.opMap);
  if (roadSum.length) {
    lines.push('## Roadblocks (deployable stage items)');
    roadSum.forEach((t) => lines.push(`- ${t.name}: the stage gives ${t.count}, ${t.left} not placed. A roadblock goes on a ground tile and uses one deploy slot.`));
    lines.push('');
  }
  lines.push('## Deploy order');
  if (!list.length) lines.push('- No placements yet.');
  list.forEach((p, i) => {
    const op = D.opMap[p.opId];
    if (isTokenOp(op)) {
      lines.push(`${i + 1}. ${operatorDisplayName(op)} (roadblock) at ${tileRef(p.r, p.c, state.stage.height)}${p.note ? `, note: ${p.note}` : ''}`);
      return;
    }
    const skillText = p.skill != null && op?.skills?.[p.skill] ? `S${p.skill + 1} ${op.skills[p.skill].name}` : 'default';
    lines.push(`${i + 1}. ${operatorDisplayName(op)} [${p.opId}] at ${tileRef(p.r, p.c, state.stage.height)}, facing ${FACING_LABELS[p.facing || 0]}, skill ${skillText}, range ${p.rangeId || rangeIdFor(op, p)}${p.note ? `, note: ${p.note}` : ''}`);
  });
  if (state.mode !== 'one') {
    const bench = getBenchOps();
    if (bench.length) {
      lines.push('');
      lines.push(`## Bench (${bench.length})`);
      bench.forEach((op) => lines.push(`- ${operatorDisplayName(op)} [${op.id}]`));
    }
  }
  lines.push('');
  lines.push('## Enemy reach for placed tiles');
  const ctx = getCtx();
  if (!list.length) lines.push('- No placed tiles.');
  list.forEach((p) => {
    const op = D.opMap[p.opId];
    lines.push(`- ${op ? operatorDisplayName(op) : p.opId} ${tileRef(p.r, p.c, state.stage.height)}: ${(ctx.underFire?.[p.r * w + p.c] || 0) > 0 ? 'inside' : 'outside'} estimated ranged-enemy reach`);
  });
  if (state.mode !== 'one' && (list.length || getSquad().length)) {
    lines.push('');
    lines.push('## Share');
    lines.push(`Seed: ${encodeSeed()}`);
    lines.push(`Link: ${buildShareUrl()}`);
  }
  lines.push('');
  lines.push('_Generated by Arknights Placement Tool. Reply with changes as name, tile (like C3), facing, order and note._');
  return lines.join('\n');
}

async function handleCopyBrief() {
  const text = buildAiBrief();
  if (!text) { toast('Open a stage first.'); return; }
  const ok = await copyText(text);
  toast(ok ? 'AI brief copied.' : 'Copy failed.');
}

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(255, 178, 36, ${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function fitText(g, text, maxW) {
  let t = String(text ?? '');
  if (g.measureText(t).width <= maxW) return t;
  while (t.length > 1 && g.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}

function wrapCanvasText(g, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const ch of String(text)) {
    if (line && g.measureText(line + ch).width > maxWidth) { lines.push(line); line = ''; }
    line += ch;
  }
  if (line) lines.push(line);
  return lines;
}

function buildSetupCanvas() {
  const st = state.stage;
  if (!st) return null;
  const list = getPlacements();
  const w = st.width, h = st.height, cell = 46;
  const padL = 22, padT = 18, pad = 16, sideW = 300, headH = 62, footH = 56;
  const mapW = padL + w * cell + 6, mapH = padT + h * cell + 6;
  const squad = getSquad();
  const placedIds = new Set(list.map((p) => p.opId));
  const rest = squad.filter((id) => !placedIds.has(id));
  const rowH = (p) => (p.note ? 56 : 44);
  const rowsH = 42 + list.reduce((a, p) => a + rowH(p), 0) + rest.length * 40 + 6;
  const seedH = 72;
  const bodyH = Math.max(mapH, rowsH, 120) + seedH;
  const W = pad * 2 + mapW + 14 + sideW, H = headH + bodyH + footH + pad;
  const scale = 2;
  const cv = document.createElement('canvas');
  cv.width = Math.round(W * scale); cv.height = Math.round(H * scale);
  const g = cv.getContext('2d');
  if (!g) return null;
  g.scale(scale, scale);
  const sans = '"Avenir Next", "Segoe UI", system-ui, sans-serif';
  const mono = 'ui-monospace, Consolas, monospace';
  const cssVar = (name, fallback) => { try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; } catch { return fallback; } };
  g.fillStyle = cssVar('--bg', '#0b0f15'); g.fillRect(0, 0, W, H);
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillStyle = cssVar('--text', '#e9eef6'); g.font = `700 19px ${sans}`;
  g.fillText(`${st.code ? `${st.code} — ` : ''}${st.name}`, pad, 26);
  g.fillStyle = cssVar('--muted', '#95a5ba'); g.font = `11.5px ${sans}`;
  g.fillText(`${st.group || ''} · ${w} × ${h} · ${st.deployLimit || 8} slots · ${st.totalEnemies} enemies`, pad, 43);
  g.fillStyle = cssVar('--amber', '#ffb224'); g.font = `700 11px ${sans}`;
  g.fillText(`Arknights Placement Tool · ${list.length} placed · ${squad.length} in squad`, pad, 58);

  const ox = pad, oy = headH;
  const cx = (c) => ox + padL + c * cell + cell / 2;
  const cy = (r) => oy + padT + r * cell + cell / 2;
  const tileFill = { ground: '#6f5946', high: '#584b6b', flex: '#526154', path: '#252b35', wall: '#141a23', blocked: '#0f141c', hole: '#090d13', heal: '#2b7359', spawn: '#843e45', goal: '#2f7f74', teleport: '#443568' };
  st.tiles.forEach((t, idx) => {
    const r = Math.floor(idx / w), c = idx % w;
    g.fillStyle = tileFill[t.kind] || '#1a2230';
    g.fillRect(ox + padL + c * cell, oy + padT + r * cell, cell, cell);
    g.strokeStyle = 'rgba(8, 12, 18, .85)'; g.lineWidth = 1.2;
    g.strokeRect(ox + padL + c * cell, oy + padT + r * cell, cell, cell);
  });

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
  if (state.showRoutes) {
    for (const geo of state.stageMeta?.geoms || []) {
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
  const selP = list.find((p) => p.opId === state.selected);
  if (selP) {
    const op = D.opMap[selP.opId];
    if (op) {
      const col = ROLE_COLORS[classifyOperator(op, D.ranges)];
      for (const idx of rangeSetFor(op, selP.r, selP.c, rangeIdFor(op, selP), selP.facing || 0)) {
        const r = Math.floor(idx / w), c = idx % w;
        g.fillStyle = hexA(col, 0.22); g.strokeStyle = hexA(col, 0.88); g.lineWidth = 1.5;
        g.fillRect(cx(c) - cell / 2 + 2, cy(r) - cell / 2 + 2, cell - 4, cell - 4);
        g.strokeRect(cx(c) - cell / 2 + 2, cy(r) - cell / 2 + 2, cell - 4, cell - 4);
      }
    }
  }

  // Placed markers: one number only. The number is the deploy order in the squad list.
  for (let i = 0; i < list.length; i++) {
    const p = list[i], op = D.opMap[p.opId];
    if (!op) continue;
    const col = ROLE_COLORS[classifyOperator(op, D.ranges)];
    const x = cx(p.c), y = cy(p.r);
    g.beginPath(); g.arc(x, y, 13.5, 0, Math.PI * 2);
    g.fillStyle = col; g.fill();
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#111720'; g.font = `800 15px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(i + 1), x, y + 1);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  }

  // Side column: the full squad. Placed members first (deploy order), then the rest of the squad.
  const sx = pad + mapW + 14;
  const CT = cssVar('--text', '#e9eef6');
  const CM = cssVar('--muted', '#95a5ba');
  const CL = cssVar('--line', '#2a374a');
  g.fillStyle = CT; g.font = `700 14px ${sans}`;
  g.fillText(`Squad (${squad.length})`, sx, oy + 12);
  g.fillStyle = CM; g.font = `10.5px ${sans}`;
  g.fillText(list.length === 0 ? 'No numbered operators on the map yet.' : list.length === 1 ? 'Place the numbered operator. It matches the map.' : `Place the numbered operators in order 1 → ${list.length}.`, sx, oy + 26);
  const maxY = oy + bodyH - seedH;
  let yy = oy + 36;
  const skillLabel = (op, p) => {
    if (op.token) return 'Roadblock';
    const k = Number.isInteger(p?.skill) ? p.skill : 0;
    const sk = op.skills?.[k];
    const nm = sk?.nameEn || sk?.name || sk?.nameZh || '';
    return `S${k + 1}${nm ? ` ${nm}` : ''}`;
  };
  if (!squad.length) {
    g.fillStyle = CM; g.font = `11.5px ${sans}`;
    g.fillText('No squad yet. Pick operators in the app, then save the image again.', sx, yy + 8);
    yy += 22;
  }
  for (let i = 0; i < list.length; i++) {
    const p = list[i], op = D.opMap[p.opId];
    if (!op) continue;
    const h = rowH(p);
    if (yy + h > maxY) break;
    const col = ROLE_COLORS[classifyClassifierRole(op)];
    g.fillStyle = col; g.fillRect(sx, yy, 28, 26);
    g.fillStyle = '#111720'; g.font = `800 14px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(i + 1), sx + 14, yy + 13.5);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = CT; g.font = `700 13.5px ${sans}`;
    g.fillText(fitText(g, operatorDisplayName(op), sideW - 38), sx + 36, yy + 12);
    g.fillStyle = CT; g.font = `600 11px ${sans}`;
    const line2 = op.token ? `Tile ${tileRef(p.r, p.c, state.stage.height)} · Roadblock` : `Tile ${tileRef(p.r, p.c, state.stage.height)} ${FACING_ARROWS[p.facing || 0]} · ${skillLabel(op, p)}`;
    g.fillText(fitText(g, line2, sideW - 36), sx + 36, yy + 27);
    if (p.note) {
      g.fillStyle = CM; g.font = `10px ${sans}`;
      g.fillText(fitText(g, `Note: ${p.note}`, sideW - 36), sx + 36, yy + 40);
    }
    yy += h;
  }
  for (const id of rest) {
    const op = D.opMap[id];
    if (!op) continue;
    if (yy + 40 > maxY) break;
    g.fillStyle = 'rgba(128,128,128,.28)'; g.fillRect(sx, yy, 28, 26);
    g.strokeStyle = CM; g.lineWidth = 1; g.strokeRect(sx + 0.5, yy + 0.5, 27, 25);
    g.fillStyle = CM; g.font = `700 12px ${sans}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('–', sx + 14, yy + 13.5);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = CT; g.font = `600 12.5px ${sans}`;
    g.fillText(fitText(g, operatorDisplayName(op), sideW - 38), sx + 36, yy + 12);
    g.fillStyle = CM; g.font = `600 11px ${sans}`;
    g.fillText(fitText(g, `Not placed · ${skillLabel(op, null)}`, sideW - 36), sx + 36, yy + 27);
    yy += 40;
  }

  // Footer: the seed and the link, printed in full so the image works on its own.
  const fy = headH + bodyH - seedH + 4;
  g.strokeStyle = CL; g.lineWidth = 1; g.beginPath(); g.moveTo(pad, fy); g.lineTo(W - pad, fy); g.stroke();
  g.fillStyle = CM; g.font = `700 10.5px ${sans}`;
  g.fillText('Seed · paste in the Seed box, or in Manual → Load seed', pad, fy + 15);
  let seedText = '';
  try { seedText = list.length || getSquad().length ? encodeSeed() : ''; } catch { seedText = ''; }
  g.fillStyle = cssVar('--text', '#e9eef6'); g.font = `10px ${mono}`;
  if (seedText) {
    wrapCanvasText(g, seedText, W - pad * 2).slice(0, 2).forEach((ln, i) => g.fillText(ln, pad, fy + 29 + i * 12));
  } else {
    g.fillStyle = cssVar('--muted', '#95a5ba'); g.font = `11px ${sans}`;
    g.fillText('No placements or squad yet.', pad, fy + 29);
  }
  try {
    const link = buildShareUrl();
    g.fillStyle = CM; g.font = `700 10.5px ${sans}`;
    g.fillText('Link', pad, fy + 56);
    g.fillStyle = CM; g.font = `8.5px ${mono}`;
    const lx = pad + 34;
    wrapCanvasText(g, link, W - pad * 2 - 34).slice(0, 2).forEach((ln, i) => g.fillText(ln, lx, fy + 56 + i * 11));
  } catch { /* ignore */ }
  return cv;
}

function classifyClassifierRole(op) {
  return classifyOperator(op, D.ranges);
}

function handleDownloadImage() {
  let cv = null;
  try { cv = buildSetupCanvas(); } catch { cv = null; }
  if (!cv) { toast('Could not build the image.'); return; }
  try {
    cv.toBlob((blob) => {
      if (!blob) { toast('Could not build the image.'); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `arknights-placement-tool-${state.stageId}-${fileDate()}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Image saved.');
    }, 'image/png');
  } catch { toast('Could not build the image.'); }
}

// ---------------------------------------------------------------------------
// Stage switching and boot data
// ---------------------------------------------------------------------------

async function switchStage(id) {
  if (!id || !D.index.some((s) => s.id === id)) return;
  if (id !== state.stageId) {
    try {
      const st = await loadJSON(`data/stages/${id}.json`);
      state.stageId = id; state.stage = st; state.stageMeta = buildRouteMeta(st);
      attachStageTokens(D.opMap, st);
    } catch { toast('Could not load that stage.'); return; }
  }
  state.groupId = groupIdForStage(state.stageId);
  state.stageQuery = '';
  state.selected = null; state.armed = null; state.moving = null; state.showPins = false;
  state.view = false; state.viewStep = 0;
  if (state.mode === 'one') { state.mode = 'squad'; state.oneOp = null; state.onePlan = null; }
  ui.ctxCache = null; ui.routeW = null;
  closeModal();
  getSquad();
  renderAll();
}

function renderAll() {
  if (!state.stage) return;
  if (state.mode === 'one') computeOnePlan();
  renderTopbar();
  renderControls();
  renderMapArea();
  renderSquadBar();
  writeHash();
  initMarquees();
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

async function onClick(e) {
  const modal = $('#modal');
  if (e.target === modal) { closeModal(); return; }

  const stageRow = e.target.closest('[data-pick-stage]');
  if (stageRow) { await switchStage(stageRow.dataset.pickStage); return; }

  const pickOpRow = e.target.closest('[data-pick-op]');
  if (pickOpRow) {
    const id = pickOpRow.dataset.pickOp;
    if (ui.modal === 'pick-one') await setOneOp(id);
    else addToSquad(id);
    return;
  }

  const classChip = e.target.closest('[data-pick-class]');
  if (classChip) {
    state.opClass = classChip.dataset.pickClass;
    renderOpPickFilters(); renderOpPickList();
    return;
  }

  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    const op = actionEl.dataset.op;
    switch (action) {
      case 'open-stages': openStageModal(); return;
      case 'seed-quick-load': { const sv = $('#seed-quick')?.value || ''; if (sv.trim()) await loadSeedQuick(sv); return; }
      case 'stage-find-clear': state.stageQuery = ''; renderControls(); return;
      case 'open-theme': openThemeModal(); return;
      case 'set-theme': {
        const id = actionEl.dataset.themeId;
        applyTheme(id);
        const t = THEMES.find((x) => x.id === id);
        openThemeModal();
        toast(`${t ? t.name : 'Theme'} theme.`);
        return;
      }
      case 'open-tech': writeHash(); location.href = `technical.html${location.hash || ''}`; return;
      case 'open-ops': openOpModal('pick-op'); return;
      case 'pick-one': openOpModal('pick-one'); return;
      case 'open-menu': openMenu(); return;
      case 'open-help': openHelp(); return;
      case 'modal-close': closeModal(); return;
      case 'toggle-routes': state.showRoutes = !state.showRoutes; renderMapArea(); return;
      case 'toggle-reach': state.showReach = !state.showReach; renderMapArea(); return;
      case 'copy-link': {
        const ok = await copyText(buildShareUrl());
        toast(ok ? 'Link copied.' : 'Copy failed.');
        return;
      }
      case 'save-image': handleDownloadImage(); return;
      case 'suggest': suggest(); return;
      case 'editor-close': state.selected = null; state.armed = null; state.moving = null; state.showPins = false; renderAll(); return;
      case 'set-facing': setFacing(op, Number(actionEl.dataset.facing)); return;
      case 'set-skill': setSkill(op, Number(actionEl.dataset.skill)); return;
      case 'op-earlier': movePlacement(op, -1); return;
      case 'op-later': movePlacement(op, 1); return;
      case 'op-move':
        if (!op || !getPlacements().some((p) => p.opId === op)) return;
        state.moving = op; state.armed = null; state.showPins = false;
        renderAll();
        return;
      case 'op-remove': removePlacement(op); return;
      case 'squad-remove': removeFromSquad(op); return;
      case 'toggle-pins': state.showPins = !state.showPins; renderAll(); return;
      case 'view-prev': case 'view-next': {
        const list = getPlacements();
        if (!list.length) return;
        let idx = list.findIndex((p) => p.opId === state.selected);
        if (idx < 0) idx = clamp(state.viewStep, 0, list.length - 1);
        idx = clamp(idx + (action === 'view-next' ? 1 : -1), 0, list.length - 1);
        state.selected = list[idx].opId; state.viewStep = idx;
        renderMapArea(); renderSquadBar(); writeHash();
        return;
      }
      case 'edit-copy':
        state.view = false; state.viewStep = 0;
        saveStores(); renderAll();
        toast('You can edit this copy.');
        return;
      case 'back-to-squad': backToSquad(); return;
      case 'menu-waves': openModal(modalShell('Waves', wavesHtml())); return;
      case 'menu-intel': openModal(modalShell('Stage intel', intelHtml())); return;
      case 'menu-one': closeModal(); openOpModal('pick-one'); return;
      case 'menu-squad': closeModal(); backToSquad(); return;
      case 'menu-brief': closeModal(); await handleCopyBrief(); return;
      case 'menu-seed': closeModal(); openSeedModal(); return;
      case 'menu-edit': openEditModal(); return;
      case 'menu-clear-map': closeModal(); clearMap(); return;
      case 'menu-clear-squad': closeModal(); clearSquad(); return;
      case 'seed-apply': await loadSeedText($('#seed-input')?.value || ''); return;
      case 'copy-edit': await handleCopyEdit(); return;
      case 'download-edit': handleDownloadEdit(); return;
      case 'open-issue': handleOpenIssue(); return;
      default: return;
    }
  }

  const oneChip = e.target.closest('[data-one-idx]');
  if (oneChip) {
    state.oneSel = Number(oneChip.dataset.oneIdx) || 0;
    renderMapArea(); writeHash();
    return;
  }
  const pin = e.target.closest('[data-suggest-idx]');
  if (pin) { placeFromPin(Number(pin.dataset.suggestIdx)); return; }
  const tokenBtn = e.target.closest('[data-token-arm]');
  if (tokenBtn) {
    if (state.view || !state.stage) return;
    const list = getPlacements();
    if (list.length >= (state.stage.deployLimit || 8)) { toast('Map is full. Remove or move an operator first.'); return; }
    const next = nextFreeTokenId(state.stage, tokenBtn.dataset.tokenArm, list, D.opMap);
    if (!next) { toast('All roadblocks are placed.'); return; }
    if (state.armed === next) { state.armed = null; renderAll(); return; }
    state.armed = next; state.selected = null; state.moving = null; state.showPins = false;
    renderAll();
    toast(`${operatorDisplayName(D.opMap[next])} is ready. Tap a ground tile.`);
    return;
  }
  const mapChip = e.target.closest('.op-chip[data-op]');
  if (mapChip) {
    if (ui.suppressClick) return;
    const id = mapChip.dataset.op;
    if (state.mode === 'squad') selectOp(id, { toggle: !state.view && state.selected === id });
    return;
  }
  const portrait = e.target.closest('[data-squad-op]');
  if (portrait) { onPortraitClick(portrait.dataset.squadOp); return; }
  const tile = e.target.closest('#map-svg [data-idx]');
  if (tile) { handleTileClick(Number(tile.dataset.idx)); return; }
}

const debouncedPersist = debounce(() => { saveStores(); writeHash(); }, 250);

function applyStageFind(query) {
  state.stageQuery = query;
  const q = query.trim();
  const matches = q ? D.index.filter((s) => matchStageQuery(s, q)) : D.index.filter((s) => s.groupId === state.groupId);
  if (matches.length) {
    state.groupId = matches[0].groupId || state.groupId;
    const ch = $('#ch-select');
    if (ch) ch.value = state.groupId || '';
    const num = $('#num-select');
    if (num) {
      num.innerHTML = stageOptionsFor(matches);
      num.value = matches.some((s) => s.id === state.stageId) ? state.stageId : matches[0].id;
    }
    const meta = $('.side-meta');
    if (meta) meta.innerHTML = `<span>Showing <strong>${matches.length}</strong> of ${D.index.length}</span><span>Enter to open</span>`;
    const low = q.toLowerCase();
    const exact = matches.find((s) => (s.code || '').toLowerCase() === low);
    if (exact) { switchStage(exact.id); return; }
    if (matches.length === 1) { switchStage(matches[0].id); return; }
  } else {
    const num = $('#num-select');
    if (num) num.innerHTML = stageOptionsFor([]);
    const meta = $('.side-meta');
    if (meta) meta.innerHTML = `<span>Showing <strong>0</strong> of ${D.index.length}</span><span>No match</span>`;
  }
}

function onInput(e) {
  const t = e.target;
  if (t.id === 'stage-find') { applyStageFind(t.value); return; }
  if (t.id === 'seed-quick') {
    if (t.value.includes('SW1-') && decodeSeed(t.value)) loadSeedQuick(t.value);
    return;
  }
  if (t.id === 'stage-pick-search') { state.stageQuery = t.value; renderStagePickList(); return; }
  if (t.id === 'op-pick-search') { state.opQuery = t.value; renderOpPickList(); return; }
  if (t.dataset?.note) {
    const p = getPlacements().find((x) => x.opId === t.dataset.note);
    if (p) { p.note = t.value.trim().slice(0, 80); debouncedPersist(); }
    return;
  }
  if (['edit-text', 'edit-operator', 'edit-author'].includes(t.id)) debouncedDraft();
}

function onKeydown(e) {
  const modalOpen = Boolean($('#modal')?.open);
  if (e.key === 'Enter' && e.target?.id === 'stage-find') {
    e.preventDefault();
    const q = String(e.target.value || '').trim();
    const low = q.toLowerCase();
    const matches = q ? D.index.filter((s) => matchStageQuery(s, q)) : [];
    // An exact code ("1-7", "TR-EX-1") wins, else the first match.
    const match = matches.find((s) => String(s.code || '').toLowerCase() === low) || matches[0] || null;
    if (match) switchStage(match.id);
    return;
  }
  if (e.key === 'Enter' && e.target?.id === 'seed-quick') {
    e.preventDefault();
    loadSeedQuick(e.target.value || '');
    return;
  }
  if (modalOpen) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
  if (e.key === 'Escape') {
    if (state.moving) { state.moving = null; renderAll(); return; }
    if (state.showPins) { state.showPins = false; renderAll(); return; }
    if (state.armed) { state.armed = null; renderAll(); return; }
    if (state.selected) { state.selected = null; renderAll(); return; }
    return;
  }
  if (state.view && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    const btn = e.key === 'ArrowLeft' ? $('[data-action="view-prev"]') : $('[data-action="view-next"]');
    if (btn && !btn.disabled) btn.click();
    return;
  }
  const opId = state.selected;
  if (opId && (e.key === 'Delete' || e.key === 'Backspace')) {
    e.preventDefault();
    removePlacement(opId);
  }
}

// Drag the selected map marker to set facing, like Arknights.
const faceDrag = { opId: null, el: null, active: false, startX: 0, startY: 0, facing: -1 };
const debouncedWriteHash = debounce(() => { saveStores(); writeHash(); }, 250);

function clearFaceDrag() {
  faceDrag.el?.classList.remove('dragging-face');
  faceDrag.opId = null; faceDrag.el = null; faceDrag.active = false; faceDrag.facing = -1;
}

function onMarkerDown(e) {
  if (state.view || state.mode !== 'squad' || state.moving) return;
  const el = e.target.closest('.op-chip[data-op]');
  if (!el) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const p = getPlacements().find((x) => x.opId === el.dataset.op);
  if (!p || isTokenOp(D.opMap[p.opId])) return;
  faceDrag.opId = p.opId; faceDrag.el = el; faceDrag.active = false;
  faceDrag.startX = e.clientX; faceDrag.startY = e.clientY; faceDrag.facing = p.facing || 0;
}

function onMarkerMove(e) {
  if (!faceDrag.opId) return;
  const dx = e.clientX - faceDrag.startX, dy = e.clientY - faceDrag.startY;
  const dist = Math.hypot(dx, dy);
  if (!faceDrag.active) {
    if (dist < 8) return;
    faceDrag.active = true;
    if (state.selected !== faceDrag.opId) {
      state.selected = faceDrag.opId; state.armed = null; state.moving = null; state.showPins = false;
    }
  }
  if (e.cancelable) e.preventDefault();
  if (dist < 8) return;
  const f = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
  if (f === faceDrag.facing) return;
  const p = getPlacements().find((x) => x.opId === faceDrag.opId);
  if (!p) return;
  p.facing = f; faceDrag.facing = f;
  saveStores();
  renderMapArea();
  faceDrag.el = document.querySelector(`.op-chip[data-op="${CSS.escape(faceDrag.opId)}"]`);
  faceDrag.el?.classList.add('dragging-face');
  debouncedWriteHash();
}

function onMarkerUp() {
  if (!faceDrag.opId) return;
  const active = faceDrag.active;
  clearFaceDrag();
  if (!active) return;
  ui.suppressClick = true;
  setTimeout(() => { ui.suppressClick = false; }, 60);
  saveStores(); renderAll();
}

// Drag a placed portrait to reorder the deploy order.
const drag = { active: null, el: null, opId: null, startX: 0, startY: 0, target: -1, pointerType: 'mouse' };

function clearDropMarks() {
  $$('.portrait.drop-target').forEach((x) => x.classList.remove('drop-target'));
}

function endDrag(cancelled) {
  if (!drag.opId) return;
  const { el, opId, active, target } = drag;
  el?.classList.remove('dragging');
  clearDropMarks();
  drag.opId = null; drag.active = null; drag.el = null;
  if (cancelled || !active) return;
  ui.suppressClick = true;
  setTimeout(() => { ui.suppressClick = false; }, 80);
  const list = getPlacements();
  const from = list.findIndex((p) => p.opId === opId);
  if (from < 0 || target < 0 || target >= list.length || target === from) return;
  movePlacementTo(opId, target);
}

function onPortraitDown(e) {
  if (state.view || state.mode !== 'squad') return;
  const el = e.target.closest('.portrait.placed[data-squad-op]');
  if (!el) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  drag.opId = el.dataset.squadOp; drag.el = el; drag.active = false;
  drag.startX = e.clientX; drag.startY = e.clientY; drag.pointerType = e.pointerType || 'mouse';
  drag.target = getPlacements().findIndex((p) => p.opId === drag.opId);
}

function onPortraitMove(e) {
  if (!drag.opId) return;
  const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
  if (!drag.active) {
    if (Math.hypot(dx, dy) < 8) return;
    drag.active = true;
    drag.el.classList.add('dragging');
  }
  if (e.cancelable) e.preventDefault();
  const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('.portrait.placed[data-squad-op]');
  clearDropMarks();
  if (under && under !== drag.el) {
    under.classList.add('drop-target');
    drag.target = getPlacements().findIndex((p) => p.opId === under.dataset.squadOp);
  }
}

function onPortraitUp() { endDrag(false); }
function onPortraitCancel() { endDrag(true); }

async function onChange(e) {
  const t = e.target;
  if (t.id === 'ch-select') {
    const gid = t.value;
    state.groupId = gid;
    state.stageQuery = '';
    const list = D.index.filter((s) => s.groupId === gid);
    if (list.length && !list.some((s) => s.id === state.stageId)) await switchStage(list[0].id);
    else renderControls();
    return;
  }
  if (t.id === 'num-select') {
    if (t.value) await switchStage(t.value);
    return;
  }
}

function bindEvents() {
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('keydown', onKeydown);
  const bar = $('#squad-bar');
  if (bar) {
    bar.addEventListener('pointerdown', onPortraitDown);
    bar.addEventListener('dragstart', (e) => { if (e.target.closest('.portrait')) e.preventDefault(); });
  }
  const markers = $('#markers');
  if (markers) markers.addEventListener('pointerdown', onMarkerDown);
  bindContextMenu(document, '.portrait[data-squad-op], .op-chip[data-op]', openSquadContextMenu);
  window.addEventListener('pointermove', (e) => { onPortraitMove(e); onMarkerMove(e); }, { passive: false });
  window.addEventListener('pointerup', () => { onPortraitUp(); onMarkerUp(); });
  window.addEventListener('pointercancel', () => { onPortraitCancel(); clearFaceDrag(); });
  const fit = () => { fitMap(); };
  window.addEventListener('resize', fit);
  if (window.ResizeObserver) {
    const wrap = $('#map-fit-wrap');
    if (wrap) new ResizeObserver(fit).observe(wrap);
  }
  window.addEventListener('hashchange', () => location.reload());
}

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
    const top = $('#topbar');
    if (top) top.innerHTML = `<p style="padding:10px;color:#ff7878">Could not load the game data. Run node scripts/build-data.mjs, then reload.</p>`;
    return;
  }

  state.stageId = D.index.some((s) => s.id === 'main_01-07') ? 'main_01-07' : D.index[0]?.id || null;
  const stored = loadStore(MANUAL_STORE_KEY);
  state.placementsByStage = Object.keys(stored).length ? stored : loadStore(LEGACY_MANUAL_KEY);
  state.squadByStage = loadStore(SQUAD_STORE_KEY);

  // Shared link: stage, setup (seed), view mode.
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('stage') && D.index.some((s) => s.id === p.get('stage'))) state.stageId = p.get('stage');
  let seed = null;
  if (p.get('strat')) {
    seed = decodeSeed(p.get('strat'));
    if (seed && D.index.some((s) => s.id === seed.s)) state.stageId = seed.s;
  }
  state.view = p.get('view') === '1';
  const opParam = p.get('op');

  try {
    state.stage = await loadJSON(`data/stages/${state.stageId}.json`);
  } catch {
    const fallback = D.index.find((s) => s.id !== state.stageId);
    if (!fallback) { $('#topbar').innerHTML = '<p style="padding:10px;color:#ff7878">No stages were found.</p>'; return; }
    state.stageId = fallback.id;
    state.stage = await loadJSON(`data/stages/${fallback.id}.json`);
  }
  state.stageMeta = buildRouteMeta(state.stage);
  attachStageTokens(D.opMap, state.stage);
  state.groupId = groupIdForStage(state.stageId);

  if (seed && seed.s === state.stageId) {
    const list = normalizePlacements(seed.placements, state.stage);
    state.placementsByStage[state.stageId] = list;
    if (seed.squad.length) state.squadByStage[state.stageId] = seed.squad.filter((id) => D.opMap[id]);
    state.viewStep = 0;
    if (state.view && list.length) state.selected = list[0].opId;
  }
  if (opParam && D.opMap[opParam] && !isTokenOp(D.opMap[opParam])) {
    state.mode = 'one'; state.oneOp = opParam; state.oneSel = 0; state.view = false;
  }
  getSquad();
  bindEvents();
  renderAll();
  const cfg = window.SITE_CONFIG || {};
  const foot = $('#site-foot');
  const footLink = $('#site-foot .foot-link');
  if (footLink && cfg.repoUrl) footLink.href = `${cfg.repoUrl.replace(/\/$/, '')}#readme`;
  if (foot && /^https?:\/\//i.test(cfg.tipUrl || '')) {
    const tip = document.createElement('span');
    tip.className = 'foot-tip';
    const a = document.createElement('a');
    a.className = 'foot-link';
    a.href = cfg.tipUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Optional tip';
    tip.append(a, ' (tip jar: thanks only. Not needed to keep the tool up.)');
    foot.insertBefore(tip, foot.lastElementChild);
  }
}

boot();
