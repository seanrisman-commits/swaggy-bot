// Strategy search: tries many entry x exit combinations on the recorded feed, through the real engine
// (fees, slippage, next-trade fills, stops that fill where the price actually was).
// Honest by design: rules are picked on the EARLY part of the data ("train") and judged on the LATER part
// ("test") they never saw. Only test results count.
//
//   node search.js                      all recorded days, 60/40 time split
//   node search.js --split 0.5          different split
//   node search.js --days 2026-11-24,2026-11-25
//   node search.js --split-at 2026-11-25T00:00:00Z   (train = everything before, test = everything after; overrides --split)
//   node search.js --json out.json
//   node search.js --skip-sell-ratio 1.3   (rug-study skip filter on every rule)
//   node search.js --cost-mult 0           (no fees/slippage/tips: is there any edge before costs?)
//   node search.js --fee 1.25 --slip 0.5   (per-side fee % and base slippage %; see costmodel.js, Nov 24)
//   node search.js --select shrunk         (rank TRAIN rules by mean − 1 std-error instead of raw mean; idea 11, Nov 24)
//   node search.js --select agree          (rank by the WORST of the 3 train thirds: a rule must work in every part of train)
//   node search.js --min-train-n 30        (ignore rules with fewer train trades than this)
//   node search.js --entry-delay 3        (buy only on a qualifying tick >= 3 s after the coin first qualified, like the live
//                                           bots' holder-check wait; delaystudy.js, Nov 24 19:00 UTC)
//   node search.js --market-gate 5:0.5     (skip ALL entries while market-wide SOL sold/bought over the last 5 min is above
//                                           the TRAIN-period 50th percentile; see marketgate.js, Nov 24)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVariant } from './replay.js';
import { Engine } from './engine.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const SPLIT = +arg('split', 0.6);
const DAYS = arg('days') ? arg('days').split(',') : null;
// --skip-sell-ratio 1.3 : skip an entry when SOL sold in the last 15 s is more than 1.3x SOL bought (rug study, Nov 24)
const SKIP_SR = arg('skip-sell-ratio') ? +arg('skip-sell-ratio') : null;
if (SKIP_SR) {
  const orig = Engine.prototype.placeBuy;
  Engine.prototype.placeBuy = function (t, suffix, extra) {
    const T = t.lastTrade, w = t.trades.filter(x => T - x.t <= 15000);
    const b = w.reduce((a, x) => a + (x.type === 'buy' ? x.sol : 0), 0), s = w.reduce((a, x) => a + (x.type === 'sell' ? x.sol : 0), 0);
    if (s / (b + 0.05) > SKIP_SR) { t.traded = true; return; }
    return orig.call(this, t, suffix, extra);
  };
}
// --market-gate W:q : fleet-wide gate. Threshold = quantile q of the per-minute market flow ratio on TRAIN only (no look-ahead).
const MG = arg('market-gate') ? arg('market-gate').split(':').map(Number) : null;
let MG_THR = null; const MGI = { T: [], B: [], S: [] };
function mgBuild(rows) { let b = 0, s = 0; for (const r of rows) if ((r.tx === 'buy' || r.tx === 'sell') && r.sol) { if (r.tx === 'buy') b += r.sol; else s += r.sol; MGI.T.push(r.ts); MGI.B.push(b); MGI.S.push(s); } }
function mgRatio(T, W) { const at = x => { let lo = 0, hi = MGI.T.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (MGI.T[m] <= x) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
  const i = at(T), j = at(T - W * 60000); if (i < 0) return 0; return (MGI.S[i] - (j >= 0 ? MGI.S[j] : 0)) / ((MGI.B[i] - (j >= 0 ? MGI.B[j] : 0)) + 1); }
if (MG) { const orig = Engine.prototype.placeBuy;
  Engine.prototype.placeBuy = function (t, ...a) { if (MG_THR != null && mgRatio(t.lastTrade, MG[0]) > MG_THR) return; return orig.call(this, t, ...a); }; }
// --entry-delay N : live bots wait for the Helius holder check, so they enter on a later tick (idea 12, Nov 24)
const DELAY = arg('entry-delay') ? +arg('entry-delay') : 0;
if (DELAY > 0) { const orig = Engine.prototype.placeBuy;
  Engine.prototype.placeBuy = function (t, ...a) { if (t._sig == null) t._sig = t.lastTrade; if (t.lastTrade - t._sig < DELAY * 1000) return; return orig.call(this, t, ...a); }; }
const TICK_DIRS = (arg('ticks') ? arg('ticks').split(',') : ['data/ticks', 'data-v3/ticks']).map(d => path.resolve(DIR, d));

// ---- load + merge recordings (main and V3 record some of the same trades: keep one copy)
function load() {
  const rows = [], seen = new Set(); let files = [];
  for (const d of TICK_DIRS) {
    let fl = []; try { fl = fs.readdirSync(d).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch {}
    if (DAYS) fl = fl.filter(f => DAYS.includes(f.slice(0, 10)));
    for (const f of fl) {
      files.push(path.join(path.basename(path.dirname(d)), 'ticks', f));
      for (const l of fs.readFileSync(path.join(d, f), 'utf8').split('\n')) {
        if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
        if (r.tx === 'v3pick') continue;
        const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' ? 'c' + r.mint : r.tx + r.mint + (r.tr || '') + (r.sol ?? '') + (r.mc ?? '');
        if (seen.has(k)) continue; seen.add(k); rows.push(r);
      }
    }
  }
  rows.sort((a, b) => a.ts - b.ts);
  return { rows, files };
}

// ---- the search space
const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false,
  maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000, minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false };
// --cost-mult 0 : scale fees, base slippage and tips (0 = no costs, to ask "is there ANY edge before costs?"; 1 = normal)
const COST_MULT = arg('cost-mult') != null ? +arg('cost-mult') : 1;
if (arg('fee') != null) BASE.platformFeePct = +arg('fee');
if (arg('slip') != null) BASE.baseSlippagePct = +arg('slip');
if (COST_MULT !== 1) Object.assign(BASE, { platformFeePct: 0.95 * COST_MULT, baseSlippagePct: 1.5 * COST_MULT, buyTipSol: 0.00105 * COST_MULT, sellTipSol: 0.00002 * COST_MULT });

export const EXITS = [
  { id: 'quick', name: 'stop −15, momentum, sell all +50%', set: { hardStopPct: -15, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 50, sell: 100 }] } },
  { id: 'runner', name: 'stop −20, momentum, half at 2×, trail 40%', set: { hardStopPct: -20, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 100, sell: 50 }], trailAfterFirstTpPct: 40 } },
  { id: 'ladder', name: 'V2.1 ladder: stop −20, 25% at +30/100/200, trail 30%', set: { hardStopPct: -20, momentumExitSec: 0, takeProfits: [{ at: 30, sell: 25 }, { at: 100, sell: 25 }, { at: 200, sell: 25 }], trailAfterFirstTpPct: 30 } },
  { id: 'fastcut', name: 'stop −12, momentum 30s/+5%, half at 2×, trail 35%', set: { hardStopPct: -12, momentumExitSec: 30, momentumNeedPct: 5, momentumCutPct: 0, takeProfits: [{ at: 100, sell: 50 }], trailAfterFirstTpPct: 35 } },
  { id: 'moonbag', name: 'stop −25, momentum, half at 2×, 25% at 4×, trail 50%', set: { hardStopPct: -25, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 100, sell: 50 }, { at: 300, sell: 25 }], trailAfterFirstTpPct: 50 } },
  { id: 'nomom', name: 'stop −20, no momentum exit, half at 2×, trail 40%', set: { hardStopPct: -20, momentumExitSec: 0, takeProfits: [{ at: 100, sell: 50 }], trailAfterFirstTpPct: 40 } },
  // sell-wave exits: leave when 2+ SOL more goes out than comes in over a few seconds, before the stop fills badly
  { id: 'wave-quick', name: 'quick + sell wave (15s, 2 SOL, 2× more out than in)', set: { hardStopPct: -15, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 50, sell: 100 }], sellWaveSec: 15, sellWaveMinSol: 2, sellWaveRatio: 2 } },
  { id: 'wave-runner', name: 'runner + sell wave (15s, 2 SOL, 2×)', set: { hardStopPct: -20, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 100, sell: 50 }], trailAfterFirstTpPct: 40, sellWaveSec: 15, sellWaveMinSol: 2, sellWaveRatio: 2 } },
  { id: 'wave-fast', name: 'runner + fast sell wave (8s, 1 SOL, 1.5×), only below entry', set: { hardStopPct: -20, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 100, sell: 50 }], trailAfterFirstTpPct: 40, sellWaveSec: 8, sellWaveMinSol: 1, sellWaveRatio: 1.5, sellWaveBelowPct: 0 } },
];

function entries() {
  const out = [];
  for (const tx of [15, 25, 40]) for (const sol of [3, 8]) for (const [dmin, dmax] of [[0, 8], [10, 25], [20, 40], [35, 60]])
    for (const age of [180, 600]) for (const buyers of [0, 8])
      out.push({ id: `tx${tx}-sol${sol}-dip${dmin}-${dmax}-age${age}-b${buyers}`,
        name: `${tx}+ trades & ${sol}+ SOL bought/min, ${dmin}–${dmax}% off peak, age ≤${age / 60}m${buyers ? `, ${buyers}+ buyers` : ''}`,
        set: { hotMinTxns: tx, hotMinBuySol: sol, hotDipMin: dmin, hotDipMax: dmax, maxAgeSec: age, hotMinBuyers: buyers } });
  return out;
}

function run(rows, entry, exit) {
  const r = runVariant(rows, BASE, { name: '', set: { ...entry.set, ...exit.set } }, [], {});
  const out = { n: r.closed, win: r.winRate, per: r.perTrade, pnl: r.pnl, pctPer: r.closed ? r.perTrade / 0.15 * 100 : 0 };
  out.score = selScore(r.exits, rows);
  return out;
}
// ---- rule selection (idea 11): how TRAIN results are ranked. 'mean' = old behaviour.
const SELECT = arg('select', 'mean');
function selScore(exits, rows) {
  const p = exits.map(x => x.pnlSol / 0.15 * 100), n = p.length;
  if (!n) return -1e9;
  const m = p.reduce((a, b) => a + b, 0) / n;
  if (SELECT === 'shrunk') { const sd = Math.sqrt(p.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, n - 1)); return m - sd / Math.sqrt(n); }
  if (SELECT === 'agree') {
    const a = rows[0].ts, b = rows[rows.length - 1].ts, parts = [[], [], []];
    for (const x of exits) parts[Math.min(2, Math.floor((x.t - a) / ((b - a) / 3 + 1)))].push(x.pnlSol / 0.15 * 100);
    if (parts.some(q => q.length < 3)) return -1e9;
    return Math.min(...parts.map(q => q.reduce((s, v) => s + v, 0) / q.length));
  }
  return m;
}
const fmt = x => x.n ? `n=${String(x.n).padStart(3)} win ${(x.win * 100).toFixed(0).padStart(3)}% ${(x.pctPer >= 0 ? '+' : '') + x.pctPer.toFixed(1).padStart(5)}%/trade` : 'n=  0';

async function main() {
  const t0 = Date.now();
  const { rows, files } = load();
  console.log(`Exits tested: ${EXITS.length}`);
  if (rows.length < 1000) { console.log('Not enough recorded data yet.'); return; }
  const tA = rows[0].ts, tB = rows.findLast(r => r.tx === 'buy' || r.tx === 'sell').ts,   // end at the last TRADE (feed outages leave create-only tails)
        cut = arg('split-at') ? Date.parse(arg('split-at')) : tA + (tB - tA) * SPLIT;   // --split-at ISO: fixed boundary, e.g. train Nov 24 / test Nov 25
  const train = rows.filter(r => r.ts < cut), test = rows.filter(r => r.ts >= cut);
  if (MG) { mgBuild(rows); const v = []; for (let T = tA + MG[0] * 60000; T < cut; T += 60000) v.push(mgRatio(T, MG[0])); v.sort((a, b) => a - b);
    MG_THR = v[Math.floor(v.length * MG[1])]; console.log(`Market gate: skip entries while ${MG[0]}-min market sell/buy SOL ratio > ${MG_THR.toFixed(3)} (train q${MG[1]})`); }
  const coins = new Set(rows.filter(r => r.tx === 'buy' || r.tx === 'sell').map(r => r.mint)).size;
  const hrs = (tB - tA) / 3.6e6;
  console.log(`${rows.length.toLocaleString()} feed messages, ${coins} coins with trades, ${hrs.toFixed(1)} h (${files.length} files)`);
  console.log(`Selection: ${SELECT}. Tune on the first ${((cut - tA) / 3.6e6).toFixed(1)} h, judge on the last ${((tB - cut) / 3.6e6).toFixed(1)} h. Sizes 0.15 SOL, engine fees + slippage.\n`);
  const minN = arg('min-train-n') ? +arg('min-train-n') : Math.max(8, Math.round(hrs * SPLIT * 1.5));   // ignore rules that barely trade

  // stage 1: every entry with two exits (quick + runner), on TRAIN only
  const E = entries(), s1 = [];
  for (const en of E) for (const ex of [EXITS[0], EXITS[1], EXITS[7]]) { const r = run(train, en, ex); if (r.n >= minN) s1.push({ en, ex, train: r }); }
  s1.sort((a, b) => b.train.score - a.train.score);
  const topEntries = [...new Map(s1.map(x => [x.en.id, x.en])).values()].slice(0, 6);

  // stage 2: best entries x all exits, TRAIN, then the top picks are judged on TEST
  const s2 = [];
  for (const en of topEntries) for (const ex of EXITS) { const r = run(train, en, ex); if (r.n >= minN) s2.push({ en, ex, train: r }); }
  s2.sort((a, b) => b.train.score - a.train.score);
  const finalists = s2.slice(0, 8);
  for (const f of finalists) f.test = run(test, f.en, f.ex);

  // reference points on TEST: current-style rules, no tuning
  const refs = [
    { label: 'V2.4 as running (hot + dip, quick exits)', en: { set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900 } }, ex: EXITS[0] },
    { label: 'Buy any busy coin (15+ trades/min), runner exits', en: { set: { hotMinTxns: 15, hotMinBuySol: 0, hotDipMin: 0, hotDipMax: 100, maxAgeSec: 900 } }, ex: EXITS[1] },
    { label: 'V2.4 entries + sell-wave exits', en: { set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900 } }, ex: EXITS[6] },
  ].map(r => ({ ...r, test: run(test, r.en, r.ex) }));

  console.log(`Stage 1: ${E.length * 3} entry tests, ${s1.length} traded enough (≥${minN} trades on train). Stage 2: ${s2.length} entry × exit tests.\n`);
  console.log('Top rules picked on TRAIN, then checked on TEST (the number that matters is TEST):');
  for (const f of finalists) {
    const ok = f.test.n >= 5 && f.test.per > 0;
    console.log(`${ok ? '✅' : '❌'} ${f.en.name}\n     exits: ${f.ex.name}\n     train ${fmt(f.train)}   →   TEST ${fmt(f.test)}`);
  }
  console.log('\nReference (TEST only):');
  for (const r of refs) console.log(`   ${r.label.padEnd(50)} ${fmt(r.test)}`);
  const pass = finalists.filter(f => f.test.n >= 5 && f.test.per > 0);
  console.log(`\n${pass.length} of ${finalists.length} finalists stayed profitable on unseen data.` +
    (pass.length ? ' Small samples – a winner here earns a paper-bot trial, not real money.' : ' Nothing holds up yet; more recorded data will tell whether that is noise or no edge.'));
  console.log(`(${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ files, hours: hrs, split: SPLIT, finalists: finalists.map(f => ({ entry: f.en, exit: f.ex, train: f.train, test: f.test })), refs }, null, 1));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
