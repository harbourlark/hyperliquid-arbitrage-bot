import { createRestClient, networkLabel } from '../client.js';
import { getNumberFlag, getStringFlag, hasFlag } from '../args.js';
import { exportToFile, type CsvColumn } from '../export.js';
import { fmtPrice, fmtSigned, fmtUsd, renderTable } from '../format.js';
import {
  DEFAULT_FEES,
  computeNetCarryApr,
  extractBookSides,
  matchSpotPerpPairs,
  walkOrderBookUsd,
  type ExecutionMode,
  type MatchedSpotPerpPair,
} from '../markets.js';

type SortKey = 'apr' | 'net-apr' | 'basis' | 'vol';

export interface ScanPairRow extends MatchedSpotPerpPair {
  entrySlippageBps?: number;
  exitSlippageBps?: number;
  roundTripSlippageBps?: number;
  l2EntryFilled?: boolean;
  l2ExitFilled?: boolean;
}

const SCAN_CSV_COLUMNS: CsvColumn<ScanPairRow>[] = [
  { header: 'coin', value: (r) => r.coin },
  { header: 'spot_pair', value: (r) => r.spotPair },
  { header: 'spot_mid', value: (r) => r.spotMid },
  { header: 'perp_mark', value: (r) => r.perpMark },
  { header: 'basis_bps', value: (r) => Number(r.basisBps.toFixed(4)) },
  { header: 'funding_apr_pct', value: (r) => Number(r.fundingAprPct.toFixed(4)) },
  { header: 'round_trip_fee_bps', value: (r) => Number(r.roundTripFeeBps.toFixed(4)) },
  {
    header: 'entry_slippage_bps',
    value: (r) => (r.entrySlippageBps !== undefined ? Number(r.entrySlippageBps.toFixed(4)) : ''),
  },
  {
    header: 'round_trip_slippage_bps',
    value: (r) =>
      r.roundTripSlippageBps !== undefined ? Number(r.roundTripSlippageBps.toFixed(4)) : '',
  },
  { header: 'net_carry_apr_pct', value: (r) => Number(r.netCarryAprPct.toFixed(4)) },
  {
    header: 'breakeven_hours',
    value: (r) => (r.breakevenHours !== null ? Number(r.breakevenHours.toFixed(2)) : ''),
  },
  {
    header: 'breakeven_days',
    value: (r) => (r.breakevenDays !== null ? Number(r.breakevenDays.toFixed(3)) : ''),
  },
  { header: 'spot_24h_vol_usd', value: (r) => Number(r.spotDayVolumeUsd.toFixed(2)) },
  { header: 'perp_24h_vol_usd', value: (r) => Number(r.perpDayVolumeUsd.toFixed(2)) },
];

export async function runScan(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = hasFlag(flags, 'testnet');
  const json = hasFlag(flags, 'json');
  const minApr = getNumberFlag(flags, 'min-apr', -1000);
  const minNetApr = getNumberFlag(flags, 'min-net-apr', -10000);
  const minSpotVol = getNumberFlag(flags, 'min-spot-vol', 0);
  const holdDays = Math.max(1, getNumberFlag(flags, 'hold-days', 30));
  const limit = Math.max(1, Math.floor(getNumberFlag(flags, 'limit', 15)));
  const outPath = getStringFlag(flags, 'out');

  const hasMaxSlippage = flags['max-slippage-bps'] !== undefined;
  const hasNotional = flags['notional'] !== undefined;
  const useL2 = hasMaxSlippage || hasNotional;
  const notionalUsd = Math.max(10, getNumberFlag(flags, 'notional', 5000));
  const maxSlippageBps = hasMaxSlippage ? getNumberFlag(flags, 'max-slippage-bps', Infinity) : Infinity;

  const execRaw = (getStringFlag(flags, 'execution', 'taker') ?? 'taker').toLowerCase();
  const execution: ExecutionMode = execRaw === 'maker' ? 'maker' : 'taker';
  const sortRaw = (getStringFlag(flags, 'sort', 'net-apr') ?? 'net-apr').toLowerCase();
  const sortBy: SortKey =
    sortRaw === 'apr' || sortRaw === 'basis' || sortRaw === 'vol' || sortRaw === 'net-apr'
      ? sortRaw
      : 'net-apr';

  const client = createRestClient(testnet);
  const [perpData, spotData] = await Promise.all([
    client.getPerpAssetContexts(),
    client.getSpotAssetContexts(),
  ]);

  const fees = DEFAULT_FEES[execution];
  const allPairs = matchSpotPerpPairs(perpData, spotData, { holdDays, fees });
  let candidates: ScanPairRow[] = allPairs.filter(
    (p) => p.fundingAprPct >= minApr && p.spotDayVolumeUsd >= minSpotVol,
  );

  if (useL2 && candidates.length > 0) {
    const enriched: ScanPairRow[] = [];
    const batchSize = 4;
    for (let i = 0; i < candidates.length; i += batchSize) {
      const chunk = candidates.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        chunk.map(async (pair): Promise<ScanPairRow> => {
          const [spotBook, perpBook] = await Promise.all([
            client.getOrderBook({ coin: pair.spotPair }),
            client.getOrderBook({ coin: pair.coin }),
          ]);
          const spotSides = extractBookSides(spotBook);
          const perpSides = extractBookSides(perpBook);

          const spotBuy = walkOrderBookUsd(spotSides.asks, notionalUsd, 'buy');
          const perpSell = walkOrderBookUsd(perpSides.bids, notionalUsd, 'sell');
          const spotSell = walkOrderBookUsd(spotSides.bids, notionalUsd, 'sell');
          const perpBuy = walkOrderBookUsd(perpSides.asks, notionalUsd, 'buy');

          const entrySlippageBps = spotBuy.slippageBps + perpSell.slippageBps;
          const exitSlippageBps = spotSell.slippageBps + perpBuy.slippageBps;
          const roundTripSlippageBps = entrySlippageBps + exitSlippageBps;

          const { netCarryAprPct, breakevenHours, breakevenDays } = computeNetCarryApr({
            fundingAprPct: pair.fundingAprPct,
            basisBps: pair.basisBps,
            roundTripFeesBps: pair.roundTripFeeBps,
            roundTripSlippageBps,
            holdDays,
          });

          return {
            ...pair,
            netCarryAprPct,
            breakevenHours,
            breakevenDays,
            entrySlippageBps,
            exitSlippageBps,
            roundTripSlippageBps,
            l2EntryFilled: spotBuy.fullyFilled && perpSell.fullyFilled,
            l2ExitFilled: spotSell.fullyFilled && perpBuy.fullyFilled,
          };
        }),
      );
      enriched.push(...batchResults);
    }

    candidates = enriched.filter((p) => {
      if (!hasMaxSlippage) return true;
      return Boolean(p.l2EntryFilled) && (p.entrySlippageBps ?? Infinity) <= maxSlippageBps;
    });
  }

  const filtered = candidates.filter((p) => p.netCarryAprPct >= minNetApr);

  const cmp: Record<SortKey, (a: ScanPairRow, b: ScanPairRow) => number> = {
    'net-apr': (a, b) => b.netCarryAprPct - a.netCarryAprPct,
    apr: (a, b) => b.fundingAprPct - a.fundingAprPct,
    basis: (a, b) => b.basisBps - a.basisBps,
    vol: (a, b) => b.spotDayVolumeUsd - a.spotDayVolumeUsd,
  };
  filtered.sort(cmp[sortBy]);
  const rows = filtered.slice(0, limit);

  const payload = {
    network: networkLabel(testnet),
    execution,
    holdDays,
    ...(useL2 ? { notionalUsd } : {}),
    ...(hasMaxSlippage ? { maxSlippageBps } : {}),
    ...(flags['min-net-apr'] !== undefined ? { minNetApr } : {}),
    matchedPairs: allPairs.length,
    returned: rows.length,
    pairs: rows,
  };

  let exportedFormat: 'csv' | 'json' | null = null;
  if (outPath) {
    exportedFormat = exportToFile(outPath, payload, rows, SCAN_CSV_COLUMNS);
  }

  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const l2Tag = useL2 ? `, L2 ${fmtUsd(notionalUsd)}` : '';
  console.log(
    `Hyperliquid spot-perp arbitrage scan (${networkLabel(testnet)}, ${execution} fees, ${holdDays}d hold${l2Tag}, ${allPairs.length} matched pairs)`,
  );
  if (rows.length === 0) {
    console.log('No matched spot-perp pairs met the current filters.');
  } else {
    const columns = [
      { header: 'COIN', value: (r: ScanPairRow) => r.coin },
      { header: 'SPOT', value: (r: ScanPairRow) => r.spotPair },
      { header: 'SPOT MID', align: 'right' as const, value: (r: ScanPairRow) => fmtPrice(r.spotMid) },
      { header: 'PERP MARK', align: 'right' as const, value: (r: ScanPairRow) => fmtPrice(r.perpMark) },
      { header: 'BASIS', align: 'right' as const, value: (r: ScanPairRow) => `${fmtSigned(r.basisBps, 1)} bps` },
      { header: 'FUND APR', align: 'right' as const, value: (r: ScanPairRow) => fmtSigned(r.fundingAprPct, 2, '%') },
      ...(useL2
        ? [
            {
              header: 'RT SLIP',
              align: 'right' as const,
              value: (r: ScanPairRow) =>
                r.roundTripSlippageBps !== undefined ? `${r.roundTripSlippageBps.toFixed(1)} bps` : 'n/a',
            },
          ]
        : []),
      { header: 'NET APR', align: 'right' as const, value: (r: ScanPairRow) => fmtSigned(r.netCarryAprPct, 2, '%') },
      {
        header: 'BE HRS',
        align: 'right' as const,
        value: (r: ScanPairRow) => (r.breakevenHours === null ? 'n/a' : `${r.breakevenHours.toFixed(1)}h`),
      },
      { header: 'SPOT 24H', align: 'right' as const, value: (r: ScanPairRow) => fmtUsd(r.spotDayVolumeUsd) },
    ];
    console.log(renderTable(rows, columns));
  }

  if (outPath && exportedFormat) {
    console.log(`Exported ${rows.length} rows to ${outPath} (${exportedFormat.toUpperCase()}).`);
  }
}
