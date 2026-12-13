// Collects Arena and ARAM: Mayhem matches from Riot and writes letters per champion for cards and items.
// Runs every 10 minutes on GitHub in the public repo rafiq-releases (collector/, copied from tools/crowd by crowd.yml here).
// Each run is short and goes on where the last stopped: players still to ask and live queue numbers are kept in the state.
// Needs RIOT_KEY. Usage: node tools/crowd/collect.mjs <state.json> <out.json>
// Players are only used to find more matches: none is published. The state file is kept encrypted in GitHub's cache.
import fs from 'node:fs';
import { addMatch, emptyTally, Limiter, modeOfMatch, modeOfQueue, publish, QUEUES, readStats } from './lib.mjs';

const KEY = process.env.RIOT_KEY, [statePath = 'crowd-state.json', outPath = 'crowd.json'] = process.argv.slice(2);
const MINUTES = +(process.env.CROWD_MINUTES || 7), PLATFORMS = (process.env.CROWD_PLATFORMS || 'tr1,euw1,eun1,na1,kr').split(',');
const ROUTE = { tr1: 'europe', euw1: 'europe', eun1: 'europe', ru: 'europe', me1: 'europe', na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas', kr: 'asia', jp1: 'asia', oc1: 'sea', sg2: 'sea', tw2: 'sea', vn2: 'sea' };
if (!KEY) { console.error('RIOT_KEY is missing'); process.exit(1); }
const deadline = Date.now() + MINUTES * 60e3, TRY_MAYHEM = process.env.CROWD_MAYHEM === '1';
const FOCUS = (process.env.CROWD_FOCUS ?? 'tr1').split(',');

const limits = new Map(), stats = {}, why = {}, modes = {}, shape = {};
async function riot(host, path) {
  const lim = limits.get(host) ?? limits.set(host, new Limiter()).get(host);
  for (let i = 0; i < 4; i++) {
    await lim.take();
    const r = await fetch(`https://${host}.api.riotgames.com${path}`, { headers: { 'X-Riot-Token': KEY }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (r?.ok) { stats[200] = (stats[200] ?? 0) + 1; return r.json(); }
    if (r?.status === 401 || r?.status === 403) throw new Error(`Riot refused the key (${r.status}): a development key expires every 24 hours`);
    stats[r?.status ?? 'offline'] = (stats[r?.status ?? 'offline'] ?? 0) + 1;
    if (r?.status === 404) return null;
    await new Promise((ok) => setTimeout(ok, (+(r?.headers.get('retry-after')) || 2 * (i + 1)) * 1000));
  }
  return null;
}
const json = async (u) => (await fetch(u, { signal: AbortSignal.timeout(30_000) })).json();

const version = (await json('https://ddragon.leagueoflegends.com/api/versions.json'))[0], patch = version.split('.').slice(0, 2).join('.');
const items = (await json(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/item.json`)).data;
const isBoots = (id) => !!items[id]?.tags.includes('Boots') && items[id].gold.total > 300;
const finished = (id) => id >= 400000 || (items[id] && items[id].gold.total >= 2000 && !items[id].tags.includes('Consumable'));
// Stats of finished items (not boots), to tell a player's build style.
const stats_ = new Map(Object.entries(items).filter(([id, i]) => i.gold.total >= 2000 && !i.tags.includes('Boots')).map(([id, i]) => [+id, readStats(i.description)]));
const statOf = (id) => stats_.get(id) ?? null;
const augs = await json('https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/cherry-augments.json').catch(() => []);
const rarityOf = new Map(augs.map((a) => [a.id, String(a.rarity ?? '').replace(/^k/, '').toLowerCase() || null]));

let state = null;
try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
// A new patch starts from zero: old numbers would describe cards that have since changed.
if (state?.tally?.patch !== patch) state = { tally: emptyTally(patch), seen: [] };
const seen = new Set(state.seen);
// Kept between runs, per region: players still to ask, players asked lately, and the queue numbers that have games.
state.people ??= {}; state.asked ??= {}; state.live ??= {};
console.log(`patch ${patch}: ${state.tally.matches} matches so far`);

async function region(routing, platforms) {
  const people = state.people[routing] ?? [], asked = new Set(state.asked[routing] ?? []);
  const keep = () => { state.people[routing] = people.slice(0, 5000); state.asked[routing] = [...asked].slice(-15000); };
  if (people.length < 300) await seed(routing, platforms, people);
  else console.log(`${routing}: going on with ${people.length} players from the last run`);
  try { await collect(routing, people, asked); } finally { keep(); }
}

async function seed(routing, platforms, people) {
  // The very best players mostly play ranked. Players from every rank are mixed in: many of them play Mayhem and Arena.
  const pick = (l, n) => l.sort(() => Math.random() - 0.5).slice(0, n), first = [];
  for (const p of platforms) {
    // Turkey (the owner's server) plays a lot of Mayhem: more players from every rank there, and they are asked first.
    const focus = FOCUS.includes(p), into = focus ? first : people;
    for (const tier of ['challengerleagues', 'grandmasterleagues', 'masterleagues']) {
      const l = await riot(p, `/lol/league/v4/${tier}/by-queue/RANKED_SOLO_5x5`).catch((e) => { console.error(e.message); return null; });
      for (const e of pick(l?.entries ?? [], 80)) if (e.puuid) into.push(e.puuid);
    }
    for (const tier of pick(['DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON'], focus ? 7 : 4)) for (let k = 0; k < (focus ? 2 : 1); k++) {
      const l = await riot(p, `/lol/league/v4/entries/RANKED_SOLO_5x5/${tier}/${pick(['I', 'II', 'III', 'IV'], 1)[0]}?page=${1 + Math.floor(Math.random() * 5)}`).catch(() => null);
      for (const e of pick(Array.isArray(l) ? l : [], focus ? 200 : 120)) if (e.puuid) into.push(e.puuid);
    }
  }
  people.sort(() => Math.random() - 0.5);
  people.unshift(...pick(first, first.length));
  // Optional starting players by Riot ID (secret CROWD_SEEDS, "name#tag,name#tag"): people who play these modes a lot.
  for (const id of (process.env.CROWD_SEEDS || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [name, tag] = id.split('#'), a = name && tag ? await riot(routing === 'sea' ? 'asia' : routing, `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`) : null;
    if (a?.puuid) people.unshift(a.puuid);
  }
  console.log(`${routing}: ${people.length} players to start from`);
  // A quick look at what these players play lately, so a wrong queue number shows up in the log at once.
  const kinds = {};
  for (const who of people.slice(0, 6)) for (const id of ((await riot(routing, `/lol/match/v5/matches/by-puuid/${who}/ids?count=5`)) ?? []).slice(0, 2)) {
    const m = await riot(routing, `/lol/match/v5/matches/${id}`), i = m?.info, p = i?.participants?.[0];
    const k = `${i?.queueId}/${i?.gameMode}/${i?.gameVersion?.split('.').slice(0, 2).join('.')}/cards:${p ? !!p.playerAugment1 : '-'}`;
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  console.log(`${routing}: recent games look like ${JSON.stringify(kinds)}`);
}

async function collect(routing, people, asked) {
  const since = Math.floor(Date.now() / 1000) - 14 * 86400;
  // Riot keeps Mayhem matches private: they never appear in a player's list and reading one by id is refused (403).
  // Riot staff: "they don't want people generating win rates for their fun mode" (developer-relations issues 1109, 1204).
  // So only Arena is asked for, which also leaves more calls for Arena. Set CROWD_MAYHEM=1 to try again if Riot opens them.
  const wanted = (q) => QUEUES.arena.includes(q) || (TRY_MAYHEM && QUEUES.mayhem.includes(q));
  let added = 0, n = 0, queues = (state.live[routing] ?? [...QUEUES.mayhem, ...QUEUES.arena]).filter((q) => wanted(q) || !modeOfQueue(q));
  const mayhemQueues = new Set();
  const found = Object.fromEntries(queues.map((q) => [q, 0]));
  while (people.length && Date.now() < deadline) {
    // Players met in Arena and Mayhem games come first: they play these modes far more than the ranked players we start from.
    const who = people.splice(Math.floor(Math.random() * Math.min(people.length, 20)), 1)[0];
    if (asked.has(who)) continue;
    asked.add(who); n++;
    // Once enough players were asked, stop asking for queue numbers that never had a game: each one costs a call per player.
    // The short list is kept for the next runs (until the patch changes).
    if (!state.live[routing] && n === 60 && Object.values(found).some(Boolean)) { queues = state.live[routing] = queues.filter((q) => found[q] || (TRY_MAYHEM && QUEUES.mayhem.includes(q))); console.log(`${routing}: live queues ${queues.join(', ')}`); }
    // Now and then look at a player's latest games of any kind: that finds a new queue number for Mayhem or Arena.
    // Until Mayhem games turn up, look at more players' latest games: they also show which players to follow.
    const noMayhem = TRY_MAYHEM && !queues.some((q) => QUEUES.mayhem.includes(q) || mayhemQueues.has(q)) || QUEUES.mayhem.concat([...mayhemQueues]).every((q) => !found[q]);
    if ((n <= 20 && n % 4 === 1) || (noMayhem && n <= 400 && n % 2 === 0)) {
      for (const id of ((await riot(routing, `/lol/match/v5/matches/by-puuid/${who}/ids?count=8`)) ?? []).filter((x) => !seen.has(x)).slice(0, 3)) {
        const m = await riot(routing, `/lol/match/v5/matches/${id}`), q = m?.info?.queueId, k = `${m?.info?.gameMode}/${q}`;
        modes[k] = (modes[k] ?? 0) + 1;
        if (modeOfMatch(m?.info) === 'mayhem') { mayhemQueues.add(q); for (const p of m.metadata?.participants ?? []) if (!asked.has(p)) people.unshift(p); }
        if (modeOfMatch(m?.info) && !queues.includes(q)) { queues.push(q); found[q] = 0; if (state.live[routing]) state.live[routing] = queues; console.log(`${routing}: found ${m.info.gameMode} under queue ${q}`); }
      }
    }
    for (const q of queues) {
      const ids = (await riot(routing, `/lol/match/v5/matches/by-puuid/${who}/ids?queue=${q}&startTime=${since}&count=20`)) ?? [];
      found[q] += ids.length;
      for (const id of ids) {
        if (seen.has(id) || Date.now() >= deadline) continue;
        seen.add(id);
        const m = await riot(routing, `/lol/match/v5/matches/${id}`);
        // Once per run: which fields Riot's Arena and Mayhem records carry (for example, whether the Guest of Honor is in them).
        const md = modeOfMatch(m?.info);
        if (md && !shape[md]) {
          const p = m.info.participants?.[0] ?? {}, odd = (o) => Object.keys(o).filter((k) => !/^(item\d|summoner\d|perks|challenges|missions|riotId|summonerName|summonerId|puuid|profileIcon)/i.test(k));
          shape[md] = true;
          console.log(`${md} record: info ${JSON.stringify(odd(m.info))}; player ${JSON.stringify(odd(p))}; missions ${JSON.stringify(p.missions ?? null)}`);
        }
        if (!m || !addMatch(state.tally, m, finished, isBoots, statOf)) {
          const v = m?.info?.gameVersion?.split('.').slice(0, 2).join('.'), k = m ? `queue ${m.info?.queueId} version ${v}` : 'no data';
          why[k] = (why[k] ?? 0) + 1;
          if (m && v !== patch) break; // Newest first: the rest of this list is older still.
          continue;
        }
        added++;
        // Everyone in this match can lead to more matches. Kept in memory only.
        if (people.length < 20000) for (const p of m.metadata?.participants ?? []) if (!asked.has(p)) people.unshift(p);
      }
    }
  }
  console.log(`${routing}: ${added} new matches, ${n} players asked, ${people.length} still to ask, games found per queue ${JSON.stringify(found)}`);
}
const groups = {};
for (const p of PLATFORMS) (groups[ROUTE[p]] ??= []).push(p);
await Promise.all(Object.entries(groups).map(([r, ps]) => region(r, ps).catch((e) => console.error(r, e.message))));

console.log('Riot answers:', JSON.stringify(stats), 'skipped matches:', JSON.stringify(why), 'modes seen in latest games:', JSON.stringify(modes));
state.seen = [...seen].slice(-400000);
fs.writeFileSync(statePath, JSON.stringify(state));
const out = publish(state.tally, (id) => rarityOf.get(id));
fs.writeFileSync(outPath, JSON.stringify(out));
for (const m of Object.keys(state.tally.champ)) console.log(`${m}: ${Object.keys(state.tally.card[m] ?? {}).length} champion+card pairs, ${Object.keys(out.cards[m] ?? {}).length} champions with letters`);
for (const [m, c] of Object.entries(out.styles ?? {})) console.log(`${m}: build styles for ${Object.keys(c).length} champions, ${Object.values(c).filter((e) => Object.keys(e).length > 1).length} with their own letters, ${(JSON.stringify(c).length / 1024).toFixed(0)} KB`);
console.log(`patch ${patch}: ${state.tally.matches} matches in total, file ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
