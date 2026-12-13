import type { Candle, Timeframe } from '../shared/types';

export const DEFAULT_TIMEZONE = 'Asia/Riyadh';
export const TIMEZONE_STORAGE_KEY = 'gold_ai_pro_timezone_v1';

export interface TimezoneOption {
  id: string;
  label: string;
  city: string;
  region: string;
}

export const PRESET_TIMEZONES: TimezoneOption[] = [
  { id: 'Asia/Riyadh', label: 'Saudi Arabia — Riyadh (Asia/Riyadh)', city: 'Riyadh', region: 'Saudi Arabia' },
  { id: 'America/New_York', label: 'United States — New York (America/New_York)', city: 'New York', region: 'United States' },
  { id: 'America/Chicago', label: 'United States — Chicago (America/Chicago)', city: 'Chicago', region: 'United States' },
  { id: 'America/Denver', label: 'United States — Denver (America/Denver)', city: 'Denver', region: 'United States' },
  { id: 'America/Los_Angeles', label: 'United States — Los Angeles (America/Los_Angeles)', city: 'Los Angeles', region: 'United States' },
  { id: 'Europe/London', label: 'United Kingdom — London (Europe/London)', city: 'London', region: 'United Kingdom' },
  { id: 'Asia/Dubai', label: 'United Arab Emirates — Dubai (Asia/Dubai)', city: 'Dubai', region: 'UAE' },
  { id: 'Asia/Kolkata', label: 'India — Kolkata (Asia/Kolkata)', city: 'Kolkata', region: 'India' },
  { id: 'Asia/Karachi', label: 'Pakistan — Karachi (Asia/Karachi)', city: 'Karachi', region: 'Pakistan' },
  { id: 'Asia/Tokyo', label: 'Japan — Tokyo (Asia/Tokyo)', city: 'Tokyo', region: 'Japan' },
  { id: 'Asia/Singapore', label: 'Singapore — Singapore (Asia/Singapore)', city: 'Singapore', region: 'Singapore' },
  { id: 'Australia/Sydney', label: 'Australia — Sydney (Australia/Sydney)', city: 'Sydney', region: 'Australia' },
  { id: 'UTC', label: 'Coordinated Universal Time (UTC)', city: 'UTC', region: 'Global' },
];

const PRESET_MAP = new Map<string, TimezoneOption>(
  PRESET_TIMEZONES.map((tz) => [tz.id, tz]),
);

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function getAllSupportedTimezones(): TimezoneOption[] {
  const presetIds = new Set(PRESET_TIMEZONES.map((p) => p.id));
  const extra: TimezoneOption[] = [];

  try {
    const intlAny = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    if (typeof intlAny.supportedValuesOf === 'function') {
      for (const id of intlAny.supportedValuesOf('timeZone')) {
        if (presetIds.has(id)) continue;
        const parts = id.split('/');
        const region = parts[0]?.replace(/_/g, ' ') ?? 'Other';
        const city = (parts[parts.length - 1] ?? id).replace(/_/g, ' ');
        extra.push({
          id,
          label: `${city} (${id})`,
          city,
          region,
        });
      }
    }
  } catch {
    // Fallback strictly to presets if supportedValuesOf unavailable
  }

  return [...PRESET_TIMEZONES, ...extra];
}

export function loadSavedTimezone(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_TIMEZONE;
    }
    const saved = window.localStorage.getItem(TIMEZONE_STORAGE_KEY);
    if (saved && isValidIanaTimezone(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_TIMEZONE;
}

export function saveTimezonePreference(tz: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage && isValidIanaTimezone(tz)) {
      window.localStorage.setItem(TIMEZONE_STORAGE_KEY, tz);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getTimezoneDisplayMeta(tz: string): { id: string; shortLabel: string; fullLabel: string } {
  const preset = PRESET_MAP.get(tz);
  if (preset) {
    return {
      id: tz,
      shortLabel: preset.city,
      fullLabel: preset.label,
    };
  }
  const parts = tz.split('/');
  const city = (parts[parts.length - 1] ?? tz).replace(/_/g, ' ');
  return {
    id: tz,
    shortLabel: city,
    fullLabel: `${city} (${tz})`,
  };
}

/**
 * Computes exact UTC offset string (e.g., "UTC+03:00", "UTC-04:00") for the given
 * IANA timezone at `epochMs`, automatically accounting for Daylight Saving Time.
 */
export function getTimezoneOffsetLabel(timeZone: string, epochMs: number = Date.now()): string {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC+00:00';
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const parts = dtf.formatToParts(new Date(epochMs));
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const hh = Number(map.hour) === 24 ? 0 : Number(map.hour);
    const asUtcMs = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      hh,
      Number(map.minute),
      Number(map.second),
    );
    const diffMin = Math.round((asUtcMs - Math.floor(epochMs / 1000) * 1000) / 60_000);
    const sign = diffMin >= 0 ? '+' : '-';
    const absMin = Math.abs(diffMin);
    const offH = String(Math.floor(absMin / 60)).padStart(2, '0');
    const offM = String(absMin % 60).padStart(2, '0');
    return `UTC${sign}${offH}:${offM}`;
  } catch {
    return 'UTC+00:00';
  }
}

export function getTimezoneParts(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  monthShort: string;
} {
  const safeTz = isValidIanaTimezone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour12: false,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const dtfNum = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = dtf.formatToParts(new Date(epochMs));
  const numParts = dtfNum.formatToParts(new Date(epochMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const numMap: Record<string, string> = {};
  for (const p of numParts) {
    if (p.type !== 'literal') numMap[p.type] = p.value;
  }
  const rawH = Number(map.hour ?? 0);
  return {
    year: Number(numMap.year ?? 1970),
    month: Number(numMap.month ?? 1),
    day: Number(numMap.day ?? 1),
    hour: rawH === 24 ? 0 : rawH,
    minute: Number(map.minute ?? 0),
    second: Number(map.second ?? 0),
    monthShort: map.month ?? 'Jan',
  };
}

export function formatTimeInTimezone(
  epochMs: number | null | undefined,
  timeZone: string,
  withSeconds = true,
): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  const p = getTimezoneParts(epochMs, timeZone);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  if (!withSeconds) return `${hh}:${mm}`;
  const ss = String(p.second).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDateTimeInTimezone(
  epochMs: number | null | undefined,
  timeZone: string,
  includeSeconds = false,
): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  const p = getTimezoneParts(epochMs, timeZone);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  const ss = String(p.second).padStart(2, '0');
  const timeStr = includeSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
  return `${p.monthShort} ${p.day}, ${timeStr}`;
}

/**
 * Formats Lightweight Charts x-axis tick marks cleanly in the selected display timezone
 * without ever modifying the underlying UTC epoch timestamps of candles.
 */
export function formatChartTickMark(
  timeSec: number,
  tickMarkType: number,
  timeZone: string,
  timeframe: Timeframe,
): string {
  const epochMs = timeSec * 1000;
  const p = getTimezoneParts(epochMs, timeZone);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  const day = String(p.day).padStart(2, '0');

  // Lightweight Charts TickMarkType: 0 = Year, 1 = Month, 2 = DayOfMonth, 3 = Time, 4 = TimeWithSeconds
  if (tickMarkType === 0) return String(p.year);
  if (tickMarkType === 1) return `${p.monthShort} '${String(p.year).slice(-2)}`;
  if (tickMarkType === 2 || timeframe === 'D1') return `${p.monthShort} ${day}`;
  if (tickMarkType === 4) {
    const ss = String(p.second).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${hh}:${mm}`;
}

export function formatCrosshairTime(
  timeSec: number,
  timeZone: string,
  timeframe: Timeframe,
): string {
  const epochMs = timeSec * 1000;
  const p = getTimezoneParts(epochMs, timeZone);
  const day = String(p.day).padStart(2, '0');
  if (timeframe === 'D1') {
    return `${p.monthShort} ${day}, ${p.year}`;
  }
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  return `${p.monthShort} ${day} ${hh}:${mm}`;
}

export function getTimeframeStepSeconds(timeframe: Timeframe): number {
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

export function formatCountdownDuration(remainingSeconds: number, timeframe: Timeframe): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;

  if (timeframe === 'H4' || timeframe === 'D1' || hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface CandleCountdownState {
  currentBarStartSec: number;
  nextBarStartSec: number;
  remainingSeconds: number;
  formatted: string;
  barState: 'FORMING' | 'COMPLETED';
  awaitingNewBar: boolean;
}

/**
 * Deterministic 1-second candle countdown synchronized to UTC timeframe boundaries
 * and verified latest candle timestamp.
 */
export function computeCandleCountdown(params: {
  nowMs: number;
  timeframe: Timeframe;
  candles: Candle[];
}): CandleCountdownState | null {
  const { nowMs, timeframe, candles } = params;
  if (!candles || candles.length === 0) return null;

  const tfSec = getTimeframeStepSeconds(timeframe);
  const nowSec = Math.floor(nowMs / 1000);
  const lastCandle = candles[candles.length - 1];
  const currentBucketStartSec = Math.floor(nowSec / tfSec) * tfSec;
  const nextBucketStartSec = currentBucketStartSec + tfSec;

  // When the latest verified candle belongs to the active UTC interval
  const isInsideActiveCandle =
    lastCandle.time <= currentBucketStartSec &&
    lastCandle.time + tfSec > nowSec;

  if (isInsideActiveCandle) {
    const remainingSeconds = Math.max(0, lastCandle.time + tfSec - nowSec);
    return {
      currentBarStartSec: lastCandle.time,
      nextBarStartSec: lastCandle.time + tfSec,
      remainingSeconds,
      formatted: formatCountdownDuration(remainingSeconds, timeframe),
      barState: 'FORMING',
      awaitingNewBar: false,
    };
  }

  // Latest verified candle has closed; interval has rolled over on wall clock
  // and is awaiting the first verified tick or REST candle for the new interval
  const remainingSeconds = Math.max(0, nextBucketStartSec - nowSec);
  return {
    currentBarStartSec: lastCandle.time,
    nextBarStartSec: nextBucketStartSec,
    remainingSeconds,
    formatted: formatCountdownDuration(remainingSeconds, timeframe),
    barState: 'COMPLETED',
    awaitingNewBar: true,
  };
}
