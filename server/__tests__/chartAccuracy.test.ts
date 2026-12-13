import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Candle, Timeframe } from '../../src/shared/types.ts';
import {
  mergeTickIntoCandles,
  parseTwelveDataUtc,
  validateAndNormalizeOhlcRows,
} from '../twelveData.ts';
import {
  DEFAULT_TIMEZONE,
  PRESET_TIMEZONES,
  computeCandleCountdown,
  formatChartTickMark,
  formatCountdownDuration,
  formatCrosshairTime,
  formatDateTimeInTimezone,
  formatTimeInTimezone,
  getAllSupportedTimezones,
  getTimezoneOffsetLabel,
  getTimeframeStepSeconds,
  loadSavedTimezone,
} from '../../src/lib/timezones.ts';
import { formatStreamBadge } from '../../src/lib/formatters.ts';
import { mapCandleToSeriesPoint } from '../../src/components/TradingChart.tsx';

function runSuite() {
  console.log('Running GOLD AI PRO Master Chart Accuracy & Live Time tests...');

  // ---------------------------------------------------------------------------
  // 1. Consecutive candles with valid Open/Close continuity
  // ---------------------------------------------------------------------------
  {
    const baseSec = 1_760_000_400; // aligned to 900s (15m)
    const rows = [
      {
        datetime: new Date((baseSec + 1800) * 1000).toISOString().slice(0, 19).replace('T', ' '),
        open: '3705.25',
        high: '3708.90',
        low: '3704.10',
        close: '3707.80',
      },
      {
        datetime: new Date((baseSec + 900) * 1000).toISOString().slice(0, 19).replace('T', ' '),
        open: '3702.00',
        high: '3706.00',
        low: '3701.50',
        close: '3705.25',
      },
      {
        datetime: new Date(baseSec * 1000).toISOString().slice(0, 19).replace('T', ' '),
        open: '3700.00',
        high: '3703.20',
        low: '3699.40',
        close: '3702.00',
      },
    ];

    const res = validateAndNormalizeOhlcRows(rows, 'M15', 2);
    assert.equal(res.candles.length, 3);
    assert.equal(res.integrity.rejectedCandles, 0);
    assert.equal(res.integrity.continuityGaps, 0);
    assert.equal(res.integrity.outOfOrderSourceRows, 0);
    assert.ok(res.candles[0].time < res.candles[1].time && res.candles[1].time < res.candles[2].time);
    assert.equal(res.candles[1].open, res.candles[0].close);
    assert.equal(res.candles[2].open, res.candles[1].close);
  }

  // ---------------------------------------------------------------------------
  // 2. Legitimate session/weekend gaps preserved without artificial rewriting
  // ---------------------------------------------------------------------------
  {
    const friCloseSec = parseTwelveDataUtc('2026-03-06 21:45:00')!;
    const sunOpenSec = parseTwelveDataUtc('2026-03-08 23:00:00')!;
    const rows = [
      {
        datetime: '2026-03-08 23:00:00',
        open: '3742.50',
        high: '3746.00',
        low: '3740.00',
        close: '3744.20',
      },
      {
        datetime: '2026-03-06 21:45:00',
        open: '3718.00',
        high: '3721.00',
        low: '3717.20',
        close: '3720.10',
      },
    ];
    const res = validateAndNormalizeOhlcRows(rows, 'M15', 2);
    assert.equal(res.candles.length, 2);
    assert.equal(res.candles[0].time, friCloseSec);
    assert.equal(res.candles[1].time, sunOpenSec);
    // Genuine gap preserved untouched (no forced close-to-open adjustment)
    assert.equal(res.candles[0].close, 3720.10);
    assert.equal(res.candles[1].open, 3742.50);
    assert.equal(res.integrity.continuityGaps, 1);
  }

  // ---------------------------------------------------------------------------
  // 3. Malformed rejection, duplicate deduplication & out-of-order detection
  // ---------------------------------------------------------------------------
  {
    const rows = [
      // Malformed: high < max(open, close)
      { datetime: '2026-03-09 10:00:00', open: '3700.00', high: '3699.00', low: '3695.00', close: '3698.00' },
      // Malformed: low > min(open, close)
      { datetime: '2026-03-09 10:15:00', open: '3700.00', high: '3705.00', low: '3701.00', close: '3702.00' },
      // Valid bar 10:30
      { datetime: '2026-03-09 10:30:00', open: '3702.00', high: '3706.00', low: '3701.50', close: '3704.00' },
      // Duplicate bar 10:30
      { datetime: '2026-03-09 10:30:00', open: '3702.00', high: '3706.50', low: '3701.00', close: '3704.50' },
      // Valid bar 10:00 (out-of-order after 10:30->10:30, then 10:45 reverses direction)
      { datetime: '2026-03-09 10:00:00', open: '3699.00', high: '3701.00', low: '3698.50', close: '3700.50' },
      { datetime: '2026-03-09 10:45:00', open: '3704.00', high: '3709.00', low: '3703.50', close: '3708.00' },
    ];
    const res = validateAndNormalizeOhlcRows(rows, 'M15', 2);
    assert.equal(res.candles.length, 3);
    assert.equal(res.integrity.rejectedCandles, 2);
    assert.equal(res.integrity.duplicateTimestamps, 1);
    assert.ok(res.integrity.outOfOrderSourceRows >= 1);
    assert.ok(res.integrity.warnings.length >= 2);
  }

  // ---------------------------------------------------------------------------
  // 4 & 5. Small/long wicks preserved & Bullish / Bearish / Doji classification
  // ---------------------------------------------------------------------------
  {
    const bullish: Candle = { time: 1_760_000_400, open: 3700.0, high: 3701.05, low: 3699.95, close: 3701.0 };
    const bearish: Candle = { time: 1_760_001_300, open: 3701.0, high: 3706.5, low: 3695.0, close: 3697.2 };
    const exactDoji: Candle = { time: 1_760_002_200, open: 3700.0, high: 3702.4, low: 3698.1, close: 3700.0 };
    // Sub-half-tick difference for 2-decimal XAUUSD (< 0.005)
    const precisionDoji: Candle = { time: 1_760_003_100, open: 3700.0, high: 3700.4, low: 3699.6, close: 3700.003 };
    // Non-Doji for 5-decimal EURUSD (0.00003 > 0.000005)
    const fxBullish: Candle = { time: 1_760_004_000, open: 1.08500, high: 1.08520, low: 1.08495, close: 1.08503 };

    const bullPt = mapCandleToSeriesPoint(bullish, 2);
    const bearPt = mapCandleToSeriesPoint(bearish, 2);
    const dojiPt = mapCandleToSeriesPoint(exactDoji, 2);
    const precDojiPt = mapCandleToSeriesPoint(precisionDoji, 2);
    const fxBullPt = mapCandleToSeriesPoint(fxBullish, 5);

    assert.equal(bullPt.color, '#16A34A');
    assert.equal(bullPt.wickColor, '#22C55E');
    assert.equal(bullPt.high, 3701.05); // tiny upper wick preserved intact
    assert.equal(bullPt.low, 3699.95);  // tiny lower wick preserved intact

    assert.equal(bearPt.color, '#DC2626');
    assert.equal(bearPt.wickColor, '#EF4444');
    assert.equal(bearPt.high, 3706.5);  // long upper wick preserved intact
    assert.equal(bearPt.low, 3695.0);

    assert.equal(dojiPt.color, '#9CA3AF');
    assert.equal(precDojiPt.color, '#9CA3AF');
    assert.equal(fxBullPt.color, '#16A34A');
  }

  // ---------------------------------------------------------------------------
  // 6. M1, M5, M15, M30, H1, H4, D1 UTC boundary alignment
  // ---------------------------------------------------------------------------
  {
    const expectedSteps: Record<Timeframe, number> = {
      M1: 60,
      M5: 300,
      M15: 900,
      M30: 1800,
      H1: 3600,
      H4: 14400,
      D1: 86400,
    };
    const sampleTickSec = parseTwelveDataUtc('2026-03-09 13:47:29')!;
    for (const tf of Object.keys(expectedSteps) as Timeframe[]) {
      const step = getTimeframeStepSeconds(tf);
      assert.equal(step, expectedSteps[tf]);
      const seedBarTime = Math.floor(sampleTickSec / step) * step - step;
      const arr: Candle[] = [{ time: seedBarTime, open: 3700, high: 3702, low: 3699, close: 3701 }];
      const bucket = mergeTickIntoCandles(arr, tf, 3703.5, sampleTickSec);
      assert.equal(bucket, Math.floor(sampleTickSec / step) * step);
      assert.equal(arr.length, 2);
      assert.equal(arr[1].time % step, 0);
    }
  }

  // ---------------------------------------------------------------------------
  // 7. 1-second candle countdown accuracy across M1–D1
  // ---------------------------------------------------------------------------
  {
    const cases: Array<{
      tf: Timeframe;
      barIso: string;
      nowIso: string;
      expected: string;
    }> = [
      { tf: 'M1', barIso: '2026-03-09T10:15:00Z', nowIso: '2026-03-09T10:15:25Z', expected: '00:35' },
      { tf: 'M5', barIso: '2026-03-09T10:15:00Z', nowIso: '2026-03-09T10:16:18Z', expected: '03:42' },
      { tf: 'M15', barIso: '2026-03-09T10:15:00Z', nowIso: '2026-03-09T10:20:42Z', expected: '09:18' },
      { tf: 'M30', barIso: '2026-03-09T10:00:00Z', nowIso: '2026-03-09T10:11:20Z', expected: '18:40' },
      { tf: 'H1', barIso: '2026-03-09T10:00:00Z', nowIso: '2026-03-09T10:17:45Z', expected: '42:15' },
      { tf: 'H4', barIso: '2026-03-09T08:00:00Z', nowIso: '2026-03-09T09:24:40Z', expected: '02:35:20' },
      { tf: 'D1', barIso: '2026-03-09T00:00:00Z', nowIso: '2026-03-09T15:34:50Z', expected: '08:25:10' },
    ];

    for (const c of cases) {
      const barSec = Math.floor(Date.parse(c.barIso) / 1000);
      const state = computeCandleCountdown({
        nowMs: Date.parse(c.nowIso),
        timeframe: c.tf,
        candles: [{ time: barSec, open: 3700, high: 3702, low: 3699, close: 3701 }],
      });
      assert.ok(state, `Missing countdown for ${c.tf}`);
      assert.equal(state.barState, 'FORMING');
      assert.equal(state.awaitingNewBar, false);
      assert.equal(state.formatted, c.expected, `${c.tf} countdown mismatch`);
    }
    assert.equal(formatCountdownDuration(0, 'M1'), '00:00');
  }

  // ---------------------------------------------------------------------------
  // 8 & 9. Interval rollover transition & live ticks never mutate history
  // ---------------------------------------------------------------------------
  {
    const prevSec = parseTwelveDataUtc('2026-03-09 10:14:00')!;
    const candles: Candle[] = [
      { time: prevSec - 60, open: 3698, high: 3700, low: 3697, close: 3699 },
      { time: prevSec, open: 3699, high: 3701, low: 3698.5, close: 3700.5 },
    ];
    const snapshotPrev0 = { ...candles[0] };
    const snapshotPrev1 = { ...candles[1] };

    // Wall clock enters 10:15:02 UTC before new tick arrives -> COMPLETED / awaitingNewBar
    const rolloverState = computeCandleCountdown({
      nowMs: Date.parse('2026-03-09T10:15:02Z'),
      timeframe: 'M1',
      candles,
    });
    assert.ok(rolloverState);
    assert.equal(rolloverState.barState, 'COMPLETED');
    assert.equal(rolloverState.awaitingNewBar, true);
    assert.equal(rolloverState.formatted, '00:58');

    // Stale/late tick for older bucket is ignored cleanly
    const staleIgnored = mergeTickIntoCandles(candles, 'M1', 3715, prevSec - 30);
    assert.equal(staleIgnored, null);

    // First real tick in 10:15 UTC starts new forming bar; completed bars untouched
    const tick1Time = parseTwelveDataUtc('2026-03-09 10:15:04')!;
    const bucket = mergeTickIntoCandles(candles, 'M1', 3700.8, tick1Time);
    assert.equal(bucket, prevSec + 60);
    assert.equal(candles.length, 3);
    assert.deepEqual(candles[0], snapshotPrev0);
    assert.deepEqual(candles[1], snapshotPrev1);
    assert.deepEqual(candles[2], {
      time: prevSec + 60,
      open: 3700.8,
      high: 3700.8,
      low: 3700.8,
      close: 3700.8,
    });

    // Second tick inside 10:15 expands high without changing open or previous bars
    mergeTickIntoCandles(candles, 'M1', 3702.4, tick1Time + 10);
    assert.equal(candles[2].open, 3700.8);
    assert.equal(candles[2].high, 3702.4);
    assert.equal(candles[2].low, 3700.8);
    assert.equal(candles[2].close, 3702.4);
    assert.deepEqual(candles[1], snapshotPrev1);

    const activeAfterTick = computeCandleCountdown({
      nowMs: (tick1Time + 10) * 1000,
      timeframe: 'M1',
      candles,
    });
    assert.ok(activeAfterTick);
    assert.equal(activeAfterTick.barState, 'FORMING');
    assert.equal(activeAfterTick.awaitingNewBar, false);
    assert.equal(activeAfterTick.formatted, '00:46');
  }

  // ---------------------------------------------------------------------------
  // 10. Honest REST fallback status labels (never falsely claiming LIVE STREAMING)
  // ---------------------------------------------------------------------------
  {
    assert.equal(formatStreamBadge('REST_ONLY', 'LIVE').label, 'LIVE (REST DATA)');
    assert.equal(formatStreamBadge('LIVE_STREAMING', 'LIVE').label, 'LIVE STREAMING');
    assert.equal(formatStreamBadge('RECONNECTING', 'LIVE').label, 'RECONNECTING');
    assert.equal(formatStreamBadge('LIVE_STREAMING', 'DELAYED').label, 'DELAYED');
    assert.equal(formatStreamBadge('LIVE_STREAMING', 'STALE').label, 'STALE');
    assert.equal(formatStreamBadge('UNAVAILABLE', 'UNAVAILABLE').label, 'LIVE DATA UNAVAILABLE');
  }

  // ---------------------------------------------------------------------------
  // 11 & 12. Timezone formatting, untouched UTC candle timestamps, and DST transitions
  // ---------------------------------------------------------------------------
  {
    const janUtcSec = parseTwelveDataUtc('2026-01-15 12:00:00')!;
    const julUtcSec = parseTwelveDataUtc('2026-07-15 12:00:00')!;

    // Same UTC candle renders in each timezone accurately
    assert.equal(formatTimeInTimezone(janUtcSec * 1000, 'UTC', false), '12:00');
    assert.equal(formatTimeInTimezone(janUtcSec * 1000, 'Asia/Riyadh', false), '15:00');
    assert.equal(formatTimeInTimezone(janUtcSec * 1000, 'Asia/Dubai', false), '16:00');
    assert.equal(formatTimeInTimezone(janUtcSec * 1000, 'Asia/Tokyo', false), '21:00');
    assert.equal(formatTimeInTimezone(janUtcSec * 1000, 'Europe/London', false), '12:00');
    assert.equal(formatTimeInTimezone(janUtcSec * 1000, 'America/New_York', false), '07:00');

    // DST offset checks (Winter vs Summer)
    assert.equal(getTimezoneOffsetLabel('Asia/Riyadh', janUtcSec * 1000), 'UTC+03:00');
    assert.equal(getTimezoneOffsetLabel('Asia/Riyadh', julUtcSec * 1000), 'UTC+03:00');
    assert.equal(getTimezoneOffsetLabel('America/New_York', janUtcSec * 1000), 'UTC-05:00');
    assert.equal(getTimezoneOffsetLabel('America/New_York', julUtcSec * 1000), 'UTC-04:00');
    assert.equal(getTimezoneOffsetLabel('Europe/London', janUtcSec * 1000), 'UTC+00:00');
    assert.equal(getTimezoneOffsetLabel('Europe/London', julUtcSec * 1000), 'UTC+01:00');

    // July NY summer time (12:00 UTC = 08:00 EDT) & London BST (12:00 UTC = 13:00 BST)
    assert.equal(formatTimeInTimezone(julUtcSec * 1000, 'America/New_York', false), '08:00');
    assert.equal(formatTimeInTimezone(julUtcSec * 1000, 'Europe/London', false), '13:00');
    assert.equal(formatChartTickMark(julUtcSec, 3, 'Asia/Riyadh', 'M15'), '15:00');
    assert.equal(formatCrosshairTime(julUtcSec, 'Asia/Riyadh', 'M15'), 'Jul 15 15:00');
    assert.equal(formatDateTimeInTimezone(julUtcSec * 1000, 'Asia/Riyadh', false), 'Jul 15, 15:00');
  }

  // ---------------------------------------------------------------------------
  // 13. Default timezone Asia/Riyadh & full preset/IANA coverage
  // ---------------------------------------------------------------------------
  {
    assert.equal(DEFAULT_TIMEZONE, 'Asia/Riyadh');
    assert.equal(loadSavedTimezone(), 'Asia/Riyadh');
    const allZones = getAllSupportedTimezones();
    for (const preset of PRESET_TIMEZONES) {
      assert.ok(allZones.some((z) => z.id === preset.id), `Missing preset timezone ${preset.id}`);
    }
    assert.ok(allZones.length >= PRESET_TIMEZONES.length);
  }

  // ---------------------------------------------------------------------------
  // 14. Structural safeguards: Chart creation decoupled from timezone & REST merge keeps WS ticks
  // ---------------------------------------------------------------------------
  {
    const chartSrc = fs.readFileSync(path.resolve('src/components/TradingChart.tsx'), 'utf8');
    // Effect 1 dependency array should not contain `timezone` (handled separately by chart.applyOptions)
    const applyOptionsBlock = chartSrc.match(/chartRef\.current\.applyOptions\([\s\S]*?\}, \[(.*?)\]\);/);
    assert.ok(applyOptionsBlock, 'Expected separate timezone applyOptions effect in TradingChart.tsx');
    assert.ok(applyOptionsBlock[1].includes('timezone'));
    assert.ok(chartSrc.includes('borderVisible: false'));
    assert.ok(chartSrc.includes('CandleWickPrimitive'));
    assert.ok(chartSrc.includes("addEventListener('orientationchange'"));

    const storeSrc = fs.readFileSync(path.resolve('src/lib/useMarketDataStore.ts'), 'utf8');
    assert.ok(
      storeSrc.includes("existing.diagnostics.streamStatus === 'LIVE_STREAMING'"),
      'Expected REST merge guard preserving LIVE_STREAMING forming candle',
    );
  }

  console.log('All 14 GOLD AI PRO Master Chart Accuracy & Live Time tests passed.');
}

runSuite();
