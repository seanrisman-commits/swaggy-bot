// Live data: PumpPortal websocket (free), token metadata, Dexscreener "dex paid", SOL price, optional Claude judge.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// PumpPortal only streams trades / wallet activity to API keys funded with >= 0.02 SOL.
// Put the key in pumpportal-key.txt next to this file, or set PUMPPORTAL_API_KEY.
function readKey() {
  if (process.env.PUMPPORTAL_API_KEY) return process.env.PUMPPORTAL_API_KEY.replace(/\s+/g, '');
  try { return fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'pumpportal-key.txt'), 'utf8').replace(/\s+/g, ''); } catch { return ''; }
}
const PP_KEY = readKey();
const WS_URL = 'wss://pumpportal.fun/api/data' + (PP_KEY ? '?api-key=' + encodeURIComponent(PP_KEY) : '');

async function getJson(url, opts = {}, ms = 6000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

export function startLive(engine) {
  let ws, alive = false, backoff = 1000, keyWarned = false, keyRetry = null;
  const MUTED_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'muted-wallets.json');
  const MUTE_PER_HOUR = 40;
  const walletHits = new Map();
  let muted = new Set(); try { muted = new Set(JSON.parse(fs.readFileSync(MUTED_FILE, 'utf8'))); } catch {}
  engine.status.muted = muted.size;
  const counts = {};
  const usage = { day: new Date().toDateString(), events: 0 };
  setInterval(() => {
    if (!alive) return;
    const tr = (counts.buy || 0) + (counts.sell || 0);
    if (usage.day !== new Date().toDateString()) { usage.day = new Date().toDateString(); usage.events = 0; }
    usage.events += tr;
    engine.status.usage = { events: usage.events, sol: +(usage.events * 0.000001).toFixed(5), watched: subscribed.size, walletMsgs: counts.acct || 0 };
    engine.status.muted = muted.size;
    engine.log(`Last minute: ${counts.create || 0} new coins, ${tr} trades, ${counts.migrate || 0} migrations · data used today ≈ ${(usage.events * 0.000001).toFixed(4)} SOL`, 'info');
    if (tr === 0 && (counts.create || 0) > 3 && subscribed.size > 0) { zeroMins++; if (zeroMins === 10) engine.log('No trades for 10 minutes while coins keep launching. Your PumpPortal wallet is probably under 0.02 SOL – top it up.', 'warn'); }
    else zeroMins = 0;
    for (const k in counts) delete counts[k];
  }, 60000);
  let zeroMins = 0;
  const subscribed = new Set();
  const queue = [];

  const send = obj => { if (alive) ws.send(JSON.stringify(obj)); else queue.push(obj); };

  engine.onSubscribe = mint => {
    if (subscribed.has(mint)) return;
    // "research only" mode: this bot doesn't trade, so it doesn't pay to follow coins for itself (the recorder still records)
    if (engine.config.tradingOff && !engine.positions.has(mint) && !engine.pending.has(mint)) return;
    const cap = engine.config.economy ? (engine.config.maxStreamed || 8) : Infinity;
    if (subscribed.size >= cap && !engine.positions.has(mint) && !engine.pending.has(mint)) {
      // make room: drop the lowest-scoring streamed coin we don't hold; skip the new one if it's the weakest
      const mine = engine.tokens.get(mint);
      const drop = [...subscribed].filter(m => !engine.positions.has(m) && !engine.pending.has(m))
        .map(m => engine.tokens.get(m)).filter(Boolean).sort((a, b) => a.score - b.score)[0];
      if (!drop || (mine && drop.score >= mine.score && mine.smart.size < 2)) return;
      engine.tokens.delete(drop.mint); engine.onUnsubscribe(drop.mint);
    }
    subscribed.add(mint);
    send({ method: 'subscribeTokenTrade', keys: [mint] });
    enrich(engine, mint);
  };
  engine.onWatch = async mint => {
    await enrich(engine, mint);
    const t = engine.tokens.get(mint);
    if (t && !t.blocked && engine.matchesNarrative(t)) engine.onSubscribe(mint);
  };
  engine.onUnsubscribe = mint => {
    if (!subscribed.delete(mint)) return;
    send({ method: 'unsubscribeTokenTrade', keys: [mint] });
  };

  // ---- research recorder (main bot): follow EVERY new coin's trades for its first few minutes, just to save them
  // for research / V3 training / V2.4. Never fed to the trading engine. Paced against a daily SOL budget
  // (PumpPortal bills ~0.000001 SOL per message), so the budget lasts the whole UTC day.
  const recSeen = new Set();
  const rec = { subs: new Map(), day: new Date().toISOString().slice(0, 10), msgs: 0, coins: 0, skipped: 0, dropped: 0 };
  // the day's spend survives restarts, so a restart can't reset the budget
  const REC_FILE = path.join(engine.dataDir || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data'), 'recorder-today.json');
  try { const sv = JSON.parse(fs.readFileSync(REC_FILE, 'utf8')); if (sv.day === rec.day) Object.assign(rec, { msgs: sv.msgs || 0, coins: sv.coins || 0, skipped: sv.skipped || 0, dropped: sv.dropped || 0 }); } catch {}
  const recBudgetMsgs = () => (engine.config.recordBudgetSol || 0) / 0.000001;
  const recAllowed = () => {
    const d = new Date(), dayFrac = (d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds()) / 86400;
    return rec.msgs < recBudgetMsgs() * Math.min(1, dayFrac + 0.03);
  };
  const recOn = () => engine.recordTicks && (engine.config.recordAllSec || 0) > 0 && (engine.config.recordBudgetSol || 0) > 0;
  function recStart(mint) {
    if (!recOn() || subscribed.has(mint) || rec.subs.has(mint)) return;
    const day = new Date().toISOString().slice(0, 10);
    if (day !== rec.day) Object.assign(rec, { day, msgs: 0, coins: 0, skipped: 0, dropped: 0 });
    if (!recAllowed() || rec.subs.size >= 300) { rec.skipped++; return; }
    rec.subs.set(mint, { start: Date.now(), total: 0, until: Date.now() + engine.config.recordAllSec * 1000, hard: Date.now() + 900000, hits: [] });
    rec.coins++;
    send({ method: 'subscribeTokenTrade', keys: [mint] });
  }
  setInterval(() => {
    const T = Date.now();
    for (const [mint, r] of rec.subs) {
      r.hits = r.hits.filter(h => T - h <= 60000);
      if (r.hits.length >= 15 && T < r.hard) r.until = Math.max(r.until, T + 60000);   // still busy: keep following (max 15 min)
      // dead on arrival: stop paying for it. Nov 24 coverage study: <10 trades at 20 s keeps 97% of signal coins for ~14% fewer msgs
      const dead = T - r.start >= (engine.config.recordDeadCheckSec ?? 20) * 1000 && r.total < (engine.config.recordMinTrades30s ?? 10);
      if (T >= r.until || dead || !recOn()) {
        if (dead) rec.dropped = (rec.dropped || 0) + 1;
        rec.subs.delete(mint);
        if (!subscribed.has(mint)) send({ method: 'unsubscribeTokenTrade', keys: [mint] });
      }
    }
    if (recOn()) try { fs.writeFileSync(REC_FILE, JSON.stringify({ day: rec.day, msgs: rec.msgs, coins: rec.coins, skipped: rec.skipped, dropped: rec.dropped })); } catch {}
    engine.status.recorder = { on: recOn(), following: rec.subs.size, coinsToday: rec.coins, skippedToday: rec.skipped, droppedDead: rec.dropped || 0,
      msgsToday: rec.msgs, solToday: +(rec.msgs * 0.000001).toFixed(4), budgetSol: engine.config.recordBudgetSol || 0 };
  }, 10000);

  // ---- V2.4: read the main bot's recording as a second trade feed (no extra data cost), ~1 s behind
  if (engine.tailTicksDir) {
    let tDay = '', tPos = 0, tBuf = '';
    setInterval(() => {
      const day = new Date().toISOString().slice(0, 10), f = path.join(engine.tailTicksDir, day + '.jsonl');
      if (day !== tDay) { tDay = day; tPos = 0; tBuf = ''; try { tPos = fs.statSync(f).size; } catch {} }   // start at the end: live only
      let size; try { size = fs.statSync(f).size; } catch { return; }
      if (size <= tPos) return;
      let fd; try { fd = fs.openSync(f, 'r'); const b = Buffer.alloc(Math.min(size - tPos, 8e6)); fs.readSync(fd, b, 0, b.length, tPos); tPos += b.length; tBuf += b.toString('utf8'); }
      catch { return; } finally { if (fd !== undefined) fs.closeSync(fd); }
      const lines = tBuf.split('\n'); tBuf = lines.pop();
      for (const l of lines) {
        let r; try { r = JSON.parse(l); } catch { continue; }
        if ((r.tx !== 'buy' && r.tx !== 'sell') || subscribed.has(r.mint)) continue;   // our own coin feed already has these
        try { engine.onTrade({ txType: r.tx, mint: r.mint, traderPublicKey: r.tr, solAmount: r.sol, marketCapSol: r.mc, vSolInBondingCurve: r.v, newTokenBalance: r.nb, pool: r.pool }); } catch {}
      }
    }, 1000);
    engine.log(`Reading the main bot's recorded trades as an extra feed (${engine.tailTicksDir})`, 'info');
  }

  engine.resubscribeWallets = () => {
    if (engine.tailTicksDir) {        // side bots get every trade from the recorder file: a paid wallet feed of their own is wasted data
      engine.log('Using the recorder feed only (no separate wallet feed, saves data)', 'info');
      return;
    }
    if (engine.config.tradingOff) {   // no wallet tracking in research-only mode: it costs data and only feeds this bot's trading
      if (engine.wallets.size) send({ method: 'unsubscribeAccountTrade', keys: [...engine.wallets.keys()] });
      engine.log('Research-only mode: not trading and not tracking wallets (recorder still on)', 'info');
      return;
    }
    const keys = [...engine.wallets.keys()].filter(k => !muted.has(k));
    for (let i = 0; i < keys.length; i += 200) send({ method: 'subscribeAccountTrade', keys: keys.slice(i, i + 200) });
    engine.log(`Tracking ${keys.length} wallets`, 'info');
  };

  let downSince = 0;   // when the feed dropped (for the outage log)
  // watchdog: an open-but-silent socket never fires onclose, so force a reconnect after 3 quiet minutes
  let connectStarted = 0, lastWsMsg = 0, lastWsTrade = 0, lastTradeKick = 0;
  setInterval(() => {
    // a connection attempt that never opens (or never fails) used to hang forever: give it 60 s, then retry
    if (!alive && ws && ws.readyState === 0 && connectStarted && Date.now() - connectStarted > 60000) {
      engine.log('PumpPortal connection attempt hung for 60 s – retrying', 'warn');
      connectStarted = 0; try { ws.onclose = null; ws.onerror = null; ws.close(); } catch {}
      setTimeout(connect, 1000);
      return;
    }
    // launches still arriving but no trades for 5 min although we follow coins = the trade stream died (Nov 24 05:38-09:09): reconnect
    const following = subscribed.size + (rec ? rec.subs.size : 0);
    if (alive && ws && following > 0 && lastWsTrade && Date.now() - lastWsTrade > 300000 && Date.now() - lastWsMsg < 60000 && Date.now() - lastTradeKick > 600000) {
      lastTradeKick = Date.now();
      engine.log(`PumpPortal is sending launches but no trades for ${Math.round((Date.now() - lastWsTrade) / 60000)} min while following ${following} coins – reconnecting`, 'warn');
      try { ws.close(); } catch {}
      return;
    }
    if (alive && ws && Date.now() - (lastWsMsg || engine.status.lastMsg || 0) > 180000) {
      engine.log('PumpPortal feed went quiet for 3 min – reconnecting', 'warn');
      try { ws.close(); } catch {}
    }
  }, 30000);

  // ---- tick recorder (main bot only): every feed message, for replay.js backtests ----
  let tickDay = '', tickStream = null, lastSolRec = 0;
  function record(m) {
    if (!engine.recordTicks || m.message || m.errors) return;
    const d = new Date().toISOString().slice(0, 10);
    if (d !== tickDay) {
      try { tickStream?.end(); const dirT = path.join(engine.dataDir || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data'), 'ticks');
        fs.mkdirSync(dirT, { recursive: true }); tickStream = fs.createWriteStream(path.join(dirT, d + '.jsonl'), { flags: 'a' }); tickDay = d; } catch { return; }
    }
    const ts = Date.now();
    if (ts - lastSolRec > 60000 && engine.solUsd) { lastSolRec = ts; tickStream.write(JSON.stringify({ ts, solUsd: engine.solUsd }) + '\n'); }
    const r = { ts, tx: m.txType || (m.pool && m.signature ? 'migrate' : '?'), mint: m.mint };
    for (const [k, f] of [['tr', 'traderPublicKey'], ['sol', 'solAmount'], ['mc', 'marketCapSol'], ['v', 'vSolInBondingCurve'], ['nb', 'newTokenBalance'],
      ['ib', 'initialBuy'], ['n', 'name'], ['s', 'symbol'], ['uri', 'uri'], ['pool', 'pool'], ['score', 'score'], ['pmc', 'mcap']]) if (m[f] != null) r[k] = m[f];
    tickStream.write(JSON.stringify(r) + '\n');
  }

  engine.onPickRecord = r => record(r);

  function connect() {
    engine.status.feed = 'connecting';
    connectStarted = Date.now();
    ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      alive = true; backoff = 1000;
      if (downSince) { engine.log(`✅ PumpPortal feed is back after ${Math.round((Date.now() - downSince) / 60000)} min down`, 'info'); downSince = 0; }
      engine.status.feed = PP_KEY ? 'live' : 'live – checking access';
      engine.log(`Connected to PumpPortal live feed${PP_KEY ? ' (API key loaded)' : ' (no API key)'}`, 'info');
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
      ws.send(JSON.stringify({ method: 'subscribeMigration' }));
      if (subscribed.size) {
        const keys = [...subscribed];
        for (let i = 0; i < keys.length; i += 200) ws.send(JSON.stringify({ method: 'subscribeTokenTrade', keys: keys.slice(i, i + 200) }));
      }
      if (rec.subs.size) { const k = [...rec.subs.keys()]; for (let i = 0; i < k.length; i += 200) ws.send(JSON.stringify({ method: 'subscribeTokenTrade', keys: k.slice(i, i + 200) })); }
      if (engine.wallets.size) engine.resubscribeWallets();
      while (queue.length) ws.send(JSON.stringify(queue.shift()));
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (!m) return;
      lastWsMsg = Date.now(); if (m.txType === 'buy' || m.txType === 'sell') lastWsTrade = lastWsMsg;
      record(m);
      if (m.message || m.errors) {
        const txt = String(m.message || m.errors);
        if (/api key/i.test(txt) && !keyRetry) {
          // unfunded key: reconnect every 5 min so trades come back on their own once the wallet is topped up
          keyRetry = setTimeout(() => { keyRetry = null; keyWarned = false; engine.log('Re-checking whether the PumpPortal wallet has been topped up…', 'info'); try { ws.close(); } catch {} }, 300000);
        }
        if (/api key/i.test(txt) && !keyWarned) {
          keyWarned = true;
          engine.status.feed = 'live – NEW COINS ONLY (trades need a PumpPortal API key)';
          engine.log('PumpPortal needs an API key funded with 0.02 SOL to stream trades. See README → "PumpPortal key". Without it the bot sees launches but can\'t score or trade them.', 'warn');
        }
        return;
      }
      engine.status.lastMsg = Date.now();
      counts[m.txType] = (counts[m.txType] || 0) + 1;
      // cost control: find tracked wallets that spam trades (sniper/bundle bots) and stop paying for them
      if ((m.txType === 'buy' || m.txType === 'sell') && engine.wallets.has(m.traderPublicKey) && !subscribed.has(m.mint)) {
        counts.acct = (counts.acct || 0) + 1;
        const w = m.traderPublicKey, h = walletHits.get(w) || [];
        h.push(Date.now()); while (h.length && Date.now() - h[0] > 3600000) h.shift(); walletHits.set(w, h);
        if (h.length > MUTE_PER_HOUR && !muted.has(w)) {
          muted.add(w); send({ method: 'unsubscribeAccountTrade', keys: [w] });
          engine.log(`🔇 Muted ${engine.wallets.get(w)}: ${h.length} trades in the last hour (bot-like, costs data, little signal)`, 'warn');
          try { fs.writeFileSync(MUTED_FILE, JSON.stringify([...muted])); } catch {}
        }
      }
      if ((m.txType === 'buy' || m.txType === 'sell') && rec.subs.has(m.mint) && !subscribed.has(m.mint)) {
        rec.msgs++; const rs = rec.subs.get(m.mint); rs.hits.push(Date.now()); rs.total++;
        if (!engine.wallets.has(m.traderPublicKey)) return;            // research only: saved above, not traded on
        const sig = m.signature || `${m.traderPublicKey}:${m.solAmount}:${m.marketCapSol}`;   // tracked-wallet trade: may arrive twice (wallet + coin feed)
        if (recSeen.has(sig)) return; recSeen.add(sig); if (recSeen.size > 5000) recSeen.clear();
      }
      try {
        if (m.txType === 'create') { engine.onNewToken(m); recStart(m.mint); }
        else if (m.txType === 'buy' || m.txType === 'sell') engine.onTrade(m);
        else if (m.txType === 'migrate' || (m.mint && m.pool && m.signature && !m.txType)) engine.onMigration(m);
      } catch (e) { engine.log('handler error: ' + e.message, 'warn'); }
    };
    ws.onclose = ev => {
      if (!downSince) { downSince = Date.now(); engine.log(`⚠️ PumpPortal feed disconnected (code ${ev?.code ?? '?'}) – retrying every 30s until it's back`, 'warn'); }
      alive = false; engine.status.feed = `reconnecting – down ${Math.round((Date.now() - downSince) / 60000)} min`;
      setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 30000);
    };
    ws.onerror = () => { engine.status.feed = 'error – retrying'; };
  }
  connect();

  // SOL price
  const price = async () => {
    try {
      const j = await getJson('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
      if (j?.solana?.usd) engine.solUsd = j.solana.usd;
    } catch {
      try { const j = await getJson('https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT'); if (j?.price) engine.solUsd = +j.price; } catch {}
    }
  };
  price(); setInterval(price, 60000);

  // Dex paid + fallback prices for migrated positions (post-migration trades may not stream)
  setInterval(async () => {
    for (const p of engine.positions.values()) {
      const t = engine.tokens.get(p.mint);
      if (!t) continue;
      if (!t.dexPaid) {
        try {
          const o = await getJson(`https://api.dexscreener.com/orders/v1/solana/${p.mint}`);
          const list = Array.isArray(o) ? o : (o?.orders || []);
          if (list.some(x => x.status === 'approved')) { t.dexPaid = true; engine.log(`💳 ${t.symbol} dexscreener paid`, 'info'); }
        } catch {}
      }
      if (t.migrated && Date.now() - t.lastTrade > 15000) {
        try {
          const d = await getJson(`https://api.dexscreener.com/latest/dex/tokens/${p.mint}`);
          const pair = (d.pairs || []).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
          const mc = pair?.marketCap || pair?.fdv;
          if (mc) { t.mcapSol = mc / engine.solUsd; t.athMcapSol = Math.max(t.athMcapSol, t.mcapSol); t.lastTrade = Date.now(); engine.tick(t); }
        } catch {}
      }
      await sleep(250);
    }
  }, 20000);

  // Trending searches (free stand-in for a Twitter trends feed): Google Trends daily RSS, US + Canada
  const STOP = new Set(['travel', 'weather', 'news', 'today', 'live', 'game', 'score', 'stock', 'stocks', 'price', 'time', '2026', 'this', 'that']);
  const trends = async () => {
    const found = [];
    for (const geo of ['US', 'CA']) {
      try {
        const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 8000);
        const xml = await (await fetch(`https://trends.google.com/trending/rss?geo=${geo}`, { signal: ctl.signal })).text();
        clearTimeout(tm);
        for (const m of xml.matchAll(/<item>\s*<title>([^<]+)<\/title>/g)) {
          const term = m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim().toLowerCase();
          if (term.replace(/[^a-z0-9]/g, '').length >= 4 && !STOP.has(term)) found.push(term);
        }
      } catch {}
    }
    if (found.length) {
      const uniq = [...new Set(found)].slice(0, 40);
      const fresh = uniq.filter(x => !(engine.googleTrends || []).includes(x));
      engine.googleTrends = uniq; engine.mergeTrends();
      if (fresh.length) engine.log(`📈 Trending now: ${fresh.slice(0, 8).join(', ')}${fresh.length > 8 ? '…' : ''}`, 'info');
    }
  };
  trends(); setInterval(trends, 15 * 60000);

  // AI judge
  const key = process.env.ANTHROPIC_API_KEY;
  if (key) {
    engine.status.ai = 'on';
    engine.aiJudge = info => judge(key, engine.config.ai.model, info);
  } else {
    engine.status.ai = 'off (set ANTHROPIC_API_KEY to enable)';
  }
  return { subscribed };
}

async function enrich(engine, mint) {
  const t = engine.tokens.get(mint);
  if (!t) return;
  try {
    if (!t.uri && (t.name === '?' || !t.name || t.needsInfo)) {
      try {
        const c = await getJson(`https://frontend-api-v3.pump.fun/coins/${mint}`, { headers: { accept: 'application/json' } }, 5000);
        if (c?.name) {
          t.name = c.name; t.symbol = c.symbol || t.symbol; t.needsInfo = false;
          t.meta = { description: String(c.description || '').slice(0, 400), twitter: c.twitter || null, website: c.website || null, telegram: c.telegram || null };
          const blocked = engine.config.excludeKeywords.find(k => (t.name + ' ' + t.symbol).toLowerCase().includes(String(k).toLowerCase()));
          if (blocked) t.blocked = `excluded word "${blocked}"`;
        }
      } catch {}
    }
    if (t.needsInfo) {
      const d = await getJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`);
      const b = d.pairs?.[0]?.baseToken;
      if (b) { t.name = b.name; t.symbol = b.symbol; }
      t.needsInfo = false;
    }
    if (t.uri) {
      const uri = t.uri.replace('ipfs://', 'https://ipfs.io/ipfs/');
      const meta = await getJson(uri, {}, 5000);
      t.meta = { description: String(meta.description || '').slice(0, 400), twitter: meta.twitter || null, website: meta.website || null, telegram: meta.telegram || null };
      engine.score(t);
    }
  } catch { /* metadata is best-effort */ }
}

async function judge(key, model, info) {
  const prompt = `You are judging a brand-new Solana memecoin the way an experienced "trenches" trader does: is the story/meme strong, timely and simple, and is THIS coin the obvious, correctly-named version of that story (not a clone, typo or low-effort copy)?

Coin: ${info.name} ($${info.symbol})
Description: ${info.description || 'none'}
X link: ${info.twitter || 'none'}   Website: ${info.website || 'none'}
Market cap: $${info.mcapUsd}
Hot narratives the user is watching: ${info.narratives.join(', ') || 'none given'}
Other coins trending in the last hour: ${info.otherTrending.join('; ') || 'none'}

Reply with only JSON: {"score": 0-10, "reason": "<12 words"}. 0 = no story/obvious copy, 5 = generic, 10 = viral, timely, clearly the main coin for its story.`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 120, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error('Claude HTTP ' + r.status);
  const j = await r.json();
  const txt = j.content?.map(c => c.text || '').join('') || '';
  const m = txt.match(/\{[\s\S]*\}/);
  const o = m ? JSON.parse(m[0]) : {};
  return { score: Math.max(0, Math.min(10, Number(o.score) || 0)), reason: String(o.reason || '').slice(0, 90) };
}
