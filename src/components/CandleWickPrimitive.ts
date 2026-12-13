import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { Candle } from '../shared/types';

class CandleWickRenderer implements IPrimitivePaneRenderer {
  private _candles: Candle[];
  private _decimals: number;
  private _chart: IChartApiBase<Time>;
  private _series: ISeriesApi<SeriesType, Time>;

  constructor(
    candles: Candle[],
    decimals: number,
    chart: IChartApiBase<Time>,
    series: ISeriesApi<SeriesType, Time>,
  ) {
    this._candles = candles;
    this._decimals = decimals;
    this._chart = chart;
    this._series = series;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    if (this._candles.length === 0) return;

    const timeScale = this._chart.timeScale();
    const visibleRange = timeScale.getVisibleRange();
    if (!visibleRange) return;

    const fromTime = Number(visibleRange.from);
    const toTime = Number(visibleRange.to);
    const dojiThreshold = Math.pow(10, -this._decimals) * 0.5;

    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hRatio = scope.horizontalPixelRatio;
      const vRatio = scope.verticalPixelRatio;
      const maxBitmapH = Math.round(scope.mediaSize.height * vRatio);
      const minWickPx = Math.max(1, Math.round(vRatio));
      const wickWidth = Math.max(1, Math.floor(hRatio));
      const wickOffset = Math.floor(wickWidth * 0.5);

      ctx.save();

      for (const c of this._candles) {
        if (c.time < fromTime || c.time > toTime) continue;

        const bodyHighVal = Math.max(c.open, c.close);
        const bodyLowVal = Math.min(c.open, c.close);
        const hasGenuineUpperWick = c.high > bodyHighVal + 1e-9;
        const hasGenuineLowerWick = c.low < bodyLowVal - 1e-9;
        if (!hasGenuineUpperWick && !hasGenuineLowerWick) continue;

        const xMedia = timeScale.timeToCoordinate(c.time as Time);
        const yHighMedia = this._series.priceToCoordinate(c.high);
        const yLowMedia = this._series.priceToCoordinate(c.low);
        const yBodyTopMedia = this._series.priceToCoordinate(bodyHighVal);
        const yBodyBotMedia = this._series.priceToCoordinate(bodyLowVal);

        if (
          xMedia === null ||
          yHighMedia === null ||
          yLowMedia === null ||
          yBodyTopMedia === null ||
          yBodyBotMedia === null
        ) {
          continue;
        }

        const xBitmap = Math.round(xMedia * hRatio) - wickOffset;
        const highPx = Math.round(yHighMedia * vRatio);
        const lowPx = Math.round(yLowMedia * vRatio);
        const bodyTopPx = Math.round(yBodyTopMedia * vRatio);
        const bodyBotPx = Math.round(yBodyBotMedia * vRatio);

        const isDoji = Math.abs(c.close - c.open) < dojiThreshold;
        ctx.fillStyle = isDoji
          ? '#9CA3AF'
          : c.close > c.open
            ? '#22C55E'
            : '#EF4444';

        // Ensure genuine sub-pixel upper wick is never swallowed by pixel rounding
        if (hasGenuineUpperWick && highPx >= bodyTopPx) {
          const drawY = Math.max(0, bodyTopPx - minWickPx);
          ctx.fillRect(xBitmap, drawY, wickWidth, minWickPx);
        }

        // Ensure genuine sub-pixel lower wick is never swallowed by pixel rounding
        if (hasGenuineLowerWick && lowPx <= bodyBotPx) {
          const drawY = Math.min(
            maxBitmapH - minWickPx,
            Math.max(bodyBotPx, bodyTopPx + minWickPx),
          );
          ctx.fillRect(xBitmap, drawY, wickWidth, minWickPx);
        }
      }

      ctx.restore();
    });
  }
}

class CandleWickPaneView implements IPrimitivePaneView {
  private _primitive: CandleWickPrimitive;

  constructor(primitive: CandleWickPrimitive) {
    this._primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'normal';
  }

  renderer(): IPrimitivePaneRenderer | null {
    const chart = this._primitive.chart;
    const series = this._primitive.series;
    if (!chart || !series || this._primitive.candles.length === 0) return null;
    return new CandleWickRenderer(
      this._primitive.candles,
      this._primitive.decimals,
      chart,
      series,
    );
  }
}

export class CandleWickPrimitive implements ISeriesPrimitive<Time> {
  private _candles: Candle[] = [];
  private _decimals = 2;
  private _chart: IChartApiBase<Time> | null = null;
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private _paneViews: readonly IPrimitivePaneView[];

  constructor() {
    this._paneViews = [new CandleWickPaneView(this)];
  }

  get candles(): Candle[] {
    return this._candles;
  }

  get decimals(): number {
    return this._decimals;
  }

  get chart(): IChartApiBase<Time> | null {
    return this._chart;
  }

  get series(): ISeriesApi<SeriesType, Time> | null {
    return this._series;
  }

  setData(candles: Candle[], decimals: number): void {
    this._candles = candles;
    this._decimals = decimals;
    if (this._chart && this._series) {
      this._requestUpdate?.();
    }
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
