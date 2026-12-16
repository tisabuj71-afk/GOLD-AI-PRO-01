import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import type {
  ActiveAnalysisOverlayConfig,
  ActiveAnalysisState,
  AiSignalResult,
  ChartPositionDrawing,
  MarketSymbol,
  Timeframe,
} from '../shared/types';
import { DEFAULT_CHART_TOGGLES, MARKET_META_MAP, TIMEFRAMES } from './constants';
import { OperationType, db, handleFirestoreError } from './firebaseClient';
import { formatRiyadhDateAndTime, sanitizeAnalysisId } from './journalEngine';
import { TIMEFRAME_SECONDS, reconcileSavedPositionDrawings } from './positionTool';

export const ACTIVE_ANALYSIS_STORAGE_KEY = 'gold_ai_pro_active_analysis_v1';
export const ACTIVE_ANALYSIS_DOC_ID = 'current' as const;

const VALID_SYMBOLS = new Set<string>(Object.keys(MARKET_META_MAP));
const VALID_TIMEFRAMES = new Set<string>(TIMEFRAMES);

function getActiveAnalysisDocPath(uid: string): string {
  return `users/${uid}/activeAnalysis/${ACTIVE_ANALYSIS_DOC_ID}`;
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function finiteOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export function normalizeOverlayConfig(
  raw?: Partial<ActiveAnalysisOverlayConfig> | null,
): ActiveAnalysisOverlayConfig {
  const merged = { ...DEFAULT_CHART_TOGGLES, ...(raw ?? {}) };
  return {
    ema20: Boolean(merged.ema20),
    ema50: Boolean(merged.ema50),
    ema200: Boolean(merged.ema200),
    rsi: Boolean(merged.rsi),
    macd: Boolean(merged.macd),
    volume: Boolean(merged.volume),
    positionTool: Boolean(merged.positionTool),
    signals: Boolean(merged.signals),
    supportResistance: Boolean(merged.supportResistance),
    fairValueGaps: Boolean(merged.fairValueGaps),
    orderBlocks: Boolean(merged.orderBlocks),
    liquidityZones: Boolean(merged.liquidityZones),
  };
}

function buildReasonsList(signal: AiSignalResult): string[] {
  const list: string[] = [];
  if (signal.explanation) {
    list.push(clampString(signal.explanation, 600));
  }
  if (Array.isArray(signal.waitReasons)) {
    for (const r of signal.waitReasons) {
      if (typeof r === 'string' && r.trim()) {
        list.push(clampString(r.trim(), 600));
      }
    }
  }
  if (signal.conflictExplanation && list.length < 15) {
    list.push(clampString(signal.conflictExplanation, 600));
  }
  if (signal.marketStructure && list.length < 15) {
    list.push(clampString(signal.marketStructure, 600));
  }
  return list.slice(0, 15);
}

function buildMtfAlignmentSummary(signal: AiSignalResult): string {
  if (signal.mtfReport) {
    const { alignmentScore, overallDirectionalBias, higherTimeframeBias } = signal.mtfReport;
    const tfParts = (signal.multiTimeframe ?? [])
      .slice(0, 7)
      .map((m) => `${m.timeframe}:${m.available === false ? 'NA' : m.trend}`)
      .join(' ');
    return clampString(
      `Alignment ${alignmentScore}% (${overallDirectionalBias}, HTF ${higherTimeframeBias}) | ${tfParts}`,
      500,
      'MTF verified',
    );
  }
  const tfParts = (signal.multiTimeframe ?? [])
    .slice(0, 7)
    .map((m) => `${m.timeframe}:${m.available === false ? 'NA' : m.trend}`)
    .join(' ');
  return clampString(tfParts || 'MTF snapshot', 500, 'MTF snapshot');
}

export function buildActiveAnalysisState(params: {
  ownerUid: string;
  signal: AiSignalResult;
  positionDrawings: ChartPositionDrawing[];
  overlayConfig?: Partial<ActiveAnalysisOverlayConfig> | null;
  updatedAtMs?: number;
}): ActiveAnalysisState {
  const { ownerUid, signal, positionDrawings, overlayConfig, updatedAtMs } = params;
  const analyzedAtUtcMs =
    typeof signal.snapshotTimestamp === 'number' && signal.snapshotTimestamp > 0
      ? signal.snapshotTimestamp
      : typeof signal.generatedAt === 'number' && signal.generatedAt > 0
        ? signal.generatedAt
        : Date.now();
  const safeAnalysisId = sanitizeAnalysisId(signal.id, analyzedAtUtcMs);
  const { riyadhDate, riyadhTime } = formatRiyadhDateAndTime(analyzedAtUtcMs);
  const analyzedAtIsoUtc = clampString(
    new Date(analyzedAtUtcMs).toISOString(),
    40,
    new Date(Date.now()).toISOString(),
  );

  const normalizedSignal: AiSignalResult = stripUndefinedDeep({
    ...signal,
    id: safeAnalysisId,
    lifecycleStatus: 'ACTIVE',
  });

  const matchingDrawings = reconcileSavedPositionDrawings(
    positionDrawings.map((d) => ({ ...d, analysisId: safeAnalysisId })),
    [normalizedSignal],
  )
    .slice(0, 10)
    .map((d) => stripUndefinedDeep(d));

  const primaryDrawing = matchingDrawings[0] ?? null;
  const fallbackEntry =
    normalizedSignal.setupAvailable && normalizedSignal.entryZone
      ? finiteOrNull(normalizedSignal.entryZone.optimal)
      : null;

  const entryPrice = primaryDrawing
    ? finiteOrNull(primaryDrawing.entry)
    : fallbackEntry;
  const entryZoneLow = normalizedSignal.setupAvailable
    ? finiteOrNull(normalizedSignal.entryZone?.low)
    : null;
  const entryZoneHigh = normalizedSignal.setupAvailable
    ? finiteOrNull(normalizedSignal.entryZone?.high)
    : null;
  const stopLoss = primaryDrawing
    ? finiteOrNull(primaryDrawing.stopLoss)
    : normalizedSignal.setupAvailable
      ? finiteOrNull(normalizedSignal.stopLoss)
      : null;
  const tp1 = primaryDrawing
    ? finiteOrNull(primaryDrawing.tp1)
    : normalizedSignal.setupAvailable
      ? finiteOrNull(normalizedSignal.takeProfits?.tp1)
      : null;
  const tp2 = primaryDrawing
    ? finiteOrNull(primaryDrawing.tp2)
    : normalizedSignal.setupAvailable
      ? finiteOrNull(normalizedSignal.takeProfits?.tp2)
      : null;
  const tp3 = primaryDrawing
    ? finiteOrNull(primaryDrawing.tp3)
    : normalizedSignal.setupAvailable
      ? finiteOrNull(normalizedSignal.takeProfits?.tp3)
      : null;

  const marketPriceAtAnalysis =
    typeof normalizedSignal.analyzedPrice === 'number' &&
    Number.isFinite(normalizedSignal.analyzedPrice) &&
    normalizedSignal.analyzedPrice > 0
      ? normalizedSignal.analyzedPrice
      : typeof normalizedSignal.currentPrice === 'number' &&
          Number.isFinite(normalizedSignal.currentPrice) &&
          normalizedSignal.currentPrice > 0
        ? normalizedSignal.currentPrice
        : entryPrice ?? 1;

  const anchoredCandleTimeSec =
    finiteOrNull(primaryDrawing?.anchorTime) ??
    finiteOrNull(normalizedSignal.anchoredCandle?.time) ??
    finiteOrNull(normalizedSignal.overlays?.signalMarkerTime);

  const positionAnchorPrice =
    finiteOrNull(primaryDrawing?.analyzedPrice) ??
    finiteOrNull(normalizedSignal.overlays?.signalMarkerPrice) ??
    entryPrice ??
    marketPriceAtAnalysis;

  return {
    docId: ACTIVE_ANALYSIS_DOC_ID,
    ownerUid,
    analysisId: safeAnalysisId,
    symbol: normalizedSignal.symbol,
    timeframe: normalizedSignal.timeframe,
    direction: normalizedSignal.signal,
    isHypothetical: Boolean(normalizedSignal.isHypothetical),
    hypotheticalDirection: normalizedSignal.hypotheticalDirection ?? null,
    setupAvailable: Boolean(normalizedSignal.setupAvailable),
    setupQuality: Math.max(0, Math.min(100, Math.round(normalizedSignal.confidence || 0))),
    buyScore: finiteOrNull(
      normalizedSignal.buyScenario?.score ?? normalizedSignal.buyScore,
    ),
    sellScore: finiteOrNull(
      normalizedSignal.sellScenario?.score ?? normalizedSignal.sellScore,
    ),
    analyzedAtUtcMs,
    analyzedAtIsoUtc,
    riyadhDate,
    riyadhTime,
    marketPriceAtAnalysis,
    entryPrice,
    entryZoneLow,
    entryZoneHigh,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward: clampString(normalizedSignal.riskReward || '—', 32, '—'),
    reasons: buildReasonsList(normalizedSignal),
    mtfAlignmentSummary: buildMtfAlignmentSummary(normalizedSignal),
    dataProvider: clampString(normalizedSignal.dataProvider || 'Twelve Data', 100, 'Twelve Data'),
    snapshotId: clampString(
      normalizedSignal.snapshotId || `${normalizedSignal.symbol}-${normalizedSignal.timeframe}-${analyzedAtUtcMs}`,
      160,
      `${normalizedSignal.symbol}-${normalizedSignal.timeframe}-${analyzedAtUtcMs}`,
    ),
    anchoredCandleTimeSec,
    positionAnchorPrice,
    activeSignal: normalizedSignal,
    positionDrawings: matchingDrawings,
    overlayConfig: normalizeOverlayConfig(overlayConfig),
    updatedAtMs:
      typeof updatedAtMs === 'number' && updatedAtMs > 0 ? updatedAtMs : Date.now(),
  };
}

export function validateActiveAnalysisIntegrity(
  raw: unknown,
  expectedUid?: string,
): ActiveAnalysisState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.analysisId !== 'string' || obj.analysisId.length < 4) return null;
  if (typeof obj.symbol !== 'string' || !VALID_SYMBOLS.has(obj.symbol)) return null;
  if (typeof obj.timeframe !== 'string' || !VALID_TIMEFRAMES.has(obj.timeframe)) return null;
  if (
    obj.direction !== 'BUY' &&
    obj.direction !== 'SELL' &&
    obj.direction !== 'WAIT'
  ) {
    return null;
  }

  const rawOwner = typeof obj.ownerUid === 'string' ? obj.ownerUid : '';
  if (expectedUid && rawOwner && rawOwner !== expectedUid) {
    return null;
  }

  const sig = obj.activeSignal as AiSignalResult | undefined;
  if (
    !sig ||
    typeof sig !== 'object' ||
    sig.symbol !== obj.symbol ||
    sig.timeframe !== obj.timeframe ||
    !sig.entryZone ||
    !sig.takeProfits
  ) {
    return null;
  }

  const normalizedSignal: AiSignalResult = {
    ...sig,
    id: sanitizeAnalysisId(sig.id || obj.analysisId, Number(obj.analyzedAtUtcMs) || Date.now()),
    lifecycleStatus: 'ACTIVE',
  };

  const rawDrawings = Array.isArray(obj.positionDrawings)
    ? (obj.positionDrawings as ChartPositionDrawing[]).filter(
        (d) =>
          Boolean(
            d &&
              typeof d === 'object' &&
              typeof d.id === 'string' &&
              typeof d.symbol === 'string' &&
              typeof d.anchorTime === 'number' &&
              Number.isFinite(d.entry) &&
              Number.isFinite(d.stopLoss) &&
              Number.isFinite(d.tp1) &&
              Number.isFinite(d.tp2) &&
              Number.isFinite(d.tp3),
          ),
      )
    : [];

  const overlayConfig = normalizeOverlayConfig(
    obj.overlayConfig as Partial<ActiveAnalysisOverlayConfig> | undefined,
  );

  return buildActiveAnalysisState({
    ownerUid: rawOwner || expectedUid || '',
    signal: normalizedSignal,
    positionDrawings: rawDrawings,
    overlayConfig,
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' && obj.updatedAtMs > 0
        ? obj.updatedAtMs
        : Number(obj.analyzedAtUtcMs) || Date.now(),
  });
}

export function loadActiveAnalysisLocal(): ActiveAnalysisState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ACTIVE_ANALYSIS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return validateActiveAnalysisIntegrity(parsed);
  } catch {
    return null;
  }
}

export function saveActiveAnalysisLocal(state: ActiveAnalysisState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(ACTIVE_ANALYSIS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota failures
  }
}

export function clearActiveAnalysisLocal(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(ACTIVE_ANALYSIS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function serializeActiveAnalysisForCreate(
  state: ActiveAnalysisState,
  uid: string,
): Record<string, unknown> {
  const clean = stripUndefinedDeep({
    ...state,
    docId: ACTIVE_ANALYSIS_DOC_ID,
    ownerUid: uid,
  });
  return {
    ...clean,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export function serializeActiveAnalysisForUpdate(
  state: ActiveAnalysisState,
): Record<string, unknown> {
  const {
    docId: _docId,
    ownerUid: _ownerUid,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...mutableFields
  } = stripUndefinedDeep(state) as ActiveAnalysisState & {
    createdAt?: unknown;
    updatedAt?: unknown;
  };
  return {
    ...mutableFields,
    updatedAt: serverTimestamp(),
  };
}

const knownActiveDocExists = new Set<string>();
const activeSaveChains = new Map<string, Promise<void>>();

export function clearActiveAnalysisExistsCache(uid?: string): void {
  if (uid) {
    knownActiveDocExists.delete(uid);
  } else {
    knownActiveDocExists.clear();
  }
}

function getErrorText(err: unknown): string {
  return err instanceof Error
    ? `${(err as { code?: string }).code ?? ''} ${err.message}`
    : String(err);
}

function isNotFoundFirestoreError(err: unknown): boolean {
  const raw = getErrorText(err);
  return raw.includes('not-found') || raw.includes('No document to update');
}

function isPermissionDeniedFirestoreError(err: unknown): boolean {
  const raw = getErrorText(err);
  return raw.includes('permission-denied') || raw.includes('Missing or insufficient permissions');
}

async function performSaveActiveAnalysisToFirestore(
  uid: string,
  state: ActiveAnalysisState,
): Promise<void> {
  const docPath = getActiveAnalysisDocPath(uid);
  const docRef = doc(db, 'users', uid, 'activeAnalysis', ACTIVE_ANALYSIS_DOC_ID);
  const ownedState = { ...state, ownerUid: uid, docId: ACTIVE_ANALYSIS_DOC_ID };

  if (!knownActiveDocExists.has(uid)) {
    let exists = false;
    try {
      const snap = await getDoc(docRef);
      exists = snap.exists();
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, docPath);
    }

    if (!exists) {
      try {
        await setDoc(docRef, serializeActiveAnalysisForCreate(ownedState, uid));
        knownActiveDocExists.add(uid);
        return;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, docPath);
      }
    }

    knownActiveDocExists.add(uid);
  }

  try {
    await updateDoc(docRef, serializeActiveAnalysisForUpdate(ownedState));
    return;
  } catch (err) {
    if (isNotFoundFirestoreError(err)) {
      knownActiveDocExists.delete(uid);
    } else if (isPermissionDeniedFirestoreError(err)) {
      // If the document was removed remotely while cached as existing, or is a legacy
      // activeAnalysis/current document missing required fields (e.g. createdAt/docId),
      // confirm via getDoc and replace cleanly with a valid create payload.
      let exists = true;
      let existingOwnerMatches = false;
      try {
        const snap = await getDoc(docRef);
        exists = snap.exists();
        existingOwnerMatches = exists && snap.data()?.ownerUid === uid;
      } catch {
        handleFirestoreError(err, OperationType.UPDATE, docPath);
      }
      if (exists) {
        if (existingOwnerMatches) {
          try {
            await deleteDoc(docRef);
          } catch {
            handleFirestoreError(err, OperationType.UPDATE, docPath);
          }
        } else {
          handleFirestoreError(err, OperationType.UPDATE, docPath);
        }
      }
      knownActiveDocExists.delete(uid);
    } else {
      handleFirestoreError(err, OperationType.UPDATE, docPath);
    }
  }

  try {
    await setDoc(docRef, serializeActiveAnalysisForCreate(ownedState, uid));
    knownActiveDocExists.add(uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function saveActiveAnalysisToFirestore(
  uid: string,
  state: ActiveAnalysisState,
): Promise<void> {
  const prev = activeSaveChains.get(uid) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => performSaveActiveAnalysisToFirestore(uid, state));
  activeSaveChains.set(uid, next);
  try {
    await next;
  } finally {
    if (activeSaveChains.get(uid) === next) {
      activeSaveChains.delete(uid);
    }
  }
}

export async function loadActiveAnalysisFromFirestore(
  uid: string,
): Promise<ActiveAnalysisState | null> {
  const docPath = getActiveAnalysisDocPath(uid);
  const docRef = doc(db, 'users', uid, 'activeAnalysis', ACTIVE_ANALYSIS_DOC_ID);
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      knownActiveDocExists.delete(uid);
      return null;
    }
    knownActiveDocExists.add(uid);
    return validateActiveAnalysisIntegrity(snap.data(), uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }
}

export function reconcileActiveAnalysisStates(params: {
  local: ActiveAnalysisState | null;
  remote: ActiveAnalysisState | null;
  currentUid: string;
}): {
  chosen: ActiveAnalysisState | null;
  shouldPushLocalToRemote: boolean;
} {
  const { local, remote, currentUid } = params;
  const localMatchesUser =
    Boolean(local) && (!local!.ownerUid || local!.ownerUid === currentUid);

  if (!local || !localMatchesUser) {
    return {
      chosen: remote,
      shouldPushLocalToRemote: false,
    };
  }

  if (!remote) {
    return {
      chosen: { ...local, ownerUid: currentUid },
      shouldPushLocalToRemote: true,
    };
  }

  if (local.analysisId === remote.analysisId) {
    if (local.updatedAtMs > remote.updatedAtMs) {
      return {
        chosen: { ...local, ownerUid: currentUid },
        shouldPushLocalToRemote: true,
      };
    }
    return {
      chosen: remote,
      shouldPushLocalToRemote: false,
    };
  }

  const localRecency = Math.max(local.analyzedAtUtcMs, local.updatedAtMs);
  const remoteRecency = Math.max(remote.analyzedAtUtcMs, remote.updatedAtMs);
  if (localRecency > remoteRecency) {
    return {
      chosen: { ...local, ownerUid: currentUid },
      shouldPushLocalToRemote: true,
    };
  }

  return {
    chosen: remote,
    shouldPushLocalToRemote: false,
  };
}

export interface SignalAgeMeta {
  ageMs: number;
  isOldAnalysis: boolean;
  ageLabel: string;
}

export function computeSignalAgeMeta(
  signal: AiSignalResult | null | undefined,
  nowMs = Date.now(),
): SignalAgeMeta {
  if (!signal) {
    return { ageMs: 0, isOldAnalysis: false, ageLabel: '' };
  }
  const analyzedAtMs =
    typeof signal.snapshotTimestamp === 'number' && signal.snapshotTimestamp > 0
      ? signal.snapshotTimestamp
      : signal.generatedAt;
  const ageMs = Math.max(0, nowMs - analyzedAtMs);
  const tfMs = (TIMEFRAME_SECONDS[signal.timeframe as Timeframe] ?? 900) * 1000;
  // M1/M5 -> 10m threshold, M15 -> 30m threshold, M30/H1/H4/D1 -> 60m threshold
  const thresholdMs = Math.min(60 * 60_000, Math.max(10 * 60_000, tfMs * 2));
  const isOldAnalysis = ageMs >= thresholdMs;

  const totalMin = Math.floor(ageMs / 60_000);
  let ageLabel: string;
  if (totalMin < 1) {
    ageLabel = 'just now';
  } else if (totalMin < 60) {
    ageLabel = `${totalMin}m ago`;
  } else {
    const hours = Math.floor(totalMin / 60);
    const remMin = totalMin % 60;
    if (hours < 24) {
      ageLabel = remMin > 0 ? `${hours}h ${remMin}m ago` : `${hours}h ago`;
    } else {
      const days = Math.floor(hours / 24);
      const remHours = hours % 24;
      ageLabel = remHours > 0 ? `${days}d ${remHours}h ago` : `${days}d ago`;
    }
  }

  return {
    ageMs,
    isOldAnalysis,
    ageLabel,
  };
}
