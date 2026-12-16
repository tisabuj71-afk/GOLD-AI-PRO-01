import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  AiSignalResult,
  BacktestApiResponse,
  CandlesApiResponse,
  JournalRecord,
  ProviderStatusResponse,
} from './src/shared/types.ts';
import {
  MARKET_BY_SYMBOL,
  SUPPORTED_MARKETS,
  SUPPORTED_TIMEFRAMES,
  parseMarketSymbol,
  parseTimeframe,
} from './server/config.ts';
import { computeIndicators } from './server/indicators.ts';
import { analyzeSmcStructures } from './server/smcEngine.ts';
import {
  buildDiagnostics,
  buildFallbackQuoteFromCandles,
  fetchMarketCandles,
  fetchMarketQuote,
  fetchWatchlistQuotes,
  isTwelveDataConfigured,
} from './server/twelveData.ts';
import { twelveDataStreamHub } from './server/twelveDataStream.ts';
import { isGeminiConfigured, runInstitutionalAiAnalysis } from './server/aiAnalyzer.ts';
import {
  evaluateStoredSignalsAgainstMarket,
  runCausalBacktestOnCandles,
} from './server/backtestEngine.ts';
import { reconcileJournalRecordsWithMarket } from './server/journalTracker.ts';
import { validateJournalRecordIntegrity } from './src/lib/journalEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolvePort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
        return parsed;
      }
    }
    if ((arg === '--port' || arg === '-p') && i + 1 < args.length) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
        return parsed;
      }
    }
  }

  if (process.env.NODE_ENV === 'production') {
    const envPort = Number(process.env.PORT);
    if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) {
      return envPort;
    }
  }

  return 3000;
}

function resolveHost(): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--host=')) {
      const val = arg.slice('--host='.length).trim();
      if (val) return val;
    }
    if (arg === '--host' && i + 1 < args.length) {
      const val = args[i + 1].trim();
      if (val && !val.startsWith('-')) return val;
    }
  }
  return '0.0.0.0';
}

async function startServer() {
  const app = express();
  const PORT = resolvePort();
  const HOST = resolveHost();

  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'GOLD AI PRO',
      twelveDataConfigured: isTwelveDataConfigured(),
      geminiConfigured: isGeminiConfigured(),
    });
  });

  app.get('/api/market/status', (_req, res) => {
    const payload: ProviderStatusResponse = {
      twelveDataConfigured: isTwelveDataConfigured(),
      geminiConfigured: isGeminiConfigured(),
      provider: 'Twelve Data',
      supportedMarkets: SUPPORTED_MARKETS,
      supportedTimeframes: SUPPORTED_TIMEFRAMES,
    };
    res.json(payload);
  });

  app.get('/api/market/stream-status', (_req, res) => {
    res.json(twelveDataStreamHub.getStatusSnapshot());
  });

  app.get('/api/market/watchlist', async (req, res) => {
    const forceRefresh = req.query.refresh === '1';
    const watchlist = await fetchWatchlistQuotes(forceRefresh);
    res.json(watchlist);
  });

  app.get('/api/market/quote', async (req, res) => {
    const symbol = parseMarketSymbol(req.query.symbol);
    if (!symbol) {
      res.status(400).json({
        available: false,
        error: {
          available: false,
          code: 'UPSTREAM_ERROR',
          message: 'Invalid or unsupported market symbol.',
          statusLabel: 'LIVE DATA UNAVAILABLE',
        },
      });
      return;
    }

    const forceRefresh = req.query.refresh === '1';
    const result = await fetchMarketQuote(symbol, forceRefresh);
    if (!result.ok) {
      res.status(503).json({ available: false, quote: null, error: result.error });
      return;
    }

    res.json({ available: true, quote: result.quote, receivedAt: result.fetchedAt });
  });

  app.get('/api/market/candles', async (req, res) => {
    const symbol = parseMarketSymbol(req.query.symbol);
    const timeframe = parseTimeframe(req.query.timeframe ?? 'M15');

    if (!symbol || !timeframe) {
      const fallbackMeta = MARKET_BY_SYMBOL.get('XAUUSD')!;
      res.status(400).json({
        available: false,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        meta: fallbackMeta,
        candles: [],
        hasVolume: false,
        quote: null,
        indicators: null,
        smcPreview: null,
        lastUpdated: Date.now(),
        diagnostics: buildDiagnostics({
          meta: fallbackMeta,
          timeframe: 'M15',
          available: false,
          providerTimestamp: null,
          lastCompletedBarTimestamp: null,
          barState: 'UNAVAILABLE',
          receivedAt: Date.now(),
          fromCache: false,
          candleCount: 0,
        }),
        error: {
          available: false,
          code: 'NO_DATA',
          message: 'Invalid symbol or timeframe requested.',
          statusLabel: 'LIVE DATA UNAVAILABLE',
        },
      });
      return;
    }

    const meta = MARKET_BY_SYMBOL.get(symbol)!;
    const forceRefresh = req.query.refresh === '1';
    const candleRes = await fetchMarketCandles(symbol, timeframe, forceRefresh);

    if (!candleRes.ok) {
      const payload: CandlesApiResponse = {
        available: false,
        symbol,
        timeframe,
        meta,
        candles: [],
        hasVolume: false,
        quote: null,
        indicators: null,
        smcPreview: null,
        lastUpdated: Date.now(),
        diagnostics: buildDiagnostics({
          meta,
          timeframe,
          available: false,
          providerTimestamp: null,
          lastCompletedBarTimestamp: null,
          barState: 'UNAVAILABLE',
          receivedAt: Date.now(),
          fromCache: false,
          candleCount: 0,
        }),
        error: candleRes.error,
      };
      const statusCode = candleRes.error.code === 'RATE_LIMIT' ? 429 : 503;
      res.status(statusCode).json(payload);
      return;
    }

    const indicators = computeIndicators(candleRes.candles);
    const smcPreview = analyzeSmcStructures(candleRes.candles, indicators);

    // Build consistent quote directly from verified latest bar close
    const quote = buildFallbackQuoteFromCandles(
      meta,
      candleRes.candles,
      candleRes.providerTimestamp,
    );

    const lastBar = candleRes.candles[candleRes.candles.length - 1];
    const tfStepSec =
      timeframe === 'M1'
        ? 60
        : timeframe === 'M5'
          ? 300
          : timeframe === 'M15'
            ? 900
            : timeframe === 'M30'
              ? 1800
              : timeframe === 'H1'
                ? 3600
                : timeframe === 'H4'
                  ? 14400
                  : 86400;
    const nowSec = Math.floor(Date.now() / 1000);
    const isForming = nowSec < lastBar.time + tfStepSec;
    const barState: 'FORMING' | 'COMPLETED' = isForming ? 'FORMING' : 'COMPLETED';
    const lastCompletedBarTimestamp =
      isForming && candleRes.candles.length >= 2
        ? candleRes.candles[candleRes.candles.length - 2].time * 1000
        : lastBar.time * 1000;

    const streamDiag = twelveDataStreamHub.getSymbolDiagnostics(symbol);

    const diagnostics = buildDiagnostics({
      meta,
      timeframe,
      available: true,
      providerTimestamp: candleRes.providerTimestamp,
      lastCompletedBarTimestamp,
      barState,
      receivedAt: candleRes.fetchedAt,
      fromCache: candleRes.fromCache,
      candleCount: candleRes.candles.length,
      rejectedCandles: candleRes.rejectedCandles,
      historicalCorrections: candleRes.historicalCorrections,
      streamStatus: streamDiag.streamStatus,
      streamSupported: streamDiag.streamSupported,
      streamMessage: streamDiag.streamMessage,
      lastTickAt: streamDiag.lastTickAt,
      tickCount: streamDiag.tickCount,
      integrity: candleRes.integrity,
    });

    const payload: CandlesApiResponse = {
      available: true,
      symbol,
      timeframe,
      meta,
      candles: candleRes.candles,
      hasVolume: candleRes.hasVolume,
      quote,
      indicators,
      smcPreview,
      lastUpdated: candleRes.fetchedAt,
      diagnostics,
    };

    res.json(payload);
  });

  app.post('/api/analysis/analyze', async (req, res) => {
    const symbol = parseMarketSymbol(req.body?.symbol);
    const timeframe = parseTimeframe(req.body?.timeframe ?? 'M15');
    const requestId =
      typeof req.body?.requestId === 'string' && req.body.requestId.trim().length > 0
        ? req.body.requestId.trim().slice(0, 80)
        : undefined;

    if (!symbol || !timeframe) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Please provide a valid market symbol and timeframe.',
        },
      });
      return;
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) {
        controller.abort();
      }
    };
    res.on('close', onClose);

    try {
      const result = await runInstitutionalAiAnalysis(symbol, timeframe, {
        requestId,
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.writableEnded) {
        return;
      }

      if (!result.ok) {
        const code = result.error?.code;
        const status =
          code === 'RATE_LIMIT' || code === 'QUOTA_EXCEEDED'
            ? 429
            : code === 'AI_BUSY' ||
                code === 'NETWORK_ERROR' ||
                code === 'STALE_MARKET_DATA' ||
                code === 'MISSING_API_KEY' ||
                code === 'MISSING_GEMINI_KEY'
              ? 503
              : code === 'AI_AUTH_ERROR'
                ? 403
                : 500;
        res.status(status).json(result);
        return;
      }

      res.json(result);
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/analysis/backtest', async (req, res) => {
    const symbol = parseMarketSymbol(req.body?.symbol);
    const timeframe = parseTimeframe(req.body?.timeframe ?? 'M15');

    if (!symbol || !timeframe) {
      const errRes: BacktestApiResponse = {
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Please provide a valid market symbol and timeframe.',
        },
      };
      res.status(400).json(errRes);
      return;
    }

    const candleRes = await fetchMarketCandles(symbol, timeframe, false);
    if (!candleRes.ok) {
      const errRes: BacktestApiResponse = {
        ok: false,
        error: {
          code: candleRes.error.code,
          message: `Cannot run historical backtest: ${candleRes.error.message}`,
        },
      };
      res.status(candleRes.error.code === 'RATE_LIMIT' ? 429 : 503).json(errRes);
      return;
    }

    const backtest = runCausalBacktestOnCandles(symbol, timeframe, candleRes.candles);
    res.json({ ok: true, backtest } satisfies BacktestApiResponse);
  });

  app.post('/api/analysis/evaluate-signals', async (req, res) => {
    const rawSignals = Array.isArray(req.body?.signals) ? req.body.signals : [];
    if (rawSignals.length === 0) {
      res.json({ ok: true, signals: [] });
      return;
    }

    const validSignals: AiSignalResult[] = rawSignals
      .slice(0, 25)
      .filter(
        (s: unknown): s is AiSignalResult =>
          Boolean(
            s &&
              typeof s === 'object' &&
              parseMarketSymbol((s as AiSignalResult).symbol) &&
              parseTimeframe((s as AiSignalResult).timeframe) &&
              typeof (s as AiSignalResult).generatedAt === 'number',
          ),
      );

    try {
      const evaluated = await evaluateStoredSignalsAgainstMarket(validSignals);
      res.json({ ok: true, signals: evaluated });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'EVALUATION_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Failed to evaluate stored signals against market history.',
        },
      });
    }
  });

  app.post('/api/journal/reconcile', async (req, res) => {
    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : [];
    if (rawRecords.length === 0) {
      res.json({
        ok: true,
        records: [],
        updatedIds: [],
        evaluatedSymbols: [],
        staleOrUnavailableSymbols: [],
      });
      return;
    }

    const validated = rawRecords
      .slice(0, 100)
      .map((item: unknown) => {
        if (!item || typeof item !== 'object') return null;
        const r = item as Record<string, unknown>;
        const parsedSym = parseMarketSymbol(r.symbol);
        const parsedTf = parseTimeframe(r.timeframe);
        if (!parsedSym || !parsedTf) return null;
        const ownerUid = typeof r.ownerUid === 'string' ? r.ownerUid.slice(0, 128) : '';
        return validateJournalRecordIntegrity(item, ownerUid);
      })
      .filter((x: JournalRecord | null): x is JournalRecord => x !== null);

    try {
      const outcome = await reconcileJournalRecordsWithMarket(validated);
      res.json({
        ok: true,
        ...outcome,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'JOURNAL_RECONCILE_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Failed to reconcile trading journal against verified market data.',
        },
      });
    }
  });

  const httpServer = http.createServer(app);
  let viteServer: { close: () => Promise<void> } | null = null;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
        watch: null,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  twelveDataStreamHub.start(httpServer);

  httpServer.on('error', (err) => {
    console.error(`HTTP server error on ${HOST}:${PORT}:`, err);
    process.exit(1);
  });

  const shutdown = async () => {
    twelveDataStreamHub.stop();
    try {
      if (viteServer) {
        await viteServer.close();
      }
    } catch {
      // ignore close errors on shutdown
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.once('SIGTERM', () => {
    void shutdown();
  });
  process.once('SIGINT', () => {
    void shutdown();
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`GOLD AI PRO server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GOLD AI PRO server:', err);
  process.exit(1);
});
