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
  const liveTick = twelveDataStreamHub.getLatestLiveTick(symbol);
  const captured = await captureSynchronizedMtfCandles({
    symbol,
    primaryTimeframe: timeframe,
    liveTick,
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

  if (captured.primaryError) {
    return {
      ok: false,
      error: {
        code: captured.primaryError.code,
        message: `LIVE DATA UNAVAILABLE — ${captured.primaryError.message}`,
      },
    };
  }

  const primarySnapshot = captured.snapshots.get(timeframe);
  if (!primarySnapshot || !primarySnapshot.available || primarySnapshot.candles.length === 0) {
    return {
      ok: false,
      error: {
        code: 'NO_DATA',
        message:
          primarySnapshot?.errorMessage ??
          `LIVE DATA UNAVAILABLE — No verified OHLC candles available for ${symbol} ${timeframe}.`,
      },
    };
  }

  const candles = primarySnapshot.candles;
  const lastCandle = candles[candles.length - 1];
  const analyzedPrice = captured.analyzedPrice ?? lastCandle.close;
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

  const callGeminiWithRetry = async () => {
    const attempts: { model: string; delayMs: number }[] = [
      { model: 'gemini-4-hydrogen', delayMs: 800 },
      { model: 'gemini-4-hydrogen', delayMs: 1400 },
      { model: 'gemini-3.5-flash-lite', delayMs: 0 },
    ];
    let lastErr: unknown;
    for (let i = 0; i < attempts.length; i++) {
      const { model, delayMs } = attempts[i];
      try {
        return await ai.models.generateContent({
          model,
          contents: `Evaluate BOTH BUY and SELL conditions independently across all 7 timeframes (D1, H4, H1, M30, M15, M5, M1) for ${meta.symbol} (${timeframe}) using this single synchronized live market snapshot:\n${JSON.stringify(contextPayload)}`,
          config: {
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
                  description: 'Summary of candle displacement, forming vs completed bars, FVG, and OB reaction.',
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
          },
        });
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient =
          msg.includes('503') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED');
        if (!isTransient || i === attempts.length - 1) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr;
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

    const response = await callGeminiWithRetry();
    if (abortSignal?.aborted) {
      return {
        ok: false,
        error: {
          code: 'REQUEST_SUPERSEDED',
          message: 'Analysis request was superseded by a newer request.',
        },
      };
    }

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      return {
        ok: false,
        error: {
          code: 'EMPTY_AI_RESPONSE',
          message: 'AI analysis engine returned an empty response.',
        },
      };
    }

    const parsed = JSON.parse(rawText) as {
      marketStructure: string;
      liquidityNote: string;
      priceActionNote: string;
      explanation: string;
      conflictExplanation?: string;
      buyTriggerCondition?: string;
      sellTriggerCondition?: string;
    };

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

    const buyTrigger = parsed.buyTriggerCondition?.trim() || buyScenario.triggerCondition;
    const sellTrigger = parsed.sellTriggerCondition?.trim() || sellScenario.triggerCondition;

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
      conflictExplanation:
        parsed.conflictExplanation?.trim() || neutralDecision.conflictExplanation,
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
    let message =
      err instanceof Error ? err.message : 'Failed to run Gemini AI analysis.';
    try {
      const parsedErr = JSON.parse(message) as { error?: { message?: string } };
      if (parsedErr?.error?.message) {
        message = parsedErr.error.message;
      }
    } catch {
      // Keep original message if not JSON
    }
    return {
      ok: false,
      error: {
        code: 'AI_ERROR',
        message,
      },
    };
  }
}
