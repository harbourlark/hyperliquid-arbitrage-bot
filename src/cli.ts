#!/usr/bin/env node
import { loadDotEnv } from './client.js';
import { hasFlag, parseArgs } from './args.js';
import { runScan } from './commands/scan.js';
import { runInspect } from './commands/inspect.js';
import { runWatch } from './commands/watch.js';
import { runExecute } from './commands/execute.js';

const HELP = `hl-arb (hyperliquid-arbitrage-bot)
Spot-perp funding and basis arbitrage CLI for Hyperliquid via @siebly/hyperliquid-api.

Usage:
  hl-arb scan     [--min-apr <pct>] [--min-net-apr <pct>] [--min-spot-vol <usd>] [--max-slippage-bps <bps>] [--notional <usd>] [--hold-days <n>] [--sort net-apr|apr|basis|vol] [--limit <n>] [--execution taker|maker] [--out <path>] [--testnet] [--json]
  hl-arb inspect  --coin <COIN> [--notional <usd>] [--hold-days <n>] [--days <n>] [--execution taker|maker] [--out <path>] [--testnet] [--json]
  hl-arb watch    [--coins <HYPE,PURR,ETH>] [--min-basis-bps <bps>] [--min-apr <pct>] [--duration <sec>] [--max-events <n>] [--testnet] [--json]
  hl-arb execute  --coin <COIN> [--notional <usd>] [--side entry|unwind] [--hold-days <n>] [--max-notional-usd <usd>] [--max-slippage-bps <bps>] [--min-apr <pct>] [--min-net-apr <pct>] [--execution taker|maker] [--dry-run|--live] [--out <path>] [--testnet] [--json]

Zero API key required for scan, inspect, watch, and dry-run execute.
Set HYPERLIQUID_PRIVATE_KEY in your environment or .env only when using execute --live.
`;

async function main(): Promise<void> {
  loadDotEnv();
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (!cmd || cmd === 'help' || hasFlag(flags, 'help')) {
    console.log(HELP);
    return;
  }

  switch (cmd) {
    case 'scan':
      await runScan(flags);
      break;
    case 'inspect':
      await runInspect(positionals.slice(1), flags);
      break;
    case 'watch':
      await runWatch(flags);
      break;
    case 'execute':
      await runExecute(positionals.slice(1), flags);
      break;
    default:
      throw new Error(`Unknown command: ${cmd}. Run "hl-arb --help" for usage.`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
