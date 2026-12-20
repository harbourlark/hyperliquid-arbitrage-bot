import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FEES,
  computeNetCarryApr,
  evaluateExecutionGuards,
  formatLimitPrice,
  roundSizeDown,
  roundTripFeeBps,
  walkOrderBookUsd,
} from '../src/markets.js';

describe('hyperliquid-arbitrage-bot core maths', () => {
  it('computes round-trip fee drag and net carry APR', () => {
    const rt = roundTripFeeBps(DEFAULT_FEES.taker);
    assert.equal(rt, 23); // 2 * (7.0 + 4.5) bps

    const { netCarryAprPct, breakevenDays } = computeNetCarryApr({
      fundingAprPct: 24,
      basisBps: 5,
      roundTripFeesBps: rt,
      holdDays: 30,
    });
    assert.ok(netCarryAprPct > 20 && netCarryAprPct < 24);
    assert.ok(breakevenDays !== null && breakevenDays > 2 && breakevenDays < 4);
  });

  it('walks L2 order book levels for VWAP and slippage', () => {
    const asks = [
      { px: '100.0', sz: '10', n: 1 },
      { px: '100.5', sz: '10', n: 1 },
      { px: '101.0', sz: '50', n: 2 },
    ];
    const res = walkOrderBookUsd(asks, 1500, 'buy');
    assert.equal(res.fullyFilled, true);
    assert.equal(res.levelsUsed, 2);
    assert.ok(res.vwap > 100.1 && res.vwap < 100.25);
    assert.ok(res.slippageBps > 10 && res.slippageBps < 25);
  });

  it('rounds shared lot sizes down and formats limit prices', () => {
    assert.equal(roundSizeDown(7.5891, 2), '7.58');
    assert.equal(roundSizeDown(12.9, 0), '12');
    assert.equal(formatLimitPrice(66.28734), '66.287');
    assert.equal(formatLimitPrice(0.0728191), '0.072819');
  });

  it('blocks live execution when safety guards fail', () => {
    const guards = evaluateExecutionGuards({
      notionalUsd: 2500,
      maxNotionalUsd: 1000,
      fundingAprPct: 2.1,
      minAprPct: 5,
      combinedSlippageBps: 40,
      maxSlippageBps: 25,
      spotFilled: true,
      perpFilled: false,
      side: 'entry',
      live: true,
      hasPrivateKey: false,
    });
    assert.equal(guards.length, 5);
    assert.equal(guards.every((g) => !g.passed), true);
  });

  it('passes all guards on a valid dry-run entry', () => {
    const guards = evaluateExecutionGuards({
      notionalUsd: 500,
      maxNotionalUsd: 1000,
      fundingAprPct: 10.95,
      minAprPct: 5,
      combinedSlippageBps: 4.2,
      maxSlippageBps: 25,
      spotFilled: true,
      perpFilled: true,
      side: 'entry',
      live: false,
      hasPrivateKey: false,
    });
    assert.equal(guards.length, 4);
    assert.equal(guards.every((g) => g.passed), true);
  });
});
