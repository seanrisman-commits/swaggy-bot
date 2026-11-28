# Swaggy Bot: testing memecoin trading bots honestly

Swaggy Bot is a **paper-trading** bot for brand-new Solana memecoins on pump.fun. Over about a week in November 2026 it ran several versions side by side with fake money. It recorded every trade and was tested the way you'd test a real strategy: walk-forward splits, tests set up before looking at the results, and error bars on every number.

**Short version: almost nothing made money.** The setups do have a small edge before costs, but trading pump.fun coins costs about 6% for a round trip, and that wipes the edge out. This repo has the code, every paper trade, and what we learned, so nobody else has to learn it with real money.

> No real money was ever traded. Nothing here is financial advice.

## Results

Every version, every closed paper trade. Snapshot taken on 27 November 2026. V2.7 was still running at that point.

| Version | Idea | Trades | Win rate | Avg per trade (± 1 s.e.) | Total (SOL) |
|---|---|---:|---:|---:|---:|
| V2.1 | Copy "smart wallets" plus a narrative score | 64 | 30% | −10.9% ± 5.6 | −1.05 |
| V3 | Early-launch momentum | 16 | 6% | −16.8% ± 5.1 | −0.41 |
| V2.4 | Buy the dip on hot coins (40+ trades, 8+ SOL bought, 20–40% dip) | 123 | 23% | −7.4% ± 2.9 | −1.37 |
| V2.5 | V2.4 plus a whole-market "sell pressure" gate | 64 | 20% | −8.2% ± 3.8 | −0.80 |
| V2.6 | Tuned hot-dip with quick exits | 216 | 23% | −3.7% ± 2.2 | −1.21 |
| V2.7 | V2.6 plus a small learned model that keeps only its top-scored 20% of setups | 34 | 32% | +2.3% ± 5.7 | +0.12 |

Every trade is about 0.15 SOL and already includes fees and slippage. **"± 1 s.e."** means one standard error. If the range around the average still crosses zero, you can't tell the result apart from luck. V2.7 is the only version with a positive average, but 34 trades is far too few to call it a winner. We set the rule in advance: judge it at 150 trades.

To call any version "working", we required **at least 250 trades** and **average minus one standard error above zero**. No version passed.

## What we learned

1. **Costs decide everything.** A round trip on a 0.15 SOL pump.fun trade costs about 6%. That's pump.fun's 1.25% fee each way, plus slippage on thin bonding curves and network tips. A strategy needs more than +6% per trade before costs just to break even.
2. **The edge is real but small.** Before costs, the best entry rules averaged about +4% to +7% per trade, which is less than the cost.
3. **Stop-losses don't fill where you set them.** On fast-falling coins, a −15% stop typically filled around **−24%**, because the price jumps past it between trades. Backtests that assume a perfect fill look far better than reality.
4. **Fancy exits were noise.** Trailing stops, partial sells and sell-wave exits all shifted results by less than the error bars. Faster exits cut losers, but they cut winners just as much.
5. **A filter that worked on old data flipped on new data.** The market-wide sell-pressure gate (V2.5) looked good in training and made things worse on fresh data. That's classic overfitting.
6. **Copying "smart wallets" didn't help.** V2.1 bought when tracked wallets did, and it lost about 11% per trade.
7. **Test before you look.** On 25 November we wrote down a test before seeing its data, then ran it. It failed. That one honest test was worth more than dozens of tuned backtests.

## What's in this repo

```
data/
  paper-trades.csv        every closed paper trade (517 rows)
  summary-by-version.csv  the table above
code/                     the bot, dashboard and research scripts (Node 22)
```

**`paper-trades.csv` columns:**

| Column | Meaning |
|---|---|
| `version` | Bot version |
| `closed_at` | When the trade closed (UTC) |
| `mint` | The coin's Solana address |
| `cost_sol` | SOL spent |
| `pnl_sol`, `pnl_pct` | Result after fees and slippage |
| `held_min` | Minutes held |
| `peak_pct` | Best unrealised gain while holding |
| `exit_reason` | Why it sold |
| `entry_age_sec` | Coin age at entry (seconds) |
| `entry_mcap_usd` | Market cap at entry (USD) |
| `migrated_at_exit` | Whether the coin had left the bonding curve when we sold |

**Not included: the raw trade-by-trade market feed** (about 80 MB, recorded through PumpPortal). PumpPortal's terms don't allow redistributing their content, so we left it out. You can record your own with the bot (see below). Exchange price candles aren't included either. `code/candles.js` downloads them from Binance's public API.

## Running it yourself

You need Node 22 or newer.

```bash
cd code
npm start          # dashboard at http://localhost:4321
npm run demo       # runs on fake data, no keys needed
node test.js       # tests
```

To use live data, paste a PumpPortal API key into the dashboard under **Settings**. It's saved locally in `pumpportal-key.txt`, which git ignores. PumpPortal bills for data per message, so watch your balance. The optional holder check uses a free Helius key, set up the same way.

Everything is paper-only. The bot has no code that signs or sends real transactions.

## Feedback wanted

I'd really like other people's eyes on this, especially on these questions:

- **Costs:** is there a realistic way to get a round trip well under 6% on pump.fun?
- **Stop fills:** how do other bots handle stops that fill far below where they're set on fast coins?
- **Testing:** is there a flaw in how I split the data or judged the results?

How to help:

- **Questions or ideas:** start a thread in [Discussions](https://github.com/seanrisman-commits/swaggy-bot/discussions).
- **Found a bug:** open an [Issue](https://github.com/seanrisman-commits/swaggy-bot/issues).
- **Want to change the code:** pull requests are welcome.

## Sharing this repo

The code is MIT licensed. The trade data (`data/`) is CC BY 4.0, so use it however you like as long as you credit this repo.
