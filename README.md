# hyperliquid-arbitrage-bot

TypeScript spot-perp funding and basis arbitrage CLI for Hyperliquid, built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) (the leading community maintained open-source SDK).

Scan every matched Hyperliquid spot and perpetual USDC pair, walk both live L2 order books to measure real slippage and net carry APR after fees, stream dual-leg basis updates over WebSockets, and prepare delta-neutral entry or unwind orders with dry-run defaults and strict safety guards.

![Live terminal demo of hyperliquid-arbitrage-bot](assets/demo.gif)

## What it does

- **Spot-perp pair matcher (`scan`)**: Pairs Hyperliquid USDC spot markets with their perpetual contracts, normalising `U`-prefixed spot bridge tokens (`UBTC` -> `BTC`, `UETH` -> `ETH`, `USOL` -> `SOL`, `UENA` -> `ENA`, `UZEC` -> `ZEC`) alongside native spot tokens (`HYPE`, `PURR`, `STABLE`) while filtering out unrelated ticker collisions by price parity. Ranks pairs by annualised funding APR, basis, net carry APR after amortised round-trip fees, and breakeven hold time.
- **L2 order book & funding history analyser (`inspect`)**: Walks live Hyperliquid L2 order books on both the spot and perpetual legs for your target USD notional, computes executable VWAP, combined slippage in basis points, 7-day funding consistency, round-trip fee drag, and projected net carry.
- **Real-time WebSocket basis monitor (`watch`)**: Subscribes to live `l2Book` streams for both spot and perpetual legs using `WebsocketClient` (`connectionTimeout: 10_000` and silent logging for pure `--json` NDJSON piping) and flags basis or funding threshold triggers.
- **Dry-run-first delta-neutral execution (`execute`)**: Rounds both legs to the shared lot precision (`Math.min(spotSzDecimals, perpSzDecimals)`) so spot and perpetual quantities stay delta-neutral, computes IOC limit prices bounded by `--max-slippage-bps`, and verifies every safety guard before allowing `--live` order submission. Supports both `--side entry` (buy spot + short perp) and `--side unwind` (sell spot + reduce-only buy perp).

Zero API key is required for `scan`, `inspect`, `watch`, and dry-run `execute`.

## Quick start

```bash
git clone https://github.com/harbourlark/hyperliquid-arbitrage-bot.git
cd hyperliquid-arbitrage-bot
npm install
npm run build
```

Run the live mainnet scanner (no keys needed):

```bash
node dist/cli.js scan --limit 8
```

Inspect L2 slippage, 7-day funding history, and 30-day net carry for a single pair:

```bash
node dist/cli.js inspect --coin HYPE --notional 5000
```

Generate a dry-run delta-neutral entry plan with safety guards:

```bash
node dist/cli.js execute --coin HYPE --notional 500
```

## Commands

### `hl-arb scan`

Scans all matched Hyperliquid spot and perpetual USDC pairs.

| Flag | Default | Description |
| --- | --- | --- |
| `--min-apr <pct>` | `-1000` | Minimum annualised funding APR (%) |
| `--min-spot-vol <usd>` | `0` | Minimum 24h spot volume in USD |
| `--hold-days <n>` | `30` | Holding period used to amortise round-trip fees |
| `--execution <taker\|maker>` | `taker` | Fee schedule: taker (7.0 bps spot / 4.5 bps perp) or maker (4.0 / 1.5 bps) |
| `--sort <net-apr\|apr\|basis\|vol>` | `net-apr` | Sort order for results |
| `--limit <n>` | `15` | Maximum rows to display |
| `--testnet` | `false` | Query Hyperliquid testnet endpoints |
| `--json` | `false` | Print structured JSON output |

### `hl-arb inspect`

Walks live L2 order books on both legs and analyses historical funding rates.

```bash
node dist/cli.js inspect --coin PURR --notional 2500 --days 7 --hold-days 30
```

| Flag | Default | Description |
| --- | --- | --- |
| `--coin <COIN>` | required | Perpetual symbol (for example `HYPE`, `PURR`, `ETH`, `SOL`, `BTC`) |
| `--notional <usd>` | `5000` | Target USD notional per leg for L2 VWAP and slippage calculation |
| `--hold-days <n>` | `30` | Holding horizon for projected carry and fee amortisation |
| `--days <n>` | `7` | Historical funding lookback window (1 to 30 days) |
| `--execution <taker\|maker>` | `taker` | Fee schedule |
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

Builds a delta-neutral two-leg order plan (dry-run by default) and verifies all safety guards before submitting IOC limit orders when `--live` is explicitly enabled.

```bash
# Dry-run entry (buy spot + short perp, no orders placed)
node dist/cli.js execute --coin HYPE --notional 500

# Dry-run unwind (sell spot + reduce-only buy perp)
node dist/cli.js execute --coin HYPE --notional 500 --side unwind

# Live execution on testnet with explicit safety caps
HYPERLIQUID_PRIVATE_KEY=0x... node dist/cli.js execute \
  --coin HYPE \
  --notional 250 \
  --max-notional-usd 500 \
  --max-slippage-bps 25 \
  --min-apr 5 \
  --testnet \
  --live
```

#### Safety guards

Every `execute` call evaluates these guards before any order can be sent:

1. **`max-notional`**: Refuses any request above `--max-notional-usd` (default `$1,000`).
2. **`book-liquidity`**: Verifies both the spot and perpetual L2 books have enough depth to fill the full notional.
3. **`max-slippage`**: Walks both L2 books and blocks execution if combined slippage exceeds `--max-slippage-bps` (default `25 bps`).
4. **`min-funding-apr`** (entry only): Blocks entry if live annualised funding falls below `--min-apr` (default `5%`).
5. **`live-credentials`** (`--live` only): Requires `HYPERLIQUID_PRIVATE_KEY` in the environment or `.env`.

If any guard fails while `--live` is passed, the process exits with code `1` and sends zero orders.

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

## Built with Siebly

- [Hyperliquid API SDK documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly SDKs](https://siebly.com) and [siebly.io](https://siebly.io)

## License

MIT
