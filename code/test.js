// Quick self-check: feeds PumpPortal-shaped messages through the engine and checks the paper math.
import assert from 'node:assert';
import { Engine, parseWallets } from './engine.js';

const W = 'FPrWHsHS2SVqSpCZrsdqfiND2un8d4rQN1tNQJ8febNs';
const wl = parseWallets(JSON.stringify([{ trackedWalletAddress: W, name: 'WhiteWhale DEV', emoji: '🐳' }]));
assert.deepStrictEqual(wl, [[W, 'WhiteWhale DEV']]);
assert.strictEqual(parseWallets(`${W} whale\nnot-an-address`).length, 1);

const e = new Engine({ config: { v21: true, maxMcapUsd: 1e6, maxAgeSec: 0, minAgeSec: 0, entryScore: 30, startingBalance: 10, baseSize: 0.4, convictionSize: 1.0, buyTipSol: 0.02, sellTipSol: 0.0105, entryMode: 'chase' } });
e.solUsd = 150;
e.setWallets(wl);
const mint = 'TestMint1111111111111111111111111111111pump';
e.onNewToken({ txType: 'create', mint, name: 'Chuck Norris Never Dies', symbol: 'CHUCK', traderPublicKey: 'dev', initialBuy: 3e7, vSolInBondingCurve: 31, marketCapSol: 30 });
let mc = 100, v = 57;
const trade = (type, who, sol) => { mc *= type === 'buy' ? 1.02 : 0.98; e.onTrade({ txType: type, mint, traderPublicKey: who, solAmount: sol, newTokenBalance: 1e6, marketCapSol: mc, vSolInBondingCurve: v }); };
trade('buy', W, 3);
for (let i = 0; i < 30; i++) trade('buy', 'buyer' + i, 0.3 + (i % 5) * 0.2);
const t = e.tokens.get(mint);
assert(t.score >= 30, 'score should be high: ' + t.score + ' ' + t.reasons.join(' | '));
assert(e.positions.has(mint), 'should have bought');
const p = e.positions.get(mint);
assert([1.02, 0.42].some(c => Math.abs(p.cost - c) < 1e-9), 'cost should be size + tip, got ' + p.cost);
// pump 2x -> two clips
for (let i = 0; i < 40; i++) trade('buy', 'b2' + i, 0.5);
assert(p.tpHit >= 2, 'should have clipped twice, tpHit=' + p.tpHit);
// dump -> trailing stop closes it
for (let i = 0; i < 60 && e.positions.has(mint); i++) trade('sell', 's' + i, 0.5);
assert(!e.positions.has(mint), 'trailing stop should close');
const closed = e.trades.find(x => x.closed);
console.log('closed trade:', closed.symbol, closed.sol.toFixed(4), 'SOL', closed.pnlPct.toFixed(1) + '%', '-', closed.reason);
e.onMigration({ txType: 'migrate', mint });
assert(t.migrated);
// dip mode: qualifies, waits, buys only after a pullback
const d = new Engine({ config: { v21: true, maxMcapUsd: 1e6, maxAgeSec: 0, minAgeSec: 0, entryScore: 30, entryMode: 'dip', dipPct: 18, dipMaxPct: 45, dipWindowMin: 5 } });
d.solUsd = 150; d.setWallets(wl);
const m2 = 'DipMint11111111111111111111111111111111pump';
d.onNewToken({ txType: 'create', mint: m2, name: 'Pope Rosary', symbol: 'ROSARY', traderPublicKey: 'dev2', initialBuy: 3e7, vSolInBondingCurve: 31, marketCapSol: 30 });
let mc2 = 100; const tr2 = (type, who, sol, f) => { mc2 *= f; d.onTrade({ txType: type, mint: m2, traderPublicKey: who, solAmount: sol, newTokenBalance: 1e6, marketCapSol: mc2, vSolInBondingCurve: 57 }); };
tr2('buy', W, 3, 1.02);
for (let i = 0; i < 30; i++) tr2('buy', 'x' + i, 0.3 + (i % 5) * 0.2, 1.02);
assert(!d.positions.has(m2) && d.tokens.get(m2).setup, 'should be waiting for dip, not bought');
for (let i = 0; i < 8; i++) tr2('sell', 's' + i, 0.5, 0.97);   // ~22% pullback
assert(!d.positions.has(m2), 'no buy on a sell tick');
tr2('buy', 'dipbuyer', 0.4, 1.005);
tr2('buy', 'dipbuyer2', 0.4, 1.005);
assert(d.positions.has(m2), 'should buy after the dip once buyers return');
console.log('dip entry:', d.positions.get(m2).reason);
// bundle check: a bundled coin is skipped, a clean one is bought
const runDip = async (verdict) => {
  const e3 = new Engine({ config: { v21: true, maxMcapUsd: 1e6, maxAgeSec: 0, minAgeSec: 0, entryScore: 30, entryMode: 'dip', dipPct: 18, dipMaxPct: 45, dipWindowMin: 5 } });
  e3.solUsd = 150; e3.setWallets(wl); e3.bundleCheck = async () => verdict;
  const m3 = 'BunMint1111111111111111111111111111111111pump';
  e3.onNewToken({ txType: 'create', mint: m3, name: 'Pope Rosary', symbol: 'ROSARY', traderPublicKey: 'dev3', initialBuy: 3e7, vSolInBondingCurve: 31, marketCapSol: 30 });
  let mc = 100; const tr = (type, who, sol, f) => { mc *= f; e3.onTrade({ txType: type, mint: m3, traderPublicKey: who, solAmount: sol, newTokenBalance: 1e6, marketCapSol: mc, vSolInBondingCurve: 57 }); };
  tr('buy', W, 3, 1.02);
  for (let i = 0; i < 30; i++) tr('buy', 'x' + i, 0.3 + (i % 5) * 0.2, 1.02);
  await new Promise(r => setTimeout(r, 10));            // let the holder check finish
  for (let i = 0; i < 8; i++) tr('sell', 's' + i, 0.5, 0.97);
  tr('buy', 'dipbuyer', 0.4, 1.005); tr('buy', 'dipbuyer2', 0.4, 1.005);
  return e3;
};
const bad = await runDip({ ok: false, reason: 'one wallet holds 15%' });
assert(bad.positions.size === 0 && bad.status.bundle.blocked === 1, 'bundled coin should be skipped');
const good = await runDip({ ok: true, top10Pct: 12 });
assert(good.positions.size === 1, 'clean coin should still be bought');
console.log('bundle check: skips bundled, buys clean ✔');
console.log('all checks passed ✔');
