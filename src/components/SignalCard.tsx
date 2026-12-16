import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Lightbulb,
  Loader2,
  PauseCircle,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AiSignalResult,
  DirectionalScenario,
  FreshnessStatus,
  MarketMeta,
  SignalDiagnostics,
  Timeframe,
  TimeframeConfirmationDetail,
} from '../shared/types';
import { computeSignalAgeMeta } from '../lib/activeAnalysisRepository';
import { classifyAndFormatAnalysisError } from '../lib/analysisController';
import { formatPrice, formatTargetRiskReward } from '../lib/formatters';
import {
  MIN_HYPOTHETICAL_QUALITY_SCORE,
  resolveWinningHypotheticalDirection,
} from '../lib/positionTool';
import {
  DEFAULT_TIMEZONE,
  formatDateTimeInTimezone,
  getTimezoneDisplayMeta,
} from '../lib/timezones';

interface SignalCardProps {
  meta: MarketMeta;
  timeframe: Timeframe;
  signal: AiSignalResult | null;
  liveSpotPrice?: number | null;
  feedFreshness?: FreshnessStatus;
  lastMarketUpdateAt?: number | null;
  previewDirection?: 'BUY' | 'SELL' | null;
  onSelectPreviewDirection?: (dir: 'BUY' | 'SELL') => void;
  timezone?: string;
  analyzing: boolean;
  canAnalyze: boolean;
  connectionError?: string;
  analysisError: string | null;
  onRunAnalysis: () => void;
  onOpenFullAnalysis?: () => void;
}

function deriveFallbackWaitReasons(sig: AiSignalResult): string[] {
  if (sig.waitReasons && sig.waitReasons.length > 0) {
    return sig.waitReasons;
  }
  const primary = sig.multiTimeframe[0];
  const reasons: string[] = [];
  for (let i = 1; i < sig.multiTimeframe.length; i++) {
    const htf = sig.multiTimeframe[i];
    if (
      primary &&
      primary.trend !== 'NEUTRAL' &&
      htf.trend !== 'NEUTRAL' &&
      primary.trend !== htf.trend
    ) {
      reasons.push(
        `${primary.timeframe} (${primary.trend}) conflicts with ${htf.timeframe} (${htf.trend}).`,
      );
    } else if (htf.trend === 'NEUTRAL') {
      reasons.push(`${htf.timeframe} remains neutral (${htf.structure}).`);
    }
  }
  if (reasons.length === 0) {
    reasons.push(
      sig.marketStructure ||
        'No clear institutional displacement or high-probability OB/FVG trigger.',
    );
  }
  return reasons;
}

function getTrendColor(trend: string, available = true): string {
  if (!available) return 'text-[#F97316]';
  if (trend === 'BULLISH') return 'text-[#22C55E]';
  if (trend === 'BEARISH') return 'text-[#EF4444]';
  return 'text-[#E5C158]';
}

function formatSpacedRatio(rr: string): string {
  return rr.replace(/^1:/, '1 : ');
}

function resolveSignalDiagnostics(sig: AiSignalResult): SignalDiagnostics {
  if (sig.diagnostics) return sig.diagnostics;
  const buyScore = sig.buyScenario?.score ?? sig.buyScore ?? 0;
  const sellScore = sig.sellScenario?.score ?? sig.sellScore ?? 0;
  const leadingDirection: 'BUY' | 'SELL' | 'TIE' =
    buyScore > sellScore ? 'BUY' : sellScore > buyScore ? 'SELL' : 'TIE';
  const leadingRawScore =
    sig.signal === 'BUY'
      ? buyScore
      : sig.signal === 'SELL'
        ? sellScore
        : Math.max(buyScore, sellScore);
  const refScenario =
    sig.signal === 'BUY'
      ? sig.buyScenario
      : sig.signal === 'SELL'
        ? sig.sellScenario
        : sellScore > buyScore
          ? sig.sellScenario
          : sig.buyScenario;
  const checks = refScenario?.gateChecks ?? [];
  const passed = checks.filter((g) => g.passed);
  const failed = checks.filter((g) => !g.passed);
  const fallbackWait =
    sig.signal === 'WAIT'
      ? sig.waitReasons?.[0] ??
        sig.conflictExplanation ??
        'Confirmation gates incomplete — standing aside.'
      : null;

  return {
    buyScore,
    sellScore,
    leadingDirection,
    leadingRawScore,
    setupQuality: sig.confidence,
    setupQualityCapped: sig.signal === 'WAIT' && leadingRawScore > sig.confidence,
    confirmationThreshold: 68,
    mtfAlignmentScore: sig.mtfReport?.alignmentScore ?? sig.confidence,
    mtfOverallBias: sig.mtfReport?.overallDirectionalBias ?? 'NEUTRAL',
    higherTimeframeBias: sig.mtfReport?.higherTimeframeBias ?? 'NEUTRAL',
    lowerTimeframeDirection: sig.mtfReport?.lowerTimeframeDirection ?? 'NEUTRAL',
    dataFreshness: sig.dataStatus,
    missingTimeframes: sig.mtfReport?.missingTimeframes ?? [],
    staleTimeframes: sig.mtfReport?.staleTimeframes ?? [],
    conditionsPassed: passed,
    conditionsFailed: failed,
    exactWaitReason: fallbackWait,
  };
}

function SetupQualityGauge({
  score,
  tone,
}: {
  score: number;
  tone: 'BUY' | 'SELL' | 'WAIT';
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  const strokeColor =
    tone === 'BUY' ? '#22C55E' : tone === 'SELL' ? '#EF4444' : '#E5C158';
  const textColor =
    tone === 'BUY'
      ? 'text-[#22C55E]'
      : tone === 'SELL'
        ? 'text-[#EF4444]'
        : 'text-[#E5C158]';

  return (
    <div className="flex flex-col items-center py-3">
      <div className="text-xs font-medium text-[#D1D5DB]">Setup Quality</div>
      <div className="mt-2 flex items-center justify-center gap-3.5">
        <svg
          width="48"
          height="48"
          viewBox="0 0 48 48"
          className="-rotate-90 shrink-0"
          aria-hidden="true"
        >
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke="#1A1F2B"
            strokeWidth="5.5"
          />
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <div className={`font-mono text-2xl font-extrabold tabular-nums ${textColor}`}>
          {clamped}/100
        </div>
      </div>
    </div>
  );
}

function renderBiasIndicator(trend?: 'BULLISH' | 'BEARISH' | 'NEUTRAL', available = true) {
  if (!available) {
    return <span className="font-mono text-xs font-bold text-[#F97316]">N/A</span>;
  }
  if (trend === 'BULLISH') {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#22C55E]">
        <span aria-hidden="true" className="text-[10px]">▲</span>
        <span>BULLISH</span>
      </span>
    );
  }
  if (trend === 'BEARISH') {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#EF4444]">
        <span aria-hidden="true" className="text-[10px]">▼</span>
        <span>BEARISH</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#E5C158]">
      <span aria-hidden="true" className="text-[10px]">●</span>
      <span>NEUTRAL</span>
    </span>
  );
}

function renderConfirmationIndicator(detail?: TimeframeConfirmationDetail) {
  if (!detail) {
    return <span className="font-mono text-xs font-bold text-[#9CA3AF]">PENDING</span>;
  }
  if (detail.status === 'ALIGNED') {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#22C55E]">
        <Check className="h-3.5 w-3.5" />
        <span>CONFIRMED</span>
      </span>
    );
  }
  if (detail.status === 'CONFLICT' || detail.status === 'STALE') {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#EF4444]">
        <X className="h-3.5 w-3.5" />
        <span>{detail.status === 'STALE' ? 'STALE' : 'CONFLICT'}</span>
      </span>
    );
  }
  if (detail.status === 'UNAVAILABLE') {
    return <span className="font-mono text-xs font-bold text-[#F97316]">N/A</span>;
  }
  return (
    <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#E5C158]">
      <span aria-hidden="true" className="text-[10px]">●</span>
      <span>NEUTRAL</span>
    </span>
  );
}

export function SignalCard({
  meta,
  timeframe,
  signal,
  liveSpotPrice = null,
  feedFreshness = 'LIVE',
  lastMarketUpdateAt = null,
  previewDirection,
  onSelectPreviewDirection,
  timezone = DEFAULT_TIMEZONE,
  analyzing,
  canAnalyze,
  connectionError,
  analysisError,
  onRunAnalysis,
  onOpenFullAnalysis,
}: SignalCardProps) {
  const [panelOpen, setPanelOpen] = useState(true);
  const [showTransparencyDrawer, setShowTransparencyDrawer] = useState(false);
  const [showScoringBreakdown, setShowScoringBreakdown] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const activeSignal =
    signal && signal.symbol === meta.symbol && signal.timeframe === timeframe
      ? signal
      : null;

  const formattedError = analysisError
    ? classifyAndFormatAnalysisError(undefined, analysisError)
    : null;

  const ageMeta = computeSignalAgeMeta(activeSignal, nowMs);

  const isWaitSignal = activeSignal?.signal === 'WAIT';
  const chartHypotheticalDir: 'BUY' | 'SELL' | null =
    activeSignal && isWaitSignal
      ? resolveWinningHypotheticalDirection(activeSignal)
      : null;

  const buyScore = activeSignal?.buyScenario?.score ?? activeSignal?.buyScore ?? null;
  const sellScore = activeSignal?.sellScenario?.score ?? activeSignal?.sellScore ?? null;

  const isStaleOrInvalid = Boolean(
    activeSignal &&
      (activeSignal.dataStatus === 'STALE' || activeSignal.dataStatus === 'UNAVAILABLE'),
  );

  const hasChartScenario = Boolean(
    activeSignal &&
      activeSignal.setupAvailable &&
      !isStaleOrInvalid &&
      (!isWaitSignal || chartHypotheticalDir !== null),
  );

  const effectivePreviewDir: 'BUY' | 'SELL' =
    activeSignal?.signal === 'BUY' || activeSignal?.signal === 'SELL'
      ? activeSignal.signal
      : chartHypotheticalDir ??
        previewDirection ??
        ((sellScore ?? 0) > (buyScore ?? 0) ? 'SELL' : 'BUY');

  useEffect(() => {
    if (!onSelectPreviewDirection) return;
    if (isWaitSignal && chartHypotheticalDir && previewDirection !== chartHypotheticalDir) {
      onSelectPreviewDirection(chartHypotheticalDir);
    }
  }, [chartHypotheticalDir, isWaitSignal, onSelectPreviewDirection, previewDirection]);

  const selectedScenario: DirectionalScenario | null = (() => {
    if (!activeSignal) return null;
    if (effectivePreviewDir === 'BUY' && activeSignal.buyScenario) {
      return activeSignal.buyScenario;
    }
    if (effectivePreviewDir === 'SELL' && activeSignal.sellScenario) {
      return activeSignal.sellScenario;
    }
    return null;
  })();

  const waitReasons =
    activeSignal && isWaitSignal ? deriveFallbackWaitReasons(activeSignal) : [];

  const displayEntryZone = selectedScenario?.entryZone ?? activeSignal?.entryZone;
  const displaySl = selectedScenario?.stopLoss ?? activeSignal?.stopLoss ?? 0;
  const displayTps = selectedScenario?.takeProfits ?? activeSignal?.takeProfits;
  const displayInvalidationLevel =
    selectedScenario?.invalidationLevel ?? activeSignal?.invalidationLevel ?? null;
  const displayInvalidationReason =
    selectedScenario?.invalidationReason ?? activeSignal?.invalidationReason ?? '';
  const displayBreakdown =
    selectedScenario?.confidenceBreakdown ?? activeSignal?.confidenceBreakdown ?? [];

  const h4Row = activeSignal?.multiTimeframe.find((m) => m.timeframe === 'H4');
  const h1Row = activeSignal?.multiTimeframe.find((m) => m.timeframe === 'H1');
  const h4Detail = activeSignal?.confirmationDetails?.h4;
  const h1Detail = activeSignal?.confirmationDetails?.h1;
  const m15Detail = activeSignal?.confirmationDetails?.m15;
  const m5Detail = activeSignal?.confirmationDetails?.m5;
  const m1Detail = activeSignal?.confirmationDetails?.m1;

  const resolvedCurrentPrice = liveSpotPrice ?? activeSignal?.currentPrice ?? null;
  const analyzedPrice = activeSignal?.analyzedPrice ?? activeSignal?.currentPrice ?? null;

  return (
    <aside className="flex flex-col rounded-xl border border-[#D4AF37]/45 bg-[#080A0E] shadow-[0_0_24px_rgba(212,175,55,0.06)]">
      {/* Reference-style Gold Bot Header + Collapse Toggle */}
      <div className="flex items-center justify-between gap-2 border-b border-[#D4AF37]/25 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#D4AF37]/35 bg-[#D4AF37]/10 text-[#E5C158]">
            <Bot className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate font-display text-sm font-bold tracking-tight text-[#E5C158]">
              AI Position Analysis
            </h2>
            <p className="truncate font-mono text-[10px] text-[#9CA3AF]">
              {meta.symbol} · {timeframe} · SMC / MTF
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onRunAnalysis}
            disabled={!canAnalyze || analyzing}
            aria-busy={analyzing}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#D4AF37]/45 bg-[#D4AF37]/12 px-2.5 py-1 text-[11px] font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/20 disabled:cursor-not-allowed disabled:border-[#1E2430] disabled:bg-transparent disabled:text-[#6B7280]"
          >
            {analyzing ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Analyzing</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3 w-3" />
                <span>Analyze</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            aria-expanded={panelOpen}
            aria-label={panelOpen ? 'Collapse AI Position Analysis' : 'Expand AI Position Analysis'}
            className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-md text-[#E5C158] transition-colors hover:bg-[#D4AF37]/10"
          >
            {panelOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {panelOpen && (
        <div className="flex flex-1 flex-col px-4 pb-4">
          {!canAnalyze ? (
            <div className="flex flex-1 flex-col justify-between gap-4 py-4">
              <div className="rounded-lg border border-[#D4AF37]/40 bg-[#1B1506] px-4 py-3 text-center">
                <div className="inline-flex items-center gap-2 font-display text-xl font-extrabold tracking-wide text-[#E5C158]">
                  <PauseCircle className="h-5 w-5" />
                  <span>WAIT — NO TRADE</span>
                </div>
                <div className="mt-1 font-mono text-[10px] font-semibold text-[#EF4444]">
                  LIVE DATA UNAVAILABLE
                </div>
              </div>

              <div className="space-y-1.5 text-xs leading-relaxed">
                <p className="font-semibold text-[#FCA5A5]">Connection Error</p>
                <p className="text-[#D1D5DB]">
                  {connectionError ??
                    'Twelve Data connection failed. Signal remains at WAIT — NO TRADE until live market data is restored.'}
                </p>
              </div>
            </div>
          ) : analyzing && !activeSignal ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-14 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-[#D4AF37]" />
              <div className="space-y-1.5">
                <p className="font-mono text-xs font-bold tracking-wider text-[#E5C158]">
                  ANALYZING LIVE SNAPSHOT
                </p>
                <p className="text-sm font-medium text-[#F3F4F6]">
                  Evaluating Independent BUY &amp; SELL Setups
                </p>
                <p className="max-w-xs text-xs leading-relaxed text-[#9CA3AF]">
                  Computing D1–M1 bias, Liquidity, OB/FVG, and M15/M5/M1 confirmation gates.
                </p>
              </div>
            </div>
          ) : formattedError && !activeSignal ? (
            <div className="flex flex-1 flex-col justify-between gap-4 py-5">
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center gap-2 font-mono text-sm font-bold text-[#FCA5A5]">
                  <AlertCircle className="h-4 w-4 shrink-0 text-[#EF4444]" />
                  <span>{formattedError.title.toUpperCase()}</span>
                </div>
                <p className="leading-relaxed text-[#E5E7EB]">{formattedError.message}</p>
                <p className="text-[11px] text-[#9CA3AF]">
                  No new trade signal was generated. Fix the condition above or retry when live verification succeeds.
                </p>
              </div>
              <button
                type="button"
                onClick={onRunAnalysis}
                disabled={!canAnalyze || analyzing}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#060709] transition-colors hover:bg-[#E5C158] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Retry Live Analysis
              </button>
            </div>
          ) : !activeSignal ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[#D4AF37]/35 bg-[#D4AF37]/10 text-[#E5C158]">
                <Bot className="h-5 w-5" />
              </div>
              <p className="text-sm font-semibold text-[#F3F4F6]">
                Ready to Analyze {meta.symbol} ({timeframe})
              </p>
              <p className="max-w-xs text-xs leading-relaxed text-[#9CA3AF]">
                Capture a synchronized D1–M1 snapshot, score BUY and SELL setups independently, and anchor the Position Box to the live candle.
              </p>
              <button
                type="button"
                onClick={onRunAnalysis}
                disabled={!canAnalyze || analyzing}
                className="mt-1 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-gradient-to-b from-[#F0CF6B] to-[#C89B2B] px-4 py-2 text-xs font-extrabold text-[#060709] shadow-[0_0_16px_rgba(212,175,55,0.24)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Run AI Analysis
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#1A1F2B]">
              {analyzing && (
                <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#1B1506] px-3 py-2 text-[11px] text-[#FDE68A]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E5C158]" />
                  <span>
                    Updating live snapshot... Preserving your active valid signal until validation completes.
                  </span>
                </div>
              )}

              {!analyzing && formattedError && (
                <div
                  role="alert"
                  className="mt-3 space-y-1.5 rounded-lg border border-[#EF4444]/45 bg-[#24080C] px-3 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-[#FCA5A5]">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
                      <span>{formattedError.title.toUpperCase()}</span>
                    </div>
                    <button
                      type="button"
                      onClick={onRunAnalysis}
                      disabled={!canAnalyze || analyzing}
                      className="rounded border border-[#D4AF37]/45 bg-[#D4AF37]/15 px-2 py-0.5 font-mono text-[10px] font-bold text-[#E5C158] hover:bg-[#D4AF37]/25 disabled:opacity-50"
                    >
                      Retry
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#E5E7EB]">
                    {formattedError.message}
                  </p>
                  <p className="font-mono text-[10px] text-[#FDE68A]/90">
                    Previous valid analysis preserved below — not a new live signal.
                  </p>
                </div>
              )}

              {/* 1. Reference Verdict Banner + Setup Quality SVG Ring Gauge */}
              <div className="pt-3.5">
                {activeSignal.signal === 'BUY' ? (
                  <div className="flex items-center justify-center gap-2.5 rounded-lg border border-[#22C55E]/35 bg-[#052312] px-4 py-2.5">
                    <span aria-hidden="true" className="text-xl leading-none text-[#22C55E]">
                      ▲
                    </span>
                    <span className="font-display text-2xl font-extrabold tracking-wider text-[#22C55E]">
                      BUY
                    </span>
                  </div>
                ) : activeSignal.signal === 'SELL' ? (
                  <div className="flex items-center justify-center gap-2.5 rounded-lg border border-[#EF4444]/35 bg-[#24080C] px-4 py-2.5">
                    <span aria-hidden="true" className="text-xl leading-none text-[#EF4444]">
                      ▼
                    </span>
                    <span className="font-display text-2xl font-extrabold tracking-wider text-[#EF4444]">
                      SELL
                    </span>
                  </div>
                ) : (
                  <div className="rounded-lg border border-[#D4AF37]/40 bg-[#1B1506] px-4 py-2.5 text-center">
                    <div className="flex items-center justify-center gap-2">
                      <PauseCircle className="h-5 w-5 text-[#E5C158]" />
                      <span className="font-display text-xl font-extrabold tracking-wide text-[#E5C158]">
                        WAIT — NO TRADE
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]/80">
                      {isStaleOrInvalid
                        ? 'STALE / UNVERIFIED MARKET SNAPSHOT'
                        : chartHypotheticalDir
                          ? `HYPOTHETICAL ${chartHypotheticalDir} SHOWN · NOT ACTIVE`
                          : 'STANDBY — NO QUALIFYING CHART SETUP'}
                    </div>
                  </div>
                )}

                <SetupQualityGauge
                  score={activeSignal.confidence}
                  tone={activeSignal.signal}
                />
              </div>

              {/* 2. Centered Market Price + Stale/Old Analysis & Live Feed Status */}
              <div className="py-3 text-center">
                <div className="flex items-center justify-center gap-2 text-xs font-medium text-[#D1D5DB]">
                  <span>Current Market Price</span>
                  <span
                    className={`font-mono text-[10px] font-bold ${
                      feedFreshness === 'LIVE'
                        ? 'text-[#22C55E]'
                        : feedFreshness === 'DELAYED'
                          ? 'text-[#E5C158]'
                          : 'text-[#EF4444]'
                    }`}
                  >
                    · {feedFreshness}
                  </span>
                </div>
                <div className="mt-1 font-mono text-2xl font-extrabold tracking-tight text-[#F9FAFB] tabular-nums">
                  {formatPrice(resolvedCurrentPrice, meta.symbol)}
                </div>

                {(ageMeta.isOldAnalysis || Boolean(formattedError)) && (
                  <div className="mt-1.5 inline-flex items-center gap-1.5 rounded border border-[#F59E0B]/45 bg-[#F59E0B]/10 px-2 py-0.5 font-mono text-[10px] font-bold text-[#FDE68A]">
                    <Clock className="h-3 w-3 text-[#F59E0B]" />
                    <span>
                      {ageMeta.isOldAnalysis ? 'OLD ANALYSIS' : 'PREVIOUS VALID ANALYSIS'}
                      {ageMeta.ageLabel ? ` · ${ageMeta.ageLabel}` : ''} · Snapshot:{' '}
                      {activeSignal.dataStatus}
                    </span>
                  </div>
                )}

                <div className="mt-1.5 flex flex-col items-center gap-0.5 font-mono text-[10px] text-[#9CA3AF] tabular-nums">
                  <div className="flex flex-wrap items-center justify-center gap-x-2">
                    {analyzedPrice !== null && (
                      <span>Analyzed Price: {formatPrice(analyzedPrice, meta.symbol)}</span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-2.5 w-2.5" />
                      Original Analysis:{' '}
                      {formatDateTimeInTimezone(
                        activeSignal.snapshotTimestamp ?? activeSignal.generatedAt,
                        timezone,
                        true,
                      )}{' '}
                      ({getTimezoneDisplayMeta(timezone).shortLabel}) · Snapshot Data:{' '}
                      {activeSignal.dataStatus}
                    </span>
                  </div>
                  {lastMarketUpdateAt && (
                    <div>
                      Last Market Update:{' '}
                      {formatDateTimeInTimezone(lastMarketUpdateAt, timezone, true)} (
                      {getTimezoneDisplayMeta(timezone).shortLabel})
                    </div>
                  )}
                </div>
              </div>

              {/* 3. Entry / SL / TP1-3 / Risk-Reward Clean Key-Value Table */}
              <div className="py-3">
                {hasChartScenario && displayEntryZone && displayTps ? (
                  (() => {
                    const rr2 =
                      selectedScenario?.riskRewardTp2 ??
                      activeSignal.riskRewardTp2 ??
                      formatTargetRiskReward(
                        displayEntryZone.optimal,
                        displaySl,
                        displayTps.tp2,
                      );
                    return (
                      <div className="space-y-1.5 text-[13px]">
                        {isWaitSignal && (
                          <div className="mb-1.5 font-mono text-[10px] font-bold tracking-wide text-[#E5C158]">
                            HYPOTHETICAL {effectivePreviewDir} LEVELS (NOT ACTIVE)
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#D1D5DB]">Entry Price</span>
                          <span className="font-mono font-bold text-[#F9FAFB] tabular-nums">
                            {formatPrice(displayEntryZone.optimal, meta.symbol)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#D1D5DB]">Stop Loss</span>
                          <span className="font-mono font-bold text-[#FCA5A5] tabular-nums">
                            {formatPrice(displaySl, meta.symbol)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#D1D5DB]">Take Profit 1</span>
                          <span className="font-mono font-bold text-[#86EFAC] tabular-nums">
                            {formatPrice(displayTps.tp1, meta.symbol)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#D1D5DB]">Take Profit 2</span>
                          <span className="font-mono font-bold text-[#86EFAC] tabular-nums">
                            {formatPrice(displayTps.tp2, meta.symbol)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#D1D5DB]">Take Profit 3</span>
                          <span className="font-mono font-bold text-[#86EFAC] tabular-nums">
                            {formatPrice(displayTps.tp3, meta.symbol)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <span className="text-[#D1D5DB]">Risk / Reward</span>
                          <span className="font-mono font-bold text-[#F9FAFB] tabular-nums">
                            {formatSpacedRatio(rr2)}
                          </span>
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div className="space-y-1 text-xs text-[#9CA3AF]">
                    <div className="font-semibold text-[#E5C158]">
                      Standby — No Chart Position Box
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      {buyScore !== null &&
                      sellScore !== null &&
                      Math.max(buyScore, sellScore) < MIN_HYPOTHETICAL_QUALITY_SCORE
                        ? `Both BUY (${buyScore}/100) and SELL (${sellScore}/100) scored below ${MIN_HYPOTHETICAL_QUALITY_SCORE}/100.`
                        : buyScore !== null && sellScore !== null && buyScore === sellScore
                          ? `Equal Setup Quality (${buyScore}/100 vs ${sellScore}/100) — neither direction leads.`
                          : 'No valid setup passed structural & R:R safety gates.'}
                    </p>
                  </div>
                )}
              </div>

              {/* 4. Reference-Exact H4 Bias / H1 Bias / M15 Setup / M5 Structure / M1 Entry */}
              <div className="space-y-1.5 py-3 text-[13px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#D1D5DB]">H4 Bias</span>
                  {renderBiasIndicator(
                    h4Detail?.trend ?? h4Row?.trend,
                    h4Detail?.available ?? h4Row?.available ?? true,
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#D1D5DB]">H1 Bias</span>
                  {renderBiasIndicator(
                    h1Detail?.trend ?? h1Row?.trend,
                    h1Detail?.available ?? h1Row?.available ?? true,
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#D1D5DB]">M15 Setup</span>
                  {renderConfirmationIndicator(m15Detail)}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#D1D5DB]">M5 Structure</span>
                  {renderConfirmationIndicator(m5Detail)}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#D1D5DB]">M1 Entry</span>
                  {renderConfirmationIndicator(m1Detail)}
                </div>
              </div>

              {/* 5. AI Reason Block with Gold Lightbulb Icon */}
              <div className="space-y-1.5 py-3">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#E5C158]">
                  <Lightbulb className="h-4 w-4 shrink-0 text-[#E5C158]" />
                  <span>AI Reason</span>
                </div>
                <p className="text-xs leading-relaxed text-[#E5E7EB]">
                  {activeSignal.explanation}
                </p>
              </div>

              {/* 5b. Clear Signal & Confirmation Diagnostic Panel */}
              {(() => {
                const diag = resolveSignalDiagnostics(activeSignal);
                return (
                  <div className="space-y-2.5 py-3" data-testid="signal-diagnostics-panel">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold tracking-wide text-[#E5C158]">
                        DIAGNOSTIC TELEMETRY
                      </span>
                      <span
                        className={`font-mono text-[10px] font-bold ${
                          diag.dataFreshness === 'LIVE'
                            ? 'text-[#22C55E]'
                            : diag.dataFreshness === 'DELAYED'
                              ? 'text-[#E5C158]'
                              : 'text-[#EF4444]'
                        }`}
                      >
                        Freshness: {diag.dataFreshness}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#1A1F2B] bg-[#0B0E14] p-2.5 font-mono text-[11px] tabular-nums">
                      <div>
                        <div className="font-sans text-[10px] text-[#9CA3AF]">BUY Score</div>
                        <div className="font-bold text-[#22C55E]">{diag.buyScore}/100</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-[#9CA3AF]">SELL Score</div>
                        <div className="font-bold text-[#EF4444]">{diag.sellScore}/100</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-[#9CA3AF]">Setup Quality</div>
                        <div className="font-bold text-[#F9FAFB]">
                          {diag.setupQuality}/100
                          {diag.setupQualityCapped && (
                            <span className="ml-1 text-[9px] font-normal text-[#E5C158]">
                              (raw {diag.leadingRawScore})
                            </span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-[#9CA3AF]">MTF Alignment</div>
                        <div className="font-bold text-[#E5C158]">
                          {diag.mtfAlignmentScore}% · HTF {diag.higherTimeframeBias}
                        </div>
                      </div>
                    </div>

                    {(diag.missingTimeframes.length > 0 || diag.staleTimeframes.length > 0) && (
                      <div className="font-mono text-[10px] text-[#F97316]">
                        {diag.missingTimeframes.length > 0 && (
                          <div>Missing TF: {diag.missingTimeframes.join(', ')}</div>
                        )}
                        {diag.staleTimeframes.length > 0 && (
                          <div>Stale TF: {diag.staleTimeframes.join(', ')}</div>
                        )}
                      </div>
                    )}

                    {activeSignal.signal === 'WAIT' && diag.exactWaitReason && (
                      <div className="rounded-lg border border-[#D4AF37]/30 bg-[#181307] px-2.5 py-2 text-[11px] leading-snug text-[#FDE68A]">
                        <span className="font-mono text-[10px] font-bold uppercase text-[#E5C158]">
                          Exact Reason for WAIT:{' '}
                        </span>
                        <span>{diag.exactWaitReason}</span>
                      </div>
                    )}

                    {diag.conditionsFailed.length > 0 && (
                      <div className="space-y-1">
                        <div className="font-mono text-[10px] font-bold text-[#FCA5A5]">
                          Confirmation Conditions Failed ({diag.conditionsFailed.length})
                        </div>
                        <ul className="space-y-1 text-[11px]">
                          {diag.conditionsFailed.map((gate) => (
                            <li
                              key={gate.key}
                              className="flex items-start gap-1.5 text-[#FCA5A5]"
                            >
                              <X className="mt-0.5 h-3 w-3 shrink-0 text-[#EF4444]" />
                              <span>
                                <strong className="font-semibold text-[#F9FAFB]">
                                  {gate.label}:
                                </strong>{' '}
                                <span className="text-[#D1D5DB]">{gate.detail}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {diag.conditionsPassed.length > 0 && (
                      <div className="space-y-1">
                        <div className="font-mono text-[10px] font-bold text-[#86EFAC]">
                          Confirmation Conditions Passed ({diag.conditionsPassed.length})
                        </div>
                        <ul className="space-y-0.5 text-[11px]">
                          {diag.conditionsPassed.map((gate) => (
                            <li
                              key={gate.key}
                              className="flex items-start gap-1.5 text-[#D1D5DB]"
                            >
                              <Check className="mt-0.5 h-3 w-3 shrink-0 text-[#22C55E]" />
                              <span>
                                <strong className="font-medium text-[#E5E7EB]">
                                  {gate.label}:
                                </strong>{' '}
                                <span className="text-[#9CA3AF]">{gate.detail}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 6. Collapsible Deep Transparency Drawer (BUY vs SELL Quality, D1->M1 Matrix, Triggers, 7-Factor Rubric) */}
              <div className="pt-2.5 space-y-2">
                <button
                  type="button"
                  onClick={() => setShowTransparencyDrawer((v) => !v)}
                  className="flex min-h-[34px] w-full items-center justify-between text-left text-[11px] font-semibold text-[#D1D5DB] transition-colors hover:text-[#E5C158]"
                >
                  <span>
                    Detailed MTF Matrix, BUY vs SELL Scores &amp; Rubric
                  </span>
                  {showTransparencyDrawer ? (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                </button>

                {showTransparencyDrawer && (
                  <div className="space-y-3 border-t border-[#161B24] pt-3 text-xs">
                    {buyScore !== null && sellScore !== null && (
                      <div className="grid grid-cols-2 gap-4 font-mono tabular-nums">
                        <div>
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-[#22C55E]">BUY Quality</span>
                            <span className="text-[11px] font-bold text-[#F9FAFB]">
                              {buyScore}/100
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#181D27]">
                            <div
                              className="h-full bg-[#22C55E]"
                              style={{ width: `${Math.min(100, Math.max(0, buyScore))}%` }}
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-[#EF4444]">SELL Quality</span>
                            <span className="text-[11px] font-bold text-[#F9FAFB]">
                              {sellScore}/100
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#181D27]">
                            <div
                              className="h-full bg-[#EF4444]"
                              style={{ width: `${Math.min(100, Math.max(0, sellScore))}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {activeSignal.conflictExplanation && (
                      <p className="text-[11px] leading-relaxed text-[#D1D5DB]">
                        {activeSignal.conflictExplanation}
                      </p>
                    )}

                    {isWaitSignal && waitReasons.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-semibold text-[#F9FAFB]">
                          Why WAIT
                        </div>
                        <ul className="space-y-1 text-[11px] text-[#D1D5DB]">
                          {waitReasons.map((reason, idx) => (
                            <li key={idx} className="flex items-start gap-2">
                              <span
                                aria-hidden="true"
                                className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#D4AF37]"
                              />
                              <span>{reason}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {displayInvalidationLevel !== null && (
                      <div className="text-[11px] leading-relaxed">
                        <span className="font-semibold text-[#FCA5A5]">Invalidation: </span>
                        <span className="font-mono font-semibold text-[#F9FAFB] tabular-nums">
                          {formatPrice(displayInvalidationLevel, meta.symbol)}
                        </span>
                        <span className="text-[#9CA3AF]"> — {displayInvalidationReason}</span>
                      </div>
                    )}

                    <div className="space-y-1 text-[11px]">
                      <div>
                        <span className="font-mono font-bold text-[#22C55E]">BUY When: </span>
                        <span className="text-[#D1D5DB]">
                          {activeSignal.buyTriggerCondition ??
                            'Bullish BOS with HTF alignment and displacement out of a Bullish OB/FVG.'}
                        </span>
                      </div>
                      <div>
                        <span className="font-mono font-bold text-[#EF4444]">SELL When: </span>
                        <span className="text-[#D1D5DB]">
                          {activeSignal.sellTriggerCondition ??
                            'Bearish BOS after BSL sweep with HTF alignment and Bearish OB/FVG rejection.'}
                        </span>
                      </div>
                    </div>

                    {/* Full D1 -> M1 Hierarchy */}
                    <div className="space-y-1.5 border-t border-[#161B24] pt-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-[#F9FAFB]">
                          D1 → M1 Hierarchy
                        </span>
                        {activeSignal.mtfReport && (
                          <span className="font-mono font-semibold text-[#E5C158] tabular-nums">
                            Alignment {activeSignal.mtfReport.alignmentScore}%
                          </span>
                        )}
                      </div>
                      {activeSignal.multiTimeframe.map((mtf) => (
                        <div
                          key={mtf.timeframe}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="w-8 shrink-0 font-mono font-bold text-[#F3F4F6]">
                              {mtf.timeframe}
                            </span>
                            <span className="truncate text-[#9CA3AF]">{mtf.structure}</span>
                          </div>
                          <span
                            className={`shrink-0 font-mono font-semibold ${getTrendColor(
                              mtf.trend,
                              mtf.available,
                            )}`}
                          >
                            {mtf.available === false ? 'N/A' : mtf.trend}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* 7-Factor Rubric */}
                    {displayBreakdown.length > 0 && (
                      <div className="border-t border-[#161B24] pt-2">
                        <button
                          type="button"
                          onClick={() => setShowScoringBreakdown((v) => !v)}
                          className="flex min-h-[30px] w-full items-center justify-between text-left text-[11px] font-medium text-[#D1D5DB] hover:text-[#E5C158]"
                        >
                          <span>
                            {effectivePreviewDir} 7-Factor Rubric (
                            {selectedScenario?.score ?? activeSignal.confidence}/100)
                          </span>
                          {showScoringBreakdown ? (
                            <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </button>

                        {showScoringBreakdown && (
                          <div className="mt-1.5 space-y-1.5 text-[11px]">
                            {displayBreakdown.map((item) => (
                              <div key={item.factor} className="space-y-0.5 pt-1">
                                <div className="flex items-center justify-between font-mono tabular-nums">
                                  <span className="font-sans font-medium text-[#E5E7EB]">
                                    {item.factor}
                                  </span>
                                  <span className="text-[#E5C158]">
                                    {item.score}/{item.maxScore}
                                  </span>
                                </div>
                                <div className="text-[10px] text-[#9CA3AF]">{item.detail}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {onOpenFullAnalysis && (
                      <button
                        type="button"
                        onClick={onOpenFullAnalysis}
                        className="min-h-[38px] w-full rounded-lg border border-[#D4AF37]/35 bg-[#0C0F15] px-3 py-2 text-xs font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/15"
                      >
                        View Full SMC &amp; ICT Breakdown
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
