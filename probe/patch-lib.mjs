// Reads Riot's own patch notes (League and TFT) and says what changed this patch for ARAM: Mayhem, Arena and TFT:
// which cards, champions, items, units and traits were made stronger (buff), weaker (nerf), new, or just changed.
// No network here (see patch.mjs), so the tests can feed it saved pages. Nothing about players, no win rates.

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'col', 'area', 'base', 'embed', 'param', 'track']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', rarr: '→', rArr: '⇒' };
export const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m));
const clean = (s) => decode(s).replace(/[ \s]+/g, ' ').trim();

/** A very small HTML reader: enough for Riot's article pages (tags, text, nesting). Scripts and styles are skipped. */
export function tree(html) {
  const root = { tag: '#root', kids: [] }, stack = [root];
  const re = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|[^<]+|</g;
  for (const m of html.matchAll(re)) {
    const t = m[0], top = stack.at(-1);
    if (t.startsWith('<!--') || m[1]) continue;
    if (!m[2]) { top.kids.push(t); continue; }
    const tag = m[2].toLowerCase();
    if (t[1] === '/') { const i = stack.findLastIndex((x) => x.tag === tag); if (i > 0) stack.length = i; continue; }
    const el = { tag, kids: [] };
    top.kids.push(el);
    if (!VOID.has(tag) && !t.endsWith('/>')) stack.push(el);
  }
  return root;
}
export const text = (n) => (typeof n === 'string' ? decode(n) : n.tag === 'br' ? ' ' : n.kids.map(text).join(''));
const flat = (n, out = []) => { if (typeof n !== 'string') { out.push(n); n.kids.forEach((k) => flat(k, out)); } return out; };

/** The page's article as a list of blocks in reading order: headings, paragraphs and list items (nested lists as children). */
export function blocks(html) {
  const out = [];
  const walk = (n) => {
    if (typeof n === 'string') return;
    if (/^h[1-6]$/.test(n.tag)) { out.push({ type: 'h', level: +n.tag[1], text: clean(text(n)) }); return; }
    if (n.tag === 'p') { const s = clean(text(n)); if (s) out.push({ type: 'p', text: s, strong: n.kids.filter((k) => typeof k !== 'string' || k.trim()).every((k) => typeof k !== 'string' && ['strong', 'b'].includes(k.tag)) }); return; }
    if (n.tag === 'ul' || n.tag === 'ol') { for (const li of n.kids.filter((k) => k.tag === 'li')) out.push(item(li)); return; }
    n.kids.forEach(walk);
  };
  const item = (li) => {
    const sub = li.kids.filter((k) => k.tag === 'ul' || k.tag === 'ol');
    const own = clean(li.kids.filter((k) => !sub.includes(k)).map(text).join(''));
    return { type: 'li', text: own, kids: sub.flatMap((u) => u.kids.filter((k) => k.tag === 'li').map(item)) };
  };
  walk(tree(html));
  return out;
}

/** The blocks under the level-2 heading that matches `re`, up to the next level-2 heading. The heading's own lead text is the intro. */
export function section(bl, re) {
  const i = bl.findIndex((b) => b.type === 'h' && b.level <= 2 && re.test(b.text));
  if (i < 0) return null;
  const end = bl.findIndex((b, j) => j > i && b.type === 'h' && b.level <= 2);
  return { head: bl[i].text, body: bl.slice(i + 1, end < 0 ? undefined : end) };
}

/** The newest patch notes in a news list page: [{title, url, date}], newest first. Reads the page's data, falls back to links. */
export function notesList(html, titleRe, base) {
  const found = new Map();
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    const url = o.action?.payload?.url ?? o.link?.url ?? o.url;
    if (typeof o.title === 'string' && titleRe.test(o.title) && typeof url === 'string' && url.includes('/news/')) found.set(url, { title: o.title, url: new URL(url, base).href, date: o.publishedAt ?? o.date ?? null });
    Object.values(o).forEach(walk);
  };
  try { if (data) walk(JSON.parse(data[1])); } catch {}
  const num = (t) => (/(\d+)[.-](\d+)/.exec(t) ?? []).slice(1).map(Number);
  return [...found.values()].sort((a, b) => { const x = num(a.title), y = num(b.title); return (y[0] - x[0]) || (y[1] - x[1]) || String(b.date).localeCompare(String(a.date)); });
}

// ---- What kind of change -----------------------------------------------------------------------------------------------
// Numbers where less is better for the player: shorter cooldowns, lower costs, fewer needed.
const LOWER = /cooldown|recharge|\bcost\b|cast time|delay|\brequire|requirement|needed|time until|damage taken|^\s*mana\s*$|\btotal mana\b|tired|reuse/i;
const nums = (s) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((x) => +x.replace(',', ''));
export const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[’‘`]/g, "'").replace(/[^a-z0-9]/g, '');

/** One change line ("Damage: 120 ⇒ 140"): +1 better, -1 worse, 0 unclear. */
export function lineDir(line) {
  const m = /^(.*?):\s*(.+?)\s*(?:⇒|→|->)\s*(.+)$/.exec(line);
  if (!m) return 0;
  const [, label, a, b] = m, x = nums(a), y = nums(b);
  if (!x.length || x.length !== y.length) return 0;
  const d = x.map((v, i) => Math.sign(y[i] - v)).filter(Boolean);
  if (!d.length || d.some((v) => v !== d[0])) return 0;
  return LOWER.test(label) ? -d[0] : d[0];
}

const NERF = /\bnerf|tamp|bring(?:ing)? down|pull(?:ing)? back|\brein\b|toning|too much|too strong|outlier|over the crest|dominat/i;
const BUFF = /\bbuff|love|help|boost|stronger|weak(?:est|er)?\b|struggl|underperform|competitive|compensat|easier|more generous/i;
/**
 * What the designers' own words say about a name. `mood`: the paragraph is about nerfs (-1) or buffs (+1), as in
 * "For nerfs, ..." (reliable). `own`: words in the sentence itself (a weaker hint). `rework`: they call it a rework.
 */
export function introDir(intro, name) {
  const key = norm(name), out = { mood: 0, own: 0, rework: false };
  if (!intro || key.length < 3) return out;
  let mood = 0;
  for (const s of intro.split(/(?<=[.!?])\s+/)) {
    if (/for nerfs|\bnerfs\b/i.test(s)) mood = -1; else if (/for buffs|\bbuffs\b/i.test(s)) mood = 1;
    if (!norm(s).includes(key)) continue;
    if (/rework/i.test(s)) out.rework = true;
    out.mood += mood;
    out.own += NERF.test(s) && !BUFF.test(s) ? -1 : BUFF.test(s) && !NERF.test(s) ? 1 : 0;
  }
  out.mood = Math.sign(out.mood); out.own = Math.sign(out.own);
  return out;
}

/** buff, nerf, new or changed: a "For nerfs / For buffs" paragraph first, then the numbers, then the intro's words. */
export function kindOf(name, lines, intro) {
  const said = introDir(intro, name);
  if (said.rework) return 'changed';
  if (said.mood) return said.mood > 0 ? 'buff' : 'nerf';
  const isNew = (l) => /^\s*NEW\b/.test(l);
  if (lines.length && lines.every(isNew)) return 'new';
  const d = lines.filter((l) => !isNew(l)).map(lineDir), n = d.filter(Boolean);
  // Every line that has clear numbers points the same way, and at most one line is unclear.
  if (n.length && n.every((v) => v === n[0]) && n.length >= d.length - 1) return n[0] > 0 ? 'buff' : 'nerf';
  if (!n.length && said.own) return said.own > 0 ? 'buff' : 'nerf';
  return 'changed';
}

// ---- League: ARAM: Mayhem and Arena --------------------------------------------------------------------------------------
const GROUP = [[/augment/i, 'cards'], [/champion/i, 'champs'], [/item/i, 'items'], [/bug ?fix|qol|known issue|system/i, null]];
const groupOf = (t) => { for (const [re, g] of GROUP) if (re.test(t)) return { g }; return null; };
// Ability lines under a champion ("Q - Breath of Light", "Passive - Rage Gene", "Base Stats") are part of that champion.
const SUBPART = /^(passive|[qwer]\d?|base stats|stats|h-28|ultimate)\b\s*([-–:]|$)/i;

/** Entries of one League mode section: [{group, name, lines, kind}]. Group headings switch between cards, champions and items. */
export function leagueEntries(sec) {
  if (!sec) return [];
  const intro = sec.head.replace(/^(ARAM: Mayhem|Arena)\s*/i, '') + ' ' + sec.body.filter((b) => b.type === 'p' && !b.strong).map((b) => b.text).join(' ');
  const out = [];
  let group = 'cards', cur = null;
  const start = (name) => { cur = { group, name: name.replace(/\s*[:.]$/, ''), lines: [] }; out.push(cur); };
  for (const b of sec.body) {
    if (b.type === 'h') {
      const g = groupOf(b.text);
      if (g) { group = g.g; cur = null; const rest = b.text.replace(/^(augments?|champions?|items?)\s*/i, ''); if (g.g && rest && rest !== b.text) start(rest); continue; }
      if (!group) continue;
      if (SUBPART.test(b.text) && cur) continue;
      start(b.text);
    } else if (b.type === 'p' && b.strong) {
      if (!group) continue;
      if (SUBPART.test(b.text) && cur) continue;
      start(b.text);
    } else if (b.type === 'li' && cur && group) {
      for (const l of [b.text, ...b.kids.map((k) => k.text)]) if (l) cur.lines.push(l);
    }
  }
  return out.filter((e) => e.group && e.lines.length && e.name.length <= 60).map((e) => ({ ...e, kind: kindOf(e.name, e.lines, intro) }));
}

// ---- TFT -----------------------------------------------------------------------------------------------------------------
const TFT_GROUP = [[/trait/i, 'traits'], [/unit|champion|\bcost\b/i, 'units'], [/augment/i, 'augments'], [/item|artifact|emblem/i, 'items'], [/balance/i, 'mixed']];
/** Entries from TFT notes: every level-2 or level-4 heading about traits, units, augments, items or balance. */
export function tftEntries(bl, known) {
  const out = [];
  let group = null, intro = '', cur = null;
  const find = (s) => known(s); // -> {group, name} or null
  for (const b of bl) {
    if (b.type === 'h') {
      const hit = TFT_GROUP.find(([re]) => re.test(b.text.slice(0, 40)));
      group = b.level <= 4 && hit && !/bug|known issue|cosmetic|performance/i.test(b.text.slice(0, 30)) ? hit[1] : b.level <= 2 ? null : group;
      intro = group ? b.text : ''; cur = null;
      continue;
    }
    if (!group) continue;
    if (b.type === 'p') { intro += ' ' + b.text; continue; }
    if (b.type !== 'li') continue;
    if (b.kids.length) {
      // "Garen" with its changes listed under it.
      const k = find(b.text);
      cur = { group: k?.group ?? (group === 'mixed' ? null : group), name: k?.name ?? b.text, lines: [], intro };
      out.push(cur);
      for (const x of b.kids) { cur.lines.push(x.text); for (const y of x.kids) cur.lines.push(y.text); }
    } else if (/(⇒|→|->)/.test(b.text)) {
      // "Sona Total Mana: 220 → 240", or a line under the name above it.
      const k = find(b.text);
      if (k && (!cur || norm(k.name) !== norm(cur.name))) { cur = { group: k.group, name: k.name, lines: [], intro }; out.push(cur); }
      if (cur) cur.lines.push(k ? b.text.slice(b.text.toLowerCase().indexOf(k.name.toLowerCase()) + k.name.length).replace(/^\s*[:-]?\s*/, '') || b.text : b.text);
    } else {
      // A name on its own line, with its changes on the next lines.
      const k = find(b.text);
      cur = { group: k?.group ?? (group === 'mixed' ? null : group), name: k?.name ?? b.text, lines: [], intro };
      out.push(cur);
    }
  }
  return out.filter((e) => e.group && e.lines.length && e.name.length <= 60).map(({ intro: i, ...e }) => ({ ...e, kind: kindOf(e.name, e.lines, i) }));
}

// ---- Output --------------------------------------------------------------------------------------------------------------
const KINDS = new Set(['buff', 'nerf', 'new', 'changed']);
const short = (l) => (l.length > 140 ? `${l.slice(0, 137)}…` : l);
/** One published entry: ids it is about, its kind, its name and at most 4 short lines (English, and Arabic when found). */
export function entry(e, ids, ar = null) {
  return { g: e.group, ids, k: e.kind, name: e.name, en: e.lines.slice(0, 4).map(short), ...(ar?.lines?.length ? { ar: ar.lines.slice(0, 4).map(short), nameAr: ar.name } : {}) };
}
/** Pairs English entries with the Arabic page's entries: same group, same order, same number of lines. */
export function pairArabic(en, ar) {
  if (!ar?.length) return en.map(() => null);
  const by = (l) => { const m = new Map(); for (const e of l) { const k = `${e.group}`; m.set(k, [...(m.get(k) ?? []), e]); } return m; };
  const A = by(ar), seen = new Map();
  return en.map((e) => {
    const i = seen.get(e.group) ?? 0; seen.set(e.group, i + 1);
    const x = A.get(e.group)?.[i];
    return x && x.lines.length === e.lines.length && (A.get(e.group)?.length === en.filter((y) => y.group === e.group).length) ? x : null;
  });
}

const WINRATE = /win ?rate|pick ?rate|نسبة الفوز/i;
/** Checks a finished file: right shape, short, and never a win rate. Returns a list of problems (empty = fine). */
export function checkPatch(o) {
  const bad = [];
  if (o?.format !== 1) bad.push('format');
  const lists = [...Object.values(o?.lol?.modes ?? {}).map((m) => m?.entries), o?.tft?.entries].filter(Boolean);
  if (!lists.length) bad.push('empty');
  for (const l of lists) {
    if (!Array.isArray(l) || l.length > 120) bad.push('size');
    for (const e of l ?? []) {
      if (!KINDS.has(e.k) || !Array.isArray(e.ids) || !Array.isArray(e.en)) bad.push(`shape ${e.name}`);
      if ([e.name, ...e.en, ...(e.ar ?? [])].some((s) => typeof s !== 'string' || s.length > 160 || WINRATE.test(s))) bad.push(`text ${e.name}`);
    }
  }
  return bad;
}

// ---- Putting it together -------------------------------------------------------------------------------------------------
/** name -> ids, from a list of [name, id]. Also finds "A and B" as two names. */
export function namer(pairs) {
  const m = new Map();
  for (const [n, id] of pairs) { const k = norm(n); if (k) m.set(k, [...new Set([...(m.get(k) ?? []), id])]); }
  return (name) => {
    const k = norm(name);
    if (m.has(k)) return m.get(k);
    const parts = String(name).split(/\s+and\s+|\s*\/\s*|\s*,\s*/i).map((p) => p.replace(/^quest:?\s*/i, ''));
    return parts.length > 1 ? [...new Set(parts.flatMap((p) => m.get(norm(p)) ?? []))] : [];
  };
}

/** Changes in one League mode section, with ids. `ids` = {cards, champs, items}: name -> ids. Unknown names are dropped. */
export function leagueMode(enSec, arSec, ids) {
  const en = leagueEntries(enSec), ar = arSec ? leagueEntries(arSec) : [], out = [], seen = new Set(), missed = [];
  en.forEach((e, i) => {
    const a = ar[i] && ar[i].lines.length === e.lines.length && ar.slice(0, i).every((x, j) => x.lines.length === en[j].lines.length) ? ar[i] : null;
    const list = ids[e.group]?.(e.name) ?? [], key = `${e.group}:${norm(e.name)}`;
    if (!list.length) { missed.push(e.name); return; }
    if (seen.has(key)) return;
    seen.add(key); out.push(entry(e, list, a));
  });
  return { entries: out.slice(0, 120), missed };
}

/** TFT changes with Data Dragon ids. `names` = {units, traits, augments, items}: [[name, id], ...] for the current set. */
export function tftChanges(enBl, arBl, names) {
  const groups = Object.entries(names).flatMap(([g, l]) => l.map(([n, id]) => ({ g, n, k: norm(n), id })));
  const long = [...groups].sort((a, b) => b.k.length - a.k.length);
  const known = (s) => {
    const k = norm(s);
    const hit = groups.find((x) => x.k === k) ?? long.find((x) => x.k.length >= 3 && k.startsWith(x.k));
    return hit ? { group: hit.g, name: hit.n } : null;
  };
  const en = tftEntries(enBl, known), ar = arBl ? tftEntries(arBl, () => null) : [], out = [], seen = new Set(), missed = [];
  // The Arabic page is read without names, so its entries line up with ours only when both lists have the same shape.
  const same = ar.length === en.length && ar.every((x, i) => x.lines.length === en[i].lines.length);
  en.forEach((e, i) => {
    const k = norm(e.name), ids = [...new Set(groups.filter((x) => x.g === e.group && x.k === k).map((x) => x.id))];
    if (!ids.length) { missed.push(e.name); return; }
    if (seen.has(`${e.group}:${k}`)) return;
    seen.add(`${e.group}:${k}`); out.push(entry(e, ids, same ? ar[i] : null));
  });
  return { entries: out.slice(0, 120), missed };
}

/** The newest TFT set's names in Data Dragon's TFT files (ids like TFT19_Garen): older sets' names are left out. */
export function tftNames(files) {
  const setOf = (id) => +(/^TFT(\d+)_/i.exec(id)?.[1] ?? 0);
  const top = Math.max(0, ...Object.keys(files.units?.data ?? {}).map(setOf));
  const pick = (f, newest) => Object.values(f?.data ?? {}).filter((x) => x?.name && (!newest || setOf(x.id) === top)).map((x) => [x.name, x.id]);
  return { set: top, names: { units: pick(files.units, true), traits: pick(files.traits, true), augments: pick(files.augments, false), items: pick(files.items, false) } };
}
