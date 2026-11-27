// Model study (idea 2, Nov 24 22 UTC): can a learned multi-feature scorer (logistic / ridge, V3-style retrain on
// 'would this trade make money' labels from the recorder data) pick winners on unseen data? Features = featstudy.js.
// Model + keep-fraction chosen on an inner time split of TRAIN; judged on TEST through the engine. Paper only, read-only.
//   node modelstudy.js [--fee 1.25 --slip 0.5] [--json out.json]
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
      const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' || r.tx === 'migrate' ? r.tx + r.mint : `${r.tx}${r.mint}${r.tr}${r.sol}${r.mc}`;
      if (seen.has(k)) continue; seen.add(k); rows.push(r);
    }
  }
  rows.sort((a, b) => a.ts - b.ts); return rows;
}
const rows = load();
// market flow index (5-min sell/buy SOL across all recorded coins)
const MT = [], MB = [], MS = []; { let b = 0, s = 0; for (const r of rows) if ((r.tx === 'buy' || r.tx === 'sell') && r.sol) { if (r.tx === 'buy') b += r.sol; else s += r.sol; MT.push(r.ts); MB.push(b); MS.push(s); } }
const at = x => { let lo = 0, hi = MT.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (MT[m] <= x) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
const mflow = T => { const i = at(T), j = at(T - 300000); if (i < 0) return 0; return (MS[i] - (j >= 0 ? MS[j] : 0)) / ((MB[i] - (j >= 0 ? MB[j] : 0)) + 1); };

function features(t, T) {
  const tr = t.trades, w60 = tr.filter(x => T - x.t <= 60000), w30 = w60.filter(x => T - x.t <= 30000), p30 = w60.filter(x => T - x.t > 30000);
  const w20 = w60.filter(x => T - x.t <= 20000), p40 = w60.filter(x => T - x.t > 20000);
  const bsum = a => a.reduce((s, x) => s + (x.type === 'buy' ? x.sol : 0), 0), ssum = a => a.reduce((s, x) => s + (x.type === 'sell' ? x.sol : 0), 0);
  const buyers = a => new Set(a.filter(x => x.type === 'buy').map(x => x.trader));
  const b60 = bsum(w60), s60 = ssum(w60);
  const before = new Set(tr.filter(x => T - x.t > 60000).map(x => x.trader));
  const B60 = buyers(w60), newB = [...B60].filter(a => !before.has(a)).length;
  const cnt = new Map(); for (const x of w60) if (x.type === 'buy') cnt.set(x.trader, (cnt.get(x.trader) || 0) + 1);
  const nb = [...cnt.values()].reduce((a, b) => a + b, 0), rep = [...cnt.values()].filter(c => c > 1).reduce((a, b) => a + b, 0);
  // time since last sell burst: a 10 s window with ≥1 SOL sold and sells > 1.5× buys
  let lastBurst = null;
  for (let i = tr.length - 1, j = tr.length - 1, bs = 0, ss = 0; i >= 0; i--) {
    const x = tr[i]; if (x.type === 'buy') bs += x.sol; else ss += x.sol;
    while (tr[j].t - x.t > 10000) { const y = tr[j]; if (y.type === 'buy') bs -= y.sol; else ss -= y.sol; j--; }
    if (ss >= 1 && ss > 1.5 * bs) { lastBurst = x.t; break; }
  }
  return {
    buyerGrowth: (buyers(w30).size + 1) / (buyers(p30).size + 1), newBuyerFrac: B60.size ? newB / B60.size : 0,
    buyAccel: (bsum(w20) / 20 + 0.01) / (bsum(p40) / 40 + 0.01), avgBuy: nb ? b60 / nb : 0, repeatBuyFrac: nb ? rep / nb : 0,
    secSinceBurst: lastBurst == null ? 900 : (T - lastBurst) / 1000, buyers60: B60.size, tx60: w60.length, buySol60: b60,
    netSol60: b60 - s60, ageSec: (T - t.createdAt) / 1000, ddPct: t.athMcapSol ? (1 - t.mcapSol / t.athMcapSol) * 100 : 0,
    mcapSol: t.mcapSol, mktFlow5: mflow(T),
  };
}
// ---------- model part (idea 2: learned trade scorer, V3-style retrain on "would this trade make money") ----------
let FILTER = null;
const orig = Engine.prototype.placeBuy;
Engine.prototype.placeBuy = function (t, suffix, extra = {}) {
  const f = features(t, t.lastTrade);
  if (FILTER && !FILTER(f)) return;
  return orig.call(this, t, suffix, { ...extra, feat: f });
};
const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false,
  maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000, minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false,
  platformFeePct: +arg('fee', 1.25), baseSlippagePct: +arg('slip', 0.5) };
const X = id => EXITS.find(e => e.id === id).set;
const STRATS = [
  { label: 'broad: 15tx/3SOL, any dip, ≤10m + quick', set: { hotMinTxns: 15, hotMinBuySol: 3, hotDipMin: 0, hotDipMax: 100, maxAgeSec: 600, ...X('quick') } },
  { label: 'V2.6 rule: 15tx/3SOL, dip 10-25, ≤3m + quick', set: { hotMinTxns: 15, hotMinBuySol: 3, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, ...X('quick') } },
  { label: 'V2.4 entry + quick', set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900, ...X('quick') } },
];
const run = (rs, s) => runVariant(rs, BASE, { name: s.label, set: s.set }, [], {}).exits;
const P = x => x.pnlSol / 0.15 * 100;
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
const se = a => { const m = mean(a), n = a.length; if (n < 2) return 0; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1) / n); };
const f1 = x => (x >= 0 ? '+' : '') + x.toFixed(1);
const LOG = new Set(['avgBuy', 'buySol60', 'mcapSol', 'tx60', 'buyers60', 'secSinceBurst', 'buyerGrowth', 'buyAccel', 'ageSec']);
const vec = (f, keys) => keys.map(k => LOG.has(k) ? Math.log1p(Math.max(0, f[k])) : f[k]);
function standardizer(X) { const d = X[0].length, mu = Array(d).fill(0), sd = Array(d).fill(0);
  for (const x of X) x.forEach((v, j) => mu[j] += v / X.length); for (const x of X) x.forEach((v, j) => sd[j] += (v - mu[j]) ** 2 / X.length);
  for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]) || 1; return x => x.map((v, j) => Math.max(-4, Math.min(4, (v - mu[j]) / sd[j]))); }
// L2 logistic (label pnl>0) or ridge on clipped pnl; plain gradient descent, tiny data
function fit(X, y, kind, lam) { const d = X[0].length, w = Array(d + 1).fill(0), n = X.length, lr = kind === 'logit' ? 0.3 : 0.05;
  for (let it = 0; it < 800; it++) { const g = Array(d + 1).fill(0);
    for (let i = 0; i < n; i++) { let z = w[d]; for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const e = kind === 'logit' ? 1 / (1 + Math.exp(-z)) - y[i] : z - y[i]; for (let j = 0; j < d; j++) g[j] += e * X[i][j] / n; g[d] += e / n; }
    for (let j = 0; j < d; j++) w[j] -= lr * (g[j] + lam * w[j]); w[d] -= lr * g[d]; }
  fit.last = w;
  return x => { let z = w[d]; for (let j = 0; j < x.length; j++) z += w[j] * x[j]; return z; }; }
function model(trs, keys, kind, lam) { const Xr = trs.map(t => vec(t.entry.feat, keys)), st = standardizer(Xr), Xs = Xr.map(st);
  const y = trs.map(t => kind === 'logit' ? (P(t) > 0 ? 1 : 0) : Math.max(-50, Math.min(100, P(t))) / 25);
  const f = fit(Xs, y, kind, lam); return feat => f(st(vec(feat, keys))); }
const DROP = (arg('drop', '') || '').split(',').filter(Boolean);
const KINDS = [['logit', 0.01], ['logit', 0.1], ['ridge', 0.01], ['ridge', 0.1]], FRACS = [0.2, 0.33, 0.5];

const tA = rows[0].ts, tB = rows.findLast(r => r.tx === 'buy' || r.tx === 'sell').ts;
console.log(`data ${((tB - tA) / 3.6e6).toFixed(1)} h, ${rows.length} rows, fee ${BASE.platformFeePct} slip ${BASE.baseSlippagePct}`);
const out = { fee: BASE.platformFeePct, slip: BASE.baseSlippagePct, hours: (tB - tA) / 3.6e6, splits: {} };
for (const SPLIT of (arg('split-at') ? [arg('split-at')] : [0.6, 0.5])) {   // --split-at ISO: fixed train/test boundary (Nov 24 23 UTC run)
  const cut = typeof SPLIT === 'string' ? Date.parse(SPLIT) : tA + (tB - tA) * SPLIT, train = rows.filter(r => r.ts < cut), test = rows.filter(r => r.ts >= cut && r.ts <= tB);
  console.log(`\n===== split ${SPLIT}: train ${((cut - tA) / 3.6e6).toFixed(1)} h, test ${((tB - cut) / 3.6e6).toFixed(1)} h =====`);
  out.splits[SPLIT] = [];
  for (const s of STRATS) {
    FILTER = null; const tr = run(train, s), te = run(test, s); const keys = Object.keys(tr[0].entry.feat).filter(k => !DROP.includes(k));
    const ets = x => x.t - x.heldMin * 60000; tr.sort((a, b) => ets(a) - ets(b));
    // inner time split of TRAIN trades: fit on first 70%, choose model+fraction on last 30% (no TEST peeking)
    const k = Math.floor(tr.length * 0.7), inT = tr.slice(0, k), inV = tr.slice(k); let best = null; const inner = [];
    for (const [kind, lam] of KINDS) { const m = model(inT, keys, kind, lam), sT = inT.map(t => m(t.entry.feat)).sort((a, b) => b - a);
      for (const fr of FRACS) { const thr = sT[Math.max(0, Math.floor(fr * sT.length) - 1)], kept = inV.filter(t => m(t.entry.feat) >= thr).map(P);
        const r = { kind, lam, fr, n: kept.length, m: mean(kept), sc: kept.length >= 10 ? mean(kept) - se(kept) : -1e9 }; inner.push(r); if (!best || r.sc > best.sc) best = r; } }
    console.log(`\n${s.label}\n  base: train n=${tr.length} ${f1(mean(tr.map(P)))}%  TEST n=${te.length} ${f1(mean(te.map(P)))}%/trade (inner val base ${f1(mean(inV.map(P)))}% n=${inV.length})`);
    console.log(`  inner pick: ${best.kind} λ${best.lam} top ${best.fr * 100}%  (val n=${best.n} ${f1(best.m)}%)`);
    const res = { strat: s.label, base: { trainN: tr.length, train: mean(tr.map(P)), testN: te.length, test: mean(te.map(P)) }, pick: best, all: [] };
    for (const [kind, lam] of KINDS) { const m = model(tr, keys, kind, lam), sc = tr.map(t => m(t.entry.feat)).sort((a, b) => b - a);
      for (const fr of FRACS) { const thr = sc[Math.max(0, Math.floor(fr * sc.length) - 1)];
        FILTER = f => m(f) >= thr; const tf = run(test, s).map(P); FILTER = null;
        // also: ranking quality on the unfiltered TEST trades (top fraction by score vs rest)
        const ranked = te.map(t => ({ s: m(t.entry.feat), p: P(t) })), top = ranked.filter(r => r.s >= thr).map(r => r.p), rest = ranked.filter(r => r.s < thr).map(r => r.p);
        const isPick = kind === best.kind && lam === best.lam && fr === best.fr;
        const r = { kind, lam, fr, testN: tf.length, test: mean(tf), testSe: se(tf), topN: top.length, top: mean(top), rest: mean(rest), pick: isPick }; res.all.push(r);
        console.log(`  ${isPick ? '►' : ' '} ${kind.padEnd(5)} λ${String(lam).padEnd(4)} top${String(fr * 100).padEnd(3)}%  filtered TEST n=${String(tf.length).padStart(3)} ${f1(mean(tf)).padStart(6)}% ±${se(tf).toFixed(1)}   | score-ranked TEST trades: top n=${top.length} ${f1(mean(top))}% vs rest ${f1(mean(rest))}%`);
      } }
    if (argv.includes('--weights')) for (const [kind, lam] of [['ridge', 0.1], ['logit', 0.1]]) { model(tr, keys, kind, lam); const w = fit.last; console.log(`  weights ${kind}: ` + keys.map((k, j) => [k, w[j]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 6).map(([k, v]) => `${k} ${v >= 0 ? '+' : ''}${v.toFixed(2)}`).join(', ')); }
    out.splits[SPLIT].push(res);
  }
}
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
