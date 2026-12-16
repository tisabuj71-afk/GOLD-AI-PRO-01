export type RequestPriority = 0 | 1 | 2 | 3;

export const REQUEST_PRIORITY = {
  CRITICAL: 0 as RequestPriority, // XAUUSD or currently active symbol + timeframe
  HIGH: 1 as RequestPriority, // Active analysis primary / explicit user action
  NORMAL: 2 as RequestPriority, // Secondary MTF timeframes
  LOW: 3 as RequestPriority, // Watchlist secondary symbols / background journal & signal checks
};

export interface SchedulerTaskOptions<T> {
  key: string;
  priority: RequestPriority;
  credits?: number;
  symbol?: string;
  isActiveSelection?: boolean;
  /** Keep at least N credits free in the current minute window for higher-priority calls */
  reserveCreditsForHigherPriority?: number;
  /** Optional wait up to maxWaitMs for a slot in the 60s window if <= threshold */
  maxWaitMs?: number;
  signal?: AbortSignal;
  executor: () => Promise<SchedulerExecutionResult<T>>;
}

export interface SchedulerExecutionResult<T> {
  ok: boolean;
  value?: T;
  rateLimited?: boolean;
  retryAfterSeconds?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface SchedulerOutcome<T> {
  ok: boolean;
  value?: T;
  deduped: boolean;
  rateLimited: boolean;
  throttledLocally: boolean;
  retryAfterSeconds?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface SchedulerMetricsSnapshot {
  maxRequestsPerMinute: number;
  requestsInLastMinute: number;
  httpCallsInLastMinute: number;
  remainingRequestsThisMinute: number;
  totalHttpCallsSent: number;
  totalCreditsConsumed: number;
  dedupedCount: number;
  cacheHitCount: number;
  localThrottleCount: number;
  upstreamRateLimitCount: number;
  cooldownUntil: number | null;
  throttledUntil: number | null;
  retryAfterSeconds: number | null;
  consecutiveRateLimits: number;
}

interface LedgerEntry {
  timestamp: number;
  credits: number;
  key: string;
}

interface QueuedWaiter {
  id: number;
  priority: RequestPriority;
  xauBonus: number;
  activeBonus: number;
  credits: number;
  reserve: number;
  resolve: () => void;
}

export class TwelveDataScheduler {
  private readonly maxPerMinute: number;
  private readonly windowMs: number;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private ledger: LedgerEntry[] = [];
  private inFlight = new Map<string, Promise<SchedulerOutcome<unknown>>>();
  private queue: QueuedWaiter[] = [];
  private waiterSeq = 0;
  private drainScheduled = false;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;

  private cooldownUntil: number | null = null;
  private throttledUntil: number | null = null;
  private consecutiveRateLimits = 0;

  private totalHttpCallsSent = 0;
  private totalCreditsConsumed = 0;
  private dedupedCount = 0;
  private cacheHitCount = 0;
  private localThrottleCount = 0;
  private upstreamRateLimitCount = 0;

  constructor(options?: {
    maxPerMinute?: number;
    windowMs?: number;
    nowFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.maxPerMinute = Math.max(1, options?.maxPerMinute ?? 6);
    this.windowMs = Math.max(1000, options?.windowMs ?? 60_000);
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.sleepFn =
      options?.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private pruneLedger(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.ledger.length > 0 && this.ledger[0].timestamp <= cutoff) {
      this.ledger.shift();
    }
    if (this.throttledUntil !== null && this.throttledUntil <= now) {
      this.throttledUntil = null;
    }
    if (this.cooldownUntil !== null && this.cooldownUntil <= now) {
      // Cooldown period has elapsed; allow next attempt
      this.cooldownUntil = null;
    }
  }

  getUsedCreditsInWindow(now = this.nowFn()): number {
    this.pruneLedger(now);
    let sum = 0;
    for (const entry of this.ledger) {
      sum += entry.credits;
    }
    return sum;
  }

  getRemainingCredits(now = this.nowFn()): number {
    return Math.max(0, this.maxPerMinute - this.getUsedCreditsInWindow(now));
  }

  getNextSlotAvailableAt(credits = 1, now = this.nowFn()): number | null {
    this.pruneLedger(now);
    if (this.cooldownUntil !== null && this.cooldownUntil > now) {
      return this.cooldownUntil;
    }
    const used = this.getUsedCreditsInWindow(now);
    if (used + credits <= this.maxPerMinute) {
      return now;
    }
    const neededToFree = used + credits - this.maxPerMinute;
    let freed = 0;
    for (const entry of this.ledger) {
      freed += entry.credits;
      if (freed >= neededToFree) {
        return entry.timestamp + this.windowMs + 50;
      }
    }
    return now + this.windowMs;
  }

  isRateLimitedOrThrottled(now = this.nowFn()): {
    limited: boolean;
    reason: 'UPSTREAM_COOLDOWN' | 'LOCAL_WINDOW_CAP' | null;
    retryAfterSeconds: number;
    until: number | null;
  } {
    this.pruneLedger(now);
    if (this.cooldownUntil !== null && this.cooldownUntil > now) {
      return {
        limited: true,
        reason: 'UPSTREAM_COOLDOWN',
        retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownUntil - now) / 1000)),
        until: this.cooldownUntil,
      };
    }
    if (this.throttledUntil !== null && this.throttledUntil > now) {
      return {
        limited: true,
        reason: 'LOCAL_WINDOW_CAP',
        retryAfterSeconds: Math.max(1, Math.ceil((this.throttledUntil - now) / 1000)),
        until: this.throttledUntil,
      };
    }
    return { limited: false, reason: null, retryAfterSeconds: 0, until: null };
  }

  recordCacheHit(): void {
    this.cacheHitCount += 1;
  }

  triggerUpstreamRateLimit(retryAfterSecondsHint?: number): {
    cooldownUntil: number;
    retryAfterSeconds: number;
  } {
    const now = this.nowFn();
    this.upstreamRateLimitCount += 1;
    this.consecutiveRateLimits = Math.min(this.consecutiveRateLimits + 1, 4);
    const baseExpMs = Math.min(
      240_000,
      60_000 * Math.pow(2, this.consecutiveRateLimits - 1),
    );
    const hintMs =
      typeof retryAfterSecondsHint === 'number' &&
      Number.isFinite(retryAfterSecondsHint) &&
      retryAfterSecondsHint > 0
        ? retryAfterSecondsHint * 1000
        : 0;
    const cooldownMs = Math.max(baseExpMs, Math.min(240_000, hintMs));
    this.cooldownUntil = Math.max(this.cooldownUntil ?? 0, now + cooldownMs);
    this.throttledUntil = null;
    return {
      cooldownUntil: this.cooldownUntil,
      retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownUntil - now) / 1000)),
    };
  }

  clearCooldownOnSuccess(): void {
    this.cooldownUntil = null;
    this.throttledUntil = null;
    this.consecutiveRateLimits = 0;
  }

  getMetricsSnapshot(now = this.nowFn()): SchedulerMetricsSnapshot {
    this.pruneLedger(now);
    const used = this.getUsedCreditsInWindow(now);
    const remaining = Math.max(0, this.maxPerMinute - used);
    const limitState = this.isRateLimitedOrThrottled(now);
    return {
      maxRequestsPerMinute: this.maxPerMinute,
      requestsInLastMinute: used,
      httpCallsInLastMinute: this.ledger.length,
      remainingRequestsThisMinute: remaining,
      totalHttpCallsSent: this.totalHttpCallsSent,
      totalCreditsConsumed: this.totalCreditsConsumed,
      dedupedCount: this.dedupedCount,
      cacheHitCount: this.cacheHitCount,
      localThrottleCount: this.localThrottleCount,
      upstreamRateLimitCount: this.upstreamRateLimitCount,
      cooldownUntil: this.cooldownUntil,
      throttledUntil: this.throttledUntil,
      retryAfterSeconds: limitState.limited ? limitState.retryAfterSeconds : null,
      consecutiveRateLimits: this.consecutiveRateLimits,
    };
  }

  reset(): void {
    this.ledger = [];
    this.inFlight.clear();
    this.queue = [];
    this.drainScheduled = false;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    this.cooldownUntil = null;
    this.throttledUntil = null;
    this.consecutiveRateLimits = 0;
    this.totalHttpCallsSent = 0;
    this.totalCreditsConsumed = 0;
    this.dedupedCount = 0;
    this.cacheHitCount = 0;
    this.localThrottleCount = 0;
    this.upstreamRateLimitCount = 0;
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.xauBonus !== b.xauBonus) return b.xauBonus - a.xauBonus;
      if (a.activeBonus !== b.activeBonus) return b.activeBonus - a.activeBonus;
      return a.id - b.id;
    });
  }

  private pumpQueue(): void {
    this.drainScheduled = false;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    this.sortQueue();
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      next.resolve();
    }
  }

  private async waitTurn(params: {
    priority: RequestPriority;
    symbol?: string;
    isActiveSelection?: boolean;
    credits: number;
    reserve: number;
    signal?: AbortSignal;
  }): Promise<void> {
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        id: ++this.waiterSeq,
        priority: params.priority,
        xauBonus: params.symbol === 'XAUUSD' ? 1 : 0,
        activeBonus: params.isActiveSelection ? 1 : 0,
        credits: params.credits,
        reserve: params.reserve,
        resolve: () => {
          params.signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        this.queue = this.queue.filter((w) => w.id !== waiter.id);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);

      if (!this.drainScheduled) {
        this.drainScheduled = true;
        // Micro-batch concurrent callers within the same tick so XAUUSD & highest priority always dispatch first
        this.drainTimer = setTimeout(() => this.pumpQueue(), 5);
        if (typeof this.drainTimer === 'object' && 'unref' in this.drainTimer) {
          (this.drainTimer as NodeJS.Timeout).unref();
        }
      }
    });
  }

  async schedule<T>(options: SchedulerTaskOptions<T>): Promise<SchedulerOutcome<T>> {
    const existing = this.inFlight.get(options.key);
    if (existing) {
      this.dedupedCount += 1;
      const shared = (await existing) as SchedulerOutcome<T>;
      return {
        ...shared,
        deduped: true,
      };
    }

    const credits = Math.max(1, Math.min(this.maxPerMinute, options.credits ?? 1));
    const reserve = Math.max(0, options.reserveCreditsForHigherPriority ?? 0);

    const runPromise = (async (): Promise<SchedulerOutcome<T>> => {
      try {
        await this.waitTurn({
          priority: options.priority,
          symbol: options.symbol,
          isActiveSelection: options.isActiveSelection,
          credits,
          reserve,
          signal: options.signal,
        });
      } catch {
        return {
          ok: false,
          deduped: false,
          rateLimited: false,
          throttledLocally: false,
          errorCode: 'ABORTED',
          errorMessage: 'Request aborted before dispatch.',
        };
      }

      let now = this.nowFn();
      this.pruneLedger(now);

      // Never retry or call upstream while rate-limit cooldown is active
      if (this.cooldownUntil !== null && this.cooldownUntil > now) {
        const retrySec = Math.max(1, Math.ceil((this.cooldownUntil - now) / 1000));
        return {
          ok: false,
          deduped: false,
          rateLimited: true,
          throttledLocally: false,
          retryAfterSeconds: retrySec,
          errorCode: 'RATE_LIMIT',
          errorMessage: `Twelve Data rate-limit cooldown active (${retrySec}s remaining). No retries sent during cooldown.`,
        };
      }

      // Check rolling 60s window capacity
      let remaining = this.getRemainingCredits(now);
      if (remaining - credits < reserve) {
        const nextSlotAt = this.getNextSlotAvailableAt(credits + reserve, now);
        const waitMs = nextSlotAt !== null ? Math.max(0, nextSlotAt - now) : this.windowMs;
        const maxWait = options.maxWaitMs ?? 0;

        if (maxWait > 0 && waitMs > 0 && waitMs <= maxWait) {
          await this.sleepFn(waitMs);
          if (options.signal?.aborted) {
            return {
              ok: false,
              deduped: false,
              rateLimited: false,
              throttledLocally: false,
              errorCode: 'ABORTED',
              errorMessage: 'Request aborted while waiting for scheduler slot.',
            };
          }
          now = this.nowFn();
          this.pruneLedger(now);
          if (this.cooldownUntil !== null && this.cooldownUntil > now) {
            const retrySec = Math.max(1, Math.ceil((this.cooldownUntil - now) / 1000));
            return {
              ok: false,
              deduped: false,
              rateLimited: true,
              throttledLocally: false,
              retryAfterSeconds: retrySec,
              errorCode: 'RATE_LIMIT',
              errorMessage: `Twelve Data rate-limit cooldown active (${retrySec}s remaining).`,
            };
          }
          remaining = this.getRemainingCredits(now);
        }

        if (remaining - credits < reserve) {
          const until = this.getNextSlotAvailableAt(credits + reserve, now) ?? now + 15_000;
          this.localThrottleCount += 1;
          this.throttledUntil = Math.max(this.throttledUntil ?? 0, until);
          const retrySec = Math.max(1, Math.ceil((until - now) / 1000));
          return {
            ok: false,
            deduped: false,
            rateLimited: true,
            throttledLocally: true,
            retryAfterSeconds: retrySec,
            errorCode: 'RATE_LIMIT',
            errorMessage: `Scheduler safety limit (${this.maxPerMinute} REST requests/min) active. Next slot available in ${retrySec}s.`,
          };
        }
      }

      // Record slot BEFORE invoking upstream so concurrent/subsequent calls see exact usage immediately
      this.ledger.push({
        timestamp: now,
        credits,
        key: options.key,
      });
      this.totalHttpCallsSent += 1;
      this.totalCreditsConsumed += credits;

      try {
        const res = await options.executor();
        if (res.rateLimited) {
          const cooldown = this.triggerUpstreamRateLimit(res.retryAfterSeconds);
          return {
            ok: false,
            deduped: false,
            rateLimited: true,
            throttledLocally: false,
            retryAfterSeconds: cooldown.retryAfterSeconds,
            errorCode: res.errorCode ?? 'RATE_LIMIT',
            errorMessage:
              res.errorMessage ??
              `Twelve Data rate limit reached. Cooling down for ${cooldown.retryAfterSeconds}s.`,
          };
        }

        if (res.ok) {
          this.clearCooldownOnSuccess();
          return {
            ok: true,
            value: res.value,
            deduped: false,
            rateLimited: false,
            throttledLocally: false,
          };
        }

        return {
          ok: false,
          deduped: false,
          rateLimited: false,
          throttledLocally: false,
          errorCode: res.errorCode ?? 'UPSTREAM_ERROR',
          errorMessage: res.errorMessage ?? 'Upstream Twelve Data request failed.',
        };
      } catch (err) {
        return {
          ok: false,
          deduped: false,
          rateLimited: false,
          throttledLocally: false,
          errorCode: 'UPSTREAM_ERROR',
          errorMessage:
            err instanceof Error ? err.message : 'Network error reaching Twelve Data.',
        };
      }
    })();

    this.inFlight.set(options.key, runPromise as Promise<SchedulerOutcome<unknown>>);
    try {
      return await runPromise;
    } finally {
      if (this.inFlight.get(options.key) === runPromise) {
        this.inFlight.delete(options.key);
      }
    }
  }
}

/** Single centralized Twelve Data REST scheduler shared across Terminal, Markets, Signals, Analysis & Journal */
export const twelveDataScheduler = new TwelveDataScheduler({
  maxPerMinute: 6,
  windowMs: 60_000,
});
