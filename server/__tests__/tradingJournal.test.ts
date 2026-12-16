import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiSignalResult,
  Candle,
  MarketSymbol,
  Timeframe,
} from '../../src/shared/types.ts';
import {
  DEFAULT_JOURNAL_FILTERS,
  buildJournalCreateFields,
  buildJournalMonitoringUpdateFields,
  computeJournalStats,
  computeSymbolStats,
  createJournalRecordFromAnalysis,
  evaluateJournalRecordOnCandles,
  evaluateJournalRecordOnTick,
  exportJournalToCsv,
  filterJournalRecords,
  formatRiyadhDateAndTime,
  mergeJournalRecordProgress,
  parseAndValidateJournalBackup,
  serializeJournalBackup,
  validateJournalCreatePayload,
} from '../../src/lib/journalEngine.ts';
import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';
import { reconcileJournalRecordsWithMarket } from '../journalTracker.ts';

function makeSignal(params: {
  id: string;
  symbol?: MarketSymbol;
  timeframe?: Timeframe;
  direction: 'BUY' | 'SELL' | 'WAIT';
  analyzedAtUtcMs: number;
  spot: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  confidence?: number;
  hypotheticalDirection?: 'BUY' | 'SELL' | null;
  setupAvailable?: boolean;
}): AiSignalResult {
  const symbol = params.symbol ?? 'XAUUSD';
  const timeframe = params.timeframe ?? 'M15';
  const isWait = params.direction === 'WAIT';
  const zonePad =
    symbol === 'BTCUSD' ? 20 : symbol === 'XAUUSD' ? 0.5 : symbol === 'USDJPY' ? 0.02 : 0.0002;
  return {
    id: params.id,
    snapshotId: `snap-${params.id}`,
    dataProvider: 'Twelve Data',
    symbol,
    timeframe,
    generatedAt: params.analyzedAtUtcMs,
    snapshotTimestamp: params.analyzedAtUtcMs,
    providerTimestamp: params.analyzedAtUtcMs,
    dataStatus: 'LIVE',
    currentPrice: params.spot,
    analyzedPrice: params.spot,
    signal: params.direction,
    bias:
      params.direction === 'BUY'
        ? 'BULLISH'
        : params.direction === 'SELL'
          ? 'BEARISH'
          : 'NEUTRAL',
    isHypothetical: isWait,
    hypotheticalDirection: isWait ? (params.hypotheticalDirection ?? 'BUY') : null,
    setupAvailable: params.setupAvailable ?? true,
    entryZone: {
      low: params.entry - zonePad,
      high: params.entry + zonePad,
      optimal: params.entry,
    },
    stopLoss: params.sl,
    takeProfits: {
      tp1: params.tp1,
      tp2: params.tp2,
      tp3: params.tp3,
    },
    riskReward: '1:2.00',
    riskRewardTp1: '1:1.00',
    riskRewardTp2: '1:2.00',
    riskRewardTp3: '1:3.00',
    invalidationLevel: params.sl,
    invalidationReason: 'Structure broken',
    confidence: params.confidence ?? 82,
    confidenceBreakdown: [],
    buyScore: params.direction === 'BUY' ? 84 : 32,
    sellScore: params.direction === 'SELL' ? 85 : 30,
    marketStructure: `${params.direction} institutional structure`,
    liquidityNote: 'Verified liquidity sweep',
    priceActionNote: 'Clean displacement',
    explanation: `Verified ${params.direction} setup for ${symbol} (${timeframe})`,
    waitReasons: isWait ? ['HTF vs LTF conflict present'] : undefined,
    multiTimeframe: [],
    overlays: {
      fairValueGaps: [],
      orderBlocks: [],
      liquidityZones: [],
      supportResistance: [],
      structureEvents: [],
      dealingRange: null,
      signalMarkerTime: Math.floor(params.analyzedAtUtcMs / 1000),
      signalMarkerPrice: params.entry,
    },
  };
}

async function runSuite() {
  console.log('Running GOLD AI PRO Trading Journal & Performance Tracker tests...');

  const baseSec = 1_760_100_000;
  const baseMs = baseSec * 1000;

  // ---------------------------------------------------------------------------
  // Test 1: BUY hitting TP1, TP2, TP3 cleanly in sequence
  // ---------------------------------------------------------------------------
  {
    const buySig = makeSignal({
      id: 'buy-tp3-clean',
      symbol: 'XAUUSD',
      direction: 'BUY',
      analyzedAtUtcMs: baseMs,
      spot: 3005, // Above entry -> limit pullback wait
      entry: 3000,
      sl: 2990,
      tp1: 3010,
      tp2: 3020,
      tp3: 3030,
    });
    let rec = createJournalRecordFromAnalysis(buySig, 'user-1');
    assert.equal(rec.entryStatus, 'PENDING');
    assert.equal(rec.currentStatus, 'PENDING_ENTRY');
    assert.equal(rec.slStatus, 'PENDING');
    assert.equal(rec.tp1Status, 'PENDING');

    rec = evaluateJournalRecordOnTick(rec, {
      price: 3000.2,
      timestampUtcMs: baseMs + 20_000,
      tickTimeSec: baseSec + 20,
    });
    assert.equal(rec.entryStatus, 'HIT');
    assert.equal(rec.currentStatus, 'ACTIVE_MONITORING');

    rec = evaluateJournalRecordOnTick(rec, {
      price: 3010.5,
      timestampUtcMs: baseMs + 40_000,
      tickTimeSec: baseSec + 40,
    });
    assert.equal(rec.tp1Status, 'HIT');
    assert.equal(rec.tp2Status, 'PENDING');
    assert.equal(rec.currentStatus, 'TP1_HIT');

    rec = evaluateJournalRecordOnTick(rec, {
      price: 3021.0,
      timestampUtcMs: baseMs + 60_000,
      tickTimeSec: baseSec + 60,
    });
    assert.equal(rec.tp2Status, 'HIT');
    assert.equal(rec.currentStatus, 'TP2_HIT');

    rec = evaluateJournalRecordOnTick(rec, {
      price: 3031.0,
      timestampUtcMs: baseMs + 80_000,
      tickTimeSec: baseSec + 80,
    });
    assert.equal(rec.tp3Status, 'HIT');
    assert.equal(rec.slStatus, 'NOT_REACHED');
    assert.equal(rec.currentStatus, 'TP3_HIT');
    assert.equal(rec.completed, true);
    assert.deepEqual(
      rec.events.map((e) => e.type),
      ['ANALYSIS_CREATED', 'ENTRY_TRIGGERED', 'TP1_HIT', 'TP2_HIT', 'TP3_HIT'],
    );
  }

  // ---------------------------------------------------------------------------
  // Test 2: BUY hitting SL after Entry
  // ---------------------------------------------------------------------------
  {
    const buySlSig = makeSignal({
      id: 'buy-sl-hit',
      symbol: 'XAUUSD',
      direction: 'BUY',
      analyzedAtUtcMs: baseMs,
      spot: 3000, // Inside entry zone -> immediate activation
      entry: 3000,
      sl: 2990,
      tp1: 3010,
      tp2: 3020,
      tp3: 3030,
    });
    let rec = createJournalRecordFromAnalysis(buySlSig, 'user-1');
    assert.equal(rec.entryStatus, 'HIT');

    rec = evaluateJournalRecordOnTick(rec, {
      price: 2989.5,
      timestampUtcMs: baseMs + 30_000,
      tickTimeSec: baseSec + 30,
    });
    assert.equal(rec.slStatus, 'HIT');
    assert.equal(rec.tp1Status, 'NOT_REACHED');
    assert.equal(rec.tp2Status, 'NOT_REACHED');
    assert.equal(rec.tp3Status, 'NOT_REACHED');
    assert.equal(rec.currentStatus, 'SL_HIT');
    assert.equal(rec.completed, true);
  }

  // ---------------------------------------------------------------------------
  // Test 3 & 4: SELL hitting TP1/TP2/TP3 AND SELL hitting SL
  // ---------------------------------------------------------------------------
  {
    const sellTp3Sig = makeSignal({
      id: 'sell-tp3-clean',
      symbol: 'BTCUSD',
      timeframe: 'H1',
      direction: 'SELL',
      analyzedAtUtcMs: baseMs,
      spot: 90000,
      entry: 90000,
      sl: 91000,
      tp1: 89000,
      tp2: 88000,
      tp3: 87000,
    });
    let rec = createJournalRecordFromAnalysis(sellTp3Sig, 'user-1');
    rec = evaluateJournalRecordOnTick(rec, {
      price: 86950,
      timestampUtcMs: baseMs + 45_000,
      tickTimeSec: baseSec + 45,
    });
    assert.equal(rec.tp1Status, 'HIT');
    assert.equal(rec.tp2Status, 'HIT');
    assert.equal(rec.tp3Status, 'HIT');
    assert.equal(rec.slStatus, 'NOT_REACHED');
    assert.equal(rec.currentStatus, 'TP3_HIT');
    assert.equal(rec.completed, true);

    const sellSlSig = makeSignal({
      id: 'sell-sl-hit',
      symbol: 'EURUSD',
      timeframe: 'M15',
      direction: 'SELL',
      analyzedAtUtcMs: baseMs,
      spot: 1.09,
      entry: 1.09,
      sl: 1.095,
      tp1: 1.085,
      tp2: 1.08,
      tp3: 1.075,
    });
    let recSl = createJournalRecordFromAnalysis(sellSlSig, 'user-1');
    recSl = evaluateJournalRecordOnTick(recSl, {
      price: 1.0952,
      timestampUtcMs: baseMs + 25_000,
      tickTimeSec: baseSec + 25,
    });
    assert.equal(recSl.slStatus, 'HIT');
    assert.equal(recSl.tp1Status, 'NOT_REACHED');
    assert.equal(recSl.currentStatus, 'SL_HIT');
    assert.equal(recSl.completed, true);
  }

  // ---------------------------------------------------------------------------
  // Test 5: TP1 followed later by SL preserves BOTH hits & exact order
  // ---------------------------------------------------------------------------
  {
    const partialSig = makeSignal({
      id: 'buy-tp1-then-sl',
      symbol: 'XAUUSD',
      direction: 'BUY',
      analyzedAtUtcMs: baseMs,
      spot: 3000,
      entry: 3000,
      sl: 2990,
      tp1: 3010,
      tp2: 3020,
      tp3: 3030,
    });
    let rec = createJournalRecordFromAnalysis(partialSig, 'user-1');
    rec = evaluateJournalRecordOnTick(rec, {
      price: 3011,
      timestampUtcMs: baseMs + 20_000,
      tickTimeSec: baseSec + 20,
    });
    assert.equal(rec.tp1Status, 'HIT');
    assert.equal(rec.completed, false);

    rec = evaluateJournalRecordOnTick(rec, {
      price: 2989,
      timestampUtcMs: baseMs + 50_000,
      tickTimeSec: baseSec + 50,
    });
    assert.equal(rec.tp1Status, 'HIT', 'Earlier TP1 HIT must never be overwritten');
    assert.equal(rec.slStatus, 'HIT', 'Later SL HIT must also be recorded');
    assert.equal(rec.tp2Status, 'NOT_REACHED');
    assert.equal(rec.tp3Status, 'NOT_REACHED');
    assert.equal(rec.currentStatus, 'TP1_THEN_SL');
    assert.equal(rec.completed, true);
    assert.deepEqual(
      rec.events.map((e) => e.type),
      ['ANALYSIS_CREATED', 'ENTRY_TRIGGERED', 'TP1_HIT', 'SL_HIT'],
    );
    assert.ok((rec.tp1HitAtMs ?? 0) < (rec.slHitAtMs ?? 0));
  }

  // ---------------------------------------------------------------------------
  // Test 6, 7 & 8: WAIT/Hypothetical isolation, multi-symbol & same-symbol independence
  // ---------------------------------------------------------------------------
  {
    const buyWin = evaluateJournalRecordOnTick(
      createJournalRecordFromAnalysis(
        makeSignal({
          id: 'xau-1',
          symbol: 'XAUUSD',
          direction: 'BUY',
          analyzedAtUtcMs: baseMs,
          spot: 3000,
          entry: 3000,
          sl: 2990,
          tp1: 3010,
          tp2: 3020,
          tp3: 3030,
        }),
        'u1',
      ),
      { price: 3022, timestampUtcMs: baseMs + 10_000, tickTimeSec: baseSec + 10 },
    );

    const buyLoss = evaluateJournalRecordOnTick(
      createJournalRecordFromAnalysis(
        makeSignal({
          id: 'xau-2',
          symbol: 'XAUUSD',
          direction: 'BUY',
          analyzedAtUtcMs: baseMs + 60_000,
          spot: 3025,
          entry: 3025,
          sl: 3015,
          tp1: 3035,
          tp2: 3045,
          tp3: 3055,
        }),
        'u1',
      ),
      { price: 3014, timestampUtcMs: baseMs + 70_000, tickTimeSec: baseSec + 70 },
    );

    const waitHyp = evaluateJournalRecordOnTick(
      createJournalRecordFromAnalysis(
        makeSignal({
          id: 'xau-wait-hyp',
          symbol: 'XAUUSD',
          direction: 'WAIT',
          analyzedAtUtcMs: baseMs + 120_000,
          spot: 3020,
          entry: 3020,
          sl: 3010,
          tp1: 3030,
          tp2: 3040,
          tp3: 3050,
          hypotheticalDirection: 'BUY',
        }),
        'u1',
      ),
      { price: 3055, timestampUtcMs: baseMs + 130_000, tickTimeSec: baseSec + 130 },
    );

    const sellPending = createJournalRecordFromAnalysis(
      makeSignal({
        id: 'gbp-pending',
        symbol: 'GBPUSD',
        timeframe: 'H4',
        direction: 'SELL',
        analyzedAtUtcMs: baseMs + 180_000,
        spot: 1.25,
        entry: 1.255, // price below sell zone -> pending entry
        sl: 1.262,
        tp1: 1.245,
        tp2: 1.238,
        tp3: 1.23,
      }),
      'u1',
    );

    assert.equal(waitHyp.isHypothetical, true);
    assert.equal(waitHyp.currentStatus, 'HYPOTHETICAL_WAIT');

    const dataset = [buyWin, buyLoss, waitHyp, sellPending];
    assert.equal(dataset.filter((r) => r.symbol === 'XAUUSD').length, 3);

    const stats = computeJournalStats(dataset);
    assert.equal(stats.totalAnalyses, 4);
    assert.equal(stats.totalBuySignals, 2);
    assert.equal(stats.totalSellSignals, 1);
    assert.equal(stats.totalWaitAnalyses, 1);
    assert.equal(stats.tp1Hits, 1, 'WAIT hypothetical TP hits MUST NOT count toward trade stats');
    assert.equal(stats.tp2Hits, 1);
    assert.equal(stats.tp3Hits, 0);
    assert.equal(stats.slHits, 1);
    assert.equal(stats.pendingEntries, 1);
    assert.equal(stats.resolvedTrades, 2);
    assert.equal(stats.winRate, 50.0);

    const symStats = computeSymbolStats(dataset);
    const xau = symStats.find((s) => s.symbol === 'XAUUSD')!;
    const gbp = symStats.find((s) => s.symbol === 'GBPUSD')!;
    assert.equal(xau.totalAnalyses, 3);
    assert.equal(xau.buyCount, 2);
    assert.equal(xau.waitCount, 1);
    assert.equal(xau.tp1Hits, 1);
    assert.equal(xau.slHits, 1);
    assert.equal(xau.winRate, 50.0);
    assert.equal(gbp.sellCount, 1);
    assert.equal(gbp.pendingCount, 1);
    assert.equal(gbp.winRate, null);

    // -------------------------------------------------------------------------
    // Test 9: Riyadh timezone conversion + combinable filters
    // -------------------------------------------------------------------------
    const riyadhCrossMidnight = formatRiyadhDateAndTime(Date.parse('2026-03-09T22:15:30Z'));
    assert.equal(riyadhCrossMidnight.riyadhDate, '2026-03-10');
    assert.equal(riyadhCrossMidnight.riyadhTime, '01:15:30');

    const onlyXauWins = filterJournalRecords(dataset, {
      ...DEFAULT_JOURNAL_FILTERS,
      symbol: 'XAUUSD',
      direction: 'BUY',
      tp1Hit: true,
    });
    assert.deepEqual(
      onlyXauWins.map((r) => r.analysisId),
      ['xau-1'],
    );

    const onlyHyp = filterJournalRecords(dataset, {
      ...DEFAULT_JOURNAL_FILTERS,
      hypothetical: true,
    });
    assert.deepEqual(
      onlyHyp.map((r) => r.analysisId),
      ['xau-wait-hyp'],
    );

    // -------------------------------------------------------------------------
    // Test 10: Backup & Restore integrity validation + CSV Export
    // -------------------------------------------------------------------------
    const jsonBackup = serializeJournalBackup(dataset);
    const parsedWithMalformed = JSON.parse(jsonBackup) as {
      records: unknown[];
      [k: string]: unknown;
    };
    parsedWithMalformed.records.push({ bad: 'malformed-entry' });

    const existingIds = new Set<string>(['xau-1']); // Simulate duplicate already stored
    const restoreRes = parseAndValidateJournalBackup(
      JSON.stringify(parsedWithMalformed),
      'u1',
      existingIds,
    );
    assert.equal(restoreRes.skippedDuplicates, 1);
    assert.equal(restoreRes.rejectedCount, 1);
    assert.equal(restoreRes.validRecords.length, 3);

    const csv = exportJournalToCsv(dataset);
    assert.ok(csv.includes('Analysis ID,Date (Asia/Riyadh),Time (Asia/Riyadh)'));
    assert.ok(csv.includes('xau-1'));
    assert.ok(csv.includes('GBPUSD'));
  }

  // ---------------------------------------------------------------------------
  // Test 11: WebSocket disconnection recovery + stale/unavailable protection
  // ---------------------------------------------------------------------------
  {
    const openRec = createJournalRecordFromAnalysis(
      makeSignal({
        id: 'reconnect-rec',
        symbol: 'XAUUSD',
        timeframe: 'M15',
        direction: 'BUY',
        analyzedAtUtcMs: baseMs,
        spot: 3000,
        entry: 3000,
        sl: 2990,
        tp1: 3010,
        tp2: 3020,
        tp3: 3030,
      }),
      'u1',
    );

    const missedM1Candles: Candle[] = [
      { time: baseSec + 60, open: 3001, high: 3012, low: 2999, close: 3011 }, // hits TP1
      { time: baseSec + 120, open: 3011, high: 3022, low: 3008, close: 3021 }, // hits TP2
    ];

    const reconciled = await reconcileJournalRecordsWithMarket([openRec], {
      fetchCandles: async () => ({ ok: true, candles: missedM1Candles, freshness: 'LIVE' }),
      getRecentTicksSince: (_sym, minSec) =>
        minSec <= baseSec + 190
          ? [{ price: 3032, tickTimestampSec: baseSec + 195, receivedAt: (baseSec + 195) * 1000 }]
          : [],
    });

    assert.deepEqual(reconciled.updatedIds, ['reconnect-rec']);
    assert.equal(reconciled.records[0].tp1Status, 'HIT');
    assert.equal(reconciled.records[0].tp2Status, 'HIT');
    assert.equal(reconciled.records[0].tp3Status, 'HIT');
    assert.equal(reconciled.records[0].currentStatus, 'TP3_HIT');
    assert.equal(reconciled.records[0].completed, true);

    // Unavailable/stale market data must NOT invent hits
    const unavailableRes = await reconcileJournalRecordsWithMarket([openRec], {
      fetchCandles: async () => ({ ok: false, candles: [], freshness: 'UNAVAILABLE' }),
      getRecentTicksSince: () => [],
    });
    assert.deepEqual(unavailableRes.staleOrUnavailableSymbols, ['XAUUSD']);
    assert.equal(unavailableRes.records[0].tp1Status, 'PENDING');
    assert.equal(unavailableRes.records[0].completed, false);
  }

  // ---------------------------------------------------------------------------
  // Test 12: Same-candle SL + TP ambiguity -> UNKNOWN / AMBIGUOUS (no guessing!)
  // ---------------------------------------------------------------------------
  {
    const ambRec = createJournalRecordFromAnalysis(
      makeSignal({
        id: 'ambiguous-same-candle',
        symbol: 'XAUUSD',
        timeframe: 'M15',
        direction: 'BUY',
        analyzedAtUtcMs: baseMs,
        spot: 3000,
        entry: 3000,
        sl: 2990,
        tp1: 3010,
        tp2: 3020,
        tp3: 3030,
      }),
      'u1',
    );

    const wildBar: Candle[] = [
      {
        time: baseSec + 60,
        open: 3000,
        high: 3015, // touches TP1
        low: 2985,  // AND touches SL in the exact same candle!
        close: 3002,
      },
    ];

    const updated = evaluateJournalRecordOnCandles(ambRec, wildBar, {
      candleIntervalSec: 60,
    });
    assert.equal(updated.slStatus, 'UNKNOWN');
    assert.equal(updated.tp1Status, 'UNKNOWN');
    assert.equal(updated.tp2Status, 'UNKNOWN');
    assert.equal(updated.tp3Status, 'UNKNOWN');
    assert.equal(updated.currentStatus, 'AMBIGUOUS');
    assert.equal(updated.completed, true);
    assert.ok(updated.events.some((e) => e.type === 'AMBIGUOUS_CANDLE'));

    const ambStats = computeJournalStats([updated]);
    assert.equal(ambStats.ambiguousCount, 1);
    assert.equal(ambStats.resolvedTrades, 0, 'AMBIGUOUS setup must NOT skew Win Rate');
    assert.equal(ambStats.winRate, null);
  }

  // ---------------------------------------------------------------------------
  // Test 13: Firestore security rules & UI wiring invariants
  // ---------------------------------------------------------------------------
  {
    const root = process.cwd();
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf-8');
    assert.ok(rules.includes('request.auth.uid == userId'));
    assert.ok(rules.includes('email_verified == true'));
    assert.ok(rules.includes('isValidServerTimestamp'));
    assert.ok(rules.includes('resource != null'));
    assert.ok(rules.includes('immutableSnapshotUnchanged'));
    assert.ok(rules.includes('levelSequencePreserved'));
    assert.ok(rules.includes('allow delete: if false'));

    const mobileNav = fs.readFileSync(
      path.join(root, 'src/components/MobileBottomNav.tsx'),
      'utf-8',
    );
    assert.ok(mobileNav.includes("id: 'journal'"));

    const appTsx = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf-8');
    assert.ok(appTsx.includes('useTradingJournalStore'));
    assert.ok(appTsx.includes('recordAnalysisToJournal'));
    assert.ok(appTsx.includes("activeView === 'journal'"));

    const firebaseClient = fs.readFileSync(
      path.join(root, 'src/lib/firebaseClient.ts'),
      'utf-8',
    );
    assert.ok(firebaseClient.includes('activeSignInPromise'));
    assert.ok(firebaseClient.includes('browserPopupRedirectResolver'));
  }

  // ---------------------------------------------------------------------------
  // Test 14: Firestore payload contract & BTCUSD M5 / NaN / long-text resilience
  // ---------------------------------------------------------------------------
  {
    const root = process.cwd();
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf-8');
    const keysMatch = rules.match(/function allJournalKeys\(\)\s*\{\s*return \[([\s\S]*?)\];/);
    assert.ok(keysMatch, 'firestore.rules must declare allJournalKeys list');
    const ruleKeys = Array.from(keysMatch![1].matchAll(/'([^']+)'/g)).map((m) => m[1]);

    const btcSignal = makeSignal({
      id: 'BTCUSD-M5-1797160489618-bz7v7n',
      symbol: 'BTCUSD',
      timeframe: 'M5',
      direction: 'WAIT',
      hypotheticalDirection: 'SELL',
      setupAvailable: true,
      analyzedAtUtcMs: 1797160489618,
      spot: 47726.1,
      entry: 47974.02,
      sl: 48101.52,
      tp1: 47594.96,
      tp2: 47518.46,
      tp3: 47416.45,
      confidence: Number.NaN,
    });
    btcSignal.buyScore = Number.NaN;
    btcSignal.sellScore = 62;
    btcSignal.explanation = 'X'.repeat(3000);
    btcSignal.marketStructure = 'M'.repeat(900);
    btcSignal.waitReasons = ['R'.repeat(600)];

    const btcRec = createJournalRecordFromAnalysis(btcSignal, '');
    const payload = buildJournalCreateFields(btcRec, 'z4BX1BER7TSlkPf9HX3U3OaGQu73');
    const payloadWithTimestamps = {
      ...payload,
      createdAt: '__SERVER_TIMESTAMP__',
      updatedAt: '__SERVER_TIMESTAMP__',
    };

    assert.deepEqual(
      Object.keys(payloadWithTimestamps).sort(),
      [...ruleKeys].sort(),
      'Serialized Firestore payload keys must match firestore.rules hasAllJournalKeys exactly',
    );
    assert.equal(payload.analysisId, 'BTCUSD-M5-1797160489618-bz7v7n');
    assert.match(String(payload.analysisId), /^[a-zA-Z0-9_-]{4,128}$/);
    assert.equal(payload.ownerUid, 'z4BX1BER7TSlkPf9HX3U3OaGQu73');
    assert.equal(payload.setupQuality, 0);
    assert.equal(payload.buyScore, null);
    assert.equal(payload.sellScore, 62);
    assert.ok((payload.explanation as string).length <= 1500);
    assert.ok((payload.marketStructure as string).length <= 380);
    assert.ok(Array.isArray(payload.reasons) && payload.reasons.length > 0);
    assert.ok((payload.reasons as string[])[0].length <= 280);
    assert.ok(Array.isArray(payload.events) && (payload.events as unknown[]).length >= 1);
    assert.equal(String(payload.riyadhDate).length, 10);
    assert.equal(String(payload.riyadhTime).length, 8);
  }

  // ---------------------------------------------------------------------------
  // Test 15: Monitoring update mutableKeys contract & monotonic concurrency merge
  // ---------------------------------------------------------------------------
  {
    const root = process.cwd();
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf-8');
    const mutableMatch = rules.match(/affectedKeys\(\)\.hasOnly\(\[([\s\S]*?)\]\)/);
    assert.ok(mutableMatch, 'firestore.rules must declare affectedKeys().hasOnly([...]) list');
    const mutableKeys = Array.from(mutableMatch![1].matchAll(/'([^']+)'/g)).map((m) => m[1]);

    const hypSell = createJournalRecordFromAnalysis(
      makeSignal({
        id: 'BTCUSD-M15-1797183690102-hqzzcn',
        symbol: 'BTCUSD',
        timeframe: 'M15',
        direction: 'WAIT',
        hypotheticalDirection: 'SELL',
        setupAvailable: true,
        analyzedAtUtcMs: 1797183690102,
        spot: 47720,
        entry: 47872.98,
        sl: 47974.17,
        tp1: 47594.96,
        tp2: 47534.24,
        tp3: 47453.29,
      }),
      'z4BX1BER7TSlkPf9HX3U3OaGQu73',
    );
    assert.equal(hypSell.entryStatus, 'PENDING');
    assert.equal(hypSell.currentStatus, 'HYPOTHETICAL_WAIT');

    // Concurrent branch A: WS tick fills entry first at T1 / P1
    const tickFilled = evaluateJournalRecordOnTick(hypSell, {
      price: 47875,
      timestampUtcMs: 1797183720000,
      tickTimeSec: 1797183720,
    });
    assert.equal(tickFilled.entryStatus, 'HIT');
    assert.equal(tickFilled.entryTriggeredAtMs, 1797183720000);
    assert.equal(tickFilled.entryTriggerPrice, 47875);

    // Concurrent branch B: Candle reconcile started from PENDING, fills entry at T2 / P2 AND hits TP1
    const candleFilledAndTp1 = evaluateJournalRecordOnCandles(
      hypSell,
      [
        {
          time: 1797183780,
          open: 47860,
          high: 47890,
          low: 47590,
          close: 47600,
        },
      ],
      { candleIntervalSec: 60 },
    );
    assert.equal(candleFilledAndTp1.entryStatus, 'HIT');
    assert.equal(candleFilledAndTp1.tp1Status, 'HIT');

    // Merge must preserve tickFilled's entryTriggeredAtMs & entryTriggerPrice (so Firestore levelSequencePreserved passes!)
    const merged = mergeJournalRecordProgress(tickFilled, candleFilledAndTp1);
    assert.equal(merged.entryStatus, 'HIT');
    assert.equal(merged.entryTriggeredAtMs, 1797183720000);
    assert.equal(merged.entryTriggerPrice, 47875);
    assert.equal(merged.tp1Status, 'HIT');
    assert.equal(merged.currentStatus, 'HYPOTHETICAL_WAIT');
    assert.ok(merged.events.length >= tickFilled.events.length);

    // Once completed (e.g., SL hit), merging an older/different state must NEVER mutate or regress
    const completedSl = evaluateJournalRecordOnTick(merged, {
      price: 47980,
      timestampUtcMs: 1797183840000,
      tickTimeSec: 1797183840,
    });
    assert.equal(completedSl.completed, true);
    assert.equal(completedSl.slStatus, 'HIT');
    const afterCompletedMerge = mergeJournalRecordProgress(completedSl, tickFilled);
    assert.deepEqual(afterCompletedMerge, completedSl);

    const updatePayload = {
      ...buildJournalMonitoringUpdateFields(completedSl),
      updatedAt: '__SERVER_TIMESTAMP__',
    };
    assert.deepEqual(
      Object.keys(updatePayload).sort(),
      [...mutableKeys].sort(),
      'Serialized monitoring update keys must match firestore.rules mutableKeys exactly',
    );
  }

  // ---------------------------------------------------------------------------
  // Test 16: XAUUSD-M5 & BTCUSD-M5 create payloads + rules expression budget
  // ---------------------------------------------------------------------------
  {
    const uid = 'z4BX1BER7TSlkPf9HX3U3OaGQu73';
    const scenarios: Array<{
      id: string;
      symbol: MarketSymbol;
      direction: 'BUY' | 'SELL' | 'WAIT';
      hypotheticalDirection?: 'BUY' | 'SELL' | null;
      setupAvailable: boolean;
      spot: number;
      entry: number;
      sl: number;
      tp1: number;
      tp2: number;
      tp3: number;
      expectedOriginalStatus: string;
    }> = [
      {
        id: 'XAUUSD-M5-1797331282691-75jv66',
        symbol: 'XAUUSD',
        direction: 'WAIT',
        hypotheticalDirection: null,
        setupAvailable: false,
        spot: 2652.4,
        entry: 2652.4,
        sl: 2652.4,
        tp1: 2652.4,
        tp2: 2652.4,
        tp3: 2652.4,
        expectedOriginalStatus: 'WAIT_NO_SETUP',
      },
      {
        id: 'XAUUSD-M5-1797331282691-75jv66',
        symbol: 'XAUUSD',
        direction: 'WAIT',
        hypotheticalDirection: 'BUY',
        setupAvailable: true,
        spot: 2652.4,
        entry: 2648.0,
        sl: 2641.5,
        tp1: 2657.0,
        tp2: 2663.0,
        tp3: 2670.0,
        expectedOriginalStatus: 'WAIT_HYPOTHETICAL',
      },
      {
        id: 'XAUUSD-M5-1797331282691-75jv66',
        symbol: 'XAUUSD',
        direction: 'BUY',
        setupAvailable: true,
        spot: 2652.4,
        entry: 2652.4,
        sl: 2645.0,
        tp1: 2660.0,
        tp2: 2667.0,
        tp3: 2675.0,
        expectedOriginalStatus: 'BUY_CONFIRMED',
      },
      {
        id: 'BTCUSD-M5-1797330743792-u5ctw7',
        symbol: 'BTCUSD',
        direction: 'SELL',
        setupAvailable: true,
        spot: 96420,
        entry: 96500,
        sl: 96950,
        tp1: 95900,
        tp2: 95400,
        tp3: 94800,
        expectedOriginalStatus: 'SELL_CONFIRMED',
      },
    ];

    for (const s of scenarios) {
      const sig = makeSignal({
        id: s.id,
        symbol: s.symbol,
        timeframe: 'M5',
        direction: s.direction,
        hypotheticalDirection: s.hypotheticalDirection,
        setupAvailable: s.setupAvailable,
        analyzedAtUtcMs: 1797331282691,
        spot: s.spot,
        entry: s.entry,
        sl: s.sl,
        tp1: s.tp1,
        tp2: s.tp2,
        tp3: s.tp3,
      });
      const rec = createJournalRecordFromAnalysis(sig, uid);
      assert.equal(rec.originalStatus, s.expectedOriginalStatus);
      const createFields = buildJournalCreateFields(rec, uid);
      const res = validateJournalCreatePayload(createFields, uid, s.id);
      assert.equal(
        res.valid,
        true,
        `Payload validation failed for ${s.id} (${s.expectedOriginalStatus}): ${res.errors.join(', ')}`,
      );
    }

    // Verify firestore.rules expanded expression budget stays comfortably below Firestore's 1,000 limit
    const root = process.cwd();
    const rulesText = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf-8');
    const parsed = firebaseRulesPlugin.parser.parseForESLint(rulesText, {
      filePath: 'firestore.rules',
    });
    const tree = (parsed.services as { tree: any }).tree;
    const fns = new Map<string, any>();
    const perms: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.constructor?.name === 'FunctionDeclarationContext') {
        const sig = n.children?.find((c: any) => c.constructor?.name === 'FunctionSignatureContext');
        const fnName =
          sig?.children?.find((c: any) => c.constructor?.name === 'LocalFunctionIdContext')?.getText() ??
          n.children?.find((c: any) => c.constructor?.name === 'LocalFunctionIdContext')?.getText();
        if (fnName) fns.set(fnName, n);
      } else if (n.constructor?.name === 'PermissionDeclarationContext') {
        perms.push(n);
      }
      if (n.children) n.children.forEach(walk);
    };
    walk(tree);
    const REAL_EXPR = new Set([
      'LogicalAndExpressionContext',
      'LogicalOrExpressionContext',
      'EqualityExpressionContext',
      'RelationalExpressionContext',
      'AdditiveExpressionContext',
      'NotExpressionContext',
      'ExprIsTypeIdExpressionContext',
      'ExprInExpressionContext',
      'MemberFunctionCallSimpleExpressionContext',
      'IdMemberFunctionCallSimpleExpressionContext',
      'FunctionCallSimpleExpressionContext',
      'MemberLookupSimpleExpressionContext',
      'ListLookupSimpleExpressionContext',
      'ListSimpleExpressionContext',
      'LiteralContext',
      'VariableSimpleExpressionContext',
    ]);
    const countReal = (n: any, depth = 0): number => {
      if (!n || depth > 25) return 0;
      const cname = n.constructor?.name || '';
      let c = REAL_EXPR.has(cname) ? 1 : 0;
      if (cname === 'FunctionCallSimpleExpressionContext') {
        const fnName = n.children?.[0]?.getText?.();
        if (fnName && fns.has(fnName)) {
          c += countReal(
            fns.get(fnName).children?.find((x: any) => x.constructor?.name === 'FunctionBodyContext'),
            depth + 1,
          );
        }
      }
      if (n.children) {
        for (const ch of n.children) c += countReal(ch, depth);
      }
      return c;
    };
    for (const p of perms) {
      const exprCount = countReal(p);
      assert.ok(
        exprCount <= 820,
        `Firestore rule permission "${p.getText().slice(0, 40)}" expanded to ${exprCount} AST expressions (must stay <= 820 for safe Firestore VM headroom)`,
      );
    }
  }

  console.log('ALL TRADING JOURNAL & PERFORMANCE TRACKER TESTS PASSED!');
}

await runSuite();
