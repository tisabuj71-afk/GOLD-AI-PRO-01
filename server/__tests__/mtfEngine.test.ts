import assert from 'node:assert/strict';
import type { Candle, FreshnessStatus, Timeframe } from '../../src/shared/types.ts';
import {
  evaluateDirectionalScenario,
  selectDirectionNeutralSignal,
} from '../directionalEngine.ts';
import { computeIndicators } from '../indicators.ts';
import {
  MTF_HIERARCHY,
  evaluateMtfHierarchy,
  toMultiTimeframeBiasList,
} from '../mtfEngine.ts';
import { analyzeSmcStructures } from '../smcEngine.ts';
import {
  getTimeframeSeconds,
  mergeTickIntoCandles,
  type SynchronizedTimeframeSnapshot,
} from '../twelveData.ts';

function buildBullishTrendCandles(
  tf: Timeframe,
  snapshotSec: number,
  count = 240,
  endOnForming = true,
): Candle[] {
  const stepSec = getTimeframeSeconds(tf);
  const currentBucket = Math.floor(snapshotSec / stepSec) * stepSec;
  const lastTime = endOnForming ? currentBucket : currentBucket - stepSec;
  const startTime = lastTime - (count - 1) * stepSec;

  const candles: Candle[] = [];
  let price = 2800;

  for (let i = 0; i < count; i++) {
    const time = startTime + i * stepSec;
    const prev = price;
    let delta: number;
    let wickPad = 0.6;

    if (i < count - 20) {
      const phase = i % 18;
      delta = phase < 12 ? 1.55 : -1.95;
    } else {
      const tailIdx = i - (count - 20);
      const tailDeltas = [
        1.9, 2.1, 2.3, 1.7,
        -1.4, -1.5, -1.6, -1.3, -1.1, -0.9, -0.7,
        1.3, 1.4, 1.2, 1.1,
        -1.0,
        2.5, 2.7,
        -0.5, 1.0,
      ];
      delta = tailDeltas[tailIdx] ?? 1.4;
      if (tailIdx === 16 || tailIdx === 17) wickPad = 0.2;
    }

    const open = Number(prev.toFixed(2));
    const close = Number((prev + delta).toFixed(2));
    const high = Number((Math.max(open, close) + wickPad).toFixed(2));
    const low = Number((Math.min(open, close) - wickPad).toFixed(2));
    candles.push({ time, open, high, low, close });
    price = close;
  }

  return candles;
}

function mirrorCandlesHorizontally(candles: Candle[], pivotSum = 6000): Candle[] {
  return candles.map((c) => ({
    time: c.time,
    open: Number((pivotSum - c.open).toFixed(2)),
    high: Number((pivotSum - c.low).toFixed(2)),
    low: Number((pivotSum - c.high).toFixed(2)),
    close: Number((pivotSum - c.close).toFixed(2)),
  }));
}

function buildSidewaysCandles(
  tf: Timeframe,
  snapshotSec: number,
  count = 240,
): Candle[] {
  const stepSec = getTimeframeSeconds(tf);
  const currentBucket = Math.floor(snapshotSec / stepSec) * stepSec;
  const startTime = currentBucket - (count - 1) * stepSec;

  const candles: Candle[] = [];
  const center = 3000;
  for (let i = 0; i < count; i++) {
    const time = startTime + i * stepSec;
    const wPrev = Math.sin((i - 1) * 0.45) * 4.2;
    const wCurr = Math.sin(i * 0.45) * 4.2;
    const open = Number((center + wPrev).toFixed(2));
    const close = Number((center + wCurr).toFixed(2));
    candles.push({
      time,
      open,
      high: Number((Math.max(open, close) + 1.1).toFixed(2)),
      low: Number((Math.min(open, close) - 1.1).toFixed(2)),
      close,
    });
  }
  return candles;
}

function buildSnapshotMap(
  snapshotTimestamp: number,
  directionByTf: Partial<Record<Timeframe, 'BULL' | 'BEAR' | 'SIDEWAYS' | 'MISSING'>>,
  freshnessByTf: Partial<Record<Timeframe, FreshnessStatus>> = {},
): Map<Timeframe, SynchronizedTimeframeSnapshot> {
  const snapshotSec = Math.floor(snapshotTimestamp / 1000);
  const map = new Map<Timeframe, SynchronizedTimeframeSnapshot>();

  for (const h of MTF_HIERARCHY) {
    const mode = directionByTf[h.timeframe] ?? 'BULL';
    const freshness = freshnessByTf[h.timeframe] ?? 'LIVE';
    if (mode === 'MISSING') {
      map.set(h.timeframe, {
        timeframe: h.timeframe,
        available: false,
        candles: [],
        freshness: 'UNAVAILABLE',
        fetchedAt: snapshotTimestamp,
        providerTimestamp: null,
        errorMessage: `${h.timeframe} feed unavailable`,
      });
      continue;
    }

    const bull = buildBullishTrendCandles(h.timeframe, snapshotSec);
    const candles =
      mode === 'BULL'
        ? bull
        : mode === 'BEAR'
          ? mirrorCandlesHorizontally(bull, 6000)
          : buildSidewaysCandles(h.timeframe, snapshotSec);

    map.set(h.timeframe, {
      timeframe: h.timeframe,
      available: true,
      candles,
      freshness,
      fetchedAt: snapshotTimestamp,
      providerTimestamp: candles[candles.length - 1].time * 1000,
    });
  }

  return map;
}

function runDecisionFromSnapshots(
  snapshotTimestamp: number,
  primaryTf: Timeframe,
  snapshots: Map<Timeframe, SynchronizedTimeframeSnapshot>,
) {
  const primaryCandles = snapshots.get(primaryTf)?.candles ?? [];
  const analyzedPrice =
    primaryCandles.length > 0 ? primaryCandles[primaryCandles.length - 1].close : 3000;
  const primaryFreshness = snapshots.get(primaryTf)?.freshness ?? 'UNAVAILABLE';

  const mtfReport = evaluateMtfHierarchy({
    symbol: 'XAUUSD',
    analyzedTimeframe: primaryTf,
    snapshotTimestamp,
    analyzedPrice,
    decimals: 2,
    snapshots,
  });

  const multiTimeframe = toMultiTimeframeBiasList(mtfReport);
  const ind = computeIndicators(primaryCandles);
  const smc = analyzeSmcStructures(primaryCandles, ind);

  const buy = evaluateDirectionalScenario({
    direction: 'BUY',
    candles: primaryCandles,
    indicators: ind,
    smc,
    multiTimeframe,
    primaryTimeframe: primaryTf,
    mtfReport,
    decimals: 2,
    dataFreshness: primaryFreshness,
  });

  const sell = evaluateDirectionalScenario({
    direction: 'SELL',
    candles: primaryCandles,
    indicators: ind,
    smc,
    multiTimeframe,
    primaryTimeframe: primaryTf,
    mtfReport,
    decimals: 2,
    dataFreshness: primaryFreshness,
  });

  const decision = selectDirectionNeutralSignal({
    buy,
    sell,
    multiTimeframe,
    mtfReport,
    indicators: ind,
    smc,
  });

  return { mtfReport, buy, sell, decision };
}

function runSuite() {
  console.log('Running GOLD AI PRO 7-Timeframe MTF Analysis Engine tests...');
  // Active mid-bucket timestamp: 2026-03-09T10:22:30Z (forming on M5..D1, mid-M1)
  const snapshotTimestamp = Date.parse('2026-03-09T10:22:30Z');

  // ---------------------------------------------------------------------------
  // 1. Strong Bullish Alignment (D1..M1 all bullish) -> BUY
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BULL',
      H4: 'BULL',
      H1: 'BULL',
      M30: 'BULL',
      M15: 'BULL',
      M5: 'BULL',
      M1: 'BULL',
    });
    const { mtfReport, buy, sell, decision } = runDecisionFromSnapshots(
      snapshotTimestamp,
      'M15',
      snaps,
    );
    assert.equal(mtfReport.higherTimeframeBias, 'BULLISH');
    assert.equal(mtfReport.lowerTimeframeDirection, 'BULLISH');
    assert.equal(mtfReport.overallDirectionalBias, 'BULLISH');
    assert.ok(mtfReport.alignmentScore >= 90, `Expected high alignmentScore, got ${mtfReport.alignmentScore}`);
    assert.equal(mtfReport.opposingTimeframes.length, 0);
    assert.ok(buy.confirmed, `Expected BUY confirmed, rejects: ${buy.rejectingFactors.join('; ')}`);
    assert.equal(sell.confirmed, false);
    assert.equal(decision.signal, 'BUY');
  }

  // ---------------------------------------------------------------------------
  // 2. Strong Bearish Alignment (exact mirror D1..M1 bearish) -> SELL
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BEAR',
      H4: 'BEAR',
      H1: 'BEAR',
      M30: 'BEAR',
      M15: 'BEAR',
      M5: 'BEAR',
      M1: 'BEAR',
    });
    const { mtfReport, buy, sell, decision } = runDecisionFromSnapshots(
      snapshotTimestamp,
      'M15',
      snaps,
    );
    assert.equal(mtfReport.higherTimeframeBias, 'BEARISH');
    assert.equal(mtfReport.lowerTimeframeDirection, 'BEARISH');
    assert.equal(mtfReport.overallDirectionalBias, 'BEARISH');
    assert.ok(mtfReport.alignmentScore >= 90);
    assert.equal(mtfReport.opposingTimeframes.length, 0);
    assert.ok(sell.confirmed, `Expected SELL confirmed, rejects: ${sell.rejectingFactors.join('; ')}`);
    assert.equal(buy.confirmed, false);
    assert.equal(decision.signal, 'SELL');
  }

  // ---------------------------------------------------------------------------
  // 3. Bullish H4 with Bearish M5 -> WAIT (lower-timeframe conflict)
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BULL',
      H4: 'BULL',
      H1: 'BULL',
      M30: 'BULL',
      M15: 'BULL',
      M5: 'BEAR',
      M1: 'BEAR',
    });
    const { mtfReport, buy, sell, decision } = runDecisionFromSnapshots(
      snapshotTimestamp,
      'M15',
      snaps,
    );
    assert.equal(mtfReport.higherTimeframeBias, 'BULLISH');
    assert.equal(mtfReport.lowerTimeframeDirection, 'MIXED');
    assert.equal(mtfReport.conflictSeverity, 'SEVERE');
    assert.ok(mtfReport.conflictingTimeframes.some((c) => c.timeframe === 'M5' && c.conflictsWith === 'H4'));
    assert.ok(mtfReport.conflictReasons.some((r) => r.includes('Lower-timeframe conflict') && r.includes('M5')));
    assert.equal(buy.confirmed, false);
    assert.equal(sell.confirmed, false);
    assert.equal(decision.signal, 'WAIT');
  }

  // ---------------------------------------------------------------------------
  // 4. Bearish H4 with Bullish M15 -> WAIT (mixed structure / HTF vs LTF conflict)
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BEAR',
      H4: 'BEAR',
      H1: 'BEAR',
      M30: 'NEUTRAL' as unknown as 'SIDEWAYS',
      M15: 'BULL',
      M5: 'BULL',
      M1: 'BULL',
    });
    const { mtfReport, buy, sell, decision } = runDecisionFromSnapshots(
      snapshotTimestamp,
      'M15',
      snaps,
    );
    assert.equal(mtfReport.higherTimeframeBias, 'BEARISH');
    assert.equal(mtfReport.lowerTimeframeDirection, 'BULLISH');
    assert.equal(mtfReport.overallDirectionalBias, 'CONFLICTED');
    assert.equal(mtfReport.conflictSeverity, 'SEVERE');
    assert.ok(mtfReport.conflictingTimeframes.some((c) => c.timeframe === 'M15' && c.conflictsWith === 'H4'));
    assert.equal(buy.confirmed, false);
    assert.equal(sell.confirmed, false);
    assert.equal(decision.signal, 'WAIT');
  }

  // ---------------------------------------------------------------------------
  // 5. Sideways Market -> WAIT
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(snapshotTimestamp, {
      D1: 'SIDEWAYS',
      H4: 'SIDEWAYS',
      H1: 'SIDEWAYS',
      M30: 'SIDEWAYS',
      M15: 'SIDEWAYS',
      M5: 'SIDEWAYS',
      M1: 'SIDEWAYS',
    });
    const { mtfReport, decision } = runDecisionFromSnapshots(snapshotTimestamp, 'M15', snaps);
    assert.equal(mtfReport.higherTimeframeBias, 'NEUTRAL');
    assert.equal(mtfReport.lowerTimeframeDirection, 'NEUTRAL');
    assert.ok(mtfReport.conflictReasons.some((r) => r.toLowerCase().includes('sideways')));
    assert.equal(decision.signal, 'WAIT');
  }

  // ---------------------------------------------------------------------------
  // 6. Missing Timeframe Data -> WAIT (flags missing TFs explicitly)
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BULL',
      H4: 'MISSING',
      H1: 'BULL',
      M30: 'BULL',
      M15: 'BULL',
      M5: 'BULL',
      M1: 'MISSING',
    });
    const { mtfReport, decision } = runDecisionFromSnapshots(snapshotTimestamp, 'M15', snaps);
    assert.deepEqual(mtfReport.missingTimeframes, ['H4', 'M1']);
    assert.ok(mtfReport.conflictReasons.some((r) => r.includes('Missing timeframe data')));
    assert.equal(decision.signal, 'WAIT');
  }

  // ---------------------------------------------------------------------------
  // 7. Stale Data -> WAIT (never issues active BUY/SELL on STALE feed)
  // ---------------------------------------------------------------------------
  {
    const snaps = buildSnapshotMap(
      snapshotTimestamp,
      {
        D1: 'BULL',
        H4: 'BULL',
        H1: 'BULL',
        M30: 'BULL',
        M15: 'BULL',
        M5: 'BULL',
        M1: 'BULL',
      },
      { M15: 'STALE', H4: 'STALE' },
    );
    const { mtfReport, buy, decision } = runDecisionFromSnapshots(snapshotTimestamp, 'M15', snaps);
    assert.ok(mtfReport.staleTimeframes.includes('H4'));
    assert.ok(mtfReport.staleTimeframes.includes('M15'));
    assert.equal(buy.confirmed, false);
    assert.equal(decision.signal, 'WAIT');
  }

  // ---------------------------------------------------------------------------
  // 8. Forming vs Completed Candles & Strict Future Candle Rejection
  // ---------------------------------------------------------------------------
  {
    const snapshotSec = Math.floor(snapshotTimestamp / 1000);
    const m15Step = getTimeframeSeconds('M15');
    const activeBucket = Math.floor(snapshotSec / m15Step) * m15Step;

    // Build sideways completed candles up to activeBucket - m15Step,
    // then add a strong bullish forming candle AND an invalid future candle past snapshot!
    const completedBase = buildSidewaysCandles('M15', snapshotSec - m15Step, 220);
    const formingCandle: Candle = {
      time: activeBucket,
      open: completedBase[completedBase.length - 1].close,
      high: completedBase[completedBase.length - 1].close + 25,
      low: completedBase[completedBase.length - 1].close - 0.5,
      close: completedBase[completedBase.length - 1].close + 24,
    };
    const futureCandle: Candle = {
      time: activeBucket + m15Step,
      open: 4100,
      high: 4150,
      low: 4090,
      close: 4140,
    };

    const snaps = buildSnapshotMap(snapshotTimestamp, {});
    snaps.set('M15', {
      timeframe: 'M15',
      available: true,
      candles: [...completedBase, formingCandle, futureCandle],
      freshness: 'LIVE',
      fetchedAt: snapshotTimestamp,
      providerTimestamp: activeBucket * 1000,
    });

    // Also inspect a COMPLETED-only timeframe (e.g. M5 ended on previous bucket)
    const completedM5 = buildBullishTrendCandles('M5', snapshotSec, 220, false);
    snaps.set('M5', {
      timeframe: 'M5',
      available: true,
      candles: completedM5,
      freshness: 'LIVE',
      fetchedAt: snapshotTimestamp,
      providerTimestamp: completedM5[completedM5.length - 1].time * 1000,
    });

    const report = evaluateMtfHierarchy({
      symbol: 'XAUUSD',
      analyzedTimeframe: 'M15',
      snapshotTimestamp,
      analyzedPrice: formingCandle.close,
      decimals: 2,
      snapshots: snaps,
    });

    const m15Detail = report.timeframeBreakdown.find((b) => b.timeframe === 'M15')!;
    const m5Detail = report.timeframeBreakdown.find((b) => b.timeframe === 'M5')!;

    assert.equal(m15Detail.barState, 'FORMING');
    // Future candle (4140) must be completely stripped
    assert.equal(m15Detail.latestClose, formingCandle.close);
    assert.equal(m15Detail.latestBarTime, activeBucket);
    assert.equal(m15Detail.lastCompletedBarTime, activeBucket - m15Step);
    assert.equal(m5Detail.barState, 'COMPLETED');
  }

  // ---------------------------------------------------------------------------
  // 9. Different Timeframe Candle Boundaries & Synchronized Tick Propagation
  // ---------------------------------------------------------------------------
  {
    const tickTimeSec = Math.floor(Date.parse('2026-03-09T10:22:45Z') / 1000);
    const livePrice = 3741.85;
    for (const h of MTF_HIERARCHY) {
      const step = getTimeframeSeconds(h.timeframe);
      const expectedBucket = Math.floor(tickTimeSec / step) * step;
      const arr = buildBullishTrendCandles(h.timeframe, tickTimeSec - step, 60, false);
      const bucket = mergeTickIntoCandles(arr, h.timeframe, livePrice, tickTimeSec);
      assert.equal(bucket, expectedBucket);
      assert.equal(arr[arr.length - 1].time, expectedBucket);
      assert.equal(arr[arr.length - 1].time % step, 0);
      assert.equal(arr[arr.length - 1].close, livePrice);
    }
  }

  // ---------------------------------------------------------------------------
  // 10. Intraday (M15/M5) confirms BUY/SELL when H4 + H1 align despite lagging D1,
  //     while H4 vs H1 disagreement still returns WAIT
  // ---------------------------------------------------------------------------
  {
    const snapsBullIntraday = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BEAR', // Slow macro D1 still bearish while intraday H4..M1 shifted bullish
      H4: 'BULL',
      H1: 'BULL',
      M30: 'BULL',
      M15: 'BULL',
      M5: 'BULL',
      M1: 'BULL',
    });
    const resBull = runDecisionFromSnapshots(snapshotTimestamp, 'M15', snapsBullIntraday);
    assert.equal(resBull.mtfReport.higherTimeframeBias, 'MIXED');
    assert.equal(resBull.decision.signal, 'BUY', `Expected intraday BUY on aligned H4+H1+M15+M5+M1, got ${resBull.decision.signal}: ${resBull.decision.diagnostics.exactWaitReason}`);
    assert.equal(resBull.decision.diagnostics.conditionsFailed.length, 0);
    assert.equal(resBull.decision.diagnostics.exactWaitReason, null);

    // Exact mirror -> SELL
    const snapsBearIntraday = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BULL',
      H4: 'BEAR',
      H1: 'BEAR',
      M30: 'BEAR',
      M15: 'BEAR',
      M5: 'BEAR',
      M1: 'BEAR',
    });
    const resBear = runDecisionFromSnapshots(snapshotTimestamp, 'M15', snapsBearIntraday);
    assert.equal(resBear.mtfReport.higherTimeframeBias, 'MIXED');
    assert.equal(resBear.decision.signal, 'SELL', `Expected intraday SELL mirror, got ${resBear.decision.signal}`);
    assert.equal(resBear.decision.diagnostics.sellScore, resBull.decision.diagnostics.buyScore);
    assert.equal(resBear.decision.diagnostics.buyScore, resBull.decision.diagnostics.sellScore);

    // H4 vs H1 disagreement must still block intraday BUY/SELL -> WAIT
    const snapsH4H1Conflict = buildSnapshotMap(snapshotTimestamp, {
      D1: 'BEAR',
      H4: 'BEAR',
      H1: 'BULL',
      M30: 'BULL',
      M15: 'BULL',
      M5: 'BULL',
      M1: 'BULL',
    });
    const resConflict = runDecisionFromSnapshots(snapshotTimestamp, 'M15', snapsH4H1Conflict);
    assert.equal(resConflict.decision.signal, 'WAIT');
    assert.ok(
      resConflict.decision.diagnostics.conditionsFailed.some((g) => g.key === 'htf_support'),
      'H4 vs H1 conflict must fail htf_support gate',
    );
    assert.ok(Boolean(resConflict.decision.diagnostics.exactWaitReason));
  }

  console.log('All 10 GOLD AI PRO Multi-Timeframe Analysis Engine scenarios passed.');
}

runSuite();
