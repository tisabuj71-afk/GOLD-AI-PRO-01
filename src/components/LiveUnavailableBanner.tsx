import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { MarketUnavailableError } from '../shared/types';

interface LiveUnavailableBannerProps {
  error?: MarketUnavailableError;
  onRetry?: () => void;
}

export function LiveUnavailableBanner({
  error,
  onRetry,
}: LiveUnavailableBannerProps) {
  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-xl border border-[#EF4444]/35 bg-[#0E0B0E] p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#EF4444]" />
        <div className="space-y-1">
          <p className="font-mono text-xs font-bold tracking-wider text-[#FCA5A5]">
            LIVE DATA UNAVAILABLE
          </p>
          <p className="text-xs leading-relaxed text-[#D1D5DB]">
            {error?.message ??
              'Market data feed is currently unavailable. No fabricated prices or signals will be generated.'}
          </p>
          {error?.code === 'MISSING_API_KEY' && (
            <p className="text-xs text-[#E5C158]">
              Add <span className="font-mono">TWELVE_DATA_API_KEY</span> in Settings &gt; Secrets to enable live Twelve Data quotes and OHLC feeds.
            </p>
          )}
        </div>
      </div>

      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg border border-[#242B38] bg-[#0A0C10] px-3.5 py-2 text-xs font-semibold text-[#F3F4F6] transition-colors hover:border-[#D4AF37]/60 hover:text-[#E5C158]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </button>
      )}
    </div>
  );
}
