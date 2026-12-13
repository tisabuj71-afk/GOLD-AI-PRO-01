import type {
  AiSignalResult,
  BacktestBreakdownRow,
  BacktestSummary,
  BacktestTradeRecord,
  Candle,
  MarketSymbol,
  SignalOutcomeStatus,
  Timeframe,
} from '../src/shared/types.ts';
import { MARKET_BY_SYMBOL } from './config.ts';
import { computeIndicators } from './indicators.ts';
import { analyzeSmcStructures, summarizeTimeframeBias } from './smcEngine.ts';
import { fetchMarketCandles } from './twelveData.ts';

function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Deterministic causal walk-forward backtest over genuine historical OHLC candles
 * from Twelve Data. Zero lookahead: bar i only sees candles[0..i].
 */
export function runCausalBacktestOnCandles(
  symbol: MarketSymbol,
  timeframe: Timeframe,
  candles: Candle[],
): BacktestSummary {
  const meta = MARKET_BY_SYMBOL.get(symbol)!;
  const decimals = meta.decimals;
  const trades: BacktestTradeRecord[] = [];

  if (candles.length < 80) {
    return {
      mode: 'HISTORICAL_BACKTEST',
      symbol,
      timeframe,
      lookbackBars: candles.length,
      fromTime: candles[0]?.time ?? null,
      toTime: candles[candles.length - 1]?.time ?? null,
      totalSignalsTested: 0,
      resolvedSignals: 0,
      winRate: 0,
      tp1HitRate: 0,
      tp2HitRate: 0,
      tp3HitRate: 0,
      slHitRate: 0,
      avgRiskReward: 0,
      byTimeframe: [],
      bySymbol: [],
      recentTrades: [],
      methodologyNote: `Insufficient historical bars (${candles.length}; minimum 80 required) to execute a causal walk-forward test.`,
    };
  }

  let cooldownUntilIdx = 0;

  for (let i = 60; i < candles.length - 4; i++) {
    if (i < cooldownUntilIdx) continue;

    const historySlice = candles.slice(Math.max(0, i - 199), i + 1);
    const indicators = computeIndicators(historySlice);
    const atr = indicators.atr14;
    const ema20 = indicators.latestEma20;
    const ema50 = indicators.latestEma50;
    const rsi = indicators.latestRsi;
    const macd = indicators.latestMacd;

    if (!atr || atr <= 0 || ema20 === null || ema50 === null || rsi === null || !macd) {
      continue;
    }

    const bar = candles[i];
    const smc = analyzeSmcStructures(historySlice, indicators);
    const bias = summarizeTimeframeBias(timeframe, historySlice, indicators);

    let direction: 'BUY' | 'SELL' | null = null;
    let stopLoss = 0;

    const hasBullZone =
      smc.orderBlocks.some((z) => z.type === 'OB_BULL' && !z.mitigated && bar.low <= z.top + atr * 0.5) ||
      smc.fairValueGaps.some((z) => z.type === 'FVG_BULL' && !z.mitigated && bar.low <= z.top + atr * 0.5);
    const hasBearZone =
      smc.orderBlocks.some((z) => z.type === 'OB_BEAR' && !z.mitigated && bar.high >= z.bottom - atr * 0.5) ||
      smc.fairValueGaps.some((z) => z.type === 'FVG_BEAR' && !z.mitigated && bar.high >= z.bottom - atr * 0.5);

    if (
      bias.trend === 'BULLISH' &&
      bar.close > ema20 &&
      ema20 > ema50 &&
      rsi >= 45 &&
      rsi <= 68 &&
      macd.histogram > 0 &&
      (hasBullZone || smc.dealingRange?.zone !== 'PREMIUM')
    ) {
      direction = 'BUY';
      const supportSwing = smc.supportResistance.find((s) => s.type === 'SUPPORT')?.price;
      const rawSl = supportSwing
        ? Math.min(supportSwing - atr * 0.35, bar.close - atr * 1.1)
        : bar.close - atr * 1.4;
      stopLoss = Math.max(bar.close - atr * 2.5, Math.min(rawSl, bar.close - atr * 0.8));
    } else if (
      bias.trend === 'BEARISH' &&
      bar.close < ema20 &&
      ema20 < ema50 &&
      rsi <= 55 &&
      rsi >= 32 &&
      macd.histogram < 0 &&
      (hasBearZone || smc.dealingRange?.zone !== 'DISCOUNT')
    ) {
      direction = 'SELL';
      const resSwing = smc.supportResistance.find((s) => s.type === 'RESISTANCE')?.price;
      const rawSl = resSwing
        ? Math.max(resSwing + atr * 0.35, bar.close + atr * 1.1)
        : bar.close + atr * 1.4;
      stopLoss = Math.min(bar.close + atr * 2.5, Math.max(rawSl, bar.close + atr * 0.8));
    }

    if (!direction) continue;

    const entry = bar.close;
    const risk = Math.abs(entry - stopLoss);
    if (risk <= 0) continue;

    const sign = direction === 'BUY' ? 1 : -1;
    const tp1 = roundToDecimals(entry + sign * risk * 1.2, decimals);
    const tp2 = roundToDecimals(entry + sign * risk * 2.0, decimals);
    const tp3 = roundToDecimals(entry + sign * risk * 3.0, decimals);
    const slRounded = roundToDecimals(stopLoss, decimals);
    const entryRounded = roundToDecimals(entry, decimals);

    let outcome: BacktestTradeRecord['outcome'] = 'OPEN';
    let achievedR = 0;
    let exitIdx = i + 1;

    const horizon = Math.min(candles.length - 1, i + 48);
    for (let j = i + 1; j <= horizon; j++) {
      const f = candles[j];
      exitIdx = j;
      if (direction === 'BUY') {
        // Conservative rule: check SL first if both hit in the same candle
        if (f.low <= slRounded) {
          if (outcome === 'OPEN') {
            outcome = 'SL_HIT';
            achievedR = -1;
          }
          break;
        }
        if (f.high >= tp3) {
          outcome = 'TP3_HIT';
          achievedR = 3.0;
          break;
        }
        if (f.high >= tp2) {
          outcome = 'TP2_HIT';
          achievedR = 2.0;
        } else if (f.high >= tp1 && outcome === 'OPEN') {
          outcome = 'TP1_HIT';
          achievedR = 1.2;
        }
      } else {
        if (f.high >= slRounded) {
          if (outcome === 'OPEN') {
            outcome = 'SL_HIT';
            achievedR = -1;
          }
          break;
        }
        if (f.low <= tp3) {
          outcome = 'TP3_HIT';
          achievedR = 3.0;
          break;
        }
        if (f.low <= tp2) {
          outcome = 'TP2_HIT';
          achievedR = 2.0;
        } else if (f.low <= tp1 && outcome === 'OPEN') {
          outcome = 'TP1_HIT';
          achievedR = 1.2;
        }
      }
    }

    trades.push({
      time: bar.time,
      direction,
      entry: entryRounded,
      stopLoss: slRounded,
      tp1,
      tp2,
      tp3,
      outcome,
      achievedR,
    });

    cooldownUntilIdx = Math.max(i + 5, exitIdx + 1);
  }

  const resolved = trades.filter((t) => t.outcome !== 'OPEN');
  const wins = resolved.filter(
    (t) => t.outcome === 'TP1_HIT' || t.outcome === 'TP2_HIT' || t.outcome === 'TP3_HIT',
  );
  const tp1Hits = resolved.filter(
    (t) => t.outcome === 'TP1_HIT' || t.outcome === 'TP2_HIT' || t.outcome === 'TP3_HIT',
  );
  const tp2Hits = resolved.filter(
    (t) => t.outcome === 'TP2_HIT' || t.outcome === 'TP3_HIT',
  );
  const tp3Hits = resolved.filter((t) => t.outcome === 'TP3_HIT');
  const slHits = resolved.filter((t) => t.outcome === 'SL_HIT');

  const denom = resolved.length || 1;
  const winRate = resolved.length > 0 ? Math.round((wins.length / denom) * 1000) / 10 : 0;
  const tp1HitRate =
    resolved.length > 0 ? Math.round((tp1Hits.length / denom) * 1000) / 10 : 0;
  const tp2HitRate =
    resolved.length > 0 ? Math.round((tp2Hits.length / denom) * 1000) / 10 : 0;
  const tp3HitRate =
    resolved.length > 0 ? Math.round((tp3Hits.length / denom) * 1000) / 10 : 0;
  const slHitRate =
    resolved.length > 0 ? Math.round((slHits.length / denom) * 1000) / 10 : 0;
  const avgRiskReward =
    resolved.length > 0
      ? Math.round(
          (resolved.reduce((acc, t) => acc + t.achievedR, 0) / resolved.length) * 100,
        ) / 100
      : 0;

  const row: BacktestBreakdownRow = {
    label: `${symbol} · ${timeframe}`,
    totalTrades: resolved.length,
    wins: wins.length,
    losses: slHits.length,
    winRate,
    avgRiskReward,
  };

  return {
    mode: 'HISTORICAL_BACKTEST',
    symbol,
    timeframe,
    lookbackBars: candles.length,
    fromTime: candles[0]?.time ?? null,
    toTime: candles[candles.length - 1]?.time ?? null,
    totalSignalsTested: trades.length,
    resolvedSignals: resolved.length,
    winRate,
    tp1HitRate,
    tp2HitRate,
    tp3HitRate,
    slHitRate,
    avgRiskReward,
    byTimeframe: [
      {
        ...row,
        label: timeframe,
      },
    ],
    bySymbol: [
      {
        ...row,
        label: symbol,
      },
    ],
    recentTrades: trades.slice(-8).reverse(),
    methodologyNote:
      'Causal walk-forward simulation over verified Twelve Data OHLC bars using conservative same-bar SL priority. Historical backtest results do not guarantee future performance.',
  };
}

/**
 * Evaluates stored forward BUY/SELL signals deterministically against genuine
 * subsequent Twelve Data OHLC bars. Never fabricates hits when subsequent candles
 * have not occurred yet.
 */
export async function evaluateStoredSignalsAgainstMarket(
  signals: AiSignalResult[],
): Promise<AiSignalResult[]> {
  const candleCacheByKey = new Map<string, Candle[]>();
  const evaluated: AiSignalResult[] = [];

  for (const sig of signals) {
    if (sig.signal === 'WAIT') {
      evaluated.push({
        ...sig,
        outcome: 'HYPOTHETICAL',
        evaluatedAt: Date.now(),
      });
      continue;
    }

    const key = `${sig.symbol}:${sig.timeframe}`;
    let bars = candleCacheByKey.get(key);
    if (!bars) {
      const res = await fetchMarketCandles(sig.symbol, sig.timeframe, false);
      bars = res.ok ? res.candles : [];
      candleCacheByKey.set(key, bars);
    }

    const signalSec = Math.floor(sig.generatedAt / 1000);
    const futureBars = bars.filter((b) => b.time >= signalSec);

    if (futureBars.length === 0) {
      evaluated.push({
        ...sig,
        outcome: sig.outcome ?? 'PENDING',
        evaluatedAt: Date.now(),
      });
      continue;
    }

    let status: SignalOutcomeStatus = 'PENDING';
    for (const b of futureBars) {
      if (sig.signal === 'BUY') {
        if (b.low <= sig.stopLoss) {
          if (status === 'PENDING') status = 'SL_HIT';
          break;
        }
        if (b.high >= sig.takeProfits.tp3) {
          status = 'TP3_HIT';
          break;
        }
        if (b.high >= sig.takeProfits.tp2) {
          status = 'TP2_HIT';
        } else if (b.high >= sig.takeProfits.tp1 && status === 'PENDING') {
          status = 'TP1_HIT';
        }
      } else {
        if (b.high >= sig.stopLoss) {
          if (status === 'PENDING') status = 'SL_HIT';
          break;
        }
        if (b.low <= sig.takeProfits.tp3) {
          status = 'TP3_HIT';
          break;
        }
        if (b.low <= sig.takeProfits.tp2) {
          status = 'TP2_HIT';
        } else if (b.low <= sig.takeProfits.tp1 && status === 'PENDING') {
          status = 'TP1_HIT';
        }
      }
    }

    evaluated.push({
      ...sig,
      outcome: status,
      evaluatedAt: Date.now(),
    });
  }

  return evaluated;
}
