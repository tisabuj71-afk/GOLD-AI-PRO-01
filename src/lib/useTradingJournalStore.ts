import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type {
  AiSignalResult,
  JournalFilters,
  JournalReconcileApiResponse,
  JournalRecord,
  JournalStatsSummary,
  JournalSymbolStats,
  MarketSymbol,
  StreamStatusResponse,
} from '../shared/types';
import {
  auth,
  formatFriendlyDatabaseError,
  refreshCurrentUserTokenSafely,
  signInWithGoogleJournal,
  signOutJournal,
  testFirestoreConnection,
} from './firebaseClient';
import {
  DEFAULT_JOURNAL_FILTERS,
  computeJournalStats,
  computeSymbolStats,
  createJournalRecordFromAnalysis,
  evaluateJournalRecordOnTick,
  filterJournalRecords,
  mergeJournalRecordProgress,
  parseAndValidateJournalBackup,
} from './journalEngine';
import {
  createJournalRecordInFirestore,
  fetchJournalRecordFromFirestore,
  loadJournalRecordsFromFirestore,
  updateJournalRecordOutcomeInFirestore,
} from './journalRepository';
import { safeFetchJson } from './useMarketDataStore';

function hasMeaningfulOutcomeChange(a: JournalRecord, b: JournalRecord): boolean {
  return (
    a.entryStatus !== b.entryStatus ||
    a.slStatus !== b.slStatus ||
    a.tp1Status !== b.tp1Status ||
    a.tp2Status !== b.tp2Status ||
    a.tp3Status !== b.tp3Status ||
    a.currentStatus !== b.currentStatus ||
    a.completed !== b.completed ||
    a.events.length !== b.events.length ||
    a.ambiguousReason !== b.ambiguousReason
  );
}

function isPermissionDeniedError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('Missing or insufficient permissions') ||
    raw.includes('permission-denied')
  );
}

function isTransientNetworkError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('the client is offline') ||
    raw.includes('unavailable') ||
    raw.includes('network')
  );
}

export function useTradingJournalStore(params: {
  latestPricesBySymbol: Partial<
    Record<MarketSymbol, { price: number; timestampSec: number; receivedAt: number }>
  >;
  streamStatus: StreamStatusResponse | null;
}) {
  const { latestPricesBySymbol, streamStatus } = params;

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [records, setRecords] = useState<JournalRecord[]>([]);
  const [pendingUnsavedRecords, setPendingUnsavedRecords] = useState<JournalRecord[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [lastSavedId, setLastSavedId] = useState<string | null>(null);
  const [lastReconcileAt, setLastReconcileAt] = useState<number | null>(null);
  const [staleMonitorSymbols, setStaleMonitorSymbols] = useState<string[]>([]);
  const [filters, setFilters] = useState<JournalFilters>(DEFAULT_JOURNAL_FILTERS);

  const signingInRef = useRef(false);
  signingInRef.current = signingIn;
  const recordsRef = useRef<JournalRecord[]>(records);
  const pendingUnsavedRef = useRef<JournalRecord[]>(pendingUnsavedRecords);
  pendingUnsavedRef.current = pendingUnsavedRecords;
  const userRef = useRef<User | null>(user);
  userRef.current = user;
  const pendingFlushMapRef = useRef<Map<string, JournalRecord>>(new Map());
  const flushedCompletedIdsRef = useRef<Set<string>>(new Set());
  const blockedUpdateIdsRef = useRef<Set<string>>(new Set());
  const retryCountsRef = useRef<Map<string, number>>(new Map());
  const flushInFlightRef = useRef<boolean>(false);
  const flushAgainRef = useRef<boolean>(false);
  const reconcileInFlightRef = useRef<boolean>(false);
  const flushTimerRef = useRef<number | null>(null);
  const lastReconcileTriggerRef = useRef<number>(0);

  const commitRecords = useCallback(
    (updater: JournalRecord[] | ((prev: JournalRecord[]) => JournalRecord[])) => {
      const next =
        typeof updater === 'function' ? updater(recordsRef.current) : updater;
      recordsRef.current = next;
      setRecords(next);
      return next;
    },
    [],
  );

  const queueRecordForFlush = useCallback((rec: JournalRecord) => {
    if (
      flushedCompletedIdsRef.current.has(rec.analysisId) ||
      blockedUpdateIdsRef.current.has(rec.analysisId)
    ) {
      return;
    }
    const prevQueued = pendingFlushMapRef.current.get(rec.analysisId);
    pendingFlushMapRef.current.set(
      rec.analysisId,
      prevQueued ? mergeJournalRecordProgress(prevQueued, rec) : rec,
    );
  }, []);

  // Flush dirty outcome updates sequentially to Firestore (no overlapping per-doc races or retry storms)
  const flushDirtyUpdates = useCallback(async () => {
    const uid = userRef.current?.uid;
    if (!uid || pendingFlushMapRef.current.size === 0) return;

    if (flushInFlightRef.current) {
      flushAgainRef.current = true;
      return;
    }

    flushInFlightRef.current = true;
    try {
      const batch = Array.from(pendingFlushMapRef.current.entries());
      pendingFlushMapRef.current.clear();

      for (const [id, queuedRec] of batch) {
        if (
          flushedCompletedIdsRef.current.has(id) ||
          blockedUpdateIdsRef.current.has(id)
        ) {
          continue;
        }
        const latestLocal = recordsRef.current.find((r) => r.analysisId === id);
        const recToWrite = latestLocal
          ? mergeJournalRecordProgress(queuedRec, latestLocal)
          : queuedRec;

        try {
          await updateJournalRecordOutcomeInFirestore(uid, recToWrite);
          retryCountsRef.current.delete(id);
          if (recToWrite.completed) {
            flushedCompletedIdsRef.current.add(id);
          }
          setDbError(null);
        } catch (err) {
          if (isPermissionDeniedError(err)) {
            // Reconcile against authoritative Firestore state before giving up or retrying
            try {
              const remote = await fetchJournalRecordFromFirestore(uid, id);
              if (remote) {
                if (remote.completed) {
                  flushedCompletedIdsRef.current.add(id);
                  commitRecords((prev) =>
                    prev.map((r) => (r.analysisId === id ? remote : r)),
                  );
                  setDbError(null);
                  continue;
                }
                const merged = mergeJournalRecordProgress(remote, recToWrite);
                if (hasMeaningfulOutcomeChange(remote, merged)) {
                  commitRecords((prev) =>
                    prev.map((r) => (r.analysisId === id ? merged : r)),
                  );
                  await updateJournalRecordOutcomeInFirestore(uid, merged);
                  retryCountsRef.current.delete(id);
                  if (merged.completed) {
                    flushedCompletedIdsRef.current.add(id);
                  }
                  setDbError(null);
                  continue;
                }
                commitRecords((prev) =>
                  prev.map((r) => (r.analysisId === id ? remote : r)),
                );
                setDbError(null);
                continue;
              }
            } catch (recoveryErr) {
              blockedUpdateIdsRef.current.add(id);
              setDbError(formatFriendlyDatabaseError(recoveryErr));
              continue;
            }
            // Do not infinite-retry non-recoverable permission errors
            blockedUpdateIdsRef.current.add(id);
            setDbError(formatFriendlyDatabaseError(err));
            continue;
          }

          if (isTransientNetworkError(err)) {
            const attempts = (retryCountsRef.current.get(id) ?? 0) + 1;
            if (attempts <= 3 && !pendingFlushMapRef.current.has(id)) {
              retryCountsRef.current.set(id, attempts);
              pendingFlushMapRef.current.set(id, recToWrite);
            }
          }
          setDbError(formatFriendlyDatabaseError(err));
        }
      }
    } finally {
      flushInFlightRef.current = false;
      if (flushAgainRef.current && pendingFlushMapRef.current.size > 0) {
        flushAgainRef.current = false;
        void flushDirtyUpdates();
      } else {
        flushAgainRef.current = false;
      }
    }
  }, [commitRecords]);

  const scheduleFlushUpdates = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      void flushDirtyUpdates();
    }, 1_200);
  }, [flushDirtyUpdates]);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
      }
    };
  }, []);

  // Reconcile non-completed journal records against Twelve Data server tick buffers + historical M1/TF OHLC bars
  const reconcileWithMarket = useCallback(
    async (explicitRecords?: JournalRecord[]) => {
      if (reconcileInFlightRef.current) return;
      const source = explicitRecords ?? recordsRef.current;
      const openMonitoring = source.filter(
        (r) =>
          !r.completed &&
          r.entryPrice !== null &&
          !flushedCompletedIdsRef.current.has(r.analysisId) &&
          !blockedUpdateIdsRef.current.has(r.analysisId),
      );
      if (openMonitoring.length === 0) return;

      const now = Date.now();
      if (!explicitRecords && now - lastReconcileTriggerRef.current < 5_000) return;
      lastReconcileTriggerRef.current = now;

      reconcileInFlightRef.current = true;
      setReconciling(true);
      try {
        const res = await safeFetchJson<JournalReconcileApiResponse>(
          '/api/journal/reconcile',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ records: openMonitoring }),
          },
        );
        if (!res.ok || !res.data?.ok || !res.data.records) return;

        setStaleMonitorSymbols(res.data.staleOrUnavailableSymbols ?? []);
        setLastReconcileAt(Date.now());

        const updatedMap = new Map(
          res.data.records.map((r) => [r.analysisId, r] as const),
        );
        const changedRecords: JournalRecord[] = [];

        commitRecords((prev) =>
          prev.map((existing) => {
            const serverNext = updatedMap.get(existing.analysisId);
            if (!serverNext || existing.completed) return existing;
            const merged = mergeJournalRecordProgress(existing, serverNext);
            if (hasMeaningfulOutcomeChange(existing, merged)) {
              changedRecords.push(merged);
              return merged;
            }
            if (
              (merged.lastEvaluatedCandleTimeSec ?? 0) >
              (existing.lastEvaluatedCandleTimeSec ?? 0)
            ) {
              return merged;
            }
            return existing;
          }),
        );

        if (changedRecords.length > 0) {
          for (const rec of changedRecords) {
            queueRecordForFlush(rec);
          }
          await flushDirtyUpdates();
        }
      } catch {
        // Keep current verified states cleanly if network momentarily fails
      } finally {
        reconcileInFlightRef.current = false;
        setReconciling(false);
      }
    },
    [commitRecords, flushDirtyUpdates, queueRecordForFlush],
  );

  // Auth listener + automatic cloud load & startup reconciliation
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);

      if (!nextUser) {
        pendingFlushMapRef.current.clear();
        flushedCompletedIdsRef.current.clear();
        blockedUpdateIdsRef.current.clear();
        retryCountsRef.current.clear();
        commitRecords([]);
        setLoadingCloud(false);
        return;
      }

      setLoadingCloud(true);
      setDbError(null);
      pendingFlushMapRef.current.clear();
      flushedCompletedIdsRef.current.clear();
      blockedUpdateIdsRef.current.clear();
      retryCountsRef.current.clear();
      try {
        const conn = await testFirestoreConnection();
        if (conn.offline && conn.message) {
          setDbError(conn.message);
        }

        const loaded = await loadJournalRecordsFromFirestore(nextUser.uid);
        for (const rec of loaded) {
          if (rec.completed) {
            flushedCompletedIdsRef.current.add(rec.analysisId);
          }
        }

        // Flush any records generated while offline / awaiting sign-in cleanly without duplicates
        const existingIds = new Set(loaded.map((r) => r.analysisId));
        const syncedPending: JournalRecord[] = [];
        const stillUnsaved: JournalRecord[] = [];
        let lastPendingErr: string | null = null;

        for (const pending of pendingUnsavedRef.current) {
          if (existingIds.has(pending.analysisId)) {
            continue;
          }
          try {
            const withOwner = { ...pending, ownerUid: nextUser.uid };
            const writeRes = await createJournalRecordInFirestore(
              nextUser.uid,
              withOwner,
            );
            if (writeRes.created || writeRes.duplicate) {
              syncedPending.push(withOwner);
              if (withOwner.completed) {
                flushedCompletedIdsRef.current.add(withOwner.analysisId);
              }
            }
          } catch (pendingErr) {
            stillUnsaved.push(pending);
            lastPendingErr = formatFriendlyDatabaseError(pendingErr);
          }
        }

        const combined = [...syncedPending, ...loaded].sort(
          (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
        );
        commitRecords(combined);
        setPendingUnsavedRecords(stillUnsaved);
        if (stillUnsaved.length > 0) {
          setDbError(
            lastPendingErr ??
              `${stillUnsaved.length} analysis record(s) still failed to persist to Firestore. Click Retry Cloud Save.`,
          );
        }

        // Immediately reconcile open positions across missed candles while app was closed / restarting
        await reconcileWithMarket(combined);
      } catch (err) {
        setDbError(formatFriendlyDatabaseError(err));
      } finally {
        setLoadingCloud(false);
      }
    });

    return () => unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Automatically evaluate live verified Twelve Data WebSocket ticks across all open journal records
  useEffect(() => {
    const currentRecords = recordsRef.current;
    const hasOpen = currentRecords.some((r) => !r.completed && r.entryPrice !== null);
    if (!hasOpen) return;

    let anyStateChanged = false;
    const nextRecords = currentRecords.map((rec) => {
      if (rec.completed || rec.entryPrice === null) return rec;
      const liveTick = latestPricesBySymbol[rec.symbol];
      if (!liveTick) return rec;

      const updated = evaluateJournalRecordOnTick(rec, {
        price: liveTick.price,
        timestampUtcMs: liveTick.receivedAt,
        tickTimeSec: liveTick.timestampSec,
      });

      if (hasMeaningfulOutcomeChange(rec, updated)) {
        anyStateChanged = true;
        queueRecordForFlush(updated);
        return updated;
      }
      return updated !== rec ? updated : rec;
    });

    if (anyStateChanged) {
      commitRecords(nextRecords);
      scheduleFlushUpdates();
    }
  }, [latestPricesBySymbol, commitRecords, queueRecordForFlush, scheduleFlushUpdates]);

  // Reconcile automatically when WebSocket reconnects or as 60s REST fallback if WebSocket isn't live
  const prevStreamStateRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const upstreamState = streamStatus?.upstreamState;
    if (
      prevStreamStateRef.current &&
      prevStreamStateRef.current !== 'LIVE_STREAMING' &&
      upstreamState === 'LIVE_STREAMING'
    ) {
      void reconcileWithMarket();
    }
    prevStreamStateRef.current = upstreamState;
  }, [streamStatus?.upstreamState, reconcileWithMarket]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const hasOpen = recordsRef.current.some((r) => !r.completed && r.entryPrice !== null);
      if (hasOpen) {
        void reconcileWithMarket();
      }
    }, 60_000);
    return () => window.clearInterval(id);
  }, [reconcileWithMarket]);

  // Secure automatic Firebase ID token refresh + resume reconciliation (iOS Safari / backgrounding safe).
  // Never calls signOut on network disconnect, backgrounding, tab switch, or page refresh.
  const lastTokenRefreshAtRef = useRef<number>(0);
  useEffect(() => {
    if (!user) return;
    lastTokenRefreshAtRef.current = Date.now();

    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const now = Date.now();
      const shouldForceTokenRefresh = now - lastTokenRefreshAtRef.current >= 45 * 60_000;
      void refreshCurrentUserTokenSafely(shouldForceTokenRefresh).then((ok) => {
        if (ok) {
          lastTokenRefreshAtRef.current = Date.now();
        }
      });

      const hasOpen = recordsRef.current.some((r) => !r.completed && r.entryPrice !== null);
      if (hasOpen) {
        void reconcileWithMarket();
      }
    };

    const refreshTimer = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void refreshCurrentUserTokenSafely(true).then((ok) => {
        if (ok) {
          lastTokenRefreshAtRef.current = Date.now();
        }
      });
    }, 45 * 60_000);

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('online', handleResume);

    return () => {
      window.clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleResume);
    };
  }, [user, reconcileWithMarket]);

  const recordAnalysisToJournal = useCallback(
    async (signal: AiSignalResult): Promise<{ saved: boolean; error?: string }> => {
      const uid = userRef.current?.uid ?? '';
      const newRecord = createJournalRecordFromAnalysis(signal, uid);

      // Duplicate prevention: never overwrite an existing record
      if (recordsRef.current.some((r) => r.analysisId === newRecord.analysisId)) {
        return { saved: true };
      }

      if (!uid) {
        const msg =
          'Sign in with Google to permanently save this analysis to your Cloud Trading Journal (unsaved record queued locally until signed in).';
        setPendingUnsavedRecords((prev) =>
          prev.some((p) => p.analysisId === newRecord.analysisId)
            ? prev
            : [newRecord, ...prev],
        );
        setDbError(msg);
        return { saved: false, error: msg };
      }

      try {
        const res = await createJournalRecordInFirestore(uid, newRecord);
        if (res.created) {
          commitRecords((prev) =>
            [newRecord, ...prev.filter((r) => r.analysisId !== newRecord.analysisId)].sort(
              (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
            ),
          );
          if (newRecord.completed) {
            flushedCompletedIdsRef.current.add(newRecord.analysisId);
          }
          setLastSavedId(newRecord.analysisId);
          setDbError(null);
        }
        return { saved: true };
      } catch (err) {
        const friendly = formatFriendlyDatabaseError(err);
        setPendingUnsavedRecords((prev) =>
          prev.some((p) => p.analysisId === newRecord.analysisId)
            ? prev
            : [newRecord, ...prev],
        );
        setDbError(friendly);
        return { saved: false, error: friendly };
      }
    },
    [commitRecords],
  );

  const retryPendingCloudSaves = useCallback(async () => {
    const uid = userRef.current?.uid;
    if (!uid) {
      setDbError('Please sign in with Google first to save pending analyses to Cloud Firestore.');
      return;
    }
    if (pendingUnsavedRecords.length === 0) {
      await flushDirtyUpdates();
      return;
    }

    const synced: JournalRecord[] = [];
    const remaining: JournalRecord[] = [];
    let lastErr: string | null = null;

    for (const rec of pendingUnsavedRecords) {
      try {
        const owned = { ...rec, ownerUid: uid };
        const res = await createJournalRecordInFirestore(uid, owned);
        if (res.created || res.duplicate) {
          synced.push(owned);
        }
      } catch (err) {
        remaining.push(rec);
        lastErr = formatFriendlyDatabaseError(err);
      }
    }

    if (synced.length > 0) {
      for (const s of synced) {
        if (s.completed) flushedCompletedIdsRef.current.add(s.analysisId);
      }
      commitRecords((prev) => {
        const map = new Map(prev.map((r) => [r.analysisId, r] as const));
        for (const s of synced) {
          if (!map.has(s.analysisId)) map.set(s.analysisId, s);
        }
        return Array.from(map.values()).sort(
          (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
        );
      });
    }
    setPendingUnsavedRecords(remaining);
    setDbError(lastErr);
    await flushDirtyUpdates();
  }, [pendingUnsavedRecords, flushDirtyUpdates, commitRecords]);

  const restoreFromJsonBackup = useCallback(
    async (
      jsonText: string,
    ): Promise<{
      ok: boolean;
      imported: number;
      skippedDuplicates: number;
      rejectedCount: number;
      error?: string;
    }> => {
      const uid = userRef.current?.uid;
      if (!uid) {
        const err =
          'Sign in with Google before restoring a JSON backup so records can be persisted permanently to Firestore.';
        setDbError(err);
        return {
          ok: false,
          imported: 0,
          skippedDuplicates: 0,
          rejectedCount: 0,
          error: err,
        };
      }

      const existingIds = new Set(recordsRef.current.map((r) => r.analysisId));
      const parsed = parseAndValidateJournalBackup(jsonText, uid, existingIds);
      if (parsed.error) {
        return {
          ok: false,
          imported: 0,
          skippedDuplicates: 0,
          rejectedCount: parsed.rejectedCount,
          error: parsed.error,
        };
      }

      const importedRecords: JournalRecord[] = [];
      let duplicateFromServer = 0;

      for (const rec of parsed.validRecords) {
        try {
          const res = await createJournalRecordInFirestore(uid, rec);
          if (res.created) {
            importedRecords.push(rec);
            if (rec.completed) {
              flushedCompletedIdsRef.current.add(rec.analysisId);
            }
          } else if (res.duplicate) {
            duplicateFromServer += 1;
          }
        } catch (err) {
          const friendly = formatFriendlyDatabaseError(err);
          setDbError(friendly);
          if (importedRecords.length > 0) {
            commitRecords((prev) =>
              [...importedRecords, ...prev].sort(
                (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
              ),
            );
          }
          return {
            ok: false,
            imported: importedRecords.length,
            skippedDuplicates: parsed.skippedDuplicates + duplicateFromServer,
            rejectedCount: parsed.rejectedCount,
            error: friendly,
          };
        }
      }

      if (importedRecords.length > 0) {
        commitRecords((prev) =>
          [...importedRecords, ...prev].sort(
            (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
          ),
        );
      }
      setDbError(null);

      return {
        ok: true,
        imported: importedRecords.length,
        skippedDuplicates: parsed.skippedDuplicates + duplicateFromServer,
        rejectedCount: parsed.rejectedCount,
      };
    },
    [commitRecords],
  );

  const handleSignIn = useCallback(async () => {
    if (signingInRef.current) return;
    setSigningIn(true);
    setDbError(null);
    try {
      await signInWithGoogleJournal();
    } catch (err) {
      setDbError(formatFriendlyDatabaseError(err));
    } finally {
      setSigningIn(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    try {
      await flushDirtyUpdates();
      await signOutJournal();
      pendingFlushMapRef.current.clear();
      flushedCompletedIdsRef.current.clear();
      blockedUpdateIdsRef.current.clear();
      retryCountsRef.current.clear();
      commitRecords([]);
      setDbError(null);
    } catch (err) {
      setDbError(formatFriendlyDatabaseError(err));
    }
  }, [flushDirtyUpdates, commitRecords]);

  const filteredRecords = useMemo(
    () => filterJournalRecords(records, filters),
    [records, filters],
  );

  const summaryStats: JournalStatsSummary = useMemo(
    () => computeJournalStats(records),
    [records],
  );

  const symbolStats: JournalSymbolStats[] = useMemo(
    () => computeSymbolStats(records),
    [records],
  );

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_JOURNAL_FILTERS);
  }, []);

  return {
    authReady,
    user,
    signingIn,
    records,
    filteredRecords,
    pendingUnsavedRecords,
    loadingCloud,
    reconciling,
    dbError,
    lastSavedId,
    lastReconcileAt,
    staleMonitorSymbols,
    filters,
    summaryStats,
    symbolStats,
    setFilters,
    resetFilters,
    recordAnalysisToJournal,
    retryPendingCloudSaves,
    reconcileWithMarket: () => reconcileWithMarket(),
    restoreFromJsonBackup,
    signInWithGoogle: handleSignIn,
    signOut: handleSignOut,
  };
}
