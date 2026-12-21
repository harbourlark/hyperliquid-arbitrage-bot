import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_FEES,
  computeL2CarryProjection,
  computeNetCarryApr,
  evaluateExecutionGuards,
  formatLimitPrice,
  resolveLiveMode,
  roundSizeDown,
  roundTripFeeBps,
  walkOrderBookUsd,
} from '../src/markets.js';
import { escapeCsvCell, exportToFile, formatCsv } from '../src/export.js';

describe('hyperliquid-arbitrage-bot core maths', () => {
  it('computes round-trip fee drag, net carry APR, and break-even hours', () => {
    const rt = roundTripFeeBps(DEFAULT_FEES.taker);
    assert.equal(rt, 23); // 2 * (7.0 + 4.5) bps

    const { netCarryAprPct, breakevenHours, breakevenDays } = computeNetCarryApr({
      fundingAprPct: 24,
      basisBps: 5,
      roundTripFeesBps: rt,
      holdDays: 30,
    });
    assert.ok(netCarryAprPct > 20 && netCarryAprPct < 24);
    assert.ok(breakevenDays !== null && breakevenDays > 2 && breakevenDays < 4);
    assert.ok(breakevenHours !== null && Math.abs(breakevenHours - breakevenDays * 24) < 1e-9);
  });

  it('includes round-trip L2 slippage in net carry APR and break-even hours', () => {
    const base = computeNetCarryApr({
      fundingAprPct: 20,
      basisBps: 0,
      roundTripFeesBps: 23,
      holdDays: 7,
    });
    const withSlip = computeNetCarryApr({
      fundingAprPct: 20,
      basisBps: 0,
      roundTripFeesBps: 23,
      roundTripSlippageBps: 10,
      holdDays: 7,
    });
    assert.ok(withSlip.netCarryAprPct < base.netCarryAprPct);
    assert.ok(withSlip.breakevenHours !== null && base.breakevenHours !== null);
    assert.ok(withSlip.breakevenHours > base.breakevenHours);
  });

  it('computes full L2 carry projection over configurable hold days', () => {
    const proj = computeL2CarryProjection({
      notionalUsd: 10_000,
      fundingAprPct: 36.5, // 10 bps/day = 0.41667 bps/hr
      roundTripFeesBps: 23,
      entrySlippageBps: 3.5,
      exitSlippageBps: 3.5,
      holdDays: 7,
    });
    assert.equal(proj.roundTripSlippageBps, 7);
    assert.equal(proj.totalRoundTripCostBps, 30);
    assert.ok(Math.abs(proj.grossCarryUsd - 70) < 1e-6);
    assert.ok(Math.abs(proj.roundTripFeeUsd - 23) < 1e-6);
    assert.ok(Math.abs(proj.roundTripSlippageUsd - 7) < 1e-6);
    assert.ok(Math.abs(proj.netCarryUsd - 40) < 1e-6);
    assert.ok(proj.breakevenHours !== null && Math.abs(proj.breakevenHours - 72) < 1e-6);
    assert.ok(proj.breakevenDays !== null && Math.abs(proj.breakevenDays - 3) < 1e-6);
    assert.ok(proj.netAprPct > 20 && proj.netAprPct < 21);
  });

  it('returns null break-even hours when funding is zero or negative', () => {
    const proj = computeL2CarryProjection({
      notionalUsd: 5000,
      fundingAprPct: -5,
      roundTripFeesBps: 23,
      entrySlippageBps: 2,
      exitSlippageBps: 2,
      holdDays: 7,
    });
    assert.equal(proj.breakevenHours, null);
    assert.equal(proj.breakevenDays, null);
    assert.ok(proj.netCarryUsd < 0);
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

  it('resolves --dry-run and --live flags and rejects combining both', () => {
    assert.equal(resolveLiveMode({ dryRun: false, live: false }), false);
    assert.equal(resolveLiveMode({ dryRun: true, live: false }), false);
    assert.equal(resolveLiveMode({ dryRun: false, live: true }), true);
    assert.throws(
      () => resolveLiveMode({ dryRun: true, live: true }),
      /Cannot combine --dry-run and --live/,
    );
  });

  it('blocks live execution when safety guards fail including min-net-apr', () => {
    const guards = evaluateExecutionGuards({
      notionalUsd: 2500,
      maxNotionalUsd: 1000,
      fundingAprPct: 2.1,
      minAprPct: 5,
      netCarryAprPct: -1.5,
      minNetAprPct: 3,
      combinedSlippageBps: 40,
      maxSlippageBps: 25,
      spotFilled: true,
      perpFilled: false,
      side: 'entry',
      live: true,
      hasPrivateKey: false,
    });
    assert.equal(guards.length, 6);
    assert.equal(guards.every((g) => !g.passed), true);
    assert.ok(guards.some((g) => g.name === 'min-net-apr' && !g.passed));
  });

  it('passes all guards on a valid dry-run entry with min-net-apr', () => {
    const guards = evaluateExecutionGuards({
      notionalUsd: 500,
      maxNotionalUsd: 1000,
      fundingAprPct: 10.95,
      minAprPct: 5,
      netCarryAprPct: 8.2,
      minNetAprPct: 5,
      combinedSlippageBps: 4.2,
      maxSlippageBps: 25,
      spotFilled: true,
      perpFilled: true,
      side: 'entry',
      live: false,
      hasPrivateKey: false,
    });
    assert.equal(guards.length, 5);
    assert.equal(guards.every((g) => g.passed), true);
  });
});

describe('JSON and CSV export helpers', () => {
  it('escapes CSV cells containing commas, quotes, or newlines', () => {
    assert.equal(escapeCsvCell('HYPE'), 'HYPE');
    assert.equal(escapeCsvCell('a,b'), '"a,b"');
    assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
    assert.equal(escapeCsvCell(null), '');
  });

  it('formats CSV and writes both JSON and CSV files to disk', () => {
    const rows = [
      { coin: 'HYPE', netApr: 12.5, beHours: 48.2 },
      { coin: 'PURR', netApr: -1.2, beHours: null },
    ];
    const cols = [
      { header: 'coin', value: (r: (typeof rows)[number]) => r.coin },
      { header: 'net_apr', value: (r: (typeof rows)[number]) => r.netApr },
      { header: 'be_hours', value: (r: (typeof rows)[number]) => r.beHours },
    ];
    const csv = formatCsv(rows, cols);
    assert.equal(csv, 'coin,net_apr,be_hours\nHYPE,12.5,48.2\nPURR,-1.2,\n');

    const dir = mkdtempSync(join(tmpdir(), 'hl-arb-export-'));
    try {
      const csvPath = join(dir, 'nested', 'scan.csv');
      const jsonPath = join(dir, 'nested', 'scan.json');
      assert.equal(exportToFile(csvPath, { rows }, rows, cols), 'csv');
      assert.equal(exportToFile(jsonPath, { rows }, rows, cols), 'json');
      assert.equal(readFileSync(csvPath, 'utf8'), csv);
      assert.deepEqual(JSON.parse(readFileSync(jsonPath, 'utf8')), { rows });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
