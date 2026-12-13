import { useEffect, useRef, useState } from 'react';
import type {
  AiSignalResult,
  AnalyzeApiResponse,
  BacktestApiResponse,
  BacktestSummary,
  ChartPositionDrawing,
  MarketSymbol,
  Timeframe,
} from './shared/types';
import {
  DEFAULT_CHART_TOGGLES,
  type AppView,
  type ChartOverlayToggles,
} from './lib/constants';
import { safeFetchJson, useMarketDataStore } from './lib/useMarketDataStore';
import { formatTargetRiskReward } from './lib/formatters';
import {
  AnalysisRequestCoordinator,
  loadHistoricalSignalAsActive,
  markSignalsSuperseded,
  type AnalysisLifecycleState,
} from './lib/analysisController';
import {
  loadSavedPositionDrawings,
  reconcileSavedPositionDrawings,
  resetPositionDrawingLevels,
  savePositionDrawings,
} from './lib/positionTool';
import { loadSavedTimezone, saveTimezonePreference } from './lib/timezones';
import { TopBar } from './components/TopBar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { TerminalView } from './components/TerminalView';
import { MarketsView } from './components/MarketsView';
import { SignalsView } from './components/SignalsView';
import { JournalView } from './components/JournalView';
import { AnalysisView } from './components/AnalysisView';
import { HowItWorksView } from './components/HowItWorksView';
import { useTradingJournalStore } from './lib/useTradingJournalStore';

const SIGNAL_HISTORY_STORAGE_KEY = 'gold_ai_pro_signal_history_v1';
const CHART_TOGGLES_STORAGE_KEY = 'gold_ai_pro_chart_toggles_v1';

function loadSavedSignals(): AiSignalResult[] {
  try {
    const raw = localStorage.getItem(SIGNAL_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (s): s is AiSignalResult =>
          Boolean(
            s &&
              typeof s === 'object' &&
              typeof (s as AiSignalResult).symbol === 'string' &&
              typeof (s as AiSignalResult).timeframe === 'string' &&
              (s as AiSignalResult).entryZone &&
              (s as AiSignalResult).takeProfits,
          ),
      )
      .map((s, idx) => ({
        ...s,
        lifecycleStatus:
          s.lifecycleStatus ?? (idx === 0 ? 'ACTIVE' : 'HISTORICAL'),
        riskRewardTp1:
          s.riskRewardTp1 ??
          formatTargetRiskReward(s.entryZone.optimal, s.stopLoss, s.takeProfits.tp1),
        riskRewardTp2:
          s.riskRewardTp2 ??
          formatTargetRiskReward(s.entryZone.optimal, s.stopLoss, s.takeProfits.tp2),
        riskRewardTp3:
          s.riskRewardTp3 ??
          formatTargetRiskReward(s.entryZone.optimal, s.stopLoss, s.takeProfits.tp3),
      }));
  } catch {
    return [];
  }
}

function saveSignalHistory(signals: AiSignalResult[]): void {
  try {
    localStorage.setItem(SIGNAL_HISTORY_STORAGE_KEY, JSON.stringify(signals));
  } catch {
    // Ignore storage quota errors
  }
}

function loadSavedToggles(): ChartOverlayToggles {
  try {
    const raw = localStorage.getItem(CHART_TOGGLES_STORAGE_KEY);
    if (!raw) return DEFAULT_CHART_TOGGLES;
    return { ...DEFAULT_CHART_TOGGLES, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_CHART_TOGGLES;
  }
}

function createInitialLifecycleState(): AnalysisLifecycleState {
  const savedSignals = loadSavedSignals();
  const initialActive =
    savedSignals.find((s) => s.lifecycleStatus === 'ACTIVE') ?? null;

  if (!initialActive) {
    savePositionDrawings([]);
    return {
      activeRequestId: null,
      analyzing: false,
      activeSignal: null,
      positionDrawings: [],
      signalHistory: markSignalsSuperseded(savedSignals),
      analysisError: null,
    };
  }

  const savedDrawings = loadSavedPositionDrawings();
  const reconciled = reconcileSavedPositionDrawings(savedDrawings, [initialActive]);
  savePositionDrawings(reconciled);

  return {
    activeRequestId: initialActive.requestId ?? null,
    analyzing: false,
    activeSignal: initialActive,
    positionDrawings: reconciled,
    signalHistory: savedSignals,
    analysisError: null,
  };
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('terminal');
  const [symbol, setSymbol] = useState<MarketSymbol>('XAUUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('M15');
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);
  const [chartOnly, setChartOnly] = useState<boolean>(false);
  const savedScrollYRef = useRef<number>(0);

  const {
    activeMarketData,
    computedFreshness,
    activeStreamStatus,
    streamStatus,
    livePricesBySymbol,
    loadingCandles,
    lastLatencyMs,
    watchlist,
    loadingWatchlist,
    cooldownRemainingSec,
    isPageHidden,
    fetchCandles,
    fetchWatchlist,
  } = useMarketDataStore(symbol, timeframe, autoRefresh);

  const journal = useTradingJournalStore({
    latestPricesBySymbol: livePricesBySymbol,
    streamStatus,
  });
  const [journalAlertDismissed, setJournalAlertDismissed] = useState(false);

  const [toggles, setToggles] = useState<ChartOverlayToggles>(loadSavedToggles);
  const [timezone, setTimezone] = useState<string>(loadSavedTimezone);

  const [lifecycleState, setLifecycleState] = useState<AnalysisLifecycleState>(
    createInitialLifecycleState,
  );

  const coordinatorRef = useRef<AnalysisRequestCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new AnalysisRequestCoordinator(
      lifecycleState,
      (nextState) => {
        setLifecycleState(nextState);
        savePositionDrawings(nextState.positionDrawings);
        saveSignalHistory(nextState.signalHistory);
      },
    );
  }

  useEffect(() => {
    return () => {
      coordinatorRef.current?.cancelActiveRequest();
    };
  }, []);

  const {
    analyzing,
    activeSignal,
    positionDrawings,
    signalHistory,
    analysisError,
  } = lifecycleState;

  const handleSelectTimezone = (nextTz: string) => {
    setTimezone(nextTz);
    saveTimezonePreference(nextTz);
  };

  const [evaluatingOutcomes, setEvaluatingOutcomes] = useState<boolean>(false);
  const [backtestMap, setBacktestMap] = useState<Record<string, BacktestSummary>>({});
  const [runningBacktest, setRunningBacktest] = useState<boolean>(false);
  const [backtestError, setBacktestError] = useState<string | null>(null);

  useEffect(() => {
    if (activeView === 'markets' && !watchlist) {
      void fetchWatchlist();
    }
  }, [activeView, watchlist, fetchWatchlist]);

  useEffect(() => {
    if (activeView !== 'terminal' && chartOnly) {
      setChartOnly(false);
    }
  }, [activeView, chartOnly]);

  useEffect(() => {
    if (!chartOnly || typeof document === 'undefined') return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyOverscroll = body.style.overscrollBehavior;

    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';

    return () => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, [chartOnly]);

  const handleEnterChartOnly = () => {
    if (typeof window !== 'undefined') {
      savedScrollYRef.current = window.scrollY;
    }
    setChartOnly(true);
  };

  const handleExitChartOnly = () => {
    const restoreY = savedScrollYRef.current;
    setChartOnly(false);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.scrollTo(0, restoreY);
        window.setTimeout(() => {
          window.scrollTo(0, restoreY);
        }, 50);
      });
    }
  };

  const handleToggleOverlay = (key: keyof ChartOverlayToggles) => {
    setToggles((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(CHART_TOGGLES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const handleRunAnalysis = async () => {
    if (!activeMarketData?.available || activeMarketData.candles.length === 0) return;

    const reqSymbol = symbol;
    const reqTimeframe = timeframe;

    // Automatically ensure Position Box overlay is enabled when user triggers analysis
    setToggles((prev) => {
      if (prev.positionTool) return prev;
      const next = { ...prev, positionTool: true };
      try {
        localStorage.setItem(CHART_TOGGLES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });

    const prevActiveSignalId = coordinatorRef.current?.getState().activeSignal?.id ?? null;

    const nextState = await coordinatorRef.current!.run(({ requestId, signal: abortSignal }) =>
      safeFetchJson<AnalyzeApiResponse>('/api/analysis/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: reqSymbol,
          timeframe: reqTimeframe,
          requestId,
        }),
        signal: abortSignal,
      }),
    );

    if (
      nextState.activeSignal &&
      !nextState.analyzing &&
      !nextState.analysisError &&
      nextState.activeSignal.id !== prevActiveSignalId
    ) {
      setJournalAlertDismissed(false);
      void journal.recordAnalysisToJournal(nextState.activeSignal);
    }
  };

  const handleEvaluateOutcomes = async () => {
    if (signalHistory.length === 0) return;
    setEvaluatingOutcomes(true);
    try {
      const res = await safeFetchJson<{ ok: boolean; signals?: AiSignalResult[] }>(
        '/api/analysis/evaluate-signals',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signals: signalHistory }),
        },
      );
      if (res.ok && res.data?.ok && Array.isArray(res.data.signals)) {
        const updated = res.data.signals.map((sig) => ({
          ...sig,
          lifecycleStatus:
            sig.id === coordinatorRef.current?.getState().activeSignal?.id
              ? ('ACTIVE' as const)
              : (sig.lifecycleStatus ?? ('SUPERSEDED' as const)),
        }));
        coordinatorRef.current!.syncExternalState({ signalHistory: updated });
        setLifecycleState((prev) => ({ ...prev, signalHistory: updated }));
        saveSignalHistory(updated);
      }
    } finally {
      setEvaluatingOutcomes(false);
    }
  };

  const handleRunBacktest = async () => {
    setRunningBacktest(true);
    setBacktestError(null);
    try {
      const res = await safeFetchJson<BacktestApiResponse>('/api/analysis/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, timeframe }),
      });
      if (!res.ok || !res.data?.ok || !res.data.backtest) {
        setBacktestError(
          res.data?.error?.message ?? res.parseError ?? 'Backtest failed.',
        );
        return;
      }
      const key = `${symbol}:${timeframe}`;
      setBacktestMap((prev) => ({ ...prev, [key]: res.data!.backtest! }));
    } catch (err) {
      setBacktestError(
        err instanceof Error ? err.message : 'Unable to run historical backtest.',
      );
    } finally {
      setRunningBacktest(false);
    }
  };

  const handleSelectSymbolFromMarkets = (nextSymbol: MarketSymbol) => {
    if (nextSymbol !== symbol) {
      coordinatorRef.current?.cancelActiveRequest();
    }
    setSymbol(nextSymbol);
    coordinatorRef.current?.syncExternalState({ analysisError: null });
    setLifecycleState((prev) => ({ ...prev, analysisError: null }));
    setActiveView('terminal');
  };

  const handleLoadSignalInTerminal = (sig: AiSignalResult) => {
    coordinatorRef.current?.cancelActiveRequest();
    setSymbol(sig.symbol);
    setTimeframe(sig.timeframe);
    const nextState = loadHistoricalSignalAsActive(
      coordinatorRef.current!.getState(),
      sig,
    );
    coordinatorRef.current!.syncExternalState(nextState);
    setLifecycleState(nextState);
    savePositionDrawings(nextState.positionDrawings);
    saveSignalHistory(nextState.signalHistory);
    setActiveView('terminal');
  };

  const handleUpdatePositionDrawing = (updatedDrawing: ChartPositionDrawing) => {
    setLifecycleState((prev) => {
      const nextDrawings = prev.positionDrawings.map((d) =>
        d.id === updatedDrawing.id ? updatedDrawing : d,
      );
      coordinatorRef.current?.syncExternalState({ positionDrawings: nextDrawings });
      savePositionDrawings(nextDrawings);
      return { ...prev, positionDrawings: nextDrawings };
    });
  };

  const handleDeletePositionDrawing = (id: string) => {
    setLifecycleState((prev) => {
      const nextDrawings = prev.positionDrawings.filter((d) => d.id !== id);
      coordinatorRef.current?.syncExternalState({ positionDrawings: nextDrawings });
      savePositionDrawings(nextDrawings);
      return { ...prev, positionDrawings: nextDrawings };
    });
  };

  const handleResetPositionDrawing = (id: string) => {
    setLifecycleState((prev) => {
      const nextDrawings = prev.positionDrawings.map((d) =>
        d.id === id ? resetPositionDrawingLevels(d) : d,
      );
      coordinatorRef.current?.syncExternalState({ positionDrawings: nextDrawings });
      savePositionDrawings(nextDrawings);
      return { ...prev, positionDrawings: nextDrawings };
    });
  };

  const handleClearHistory = () => {
    coordinatorRef.current?.syncExternalState({ signalHistory: [] });
    setLifecycleState((prev) => ({ ...prev, signalHistory: [] }));
    try {
      localStorage.removeItem(SIGNAL_HISTORY_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const canAnalyze = Boolean(
    activeMarketData?.available && activeMarketData.candles.length > 0,
  );
  const currentBacktest = backtestMap[`${symbol}:${timeframe}`] ?? null;

  return (
    <div
      className={
        chartOnly
          ? 'h-[100dvh] w-screen overflow-hidden bg-[#060709] text-[#F3F4F6]'
          : 'min-h-screen overflow-x-hidden bg-[#060709] text-[#F3F4F6] pb-24 md:pb-10'
      }
    >
      {!chartOnly && (
        <TopBar
          activeView={activeView}
          onSelectView={setActiveView}
          onRunAnalysis={handleRunAnalysis}
          analyzing={analyzing}
          canAnalyze={canAnalyze}
          freshness={computedFreshness}
          streamStatus={activeStreamStatus}
        />
      )}

      <main
        className={
          chartOnly
            ? 'h-full w-full max-w-none p-0 m-0'
            : 'mx-auto max-w-[1640px] px-3.5 py-4 sm:px-6 sm:py-4'
        }
      >
        {!chartOnly &&
          activeView !== 'journal' &&
          !journalAlertDismissed &&
          (journal.dbError || journal.pendingUnsavedRecords.length > 0) && (
            <div className="mb-3 flex flex-col gap-2 rounded-xl border border-[#E5C158]/40 bg-[#0D1017] px-3.5 py-2.5 text-xs text-[#FDE68A] sm:flex-row sm:items-center sm:justify-between">
              <div>
                <span className="font-bold text-[#E5C158]">Trading Journal Sync: </span>
                <span>
                  {journal.dbError ??
                    `${journal.pendingUnsavedRecords.length} analysis record(s) awaiting cloud persistence.`}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!journal.user ? (
                  <button
                    type="button"
                    disabled={journal.signingIn}
                    onClick={() => void journal.signInWithGoogle()}
                    className="rounded-lg bg-gradient-to-b from-[#F0CF6B] to-[#C89B2B] px-3 py-1.5 text-[11px] font-extrabold text-[#060709] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {journal.signingIn ? 'Signing In...' : 'Sign In with Google'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void journal.retryPendingCloudSaves()}
                    className="rounded-lg border border-[#D4AF37]/45 bg-[#141923] px-3 py-1.5 text-[11px] font-semibold text-[#E5C158]"
                  >
                    Retry Cloud Save
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveView('journal')}
                  className="rounded-lg border border-[#232936] bg-[#11151E] px-2.5 py-1.5 text-[11px] font-medium text-[#D1D5DB]"
                >
                  Open Journal
                </button>
                <button
                  type="button"
                  onClick={() => setJournalAlertDismissed(true)}
                  className="px-1.5 py-1 text-[11px] text-[#9CA3AF] hover:text-[#F3F4F6]"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

        {activeView === 'terminal' && (
          <TerminalView
            symbol={symbol}
            timeframe={timeframe}
            marketData={activeMarketData}
            freshness={computedFreshness}
            activeStreamStatus={activeStreamStatus}
            streamStatus={streamStatus}
            loading={loadingCandles}
            lastLatencyMs={lastLatencyMs}
            autoRefresh={autoRefresh}
            isPageHidden={isPageHidden}
            cooldownRemainingSec={cooldownRemainingSec}
            timezone={timezone}
            toggles={toggles}
            activeSignal={activeSignal}
            positionDrawings={positionDrawings}
            signalHistory={signalHistory}
            backtest={currentBacktest}
            runningBacktest={runningBacktest}
            backtestError={backtestError}
            evaluatingOutcomes={evaluatingOutcomes}
            analyzing={analyzing}
            analysisError={analysisError}
            chartOnly={chartOnly}
            onEnterChartOnly={handleEnterChartOnly}
            onExitChartOnly={handleExitChartOnly}
            onSelectSymbol={(s) => {
              if (s !== symbol) {
                coordinatorRef.current?.cancelActiveRequest();
              }
              setSymbol(s);
              coordinatorRef.current?.syncExternalState({ analysisError: null });
              setLifecycleState((prev) => ({ ...prev, analysisError: null }));
            }}
            onSelectTimeframe={(tf) => {
              if (tf !== timeframe) {
                coordinatorRef.current?.cancelActiveRequest();
              }
              setTimeframe(tf);
              coordinatorRef.current?.syncExternalState({ analysisError: null });
              setLifecycleState((prev) => ({ ...prev, analysisError: null }));
            }}
            onSelectTimezone={handleSelectTimezone}
            onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
            onRefresh={() => void fetchCandles(symbol, timeframe, true)}
            onToggleOverlay={handleToggleOverlay}
            onRunAnalysis={handleRunAnalysis}
            onOpenFullAnalysis={() => setActiveView('analysis')}
            onOpenSignalsView={() => setActiveView('signals')}
            onEvaluateOutcomes={handleEvaluateOutcomes}
            onRunBacktest={handleRunBacktest}
            onLoadSignalInTerminal={handleLoadSignalInTerminal}
            onUpdatePositionDrawing={handleUpdatePositionDrawing}
            onDeletePositionDrawing={handleDeletePositionDrawing}
            onResetPositionDrawing={handleResetPositionDrawing}
          />
        )}

        {activeView === 'markets' && (
          <MarketsView
            watchlist={watchlist}
            loading={loadingWatchlist}
            onRefresh={() => void fetchWatchlist(true)}
            onSelectMarket={handleSelectSymbolFromMarkets}
          />
        )}

        {activeView === 'signals' && (
          <SignalsView
            symbol={symbol}
            timeframe={timeframe}
            signals={signalHistory}
            activeSignalId={activeSignal?.id ?? null}
            canAnalyze={canAnalyze}
            analyzing={analyzing}
            evaluatingOutcomes={evaluatingOutcomes}
            backtest={currentBacktest}
            runningBacktest={runningBacktest}
            backtestError={backtestError}
            onRunAnalysis={handleRunAnalysis}
            onEvaluateOutcomes={handleEvaluateOutcomes}
            onRunBacktest={handleRunBacktest}
            onLoadSignalInTerminal={handleLoadSignalInTerminal}
            onClearHistory={handleClearHistory}
          />
        )}

        {activeView === 'journal' && (
          <JournalView
            authReady={journal.authReady}
            user={journal.user}
            signingIn={journal.signingIn}
            records={journal.records}
            filteredRecords={journal.filteredRecords}
            pendingUnsavedRecords={journal.pendingUnsavedRecords}
            loadingCloud={journal.loadingCloud}
            reconciling={journal.reconciling}
            dbError={journal.dbError}
            lastReconcileAt={journal.lastReconcileAt}
            staleMonitorSymbols={journal.staleMonitorSymbols}
            filters={journal.filters}
            summaryStats={journal.summaryStats}
            symbolStats={journal.symbolStats}
            onUpdateFilters={(updater) => journal.setFilters(updater)}
            onResetFilters={journal.resetFilters}
            onRetryPendingCloudSaves={journal.retryPendingCloudSaves}
            onReconcileWithMarket={journal.reconcileWithMarket}
            onRestoreFromJsonBackup={journal.restoreFromJsonBackup}
            onSignIn={journal.signInWithGoogle}
            onSignOut={journal.signOut}
            onLoadSignalInTerminal={handleLoadSignalInTerminal}
          />
        )}

        {activeView === 'analysis' && (
          <AnalysisView
            symbol={symbol}
            timeframe={timeframe}
            marketData={activeMarketData}
            freshness={computedFreshness}
            timezone={timezone}
            activeSignal={activeSignal}
            analyzing={analyzing}
            analysisError={analysisError}
            onRunAnalysis={handleRunAnalysis}
            onRefreshData={() => void fetchCandles(symbol, timeframe, true)}
          />
        )}

        {activeView === 'how-it-works' && <HowItWorksView />}
      </main>

      {!chartOnly && (
        <MobileBottomNav activeView={activeView} onSelectView={setActiveView} />
      )}
    </div>
  );
}
