import type {
  Candle,
  IndicatorBundle,
  MultiTimeframeBias,
  SmcOverlayBundle,
  SmcZone,
  StructureLevel,
  Timeframe,
} from '../src/shared/types.ts';

export interface PivotPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export function detectSwings(candles: Candle[], lookback = 3): PivotPoint[] {
  const swings: PivotPoint[] = [];
  if (candles.length < lookback * 2 + 1) return swings;

  for (let i = lookback; i < candles.length - lookback; i++) {
    const curr = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= curr.high) isHigh = false;
      if (candles[j].low <= curr.low) isLow = false;
    }

    if (isHigh) {
      swings.push({ index: i, time: curr.time, price: curr.high, kind: 'HIGH' });
    }
    if (isLow) {
      swings.push({ index: i, time: curr.time, price: curr.low, kind: 'LOW' });
    }
  }

  return swings;
}

function detectFairValueGaps(candles: Candle[], atr: number): SmcZone[] {
  const fvgs: SmcZone[] = [];
  if (candles.length < 10) return fvgs;

  const minGap = atr > 0 ? atr * 0.14 : 0;
  const startIdx = Math.max(2, candles.length - 120);

  for (let i = startIdx; i < candles.length; i++) {
    const c1 = candles[i - 2];
    const c2 = candles[i - 1];
    const c3 = candles[i];

    // Bullish FVG: c3.low > c1.high
    if (c3.low > c1.high && c3.low - c1.high >= minGap && c2.close > c2.open) {
      const top = c3.low;
      const bottom = c1.high;
      let mitigated = false;
      for (let k = i + 1; k < candles.length; k++) {
        if (candles[k].low <= bottom) {
          mitigated = true;
          break;
        }
      }
      fvgs.push({
        id: `fvg-bull-${c2.time}`,
        type: 'FVG_BULL',
        label: 'FVG+',
        top,
        bottom,
        startTime: c2.time,
        mitigated,
      });
    }

    // Bearish FVG: c3.high < c1.low
    if (c3.high < c1.low && c1.low - c3.high >= minGap && c2.close < c2.open) {
      const top = c1.low;
      const bottom = c3.high;
      let mitigated = false;
      for (let k = i + 1; k < candles.length; k++) {
        if (candles[k].high >= top) {
          mitigated = true;
          break;
        }
      }
      fvgs.push({
        id: `fvg-bear-${c2.time}`,
        type: 'FVG_BEAR',
        label: 'FVG-',
        top,
        bottom,
        startTime: c2.time,
        mitigated,
      });
    }
  }

  const unmitigated = fvgs.filter((z) => !z.mitigated).slice(-3);
  const recentMitigated = fvgs.filter((z) => z.mitigated).slice(-1);
  return [...unmitigated, ...recentMitigated];
}

function detectOrderBlocks(candles: Candle[], atr: number): SmcZone[] {
  const obs: SmcZone[] = [];
  if (candles.length < 15) return obs;

  const threshold = atr > 0 ? atr * 1.15 : 0;
  const startIdx = Math.max(1, candles.length - 120);

  for (let i = startIdx; i < candles.length - 2; i++) {
    const prev = candles[i];
    const next1 = candles[i + 1];
    const next2 = candles[i + 2];

    const bullMove = next1.close - next1.open + Math.max(0, next2.close - next2.open);
    if (prev.close < prev.open && bullMove > threshold && next1.close > prev.high) {
      const top = prev.high;
      const bottom = prev.low;
      let mitigated = false;
      for (let k = i + 2; k < candles.length; k++) {
        if (candles[k].low < bottom) {
          mitigated = true;
          break;
        }
      }
      obs.push({
        id: `ob-bull-${prev.time}`,
        type: 'OB_BULL',
        label: 'Bull OB',
        top,
        bottom,
        startTime: prev.time,
        mitigated,
      });
    }

    const bearMove = next1.open - next1.close + Math.max(0, next2.open - next2.close);
    if (prev.close > prev.open && bearMove > threshold && next1.close < prev.low) {
      const top = prev.high;
      const bottom = prev.low;
      let mitigated = false;
      for (let k = i + 2; k < candles.length; k++) {
        if (candles[k].high > top) {
          mitigated = true;
          break;
        }
      }
      obs.push({
        id: `ob-bear-${prev.time}`,
        type: 'OB_BEAR',
        label: 'Bear OB',
        top,
        bottom,
        startTime: prev.time,
        mitigated,
      });
    }
  }

  return obs.filter((z) => !z.mitigated).slice(-3);
}

function detectLiquidityZones(
  candles: Candle[],
  swings: PivotPoint[],
  atr: number,
): SmcZone[] {
  const zones: SmcZone[] = [];
  if (candles.length < 20 || swings.length < 2) return zones;

  const tolerance = atr > 0 ? atr * 0.35 : candles[candles.length - 1].close * 0.0015;
  const highs = swings.filter((s) => s.kind === 'HIGH').slice(-10);
  const lows = swings.filter((s) => s.kind === 'LOW').slice(-10);

  // Equal Highs (Buy-Side Liquidity)
  for (let i = 0; i < highs.length; i++) {
    for (let j = i + 1; j < highs.length; j++) {
      if (Math.abs(highs[i].price - highs[j].price) <= tolerance) {
        const top = Math.max(highs[i].price, highs[j].price) + tolerance * 0.12;
        const bottom = Math.min(highs[i].price, highs[j].price) - tolerance * 0.04;
        zones.push({
          id: `liq-bsl-${highs[i].time}`,
          type: 'LIQ_BSL',
          label: 'BSL',
          top,
          bottom,
          startTime: highs[i].time,
          mitigated: false,
        });
        break;
      }
    }
  }

  // Equal Lows (Sell-Side Liquidity)
  for (let i = 0; i < lows.length; i++) {
    for (let j = i + 1; j < lows.length; j++) {
      if (Math.abs(lows[i].price - lows[j].price) <= tolerance) {
        const top = Math.max(lows[i].price, lows[j].price) + tolerance * 0.04;
        const bottom = Math.min(lows[i].price, lows[j].price) - tolerance * 0.12;
        zones.push({
          id: `liq-ssl-${lows[i].time}`,
          type: 'LIQ_SSL',
          label: 'SSL',
          top,
          bottom,
          startTime: lows[i].time,
          mitigated: false,
        });
        break;
      }
    }
  }

  if (zones.length === 0 && highs.length > 0 && lows.length > 0) {
    const maxHigh = highs.reduce((a, b) => (a.price > b.price ? a : b));
    const minLow = lows.reduce((a, b) => (a.price < b.price ? a : b));
    zones.push({
      id: `liq-bsl-major-${maxHigh.time}`,
      type: 'LIQ_BSL',
      label: 'BSL',
      top: maxHigh.price + tolerance * 0.15,
      bottom: maxHigh.price,
      startTime: maxHigh.time,
      mitigated: false,
    });
    zones.push({
      id: `liq-ssl-major-${minLow.time}`,
      type: 'LIQ_SSL',
      label: 'SSL',
      top: minLow.price,
      bottom: minLow.price - tolerance * 0.15,
      startTime: minLow.time,
      mitigated: false,
    });
  }

  return zones.slice(-3);
}

function detectSupportResistanceAndStructure(
  candles: Candle[],
  swings: PivotPoint[],
  atr: number,
): { supportResistance: StructureLevel[]; structureEvents: StructureLevel[] } {
  const sr: StructureLevel[] = [];
  const events: StructureLevel[] = [];
  if (candles.length < 15) return { supportResistance: sr, structureEvents: events };

  const lastPrice = candles[candles.length - 1].close;
  const clusterTol = atr > 0 ? atr * 0.55 : lastPrice * 0.002;

  const rawLevels = swings.slice(-16).map((s) => s.price);
  const clustered: { price: number; count: number }[] = [];

  for (const p of rawLevels) {
    const match = clustered.find((c) => Math.abs(c.price - p) <= clusterTol);
    if (match) {
      match.price = (match.price * match.count + p) / (match.count + 1);
      match.count += 1;
    } else {
      clustered.push({ price: p, count: 1 });
    }
  }

  const resistances = clustered
    .filter((c) => c.price > lastPrice)
    .sort((a, b) => a.price - b.price)
    .slice(0, 2);

  const supports = clustered
    .filter((c) => c.price <= lastPrice)
    .sort((a, b) => b.price - a.price)
    .slice(0, 2);

  resistances.forEach((r, idx) => {
    sr.push({
      id: `res-${idx}`,
      type: 'RESISTANCE',
      price: r.price,
      label: `R${idx + 1}`,
    });
  });

  supports.forEach((s, idx) => {
    sr.push({
      id: `sup-${idx}`,
      type: 'SUPPORT',
      price: s.price,
      label: `S${idx + 1}`,
    });
  });

  // Detect BOS & CHoCH from actual swing progression (live breakout or recent intact structural break during pullback)
  const highs = swings.filter((s) => s.kind === 'HIGH');
  const lows = swings.filter((s) => s.kind === 'LOW');
  const minBreakPad = atr > 0 ? atr * 0.25 : lastPrice * 0.0005;
  const recentWindowStartIdx = Math.max(0, candles.length - 18);
  const lastHigh = highs.length >= 1 ? highs[highs.length - 1] : null;
  const lastLow = lows.length >= 1 ? lows[lows.length - 1] : null;

  if (highs.length >= 2) {
    const prevHigh = highs[highs.length - 2];
    const currHigh = highs[highs.length - 1];
    const holdingAboveLastLow = !lastLow || lastPrice >= lastLow.price;
    const recentCloseAboveCurrHigh = candles
      .slice(Math.max(currHigh.index + 1, candles.length - 12))
      .some((c) => c.close > currHigh.price);

    if (
      holdingAboveLastLow &&
      currHigh.price > prevHigh.price + (lastPrice > currHigh.price ? 0 : minBreakPad) &&
      (lastPrice > currHigh.price || currHigh.index >= recentWindowStartIdx)
    ) {
      events.push({
        id: `bos-bull-${currHigh.time}`,
        type: 'BOS',
        price: lastPrice > currHigh.price ? currHigh.price : prevHigh.price,
        label: 'Bullish BOS',
        time: currHigh.time,
      });
    } else if (
      holdingAboveLastLow &&
      currHigh.price < prevHigh.price &&
      (lastPrice > currHigh.price || recentCloseAboveCurrHigh)
    ) {
      events.push({
        id: `choch-bull-${currHigh.time}`,
        type: 'CHOCH',
        price: currHigh.price,
        label: 'Bullish CHoCH',
        time: currHigh.time,
      });
    }
  }

  if (lows.length >= 2) {
    const prevLow = lows[lows.length - 2];
    const currLow = lows[lows.length - 1];
    const holdingBelowLastHigh = !lastHigh || lastPrice <= lastHigh.price;
    const recentCloseBelowCurrLow = candles
      .slice(Math.max(currLow.index + 1, candles.length - 12))
      .some((c) => c.close < currLow.price);

    if (
      holdingBelowLastHigh &&
      currLow.price < prevLow.price - (lastPrice < currLow.price ? 0 : minBreakPad) &&
      (lastPrice < currLow.price || currLow.index >= recentWindowStartIdx)
    ) {
      events.push({
        id: `bos-bear-${currLow.time}`,
        type: 'BOS',
        price: lastPrice < currLow.price ? currLow.price : prevLow.price,
        label: 'Bearish BOS',
        time: currLow.time,
      });
    } else if (
      holdingBelowLastHigh &&
      currLow.price > prevLow.price &&
      (lastPrice < currLow.price || recentCloseBelowCurrLow)
    ) {
      events.push({
        id: `choch-bear-${currLow.time}`,
        type: 'CHOCH',
        price: currLow.price,
        label: 'Bearish CHoCH',
        time: currLow.time,
      });
    }
  }

  return { supportResistance: sr, structureEvents: events.slice(-3) };
}

export function analyzeSmcStructures(
  candles: Candle[],
  indicators: IndicatorBundle,
): SmcOverlayBundle {
  if (candles.length < 15) {
    return {
      fairValueGaps: [],
      orderBlocks: [],
      liquidityZones: [],
      supportResistance: [],
      structureEvents: [],
      dealingRange: null,
    };
  }

  const atr =
    indicators.atr14 ??
    Math.abs(candles[candles.length - 1].high - candles[candles.length - 1].low);
  const swings = detectSwings(candles, 3);
  const fairValueGaps = detectFairValueGaps(candles, atr);
  const orderBlocks = detectOrderBlocks(candles, atr);
  const liquidityZones = detectLiquidityZones(candles, swings, atr);
  const { supportResistance, structureEvents } =
    detectSupportResistanceAndStructure(candles, swings, atr);

  const window = candles.slice(-60);
  const rangeHigh = Math.max(...window.map((c) => c.high));
  const rangeLow = Math.min(...window.map((c) => c.low));
  const equilibrium = (rangeHigh + rangeLow) / 2;
  const lastClose = candles[candles.length - 1].close;
  const tol = (rangeHigh - rangeLow) * 0.05;

  const zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' =
    lastClose > equilibrium + tol
      ? 'PREMIUM'
      : lastClose < equilibrium - tol
        ? 'DISCOUNT'
        : 'EQUILIBRIUM';

  return {
    fairValueGaps,
    orderBlocks,
    liquidityZones,
    supportResistance,
    structureEvents,
    dealingRange: {
      high: rangeHigh,
      low: rangeLow,
      equilibrium,
      zone,
    },
  };
}

/**
 * Evaluates timeframe trend and market structure coherently from actual swing
 * highs/lows and EMA alignment so the displayed trend label and structure
 * description never contradict one another.
 */
export function summarizeTimeframeBias(
  timeframe: Timeframe,
  candles: Candle[],
  indicators: IndicatorBundle,
): MultiTimeframeBias {
  if (candles.length < 35) {
    return {
      timeframe,
      trend: 'NEUTRAL',
      emaAlignment: 'Insufficient history',
      rsi: indicators.latestRsi,
      structure: 'Insufficient OHLC history for structural bias',
    };
  }

  const lastPrice = candles.length > 0 ? candles[candles.length - 1].close : 0;
  const { latestEma20, latestEma50, latestEma200, latestRsi } = indicators;

  const swings = detectSwings(candles, 3);
  const highs = swings.filter((s) => s.kind === 'HIGH').slice(-3);
  const lows = swings.filter((s) => s.kind === 'LOW').slice(-3);

  let swingBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let swingLabel = 'Balanced / Mixed Swings';

  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2].price;
    const h2 = highs[highs.length - 1].price;
    const l1 = lows[lows.length - 2].price;
    const l2 = lows[lows.length - 1].price;

    if (h2 > h1 && l2 > l1) {
      swingBias = 'BULLISH';
      swingLabel = 'Higher Highs & Higher Lows';
    } else if (h2 < h1 && l2 < l1) {
      swingBias = 'BEARISH';
      swingLabel = 'Lower Highs & Lower Lows';
    } else if (lastPrice > h2) {
      swingBias = 'BULLISH';
      swingLabel = 'Bullish Swing Breakout';
    } else if (lastPrice < l2) {
      swingBias = 'BEARISH';
      swingLabel = 'Bearish Swing Breakdown';
    }
  }

  let emaBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let emaAlignment = 'Insufficient history';

  if (latestEma20 !== null && latestEma50 !== null) {
    if (latestEma200 !== null) {
      if (lastPrice > latestEma20 && latestEma20 > latestEma50 && latestEma50 > latestEma200) {
        emaBias = 'BULLISH';
        emaAlignment = 'Price > EMA20 > EMA50 > EMA200';
      } else if (
        lastPrice < latestEma20 &&
        latestEma20 < latestEma50 &&
        latestEma50 < latestEma200
      ) {
        emaBias = 'BEARISH';
        emaAlignment = 'Price < EMA20 < EMA50 < EMA200';
      } else if (latestEma20 > latestEma50 && lastPrice >= latestEma50) {
        emaBias = 'BULLISH';
        emaAlignment = 'EMA20 > EMA50 (Above Mid-Trend)';
      } else if (latestEma20 < latestEma50 && lastPrice <= latestEma50) {
        emaBias = 'BEARISH';
        emaAlignment = 'EMA20 < EMA50 (Below Mid-Trend)';
      } else {
        emaBias = 'NEUTRAL';
        emaAlignment =
          latestEma20 > latestEma50
            ? 'Pullback Below EMA50 (Mixed vs EMA200)'
            : 'Bounce Above EMA50 (Mixed vs EMA200)';
      }
    } else {
      if (lastPrice > latestEma20 && latestEma20 > latestEma50) {
        emaBias = 'BULLISH';
        emaAlignment = 'Price > EMA20 > EMA50';
      } else if (lastPrice < latestEma20 && latestEma20 < latestEma50) {
        emaBias = 'BEARISH';
        emaAlignment = 'Price < EMA20 < EMA50';
      } else {
        emaBias = 'NEUTRAL';
        emaAlignment = 'Consolidating Across EMA20/50';
      }
    }
  }

  let trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let structure = 'Range Equilibrium / Compression';

  const bullMacroPullbackIntact =
    emaBias === 'NEUTRAL' &&
    swingBias === 'BULLISH' &&
    latestEma20 !== null &&
    latestEma50 !== null &&
    latestEma20 > latestEma50 &&
    (latestEma200 === null || lastPrice > latestEma200);
  const bearMacroPullbackIntact =
    emaBias === 'NEUTRAL' &&
    swingBias === 'BEARISH' &&
    latestEma20 !== null &&
    latestEma50 !== null &&
    latestEma20 < latestEma50 &&
    (latestEma200 === null || lastPrice < latestEma200);

  if (emaBias === 'BULLISH' && swingBias !== 'BEARISH') {
    trend = 'BULLISH';
    structure =
      swingBias === 'BULLISH'
        ? `${swingLabel} + Bullish EMA Alignment`
        : 'Bullish Trend Continuation Above EMAs';
  } else if (emaBias === 'BEARISH' && swingBias !== 'BULLISH') {
    trend = 'BEARISH';
    structure =
      swingBias === 'BEARISH'
        ? `${swingLabel} + Bearish EMA Alignment`
        : 'Bearish Trend Continuation Below EMAs';
  } else if (bullMacroPullbackIntact) {
    trend = 'BULLISH';
    structure = `${swingLabel} (Controlled Pullback Above EMA200)`;
  } else if (bearMacroPullbackIntact) {
    trend = 'BEARISH';
    structure = `${swingLabel} (Controlled Bounce Below EMA200)`;
  } else if (swingBias !== 'NEUTRAL' && emaBias !== 'NEUTRAL' && swingBias !== emaBias) {
    trend = 'NEUTRAL';
    structure = `Conflicted Transition (${swingLabel} vs ${emaBias === 'BULLISH' ? 'Bullish' : 'Bearish'} EMAs)`;
  } else if (emaBias === 'NEUTRAL' && swingBias !== 'NEUTRAL') {
    trend = 'NEUTRAL';
    structure = `Neutral Pullback (${swingLabel} awaiting EMA reclaim)`;
  } else {
    trend = 'NEUTRAL';
    structure = 'Range Equilibrium / Compression';
  }

  return {
    timeframe,
    trend,
    emaAlignment,
    rsi: latestRsi,
    structure,
  };
}
