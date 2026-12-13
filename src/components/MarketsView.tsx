import { useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import type {
  MarketCategory,
  MarketSymbol,
  WatchlistApiResponse,
} from '../shared/types';
import {
  formatFreshnessBadge,
  formatPrice,
  formatSignedChange,
  formatTimestampUtc,
} from '../lib/formatters';
import { LiveUnavailableBanner } from './LiveUnavailableBanner';

interface MarketsViewProps {
  watchlist: WatchlistApiResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onSelectMarket: (symbol: MarketSymbol) => void;
}

const CATEGORIES: ('All' | MarketCategory)[] = ['All', 'Metals', 'Forex', 'Crypto'];

export function MarketsView({
  watchlist,
  loading,
  onRefresh,
  onSelectMarket,
}: MarketsViewProps) {
  const [category, setCategory] = useState<'All' | MarketCategory>('All');

  const items = (watchlist?.items ?? []).filter(
    (item) => category === 'All' || item.meta.category === category,
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F9FAFB]">
            Institutional Markets
          </h1>
          <p className="text-sm text-[#9CA3AF]">
            Synchronized spot metals, forex pairs, and crypto via Twelve Data
            {watchlist?.lastUpdated ? ` · Updated ${formatTimestampUtc(watchlist.lastUpdated)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-[#1A1F2B] bg-[#0A0C10] p-1">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`min-h-[38px] rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  category === cat
                    ? 'bg-[#D4AF37] text-[#060709]'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#1A1F2B] bg-[#0A0C10] px-3.5 py-2 text-xs font-semibold text-[#E5E7EB] transition-colors hover:border-[#D4AF37]/50 hover:text-[#E5C158] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#D4AF37]' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {watchlist && !watchlist.available && (
        <LiveUnavailableBanner error={watchlist.error} onRetry={onRefresh} />
      )}

      {/* Desktop Data Table + Mobile Touch Cards */}
      <div className="overflow-hidden rounded-xl border border-[#1A1F2B] bg-[#0A0C10]">
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#161B24] text-xs font-medium text-[#9CA3AF]">
                <th className="px-5 py-3.5">Instrument</th>
                <th className="px-4 py-3.5">Class</th>
                <th className="px-4 py-3.5 text-right">Last Price</th>
                <th className="px-4 py-3.5 text-right">Change</th>
                <th className="px-4 py-3.5 text-right">High</th>
                <th className="px-4 py-3.5 text-right">Low</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Terminal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#161B24]">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-sm text-[#9CA3AF]">
                    Loading live market quotes...
                  </td>
                </tr>
              ) : (
                items.map(({ meta, available, quote, freshness, errorMessage }) => {
                  const badge = formatFreshnessBadge(freshness);
                  return (
                    <tr
                      key={meta.symbol}
                      onClick={() => onSelectMarket(meta.symbol)}
                      className="cursor-pointer transition-colors hover:bg-[#131722]"
                    >
                      <td className="px-5 py-4">
                        <div className="font-mono font-bold text-[#F9FAFB]">
                          {meta.symbol}
                        </div>
                        <div className="text-xs text-[#9CA3AF]">{meta.name}</div>
                      </td>
                      <td className="px-4 py-4 text-xs text-[#D1D5DB]">
                        {meta.category}
                      </td>
                      <td className="px-4 py-4 text-right font-mono font-semibold tabular-nums">
                        {available && quote ? (
                          <div>
                            <div className="text-[#F9FAFB]">
                              {formatPrice(quote.price, meta.symbol)}
                            </div>
                            <div className="font-sans text-[10px] font-normal text-[#9CA3AF]">
                              {quote.priceType}
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-0.5 text-right">
                            <div className="text-xs text-[#EF4444]">
                              LIVE DATA UNAVAILABLE
                            </div>
                            {errorMessage && (
                              <div
                                title={errorMessage}
                                className="max-w-[220px] truncate font-sans text-[11px] font-normal text-[#9CA3AF]"
                              >
                                {errorMessage}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-4 text-right font-mono text-xs font-semibold tabular-nums">
                        {available && quote && quote.changePercent !== null ? (
                          <span
                            className={
                              quote.changePercent >= 0
                                ? 'text-[#22C55E]'
                                : 'text-[#EF4444]'
                            }
                          >
                            {formatSignedChange(quote.changePercent, 2)}%
                          </span>
                        ) : (
                          <span className="text-[#6B7280]">—</span>
                        )}
                      </td>
                      <td className="px-4 py-4 text-right font-mono text-xs text-[#D1D5DB] tabular-nums">
                        {available && quote ? formatPrice(quote.high, meta.symbol) : '—'}
                      </td>
                      <td className="px-4 py-4 text-right font-mono text-xs text-[#D1D5DB] tabular-nums">
                        {available && quote ? formatPrice(quote.low, meta.symbol) : '—'}
                      </td>
                      <td className="px-4 py-4 font-mono text-[11px] font-semibold">
                        <span className={badge.colorClass}>{freshness}</span>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectMarket(meta.symbol);
                          }}
                          className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/20"
                        >
                          <span>Open Chart</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile List Rows */}
        <div className="divide-y divide-[#171C26] md:hidden">
          {items.map(({ meta, available, quote, freshness, errorMessage }) => {
            const badge = formatFreshnessBadge(freshness);
            return (
              <button
                key={meta.symbol}
                type="button"
                onClick={() => onSelectMarket(meta.symbol)}
                className="flex min-h-[72px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#131722]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-bold text-[#F9FAFB]">
                      {meta.symbol}
                    </span>
                    <span className="text-[11px] text-[#9CA3AF]">
                      · {meta.category}
                    </span>
                    <span className={`font-mono text-[10px] font-semibold ${badge.colorClass}`}>
                      · {freshness}
                    </span>
                  </div>
                  <div className="truncate text-xs text-[#9CA3AF]">{meta.name}</div>
                </div>

                <div className="shrink-0 text-right font-mono tabular-nums">
                  {available && quote ? (
                    <>
                      <div className="text-sm font-bold text-[#F9FAFB]">
                        {formatPrice(quote.price, meta.symbol)}
                      </div>
                      {quote.changePercent !== null && (
                        <div
                          className={`text-xs font-semibold ${
                            quote.changePercent >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {formatSignedChange(quote.changePercent, 2)}%
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="max-w-[165px] text-right">
                      <div className="text-[11px] font-semibold text-[#EF4444]">
                        LIVE DATA UNAVAILABLE
                      </div>
                      {errorMessage && (
                        <div className="truncate font-sans text-[10px] text-[#9CA3AF]">
                          {errorMessage}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
