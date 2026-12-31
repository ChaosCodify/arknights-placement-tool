// Pure planning logic. No DOM access, so it runs in the browser and in Node checks.
// All scores are planning heuristics built from public game data. They are not a
// combat simulation: blocking, skills, targeting and player timing can change results.

export const ROLE_INFO = {
  lane: { key: 'lane', label: 'Ground blocker', short: 'Ground', letter: 'L', color: '#ffb224', blurb: 'Ground operator with block that stops enemies on or next to their route.' },
  healer: { key: 'healer', label: 'Healer', short: 'Heal', letter: 'H', color: '#2ee6a6', blurb: 'Covers ground blockers and stays out of enemy reach.' },
  dps: { key: 'dps', label: 'Ranged damage', short: 'Ranged', letter: 'R', color: '#ff6b9d', blurb: 'High-ground tiles that cover enemy travel safely.' },
};

const round1 = (n) => Math.round((n + Number.EPSILON) * 10) / 10;
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const fmt = (n, d = 0) => Number(n).toFixed(d);
const idxOf = (r, c, w) => r * w + c;
const tileRC = (idx, w) => ({ r: Math.floor(idx / w), c: idx % w });

export function getRangeOffsets(op, ranges, rangeId) {
  const id = rangeId && ranges?.[rangeId] ? rangeId : (op?.ranges?.E2 || '1-1');
  return { id, offsets: ranges?.[id] || [[0, 0]] };
}

export function chooseRangeId(op, ranges, override) {
  if (override && op.rangeIds?.includes(override) && ranges?.[override]) return override;
  return op.ranges?.E2 || op.rangeIds?.[0] || '1-1';
}

export function rangeTileIndices(op, ranges, rangeId, tileIdx, w, h) {
  const { offsets } = getRangeOffsets(op, ranges, rangeId);
  const r = Math.floor(tileIdx / w), c = tileIdx % w;
  const set = new Set();
  for (const [dr, dc] of offsets) {
    const rr = r + Number(dr), cc = c + Number(dc);
    if (rr >= 0 && cc >= 0 && rr < h && cc < w) set.add(idxOf(rr, cc, w));
  }
  return set;
}

export function classifyOperator(op, ranges) {
  if (op.heals) return 'healer';
  const offsets = ranges?.[op.ranges?.E2] || [[0, 0]];
  const span = Math.max(...offsets.map(([dr, dc]) => Math.abs(dr) + Math.abs(dc)));
  const meleeRange = offsets.length <= 1 || span <= 1;
  if (op.position === 'MELEE') return (op.block > 0 || meleeRange) ? 'lane' : 'dps';
  if (meleeRange && op.block > 0) return 'lane';
  return 'dps';
}

export function rangeSummary(offsets) {
  if (!offsets?.length) return { width: 0, height: 0, cells: 0 };
  const rs = offsets.map(([r]) => r), cs = offsets.map(([, c]) => c);
  const minR = Math.min(...rs), maxR = Math.max(...rs), minC = Math.min(...cs), maxC = Math.max(...cs);
  return { minR, maxR, minC, maxC, width: maxC - minC + 1, height: maxR - minR + 1, cells: offsets.length };
}

// ---------------------------------------------------------------------------
// Stage context
// ---------------------------------------------------------------------------

export function buildStageContext(stage, enemies) {
  const w = stage.width, h = stage.height, N = w * h;
  const tiles = stage.tiles;
  const routes = (stage.routes || []).map((rt) => ({
    ...rt,
    id: rt.id,
    grid: rt.path.map(([r, c]) => idxOf(r, c, w)),
    geom: rt.path.map(([r, c]) => idxOf(r, c, w)).join(','),
    gridSet: new Set(rt.path.map(([r, c]) => idxOf(r, c, w))),
    waitsAt: (() => {
      const arr = new Array(rt.path.length).fill(0);
      for (const wt of rt.waits || []) if (wt.at >= 0 && wt.at < arr.length) arr[wt.at] += Number(wt.seconds) || 0;
      return arr;
    })(),
    waitTotal: (rt.waits || []).reduce((s, x) => s + (Number(x.seconds) || 0), 0),
  }));

  const spawns = [];
  for (const s of stage.spawns || []) {
    const rt = routes[s.route];
    if (!rt || !rt.path.length) continue;
    const enemy = enemies?.[s.e] || {
      id: s.e, name: s.e, weight: 1, speed: 1, reach: 0, atk: 0, hp: 0, traits: [],
      nameZh: s.e, nameEn: null,
    };
    const speed = Math.max(0.15, Number(enemy.speed) || 1);
    spawns.push({ ...s, rt, enemy, weight: Number(enemy.weight) || 1, stepTime: 1 / speed, reach: Number(enemy.reach) || 0 });
  }
  const totalSpawns = spawns.length;
  const totalTravelWeighted = spawns.reduce((sum, s) => sum + s.weight * (s.rt.path.length * s.stepTime + s.rt.waitTotal), 0);

  // Per-route demand (weighted spawn counts), used by lanes and timeline reasons.
  const routeDemand = new Map();
  for (const s of spawns) {
    const rd = routeDemand.get(s.rt.id) || { weight: 0, count: 0, maxPressure: 0, enemyCounts: new Map() };
    rd.weight += s.weight;
    rd.count += 1;
    rd.maxPressure = Math.max(rd.maxPressure, (Number(s.enemy.atk) || 0) * s.weight);
    rd.enemyCounts.set(s.e, (rd.enemyCounts.get(s.e) || 0) + 1);
    routeDemand.set(s.rt.id, rd);
  }
  const maxRoutePressure = Math.max(1, ...[...routeDemand.values()].map((r) => r.maxPressure));

  // Lane tile metrics: weighted traffic on the route, plus a smaller share for adjacent tiles.
  const lane = Array.from({ length: N }, (_, idx) => ({
    idx, r: Math.floor(idx / w), c: idx % w, on: 0, adj: 0, raw: 0, traffic: 0, choke: 0, value: 0,
    // routeIds keeps data route ids (for enemy mixes). geomIds merges route records
    // that walk the same cells, so "how many lanes meet here" is not inflated.
    routeIds: new Set(), geomIds: new Set(), onGeomIds: new Set(), events: 0, pressure: 0, pressureNorm: 0,
    onRoute: false, adjacent: false, routeCount: 0, onRouteCount: 0,
  }));
  for (const rt of routes) {
    const rd = routeDemand.get(rt.id);
    if (!rd) continue;
    const pset = rt.gridSet;
    for (const li of lane) {
      if (pset.has(li.idx)) {
        li.on += rd.weight;
        li.onRoute = true;
        li.onGeomIds.add(rt.geom);
        li.geomIds.add(rt.geom);
        li.routeIds.add(rt.id);
        li.events += rd.count;
        li.pressure = Math.max(li.pressure, rd.maxPressure);
        continue;
      }
      let adjacentSteps = 0;
      for (const gi of rt.grid) {
        const gr = Math.floor(gi / w), gc = gi % w;
        if (Math.max(Math.abs(gr - li.r), Math.abs(gc - li.c)) <= 1) adjacentSteps++;
      }
      if (adjacentSteps > 0) {
        const factor = 0.45 * Math.min(1, adjacentSteps / 3);
        li.adj += rd.weight * factor;
        li.adjacent = true;
        li.geomIds.add(rt.geom);
        li.routeIds.add(rt.id);
        li.events += rd.count * factor;
        li.pressure = Math.max(li.pressure, rd.maxPressure * 0.8);
      }
    }
  }
  for (const li of lane) {
    li.raw = li.on + li.adj;
    li.pressureNorm = li.pressure / maxRoutePressure;
    const onCount = li.onGeomIds.size;
    const totalRoutes = li.geomIds.size;
    li.choke = onCount >= 2 ? 100 : totalRoutes >= 2 ? 80 : li.onRoute ? 55 : 42;
    li.routeCount = totalRoutes;
    li.onRouteCount = onCount;
  }
  const maxRaw = Math.max(1e-9, ...lane.map((l) => l.raw));
  for (const li of lane) {
    li.traffic = round1(clamp((li.raw / maxRaw) * 100, 0, 100));
    li.value = round1(0.8 * li.traffic + 0.2 * li.choke);
  }

  const laneCandidates = lane
    .filter((li) => {
      const t = tiles[li.idx];
      return t && (t.build === 'melee' || t.build === 'all');
    })
    .sort((a, b) => b.value - a.value || b.raw - a.raw || a.idx - b.idx);

  // Enemy ranged reach. A circle around every route point is an approximation of
  // the game's tile ranges; it is good enough for "is this tile exposed?".
  const underFire = new Float64Array(N);
  const fireEvents = new Int32Array(N);
  const fireMinDist = new Float64Array(N).fill(Infinity);
  const fireByEnemy = Array.from({ length: N }, () => new Map());
  const rangedSpawns = spawns.filter((s) => s.reach > 0);
  for (const s of rangedSpawns) {
    for (let idx = 0; idx < N; idx++) {
      const r = Math.floor(idx / w), c = idx % w;
      let minD = Infinity;
      for (const gi of s.rt.grid) {
        const gr = Math.floor(gi / w), gc = gi % w;
        const d = Math.hypot(gr - r, gc - c);
        if (d < minD) minD = d;
      }
      if (minD < fireMinDist[idx]) fireMinDist[idx] = minD;
      if (minD <= s.reach + 1e-9) {
        underFire[idx] += s.weight;
        fireEvents[idx] += 1;
        const m = fireByEnemy[idx];
        m.set(s.e, (m.get(s.e) || 0) + 1);
      }
    }
  }
  const spawnDistance = (idx) => {
    if (!spawns.length) return 99;
    const r = Math.floor(idx / w), c = idx % w;
    let best = Infinity;
    for (const rt of routes) {
      if (!routeDemand.has(rt.id)) continue;
      const [sr, sc] = rt.spawn;
      const d = Math.abs(sr - r) + Math.abs(sc - c);
      if (d < best) best = d;
    }
    return Number.isFinite(best) ? best : 99;
  };
  const pathCheb = (idx) => {
    const r = Math.floor(idx / w), c = idx % w;
    let best = Infinity;
    for (const rt of routes) {
      if (!routeDemand.has(rt.id)) continue;
      for (const gi of rt.grid) {
        const gr = Math.floor(gi / w), gc = gi % w;
        const d = Math.max(Math.abs(gr - r), Math.abs(gc - c));
        if (d < best) best = d;
      }
    }
    return best;
  };

  const highCandidates = tiles
    .map((t, idx) => ({ t, idx }))
    .filter(({ t }) => t && (t.build === 'ranged' || t.build === 'all'))
    .map(({ idx }) => idx);

  return {
    stage, w, h, N, tiles, routes, spawns, totalSpawns, totalTravelWeighted,
    routeDemand, rangedSpawns, lane, laneCandidates, highCandidates, maxRaw,
    underFire, fireEvents, fireMinDist, fireByEnemy, spawnDistance, pathCheb,
  };
}

// ---------------------------------------------------------------------------
// Small helpers for reasons
// ---------------------------------------------------------------------------

function enemyNamesById(ids, enemies) {
  return [...ids].map((id) => enemies?.[id]?.name || id).slice(0, 3);
}

function enemyMixText(map, enemies, limit = 3) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, n]) => `${n}× ${enemies?.[id]?.name || id}`)
    .join(', ');
}

function durabilityFit(op, pressure) {
  const hp = Number(op.stats?.hp) || 0, def = Number(op.stats?.def) || 0;
  const ehp = hp * (1 + def / 400);
  if (!pressure) return 100;
  return round1(clamp(100 * (ehp / (ehp + pressure * 8)), 20, 100));
}

function laneStrength(op) {
  const hp = Number(op.stats?.hp) || 0, def = Number(op.stats?.def) || 0;
  const ehp = hp * (1 + def / 400);
  const afkMul = 1 + 0.08 * ((Number(op.afk?.score) || 0) / 100);
  return Math.sqrt(Math.max(1, ehp)) * (0.55 + 0.22 * Math.max(1, Number(op.block) || 1)) * afkMul;
}

function dpsStrength(op) {
  const sk = op.skills?.find((s) => s.afk) || null;
  const atk = sk?.stats?.atk || op.stats?.atk || 1;
  const idx = sk?.stats?.dpsIndex || atk;
  return idx * (1 + 0.06 * ((Number(op.afk?.score) || 0) / 100));
}

function makeWhy(parts) {
  return parts.filter(Boolean);
}

function scorePlacement({ role, op, idx, ctx, rangeId, rangeSet, score, breakdown, short, why, metrics, rank, extra = {} }) {
  const { r, c } = tileRC(idx, ctx.w);
  return {
    id: `${role}:${op.id}:${idx}`,
    role, opId: op.id, opName: op.name, opNameZh: op.nameZh, rarity: op.rarity, profession: op.className,
    position: op.position, afkLabel: op.afk?.label || '', afkScore: op.afk?.score || 0,
    idx, tile: { r, c }, rangeId, rangeSet, score: round1(score), breakdown, shortReason: short, why,
    rank, metrics, tileInfo: ctx.tiles[idx], ...extra,
  };
}

// ---------------------------------------------------------------------------
// DPS / healer metric functions
// ---------------------------------------------------------------------------

function exposureForTile(ctx, op, rangeId, tileIdx, ranges) {
  const set = rangeTileIndices(op, ranges, rangeId, tileIdx, ctx.w, ctx.h);
  let raw = 0, hits = 0;
  const perEnemy = new Map(); // weighted seconds per enemy type (for metrics)
  const hitByEnemy = new Map(); // integer count of enemies hit per type (for readable reasons)
  for (const s of ctx.spawns) {
    let sec = 0;
    const { rt } = s;
    for (let i = 0; i < rt.grid.length; i++) {
      if (!set.has(rt.grid[i])) continue;
      sec += s.stepTime + rt.waitsAt[i];
    }
    if (sec > 0) {
      raw += sec * s.weight;
      hits += 1;
      perEnemy.set(s.e, (perEnemy.get(s.e) || 0) + sec * s.weight);
      hitByEnemy.set(s.e, (hitByEnemy.get(s.e) || 0) + 1);
    }
  }
  return { set, raw, hits, perEnemy, hitByEnemy };
}

function dpsBreakdown(travelNorm, hitsNorm, safe, weightSafety = 0.1) {
  return [
    { key: 'travel', label: 'Enemy travel covered', value: round1(travelNorm), weight: round2(0.55 * (1 - weightSafety) / 0.9) },
    { key: 'enemies', label: 'Enemies in range', value: round1(hitsNorm), weight: round2(0.35 * (1 - weightSafety) / 0.9) },
    { key: 'safety', label: 'Outside enemy reach', value: safe ? 100 : 0, weight: weightSafety },
  ];
}

function rankDpsTiles(ctx, op, rangeId, ranges, excluded = new Set()) {
  const rows = [];
  for (const idx of ctx.highCandidates) {
    if (excluded.has(idx)) continue;
    const ex = exposureForTile(ctx, op, rangeId, idx, ranges);
    if (ex.raw <= 0) continue;
    rows.push({ idx, ...ex, safe: ctx.underFire[idx] <= 0 });
  }
  const safeRows = rows.filter((r) => r.safe);
  const relaxed = safeRows.length === 0;
  const pool = safeRows.length ? safeRows : rows;
  if (!pool.length) return { rows: [], relaxed, safeRows: 0 };
  const maxRaw = Math.max(...pool.map((r) => r.raw), 1e-9);
  const maxHits = Math.max(...pool.map((r) => r.hits), 1e-9);
  const scored = pool.map((r) => {
    const travelNorm = (r.raw / maxRaw) * 100;
    const hitsNorm = (r.hits / maxHits) * 100;
    const base = 0.55 * travelNorm + 0.35 * hitsNorm + 0.10 * (r.safe ? 100 : 0);
    const weighted = base * (r.safe ? 1 : 0.85);
    const travelPct = ctx.totalTravelWeighted > 0 ? (r.raw / ctx.totalTravelWeighted) * 100 : 0;
    return {
      ...r, travelNorm, hitsNorm, base, weighted, travelPct,
      enemyPct: ctx.totalSpawns ? (r.hits / ctx.totalSpawns) * 100 : 0,
      breakdown: dpsBreakdown(travelNorm, hitsNorm, r.safe),
    };
  });
  const maxWeighted = Math.max(...scored.map((r) => r.weighted), 1e-9);
  for (const r of scored) r.score = round1(100 * r.weighted / maxWeighted);
  scored.sort((a, b) => b.score - a.score || b.raw - a.raw || a.idx - b.idx);
  return { rows: scored, relaxed, safeRows: safeRows.length };
}

function dpsPlacement(ctx, op, ranked, row, rank, enemies) {
  const names = enemyMixText(row.hitByEnemy, enemies, 3) || 'no enemies';
  const topEnemies = [...row.hitByEnemy.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([id]) => enemies?.[id]?.name || id);
  const short = row.safe
    ? `Covers ${fmt(row.travelPct)}% of weighted travel and ${row.hits}/${ctx.totalSpawns} enemies. No ranged enemy reaches this tile.`
    : `Covers ${fmt(row.travelPct)}% of weighted travel and ${row.hits}/${ctx.totalSpawns} enemies. This tile is in enemy reach.`;
  const why = makeWhy([
    `Enemies spend ${fmt(row.raw, 1)} weighted seconds inside this range, about ${fmt(row.travelPct)}% of all their travel time on this stage.`,
    `The range touches ${row.hits} of ${ctx.totalSpawns} enemies. Main targets: ${names}.`,
    row.safe
      ? 'No ranged enemy can reach this tile from its route. Melee enemies cannot hit high ground here.'
      : `${ctx.fireEvents[row.idx]} ranged enemy spawn(s) can hit this tile (${enemyMixText(ctx.fireByEnemy[row.idx], enemies, 2)}). No fully safe tile reaches the enemy path, so this score carries a 15% safety penalty.`,
    `Operator signal: ${op.afk?.label || 'No skill data'}. ${op.afk?.reason || ''}`.trim(),
  ]);
  return scorePlacement({
    role: 'dps', op, idx: row.idx, ctx, rangeId: row.rangeId, rangeSet: row.set, score: row.score,
    breakdown: row.breakdown, short, why, rank,
    metrics: {
      raw: round2(row.raw), travelPct: round1(row.travelPct), hits: row.hits, totalEnemies: ctx.totalSpawns,
      safe: row.safe, enemyPct: round1(row.enemyPct), topEnemies, enemyHits: Object.fromEntries(row.hitByEnemy),
    },
  });
}

function healerBaseTargets(ctx, lanePlaced) {
  if (lanePlaced.length) {
    return lanePlaced.map((p) => ({
      idx: p.idx, weight: Math.max(1, ctx.lane[p.idx].raw), kind: 'fighter', opId: p.opId,
      opName: p.opName, raw: ctx.lane[p.idx].raw,
    }));
  }
  return ctx.laneCandidates
    .filter((li) => li.raw > 0)
    .map((li) => ({ idx: li.idx, weight: Math.max(1, li.raw), kind: 'ground', opName: null, raw: li.raw }));
}

function healerMetrics(ctx, op, rangeId, ranges, tileIdx, targets, anchors, lanesMode) {
  const set = rangeTileIndices(op, ranges, rangeId, tileIdx, ctx.w, ctx.h);
  let weighted = 0, covered = 0, totalWeight = 0, newCovered = 0;
  const coveredTargets = [];
  for (const t of targets) {
    const discount = anchors.has(t.idx) ? 0.35 : 1;
    totalWeight += t.weight;
    if (set.has(t.idx)) {
      weighted += t.weight * discount;
      covered += 1;
      if (!anchors.has(t.idx)) newCovered += 1;
      coveredTargets.push(t);
    }
  }
  const safe = ctx.underFire[tileIdx] <= 0;
  return { set, weighted, covered, totalWeight, newCovered, coveredTargets, safe, totalTargets: targets.length, lanesMode };
}

function rankHealerTiles(ctx, op, rangeId, ranges, targets, anchors, excluded = new Set()) {
  const rows = [];
  for (const idx of ctx.highCandidates) {
    if (excluded.has(idx)) continue;
    const m = healerMetrics(ctx, op, rangeId, ranges, idx, targets, anchors, targets[0]?.kind === 'fighter');
    if (m.weighted <= 0) continue;
    rows.push({ idx, ...m });
  }
  if (!rows.length) return { rows: [], relaxed: false, safeRows: 0 };
  const safeRows = rows.filter((r) => r.safe);
  const relaxed = safeRows.length === 0;
  const pool = safeRows.length ? safeRows : rows;
  const maxWeighted = Math.max(...pool.map((r) => r.weighted), 1e-9);
  const scored = pool.map((r) => {
    const coverNorm = (r.weighted / maxWeighted) * 100;
    const base = 0.75 * coverNorm + 0.25 * (r.safe ? 100 : 0);
    const weighted = base * (r.safe ? 1 : 0.75);
    const pct = r.totalWeight > 0 ? (r.weighted / r.totalWeight) * 100 : 0;
    return {
      ...r, coverNorm, base, weighted, pct,
      breakdown: [
        { key: 'cover', label: r.lanesMode ? 'Ground blockers covered' : 'Route ground covered', value: round1(coverNorm), weight: 0.75 },
        { key: 'safety', label: 'Outside enemy reach', value: r.safe ? 100 : 0, weight: 0.25 },
      ],
    };
  });
  const maxScoreWeight = Math.max(...scored.map((r) => r.weighted), 1e-9);
  for (const r of scored) r.score = round1(100 * r.weighted / maxScoreWeight);
  scored.sort((a, b) => b.score - a.score || b.raw - a.raw || a.idx - b.idx);
  return { rows: scored, relaxed, safeRows: safeRows.length };
}

function healerPlacement(ctx, op, row, rank, enemies) {
  const lanesMode = row.lanesMode;
  let short, why;
  if (lanesMode) {
    const names = row.coveredTargets.slice(0, 2).map((t) => t.opName).join(', ');
    short = row.safe
      ? `Heals ${row.covered}/${row.totalTargets} ground blockers (${names}). No ranged enemy reaches this tile.`
      : `Heals ${row.covered}/${row.totalTargets} ground blockers. This tile is in enemy reach.`;
    why = makeWhy([
      `The heal range covers ${row.covered} of ${row.totalTargets} suggested ground blocker(s): ${names || 'none'}.`,
      row.coveredTargets.some((t) => t.weight < row.coveredTargets.reduce((m, x) => Math.max(m, x.weight), 0))
        ? 'It also covers a lower-traffic lane tile, so it helps a second fighter without losing the main one.'
        : 'It covers the highest-traffic fighter available from this tile.',
      row.safe
        ? 'No ranged enemy can reach this high-ground tile, and melee enemies cannot attack it. It stays out of enemy reach.'
        : `${ctx.fireEvents[row.idx]} ranged enemy spawn(s) can hit this tile (${enemyMixText(ctx.fireByEnemy[row.idx], enemies, 2)}). No safe tile covers a fighter, so this score carries a 25% penalty.`,
      `Operator signal: ${op.afk?.label || 'No skill data'}. ${op.afk?.reason || ''}`.trim(),
    ]);
  } else {
    short = row.safe
      ? `Covers ground tiles carrying ${fmt(row.pct)}% of weighted route traffic. No ranged enemy reaches this tile.`
      : `Covers ground tiles carrying ${fmt(row.pct)}% of weighted route traffic. This tile is in enemy reach.`;
    why = makeWhy([
      'No ground blocker is in this plan, so the healer score uses ground tiles on or next to enemy routes as the targets.',
      `The heal range covers ${row.covered} route-side tile(s), about ${fmt(row.pct)}% of weighted route traffic from this tile.`,
      row.safe
        ? 'No ranged enemy can reach this tile, so it stays out of enemy reach.'
        : `${ctx.fireEvents[row.idx]} ranged enemy spawn(s) can hit this tile. No safe tile covers the route, so this score carries a 25% penalty.`,
      `Operator signal: ${op.afk?.label || 'No skill data'}. ${op.afk?.reason || ''}`.trim(),
    ]);
  }
  return scorePlacement({
    role: 'healer', op, idx: row.idx, ctx, rangeId: row.rangeId, rangeSet: row.set, score: row.score,
    breakdown: row.breakdown, short, why, rank,
    metrics: {
      lanesMode, safe: row.safe, covered: row.covered, totalTargets: row.totalTargets, newCovered: row.newCovered,
      coveragePct: round1(row.pct), targetTiles: row.coveredTargets.map((t) => ({ idx: t.idx, opId: t.opId || null, kind: t.kind })),
      topCovered: row.coveredTargets.slice(0, 4).map((t) => t.opName || tileRC(t.idx, ctx.w)),
    },
  });
}

// ---------------------------------------------------------------------------
// Main planner
// ---------------------------------------------------------------------------

export function planStage({ stage, enemies, ranges, groups, rangeByOp = {}, single = false, alternatives = 3 }) {
  const ctx = buildStageContext(stage, enemies);
  const warnings = [];
  const out = { lane: [], healer: [], dps: [] };
  const ranks = { lane: [], healer: [], dps: [] };
  for (const key of ['lane', 'healer', 'dps']) {
    for (const op of groups?.[key] || []) {
      const rangeId = chooseRangeId(op, ranges, rangeByOp[op.id]);
      ranks[key].push({ op, rangeId });
    }
  }

  // Tiles are occupied across roles in roster mode. In single-operator mode only
  // one role exists, so alternatives may target any candidate tile.
  const occupied = new Set();

  // ----- Ground blockers (operators with block) -----
  let lanePlaced = [];
  if (ranks.lane.length) {
    if (!ctx.laneCandidates.length) {
      warnings.push('This stage has no ground tile that can take a melee operator.');
    } else {
      const filled = [];
      if (single) {
        const { op, rangeId } = ranks.lane[0];
        // Rank single-operator alternatives by their final score, so rank 1 is
        // always the highest-scoring tile for that operator.
        const top = ctx.laneCandidates
          .map((li) => {
            const traffic = li.traffic, fit = durabilityFit(op, li.pressure);
            return { li, traffic, fit, score: 0.65 * traffic + 0.20 * li.choke + 0.15 * fit };
          })
          .sort((a, b) => b.score - a.score || b.li.value - a.li.value || a.li.idx - b.li.idx)
          .slice(0, alternatives);
        for (let i = 0; i < top.length; i++) {
          const { li, traffic, fit, score } = top[i];
          const set = rangeTileIndices(op, ranges, rangeId, li.idx, ctx.w, ctx.h);
          let mixRoute = null;
          for (const rid of li.routeIds) {
            const rd = ctx.routeDemand.get(rid);
            if (rd && (!mixRoute || rd.count > mixRoute.count)) mixRoute = rd;
          }
          const coveredMix = enemyMixText(mixRoute?.enemyCounts || new Map(), enemies, 2);
          const p = scorePlacement({
            role: 'lane', op, idx: li.idx, ctx, rangeId, rangeSet: set, score,
            breakdown: [
              { key: 'traffic', label: 'Weighted enemy traffic', value: traffic, weight: 0.65 },
              { key: 'choke', label: 'Chokepoint value', value: li.choke, weight: 0.20 },
              { key: 'fit', label: 'Durability fit', value: fit, weight: 0.15 },
            ],
            short: `Covers ${fmt(li.raw, 1)} weighted passes${li.routeCount >= 2 ? ` where ${li.routeCount} routes meet` : ' on the enemy route'}.`,
            why: makeWhy([
              `On-route traffic: ${fmt(li.on, 1)} weighted passes. Next-to-route traffic: ${fmt(li.adj, 1)}. Total ${fmt(li.raw, 1)}.`,
              li.onRouteCount >= 2
                ? `${li.onRouteCount} active routes cross this tile, so one blocker covers several lanes.`
                : li.routeCount >= 2
                  ? `The tile touches ${li.routeCount} active routes, but only ${li.onRouteCount} crosses it. On-route tiles block; next-to-route tiles are backup.`
                  : li.onRoute
                    ? 'The tile is on one active enemy route. A ground blocker here stops enemies directly.'
                    : 'The tile is next to one active enemy route, not on it. Use it only when no on-route tile is available or when reach matters.',
              `Durability fit ${fmt(fit)}/100: ${op.name} has ${op.stats.hp} HP and ${op.stats.def} DEF here. The heaviest enemy passing here has ${fmt(li.pressure, 0)} weighted ATK.`,
              coveredMix ? `Main enemy mix on these routes: ${coveredMix}.` : '',
              `AFK signal: ${op.afk?.label}. ${op.afk?.reason || ''}`.trim(),
              li.adjacent && !li.onRoute ? 'Caution: enemies walk past this tile unless it is on their path. Treat adjacent-only tiles as a fallback.' : '',
            ]),
            metrics: {
              raw: round2(li.raw), on: round2(li.on), adj: round2(li.adj), routeCount: li.routeCount, onRouteCount: li.onRouteCount,
              onRoute: li.onRoute, fit, pressure: round1(li.pressure), value: li.value, enemyMix: coveredMix,
            },
            rank: i + 1, extra: { value: li.value },
          });
          filled.push(p);
          occupied.add(li.idx);
        }
        if (ctx.laneCandidates[0].raw <= 0) warnings.push('No enemy route passes on or next to a ground tile. Lane scores use the least-bad ground tiles.');
      } else {
        const opsSorted = [...ranks.lane].sort((a, b) => laneStrength(b.op) - laneStrength(a.op) || (a.op.stats.dp || 0) - (b.op.stats.dp || 0));
        for (let i = 0; i < opsSorted.length; i++) {
          if (i >= ctx.laneCandidates.length) {
            warnings.push(`${opsSorted[i].op.name} was not placed: there are fewer ground tiles than ground blockers.`);
            continue;
          }
          const { op, rangeId } = opsSorted[i];
          const li = ctx.laneCandidates[i];
          const traffic = li.traffic;
          const fit = durabilityFit(op, li.pressure);
          const score = 0.65 * traffic + 0.20 * li.choke + 0.15 * fit;
          const set = rangeTileIndices(op, ranges, rangeId, li.idx, ctx.w, ctx.h);
          const rank = i + 1;
          let trafficReason;
          if (rank === 1) trafficReason = `${op.name} is the strongest ground blocker in this roster (durability, block ${op.block}${op.className === 'Vanguard' ? ', and DP generation' : ''}), so it gets the highest-value tile.`;
          else trafficReason = `${op.name} is lane choice #${rank}, so it takes the next-best tile. Lower-value tiles go to lower-durability holders.`;
          const p = scorePlacement({
            role: 'lane', op, idx: li.idx, ctx, rangeId, rangeSet: set, score,
            breakdown: [
              { key: 'traffic', label: 'Weighted enemy traffic', value: traffic, weight: 0.65 },
              { key: 'choke', label: 'Chokepoint value', value: li.choke, weight: 0.20 },
              { key: 'fit', label: 'Durability fit', value: fit, weight: 0.15 },
            ],
            short: `Covers ${fmt(li.raw, 1)} weighted passes${li.routeCount >= 2 ? ` where ${li.routeCount} routes meet` : ' on the enemy route'}.`,
            why: makeWhy([
              trafficReason,
              `On-route traffic: ${fmt(li.on, 1)} weighted passes. Next-to-route traffic: ${fmt(li.adj, 1)}. Total ${fmt(li.raw, 1)}.`,
              li.onRouteCount >= 2
                ? `${li.onRouteCount} active routes cross this tile, so one blocker covers several lanes.`
                : li.onRoute
                  ? 'The tile is on one active enemy route. A ground blocker here stops enemies directly.'
                  : 'The tile is next to an active enemy route, not on it. This is a fallback placement.',
              `Durability fit ${fmt(fit)}/100: ${op.stats.hp} HP and ${op.stats.def} DEF against the heaviest weighted enemy ATK here (${fmt(li.pressure, 0)}).`,
              `AFK signal: ${op.afk?.label}. ${op.afk?.reason || ''}`.trim(),
            ]),
            metrics: {
              raw: round2(li.raw), on: round2(li.on), adj: round2(li.adj), routeCount: li.routeCount, onRouteCount: li.onRouteCount,
              onRoute: li.onRoute, fit, pressure: round1(li.pressure), value: li.value,
            },
            rank, extra: { value: li.value },
          });
          filled.push(p);
          occupied.add(li.idx);
        }
      }
      out.lane = filled;
      lanePlaced = single ? filled.filter((p) => p.rank === 1) : filled;
      if (!lanePlaced.length) lanePlaced = [];
    }
  }

  // ----- Healers -----
  const anchors = new Set();
  const healerBase = healerBaseTargets(ctx, lanePlaced);
  if (ranks.healer.length) {
    if (!ctx.highCandidates.length) warnings.push('This stage has no high-ground tile, so no healer placement is suggested.');
    else if (!healerBase.length) warnings.push('No fighter or route-side ground tile is available to cover, so no healer placement is suggested.');
    else {
      const placedHealers = [];
      if (single) {
        const { op, rangeId } = ranks.healer[0];
        let ranked = rankHealerTiles(ctx, op, rangeId, ranges, healerBase, anchors);
        if (!ranked.rows.length) warnings.push('No high-ground tile can cover a fighter or a route-side ground tile.');
        if (ranked.relaxed && ranked.rows.length) warnings.push('Every high-ground tile that covers a fighter is inside ranged enemy reach. The best available tile is shown with a safety penalty.');
        for (let i = 0; i < Math.min(alternatives, ranked.rows.length); i++) {
          const p = healerPlacement(ctx, op, { ...ranked.rows[i], rangeId }, i + 1, enemies);
          p.metrics.relaxed = ranked.relaxed;
          out.healer.push(p);
        }
      } else {
        const healersSorted = [...ranks.healer].sort((a, b) => (b.op.afk?.score || 0) - (a.op.afk?.score || 0) || (a.op.stats.dp || 0) - (b.op.stats.dp || 0));
        const used = new Set();
        for (const i of occupied) used.add(i);
        for (const { op, rangeId } of healersSorted) {
          const ranked = rankHealerTiles(ctx, op, rangeId, ranges, healerBase, anchors, used);
          if (!ranked.rows.length) {
            warnings.push(`${op.name} was not placed: no free high-ground tile covers a target.`);
            continue;
          }
          if (ranked.relaxed) warnings.push(`For ${op.name}, every covering high-ground tile is inside ranged enemy reach. The best available tile carries a safety penalty.`);
          const row = ranked.rows[0];
          const p = healerPlacement(ctx, op, { ...row, rangeId }, placedHealers.length + 1, enemies);
          p.metrics.relaxed = ranked.relaxed;
          out.healer.push(p);
          placedHealers.push(p);
          used.add(row.idx);
          occupied.add(row.idx);
          for (const t of row.coveredTargets) anchors.add(t.idx);
        }
      }
    }
  }

  // ----- Ranged damage -----
  if (ranks.dps.length) {
    if (!ctx.highCandidates.length) warnings.push('This stage has no high-ground tile, so no ranged damage placement is suggested.');
    else {
      const placedDps = [];
      const used = new Set();
      if (single) {
        const { op, rangeId } = ranks.dps[0];
        const ranked = rankDpsTiles(ctx, op, rangeId, ranges, used);
        if (!ranked.rows.length) warnings.push('No high-ground tile can reach any enemy route.');
        if (ranked.relaxed && ranked.rows.length) warnings.push('Every high-ground tile that reaches the enemy route is inside ranged enemy reach. The best available tile is shown with a 15% safety penalty.');
        for (let i = 0; i < Math.min(alternatives, ranked.rows.length); i++) {
          const p = dpsPlacement(ctx, op, ranked, { ...ranked.rows[i], rangeId }, i + 1, enemies);
          p.metrics.relaxed = ranked.relaxed;
          out.dps.push(p);
        }
      } else {
        const dpsSorted = [...ranks.dps].sort((a, b) => dpsStrength(b.op) - dpsStrength(a.op));
        for (const i of occupied) used.add(i);
        for (const { op, rangeId } of dpsSorted) {
          const ranked = rankDpsTiles(ctx, op, rangeId, ranges, used);
          if (!ranked.rows.length) {
            warnings.push(`${op.name} was not placed: no free high-ground tile reaches the enemy route.`);
            continue;
          }
          if (ranked.relaxed) warnings.push(`For ${op.name}, every high-ground tile that reaches the route is inside ranged enemy reach. The best available tile carries a 15% penalty.`);
          const row = ranked.rows[0];
          const p = dpsPlacement(ctx, op, ranked, { ...row, rangeId }, placedDps.length + 1, enemies);
          p.metrics.relaxed = ranked.relaxed;
          out.dps.push(p);
          placedDps.push(p);
          used.add(row.idx);
          occupied.add(row.idx);
        }
      }
    }
  }

  for (const role of ['lane', 'healer', 'dps']) out[role].sort((a, b) => a.rank - b.rank);

  // ----- Coverage links -----
  // In single-operator mode only the #1 tile of each role drives coverage and the
  // deploy order. In roster mode every placed operator is part of the plan.
  const allPlaced = [...out.lane, ...out.healer, ...out.dps];
  const primary = single ? allPlaced.filter((p) => p.rank === 1) : allPlaced;
  for (const role of ['lane', 'healer', 'dps']) {
    for (const p of out[role]) {
      const coveredBy = [];
      for (const q of primary) {
        if (q.id === p.id) continue;
        if ((q.role === 'healer' || q.role === 'dps') && q.rangeSet?.has(p.idx)) {
          coveredBy.push({ role: q.role, opId: q.opId, opName: q.opName, tile: q.tile, score: q.score, kind: q.role === 'healer' ? 'heal' : 'fire' });
        }
      }
      p.coveredBy = coveredBy;
      const covers = [];
      for (const q of primary) {
        if (q.id === p.id) continue;
        if (p.rangeSet?.has(q.idx)) {
          covers.push({ role: q.role, opId: q.opId, opName: q.opName, tile: q.tile, score: q.score, kind: p.role === 'healer' ? 'heal' : p.role === 'dps' ? 'fire' : 'near' });
        }
      }
      p.covers = covers;
      const healers = coveredBy.filter((x) => x.role === 'healer');
      const fires = coveredBy.filter((x) => x.role === 'dps');
      if (p.role === 'lane') {
        p.coverSummary = coveredBy.length
          ? `Covered by ${healers.length} healer${healers.length === 1 ? '' : 's'}${healers.length ? ` (${healers.map((x) => x.opName).join(', ')})` : ''}${fires.length ? ` and ${fires.length} ranged unit${fires.length === 1 ? '' : 's'} (${fires.map((x) => x.opName).join(', ')})` : ''}.`
          : 'No other suggested operator covers this tile.';
      } else if (p.role === 'healer') {
        const targets = p.metrics.targetTiles || [];
        const fighterNames = targets.filter((t) => t.opId).map((t) => primary.find((q) => q.opId === t.opId)?.opName).filter(Boolean);
        p.coverSummary = fighterNames.length
          ? `Heals ${fighterNames.join(', ')}.${healers.length ? ` Also covered by ${healers.map((x) => x.opName).join(', ')}.` : ''}`
          : `Heals route-side ground tiles.${healers.length ? ` Also covered by ${healers.map((x) => x.opName).join(', ')}.` : ''}`;
      } else {
        const fighterNames = covers.filter((x) => x.role === 'lane').map((x) => x.opName);
        p.coverSummary = `${fighterNames.length ? `Covers ground blocker${fighterNames.length === 1 ? '' : 's'} ${fighterNames.join(', ')}.` : 'Covers enemy travel.'}${healers.length ? ` Healed by ${healers.map((x) => x.opName).join(', ')}.` : ' Not covered by a suggested healer.'}`;
      }
    }
  }

  // ----- Deploy order -----
  const deployOrder = buildDeployOrder(ctx, primary);
  const bait = deployOrder.find((s) => s.isBait) || null;

  return {
    stageId: stage.id, single, groups: out, deployOrder, bait, warnings,
    context: { w: ctx.w, h: ctx.h },
    limitsUsed: { lane: out.lane.filter((p) => p.rank === 1).length, healer: out.healer.filter((p) => p.rank === 1).length, dps: out.dps.filter((p) => p.rank === 1).length },
  };
}

function rolePriority(op, role) {
  // Placement objects carry the class label in `profession` (for example 'Vanguard').
  if (role === 'lane') return op.profession === 'Vanguard' || op.profession === 'PIONEER' ? 0 : 1;
  if (role === 'healer') return 2;
  return 3;
}

function buildDeployOrder(ctx, primary) {
  if (!primary.length) return [];
  const { w } = ctx;
  const details = primary.map((p) => {
    const fire = ctx.underFire[p.idx] || 0;
    const fireEvents = ctx.fireEvents[p.idx] || 0;
    const fireDist = Number.isFinite(ctx.fireMinDist[p.idx]) ? ctx.fireMinDist[p.idx] : 99;
    const laneRaw = ctx.lane[p.idx]?.raw || 0;
    const spawnDist = ctx.spawnDistance(p.idx);
    const pathDist = ctx.pathCheb(p.idx);
    return { p, fire, fireEvents, fireDist, laneRaw, spawnDist, pathDist };
  });

  // Bait: prefer a non-healer. Enemy ranged attacks tend to aim at the last
  // deployed operator in reach. Fire has first say, then distance to the firing
  // route; without ranged enemies, the ground blocker closest to the route goes last.
  const nonHealers = details.filter((d) => d.p.role !== 'healer');
  const nonVanguard = nonHealers.filter((d) => !(d.p.role === 'lane' && d.p.profession === 'Vanguard'));
  // Keep Vanguards in the opening slots when some other non-healer can take the
  // bait slot. If the roster only has Vanguards as non-healers, one of them may be last.
  const pool = nonVanguard.length ? nonVanguard : (nonHealers.length ? nonHealers : details);
  const ranked = [...pool].sort((a, b) => {
    const af = a.fire > 0 ? 1 : 0, bf = b.fire > 0 ? 1 : 0;
    if (af !== bf) return bf - af;
    if (a.fire > 0 && Math.abs(a.fire - b.fire) > 1e-9) return b.fire - a.fire;
    if (a.fireDist !== b.fireDist) return a.fireDist - b.fireDist;
    if (a.fire > 0) {
      if (a.laneRaw !== b.laneRaw) return b.laneRaw - a.laneRaw;
    }
    if (a.laneRaw !== b.laneRaw) return b.laneRaw - a.laneRaw;
    // Equal traffic: the higher-scoring (more valuable) tile is the contact point.
    if (a.p.score !== b.p.score) return b.p.score - a.p.score;
    if (a.spawnDist !== b.spawnDist) return a.spawnDist - b.spawnDist;
    return a.p.id.localeCompare(b.p.id);
  });
  const last = ranked[0];

  const rest = details.filter((d) => d !== last).sort((a, b) => {
    const pa = rolePriority(a.p, a.p.role), pb = rolePriority(b.p, b.p.role);
    if (pa !== pb) return pa - pb;
    const da = costOf(ctx, a.p), db = costOf(ctx, b.p);
    if (da !== db) return da - db;
    if (a.spawnDist !== b.spawnDist) return a.spawnDist - b.spawnDist;
    return a.p.id.localeCompare(b.p.id);
  });

  const steps = [];
  const makeStep = (d, n, isBait, reason) => {
    const { p } = d;
    const op = p.metrics?.op || null;
    steps.push({
      n, opId: p.opId, opName: p.opName, role: p.role, tile: p.tile, idx: p.idx, placementId: p.id,
      cost: costOf(ctx, p), afkLabel: p.afkLabel, isBait,
      reason, short: isBait ? (d.fire > 0 ? 'Bait: takes enemy ranged fire' : 'Last: takes first contact') : `Deploy ${ROLE_INFO[p.role].short.toLowerCase()} step`,
      fire: d.fire > 0 ? round1(d.fire) : 0, fireEvents: d.fireEvents, fireDist: round1(Math.min(99, d.fireDist)),
      spawnDist: d.spawnDist, pathDist: round1(Math.min(99, d.pathDist)),
    });
  };

  rest.forEach((d, i) => {
    const p = d.p;
    const isPioneer = p.role === 'lane' && p.profession === 'Vanguard';
    const afkNote = p.afkLabel === 'Needs taps'
      ? 'This one needs a skill tap; time it when the enemies arrive.'
      : p.afkLabel === 'Auto skill' ? 'Skill auto-triggers. No taps needed.' : p.afkLabel === 'Fully passive' ? 'Fully passive kit. No taps needed.' : '';
    let reason;
    if (isPioneer) {
      reason = `Deploy first. ${p.opName} is a Vanguard and generates DP, so this ${costOf(ctx, p)}-DP unit unlocks the rest of the team sooner. ${afkNote}`.trim();
    } else if (p.role === 'lane') {
      const li = ctx.lane[p.idx];
      reason = p.rank === 1
        ? `High-value ground blocker. ${p.opName} takes the main lane at (${p.tile.r}, ${p.tile.c}) with ${fmt(li.raw, 1)} weighted passes. ${afkNote}`.trim()
        : `Ground blocker #${p.rank}. A lower-traffic tile at (${p.tile.r}, ${p.tile.c}) with ${fmt(li.raw, 1)} weighted passes. ${afkNote}`.trim();
    } else if (p.role === 'healer') {
      reason = `Deploy after at least one ground blocker, so the healer has someone to keep alive from the start. ${p.metrics?.safe ? 'This tile stays out of enemy reach.' : 'Warning: this tile is in enemy reach.'}`;
    } else {
      reason = `Deploy after the lane and healer are set. ${afkNote || 'Ranged damage is safe to add once the front line holds.'}`;
    }
    makeStep(d, i + 1, false, reason);
  });

  const lastCopy = { ...last };
  let baitReason;
  if (details.length === 1) {
    baitReason = `Only one operator in this plan. This is the last slot, so enemy ranged attacks aim here. ${last.fire > 0 ? `${last.fireEvents} ranged spawn(s) can reach this tile.` : 'No ranged enemy reaches this tile; it takes first contact instead.'}`;
  } else if (last.fire > 0) {
    const names = enemyMixText(ctx.fireByEnemy[last.p.idx], null, 2);
    baitReason = `Place last so enemy ranged attacks aim here. ${last.p.opName} at (${last.p.tile.r}, ${last.p.tile.c}) has the most enemy fire among non-healers (${last.fireEvents} ranged spawn(s)), and its tile is about ${fmt(last.fireDist, 1)} tiles from the nearest enemy firing path.`;
  } else if (last.p.role === 'lane') {
    baitReason = `No ranged enemy can hit your operators on this stage. The last slot goes to ${last.p.opName}, the ground blocker closest to the enemy route (${fmt(last.pathDist, 0)} tile(s) away). It takes first contact, so put it down last.`;
  } else {
    baitReason = `No ranged enemy can hit your back line and no ground blocker is in this plan. ${last.p.opName} is last because its tile is closest to the enemy route (${fmt(last.pathDist, 0)} tile(s) away).`;
  }
  makeStep(lastCopy, steps.length + 1, true, baitReason);
  return steps;
}

function costOf(ctx, placement) {
  if (placement.cost != null) return placement.cost;
  // Cost is attached by the app from the operator table; fall back to 0.
  return 0;
}

// Attach deploy cost in one place, since placement objects do not carry full operator data.
export function attachDeployCosts(plan, opMap) {
  for (const role of ['lane', 'healer', 'dps']) {
    for (const p of plan.groups[role]) p.cost = opMap[p.opId]?.stats?.dp || 0;
  }
  for (const step of plan.deployOrder) step.cost = opMap[step.opId]?.stats?.dp || 0;
  // Rewrite step reasons that mention DP now that the cost is known (the first
  // pass uses 0 because cost is not part of a placement object).
  for (const step of plan.deployOrder) {
    if (step.role === 'lane' && step.cost) {
      step.reason = step.reason.replace(/this 0-DP unit/, `this ${step.cost}-DP unit`).replace(/this 0-DP unit/, `this ${step.cost}-DP unit`);
    }
  }
  return plan;
}
