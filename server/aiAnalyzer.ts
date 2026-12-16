import { randomUUID } from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import type {
  AiSignalResult,
  AnalyzeApiResponse,
  MarketSymbol,
  Timeframe,
} from '../src/shared/types.ts';
import { MARKET_BY_SYMBOL } from './config.ts';
import {
  buildConfirmationDetails,
  computeDeterministicSnapshotId,
  evaluateDirectionalScenario,
  selectDirectionNeutralSignal,
} from './directionalEngine.ts';
import { computeIndicators } from './indicators.ts';
import { evaluateMtfHierarchy, toMultiTimeframeBiasList } from './mtfEngine.ts';
import { analyzeSmcStructures } from './smcEngine.ts';
import { captureSynchronizedMtfCandles } from './twelveData.ts';
import { twelveDataStreamHub } from './twelveDataStream.ts';

export interface VerifiedAiModelSpec {
  id: string;
  label: string;
  supportsStructuredJson: boolean;
  supportsSystemInstruction: boolean;
  requiresPaidKey: boolean;
}

export const VERIFIED_GEMINI_ANALYSIS_MODELS: Record<string, VerifiedAiModelSpec> = {
  'gemini-4-hydrogen': {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    supportsStructuredJson: true,
    supportsSystemInstruction: true,
    requiresPaidKey: false,
  },
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    supportsStructuredJson: true,
    supportsSystemInstruction: true,
    requiresPaidKey: false,
  },
};

export const DEFAULT_PRIMARY_AI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_FALLBACK_AI_MODELS = ['gemini-3.5-flash-lite'] as const;
export const MAX_AI_RETRIES = 3;
export const DEFAULT_BASE_RETRY_DELAY_MS = 1000;
export const MAX_RETRY_DELAY_MS = 8000;
export const MAX_PROVIDER_RETRY_AFTER_WAIT_MS = 12_000;
export const DEFAULT_AI_ATTEMPT_TIMEOUT_MS = 25_000;

export type ClassifiedAiErrorCode =
  | 'AI_BUSY'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMIT'
  | 'NETWORK_ERROR'
  | 'AI_AUTH_ERROR'
  | 'AI_ERROR';

export interface ClassifiedAiError {
  code: ClassifiedAiErrorCode;
  message: string;
  retryable: boolean;
  allowModelFallback: boolean;
  retryAfterMs: number | null;
  rawDetail: string;
}

export interface GeminiTextClient {
  models: {
    generateContent: (params: {
      model: string;
      contents: string;
      config?: Record<string, unknown>;
    }) => Promise<{ text?: string }>;
  };
}

const modelRateLimitCooldowns = new Map<string, number>();

export function clearAiModelCooldowns(): void {
  modelRateLimitCooldowns.clear();
}

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

function getGeminiClient(): GoogleGenAI | null {
  if (!isGeminiConfigured()) return null;
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY!.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function normalizeModelId(raw: string): string {
  return raw.trim().replace(/^models\//i, '');
}

export function isVerifiedAnalysisModel(modelId: string): boolean {
  const spec = VERIFIED_GEMINI_ANALYSIS_MODELS[normalizeModelId(modelId)];
  return Boolean(
    spec &&
      spec.supportsStructuredJson &&
      spec.supportsSystemInstruction &&
      !spec.requiresPaidKey,
  );
}

/**
 * Resolves the primary and fallback model list strictly from verified,
 * authorized models that support structured JSON institutional analysis.
 * Unverified or unsupported model names are never used silently.
 */
export function resolveConfiguredAnalysisModels(params?: {
  primaryModelEnv?: string;
  fallbackModelsEnv?: string;
}): string[] {
  const rawPrimary = params?.primaryModelEnv ?? process.env.GEMINI_MODEL ?? '';
  const normalizedPrimary = rawPrimary ? normalizeModelId(rawPrimary) : DEFAULT_PRIMARY_AI_MODEL;
  const primary = isVerifiedAnalysisModel(normalizedPrimary)
    ? normalizedPrimary
    : DEFAULT_PRIMARY_AI_MODEL;

  const rawFallbacks = params?.fallbackModelsEnv ?? process.env.GEMINI_FALLBACK_MODELS;
  let candidateFallbacks: string[];
  if (rawFallbacks !== undefined) {
    const trimmed = rawFallbacks.trim().toLowerCase();
    if (trimmed === 'none' || trimmed === '') {
      candidateFallbacks = [];
    } else {
      candidateFallbacks = rawFallbacks
        .split(',')
        .map((m) => normalizeModelId(m))
        .filter((m) => m.length > 0 && isVerifiedAnalysisModel(m) && m !== primary);
    }
  } else {
    candidateFallbacks = DEFAULT_FALLBACK_AI_MODELS.filter(
      (m) => isVerifiedAnalysisModel(m) && m !== primary,
    );
  }

  return Array.from(new Set([primary, ...candidateFallbacks]));
}

function parseDurationToMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1000 ? raw : raw * 1000;
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  const msMatch = s.match(/^(\d+(?:\.\d+)?)ms$/);
  if (msMatch) return Math.round(Number(msMatch[1]));
  const secMatch = s.match(/^(\d+(?:\.\d+)?)s$/);
  if (secMatch) return Math.round(Number(secMatch[1]) * 1000);
  const plainNum = Number(s);
  if (Number.isFinite(plainNum) && plainNum > 0) {
    return Math.round(plainNum * 1000);
  }
  return null;
}

function extractRetryAfterMs(err: unknown, messageText: string): number | null {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const direct =
      parseDurationToMs(obj.retryAfterMs) ??
      parseDurationToMs(obj.retryAfter) ??
      parseDurationToMs(obj.retryDelay);
    if (direct !== null) return direct;

    const headers = obj.headers as Record<string, unknown> | undefined;
    if (headers && typeof headers === 'object') {
      const headerVal = headers['retry-after'] ?? headers['Retry-After'];
      const parsedHeader = parseDurationToMs(headerVal);
      if (parsedHeader !== null) return parsedHeader;
    }
  }

  const retryInMatch = messageText.match(/retry\s*(?:in|after)\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/i);
  if (retryInMatch) {
    const val = Number(retryInMatch[1]);
    const unit = (retryInMatch[2] ?? 's').toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      return unit === 'ms' ? Math.round(val) : Math.round(val * 1000);
    }
  }
  return null;
}

function unwrapProviderError(err: unknown): {
  statusCode: number | null;
  errorCode: string;
  message: string;
  retryAfterMs: number | null;
} {
  let rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown AI error');
  let statusCode: number | null =
    err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : err &&
          typeof err === 'object' &&
          typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : null;
  let errorCode =
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';

  try {
    const parsed = JSON.parse(rawMsg) as {
      error?: {
        code?: number | string;
        status?: string;
        message?: string;
        details?: Array<{ retryDelay?: string }>;
      };
    };
    if (parsed?.error) {
      if (typeof parsed.error.code === 'number' && statusCode === null) {
        statusCode = parsed.error.code;
      }
      if (typeof parsed.error.status === 'string' && !errorCode) {
        errorCode = parsed.error.status;
      }
      if (typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
        rawMsg = parsed.error.message.trim();
      }
      if (Array.isArray(parsed.error.details)) {
        for (const d of parsed.error.details) {
          const parsedDelay = parseDurationToMs(d?.retryDelay);
          if (parsedDelay !== null) {
            return { statusCode, errorCode, message: rawMsg, retryAfterMs: parsedDelay };
          }
        }
      }
    }
  } catch {
    // Message is plain text
  }

  return {
    statusCode,
    errorCode,
    message: rawMsg,
    retryAfterMs: extractRetryAfterMs(err, rawMsg),
  };
}

export function classifyAiError(err: unknown): ClassifiedAiError {
  const { statusCode, errorCode, message, retryAfterMs } = unwrapProviderError(err);
  const combined = `${statusCode ?? ''} ${errorCode} ${message}`.toUpperCase();

  // 1. Authentication / Invalid Key / Unsupported Model Access
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    combined.includes('PERMISSION_DENIED') ||
    combined.includes('API_KEY_INVALID') ||
    combined.includes('API KEY NOT VALID') ||
    combined.includes('UNAUTHORIZED')
  ) {
    return {
      code: 'AI_AUTH_ERROR',
      message:
        'AI model authorization failed. Verify GEMINI_API_KEY and model permissions in Settings > Secrets.',
      retryable: false,
      allowModelFallback: false,
      retryAfterMs: null,
      rawDetail: message,
    };
  }

  // 2. Daily Quota Exceeded (do NOT retry or burn more quota)
  const mentionsDailyQuota =
    combined.includes('QUOTA EXCEEDED') ||
    combined.includes('EXCEEDED YOUR CURRENT QUOTA') ||
    combined.includes('DAILY LIMIT') ||
    combined.includes('FREE_TIER') ||
    combined.includes('FREE TIER') ||
    combined.includes('QUOTA_EXCEEDED') ||
    combined.includes('BILLING');

  if (mentionsDailyQuota) {
    return {
      code: 'QUOTA_EXCEEDED',
      message:
        'Daily quota exceeded for the AI provider. Your previous valid analysis remains preserved until quota resets.',
      retryable: false,
      allowModelFallback: false,
      retryAfterMs,
      rawDetail: message,
    };
  }

  // 3. API Rate Limit (429 / RPM / TPM / RESOURCE_EXHAUSTED without daily quota)
  if (
    statusCode === 429 ||
    combined.includes('RATE LIMIT') ||
    combined.includes('RATE_LIMIT') ||
    combined.includes('TOO MANY REQUESTS') ||
    combined.includes('RESOURCE_EXHAUSTED')
  ) {
    const canWait =
      retryAfterMs === null || retryAfterMs <= MAX_PROVIDER_RETRY_AFTER_WAIT_MS;
    return {
      code: 'RATE_LIMIT',
      message:
        retryAfterMs && retryAfterMs > MAX_PROVIDER_RETRY_AFTER_WAIT_MS
          ? `API rate limit reached. Provider requested a ${Math.ceil(retryAfterMs / 1000)}s cooldown before retrying.`
          : 'API rate limit reached. Provider requests are temporarily throttled — please try again shortly.',
      retryable: canWait,
      allowModelFallback: true,
      retryAfterMs,
      rawDetail: message,
    };
  }

  // 4. Network Connection Failures (DNS, reset, refused, offline fetch)
  if (
    combined.includes('ECONNRESET') ||
    combined.includes('ECONNREFUSED') ||
    combined.includes('ENOTFOUND') ||
    combined.includes('EAI_AGAIN') ||
    combined.includes('SOCKET HANG UP') ||
    combined.includes('FETCH FAILED') ||
    combined.includes('NETWORK ERROR') ||
    combined.includes('NETWORK_ERROR') ||
    combined.includes('FAILED TO FETCH') ||
    combined.includes('ERR_NETWORK') ||
    combined.includes('UND_ERR_CONNECT_TIMEOUT')
  ) {
    return {
      code: 'NETWORK_ERROR',
      message:
        'Network connection failure while contacting the AI analysis service. Check your connection and try again.',
      retryable: true,
      allowModelFallback: false,
      retryAfterMs: null,
      rawDetail: message,
    };
  }

  // 5. AI Model Temporarily Busy / High Demand / 503 / Service Unavailable / Timeout
  if (
    statusCode === 503 ||
    statusCode === 502 ||
    statusCode === 504 ||
    statusCode === 500 ||
    combined.includes('HIGH DEMAND') ||
    combined.includes('OVERLOADED') ||
    combined.includes('SERVICE_UNAVAILABLE') ||
    combined.includes('SERVICE UNAVAILABLE') ||
    combined.includes('UNAVAILABLE') ||
    combined.includes('DEADLINE_EXCEEDED') ||
    combined.includes('TIMEOUT') ||
    combined.includes('TIMED OUT') ||
    combined.includes('ETIMEDOUT') ||
    combined.includes('EMPTY_AI_RESPONSE') ||
    combined.includes('MALFORMED_AI_JSON')
  ) {
    return {
      code: 'AI_BUSY',
      message:
        'AI model temporarily busy due to high demand or upstream timeout. Your previous valid analysis remains preserved.',
      retryable: true,
      allowModelFallback: true,
      retryAfterMs,
      rawDetail: message,
    };
  }

  // 6. Model not found / unsupported (404): only fallback if another verified configured model exists
  if (statusCode === 404 || combined.includes('NOT_FOUND') || combined.includes('NOT FOUND')) {
    return {
      code: 'AI_BUSY',
      message:
        'Configured AI model is temporarily unavailable. Check model availability or retry shortly.',
      retryable: true,
      allowModelFallback: true,
      retryAfterMs: null,
      rawDetail: message,
    };
  }

  return {
    code: 'AI_ERROR',
    message: message || 'AI analysis could not be completed.',
    retryable: false,
    allowModelFallback: false,
    retryAfterMs: null,
    rawDetail: message,
  };
}

export function computeBackoffDelayMs(params: {
  retryIndex: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  retryAfterMs?: number | null;
  jitterFactor?: number;
}): number {
  const base = params.baseDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS;
  const max = params.maxDelayMs ?? MAX_RETRY_DELAY_MS;
  const jitter = Math.max(0, Math.min(1, params.jitterFactor ?? 0.25));
  const exp = Math.min(max, base * Math.pow(2, Math.max(0, params.retryIndex)));
  const withJitter = Math.min(max, Math.round(exp * (1 + jitter * 0.35)));
  if (typeof params.retryAfterMs === 'number' && params.retryAfterMs > 0) {
    return Math.min(MAX_PROVIDER_RETRY_AFTER_WAIT_MS, Math.max(withJitter, params.retryAfterMs));
  }
  return withJitter;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    const err = new Error('Analysis request was superseded by a newer request.');
    err.name = 'AbortError';
    throw err;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      const err = new Error('Analysis request was superseded by a newer request.');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    const err = new Error('Analysis request was superseded by a newer request.');
    err.name = 'AbortError';
    throw err;
  }

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error(`AI_TIMEOUT: Model request timed out after ${timeoutMs}ms.`);
      (err as { code?: string }).code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      const err = new Error('Analysis request was superseded by a newer request.');
      err.name = 'AbortError';
      reject(err);
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(err);
      },
    );
  });
}

export interface ParsedGeminiNarrative {
  marketStructure: string;
  liquidityNote: string;
  priceActionNote: string;
  explanation: string;
  conflictExplanation?: string;
  buyTriggerCondition?: string;
  sellTriggerCondition?: string;
}

export function validateParsedAiNarrative(rawText: string): ParsedGeminiNarrative {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('EMPTY_AI_RESPONSE: AI analysis engine returned an empty response.');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    throw new Error('MALFORMED_AI_JSON: AI analysis engine returned malformed JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('MALFORMED_AI_JSON: AI analysis output is not an object.');
  }
  const required = ['marketStructure', 'liquidityNote', 'priceActionNote', 'explanation'] as const;
  for (const key of required) {
    if (typeof parsed[key] !== 'string' || parsed[key].trim().length === 0) {
      throw new Error(`MALFORMED_AI_JSON: Missing required field ${key} in AI analysis output.`);
    }
  }

  return {
    marketStructure: String(parsed.marketStructure).trim(),
    liquidityNote: String(parsed.liquidityNote).trim(),
    priceActionNote: String(parsed.priceActionNote).trim(),
    explanation: String(parsed.explanation).trim(),
    conflictExplanation:
      typeof parsed.conflictExplanation === 'string' ? parsed.conflictExplanation.trim() : undefined,
    buyTriggerCondition:
      typeof parsed.buyTriggerCondition === 'string' ? parsed.buyTriggerCondition.trim() : undefined,
    sellTriggerCondition:
      typeof parsed.sellTriggerCondition === 'string' ? parsed.sellTriggerCondition.trim() : undefined,
  };
}

export async function callGeminiAnalysisWithRetry(params: {
  ai: GeminiTextClient;
  symbol: MarketSymbol;
  timeframe: Timeframe;
  contextPayload: unknown;
  abortSignal?: AbortSignal;
  models?: string[];
  maxRetries?: number;
  baseDelayMs?: number;
  attemptTimeoutMs?: number;
  cooldownMap?: Map<string, number>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  random?: () => number;
}): Promise<{
  narrative: ParsedGeminiNarrative;
  modelUsed: string;
  attemptsMade: number;
}> {
  const {
    ai,
    symbol,
    timeframe,
    contextPayload,
    abortSignal,
    maxRetries = MAX_AI_RETRIES,
    baseDelayMs = DEFAULT_BASE_RETRY_DELAY_MS,
    attemptTimeoutMs = DEFAULT_AI_ATTEMPT_TIMEOUT_MS,
    cooldownMap = modelRateLimitCooldowns,
    sleep = sleepWithAbort,
    now = () => Date.now(),
    random = () => Math.random(),
  } = params;

  const candidateModels = (params.models ?? resolveConfiguredAnalysisModels()).filter((m) =>
    isVerifiedAnalysisModel(m),
  );
  if (candidateModels.length === 0) {
    throw new Error('No verified and authorized Gemini analysis model is configured.');
  }

  const maxTotalAttempts = 1 + Math.max(0, maxRetries);
  const requestConfig = {
    systemInstruction:
      'You are a strictly direction-neutral institutional quantitative strategist specializing in Multi-Timeframe Smart Money Concepts (SMC) and ICT methodology (Order Blocks, Fair Value Gaps, Liquidity Sweeps, Premium/Discount, BOS/CHoCH). NEVER favor BUY over SELL. Higher timeframes (D1, H4, H1) define bias; intermediate M30 bridges liquidity; lower timeframes (M15, M5, M1) provide entry confirmation/timing. Never force agreement across timeframes and always report exact conflicts, missing/stale data, and why BUY or SELL was confirmed or rejected. NEVER claim guaranteed profit.',
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        marketStructure: {
          type: Type.STRING,
          description: 'Summary of HTF-to-LTF BOS/CHoCH and dealing range structure.',
        },
        liquidityNote: {
          type: Type.STRING,
          description: 'Summary of BSL/SSL liquidity targets or recent stop sweeps.',
        },
        priceActionNote: {
          type: Type.STRING,
          description:
            'Summary of candle displacement, forming vs completed bars, FVG, and OB reaction.',
        },
        explanation: {
          type: Type.STRING,
          description:
            'Direction-neutral synthesis explaining the 7-TF alignment score, BUY vs SELL quality, which timeframes support or oppose the decision, and confirmation gates.',
        },
        conflictExplanation: {
          type: Type.STRING,
          description:
            'Concise summary of timeframe conflicts, missing/stale data, or why WAIT is required.',
        },
        buyTriggerCondition: {
          type: Type.STRING,
          description:
            'Specific HTF alignment, lower-timeframe entry confirmation, structure break, and FVG/OB reaction required for a valid BUY.',
        },
        sellTriggerCondition: {
          type: Type.STRING,
          description:
            'Specific HTF alignment, lower-timeframe entry confirmation, structure break, and FVG/OB reaction required for a valid SELL.',
        },
      },
      required: [
        'marketStructure',
        'liquidityNote',
        'priceActionNote',
        'explanation',
        'conflictExplanation',
        'buyTriggerCondition',
        'sellTriggerCondition',
      ],
    },
  };

  let attemptsMade = 0;
  let lastClassified: ClassifiedAiError | null = null;
  let lastRawError: unknown = null;

  // Build ordered attempt plan respecting rate-limit cooldowns & maxRetries ceiling:
  // Retries primary first with exponential backoff, then switches to verified fallback model if permitted.
  let modelIdx = 0;
  let retriesUsed = 0;

  while (attemptsMade < maxTotalAttempts && modelIdx < candidateModels.length) {
    if (abortSignal?.aborted) {
      const err = new Error('Analysis request was superseded by a newer request.');
      err.name = 'AbortError';
      throw err;
    }

    const model = candidateModels[modelIdx];
    const cooldownUntil = cooldownMap.get(model) ?? 0;
    const currentNow = now();
    if (cooldownUntil > currentNow) {
      // Respect active rate-limit cooldown on this model; try next verified alternative if available
      if (modelIdx + 1 < candidateModels.length) {
        modelIdx += 1;
        continue;
      }
      const remainingSec = Math.max(1, Math.ceil((cooldownUntil - currentNow) / 1000));
      const rateErr = new Error(
        `API rate limit cooldown active for ${model}. Try again in ${remainingSec}s.`,
      );
      (rateErr as { status?: number }).status = 429;
      throw rateErr;
    }

    attemptsMade += 1;
    try {
      const response = await withTimeoutAndAbort(
        ai.models.generateContent({
          model,
          contents: `Evaluate BOTH BUY and SELL conditions independently across all 7 timeframes (D1, H4, H1, M30, M15, M5, M1) for ${symbol} (${timeframe}) using this single synchronized live market snapshot:\n${JSON.stringify(contextPayload)}`,
          config: requestConfig,
        }),
        attemptTimeoutMs,
        abortSignal,
      );

      const narrative = validateParsedAiNarrative(response.text ?? '');
      return {
        narrative,
        modelUsed: model,
        attemptsMade,
      };
    } catch (err) {
      if (
        abortSignal?.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw err;
      }

      lastRawError = err;
      const classified = classifyAiError(err);
      lastClassified = classified;

      if (classified.code === 'RATE_LIMIT') {
        const cooldownDuration = Math.max(
          classified.retryAfterMs ?? 5000,
          baseDelayMs * Math.pow(2, retriesUsed),
        );
        cooldownMap.set(model, now() + cooldownDuration);
      }

      if (!classified.retryable || retriesUsed >= maxRetries) {
        throw err;
      }

      // On temporary unavailability or rate-limit after at least 1 primary failure, switch to
      // verified alternative model once available; otherwise retry primary with exponential backoff.
      const hasFallback = modelIdx + 1 < candidateModels.length;
      if (
        hasFallback &&
        classified.allowModelFallback &&
        (classified.code === 'RATE_LIMIT' || retriesUsed >= 1)
      ) {
        const nextFallback = candidateModels[modelIdx + 1];
        const fallbackCooldown = cooldownMap.get(nextFallback) ?? 0;
        if (fallbackCooldown <= now()) {
          const delayMs = computeBackoffDelayMs({
            retryIndex: retriesUsed,
            baseDelayMs,
            retryAfterMs: classified.code === 'RATE_LIMIT' ? 500 : classified.retryAfterMs,
            jitterFactor: random(),
          });
          retriesUsed += 1;
          modelIdx += 1;
          await sleep(delayMs, abortSignal);
          continue;
        }
      }

      const delayMs = computeBackoffDelayMs({
        retryIndex: retriesUsed,
        baseDelayMs,
        retryAfterMs: classified.retryAfterMs,
        jitterFactor: random(),
      });
      retriesUsed += 1;
      await sleep(delayMs, abortSignal);
    }
  }

  if (lastRawError) {
    throw lastRawError;
  }
  throw new Error(
    lastClassified?.message ??
      'AI model temporarily unavailable after retries. Previous analysis preserved.',
  );
}

function mapTwelveDataPrimaryError(error: {
  code: string;
  message: string;
}): { code: string; message: string } {
  if (error.code === 'RATE_LIMIT') {
    return {
      code: 'RATE_LIMIT',
      message: `API rate limit reached on market data feed — ${error.message}`,
    };
  }
  if (error.code === 'PLAN_LIMIT') {
    return {
      code: 'QUOTA_EXCEEDED',
      message: `Daily quota exceeded on market data feed — ${error.message}`,
    };
  }
  if (error.code === 'MISSING_API_KEY' || error.code === 'INVALID_KEY') {
    return {
      code: error.code,
      message: `LIVE DATA UNAVAILABLE — ${error.message}`,
    };
  }
  if (error.code === 'UPSTREAM_ERROR' && /network|fetch|timeout|econn|enotfound/i.test(error.message)) {
    return {
      code: 'NETWORK_ERROR',
      message: `Network connection failure while fetching market data — ${error.message}`,
    };
  }
  return {
    code: 'STALE_MARKET_DATA',
    message: `Invalid or stale market data — ${error.message}`,
  };
}

export async function runInstitutionalAiAnalysis(
  symbol: MarketSymbol,
  timeframe: Timeframe,
  options?: {
    requestId?: string;
    signal?: AbortSignal;
  },
): Promise<AnalyzeApiResponse> {
  const requestId =
    options?.requestId?.trim() || `req-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const abortSignal = options?.signal;

  if (abortSignal?.aborted) {
    return {
      ok: false,
      error: {
        code: 'REQUEST_SUPERSEDED',
        message: 'Analysis request was superseded by a newer request.',
      },
    };
  }

  const meta = MARKET_BY_SYMBOL.get(symbol);
  if (!meta) {
    return {
      ok: false,
      error: { code: 'INVALID_SYMBOL', message: `Unsupported market symbol: ${symbol}` },
    };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return {
      ok: false,
      error: {
        code: 'MISSING_GEMINI_KEY',
        message:
          'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to generate AI institutional analysis.',
      },
    };
  }

  // 1. Capture ONE synchronized live market snapshot across D1, H4, H1, M30, M15, M5, M1
  let captured: Awaited<ReturnType<typeof captureSynchronizedMtfCandles>>;
  try {
    const liveTick = twelveDataStreamHub.getLatestLiveTick(symbol);
    captured = await captureSynchronizedMtfCandles({
      symbol,
      primaryTimeframe: timeframe,
      liveTick,
    });
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message:
          err instanceof Error
            ? `Network connection failure while loading live market data: ${err.message}`
            : 'Network connection failure while loading live market data.',
      },
    };
  }

  if (abortSignal?.aborted) {
    return {
      ok: false,
      error: {
        code: 'REQUEST_SUPERSEDED',
        message: 'Analysis request was superseded by a newer request.',
      },
    };
  }

  if (captured.primaryError) {
    return {
      ok: false,
      error: mapTwelveDataPrimaryError(captured.primaryError),
    };
  }

  const primarySnapshot = captured.snapshots.get(timeframe);
  if (
    !primarySnapshot ||
    !primarySnapshot.available ||
    primarySnapshot.candles.length < 20 ||
    primarySnapshot.freshness === 'UNAVAILABLE' ||
    primarySnapshot.freshness === 'STALE'
  ) {
    const detail =
      primarySnapshot?.freshness === 'STALE'
        ? `Primary ${symbol} ${timeframe} market snapshot is STALE.`
        : primarySnapshot?.errorMessage ??
          `No verified live OHLC candles available for ${symbol} ${timeframe}.`;
    return {
      ok: false,
      error: {
        code: 'STALE_MARKET_DATA',
        message: `Invalid or stale market data — ${detail}`,
      },
    };
  }

  const candles = primarySnapshot.candles;
  const lastCandle = candles[candles.length - 1];
  const analyzedPrice = captured.analyzedPrice ?? lastCandle.close;
  if (!Number.isFinite(analyzedPrice) || analyzedPrice <= 0) {
    return {
      ok: false,
      error: {
        code: 'STALE_MARKET_DATA',
        message: `Invalid or stale market data — non-finite analyzed price for ${symbol} ${timeframe}.`,
      },
    };
  }

  const dataStatus = primarySnapshot.freshness;
  const indicators = computeIndicators(candles);
  const smc = analyzeSmcStructures(candles, indicators);

  // 2. Evaluate all 7 timeframes independently from this single synchronized snapshot
  const mtfReport = evaluateMtfHierarchy({
    symbol,
    analyzedTimeframe: timeframe,
    snapshotTimestamp: captured.snapshotTimestamp,
    analyzedPrice,
    decimals: meta.decimals,
    snapshots: captured.snapshots,
  });

  const multiTimeframe = toMultiTimeframeBiasList(mtfReport);

  // 3. Independent symmetric BUY and SELL evaluations anchored by the MTF hierarchy
  const buyScenario = evaluateDirectionalScenario({
    direction: 'BUY',
    candles,
    indicators,
    smc,
    multiTimeframe,
    primaryTimeframe: timeframe,
    mtfReport,
    decimals: meta.decimals,
    dataFreshness: dataStatus,
  });

  const sellScenario = evaluateDirectionalScenario({
    direction: 'SELL',
    candles,
    indicators,
    smc,
    multiTimeframe,
    primaryTimeframe: timeframe,
    mtfReport,
    decimals: meta.decimals,
    dataFreshness: dataStatus,
  });

  const neutralDecision = selectDirectionNeutralSignal({
    buy: buyScenario,
    sell: sellScenario,
    multiTimeframe,
    mtfReport,
    indicators,
    smc,
    dataFreshness: dataStatus,
  });

  const recentCandles = candles.slice(-30).map((c) => ({
    t: new Date(c.time * 1000).toISOString(),
    o: c.open,
    h: c.high,
    l: c.low,
    c: c.close,
  }));

  const contextPayload = {
    instrument: meta.symbol,
    name: meta.name,
    primaryTimeframe: timeframe,
    snapshotTimestampUtc: new Date(captured.snapshotTimestamp).toISOString(),
    analyzedPrice: roundToDecimals(analyzedPrice, meta.decimals),
    decimals: meta.decimals,
    dataFreshness: dataStatus,
    atr14: indicators.atr14,
    indicators: {
      ema20: indicators.latestEma20,
      ema50: indicators.latestEma50,
      ema200: indicators.latestEma200,
      rsi14: indicators.latestRsi,
      macd: indicators.latestMacd,
    },
    smcStructures: {
      dealingRange: smc.dealingRange,
      fairValueGaps: smc.fairValueGaps.map((z) => ({
        type: z.type,
        top: roundToDecimals(z.top, meta.decimals),
        bottom: roundToDecimals(z.bottom, meta.decimals),
        mitigated: z.mitigated,
      })),
      orderBlocks: smc.orderBlocks.map((z) => ({
        type: z.type,
        top: roundToDecimals(z.top, meta.decimals),
        bottom: roundToDecimals(z.bottom, meta.decimals),
        mitigated: z.mitigated,
      })),
      liquidityZones: smc.liquidityZones.map((z) => ({
        type: z.type,
        top: roundToDecimals(z.top, meta.decimals),
        bottom: roundToDecimals(z.bottom, meta.decimals),
      })),
      supportResistance: smc.supportResistance.map((l) => ({
        type: l.type,
        label: l.label,
        price: roundToDecimals(l.price, meta.decimals),
      })),
      structureEvents: smc.structureEvents,
    },
    multiTimeframeHierarchy: {
      overallDirectionalBias: mtfReport.overallDirectionalBias,
      higherTimeframeBias: mtfReport.higherTimeframeBias,
      intermediateBias: mtfReport.intermediateBias,
      lowerTimeframeDirection: mtfReport.lowerTimeframeDirection,
      alignmentScore: mtfReport.alignmentScore,
      conflictSeverity: mtfReport.conflictSeverity,
      supportingTimeframes: mtfReport.supportingTimeframes,
      opposingTimeframes: mtfReport.opposingTimeframes,
      missingTimeframes: mtfReport.missingTimeframes,
      staleTimeframes: mtfReport.staleTimeframes,
      conflictReasons: mtfReport.conflictReasons,
      timeframes: mtfReport.timeframeBreakdown.map((t) => ({
        timeframe: t.timeframe,
        role: t.role,
        available: t.available,
        freshness: t.freshness,
        barState: t.barState,
        trend: t.trend,
        completedTrend: t.completedTrend,
        bosStatus: t.bosStatus,
        chochStatus: t.chochStatus,
        swingSequence: t.swingSequence,
        dealingZone: t.dealingRange?.zone ?? null,
        liquiditySweep: t.liquiditySweep,
        rsi: t.rsi,
        volatilityState: t.volatilityState,
        buyQuality: t.buyQuality,
        sellQuality: t.sellQuality,
      })),
    },
    independentDirectionalScores: {
      deterministicSignal: neutralDecision.signal,
      buy: {
        score: buyScenario.score,
        confirmed: buyScenario.confirmed,
        entryZone: buyScenario.entryZone,
        stopLoss: buyScenario.stopLoss,
        takeProfits: buyScenario.takeProfits,
        supportingFactors: buyScenario.supportingFactors,
        rejectingFactors: buyScenario.rejectingFactors,
      },
      sell: {
        score: sellScenario.score,
        confirmed: sellScenario.confirmed,
        entryZone: sellScenario.entryZone,
        stopLoss: sellScenario.stopLoss,
        takeProfits: sellScenario.takeProfits,
        supportingFactors: sellScenario.supportingFactors,
        rejectingFactors: sellScenario.rejectingFactors,
      },
    },
    recentOhlcLast30Bars: recentCandles,
  };

  try {
    if (abortSignal?.aborted) {
      return {
        ok: false,
        error: {
          code: 'REQUEST_SUPERSEDED',
          message: 'Analysis request was superseded by a newer request.',
        },
      };
    }

    const { narrative: parsed } = await callGeminiAnalysisWithRetry({
      ai,
      symbol: meta.symbol,
      timeframe,
      contextPayload,
      abortSignal,
    });

    if (abortSignal?.aborted) {
      return {
        ok: false,
        error: {
          code: 'REQUEST_SUPERSEDED',
          message: 'Analysis request was superseded by a newer request.',
        },
      };
    }

    const chosen = neutralDecision.selectedScenario;
    const hasValidLiveMarket =
      candles.length >= 20 &&
      Number.isFinite(analyzedPrice) &&
      analyzedPrice > 0 &&
      (dataStatus === 'LIVE' || dataStatus === 'DELAYED') &&
      !mtfReport.missingTimeframes.includes(timeframe) &&
      !mtfReport.staleTimeframes.includes(timeframe);
    const setupAvailable = Boolean(
      hasValidLiveMarket &&
        (neutralDecision.signal === 'BUY' ||
          neutralDecision.signal === 'SELL' ||
          neutralDecision.hypotheticalDirection !== null),
    );
    const primaryBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      mtfReport.overallDirectionalBias === 'BULLISH'
        ? 'BULLISH'
        : mtfReport.overallDirectionalBias === 'BEARISH'
          ? 'BEARISH'
          : 'NEUTRAL';

    const buyTrigger = parsed.buyTriggerCondition || buyScenario.triggerCondition;
    const sellTrigger = parsed.sellTriggerCondition || sellScenario.triggerCondition;

    const referenceDirection: 'BUY' | 'SELL' | null =
      neutralDecision.signal === 'BUY' || neutralDecision.signal === 'SELL'
        ? neutralDecision.signal
        : neutralDecision.hypotheticalDirection;

    const confirmationDetails = buildConfirmationDetails(mtfReport, referenceDirection);
    const snapshotId = computeDeterministicSnapshotId({
      symbol,
      timeframe,
      snapshotTimestamp: captured.snapshotTimestamp,
      analyzedPrice: roundToDecimals(analyzedPrice, meta.decimals),
      mtfReport,
    });

    const analysis: AiSignalResult = {
      id: `${symbol}-${timeframe}-${captured.snapshotTimestamp}-${requestId.slice(-6)}`,
      snapshotId,
      requestId,
      lifecycleStatus: 'ACTIVE',
      dataProvider: 'Twelve Data',
      symbol,
      timeframe,
      generatedAt: captured.snapshotTimestamp,
      snapshotTimestamp: captured.snapshotTimestamp,
      providerTimestamp: primarySnapshot.providerTimestamp,
      dataStatus,
      currentPrice: roundToDecimals(analyzedPrice, meta.decimals),
      analyzedPrice: roundToDecimals(analyzedPrice, meta.decimals),
      signal: neutralDecision.signal,
      bias: primaryBias,
      isHypothetical: neutralDecision.signal === 'WAIT',
      hypotheticalDirection: neutralDecision.hypotheticalDirection,
      setupAvailable,
      entryZone: chosen.entryZone,
      stopLoss: chosen.stopLoss,
      takeProfits: chosen.takeProfits,
      riskReward: `TP2 ${chosen.riskRewardTp2}`,
      riskRewardTp1: chosen.riskRewardTp1,
      riskRewardTp2: chosen.riskRewardTp2,
      riskRewardTp3: chosen.riskRewardTp3,
      invalidationLevel: chosen.invalidationLevel,
      invalidationReason: chosen.invalidationReason,
      confidence: neutralDecision.confidence,
      confidenceBreakdown: chosen.confidenceBreakdown,
      buyScore: buyScenario.score,
      sellScore: sellScenario.score,
      buyScenario: {
        ...buyScenario,
        triggerCondition: buyTrigger,
      },
      sellScenario: {
        ...sellScenario,
        triggerCondition: sellTrigger,
      },
      conflictExplanation: parsed.conflictExplanation || neutralDecision.conflictExplanation,
      marketStructure: parsed.marketStructure,
      liquidityNote: parsed.liquidityNote,
      priceActionNote: parsed.priceActionNote,
      explanation: parsed.explanation,
      waitReasons:
        neutralDecision.signal === 'WAIT' ? neutralDecision.waitReasons : undefined,
      buyTriggerCondition: buyTrigger,
      sellTriggerCondition: sellTrigger,
      multiTimeframe,
      mtfReport,
      confirmationDetails,
      diagnostics: neutralDecision.diagnostics,
      anchoredCandle: {
        time: lastCandle.time,
        open: lastCandle.open,
        high: lastCandle.high,
        low: lastCandle.low,
        close: lastCandle.close,
        timeframe,
        barState:
          mtfReport.timeframeBreakdown.find((b) => b.timeframe === timeframe)?.barState ===
          'FORMING'
            ? 'FORMING'
            : 'COMPLETED',
      },
      overlays: {
        ...smc,
        signalMarkerTime: lastCandle.time,
        signalMarkerPrice: lastCandle.close,
      },
      outcome: neutralDecision.signal === 'WAIT' ? 'HYPOTHETICAL' : 'PENDING',
    };

    return { ok: true, analysis };
  } catch (err) {
    if (abortSignal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return {
        ok: false,
        error: {
          code: 'REQUEST_SUPERSEDED',
          message: 'Analysis request was superseded by a newer request.',
        },
      };
    }
    const classified = classifyAiError(err);
    return {
      ok: false,
      error: {
        code: classified.code,
        message: classified.message,
      },
    };
  }
}
