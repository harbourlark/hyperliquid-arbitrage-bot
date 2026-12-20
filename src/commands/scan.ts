import { createRestClient, networkLabel } from '../client.js';
import { getNumberFlag, getStringFlag, hasFlag } from '../args.js';
import { fmtPrice, fmtSigned, fmtUsd, renderTable } from '../format.js';
import {
  DEFAULT_FEES,
  matchSpotPerpPairs,
  type ExecutionMode,
  type MatchedSpotPerpPair,
} from '../markets.js';

type SortKey = 'apr' | 'net-apr' | 'basis' | 'vol';

export async function runScan(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = hasFlag(flags, 'testnet');
  const json = hasFlag(flags, 'json');
  const minApr = getNumberFlag(flags, 'min-apr', -1000);
  const minSpotVol = getNumberFlag(flags, 'min-spot-vol', 0);
  const holdDays = Math.max(1, getNumberFlag(flags, 'hold-days', 30));
  const limit = Math.max(1, Math.floor(getNumberFlag(flags, 'limit', 15)));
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
  const filtered = allPairs.filter(
    (p) => p.fundingAprPct >= minApr && p.spotDayVolumeUsd >= minSpotVol,
  );

  const cmp: Record<SortKey, (a: MatchedSpotPerpPair, b: MatchedSpotPerpPair) => number> = {
    'net-apr': (a, b) => b.netCarryAprPct - a.netCarryAprPct,
    apr: (a, b) => b.fundingAprPct - a.fundingAprPct,
    basis: (a, b) => b.basisBps - a.basisBps,
    vol: (a, b) => b.spotDayVolumeUsd - a.spotDayVolumeUsd,
  };
  filtered.sort(cmp[sortBy]);
  const rows = filtered.slice(0, limit);

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          execution,
          holdDays,
          matchedPairs: allPairs.length,
          returned: rows.length,
          pairs: rows,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    `Hyperliquid spot-perp arbitrage scan (${networkLabel(testnet)}, ${execution} fees, ${holdDays}d hold, ${allPairs.length} matched pairs)`,
  );
  if (rows.length === 0) {
    console.log('No matched spot-perp pairs met the current filters.');
    return;
  }

  const table = renderTable(rows, [
    { header: 'COIN', value: (r) => r.coin },
    { header: 'SPOT', value: (r) => r.spotPair },
    { header: 'SPOT MID', align: 'right', value: (r) => fmtPrice(r.spotMid) },
    { header: 'PERP MARK', align: 'right', value: (r) => fmtPrice(r.perpMark) },
    { header: 'BASIS', align: 'right', value: (r) => `${fmtSigned(r.basisBps, 1)} bps` },
    { header: 'FUND APR', align: 'right', value: (r) => fmtSigned(r.fundingAprPct, 2, '%') },
    { header: 'NET APR', align: 'right', value: (r) => fmtSigned(r.netCarryAprPct, 2, '%') },
    {
      header: 'BREAKEVEN',
      align: 'right',
      value: (r) => (r.breakevenDays === null ? 'n/a' : `${r.breakevenDays.toFixed(1)}d`),
    },
    { header: 'SPOT 24H', align: 'right', value: (r) => fmtUsd(r.spotDayVolumeUsd) },
  ]);
  console.log(table);
}
