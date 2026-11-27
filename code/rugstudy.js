// Rug study: measures early-warning signs at the moment of entry (dev holdings/sells, holder concentration,
// sell bursts, whale/bot-driven buying, creator history), then tests whether a SKIP filter built from them
// helps on data it was not picked on. Paper only, reads the recordings, changes nothing.
//
//   node rugstudy.js                 splits 0.6 and 0.5
//   node rugstudy.js --json out.json
// The filter is applied by wrapping Engine.placeBuy inside this process only (engine.js is not modified).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from './engine.js';
import { runVariant } from './replay.js';
import { EXITS } from './search.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };

function load() {
  const rows = [], seen = new Set();
  for (const d of ['data/ticks', 'data-v3/ticks']) {
    let fl = []; try { fl = fs.readdirSync(path.join(DIR, d)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch {}
    for (const f of fl) for (const l of fs.readFileSync(path.join(DIR, d, f), 'utf8').split('\n')) {
      if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
      if (r.tx === 'v3pick') continue;
      const k = r.tx === 'create' || r.tx === 'migrate' ? r.tx + r.mint : `${r.tx}${r.mint}${r.tr}${r.sol}${r.mc}`;
      if (seen.has(k)) continue; seen.add(k); rows.push(r);
    }
  }
  rows.sort((a, b) => a.ts - b.ts); return rows;
}
const rows = load();
// creator history: how many coins this creator launched earlier in the recordings
const creates = new Map();
for (const r of rows) if (r.tx === 'create' && r.tr) { if (!creates.has(r.tr)) creates.set(r.tr, []); creates.get(r.tr).push(r.ts); }

function features(t, T) {
  const w60 = t.trades.filter(x => T - x.t <= 60000), w15 = w60.filter(x => T - x.t <= 15000);
  const sum = (a, ty) => a.reduce((s, x) => s + (x.type === ty ? x.sol : 0), 0);
  const b60 = sum(w60, 'buy'), s60 = sum(w60, 'sell'), b15 = sum(w15, 'buy'), s15 = sum(w15, 'sell');
  const per = new Map(); for (const x of w60) if (x.type === 'buy') per.set(x.trader, (per.get(x.trader) || 0) + x.sol);
  const top3 = [...per.values()].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
  const cnt = new Map(); for (const x of w60) if (x.type === 'buy') cnt.set(x.trader, (cnt.get(x.trader) || 0) + 1);
  const buys60 = [...cnt.values()].reduce((a, b) => a + b, 0), repeat = [...cnt.values()].filter(c => c > 1).reduce((a, b) => a + b, 0);
  const bal = [...t.balances.entries()].filter(([a, v]) => a !== t.creator && v > 0).map(([, v]) => v).sort((a, b) => b - a);
  const devBal = t.creator ? (t.balances.get(t.creator) || 0) : 0;
  const prior = (creates.get(t.creator) || []).filter(x => x < t.createdAt - 1000).length;
  return {
    devPct: devBal / 1e7, devSold: t.devSold ? 1 : 0, devInitPct: (t.devInitialTokens || 0) / 1e7,
    top1Pct: (bal[0] || 0) / 1e7, top5Pct: bal.slice(0, 5).reduce((a, b) => a + b, 0) / 1e7, holders: bal.length,
    sellRatio15: s15 / (b15 + 0.05), sellSol15: s15, netSol60: b60 - s60, sellShare60: s60 / (b60 + s60 + 0.01),
    buyers60: per.size, sellers60: new Set(w60.filter(x => x.type === 'sell').map(x => x.trader)).size,
    whale3Share: b60 ? top3 / b60 : 0, repeatBuyFrac: buys60 ? repeat / buys60 : 0, avgBuy: buys60 ? b60 / buys60 : 0,
    creatorPrior: prior, ageSec: (T - t.createdAt) / 1000, mcapSol: t.mcapSol, ddPct: t.athMcapSol ? (1 - t.mcapSol / t.athMcapSol) * 100 : 0,
  };
}
let FILTER = null;
const orig = Engine.prototype.placeBuy;
Engine.prototype.placeBuy = function (t, suffix, extra = {}) {
  const f = features(t, t.lastTrade);
  if (FILTER && FILTER(f)) { t.traded = true; return; }
  return orig.call(this, t, suffix, { ...extra, rug: f });
};

const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false,
  maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000, minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false };
const X = id => EXITS.find(e => e.id === id);
const STRATS = [
  { label: 'V2.4 entry + quick exits', set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900, ...X('quick').set } },
  { label: 'V2.4 entry + sell-wave exits', set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900, ...X('wave-quick').set } },
  { label: 'busy coin (15+/min) + runner', set: { hotMinTxns: 15, hotMinBuySol: 0, hotDipMin: 0, hotDipMax: 100, maxAgeSec: 900, ...X('runner').set } },
  { label: 'busy 25/3SOL dip10-25 + wave-runner', set: { hotMinTxns: 25, hotMinBuySol: 3, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 600, ...X('wave-runner').set } },
];
const run = (rs, s) => runVariant(rs, BASE, { name: s.label, set: s.set }, [], {}).exits;
const pct = ex => ex.length ? ex.reduce((a, x) => a + x.pnlSol, 0) / ex.length / 0.15 * 100 : 0;
const f1 = x => (x >= 0 ? '+' : '') + x.toFixed(1);

const out = { splits: {} };
for (const SPLIT of [0.6, 0.5]) {
  const tA = rows[0].ts, tB = rows[rows.length - 1].ts, cut = tA + (tB - tA) * SPLIT;
  const train = rows.filter(r => r.ts < cut), test = rows.filter(r => r.ts >= cut);
  console.log(`\n===== split ${SPLIT}: train ${((cut - tA) / 3.6e6).toFixed(1)} h, test ${((tB - cut) / 3.6e6).toFixed(1)} h =====`);
  FILTER = null;
  const trTrades = STRATS.map(s => run(train, s));
  // candidate skip rules from TRAIN quantiles; a rule must keep >=40% of trades in every strategy
  const keys = Object.keys(trTrades.flat()[0]?.entry?.rug || {});
  const cands = [];
  for (const k of keys) {
    const vals = trTrades.flat().map(x => x.entry.rug[k]).sort((a, b) => a - b);
    const qs = [...new Set([0.2, 0.35, 0.5, 0.65, 0.8].map(q => vals[Math.floor(q * (vals.length - 1))]))];
    for (const q of qs) for (const dir of ['>', '<']) {
      const skip = f => dir === '>' ? f[k] > q : f[k] < q;
      let ok = true, gain = 0;
      for (const ex of trTrades) {
        const kept = ex.filter(x => !skip(x.entry.rug));
        if (kept.length < Math.max(5, ex.length * 0.4) || kept.length === ex.length) { ok = false; break; }
        gain += pct(kept) - pct(ex);
      }
      if (ok) cands.push({ k, dir, q, gain: gain / trTrades.length, skip });
    }
  }
  cands.sort((a, b) => b.gain - a.gain);
  console.log('Train trades per strategy:', trTrades.map(e => e.length).join(', '));
  console.log('Best skip rules on TRAIN (avg points/trade gained across the 4 strategies):');
  const top = cands.slice(0, 5);
  for (const c of top) console.log(`  skip if ${c.k} ${c.dir} ${+c.q.toFixed(3)}   train gain ${f1(c.gain)} pts`);
  // judge the top 3 on TEST through the engine (filter active, so skipped coins can't be re-entered)
  const res = [];
  for (const c of top.slice(0, 3)) {
    const rowsOut = [];
    for (const s of STRATS) {
      FILTER = null; const base = run(test, s);
      FILTER = c.skip; const filt = run(test, s); FILTER = null;
      rowsOut.push({ s: s.label, nBase: base.length, base: pct(base), nFilt: filt.length, filt: pct(filt) });
    }
    res.push({ rule: `${c.k} ${c.dir} ${c.q}`, trainGain: c.gain, test: rowsOut });
    console.log(`\nTEST: skip if ${c.k} ${c.dir} ${+c.q.toFixed(3)}`);
    for (const r of rowsOut) console.log(`  ${r.s.padEnd(38)} no filter n=${String(r.nBase).padStart(3)} ${f1(r.base).padStart(6)}%/trade  → filtered n=${String(r.nFilt).padStart(3)} ${f1(r.filt).padStart(6)}%/trade`);
  }
  // univariate: on ALL test trades, which features separate the worst (≤ -20%) from the rest
  out.splits[SPLIT] = { top: top.map(c => ({ k: c.k, dir: c.dir, q: c.q, gain: c.gain })), test: res };
}
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
