export type MarketSymbol =
  | 'XAUUSD'
  | 'XAGUSD'
  | 'EURUSD'
  | 'GBPUSD'
  | 'USDJPY'
  | 'BTCUSD';

export type Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export type MarketCategory = 'Metals' | 'Forex' | 'Crypto';

export type FreshnessStatus = 'LIVE' | 'DELAYED' | 'STALE' | 'UNAVAILABLE';

export type StreamStatus =
  | 'LIVE_STREAMING'
  | 'RECONNECTING'
  | 'DELAYED'
  | 'STALE'
  | 'REST_ONLY'
  | 'UNAVAILABLE';

export interface MarketMeta {
  symbol: MarketSymbol;
  twelveDataSymbol: string;
  name: string;
  category: MarketCategory;
  decimals: number;
  pipSize: number;
  sessionNote: string;
}

export interface Candle {
  time: number; // Unix timestamp in seconds (UTC)
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface MarketQuote {
  symbol: MarketSymbol;
  name: string;
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  timestamp: number;
  isMarketOpen: boolean | null;
  source: 'twelvedata';
  priceType: 'Composite Spot Close' | 'Composite Spot Quote';
}

export interface MarketUnavailableError {
  available: false;
  code:
    | 'MISSING_API_KEY'
    | 'RATE_LIMIT'
    | 'INVALID_KEY'
    | 'UPSTREAM_ERROR'
    | 'NO_DATA'
    | 'PLAN_LIMIT';
  message: string;
  statusLabel: 'LIVE DATA UNAVAILABLE';
  retryAfterSeconds?: number;
}

export interface DataIntegrityReport {
  rejectedCandles: number;
  duplicateTimestamps: number;
  outOfOrderSourceRows: number;
  historicalCorrections: number;
  intervalMismatchCount: number;
  continuityGaps: number;
  warnings: string[];
}

export interface DataDiagnostics {
  provider: 'Twelve Data';
  providerSymbol: string;
  priceConvention: string;
  priceSourcePolicy: string;
  providerTimestamp: number | null;
  lastCompletedBarTimestamp: number | null;
  barState: 'FORMING' | 'COMPLETED' | 'UNAVAILABLE';
  candleIntervalSeconds: number;
  receivedAt: number;
  freshness: FreshnessStatus;
  freshnessDetail: string;
  fromCache: boolean;
  candleCount: number;
  rejectedCandles: number;
  historicalCorrections: number;
  rateLimitedUntil: number | null;
  sessionNote: string;
  streamStatus?: StreamStatus;
  streamSupported?: boolean;
  streamMessage?: string;
  lastTickAt?: number | null;
  tickCount?: number;
  integrity?: DataIntegrityReport;
}

export interface CandlesApiResponse {
  available: boolean;
  symbol: MarketSymbol;
  timeframe: Timeframe;
  meta: MarketMeta;
  candles: Candle[];
  hasVolume: boolean;
  quote: MarketQuote | null;
  indicators: IndicatorBundle | null;
  smcPreview: SmcOverlayBundle | null;
  lastUpdated: number;
  diagnostics: DataDiagnostics;
  error?: MarketUnavailableError;
}

export interface WatchlistItem {
  meta: MarketMeta;
  available: boolean;
  quote: MarketQuote | null;
  freshness: FreshnessStatus;
  receivedAt: number;
  errorMessage?: string;
}

export interface WatchlistApiResponse {
  available: boolean;
  items: WatchlistItem[];
  lastUpdated: number;
  error?: MarketUnavailableError;
}

export interface IndicatorPoint {
  time: number;
  value: number;
}

export interface MacdPoint {
  time: number;
  macd: number;
  signal: number;
  histogram: number;
}

export interface IndicatorBundle {
  ema20: IndicatorPoint[];
  ema50: IndicatorPoint[];
  ema200: IndicatorPoint[];
  rsi14: IndicatorPoint[];
  macd: MacdPoint[];
  atr14: number | null;
  latestEma20: number | null;
  latestEma50: number | null;
  latestEma200: number | null;
  latestRsi: number | null;
  latestMacd: MacdPoint | null;
  unavailableNotes?: string[];
}

export type SmcZoneType =
  | 'FVG_BULL'
  | 'FVG_BEAR'
  | 'OB_BULL'
  | 'OB_BEAR'
  | 'LIQ_BSL'
  | 'LIQ_SSL';

export interface SmcZone {
  id: string;
  type: SmcZoneType;
  label: string;
  top: number;
  bottom: number;
  startTime: number;
  endTime?: number;
  mitigated: boolean;
}

export interface StructureLevel {
  id: string;
  type: 'SUPPORT' | 'RESISTANCE' | 'BOS' | 'CHOCH';
  price: number;
  label: string;
  time?: number;
}

export interface SmcOverlayBundle {
  fairValueGaps: SmcZone[];
  orderBlocks: SmcZone[];
  liquidityZones: SmcZone[];
  supportResistance: StructureLevel[];
  structureEvents: StructureLevel[];
  dealingRange: {
    high: number;
    low: number;
    equilibrium: number;
    zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  } | null;
}

export type MtfHierarchyRole = 'HTF' | 'ITF' | 'LTF';

export type MtfLiquiditySweep = 'BSL_SWEPT' | 'SSL_SWEPT' | 'BOTH' | 'NONE';

export type MtfVolatilityState = 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME' | 'UNKNOWN';

export interface MultiTimeframeBias {
  timeframe: Timeframe;
  role?: MtfHierarchyRole;
  roleLabel?: string;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  emaAlignment: string;
  rsi: number | null;
  structure: string;
  available?: boolean;
  freshness?: FreshnessStatus;
  barState?: 'FORMING' | 'COMPLETED' | 'UNAVAILABLE';
  latestBarTime?: number | null;
  lastCompletedBarTime?: number | null;
  bosStatus?: 'BULLISH_BOS' | 'BEARISH_BOS' | 'NONE';
  chochStatus?: 'BULLISH_CHOCH' | 'BEARISH_CHOCH' | 'NONE';
  dealingRangeZone?: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' | null;
  liquiditySweep?: MtfLiquiditySweep;
  atr?: number | null;
  volatilityState?: MtfVolatilityState;
  buyQuality?: number;
  sellQuality?: number;
}

export interface MtfTimeframeAnalysis {
  timeframe: Timeframe;
  role: MtfHierarchyRole;
  roleLabel: string;
  weight: number;
  available: boolean;
  unavailableReason?: string;
  freshness: FreshnessStatus;
  candleCount: number;
  latestBarTime: number | null;
  lastCompletedBarTime: number | null;
  barState: 'FORMING' | 'COMPLETED' | 'UNAVAILABLE';
  latestClose: number | null;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  completedTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  formingVsCompletedAligned: boolean;
  formingVsCompletedNote: string;
  swingSequence: 'HH_HL' | 'LH_LL' | 'BREAKOUT' | 'BREAKDOWN' | 'MIXED';
  structureLabel: string;
  bosStatus: 'BULLISH_BOS' | 'BEARISH_BOS' | 'NONE';
  bosLabel: string | null;
  chochStatus: 'BULLISH_CHOCH' | 'BEARISH_CHOCH' | 'NONE';
  chochLabel: string | null;
  dealingRange: {
    high: number;
    low: number;
    equilibrium: number;
    zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  } | null;
  orderBlocks: {
    bullish: number;
    bearish: number;
    summary: string;
  };
  fairValueGaps: {
    bullish: number;
    bearish: number;
    summary: string;
  };
  liquiditySweep: MtfLiquiditySweep;
  liquiditySummary: string;
  emaAlignment: string;
  emaBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  rsi: number | null;
  macd: {
    macd: number;
    signal: number;
    histogram: number;
    bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  } | null;
  atr: number | null;
  volatilityState: MtfVolatilityState;
  buyQuality: number;
  sellQuality: number;
}

export interface MtfConflictItem {
  timeframe: Timeframe;
  role: MtfHierarchyRole;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  conflictsWith: string;
  reason: string;
}

export interface MtfSynthesisReport {
  symbol: MarketSymbol;
  analyzedTimeframe: Timeframe;
  snapshotTimestamp: number;
  analyzedPrice: number;
  overallDirectionalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFLICTED';
  higherTimeframeBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED';
  intermediateBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  lowerTimeframeDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED';
  alignmentScore: number; // 0-100
  buyQuality: number; // 0-100
  sellQuality: number; // 0-100
  conflictSeverity: 'NONE' | 'MINOR' | 'MODERATE' | 'SEVERE';
  supportingTimeframes: Timeframe[];
  opposingTimeframes: Timeframe[];
  neutralTimeframes: Timeframe[];
  missingTimeframes: Timeframe[];
  staleTimeframes: Timeframe[];
  conflictingTimeframes: MtfConflictItem[];
  conflictReasons: string[];
  timeframeBreakdown: MtfTimeframeAnalysis[];
}

export type SignalDirection = 'BUY' | 'SELL' | 'WAIT';

export interface ConfidenceFactor {
  factor: string;
  score: number;
  maxScore: number;
  detail: string;
}

export type SignalOutcomeStatus =
  | 'PENDING'
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'SL_HIT'
  | 'HYPOTHETICAL';

export interface GateCheckResult {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface SignalDiagnostics {
  buyScore: number;
  sellScore: number;
  leadingDirection: 'BUY' | 'SELL' | 'TIE';
  leadingRawScore: number;
  setupQuality: number;
  setupQualityCapped: boolean;
  confirmationThreshold: number;
  mtfAlignmentScore: number;
  mtfOverallBias: MtfSynthesisReport['overallDirectionalBias'];
  higherTimeframeBias: MtfSynthesisReport['higherTimeframeBias'];
  lowerTimeframeDirection: MtfSynthesisReport['lowerTimeframeDirection'];
  dataFreshness: FreshnessStatus;
  missingTimeframes: Timeframe[];
  staleTimeframes: Timeframe[];
  conditionsPassed: GateCheckResult[];
  conditionsFailed: GateCheckResult[];
  exactWaitReason: string | null;
}

export interface DirectionalScenario {
  direction: 'BUY' | 'SELL';
  score: number;
  confirmed: boolean;
  supportingFactors: string[];
  rejectingFactors: string[];
  triggerCondition: string;
  supportingStructure: string;
  htfConfirmation: string;
  entryZone: {
    low: number;
    high: number;
    optimal: number;
  };
  entryDistancePts: number;
  entryDistancePct: number;
  entryDistanceAtr: number;
  entryDistanceNote?: string;
  stopLoss: number;
  takeProfits: {
    tp1: number;
    tp2: number;
    tp3: number;
  };
  riskRewardTp1: string;
  riskRewardTp2: string;
  riskRewardTp3: string;
  rrNumeric: number;
  invalidationLevel: number;
  invalidationReason: string;
  anchorLabel: string;
  confidenceBreakdown: ConfidenceFactor[];
  gateChecks?: GateCheckResult[];
}

export interface AnchoredCandleSnapshot {
  time: number; // Unix seconds UTC of exact analyzed candle
  open: number;
  high: number;
  low: number;
  close: number;
  timeframe: Timeframe;
  barState: 'FORMING' | 'COMPLETED';
}

export interface ChartPositionDrawing {
  id: string;
  analysisId: string;
  symbol: MarketSymbol;
  originTimeframe: Timeframe;
  anchorTime: number; // Exact UTC seconds of analyzed candle
  boxOffsetBars?: number; // Optional bar offset from anchorTime (used to separate BUY/SELL WAIT hypotheticals)
  durationBars: number; // Width in originTimeframe bars
  durationSeconds: number; // Exact time span in seconds
  endTime: number; // anchorTime + durationSeconds
  direction: 'BUY' | 'SELL';
  isHypothetical: boolean;
  signalLabel: string; // 'BUY / LONG' | 'SELL / SHORT' | 'BUY HYPOTHETICAL — NOT ACTIVE' | 'SELL HYPOTHETICAL — NOT ACTIVE'
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskRewardTp1: string;
  riskRewardTp2: string;
  riskRewardTp3: string;
  anchoredCandleOhlc: AnchoredCandleSnapshot;
  analyzedPrice: number;
  snapshotTimestamp: number;
  createdAt: number;
  manuallyAdjusted?: boolean;
  originalLevels?: {
    entry: number;
    stopLoss: number;
    tp1: number;
    tp2: number;
    tp3: number;
    durationSeconds: number;
  };
}

export type AnalysisLifecycleStatus = 'ACTIVE' | 'SUPERSEDED' | 'HISTORICAL';

export interface TimeframeConfirmationDetail {
  timeframe: Timeframe;
  role: MtfHierarchyRole;
  available: boolean;
  freshness: FreshnessStatus;
  barState: 'FORMING' | 'COMPLETED' | 'UNAVAILABLE';
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  status: 'ALIGNED' | 'CONFLICT' | 'NEUTRAL' | 'STALE' | 'UNAVAILABLE';
  summary: string;
}

export interface AnalysisConfirmationDetails {
  h4: TimeframeConfirmationDetail;
  h1: TimeframeConfirmationDetail;
  m15: TimeframeConfirmationDetail;
  m5: TimeframeConfirmationDetail;
  m1: TimeframeConfirmationDetail;
}

export interface AiSignalResult {
  id: string;
  snapshotId?: string;
  requestId?: string;
  lifecycleStatus?: AnalysisLifecycleStatus;
  dataProvider?: string;
  symbol: MarketSymbol;
  timeframe: Timeframe;
  generatedAt: number;
  providerTimestamp: number | null;
  dataStatus: FreshnessStatus;
  currentPrice: number;
  signal: SignalDirection;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  isHypothetical: boolean;
  hypotheticalDirection: 'BUY' | 'SELL' | null;
  setupAvailable: boolean;
  entryZone: {
    low: number;
    high: number;
    optimal: number;
  };
  stopLoss: number;
  takeProfits: {
    tp1: number;
    tp2: number;
    tp3: number;
  };
  riskReward: string;
  riskRewardTp1?: string;
  riskRewardTp2?: string;
  riskRewardTp3?: string;
  invalidationLevel: number | null;
  invalidationReason: string;
  confidence: number;
  confidenceBreakdown: ConfidenceFactor[];
  buyScore?: number;
  sellScore?: number;
  buyScenario?: DirectionalScenario;
  sellScenario?: DirectionalScenario;
  conflictExplanation?: string;
  marketStructure: string;
  liquidityNote: string;
  priceActionNote: string;
  explanation: string;
  waitReasons?: string[];
  buyTriggerCondition?: string;
  sellTriggerCondition?: string;
  multiTimeframe: MultiTimeframeBias[];
  mtfReport?: MtfSynthesisReport;
  confirmationDetails?: AnalysisConfirmationDetails;
  diagnostics?: SignalDiagnostics;
  snapshotTimestamp?: number;
  analyzedPrice?: number;
  anchoredCandle?: AnchoredCandleSnapshot;
  overlays: SmcOverlayBundle & {
    signalMarkerTime: number;
    signalMarkerPrice: number;
  };
  outcome?: SignalOutcomeStatus;
  evaluatedAt?: number;
}

export interface AnalyzeApiResponse {
  ok: boolean;
  analysis?: AiSignalResult;
  error?: {
    code: string;
    message: string;
  };
}

export interface ProviderStatusResponse {
  twelveDataConfigured: boolean;
  geminiConfigured: boolean;
  provider: 'Twelve Data';
  supportedMarkets: MarketMeta[];
  supportedTimeframes: Timeframe[];
}

export interface BacktestBreakdownRow {
  label: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgRiskReward: number;
}

export interface BacktestTradeRecord {
  time: number;
  direction: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  outcome: 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT' | 'OPEN';
  achievedR: number;
}

export interface BacktestSummary {
  mode: 'HISTORICAL_BACKTEST';
  symbol: MarketSymbol;
  timeframe: Timeframe;
  lookbackBars: number;
  fromTime: number | null;
  toTime: number | null;
  totalSignalsTested: number;
  resolvedSignals: number;
  winRate: number;
  tp1HitRate: number;
  tp2HitRate: number;
  tp3HitRate: number;
  slHitRate: number;
  avgRiskReward: number;
  byTimeframe: BacktestBreakdownRow[];
  bySymbol: BacktestBreakdownRow[];
  recentTrades: BacktestTradeRecord[];
  methodologyNote: string;
}

export interface BacktestApiResponse {
  ok: boolean;
  backtest?: BacktestSummary;
  error?: {
    code: string;
    message: string;
  };
}

export interface StreamSymbolStatus {
  symbol: MarketSymbol;
  twelveDataSymbol: string;
  eligible: boolean | null; // null = pending probe
  receivingTicks: boolean;
  status: StreamStatus;
  message: string;
  lastPrice: number | null;
  lastTickTimestamp: number | null;
  lastReceivedAt: number | null;
  tickCount: number;
}

export interface StreamStatusResponse {
  configured: boolean;
  upstreamState: StreamStatus;
  lastHeartbeatAt: number | null;
  reconnectAttempts: number;
  upstreamError: string | null;
  symbols: StreamSymbolStatus[];
}

export type MarketWsServerMessage =
  | {
      type: 'stream_status';
      payload: StreamStatusResponse;
    }
  | {
      type: 'tick';
      payload: {
        symbol: MarketSymbol;
        price: number;
        tickTimestampSec: number;
        receivedAt: number;
        tickCount: number;
      };
    };

export type JournalLevelStatus =
  | 'PENDING'
  | 'HIT'
  | 'NOT_REACHED'
  | 'INVALIDATED'
  | 'UNKNOWN';

export type JournalCurrentStatus =
  | 'PENDING_ENTRY'
  | 'ACTIVE_MONITORING'
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'SL_HIT'
  | 'TP1_THEN_SL'
  | 'TP2_THEN_SL'
  | 'INVALIDATED'
  | 'AMBIGUOUS'
  | 'HYPOTHETICAL_WAIT'
  | 'NO_LEVELS';

export type JournalOriginalStatus =
  | 'BUY_CONFIRMED'
  | 'SELL_CONFIRMED'
  | 'WAIT_HYPOTHETICAL'
  | 'WAIT_NO_SETUP';

export type JournalEventType =
  | 'ANALYSIS_CREATED'
  | 'ENTRY_TRIGGERED'
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'SL_HIT'
  | 'LEVELS_INVALIDATED'
  | 'AMBIGUOUS_CANDLE';

export interface JournalEvent {
  id: string;
  type: JournalEventType;
  timestampUtcMs: number;
  price: number | null;
  source: 'ANALYSIS' | 'WS_TICK' | 'OHLC_CANDLE';
  detail: string;
}

export interface JournalRecord {
  analysisId: string;
  ownerUid: string;
  symbol: MarketSymbol;
  direction: SignalDirection;
  isHypothetical: boolean;
  hypotheticalDirection: 'BUY' | 'SELL' | null;
  timeframe: Timeframe;
  analyzedAtUtcMs: number;
  analyzedAtIsoUtc: string;
  timezone: string;
  riyadhDate: string;
  riyadhTime: string;
  marketPriceAtAnalysis: number;
  entryPrice: number | null;
  entryZoneLow: number | null;
  entryZoneHigh: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  riskReward: string;
  riskRewardTp1: string | null;
  riskRewardTp2: string | null;
  riskRewardTp3: string | null;
  setupQuality: number;
  buyScore: number | null;
  sellScore: number | null;
  reasons: string[];
  explanation: string;
  marketStructure: string;
  dataProvider: string;
  snapshotId: string;
  originalStatus: JournalOriginalStatus;
  anchoredCandleTimeSec: number | null;
  entryStatus: JournalLevelStatus;
  entryTriggeredAtMs: number | null;
  entryTriggerPrice: number | null;
  slStatus: JournalLevelStatus;
  slHitAtMs: number | null;
  slHitPrice: number | null;
  tp1Status: JournalLevelStatus;
  tp1HitAtMs: number | null;
  tp1HitPrice: number | null;
  tp2Status: JournalLevelStatus;
  tp2HitAtMs: number | null;
  tp2HitPrice: number | null;
  tp3Status: JournalLevelStatus;
  tp3HitAtMs: number | null;
  tp3HitPrice: number | null;
  currentStatus: JournalCurrentStatus;
  ambiguousReason: string | null;
  completed: boolean;
  events: JournalEvent[];
  lastMonitoredAtMs: number;
  lastEvaluatedCandleTimeSec: number | null;
  lastEvaluatedTickTimeSec: number | null;
}

export interface JournalStatsSummary {
  totalAnalyses: number;
  totalBuySignals: number;
  totalSellSignals: number;
  totalWaitAnalyses: number;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  slHits: number;
  pendingEntries: number;
  completedSetups: number;
  resolvedTrades: number;
  wins: number;
  cleanWins: number;
  partialTpThenSlCount: number;
  ambiguousCount: number;
  winRate: number | null;
  winRateMethodology: string;
}

export interface JournalSymbolStats {
  symbol: string;
  totalAnalyses: number;
  buyCount: number;
  sellCount: number;
  waitCount: number;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  slHits: number;
  pendingCount: number;
  completedCount: number;
  winRate: number | null;
}

export interface JournalFilters {
  startDate: string;
  endDate: string;
  symbol: string;
  direction: 'ALL' | SignalDirection;
  timeframe: 'ALL' | Timeframe;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  slHit: boolean;
  pending: boolean;
  completed: boolean;
  hypothetical: boolean;
}

export interface JournalReconcileApiResponse {
  ok: boolean;
  records?: JournalRecord[];
  updatedIds?: string[];
  evaluatedSymbols?: string[];
  staleOrUnavailableSymbols?: string[];
  error?: {
    code: string;
    message: string;
  };
}

export interface ActiveAnalysisOverlayConfig {
  ema20: boolean;
  ema50: boolean;
  ema200: boolean;
  rsi: boolean;
  macd: boolean;
  volume: boolean;
  positionTool: boolean;
  signals: boolean;
  supportResistance: boolean;
  fairValueGaps: boolean;
  orderBlocks: boolean;
  liquidityZones: boolean;
}

export interface ActiveAnalysisState {
  docId: 'current';
  ownerUid: string;
  analysisId: string;
  symbol: MarketSymbol;
  timeframe: Timeframe;
  direction: SignalDirection;
  isHypothetical: boolean;
  hypotheticalDirection: 'BUY' | 'SELL' | null;
  setupAvailable: boolean;
  setupQuality: number;
  buyScore: number | null;
  sellScore: number | null;
  analyzedAtUtcMs: number;
  analyzedAtIsoUtc: string;
  riyadhDate: string;
  riyadhTime: string;
  marketPriceAtAnalysis: number;
  entryPrice: number | null;
  entryZoneLow: number | null;
  entryZoneHigh: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  riskReward: string;
  reasons: string[];
  mtfAlignmentSummary: string;
  dataProvider: string;
  snapshotId: string;
  anchoredCandleTimeSec: number | null;
  positionAnchorPrice: number | null;
  activeSignal: AiSignalResult;
  positionDrawings: ChartPositionDrawing[];
  overlayConfig: ActiveAnalysisOverlayConfig;
  updatedAtMs: number;
}


