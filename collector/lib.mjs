// Learning from everyone's games: turns many Riot match records into letters per champion, for cards and items.
// Runs on GitHub, never in the app. What leaves this file is letters only: no player, no match id, no win rate.

// Arena has run as 1750 and 1740 in late 2026 (neither is in Riot's queue list); older and 16-player Arena used 1700 and 1710.
export const QUEUES = { mayhem: [2400, 3270], arena: [1750, 1740, 1700, 1710] };
export const modeOfQueue = (q) => Object.keys(QUEUES).find((m) => QUEUES[m].includes(q)) ?? null;
// Riot gives these modes new queue numbers now and then, but the mode name stays: KIWI is Mayhem, CHERRY is Arena.
// An ARAM game where players picked cards is Mayhem too, whatever its queue number.
export const modeOfMatch = (info) => ({ KIWI: 'mayhem', CHERRY: 'arena' })[info?.gameMode] ?? modeOfQueue(info?.queueId)
  ?? (info?.gameMode === 'ARAM' && info.participants?.some((p) => p.playerAugment1) ? 'mayhem' : null);
export const patchOf = (gameVersion) => (/^(\d+)\.(\d+)\./.exec(gameVersion ?? '') ?? []).slice(1, 3).join('.') || null;
// Arena items have their own ids (3157 -> 223157). Count them under the normal id.
const base = (id) => (id > 220000 && id < 230000 ? id - 220000 : id);

export const emptyTally = (patch) => ({ format: 1, patch, matches: 0, champ: {}, card: {}, item: {}, cardItem: {}, all: {}, enemy: {}, vs: {}, boots: {} });
const LISTS = ['champ', 'card', 'item', 'cardItem', 'all', 'enemy', 'vs', 'boots'];

/** How well one player did, from 0 to 1. Mayhem: won or not. Arena: place 1 of 8 is 1, place 8 is 0. */
export function result(mode, p) {
  if (mode === 'mayhem') return p.win ? 1 : 0;
  const place = p.placement || p.subteamPlacement;
  return place >= 1 && place <= 8 ? (8 - place) / 7 : null;
}
const bump = (o, k, r) => { const x = (o[k] ??= [0, 0]); x[0]++; x[1] += r; };

/** Adds one match. finished(id) says whether an item is a finished item worth counting, boots(id) whether it is boots. Returns false when skipped. */
export function addMatch(t, match, finished, boots = () => false) {
  const info = match?.info, mode = modeOfMatch(info);
  if (!mode || patchOf(info.gameVersion) !== t.patch || info.gameDuration < 300) return false; // Remakes say nothing.
  for (const m of LISTS) (t[m] ??= {})[mode] ??= {}; // Also fills in older saved tallies.
  const cardsOf = (p) => [...new Set([1, 2, 3, 4, 5, 6].map((i) => p[`playerAugment${i}`]).filter((x) => x > 0))];
  const itemsOf = (p) => [...new Set([0, 1, 2, 3, 4, 5, 6].map((i) => base(p[`item${i}`])).filter((x) => x > 0 && finished(x)))];
  const side = (p) => (mode === 'arena' ? p.playerSubteamId : p.teamId);
  const all = info.participants ?? [];
  for (const p of all) {
    const r = result(mode, p), c = p.championId;
    if (r == null || !c) continue;
    bump(t.champ[mode], c, r);
    const cards = cardsOf(p), items = itemsOf(p);
    // Who this player faced and what those enemies finished building. "c12" = enemy champion 12, "i3157" = an enemy finished item 3157.
    const foes = all.filter((q) => q !== p && side(q) !== side(p));
    const faced = [...new Set([...foes.map((q) => `c${q.championId}`), ...foes.flatMap((q) => itemsOf(q).map((i) => `i${i}`))])];
    bump(t.all[mode], 'all', r);
    for (const e of faced) bump(t.enemy[mode], e, r);
    for (const a of cards) { bump(t.all[mode], `a${a}`, r); for (const e of faced) bump(t.vs[mode], `a${a}>${e}`, r); }
    for (const i of items) { bump(t.all[mode], `i${i}`, r); for (const e of faced) bump(t.vs[mode], `i${i}>${e}`, r); }
    for (const a of cards) bump(t.card[mode], `${c}:${a}`, r);
    // Ended with a full build: did they keep the boots ("b") or sell them for a sixth item ("n")?
    const ids = [0, 1, 2, 3, 4, 5].map((i) => base(p[`item${i}`])), kept = ids.some((x) => x > 0 && boots(x)), big = items.filter((x) => !boots(x)).length;
    if (big >= 6 || (big >= 5 && kept)) bump(t.boots[mode], `${c}:${kept ? 'b' : 'n'}`, r);
    for (const i of items) bump(t.item[mode], `${c}:${i}`, r);
    for (const a of cards) for (const i of items) { const k = `${c}:${a}:${i}`; t.cardItem[mode][k] = (t.cardItem[mode][k] ?? 0) + 1; }
  }
  t.matches++;
  return true;
}

// Few games say little: each result is pulled toward the champion's own average, as if K average games were added.
const K = 40, MIN = 20;
/** Letters in the same ranges the app uses: best 12% S, next 26% A, next 34% B, the rest C. */
export const letter = (rank) => (rank > 0.88 ? 'S' : rank > 0.62 ? 'A' : rank > 0.28 ? 'B' : 'C');
function letters(rows) {
  // rows: [id, games, total result, champion average]; ranked by the smoothed difference from the champion's average.
  const scored = rows.filter((r) => r[1] >= MIN).map(([id, n, w, avg]) => [id, (w + K * avg) / (n + K) - avg]).sort((a, b) => a[1] - b[1]);
  const out = {};
  scored.forEach(([id], i) => { const L = letter(scored.length > 1 ? i / (scored.length - 1) : 0.5); (out[L] ??= []).push(+id); });
  return out;
}
const byChamp = (o) => { const m = {}; for (const [k, v] of Object.entries(o ?? {})) { const [c, ...rest] = k.split(':'); (m[c] ??= []).push([rest.join(':'), v]); } return m; };

/** The file the app downloads. rarity(id) groups cards (a Silver card only ever competes with Silver cards). */
export function publish(t, rarity) {
  const out = { format: 1, patch: t.patch, matches: t.matches, cards: {}, items: {}, withCard: {} };
  for (const mode of Object.keys(t.champ)) {
    out.cards[mode] = {}; out.items[mode] = {}; out.withCard[mode] = {};
    const cards = byChamp(t.card[mode]), items = byChamp(t.item[mode]), pairs = byChamp(t.cardItem[mode]);
    for (const [c, [n, w]] of Object.entries(t.champ[mode])) {
      if (n < 100) continue;
      const avg = w / n, groups = {};
      for (const [a, [cn, cw]] of cards[c] ?? []) (groups[rarity(+a) ?? 'other'] ??= []).push([a, cn, cw, avg]);
      const L = {};
      for (const g of Object.values(groups)) for (const [k, ids] of Object.entries(letters(g))) (L[k] ??= []).push(...ids);
      if (Object.keys(L).length) out.cards[mode][c] = L;
      const I = letters((items[c] ?? []).map(([i, [cn, cw]]) => [i, cn, cw, avg]));
      if (Object.keys(I).length) out.items[mode][c] = I;
      // Items people buy much more often with a card than without it: "this card wants these items".
      const share = new Map((items[c] ?? []).map(([i, [cn]]) => [i, cn / n]));
      const want = {};
      for (const [k, cnt] of pairs[c] ?? []) {
        const [a, i] = k.split(':'), with_ = (t.card[mode][`${c}:${a}`] ?? [0])[0];
        if (with_ < MIN || cnt < 10) continue;
        const lift = cnt / with_ / Math.max(0.01, share.get(i) ?? 0);
        if (lift >= 1.6) (want[a] ??= []).push([+i, lift]);
      }
      const W = Object.fromEntries(Object.entries(want).map(([a, l]) => [a, l.sort((x, y) => y[1] - x[1]).slice(0, 3).map((x) => x[0])]));
      if (Object.keys(W).length) out.withCard[mode][c] = W;
    }
  }
  out.vs = matchups(t);
  // Per champion: whether players who sold their boots late did at least as well as those who kept them.
  out.sellBoots = {};
  for (const mode of Object.keys(t.boots ?? {})) {
    const b = t.boots[mode], m = (out.sellBoots[mode] = {});
    for (const c of new Set(Object.keys(b).map((k) => k.split(':')[0]))) {
      const kept = b[`${c}:b`], sold = b[`${c}:n`];
      if (kept?.[0] >= 30 && sold?.[0] >= 30) m[c] = sold[1] / sold[0] >= kept[1] / kept[0] - 0.01;
    }
  }
  return out;
}

/**
 * Cards and items that do clearly better or worse than usual against an enemy champion or an enemy item. The enemy's own
 * effect is taken out first: everyone loses more against a strong champion, so only the difference beyond that counts.
 * Out: { mode: { a1001: { up: ['c12', 'i3157'], down: [...] }, i3135: {...} } }
 */
export function matchups(t, { min = 80, gap = 0.03, keep = 6 } = {}) {
  const out = {};
  for (const mode of Object.keys(t.vs ?? {})) {
    const avg = (x) => x[1] / x[0], all = t.all[mode] ?? {}, g = all.all ? avg(all.all) : 0.5, by = {};
    for (const [k, [n, w]] of Object.entries(t.vs[mode])) {
      if (n < min) continue;
      const [mine, e] = k.split('>'), m = all[mine], foe = t.enemy[mode]?.[e];
      if (!m || !foe) continue;
      const base = avg(m), d = (w + K * base) / (n + K) - base - (avg(foe) - g);
      if (Math.abs(d) >= gap) (by[mine] ??= []).push([e, d]);
    }
    out[mode] = {};
    for (const [mine, l] of Object.entries(by)) {
      const up = l.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, keep).map((x) => x[0]);
      const down = l.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]).slice(0, keep).map((x) => x[0]);
      out[mode][mine] = { ...(up.length ? { up } : {}), ...(down.length ? { down } : {}) };
    }
  }
  return out;
}

/** Keeps calls under Riot's limits for one routing host: per second and per two minutes, and waits out a 429. */
export class Limiter {
  constructor(perSec = 18, per2Min = 95, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms))) { Object.assign(this, { perSec, per2Min, now, sleep, times: [] }); }
  async take() {
    for (;;) {
      const t = this.now();
      this.times = this.times.filter((x) => t - x < 120_000);
      const sec = this.times.filter((x) => t - x < 1000).length;
      if (sec < this.perSec && this.times.length < this.per2Min) { this.times.push(t); return; }
      const wait = this.times.length >= this.per2Min ? 120_000 - (t - this.times[0]) : 1000 - (t - this.times[this.times.length - this.perSec]);
      await this.sleep(Math.max(50, wait + 20));
    }
  }
}
