import { createRestClient, networkLabel } from '../client.js';
import { getNumberFlag, getStringFlag, hasFlag } from '../args.js';
import { fmtPrice, fmtSigned, fmtUsd } from '../format.js';
import {
  DEFAULT_FEES,
  extractBookSides,
  matchSpotPerpPairs,
  walkOrderBookUsd,
  type ExecutionMode,
} from '../markets.js';

export async function runInspect(
  positionals: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const coinRaw = getStringFlag(flags, 'coin') ?? positionals[0];
  if (!coinRaw) {
    throw new Error('Missing --coin <COIN> (for example: hl-arb inspect --coin HYPE --notional 5000)');
  }
  const coin = coinRaw.toUpperCase();
  const testnet = hasFlag(flags, 'testnet');
  const json = hasFlag(flags, 'json');
  const notionalUsd = Math.max(10, getNumberFlag(flags, 'notional', 5000));
  const holdDays = Math.max(1, getNumberFlag(flags, 'hold-days', 30));
  const days = Math.max(1, Math.min(30, Math.floor(getNumberFlag(flags, 'days', 7))));
  const execRaw = (getStringFlag(flags, 'execution', 'taker') ?? 'taker').toLowerCase();
  const execution: ExecutionMode = execRaw === 'maker' ? 'maker' : 'taker';
  const fees = DEFAULT_FEES[execution];

  const client = createRestClient(testnet);
  const [perpData, spotData] = await Promise.all([
    client.getPerpAssetContexts(),
    client.getSpotAssetContexts(),
  ]);

  const pairs = matchSpotPerpPairs(perpData, spotData, { holdDays, fees });
  const pair = pairs.find((p) => p.coin === coin);
  if (!pair) {
    const available = pairs.map((p) => p.coin).sort().join(', ');
    throw new Error(
      `No matched spot+perp USDC market found for ${coin} on ${networkLabel(testnet)}. Available: ${available || 'none'}`,
    );
  }

  const startTime = Date.now() - days * 24 * 60 * 60 * 1000;
  const [spotBook, perpBook, fundingHistory] = await Promise.all([
    client.getOrderBook({ coin: pair.spotPair }),
    client.getOrderBook({ coin: pair.coin }),
    client.getFundingHistory({ coin: pair.coin, startTime }),
  ]);

  const spotSides = extractBookSides(spotBook);
  const perpSides = extractBookSides(perpBook);

  // Entry = buy spot (walk spot asks) + short perp (walk perp bids).
  const spotBuyWalk = walkOrderBookUsd(spotSides.asks, notionalUsd, 'buy');
  const perpSellWalk = walkOrderBookUsd(perpSides.bids, notionalUsd, 'sell');

  const execBasisBps =
    spotBuyWalk.vwap > 0 && perpSellWalk.vwap > 0
      ? ((perpSellWalk.vwap - spotBuyWalk.vwap) / spotBuyWalk.vwap) * 10_000
      : pair.basisBps;

  const rates = fundingHistory.map((row) => Number(row.fundingRate)).filter((n) => Number.isFinite(n));
  const positiveCount = rates.filter((r) => r > 0).length;
  const avgHourly = rates.length > 0 ? rates.reduce((a, b) => a + b, 0) / rates.length : pair.hourlyFunding;
  const avgAprPct = avgHourly * 24 * 365 * 100;
  const positivePct = rates.length > 0 ? (positiveCount / rates.length) * 100 : 0;

  const roundTripFeeUsd = (notionalUsd * pair.roundTripFeeBps) / 10_000;
  const grossCarryUsd = (notionalUsd * (pair.fundingAprPct / 100) * holdDays) / 365;
  const entrySlippageUsd =
    (notionalUsd * (spotBuyWalk.slippageBps + perpSellWalk.slippageBps)) / 10_000;
  const netCarryUsd = grossCarryUsd - roundTripFeeUsd - entrySlippageUsd;
  const netAprLivePct = (netCarryUsd / notionalUsd) * (365 / holdDays) * 100;

  const payload = {
    network: networkLabel(testnet),
    execution,
    notionalUsd,
    holdDays,
    historyDays: days,
    pair,
    orderBook: {
      spotBuy: spotBuyWalk,
      perpSell: perpSellWalk,
      combinedSlippageBps: spotBuyWalk.slippageBps + perpSellWalk.slippageBps,
      executableBasisBps: execBasisBps,
    },
    fundingHistory: {
      samples: rates.length,
      avgAprPct,
      positiveHoursPct: positivePct,
    },
    projection: {
      grossCarryUsd,
      roundTripFeeUsd,
      entrySlippageUsd,
      netCarryUsd,
      netAprLivePct,
    },
  };

  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(
    `Spot-Perp Carry Inspection: ${pair.coin} (spot ${pair.spotPair} / ${pair.spotBaseToken}, ${networkLabel(testnet)})`,
  );
  console.log('------------------------------------------------------------------------');
  console.log(
    `Mid / Mark        spot ${fmtPrice(pair.spotMid)} | perp ${fmtPrice(pair.perpMark)} | mid basis ${fmtSigned(pair.basisBps, 2)} bps`,
  );
  console.log(
    `Live Funding      ${fmtSigned(pair.hourlyFundingBps, 4)} bps/hr (${fmtSigned(pair.fundingAprPct, 2)}% APR) | ${days}d avg ${fmtSigned(avgAprPct, 2)}% APR (${positivePct.toFixed(0)}% positive, ${rates.length}h)`,
  );
  console.log(
    `L2 Spot Buy       VWAP ${fmtPrice(spotBuyWalk.vwap)} | slip ${spotBuyWalk.slippageBps.toFixed(2)} bps | ${spotBuyWalk.levelsUsed} lvls | ${spotBuyWalk.fullyFilled ? 'full' : 'partial'}`,
  );
  console.log(
    `L2 Perp Short     VWAP ${fmtPrice(perpSellWalk.vwap)} | slip ${perpSellWalk.slippageBps.toFixed(2)} bps | ${perpSellWalk.levelsUsed} lvls | ${perpSellWalk.fullyFilled ? 'full' : 'partial'}`,
  );
  console.log(
    `Executable Basis  ${fmtSigned(execBasisBps, 2)} bps | combined L2 slippage ${(spotBuyWalk.slippageBps + perpSellWalk.slippageBps).toFixed(2)} bps`,
  );
  console.log(
    `Carry (${holdDays}d, ${fmtUsd(notionalUsd)}) gross ${fmtUsd(grossCarryUsd)} | RT fees ${fmtUsd(roundTripFeeUsd)} (${pair.roundTripFeeBps.toFixed(1)} bps) | net ${fmtUsd(netCarryUsd)} (${fmtSigned(netAprLivePct, 2)}% APR)`,
  );
  console.log(
    `Market Liquidity  spot 24h ${fmtUsd(pair.spotDayVolumeUsd)} | perp 24h ${fmtUsd(pair.perpDayVolumeUsd)} | perp OI ${fmtUsd(pair.openInterestUsd)}`,
  );
}
