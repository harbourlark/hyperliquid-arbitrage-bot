import type {
  OrderBookLevel,
  OrderBookResponse,
  PerpMetaAndAssetContexts,
  SpotMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';

export type ExecutionMode = 'taker' | 'maker';

export interface FeeSchedule {
  spotFeeBps: number;
  perpFeeBps: number;
}

export const DEFAULT_FEES: Record<ExecutionMode, FeeSchedule> = {
  // Hyperliquid base tier defaults: 7.0 bps spot taker / 4.5 bps perp taker; 4.0 bps spot maker / 1.5 bps perp maker.
  taker: { spotFeeBps: 7.0, perpFeeBps: 4.5 },
  maker: { spotFeeBps: 4.0, perpFeeBps: 1.5 },
};

export interface MatchedSpotPerpPair {
  coin: string;
  perpIndex: number;
  perpSzDecimals: number;
  spotPair: string;
  spotIndex: number;
  spotAssetId: number;
  spotBaseToken: string;
  spotSzDecimals: number;
  commonSzDecimals: number;
  spotMid: number;
  perpMark: number;
  perpOracle: number;
  basisBps: number;
  hourlyFunding: number;
  hourlyFundingBps: number;
  fundingAprPct: number;
  roundTripFeeBps: number;
  netCarryAprPct: number;
  breakevenHours: number | null;
  breakevenDays: number | null;
  spotDayVolumeUsd: number;
  perpDayVolumeUsd: number;
  openInterestUsd: number;
}

export function roundTripFeeBps(fees: FeeSchedule): number {
  // Entry (buy spot + short perp) + Exit (sell spot + buy perp)
  return 2 * (fees.spotFeeBps + fees.perpFeeBps);
}

/**
 * Resolve execution mode flags, rejecting conflicting --dry-run and --live flags.
 */
export function resolveLiveMode(params: { dryRun: boolean; live: boolean }): boolean {
  if (params.dryRun && params.live) {
    throw new Error('Cannot combine --dry-run and --live. Choose one execution mode.');
  }
  return params.live;
}

/**
 * Compute annualised net carry APR and break-even hold time after amortising
 * round-trip entry+exit fees, optional round-trip L2 slippage, and entry basis
 * across `holdDays`.
 */
export function computeNetCarryApr(params: {
  fundingAprPct: number;
  basisBps: number;
  roundTripFeesBps: number;
  roundTripSlippageBps?: number;
  holdDays: number;
}): { netCarryAprPct: number; breakevenHours: number | null; breakevenDays: number | null } {
  const { fundingAprPct, basisBps, roundTripFeesBps, holdDays } = params;
  const roundTripSlippageBps = Math.max(0, params.roundTripSlippageBps ?? 0);
  const safeHoldDays = Math.max(1, holdDays);
  const totalRoundTripCostBps = roundTripFeesBps + roundTripSlippageBps;

  // Entry basis > 0 means perp trades at a premium to spot, which favours short perp + long spot if it converges.
  const annualisedCostDragPct = (totalRoundTripCostBps / 100) * (365 / safeHoldDays);
  const annualisedBasisContributionPct = (basisBps / 100) * (365 / safeHoldDays);
  const netCarryAprPct = fundingAprPct + annualisedBasisContributionPct - annualisedCostDragPct;

  const hourlyFundingBps = (fundingAprPct * 100) / (365 * 24);
  const netCostToRecoverBps = Math.max(0, totalRoundTripCostBps - Math.max(0, basisBps));
  const breakevenHours = hourlyFundingBps > 0 ? netCostToRecoverBps / hourlyFundingBps : null;
  const breakevenDays = breakevenHours !== null ? breakevenHours / 24 : null;

  return { netCarryAprPct, breakevenHours, breakevenDays };
}

export interface L2CarryProjection {
  entrySlippageBps: number;
  exitSlippageBps: number;
  roundTripSlippageBps: number;
  roundTripFeeBps: number;
  totalRoundTripCostBps: number;
  grossCarryUsd: number;
  roundTripFeeUsd: number;
  entrySlippageUsd: number;
  exitSlippageUsd: number;
  roundTripSlippageUsd: number;
  netCarryUsd: number;
  netAprPct: number;
  breakevenHours: number | null;
  breakevenDays: number | null;
}

/**
 * Compute dollar carry, net annualised APR, and break-even hours using live
 * spot + perp entry and exit L2 slippage plus round-trip fees.
 */
export function computeL2CarryProjection(params: {
  notionalUsd: number;
  fundingAprPct: number;
  roundTripFeesBps: number;
  entrySlippageBps: number;
  exitSlippageBps: number;
  holdDays: number;
}): L2CarryProjection {
  const safeHoldDays = Math.max(1, params.holdDays);
  const entrySlippageBps = Math.max(0, params.entrySlippageBps);
  const exitSlippageBps = Math.max(0, params.exitSlippageBps);
  const roundTripSlippageBps = entrySlippageBps + exitSlippageBps;
  const totalRoundTripCostBps = params.roundTripFeesBps + roundTripSlippageBps;

  const grossCarryUsd = (params.notionalUsd * (params.fundingAprPct / 100) * safeHoldDays) / 365;
  const roundTripFeeUsd = (params.notionalUsd * params.roundTripFeesBps) / 10_000;
  const entrySlippageUsd = (params.notionalUsd * entrySlippageBps) / 10_000;
  const exitSlippageUsd = (params.notionalUsd * exitSlippageBps) / 10_000;
  const roundTripSlippageUsd = entrySlippageUsd + exitSlippageUsd;
  const netCarryUsd = grossCarryUsd - roundTripFeeUsd - roundTripSlippageUsd;
  const netAprPct =
    params.notionalUsd > 0 ? (netCarryUsd / params.notionalUsd) * (365 / safeHoldDays) * 100 : 0;

  const hourlyFundingBps = (params.fundingAprPct * 100) / (365 * 24);
  const breakevenHours = hourlyFundingBps > 0 ? totalRoundTripCostBps / hourlyFundingBps : null;
  const breakevenDays = breakevenHours !== null ? breakevenHours / 24 : null;

  return {
    entrySlippageBps,
    exitSlippageBps,
    roundTripSlippageBps,
    roundTripFeeBps: params.roundTripFeesBps,
    totalRoundTripCostBps,
    grossCarryUsd,
    roundTripFeeUsd,
    entrySlippageUsd,
    exitSlippageUsd,
    roundTripSlippageUsd,
    netCarryUsd,
    netAprPct,
    breakevenHours,
    breakevenDays,
  };
}

/**
 * Match every Hyperliquid USDC spot pair to its corresponding perpetual contract,
 * normalising U-prefixed bridge tokens (UBTC -> BTC, UETH -> ETH, USOL -> SOL, etc.)
 * and verifying price parity to avoid unrelated ticker collisions.
 */
export function matchSpotPerpPairs(
  perpData: PerpMetaAndAssetContexts,
  spotData: SpotMetaAndAssetContexts,
  options: { holdDays: number; fees: FeeSchedule },
): MatchedSpotPerpPair[] {
  const [perpMeta, perpCtxs] = perpData;
  const [spotMeta, spotCtxs] = spotData;

  const perpByName = new Map<string, { index: number; szDecimals: number }>();
  perpMeta.universe.forEach((u, index) => {
    perpByName.set(u.name.toUpperCase(), { index, szDecimals: u.szDecimals });
  });

  const tokenByIndex = new Map(spotMeta.tokens.map((t) => [t.index, t]));
  const spotCtxByCoin = new Map(spotCtxs.map((ctx) => [ctx.coin, ctx]));
  const rtFeeBps = roundTripFeeBps(options.fees);

  const byPerpCoin = new Map<string, MatchedSpotPerpPair>();

  for (const pair of spotMeta.universe) {
    const baseTokenIdx = pair.tokens[0];
    const quoteTokenIdx = pair.tokens[1];
    if (baseTokenIdx === undefined || quoteTokenIdx === undefined) continue;

    const base = tokenByIndex.get(baseTokenIdx);
    const quote = tokenByIndex.get(quoteTokenIdx);
    if (!base || !quote || quote.name.toUpperCase() !== 'USDC') continue;

    const rawBase = base.name.toUpperCase();
    let perpName = rawBase;
    if (!perpByName.has(perpName) && rawBase.startsWith('U') && rawBase.length > 1) {
      const stripped = rawBase.slice(1);
      if (perpByName.has(stripped)) {
        perpName = stripped;
      }
    }
    const perpInfo = perpByName.get(perpName);
    if (!perpInfo) continue;

    const perpCtx = perpCtxs[perpInfo.index];
    const spotCtx = spotCtxByCoin.get(pair.name);
    if (!perpCtx || !spotCtx) continue;

    const spotMid = Number(spotCtx.midPx ?? spotCtx.markPx ?? 0);
    const perpMark = Number(perpCtx.markPx ?? 0);
    const perpOracle = Number(perpCtx.oraclePx ?? perpMark);
    if (!(spotMid > 0) || !(perpMark > 0)) continue;

    // Guard against unrelated spot tokens sharing a ticker with a perp contract.
    const ratio = spotMid / perpMark;
    if (ratio < 0.5 || ratio > 2.0) continue;

    const basisBps = ((perpMark - spotMid) / spotMid) * 10_000;
    const hourlyFunding = Number(perpCtx.funding ?? 0);
    const hourlyFundingBps = hourlyFunding * 10_000;
    const fundingAprPct = hourlyFunding * 24 * 365 * 100;
    const spotDayVolumeUsd = Number(spotCtx.dayNtlVlm ?? 0);
    const perpDayVolumeUsd = Number(perpCtx.dayNtlVlm ?? 0);
    const openInterestUsd = Number(perpCtx.openInterest ?? 0) * perpMark;

    const { netCarryAprPct, breakevenHours, breakevenDays } = computeNetCarryApr({
      fundingAprPct,
      basisBps,
      roundTripFeesBps: rtFeeBps,
      holdDays: options.holdDays,
    });

    const candidate: MatchedSpotPerpPair = {
      coin: perpName,
      perpIndex: perpInfo.index,
      perpSzDecimals: perpInfo.szDecimals,
      spotPair: pair.name,
      spotIndex: pair.index,
      spotAssetId: 10_000 + pair.index,
      spotBaseToken: base.name,
      spotSzDecimals: base.szDecimals,
      commonSzDecimals: Math.min(base.szDecimals, perpInfo.szDecimals),
      spotMid,
      perpMark,
      perpOracle,
      basisBps,
      hourlyFunding,
      hourlyFundingBps,
      fundingAprPct,
      roundTripFeeBps: rtFeeBps,
      netCarryAprPct,
      breakevenHours,
      breakevenDays,
      spotDayVolumeUsd,
      perpDayVolumeUsd,
      openInterestUsd,
    };

    const existing = byPerpCoin.get(perpName);
    if (!existing || candidate.spotDayVolumeUsd > existing.spotDayVolumeUsd) {
      byPerpCoin.set(perpName, candidate);
    }
  }

  return Array.from(byPerpCoin.values());
}

export interface BookWalkResult {
  filledUsd: number;
  filledBase: number;
  vwap: number;
  topPrice: number;
  worstPrice: number;
  slippageBps: number;
  levelsUsed: number;
  fullyFilled: boolean;
}

/**
 * Walk one side of an L2 order book (`asks` for a buy, `bids` for a sell)
 * to calculate executable VWAP and slippage for a target USD notional.
 */
export function walkOrderBookUsd(
  levels: readonly OrderBookLevel[],
  targetUsd: number,
  side: 'buy' | 'sell',
): BookWalkResult {
  if (levels.length === 0 || targetUsd <= 0) {
    return {
      filledUsd: 0,
      filledBase: 0,
      vwap: 0,
      topPrice: 0,
      worstPrice: 0,
      slippageBps: 0,
      levelsUsed: 0,
      fullyFilled: false,
    };
  }

  const topPrice = Number(levels[0]?.px ?? 0);
  let remainingUsd = targetUsd;
  let filledUsd = 0;
  let filledBase = 0;
  let worstPrice = topPrice;
  let levelsUsed = 0;

  for (const lvl of levels) {
    if (remainingUsd <= 1e-9) break;
    const px = Number(lvl.px);
    const sz = Number(lvl.sz);
    if (!(px > 0) || !(sz > 0)) continue;

    const lvlUsd = px * sz;
    const takeUsd = Math.min(remainingUsd, lvlUsd);
    const takeBase = takeUsd / px;

    filledUsd += takeUsd;
    filledBase += takeBase;
    remainingUsd -= takeUsd;
    worstPrice = px;
    levelsUsed += 1;
  }

  const vwap = filledBase > 0 ? filledUsd / filledBase : 0;
  const slippageBps =
    topPrice > 0 && vwap > 0
      ? side === 'buy'
        ? ((vwap - topPrice) / topPrice) * 10_000
        : ((topPrice - vwap) / topPrice) * 10_000
      : 0;

  return {
    filledUsd,
    filledBase,
    vwap,
    topPrice,
    worstPrice,
    slippageBps: Math.max(0, slippageBps),
    levelsUsed,
    fullyFilled: remainingUsd <= 1e-6,
  };
}

export function extractBookSides(book: OrderBookResponse | null): {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
} {
  if (!book || !Array.isArray(book.levels)) return { bids: [], asks: [] };
  return {
    bids: book.levels[0] ?? [],
    asks: book.levels[1] ?? [],
  };
}

/** Round base order size down to the shared lot precision so spot and perp legs match exactly. */
export function roundSizeDown(size: number, decimals: number): string {
  const factor = 10 ** Math.max(0, decimals);
  const rounded = Math.floor(size * factor + 1e-12) / factor;
  return rounded.toFixed(Math.max(0, decimals));
}

/** Format a Hyperliquid limit price with up to 5 significant figures and <= 6 decimals. */
export function formatLimitPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '0';
  const sig = Number(price.toPrecision(5));
  return Number(sig.toFixed(6)).toString();
}

export interface GuardCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ExecutionGuardsInput {
  notionalUsd: number;
  maxNotionalUsd: number;
  fundingAprPct: number;
  minAprPct: number;
  netCarryAprPct?: number;
  minNetAprPct?: number;
  combinedSlippageBps: number;
  maxSlippageBps: number;
  spotFilled: boolean;
  perpFilled: boolean;
  side: 'entry' | 'unwind';
  live: boolean;
  hasPrivateKey: boolean;
}

export function evaluateExecutionGuards(input: ExecutionGuardsInput): GuardCheck[] {
  const checks: GuardCheck[] = [
    {
      name: 'max-notional',
      passed: input.notionalUsd > 0 && input.notionalUsd <= input.maxNotionalUsd,
      detail: `requested $${input.notionalUsd.toFixed(2)} <= cap $${input.maxNotionalUsd.toFixed(2)}`,
    },
    {
      name: 'book-liquidity',
      passed: input.spotFilled && input.perpFilled,
      detail:
        input.spotFilled && input.perpFilled
          ? 'both spot and perp L2 books cover target notional'
          : `insufficient L2 depth (spot=${input.spotFilled}, perp=${input.perpFilled})`,
    },
    {
      name: 'max-slippage',
      passed: input.combinedSlippageBps <= input.maxSlippageBps,
      detail: `combined slippage ${input.combinedSlippageBps.toFixed(2)} bps <= cap ${input.maxSlippageBps.toFixed(2)} bps`,
    },
  ];

  if (input.side === 'entry') {
    checks.push({
      name: 'min-funding-apr',
      passed: input.fundingAprPct >= input.minAprPct,
      detail: `funding APR ${input.fundingAprPct.toFixed(2)}% >= floor ${input.minAprPct.toFixed(2)}%`,
    });
    if (
      input.minNetAprPct !== undefined &&
      Number.isFinite(input.minNetAprPct) &&
      input.netCarryAprPct !== undefined
    ) {
      checks.push({
        name: 'min-net-apr',
        passed: input.netCarryAprPct >= input.minNetAprPct,
        detail: `net carry APR ${input.netCarryAprPct.toFixed(2)}% >= floor ${input.minNetAprPct.toFixed(2)}%`,
      });
    }
  }

  if (input.live) {
    checks.push({
      name: 'live-credentials',
      passed: input.hasPrivateKey,
      detail: input.hasPrivateKey
        ? 'HYPERLIQUID_PRIVATE_KEY present'
        : 'HYPERLIQUID_PRIVATE_KEY is required when --live is set',
    });
  }

  return checks;
}
