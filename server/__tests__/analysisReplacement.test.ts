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
  classifyAndFormatAnalysisError,
  validateCompletedAnalysisResult,
  type AnalysisLifecycleState,
} from '../../src/lib/analysisController.ts';
import {
  reconcileSavedPositionDrawings,
  replacePositionDrawingsForSignal,
  resolveDrawingXSpan,
  TIMEFRAME_SECONDS,
} from '../../src/lib/positionTool.ts';
import {
  callGeminiAnalysisWithRetry,
  classifyAiError,
  clearAiModelCooldowns,
  computeBackoffDelayMs,
  isVerifiedAnalysisModel,
  resolveConfiguredAnalysisModels,
  validateParsedAiNarrative,
} from '../aiAnalyzer.ts';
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
      // During analyzing: previous valid BUY signal and chart drawings MUST remain preserved and NOT SUPERSEDED!
      const mid = coord.getState();
      assert.equal(mid.analyzing, true);
      assert.equal(
        mid.activeSignal?.id,
        'sig-buy-1',
        'Previous BUY signal must NOT be cleared merely because a new analysis started',
      );
      assert.equal(
        mid.positionDrawings.length,
        1,
        'Previous BUY position drawing must remain intact while new analysis is running',
      );
      assert.equal(
        mid.signalHistory[0].lifecycleStatus,
        'ACTIVE',
        'Previous BUY signal must NEVER be marked SUPERSEDED before the new analysis succeeds',
      );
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
  // Scenario 7: Failure handling preserves previous valid analysis, levels, and drawings
  // ---------------------------------------------------------------------------
  {
    const coord = new AnalysisRequestCoordinator(emptyState());
    const initialBuy = makeTestSignal({
      id: 'initial-buy-preserved',
      signal: 'BUY',
      buyScore: 81,
      sellScore: 29,
      anchorTime: baseCandleTime,
      anchorPrice: 3000,
    });
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...initialBuy, requestId } },
    }));

    // Simulate user-adjusted chart position drawing on the existing valid BUY analysis
    const adjustedDrawings = coord.getState().positionDrawings.map((d) => ({
      ...d,
      stopLoss: 2985,
      manuallyAdjusted: true,
    }));
    coord.syncExternalState({ positionDrawings: adjustedDrawings });

    const failureCases: Array<{
      code: string;
      message: string;
      expectedCategory: string;
      expectedTitle: string;
    }> = [
      {
        code: 'AI_BUSY',
        message: 'Model experiencing high demand (503 UNAVAILABLE)',
        expectedCategory: 'AI_BUSY',
        expectedTitle: 'AI Model Temporarily Busy',
      },
      {
        code: 'QUOTA_EXCEEDED',
        message: 'Daily quota exceeded for project.',
        expectedCategory: 'QUOTA_EXCEEDED',
        expectedTitle: 'Daily Quota Exceeded',
      },
      {
        code: 'RATE_LIMIT',
        message: 'API rate limit (429 TOO MANY REQUESTS)',
        expectedCategory: 'RATE_LIMIT',
        expectedTitle: 'API Rate Limit',
      },
      {
        code: 'NETWORK_ERROR',
        message: 'Network connection failure (ECONNRESET)',
        expectedCategory: 'NETWORK_ERROR',
        expectedTitle: 'Network Connection Failure',
      },
      {
        code: 'STALE_MARKET_DATA',
        message: 'Invalid or stale market data — primary M15 candle is stale.',
        expectedCategory: 'STALE_MARKET_DATA',
        expectedTitle: 'Invalid or Stale Market Data',
      },
    ];

    for (const tc of failureCases) {
      await coord.run(
        async (): Promise<{ ok: boolean; data: AnalyzeApiResponse | null }> => {
          // Even mid-flight, initialBuy must stay ACTIVE and un-superseded
          assert.equal(coord.getState().signalHistory[0].lifecycleStatus, 'ACTIVE');
          return {
            ok: false,
            data: {
              ok: false,
              error: { code: tc.code, message: tc.message },
            },
          };
        },
        { dedupeKey: 'XAUUSD:M15' },
      );

      const failedState = coord.getState();
      assert.equal(failedState.analyzing, false);
      assert.equal(
        failedState.activeSignal?.id,
        'initial-buy-preserved',
        `${tc.code} failure MUST preserve previous valid BUY analysis`,
      );
      assert.equal(failedState.activeSignal?.entryZone.optimal, 3000);
      assert.equal(failedState.activeSignal?.stopLoss, 2988);
      assert.equal(failedState.activeSignal?.takeProfits.tp1, 3018);
      assert.equal(failedState.activeSignal?.takeProfits.tp2, 3028);
      assert.equal(failedState.activeSignal?.takeProfits.tp3, 3040);
      assert.equal(
        failedState.activeSignal?.lifecycleStatus,
        'ACTIVE',
        `${tc.code} failure MUST NOT mark previous valid analysis as SUPERSEDED`,
      );
      assert.equal(failedState.positionDrawings.length, 1);
      assert.equal(
        failedState.positionDrawings[0].stopLoss,
        2985,
        `${tc.code} failure MUST NOT reset or delete user-adjusted chart position drawings`,
      );
      assert.equal(failedState.positionDrawings[0].manuallyAdjusted, true);
      assert.equal(failedState.analysisErrorMeta?.category, tc.expectedCategory);
      assert.equal(failedState.analysisErrorMeta?.title, tc.expectedTitle);
      assert.ok(failedState.analysisError?.includes(tc.expectedTitle));
    }

    // Even a rejected fetch (network throw) must preserve the active signal and surface NETWORK_ERROR
    await coord.run(async () => {
      throw new Error('Failed to fetch');
    });
    assert.equal(coord.getState().activeSignal?.id, 'initial-buy-preserved');
    assert.equal(coord.getState().analysisErrorMeta?.category, 'NETWORK_ERROR');
    assert.equal(coord.getState().positionDrawings[0].stopLoss, 2985);

    // A completed response with STALE data or broken geometry MUST NOT supersede initialBuy
    const staleResult = makeTestSignal({
      id: 'stale-sell-rejected',
      signal: 'SELL',
      buyScore: 20,
      sellScore: 88,
      anchorTime: baseCandleTime + 900,
    });
    staleResult.dataStatus = 'STALE';
    assert.equal(validateCompletedAnalysisResult(staleResult).valid, false);

    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...staleResult, requestId } },
    }));
    assert.equal(
      coord.getState().activeSignal?.id,
      'initial-buy-preserved',
      'STALE analysis response must never supersede valid active analysis',
    );
    assert.equal(coord.getState().signalHistory[0].lifecycleStatus, 'ACTIVE');
    assert.equal(coord.getState().analysisErrorMeta?.category, 'STALE_MARKET_DATA');

    const invalidGeometryResult = makeTestSignal({
      id: 'bad-geometry-buy',
      signal: 'BUY',
      buyScore: 85,
      sellScore: 20,
      anchorTime: baseCandleTime + 1800,
    });
    invalidGeometryResult.stopLoss = invalidGeometryResult.entryZone.optimal + 50; // invalid SL above BUY entry
    assert.equal(validateCompletedAnalysisResult(invalidGeometryResult).valid, false);
    await coord.run(async ({ requestId }) => ({
      ok: true,
      data: { ok: true, analysis: { ...invalidGeometryResult, requestId } },
    }));
    assert.equal(coord.getState().activeSignal?.id, 'initial-buy-preserved');
    assert.equal(coord.getState().signalHistory[0].lifecycleStatus, 'ACTIVE');

    // Distinct error categorization check across all 5 categories
    assert.equal(
      classifyAndFormatAnalysisError('AI_BUSY', '503 high demand').title,
      'AI Model Temporarily Busy',
    );
    assert.equal(
      classifyAndFormatAnalysisError('QUOTA_EXCEEDED', 'Daily quota exceeded').title,
      'Daily Quota Exceeded',
    );
    assert.equal(
      classifyAndFormatAnalysisError('RATE_LIMIT', '429 rate limit').title,
      'API Rate Limit',
    );
    assert.equal(
      classifyAndFormatAnalysisError('NETWORK_ERROR', 'ECONNRESET').title,
      'Network Connection Failure',
    );
    assert.equal(
      classifyAndFormatAnalysisError('STALE_MARKET_DATA', 'Stale candle').title,
      'Invalid or Stale Market Data',
    );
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

  // ---------------------------------------------------------------------------
  // Scenario 10: Duplicate Analyze deduplication & late failed response isolation
  // ---------------------------------------------------------------------------
  {
    const coord = new AnalysisRequestCoordinator(emptyState());
    let serverCallCount = 0;
    let releaseFirst!: () => void;

    const validSell = makeTestSignal({
      id: 'dedupe-valid-sell',
      signal: 'SELL',
      buyScore: 25,
      sellScore: 84,
      anchorTime: baseCandleTime,
    });

    const p1 = coord.run(
      ({ requestId }) =>
        new Promise((resolve) => {
          serverCallCount += 1;
          releaseFirst = () =>
            resolve({
              ok: true,
              data: { ok: true, analysis: { ...validSell, requestId } },
            });
        }),
      { dedupeKey: 'XAUUSD:M15' },
    );

    // Duplicate click on the exact same symbol/timeframe while in-flight
    const p2 = coord.run(
      async ({ requestId }) => {
        serverCallCount += 1;
        return {
          ok: true,
          data: { ok: true, analysis: { ...validSell, requestId } },
        };
      },
      { dedupeKey: 'XAUUSD:M15' },
    );

    assert.equal(serverCallCount, 1, 'Duplicate in-flight Analyze click must be deduplicated');
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.activeSignal?.id, 'dedupe-valid-sell');
    assert.equal(r2.activeSignal?.id, 'dedupe-valid-sell');

    // Now test stale failed response arriving after a newer request succeeded
    let rejectOld!: () => void;
    let resolveNew!: () => void;
    const newerBuy = makeTestSignal({
      id: 'newer-winning-buy',
      signal: 'BUY',
      buyScore: 87,
      sellScore: 20,
      anchorTime: baseCandleTime + 900,
    });

    const staleFailPromise = coord.run(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = () => reject(new Error('Late network timeout'));
        }),
      { dedupeKey: 'XAUUSD:M15' },
    );
    const newerWinPromise = coord.run(
      ({ requestId }) =>
        new Promise((resolve) => {
          resolveNew = () =>
            resolve({
              ok: true,
              data: { ok: true, analysis: { ...newerBuy, requestId } },
            });
        }),
      { dedupeKey: 'BTCUSD:M5' },
    );

    resolveNew();
    await newerWinPromise;
    assert.equal(coord.getState().activeSignal?.id, 'newer-winning-buy');

    rejectOld();
    await staleFailPromise;
    assert.equal(
      coord.getState().activeSignal?.id,
      'newer-winning-buy',
      'Late failed response from superseded request must never overwrite newer success',
    );
    assert.equal(coord.getState().analysisError, null);
  }

  // ---------------------------------------------------------------------------
  // Scenario 11: Server Gemini retry/backoff, verified-model fallback, quota & timeout checks
  // ---------------------------------------------------------------------------
  {
    clearAiModelCooldowns();
    const validAiJson = JSON.stringify({
      marketStructure: 'Bullish BOS above H1 swing high.',
      liquidityNote: 'SSL swept below M15 equal lows.',
      priceActionNote: 'Clean displacement into bullish FVG.',
      explanation: 'D1/H4/H1 aligned bullish with M15/M5/M1 confirmation.',
      conflictExplanation: 'No major conflicts.',
      buyTriggerCondition: 'Hold above H1 demand and break M5 structure.',
      sellTriggerCondition: 'Close below D1/H4 protected low.',
    });

    // 11a. Verified model filtering never switches silently to unverified or paid-only models
    assert.equal(isVerifiedAnalysisModel('gemini-4-hydrogen'), true);
    assert.equal(isVerifiedAnalysisModel('gemini-3.5-flash-lite'), true);
    assert.equal(isVerifiedAnalysisModel('gemini-1.5-flash'), false);
    assert.equal(isVerifiedAnalysisModel('unverified-custom-model'), false);
    assert.equal(isVerifiedAnalysisModel('gemini-4-neon'), false);
    assert.deepEqual(
      resolveConfiguredAnalysisModels({
        primaryModelEnv: 'unverified-model',
        fallbackModelsEnv: 'gemini-1.5-flash,gemini-3.5-flash-lite,fake-model',
      }),
      ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    );

    // 11b. Exponential backoff timing progression
    const d0 = computeBackoffDelayMs({ retryIndex: 0, baseDelayMs: 1000, jitterFactor: 0 });
    const d1 = computeBackoffDelayMs({ retryIndex: 1, baseDelayMs: 1000, jitterFactor: 0 });
    const d2 = computeBackoffDelayMs({ retryIndex: 2, baseDelayMs: 1000, jitterFactor: 0 });
    assert.equal(d0, 1000);
    assert.equal(d1, 2000);
    assert.equal(d2, 4000);

    // 11c. 503 HIGH DEMAND retries with backoff and falls back to verified alternative model
    const calls: string[] = [];
    const sleeps: number[] = [];
    const resFallback = await callGeminiAnalysisWithRetry({
      ai: {
        models: {
          generateContent: async ({ model }) => {
            calls.push(model);
            if (model === 'gemini-4-hydrogen') {
              const err = new Error(
                JSON.stringify({
                  error: {
                    code: 503,
                    status: 'UNAVAILABLE',
                    message: 'This model is currently experiencing high demand.',
                  },
                }),
              );
              throw err;
            }
            return { text: validAiJson };
          },
        },
      },
      symbol: 'XAUUSD',
      timeframe: 'M15',
      contextPayload: { test: true },
      baseDelayMs: 100,
      maxRetries: 3,
      cooldownMap: new Map(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0,
    });
    assert.deepEqual(calls, [
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
    ]);
    assert.equal(resFallback.modelUsed, 'gemini-3.5-flash-lite');
    assert.deepEqual(sleeps, [100, 200]);

    // 11d. Daily Quota Exceeded fails immediately without retrying or switching models
    let quotaAttempts = 0;
    await assert.rejects(
      async () =>
        callGeminiAnalysisWithRetry({
          ai: {
            models: {
              generateContent: async () => {
                quotaAttempts += 1;
                throw new Error(
                  JSON.stringify({
                    error: {
                      code: 429,
                      status: 'RESOURCE_EXHAUSTED',
                      message: 'You exceeded your current quota, please check your plan and billing details.',
                    },
                  }),
                );
              },
            },
          },
          symbol: 'XAUUSD',
          timeframe: 'M15',
          contextPayload: {},
          baseDelayMs: 50,
          maxRetries: 3,
          cooldownMap: new Map(),
          sleep: async () => undefined,
        }),
      (err) => classifyAiError(err).code === 'QUOTA_EXCEEDED',
    );
    assert.equal(quotaAttempts, 1, 'Daily quota exceeded must NOT retry or burn quota');

    // 11e. Rate limit (429) triggers per-model cooldown & respects maxRetries
    const rateCooldownMap = new Map<string, number>();
    let nowMs = 1_000_000;
    let rateAttempts = 0;
    await assert.rejects(
      async () =>
        callGeminiAnalysisWithRetry({
          ai: {
            models: {
              generateContent: async () => {
                rateAttempts += 1;
                const err = new Error('429 Too Many Requests: Rate limit exceeded');
                (err as { status?: number }).status = 429;
                throw err;
              },
            },
          },
          symbol: 'BTCUSD',
          timeframe: 'M5',
          contextPayload: {},
          models: ['gemini-4-hydrogen'],
          baseDelayMs: 50,
          maxRetries: 2,
          cooldownMap: rateCooldownMap,
          now: () => nowMs,
          sleep: async (ms) => {
            nowMs += ms;
          },
          random: () => 0,
        }),
      (err) => classifyAiError(err).code === 'RATE_LIMIT',
    );
    assert.equal(rateAttempts, 1, 'Second attempt skipped while model cooldown is active');
    assert.ok((rateCooldownMap.get('gemini-4-hydrogen') ?? 0) > nowMs);

    // 11f. Timeout stops at maxRetries and classifies as AI_BUSY
    let timeoutAttempts = 0;
    await assert.rejects(
      async () =>
        callGeminiAnalysisWithRetry({
          ai: {
            models: {
              generateContent: () => new Promise(() => undefined), // hangs forever
            },
          },
          symbol: 'XAUUSD',
          timeframe: 'M15',
          contextPayload: {},
          models: ['gemini-4-hydrogen'],
          attemptTimeoutMs: 15,
          baseDelayMs: 5,
          maxRetries: 2,
          cooldownMap: new Map(),
          sleep: async () => {
            timeoutAttempts += 1;
          },
          random: () => 0,
        }),
      (err) => classifyAiError(err).code === 'AI_BUSY',
    );
    assert.equal(timeoutAttempts, 2, 'Timeout retries must stop strictly at maxRetries');

    // 11g. Network error retries safely and classifies as NETWORK_ERROR
    let netAttempts = 0;
    await assert.rejects(
      async () =>
        callGeminiAnalysisWithRetry({
          ai: {
            models: {
              generateContent: async () => {
                netAttempts += 1;
                const err = new Error('fetch failed: ECONNRESET');
                (err as { code?: string }).code = 'ECONNRESET';
                throw err;
              },
            },
          },
          symbol: 'XAUUSD',
          timeframe: 'M15',
          contextPayload: {},
          models: ['gemini-4-hydrogen'],
          baseDelayMs: 5,
          maxRetries: 2,
          cooldownMap: new Map(),
          sleep: async () => undefined,
          random: () => 0,
        }),
      (err) => classifyAiError(err).code === 'NETWORK_ERROR',
    );
    assert.equal(netAttempts, 3, 'Network error retries 1 initial + 2 retries = 3 attempts max');

    // 11h. Empty/malformed JSON narrative throws validation error instead of returning fake output
    assert.throws(() => validateParsedAiNarrative(''), /EMPTY_AI_RESPONSE/);
    assert.throws(() => validateParsedAiNarrative('{bad json'), /MALFORMED_AI_JSON/);
  }

  console.log('ALL ANALYSIS REPLACEMENT, CONCURRENCY & RELIABILITY TESTS PASSED!');
}

await runSuite();
