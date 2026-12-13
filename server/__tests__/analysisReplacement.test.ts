import assert from 'node:assert/strict';
import type {
  AiSignalResult,
  AnalyzeApiResponse,
  Candle,
  DirectionalScenario,
  MarketSymbol,
  Timeframe,
} from '../../src/shared/types.ts';
import {
  AnalysisRequestCoordinator,
  type AnalysisLifecycleState,
} from '../../src/lib/analysisController.ts';
import {
  reconcileSavedPositionDrawings,
  replacePositionDrawingsForSignal,
  resolveDrawingXSpan,
  TIMEFRAME_SECONDS,
} from '../../src/lib/positionTool.ts';
import {
  buildConfirmationDetails,
  computeDeterministicSnapshotId,
  evaluateDirectionalScenario,
  selectDirectionNeutralSignal,
} from '../directionalEngine.ts';
import { computeIndicators } from '../indicators.ts';
import {
  evaluateMtfHierarchy,
  MTF_HIERARCHY,
  toMultiTimeframeBiasList,
} from '../mtfEngine.ts';
import { analyzeSmcStructures } from '../smcEngine.ts';
import {
  getTimeframeSeconds,
  mergeTickIntoCandles,
  type SynchronizedTimeframeSnapshot,
} from '../twelveData.ts';

function buildScenario(
  direction: 'BUY' | 'SELL',
  score: number,
  confirmed: boolean,
  anchor = 3000,
): DirectionalScenario {
  const isBuy = direction === 'BUY';
  return {
    direction,
    score,
    confirmed,
    supportingFactors: [`${direction} structure aligned`],
    rejectingFactors: confirmed ? [] : [`${direction} confirmation incomplete`],
    triggerCondition: `${direction} trigger`,
    supportingStructure: `${direction} BOS`,
    htfConfirmation: 'D1/H4/H1',
    entryZone: {
      low: anchor - 2,
      high: anchor + 2,
      optimal: anchor,
    },
    entryDistancePts: 1,
    entryDistancePct: 0.03,
    entryDistanceAtr: 0.3,
    stopLoss: isBuy ? anchor - 12 : anchor + 12,
    takeProfits: {
      tp1: isBuy ? anchor + 18 : anchor - 18,
      tp2: isBuy ? anchor + 28 : anchor - 28,
      tp3: isBuy ? anchor + 40 : anchor - 40,
    },
    riskRewardTp1: '1:1.50',
    riskRewardTp2: '1:2.33',
    riskRewardTp3: '1:3.33',
    rrNumeric: 2.33,
    invalidationLevel: isBuy ? anchor - 12 : anchor + 12,
    invalidationReason: 'Structural invalidation',
    anchorLabel: `${direction} OB`,
    confidenceBreakdown: [],
  };
}

function makeTestSignal(params: {
  id: string;
  symbol?: MarketSymbol;
  timeframe?: Timeframe;
  signal: 'BUY' | 'SELL' | 'WAIT';
  buyScore: number;
  sellScore: number;
  anchorTime: number;
  anchorPrice?: number;
  hypotheticalDirection?: 'BUY' | 'SELL' | null;
}): AiSignalResult {
  const symbol = params.symbol ?? 'XAUUSD';
  const timeframe = params.timeframe ?? 'M15';
  const anchorPrice = params.anchorPrice ?? 3000;
  const buyScenario = buildScenario(
    'BUY',
    params.buyScore,
    params.signal === 'BUY',
    anchorPrice,
  );
  const sellScenario = buildScenario(
    'SELL',
    params.sellScore,
    params.signal === 'SELL',
    anchorPrice,
  );

  const chosen =
    params.signal === 'SELL'
      ? sellScenario
      : params.signal === 'BUY'
        ? buyScenario
        : params.hypotheticalDirection === 'SELL'
          ? sellScenario
          : buyScenario;

  const hypDir =
    params.signal === 'WAIT'
      ? params.hypotheticalDirection !== undefined
        ? params.hypotheticalDirection
        : params.buyScore === params.sellScore ||
            Math.max(params.buyScore, params.sellScore) < 45
          ? null
          : params.buyScore > params.sellScore
            ? 'BUY'
            : 'SELL'
      : null;

  return {
    id: params.id,
    snapshotId: `snap-${params.id}`,
    dataProvider: 'Twelve Data',
    symbol,
    timeframe,
    generatedAt: params.anchorTime * 1000,
    snapshotTimestamp: params.anchorTime * 1000,
    providerTimestamp: params.anchorTime * 1000,
    dataStatus: 'LIVE',
    currentPrice: anchorPrice,
    analyzedPrice: anchorPrice,
    signal: params.signal,
    bias:
      params.signal === 'BUY'
        ? 'BULLISH'
        : params.signal === 'SELL'
          ? 'BEARISH'
          : 'NEUTRAL',
    isHypothetical: params.signal === 'WAIT',
    hypotheticalDirection: hypDir,
    setupAvailable: params.signal !== 'WAIT' || hypDir !== null,
    entryZone: chosen.entryZone,
    stopLoss: chosen.stopLoss,
    takeProfits: chosen.takeProfits,
    riskReward: `TP2 ${chosen.riskRewardTp2}`,
    riskRewardTp1: chosen.riskRewardTp1,
    riskRewardTp2: chosen.riskRewardTp2,
    riskRewardTp3: chosen.riskRewardTp3,
    invalidationLevel: chosen.invalidationLevel,
    invalidationReason: chosen.invalidationReason,
    confidence: chosen.score,
    confidenceBreakdown: [],
    buyScore: params.buyScore,
    sellScore: params.sellScore,
    buyScenario,
    sellScenario,
    marketStructure: `${params.signal} test structure`,
    liquidityNote: 'Test liquidity note',
    priceActionNote: 'Test PA note',
    explanation: `Test ${params.signal}`,
    multiTimeframe: [],
    anchoredCandle: {
      time: params.anchorTime,
      open: anchorPrice - 2,
      high: anchorPrice + 4,
      low: anchorPrice - 4,
      close: anchorPrice,
      timeframe,
      barState: 'FORMING',
    },
    overlays: {
      fairValueGaps: [],
      orderBlocks: [],
      liquidityZones: [],
      supportResistance: [],
      structureEvents: [],
      dealingRange: null,
      signalMarkerTime: params.anchorTime,
      signalMarkerPrice: anchorPrice,
    },
  };
}

function emptyState(): AnalysisLifecycleState {
  return {
    activeRequestId: null,
    analyzing: false,
    activeSignal: null,
    positionDrawings: [],
    signalHistory: [],
    analysisError: null,
  };
}

function buildTrendCandles(
  tf: Timeframe,
  snapshotSec: number,
  bullish: boolean,
  count = 220,
): Candle[] {
  const step = getTimeframeSeconds(tf);
  const currentBucket = Math.floor(snapshotSec / step) * step;
  const startTime = currentBucket - (count - 1) * step;
  const candles: Candle[] = [];
  let price = 2900;

  for (let i = 0; i < count; i++) {
    const time = startTime + i * step;
    const prev = price;
    let delta: number;
    if (i < count - 20) {
      delta = i % 18 < 12 ? 1.5 : -1.9;
    } else {
      const idx = i - (count - 20);
      const tail = [
        1.8, 2.0, 2.2, 1.6, -1.3, -1.4, -1.5, -1.2, -1.0, -0.8, -0.7, 1.2,
        1.3, 1.1, 1.0, -0.9, 2.4, 2.6, -0.4, 1.0,
      ];
      delta = tail[idx] ?? 1.3;
    }
    const open = Number(prev.toFixed(2));
    const close = Number((prev + delta).toFixed(2));
    candles.push({
      time,
      open,
      high: Number((Math.max(open, close) + 0.35).toFixed(2)),
      low: Number((Math.min(open, close) - 0.35).toFixed(2)),
      close,
    });
    price = close;
  }

  if (bullish) return candles;
  return candles.map((c) => ({
    time: c.time,
    open: Number((6000 - c.open).toFixed(2)),
    high: Number((6000 - c.low).toFixed(2)),
    low: Number((6000 - c.high).toFixed(2)),
    close: Number((6000 - c.close).toFixed(2)),
  }));
}

async function runSuite() {
  console.log('Running GOLD AI PRO Analysis Replacement & Reliability tests...');

  const baseCandleTime = 1_760_054_400; // exact UTC midnight

  // ---------------------------------------------------------------------------
  // Scenarios 1-4: BUY -> SELL -> WAIT -> BUY complete replacement + zero coexistence
  // ---------------------------------------------------------------------------
  {
    const snapshots: AnalysisLifecycleState[] = [];
    const coord = new AnalysisRequestCoordinator(emptyState(), (next) => {
      snapshots.push(next);
    });

    const sigBuy1 = makeTestSignal({
      id: 'sig-buy-1',
      signal: 'BUY',
      buyScore: 82,
      sellScore: 28,
      anchorTime: baseCandleTime,
      anchorPrice: 3000,
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...sigBuy1, requestId } },
    }));

    let st = coord.getState();
    assert.equal(st.activeSignal?.signal, 'BUY');
    assert.equal(st.activeSignal?.lifecycleStatus, 'ACTIVE');
    assert.equal(st.positionDrawings.length, 1);
    assert.equal(st.positionDrawings[0].direction, 'BUY');
    assert.equal(st.positionDrawings[0].isHypothetical, false);

    // 1. BUY -> SELL (on a DIFFERENT candle timestamp, verifying old BUY box disappears completely!)
    const sigSell1 = makeTestSignal({
      id: 'sig-sell-1',
      signal: 'SELL',
      buyScore: 30,
      sellScore: 84,
      anchorTime: baseCandleTime + 900,
      anchorPrice: 2992,
    });

    const duringBuyToSellCount = snapshots.length;
    await coord.run(async ({ requestId }) => {
      // During analyzing: previous signal and drawings MUST already be cleared
      const mid = coord.getState();
      assert.equal(mid.analyzing, true);
      assert.equal(mid.activeSignal, null, 'Previous BUY signal must clear immediately when Analyze starts');
      assert.equal(mid.positionDrawings.length, 0, 'Previous BUY box must clear immediately when Analyze starts');
      assert.equal(mid.signalHistory[0].lifecycleStatus, 'SUPERSEDED');
      return {
        ok: true,
        data: { ok: true, analysis: { ...sigSell1, requestId } },
      };
    });

    assert.ok(snapshots.length > duringBuyToSellCount);
    st = coord.getState();
    assert.equal(st.activeSignal?.id, 'sig-sell-1');
    assert.equal(st.activeSignal?.signal, 'SELL');
    assert.equal(st.positionDrawings.length, 1, 'Only SELL drawing must exist on chart');
    assert.equal(st.positionDrawings[0].direction, 'SELL');
    assert.equal(st.positionDrawings[0].analysisId, 'sig-sell-1');
    assert.equal(st.signalHistory[0].lifecycleStatus, 'ACTIVE');
    assert.equal(st.signalHistory[1].lifecycleStatus, 'SUPERSEDED');

    // 2. SELL -> WAIT (low quality < 45 -> 0 boxes)
    const sigWaitNoBox = makeTestSignal({
      id: 'sig-wait-1',
      signal: 'WAIT',
      buyScore: 39,
      sellScore: 41,
      anchorTime: baseCandleTime + 1800,
      anchorPrice: 2995,
      hypotheticalDirection: null,
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...sigWaitNoBox, requestId } },
    }));
    st = coord.getState();
    assert.equal(st.activeSignal?.signal, 'WAIT');
    assert.equal(st.positionDrawings.length, 0, 'WAIT below threshold must clear old SELL box and show 0 boxes');
    assert.equal(st.signalHistory[1].lifecycleStatus, 'SUPERSEDED');

    // 3. BUY -> WAIT (with higher BUY hypothetical)
    const sigBuy2 = makeTestSignal({
      id: 'sig-buy-2',
      signal: 'BUY',
      buyScore: 80,
      sellScore: 22,
      anchorTime: baseCandleTime + 2700,
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...sigBuy2, requestId } },
    }));
    assert.equal(coord.getState().positionDrawings[0].isHypothetical, false);

    const sigWaitHypSell = makeTestSignal({
      id: 'sig-wait-hyp',
      signal: 'WAIT',
      buyScore: 42,
      sellScore: 58,
      anchorTime: baseCandleTime + 3600,
      hypotheticalDirection: 'SELL',
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...sigWaitHypSell, requestId } },
    }));
    st = coord.getState();
    assert.equal(st.activeSignal?.signal, 'WAIT');
    assert.equal(st.positionDrawings.length, 1);
    assert.equal(st.positionDrawings[0].direction, 'SELL');
    assert.equal(st.positionDrawings[0].isHypothetical, true);

    // 4. WAIT -> BUY
    const sigBuy3 = makeTestSignal({
      id: 'sig-buy-3',
      signal: 'BUY',
      buyScore: 85,
      sellScore: 21,
      anchorTime: baseCandleTime + 4500,
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...sigBuy3, requestId } },
    }));
    st = coord.getState();
    assert.equal(st.activeSignal?.id, 'sig-buy-3');
    assert.equal(st.positionDrawings.length, 1);
    assert.equal(st.positionDrawings[0].direction, 'BUY');
    assert.equal(st.positionDrawings[0].isHypothetical, false);
  }

  // ---------------------------------------------------------------------------
  // Scenarios 5 & 6: Rapid repeated clicks & slow network response race condition
  // ---------------------------------------------------------------------------
  {
    const coord = new AnalysisRequestCoordinator(emptyState());
    let releaseReq1!: () => void;
    let releaseReq2!: () => void;
    let abortedCount = 0;

    const req1Signal = makeTestSignal({
      id: 'slow-old-sell',
      signal: 'SELL',
      buyScore: 25,
      sellScore: 81,
      anchorTime: baseCandleTime,
    });
    const req2Signal = makeTestSignal({
      id: 'fast-newer-buy',
      signal: 'BUY',
      buyScore: 88,
      sellScore: 19,
      anchorTime: baseCandleTime + 900,
    });

    // Fire Request 1 (slow)
    const p1 = coord.run(
      ({ requestId, signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            abortedCount += 1;
          });
          releaseReq1 = () =>
            resolve({
              ok: true,
              data: { ok: true, analysis: { ...req1Signal, requestId } },
            });
        }),
    );

    // Rapid repeated click: Fire Request 2 before Request 1 resolves
    const p2 = coord.run(
      ({ requestId }) =>
        new Promise((resolve) => {
          releaseReq2 = () =>
            resolve({
              ok: true,
              data: { ok: true, analysis: { ...req2Signal, requestId } },
            });
        }),
    );

    assert.equal(abortedCount, 1, 'Starting Request 2 must immediately abort Request 1');

    // Request 2 resolves first
    releaseReq2();
    await p2;

    assert.equal(coord.getState().activeSignal?.id, 'fast-newer-buy');
    assert.equal(coord.getState().positionDrawings.length, 1);
    assert.equal(coord.getState().positionDrawings[0].direction, 'BUY');

    // Now even if slow Request 1 finishes later and returns data anyway, UI/chart MUST ignore it!
    releaseReq1();
    await p1;

    const finalState = coord.getState();
    assert.equal(finalState.analyzing, false);
    assert.equal(finalState.activeSignal?.id, 'fast-newer-buy', 'Slow stale Request 1 must NEVER overwrite newer Request 2');
    assert.equal(finalState.positionDrawings.length, 1);
    assert.equal(finalState.positionDrawings[0].analysisId, 'fast-newer-buy');
    assert.equal(
      finalState.signalHistory.some((s) => s.id === 'slow-old-sell'),
      false,
      'Stale Request 1 must not pollute history or overlays',
    );
  }

  // ---------------------------------------------------------------------------
  // Scenario 7: Failed analysis after previous successful analysis -> no restoration!
  // ---------------------------------------------------------------------------
  {
    const coord = new AnalysisRequestCoordinator(emptyState());
    const initialBuy = makeTestSignal({
      id: 'initial-buy',
      signal: 'BUY',
      buyScore: 81,
      sellScore: 29,
      anchorTime: baseCandleTime,
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...initialBuy, requestId } },
    }));
    assert.equal(coord.getState().activeSignal?.id, 'initial-buy');
    assert.equal(coord.getState().positionDrawings.length, 1);

    // Next analysis fails with LIVE DATA UNAVAILABLE
    await coord.run(async (): Promise<{ ok: boolean; data: AnalyzeApiResponse | null }> => ({
      ok: false,
      data: {
        ok: false,
        error: {
          code: 'NO_DATA',
          message: 'Twelve Data feed temporarily offline.',
        },
      },
    }));

    const failedState = coord.getState();
    assert.equal(failedState.analyzing, false);
    assert.equal(failedState.activeSignal, null, 'Failed analysis must leave activeSignal null (never restore old BUY)');
    assert.equal(failedState.positionDrawings.length, 0, 'Failed analysis must leave 0 position drawings on chart');
    assert.ok(failedState.analysisError?.includes('LIVE DATA UNAVAILABLE'));
    assert.equal(failedState.signalHistory[0].id, 'initial-buy');
    assert.equal(failedState.signalHistory[0].lifecycleStatus, 'SUPERSEDED');

    // Reconciling persisted drawings against SUPERSEDED-only history must return 0 active drawings
    const reconciled = reconcileSavedPositionDrawings(
      replacePositionDrawingsForSignal(initialBuy),
      failedState.signalHistory.filter((s) => s.lifecycleStatus === 'ACTIVE'),
    );
    assert.equal(reconciled.length, 0);
  }

  // ---------------------------------------------------------------------------
  // Scenario 8 & 9: Old drawing cleanup + zoom/pan + live WebSocket updates after replacement
  // ---------------------------------------------------------------------------
  {
    const snapshotTimestamp = Date.parse('2026-03-09T10:22:30Z');
    const snapshotSec = Math.floor(snapshotTimestamp / 1000);
    const candles = buildTrendCandles('M15', snapshotSec, true, 160);
    const sigA = makeTestSignal({
      id: 'sig-replace-a',
      signal: 'BUY',
      buyScore: 82,
      sellScore: 25,
      anchorTime: candles[candles.length - 5].time,
      anchorPrice: candles[candles.length - 5].close,
    });
    const sigB = makeTestSignal({
      id: 'sig-replace-b',
      signal: 'SELL',
      buyScore: 22,
      sellScore: 85,
      anchorTime: candles[candles.length - 1].time,
      anchorPrice: candles[candles.length - 1].close,
    });

    const drawingsA = replacePositionDrawingsForSignal(sigA);
    assert.equal(drawingsA.length, 1);
    const drawingsB = replacePositionDrawingsForSignal(sigB);
    assert.equal(drawingsB.length, 1);
    assert.equal(drawingsB[0].analysisId, 'sig-replace-b');

    // Simulate zoom & pan coordinate changes after replacement
    const spanZoomIn = resolveDrawingXSpan({
      anchorTime: drawingsB[0].anchorTime,
      durationSeconds: drawingsB[0].durationSeconds,
      candles,
      viewTimeframe: 'M15',
      viewportWidthMedia: 900,
      coords: {
        timeToCoordinate: (t) => (t - candles[0].time) / 900 * 14,
        logicalToCoordinate: (idx) => idx * 14,
      },
    });
    const spanZoomOut = resolveDrawingXSpan({
      anchorTime: drawingsB[0].anchorTime,
      durationSeconds: drawingsB[0].durationSeconds,
      candles,
      viewTimeframe: 'M15',
      viewportWidthMedia: 900,
      coords: {
        timeToCoordinate: (t) => (t - candles[0].time) / 900 * 5,
        logicalToCoordinate: (idx) => idx * 5,
      },
    });
    assert.ok(spanZoomIn && spanZoomOut);
    assert.ok(
      spanZoomIn.xEnd - spanZoomIn.xStart > spanZoomOut.xEnd - spanZoomOut.xStart,
      'Replaced drawing must resize cleanly with zoom level',
    );

    // Simulate live WebSocket tick advancing into the next bar after replacement
    const nextTickSec = candles[candles.length - 1].time + TIMEFRAME_SECONDS.M15 + 12;
    const mergedBucket = mergeTickIntoCandles(candles, 'M15', 3015.4, nextTickSec);
    assert.equal(mergedBucket, candles[candles.length - 1].time);
    const spanAfterLiveTick = resolveDrawingXSpan({
      anchorTime: drawingsB[0].anchorTime,
      durationSeconds: drawingsB[0].durationSeconds,
      candles,
      viewTimeframe: 'M15',
      viewportWidthMedia: 900,
      coords: {
        timeToCoordinate: (t) => (t - candles[0].time) / 900 * 8,
        logicalToCoordinate: (idx) => idx * 8,
      },
    });
    assert.ok(spanAfterLiveTick, 'Replaced drawing remains anchored across live WebSocket candle rollovers');
    assert.equal(spanAfterLiveTick.anchorLogical, candles.length - 2);
  }

  // ---------------------------------------------------------------------------
  // Reliability, M1/M5/M15/H1/H4 Confirmation Details & Deterministic Repeatability
  // ---------------------------------------------------------------------------
  {
    const snapshotTimestamp = Date.parse('2026-03-09T10:22:30Z');
    const snapshotSec = Math.floor(snapshotTimestamp / 1000);
    const snaps = new Map<Timeframe, SynchronizedTimeframeSnapshot>();

    for (const h of MTF_HIERARCHY) {
      const candles = buildTrendCandles(h.timeframe, snapshotSec, true, 240);
      snaps.set(h.timeframe, {
        timeframe: h.timeframe,
        available: true,
        candles,
        freshness: 'LIVE',
        fetchedAt: snapshotTimestamp,
        providerTimestamp: candles[candles.length - 1].time * 1000,
      });
    }

    const evalOnce = () => {
      const primaryCandles = snaps.get('M15')!.candles;
      const analyzedPrice = primaryCandles[primaryCandles.length - 1].close;
      const mtfReport = evaluateMtfHierarchy({
        symbol: 'XAUUSD',
        analyzedTimeframe: 'M15',
        snapshotTimestamp,
        analyzedPrice,
        decimals: 2,
        snapshots: snaps,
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
        primaryTimeframe: 'M15',
        mtfReport,
        decimals: 2,
        dataFreshness: 'LIVE',
      });
      const sell = evaluateDirectionalScenario({
        direction: 'SELL',
        candles: primaryCandles,
        indicators: ind,
        smc,
        multiTimeframe,
        primaryTimeframe: 'M15',
        mtfReport,
        decimals: 2,
        dataFreshness: 'LIVE',
      });
      const decision = selectDirectionNeutralSignal({
        buy,
        sell,
        multiTimeframe,
        mtfReport,
        indicators: ind,
        smc,
        dataFreshness: 'LIVE',
      });
      const snapshotId = computeDeterministicSnapshotId({
        symbol: 'XAUUSD',
        timeframe: 'M15',
        snapshotTimestamp,
        analyzedPrice,
        mtfReport,
      });
      const confirmationDetails = buildConfirmationDetails(
        mtfReport,
        decision.signal === 'WAIT' ? decision.hypotheticalDirection : decision.signal,
      );
      return { buy, sell, decision, snapshotId, confirmationDetails };
    };

    const run1 = evalOnce();
    const run2 = evalOnce();

    assert.equal(run1.snapshotId, run2.snapshotId, 'Identical snapshots must produce identical snapshotId');
    assert.equal(run1.decision.signal, run2.decision.signal);
    assert.equal(run1.buy.score, run2.buy.score);
    assert.equal(run1.sell.score, run2.sell.score);
    assert.deepEqual(run1.buy.entryZone, run2.buy.entryZone);
    assert.equal(run1.buy.stopLoss, run2.buy.stopLoss);
    assert.deepEqual(run1.buy.takeProfits, run2.buy.takeProfits);
    assert.equal(run1.confirmationDetails.m15.status, 'ALIGNED');
    assert.equal(run1.confirmationDetails.m5.status, 'ALIGNED');
    assert.equal(run1.confirmationDetails.m1.status, 'ALIGNED');

    // M1 opposing timing conflict blocks BUY confirmation -> WAIT
    const bearM1Candles = buildTrendCandles('M1', snapshotSec, false, 240);
    snaps.set('M1', {
      timeframe: 'M1',
      available: true,
      candles: bearM1Candles,
      freshness: 'LIVE',
      fetchedAt: snapshotTimestamp,
      providerTimestamp: bearM1Candles[bearM1Candles.length - 1].time * 1000,
    });
    const runWithM1Conflict = evalOnce();
    assert.equal(runWithM1Conflict.buy.confirmed, false, 'Opposing M1 entry timing must block BUY confirmation');
    assert.equal(runWithM1Conflict.decision.signal, 'WAIT');
    assert.equal(runWithM1Conflict.confirmationDetails.m1.status, 'CONFLICT');
  }

  console.log('ALL ANALYSIS REPLACEMENT, CONCURRENCY & RELIABILITY TESTS PASSED!');
}

await runSuite();
