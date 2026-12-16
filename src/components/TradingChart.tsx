import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import {
  AlertTriangle,
  CandlestickChart,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiSignalResult,
  Candle,
  ChartPositionDrawing,
  FreshnessStatus,
  IndicatorBundle,
  MarketMeta,
  MarketSymbol,
  MarketUnavailableError,
  SmcOverlayBundle,
  StreamStatus,
  Timeframe,
} from '../shared/types';
import {
  MARKETS_LIST,
  TIMEFRAMES,
  type ChartOverlayToggles,
} from '../lib/constants';
import {
  formatPrice,
  formatSignedChange,
  formatStreamBadge,
  formatTargetRiskReward,
} from '../lib/formatters';
import {
  applyEditedDuration,
  applyEditedPriceLevel,
  createPositionDrawingsFromSignal,
  TIMEFRAME_SECONDS,
} from '../lib/positionTool';
import {
  DEFAULT_TIMEZONE,
  computeCandleCountdown,
  formatChartTickMark,
  formatCrosshairTime,
  formatDateTimeInTimezone,
  getTimezoneDisplayMeta,
  getTimezoneOffsetLabel,
} from '../lib/timezones';
import { CandleWickPrimitive } from './CandleWickPrimitive';
import {
  SmcZonesPrimitive,
  type ChartPositionBox,
  type ChartZoneBox,
  type PositionHitHandle,
} from './SmcZonesPrimitive';

interface TradingChartProps {
  meta: MarketMeta;
  timeframe: Timeframe;
  candles: Candle[];
  hasVolume: boolean;
  indicators: IndicatorBundle | null;
  smcOverlay: SmcOverlayBundle | null;
  aiSignal: AiSignalResult | null;
  positionDrawings?: ChartPositionDrawing[];
  previewDirection?: 'BUY' | 'SELL' | null;
  toggles: ChartOverlayToggles;
  available: boolean;
  freshness: FreshnessStatus;
  streamStatus?: StreamStatus;
  timezone?: string;
  integrityWarnings?: string[];
  loading: boolean;
  analyzing?: boolean;
  error?: MarketUnavailableError;
  chartOnly?: boolean;
  onEnterChartOnly?: () => void;
  onExitChartOnly?: () => void;
  onSelectSymbol?: (symbol: MarketSymbol) => void;
  onSelectTimeframe?: (tf: Timeframe) => void;
  onRetry: () => void;
  onUpdatePositionDrawing?: (drawing: ChartPositionDrawing) => void;
  onDeletePositionDrawing?: (id: string) => void;
  onResetPositionDrawing?: (id: string) => void;
}

interface CrosshairSnapshot {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  ema20?: number;
  ema50?: number;
  ema200?: number;
  rsi?: number;
  macd?: number;
  macdSignal?: number;
}

export function mapCandleToSeriesPoint(c: Candle, decimals: number) {
  const dojiThreshold = Math.pow(10, -decimals) * 0.5;
  if (Math.abs(c.close - c.open) < dojiThreshold) {
    // Explicit Neutral / Doji styling within instrument's precision
    return {
      time: c.time as Time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      color: '#9CA3AF',
      borderColor: '#D1D5DB',
      wickColor: '#9CA3AF',
    };
  }
  if (c.close > c.open) {
    return {
      time: c.time as Time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      color: '#16A34A',
      borderColor: '#22C55E',
      wickColor: '#22C55E',
    };
  }
  return {
    time: c.time as Time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    color: '#DC2626',
    borderColor: '#EF4444',
    wickColor: '#EF4444',
  };
}

export function TradingChart({
  meta,
  timeframe,
  candles,
  hasVolume,
  indicators,
  smcOverlay,
  aiSignal,
  positionDrawings,
  previewDirection,
  toggles,
  available,
  freshness,
  streamStatus,
  timezone = DEFAULT_TIMEZONE,
  integrityWarnings,
  loading,
  analyzing = false,
  error,
  chartOnly = false,
  onEnterChartOnly,
  onExitChartOnly,
  onSelectSymbol,
  onSelectTimeframe,
  onRetry,
  onUpdatePositionDrawing,
  onDeletePositionDrawing,
  onResetPositionDrawing,
}: TradingChartProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const chartAliveRef = useRef<boolean>(false);

  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const ema20SeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const ema50SeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const ema200SeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const rsiSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const macdHistSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const macdLineSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const macdSignalSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);

  const markerApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const primitiveRef = useRef<SmcZonesPrimitive | null>(null);
  const wickPrimitiveRef = useRef<CandleWickPrimitive | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const livePriceLineRef = useRef<IPriceLine | null>(null);
  const candleLookupRef = useRef<Map<number, Candle>>(new Map());
  const ema20LookupRef = useRef<Map<number, number>>(new Map());
  const ema50LookupRef = useRef<Map<number, number>>(new Map());
  const ema200LookupRef = useRef<Map<number, number>>(new Map());
  const rsiLookupRef = useRef<Map<number, number>>(new Map());
  const macdLookupRef = useRef<Map<number, { macd: number; signal: number }>>(new Map());
  const timezoneRef = useRef<string>(timezone);
  timezoneRef.current = timezone;

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  const [chartOnlySymbolOpen, setChartOnlySymbolOpen] = useState(false);
  const [magnetCrosshair, setMagnetCrosshair] = useState(false);
  const [priceAutoScale, setPriceAutoScale] = useState(true);
  const [hoverSnapshot, setHoverSnapshot] = useState<CrosshairSnapshot | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 640 : false,
  );
  const [dragCursor, setDragCursor] = useState<'default' | 'pointer' | 'ns-resize' | 'ew-resize'>('default');
  const chartOnlySymbolRef = useRef<HTMLDivElement | null>(null);
  const preservedLogicalRangeRef = useRef<ReturnType<
    ReturnType<IChartApi['timeScale']>['getVisibleLogicalRange']
  >>(null);
  const restoreRangePendingRef = useRef<boolean>(false);
  const magnetCrosshairRef = useRef<boolean>(magnetCrosshair);
  magnetCrosshairRef.current = magnetCrosshair;
  const activeFull = isFullscreen || cssFullscreen || chartOnly;
  const activeFullRef = useRef<boolean>(activeFull);
  activeFullRef.current = activeFull;

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const activeOverlays = useMemo(() => {
    if (aiSignal && aiSignal.symbol === meta.symbol && aiSignal.timeframe === timeframe) {
      return aiSignal.overlays;
    }
    return smcOverlay;
  }, [aiSignal, smcOverlay, meta.symbol, timeframe]);

  const activeSignalForChart = useMemo(() => {
    if (aiSignal && aiSignal.symbol === meta.symbol && aiSignal.timeframe === timeframe) {
      return aiSignal;
    }
    return null;
  }, [aiSignal, meta.symbol, timeframe]);

  const symbolDrawings = useMemo<ChartPositionDrawing[]>(() => {
    if (positionDrawings !== undefined) {
      const filteredBySym = positionDrawings.filter((d) => d.symbol === meta.symbol);
      const seenAnalysisIds = new Set<string>();
      const out: ChartPositionDrawing[] = [];
      for (const d of filteredBySym) {
        if (seenAnalysisIds.has(d.analysisId)) continue;
        if (
          activeSignalForChart &&
          d.analysisId === activeSignalForChart.id &&
          activeSignalForChart.signal === 'WAIT'
        ) {
          if (
            !activeSignalForChart.setupAvailable ||
            !activeSignalForChart.hypotheticalDirection ||
            d.direction !== activeSignalForChart.hypotheticalDirection
          ) {
            continue;
          }
        }
        seenAnalysisIds.add(d.analysisId);
        out.push(d);
      }
      return out;
    }
    if (activeSignalForChart) {
      return createPositionDrawingsFromSignal(activeSignalForChart);
    }
    return [];
  }, [activeSignalForChart, meta.symbol, positionDrawings]);

  const selectedDrawing = useMemo(
    () => symbolDrawings.find((d) => d.id === selectedDrawingId) ?? null,
    [selectedDrawingId, symbolDrawings],
  );

  const siblingDrawings = useMemo(() => {
    if (!selectedDrawing) return [];
    return symbolDrawings.filter((d) => d.analysisId === selectedDrawing.analysisId);
  }, [selectedDrawing, symbolDrawings]);

  // Refs synced for capture-phase pointer dragging without stale closures
  const dragStateRef = useRef<{
    drawingId: string;
    handle: Exclude<PositionHitHandle, 'body'>;
    startLogical: number;
    pointerId: number;
  } | null>(null);
  const symbolDrawingsRef = useRef<ChartPositionDrawing[]>(symbolDrawings);
  symbolDrawingsRef.current = symbolDrawings;
  const metaRef = useRef<MarketMeta>(meta);
  metaRef.current = meta;
  const timeframeRef = useRef<Timeframe>(timeframe);
  timeframeRef.current = timeframe;
  const positionToolEnabledRef = useRef<boolean>(toggles.positionTool);
  positionToolEnabledRef.current = toggles.positionTool;
  const onUpdatePositionDrawingRef = useRef(onUpdatePositionDrawing);
  onUpdatePositionDrawingRef.current = onUpdatePositionDrawing;

  // Clear selection when switching instruments (keep selected across timeframe switches!)
  useEffect(() => {
    setSelectedDrawingId(null);
  }, [meta.symbol]);

  useEffect(() => {
    if (selectedDrawingId && !symbolDrawings.some((d) => d.id === selectedDrawingId)) {
      setSelectedDrawingId(null);
    }
  }, [selectedDrawingId, symbolDrawings]);

  const latestSnapshot = useMemo<CrosshairSnapshot | null>(() => {
    if (candles.length === 0) return null;
    const last = candles[candles.length - 1];
    return {
      time: last.time,
      open: last.open,
      high: last.high,
      low: last.low,
      close: last.close,
      volume: last.volume,
      ema20: indicators?.latestEma20 ?? undefined,
      ema50: indicators?.latestEma50 ?? undefined,
      ema200: indicators?.latestEma200 ?? undefined,
      rsi: indicators?.latestRsi ?? undefined,
      macd: indicators?.latestMacd?.macd,
      macdSignal: indicators?.latestMacd?.signal,
    };
  }, [candles, indicators]);

  // Clear pinned mobile crosshair snapshot only when symbol/timeframe changes (not on live ticks)
  useEffect(() => {
    setHoverSnapshot(null);
  }, [meta.symbol, timeframe]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const captureVisibleLogicalRange = () => {
    if (!chartAliveRef.current || !chartRef.current) return;
    const range = chartRef.current.timeScale().getVisibleLogicalRange();
    if (range) {
      preservedLogicalRangeRef.current = range;
      restoreRangePendingRef.current = true;
    }
  };

  const handleEnterChartOnlyClick = async () => {
    captureVisibleLogicalRange();
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // Ignore fullscreen exit failures
      }
    }
    setCssFullscreen(false);
    setChartOnlySymbolOpen(false);
    onEnterChartOnly?.();
  };

  const handleExitChartOnlyClick = () => {
    captureVisibleLogicalRange();
    setChartOnlySymbolOpen(false);
    onExitChartOnly?.();
  };

  const handleZoomStep = (factor: number) => {
    if (!chartAliveRef.current || !chartRef.current) return;
    const ts = chartRef.current.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const span = Math.max(4, range.to - range.from);
    const maxSpan = Math.max(300, candles.length + 25);
    const nextSpan = Math.min(maxSpan, Math.max(6, span * factor));
    ts.setVisibleLogicalRange({
      from: range.to - nextSpan,
      to: range.to,
    });
  };

  const syncPriceAutoScaleState = () => {
    if (!chartAliveRef.current || !chartRef.current) return;
    try {
      const isAuto = chartRef.current.priceScale('right').options().autoScale;
      setPriceAutoScale(Boolean(isAuto));
    } catch {
      // Ignore if chart disposed
    }
  };

  const handleTogglePriceAutoScale = () => {
    if (!chartAliveRef.current || !chartRef.current) return;
    const priceScale = chartRef.current.priceScale('right');
    const nextAuto = !Boolean(priceScale.options().autoScale);
    priceScale.setAutoScale(nextAuto);
    setPriceAutoScale(nextAuto);
  };

  useEffect(() => {
    if (!chartOnly) {
      setChartOnlySymbolOpen(false);
    }
  }, [chartOnly, meta.symbol]);

  useEffect(() => {
    if (!chartOnly) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        chartOnlySymbolOpen &&
        chartOnlySymbolRef.current &&
        !chartOnlySymbolRef.current.contains(e.target as Node)
      ) {
        setChartOnlySymbolOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (chartOnlySymbolOpen) {
          setChartOnlySymbolOpen(false);
        } else {
          captureVisibleLogicalRange();
          onExitChartOnly?.();
        }
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [chartOnly, chartOnlySymbolOpen, onExitChartOnly]);

  const toggleFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;

    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        setCssFullscreen(false);
      }
      return;
    }

    if (cssFullscreen) {
      setCssFullscreen(false);
      return;
    }

    if (el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        setCssFullscreen(true);
        return;
      }
    }
    setCssFullscreen(true);
  };

  const showRsiPane = toggles.rsi && Boolean(indicators?.rsi14.length);
  const showMacdPane = toggles.macd && Boolean(indicators?.macd.length);
  const showVolSeries = hasVolume && toggles.volume;
  const hasEma20 = toggles.ema20 && Boolean(indicators?.ema20.length);
  const hasEma50 = toggles.ema50 && Boolean(indicators?.ema50.length);
  const hasEma200 = toggles.ema200 && Boolean(indicators?.ema200.length);
  const hasCandles = available && candles.length > 0;

  // Effect 1: Initialize chart structure ONLY when symbol, timeframe, availability, or pane/series layout changes.
  // Live 30s candle updates do NOT recreate the chart, preserving user zoom & pan position!
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container || !hasCandles) {
      return;
    }

    const minMove = Math.pow(10, -meta.decimals);

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#07090D' },
        textColor: '#9CA3AF',
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 11,
        panes: {
          separatorColor: '#181E2B',
          separatorHoverColor: '#D4AF37',
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: '#0E121B' },
        horzLines: { color: '#0E121B' },
      },
      crosshair: {
        mode: magnetCrosshairRef.current ? CrosshairMode.Magnet : CrosshairMode.Normal,
        vertLine: {
          color: 'rgba(212, 175, 55, 0.5)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#141821',
        },
        horzLine: {
          color: 'rgba(212, 175, 55, 0.5)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#141821',
        },
      },
      localization: {
        timeFormatter: (time: Time) =>
          formatCrosshairTime(Number(time), timezoneRef.current, timeframe),
      },
      rightPriceScale: {
        borderColor: '#1A1F2B',
        autoScale: true,
        minimumWidth: container.clientWidth < 560 ? 64 : 76,
        scaleMargins: {
          top: container.clientWidth < 560 ? 0.16 : 0.13,
          bottom: showVolSeries ? 0.22 : 0.12,
        },
      },
      timeScale: {
        borderColor: '#1A1F2B',
        timeVisible: timeframe !== 'D1',
        secondsVisible: false,
        minimumHeight: activeFullRef.current ? 32 : 26,
        rightOffset: container.clientWidth < 560 ? 15 : 18,
        barSpacing: container.clientWidth < 560 ? 7 : 8,
        minBarSpacing: 1,
        maxBarSpacing: 60,
        fixLeftEdge: false,
        fixRightEdge: false,
        tickMarkFormatter: (time: Time, tickMarkType: number) =>
          formatChartTickMark(Number(time), tickMarkType, timezoneRef.current, timeframe),
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: activeFullRef.current,
      },
      handleScale: {
        axisPressedMouseMove: {
          time: true,
          price: true,
        },
        axisDoubleClickReset: {
          time: true,
          price: true,
        },
        mouseWheel: true,
        pinch: true,
      },
      kineticScroll: {
        mouse: false,
        touch: true,
      },
      width: Math.max(100, container.clientWidth),
      height: Math.max(240, container.clientHeight),
    });

    chartRef.current = chart;
    chartAliveRef.current = true;
    setPriceAutoScale(true);

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderVisible: false,
      wickVisible: true,
      borderUpColor: '#22C55E',
      borderDownColor: '#EF4444',
      wickUpColor: '#22C55E',
      wickDownColor: '#EF4444',
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: {
        type: 'price',
        precision: meta.decimals,
        minMove,
      },
    });
    candleSeriesRef.current = candleSeries;

    livePriceLineRef.current = candleSeries.createPriceLine({
      price: candles[candles.length - 1].close,
      color: '#E5C158',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      axisLabelColor: '#E5C158',
      axisLabelTextColor: '#060709',
      title: '',
    });

    const wickPrimitive = new CandleWickPrimitive();
    candleSeries.attachPrimitive(wickPrimitive);
    wickPrimitiveRef.current = wickPrimitive;

    const primitive = new SmcZonesPrimitive();
    candleSeries.attachPrimitive(primitive);
    primitiveRef.current = primitive;
    markerApiRef.current = createSeriesMarkers(candleSeries, []);

    if (showVolSeries) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale('volume').applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
      });
      volSeriesRef.current = volSeries;
    }

    if (hasEma20) {
      ema20SeriesRef.current = chart.addSeries(LineSeries, {
        color: '#E5C158',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }
    if (hasEma50) {
      ema50SeriesRef.current = chart.addSeries(LineSeries, {
        color: '#38BDF8',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }
    if (hasEma200) {
      ema200SeriesRef.current = chart.addSeries(LineSeries, {
        color: '#A855F7',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }

    if (showRsiPane) {
      const rsiPane = chart.addPane();
      rsiPane.setHeight(105);
      const rsiSeries = rsiPane.addSeries(LineSeries, {
        color: '#D4AF37',
        lineWidth: 2,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        lastValueVisible: true,
        priceLineVisible: false,
      });
      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(239, 68, 68, 0.45)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OB',
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(34, 197, 94, 0.45)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OS',
      });
      rsiSeriesRef.current = rsiSeries;
    }

    if (showMacdPane) {
      const macdPane = chart.addPane();
      macdPane.setHeight(110);
      macdHistSeriesRef.current = macdPane.addSeries(HistogramSeries, {
        priceLineVisible: false,
        lastValueVisible: false,
      });
      macdLineSeriesRef.current = macdPane.addSeries(LineSeries, {
        color: '#E5C158',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      macdSignalSeriesRef.current = macdPane.addSeries(LineSeries, {
        color: '#38BDF8',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || typeof param.time !== 'number') {
        setHoverSnapshot(null);
        return;
      }
      const c = candleLookupRef.current.get(param.time);
      if (!c) {
        setHoverSnapshot(null);
        return;
      }
      const macdEntry = macdLookupRef.current.get(param.time);
      setHoverSnapshot({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        ema20: ema20LookupRef.current.get(param.time),
        ema50: ema50LookupRef.current.get(param.time),
        ema200: ema200LookupRef.current.get(param.time),
        rsi: rsiLookupRef.current.get(param.time),
        macd: macdEntry?.macd,
        macdSignal: macdEntry?.signal,
      });
    });

    let lastWidth = Math.max(100, Math.floor(container.clientWidth));
    let lastHeight = Math.max(240, Math.floor(container.clientHeight));
    let resizeRafId = 0;

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !chartAliveRef.current || !chartRef.current) return;
      const nextWidth = Math.floor(entry.contentRect.width);
      const nextHeight = Math.floor(entry.contentRect.height);
      if (
        nextWidth <= 0 ||
        nextHeight <= 0 ||
        (nextWidth === lastWidth && nextHeight === lastHeight)
      ) {
        return;
      }

      if (resizeRafId !== 0) {
        window.cancelAnimationFrame(resizeRafId);
      }
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = 0;
        if (!chartAliveRef.current || !chartRef.current) return;
        lastWidth = nextWidth;
        lastHeight = nextHeight;
        chartRef.current.resize(nextWidth, nextHeight);
        if (restoreRangePendingRef.current && preservedLogicalRangeRef.current) {
          restoreRangePendingRef.current = false;
          chartRef.current.timeScale().setVisibleLogicalRange(preservedLogicalRangeRef.current);
        }
      });
    });
    resizeObserver.observe(container);

    const onOrientationChange = () => {
      const preRotateRange = chartRef.current?.timeScale().getVisibleLogicalRange() ?? null;
      window.setTimeout(() => {
        if (!chartAliveRef.current || !chartRef.current) return;
        const w = Math.floor(container.clientWidth);
        const h = Math.floor(container.clientHeight);
        if (w > 0 && h > 0) {
          chartRef.current.resize(w, h);
          const rangeToRestore = preservedLogicalRangeRef.current ?? preRotateRange;
          if (restoreRangePendingRef.current && preservedLogicalRangeRef.current) {
            restoreRangePendingRef.current = false;
          }
          if (rangeToRestore) {
            chartRef.current.timeScale().setVisibleLogicalRange(rangeToRestore);
          }
        }
      }, 150);
    };
    window.addEventListener('orientationchange', onOrientationChange);

    return () => {
      chartAliveRef.current = false;
      window.removeEventListener('orientationchange', onOrientationChange);
      if (resizeRafId !== 0) {
        window.cancelAnimationFrame(resizeRafId);
        resizeRafId = 0;
      }
      resizeObserver.disconnect();
      priceLinesRef.current = [];
      livePriceLineRef.current = null;
      markerApiRef.current = null;
      primitiveRef.current = null;
      wickPrimitiveRef.current = null;
      candleSeriesRef.current = null;
      volSeriesRef.current = null;
      ema20SeriesRef.current = null;
      ema50SeriesRef.current = null;
      ema200SeriesRef.current = null;
      rsiSeriesRef.current = null;
      macdHistSeriesRef.current = null;
      macdLineSeriesRef.current = null;
      macdSignalSeriesRef.current = null;
      chartRef.current = null;
      try {
        chart.remove();
      } catch {
        // Ignore if already disposed
      }
    };
  }, [
    hasCandles,
    hasEma20,
    hasEma50,
    hasEma200,
    meta.decimals,
    meta.symbol,
    showMacdPane,
    showRsiPane,
    showVolSeries,
    timeframe,
  ]);

  // Apply display timezone changes cleanly via Lightweight Charts options without recreating or resetting zoom/scroll
  useEffect(() => {
    if (!chartAliveRef.current || !chartRef.current) return;
    chartRef.current.applyOptions({
      localization: {
        timeFormatter: (time: Time) =>
          formatCrosshairTime(Number(time), timezone, timeframe),
      },
      timeScale: {
        timeVisible: timeframe !== 'D1',
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: number) =>
          formatChartTickMark(Number(time), tickMarkType, timezone, timeframe),
      },
    });
  }, [timezone, timeframe]);

  // Apply crosshair mode toggle cleanly without recreating chart
  useEffect(() => {
    if (!chartAliveRef.current || !chartRef.current) return;
    chartRef.current.applyOptions({
      crosshair: {
        mode: magnetCrosshair ? CrosshairMode.Magnet : CrosshairMode.Normal,
      },
    });
  }, [magnetCrosshair]);

  // Apply Full View / standard view touch & scale interaction options dynamically
  useEffect(() => {
    if (!chartAliveRef.current || !chartRef.current) return;
    chartRef.current.applyOptions({
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: activeFull,
      },
      handleScale: {
        axisPressedMouseMove: {
          time: true,
          price: true,
        },
        axisDoubleClickReset: {
          time: true,
          price: true,
        },
        mouseWheel: true,
        pinch: true,
      },
      timeScale: {
        minimumHeight: activeFull ? 32 : 26,
      },
    });
  }, [activeFull]);

  // Synchronize container dimensions and preserved visible range when toggling Chart Only / Fullscreen mode
  useLayoutEffect(() => {
    const container = chartContainerRef.current;
    if (!chartAliveRef.current || !chartRef.current || !container) return;
    const rafId = window.requestAnimationFrame(() => {
      if (!chartAliveRef.current || !chartRef.current) return;
      const w = Math.floor(container.clientWidth);
      const h = Math.floor(container.clientHeight);
      if (w > 0 && h > 0) {
        chartRef.current.resize(w, h);
      }
      if (restoreRangePendingRef.current && preservedLogicalRangeRef.current) {
        restoreRangePendingRef.current = false;
        chartRef.current.timeScale().setVisibleLogicalRange(preservedLogicalRangeRef.current);
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeFull]);

  // Set clean initial visible window on symbol/timeframe load so wicks, bodies & position lanes are sharp on mobile & desktop
  const initialFitDoneRef = useRef<string>('');
  useEffect(() => {
    const key = `${meta.symbol}:${timeframe}`;
    if (!chartAliveRef.current || !chartRef.current || !hasCandles) return;
    if (initialFitDoneRef.current !== key) {
      initialFitDoneRef.current = key;
      const total = candles.length;
      const containerW = chartContainerRef.current?.clientWidth ?? 800;
      const isNarrow = containerW < 560;
      const lookbackBars = isNarrow ? 55 : 85;
      const futureBars = isNarrow ? 15 : 17;
      let fromIdx = Math.max(0, total - lookbackBars);

      const anchorTime = activeSignalForChart?.anchoredCandle?.time;
      if (anchorTime && candles.length > 0) {
        const anchorIdx = candles.findIndex((c) => c.time >= anchorTime);
        if (anchorIdx >= 0 && anchorIdx < fromIdx && total - anchorIdx <= 160) {
          fromIdx = Math.max(0, anchorIdx - 6);
        }
      }

      if (total > lookbackBars) {
        chartRef.current.timeScale().setVisibleLogicalRange({
          from: fromIdx,
          to: total + futureBars,
        });
      } else {
        chartRef.current.timeScale().fitContent();
      }
    }
  }, [activeSignalForChart?.anchoredCandle?.time, candles, hasCandles, meta.symbol, timeframe]);

  // Effect 2: Update series data incrementally without recreating chart or resetting zoom/scroll
  const lastSeriesMetaRef = useRef<{
    key: string;
    firstTime: number;
    length: number;
    hasEma20: boolean;
    hasEma50: boolean;
    hasEma200: boolean;
    showRsiPane: boolean;
    showMacdPane: boolean;
    showVolSeries: boolean;
  } | null>(null);

  useEffect(() => {
    if (!chartAliveRef.current || !candleSeriesRef.current || !hasCandles) return;

    const currentKey = `${meta.symbol}:${timeframe}`;
    const firstTime = candles[0].time;
    const prevMeta = lastSeriesMetaRef.current;
    const isIncrementalTick =
      Boolean(prevMeta) &&
      prevMeta!.key === currentKey &&
      prevMeta!.firstTime === firstTime &&
      prevMeta!.hasEma20 === hasEma20 &&
      prevMeta!.hasEma50 === hasEma50 &&
      prevMeta!.hasEma200 === hasEma200 &&
      prevMeta!.showRsiPane === showRsiPane &&
      prevMeta!.showMacdPane === showMacdPane &&
      prevMeta!.showVolSeries === showVolSeries &&
      (candles.length === prevMeta!.length || candles.length === prevMeta!.length + 1);

    if (isIncrementalTick) {
      const last = candles[candles.length - 1];
      candleSeriesRef.current.update(mapCandleToSeriesPoint(last, meta.decimals));
      candleLookupRef.current.set(last.time, last);
    } else {
      candleSeriesRef.current.setData(
        candles.map((c) => mapCandleToSeriesPoint(c, meta.decimals)),
      );
      candleLookupRef.current = new Map(candles.map((c) => [c.time, c]));
    }
    wickPrimitiveRef.current?.setData(candles, meta.decimals);
    if (livePriceLineRef.current && candles.length > 0) {
      livePriceLineRef.current.applyOptions({
        price: candles[candles.length - 1].close,
      });
    }

    lastSeriesMetaRef.current = {
      key: currentKey,
      firstTime,
      length: candles.length,
      hasEma20,
      hasEma50,
      hasEma200,
      showRsiPane,
      showMacdPane,
      showVolSeries,
    };

    if (volSeriesRef.current && showVolSeries) {
      volSeriesRef.current.setData(
        candles
          .filter((c) => c.volume !== undefined)
          .map((c) => ({
            time: c.time as Time,
            value: c.volume!,
            color:
              c.close > c.open
                ? 'rgba(22, 163, 74, 0.35)'
                : c.close < c.open
                  ? 'rgba(220, 38, 38, 0.35)'
                  : 'rgba(156, 163, 175, 0.3)',
          })),
      );
    }

    if (ema20SeriesRef.current && indicators?.ema20.length) {
      ema20SeriesRef.current.setData(
        indicators.ema20.map((p) => ({ time: p.time as Time, value: p.value })),
      );
      ema20LookupRef.current = new Map(indicators.ema20.map((p) => [p.time, p.value]));
    } else {
      ema20LookupRef.current = new Map();
    }

    if (ema50SeriesRef.current && indicators?.ema50.length) {
      ema50SeriesRef.current.setData(
        indicators.ema50.map((p) => ({ time: p.time as Time, value: p.value })),
      );
      ema50LookupRef.current = new Map(indicators.ema50.map((p) => [p.time, p.value]));
    } else {
      ema50LookupRef.current = new Map();
    }

    if (ema200SeriesRef.current && indicators?.ema200.length) {
      ema200SeriesRef.current.setData(
        indicators.ema200.map((p) => ({ time: p.time as Time, value: p.value })),
      );
      ema200LookupRef.current = new Map(indicators.ema200.map((p) => [p.time, p.value]));
    } else {
      ema200LookupRef.current = new Map();
    }

    if (rsiSeriesRef.current && indicators?.rsi14.length) {
      rsiSeriesRef.current.setData(
        indicators.rsi14.map((p) => ({ time: p.time as Time, value: p.value })),
      );
      rsiLookupRef.current = new Map(indicators.rsi14.map((p) => [p.time, p.value]));
    } else {
      rsiLookupRef.current = new Map();
    }

    if (
      macdHistSeriesRef.current &&
      macdLineSeriesRef.current &&
      macdSignalSeriesRef.current &&
      indicators?.macd.length
    ) {
      macdHistSeriesRef.current.setData(
        indicators.macd.map((m) => ({
          time: m.time as Time,
          value: m.histogram,
          color:
            m.histogram >= 0
              ? 'rgba(22, 163, 74, 0.65)'
              : 'rgba(220, 38, 38, 0.65)',
        })),
      );
      macdLineSeriesRef.current.setData(
        indicators.macd.map((m) => ({ time: m.time as Time, value: m.macd })),
      );
      macdSignalSeriesRef.current.setData(
        indicators.macd.map((m) => ({ time: m.time as Time, value: m.signal })),
      );
      macdLookupRef.current = new Map(
        indicators.macd.map((m) => [m.time, { macd: m.macd, signal: m.signal }]),
      );
    } else {
      macdLookupRef.current = new Map();
    }
  }, [
    candles,
    hasCandles,
    hasEma20,
    hasEma50,
    hasEma200,
    indicators,
    meta.decimals,
    meta.symbol,
    showMacdPane,
    showRsiPane,
    showVolSeries,
    timeframe,
  ]);

  // Effect 3: Update Price Lines, Series Markers, SMC Zones, and Position Tool dynamically
  useEffect(() => {
    const series = candleSeriesRef.current;
    const primitive = primitiveRef.current;
    const markerApi = markerApiRef.current;
    if (
      !chartAliveRef.current ||
      !series ||
      !primitive ||
      !markerApi ||
      !available ||
      candles.length === 0
    ) {
      return;
    }

    for (const line of priceLinesRef.current) {
      try {
        series.removePriceLine(line);
      } catch {
        // Ignore if disposed
      }
    }
    priceLinesRef.current = [];

    const addedLines: IPriceLine[] = [];

    // Support & Resistance horizontal levels
    if (toggles.supportResistance && activeOverlays?.supportResistance) {
      for (const lvl of activeOverlays.supportResistance) {
        const isRes = lvl.type === 'RESISTANCE';
        addedLines.push(
          series.createPriceLine({
            price: lvl.price,
            color: isRes ? 'rgba(249, 115, 22, 0.55)' : 'rgba(34, 197, 94, 0.55)',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: lvl.label,
          }),
        );
      }
    }

    // Active / Selected Scenario for right-axis price lines
    const selectedScenario = (() => {
      if (!activeSignalForChart || !activeSignalForChart.setupAvailable) return null;
      if (
        activeSignalForChart.dataStatus === 'STALE' ||
        activeSignalForChart.dataStatus === 'UNAVAILABLE'
      ) {
        return null;
      }
      const targetDir =
        activeSignalForChart.signal === 'BUY' || activeSignalForChart.signal === 'SELL'
          ? activeSignalForChart.signal
          : activeSignalForChart.hypotheticalDirection;
      if (targetDir === 'BUY' && activeSignalForChart.buyScenario) {
        return activeSignalForChart.buyScenario;
      }
      if (targetDir === 'SELL' && activeSignalForChart.sellScenario) {
        return activeSignalForChart.sellScenario;
      }
      return null;
    })();

    const focusDrawing =
      selectedDrawing ??
      symbolDrawings.find(
        (d) =>
          activeSignalForChart &&
          d.analysisId === activeSignalForChart.id &&
          (!previewDirection || d.direction === previewDirection),
      ) ??
      symbolDrawings[0] ??
      null;

    const hasSignalGuide = Boolean(
      focusDrawing ||
        (activeSignalForChart &&
          activeSignalForChart.setupAvailable &&
          activeSignalForChart.dataStatus !== 'STALE' &&
          activeSignalForChart.dataStatus !== 'UNAVAILABLE' &&
          (activeSignalForChart.signal !== 'WAIT' ||
            Boolean(activeSignalForChart.hypotheticalDirection))),
    );

    // Active or Hypothetical Signal axis lines when Signals toggle is enabled
    if (toggles.signals && hasSignalGuide) {
      const isHyp = focusDrawing
        ? focusDrawing.isHypothetical
        : activeSignalForChart?.signal === 'WAIT';
      const focusDir =
        focusDrawing?.direction ??
        selectedScenario?.direction ??
        (activeSignalForChart?.signal === 'SELL' ? 'SELL' : 'BUY');
      const displayEntry = focusDrawing
        ? focusDrawing.entry
        : selectedScenario?.entryZone.optimal ?? activeSignalForChart!.entryZone.optimal;
      const displaySl = focusDrawing
        ? focusDrawing.stopLoss
        : selectedScenario?.stopLoss ?? activeSignalForChart!.stopLoss;
      const displayTp2 = focusDrawing
        ? focusDrawing.tp2
        : selectedScenario?.takeProfits.tp2 ?? activeSignalForChart!.takeProfits.tp2;

      const showHorizontalGuideLines = !toggles.positionTool;
      addedLines.push(
        series.createPriceLine({
          price: displayEntry,
          color: isHyp ? 'rgba(212, 175, 55, 0.7)' : '#D4AF37',
          lineWidth: isHyp ? 1 : 2,
          lineStyle: isHyp ? LineStyle.Dashed : LineStyle.Solid,
          lineVisible: showHorizontalGuideLines,
          axisLabelVisible: true,
          title: `${focusDir} ENTRY`,
        }),
      );
      addedLines.push(
        series.createPriceLine({
          price: displaySl,
          color: isHyp ? 'rgba(239, 68, 68, 0.55)' : '#EF4444',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          lineVisible: showHorizontalGuideLines,
          axisLabelVisible: true,
          title: isHyp ? `${focusDir} SL` : 'SL',
        }),
      );
      addedLines.push(
        series.createPriceLine({
          price: displayTp2,
          color: isHyp ? 'rgba(212, 175, 55, 0.55)' : '#16A34A',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          lineVisible: showHorizontalGuideLines,
          axisLabelVisible: true,
          title: isHyp ? `${focusDir} TP2` : 'TP2',
        }),
      );
    }

    priceLinesRef.current = addedLines;

    // Candle Markers (mapped onto active chart timeframe bars and deduplicated by bar timestamp)
    const markers: SeriesMarker<Time>[] = [];
    const usedTimes = new Set<number>();
    const viewTfSec = TIMEFRAME_SECONDS[timeframe] ?? 900;
    const findMappedBarTime = (anchorSec: number): number | null => {
      const exact = candles.find((c) => c.time === anchorSec);
      if (exact) return exact.time;
      const bucket = Math.floor(anchorSec / viewTfSec) * viewTfSec;
      const containing = candles.find(
        (c) => c.time === bucket || (c.time <= anchorSec && anchorSec < c.time + viewTfSec),
      );
      return containing?.time ?? null;
    };

    if (toggles.signals) {
      for (const drawing of symbolDrawings) {
        const mappedTime = findMappedBarTime(drawing.anchorTime);
        if (mappedTime === null || usedTimes.has(mappedTime)) continue;
        usedTimes.add(mappedTime);
        if (!drawing.isHypothetical) {
          const isBuy = drawing.direction === 'BUY';
          markers.push({
            time: mappedTime as Time,
            position: isBuy ? 'belowBar' : 'aboveBar',
            color: isBuy ? '#22C55E' : '#EF4444',
            shape: isBuy ? 'arrowUp' : 'arrowDown',
            text: `${drawing.direction} @ ${formatPrice(drawing.entry, meta.symbol)}`,
          });
        } else {
          markers.push({
            time: mappedTime as Time,
            position: 'aboveBar',
            color: '#E5C158',
            shape: 'circle',
            text: 'WAIT (HYP)',
          });
        }
      }
    }

    if (toggles.supportResistance && activeOverlays?.structureEvents) {
      for (const ev of activeOverlays.structureEvents) {
        if (!ev.time || usedTimes.has(ev.time)) continue;
        usedTimes.add(ev.time);
        const isBull = ev.label.toLowerCase().includes('bull');
        markers.push({
          time: ev.time as Time,
          position: isBull ? 'aboveBar' : 'belowBar',
          color: '#D4AF37',
          shape: 'circle',
          text: ev.type,
        });
      }
    }

    markers.sort((a, b) => Number(a.time) - Number(b.time));
    markerApi.setMarkers(markers);

    // SMC Shaded Zones (priority controls label de-confliction)
    const zoneBoxes: ChartZoneBox[] = [];

    if (toggles.orderBlocks && activeOverlays?.orderBlocks) {
      for (const z of activeOverlays.orderBlocks) {
        const isBull = z.type === 'OB_BULL';
        zoneBoxes.push({
          id: z.id,
          label: z.label,
          top: z.top,
          bottom: z.bottom,
          startTime: z.startTime,
          fillColor: isBull
            ? 'rgba(212, 175, 55, 0.13)'
            : 'rgba(244, 63, 94, 0.13)',
          borderColor: isBull
            ? 'rgba(212, 175, 55, 0.55)'
            : 'rgba(244, 63, 94, 0.55)',
          textColor: isBull ? '#FDE68A' : '#FDA4AF',
          priority: 3,
        });
      }
    }

    if (toggles.fairValueGaps && activeOverlays?.fairValueGaps) {
      for (const z of activeOverlays.fairValueGaps) {
        const isBull = z.type === 'FVG_BULL';
        zoneBoxes.push({
          id: z.id,
          label: z.mitigated ? `${z.label}·M` : z.label,
          top: z.top,
          bottom: z.bottom,
          startTime: z.startTime,
          fillColor: isBull
            ? 'rgba(34, 197, 94, 0.10)'
            : 'rgba(239, 68, 68, 0.10)',
          borderColor: isBull
            ? 'rgba(34, 197, 94, 0.42)'
            : 'rgba(239, 68, 68, 0.42)',
          textColor: isBull ? '#86EFAC' : '#FCA5A5',
          dashed: true,
          priority: z.mitigated ? 1 : 2,
        });
      }
    }

    if (toggles.liquidityZones && activeOverlays?.liquidityZones) {
      for (const z of activeOverlays.liquidityZones) {
        zoneBoxes.push({
          id: z.id,
          label: z.label,
          top: z.top,
          bottom: z.bottom,
          startTime: z.startTime,
          fillColor: 'rgba(56, 189, 248, 0.09)',
          borderColor: 'rgba(56, 189, 248, 0.45)',
          textColor: '#7DD3FC',
          dashed: true,
          priority: 2,
        });
      }
    }

    // Candle-Anchored Long / Short / Hypothetical Position Tool Boxes
    const positionBoxes: ChartPositionBox[] = toggles.positionTool
      ? symbolDrawings.map((d) => {
          const tfTag = d.originTimeframe !== timeframe ? ` [${d.originTimeframe}]` : '';
          const originTfSec = TIMEFRAME_SECONDS[d.originTimeframe] ?? 900;
          const boxOffsetSeconds = (d.boxOffsetBars ?? 0) * originTfSec;
          const rr1 = d.riskRewardTp1 || formatTargetRiskReward(d.entry, d.stopLoss, d.tp1);
          const rr2 = d.riskRewardTp2 || formatTargetRiskReward(d.entry, d.stopLoss, d.tp2);
          const rr3 = d.riskRewardTp3 || formatTargetRiskReward(d.entry, d.stopLoss, d.tp3);
          const entryFmt = formatPrice(d.entry, meta.symbol);
          const slFmt = formatPrice(d.stopLoss, meta.symbol);
          const tp1Fmt = formatPrice(d.tp1, meta.symbol);
          const tp2Fmt = formatPrice(d.tp2, meta.symbol);
          const tp3Fmt = formatPrice(d.tp3, meta.symbol);

          const entryDirLabel = `${d.direction} ENTRY`;
          const headerText = d.isHypothetical
            ? `${d.direction} HYPOTHETICAL · NOT ACTIVE${tfTag} · TP2 ${rr2}`
            : `${d.direction === 'BUY' ? 'BUY / LONG' : 'SELL / SHORT'}${tfTag} · TP2 ${rr2}`;
          const compactHeaderText = d.isHypothetical
            ? `${d.direction} HYPOTHETICAL`
            : `${d.direction === 'BUY' ? 'BUY / LONG' : 'SELL / SHORT'}${tfTag}`;

          const entryLabel = d.isHypothetical
            ? `${d.direction} ENTRY: ${entryFmt}`
            : `Entry: ${entryFmt}`;

          return {
            id: d.id,
            direction: d.direction,
            isHypothetical: d.isHypothetical,
            anchorTime: d.anchorTime,
            boxOffsetSeconds,
            durationSeconds: d.durationSeconds,
            originTimeframe: d.originTimeframe,
            entry: d.entry,
            stopLoss: d.stopLoss,
            tp1: d.tp1,
            tp2: d.tp2,
            tp3: d.tp3,
            riskReward: `TP2 ${rr2}`,
            headerText,
            compactHeaderText,
            entryText: entryLabel,
            compactEntryText: `${d.direction} ENTRY ${entryFmt}`,
            slText: `SL: ${slFmt}`,
            compactSlText: `SL ${slFmt}`,
            tp1Text: `TP 1: ${tp1Fmt}`,
            compactTp1Text: `TP1 ${tp1Fmt}`,
            tp2Text: `TP 2: ${tp2Fmt}`,
            compactTp2Text: `TP2 ${tp2Fmt}`,
            tp3Text: `TP 3: ${tp3Fmt}`,
            compactTp3Text: `TP3 ${tp3Fmt}`,
            focused: Boolean(d.isHypothetical && previewDirection && d.direction === previewDirection),
          };
        })
      : [];

    const hasFullscreenHud =
      activeFull && available && toggles.positionTool && Boolean(selectedDrawing);

    primitive.setOverlays(
      zoneBoxes,
      positionBoxes,
      candles,
      timeframe,
      selectedDrawingId,
      hasFullscreenHud,
    );
  }, [
    activeFull,
    activeOverlays,
    activeSignalForChart,
    available,
    candles,
    meta.symbol,
    previewDirection,
    selectedDrawing,
    selectedDrawingId,
    symbolDrawings,
    timeframe,
    toggles.fairValueGaps,
    toggles.liquidityZones,
    toggles.orderBlocks,
    toggles.positionTool,
    toggles.signals,
    toggles.supportResistance,
  ]);

  // Effect 4: Interactive Selection & Native-Coordinate Handle Dragging on Chart Canvas
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container || !hasCandles) return;

    const restoreChartInteraction = () => {
      if (!chartAliveRef.current || !chartRef.current) return;
      chartRef.current.applyOptions({
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: activeFullRef.current,
        },
        handleScale: {
          axisPressedMouseMove: {
            time: true,
            price: true,
          },
          axisDoubleClickReset: {
            time: true,
            price: true,
          },
          mouseWheel: true,
          pinch: true,
        },
      });
    };

    const scheduleAutoScaleSync = () => {
      window.requestAnimationFrame(() => {
        syncPriceAutoScaleState();
      });
    };

    const getMediaCoords = (ev: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      return {
        x: ev.clientX - rect.left,
        y: ev.clientY - rect.top,
        width: rect.width,
      };
    };

    const isInsideMainPane = (x: number, y: number): boolean => {
      if (!chartAliveRef.current || !chartRef.current) return true;
      try {
        const pane = chartRef.current.paneSize(0);
        if (pane.width > 0 && pane.height > 0) {
          return x >= 0 && x <= pane.width && y >= 0 && y <= pane.height;
        }
      } catch {
        // Fallback if paneSize unavailable
      }
      return true;
    };

    const onPointerDown = (ev: PointerEvent) => {
      // Multi-touch pinch: never hijack second finger or block native pinch-zoom
      if (!ev.isPrimary) {
        if (dragStateRef.current) {
          dragStateRef.current = null;
          restoreChartInteraction();
        }
        return;
      }

      if (!positionToolEnabledRef.current || !primitiveRef.current || !chartAliveRef.current) {
        return;
      }
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;

      const { x, y, width } = getMediaCoords(ev);
      // Do not intercept touches/drags on the right price scale, bottom time axis, or sub-panes
      if (!isInsideMainPane(x, y)) {
        return;
      }

      const hit = primitiveRef.current.hitTestPosition(
        x,
        y,
        width,
        ev.pointerType === 'touch',
      );

      if (!hit) {
        setSelectedDrawingId(null);
        return;
      }

      setSelectedDrawingId(hit.drawingId);

      if (hit.handle !== 'body') {
        dragStateRef.current = {
          drawingId: hit.drawingId,
          handle: hit.handle,
          startLogical: hit.startLogical,
          pointerId: ev.pointerId,
        };
        chartRef.current?.applyOptions({
          handleScroll: false,
          handleScale: false,
        });
        try {
          container.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore capture failures on synthetic events
        }
        ev.stopPropagation();
        ev.preventDefault();
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!chartAliveRef.current) return;
      const { x, y, width } = getMediaCoords(ev);
      const activeDrag = dragStateRef.current;

      if (activeDrag) {
        if (activeDrag.pointerId !== ev.pointerId) return;
        const drawing = symbolDrawingsRef.current.find(
          (d) => d.id === activeDrag.drawingId,
        );
        if (drawing) {
          if (activeDrag.handle === 'rightEdge') {
            const logical = chartRef.current?.timeScale().coordinateToLogical(x);
            if (logical !== null && logical !== undefined) {
              const updated = applyEditedDuration(
                drawing,
                Number(logical),
                activeDrag.startLogical,
                timeframeRef.current,
              );
              onUpdatePositionDrawingRef.current?.(updated);
            }
          } else {
            const price = candleSeriesRef.current?.coordinateToPrice(y);
            if (price !== null && price !== undefined) {
              const updated = applyEditedPriceLevel(
                drawing,
                activeDrag.handle,
                Number(price),
                metaRef.current.decimals,
              );
              onUpdatePositionDrawingRef.current?.(updated);
            }
          }
        }
        ev.stopPropagation();
        ev.preventDefault();
        return;
      }

      if (
        ev.pointerType === 'mouse' &&
        positionToolEnabledRef.current &&
        primitiveRef.current &&
        isInsideMainPane(x, y)
      ) {
        const hover = primitiveRef.current.hitTestPosition(x, y, width, false);
        if (!hover) {
          setDragCursor('default');
        } else if (hover.handle === 'rightEdge') {
          setDragCursor('ew-resize');
        } else if (hover.handle === 'body') {
          setDragCursor('pointer');
        } else {
          setDragCursor('ns-resize');
        }
      } else if (ev.pointerType === 'mouse') {
        setDragCursor('default');
      }
    };

    const onPointerUpOrCancel = (ev: PointerEvent) => {
      scheduleAutoScaleSync();
      if (!dragStateRef.current) return;
      if (dragStateRef.current.pointerId === ev.pointerId || ev.type === 'pointercancel') {
        dragStateRef.current = null;
        restoreChartInteraction();
        try {
          if (container.hasPointerCapture(ev.pointerId)) {
            container.releasePointerCapture(ev.pointerId);
          }
        } catch {
          // Ignore
        }
        ev.stopPropagation();
      }
    };

    container.addEventListener('pointerdown', onPointerDown, true);
    container.addEventListener('pointermove', onPointerMove, true);
    container.addEventListener('pointerup', onPointerUpOrCancel, true);
    container.addEventListener('pointercancel', onPointerUpOrCancel, true);
    container.addEventListener('touchend', scheduleAutoScaleSync);
    container.addEventListener('dblclick', scheduleAutoScaleSync);

    return () => {
      dragStateRef.current = null;
      restoreChartInteraction();
      container.removeEventListener('pointerdown', onPointerDown, true);
      container.removeEventListener('pointermove', onPointerMove, true);
      container.removeEventListener('pointerup', onPointerUpOrCancel, true);
      container.removeEventListener('pointercancel', onPointerUpOrCancel, true);
      container.removeEventListener('touchend', scheduleAutoScaleSync);
      container.removeEventListener('dblclick', scheduleAutoScaleSync);
    };
  }, [hasCandles, meta.symbol, timeframe]);

  const snap = hoverSnapshot ?? latestSnapshot;
  const badge = formatStreamBadge(streamStatus, freshness);
  const countdown = useMemo(
    () => (available && candles.length > 0 ? computeCandleCountdown({ nowMs, timeframe, candles }) : null),
    [available, candles, nowMs, timeframe],
  );
  const tzMeta = getTimezoneDisplayMeta(timezone);
  const tzOffset = getTimezoneOffsetLabel(timezone, nowMs);

  const showDetailsSheet = available && toggles.positionTool && Boolean(selectedDrawing);

  const renderPositionDetailsSheet = (isFloatingOverlay: boolean) => {
    if (!selectedDrawing) return null;
    const isBuy = selectedDrawing.direction === 'BUY';
    const entryTitle = isBuy ? 'BUY ENTRY' : 'SELL ENTRY';
    const rr1 =
      selectedDrawing.riskRewardTp1 ||
      formatTargetRiskReward(selectedDrawing.entry, selectedDrawing.stopLoss, selectedDrawing.tp1);
    const rr2 =
      selectedDrawing.riskRewardTp2 ||
      formatTargetRiskReward(selectedDrawing.entry, selectedDrawing.stopLoss, selectedDrawing.tp2);
    const rr3 =
      selectedDrawing.riskRewardTp3 ||
      formatTargetRiskReward(selectedDrawing.entry, selectedDrawing.stopLoss, selectedDrawing.tp3);

    const statusTextClass = selectedDrawing.isHypothetical
      ? isBuy
        ? 'text-[#E5C158]'
        : 'text-[#FDE68A]'
      : isBuy
        ? 'text-[#22C55E]'
        : 'text-[#EF4444]';

    return (
      <section
        aria-label="Selected position details"
        className={
          isFloatingOverlay
            ? 'pointer-events-auto absolute bottom-9 left-2 right-16 sm:bottom-9 sm:left-3 sm:right-20 z-20 max-h-[38%] overflow-y-auto rounded-xl border border-[#D4AF37]/45 bg-[#060709]/94 px-3.5 py-2.5 text-xs backdrop-blur-md shadow-2xl'
            : 'w-full rounded-xl border border-[#1A1F2B] bg-[#0A0C10] px-3.5 py-2.5 text-xs'
        }
      >
        {/* Compact Always-Visible Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className={`font-mono text-[11px] font-bold tracking-wide ${statusTextClass}`}>
              {selectedDrawing.isHypothetical
                ? `${selectedDrawing.direction} HYPOTHETICAL · NOT ACTIVE`
                : `${selectedDrawing.direction === 'BUY' ? 'BUY / LONG' : 'SELL / SHORT'}`}
            </span>

            {siblingDrawings.length > 1 && (
              <div
                role="group"
                aria-label="Switch hypothetical scenario"
                className="inline-flex items-center rounded-md border border-[#1E2430] bg-[#060709] p-0.5"
              >
                {siblingDrawings.map((sib) => {
                  const active = sib.id === selectedDrawing.id;
                  const sibBuy = sib.direction === 'BUY';
                  return (
                    <button
                      key={sib.id}
                      type="button"
                      onClick={() => setSelectedDrawingId(sib.id)}
                      className={`min-h-[26px] rounded px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                        active
                          ? sibBuy
                            ? 'bg-[#D4AF37]/20 text-[#E5C158]'
                            : 'bg-[#FBBF24]/20 text-[#FDE68A]'
                          : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                      }`}
                    >
                      {sib.direction} HYP
                    </button>
                  );
                })}
              </div>
            )}

            {/* Quick single-line readout shown immediately even when collapsed on iPhone */}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] tabular-nums">
              <span className="text-[#FDE68A]">
                <span className="text-[10px] text-[#9CA3AF]">{entryTitle} </span>
                {formatPrice(selectedDrawing.entry, meta.symbol)}
              </span>
              {!detailsExpanded && (
                <>
                  <span className="text-[#FCA5A5]">
                    <span className="text-[10px] text-[#9CA3AF]">SL </span>
                    {formatPrice(selectedDrawing.stopLoss, meta.symbol)}
                  </span>
                  <span className="text-[#86EFAC]">
                    <span className="text-[10px] text-[#9CA3AF]">TP2 </span>
                    {formatPrice(selectedDrawing.tp2, meta.symbol)}
                  </span>
                  <span className="text-[#E5C158]">R:R {rr2}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDetailsExpanded((v) => !v)}
              aria-expanded={detailsExpanded}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#1E2430] bg-[#060709] px-2.5 py-1 text-[10px] font-semibold text-[#D1D5DB] hover:border-[#D4AF37]/50 hover:text-[#E5C158]"
            >
              <span>{detailsExpanded ? 'Hide' : 'Levels'}</span>
              {detailsExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {selectedDrawing.manuallyAdjusted && onResetPositionDrawing && (
              <button
                type="button"
                onClick={() => onResetPositionDrawing(selectedDrawing.id)}
                title="Reset levels to original AI analysis"
                className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2.5 py-1 text-[10px] font-semibold text-[#E5C158] hover:bg-[#D4AF37]/20"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            )}

            {onDeletePositionDrawing && (
              <button
                type="button"
                onClick={() => {
                  onDeletePositionDrawing(selectedDrawing.id);
                  setSelectedDrawingId(null);
                }}
                title="Remove position drawing from chart"
                className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-2.5 py-1 text-[10px] font-semibold text-[#FCA5A5] hover:bg-[#EF4444]/20"
              >
                <Trash2 className="h-3 w-3" />
                <span>Remove</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedDrawingId(null)}
              aria-label="Close position details"
              title="Close"
              className="inline-flex min-h-[30px] min-w-[30px] items-center justify-center rounded-md border border-[#1E2430] bg-[#060709] text-[#9CA3AF] hover:text-[#F3F4F6]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Collapsible Hairline Level Grid (Zero Nested Box Borders) */}
        {detailsExpanded && (
          <div className="mt-2.5 grid grid-cols-3 gap-x-4 gap-y-2.5 border-t border-[#161B24] pt-2.5 font-mono text-[11px] tabular-nums sm:grid-cols-6">
            <div>
              <div className="font-sans text-[10px] text-[#9CA3AF]">{entryTitle}</div>
              <div className="mt-0.5 font-semibold text-[#FDE68A]">
                {formatPrice(selectedDrawing.entry, meta.symbol)}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-[#9CA3AF]">Stop Loss</div>
              <div className="mt-0.5 font-semibold text-[#FCA5A5]">
                {formatPrice(selectedDrawing.stopLoss, meta.symbol)}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-[#9CA3AF]">
                TP1 <span className="font-mono text-[#6B7280]">{rr1}</span>
              </div>
              <div className="mt-0.5 font-semibold text-[#86EFAC]">
                {formatPrice(selectedDrawing.tp1, meta.symbol)}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-[#9CA3AF]">
                TP2 <span className="font-mono text-[#6B7280]">{rr2}</span>
              </div>
              <div className="mt-0.5 font-semibold text-[#86EFAC]">
                {formatPrice(selectedDrawing.tp2, meta.symbol)}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-[#9CA3AF]">
                TP3 <span className="font-mono text-[#6B7280]">{rr3}</span>
              </div>
              <div className="mt-0.5 font-semibold text-[#86EFAC]">
                {formatPrice(selectedDrawing.tp3, meta.symbol)}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-[#9CA3AF]">
                R:R · [{selectedDrawing.originTimeframe}]
              </div>
              <div className="mt-0.5 truncate font-semibold text-[#E5C158]">
                {rr2}
              </div>
              <div className="truncate text-[9px] text-[#6B7280]">
                {formatDateTimeInTimezone(selectedDrawing.anchorTime * 1000, timezone)}
              </div>
            </div>
          </div>
        )}
      </section>
    );
  };

  return (
    <div
      className={
        chartOnly
          ? 'fixed inset-0 z-50 flex h-[100dvh] w-full flex-col overflow-hidden overscroll-none bg-[#060709] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]'
          : 'flex w-full flex-col gap-2'
      }
    >
      {chartOnly && (
        <header
          aria-label="Chart only controls"
          className="shrink-0 border-b border-[#D4AF37]/35 bg-[#080A0E] px-2.5 py-1.5 sm:px-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
              {/* Compact Symbol Selector */}
              <div ref={chartOnlySymbolRef} className="relative">
                <button
                  type="button"
                  onClick={() => setChartOnlySymbolOpen((v) => !v)}
                  aria-haspopup="listbox"
                  aria-expanded={chartOnlySymbolOpen}
                  aria-label="Select symbol in chart only mode"
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-[#D4AF37]/45 bg-[#0C0F14] px-2.5 py-1 text-xs font-extrabold tracking-wide text-[#F9FAFB] transition-colors hover:border-[#E5C158] focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
                >
                  <span className="font-display text-[#E5C158]">{meta.symbol}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[#D4AF37]" />
                </button>

                {chartOnlySymbolOpen && (
                  <div
                    role="listbox"
                    aria-label="Chart Only Market Symbol"
                    className="absolute top-full left-0 z-50 mt-1 w-[240px] rounded-xl border border-[#D4AF37]/45 bg-[#080A0E] p-1 shadow-2xl"
                  >
                    {MARKETS_LIST.map((m) => {
                      const selected = m.symbol === meta.symbol;
                      return (
                        <button
                          key={m.symbol}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            onSelectSymbol?.(m.symbol);
                            setChartOnlySymbolOpen(false);
                          }}
                          className={`flex min-h-[36px] w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                            selected
                              ? 'bg-[#D4AF37]/15 text-[#E5C158]'
                              : 'text-[#D1D5DB] hover:bg-[#12161F]'
                          }`}
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-[#F9FAFB]">{m.symbol}</span>{' '}
                            <span className="text-[10px] text-[#9CA3AF]">· {m.category}</span>
                          </div>
                          {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#E5C158]" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Live Market Price & Candle Countdown */}
              {available && latestSnapshot && (() => {
                const barDiff = latestSnapshot.close - latestSnapshot.open;
                const barUp = barDiff >= 0;
                return (
                  <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
                    <span className={`font-bold ${barUp ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {formatPrice(latestSnapshot.close, meta.symbol)}
                    </span>
                    <span className={`hidden text-[10px] sm:inline ${barUp ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {formatSignedChange(barDiff, meta.decimals)}
                    </span>
                  </div>
                );
              })()}

              <span className={`font-mono text-[10px] font-semibold ${badge.colorClass}`}>
                {badge.label}
              </span>

              {countdown && (
                <span
                  className={`inline-flex items-center gap-1 font-mono text-[10px] font-semibold tabular-nums ${
                    countdown.barState === 'FORMING' ? 'text-[#E5C158]' : 'text-[#9CA3AF]'
                  }`}
                >
                  <Clock className="h-3 w-3" />
                  <span>
                    {countdown.barState === 'FORMING'
                      ? `${countdown.formatted}`
                      : `Closed · ${countdown.formatted}`}
                  </span>
                </span>
              )}

              {/* Desktop / Large Tablet Timeframe Selector */}
              <div
                role="group"
                aria-label="Chart Only Timeframes"
                className="hidden items-center gap-1 md:flex"
              >
                {TIMEFRAMES.map((tf) => {
                  const active = tf === timeframe;
                  return (
                    <button
                      key={tf}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSelectTimeframe?.(tf)}
                      className={`min-h-[28px] rounded border px-2 py-0.5 font-mono text-[11px] font-bold transition-colors ${
                        active
                          ? 'border-[#E5C158] bg-[#D4AF37]/20 text-[#FDE68A]'
                          : 'border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] hover:border-[#D4AF37]/45 hover:text-[#F9FAFB]'
                      }`}
                    >
                      {tf}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right Action Controls: Zoom, Auto Price Scale, Crosshair Mode & Close */}
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => handleZoomStep(1.28)}
                aria-label="Zoom out chart"
                title="Zoom Out"
                className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-md border border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] transition-colors hover:border-[#D4AF37]/50 hover:text-[#E5C158]"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleZoomStep(0.78)}
                aria-label="Zoom in chart"
                title="Zoom In"
                className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-md border border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] transition-colors hover:border-[#D4AF37]/50 hover:text-[#E5C158]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleTogglePriceAutoScale}
                aria-pressed={priceAutoScale}
                aria-label={
                  priceAutoScale
                    ? 'Switch to manual vertical price scroll'
                    : 'Reset to auto price scale'
                }
                title={
                  priceAutoScale
                    ? 'Auto Price Scale (tap or drag price axis for manual vertical scroll)'
                    : 'Manual Price Scale (tap to reset Auto scale)'
                }
                className={`inline-flex min-h-[34px] items-center justify-center rounded-md border px-2 py-1 font-mono text-[11px] font-bold transition-colors ${
                  priceAutoScale
                    ? 'border-[#E5C158] bg-[#D4AF37]/20 text-[#FDE68A]'
                    : 'border-[#1E2430] bg-[#0B0D12] text-[#9CA3AF] hover:border-[#D4AF37]/50 hover:text-[#E5C158]'
                }`}
              >
                Auto
              </button>
              <button
                type="button"
                onClick={() => setMagnetCrosshair((v) => !v)}
                aria-pressed={magnetCrosshair}
                aria-label={
                  magnetCrosshair
                    ? 'Switch to free crosshair'
                    : 'Switch to magnet OHLC crosshair'
                }
                title={magnetCrosshair ? 'Crosshair: Magnet (OHLC)' : 'Crosshair: Normal'}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                  magnetCrosshair
                    ? 'border-[#E5C158] bg-[#D4AF37]/20 text-[#FDE68A]'
                    : 'border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] hover:border-[#D4AF37]/50 hover:text-[#E5C158]'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">
                  {magnetCrosshair ? 'Magnet' : 'Crosshair'}
                </span>
              </button>
              <button
                type="button"
                onClick={handleExitChartOnlyClick}
                aria-label="Close Chart Only mode"
                title="Close Chart Only (Esc)"
                className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-2.5 py-1 text-xs font-bold text-[#FDE68A] transition-colors hover:bg-[#D4AF37]/25 focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
              >
                <X className="h-3.5 w-3.5" />
                <span>Close</span>
              </button>
            </div>
          </div>

          {/* Mobile / Tablet Scrollable Timeframes Row (sits above chart canvas, never overlaps candles) */}
          <div
            role="group"
            aria-label="Mobile Chart Only Timeframes"
            className="mt-1.5 flex items-center gap-1 overflow-x-auto pb-0.5 md:hidden"
          >
            {TIMEFRAMES.map((tf) => {
              const active = tf === timeframe;
              return (
                <button
                  key={tf}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectTimeframe?.(tf)}
                  className={`min-h-[30px] shrink-0 rounded border px-2.5 py-0.5 font-mono text-[11px] font-bold transition-colors ${
                    active
                      ? 'border-[#E5C158] bg-[#D4AF37]/20 text-[#FDE68A]'
                      : 'border-[#1E2430] bg-[#0B0D12] text-[#D1D5DB] hover:border-[#D4AF37]/45 hover:text-[#F9FAFB]'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>
        </header>
      )}

      <div
        ref={wrapperRef}
        className={
          chartOnly
            ? 'relative flex min-h-0 flex-1 w-full flex-col overflow-hidden bg-[#060709]'
            : cssFullscreen
              ? 'fixed inset-0 z-50 flex flex-col overflow-hidden overscroll-none bg-[#060709]'
              : 'relative flex h-[440px] sm:h-[540px] lg:h-[630px] w-full flex-col overflow-hidden rounded-xl border border-[#D4AF37]/45 bg-[#060709] shadow-[0_0_24px_rgba(212,175,55,0.06)]'
        }
      >
        {/* Top-Left Reference-Grade OHLCV, Countdown & Indicator Legend */}
        <div
          className={`pointer-events-none absolute top-2 left-3 z-10 flex flex-col gap-0.5 font-mono tabular-nums ${
            !chartOnly && !activeFull && onEnterChartOnly ? 'right-36 sm:right-48' : 'right-14'
          }`}
        >
          {!chartOnly && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] sm:text-xs">
              <span className="font-bold text-[#E5C158]">
                {meta.symbol} · {timeframe}
              </span>
              <span className={`font-semibold ${badge.colorClass}`}>{badge.label}</span>
              {countdown && (
                <span
                  className={`inline-flex items-center gap-1 font-semibold ${
                    countdown.barState === 'FORMING' ? 'text-[#E5C158]' : 'text-[#9CA3AF]'
                  }`}
                >
                  <Clock className="h-3 w-3" />
                  <span>
                    {countdown.barState === 'FORMING'
                      ? `${countdown.formatted} Left`
                      : `Closed · Next ${countdown.formatted}`}
                  </span>
                </span>
              )}
              <span className="hidden text-[10px] text-[#6B7280] md:inline">
                {tzMeta.shortLabel} ({tzOffset})
              </span>
              {analyzing && (
                <span className="font-bold text-[#E5C158]">
                  · ANALYZING LIVE SNAPSHOT...
                </span>
              )}
            </div>
          )}

          {available && snap && (() => {
            const barDiff = snap.close - snap.open;
            const barPct = snap.open !== 0 ? (barDiff / snap.open) * 100 : 0;
            const barUp = barDiff >= 0;
            return (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] sm:text-[11px]">
                {hoverSnapshot && (
                  <span className="text-[#9CA3AF]">
                    BAR {formatDateTimeInTimezone(snap.time * 1000, timezone)}
                  </span>
                )}
                <span className="text-[#9CA3AF]">
                  O <span className="text-[#F3F4F6]">{formatPrice(snap.open, meta.symbol)}</span>
                </span>
                <span className="text-[#9CA3AF]">
                  H <span className="text-[#F3F4F6]">{formatPrice(snap.high, meta.symbol)}</span>
                </span>
                <span className="text-[#9CA3AF]">
                  L <span className="text-[#F3F4F6]">{formatPrice(snap.low, meta.symbol)}</span>
                </span>
                <span className="text-[#9CA3AF]">
                  C{' '}
                  <span className={barUp ? 'font-semibold text-[#22C55E]' : 'font-semibold text-[#EF4444]'}>
                    {formatPrice(snap.close, meta.symbol)}
                  </span>
                </span>
                <span className={barUp ? 'font-semibold text-[#22C55E]' : 'font-semibold text-[#EF4444]'}>
                  {formatSignedChange(barDiff, meta.decimals)} ({formatSignedChange(barPct, 2)}%)
                </span>
                {toggles.ema20 && snap.ema20 !== undefined && (
                  <span className="hidden sm:inline text-[#E5C158]">
                    EMA20 {formatPrice(snap.ema20, meta.symbol)}
                  </span>
                )}
                {toggles.ema50 && snap.ema50 !== undefined && (
                  <span className="hidden sm:inline text-[#38BDF8]">
                    EMA50 {formatPrice(snap.ema50, meta.symbol)}
                  </span>
                )}
                {toggles.ema200 && snap.ema200 !== undefined && (
                  <span className="hidden md:inline text-[#A855F7]">
                    EMA200 {formatPrice(snap.ema200, meta.symbol)}
                  </span>
                )}
                {showRsiPane && snap.rsi !== undefined && (
                  <span className="text-[#D4AF37]">RSI {snap.rsi.toFixed(1)}</span>
                )}
              </div>
            );
          })()}
        </div>

        {/* Data Integrity Warning Strip (when malformed/duplicate/revised candles detected) */}
        {integrityWarnings && integrityWarnings.length > 0 && (
          <div className="pointer-events-none absolute bottom-9 left-3 right-16 z-10 rounded border border-[#F97316]/50 bg-[#07090D]/92 px-2.5 py-1 text-[10px] text-[#FDBA74]">
            Data Integrity: {integrityWarnings.join(' ')}
          </div>
        )}

        {/* Fullscreen / Chart-Only Floating Position Details Strip */}
        {activeFull && showDetailsSheet && renderPositionDetailsSheet(true)}

        {/* Top-Right Standard / Fullscreen View Actions */}
        {!chartOnly && (
          <div className="absolute top-2 right-2 z-20 flex items-center gap-1.5">
            {activeFull && (
              <>
                <button
                  type="button"
                  onClick={() => handleZoomStep(1.28)}
                  aria-label="Zoom out chart"
                  title="Zoom Out"
                  className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-[#1E2430] bg-[#0A0C10]/90 text-[#D1D5DB] transition-colors hover:border-[#D4AF37]/60 hover:text-[#E5C158] focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomStep(0.78)}
                  aria-label="Zoom in chart"
                  title="Zoom In"
                  className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-[#1E2430] bg-[#0A0C10]/90 text-[#D1D5DB] transition-colors hover:border-[#D4AF37]/60 hover:text-[#E5C158] focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
                >
                  <Plus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleTogglePriceAutoScale}
                  aria-pressed={priceAutoScale}
                  aria-label={
                    priceAutoScale
                      ? 'Switch to manual vertical price scroll'
                      : 'Reset to auto price scale'
                  }
                  title={
                    priceAutoScale
                      ? 'Auto Price Scale'
                      : 'Manual Price Scale (tap to reset Auto scale)'
                  }
                  className={`flex min-h-[38px] items-center justify-center rounded-lg border px-2.5 font-mono text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-[#D4AF37] ${
                    priceAutoScale
                      ? 'border-[#E5C158] bg-[#D4AF37]/20 text-[#FDE68A]'
                      : 'border-[#1E2430] bg-[#0A0C10]/90 text-[#9CA3AF] hover:border-[#D4AF37]/60 hover:text-[#E5C158]'
                  }`}
                >
                  Auto
                </button>
              </>
            )}
            {onEnterChartOnly && !activeFull && (
              <button
                type="button"
                onClick={handleEnterChartOnlyClick}
                aria-label="Open Chart Only mode"
                title="Dedicated Chart Only View"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D4AF37]/50 bg-[#0A0C10]/92 px-2.5 py-1 text-[11px] font-bold tracking-wide text-[#E5C158] transition-colors hover:border-[#E5C158] hover:bg-[#D4AF37]/15 focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
              >
                <CandlestickChart className="h-3.5 w-3.5 shrink-0" />
                <span>CHART ONLY</span>
              </button>
            )}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={activeFull ? 'Exit fullscreen chart' : 'Enter fullscreen chart'}
              title={activeFull ? 'Exit Fullscreen' : 'Fullscreen Chart'}
              className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-[#1E2430] bg-[#0A0C10]/90 text-[#9CA3AF] transition-colors hover:border-[#D4AF37]/60 hover:text-[#E5C158] focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
            >
              {activeFull ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
          </div>
        )}

        {/* Chart Canvas OR Unavailable / Loading State */}
        {loading && candles.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <RefreshCw className="h-6 w-6 animate-spin text-[#D4AF37]" />
            <p className="text-sm font-medium text-[#E5E7EB]">
              Connecting to Twelve Data feed for {meta.symbol} ({timeframe})
            </p>
          </div>
        ) : !available || candles.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 text-[#EF4444]">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <div className="max-w-md space-y-1.5">
              <h3 className="text-base font-semibold tracking-tight text-[#F3F4F6]">
                LIVE DATA UNAVAILABLE
              </h3>
              <p className="text-sm text-[#9CA3AF]">
                {error?.message ??
                  'Real-time and historical market candles could not be retrieved from Twelve Data. No synthetic prices or simulated candles are displayed.'}
              </p>
              {error?.code === 'MISSING_API_KEY' && (
                <p className="pt-1 text-xs text-[#D4AF37]">
                  Configure <span className="font-mono">TWELVE_DATA_API_KEY</span> in Settings &gt; Secrets to enable live market feeds.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#12161F] px-4 py-2 text-xs font-semibold text-[#E5C158] transition-colors hover:bg-[#D4AF37]/15 focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Connection
            </button>
          </div>
        ) : (
          <div
            ref={chartContainerRef}
            style={{ cursor: dragCursor }}
            className={`min-h-0 min-w-0 h-full w-full flex-1 select-none ${
              activeFull ? 'touch-none' : '[touch-action:pan-y_pinch-zoom]'
            }`}
          />
        )}
      </div>

      {/* Standard View: Compact Collapsible Below-Chart Position Details Sheet (Zero Candlestick Obstruction) */}
      {!activeFull && showDetailsSheet && renderPositionDetailsSheet(false)}
    </div>
  );
}
