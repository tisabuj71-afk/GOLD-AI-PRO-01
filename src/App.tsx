import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveAnalysisState,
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
import {
  buildActiveAnalysisState,
  clearActiveAnalysisExistsCache,
  clearActiveAnalysisLocal,
  loadActiveAnalysisFromFirestore,
  loadActiveAnalysisLocal,
  normalizeOverlayConfig,
  reconcileActiveAnalysisStates,
  saveActiveAnalysisLocal,
  saveActiveAnalysisToFirestore,
} from './lib/activeAnalysisRepository';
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

function saveTogglesLocal(next: ChartOverlayToggles): void {
  try {
    localStorage.setItem(CHART_TOGGLES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function mergeSignalIntoHistory(
  history: AiSignalResult[],
  activeSignal: AiSignalResult,
): AiSignalResult[] {
  const activeNormalized: AiSignalResult = {
    ...activeSignal,
    lifecycleStatus: 'ACTIVE',
  };
  const rest = markSignalsSuperseded(
    history.filter((s) => s.id !== activeNormalized.id),
  );
  return [activeNormalized, ...rest].slice(0, 25);
}

function createInitialBootState(): {
  symbol: MarketSymbol;
  timeframe: Timeframe;
  toggles: ChartOverlayToggles;
  lifecycle: AnalysisLifecycleState;
} {
  const savedActive = loadActiveAnalysisLocal();
  const savedSignals = loadSavedSignals();

  if (savedActive) {
    const activeSig: AiSignalResult = {
      ...savedActive.activeSignal,
      lifecycleStatus: 'ACTIVE',
    };
    const reconciledDrawings = reconcileSavedPositionDrawings(
      savedActive.positionDrawings,
      [activeSig],
    );
    const mergedHistory = mergeSignalIntoHistory(savedSignals, activeSig);
    savePositionDrawings(reconciledDrawings);
    saveSignalHistory(mergedHistory);

    return {
      symbol: savedActive.symbol,
      timeframe: savedActive.timeframe,
      toggles: normalizeOverlayConfig(savedActive.overlayConfig),
      lifecycle: {
        activeRequestId: activeSig.requestId ?? null,
        analyzing: false,
        activeSignal: activeSig,
        positionDrawings: reconciledDrawings,
        signalHistory: mergedHistory,
        analysisError: null,
        analysisErrorMeta: null,
      },
    };
  }

  const initialActive =
    savedSignals.find((s) => s.lifecycleStatus === 'ACTIVE') ?? null;
  const savedToggles = loadSavedToggles();

  if (!initialActive) {
    savePositionDrawings([]);
    return {
      symbol: 'XAUUSD',
      timeframe: 'M15',
      toggles: savedToggles,
      lifecycle: {
        activeRequestId: null,
        analyzing: false,
        activeSignal: null,
        positionDrawings: [],
        signalHistory: markSignalsSuperseded(savedSignals),
        analysisError: null,
        analysisErrorMeta: null,
      },
    };
  }

  const savedDrawings = loadSavedPositionDrawings();
  const reconciled = reconcileSavedPositionDrawings(savedDrawings, [initialActive]);
  savePositionDrawings(reconciled);

  return {
    symbol: initialActive.symbol,
    timeframe: initialActive.timeframe,
    toggles: savedToggles,
    lifecycle: {
      activeRequestId: initialActive.requestId ?? null,
      analyzing: false,
      activeSignal: initialActive,
      positionDrawings: reconciled,
      signalHistory: savedSignals,
      analysisError: null,
      analysisErrorMeta: null,
    },
  };
}

export default function App() {
  const initialBoot = useMemo(createInitialBootState, []);

  const [activeView, setActiveView] = useState<AppView>('terminal');
  const [symbol, setSymbol] = useState<MarketSymbol>(initialBoot.symbol);
  const [timeframe, setTimeframe] = useState<Timeframe>(initialBoot.timeframe);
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

  const [toggles, setToggles] = useState<ChartOverlayToggles>(initialBoot.toggles);
  const [timezone, setTimezone] = useState<string>(loadSavedTimezone);

  const [lifecycleState, setLifecycleState] = useState<AnalysisLifecycleState>(
    initialBoot.lifecycle,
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

  const journalUidRef = useRef<string | null>(journal.user?.uid ?? null);
  journalUidRef.current = journal.user?.uid ?? null;
  const togglesRef = useRef<ChartOverlayToggles>(toggles);
  togglesRef.current = toggles;
  const activeSignalRef = useRef<AiSignalResult | null>(lifecycleState.activeSignal);
  activeSignalRef.current = lifecycleState.activeSignal;
  const positionDrawingsRef = useRef<ChartPositionDrawing[]>(lifecycleState.positionDrawings);
  positionDrawingsRef.current = lifecycleState.positionDrawings;

  const pendingCloudActiveRef = useRef<ActiveAnalysisState | null>(null);
  const cloudActiveDebounceRef = useRef<number | null>(null);
  const syncedRemoteUidRef = useRef<string | null>(null);

  const flushPendingCloudActiveSave = useCallback(async () => {
    if (cloudActiveDebounceRef.current !== null) {
      window.clearTimeout(cloudActiveDebounceRef.current);
      cloudActiveDebounceRef.current = null;
    }
    const uid = journalUidRef.current;
    const pending = pendingCloudActiveRef.current;
    if (!uid || !pending) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    pendingCloudActiveRef.current = null;
    try {
      await saveActiveAnalysisToFirestore(uid, { ...pending, ownerUid: uid });
    } catch {
      pendingCloudActiveRef.current = pending;
    }
  }, []);

  const persistActiveAnalysis = useCallback(
    (params: {
      signal: AiSignalResult;
      positionDrawings: ChartPositionDrawing[];
      overlayConfig: ChartOverlayToggles;
      immediateCloud?: boolean;
    }) => {
      const uid = journalUidRef.current ?? '';
      const docState = buildActiveAnalysisState({
        ownerUid: uid,
        signal: params.signal,
        positionDrawings: params.positionDrawings,
        overlayConfig: params.overlayConfig,
        updatedAtMs: Date.now(),
      });
      saveActiveAnalysisLocal(docState);
      pendingCloudActiveRef.current = docState;

      if (!uid) return;

      if (params.immediateCloud) {
        if (cloudActiveDebounceRef.current !== null) {
          window.clearTimeout(cloudActiveDebounceRef.current);
          cloudActiveDebounceRef.current = null;
        }
        void flushPendingCloudActiveSave();
      } else {
        if (cloudActiveDebounceRef.current !== null) {
          window.clearTimeout(cloudActiveDebounceRef.current);
        }
        cloudActiveDebounceRef.current = window.setTimeout(() => {
          cloudActiveDebounceRef.current = null;
          void flushPendingCloudActiveSave();
        }, 900);
      }
    },
    [flushPendingCloudActiveSave],
  );

  // Flush pending cloud active-analysis edits on background/pagehide and retry when returning online
  useEffect(() => {
    const onHideOrPageHide = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingCloudActiveSave();
      }
    };
    const onOnlineOrResume = () => {
      if (document.visibilityState !== 'hidden') {
        void flushPendingCloudActiveSave();
      }
    };
    document.addEventListener('visibilitychange', onHideOrPageHide);
    document.addEventListener('visibilitychange', onOnlineOrResume);
    window.addEventListener('pagehide', flushPendingCloudActiveSave);
    window.addEventListener('online', onOnlineOrResume);
    return () => {
      document.removeEventListener('visibilitychange', onHideOrPageHide);
      document.removeEventListener('visibilitychange', onOnlineOrResume);
      window.removeEventListener('pagehide', flushPendingCloudActiveSave);
      window.removeEventListener('online', onOnlineOrResume);
    };
  }, [flushPendingCloudActiveSave]);

  // Restore user's latest Active Analysis from Firestore on auth restore / cross-device login
  // STRICT: Never runs a new AI analysis and never creates duplicate Trading Journal entries
  useEffect(() => {
    if (!journal.authReady) return;
    const uid = journal.user?.uid ?? null;
    if (!uid) {
      syncedRemoteUidRef.current = null;
      return;
    }
    if (syncedRemoteUidRef.current === uid) {
      return;
    }
    syncedRemoteUidRef.current = uid;

    let cancelled = false;
    void (async () => {
      try {
        const remote = await loadActiveAnalysisFromFirestore(uid);
        if (cancelled) return;

        const currentSignal = activeSignalRef.current;
        const currentLocal =
          loadActiveAnalysisLocal() ??
          (currentSignal
            ? buildActiveAnalysisState({
                ownerUid: uid,
                signal: currentSignal,
                positionDrawings: positionDrawingsRef.current,
                overlayConfig: togglesRef.current,
                updatedAtMs: currentSignal.generatedAt || Date.now(),
              })
            : null);

        const { chosen, shouldPushLocalToRemote } = reconcileActiveAnalysisStates({
          local: currentLocal,
          remote,
          currentUid: uid,
        });

        if (chosen && !cancelled) {
          const restoredSignal: AiSignalResult = {
            ...chosen.activeSignal,
            lifecycleStatus: 'ACTIVE',
          };
          const restoredDrawings = reconcileSavedPositionDrawings(
            chosen.positionDrawings,
            [restoredSignal],
          );
          const restoredToggles = normalizeOverlayConfig(chosen.overlayConfig);

          const needsUiUpdate =
            !currentSignal ||
            currentSignal.id !== restoredSignal.id ||
            (remote && chosen.analysisId === remote.analysisId && chosen.updatedAtMs > (currentLocal?.updatedAtMs ?? 0));

          if (needsUiUpdate) {
            coordinatorRef.current?.cancelActiveRequest();
            setSymbol(chosen.symbol);
            setTimeframe(chosen.timeframe);
            setToggles(restoredToggles);
            saveTogglesLocal(restoredToggles);

            setLifecycleState((prev) => {
              const nextHistory = mergeSignalIntoHistory(
                prev.signalHistory,
                restoredSignal,
              );
              const nextLifecycle: AnalysisLifecycleState = {
                activeRequestId: restoredSignal.requestId ?? prev.activeRequestId,
                analyzing: false,
                activeSignal: restoredSignal,
                positionDrawings: restoredDrawings,
                signalHistory: nextHistory,
                analysisError: null,
                analysisErrorMeta: null,
              };
              coordinatorRef.current?.syncExternalState(nextLifecycle);
              savePositionDrawings(restoredDrawings);
              saveSignalHistory(nextHistory);
              return nextLifecycle;
            });
          }

          saveActiveAnalysisLocal({ ...chosen, ownerUid: uid });
        }

        if (shouldPushLocalToRemote && chosen && !cancelled) {
          await saveActiveAnalysisToFirestore(uid, { ...chosen, ownerUid: uid });
        }
      } catch {
        // Keep restored local active analysis intact if network temporarily unavailable
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [journal.authReady, journal.user?.uid]);

  useEffect(() => {
    return () => {
      if (cloudActiveDebounceRef.current !== null) {
        window.clearTimeout(cloudActiveDebounceRef.current);
      }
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
      saveTogglesLocal(next);
      if (activeSignalRef.current) {
        persistActiveAnalysis({
          signal: activeSignalRef.current,
          positionDrawings: positionDrawingsRef.current,
          overlayConfig: next,
          immediateCloud: false,
        });
      }
      return next;
    });
  };

  const handleRunAnalysis = async () => {
    if (!activeMarketData?.available || activeMarketData.candles.length === 0) return;
    if (coordinatorRef.current?.getState().analyzing) return;

    const reqSymbol = symbol;
    const reqTimeframe = timeframe;

    // Automatically ensure Position Box overlay is enabled when user triggers analysis
    let effectiveToggles = togglesRef.current;
    if (!effectiveToggles.positionTool) {
      effectiveToggles = { ...effectiveToggles, positionTool: true };
      setToggles(effectiveToggles);
      saveTogglesLocal(effectiveToggles);
    }

    const prevActiveSignalId = coordinatorRef.current?.getState().activeSignal?.id ?? null;

    const nextState = await coordinatorRef.current!.run(
      ({ requestId, signal: abortSignal }) =>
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
      { dedupeKey: `${reqSymbol}:${reqTimeframe}` },
    );

    if (
      nextState.activeSignal &&
      !nextState.analyzing &&
      !nextState.analysisError &&
      nextState.activeSignal.id !== prevActiveSignalId
    ) {
      persistActiveAnalysis({
        signal: nextState.activeSignal,
        positionDrawings: nextState.positionDrawings,
        overlayConfig: effectiveToggles,
        immediateCloud: true,
      });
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
    coordinatorRef.current?.syncExternalState({ analysisError: null, analysisErrorMeta: null });
    setLifecycleState((prev) => ({ ...prev, analysisError: null, analysisErrorMeta: null }));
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
    if (nextState.activeSignal) {
      persistActiveAnalysis({
        signal: nextState.activeSignal,
        positionDrawings: nextState.positionDrawings,
        overlayConfig: togglesRef.current,
        immediateCloud: true,
      });
    }
    setActiveView('terminal');
  };

  const handleUpdatePositionDrawing = (updatedDrawing: ChartPositionDrawing) => {
    setLifecycleState((prev) => {
      const nextDrawings = prev.positionDrawings.map((d) =>
        d.id === updatedDrawing.id ? updatedDrawing : d,
      );
      coordinatorRef.current?.syncExternalState({ positionDrawings: nextDrawings });
      savePositionDrawings(nextDrawings);
      if (prev.activeSignal) {
        persistActiveAnalysis({
          signal: prev.activeSignal,
          positionDrawings: nextDrawings,
          overlayConfig: togglesRef.current,
          immediateCloud: false,
        });
      }
      return { ...prev, positionDrawings: nextDrawings };
    });
  };

  const handleDeletePositionDrawing = (id: string) => {
    setLifecycleState((prev) => {
      const nextDrawings = prev.positionDrawings.filter((d) => d.id !== id);
      coordinatorRef.current?.syncExternalState({ positionDrawings: nextDrawings });
      savePositionDrawings(nextDrawings);
      if (prev.activeSignal) {
        persistActiveAnalysis({
          signal: prev.activeSignal,
          positionDrawings: nextDrawings,
          overlayConfig: togglesRef.current,
          immediateCloud: true,
        });
      }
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
      if (prev.activeSignal) {
        persistActiveAnalysis({
          signal: prev.activeSignal,
          positionDrawings: nextDrawings,
          overlayConfig: togglesRef.current,
          immediateCloud: true,
        });
      }
      return { ...prev, positionDrawings: nextDrawings };
    });
  };

  const handleExplicitSignOut = async () => {
    await flushPendingCloudActiveSave();
    await journal.signOut();
    pendingCloudActiveRef.current = null;
    syncedRemoteUidRef.current = null;
    clearActiveAnalysisLocal();
    clearActiveAnalysisExistsCache();
    savePositionDrawings([]);
    try {
      localStorage.removeItem(SIGNAL_HISTORY_STORAGE_KEY);
    } catch {
      // Ignore
    }
    const cleared: AnalysisLifecycleState = {
      activeRequestId: null,
      analyzing: false,
      activeSignal: null,
      positionDrawings: [],
      signalHistory: [],
      analysisError: null,
      analysisErrorMeta: null,
    };
    coordinatorRef.current?.syncExternalState(cleared);
    setLifecycleState(cleared);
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
              coordinatorRef.current?.syncExternalState({
                analysisError: null,
                analysisErrorMeta: null,
              });
              setLifecycleState((prev) => ({
                ...prev,
                analysisError: null,
                analysisErrorMeta: null,
              }));
            }}
            onSelectTimeframe={(tf) => {
              if (tf !== timeframe) {
                coordinatorRef.current?.cancelActiveRequest();
              }
              setTimeframe(tf);
              coordinatorRef.current?.syncExternalState({
                analysisError: null,
                analysisErrorMeta: null,
              });
              setLifecycleState((prev) => ({
                ...prev,
                analysisError: null,
                analysisErrorMeta: null,
              }));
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
            onSignOut={handleExplicitSignOut}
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
