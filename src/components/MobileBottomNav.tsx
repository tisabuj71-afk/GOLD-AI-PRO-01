import {
  Activity,
  BookMarked,
  BookOpen,
  CandlestickChart,
  Globe2,
  Radar,
} from 'lucide-react';
import type { AppView } from '../lib/constants';

interface MobileBottomNavProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
}

const MOBILE_TABS: {
  id: AppView;
  label: string;
  Icon: typeof CandlestickChart;
}[] = [
  { id: 'terminal', label: 'Terminal', Icon: CandlestickChart },
  { id: 'markets', label: 'Markets', Icon: Globe2 },
  { id: 'signals', label: 'Signals', Icon: Radar },
  { id: 'journal', label: 'Journal', Icon: BookMarked },
  { id: 'analysis', label: 'Analysis', Icon: Activity },
  { id: 'how-it-works', label: 'Guide', Icon: BookOpen },
];

export function MobileBottomNav({ activeView, onSelectView }: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Mobile Navigation"
      className="fixed right-0 bottom-0 left-0 z-40 border-t border-[#D4AF37]/30 bg-[#060709]/95 backdrop-blur-md md:hidden"
    >
      <div className="grid h-14 grid-cols-6 items-center pb-[env(safe-area-inset-bottom)]">
        {MOBILE_TABS.map(({ id, label, Icon }) => {
          const active = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectView(id)}
              className={`relative flex min-h-[44px] flex-col items-center justify-center gap-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-[#D4AF37] ${
                active ? 'text-[#E5C158]' : 'text-[#9CA3AF]'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 right-4 left-4 h-[2px] bg-[#D4AF37]"
                />
              )}
              <Icon className="h-[19px] w-[19px]" />
              <span className="text-[10px] font-medium tracking-tight whitespace-nowrap">
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
