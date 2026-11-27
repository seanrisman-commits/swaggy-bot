// Bundle / holder check using a free Helius key (helius-key.txt next to this file).
// Before the bot buys, it looks at who holds the coin:
//   • one wallet holding too much, or the top 10 wallets holding too much
//   • several brand-new wallets holding a big share together (classic bundle)
//   • several top holders funded by the same wallet (one person, many wallets)
// Liquidity pools and the pump.fun bonding curve are ignored – only real wallets count.
// If Helius can't be reached, the check lets the trade through and says so (it never stops the bot).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const KEY_FILE = path.join(DIR, 'helius-key.txt');
const SYSTEM = '11111111111111111111111111111111';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const BUNDLE_DEFAULTS = { maxHolderPct: 10, maxTop10Pct: 35, freshTxLimit: 10, maxFreshWallets: 3, maxFreshPct: 12, maxSameFunder: 3, holdersToCheck: 8 };

export function readHeliusKey() {
  try { return fs.readFileSync(KEY_FILE, 'utf8').replace(/[^A-Za-z0-9_-]/g, ''); } catch { return process.env.HELIUS_API_KEY || ''; }
}
export function saveHeliusKey(key) { fs.writeFileSync(KEY_FILE, key, { mode: 0o600 }); }

// one request at a time, ~8 per second (free plan allows 10)
let chain = Promise.resolve();
function rpc(key, method, params) {
  const run = async () => {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(`https://mainnet.helius-rpc.com/?api-key=${key}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (r.status === 401 || r.status === 403) throw new Error('Helius rejected the key');
      if (r.status === 429) throw new Error('Helius rate limit');
      const j = await r.json();
      if (j.error) throw new Error(j.error.message || 'Helius error');
      return j.result;
    } finally { clearTimeout(tm); await sleep(125); }
  };
  const p = chain.then(run, run); chain = p.catch(() => {}); return p;
}

export async function testHeliusKey(key) {
  const slot = await rpc(key, 'getSlot', []);
  return typeof slot === 'number';
}

export async function checkBundle(mint, opts = {}) {
  const o = { ...BUNDLE_DEFAULTS, ...opts };
  const key = readHeliusKey();
  if (!key) return { ok: true, skipped: 'no key' };
  const t0 = Date.now();
  const [largest, supply] = [await rpc(key, 'getTokenLargestAccounts', [mint]), await rpc(key, 'getTokenSupply', [mint])];
  const total = +supply?.value?.uiAmount || 1e9;
  const accts = (largest?.value || []).filter(a => +a.uiAmount > 0);
  if (!accts.length) return { ok: true, note: 'no holders found yet', ms: Date.now() - t0 };

  // token account -> owner
  const info = await rpc(key, 'getMultipleAccounts', [accts.map(a => a.address), { encoding: 'jsonParsed' }]);
  const owners = accts.map((a, i) => ({ owner: info?.value?.[i]?.data?.parsed?.info?.owner, pct: +a.uiAmount / total * 100 })).filter(x => x.owner);
  // keep only normal wallets (owned by the System program); drops the bonding curve and pools
  const uniq = [...new Set(owners.map(x => x.owner))];
  const oi = await rpc(key, 'getMultipleAccounts', [uniq, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]);
  const isWallet = new Map(uniq.map((u, i) => [u, !oi?.value?.[i] || oi.value[i].owner === SYSTEM]));
  const byWallet = new Map();
  for (const x of owners) if (isWallet.get(x.owner)) byWallet.set(x.owner, (byWallet.get(x.owner) || 0) + x.pct);
  const holders = [...byWallet.entries()].map(([w, pct]) => ({ w, pct })).sort((a, b) => b.pct - a.pct);
  const top10Pct = holders.slice(0, 10).reduce((s, h) => s + h.pct, 0);
  const maxPct = holders[0]?.pct || 0;

  // how new is each big holder, and who first sent it SOL?
  const fresh = [], funders = new Map();
  for (const h of holders.slice(0, o.holdersToCheck)) {
    const sigs = await rpc(key, 'getSignaturesForAddress', [h.w, { limit: o.freshTxLimit }]);
    if (!Array.isArray(sigs) || sigs.length >= o.freshTxLimit) continue;      // has history → not fresh
    fresh.push(h);
    const first = sigs[sigs.length - 1]?.signature; if (!first) continue;
    const tx = await rpc(key, 'getTransaction', [first, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]).catch(() => null);
    const keys = tx?.transaction?.message?.accountKeys?.map(k => k.pubkey || k) || [];
    const pre = tx?.meta?.preBalances || [], post = tx?.meta?.postBalances || [];
    let best = null, drop = 0;
    keys.forEach((k, i) => { const d = (pre[i] || 0) - (post[i] || 0); if (k !== h.w && d > drop) { drop = d; best = k; } });
    if (best && drop > 5e6) { h.funder = best; funders.set(best, (funders.get(best) || 0) + 1); }
  }
  const freshPct = fresh.reduce((s, h) => s + h.pct, 0);
  const sameFunder = Math.max(0, ...funders.values());

  const bad = [];
  if (maxPct > o.maxHolderPct) bad.push(`one wallet holds ${maxPct.toFixed(0)}%`);
  if (top10Pct > o.maxTop10Pct) bad.push(`top 10 wallets hold ${top10Pct.toFixed(0)}%`);
  if (fresh.length >= o.maxFreshWallets && freshPct >= o.maxFreshPct) bad.push(`${fresh.length} brand-new wallets hold ${freshPct.toFixed(0)}%`);
  if (sameFunder >= o.maxSameFunder) bad.push(`${sameFunder} top holders funded by the same wallet`);
  return {
    ok: bad.length === 0, reason: bad.join(' · '), ms: Date.now() - t0,
    top10Pct: +top10Pct.toFixed(1), maxPct: +maxPct.toFixed(1), holders: holders.length,
    fresh: fresh.length, freshPct: +freshPct.toFixed(1), sameFunder,
  };
}

// Real-volume filter: estimated trading fees paid so far (pump.fun charges ~1.25% of volume), from Dexscreener.
// Returns null if Dexscreener doesn't list the coin yet (the caller then lets the trade through).
export async function feesPaid(mint, solUsd) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, { signal: ctl.signal });
    if (!r.ok) return null;
    const pairs = await r.json();
    if (!Array.isArray(pairs) || !pairs.length) return null;
    const volUsd = pairs.reduce((a, p) => a + (+p.volume?.h24 || 0), 0);
    return volUsd * 0.0125 / Math.max(1, solUsd || 150);
  } finally { clearTimeout(tm); }
}
