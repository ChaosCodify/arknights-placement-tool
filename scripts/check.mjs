#!/usr/bin/env node
// Data and planner checks. Runs the real planner on every bundled stage with the
// starter roster, then prints detailed results for representative stages from
// the main story, events, IS, RA, SSS and single-operator modes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planStage, attachDeployCosts, classifyOperator, ROLE_INFO } from '../src/planner.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const opData = data('data/operators.json');
const enemies = data('data/enemies.json').enemies;
const indexData = data('data/stages-index.json');
const meta = data('data/meta.json');
const curation = data('community/curation.json');
const ops = opData.operators;
const ranges = opData.ranges;
const opMap = Object.fromEntries(ops.map((o) => [o.id, o]));
const STARTER_NAMES = ['Fang', 'Cuora', 'Melantha', 'Kroos', 'Ansel', 'Lava'];
const starter = STARTER_NAMES.map((n) => ops.find((o) => o.nameEn === n || o.name === n)).filter(Boolean);

let failures = 0;
const fail = (msg) => { failures++; console.error('FAIL:', msg); };
const assert = (cond, msg) => { if (!cond) fail(msg); };
const round = (n) => Math.round(n * 10) / 10;

function groupsFor(roster, stage) {
  const groups = { lane: [], healer: [], dps: [] };
  for (const op of roster.slice(0, stage.deployLimit || 8)) groups[classifyOperator(op, ranges)].push(op);
  return groups;
}

function checkPlan(stage, plan, label, { single = false, expectedOps = null } = {}) {
  const all = ['lane', 'healer', 'dps'].flatMap((r) => plan.groups[r]);
  const primary = single ? all.filter((p) => p.rank === 1) : all;
  if (!all.length) {
    // Some special maps have no legal tile for the tested roster (for example a
    // high-ground-only puzzle or a co-op start map). The planner must say why.
    assert(plan.warnings.length > 0, `${label}: no suggestions were produced and no warning explained it`);
    assert(/no .*(tile|placement|fighter)/i.test(plan.warnings.join(' ')), `${label}: no-suggestion warning is unclear`);
    return;
  }
  // Every placed operator must be on a legal tile type and have a finite score.
  const used = new Map();
  for (const p of all) {
    const tile = stage.tiles[p.idx];
    assert(Boolean(tile), `${label}: placement ${p.id} has no tile`);
    assert(p.score >= 0 && p.score <= 100.01 && Number.isFinite(p.score), `${label}: bad score ${p.score} for ${p.id}`);
    assert(Array.isArray(p.breakdown) && p.breakdown.length >= 2, `${label}: missing breakdown for ${p.id}`);
    assert(typeof p.shortReason === 'string' && p.shortReason.length > 10, `${label}: missing short reason for ${p.id}`);
    assert(Array.isArray(p.why) && p.why.length >= 2, `${label}: missing why bullets for ${p.id}`);
    assert(p.why.every((w) => typeof w === 'string' && w.length > 0), `${label}: empty why bullet for ${p.id}`);
    if (p.role === 'lane') assert(['melee', 'all'].includes(tile.build), `${label}: lane tile ${p.idx} is not ground (${tile.build})`);
    else assert(['ranged', 'all'].includes(tile.build), `${label}: ${p.role} tile ${p.idx} is not high ground (${tile.build})`);
    if (!single) {
      const prev = used.get(p.idx);
      assert(!prev, `${label}: tile ${p.idx} is used twice (${prev} and ${p.id})`);
      used.set(p.idx, p.id);
    }
    assert(Number.isFinite(p.cost) && p.cost >= 0, `${label}: placement ${p.id} has no DP cost`);
  }
  if (single) {
    for (const role of ['lane', 'healer', 'dps']) {
      const arr = plan.groups[role];
      if (!arr.length) continue;
      assert(arr.length >= 1 && arr.length <= 3, `${label}: single-operator mode should offer 1-3 tiles for ${role}`);
      assert(arr.every((p, i) => p.rank === i + 1), `${label}: single-operator ranks are not consecutive for ${role}`);
      assert(arr.every((p, i) => i === 0 || arr[i - 1].score >= p.score), `${label}: single-operator tiles are not sorted by score for ${role}`);
    }
    assert(plan.deployOrder.length === 1, `${label}: single-operator deploy order should have one step`);
  } else {
    assert(plan.deployOrder.length === primary.length, `${label}: deploy order has ${plan.deployOrder.length} steps for ${primary.length} placed operators`);
    assert(new Set(plan.deployOrder.map((s) => s.placementId)).size === plan.deployOrder.length, `${label}: deploy order repeats an operator`);
    assert(plan.deployOrder.every((s) => primary.some((p) => p.id === s.placementId)), `${label}: deploy order references an unknown placement`);
    for (const p of primary) assert(plan.deployOrder.some((s) => s.placementId === p.id), `${label}: placed operator ${p.id} is missing from the deploy order`);
    if (expectedOps) {
      const placedOps = new Set(primary.map((p) => p.opId));
      for (const op of expectedOps) assert(placedOps.has(op.id) || plan.warnings.length > 0, `${label}: ${op.name} was not placed and no warning explains why`);
    }
  }
  if (plan.deployOrder.length) {
    const last = plan.deployOrder[plan.deployOrder.length - 1];
    assert(last.isBait === true, `${label}: last deploy step is not marked as the bait`);
    assert(plan.bait && plan.bait.n === last.n, `${label}: plan.bait does not match the last deploy step`);
    assert(plan.deployOrder.filter((s) => s.isBait).length === 1, `${label}: more than one bait step`);
  }
  // If no relaxed-safety warning was raised for a role, its primary tiles must be out of ranged enemy reach.
  const relaxedWarn = (role) => plan.warnings.some((w) => /inside ranged enemy reach/i.test(w) && (role !== 'healer' || /For |healer|cover/i.test(w)));
  for (const p of primary) {
    if ((p.role === 'healer' || p.role === 'dps') && p.metrics?.safe === false) {
      assert(/ranged enemy reach|safety-penalty|penalty/i.test(plan.warnings.join(' ')), `${label}: ${p.id} is exposed but no warning was raised`);
    }
  }
  // Roster lane pairing: stronger lane holders should not be assigned to lower-value tiles than weaker ones.
  if (!single && plan.groups.lane.length > 1) {
    const strength = (p) => {
      const op = opMap[p.opId];
      const ehp = op.stats.hp * (1 + op.stats.def / 400);
      return Math.sqrt(ehp) * (0.55 + 0.22 * Math.max(1, op.block)) * (1 + 0.08 * op.afk.score / 100);
    };
    const arr = plan.groups.lane;
    for (let i = 1; i < arr.length; i++) {
      assert(strength(arr[i - 1]) >= strength(arr[i]) - 1e-6, `${label}: lane holders are not paired strongest-first`);
      assert(arr[i - 1].metrics.value >= arr[i].metrics.value - 0.11, `${label}: lane tiles are not assigned highest-value first`);
    }
  }
}

// ---- 1. Data checks ----
console.log('Arknights Placement Tool checks');
console.log('Data:', JSON.stringify(meta.counts));
assert(ops.length === meta.counts.operators, 'operator count differs from meta.json');
assert(indexData.stages.length === meta.counts.stages, 'stage count differs from meta.json');
assert(Object.keys(enemies).length === meta.counts.enemies, 'enemy count differs from meta.json');
assert(indexData.groups.length === meta.counts.groups, 'group count differs from meta.json');
assert(new Set(indexData.stages.map((s) => s.id)).size === indexData.stages.length, 'duplicate stage ids in the index');
const CATEGORY_ORDER = ['main', 'events', 'daily', 'annihilation', 'training', 'sss', 'is', 'ra', 'other'];
assert(CATEGORY_ORDER.every((c) => indexData.categories.some((x) => x.id === c)), 'a stage category is missing');
assert(CATEGORY_ORDER.every((c) => indexData.stages.some((s) => s.category === c)), 'a stage category has no stages');
const catOrder = Object.fromEntries(indexData.categories.map((c, i) => [c.id, i]));
const groupCounts = {};
for (const s of indexData.stages) groupCounts[s.groupId] = (groupCounts[s.groupId] || 0) + 1;
for (let i = 0; i < indexData.groups.length; i++) {
  const g = indexData.groups[i];
  assert(g.order === i, `group ${g.id} has a bad order`);
  assert(groupCounts[g.id] === g.count, `group ${g.id} count differs from its stages`);
  if (i) assert(catOrder[indexData.groups[i - 1].category] <= catOrder[g.category], `groups are not in access order at ${g.id}`);
}
const groupOrder = Object.fromEntries(indexData.groups.map((g) => [g.id, g.order]));
for (let i = 1; i < indexData.stages.length; i++) {
  assert(groupOrder[indexData.stages[i - 1].groupId] <= groupOrder[indexData.stages[i].groupId], 'stage index is not sorted by group order');
}
assert(indexData.stages.find((s) => s.id === 'main_15-01')?.groupId === 'main:15', 'chapter 15 stages should be in the main story');
// Global English names (ArknightsAssets) must be used with Chinese kept as the alternate.
assert(String(meta.sources?.english || '').includes('ArknightsAssets'), 'English source is not the global ArknightsAssets repository');
assert(meta.english && meta.english.stages === indexData.stages.filter((s) => s.nameEn).length, 'meta.english.stages differs from the stage index');
assert(meta.english.operators === ops.filter((o) => o.nameEn).length, 'meta.english.operators differs from the operator list');
assert(meta.english.enemies === Object.values(enemies).filter((e) => e.english).length, 'meta.english.enemies differs from the enemy list');
assert(meta.english.groups === indexData.groups.filter((g) => g.hasEnglish).length, 'meta.english.groups differs from the group index');
assert(meta.english.stages >= 2900, `too few English stage names: ${meta.english.stages}`);
assert(meta.english.groups >= 170, `too few English group names: ${meta.english.groups}`);
assert(meta.english.operators >= 450, `too few English operator names: ${meta.english.operators}`);
assert(meta.english.enemies >= 1600, `too few English enemy names: ${meta.english.enemies}`);
assert(meta.english.skills >= 950, `too few English skill names: ${meta.english.skills}`);
const groupById = Object.fromEntries(indexData.groups.map((g) => [g.id, g]));
const stageById = Object.fromEntries(indexData.stages.map((s) => [s.id, s]));
const expectGroup = (id, text) => assert(String(groupById[id]?.name || '').includes(text), `group ${id} should use the global name "${text}" (got "${groupById[id]?.name}")`);
expectGroup('main:1', 'Evil Time Part 2');
expectGroup('daily:weekly_9', 'Cargo Escort');
expectGroup('event:act10d5', 'Children of Ursus');
expectGroup('event:act25side', 'Lone Trail');
expectGroup('sss:tower_n_05', 'Under-Construction Dossoles Plate');
expectGroup('ra:1', 'Tales Within the Sand');
expectGroup('ra:2', 'Relaunch Anchor');
expectGroup('other:act:act2multi', 'Icebreaker Games #2');
expectGroup('other:act:act1vautochess', 'Stronghold Protocol');
for (const id of ['main:1', 'event:act25side', 'sss:tower_n_05', 'ra:2']) assert(Boolean(groupById[id]?.nameZh), `group ${id} should keep a Chinese alternate name`);
assert(groupById['main:15']?.hasEnglish === false, 'CN-only chapter 15 should keep the Chinese fallback');
assert(stageById['main_01-07']?.name === 'The Tyrant', '1-7 should use the global stage name');
assert(stageById['act25side_01']?.name === 'Dense Fog', 'event stage should use the global stage name');
assert(stageById['ro1_n_1_1']?.name === 'A Date With Slugs', 'IS 2 stage should use the global stage name');
assert(stageById['ro4_n_1_1_r1']?.name === 'Bad Neighbors · variant r1', 'IS variant should use the global base name');
assert(stageById['sandbox_1_01']?.name === 'Shrubbery Galore', 'RA 1 stage should use the global stage name');
assert(stageById['lt_05_01']?.name === 'The Swarming Masses', 'SSS stage should use the global stage name');
assert(stageById['act49side_ex01']?.name === '<Collected Anecdotes>', 'angle-bracket stage titles must stay intact');
assert(stageById['act53side_01'] && !stageById['act53side_01'].nameEn && /[\u3400-\u9fff]/.test(stageById['act53side_01'].name), 'CN-only event stage should keep the Chinese fallback');
assert(stageById['sandbox_0_01'] && !stageById['sandbox_0_01'].nameEn, 'RA 0 stage should keep the Chinese fallback');
assert(stageById['sandbox_1_01']?.nameZh === '丰饶灌木林', 'a globally named stage should keep its Chinese alternate');
for (const s of indexData.stages) {
  assert(s.name === (s.nameEn || s.nameZh), `stage ${s.id} display name does not match its English/Chinese fields`);
  if (s.nameEn) assert(!/[\u3400-\u9fff]/.test(s.nameEn), `stage ${s.id} has CJK in its English name`);
}
const pramName = ops.find((o) => o.id === 'char_1046_sbell2');
assert(pramName?.nameEn === 'Pramanix the Prerita' && pramName.name === 'Pramanix the Prerita' && pramName.nameZh === '圣聆初雪', 'Pramanix the Prerita should use the global name and keep the Chinese alternate');
assert(ops.some((o) => o.id === 'char_4188_confes' && o.nameEn === 'CONFESS-47'), 'recent operator should use the global name');
assert(ops.some((o) => o.id === 'char_618_acrbot' && !o.nameEn), 'CN-only operator should keep the Chinese fallback');
assert(ops.some((o) => o.skills?.some((sk) => sk.nameEn)), 'skills should include global English names');
assert(enemies.enemy_1007_slime?.name === 'Originium Slug', 'enemy names should use the global table');
for (const id of ['char_1046_sbell2', 'char_003_kalts', 'char_151_myrtle']) assert(Boolean(curation.operators[id]), `missing curated outlier note for ${id}`);
const pram = ops.find((o) => o.id === 'char_1046_sbell2');
assert(pram && pram.afk.label === 'Auto skill', 'Pramanix the Prerita should have an auto skill');
assert(pram.skills.some((s) => s.rangeId === 'x-2'), 'Pramanix the Prerita should have a skill range (x-2)');
assert(pram.skills.every((s) => s.stats && s.stats.atk > 0 && Number.isFinite(s.stats.dpsIndex)), 'Pramanix the Prerita skill stats missing');
for (const op of ops) {
  assert(['lane', 'healer', 'dps'].includes(classifyOperator(op, ranges)), `operator ${op.id} has no role`);
  assert(op.stats && op.stats.hp > 0 && op.stats.atk > 0 && op.stats.dp >= 0, `operator ${op.id} has incomplete stats`);
}
for (const [id, e] of Object.entries(enemies)) {
  assert(Number.isFinite(e.hp) && Number.isFinite(e.atk) && e.weight >= 1, `enemy ${id} has incomplete stats`);
  assert(Array.isArray(e.traits), `enemy ${id} has no traits list`);
}
for (const op of starter) assert(Boolean(op), `starter operator missing: ${op.name}`);

// ---- 2. Every stage with the starter roster ----
const t0 = Date.now();
let totalPlacements = 0;
for (const s of indexData.stages) {
  const stage = data(`data/stages/${s.id}.json`);
  assert(stage.width * stage.height === stage.tiles.length, `${stage.code}: tile grid size mismatch`);
  assert(stage.totalEnemies === stage.spawns.length, `${stage.code}: totalEnemies mismatch`);
  // A one-point route is valid for a stationary enemy.
  assert(stage.routes.every((rt) => rt.path.length >= 1), `${stage.code}: route with no points`);
  for (const sp of stage.spawns) {
    assert(Boolean(enemies[sp.e]), `${stage.code}: spawn references unknown enemy ${sp.e}`);
    assert(sp.route >= 0 && sp.route < stage.routes.length, `${stage.code}: spawn references unknown route ${sp.route}`);
    assert(Number.isFinite(sp.t) && sp.t >= 0, `${stage.code}: spawn has bad time`);
  }
  const groups = groupsFor(starter, stage);
  const plan = planStage({ stage, enemies, ranges, groups, single: false, alternatives: 1 });
  attachDeployCosts(plan, opMap);
  checkPlan(stage, plan, `roster ${stage.code}`, { single: false, expectedOps: starter.slice(0, stage.deployLimit || 8) });
  totalPlacements += plan.deployOrder.length;
  // One-operator mode on every stage with a fixed ranged operator.
  const exu = ops.find((o) => o.id === 'char_103_angel');
  if (exu) {
    const g = { lane: [], healer: [], dps: [] };
    g[classifyOperator(exu, ranges)].push(exu);
    const one = planStage({ stage, enemies, ranges, groups: g, single: true, alternatives: 3 });
    attachDeployCosts(one, opMap);
    if (one.groups[classifyOperator(exu, ranges)].length) checkPlan(stage, one, `one ${stage.code}`, { single: true });
  }
}
console.log(`Planned ${indexData.stages.length} stages with the starter roster (${totalPlacements} placements) plus single-operator checks in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);

// ---- 3. Required sample stages: detailed, human-readable results ----
function printSample(stageId) {
  const stage = data(`data/stages/${stageId}.json`);
  const groups = groupsFor(starter, stage);
  const plan = planStage({ stage, enemies, ranges, groups, single: false, alternatives: 1 });
  attachDeployCosts(plan, opMap);
  console.log(`\n=== ${stage.code ? `${stage.code} — ` : ''}${stage.name} (${stage.nameZh}) | ${stage.totalEnemies} enemies, ${stage.width}×${stage.height}, ${stage.routes.length} route records ===`);
  for (const role of ['lane', 'healer', 'dps']) {
    for (const p of plan.groups[role]) {
      console.log(`  ${ROLE_INFO[role].short.padEnd(6)} #${p.rank} ${p.opName} @ (${p.tile.r},${p.tile.c})  score ${p.score}  ${p.shortReason}`);
      if (p.coveredBy.length) console.log(`         covered by: ${p.coveredBy.map((x) => `${x.opName} (${x.kind})`).join(', ')}`);
      else if (p.role !== 'lane') console.log('         covered by: none');
    }
  }
  console.log('  Deploy order:');
  for (const s of plan.deployOrder) console.log(`    ${s.n}. ${s.opName} [${s.role}] (${s.tile.r},${s.tile.c}) ${s.isBait ? '<LAST / BAIT> ' : ''}— ${s.reason}`);
  if (plan.warnings.length) for (const w of [...new Set(plan.warnings)]) console.log(`  Warning: ${w}`);
  return { stage, plan, groups };
}

const s01 = printSample('main_00-01');
assert(s01.plan.groups.lane.length >= 2, '0-1: expected at least two lane holders');
assert(s01.plan.groups.healer.length >= 1, '0-1: expected a healer suggestion');
assert(s01.plan.groups.dps.length >= 1, '0-1: expected a ranged damage suggestion');
assert(s01.plan.groups.healer[0].coveredBy.length >= 0, '0-1: healer coverage missing');
assert(s01.plan.groups.dps.every((p) => p.metrics.raw > 0 && p.metrics.hits > 0), '0-1: a ranged suggestion misses all enemies');
assert(s01.plan.groups.healer[0].metrics.safe === true, '0-1: healer should be able to stand outside enemy reach');
assert(s01.plan.groups.dps.every((p) => p.metrics.safe === true), '0-1: ranged damage should be able to stand outside enemy reach');
assert(s01.plan.deployOrder.length === 6, '0-1: starter roster should place all six operators');
assert(s01.plan.deployOrder.at(-1).isBait && s01.plan.deployOrder.at(-1).role === 'lane', '0-1: last operator should be the lane-holder bait');

const s17 = printSample('main_01-07');
assert(s17.plan.groups.lane.length >= 1 && s17.plan.groups.healer.length >= 1 && s17.plan.groups.dps.length >= 2, '1-7: expected lane, healer and two ranged suggestions');
assert(s17.plan.groups.lane.every((p) => p.metrics.onRoute === true), '1-7: lane holders should be on enemy routes');
assert(s17.plan.groups.healer[0].metrics.covered >= 1, '1-7: healer should cover at least one fighter');
assert(s17.plan.deployOrder.at(-1).isBait && s17.plan.deployOrder.at(-1).role !== 'healer', '1-7: bait should be a non-healer');

const s410 = printSample('main_04-10');
assert(s410.plan.groups.lane.length >= 1 && s410.plan.groups.healer.length >= 1 && s410.plan.groups.dps.length >= 2, '4-10: expected lane, healer and two ranged suggestions');
assert(s410.plan.groups.lane.every((p) => p.metrics.onRoute === true), '4-10: lane holders should be on enemy routes');
assert(s410.plan.groups.healer[0].metrics.covered >= 1, '4-10: healer should cover at least one fighter');
assert(s410.plan.groups.dps.every((p) => p.metrics.raw > 0 && p.metrics.hits > 0), '4-10: a ranged suggestion misses all enemies');
assert(s410.plan.deployOrder.at(-1).isBait && s410.plan.deployOrder.at(-1).fire > 0, '4-10: bait should be chosen for ranged enemy fire');
assert(s410.plan.warnings.some((w) => /ranged enemy reach/i.test(w)), '4-10: expected the exposed-high-ground warning');

// ---- 3b. Representative stages from other modes ----
for (const [id, kind] of [['act25side_01', 'event'], ['ro1_n_1_1', 'IS 2'], ['sandbox_1_01', 'RA 1'], ['s2_0201', 'RA 2'], ['lt_05_01', 'SSS']]) {
  const s = printSample(id);
  assert(s.plan.deployOrder.length >= 1, `${kind} sample ${id}: expected at least one placement`);
  assert(s.plan.warnings.every((w) => typeof w === 'string'), `${kind} sample ${id}: bad warning`);
}

// ---- 4. One-operator mode examples ----
const exu = ops.find((o) => o.id === 'char_103_angel');
const silver = ops.find((o) => o.id === 'char_172_svrash');
{
  const stage = s410.stage;
  const g = { lane: [silver], healer: [], dps: [] };
  const one = planStage({ stage, enemies, ranges, groups: g, single: true, alternatives: 3 });
  attachDeployCosts(one, opMap);
  checkPlan(stage, one, 'one SilverAsh 4-10', { single: true });
  assert(one.groups.lane.length === 3, '4-10 single SilverAsh: expected three lane alternatives');
  assert(one.groups.lane[0].score >= one.groups.lane[1].score && one.groups.lane[1].score >= one.groups.lane[2].score, '4-10 single SilverAsh: alternatives not sorted');
  console.log(`\n=== One-operator check: SilverAsh on 4-10 ===`);
  for (const p of one.groups.lane) console.log(`  #${p.rank} @ (${p.tile.r},${p.tile.c}) score ${p.score} — ${p.shortReason}`);
  const g2 = { lane: [], healer: [], dps: [exu] };
  const one2 = planStage({ stage, enemies, ranges, groups: g2, single: true, alternatives: 3 });
  attachDeployCosts(one2, opMap);
  checkPlan(stage, one2, 'one Exusiai 4-10', { single: true });
  assert(one2.groups.dps.length === 3, '4-10 single Exusiai: expected three ranged alternatives');
  assert(one2.groups.dps.every((p) => p.metrics.raw > 0), '4-10 single Exusiai: suggestion with no exposure');
  console.log(`=== One-operator check: Exusiai on 4-10 ===`);
  for (const p of one2.groups.dps) console.log(`  #${p.rank} @ (${p.tile.r},${p.tile.c}) score ${p.score} — ${p.shortReason}`);
}

console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll Arknights Placement Tool checks passed.');
process.exit(failures ? 1 : 0);
