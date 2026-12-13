export interface ScreenRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PlacedLabelResult {
  rect: ScreenRect;
  textX: number;
  textY: number;
  nudgedY: boolean;
  leaderFromX: number;
  leaderFromY: number;
  leaderToX: number;
  leaderToY: number;
  overlapsCandle: boolean;
}

export function rectsOverlap(a: ScreenRect, b: ScreenRect, padPx = 0): boolean {
  return !(
    a.x2 + padPx <= b.x1 ||
    a.x1 - padPx >= b.x2 ||
    a.y2 + padPx <= b.y1 ||
    a.y1 - padPx >= b.y2
  );
}

export function computeOverlapArea(a: ScreenRect, b: ScreenRect): number {
  const ox = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const oy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  return ox * oy;
}

export interface ViewportReserves {
  leftPx: number;
  rightPx: number;
  topPx: number;
  bottomPx: number;
}

export function getViewportReserves(
  viewportWidth: number,
  hasInspectorHud: boolean,
): ViewportReserves {
  const isNarrow = viewportWidth < 560;
  return {
    leftPx: 4,
    rightPx: 8,
    topPx: isNarrow ? 72 : 48,
    bottomPx: hasInspectorHud ? (isNarrow ? 84 : 56) : 10,
  };
}

export function placeHeaderBanner(params: {
  xStart: number;
  xEnd: number;
  boxTopY: number;
  boxBottomY: number;
  bannerWidth: number;
  bannerHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  reserves: ViewportReserves;
  placed: ScreenRect[];
  candles: ScreenRect[];
  livePriceY: number | null;
}): ScreenRect | null {
  const {
    xStart,
    xEnd,
    boxTopY,
    boxBottomY,
    bannerWidth,
    bannerHeight,
    viewportWidth,
    viewportHeight,
    reserves,
    placed,
    candles,
    livePriceY,
  } = params;

  const maxAllowedW = viewportWidth - reserves.leftPx - reserves.rightPx;
  if (bannerWidth > maxAllowedW || bannerHeight <= 0) return null;

  const minY = reserves.topPx;
  const maxY = viewportHeight - reserves.bottomPx - bannerHeight;
  if (maxY < minY) return null;

  const clampedXStart = Math.max(
    reserves.leftPx,
    Math.min(viewportWidth - reserves.rightPx - bannerWidth, xStart),
  );
  const clampedXEndAligned = Math.max(
    reserves.leftPx,
    Math.min(viewportWidth - reserves.rightPx - bannerWidth, xEnd - bannerWidth),
  );
  const clampedCenter = Math.max(
    reserves.leftPx,
    Math.min(
      viewportWidth - reserves.rightPx - bannerWidth,
      (xStart + xEnd) / 2 - bannerWidth / 2,
    ),
  );

  const candidateXs = Array.from(
    new Set([
      Math.round(clampedXStart),
      Math.round(clampedXEndAligned),
      Math.round(clampedCenter),
    ]),
  );

  // Try directly above box first, then just below box bottom, then nudged away from candles/OHLC
  const candidateYs = [
    boxTopY - bannerHeight - 3,
    boxTopY - bannerHeight - 16,
    boxBottomY + 3,
    boxBottomY + 16,
    boxTopY + 3,
    minY,
  ];

  let bestRect: ScreenRect | null = null;
  let bestScore = Infinity;

  for (const cx of candidateXs) {
    for (let yi = 0; yi < candidateYs.length; yi++) {
      const cy = Math.max(minY, Math.min(maxY, Math.round(candidateYs[yi])));
      const cand: ScreenRect = {
        x1: cx,
        y1: cy,
        x2: cx + bannerWidth,
        y2: cy + bannerHeight,
      };
      if (placed.some((p) => rectsOverlap(cand, p, 2))) continue;

      let score = yi * 8;
      for (const c of candles) {
        score += computeOverlapArea(cand, c) * 25;
      }
      if (livePriceY !== null && Math.abs(cy + bannerHeight / 2 - livePriceY) < bannerHeight / 2 + 5) {
        score += 450;
      }

      if (score < bestScore) {
        bestScore = score;
        bestRect = cand;
      }
    }
  }

  return bestRect;
}

export function placePriceLevelLabel(params: {
  xStart: number;
  xEnd: number;
  yTarget: number;
  labelWidth: number;
  labelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  reserves: ViewportReserves;
  placed: ScreenRect[];
  candles: ScreenRect[];
  livePriceY: number | null;
  avoidCandlesStrictly?: boolean;
}): PlacedLabelResult | null {
  const {
    xStart,
    xEnd,
    yTarget,
    labelWidth,
    labelHeight,
    viewportWidth,
    viewportHeight,
    reserves,
    placed,
    candles,
    livePriceY,
    avoidCandlesStrictly = false,
  } = params;

  const maxAllowedW = viewportWidth - reserves.leftPx - reserves.rightPx;
  if (labelWidth > maxAllowedW || labelHeight <= 0) return null;

  const minY = reserves.topPx;
  const maxY = viewportHeight - reserves.bottomPx - labelHeight;
  if (maxY < minY) return null;

  if (yTarget < minY - 24 || yTarget > viewportHeight - reserves.bottomPx + 24) {
    return null;
  }

  const xPositions: { x: number; outsidePenalty: number }[] = [];
  const rightMarginX = viewportWidth - reserves.rightPx - labelWidth;
  const clampedInsideRight = Math.max(
    reserves.leftPx,
    Math.min(rightMarginX, xEnd - labelWidth - 4),
  );
  const clampedInsideLeft = Math.max(
    reserves.leftPx,
    Math.min(rightMarginX, xStart + 4),
  );
  const outsideRightX = xEnd + 6;
  const outsideLeftX = xStart - labelWidth - 6;

  // Prefer inside-right (usually forward whitespace), then outside-right, then inside-left, then outside-left
  xPositions.push({ x: Math.round(clampedInsideRight), outsidePenalty: 0 });
  if (outsideRightX + labelWidth <= viewportWidth - reserves.rightPx) {
    xPositions.push({ x: Math.round(outsideRightX), outsidePenalty: 12 });
  }
  if (Math.abs(clampedInsideLeft - clampedInsideRight) > 8) {
    xPositions.push({ x: Math.round(clampedInsideLeft), outsidePenalty: 8 });
  }
  if (outsideLeftX >= reserves.leftPx) {
    xPositions.push({ x: Math.round(outsideLeftX), outsidePenalty: 18 });
  }

  const step = labelHeight + 3;
  const yOffsets = [0, -step, step, -step * 2, step * 2, -step * 3, step * 3];

  let best: PlacedLabelResult | null = null;
  let bestScore = Infinity;

  for (const xSlot of xPositions) {
    if (xSlot.x < reserves.leftPx || xSlot.x + labelWidth > viewportWidth - reserves.rightPx) {
      continue;
    }

    for (const dy of yOffsets) {
      const rawTop = yTarget - labelHeight / 2 + dy;
      const top = Math.max(minY, Math.min(maxY, Math.round(rawTop)));
      const cand: ScreenRect = {
        x1: xSlot.x,
        y1: top,
        x2: xSlot.x + labelWidth,
        y2: top + labelHeight,
      };

      if (placed.some((p) => rectsOverlap(cand, p, 2))) continue;

      let candleOverlap = 0;
      for (const c of candles) {
        candleOverlap += computeOverlapArea(cand, c);
      }

      if (avoidCandlesStrictly && candleOverlap > 0) {
        continue;
      }

      const centerY = top + labelHeight / 2;
      const hitsLiveLine =
        livePriceY !== null && Math.abs(centerY - livePriceY) < labelHeight / 2 + 5;

      const score =
        candleOverlap * 30 +
        (hitsLiveLine ? 600 : 0) +
        Math.abs(centerY - yTarget) * 2.2 +
        xSlot.outsidePenalty;

      if (score < bestScore) {
        bestScore = score;
        const clampedBoxEnd = Math.max(reserves.leftPx, Math.min(viewportWidth - reserves.rightPx, xEnd));
        const clampedBoxStart = Math.max(reserves.leftPx, Math.min(viewportWidth - reserves.rightPx, xStart));
        const leaderFromX =
          cand.x1 >= clampedBoxEnd
            ? clampedBoxEnd
            : cand.x2 <= clampedBoxStart
              ? clampedBoxStart
              : cand.x1;
        const leaderToX =
          cand.x1 >= clampedBoxEnd
            ? cand.x1
            : cand.x2 <= clampedBoxStart
              ? cand.x2
              : cand.x1;

        best = {
          rect: cand,
          textX: cand.x1,
          textY: centerY,
          nudgedY: Math.abs(centerY - yTarget) > 3 || cand.x1 >= xEnd || cand.x2 <= xStart,
          leaderFromX,
          leaderFromY: yTarget,
          leaderToX,
          leaderToY: centerY,
          overlapsCandle: candleOverlap > 0,
        };
      }
    }
  }

  return best;
}

export function placeSmcZoneLabel(params: {
  x1: number;
  x2: number;
  zoneTopY: number;
  zoneBottomY: number;
  labelWidth: number;
  labelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  reserves: ViewportReserves;
  placed: ScreenRect[];
  candles: ScreenRect[];
  livePriceY: number | null;
}): ScreenRect | null {
  const {
    x1,
    x2,
    zoneTopY,
    zoneBottomY,
    labelWidth,
    labelHeight,
    viewportWidth,
    viewportHeight,
    reserves,
    placed,
    candles,
    livePriceY,
  } = params;

  const safeRight = Math.min(viewportWidth - reserves.rightPx, x2) - labelWidth - 4;
  const safeLeft = Math.max(reserves.leftPx, x1) + 4;
  if (safeRight < safeLeft) return null;

  const minY = reserves.topPx;
  const maxY = viewportHeight - reserves.bottomPx - labelHeight;
  if (maxY < minY) return null;

  const baseY = (zoneTopY + zoneBottomY) / 2 - labelHeight / 2;
  const step = labelHeight + 3;
  const yOffsets = [0, -step, step, -step * 2, step * 2];
  const candidateXs = [Math.round(safeRight), Math.round(safeLeft)];

  let bestRect: ScreenRect | null = null;
  let bestScore = Infinity;

  for (const cx of candidateXs) {
    if (cx < reserves.leftPx || cx + labelWidth > viewportWidth - reserves.rightPx) continue;
    for (const dy of yOffsets) {
      const top = Math.max(minY, Math.min(maxY, Math.round(baseY + dy)));
      const cand: ScreenRect = {
        x1: cx,
        y1: top,
        x2: cx + labelWidth,
        y2: top + labelHeight,
      };
      if (placed.some((p) => rectsOverlap(cand, p, 2))) continue;

      let candleOverlap = 0;
      for (const c of candles) {
        candleOverlap += computeOverlapArea(cand, c);
      }
      // Keep SMC labels from covering candles when space is constrained
      if (candleOverlap > 20) continue;

      const centerY = top + labelHeight / 2;
      const hitsLiveLine =
        livePriceY !== null && Math.abs(centerY - livePriceY) < labelHeight / 2 + 5;
      const score = candleOverlap * 20 + (hitsLiveLine ? 400 : 0) + Math.abs(dy);
      if (score < bestScore) {
        bestScore = score;
        bestRect = cand;
      }
    }
  }

  return bestRect;
}
