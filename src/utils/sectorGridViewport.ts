import { SectorBlock, SectorState } from '../types';

export const ZOOM_SLIDER_MAX = 1000;
export const SUB_BLOCK_SLICE_OPTIONS = [8, 16, 32, 64] as const;
export type SubBlockSliceCount = (typeof SUB_BLOCK_SLICE_OPTIONS)[number];

export interface PanBounds {
  minCenter: number;
  maxCenter: number;
  canPan: boolean;
}

export interface ViewportWindow {
  windowStartIdx: number;
  windowEndIdx: number;
  windowSize: number;
  visibleCount: number;
  coveragePct: number;
  minCenter: number;
  maxCenter: number;
  canPan: boolean;
}

export interface SubBlockSlice {
  sliceIndex: number;
  startLba: number;
  endLba: number;
  sectorCount: number;
  isFirst: boolean;
  isLast: boolean;
  intersectsPinpoint: boolean;
  estimatedStatus: SectorState;
}

/**
 * Tight minimum visible block window so users can zoom closely into dense
 * bad-sector clusters instead of stopping at an 80-block floor.
 */
export function computeMinWindowSize(totalBlocks: number): number {
  const safeTotal = Math.max(0, Math.floor(totalBlocks));
  if (safeTotal === 0) return 0;
  return Math.min(safeTotal, 16);
}

/**
 * Computes the maximum zoom multiplier supported for a scan of `totalBlocks`.
 */
export function computeMaxZoom(totalBlocks: number, minWindowSize?: number): number {
  const safeTotal = Math.max(0, Math.floor(totalBlocks));
  if (safeTotal <= 1) return 1;
  const effectiveMin = Math.max(1, Math.floor(minWindowSize ?? computeMinWindowSize(safeTotal)));
  const rawMax = Math.ceil(safeTotal / effectiveMin);
  if (safeTotal <= 1000) {
    return Math.max(8, Math.min(64, rawMax));
  }
  return Math.max(8, rawMax);
}

/**
 * Computes visible block window size for a given zoom factor.
 */
export function computeWindowSize(
  totalBlocks: number,
  targetZoom: number,
  minWindowSize?: number
): number {
  const safeTotal = Math.max(0, Math.floor(totalBlocks));
  if (safeTotal === 0) return 0;
  if (!Number.isFinite(targetZoom) || targetZoom <= 1) return safeTotal;
  const effectiveMin = Math.max(1, Math.min(safeTotal, Math.floor(minWindowSize ?? computeMinWindowSize(safeTotal))));
  return Math.min(safeTotal, Math.max(effectiveMin, Math.round(safeTotal / targetZoom)));
}

/**
 * Logarithmic mapping from zoom factor [1, maxZoom] -> slider value [0, 1000]
 * so adjustments feel equally smooth at 1x–2x and 32x–128x.
 */
export function zoomToSliderPosition(zoomLevel: number, maxZoom: number): number {
  if (!Number.isFinite(maxZoom) || maxZoom <= 1) return 0;
  const clamped = Number.isFinite(zoomLevel) ? Math.max(1, Math.min(maxZoom, zoomLevel)) : 1;
  const ratio = Math.log(clamped) / Math.log(maxZoom);
  return Math.max(0, Math.min(ZOOM_SLIDER_MAX, Math.round(ratio * ZOOM_SLIDER_MAX)));
}

/**
 * Inverse logarithmic mapping from slider value [0, 1000] -> zoom factor [1, maxZoom].
 */
export function sliderPositionToZoom(sliderValue: number, maxZoom: number): number {
  if (!Number.isFinite(maxZoom) || maxZoom <= 1) return 1;
  const clampedSlider = Number.isFinite(sliderValue)
    ? Math.max(0, Math.min(ZOOM_SLIDER_MAX, sliderValue))
    : 0;
  if (clampedSlider <= 0) return 1;
  if (clampedSlider >= ZOOM_SLIDER_MAX) return maxZoom;

  const raw = Math.exp((clampedSlider / ZOOM_SLIDER_MAX) * Math.log(maxZoom));
  if (raw <= 1.03) return 1;
  if (raw >= maxZoom * 0.985) return maxZoom;
  if (raw < 10) return Number(raw.toFixed(2));
  if (raw < 100) return Number(raw.toFixed(1));
  return Math.round(raw);
}

/**
 * Computes valid center-index panning bounds for the current window size.
 */
export function computePanBounds(totalBlocks: number, windowSize: number): PanBounds {
  const safeTotal = Math.max(0, Math.floor(totalBlocks));
  if (safeTotal === 0) {
    return { minCenter: 0, maxCenter: 0, canPan: false };
  }
  const safeWindow = Math.max(1, Math.min(safeTotal, Math.floor(windowSize)));
  const minCenter = Math.floor(safeWindow / 2);
  const maxCenter = Math.max(minCenter, safeTotal - Math.ceil(safeWindow / 2));
  return {
    minCenter,
    maxCenter,
    canPan: maxCenter > minCenter && safeWindow < safeTotal,
  };
}

/**
 * Clamps a candidate center index safely within panning bounds.
 */
export function clampCenterIndex(
  centerIndex: number,
  totalBlocks: number,
  windowSize: number
): number {
  const { minCenter, maxCenter } = computePanBounds(totalBlocks, windowSize);
  const safeCenter = Number.isFinite(centerIndex) ? Math.round(centerIndex) : minCenter;
  return Math.max(minCenter, Math.min(maxCenter, safeCenter));
}

/**
 * Converts a center index to a normalized [0, 1] pan slider ratio.
 */
export function centerIndexToPanRatio(
  centerIndex: number,
  totalBlocks: number,
  windowSize: number
): number {
  const { minCenter, maxCenter, canPan } = computePanBounds(totalBlocks, windowSize);
  if (!canPan) return 0;
  const clamped = Math.max(minCenter, Math.min(maxCenter, centerIndex));
  return Math.max(0, Math.min(1, (clamped - minCenter) / (maxCenter - minCenter)));
}

/**
 * Converts a normalized [0, 1] pan slider ratio back to a clamped center index.
 */
export function panRatioToCenterIndex(
  ratio: number,
  totalBlocks: number,
  windowSize: number
): number {
  const { minCenter, maxCenter, canPan } = computePanBounds(totalBlocks, windowSize);
  if (!canPan) return minCenter;
  const safeRatio = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  return Math.round(minCenter + safeRatio * (maxCenter - minCenter));
}

/**
 * Computes the complete active viewport window for a given block array length,
 * zoom factor, and view center index.
 */
export function computeViewportWindow(
  totalBlocks: number,
  zoomLevel: number,
  viewCenterIndex: number,
  minWindowSize?: number
): ViewportWindow {
  const safeTotal = Math.max(0, Math.floor(totalBlocks));
  if (safeTotal === 0) {
    return {
      windowStartIdx: 0,
      windowEndIdx: 0,
      windowSize: 0,
      visibleCount: 0,
      coveragePct: 0,
      minCenter: 0,
      maxCenter: 0,
      canPan: false,
    };
  }

  if (!Number.isFinite(zoomLevel) || zoomLevel <= 1) {
    return {
      windowStartIdx: 0,
      windowEndIdx: safeTotal - 1,
      windowSize: safeTotal,
      visibleCount: safeTotal,
      coveragePct: 100,
      minCenter: Math.floor(safeTotal / 2),
      maxCenter: Math.floor(safeTotal / 2),
      canPan: false,
    };
  }

  const size = computeWindowSize(safeTotal, zoomLevel, minWindowSize);
  const { minCenter, maxCenter, canPan } = computePanBounds(safeTotal, size);
  const clampedCenter = clampCenterIndex(viewCenterIndex, safeTotal, size);

  let start = Math.max(0, Math.round(clampedCenter - size / 2));
  let end = start + size - 1;
  if (end >= safeTotal) {
    end = safeTotal - 1;
    start = Math.max(0, end - size + 1);
  }

  const visibleCount = Math.max(0, end - start + 1);
  return {
    windowStartIdx: start,
    windowEndIdx: end,
    windowSize: size,
    visibleCount,
    coveragePct: Number(((visibleCount / safeTotal) * 100).toFixed(2)),
    minCenter,
    maxCenter,
    canPan,
  };
}

/**
 * Formats a zoom factor consistently for tabular readouts.
 */
export function formatZoomFactor(zoomLevel: number): string {
  if (!Number.isFinite(zoomLevel) || zoomLevel <= 1) return '1x';
  if (Number.isInteger(zoomLevel)) return `${zoomLevel}x`;
  if (zoomLevel < 10) return `${zoomLevel.toFixed(2).replace(/\.?0+$/, '')}x`;
  return `${zoomLevel.toFixed(1).replace(/\.0$/, '')}x`;
}

/**
 * Splits a SectorBlock's LBA span into contiguous sub-block slices with zero gaps
 * or overlaps so dense/bad sectors can be inspected at sub-block precision.
 */
export function buildSubBlockSlices(
  block: SectorBlock,
  sliceCount: SubBlockSliceCount = 16
): SubBlockSlice[] {
  const start = Math.max(0, Math.floor(block.lba));
  const rawEnd = Number.isFinite(block.endLba) ? Math.floor(block.endLba) : start;
  const end = Math.max(start, rawEnd);
  const totalSectors = end - start + 1;
  const count = Math.max(1, Math.min(sliceCount, totalSectors));

  const hasPinpoint = typeof block.pinpointedLba === 'number' && Number.isFinite(block.pinpointedLba);
  const pinpointStart = hasPinpoint ? Math.floor(block.pinpointedLba!) : -1;
  const pinpointEnd = hasPinpoint
    ? Math.max(
        pinpointStart,
        typeof block.pinpointedEndLba === 'number' && Number.isFinite(block.pinpointedEndLba)
          ? Math.floor(block.pinpointedEndLba)
          : pinpointStart
      )
    : -1;

  const slices: SubBlockSlice[] = [];
  let cursor = start;

  for (let i = 0; i < count; i++) {
    const remainingSlices = count - i;
    const remainingSectors = end - cursor + 1;
    const step = Math.ceil(remainingSectors / remainingSlices);
    const sliceEnd = i === count - 1 ? end : Math.min(end, cursor + step - 1);
    const intersectsPinpoint =
      hasPinpoint && cursor <= pinpointEnd && sliceEnd >= pinpointStart;

    let estimatedStatus: SectorState = block.status;
    if (hasPinpoint && block.status === 'bad' && !intersectsPinpoint) {
      estimatedStatus = 'normal';
    } else if (intersectsPinpoint && (block.status === 'slow' || block.status === 'critical')) {
      estimatedStatus = 'critical';
    } else if (hasPinpoint && (block.status === 'slow' || block.status === 'critical') && !intersectsPinpoint) {
      estimatedStatus = 'normal';
    }

    slices.push({
      sliceIndex: i,
      startLba: cursor,
      endLba: sliceEnd,
      sectorCount: sliceEnd - cursor + 1,
      isFirst: i === 0,
      isLast: i === count - 1,
      intersectsPinpoint,
      estimatedStatus,
    });

    cursor = sliceEnd + 1;
  }

  return slices;
}

/**
 * Finds the SectorBlock covering `targetLba` (or nearest block if scan spans past/around it).
 */
export function findBlockContainingLba(
  blocks: SectorBlock[],
  targetLba: number
): { block: SectorBlock; index: number } | null {
  if (!Array.isArray(blocks) || blocks.length === 0 || !Number.isFinite(targetLba)) {
    return null;
  }
  const safeLba = Math.max(0, Math.floor(targetLba));

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (safeLba >= b.lba && safeLba <= b.endLba) {
      return { block: b, index: i };
    }
  }

  // Fallback to closest block by start LBA distance
  let bestIdx = 0;
  let bestDist = Math.abs(blocks[0].lba - safeLba);
  for (let i = 1; i < blocks.length; i++) {
    const dist = Math.abs(blocks[i].lba - safeLba);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return { block: blocks[bestIdx], index: bestIdx };
}

/**
 * Builds a bounded LBA range for bad-sector repair from a single firmware error LBA.
 */
export function buildRepairRangeForLba(
  targetLba: number,
  totalSectors?: number,
  spanSectors = 64
): { startLba: number; endLba: number } {
  const safeStart = Number.isFinite(targetLba) ? Math.max(0, Math.floor(targetLba)) : 0;
  const safeSpan = Math.max(1, Math.floor(spanSectors));
  const rawEnd = safeStart + safeSpan - 1;
  const maxLba =
    typeof totalSectors === 'number' && Number.isFinite(totalSectors) && totalSectors > 0
      ? Math.max(0, Math.floor(totalSectors) - 1)
      : rawEnd;
  const clampedStart = Math.min(safeStart, maxLba);
  return {
    startLba: clampedStart,
    endLba: Math.max(clampedStart, Math.min(rawEnd, maxLba)),
  };
}

