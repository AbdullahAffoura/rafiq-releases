// Collects ranked TFT matches from Riot and writes letters per team for the app's TFT coach.
// Runs every 10 minutes in rafiq-releases next to collect.mjs. Needs TFT_RIOT_KEY or RIOT_KEY. Usage: node tools/crowd/tft.mjs <state.json> <out.json>
// Riot registers keys per game: a key made for League only may be refused for TFT. A development key covers both.
// Players are only used to find more matches: none is written anywhere. The state file stays in GitHub's private cache.
import fs from 'node:fs';
import { Limiter } from './lib.mjs';
import { addTftMatch, emptyTftTally, publishTft, tftPatch } from './tft-lib.mjs';

const KEY = process.env.TFT_RIOT_KEY || process.env.RIOT_KEY, [statePath = 'tft-state.json', outPath = 'tft.json'] = process.argv.slice(2);
const MINUTES = +(process.env.TFT_MINUTES || 7), PLATFORMS = (process.env.CROWD_PLATFORMS || 'tr1,euw1,eun1,na1,kr').split(',');
const ROUTE = { tr1: 'europe', euw1: 'europe', eun1: 'europe', ru: 'europe', me1: 'europe', na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas', kr: 'asia', jp1: 'asia', oc1: 'sea', sg2: 'sea', tw2: 'sea', vn2: 'sea' };
if (!KEY) { console.error('TFT_RIOT_KEY / RIOT_KEY is missing'); process.exit(1); }
const deadline = Date.now() + MINUTES * 60e3;

const limits = new Map();
async function riot(host, path) {
  const lim = limits.get(host) ?? limits.set(host, new Limiter()).get(host);
  for (let i = 0; i < 4; i++) {
    await lim.take();
    const r = await fetch(`https://${host}.api.riotgames.com${path}`, { headers: { 'X-Riot-Token': KEY }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (r?.ok) return r.json();
    if (r?.status === 401 || r?.status === 403) throw new Error(`Riot refused the key for TFT (${r.status}). A development key expires every 24 hours; a personal key must be registered for TFT.`);
    if (r?.status === 404) return null;
    await new Promise((ok) => setTimeout(ok, (+(r?.headers.get('retry-after')) || 2 * (i + 1)) * 1000));
  }
  return null;
}

let state = null;
try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
const seen = new Set(state?.seen ?? []);
// Players asked in the last runs are skipped for a while: runs come every 10 minutes and start from the same top lists.
const askedBefore = state?.asked ?? {};
let refused = null;

async function region(routing, platforms) {
  const people = [], asked = new Set(askedBefore[routing] ?? []);
  for (const p of platforms) for (const tier of ['challenger', 'grandmaster', 'master']) {
    const l = await riot(p, `/tft/league/v1/${tier}?queue=RANKED_TFT`).catch((e) => { refused = e.message; return null; });
    for (const e of (l?.entries ?? []).sort(() => Math.random() - 0.5).slice(0, 300)) if (e.puuid) people.push(e.puuid);
  }
  const since = Math.floor(Date.now() / 1000) - 7 * 86400;
  let added = 0;
  while (people.length && Date.now() < deadline) {
    const who = people.splice(Math.floor(Math.random() * Math.min(people.length, 50)), 1)[0];
    if (asked.has(who)) continue;
    asked.add(who);
    const ids = (await riot(routing, `/tft/match/v1/matches/by-puuid/${who}/ids?start=0&count=20&startTime=${since}`).catch(() => null)) ?? [];
    for (const id of ids) {
      if (seen.has(id) || Date.now() >= deadline) continue;
      seen.add(id);
      const m = await riot(routing, `/tft/match/v1/matches/${id}`).catch(() => null);
      const info = m?.info;
      if (!info) continue;
      // The newest patch and set seen wins: older numbers would describe teams that have since changed.
      const patch = tftPatch(info.game_version), set = info.tft_set_number;
      if (patch && set && (!state || set > state.tally.set || (set === state.tally.set && patch.localeCompare(state.tally.patch, undefined, { numeric: true }) > 0))) {
        console.log(`starting fresh for set ${set}, patch ${patch}`);
        state = { tally: emptyTftTally(patch, set) };
      }
      if (!addTftMatch(state.tally, m)) continue;
      added++;
      if (people.length < 20000) for (const p of m.metadata?.participants ?? []) if (!asked.has(p)) people.push(p);
    }
  }
  askedBefore[routing] = [...asked].slice(-6000);
  console.log(`${routing}: ${added} new matches`);
}
const groups = {};
for (const p of PLATFORMS) (groups[ROUTE[p]] ??= []).push(p);
await Promise.all(Object.entries(groups).map(([r, ps]) => region(r, ps).catch((e) => console.error(r, e.message))));

// A key without TFT access is expected until one is registered: warn, and let the Arena and Mayhem letters still publish.
if (refused && !state?.tally.matches) { console.log(`::warning title=TFT key::${refused} Add a TFT-enabled key as the TFT_RIOT_KEY secret.`); process.exit(0); }
if (!state) { console.log('no TFT matches found'); process.exit(0); }
state.seen = [...seen].slice(-400000);
state.asked = askedBefore;
fs.writeFileSync(statePath, JSON.stringify(state));
const out = publishTft(state.tally, +(process.env.TFT_MIN_GAMES || 150));
fs.writeFileSync(outPath, JSON.stringify(out));
console.log(`set ${out.set}, patch ${out.patch}: ${out.matches} matches, ${Object.keys(out.comps).length} teams with letters, file ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
