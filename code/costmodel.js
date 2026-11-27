// Realistic cost model check (Nov 24, idea 7).
// 1) Measures how far price moves during a realistic ~1.5 s bot delay at entry and exit (from the recordings),
//    vs what the engine assumes (buy fills at the next trade, sell fills instantly at the trigger trade).
// 2) Re-runs the best fixed rule on TEST with fee/slippage split into: per-side fee F, base slippage S.
//    F: 0.95 = engine today; 1.25 = pump.fun curve fee only (own bot, direct); 2.15 = pump.fun 1.25 + ~0.9 terminal (Axiom-type).
//   node costmodel.js [--split 0.6] [--lag 1500]
import { runVariant } from './replay.js';
import { EXITS } from './search.js';
import { Engine } from './engine.js';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const SPLIT = +arg('split', 0.6), LAG = +arg('lag', 1500);
const rows = [], seen = new Set();
for (const d of ['data/ticks', 'data-v3/ticks']) for (const f of fs.readdirSync(path.join(DIR, d)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)))
  for (const l of fs.readFileSync(path.join(DIR, d, f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } if (r.tx === 'v3pick') continue;
    const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' ? 'c' + r.mint : r.tx + r.mint + (r.tr || '') + (r.sol ?? '') + (r.mc ?? ''); if (seen.has(k)) continue; seen.add(k); rows.push(r); }
rows.sort((a, b) => a.ts - b.ts);
const tA = rows[0].ts, tB = rows.at(-1).ts, test = rows.filter(r => r.ts >= tA + (tB - tA) * SPLIT);
const byMint = new Map(); for (const r of test) if ((r.tx === 'buy' || r.tx === 'sell') && r.mc) { let a = byMint.get(r.mint); if (!a) byMint.set(r.mint, a = []); a.push(r); }
const mcAt = (mint, ts) => { const a = byMint.get(mint) || []; let m = null; for (const r of a) { if (r.ts > ts) break; m = r.mc; } return m; };

// instrument: signal price, fill price, exit price
let sig = [], ex = [];
const oPB = Engine.prototype.placeBuy, oFill = Engine.prototype.fill, oSell = Engine.prototype.sell;
Engine.prototype.placeBuy = function (t, ...a) { const r = oPB.call(this, t, ...a); const o = this.pending.get(t.mint); if (o) { o._ts = t.lastTrade; o._mc = t.mcapSol; } return r; };
Engine.prototype.fill = function (o, t) { if (o.side === 'buy' && o._ts) sig.push({ mint: t.mint, ts: o._ts, mc: o._mc, fillMc: t.mcapSol, fillLag: t.lastTrade - o._ts }); return oFill.call(this, o, t); };
Engine.prototype.sell = function (p, t, pct, reason) { ex.push({ mint: t.mint, ts: t.lastTrade, mc: t.mcapSol, reason }); return oSell.call(this, p, t, pct, reason); };

const BASE = { v21: true, startingBalance: 1000, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false, maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000,
  minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false, preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false };
const EN = { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, hotMinBuyers: 8 };
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
console.log(`split ${SPLIT}: TEST = last ${((tB - tA) * (1 - SPLIT) / 3.6e6).toFixed(1)} h, lag ${LAG} ms`);
for (const exId of ['quick', 'wave-quick']) {
  const exit = EXITS.find(e => e.id === exId);
  sig = []; ex = [];
  runVariant(test, { ...BASE }, { name: '', set: { ...EN, ...exit.set } }, [], {});
  const bFill = sig.map(s => (s.fillMc / s.mc - 1) * 100), bLag = sig.map(s => { const m = mcAt(s.mint, s.ts + LAG); return m ? (m / s.mc - 1) * 100 : 0; });
  const sLag = ex.map(s => { const m = mcAt(s.mint, s.ts + LAG); return m ? (m / s.mc - 1) * 100 : 0; });
  console.log(`\n[${exId}] entries ${sig.length}: engine fill vs signal mean ${mean(bFill).toFixed(2)}% (median ${med(bFill).toFixed(2)}%, median lag ${med(sig.map(s => s.fillLag))} ms); price ${LAG} ms after signal mean ${mean(bLag).toFixed(2)}% (median ${med(bLag).toFixed(2)}%)`);
  console.log(`   exits ${ex.length}: price ${LAG} ms after the sell trigger vs engine fill: mean ${mean(sLag).toFixed(2)}% (median ${med(sLag).toFixed(2)}%)`);
  const byR = {}; for (let i = 0; i < ex.length; i++) { const k = ex[i].reason.replace(/[-+]?\d.*$/, '').trim().slice(0, 18); (byR[k] ||= []).push(sLag[i]); }
  console.log('   by exit reason: ' + Object.entries(byR).map(([k, v]) => `${k} n=${v.length} ${mean(v).toFixed(1)}%`).join(' | '));
  const line = [];
  for (const F of [0.95, 1.25, 2.15]) for (const S of [0, 0.5, 1.5]) {
    const r = runVariant(test, { ...BASE, platformFeePct: F, baseSlippagePct: S }, { name: '', set: { ...EN, ...exit.set } }, [], {});
    line.push(`fee ${F} slip ${S}: n=${r.closed} ${(r.perTrade / 0.15 * 100).toFixed(1)}%/trade`);
  }
  console.log('   ' + line.join('\n   '));
}
