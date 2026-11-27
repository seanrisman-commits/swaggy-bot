// Exit search (idea 8, Nov 24): FIXED entries, many exit variants. Exit is picked on TRAIN, judged on TEST.
// Realistic costs by default (fee 1.25, slip 0.5 per side, see costmodel.js) and optional market gate.
//   node exitsearch.js --split 0.6 [--gate 5:0.5] [--fee 1.25 --slip 0.5]
import { runVariant } from './replay.js';
import { EXITS } from './search.js';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const SPLIT = +arg('split', 0.6);
import { Engine } from './engine.js';
// --gate W:q : skip entries while market-wide W-min SOL sold/bought > TRAIN quantile q (same as search.js --market-gate)
const MG = arg('gate') ? arg('gate').split(':').map(Number) : null; let MG_THR = null; const MGI = { T: [], B: [], S: [] };
function mgBuild(rows) { let b = 0, s = 0; for (const r of rows) if ((r.tx === 'buy' || r.tx === 'sell') && r.sol) { if (r.tx === 'buy') b += r.sol; else s += r.sol; MGI.T.push(r.ts); MGI.B.push(b); MGI.S.push(s); } }
function mgRatio(T, W) { const at = x => { let lo = 0, hi = MGI.T.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (MGI.T[m] <= x) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
  const i = at(T), j = at(T - W * 60000); if (i < 0) return 0; return (MGI.S[i] - (j >= 0 ? MGI.S[j] : 0)) / ((MGI.B[i] - (j >= 0 ? MGI.B[j] : 0)) + 1); }
if (MG) { const orig = Engine.prototype.placeBuy; Engine.prototype.placeBuy = function (t, ...a) { if (MG_THR != null && mgRatio(t.lastTrade, MG[0]) > MG_THR) return; return orig.call(this, t, ...a); }; }
const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false,
  maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000, minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false,
  platformFeePct: +arg('fee', 1.25), baseSlippagePct: +arg('slip', 0.5) };
// load like search.js
function load() { const rows = [], seen = new Set();
  for (const d of ['data/ticks', 'data-v3/ticks'].map(x => path.resolve(DIR, x))) { let fl = []; try { fl = fs.readdirSync(d).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch {}
    for (const f of fl) for (const l of fs.readFileSync(path.join(d, f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
      if (r.tx === 'v3pick') continue; const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' ? 'c' + r.mint : r.tx + r.mint + (r.tr || '') + (r.sol ?? '') + (r.mc ?? '');
      if (seen.has(k)) continue; seen.add(k); rows.push(r); } }
  rows.sort((a, b) => a.ts - b.ts); return rows; }
const ENTRIES = [
  { id: 'best', set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, hotMinBuyers: 8 } },
  { id: 'v24', set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900 } },
];
// exit grid: stop × take-profit style × sell-wave × momentum
const X = [];
for (const stop of [-10, -15, -25]) for (const tp of ['all30', 'all50', 'half100trail40', 'none-trail25'])
  for (const wave of [null, '15/2/2', '8/1/1.5']) for (const mom of [0, 45]) {
    const set = { hardStopPct: stop, momentumExitSec: mom, momentumNeedPct: 8, momentumCutPct: 0 };
    if (tp === 'all30') set.takeProfits = [{ at: 30, sell: 100 }]; if (tp === 'all50') set.takeProfits = [{ at: 50, sell: 100 }];
    if (tp === 'half100trail40') { set.takeProfits = [{ at: 100, sell: 50 }]; set.trailAfterFirstTpPct = 40; }
    if (tp === 'none-trail25') { set.takeProfits = [{ at: 20, sell: 0.01 }]; set.trailAfterFirstTpPct = 25; }
    if (wave) { const [s, m, r] = wave.split('/').map(Number); Object.assign(set, { sellWaveSec: s, sellWaveMinSol: m, sellWaveRatio: r }); }
    X.push({ id: `s${stop}-${tp}-w${wave || 'off'}-m${mom}`, set });
  }
const run = (rows, en, ex) => { const r = runVariant(rows, BASE, { name: '', set: { ...en.set, ...ex.set } }, [], {}); return { n: r.closed, pct: r.closed ? r.perTrade / 0.15 * 100 : 0 }; };
const rows = load(); const tA = rows[0].ts, tB = rows.findLast(r => r.tx === 'buy' || r.tx === 'sell').ts, cut = tA + (tB - tA) * SPLIT;
const train = rows.filter(r => r.ts < cut), test = rows.filter(r => r.ts >= cut);
if (MG) { mgBuild(rows); const v = []; for (let T = tA + MG[0] * 60000; T < cut; T += 60000) v.push(mgRatio(T, MG[0])); v.sort((a, b) => a - b); MG_THR = v[Math.floor(v.length * MG[1])]; }
console.log(`split ${SPLIT} · ${((tB - tA) / 3.6e6).toFixed(1)} h · fee ${BASE.platformFeePct} slip ${BASE.baseSlippagePct} · gate ${MG ? arg('gate') + ' thr ' + MG_THR.toFixed(3) : 'off'} · ${X.length} exits`);
const out = {};
for (const en of ENTRIES.filter(e => !arg('entry') || e.id === arg('entry'))) {
  const both = X.map(ex => ({ ex, tr: run(train, en, ex), te: run(test, en, ex) }));
  const res = both.filter(x => x.tr.n >= +arg('minn', 15));
  for (const x of res) x.se = x.tr.pct; // rank by train mean
  res.sort((a, b) => b.tr.pct - a.tr.pct);
  const top = res.slice(0, 5);
  const refs = ['quick', 'wave-quick'].map(id => ({ id, te: run(test, en, EXITS.find(e => e.id === id)), tr: run(train, en, EXITS.find(e => e.id === id)) }));
  // how stable is the exit ranking? rank correlation train vs test over ALL exits
  const all = both.map(x => ({ a: x.tr, b: x.te })).filter(x => x.a.n >= +arg('minn', 15) && x.b.n >= 10);
  const rk = v => { const s = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]); const r = Array(v.length); s.forEach(([, i], k) => r[i] = k); return r; };
  const ra = rk(all.map(x => x.a.pct)), rb = rk(all.map(x => x.b.pct)), n = all.length;
  if (!n) { console.log("  (too few trades to rank exits)"); continue; }
  const rho = 1 - 6 * ra.reduce((s, v, i) => s + (v - rb[i]) ** 2, 0) / (n * (n * n - 1));
  const bestTest = all.reduce((m, x) => Math.max(m, x.b.pct), -99), medTest = all.map(x => x.b.pct).sort((p, q) => p - q)[n >> 1];
  console.log(`\n[${en.id}] exits picked on TRAIN → TEST:`);
  for (const x of top) console.log(`  ${x.ex.id.padEnd(34)} train n=${String(x.tr.n).padStart(3)} ${x.tr.pct.toFixed(1).padStart(6)}% | TEST n=${String(x.te.n).padStart(3)} ${x.te.pct.toFixed(1).padStart(6)}%`);
  for (const r of refs) console.log(`  ref ${r.id.padEnd(30)} train n=${String(r.tr.n).padStart(3)} ${r.tr.pct.toFixed(1).padStart(6)}% | TEST n=${String(r.te.n).padStart(3)} ${r.te.pct.toFixed(1).padStart(6)}%`);
  console.log(`  train/test rank corr over ${n} exits: ${rho.toFixed(2)} · TEST median exit ${medTest.toFixed(1)}%, best (hindsight) ${bestTest.toFixed(1)}%`);
  out[en.id] = { top: top.map(x => ({ id: x.ex.id, train: x.tr, test: x.te })), refs, rho, medTest, bestTest };
}
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
