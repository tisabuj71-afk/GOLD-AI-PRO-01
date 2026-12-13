import type {
  AiSignalResult,
  Candle,
  ChartPositionDrawing,
  Timeframe,
} from '../shared/types';
import { formatTargetRiskReward } from './formatters';

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

export const DEFAULT_POSITION_BARS = 14;
export const POSITION_DRAWINGS_STORAGE_KEY = 'gold_ai_pro_position_drawings_v1';

function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isValidDirectionalLevels(
  direction: 'BUY' | 'SELL',
  entry: number,
  sl: number,
  tp1: number,
  tp2: number,
  tp3: number,
): boolean {
  if (
    !isFinitePositive(entry) ||
    !isFinitePositive(sl) ||
    !isFinitePositive(tp1) ||
    !isFinitePositive(tp2) ||
    !isFinitePositive(tp3)
  ) {
    return false;
  }
  if (direction === 'BUY') {
    return sl < entry && tp1 > entry && tp2 >= tp1 && tp3 >= tp2;
  }
  return sl > entry && tp1 < entry && tp2 <= tp1 && tp3 <= tp2;
}

export function buildPositionDrawing(params: {
  id: string;
  analysisId: string;
  signal: AiSignalResult;
  direction: 'BUY' | 'SELL';
  isHypothetical: boolean;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  durationBars?: number;
  boxOffsetBars?: number;
}): ChartPositionDrawing | null {
  const {
    id,
    analysisId,
    signal,
    direction,
    isHypothetical,
    entry,
    stopLoss,
    tp1,
    tp2,
    tp3,
    durationBars = DEFAULT_POSITION_BARS,
    boxOffsetBars = 0,
  } = params;

  if (!isValidDirectionalLevels(direction, entry, stopLoss, tp1, tp2, tp3)) {
    return null;
  }

  const anchorTime =
    signal.anchoredCandle?.time ?? signal.overlays?.signalMarkerTime ?? 0;
  if (!Number.isFinite(anchorTime) || anchorTime <= 0) {
    return null;
  }

  const tfSec = TIMEFRAME_SECONDS[signal.timeframe] ?? 900;
  const durationSeconds = Math.max(2, durationBars) * tfSec;
  const offsetSeconds = Math.max(0, boxOffsetBars) * tfSec;
  const endTime = anchorTime + offsetSeconds + durationSeconds;

  const fallbackPrice =
    signal.analyzedPrice ?? signal.currentPrice ?? entry;
  const anchoredCandleOhlc = signal.anchoredCandle ?? {
    time: anchorTime,
    open: fallbackPrice,
    high: fallbackPrice,
    low: fallbackPrice,
    close: fallbackPrice,
    timeframe: signal.timeframe,
    barState: 'COMPLETED' as const,
  };

  return {
    id,
    analysisId,
    symbol: signal.symbol,
    originTimeframe: signal.timeframe,
    anchorTime,
    boxOffsetBars: Math.max(0, boxOffsetBars),
    durationBars: Math.max(2, durationBars),
    durationSeconds,
    endTime,
    direction,
    isHypothetical,
    signalLabel: isHypothetical
      ? `${direction} HYPOTHETICAL — NOT ACTIVE`
      : direction === 'BUY'
        ? 'BUY / LONG'
        : 'SELL / SHORT',
    entry,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskRewardTp1: formatTargetRiskReward(entry, stopLoss, tp1),
    riskRewardTp2: formatTargetRiskReward(entry, stopLoss, tp2),
    riskRewardTp3: formatTargetRiskReward(entry, stopLoss, tp3),
    anchoredCandleOhlc,
    analyzedPrice: signal.analyzedPrice ?? signal.currentPrice,
    snapshotTimestamp: signal.snapshotTimestamp ?? signal.generatedAt,
    createdAt: signal.generatedAt || Date.now(),
    manuallyAdjusted: false,
    originalLevels: {
      entry,
      stopLoss,
      tp1,
      tp2,
      tp3,
      durationSeconds,
    },
  };
}

export const MIN_HYPOTHETICAL_QUALITY_SCORE = 45;

export function resolveWinningHypotheticalDirection(
  signal: AiSignalResult,
): 'BUY' | 'SELL' | null {
  if (signal.signal !== 'WAIT') return null;
  if (!signal.setupAvailable) return null;
  if (signal.dataStatus === 'STALE' || signal.dataStatus === 'UNAVAILABLE') {
    return null;
  }

  const buyScore = signal.buyScenario?.score ?? signal.buyScore;
  const sellScore = signal.sellScenario?.score ?? signal.sellScore;

  if (typeof buyScore === 'number' && typeof sellScore === 'number') {
    if (Math.max(buyScore, sellScore) < MIN_HYPOTHETICAL_QUALITY_SCORE) {
      return null;
    }
    if (buyScore === sellScore) {
      return null;
    }
    const winnerDir: 'BUY' | 'SELL' = buyScore > sellScore ? 'BUY' : 'SELL';
    const winnerScenario =
      winnerDir === 'BUY' ? signal.buyScenario : signal.sellScenario;
    if (winnerScenario && winnerScenario.rrNumeric < 1.5) {
      return null;
    }
    return winnerDir;
  }

  return signal.hypotheticalDirection ?? null;
}

export function createPositionDrawingsFromSignal(
  signal: AiSignalResult,
): ChartPositionDrawing[] {
  if (!signal.setupAvailable) return [];
  if (signal.dataStatus === 'STALE' || signal.dataStatus === 'UNAVAILABLE') {
    return [];
  }

  if (signal.signal === 'BUY' || signal.signal === 'SELL') {
    const scenario =
      signal.signal === 'BUY' ? signal.buyScenario : signal.sellScenario;
    if (scenario && scenario.rrNumeric < 1.5) return [];

    const entry = scenario?.entryZone.optimal ?? signal.entryZone.optimal;
    const sl = scenario?.stopLoss ?? signal.stopLoss;
    const tps = scenario?.takeProfits ?? signal.takeProfits;

    const drawing = buildPositionDrawing({
      id: `pos-${signal.id}-${signal.signal}`,
      analysisId: signal.id,
      signal,
      direction: signal.signal,
      isHypothetical: false,
      entry,
      stopLoss: sl,
      tp1: tps.tp1,
      tp2: tps.tp2,
      tp3: tps.tp3,
      durationBars: DEFAULT_POSITION_BARS,
      boxOffsetBars: 0,
    });
    return drawing ? [drawing] : [];
  }

  // WAIT signal: NEVER display BUY and SELL hypothetical boxes simultaneously.
  // Display ONLY the single hypothetical scenario with the strictly higher Setup Quality score (>= 45 and valid R:R).
  const winnerDir = resolveWinningHypotheticalDirection(signal);
  if (!winnerDir) {
    return [];
  }

  const winningScenario =
    winnerDir === 'BUY' ? signal.buyScenario : signal.sellScenario;
  const entry = winningScenario?.entryZone.optimal ?? signal.entryZone.optimal;
  const sl = winningScenario?.stopLoss ?? signal.stopLoss;
  const tps = winningScenario?.takeProfits ?? signal.takeProfits;

  const drawing = buildPositionDrawing({
    id: `pos-${signal.id}-HYP-${winnerDir}`,
    analysisId: signal.id,
    signal,
    direction: winnerDir,
    isHypothetical: true,
    entry,
    stopLoss: sl,
    tp1: tps.tp1,
    tp2: tps.tp2,
    tp3: tps.tp3,
    durationBars: 12,
    boxOffsetBars: 1,
  });

  return drawing ? [drawing] : [];
}

export function replacePositionDrawingsForSignal(
  signal: AiSignalResult | null,
): ChartPositionDrawing[] {
  if (!signal) return [];
  return createPositionDrawingsFromSignal(signal);
}

export function upsertPositionDrawingsForSignal(
  existing: ChartPositionDrawing[],
  signal: AiSignalResult,
  maxStored = 24,
): ChartPositionDrawing[] {
  const incoming = createPositionDrawingsFromSignal(signal);
  const targetAnchor =
    incoming[0]?.anchorTime ??
    signal.anchoredCandle?.time ??
    signal.overlays?.signalMarkerTime ??
    0;

  const filtered = existing.filter((d) => {
    if (d.analysisId === signal.id) return false;
    // Deduplicate repeated analyses anchored to the exact same symbol + timeframe + candle timestamp
    if (
      targetAnchor > 0 &&
      d.symbol === signal.symbol &&
      d.originTimeframe === signal.timeframe &&
      d.anchorTime === targetAnchor
    ) {
      return false;
    }
    return true;
  });

  return [...incoming, ...filtered].slice(0, maxStored);
}

export function reconcileSavedPositionDrawings(
  drawings: ChartPositionDrawing[],
  signals: AiSignalResult[],
): ChartPositionDrawing[] {
  const activeSignal =
    signals.find((s) => s.lifecycleStatus === 'ACTIVE') ?? signals[0] ?? null;
  if (!activeSignal) {
    return [];
  }

  if (
    !activeSignal.setupAvailable ||
    activeSignal.dataStatus === 'STALE' ||
    activeSignal.dataStatus === 'UNAVAILABLE'
  ) {
    return [];
  }

  const matching = drawings.filter((d) => {
    if (d.analysisId !== activeSignal.id) return false;
    if (activeSignal.signal === 'BUY' || activeSignal.signal === 'SELL') {
      return !d.isHypothetical && d.direction === activeSignal.signal;
    }
    const winner = resolveWinningHypotheticalDirection(activeSignal);
    return Boolean(winner && d.isHypothetical && d.direction === winner);
  });

  if (matching.length > 0) {
    return [matching[0]];
  }

  return replacePositionDrawingsForSignal(activeSignal);
}

/**
 * Maps any candle timestamp (in UTC seconds) onto the active chart series' logical bar index.
 * Supports exact candle match, higher/lower timeframe bucket alignment, AND off-range bars
 * (left before bar 0 or right past the latest bar) without ever falling back to a screen %.
 */
export function computeLogicalAnchorIndex(
  targetTimeSec: number,
  candles: Candle[],
  viewTimeframe: Timeframe,
): number | null {
  if (candles.length === 0 || !Number.isFinite(targetTimeSec)) return null;

  const viewTfSec = TIMEFRAME_SECONDS[viewTimeframe] ?? 900;
  const firstTime = candles[0].time;
  const lastIdx = candles.length - 1;
  const lastTime = candles[lastIdx].time;

  if (targetTimeSec < firstTime) {
    return -((firstTime - targetTimeSec) / viewTfSec);
  }

  if (targetTimeSec === firstTime) {
    return 0;
  }

  if (targetTimeSec > lastTime) {
    return lastIdx + (targetTimeSec - lastTime) / viewTfSec;
  }

  if (targetTimeSec === lastTime) {
    return lastIdx;
  }

  // Binary search for the bar i where candles[i].time <= targetTimeSec < candles[i+1].time
  let lo = 0;
  let hi = lastIdx;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = candles[mid].time;
    if (t === targetTimeSec) return mid;
    if (t < targetTimeSec) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const idx = Math.max(0, hi);
  const barTime = candles[idx].time;
  const nextTime = candles[idx + 1]?.time ?? barTime + viewTfSec;
  const delta = targetTimeSec - barTime;

  // If targetTimeSec falls strictly inside the containing bar [barTime, barTime + viewTfSec),
  // snap cleanly to that containing bar index so cross-timeframe HTF anchoring aligns to its candle.
  if (delta >= 0 && delta < viewTfSec && nextTime - barTime >= viewTfSec) {
    return idx;
  }

  // If across a weekend/session closure gap, interpolate proportionally within the gap
  const span = Math.max(1, nextTime - barTime);
  return idx + delta / span;
}

export interface HorizontalAnchorResult {
  xAnchor: number; // Exact media CSS pixel of the analyzed anchor candle
  xStart: number; // Media CSS pixel where box begins (== xAnchor when offsetBars == 0)
  xEnd: number; // Media CSS pixel where box ends
  anchorLogical: number;
  startLogical: number;
  endLogical: number;
  isOnScreen: boolean;
}

export interface CoordinateAdapter {
  timeToCoordinate: (timeSec: number) => number | null;
  logicalToCoordinate: (logicalIndex: number) => number | null;
}

/**
 * Resolves exact horizontal [xAnchor, xStart, xEnd] in media CSS pixels strictly from the candle's
 * UTC timestamp + optional lane offset + durationSeconds using native chart coordinate transforms.
 * Never clamps xStart inside viewport margins or falls back to a fixed viewport %.
 */
export function resolveDrawingXSpan(params: {
  anchorTime: number;
  durationSeconds: number;
  boxOffsetSeconds?: number;
  candles: Candle[];
  viewTimeframe: Timeframe;
  viewportWidthMedia: number;
  coords: CoordinateAdapter;
}): HorizontalAnchorResult | null {
  const {
    anchorTime,
    durationSeconds,
    boxOffsetSeconds = 0,
    candles,
    viewTimeframe,
    viewportWidthMedia,
    coords,
  } = params;

  if (candles.length === 0 || viewportWidthMedia <= 0) return null;

  const viewTfSec = TIMEFRAME_SECONDS[viewTimeframe] ?? 900;
  const anchorLogical = computeLogicalAnchorIndex(anchorTime, candles, viewTimeframe);
  if (anchorLogical === null) return null;

  // Maintain non-overlapping lane separation even when zoomed out onto higher timeframes (e.g. M15 on D1)
  const barsInViewTf = Math.max(1, durationSeconds / viewTfSec);
  const rawOffsetBars = boxOffsetSeconds / viewTfSec;
  const offsetInViewTf =
    boxOffsetSeconds <= 0
      ? 0
      : boxOffsetSeconds > durationSeconds
        ? Math.max(1.55, rawOffsetBars)
        : Math.max(0.35, rawOffsetBars);

  const startLogical = anchorLogical + offsetInViewTf;
  const endLogical = startLogical + barsInViewTf;

  // Prefer exact timeToCoordinate when anchor maps cleanly to an existing bar timestamp
  let xAnchor: number | null = null;
  if (Number.isInteger(anchorLogical) && anchorLogical >= 0 && anchorLogical < candles.length) {
    xAnchor = coords.timeToCoordinate(candles[anchorLogical].time);
  }
  if (xAnchor === null) {
    xAnchor = coords.logicalToCoordinate(anchorLogical);
  }

  let xStart: number | null = null;
  if (offsetInViewTf === 0) {
    xStart = xAnchor;
  } else if (Number.isInteger(startLogical) && startLogical >= 0 && startLogical < candles.length) {
    xStart = coords.timeToCoordinate(candles[startLogical].time);
  }
  if (xStart === null) {
    xStart = coords.logicalToCoordinate(startLogical);
  }

  let xEnd: number | null = null;
  const targetEndTime = anchorTime + boxOffsetSeconds + durationSeconds;
  if (Number.isInteger(endLogical) && endLogical >= 0 && endLogical < candles.length) {
    const candidateBar = candles[endLogical];
    if (Math.abs(candidateBar.time - targetEndTime) < viewTfSec) {
      xEnd = coords.timeToCoordinate(candidateBar.time);
    }
  }
  if (xEnd === null) {
    xEnd = coords.logicalToCoordinate(endLogical);
  }

  // Fallback interpolation ONLY via chart bar spacing if logicalToCoordinate returned null on an extreme off-range index
  if (xAnchor === null || xStart === null || xEnd === null) {
    const lastIdx = candles.length - 1;
    const refA = Math.max(0, lastIdx - 1);
    const refB = lastIdx;
    const xa = coords.logicalToCoordinate(refA);
    const xb = coords.logicalToCoordinate(refB);
    const barSpacing =
      xa !== null && xb !== null && refB > refA
        ? xb - xa
        : null;
    if (xa !== null && barSpacing !== null && barSpacing > 0) {
      if (xAnchor === null) {
        xAnchor = xa + (anchorLogical - refA) * barSpacing;
      }
      if (xStart === null) {
        xStart = xa + (startLogical - refA) * barSpacing;
      }
      if (xEnd === null) {
        xEnd = xa + (endLogical - refA) * barSpacing;
      }
    }
  }

  if (
    xAnchor === null ||
    xStart === null ||
    xEnd === null ||
    !Number.isFinite(xAnchor) ||
    !Number.isFinite(xStart) ||
    !Number.isFinite(xEnd)
  ) {
    return null;
  }

  const normalizedEnd = Math.max(xStart + 6, xEnd);
  const leftMost = Math.min(xAnchor, xStart);
  const isOnScreen = normalizedEnd >= 0 && leftMost <= viewportWidthMedia;

  return {
    xAnchor,
    xStart,
    xEnd: normalizedEnd,
    anchorLogical,
    startLogical,
    endLogical,
    isOnScreen,
  };
}

export type EditablePriceHandle = 'entry' | 'sl' | 'tp1' | 'tp2' | 'tp3';

export function applyEditedPriceLevel(
  drawing: ChartPositionDrawing,
  handle: EditablePriceHandle,
  rawPrice: number,
  decimals: number,
): ChartPositionDrawing {
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) return drawing;

  const tick = Math.pow(10, -decimals);
  const nextPrice = roundToDecimals(rawPrice, decimals);

  let entry = drawing.entry;
  let stopLoss = drawing.stopLoss;
  let tp1 = drawing.tp1;
  let tp2 = drawing.tp2;
  let tp3 = drawing.tp3;

  if (drawing.direction === 'BUY') {
    if (handle === 'entry') {
      entry = Math.min(tp1 - tick, Math.max(stopLoss + tick, nextPrice));
    } else if (handle === 'sl') {
      stopLoss = Math.min(entry - tick, nextPrice);
    } else if (handle === 'tp1') {
      tp1 = Math.min(tp2, Math.max(entry + tick, nextPrice));
    } else if (handle === 'tp2') {
      tp2 = Math.min(tp3, Math.max(tp1, nextPrice));
    } else if (handle === 'tp3') {
      tp3 = Math.max(tp2, nextPrice);
    }
  } else {
    if (handle === 'entry') {
      entry = Math.max(tp1 + tick, Math.min(stopLoss - tick, nextPrice));
    } else if (handle === 'sl') {
      stopLoss = Math.max(entry + tick, nextPrice);
    } else if (handle === 'tp1') {
      tp1 = Math.max(tp2, Math.min(entry - tick, nextPrice));
    } else if (handle === 'tp2') {
      tp2 = Math.max(tp3, Math.min(tp1, nextPrice));
    } else if (handle === 'tp3') {
      tp3 = Math.min(tp2, nextPrice);
    }
  }

  entry = roundToDecimals(entry, decimals);
  stopLoss = roundToDecimals(stopLoss, decimals);
  tp1 = roundToDecimals(tp1, decimals);
  tp2 = roundToDecimals(tp2, decimals);
  tp3 = roundToDecimals(tp3, decimals);

  return {
    ...drawing,
    entry,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskRewardTp1: formatTargetRiskReward(entry, stopLoss, tp1),
    riskRewardTp2: formatTargetRiskReward(entry, stopLoss, tp2),
    riskRewardTp3: formatTargetRiskReward(entry, stopLoss, tp3),
    manuallyAdjusted: true,
  };
}

export function applyEditedDuration(
  drawing: ChartPositionDrawing,
  pointerLogical: number,
  startLogical: number,
  viewTimeframe: Timeframe,
): ChartPositionDrawing {
  if (!Number.isFinite(pointerLogical) || !Number.isFinite(startLogical)) {
    return drawing;
  }
  const viewTfSec = TIMEFRAME_SECONDS[viewTimeframe] ?? 900;
  const originTfSec = TIMEFRAME_SECONDS[drawing.originTimeframe] ?? 900;
  const draggedViewBars = Math.max(1, pointerLogical - startLogical);
  const newDurationSeconds = Math.max(originTfSec * 2, Math.round((draggedViewBars * viewTfSec) / originTfSec) * originTfSec);
  const newDurationBars = Math.max(2, Math.round(newDurationSeconds / originTfSec));

  const offsetSeconds = (drawing.boxOffsetBars ?? 0) * originTfSec;
  return {
    ...drawing,
    durationBars: newDurationBars,
    durationSeconds: newDurationBars * originTfSec,
    endTime: drawing.anchorTime + offsetSeconds + newDurationBars * originTfSec,
    manuallyAdjusted: true,
  };
}

export function resetPositionDrawingLevels(
  drawing: ChartPositionDrawing,
): ChartPositionDrawing {
  if (!drawing.originalLevels) return drawing;
  const orig = drawing.originalLevels;
  const originTfSec = TIMEFRAME_SECONDS[drawing.originTimeframe] ?? 900;
  const durationBars = Math.max(2, Math.round(orig.durationSeconds / originTfSec));
  const offsetSeconds = (drawing.boxOffsetBars ?? 0) * originTfSec;
  return {
    ...drawing,
    entry: orig.entry,
    stopLoss: orig.stopLoss,
    tp1: orig.tp1,
    tp2: orig.tp2,
    tp3: orig.tp3,
    durationBars,
    durationSeconds: orig.durationSeconds,
    endTime: drawing.anchorTime + offsetSeconds + orig.durationSeconds,
    riskRewardTp1: formatTargetRiskReward(orig.entry, orig.stopLoss, orig.tp1),
    riskRewardTp2: formatTargetRiskReward(orig.entry, orig.stopLoss, orig.tp2),
    riskRewardTp3: formatTargetRiskReward(orig.entry, orig.stopLoss, orig.tp3),
    manuallyAdjusted: false,
  };
}

export function loadSavedPositionDrawings(): ChartPositionDrawing[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(POSITION_DRAWINGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is ChartPositionDrawing =>
        Boolean(
          d &&
            typeof d === 'object' &&
            typeof (d as ChartPositionDrawing).id === 'string' &&
            typeof (d as ChartPositionDrawing).symbol === 'string' &&
            typeof (d as ChartPositionDrawing).anchorTime === 'number' &&
            Number.isFinite((d as ChartPositionDrawing).entry) &&
            Number.isFinite((d as ChartPositionDrawing).stopLoss) &&
            Number.isFinite((d as ChartPositionDrawing).tp1) &&
            Number.isFinite((d as ChartPositionDrawing).tp2) &&
            Number.isFinite((d as ChartPositionDrawing).tp3),
        ),
    );
  } catch {
    return [];
  }
}

export function savePositionDrawings(drawings: ChartPositionDrawing[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(POSITION_DRAWINGS_STORAGE_KEY, JSON.stringify(drawings));
  } catch {
    // Ignore storage quota errors
  }
}
