import assert from 'node:assert/strict';
import type { Candle, MultiTimeframeBias } from '../../src/shared/types.ts';
import { computeIndicators } from '../indicators.ts';
import { analyzeSmcStructures } from '../smcEngine.ts';
import {
  computeDeterministicSnapshotId,
  evaluateDirectionalScenario,
  selectDirectionNeutralSignal,
} from '../directionalEngine.ts';
import { evaluateMtfHierarchy } from '../mtfEngine.ts';
import { mergeTickIntoCandles, type SynchronizedTimeframeSnapshot } from '../twelveData.ts';

function buildBullishTrendCandles(count = 260): Candle[] {
  const startSec = 1_760_000_000 - (1_760_000_000 % 900);
  const candles: Candle[] = [];
  let price = 2500;

  // Build steady HH/HL oscillations (period 18: 12 bars up, 6 bars down)
  // finishing with a pullback low at ~count-11, displacement FVG+OB at count-7..count-5,
  // shallow retest at count-3, and bullish BOS continuation at count-2..count-1.
  for (let i = 0; i < count; i++) {
    const time = startSec + i * 900;
    const prev = price;
    let delta: number;
    let wickPad = 0.7;

    if (i < count - 20) {
      const phase = i % 18;
      if (phase < 12) delta = 1.65;
      else delta = -2.1;
    } else {
      const tailIdx = i - (count - 20);
      // 0..3: swing high peak, 4..10: pullback forming HL swing,
      // 11..14: push and minor pause, 15: bearish OB candle,
      // 16..17: bullish FVG+OB displacement breaking prior swing high (BOS),
      // 18..19: tight continuation staying within 1.2 ATR of the OB/FVG
      const tailDeltas = [
        2.0, 2.2, 2.5, 1.8, // swing high peak around tailIdx=3
        -1.5, -1.6, -1.7, -1.4, -1.2, -1.0, -0.8, // clean HL pullback
        1.4, 1.5, 1.3, 1.2, // approach
        -1.1, // bearish OB candle (tailIdx=15)
        2.6, 2.8, // bullish displacement leaving FVG+OB & breaking swing high (tailIdx=16..17)
        -0.6, 1.1, // controlled retest & bullish BOS hold within 1.2 ATR of FVG/OB (tailIdx=18..19)
      ];
      delta = tailDeltas[tailIdx] ?? 1.5;
      if (tailIdx === 16 || tailIdx === 17) wickPad = 0.25;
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

function buildSidewaysCandles(count = 260): Candle[] {
  const startSec = 1_760_000_000 - (1_760_000_000 % 900);
  const candles: Candle[] = [];
  const center = 3000;

  for (let i = 0; i < count; i++) {
    const time = startSec + i * 900;
    const wavePrev = Math.sin((i - 1) * 0.45) * 4.5;
    const waveCurr = Math.sin(i * 0.45) * 4.5;
    const open = Number((center + wavePrev).toFixed(2));
    const close = Number((center + waveCurr).toFixed(2));
    const high = Number((Math.max(open, close) + 1.2).toFixed(2));
    const low = Number((Math.min(open, close) - 1.2).toFixed(2));
    candles.push({ time, open, high, low, close });
  }
  return candles;
}

function runSuite() {
  console.log('Running GOLD AI PRO directional neutrality & WebSocket candle tests...');

  // 1. Bullish vs Exact-Mirrored Bearish Symmetry Proof
  const bullCandles = buildBullishTrendCandles();
  const bearCandles = mirrorCandlesHorizontally(bullCandles, 6000);

  const bullInd = computeIndicators(bullCandles);
  const bullSmc = analyzeSmcStructures(bullCandles, bullInd);
  const bullMtf: MultiTimeframeBias[] = [
    { timeframe: 'M15', trend: 'BULLISH', emaAlignment: 'EMA20 > EMA50', rsi: bullInd.latestRsi, structure: 'HH/HL' },
    { timeframe: 'H1', trend: 'BULLISH', emaAlignment: 'EMA20 > EMA50', rsi: 59, structure: 'BOS+' },
    { timeframe: 'H4', trend: 'BULLISH', emaAlignment: 'EMA20 > EMA50', rsi: 61, structure: 'Uptrend' },
  ];

  const bearInd = computeIndicators(bearCandles);
  const bearSmc = analyzeSmcStructures(bearCandles, bearInd);
  const bearMtf: MultiTimeframeBias[] = [
    { timeframe: 'M15', trend: 'BEARISH', emaAlignment: 'EMA20 < EMA50', rsi: bearInd.latestRsi, structure: 'LH/LL' },
    { timeframe: 'H1', trend: 'BEARISH', emaAlignment: 'EMA20 < EMA50', rsi: 41, structure: 'BOS-' },
    { timeframe: 'H4', trend: 'BEARISH', emaAlignment: 'EMA20 < EMA50', rsi: 39, structure: 'Downtrend' },
  ];

  const bullCaseBuy = evaluateDirectionalScenario({
    direction: 'BUY',
    candles: bullCandles,
    indicators: bullInd,
    smc: bullSmc,
    multiTimeframe: bullMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const bullCaseSell = evaluateDirectionalScenario({
    direction: 'SELL',
    candles: bullCandles,
    indicators: bullInd,
    smc: bullSmc,
    multiTimeframe: bullMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const bullDecision = selectDirectionNeutralSignal({
    buy: bullCaseBuy,
    sell: bullCaseSell,
    multiTimeframe: bullMtf,
    indicators: bullInd,
    smc: bullSmc,
  });

  const bearCaseBuy = evaluateDirectionalScenario({
    direction: 'BUY',
    candles: bearCandles,
    indicators: bearInd,
    smc: bearSmc,
    multiTimeframe: bearMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const bearCaseSell = evaluateDirectionalScenario({
    direction: 'SELL',
    candles: bearCandles,
    indicators: bearInd,
    smc: bearSmc,
    multiTimeframe: bearMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const bearDecision = selectDirectionNeutralSignal({
    buy: bearCaseBuy,
    sell: bearCaseSell,
    multiTimeframe: bearMtf,
    indicators: bearInd,
    smc: bearSmc,
  });

  console.log(
    `  Bullish dataset -> BUY ${bullCaseBuy.score}/100 (confirmed=${bullCaseBuy.confirmed}) vs SELL ${bullCaseSell.score}/100 -> Signal: ${bullDecision.signal}`,
  );
  console.log(
    `  Mirrored Bearish dataset -> SELL ${bearCaseSell.score}/100 (confirmed=${bearCaseSell.confirmed}) vs BUY ${bearCaseBuy.score}/100 -> Signal: ${bearDecision.signal}`,
  );

  // Strict zero-bias assertion on exact mirrored market structures:
  assert.equal(
    bearCaseSell.score,
    bullCaseBuy.score,
    `Expected exact symmetry: bear SELL score (${bearCaseSell.score}) must equal bull BUY score (${bullCaseBuy.score})`,
  );
  assert.equal(
    bearCaseBuy.score,
    bullCaseSell.score,
    `Expected exact symmetry: bear BUY score (${bearCaseBuy.score}) must equal bull SELL score (${bullCaseSell.score})`,
  );
  assert.equal(
    bullDecision.signal,
    'BUY',
    `Bullish trend should confirm BUY (got ${bullDecision.signal}, score=${bullCaseBuy.score}, atrDist=${bullCaseBuy.entryDistanceAtr}, rsi=${bullInd.latestRsi}, macdHist=${bullInd.latestMacd?.histogram}, rejects=${JSON.stringify(bullCaseBuy.rejectingFactors)}, breakdown=${JSON.stringify(bullCaseBuy.confidenceBreakdown)})`,
  );
  assert.equal(
    bearDecision.signal,
    'SELL',
    `Exact mirrored Bearish trend should confirm SELL (got ${bearDecision.signal}, score=${bearCaseSell.score}, rejects=${JSON.stringify(bearCaseSell.rejectingFactors)})`,
  );

  // Verify SELL levels geometry & R:R
  assert.ok(bearCaseSell.stopLoss > bearCaseSell.entryZone.optimal, 'SELL SL must be above entry');
  assert.ok(bearCaseSell.takeProfits.tp1 < bearCaseSell.entryZone.optimal, 'SELL TP1 must be below entry');
  assert.ok(bearCaseSell.takeProfits.tp2 < bearCaseSell.takeProfits.tp1, 'SELL TP2 must be below TP1');
  assert.ok(bearCaseSell.takeProfits.tp3 < bearCaseSell.takeProfits.tp2, 'SELL TP3 must be below TP2');
  assert.ok(bearCaseSell.rrNumeric >= 1.5, 'Confirmed SELL R:R must be >= 1.5');
  assert.ok(bearCaseSell.invalidationLevel > bearCaseSell.entryZone.optimal, 'SELL invalidation must be above entry');

  // 2. Sideways / Choppy market -> WAIT + both hypothetical setups present
  const sideCandles = buildSidewaysCandles();
  const sideInd = computeIndicators(sideCandles);
  const sideSmc = analyzeSmcStructures(sideCandles, sideInd);
  const sideMtf: MultiTimeframeBias[] = [
    { timeframe: 'M15', trend: 'NEUTRAL', emaAlignment: 'Flat / Choppy', rsi: sideInd.latestRsi, structure: 'Rangebound' },
    { timeframe: 'H1', trend: 'NEUTRAL', emaAlignment: 'Flat / Choppy', rsi: 50, structure: 'Rangebound' },
    { timeframe: 'H4', trend: 'NEUTRAL', emaAlignment: 'Flat / Choppy', rsi: 51, structure: 'Rangebound' },
  ];

  const sideBuy = evaluateDirectionalScenario({
    direction: 'BUY',
    candles: sideCandles,
    indicators: sideInd,
    smc: sideSmc,
    multiTimeframe: sideMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const sideSell = evaluateDirectionalScenario({
    direction: 'SELL',
    candles: sideCandles,
    indicators: sideInd,
    smc: sideSmc,
    multiTimeframe: sideMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const sideDecision = selectDirectionNeutralSignal({
    buy: sideBuy,
    sell: sideSell,
    multiTimeframe: sideMtf,
    indicators: sideInd,
    smc: sideSmc,
  });

  console.log(
    `  Sideways dataset -> BUY ${sideBuy.score}/100 vs SELL ${sideSell.score}/100 -> Signal: ${sideDecision.signal}`,
  );
  assert.equal(sideDecision.signal, 'WAIT', 'Sideways market must remain WAIT');
  assert.equal(
    sideDecision.hypotheticalDirection,
    null,
    'When both BUY and SELL scores are below minimum threshold (45), hypotheticalDirection must be null (no chart box)',
  );
  assert.ok(sideDecision.waitReasons.length > 0, 'Sideways WAIT must explain why');
  assert.ok(sideBuy.rejectingFactors.length > 0, 'Sideways BUY must list rejecting factors');
  assert.ok(sideSell.rejectingFactors.length > 0, 'Sideways SELL must list rejecting factors');

  // 3. Conflicting Multi-Timeframe condition -> WAIT (even when LTF looks bullish), showing ONLY higher-scoring hypothetical
  const conflictMtf: MultiTimeframeBias[] = [
    { timeframe: 'M15', trend: 'BULLISH', emaAlignment: 'EMA20 > EMA50', rsi: bullInd.latestRsi, structure: 'HH/HL' },
    { timeframe: 'H1', trend: 'BEARISH', emaAlignment: 'EMA20 < EMA50', rsi: 40, structure: 'BOS-' },
    { timeframe: 'H4', trend: 'BEARISH', emaAlignment: 'EMA20 < EMA50', rsi: 38, structure: 'Downtrend' },
  ];
  const conflictBuy = evaluateDirectionalScenario({
    direction: 'BUY',
    candles: bullCandles,
    indicators: bullInd,
    smc: bullSmc,
    multiTimeframe: conflictMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const conflictSell = evaluateDirectionalScenario({
    direction: 'SELL',
    candles: bullCandles,
    indicators: bullInd,
    smc: bullSmc,
    multiTimeframe: conflictMtf,
    decimals: 2,
    dataFreshness: 'LIVE',
  });
  const conflictDecision = selectDirectionNeutralSignal({
    buy: conflictBuy,
    sell: conflictSell,
    multiTimeframe: conflictMtf,
    indicators: bullInd,
    smc: bullSmc,
  });

  console.log(
    `  Conflicting MTF dataset -> BUY ${conflictBuy.score}/100 vs SELL ${conflictSell.score}/100 -> Signal: ${conflictDecision.signal} (hyp=${conflictDecision.hypotheticalDirection})`,
  );
  assert.equal(conflictDecision.signal, 'WAIT', 'Conflicting HTF vs LTF must remain WAIT');
  assert.equal(
    conflictDecision.hypotheticalDirection,
    'BUY',
    'When WAIT with BUY 52 > SELL 41 (>= 45), only BUY hypothetical should be selected',
  );
  assert.ok(
    conflictDecision.waitReasons.some((r) => r.includes('conflicts with')),
    'Conflict WAIT reason must cite the conflicting timeframes',
  );

  // 3b. Explicit BUY higher vs SELL higher vs Equal Scores vs Both Scores Low vs High-Score Unconfirmed Safety
  const waitBuyHigher = selectDirectionNeutralSignal({
    buy: { ...conflictBuy, score: 62, confirmed: false },
    sell: { ...conflictSell, score: 49, confirmed: false },
    multiTimeframe: conflictMtf,
    indicators: bullInd,
    smc: bullSmc,
  });
  assert.equal(waitBuyHigher.signal, 'WAIT');
  assert.equal(waitBuyHigher.hypotheticalDirection, 'BUY');

  const waitSellHigher = selectDirectionNeutralSignal({
    buy: { ...conflictBuy, score: 44, confirmed: false },
    sell: { ...conflictSell, score: 59, confirmed: false },
    multiTimeframe: conflictMtf,
    indicators: bullInd,
    smc: bullSmc,
  });
  assert.equal(waitSellHigher.signal, 'WAIT');
  assert.equal(waitSellHigher.hypotheticalDirection, 'SELL');

  // Equal scores (>= 45) -> neither leads -> WAIT with NO position box (hypotheticalDirection = null)
  const waitEqualScores = selectDirectionNeutralSignal({
    buy: { ...conflictBuy, score: 54, confirmed: false },
    sell: { ...conflictSell, score: 54, confirmed: false },
    multiTimeframe: conflictMtf,
    indicators: bullInd,
    smc: bullSmc,
  });
  assert.equal(waitEqualScores.signal, 'WAIT');
  assert.equal(waitEqualScores.hypotheticalDirection, null);

  // High score alone without confirmation never forces BUY or SELL
  const highScoreUnconfirmed = selectDirectionNeutralSignal({
    buy: { ...conflictBuy, score: 78, confirmed: false },
    sell: { ...conflictSell, score: 31, confirmed: false },
    multiTimeframe: conflictMtf,
    indicators: bullInd,
    smc: bullSmc,
  });
  assert.equal(highScoreUnconfirmed.signal, 'WAIT');
  assert.equal(highScoreUnconfirmed.hypotheticalDirection, 'BUY');

  // 4. Stale / Unavailable data never confirms BUY or SELL and displays NO hypothetical box
  const staleBuy = evaluateDirectionalScenario({
    direction: 'BUY',
    candles: bullCandles,
    indicators: bullInd,
    smc: bullSmc,
    multiTimeframe: bullMtf,
    decimals: 2,
    dataFreshness: 'STALE',
  });
  assert.equal(staleBuy.confirmed, false, 'Stale feed must block active trade confirmation');
  const staleDecision = selectDirectionNeutralSignal({
    buy: { ...bullCaseBuy, score: 75, confirmed: false },
    sell: { ...bullCaseSell, score: 25, confirmed: false },
    multiTimeframe: bullMtf,
    indicators: bullInd,
    smc: bullSmc,
    dataFreshness: 'STALE',
  });
  assert.equal(staleDecision.signal, 'WAIT');
  assert.equal(staleDecision.hypotheticalDirection, null);

  // 5. UTC Boundary Tick-to-Candle Builder across timeframes (M1, M15, H1, D1)
  const tfPeriods: Array<{ tf: 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1'; sec: number }> = [
    { tf: 'M1', sec: 60 },
    { tf: 'M5', sec: 300 },
    { tf: 'M15', sec: 900 },
    { tf: 'M30', sec: 1800 },
    { tf: 'H1', sec: 3600 },
    { tf: 'H4', sec: 14400 },
    { tf: 'D1', sec: 86400 },
  ];

  for (const { tf, sec } of tfPeriods) {
    const baseBucket = 1_760_054_400; // exact UTC midnight 00:00:00 (divisible by 86400 and all sub-TFs)
    const series: Candle[] = [
      { time: baseBucket - sec, open: 3000, high: 3002, low: 2998, close: 3001 },
      { time: baseBucket, open: 3001, high: 3003, low: 3000, close: 3002 },
    ];
    const originalClosed = { ...series[0] };

    // Out-of-order past tick must be ignored without touching completed bar
    const ignored = mergeTickIntoCandles(series, tf, 3500, baseBucket - 1);
    assert.equal(ignored, null, `${tf}: out-of-order past tick must be ignored`);
    assert.deepEqual(series[0], originalClosed, `${tf}: completed historical bar must remain immutable`);

    // Same-bucket tick updates forming bar high/low/close only
    const sameBucket = mergeTickIntoCandles(series, tf, 3005.5, baseBucket + Math.floor(sec / 2));
    assert.equal(sameBucket, baseBucket);
    assert.equal(series.length, 2);
    assert.equal(series[1].open, 3001);
    assert.equal(series[1].high, 3005.5);
    assert.equal(series[1].low, 3000);
    assert.equal(series[1].close, 3005.5);
    assert.deepEqual(series[0], originalClosed);

    // Next-bucket tick locks previous bar and opens new forming bar
    const nextBucketTs = baseBucket + sec + 5;
    const nextBucket = mergeTickIntoCandles(series, tf, 2999.25, nextBucketTs);
    assert.equal(nextBucket, baseBucket + sec);
    assert.equal(series.length, 3);
    assert.deepEqual(series[2], {
      time: baseBucket + sec,
      open: 2999.25,
      high: 2999.25,
      low: 2999.25,
      close: 2999.25,
    });
    assert.equal(series[1].close, 3005.5, `${tf}: locked bar close must not change on new bucket`);
  }

  // 6. Near S1/R1 anchor priority over extended (>1.8x ATR) OB/FVG (symmetric BUY vs SELL)
  {
    const spotPrice = bullCandles[bullCandles.length - 1].close;
    const atr = bullInd.atr14 ?? 2.5;
    const customBullSmc = {
      ...bullSmc,
      fairValueGaps: [
        {
          id: 'far-fvg-bull',
          type: 'FVG_BULL' as const,
          label: 'FVG+',
          bottom: spotPrice - atr * 4.2,
          top: spotPrice - atr * 3.8,
          startTime: bullCandles[bullCandles.length - 20].time,
          mitigated: false,
        },
      ],
      orderBlocks: [],
      supportResistance: [
        {
          id: 'near-sup-1',
          type: 'SUPPORT' as const,
          price: Number((spotPrice - atr * 0.7).toFixed(2)),
          label: 'S1',
        },
      ],
    };

    const nearAnchorBuy = evaluateDirectionalScenario({
      direction: 'BUY',
      candles: bullCandles,
      indicators: bullInd,
      smc: customBullSmc,
      multiTimeframe: bullMtf,
      decimals: 2,
      dataFreshness: 'LIVE',
    });
    assert.ok(
      nearAnchorBuy.entryDistanceAtr <= 1.8,
      `Expected nearby S1 support (<=1.8x ATR) instead of 4x ATR FVG, got ${nearAnchorBuy.entryDistanceAtr}x ATR (${nearAnchorBuy.anchorLabel})`,
    );
    assert.ok(nearAnchorBuy.anchorLabel.includes('S1'), `Expected S1 anchor, got ${nearAnchorBuy.anchorLabel}`);

    // Exact mirrored SELL case
    const bearSpot = bearCandles[bearCandles.length - 1].close;
    const bearAtr = bearInd.atr14 ?? 2.5;
    const customBearSmc = {
      ...bearSmc,
      fairValueGaps: [
        {
          id: 'far-fvg-bear',
          type: 'FVG_BEAR' as const,
          label: 'FVG-',
          bottom: bearSpot + bearAtr * 3.8,
          top: bearSpot + bearAtr * 4.2,
          startTime: bearCandles[bearCandles.length - 20].time,
          mitigated: false,
        },
      ],
      orderBlocks: [],
      supportResistance: [
        {
          id: 'near-res-1',
          type: 'RESISTANCE' as const,
          price: Number((bearSpot + bearAtr * 0.7).toFixed(2)),
          label: 'R1',
        },
      ],
    };
    const nearAnchorSell = evaluateDirectionalScenario({
      direction: 'SELL',
      candles: bearCandles,
      indicators: bearInd,
      smc: customBearSmc,
      multiTimeframe: bearMtf,
      decimals: 2,
      dataFreshness: 'LIVE',
    });
    assert.ok(
      nearAnchorSell.entryDistanceAtr <= 1.8,
      `Expected nearby R1 resistance (<=1.8x ATR) instead of 4x ATR FVG, got ${nearAnchorSell.entryDistanceAtr}x ATR (${nearAnchorSell.anchorLabel})`,
    );
    assert.ok(nearAnchorSell.anchorLabel.includes('R1'), `Expected R1 anchor, got ${nearAnchorSell.anchorLabel}`);
  }

  // 7. SignalDiagnostics accuracy across BUY, SELL, and WAIT (including >64 score capped to 64/100)
  {
    assert.equal(bullDecision.diagnostics.buyScore, bullCaseBuy.score);
    assert.equal(bullDecision.diagnostics.sellScore, bullCaseSell.score);
    assert.equal(bullDecision.diagnostics.setupQualityCapped, false);
    assert.equal(bullDecision.diagnostics.conditionsFailed.length, 0);
    assert.ok(bullDecision.diagnostics.conditionsPassed.length >= 9);
    assert.equal(bullDecision.diagnostics.exactWaitReason, null);

    assert.equal(bearDecision.diagnostics.sellScore, bullDecision.diagnostics.buyScore);
    assert.equal(bearDecision.diagnostics.buyScore, bullDecision.diagnostics.sellScore);
    assert.equal(bearDecision.diagnostics.setupQualityCapped, false);
    assert.equal(bearDecision.diagnostics.conditionsFailed.length, 0);
    assert.equal(bearDecision.diagnostics.exactWaitReason, null);

    assert.equal(highScoreUnconfirmed.diagnostics.setupQuality, 64);
    assert.equal(highScoreUnconfirmed.diagnostics.leadingRawScore, 78);
    assert.equal(highScoreUnconfirmed.diagnostics.setupQualityCapped, true);
    assert.ok(
      highScoreUnconfirmed.diagnostics.exactWaitReason?.includes('64/100'),
      `Expected exactWaitReason to explain 64/100 cap on WAIT, got: ${highScoreUnconfirmed.diagnostics.exactWaitReason}`,
    );
  }

  // 8. Immutable Snapshot Determinism & Independent Re-Evaluation on New Snapshot
  {
    const snapTs1 = bullCandles[bullCandles.length - 1].time * 1000 + 10_000;
    const makeSnaps = (arr: Candle[], ts: number) => {
      const m = new Map<
        'D1' | 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1',
        SynchronizedTimeframeSnapshot
      >();
      const tfs: Array<'D1' | 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1'> = [
        'D1',
        'H4',
        'H1',
        'M30',
        'M15',
        'M5',
        'M1',
      ];
      for (const tf of tfs) {
        m.set(tf, {
          timeframe: tf,
          available: true,
          candles: arr,
          freshness: 'LIVE',
          fetchedAt: ts,
          providerTimestamp: arr[arr.length - 1].time * 1000,
        });
      }
      return m;
    };

    const snaps1 = makeSnaps(bullCandles, snapTs1);
    const rep1 = evaluateMtfHierarchy({
      symbol: 'XAUUSD',
      analyzedTimeframe: 'M15',
      snapshotTimestamp: snapTs1,
      analyzedPrice: bullCandles[bullCandles.length - 1].close,
      decimals: 2,
      snapshots: snaps1,
    });
    const id1a = computeDeterministicSnapshotId({
      symbol: 'XAUUSD',
      timeframe: 'M15',
      snapshotTimestamp: snapTs1,
      analyzedPrice: bullCandles[bullCandles.length - 1].close,
      mtfReport: rep1,
    });
    const id1b = computeDeterministicSnapshotId({
      symbol: 'XAUUSD',
      timeframe: 'M15',
      snapshotTimestamp: snapTs1,
      analyzedPrice: bullCandles[bullCandles.length - 1].close,
      mtfReport: rep1,
    });
    assert.equal(id1a, id1b, 'Identical snapshot inputs must yield identical deterministic snapshotId');

    // New snapshot (different timestamp/price) must produce distinct snapshotId and independent evaluation
    const nextCandles = [
      ...bullCandles.slice(0, -1),
      {
        ...bullCandles[bullCandles.length - 1],
        close: bullCandles[bullCandles.length - 1].close + 3.5,
        high: bullCandles[bullCandles.length - 1].high + 3.5,
      },
    ];
    const snapTs2 = snapTs1 + 15_000;
    const rep2 = evaluateMtfHierarchy({
      symbol: 'XAUUSD',
      analyzedTimeframe: 'M15',
      snapshotTimestamp: snapTs2,
      analyzedPrice: nextCandles[nextCandles.length - 1].close,
      decimals: 2,
      snapshots: makeSnaps(nextCandles, snapTs2),
    });
    const id2 = computeDeterministicSnapshotId({
      symbol: 'XAUUSD',
      timeframe: 'M15',
      snapshotTimestamp: snapTs2,
      analyzedPrice: nextCandles[nextCandles.length - 1].close,
      mtfReport: rep2,
    });
    assert.notEqual(id2, id1a, 'New snapshot must generate a new snapshotId');
  }

  console.log('ALL DIRECTION-NEUTRAL & CANDLE-STREAM TESTS PASSED!');
}

runSuite();
