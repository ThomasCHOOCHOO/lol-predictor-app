// One-off probe: which OddsPapi slugs exist for bet365 / Betway / BetRivers,
// and what links (fixturePath, betslip) they carry, using a live CS2 match.
// Uses 4 OddsPapi requests max. Never places bets.
const API = 'https://api.oddspapi.io/v4';
const KEY = process.env.ODDSPAPI_KEY;
const WANT = /bet365|betway|rivers|pinnacle|draftkings/i;
let used = 0;
async function get(path, params = {}) {
  const u = new URL(API + path);
  u.searchParams.set('apiKey', KEY);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  used++;
  const r = await fetch(u);
  const hdr = [...r.headers].filter(([k]) => /limit|remain|quota|usage/i.test(k));
  console.log(`\n### GET ${path} ${JSON.stringify(params)} -> ${r.status} ${JSON.stringify(hdr)}`);
  const t = await r.text();
  try { return JSON.parse(t); } catch { console.log(t.slice(0, 500)); return null; }
}
const cut = (o, n = 2500) => JSON.stringify(o, null, 1).slice(0, n);

const books = await get('/bookmakers');
const list = Array.isArray(books) ? books : Object.values(books ?? {});
console.log('total bookmakers', list.length);
for (const b of list) if (WANT.test(JSON.stringify(b).slice(0, 300))) console.log(cut(b, 600));

const today = new Date(); const to = new Date(Date.now() + 2 * 864e5);
const d = (x) => x.toISOString().slice(0, 10);
for (const sportId of [17]) {
  const fx = await get('/fixtures', { sportId, from: d(today), to: d(to), hasOdds: true });
  const arr = (Array.isArray(fx) ? fx : []).filter((f) => f?.hasOdds && new Date(f.startTime) > new Date());
  console.log('fixtures with odds (future):', arr.length);
  if (arr[0]) console.log('fixture keys:', Object.keys(arr[0]).join(','));
  for (const f of arr.slice(0, 40)) console.log(f.fixtureId, f.startTime, f.tournamentName ?? f.tournamentId, '|', f.participant1Name, 'vs', f.participant2Name);
  const pick = [arr.find((f) => /iem|blast|pgl|esl|major|cct|thunderpick|starladder|perfect world/i.test(JSON.stringify(f))) ?? arr[0], arr.find((f, i) => i > 3)].filter(Boolean);
  for (const f of pick.slice(0, 2)) {
    const o = await get('/odds', { fixtureId: f.fixtureId });
    const bo = o?.bookmakerOdds ?? {};
    console.log(`fixture ${f.fixtureId} ${f.participant1Name} vs ${f.participant2Name}: ${Object.keys(bo).length} books`);
    console.log('all slugs:', Object.keys(bo).join(','));
    for (const [slug, e] of Object.entries(bo)) {
      if (!WANT.test(slug)) continue;
      const mk = e?.markets ?? {};
      console.log(`\n-- ${slug}: entry keys=${Object.keys(e).join(',')} fixturePath=${e.fixturePath} markets=${Object.keys(mk).slice(0, 15).join(',')}`);
      const first = mk['181'] ?? mk[Object.keys(mk)[0]];
      console.log(cut(first, 1500));
    }
  }
}
console.log('\nOddsPapi requests used by this probe:', used);
