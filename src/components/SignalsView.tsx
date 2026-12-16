import { useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Loader2,
  PauseCircle,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AiSignalResult,
  BacktestSummary,
  MarketSymbol,
  SignalDirection,
  Timeframe,
} from '../shared/types';
import {
  formatDateTimeShort,
  formatDateTimeUtcShort,
  formatFreshnessBadge,
  formatPrice,
  formatTargetRiskReward,
} from '../lib/formatters';

interface SignalsViewProps {
  symbol: MarketSymbol;
  timeframe: Timeframe;
  signals: AiSignalResult[];
  activeSignalId?: string | null;
  canAnalyze: boolean;
  analyzing: boolean;
  evaluatingOutcomes: boolean;
  backtest: BacktestSummary | null;
  runningBacktest: boolean;
  backtestError: string | null;
  onRunAnalysis: () => void;
  onEvaluateOutcomes: () => void;
  onRunBacktest: () => void;
  onLoadSignalInTerminal: (signal: AiSignalResult) => void;
  onClearHistory: () => void;
}

const FILTERS: ('ALL' | SignalDirection)[] = ['ALL', 'BUY', 'SELL', 'WAIT'];

function formatOutcomeText(outcome: AiSignalResult['outcome']): {
  label: string;
  colorClass: string;
} {
  switch (outcome) {
    case 'TP3_HIT':
      return { label: 'TP3 Hit (Live Bars)', colorClass: 'text-[#22C55E]' };
    case 'TP2_HIT':
      return { label: 'TP2 Hit (Live Bars)', colorClass: 'text-[#22C55E]' };
    case 'TP1_HIT':
      return { label: 'TP1 Hit (Live Bars)', colorClass: 'text-[#22C55E]' };
    case 'SL_HIT':
      return { label: 'SL Hit (Live Bars)', colorClass: 'text-[#EF4444]' };
    case 'HYPOTHETICAL':
      return { label: 'Hypothetical (Not Traded)', colorClass: 'text-[#E5C158]' };
    default:
      return { label: 'Pending Forward Outcome', colorClass: 'text-[#9CA3AF]' };
  }
}

export function SignalsView({
  symbol,
  timeframe,
  signals,
  activeSignalId = null,
  canAnalyze,
  analyzing,
  evaluatingOutcomes,
  backtest,
  runningBacktest,
  backtestError,
  onRunAnalysis,
  onEvaluateOutcomes,
  onRunBacktest,
  onLoadSignalInTerminal,
  onClearHistory,
}: SignalsViewProps) {
  const [filter, setFilter] = useState<'ALL' | SignalDirection>('ALL');

  const filtered = signals.filter((s) => filter === 'ALL' || s.signal === filter);

  // Live forward-tested summary from stored non-WAIT signals only
  const actionableSignals = signals.filter((s) => s.signal !== 'WAIT');
  const resolvedForward = actionableSignals.filter(
    (s) =>
      s.outcome === 'TP1_HIT' ||
      s.outcome === 'TP2_HIT' ||
      s.outcome === 'TP3_HIT' ||
      s.outcome === 'SL_HIT',
  );
  const forwardWins = resolvedForward.filter((s) => s.outcome !== 'SL_HIT');
  const forwardTp1 = resolvedForward.filter((s) => s.outcome !== 'SL_HIT').length;
  const forwardTp2 = resolvedForward.filter(
    (s) => s.outcome === 'TP2_HIT' || s.outcome === 'TP3_HIT',
  ).length;
  const forwardTp3 = resolvedForward.filter((s) => s.outcome === 'TP3_HIT').length;
  const forwardSl = resolvedForward.filter((s) => s.outcome === 'SL_HIT').length;
  const forwardWinRate =
    resolvedForward.length > 0
      ? Math.round((forwardWins.length / resolvedForward.length) * 1000) / 10
      : null;

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F9FAFB]">
            AI Signal Log &amp; Performance
          </h1>
          <p className="text-sm text-[#9CA3AF]">
            Smart Money &amp; ICT signals grounded on Twelve Data market feeds, with live forward tracking and historical walk-forward backtesting
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-[#1A1F2B] bg-[#0A0C10] p-1">
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`min-h-[36px] rounded-md px-3 py-1 font-mono text-xs font-semibold transition-colors ${
                  filter === f
                    ? 'bg-[#D4AF37] text-[#060709]'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onRunAnalysis}
            disabled={!canAnalyze || analyzing}
            aria-busy={analyzing}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#060709] transition-colors hover:bg-[#E5C158] disabled:cursor-not-allowed disabled:bg-[#1A1F2B] disabled:text-[#6B7280]"
          >
            {analyzing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Analyzing {symbol}...</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>Scan {symbol} ({timeframe})</span>
              </>
            )}
          </button>

          {actionableSignals.length > 0 && (
            <button
              type="button"
              onClick={onEvaluateOutcomes}
              disabled={evaluatingOutcomes}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#1A1F2B] bg-[#0A0C10] px-3 py-2 text-xs font-semibold text-[#E5E7EB] transition-colors hover:border-[#D4AF37]/50 hover:text-[#E5C158] disabled:opacity-50"
            >
              {evaluatingOutcomes ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF37]" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-[#D4AF37]" />
              )}
              <span>Check Outcomes</span>
            </button>
          )}

          {signals.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              aria-label="Clear signal log"
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#1A1F2B] bg-[#0A0C10] px-3 py-2 text-xs font-medium text-[#9CA3AF] transition-colors hover:border-[#EF4444]/50 hover:text-[#FCA5A5]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Performance Tracking Section: Live Forward Log vs Historical Backtest */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Panel A: Live Forward Signal Outcomes */}
        <section className="space-y-4 rounded-xl border border-[#1A1F2B] bg-[#0A0C10] p-5">
          <div className="flex items-center justify-between border-b border-[#161B24] pb-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#D4AF37]" />
              <div>
                <h2 className="font-display text-sm font-bold text-[#F9FAFB]">
                  Live Forward-Test Performance
                </h2>
                <p className="font-mono text-[10px] text-[#9CA3AF]">
                  CONFIRMED BUY/SELL SIGNALS ONLY · WAIT SETUPS EXCLUDED
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] text-[#9CA3AF]">
              FORWARD LOG
            </span>
          </div>

          {actionableSignals.length === 0 ? (
            <p className="text-xs leading-relaxed text-[#9CA3AF]">
              No confirmed BUY/SELL forward signals logged yet. Forward outcomes are evaluated strictly against subsequent Twelve Data OHLC bars without look-ahead bias (hypothetical WAIT setups are never counted as trades).
            </p>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-4">
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Evaluated</div>
                  <div className="mt-0.5 text-base font-bold text-[#F9FAFB]">
                    {actionableSignals.length}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Resolved</div>
                  <div className="mt-0.5 text-base font-bold text-[#F9FAFB]">
                    {resolvedForward.length}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Forward Win Rate</div>
                  <div className="mt-0.5 text-base font-bold text-[#E5C158]">
                    {forwardWinRate !== null ? `${forwardWinRate}%` : 'Pending'}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">TP1 / TP2 / TP3 / SL</div>
                  <div className="mt-0.5 text-sm font-bold text-[#D1D5DB]">
                    {forwardTp1} / {forwardTp2} / {forwardTp3} /{' '}
                    <span className="text-[#EF4444]">{forwardSl}</span>
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-[#9CA3AF]">
                Evaluation Period: {formatDateTimeUtcShort(actionableSignals[actionableSignals.length - 1]?.generatedAt)} –{' '}
                {formatDateTimeUtcShort(actionableSignals[0]?.generatedAt)}
              </p>
            </div>
          )}
        </section>

        {/* Panel B: Causal Walk-Forward Historical Backtest */}
        <section className="space-y-4 rounded-xl border border-[#1A1F2B] bg-[#0A0C10] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#161B24] pb-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#D4AF37]" />
              <div>
                <h2 className="font-display text-sm font-bold text-[#F9FAFB]">
                  Historical Strategy Backtest ({symbol} · {timeframe})
                </h2>
                <p className="font-mono text-[10px] text-[#9CA3AF]">
                  CAUSAL WALK-FORWARD ON TWELVE DATA OHLC (ZERO LOOK-AHEAD)
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onRunBacktest}
              disabled={!canAnalyze || runningBacktest}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runningBacktest ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Testing</span>
                </>
              ) : (
                <span>Run Backtest</span>
              )}
            </button>
          </div>

          {backtestError && (
            <p className="text-xs text-[#FCA5A5]">{backtestError}</p>
          )}

          {backtest ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-4">
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Sample Size</div>
                  <div className="mt-0.5 text-base font-bold text-[#F9FAFB]">
                    {backtest.resolvedSignals}{' '}
                    <span className="text-[11px] font-normal text-[#9CA3AF]">
                      / {backtest.totalSignalsTested} ({backtest.lookbackBars} bars)
                    </span>
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Historical Win Rate</div>
                  <div
                    className={`mt-0.5 text-base font-bold ${
                      backtest.winRate >= 50 ? 'text-[#22C55E]' : 'text-[#F97316]'
                    }`}
                  >
                    {backtest.winRate}%
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Avg Realized R</div>
                  <div
                    className={`mt-0.5 text-base font-bold ${
                      backtest.avgRiskReward >= 0 ? 'text-[#E5C158]' : 'text-[#EF4444]'
                    }`}
                  >
                    {backtest.avgRiskReward >= 0 ? '+' : ''}
                    {backtest.avgRiskReward}R
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-[#9CA3AF]">Evaluation Period</div>
                  <div className="mt-0.5 text-[11px] font-semibold text-[#D1D5DB]">
                    {backtest.fromTime ? formatDateTimeUtcShort(backtest.fromTime * 1000) : '—'} –{' '}
                    {backtest.toTime ? formatDateTimeUtcShort(backtest.toTime * 1000) : '—'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 border-t border-[#171C26] pt-2.5 font-mono text-xs tabular-nums">
                <div>
                  <div className="font-sans text-[10px] text-[#9CA3AF]">TP1 Hit</div>
                  <div className="font-semibold text-[#22C55E]">{backtest.tp1HitRate}%</div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-[#9CA3AF]">TP2 Hit</div>
                  <div className="font-semibold text-[#22C55E]">{backtest.tp2HitRate}%</div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-[#9CA3AF]">TP3 Hit</div>
                  <div className="font-semibold text-[#22C55E]">{backtest.tp3HitRate}%</div>
                </div>
                <div>
                  <div className="font-sans text-[10px] text-[#9CA3AF]">SL Hit</div>
                  <div className="font-semibold text-[#EF4444]">{backtest.slHitRate}%</div>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-[#9CA3AF]">
                {backtest.methodologyNote} Setup Quality scores are structural alignment rubrics — never a statistical win probability without out-of-sample calibration.
              </p>
            </div>
          ) : (
            <p className="text-xs leading-relaxed text-[#9CA3AF]">
              Click <span className="font-semibold text-[#E5C158]">Run Backtest</span> to execute a causal walk-forward test across the 280 verified Twelve Data OHLC bars for {symbol} ({timeframe}). No historical metrics are invented before running.
            </p>
          )}
        </section>
      </div>

      {/* Signal Log Cards */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-[#1A1F2B] bg-[#0A0C10] px-6 py-14 text-center">
          <h2 className="font-display text-base font-semibold text-[#F3F4F6]">
            {signals.length === 0
              ? 'No signals generated yet'
              : `No ${filter} signals in session history`}
          </h2>
          <p className="max-w-md text-xs leading-relaxed text-[#9CA3AF]">
            {canAnalyze
              ? `Click "Scan ${symbol} (${timeframe})" to run institutional Smart Money Concepts and multi-timeframe AI analysis on live market data.`
              : 'Live market data is currently unavailable. Once Twelve Data connectivity is active, real-data signals generated in the terminal will be logged here.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filtered.map((sig) => {
            const isWait = sig.signal === 'WAIT';
            const isCurrentActive =
              Boolean(activeSignalId && sig.id === activeSignalId) &&
              sig.lifecycleStatus !== 'SUPERSEDED' &&
              sig.lifecycleStatus !== 'HISTORICAL';
            const lifecycleBadge = isCurrentActive
              ? 'CURRENT ACTIVE'
              : sig.lifecycleStatus === 'HISTORICAL'
                ? 'HISTORICAL'
                : 'SUPERSEDED';
            const dataBadge = formatFreshnessBadge(sig.dataStatus);
            const outcomeInfo = formatOutcomeText(sig.outcome);

            return (
              <article
                key={sig.id}
                className={`flex flex-col justify-between gap-4 rounded-xl border bg-[#0A0C10] p-5 ${
                  isCurrentActive ? 'border-[#D4AF37]/50' : 'border-[#1A1F2B]'
                }`}
              >
                <div className="space-y-3.5">
                  <div className="flex items-start justify-between gap-3 border-b border-[#161B24] pb-3.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {sig.signal === 'BUY' ? (
                        <ArrowUpRight className="h-5 w-5 shrink-0 text-[#22C55E]" />
                      ) : sig.signal === 'SELL' ? (
                        <ArrowDownRight className="h-5 w-5 shrink-0 text-[#EF4444]" />
                      ) : (
                        <PauseCircle className="h-5 w-5 shrink-0 text-[#E5C158]" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-base font-bold text-[#F9FAFB]">
                            {sig.symbol}
                          </span>
                          <span className="text-xs text-[#9CA3AF]">
                            · {sig.timeframe}
                          </span>
                          <span
                            className={`font-mono text-xs font-bold ${
                              sig.signal === 'BUY'
                                ? 'text-[#22C55E]'
                                : sig.signal === 'SELL'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#E5C158]'
                            }`}
                          >
                            · {isWait ? 'WAIT — NO TRADE' : sig.signal}
                          </span>
                          <span
                            className={`font-mono text-[10px] font-bold ${
                              isCurrentActive ? 'text-[#E5C158]' : 'text-[#6B7280]'
                            }`}
                          >
                            · {lifecycleBadge}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#9CA3AF] tabular-nums">
                          {formatDateTimeShort(sig.generatedAt)} · Spot{' '}
                          {formatPrice(sig.currentPrice, sig.symbol)} ·{' '}
                          <span className={dataBadge.colorClass}>{sig.dataStatus ?? 'LIVE'}</span>
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right font-mono tabular-nums">
                      <div className="font-sans text-[11px] text-[#9CA3AF]">Setup Quality</div>
                      <div className="text-sm font-bold text-[#E5C158]">
                        {sig.confidence}/100
                      </div>
                    </div>
                  </div>

                  {typeof sig.buyScore === 'number' && typeof sig.sellScore === 'number' && (
                    <div className="flex items-center justify-between border-b border-[#161B24] pb-2.5 font-mono text-[11px] tabular-nums">
                      <span className="text-[#22C55E]">BUY Quality: {sig.buyScore}/100</span>
                      <span className="text-[#EF4444]">SELL Quality: {sig.sellScore}/100</span>
                    </div>
                  )}

                  {isWait && (
                    <div className="border-b border-[#161B24] pb-2.5 text-[11px]">
                      <div className="font-mono font-bold text-[#E5C158]">
                        {sig.hypotheticalDirection
                          ? `HYPOTHETICAL ${sig.hypotheticalDirection} — NOT CONFIRMED — NOT AN ACTIVE TRADE`
                          : 'WAIT — NO HYPOTHETICAL POSITION BOX'}
                      </div>
                      <div className="text-[#D1D5DB]">
                        {sig.hypotheticalDirection
                          ? `Higher-scoring scenario shown: ${sig.hypotheticalDirection} (lower-scoring opposite scenario hidden from chart)`
                          : 'Both scores tied, below minimum threshold, or market data stale/unavailable.'}
                      </div>
                    </div>
                  )}

                  {/* Entry, SL, TP1, TP2, TP3 + separate R:R shown only when active or qualifying hypothetical exists */}
                  {sig.setupAvailable !== false &&
                  sig.dataStatus !== 'STALE' &&
                  sig.dataStatus !== 'UNAVAILABLE' &&
                  (!isWait || Boolean(sig.hypotheticalDirection)) ? (
                    (() => {
                      const rr1 =
                        sig.riskRewardTp1 ??
                        formatTargetRiskReward(
                          sig.entryZone.optimal,
                          sig.stopLoss,
                          sig.takeProfits.tp1,
                        );
                      const rr2 =
                        sig.riskRewardTp2 ??
                        formatTargetRiskReward(
                          sig.entryZone.optimal,
                          sig.stopLoss,
                          sig.takeProfits.tp2,
                        );
                      const rr3 =
                        sig.riskRewardTp3 ??
                        formatTargetRiskReward(
                          sig.entryZone.optimal,
                          sig.stopLoss,
                          sig.takeProfits.tp3,
                        );
                      return (
                        <div className="grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-5">
                          <div>
                            <div className="font-sans text-[11px] text-[#9CA3AF]">
                              {isWait ? 'Hyp Entry' : 'Entry'}
                            </div>
                            <div className="mt-0.5 font-semibold text-[#E5C158]">
                              {formatPrice(sig.entryZone.optimal, sig.symbol)}
                            </div>
                          </div>
                          <div>
                            <div className="font-sans text-[11px] text-[#9CA3AF]">
                              {isWait ? 'Hyp SL' : 'Stop Loss'}
                            </div>
                            <div className="mt-0.5 font-semibold text-[#EF4444]">
                              {formatPrice(sig.stopLoss, sig.symbol)}
                            </div>
                          </div>
                          <div>
                            <div className="font-sans text-[11px] text-[#9CA3AF]">
                              {isWait ? 'Hyp TP1' : 'TP1'}
                            </div>
                            <div className="mt-0.5 font-semibold text-[#22C55E]">
                              {formatPrice(sig.takeProfits.tp1, sig.symbol)}
                            </div>
                            <div className="text-[10px] text-[#9CA3AF]">{rr1}</div>
                          </div>
                          <div>
                            <div className="font-sans text-[11px] text-[#9CA3AF]">
                              {isWait ? 'Hyp TP2' : 'TP2'}
                            </div>
                            <div className="mt-0.5 font-semibold text-[#22C55E]">
                              {formatPrice(sig.takeProfits.tp2, sig.symbol)}
                            </div>
                            <div className="text-[10px] text-[#9CA3AF]">{rr2}</div>
                          </div>
                          <div>
                            <div className="font-sans text-[11px] text-[#9CA3AF]">
                              {isWait ? 'Hyp TP3' : 'TP3'}
                            </div>
                            <div className="mt-0.5 font-semibold text-[#22C55E]">
                              {formatPrice(sig.takeProfits.tp3, sig.symbol)}
                            </div>
                            <div className="text-[10px] text-[#9CA3AF]">{rr3}</div>
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    <div className="text-xs text-[#9CA3AF]">
                      Hypothetical levels unavailable for this snapshot.
                    </div>
                  )}

                  {sig.invalidationLevel !== null && sig.invalidationLevel !== undefined && (
                    <div className="text-[11px] leading-relaxed">
                      <span className="font-semibold text-[#FCA5A5]">Invalidation: </span>
                      <span className="font-mono font-semibold text-[#F9FAFB] tabular-nums">
                        {formatPrice(sig.invalidationLevel, sig.symbol)}
                      </span>
                      {sig.invalidationReason && (
                        <span className="text-[#9CA3AF]"> — {sig.invalidationReason}</span>
                      )}
                    </div>
                  )}

                  {isWait && sig.waitReasons && sig.waitReasons.length > 0 && (
                    <div className="space-y-1 text-xs">
                      <div className="font-semibold text-[#E5E7EB]">WAIT Rationale</div>
                      <ul className="space-y-1 text-[#D1D5DB]">
                        {sig.waitReasons.slice(0, 2).map((reason, idx) => (
                          <li key={idx}>· {reason}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {(sig.buyTriggerCondition || sig.sellTriggerCondition) && (
                    <div className="space-y-1 border-t border-[#1E2430] pt-2.5 text-[11px]">
                      {sig.buyTriggerCondition && (
                        <div>
                          <span className="font-mono font-semibold text-[#22C55E]">
                            BUY Trigger:{' '}
                          </span>
                          <span className="text-[#9CA3AF]">{sig.buyTriggerCondition}</span>
                        </div>
                      )}
                      {sig.sellTriggerCondition && (
                        <div>
                          <span className="font-mono font-semibold text-[#EF4444]">
                            SELL Trigger:{' '}
                          </span>
                          <span className="text-[#9CA3AF]">{sig.sellTriggerCondition}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <p className="text-xs leading-relaxed text-[#9CA3AF]">{sig.explanation}</p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1E2430] pt-3">
                  <div className="min-w-0">
                    <div className="truncate text-[11px] text-[#9CA3AF]">
                      {sig.marketStructure}
                    </div>
                    <div className={`font-mono text-[10px] font-semibold ${outcomeInfo.colorClass}`}>
                      {outcomeInfo.label}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onLoadSignalInTerminal(sig)}
                    className="min-h-[38px] shrink-0 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/20"
                  >
                    Load on Chart
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
