import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { Candle, Timeframe } from '../shared/types';
import {
  getViewportReserves,
  placeHeaderBanner,
  placePriceLevelLabel,
  placeSmcZoneLabel,
  type ScreenRect,
} from '../lib/positionLabelLayout';
import {
  resolveDrawingXSpan,
  type EditablePriceHandle,
  type HorizontalAnchorResult,
} from '../lib/positionTool';

export interface ChartZoneBox {
  id: string;
  label: string;
  top: number;
  bottom: number;
  startTime: number;
  fillColor: string;
  borderColor: string;
  textColor: string;
  dashed?: boolean;
  priority?: number;
}

export interface ChartPositionBox {
  id: string;
  direction: 'BUY' | 'SELL';
  isHypothetical: boolean;
  anchorTime: number;
  boxOffsetSeconds: number;
  durationSeconds: number;
  originTimeframe: Timeframe;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: string;
  headerText: string;
  compactHeaderText: string;
  entryText: string;
  compactEntryText: string;
  slText: string;
  compactSlText: string;
  tp1Text: string;
  compactTp1Text: string;
  tp2Text: string;
  compactTp2Text: string;
  tp3Text: string;
  compactTp3Text: string;
  focused?: boolean;
}

export type PositionHitHandle = EditablePriceHandle | 'rightEdge' | 'body';

export interface PositionHitResult {
  drawingId: string;
  handle: PositionHitHandle;
  startLogical: number;
}

interface ResolvedBoxGeometry {
  pos: ChartPositionBox;
  span: HorizontalAnchorResult;
  yEntry: number;
  ySl: number;
  yTp1: number | null;
  yTp2: number | null;
  yTp3: number;
  isSelected: boolean;
}

function collectVisibleCandleObstacles(
  candles: Candle[],
  chart: IChartApiBase<Time>,
  series: ISeriesApi<SeriesType, Time>,
  viewportWidth: number,
  viewportHeight: number,
): ScreenRect[] {
  if (candles.length === 0) return [];
  const timeScale = chart.timeScale();
  const visibleLogical = timeScale.getVisibleLogicalRange();
  const fromIdx = visibleLogical ? Math.max(0, Math.floor(visibleLogical.from) - 1) : 0;
  const toIdx = visibleLogical
    ? Math.min(candles.length - 1, Math.ceil(visibleLogical.to) + 1)
    : candles.length - 1;

  // Estimate half candle body width from spacing between visible bars
  let barSpacing = 8;
  if (toIdx > fromIdx) {
    const xA = timeScale.logicalToCoordinate(fromIdx as Logical);
    const xB = timeScale.logicalToCoordinate((fromIdx + 1) as Logical);
    if (xA !== null && xB !== null && xB > xA) {
      barSpacing = xB - xA;
    }
  }
  const halfBody = Math.max(2.5, Math.min(9, barSpacing * 0.38));

  const rects: ScreenRect[] = [];
  for (let i = fromIdx; i <= toIdx; i++) {
    const c = candles[i];
    const cx = timeScale.timeToCoordinate(c.time as Time);
    if (cx === null || cx < -12 || cx > viewportWidth + 12) continue;
    const yH = series.priceToCoordinate(c.high);
    const yL = series.priceToCoordinate(c.low);
    if (yH === null || yL === null) continue;
    const top = Math.max(0, Math.min(yH, yL) - 2);
    const bottom = Math.min(viewportHeight, Math.max(yH, yL) + 2);
    rects.push({
      x1: cx - halfBody - 2,
      y1: top,
      x2: cx + halfBody + 2,
      y2: bottom,
    });
  }
  return rects;
}

function resolveVisiblePositions(
  positionBoxes: ChartPositionBox[],
  candles: Candle[],
  viewTimeframe: Timeframe,
  selectedDrawingId: string | null,
  chart: IChartApiBase<Time>,
  series: ISeriesApi<SeriesType, Time>,
  widthMedia: number,
  heightMedia: number,
): ResolvedBoxGeometry[] {
  const timeScale = chart.timeScale();
  const coordAdapter = {
    timeToCoordinate: (t: number) => timeScale.timeToCoordinate(t as Time),
    logicalToCoordinate: (l: number) => timeScale.logicalToCoordinate(l as Logical),
  };

  const ordered = [...positionBoxes].sort((a, b) => {
    const aScore = (a.id === selectedDrawingId ? 2 : 0) + (a.focused ? 1 : 0);
    const bScore = (b.id === selectedDrawingId ? 2 : 0) + (b.focused ? 1 : 0);
    return aScore - bScore;
  });

  const resolved: ResolvedBoxGeometry[] = [];
  for (const pos of ordered) {
    const span = resolveDrawingXSpan({
      anchorTime: pos.anchorTime,
      durationSeconds: pos.durationSeconds,
      boxOffsetSeconds: pos.boxOffsetSeconds,
      candles,
      viewTimeframe,
      viewportWidthMedia: widthMedia,
      coords: coordAdapter,
    });
    if (!span || !span.isOnScreen) continue;

    const yEntry = series.priceToCoordinate(pos.entry);
    const ySl = series.priceToCoordinate(pos.stopLoss);
    const yTp1 = series.priceToCoordinate(pos.tp1);
    const yTp2 = series.priceToCoordinate(pos.tp2);
    const yTp3 = series.priceToCoordinate(pos.tp3);
    if (yEntry === null || ySl === null || yTp3 === null) continue;

    const rawTop = Math.min(yEntry, ySl, yTp3);
    const rawBottom = Math.max(yEntry, ySl, yTp3);
    if (rawBottom < -30 || rawTop > heightMedia + 30) continue;

    resolved.push({
      pos,
      span,
      yEntry,
      ySl,
      yTp1,
      yTp2,
      yTp3,
      isSelected: pos.id === selectedDrawingId,
    });
  }
  return resolved;
}

/**
 * Bottom Pane Renderer (underneath candlesticks):
 * Draws transparent SMC zones, transparent green/red or dashed yellow hypothetical fills,
 * dashed candle anchor stems, and crisp Entry/SL/TP lines without ever obscuring candles.
 */
class SmcZonesBottomRenderer implements IPrimitivePaneRenderer {
  private _zones: ChartZoneBox[];
  private _positionBoxes: ChartPositionBox[];
  private _candles: Candle[];
  private _viewTimeframe: Timeframe;
  private _selectedDrawingId: string | null;
  private _chart: IChartApiBase<Time>;
  private _series: ISeriesApi<SeriesType, Time>;

  constructor(
    zones: ChartZoneBox[],
    positionBoxes: ChartPositionBox[],
    candles: Candle[],
    viewTimeframe: Timeframe,
    selectedDrawingId: string | null,
    chart: IChartApiBase<Time>,
    series: ISeriesApi<SeriesType, Time>,
  ) {
    this._zones = zones;
    this._positionBoxes = positionBoxes;
    this._candles = candles;
    this._viewTimeframe = viewTimeframe;
    this._selectedDrawingId = selectedDrawingId;
    this._chart = chart;
    this._series = series;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    if (this._zones.length === 0 && this._positionBoxes.length === 0) return;

    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hRatio = scope.horizontalPixelRatio;
      const vRatio = scope.verticalPixelRatio;
      const widthMedia = scope.mediaSize.width;
      const heightMedia = scope.mediaSize.height;
      const timeScale = this._chart.timeScale();
      const visibleRange = timeScale.getVisibleRange();

      const maxBitmapW = Math.round(widthMedia * hRatio);
      const maxBitmapH = Math.round(heightMedia * vRatio);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, maxBitmapW, maxBitmapH);
      ctx.clip();

      // 1. SMC Zones (fills + outlines only; labels render in TopRenderer)
      const orderedZones = [...this._zones].sort(
        (a, b) => (b.priority ?? 1) - (a.priority ?? 1),
      );
      for (const zone of orderedZones) {
        const yTopMedia = this._series.priceToCoordinate(zone.top);
        const yBottomMedia = this._series.priceToCoordinate(zone.bottom);
        if (yTopMedia === null || yBottomMedia === null) continue;

        let xStartMedia: number | null = timeScale.timeToCoordinate(
          zone.startTime as Time,
        );
        if (xStartMedia === null) {
          if (visibleRange && Number(visibleRange.from) >= zone.startTime) {
            xStartMedia = 0;
          } else {
            continue;
          }
        }

        const x1 = Math.max(0, Math.round(xStartMedia * hRatio));
        const x2 = Math.round((widthMedia - 8) * hRatio);
        if (x2 <= x1 + 4) continue;

        const topPx = Math.round(Math.min(yTopMedia, yBottomMedia) * vRatio);
        const bottomPx = Math.round(Math.max(yTopMedia, yBottomMedia) * vRatio);
        const heightBoxPx = Math.max(Math.round(3 * vRatio), bottomPx - topPx);

        ctx.fillStyle = zone.fillColor;
        ctx.fillRect(x1, topPx, x2 - x1, heightBoxPx);

        ctx.strokeStyle = zone.borderColor;
        ctx.lineWidth = Math.max(1, Math.round(1 * hRatio));
        ctx.setLineDash(
          zone.dashed ? [Math.round(4 * hRatio), Math.round(4 * hRatio)] : [],
        );
        ctx.strokeRect(x1 + 0.5, topPx + 0.5, x2 - x1 - 1, heightBoxPx - 1);
      }

      // 2. Position Tool Boxes (fills + level lines underneath candles)
      const resolved = resolveVisiblePositions(
        this._positionBoxes,
        this._candles,
        this._viewTimeframe,
        this._selectedDrawingId,
        this._chart,
        this._series,
        widthMedia,
        heightMedia,
      );

      for (const item of resolved) {
        const { pos, span, yEntry, ySl, yTp1, yTp2, yTp3, isSelected } = item;
        const xAnchorPx = Math.round(span.xAnchor * hRatio);
        const xStartPx = Math.round(span.xStart * hRatio);
        const xEndPx = Math.round(span.xEnd * hRatio);
        const boxWidth = xEndPx - xStartPx;
        if (boxWidth < 6) continue;

        const yEntryPx = Math.round(yEntry * vRatio);
        const ySlPx = Math.round(ySl * vRatio);
        const yTp3Px = Math.round(yTp3 * vRatio);

        const profitTop = Math.min(yEntryPx, yTp3Px);
        const profitBottom = Math.max(yEntryPx, yTp3Px);
        const profitHeight = Math.max(2, profitBottom - profitTop);

        const riskTop = Math.min(yEntryPx, ySlPx);
        const riskBottom = Math.max(yEntryPx, ySlPx);
        const riskHeight = Math.max(2, riskBottom - riskTop);

        const isHyp = pos.isHypothetical;
        const isSellHyp = isHyp && pos.direction === 'SELL';

        // Clean, transparent zone fills so candlesticks remain 100% crisp
        if (!isHyp) {
          // Active BUY or SELL: green profit zone & red risk zone
          ctx.fillStyle = isSelected
            ? 'rgba(22, 163, 74, 0.30)'
            : 'rgba(22, 163, 74, 0.22)';
          ctx.fillRect(xStartPx, profitTop, boxWidth, profitHeight);

          ctx.fillStyle = isSelected
            ? 'rgba(220, 38, 38, 0.30)'
            : 'rgba(220, 38, 38, 0.22)';
          ctx.fillRect(xStartPx, riskTop, boxWidth, riskHeight);
        } else if (isSellHyp) {
          // SELL HYPOTHETICAL: distinct amber/rose dot-dash subtle fills
          ctx.fillStyle = isSelected
            ? 'rgba(245, 158, 11, 0.17)'
            : 'rgba(245, 158, 11, 0.10)';
          ctx.fillRect(xStartPx, profitTop, boxWidth, profitHeight);

          ctx.fillStyle = isSelected
            ? 'rgba(244, 63, 94, 0.14)'
            : 'rgba(244, 63, 94, 0.07)';
          ctx.fillRect(xStartPx, riskTop, boxWidth, riskHeight);
        } else {
          // BUY HYPOTHETICAL: warm gold/emerald-amber dashed subtle fills
          ctx.fillStyle = isSelected
            ? 'rgba(212, 175, 55, 0.18)'
            : 'rgba(212, 175, 55, 0.10)';
          ctx.fillRect(xStartPx, profitTop, boxWidth, profitHeight);

          ctx.fillStyle = isSelected
            ? 'rgba(249, 115, 22, 0.14)'
            : 'rgba(249, 115, 22, 0.07)';
          ctx.fillRect(xStartPx, riskTop, boxWidth, riskHeight);
        }

        // Borders (distinct dash patterns for BUY HYP vs SELL HYP)
        ctx.lineWidth = Math.max(1, Math.round((isSelected ? 2 : 1.35) * hRatio));
        if (!isHyp) {
          ctx.setLineDash([]);
          ctx.strokeStyle = isSelected ? 'rgba(74, 222, 128, 0.98)' : 'rgba(34, 197, 94, 0.88)';
          ctx.strokeRect(xStartPx + 0.5, profitTop + 0.5, boxWidth - 1, profitHeight - 1);

          ctx.strokeStyle = isSelected ? 'rgba(248, 113, 113, 0.98)' : 'rgba(239, 68, 68, 0.88)';
          ctx.strokeRect(xStartPx + 0.5, riskTop + 0.5, boxWidth - 1, riskHeight - 1);
        } else if (isSellHyp) {
          ctx.setLineDash([
            Math.round(7 * hRatio),
            Math.round(3 * hRatio),
            Math.round(2 * hRatio),
            Math.round(3 * hRatio),
          ]);
          ctx.strokeStyle = isSelected ? 'rgba(251, 191, 36, 0.95)' : 'rgba(245, 158, 11, 0.80)';
          ctx.strokeRect(xStartPx + 0.5, profitTop + 0.5, boxWidth - 1, profitHeight - 1);

          ctx.strokeStyle = isSelected ? 'rgba(251, 113, 133, 0.85)' : 'rgba(248, 113, 113, 0.65)';
          ctx.strokeRect(xStartPx + 0.5, riskTop + 0.5, boxWidth - 1, riskHeight - 1);
        } else {
          ctx.setLineDash([Math.round(5 * hRatio), Math.round(4 * hRatio)]);
          ctx.strokeStyle = isSelected ? 'rgba(253, 224, 71, 0.95)' : 'rgba(229, 193, 88, 0.84)';
          ctx.strokeRect(xStartPx + 0.5, profitTop + 0.5, boxWidth - 1, profitHeight - 1);

          ctx.strokeStyle = isSelected ? 'rgba(251, 146, 60, 0.85)' : 'rgba(251, 146, 60, 0.65)';
          ctx.strokeRect(xStartPx + 0.5, riskTop + 0.5, boxWidth - 1, riskHeight - 1);
        }

        // Dashed anchor stem connecting exact analyzed candle pin to lane box start
        if (xStartPx > xAnchorPx + Math.round(2 * hRatio)) {
          ctx.setLineDash([Math.round(3 * hRatio), Math.round(3 * hRatio)]);
          ctx.strokeStyle = isSellHyp
            ? 'rgba(251, 191, 36, 0.68)'
            : 'rgba(229, 193, 88, 0.72)';
          ctx.lineWidth = Math.max(1, Math.round(1.1 * hRatio));
          ctx.beginPath();
          ctx.moveTo(xAnchorPx, yEntryPx);
          ctx.lineTo(xStartPx, yEntryPx);
          ctx.stroke();
        }

        // Entry horizontal bar
        ctx.setLineDash(isHyp ? [Math.round(5 * hRatio), Math.round(3 * hRatio)] : []);
        ctx.strokeStyle = isSellHyp ? '#FBBF24' : '#E5C158';
        ctx.lineWidth = Math.max(1, Math.round((isSelected ? 1.8 : 1.35) * hRatio));
        ctx.beginPath();
        ctx.moveTo(xStartPx, yEntryPx);
        ctx.lineTo(xEndPx, yEntryPx);
        ctx.stroke();

        // Internal SL / TP1 / TP2 / TP3 horizontal lines
        const drawLevelLine = (yMedia: number | null, color: string, dashed: boolean) => {
          if (yMedia === null) return;
          const yPx = Math.round(yMedia * vRatio);
          if (yPx < -4 || yPx > maxBitmapH + 4) return;
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1, Math.round((isSelected ? 1.2 : 0.95) * hRatio));
          ctx.setLineDash(dashed ? [Math.round(4 * hRatio), Math.round(3 * hRatio)] : []);
          ctx.beginPath();
          ctx.moveTo(xStartPx, yPx);
          ctx.lineTo(xEndPx, yPx);
          ctx.stroke();
        };

        const tpLineColor = isHyp
          ? isSellHyp
            ? 'rgba(251, 191, 36, 0.70)'
            : 'rgba(229, 193, 88, 0.75)'
          : 'rgba(134, 239, 172, 0.78)';
        const slLineColor = isHyp ? 'rgba(251, 146, 60, 0.70)' : 'rgba(252, 165, 165, 0.78)';

        drawLevelLine(ySl, slLineColor, true);
        drawLevelLine(yTp1, tpLineColor, true);
        drawLevelLine(yTp2, tpLineColor, true);
        drawLevelLine(yTp3, tpLineColor, isHyp);
      }

      ctx.restore();
    });
  }
}

/**
 * Top Pane Renderer (above candles):
 * Runs smart 2D collision detection against visible candle bodies/wicks, top OHLC legend,
 * live price line, right price-scale margin, and previously placed pills so ZERO labels overlap.
 */
class SmcZonesTopRenderer implements IPrimitivePaneRenderer {
  private _zones: ChartZoneBox[];
  private _positionBoxes: ChartPositionBox[];
  private _candles: Candle[];
  private _viewTimeframe: Timeframe;
  private _selectedDrawingId: string | null;
  private _hasInspectorHud: boolean;
  private _chart: IChartApiBase<Time>;
  private _series: ISeriesApi<SeriesType, Time>;

  constructor(
    zones: ChartZoneBox[],
    positionBoxes: ChartPositionBox[],
    candles: Candle[],
    viewTimeframe: Timeframe,
    selectedDrawingId: string | null,
    hasInspectorHud: boolean,
    chart: IChartApiBase<Time>,
    series: ISeriesApi<SeriesType, Time>,
  ) {
    this._zones = zones;
    this._positionBoxes = positionBoxes;
    this._candles = candles;
    this._viewTimeframe = viewTimeframe;
    this._selectedDrawingId = selectedDrawingId;
    this._hasInspectorHud = hasInspectorHud;
    this._chart = chart;
    this._series = series;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    if (this._zones.length === 0 && this._positionBoxes.length === 0) return;

    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hRatio = scope.horizontalPixelRatio;
      const vRatio = scope.verticalPixelRatio;
      const widthMedia = scope.mediaSize.width;
      const heightMedia = scope.mediaSize.height;
      const timeScale = this._chart.timeScale();
      const visibleRange = timeScale.getVisibleRange();

      const maxBitmapW = Math.round(widthMedia * hRatio);
      const maxBitmapH = Math.round(heightMedia * vRatio);
      const isNarrow = widthMedia < 560;
      const fontPxMedia = isNarrow ? 9 : 10;
      const pillHeightMedia = isNarrow ? 13 : 15;
      const headerHeightMedia = isNarrow ? 15 : 17;

      const reserves = getViewportReserves(widthMedia, this._hasInspectorHud);
      const candleObstacles = collectVisibleCandleObstacles(
        this._candles,
        this._chart,
        this._series,
        widthMedia,
        heightMedia,
      );
      const latestClose = this._candles[this._candles.length - 1]?.close;
      const livePriceY =
        latestClose !== undefined ? this._series.priceToCoordinate(latestClose) : null;

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, maxBitmapW, maxBitmapH);
      ctx.clip();

      ctx.font = `600 ${Math.round(fontPxMedia * vRatio)}px "JetBrains Mono", monospace`;
      ctx.textBaseline = 'middle';

      const placedRects: ScreenRect[] = [];

      const resolved = resolveVisiblePositions(
        this._positionBoxes,
        this._candles,
        this._viewTimeframe,
        this._selectedDrawingId,
        this._chart,
        this._series,
        widthMedia,
        heightMedia,
      );

      // Draw anchor pins & selection handles first (pure small graphics)
      for (const item of resolved) {
        const { pos, span, yEntry, ySl, yTp1, yTp2, yTp3, isSelected } = item;
        const xAnchorPx = Math.round(span.xAnchor * hRatio);
        const xEndPx = Math.round(span.xEnd * hRatio);
        const xStartPx = Math.round(span.xStart * hRatio);
        const yEntryPx = Math.round(yEntry * vRatio);

        // Anchor candle circle pin
        if (xAnchorPx >= -6 && xAnchorPx <= maxBitmapW + 6 && yEntryPx >= -6 && yEntryPx <= maxBitmapH + 6) {
          const pinRadius = Math.round((isNarrow ? 3 : 3.5) * hRatio);
          ctx.fillStyle = pos.isHypothetical
            ? pos.direction === 'SELL'
              ? '#FBBF24'
              : '#E5C158'
            : pos.direction === 'BUY'
              ? '#22C55E'
              : '#EF4444';
          ctx.beginPath();
          ctx.arc(xAnchorPx, yEntryPx, pinRadius, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#07080A';
          ctx.lineWidth = Math.max(1, Math.round(1 * hRatio));
          ctx.stroke();
        }

        // Reference-style white-ringed corner anchor nodes on position boxes
        const outerTopPx = Math.round(Math.min(yEntry, ySl, yTp3) * vRatio);
        const outerBottomPx = Math.round(Math.max(yEntry, ySl, yTp3) * vRatio);
        const cornerRadius = Math.round((isNarrow ? 3 : 3.75) * hRatio);
        const drawCornerNode = (cx: number, cy: number) => {
          if (cx < -8 || cx > maxBitmapW + 8 || cy < -8 || cy > maxBitmapH + 8) return;
          ctx.fillStyle = '#060709';
          ctx.beginPath();
          ctx.arc(cx, cy, cornerRadius, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pos.isHypothetical ? '#FDE68A' : '#FFFFFF';
          ctx.lineWidth = Math.max(1.25, Math.round(1.5 * hRatio));
          ctx.stroke();
        };
        if (xEndPx - xStartPx >= 12) {
          drawCornerNode(xStartPx, outerTopPx);
          drawCornerNode(xStartPx, outerBottomPx);
          drawCornerNode(xEndPx, pos.direction === 'BUY' ? outerBottomPx : outerTopPx);
        }

        // Interactive circular drag handles when selected
        if (isSelected) {
          const handleCenterX = Math.round((xStartPx + xEndPx) / 2);
          const handleRadius = Math.round((isNarrow ? 4.5 : 5) * hRatio);
          const tpColor = pos.isHypothetical ? '#E5C158' : '#86EFAC';

          const drawDragHandle = (hx: number, hyMedia: number | null, strokeColor: string) => {
            if (hyMedia === null) return;
            const hy = Math.round(hyMedia * vRatio);
            if (hx < -8 || hx > maxBitmapW + 8 || hy < -8 || hy > maxBitmapH + 8) return;
            ctx.fillStyle = '#07080A';
            ctx.beginPath();
            ctx.arc(hx, hy, handleRadius, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = Math.max(1.5, Math.round(2 * hRatio));
            ctx.stroke();
          };

          drawDragHandle(handleCenterX, yEntry, '#FDE68A');
          drawDragHandle(handleCenterX, ySl, '#EF4444');
          drawDragHandle(handleCenterX, yTp1, tpColor);
          drawDragHandle(handleCenterX, yTp2, tpColor);
          drawDragHandle(handleCenterX, yTp3, tpColor);
          drawDragHandle(xEndPx, yEntry, '#FFFFFF');
        }
      }

      // Priority 1: Place Position Box Header Banners cleanly
      const padXMedia = isNarrow ? 5 : 6;
      for (const item of resolved) {
        const { pos, span, yEntry, ySl, yTp3, isSelected } = item;
        const headerLabel = isNarrow ? pos.compactHeaderText : pos.headerText;
        const textWidthMedia = ctx.measureText(headerLabel).width / hRatio;
        const bannerWidth = textWidthMedia + padXMedia * 2;
        const boxTopY = Math.min(yEntry, ySl, yTp3);
        const boxBottomY = Math.max(yEntry, ySl, yTp3);

        const bannerRect = placeHeaderBanner({
          xStart: span.xStart,
          xEnd: span.xEnd,
          boxTopY,
          boxBottomY,
          bannerWidth,
          bannerHeight: headerHeightMedia,
          viewportWidth: widthMedia,
          viewportHeight: heightMedia,
          reserves,
          placed: placedRects,
          candles: candleObstacles,
          livePriceY,
        });

        if (bannerRect) {
          placedRects.push(bannerRect);
          const bx = Math.round(bannerRect.x1 * hRatio);
          const by = Math.round(bannerRect.y1 * vRatio);
          const bw = Math.round((bannerRect.x2 - bannerRect.x1) * hRatio);
          const bh = Math.round((bannerRect.y2 - bannerRect.y1) * vRatio);

          const isHyp = pos.isHypothetical;
          const isSellHyp = isHyp && pos.direction === 'SELL';

          if (!isHyp) {
            ctx.fillStyle =
              pos.direction === 'BUY'
                ? 'rgba(22, 163, 74, 0.94)'
                : 'rgba(220, 38, 38, 0.94)';
            ctx.fillRect(bx, by, bw, bh);
          } else if (isSellHyp) {
            ctx.fillStyle = 'rgba(13, 16, 22, 0.95)';
            ctx.fillRect(bx, by, bw, bh);
            ctx.strokeStyle = '#FBBF24';
            ctx.lineWidth = Math.max(1, Math.round(1.25 * hRatio));
            ctx.setLineDash([]);
            ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
          } else {
            ctx.fillStyle = 'rgba(212, 175, 55, 0.94)';
            ctx.fillRect(bx, by, bw, bh);
          }

          if (isSelected) {
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = Math.max(1, Math.round(1 * hRatio));
            ctx.setLineDash([]);
            ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
          }

          ctx.fillStyle = !isHyp ? '#FFFFFF' : isSellHyp ? '#FDE68A' : '#07080A';
          ctx.fillText(
            headerLabel,
            bx + Math.round(padXMedia * hRatio),
            by + bh / 2,
          );
        }
      }

      // Priority 2: Place Entry, SL, TP3, TP1, TP2 pills without colliding with candles, headers, or each other
      for (const item of resolved) {
        const { pos, span, yEntry, ySl, yTp1, yTp2, yTp3 } = item;
        const isHyp = pos.isHypothetical;
        const isSellHyp = isHyp && pos.direction === 'SELL';
        const tpColor = isHyp ? (isSellHyp ? '#FDE68A' : '#E5C158') : '#4ADE80';
        const tpBg = isHyp ? 'rgba(20, 16, 6, 0.94)' : 'rgba(6, 28, 15, 0.94)';
        const tpBorder = isHyp ? 'rgba(229, 193, 88, 0.72)' : 'rgba(34, 197, 94, 0.85)';

        const slColor = isHyp ? '#FDBA74' : '#FCA5A5';
        const slBg = isHyp ? 'rgba(28, 12, 8, 0.94)' : 'rgba(34, 8, 10, 0.94)';
        const slBorder = isHyp ? 'rgba(249, 115, 22, 0.72)' : 'rgba(239, 68, 68, 0.88)';

        const entryColor = '#FDE68A';
        const entryBg = 'rgba(26, 20, 6, 0.95)';
        const entryBorder = 'rgba(229, 193, 88, 0.92)';

        const levelSpecs: {
          yMedia: number | null;
          text: string;
          color: string;
          bg: string;
          border: string;
          strictCandleAvoid: boolean;
        }[] = [
          {
            yMedia: yEntry,
            text: isNarrow ? pos.compactEntryText : pos.entryText,
            color: entryColor,
            bg: entryBg,
            border: entryBorder,
            strictCandleAvoid: false,
          },
          {
            yMedia: ySl,
            text: isNarrow ? pos.compactSlText : pos.slText,
            color: slColor,
            bg: slBg,
            border: slBorder,
            strictCandleAvoid: false,
          },
          {
            yMedia: yTp3,
            text: isNarrow ? pos.compactTp3Text : pos.tp3Text,
            color: tpColor,
            bg: tpBg,
            border: tpBorder,
            strictCandleAvoid: true,
          },
          {
            yMedia: yTp1,
            text: isNarrow ? pos.compactTp1Text : pos.tp1Text,
            color: tpColor,
            bg: tpBg,
            border: tpBorder,
            strictCandleAvoid: true,
          },
          {
            yMedia: yTp2,
            text: isNarrow ? pos.compactTp2Text : pos.tp2Text,
            color: tpColor,
            bg: tpBg,
            border: tpBorder,
            strictCandleAvoid: true,
          },
        ];

        const pillPadMedia = isNarrow ? 5 : 6;
        for (const spec of levelSpecs) {
          if (spec.yMedia === null) continue;
          const labelW = ctx.measureText(spec.text).width / hRatio + pillPadMedia * 2;
          const placed = placePriceLevelLabel({
            xStart: span.xStart,
            xEnd: span.xEnd,
            yTarget: spec.yMedia,
            labelWidth: labelW,
            labelHeight: pillHeightMedia,
            viewportWidth: widthMedia,
            viewportHeight: heightMedia,
            reserves,
            placed: placedRects,
            candles: candleObstacles,
            livePriceY,
            avoidCandlesStrictly: spec.strictCandleAvoid,
          });

          if (!placed) continue;
          placedRects.push(placed.rect);

          // Draw subtle dotted leader line back to exact price level if label nudged cleanly out of collision
          if (placed.nudgedY) {
            ctx.strokeStyle = spec.color;
            ctx.globalAlpha = 0.6;
            ctx.lineWidth = Math.max(1, Math.round(0.9 * hRatio));
            ctx.setLineDash([Math.round(2 * hRatio), Math.round(2 * hRatio)]);
            ctx.beginPath();
            ctx.moveTo(
              Math.round(placed.leaderFromX * hRatio),
              Math.round(placed.leaderFromY * vRatio),
            );
            ctx.lineTo(
              Math.round(placed.leaderToX * hRatio),
              Math.round(placed.leaderToY * vRatio),
            );
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
          }

          const rx = Math.round(placed.rect.x1 * hRatio);
          const ry = Math.round(placed.rect.y1 * vRatio);
          const rw = Math.round((placed.rect.x2 - placed.rect.x1) * hRatio);
          const rh = Math.round((placed.rect.y2 - placed.rect.y1) * vRatio);
          const rad = Math.round(3 * hRatio);

          ctx.fillStyle = spec.bg;
          ctx.beginPath();
          ctx.roundRect(rx, ry, rw, rh, rad);
          ctx.fill();
          ctx.strokeStyle = spec.border;
          ctx.lineWidth = Math.max(1, Math.round(1 * hRatio));
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.roundRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1, rad);
          ctx.stroke();

          ctx.fillStyle = spec.color;
          ctx.fillText(
            spec.text,
            rx + Math.round(pillPadMedia * hRatio),
            ry + rh / 2,
          );
        }
      }

      // Priority 3: Place SMC Zone labels around Position Tool & Candles cleanly
      const orderedZones = [...this._zones].sort(
        (a, b) => (b.priority ?? 1) - (a.priority ?? 1),
      );
      const smcPadMedia = 5;
      for (const zone of orderedZones) {
        const yTopMedia = this._series.priceToCoordinate(zone.top);
        const yBottomMedia = this._series.priceToCoordinate(zone.bottom);
        if (yTopMedia === null || yBottomMedia === null) continue;

        let xStartMedia: number | null = timeScale.timeToCoordinate(
          zone.startTime as Time,
        );
        if (xStartMedia === null) {
          if (visibleRange && Number(visibleRange.from) >= zone.startTime) {
            xStartMedia = 0;
          } else {
            continue;
          }
        }

        const labelW = ctx.measureText(zone.label).width / hRatio + smcPadMedia * 2;
        const zoneRect = placeSmcZoneLabel({
          x1: xStartMedia,
          x2: widthMedia - reserves.rightPx,
          zoneTopY: Math.min(yTopMedia, yBottomMedia),
          zoneBottomY: Math.max(yTopMedia, yBottomMedia),
          labelWidth: labelW,
          labelHeight: pillHeightMedia,
          viewportWidth: widthMedia,
          viewportHeight: heightMedia,
          reserves,
          placed: placedRects,
          candles: candleObstacles,
          livePriceY,
        });

        if (!zoneRect) continue;
        placedRects.push(zoneRect);

        const rx = Math.round(zoneRect.x1 * hRatio);
        const ry = Math.round(zoneRect.y1 * vRatio);
        const rw = Math.round((zoneRect.x2 - zoneRect.x1) * hRatio);
        const rh = Math.round((zoneRect.y2 - zoneRect.y1) * vRatio);

        ctx.fillStyle = 'rgba(7, 8, 10, 0.88)';
        ctx.fillRect(rx, ry, rw, rh);
        ctx.fillStyle = zone.textColor;
        ctx.fillText(
          zone.label,
          rx + Math.round(smcPadMedia * hRatio),
          ry + rh / 2,
        );
      }

      ctx.restore();
    });
  }
}

class SmcZonesBottomPaneView implements IPrimitivePaneView {
  private _primitive: SmcZonesPrimitive;

  constructor(primitive: SmcZonesPrimitive) {
    this._primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'bottom';
  }

  renderer(): IPrimitivePaneRenderer | null {
    const chart = this._primitive.chart;
    const series = this._primitive.series;
    if (
      !chart ||
      !series ||
      (this._primitive.zones.length === 0 && this._primitive.positionBoxes.length === 0)
    ) {
      return null;
    }
    return new SmcZonesBottomRenderer(
      this._primitive.zones,
      this._primitive.positionBoxes,
      this._primitive.candles,
      this._primitive.viewTimeframe,
      this._primitive.selectedDrawingId,
      chart,
      series,
    );
  }
}

class SmcZonesTopPaneView implements IPrimitivePaneView {
  private _primitive: SmcZonesPrimitive;

  constructor(primitive: SmcZonesPrimitive) {
    this._primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer | null {
    const chart = this._primitive.chart;
    const series = this._primitive.series;
    if (
      !chart ||
      !series ||
      (this._primitive.zones.length === 0 && this._primitive.positionBoxes.length === 0)
    ) {
      return null;
    }
    return new SmcZonesTopRenderer(
      this._primitive.zones,
      this._primitive.positionBoxes,
      this._primitive.candles,
      this._primitive.viewTimeframe,
      this._primitive.selectedDrawingId,
      this._primitive.hasOverlayHud,
      chart,
      series,
    );
  }
}

export class SmcZonesPrimitive implements ISeriesPrimitive<Time> {
  private _zones: ChartZoneBox[] = [];
  private _positionBoxes: ChartPositionBox[] = [];
  private _candles: Candle[] = [];
  private _viewTimeframe: Timeframe = 'M15';
  private _selectedDrawingId: string | null = null;
  private _hasOverlayHud = false;
  private _chart: IChartApiBase<Time> | null = null;
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private _paneViews: readonly IPrimitivePaneView[];

  constructor() {
    this._paneViews = [
      new SmcZonesBottomPaneView(this),
      new SmcZonesTopPaneView(this),
    ];
  }

  get zones(): ChartZoneBox[] {
    return this._zones;
  }

  get positionBoxes(): ChartPositionBox[] {
    return this._positionBoxes;
  }

  get candles(): Candle[] {
    return this._candles;
  }

  get viewTimeframe(): Timeframe {
    return this._viewTimeframe;
  }

  get selectedDrawingId(): string | null {
    return this._selectedDrawingId;
  }

  get hasOverlayHud(): boolean {
    return this._hasOverlayHud;
  }

  get chart(): IChartApiBase<Time> | null {
    return this._chart;
  }

  get series(): ISeriesApi<SeriesType, Time> | null {
    return this._series;
  }

  setOverlays(
    zones: ChartZoneBox[],
    positionBoxes: ChartPositionBox[],
    candles: Candle[],
    viewTimeframe: Timeframe,
    selectedDrawingId: string | null,
    hasOverlayHud = false,
  ): void {
    this._zones = zones;
    this._positionBoxes = positionBoxes;
    this._candles = candles;
    this._viewTimeframe = viewTimeframe;
    this._selectedDrawingId = selectedDrawingId;
    this._hasOverlayHud = hasOverlayHud;
    if (this._chart && this._series) {
      this._requestUpdate?.();
    }
  }

  /**
   * Media-space hit-test used by TradingChart pointer handlers for selecting a position box
   * or dragging Entry / SL / TP1 / TP2 / TP3 / rightEdge width handles.
   */
  hitTestPosition(
    mediaX: number,
    mediaY: number,
    viewportWidthMedia: number,
    isTouch = false,
  ): PositionHitResult | null {
    if (!this._chart || !this._series || this._candles.length === 0 || this._positionBoxes.length === 0) {
      return null;
    }

    const timeScale = this._chart.timeScale();
    const coordAdapter = {
      timeToCoordinate: (t: number) => timeScale.timeToCoordinate(t as Time),
      logicalToCoordinate: (l: number) => timeScale.logicalToCoordinate(l as Logical),
    };

    const handleTol = isTouch ? 16 : 9;

    const ordered = [...this._positionBoxes].sort((a, b) => {
      const aScore = (a.id === this._selectedDrawingId ? 2 : 0) + (a.focused ? 1 : 0);
      const bScore = (b.id === this._selectedDrawingId ? 2 : 0) + (b.focused ? 1 : 0);
      return bScore - aScore;
    });

    for (const pos of ordered) {
      const span = resolveDrawingXSpan({
        anchorTime: pos.anchorTime,
        durationSeconds: pos.durationSeconds,
        boxOffsetSeconds: pos.boxOffsetSeconds,
        candles: this._candles,
        viewTimeframe: this._viewTimeframe,
        viewportWidthMedia,
        coords: coordAdapter,
      });
      if (!span || !span.isOnScreen) continue;

      const yEntry = this._series.priceToCoordinate(pos.entry);
      const ySl = this._series.priceToCoordinate(pos.stopLoss);
      const yTp1 = this._series.priceToCoordinate(pos.tp1);
      const yTp2 = this._series.priceToCoordinate(pos.tp2);
      const yTp3 = this._series.priceToCoordinate(pos.tp3);
      if (yEntry === null || ySl === null || yTp3 === null) continue;

      const boxTop = Math.min(yEntry, ySl, yTp3);
      const boxBottom = Math.max(yEntry, ySl, yTp3);

      if (pos.id === this._selectedDrawingId) {
        if (
          Math.abs(mediaX - span.xEnd) <= handleTol + 2 &&
          mediaY >= boxTop - handleTol &&
          mediaY <= boxBottom + handleTol
        ) {
          return {
            drawingId: pos.id,
            handle: 'rightEdge',
            startLogical: span.startLogical,
          };
        }

        if (mediaX >= span.xStart - handleTol && mediaX <= span.xEnd + handleTol) {
          const levelChecks: { handle: EditablePriceHandle; y: number | null }[] = [
            { handle: 'entry', y: yEntry },
            { handle: 'sl', y: ySl },
            { handle: 'tp1', y: yTp1 },
            { handle: 'tp2', y: yTp2 },
            { handle: 'tp3', y: yTp3 },
          ];
          let closestHandle: EditablePriceHandle | null = null;
          let closestDist = handleTol;
          for (const check of levelChecks) {
            if (check.y === null) continue;
            const d = Math.abs(mediaY - check.y);
            if (d <= closestDist) {
              closestDist = d;
              closestHandle = check.handle;
            }
          }
          if (closestHandle) {
            return {
              drawingId: pos.id,
              handle: closestHandle,
              startLogical: span.startLogical,
            };
          }
        }
      }

      if (
        mediaX >= span.xStart - 4 &&
        mediaX <= span.xEnd + 4 &&
        mediaY >= boxTop - 22 &&
        mediaY <= boxBottom + 4
      ) {
        return {
          drawingId: pos.id,
          handle: 'body',
          startLogical: span.startLogical,
        };
      }
    }

    return null;
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
  }

  updateAllViews(): void {
    // Coordinates recalculate dynamically during pan/zoom
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this._paneViews;
  }
}
