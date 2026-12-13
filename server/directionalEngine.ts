import { createHash } from 'node:crypto';
import type {
  AnalysisConfirmationDetails,
  Candle,
  ConfidenceFactor,
  DirectionalScenario,
  FreshnessStatus,
  GateCheckResult,
  IndicatorBundle,
  MarketSymbol,
  MtfSynthesisReport,
  MtfTimeframeAnalysis,
  MultiTimeframeBias,
  SignalDiagnostics,
  SignalDirection,
  SmcOverlayBundle,
  Timeframe,
  TimeframeConfirmationDetail,
} from '../src/shared/types.ts';

function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function buildDirectionalLevels(params: {
  direction: 'BUY' | 'SELL';
  currentPrice: number;
  atr: number;
  decimals: number;
  smc: SmcOverlayBundle;
}) {
  const { direction, currentPrice, atr, decimals, smc } = params;
  const safeAtr = atr > 0 ? atr : currentPrice * 0.004;

  const bullObs = smc.orderBlocks.filter((z) => z.type === 'OB_BULL' && !z.mitigated);
  const bearObs = smc.orderBlocks.filter((z) => z.type === 'OB_BEAR' && !z.mitigated);
  const bullFvgs = smc.fairValueGaps.filter((z) => z.type === 'FVG_BULL' && !z.mitigated);
  const bearFvgs = smc.fairValueGaps.filter((z) => z.type === 'FVG_BEAR' && !z.mitigated);

  const pickClosestZone = (zones: typeof bullObs) => {
    if (zones.length === 0) return undefined;
    return zones.reduce((best, candidate) => {
      const bestMid = (best.top + best.bottom) / 2;
      const candMid = (candidate.top + candidate.bottom) / 2;
      return Math.abs(candMid - currentPrice) <= Math.abs(bestMid - currentPrice)
        ? candidate
        : best;
    });
  };

  const bullZoneCandidate = pickClosestZone([...bullObs, ...bullFvgs]);
  const bearZoneCandidate = pickClosestZone([...bearObs, ...bearFvgs]);
  const nearestSupport = smc.supportResistance.find((l) => l.type === 'SUPPORT');
  const nearestResistance = smc.supportResistance.find((l) => l.type === 'RESISTANCE');
  const bslPool = smc.liquidityZones.find((z) => z.type === 'LIQ_BSL');
  const sslPool = smc.liquidityZones.find((z) => z.type === 'LIQ_SSL');

  let entryLow: number;
  let entryHigh: number;
  let optimal: number;
  let stopLoss: number;
  let tp1: number;
  let tp2: number;
  let tp3: number;
  let anchorLabel: string;

  if (direction === 'BUY') {
    const zone = bullZoneCandidate;
    const zoneMid = zone ? (zone.bottom + zone.top) / 2 : 0;
    const zoneInActionableWindow = Boolean(
      zone &&
        zone.bottom < currentPrice + safeAtr * 1.2 &&
        zone.top > currentPrice - safeAtr * 2.0 &&
        Math.abs(zoneMid - currentPrice) <= safeAtr * 1.8,
    );
    const nearbySupport = Boolean(
      nearestSupport && nearestSupport.price >= currentPrice - safeAtr * 1.6,
    );
    const zoneInExtendedWindow = Boolean(
      zone && zone.bottom < currentPrice + safeAtr * 1.2 && zone.top > currentPrice - safeAtr * 6,
    );

    if (zone && zoneInActionableWindow) {
      entryLow = zone.bottom;
      entryHigh = zone.top;
      optimal = zoneMid;
      anchorLabel = zone.type === 'OB_BULL' ? 'Bullish OB low' : 'Bullish FVG low';
    } else if (nearbySupport && nearestSupport) {
      optimal = nearestSupport.price + safeAtr * 0.15;
      entryLow = optimal - safeAtr * 0.25;
      entryHigh = optimal + safeAtr * 0.25;
      anchorLabel = `${nearestSupport.label} support`;
    } else if (zone && zoneInExtendedWindow) {
      entryLow = zone.bottom;
      entryHigh = zone.top;
      optimal = zoneMid;
      anchorLabel = zone.type === 'OB_BULL' ? 'Bullish OB low' : 'Bullish FVG low';
    } else if (nearestSupport && nearestSupport.price >= currentPrice - safeAtr * 4.5) {
      optimal = nearestSupport.price + safeAtr * 0.15;
      entryLow = optimal - safeAtr * 0.25;
      entryHigh = optimal + safeAtr * 0.25;
      anchorLabel = `${nearestSupport.label} support`;
    } else {
      optimal = currentPrice - safeAtr * 0.35;
      entryLow = optimal - safeAtr * 0.25;
      entryHigh = optimal + safeAtr * 0.25;
      anchorLabel = 'swing support / ATR bound';
    }

    if (entryLow > entryHigh) [entryLow, entryHigh] = [entryHigh, entryLow];

    const structFloor =
      zone?.bottom ?? nearestSupport?.price ?? entryLow - safeAtr * 0.9;
    stopLoss = Math.min(structFloor - safeAtr * 0.3, entryLow - safeAtr * 0.85);
    const risk = Math.max(optimal - stopLoss, safeAtr * 0.65);

    if (entryLow <= stopLoss) entryLow = stopLoss + risk * 0.15;
    if (optimal <= entryLow) optimal = (entryLow + entryHigh) / 2;

    const rangeHighTarget =
      smc.dealingRange && smc.dealingRange.high > optimal + risk * 1.15
        ? smc.dealingRange.high
        : null;
    const resTarget =
      nearestResistance && nearestResistance.price > optimal + risk * 1.1
        ? nearestResistance.price
        : null;
    const bslTarget =
      bslPool && bslPool.bottom > optimal + risk * 1.2 ? bslPool.bottom : null;

    tp1 = resTarget ?? optimal + risk * 1.4;
    tp2 = Math.max(tp1 + risk * 0.6, rangeHighTarget ?? bslTarget ?? optimal + risk * 2.3);
    tp3 = Math.max(tp2 + risk * 0.8, optimal + risk * 3.3);
  } else {
    const zone = bearZoneCandidate;
    const zoneMid = zone ? (zone.bottom + zone.top) / 2 : 0;
    const zoneInActionableWindow = Boolean(
      zone &&
        zone.top > currentPrice - safeAtr * 1.2 &&
        zone.bottom < currentPrice + safeAtr * 2.0 &&
        Math.abs(zoneMid - currentPrice) <= safeAtr * 1.8,
    );
    const nearbyResistance = Boolean(
      nearestResistance && nearestResistance.price <= currentPrice + safeAtr * 1.6,
    );
    const zoneInExtendedWindow = Boolean(
      zone && zone.top > currentPrice - safeAtr * 1.2 && zone.bottom < currentPrice + safeAtr * 6,
    );

    if (zone && zoneInActionableWindow) {
      entryLow = zone.bottom;
      entryHigh = zone.top;
      optimal = zoneMid;
      anchorLabel = zone.type === 'OB_BEAR' ? 'Bearish OB high' : 'Bearish FVG high';
    } else if (nearbyResistance && nearestResistance) {
      optimal = nearestResistance.price - safeAtr * 0.15;
      entryLow = optimal - safeAtr * 0.25;
      entryHigh = optimal + safeAtr * 0.25;
      anchorLabel = `${nearestResistance.label} resistance`;
    } else if (zone && zoneInExtendedWindow) {
      entryLow = zone.bottom;
      entryHigh = zone.top;
      optimal = zoneMid;
      anchorLabel = zone.type === 'OB_BEAR' ? 'Bearish OB high' : 'Bearish FVG high';
    } else if (nearestResistance && nearestResistance.price <= currentPrice + safeAtr * 4.5) {
      optimal = nearestResistance.price - safeAtr * 0.15;
      entryLow = optimal - safeAtr * 0.25;
      entryHigh = optimal + safeAtr * 0.25;
      anchorLabel = `${nearestResistance.label} resistance`;
    } else {
      optimal = currentPrice + safeAtr * 0.35;
      entryLow = optimal - safeAtr * 0.25;
      entryHigh = optimal + safeAtr * 0.25;
      anchorLabel = 'swing resistance / ATR bound';
    }

    if (entryLow > entryHigh) [entryLow, entryHigh] = [entryHigh, entryLow];

    const structCeil =
      zone?.top ?? nearestResistance?.price ?? entryHigh + safeAtr * 0.9;
    stopLoss = Math.max(structCeil + safeAtr * 0.3, entryHigh + safeAtr * 0.85);
    const risk = Math.max(stopLoss - optimal, safeAtr * 0.65);

    if (entryHigh >= stopLoss) entryHigh = stopLoss - risk * 0.15;
    if (optimal >= entryHigh) optimal = (entryLow + entryHigh) / 2;

    const rangeLowTarget =
      smc.dealingRange && smc.dealingRange.low < optimal - risk * 1.15
        ? smc.dealingRange.low
        : null;
    const supTarget =
      nearestSupport && nearestSupport.price < optimal - risk * 1.1
        ? nearestSupport.price
        : null;
    const sslTarget =
      sslPool && sslPool.top < optimal - risk * 1.2 ? sslPool.top : null;

    tp1 = supTarget ?? optimal - risk * 1.4;
    tp2 = Math.min(tp1 - risk * 0.6, rangeLowTarget ?? sslTarget ?? optimal - risk * 2.3);
    tp3 = Math.min(tp2 - risk * 0.8, optimal - risk * 3.3);
  }

  const entryZone = {
    low: roundToDecimals(entryLow, decimals),
    high: roundToDecimals(entryHigh, decimals),
    optimal: roundToDecimals(optimal, decimals),
  };
  const finalSl = roundToDecimals(stopLoss, decimals);
  const finalTp1 = roundToDecimals(tp1, decimals);
  const finalTp2 = roundToDecimals(tp2, decimals);
  const finalTp3 = roundToDecimals(tp3, decimals);

  const riskDist = Math.abs(entryZone.optimal - finalSl);
  const rr1 = riskDist > 0 ? Math.abs(finalTp1 - entryZone.optimal) / riskDist : 0;
  const rr2 = riskDist > 0 ? Math.abs(finalTp2 - entryZone.optimal) / riskDist : 0;
  const rr3 = riskDist > 0 ? Math.abs(finalTp3 - entryZone.optimal) / riskDist : 0;

  const entryDistancePts = roundToDecimals(Math.abs(entryZone.optimal - currentPrice), decimals);
  const entryDistancePct = currentPrice > 0
    ? Math.round((entryDistancePts / currentPrice) * 10000) / 100
    : 0;
  const entryDistanceAtr = Math.round((entryDistancePts / safeAtr) * 100) / 100;

  let entryDistanceNote: string | undefined;
  if (entryDistanceAtr > 1.5) {
    const dirWord = entryZone.optimal < currentPrice ? 'below' : 'above';
    entryDistanceNote = `Entry is ${entryDistancePts.toFixed(decimals)} pts (${entryDistancePct.toFixed(2)}% / ${entryDistanceAtr.toFixed(1)}x ATR) ${dirWord} current price — valid only as a structural limit retest into ${anchorLabel}, not a market entry.`;
  }

  return {
    entryZone,
    stopLoss: finalSl,
    takeProfits: {
      tp1: finalTp1,
      tp2: finalTp2,
      tp3: finalTp3,
    },
    invalidationLevel: finalSl,
    anchorLabel,
    rrNumeric: rr2,
    riskRewardTp1: `1:${rr1.toFixed(2)}`,
    riskRewardTp2: `1:${rr2.toFixed(2)}`,
    riskRewardTp3: `1:${rr3.toFixed(2)}`,
    entryDistancePts,
    entryDistancePct,
    entryDistanceAtr,
    entryDistanceNote,
  };
}

function checkRecentPriceAction(candles: Candle[], direction: 'BUY' | 'SELL'): {
  supportive: boolean;
  detail: string;
} {
  if (candles.length < 3) {
    return { supportive: false, detail: 'Insufficient recent candles for price-action confirmation' };
  }
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const range = Math.max(1e-9, last.high - last.low);
  const closePos = (last.close - last.low) / range;

  if (direction === 'BUY') {
    const bullBody = last.close > last.open;
    const upperClose = closePos >= 0.6;
    const higherClose = last.close > prev.close;
    const supportive = (bullBody && upperClose) || (bullBody && higherClose);
    return {
      supportive,
      detail: supportive
        ? 'Bullish candle displacement / upper-range close'
        : 'No decisive bullish candle displacement on latest bar',
    };
  }

  const bearBody = last.close < last.open;
  const lowerClose = closePos <= 0.4;
  const lowerPrevClose = last.close < prev.close;
  const supportive = (bearBody && lowerClose) || (bearBody && lowerPrevClose);
  return {
    supportive,
    detail: supportive
      ? 'Bearish candle displacement / lower-range close'
      : 'No decisive bearish candle displacement on latest bar',
  };
}

export function evaluateDirectionalScenario(params: {
  direction: 'BUY' | 'SELL';
  candles: Candle[];
  indicators: IndicatorBundle;
  smc: SmcOverlayBundle;
  multiTimeframe: MultiTimeframeBias[];
  primaryTimeframe?: Timeframe;
  mtfReport?: MtfSynthesisReport;
  decimals: number;
  dataFreshness: FreshnessStatus;
}): DirectionalScenario {
  const {
    direction,
    candles,
    indicators,
    smc,
    multiTimeframe,
    primaryTimeframe,
    mtfReport,
    decimals,
    dataFreshness,
  } = params;

  const isBuy = direction === 'BUY';
  const targetTrend = isBuy ? 'BULLISH' : 'BEARISH';
  const oppositeTrend = isBuy ? 'BEARISH' : 'BULLISH';
  const currentPrice = candles[candles.length - 1]?.close ?? 0;
  const atr = indicators.atr14 ?? currentPrice * 0.004;

  const levels = buildDirectionalLevels({
    direction,
    currentPrice,
    atr,
    decimals,
    smc,
  });

  const supportingFactors: string[] = [];
  const rejectingFactors: string[] = [];

  // 1. Multi-Timeframe Alignment (0-25)
  const primary =
    (primaryTimeframe
      ? multiTimeframe.find((m) => m.timeframe === primaryTimeframe)
      : undefined) ?? multiTimeframe[0];
  const otherTfs = multiTimeframe.filter((m) => m !== primary);
  const availTfs = multiTimeframe.filter((m) => m.available !== false);
  const alignedCount = availTfs.filter((m) => m.trend === targetTrend).length;
  const opposedCount = availTfs.filter((m) => m.trend === oppositeTrend).length;
  const neutralCount = availTfs.filter((m) => m.trend === 'NEUTRAL').length;

  const htfRaw =
    (alignedCount / Math.max(1, availTfs.length)) * 25 -
    opposedCount * 5 -
    neutralCount * 1.25 -
    (mtfReport ? mtfReport.missingTimeframes.length * 1.5 : 0);
  const htfScore = Math.max(0, Math.min(25, Math.round(htfRaw)));

  if (primary?.trend === targetTrend) {
    supportingFactors.push(`${primary.timeframe} structure & EMAs are ${targetTrend} (${primary.structure}).`);
  } else if (primary?.trend === oppositeTrend) {
    rejectingFactors.push(`${primary.timeframe} trend is ${oppositeTrend}, opposing a ${direction} setup.`);
  } else if (primary) {
    rejectingFactors.push(`${primary.timeframe} structure is NEUTRAL (${primary.structure}).`);
  }

  for (const tfItem of otherTfs) {
    if (tfItem.available === false) {
      rejectingFactors.push(`${tfItem.timeframe} data unavailable in current snapshot.`);
    } else if (tfItem.trend === targetTrend) {
      supportingFactors.push(`${tfItem.timeframe} (${tfItem.role ?? 'TF'}) confirms ${targetTrend} bias.`);
    } else if (tfItem.trend === oppositeTrend) {
      rejectingFactors.push(`${tfItem.timeframe} (${tfItem.role ?? 'TF'}) opposes (${tfItem.trend}).`);
    } else {
      rejectingFactors.push(`${tfItem.timeframe} (${tfItem.role ?? 'TF'}) is NEUTRAL (${tfItem.structure}).`);
    }
  }

  // 2. Market Structure & Dealing Range (0-20)
  const matchingBos = smc.structureEvents.some((e) =>
    isBuy ? e.label.toLowerCase().includes('bull') : e.label.toLowerCase().includes('bear'),
  );
  const opposingBos = smc.structureEvents.some((e) =>
    isBuy ? e.label.toLowerCase().includes('bear') : e.label.toLowerCase().includes('bull'),
  );
  const zoneAligned =
    (isBuy && smc.dealingRange?.zone === 'DISCOUNT') ||
    (!isBuy && smc.dealingRange?.zone === 'PREMIUM');
  const zoneChasing =
    (isBuy && smc.dealingRange?.zone === 'PREMIUM') ||
    (!isBuy && smc.dealingRange?.zone === 'DISCOUNT');

  let structureScore = 4;
  if (matchingBos) {
    structureScore += 9;
    supportingFactors.push(`Recent ${isBuy ? 'Bullish' : 'Bearish'} BOS/CHoCH structural event detected.`);
  } else if (opposingBos) {
    structureScore -= 2;
    rejectingFactors.push(`Recent ${isBuy ? 'Bearish' : 'Bullish'} BOS/CHoCH works against ${direction}.`);
  } else {
    rejectingFactors.push(`No confirmed ${isBuy ? 'Bullish' : 'Bearish'} BOS/CHoCH in recent swings.`);
  }

  if (zoneAligned) {
    structureScore += 7;
    supportingFactors.push(
      `Price sits in favorable ${smc.dealingRange!.zone} zone for ${direction}.`,
    );
  } else if (zoneChasing) {
    structureScore += 1;
    rejectingFactors.push(
      `Spot is extended in ${smc.dealingRange!.zone} (${isBuy ? 'poor discount for longs' : 'poor premium for shorts'}).`,
    );
  } else {
    structureScore += 3;
    rejectingFactors.push('Price is inside mid-range 50% equilibrium.');
  }
  structureScore = Math.max(0, Math.min(20, structureScore));

  // 3. Entry Zone (OB / FVG) & Price Action (0-15)
  const obType = isBuy ? 'OB_BULL' : 'OB_BEAR';
  const fvgType = isBuy ? 'FVG_BULL' : 'FVG_BEAR';
  const hasOb = smc.orderBlocks.some((z) => !z.mitigated && z.type === obType);
  const hasFvg = smc.fairValueGaps.some((z) => !z.mitigated && z.type === fvgType);
  const pa = checkRecentPriceAction(candles, direction);

  let entryScore = 1;
  if (hasOb) {
    entryScore += 6;
    supportingFactors.push(`Unmitigated ${isBuy ? 'Bullish' : 'Bearish'} Order Block mapped.`);
  }
  if (hasFvg) {
    entryScore += 5;
    supportingFactors.push(`Unmitigated ${isBuy ? 'Bullish' : 'Bearish'} Fair Value Gap mapped.`);
  }
  if (!hasOb && !hasFvg) {
    rejectingFactors.push(`No unmitigated ${isBuy ? 'Bullish' : 'Bearish'} OB or FVG zone nearby.`);
  }
  if (pa.supportive) {
    entryScore += 3;
    supportingFactors.push(pa.detail);
  } else {
    rejectingFactors.push(pa.detail);
  }
  entryScore = Math.max(0, Math.min(15, entryScore));

  // 4. Liquidity Draw / Sweep (0-10)
  const drawPool = isBuy
    ? smc.liquidityZones.find((z) => z.type === 'LIQ_BSL')
    : smc.liquidityZones.find((z) => z.type === 'LIQ_SSL');
  const sweepPool = isBuy
    ? smc.liquidityZones.find((z) => z.type === 'LIQ_SSL')
    : smc.liquidityZones.find((z) => z.type === 'LIQ_BSL');

  let liquidityScore = 2;
  if (drawPool) {
    liquidityScore += 4;
    supportingFactors.push(`${drawPool.label} target liquidity pool mapped ahead.`);
  }
  if (sweepPool) {
    liquidityScore += 4;
    supportingFactors.push(`${sweepPool.label} resting liquidity provides sweep/invalidation reference.`);
  }
  if (!drawPool && !sweepPool) {
    rejectingFactors.push('No prominent BSL/SSL equal-high/equal-low pools detected.');
  }
  liquidityScore = Math.max(0, Math.min(10, liquidityScore));

  // 5. Indicators: EMA / RSI / MACD (0-15) — strictly symmetric
  const { latestEma20, latestEma50, latestEma200, latestRsi, latestMacd } = indicators;
  let indScore = 0;

  if (latestEma20 !== null && latestEma50 !== null) {
    const emaAligned = isBuy
      ? currentPrice > latestEma20 && latestEma20 > latestEma50
      : currentPrice < latestEma20 && latestEma20 < latestEma50;
    const emaMacroAligned =
      latestEma200 === null
        ? true
        : isBuy
          ? currentPrice > latestEma200
          : currentPrice < latestEma200;

    if (emaAligned && emaMacroAligned) {
      indScore += 6;
      supportingFactors.push(
        `EMA20/50/200 stacked ${isBuy ? 'bullishly above' : 'bearishly below'} trend.`,
      );
    } else if (emaAligned) {
      indScore += 4;
    } else {
      rejectingFactors.push(
        `EMA20/50 alignment does not support immediate ${direction} continuation.`,
      );
    }
  }

  let rsiExhausted = false;
  if (latestRsi !== null) {
    const rsiHealthy = isBuy
      ? latestRsi >= 45 && latestRsi <= 68
      : latestRsi <= 55 && latestRsi >= 32;
    rsiExhausted = isBuy ? latestRsi > 72 : latestRsi < 28;
    const rsiAgainst = isBuy ? latestRsi < 40 : latestRsi > 60;

    if (rsiHealthy) {
      indScore += 4;
      supportingFactors.push(`RSI(14) at ${latestRsi.toFixed(1)} supports ${direction} momentum.`);
    } else if (rsiExhausted) {
      indScore += 1;
      rejectingFactors.push(
        `RSI(14) at ${latestRsi.toFixed(1)} is ${isBuy ? 'overbought (>72)' : 'oversold (<28)'} — chasing risk.`,
      );
    } else if (rsiAgainst) {
      rejectingFactors.push(
        `RSI(14) at ${latestRsi.toFixed(1)} reflects ${isBuy ? 'bearish' : 'bullish'} momentum.`,
      );
    } else {
      indScore += 2;
    }
  }

  let macdAligned = false;
  if (latestMacd) {
    macdAligned = isBuy
      ? latestMacd.histogram > 0 && latestMacd.macd >= latestMacd.signal
      : latestMacd.histogram < 0 && latestMacd.macd <= latestMacd.signal;
    const histAligned = isBuy ? latestMacd.histogram > 0 : latestMacd.histogram < 0;

    if (macdAligned) {
      indScore += 5;
      supportingFactors.push(
        `MACD line & histogram confirm ${isBuy ? 'bullish' : 'bearish'} impulse.`,
      );
    } else if (histAligned) {
      indScore += 3;
    } else {
      rejectingFactors.push(
        `MACD histogram (${latestMacd.histogram >= 0 ? '+' : ''}${latestMacd.histogram.toFixed(4)}) opposes ${direction}.`,
      );
    }
  }
  indScore = Math.max(0, Math.min(15, indScore));

  // 6. Risk/Reward Quality (0-10)
  const rrScore =
    levels.rrNumeric >= 2.2
      ? 10
      : levels.rrNumeric >= 1.8
        ? 8
        : levels.rrNumeric >= 1.5
          ? 6
          : 2;
  if (levels.rrNumeric < 1.5) {
    rejectingFactors.push(
      `TP2 Risk/Reward (1:${levels.rrNumeric.toFixed(2)}) is below the 1:1.50 minimum.`,
    );
  } else {
    supportingFactors.push(`TP2 Risk/Reward projected at ${levels.riskRewardTp2}.`);
  }

  // 7. Data Quality (0-5)
  const dataScore =
    dataFreshness === 'LIVE' && candles.length >= 200
      ? 5
      : dataFreshness === 'LIVE' || dataFreshness === 'DELAYED'
        ? 4
        : 1;
  if (dataFreshness === 'STALE' || dataFreshness === 'UNAVAILABLE') {
    rejectingFactors.push(`Market data feed is ${dataFreshness}; active signals blocked.`);
  }

  const confidenceBreakdown: ConfidenceFactor[] = [
    {
      factor: 'HTF Alignment',
      score: htfScore,
      maxScore: 25,
      detail: `${alignedCount}/${multiTimeframe.length} timeframes ${targetTrend.toLowerCase()}`,
    },
    {
      factor: 'Market Structure',
      score: structureScore,
      maxScore: 20,
      detail: `${matchingBos ? 'BOS/CHoCH aligned' : 'Awaiting clean BOS'} · ${smc.dealingRange?.zone ?? 'Range'}`,
    },
    {
      factor: 'Entry Zone & PA',
      score: entryScore,
      maxScore: 15,
      detail: `${hasOb ? 'OB' : 'No OB'} · ${hasFvg ? 'FVG' : 'No FVG'} · ${pa.supportive ? 'PA aligned' : 'Weak PA'}`,
    },
    {
      factor: 'Liquidity Context',
      score: liquidityScore,
      maxScore: 10,
      detail: smc.liquidityZones.length > 0 ? `${smc.liquidityZones.length} BSL/SSL pools` : 'No clear pools',
    },
    {
      factor: 'Indicator Confluence',
      score: indScore,
      maxScore: 15,
      detail: `RSI ${latestRsi !== null ? latestRsi.toFixed(1) : 'N/A'} · MACD ${latestMacd ? (latestMacd.histogram >= 0 ? '+hist' : '-hist') : 'N/A'}`,
    },
    {
      factor: 'Risk/Reward Quality',
      score: rrScore,
      maxScore: 10,
      detail: `TP2 ${levels.riskRewardTp2}`,
    },
    {
      factor: 'Data Quality',
      score: dataScore,
      maxScore: 5,
      detail: `${dataFreshness} · ${candles.length} OHLC bars`,
    },
  ];

  const totalScore = Math.max(
    0,
    Math.min(100, confidenceBreakdown.reduce((acc, f) => acc + f.score, 0)),
  );

  // Strict symmetric confirmation gates
  let hasHtfSupport: boolean;
  let hasLtfEntrySupport = true;
  let hasSnapshotDataIntegrity = dataFreshness === 'LIVE' || dataFreshness === 'DELAYED';
  let htfGateDetail = '';
  let ltfGateDetail = '';
  let dataGateDetail = `Feed ${dataFreshness} (${candles.length} bars)`;

  if (mtfReport) {
    const byTf = new Map(mtfReport.timeframeBreakdown.map((b) => [b.timeframe, b]));
    const primaryItem = byTf.get(mtfReport.analyzedTimeframe);
    const d1Item = byTf.get('D1');
    const h4Item = byTf.get('H4');
    const h1Item = byTf.get('H1');
    const m15Item = byTf.get('M15');
    const m5Item = byTf.get('M5');
    const m1Item = byTf.get('M1');

    const criticalMissing =
      !primaryItem?.available ||
      !h4Item?.available ||
      !h1Item?.available ||
      (!m15Item?.available && !m5Item?.available) ||
      mtfReport.missingTimeframes.length >= 3;

    const criticalStale = mtfReport.staleTimeframes.some(
      (tf) =>
        tf === mtfReport.analyzedTimeframe ||
        tf === 'D1' ||
        tf === 'H4' ||
        tf === 'H1' ||
        tf === 'M15' ||
        tf === 'M5',
    );

    if (criticalMissing) {
      hasSnapshotDataIntegrity = false;
      dataGateDetail = `Missing critical timeframes: ${mtfReport.missingTimeframes.join(', ')}`;
      rejectingFactors.unshift(
        `Missing critical timeframe data (${mtfReport.missingTimeframes.join(', ')}) — confirmation blocked.`,
      );
    }
    if (criticalStale) {
      hasSnapshotDataIntegrity = false;
      dataGateDetail = `Stale timeframes: ${mtfReport.staleTimeframes.join(', ')}`;
      rejectingFactors.unshift(
        `Stale timeframe snapshot (${mtfReport.staleTimeframes.join(', ')}) — confirmation blocked.`,
      );
    }

    const isIntradayTf =
      mtfReport.analyzedTimeframe === 'M1' ||
      mtfReport.analyzedTimeframe === 'M5' ||
      mtfReport.analyzedTimeframe === 'M15' ||
      mtfReport.analyzedTimeframe === 'M30';
    const h4AndH1Aligned = Boolean(
      h4Item?.available &&
        h4Item.freshness !== 'STALE' &&
        h1Item?.available &&
        h1Item.freshness !== 'STALE' &&
        h4Item.trend === targetTrend &&
        h1Item.trend === targetTrend,
    );

    hasHtfSupport =
      mtfReport.higherTimeframeBias === targetTrend ||
      (isIntradayTf && h4AndH1Aligned);

    if (!hasHtfSupport) {
      htfGateDetail = `HTF Bias is ${mtfReport.higherTimeframeBias} (D1: ${d1Item?.trend ?? 'N/A'}, H4: ${h4Item?.trend ?? 'N/A'}, H1: ${h1Item?.trend ?? 'N/A'})`;
      rejectingFactors.unshift(
        `Higher-timeframe bias (${mtfReport.higherTimeframeBias}) does not cleanly support ${direction}.`,
      );
    } else if (isIntradayTf && h4AndH1Aligned && mtfReport.higherTimeframeBias !== targetTrend) {
      htfGateDetail = `Intraday HTF H4+H1 aligned ${targetTrend} (D1 macro ${d1Item?.trend ?? 'N/A'})`;
      supportingFactors.push(
        `H4 and H1 both align ${targetTrend} for intraday ${mtfReport.analyzedTimeframe} setup (D1 ${d1Item?.trend ?? 'N/A'} counter-context noted).`,
      );
    } else {
      htfGateDetail = `HTF Bias ${mtfReport.higherTimeframeBias} supports ${direction}`;
    }

    const entryConfirmItems = [m15Item, m5Item].filter(
      (i): i is NonNullable<typeof i> => Boolean(i && i.available && i.freshness !== 'STALE'),
    );
    const anyLtfOpposes = entryConfirmItems.some((i) => i.trend === oppositeTrend);
    const anyLtfConfirms = entryConfirmItems.some((i) => i.trend === targetTrend);
    const m1LiveOpposes = Boolean(
      m1Item && m1Item.available && m1Item.freshness !== 'STALE' && m1Item.trend === oppositeTrend,
    );

    if (anyLtfOpposes) {
      hasLtfEntrySupport = false;
      const badLtf = entryConfirmItems.find((i) => i.trend === oppositeTrend)!;
      ltfGateDetail = `${badLtf.timeframe} (${badLtf.trend}) opposes ${direction}`;
      rejectingFactors.unshift(
        `Lower-timeframe conflict: ${badLtf.timeframe} entry structure is ${badLtf.trend}, opposing ${direction}.`,
      );
    } else if (m1LiveOpposes) {
      hasLtfEntrySupport = false;
      ltfGateDetail = `M1 entry timing (${m1Item!.trend}) opposes ${direction}`;
      rejectingFactors.unshift(
        `Lower-timeframe timing conflict: M1 entry timing is ${m1Item!.trend}, opposing ${direction}.`,
      );
    } else if (!anyLtfConfirms) {
      hasLtfEntrySupport = false;
      ltfGateDetail = `M15 (${m15Item?.trend ?? 'N/A'}) & M5 (${m5Item?.trend ?? 'N/A'}) neutral/unconfirmed`;
      rejectingFactors.unshift(
        `Missing lower-timeframe entry confirmation on M15/M5 for ${direction}.`,
      );
    } else {
      ltfGateDetail = `M15: ${m15Item?.trend ?? 'N/A'} · M5: ${m5Item?.trend ?? 'N/A'} · M1: ${m1Item?.trend ?? 'N/A'}`;
    }
  } else {
    hasHtfSupport =
      otherTfs.length === 0
        ? primary?.trend === targetTrend
        : otherTfs.some((h) => h.trend === targetTrend) &&
          !otherTfs.some((h) => h.trend === oppositeTrend);
    htfGateDetail = hasHtfSupport
      ? `Higher TFs support ${direction}`
      : `Higher TFs do not align ${direction}`;
    ltfGateDetail = `Primary TF ${primary?.timeframe ?? 'N/A'}: ${primary?.trend ?? 'NEUTRAL'}`;
  }

  if (levels.entryDistanceAtr > 1.8) {
    rejectingFactors.push(
      `Entry anchor (${levels.anchorLabel}) is ${levels.entryDistanceAtr.toFixed(1)}x ATR away from current price.`,
    );
  }

  const primaryAligned = primary?.trend === targetTrend;
  const smcTriggerPresent = hasOb || hasFvg || matchingBos;
  const macdAlignedGate = Boolean(
    latestMacd && (isBuy ? latestMacd.histogram > 0 : latestMacd.histogram < 0),
  );
  const rrGatePassed = levels.rrNumeric >= 1.5;
  const distanceGatePassed = levels.entryDistanceAtr <= 1.8;
  const scoreGatePassed = totalScore >= 68;

  const gateChecks: GateCheckResult[] = [
    {
      key: 'data_integrity',
      label: 'Snapshot Data Freshness',
      passed: hasSnapshotDataIntegrity,
      detail: dataGateDetail,
    },
    {
      key: 'primary_trend',
      label: `Primary TF (${primary?.timeframe ?? primaryTimeframe ?? 'Chart'}) Trend`,
      passed: primaryAligned,
      detail: primary
        ? `${primary.timeframe} is ${primary.trend} (${primary.structure})`
        : 'Primary timeframe unavailable',
    },
    {
      key: 'htf_support',
      label: 'Higher-Timeframe Bias (HTF)',
      passed: hasHtfSupport,
      detail: htfGateDetail,
    },
    {
      key: 'ltf_confirmation',
      label: 'Lower-Timeframe Entry (M15/M5/M1)',
      passed: hasLtfEntrySupport,
      detail: ltfGateDetail,
    },
    {
      key: 'smc_trigger',
      label: 'SMC Trigger (OB / FVG / BOS)',
      passed: smcTriggerPresent,
      detail: smcTriggerPresent
        ? [hasOb ? 'OB' : null, hasFvg ? 'FVG' : null, matchingBos ? 'BOS/CHoCH' : null]
            .filter(Boolean)
            .join(' + ')
        : `No unmitigated ${direction} OB, FVG, or BOS`,
    },
    {
      key: 'rsi_exhaustion',
      label: isBuy ? 'RSI Not Overbought (<= 72)' : 'RSI Not Oversold (>= 28)',
      passed: !rsiExhausted,
      detail:
        latestRsi !== null
          ? `RSI(14) = ${latestRsi.toFixed(1)}`
          : 'RSI unavailable',
    },
    {
      key: 'macd_momentum',
      label: isBuy ? 'MACD Histogram > 0' : 'MACD Histogram < 0',
      passed: macdAlignedGate,
      detail: latestMacd
        ? `Histogram ${latestMacd.histogram >= 0 ? '+' : ''}${latestMacd.histogram.toFixed(4)}`
        : 'MACD unavailable',
    },
    {
      key: 'risk_reward',
      label: 'TP2 Risk/Reward >= 1:1.50',
      passed: rrGatePassed,
      detail: `TP2 ${levels.riskRewardTp2}`,
    },
    {
      key: 'entry_distance',
      label: 'Entry Distance <= 1.8x ATR',
      passed: distanceGatePassed,
      detail: `${levels.entryDistanceAtr.toFixed(2)}x ATR (${levels.anchorLabel})`,
    },
    {
      key: 'quality_threshold',
      label: 'Directional Score >= 68/100',
      passed: scoreGatePassed,
      detail: `${totalScore}/100`,
    },
  ];

  const confirmed = gateChecks.every((g) => g.passed);

  const slStr = levels.stopLoss.toFixed(decimals);
  const invalidationReason = isBuy
    ? `Break and candle close below ${slStr} (${levels.anchorLabel}) invalidates this ${confirmed ? '' : 'hypothetical '}BUY setup.`
    : `Break and candle close above ${slStr} (${levels.anchorLabel}) invalidates this ${confirmed ? '' : 'hypothetical '}SELL setup.`;

  const triggerCondition = isBuy
    ? `Confirmed bullish BOS/CHoCH + HTF alignment + M15/M5 entry confirmation out of ${levels.anchorLabel} (${levels.entryZone.low.toFixed(decimals)}–${levels.entryZone.high.toFixed(decimals)}) with RSI <= 68.`
    : `Confirmed bearish BOS/CHoCH + HTF alignment + M15/M5 entry confirmation out of ${levels.anchorLabel} (${levels.entryZone.low.toFixed(decimals)}–${levels.entryZone.high.toFixed(decimals)}) with RSI >= 32.`;

  const htfAlignedSummary =
    otherTfs.length > 0
      ? otherTfs.map((h) => `${h.timeframe}: ${h.available === false ? 'N/A' : h.trend}`).join(' · ')
      : `${primary?.timeframe ?? 'TF'}: ${primary?.trend ?? 'NEUTRAL'}`;

  return {
    direction,
    score: totalScore,
    confirmed,
    supportingFactors,
    rejectingFactors,
    triggerCondition,
    supportingStructure: `${matchingBos ? `${isBuy ? 'Bullish' : 'Bearish'} BOS/CHoCH` : 'No fresh structural break'} · ${smc.dealingRange?.zone ?? 'Equilibrium'} · ${levels.anchorLabel}`,
    htfConfirmation: htfAlignedSummary,
    entryZone: levels.entryZone,
    entryDistancePts: levels.entryDistancePts,
    entryDistancePct: levels.entryDistancePct,
    entryDistanceAtr: levels.entryDistanceAtr,
    entryDistanceNote: levels.entryDistanceNote,
    stopLoss: levels.stopLoss,
    takeProfits: levels.takeProfits,
    riskRewardTp1: levels.riskRewardTp1,
    riskRewardTp2: levels.riskRewardTp2,
    riskRewardTp3: levels.riskRewardTp3,
    rrNumeric: levels.rrNumeric,
    invalidationLevel: levels.invalidationLevel,
    invalidationReason,
    anchorLabel: levels.anchorLabel,
    confidenceBreakdown,
    gateChecks,
  };
}

export const MIN_HYPOTHETICAL_QUALITY_SCORE = 45;

function isScenarioValidForBox(s: DirectionalScenario): boolean {
  const { entryZone, stopLoss, takeProfits } = s;
  if (
    !Number.isFinite(entryZone.optimal) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(takeProfits.tp1) ||
    !Number.isFinite(takeProfits.tp2) ||
    !Number.isFinite(takeProfits.tp3) ||
    entryZone.optimal <= 0 ||
    stopLoss <= 0 ||
    s.rrNumeric < 1.5
  ) {
    return false;
  }
  if (s.direction === 'BUY') {
    return (
      stopLoss < entryZone.optimal &&
      takeProfits.tp1 > entryZone.optimal &&
      takeProfits.tp2 >= takeProfits.tp1 &&
      takeProfits.tp3 >= takeProfits.tp2
    );
  }
  return (
    stopLoss > entryZone.optimal &&
    takeProfits.tp1 < entryZone.optimal &&
    takeProfits.tp2 <= takeProfits.tp1 &&
    takeProfits.tp3 <= takeProfits.tp2
  );
}

function buildSignalDiagnosticsPayload(params: {
  buy: DirectionalScenario;
  sell: DirectionalScenario;
  signal: SignalDirection;
  selectedScenario: DirectionalScenario;
  confidence: number;
  dataFreshness: FreshnessStatus;
  mtfReport?: MtfSynthesisReport;
  exactWaitReason: string | null;
  extraFailedGates?: GateCheckResult[];
}): SignalDiagnostics {
  const {
    buy,
    sell,
    signal,
    selectedScenario,
    confidence,
    dataFreshness,
    mtfReport,
    exactWaitReason,
    extraFailedGates = [],
  } = params;
  const leadingDirection: 'BUY' | 'SELL' | 'TIE' =
    buy.score > sell.score ? 'BUY' : sell.score > buy.score ? 'SELL' : 'TIE';
  const leadingRawScore =
    signal === 'BUY'
      ? buy.score
      : signal === 'SELL'
        ? sell.score
        : Math.max(buy.score, sell.score);

  const rawChecks = selectedScenario.gateChecks ?? [];
  const passed = rawChecks.filter((g) => g.passed);
  const failedFromGates = rawChecks.filter((g) => !g.passed);
  const seenKeys = new Set<string>(failedFromGates.map((g) => g.key));
  const combinedFailed = [...failedFromGates];
  for (const extra of extraFailedGates) {
    if (!seenKeys.has(extra.key)) {
      seenKeys.add(extra.key);
      combinedFailed.unshift(extra);
    }
  }

  return {
    buyScore: buy.score,
    sellScore: sell.score,
    leadingDirection,
    leadingRawScore,
    setupQuality: confidence,
    setupQualityCapped: signal === 'WAIT' && leadingRawScore > confidence,
    confirmationThreshold: 68,
    mtfAlignmentScore: mtfReport?.alignmentScore ?? leadingRawScore,
    mtfOverallBias: mtfReport?.overallDirectionalBias ?? 'NEUTRAL',
    higherTimeframeBias: mtfReport?.higherTimeframeBias ?? 'NEUTRAL',
    lowerTimeframeDirection: mtfReport?.lowerTimeframeDirection ?? 'NEUTRAL',
    dataFreshness,
    missingTimeframes: mtfReport?.missingTimeframes ?? [],
    staleTimeframes: mtfReport?.staleTimeframes ?? [],
    conditionsPassed: passed,
    conditionsFailed: combinedFailed,
    exactWaitReason,
  };
}

export function selectDirectionNeutralSignal(params: {
  buy: DirectionalScenario;
  sell: DirectionalScenario;
  multiTimeframe: MultiTimeframeBias[];
  mtfReport?: MtfSynthesisReport;
  indicators: IndicatorBundle;
  smc: SmcOverlayBundle;
  dataFreshness?: FreshnessStatus;
}): {
  signal: SignalDirection;
  hypotheticalDirection: 'BUY' | 'SELL' | null;
  selectedScenario: DirectionalScenario;
  confidence: number;
  waitReasons: string[];
  conflictExplanation: string;
  diagnostics: SignalDiagnostics;
} {
  const {
    buy,
    sell,
    multiTimeframe,
    mtfReport,
    dataFreshness = 'LIVE',
  } = params;

  const criticalStale = Boolean(
    mtfReport &&
      mtfReport.staleTimeframes.some(
        (tf) =>
          tf === mtfReport.analyzedTimeframe ||
          tf === 'D1' ||
          tf === 'H4' ||
          tf === 'H1' ||
          tf === 'M15' ||
          tf === 'M5',
      ),
  );
  const criticalMissing = Boolean(
    mtfReport &&
      (!mtfReport.timeframeBreakdown.find((b) => b.timeframe === mtfReport.analyzedTimeframe)?.available ||
        !mtfReport.timeframeBreakdown.find((b) => b.timeframe === 'H4')?.available ||
        !mtfReport.timeframeBreakdown.find((b) => b.timeframe === 'H1')?.available ||
        mtfReport.missingTimeframes.length >= 3),
  );
  const dataInvalidOrStale =
    dataFreshness === 'STALE' ||
    dataFreshness === 'UNAVAILABLE' ||
    criticalStale ||
    criticalMissing ||
    (mtfReport ? !Number.isFinite(mtfReport.analyzedPrice) || mtfReport.analyzedPrice <= 0 : false);

  const fallbackScenario = buy.score >= sell.score ? buy : sell;

  // Safety Gate 0: Stale, missing, or invalid market data -> WAIT with NO position box or misleading scenario
  if (dataInvalidOrStale) {
    const dataReasons: string[] = [
      dataFreshness === 'STALE' || dataFreshness === 'UNAVAILABLE'
        ? `Market data feed is ${dataFreshness} — chart scenario blocked to prevent misleading signals.`
        : 'Critical timeframe market data is stale or missing — chart scenario blocked.',
      ...(mtfReport?.conflictReasons ?? []),
    ];
    const confidence = Math.min(44, Math.max(buy.score, sell.score));
    const exactWaitReason = dataReasons[0];
    return {
      signal: 'WAIT',
      hypotheticalDirection: null,
      selectedScenario: fallbackScenario,
      confidence,
      waitReasons: Array.from(new Set(dataReasons)).slice(0, 7),
      conflictExplanation: `Data safety gate active (${dataFreshness}): BUY (${buy.score}/100) vs SELL (${sell.score}/100) recorded, but no chart scenario is projected without verified live data.`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'WAIT',
        selectedScenario: fallbackScenario,
        confidence,
        dataFreshness,
        mtfReport,
        exactWaitReason,
        extraFailedGates: [
          {
            key: 'data_safety_gate',
            label: 'Verified Live Multi-Timeframe Feed',
            passed: false,
            detail: exactWaitReason,
          },
        ],
      }),
    };
  }

  // Case 1: Conflicting double confirmation -> WAIT; show ONLY higher-scoring hypothetical if strictly higher
  if (buy.confirmed && sell.confirmed) {
    let hypDir: 'BUY' | 'SELL' | null = null;
    if (buy.score > sell.score && buy.score >= MIN_HYPOTHETICAL_QUALITY_SCORE && isScenarioValidForBox(buy)) {
      hypDir = 'BUY';
    } else if (sell.score > buy.score && sell.score >= MIN_HYPOTHETICAL_QUALITY_SCORE && isScenarioValidForBox(sell)) {
      hypDir = 'SELL';
    }
    const chosenScenario = hypDir === 'SELL' ? sell : buy;
    const confidence = Math.min(64, Math.max(buy.score, sell.score));
    const exactWaitReason = `Conflicting dual confirmation: BUY (${buy.score}/100) and SELL (${sell.score}/100) both triggered simultaneously.`;
    return {
      signal: 'WAIT',
      hypotheticalDirection: hypDir,
      selectedScenario: chosenScenario,
      confidence,
      waitReasons: [
        `Both BUY (${buy.score}/100) and SELL (${sell.score}/100) registered competing triggers — standing aside until conflict resolves.`,
        ...(hypDir === null
          ? ['Equal BUY and SELL Setup Quality scores — no directional chart scenario displayed.']
          : []),
        ...(mtfReport?.conflictReasons ?? []),
      ],
      conflictExplanation: `BUY and SELL setups show overlapping conflicting triggers (${buy.score} vs ${sell.score}).`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'WAIT',
        selectedScenario: chosenScenario,
        confidence,
        dataFreshness,
        mtfReport,
        exactWaitReason,
        extraFailedGates: [
          {
            key: 'directional_exclusivity',
            label: 'Unambiguous Single Direction',
            passed: false,
            detail: exactWaitReason,
          },
        ],
      }),
    };
  }

  // Case 2: Clear confirmed BUY (active BUY box only; never SELL)
  if (buy.confirmed && !sell.confirmed) {
    return {
      signal: 'BUY',
      hypotheticalDirection: null,
      selectedScenario: buy,
      confidence: buy.score,
      waitReasons: [],
      conflictExplanation: `BUY confirmed (${buy.score}/100 · Alignment ${mtfReport?.alignmentScore ?? buy.score}%) while SELL rejected (${sell.score}/100): ${sell.rejectingFactors[0] ?? 'bearish triggers absent'}.`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'BUY',
        selectedScenario: buy,
        confidence: buy.score,
        dataFreshness,
        mtfReport,
        exactWaitReason: null,
      }),
    };
  }

  // Case 3: Clear confirmed SELL (active SELL box only; never BUY)
  if (sell.confirmed && !buy.confirmed) {
    return {
      signal: 'SELL',
      hypotheticalDirection: null,
      selectedScenario: sell,
      confidence: sell.score,
      waitReasons: [],
      conflictExplanation: `SELL confirmed (${sell.score}/100 · Alignment ${mtfReport?.alignmentScore ?? sell.score}%) while BUY rejected (${buy.score}/100): ${buy.rejectingFactors[0] ?? 'bullish triggers absent'}.`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'SELL',
        selectedScenario: sell,
        confidence: sell.score,
        dataFreshness,
        mtfReport,
        exactWaitReason: null,
      }),
    };
  }

  // Case 4: Neither confirmed -> WAIT. Show ONLY the strictly higher-scoring hypothetical (>= 45 and valid R:R),
  // or NO hypothetical box when scores are equal or both below minimum setup-quality threshold.
  const waitReasons: string[] = [...(mtfReport?.conflictReasons ?? [])];

  if (waitReasons.length === 0) {
    const primary = multiTimeframe[0];
    for (let i = 1; i < multiTimeframe.length; i++) {
      const htf = multiTimeframe[i];
      if (
        primary &&
        primary.trend !== 'NEUTRAL' &&
        htf.trend !== 'NEUTRAL' &&
        primary.trend !== htf.trend
      ) {
        waitReasons.push(
          `${primary.timeframe} (${primary.trend}) conflicts with ${htf.timeframe} (${htf.trend}).`,
        );
      } else if (htf.trend === 'NEUTRAL') {
        waitReasons.push(`${htf.timeframe} structure is neutral (${htf.structure}).`);
      }
    }
    if (primary?.trend === 'NEUTRAL') {
      waitReasons.push(`${primary.timeframe} structure is neutral (${primary.structure}).`);
    }
  }

  if (buy.rejectingFactors[0]) {
    waitReasons.push(`BUY rejected (${buy.score}/100): ${buy.rejectingFactors[0]}`);
  }
  if (sell.rejectingFactors[0]) {
    waitReasons.push(`SELL rejected (${sell.score}/100): ${sell.rejectingFactors[0]}`);
  }

  const conflictSummary = mtfReport
    ? `HTF Bias: ${mtfReport.higherTimeframeBias} · LTF Direction: ${mtfReport.lowerTimeframeDirection} · Alignment ${mtfReport.alignmentScore}%`
    : '';

  // Subcase 4a: Both scores below minimum threshold -> WAIT with NO position box
  if (
    buy.score < MIN_HYPOTHETICAL_QUALITY_SCORE &&
    sell.score < MIN_HYPOTHETICAL_QUALITY_SCORE
  ) {
    const confidence = Math.max(buy.score, sell.score);
    const failedSummary = (fallbackScenario.gateChecks ?? [])
      .filter((g) => !g.passed)
      .slice(0, 3)
      .map((g) => g.label)
      .join('; ');
    const exactWaitReason = `Low confluence: BUY (${buy.score}/100) and SELL (${sell.score}/100) are both below ${MIN_HYPOTHETICAL_QUALITY_SCORE}/100${failedSummary ? ` (${failedSummary})` : ''}.`;
    waitReasons.unshift(
      `Both BUY (${buy.score}/100) and SELL (${sell.score}/100) are below the ${MIN_HYPOTHETICAL_QUALITY_SCORE}/100 minimum Setup Quality threshold — no chart position box displayed.`,
    );
    return {
      signal: 'WAIT',
      hypotheticalDirection: null,
      selectedScenario: fallbackScenario,
      confidence,
      waitReasons: Array.from(new Set(waitReasons)).slice(0, 7),
      conflictExplanation: `Low setup quality: BUY (${buy.score}/100) and SELL (${sell.score}/100) are both below ${MIN_HYPOTHETICAL_QUALITY_SCORE}/100; standing aside with no chart scenario.${conflictSummary ? ` (${conflictSummary})` : ''}`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'WAIT',
        selectedScenario: fallbackScenario,
        confidence,
        dataFreshness,
        mtfReport,
        exactWaitReason,
      }),
    };
  }

  // Subcase 4b: Equal Setup Quality scores -> neither direction leads -> WAIT with NO position box
  if (buy.score === sell.score) {
    const confidence = Math.min(64, buy.score);
    const exactWaitReason = `BUY (${buy.score}/100) equals SELL (${sell.score}/100) — no directional edge and failed confirmation gates.`;
    waitReasons.unshift(
      `Equal Setup Quality: BUY (${buy.score}/100) and SELL (${sell.score}/100) are tied — no chart scenario displayed until a directional edge emerges.`,
    );
    return {
      signal: 'WAIT',
      hypotheticalDirection: null,
      selectedScenario: buy,
      confidence,
      waitReasons: Array.from(new Set(waitReasons)).slice(0, 7),
      conflictExplanation: `Equal Setup Quality conflict: BUY (${buy.score}/100) ties SELL (${sell.score}/100) — neither hypothetical box is displayed.${conflictSummary ? ` (${conflictSummary})` : ''}`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'WAIT',
        selectedScenario: buy,
        confidence,
        dataFreshness,
        mtfReport,
        exactWaitReason,
        extraFailedGates: [
          {
            key: 'directional_edge',
            label: 'Clear Directional Lead (BUY != SELL)',
            passed: false,
            detail: `BUY ${buy.score}/100 tied with SELL ${sell.score}/100`,
          },
        ],
      }),
    };
  }

  // Subcase 4c: One direction has strictly higher Setup Quality score (>= 45)
  const higherDir: 'BUY' | 'SELL' = buy.score > sell.score ? 'BUY' : 'SELL';
  const higherScenario = higherDir === 'BUY' ? buy : sell;
  const lowerScenario = higherDir === 'BUY' ? sell : buy;
  const confidence = Math.min(64, higherScenario.score);
  const failedGates = (higherScenario.gateChecks ?? []).filter((g) => !g.passed);
  const failedGateText =
    failedGates.length > 0
      ? failedGates.map((g) => `${g.label} (${g.detail})`).slice(0, 3).join('; ')
      : higherScenario.rejectingFactors[0] ?? 'confirmation gates incomplete';

  if (!isScenarioValidForBox(higherScenario)) {
    const exactWaitReason = `${higherDir} scored ${higherScenario.score}/100 but failed level/R:R validation: ${failedGateText}.`;
    waitReasons.unshift(
      `Leading ${higherDir} scenario (${higherScenario.score}/100) failed minimum R:R (1:1.50) or structural level validation — no chart scenario displayed.`,
    );
    return {
      signal: 'WAIT',
      hypotheticalDirection: null,
      selectedScenario: higherScenario,
      confidence,
      waitReasons: Array.from(new Set(waitReasons)).slice(0, 7),
      conflictExplanation: `WAIT: ${higherDir} (${higherScenario.score}/100) leads ${lowerScenario.direction} (${lowerScenario.score}/100) but failed minimum R:R/level validation.${conflictSummary ? ` (${conflictSummary})` : ''}`,
      diagnostics: buildSignalDiagnosticsPayload({
        buy,
        sell,
        signal: 'WAIT',
        selectedScenario: higherScenario,
        confidence,
        dataFreshness,
        mtfReport,
        exactWaitReason,
      }),
    };
  }

  const exactWaitReason =
    higherScenario.score > 64
      ? `${higherDir} scored ${higherScenario.score}/100 (Quality capped at 64/100 on WAIT) — failed ${failedGates.length} gate${failedGates.length === 1 ? '' : 's'}: ${failedGateText}.`
      : `${higherDir} leads (${higherScenario.score}/100 vs ${lowerScenario.direction} ${lowerScenario.score}/100) — failed ${failedGates.length} gate${failedGates.length === 1 ? '' : 's'}: ${failedGateText}.`;

  const conflictExplanation =
    Math.abs(buy.score - sell.score) <= 6
      ? `WAIT: ${higherDir} Hypothetical (${higherScenario.score}/100) slightly leads ${lowerScenario.direction} (${lowerScenario.score}/100); only ${higherDir} Hypothetical is projected while confirmation gates remain incomplete.${conflictSummary ? ` (${conflictSummary})` : ''}`
      : `WAIT: ${higherDir} Hypothetical (${higherScenario.score}/100) leads ${lowerScenario.direction} (${lowerScenario.score}/100) and failed confirmation gates — lower-scoring ${lowerScenario.direction} scenario hidden from chart.${conflictSummary ? ` (${conflictSummary})` : ''}`;

  return {
    signal: 'WAIT',
    hypotheticalDirection: higherDir,
    selectedScenario: higherScenario,
    confidence,
    waitReasons: Array.from(new Set(waitReasons)).slice(0, 7),
    conflictExplanation,
    diagnostics: buildSignalDiagnosticsPayload({
      buy,
      sell,
      signal: 'WAIT',
      selectedScenario: higherScenario,
      confidence,
      dataFreshness,
      mtfReport,
      exactWaitReason,
    }),
  };
}

function toTimeframeConfirmationDetail(
  tf: Timeframe,
  item: MtfTimeframeAnalysis | undefined,
  referenceTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL',
): TimeframeConfirmationDetail {
  const role = item?.role ?? (tf === 'H4' || tf === 'H1' ? 'HTF' : 'LTF');
  if (!item || !item.available) {
    return {
      timeframe: tf,
      role,
      available: false,
      freshness: item?.freshness ?? 'UNAVAILABLE',
      barState: 'UNAVAILABLE',
      trend: 'NEUTRAL',
      status: 'UNAVAILABLE',
      summary: item?.unavailableReason ?? `${tf} snapshot unavailable.`,
    };
  }
  if (item.freshness === 'STALE' || item.freshness === 'UNAVAILABLE') {
    return {
      timeframe: tf,
      role,
      available: true,
      freshness: item.freshness,
      barState: item.barState,
      trend: item.trend,
      status: 'STALE',
      summary: `${tf} feed is ${item.freshness} (${item.trend}).`,
    };
  }
  let status: TimeframeConfirmationDetail['status'] = 'NEUTRAL';
  if (referenceTrend !== 'NEUTRAL') {
    if (item.trend === referenceTrend) status = 'ALIGNED';
    else if (item.trend !== 'NEUTRAL') status = 'CONFLICT';
  } else if (item.trend !== 'NEUTRAL') {
    status = 'NEUTRAL';
  }

  return {
    timeframe: tf,
    role,
    available: true,
    freshness: item.freshness,
    barState: item.barState,
    trend: item.trend,
    status,
    summary: `${tf} ${item.trend} (${item.structureLabel} · ${item.barState})`,
  };
}

export function buildConfirmationDetails(
  mtfReport: MtfSynthesisReport,
  referenceDirection: 'BUY' | 'SELL' | null,
): AnalysisConfirmationDetails {
  const byTf = new Map(mtfReport.timeframeBreakdown.map((b) => [b.timeframe, b]));
  const refTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    referenceDirection === 'BUY'
      ? 'BULLISH'
      : referenceDirection === 'SELL'
        ? 'BEARISH'
        : mtfReport.higherTimeframeBias === 'BULLISH' || mtfReport.higherTimeframeBias === 'BEARISH'
          ? mtfReport.higherTimeframeBias
          : 'NEUTRAL';

  return {
    h4: toTimeframeConfirmationDetail('H4', byTf.get('H4'), refTrend),
    h1: toTimeframeConfirmationDetail('H1', byTf.get('H1'), refTrend),
    m15: toTimeframeConfirmationDetail('M15', byTf.get('M15'), refTrend),
    m5: toTimeframeConfirmationDetail('M5', byTf.get('M5'), refTrend),
    m1: toTimeframeConfirmationDetail('M1', byTf.get('M1'), refTrend),
  };
}

export function computeDeterministicSnapshotId(params: {
  symbol: MarketSymbol;
  timeframe: Timeframe;
  snapshotTimestamp: number;
  analyzedPrice: number;
  mtfReport: MtfSynthesisReport;
}): string {
  const tfDigest = params.mtfReport.timeframeBreakdown
    .map(
      (b) =>
        `${b.timeframe}:${b.available ? '1' : '0'}:${b.latestBarTime ?? 0}:${b.latestClose ?? 0}:${b.candleCount}`,
    )
    .join('|');
  const raw = `${params.symbol}|${params.timeframe}|${params.snapshotTimestamp}|${params.analyzedPrice}|${tfDigest}`;
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 12);
  return `snap-${params.symbol.toLowerCase()}-${params.timeframe.toLowerCase()}-${hash}`;
}

