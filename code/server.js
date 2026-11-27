// Swaggy Bot – local server. Run: node server.js   (or: node server.js --demo)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine, parseWallets } from './engine.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const DEMO = process.argv.includes('--demo');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const PORT = Number(arg('port', process.env.PORT)) || 4321;
const DATA_NAME = String(arg('data', 'data')).replace(/[^A-Za-z0-9_-]/g, '') || 'data';   // each bot gets its own data folder
const PROFILE = arg('profile', '');
const BOT_NAME = arg('name', ({ v22: 'V2.2', v23: 'V2.3', v3: 'V3' })[PROFILE] || 'V2.1');
const MAIN = DATA_NAME === 'data';            // the main bot also runs V3, the X tracker and starts the side bots
const STORE = path.join(dir, DATA_NAME, DEMO ? 'demo-state.json' : 'state.json');

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Node 22 or newer is required (it has WebSocket built in). Get it from https://nodejs.org');
  process.exit(1);
}

let store = {};
try { store = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch {}
const engine = new Engine(store);
engine.botName = BOT_NAME; engine.dataDir = path.join(dir, DATA_NAME);
engine.recordTicks = (MAIN || PROFILE === 'v3') && !DEMO;   // main bot + V3 save the raw feed for backtests (<data>/ticks)
// V2.2 = the 16-trader playbook settings, applied once to a fresh V2.2 account (later changes in Settings are kept)
// V2.3 = V2.1's exact settings + one change: the "no momentum" early exit (a clean test of just that)
if (PROFILE === 'v23' && !engine.config.v23) {
  Object.assign(engine.config, { startingBalance: 1.5, dailyGoalSol: 0.1, baseSize: 0.15, convictionSize: 0.3,
    momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: -6, v23: true });
  engine.balance = 1.5;
}
// V3 = the self-learning bot: buys the learner's top-10% picks (V2.1's dip entry and exits), wallets only matter through the model
if (PROFILE === 'v3' && !engine.config.v3) {
  Object.assign(engine.config, { startingBalance: 1.5, dailyGoalSol: 0.1, baseSize: 0.15, convictionSize: 0.15, v3Mode: true,
    maxAgeSec: 900, dipWindowMin: 8, v3: true });
  engine.balance = 1.5;
}
// V2.4 = "hot + dip" only (Nov 23 entry study): busy coin pulled back 20-40% from its peak, the study's exits.
// Reads the main bot's recorded trades as its feed, so it sees far more coins at no extra data cost.
if (PROFILE === 'v24' && !engine.config.v24) {
  Object.assign(engine.config, { startingBalance: 1.5, dailyGoalSol: 0.1, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip',
    hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, minMcapUsd: 2000, maxMcapUsd: 80000, minAgeSec: 20, maxAgeSec: 900, maxOpen: 4,
    hardStopPct: -15, breakevenAfterPct: 0, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0,
    takeProfits: [{ at: 50, sell: 100 }], timeStopMin: 15, addOnDip: false, v24: true });
  engine.balance = 1.5;
}
// V2.5 = V2.4 exactly + the market gate (Nov 24 overnight study): no new buys while, over the last 5 min, SOL sold / SOL bought
// across all recorded coins is above 1.16 (median of the recorded data, frozen on Nov 24 for an honest live test).
if (PROFILE === 'v25' && !engine.config.v25) {
  Object.assign(engine.config, { startingBalance: 1.5, dailyGoalSol: 0.1, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip',
    hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, minMcapUsd: 2000, maxMcapUsd: 80000, minAgeSec: 20, maxAgeSec: 900, maxOpen: 4,
    hardStopPct: -15, breakevenAfterPct: 0, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0,
    takeProfits: [{ at: 50, sell: 100 }], timeStopMin: 15, addOnDip: false,
    marketGateMin: 5, marketGateMax: 1.16, marketGateMinTrades: 20, v25: true });
  engine.balance = 1.5;
}
// V2.6 = experimental paper bot started by the hourly improvement run (Nov 24, 20 UTC): the one rule that passed the
// walk-forward search on BOTH splits (search.js --entry-delay 3 --fee 1.25 --slip 0.5 --select shrunk --min-train-n 30):
// 15+ trades & 3+ SOL bought in the last 60 s, 10-25% below peak, coin age <= 3 min, 'quick' exits. Live holder check (bundleFilter)
// stays on = the real entry delay. Costs: direct-bot model (fee 1.25%/side, base slippage 0.5%), NOT the engine default, so its
// numbers are not directly comparable with V2.4/V2.5. Reads the recorder feed (no extra data cost). Do not retune mid-test.
if (PROFILE === 'v26' && !engine.config.v26) {
  Object.assign(engine.config, { startingBalance: 1.5, dailyGoalSol: 0.1, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip',
    hotMinTxns: 15, hotMinBuySol: 3, hotDipMin: 10, hotDipMax: 25, hotMinBuyers: 0, minMcapUsd: 1000, maxMcapUsd: 200000, minAgeSec: 10, maxAgeSec: 180, maxOpen: 8,
    hardStopPct: -15, breakevenAfterPct: 0, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0,
    takeProfits: [{ at: 50, sell: 100 }], timeStopMin: 15, addOnDip: false, platformFeePct: 1.25, baseSlippagePct: 0.5, v26: true });
  engine.balance = 1.5;
}
// V2.7 = V2.6's rule + frozen trade scorer (v27-model.json, ridge on 14 entry features, top 20% kept), quick exits.
// Started Nov 25 late evening for one last time-boxed test: judged at 150 trades (stop unless its range heads above zero).
if (PROFILE === 'v27' && !engine.config.v27) {
  Object.assign(engine.config, { startingBalance: 1.5, dailyGoalSol: 0.1, baseSize: 0.15, convictionSize: 0.15, entryMode: 'hotdip',
    hotMinTxns: 15, hotMinBuySol: 3, hotDipMin: 10, hotDipMax: 25, hotMinBuyers: 0, minAgeSec: 10, maxAgeSec: 180, minMcapUsd: 1000, maxMcapUsd: 200000, maxOpen: 8,
    hardStopPct: -15, breakevenAfterPct: 0, momentumExitSec: 45, momentumNeedPct: 8, momentumCutPct: 0, takeProfits: [{ at: 50, sell: 100 }], timeStopMin: 15,
    addOnDip: false, bundleFilter: true, platformFeePct: 1.25, baseSlippagePct: 0.5,
    marketGateMin: 5, marketGateMax: 1e9, marketGateMinTrades: 0,   // track market flow (a scorer feature) without gating on it
    v27: true });
  engine.balance = 1.5;
}
if (PROFILE === 'v27') { try { engine.scorer = JSON.parse(fs.readFileSync(path.join(dir, 'v27-model.json'), 'utf8')); engine.log(`Trade scorer loaded (${engine.scorer.trainedOn}); buying only its top 20%`, 'info'); } catch (e) { engine.log('V2.7: could not load v27-model.json – not trading', 'warn'); engine.config.paused = true; } }
if (PROFILE === 'v24' || PROFILE === 'v25' || PROFILE === 'v26' || PROFILE === 'v27') engine.tailTicksDir = path.join(dir, 'data', 'ticks');
if (MAIN && engine.config.recordAllSec === undefined) Object.assign(engine.config, { recordAllSec: 120, recordBudgetSol: 0.05 });   // research recorder, approved budget
if (PROFILE === 'v22' && !engine.config.v22) {
  Object.assign(engine.config, {
    dipPct: 38, dipMaxPct: 65, dipWindowMin: 8,          // wait for a 38% dip (they use 40-70%), give it time to come
    maxAgeSec: 600,                                       // deeper dips take longer: allow coins up to 10 min old
    preMigrationSellPct: 75, preMigrationAt: 0.85,        // sell most before migration, not into it
    clipOnMigrationPct: 0,
    takeProfits: [{ at: 100, sell: 50 }, { at: 200, sell: 25 }],   // cover initials at 2x
    bundleMaxHolderPct: 8,                                // one wallet may hold at most 8% (was 10%)
    minFeesSol: 0.4,                                      // real-volume filter: at least ~0.4 SOL of trading fees paid
    v22: true,
  });
}
engine.config.maxTrackedWallets = Math.max(engine.config.maxTrackedWallets || 0, 3000);

// Auto-import a wallet list: drop his Discord "message.txt" (or wallets.json / wallets.txt) into this folder,
// or leave it in Downloads. Re-imported whenever the file changes.
import os from 'node:os';
function autoImportWallets() {
  const candidates = ['wallets.json', 'wallets.txt', 'message.txt'].map(f => path.join(dir, f))
    .concat(['message.txt', 'message (1).txt', 'message (2).txt'].map(f => path.join(os.homedir(), 'Downloads', f)));
  for (const f of candidates) {
    let st; try { st = fs.statSync(f); } catch { continue; }
    const list = parseWallets(fs.readFileSync(f, 'utf8'));
    if (!list.length) continue;
    if (store.walletFile === f && store.walletMtime === st.mtimeMs && engine.wallets.size) return;
    engine.setWallets(list);
    engine.walletFile = f; engine.walletMtime = st.mtimeMs;
    engine.log(`Imported ${engine.wallets.size} tracked wallets from ${path.basename(f)}${list.length > engine.wallets.size ? ` (first ${engine.wallets.size} of ${list.length})` : ''}`, 'info');
    return;
  }
}
if (!DEMO) autoImportWallets();

if (DEMO) (await import('./demo.js')).startDemo(engine);
else { (await import('./live.js')).startLive(engine);
    if (MAIN) { (await import('./learn.js')).startLearner(engine, dir); (await import('./xtrack.js')).startX(engine); }
    // V3 trading bot: its own learner snapshots, the main bot's trained model, trades the top picks
    if (PROFILE === 'v3') (await import('./learn.js')).startLearner(engine, dir, { dataDir: engine.dataDir, modelFile: path.join(dir, 'data', 'model.json'), retrain: false, trade: true, pickTopPct: 10 });
    { const b = await import('./bundle.js');
      // pre-buy checks: holders (Helius) + real volume (fees paid, from Dexscreener); both fail open
      engine.bundleCheck = async mint => {
        const c = engine.config;
        const [h, fee] = await Promise.all([
          b.checkBundle(mint, { maxHolderPct: c.bundleMaxHolderPct || 10 }).catch(e => ({ ok: true, error: e.message })),
          c.minFeesSol > 0 ? b.feesPaid(mint, engine.solUsd).catch(() => null) : null,
        ]);
        const r = { ...h };
        if (fee != null) { r.feesSol = fee; if (fee < c.minFeesSol) { r.ok = false; r.reason = [h.reason, `only ${fee.toFixed(2)} SOL fees paid (need ${c.minFeesSol})`].filter(Boolean).join(' · '); } delete r.skipped; }
        return r;
      };
      engine.status.bundle = { checks: 0, blocked: 0, errors: 0, on: !!b.readHeliusKey() }; } }

// ---------- Extras: Mac alerts, keep-awake, reports ----------
import { execFile, spawn } from 'node:child_process';
const MAC = process.platform === 'darwin';
const notify = (title, msg) => { title = title.replace('Swaggy Bot', `Swaggy Bot ${BOT_NAME}`); if (MAC) execFile('osascript', ['-e', `display notification ${JSON.stringify(msg)} with title ${JSON.stringify(title)}`], () => {}); };
if (MAC && !process.argv.includes('--no-caffeinate')) {
  try { spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: false }); engine.log('☕ Keeping your Mac awake while the bot runs (screen can still sleep; keep the lid open)', 'info'); } catch {}
}
const DATA = engine.dataDir;
try { engine.setWalletRecord(JSON.parse(fs.readFileSync(path.join(DATA, DEMO ? 'demo-wallet-stats.json' : 'wallet-stats.json'), 'utf8'))); } catch {}
const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
const day = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const tradesCsv = path.join(DATA, DEMO ? 'demo-trades.csv' : 'trades.csv');
engine.onEvent = e => {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    if (!fs.existsSync(tradesCsv)) fs.writeFileSync(tradesCsv, 'time,date,type,symbol,name,mint,sol,mcap_usd,pnl_sol,pnl_pct,held_min,reason\n');
    fs.appendFileSync(tradesCsv, [new Date(e.t).toISOString(), day(e.t), e.type, e.symbol, e.name, e.mint, (e.sol ?? 0).toFixed(5), Math.round(e.mcapUsd || 0),
      e.pnlSol?.toFixed(5) ?? '', e.pnlPct?.toFixed(1) ?? '', e.heldMin?.toFixed(1) ?? '', e.reason].map(csvCell).join(',') + '\n');
  } catch {}
  if (e.type === 'exit') {
    try {
      // trade journal: everything known at entry + the result, one JSON line per closed trade
      fs.appendFileSync(path.join(DATA, DEMO ? 'demo-journal.jsonl' : 'trade-journal.jsonl'), JSON.stringify({
        closedAt: new Date(e.t).toISOString(), date: day(e.t), symbol: e.symbol, name: e.name, mint: e.mint, cost: e.cost, pnlSol: +e.pnlSol.toFixed(5),
        pnlPct: +e.pnlPct.toFixed(1), heldMin: +e.heldMin.toFixed(1), exitReason: e.reason, peakPct: +(e.peakPct || 0).toFixed(1), clips: e.tpHit,
        migratedAtExit: e.migratedAtExit, entry: e.entry }) + '\n');
      // wallet report cards
      const wf = path.join(DATA, DEMO ? 'demo-wallet-stats.json' : 'wallet-stats.json');
      let ws = {}; try { ws = JSON.parse(fs.readFileSync(wf, 'utf8')); } catch {}
      for (const w of e.entry?.wallets || []) {
        const r = ws[w.a] || (ws[w.a] = { label: w.label, trades: 0, wins: 0, pnlSol: 0 });
        r.trades++; if (e.pnlSol > 0) r.wins++; r.pnlSol = +(r.pnlSol + e.pnlSol).toFixed(5); r.label = w.label;
      }
      fs.writeFileSync(wf, JSON.stringify(ws, null, 1));
      engine.setWalletRecord?.(ws);
    } catch {}
  }
  if (e.type === 'buy') notify('Swaggy Bot · BUY', `$${e.symbol} – ${e.sol} SOL @ $${Math.round(e.mcapUsd).toLocaleString()} MC (${e.reason})`);
  if (e.type === 'clip') notify('Swaggy Bot · took profit', `$${e.symbol} sold ${e.pct}% for ${e.sol.toFixed(3)} SOL (${e.reason})`);
  if (e.type === 'exit') notify(`Swaggy Bot · ${e.pnlSol >= 0 ? 'WIN' : 'LOSS'}`, `$${e.symbol} ${e.pnlSol >= 0 ? '+' : ''}${e.pnlSol.toFixed(3)} SOL (${e.pnlPct.toFixed(0)}%) – ${e.reason}`);
};
const writeSummary = () => {
  try {
    const closed = engine.trades.filter(x => x.closed);
    const byDay = new Map();
    for (const x of closed) { const k = day(x.t); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(x); }
    let out = 'date,closed_trades,wins,win_rate_pct,realized_sol,avg_win_sol,avg_loss_sol,best_sol,worst_sol\n';
    for (const [k, xs] of [...byDay].sort()) {
      const w = xs.filter(x => x.sol > 0), l = xs.filter(x => x.sol <= 0);
      const sum = a => a.reduce((s, x) => s + x.sol, 0);
      out += [k, xs.length, w.length, Math.round(w.length / xs.length * 100), sum(xs).toFixed(4), w.length ? (sum(w) / w.length).toFixed(4) : '',
        l.length ? (sum(l) / l.length).toFixed(4) : '', Math.max(...xs.map(x => x.sol)).toFixed(4), Math.min(...xs.map(x => x.sol)).toFixed(4)].join(',') + '\n';
    }
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(path.join(DATA, DEMO ? 'demo-daily-summary.csv' : 'daily-summary.csv'), out);
  } catch {}
};
setInterval(writeSummary, 5 * 60000);

// Daily report: written for the previous day once the date changes (and on demand via /api/report)
function dailyReport(dateStr) {
  const closed = engine.trades.filter(x => x.closed && day(x.t) === dateStr).sort((a, b) => a.t - b.t);
  const buys = engine.trades.filter(x => x.side === 'BUY' && day(x.t) === dateStr).length;
  const w = closed.filter(x => x.sol > 0), l = closed.filter(x => x.sol <= 0), sum = a => a.reduce((s, x) => s + x.sol, 0);
  const pnl = sum(closed), goal = engine.config.dailyGoalSol || 1;
  const bosses = [0.1, 0.2, 0.4, 0.6, 0.8, 1].filter(f => pnl >= f * goal - 1e-9).length;
  const best = closed.reduce((a, b) => (!a || b.sol > a.sol ? b : a), null), worst = closed.reduce((a, b) => (!a || b.sol < a.sol ? b : a), null);
  const lines = [`# Swaggy Bot report – ${dateStr}`, '',
    `- Buys: ${buys} · closed trades: ${closed.length} (${w.length} wins / ${l.length} losses${closed.length ? `, ${Math.round(w.length / closed.length * 100)}% win rate` : ''})`,
    `- Realized P&L: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} SOL (≈ $${Math.round(pnl * engine.solUsd)})`,
    `- Avg win ${w.length ? '+' + (sum(w) / w.length).toFixed(4) : '–'} · avg loss ${l.length ? (sum(l) / l.length).toFixed(4) : '–'} SOL`,
    `- Best: ${best ? '$' + best.symbol + ' ' + best.sol.toFixed(4) : '–'} · worst: ${worst ? '$' + worst.symbol + ' ' + worst.sol.toFixed(4) : '–'}`,
    `- Bosses slain: ${bosses} of 6 (goal ${goal} SOL) · equity now ${engine.equityNow().toFixed(4)} SOL`, '', '## Closed trades', '',
    ...closed.map(x => `- ${new Date(x.t).toLocaleTimeString()} $${x.symbol}: ${x.sol >= 0 ? '+' : ''}${x.sol.toFixed(4)} SOL (${x.pnlPct.toFixed(0)}%, ${x.heldMin.toFixed(1)}m) – entry ${x.entryReason || ''}, exit ${x.reason}`)];
  const dir2 = path.join(DATA, 'reports'); fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(path.join(dir2, `${DEMO ? 'demo-' : ''}${dateStr}.md`), lines.join('\n') + '\n');
  return { closed: closed.length, wins: w.length, pnl, bosses };
}
let reportDay = day(Date.now());
setInterval(() => {
  const today = day(Date.now());
  if (today !== reportDay) {
    try { const r = dailyReport(reportDay); notify('Swaggy Bot · daily report', `${reportDay}: ${r.closed} trades, ${r.wins} wins, ${r.pnl >= 0 ? '+' : ''}${r.pnl.toFixed(3)} SOL, ${r.bosses}/6 bosses`); } catch {}
    reportDay = today;
  }
}, 60000);

const save = () => { try { fs.mkdirSync(path.dirname(STORE), { recursive: true }); fs.writeFileSync(STORE, JSON.stringify({ ...engine.toStore(), walletFile: engine.walletFile ?? store.walletFile, walletMtime: engine.walletMtime ?? store.walletMtime })); } catch (e) { console.error('save failed', e.message); } };
setInterval(() => engine.housekeeping(), 2000);
setInterval(save, 10000);
process.on('SIGINT', () => { save(); writeSummary(); process.exit(0); });

const clients = new Set();
setInterval(() => {
  if (!clients.size) return;
  const data = `data: ${JSON.stringify(engine.snapshot())}\n\n`;
  for (const res of clients) res.write(data);
}, 1000);

const body = req => new Promise(res => { let b = ''; req.on('data', c => { b += c; if (b.length > 20e6) req.destroy(); }); req.on('end', () => res(b)); });
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

const NUMERIC = ['entryScore', 'convictionScore', 'baseSize', 'convictionSize', 'maxOpen', 'minMcapUsd', 'maxMcapUsd', 'minAgeSec',
  'finalStretchProgress', 'hardStopPct', 'trailAfterFirstTpPct', 'clipOnMigrationPct', 'timeStopMin', 'deadMin', 'startingBalance',
  'platformFeePct', 'buyTipSol', 'sellTipSol', 'baseSlippagePct', 'dailyGoalSol', 'dipPct', 'dipMaxPct', 'dipWindowMin', 'xMonthlyBudgetUsd', 'xCheckBelow', 'breakevenAfterPct', 'breakevenLockPct', 'maxAgeSec', 'finalStretchPts', 'preMigrationSellPct', 'preMigrationAt', 'bundleMaxHolderPct', 'minFeesSol', 'momentumExitSec', 'momentumNeedPct', 'momentumCutPct', 'walletPtsHot', 'walletPtsOther', 'walletPtsCap', 'v3PickTopPct', 'maxStreamed', 'recordAllSec', 'recordBudgetSol', 'hotMinTxns', 'hotMinBuySol', 'hotDipMin', 'hotDipMax', 'recordMinTrades30s', 'recordDeadCheckSec', 'sellWaveSec', 'sellWaveMinSol', 'sellWaveRatio', 'sellWaveBelowPct', 'marketGateMin', 'marketGateMax', 'marketGateMinTrades'];

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // local-only: refuse requests that don't come from this machine
  const ip = req.socket.remoteAddress || '';
  if (!/^(::1|127\.|::ffff:127\.)/.test(ip)) { res.writeHead(403); return res.end(); }
  try {
    if (url.pathname === '/' ) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(dir, 'public', 'index.html')));
    }
    const sp = url.pathname.match(/^\/sprites\/([a-z]+)\.svg$/);
    if (sp) {
      const f = path.join(dir, 'public', 'sprites', sp[1] + '.svg');
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=3600' });
      return res.end(fs.readFileSync(f));
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(engine.snapshot())}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/config') {
      const b = JSON.parse(await body(req) || '{}');
      const c = engine.config;
      for (const k of NUMERIC) if (b[k] !== undefined && Number.isFinite(+b[k])) c[k] = +b[k];
      for (const k of ['paused', 'addOnDip', 'economy', 'bundleFilter', 'xTrends', 'walletScoring', 'tradingOff']) if (b[k] !== undefined) c[k] = !!b[k];
      if (Array.isArray(b.narratives)) c.narratives = b.narratives.map(s => String(s).trim()).filter(Boolean).slice(0, 50);
      if (Array.isArray(b.excludeKeywords)) c.excludeKeywords = b.excludeKeywords.map(s => String(s).trim()).filter(Boolean).slice(0, 100);
      if (b.aiEnabled !== undefined) c.ai.enabled = !!b.aiEnabled;
      if (b.entryMode === 'dip' || b.entryMode === 'chase') c.entryMode = b.entryMode;
      engine.log('Settings updated', 'info'); save();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/wallets') {
      const list = parseWallets(await body(req));
      if (!list.length) return json(res, 400, { error: 'No wallet addresses found. Paste the tracker JSON or one address per line.' });
      engine.setWallets(list);
      engine.resubscribeWallets?.();
      engine.log(`Imported ${engine.wallets.size} tracked wallets${list.length > engine.wallets.size ? ` (capped from ${list.length})` : ''}`, 'info'); save();
      return json(res, 200, { ok: true, count: engine.wallets.size, total: list.length });
    }
    if (req.method === 'POST' && url.pathname === '/api/ppkey') {
      const raw = JSON.parse(await body(req) || '{}').key;
      // drop anything that can't be part of a key (spaces, line breaks, invisible characters, a pasted label)
      const key = String(raw || '').replace(/^.*api\s*key\s*:?/i, '').replace(/[^A-Za-z0-9_-]/g, '');
      if (key.length < 20) return json(res, 400, { error: `Only ${key.length} usable characters found – copy the API Key again with its Copy button.` });
      fs.writeFileSync(path.join(dir, 'pumpportal-key.txt'), key, { mode: 0o600 });
      engine.log('PumpPortal API key saved. Restart the bot (Ctrl+C, then node server.js) to use it.', 'warn');
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/heliuskey') {
      const raw = JSON.parse(await body(req) || '{}').key;
      // accept a bare key or a pasted RPC URL (…?api-key=XXXX)
      const m = String(raw || '').match(/api-key=([A-Za-z0-9_-]+)/);
      const key = (m ? m[1] : String(raw || '')).replace(/[^A-Za-z0-9_-]/g, '');
      if (key.length < 20) return json(res, 400, { error: `Only ${key.length} usable characters found – copy the key again from Helius → API Keys.` });
      const b = await import('./bundle.js');
      let works = false; try { works = await b.testHeliusKey(key); } catch (e) { return json(res, 400, { error: 'Helius did not accept that key (' + e.message + '). Copy it again from Helius → API Keys.' }); }
      if (!works) return json(res, 400, { error: 'Helius did not answer with that key. Copy it again from Helius → API Keys.' });
      b.saveHeliusKey(key);
      engine.status.bundle = { ...(engine.status.bundle || { checks: 0, blocked: 0, errors: 0 }), on: true };
      engine.log('🛡 Helius key saved and working – holder/bundle check is on for new buys', 'info');
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/xkey') {
      const x = await import('./xtrack.js');
      const key = x.cleanXKey(JSON.parse(await body(req) || '{}').key);
      if (key.length < 40) return json(res, 400, { error: `That doesn't look like a Bearer Token (${key.length} characters). Copy the Bearer Token from the X Developer Console.` });
      let t; try { t = await x.testXKey(key); } catch (e) { return json(res, 400, { error: 'Could not reach X (' + e.message + ')' }); }
      x.saveXKey(key);   // saved even when out of credits, so it starts working as soon as credits are added
      engine.status.x = { ...(engine.status.x || {}), on: true };
      engine.log(t.ok ? `𝕏 X key saved and working – trends + coin mention counts are on (cap $${engine.config.xMonthlyBudgetUsd}/month)` : `𝕏 X key saved – ${t.error}`, t.ok ? 'info' : 'warn');
      if (t.ok) engine.xRefreshTrends?.();
      return t.ok ? json(res, 200, { ok: true }) : json(res, 200, { ok: true, warning: t.error });
    }
    if (url.pathname === '/api/ping') return json(res, 200, { ok: true, name: BOT_NAME });
    if (url.pathname === '/api/summary') {
      const sn = engine.snapshot();
      let tradeStats = null;
      try {
        const rows = fs.readFileSync(path.join(DATA, 'trade-journal.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
          .filter(r => r && typeof r.pnlPct === 'number');
        const mine = rows.slice(-Math.max(0, sn.closedCount || 0));            // this paper account's trades only
        const n = mine.length;
        if (n) {
          const v = mine.map(r => r.pnlPct), mean = v.reduce((a, x) => a + x, 0) / n;
          const sd = n > 1 ? Math.sqrt(v.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
          tradeStats = { n, meanPct: mean, sdPct: sd, sePct: n > 1 ? sd / Math.sqrt(n) : null };
        }
      } catch {}
      let loop = null; try { loop = fs.readFileSync(path.join(DATA, 'improve.lock'), 'utf8').trim(); } catch {}
      return json(res, 200, { name: BOT_NAME, tradeStats, loop, port: PORT, feed: sn.status.feed, equity: sn.equity, start: sn.start, realized: sn.realized,
        closed: sn.closedCount, winRate: sn.winRate, avgWin: sn.avgWin, avgLoss: sn.avgLoss, open: sn.positions.length,
        lastTrade: sn.trades[0] ? sn.trades[0].at || sn.trades[0].t : null, bundle: sn.status.bundle, learn: sn.learn || null, recorder: sn.status.recorder || null,
        settings: { dip: sn.config.dipPct, stop: sn.config.hardStopPct, firstTP: sn.config.takeProfits?.[0], momentum: sn.config.momentumExitSec || 0,
          preMigration: sn.config.preMigrationSellPct || 0, minFees: sn.config.minFeesSol || 0, v3Mode: !!sn.config.v3Mode, mode: sn.config.entryMode, hotDip: sn.config.entryMode === 'hotdip' ? `${sn.config.hotDipMin ?? 20}–${sn.config.hotDipMax ?? 40}` : null, fee: sn.config.platformFeePct, slip: sn.config.baseSlippagePct, gate: sn.status.gate || null, gateMax: sn.config.marketGateMax, scorer: sn.status.scorer || (engine.scorer ? { kept: 0, skipped: 0 } : null), tradingOff: !!sn.config.tradingOff } });
    }
    if (url.pathname === '/race' && MAIN) {
      let bots = [];
      try { bots = JSON.parse(fs.readFileSync(path.join(dir, 'side-bots.json'), 'utf8')); } catch {}
      const ports = [PORT, ...bots.filter(b => b.port).map(b => b.port)];
      const rows = await Promise.all(ports.map(p => fetch(`http://127.0.0.1:${p}/api/summary`, { signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => ({ port: p, down: true, name: (bots.find(b => b.port === p) || {}).name || p }))));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(racePage(rows));
    }
    // run a fixed helper script in the background (e.g. the wallet study); output goes to data/<name>.log
    if (req.method === 'POST' && url.pathname === '/api/run-script' && MAIN) {
      const name = JSON.parse(await body(req) || '{}').name;
      if (name === 'trendbot') {   // launcher only: Trend Bot is a separate project in ../trend-bot with its own data
        const tdir = path.join(dir, '..', 'trend-bot');
        if (!fs.existsSync(path.join(tdir, 'run.sh'))) return json(res, 400, { error: 'trend-bot folder not found next to swaggy-bot' });
        const out = fs.openSync(path.join(tdir, 'launch.log'), 'a');
        spawn('/bin/bash', ['run.sh'], { cwd: tdir, detached: true, stdio: ['ignore', out, out] }).unref();
        engine.log('📈 Started Trend Bot (separate project, http://localhost:4400)', 'info');
        return json(res, 200, { ok: true });
      }
      const SCRIPTS = { study: 'study.js', discover: 'discover.js', candles: 'candles.js' };
      if (!SCRIPTS[name]) return json(res, 400, { error: 'unknown script' });
      const out = fs.openSync(path.join(DATA, name + '.log'), 'a');
      spawn(process.execPath, [SCRIPTS[name]], { cwd: dir, detached: true, stdio: ['ignore', out, out] }).unref();
      engine.log(`🔬 Started ${name} in the background`, 'info');
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/stop' && !MAIN) { json(res, 200, { ok: true }); setTimeout(() => process.exit(0), 400); return; }
    if (req.method === 'POST' && url.pathname === '/api/report') {
      const d = day(Date.now()); return json(res, 200, { ok: true, date: d, ...dailyReport(d) });
    }
    if (req.method === 'POST' && url.pathname === '/api/restart') {
      // exit code 75 tells run.sh to start the bot again (loads new code / keys)
      engine.log('Restarting…', 'warn'); save(); json(res, 200, { ok: true, viaRunSh: !!process.env.SWAGGY_LOOP });
      setTimeout(() => process.exit(75), 400);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/probe') {
      // diagnostics: fetch a data-provider URL from the bot (allow-listed hosts only)
      const { u, headers } = JSON.parse(await body(req) || '{}');
      let host = ''; try { host = new URL(u).hostname; } catch {}
      if (!/(^|\.)(pump\.fun|dexscreener\.com|ipfs\.io|pumpportal\.fun)$/.test(host)) return json(res, 400, { error: 'host not allowed' });
      try {
        const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch(u, { headers: headers || {}, signal: ctl.signal }); clearTimeout(tm);
        const t = await r.text();
        return json(res, 200, { status: r.status, len: t.length, head: t.slice(0, 1500) });
      } catch (e) { return json(res, 200, { error: String(e.cause?.code || e.message) }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/train') {
      return json(res, 200, engine.retrainV3 ? engine.retrainV3() : { error: 'learner not running (demo mode?)' });
    }
    if (req.method === 'POST' && url.pathname === '/api/reset') { engine.reset(); save(); return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && url.pathname === '/api/close') {
      const { mint } = JSON.parse(await body(req) || '{}');
      const p = engine.positions.get(mint), t = engine.tokens.get(mint);
      if (p && t) engine.sell(p, t, 100, 'manual close');
      return json(res, 200, { ok: true });
    }
    res.writeHead(404); res.end();
  } catch (e) { json(res, 500, { error: e.message }); }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Swaggy Bot ${BOT_NAME} (${DEMO ? 'DEMO market' : 'LIVE data, PAPER money'}) → http://localhost:${PORT}\n`);
});

// ---------- Race scoreboard (/race on the main bot) ----------
function racePage(rows) {
  const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sgn = (n, d = 3) => (n == null || isNaN(n) ? '–' : (n >= 0 ? '+' : '−') + Math.abs(Number(n)).toFixed(d));
  const pc = n => (n == null || isNaN(n) ? '–' : Math.round(n * 100) + '%');
  const ago = t => !t ? 'no trades yet' : (m => m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 48 * 60 ? (m / 60).toFixed(1) + ' h ago' : Math.round(m / 1440) + ' days ago')(Math.round((Date.now() - t) / 60000));
  const TARGET = 250, AX = 20;                                   // range chart spans −20% … +20% a trade
  const X = v => Math.max(0, Math.min(100, (v + AX) / (2 * AX) * 100));
  const judge = ts => {
    if (!ts || !ts.n) return { key: 'none', word: 'No trades yet' };
    const se = ts.sePct ?? 99, lo = ts.meanPct - se, hi = ts.meanPct + se;
    if (ts.n < 30) return { key: 'early', word: 'Too early' };
    if (lo > 0) return ts.n >= TARGET ? { key: 'pass', word: 'Passes' } : { key: 'lean', word: 'Leaning positive' };
    if (hi < 0) return { key: 'neg', word: 'Losing' };
    return { key: 'close', word: 'Too close to call' };
  };
  const resOnly = rows.filter(r => !r.down && r.settings?.tradingOff);       // main bot in research-only mode: runs the recorder, doesn't trade
  const live = rows.filter(r => !r.down && !r.settings?.tradingOff).map(r => ({ ...r, j: judge(r.tradeStats) }));
  const off = rows.filter(r => r.down);
  const ranked = live.filter(r => r.tradeStats?.n).sort((a, b) => (b.tradeStats.meanPct - (b.tradeStats.sePct || 0)) - (a.tradeStats.meanPct - (a.tradeStats.sePct || 0)));
  const lead = ranked[0];
  // the one-sentence answer at the top
  let head, sub;
  const passing = live.find(r => r.j.key === 'pass'), leaning = live.find(r => r.j.key === 'lean');
  if (passing) { head = `${passing.name} passed the test.`; sub = `${passing.tradeStats.n} trades, and its average stays above zero even allowing for luck. Time to talk about a small real-money test.`; }
  else if (leaning) { head = `${leaning.name} is leaning positive.`; sub = `Its whole range is above zero, but it has ${leaning.tradeStats.n} of ${TARGET} trades. Not proven yet.`; }
  else if (lead && lead.tradeStats.n >= 30) { const t = lead.tradeStats, lo = t.meanPct - t.sePct, hi = t.meanPct + t.sePct, togo = TARGET - t.n > 0 ? ` ${TARGET - t.n} trades to go.` : '';
    if (hi < 0) { head = 'Nothing is making money.'; sub = `${lead.name} is the best of the running bots and it's losing: ${sgn(t.meanPct, 1)}% a trade, range ${sgn(lo, 1)}% to ${sgn(hi, 1)}%, all below zero.${togo}`; }
    else { head = 'Nothing is proven profitable yet.'; sub = `${lead.name} is closest: ${sgn(t.meanPct, 1)}% a trade, but its range (${sgn(lo, 1)}% to ${sgn(hi, 1)}%) still crosses zero.${togo}`; } }
  else { head = 'Too early to tell.'; sub = 'The bots need at least 30 trades each before the numbers mean anything.'; }

  const main = rows.find(r => r.recorder) || rows.find(r => !r.down) || {};
  const rec = main.recorder;
  const loopTxt = (() => { const m = /^(running|released)\s+(\S+)/.exec(main.loop || ''); if (!m) return 'Improvement loop: no runs yet';
    const mins = Math.round((Date.now() - Date.parse(m[2])) / 60000);
    return m[1] === 'running' ? `Improvement loop: working now` : `Improvement loop: last run ${mins < 90 ? mins + ' min' : (mins / 60).toFixed(1) + ' h'} ago`; })();
  const feedOk = main.feed === 'live';
  const recPct = rec ? Math.min(100, rec.solToday / rec.budgetSol * 100) : 0;

  const plotRow = r => {
    const t = r.tradeStats;
    if (!t || !t.n) return `<div class="prow"><div class="pname">${esc(r.name)}</div><div class="track"><span class="zero"></span></div><div class="pval muted">no trades</div></div>`;
    const se = t.sePct ?? 0, lo = X(t.meanPct - se), hi = X(t.meanPct + se), m = X(t.meanPct);
    const clipL = t.meanPct - se < -AX, clipR = t.meanPct + se > AX;
    return `<div class="prow ${r === lead ? 'is-lead' : ''}">
      <div class="pname">${esc(r.name)}</div>
      <div class="track" role="img" aria-label="${esc(r.name)}: ${sgn(t.meanPct, 1)} percent a trade, likely between ${sgn(t.meanPct - se, 1)} and ${sgn(t.meanPct + se, 1)} percent">
        <span class="zero"></span>
        <span class="range ${r.j.key}" style="left:${lo}%;width:${Math.max(0.8, hi - lo)}%">${clipL ? '<i class="clip l">‹</i>' : ''}${clipR ? '<i class="clip r">›</i>' : ''}</span>
        <span class="mean ${t.meanPct >= 0 ? 'up' : 'down'}" style="left:${m}%"></span>
      </div>
      <div class="pval"><b class="${t.meanPct >= 0 ? 'up' : 'down'}">${sgn(t.meanPct, 1)}%</b> <span class="muted">± ${se.toFixed(1)}</span></div>
    </div>`;
  };

  const rules = r => {
    const st = r.settings || {};
    if (st.mode === 'hotdip') return `Buys a busy coin ${st.hotDip || '20–40'}% below its peak. Stop ${st.stop}%${st.momentum ? `, cuts it after ${st.momentum} s without a move` : ''}${st.fee != null && st.fee !== 0.95 ? `. Counts ${st.fee}% fees and ${st.slip}% slippage` : ''}${st.scorer ? `. Only buys setups its trade scorer ranks in the top 20% (${st.scorer.kept} bought, ${st.scorer.skipped} skipped)` : st.gate && st.gate.ratio != null && (st.gateMax ?? 1.16) < 1e6 ? `. Skips buys while the market dumps (${st.gate.open ? 'buying now' : 'paused now'})` : ''}.`;
    if (st.v3Mode) return 'Buys the coins the V3 model scores highest.';
    return `Follows the tracked wallets and buys an ${st.dip}% dip. Stop ${st.stop}%. Also runs the recorder.`;
  };
  const card = r => {
    const t = r.tradeStats || {}, n = t.n || 0, prof = r.equity - r.start;
    return `<article class="bot ${r === lead ? 'is-lead' : ''}">
      <header><h3>${esc(r.name)}</h3><span class="tag ${r.j.key}">${r.j.word}</span><a class="open" href="http://localhost:${r.port}/">Open dashboard</a></header>
      <div class="nums">
        <div><span class="k">Profit</span><span class="v ${prof >= 0 ? 'up' : 'down'}">${sgn(prof)} SOL</span><span class="s">${Number(r.equity).toFixed(3)} of ${r.start} now</span></div>
        <div><span class="k">Trades</span><span class="v">${r.closed}${r.open ? `<small> +${r.open} open</small>` : ''}</span><span class="s">last ${ago(r.lastTrade)}</span></div>
        <div><span class="k">Wins</span><span class="v">${r.closed ? pc(r.winRate) : '–'}</span><span class="s">${r.closed ? `${sgn(r.avgWin)} avg win, ${sgn(r.avgLoss)} avg loss` : 'no closed trades'}</span></div>
      </div>
      <div class="prog" role="img" aria-label="${n} of ${TARGET} trades toward the verdict">${Array.from({ length: 10 }, (_, k) => { const f = n / TARGET * 10 - k; return `<i class="${f >= 1 ? 'on' : f > 0 ? 'part' : ''}"></i>`; }).join('')}</div>
      <div class="progl"><span>${n}/${TARGET} trades</span><span>verdict</span></div>
      <p class="rules">${esc(rules(r))}</p>
    </article>`;
  };

  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30">
<title>Swaggy Bot · Results</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Silkscreen:wght@400;700&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&display=swap" rel="stylesheet">
<style>
/* same Royal / Boss Rush theme as the bot dashboard */
:root{--bg:#0d0815;--ink:#f3ecff;--line:#1e1430;--card:#140d20;--cardLine:#251a3a;--muted:#a596c9;--soft:#d6cbef;--faint:#7f72a3;--acc:#f5b942;--accDim:#7a5a1c;--accInk:#170f03;
--good:#8af0c0;--goodBg:#13281f;--goodLine:#22483a;--bad:#ff9a9a;--badBg:#2a1418;--badLine:#4a2028;--horizon:#4a2f78;--hpTrack:#1c0a10;--hpLine:#40182a;--segOff:#251a3a;--bannerShadow:#5b2a9a;
--up:var(--good);--down:var(--bad);--lead:var(--acc)}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 Inter,system-ui,sans-serif}
.px{font-family:Silkscreen,monospace}.mono,.pval,.nums .v,.chip b{font-family:"JetBrains Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums}
.wrap{max-width:980px;margin:0 auto;padding:22px 22px 48px}
a{color:var(--acc)}a:focus-visible,summary:focus-visible{outline:2px solid var(--acc);outline-offset:2px;border-radius:3px}
.top{display:flex;flex-wrap:wrap;gap:12px 18px;align-items:center;justify-content:space-between;padding-bottom:16px;border-bottom:1px solid var(--line)}
.brand{font:700 20px Silkscreen,monospace;color:var(--ink);text-decoration:none}.brand span{color:var(--acc)}.brand small{font:400 12px Silkscreen,monospace;color:var(--muted);margin-left:8px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{display:inline-flex;align-items:center;gap:8px;background:var(--card);border:1px solid var(--cardLine);border-radius:8px;padding:5px 11px;color:var(--soft);font-size:12.5px}
.dot{width:8px;height:8px;background:var(--good);box-shadow:0 0 8px var(--good)}.dot.bad{background:var(--bad);box-shadow:0 0 8px var(--bad)}
.meter{width:52px;height:8px;background:var(--hpTrack);border:1px solid var(--hpLine)}.meter i{display:block;height:100%;background:var(--acc)}
.hero{position:relative;margin:26px 0 0;padding:26px 24px 72px;border:1px solid var(--cardLine);border-radius:12px;overflow:hidden;
  background:linear-gradient(#1a0f2e 0%,#2a1750 100%)}
.hero:before{content:"";position:absolute;left:0;right:0;bottom:0;height:30px;background:linear-gradient(#2e1b3e,#160c22)}
.hero:after{content:"";position:absolute;left:0;right:0;bottom:30px;height:2px;background:var(--horizon)}
h1{position:relative;z-index:1;font:700 clamp(26px,4.6vw,44px)/1.1 Inter,sans-serif;letter-spacing:-.015em;margin:0 0 10px;max-width:20ch;text-shadow:3px 3px 0 var(--bannerShadow)}
.lede{position:relative;z-index:1;font-size:16px;color:var(--soft);max-width:62ch;margin:0}
.plot{background:var(--card);border:1px solid var(--cardLine);border-radius:12px;padding:20px 22px 14px;margin:18px 0 22px}
.plot h2{font:600 15px Inter,sans-serif;margin:0 0 4px;color:var(--ink)}.plot .hint{color:var(--muted);font-size:13px;margin:0 0 16px}
.prow{display:grid;grid-template-columns:70px 1fr 136px;gap:14px;align-items:center;padding:9px 0}
.pname{font:700 13px Silkscreen,monospace}.prow.is-lead .pname{color:var(--acc)}
.track{position:relative;height:26px;background:linear-gradient(90deg,var(--badBg) 0 50%,var(--goodBg) 50% 100%);border:2px solid var(--cardLine)}
.zero{position:absolute;left:50%;top:-8px;bottom:-8px;width:2px;background:var(--ink);transform:translateX(-1px);box-shadow:0 0 6px rgba(243,236,255,.5)}
.range{position:absolute;top:7px;height:8px;background:var(--faint)}
.range.lean,.range.pass{background:var(--good)}.range.neg{background:var(--bad)}.range.close{background:var(--faint)}.prow.is-lead .range.close{background:var(--accDim)}
.clip{position:absolute;top:-6px;font-style:normal;font-weight:700;font-size:14px;color:var(--muted)}.clip.l{left:-2px}.clip.r{right:-2px}
.mean{position:absolute;top:3px;width:16px;height:16px;background:var(--bg);border:3px solid var(--ink);transform:translateX(-8px) rotate(45deg)}
.mean.up{border-color:var(--good)}.mean.down{border-color:var(--bad)}.prow.is-lead .mean{background:var(--acc)}
.pval{font-size:13px}.pval b{font-size:15px}
.up{color:var(--good)}.down{color:var(--bad)}.muted{color:var(--muted)}
.axis{display:grid;grid-template-columns:70px 1fr 136px;gap:14px;color:var(--faint);font:11px "JetBrains Mono",monospace;margin-top:6px}
.axis div{display:flex;justify-content:space-between}
.bots{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}
.bot{background:var(--card);border:1px solid var(--cardLine);border-radius:12px;padding:16px 18px}
.bot.is-lead{border-color:var(--accDim);box-shadow:inset 0 3px 0 var(--acc)}
.bot header{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.bot h3{font:700 18px Silkscreen,monospace;margin:0}.bot.is-lead h3{color:var(--acc)}
.tag{font-size:12px;font-weight:600;border-radius:6px;padding:2px 9px;background:var(--segOff);color:var(--soft);border:1px solid var(--cardLine)}
.tag.lean,.tag.pass{background:var(--goodBg);color:var(--good);border-color:var(--goodLine)}.tag.neg{background:var(--badBg);color:var(--bad);border-color:var(--badLine)}.tag.close{background:#2a1f0c;color:var(--acc);border-color:var(--accDim)}
.open{margin-left:auto;font-size:13px}
.nums{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:14px 0 14px}
.nums .k{display:block;color:var(--muted);font-size:12px}.nums .v{display:block;font-size:19px;font-weight:700}.nums .v small{font:500 11px Inter,sans-serif;color:var(--muted)}.nums .s{display:block;color:var(--faint);font-size:11.5px;line-height:1.35}
.prog{display:grid;grid-template-columns:repeat(10,1fr);gap:3px}.prog i{height:9px;background:var(--segOff)}.prog i.on{background:var(--acc)}.prog i.part{background:var(--accDim)}
.progl{display:flex;justify-content:space-between;color:var(--faint);font:11px "JetBrains Mono",monospace;margin-top:5px}
.rules{font-size:13px;color:var(--soft);margin:12px 0 0;max-width:62ch}
.stopped{margin-top:22px;color:var(--muted);font-size:13px}
.stopped summary{cursor:pointer;color:var(--soft)}.stopped ul{margin:8px 0 0;padding-left:18px}
.how{margin-top:22px;color:var(--faint);font-size:12.5px;max-width:72ch}
@media (max-width:640px){.wrap{padding:16px 14px 40px}.prow,.axis{grid-template-columns:50px 1fr 96px;gap:10px}.pval{font-size:12px}.pval b{font-size:13px}.nums .v{font-size:16px}.plot{padding:16px 12px 10px}.hero{padding:20px 16px 66px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
<div class="wrap">
  <div class="top">
    <a class="brand" href="/">SWAGGY<span>BOT</span><small>results · paper money</small></a>
    <div class="chips">
      <span class="chip"><span class="dot ${feedOk ? '' : 'bad'}"></span>${feedOk ? 'Live data' : 'Data feed: ' + esc(main.feed || 'down')}</span>
      ${rec ? `<span class="chip" title="Recorder spend today, out of its daily cap">Data budget <span class="meter"><i style="width:${recPct}%"></i></span> ${rec.solToday.toFixed(3)} / ${rec.budgetSol} SOL</span>` : ''}
      <span class="chip">${esc(loopTxt)}</span>
    </div>
  </div>

  <section class="hero"><h1>${esc(head)}</h1>
  <p class="lede">${esc(sub)}</p></section>

  <section class="plot" aria-labelledby="ph">
    <h2 id="ph">Average result per trade, with its likely range</h2>
    <p class="hint">A bot is winning for real only when its whole bar sits right of the zero line. Bars shrink as trades pile up.</p>
    ${live.map(plotRow).join('') || '<p class="muted">No bots running.</p>'}
    <div class="axis"><span></span><div><span>−${AX}%</span><span>0</span><span>+${AX}%</span></div><span></span></div>
  </section>

  <section class="bots">${live.map(card).join('')}</section>

  ${resOnly.length ? `<p class="stopped">${resOnly.map(r => `${esc(r.name)} is in research-only mode: it runs the recorder and this page but doesn't trade (${r.closed} trades before, ${sgn(r.equity - r.start)} SOL).`).join(' ')}</p>` : ''}
  ${off.length ? `<details class="stopped"><summary>${off.length} stopped bot${off.length > 1 ? 's' : ''}</summary><ul>${off.map(r => `<li>${esc(r.name)} (port ${esc(r.port)})</li>`).join('')}</ul></details>` : ''}
  <p class="how">The range is the average ± one standard error. A bot passes at ${TARGET}+ trades when the low end of its range is still above zero. Each bot's profit already includes fees and slippage. The page refreshes every 30 seconds.</p>
</div></html>`;
}

// ---------- Side-by-side bots (e.g. V2.2 on :4322) ----------
// The main bot keeps the bots listed in side-bots.json running. Each has its own paper account + data folder
// and its own restart loop (run.sh). Delete an entry (or the file) to stop starting it.
async function startSideBots() {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(path.join(dir, 'side-bots.json'), 'utf8')); } catch { return; }
  for (const sb of list) {
    if (!sb || !sb.port || !sb.data || sb.enabled === false) continue;
    const alive = await fetch(`http://127.0.0.1:${sb.port}/api/ping`, { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false);
    if (alive) continue;
    const sdir = path.join(dir, String(sb.data).replace(/[^A-Za-z0-9_-]/g, ''));
    fs.mkdirSync(sdir, { recursive: true });
    // start from the same wallet grades as the main bot
    try { if (!fs.existsSync(path.join(sdir, 'wallet-stats.json'))) fs.copyFileSync(path.join(DATA, 'wallet-stats.json'), path.join(sdir, 'wallet-stats.json')); } catch {}
    const out = fs.openSync(path.join(sdir, 'bot.log'), 'a');
    const args = ['run.sh', '--port', String(sb.port), '--data', sb.data, '--no-caffeinate'];
    if (sb.profile) args.push('--profile', sb.profile);
    if (sb.name) args.push('--name', sb.name);
    const ch = spawn('bash', args, { cwd: dir, detached: true, stdio: ['ignore', out, out] });
    ch.unref();
    engine.log(`▶️ Started ${sb.name || sb.data} side by side → http://localhost:${sb.port}`, 'info');
  }
}
if (MAIN && !DEMO) { setTimeout(startSideBots, 8000); setInterval(startSideBots, 120000); }
