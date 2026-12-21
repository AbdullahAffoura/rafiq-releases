// Reads TFT Academy's public comp pages (tftacademy.com/tierlist/comps) into plain guides for the app.
// Pages are drawn on their server, so everything is read from the page itself: names come from the pictures' file names
// (for example ".../champion_icons/DA_Kayle19.webp" -> "Kayle"), texts from the page. Academy+ (paid) pages are never read.
import { decode } from './patch-lib.mjs';

/** "DA_Component_NeedlesslyLargeRod" -> "Needlessly Large Rod", "DA_19_Ahri" -> "Ahri", "DA_Bodyguard19_Emblem" -> "Bodyguard Emblem". */
export function assetName(file) {
  let s = String(file).replace(/^.*\//, '').replace(/\.\w+$/, '');
  s = s.replace(/^(DA|TFT)\d*_/, '').replace(/^\d+_/, '').replace(/^(Component|Artifact|Radiant|Ornn|Support|Item)_/, '');
  s = s.replace(/(?<=[A-Za-z])\d+(?=_|$)/g, '');
  return s.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
}
const KINDS = { champion_icons: 'champ', items: 'item', augments: 'aug' };
/** The page as a flat list: texts, pictures (champ/item/aug), and the board's rows and cells. */
export function tokens(html) {
  // A star badge above a unit (one gold shape with a star drawn per star level) becomes a marker before it is dropped with the other drawings.
  html = html.replace(/<svg[^>]*viewBox="0 0 46 14"[\s\S]*?<\/svg>/g, (m) => `<i data-stars="${Math.max(0, (m.match(/<path/g) ?? []).length - 1)}"></i>`);
  const out = [], body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>|<!--[\s\S]*?-->/g, '');
  // Tags with their quoted attributes (texts may hold ">", as in "Kayn > Tank > Katarina items").
  const tag = /<\/?[a-zA-Z][^\s>\/]*(?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>/g;
  let at = 0;
  const text = (t) => { t = decode(t).replace(/\s+/g, ' ').trim(); if (t) out.push({ k: 'text', n: t }); };
  for (const m of body.matchAll(tag)) {
    text(body.slice(at, m.index)); at = m.index + m[0].length;
    const t = m[0], src = /\ssrc="https:\/\/assets\.tftacademy\.com\/(?:champions\/)?(champion_icons|items|augments)\/([^"]+)"/.exec(t);
    if (src && t.startsWith('<img')) { out.push({ k: KINDS[src[1]], n: assetName(src[2]) }); continue; }
    const asset = /\sdata-asset="([^"]+)"/.exec(t); if (asset) out.push({ k: 'mark', n: asset[1] });
    const stars = /\sdata-stars="(\d)"/.exec(t); if (stars && +stars[1]) out.push({ k: 'stars', n: +stars[1] });
    const cls = /\sclass="(-mt-1 flex w-full flex-row|relative aspect-square max-h-25|relative h-full w-full relative aspect-square)/.exec(t);
    if (cls) out.push({ k: cls[1].startsWith('-mt') ? 'row' : cls[1].startsWith('relative h-full') ? 'cell' : 'empty' });
  }
  text(body.slice(at));
  return out;
}
/** Champions, each with the items drawn under it. */
function units(list) {
  const out = []; let star = 0;
  for (const x of list) {
    if (x.k === 'stars') star = x.n;
    else if (x.k === 'champ') { out.push({ n: x.n, items: [], ...(star ? { star } : {}) }); star = 0; }
    else if (x.k === 'item' && out.length) out.at(-1).items.push(x.n);
  }
  return out;
}
/** The positioning example: 4 rows of 7, front row first. y = 4 is the front row (as the app draws it). */
function grid(list) {
  const out = []; let row = -1, col = -1, star = 0;
  for (const x of list) {
    if (x.k === 'row') { row++; col = -1; } else if (x.k === 'empty' || x.k === 'cell') col++;
    else if (x.k === 'stars') star = x.n;
    else if (x.k === 'champ' && row >= 0 && col >= 0) { out.push({ n: x.n, items: [], x: col + 1, y: 4 - row, ...(star ? { star } : {}) }); star = 0; }
    else if (x.k === 'item' && out.length) out.at(-1).items.push(x.n);
  }
  return out.every((u) => u.x >= 1 && u.x <= 7 && u.y >= 1 && u.y <= 4) ? out : [];
}
const LABELS = ['Early Units', 'Item Priority', 'Flex Units', 'Positioning Example', 'Show names', 'Alt Builds', 'General Tips', 'Stage 2', 'Stage 3', 'Stage 4', 'Stage 5'];
/** "4-Cost Fast 8" -> fast8, "Reroll" -> reroll, "Fast 9" -> fast9. */
export function styleOf(s) {
  const t = String(s ?? '').toLowerCase();
  return /reroll|\broll\b/.test(t) ? 'reroll' : /fast ?9|level ?9|lvl ?9/.test(t) ? 'fast9' : 'fast8';
}
/** The comp shown open on its page (the first of the page's two copies, for wide and narrow screens). */
export function compPage(html) {
  const T = tokens(html), at = (n, from = 0) => T.findIndex((x, i) => i >= from && x.k === 'text' && x.n === n);
  const copy = at('Copy comp');
  if (copy < 0) return null;
  let a = copy; while (a > 0 && !(T[a].k === 'text' && T[a].n === 'Augments')) a--;
  if (a <= 0) return null;
  const head = T.slice(Math.max(0, a - 6), a).filter((x) => x.k === 'text').map((x) => x.n);
  // The header reads: name, "4-Cost Fast 8 (EASY)" (the difficulty can also be a text of its own).
  let di = head.findIndex((x) => /^\(.*\)$/.test(x)), diff = di >= 0 ? head[di] : null;
  if (di >= 0) head.splice(di, 1);
  let style = head.at(-1) ?? null; const name = head.at(-2) ?? null;
  const inner = /^(.*?)\s*\(([^()]+)\)$/.exec(style ?? ''); if (inner) { style = inner[1]; diff ??= inner[2]; }
  const tail = T.slice(a + 1, copy), augs = tail.filter((x) => x.k === 'aug').map((x) => x.n);
  const prio = [], kinds = new Set(['items', 'econ', 'emblem', 'combat', 'flex', 'tempo']);
  for (const x of tail) if (x.k === 'text' && kinds.has(x.n.toLowerCase())) prio.push(x.n.toLowerCase());
  // Sections from "Copy comp" to the end of this copy (the next "Copy comp" starts the narrow-screen copy).
  let end = (() => { const i = at('Copy comp', copy + 1); return i < 0 ? T.length : i; })();
  // The narrow-screen copy starts with the letter and the name again: stop before them.
  for (let i = end - 1; i > copy; i--) if (T[i].k === 'text' && T[i].n === name && /^[SABCX]$/.test(T[i - 1]?.n ?? T[i - 2]?.n ?? '')) { end = i - 1; while (end > copy && T[end - 1].k !== 'text') end--; break; }
  const marks = []; for (let i = copy; i < end; i++) if (T[i].k === 'text' && LABELS.includes(T[i].n)) marks.push([T[i].n, i]);
  const close = at('Close Button', copy), first = marks[0]?.[1] ?? end;
  const part = (n) => { const j = marks.findIndex((m) => m[0] === n); if (j < 0) return []; return T.slice(marks[j][1] + 1, marks[j + 1]?.[1] ?? end); };
  const words = (n) => part(n).filter((x) => x.k === 'text' && !/^[SABCX]$/.test(x.n) && !['Copy comp', 'Open in Builder', 'Copy team code', 'Close Button'].includes(x.n)).map((x) => x.n).join(' ').trim();
  const board = units(T.slice(close >= 0 ? close + 1 : copy, first));
  const place = grid(part('Positioning Example'));
  for (const u of board) { const p = place.find((q) => q.n === u.n && !q.used); if (p) { p.used = true; u.x = p.x; u.y = p.y; if (p.star && !u.star) u.star = p.star; } }
  const stages = ['Stage 2', 'Stage 3', 'Stage 4', 'Stage 5'].map((s) => ({ s: s.slice(6), t: words(s) })).filter((x) => x.t);
  return {
    name, style: styleOf(style), styleText: style ?? null, hard: diff ? diff.replace(/[()]/g, '').trim().toLowerCase() : null, augs, augPrio: prio,
    board, early: units(part('Early Units')), itemPrio: part('Item Priority').filter((x) => x.k === 'item').map((x) => x.n),
    flex: part('Flex Units').filter((x) => x.k === 'champ').map((x) => x.n), alt: units(part('Alt Builds')),
    tips: words('General Tips'), stages,
  };
}
/** The tier list: each comp's page and letter, in the site's order. X = situational, with its own letter inside. */
export function tierList(html) {
  const out = [], re = />\s*([SABCX]) Tier\s*<|href="\/tierlist\/comps\/([a-z0-9-]+)"|alt="([SABC]) Tier"|alt="(Rising|Falling|New)"/g;
  let tier = null;
  for (const m of html.matchAll(re)) {
    if (m[1]) tier = m[1];
    else if (m[2] && tier && !out.some((c) => c.slug === m[2])) out.push({ slug: m[2], tier: tier === 'X' ? null : tier, situational: tier === 'X', trend: null });
    else if (m[3] && out.length && out.at(-1).situational && !out.at(-1).tier) out.at(-1).tier = m[3];
    else if (m[4] && out.length) out.at(-1).trend ??= m[4].toLowerCase();
  }
  return out;
}
export const patchOf = (html) => /Patch\s+(\d+\.\d+[a-z]?)/.exec(html)?.[1] ?? null;
/** One comp as the app reads it (the same shape as the MetaSrc guides in src/main/tft-meta.json, plus TFT Academy's extras). */
export function guideOf(entry, page) {
  // Carries: units with items the guide asks for first, or named in the comp's title (tanks also carry three items).
  const want = new Set(page.itemPrio), title = String(page.name ?? '').toLowerCase();
  const score = (u) => u.items.filter((i) => want.has(i)).length * 2 + (title.includes(u.n.toLowerCase()) ? 3 : 0);
  const carries = page.board.filter((u) => u.items.length >= 2 && score(u) > 0).sort((a, b) => score(b) - score(a) || b.items.length - a.items.length).map((u) => u.n).slice(0, 2);
  const items = {}; for (const u of page.board) if (u.items.length) items[u.n] = [...u.items];
  // The positioning example is the final board; units without a place are extras (for example for level 10).
  const placed = page.board.filter((u) => u.x != null), board = placed.length >= 5 ? placed : page.board.map(({ n, items: l }) => ({ n, items: l }));
  const plan = [page.tips, ...page.stages.map((x) => `Stage ${x.s}: ${x.t}`)].filter(Boolean);
  return {
    slug: entry.slug, name: { en: page.name ?? entry.slug }, tier: entry.tier, situational: entry.situational, trend: entry.trend,
    style: page.style, styleText: page.styleText, hard: page.hard, carries, units: board.map((u) => u.n), board, extra: page.board.filter((u) => !board.includes(u)).map((u) => u.n),
    early: page.early, flex: page.flex, alt: page.alt, itemPrio: page.itemPrio, stages: [], items,
    augs: { top: page.augs, econ: [], combat: [], avoid: [] }, augPrio: page.augPrio,
    plan: { en: plan }, position: { en: [] }, mistakes: { en: [] }, good: [], bad: [],
  };
}
/** Sanity check before publishing: enough comps with real boards. */
export function checkAcademy(o) {
  const ok = o.comps.filter((c) => c.units.length >= 5 && c.plan.en.length);
  return { ok: ok.length >= 5 && ok.length >= o.comps.length * 0.6, good: ok.length, all: o.comps.length };
}

// ---- What this set's champions, traits and augments do ----
// TFT Academy's public tables page (tftacademy.com/tools/tables/augment-tier-odds) carries the set's champions (ability, traits),
// traits (what each level gives) and augments (text, and at which stages each one can be offered: "2-1", "3-2", "4-2") inside the page.
const COLOR = { colorMagic: 'ap', colorPhysical: 'ad', colorHealth: 'heal', colorStat: 'stat', colorTrue: 'true' };
/** Riot's text with its tags -> plain text where numbers keep a light mark: "{ap:90/135/200}". Unknown numbers become "?". */
export function setText(s) {
  if (!s) return '';
  let t = decode(String(s)).replace(/\r/g, '');
  t = t.replace(/<TFTCurveTable\b[^>]*\/?>(?:\s*\/\s*<TFTCurveTable\b[^>]*\/?>)*/g, '?');
  for (let i = 0; i < 3; i++) {
    t = t.replace(/<stat\b[^>]*type="([a-z]+)"[^>]*>([^<]*)<\/stat>/gi, (m, k, v) => (v.trim() ? `{${k.toLowerCase()}:${v.trim()}}` : ''));
    t = t.replace(/<(color\w+)\b[^>]*>([^<]*)<\/\1>/g, (m, k, v) => (v.trim() ? (/\d/.test(v) ? `{${COLOR[k] ?? 'stat'}:${v.trim()}}` : v) : ''));
  }
  t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
  return t.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** The embedded lists of a page: data-url -> body. */
export function embedded(html) {
  const out = {};
  for (const m of html.matchAll(/<script[^>]*data-url="([^"]*)"[^>]*>([\s\S]*?)<\/script>/g)) {
    try { const d = JSON.parse(m[2]); out[decode(m[1]).replace(/\?.*$/, '')] = typeof d.body === 'string' ? JSON.parse(d.body) : d.body; } catch {}
  }
  return out;
}
/** The set's data, keyed by Riot's ids (as in Data Dragon: "DA_Elise19", "DA_Arcanist19"). null when the page has none. */
export function setData(html) {
  const e = embedded(html), C = e['/api/assets/champions']?.champions, T = e['/api/assets/traits']?.traits, A = e['/api/assets/augments']?.augments;
  if (!Array.isArray(C) || !Array.isArray(T)) return null;
  const tid = Object.fromEntries(T.map((x) => [x.id, x.apiName]));
  const champs = {}, traits = {}, augments = {};
  for (const c of C) {
    if (!c?.apiName || !(c.cost > 0)) continue; // 0 cost = instruments, idols and level markers, not champions.
    const ability = setText(c.ability);
    champs[c.apiName] = { name: c.name, role: c.role || null, traits: (c.traits ?? []).map((i) => tid[i]).filter(Boolean),
      ability: ability ? { name: setText(c.abilityName) || null, text: ability } : null,
      stats: c.stats ? { hp: c.stats.hp, mana: c.stats.mana, manaStart: c.stats.manaStart, ad: c.stats.ad, as: c.stats.as, ar: c.stats.ar, mr: c.stats.mr } : null };
  }
  for (const x of T) {
    if (!x?.apiName) continue;
    traits[x.apiName] = { name: x.name, type: x.type || null, desc: setText(x.description), breakpoints: x.breakpoints ?? [],
      effects: (x.effects ?? []).map(setText).filter((l) => l && (/\d/.test(l.replace(/^\(\d+\)/, '')) || !/^\(\d+\)/.test(l))) };
  }
  for (const x of A ?? []) {
    if (!x?.apiName || x.disabled) continue;
    augments[x.apiName] = { name: x.name, desc: setText(x.description), stages: (x.stages ?? []).filter((s) => /^\d-\d$/.test(s)), tier: [1, 2, 3].includes(x.tier) ? x.tier : null };
  }
  const set = C.find((c) => c.set)?.set ?? null;
  return Object.keys(champs).length >= 20 ? { set, champs, traits, augments } : null;
}
/** Every English text of the set data (for the Arabic list). */
export function setTexts(d) {
  const out = new Set();
  for (const c of Object.values(d?.champs ?? {})) { if (c.role) out.add(c.role); if (c.ability?.name) out.add(c.ability.name); if (c.ability?.text) out.add(c.ability.text); }
  for (const x of Object.values(d?.traits ?? {})) { if (x.desc) out.add(x.desc); for (const l of x.effects) out.add(l); }
  for (const x of Object.values(d?.augments ?? {})) if (x.desc) out.add(x.desc);
  return [...out];
}
