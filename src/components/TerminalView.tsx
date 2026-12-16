import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Layers,
  Loader2,
  PauseCircle,
  Radio,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type {
  AiSignalResult,
  BacktestSummary,
  CandlesApiResponse,
  ChartPositionDrawing,
  FreshnessStatus,
  MarketSymbol,
  StreamStatus,
  StreamStatusResponse,
  Timeframe,
} from '../shared/types';
import {
  MARKETS_LIST,
  MARKET_META_MAP,
  TIMEFRAMES,
  type ChartOverlayToggles,
} from '../lib/constants';
import {
  formatDateTimeShort,
  formatPrice,
  formatSignedChange,
  formatStreamBadge,
  formatTargetRiskReward,
  formatTimestampUtc,
} from '../lib/formatters';
import { resolveWinningHypotheticalDirection } from '../lib/positionTool';
import {
  DEFAULT_TIMEZONE,
  computeCandleCountdown,
  formatTimeInTimezone,
  getTimezoneDisplayMeta,
  getTimezoneOffsetLabel,
} from '../lib/timezones';
import { ChartErrorBoundary } from './ChartErrorBoundary';
import { LiveUnavailableBanner } from './LiveUnavailableBanner';
import { SignalCard } from './SignalCard';
import { TimezoneSelector } from './TimezoneSelector';
import { TradingChart } from './TradingChart';

interface TerminalViewProps {
  symbol: MarketSymbol;
  timeframe: Timeframe;
  marketData: CandlesApiResponse | null;
  freshness: FreshnessStatus;
  activeStreamStatus?: StreamStatus;
  streamStatus?: StreamStatusResponse | null;
  loading: boolean;
  lastLatencyMs?: number | null;
  autoRefresh: boolean;
  isPageHidden: boolean;
  cooldownRemainingSec: number;
  timezone?: string;
  toggles: ChartOverlayToggles;
  activeSignal: AiSignalResult | null;
  positionDrawings: ChartPositionDrawing[];
  signalHistory: AiSignalResult[];
  backtest: BacktestSummary | null;
  runningBacktest: boolean;
  backtestError: string | null;
  evaluatingOutcomes: boolean;
  analyzing: boolean;
  analysisError: string | null;
  chartOnly?: boolean;
  onEnterChartOnly?: () => void;
  onExitChartOnly?: () => void;
  onSelectSymbol: (symbol: MarketSymbol) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onSelectTimezone: (tz: string) => void;
  onToggleAutoRefresh: () => void;
  onRefresh: () => void;
  onToggleOverlay: (key: keyof ChartOverlayToggles) => void;
  onRunAnalysis: () => void;
  onOpenFullAnalysis: () => void;
  onOpenSignalsView: () => void;
  onEvaluateOutcomes: () => void;
  onRunBacktest: () => void;
  onLoadSignalInTerminal: (sig: AiSignalResult) => void;
  onUpdatePositionDrawing: (updated: ChartPositionDrawing) => void;
  onDeletePositionDrawing: (id: string) => void;
  onResetPositionDrawing: (id: string) => void;
}

const INDICATOR_CONTROLS: { key: keyof ChartOverlayToggles; label: string }[] = [
  { key: 'ema20', label: 'EMA 20' },
  { key: 'ema50', label: 'EMA 50' },
  { key: 'ema200', label: 'EMA 200' },
  { key: 'rsi', label: 'RSI' },
  { key: 'macd', label: 'MACD' },
  { key: 'volume', label: 'Volume' },
];

const OVERLAY_CONTROLS: { key: keyof ChartOverlayToggles; label: string }[] = [
  { key: 'positionTool', label: 'Position Box' },
  { key: 'signals', label: 'Signals & SL/TP' },
  { key: 'supportResistance', label: 'S/R & BOS' },
  { key: 'fairValueGaps', label: 'FVG' },
  { key: 'orderBlocks', label: 'Order Blocks' },
  { key: 'liquidityZones', label: 'Liquidity' },
];

function GoldBullionIcon() {
  return (
    <svg viewBox="0 0 32 24" className="h-5 w-7 shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id="bullionGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="55%" stopColor="#E5C158" />
          <stop offset="100%" stopColor="#9A6F0C" />
        </linearGradient>
      </defs>
      {/* Top ingot */}
      <polygon
        points="11,3 21,3 23,9 9,9"
        fill="url(#bullionGrad)"
        stroke="#78530A"
        strokeWidth="0.8"
      />
      {/* Bottom left ingot */}
      <polygon
        points="4,11 14,11 16,18 2,18"
        fill="url(#bullionGrad)"
        stroke="#78530A"
        strokeWidth="0.8"
      />
      {/* Bottom right ingot */}
      <polygon
        points="18,11 28,11 30,18 16,18"
        fill="url(#bullionGrad)"
        stroke="#78530A"
        strokeWidth="0.8"
      />
    </svg>
  );
}

export function TerminalView({
  symbol,
  timeframe,
  marketData,
  freshness,
  activeStreamStatus,
  streamStatus,
  loading,
  lastLatencyMs = null,
  autoRefresh,
  isPageHidden,
  cooldownRemainingSec,
  timezone = DEFAULT_TIMEZONE,
  toggles,
  activeSignal,
  positionDrawings,
  signalHistory,
  backtest,
  runningBacktest,
  backtestError,
  evaluatingOutcomes,
  analyzing,
  analysisError,
  chartOnly = false,
  onEnterChartOnly,
  onExitChartOnly,
  onSelectSymbol,
  onSelectTimeframe,
  onSelectTimezone,
  onToggleAutoRefresh,
  onRefresh,
  onToggleOverlay,
  onRunAnalysis,
  onOpenFullAnalysis,
  onOpenSignalsView,
  onEvaluateOutcomes,
  onRunBacktest,
  onLoadSignalInTerminal,
  onUpdatePositionDrawing,
  onDeletePositionDrawing,
  onResetPositionDrawing,
}: TerminalViewProps) {
  const [previewDirection, setPreviewDirection] = useState<'BUY' | 'SELL' | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [symbolMenuOpen, setSymbolMenuOpen] = useState(false);
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState(false);
  const symbolMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPreviewDirection(null);
  }, [activeSignal?.id, symbol, timeframe]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!symbolMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (symbolMenuRef.current && !symbolMenuRef.current.contains(e.target as Node)) {
        setSymbolMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSymbolMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [symbolMenuOpen]);

  const meta = MARKET_META_MAP[symbol];
  const available = Boolean(marketData?.available && marketData.candles.length > 0);
  const candles = marketData?.candles ?? [];
  const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  const quote = marketData?.quote ?? null;
  const unifiedPrice = lastCandle ? lastCandle.close : quote?.price ?? null;
  const hasVolume = Boolean(marketData?.hasVolume);
  const diagnostics = marketData?.diagnostics;
  const symbolStreamInfo = streamStatus?.symbols.find((s) => s.symbol === symbol);
  const effectiveStreamStatus =
    activeStreamStatus ?? symbolStreamInfo?.status ?? diagnostics?.streamStatus;
  const badge = formatStreamBadge(effectiveStreamStatus, freshness);
  const countdown = useMemo(
    () =>
      available && candles.length > 0
        ? computeCandleCountdown({ nowMs, timeframe, candles })
        : null,
    [available, candles, nowMs, timeframe],
  );
  const tzMeta = getTimezoneDisplayMeta(timezone);
  const tzOffset = getTimezoneOffsetLabel(timezone, nowMs);

  const matchingSignal =
    activeSignal && activeSignal.symbol === symbol && activeSignal.timeframe === timeframe
      ? activeSignal
      : null;

  const smc = matchingSignal?.overlays ?? marketData?.smcPreview ?? null;

  const isWaitSignal = matchingSignal?.signal === 'WAIT';
  const hypDir =
    matchingSignal && isWaitSignal
      ? resolveWinningHypotheticalDirection(matchingSignal)
      : null;
  const setupScenario = (() => {
    if (!matchingSignal || !matchingSignal.setupAvailable) return null;
    if (
      matchingSignal.dataStatus === 'STALE' ||
      matchingSignal.dataStatus === 'UNAVAILABLE'
    ) {
      return null;
    }
    const dir =
      matchingSignal.signal === 'BUY' || matchingSignal.signal === 'SELL'
        ? matchingSignal.signal
        : hypDir;
    if (dir === 'BUY' && matchingSignal.buyScenario) return matchingSignal.buyScenario;
    if (dir === 'SELL' && matchingSignal.sellScenario) return matchingSignal.sellScenario;
    return null;
  })();

  const actionableSignals = useMemo(
    () => signalHistory.filter((s) => s.signal !== 'WAIT'),
    [signalHistory],
  );
  const resolvedForward = useMemo(
    () =>
      actionableSignals.filter(
        (s) =>
          s.outcome === 'TP1_HIT' ||
          s.outcome === 'TP2_HIT' ||
          s.outcome === 'TP3_HIT' ||
          s.outcome === 'SL_HIT',
      ),
    [actionableSignals],
  );
  const forwardWins = useMemo(
    () => resolvedForward.filter((s) => s.outcome !== 'SL_HIT'),
    [resolvedForward],
  );
  const forwardWinRate =
    resolvedForward.length > 0
      ? Math.round((forwardWins.length / resolvedForward.length) * 1000) / 10
      : null;

  const recentSignals = signalHistory.slice(0, 5);

  // Real telemetry strings for the 5 bottom status cards
  const marketCardValue = !available
    ? 'Offline'
    : freshness === 'LIVE'
      ? 'Live'
      : freshness === 'DELAYED'
        ? 'Delayed'
        : 'Stale';
  const marketCardColor = !available
    ? 'text-[#EF4444]'
    : freshness === 'LIVE'
      ? 'text-[#22C55E]'
      : 'text-[#F59E0B]';

  const providerCardValue = available
    ? diagnostics?.provider ?? 'Twelve Data'
    : 'Unavailable';

  const latencyCardValue =
    available && lastLatencyMs !== null ? `${lastLatencyMs}ms` : '—';

  const healthCardValue = !available
    ? 'Unavailable'
    : cooldownRemainingSec > 0
      ? `Cooldown ${cooldownRemainingSec}s`
      : effectiveStreamStatus === 'RECONNECTING'
        ? 'Reconnecting'
        : freshness === 'STALE'
          ? 'Degraded'
          : 'Healthy';
  const healthCardColor = !available
    ? 'text-[#EF4444]'
    : cooldownRemainingSec > 0 || freshness === 'STALE'
      ? 'text-[#F59E0B]'
      : 'text-[#22C55E]';

  return (
    <div className={chartOnly ? 'h-full w-full' : 'space-y-3.5'}>
      {/* 1. Reference Top Control Bar: Gold Instrument Dropdown + Timeframes + Live Controls */}
      {!chartOnly && (
        <section
          aria-label="Instrument and timeframe controls"
          className="flex flex-col gap-2.5 rounded-xl border border-[#D4AF37]/30 bg-[#080A0E] px-3.5 py-2.5 lg:flex-row lg:items-center lg:justify-between"
        >
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Instrument Dropdown with Gold Bullion SVG */}
          <div ref={symbolMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setSymbolMenuOpen((v) => !v)}
              aria-haspopup="listbox"
              aria-expanded={symbolMenuOpen}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#0C0F14] px-3 py-1.5 text-left transition-colors hover:border-[#E5C158] focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
            >
              <GoldBullionIcon />
              <span className="font-display text-sm font-extrabold tracking-wide text-[#F9FAFB]">
                {meta.symbol}
              </span>
              {available && unifiedPrice !== null && (
                <span className="hidden font-mono text-xs font-semibold text-[#E5C158] tabular-nums sm:inline">
                  {formatPrice(unifiedPrice, symbol)}
                </span>
              )}
              <ChevronDown className="h-4 w-4 text-[#D4AF37]" />
            </button>

            {symbolMenuOpen && (
              <div
                role="listbox"
                aria-label="Select Market Symbol"
                className="absolute top-full left-0 z-50 mt-1.5 w-[270px] rounded-xl border border-[#D4AF37]/45 bg-[#080A0E] p-1.5 shadow-2xl"
              >
                {MARKETS_LIST.map((m) => {
                  const selected = m.symbol === symbol;
                  return (
                    <button
                      key={m.symbol}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectSymbol(m.symbol);
                        setSymbolMenuOpen(false);
                      }}
                      className={`flex min-h-[42px] w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-[#D4AF37]/15 text-[#E5C158]'
                          : 'text-[#D1D5DB] hover:bg-[#12161F]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-[#F9FAFB]">
                          {m.symbol}{' '}
                          <span className="font-sans text-[10px] font-normal text-[#9CA3AF]">
                            · {m.category}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-[#9CA3AF]">{m.name}</div>
                      </div>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#E5C158]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Segmented Timeframes (M1, M5, M15, M30, H1, H4, D1) */}
          <div
            role="group"
            aria-label="Timeframe Selector"
            className="flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5"
          >
            {TIMEFRAMES.map((tf) => {
              const active = tf === timeframe;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onSelectTimeframe(tf)}
                  className={`min-h-[38px] min-w-[46px] shrink-0 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold transition-all focus-visible:outline-2 focus-visible:outline-[#D4AF37] ${
                    active
                      ? 'border-[#E5C158] bg-[#D4AF37]/15 text-[#FDE68A] shadow-[0_0_12px_rgba(212,175,55,0.22)]'
                      : 'border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] hover:border-[#D4AF37]/45 hover:text-[#F9FAFB]'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Controls: Quote Change + Auto 30s + Timezone + Refresh */}
        <div className="flex flex-wrap items-center gap-2">
          {available && quote && quote.change !== null && quote.changePercent !== null && (
            <span
              className={`hidden font-mono text-xs font-semibold tabular-nums xl:inline ${
                quote.change >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              {formatSignedChange(quote.change, meta.decimals)} (
              {formatSignedChange(quote.changePercent, 2)}%)
            </span>
          )}

          <button
            type="button"
            onClick={onToggleAutoRefresh}
            title="30-second background polling interval. Pauses automatically when tab is hidden."
            className={`min-h-[42px] whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              autoRefresh
                ? 'border-[#D4AF37]/60 bg-[#D4AF37]/12 text-[#E5C158]'
                : 'border-[#1E2430] bg-[#0B0D12] text-[#9CA3AF] hover:border-[#D4AF37]/40 hover:text-[#F3F4F6]'
            }`}
          >
            Auto 30s:{' '}
            {!autoRefresh
              ? 'Off'
              : cooldownRemainingSec > 0
                ? `Cooldown ${cooldownRemainingSec}s`
                : isPageHidden
                  ? 'Paused'
                  : 'On'}
          </button>

          <TimezoneSelector timezone={timezone} onSelectTimezone={onSelectTimezone} />

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh live market data"
            className="inline-flex min-h-[42px] min-w-[42px] items-center justify-center rounded-lg border border-[#1E2430] bg-[#0B0D12] px-3 text-xs font-medium text-[#D1D5DB] transition-colors hover:border-[#D4AF37]/60 hover:text-[#E5C158] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${loading ? 'animate-spin text-[#D4AF37]' : ''}`}
            />
          </button>
        </div>
        </section>
      )}

      {!chartOnly && !available && !loading && (
        <LiveUnavailableBanner error={marketData?.error} onRetry={onRefresh} />
      )}

      {/* 2. Reference Indicator & Overlay Toggle Bar */}
      {!chartOnly && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#1A1F2B] bg-[#080A0E] px-3 py-2">
          <span className="mr-1 shrink-0 rounded-md border border-[#1E2430] bg-[#0C0F14] px-2.5 py-1.5 text-[11px] font-semibold text-[#D1D5DB]">
            Indicators
          </span>
        {INDICATOR_CONTROLS.map(({ key, label }) => {
          const active = toggles[key];
          const disabled = key === 'volume' && available && !hasVolume;
          return (
            <button
              key={key}
              type="button"
              disabled={disabled}
              onClick={() => onToggleOverlay(key)}
              title={
                disabled
                  ? 'Genuine volume data is unavailable for this spot feed'
                  : undefined
              }
              className={`min-h-[34px] shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-all ${
                disabled
                  ? 'cursor-not-allowed border-[#161B24] text-[#4B5563]'
                  : active
                    ? 'border-[#E5C158] bg-[#D4AF37]/15 text-[#FDE68A] shadow-[0_0_10px_rgba(212,175,55,0.18)]'
                    : 'border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] hover:border-[#D4AF37]/45 hover:text-[#F9FAFB]'
              }`}
            >
              {label}
              {disabled ? ' (N/A)' : ''}
            </button>
          );
        })}

        <span
          aria-hidden="true"
          className="mx-1 hidden h-5 w-px bg-[#1E2430] sm:inline-block"
        />

        {OVERLAY_CONTROLS.map(({ key, label }) => {
          const active = toggles[key];
          return (
            <button
              key={key}
              type="button"
              onClick={() => onToggleOverlay(key)}
              className={`min-h-[34px] shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-all ${
                active
                  ? 'border-[#E5C158] bg-[#D4AF37]/15 text-[#FDE68A] shadow-[0_0_10px_rgba(212,175,55,0.18)]'
                  : 'border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] hover:border-[#D4AF37]/45 hover:text-[#F9FAFB]'
              }`}
            >
              {label}
            </button>
          );
        })}
        </div>
      )}

      {/* 3. Hero Terminal Workspace: Dominant Candlestick Chart + AI Position Analysis */}
      <div
        className={
          chartOnly
            ? 'h-full w-full'
            : 'grid grid-cols-1 gap-3.5 xl:grid-cols-[minmax(0,1fr)_370px]'
        }
      >
        <ChartErrorBoundary onRetry={onRefresh}>
          <TradingChart
            meta={meta}
            timeframe={timeframe}
            candles={candles}
            hasVolume={hasVolume}
            indicators={marketData?.indicators ?? null}
            smcOverlay={marketData?.smcPreview ?? null}
            aiSignal={activeSignal}
            positionDrawings={positionDrawings}
            previewDirection={previewDirection}
            toggles={toggles}
            available={available}
            freshness={freshness}
            streamStatus={effectiveStreamStatus}
            timezone={timezone}
            integrityWarnings={diagnostics?.integrity?.warnings}
            loading={loading}
            analyzing={analyzing}
            error={marketData?.error}
            chartOnly={chartOnly}
            onEnterChartOnly={onEnterChartOnly}
            onExitChartOnly={onExitChartOnly}
            onSelectSymbol={onSelectSymbol}
            onSelectTimeframe={onSelectTimeframe}
            onRetry={onRefresh}
            onUpdatePositionDrawing={onUpdatePositionDrawing}
            onDeletePositionDrawing={onDeletePositionDrawing}
            onResetPositionDrawing={onResetPositionDrawing}
          />
        </ChartErrorBoundary>

        {!chartOnly && (
          <SignalCard
            meta={meta}
            timeframe={timeframe}
            signal={activeSignal}
            liveSpotPrice={unifiedPrice}
            feedFreshness={freshness}
            lastMarketUpdateAt={marketData?.lastUpdated ?? diagnostics?.receivedAt ?? null}
            previewDirection={previewDirection}
            onSelectPreviewDirection={setPreviewDirection}
            timezone={timezone}
            analyzing={analyzing}
            canAnalyze={available}
            connectionError={marketData?.error?.message}
            analysisError={analysisError}
            onRunAnalysis={onRunAnalysis}
            onOpenFullAnalysis={onOpenFullAnalysis}
          />
        )}
      </div>

      {/* 4. Reference Bottom 5-Card Status Strip (100% Real Telemetry) */}
      {!chartOnly && (
        <>
          <section
            aria-label="Live terminal telemetry strip"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
          >
        <div className="flex flex-col items-center justify-center rounded-xl border border-[#D4AF37]/35 bg-[#080A0E] px-3 py-3 text-center">
          <BarChart3 className="h-5 w-5 text-[#E5C158]" />
          <div className="mt-1.5 text-xs font-medium text-[#D1D5DB]">Market</div>
          <div className={`font-mono text-sm font-bold ${marketCardColor}`}>
            {marketCardValue}
          </div>
        </div>

        <div className="flex flex-col items-center justify-center rounded-xl border border-[#D4AF37]/35 bg-[#080A0E] px-3 py-3 text-center">
          <Radio className="h-5 w-5 text-[#E5C158]" />
          <div className="mt-1.5 text-xs font-medium text-[#D1D5DB]">Data</div>
          <div className="font-mono text-sm font-bold text-[#F9FAFB]">
            {providerCardValue}
          </div>
        </div>

        <div className="flex flex-col items-center justify-center rounded-xl border border-[#D4AF37]/35 bg-[#080A0E] px-3 py-3 text-center">
          <Zap className="h-5 w-5 text-[#E5C158]" />
          <div className="mt-1.5 text-xs font-medium text-[#D1D5DB]">Latency</div>
          <div className="font-mono text-sm font-bold text-[#F9FAFB] tabular-nums">
            {latencyCardValue}
          </div>
        </div>

        <div className="flex flex-col items-center justify-center rounded-xl border border-[#D4AF37]/35 bg-[#080A0E] px-3 py-3 text-center">
          <ShieldCheck className="h-5 w-5 text-[#E5C158]" />
          <div className="mt-1.5 text-xs font-medium text-[#D1D5DB]">Status</div>
          <div className={`font-mono text-sm font-bold ${healthCardColor}`}>
            {healthCardValue}
          </div>
        </div>

        <div className="col-span-2 flex flex-col items-center justify-center rounded-xl border border-[#D4AF37]/35 bg-[#080A0E] px-3 py-3 text-center sm:col-span-1">
          <Clock className="h-5 w-5 text-[#E5C158]" />
          <div className="mt-1.5 text-xs font-medium text-[#D1D5DB]">
            {tzMeta.shortLabel}
          </div>
          <div className="font-mono text-sm font-bold text-[#F9FAFB] tabular-nums">
            {formatTimeInTimezone(nowMs, timezone, true)}
          </div>
        </div>
      </section>

      {/* 5. Below-Status Grid: Trade Setup Details + Market Structure */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-[#1A1F2B] bg-[#080A0E]">
          <div className="flex items-center justify-between border-b border-[#161B24] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#D4AF37]" />
              <h2 className="font-display text-sm font-bold text-[#F9FAFB]">
                Trade Setup Details
              </h2>
            </div>
            {matchingSignal && (
              <span className="font-mono text-[11px] font-semibold text-[#E5C158]">
                {matchingSignal.signal === 'WAIT'
                  ? hypDir
                    ? `HYPOTHETICAL ${hypDir}`
                    : 'WAIT — STANDBY'
                  : `${matchingSignal.signal} ACTIVE`}
              </span>
            )}
          </div>

          <div className="p-5 text-xs">
            {analyzing ? (
              <p className="text-[#9CA3AF]">
                Processing synchronized live snapshot for {symbol} ({timeframe})...
              </p>
            ) : !matchingSignal ? (
              <p className="text-[#9CA3AF]">
                Run AI Analysis to generate candle-anchored Entry Zone, Stop Loss invalidation, TP1–TP3 levels, and directional triggers for {symbol} ({timeframe}).
              </p>
            ) : setupScenario ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4 font-mono tabular-nums sm:grid-cols-5">
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">Entry</div>
                    <div className="mt-0.5 font-bold text-[#E5C158]">
                      {formatPrice(setupScenario.entryZone.optimal, symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">Stop Loss</div>
                    <div className="mt-0.5 font-bold text-[#EF4444]">
                      {formatPrice(setupScenario.stopLoss, symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">
                      TP1 ({setupScenario.riskRewardTp1})
                    </div>
                    <div className="mt-0.5 font-semibold text-[#22C55E]">
                      {formatPrice(setupScenario.takeProfits.tp1, symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">
                      TP2 ({setupScenario.riskRewardTp2})
                    </div>
                    <div className="mt-0.5 font-semibold text-[#22C55E]">
                      {formatPrice(setupScenario.takeProfits.tp2, symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">
                      TP3 ({setupScenario.riskRewardTp3})
                    </div>
                    <div className="mt-0.5 font-semibold text-[#22C55E]">
                      {formatPrice(setupScenario.takeProfits.tp3, symbol)}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 border-t border-[#161B24] pt-3 text-[11px] leading-relaxed">
                  <div>
                    <span className="font-semibold text-[#FCA5A5]">Invalidation: </span>
                    <span className="font-mono font-semibold text-[#F9FAFB] tabular-nums">
                      {formatPrice(setupScenario.invalidationLevel, symbol)}
                    </span>
                    <span className="text-[#9CA3AF]"> — {setupScenario.invalidationReason}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-[#D1D5DB]">Trigger Rule: </span>
                    <span className="text-[#9CA3AF]">{setupScenario.triggerCondition}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2 text-[11px] leading-relaxed text-[#9CA3AF]">
                <p>
                  No qualifying BUY, SELL, or single hypothetical setup passed structural &amp; Risk/Reward safety gates for the current snapshot.
                </p>
                {matchingSignal.conflictExplanation && (
                  <p className="text-[#D1D5DB]">{matchingSignal.conflictExplanation}</p>
                )}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-[#1A1F2B] bg-[#080A0E]">
          <div className="flex items-center justify-between border-b border-[#161B24] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#D4AF37]" />
              <h2 className="font-display text-sm font-bold text-[#F9FAFB]">
                Market Structure
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenFullAnalysis}
              className="text-xs font-semibold text-[#E5C158] transition-colors hover:text-[#FDE68A]"
            >
              Full Breakdown →
            </button>
          </div>

          <div className="space-y-4 p-5 text-xs">
            {smc?.dealingRange ? (
              <div className="grid grid-cols-2 gap-4 font-mono tabular-nums sm:grid-cols-4">
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Active Zone</div>
                  <div className="mt-0.5 font-bold text-[#E5C158]">
                    {smc.dealingRange.zone}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Range High</div>
                  <div className="mt-0.5 font-semibold text-[#F9FAFB]">
                    {formatPrice(smc.dealingRange.high, symbol)}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Equilibrium</div>
                  <div className="mt-0.5 font-semibold text-[#E5C158]">
                    {formatPrice(smc.dealingRange.equilibrium, symbol)}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Range Low</div>
                  <div className="mt-0.5 font-semibold text-[#F9FAFB]">
                    {formatPrice(smc.dealingRange.low, symbol)}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-[#9CA3AF]">
                Waiting for live market candlesticks to map dealing range and Smart Money zones.
              </p>
            )}

            <div className="grid grid-cols-3 gap-4 border-t border-[#161B24] pt-3 font-mono tabular-nums">
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Order Blocks</div>
                <div className="mt-0.5 font-semibold text-[#F3F4F6]">
                  {smc?.orderBlocks.length ?? 0} active
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Fair Value Gaps</div>
                <div className="mt-0.5 font-semibold text-[#F3F4F6]">
                  {smc?.fairValueGaps.length ?? 0} zones
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Liquidity Pools</div>
                <div className="mt-0.5 font-semibold text-[#F3F4F6]">
                  {smc?.liquidityZones.length ?? 0} pools
                </div>
              </div>
            </div>

            {matchingSignal && (
              <p className="border-t border-[#161B24] pt-3 text-[11px] leading-relaxed text-[#9CA3AF]">
                <span className="font-semibold text-[#E5E7EB]">Structure Read: </span>
                {matchingSignal.marketStructure}
              </p>
            )}
          </div>
        </section>
      </div>

      {/* 6. Signal History & Performance Statistics */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-[#1A1F2B] bg-[#080A0E]">
          <div className="flex items-center justify-between border-b border-[#161B24] px-5 py-3.5">
            <h2 className="font-display text-sm font-bold text-[#F9FAFB]">
              Signal History
            </h2>
            <button
              type="button"
              onClick={onOpenSignalsView}
              className="text-xs font-semibold text-[#E5C158] transition-colors hover:text-[#FDE68A]"
            >
              View All ({signalHistory.length}) →
            </button>
          </div>

          <div className="divide-y divide-[#161B24]">
            {recentSignals.length === 0 ? (
              <div className="px-5 py-6 text-xs text-[#9CA3AF]">
                No analyzed signals logged in this session yet. Press{' '}
                <span className="font-semibold text-[#E5C158]">Run AI Analysis</span> to record and track forward outcomes.
              </div>
            ) : (
              recentSignals.map((sig) => {
                const isCurrentActive =
                  Boolean(activeSignal && sig.id === activeSignal.id) &&
                  sig.lifecycleStatus !== 'SUPERSEDED' &&
                  sig.lifecycleStatus !== 'HISTORICAL';
                const rr2 =
                  sig.riskRewardTp2 ??
                  formatTargetRiskReward(
                    sig.entryZone.optimal,
                    sig.stopLoss,
                    sig.takeProfits.tp2,
                  );

                return (
                  <div
                    key={sig.id}
                    className="flex items-center justify-between gap-3 px-5 py-3 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {sig.signal === 'BUY' ? (
                        <ArrowUpRight className="h-4 w-4 shrink-0 text-[#22C55E]" />
                      ) : sig.signal === 'SELL' ? (
                        <ArrowDownRight className="h-4 w-4 shrink-0 text-[#EF4444]" />
                      ) : (
                        <PauseCircle className="h-4 w-4 shrink-0 text-[#E5C158]" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono">
                          <span className="font-bold text-[#F9FAFB]">{sig.symbol}</span>
                          <span className="text-[#9CA3AF]">{sig.timeframe}</span>
                          <span
                            className={`font-bold ${
                              sig.signal === 'BUY'
                                ? 'text-[#22C55E]'
                                : sig.signal === 'SELL'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#E5C158]'
                            }`}
                          >
                            {sig.signal}
                          </span>
                          <span className="text-[10px] text-[#6B7280]">
                            · {isCurrentActive ? 'ACTIVE' : sig.lifecycleStatus ?? 'HISTORICAL'}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#9CA3AF] tabular-nums">
                          {formatDateTimeShort(sig.generatedAt)} · Quality {sig.confidence}/100 · R:R {rr2}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onLoadSignalInTerminal(sig)}
                      className="min-h-[34px] shrink-0 rounded-md border border-[#1E2430] bg-[#060709] px-2.5 py-1 text-[11px] font-semibold text-[#E5C158] transition-colors hover:border-[#D4AF37]/50"
                    >
                      Load
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section className="rounded-xl border border-[#1A1F2B] bg-[#080A0E]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#161B24] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#D4AF37]" />
              <h2 className="font-display text-sm font-bold text-[#F9FAFB]">
                Performance Statistics
              </h2>
            </div>

            <div className="flex items-center gap-2">
              {actionableSignals.length > 0 && (
                <button
                  type="button"
                  onClick={onEvaluateOutcomes}
                  disabled={evaluatingOutcomes}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#1E2430] bg-[#060709] px-2.5 py-1 text-[11px] font-semibold text-[#E5E7EB] transition-colors hover:border-[#D4AF37]/50 hover:text-[#E5C158] disabled:opacity-50"
                >
                  {evaluatingOutcomes ? (
                    <Loader2 className="h-3 w-3 animate-spin text-[#D4AF37]" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3 text-[#D4AF37]" />
                  )}
                  <span>Check Outcomes</span>
                </button>
              )}

              <button
                type="button"
                onClick={onRunBacktest}
                disabled={!available || runningBacktest}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-2.5 py-1 text-[11px] font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {runningBacktest ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>Testing</span>
                  </>
                ) : (
                  <span>Run Backtest</span>
                )}
              </button>
            </div>
          </div>

          <div className="space-y-4 p-5 text-xs">
            <div className="grid grid-cols-2 gap-4 font-mono tabular-nums sm:grid-cols-4">
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Forward Signals</div>
                <div className="mt-0.5 font-bold text-[#F9FAFB]">
                  {actionableSignals.length}{' '}
                  <span className="text-[11px] font-normal text-[#6B7280]">
                    ({resolvedForward.length} resolved)
                  </span>
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Forward Win Rate</div>
                <div className="mt-0.5 font-bold text-[#E5C158]">
                  {forwardWinRate !== null ? `${forwardWinRate}%` : 'Pending'}
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Backtest Win Rate</div>
                <div
                  className={`mt-0.5 font-bold ${
                    backtest
                      ? backtest.winRate >= 50
                        ? 'text-[#22C55E]'
                        : 'text-[#F97316]'
                      : 'text-[#9CA3AF]'
                  }`}
                >
                  {backtest ? `${backtest.winRate}%` : 'Not Run'}
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-[#9CA3AF]">Avg Realized R</div>
                <div
                  className={`mt-0.5 font-bold ${
                    backtest
                      ? backtest.avgRiskReward >= 0
                        ? 'text-[#E5C158]'
                        : 'text-[#EF4444]'
                      : 'text-[#9CA3AF]'
                  }`}
                >
                  {backtest
                    ? `${backtest.avgRiskReward >= 0 ? '+' : ''}${backtest.avgRiskReward}R`
                    : '—'}
                </div>
              </div>
            </div>

            {backtestError && <p className="text-[11px] text-[#FCA5A5]">{backtestError}</p>}

            <p className="border-t border-[#161B24] pt-3 text-[11px] leading-relaxed text-[#9CA3AF]">
              {backtest
                ? `Causal walk-forward across ${backtest.lookbackBars} Twelve Data ${symbol} (${timeframe}) bars: ${backtest.resolvedSignals} resolved trades (TP1 ${backtest.tp1HitRate}%, TP2 ${backtest.tp2HitRate}%, SL ${backtest.slHitRate}%).`
                : 'Forward metrics count confirmed BUY/SELL entries only (WAIT setups excluded). Click Run Backtest for causal walk-forward validation.'}
            </p>
          </div>
        </section>
      </div>

      {/* 7. Collapsible Detailed Feed & Bar Integrity Drawer */}
      <section className="rounded-xl border border-[#1A1F2B] bg-[#080A0E]">
        <button
          type="button"
          onClick={() => setDiagnosticsExpanded((v) => !v)}
          aria-expanded={diagnosticsExpanded}
          className="flex w-full items-center justify-between gap-2 px-5 py-3 text-left transition-colors hover:bg-[#0D1017]"
        >
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-[#D4AF37]" />
            <span className="font-display text-xs font-bold text-[#F9FAFB]">
              Data Feed &amp; Bar Audit Details
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className={`font-mono text-[11px] font-semibold ${badge.colorClass}`}>
              {badge.label}
              {countdown
                ? countdown.barState === 'FORMING'
                  ? ` · FORMING (${countdown.formatted} left)`
                  : ' · CLOSED'
                : ''}{' '}
              · {tzMeta.shortLabel} ({tzOffset})
            </span>
            {diagnosticsExpanded ? (
              <ChevronUp className="h-4 w-4 text-[#9CA3AF]" />
            ) : (
              <ChevronDown className="h-4 w-4 text-[#9CA3AF]" />
            )}
          </div>
        </button>

        {diagnosticsExpanded && (
          <div className="space-y-3 border-t border-[#161B24] px-5 py-4 text-[11px]">
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 font-mono tabular-nums sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="font-sans text-[10px] text-[#9CA3AF]">Provider</div>
                <div className="mt-0.5 text-[#F3F4F6]">
                  {diagnostics?.provider ?? 'Twelve Data'}
                </div>
              </div>
              <div>
                <div className="font-sans text-[10px] text-[#9CA3AF]">Provider Symbol</div>
                <div className="mt-0.5 text-[#F3F4F6]">
                  {diagnostics?.providerSymbol ?? meta.twelveDataSymbol}
                </div>
              </div>
              <div>
                <div className="font-sans text-[10px] text-[#9CA3AF]">
                  Bar Open ({tzMeta.shortLabel})
                </div>
                <div className="mt-0.5 text-[#F3F4F6]">
                  {formatTimeInTimezone(diagnostics?.providerTimestamp, timezone)}
                </div>
                <div className="text-[10px] text-[#6B7280]">
                  {formatTimestampUtc(diagnostics?.providerTimestamp)}
                </div>
              </div>
              <div>
                <div className="font-sans text-[10px] text-[#9CA3AF]">Last Closed Bar</div>
                <div className="mt-0.5 text-[#F3F4F6]">
                  {formatTimeInTimezone(diagnostics?.lastCompletedBarTimestamp, timezone)}
                </div>
              </div>
              <div>
                <div className="font-sans text-[10px] text-[#9CA3AF]">Last Synced</div>
                <div className="mt-0.5 text-[#F3F4F6]">
                  {formatTimeInTimezone(diagnostics?.receivedAt, timezone)}
                  {diagnostics?.fromCache ? ' (cached)' : ''}
                </div>
                <div className="text-[10px] text-[#6B7280]">
                  {formatTimestampUtc(diagnostics?.receivedAt)}
                </div>
              </div>
              <div>
                <div className="font-sans text-[10px] text-[#9CA3AF]">Loaded Bars</div>
                <div className="mt-0.5 text-[#F3F4F6]">
                  {available ? diagnostics?.candleCount ?? 0 : 0}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#161B24] pt-2.5 text-[#9CA3AF]">
              <span>
                {diagnostics?.freshnessDetail ??
                  'Twelve Data Composite Spot feed (real OHLC timestamps & prices).'}
              </span>
              {symbolStreamInfo && (
                <span className="font-mono text-[#D1D5DB]">
                  · WebSocket: {symbolStreamInfo.message}
                  {symbolStreamInfo.receivingTicks && symbolStreamInfo.lastReceivedAt
                    ? ` (${symbolStreamInfo.tickCount} ticks @ ${formatTimeInTimezone(symbolStreamInfo.lastReceivedAt, timezone)})`
                    : ''}
                </span>
              )}
              {diagnostics && diagnostics.historicalCorrections > 0 && (
                <span className="font-mono text-[#E5C158]">
                  · Revisions: {diagnostics.historicalCorrections}
                </span>
              )}
              {diagnostics?.integrity && diagnostics.integrity.rejectedCandles > 0 && (
                <span className="font-mono text-[#F97316]">
                  · Rejected Invalid Bars: {diagnostics.integrity.rejectedCandles}
                </span>
              )}
            </div>
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
}
