import type {
  Candle,
  JournalRecord,
  MarketSymbol,
  Timeframe,
} from '../src/shared/types.ts';
import {
  evaluateJournalRecordOnCandles,
  evaluateJournalRecordOnTick,
} from '../src/lib/journalEngine.ts';
import { fetchMarketCandles, isTwelveDataConfigured } from './twelveData.ts';
import { twelveDataStreamHub } from './twelveDataStream.ts';

function getTimeframeSecondsServer(tf: Timeframe): number {
  switch (tf) {
    case 'M1':
      return 60;
    case 'M5':
      return 300;
    case 'M15':
      return 900;
    case 'M30':
      return 1800;
    case 'H1':
      return 3600;
    case 'H4':
      return 14400;
    case 'D1':
      return 86400;
  }
}

export interface ReconcileMarketSource {
  getRecentTicksSince: (
    symbol: MarketSymbol,
    minTickSec: number,
  ) => Array<{ price: number; tickTimestampSec: number; receivedAt: number }>;
  fetchCandles: (
    symbol: MarketSymbol,
    timeframe: Timeframe,
  ) => Promise<{ ok: boolean; candles: Candle[]; freshness?: string }>;
}

const DEFAULT_RECONCILE_SOURCE: ReconcileMarketSource = {
  getRecentTicksSince: (symbol, minTickSec) =>
    twelveDataStreamHub.getRecentTicksSince(symbol, minTickSec),
  fetchCandles: async (symbol, timeframe) => {
    if (!isTwelveDataConfigured()) {
      return { ok: false, candles: [] };
    }
    const res = await fetchMarketCandles(symbol, timeframe, false);
    if (!res.ok) return { ok: false, candles: [] };
    const latest = res.candles[res.candles.length - 1];
    const ageMs = Date.now() - res.fetchedAt;
    const isStale = !latest || ageMs > 10 * 60_000;
    if (isStale) {
      return { ok: false, candles: [], freshness: 'STALE' };
    }
    return { ok: true, candles: res.candles, freshness: 'LIVE' };
  },
};

export async function reconcileJournalRecordsWithMarket(
  records: JournalRecord[],
  marketSource: ReconcileMarketSource = DEFAULT_RECONCILE_SOURCE,
): Promise<{
  records: JournalRecord[];
  updatedIds: string[];
  evaluatedSymbols: string[];
  staleOrUnavailableSymbols: string[];
}> {
  const candleCache = new Map<string, { ok: boolean; candles: Candle[] }>();
  const evaluatedSymbols = new Set<string>();
  const staleOrUnavailableSymbols = new Set<string>();
  const updatedIds: string[] = [];

  const getCachedCandles = async (symbol: MarketSymbol, tf: Timeframe) => {
    const key = `${symbol}:${tf}`;
    const cached = candleCache.get(key);
    if (cached) return cached;
    const fetched = await marketSource.fetchCandles(symbol, tf);
    const val = { ok: fetched.ok, candles: fetched.candles };
    candleCache.set(key, val);
    return val;
  };

  const result: JournalRecord[] = [];
  const seenIds = new Set<string>();

  for (const raw of records) {
    if (seenIds.has(raw.analysisId)) continue;
    seenIds.add(raw.analysisId);

    if (raw.completed || raw.entryPrice === null) {
      result.push(raw);
      continue;
    }

    let current = raw;
    const analyzedSec = Math.floor(raw.analyzedAtUtcMs / 1000);

    // 1. Replay verified historical OHLC candles first for intervals missed BEFORE live tick buffer
    const m1Data = await getCachedCandles(raw.symbol, 'M1');
    if (m1Data.ok && m1Data.candles.length > 0) {
      evaluatedSymbols.add(raw.symbol);
      const earliestM1Sec = m1Data.candles[0].time;

      // If analysis is older than the M1 lookback window, cover older gap with primary timeframe first
      if (analyzedSec < earliestM1Sec && raw.timeframe !== 'M1') {
        const tfData = await getCachedCandles(raw.symbol, raw.timeframe);
        if (tfData.ok && tfData.candles.length > 0) {
          const preM1Bars = tfData.candles.filter((c) => c.time < earliestM1Sec);
          if (preM1Bars.length > 0) {
            current = evaluateJournalRecordOnCandles(current, preM1Bars, {
              candleIntervalSec: getTimeframeSecondsServer(raw.timeframe),
            });
          }
        }
      }

      if (!current.completed) {
        current = evaluateJournalRecordOnCandles(current, m1Data.candles, {
          candleIntervalSec: 60,
        });
      }
    } else {
      staleOrUnavailableSymbols.add(raw.symbol);
    }

    // 2. Replay verified WebSocket ticks strictly after evaluated candle / tick watermark
    if (!current.completed) {
      const minTickSec = Math.max(
        analyzedSec,
        current.lastEvaluatedTickTimeSec ?? 0,
        current.lastEvaluatedCandleTimeSec !== null
          ? current.lastEvaluatedCandleTimeSec + 60
          : 0,
      );
      const ticks = marketSource.getRecentTicksSince(raw.symbol, minTickSec);
      for (const t of ticks) {
        evaluatedSymbols.add(raw.symbol);
        const tickMs = Math.max(t.tickTimestampSec * 1000, t.receivedAt);
        current = evaluateJournalRecordOnTick(current, {
          price: t.price,
          timestampUtcMs: tickMs,
          tickTimeSec: t.tickTimestampSec,
        });
        if (current.completed) break;
      }
    }

    if (
      current.currentStatus !== raw.currentStatus ||
      current.entryStatus !== raw.entryStatus ||
      current.slStatus !== raw.slStatus ||
      current.tp1Status !== raw.tp1Status ||
      current.tp2Status !== raw.tp2Status ||
      current.tp3Status !== raw.tp3Status ||
      current.completed !== raw.completed ||
      current.events.length !== raw.events.length
    ) {
      updatedIds.push(current.analysisId);
    }

    result.push(current);
  }

  return {
    records: result,
    updatedIds,
    evaluatedSymbols: Array.from(evaluatedSymbols),
    staleOrUnavailableSymbols: Array.from(staleOrUnavailableSymbols),
  };
}
