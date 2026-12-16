import type {
  AiSignalResult,
  AnalyzeApiResponse,
  ChartPositionDrawing,
} from '../shared/types';
import { replacePositionDrawingsForSignal } from './positionTool';

export type AnalysisErrorCategory =
  | 'AI_BUSY'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMIT'
  | 'NETWORK_ERROR'
  | 'STALE_MARKET_DATA'
  | 'AUTH_ERROR'
  | 'UNKNOWN_ERROR';

export interface FormattedAnalysisError {
  category: AnalysisErrorCategory;
  code: string;
  title: string;
  message: string;
  fullMessage: string;
}

export interface AnalysisLifecycleState {
  activeRequestId: string | null;
  analyzing: boolean;
  activeSignal: AiSignalResult | null;
  positionDrawings: ChartPositionDrawing[];
  signalHistory: AiSignalResult[];
  analysisError: string | null;
  analysisErrorMeta?: FormattedAnalysisError | null;
}

let requestSequence = 0;

export function createAnalysisRequestId(): string {
  requestSequence += 1;
  const randomSuffix = Math.random().toString(36).slice(2, 8);
  return `req-${Date.now()}-${requestSequence}-${randomSuffix}`;
}

export function markSignalsSuperseded(
  signals: AiSignalResult[],
): AiSignalResult[] {
  return signals.map((s) => ({
    ...s,
    lifecycleStatus:
      s.lifecycleStatus === 'HISTORICAL' ? 'HISTORICAL' : 'SUPERSEDED',
  }));
}

function formatErrorWithTitle(
  title: string,
  detail: string,
  fallback: string,
): { message: string; fullMessage: string } {
  const message = detail || fallback;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRegex = new RegExp(`^${escaped}$`, 'i');
  if (exactRegex.test(message)) {
    return { message, fullMessage: title };
  }
  const prefixedRegex = new RegExp(`^${escaped}\\s*[—:\\-]\\s*(.+)$`, 'i');
  const match = message.match(prefixedRegex);
  if (match && match[1]) {
    return {
      message: match[1].trim(),
      fullMessage: `${title} — ${match[1].trim()}`,
    };
  }
  return {
    message,
    fullMessage: `${title} — ${message}`,
  };
}

export function classifyAndFormatAnalysisError(
  code?: string,
  rawMessage?: string,
): FormattedAnalysisError {
  const normalizedCode = (code ?? '').trim().toUpperCase();
  const detail = rawMessage?.trim() || '';
  const upperDetail = detail.toUpperCase();

  // 1. Auth / Key configuration errors
  if (
    normalizedCode === 'MISSING_GEMINI_KEY' ||
    normalizedCode === 'MISSING_API_KEY' ||
    normalizedCode === 'INVALID_KEY' ||
    normalizedCode === 'AI_AUTH_ERROR' ||
    upperDetail.includes('API_KEY_INVALID') ||
    upperDetail.includes('PERMISSION_DENIED') ||
    upperDetail.includes('GEMINI_API_KEY')
  ) {
    const title = 'API Configuration Error';
    const { message, fullMessage } = formatErrorWithTitle(
      title,
      detail,
      'AI or market data API authorization failed. Verify credentials in Settings > Secrets.',
    );
    return {
      category: 'AUTH_ERROR',
      code: normalizedCode || 'AI_AUTH_ERROR',
      title,
      message,
      fullMessage,
    };
  }

  // 2. Daily Quota Exceeded
  if (
    normalizedCode === 'QUOTA_EXCEEDED' ||
    normalizedCode === 'AI_QUOTA_EXCEEDED' ||
    normalizedCode === 'PLAN_LIMIT' ||
    upperDetail.includes('QUOTA EXCEEDED') ||
    upperDetail.includes('DAILY QUOTA') ||
    upperDetail.includes('DAILY LIMIT') ||
    upperDetail.includes('EXCEEDED YOUR CURRENT QUOTA')
  ) {
    const title = 'Daily Quota Exceeded';
    const { message, fullMessage } = formatErrorWithTitle(
      title,
      detail,
      'Daily quota exceeded for the analysis provider. Existing valid analysis remains preserved until quota resets.',
    );
    return {
      category: 'QUOTA_EXCEEDED',
      code: normalizedCode || 'QUOTA_EXCEEDED',
      title,
      message,
      fullMessage,
    };
  }

  // 3. API Rate Limit
  if (
    normalizedCode === 'RATE_LIMIT' ||
    normalizedCode === 'AI_RATE_LIMIT' ||
    upperDetail.includes('RATE LIMIT') ||
    upperDetail.includes('TOO MANY REQUESTS') ||
    upperDetail.includes('429')
  ) {
    const title = 'API Rate Limit';
    const { message, fullMessage } = formatErrorWithTitle(
      title,
      detail,
      'API rate limit reached. Requests are temporarily throttled to respect provider limits — please wait a moment and try again.',
    );
    return {
      category: 'RATE_LIMIT',
      code: normalizedCode || 'RATE_LIMIT',
      title,
      message,
      fullMessage,
    };
  }

  // 4. Network Connection Failure
  if (
    normalizedCode === 'NETWORK_ERROR' ||
    normalizedCode === 'UPSTREAM_NETWORK_ERROR' ||
    upperDetail.includes('NETWORK CONNECTION FAILURE') ||
    upperDetail.includes('FAILED TO FETCH') ||
    upperDetail.includes('NETWORK ERROR') ||
    upperDetail.includes('ECONNRESET') ||
    upperDetail.includes('ECONNREFUSED') ||
    upperDetail.includes('ENOTFOUND') ||
    upperDetail.includes('OFFLINE')
  ) {
    const title = 'Network Connection Failure';
    const { message, fullMessage } = formatErrorWithTitle(
      title,
      detail,
      'Network connection failure while contacting the analysis service. Check your connection and try again.',
    );
    return {
      category: 'NETWORK_ERROR',
      code: normalizedCode || 'NETWORK_ERROR',
      title,
      message,
      fullMessage,
    };
  }

  // 5. Invalid or Stale Market Data
  if (
    normalizedCode === 'STALE_MARKET_DATA' ||
    normalizedCode === 'INVALID_MARKET_DATA' ||
    normalizedCode === 'NO_DATA' ||
    normalizedCode === 'UPSTREAM_ERROR' ||
    normalizedCode === 'INVALID_SYMBOL' ||
    normalizedCode === 'INVALID_REQUEST' ||
    upperDetail.includes('INVALID OR STALE MARKET DATA') ||
    upperDetail.includes('STALE') ||
    upperDetail.includes('LIVE DATA UNAVAILABLE') ||
    upperDetail.includes('NO VERIFIED')
  ) {
    const title = 'Invalid or Stale Market Data';
    const { message, fullMessage } = formatErrorWithTitle(
      title,
      detail,
      'Invalid or stale market data — live verified candles are required before replacing your analysis.',
    );
    return {
      category: 'STALE_MARKET_DATA',
      code: normalizedCode || 'STALE_MARKET_DATA',
      title,
      message,
      fullMessage,
    };
  }

  // 6. AI Model Temporarily Busy (High Demand, 503, Service Unavailable, Timeout, Empty/Malformed AI response)
  if (
    normalizedCode === 'AI_BUSY' ||
    normalizedCode === 'SERVICE_UNAVAILABLE' ||
    normalizedCode === 'HIGH_DEMAND' ||
    normalizedCode === 'TIMEOUT' ||
    normalizedCode === 'EMPTY_AI_RESPONSE' ||
    normalizedCode === 'MALFORMED_AI_JSON' ||
    upperDetail.includes('HIGH DEMAND') ||
    upperDetail.includes('TEMPORARILY BUSY') ||
    upperDetail.includes('SERVICE UNAVAILABLE') ||
    upperDetail.includes('UNAVAILABLE') ||
    upperDetail.includes('TIMEOUT') ||
    upperDetail.includes('TIMED OUT') ||
    upperDetail.includes('503')
  ) {
    const title = 'AI Model Temporarily Busy';
    const { message, fullMessage } = formatErrorWithTitle(
      title,
      detail,
      'AI model temporarily busy due to high demand or upstream timeout. Your previous valid analysis remains preserved.',
    );
    return {
      category: 'AI_BUSY',
      code: normalizedCode || 'AI_BUSY',
      title,
      message,
      fullMessage,
    };
  }

  const title = 'Analysis Unavailable';
  const { message, fullMessage } = formatErrorWithTitle(
    title,
    detail,
    'AI analysis could not be completed.',
  );
  return {
    category: 'UNKNOWN_ERROR',
    code: normalizedCode || 'AI_ERROR',
    title,
    message,
    fullMessage,
  };
}

export function formatAnalysisFailureMessage(
  code?: string,
  rawMessage?: string,
): string {
  return classifyAndFormatAnalysisError(code, rawMessage).fullMessage;
}

/**
 * Validates that a newly returned analysis has complete, verified market data
 * and sound directional trade geometry before superseding any existing signal.
 */
export function validateCompletedAnalysisResult(
  signal: AiSignalResult | null | undefined,
): { valid: boolean; reason?: string } {
  if (!signal || typeof signal !== 'object') {
    return { valid: false, reason: 'Analysis payload was empty or malformed.' };
  }
  if (typeof signal.id !== 'string' || signal.id.trim().length === 0) {
    return { valid: false, reason: 'Analysis ID is missing.' };
  }
  if (
    signal.signal !== 'BUY' &&
    signal.signal !== 'SELL' &&
    signal.signal !== 'WAIT'
  ) {
    return { valid: false, reason: 'Invalid directional verdict returned.' };
  }
  if (signal.dataStatus === 'STALE' || signal.dataStatus === 'UNAVAILABLE') {
    return {
      valid: false,
      reason: `Market snapshot freshness is ${signal.dataStatus}; stale or unavailable data cannot replace an active analysis.`,
    };
  }
  if (!Number.isFinite(signal.currentPrice) || signal.currentPrice <= 0) {
    return { valid: false, reason: 'Invalid current market price.' };
  }
  if (!Number.isFinite(signal.generatedAt) || signal.generatedAt <= 0) {
    return { valid: false, reason: 'Invalid analysis generation timestamp.' };
  }

  if (signal.signal === 'BUY' || signal.signal === 'SELL') {
    const entry = signal.entryZone?.optimal;
    const sl = signal.stopLoss;
    const tp1 = signal.takeProfits?.tp1;
    const tp2 = signal.takeProfits?.tp2;
    const tp3 = signal.takeProfits?.tp3;
    if (
      !signal.setupAvailable ||
      typeof entry !== 'number' ||
      !Number.isFinite(entry) ||
      entry <= 0 ||
      !Number.isFinite(sl) ||
      sl <= 0 ||
      typeof tp1 !== 'number' ||
      !Number.isFinite(tp1) ||
      typeof tp2 !== 'number' ||
      !Number.isFinite(tp2) ||
      typeof tp3 !== 'number' ||
      !Number.isFinite(tp3)
    ) {
      return { valid: false, reason: 'Incomplete Entry, SL, or TP levels.' };
    }
    const validGeometry =
      signal.signal === 'BUY'
        ? sl < entry && entry < tp1 && tp1 <= tp2 && tp2 <= tp3
        : sl > entry && entry > tp1 && tp1 >= tp2 && tp2 >= tp3;
    if (!validGeometry) {
      return { valid: false, reason: 'Directional Entry/SL/TP geometry failed validation.' };
    }
  }

  return { valid: true };
}

/**
 * Starts a new analysis request WITHOUT clearing or superseding any existing
 * valid signal, Entry/SL/TP levels, or chart position drawings.
 */
export function beginAnalysisReplacement(
  state: AnalysisLifecycleState,
  requestId: string,
): AnalysisLifecycleState {
  return {
    activeRequestId: requestId,
    analyzing: true,
    activeSignal: state.activeSignal,
    positionDrawings: state.positionDrawings,
    signalHistory: state.signalHistory,
    analysisError: null,
    analysisErrorMeta: null,
  };
}

export function resolveAnalysisSuccess(
  state: AnalysisLifecycleState,
  requestId: string,
  incomingSignal: AiSignalResult,
): { applied: boolean; nextState: AnalysisLifecycleState } {
  if (state.activeRequestId !== requestId) {
    return { applied: false, nextState: state };
  }

  const validation = validateCompletedAnalysisResult(incomingSignal);
  if (!validation.valid) {
    return resolveAnalysisFailure(
      state,
      requestId,
      'STALE_MARKET_DATA',
      validation.reason ?? 'Returned analysis failed data validation checks.',
    );
  }

  const normalizedSignal: AiSignalResult = {
    ...incomingSignal,
    requestId: incomingSignal.requestId ?? requestId,
    lifecycleStatus: 'ACTIVE',
  };

  const nextDrawings = replacePositionDrawingsForSignal(normalizedSignal);
  const priorSuperseded = markSignalsSuperseded(
    state.signalHistory.filter((s) => s.id !== normalizedSignal.id),
  );
  const nextHistory = [normalizedSignal, ...priorSuperseded].slice(0, 25);

  return {
    applied: true,
    nextState: {
      activeRequestId: requestId,
      analyzing: false,
      activeSignal: normalizedSignal,
      positionDrawings: nextDrawings,
      signalHistory: nextHistory,
      analysisError: null,
      analysisErrorMeta: null,
    },
  };
}

/**
 * Resolves a failed analysis WITHOUT discarding or marking the previous valid
 * analysis or its chart position drawings as SUPERSEDED.
 */
export function resolveAnalysisFailure(
  state: AnalysisLifecycleState,
  requestId: string,
  errorCode?: string,
  rawMessage?: string,
): { applied: boolean; nextState: AnalysisLifecycleState } {
  if (state.activeRequestId !== requestId) {
    return { applied: false, nextState: state };
  }

  const formatted = classifyAndFormatAnalysisError(errorCode, rawMessage);

  return {
    applied: true,
    nextState: {
      activeRequestId: requestId,
      analyzing: false,
      activeSignal: state.activeSignal,
      positionDrawings: state.positionDrawings,
      signalHistory: state.signalHistory,
      analysisError: formatted.fullMessage,
      analysisErrorMeta: formatted,
    },
  };
}

export function loadHistoricalSignalAsActive(
  state: AnalysisLifecycleState,
  selectedSignal: AiSignalResult,
): AnalysisLifecycleState {
  const normalized: AiSignalResult = {
    ...selectedSignal,
    lifecycleStatus: 'ACTIVE',
  };
  const nextHistory = state.signalHistory.map((s) =>
    s.id === normalized.id
      ? normalized
      : {
          ...s,
          lifecycleStatus:
            s.lifecycleStatus === 'HISTORICAL'
              ? ('HISTORICAL' as const)
              : ('SUPERSEDED' as const),
        },
  );
  return {
    activeRequestId: state.activeRequestId,
    analyzing: false,
    activeSignal: normalized,
    positionDrawings: replacePositionDrawingsForSignal(normalized),
    signalHistory: nextHistory,
    analysisError: null,
    analysisErrorMeta: null,
  };
}

export class AnalysisRequestCoordinator {
  private state: AnalysisLifecycleState;
  private abortController: AbortController | null = null;
  private inFlightPromise: Promise<AnalysisLifecycleState> | null = null;
  private activeDedupeKey: string | null = null;
  private onChange?: (state: AnalysisLifecycleState) => void;

  constructor(
    initialState: AnalysisLifecycleState,
    onChange?: (state: AnalysisLifecycleState) => void,
  ) {
    this.state = initialState;
    this.onChange = onChange;
  }

  getState(): AnalysisLifecycleState {
    return this.state;
  }

  syncExternalState(partial: Partial<AnalysisLifecycleState>): void {
    this.state = { ...this.state, ...partial };
  }

  cancelActiveRequest(reason?: string): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.inFlightPromise = null;
    this.activeDedupeKey = null;
    if (this.state.analyzing) {
      this.state = {
        ...this.state,
        activeRequestId: null,
        analyzing: false,
        analysisError: reason ?? this.state.analysisError,
      };
      this.onChange?.(this.state);
    }
  }

  async run(
    executor: (params: {
      requestId: string;
      signal: AbortSignal;
    }) => Promise<{
      ok: boolean;
      data: AnalyzeApiResponse | null;
      parseError?: string;
    }>,
    options?: {
      dedupeKey?: string;
    },
  ): Promise<AnalysisLifecycleState> {
    const dedupeKey = options?.dedupeKey?.trim() || null;
    if (
      dedupeKey &&
      this.inFlightPromise &&
      this.state.analyzing &&
      this.activeDedupeKey === dedupeKey
    ) {
      return this.inFlightPromise;
    }

    if (this.abortController) {
      this.abortController.abort();
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.activeDedupeKey = dedupeKey;

    const requestId = createAnalysisRequestId();
    this.state = beginAnalysisReplacement(this.state, requestId);
    this.onChange?.(this.state);

    const runPromise = (async (): Promise<AnalysisLifecycleState> => {
      try {
        const res = await executor({ requestId, signal: controller.signal });

        // Stale, cancelled, or superseded response: strictly ignore without touching newer state
        if (controller.signal.aborted || this.state.activeRequestId !== requestId) {
          return this.state;
        }

        if (!res.ok || !res.data?.ok || !res.data.analysis) {
          const result = resolveAnalysisFailure(
            this.state,
            requestId,
            res.data?.error?.code,
            res.data?.error?.message ?? res.parseError,
          );
          if (result.applied) {
            this.state = result.nextState;
            this.onChange?.(this.state);
          }
          return this.state;
        }

        const result = resolveAnalysisSuccess(this.state, requestId, res.data.analysis);
        if (result.applied) {
          this.state = result.nextState;
          this.onChange?.(this.state);
        }
        return this.state;
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError') ||
          this.state.activeRequestId !== requestId
        ) {
          return this.state;
        }

        const result = resolveAnalysisFailure(
          this.state,
          requestId,
          'NETWORK_ERROR',
          err instanceof Error
            ? err.message
            : 'Network connection failure during AI analysis.',
        );
        if (result.applied) {
          this.state = result.nextState;
          this.onChange?.(this.state);
        }
        return this.state;
      } finally {
        if (this.abortController === controller) {
          this.abortController = null;
          this.inFlightPromise = null;
          this.activeDedupeKey = null;
        }
      }
    })();

    this.inFlightPromise = runPromise;
    return runPromise;
  }
}
