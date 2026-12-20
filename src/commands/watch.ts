import { createRestClient, createWebsocketClient, networkLabel } from '../client.js';
import { getNumberFlag, getStringFlag, hasFlag } from '../args.js';
import { fmtPrice, fmtSigned } from '../format.js';
import { DEFAULT_FEES, matchSpotPerpPairs, type MatchedSpotPerpPair } from '../markets.js';

interface WsBookLevel {
  px: string;
  sz: string;
}

interface WsEnvelope {
  channel?: string;
  data?: {
    coin?: string;
    mids?: Record<string, string>;
    levels?: [WsBookLevel[], WsBookLevel[]];
  };
}

export async function runWatch(flags: Record<string, string | boolean>): Promise<void> {
  const testnet = hasFlag(flags, 'testnet');
  const json = hasFlag(flags, 'json');
  const coinsArg = getStringFlag(flags, 'coins');
  const minBasisBps = getNumberFlag(flags, 'min-basis-bps', -10_000);
  const minApr = getNumberFlag(flags, 'min-apr', -10_000);
  const durationSec = Math.max(0, getNumberFlag(flags, 'duration', 30));
  const maxEvents = Math.max(0, Math.floor(getNumberFlag(flags, 'max-events', 0)));

  const rest = createRestClient(testnet);
  const [perpData, spotData] = await Promise.all([
    rest.getPerpAssetContexts(),
    rest.getSpotAssetContexts(),
  ]);
  const allPairs = matchSpotPerpPairs(perpData, spotData, {
    holdDays: 30,
    fees: DEFAULT_FEES.taker,
  });

  const requested = coinsArg
    ? new Set(
        coinsArg
          .split(',')
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean),
      )
    : null;

  const watched: MatchedSpotPerpPair[] = requested
    ? allPairs.filter((p) => requested.has(p.coin))
    : allPairs.sort((a, b) => b.spotDayVolumeUsd - a.spotDayVolumeUsd).slice(0, 4);

  if (watched.length === 0) {
    throw new Error(`No matched spot-perp pairs selected to watch on ${networkLabel(testnet)}.`);
  }

  if (!json) {
    console.log(
      `Watching live spot-perp basis on ${networkLabel(testnet)}: ${watched.map((p) => p.coin).join(', ')}`,
    );
    console.log('COIN    SPOT MID    PERP MID    BASIS       FUND APR    SIGNAL');
    console.log('------  ----------  ----------  ----------  ----------  ----------');
  }

  const ws = createWebsocketClient(testnet);
  let eventsEmitted = 0;
  const spotMids = new Map<string, number>();
  const perpMids = new Map<string, number>();
  const lastBasis = new Map<string, number>();

  const pairBySpot = new Map<string, MatchedSpotPerpPair>();
  const pairByPerp = new Map<string, MatchedSpotPerpPair>();
  for (const p of watched) {
    pairBySpot.set(p.spotPair, p);
    pairByPerp.set(p.coin, p);
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const shutdown = (err?: Error): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      ws.closeAll();
      if (err) reject(err);
      else resolve();
    };

    const emitIfReady = (pair: MatchedSpotPerpPair): boolean => {
      const spotPx = spotMids.get(pair.coin);
      const perpPx = perpMids.get(pair.coin);
      if (!(spotPx && spotPx > 0) || !(perpPx && perpPx > 0)) return false;

      const basisBps = ((perpPx - spotPx) / spotPx) * 10_000;
      const prev = lastBasis.get(pair.coin);
      if (prev !== undefined && Math.abs(basisBps - prev) < 0.05) return false;
      lastBasis.set(pair.coin, basisBps);

      const alert = basisBps >= minBasisBps && pair.fundingAprPct >= minApr;
      const event = {
        coin: pair.coin,
        spotPair: pair.spotPair,
        spotMid: Number(spotPx.toFixed(6)),
        perpMid: Number(perpPx.toFixed(6)),
        basisBps: Number(basisBps.toFixed(2)),
        fundingAprPct: Number(pair.fundingAprPct.toFixed(2)),
        signal: alert ? 'TRIGGER' : 'WATCH',
      };

      if (json) {
        console.log(JSON.stringify(event));
      } else {
        console.log(
          `${pair.coin.padEnd(6)}  ${fmtPrice(spotPx).padStart(10)}  ${fmtPrice(perpPx).padStart(10)}  ${(fmtSigned(basisBps, 2) + ' bps').padStart(10)}  ${fmtSigned(pair.fundingAprPct, 2, '%').padStart(10)}  ${event.signal}`,
        );
      }

      eventsEmitted += 1;
      if (maxEvents > 0 && eventsEmitted >= maxEvents) {
        process.off('SIGINT', onSigint);
        shutdown();
        return true;
      }
      return false;
    };

    const onSigint = (): void => shutdown();
    process.once('SIGINT', onSigint);

    if (durationSec > 0) {
      timer = setTimeout(() => {
        process.off('SIGINT', onSigint);
        shutdown();
      }, durationSec * 1000);
    }

    ws.on('exception', (err) => {
      process.off('SIGINT', onSigint);
      shutdown(err instanceof Error ? err : new Error(String(err)));
    });

    ws.on('message', (raw: unknown) => {
      if (settled) return;
      const msg = raw as WsEnvelope;

      if (msg.channel === 'l2Book' && msg.data?.coin && Array.isArray(msg.data.levels)) {
        const bestBid = Number(msg.data.levels[0]?.[0]?.px ?? 0);
        const bestAsk = Number(msg.data.levels[1]?.[0]?.px ?? 0);
        if (!(bestBid > 0) || !(bestAsk > 0)) return;
        const mid = (bestBid + bestAsk) / 2;

        const spotPair = pairBySpot.get(msg.data.coin);
        if (spotPair) {
          spotMids.set(spotPair.coin, mid);
          emitIfReady(spotPair);
          return;
        }
        const perpPair = pairByPerp.get(msg.data.coin);
        if (perpPair) {
          perpMids.set(perpPair.coin, mid);
          emitIfReady(perpPair);
          return;
        }
      }

      if (msg.channel === 'allMids' && msg.data?.mids) {
        const mids = msg.data.mids;
        for (const pair of watched) {
          const spotPx = Number(mids[pair.spotPair]);
          const perpPx = Number(mids[pair.coin]);
          if (spotPx > 0) spotMids.set(pair.coin, spotPx);
          if (perpPx > 0) perpMids.set(pair.coin, perpPx);
          if (emitIfReady(pair)) return;
        }
      }
    });

    const subs = watched.flatMap((pair) => [
      { type: 'l2Book' as const, coin: pair.spotPair },
      { type: 'l2Book' as const, coin: pair.coin },
    ]);

    ws.subscribe(subs).catch((err: unknown) => {
      process.off('SIGINT', onSigint);
      shutdown(err instanceof Error ? err : new Error(String(err)));
    });
  });
}
