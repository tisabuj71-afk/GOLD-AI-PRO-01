import { Loader2, Sparkles } from 'lucide-react';
import type { FreshnessStatus, StreamStatus } from '../shared/types';
import type { AppView } from '../lib/constants';

interface TopBarProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onRunAnalysis: () => void;
  analyzing: boolean;
  canAnalyze: boolean;
  freshness: FreshnessStatus;
  streamStatus?: StreamStatus;
}

const NAV_ITEMS: { id: AppView; label: string }[] = [
  { id: 'terminal', label: 'Terminal' },
  { id: 'markets', label: 'Markets' },
  { id: 'signals', label: 'Signals' },
  { id: 'journal', label: 'Journal' },
  { id: 'analysis', label: 'Analysis' },
  { id: 'how-it-works', label: 'How It Works' },
];

function GoldCrownLogo() {
  return (
    <svg
      viewBox="0 0 36 32"
      className="h-7 w-8 shrink-0 drop-shadow-[0_0_8px_rgba(212,175,55,0.45)]"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="goldCrownGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="48%" stopColor="#E5C158" />
          <stop offset="100%" stopColor="#B8860B" />
        </linearGradient>
      </defs>
      {/* Crown peaks */}
      <path
        d="M5 23L3 9.5L11.5 15.5L18 5L24.5 15.5L33 9.5L31 23H5Z"
        fill="url(#goldCrownGrad)"
        stroke="#FEF08A"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      {/* Crown base band */}
      <rect
        x="5"
        y="24.5"
        width="26"
        height="3.5"
        rx="1.2"
        fill="url(#goldCrownGrad)"
        stroke="#FEF08A"
        strokeWidth="0.7"
      />
      {/* Tip jewels */}
      <circle cx="3" cy="8.5" r="1.7" fill="#FDE68A" />
      <circle cx="18" cy="4" r="2" fill="#FEF08A" />
      <circle cx="33" cy="8.5" r="1.7" fill="#FDE68A" />
    </svg>
  );
}

export function TopBar({
  activeView,
  onSelectView,
  onRunAnalysis,
  analyzing,
  canAnalyze,
  freshness,
  streamStatus,
}: TopBarProps) {
  const isLive =
    freshness === 'LIVE' &&
    (streamStatus === 'LIVE_STREAMING' || streamStatus === 'REST_ONLY' || !streamStatus);
  const isOffline = freshness === 'UNAVAILABLE' || streamStatus === 'UNAVAILABLE';
  const isDelayed = !isLive && !isOffline;

  const statusLabel = isOffline
    ? 'Offline'
    : streamStatus === 'RECONNECTING'
      ? 'Syncing'
      : isDelayed
        ? 'Delayed'
        : 'Live';

  const statusClasses = isOffline
    ? 'border-[#EF4444]/45 bg-[#EF4444]/10 text-[#FCA5A5]'
    : isDelayed
      ? 'border-[#F59E0B]/45 bg-[#F59E0B]/10 text-[#FDE68A]'
      : 'border-[#22C55E]/45 bg-[#22C55E]/10 text-[#4ADE80]';

  const dotColor = isOffline
    ? 'bg-[#EF4444]'
    : isDelayed
      ? 'bg-[#F59E0B]'
      : 'bg-[#22C55E]';

  return (
    <header className="sticky top-0 z-40 border-b border-[#D4AF37]/35 bg-[#060709]/95 shadow-[0_1px_18px_rgba(212,175,55,0.08)] backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1640px] items-center justify-between gap-4 px-3.5 sm:px-6">
        {/* Left: Gold Crown Logo + GOLD AI PRO + Subtitle */}
        <button
          type="button"
          onClick={() => onSelectView('terminal')}
          className="inline-flex min-w-0 shrink-0 items-center gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
        >
          <GoldCrownLogo />
          <div className="min-w-0 leading-tight">
            <div className="font-display text-base font-extrabold tracking-wide text-[#E5C158] sm:text-lg">
              GOLD AI PRO
            </div>
            <div className="hidden text-[11px] font-medium tracking-wide text-[#D4AF37]/85 sm:block">
              Smart Analysis · Smarter Trading
            </div>
          </div>
        </button>

        {/* Center: 5 Clean Single-Line Nav Links (Desktop) */}
        <nav
          aria-label="Primary Navigation"
          className="hidden items-center gap-6 text-sm font-medium lg:flex"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectView(item.id)}
                className={`relative shrink-0 whitespace-nowrap py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-[#D4AF37] ${
                  active
                    ? 'text-[#E5C158]'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                {item.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute right-0 -bottom-[19px] left-0 h-[2px] bg-[#D4AF37]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Genuine Feed Status Pill + Primary Analyze CTA */}
        <div className="flex shrink-0 items-center gap-2.5">
          <span
            title={`Twelve Data feed status: ${statusLabel}`}
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-semibold ${statusClasses}`}
          >
            <span className={`h-2 w-2 rounded-full ${dotColor}`} aria-hidden="true" />
            <span>{statusLabel}</span>
          </span>

          <button
            type="button"
            onClick={onRunAnalysis}
            disabled={!canAnalyze || analyzing}
            aria-busy={analyzing}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-gradient-to-b from-[#F0CF6B] to-[#C89B2B] px-3.5 py-2 text-xs font-extrabold tracking-wide text-[#060709] shadow-[0_0_16px_rgba(212,175,55,0.28)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#1A1F2B] disabled:from-[#1A1F2B] disabled:to-[#1A1F2B] disabled:text-[#6B7280] disabled:shadow-none focus-visible:outline-2 focus-visible:outline-[#E5C158] sm:px-4"
          >
            {analyzing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Analyzing...</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Run AI Analysis</span>
                <span className="sm:hidden">Analyze</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Tablet medium nav strip (md to lg) */}
      <nav
        aria-label="Secondary Tablet Navigation"
        className="hidden items-center justify-center gap-6 border-t border-[#161B24] px-4 py-1.5 text-xs font-medium md:flex lg:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={`whitespace-nowrap py-1 transition-colors ${
                active ? 'font-semibold text-[#E5C158]' : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
