// Swaggy-style scoring + paper trading engine.
// Everything is in SOL. Prices are tracked as market cap in SOL (pump.fun supply = 1B tokens).

export const DEFAULT_CONFIG = {
  startingBalance: 0.5,         // paper SOL
  dailyGoalSol: 1.0,            // boss-rush goal: realized profit per day
  paused: false,

  // --- Entry ---
  entryScore: 60,               // minimum score to buy
  convictionScore: 80,          // score for a bigger "conviction" size
  baseSize: 0.05,               // SOL per normal entry (10% of a 0.5 SOL account)
  convictionSize: 0.1,          // SOL per conviction entry
  maxOpen: 4,                   // max simultaneous positions
  minMcapUsd: 8000,             // his callouts were mostly $13k-$26k entries
  maxMcapUsd: 15000,            // V2.1: was 150000 ($15-30K entries won only 16%)
  minAgeSec: 20,                // let the first bots/snipers settle
  finalStretchProgress: 0.35,   // bonding-curve progress that counts as "Final Stretch"

  // --- Exits (his "clip into strength, ride the rest") ---
  hardStopPct: -20,             // V2.1: was -35 (losses averaged -38% after slippage)
  breakevenAfterPct: 25,        // V2.1: once a trade has been up this much…
  breakevenLockPct: 3,          // …the stop moves up to +3% so it can't become a full loss
  maxAgeSec: 180,               // V2.1: don't buy coins older than this (0 for 8 past this)
  finalStretchPts: 0,           // V2.1: bonus for 'final stretch' coins (was +10, those lost more)
  v3Mode: false,                // V3 trading bot: buy only the learner's top picks (wallets are just one clue)
  walletScoring: true,
  walletPtsHot: 20,             // points per proven (★/hot) wallet buying
  walletPtsOther: 10,           // points per unproven tracked wallet (was 16-20 before the wallet study)
  walletPtsCap: 40,          // V2.1: ignore wallets with a losing record, +8 for proven ones
  takeProfits: [ { at: 30, sell: 25 }, { at: 100, sell: 25 }, { at: 200, sell: 25 } ],
  trailAfterFirstTpPct: 30,     // after first clip, exit rest if it falls this far from peak
  clipOnMigrationPct: 25,       // he likes to wait for it to bond, then clip
  timeStopMin: 12,              // flat after this long and < +15% -> out
  deadMin: 5,                   // no trades this long -> out
  addOnDip: false,              // his averaging down. OFF by default (this is how accounts blow up)
  economy: true,                // only stream trades for coins with tracked-wallet buys / narrative matches (saves PumpPortal credit)
  minWalletsToStream: 2,        // economy: start paying for a coin's trades once this many tracked wallets are in
  maxStreamed: 8,               // economy: most coins streamed at once (lowest score dropped first)
  staleMin: 3,
  bundleFilter: true,
  bundleMaxHolderPct: 10,       // holder check: max % one wallet may hold
  minFeesSol: 0,                // real-volume filter: min trading fees paid (SOL) before buying; 0 = off
  preMigrationSellPct: 0,       // sell this % once the coin is close to migrating (0 = off)
  preMigrationAt: 0.85,         // …at this much bonded
  momentumExitSec: 0,           // V2.3 "no momentum" exit: after this many seconds (0 = off)…
  momentumNeedPct: 8,           // …if the trade never got this far up…
  momentumCutPct: -6,           // …and is now at or below this, get out (pros' median loss is -18%, ours -38%)
  xMonthlyBudgetUsd: 10,        // hard cap on X API spend per month (USD); 0 = X off
  xTrends: true,                // pull X trending topics hourly (≈$0.24/day)
  xCheckBelow: 15,              // count tweets about a coin once its score is within this many points of the buy line           // with a Helius key: skip coins whose holders look bundled
  entryMode: 'dip',             // 'dip' = wait for a pullback after the signal, 'chase' = buy immediately (v1)
  dipPct: 18,                   // buy once price is this % below the high since the signal…
  dipMaxPct: 45,                // …but give up if it falls further than this
  dipWindowMin: 5,              // …or if no dip comes within this many minutes                  // economy: drop a coin this long after the last tracked-wallet buy if it's well below the buy line

  // --- Costs (his P1 preset + Axiom fee + slippage model) ---
  platformFeePct: 0.95,
  buyTipSol: 0.00105,           // his P2 preset: priority 0.001 + bribe 0.00005 (P1's 0.02 would eat 40% of a 0.05 buy)
  sellTipSol: 0.00002,          // P2: priority 0.00001 + bribe 0.00001
  baseSlippagePct: 1.5,

  // --- Signals ---
  excludeKeywords: ['sex', 'live', 'fuck', 'porn', 'came', 'camexbt', 'launch'], // from his filter file
  narratives: [],               // hot topics right now, e.g. "chuck norris", "trump"
  maxTrackedWallets: 3000,

  // --- Optional Claude narrative judge ---
  ai: { enabled: true, model: 'claude-haiku-5-5', triggerScore: 40, maxPerMin: 12 },
};

const LAMPORTS_SUPPLY = 1e9;
let clock = () => Date.now();
const now = () => clock();
export function setClock(fn) { clock = fn || (() => Date.now()); }   // replay.js runs the engine on recorded time
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export class Engine {
  constructor(store = {}) {
    this.config = { ...DEFAULT_CONFIG, ...(store.config || {}), ai: { ...DEFAULT_CONFIG.ai, ...(store.config?.ai || {}) } };
    if (!this.config.v21) {   // one-time upgrade of saved settings to V2.1
      Object.assign(this.config, { hardStopPct: -20, breakevenAfterPct: 25, breakevenLockPct: 3, maxAgeSec: 180, finalStretchPts: 0, walletScoring: true,
        maxMcapUsd: 15000, takeProfits: [{ at: 30, sell: 25 }, { at: 100, sell: 25 }, { at: 200, sell: 25 }], v21: true });
    }
    this.walletRecord = {}; this.labelRecord = {};
    this.wallets = new Map(Object.entries(store.wallets || {}));   // address -> label
    this.balance = store.balance ?? this.config.startingBalance;
    this.positions = new Map((store.positions || []).map(p => [p.mint, p]));
    this.trades = store.trades || [];                               // closed + partial fills log
    this.equity = store.equity || [];
    this.tokens = new Map();
    this.pending = new Map();                                       // mint -> order waiting for next tick (latency)
    this.logs = [];
    this.solUsd = 150;
    this.status = { feed: 'starting', ai: 'off', lastMsg: 0 };
    this.aiCalls = [];
    this.onSubscribe = () => {};
    this.onUnsubscribe = () => {};
    this.onWatch = mint => this.onSubscribe(mint);
    this.aiJudge = null;
    this.autoNarratives = []; this.googleTrends = []; this.xTrends = [];                                       // filled from Google Trends
    this.onEvent = () => {};                                        // buy / clip / exit hook (alerts, reports)
  }

  log(msg, kind = 'info') {
    this.logs.unshift({ t: now(), msg, kind });
    if (this.logs.length > 150) this.logs.length = 150;
  }

  // ---------- Feed handlers ----------
  onNewToken(m) {
    if (!m.mint || this.tokens.has(m.mint)) return;
    this.onNewTokenHook?.(m);
    const t = this.makeToken(m.mint, {
      name: m.name, symbol: m.symbol, uri: m.uri, creator: m.traderPublicKey, pool: m.pool || 'pump',
      createdAt: now(), devInitialTokens: m.initialBuy || 0,
    });
    this.updateCurve(t, m);
    if (t.creator && m.initialBuy) t.balances.set(t.creator, m.initialBuy);
    const blocked = this.config.excludeKeywords.find(k => (norm(t.name) + ' ' + norm(t.symbol)).includes(norm(k)));
    if (blocked) { t.blocked = `excluded word "${blocked}"`; }
    // Economy mode: PumpPortal bills every trade message, so only stream trades for coins that matter
    // (a tracked wallet buys it, it matches a narrative, or we hold it). Off = watch every launch.
    if (this.config.economy) this.onWatch(t.mint); else this.onSubscribe(t.mint);
  }

  // V2.1 wallet report cards: stats = { address: { label, trades, wins, pnlSol } } from wallet-stats.json
  setWalletRecord(stats) {
    this.walletRecord = stats || {}; this.labelRecord = {};
    for (const r of Object.values(this.walletRecord)) {
      const L = this.labelRecord[r.label] || (this.labelRecord[r.label] = { trades: 0, wins: 0, pnlSol: 0 });
      L.trades += r.trades; L.wins += r.wins; L.pnlSol += r.pnlSol;
    }
  }
  walletGrade(addr) {
    if (this.config.walletScoring === false) return null;
    const grade = r => !r || r.trades < 4 ? null : (r.pnlSol < 0 && r.wins / r.trades < 0.3) ? 'cold' : (r.pnlSol > 0 && r.wins / r.trades >= 0.35) ? 'hot' : null;
    const a = grade(this.walletRecord[addr]), l = grade(this.labelRecord[this.wallets.get(addr)]);
    if (a === 'cold' || l === 'cold') return 'cold';
    if (a === 'hot' || l === 'hot' || String(this.wallets.get(addr) || '').startsWith('★')) return 'hot';   // ★ = proven by the wallet study
    return null;
  }

  mergeTrends() { this.autoNarratives = [...new Set([...(this.xTrends || []), ...(this.googleTrends || [])])].slice(0, 70); }

  // X: count tweets about the coin in the last hour (paid, capped – see xtrack.js)
  requestX(t) {
    t.x = { pending: true };
    this.xCheck(t).then(r => {
      t.x = r || { count: null };
      if (r && r.count >= 5) this.log(`𝕏 ${t.symbol}: ${r.count} tweets in the last hour`, 'info');
    }).catch(() => { t.x = { count: null }; });
  }

  matchesNarrative(t, includeTrending = false) {
    const text = norm(`${t.name} ${t.symbol} ${t.meta?.description || ''}`);
    return this.config.narratives.some(n => norm(n).length >= 3 && text.includes(norm(n))) ||
      (includeTrending && this.autoNarratives.some(n => norm(n).length >= 4 && text.includes(norm(n))));
  }

  makeToken(mint, extra = {}) {
    const t = {
      mint, name: '?', symbol: '?', uri: null, creator: null, pool: 'pump', createdAt: now(),
      mcapSol: 0, vSol: 0, progress: 0, athMcapSol: 0, migrated: false,
      trades: [], balances: new Map(), smart: new Map(), devSold: false, devSoldAtMcap: 0,
      meta: null, dexPaid: false, ai: null, score: 0, reasons: [], blocked: null, lastTrade: now(),
      devInitialTokens: 0,
      ...extra,
    };
    this.tokens.set(mint, t);
    return t;
  }

  updateCurve(t, m) {
    if (m.marketCapSol) {
      t.mcapSol = m.marketCapSol;
      t.athMcapSol = Math.max(t.athMcapSol, t.mcapSol);
    }
    if (m.vSolInBondingCurve) {
      t.vSol = m.vSolInBondingCurve;
      t.progress = t.migrated ? 1 : clamp((t.vSol - 30) / 85, 0, 1);
    }
  }

  onTrade(m) {
    const mint = m.mint;
    if (!mint) return;
    if (this.config.marketGateMin > 0) this.noteMarket(m);
    let t = this.tokens.get(mint);
    const isSmart = this.wallets.has(m.traderPublicKey);
    if (!t) {
      if (!isSmart) return;
      t = this.makeToken(mint, { name: m.name || '?', symbol: m.symbol || '?', createdAt: now() - 60000, needsInfo: true });
    }
    if (isSmart) {
      const active = [...t.smart.values()].filter(w => !w.sold && !w.cold && now() - w.t < 600000).length + (m.txType === 'buy' && !t.smart.has(m.traderPublicKey) && this.walletGrade(m.traderPublicKey) !== 'cold' ? 1 : 0);
      if (!this.config.economy || active >= (this.config.minWalletsToStream || 1) || this.positions.has(mint)) this.onSubscribe(mint);
    }
    this.status.lastMsg = now();
    const type = m.txType === 'sell' ? 'sell' : 'buy';
    const sol = Number(m.solAmount) || 0;
    t.trades.push({ t: now(), type, sol, trader: m.traderPublicKey });
    if (t.trades.length > 400) t.trades.splice(0, t.trades.length - 400);
    t.lastTrade = now();
    if (m.newTokenBalance !== undefined) t.balances.set(m.traderPublicKey, Number(m.newTokenBalance) || 0);
    this.updateCurve(t, m);

    if (isSmart) {
      const label = this.wallets.get(m.traderPublicKey) || m.traderPublicKey.slice(0, 4);
      if (type === 'buy') {
        t.lastSmart = now();
        this.onSmartBuyHook?.(mint, m.traderPublicKey);
        const grade = this.walletGrade(m.traderPublicKey);
        if (!t.smart.has(m.traderPublicKey)) this.log(`👀 ${label}${grade === 'cold' ? ' (cold – ignored)' : grade === 'hot' ? ' 🔥' : ''} bought ${t.symbol} @ $${this.usd(t.mcapSol)}`, 'smart');
        t.smart.set(m.traderPublicKey, { t: now(), label, sold: false, cold: grade === 'cold', hot: grade === 'hot' });
      } else if (t.smart.has(m.traderPublicKey)) {
        t.smart.get(m.traderPublicKey).sold = true;
      }
    }
    if (t.creator && m.traderPublicKey === t.creator && type === 'sell' && !t.devSold) {
      const bal = t.balances.get(t.creator) || 0;
      if (bal < 1 || (t.devInitialTokens && bal < t.devInitialTokens * 0.05)) { t.devSold = true; t.devSoldAtMcap = t.mcapSol; }
    }
    this.tick(t);
  }

  onMigration(m) {
    const t = this.tokens.get(m.mint);
    if (!t) return;
    t.migrated = true; t.progress = 1;
    const p = this.positions.get(t.mint);
    if (p && this.config.clipOnMigrationPct > 0 && this.pnlPct(p, t) > 0 && !p.migrationClipped) {
      p.migrationClipped = true;
      this.sell(p, t, this.config.clipOnMigrationPct, 'migrated – clip');
    }
  }

  // ---------- Scoring (his playbook as rules) ----------
  score(t) {
    const c = this.config, R = [];
    let s = 0;
    if (c.v3Mode) {   // V3 trading bot: only coins the model picked (within the last 10 min) can be bought
      const fresh = t.v3Pick && now() - t.v3Pick < 10 * 60000;
      t.score = fresh ? 100 : 0; t.reasons = [fresh ? `V3 pick (model score ${t.v3})` : 'not picked by V3'];
      return;
    }
    const T = now();
    const recent = t.trades.filter(x => T - x.t < 180000);
    const buys = recent.filter(x => x.type === 'buy');
    const sells = recent.filter(x => x.type === 'sell');

    // 1. Smart money (his #1 signal: wallet tracker)
    const smartActive = [...t.smart.values()].filter(w => !w.sold && !w.cold && T - w.t < 600000);
    if (smartActive.length) {
      // proven (★ / hot) wallets count fully, unproven ones half (wallet study: few tracked wallets actually win)
      const hot = smartActive.filter(w => w.hot).length, other = smartActive.length - hot;
      const pts = Math.min(c.walletPtsCap ?? 40, hot * (c.walletPtsHot ?? 20) + other * (c.walletPtsOther ?? 10));
      s += pts; R.push(`+${pts} ${smartActive.length} tracked wallet${smartActive.length > 1 ? 's' : ''} in${hot ? ` (${hot} proven)` : ''} (${smartActive.slice(0, 3).map(w => w.label).join(', ')})`);
    }
    const smartExited = [...t.smart.values()].filter(w => w.sold).length;
    if (smartExited >= 2 && !smartActive.length) { s -= 15; R.push('-15 tracked wallets already sold'); }

    // 2. Momentum (unique buyers + buy pressure)
    const uniq = new Set(buys.map(b => b.trader)).size;
    const mom = Math.round(clamp(uniq / 25, 0, 1) * 20);
    if (mom) { s += mom; R.push(`+${mom} ${uniq} unique buyers / 3m`); }
    const bv = buys.reduce((a, b) => a + b.sol, 0), sv = sells.reduce((a, b) => a + b.sol, 0);
    if (bv > 1 && bv > sv * 1.5) { s += 8; R.push(`+8 buy pressure ${bv.toFixed(1)} vs ${sv.toFixed(1)} SOL`); }
    if (sv > bv * 1.5 && sv > 2) { s -= 10; R.push('-10 sellers in control'); }

    // 3. Where it is (he's "more of a final stretch guy")
    if (t.migrated) { s += 5; R.push('+5 migrated'); }
    else if (t.progress >= c.finalStretchProgress && (c.finalStretchPts ?? 10) > 0) { const fp = c.finalStretchPts ?? 10; s += fp; R.push(`+${fp} final stretch (${Math.round(t.progress * 100)}% bonded)`); }

    // 4. Dev behaviour ("dev sold = can't rug you anymore")
    if (t.devSold) {
      if (t.mcapSol >= t.devSoldAtMcap * 0.7) { s += 8; R.push('+8 dev sold and price held'); }
    } else if (t.devInitialTokens / LAMPORTS_SUPPLY > 0.1) { s -= 10; R.push(`-10 dev holds ${Math.round(t.devInitialTokens / LAMPORTS_SUPPLY * 100)}%`); }

    // 5. Concentration
    const holders = [...t.balances.entries()].filter(([, b]) => b > 0).sort((a, b) => b[1] - a[1]);
    const top10 = holders.slice(0, 10).reduce((a, [, b]) => a + b, 0) / LAMPORTS_SUPPLY;
    if (holders.length >= 10 && top10 > 0.45) { s -= 15; R.push(`-15 top10 hold ${Math.round(top10 * 100)}%`); }

    // 6. Fake volume ("stair pattern = bots")
    const lastBuys = t.trades.filter(x => x.type === 'buy').slice(-30);
    if (lastBuys.length >= 15) {
      const ratio = new Set(lastBuys.map(b => b.trader)).size / lastBuys.length;
      const mean = lastBuys.reduce((a, b) => a + b.sol, 0) / lastBuys.length;
      const sd = Math.sqrt(lastBuys.reduce((a, b) => a + (b.sol - mean) ** 2, 0) / lastBuys.length);
      if (ratio < 0.35) { s -= 30; R.push('-30 bot volume (same wallets looping)'); }
      else if (mean > 0 && sd / mean < 0.08) { s -= 20; R.push('-20 staircase buys (identical sizes)'); }
    }

    // 7. Socials / website / dex paid
    if (t.meta?.twitter) { s += 4; R.push('+4 has X'); }
    if (t.meta?.website) { s += 3; R.push('+3 has website'); }
    if (t.dexPaid) { s += 6; R.push('+6 dexscreener paid'); }

    // 8. Narrative
    const text = norm(`${t.name} ${t.symbol} ${t.meta?.description || ''}`);
    const hit = c.narratives.find(n => norm(n).length >= 3 && text.includes(norm(n)));
    if (hit) { s += 12; R.push(`+12 matches hot narrative "${hit}"`); }
    else {
      const trend = this.autoNarratives.find(n => norm(n).length >= 4 && text.includes(norm(n)));
      if (trend) { s += 8; R.push(`+8 matches trending "${trend}"`); }
    }
    if (t.x && t.x.count != null) {
      if (t.x.count >= 20) { s += 10; R.push(`+10 X buzz: ${t.x.count} tweets in the last hour`); }
      else if (t.x.count >= 5) { s += 5; R.push(`+5 X buzz: ${t.x.count} tweets in the last hour`); }
    }

    // 9. "Which version is the real one" – clone clusters
    const key = norm(t.name), key2 = norm(t.symbol);
    const sibs = [...this.tokens.values()].filter(o => o !== t && T - o.createdAt < 3600000 &&
      ((key.length > 3 && norm(o.name) === key) || (key2.length > 2 && norm(o.symbol) === key2)));
    if (sibs.length) {
      const myBuyers = new Set(t.trades.filter(x => x.type === 'buy').map(x => x.trader)).size;
      const best = Math.max(...sibs.map(o => new Set(o.trades.filter(x => x.type === 'buy').map(x => x.trader)).size));
      if (best >= myBuyers * 2 && best > 5) { s -= 25; R.push(`-25 a clone has ${best} buyers vs ${myBuyers} – not the leader`); }
      else if (myBuyers > best) { s += 5; R.push(`+5 leads ${sibs.length} clone${sibs.length > 1 ? 's' : ''}`); }
    }

    // 10. Claude's narrative read (replaces his gut feel)
    if (t.ai && typeof t.ai.score === 'number') {
      const pts = Math.round((t.ai.score - 5) * 3);
      s += pts; R.push(`${pts >= 0 ? '+' : ''}${pts} AI: ${t.ai.reason}`);
    }

    t.score = Math.round(s);
    t.reasons = R;
    return t.score;
  }

  // ---------- Decision loop ----------
  tick(t) {
    const c = this.config;
    // fill pending orders at the next observed price (simulated ~1 trade of latency)
    const order = this.pending.get(t.mint);
    if (order) { this.pending.delete(t.mint); this.fill(order, t); }

    this.score(t);
    if (!t.ai && this.aiJudge && c.ai.enabled && t.score >= c.ai.triggerScore && !t.blocked) this.requestAi(t);
    if (!t.x && this.xCheck && !t.blocked && !t.traded && !this.positions.has(t.mint) && t.score >= c.entryScore - (c.xCheckBelow ?? 15)) this.requestX(t);

    const p = this.positions.get(t.mint);
    if (p) return this.manage(p, t);
    if (c.paused || t.blocked || t.traded) return;
    if (c.entryMode === 'dip' && t.setup) return this.watchDip(t);
    if (c.entryMode === 'hotdip') return this.hotDip(t);
    const mcapUsd = t.mcapSol * this.solUsd;
    if (t.score < c.entryScore) return;
    if (mcapUsd < c.minMcapUsd || mcapUsd > c.maxMcapUsd) return;
    if ((now() - t.createdAt) / 1000 < c.minAgeSec) return;
    if (c.maxAgeSec > 0 && (now() - t.createdAt) / 1000 > c.maxAgeSec) return;
    if (c.entryMode === 'dip') {
      // don't chase the spike: arm a setup and wait for a pullback while the wallets keep holding
      t.setup = { high: t.mcapSol, at: now(), score: t.score, reasons: t.reasons.slice() };
      this.bundleGate(t);                                   // start the holder check while we wait for the dip
      this.log(`🎯 ${t.symbol} qualifies (score ${t.score}) – waiting for a ${c.dipPct}% dip from $${this.usd(t.mcapSol)}`, 'info');
      return;
    }
    if (this.bundleGate(t) !== 'go') return;
    this.placeBuy(t, '');
  }

  // V2.5 market gate: market-wide SOL sold / SOL bought over the last few minutes, across every coin this bot sees
  // (the recorder feed). Nov 24 study: entries taken while the whole market is net-selling lose, calm ones win.
  noteMarket(m) {
    const q = this.mkt || (this.mkt = []), T = now(), sol = Number(m.solAmount) || 0;
    q.push({ t: T, buy: m.txType === 'sell' ? 0 : sol, sell: m.txType === 'sell' ? sol : 0 });
    const W = this.config.marketGateMin * 60000;
    let k = 0; while (k < q.length && T - q[k].t > W) k++;
    if (k > 0) q.splice(0, k);
  }
  marketFlow() {
    const q = this.mkt || [], T = now(), W = (this.config.marketGateMin || 5) * 60000;
    let b = 0, s = 0, n = 0; for (const x of q) if (T - x.t <= W) { b += x.buy; s += x.sell; n++; }
    return { ratio: s / (b + 1), n };
  }
  marketGateOk() {
    const c = this.config;
    if (!(c.marketGateMin > 0)) return true;
    const f = this.marketFlow(), st = this.status.gate = this.status.gate || { skipped: 0 };
    st.ratio = +f.ratio.toFixed(3); st.trades = f.n;
    st.open = f.n >= (c.marketGateMinTrades ?? 20) && f.ratio <= (c.marketGateMax ?? 1.16);
    return st.open;
  }

  // V2.7 trade scorer: the same 14 entry features the Nov 24-26 research used (featstudy/modelstudy), scored by a frozen
  // ridge model (v27-model.json). Only setups scoring in the training top 20% are bought.
  entryFeatures(t, T) {
    const tr = t.trades, w60 = tr.filter(x => T - x.t <= 60000), w30 = w60.filter(x => T - x.t <= 30000), p30 = w60.filter(x => T - x.t > 30000);
    const w20 = w60.filter(x => T - x.t <= 20000), p40 = w60.filter(x => T - x.t > 20000);
    const bsum = a => a.reduce((s, x) => s + (x.type === 'buy' ? x.sol : 0), 0), ssum = a => a.reduce((s, x) => s + (x.type === 'sell' ? x.sol : 0), 0);
    const buyers = a => new Set(a.filter(x => x.type === 'buy').map(x => x.trader));
    const b60 = bsum(w60), s60 = ssum(w60);
    const before = new Set(tr.filter(x => T - x.t > 60000).map(x => x.trader));
    const B60 = buyers(w60), newB = [...B60].filter(a => !before.has(a)).length;
    const cnt = new Map(); for (const x of w60) if (x.type === 'buy') cnt.set(x.trader, (cnt.get(x.trader) || 0) + 1);
    const nb = [...cnt.values()].reduce((a, b) => a + b, 0), rep = [...cnt.values()].filter(c => c > 1).reduce((a, b) => a + b, 0);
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
      mcapSol: t.mcapSol, mktFlow5: this.marketFlow().ratio,
    };
  }
  scoreEntry(f) {
    const M = this.scorer; if (!M) return null;
    let z = M.b; M.keys.forEach((k, j) => { let v = M.log.includes(k) ? Math.log1p(Math.max(0, f[k])) : f[k];
      v = Math.max(-M.clip, Math.min(M.clip, (v - M.mu[j]) / M.sd[j])); z += M.w[j] * v; });
    return z;
  }

  // V2.4 "hot + dip": a busy coin (lots of trades and SOL coming in over the last minute) that has pulled back
  // 20-40% from its peak. Best pattern in the Nov 23 entry study (both halves of the data, ~+6% per trade, small sample).
  hotDip(t) {
    const c = this.config, T = now();
    const age = (T - t.createdAt) / 1000;
    if (age < (c.minAgeSec || 0) || (c.maxAgeSec > 0 && age > c.maxAgeSec)) return;
    const w = t.trades.filter(x => T - x.t <= 60000);
    if (w.length < (c.hotMinTxns ?? 40)) return;
    const buySol = w.reduce((a, x) => a + (x.type === 'buy' ? x.sol : 0), 0);
    if (buySol < (c.hotMinBuySol ?? 8)) return;
    if (c.hotMinBuyers > 0 && new Set(w.filter(x => x.type === 'buy').map(x => x.trader)).size < c.hotMinBuyers) return;
    if (c.hotNeedNet && buySol <= w.reduce((a, x) => a + (x.type === 'sell' ? x.sol : 0), 0)) return;
    if (!t.athMcapSol) return;
    const dd = (1 - t.mcapSol / t.athMcapSol) * 100;
    if (dd < (c.hotDipMin ?? 20) || dd > (c.hotDipMax ?? 40)) return;
    const mcapUsd = t.mcapSol * this.solUsd;
    if (mcapUsd < c.minMcapUsd || mcapUsd > c.maxMcapUsd) return;
    if (this.positions.size + this.pending.size >= c.maxOpen) return;
    if (!this.marketGateOk()) {                              // market dumping (or no data): skip for now, may buy later
      if (t.gateSkip !== true) { t.gateSkip = true; this.status.gate.skipped++; this.log(`🚦 ${t.symbol} qualified but the market is dumping (sell/buy ${this.status.gate.ratio} over ${c.marketGateMin} min) – skipped`, 'info'); }
      return;
    }
    let scoreTxt = '';
    if (this.scorer) {                                       // V2.7: skip setups the frozen scorer ranks below its top 20%
      const f = this.entryFeatures(t, T), z = this.scoreEntry(f), st = this.status.scorer = this.status.scorer || { kept: 0, skipped: 0 };
      if (z < this.scorer.thr) { if (t.scoreSkip !== true) { t.scoreSkip = true; st.skipped++; } return; }
      st.kept++; scoreTxt = ` · score ${z.toFixed(2)}`;
    }
    if (this.bundleGate(t) !== 'go') return;
    this.placeBuy(t, ` · hot+dip −${dd.toFixed(0)}% (${w.length} trades, ${buySol.toFixed(1)} SOL in 60s)${scoreTxt}`, { dipPct: +dd.toFixed(1), txns60: w.length, buySol60: +buySol.toFixed(2) });
    this.onSubscribe?.(t.mint);   // keep its price coming in while we hold it
  }

  // V3 trading bot: the learner calls this for coins in its top picks; stream them so we can enter and exit
  v3Pick(mint, score, why) {
    const t = this.tokens.get(mint); if (!t || t.blocked) return;
    t.v3 = score; t.v3Pick = now();
    this.onSubscribe(mint);
    this.onPickRecord?.({ txType: 'v3pick', mint, score, mcap: t.mcapSol });   // saved with the feed so replay.js can test exits on V3's picks
    this.log(`🧠 V3 picked ${t.symbol} (score ${score}, ${why})${this.config.paused ? ' – watching only (paused), recording its price path' : ''}`, 'ai');
  }

  // Helius holder check: 'go' | 'wait' | 'block'. Fails open (lets the trade through) if Helius errors.
  bundleGate(t) {
    if (!this.bundleCheck || this.config.bundleFilter === false) return 'go';
    const st = this.status.bundle = this.status.bundle || { checks: 0, blocked: 0, errors: 0 };
    if (!t.bundle) {
      t.bundle = { pending: true };
      this.bundleCheck(t.mint).then(r => {
        t.bundle = r;
        if (r.skipped) return;
        st.checks++;
        if (!r.ok) {
          st.blocked++;
          this.log(`🚫 skipped ${t.symbol}: looks bundled – ${r.reason}`, 'warn');
          t.setup = null; t.traded = true;
        }
      }).catch(e => {
        t.bundle = { ok: true, error: e.message }; st.errors++; st.lastError = e.message;
        if (st.errors <= 3 || st.errors % 20 === 0) this.log(`Holder check failed (${e.message}) – trading without it`, 'warn');
      });
      return 'wait';
    }
    if (t.bundle.pending) return 'wait';
    return t.bundle.ok ? 'go' : 'block';
  }

  watchDip(t) {
    const c = this.config, st = t.setup, T = now();
    st.high = Math.max(st.high, t.mcapSol);
    const dd = (1 - t.mcapSol / st.high) * 100;
    const holding = [...t.smart.values()].filter(w => !w.sold).length;
    const cancel = why => { this.log(`⏭ skipped ${t.symbol}: ${why}`, 'info'); t.setup = null; t.traded = true; };
    if (holding === 0 && t.smart.size > 0) return cancel('tracked wallets sold');
    if (dd > c.dipMaxPct) return cancel(`kept dumping (−${dd.toFixed(0)}% from high)`);
    if ((T - st.at) / 60000 > c.dipWindowMin) return cancel(`no dip within ${c.dipWindowMin} min`);
    if (dd < c.dipPct) return;
    const last = t.trades[t.trades.length - 1];
    if (!last || last.type !== 'buy') return;              // wait for buyers to step back in
    const mcapUsd = t.mcapSol * this.solUsd;
    if (mcapUsd < c.minMcapUsd * 0.7 || mcapUsd > c.maxMcapUsd) return;
    if (c.maxAgeSec > 0 && (T - t.createdAt) / 1000 > c.maxAgeSec) return cancel(`too old by the time it dipped (${Math.round((T - t.createdAt) / 1000)}s)`);
    if (this.positions.size + this.pending.size >= c.maxOpen) return;
    if (this.bundleGate(t) !== 'go') return;               // holder check still running (or failed → handled there)
    t.setup = null;
    this.placeBuy(t, ` · dip −${dd.toFixed(0)}%`, { dipPct: +dd.toFixed(1), highUsd: Math.round(st.high * this.solUsd), waitSec: Math.round((T - st.at) / 1000), setupScore: st.score });
  }

  placeBuy(t, suffix, extra = {}) {
    const c = this.config, mcapUsd = t.mcapSol * this.solUsd;
    const score = Math.max(t.score, extra.setupScore || 0);
    const size = score >= c.convictionScore ? c.convictionSize : c.baseSize;
    if (this.balance < size + c.buyTipSol) { this.log(`skip ${t.symbol}: not enough paper SOL`, 'warn'); t.traded = true; return; }
    t.traded = true;
    const T0 = now();
    const entry = { score: t.score, reasons: t.reasons.slice(), mcapUsd: Math.round(mcapUsd), ageSec: Math.round((T0 - t.createdAt) / 1000),
      progress: +t.progress.toFixed(2), migrated: t.migrated, devSold: t.devSold, hasX: !!t.meta?.twitter, hasWeb: !!t.meta?.website,
      ai: t.ai && typeof t.ai.score === 'number' ? t.ai.score : null, conviction: score >= c.convictionScore, mode: c.entryMode || 'chase', ...extra,
      wallets: [...t.smart.entries()].filter(([, w]) => !w.sold && T0 - w.t < 600000).map(([a, w]) => ({ a, label: w.label })),
      narrative: (t.reasons.find(r => /narrative|trending/.test(r)) || null), xMentions: t.x && !t.x.pending ? t.x.count : null,
      bundle: t.bundle && !t.bundle.pending && !t.bundle.skipped ? { top10Pct: t.bundle.top10Pct, maxPct: t.bundle.maxPct, fresh: t.bundle.fresh, freshPct: t.bundle.freshPct, sameFunder: t.bundle.sameFunder, error: t.bundle.error } : null };
    this.pending.set(t.mint, { side: 'buy', sol: size, reason: `score ${score}${score >= c.convictionScore ? ' (conviction)' : ''}${suffix}`, reasons: t.reasons.slice(0, 6), entry });
  }

  impactPct(sol, t) {
    const pool = t.migrated ? Math.max(t.vSol, 85) * 2 : Math.max(t.vSol, 30);
    return this.config.baseSlippagePct + (sol / pool) * 100;
  }

  fill(order, t) {
    const c = this.config;
    if (order.side === 'buy') {
      const slip = this.impactPct(order.sol, t);
      const px = t.mcapSol * (1 + slip / 100);
      const fee = order.sol * c.platformFeePct / 100;
      const tokens = (order.sol - fee) / (px / LAMPORTS_SUPPLY);
      this.balance -= order.sol + c.buyTipSol;
      let p = this.positions.get(t.mint);
      if (p) { // add
        p.tokens += tokens; p.cost += order.sol + c.buyTipSol; p.added = true;
      } else {
        p = { mint: t.mint, symbol: t.symbol, name: t.name, openedAt: now(), entryMcap: px, tokens, initialTokens: tokens,
          cost: order.sol + c.buyTipSol, realized: 0, peakPct: 0, tpHit: 0, reason: order.reason, reasons: order.reasons, entry: order.entry || null, name: t.name };
        this.positions.set(t.mint, p);
      }
      p.avgMcap = (p.cost) / (p.tokens / LAMPORTS_SUPPLY);
      this.trades.unshift({ t: now(), mint: t.mint, symbol: t.symbol, side: 'BUY', sol: order.sol, mcapUsd: px * this.solUsd, reason: order.reason });
      this.log(`🟢 BUY ${t.symbol} ${order.sol} SOL @ $${this.usd(px)} – ${order.reason}`, 'buy');
      this.onEvent({ type: 'buy', t: now(), mint: t.mint, symbol: t.symbol, name: t.name, sol: order.sol, mcapUsd: px * this.solUsd, reason: order.reason });
    }
  }

  value(p, t) { return p.tokens * (t.mcapSol / LAMPORTS_SUPPLY); }
  pnlPct(p, t) { return ((this.value(p, t) + p.realized) / p.cost - 1) * 100; }
  movePct(p, t) { return (t.mcapSol / p.entryMcap - 1) * 100; }

  manage(p, t) {
    const c = this.config;
    const move = this.movePct(p, t);          // price move from entry
    p.peakPct = Math.max(p.peakPct, move);
    const ageMin = (now() - p.openedAt) / 60000;

    const heldSec = (now() - p.openedAt) / 1000;
    if (c.momentumExitSec > 0 && p.tpHit === 0 && heldSec >= c.momentumExitSec && p.peakPct < c.momentumNeedPct && move <= c.momentumCutPct)
      return this.sell(p, t, 100, `no momentum after ${Math.round(heldSec)}s (${move.toFixed(0)}%)`);
    // sell wave: a burst of selling (more SOL out than in over the last few seconds) usually comes before the price
    // finishes dropping – stops on fast coins fill near -27%, so try to leave before the stop is even hit
    if (c.sellWaveSec > 0) {
      const T = now(), w = t.trades.filter(x => T - x.t <= c.sellWaveSec * 1000);
      let sold = 0, bought = 0; for (const x of w) { if (x.type === 'sell') sold += x.sol; else bought += x.sol; }
      if (sold >= (c.sellWaveMinSol || 2) && sold >= (c.sellWaveRatio || 2) * bought && move < (c.sellWaveBelowPct ?? 999))
        return this.sell(p, t, 100, `sell wave (${sold.toFixed(1)} SOL out in ${c.sellWaveSec}s, ${move.toFixed(0)}%)`);
    }
    const locked = c.breakevenAfterPct > 0 && p.peakPct >= c.breakevenAfterPct;
    if (move <= (locked ? c.breakevenLockPct : c.hardStopPct)) return this.sell(p, t, 100, locked ? `breakeven stop (peak +${p.peakPct.toFixed(0)}%)` : `stop ${move.toFixed(0)}%`);
    if (c.addOnDip && !p.added && move <= -15 && move > -25 && t.score >= c.convictionScore &&
        [...t.smart.values()].some(w => !w.sold) && this.balance > c.baseSize + c.buyTipSol) {
      this.pending.set(t.mint, { side: 'buy', sol: c.baseSize, reason: 'add on dip (conviction)' });
      return;
    }
    if (c.preMigrationSellPct > 0 && !p.preMigSold && !t.migrated && (t.progress || 0) >= c.preMigrationAt && move > 0) {
      p.preMigSold = true;
      return this.sell(p, t, c.preMigrationSellPct, `sell before migration (${Math.round(t.progress * 100)}% bonded)`);
    }
    const tp = c.takeProfits[p.tpHit];
    if (tp && move >= tp.at) { p.tpHit++; return this.sell(p, t, tp.sell, `clip +${tp.at}%`); }
    if (p.tpHit > 0) {
      const peakMult = 1 + p.peakPct / 100, curMult = 1 + move / 100;
      if (curMult <= peakMult * (1 - c.trailAfterFirstTpPct / 100)) return this.sell(p, t, 100, `trail stop (peak +${p.peakPct.toFixed(0)}%)`);
    }
    if (ageMin > c.timeStopMin && move < 15 && p.tpHit === 0) return this.sell(p, t, 100, `time stop ${c.timeStopMin}m`);
  }

  sell(p, t, pct, reason) {
    const c = this.config;
    const tokens = pct >= 100 ? p.tokens : p.tokens * pct / 100;
    if (tokens <= 0) return;
    const gross = tokens * (t.mcapSol / LAMPORTS_SUPPLY);
    const slip = this.impactPct(gross, t);
    const net = gross * (1 - slip / 100) * (1 - c.platformFeePct / 100) - c.sellTipSol;
    p.tokens -= tokens; p.realized += net;
    this.balance += net;
    const full = pct >= 100 || p.tokens < p.initialTokens * 0.01;
    this.trades.unshift({ t: now(), mint: t.mint, symbol: t.symbol, side: full ? 'SELL ALL' : `SELL ${pct}%`, sol: net, mcapUsd: t.mcapSol * this.solUsd, reason });
    this.log(`${net > 0 ? '💰' : '🔴'} ${full ? 'EXIT' : 'CLIP ' + pct + '%'} ${t.symbol} +${net.toFixed(3)} SOL – ${reason}`, net >= 0 ? 'sell' : 'loss');
    if (!full) this.onEvent({ type: 'clip', t: now(), mint: t.mint, symbol: t.symbol, name: t.name, sol: net, pct, mcapUsd: t.mcapSol * this.solUsd, reason });
    if (full) {
      const pnl = p.realized - p.cost;
      this.onEvent({ type: 'exit', t: now(), mint: t.mint, symbol: t.symbol, name: t.name, sol: net, pnlSol: pnl, pnlPct: (p.realized / p.cost - 1) * 100,
        heldMin: (now() - p.openedAt) / 60000, mcapUsd: t.mcapSol * this.solUsd, reason, equity: this.equityNow(),
        entry: p.entry, peakPct: p.peakPct, tpHit: p.tpHit, cost: p.cost, migratedAtExit: t.migrated, athMultiple: p.entryMcap ? t.athMcapSol / p.entryMcap : null });
      this.positions.delete(p.mint);
      this.trades.unshift({ t: now(), mint: t.mint, symbol: t.symbol, side: 'CLOSED', sol: pnl, pnlPct: (p.realized / p.cost - 1) * 100,
        heldMin: (now() - p.openedAt) / 60000, reason, closed: true, entryReason: p.reason });
    }
    if (this.trades.length > 2000) this.trades.length = 2000;
  }

  // periodic housekeeping: dead positions, pruning, equity
  housekeeping() {
    const T = now(), c = this.config;
    for (const p of [...this.positions.values()]) {
      const t = this.tokens.get(p.mint);
      if (!t) continue;
      if ((T - t.lastTrade) / 60000 > c.deadMin) this.sell(p, t, 100, `dead – no trades ${c.deadMin}m`);
      else this.manage(p, t);
    }
    for (const [mint, t] of this.tokens) {
      const age = T - t.createdAt, idle = T - t.lastTrade;
      if (this.positions.has(mint)) continue;
      // stop paying for coins that went nowhere: no tracked-wallet buy for 8 min and score well below the buy line
      const stale = this.config.economy && t.lastSmart && T - t.lastSmart > (c.staleMin || 3) * 60000 && t.score < c.entryScore - 15 && !this.pending.has(mint) && !t.setup;
      if (age > 30 * 60000 || stale || (idle > 4 * 60000 && age > 4 * 60000)) {
        this.tokens.delete(mint); this.onUnsubscribe(mint);
      }
    }
    if (this.tokens.size > 600) {
      const old = [...this.tokens.values()].filter(t => !this.positions.has(t.mint)).sort((a, b) => a.lastTrade - b.lastTrade).slice(0, this.tokens.size - 600);
      for (const t of old) { this.tokens.delete(t.mint); this.onUnsubscribe(t.mint); }
    }
    const last = this.equity[this.equity.length - 1];
    if (!last || T - last.t > 30000) {
      this.equity.push({ t: T, v: +this.equityNow().toFixed(4) });
      if (this.equity.length > 3000) this.equity.splice(0, this.equity.length - 3000);
    }
  }

  equityNow() {
    let v = this.balance;
    for (const p of this.positions.values()) { const t = this.tokens.get(p.mint); if (t) v += this.value(p, t); }
    return v;
  }

  // ---------- AI ----------
  requestAi(t) {
    const T = now();
    this.aiCalls = this.aiCalls.filter(x => T - x < 60000);
    if (this.aiCalls.length >= this.config.ai.maxPerMin) return;
    this.aiCalls.push(T);
    t.ai = { pending: true };
    const sibs = [...this.tokens.values()].filter(o => o !== t && T - o.createdAt < 3600000 && o.trades.length > 10)
      .sort((a, b) => b.trades.length - a.trades.length).slice(0, 25).map(o => `${o.name} ($${o.symbol})`);
    this.aiJudge({ name: t.name, symbol: t.symbol, description: t.meta?.description, twitter: t.meta?.twitter, website: t.meta?.website,
      mcapUsd: Math.round(t.mcapSol * this.solUsd), narratives: this.config.narratives, otherTrending: sibs })
      .then(r => { t.ai = r; this.score(t); if (r?.reason) this.log(`🧠 ${t.symbol}: ${r.score}/10 – ${r.reason}`, 'ai'); })
      .catch(e => { t.ai = { score: null, reason: 'AI error' }; this.status.ai = 'error: ' + e.message; });
  }

  // ---------- Helpers / views ----------
  usd(mcapSol) {
    const v = mcapSol * this.solUsd;
    return v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v.toFixed(0);
  }

  setWallets(list) {
    this.wallets = new Map(list.slice(0, this.config.maxTrackedWallets));
  }

  snapshot() {
    const T = now();
    const radar = [...this.tokens.values()].filter(t => t.trades.length > 2 && !t.blocked)
      .sort((a, b) => b.score - a.score).slice(0, 25).map(t => ({
        mint: t.mint, name: t.name, symbol: t.symbol, score: t.score, reasons: t.reasons, mcapUsd: t.mcapSol * this.solUsd,
        athUsd: t.athMcapSol * this.solUsd, progress: t.progress, migrated: t.migrated, ageSec: Math.round((T - t.createdAt) / 1000),
        smart: [...t.smart.values()].filter(w => !w.sold).length, traded: !!t.traded, waiting: !!t.setup, v3: t.v3 ?? null, ai: t.ai && !t.ai.pending ? t.ai : null,
        twitter: t.meta?.twitter || null,
      }));
    const positions = [...this.positions.values()].map(p => {
      const t = this.tokens.get(p.mint);
      return { ...p, mcapUsd: t ? t.mcapSol * this.solUsd : 0, entryUsd: p.entryMcap * this.solUsd, value: t ? this.value(p, t) : 0,
        pnlPct: t ? this.pnlPct(p, t) : 0, pnlSol: t ? this.value(p, t) + p.realized - p.cost : 0, heldMin: (T - p.openedAt) / 60000 };
    });
    const closed = this.trades.filter(x => x.closed);
    const wins = closed.filter(x => x.sol > 0);
    const realized = closed.reduce((a, b) => a + b.sol, 0);
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const todayClosed = closed.filter(x => x.t >= d0.getTime());
    const today = { start: d0.getTime(), realized: todayClosed.reduce((a, b) => a + b.sol, 0), wins: todayClosed.filter(x => x.sol > 0).length, losses: todayClosed.filter(x => x.sol <= 0).length };
    return {
      t: T, botName: this.botName || "", config: this.config, today, solUsd: this.solUsd, status: this.status, balance: this.balance, equity: this.equityNow(),
      start: this.config.startingBalance, realized, closedCount: closed.length, winRate: closed.length ? wins.length / closed.length : 0,
      avgWin: wins.length ? wins.reduce((a, b) => a + b.sol, 0) / wins.length : 0,
      avgLoss: closed.length - wins.length ? closed.filter(x => x.sol <= 0).reduce((a, b) => a + b.sol, 0) / (closed.length - wins.length) : 0,
      best: closed.reduce((a, b) => (!a || b.sol > a.sol ? b : a), null),
      learn: this.learn ? { observed: this.learn.observed, labeled: this.learn.labeled, runners: this.learn.runners, pending: this.learn.pendingChecks, meta: this.learn.meta,
        model: this.learn.model ? { active: this.learn.model.active, n: this.learn.model.n, test: this.learn.model.test, trainedAt: this.learn.model.trainedAt } : null,
        lastTrain: this.learn.lastTrain, recent: this.learn.top.slice(0, 8) } : null,
      watching: this.tokens.size, trackedWallets: this.wallets.size, autoNarratives: this.autoNarratives.slice(0, 20),
      radar, positions, trades: this.trades.slice(0, 120), equityCurve: this.equity, logs: this.logs.slice(0, 80),
    };
  }

  toStore() {
    return { config: this.config, wallets: Object.fromEntries(this.wallets), balance: this.balance,
      positions: [...this.positions.values()], trades: this.trades, equity: this.equity };
  }

  reset() {
    this.balance = this.config.startingBalance; this.positions.clear(); this.pending.clear();
    this.trades = []; this.equity = []; for (const t of this.tokens.values()) t.traded = false;
    this.log('Paper account reset', 'warn');
  }
}

// Parse wallet lists: Axiom/Swaggy tracker export JSON, or one address per line ("address name").
export function parseWallets(text) {
  const out = [];
  const trimmed = String(text || '').trim();
  try {
    const j = JSON.parse(trimmed);
    const arr = Array.isArray(j) ? j : (j.wallets || j.trackedWallets || []);
    for (const w of arr) {
      const addr = typeof w === 'string' ? w : (w.trackedWalletAddress || w.address || w.wallet);
      if (addr && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) out.push([addr, (w.name || w.label || addr.slice(0, 4)).toString().slice(0, 24)]);
    }
    return out;
  } catch { /* not JSON */ }
  for (const line of trimmed.split(/\r?\n/)) {
    const m = line.match(/([1-9A-HJ-NP-Za-km-z]{32,44})\s*[,;:\t ]?\s*(.*)/);
    if (m) out.push([m[1], (m[2] || m[1].slice(0, 4)).trim().slice(0, 24)]);
  }
  return out;
}
