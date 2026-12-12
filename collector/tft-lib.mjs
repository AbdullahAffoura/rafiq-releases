// Learning from everyone's TFT games: every player in every lobby, not only the winner.
// Turns Riot's TFT match records into one small file of letters and codes per team (comp).
// What leaves this file: no player, no match id, no win rate, no game counts per comp.
import { bare } from '../../src/main/tft-crowd.js';
import { letter } from './lib.mjs';

export const TFT_QUEUES = [1100]; // Ranked TFT
/** "Version 16.24.712.1234 (Dec 10 2026/...)" -> "16.24" */
export const tftPatch = (v) => (/(\d+)\.(\d+)\./.exec(v ?? '') ?? []).slice(1, 3).join('.') || null;
export const emptyTftTally = (patch, set) => ({ format: 1, patch, set, matches: 0, comp: {}, pairs: {} });
const place = (p) => (p.placement >= 1 && p.placement <= 8 ? p.placement : null);
const result = (pl) => (8 - pl) / 7;

/** The unit that carries the team: most items, then the most expensive, then the most stars. */
export function carryOf(units) {
  const l = (units ?? []).filter((u) => u?.character_id).map((u) => ({ id: bare(u.character_id), items: (u.itemNames ?? []).filter(Boolean), rarity: u.rarity ?? 0, star: u.tier ?? 1 }));
  l.sort((a, b) => b.items.length - a.items.length || b.rarity - a.rarity || b.star - a.star || a.id.localeCompare(b.id));
  return l[0] ?? null;
}
/** The trait with the most units on the board (style breaks ties). */
export function mainTrait(traits) {
  const l = (traits ?? []).filter((t) => t?.name && t.style > 0).sort((a, b) => b.num_units - a.num_units || b.style - a.style || a.name.localeCompare(b.name));
  return l[0] ? bare(l[0].name) : null;
}
/** A team's name in the data: "main trait:carry", e.g. "sorcerer:ahri". Boards that never got going have none. */
export function compKey(p) {
  if ((p?.units?.length ?? 0) < 6) return null;
  const c = carryOf(p.units), tr = mainTrait(p.traits);
  return c && tr && c.items.length >= 2 ? `${tr}:${c.id}` : null;
}

const bump = (o, k, r) => { const x = (o[k] ??= [0, 0]); x[0]++; x[1] += r; };
const newComp = () => ({ n: 0, r: 0, units: {}, items: {}, aug: [{}, {}, {}], lv: [{}, {}], gold: [0, 0, 0, 0], few: [0, 0, 0, 0], star3: [0, 0, 0, 0], dup: [0, 0] });

/** Adds one match: all eight players, and how each team finished against every other team in the lobby. */
export function addTftMatch(t, match) {
  const info = match?.info;
  if (!info || !TFT_QUEUES.includes(info.queue_id) || (info.tft_game_type && info.tft_game_type !== 'standard')) return false;
  if (tftPatch(info.game_version) !== t.patch || info.tft_set_number !== t.set) return false;
  const players = (info.participants ?? []).map((p) => ({ p, key: compKey(p), pl: place(p) })).filter((x) => x.key && x.pl);
  if (players.length < 4) return false;
  const count = {};
  for (const x of players) count[x.key] = (count[x.key] ?? 0) + 1;
  for (const { p, key, pl } of players) {
    const r = result(pl), top = pl <= 4 ? 0 : 1, c = (t.comp[key] ??= newComp()), carry = carryOf(p.units);
    c.n++; c.r += r;
    for (const u of new Set(p.units.map((u) => bare(u.character_id)))) c.units[u] = (c.units[u] ?? 0) + 1;
    for (const i of new Set(carry.items.map(bare))) bump(c.items, i, r);
    (p.augments ?? []).slice(0, 3).forEach((a, slot) => { if (a) bump(c.aug[slot], a, r); });
    c.lv[top][p.level] = (c.lv[top][p.level] ?? 0) + 1;
    c.gold[top * 2] += p.gold_left ?? 0; c.gold[top * 2 + 1]++;
    c.few[top * 2] += carry.items.length < 3 ? 1 : 0; c.few[top * 2 + 1]++;
    c.star3[top * 2] += carry.star >= 3 ? 1 : 0; c.star3[top * 2 + 1]++;
    if (count[key] > 1) { c.dup[0]++; c.dup[1] += r; }
  }
  // Every pair of different teams in the same lobby: who finished higher.
  for (const a of players) for (const b of players) {
    if (a.key >= b.key) continue;
    const x = (t.pairs[`${a.key}|${b.key}`] ??= [0, 0]);
    x[0]++; if (a.pl < b.pl) x[1]++;
  }
  t.matches++;
  return true;
}

/** Adds b into a, number by number. */
function addInto(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === 'number') a[k] = (a[k] ?? 0) + v;
    else if (v && typeof v === 'object') addInto((a[k] ??= Array.isArray(v) ? v.map(() => 0) : {}), v);
  }
  return a;
}
const coreOf = (c, share = 0.5) => Object.entries(c.units).filter(([, n]) => n / c.n >= share).sort((a, b) => b[1] - a[1]).map(([u]) => u);
const jaccard = (a, b) => { const A = new Set(a), B = new Set(b); let s = 0; for (const x of A) if (B.has(x)) s++; return s / (A.size + B.size - s || 1); };

/** Two names for one team (another trait counted first, the same units) become one. Returns key -> kept key. */
export function mergeKeys(comps, min = 30) {
  const keys = Object.keys(comps).filter((k) => comps[k].n >= min).sort((a, b) => comps[b].n - comps[a].n);
  const kept = [], to = {};
  for (const k of keys) {
    const core = coreOf(comps[k]), same = kept.find((x) => x.carry === k.split(':')[1] && jaccard(x.core, core) >= 0.7);
    if (same) to[k] = same.key; else { kept.push({ key: k, core, carry: k.split(':')[1] }); to[k] = k; }
  }
  return to;
}

const K = 40, MIN = 20;
/** Letters among rows [id, games, total result], each pulled toward avg as if K average games were added. */
export function lettersOf(rows, avg, min = MIN) {
  const scored = rows.filter((r) => r[1] >= min).map(([id, n, w]) => [id, (w + K * avg) / (n + K)]).sort((a, b) => a[1] - b[1]);
  const out = {};
  // Rank decides the letter, but nothing below the average is called good and nothing above it bad.
  scored.forEach(([id, v], i) => { let L = letter(scored.length > 1 ? i / (scored.length - 1) : 0.5); if ((L === 'S' || L === 'A') && v <= avg) L = 'B'; if (L === 'C' && v >= avg) L = 'B'; (out[L] ??= []).push(id); });
  return out;
}
const median = (hist) => {
  const l = Object.entries(hist).map(([k, n]) => [+k, n]).sort((a, b) => a[0] - b[0]), total = l.reduce((s, x) => s + x[1], 0);
  let seen = 0;
  for (const [k, n] of l) { seen += n; if (seen * 2 >= total) return k; }
  return null;
};
const share = (x, i) => (x[i * 2 + 1] ? x[i * 2] / x[i * 2 + 1] : 0);

/** The file the app downloads. minGames: teams seen fewer times than this are left out. */
export function publishTft(t, minGames = 150) {
  const to = mergeKeys(t.comp), comps = {};
  for (const [k, c] of Object.entries(t.comp)) if (to[k]) addInto((comps[to[k]] ??= newComp()), c);
  const pairs = {};
  for (const [k, v] of Object.entries(t.pairs)) {
    const [a, b] = k.split('|').map((x) => to[x]);
    if (!a || !b || a === b) continue;
    const [x, y, flip] = a < b ? [a, b, false] : [b, a, true], p = (pairs[`${x}|${y}`] ??= [0, 0]);
    p[0] += v[0]; p[1] += flip ? v[0] - v[1] : v[1];
  }
  const keep = Object.keys(comps).filter((k) => comps[k].n >= minGames), avg = Object.fromEntries(keep.map((k) => [k, comps[k].r / comps[k].n]));
  const tiers = lettersOf(keep.map((k) => [k, comps[k].n, comps[k].r]), 0.5, minGames), tierOf = {};
  for (const [L, ks] of Object.entries(tiers)) for (const k of ks) tierOf[k] = L;
  const out = { format: 1, patch: t.patch, set: t.set, matches: t.matches, comps: {} };
  for (const k of keep) {
    const c = comps[k], a = avg[k], [trait, carry] = k.split(':');
    // Above or below the other team in the same lobby, beyond what both teams' strength alone predicts.
    const vs = [];
    for (const o of keep) {
      if (o === k) continue;
      const p = pairs[k < o ? `${k}|${o}` : `${o}|${k}`];
      if (!p || p[0] < 40) continue;
      const above = k < o ? p[1] / p[0] : 1 - p[1] / p[0], expect = Math.min(0.95, Math.max(0.05, 0.5 + (a - avg[o])));
      vs.push([o, above - expect]);
    }
    vs.sort((x, y) => y[1] - x[1]);
    const mistakes = [];
    const goldTop = share(c.gold, 0), goldBot = share(c.gold, 1), lvTop = median(c.lv[0]), lvBot = median(c.lv[1]);
    if (goldBot - goldTop >= 10 && goldBot >= 15) mistakes.push('gold');
    if (lvTop && lvBot && lvBot < lvTop) mistakes.push('level');
    if (share(c.few, 1) - share(c.few, 0) >= 0.15) mistakes.push('items');
    if (share(c.star3, 0) >= 0.4 && share(c.star3, 1) <= share(c.star3, 0) - 0.2) mistakes.push('star');
    if (c.dup[0] >= 30 && c.dup[1] / c.dup[0] < a - 0.06) mistakes.push('contested');
    out.comps[k] = {
      tier: tierOf[k], trait, carry, core: coreOf(c).slice(0, 9),
      items: lettersOf(Object.entries(c.items).map(([i, [n, r]]) => [i, n, r]), a),
      aug: c.aug.map((s) => lettersOf(Object.entries(s).map(([i, [n, r]]) => [i, n, r]), a)),
      level: { top: lvTop, bottom: lvBot },
      good: vs.filter((x) => x[1] >= 0.04).slice(0, 3).map((x) => x[0]),
      bad: vs.filter((x) => x[1] <= -0.04).slice(-3).reverse().map((x) => x[0]),
      mistakes,
    };
  }
  return out;
}
