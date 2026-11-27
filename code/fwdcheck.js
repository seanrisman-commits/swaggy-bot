// Forward check (Nov 24, 18:00 UTC run): replays the FROZEN V2.4 and V2.5 settings on recorder data from a start time on
// (default: end of the 11:50–15:09 UTC feed outage, i.e. data that did not exist when the gate threshold 1.16 was frozen),
// and compares the replay's trades with what the live paper bots actually did on the same coins (replay fidelity check).
// Paper only, read-only.   node fwdcheck.js [--from 2026-11-24T15:09:00Z] [--fee 1.25 --slip 0.5]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { runVariant } from './replay.js';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const FROM = Date.parse(arg('from', '2026-11-24T15:09:00Z'));
const rows = [], seen = new Set();
for (const f of fs.readdirSync(path.join(DIR, 'data/ticks')).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort())
  for (const l of fs.readFileSync(path.join(DIR, 'data/ticks', f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if (r.ts < FROM - 20 * 60000 || r.tx === 'v3pick') continue; const k = r.solUsd ? 'sol' + r.ts : `${r.tx}${r.mint}${r.tr}${r.sol}${r.mc}${r.ts}`; if (seen.has(k)) continue; seen.add(k); rows.push(r); }
rows.sort((a, b) => a.ts - b.ts);
const V24 = { startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, bundleFilter: false,
  hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, minMcapUsd: 2000, maxMcapUsd: 80000, minAgeSec: 20, maxAgeSec: 900, maxOpen: 4,
  hardStopPct: -15, breakevenAfterPct: 0, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 50, sell: 100 }], timeStopMin: 15, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0 };
const GATE = { marketGateMin: 5, marketGateMax: 1.16, marketGateMinTrades: 20 };
const costs = { engine: {}, direct: { platformFeePct: +arg('fee', 1.25), baseSlippagePct: +arg('slip', 0.5) } };
const f1 = x => (x >= 0 ? '+' : '') + x.toFixed(1);
const last = rows.filter(r => r.tx === 'buy' || r.tx === 'sell').at(-1)?.ts;
console.log(`window ${new Date(FROM).toISOString()} .. ${new Date(last).toISOString()} (${((last - FROM) / 3.6e6).toFixed(1)} h), ${rows.length} rows`);
const res = {};
for (const [cn, c] of Object.entries(costs)) for (const [bn, g] of [['V2.4', {}], ['V2.5', GATE]]) {
  const r = runVariant(rows, { ...V24, ...c }, { name: bn, set: g }, [], {});
  const ex = r.exits.filter(x => (x.t ?? 0) - (x.heldMin || 0) * 60000 >= FROM);   // only trades ENTERED at/after FROM (was: all, incl. the 20-min warm-up; fixed Nov 25 01 UTC)
  const pt = ex.length ? ex.reduce((s, x) => s + x.pnlPct, 0) / ex.length : 0;
  const med = ex.length ? [...ex].map(x => x.pnlPct).sort((a, b) => a - b)[Math.floor(ex.length / 2)] : 0;
  res[cn + bn] = ex;
  console.log(`${cn.padEnd(7)} ${bn}: n=${ex.length} wins=${ex.filter(x => x.pnlSol > 0).length} avg ${f1(pt)}%/trade median ${f1(med)}% sum ${ex.reduce((s, x) => s + x.pnlSol, 0).toFixed(3)} SOL`);
}
// fidelity: replay (engine costs) vs live journals, per coin
const live = p => { const m = new Map(); const L = fs.readFileSync(path.join(DIR, p), 'utf8').trim().split('\n'); const h = L[0].split(',');
  for (const l of L.slice(1)) { const c = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(s => s.replace(/,$/, '')); const o = Object.fromEntries(h.map((k, i) => [k, c[i]]));
    if (Date.parse(o.time) < FROM) continue; if (o.type === 'exit') m.set(o.mint, (m.get(o.mint) || 0) + +o.pnl_pct); else if (o.type === 'buy' && !m.has(o.mint)) m.set(o.mint, m.get(o.mint) || 0); } return m; };
for (const [bn, file] of [['V2.4', 'data-v24/trades.csv'], ['V2.5', 'data-v25/trades.csv']]) {
  const L = live(file), R = new Map(res['engine' + bn].map(x => [x.mint, x.pnlPct]));
  const both = [...L.keys()].filter(m => R.has(m)), onlyL = [...L.keys()].filter(m => !R.has(m)), onlyR = [...R.keys()].filter(m => !L.has(m));
  const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  console.log(`\n${bn} fidelity: live ${L.size} coins, replay ${R.size}; same coin ${both.length} (live avg ${f1(avg(both.map(m => L.get(m))))}% vs replay ${f1(avg(both.map(m => R.get(m))))}%), live-only ${onlyL.length} (avg ${f1(avg(onlyL.map(m => L.get(m))))}%), replay-only ${onlyR.length} (avg ${f1(avg(onlyR.map(m => R.get(m))))}%)`);
}

// gate split of the plain V2.4 replay trades: market flow (5 min, recorder coins) at ENTRY, frozen threshold 1.16
{ const fl = rows.filter(r => (r.tx === 'buy' || r.tx === 'sell') && r.sol);
  const flow = T => { let b = 0, s = 0, n = 0; for (const r of fl) { if (r.ts > T) break; if (r.ts >= T - 300000) { n++; if (r.tx === 'buy') b += r.sol; else s += r.sol; } } return { ratio: s / (b || 1e-9), n }; };
  for (const cn of ['engine', 'direct']) { const open = [], closed = [];
    for (const x of res[cn + 'V2.4']) { const T = x.t - (x.heldMin || 0) * 60000; const f = flow(T); (f.n >= 20 && f.ratio <= 1.16 ? open : closed).push(x.pnlPct); }
    const a = v => v.length ? f1(v.reduce((s, y) => s + y, 0) / v.length) : 'n/a';
    console.log(`${cn} V2.4 replay trades by gate at entry: open n=${open.length} avg ${a(open)}% | closed n=${closed.length} avg ${a(closed)}%`); } }
