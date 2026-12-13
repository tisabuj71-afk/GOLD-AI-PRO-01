import type {
  Candle,
  FreshnessStatus,
  IndicatorBundle,
  MarketSymbol,
  MtfConflictItem,
  MtfHierarchyRole,
  MtfLiquiditySweep,
  MtfSynthesisReport,
  MtfTimeframeAnalysis,
  MtfVolatilityState,
  MultiTimeframeBias,
  SmcOverlayBundle,
  Timeframe,
} from '../src/shared/types.ts';
import { computeIndicators } from './indicators.ts';
import { analyzeSmcStructures, detectSwings, summarizeTimeframeBias } from './smcEngine.ts';
import { getTimeframeSeconds, type SynchronizedTimeframeSnapshot } from './twelveData.ts';

export const MTF_HIERARCHY: Array<{
  timeframe: Timeframe;
  role: MtfHierarchyRole;
  roleLabel: string;
  weight: number;
}> = [
  {
    timeframe: 'D1',
    role: 'HTF',
    roleLabel: 'Major market direction & overall structure',
    weight: 24,
  },
  {
    timeframe: 'H4',
    role: 'HTF',
    roleLabel: 'Primary trend & directional bias',
    weight: 22,
  },
  {
    timeframe: 'H1',
    role: 'HTF',
    roleLabel: 'Trend confirmation & market structure',
    weight: 18,
  },
  {
    timeframe: 'M30',
    role: 'ITF',
    roleLabel: 'Intermediate structure & liquidity',
    weight: 12,
  },
  {
    timeframe: 'M15',
    role: 'LTF',
    roleLabel: 'Setup confirmation',
    weight: 11,
  },
  {
    timeframe: 'M5',
    role: 'LTF',
    roleLabel: 'Entry confirmation',
    weight: 8,
  },
  {
    timeframe: 'M1',
    role: 'LTF',
    roleLabel: 'Precise entry timing',
    weight: 5,
  },
];

const HIERARCHY_META_MAP = new Map(MTF_HIERARCHY.map((h) => [h.timeframe, h]));

function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function detectLiquiditySweep(
  candles: Candle[],
  smc: SmcOverlayBundle,
): { sweep: MtfLiquiditySweep; summary: string } {
  if (candles.length < 15) {
    return { sweep: 'NONE', summary: 'Insufficient bars for sweep detection' };
  }

  const swings = detectSwings(candles.slice(0, -2), 3);
  const priorHighs = swings.filter((s) => s.kind === 'HIGH').slice(-6);
  const priorLows = swings.filter((s) => s.kind === 'LOW').slice(-6);

  const recentWindow = candles.slice(-10);
  const lastClose = candles[candles.length - 1].close;

  let bslSwept = false;
  let sslSwept = false;

  for (const sh of priorHighs) {
    const sweptBar = recentWindow.find(
      (c) => c.time > sh.time && c.high > sh.price && c.close < sh.price,
    );
    if (sweptBar || (recentWindow.some((c) => c.time > sh.time && c.high > sh.price) && lastClose < sh.price)) {
      bslSwept = true;
      break;
    }
  }

  for (const sl of priorLows) {
    const sweptBar = recentWindow.find(
      (c) => c.time > sl.time && c.low < sl.price && c.close > sl.price,
    );
    if (sweptBar || (recentWindow.some((c) => c.time > sl.time && c.low < sl.price) && lastClose > sl.price)) {
      sslSwept = true;
      break;
    }
  }

  const bslCount = smc.liquidityZones.filter((z) => z.type === 'LIQ_BSL').length;
  const sslCount = smc.liquidityZones.filter((z) => z.type === 'LIQ_SSL').length;
  const poolNote =
    bslCount > 0 || sslCount > 0 ? `Pools: ${bslCount} BSL / ${sslCount} SSL` : 'No clear equal pools';

  if (bslSwept && sslSwept) {
    return { sweep: 'BOTH', summary: `Both BSL & SSL swept recently · ${poolNote}` };
  }
  if (bslSwept) {
    return { sweep: 'BSL_SWEPT', summary: `BSL (buy-side) stop sweep detected · ${poolNote}` };
  }
  if (sslSwept) {
    return { sweep: 'SSL_SWEPT', summary: `SSL (sell-side) stop sweep detected · ${poolNote}` };
  }
  return { sweep: 'NONE', summary: `No active sweep · ${poolNote}` };
}

function classifyVolatilityState(
  candles: Candle[],
  atr14: number | null,
): MtfVolatilityState {
  if (atr14 === null || atr14 <= 0 || candles.length < 30) {
    return 'UNKNOWN';
  }
  const baselineSlice = candles.slice(-70, -14);
  const sample = baselineSlice.length >= 10 ? baselineSlice : candles.slice(0, -1);
  if (sample.length < 5) return 'NORMAL';

  let trSum = 0;
  let trCount = 0;
  for (let i = 1; i < sample.length; i++) {
    const cur = sample[i];
    const prev = sample[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    trSum += tr;
    trCount += 1;
  }
  const baseAtr = trCount > 0 ? trSum / trCount : atr14;
  if (baseAtr <= 0) return 'NORMAL';

  const ratio = atr14 / baseAtr;
  if (ratio < 0.7) return 'LOW';
  if (ratio <= 1.35) return 'NORMAL';
  if (ratio <= 1.85) return 'HIGH';
  return 'EXTREME';
}

function scoreSingleTimeframeDirection(params: {
  direction: 'BUY' | 'SELL';
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  swingSequence: MtfTimeframeAnalysis['swingSequence'];
  bosStatus: MtfTimeframeAnalysis['bosStatus'];
  chochStatus: MtfTimeframeAnalysis['chochStatus'];
  dealingZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' | null;
  bullObCount: number;
  bearObCount: number;
  bullFvgCount: number;
  bearFvgCount: number;
  liquiditySweep: MtfLiquiditySweep;
  emaBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  rsi: number | null;
  macdBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  freshness: FreshnessStatus;
  candleCount: number;
}): number {
  const isBuy = params.direction === 'BUY';
  const targetTrend = isBuy ? 'BULLISH' : 'BEARISH';
  const oppTrend = isBuy ? 'BEARISH' : 'BULLISH';

  // 1. Trend & Swing sequence (0-25)
  let trendScore = 8;
  if (params.trend === targetTrend) trendScore = 20;
  else if (params.trend === oppTrend) trendScore = 2;
  if (
    (isBuy && (params.swingSequence === 'HH_HL' || params.swingSequence === 'BREAKOUT')) ||
    (!isBuy && (params.swingSequence === 'LH_LL' || params.swingSequence === 'BREAKDOWN'))
  ) {
    trendScore = Math.min(25, trendScore + 5);
  }

  // 2. BOS / CHoCH + Dealing Range (0-20)
  let structScore = 4;
  if (
    (isBuy && (params.bosStatus === 'BULLISH_BOS' || params.chochStatus === 'BULLISH_CHOCH')) ||
    (!isBuy && (params.bosStatus === 'BEARISH_BOS' || params.chochStatus === 'BEARISH_CHOCH'))
  ) {
    structScore += 10;
  } else if (
    (isBuy && (params.bosStatus === 'BEARISH_BOS' || params.chochStatus === 'BEARISH_CHOCH')) ||
    (!isBuy && (params.bosStatus === 'BULLISH_BOS' || params.chochStatus === 'BULLISH_CHOCH'))
  ) {
    structScore -= 3;
  }
  if ((isBuy && params.dealingZone === 'DISCOUNT') || (!isBuy && params.dealingZone === 'PREMIUM')) {
    structScore += 6;
  } else if (params.dealingZone === 'EQUILIBRIUM') {
    structScore += 3;
  }
  structScore = Math.max(0, Math.min(20, structScore));

  // 3. OB / FVG / Liquidity Sweep (0-20)
  let smcScore = 2;
  const hasOb = isBuy ? params.bullObCount > 0 : params.bearObCount > 0;
  const hasFvg = isBuy ? params.bullFvgCount > 0 : params.bearFvgCount > 0;
  if (hasOb) smcScore += 6;
  if (hasFvg) smcScore += 6;
  if (
    (isBuy && (params.liquiditySweep === 'SSL_SWEPT' || params.liquiditySweep === 'BOTH')) ||
    (!isBuy && (params.liquiditySweep === 'BSL_SWEPT' || params.liquiditySweep === 'BOTH'))
  ) {
    smcScore += 6;
  }
  smcScore = Math.max(0, Math.min(20, smcScore));

  // 4. EMA + RSI + MACD (0-25)
  let oscScore = 0;
  if (params.emaBias === targetTrend) oscScore += 10;
  else if (params.emaBias === 'NEUTRAL') oscScore += 4;

  if (params.rsi !== null) {
    const healthy = isBuy
      ? params.rsi >= 45 && params.rsi <= 70
      : params.rsi <= 55 && params.rsi >= 30;
    const moderate = isBuy ? params.rsi > 70 && params.rsi <= 76 : params.rsi < 30 && params.rsi >= 24;
    if (healthy) oscScore += 7;
    else if (moderate) oscScore += 3;
  }
  if (params.macdBias === targetTrend) oscScore += 8;
  else if (params.macdBias === 'NEUTRAL') oscScore += 3;

  // 5. Freshness & Bar Depth (0-10)
  let dataScore = 2;
  if (params.freshness === 'LIVE') dataScore = params.candleCount >= 120 ? 10 : 8;
  else if (params.freshness === 'DELAYED') dataScore = params.candleCount >= 120 ? 8 : 6;

  return Math.max(
    0,
    Math.min(100, trendScore + structScore + smcScore + oscScore + dataScore),
  );
}

export function analyzeSingleTimeframeSnapshot(params: {
  snapshot: SynchronizedTimeframeSnapshot;
  snapshotTimestamp: number;
  decimals: number;
}): MtfTimeframeAnalysis {
  const { snapshot, snapshotTimestamp, decimals } = params;
  const meta = HIERARCHY_META_MAP.get(snapshot.timeframe)!;
  const tfStepSec = getTimeframeSeconds(snapshot.timeframe);
  const snapshotSec = Math.floor(snapshotTimestamp / 1000);
  const maxAllowedBucket = Math.floor(snapshotSec / tfStepSec) * tfStepSec;

  if (!snapshot.available || snapshot.candles.length === 0) {
    return {
      timeframe: snapshot.timeframe,
      role: meta.role,
      roleLabel: meta.roleLabel,
      weight: meta.weight,
      available: false,
      unavailableReason:
        snapshot.errorMessage ?? `No verified OHLC candles returned for ${snapshot.timeframe}.`,
      freshness: 'UNAVAILABLE',
      candleCount: 0,
      latestBarTime: null,
      lastCompletedBarTime: null,
      barState: 'UNAVAILABLE',
      latestClose: null,
      trend: 'NEUTRAL',
      completedTrend: 'NEUTRAL',
      formingVsCompletedAligned: true,
      formingVsCompletedNote: `${snapshot.timeframe} unavailable — excluded from directional confirmation.`,
      swingSequence: 'MIXED',
      structureLabel: 'Unavailable',
      bosStatus: 'NONE',
      bosLabel: null,
      chochStatus: 'NONE',
      chochLabel: null,
      dealingRange: null,
      orderBlocks: { bullish: 0, bearish: 0, summary: 'Unavailable' },
      fairValueGaps: { bullish: 0, bearish: 0, summary: 'Unavailable' },
      liquiditySweep: 'NONE',
      liquiditySummary: 'Unavailable',
      emaAlignment: 'Unavailable',
      emaBias: 'NEUTRAL',
      rsi: null,
      macd: null,
      atr: null,
      volatilityState: 'UNKNOWN',
      buyQuality: 0,
      sellQuality: 0,
    };
  }

  // Strictly block any future bars past snapshot's active timeframe bucket
  const byTime = new Map<number, Candle>();
  for (const c of snapshot.candles) {
    if (c.time <= maxAllowedBucket && !byTime.has(c.time)) {
      byTime.set(c.time, c);
    }
  }
  const safeCandles = Array.from(byTime.values()).sort((a, b) => a.time - b.time);

  if (safeCandles.length === 0) {
    return analyzeSingleTimeframeSnapshot({
      snapshot: { ...snapshot, available: false, candles: [] },
      snapshotTimestamp,
      decimals,
    });
  }

  const lastCandle = safeCandles[safeCandles.length - 1];
  const isForming = snapshotSec < lastCandle.time + tfStepSec;
  const barState: 'FORMING' | 'COMPLETED' = isForming ? 'FORMING' : 'COMPLETED';
  const completedCandles = isForming ? safeCandles.slice(0, -1) : safeCandles;
  const lastCompletedBarTime =
    completedCandles.length > 0 ? completedCandles[completedCandles.length - 1].time : null;

  const indicators: IndicatorBundle = computeIndicators(safeCandles);
  const smc: SmcOverlayBundle = analyzeSmcStructures(safeCandles, indicators);
  const bias = summarizeTimeframeBias(snapshot.timeframe, safeCandles, indicators);

  let completedTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = bias.trend;
  let formingVsCompletedAligned = true;
  let formingVsCompletedNote = `Latest ${snapshot.timeframe} candle is COMPLETED (closed confirmation).`;

  if (isForming) {
    if (completedCandles.length >= 35) {
      const compInd = computeIndicators(completedCandles);
      const compBias = summarizeTimeframeBias(snapshot.timeframe, completedCandles, compInd);
      completedTrend = compBias.trend;
      formingVsCompletedAligned = completedTrend === bias.trend;
      formingVsCompletedNote = formingVsCompletedAligned
        ? `Active ${snapshot.timeframe} bar is FORMING; closed-bar trend (${completedTrend}) matches live bar.`
        : `Active ${snapshot.timeframe} bar is FORMING (${bias.trend}) and diverges from last COMPLETED bar (${completedTrend}).`;
    } else {
      formingVsCompletedNote = `Active ${snapshot.timeframe} bar is FORMING (${safeCandles.length} bars).`;
    }
  }

  // BOS & CHoCH classification
  let bosStatus: MtfTimeframeAnalysis['bosStatus'] = 'NONE';
  let bosLabel: string | null = null;
  let chochStatus: MtfTimeframeAnalysis['chochStatus'] = 'NONE';
  let chochLabel: string | null = null;

  for (const ev of smc.structureEvents) {
    const lower = ev.label.toLowerCase();
    if (ev.type === 'BOS') {
      if (lower.includes('bull')) {
        bosStatus = 'BULLISH_BOS';
        bosLabel = `${ev.label} @ ${roundToDecimals(ev.price, decimals)}`;
      } else if (lower.includes('bear')) {
        bosStatus = 'BEARISH_BOS';
        bosLabel = `${ev.label} @ ${roundToDecimals(ev.price, decimals)}`;
      }
    } else if (ev.type === 'CHOCH') {
      if (lower.includes('bull')) {
        chochStatus = 'BULLISH_CHOCH';
        chochLabel = `${ev.label} @ ${roundToDecimals(ev.price, decimals)}`;
      } else if (lower.includes('bear')) {
        chochStatus = 'BEARISH_CHOCH';
        chochLabel = `${ev.label} @ ${roundToDecimals(ev.price, decimals)}`;
      }
    }
  }

  // Swing Sequence (HH/HL vs LH/LL vs Breakout/Breakdown vs Mixed)
  const swings = detectSwings(safeCandles, 3);
  const swingHighs = swings.filter((s) => s.kind === 'HIGH').slice(-3);
  const swingLows = swings.filter((s) => s.kind === 'LOW').slice(-3);
  let swingSequence: MtfTimeframeAnalysis['swingSequence'] = 'MIXED';
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const hPrev = swingHighs[swingHighs.length - 2].price;
    const hLast = swingHighs[swingHighs.length - 1].price;
    const lPrev = swingLows[swingLows.length - 2].price;
    const lLast = swingLows[swingLows.length - 1].price;
    if (hLast > hPrev && lLast > lPrev) swingSequence = 'HH_HL';
    else if (hLast < hPrev && lLast < lPrev) swingSequence = 'LH_LL';
    else if (lastCandle.close > hLast) swingSequence = 'BREAKOUT';
    else if (lastCandle.close < lLast) swingSequence = 'BREAKDOWN';
  }

  const bullObCount = smc.orderBlocks.filter((z) => z.type === 'OB_BULL' && !z.mitigated).length;
  const bearObCount = smc.orderBlocks.filter((z) => z.type === 'OB_BEAR' && !z.mitigated).length;
  const bullFvgCount = smc.fairValueGaps.filter((z) => z.type === 'FVG_BULL' && !z.mitigated).length;
  const bearFvgCount = smc.fairValueGaps.filter((z) => z.type === 'FVG_BEAR' && !z.mitigated).length;

  const { sweep: liquiditySweep, summary: liquiditySummary } = detectLiquiditySweep(
    safeCandles,
    smc,
  );

  // EMA bias
  let emaBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (indicators.latestEma20 !== null && indicators.latestEma50 !== null) {
    const price = lastCandle.close;
    if (
      price > indicators.latestEma20 &&
      indicators.latestEma20 > indicators.latestEma50 &&
      (indicators.latestEma200 === null || price >= indicators.latestEma200)
    ) {
      emaBias = 'BULLISH';
    } else if (
      price < indicators.latestEma20 &&
      indicators.latestEma20 < indicators.latestEma50 &&
      (indicators.latestEma200 === null || price <= indicators.latestEma200)
    ) {
      emaBias = 'BEARISH';
    }
  }

  const macdBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null = indicators.latestMacd
    ? indicators.latestMacd.histogram > 0 && indicators.latestMacd.macd >= indicators.latestMacd.signal
      ? 'BULLISH'
      : indicators.latestMacd.histogram < 0 && indicators.latestMacd.macd <= indicators.latestMacd.signal
        ? 'BEARISH'
        : 'NEUTRAL'
    : null;

  const volatilityState = classifyVolatilityState(safeCandles, indicators.atr14);

  const buyQuality = scoreSingleTimeframeDirection({
    direction: 'BUY',
    trend: bias.trend,
    swingSequence,
    bosStatus,
    chochStatus,
    dealingZone: smc.dealingRange?.zone ?? null,
    bullObCount,
    bearObCount,
    bullFvgCount,
    bearFvgCount,
    liquiditySweep,
    emaBias,
    rsi: indicators.latestRsi,
    macdBias,
    freshness: snapshot.freshness,
    candleCount: safeCandles.length,
  });

  const sellQuality = scoreSingleTimeframeDirection({
    direction: 'SELL',
    trend: bias.trend,
    swingSequence,
    bosStatus,
    chochStatus,
    dealingZone: smc.dealingRange?.zone ?? null,
    bullObCount,
    bearObCount,
    bullFvgCount,
    bearFvgCount,
    liquiditySweep,
    emaBias,
    rsi: indicators.latestRsi,
    macdBias,
    freshness: snapshot.freshness,
    candleCount: safeCandles.length,
  });

  return {
    timeframe: snapshot.timeframe,
    role: meta.role,
    roleLabel: meta.roleLabel,
    weight: meta.weight,
    available: true,
    freshness: snapshot.freshness,
    candleCount: safeCandles.length,
    latestBarTime: lastCandle.time,
    lastCompletedBarTime,
    barState,
    latestClose: roundToDecimals(lastCandle.close, decimals),
    trend: bias.trend,
    completedTrend,
    formingVsCompletedAligned,
    formingVsCompletedNote,
    swingSequence,
    structureLabel: bias.structure,
    bosStatus,
    bosLabel,
    chochStatus,
    chochLabel,
    dealingRange: smc.dealingRange
      ? {
          high: roundToDecimals(smc.dealingRange.high, decimals),
          low: roundToDecimals(smc.dealingRange.low, decimals),
          equilibrium: roundToDecimals(smc.dealingRange.equilibrium, decimals),
          zone: smc.dealingRange.zone,
        }
      : null,
    orderBlocks: {
      bullish: bullObCount,
      bearish: bearObCount,
      summary: `${bullObCount} Bull / ${bearObCount} Bear active OB`,
    },
    fairValueGaps: {
      bullish: bullFvgCount,
      bearish: bearFvgCount,
      summary: `${bullFvgCount} Bull / ${bearFvgCount} Bear active FVG`,
    },
    liquiditySweep,
    liquiditySummary,
    emaAlignment: bias.emaAlignment,
    emaBias,
    rsi: indicators.latestRsi,
    macd: indicators.latestMacd
      ? {
          macd: indicators.latestMacd.macd,
          signal: indicators.latestMacd.signal,
          histogram: indicators.latestMacd.histogram,
          bias: macdBias ?? 'NEUTRAL',
        }
      : null,
    atr: indicators.atr14 !== null ? roundToDecimals(indicators.atr14, decimals) : null,
    volatilityState,
    buyQuality,
    sellQuality,
  };
}

function summarizeGroupBias(
  items: MtfTimeframeAnalysis[],
): 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED' {
  const avail = items.filter((i) => i.available && i.freshness !== 'STALE');
  if (avail.length === 0) return 'NEUTRAL';
  const hasBull = avail.some((i) => i.trend === 'BULLISH');
  const hasBear = avail.some((i) => i.trend === 'BEARISH');
  if (hasBull && hasBear) return 'MIXED';
  if (hasBull) return 'BULLISH';
  if (hasBear) return 'BEARISH';
  return 'NEUTRAL';
}

export function evaluateMtfHierarchy(params: {
  symbol: MarketSymbol;
  analyzedTimeframe: Timeframe;
  snapshotTimestamp: number;
  analyzedPrice: number;
  decimals: number;
  snapshots: Map<Timeframe, SynchronizedTimeframeSnapshot>;
}): MtfSynthesisReport {
  const { symbol, analyzedTimeframe, snapshotTimestamp, analyzedPrice, decimals, snapshots } =
    params;

  const breakdown: MtfTimeframeAnalysis[] = MTF_HIERARCHY.map((meta) => {
    const snap = snapshots.get(meta.timeframe) ?? {
      timeframe: meta.timeframe,
      available: false,
      candles: [],
      freshness: 'UNAVAILABLE' as FreshnessStatus,
      fetchedAt: snapshotTimestamp,
      providerTimestamp: null,
      errorMessage: `${meta.timeframe} snapshot was not supplied.`,
    };
    return analyzeSingleTimeframeSnapshot({
      snapshot: snap,
      snapshotTimestamp,
      decimals,
    });
  });

  const byTf = new Map(breakdown.map((b) => [b.timeframe, b]));
  const htfItems = breakdown.filter((b) => b.role === 'HTF');
  const itfItem = byTf.get('M30')!;
  const ltfItems = breakdown.filter((b) => b.role === 'LTF');

  const higherTimeframeBias = summarizeGroupBias(htfItems);
  const intermediateBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    itfItem.available && itfItem.freshness !== 'STALE' ? itfItem.trend : 'NEUTRAL';
  const lowerTimeframeDirection = summarizeGroupBias(ltfItems);

  const missingTimeframes = breakdown.filter((b) => !b.available).map((b) => b.timeframe);
  const staleTimeframes = breakdown
    .filter((b) => b.available && (b.freshness === 'STALE' || b.freshness === 'UNAVAILABLE'))
    .map((b) => b.timeframe);

  const validItems = breakdown.filter((b) => b.available && b.freshness !== 'STALE');

  // Weighted directional BUY vs SELL strength across the 7-TF hierarchy
  let bullWeight = 0;
  let bearWeight = 0;
  let totalWeight = 0;
  let weightedBuySum = 0;
  let weightedSellSum = 0;

  for (const item of breakdown) {
    totalWeight += item.weight;
    if (!item.available || item.freshness === 'STALE') continue;
    if (item.trend === 'BULLISH') bullWeight += item.weight;
    else if (item.trend === 'BEARISH') bearWeight += item.weight;
    weightedBuySum += item.buyQuality * item.weight;
    weightedSellSum += item.sellQuality * item.weight;
  }

  const availWeight = validItems.reduce((acc, i) => acc + i.weight, 0);
  const rawBuyQuality = availWeight > 0 ? Math.round(weightedBuySum / availWeight) : 0;
  const rawSellQuality = availWeight > 0 ? Math.round(weightedSellSum / availWeight) : 0;

  // Determine dominant directional lens cleanly and symmetrically
  let dominantDir: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (higherTimeframeBias === 'BULLISH' && bullWeight >= bearWeight) {
    dominantDir = 'BULLISH';
  } else if (higherTimeframeBias === 'BEARISH' && bearWeight >= bullWeight) {
    dominantDir = 'BEARISH';
  } else if (bullWeight > bearWeight) {
    dominantDir = 'BULLISH';
  } else if (bearWeight > bullWeight) {
    dominantDir = 'BEARISH';
  } else if (rawBuyQuality > rawSellQuality) {
    dominantDir = 'BULLISH';
  } else if (rawSellQuality > rawBuyQuality) {
    dominantDir = 'BEARISH';
  }

  const supportingTimeframes: Timeframe[] = [];
  const opposingTimeframes: Timeframe[] = [];
  const neutralTimeframes: Timeframe[] = [];

  for (const item of validItems) {
    if (dominantDir === 'NEUTRAL' || item.trend === 'NEUTRAL') {
      neutralTimeframes.push(item.timeframe);
    } else if (item.trend === dominantDir) {
      supportingTimeframes.push(item.timeframe);
    } else {
      opposingTimeframes.push(item.timeframe);
    }
  }

  // Conflict detection across HTF, ITF, LTF, forming/completed & data health
  const conflictingTimeframes: MtfConflictItem[] = [];
  const conflictReasons: string[] = [];

  // 1. Missing or stale data checks
  for (const tf of missingTimeframes) {
    const item = byTf.get(tf)!;
    conflictingTimeframes.push({
      timeframe: tf,
      role: item.role,
      trend: 'UNAVAILABLE',
      conflictsWith: 'Snapshot Completeness',
      reason: item.unavailableReason ?? `${tf} data unavailable in current snapshot.`,
    });
  }
  if (missingTimeframes.length > 0) {
    conflictReasons.push(
      `Missing timeframe data (${missingTimeframes.join(', ')}) — cannot confirm full hierarchy alignment.`,
    );
  }

  for (const tf of staleTimeframes) {
    const item = byTf.get(tf)!;
    conflictingTimeframes.push({
      timeframe: tf,
      role: item.role,
      trend: item.trend,
      conflictsWith: 'Live Freshness',
      reason: `${tf} feed is ${item.freshness} (latest bar out of active window).`,
    });
  }
  if (staleTimeframes.length > 0) {
    conflictReasons.push(
      `Stale market snapshot detected on ${staleTimeframes.join(', ')} — active signals blocked until live feed resumes.`,
    );
  }

  // 2. Intra-HTF conflicts (D1 vs H4 vs H1)
  const d1 = byTf.get('D1')!;
  const h4 = byTf.get('H4')!;
  const h1 = byTf.get('H1')!;
  const m15 = byTf.get('M15')!;
  const m5 = byTf.get('M5')!;
  const m1 = byTf.get('M1')!;

  if (higherTimeframeBias === 'MIXED') {
    const activeHtfTrends = htfItems
      .filter((i) => i.available && i.freshness !== 'STALE' && i.trend !== 'NEUTRAL')
      .map((i) => `${i.timeframe} (${i.trend})`)
      .join(' vs ');
    conflictReasons.push(`Higher-timeframe bias is mixed: ${activeHtfTrends}.`);
  }

  const htfAnchor =
    h4.available && h4.freshness !== 'STALE' && h4.trend !== 'NEUTRAL'
      ? h4
      : h1.available && h1.freshness !== 'STALE' && h1.trend !== 'NEUTRAL'
        ? h1
        : d1.available && d1.freshness !== 'STALE' && d1.trend !== 'NEUTRAL'
          ? d1
          : null;

  if (
    d1.available &&
    h4.available &&
    d1.trend !== 'NEUTRAL' &&
    h4.trend !== 'NEUTRAL' &&
    d1.trend !== h4.trend
  ) {
    conflictingTimeframes.push({
      timeframe: 'H4',
      role: 'HTF',
      trend: h4.trend,
      conflictsWith: 'D1',
      reason: `H4 primary trend (${h4.trend}) diverges from D1 macro direction (${d1.trend}).`,
    });
    conflictReasons.push(`Macro/Primary HTF divergence: D1 is ${d1.trend} while H4 is ${h4.trend}.`);
  }

  if (
    h4.available &&
    h1.available &&
    h4.trend !== 'NEUTRAL' &&
    h1.trend !== 'NEUTRAL' &&
    h4.trend !== h1.trend
  ) {
    conflictingTimeframes.push({
      timeframe: 'H1',
      role: 'HTF',
      trend: h1.trend,
      conflictsWith: 'H4',
      reason: `H1 structure (${h1.trend}) opposes H4 primary bias (${h4.trend}).`,
    });
    conflictReasons.push(`Higher-timeframe conflict: H4 is ${h4.trend} while H1 is ${h1.trend}.`);
  }

  // 3. HTF vs LTF conflicts (e.g. H4 bullish vs M5 bearish, H4 bearish vs M15 bullish, H1 bearish vs M15 bullish)
  if (htfAnchor) {
    for (const ltf of [itfItem, m15, m5, m1]) {
      if (
        ltf.available &&
        ltf.freshness !== 'STALE' &&
        ltf.trend !== 'NEUTRAL' &&
        ltf.trend !== htfAnchor.trend
      ) {
        const label =
          ltf.timeframe === 'M30'
            ? `Intermediate conflict: ${htfAnchor.timeframe} is ${htfAnchor.trend} while M30 is ${ltf.trend}.`
            : ltf.timeframe === 'M15'
              ? `Mixed market structure: ${htfAnchor.timeframe} is ${htfAnchor.trend} while M15 setup is ${ltf.trend}.`
              : `Lower-timeframe conflict: ${htfAnchor.timeframe} is ${htfAnchor.trend} while ${ltf.timeframe} entry timing is ${ltf.trend}.`;
        conflictingTimeframes.push({
          timeframe: ltf.timeframe,
          role: ltf.role,
          trend: ltf.trend,
          conflictsWith: htfAnchor.timeframe,
          reason: label,
        });
        conflictReasons.push(label);
      }
    }
  }

  // Explicit H1 vs M15 conflict check when H4 is neutral or absent
  if (
    h1.available &&
    m15.available &&
    h1.trend !== 'NEUTRAL' &&
    m15.trend !== 'NEUTRAL' &&
    h1.trend !== m15.trend &&
    (!htfAnchor || htfAnchor.timeframe !== 'H1')
  ) {
    const label = `Mixed market structure: H1 trend confirmation is ${h1.trend} while M15 setup is ${m15.trend}.`;
    if (!conflictReasons.includes(label)) {
      conflictingTimeframes.push({
        timeframe: 'M15',
        role: 'LTF',
        trend: m15.trend,
        conflictsWith: 'H1',
        reason: label,
      });
      conflictReasons.push(label);
    }
  }

  // 4. Intra-LTF conflict (M15 vs M5)
  if (
    m15.available &&
    m5.available &&
    m15.trend !== 'NEUTRAL' &&
    m5.trend !== 'NEUTRAL' &&
    m15.trend !== m5.trend
  ) {
    const label = `Entry confirmation mismatch: M15 setup is ${m15.trend} while M5 entry is ${m5.trend}.`;
    conflictingTimeframes.push({
      timeframe: 'M5',
      role: 'LTF',
      trend: m5.trend,
      conflictsWith: 'M15',
      reason: label,
    });
    conflictReasons.push(label);
  }

  // 5. Forming vs Completed candle divergence
  const primaryItem = byTf.get(analyzedTimeframe)!;
  if (primaryItem.available && !primaryItem.formingVsCompletedAligned) {
    conflictReasons.push(primaryItem.formingVsCompletedNote);
  }

  // 6. Sideways market note if no directional bias exists across HTF or LTF
  if (
    higherTimeframeBias === 'NEUTRAL' &&
    lowerTimeframeDirection === 'NEUTRAL' &&
    validItems.length > 0
  ) {
    conflictReasons.push(
      'Sideways / range-bound market structure across both higher and lower timeframes — awaiting directional breakout.',
    );
  }

  // Severity classification
  const hasCriticalMissing =
    !primaryItem.available ||
    !h4.available ||
    !h1.available ||
    (!m15.available && !m5.available) ||
    missingTimeframes.length >= 3;
  const hasCriticalStale =
    staleTimeframes.includes(analyzedTimeframe) ||
    staleTimeframes.includes('H4') ||
    staleTimeframes.includes('H1') ||
    staleTimeframes.includes('M15') ||
    staleTimeframes.includes('M5');

  const hasSevereDirectionalConflict =
    higherTimeframeBias === 'MIXED' ||
    (htfAnchor !== null &&
      ((m15.available && m15.trend !== 'NEUTRAL' && m15.trend !== htfAnchor.trend) ||
        (m5.available && m5.trend !== 'NEUTRAL' && m5.trend !== htfAnchor.trend))) ||
    (h1.available && m15.available && h1.trend !== 'NEUTRAL' && m15.trend !== 'NEUTRAL' && h1.trend !== m15.trend);

  let conflictSeverity: MtfSynthesisReport['conflictSeverity'] = 'NONE';
  if (hasCriticalMissing || hasCriticalStale || hasSevereDirectionalConflict) {
    conflictSeverity = 'SEVERE';
  } else if (
    conflictingTimeframes.length > 0 ||
    (higherTimeframeBias === 'NEUTRAL' && lowerTimeframeDirection === 'NEUTRAL')
  ) {
    conflictSeverity = 'MODERATE';
  } else if (neutralTimeframes.length > 0 || !primaryItem.formingVsCompletedAligned) {
    conflictSeverity = 'MINOR';
  }

  // Overall Directional Bias
  let overallDirectionalBias: MtfSynthesisReport['overallDirectionalBias'] = 'NEUTRAL';
  if (hasSevereDirectionalConflict || (bullWeight > 0 && bearWeight > 0 && Math.abs(bullWeight - bearWeight) < 25)) {
    overallDirectionalBias = 'CONFLICTED';
  } else if (higherTimeframeBias === 'BULLISH' && lowerTimeframeDirection !== 'BEARISH') {
    overallDirectionalBias = 'BULLISH';
  } else if (higherTimeframeBias === 'BEARISH' && lowerTimeframeDirection !== 'BULLISH') {
    overallDirectionalBias = 'BEARISH';
  } else if (bullWeight > bearWeight && bullWeight >= totalWeight * 0.45) {
    overallDirectionalBias = 'BULLISH';
  } else if (bearWeight > bullWeight && bearWeight >= totalWeight * 0.45) {
    overallDirectionalBias = 'BEARISH';
  }

  // Alignment Score (0-100)
  const netWeight = Math.abs(bullWeight - bearWeight);
  const opposingPenalty = Math.min(bullWeight, bearWeight) * 1.15;
  const missingStaleWeight = totalWeight - availWeight;
  const rawAlignment =
    totalWeight > 0
      ? ((netWeight - opposingPenalty - missingStaleWeight * 0.35) / totalWeight) * 100
      : 0;
  const alignmentScore = Math.max(0, Math.min(100, Math.round(rawAlignment)));

  // Alignment summary if clean agreement
  if (conflictReasons.length === 0 && (overallDirectionalBias === 'BULLISH' || overallDirectionalBias === 'BEARISH')) {
    conflictReasons.push(
      `${overallDirectionalBias} multi-timeframe alignment across available HTF (${htfItems.filter((i) => i.trend === overallDirectionalBias).map((i) => i.timeframe).join('/') || '—'}) and LTF (${ltfItems.filter((i) => i.trend === overallDirectionalBias).map((i) => i.timeframe).join('/') || '—'}) timeframes.`,
    );
  }

  // Cap MTF directional quality fairly if conflicts or data deficits exist
  const buyPenalty =
    (higherTimeframeBias === 'BEARISH' ? 22 : higherTimeframeBias === 'MIXED' ? 12 : 0) +
    (m15.trend === 'BEARISH' ? 8 : 0) +
    (m5.trend === 'BEARISH' ? 8 : 0) +
    (hasCriticalMissing || hasCriticalStale ? 18 : 0);
  const sellPenalty =
    (higherTimeframeBias === 'BULLISH' ? 22 : higherTimeframeBias === 'MIXED' ? 12 : 0) +
    (m15.trend === 'BULLISH' ? 8 : 0) +
    (m5.trend === 'BULLISH' ? 8 : 0) +
    (hasCriticalMissing || hasCriticalStale ? 18 : 0);

  const buyQuality = Math.max(0, Math.min(100, rawBuyQuality - buyPenalty));
  const sellQuality = Math.max(0, Math.min(100, rawSellQuality - sellPenalty));

  return {
    symbol,
    analyzedTimeframe,
    snapshotTimestamp,
    analyzedPrice: roundToDecimals(analyzedPrice, decimals),
    overallDirectionalBias,
    higherTimeframeBias,
    intermediateBias,
    lowerTimeframeDirection,
    alignmentScore,
    buyQuality,
    sellQuality,
    conflictSeverity,
    supportingTimeframes,
    opposingTimeframes,
    neutralTimeframes,
    missingTimeframes,
    staleTimeframes,
    conflictingTimeframes,
    conflictReasons: Array.from(new Set(conflictReasons)).slice(0, 8),
    timeframeBreakdown: breakdown,
  };
}

export function toMultiTimeframeBiasList(
  report: MtfSynthesisReport,
): MultiTimeframeBias[] {
  return report.timeframeBreakdown.map((tf) => ({
    timeframe: tf.timeframe,
    role: tf.role,
    roleLabel: tf.roleLabel,
    trend: tf.trend,
    emaAlignment: tf.emaAlignment,
    rsi: tf.rsi,
    structure: tf.available
      ? tf.structureLabel
      : tf.unavailableReason ?? 'Unavailable',
    available: tf.available,
    freshness: tf.freshness,
    barState: tf.barState,
    latestBarTime: tf.latestBarTime,
    lastCompletedBarTime: tf.lastCompletedBarTime,
    bosStatus: tf.bosStatus,
    chochStatus: tf.chochStatus,
    dealingRangeZone: tf.dealingRange?.zone ?? null,
    liquiditySweep: tf.liquiditySweep,
    atr: tf.atr,
    volatilityState: tf.volatilityState,
    buyQuality: tf.buyQuality,
    sellQuality: tf.sellQuality,
  }));
}
