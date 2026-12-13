import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Globe, RotateCcw, Search } from 'lucide-react';
import {
  DEFAULT_TIMEZONE,
  getAllSupportedTimezones,
  getTimezoneDisplayMeta,
  getTimezoneOffsetLabel,
} from '../lib/timezones';

interface TimezoneSelectorProps {
  timezone: string;
  onSelectTimezone: (tz: string) => void;
}

export function TimezoneSelector({
  timezone,
  onSelectTimezone,
}: TimezoneSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const allTimezones = useMemo(() => getAllSupportedTimezones(), []);

  const filteredTimezones = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allTimezones.slice(0, 60);
    return allTimezones
      .filter(
        (tz) =>
          tz.id.toLowerCase().includes(q) ||
          tz.label.toLowerCase().includes(q) ||
          tz.city.toLowerCase().includes(q) ||
          tz.region.toLowerCase().includes(q),
      )
      .slice(0, 80);
  }, [allTimezones, query]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => searchInputRef.current?.focus(), 30);
    } else {
      setQuery('');
    }
  }, [open]);

  const currentMeta = getTimezoneDisplayMeta(timezone);
  const currentOffset = getTimezoneOffsetLabel(timezone);
  const isDefault = timezone === DEFAULT_TIMEZONE;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Select chart display timezone"
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#1A1F2B] bg-[#060709] px-2.5 py-1.5 text-xs font-medium text-[#D1D5DB] transition-colors hover:border-[#D4AF37]/60 hover:text-[#E5C158] focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
      >
        <Globe className="h-3.5 w-3.5 text-[#D4AF37]" />
        <span className="max-w-[110px] truncate font-mono text-[11px]">
          {currentMeta.shortLabel}
        </span>
        <span className="font-mono text-[10px] text-[#9CA3AF]">
          {currentOffset}
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-[#6B7280]" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Chart timezone selector"
          className="fixed left-4 right-4 top-auto z-50 mt-2 rounded-xl border border-[#1E2430] bg-[#0A0C10] p-2.5 shadow-2xl sm:absolute sm:left-auto sm:right-0 sm:w-[340px]"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-[#161B24] pb-2">
            <div>
              <div className="text-[11px] font-semibold text-[#F3F4F6]">
                Chart Display Timezone
              </div>
              <div className="font-mono text-[10px] text-[#9CA3AF]">
                {timezone} ({currentOffset})
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                onSelectTimezone(DEFAULT_TIMEZONE);
                setOpen(false);
              }}
              disabled={isDefault}
              className="inline-flex items-center gap-1 rounded-md border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-1 text-[10px] font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/20 disabled:cursor-default disabled:opacity-50"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>Saudi Arabia</span>
            </button>
          </div>

          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search city, country, or IANA zone..."
              className="w-full rounded-lg border border-[#1E2430] bg-[#07080A] py-1.5 pr-3 pl-8 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#D4AF37] focus:outline-none"
            />
          </div>

          <div
            role="listbox"
            className="max-h-[250px] space-y-0.5 overflow-y-auto pr-1"
          >
            {filteredTimezones.length === 0 ? (
              <div className="py-4 text-center text-xs text-[#6B7280]">
                No matching IANA timezone found.
              </div>
            ) : (
              filteredTimezones.map((tz) => {
                const selected = tz.id === timezone;
                const offset = getTimezoneOffsetLabel(tz.id);
                return (
                  <button
                    key={tz.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelectTimezone(tz.id);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                      selected
                        ? 'bg-[#D4AF37]/15 text-[#E5C158]'
                        : 'text-[#D1D5DB] hover:bg-[#141923]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{tz.label}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-[#9CA3AF]">
                      <span>{offset}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-[#D4AF37]" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
