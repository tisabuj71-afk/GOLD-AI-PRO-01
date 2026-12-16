import type {
  AiSignalResult,
  Candle,
  JournalCurrentStatus,
  JournalEvent,
  JournalFilters,
  JournalLevelStatus,
  JournalOriginalStatus,
  JournalRecord,
  JournalStatsSummary,
  JournalSymbolStats,
  MarketSymbol,
  Timeframe,
} from '../shared/types';
import { MARKET_META_MAP, MARKETS_LIST } from './constants';
import { getTimezoneParts } from './timezones';

export const JOURNAL_TIMEZONE = 'Asia/Riyadh';

export const DEFAULT_JOURNAL_FILTERS: JournalFilters = {
  startDate: '',
  endDate: '',
  symbol: 'ALL',
  direction: 'ALL',
  timeframe: 'ALL',
  tp1Hit: false,
  tp2Hit: false,
  tp3Hit: false,
  slHit: false,
  pending: false,
  completed: false,
  hypothetical: false,
};

export const WIN_RATE_METHODOLOGY =
  'Confirmed BUY and SELL analyses only (WAIT and Hypothetical records are excluded). A trade counts as resolved once TP1 or SL is verified hit (Pending Entry and Ambiguous records are excluded from the denominator). Setups that hit TP1 (or TP2) first and later hit SL preserve both events and count as partial TP1 wins; clean TP-only wins vs TP-then-SL are both reported transparently.';

export function sanitizeAnalysisId(rawId: string | undefined, fallbackUtcMs: number): string {
  const cleaned = (rawId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 120);
  if (cleaned.length >= 4) {
    return cleaned;
  }
  const suffix = Math.random().toString(36).slice(2, 8);
  return `jrn-${fallbackUtcMs}-${suffix}`;
}

export function formatRiyadhDateAndTime(utcMs: number): {
  riyadhDate: string;
  riyadhTime: string;
} {
  const p = getTimezoneParts(utcMs, JOURNAL_TIMEZONE);
  const yyyy = String(p.year).padStart(4, '0');
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  const hh = String(p.hour).padStart(2, '0');
  const mi = String(p.minute).padStart(2, '0');
  const ss = String(p.second).padStart(2, '0');
  return {
    riyadhDate: `${yyyy}-${mm}-${dd}`,
    riyadhTime: `${hh}:${mi}:${ss}`,
  };
}

function hasValidDirectionalGeometry(
  direction: 'BUY' | 'SELL',
  entry: number | null,
  stopLoss: number | null,
  tp1: number | null,
  tp2: number | null,
  tp3: number | null,
): boolean {
  if (
    entry === null ||
    stopLoss === null ||
    tp1 === null ||
    tp2 === null ||
    tp3 === null ||
    !Number.isFinite(entry) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(tp1) ||
    !Number.isFinite(tp2) ||
    !Number.isFinite(tp3) ||
    entry <= 0 ||
    stopLoss <= 0
  ) {
    return false;
  }
  if (direction === 'BUY') {
    return stopLoss < entry && entry < tp1 && tp1 <= tp2 && tp2 <= tp3;
  }
  return stopLoss > entry && entry > tp1 && tp1 >= tp2 && tp2 >= tp3;
}

function extractAnalysisReasons(signal: AiSignalResult): string[] {
  const out: string[] = [];
  const pushUnique = (text?: string | null) => {
    const clean = (text ?? '').trim().slice(0, 280);
    if (!clean) return;
    if (!out.includes(clean) && out.length < 12) {
      out.push(clean);
    }
  };

  if (signal.marketStructure) pushUnique(`Structure: ${signal.marketStructure}`);
  if (signal.waitReasons) {
    for (const r of signal.waitReasons) pushUnique(r);
  }
  const activeScenario =
    signal.signal === 'BUY'
      ? signal.buyScenario
      : signal.signal === 'SELL'
        ? signal.sellScenario
        : signal.hypotheticalDirection === 'BUY'
          ? signal.buyScenario
          : signal.hypotheticalDirection === 'SELL'
            ? signal.sellScenario
            : undefined;
  if (activeScenario?.supportingFactors) {
    for (const f of activeScenario.supportingFactors) pushUnique(f);
  }
  if (signal.conflictExplanation) pushUnique(signal.conflictExplanation);
  if (signal.explanation) pushUnique(signal.explanation);
  return out;
}

function isPriceInsideEntryCondition(params: {
  direction: 'BUY' | 'SELL';
  price: number;
  marketPriceAtAnalysis: number;
  entryPrice: number;
  entryLow: number;
  entryHigh: number;
  tolerance: number;
}): boolean {
  const { direction, price, marketPriceAtAnalysis, entryPrice, entryLow, entryHigh, tolerance } =
    params;
  const low = Math.min(entryLow, entryPrice) - tolerance;
  const high = Math.max(entryHigh, entryPrice) + tolerance;
  if (price >= low && price <= high) {
    return true;
  }
  if (direction === 'BUY') {
    // Pullback limit above? If analysis started above zone, reaching <= high triggers entry.
    // If analysis started below zone, reaching >= low triggers entry.
    if (marketPriceAtAnalysis > high) return price <= high;
    if (marketPriceAtAnalysis < low) return price >= low;
  } else {
    if (marketPriceAtAnalysis < low) return price >= low;
    if (marketPriceAtAnalysis > high) return price <= high;
  }
  return false;
}

function finiteNumberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function createJournalRecordFromAnalysis(
  signal: AiSignalResult,
  ownerUid = '',
): JournalRecord {
  const rawTs = signal.snapshotTimestamp ?? signal.generatedAt ?? Date.now();
  const analyzedAtUtcMs =
    typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0
      ? Math.round(rawTs)
      : Date.now();
  const analyzedAtIsoUtc = new Date(analyzedAtUtcMs).toISOString();
  const { riyadhDate, riyadhTime } = formatRiyadhDateAndTime(analyzedAtUtcMs);
  const analysisId = sanitizeAnalysisId(signal.id, analyzedAtUtcMs);
  const rawSpot = Number(signal.analyzedPrice ?? signal.currentPrice);
  const marketPriceAtAnalysis =
    Number.isFinite(rawSpot) && rawSpot > 0
      ? rawSpot
      : Number.isFinite(Number(signal.currentPrice)) && Number(signal.currentPrice) > 0
        ? Number(signal.currentPrice)
        : 1;
  const effectiveDir: 'BUY' | 'SELL' | null =
    signal.signal === 'BUY' || signal.signal === 'SELL'
      ? signal.signal
      : signal.setupAvailable && signal.hypotheticalDirection
        ? signal.hypotheticalDirection
        : null;

  const hasValidLevels = Boolean(
    effectiveDir &&
      signal.setupAvailable !== false &&
      signal.dataStatus !== 'STALE' &&
      signal.dataStatus !== 'UNAVAILABLE' &&
      hasValidDirectionalGeometry(
        effectiveDir,
        signal.entryZone?.optimal ?? null,
        signal.stopLoss ?? null,
        signal.takeProfits?.tp1 ?? null,
        signal.takeProfits?.tp2 ?? null,
        signal.takeProfits?.tp3 ?? null,
      ),
  );

  const isWait = signal.signal === 'WAIT';
  const originalStatus: JournalOriginalStatus = isWait
    ? hasValidLevels
      ? 'WAIT_HYPOTHETICAL'
      : 'WAIT_NO_SETUP'
    : signal.signal === 'BUY'
      ? 'BUY_CONFIRMED'
      : 'SELL_CONFIRMED';

  const entryPrice = hasValidLevels ? finiteOrNull(signal.entryZone?.optimal) : null;
  const entryZoneLow =
    hasValidLevels &&
    Number.isFinite(signal.entryZone?.low) &&
    Number.isFinite(signal.entryZone?.high)
      ? Math.min(signal.entryZone.low, signal.entryZone.high)
      : null;
  const entryZoneHigh =
    hasValidLevels &&
    Number.isFinite(signal.entryZone?.low) &&
    Number.isFinite(signal.entryZone?.high)
      ? Math.max(signal.entryZone.low, signal.entryZone.high)
      : null;
  const stopLoss = hasValidLevels ? finiteOrNull(signal.stopLoss) : null;
  const tp1 = hasValidLevels ? finiteOrNull(signal.takeProfits?.tp1) : null;
  const tp2 = hasValidLevels ? finiteOrNull(signal.takeProfits?.tp2) : null;
  const tp3 = hasValidLevels ? finiteOrNull(signal.takeProfits?.tp3) : null;

  const decimals = MARKET_META_MAP[signal.symbol]?.decimals ?? 2;
  const tolerance = Math.pow(10, -decimals) * 0.5;
  const immediateEntry = Boolean(
    hasValidLevels &&
      entryPrice !== null &&
      entryZoneLow !== null &&
      entryZoneHigh !== null &&
      marketPriceAtAnalysis >= entryZoneLow - tolerance &&
      marketPriceAtAnalysis <= entryZoneHigh + tolerance,
  );

  const events: JournalEvent[] = [
    {
      id: `evt-create-${analyzedAtUtcMs}`,
      type: 'ANALYSIS_CREATED',
      timestampUtcMs: analyzedAtUtcMs,
      price: marketPriceAtAnalysis,
      source: 'ANALYSIS',
      detail: isWait
        ? hasValidLevels
          ? `WAIT recorded (${signal.hypotheticalDirection} hypothetical levels logged; not an active trade)`
          : 'WAIT recorded with no actionable setup levels'
        : `${signal.signal} analysis logged at ${marketPriceAtAnalysis}`,
    },
  ];

  let entryStatus: JournalLevelStatus = 'NOT_REACHED';
  let entryTriggeredAtMs: number | null = null;
  let entryTriggerPrice: number | null = null;
  let slStatus: JournalLevelStatus = 'NOT_REACHED';
  let tp1Status: JournalLevelStatus = 'NOT_REACHED';
  let tp2Status: JournalLevelStatus = 'NOT_REACHED';
  let tp3Status: JournalLevelStatus = 'NOT_REACHED';
  let currentStatus: JournalCurrentStatus = 'NO_LEVELS';
  let completed = false;

  if (hasValidLevels) {
    slStatus = 'PENDING';
    tp1Status = 'PENDING';
    tp2Status = 'PENDING';
    tp3Status = 'PENDING';
    if (immediateEntry) {
      entryStatus = 'HIT';
      entryTriggeredAtMs = analyzedAtUtcMs;
      entryTriggerPrice = marketPriceAtAnalysis;
      currentStatus = isWait ? 'HYPOTHETICAL_WAIT' : 'ACTIVE_MONITORING';
      events.push({
        id: `evt-entry-${analyzedAtUtcMs}`,
        type: 'ENTRY_TRIGGERED',
        timestampUtcMs: analyzedAtUtcMs,
        price: marketPriceAtAnalysis,
        source: 'ANALYSIS',
        detail: `${isWait ? 'Hypothetical ' : ''}Entry triggered at analysis spot (${marketPriceAtAnalysis})`,
      });
    } else {
      entryStatus = 'PENDING';
      currentStatus = isWait ? 'HYPOTHETICAL_WAIT' : 'PENDING_ENTRY';
    }
  } else {
    currentStatus = isWait ? 'NO_LEVELS' : 'INVALIDATED';
    completed = true;
  }

  const rawConfidence = finiteNumberOr(signal.confidence, 0);

  return {
    analysisId,
    ownerUid,
    symbol: signal.symbol,
    direction: signal.signal,
    isHypothetical: isWait,
    hypotheticalDirection:
      isWait && hasValidLevels && (signal.hypotheticalDirection === 'BUY' || signal.hypotheticalDirection === 'SELL')
        ? signal.hypotheticalDirection
        : null,
    timeframe: signal.timeframe,
    analyzedAtUtcMs,
    analyzedAtIsoUtc,
    timezone: JOURNAL_TIMEZONE,
    riyadhDate,
    riyadhTime,
    marketPriceAtAnalysis,
    entryPrice,
    entryZoneLow,
    entryZoneHigh,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward: (typeof signal.riskReward === 'string' && signal.riskReward.trim()
      ? signal.riskReward.trim()
      : typeof signal.riskRewardTp2 === 'string' && signal.riskRewardTp2.trim()
        ? signal.riskRewardTp2.trim()
        : '—'
    ).slice(0, 32),
    riskRewardTp1:
      typeof signal.riskRewardTp1 === 'string' ? signal.riskRewardTp1.slice(0, 32) : null,
    riskRewardTp2:
      typeof signal.riskRewardTp2 === 'string' ? signal.riskRewardTp2.slice(0, 32) : null,
    riskRewardTp3:
      typeof signal.riskRewardTp3 === 'string' ? signal.riskRewardTp3.slice(0, 32) : null,
    setupQuality: Math.max(0, Math.min(100, Math.round(rawConfidence))),
    buyScore: finiteOrNull(signal.buyScore),
    sellScore: finiteOrNull(signal.sellScore),
    reasons: extractAnalysisReasons(signal),
    explanation: (signal.explanation ?? '').slice(0, 1500),
    marketStructure: (signal.marketStructure ?? '').slice(0, 380),
    dataProvider: (signal.dataProvider ?? 'Twelve Data').slice(0, 64),
    snapshotId: (signal.snapshotId ?? analysisId).slice(0, 128),
    originalStatus,
    anchoredCandleTimeSec: finiteOrNull(signal.anchoredCandle?.time),
    entryStatus,
    entryTriggeredAtMs,
    entryTriggerPrice,
    slStatus,
    slHitAtMs: null,
    slHitPrice: null,
    tp1Status,
    tp1HitAtMs: null,
    tp1HitPrice: null,
    tp2Status,
    tp2HitAtMs: null,
    tp2HitPrice: null,
    tp3Status,
    tp3HitAtMs: null,
    tp3HitPrice: null,
    currentStatus,
    ambiguousReason: null,
    completed,
    events,
    lastMonitoredAtMs: analyzedAtUtcMs,
    lastEvaluatedCandleTimeSec: null,
    lastEvaluatedTickTimeSec: null,
  };
}

function deriveActiveStatus(rec: JournalRecord): JournalCurrentStatus {
  if (rec.isHypothetical) {
    if (rec.entryPrice === null) return 'NO_LEVELS';
    return 'HYPOTHETICAL_WAIT';
  }
  if (rec.ambiguousReason) return 'AMBIGUOUS';
  if (rec.entryStatus === 'INVALIDATED') return 'INVALIDATED';
  if (rec.entryStatus === 'PENDING') return 'PENDING_ENTRY';
  if (rec.slStatus === 'HIT') {
    if (rec.tp2Status === 'HIT') return 'TP2_THEN_SL';
    if (rec.tp1Status === 'HIT') return 'TP1_THEN_SL';
    return 'SL_HIT';
  }
  if (rec.tp3Status === 'HIT') return 'TP3_HIT';
  if (rec.tp2Status === 'HIT') return 'TP2_HIT';
  if (rec.tp1Status === 'HIT') return 'TP1_HIT';
  return 'ACTIVE_MONITORING';
}

function appendBoundedEvent(
  events: JournalEvent[],
  event: JournalEvent,
): JournalEvent[] {
  if (events.some((e) => e.id === event.id)) return events;
  if (events.length >= 25) {
    return [...events.slice(0, 24), event];
  }
  return [...events, event];
}

export function evaluateJournalRecordOnTick(
  record: JournalRecord,
  tick: {
    price: number;
    timestampUtcMs: number;
    tickTimeSec: number;
  },
): JournalRecord {
  const { price, timestampUtcMs, tickTimeSec } = tick;
  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(timestampUtcMs) ||
    !Number.isFinite(tickTimeSec)
  ) {
    return record;
  }
  if (record.completed) return record;
  if (timestampUtcMs < record.analyzedAtUtcMs) return record;
  if (
    record.lastEvaluatedTickTimeSec !== null &&
    tickTimeSec < record.lastEvaluatedTickTimeSec
  ) {
    return record;
  }

  const effectiveDir =
    record.direction === 'WAIT' ? record.hypotheticalDirection : record.direction;
  if (
    !effectiveDir ||
    record.entryPrice === null ||
    record.stopLoss === null ||
    record.tp1 === null ||
    record.tp2 === null ||
    record.tp3 === null
  ) {
    return record;
  }

  const decimals = MARKET_META_MAP[record.symbol]?.decimals ?? 2;
  const tolerance = Math.pow(10, -decimals) * 0.5;
  const entryLow = record.entryZoneLow ?? record.entryPrice;
  const entryHigh = record.entryZoneHigh ?? record.entryPrice;
  const isBuy = effectiveDir === 'BUY';

  let next: JournalRecord = {
    ...record,
    events: [...record.events],
    lastMonitoredAtMs: Math.max(record.lastMonitoredAtMs, timestampUtcMs),
    lastEvaluatedTickTimeSec: Math.max(record.lastEvaluatedTickTimeSec ?? 0, tickTimeSec),
  };

  // Step 1: Pending Entry activation or pre-entry invalidation
  if (next.entryStatus === 'PENDING') {
    const invalidatedBeforeEntry = isBuy
      ? price <= next.stopLoss!
      : price >= next.stopLoss!;
    if (invalidatedBeforeEntry) {
      next.entryStatus = 'INVALIDATED';
      next.slStatus = 'NOT_REACHED';
      next.tp1Status = 'NOT_REACHED';
      next.tp2Status = 'NOT_REACHED';
      next.tp3Status = 'NOT_REACHED';
      next.completed = true;
      next.currentStatus = deriveActiveStatus(next);
      next.events = appendBoundedEvent(next.events, {
        id: `evt-inv-${tickTimeSec}`,
        type: 'LEVELS_INVALIDATED',
        timestampUtcMs,
        price,
        source: 'WS_TICK',
        detail: `Stop loss level (${next.stopLoss}) reached at ${price} before entry filled — setup invalidated`,
      });
      return next;
    }

    const reachedEntry = isPriceInsideEntryCondition({
      direction: effectiveDir,
      price,
      marketPriceAtAnalysis: next.marketPriceAtAnalysis,
      entryPrice: next.entryPrice!,
      entryLow,
      entryHigh,
      tolerance,
    });
    if (!reachedEntry) {
      return next;
    }

    next.entryStatus = 'HIT';
    next.entryTriggeredAtMs = timestampUtcMs;
    next.entryTriggerPrice = price;
    next.events = appendBoundedEvent(next.events, {
      id: `evt-entry-${tickTimeSec}`,
      type: 'ENTRY_TRIGGERED',
      timestampUtcMs,
      price,
      source: 'WS_TICK',
      detail: `${next.isHypothetical ? 'Hypothetical ' : ''}Entry reached via live tick at ${price}`,
    });
  }

  if (next.entryStatus !== 'HIT') {
    return next;
  }

  // Step 2: Check SL hit vs monotonic TP hits in real-time tick stream
  const hitSl = isBuy ? price <= next.stopLoss! : price >= next.stopLoss!;
  if (hitSl) {
    next.slStatus = 'HIT';
    next.slHitAtMs = timestampUtcMs;
    next.slHitPrice = price;
    if (next.tp1Status === 'PENDING') next.tp1Status = 'NOT_REACHED';
    if (next.tp2Status === 'PENDING') next.tp2Status = 'NOT_REACHED';
    if (next.tp3Status === 'PENDING') next.tp3Status = 'NOT_REACHED';
    next.completed = true;
    next.currentStatus = deriveActiveStatus(next);
    next.events = appendBoundedEvent(next.events, {
      id: `evt-sl-${tickTimeSec}`,
      type: 'SL_HIT',
      timestampUtcMs,
      price,
      source: 'WS_TICK',
      detail:
        next.tp1Status === 'HIT'
          ? `Stop Loss hit at ${price} after prior TP hits preserved`
          : `Stop Loss hit at ${price}`,
    });
    return next;
  }

  const hitTp1 = isBuy ? price >= next.tp1! : price <= next.tp1!;
  const hitTp2 = isBuy ? price >= next.tp2! : price <= next.tp2!;
  const hitTp3 = isBuy ? price >= next.tp3! : price <= next.tp3!;

  if (hitTp1 && next.tp1Status === 'PENDING') {
    next.tp1Status = 'HIT';
    next.tp1HitAtMs = timestampUtcMs;
    next.tp1HitPrice = price;
    next.events = appendBoundedEvent(next.events, {
      id: `evt-tp1-${tickTimeSec}`,
      type: 'TP1_HIT',
      timestampUtcMs,
      price,
      source: 'WS_TICK',
      detail: `TP1 (${next.tp1}) hit via live tick at ${price}`,
    });
  }

  if (hitTp2 && next.tp2Status === 'PENDING') {
    next.tp2Status = 'HIT';
    next.tp2HitAtMs = timestampUtcMs;
    next.tp2HitPrice = price;
    next.events = appendBoundedEvent(next.events, {
      id: `evt-tp2-${tickTimeSec}`,
      type: 'TP2_HIT',
      timestampUtcMs,
      price,
      source: 'WS_TICK',
      detail: `TP2 (${next.tp2}) hit via live tick at ${price}`,
    });
  }

  if (hitTp3 && next.tp3Status === 'PENDING') {
    next.tp3Status = 'HIT';
    next.tp3HitAtMs = timestampUtcMs;
    next.tp3HitPrice = price;
    if (next.slStatus === 'PENDING') {
      next.slStatus = 'NOT_REACHED';
    }
    next.completed = true;
    next.events = appendBoundedEvent(next.events, {
      id: `evt-tp3-${tickTimeSec}`,
      type: 'TP3_HIT',
      timestampUtcMs,
      price,
      source: 'WS_TICK',
      detail: `TP3 (${next.tp3}) hit via live tick at ${price} — full target reached`,
    });
  }

  next.currentStatus = deriveActiveStatus(next);
  return next;
}

/**
 * Evaluates missed or historical OHLC candles strictly after analysis timestamp.
 * Uses strict same-candle ambiguity detection: if one candle spans BOTH SL and any
 * pending TP (or Entry + SL), marks unresolved levels UNKNOWN and status AMBIGUOUS.
 */
export function evaluateJournalRecordOnCandles(
  record: JournalRecord,
  candles: Candle[],
  options?: {
    candleIntervalSec?: number;
  },
): JournalRecord {
  if (record.completed || !candles || candles.length === 0) return record;
  const effectiveDir =
    record.direction === 'WAIT' ? record.hypotheticalDirection : record.direction;
  if (
    !effectiveDir ||
    record.entryPrice === null ||
    record.stopLoss === null ||
    record.tp1 === null ||
    record.tp2 === null ||
    record.tp3 === null
  ) {
    return record;
  }

  const intervalSec = options?.candleIntervalSec ?? 60;
  const analyzedSec = Math.floor(record.analyzedAtUtcMs / 1000);
  const minBarTimeFromTick =
    record.lastEvaluatedTickTimeSec !== null
      ? Math.floor(record.lastEvaluatedTickTimeSec / intervalSec) * intervalSec + intervalSec
      : 0;
  const minBarTimeFromCandle =
    record.lastEvaluatedCandleTimeSec !== null
      ? record.lastEvaluatedCandleTimeSec + intervalSec
      : 0;

  const causalBars = candles
    .filter(
      (c) =>
        Number.isFinite(c.time) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        c.time > analyzedSec &&
        c.time >= minBarTimeFromTick &&
        c.time >= minBarTimeFromCandle,
    )
    .sort((a, b) => a.time - b.time);

  if (causalBars.length === 0) {
    return record;
  }

  const decimals = MARKET_META_MAP[record.symbol]?.decimals ?? 2;
  const tolerance = Math.pow(10, -decimals) * 0.5;
  const entryLow = record.entryZoneLow ?? record.entryPrice;
  const entryHigh = record.entryZoneHigh ?? record.entryPrice;
  const isBuy = effectiveDir === 'BUY';

  let next: JournalRecord = {
    ...record,
    events: [...record.events],
  };

  for (const bar of causalBars) {
    const barMs = bar.time * 1000;
    next.lastMonitoredAtMs = Math.max(next.lastMonitoredAtMs, barMs);
    next.lastEvaluatedCandleTimeSec = Math.max(
      next.lastEvaluatedCandleTimeSec ?? 0,
      bar.time,
    );

    const barTouchesSl = isBuy
      ? bar.low <= next.stopLoss!
      : bar.high >= next.stopLoss!;
    const barTouchesPendingTp1 =
      next.tp1Status === 'PENDING' &&
      (isBuy ? bar.high >= next.tp1! : bar.low <= next.tp1!);
    const barTouchesPendingTp2 =
      next.tp2Status === 'PENDING' &&
      (isBuy ? bar.high >= next.tp2! : bar.low <= next.tp2!);
    const barTouchesPendingTp3 =
      next.tp3Status === 'PENDING' &&
      (isBuy ? bar.high >= next.tp3! : bar.low <= next.tp3!);
    const barTouchesAnyPendingTp =
      barTouchesPendingTp1 || barTouchesPendingTp2 || barTouchesPendingTp3;

    if (next.entryStatus === 'PENDING') {
      const touchedZone =
        bar.low <= entryHigh + tolerance && bar.high >= entryLow - tolerance;
      const gappedAcrossBuyEntry =
        isBuy &&
        next.marketPriceAtAnalysis > entryHigh + tolerance &&
        bar.low <= entryHigh + tolerance;
      const gappedAcrossSellEntry =
        !isBuy &&
        next.marketPriceAtAnalysis < entryLow - tolerance &&
        bar.high >= entryLow - tolerance;
      const barTouchesEntry =
        touchedZone || gappedAcrossBuyEntry || gappedAcrossSellEntry;

      // Single bar touched both Entry and SL (sequence within candle cannot be verified)
      if (barTouchesEntry && barTouchesSl) {
        next.entryStatus = 'UNKNOWN';
        next.slStatus = 'UNKNOWN';
        if (next.tp1Status === 'PENDING') next.tp1Status = 'UNKNOWN';
        if (next.tp2Status === 'PENDING') next.tp2Status = 'UNKNOWN';
        if (next.tp3Status === 'PENDING') next.tp3Status = 'UNKNOWN';
        next.ambiguousReason =
          'Single OHLC candle spanned both Entry and Stop Loss without intra-candle tick sequence.';
        next.completed = true;
        next.currentStatus = next.isHypothetical ? 'HYPOTHETICAL_WAIT' : 'AMBIGUOUS';
        next.events = appendBoundedEvent(next.events, {
          id: `evt-amb-${bar.time}`,
          type: 'AMBIGUOUS_CANDLE',
          timestampUtcMs: barMs,
          price: bar.close,
          source: 'OHLC_CANDLE',
          detail: next.ambiguousReason,
        });
        break;
      }

      if (barTouchesSl && !barTouchesEntry) {
        next.entryStatus = 'INVALIDATED';
        next.slStatus = 'NOT_REACHED';
        next.tp1Status = 'NOT_REACHED';
        next.tp2Status = 'NOT_REACHED';
        next.tp3Status = 'NOT_REACHED';
        next.completed = true;
        next.currentStatus = deriveActiveStatus(next);
        next.events = appendBoundedEvent(next.events, {
          id: `evt-inv-${bar.time}`,
          type: 'LEVELS_INVALIDATED',
          timestampUtcMs: barMs,
          price: next.stopLoss,
          source: 'OHLC_CANDLE',
          detail: `Candle crossed Stop Loss (${next.stopLoss}) before entry zone filled`,
        });
        break;
      }

      if (!barTouchesEntry) {
        continue;
      }

      next.entryStatus = 'HIT';
      next.entryTriggeredAtMs = barMs;
      next.entryTriggerPrice = next.entryPrice;
      next.events = appendBoundedEvent(next.events, {
        id: `evt-entry-${bar.time}`,
        type: 'ENTRY_TRIGGERED',
        timestampUtcMs: barMs,
        price: next.entryPrice,
        source: 'OHLC_CANDLE',
        detail: `${next.isHypothetical ? 'Hypothetical ' : ''}Entry filled within verified OHLC candle`,
      });
    }

    // Entry is HIT: Check ambiguous same-candle SL + pending TP touch first!
    if (barTouchesSl && barTouchesAnyPendingTp) {
      next.slStatus = 'UNKNOWN';
      if (next.tp1Status === 'PENDING') next.tp1Status = 'UNKNOWN';
      if (next.tp2Status === 'PENDING') next.tp2Status = 'UNKNOWN';
      if (next.tp3Status === 'PENDING') next.tp3Status = 'UNKNOWN';
      next.ambiguousReason =
        'Single OHLC candle touched both Stop Loss and Take Profit without verified intra-candle tick sequence.';
      next.completed = true;
      next.currentStatus = next.isHypothetical ? 'HYPOTHETICAL_WAIT' : 'AMBIGUOUS';
      next.events = appendBoundedEvent(next.events, {
        id: `evt-amb-${bar.time}`,
        type: 'AMBIGUOUS_CANDLE',
        timestampUtcMs: barMs,
        price: bar.close,
        source: 'OHLC_CANDLE',
        detail: next.ambiguousReason,
      });
      break;
    }

    if (barTouchesSl) {
      next.slStatus = 'HIT';
      next.slHitAtMs = barMs;
      next.slHitPrice = next.stopLoss;
      if (next.tp1Status === 'PENDING') next.tp1Status = 'NOT_REACHED';
      if (next.tp2Status === 'PENDING') next.tp2Status = 'NOT_REACHED';
      if (next.tp3Status === 'PENDING') next.tp3Status = 'NOT_REACHED';
      next.completed = true;
      next.currentStatus = deriveActiveStatus(next);
      next.events = appendBoundedEvent(next.events, {
        id: `evt-sl-${bar.time}`,
        type: 'SL_HIT',
        timestampUtcMs: barMs,
        price: next.stopLoss,
        source: 'OHLC_CANDLE',
        detail:
          next.tp1Status === 'HIT'
            ? `Stop Loss (${next.stopLoss}) hit after prior TP hits preserved`
            : `Stop Loss (${next.stopLoss}) hit in verified OHLC candle`,
      });
      break;
    }

    if (barTouchesPendingTp1) {
      next.tp1Status = 'HIT';
      next.tp1HitAtMs = barMs;
      next.tp1HitPrice = next.tp1;
      next.events = appendBoundedEvent(next.events, {
        id: `evt-tp1-${bar.time}`,
        type: 'TP1_HIT',
        timestampUtcMs: barMs,
        price: next.tp1,
        source: 'OHLC_CANDLE',
        detail: `TP1 (${next.tp1}) reached in verified OHLC candle`,
      });
    }

    if (barTouchesPendingTp2) {
      next.tp2Status = 'HIT';
      next.tp2HitAtMs = barMs;
      next.tp2HitPrice = next.tp2;
      next.events = appendBoundedEvent(next.events, {
        id: `evt-tp2-${bar.time}`,
        type: 'TP2_HIT',
        timestampUtcMs: barMs,
        price: next.tp2,
        source: 'OHLC_CANDLE',
        detail: `TP2 (${next.tp2}) reached in verified OHLC candle`,
      });
    }

    if (barTouchesPendingTp3) {
      next.tp3Status = 'HIT';
      next.tp3HitAtMs = barMs;
      next.tp3HitPrice = next.tp3;
      if (next.slStatus === 'PENDING') {
        next.slStatus = 'NOT_REACHED';
      }
      next.completed = true;
      next.events = appendBoundedEvent(next.events, {
        id: `evt-tp3-${bar.time}`,
        type: 'TP3_HIT',
        timestampUtcMs: barMs,
        price: next.tp3,
        source: 'OHLC_CANDLE',
        detail: `TP3 (${next.tp3}) reached in verified OHLC candle — full target achieved`,
      });
      next.currentStatus = deriveActiveStatus(next);
      break;
    }

    next.currentStatus = deriveActiveStatus(next);
  }

  return next;
}

function maxNullableWatermark(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/**
 * Monotonically merges `candidate` progress onto an authoritative `base` record.
 * Never regresses a completed record, never overwrites already-HIT timestamps/prices,
 * and never shrinks the event timeline.
 */
export function mergeJournalRecordProgress(
  base: JournalRecord,
  candidate: JournalRecord,
): JournalRecord {
  if (base.analysisId !== candidate.analysisId) return base;
  if (base.completed) return base;

  const next: JournalRecord = {
    ...base,
    events: [...base.events],
    lastMonitoredAtMs: Math.max(base.lastMonitoredAtMs, candidate.lastMonitoredAtMs),
    lastEvaluatedCandleTimeSec: maxNullableWatermark(
      base.lastEvaluatedCandleTimeSec,
      candidate.lastEvaluatedCandleTimeSec,
    ),
    lastEvaluatedTickTimeSec: maxNullableWatermark(
      base.lastEvaluatedTickTimeSec,
      candidate.lastEvaluatedTickTimeSec,
    ),
  };

  if (base.entryStatus !== 'HIT' && candidate.entryStatus !== 'PENDING') {
    next.entryStatus = candidate.entryStatus;
    if (candidate.entryStatus === 'HIT') {
      next.entryTriggeredAtMs = candidate.entryTriggeredAtMs;
      next.entryTriggerPrice = candidate.entryTriggerPrice;
    }
  }

  if (base.slStatus !== 'HIT' && candidate.slStatus !== 'PENDING') {
    next.slStatus = candidate.slStatus;
    if (candidate.slStatus === 'HIT') {
      next.slHitAtMs = candidate.slHitAtMs;
      next.slHitPrice = candidate.slHitPrice;
    }
  }

  if (base.tp1Status !== 'HIT' && candidate.tp1Status !== 'PENDING') {
    next.tp1Status = candidate.tp1Status;
    if (candidate.tp1Status === 'HIT') {
      next.tp1HitAtMs = candidate.tp1HitAtMs;
      next.tp1HitPrice = candidate.tp1HitPrice;
    }
  }

  if (base.tp2Status !== 'HIT' && candidate.tp2Status !== 'PENDING') {
    next.tp2Status = candidate.tp2Status;
    if (candidate.tp2Status === 'HIT') {
      next.tp2HitAtMs = candidate.tp2HitAtMs;
      next.tp2HitPrice = candidate.tp2HitPrice;
    }
  }

  if (base.tp3Status !== 'HIT' && candidate.tp3Status !== 'PENDING') {
    next.tp3Status = candidate.tp3Status;
    if (candidate.tp3Status === 'HIT') {
      next.tp3HitAtMs = candidate.tp3HitAtMs;
      next.tp3HitPrice = candidate.tp3HitPrice;
    }
  }

  next.ambiguousReason = base.ambiguousReason ?? candidate.ambiguousReason;
  next.completed = Boolean(
    base.completed ||
      candidate.completed ||
      next.entryStatus === 'INVALIDATED' ||
      next.entryStatus === 'UNKNOWN' ||
      next.slStatus === 'HIT' ||
      next.slStatus === 'UNKNOWN' ||
      next.tp3Status === 'HIT',
  );

  if (next.entryStatus === 'INVALIDATED') {
    if (next.slStatus === 'PENDING') next.slStatus = 'NOT_REACHED';
    if (next.tp1Status === 'PENDING') next.tp1Status = 'NOT_REACHED';
    if (next.tp2Status === 'PENDING') next.tp2Status = 'NOT_REACHED';
    if (next.tp3Status === 'PENDING') next.tp3Status = 'NOT_REACHED';
  } else if (next.slStatus === 'HIT') {
    if (next.tp1Status === 'PENDING') next.tp1Status = 'NOT_REACHED';
    if (next.tp2Status === 'PENDING') next.tp2Status = 'NOT_REACHED';
    if (next.tp3Status === 'PENDING') next.tp3Status = 'NOT_REACHED';
  } else if (next.tp3Status === 'HIT') {
    if (next.slStatus === 'PENDING') next.slStatus = 'NOT_REACHED';
  }

  for (const evt of candidate.events) {
    if (next.events.length >= 25) break;
    if (evt.type === 'ENTRY_TRIGGERED' && base.entryStatus === 'HIT') continue;
    if (evt.type === 'SL_HIT' && base.slStatus === 'HIT') continue;
    if (evt.type === 'TP1_HIT' && base.tp1Status === 'HIT') continue;
    if (evt.type === 'TP2_HIT' && base.tp2Status === 'HIT') continue;
    if (evt.type === 'TP3_HIT' && base.tp3Status === 'HIT') continue;
    next.events = appendBoundedEvent(next.events, evt);
  }

  next.currentStatus = deriveActiveStatus(next);
  return next;
}

export function computeJournalStats(records: JournalRecord[]): JournalStatsSummary {
  const confirmed = records.filter((r) => !r.isHypothetical && r.direction !== 'WAIT');
  const buySignals = confirmed.filter((r) => r.direction === 'BUY');
  const sellSignals = confirmed.filter((r) => r.direction === 'SELL');
  const waitAnalyses = records.filter((r) => r.isHypothetical || r.direction === 'WAIT');

  const tp1Hits = confirmed.filter((r) => r.tp1Status === 'HIT').length;
  const tp2Hits = confirmed.filter((r) => r.tp2Status === 'HIT').length;
  const tp3Hits = confirmed.filter((r) => r.tp3Status === 'HIT').length;
  const slHits = confirmed.filter((r) => r.slStatus === 'HIT').length;
  const pendingEntries = confirmed.filter(
    (r) => !r.completed && r.entryStatus === 'PENDING',
  ).length;
  const completedSetups = confirmed.filter((r) => r.completed).length;

  const ambiguousCount = confirmed.filter(
    (r) =>
      r.currentStatus === 'AMBIGUOUS' ||
      r.slStatus === 'UNKNOWN' ||
      r.tp1Status === 'UNKNOWN',
  ).length;

  const resolvedSetups = confirmed.filter(
    (r) =>
      r.currentStatus !== 'AMBIGUOUS' &&
      (r.tp1Status === 'HIT' || r.slStatus === 'HIT'),
  );
  const wins = resolvedSetups.filter((r) => r.tp1Status === 'HIT').length;
  const partialTpThenSlCount = resolvedSetups.filter(
    (r) => r.tp1Status === 'HIT' && r.slStatus === 'HIT',
  ).length;
  const cleanWins = wins - partialTpThenSlCount;
  const winRate =
    resolvedSetups.length > 0
      ? Math.round((wins / resolvedSetups.length) * 1000) / 10
      : null;

  return {
    totalAnalyses: records.length,
    totalBuySignals: buySignals.length,
    totalSellSignals: sellSignals.length,
    totalWaitAnalyses: waitAnalyses.length,
    tp1Hits,
    tp2Hits,
    tp3Hits,
    slHits,
    pendingEntries,
    completedSetups,
    resolvedTrades: resolvedSetups.length,
    wins,
    cleanWins,
    partialTpThenSlCount,
    ambiguousCount,
    winRate,
    winRateMethodology: WIN_RATE_METHODOLOGY,
  };
}

export function computeSymbolStats(records: JournalRecord[]): JournalSymbolStats[] {
  const defaultSymbols = MARKETS_LIST.map((m) => m.symbol as string);
  const extraSymbols = records
    .map((r) => r.symbol as string)
    .filter((sym) => !defaultSymbols.includes(sym));
  const orderedSymbols = Array.from(new Set([...defaultSymbols, ...extraSymbols]));

  return orderedSymbols.map((sym) => {
    const forSym = records.filter((r) => r.symbol === sym);
    const confirmed = forSym.filter((r) => !r.isHypothetical && r.direction !== 'WAIT');
    const resolved = confirmed.filter(
      (r) =>
        r.currentStatus !== 'AMBIGUOUS' &&
        (r.tp1Status === 'HIT' || r.slStatus === 'HIT'),
    );
    const wins = resolved.filter((r) => r.tp1Status === 'HIT').length;

    return {
      symbol: sym,
      totalAnalyses: forSym.length,
      buyCount: confirmed.filter((r) => r.direction === 'BUY').length,
      sellCount: confirmed.filter((r) => r.direction === 'SELL').length,
      waitCount: forSym.filter((r) => r.isHypothetical || r.direction === 'WAIT').length,
      tp1Hits: confirmed.filter((r) => r.tp1Status === 'HIT').length,
      tp2Hits: confirmed.filter((r) => r.tp2Status === 'HIT').length,
      tp3Hits: confirmed.filter((r) => r.tp3Status === 'HIT').length,
      slHits: confirmed.filter((r) => r.slStatus === 'HIT').length,
      pendingCount: confirmed.filter((r) => !r.completed && r.entryStatus === 'PENDING').length,
      completedCount: confirmed.filter((r) => r.completed).length,
      winRate:
        resolved.length > 0 ? Math.round((wins / resolved.length) * 1000) / 10 : null,
    };
  });
}

export function filterJournalRecords(
  records: JournalRecord[],
  filters: JournalFilters,
): JournalRecord[] {
  return records.filter((rec) => {
    if (filters.startDate && rec.riyadhDate < filters.startDate) return false;
    if (filters.endDate && rec.riyadhDate > filters.endDate) return false;
    if (filters.symbol !== 'ALL' && rec.symbol !== filters.symbol) return false;
    if (filters.direction !== 'ALL' && rec.direction !== filters.direction) return false;
    if (filters.timeframe !== 'ALL' && rec.timeframe !== filters.timeframe) return false;

    if (filters.tp1Hit && rec.tp1Status !== 'HIT') return false;
    if (filters.tp2Hit && rec.tp2Status !== 'HIT') return false;
    if (filters.tp3Hit && rec.tp3Status !== 'HIT') return false;
    if (filters.slHit && rec.slStatus !== 'HIT') return false;
    if (filters.pending && (rec.completed || rec.entryStatus !== 'PENDING')) return false;
    if (filters.completed && !rec.completed) return false;
    if (filters.hypothetical && !rec.isHypothetical) return false;

    return true;
  });
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function exportJournalToCsv(records: JournalRecord[]): string {
  const headers = [
    'Analysis ID',
    'Date (Asia/Riyadh)',
    'Time (Asia/Riyadh)',
    'UTC Timestamp',
    'Symbol',
    'Direction',
    'Hypothetical',
    'Timeframe',
    'Market Price',
    'Entry',
    'Stop Loss',
    'TP1',
    'TP2',
    'TP3',
    'Risk/Reward',
    'Entry Status',
    'SL Status',
    'TP1 Status',
    'TP2 Status',
    'TP3 Status',
    'Current Status',
    'Completed',
    'Setup Quality',
    'Data Provider',
    'Snapshot ID',
    'Original Status',
    'Reasons',
  ];

  const rows = records.map((r) =>
    [
      r.analysisId,
      r.riyadhDate,
      r.riyadhTime,
      r.analyzedAtIsoUtc,
      r.symbol,
      r.direction,
      r.isHypothetical,
      r.timeframe,
      r.marketPriceAtAnalysis,
      r.entryPrice,
      r.stopLoss,
      r.tp1,
      r.tp2,
      r.tp3,
      r.riskReward,
      r.entryStatus,
      r.slStatus,
      r.tp1Status,
      r.tp2Status,
      r.tp3Status,
      r.currentStatus,
      r.completed,
      r.setupQuality,
      r.dataProvider,
      r.snapshotId,
      r.originalStatus,
      r.reasons.join(' | '),
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
}

export interface JournalBackupPayload {
  version: number;
  app: string;
  exportedAtUtc: string;
  count: number;
  records: JournalRecord[];
}

export function serializeJournalBackup(records: JournalRecord[]): string {
  const payload: JournalBackupPayload = {
    version: 1,
    app: 'GOLD AI PRO',
    exportedAtUtc: new Date().toISOString(),
    count: records.length,
    records,
  };
  return JSON.stringify(payload, null, 2);
}

const VALID_DIRECTIONS = new Set(['BUY', 'SELL', 'WAIT']);
const VALID_TIMEFRAMES = new Set(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']);
const VALID_LEVEL_STATUSES = new Set([
  'PENDING',
  'HIT',
  'NOT_REACHED',
  'INVALIDATED',
  'UNKNOWN',
]);
const VALID_CURRENT_STATUSES = new Set([
  'PENDING_ENTRY',
  'ACTIVE_MONITORING',
  'TP1_HIT',
  'TP2_HIT',
  'TP3_HIT',
  'SL_HIT',
  'TP1_THEN_SL',
  'TP2_THEN_SL',
  'INVALIDATED',
  'AMBIGUOUS',
  'HYPOTHETICAL_WAIT',
  'NO_LEVELS',
]);
const VALID_ORIGINAL_STATUSES = new Set([
  'BUY_CONFIRMED',
  'SELL_CONFIRMED',
  'WAIT_HYPOTHETICAL',
  'WAIT_NO_SETUP',
]);

export function validateJournalRecordIntegrity(
  raw: unknown,
  ownerUid: string,
): JournalRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.analysisId !== 'string' || !/^[a-zA-Z0-9_-]{4,120}$/.test(r.analysisId)) {
    return null;
  }
  if (typeof r.symbol !== 'string' || !/^[A-Z0-9_]{3,16}$/.test(r.symbol)) {
    return null;
  }
  if (typeof r.direction !== 'string' || !VALID_DIRECTIONS.has(r.direction)) {
    return null;
  }
  if (typeof r.timeframe !== 'string' || !VALID_TIMEFRAMES.has(r.timeframe)) {
    return null;
  }
  if (typeof r.analyzedAtUtcMs !== 'number' || !Number.isFinite(r.analyzedAtUtcMs) || r.analyzedAtUtcMs <= 0) {
    return null;
  }
  if (
    typeof r.marketPriceAtAnalysis !== 'number' ||
    !Number.isFinite(r.marketPriceAtAnalysis) ||
    r.marketPriceAtAnalysis <= 0
  ) {
    return null;
  }

  const riyadhFallback = formatRiyadhDateAndTime(r.analyzedAtUtcMs);
  const entryStatus =
    typeof r.entryStatus === 'string' && VALID_LEVEL_STATUSES.has(r.entryStatus)
      ? (r.entryStatus as JournalLevelStatus)
      : 'PENDING';
  const slStatus =
    typeof r.slStatus === 'string' && VALID_LEVEL_STATUSES.has(r.slStatus)
      ? (r.slStatus as JournalLevelStatus)
      : 'PENDING';
  const tp1Status =
    typeof r.tp1Status === 'string' && VALID_LEVEL_STATUSES.has(r.tp1Status)
      ? (r.tp1Status as JournalLevelStatus)
      : 'PENDING';
  const tp2Status =
    typeof r.tp2Status === 'string' && VALID_LEVEL_STATUSES.has(r.tp2Status)
      ? (r.tp2Status as JournalLevelStatus)
      : 'PENDING';
  const tp3Status =
    typeof r.tp3Status === 'string' && VALID_LEVEL_STATUSES.has(r.tp3Status)
      ? (r.tp3Status as JournalLevelStatus)
      : 'PENDING';

  const currentStatus =
    typeof r.currentStatus === 'string' && VALID_CURRENT_STATUSES.has(r.currentStatus)
      ? (r.currentStatus as JournalCurrentStatus)
      : 'PENDING_ENTRY';

  const originalStatus =
    typeof r.originalStatus === 'string' && VALID_ORIGINAL_STATUSES.has(r.originalStatus)
      ? (r.originalStatus as JournalOriginalStatus)
      : r.direction === 'BUY'
        ? 'BUY_CONFIRMED'
        : r.direction === 'SELL'
          ? 'SELL_CONFIRMED'
          : 'WAIT_NO_SETUP';

  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const strOrNull = (v: unknown, maxLen: number): string | null =>
    typeof v === 'string' ? v.slice(0, maxLen) : null;

  const rawReasons = Array.isArray(r.reasons)
    ? r.reasons
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .slice(0, 15)
        .map((x) => x.slice(0, 280))
    : [];

  const analyzedUtcMs: number = r.analyzedAtUtcMs;
  const spotAtAnalysis: number = r.marketPriceAtAnalysis;

  const rawEvents: JournalEvent[] = Array.isArray(r.events)
    ? r.events
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .slice(0, 25)
        .map((e, idx) => ({
          id:
            typeof e.id === 'string' && e.id.trim().length > 0
              ? e.id.slice(0, 120)
              : `evt-${analyzedUtcMs}-${idx}`,
          type: (typeof e.type === 'string' && e.type.trim().length > 0
            ? e.type.slice(0, 40)
            : 'ANALYSIS_CREATED') as JournalEvent['type'],
          timestampUtcMs:
            typeof e.timestampUtcMs === 'number' && Number.isFinite(e.timestampUtcMs)
              ? e.timestampUtcMs
              : analyzedUtcMs,
          price:
            typeof e.price === 'number' && Number.isFinite(e.price)
              ? e.price
              : spotAtAnalysis,
          source: (typeof e.source === 'string' && e.source.trim().length > 0
            ? e.source.slice(0, 32)
            : 'ANALYSIS') as JournalEvent['source'],
          detail: typeof e.detail === 'string' ? e.detail.slice(0, 300) : 'Journal event logged',
        }))
    : [];

  if (rawEvents.length === 0) {
    rawEvents.push({
      id: `evt-restore-${r.analyzedAtUtcMs}`,
      type: 'ANALYSIS_CREATED',
      timestampUtcMs: r.analyzedAtUtcMs,
      price: r.marketPriceAtAnalysis,
      source: 'ANALYSIS',
      detail: 'Restored from verified JSON journal backup',
    });
  }

  return {
    analysisId: r.analysisId,
    ownerUid,
    symbol: r.symbol as MarketSymbol,
    direction: r.direction as JournalRecord['direction'],
    isHypothetical: Boolean(r.isHypothetical ?? r.direction === 'WAIT'),
    hypotheticalDirection:
      r.hypotheticalDirection === 'BUY' || r.hypotheticalDirection === 'SELL'
        ? r.hypotheticalDirection
        : null,
    timeframe: r.timeframe as Timeframe,
    analyzedAtUtcMs: r.analyzedAtUtcMs,
    analyzedAtIsoUtc:
      typeof r.analyzedAtIsoUtc === 'string' && r.analyzedAtIsoUtc.length >= 10
        ? r.analyzedAtIsoUtc.slice(0, 40)
        : new Date(r.analyzedAtUtcMs).toISOString(),
    timezone: JOURNAL_TIMEZONE,
    riyadhDate:
      typeof r.riyadhDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.riyadhDate)
        ? r.riyadhDate
        : riyadhFallback.riyadhDate,
    riyadhTime:
      typeof r.riyadhTime === 'string' && /^\d{2}:\d{2}:\d{2}$/.test(r.riyadhTime)
        ? r.riyadhTime
        : riyadhFallback.riyadhTime,
    marketPriceAtAnalysis: r.marketPriceAtAnalysis,
    entryPrice: numOrNull(r.entryPrice),
    entryZoneLow: numOrNull(r.entryZoneLow),
    entryZoneHigh: numOrNull(r.entryZoneHigh),
    stopLoss: numOrNull(r.stopLoss),
    tp1: numOrNull(r.tp1),
    tp2: numOrNull(r.tp2),
    tp3: numOrNull(r.tp3),
    riskReward:
      typeof r.riskReward === 'string' ? r.riskReward.slice(0, 32) : '—',
    riskRewardTp1: strOrNull(r.riskRewardTp1, 32),
    riskRewardTp2: strOrNull(r.riskRewardTp2, 32),
    riskRewardTp3: strOrNull(r.riskRewardTp3, 32),
    setupQuality: Math.max(
      0,
      Math.min(100, Math.round(typeof r.setupQuality === 'number' ? r.setupQuality : 0)),
    ),
    buyScore: numOrNull(r.buyScore),
    sellScore: numOrNull(r.sellScore),
    reasons: rawReasons,
    explanation: typeof r.explanation === 'string' ? r.explanation.slice(0, 1500) : '',
    marketStructure:
      typeof r.marketStructure === 'string' ? r.marketStructure.slice(0, 380) : '',
    dataProvider:
      typeof r.dataProvider === 'string' ? r.dataProvider.slice(0, 64) : 'Twelve Data',
    snapshotId:
      typeof r.snapshotId === 'string' ? r.snapshotId.slice(0, 128) : r.analysisId,
    originalStatus,
    anchoredCandleTimeSec: numOrNull(r.anchoredCandleTimeSec),
    entryStatus,
    entryTriggeredAtMs: numOrNull(r.entryTriggeredAtMs),
    entryTriggerPrice: numOrNull(r.entryTriggerPrice),
    slStatus,
    slHitAtMs: numOrNull(r.slHitAtMs),
    slHitPrice: numOrNull(r.slHitPrice),
    tp1Status,
    tp1HitAtMs: numOrNull(r.tp1HitAtMs),
    tp1HitPrice: numOrNull(r.tp1HitPrice),
    tp2Status,
    tp2HitAtMs: numOrNull(r.tp2HitAtMs),
    tp2HitPrice: numOrNull(r.tp2HitPrice),
    tp3Status,
    tp3HitAtMs: numOrNull(r.tp3HitAtMs),
    tp3HitPrice: numOrNull(r.tp3HitPrice),
    currentStatus,
    ambiguousReason: strOrNull(r.ambiguousReason, 380),
    completed: Boolean(r.completed),
    events: rawEvents,
    lastMonitoredAtMs: numOrNull(r.lastMonitoredAtMs) ?? r.analyzedAtUtcMs,
    lastEvaluatedCandleTimeSec: numOrNull(r.lastEvaluatedCandleTimeSec),
    lastEvaluatedTickTimeSec: numOrNull(r.lastEvaluatedTickTimeSec),
  };
}

export function parseAndValidateJournalBackup(
  jsonText: string,
  ownerUid: string,
  existingIds: Set<string>,
): {
  validRecords: JournalRecord[];
  skippedDuplicates: number;
  rejectedCount: number;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      validRecords: [],
      skippedDuplicates: 0,
      rejectedCount: 0,
      error: 'Invalid JSON file format.',
    };
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as JournalBackupPayload).records)
      ? (parsed as JournalBackupPayload).records
      : null;

  if (!rawList) {
    return {
      validRecords: [],
      skippedDuplicates: 0,
      rejectedCount: 0,
      error: 'Backup JSON must contain a records array.',
    };
  }

  const validRecords: JournalRecord[] = [];
  const seenInFile = new Set<string>();
  let skippedDuplicates = 0;
  let rejectedCount = 0;

  for (const item of rawList.slice(0, 1000)) {
    const validated = validateJournalRecordIntegrity(item, ownerUid);
    if (!validated) {
      rejectedCount += 1;
      continue;
    }
    if (existingIds.has(validated.analysisId) || seenInFile.has(validated.analysisId)) {
      skippedDuplicates += 1;
      continue;
    }
    seenInFile.add(validated.analysisId);
    validRecords.push(validated);
  }

  return {
    validRecords,
    skippedDuplicates,
    rejectedCount,
  };
}

export function journalRecordToAiSignalResult(record: JournalRecord): AiSignalResult {
  const effectiveDir =
    record.direction === 'WAIT'
      ? record.hypotheticalDirection ?? 'BUY'
      : record.direction;
  const hasLevels =
    record.entryPrice !== null &&
    record.stopLoss !== null &&
    record.tp1 !== null &&
    record.tp2 !== null &&
    record.tp3 !== null;

  return {
    id: record.analysisId,
    snapshotId: record.snapshotId,
    lifecycleStatus: 'HISTORICAL',
    dataProvider: record.dataProvider,
    symbol: record.symbol,
    timeframe: record.timeframe,
    generatedAt: record.analyzedAtUtcMs,
    providerTimestamp: record.analyzedAtUtcMs,
    dataStatus: 'LIVE',
    currentPrice: record.marketPriceAtAnalysis,
    signal: record.direction,
    bias:
      effectiveDir === 'BUY'
        ? 'BULLISH'
        : effectiveDir === 'SELL'
          ? 'BEARISH'
          : 'NEUTRAL',
    isHypothetical: record.isHypothetical,
    hypotheticalDirection: record.hypotheticalDirection,
    setupAvailable: hasLevels,
    entryZone: {
      low: record.entryZoneLow ?? record.entryPrice ?? record.marketPriceAtAnalysis,
      high: record.entryZoneHigh ?? record.entryPrice ?? record.marketPriceAtAnalysis,
      optimal: record.entryPrice ?? record.marketPriceAtAnalysis,
    },
    stopLoss: record.stopLoss ?? record.marketPriceAtAnalysis,
    takeProfits: {
      tp1: record.tp1 ?? record.marketPriceAtAnalysis,
      tp2: record.tp2 ?? record.marketPriceAtAnalysis,
      tp3: record.tp3 ?? record.marketPriceAtAnalysis,
    },
    riskReward: record.riskReward,
    riskRewardTp1: record.riskRewardTp1 ?? undefined,
    riskRewardTp2: record.riskRewardTp2 ?? undefined,
    riskRewardTp3: record.riskRewardTp3 ?? undefined,
    invalidationLevel: record.stopLoss,
    invalidationReason: '',
    confidence: record.setupQuality,
    confidenceBreakdown: [],
    buyScore: record.buyScore ?? undefined,
    sellScore: record.sellScore ?? undefined,
    marketStructure: record.marketStructure,
    liquidityNote: '',
    priceActionNote: '',
    explanation: record.explanation,
    multiTimeframe: [],
    snapshotTimestamp: record.analyzedAtUtcMs,
    analyzedPrice: record.marketPriceAtAnalysis,
    anchoredCandle:
      record.anchoredCandleTimeSec !== null
        ? {
            time: record.anchoredCandleTimeSec,
            open: record.marketPriceAtAnalysis,
            high: record.marketPriceAtAnalysis,
            low: record.marketPriceAtAnalysis,
            close: record.marketPriceAtAnalysis,
            timeframe: record.timeframe,
            barState: 'COMPLETED',
          }
        : undefined,
    overlays: {
      fairValueGaps: [],
      orderBlocks: [],
      liquidityZones: [],
      supportResistance: [],
      structureEvents: [],
      dealingRange: null,
      signalMarkerTime:
        record.anchoredCandleTimeSec ?? Math.floor(record.analyzedAtUtcMs / 1000),
      signalMarkerPrice: record.entryPrice ?? record.marketPriceAtAnalysis,
    },
  };
}

function boundedString(val: unknown, fallback: string, maxLen: number): string {
  return (typeof val === 'string' ? val : fallback).slice(0, maxLen);
}

function boundedNullableString(val: unknown, maxLen: number): string | null {
  return typeof val === 'string' ? val.slice(0, maxLen) : null;
}

function sanitizeEventsForFirestore(
  events: JournalEvent[] | undefined,
  analyzedAtUtcMs: number,
  fallbackPrice: number,
): Record<string, unknown>[] {
  const cleaned = (Array.isArray(events) ? events : [])
    .filter((e) => Boolean(e && typeof e === 'object'))
    .slice(0, 25)
    .map((e, idx) => ({
      id: boundedString(e.id, `evt-${analyzedAtUtcMs}-${idx}`, 120),
      type: boundedString(e.type, 'ANALYSIS_CREATED', 40),
      timestampUtcMs: finiteNumberOr(e.timestampUtcMs, analyzedAtUtcMs),
      price: finiteNumberOr(e.price, fallbackPrice),
      source: boundedString(e.source, 'ANALYSIS', 32),
      detail: boundedString(e.detail, 'Journal event logged', 300),
    }));

  if (cleaned.length === 0) {
    cleaned.push({
      id: `evt-create-${analyzedAtUtcMs}`,
      type: 'ANALYSIS_CREATED',
      timestampUtcMs: analyzedAtUtcMs,
      price: fallbackPrice,
      source: 'ANALYSIS',
      detail: 'Analysis logged to journal',
    });
  }
  return cleaned;
}

function sanitizeSymbol(raw: unknown): string {
  const cleaned =
    typeof raw === 'string'
      ? raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 16)
      : '';
  return cleaned.length >= 3 ? cleaned : 'XAUUSD';
}

export function buildJournalCreateFields(
  record: JournalRecord,
  uid: string,
): Record<string, unknown> {
  const rawTs = finiteNumberOr(record.analyzedAtUtcMs, Date.now());
  const analyzedAtUtcMs = rawTs > 0 ? Math.round(rawTs) : Date.now();
  const safeId = sanitizeAnalysisId(record.analysisId, analyzedAtUtcMs);
  const marketPriceAtAnalysis =
    typeof record.marketPriceAtAnalysis === 'number' &&
    Number.isFinite(record.marketPriceAtAnalysis) &&
    record.marketPriceAtAnalysis > 0
      ? record.marketPriceAtAnalysis
      : 1;
  const riyadhFallback = formatRiyadhDateAndTime(analyzedAtUtcMs);
  const riyadhDate =
    typeof record.riyadhDate === 'string' && record.riyadhDate.length === 10
      ? record.riyadhDate
      : riyadhFallback.riyadhDate;
  const riyadhTime =
    typeof record.riyadhTime === 'string' && record.riyadhTime.length === 8
      ? record.riyadhTime
      : riyadhFallback.riyadhTime;
  const analyzedAtIsoUtc =
    typeof record.analyzedAtIsoUtc === 'string' &&
    record.analyzedAtIsoUtc.length >= 10 &&
    record.analyzedAtIsoUtc.length <= 40
      ? record.analyzedAtIsoUtc
      : new Date(analyzedAtUtcMs).toISOString();

  const reasons = (Array.isArray(record.reasons) ? record.reasons : [])
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .map((r) => r.trim().slice(0, 280))
    .slice(0, 15);

  const setupQuality = Math.max(
    0,
    Math.min(100, Math.round(finiteNumberOr(record.setupQuality, 0))),
  );

  return {
    analysisId: safeId,
    ownerUid: uid,
    symbol: sanitizeSymbol(record.symbol),
    direction: VALID_DIRECTIONS.has(record.direction) ? record.direction : 'WAIT',
    isHypothetical: Boolean(record.isHypothetical),
    hypotheticalDirection:
      record.hypotheticalDirection === 'BUY' || record.hypotheticalDirection === 'SELL'
        ? record.hypotheticalDirection
        : null,
    timeframe: VALID_TIMEFRAMES.has(record.timeframe) ? record.timeframe : 'M15',
    analyzedAtUtcMs,
    analyzedAtIsoUtc,
    timezone:
      typeof record.timezone === 'string' && record.timezone.trim().length >= 2
        ? record.timezone.trim().slice(0, 64)
        : JOURNAL_TIMEZONE,
    riyadhDate,
    riyadhTime,
    marketPriceAtAnalysis,
    entryPrice: finiteOrNull(record.entryPrice),
    entryZoneLow: finiteOrNull(record.entryZoneLow),
    entryZoneHigh: finiteOrNull(record.entryZoneHigh),
    stopLoss: finiteOrNull(record.stopLoss),
    tp1: finiteOrNull(record.tp1),
    tp2: finiteOrNull(record.tp2),
    tp3: finiteOrNull(record.tp3),
    riskReward: boundedString(record.riskReward, '—', 32),
    riskRewardTp1: boundedNullableString(record.riskRewardTp1, 32),
    riskRewardTp2: boundedNullableString(record.riskRewardTp2, 32),
    riskRewardTp3: boundedNullableString(record.riskRewardTp3, 32),
    setupQuality,
    buyScore: finiteOrNull(record.buyScore),
    sellScore: finiteOrNull(record.sellScore),
    reasons,
    explanation: boundedString(record.explanation, '', 1500),
    marketStructure: boundedString(record.marketStructure, '', 380),
    dataProvider: boundedString(record.dataProvider, 'Twelve Data', 64),
    snapshotId: boundedString(record.snapshotId, safeId, 128),
    originalStatus: VALID_ORIGINAL_STATUSES.has(record.originalStatus)
      ? record.originalStatus
      : 'WAIT_NO_SETUP',
    anchoredCandleTimeSec: finiteOrNull(record.anchoredCandleTimeSec),
    entryStatus: VALID_LEVEL_STATUSES.has(record.entryStatus) ? record.entryStatus : 'PENDING',
    entryTriggeredAtMs: finiteOrNull(record.entryTriggeredAtMs),
    entryTriggerPrice: finiteOrNull(record.entryTriggerPrice),
    slStatus: VALID_LEVEL_STATUSES.has(record.slStatus) ? record.slStatus : 'PENDING',
    slHitAtMs: finiteOrNull(record.slHitAtMs),
    slHitPrice: finiteOrNull(record.slHitPrice),
    tp1Status: VALID_LEVEL_STATUSES.has(record.tp1Status) ? record.tp1Status : 'PENDING',
    tp1HitAtMs: finiteOrNull(record.tp1HitAtMs),
    tp1HitPrice: finiteOrNull(record.tp1HitPrice),
    tp2Status: VALID_LEVEL_STATUSES.has(record.tp2Status) ? record.tp2Status : 'PENDING',
    tp2HitAtMs: finiteOrNull(record.tp2HitAtMs),
    tp2HitPrice: finiteOrNull(record.tp2HitPrice),
    tp3Status: VALID_LEVEL_STATUSES.has(record.tp3Status) ? record.tp3Status : 'PENDING',
    tp3HitAtMs: finiteOrNull(record.tp3HitAtMs),
    tp3HitPrice: finiteOrNull(record.tp3HitPrice),
    currentStatus: VALID_CURRENT_STATUSES.has(record.currentStatus)
      ? record.currentStatus
      : 'NO_LEVELS',
    ambiguousReason: boundedNullableString(record.ambiguousReason, 380),
    completed: Boolean(record.completed),
    events: sanitizeEventsForFirestore(record.events, analyzedAtUtcMs, marketPriceAtAnalysis),
    lastMonitoredAtMs: finiteNumberOr(record.lastMonitoredAtMs, analyzedAtUtcMs),
    lastEvaluatedCandleTimeSec: finiteOrNull(record.lastEvaluatedCandleTimeSec),
    lastEvaluatedTickTimeSec: finiteOrNull(record.lastEvaluatedTickTimeSec),
  };
}

export function buildJournalMonitoringUpdateFields(
  record: JournalRecord,
): Record<string, unknown> {
  const analyzedAtUtcMs = finiteNumberOr(record.analyzedAtUtcMs, Date.now());
  const fallbackPrice =
    typeof record.marketPriceAtAnalysis === 'number' &&
    Number.isFinite(record.marketPriceAtAnalysis) &&
    record.marketPriceAtAnalysis > 0
      ? record.marketPriceAtAnalysis
      : 1;
  return {
    entryStatus: VALID_LEVEL_STATUSES.has(record.entryStatus) ? record.entryStatus : 'PENDING',
    entryTriggeredAtMs: finiteOrNull(record.entryTriggeredAtMs),
    entryTriggerPrice: finiteOrNull(record.entryTriggerPrice),
    slStatus: VALID_LEVEL_STATUSES.has(record.slStatus) ? record.slStatus : 'PENDING',
    slHitAtMs: finiteOrNull(record.slHitAtMs),
    slHitPrice: finiteOrNull(record.slHitPrice),
    tp1Status: VALID_LEVEL_STATUSES.has(record.tp1Status) ? record.tp1Status : 'PENDING',
    tp1HitAtMs: finiteOrNull(record.tp1HitAtMs),
    tp1HitPrice: finiteOrNull(record.tp1HitPrice),
    tp2Status: VALID_LEVEL_STATUSES.has(record.tp2Status) ? record.tp2Status : 'PENDING',
    tp2HitAtMs: finiteOrNull(record.tp2HitAtMs),
    tp2HitPrice: finiteOrNull(record.tp2HitPrice),
    tp3Status: VALID_LEVEL_STATUSES.has(record.tp3Status) ? record.tp3Status : 'PENDING',
    tp3HitAtMs: finiteOrNull(record.tp3HitAtMs),
    tp3HitPrice: finiteOrNull(record.tp3HitPrice),
    currentStatus: VALID_CURRENT_STATUSES.has(record.currentStatus)
      ? record.currentStatus
      : 'NO_LEVELS',
    ambiguousReason: boundedNullableString(record.ambiguousReason, 380),
    completed: Boolean(record.completed),
    events: sanitizeEventsForFirestore(record.events, analyzedAtUtcMs, fallbackPrice),
    lastMonitoredAtMs: finiteNumberOr(record.lastMonitoredAtMs, analyzedAtUtcMs),
    lastEvaluatedCandleTimeSec: finiteOrNull(record.lastEvaluatedCandleTimeSec),
    lastEvaluatedTickTimeSec: finiteOrNull(record.lastEvaluatedTickTimeSec),
  };
}

const EXPECTED_JOURNAL_CREATE_FIELD_KEYS = [
  'analysisId',
  'ownerUid',
  'symbol',
  'direction',
  'isHypothetical',
  'hypotheticalDirection',
  'timeframe',
  'analyzedAtUtcMs',
  'analyzedAtIsoUtc',
  'timezone',
  'riyadhDate',
  'riyadhTime',
  'marketPriceAtAnalysis',
  'entryPrice',
  'entryZoneLow',
  'entryZoneHigh',
  'stopLoss',
  'tp1',
  'tp2',
  'tp3',
  'riskReward',
  'riskRewardTp1',
  'riskRewardTp2',
  'riskRewardTp3',
  'setupQuality',
  'buyScore',
  'sellScore',
  'reasons',
  'explanation',
  'marketStructure',
  'dataProvider',
  'snapshotId',
  'originalStatus',
  'anchoredCandleTimeSec',
  'entryStatus',
  'entryTriggeredAtMs',
  'entryTriggerPrice',
  'slStatus',
  'slHitAtMs',
  'slHitPrice',
  'tp1Status',
  'tp1HitAtMs',
  'tp1HitPrice',
  'tp2Status',
  'tp2HitAtMs',
  'tp2HitPrice',
  'tp3Status',
  'tp3HitAtMs',
  'tp3HitPrice',
  'currentStatus',
  'ambiguousReason',
  'completed',
  'events',
  'lastMonitoredAtMs',
  'lastEvaluatedCandleTimeSec',
  'lastEvaluatedTickTimeSec',
] as const;

export function validateJournalCreatePayload(
  payload: Record<string, unknown>,
  expectedUid?: string,
  expectedAnalysisId?: string,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const isNumOrNull = (v: unknown) =>
    v === null || (typeof v === 'number' && Number.isFinite(v));
  const isStrOrNull = (v: unknown, maxLen: number) =>
    v === null || (typeof v === 'string' && v.length <= maxLen);

  for (const key of EXPECTED_JOURNAL_CREATE_FIELD_KEYS) {
    if (!(key in payload)) {
      errors.push(`missing_key:${key}`);
    }
  }
  const allowedSet = new Set<string>([
    ...EXPECTED_JOURNAL_CREATE_FIELD_KEYS,
    'createdAt',
    'updatedAt',
  ]);
  for (const key of Object.keys(payload)) {
    if (!allowedSet.has(key)) {
      errors.push(`unexpected_key:${key}`);
    }
  }

  const analysisId = payload.analysisId;
  if (
    typeof analysisId !== 'string' ||
    analysisId.length < 4 ||
    analysisId.length > 128 ||
    !/^[a-zA-Z0-9_-]+$/.test(analysisId) ||
    (expectedAnalysisId && analysisId !== expectedAnalysisId)
  ) {
    errors.push('invalid:analysisId');
  }

  const ownerUid = payload.ownerUid;
  if (
    typeof ownerUid !== 'string' ||
    ownerUid.length < 4 ||
    ownerUid.length > 128 ||
    (expectedUid && ownerUid !== expectedUid)
  ) {
    errors.push('invalid:ownerUid');
  }

  if (
    typeof payload.symbol !== 'string' ||
    payload.symbol.length < 3 ||
    payload.symbol.length > 16 ||
    !/^[A-Z0-9_]+$/.test(payload.symbol)
  ) {
    errors.push('invalid:symbol');
  }
  if (!VALID_DIRECTIONS.has(String(payload.direction))) errors.push('invalid:direction');
  if (typeof payload.isHypothetical !== 'boolean') errors.push('invalid:isHypothetical');
  if (
    payload.hypotheticalDirection !== null &&
    payload.hypotheticalDirection !== 'BUY' &&
    payload.hypotheticalDirection !== 'SELL'
  ) {
    errors.push('invalid:hypotheticalDirection');
  }
  if (!VALID_TIMEFRAMES.has(String(payload.timeframe))) errors.push('invalid:timeframe');

  if (
    typeof payload.analyzedAtUtcMs !== 'number' ||
    !Number.isFinite(payload.analyzedAtUtcMs) ||
    payload.analyzedAtUtcMs <= 0
  ) {
    errors.push('invalid:analyzedAtUtcMs');
  }
  if (
    typeof payload.analyzedAtIsoUtc !== 'string' ||
    payload.analyzedAtIsoUtc.length < 10 ||
    payload.analyzedAtIsoUtc.length > 40
  ) {
    errors.push('invalid:analyzedAtIsoUtc');
  }
  if (
    typeof payload.timezone !== 'string' ||
    payload.timezone.length < 2 ||
    payload.timezone.length > 64
  ) {
    errors.push('invalid:timezone');
  }
  if (typeof payload.riyadhDate !== 'string' || payload.riyadhDate.length !== 10) {
    errors.push('invalid:riyadhDate');
  }
  if (typeof payload.riyadhTime !== 'string' || payload.riyadhTime.length !== 8) {
    errors.push('invalid:riyadhTime');
  }
  if (
    typeof payload.marketPriceAtAnalysis !== 'number' ||
    !Number.isFinite(payload.marketPriceAtAnalysis) ||
    payload.marketPriceAtAnalysis <= 0
  ) {
    errors.push('invalid:marketPriceAtAnalysis');
  }

  for (const numKey of [
    'entryPrice',
    'entryZoneLow',
    'entryZoneHigh',
    'stopLoss',
    'tp1',
    'tp2',
    'tp3',
    'buyScore',
    'sellScore',
    'anchoredCandleTimeSec',
    'entryTriggeredAtMs',
    'entryTriggerPrice',
    'slHitAtMs',
    'slHitPrice',
    'tp1HitAtMs',
    'tp1HitPrice',
    'tp2HitAtMs',
    'tp2HitPrice',
    'tp3HitAtMs',
    'tp3HitPrice',
    'lastEvaluatedCandleTimeSec',
    'lastEvaluatedTickTimeSec',
  ]) {
    if (!isNumOrNull(payload[numKey])) errors.push(`invalid:${numKey}`);
  }

  if (typeof payload.riskReward !== 'string' || payload.riskReward.length > 32) {
    errors.push('invalid:riskReward');
  }
  for (const strKey of ['riskRewardTp1', 'riskRewardTp2', 'riskRewardTp3']) {
    if (!isStrOrNull(payload[strKey], 32)) errors.push(`invalid:${strKey}`);
  }
  if (!isStrOrNull(payload.ambiguousReason, 600)) errors.push('invalid:ambiguousReason');

  if (
    typeof payload.setupQuality !== 'number' ||
    !Number.isFinite(payload.setupQuality) ||
    payload.setupQuality < 0 ||
    payload.setupQuality > 100
  ) {
    errors.push('invalid:setupQuality');
  }
  if (
    !Array.isArray(payload.reasons) ||
    payload.reasons.length > 15 ||
    (payload.reasons.length > 0 &&
      (typeof payload.reasons[0] !== 'string' || payload.reasons[0].length > 600))
  ) {
    errors.push('invalid:reasons');
  }
  if (typeof payload.explanation !== 'string' || payload.explanation.length > 2400) {
    errors.push('invalid:explanation');
  }
  if (typeof payload.marketStructure !== 'string' || payload.marketStructure.length > 800) {
    errors.push('invalid:marketStructure');
  }
  if (typeof payload.dataProvider !== 'string' || payload.dataProvider.length > 100) {
    errors.push('invalid:dataProvider');
  }
  if (typeof payload.snapshotId !== 'string' || payload.snapshotId.length > 160) {
    errors.push('invalid:snapshotId');
  }
  if (!VALID_ORIGINAL_STATUSES.has(String(payload.originalStatus))) {
    errors.push('invalid:originalStatus');
  }
  for (const statusKey of ['entryStatus', 'slStatus', 'tp1Status', 'tp2Status', 'tp3Status']) {
    if (!VALID_LEVEL_STATUSES.has(String(payload[statusKey]))) errors.push(`invalid:${statusKey}`);
  }
  if (!VALID_CURRENT_STATUSES.has(String(payload.currentStatus))) {
    errors.push('invalid:currentStatus');
  }
  if (typeof payload.completed !== 'boolean') errors.push('invalid:completed');
  if (
    !Array.isArray(payload.events) ||
    payload.events.length < 1 ||
    payload.events.length > 25 ||
    typeof payload.events[0] !== 'object' ||
    payload.events[0] === null
  ) {
    errors.push('invalid:events');
  }
  if (typeof payload.lastMonitoredAtMs !== 'number' || !Number.isFinite(payload.lastMonitoredAtMs)) {
    errors.push('invalid:lastMonitoredAtMs');
  }

  return { valid: errors.length === 0, errors };
}
