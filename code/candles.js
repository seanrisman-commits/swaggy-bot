// Downloads free historical price candles for big coins from Binance's public market-data API (no key, read-only).
// Saves data/candles/<SYMBOL>-<interval>.csv  (open_time_ms,open,high,low,close,volume). Re-running only adds new candles.
//   node candles.js            (run by the main bot via /api/run-script {name:'candles'})
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(DIR, 'data', 'candles');
fs.mkdirSync(OUT, { recursive: true });
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT'];
const INTERVALS = { '1d': 86400000, '4h': 14400000, '1h': 3600000 };
const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const START = Date.UTC(2017, 7, 1);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(q) {
  for (let attempt = 0; attempt < 4; attempt++) for (const h of HOSTS) {
    try { const r = await fetch(`${h}/api/v3/klines?${q}`); if (r.ok) return await r.json(); if (r.status === 429) await sleep(5000); } catch {}
    await sleep(500);
  }
  throw new Error('download failed: ' + q);
}

for (const sym of SYMBOLS) for (const [iv, ms] of Object.entries(INTERVALS)) {
  const file = path.join(OUT, `${sym}-${iv}.csv`);
  let rows = [];
  try { rows = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).filter(Boolean); } catch {}
  let from = rows.length ? Number(rows.at(-1).split(',')[0]) + ms : START;
  let added = 0;
  while (from < Date.now() - ms) {
    const k = await get(`symbol=${sym}&interval=${iv}&startTime=${from}&limit=1000`);
    if (!k.length) break;
    for (const c of k) if (c[6] < Date.now()) { rows.push([c[0], c[1], c[2], c[3], c[4], c[5]].join(',')); added++; }   // closed candles only
    from = k.at(-1)[0] + ms;
    await sleep(150);
  }
  fs.writeFileSync(file, 'open_time_ms,open,high,low,close,volume\n' + rows.join('\n') + '\n');
  console.log(`${new Date().toISOString()} ${sym} ${iv}: ${rows.length} candles (+${added})`);
}
console.log('done');
