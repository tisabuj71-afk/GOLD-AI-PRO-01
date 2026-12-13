import type { MarketMeta, MarketSymbol, Timeframe } from '../src/shared/types.ts';

export const SUPPORTED_MARKETS: MarketMeta[] = [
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

export const MARKET_BY_SYMBOL = new Map<MarketSymbol, MarketMeta>(
  SUPPORTED_MARKETS.map((m) => [m.symbol, m]),
);

export const SUPPORTED_TIMEFRAMES: Timeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
];

export const TIMEFRAME_TO_TWELVE_DATA: Record<Timeframe, string> = {
  M1: '1min',
  M5: '5min',
  M15: '15min',
  M30: '30min',
  H1: '1h',
  H4: '4h',
  D1: '1day',
};

export function parseMarketSymbol(raw: unknown): MarketSymbol | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase() as MarketSymbol;
  return MARKET_BY_SYMBOL.has(upper) ? upper : null;
}

export function parseTimeframe(raw: unknown): Timeframe | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase() as Timeframe;
  return SUPPORTED_TIMEFRAMES.includes(upper) ? upper : null;
}
