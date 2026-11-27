// Entry-feature study (idea 4, Nov 24): do NEW entry features (buyer growth, new-buyer share, buy acceleration,
// time since the last sell burst, average buy size, repeat buyers ...) pick better trades out of a broad base entry?
// Keep-filters are chosen on TRAIN only (shrunk score = mean − 1 std-error, ≥30 kept train trades), then judged on
// TEST through the real engine. Paper only, reads the recordings, changes nothing (engine.js untouched).
//
//   node featstudy.js [--fee 1.25 --slip 0.5] [--json out.json]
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
let FILTER = null;
const orig = Engine.prototype.placeBuy;
Engine.prototype.placeBuy = function (t, suffix, extra = {}) {
  const f = features(t, t.lastTrade);
  if (FILTER && !FILTER(f)) return;            // not a skip-forever: the coin may still qualify later
  return orig.call(this, t, suffix, { ...extra, feat: f });
};
const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false,
  maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000, minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false,
  preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false,
  platformFeePct: +arg('fee', 1.25), baseSlippagePct: +arg('slip', 0.5) };
const X = id => EXITS.find(e => e.id === id).set;
const STRATS = [
  { label: 'broad: 15tx/3SOL, any dip, ≤10m + quick', set: { hotMinTxns: 15, hotMinBuySol: 3, hotDipMin: 0, hotDipMax: 100, maxAgeSec: 600, ...X('quick') } },
  { label: 'broad dip: 15tx/3SOL, dip 5-40, ≤10m + quick', set: { hotMinTxns: 15, hotMinBuySol: 3, hotDipMin: 5, hotDipMax: 40, maxAgeSec: 600, ...X('quick') } },
  { label: 'V2.4 entry + quick', set: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900, ...X('quick') } },
];
const run = (rs, s) => runVariant(rs, BASE, { name: s.label, set: s.set }, [], {}).exits;
const P = x => x.pnlSol / 0.15 * 100;
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
const shr = a => { const m = mean(a), n = a.length; if (n < 2) return -1e9; const sd = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1)); return m - sd / Math.sqrt(n); };
const f1 = x => (x >= 0 ? '+' : '') + x.toFixed(1);
const MINK = +arg('min-kept', 30);

const tA = rows[0].ts, tB = rows.findLast(r => r.tx === 'buy' || r.tx === 'sell').ts;
const out = { fee: BASE.platformFeePct, slip: BASE.baseSlippagePct, splits: {} };
for (const SPLIT of [0.6, 0.5]) {
  const cut = tA + (tB - tA) * SPLIT, train = rows.filter(r => r.ts < cut), test = rows.filter(r => r.ts >= cut && r.ts <= tB);
  console.log(`\n===== split ${SPLIT}: train ${((cut - tA) / 3.6e6).toFixed(1)} h, test ${((tB - cut) / 3.6e6).toFixed(1)} h, fee ${BASE.platformFeePct} slip ${BASE.baseSlippagePct} =====`);
  out.splits[SPLIT] = [];
  for (const s of STRATS) {
    FILTER = null; const tr = run(train, s), te = run(test, s);
    const keys = Object.keys(tr[0]?.entry?.feat || {});
    const cands = [];
    for (const k of keys) {
      const vals = tr.map(x => x.entry.feat[k]).sort((a, b) => a - b);
      for (const q of [...new Set([0.2, 0.33, 0.5, 0.67, 0.8].map(q => vals[Math.floor(q * (vals.length - 1))]))]) for (const dir of ['>=', '<=']) {
        const keep = f => dir === '>=' ? f[k] >= q : f[k] <= q;
        const kept = tr.filter(x => keep(x.entry.feat)).map(P);
        if (kept.length < MINK || kept.length === tr.length) continue;
        cands.push({ desc: `${k} ${dir} ${+q.toFixed(3)}`, k, keep, n: kept.length, m: mean(kept), sc: shr(kept) });
      }
    }
    cands.sort((a, b) => b.sc - a.sc);
    // best AND-pair among the top 6 single filters (different features)
    const top6 = cands.filter((c, i) => cands.findIndex(d => d.k === c.k) === i).slice(0, 6), pairs = [];
    for (let i = 0; i < top6.length; i++) for (let j = i + 1; j < top6.length; j++) {
      const a = top6[i], b = top6[j], keep = f => a.keep(f) && b.keep(f), kept = tr.filter(x => keep(x.entry.feat)).map(P);
      if (kept.length >= MINK) pairs.push({ desc: `${a.desc} AND ${b.desc}`, keep, n: kept.length, m: mean(kept), sc: shr(kept) });
    }
    pairs.sort((a, b) => b.sc - a.sc);
    const picks = [...top6.slice(0, 3), ...pairs.slice(0, 1)];
    console.log(`\n${s.label}\n  no filter: train n=${tr.length} ${f1(mean(tr.map(P)))}%   TEST n=${te.length} ${f1(mean(te.map(P)))}%/trade`);
    // market-gate cross-check: TEST trades split by 5-min market flow vs the TRAIN per-minute median (no re-run)
    const mv = []; for (let T = tA + 300000; T < cut; T += 60000) mv.push(mflow(T)); mv.sort((a, b) => a - b); const thr = mv[Math.floor(mv.length / 2)];
    const calm = te.filter(x => x.entry.feat.mktFlow5 <= thr).map(P), dump = te.filter(x => x.entry.feat.mktFlow5 > thr).map(P);
    console.log(`  market gate (flow ≤ ${thr.toFixed(3)}): TEST calm n=${calm.length} ${f1(mean(calm))}%  vs dumping n=${dump.length} ${f1(mean(dump))}%/trade`);
    const res = { strat: s.label, gate: { thr, calmN: calm.length, calm: mean(calm), dumpN: dump.length, dump: mean(dump) }, train: { n: tr.length, m: mean(tr.map(P)) }, test: { n: te.length, m: mean(te.map(P)) }, picks: [] };
    for (const c of picks) {
      FILTER = c.keep; const tf = run(test, s); FILTER = null;
      const tm = mean(tf.map(P));
      console.log(`  ${tf.length >= 15 && tm > 0 ? '✅' : '❌'} keep ${c.desc}\n       train n=${c.n} ${f1(c.m)}% (shrunk ${f1(c.sc)})  →  TEST n=${tf.length} ${f1(tm)}%/trade`);
      res.picks.push({ rule: c.desc, trainN: c.n, trainM: c.m, trainShrunk: c.sc, testN: tf.length, testM: tm });
    }
    out.splits[SPLIT].push(res);
  }
}
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
