import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CandlesApiResponse,
  FreshnessStatus,
  MarketQuote,
  MarketSymbol,
  MarketWsServerMessage,
  StreamStatus,
  StreamStatusResponse,
  Timeframe,
  WatchlistApiResponse,
} from '../shared/types';
import { MARKET_META_MAP, TIMEFRAMES } from './constants';

function getTimeframeSecondsClient(tf: Timeframe): number {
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

export interface UnifiedQuoteEntry {
  quote: MarketQuote;
  freshness: FreshnessStatus;
  receivedAt: number;
}

export async function safeFetchJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T | null; parseError?: string }> {
  const res = await fetch(input, init);
  const rawText = await res.text();
  if (!rawText || !rawText.trim()) {
    return {
      ok: false,
      status: res.status,
      data: null,
      parseError: `Server returned an empty response (HTTP ${res.status}).`,
    };
  }
  try {
    const parsed = JSON.parse(rawText) as T;
    return { ok: res.ok, status: res.status, data: parsed };
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      parseError: `Received unexpected non-JSON response (HTTP ${res.status}). Retrying safely.`,
    };
  }
}

export function useMarketDataStore(
  symbol: MarketSymbol,
  timeframe: Timeframe,
  autoRefresh: boolean,
) {
  const activeKey = `${symbol}:${timeframe}`;

  const [snapshots, setSnapshots] = useState<Record<string, CandlesApiResponse>>({});
  const [unifiedQuotes, setUnifiedQuotes] = useState<
    Partial<Record<MarketSymbol, UnifiedQuoteEntry>>
  >({});
  const [livePricesBySymbol, setLivePricesBySymbol] = useState<
    Partial<Record<MarketSymbol, { price: number; timestampSec: number; receivedAt: number }>>
  >({});
  const [watchlist, setWatchlist] = useState<WatchlistApiResponse | null>(null);
  const [loadingCandles, setLoadingCandles] = useState<boolean>(true);
  const [loadingWatchlist, setLoadingWatchlist] = useState<boolean>(false);
  const [lastSuccessfulUpdate, setLastSuccessfulUpdate] = useState<number | null>(null);
  const [backoffUntil, setBackoffUntil] = useState<number | null>(null);
  const [cooldownRemainingSec, setCooldownRemainingSec] = useState<number>(0);
  const [isPageHidden, setIsPageHidden] = useState<boolean>(
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );
  const [streamStatus, setStreamStatus] = useState<StreamStatusResponse | null>(null);
  const [wsClientConnected, setWsClientConnected] = useState<boolean>(false);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);

  const inFlightCandleRef = useRef<boolean>(false);
  const inFlightWatchlistRef = useRef<boolean>(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const consecutiveErrorsRef = useRef<number>(0);
  const lastSuccessfulRef = useRef<number>(0);

  const activeMarketData = snapshots[activeKey] ?? null;

  // Live countdown ticker when rate-limited / backing off
  useEffect(() => {
    if (!backoffUntil) {
      setCooldownRemainingSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((backoffUntil - Date.now()) / 1000));
      setCooldownRemainingSec(rem);
      if (rem === 0) {
        setBackoffUntil(null);
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [backoffUntil]);

  // Recompute staleness dynamically every 15s even when idle so stale data is never labeled LIVE
  const [freshnessTick, setFreshnessTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      setFreshnessTick((t) => (t + 1) % 10000);
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const fetchCandles = useCallback(
    async (
      targetSymbol: MarketSymbol,
      targetTf: Timeframe,
      forceRefresh = false,
    ) => {
      const targetKey = `${targetSymbol}:${targetTf}`;
      if (inFlightCandleRef.current && !forceRefresh) {
        return;
      }

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightCandleRef.current = true;
      setLoadingCandles(true);

      const meta = MARKET_META_MAP[targetSymbol];

      try {
        const qs = new URLSearchParams({
          symbol: targetSymbol,
          timeframe: targetTf,
        });
        if (forceRefresh) qs.set('refresh', '1');

        const fetchStartMs =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        const result = await safeFetchJson<CandlesApiResponse>(
          `/api/market/candles?${qs.toString()}`,
          { signal: controller.signal },
        );
        const fetchElapsedMs = Math.max(
          1,
          Math.round(
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
              fetchStartMs,
          ),
        );

        if (controller.signal.aborted) return;

        if (!result.data) {
          setLastLatencyMs(null);
          const now = Date.now();
          consecutiveErrorsRef.current += 1;
          const retryDelayMs = Math.min(120_000, 15_000 * Math.pow(2, consecutiveErrorsRef.current - 1));
          setBackoffUntil(now + retryDelayMs);

          setSnapshots((prev) => ({
            ...prev,
            [targetKey]: {
              available: false,
              symbol: targetSymbol,
              timeframe: targetTf,
              meta,
              candles: prev[targetKey]?.candles ?? [],
              hasVolume: prev[targetKey]?.hasVolume ?? false,
              quote: prev[targetKey]?.quote ?? null,
              indicators: prev[targetKey]?.indicators ?? null,
              smcPreview: prev[targetKey]?.smcPreview ?? null,
              lastUpdated: prev[targetKey]?.lastUpdated ?? now,
              diagnostics: {
                provider: 'Twelve Data',
                providerSymbol: meta.twelveDataSymbol,
                priceConvention: 'Twelve Data Composite Spot (Latest Bar Close)',
                priceSourcePolicy:
                  'Single-source Twelve Data /time_series OHLC bar close shared across Terminal, Chart, Signals & Analysis',
                providerTimestamp: prev[targetKey]?.diagnostics?.providerTimestamp ?? null,
                lastCompletedBarTimestamp:
                  prev[targetKey]?.diagnostics?.lastCompletedBarTimestamp ?? null,
                barState: 'UNAVAILABLE',
                candleIntervalSeconds: prev[targetKey]?.diagnostics?.candleIntervalSeconds ?? 900,
                receivedAt: prev[targetKey]?.diagnostics?.receivedAt ?? now,
                freshness: prev[targetKey]?.candles?.length ? 'STALE' : 'UNAVAILABLE',
                freshnessDetail: result.parseError ?? 'Unable to parse response from market server.',
                fromCache: true,
                candleCount: prev[targetKey]?.candles?.length ?? 0,
                rejectedCandles: 0,
                historicalCorrections: 0,
                rateLimitedUntil: now + retryDelayMs,
                sessionNote: meta.sessionNote,
              },
              error: {
                available: false,
                code: 'UPSTREAM_ERROR',
                message: result.parseError ?? 'Unable to parse response from market server.',
                statusLabel: 'LIVE DATA UNAVAILABLE',
              },
            },
          }));
          return;
        }

        const data = result.data;
        if (data.available && data.candles.length > 0) {
          setLastLatencyMs(fetchElapsedMs);
          consecutiveErrorsRef.current = 0;
          setBackoffUntil(null);

          setSnapshots((prev) => {
            const existing = prev[targetKey];
            if (
              existing &&
              existing.available &&
              existing.candles.length > 0 &&
              existing.diagnostics.streamStatus === 'LIVE_STREAMING' &&
              existing.diagnostics.lastTickAt &&
              existing.diagnostics.lastTickAt >= data.diagnostics.receivedAt - 2000
            ) {
              const prevLast = existing.candles[existing.candles.length - 1];
              const mergedCandles = [...data.candles];
              const restLast = mergedCandles[mergedCandles.length - 1];
              if (prevLast.time === restLast.time) {
                mergedCandles[mergedCandles.length - 1] = {
                  ...restLast,
                  high: Math.max(restLast.high, prevLast.high),
                  low: Math.min(restLast.low, prevLast.low),
                  close: prevLast.close,
                };
              } else if (prevLast.time > restLast.time) {
                mergedCandles.push({ ...prevLast });
              }
              const mergedLast = mergedCandles[mergedCandles.length - 1];
              const effectiveAt = Math.max(
                data.diagnostics.receivedAt,
                existing.diagnostics.lastTickAt,
              );
              lastSuccessfulRef.current = effectiveAt;
              setLastSuccessfulUpdate(effectiveAt);
              return {
                ...prev,
                [targetKey]: {
                  ...data,
                  candles: mergedCandles,
                  lastUpdated: effectiveAt,
                  quote: data.quote
                    ? {
                        ...data.quote,
                        price: mergedLast.close,
                        high:
                          data.quote.high !== null
                            ? Math.max(data.quote.high, mergedLast.high)
                            : mergedLast.high,
                        low:
                          data.quote.low !== null
                            ? Math.min(data.quote.low, mergedLast.low)
                            : mergedLast.low,
                      }
                    : null,
                  diagnostics: {
                    ...data.diagnostics,
                    providerTimestamp: mergedLast.time * 1000,
                    receivedAt: effectiveAt,
                    streamStatus: 'LIVE_STREAMING',
                    streamSupported: true,
                    lastTickAt: existing.diagnostics.lastTickAt,
                    tickCount: Math.max(
                      data.diagnostics.tickCount ?? 0,
                      existing.diagnostics.tickCount ?? 0,
                    ),
                  },
                },
              };
            }

            lastSuccessfulRef.current = data.diagnostics.receivedAt;
            setLastSuccessfulUpdate(data.diagnostics.receivedAt);
            return { ...prev, [targetKey]: data };
          });

          if (data.quote) {
            setUnifiedQuotes((prev) => {
              const existing = prev[targetSymbol];
              if (existing && existing.receivedAt > data.diagnostics.receivedAt) {
                return prev;
              }
              return {
                ...prev,
                [targetSymbol]: {
                  quote: data.quote!,
                  freshness: data.diagnostics.freshness,
                  receivedAt: data.diagnostics.receivedAt,
                },
              };
            });
          }

          const latestCandle = data.candles[data.candles.length - 1];
          if (latestCandle && Number.isFinite(latestCandle.close) && latestCandle.close > 0) {
            setLivePricesBySymbol((prev) => {
              const existing = prev[targetSymbol];
              if (existing && existing.receivedAt > data.diagnostics.receivedAt) {
                return prev;
              }
              return {
                ...prev,
                [targetSymbol]: {
                  price: latestCandle.close,
                  timestampSec: latestCandle.time,
                  receivedAt: data.diagnostics.receivedAt,
                },
              };
            });
          }
        } else {
          consecutiveErrorsRef.current += 1;
          const retrySec =
            data.error?.retryAfterSeconds ??
            Math.min(120, 30 * Math.pow(2, consecutiveErrorsRef.current - 1));
          if (data.error?.code === 'RATE_LIMIT' || result.status === 429) {
            setBackoffUntil(Date.now() + retrySec * 1000);
          }
          setSnapshots((prev) => ({ ...prev, [targetKey]: data }));
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const now = Date.now();
        consecutiveErrorsRef.current += 1;
        const retryDelayMs = Math.min(120_000, 15_000 * Math.pow(2, consecutiveErrorsRef.current - 1));
        setBackoffUntil(now + retryDelayMs);

        setSnapshots((prev) => ({
          ...prev,
          [targetKey]: {
            available: false,
            symbol: targetSymbol,
            timeframe: targetTf,
            meta,
            candles: prev[targetKey]?.candles ?? [],
            hasVolume: false,
            quote: null,
            indicators: null,
            smcPreview: null,
            lastUpdated: now,
            diagnostics: {
              provider: 'Twelve Data',
              providerSymbol: meta.twelveDataSymbol,
              priceConvention: 'Twelve Data Composite Spot (Latest Bar Close)',
              priceSourcePolicy:
                'Single-source Twelve Data /time_series OHLC bar close shared across Terminal, Chart, Signals & Analysis',
              providerTimestamp: null,
              lastCompletedBarTimestamp: null,
              barState: 'UNAVAILABLE',
              candleIntervalSeconds: 900,
              receivedAt: now,
              freshness: 'UNAVAILABLE',
              freshnessDetail: 'Unable to reach market data backend.',
              fromCache: false,
              candleCount: 0,
              rejectedCandles: 0,
              historicalCorrections: 0,
              rateLimitedUntil: now + retryDelayMs,
              sessionNote: meta.sessionNote,
            },
            error: {
              available: false,
              code: 'UPSTREAM_ERROR',
              message:
                err instanceof Error ? err.message : 'Unable to reach market data backend.',
              statusLabel: 'LIVE DATA UNAVAILABLE',
            },
          },
        }));
      } finally {
        inFlightCandleRef.current = false;
        setLoadingCandles(false);
      }
    },
    [],
  );

  const fetchWatchlist = useCallback(async (forceRefresh = false) => {
    if (inFlightWatchlistRef.current && !forceRefresh) return;
    inFlightWatchlistRef.current = true;
    setLoadingWatchlist(true);
    try {
      const url = forceRefresh
        ? '/api/market/watchlist?refresh=1'
        : '/api/market/watchlist';
      const result = await safeFetchJson<WatchlistApiResponse>(url);
      if (result.data) {
        const data = result.data;
        setWatchlist(data);
        setUnifiedQuotes((prev) => {
          const next = { ...prev };
          for (const item of data.items) {
            if (item.available && item.quote) {
              const existing = prev[item.meta.symbol];
              // Keep Terminal's candle-close snapshot authoritative unless Watchlist is strictly newer (> 5s)
              if (!existing || item.receivedAt > existing.receivedAt + 5000) {
                next[item.meta.symbol] = {
                  quote: item.quote,
                  freshness: item.freshness,
                  receivedAt: item.receivedAt,
                };
              }
            }
          }
          return next;
        });
        setLivePricesBySymbol((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const item of data.items) {
            if (item.available && item.quote && Number.isFinite(item.quote.price) && item.quote.price > 0) {
              const existing = prev[item.meta.symbol];
              if (!existing || item.receivedAt > existing.receivedAt + 5000) {
                next[item.meta.symbol] = {
                  price: item.quote.price,
                  timestampSec: Math.floor(item.quote.timestamp / 1000),
                  receivedAt: item.receivedAt,
                };
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      }
    } catch {
      // Keep previous cleanly
    } finally {
      inFlightWatchlistRef.current = false;
      setLoadingWatchlist(false);
    }
  }, []);

  // Load candles whenever symbol or timeframe changes
  useEffect(() => {
    void fetchCandles(symbol, timeframe, false);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [symbol, timeframe, fetchCandles]);

  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const backoffUntilRef = useRef(backoffUntil);
  backoffUntilRef.current = backoffUntil;

  // Controlled 30s Auto-Refresh + automatic resume refresh when returning from background/sleep or offline recovery
  useEffect(() => {
    const onVisibilityOrResume = () => {
      const hidden = document.visibilityState === 'hidden';
      setIsPageHidden(hidden);
      if (!hidden) {
        const elapsed = Date.now() - lastSuccessfulRef.current;
        const bo = backoffUntilRef.current;
        if (
          elapsed >= 15_000 &&
          !inFlightCandleRef.current &&
          (!bo || Date.now() >= bo)
        ) {
          void fetchCandles(symbolRef.current, timeframeRef.current, true);
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibilityOrResume);
    window.addEventListener('pageshow', onVisibilityOrResume);
    window.addEventListener('online', onVisibilityOrResume);

    if (!autoRefresh) {
      return () => {
        document.removeEventListener('visibilitychange', onVisibilityOrResume);
        window.removeEventListener('pageshow', onVisibilityOrResume);
        window.removeEventListener('online', onVisibilityOrResume);
      };
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (inFlightCandleRef.current) return;
      const bo = backoffUntilRef.current;
      if (bo && Date.now() < bo) return;
      void fetchCandles(symbol, timeframe, true);
    }, 30_000);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityOrResume);
      window.removeEventListener('pageshow', onVisibilityOrResume);
      window.removeEventListener('online', onVisibilityOrResume);
    };
  }, [autoRefresh, symbol, timeframe, fetchCandles]);

  // Real-time /ws/market WebSocket client for genuine Twelve Data tick-driven forming candles
  useEffect(() => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let lastWsActivityAt = Date.now();

    const connect = () => {
      if (disposed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/market`;
      try {
        ws = new WebSocket(url);
      } catch {
        setWsClientConnected(false);
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        lastWsActivityAt = Date.now();
        setWsClientConnected(true);
      };

      ws.onmessage = (event) => {
        if (disposed || typeof event.data !== 'string') return;
        lastWsActivityAt = Date.now();
        let msg: MarketWsServerMessage;
        try {
          msg = JSON.parse(event.data) as MarketWsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'stream_status') {
          setStreamStatus(msg.payload);
          return;
        }

        if (msg.type === 'tick') {
          const { symbol: tickSym, price, tickTimestampSec, receivedAt, tickCount } = msg.payload;
          if (!Number.isFinite(price) || price <= 0) return;

          lastSuccessfulRef.current = receivedAt;
          setLastSuccessfulUpdate(receivedAt);

          setSnapshots((prev) => {
            let changed = false;
            const next = { ...prev };

            for (const tf of TIMEFRAMES) {
              const k = `${tickSym}:${tf}`;
              const snap = prev[k];
              if (!snap || !snap.available || snap.candles.length === 0) continue;

              const tfSec = getTimeframeSecondsClient(tf);
              const bucketStart = Math.floor(tickTimestampSec / tfSec) * tfSec;
              const candles = snap.candles;
              const lastBar = candles[candles.length - 1];

              // Never modify an already completed candle from an earlier interval
              if (bucketStart < lastBar.time) continue;

              const nextCandles = [...candles];
              if (bucketStart === lastBar.time) {
                nextCandles[nextCandles.length - 1] = {
                  ...lastBar,
                  high: Math.max(lastBar.high, price),
                  low: Math.min(lastBar.low, price),
                  close: price,
                };
              } else {
                nextCandles.push({
                  time: bucketStart,
                  open: price,
                  high: price,
                  low: price,
                  close: price,
                });
                if (nextCandles.length > 320) nextCandles.shift();
              }

              const updatedLast = nextCandles[nextCandles.length - 1];
              const prevBar =
                nextCandles.length > 1 ? nextCandles[nextCandles.length - 2] : updatedLast;
              const prevQuote = snap.quote;
              const change = updatedLast.close - prevBar.close;
              const changePercent = prevBar.close !== 0 ? (change / prevBar.close) * 100 : 0;

              changed = true;
              next[k] = {
                ...snap,
                candles: nextCandles,
                lastUpdated: receivedAt,
                quote: prevQuote
                  ? {
                      ...prevQuote,
                      price,
                      high: prevQuote.high !== null ? Math.max(prevQuote.high, price) : price,
                      low: prevQuote.low !== null ? Math.min(prevQuote.low, price) : price,
                      change,
                      changePercent,
                      timestamp: tickTimestampSec * 1000,
                      isMarketOpen: true,
                    }
                  : null,
                diagnostics: {
                  ...snap.diagnostics,
                  providerTimestamp: bucketStart * 1000,
                  lastCompletedBarTimestamp:
                    nextCandles.length >= 2
                      ? nextCandles[nextCandles.length - 2].time * 1000
                      : bucketStart * 1000,
                  barState: 'FORMING',
                  receivedAt,
                  freshness: 'LIVE',
                  freshnessDetail: `Live WebSocket tick streaming on ${tf} (closed bars locked).`,
                  fromCache: false,
                  candleCount: nextCandles.length,
                  streamStatus: 'LIVE_STREAMING',
                  streamSupported: true,
                  streamMessage: 'Live WebSocket ticks active',
                  lastTickAt: receivedAt,
                  tickCount,
                },
              };
            }

            return changed ? next : prev;
          });

          setUnifiedQuotes((prev) => {
            const existing = prev[tickSym];
            if (!existing) return prev;
            const prevClose = existing.quote.previousClose;
            const change = prevClose !== null ? price - prevClose : existing.quote.change;
            const changePercent =
              prevClose !== null && prevClose !== 0 && change !== null
                ? (change / prevClose) * 100
                : existing.quote.changePercent;
            return {
              ...prev,
              [tickSym]: {
                quote: {
                  ...existing.quote,
                  price,
                  high:
                    existing.quote.high !== null
                      ? Math.max(existing.quote.high, price)
                      : price,
                  low:
                    existing.quote.low !== null
                      ? Math.min(existing.quote.low, price)
                      : price,
                  change,
                  changePercent,
                  timestamp: tickTimestampSec * 1000,
                  isMarketOpen: true,
                },
                freshness: 'LIVE',
                receivedAt,
              },
            };
          });

          setLivePricesBySymbol((prev) => ({
            ...prev,
            [tickSym]: {
              price,
              timestampSec: tickTimestampSec,
              receivedAt,
            },
          }));
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsClientConnected(false);
        const delayMs = Math.min(30_000, 2_000 * Math.pow(2, attempt));
        attempt = Math.min(attempt + 1, 5);
        reconnectTimer = window.setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const ensureLiveSocket = () => {
      if (disposed || document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const staleSocket =
        !ws ||
        ws.readyState === WebSocket.CLOSED ||
        ws.readyState === WebSocket.CLOSING ||
        (ws.readyState === WebSocket.OPEN && Date.now() - lastWsActivityAt > 30_000);
      if (staleSocket) {
        try {
          ws?.close();
        } catch {
          // ignore
        }
        attempt = 0;
        connect();
      }
    };

    connect();
    document.addEventListener('visibilitychange', ensureLiveSocket);
    window.addEventListener('pageshow', ensureLiveSocket);
    window.addEventListener('online', ensureLiveSocket);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', ensureLiveSocket);
      window.removeEventListener('pageshow', ensureLiveSocket);
      window.removeEventListener('online', ensureLiveSocket);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, []);

  // Compute live runtime freshness for the currently viewed snapshot (re-evaluated on freshnessTick)
  const computedFreshness: FreshnessStatus = useMemo(() => {
    if (!activeMarketData || !activeMarketData.available || activeMarketData.candles.length === 0) {
      return 'UNAVAILABLE';
    }
    const now = Date.now();
    const ageMs = Math.max(0, now - activeMarketData.diagnostics.receivedAt);
    if (ageMs > 5 * 60_000) return 'STALE';

    const tfMs = (activeMarketData.diagnostics.candleIntervalSeconds || 900) * 1000;
    const providerTs = activeMarketData.diagnostics.providerTimestamp;
    const barEndLagMs = providerTs ? Math.max(0, now - (providerTs + tfMs)) : Infinity;
    if (barEndLagMs > Math.max(tfMs, 120_000)) return 'DELAYED';
    if (ageMs > 65_000) return 'DELAYED';
    return activeMarketData.diagnostics.freshness;
  }, [activeMarketData, freshnessTick]);

  const activeStreamStatus = useMemo(() => {
    const symState = streamStatus?.symbols.find((s) => s.symbol === symbol);
    if (!activeMarketData?.available) return 'UNAVAILABLE' as StreamStatus;
    if (!wsClientConnected && streamStatus?.upstreamState === 'LIVE_STREAMING') {
      return 'RECONNECTING' as StreamStatus;
    }
    if (symState) {
      if (symState.receivingTicks && symState.status === 'LIVE_STREAMING') {
        return 'LIVE_STREAMING' as StreamStatus;
      }
      return symState.status;
    }
    return activeMarketData.diagnostics.streamStatus ?? ('REST_ONLY' as StreamStatus);
  }, [streamStatus, symbol, activeMarketData, wsClientConnected]);

  // Merge central unified quotes into Watchlist view so prices never contradict Terminal
  const synchronizedWatchlist: WatchlistApiResponse | null = useMemo(() => {
    if (!watchlist) return null;
    return {
      ...watchlist,
      items: watchlist.items.map((item) => {
        const synced = unifiedQuotes[item.meta.symbol];
        if (synced && (!item.available || synced.receivedAt >= item.receivedAt)) {
          return {
            ...item,
            available: true,
            quote: synced.quote,
            freshness: synced.freshness,
            receivedAt: synced.receivedAt,
            errorMessage: undefined,
          };
        }
        return item;
      }),
    };
  }, [watchlist, unifiedQuotes]);

  return {
    activeMarketData,
    computedFreshness,
    activeStreamStatus,
    streamStatus,
    livePricesBySymbol,
    loadingCandles,
    lastLatencyMs,
    wsClientConnected,
    watchlist: synchronizedWatchlist,
    loadingWatchlist,
    lastSuccessfulUpdate,
    cooldownRemainingSec,
    isPageHidden,
    fetchCandles,
    fetchWatchlist,
  };
}
