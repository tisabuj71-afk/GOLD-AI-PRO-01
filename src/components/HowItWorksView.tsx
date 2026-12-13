export function HowItWorksView() {
  const sections = [
    {
      index: '01.',
      title: 'Twelve Data Market Feed & Integrity',
      body: 'GOLD AI PRO streams historical OHLC candlesticks and spot closes exclusively from Twelve Data through a secured server-side proxy. Every timestamp and OHLC bar is validated, and if the TWELVE_DATA_API_KEY secret is absent or rate-limited, the platform halts pricing and displays LIVE DATA UNAVAILABLE.',
    },
    {
      index: '02.',
      title: 'Smart Money Concepts & ICT Engine',
      body: 'Every candlestick series is scanned deterministically for Break of Structure (BOS), Change of Character (CHoCH), unmitigated Bullish and Bearish Order Blocks (OB), 3-candle Fair Value Gaps (FVG), Buy-Side and Sell-Side Liquidity pools (BSL/SSL), and Premium vs. Discount dealing range equilibrium.',
    },
    {
      index: '03.',
      title: 'Multi-Timeframe & Oscillator Confluence',
      body: 'Before generating a BUY, SELL, or WAIT decision, the server-side AI engine evaluates higher-timeframe directional bias alongside EMA 20/50/200 trend alignment, Wilder RSI (14), MACD (12, 26, 9), and ATR (14) volatility boundaries using a transparent 7-factor scoring rubric.',
    },
    {
      index: '04.',
      title: 'Position Tools, Hypothetical Setups & Backtesting',
      body: 'Every analysis plots an automatic Long, Short, or Hypothetical Position Box with Entry Zone, Stop Loss invalidation, TP1–TP3 targets, and Risk/Reward. When higher timeframes conflict, WAIT signals display non-confirmed hypothetical levels and clear BUY/SELL confirmation triggers.',
    },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-8 py-2">
      <header className="space-y-2 border-b border-[#161B24] pb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight text-[#F9FAFB] sm:text-3xl">
          How GOLD AI PRO Works
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-[#9CA3AF]">
          Institutional market analysis combining real Twelve Data feeds, TradingView Lightweight Charts, quantitative indicators, and Smart Money Concepts.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {sections.map((sec) => (
          <section
            key={sec.index}
            className="space-y-2.5 rounded-xl border border-[#1A1F2B] bg-[#0A0C10] p-5"
          >
            <h2 className="font-display text-base font-bold text-[#F9FAFB]">
              <span className="mr-2 font-mono text-[#D4AF37]">{sec.index}</span>
              {sec.title}
            </h2>
            <p className="text-sm leading-relaxed text-[#9CA3AF]">{sec.body}</p>
          </section>
        ))}
      </div>

      <section className="space-y-2 rounded-xl border border-[#D4AF37]/30 bg-[#0A0C10] p-5">
        <h2 className="font-display text-sm font-bold text-[#E5C158]">
          Analysis &amp; Decision-Support Platform Notice
        </h2>
        <p className="text-xs leading-relaxed text-[#D1D5DB]">
          GOLD AI PRO is strictly an institutional market analysis and signal intelligence platform. It does not connect to any brokerage account (including Exness or third-party execution venues) and never executes automated trades. All setups are informational decision-support outputs grounded on real market data.
        </p>
      </section>
    </div>
  );
}
