import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiSignalResult,
  Candle,
  ChartPositionDrawing,
  Timeframe,
} from '../../src/shared/types.ts';
import {
  TIMEFRAME_SECONDS,
  applyEditedDuration,
  applyEditedPriceLevel,
  computeLogicalAnchorIndex,
  createPositionDrawingsFromSignal,
  reconcileSavedPositionDrawings,
  resetPositionDrawingLevels,
  resolveDrawingXSpan,
  resolveWinningHypotheticalDirection,
  upsertPositionDrawingsForSignal,
} from '../../src/lib/positionTool.ts';
import {
  getViewportReserves,
  placeHeaderBanner,
  placePriceLevelLabel,
  placeSmcZoneLabel,
  rectsOverlap,
  type ScreenRect,
} from '../../src/lib/positionLabelLayout.ts';
import { mergeTickIntoCandles } from '../twelveData.ts';

function makeCandles(
  count: number,
  timeframe: Timeframe,
  startSec = 1_760_000_400, // 15m/1h aligned UTC timestamp
  basePrice = 3720,
): Candle[] {
  const step = TIMEFRAME_SECONDS[timeframe];
  const out: Candle[] = [];
  let prevClose = basePrice;
  for (let i = 0; i < count; i++) {
    const t = startSec + i * step;
    const open = Number(prevClose.toFixed(2));
    const close = Number((open + (i % 3 === 0 ? 1.8 : -0.9)).toFixed(2));
    const high = Number((Math.max(open, close) + 1.2).toFixed(2));
    const low = Number((Math.min(open, close) - 1.1).toFixed(2));
    out.push({ time: t, open, high, low, close });
    prevClose = close;
  }
  return out;
}

function makeMockSignal(params: {
  id: string;
  signal: 'BUY' | 'SELL' | 'WAIT';
  timeframe: Timeframe;
  candle: Candle;
  buyScore?: number;
  sellScore?: number;
  dataStatus?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNAVAILABLE';
}): AiSignalResult {
  const { id, signal, timeframe, candle, buyScore, sellScore, dataStatus = 'LIVE' } = params;
  const p = candle.close;
  const resolvedBuyScore = buyScore ?? (signal === 'BUY' ? 84 : 48);
  const resolvedSellScore = sellScore ?? (signal === 'SELL' ? 84 : 50);
  const buyScenario = {
    direction: 'BUY' as const,
    score: resolvedBuyScore,
    confirmed: signal === 'BUY',
    supportingFactors: ['Bullish HTF alignment'],
    rejectingFactors: signal === 'BUY' ? [] : ['Wait for pullback'],
    triggerCondition: 'Break above high',
    supportingStructure: 'Bullish BOS',
    htfConfirmation: 'H4 Bullish',
    entryZone: { low: p - 1, high: p + 0.5, optimal: p },
    entryDistancePts: 0,
    entryDistancePct: 0,
    entryDistanceAtr: 0,
    stopLoss: p - 8,
    takeProfits: { tp1: p + 8, tp2: p + 16, tp3: p + 24 },
    riskRewardTp1: '1:1.00',
    riskRewardTp2: '1:2.00',
    riskRewardTp3: '1:3.00',
    rrNumeric: 2,
    invalidationLevel: p - 8,
    invalidationReason: 'Break below swing low',
    anchorLabel: 'Current candle',
    confidenceBreakdown: [],
  };
  const sellScenario = {
    direction: 'SELL' as const,
    score: resolvedSellScore,
    confirmed: signal === 'SELL',
    supportingFactors: ['Bearish HTF alignment'],
    rejectingFactors: signal === 'SELL' ? [] : ['Wait for displacement'],
    triggerCondition: 'Break below low',
    supportingStructure: 'Bearish BOS',
    htfConfirmation: 'H4 Bearish',
    entryZone: { low: p - 0.5, high: p + 1, optimal: p },
    entryDistancePts: 0,
    entryDistancePct: 0,
    entryDistanceAtr: 0,
    stopLoss: p + 8,
    takeProfits: { tp1: p - 8, tp2: p - 16, tp3: p - 24 },
    riskRewardTp1: '1:1.00',
    riskRewardTp2: '1:2.00',
    riskRewardTp3: '1:3.00',
    rrNumeric: 2,
    invalidationLevel: p + 8,
    invalidationReason: 'Break above swing high',
    anchorLabel: 'Current candle',
    confidenceBreakdown: [],
  };
  const chosen =
    signal === 'SELL'
      ? sellScenario
      : signal === 'BUY'
        ? buyScenario
        : resolvedSellScore > resolvedBuyScore
          ? sellScenario
          : buyScenario;
  const hypDir =
    signal === 'WAIT' &&
    dataStatus !== 'STALE' &&
    dataStatus !== 'UNAVAILABLE' &&
    Math.max(resolvedBuyScore, resolvedSellScore) >= 45 &&
    resolvedBuyScore !== resolvedSellScore
      ? resolvedBuyScore > resolvedSellScore
        ? 'BUY'
        : 'SELL'
      : null;
  return {
    id,
    symbol: 'XAUUSD',
    timeframe,
    generatedAt: Date.now(),
    snapshotTimestamp: candle.time * 1000,
    providerTimestamp: candle.time * 1000,
    dataStatus,
    currentPrice: p,
    analyzedPrice: p,
    signal,
    bias: signal === 'BUY' ? 'BULLISH' : signal === 'SELL' ? 'BEARISH' : 'NEUTRAL',
    isHypothetical: signal === 'WAIT',
    hypotheticalDirection: hypDir,
    setupAvailable: signal !== 'WAIT' || hypDir !== null,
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
    buyScore: buyScenario.score,
    sellScore: sellScenario.score,
    buyScenario,
    sellScenario,
    marketStructure: 'Structure summary',
    liquidityNote: 'Liquidity summary',
    priceActionNote: 'Price action summary',
    explanation: 'Explanation summary',
    multiTimeframe: [],
    anchoredCandle: {
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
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
      signalMarkerTime: candle.time,
      signalMarkerPrice: candle.close,
    },
    outcome: signal === 'WAIT' ? 'HYPOTHETICAL' : 'PENDING',
  };
}

function makeLinearCoordAdapter(
  candles: Candle[],
  visibleFromIdx: number,
  barSpacing: number,
) {
  const timeToIndex = new Map<number, number>(candles.map((c, idx) => [c.time, idx]));
  return {
    timeToCoordinate: (t: number) => {
      const idx = timeToIndex.get(t);
      if (idx === undefined) return null;
      return (idx - visibleFromIdx) * barSpacing;
    },
    logicalToCoordinate: (logical: number) => (logical - visibleFromIdx) * barSpacing,
  };
}

function runSuite() {
  console.log('Running GOLD AI PRO Candle-Anchored Position Tool tests...');

  // 1. BUY creates active LONG drawing anchored to exact forming candle
  const m15Candles = makeCandles(80, 'M15');
  const anchorCandle = m15Candles[60];
  const buySignal = makeMockSignal({
    id: 'sig-buy-1',
    signal: 'BUY',
    timeframe: 'M15',
    candle: anchorCandle,
  });
  const buyDrawings = createPositionDrawingsFromSignal(buySignal);
  assert.equal(buyDrawings.length, 1);
  assert.equal(buyDrawings[0].direction, 'BUY');
  assert.equal(buyDrawings[0].isHypothetical, false);
  assert.equal(buyDrawings[0].signalLabel, 'BUY / LONG');
  assert.equal(buyDrawings[0].anchorTime, anchorCandle.time);
  assert.equal(buyDrawings[0].anchoredCandleOhlc.close, anchorCandle.close);
  assert.ok(buyDrawings[0].stopLoss < buyDrawings[0].entry);
  assert.ok(buyDrawings[0].tp1 > buyDrawings[0].entry);
  assert.ok(buyDrawings[0].tp3 >= buyDrawings[0].tp2);

  // 2. SELL creates active SHORT drawing anchored to exact forming candle
  const sellSignal = makeMockSignal({
    id: 'sig-sell-1',
    signal: 'SELL',
    timeframe: 'M15',
    candle: m15Candles[65],
  });
  const sellDrawings = createPositionDrawingsFromSignal(sellSignal);
  assert.equal(sellDrawings.length, 1);
  assert.equal(sellDrawings[0].direction, 'SELL');
  assert.equal(sellDrawings[0].isHypothetical, false);
  assert.equal(sellDrawings[0].signalLabel, 'SELL / SHORT');
  assert.ok(sellDrawings[0].stopLoss > sellDrawings[0].entry);
  assert.ok(sellDrawings[0].tp1 < sellDrawings[0].entry);
  assert.ok(sellDrawings[0].tp3 <= sellDrawings[0].tp2);

  // 3. WAIT NEVER displays BUY and SELL hypotheticals simultaneously:
  // 3a. SELL Quality > BUY Quality (>= 45) -> ONLY SELL HYPOTHETICAL
  const waitSellHigher = makeMockSignal({
    id: 'sig-wait-sell',
    signal: 'WAIT',
    timeframe: 'M15',
    candle: m15Candles[70],
    buyScore: 48,
    sellScore: 56,
  });
  const waitSellDrawings = createPositionDrawingsFromSignal(waitSellHigher);
  assert.equal(waitSellDrawings.length, 1);
  assert.equal(waitSellDrawings[0].isHypothetical, true);
  assert.equal(waitSellDrawings[0].direction, 'SELL');
  assert.equal(waitSellDrawings[0].signalLabel, 'SELL HYPOTHETICAL — NOT ACTIVE');

  // 3b. BUY Quality > SELL Quality (>= 45) -> ONLY BUY HYPOTHETICAL
  const waitBuyHigher = makeMockSignal({
    id: 'sig-wait-buy',
    signal: 'WAIT',
    timeframe: 'M15',
    candle: m15Candles[71],
    buyScore: 61,
    sellScore: 42,
  });
  const waitBuyDrawings = createPositionDrawingsFromSignal(waitBuyHigher);
  assert.equal(waitBuyDrawings.length, 1);
  assert.equal(waitBuyDrawings[0].isHypothetical, true);
  assert.equal(waitBuyDrawings[0].direction, 'BUY');
  assert.equal(waitBuyDrawings[0].signalLabel, 'BUY HYPOTHETICAL — NOT ACTIVE');

  // 3c. Equal scores -> NO hypothetical position box
  const waitEqual = makeMockSignal({
    id: 'sig-wait-tie',
    signal: 'WAIT',
    timeframe: 'M15',
    candle: m15Candles[72],
    buyScore: 54,
    sellScore: 54,
  });
  assert.equal(resolveWinningHypotheticalDirection(waitEqual), null);
  assert.equal(createPositionDrawingsFromSignal(waitEqual).length, 0);

  // 3d. Both scores below minimum threshold (45) -> NO hypothetical position box
  const waitBothLow = makeMockSignal({
    id: 'sig-wait-low',
    signal: 'WAIT',
    timeframe: 'M15',
    candle: m15Candles[73],
    buyScore: 39,
    sellScore: 34,
  });
  assert.equal(resolveWinningHypotheticalDirection(waitBothLow), null);
  assert.equal(createPositionDrawingsFromSignal(waitBothLow).length, 0);

  // 3e. STALE / UNAVAILABLE market data -> NO position box even with high scores
  const waitStale = makeMockSignal({
    id: 'sig-wait-stale',
    signal: 'WAIT',
    timeframe: 'M15',
    candle: m15Candles[74],
    buyScore: 64,
    sellScore: 30,
    dataStatus: 'STALE',
  });
  assert.equal(createPositionDrawingsFromSignal(waitStale).length, 0);

  // 4. Zoom In/Out & Pan Left/Right strictly follow candle coordinate space (NO screen clamping)
  const box = buyDrawings[0];
  const viewportW = 800;

  // Normal view: bar 40 at left edge, barSpacing = 10 -> bar 60 at x = 200px, width = 14 * 10 = 140px
  const spanNormal = resolveDrawingXSpan({
    anchorTime: box.anchorTime,
    durationSeconds: box.durationSeconds,
    candles: m15Candles,
    viewTimeframe: 'M15',
    viewportWidthMedia: viewportW,
    coords: makeLinearCoordAdapter(m15Candles, 40, 10),
  })!;
  assert.equal(spanNormal.xStart, 200);
  assert.equal(spanNormal.xEnd, 340);
  assert.equal(spanNormal.isOnScreen, true);

  // Zoom In: barSpacing doubles from 10 to 20 -> box width doubles from 140 to 280 while anchored to bar 60
  const spanZoomIn = resolveDrawingXSpan({
    anchorTime: box.anchorTime,
    durationSeconds: box.durationSeconds,
    candles: m15Candles,
    viewTimeframe: 'M15',
    viewportWidthMedia: viewportW,
    coords: makeLinearCoordAdapter(m15Candles, 50, 20),
  })!;
  assert.equal(spanZoomIn.xStart, 200);
  assert.equal(spanZoomIn.xEnd - spanZoomIn.xStart, 280);

  // Pan Left so bar 60 scrolls completely off-screen left (visibleFromIdx = 80 -> bar 60 at -200px, end at -60px)
  const spanOffLeft = resolveDrawingXSpan({
    anchorTime: box.anchorTime,
    durationSeconds: box.durationSeconds,
    candles: m15Candles,
    viewTimeframe: 'M15',
    viewportWidthMedia: viewportW,
    coords: makeLinearCoordAdapter(m15Candles, 80, 10),
  })!;
  assert.ok(spanOffLeft.xStart < 0 && spanOffLeft.xEnd < 0);
  assert.equal(spanOffLeft.isOnScreen, false);

  // Pan partially off-screen left (visibleFromIdx = 65 -> bar 60 at -50px, end at +90px) -> extends cleanly past left edge
  const spanPartialLeft = resolveDrawingXSpan({
    anchorTime: box.anchorTime,
    durationSeconds: box.durationSeconds,
    candles: m15Candles,
    viewTimeframe: 'M15',
    viewportWidthMedia: viewportW,
    coords: makeLinearCoordAdapter(m15Candles, 65, 10),
  })!;
  assert.equal(spanPartialLeft.xStart, -50);
  assert.equal(spanPartialLeft.xEnd, 90);
  assert.equal(spanPartialLeft.isOnScreen, true);

  // Pan Right so bar 60 scrolls completely off-screen right (visibleFromIdx = -30 -> bar 60 at 900px > 800px)
  const spanOffRight = resolveDrawingXSpan({
    anchorTime: box.anchorTime,
    durationSeconds: box.durationSeconds,
    candles: m15Candles,
    viewTimeframe: 'M15',
    viewportWidthMedia: viewportW,
    coords: makeLinearCoordAdapter(m15Candles, -30, 10),
  })!;
  assert.ok(spanOffRight.xStart > viewportW);
  assert.equal(spanOffRight.isOnScreen, false);

  // 5. Live WebSocket ticks & new candle rollover preserve existing drawing anchor untouched
  const rolledCandles = m15Candles.map((c) => ({ ...c }));
  const latestTime = rolledCandles[rolledCandles.length - 1].time;
  const rolloverBucket = mergeTickIntoCandles(
    rolledCandles,
    'M15',
    3755.4,
    latestTime + 905,
  );
  assert.ok(rolloverBucket !== null);
  assert.equal(rolledCandles.length, m15Candles.length + 1);
  const spanAfterRollover = resolveDrawingXSpan({
    anchorTime: box.anchorTime,
    durationSeconds: box.durationSeconds,
    candles: rolledCandles,
    viewTimeframe: 'M15',
    viewportWidthMedia: viewportW,
    coords: makeLinearCoordAdapter(rolledCandles, 40, 10),
  })!;
  // Anchor stays pinned to bar 60 (exact same candle!) even after new candles append
  assert.equal(spanAfterRollover.xStart, 200);
  assert.equal(spanAfterRollover.startLogical, 60);

  // 6. Cross-timeframe mapping: M15 anchor maps accurately onto M5, H1, and D1 bars without changing anchorTime
  const baseMidnight = 1_760_054_400; // exact UTC midnight 00:00
  const m15AlignedCandles = makeCandles(40, 'M15', baseMidnight);
  const anchor1015 = m15AlignedCandles[5]; // base + 75m (1h15m after midnight)
  const h1Candles = makeCandles(12, 'H1', baseMidnight);
  const h1Logical = computeLogicalAnchorIndex(anchor1015.time, h1Candles, 'H1');
  assert.equal(h1Logical, 1); // Contained in H1 bar #1 [base+1h, base+2h)

  const m5Candles = makeCandles(120, 'M5', baseMidnight);
  const m5Logical = computeLogicalAnchorIndex(anchor1015.time, m5Candles, 'M5');
  assert.equal(m5Logical, 15); // 75m / 5m = exact M5 bar #15!

  // 7. Deduplication: repeated Analyze on same candle updates without duplicate; different candle keeps both
  let drawings: ChartPositionDrawing[] = [];
  drawings = upsertPositionDrawingsForSignal(drawings, buySignal);
  assert.equal(drawings.length, 1);
  const repeatedSameCandle = makeMockSignal({
    id: 'sig-buy-retry-same-candle',
    signal: 'BUY',
    timeframe: 'M15',
    candle: anchorCandle,
  });
  drawings = upsertPositionDrawingsForSignal(drawings, repeatedSameCandle);
  assert.equal(drawings.length, 1);
  assert.equal(drawings[0].analysisId, 'sig-buy-retry-same-candle');

  drawings = upsertPositionDrawingsForSignal(drawings, sellSignal);
  assert.equal(drawings.length, 2); // Both different candles preserved!

  // 8. Interactive level drag editing + clamping + R:R recalculation + Reset
  const editedSl = applyEditedPriceLevel(drawings[0], 'sl', drawings[0].entry + 12, 2);
  assert.equal(editedSl.stopLoss, drawings[0].entry + 12);
  assert.equal(editedSl.manuallyAdjusted, true);
  assert.equal(editedSl.anchorTime, drawings[0].anchorTime); // Anchor invariant!

  // Attempt dragging BUY SL above entry (invalid!) -> clamped safely below entry
  const editedBuySlInvalid = applyEditedPriceLevel(buyDrawings[0], 'sl', buyDrawings[0].entry + 50, 2);
  assert.ok(editedBuySlInvalid.stopLoss < editedBuySlInvalid.entry);

  // Drag right edge width
  const resized = applyEditedDuration(buyDrawings[0], 82, 60, 'M15');
  assert.equal(resized.durationBars, 22);
  assert.equal(resized.endTime, resized.anchorTime + 22 * 900);

  const reset = resetPositionDrawingLevels(editedBuySlInvalid);
  assert.equal(reset.stopLoss, buyDrawings[0].stopLoss);
  assert.equal(reset.manuallyAdjusted, false);

  // 9. Static regression check: SmcZonesPrimitive must NEVER clamp position box X to viewport fallback 0.45
  const primitiveSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SmcZonesPrimitive.ts'),
    'utf8',
  );
  assert.equal(primitiveSrc.includes('widthPx * 0.45'), false);
  assert.equal(primitiveSrc.includes('desiredBoxMediaWidth'), false);

  // 10. Single higher-scoring hypothetical remains cleanly anchored across M15, H1, D1, and legacy dual localStorage drawings reconcile to 1
  for (const tf of ['M15', 'H1', 'D1'] as Timeframe[]) {
    const tfCandles = makeCandles(30, tf, baseMidnight);
    const tfAnchor = tfCandles[20];
    const tfWait = makeMockSignal({
      id: `wait-${tf}`,
      signal: 'WAIT',
      timeframe: 'M15',
      candle: tfAnchor,
      buyScore: 59,
      sellScore: 47,
    });
    const drawingsTf = createPositionDrawingsFromSignal(tfWait);
    assert.equal(drawingsTf.length, 1);
    assert.equal(drawingsTf[0].direction, 'BUY');
    const coords = makeLinearCoordAdapter(tfCandles, 0, 9);
    const span = resolveDrawingXSpan({
      anchorTime: drawingsTf[0].anchorTime,
      durationSeconds: drawingsTf[0].durationSeconds,
      boxOffsetSeconds: (drawingsTf[0].boxOffsetBars ?? 0) * TIMEFRAME_SECONDS[drawingsTf[0].originTimeframe],
      candles: tfCandles,
      viewTimeframe: tf,
      viewportWidthMedia: 900,
      coords,
    })!;
    assert.ok(span.xEnd > span.xStart, `Single hypothetical spans cleanly on ${tf}`);
  }

  // Legacy dual hypotheticals saved in localStorage reconcile down to ONLY the higher-scoring one
  const legacyDual = [
    { ...waitSellDrawings[0], id: 'pos-sig-wait-sell-HYP-BUY', direction: 'BUY' as const, signalLabel: 'BUY HYPOTHETICAL — NOT ACTIVE' },
    waitSellDrawings[0],
  ];
  const reconciled = reconcileSavedPositionDrawings(legacyDual, [waitSellHigher]);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].direction, 'SELL');

  // 11. 2D Label Collision Solver guarantees zero overlapping labels & zero boundary clipping on Desktop & Mobile iPhone
  for (const vp of [
    { name: 'Desktop', w: 1100, h: 540, barSpacing: 9 },
    { name: 'iPhone', w: 375, h: 430, barSpacing: 7 },
  ]) {
    const reserves = getViewportReserves(vp.w, false);
    const placed: ScreenRect[] = [];
    // Simulate visible candles occupying left 65% of chart width
    const candleObs: ScreenRect[] = [];
    const candleCount = Math.floor((vp.w * 0.65) / vp.barSpacing);
    for (let i = 0; i < candleCount; i++) {
      const cx = 12 + i * vp.barSpacing;
      candleObs.push({
        x1: cx - 3,
        y1: vp.h * 0.35 + (i % 5) * 6,
        x2: cx + 3,
        y2: vp.h * 0.62 + (i % 4) * 5,
      });
    }
    const livePriceY = Math.round(vp.h * 0.50);

    // Single winning hypothetical box in right whitespace + SMC zone
    const hypLane = { x1: Math.round(vp.w * 0.68), x2: Math.round(vp.w * 0.94) };
    const headerW = vp.w < 560 ? 104 : 164;
    const headerH = vp.w < 560 ? 15 : 17;
    const hRect = placeHeaderBanner({
      xStart: hypLane.x1,
      xEnd: hypLane.x2,
      boxTopY: Math.round(vp.h * 0.28),
      boxBottomY: Math.round(vp.h * 0.72),
      bannerWidth: headerW,
      bannerHeight: headerH,
      viewportWidth: vp.w,
      viewportHeight: vp.h,
      reserves,
      placed,
      candles: candleObs,
      livePriceY,
    });
    assert.ok(hRect, `${vp.name} header must place cleanly`);
    placed.push(hRect);

    const levelYs = [
      Math.round(vp.h * 0.50), // Entry right on live price line!
      Math.round(vp.h * 0.62), // SL
      Math.round(vp.h * 0.32), // TP3
      Math.round(vp.h * 0.41), // TP1
      Math.round(vp.h * 0.37), // TP2 tight near TP1!
    ];
    for (let li = 0; li < levelYs.length; li++) {
      const yTarget = levelYs[li];
      const isEntry = li === 0;
      const labelWidth = isEntry
        ? vp.w < 560
          ? 100
          : 120
        : vp.w < 560
          ? 56
          : 84;
      const res = placePriceLevelLabel({
        xStart: hypLane.x1,
        xEnd: hypLane.x2,
        yTarget,
        labelWidth,
        labelHeight: vp.w < 560 ? 13 : 15,
        viewportWidth: vp.w,
        viewportHeight: vp.h,
        reserves,
        placed,
        candles: candleObs,
        livePriceY,
        avoidCandlesStrictly: false,
      });
      if (res) {
        placed.push(res.rect);
      }
    }

    const smcLabel = placeSmcZoneLabel({
      x1: Math.round(vp.w * 0.4),
      x2: vp.w - reserves.rightPx,
      zoneTopY: Math.round(vp.h * 0.74),
      zoneBottomY: Math.round(vp.h * 0.84),
      labelWidth: 68,
      labelHeight: 14,
      viewportWidth: vp.w,
      viewportHeight: vp.h,
      reserves,
      placed,
      candles: candleObs,
      livePriceY,
    });
    if (smcLabel) placed.push(smcLabel);

    // Assert ZERO overlap across all placed rects and ZERO boundary/OHLC clipping!
    assert.ok(placed.length >= 6, `${vp.name} should place multiple clear labels`);
    for (let i = 0; i < placed.length; i++) {
      const r = placed[i];
      assert.ok(r.x1 >= reserves.leftPx, `${vp.name} label clipped left`);
      assert.ok(r.x2 <= vp.w - reserves.rightPx, `${vp.name} label clipped right price scale`);
      assert.ok(r.y1 >= reserves.topPx, `${vp.name} label overlapped OHLC top bar`);
      assert.ok(r.y2 <= vp.h - reserves.bottomPx, `${vp.name} label clipped bottom`);
      for (let j = i + 1; j < placed.length; j++) {
        assert.equal(
          rectsOverlap(r, placed[j], 1),
          false,
          `${vp.name} labels ${i} and ${j} overlapped!`,
        );
      }
    }
  }

  // 12. Regression check: TradingChart uses explicit BUY ENTRY / SELL ENTRY (no H-E/HYP E) and keeps details sheet outside normal chart
  const chartSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/TradingChart.tsx'),
    'utf8',
  );
  assert.equal(chartSrc.includes("'H-'"), false, 'Ambiguous H- prefix must not exist');
  assert.equal(chartSrc.includes("'HYP E'"), false, 'Ambiguous HYP E label must not exist');
  assert.ok(chartSrc.includes("'BUY ENTRY'"), 'BUY ENTRY label must exist');
  assert.ok(chartSrc.includes("'SELL ENTRY'"), 'SELL ENTRY label must exist');
  assert.ok(
    chartSrc.includes('renderPositionDetailsSheet(false)'),
    'Non-fullscreen below-chart collapsible sheet must exist',
  );
  assert.ok(
    chartSrc.includes('renderPositionDetailsSheet(true)'),
    'Fullscreen floating details sheet must exist',
  );

  // 13. Regression check: Dedicated CHART ONLY mode preserves live chart & controls cleanly
  const appSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/App.tsx'),
    'utf8',
  );
  const terminalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/TerminalView.tsx'),
    'utf8',
  );
  assert.ok(chartSrc.includes('CHART ONLY'), 'CHART ONLY button label must exist');
  assert.ok(
    chartSrc.includes('Close Chart Only mode'),
    'Chart Only close button must exist',
  );
  assert.ok(
    chartSrc.includes('preservedLogicalRangeRef'),
    'Chart Only mode must preserve visible logical zoom/pan range',
  );
  assert.ok(
    chartSrc.includes('CrosshairMode.Magnet'),
    'Chart Only mode must support crosshair mode toggle',
  );
  assert.ok(
    chartSrc.includes('handleZoomStep'),
    'Chart Only mode must expose zoom in/out controls',
  );
  assert.ok(
    chartSrc.includes('handleTogglePriceAutoScale'),
    'Full View must expose Auto price scale toggle for manual vertical price scroll',
  );
  assert.ok(
    chartSrc.includes('vertTouchDrag: activeFullRef.current') &&
      chartSrc.includes('vertTouchDrag: activeFull'),
    'Full View must enable vertTouchDrag instead of hardcoding false',
  );
  assert.ok(
    chartSrc.includes("activeFull ? 'touch-none'"),
    'Full View chart container must apply touch-action: none so pinch and axis drags are not blocked',
  );
  assert.ok(
    chartSrc.includes('!ev.isPrimary') && chartSrc.includes('isInsideMainPane(x, y)'),
    'Position Tool pointer handler must not intercept multi-touch pinch or axis drags',
  );
  assert.ok(
    chartSrc.includes('pinch: true') && chartSrc.includes('mouseWheel: true'),
    'Chart must preserve pinch and mouseWheel zoom options',
  );
  assert.ok(
    appSrc.includes("html.style.overflow = 'hidden'"),
    'App.tsx must lock background scroll during Chart Only mode',
  );
  assert.ok(
    appSrc.includes('{!chartOnly && (') &&
      terminalSrc.includes('{!chartOnly && ('),
    'App.tsx and TerminalView.tsx must hide nav and dashboard panels in Chart Only mode',
  );

  console.log('ALL 13 CANDLE-ANCHORED POSITION TOOL, MOBILE PANEL & FULL VIEW INTERACTION SCENARIOS PASSED.');
}

runSuite();
