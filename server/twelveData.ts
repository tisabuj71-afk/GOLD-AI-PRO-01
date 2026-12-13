import type {
  Candle,
  DataDiagnostics,
  DataIntegrityReport,
  FreshnessStatus,
  MarketMeta,
  MarketQuote,
  MarketSymbol,
  MarketUnavailableError,
  StreamStatus,
  Timeframe,
  WatchlistItem,
} from '../src/shared/types.ts';
import {
  MARKET_BY_SYMBOL,
  SUPPORTED_MARKETS,
  SUPPORTED_TIMEFRAMES,
  TIMEFRAME_TO_TWELVE_DATA,
} from './config.ts';

const TWELVE_DATA_BASE_URL = 'https://api.twelvedata.com';
export const PRICE_CONVENTION = 'Twelve Data Composite Spot (Latest Bar Close)';
export const PRICE_SOURCE_POLICY =
  'Single-source Twelve Data /time_series OHLC bar close shared across Terminal, Chart, Signals & Analysis (Composite Spot — may differ from OANDA CFD or COMEX futures)';

interface CandleCachePayload {
  candles: Candle[];
  hasVolume: boolean;
  fetchedAt: number;
  providerTimestamp: number | null;
  rejectedCandles: number;
  historicalCorrections: number;
  integrity: DataIntegrityReport;
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

interface LiveWsBarState {
  candle: Candle;
  lastTickAt: number;
}

const candlesCache = new Map<string, CacheEntry<CandleCachePayload>>();
const closedHistoryIntegrity = new Map<string, Map<number, Candle>>();
const quoteCache = new Map<string, CacheEntry<{ quote: MarketQuote; fetchedAt: number }>>();
const wsLiveBarByKey = new Map<string, LiveWsBarState>();
let globalRateLimitedUntil: number | null = null;

export function isTwelveDataConfigured(): boolean {
  const key = process.env.TWELVE_DATA_API_KEY?.trim();
  return Boolean(key && key !== 'MY_TWELVE_DATA_API_KEY');
}

function getApiKey(): string | null {
  if (!isTwelveDataConfigured()) return null;
  return process.env.TWELVE_DATA_API_KEY!.trim();
}

function redactApiKey(text: string): string {
  return text.replace(/apikey=[^&\s]+/gi, 'apikey=[REDACTED]');
}

function makeUnavailableError(
  code: MarketUnavailableError['code'],
  message: string,
  retryAfterSeconds?: number,
): MarketUnavailableError {
  return {
    available: false,
    code,
    message: redactApiKey(message),
    statusLabel: 'LIVE DATA UNAVAILABLE',
    retryAfterSeconds,
  };
}

let consecutiveRateLimits = 0;

function classifyTwelveDataError(
  httpStatus: number,
  payload: Record<string, unknown> | null,
  fallbackMessage: string,
): MarketUnavailableError {
  const code = Number(payload?.code ?? httpStatus);
  const rawMsg =
    typeof payload?.message === 'string' && payload.message.trim().length > 0
      ? payload.message.trim()
      : fallbackMessage;
  const msg = redactApiKey(rawMsg);

  const lower = msg.toLowerCase();
  if (code === 401 || lower.includes('apikey') || lower.includes('api key')) {
    return makeUnavailableError(
      'INVALID_KEY',
      `Twelve Data authentication failed: ${msg}`,
    );
  }
  if (
    code === 429 ||
    lower.includes('run out of api credits') ||
    lower.includes('current minute') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit')
  ) {
    consecutiveRateLimits = Math.min(consecutiveRateLimits + 1, 4);
    const cooldownMs = Math.min(240_000, 60_000 * Math.pow(2, consecutiveRateLimits - 1));
    globalRateLimitedUntil = Date.now() + cooldownMs;
    return makeUnavailableError(
      'RATE_LIMIT',
      `Twelve Data rate limit reached: ${msg}`,
      Math.ceil(cooldownMs / 1000),
    );
  }
  if (
    lower.includes('grow') ||
    lower.includes('venture') ||
    lower.includes('not available with your plan') ||
    lower.includes('starting with')
  ) {
    return makeUnavailableError('PLAN_LIMIT', msg);
  }
  if (lower.includes('credit') || lower.includes('limit')) {
    consecutiveRateLimits = Math.min(consecutiveRateLimits + 1, 4);
    const cooldownMs = Math.min(240_000, 60_000 * Math.pow(2, consecutiveRateLimits - 1));
    globalRateLimitedUntil = Date.now() + cooldownMs;
    return makeUnavailableError(
      'RATE_LIMIT',
      `Twelve Data rate limit reached: ${msg}`,
      Math.ceil(cooldownMs / 1000),
    );
  }
  return makeUnavailableError('UPSTREAM_ERROR', msg);
}

/**
 * Safely parses Twelve Data UTC date/datetime strings or epoch timestamps
 * without throwing SyntaxError or timezone drift across runtimes.
 */
export function parseTwelveDataUtc(rawDatetime: unknown): number | null {
  if (typeof rawDatetime === 'number') {
    if (!Number.isFinite(rawDatetime) || rawDatetime <= 0) return null;
    return rawDatetime > 1e12 ? Math.floor(rawDatetime / 1000) : Math.floor(rawDatetime);
  }

  if (typeof rawDatetime !== 'string') return null;
  const trimmed = rawDatetime.trim();
  if (!trimmed) return null;

  // Numeric string epoch
  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    return trimmed.length >= 13 ? Math.floor(num / 1000) : Math.floor(num);
  }

  // Date only: YYYY-MM-DD
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  // Datetime: YYYY-MM-DD HH:MM:SS or YYYY-MM-DD HH:MM
  const spaceDt = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(
    trimmed,
  );
  if (spaceDt) {
    const [, y, m, d, hh, mm, ss = '0'] = spaceDt;
    const ms = Date.UTC(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss),
    );
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  // Full ISO-8601 with explicit offset (Z or +/-HH:MM)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  return null;
}

export function getTimeframeSeconds(timeframe: Timeframe): number {
  switch (timeframe) {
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

function getCandleTtlMs(timeframe: Timeframe): number {
  switch (timeframe) {
    case 'M1':
      return 15_000;
    case 'M5':
      return 25_000;
    case 'M15':
      return 40_000;
    case 'M30':
      return 45_000;
    case 'H1':
      return 90_000;
    case 'H4':
      return 180_000;
    case 'D1':
      return 240_000;
  }
}

export function computeFreshness(
  receivedAt: number,
  providerTimestamp: number | null,
  available: boolean,
  timeframe: Timeframe = 'M15',
): FreshnessStatus {
  if (!available) return 'UNAVAILABLE';
  const now = Date.now();
  const receiptAgeMs = Math.max(0, now - receivedAt);

  if (receiptAgeMs > 5 * 60_000) {
    return 'STALE';
  }

  const tfMs = getTimeframeSeconds(timeframe) * 1000;
  // providerTimestamp is the bar OPEN timestamp; bar closes at providerTimestamp + tfMs
  const barEndMs = providerTimestamp ? providerTimestamp + tfMs : null;
  const barEndLagMs = barEndMs !== null ? Math.max(0, now - barEndMs) : Infinity;

  // If the bar's closing boundary is older than 1 bar + 2 min grace (e.g. market closed or delayed feed),
  // never falsely present it as LIVE
  if (barEndLagMs > Math.max(tfMs, 120_000)) {
    return 'DELAYED';
  }

  if (receiptAgeMs > 65_000) {
    return 'DELAYED';
  }

  return 'LIVE';
}

async function safeReadJson(
  res: Response,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; rawError: string }> {
  try {
    const rawText = await res.text();
    if (!rawText || !rawText.trim()) {
      return { ok: false, rawError: `Empty HTTP ${res.status} response from Twelve Data.` };
    }
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, rawError: 'Unexpected non-object payload received from Twelve Data.' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      ok: false,
      rawError:
        err instanceof Error
          ? `Malformed JSON from market provider (${err.message}).`
          : 'Malformed JSON response from market provider.',
    };
  }
}

async function fetchWithTransientRetry(url: string, timeoutMs: number): Promise<Response> {
  const maxAttempts = 2;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 500 && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
    }
  }
  throw lastError;
}

function validateOhlcBar(
  rawTime: number | null,
  open: number,
  high: number,
  low: number,
  close: number,
): boolean {
  if (rawTime === null || !Number.isInteger(rawTime) || rawTime <= 0) return false;
  if (
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close)
  ) {
    return false;
  }
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0) return false;
  if (high < low) return false;
  if (high + 1e-9 < Math.max(open, close)) return false;
  if (low - 1e-9 > Math.min(open, close)) return false;
  return true;
}

export function buildDiagnostics(params: {
  meta: MarketMeta;
  timeframe?: Timeframe;
  available: boolean;
  providerTimestamp: number | null;
  lastCompletedBarTimestamp?: number | null;
  barState?: 'FORMING' | 'COMPLETED' | 'UNAVAILABLE';
  receivedAt: number;
  fromCache: boolean;
  candleCount: number;
  rejectedCandles?: number;
  historicalCorrections?: number;
  streamStatus?: StreamStatus;
  streamSupported?: boolean;
  streamMessage?: string;
  lastTickAt?: number | null;
  tickCount?: number;
  integrity?: DataIntegrityReport;
}): DataDiagnostics {
  const tf = params.timeframe ?? 'M15';
  const tfSec = getTimeframeSeconds(tf);
  const freshness = computeFreshness(
    params.receivedAt,
    params.providerTimestamp,
    params.available,
    tf,
  );
  const barState = params.barState ?? (params.available ? 'COMPLETED' : 'UNAVAILABLE');
  let freshnessDetail = 'Market data feed unavailable.';
  if (params.available) {
    if (params.streamStatus === 'LIVE_STREAMING') {
      freshnessDetail = `Real-time Twelve Data WebSocket streaming active on ${tf} (forming bar updates tick-by-tick; closed bars locked).`;
    } else if (freshness === 'LIVE') {
      freshnessDetail =
        barState === 'FORMING'
          ? `Active ${tf} forming bar snapshot (${params.streamMessage ?? 'REST snapshot; not tick-by-tick'}).`
          : `Completed ${tf} bar snapshot within active window.`;
    } else if (freshness === 'DELAYED') {
      freshnessDetail =
        'Provider bar lags active interval or market closed; displaying last verified bar.';
    } else {
      freshnessDetail =
        'Cached snapshot older than 5 minutes; awaiting fresh provider update.';
    }
  }

  return {
    provider: 'Twelve Data',
    providerSymbol: params.meta.twelveDataSymbol,
    priceConvention: PRICE_CONVENTION,
    priceSourcePolicy: PRICE_SOURCE_POLICY,
    providerTimestamp: params.providerTimestamp,
    lastCompletedBarTimestamp: params.lastCompletedBarTimestamp ?? null,
    barState,
    candleIntervalSeconds: tfSec,
    receivedAt: params.receivedAt,
    freshness,
    freshnessDetail,
    fromCache: params.fromCache,
    candleCount: params.candleCount,
    rejectedCandles: params.rejectedCandles ?? 0,
    historicalCorrections: params.historicalCorrections ?? 0,
    rateLimitedUntil:
      globalRateLimitedUntil && globalRateLimitedUntil > Date.now()
        ? globalRateLimitedUntil
        : null,
    sessionNote: params.meta.sessionNote,
    streamStatus: params.streamStatus,
    streamSupported: params.streamSupported,
    streamMessage: params.streamMessage,
    lastTickAt: params.lastTickAt,
    tickCount: params.tickCount,
    integrity: params.integrity,
  };
}

export function validateAndNormalizeOhlcRows(
  rawValues: unknown[],
  timeframe: Timeframe,
  decimals: number,
  historicalCorrections = 0,
): {
  candles: Candle[];
  hasVolume: boolean;
  integrity: DataIntegrityReport;
} {
  const tfStepSec = getTimeframeSeconds(timeframe);
  const byTime = new Map<number, Candle>();
  let positiveVolumeCount = 0;
  let rejectedCandles = 0;
  let duplicateTimestamps = 0;
  let outOfOrderSourceRows = 0;
  let intervalMismatchCount = 0;

  let prevSourceRawTime: number | null = null;
  let expectedDir: 'ASC' | 'DESC' | null = null;

  for (const row of rawValues) {
    if (!row || typeof row !== 'object') {
      rejectedCandles += 1;
      continue;
    }
    const item = row as Record<string, unknown>;
    const rawTime = parseTwelveDataUtc(item.datetime);
    const open = Number(item.open);
    const high = Number(item.high);
    const low = Number(item.low);
    const close = Number(item.close);
    const rawVol =
      item.volume !== undefined && item.volume !== null && item.volume !== ''
        ? Number(item.volume)
        : NaN;

    if (!validateOhlcBar(rawTime, open, high, low, close)) {
      rejectedCandles += 1;
      continue;
    }

    if (prevSourceRawTime !== null) {
      if (expectedDir === null && rawTime !== prevSourceRawTime) {
        expectedDir = rawTime! > prevSourceRawTime ? 'ASC' : 'DESC';
      } else if (
        (expectedDir === 'ASC' && rawTime! < prevSourceRawTime) ||
        (expectedDir === 'DESC' && rawTime! > prevSourceRawTime)
      ) {
        outOfOrderSourceRows += 1;
      }
    }
    prevSourceRawTime = rawTime;

    const alignedTime = Math.floor(rawTime! / tfStepSec) * tfStepSec;
    if (rawTime! !== alignedTime && timeframe !== 'D1') {
      intervalMismatchCount += 1;
    }

    if (byTime.has(alignedTime)) {
      duplicateTimestamps += 1;
      continue;
    }

    const candle: Candle = {
      time: alignedTime,
      open,
      high,
      low,
      close,
    };
    if (Number.isFinite(rawVol) && rawVol > 0) {
      candle.volume = rawVol;
      positiveVolumeCount += 1;
    }

    byTime.set(alignedTime, candle);
  }

  const candles = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  const hasVolume =
    candles.length > 0 && positiveVolumeCount >= Math.max(5, Math.floor(candles.length * 0.2));
  if (!hasVolume) {
    for (const c of candles) {
      delete c.volume;
    }
  }

  // Audit continuity gaps vs provider precision without modifying legitimate gaps
  const gapThreshold = Math.pow(10, -decimals) * 2;
  let continuityGaps = 0;
  for (let i = 1; i < candles.length; i++) {
    if (Math.abs(candles[i].open - candles[i - 1].close) > gapThreshold) {
      continuityGaps += 1;
    }
  }

  const warnings: string[] = [];
  if (rejectedCandles > 0) {
    warnings.push(`Rejected ${rejectedCandles} malformed OHLC candle(s) failing High/Low invariants.`);
  }
  if (duplicateTimestamps > 0) {
    warnings.push(`Deduplicated ${duplicateTimestamps} duplicate timestamp candle(s).`);
  }
  if (intervalMismatchCount > 0) {
    warnings.push(`Detected ${intervalMismatchCount} candle(s) off exact ${timeframe} UTC boundary.`);
  }

  return {
    candles,
    hasVolume,
    integrity: {
      rejectedCandles,
      duplicateTimestamps,
      outOfOrderSourceRows,
      historicalCorrections,
      intervalMismatchCount,
      continuityGaps,
      warnings,
    },
  };
}

export async function fetchMarketCandles(
  symbol: MarketSymbol,
  timeframe: Timeframe,
  forceRefresh = false,
): Promise<
  | {
      ok: true;
      candles: Candle[];
      hasVolume: boolean;
      fetchedAt: number;
      fromCache: boolean;
      providerTimestamp: number | null;
      rejectedCandles: number;
      historicalCorrections: number;
      integrity: DataIntegrityReport;
    }
  | { ok: false; error: MarketUnavailableError }
> {
  const apiKey = getApiKey();
  if (!apiKey) {
    return {
      ok: false,
      error: makeUnavailableError(
        'MISSING_API_KEY',
        'TWELVE_DATA_API_KEY is not configured. Add it via Settings > Secrets to stream live market data.',
      ),
    };
  }

  const meta = MARKET_BY_SYMBOL.get(symbol);
  if (!meta) {
    return {
      ok: false,
      error: makeUnavailableError('NO_DATA', `Unsupported symbol: ${symbol}`),
    };
  }

  const cacheKey = `${symbol}:${timeframe}`;
  const now = Date.now();
  const cached = candlesCache.get(cacheKey);

  // Respect active rate-limit cooldown if we already hit 429 within the current minute
  if (globalRateLimitedUntil && globalRateLimitedUntil > now) {
    if (cached) {
      return { ok: true, ...cached.data, fromCache: true };
    }
    return {
      ok: false,
      error: makeUnavailableError(
        'RATE_LIMIT',
        'Twelve Data minute credit limit reached. Cooling down automatically before retrying.',
        Math.max(1, Math.ceil((globalRateLimitedUntil - now) / 1000)),
      ),
    };
  }

  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { ok: true, ...cached.data, fromCache: true };
  }

  const interval = TIMEFRAME_TO_TWELVE_DATA[timeframe];
  const url = new URL(`${TWELVE_DATA_BASE_URL}/time_series`);
  url.searchParams.set('symbol', meta.twelveDataSymbol);
  url.searchParams.set('interval', interval);
  url.searchParams.set('outputsize', '280');
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('apikey', apiKey);

  const reqStartedAt = Date.now();
  try {
    const res = await fetchWithTransientRetry(url.toString(), 12_000);
    const jsonRes = await safeReadJson(res);
    if (!jsonRes.ok) {
      if (cached) {
        return { ok: true, ...cached.data, fromCache: true };
      }
      return {
        ok: false,
        error: makeUnavailableError('UPSTREAM_ERROR', jsonRes.rawError),
      };
    }

    const json = jsonRes.data;
    if (!res.ok || json.status === 'error') {
      const classified = classifyTwelveDataError(
        res.status,
        json,
        'Unable to retrieve historical OHLC candles from Twelve Data.',
      );
      if (classified.code === 'RATE_LIMIT' && cached) {
        return { ok: true, ...cached.data, fromCache: true };
      }
      return { ok: false, error: classified };
    }

    const rawValues = Array.isArray(json.values) ? json.values : [];
    const normalized = validateAndNormalizeOhlcRows(
      rawValues,
      timeframe,
      meta.decimals,
      0,
    );
    const candles = normalized.candles;
    if (candles.length === 0) {
      return {
        ok: false,
        error: makeUnavailableError(
          'NO_DATA',
          `Twelve Data returned zero valid OHLC bars for ${meta.twelveDataSymbol} (${timeframe}).`,
        ),
      };
    }

    const hasVolume = normalized.hasVolume;
    const completedAt = Date.now();

    // Preserve active live WebSocket forming bar ticks if WS ticks arrived during or after REST fetch
    const wsLiveState = wsLiveBarByKey.get(cacheKey);
    if (wsLiveState && wsLiveState.lastTickAt >= reqStartedAt - 5_000) {
      const restLast = candles[candles.length - 1];
      const wsBar = wsLiveState.candle;
      if (wsBar.time === restLast.time) {
        const mergedHigh = Math.max(restLast.high, wsBar.high);
        const mergedLow = Math.min(restLast.low, wsBar.low);
        const mergedClose = wsBar.close;
        if (validateOhlcBar(restLast.time, restLast.open, mergedHigh, mergedLow, mergedClose)) {
          candles[candles.length - 1] = {
            ...restLast,
            high: mergedHigh,
            low: mergedLow,
            close: mergedClose,
          };
        }
      } else if (wsBar.time > restLast.time) {
        candles.push({ ...wsBar });
      }
    }

    // Track historical closed-candle integrity and genuine provider revisions
    const latestTime = candles[candles.length - 1].time;
    const prevClosedMap = closedHistoryIntegrity.get(cacheKey);
    let historicalCorrections = 0;
    const nextClosedMap = new Map<number, Candle>();

    for (const c of candles) {
      if (c.time < latestTime) {
        if (prevClosedMap) {
          const prev = prevClosedMap.get(c.time);
          if (
            prev &&
            (Math.abs(prev.open - c.open) > 1e-8 ||
              Math.abs(prev.high - c.high) > 1e-8 ||
              Math.abs(prev.low - c.low) > 1e-8 ||
              Math.abs(prev.close - c.close) > 1e-8)
          ) {
            historicalCorrections += 1;
          }
        }
        nextClosedMap.set(c.time, c);
      }
    }
    closedHistoryIntegrity.set(cacheKey, nextClosedMap);

    const integrity: DataIntegrityReport = {
      ...normalized.integrity,
      historicalCorrections,
      warnings:
        historicalCorrections > 0
          ? [
              ...normalized.integrity.warnings,
              `Provider revised ${historicalCorrections} previously closed historical bar(s).`,
            ]
          : normalized.integrity.warnings,
    };

    const effectiveFetchedAt = Math.max(completedAt, wsLiveState?.lastTickAt ?? 0);
    const providerTimestamp = latestTime * 1000;
    const result: CandleCachePayload = {
      candles,
      hasVolume,
      fetchedAt: effectiveFetchedAt,
      providerTimestamp,
      rejectedCandles: integrity.rejectedCandles,
      historicalCorrections,
      integrity,
    };

    candlesCache.set(cacheKey, {
      data: result,
      expiresAt: effectiveFetchedAt + getCandleTtlMs(timeframe),
    });

    // Synchronize candle-derived spot quote into quoteCache so Markets/Terminal/Signals match
    const syncedQuote = buildFallbackQuoteFromCandles(meta, candles, providerTimestamp);
    if (syncedQuote) {
      quoteCache.set(symbol, {
        data: { quote: syncedQuote, fetchedAt: effectiveFetchedAt },
        expiresAt: effectiveFetchedAt + 30_000,
      });
    }

    globalRateLimitedUntil = null;
    consecutiveRateLimits = 0;

    return { ok: true, ...result, fromCache: false };
  } catch (err) {
    if (cached) {
      return { ok: true, ...cached.data, fromCache: true };
    }
    const message =
      err instanceof Error ? err.message : 'Network error reaching Twelve Data.';
    return {
      ok: false,
      error: makeUnavailableError('UPSTREAM_ERROR', message),
    };
  }
}

function parseQuoteObject(
  meta: MarketMeta,
  raw: Record<string, unknown>,
  now: number,
): MarketQuote | null {
  const closeVal = Number(raw.close ?? raw.price);
  if (!Number.isFinite(closeVal) || closeVal <= 0) return null;

  const openVal = Number(raw.open);
  const highVal = Number(raw.high);
  const lowVal = Number(raw.low);
  const prevCloseVal = Number(raw.previous_close);
  const changeVal = Number(raw.change);
  const pctVal = Number(raw.percent_change);
  const tsParsed = parseTwelveDataUtc(raw.timestamp ?? raw.datetime);

  return {
    symbol: meta.symbol,
    name: meta.name,
    price: closeVal,
    open: Number.isFinite(openVal) && openVal > 0 ? openVal : null,
    high: Number.isFinite(highVal) && highVal > 0 ? highVal : null,
    low: Number.isFinite(lowVal) && lowVal > 0 ? lowVal : null,
    previousClose:
      Number.isFinite(prevCloseVal) && prevCloseVal > 0 ? prevCloseVal : null,
    change: Number.isFinite(changeVal) ? changeVal : null,
    changePercent: Number.isFinite(pctVal) ? pctVal : null,
    timestamp: tsParsed ? tsParsed * 1000 : now,
    isMarketOpen:
      typeof raw.is_market_open === 'boolean' ? raw.is_market_open : null,
    source: 'twelvedata',
    priceType: 'Composite Spot Quote',
  };
}

export async function fetchMarketQuote(
  symbol: MarketSymbol,
  forceRefresh = false,
): Promise<
  | { ok: true; quote: MarketQuote; fetchedAt: number }
  | { ok: false; error: MarketUnavailableError }
> {
  const apiKey = getApiKey();
  if (!apiKey) {
    return {
      ok: false,
      error: makeUnavailableError(
        'MISSING_API_KEY',
        'TWELVE_DATA_API_KEY is not configured. Add it via Settings > Secrets.',
      ),
    };
  }

  const meta = MARKET_BY_SYMBOL.get(symbol);
  if (!meta) {
    return {
      ok: false,
      error: makeUnavailableError('NO_DATA', `Unsupported symbol: ${symbol}`),
    };
  }

  const now = Date.now();
  const cached = quoteCache.get(symbol);
  if (globalRateLimitedUntil && globalRateLimitedUntil > now) {
    if (cached) {
      return { ok: true, quote: cached.data.quote, fetchedAt: cached.data.fetchedAt };
    }
    return {
      ok: false,
      error: makeUnavailableError(
        'RATE_LIMIT',
        'Twelve Data rate limit cooldown active.',
        Math.max(1, Math.ceil((globalRateLimitedUntil - now) / 1000)),
      ),
    };
  }

  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { ok: true, quote: cached.data.quote, fetchedAt: cached.data.fetchedAt };
  }

  const url = new URL(`${TWELVE_DATA_BASE_URL}/quote`);
  url.searchParams.set('symbol', meta.twelveDataSymbol);
  url.searchParams.set('apikey', apiKey);

  try {
    const res = await fetchWithTransientRetry(url.toString(), 10_000);
    const jsonRes = await safeReadJson(res);
    if (!jsonRes.ok) {
      return {
        ok: false,
        error: makeUnavailableError('UPSTREAM_ERROR', jsonRes.rawError),
      };
    }

    const json = jsonRes.data;
    if (!res.ok || json.status === 'error') {
      return {
        ok: false,
        error: classifyTwelveDataError(
          res.status,
          json,
          `Quote unavailable for ${meta.twelveDataSymbol}.`,
        ),
      };
    }

    const quote = parseQuoteObject(meta, json, now);
    if (!quote) {
      return {
        ok: false,
        error: makeUnavailableError(
          'NO_DATA',
          `Invalid quote payload for ${meta.twelveDataSymbol}.`,
        ),
      };
    }

    quoteCache.set(symbol, { data: { quote, fetchedAt: now }, expiresAt: now + 20_000 });
    globalRateLimitedUntil = null;
    consecutiveRateLimits = 0;
    return { ok: true, quote, fetchedAt: now };
  } catch (err) {
    if (cached) {
      return { ok: true, quote: cached.data.quote, fetchedAt: cached.data.fetchedAt };
    }
    const message =
      err instanceof Error ? err.message : 'Network error reaching Twelve Data.';
    return {
      ok: false,
      error: makeUnavailableError('UPSTREAM_ERROR', message),
    };
  }
}

export async function fetchWatchlistQuotes(forceRefresh = false): Promise<{
  available: boolean;
  items: WatchlistItem[];
  lastUpdated: number;
  error?: MarketUnavailableError;
}> {
  const apiKey = getApiKey();
  const now = Date.now();

  if (!apiKey) {
    const err = makeUnavailableError(
      'MISSING_API_KEY',
      'TWELVE_DATA_API_KEY is not configured. Add it via Settings > Secrets.',
    );
    return {
      available: false,
      items: SUPPORTED_MARKETS.map((meta) => ({
        meta,
        available: false,
        quote: null,
        freshness: 'UNAVAILABLE',
        receivedAt: now,
        errorMessage: 'LIVE DATA UNAVAILABLE',
      })),
      lastUpdated: now,
      error: err,
    };
  }

  if (globalRateLimitedUntil && globalRateLimitedUntil > now) {
    const cachedItems: WatchlistItem[] = SUPPORTED_MARKETS.map((meta) => {
      const c = quoteCache.get(meta.symbol);
      if (c) {
        return {
          meta,
          available: true,
          quote: c.data.quote,
          freshness: computeFreshness(c.data.fetchedAt, c.data.quote.timestamp, true, 'D1'),
          receivedAt: c.data.fetchedAt,
        };
      }
      return {
        meta,
        available: false,
        quote: null,
        freshness: 'UNAVAILABLE',
        receivedAt: now,
        errorMessage: 'Twelve Data rate-limit cooldown active',
      };
    });
    const anyCached = cachedItems.some((i) => i.available);
    return {
      available: anyCached,
      items: cachedItems,
      lastUpdated: now,
      error: anyCached
        ? undefined
        : makeUnavailableError(
            'RATE_LIMIT',
            'Twelve Data minute credit limit reached. Cooling down before retrying.',
            Math.max(1, Math.ceil((globalRateLimitedUntil - now) / 1000)),
          ),
    };
  }

  // Reuse fresh cache entries if all are fresh
  if (!forceRefresh) {
    const allFresh = SUPPORTED_MARKETS.every((m) => {
      const c = quoteCache.get(m.symbol);
      return c && c.expiresAt > now;
    });
    if (allFresh) {
      return {
        available: true,
        items: SUPPORTED_MARKETS.map((meta) => {
          const entry = quoteCache.get(meta.symbol)!.data;
          return {
            meta,
            available: true,
            quote: entry.quote,
            freshness: computeFreshness(entry.fetchedAt, entry.quote.timestamp, true, 'D1'),
            receivedAt: entry.fetchedAt,
          };
        }),
        lastUpdated: now,
      };
    }
  }

  const symbolsParam = SUPPORTED_MARKETS.map((m) => m.twelveDataSymbol).join(',');
  const url = new URL(`${TWELVE_DATA_BASE_URL}/quote`);
  url.searchParams.set('symbol', symbolsParam);
  url.searchParams.set('apikey', apiKey);

  try {
    const res = await fetchWithTransientRetry(url.toString(), 12_000);
    const jsonRes = await safeReadJson(res);
    if (!jsonRes.ok) {
      const err = makeUnavailableError('UPSTREAM_ERROR', jsonRes.rawError);
      return {
        available: false,
        items: SUPPORTED_MARKETS.map((meta) => ({
          meta,
          available: false,
          quote: null,
          freshness: 'UNAVAILABLE',
          receivedAt: now,
          errorMessage: err.message,
        })),
        lastUpdated: now,
        error: err,
      };
    }

    const json = jsonRes.data;
    if (!res.ok || json.status === 'error') {
      const err = classifyTwelveDataError(
        res.status,
        json,
        'Unable to fetch market watchlist quotes from Twelve Data.',
      );
      // Fall back cleanly to any recent cached symbol quotes rather than blanking everything on 429
      const fallbackItems: WatchlistItem[] = SUPPORTED_MARKETS.map((meta) => {
        const c = quoteCache.get(meta.symbol);
        if (err.code === 'RATE_LIMIT' && c) {
          return {
            meta,
            available: true,
            quote: c.data.quote,
            freshness: computeFreshness(c.data.fetchedAt, c.data.quote.timestamp, true, 'D1'),
            receivedAt: c.data.fetchedAt,
          };
        }
        return {
          meta,
          available: false,
          quote: null,
          freshness: 'UNAVAILABLE',
          receivedAt: now,
          errorMessage: err.message,
        };
      });
      return {
        available: fallbackItems.some((i) => i.available),
        items: fallbackItems,
        lastUpdated: now,
        error: err,
      };
    }

    let anyAvailable = false;
    const items: WatchlistItem[] = SUPPORTED_MARKETS.map((meta) => {
      const entry = json[meta.twelveDataSymbol] as Record<string, unknown> | undefined;
      if (!entry || entry.status === 'error') {
        const rawMsg =
          typeof entry?.message === 'string'
            ? redactApiKey(entry.message)
            : 'LIVE DATA UNAVAILABLE';
        return {
          meta,
          available: false,
          quote: null,
          freshness: 'UNAVAILABLE',
          receivedAt: now,
          errorMessage: rawMsg,
        };
      }
      const parsed = parseQuoteObject(meta, entry, now);
      if (!parsed) {
        return {
          meta,
          available: false,
          quote: null,
          freshness: 'UNAVAILABLE',
          receivedAt: now,
          errorMessage: 'LIVE DATA UNAVAILABLE',
        };
      }
      anyAvailable = true;
      quoteCache.set(meta.symbol, {
        data: { quote: parsed, fetchedAt: now },
        expiresAt: now + 35_000,
      });
      return {
        meta,
        available: true,
        quote: parsed,
        freshness: 'LIVE',
        receivedAt: now,
      };
    });

    return {
      available: anyAvailable,
      items,
      lastUpdated: now,
    };
  } catch (err) {
    const error = makeUnavailableError(
      'UPSTREAM_ERROR',
      err instanceof Error ? err.message : 'Network error reaching Twelve Data.',
    );
    return {
      available: false,
      items: SUPPORTED_MARKETS.map((meta) => ({
        meta,
        available: false,
        quote: null,
        freshness: 'UNAVAILABLE',
        receivedAt: now,
        errorMessage: error.message,
      })),
      lastUpdated: now,
      error,
    };
  }
}

export function buildFallbackQuoteFromCandles(
  meta: MarketMeta,
  candles: Candle[],
  providerTimestampMs: number | null,
): MarketQuote | null {
  if (candles.length === 0) return null;
  const last = candles[candles.length - 1];
  const prev = candles.length > 1 ? candles[candles.length - 2] : last;
  const change = last.close - prev.close;
  const changePercent = prev.close !== 0 ? (change / prev.close) * 100 : 0;

  // Compute recent rolling 24h/session high & low from available bars
  const lookbackWindow = candles.slice(-24);
  const sessionHigh = Math.max(...lookbackWindow.map((c) => c.high));
  const sessionLow = Math.min(...lookbackWindow.map((c) => c.low));

  return {
    symbol: meta.symbol,
    name: meta.name,
    price: last.close,
    open: last.open,
    high: sessionHigh,
    low: sessionLow,
    previousClose: prev.close,
    change,
    changePercent,
    timestamp: providerTimestampMs ?? last.time * 1000,
    isMarketOpen: null,
    source: 'twelvedata',
    priceType: 'Composite Spot Close',
  };
}

export function mergeTickIntoCandles(
  candles: Candle[],
  timeframe: Timeframe,
  price: number,
  tickTimestampSec: number,
): number | null {
  if (
    candles.length === 0 ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(tickTimestampSec) ||
    tickTimestampSec <= 0
  ) {
    return null;
  }

  const tfSec = getTimeframeSeconds(timeframe);
  const bucketStart = Math.floor(tickTimestampSec / tfSec) * tfSec;
  const lastBar = candles[candles.length - 1];

  // Never mutate an already completed candle from an earlier interval
  if (bucketStart < lastBar.time) return null;

  if (bucketStart === lastBar.time) {
    candles[candles.length - 1] = {
      ...lastBar,
      high: Math.max(lastBar.high, price),
      low: Math.min(lastBar.low, price),
      close: price,
    };
  } else {
    // Previous bar is locked untouched; start a new forming candle on the new UTC boundary
    candles.push({
      time: bucketStart,
      open: price,
      high: price,
      low: price,
      close: price,
    });
    if (candles.length > 320) {
      candles.shift();
    }
  }
  return bucketStart;
}

/**
 * Applies a verified real-time WebSocket tick to cached forming OHLC candles
 * across all timeframes (M1–D1) without ever modifying completed historical bars.
 */
export function applyLiveTickToCache(
  symbol: MarketSymbol,
  price: number,
  tickTimestampSec: number,
  receivedAt: number,
): void {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(tickTimestampSec) || tickTimestampSec <= 0) {
    return;
  }
  const meta = MARKET_BY_SYMBOL.get(symbol);
  if (!meta) return;

  for (const tf of SUPPORTED_TIMEFRAMES) {
    const cacheKey = `${symbol}:${tf}`;
    const entry = candlesCache.get(cacheKey);
    if (!entry || entry.data.candles.length === 0) continue;

    const bucketStart = mergeTickIntoCandles(
      entry.data.candles,
      tf,
      price,
      tickTimestampSec,
    );
    if (bucketStart === null) continue;

    const updatedBar = entry.data.candles[entry.data.candles.length - 1];
    wsLiveBarByKey.set(cacheKey, {
      candle: { ...updatedBar },
      lastTickAt: receivedAt,
    });

    entry.data.fetchedAt = receivedAt;
    entry.data.providerTimestamp = bucketStart * 1000;
    entry.expiresAt = receivedAt + getCandleTtlMs(tf);
  }

  const prevQuoteEntry = quoteCache.get(symbol);
  if (prevQuoteEntry) {
    const q = prevQuoteEntry.data.quote;
    const prevClose = q.previousClose;
    const change = prevClose !== null ? price - prevClose : q.change;
    const changePercent =
      prevClose !== null && prevClose !== 0 && change !== null
        ? (change / prevClose) * 100
        : q.changePercent;
    quoteCache.set(symbol, {
      data: {
        quote: {
          ...q,
          price,
          high: q.high !== null ? Math.max(q.high, price) : price,
          low: q.low !== null ? Math.min(q.low, price) : price,
          change,
          changePercent,
          timestamp: tickTimestampSec * 1000,
          isMarketOpen: true,
        },
        fetchedAt: receivedAt,
      },
      expiresAt: receivedAt + 35_000,
    });
  }
}

export interface SynchronizedTimeframeSnapshot {
  timeframe: Timeframe;
  available: boolean;
  candles: Candle[];
  freshness: FreshnessStatus;
  fetchedAt: number;
  providerTimestamp: number | null;
  errorMessage?: string;
}

/**
 * Captures a single time-synchronized multi-timeframe candle dataset across
 * D1, H4, H1, M30, M15, M5, and M1 from Twelve Data, clamping any future
 * timestamps and synchronizing a verified live tick price across all timeframes.
 */
export async function captureSynchronizedMtfCandles(params: {
  symbol: MarketSymbol;
  primaryTimeframe: Timeframe;
  liveTick?: { price: number; tickTimestampSec: number; receivedAt: number } | null;
}): Promise<{
  snapshotTimestamp: number;
  analyzedPrice: number | null;
  primaryError?: MarketUnavailableError;
  snapshots: Map<Timeframe, SynchronizedTimeframeSnapshot>;
}> {
  const { symbol, primaryTimeframe, liveTick } = params;
  const hierarchyOrder: Timeframe[] = ['D1', 'H4', 'H1', 'M30', 'M15', 'M5', 'M1'];
  const remaining = hierarchyOrder.filter((tf) => tf !== primaryTimeframe);

  // Fetch primary timeframe first; refresh if not backed by recent live streaming
  const primaryCached = candlesCache.get(`${symbol}:${primaryTimeframe}`);
  const primaryAgeMs = primaryCached ? Date.now() - primaryCached.data.fetchedAt : Infinity;
  const shouldRefreshPrimary = !primaryCached || (!liveTick && primaryAgeMs > 20_000);
  const primaryRes = await fetchMarketCandles(symbol, primaryTimeframe, shouldRefreshPrimary);

  const rawByTf = new Map<
    Timeframe,
    Awaited<ReturnType<typeof fetchMarketCandles>>
  >();
  rawByTf.set(primaryTimeframe, primaryRes);

  if (!primaryRes.ok) {
    return {
      snapshotTimestamp: Date.now(),
      analyzedPrice: null,
      primaryError: primaryRes.error,
      snapshots: new Map(),
    };
  }

  // Fetch remaining 6 timeframes in two clean batches of 3 to balance latency and burst safety
  const batch1 = remaining.slice(0, 3);
  const batch2 = remaining.slice(3);

  const resBatch1 = await Promise.all(
    batch1.map(async (tf) => ({ tf, res: await fetchMarketCandles(symbol, tf, false) })),
  );
  for (const item of resBatch1) {
    rawByTf.set(item.tf, item.res);
  }

  const resBatch2 = await Promise.all(
    batch2.map(async (tf) => ({ tf, res: await fetchMarketCandles(symbol, tf, false) })),
  );
  for (const item of resBatch2) {
    rawByTf.set(item.tf, item.res);
  }

  const snapshotTimestamp = Date.now();
  const snapshotSec = Math.floor(snapshotTimestamp / 1000);

  // Determine single authoritative live price across all timeframes at snapshotTimestamp
  const validLiveTick =
    liveTick &&
    Number.isFinite(liveTick.price) &&
    liveTick.price > 0 &&
    snapshotTimestamp - liveTick.receivedAt <= 60_000
      ? liveTick
      : null;

  const primaryCandlesInitial = primaryRes.candles.filter((c) => c.time <= snapshotSec);
  const fallbackPrimaryPrice =
    primaryCandlesInitial.length > 0
      ? primaryCandlesInitial[primaryCandlesInitial.length - 1].close
      : null;

  const analyzedPrice = validLiveTick ? validLiveTick.price : fallbackPrimaryPrice;
  const syncTickSec = validLiveTick
    ? Math.min(snapshotSec, validLiveTick.tickTimestampSec)
    : snapshotSec;

  const snapshots = new Map<Timeframe, SynchronizedTimeframeSnapshot>();

  for (const tf of hierarchyOrder) {
    const res = rawByTf.get(tf);
    if (!res || !res.ok || res.candles.length === 0) {
      snapshots.set(tf, {
        timeframe: tf,
        available: false,
        candles: [],
        freshness: 'UNAVAILABLE',
        fetchedAt: snapshotTimestamp,
        providerTimestamp: null,
        errorMessage:
          res && !res.ok
            ? res.error.message
            : `No verified OHLC candles available for ${tf}.`,
      });
      continue;
    }

    const tfSec = getTimeframeSeconds(tf);
    const maxAllowedBucket = Math.floor(snapshotSec / tfSec) * tfSec;
    // Strip any future candles beyond the snapshot's active bucket
    const clonedCandles = res.candles
      .filter((c) => c.time <= maxAllowedBucket)
      .map((c) => ({ ...c }));

    if (clonedCandles.length === 0) {
      snapshots.set(tf, {
        timeframe: tf,
        available: false,
        candles: [],
        freshness: 'UNAVAILABLE',
        fetchedAt: res.fetchedAt,
        providerTimestamp: null,
        errorMessage: `All ${tf} bars were ahead of snapshot timestamp.`,
      });
      continue;
    }

    // If a verified real-time live tick exists, synchronize it onto active forming buckets
    // across all timeframes so every TF sees the exact same analyzed price without altering closed bars
    let effectiveFetchedAt = res.fetchedAt;
    let effectiveProviderTs = clonedCandles[clonedCandles.length - 1].time * 1000;
    if (validLiveTick) {
      const bucket = mergeTickIntoCandles(
        clonedCandles,
        tf,
        validLiveTick.price,
        syncTickSec,
      );
      if (bucket !== null) {
        effectiveFetchedAt = Math.max(effectiveFetchedAt, validLiveTick.receivedAt);
        effectiveProviderTs = bucket * 1000;
      }
    }

    const freshness = computeFreshness(effectiveFetchedAt, effectiveProviderTs, true, tf);
    snapshots.set(tf, {
      timeframe: tf,
      available: true,
      candles: clonedCandles,
      freshness,
      fetchedAt: effectiveFetchedAt,
      providerTimestamp: effectiveProviderTs,
    });
  }

  return {
    snapshotTimestamp,
    analyzedPrice,
    snapshots,
  };
}
