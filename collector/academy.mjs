// Every 6 hours on GitHub (rafiq-releases, crowd.yml job `academy`): reads TFT Academy's public comp tier list and each comp's
// guide (tftacademy.com/tierlist/comps), and writes them to tft-academy.json for the app's TFT coach. Free pages only, never Academy+.
// Checks robots.txt, says who it is, one page every 2 seconds. Usage: node tools/crowd/academy.mjs <out.json>.
// When too little could be read (the site changed), no file is written and the old one stays.
import fs from 'node:fs';
import { checkAcademy, compPage, guideOf, patchOf, setData, setTexts, tierList } from './academy-lib.mjs';

const [outPath = 'tft-academy.json'] = process.argv.slice(2);
const UA = 'RafiqTFTGuides/1.0 (+https://github.com/AbdullahAffoura/rafiq-releases; every 6 hours)';
const SITE = 'https://tftacademy.com';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let rules = null;
async function get(path) {
  if (!rules) {
    const r = await fetch(`${SITE}/robots.txt`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    rules = []; let on = false;
    for (const line of (r?.ok ? await r.text() : '').split('\n')) {
      const [k, ...v] = line.split(':'), val = v.join(':').trim();
      if (/^user-agent$/i.test(k.trim())) on = val === '*';
      else if (on && /^disallow$/i.test(k.trim()) && val) rules.push(val.replace(/\*$/, ''));
    }
  }
  if (rules.some((p) => path.startsWith(p)) || path.startsWith('/academyplus')) throw new Error(`not read (robots.txt or paid): ${path}`);
  await sleep(2000);
  const r = await fetch(SITE + path, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.text();
}

const list = await get('/tierlist/comps');
const patch = patchOf(list), entries = tierList(list).slice(0, +process.env.ACADEMY_MAX || Infinity); // ACADEMY_MAX: fewer pages for a test run.
console.log(`patch ${patch}, ${entries.length} comps`);
const comps = [];
for (const e of entries) {
  try {
    const page = compPage(await get(`/tierlist/comps/${e.slug}`));
    if (!page) { console.log(`  ${e.slug}: no guide on the page`); continue; }
    const g = guideOf(e, page); comps.push(g);
    console.log(`  ${e.tier ?? '-'} ${g.name.en}: ${g.units.length} units, ${g.augs.top.length} augments, ${g.plan.en.length} tips`);
  } catch (err) { console.log(`  ${e.slug}: ${err.message}`); }
}
const set = /^set-(\d+)-/.exec(entries[0]?.slug ?? '')?.[1] ?? null;
// What the set's champions, traits and augments do, and when each augment can be offered (one more page).
let units = null;
try { units = setData(await get('/tools/tables/augment-tier-odds')); } catch (err) { console.log(`  set data: ${err.message}`); }
if (units) {
  let ar = {}; try { ar = JSON.parse(fs.readFileSync(new URL('../../src/main/tft-set-ar.json', import.meta.url), 'utf8')); } catch {}
  const fresh = setTexts(units).filter((s) => !ar[s]);
  console.log(`set ${units.set}: ${Object.keys(units.champs).length} champions, ${Object.keys(units.traits).length} traits, ${Object.keys(units.augments).length} augments, ${fresh.length} texts without Arabic`);
}
const out = { source: 'tftacademy', site: SITE, set, patch, read: new Date().toISOString(), comps, units };
const c = checkAcademy(out);
console.log(`${c.good} of ${c.all} comps usable`);
if (!c.ok) { console.log('too little read, keeping the old file'); process.exit(0); }
fs.writeFileSync(outPath, JSON.stringify(out));
