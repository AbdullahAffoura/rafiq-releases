// Once a day on GitHub (rafiq-releases, crowd.yml job `patch`): reads Riot's newest League and TFT patch notes, in English and
// Arabic, and writes what changed for ARAM: Mayhem, Arena and TFT (buffed, nerfed, new, changed) to patch.json for the app.
// Only Riot's own pages and game data (Data Dragon, CommunityDragon). Checks robots.txt, asks slowly, says who it is.
// No key needed. Usage: node tools/crowd/patch.mjs <out.json>. When nothing could be read, no file is written (the old one stays).
import fs from 'node:fs';
import { blocks, checkPatch, leagueMode, namer, notesList, section, tftChanges, tftNames } from './patch-lib.mjs';

const [outPath = 'patch.json'] = process.argv.slice(2);
const UA = 'RafiqPatchNotes/1.0 (+https://github.com/AbdullahAffoura/rafiq-releases; once a day)';
const LOL = 'https://www.leagueoflegends.com', TFT = 'https://teamfighttactics.leagueoflegends.com', DD = 'https://ddragon.leagueoflegends.com';
const CHERRY = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/cherry-augments.json';
const ARENA = 'https://raw.communitydragon.org/latest/cdragon/arena/en_us.json';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const robots = new Map();
async function allowed(u) {
  const { origin, pathname } = new URL(u);
  if (!robots.has(origin)) {
    const r = await fetch(`${origin}/robots.txt`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    const txt = r?.ok ? await r.text() : '';
    // Only the rules for every robot ("User-agent: *") apply to us.
    const rules = []; let on = false;
    for (const line of txt.split('\n')) {
      const [k, ...v] = line.split(':'), val = v.join(':').trim();
      if (/^user-agent$/i.test(k.trim())) on = val === '*';
      else if (on && /^disallow$/i.test(k.trim()) && val) rules.push(val);
    }
    robots.set(origin, rules);
  }
  return !robots.get(origin).some((p) => pathname.startsWith(p));
}
async function get(u, as = 'text') {
  if (!(await allowed(u))) throw new Error(`robots.txt says no: ${u}`);
  await sleep(1000);
  const r = await fetch(u, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${r.status} ${u}`);
  return as === 'json' ? r.json() : r.text();
}
const arabic = (u) => u.replace('/en-us/', '/ar-ae/');
const log = (...a) => console.log(...a);

const version = (await get(`${DD}/api/versions.json`, 'json'))[0], patch = version.split('.').slice(0, 2).join('.');
const out = { format: 1, at: new Date().toISOString().slice(0, 10), patch, lol: null, tft: null };

// ---- League: Mayhem and Arena -------------------------------------------------------------------------------------------
try {
  const notes = notesList(await get(`${LOL}/en-us/news/game-updates/`), /patch \d+\.\d+ notes/i, LOL)[0];
  if (!notes) throw new Error('no patch notes found in the list');
  const label = /(\d+)\.(\d+)/.exec(notes.title)?.slice(0, 3).slice(1).join('.');
  // The notes say 26.24, the game says 16.24: the same patch when the second number matches.
  if (label?.split('.')[1] !== patch.split('.')[1]) throw new Error(`notes ${label} are not for the game's patch ${patch} (yet)`);
  const [en, ar] = [await get(notes.url).then(blocks), await get(arabic(notes.url)).then(blocks).catch((e) => { log('arabic notes:', e.message); return null; })];
  const [cherry, arena, champs, items] = await Promise.all([get(CHERRY, 'json'), get(ARENA, 'json').then((x) => x.augments ?? []).catch(() => []),
    get(`${DD}/cdn/${version}/data/en_US/champion.json`, 'json'), get(`${DD}/cdn/${version}/data/en_US/item.json`, 'json')]);
  const inArena = new Set(arena.map((a) => a.id));
  const champIds = namer(Object.values(champs.data).map((c) => [c.name, +c.key])), itemIds = namer(Object.entries(items.data).map(([id, i]) => [i.name, +id]));
  // The same card name can exist in both modes: Arena's cards are the ones in Arena's own list.
  const cards = (arenaOnly) => namer(cherry.filter((a) => a.nameTRA && inArena.has(a.id) === arenaOnly).map((a) => [a.nameTRA, a.id]));
  const nth = (bl, re) => { const h2 = bl.filter((b) => b.type === 'h' && b.level <= 2); return h2.findIndex((b) => re.test(b.text)); };
  const arSec = (re) => { if (!ar) return null; const i = nth(en, re); const h2 = ar.filter((b) => b.type === 'h' && b.level <= 2); return i >= 0 && h2[i] ? section(ar, new RegExp(`^${h2[i].text.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)) : null; };
  const modes = {};
  for (const [m, re] of [['mayhem', /^ARAM: Mayhem/i], ['arena', /^Arena/i]]) {
    const sec = section(en, re);
    if (!sec) { log(`${m}: no section in ${notes.url}`); continue; }
    const r = leagueMode(sec, arSec(re), { cards: cards(m === 'arena'), champs: champIds, items: itemIds });
    log(`${m}: ${r.entries.length} changes, ${r.entries.filter((e) => e.ar).length} with Arabic; names not found: ${r.missed.join(', ') || 'none'}`);
    if (r.entries.length) modes[m] = { entries: r.entries };
  }
  if (Object.keys(modes).length) out.lol = { patch, label, url: notes.url, date: notes.date, modes };
} catch (e) { log('League notes skipped:', e.message); }

// ---- TFT ----------------------------------------------------------------------------------------------------------------
try {
  const notes = notesList(await get(`${TFT}/en-us/news/game-updates/`), /^Teamfight Tactics patch \d+\.\d+/i, TFT)[0];
  if (!notes) throw new Error('no TFT patch notes found in the list');
  // Too old to still be this patch's notes.
  if (notes.date && Date.now() - Date.parse(notes.date) > 35 * 864e5) throw new Error(`newest TFT notes are from ${notes.date}`);
  const label = /(\d+\.\d+)/.exec(notes.title)?.[1];
  const files = Object.fromEntries(await Promise.all([['units', 'tft-champion'], ['traits', 'tft-trait'], ['augments', 'tft-augments'], ['items', 'tft-item']]
    .map(async ([k, f]) => [k, await get(`${DD}/cdn/${version}/data/en_US/${f}.json`, 'json').catch(() => ({ data: {} }))])));
  const { set, names } = tftNames(files);
  const en = blocks(await get(notes.url)), ar = await get(arabic(notes.url)).then(blocks).catch((e) => { log('arabic TFT notes:', e.message); return null; });
  const r = tftChanges(en, ar, names);
  log(`tft ${label} (set ${set}): ${r.entries.length} changes, ${r.entries.filter((e) => e.ar).length} with Arabic; names not found: ${r.missed.join(', ') || 'none'}`);
  if (r.entries.length) out.tft = { label, set, url: notes.url, date: notes.date, entries: r.entries };
} catch (e) { log('TFT notes skipped:', e.message); }

const bad = checkPatch(out);
if (!out.lol && !out.tft) { log('Nothing read: the old patch.json stays.'); process.exit(0); }
if (bad.length) { console.error('patch.json failed its check:', bad.slice(0, 10).join('; ')); process.exit(1); }
fs.writeFileSync(outPath, JSON.stringify(out));
log(`wrote ${outPath}: ${fs.statSync(outPath).size} bytes`);
