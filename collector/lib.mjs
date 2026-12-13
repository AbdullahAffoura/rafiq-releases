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

export const emptyTally = (patch) => ({ format: 1, patch, matches: 0, champ: {}, card: {}, item: {}, cardItem: {}, all: {}, enemy: {}, vs: {}, boots: {}, style: {}, sCard: {}, sItem: {} });
const LISTS = ['champ', 'card', 'item', 'cardItem', 'all', 'enemy', 'vs', 'boots', 'style', 'sCard', 'sItem'];
export const STYLES = ['tank', 'ap', 'ad'];

// Item stats from a Data Dragon description, the same reading as the app's static.js (kept apart: only tools/crowd is
// copied to the public repo). A test checks that both give the same style.
const STATS = { Health: 'hp', Armor: 'armor', 'Magic Resist': 'mr', 'Critical Strike Chance%': 'crit', 'Attack Damage': 'ad', 'Ability Power': 'ap', 'Attack Speed%': 'as' };
export function readStats(desc) {
  const out = {};
  for (const [, n, pct, name] of (/<stats>([\s\S]*?)<\/stats>/.exec(desc ?? '')?.[1] ?? '').matchAll(/<attention>\s*([\d.]+)(%?)\s*<\/attention>\s*([A-Za-z ]+)/g)) { const k = STATS[name.trim() + pct]; if (k) out[k] = (out[k] ?? 0) + +n; }
  return out;
}
/** How a player built, from their finished items: 'tank', 'ap', 'ad' or null when unclear. Same rule as styleOf in the app. stat(id) -> stats or null (boots and cheap items give null). */
export function styleOfItems(ids, stat) {
  let tank = 0, ap = 0, ad = 0;
  for (const id of ids) {
    const st = stat(id);
    if (!st) continue;
    tank += (st.armor ?? 0) + (st.mr ?? 0) + (st.hp ?? 0) / 12; ap += (st.ap ?? 0) * 0.9; ad += (st.ad ?? 0) * 1.5 + (st.crit ?? 0) + (st.as ?? 0) * 0.8;
  }
  const top = Math.max(tank, ap, ad);
  return top < 40 ? null : top === tank ? 'tank' : top === ap ? 'ap' : 'ad';
}

/** How well one player did, from 0 to 1. Mayhem: won or not. Arena: place 1 of 8 is 1, place 8 is 0. */
export function result(mode, p) {
  if (mode === 'mayhem') return p.win ? 1 : 0;
  const place = p.placement || p.subteamPlacement;
  return place >= 1 && place <= 8 ? (8 - place) / 7 : null;
}
const bump = (o, k, r) => { const x = (o[k] ??= [0, 0]); x[0]++; x[1] += r; };

/**
 * Adds one match. finished(id) says whether an item is a finished item worth counting, boots(id) whether it is boots,
 * stat(id) an item's stats for telling the build style (null for boots and cheap items). Returns false when skipped.
 */
export function addMatch(t, match, finished, boots = () => false, stat = () => null) {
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
    // The same again for the way this player built (tank, AP or AD), so a player can follow the style they picked.
    const st = styleOfItems(items, stat);
    if (st) {
      bump(t.style[mode], `${c}:${st}`, r);
      for (const a of cards) bump(t.sCard[mode], `${c}:${st}:${a}`, r);
      for (const i of items) bump(t.sItem[mode], `${c}:${st}:${i}`, r);
    }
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
  out.styles = styles(t, rarity);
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
 * Per champion, how many players build each style (shares in %, from 10% and 30 games) and, for a style with enough games
 * that is not already nearly everyone's, its own card and item letters.
 * Out: { mode: { champId: { share: { tank: 31, ap: 64 }, ap: { cards: {S: [..]}, items: {...} } } } }
 */
export function styles(t, rarity, { minShare = 10, minN = 30, letN = 60, maxShare = 85 } = {}) {
  const out = {};
  for (const mode of Object.keys(t.style ?? {})) {
    const by = {};
    for (const [k, v] of Object.entries(t.style[mode])) { const [c, st] = k.split(':'); (by[c] ??= {})[st] = v; }
    const cards = {}, items = {};
    for (const [k, v] of Object.entries(t.sCard?.[mode] ?? {})) { const [c, st, a] = k.split(':'); ((cards[`${c}:${st}`] ??= [])).push([a, v]); }
    for (const [k, v] of Object.entries(t.sItem?.[mode] ?? {})) { const [c, st, i] = k.split(':'); ((items[`${c}:${st}`] ??= [])).push([i, v]); }
    const m = (out[mode] = {});
    for (const [c, sts] of Object.entries(by)) {
      const total = Object.values(sts).reduce((a, x) => a + x[0], 0), e = { share: {} };
      for (const st of STYLES) {
        const x = sts[st];
        if (!x) continue;
        const pct = Math.round((100 * x[0]) / total);
        if (pct < minShare || x[0] < minN) continue;
        e.share[st] = pct;
        if (x[0] < letN || pct > maxShare) continue;
        const avg = x[1] / x[0], groups = {}, L = {};
        for (const [a, [cn, cw]] of cards[`${c}:${st}`] ?? []) (groups[rarity(+a) ?? 'other'] ??= []).push([a, cn, cw, avg]);
        for (const g of Object.values(groups)) for (const [k, ids] of Object.entries(letters(g))) (L[k] ??= []).push(...ids);
        const I = letters((items[`${c}:${st}`] ?? []).map(([i, [cn, cw]]) => [i, cn, cw, avg]));
        if (Object.keys(L).length || Object.keys(I).length) e[st] = { cards: L, items: I };
      }
      if (Object.keys(e.share).length) m[c] = e;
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
