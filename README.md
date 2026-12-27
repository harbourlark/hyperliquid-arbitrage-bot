# hyperliquid-arbitrage-bot

TypeScript spot-perp funding and basis arbitrage CLI for Hyperliquid, built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) (the leading community maintained open-source SDK).

Scan every matched Hyperliquid spot and perpetual USDC pair, walk both live L2 order books to measure round-trip slippage, net carry APR, and break-even hours after fees, stream dual-leg basis updates over WebSockets, and prepare delta-neutral entry or unwind orders with dry-run defaults, entry guardrails, and JSON/CSV export.

![Live terminal demo of hyperliquid-arbitrage-bot](assets/demo.gif)

## What it does

- **Spot-perp pair matcher (`scan`)**: Pairs Hyperliquid USDC spot markets with their perpetual contracts, normalising `U`-prefixed spot bridge tokens (`UBTC` -> `BTC`, `UETH` -> `ETH`, `USOL` -> `SOL`, `UENA` -> `ENA`, `UZEC` -> `ZEC`) alongside native spot tokens (`HYPE`, `PURR`, `STABLE`) while filtering out unrelated ticker collisions by price parity. Ranks pairs by annualised funding APR, basis, net carry APR after amortised round-trip fees and optional live L2 slippage, and break-even hold time in hours.
- **L2 order book and funding history analyser (`inspect`)**: Walks live Hyperliquid L2 order books on both entry (spot buy + perp short) and exit (spot sell + perp buy) legs for your target USD notional, computing executable VWAP, round-trip slippage in basis points, 7-day funding consistency, round-trip fee drag, projected net annualised APR over `--hold-days`, and break-even hours.
- **Real-time WebSocket basis monitor (`watch`)**: Subscribes to live `l2Book` streams for both spot and perpetual legs using `WebsocketClient` (`connectionTimeout: 10_000` and silent logging for pure `--json` NDJSON piping) and flags basis or funding threshold triggers.
- **Dry-run-first delta-neutral execution (`execute`)**: Rounds both legs to the shared lot precision (`Math.min(spotSzDecimals, perpSzDecimals)`) so spot and perpetual quantities stay delta-neutral, computes IOC limit prices bounded by `--max-slippage-bps`, checks `--min-net-apr` and all other safety guards before allowing `--live` order submission, and rejects conflicting `--dry-run` + `--live` flags. Supports both `--side entry` (buy spot + short perp) and `--side unwind` (sell spot + reduce-only buy perp).
- **JSON and CSV export (`--out`)**: Saves `scan`, `inspect`, and `execute` results directly to `.json` or `.csv` files for spreadsheet analysis or downstream pipelines.

Zero API key is required for `scan`, `inspect`, `watch`, and dry-run `execute`.

## Quick start

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-arbitrage-bot --help

# Or install globally, which adds the hl-arb command
npm install -g hyperliquid-arbitrage-bot
hl-arb --help
```

Or from a clone of this repository:

```bash
git clone https://github.com/harbourlark/hyperliquid-arbitrage-bot.git
cd hyperliquid-arbitrage-bot
npm install
npm run build
```

Run the live mainnet scanner with 7-day hold period and live L2 slippage filtering at $5,000 notional (no keys needed):

```bash
node dist/cli.js scan --hold-days 7 --notional 5000 --max-slippage-bps 25 --limit 8 --out scan.csv
```

Inspect round-trip L2 slippage, 7-day funding history, break-even hours, and 7-day net carry for a single pair:

```bash
node dist/cli.js inspect --coin HYPE --notional 5000 --hold-days 7 --out hype-inspect.json
```

Generate a dry-run delta-neutral entry plan with slippage and net-APR guardrails:

```bash
node dist/cli.js execute --coin HYPE --notional 500 --hold-days 7 --max-slippage-bps 25 --min-net-apr 0 --dry-run
```

## Example output (Hyperliquid mainnet)

### `scan` with live L2 round-trip slippage and break-even hours

```text
Hyperliquid spot-perp arbitrage scan (mainnet, taker fees, 7d hold, L2 $5.0K, 13 matched pairs)
COIN  SPOT  SPOT MID  PERP MARK      BASIS  FUND APR   RT SLIP  NET APR  BE HRS  SPOT 24H
----  ----  --------  ---------  ---------  --------  --------  -------  ------  --------
BTC   @142  45102.00   45142.00   +8.9 bps   +10.95%   1.1 bps   +3.02%  121.6h   $19.57M
ETH   @151   1477.20    1477.90   +4.7 bps   +10.95%   1.7 bps   +0.54%  159.7h   $10.74M
PUMP  @188  0.002633   0.002635   +6.5 bps   +10.95%   7.7 bps   -1.70%  194.0h   $297.6K
ZEC   @272  626.3200   626.7200   +6.4 bps   +10.95%   8.5 bps   -2.15%  201.1h    $1.93M
SOL   @156   57.6810    57.7215   +7.0 bps    +7.35%   2.7 bps   -2.38%  222.4h    $3.80M
HYPE  @107   66.3855    66.3670   -2.8 bps   +10.95%   0.5 bps   -2.74%  187.8h   $33.15M
```

### `inspect` with entry + exit L2 walks and break-even hours

```text
Spot-Perp Carry Inspection: HYPE (spot @107 / HYPE, mainnet)
------------------------------------------------------------------------
Mid / Mark        spot 66.3865 | perp 66.3670 | mid basis -2.94 bps
Live Funding      +0.1250 bps/hr (+10.95% APR) | 7d avg +8.89% APR (92% positive, 168h)
L2 Entry          spot buy VWAP 66.3902 (0.48 bps) | perp short VWAP 66.3507 (2.16 bps)
L2 Exit           spot sell VWAP 66.3823 (0.56 bps) | perp buy VWAP 66.3660 (0.00 bps)
Executable Basis  -5.95 bps | RT L2 slippage 3.20 bps (entry 2.63 + exit 0.56)
Carry (7d, $5.0K) gross $10.50 | RT fees $11.50 (23.0 bps) | RT slip $1.60
Net Carry         -$2.60 (-2.71% net APR) | break-even 209.6h (8.73d)
Market Liquidity  spot 24h $33.15M | perp 24h $285.54M | perp OI $1.28B
```

### `execute --dry-run` with `--min-net-apr` guardrail

```text
Delta-Neutral ENTRY Plan [Dry-run] (HYPE, mainnet)
------------------------------------------------------------------------
Notional $500.00 | Qty 7.53 HYPE | Funding +10.95% APR | Basis -2.94 bps
Carry (7d)  Net -1.04% APR | RT slip 0.00 bps | Break-even 184.0h
1 buy  SPOT  @107       qty=7.53  limit=66.552  IOC  vwap=66.3860 (0.00 bps)
2 sell PERP  HYPE       qty=7.53  limit=66.19  IOC  vwap=66.3560 (0.00 bps)
Est. entry fees: $0.57 (11.5 bps across both legs)
Safety guards:
  [PASS] max-notional: requested $500.00 <= cap $1000.00
  [PASS] book-liquidity: both spot and perp L2 books cover target notional
  [PASS] max-slippage: combined slippage 0.00 bps <= cap 25.00 bps
  [PASS] min-funding-apr: funding APR 10.95% >= floor 5.00%
  [FAIL] min-net-apr: net carry APR -1.04% >= floor 0.00%
Dry-run complete: one or more safety guards failed. Adjust limits before enabling --live.
```

## Commands

### `hl-arb scan`

Scans all matched Hyperliquid spot and perpetual USDC pairs.

| Flag | Default | Description |
| --- | --- | --- |
| `--min-apr <pct>` | `-1000` | Minimum annualised funding APR (%) |
| `--min-net-apr <pct>` | `-10000` | Minimum annualised net carry APR (%) after fees and L2 slippage |
| `--min-spot-vol <usd>` | `0` | Minimum 24h spot volume in USD |
| `--max-slippage-bps <bps>` | unset | Walk live L2 books and filter pairs exceeding this combined entry slippage |
| `--notional <usd>` | `5000` | Target USD notional per leg when L2 book walking is active |
| `--hold-days <n>` | `30` | Holding period used to amortise round-trip fees and L2 slippage |
| `--execution <taker\|maker>` | `taker` | Fee schedule: taker (7.0 bps spot / 4.5 bps perp) or maker (4.0 / 1.5 bps) |
| `--sort <net-apr\|apr\|basis\|vol>` | `net-apr` | Sort order for results |
| `--limit <n>` | `15` | Maximum rows to display |
| `--out <path>` | unset | Export scan results to a `.csv` or `.json` file |
| `--testnet` | `false` | Query Hyperliquid testnet endpoints |
| `--json` | `false` | Print structured JSON output |

### `hl-arb inspect`

Walks live entry and exit L2 order books on both legs and analyses historical funding rates, net carry APR, and break-even hours.

```bash
node dist/cli.js inspect --coin PURR --notional 2500 --days 7 --hold-days 7 --out purr.csv
```

| Flag | Default | Description |
| --- | --- | --- |
| `--coin <COIN>` | required | Perpetual symbol (for example `HYPE`, `PURR`, `ETH`, `SOL`, `BTC`) |
| `--notional <usd>` | `5000` | Target USD notional per leg for entry and exit L2 VWAP and slippage calculation |
| `--hold-days <n>` | `30` | Holding horizon for projected carry, fee amortisation, and net APR |
| `--days <n>` | `7` | Historical funding lookback window (1 to 30 days) |
| `--execution <taker\|maker>` | `taker` | Fee schedule |
| `--out <path>` | unset | Export inspection results to a `.csv` or `.json` file |
| `--testnet` | `false` | Query Hyperliquid testnet |
| `--json` | `false` | Print structured JSON output |

### `hl-arb watch`

Streams real-time dual-leg `l2Book` mid prices and spot-perp basis over Hyperliquid WebSockets.

```bash
# Human-readable live feed
node dist/cli.js watch --coins HYPE,ETH,SOL,BTC --duration 30

# Pure NDJSON stream for downstream alerts or pipelines
node dist/cli.js watch --coins HYPE,ETH --min-apr 5 --json
```

| Flag | Default | Description |
| --- | --- | --- |
| `--coins <LIST>` | top 4 by spot vol | Comma-separated list of matched coins |
| `--min-basis-bps <bps>` | `-10000` | Basis threshold for `TRIGGER` signal |
| `--min-apr <pct>` | `-10000` | Funding APR threshold for `TRIGGER` signal |
| `--duration <sec>` | `30` | Stop automatically after N seconds (`0` runs until Ctrl+C) |
| `--max-events <n>` | `0` | Stop after emitting N updates (`0` for unlimited) |
| `--testnet` | `false` | Connect to Hyperliquid testnet WebSocket |
| `--json` | `false` | Output one JSON object per line (NDJSON) |

### `hl-arb execute`

Builds a delta-neutral two-leg order plan (dry-run by default; `--dry-run` can be passed explicitly and cannot be combined with `--live`) and verifies all safety guards before submitting IOC limit orders when `--live` is explicitly enabled.

```bash
# Explicit dry-run entry with net-APR and slippage guardrails (no orders placed)
node dist/cli.js execute --coin HYPE --notional 500 --hold-days 30 --max-slippage-bps 25 --min-net-apr 5 --dry-run

# Dry-run unwind (sell spot + reduce-only buy perp)
node dist/cli.js execute --coin HYPE --notional 500 --side unwind --dry-run

# Verify order execution on Hyperliquid testnet with explicit safety caps, without risking real money
HYPERLIQUID_PRIVATE_KEY=0x... node dist/cli.js execute \
  --coin HYPE \
  --notional 250 \
  --hold-days 7 \
  --max-notional-usd 500 \
  --max-slippage-bps 25 \
  --min-apr 5 \
  --min-net-apr 2 \
  --testnet \
  --live
```

#### Safety guards

Every `execute` call evaluates these guards before any order can be sent:

1. **`max-notional`**: Refuses any request above `--max-notional-usd` (default `$1,000`).
2. **`book-liquidity`**: Verifies both the spot and perpetual L2 books have enough depth to fill the full notional.
3. **`max-slippage`**: Walks both L2 books and blocks execution if combined slippage exceeds `--max-slippage-bps` (default `25 bps`).
4. **`min-funding-apr`** (entry only): Blocks entry if live annualised funding falls below `--min-apr` (default `5%`).
5. **`min-net-apr`** (entry only, when `--min-net-apr` is set): Blocks entry if projected net annualised APR after round-trip fees and round-trip L2 slippage over `--hold-days` falls below `--min-net-apr`.
6. **`live-credentials`** (`--live` only): Requires `HYPERLIQUID_PRIVATE_KEY` in the environment or `.env`.

If any guard fails while `--live` is passed, the process exits with code `1` and sends zero orders. Passing both `--dry-run` and `--live` exits with an error immediately.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Frequently raised questions

**Does this bot require an API key or private key to scan and monitor markets?**
No. `scan`, `inspect`, `watch`, and dry-run `execute` use Hyperliquid public REST and WebSocket endpoints only. A private key is required only when you pass `--live` to `execute`.

**How does it handle Hyperliquid spot token naming like `UBTC` and `@107`?**
Hyperliquid spot markets use `@index` identifiers (such as `@107` for `HYPE/USDC` and `@142` for `UBTC/USDC`). The matcher resolves each spot pair's base token against perpetual symbols, strips the `U` bridge prefix where applicable, and verifies spot/perpetual price parity so unrelated tokens with colliding names are excluded.

**How are spot and perpetual quantities kept delta-neutral?**
Both legs round down to `Math.min(spotSzDecimals, perpSzDecimals)` so the spot buy quantity and perpetual short quantity match to the exact base unit.

**How are break-even hours calculated?**
The bot adds round-trip maker or taker fees across both legs to the measured round-trip L2 slippage (entry + exit) in basis points, then divides by the current hourly funding rate in basis points. When funding is zero or negative, break-even hours displays `n/a`.

## Built with Siebly

- [Hyperliquid API SDK documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly SDKs](https://siebly.com) and [siebly.io](https://siebly.io)
- Video walkthrough: [Hyperliquid Arbitrage Bot in TypeScript: SDK Tutorial](https://youtu.be/wtny8xZqvOk)

## License

MIT
