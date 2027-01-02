// Deployable roadblocks for stages that give them (token cards in the stage data).
// A roadblock is stored as a placement under a synthetic operator id, so it uses the
// same map chips, deploy order, seeds, brief and image as an operator. It is not in
// the squad: the stage gives it, and the count in stage.tokens is the limit.

const PREFIX = 'rb:';

export function isTokenId(id) {
  return typeof id === 'string' && id.startsWith(PREFIX);
}

export function isTokenOp(op) {
  return Boolean(op && op.token);
}

// Register one synthetic operator for each roadblock the stage gives.
// Old token entries are removed first. Returns the new token operators.
export function attachStageTokens(opMap, stage) {
  for (const id of Object.keys(opMap)) {
    if (opMap[id] && opMap[id].token) delete opMap[id];
  }
  const out = [];
  for (const t of stage?.tokens || []) {
    const count = Math.max(0, Math.round(Number(t.count) || 0));
    for (let k = 1; k <= count; k++) {
      const id = `${PREFIX}${t.id}:${k}`;
      const name = t.name || 'Roadblock';
      const op = {
        id, token: true, tokenId: t.id, tokenInstance: k,
        name, nameEn: name, nameZh: name, className: 'Roadblock', subclassName: name,
        position: 'MELEE', rarity: 0, block: 0, heals: false,
        ranges: {}, rangeIds: [], skills: [], description: '',
        stats: { hp: 0, atk: 0, def: 0, res: 0, dp: 5, interval: 0, block: 0, redeploy: 0 },
        afk: { label: 'No skill', score: 100, reason: 'A roadblock has no skill. It only blocks the ground path.' },
        search: name.toLowerCase(),
      };
      opMap[id] = op;
      out.push(op);
    }
  }
  return out;
}

// Placed count for one token type.
export function placedTokenCount(tokenId, placements, opMap) {
  return (placements || []).filter((p) => {
    const op = opMap?.[p.opId];
    return op?.token && op.tokenId === tokenId;
  }).length;
}

// First roadblock of this type that is not on the map yet. Returns null when all are placed.
export function nextFreeTokenId(stage, tokenId, placements, opMap) {
  const t = (stage?.tokens || []).find((x) => x.id === tokenId);
  if (!t) return null;
  const placed = new Set((placements || []).map((p) => p.opId));
  for (let k = 1; k <= (Number(t.count) || 0); k++) {
    const id = `${PREFIX}${tokenId}:${k}`;
    if (opMap?.[id] && !placed.has(id)) return id;
  }
  return null;
}

// Next free roadblock of the same type as a placed/armed token id.
export function nextFreeTokenIdForInstance(op, stage, placements, opMap) {
  return op?.token ? nextFreeTokenId(stage, op.tokenId, placements, opMap) : null;
}

// Roadblock types on this stage with their placed and left counts.
export function tokenSummary(stage, placements, opMap) {
  return (stage?.tokens || []).map((t) => {
    const count = Math.max(0, Math.round(Number(t.count) || 0));
    const placed = Math.min(count, placedTokenCount(t.id, placements, opMap));
    return { id: t.id, name: t.name || 'Roadblock', count, placed, left: count - placed };
  });
}
