// Backtester: replays the recorded feed (data/ticks/*.jsonl) through the real engine with different settings,
// on recorded time, and compares the results. Paper only, nothing is sent anywhere.
//
//   node replay.js                      -> all recorded days, the built-in variants below
//   node replay.js --days 2026-11-24    -> only those days (comma-separated)
//   node replay.js --json out.json      -> also save results as JSON
//   node replay.js --v3                 -> V3 picks (from data-v3/ticks): exit rules × V3 score levels
//
// Limits: only coins the main bot streamed have trade data (V2.1's choices), and the Helius holder check and
// fees check are not replayed (they need live calls). Use it to compare EXITS and DIP DEPTHS on the same coins.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine, setClock, parseWallets } from './engine.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const arg = k => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const V3 = process.argv.includes('--v3');
const DATA = path.join(DIR, arg('data') || (V3 ? 'data-v3' : 'data'));
const TICKS = arg('ticks') || path.join(DATA, 'ticks');

// ---- settings to compare (each = V2.1's saved settings + these changes) ----
export const VARIANTS = [
  { name: 'V2.1 (baseline)', set: {} },
  { name: 'Momentum exit (V2.3)', set: { momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: -6 } },
  { name: 'Momentum exit, faster (30s, -4%)', set: { momentumExitSec: 30, momentumNeedPct: 6, momentumCutPct: -4 } },
  { name: 'Stop -15%', set: { hardStopPct: -15 } },
  { name: 'Stop -25%', set: { hardStopPct: -25 } },
  { name: 'Dip 30%', set: { dipPct: 30, dipMaxPct: 60, dipWindowMin: 8, maxAgeSec: 600 } },
  { name: 'Dip 38% (V2.2 entry)', set: { dipPct: 38, dipMaxPct: 65, dipWindowMin: 8, maxAgeSec: 600 } },
  { name: 'Half at 2x (V2.2 exit)', set: { takeProfits: [{ at: 100, sell: 50 }, { at: 200, sell: 25 }] } },
  { name: 'Sell 75% before migration', set: { preMigrationSellPct: 75, clipOnMigrationPct: 0 } },
  { name: 'Break-even lock at +15%', set: { breakevenAfterPct: 15 } },
];

// exit rules to try on V3's picks (entry = right at the pick, like the live V3 bot)
export const V3_VARIANTS = [
  { name: 'As run: V2.1 exits', set: {} },
  { name: 'Stop -10%', set: { hardStopPct: -10 } },
  { name: 'Stop -15%', set: { hardStopPct: -15 } },
  { name: 'Momentum exit (45s)', set: { momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: -6 } },
  { name: 'Sell all at +30%, stop -15%', set: { takeProfits: [{ at: 30, sell: 100 }], hardStopPct: -15 } },
  { name: 'Sell all at +50%, stop -20%', set: { takeProfits: [{ at: 50, sell: 100 }] } },
  { name: 'Half at +30%, stop -12%, momentum', set: { takeProfits: [{ at: 30, sell: 50 }, { at: 100, sell: 25 }], hardStopPct: -12, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: -6 } },
  { name: 'No management (hold 15 min)', set: { takeProfits: [], hardStopPct: -99, breakevenAfterPct: 0, timeStopMin: 15, deadMin: 15 } },
];

function loadTicks(days) {
  let files = [];
  try { files = fs.readdirSync(TICKS).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort(); } catch {}
  if (days) files = files.filter(f => days.includes(f.slice(0, 10)));
  const rows = [];
  for (const f of files) for (const l of fs.readFileSync(path.join(TICKS, f), 'utf8').split('\n')) { if (!l) continue; try { rows.push(JSON.parse(l)); } catch {} }
  rows.sort((a, b) => a.ts - b.ts);
  return { rows, files };
}
const toMsg = r => ({ txType: r.tx, mint: r.mint, traderPublicKey: r.tr, solAmount: r.sol, marketCapSol: r.mc, vSolInBondingCurve: r.v,
  newTokenBalance: r.nb, initialBuy: r.ib, name: r.n, symbol: r.s, uri: r.uri, pool: r.pool, signature: r.tx === 'migrate' ? 'x' : undefined });

export function runVariant(rows, base, v, wallets, walletStats, minPickScore = null) {
  let T = rows[0]?.ts || Date.now();
  setClock(() => T);
  const e = new Engine({ config: { v21: true, ...base, ...v.set, paused: false } });
  e.log = () => {};
  e.setWallets(wallets); e.setWalletRecord(walletStats || {});
  e.solUsd = 150;
  const exits = []; let buys = 0;
  e.onEvent = ev => { if (ev.type === 'exit') exits.push(ev); if (ev.type === 'buy') buys++; };
  let lastHK = T;
  for (const r of rows) {
    T = r.ts;
    if (r.solUsd) { e.solUsd = r.solUsd; continue; }
    while (T - lastHK >= 2000) { lastHK += 2000; const keep = T; T = lastHK; e.housekeeping(); T = keep; }
    const m = toMsg(r);
    try {
      if (r.tx === 'create') e.onNewToken(m);
      else if (r.tx === 'buy' || r.tx === 'sell') e.onTrade(m);
      else if (r.tx === 'migrate') e.onMigration(m);
      else if (r.tx === 'v3pick' && minPickScore != null && r.score >= minPickScore) e.v3Pick(r.mint, r.score, 'replay');
    } catch {}
  }
  // value anything still open at its last price
  let openValue = 0, openCost = 0;
  for (const p of e.positions.values()) { const t = e.tokens.get(p.mint); if (t) { openValue += e.value(p, t); openCost += p.cost - (p.realized || 0); } }
  setClock(null);
  const W = exits.filter(x => x.pnlSol > 0), L = exits.filter(x => x.pnlSol <= 0);
  const sum = a => a.reduce((s, x) => s + x.pnlSol, 0);
  return { name: v.name, buys, closed: exits.length, wins: W.length, winRate: exits.length ? W.length / exits.length : 0,
    pnl: sum(exits), avgWin: W.length ? sum(W) / W.length : 0, avgLoss: L.length ? sum(L) / L.length : 0,
    perTrade: exits.length ? sum(exits) / exits.length : 0, worst: exits.length ? Math.min(...exits.map(x => x.pnlPct)) : 0,
    exits, open: e.positions.size, openPnl: openValue - openCost, endEquity: e.equityNow() };
}

async function main() {
  const days = arg('days') ? arg('days').split(',') : null;
  const { rows, files } = loadTicks(days);
  if (!rows.length) { console.log(`No recorded ticks in ${TICKS} yet. The main bot records them while it runs.`); return; }
  let base = {}; try { base = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).config || {}; } catch {}
  base = { ...base, startingBalance: 1.5, economy: false, paused: false };   // replay sees only recorded coins anyway
  if (V3) Object.assign(base, { v3Mode: true, entryMode: 'chase', maxOpen: 99, startingBalance: 1000, minMcapUsd: 1500, maxMcapUsd: 15000, maxAgeSec: 900 });   // every pick gets traded, V3's live limits
  // --set key=value,key=value  -> extra changes applied to every variant (e.g. --set entryScore=50)
  if (arg('set')) for (const kv of arg('set').split(',')) { const [k, v] = kv.split('='); base[k] = isNaN(+v) ? v : +v; }
  let wallets = []; try { wallets = parseWallets(fs.readFileSync(path.join(DIR, 'wallets.json'), 'utf8')); } catch {}
  let stats = {}; try { stats = JSON.parse(fs.readFileSync(path.join(DIR, 'data', 'wallet-stats.json'), 'utf8')); } catch {}
  const hours = (rows[rows.length - 1].ts - rows[0].ts) / 3600e3;
  console.log(`Replaying ${rows.length.toLocaleString()} feed messages from ${files.join(', ')} (${hours.toFixed(1)} h), ${wallets.length} wallets\n`);
  const out = [];
  if (V3) {
    const picks = rows.filter(r => r.tx === 'v3pick').map(r => r.score).sort((a, b) => a - b);
    if (!picks.length) { console.log('No V3 picks recorded yet.'); return; }
    const q = p => picks[Math.min(picks.length - 1, Math.floor(picks.length * p))];
    const bands = [['all picks', picks[0]], [`score ≥ ${q(0.5)} (top half)`, q(0.5)], [`score ≥ ${q(0.75)} (top quarter)`, q(0.75)]];
    console.log(`${picks.length} V3 picks recorded (scores ${picks[0]}–${picks[picks.length - 1]}). Each pick bought at the pick with 0.15 SOL, engine fees + slippage.\n`);
    for (const [label, min] of bands) {
      console.log(`— ${label} —`);
      for (const v of V3_VARIANTS) {
        const r = runVariant(rows, { ...base, baseSize: 0.15, convictionSize: 0.15 }, v, wallets, stats, min); r.band = label; out.push(r);
        console.log(`  ${r.name.padEnd(36)} trades ${String(r.closed).padStart(3)}  win ${(r.winRate * 100).toFixed(0).padStart(3)}%  P&L ${(r.pnl >= 0 ? '+' : '') + r.pnl.toFixed(3)} SOL  per trade ${(r.perTrade >= 0 ? '+' : '') + r.perTrade.toFixed(4)}  avg win ${r.avgWin.toFixed(3)}  avg loss ${r.avgLoss.toFixed(3)}${r.open ? `  (+${r.open} open)` : ''}`);
      }
      console.log('');
    }
    if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ files, hours, results: out }, null, 1));
    return;
  }
  for (const v of VARIANTS) {
    const r = runVariant(rows, base, v, wallets, stats); out.push(r);
    console.log(`${r.name.padEnd(36)} trades ${String(r.closed).padStart(3)}  win ${(r.winRate * 100).toFixed(0).padStart(3)}%  P&L ${(r.pnl >= 0 ? '+' : '') + r.pnl.toFixed(3)} SOL  per trade ${(r.perTrade >= 0 ? '+' : '') + r.perTrade.toFixed(4)}  avg win ${r.avgWin.toFixed(3)}  avg loss ${r.avgLoss.toFixed(3)}  worst ${r.worst.toFixed(0)}%${r.open ? `  (+${r.open} open)` : ''}`);
  }
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ files, hours, results: out }, null, 1));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
