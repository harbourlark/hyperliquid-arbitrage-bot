import { createRestClient, networkLabel } from '../client.js';
import { getNumberFlag, getStringFlag, hasFlag } from '../args.js';
import { fmtPrice, fmtSigned, fmtUsd } from '../format.js';
import {
  DEFAULT_FEES,
  evaluateExecutionGuards,
  extractBookSides,
  formatLimitPrice,
  matchSpotPerpPairs,
  roundSizeDown,
  walkOrderBookUsd,
  type ExecutionMode,
} from '../markets.js';

export async function runExecute(
  positionals: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const coinRaw = getStringFlag(flags, 'coin') ?? positionals[0];
  if (!coinRaw) {
    throw new Error(
      'Missing --coin <COIN> (for example: hl-arb execute --coin HYPE --notional 500)',
    );
  }
  const coin = coinRaw.toUpperCase();
  const testnet = hasFlag(flags, 'testnet');
  const live = hasFlag(flags, 'live');
  const json = hasFlag(flags, 'json');

  const sideRaw = (getStringFlag(flags, 'side', 'entry') ?? 'entry').toLowerCase();
  const side: 'entry' | 'unwind' = sideRaw === 'unwind' ? 'unwind' : 'entry';

  const notionalUsd = getNumberFlag(flags, 'notional', 500);
  const maxNotionalUsd = getNumberFlag(flags, 'max-notional-usd', 1000);
  const maxSlippageBps = getNumberFlag(flags, 'max-slippage-bps', 25);
  const minAprPct = getNumberFlag(flags, 'min-apr', 5);
  const holdDays = Math.max(1, getNumberFlag(flags, 'hold-days', 30));
  const execRaw = (getStringFlag(flags, 'execution', 'taker') ?? 'taker').toLowerCase();
  const execution: ExecutionMode = execRaw === 'maker' ? 'maker' : 'taker';
  const fees = DEFAULT_FEES[execution];

  const privateKey = process.env['HYPERLIQUID_PRIVATE_KEY']?.trim();
  const walletAddress = process.env['HYPERLIQUID_WALLET_ADDRESS']?.trim();

  const readClient = createRestClient(testnet);
  const [perpData, spotData] = await Promise.all([
    readClient.getPerpAssetContexts(),
    readClient.getSpotAssetContexts(),
  ]);

  const pairs = matchSpotPerpPairs(perpData, spotData, { holdDays, fees });
  const pair = pairs.find((p) => p.coin === coin);
  if (!pair) {
    throw new Error(`No matched spot+perp USDC market found for ${coin} on ${networkLabel(testnet)}.`);
  }

  const [spotBook, perpBook] = await Promise.all([
    readClient.getOrderBook({ coin: pair.spotPair }),
    readClient.getOrderBook({ coin: pair.coin }),
  ]);
  const spotSides = extractBookSides(spotBook);
  const perpSides = extractBookSides(perpBook);

  // Entry: buy spot (asks) + sell perp (bids). Unwind: sell spot (bids) + buy perp (asks).
  const spotOrderSide: 'buy' | 'sell' = side === 'entry' ? 'buy' : 'sell';
  const perpOrderSide: 'buy' | 'sell' = side === 'entry' ? 'sell' : 'buy';

  const spotWalk = walkOrderBookUsd(
    spotOrderSide === 'buy' ? spotSides.asks : spotSides.bids,
    notionalUsd,
    spotOrderSide,
  );
  const perpWalk = walkOrderBookUsd(
    perpOrderSide === 'buy' ? perpSides.asks : perpSides.bids,
    notionalUsd,
    perpOrderSide,
  );

  const combinedSlippageBps = spotWalk.slippageBps + perpWalk.slippageBps;
  const referencePrice = spotWalk.vwap > 0 ? spotWalk.vwap : pair.spotMid;
  const baseQtyStr = roundSizeDown(notionalUsd / referencePrice, pair.commonSzDecimals);
  const baseQty = Number(baseQtyStr);

  const slipMult = maxSlippageBps / 10_000;
  const spotLimitPx = formatLimitPrice(
    spotOrderSide === 'buy'
      ? (spotWalk.topPrice || pair.spotMid) * (1 + slipMult)
      : (spotWalk.topPrice || pair.spotMid) * (1 - slipMult),
  );
  const perpLimitPx = formatLimitPrice(
    perpOrderSide === 'buy'
      ? (perpWalk.topPrice || pair.perpMark) * (1 + slipMult)
      : (perpWalk.topPrice || pair.perpMark) * (1 - slipMult),
  );

  const guards = evaluateExecutionGuards({
    notionalUsd,
    maxNotionalUsd,
    fundingAprPct: pair.fundingAprPct,
    minAprPct,
    combinedSlippageBps,
    maxSlippageBps,
    spotFilled: spotWalk.fullyFilled,
    perpFilled: perpWalk.fullyFilled,
    side,
    live,
    hasPrivateKey: Boolean(privateKey),
  });

  if (baseQty <= 0) {
    guards.push({
      name: 'lot-size',
      passed: false,
      detail: `rounded base size is 0 at ${pair.commonSzDecimals} decimals; increase --notional`,
    });
  }

  const allGuardsPassed = guards.every((g) => g.passed);

  const legs = [
    {
      leg: 'spot',
      symbol: pair.spotPair,
      side: spotOrderSide,
      size: baseQtyStr,
      limitPrice: spotLimitPx,
      timeInForce: 'IOC' as const,
      reduceOnly: false,
      estVwap: spotWalk.vwap,
      estSlippageBps: spotWalk.slippageBps,
    },
    {
      leg: 'perp',
      symbol: pair.coin,
      side: perpOrderSide,
      size: baseQtyStr,
      limitPrice: perpLimitPx,
      timeInForce: 'IOC' as const,
      reduceOnly: side === 'unwind',
      estVwap: perpWalk.vwap,
      estSlippageBps: perpWalk.slippageBps,
    },
  ];

  const estEntryFeesUsd =
    (notionalUsd * (fees.spotFeeBps + fees.perpFeeBps)) / 10_000;

  let liveResults: unknown = null;
  if (live) {
    if (!allGuardsPassed) {
      const failed = guards.filter((g) => !g.passed).map((g) => `${g.name}: ${g.detail}`);
      if (json) {
        console.log(
          JSON.stringify(
            { mode: 'live', status: 'blocked', network: networkLabel(testnet), guards, legs },
            null,
            2,
          ),
        );
      } else {
        console.error(`Live execution blocked by safety guards on ${networkLabel(testnet)}:`);
        for (const msg of failed) console.error(`  - ${msg}`);
      }
      process.exitCode = 1;
      return;
    }

    const tradeClient = createRestClient(testnet, { privateKey, walletAddress });
    const [spotRes, perpRes] = await Promise.all([
      tradeClient.submitLimitOrder({
        symbol: legs[0]!.symbol,
        side: legs[0]!.side,
        price: legs[0]!.limitPrice,
        size: legs[0]!.size,
        timeInForce: 'IOC',
      }),
      tradeClient.submitLimitOrder({
        symbol: legs[1]!.symbol,
        side: legs[1]!.side,
        price: legs[1]!.limitPrice,
        size: legs[1]!.size,
        timeInForce: 'IOC',
        reduceOnly: legs[1]!.reduceOnly,
      }),
    ]);
    liveResults = { spot: spotRes, perp: perpRes };
  }

  const output = {
    mode: live ? 'live' : 'dry-run',
    status: live ? 'submitted' : allGuardsPassed ? 'ready' : 'guard-failed',
    network: networkLabel(testnet),
    side,
    coin: pair.coin,
    notionalUsd,
    fundingAprPct: pair.fundingAprPct,
    basisBps: pair.basisBps,
    estEntryFeesUsd,
    legs,
    guards,
    ...(liveResults ? { liveResults } : {}),
  };

  if (json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(
    `Delta-Neutral ${side.toUpperCase()} Plan [${live ? 'LIVE' : 'Dry-run'}] (${pair.coin}, ${networkLabel(testnet)})`,
  );
  console.log('------------------------------------------------------------------------');
  console.log(
    `Notional ${fmtUsd(notionalUsd)} | Qty ${baseQtyStr} ${pair.coin} | Funding ${fmtSigned(pair.fundingAprPct, 2)}% APR | Basis ${fmtSigned(pair.basisBps, 2)} bps`,
  );
  console.log(
    `1 ${legs[0]!.side}  SPOT  ${legs[0]!.symbol.padEnd(10)} qty=${legs[0]!.size}  limit=${legs[0]!.limitPrice}  IOC  vwap=${fmtPrice(legs[0]!.estVwap)} (${legs[0]!.estSlippageBps.toFixed(2)} bps)`,
  );
  console.log(
    `2 ${legs[1]!.side} PERP  ${legs[1]!.symbol.padEnd(10)} qty=${legs[1]!.size}  limit=${legs[1]!.limitPrice}  IOC  vwap=${fmtPrice(legs[1]!.estVwap)} (${legs[1]!.estSlippageBps.toFixed(2)} bps)`,
  );
  console.log(`Est. entry fees: ${fmtUsd(estEntryFeesUsd)} (${(fees.spotFeeBps + fees.perpFeeBps).toFixed(1)} bps across both legs)`);
  console.log('Safety guards:');
  for (const g of guards) {
    console.log(`  [${g.passed ? 'PASS' : 'FAIL'}] ${g.name}: ${g.detail}`);
  }
  if (!live) {
    console.log(
      allGuardsPassed
        ? 'Dry-run complete: no orders were sent. Add --live with HYPERLIQUID_PRIVATE_KEY to execute.'
        : 'Dry-run complete: one or more safety guards failed. Adjust limits before enabling --live.',
    );
  }
}
