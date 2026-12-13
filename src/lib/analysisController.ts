import type {
  AiSignalResult,
  AnalyzeApiResponse,
  ChartPositionDrawing,
} from '../shared/types';
import { replacePositionDrawingsForSignal } from './positionTool';

export interface AnalysisLifecycleState {
  activeRequestId: string | null;
  analyzing: boolean;
  activeSignal: AiSignalResult | null;
  positionDrawings: ChartPositionDrawing[];
  signalHistory: AiSignalResult[];
  analysisError: string | null;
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

export function formatAnalysisFailureMessage(
  code?: string,
  rawMessage?: string,
): string {
  const msg = rawMessage?.trim() || 'AI analysis could not be completed.';
  const upper = msg.toUpperCase();
  const isDataUnavailable =
    code === 'NO_DATA' ||
    code === 'MISSING_API_KEY' ||
    code === 'RATE_LIMIT' ||
    code === 'INVALID_KEY' ||
    code === 'UPSTREAM_ERROR' ||
    code === 'PLAN_LIMIT' ||
    upper.includes('LIVE DATA UNAVAILABLE');

  if (isDataUnavailable) {
    return upper.startsWith('LIVE DATA UNAVAILABLE')
      ? msg
      : `LIVE DATA UNAVAILABLE — ${msg}`;
  }
  return upper.startsWith('ANALYSIS FAILED')
    ? msg
    : `ANALYSIS FAILED — ${msg}`;
}

export function beginAnalysisReplacement(
  state: AnalysisLifecycleState,
  requestId: string,
): AnalysisLifecycleState {
  return {
    activeRequestId: requestId,
    analyzing: true,
    activeSignal: null,
    positionDrawings: [],
    signalHistory: markSignalsSuperseded(state.signalHistory),
    analysisError: null,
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
    },
  };
}

export function resolveAnalysisFailure(
  state: AnalysisLifecycleState,
  requestId: string,
  errorCode?: string,
  rawMessage?: string,
): { applied: boolean; nextState: AnalysisLifecycleState } {
  if (state.activeRequestId !== requestId) {
    return { applied: false, nextState: state };
  }

  return {
    applied: true,
    nextState: {
      activeRequestId: requestId,
      analyzing: false,
      activeSignal: null,
      positionDrawings: [],
      signalHistory: state.signalHistory,
      analysisError: formatAnalysisFailureMessage(errorCode, rawMessage),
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
  };
}

export class AnalysisRequestCoordinator {
  private state: AnalysisLifecycleState;
  private abortController: AbortController | null = null;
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
  ): Promise<AnalysisLifecycleState> {
    if (this.abortController) {
      this.abortController.abort();
    }
    const controller = new AbortController();
    this.abortController = controller;

    const requestId = createAnalysisRequestId();
    this.state = beginAnalysisReplacement(this.state, requestId);
    this.onChange?.(this.state);

    try {
      const res = await executor({ requestId, signal: controller.signal });

      // Stale or cancelled response: strictly ignore without touching newer state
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
        err instanceof Error ? err.message : 'Network error during AI analysis.',
      );
      if (result.applied) {
        this.state = result.nextState;
        this.onChange?.(this.state);
      }
      return this.state;
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }
}
