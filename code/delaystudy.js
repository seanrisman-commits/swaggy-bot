// Delay study (idea 12, option B, Nov 24 19:00 UTC run). Live V2.4/V2.5 wait for a Helius holder check before buying, so they
// enter on a LATER qualifying tick than replay does. Simulate that: only allow the buy on the first qualifying tick that is
// >= N s after the coin first qualified. Shows how much replay results move with N, and which N matches the live bot best.
// Paper only, read-only.   node delaystudy.js [--delays 0,1,2,3,5,10] [--from ISO for the fidelity window]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { runVariant } from './replay.js'; import { Engine } from './engine.js';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const DELAYS = arg('delays', '0,1,2,3,5,10').split(',').map(Number);
const FROM = Date.parse(arg('from', '2026-11-24T15:09:00Z'));
let DELAY = 0;
const orig = Engine.prototype.placeBuy;
Engine.prototype.placeBuy = function (t, ...a) {
  if (t._sig == null) t._sig = t.lastTrade;
  if (t.lastTrade - t._sig < DELAY * 1000) return;
  t._lag = (t.lastTrade - t._sig) / 1000;
  return orig.call(this, t, ...a);
};
const rows = [], seen = new Set();
for (const d of ['data/ticks', 'data-v3/ticks']) { let fl = []; try { fl = fs.readdirSync(path.join(DIR, d)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch {}
  for (const f of fl) for (const l of fs.readFileSync(path.join(DIR, d, f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if (r.tx === 'v3pick') continue; const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' ? 'c' + r.mint : r.tx + r.mint + (r.tr || '') + (r.sol ?? '') + (r.mc ?? '');
    if (seen.has(k)) continue; seen.add(k); rows.push(r); } }
rows.sort((a, b) => a.ts - b.ts);
const trades = rows.filter(r => r.tx === 'buy' || r.tx === 'sell'); const t0 = trades[0].ts, t1 = trades.at(-1).ts;
const V24 = { startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, bundleFilter: false,
  hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, minMcapUsd: 2000, maxMcapUsd: 80000, minAgeSec: 20, maxAgeSec: 900, maxOpen: 4,
  hardStopPct: -15, breakevenAfterPct: 0, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 50, sell: 100 }], timeStopMin: 15, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0 };
const BEST = { ...V24, hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, hotMinBuyers: 8, minAgeSec: 10, maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000,
  sellWaveSec: 15, sellWaveMinSol: 2, sellWaveRatio: 2 };
const GATE = { marketGateMin: 5, marketGateMax: 1.16, marketGateMinTrades: 20 };
const costs = { engine: {}, direct: { platformFeePct: 1.25, baseSlippagePct: 0.5 } };
const f1 = x => (x >= 0 ? '+' : '') + x.toFixed(1);
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
const entryT = x => x.t - (x.heldMin || 0) * 60000;
console.log(`data ${new Date(t0).toISOString()} .. ${new Date(t1).toISOString()} (${((t1 - t0) / 3.6e6).toFixed(1)} h)`);
// live journals
const liveBuys = p => { const m = new Map(); const L = fs.readFileSync(path.join(DIR, p), 'utf8').trim().split('\n'); const h = L[0].split(',');
  for (const l of L.slice(1)) { const c = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(s => s.replace(/,$/, '')); const o = Object.fromEntries(h.map((k, i) => [k, c[i]]));
    const T = Date.parse(o.time); if (T < FROM) continue; if (o.type === 'buy' && !m.has(o.mint)) m.set(o.mint, { t: T, pnl: 0 }); else if (o.type === 'exit' && m.has(o.mint)) m.get(o.mint).pnl += +o.pnl_pct; } return m; };
const LIVE = { 'V2.4': liveBuys('data-v24/trades.csv'), 'V2.5': liveBuys('data-v25/trades.csv') };
for (const [rn, rule, live] of [['V2.4', V24, 'V2.4'], ['V2.5', { ...V24, ...GATE }, 'V2.5'], ['best+wave', BEST, null]]) {
  console.log(`\n=== ${rn} ===`);
  for (const D of DELAYS) { DELAY = D; const line = [`delay ${String(D).padStart(2)}s`];
    for (const [cn, c] of Object.entries(costs)) { const r = runVariant(rows, { ...rule, ...c }, { name: rn, set: {} }, [], {}); const ex = r.exits;
      const all = ex.map(x => x.pnlPct), s6 = ex.filter(x => entryT(x) >= t0 + 0.6 * (t1 - t0)).map(x => x.pnlPct), s5 = ex.filter(x => entryT(x) >= t0 + 0.5 * (t1 - t0)).map(x => x.pnlPct);
      line.push(`${cn}: all ${f1(avg(all))} (n=${all.length}) last40% ${f1(avg(s6))} (n=${s6.length}) last50% ${f1(avg(s5))} (n=${s5.length})`);
      if (cn === 'engine' && live) { const fw = ex.filter(x => entryT(x) >= FROM); const L = LIVE[live]; const R = new Map(fw.map(x => [x.mint, x]));
        const both = [...L.keys()].filter(m => R.has(m)); const dt = both.map(m => (L.get(m).t - entryT(R.get(m))) / 1000).sort((a, b) => a - b);
        line.push(`fidelity(${live}, since ${new Date(FROM).toISOString().slice(11, 16)}): replay ${fw.length} trades avg ${f1(avg(fw.map(x => x.pnlPct)))} vs live ${L.size} avg ${f1(avg([...L.values()].map(v => v.pnl)))}; same coins ${both.length} (live ${f1(avg(both.map(m => L.get(m).pnl)))} vs replay ${f1(avg(both.map(m => R.get(m).pnlPct)))}); live−replay entry time median ${dt.length ? dt[dt.length >> 1].toFixed(0) : 'n/a'}s`); } }
    console.log(line.join('\n   ')); }
}
