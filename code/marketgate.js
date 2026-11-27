// Market gate study (Nov 24, idea 9 – "bad-trade clusters").
// 1) Do losses cluster in time? Runs the best known rule over ALL data and checks streaks / 30-min windows vs a shuffle.
// 2) Tests fleet-wide "don't enter now" gates, picked on TRAIN, judged on TEST (splits 0.6 and 0.5):
//    streak  – after L losing trades in a row, no new entries for P min
//    flow    – market-wide SOL sold / SOL bought over the last W min (all recorded coins) above the train quantile q
//    sol     – SOL/USD fell more than X% in the last 30 min
// Paper only. Gates wrap Engine.placeBuy/sell inside this process (engine.js is untouched).
//   node marketgate.js [--fee 1.25 --slip 0.5] [--json out.json]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { Engine } from './engine.js';
import { runVariant } from './replay.js';
import { EXITS } from './search.js';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const FEE = +arg('fee', 1.25), SLIP = +arg('slip', 0.5);

const rows = [], seen = new Set();
for (const d of ['data/ticks', 'data-v3/ticks']) { let fl = []; try { fl = fs.readdirSync(path.join(DIR, d)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch {}
  for (const f of fl) for (const l of fs.readFileSync(path.join(DIR, d, f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if (r.tx === 'v3pick') continue; const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' || r.tx === 'migrate' ? r.tx + r.mint : `${r.tx}${r.mint}${r.tr}${r.sol}${r.mc}`;
    if (seen.has(k)) continue; seen.add(k); rows.push(r); } }
rows.sort((a, b) => a.ts - b.ts);
const tA = rows[0].ts, tB = rows.at(-1).ts;

// market-wide flow index (prefix sums over all recorded buys/sells)
const fT = [], fB = [], fS = []; let cb = 0, cs = 0;
for (const r of rows) if ((r.tx === 'buy' || r.tx === 'sell') && r.sol) { if (r.tx === 'buy') cb += r.sol; else cs += r.sol; fT.push(r.ts); fB.push(cb); fS.push(cs); }
const idx = T => { let lo = 0, hi = fT.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (fT[m] <= T) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
const flowRatio = (T, W) => { const i = idx(T), j = idx(T - W * 60000); if (i < 0) return 1; const b = fB[i] - (j >= 0 ? fB[j] : 0), s = fS[i] - (j >= 0 ? fS[j] : 0); return s / (b + 1); };
const solRows = rows.filter(r => r.solUsd);
const solDrop = T => { let now = null, past = null; for (const r of solRows) { if (r.ts <= T - 30 * 60000) past = r.solUsd; if (r.ts <= T) now = r.solUsd; else break; } return now && past ? (now / past - 1) * 100 : 0; };

let GATE = null;
const oPB = Engine.prototype.placeBuy, oSell = Engine.prototype.sell;
Engine.prototype.sell = function (p, t, pct, reason) { const r = oSell.call(this, p, t, pct, reason);
  if (!this.positions.has(p.mint) && !p._logged) { p._logged = 1; (this._closed ||= []).push({ ts: t.lastTrade, win: p.realized > p.cost }); } return r; };
Engine.prototype.placeBuy = function (t, ...a) {
  const T = t.lastTrade;
  if (GATE) { const g = GATE;
    if (g.kind === 'streak') { const c = this._closed || []; if (c.length >= g.L && c.slice(-g.L).every(x => !x.win) && T - c.at(-1).ts < g.P * 60000) return; }
    if (g.kind === 'flow' && flowRatio(T, g.W) > g.thr) return;
    if (g.kind === 'sol' && solDrop(T) < -g.X) return; }
  return oPB.call(this, t, ...a);
};

const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false, maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000,
  minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false, preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false, platformFeePct: FEE, baseSlippagePct: SLIP };
const ENTRIES = { best: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, hotMinBuyers: 8 },
  v24: { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40 } };
const run = (rs, en, ex, gate) => { GATE = gate; const r = runVariant(rs, { ...BASE }, { name: '', set: { ...ENTRIES[en], ...EXITS.find(e => e.id === ex).set } }, [], {}); GATE = null;
  return { n: r.closed, pt: r.closed ? r.exits.reduce((s, x) => s + x.pnlPct, 0) / r.closed : 0, exits: r.exits }; };
const f1 = x => (x >= 0 ? '+' : '') + x.toFixed(1);
const out = { fee: FEE, slip: SLIP, hours: (tB - tA) / 3.6e6 };
console.log(`data ${out.hours.toFixed(1)} h, fee ${FEE} slip ${SLIP}`);

// ---- 1) clustering on all data
for (const [en, ex] of [['best', 'wave-quick'], ['v24', 'quick']]) {
  const r = run(rows, en, ex, null); const e = r.exits.sort((a, b) => a.t - b.t), p = e.map(x => x.pnlPct);
  const m = p.reduce((a, b) => a + b, 0) / p.length; let num = 0, den = 0; for (let i = 0; i < p.length; i++) { den += (p[i] - m) ** 2; if (i) num += (p[i] - m) * (p[i - 1] - m); }
  const aw = [], al = []; for (let i = 1; i < e.length; i++) (e[i - 1].pnlPct > 0 ? aw : al).push(e[i].pnlPct > 0 ? 1 : 0);
  const winSum = arr => { const b = new Map(); arr.forEach((v, i) => { const k = Math.floor(e[i].t / 1.8e6); b.set(k, (b.get(k) || 0) + v); }); const s = [...b.values()]; const mm = s.reduce((a, c) => a + c, 0) / s.length; return s.reduce((a, c) => a + (c - mm) ** 2, 0) / s.length; };
  const vReal = winSum(p); let more = 0; for (let k = 0; k < 500; k++) { const q = [...p].sort(() => Math.random() - 0.5); if (winSum(q) >= vReal) more++; }
  const line = `[${en}+${ex}] all data n=${p.length} mean ${f1(m)}%/trade | lag-1 autocorr ${(num / den).toFixed(2)} | win rate after a win ${(aw.reduce((a, b) => a + b, 0) / (aw.length || 1) * 100).toFixed(0)}% (n=${aw.length}) vs after a loss ${(al.reduce((a, b) => a + b, 0) / (al.length || 1) * 100).toFixed(0)}% (n=${al.length}) | 30-min window clustering p=${(more / 500).toFixed(2)}`;
  console.log(line); out['cluster_' + en] = line;
}

// ---- 2) gates: pick on TRAIN, judge on TEST
const flowQ = (rs, W, q) => { const v = []; for (let T = rs[0].ts + W * 60000; T < rs.at(-1).ts; T += 60000) v.push(flowRatio(T, W)); v.sort((a, b) => a - b); return v[Math.floor(v.length * q)]; };
for (const SPLIT of [0.6, 0.5]) {
  const cut = tA + (tB - tA) * SPLIT, train = rows.filter(r => r.ts < cut), test = rows.filter(r => r.ts >= cut);
  console.log(`\n=== split ${SPLIT}: train ${((cut - tA) / 3.6e6).toFixed(1)} h, test ${((tB - cut) / 3.6e6).toFixed(1)} h`);
  const gates = [null];
  for (const L of [2, 3]) for (const P of [10, 20, 30]) gates.push({ kind: 'streak', L, P, id: `streak ${L}L/${P}m` });
  for (const W of [5, 10]) for (const q of [0.5, 0.67, 0.8]) gates.push({ kind: 'flow', W, thr: flowQ(train, W, q), id: `flow ${W}m >q${q}` });
  for (const X of [0.5, 1]) gates.push({ kind: 'sol', X, id: `SOL −${X}%/30m` });
  for (const [en, ex] of [['best', 'wave-quick'], ['v24', 'quick']]) {
    const res = gates.map(g => ({ g, tr: run(train, en, ex, g), te: run(test, en, ex, g) }));
    const base = res[0]; const cand = res.slice(1).filter(x => x.tr.n >= Math.max(15, base.tr.n * 0.4)).sort((a, b) => b.tr.pt - a.tr.pt);
    console.log(`[${en}+${ex}] no gate: train n=${base.tr.n} ${f1(base.tr.pt)}% | TEST n=${base.te.n} ${f1(base.te.pt)}%`);
    for (const x of res.slice(1)) console.log(`   ${x.g.id.padEnd(16)} train n=${String(x.tr.n).padStart(3)} ${f1(x.tr.pt).padStart(6)}% | TEST n=${String(x.te.n).padStart(3)} ${f1(x.te.pt).padStart(6)}%`);
    const pick = cand[0];
    const s = pick ? `PICKED on train: ${pick.g.id} → TEST n=${pick.te.n} ${f1(pick.te.pt)}%/trade (vs ${f1(base.te.pt)} no gate)` : 'no gate kept enough train trades';
    console.log('   ' + s); out[`split${SPLIT}_${en}`] = { base: [base.te.n, base.te.pt], pick: pick ? [pick.g.id, pick.te.n, pick.te.pt] : null,
      all: res.slice(1).map(x => [x.g.id, x.tr.n, +x.tr.pt.toFixed(2), x.te.n, +x.te.pt.toFixed(2)]) };
  }
}
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
