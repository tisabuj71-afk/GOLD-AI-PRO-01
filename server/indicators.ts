import type {
  Candle,
  IndicatorBundle,
  IndicatorPoint,
  MacdPoint,
} from '../src/shared/types.ts';

function roundVal(value: number, decimals = 6): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export function computeEMA(candles: Candle[], period: number): IndicatorPoint[] {
  if (candles.length < period || period <= 0) return [];

  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += candles[i].close;
  }

  let ema = sum / period;
  const result: IndicatorPoint[] = [
    { time: candles[period - 1].time, value: roundVal(ema) },
  ];

  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    result.push({ time: candles[i].time, value: roundVal(ema) });
  }

  return result;
}

function computeRawEMA(values: { time: number; value: number }[], period: number): IndicatorPoint[] {
  if (values.length < period || period <= 0) return [];

  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i].value;
  }

  let ema = sum / period;
  const result: IndicatorPoint[] = [
    { time: values[period - 1].time, value: roundVal(ema) },
  ];

  for (let i = period; i < values.length; i++) {
    ema = values[i].value * k + ema * (1 - k);
    result.push({ time: values[i].time, value: roundVal(ema) });
  }

  return result;
}

export function computeRSI(candles: Candle[], period = 14): IndicatorPoint[] {
  if (candles.length <= period) return [];

  let gainSum = 0;
  let lossSum = 0;

  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const points: IndicatorPoint[] = [];
  const firstRs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + firstRs);
  points.push({ time: candles[period].time, value: roundVal(firstRsi, 2) });

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    points.push({ time: candles[i].time, value: roundVal(rsi, 2) });
  }

  return points;
}

export function computeMACD(
  candles: Candle[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MacdPoint[] {
  const fastEma = computeEMA(candles, fastPeriod);
  const slowEma = computeEMA(candles, slowPeriod);
  if (fastEma.length === 0 || slowEma.length === 0) return [];

  const fastMap = new Map<number, number>(fastEma.map((p) => [p.time, p.value]));
  const macdLine: { time: number; value: number }[] = [];

  for (const slow of slowEma) {
    const fast = fastMap.get(slow.time);
    if (fast !== undefined) {
      macdLine.push({ time: slow.time, value: roundVal(fast - slow.value) });
    }
  }

  const signalEma = computeRawEMA(macdLine, signalPeriod);
  const signalMap = new Map<number, number>(signalEma.map((p) => [p.time, p.value]));

  const result: MacdPoint[] = [];
  for (const m of macdLine) {
    const sig = signalMap.get(m.time);
    if (sig !== undefined) {
      result.push({
        time: m.time,
        macd: m.value,
        signal: sig,
        histogram: roundVal(m.value - sig),
      });
    }
  }

  return result;
}

export function computeATR(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;

  const trueRanges: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close),
    );
    trueRanges.push(tr);
  }

  if (trueRanges.length < period) return null;

  let atr = trueRanges.slice(0, period).reduce((acc, v) => acc + v, 0) / period;
  for (let i = period; i < trueRanges.length; i++) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
  }

  return roundVal(atr, 6);
}

export function computeIndicators(candles: Candle[]): IndicatorBundle {
  const validCandles = candles.filter(
    (c) =>
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.close > 0 &&
      c.high >= c.low,
  );

  const ema20 = computeEMA(validCandles, 20);
  const ema50 = computeEMA(validCandles, 50);
  const ema200 = computeEMA(validCandles, 200);
  const rsi14 = computeRSI(validCandles, 14);
  const macd = computeMACD(validCandles, 12, 26, 9);
  const atr14 = computeATR(validCandles, 14);

  const unavailableNotes: string[] = [];
  if (ema20.length === 0) {
    unavailableNotes.push(`EMA 20 unavailable (requires 20+ bars; received ${validCandles.length}).`);
  }
  if (ema50.length === 0) {
    unavailableNotes.push(`EMA 50 unavailable (requires 50+ bars; received ${validCandles.length}).`);
  }
  if (ema200.length === 0) {
    unavailableNotes.push(`EMA 200 unavailable (requires 200+ bars; received ${validCandles.length}).`);
  }
  if (rsi14.length === 0) {
    unavailableNotes.push(`RSI 14 unavailable (requires 15+ bars; received ${validCandles.length}).`);
  }
  if (macd.length === 0) {
    unavailableNotes.push(`MACD (12,26,9) unavailable (requires 34+ bars; received ${validCandles.length}).`);
  }
  if (atr14 === null) {
    unavailableNotes.push(`ATR 14 unavailable (requires 15+ bars; received ${validCandles.length}).`);
  }

  return {
    ema20,
    ema50,
    ema200,
    rsi14,
    macd,
    atr14,
    latestEma20: ema20.length > 0 ? ema20[ema20.length - 1].value : null,
    latestEma50: ema50.length > 0 ? ema50[ema50.length - 1].value : null,
    latestEma200: ema200.length > 0 ? ema200[ema200.length - 1].value : null,
    latestRsi: rsi14.length > 0 ? rsi14[rsi14.length - 1].value : null,
    latestMacd: macd.length > 0 ? macd[macd.length - 1] : null,
    unavailableNotes: unavailableNotes.length > 0 ? unavailableNotes : undefined,
  };
}
