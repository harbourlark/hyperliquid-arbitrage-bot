import { createRestClient, networkLabel } from '../client.js';
import { getNumberFlag, getStringFlag, hasFlag } from '../args.js';
import { exportToFile, type CsvColumn } from '../export.js';
import { fmtPrice, fmtSigned, fmtUsd } from '../format.js';
import {
  DEFAULT_FEES,
  computeL2CarryProjection,
  extractBookSides,
  matchSpotPerpPairs,
  walkOrderBookUsd,
  type ExecutionMode,
} from '../markets.js';

interface InspectCsvRow {
  network: string;
  coin: string;
  spotPair: string;
  execution: string;
  notionalUsd: number;
  holdDays: number;
  spotMid: number;
  perpMark: number;
  basisBps: number;
  executableBasisBps: number;
  fundingAprPct: number;
  historyAvgAprPct: number;
  entrySlippageBps: number;
  exitSlippageBps: number;
  roundTripSlippageBps: number;
  roundTripFeeBps: number;
  totalRoundTripCostBps: number;
  grossCarryUsd: number;
  roundTripFeeUsd: number;
  roundTripSlippageUsd: number;
  netCarryUsd: number;
  netAprPct: number;
  breakevenHours: number | null;
  breakevenDays: number | null;
}

const INSPECT_CSV_COLUMNS: CsvColumn<InspectCsvRow>[] = [
  { header: 'network', value: (r) => r.network },
  { header: 'coin', value: (r) => r.coin },
  { header: 'spot_pair', value: (r) => r.spotPair },
  { header: 'execution', value: (r) => r.execution },
  { header: 'notional_usd', value: (r) => r.notionalUsd },
  { header: 'hold_days', value: (r) => r.holdDays },
  { header: 'spot_mid', value: (r) => r.spotMid },
  { header: 'perp_mark', value: (r) => r.perpMark },
  { header: 'basis_bps', value: (r) => Number(r.basisBps.toFixed(4)) },
  { header: 'executable_basis_bps', value: (r) => Number(r.executableBasisBps.toFixed(4)) },
  { header: 'funding_apr_pct', value: (r) => Number(r.fundingAprPct.toFixed(4)) },
  { header: 'history_avg_apr_pct', value: (r) => Number(r.historyAvgAprPct.toFixed(4)) },
  { header: 'entry_slippage_bps', value: (r) => Number(r.entrySlippageBps.toFixed(4)) },
  { header: 'exit_slippage_bps', value: (r) => Number(r.exitSlippageBps.toFixed(4)) },
  { header: 'round_trip_slippage_bps', value: (r) => Number(r.roundTripSlippageBps.toFixed(4)) },
  { header: 'round_trip_fee_bps', value: (r) => Number(r.roundTripFeeBps.toFixed(4)) },
  { header: 'total_round_trip_cost_bps', value: (r) => Number(r.totalRoundTripCostBps.toFixed(4)) },
  { header: 'gross_carry_usd', value: (r) => Number(r.grossCarryUsd.toFixed(4)) },
  { header: 'round_trip_fee_usd', value: (r) => Number(r.roundTripFeeUsd.toFixed(4)) },
  { header: 'round_trip_slippage_usd', value: (r) => Number(r.roundTripSlippageUsd.toFixed(4)) },
  { header: 'net_carry_usd', value: (r) => Number(r.netCarryUsd.toFixed(4)) },
  { header: 'net_apr_pct', value: (r) => Number(r.netAprPct.toFixed(4)) },
  {
    header: 'breakeven_hours',
    value: (r) => (r.breakevenHours !== null ? Number(r.breakevenHours.toFixed(2)) : ''),
  },
  {
    header: 'breakeven_days',
    value: (r) => (r.breakevenDays !== null ? Number(r.breakevenDays.toFixed(3)) : ''),
  },
];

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
  const outPath = getStringFlag(flags, 'out');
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

  // Entry = buy spot (asks) + short perp (bids). Exit = sell spot (bids) + buy perp (asks).
  const spotBuyWalk = walkOrderBookUsd(spotSides.asks, notionalUsd, 'buy');
  const perpSellWalk = walkOrderBookUsd(perpSides.bids, notionalUsd, 'sell');
  const spotSellWalk = walkOrderBookUsd(spotSides.bids, notionalUsd, 'sell');
  const perpBuyWalk = walkOrderBookUsd(perpSides.asks, notionalUsd, 'buy');

  const execBasisBps =
    spotBuyWalk.vwap > 0 && perpSellWalk.vwap > 0
      ? ((perpSellWalk.vwap - spotBuyWalk.vwap) / spotBuyWalk.vwap) * 10_000
      : pair.basisBps;

  const rates = fundingHistory.map((row) => Number(row.fundingRate)).filter((n) => Number.isFinite(n));
  const positiveCount = rates.filter((r) => r > 0).length;
  const avgHourly = rates.length > 0 ? rates.reduce((a, b) => a + b, 0) / rates.length : pair.hourlyFunding;
  const avgAprPct = avgHourly * 24 * 365 * 100;
  const positivePct = rates.length > 0 ? (positiveCount / rates.length) * 100 : 0;

  const entrySlippageBps = spotBuyWalk.slippageBps + perpSellWalk.slippageBps;
  const exitSlippageBps = spotSellWalk.slippageBps + perpBuyWalk.slippageBps;
  const projection = computeL2CarryProjection({
    notionalUsd,
    fundingAprPct: pair.fundingAprPct,
    roundTripFeesBps: pair.roundTripFeeBps,
    entrySlippageBps,
    exitSlippageBps,
    holdDays,
  });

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
      spotSell: spotSellWalk,
      perpBuy: perpBuyWalk,
      combinedSlippageBps: entrySlippageBps,
      entrySlippageBps,
      exitSlippageBps,
      roundTripSlippageBps: projection.roundTripSlippageBps,
      executableBasisBps: execBasisBps,
    },
    fundingHistory: {
      samples: rates.length,
      avgAprPct,
      positiveHoursPct: positivePct,
    },
    projection: {
      ...projection,
      netAprLivePct: projection.netAprPct,
    },
  };

  let exportedFormat: 'csv' | 'json' | null = null;
  if (outPath) {
    const csvRow: InspectCsvRow = {
      network: networkLabel(testnet),
      coin: pair.coin,
      spotPair: pair.spotPair,
      execution,
      notionalUsd,
      holdDays,
      spotMid: pair.spotMid,
      perpMark: pair.perpMark,
      basisBps: pair.basisBps,
      executableBasisBps: execBasisBps,
      fundingAprPct: pair.fundingAprPct,
      historyAvgAprPct: avgAprPct,
      entrySlippageBps: projection.entrySlippageBps,
      exitSlippageBps: projection.exitSlippageBps,
      roundTripSlippageBps: projection.roundTripSlippageBps,
      roundTripFeeBps: projection.roundTripFeeBps,
      totalRoundTripCostBps: projection.totalRoundTripCostBps,
      grossCarryUsd: projection.grossCarryUsd,
      roundTripFeeUsd: projection.roundTripFeeUsd,
      roundTripSlippageUsd: projection.roundTripSlippageUsd,
      netCarryUsd: projection.netCarryUsd,
      netAprPct: projection.netAprPct,
      breakevenHours: projection.breakevenHours,
      breakevenDays: projection.breakevenDays,
    };
    exportedFormat = exportToFile(outPath, payload, [csvRow], INSPECT_CSV_COLUMNS);
  }

  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const beLabel =
    projection.breakevenHours === null
      ? 'n/a (non-positive funding)'
      : `${projection.breakevenHours.toFixed(1)}h (${projection.breakevenDays!.toFixed(2)}d)`;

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
    `L2 Entry          spot buy VWAP ${fmtPrice(spotBuyWalk.vwap)} (${spotBuyWalk.slippageBps.toFixed(2)} bps) | perp short VWAP ${fmtPrice(perpSellWalk.vwap)} (${perpSellWalk.slippageBps.toFixed(2)} bps)`,
  );
  console.log(
    `L2 Exit           spot sell VWAP ${fmtPrice(spotSellWalk.vwap)} (${spotSellWalk.slippageBps.toFixed(2)} bps) | perp buy VWAP ${fmtPrice(perpBuyWalk.vwap)} (${perpBuyWalk.slippageBps.toFixed(2)} bps)`,
  );
  console.log(
    `Executable Basis  ${fmtSigned(execBasisBps, 2)} bps | RT L2 slippage ${projection.roundTripSlippageBps.toFixed(2)} bps (entry ${entrySlippageBps.toFixed(2)} + exit ${exitSlippageBps.toFixed(2)})`,
  );
  console.log(
    `Carry (${holdDays}d, ${fmtUsd(notionalUsd)}) gross ${fmtUsd(projection.grossCarryUsd)} | RT fees ${fmtUsd(projection.roundTripFeeUsd)} (${pair.roundTripFeeBps.toFixed(1)} bps) | RT slip ${fmtUsd(projection.roundTripSlippageUsd)}`,
  );
  console.log(
    `Net Carry         ${fmtUsd(projection.netCarryUsd)} (${fmtSigned(projection.netAprPct, 2)}% net APR) | break-even ${beLabel}`,
  );
  console.log(
    `Market Liquidity  spot 24h ${fmtUsd(pair.spotDayVolumeUsd)} | perp 24h ${fmtUsd(pair.perpDayVolumeUsd)} | perp OI ${fmtUsd(pair.openInterestUsd)}`,
  );
  if (outPath && exportedFormat) {
    console.log(`Exported inspection to ${outPath} (${exportedFormat.toUpperCase()}).`);
  }
}
