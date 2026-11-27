// Cost sensitivity of fixed rules on the TEST part of the recordings (Nov 24 run).
// Asks: how much of the loss is costs, and how cheap would trading have to be to break even?
//   node costcheck.js [--split 0.6]
import { runVariant } from './replay.js';
import { EXITS } from './search.js';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const SPLIT = +arg('split', 0.6);
const rows = [], seen = new Set();
for (const d of ['data/ticks', 'data-v3/ticks']) for (const f of fs.readdirSync(path.join(DIR, d)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)))
  for (const l of fs.readFileSync(path.join(DIR, d, f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } if (r.tx === 'v3pick') continue;
    const k = r.solUsd ? 'sol' + r.ts : r.tx === 'create' ? 'c' + r.mint : r.tx + r.mint + (r.tr || '') + (r.sol ?? '') + (r.mc ?? ''); if (seen.has(k)) continue; seen.add(k); rows.push(r); }
rows.sort((a, b) => a.ts - b.ts);
const tA = rows[0].ts, tB = rows.at(-1).ts, test = rows.filter(r => r.ts >= tA + (tB - tA) * SPLIT);
const BASE = { v21: true, startingBalance: 1000, convictionSize: 0.15, entryMode: 'hotdip', economy: false, paused: false, maxOpen: 99, minMcapUsd: 1000, maxMcapUsd: 200000,
  minAgeSec: 10, bundleFilter: false, breakevenAfterPct: 0, addOnDip: false, preMigrationSellPct: 0, clipOnMigrationPct: 0, timeStopMin: 15, hotMinBuyers: 0, hotNeedNet: false };
const rules = [
  ['best gross (40tx/8SOL dip10-25 ≤3m 8 buyers) + quick', { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, hotMinBuyers: 8 }, 'quick'],
  ['same + wave-quick', { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 10, hotDipMax: 25, maxAgeSec: 180, hotMinBuyers: 8 }, 'wave-quick'],
  ['V2.4 as running + quick', { hotMinTxns: 40, hotMinBuySol: 8, hotDipMin: 20, hotDipMax: 40, maxAgeSec: 900 }, 'quick'],
];
console.log(`split ${SPLIT}: TEST = last ${((tB - tA) * (1 - SPLIT) / 3.6e6).toFixed(1)} h`);
for (const [label, en, exId] of rules) {
  const ex = EXITS.find(e => e.id === exId); const line = [];
  for (const size of [0.05, 0.15, 0.5]) for (const m of [0, 0.5, 1]) {
    const base = { ...BASE, baseSize: size, convictionSize: size, platformFeePct: 0.95 * m, baseSlippagePct: 1.5 * m, buyTipSol: 0.00105 * m, sellTipSol: 0.00002 * m };
    const r = runVariant(test, base, { name: '', set: { ...en, ...ex.set } }, [], {});
    line.push(`size ${size} cost×${m}: n=${r.closed} ${(r.closed ? r.perTrade / size * 100 : 0).toFixed(1)}%`);
  }
  console.log(label + '\n   ' + line.join('\n   '));
}
