import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AiSignalResult, MarketSymbol, Timeframe } from '../../src/shared/types.ts';
import {
  ACTIVE_ANALYSIS_DOC_ID,
  buildActiveAnalysisState,
  computeSignalAgeMeta,
  normalizeOverlayConfig,
  reconcileActiveAnalysisStates,
  serializeActiveAnalysisForCreate,
  serializeActiveAnalysisForUpdate,
  stripUndefinedDeep,
  validateActiveAnalysisIntegrity,
} from '../../src/lib/activeAnalysisRepository.ts';
import { DEFAULT_CHART_TOGGLES } from '../../src/lib/constants.ts';
import {
  createPositionDrawingsFromSignal,
  reconcileSavedPositionDrawings,
} from '../../src/lib/positionTool.ts';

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
  const symbol = params.symbol ?? 'BTCUSD';
  const timeframe = params.timeframe ?? 'M5';
  const isWait = params.direction === 'WAIT';
  const zonePad =
    symbol === 'BTCUSD' ? 20 : symbol === 'XAUUSD' ? 0.5 : symbol === 'USDJPY' ? 0.02 : 0.0002;
  const anchorSec = Math.floor(params.analyzedAtUtcMs / 1000) - 300;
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
    hypotheticalDirection: isWait ? (params.hypotheticalDirection ?? 'SELL') : null,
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
    riskReward: '1:2.20',
    riskRewardTp1: '1:1.10',
    riskRewardTp2: '1:2.00',
    riskRewardTp3: '1:3.00',
    invalidationLevel: params.sl,
    invalidationReason: 'Structure broken',
    confidence: params.confidence ?? 78,
    confidenceBreakdown: [],
    buyScore: params.direction === 'BUY' ? 82 : 34,
    sellScore: params.direction === 'SELL' ? 81 : isWait ? 64 : 28,
    marketStructure: `${params.direction} institutional structure`,
    liquidityNote: 'Verified liquidity sweep',
    priceActionNote: 'Clean displacement',
    explanation: `Verified ${params.direction} setup for ${symbol} (${timeframe})`,
    waitReasons: isWait ? ['M15 resistance conflict'] : undefined,
    anchoredCandle: {
      time: anchorSec,
      open: params.spot - 15,
      high: params.spot + 25,
      low: params.spot - 25,
      close: params.spot,
      timeframe,
      barState: 'COMPLETED',
    },
    multiTimeframe: [
      { timeframe: 'H4', trend: 'BEARISH', emaAlignment: 'BEARISH', rsi: 44, structure: 'LH_LL', available: true },
      { timeframe: 'M5', trend: 'BEARISH', emaAlignment: 'BEARISH', rsi: 41, structure: 'LH_LL', available: true },
    ],
    mtfReport: {
      symbol,
      analyzedTimeframe: timeframe,
      snapshotTimestamp: params.analyzedAtUtcMs,
      analyzedPrice: params.spot,
      overallDirectionalBias: 'BEARISH',
      higherTimeframeBias: 'BEARISH',
      intermediateBias: 'BEARISH',
      lowerTimeframeDirection: 'BEARISH',
      alignmentScore: 76,
      buyQuality: 34,
      sellQuality: 81,
      conflictSeverity: 'NONE',
      supportingTimeframes: ['H4', 'M5'],
      opposingTimeframes: [],
      neutralTimeframes: [],
      missingTimeframes: [],
      staleTimeframes: [],
      conflictingTimeframes: [],
      conflictReasons: [],
      timeframeBreakdown: [],
    },
    overlays: {
      fairValueGaps: [],
      orderBlocks: [],
      liquidityZones: [],
      supportResistance: [],
      structureEvents: [],
      dealingRange: null,
      signalMarkerTime: anchorSec,
      signalMarkerPrice: params.entry,
    },
  };
}

function runTests() {
  console.log('Running GOLD AI PRO Persistent Auth & Active Analysis Restore tests...');
  const baseMs = Date.parse('2026-12-13T18:10:00Z');
  const root = process.cwd();
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf-8');

  // ---------------------------------------------------------------------------
  // 1. Build, stripUndefinedDeep, validate, and Firestore key contract checks
  // ---------------------------------------------------------------------------
  {
    const allActiveMatch = rules.match(
      /function allActiveAnalysisKeys\(\)\s*\{\s*return \[([\s\S]*?)\];/,
    );
    assert.ok(allActiveMatch, 'firestore.rules must define allActiveAnalysisKeys()');
    const ruleAllKeys = Array.from(allActiveMatch![1].matchAll(/'([^']+)'/g)).map((m) => m[1]);

    const mutableActiveMatch = rules.match(
      /function mutableActiveAnalysisKeys\(\)\s*\{\s*return \[([\s\S]*?)\];/,
    );
    assert.ok(mutableActiveMatch, 'firestore.rules must define mutableActiveAnalysisKeys()');
    const ruleMutableKeys = Array.from(mutableActiveMatch![1].matchAll(/'([^']+)'/g)).map(
      (m) => m[1],
    );

    const btcSellSignal = makeSignal({
      id: 'BTCUSD-M5-1797160489618-active1',
      symbol: 'BTCUSD',
      timeframe: 'M5',
      direction: 'SELL',
      analyzedAtUtcMs: baseMs,
      spot: 47890,
      entry: 47872.98,
      sl: 47974.17,
      tp1: 47594.96,
      tp2: 47534.24,
      tp3: 47453.29,
      confidence: 84,
    });
    // Inject an undefined nested field to ensure stripUndefinedDeep removes it cleanly
    (btcSellSignal as unknown as Record<string, unknown>).transientHint = undefined;

    const drawings = createPositionDrawingsFromSignal(btcSellSignal);
    assert.equal(drawings.length, 1);

    const state = buildActiveAnalysisState({
      ownerUid: 'user-btc-1',
      signal: btcSellSignal,
      positionDrawings: drawings,
      overlayConfig: { ...DEFAULT_CHART_TOGGLES, orderBlocks: true, ema200: true },
      updatedAtMs: baseMs + 5000,
    });

    assert.equal(state.docId, ACTIVE_ANALYSIS_DOC_ID);
    assert.equal(state.symbol, 'BTCUSD');
    assert.equal(state.timeframe, 'M5');
    assert.equal(state.direction, 'SELL');
    assert.equal(state.entryPrice, 47872.98);
    assert.equal(state.stopLoss, 47974.17);
    assert.equal(state.tp1, 47594.96);
    assert.equal(state.tp2, 47534.24);
    assert.equal(state.tp3, 47453.29);
    assert.equal(state.positionDrawings.length, 1);
    assert.equal(state.overlayConfig.orderBlocks, true);
    assert.equal(state.overlayConfig.ema200, true);
    assert.ok(!('transientHint' in state.activeSignal), 'undefined fields must be stripped');

    const createPayload = {
      ...serializeActiveAnalysisForCreate(state, 'user-btc-1'),
      createdAt: '__SERVER_TIMESTAMP__',
      updatedAt: '__SERVER_TIMESTAMP__',
    };
    assert.deepEqual(
      Object.keys(createPayload).sort(),
      [...ruleAllKeys].sort(),
      'Create payload keys must match firestore.rules allActiveAnalysisKeys exactly',
    );

    const stateWithTimestamps = {
      ...state,
      createdAt: 'stale',
      updatedAt: 'stale',
    } as unknown as typeof state;
    const updatePayload = {
      ...serializeActiveAnalysisForUpdate(stateWithTimestamps),
      updatedAt: '__SERVER_TIMESTAMP__',
    };
    assert.deepEqual(
      Object.keys(updatePayload).sort(),
      [...ruleMutableKeys].sort(),
      'Update payload keys must match firestore.rules mutableActiveAnalysisKeys exactly',
    );
    assert.ok(!('createdAt' in updatePayload), 'Update payload must never overwrite createdAt');
    assert.ok(!('ownerUid' in updatePayload), 'Update payload must not mutate ownerUid');
    assert.ok(!('docId' in updatePayload), 'Update payload must not mutate docId');

    // Validate blueprint matches activeAnalysis collection
    const blueprint = JSON.parse(
      fs.readFileSync(path.join(root, 'firebase-blueprint.json'), 'utf-8'),
    );
    assert.ok(blueprint.entities?.ActiveAnalysis, 'firebase-blueprint.json must include ActiveAnalysis');
    assert.ok(
      blueprint.firestore?.['/users/{userId}/activeAnalysis/{docId}'],
      'firebase-blueprint.json must include activeAnalysis Firestore path',
    );

    // Validate integrity check accepts valid serialized state and rejects mismatched uid
    const roundTripped = validateActiveAnalysisIntegrity(
      JSON.parse(JSON.stringify(state)),
      'user-btc-1',
    );
    assert.ok(roundTripped);
    assert.equal(roundTripped!.symbol, 'BTCUSD');
    assert.equal(roundTripped!.positionDrawings[0].entry, 47872.98);
    assert.equal(
      validateActiveAnalysisIntegrity(JSON.parse(JSON.stringify(state)), 'different-user'),
      null,
    );
  }

  // ---------------------------------------------------------------------------
  // 2. Reconciliation across reload, cross-device login, offline edit & user switch
  // ---------------------------------------------------------------------------
  {
    const remoteSig = makeSignal({
      id: 'BTCUSD-M5-1797160489618-remote',
      symbol: 'BTCUSD',
      timeframe: 'M5',
      direction: 'WAIT',
      hypotheticalDirection: 'SELL',
      analyzedAtUtcMs: baseMs,
      spot: 47820,
      entry: 47872.98,
      sl: 47974.17,
      tp1: 47594.96,
      tp2: 47534.24,
      tp3: 47453.29,
      confidence: 64,
    });
    const remoteState = buildActiveAnalysisState({
      ownerUid: 'uid-A',
      signal: remoteSig,
      positionDrawings: createPositionDrawingsFromSignal(remoteSig),
      overlayConfig: normalizeOverlayConfig({ ...DEFAULT_CHART_TOGGLES, rsi: true }),
      updatedAtMs: baseMs + 10_000,
    });

    // (a) Cross-device / cleared-cache login (local == null, remote exists)
    const crossDevice = reconcileActiveAnalysisStates({
      local: null,
      remote: remoteState,
      currentUid: 'uid-A',
    });
    assert.equal(crossDevice.chosen?.analysisId, remoteState.analysisId);
    assert.equal(crossDevice.shouldPushLocalToRemote, false);

    // (b) Local drawing edit is newer than remote -> chosen local & pushes to remote
    const editedLocal = {
      ...remoteState,
      positionDrawings: [
        { ...remoteState.positionDrawings[0], stopLoss: 47990, manuallyAdjusted: true },
      ],
      updatedAtMs: baseMs + 60_000,
    };
    const localEditWins = reconcileActiveAnalysisStates({
      local: editedLocal,
      remote: remoteState,
      currentUid: 'uid-A',
    });
    assert.equal(localEditWins.chosen?.positionDrawings[0].stopLoss, 47990);
    assert.equal(localEditWins.shouldPushLocalToRemote, true);

    // (c) Offline analysis created before sign-in (ownerUid == '') adopted on login
    const offlineState = buildActiveAnalysisState({
      ownerUid: '',
      signal: makeSignal({
        id: 'XAUUSD-M15-1797170000000-offline',
        symbol: 'XAUUSD',
        timeframe: 'M15',
        direction: 'BUY',
        analyzedAtUtcMs: baseMs + 120_000,
        spot: 3010,
        entry: 3005,
        sl: 2995,
        tp1: 3020,
        tp2: 3035,
        tp3: 3050,
      }),
      positionDrawings: [],
      updatedAtMs: baseMs + 120_000,
    });
    const adopted = reconcileActiveAnalysisStates({
      local: offlineState,
      remote: remoteState,
      currentUid: 'uid-A',
    });
    assert.equal(adopted.chosen?.ownerUid, 'uid-A');
    assert.equal(adopted.chosen?.symbol, 'XAUUSD');
    assert.equal(adopted.shouldPushLocalToRemote, true);

    // (d) Cross-user isolation: User A local data MUST NOT leak to User B
    const isolated = reconcileActiveAnalysisStates({
      local: editedLocal, // ownerUid: 'uid-A'
      remote: null,
      currentUid: 'uid-B',
    });
    assert.equal(isolated.chosen, null);
    assert.equal(isolated.shouldPushLocalToRemote, false);
  }

  // ---------------------------------------------------------------------------
  // 3. Aged analysis labeling & preserved chart position box after 10m / 1h+
  // ---------------------------------------------------------------------------
  {
    const btcM5Signal = makeSignal({
      id: 'BTCUSD-M5-1797160489618-aged',
      symbol: 'BTCUSD',
      timeframe: 'M5',
      direction: 'SELL',
      analyzedAtUtcMs: baseMs,
      spot: 47872.98,
      entry: 47872.98,
      sl: 47974.17,
      tp1: 47594.96,
      tp2: 47534.24,
      tp3: 47453.29,
      confidence: 80,
    });

    // At +4m: M5 is fresh
    const m5Fresh = computeSignalAgeMeta(btcM5Signal, baseMs + 4 * 60_000);
    assert.equal(m5Fresh.isOldAnalysis, false);
    assert.equal(m5Fresh.ageLabel, '4m ago');

    // At +15m: M5 (>= 10m threshold) is OLD ANALYSIS
    const m5Old = computeSignalAgeMeta(btcM5Signal, baseMs + 15 * 60_000);
    assert.equal(m5Old.isOldAnalysis, true);
    assert.equal(m5Old.ageLabel, '15m ago');

    // At +75m: 1h 15m ago AND chart position drawings remain intact & reconciled!
    const m5OneHour = computeSignalAgeMeta(btcM5Signal, baseMs + 75 * 60_000);
    assert.equal(m5OneHour.isOldAnalysis, true);
    assert.equal(m5OneHour.ageLabel, '1h 15m ago');

    const restoredDrawings = reconcileSavedPositionDrawings(
      createPositionDrawingsFromSignal(btcM5Signal),
      [btcM5Signal],
    );
    assert.equal(restoredDrawings.length, 1);
    assert.equal(restoredDrawings[0].entry, 47872.98);
    assert.equal(restoredDrawings[0].stopLoss, 47974.17);
    assert.equal(restoredDrawings[0].tp3, 47453.29);

    // M15 threshold is 30m: 20m is fresh, 35m is old
    const m15Signal = { ...btcM5Signal, symbol: 'XAUUSD' as MarketSymbol, timeframe: 'M15' as Timeframe };
    assert.equal(computeSignalAgeMeta(m15Signal, baseMs + 20 * 60_000).isOldAnalysis, false);
    assert.equal(computeSignalAgeMeta(m15Signal, baseMs + 35 * 60_000).isOldAnalysis, true);

    // H1 threshold is 60m: 45m is fresh, 65m is old
    const h1Signal = { ...btcM5Signal, timeframe: 'H1' as Timeframe };
    assert.equal(computeSignalAgeMeta(h1Signal, baseMs + 45 * 60_000).isOldAnalysis, false);
    assert.equal(computeSignalAgeMeta(h1Signal, baseMs + 65 * 60_000).isOldAnalysis, true);
  }

  // ---------------------------------------------------------------------------
  // 4. Static invariants for Persistent Auth, Zero Unwanted SignOut, No Duplicate Analyze
  // ---------------------------------------------------------------------------
  {
    const firebaseClientSrc = fs.readFileSync(
      path.join(root, 'src/lib/firebaseClient.ts'),
      'utf-8',
    );
    assert.ok(firebaseClientSrc.includes('indexedDBLocalPersistence'));
    assert.ok(firebaseClientSrc.includes('browserLocalPersistence'));
    assert.ok(firebaseClientSrc.includes('initializeAuth'));
    assert.ok(firebaseClientSrc.includes('refreshCurrentUserTokenSafely'));
    // firebaseSignOut must only appear inside signOutJournal()
    const signOutMatches = firebaseClientSrc.match(/firebaseSignOut\(/g) ?? [];
    assert.equal(signOutMatches.length, 1, 'signOut must only exist inside explicit signOutJournal');

    const journalStoreSrc = fs.readFileSync(
      path.join(root, 'src/lib/useTradingJournalStore.ts'),
      'utf-8',
    );
    assert.ok(journalStoreSrc.includes('onAuthStateChanged'));
    assert.ok(journalStoreSrc.includes('refreshCurrentUserTokenSafely'));
    assert.ok(journalStoreSrc.includes('visibilitychange'));
    assert.ok(journalStoreSrc.includes('pageshow'));
    assert.ok(journalStoreSrc.includes("window.addEventListener('online'"));
    const storeSignOutCalls = journalStoreSrc.match(/signOutJournal\(/g) ?? [];
    assert.equal(
      storeSignOutCalls.length,
      1,
      'useTradingJournalStore must only call signOutJournal inside explicit handleSignOut',
    );

    const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf-8');
    assert.ok(appSrc.includes('createInitialBootState'));
    assert.ok(appSrc.includes('loadActiveAnalysisFromFirestore'));
    assert.ok(appSrc.includes('saveActiveAnalysisToFirestore'));
    assert.ok(appSrc.includes('handleExplicitSignOut'));
    // /api/analysis/analyze and recordAnalysisToJournal should ONLY occur inside handleRunAnalysis
    assert.equal((appSrc.match(/\/api\/analysis\/analyze/g) ?? []).length, 1);
    assert.equal((appSrc.match(/recordAnalysisToJournal\(/g) ?? []).length, 1);

    const marketStoreSrc = fs.readFileSync(
      path.join(root, 'src/lib/useMarketDataStore.ts'),
      'utf-8',
    );
    assert.ok(marketStoreSrc.includes('ensureLiveSocket'));
    assert.ok(marketStoreSrc.includes('pageshow'));
    assert.ok(marketStoreSrc.includes("window.addEventListener('online'"));

    // Verify firestore.rules activeAnalysis owner/email isolation, timestamp & resource guards, and list denial
    assert.ok(rules.includes('match /users/{userId}/activeAnalysis/{docId}'));
    assert.ok(rules.includes("docId == 'current'"));
    assert.ok(rules.includes('allow list: if false'));
    assert.ok(rules.includes('email_verified == true'));
    assert.ok(rules.includes('function isValidServerTimestamp(ts)'));
    assert.ok(rules.includes('resource != null'));

    // Verify activeAnalysisRepository checks doc existence before updateDoc and clears cache on sign-out
    const activeRepoSrc = fs.readFileSync(
      path.join(root, 'src/lib/activeAnalysisRepository.ts'),
      'utf-8',
    );
    assert.ok(activeRepoSrc.includes('knownActiveDocExists'));
    assert.ok(activeRepoSrc.includes('activeSaveChains'));
    assert.ok(activeRepoSrc.includes('clearActiveAnalysisExistsCache'));
    assert.ok(appSrc.includes('clearActiveAnalysisExistsCache()'));

    // Verify stripUndefinedDeep handles nested arrays/objects
    const cleaned = stripUndefinedDeep({ a: 1, b: undefined, c: [1, undefined, { x: undefined, y: 2 }] });
    assert.deepEqual(cleaned, { a: 1, c: [1, { y: 2 }] });
  }

  console.log('ALL PERSISTENT AUTH & ACTIVE ANALYSIS RESTORE TESTS PASSED!');
}

runTests();
