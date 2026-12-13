import type { FreshnessStatus, MarketSymbol, StreamStatus } from '../shared/types';
import { MARKET_META_MAP } from './constants';

export function formatPrice(
  value: number | null | undefined,
  symbol: MarketSymbol,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  const decimals = MARKET_META_MAP[symbol]?.decimals ?? 2;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSignedChange(
  value: number | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}`;
}

export function formatTimestampUtc(epochMs: number | null | undefined): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} UTC`;
}

export function formatTimestampLocal(epochMs: number | null | undefined): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDateTimeUtcShort(epochMs: number | null | undefined): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '—';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const mon = months[d.getUTCMonth()];
  const day = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mon} ${day}, ${hh}:${mm} UTC`;
}

export function formatDateTimeShort(epochMs: number | null | undefined): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '—';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '—';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const mon = months[d.getMonth()];
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mon} ${day}, ${hh}:${mm}`;
}

export function formatTargetRiskReward(
  entry: number,
  stopLoss: number,
  target: number,
): string {
  if (!Number.isFinite(entry) || !Number.isFinite(stopLoss) || !Number.isFinite(target)) {
    return '—';
  }
  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) return '—';
  const reward = Math.abs(target - entry);
  return `1:${(reward / risk).toFixed(2)}`;
}

export function formatFreshnessBadge(freshness: FreshnessStatus | undefined): {
  label: string;
  shortLabel: string;
  colorClass: string;
} {
  switch (freshness) {
    case 'LIVE':
      return {
        label: 'LIVE',
        shortLabel: 'LIVE',
        colorClass: 'text-[#22C55E]',
      };
    case 'DELAYED':
      return {
        label: 'DELAYED',
        shortLabel: 'DELAYED',
        colorClass: 'text-[#E5C158]',
      };
    case 'STALE':
      return {
        label: 'STALE',
        shortLabel: 'STALE',
        colorClass: 'text-[#F97316]',
      };
    default:
      return {
        label: 'LIVE DATA UNAVAILABLE',
        shortLabel: 'UNAVAILABLE',
        colorClass: 'text-[#EF4444]',
      };
  }
}

export function formatStreamBadge(
  streamStatus: StreamStatus | undefined,
  freshness: FreshnessStatus | undefined,
): {
  label: string;
  colorClass: string;
} {
  if (freshness === 'UNAVAILABLE' || streamStatus === 'UNAVAILABLE') {
    return { label: 'LIVE DATA UNAVAILABLE', colorClass: 'text-[#EF4444]' };
  }
  if (freshness === 'STALE' || streamStatus === 'STALE') {
    return { label: 'STALE', colorClass: 'text-[#F97316]' };
  }
  if (freshness === 'DELAYED' || streamStatus === 'DELAYED') {
    return { label: 'DELAYED', colorClass: 'text-[#E5C158]' };
  }
  switch (streamStatus) {
    case 'LIVE_STREAMING':
      return { label: 'LIVE STREAMING', colorClass: 'text-[#22C55E]' };
    case 'RECONNECTING':
      return { label: 'RECONNECTING', colorClass: 'text-[#E5C158]' };
    case 'REST_ONLY':
    default:
      return { label: 'LIVE (REST DATA)', colorClass: 'text-[#22C55E]' };
  }
}
