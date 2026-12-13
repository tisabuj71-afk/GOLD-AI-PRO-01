import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowUpRight,
  BookMarked,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Download,
  Filter,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import type {
  AiSignalResult,
  JournalCurrentStatus,
  JournalFilters,
  JournalLevelStatus,
  JournalRecord,
  JournalStatsSummary,
  JournalSymbolStats,
  SignalDirection,
  Timeframe,
} from '../shared/types';
import { MARKETS_LIST, TIMEFRAMES } from '../lib/constants';
import { formatPrice } from '../lib/formatters';
import {
  JOURNAL_TIMEZONE,
  exportJournalToCsv,
  formatRiyadhDateAndTime,
  journalRecordToAiSignalResult,
  serializeJournalBackup,
} from '../lib/journalEngine';

interface JournalViewProps {
  authReady: boolean;
  user: User | null;
  signingIn?: boolean;
  records: JournalRecord[];
  filteredRecords: JournalRecord[];
  pendingUnsavedRecords: JournalRecord[];
  loadingCloud: boolean;
  reconciling: boolean;
  dbError: string | null;
  lastReconcileAt: number | null;
  staleMonitorSymbols: string[];
  filters: JournalFilters;
  summaryStats: JournalStatsSummary;
  symbolStats: JournalSymbolStats[];
  onUpdateFilters: (updater: (prev: JournalFilters) => JournalFilters) => void;
  onResetFilters: () => void;
  onRetryPendingCloudSaves: () => Promise<void>;
  onReconcileWithMarket: () => Promise<void>;
  onRestoreFromJsonBackup: (jsonText: string) => Promise<{
    ok: boolean;
    imported: number;
    skippedDuplicates: number;
    rejectedCount: number;
    error?: string;
  }>;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onLoadSignalInTerminal: (signal: AiSignalResult) => void;
}

function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getDirectionBadgeClasses(direction: SignalDirection): string {
  if (direction === 'BUY') {
    return 'border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]';
  }
  if (direction === 'SELL') {
    return 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]';
  }
  return 'border-[#6B7280]/40 bg-[#374151]/30 text-[#9CA3AF]';
}

function getLevelStatusBadge(
  status: JournalLevelStatus,
  kind: 'ENTRY' | 'SL' | 'TP',
): { label: string; className: string } {
  if (status === 'HIT') {
    if (kind === 'SL') {
      return {
        label: 'HIT (SL)',
        className: 'border-[#EF4444]/45 bg-[#EF4444]/15 text-[#FCA5A5]',
      };
    }
    return {
      label: 'HIT',
      className: 'border-[#22C55E]/45 bg-[#22C55E]/15 text-[#4ADE80]',
    };
  }
  if (status === 'UNKNOWN') {
    return {
      label: 'UNKNOWN',
      className: 'border-[#F97316]/45 bg-[#F97316]/15 text-[#FDBA74]',
    };
  }
  if (status === 'INVALIDATED') {
    return {
      label: 'INVALIDATED',
      className: 'border-[#6B7280]/40 bg-[#1F2937]/60 text-[#9CA3AF]',
    };
  }
  if (status === 'NOT_REACHED') {
    return {
      label: 'NOT REACHED',
      className: 'border-[#1E2430] bg-[#0D1017] text-[#6B7280]',
    };
  }
  return {
    label: 'PENDING',
    className: 'border-[#2D3646] bg-[#141923] text-[#9CA3AF]',
  };
}

function getCurrentStatusMeta(status: JournalCurrentStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'TP3_HIT':
      return {
        label: 'TP3 HIT',
        className: 'border-[#22C55E]/50 bg-[#22C55E]/20 text-[#4ADE80]',
      };
    case 'TP2_HIT':
      return {
        label: 'TP2 HIT',
        className: 'border-[#22C55E]/45 bg-[#22C55E]/15 text-[#4ADE80]',
      };
    case 'TP1_HIT':
      return {
        label: 'TP1 HIT',
        className: 'border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]',
      };
    case 'TP1_THEN_SL':
      return {
        label: 'TP1 → SL',
        className: 'border-[#E5C158]/45 bg-[#E5C158]/15 text-[#FDE68A]',
      };
    case 'TP2_THEN_SL':
      return {
        label: 'TP2 → SL',
        className: 'border-[#E5C158]/45 bg-[#E5C158]/15 text-[#FDE68A]',
      };
    case 'SL_HIT':
      return {
        label: 'SL HIT',
        className: 'border-[#EF4444]/45 bg-[#EF4444]/15 text-[#FCA5A5]',
      };
    case 'AMBIGUOUS':
      return {
        label: 'AMBIGUOUS',
        className: 'border-[#F97316]/50 bg-[#F97316]/15 text-[#FDBA74]',
      };
    case 'HYPOTHETICAL_WAIT':
      return {
        label: 'HYPOTHETICAL WAIT',
        className: 'border-[#6B7280]/40 bg-[#1F2937]/50 text-[#D1D5DB]',
      };
    case 'NO_LEVELS':
      return {
        label: 'WAIT (NO SETUP)',
        className: 'border-[#374151]/50 bg-[#11151E] text-[#9CA3AF]',
      };
    case 'INVALIDATED':
      return {
        label: 'INVALIDATED',
        className: 'border-[#6B7280]/40 bg-[#1F2937]/40 text-[#9CA3AF]',
      };
    case 'ACTIVE_MONITORING':
      return {
        label: 'ACTIVE',
        className: 'border-[#D4AF37]/45 bg-[#D4AF37]/15 text-[#FDE68A]',
      };
    case 'PENDING_ENTRY':
    default:
      return {
        label: 'PENDING ENTRY',
        className: 'border-[#2D3646] bg-[#141923] text-[#D1D5DB]',
      };
  }
}

function formatUtcAndRiyadh(utcMs: number | null): string {
  if (!utcMs) return '—';
  const riyadh = formatRiyadhDateAndTime(utcMs);
  const iso = new Date(utcMs).toISOString().slice(11, 19);
  return `${riyadh.riyadhDate} ${riyadh.riyadhTime} AST (${iso} UTC)`;
}

export function JournalView({
  authReady,
  user,
  signingIn = false,
  records,
  filteredRecords,
  pendingUnsavedRecords,
  loadingCloud,
  reconciling,
  dbError,
  lastReconcileAt,
  staleMonitorSymbols,
  filters,
  summaryStats,
  symbolStats,
  onUpdateFilters,
  onResetFilters,
  onRetryPendingCloudSaves,
  onReconcileWithMarket,
  onRestoreFromJsonBackup,
  onSignIn,
  onSignOut,
  onLoadSignalInTerminal,
}: JournalViewProps) {
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [restoreFeedback, setRestoreFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [retryingSave, setRetryingSave] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Keep modal reactive to live WS/reconcile updates
  const selectedRecord = useMemo(
    () =>
      selectedRecordId
        ? records.find((r) => r.analysisId === selectedRecordId) ?? null
        : null,
    [records, selectedRecordId],
  );

  const symbolFilterOptions = useMemo(() => {
    const base = MARKETS_LIST.map((m) => m.symbol as string);
    const extras = records
      .map((r) => r.symbol as string)
      .filter((s) => !base.includes(s));
    return Array.from(new Set([...base, ...extras]));
  }, [records]);

  const handleExportCsv = () => {
    const target = filteredRecords.length > 0 ? filteredRecords : records;
    const csv = exportJournalToCsv(target);
    const stamp = formatRiyadhDateAndTime(Date.now()).riyadhDate;
    triggerFileDownload(
      `gold-ai-pro-journal-${stamp}.csv`,
      csv,
      'text/csv;charset=utf-8',
    );
  };

  const handleBackupJson = () => {
    const json = serializeJournalBackup(records);
    const stamp = formatRiyadhDateAndTime(Date.now()).riyadhDate;
    triggerFileDownload(
      `gold-ai-pro-journal-backup-${stamp}.json`,
      json,
      'application/json;charset=utf-8',
    );
  };

  const handleImportFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = await onRestoreFromJsonBackup(text);
      if (!result.ok) {
        setRestoreFeedback({
          ok: false,
          text:
            result.error ??
            `Restore failed (imported ${result.imported}, skipped ${result.skippedDuplicates} duplicates, rejected ${result.rejectedCount} invalid).`,
        });
      } else {
        setRestoreFeedback({
          ok: true,
          text: `Backup restored: ${result.imported} imported, ${result.skippedDuplicates} duplicates skipped, ${result.rejectedCount} invalid rows ignored.`,
        });
      }
    } catch {
      setRestoreFeedback({
        ok: false,
        text: 'Unable to read selected JSON backup file.',
      });
    }
  };

  const handleRetrySaveClick = async () => {
    setRetryingSave(true);
    try {
      await onRetryPendingCloudSaves();
    } finally {
      setRetryingSave(false);
    }
  };

  const hasActiveFilters = Boolean(
    filters.startDate ||
      filters.endDate ||
      filters.symbol !== 'ALL' ||
      filters.direction !== 'ALL' ||
      filters.timeframe !== 'ALL' ||
      filters.tp1Hit ||
      filters.tp2Hit ||
      filters.tp3Hit ||
      filters.slHit ||
      filters.pending ||
      filters.completed ||
      filters.hypothetical,
  );

  return (
    <div className="space-y-5">
      {/* Header & Cloud Persistence Controls */}
      <section className="rounded-xl border border-[#D4AF37]/30 bg-[#0B0E14] p-4 shadow-[0_0_28px_rgba(0,0,0,0.45)] sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <BookMarked className="h-5 w-5 text-[#E5C158]" />
              <h1 className="font-display text-lg font-extrabold tracking-wide text-[#F3F4F6] sm:text-xl">
                Trading Journal &amp; Performance Tracker
              </h1>
              <span className="rounded border border-[#D4AF37]/35 bg-[#D4AF37]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#E5C158]">
                {JOURNAL_TIMEZONE}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Every AI analysis is recorded permanently with independent Entry, SL, TP1, TP2 &amp;
              TP3 hit tracking from verified Twelve Data market feeds.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {authReady && user && (
              <>
                <button
                  type="button"
                  onClick={() => void onReconcileWithMarket()}
                  disabled={reconciling || records.length === 0}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#141923] px-3 py-1.5 text-xs font-semibold text-[#E5C158] transition hover:bg-[#1C2230] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {reconciling ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{reconciling ? 'Syncing Prices...' : 'Sync Market Outcomes'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={records.length === 0}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#232936] bg-[#11151E] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] transition hover:border-[#D4AF37]/40 hover:text-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 text-[#E5C158]" />
                  <span>Export CSV</span>
                </button>

                <button
                  type="button"
                  onClick={handleBackupJson}
                  disabled={records.length === 0}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#232936] bg-[#11151E] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] transition hover:border-[#D4AF37]/40 hover:text-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 text-[#E5C158]" />
                  <span>Backup JSON</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#232936] bg-[#11151E] px-3 py-1.5 text-xs font-semibold text-[#D1D5DB] transition hover:border-[#D4AF37]/40 hover:text-[#F3F4F6]"
                >
                  <Upload className="h-3.5 w-3.5 text-[#E5C158]" />
                  <span>Restore JSON</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  className="hidden"
                />
              </>
            )}
          </div>
        </div>

        {/* Cloud Account & Sync Bar */}
        <div className="mt-4 flex flex-col gap-3 rounded-lg border border-[#1E2430] bg-[#07090D] p-3 sm:flex-row sm:items-center sm:justify-between">
          {!authReady ? (
            <div className="flex items-center gap-2 text-xs text-[#9CA3AF]">
              <Loader2 className="h-4 w-4 animate-spin text-[#E5C158]" />
              <span>Checking cloud journal authentication...</span>
            </div>
          ) : user ? (
            <>
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[#22C55E]/35 bg-[#22C55E]/10 px-2.5 py-1 font-medium text-[#4ADE80]">
                  <Cloud className="h-3.5 w-3.5" />
                  <span>Cloud Synced</span>
                </span>
                <span className="font-mono text-[#D1D5DB]">{user.email}</span>
                {loadingCloud && (
                  <span className="inline-flex items-center gap-1 text-[#E5C158]">
                    <Loader2 className="h-3 w-3 animate-spin" /> Loading records...
                  </span>
                )}
                {lastReconcileAt && (
                  <span className="font-mono text-[11px] text-[#6B7280]">
                    Last market check: {formatRiyadhDateAndTime(lastReconcileAt).riyadhTime} AST
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void onSignOut()}
                className="inline-flex min-h-[34px] items-center gap-1.5 self-start rounded-lg border border-[#232936] bg-[#11151E] px-3 py-1 text-xs font-medium text-[#9CA3AF] transition hover:text-[#F3F4F6] sm:self-auto"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </button>
            </>
          ) : (
            <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5">
                <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-[#E5C158]" />
                <div className="text-xs">
                  <div className="font-semibold text-[#F3F4F6]">
                    Sign in with Google for Permanent Cloud Journal Persistence
                  </div>
                  <p className="mt-0.5 text-[#9CA3AF]">
                    Your analysis history and automated TP/SL logs persist safely in Cloud
                    Firestore across reloads, devices, and deployments.
                    {pendingUnsavedRecords.length > 0 && (
                      <span className="ml-1 font-semibold text-[#FDE68A]">
                        ({pendingUnsavedRecords.length} pending analysis record(s) queued to sync on
                        sign-in)
                      </span>
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={signingIn}
                onClick={() => void onSignIn()}
                className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 rounded-lg bg-gradient-to-b from-[#F0CF6B] to-[#C89B2B] px-4 py-2 text-xs font-extrabold text-[#060709] shadow-[0_0_16px_rgba(212,175,55,0.28)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {signingIn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" />
                )}
                <span>{signingIn ? 'Signing In...' : 'Sign In with Google'}</span>
              </button>
            </div>
          )}
        </div>

        {/* Honest Database / Save Error Banner */}
        {(dbError || pendingUnsavedRecords.length > 0) && (
          <div className="mt-3 flex flex-col gap-2.5 rounded-lg border border-[#EF4444]/45 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5] sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#EF4444]" />
              <div>
                <div className="font-semibold text-[#FECACA]">
                  Cloud Persistence Attention Required
                  {pendingUnsavedRecords.length > 0
                    ? ` (${pendingUnsavedRecords.length} unconfirmed local record(s))`
                    : ''}
                </div>
                <div className="mt-0.5">{dbError}</div>
              </div>
            </div>
            {user && (
              <button
                type="button"
                onClick={() => void handleRetrySaveClick()}
                disabled={retryingSave}
                className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-[#FCA5A5]/40 bg-[#1B1114] px-3 py-1 text-xs font-semibold text-[#FECACA] hover:bg-[#2A171C] disabled:opacity-50"
              >
                {retryingSave ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>Retry Cloud Save</span>
              </button>
            )}
          </div>
        )}

        {/* Stale/Unavailable Market Reconciliation Warning */}
        {staleMonitorSymbols.length > 0 && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#FDE68A]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#F59E0B]" />
            <span>
              Outcome check skipped for {staleMonitorSymbols.join(', ')} because live Twelve Data
              market feed is currently unavailable or stale. No hits were inferred.
            </span>
          </div>
        )}

        {/* JSON Restore Feedback */}
        {restoreFeedback && (
          <div
            className={`mt-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              restoreFeedback.ok
                ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]'
                : 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
            }`}
          >
            <span>{restoreFeedback.text}</span>
            <button
              type="button"
              onClick={() => setRestoreFeedback(null)}
              className="rounded p-1 hover:bg-white/10"
              aria-label="Dismiss restore message"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Top Performance Summary Cards */}
      <section aria-label="Performance Dashboard">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-xl border border-[#1E2430] bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">Total Analyses</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#F3F4F6]">
              {summaryStats.totalAnalyses}
            </div>
          </div>

          <div className="rounded-xl border border-[#22C55E]/25 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">Total BUY Signals</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#4ADE80]">
              {summaryStats.totalBuySignals}
            </div>
          </div>

          <div className="rounded-xl border border-[#EF4444]/25 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">Total SELL Signals</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#FCA5A5]">
              {summaryStats.totalSellSignals}
            </div>
          </div>

          <div className="rounded-xl border border-[#374151]/50 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">WAIT (Hypothetical)</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#9CA3AF]">
              {summaryStats.totalWaitAnalyses}
            </div>
          </div>

          <div className="rounded-xl border border-[#1E2430] bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">Pending Entries</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#D1D5DB]">
              {summaryStats.pendingEntries}
            </div>
          </div>

          <div className="rounded-xl border border-[#D4AF37]/35 bg-[#0D1017] p-3">
            <div className="flex items-center justify-between text-[11px] font-medium text-[#E5C158]">
              <span>Confirmed Win Rate</span>
              <span className="font-mono text-[10px] text-[#9CA3AF]">
                {summaryStats.wins}/{summaryStats.resolvedTrades}
              </span>
            </div>
            <div className="mt-1 font-mono text-xl font-extrabold text-[#E5C158]">
              {summaryStats.winRate !== null ? `${summaryStats.winRate.toFixed(1)}%` : '—'}
            </div>
          </div>

          <div className="rounded-xl border border-[#22C55E]/25 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">TP1 Hits</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#4ADE80]">
              {summaryStats.tp1Hits}
            </div>
          </div>

          <div className="rounded-xl border border-[#22C55E]/25 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">TP2 Hits</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#4ADE80]">
              {summaryStats.tp2Hits}
            </div>
          </div>

          <div className="rounded-xl border border-[#22C55E]/30 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">TP3 Hits</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#4ADE80]">
              {summaryStats.tp3Hits}
            </div>
          </div>

          <div className="rounded-xl border border-[#EF4444]/25 bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">SL Hits</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#FCA5A5]">
              {summaryStats.slHits}
            </div>
          </div>

          <div className="rounded-xl border border-[#1E2430] bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">Completed Setups</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#F3F4F6]">
              {summaryStats.completedSetups}
            </div>
          </div>

          <div className="rounded-xl border border-[#1E2430] bg-[#0B0E14] p-3">
            <div className="text-[11px] font-medium text-[#9CA3AF]">TP1 → SL / Ambiguous</div>
            <div className="mt-1 font-mono text-sm font-bold text-[#FDE68A]">
              {summaryStats.partialTpThenSlCount} partial / {summaryStats.ambiguousCount} amb.
            </div>
          </div>
        </div>

        <p className="mt-2 px-1 text-[11px] text-[#6B7280]">
          <strong className="text-[#9CA3AF]">Win Rate Rule:</strong>{' '}
          {summaryStats.winRateMethodology}
        </p>
      </section>

      {/* Symbol-Wise Performance Cards */}
      <section className="rounded-xl border border-[#1E2430] bg-[#0B0E14] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold tracking-wide text-[#E5C158]">
            Symbol-Wise Statistics
          </h2>
          <span className="text-[11px] text-[#6B7280]">
            WAIT analyses tracked separately from confirmed Win Rate
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {symbolStats.map((item) => {
            const isSelected = filters.symbol === item.symbol;
            return (
              <button
                key={item.symbol}
                type="button"
                onClick={() =>
                  onUpdateFilters((prev) => ({
                    ...prev,
                    symbol: prev.symbol === item.symbol ? 'ALL' : item.symbol,
                  }))
                }
                className={`rounded-xl border p-3 text-left transition ${
                  isSelected
                    ? 'border-[#D4AF37] bg-[#141923]'
                    : 'border-[#1E2430] bg-[#07090D] hover:border-[#D4AF37]/45'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-bold text-[#F3F4F6]">
                    {item.symbol}
                  </span>
                  <span className="font-mono text-xs font-bold text-[#E5C158]">
                    {item.winRate !== null ? `${item.winRate.toFixed(1)}% WR` : '— WR'}
                  </span>
                </div>

                <div className="mt-2 grid grid-cols-3 gap-1.5 font-mono text-[11px]">
                  <div className="text-[#9CA3AF]">
                    Total: <span className="text-[#F3F4F6]">{item.totalAnalyses}</span>
                  </div>
                  <div className="text-[#4ADE80]">BUY: {item.buyCount}</div>
                  <div className="text-[#FCA5A5]">SELL: {item.sellCount}</div>
                </div>

                <div className="mt-1.5 grid grid-cols-4 gap-1 border-t border-[#161B24] pt-1.5 font-mono text-[10px] text-[#9CA3AF]">
                  <div>
                    TP1: <span className="text-[#4ADE80]">{item.tp1Hits}</span>
                  </div>
                  <div>
                    TP2: <span className="text-[#4ADE80]">{item.tp2Hits}</span>
                  </div>
                  <div>
                    TP3: <span className="text-[#4ADE80]">{item.tp3Hits}</span>
                  </div>
                  <div>
                    SL: <span className="text-[#FCA5A5]">{item.slHits}</span>
                  </div>
                </div>

                <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[#6B7280]">
                  <span>Pending: {item.pendingCount}</span>
                  <span>WAIT: {item.waitCount}</span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Advanced Combinable Filters */}
      <section className="rounded-xl border border-[#1E2430] bg-[#0B0E14] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-[#F3F4F6]">
            <Filter className="h-4 w-4 text-[#E5C158]" />
            <span>Filter Journal Records</span>
            <span className="font-mono text-xs font-normal text-[#9CA3AF]">
              ({filteredRecords.length} of {records.length})
            </span>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#141923] px-3 py-1 text-xs font-semibold text-[#E5C158] hover:bg-[#1C2230]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Filters</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <label className="flex flex-col gap-1 text-[11px] font-medium text-[#9CA3AF]">
            <span>Start Date (Riyadh)</span>
            <input
              type="date"
              value={filters.startDate}
              onChange={(e) =>
                onUpdateFilters((prev) => ({ ...prev, startDate: e.target.value }))
              }
              className="min-h-[38px] rounded-lg border border-[#232936] bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-[#F3F4F6] focus:border-[#D4AF37] focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] font-medium text-[#9CA3AF]">
            <span>End Date (Riyadh)</span>
            <input
              type="date"
              value={filters.endDate}
              onChange={(e) =>
                onUpdateFilters((prev) => ({ ...prev, endDate: e.target.value }))
              }
              className="min-h-[38px] rounded-lg border border-[#232936] bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-[#F3F4F6] focus:border-[#D4AF37] focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] font-medium text-[#9CA3AF]">
            <span>Symbol</span>
            <select
              value={filters.symbol}
              onChange={(e) =>
                onUpdateFilters((prev) => ({ ...prev, symbol: e.target.value }))
              }
              className="min-h-[38px] rounded-lg border border-[#232936] bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-[#F3F4F6] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="ALL">All Symbols</option>
              {symbolFilterOptions.map((sym) => (
                <option key={sym} value={sym}>
                  {sym}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[11px] font-medium text-[#9CA3AF]">
            <span>Direction</span>
            <select
              value={filters.direction}
              onChange={(e) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  direction: e.target.value as JournalFilters['direction'],
                }))
              }
              className="min-h-[38px] rounded-lg border border-[#232936] bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-[#F3F4F6] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="ALL">All Directions</option>
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
              <option value="WAIT">WAIT</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[11px] font-medium text-[#9CA3AF]">
            <span>Timeframe</span>
            <select
              value={filters.timeframe}
              onChange={(e) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  timeframe: e.target.value as 'ALL' | Timeframe,
                }))
              }
              className="min-h-[38px] rounded-lg border border-[#232936] bg-[#07090D] px-2.5 py-1.5 font-mono text-xs text-[#F3F4F6] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="ALL">All Timeframes</option>
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Combinable Outcome Status Chips */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {(
            [
              { key: 'tp1Hit', label: 'TP1 HIT' },
              { key: 'tp2Hit', label: 'TP2 HIT' },
              { key: 'tp3Hit', label: 'TP3 HIT' },
              { key: 'slHit', label: 'SL HIT' },
              { key: 'pending', label: 'Pending' },
              { key: 'completed', label: 'Completed' },
              { key: 'hypothetical', label: 'Hypothetical' },
            ] as const
          ).map(({ key, label }) => {
            const active = filters[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() =>
                  onUpdateFilters((prev) => ({ ...prev, [key]: !prev[key] }))
                }
                className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                  active
                    ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#FDE68A]'
                    : 'border-[#232936] bg-[#07090D] text-[#9CA3AF] hover:border-[#D4AF37]/40 hover:text-[#F3F4F6]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Journal Table (Desktop) & Responsive Cards (Mobile/iPhone) */}
      <section className="rounded-xl border border-[#1E2430] bg-[#0B0E14] overflow-hidden">
        {filteredRecords.length === 0 ? (
          <div className="p-8 text-center">
            <BookMarked className="mx-auto h-8 w-8 text-[#D4AF37]/60" />
            <div className="mt-2 text-sm font-semibold text-[#F3F4F6]">
              {records.length === 0
                ? user
                  ? 'No Journal Analyses Recorded Yet'
                  : 'Sign In to View or Record Permanent Cloud Analyses'
                : 'No Journal Records Match Active Filters'}
            </div>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              {records.length === 0
                ? 'Click Run AI Analysis on the Terminal to record your first BUY, SELL, or WAIT analysis permanently.'
                : 'Try adjusting your Riyadh date range or status filters.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={onResetFilters}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#141923] px-3 py-1.5 text-xs font-semibold text-[#E5C158]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset Filters</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mobile / iPhone Card List */}
            <div className="divide-y divide-[#161B24] md:hidden">
              {filteredRecords.map((rec) => {
                const dirClasses = getDirectionBadgeClasses(rec.direction);
                const statusMeta = getCurrentStatusMeta(rec.currentStatus);
                const slBadge = getLevelStatusBadge(rec.slStatus, 'SL');
                const tp1Badge = getLevelStatusBadge(rec.tp1Status, 'TP');
                const tp2Badge = getLevelStatusBadge(rec.tp2Status, 'TP');
                const tp3Badge = getLevelStatusBadge(rec.tp3Status, 'TP');

                return (
                  <button
                    key={rec.analysisId}
                    type="button"
                    onClick={() => setSelectedRecordId(rec.analysisId)}
                    className="block w-full p-3.5 text-left transition hover:bg-[#111621]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-[#F3F4F6]">
                          {rec.symbol}
                        </span>
                        <span className="rounded border border-[#232936] bg-[#11151E] px-1.5 py-0.5 font-mono text-[10px] text-[#9CA3AF]">
                          {rec.timeframe}
                        </span>
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${dirClasses}`}
                        >
                          {rec.direction}
                          {rec.isHypothetical ? ' · HYP' : ''}
                        </span>
                      </div>
                      <span
                        className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${statusMeta.className}`}
                      >
                        {statusMeta.label}
                      </span>
                    </div>

                    <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-[#9CA3AF]">
                      <span>
                        {rec.riyadhDate} · {rec.riyadhTime} AST
                      </span>
                      <span className="text-[#E5C158] font-semibold">
                        Quality: {rec.setupQuality}/100
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-[#D1D5DB]">
                        Entry:{' '}
                        {rec.entryPrice !== null
                          ? formatPrice(rec.entryPrice, rec.symbol)
                          : '—'}
                      </span>
                      <span className="truncate font-mono text-[10px] text-[#6B7280] max-w-[160px]">
                        {rec.analysisId}
                      </span>
                    </div>

                    <div className="mt-2 grid grid-cols-4 gap-1.5 font-mono text-[10px]">
                      <div
                        className={`rounded border px-1.5 py-0.5 text-center ${slBadge.className}`}
                      >
                        SL: {slBadge.label}
                      </div>
                      <div
                        className={`rounded border px-1.5 py-0.5 text-center ${tp1Badge.className}`}
                      >
                        TP1: {tp1Badge.label}
                      </div>
                      <div
                        className={`rounded border px-1.5 py-0.5 text-center ${tp2Badge.className}`}
                      >
                        TP2: {tp2Badge.label}
                      </div>
                      <div
                        className={`rounded border px-1.5 py-0.5 text-center ${tp3Badge.className}`}
                      >
                        TP3: {tp3Badge.label}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Desktop Full Journal Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[1140px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#1E2430] bg-[#07090D] font-mono text-[11px] uppercase tracking-wider text-[#9CA3AF]">
                    <th className="px-3 py-3">Analysis ID</th>
                    <th className="px-3 py-3">Date</th>
                    <th className="px-3 py-3">Time</th>
                    <th className="px-3 py-3">Symbol</th>
                    <th className="px-3 py-3">Direction</th>
                    <th className="px-3 py-3">Timeframe</th>
                    <th className="px-3 py-3">Entry</th>
                    <th className="px-3 py-3">SL Status</th>
                    <th className="px-3 py-3">TP1 Status</th>
                    <th className="px-3 py-3">TP2 Status</th>
                    <th className="px-3 py-3">TP3 Status</th>
                    <th className="px-3 py-3">Current Status</th>
                    <th className="px-3 py-3 text-right">Setup Quality</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161B24]">
                  {filteredRecords.map((rec) => {
                    const dirClasses = getDirectionBadgeClasses(rec.direction);
                    const slBadge = getLevelStatusBadge(rec.slStatus, 'SL');
                    const tp1Badge = getLevelStatusBadge(rec.tp1Status, 'TP');
                    const tp2Badge = getLevelStatusBadge(rec.tp2Status, 'TP');
                    const tp3Badge = getLevelStatusBadge(rec.tp3Status, 'TP');
                    const statusMeta = getCurrentStatusMeta(rec.currentStatus);

                    return (
                      <tr
                        key={rec.analysisId}
                        onClick={() => setSelectedRecordId(rec.analysisId)}
                        className="cursor-pointer transition hover:bg-[#111621]"
                      >
                        <td className="px-3 py-2.5 font-mono text-[11px] text-[#9CA3AF]">
                          <span className="block max-w-[135px] truncate" title={rec.analysisId}>
                            {rec.analysisId}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[#D1D5DB] whitespace-nowrap">
                          {rec.riyadhDate}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[#9CA3AF] whitespace-nowrap">
                          {rec.riyadhTime}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-[#F3F4F6]">
                          {rec.symbol}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${dirClasses}`}
                          >
                            {rec.direction}
                            {rec.isHypothetical ? ' (HYP)' : ''}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[#D1D5DB]">
                          {rec.timeframe}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-medium text-[#F3F4F6] whitespace-nowrap">
                          {rec.entryPrice !== null
                            ? formatPrice(rec.entryPrice, rec.symbol)
                            : '—'}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${slBadge.className}`}
                          >
                            {slBadge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${tp1Badge.className}`}
                          >
                            {tp1Badge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${tp2Badge.className}`}
                          >
                            {tp2Badge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${tp3Badge.className}`}
                          >
                            {tp3Badge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-block rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${statusMeta.className}`}
                          >
                            {statusMeta.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-[#E5C158] whitespace-nowrap">
                          {rec.setupQuality}/100
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Detailed Record Modal */}
      {selectedRecord && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Journal Record Details"
          onClick={() => setSelectedRecordId(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-t-2xl border border-[#D4AF37]/40 bg-[#0B0E14] p-4 shadow-2xl sm:rounded-2xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[#1E2430] pb-3.5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-lg font-extrabold text-[#F3F4F6]">
                    {selectedRecord.symbol} · {selectedRecord.timeframe}
                  </span>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-xs font-bold ${getDirectionBadgeClasses(
                      selectedRecord.direction,
                    )}`}
                  >
                    {selectedRecord.direction}
                  </span>
                  {selectedRecord.isHypothetical && (
                    <span className="rounded border border-[#E5C158]/40 bg-[#E5C158]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#FDE68A]">
                      HYPOTHETICAL — NOT AN ACTIVE TRADE
                    </span>
                  )}
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                      getCurrentStatusMeta(selectedRecord.currentStatus).className
                    }`}
                  >
                    {getCurrentStatusMeta(selectedRecord.currentStatus).label}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[#9CA3AF]">
                  <span>ID: {selectedRecord.analysisId}</span>
                  <span>Snapshot: {selectedRecord.snapshotId}</span>
                  <span>Provider: {selectedRecord.dataProvider}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedRecordId(null)}
                className="rounded-lg border border-[#232936] bg-[#11151E] p-1.5 text-[#9CA3AF] hover:text-[#F3F4F6]"
                aria-label="Close journal details"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Ambiguity Warning */}
            {selectedRecord.ambiguousReason && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#F97316]/45 bg-[#F97316]/10 p-3 text-xs text-[#FDBA74]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F97316]" />
                <div>
                  <div className="font-bold">Unverified Intra-Candle Sequence (AMBIGUOUS)</div>
                  <div className="mt-0.5">{selectedRecord.ambiguousReason}</div>
                </div>
              </div>
            )}

            {/* Timestamps & Immutable Snapshot Summary */}
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-[#1E2430] bg-[#07090D] p-3 text-xs">
                <div className="text-[11px] font-semibold text-[#E5C158]">
                  Analysis Timestamps &amp; Provenance
                </div>
                <div className="mt-2 space-y-1 font-mono text-[11px]">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#9CA3AF]">Asia/Riyadh:</span>
                    <span className="text-[#F3F4F6]">
                      {selectedRecord.riyadhDate} {selectedRecord.riyadhTime}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#9CA3AF]">UTC:</span>
                    <span className="text-[#D1D5DB]">{selectedRecord.analyzedAtIsoUtc}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#9CA3AF]">Original Status:</span>
                    <span className="text-[#D1D5DB]">{selectedRecord.originalStatus}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#9CA3AF]">Market Spot Price:</span>
                    <span className="text-[#F3F4F6]">
                      {formatPrice(selectedRecord.marketPriceAtAnalysis, selectedRecord.symbol)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-[#1E2430] bg-[#07090D] p-3 text-xs">
                <div className="text-[11px] font-semibold text-[#E5C158]">
                  Locked Setup Levels &amp; Quality
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-[#9CA3AF]">Entry:</span>
                    <span className="text-[#F3F4F6]">
                      {formatPrice(selectedRecord.entryPrice, selectedRecord.symbol)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9CA3AF]">Stop Loss:</span>
                    <span className="text-[#FCA5A5]">
                      {formatPrice(selectedRecord.stopLoss, selectedRecord.symbol)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9CA3AF]">TP1:</span>
                    <span className="text-[#4ADE80]">
                      {formatPrice(selectedRecord.tp1, selectedRecord.symbol)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9CA3AF]">TP2:</span>
                    <span className="text-[#4ADE80]">
                      {formatPrice(selectedRecord.tp2, selectedRecord.symbol)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9CA3AF]">TP3:</span>
                    <span className="text-[#4ADE80]">
                      {formatPrice(selectedRecord.tp3, selectedRecord.symbol)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9CA3AF]">R:R / Quality:</span>
                    <span className="text-[#E5C158]">
                      {selectedRecord.riskReward} · {selectedRecord.setupQuality}/100
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Independent Level Tracking Status */}
            <div className="mt-4 rounded-lg border border-[#1E2430] bg-[#07090D] p-3">
              <div className="text-[11px] font-semibold text-[#E5C158]">
                Independent Target &amp; Stop Loss Tracking
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-5">
                {[
                  {
                    name: 'Entry',
                    status: selectedRecord.entryStatus,
                    kind: 'ENTRY' as const,
                    atMs: selectedRecord.entryTriggeredAtMs,
                    price: selectedRecord.entryTriggerPrice,
                  },
                  {
                    name: 'Stop Loss',
                    status: selectedRecord.slStatus,
                    kind: 'SL' as const,
                    atMs: selectedRecord.slHitAtMs,
                    price: selectedRecord.slHitPrice,
                  },
                  {
                    name: 'TP1',
                    status: selectedRecord.tp1Status,
                    kind: 'TP' as const,
                    atMs: selectedRecord.tp1HitAtMs,
                    price: selectedRecord.tp1HitPrice,
                  },
                  {
                    name: 'TP2',
                    status: selectedRecord.tp2Status,
                    kind: 'TP' as const,
                    atMs: selectedRecord.tp2HitAtMs,
                    price: selectedRecord.tp2HitPrice,
                  },
                  {
                    name: 'TP3',
                    status: selectedRecord.tp3Status,
                    kind: 'TP' as const,
                    atMs: selectedRecord.tp3HitAtMs,
                    price: selectedRecord.tp3HitPrice,
                  },
                ].map((lvl) => {
                  const badge = getLevelStatusBadge(lvl.status, lvl.kind);
                  return (
                    <div
                      key={lvl.name}
                      className="rounded-lg border border-[#1B212D] bg-[#0B0E14] p-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-[#D1D5DB]">{lvl.name}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-[#9CA3AF]">
                        {lvl.price !== null
                          ? `@ ${formatPrice(lvl.price, selectedRecord.symbol)}`
                          : 'Not triggered'}
                      </div>
                      {lvl.atMs && (
                        <div className="mt-0.5 font-mono text-[9px] text-[#6B7280]">
                          {formatRiyadhDateAndTime(lvl.atMs).riyadhTime} AST
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Analysis Reasoning */}
            <div className="mt-4 rounded-lg border border-[#1E2430] bg-[#07090D] p-3 text-xs">
              <div className="text-[11px] font-semibold text-[#E5C158]">
                Analysis Explanation &amp; Reasons
              </div>
              {selectedRecord.explanation && (
                <p className="mt-1.5 leading-relaxed text-[#D1D5DB]">
                  {selectedRecord.explanation}
                </p>
              )}
              {selectedRecord.reasons.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4 text-[#9CA3AF]">
                  {selectedRecord.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
            </div>

            {/* Chronological Verification Event Timeline */}
            <div className="mt-4 rounded-lg border border-[#1E2430] bg-[#07090D] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#E5C158]">
                <Clock className="h-3.5 w-3.5" />
                <span>Chronological Event Timeline</span>
              </div>
              <div className="mt-2 space-y-2">
                {selectedRecord.events.map((evt) => (
                  <div
                    key={evt.id}
                    className="flex flex-col gap-1 rounded-md border border-[#161B24] bg-[#0B0E14] px-2.5 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E5C158]" />
                      <div>
                        <span className="font-mono font-bold text-[#F3F4F6]">
                          {evt.type}
                        </span>
                        <span className="ml-2 text-[#D1D5DB]">{evt.detail}</span>
                      </div>
                    </div>
                    <div className="shrink-0 font-mono text-[10px] text-[#9CA3AF]">
                      {formatUtcAndRiyadh(evt.timestampUtcMs)} · {evt.source}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Footer Actions */}
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-[#1E2430] pt-3.5">
              <button
                type="button"
                onClick={() => {
                  const sig = journalRecordToAiSignalResult(selectedRecord);
                  setSelectedRecordId(null);
                  onLoadSignalInTerminal(sig);
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gradient-to-b from-[#F0CF6B] to-[#C89B2B] px-4 py-2 text-xs font-extrabold text-[#060709]"
              >
                <span>View Snapshot on Chart</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSelectedRecordId(null)}
                className="inline-flex min-h-[38px] items-center rounded-lg border border-[#232936] bg-[#11151E] px-4 py-2 text-xs font-semibold text-[#D1D5DB] hover:text-[#F3F4F6]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
