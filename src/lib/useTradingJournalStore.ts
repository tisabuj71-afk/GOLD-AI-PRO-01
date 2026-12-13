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
  parseAndValidateJournalBackup,
} from './journalEngine';
import {
  createJournalRecordInFirestore,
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
  recordsRef.current = records;
  const pendingUnsavedRef = useRef<JournalRecord[]>(pendingUnsavedRecords);
  pendingUnsavedRef.current = pendingUnsavedRecords;
  const userRef = useRef<User | null>(user);
  userRef.current = user;
  const dirtyOutcomeIdsRef = useRef<Set<string>>(new Set());
  const flushTimerRef = useRef<number | null>(null);
  const lastReconcileTriggerRef = useRef<number>(0);

  // Flush dirty outcome updates to Firestore safely with debouncing (no per-tick write storms!)
  const flushDirtyUpdates = useCallback(async () => {
    const uid = userRef.current?.uid;
    if (!uid || dirtyOutcomeIdsRef.current.size === 0) return;

    const idsToFlush = Array.from(dirtyOutcomeIdsRef.current);
    dirtyOutcomeIdsRef.current.clear();

    for (const id of idsToFlush) {
      const rec = recordsRef.current.find((r) => r.analysisId === id);
      if (!rec) continue;
      try {
        await updateJournalRecordOutcomeInFirestore(uid, rec);
        setDbError(null);
      } catch (err) {
        // Re-queue failed update so nothing is silently dropped
        dirtyOutcomeIdsRef.current.add(id);
        setDbError(formatFriendlyDatabaseError(err));
      }
    }
  }, []);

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
      const source = explicitRecords ?? recordsRef.current;
      const openMonitoring = source.filter((r) => !r.completed && r.entryPrice !== null);
      if (openMonitoring.length === 0) return;

      const now = Date.now();
      if (!explicitRecords && now - lastReconcileTriggerRef.current < 5_000) return;
      lastReconcileTriggerRef.current = now;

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
        const changedIds: string[] = [];

        setRecords((prev) =>
          prev.map((existing) => {
            const next = updatedMap.get(existing.analysisId);
            if (!next) return existing;
            if (hasMeaningfulOutcomeChange(existing, next)) {
              changedIds.push(next.analysisId);
              return next;
            }
            if (
              (next.lastEvaluatedCandleTimeSec ?? 0) >
              (existing.lastEvaluatedCandleTimeSec ?? 0)
            ) {
              return next;
            }
            return existing;
          }),
        );

        if (changedIds.length > 0) {
          for (const id of changedIds) {
            dirtyOutcomeIdsRef.current.add(id);
          }
          await flushDirtyUpdates();
        }
      } catch {
        // Keep current verified states cleanly if network momentarily fails
      } finally {
        setReconciling(false);
      }
    },
    [flushDirtyUpdates],
  );

  // Auth listener + automatic cloud load & startup reconciliation
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);

      if (!nextUser) {
        setLoadingCloud(false);
        return;
      }

      setLoadingCloud(true);
      setDbError(null);
      try {
        const conn = await testFirestoreConnection();
        if (conn.offline && conn.message) {
          setDbError(conn.message);
        }

        const loaded = await loadJournalRecordsFromFirestore(nextUser.uid);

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
            }
          } catch (pendingErr) {
            stillUnsaved.push(pending);
            lastPendingErr = formatFriendlyDatabaseError(pendingErr);
          }
        }

        const combined = [...syncedPending, ...loaded].sort(
          (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
        );
        setRecords(combined);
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
        dirtyOutcomeIdsRef.current.add(updated.analysisId);
        return updated;
      }
      return updated !== rec ? updated : rec;
    });

    if (anyStateChanged) {
      setRecords(nextRecords);
      scheduleFlushUpdates();
    }
  }, [latestPricesBySymbol, scheduleFlushUpdates]);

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
          setRecords((prev) =>
            [newRecord, ...prev.filter((r) => r.analysisId !== newRecord.analysisId)].sort(
              (a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs,
            ),
          );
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
    [],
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
      setRecords((prev) => {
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
  }, [pendingUnsavedRecords, flushDirtyUpdates]);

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
          } else if (res.duplicate) {
            duplicateFromServer += 1;
          }
        } catch (err) {
          const friendly = formatFriendlyDatabaseError(err);
          setDbError(friendly);
          if (importedRecords.length > 0) {
            setRecords((prev) =>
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
        setRecords((prev) =>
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
    [],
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
      setRecords([]);
      setDbError(null);
    } catch (err) {
      setDbError(formatFriendlyDatabaseError(err));
    }
  }, [flushDirtyUpdates]);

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
