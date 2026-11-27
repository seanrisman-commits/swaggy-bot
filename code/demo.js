// Demo market: fake pump.fun launches with realistic-ish fates so you can see the bot work without a live feed.
// Nothing here reflects real coins. Most demo coins die, like the real thing.
const NAMES = ['Chuck Norris', 'Chuck Norris Never Dies', 'RIP Chuck', 'Mountain', 'Seals', 'Road', 'Aura', 'Bobby Dog', 'Crime Coin',
  'Peter Todd', 'Jewel', 'Frankenstein', 'Moo Deng 2', 'Elon Cat', 'Hero Dad', 'Pengu Jr', 'Based Frog', 'AI Butler', 'Toaster',
  'Sibly', 'Grok Dog', 'Mr Whiskers', 'Unicorn Fart', 'Lil Pump', 'Gigachad', 'Doge Killer', 'Trump Burger', 'Sad Hamster'];
const FATES = [['dud', 0.55], ['rug', 0.13], ['pumpdump', 0.15], ['runner', 0.11], ['bot', 0.06]];
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const rnd = (a, b) => a + Math.random() * (b - a);
const addr = () => Array.from({ length: 44 }, () => B58[Math.floor(Math.random() * 58)]).join('');
const pick = list => { let r = Math.random(); for (const [v, p] of list) { if ((r -= p) <= 0) return v; } return list[0][0]; };
const K = 32.19; // mcapSol = vSol^2 / K on the pump curve

export const DEMO_WALLETS = [
  ['Cented', 'Cented'], ['Orangie', 'ORNG'], ['Jijo', 'Jijo'], ['Cupsey', 'Cupsey'], ['Euris', 'Euris'],
  ['Letterbomb', 'Letterbomb'], ['Sheep', 'Sheep'], ['Gake', 'Gake'],
].map(([, label]) => [addr(), label]);

export function startDemo(engine) {
  engine.status.feed = 'demo (simulated market)';
  engine.solUsd = 140;
  if (!engine.wallets.size) engine.setWallets(DEMO_WALLETS);
  const smart = [...engine.wallets.keys()].slice(0, 8);
  const crowd = Array.from({ length: 400 }, addr);
  const bots = Array.from({ length: 4 }, addr);
  const live = new Map();
  engine.onSubscribe = () => {}; engine.onUnsubscribe = () => {};

  function launch() {
    const active = [...live.values()].filter(c => !c.dead);
    const clone = active.length && Math.random() < 0.25 ? active[Math.floor(Math.random() * active.length)] : null;
    const name = clone ? clone.name : NAMES[Math.floor(Math.random() * NAMES.length)] + (Math.random() < 0.3 ? ' ' + Math.floor(rnd(2, 99)) : '');
    let fate = pick(FATES);
    if (clone && fate === 'runner' && Math.random() < 0.6) fate = 'pumpdump';
    const c = { mint: addr() + 'pump', name, symbol: name.replace(/[^A-Za-z]/g, '').slice(0, 6).toUpperCase(), dev: addr(), fate,
      vSol: 30, born: Date.now(), peakMult: fate === 'runner' ? rnd(6, 35) : fate === 'pumpdump' ? rnd(2, 5) : fate === 'rug' ? rnd(1.5, 3) : rnd(1, 1.6),
      phase: 'up', bal: new Map(), dead: false, migrated: false, smartIn: false };
    const devBuy = rnd(0.3, 3);
    c.vSol += devBuy * 0.5;
    const tokens = devBuy / (30 / K / 1e9 * 30) * 0.9;
    c.bal.set(c.dev, tokens);
    live.set(c.mint, c);
    engine.onNewToken({ txType: 'create', mint: c.mint, name: c.name, symbol: c.symbol, traderPublicKey: c.dev, initialBuy: tokens,
      solAmount: devBuy, vSolInBondingCurve: c.vSol, marketCapSol: c.vSol ** 2 / K, pool: 'pump' });
    const st = engine.tokens.get(c.mint);
    if (st && Math.random() < 0.6) st.meta = { twitter: Math.random() < 0.8 ? 'https://x.com/i/status/1' : null, website: Math.random() < 0.3 ? 'https://example.com' : null, description: c.name };
    step(c);
  }

  function trade(c, type, trader, sol) {
    const mcapBefore = c.vSol ** 2 / K;
    c.vSol = Math.max(28, c.vSol + (type === 'buy' ? sol : -sol));
    const mcap = c.migrated ? mcapBefore * (1 + (type === 'buy' ? 1 : -1) * sol / (c.vSol * 2)) : c.vSol ** 2 / K;
    if (c.migrated) c.vSol = Math.sqrt(mcap * K);
    const tokens = sol / (mcap / 1e9);
    const nb = Math.max(0, (c.bal.get(trader) || 0) + (type === 'buy' ? tokens : -tokens));
    if (type === 'sell' && !(c.bal.get(trader) > 0)) return;
    c.bal.set(trader, nb);
    engine.onTrade({ txType: type, mint: c.mint, traderPublicKey: trader, solAmount: sol, tokenAmount: tokens, newTokenBalance: nb,
      marketCapSol: mcap, vSolInBondingCurve: c.vSol, pool: c.migrated ? 'pump-amm' : 'pump' });
    if (!c.migrated && c.vSol >= 115) { c.migrated = true; engine.onMigration({ txType: 'migrate', mint: c.mint, pool: 'pump-amm' }); }
  }

  function step(c) {
    if (c.dead) return;
    const age = (Date.now() - c.born) / 1000;
    const mult = (c.vSol ** 2 / K) / 28;
    const lifespan = { dud: 50, rug: 120, pumpdump: 200, runner: 420, bot: 150 }[c.fate];
    if (age > lifespan) { c.dead = true; return; }
    if (mult >= c.peakMult && c.phase === 'up') c.phase = 'down';

    // smart money shows up early on better coins (that's the edge being modeled)
    if (!c.smartIn && age > 8 && age < 60) {
      const p = { runner: 0.5, pumpdump: 0.3, rug: 0.15, dud: 0.04, bot: 0.02 }[c.fate];
      if (Math.random() < p / 8) {
        c.smartIn = true;
        const n = c.fate === 'runner' ? Math.ceil(rnd(1, 4)) : 1;
        for (let i = 0; i < n; i++) trade(c, 'buy', smart[Math.floor(Math.random() * smart.length)], rnd(1, 6));
      }
    }

    if (c.fate === 'bot') {
      trade(c, Math.random() < 0.85 ? 'buy' : 'sell', bots[Math.floor(Math.random() * bots.length)], 0.5);
    } else if (c.fate === 'rug' && c.phase === 'down' && !c.rugged) {
      c.rugged = true;
      trade(c, 'sell', c.dev, Math.max(1, (c.vSol - 30) * 0.8));
    } else {
      const upBias = c.phase === 'up' ? (c.fate === 'dud' ? 0.5 : 0.64) : 0.3;
      const isBuy = Math.random() < upBias;
      const holders = [...c.bal.entries()].filter(([w, b]) => b > 0 && w !== c.dev && !smart.includes(w)).map(([w]) => w);
      const trader = isBuy || !holders.length ? crowd[Math.floor(Math.random() * crowd.length)] : holders[Math.floor(Math.random() * holders.length)];
      const sol = Math.exp(rnd(-2.3, 1.2));
      trade(c, isBuy ? 'buy' : 'sell', trader, sol);
      if (c.fate !== 'rug' && c.phase === 'down' && Math.random() < 0.01) {
        for (const w of smart) if ((c.bal.get(w) || 0) > 0) trade(c, 'sell', w, rnd(1, 4));
      }
      if (c.dev && Math.random() < 0.02 && (c.bal.get(c.dev) || 0) > 0 && c.fate !== 'runner') {
        const devSol = (c.bal.get(c.dev) || 0) * (c.vSol ** 2 / K / 1e9);
        trade(c, 'sell', c.dev, Math.min(devSol, c.vSol - 29)); c.bal.set(c.dev, 0);
      }
    }
    const speed = c.fate === 'dud' ? rnd(900, 2500) : rnd(250, 900);
    setTimeout(() => step(c), speed);
  }

  launch();
  setInterval(() => { if ([...live.values()].filter(c => !c.dead).length < 40) launch(); }, 2500);
  setInterval(() => { for (const [k, c] of live) if (c.dead && Date.now() - c.born > 600000) live.delete(k); }, 60000);
  engine.log('Demo market running – fake coins, fake wallets, paper money', 'warn');
}
