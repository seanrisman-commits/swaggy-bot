// samplesize.js – read-only. For each live paper bot journal: per-trade % stats, 95% CI,
// and how many trades are needed before the Dec 7 bar can tell a real +X%/trade edge from zero.
// Usage: node samplesize.js [--edge 2]
import fs from 'fs';
const argv = process.argv.slice(2); const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const edge = +arg('edge', 2);
const bots = [['V2.1', 'data'], ['V2.4', 'data-v24'], ['V2.5', 'data-v25'], ['V2.6', 'data-v26']];
for (const [name, dir] of bots) {
  const f = `${dir}/trade-journal.jsonl`; if (!fs.existsSync(f)) continue;
  const rows = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(r => r && Number.isFinite(r.pnlPct));
  const x = rows.map(r => r.pnlPct), n = x.length; if (!n) continue;
  const m = x.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, n - 1)), se = sd / Math.sqrt(n);
  const s = [...x].sort((a, b) => a - b), med = s[Math.floor(n / 2)];
  const top = [...x].sort((a, b) => b - a), topShare = top.slice(0, Math.ceil(n * 0.1)).reduce((a, b) => a + b, 0);
  const n1 = Math.ceil((sd / edge) ** 2), n2 = Math.ceil((2 * sd / edge) ** 2);
  const reasons = {}; for (const r of rows) { const k = String(r.exitReason || '?').replace(/[-+]?\d+(\.\d+)?/g, '#'); (reasons[k] = reasons[k] || []).push(r.pnlPct); }
  console.log(`${name}: n=${n} mean ${m.toFixed(1)}% sd ${sd.toFixed(1)} s.e. ${se.toFixed(1)} 95%CI [${(m - 2 * se).toFixed(1)}, ${(m + 2 * se).toFixed(1)}] median ${med.toFixed(1)} | top 10% trades sum ${topShare.toFixed(0)} pts vs total ${(m * n).toFixed(0)}`);
  console.log(`   trades needed for a true +${edge}%/trade edge to show mean-1se>0: ~${n1}; for mean-2se>0: ~${n2}`);
  console.log('   exits: ' + Object.entries(reasons).sort((a, b) => b[1].length - a[1].length).slice(0, 6).map(([k, v]) => `${k} n=${v.length} avg ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)}`).join(' | '));
}
