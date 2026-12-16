import { Check, Loader2, Sparkles, X } from 'lucide-react';
import type {
  AiSignalResult,
  CandlesApiResponse,
  FreshnessStatus,
  MarketSymbol,
  SignalDiagnostics,
  Timeframe,
} from '../shared/types';
import { MARKET_META_MAP } from '../lib/constants';
import {
  formatFreshnessBadge,
  formatPrice,
} from '../lib/formatters';
import { computeSignalAgeMeta } from '../lib/activeAnalysisRepository';
import { classifyAndFormatAnalysisError } from '../lib/analysisController';
import {
  DEFAULT_TIMEZONE,
  formatDateTimeInTimezone,
  formatTimeInTimezone,
  getTimezoneDisplayMeta,
} from '../lib/timezones';
import { LiveUnavailableBanner } from './LiveUnavailableBanner';

interface AnalysisViewProps {
  symbol: MarketSymbol;
  timeframe: Timeframe;
  marketData: CandlesApiResponse | null;
  freshness: FreshnessStatus;
  timezone?: string;
  activeSignal: AiSignalResult | null;
  analyzing: boolean;
  analysisError?: string | null;
  onRunAnalysis: () => void;
  onRefreshData: () => void;
}

export function AnalysisView({
  symbol,
  timeframe,
  marketData,
  freshness,
  timezone = DEFAULT_TIMEZONE,
  activeSignal,
  analyzing,
  analysisError = null,
  onRunAnalysis,
  onRefreshData,
}: AnalysisViewProps) {
  const meta = MARKET_META_MAP[symbol];
  const available = Boolean(marketData?.available && marketData.candles.length > 0);
  const indicators = marketData?.indicators ?? null;
  const quote = marketData?.quote ?? null;
  const lastCandle = available ? marketData!.candles[marketData!.candles.length - 1] : null;
  const displayPrice = lastCandle ? lastCandle.close : quote?.price ?? null;
  const diagnostics = marketData?.diagnostics;
  const badge = formatFreshnessBadge(freshness);

  // Use live market snapshot's SMC preview so indicators & zones stay consistent with Terminal
  const smc = marketData?.smcPreview ?? null;
  const matchingAi =
    activeSignal && activeSignal.symbol === symbol && activeSignal.timeframe === timeframe
      ? activeSignal
      : null;

  const formattedError = analysisError
    ? classifyAndFormatAnalysisError(undefined, analysisError)
    : null;
  const ageMeta = computeSignalAgeMeta(matchingAi);

  const signalDiagnostics: SignalDiagnostics | null = matchingAi
    ? matchingAi.diagnostics ?? {
        buyScore: matchingAi.buyScenario?.score ?? matchingAi.buyScore ?? 0,
        sellScore: matchingAi.sellScenario?.score ?? matchingAi.sellScore ?? 0,
        leadingDirection:
          (matchingAi.buyScore ?? 0) > (matchingAi.sellScore ?? 0)
            ? 'BUY'
            : (matchingAi.sellScore ?? 0) > (matchingAi.buyScore ?? 0)
              ? 'SELL'
              : 'TIE',
        leadingRawScore:
          matchingAi.signal === 'WAIT'
            ? Math.max(matchingAi.buyScore ?? 0, matchingAi.sellScore ?? 0)
            : matchingAi.confidence,
        setupQuality: matchingAi.confidence,
        setupQualityCapped:
          matchingAi.signal === 'WAIT' &&
          Math.max(matchingAi.buyScore ?? 0, matchingAi.sellScore ?? 0) >
            matchingAi.confidence,
        confirmationThreshold: 68,
        mtfAlignmentScore: matchingAi.mtfReport?.alignmentScore ?? matchingAi.confidence,
        mtfOverallBias: matchingAi.mtfReport?.overallDirectionalBias ?? 'NEUTRAL',
        higherTimeframeBias: matchingAi.mtfReport?.higherTimeframeBias ?? 'NEUTRAL',
        lowerTimeframeDirection:
          matchingAi.mtfReport?.lowerTimeframeDirection ?? 'NEUTRAL',
        dataFreshness: matchingAi.dataStatus,
        missingTimeframes: matchingAi.mtfReport?.missingTimeframes ?? [],
        staleTimeframes: matchingAi.mtfReport?.staleTimeframes ?? [],
        conditionsPassed: (
          matchingAi.signal === 'SELL'
            ? matchingAi.sellScenario?.gateChecks
            : (matchingAi.sellScore ?? 0) > (matchingAi.buyScore ?? 0)
              ? matchingAi.sellScenario?.gateChecks
              : matchingAi.buyScenario?.gateChecks
        )?.filter((g) => g.passed) ?? [],
        conditionsFailed: (
          matchingAi.signal === 'SELL'
            ? matchingAi.sellScenario?.gateChecks
            : (matchingAi.sellScore ?? 0) > (matchingAi.buyScore ?? 0)
              ? matchingAi.sellScenario?.gateChecks
              : matchingAi.buyScenario?.gateChecks
        )?.filter((g) => !g.passed) ?? [],
        exactWaitReason:
          matchingAi.signal === 'WAIT'
            ? matchingAi.waitReasons?.[0] ?? matchingAi.conflictExplanation ?? null
            : null,
      }
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F9FAFB]">
            Institutional Analysis · {symbol} ({timeframe})
          </h1>
          <p className="text-sm text-[#9CA3AF]">
            Smart Money Concepts, ICT Market Structure, Liquidity Pools &amp; Oscillator Telemetry
            {available && displayPrice !== null ? (
              <span className="ml-2 font-mono text-xs text-[#E5C158] tabular-nums">
                · Bar Close {formatPrice(displayPrice, symbol)} ·{' '}
                <span className={badge.colorClass}>{badge.label}</span> · Updated{' '}
                {formatTimeInTimezone(diagnostics?.receivedAt, timezone)} ({getTimezoneDisplayMeta(timezone).shortLabel})
              </span>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={onRunAnalysis}
          disabled={!available || analyzing}
          aria-busy={analyzing}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#060709] transition-colors hover:bg-[#E5C158] disabled:cursor-not-allowed disabled:bg-[#1A1F2B] disabled:text-[#6B7280]"
        >
          {analyzing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Analyzing {symbol}...</span>
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5" />
              <span>Run Multi-Timeframe AI</span>
            </>
          )}
        </button>
      </div>

      {!available ? (
        <LiveUnavailableBanner error={marketData?.error} onRetry={onRefreshData} />
      ) : (
        <>
          {/* Technical Telemetry Strip */}
          <div className="grid grid-cols-2 divide-y divide-[#161B24] rounded-xl border border-[#1A1F2B] bg-[#0A0C10] sm:grid-cols-3 lg:grid-cols-6 lg:divide-x lg:divide-y-0">
            <div className="p-4">
              <div className="text-xs text-[#9CA3AF]">EMA 20</div>
              <div className="mt-1 font-mono text-base font-bold text-[#E5C158] tabular-nums">
                {formatPrice(indicators?.latestEma20, symbol)}
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-[#9CA3AF]">EMA 50</div>
              <div className="mt-1 font-mono text-base font-bold text-[#38BDF8] tabular-nums">
                {formatPrice(indicators?.latestEma50, symbol)}
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-[#9CA3AF]">EMA 200</div>
              <div className="mt-1 font-mono text-base font-bold text-[#A855F7] tabular-nums">
                {formatPrice(indicators?.latestEma200, symbol)}
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-[#9CA3AF]">RSI (14)</div>
              <div className="mt-1 font-mono text-base font-bold text-[#F9FAFB] tabular-nums">
                {indicators?.latestRsi !== null && indicators?.latestRsi !== undefined
                  ? indicators.latestRsi.toFixed(2)
                  : '—'}
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-[#9CA3AF]">MACD (12,26,9)</div>
              <div className="mt-1 font-mono text-base font-bold text-[#F9FAFB] tabular-nums">
                {indicators?.latestMacd
                  ? indicators.latestMacd.macd.toFixed(meta.decimals > 3 ? 4 : 2)
                  : '—'}
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-[#9CA3AF]">ATR (14)</div>
              <div className="mt-1 font-mono text-base font-bold text-[#F9FAFB] tabular-nums">
                {indicators?.atr14 !== null && indicators?.atr14 !== undefined
                  ? indicators.atr14.toFixed(meta.decimals)
                  : '—'}
              </div>
            </div>
          </div>

          {indicators?.unavailableNotes && indicators.unavailableNotes.length > 0 && (
            <div className="rounded-xl border border-[#1A1F2B] bg-[#0A0C10] px-4 py-3 text-xs text-[#9CA3AF]">
              <span className="font-semibold text-[#E5C158]">Indicator Notes: </span>
              {indicators.unavailableNotes.join(' ')}
            </div>
          )}

          {/* AI Multi-Timeframe Narrative + Dealing Range */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="space-y-4 rounded-xl border border-[#1A1F2B] bg-[#0A0C10] p-5">
              <div className="flex items-center justify-between border-b border-[#161B24] pb-3">
                <h2 className="font-display text-base font-bold text-[#F9FAFB]">
                  ICT &amp; Price Action Synthesis
                </h2>
                {matchingAi && (
                  <span
                    className={`font-mono text-xs font-bold ${
                      matchingAi.signal === 'BUY'
                        ? 'text-[#22C55E]'
                        : matchingAi.signal === 'SELL'
                          ? 'text-[#EF4444]'
                          : 'text-[#E5C158]'
                    }`}
                  >
                    {matchingAi.signal === 'WAIT' ? 'WAIT — NO TRADE' : matchingAi.signal} · Quality{' '}
                    {matchingAi.confidence}/100
                  </span>
                )}
              </div>

              {analyzing && !matchingAi ? (
                <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-[#9CA3AF]">
                  <Loader2 className="h-5 w-5 animate-spin text-[#D4AF37]" />
                  <div className="font-mono font-semibold text-[#E5C158]">
                    ANALYZING LIVE SNAPSHOT ({symbol} · {timeframe})
                  </div>
                  <p>Processing synchronized D1–M1 snapshot...</p>
                </div>
              ) : formattedError && !matchingAi ? (
                <div className="space-y-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-4 text-xs">
                  <div className="font-mono font-bold text-[#FCA5A5]">
                    {formattedError.title.toUpperCase()}
                  </div>
                  <p className="text-[#D1D5DB]">{formattedError.message}</p>
                  <p className="text-[11px] text-[#9CA3AF]">
                    No new trade signal was generated. Retry once the live condition clears.
                  </p>
                </div>
              ) : matchingAi ? (
                <div className="space-y-3 text-xs leading-relaxed">
                  {analyzing && (
                    <div className="flex items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#1B1506] px-3 py-2 text-[11px] text-[#FDE68A]">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E5C158]" />
                      <span>
                        Refreshing live snapshot... Existing valid analysis remains active until validation completes.
                      </span>
                    </div>
                  )}
                  {!analyzing && formattedError && (
                    <div
                      role="alert"
                      className="space-y-1.5 rounded-lg border border-[#EF4444]/45 bg-[#24080C] p-3 text-xs"
                    >
                      <div className="font-mono text-[11px] font-bold text-[#FCA5A5]">
                        {formattedError.title.toUpperCase()}
                      </div>
                      <p className="text-[#E5E7EB]">{formattedError.message}</p>
                      <p className="font-mono text-[10px] text-[#FDE68A]/90">
                        Previous valid analysis preserved below — not a new live signal.
                      </p>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#161B24] bg-[#060709] px-3 py-2 font-mono text-[10px] text-[#9CA3AF]">
                    <span>
                      Original Analysis:{' '}
                      {formatDateTimeInTimezone(
                        matchingAi.snapshotTimestamp ?? matchingAi.generatedAt,
                        timezone,
                        true,
                      )}{' '}
                      ({getTimezoneDisplayMeta(timezone).shortLabel})
                      {ageMeta.ageLabel ? ` · ${ageMeta.ageLabel}` : ''}
                    </span>
                    <span
                      className={
                        matchingAi.dataStatus === 'LIVE'
                          ? 'font-bold text-[#22C55E]'
                          : matchingAi.dataStatus === 'DELAYED'
                            ? 'font-bold text-[#E5C158]'
                            : 'font-bold text-[#EF4444]'
                      }
                    >
                      Snapshot Data: {matchingAi.dataStatus}
                      {ageMeta.isOldAnalysis ? ' · OLD ANALYSIS' : ''}
                    </span>
                  </div>
                  {typeof matchingAi.buyScore === 'number' &&
                    typeof matchingAi.sellScore === 'number' && (
                      <div className="grid grid-cols-2 gap-4 border-b border-[#161B24] pb-3">
                        <div>
                          <div className="font-mono text-[10px] font-semibold text-[#22C55E]">
                            BUY QUALITY
                          </div>
                          <div className="font-mono text-base font-bold text-[#F9FAFB] tabular-nums">
                            {matchingAi.buyScore}/100
                          </div>
                        </div>
                        <div>
                          <div className="font-mono text-[10px] font-semibold text-[#EF4444]">
                            SELL QUALITY
                          </div>
                          <div className="font-mono text-base font-bold text-[#F9FAFB] tabular-nums">
                            {matchingAi.sellScore}/100
                          </div>
                        </div>
                      </div>
                    )}
                  {matchingAi.conflictExplanation && (
                    <p className="text-[11px] text-[#E5C158]">
                      {matchingAi.conflictExplanation}
                    </p>
                  )}
                  {matchingAi.isHypothetical && (
                    <p className="font-mono text-[11px] font-semibold text-[#E5C158]">
                      {matchingAi.hypotheticalDirection
                        ? `HYPOTHETICAL ${matchingAi.hypotheticalDirection} — HIGHER SETUP QUALITY · NOT AN ACTIVE TRADE`
                        : 'WAIT — NO HYPOTHETICAL POSITION BOX PROJECTED (SCORES TIED, BELOW MINIMUM THRESHOLD, OR STALE DATA)'}
                    </p>
                  )}
                  <div>
                    <span className="font-semibold text-[#E5C158]">Market Structure: </span>
                    <span className="text-[#D1D5DB]">{matchingAi.marketStructure}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-[#E5C158]">Liquidity Profile: </span>
                    <span className="text-[#D1D5DB]">{matchingAi.liquidityNote}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-[#E5C158]">Price Action &amp; FVG/OB: </span>
                    <span className="text-[#D1D5DB]">{matchingAi.priceActionNote}</span>
                  </div>
                  {matchingAi.invalidationLevel !== null && (
                    <div>
                      <span className="font-semibold text-[#FCA5A5]">Invalidation Level: </span>
                      <span className="font-mono font-semibold text-[#F9FAFB] tabular-nums">
                        {formatPrice(matchingAi.invalidationLevel, symbol)}
                      </span>{' '}
                      <span className="text-[#9CA3AF]">— {matchingAi.invalidationReason}</span>
                    </div>
                  )}
                  {matchingAi.signal === 'WAIT' &&
                    matchingAi.waitReasons &&
                    matchingAi.waitReasons.length > 0 && (
                      <div className="space-y-1 border-t border-[#1E2430] pt-3">
                        <div className="font-semibold text-[#E5C158]">
                          WAIT Conflicts &amp; Conditions:
                        </div>
                        {matchingAi.waitReasons.map((r, i) => (
                          <div key={i} className="text-[#D1D5DB]">
                            · {r}
                          </div>
                        ))}
                      </div>
                    )}
                  {(matchingAi.buyTriggerCondition || matchingAi.sellTriggerCondition) && (
                    <div className="space-y-1 border-t border-[#1E2430] pt-3">
                      {matchingAi.buyTriggerCondition && (
                        <div>
                          <span className="font-mono font-semibold text-[#22C55E]">
                            BUY Valid When:{' '}
                          </span>
                          <span className="text-[#D1D5DB]">
                            {matchingAi.buyTriggerCondition}
                          </span>
                        </div>
                      )}
                      {matchingAi.sellTriggerCondition && (
                        <div>
                          <span className="font-mono font-semibold text-[#EF4444]">
                            SELL Valid When:{' '}
                          </span>
                          <span className="text-[#D1D5DB]">
                            {matchingAi.sellTriggerCondition}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="border-t border-[#1E2430] pt-3 text-[#9CA3AF]">
                    {matchingAi.explanation}
                  </div>
                  {(matchingAi.snapshotId || matchingAi.requestId) && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-[#1E2430] pt-2 font-mono text-[10px] text-[#6B7280]">
                      {matchingAi.snapshotId && <span>Snapshot: {matchingAi.snapshotId}</span>}
                      {matchingAi.requestId && <span>Req: {matchingAi.requestId}</span>}
                      <span>Provider: {matchingAi.dataProvider ?? 'Twelve Data'}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3 py-4 text-xs text-[#9CA3AF]">
                  <p>
                    Deterministic Smart Money structures are mapped from live {symbol} ({timeframe}) candles. Run Multi-Timeframe AI above to synthesize higher-timeframe confluence, optimal entry zone, SL, TP1–TP3 targets, and invalidation boundaries.
                  </p>
                </div>
              )}
            </section>

            <section className="space-y-4 rounded-xl border border-[#1A1F2B] bg-[#0A0C10] p-5">
              <div className="flex items-center justify-between border-b border-[#161B24] pb-3">
                <h2 className="font-display text-base font-bold text-[#F9FAFB]">
                  Dealing Range &amp; Multi-Timeframe Bias
                </h2>
                {smc?.dealingRange && (
                  <span className="font-mono text-xs font-semibold text-[#E5C158]">
                    {smc.dealingRange.zone}
                  </span>
                )}
              </div>

              {smc?.dealingRange && (
                <div className="grid grid-cols-3 gap-3 border-b border-[#161B24] pb-4 font-mono text-xs tabular-nums">
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">Range High</div>
                    <div className="mt-0.5 font-semibold text-[#F9FAFB]">
                      {formatPrice(smc.dealingRange.high, symbol)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-[#9CA3AF]">Equilibrium (50%)</div>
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
              )}

              {matchingAi ? (
                <div className="space-y-3">
                  {matchingAi.mtfReport && (
                    <div className="space-y-2.5 border-b border-[#161B24] pb-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#171C26] pb-2 font-mono text-[11px]">
                        <span className="text-[#9CA3AF]">
                          Snapshot:{' '}
                          <span className="text-[#F3F4F6]">
                            {formatDateTimeInTimezone(
                              matchingAi.mtfReport.snapshotTimestamp,
                              timezone,
                              true,
                            )}{' '}
                            ({getTimezoneDisplayMeta(timezone).shortLabel})
                          </span>
                        </span>
                        <span className="text-[#E5C158] tabular-nums">
                          Price @ Analysis: {formatPrice(matchingAi.mtfReport.analyzedPrice, symbol)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 font-mono text-[11px] sm:grid-cols-4">
                        <div>
                          <div className="font-sans text-[10px] text-[#9CA3AF]">Overall Bias</div>
                          <div
                            className={`font-bold ${
                              matchingAi.mtfReport.overallDirectionalBias === 'BULLISH'
                                ? 'text-[#22C55E]'
                                : matchingAi.mtfReport.overallDirectionalBias === 'BEARISH'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#E5C158]'
                            }`}
                          >
                            {matchingAi.mtfReport.overallDirectionalBias}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[10px] text-[#9CA3AF]">HTF Bias</div>
                          <div
                            className={`font-bold ${
                              matchingAi.mtfReport.higherTimeframeBias === 'BULLISH'
                                ? 'text-[#22C55E]'
                                : matchingAi.mtfReport.higherTimeframeBias === 'BEARISH'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#E5C158]'
                            }`}
                          >
                            {matchingAi.mtfReport.higherTimeframeBias}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[10px] text-[#9CA3AF]">LTF Direction</div>
                          <div
                            className={`font-bold ${
                              matchingAi.mtfReport.lowerTimeframeDirection === 'BULLISH'
                                ? 'text-[#22C55E]'
                                : matchingAi.mtfReport.lowerTimeframeDirection === 'BEARISH'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#E5C158]'
                            }`}
                          >
                            {matchingAi.mtfReport.lowerTimeframeDirection}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[10px] text-[#9CA3AF]">TF Alignment</div>
                          <div className="font-bold text-[#E5C158] tabular-nums">
                            {matchingAi.mtfReport.alignmentScore}% ({matchingAi.mtfReport.conflictSeverity})
                          </div>
                        </div>
                      </div>

                      {matchingAi.mtfReport.conflictReasons.length > 0 && (
                        <div className="space-y-1 border-t border-[#171C26] pt-2 text-[11px] text-[#D1D5DB]">
                          <div className="font-semibold text-[#E5C158]">
                            Timeframe Conflicts &amp; Alignment Notes:
                          </div>
                          {matchingAi.mtfReport.conflictReasons.map((r, idx) => (
                            <div key={idx}>· {r}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-2">
                    {matchingAi.multiTimeframe.map((mtf) => (
                      <div
                        key={mtf.timeframe}
                        className="flex items-center justify-between gap-2 border-b border-[#171C26] pb-2 text-xs last:border-b-0 last:pb-0"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-[#F9FAFB]">
                            {mtf.timeframe}
                          </span>
                          {mtf.role && (
                            <span className="ml-1.5 font-mono text-[10px] text-[#6B7280]">
                              [{mtf.role}]
                            </span>
                          )}
                          <span className="ml-2 text-[#9CA3AF]">{mtf.structure}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {mtf.barState && mtf.barState !== 'UNAVAILABLE' && (
                            <span
                              className={`font-mono text-[10px] ${
                                mtf.barState === 'FORMING' ? 'text-[#E5C158]' : 'text-[#6B7280]'
                              }`}
                            >
                              {mtf.barState}
                            </span>
                          )}
                          <span
                            className={`font-mono font-bold ${
                              mtf.available === false
                                ? 'text-[#F97316]'
                                : mtf.trend === 'BULLISH'
                                  ? 'text-[#22C55E]'
                                  : mtf.trend === 'BEARISH'
                                    ? 'text-[#EF4444]'
                                    : 'text-[#E5C158]'
                            }`}
                          >
                            {mtf.available === false ? 'UNAVAILABLE' : mtf.trend}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#9CA3AF]">
                  Higher-to-lower timeframe hierarchy matrix populates once Multi-Timeframe AI analysis is triggered.
                </p>
              )}
            </section>
          </div>

          {/* Signal Diagnostic Audit Panel */}
          {matchingAi && signalDiagnostics && (
            <section
              className="space-y-4 rounded-xl border border-[#D4AF37]/30 bg-[#0A0C10] p-5"
              data-testid="analysis-diagnostics-panel"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#161B24] pb-3">
                <div>
                  <h2 className="font-display text-base font-bold text-[#E5C158]">
                    Signal Engine &amp; Confirmation Diagnostics
                  </h2>
                  <p className="text-xs text-[#9CA3AF]">
                    Exact BUY/SELL scores, multi-timeframe alignment, feed freshness, and confirmation gate outcomes
                  </p>
                </div>
                <span className="font-mono text-xs font-bold text-[#E5C158]">
                  Threshold ≥ {signalDiagnostics.confirmationThreshold}/100
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3">
                  <div className="text-[11px] text-[#9CA3AF]">BUY Score</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-[#22C55E] tabular-nums">
                    {signalDiagnostics.buyScore}/100
                  </div>
                </div>
                <div className="rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3">
                  <div className="text-[11px] text-[#9CA3AF]">SELL Score</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-[#EF4444] tabular-nums">
                    {signalDiagnostics.sellScore}/100
                  </div>
                </div>
                <div className="rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3">
                  <div className="text-[11px] text-[#9CA3AF]">Setup Quality</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-[#F9FAFB] tabular-nums">
                    {signalDiagnostics.setupQuality}/100
                  </div>
                  {signalDiagnostics.setupQualityCapped && (
                    <div className="font-mono text-[10px] text-[#E5C158]">
                      Capped on WAIT (raw {signalDiagnostics.leadingRawScore}/100)
                    </div>
                  )}
                </div>
                <div className="rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3">
                  <div className="text-[11px] text-[#9CA3AF]">MTF Alignment</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-[#E5C158] tabular-nums">
                    {signalDiagnostics.mtfAlignmentScore}%
                  </div>
                  <div className="font-mono text-[10px] text-[#9CA3AF]">
                    HTF {signalDiagnostics.higherTimeframeBias} · LTF {signalDiagnostics.lowerTimeframeDirection}
                  </div>
                </div>
                <div className="rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3">
                  <div className="text-[11px] text-[#9CA3AF]">Data Freshness</div>
                  <div
                    className={`mt-0.5 font-mono text-lg font-bold ${
                      signalDiagnostics.dataFreshness === 'LIVE'
                        ? 'text-[#22C55E]'
                        : signalDiagnostics.dataFreshness === 'DELAYED'
                          ? 'text-[#E5C158]'
                          : 'text-[#EF4444]'
                    }`}
                  >
                    {signalDiagnostics.dataFreshness}
                  </div>
                  {(signalDiagnostics.missingTimeframes.length > 0 ||
                    signalDiagnostics.staleTimeframes.length > 0) && (
                    <div className="font-mono text-[10px] text-[#F97316]">
                      {[
                        signalDiagnostics.missingTimeframes.length > 0
                          ? `Missing: ${signalDiagnostics.missingTimeframes.join(',')}`
                          : null,
                        signalDiagnostics.staleTimeframes.length > 0
                          ? `Stale: ${signalDiagnostics.staleTimeframes.join(',')}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              </div>

              {matchingAi.signal === 'WAIT' && signalDiagnostics.exactWaitReason && (
                <div className="rounded-lg border border-[#D4AF37]/35 bg-[#181307] px-4 py-3 text-xs text-[#FDE68A]">
                  <span className="font-mono font-bold uppercase text-[#E5C158]">
                    Exact Reason for WAIT:{' '}
                  </span>
                  <span>{signalDiagnostics.exactWaitReason}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="space-y-2 rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3.5">
                  <div className="font-mono text-xs font-bold text-[#86EFAC]">
                    Confirmation Conditions Passed ({signalDiagnostics.conditionsPassed.length})
                  </div>
                  {signalDiagnostics.conditionsPassed.length === 0 ? (
                    <p className="text-xs text-[#9CA3AF]">No confirmation gates passed.</p>
                  ) : (
                    <ul className="space-y-1.5 text-xs">
                      {signalDiagnostics.conditionsPassed.map((gate) => (
                        <li key={gate.key} className="flex items-start gap-2 text-[#D1D5DB]">
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                          <span>
                            <strong className="font-semibold text-[#F9FAFB]">
                              {gate.label}:
                            </strong>{' '}
                            <span className="text-[#9CA3AF]">{gate.detail}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2 rounded-lg border border-[#1A1F2B] bg-[#0C0F15] p-3.5">
                  <div className="font-mono text-xs font-bold text-[#FCA5A5]">
                    Confirmation Conditions Failed ({signalDiagnostics.conditionsFailed.length})
                  </div>
                  {signalDiagnostics.conditionsFailed.length === 0 ? (
                    <p className="text-xs text-[#86EFAC]">
                      All confirmation gates passed for {matchingAi.signal}.
                    </p>
                  ) : (
                    <ul className="space-y-1.5 text-xs">
                      {signalDiagnostics.conditionsFailed.map((gate) => (
                        <li key={gate.key} className="flex items-start gap-2 text-[#FCA5A5]">
                          <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
                          <span>
                            <strong className="font-semibold text-[#F9FAFB]">
                              {gate.label}:
                            </strong>{' '}
                            <span className="text-[#D1D5DB]">{gate.detail}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Detailed 7-Timeframe MTF Breakdown Table */}
          {matchingAi?.mtfReport && (
            <section className="overflow-hidden rounded-xl border border-[#1A1F2B] bg-[#0A0C10]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#161B24] px-5 py-3.5">
                <div>
                  <h2 className="font-display text-base font-bold text-[#F9FAFB]">
                    7-Timeframe Institutional Matrix (D1 → M1)
                  </h2>
                  <p className="text-xs text-[#9CA3AF]">
                    Independent evaluation of structure, BOS/CHoCH, Premium/Discount, OB/FVG, sweeps, indicators, volatility, and BUY/SELL quality
                  </p>
                </div>
                <div className="font-mono text-xs text-[#E5C158] tabular-nums">
                  MTF BUY {matchingAi.mtfReport.buyQuality}/100 · MTF SELL {matchingAi.mtfReport.sellQuality}/100
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#161B24] text-[#9CA3AF]">
                      <th className="px-4 py-3">TF / Role</th>
                      <th className="px-3 py-3">Trend &amp; Bar State</th>
                      <th className="px-3 py-3">BOS / CHoCH / Swings</th>
                      <th className="px-3 py-3">Zone / OB / FVG / Sweep</th>
                      <th className="px-3 py-3">EMA / RSI / MACD / ATR</th>
                      <th className="px-3 py-3">Freshness</th>
                      <th className="px-4 py-3 text-right">BUY / SELL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161B24] text-[11px]">
                    {matchingAi.mtfReport.timeframeBreakdown.map((row) => (
                      <tr key={row.timeframe}>
                        <td className="px-4 py-3 align-top">
                          <div className="font-mono font-bold text-[#F9FAFB]">
                            {row.timeframe}{' '}
                            <span className="font-normal text-[#6B7280]">({row.role})</span>
                          </div>
                          <div className="text-[10px] text-[#9CA3AF]">{row.roleLabel}</div>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <div
                            className={`font-mono font-bold ${
                              !row.available
                                ? 'text-[#F97316]'
                                : row.trend === 'BULLISH'
                                  ? 'text-[#22C55E]'
                                  : row.trend === 'BEARISH'
                                    ? 'text-[#EF4444]'
                                    : 'text-[#E5C158]'
                            }`}
                          >
                            {row.available ? row.trend : 'UNAVAILABLE'}
                          </div>
                          <div className="font-mono text-[10px] text-[#9CA3AF]">
                            {row.barState}
                            {!row.formingVsCompletedAligned && ' (Diverges vs Closed)'}
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top text-[#D1D5DB]">
                          <div>{row.bosLabel ?? row.chochLabel ?? row.swingSequence}</div>
                          <div className="text-[10px] text-[#9CA3AF]">{row.structureLabel}</div>
                        </td>
                        <td className="px-3 py-3 align-top text-[#D1D5DB]">
                          <div>
                            {row.dealingRange?.zone ?? '—'} · OB {row.orderBlocks.bullish}B/{row.orderBlocks.bearish}S · FVG {row.fairValueGaps.bullish}B/{row.fairValueGaps.bearish}S
                          </div>
                          <div className="text-[10px] text-[#9CA3AF]">{row.liquiditySummary}</div>
                        </td>
                        <td className="px-3 py-3 align-top font-mono text-[#D1D5DB] tabular-nums">
                          <div>
                            RSI {row.rsi !== null ? row.rsi.toFixed(1) : '—'} · MACD{' '}
                            {row.macd ? row.macd.bias : '—'}
                          </div>
                          <div className="text-[10px] text-[#9CA3AF]">
                            ATR {row.atr !== null ? row.atr : '—'} ({row.volatilityState})
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top font-mono">
                          <span
                            className={
                              row.freshness === 'LIVE'
                                ? 'text-[#22C55E]'
                                : row.freshness === 'DELAYED'
                                  ? 'text-[#E5C158]'
                                  : 'text-[#EF4444]'
                            }
                          >
                            {row.freshness}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right align-top font-mono tabular-nums">
                          <span className="text-[#22C55E]">{row.buyQuality}</span>
                          <span className="text-[#6B7280]"> / </span>
                          <span className="text-[#EF4444]">{row.sellQuality}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* SMC Zones Inventory Table */}
          <section className="overflow-hidden rounded-xl border border-[#1A1F2B] bg-[#0A0C10]">
            <div className="border-b border-[#161B24] px-5 py-3.5">
              <h2 className="font-display text-base font-bold text-[#F9FAFB]">
                Detected Order Blocks, Fair Value Gaps &amp; Liquidity Pools
              </h2>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#161B24] text-[#9CA3AF]">
                    <th className="px-5 py-3">Zone Type</th>
                    <th className="px-4 py-3 text-right">Upper Bound</th>
                    <th className="px-4 py-3 text-right">Lower Bound</th>
                    <th className="px-5 py-3 text-right">Mitigation State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#171C26] font-mono tabular-nums">
                  {[
                    ...(smc?.orderBlocks ?? []),
                    ...(smc?.fairValueGaps ?? []),
                    ...(smc?.liquidityZones ?? []),
                  ].length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-5 py-8 text-center font-sans text-[#9CA3AF]">
                        No prominent unmitigated SMC imbalances detected in the active lookback window.
                      </td>
                    </tr>
                  ) : (
                    [
                      ...(smc?.orderBlocks ?? []),
                      ...(smc?.fairValueGaps ?? []),
                      ...(smc?.liquidityZones ?? []),
                    ].map((zone) => (
                      <tr key={zone.id}>
                        <td className="px-5 py-3 font-sans font-semibold text-[#F3F4F6]">
                          {zone.label}
                        </td>
                        <td className="px-4 py-3 text-right text-[#D1D5DB]">
                          {formatPrice(zone.top, symbol)}
                        </td>
                        <td className="px-4 py-3 text-right text-[#D1D5DB]">
                          {formatPrice(zone.bottom, symbol)}
                        </td>
                        <td className="px-5 py-3 text-right font-sans">
                          <span
                            className={
                              zone.mitigated ? 'text-[#6B7280]' : 'text-[#E5C158]'
                            }
                          >
                            {zone.mitigated ? 'Mitigated' : 'Active / Unmitigated'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
