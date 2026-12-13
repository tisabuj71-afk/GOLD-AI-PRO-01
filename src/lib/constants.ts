import type { MarketMeta, MarketSymbol, Timeframe } from '../shared/types';

export const MARKETS_LIST: MarketMeta[] = [
  {
    symbol: 'XAUUSD',
    twelveDataSymbol: 'XAU/USD',
    name: 'Gold Spot / US Dollar',
    category: 'Metals',
    decimals: 2,
    pipSize: 0.1,
    sessionNote: 'London & New York Overlap Peak Liquidity',
  },
  {
    symbol: 'XAGUSD',
    twelveDataSymbol: 'XAG/USD',
    name: 'Silver Spot / US Dollar',
    category: 'Metals',
    decimals: 3,
    pipSize: 0.01,
    sessionNote: 'Precious Metals Institutional Flow',
  },
  {
    symbol: 'EURUSD',
    twelveDataSymbol: 'EUR/USD',
    name: 'Euro / US Dollar',
    category: 'Forex',
    decimals: 5,
    pipSize: 0.0001,
    sessionNote: 'London Open & NY Killzone Active',
  },
  {
    symbol: 'GBPUSD',
    twelveDataSymbol: 'GBP/USD',
    name: 'British Pound / US Dollar',
    category: 'Forex',
    decimals: 5,
    pipSize: 0.0001,
    sessionNote: 'London Session Expansion Pair',
  },
  {
    symbol: 'USDJPY',
    twelveDataSymbol: 'USD/JPY',
    name: 'US Dollar / Japanese Yen',
    category: 'Forex',
    decimals: 3,
    pipSize: 0.01,
    sessionNote: 'Tokyo & New York Yield Sensitive',
  },
  {
    symbol: 'BTCUSD',
    twelveDataSymbol: 'BTC/USD',
    name: 'Bitcoin / US Dollar',
    category: 'Crypto',
    decimals: 2,
    pipSize: 1.0,
    sessionNote: '24/7 Spot & CME Futures Liquidity',
  },
];

export const MARKET_META_MAP: Record<MarketSymbol, MarketMeta> = {
  XAUUSD: MARKETS_LIST[0],
  XAGUSD: MARKETS_LIST[1],
  EURUSD: MARKETS_LIST[2],
  GBPUSD: MARKETS_LIST[3],
  USDJPY: MARKETS_LIST[4],
  BTCUSD: MARKETS_LIST[5],
};

export const TIMEFRAMES: Timeframe[] = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

export type AppView =
  | 'terminal'
  | 'markets'
  | 'signals'
  | 'journal'
  | 'analysis'
  | 'how-it-works';

export interface ChartOverlayToggles {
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

export const DEFAULT_CHART_TOGGLES: ChartOverlayToggles = {
  ema20: true,
  ema50: true,
  ema200: false,
  rsi: true,
  macd: false,
  volume: true,
  positionTool: true,
  signals: true,
  supportResistance: true,
  fairValueGaps: true,
  orderBlocks: true,
  liquidityZones: true,
};
