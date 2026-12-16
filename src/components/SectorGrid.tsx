import React, { useState, useMemo, useEffect, useRef } from 'react';
import { SectorBlock } from '../types';
import { 
  ShieldAlert, 
  Crosshair, 
  ChevronLeft, 
  ChevronRight, 
  Eye, 
  Info, 
  ZoomIn, 
  ZoomOut,
  Flame, 
  Compass, 
  Navigation,
  RotateCcw,
  Move,
  Binary,
  FileSearch,
  HardDriveDownload,
  CheckSquare,
  Square,
  Wrench,
  Trash2,
  ListChecks
} from 'lucide-react';

interface SectorGridProps {
  blocks: SectorBlock[];
  activeBlockIndex: number;
  onSelectBlock?: (block: SectorBlock) => void;
  selectedBlock?: SectorBlock | null;
  queuedRepairBlockIds?: number[];
  onToggleQueueBlock?: (blockId: number) => void;
  onBulkSelectRepairBlocks?: (blockIds: number[], mode: 'add' | 'replace' | 'remove') => void;
  onClearRepairQueue?: () => void;
  onOpenRemapWithQueue?: () => void;
  onTriggerBitCarving?: (lba: number) => void;
  onOpenHexInspector?: (lba: number) => void;
  onTraceLbaFile?: (lba: number) => void;
  onCloneLbaRange?: (range: { startLba: number; endLba: number }) => void;
  onOpenRemapForBlock?: (blockId: number, lba: number) => void;
  onReprobeBlock?: (block: SectorBlock) => void;
  isReprobingBlockId?: number | null;
  effectiveSlowMs?: number;
  effectiveCriticalMs?: number;
}

export type ZoomLevel = number;

type TileDensity = 'compact' | 'medium' | 'detailed';

const SectorTile = React.memo<{
  block: SectorBlock;
  blockIndex: number;
  isActive: boolean;
  isSelected: boolean;
  isQueuedForRepair: boolean;
  isBulkSelectMode: boolean;
  isZoomed: boolean;
  isPanning: boolean;
  tileDensity: TileDensity;
  highlightFilter: 'all' | 'bad' | 'slow';
  onHoverBlock: (block: SectorBlock | null, targetEl?: HTMLElement | null) => void;
  onTileClick: (block: SectorBlock, e: React.MouseEvent<HTMLDivElement>) => void;
}>(({
  block,
  blockIndex,
  isActive,
  isSelected,
  isQueuedForRepair,
  isBulkSelectMode,
  isZoomed,
  isPanning,
  tileDensity,
  highlightFilter,
  onHoverBlock,
  onTileClick
}) => {
  let opacity = 'opacity-100';
  if (highlightFilter === 'bad' && block.status !== 'bad' && !isQueuedForRepair) {
    opacity = 'opacity-10';
  } else if (
    highlightFilter === 'slow' &&
    block.status !== 'slow' &&
    block.status !== 'critical' &&
    block.status !== 'bad' &&
    !isQueuedForRepair
  ) {
    opacity = 'opacity-10';
  }

  let colorClass = 'bg-slate-800/80 border-slate-700/40';
  if (block.status === 'good') {
    colorClass = 'bg-emerald-500/75 hover:bg-emerald-400 border-emerald-500/40 text-emerald-100';
  } else if (block.status === 'normal') {
    colorClass = 'bg-lime-500/75 hover:bg-lime-400 border-lime-500/40 text-lime-100';
  } else if (block.status === 'slow') {
    colorClass = 'bg-amber-500/85 hover:bg-amber-400 border-amber-500/40 text-amber-100';
  } else if (block.status === 'critical') {
    colorClass = 'bg-orange-500 hover:bg-orange-400 border-orange-500/50 text-orange-100';
  } else if (block.status === 'bad') {
    colorClass = 'bg-red-500 hover:bg-red-400 border-red-500 shadow-[0_0_8px_rgba(239,68,68,0.55)] text-white';
  }

  if (isActive) {
    colorClass = 'bg-blue-500 border-blue-300 ring-2 ring-blue-400 shadow-[0_0_10px_rgba(59,130,246,0.8)] z-10 text-white';
  }

  if (isQueuedForRepair) {
    colorClass += ' ring-2 ring-cyan-300 ring-offset-1 ring-offset-slate-950 z-15';
  } else if (isSelected) {
    colorClass += ' ring-2 ring-white ring-offset-2 ring-offset-slate-950 z-20';
  }

  const cursorClass = isPanning
    ? 'cursor-grabbing'
    : isZoomed
    ? 'cursor-grab'
    : 'cursor-pointer';

  const queueHint = isQueuedForRepair
    ? ' · [수복 큐 포함됨]'
    : isBulkSelectMode
    ? ' · (클릭하여 수복 큐 토글)'
    : ' · (Ctrl+클릭으로 다중 선택)';

  const accessibleLabel = `블록 #${block.id} (LBA ${block.lba.toLocaleString()} ~ ${block.endLba.toLocaleString()}) - ${block.status.toUpperCase()}${block.responseTimeMs > 0 ? ` (${block.responseTimeMs}ms)` : ''}${queueHint}`;

  if (tileDensity !== 'compact') {
    return (
      <div
        data-block-index={blockIndex}
        aria-label={accessibleLabel}
        onMouseEnter={(e) => onHoverBlock(block, e.currentTarget)}
        onMouseLeave={() => onHoverBlock(null)}
        onClick={(e) => onTileClick(block, e)}
        className={`relative rounded-md ${cursorClass} transform-gpu origin-center transition-[transform,opacity,filter,box-shadow] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform border p-1 sm:p-1.5 flex flex-col justify-between ${colorClass} ${opacity} hover:scale-[1.06] hover:-translate-y-0.5 hover:z-30 hover:brightness-110 hover:ring-2 hover:ring-white hover:shadow-[0_8px_18px_rgba(2,6,23,0.55)] active:scale-[0.98] motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:hover:translate-y-0`}
      >
        <div className="flex items-center justify-between font-mono text-[9px] sm:text-[10px] leading-tight gap-0.5">
          <span className="font-bold truncate opacity-90">#{block.id}</span>
          {isQueuedForRepair ? (
            <span className="font-extrabold text-[8px] bg-cyan-600 text-white px-1 py-0.2 rounded">
              QUEUE
            </span>
          ) : block.status === 'bad' ? (
            <span className="font-extrabold text-[8px] bg-red-950/80 px-1 py-0.2 rounded border border-red-400/50">
              BAD
            </span>
          ) : (
            <span className="opacity-80 text-[8px]">
              {block.responseTimeMs > 0 ? `${block.responseTimeMs.toFixed(0)}ms` : '--'}
            </span>
          )}
        </div>

        {tileDensity === 'detailed' && (
          <div className="my-0.5 font-mono text-[8px] leading-none opacity-85 truncate">
            LBA {(block.lba / 1000000).toFixed(1)}M
          </div>
        )}

        <div className="text-[8px] sm:text-[9px] font-mono truncate font-semibold uppercase opacity-95">
          {block.status}
        </div>
      </div>
    );
  }

  return (
    <div
      data-block-index={blockIndex}
      aria-label={accessibleLabel}
      onMouseEnter={(e) => onHoverBlock(block, e.currentTarget)}
      onMouseLeave={() => onHoverBlock(null)}
      onClick={(e) => onTileClick(block, e)}
      className={`relative aspect-square rounded-xs ${cursorClass} transform-gpu origin-center transition-[transform,opacity,filter,box-shadow] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform border ${colorClass} ${opacity} hover:scale-[1.32] hover:z-30 hover:brightness-115 hover:ring-1 hover:ring-white hover:shadow-[0_4px_12px_rgba(2,6,23,0.65)] active:scale-95 motion-reduce:transition-none motion-reduce:hover:scale-100`}
    >
      {isQueuedForRepair && (
        <span className="absolute top-0 right-0 w-1.5 h-1.5 rounded-bl-xs bg-cyan-300 pointer-events-none" />
      )}
    </div>
  );
});

export const SectorGrid: React.FC<SectorGridProps> = React.memo(({
  blocks,
  activeBlockIndex,
  onSelectBlock,
  selectedBlock,
  queuedRepairBlockIds = [],
  onToggleQueueBlock,
  onBulkSelectRepairBlocks,
  onClearRepairQueue,
  onOpenRemapWithQueue,
  onTriggerBitCarving,
  onOpenHexInspector,
  onTraceLbaFile,
  onCloneLbaRange,
  onOpenRemapForBlock,
  onReprobeBlock,
  isReprobingBlockId = null,
  effectiveSlowMs = 150,
  effectiveCriticalMs = 500,
}) => {
  const [hoveredBlock, setHoveredBlock] = useState<SectorBlock | null>(null);
  const [highlightFilter, setHighlightFilter] = useState<'all' | 'bad' | 'slow'>('all');
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>(1);
  const [viewCenterIndex, setViewCenterIndex] = useState<number>(blocks.length / 2);
  const [followScanHead, setFollowScanHead] = useState<boolean>(false);
  const [isBulkSelectMode, setIsBulkSelectMode] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isScrubbingMiniMap, setIsScrubbingMiniMap] = useState<boolean>(false);
  const lastBulkAnchorIndexRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);

  const inspectedBlock = hoveredBlock || selectedBlock;

  const minWindowSize = useMemo(() => Math.min(Math.max(1, blocks.length), 80), [blocks.length]);
  const maxZoom = useMemo(
    () => (blocks.length <= 1000 ? 8 : Math.max(8, Math.ceil(blocks.length / Math.max(1, minWindowSize)))),
    [blocks.length, minWindowSize]
  );
  const inspectZoom = useMemo(
    () => (blocks.length <= 1000 ? 4 : Math.min(maxZoom, Math.max(4, Math.round(blocks.length / 250)))),
    [blocks.length, maxZoom]
  );
  const zoomPresets = useMemo(() => {
    const total = blocks.length;
    if (total <= 1500) {
      return [1, 2, 4, 8];
    }
    const raw =
      total <= 8000
        ? [1, 2, 4, 8, inspectZoom]
        : [1, 4, 16, Math.min(64, maxZoom), inspectZoom];
    return Array.from(new Set(raw.filter((z) => z >= 1 && z <= maxZoom))).sort((a, b) => a - b);
  }, [blocks.length, inspectZoom, maxZoom]);

  // Reset zoom gracefully if total block count shrinks below current zoom cap, and clamp viewCenterIndex
  useEffect(() => {
    setZoomLevel((prev) => (prev > maxZoom ? maxZoom : prev));
    setViewCenterIndex((prev) => {
      if (blocks.length <= 0) return 0;
      return Math.max(0, Math.min(blocks.length - 1, prev));
    });
  }, [maxZoom, blocks.length]);

  const queuedRepairSet = useMemo(
    () => new Set<number>(queuedRepairBlockIds),
    [queuedRepairBlockIds]
  );

  const [tooltipState, setTooltipState] = useState<{
    block: SectorBlock;
    anchorX: number;
    anchorTop: number;
    anchorBottom: number;
    viewportWidth: number;
    viewportHeight: number;
    visible: boolean;
  } | null>(null);
  const tooltipHideTimerRef = useRef<number | null>(null);

  const dismissHoverTooltip = React.useCallback(() => {
    if (tooltipHideTimerRef.current !== null) {
      window.clearTimeout(tooltipHideTimerRef.current);
      tooltipHideTimerRef.current = null;
    }
    setTooltipState(prev => (prev ? { ...prev, visible: false } : null));
    tooltipHideTimerRef.current = window.setTimeout(() => {
      setTooltipState(prev => (prev && !prev.visible ? null : prev));
      tooltipHideTimerRef.current = null;
    }, 160);
  }, []);

  useEffect(() => {
    return () => {
      if (tooltipHideTimerRef.current !== null) {
        window.clearTimeout(tooltipHideTimerRef.current);
      }
    };
  }, []);

  const clearHoverTooltipImmediately = React.useCallback(() => {
    if (tooltipHideTimerRef.current !== null) {
      window.clearTimeout(tooltipHideTimerRef.current);
      tooltipHideTimerRef.current = null;
    }
    setHoveredBlock(null);
    setTooltipState(null);
  }, []);

  useEffect(() => {
    if (isPanning || isScrubbingMiniMap || blocks.length === 0) {
      clearHoverTooltipImmediately();
    }
  }, [isPanning, isScrubbingMiniMap, blocks.length, clearHoverTooltipImmediately]);

  const handleHoverBlock = React.useCallback(
    (block: SectorBlock | null, targetEl?: HTMLElement | null) => {
      setHoveredBlock(block);
      if (!block) {
        dismissHoverTooltip();
        return;
      }
      if (tooltipHideTimerRef.current !== null) {
        window.clearTimeout(tooltipHideTimerRef.current);
        tooltipHideTimerRef.current = null;
      }
      if (targetEl && gridViewportRef.current) {
        const vpRect = gridViewportRef.current.getBoundingClientRect();
        const tileRect = targetEl.getBoundingClientRect();
        setTooltipState({
          block,
          anchorX: tileRect.left - vpRect.left + tileRect.width / 2,
          anchorTop: tileRect.top - vpRect.top,
          anchorBottom: tileRect.bottom - vpRect.top,
          viewportWidth: vpRect.width,
          viewportHeight: vpRect.height,
          visible: true
        });
      }
    },
    [dismissHoverTooltip]
  );

  // O(1) lookup table + single-pass badEntries / delayedEntries extraction
  const { blockIndexById, badEntries, delayedOrBadEntries } = useMemo(() => {
    const idMap = new Map<number, number>();
    const bads: Array<{ block: SectorBlock; index: number }> = [];
    const delayedOrBad: Array<{ block: SectorBlock; index: number }> = [];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      idMap.set(b.id, i);
      if (b.status === 'bad') {
        bads.push({ block: b, index: i });
        delayedOrBad.push({ block: b, index: i });
      } else if (b.status === 'critical' || b.status === 'slow') {
        delayedOrBad.push({ block: b, index: i });
      }
    }
    return { blockIndexById: idMap, badEntries: bads, delayedOrBadEntries: delayedOrBad };
  }, [blocks]);

  const handleTileClick = React.useCallback(
    (block: SectorBlock, e: React.MouseEvent<HTMLDivElement>) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }

      const clickedIndex = blockIndexById.get(block.id);

      // Shift+Click range append when bulk handlers are wired
      if (
        e.shiftKey &&
        onBulkSelectRepairBlocks &&
        clickedIndex !== undefined &&
        lastBulkAnchorIndexRef.current !== null
      ) {
        const start = Math.min(lastBulkAnchorIndexRef.current, clickedIndex);
        const end = Math.max(lastBulkAnchorIndexRef.current, clickedIndex);
        const rangeIds = blocks.slice(start, end + 1).map(b => b.id);
        onBulkSelectRepairBlocks(rangeIds, 'add');
        lastBulkAnchorIndexRef.current = clickedIndex;
        if (onSelectBlock) onSelectBlock(block);
        return;
      }

      // Ctrl/Cmd+Click OR active Bulk Select Mode toggles block in non-contiguous repair queue
      if ((isBulkSelectMode || e.ctrlKey || e.metaKey) && onToggleQueueBlock) {
        onToggleQueueBlock(block.id);
        if (clickedIndex !== undefined) {
          lastBulkAnchorIndexRef.current = clickedIndex;
        }
        if (onSelectBlock) onSelectBlock(block);
        return;
      }

      if (clickedIndex !== undefined) {
        lastBulkAnchorIndexRef.current = clickedIndex;
      }
      if (onSelectBlock) {
        onSelectBlock(block);
      }
    },
    [blockIndexById, blocks, isBulkSelectMode, onBulkSelectRepairBlocks, onSelectBlock, onToggleQueueBlock]
  );

  // Group sorted bad blocks into localized LBA clusters in a single O(B) pass
  const badClusters = useMemo(() => {
    if (badEntries.length === 0) return [];

    const clusters: Array<{
      id: number;
      centerIndex: number;
      startIndex: number;
      endIndex: number;
      startLba: number;
      endLba: number;
      badCount: number;
      badBlocksList: SectorBlock[];
    }> = [];

    for (let i = 0; i < badEntries.length; i++) {
      const { block: badBlock, index: idx } = badEntries[i];
      const existing = clusters[clusters.length - 1];

      if (existing && Math.abs(existing.centerIndex - idx) <= 30) {
        existing.badCount++;
        existing.badBlocksList.push(badBlock);
        existing.startIndex = Math.min(existing.startIndex, Math.max(0, idx - 15));
        existing.endIndex = Math.max(existing.endIndex, Math.min(blocks.length - 1, idx + 15));
        existing.centerIndex = Math.round((existing.startIndex + existing.endIndex) / 2);
        existing.startLba = blocks[existing.startIndex]?.lba || existing.startLba;
        existing.endLba = blocks[existing.endIndex]?.endLba || existing.endLba;
      } else {
        const start = Math.max(0, idx - 15);
        const end = Math.min(blocks.length - 1, idx + 15);
        clusters.push({
          id: clusters.length + 1,
          centerIndex: idx,
          startIndex: start,
          endIndex: end,
          startLba: blocks[start]?.lba || badBlock.lba,
          endLba: blocks[end]?.endLba || badBlock.endLba,
          badCount: 1,
          badBlocksList: [badBlock]
        });
      }
    }

    return clusters;
  }, [badEntries, blocks]);

  const [badSectorNavIdx, setBadSectorNavIdx] = useState<number>(0);

  // Jump to specific bad block and automatically zoom into its LBA neighborhood
  const focusOnBlockWithZoom = (targetBlock: SectorBlock, targetZoom: ZoomLevel = inspectZoom) => {
    const idx = blockIndexById.get(targetBlock.id);
    if (idx !== undefined) {
      setViewCenterIndex(idx);
      setZoomLevel(Math.max(1, Math.min(maxZoom, targetZoom)));
      if (onSelectBlock) {
        onSelectBlock(targetBlock);
      }
    }
  };

  const handleNextBadSector = () => {
    if (badEntries.length === 0) return;
    const nextIdx = (badSectorNavIdx + 1) % badEntries.length;
    setBadSectorNavIdx(nextIdx);
    focusOnBlockWithZoom(badEntries[nextIdx].block, zoomLevel <= 1 ? inspectZoom : zoomLevel);
  };

  const handlePrevBadSector = () => {
    if (badEntries.length === 0) return;
    const prevIdx = (badSectorNavIdx - 1 + badEntries.length) % badEntries.length;
    setBadSectorNavIdx(prevIdx);
    focusOnBlockWithZoom(badEntries[prevIdx].block, zoomLevel <= 1 ? inspectZoom : zoomLevel);
  };

  // Follow active scanning head if enabled
  useEffect(() => {
    if (followScanHead && zoomLevel > 1 && activeBlockIndex >= 0 && activeBlockIndex < blocks.length) {
      setViewCenterIndex(activeBlockIndex);
    }
  }, [activeBlockIndex, followScanHead, zoomLevel, blocks.length]);

  // When external selectedBlock changes (e.g. from ErrorLogStream), center viewport
  useEffect(() => {
    if (selectedBlock && zoomLevel > 1) {
      const idx = blockIndexById.get(selectedBlock.id);
      if (idx !== undefined) {
        setViewCenterIndex(idx);
      }
    }
  }, [selectedBlock, blockIndexById, zoomLevel]);

  const computeWindowSize = React.useCallback(
    (targetZoom: number, total: number) => {
      if (total <= 0) return 0;
      if (targetZoom <= 1) return total;
      if (total <= 1000 && targetZoom >= 8) return Math.min(total, 100);
      return Math.min(total, Math.max(Math.min(total, minWindowSize), Math.round(total / targetZoom)));
    },
    [minWindowSize]
  );

  // Compute active visible window based on zoom level and viewCenterIndex (1:1 direct at 1x)
  const { visibleBlocks, windowStartIdx, windowEndIdx, windowSize } = useMemo(() => {
    const total = blocks.length;
    if (total === 0) {
      return {
        visibleBlocks: blocks,
        windowStartIdx: 0,
        windowEndIdx: 0,
        windowSize: 0
      };
    }
    if (zoomLevel <= 1) {
      return {
        visibleBlocks: blocks,
        windowStartIdx: 0,
        windowEndIdx: Math.max(0, total - 1),
        windowSize: total
      };
    }

    const size = computeWindowSize(zoomLevel, total);
    let start = Math.max(0, Math.round(viewCenterIndex - size / 2));
    let end = start + size - 1;

    if (end >= total) {
      end = total - 1;
      start = Math.max(0, end - size + 1);
    }

    return {
      visibleBlocks: blocks.slice(start, end + 1),
      windowStartIdx: start,
      windowEndIdx: end,
      windowSize: size
    };
  }, [blocks, zoomLevel, viewCenterIndex, computeWindowSize]);

  // Render via HiDPI Canvas whenever visible cell count > 400 (and > 1000 total blocks), preserving classic DOM view for <= 1000 blocks
  const useDirectCanvas =
    visibleBlocks.length > 1000 || (blocks.length > 1000 && visibleBlocks.length > 400);

  useEffect(() => {
    clearHoverTooltipImmediately();
  }, [zoomLevel, windowStartIdx, useDirectCanvas, clearHoverTooltipImmediately]);

  const tileDensity: TileDensity = useMemo(() => {
    if (visibleBlocks.length <= 150) return 'detailed';
    if (visibleBlocks.length <= 320) return 'medium';
    return 'compact';
  }, [visibleBlocks.length]);

  const gridViewportRef = useRef<HTMLDivElement>(null);
  const domGridRef = useRef<HTMLDivElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [canvasContainerWidth, setCanvasContainerWidth] = useState<number>(920);

  useEffect(() => {
    if (!useDirectCanvas) return;
    const el = canvasWrapRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) setCanvasContainerWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => updateWidth());
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, [useDirectCanvas]);

  const canvasLayout = useMemo(() => {
    const n = visibleBlocks.length;
    const w = Math.max(280, canvasContainerWidth);
    if (n <= 0) {
      return { cols: 1, rows: 1, pitch: 8, cellSize: 7, width: w, height: 220 };
    }
    const targetHeight = n >= 40000 ? 370 : n >= 15000 ? 330 : n >= 4000 ? 285 : 245;
    const rawPitch = Math.sqrt((w * targetHeight) / n);
    const clampedPitch = Math.max(2.0, Math.min(28, rawPitch));
    const cols = Math.max(10, Math.floor(w / clampedPitch));
    const pitch = w / cols;
    const gap = pitch >= 10 ? 1.5 : pitch >= 7 ? 1.2 : pitch >= 4 ? 0.75 : pitch >= 2.6 ? 0.45 : 0.25;
    const cellSize = Math.max(1.25, pitch - gap);
    const rows = Math.ceil(n / cols);
    const height = Math.max(180, Math.ceil(rows * pitch));
    return { cols, rows, pitch, cellSize, width: w, height };
  }, [visibleBlocks.length, canvasContainerWidth]);

  // Draw visible window cells onto HiDPI canvas (50,000 cells at 1x, or high-density zoomed slice)
  useEffect(() => {
    if (!useDirectCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const rafId = window.requestAnimationFrame(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const { cols, pitch, cellSize, width, height } = canvasLayout;
      const targetPixelW = Math.max(1, Math.floor(width * dpr));
      const targetPixelH = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== targetPixelW || canvas.height !== targetPixelH) {
        canvas.width = targetPixelW;
        canvas.height = targetPixelH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#020617';
      ctx.fillRect(0, 0, width, height);

      const hasFilter = highlightFilter !== 'all';
      const totalVisible = visibleBlocks.length;

      for (let i = 0; i < totalVisible; i++) {
        const blk = visibleBlocks[i];
        const globalIdx = windowStartIdx + i;
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = col * pitch;
        const y = row * pitch;
        const isQueued = queuedRepairSet.has(blk.id);

        let dimmed = false;
        if (hasFilter && !isQueued) {
          if (highlightFilter === 'bad' && blk.status !== 'bad') {
            dimmed = true;
          } else if (
            highlightFilter === 'slow' &&
            blk.status !== 'slow' &&
            blk.status !== 'critical' &&
            blk.status !== 'bad'
          ) {
            dimmed = true;
          }
        }

        if (globalIdx === activeBlockIndex) {
          ctx.fillStyle = '#3b82f6';
        } else if (blk.status === 'good') {
          ctx.fillStyle = dimmed ? '#063d2d' : '#10b981';
        } else if (blk.status === 'normal') {
          ctx.fillStyle = dimmed ? '#2b450c' : '#84cc16';
        } else if (blk.status === 'slow') {
          ctx.fillStyle = dimmed ? '#4d3205' : '#f59e0b';
        } else if (blk.status === 'critical') {
          ctx.fillStyle = dimmed ? '#522508' : '#f97316';
        } else if (blk.status === 'bad') {
          ctx.fillStyle = '#ef4444';
        } else {
          ctx.fillStyle = dimmed ? '#0b1120' : '#1e293b';
        }

        ctx.fillRect(x, y, cellSize, cellSize);
      }

      // Overlay queued repair markers cleanly within visible window
      if (queuedRepairBlockIds.length > 0) {
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = Math.max(1, Math.min(1.6, cellSize * 0.28));
        for (let q = 0; q < queuedRepairBlockIds.length; q++) {
          const qIdx = blockIndexById.get(queuedRepairBlockIds[q]);
          if (qIdx === undefined || qIdx < windowStartIdx || qIdx > windowEndIdx) continue;
          const localIdx = qIdx - windowStartIdx;
          const qCol = localIdx % cols;
          const qRow = Math.floor(localIdx / cols);
          ctx.strokeRect(
            qCol * pitch + 0.25,
            qRow * pitch + 0.25,
            Math.max(1, cellSize - 0.5),
            Math.max(1, cellSize - 0.5)
          );
        }
      }

      // Active scan head emphasis reticle
      if (activeBlockIndex >= windowStartIdx && activeBlockIndex <= windowEndIdx) {
        const localActive = activeBlockIndex - windowStartIdx;
        const aCol = localActive % cols;
        const aRow = Math.floor(localActive / cols);
        ctx.strokeStyle = '#93c5fd';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(aCol * pitch - 0.5, aRow * pitch - 0.5, cellSize + 1, cellSize + 1);
      }

      // Selected cell highlight
      if (selectedBlock) {
        const sIdx = blockIndexById.get(selectedBlock.id);
        if (sIdx !== undefined && sIdx >= windowStartIdx && sIdx <= windowEndIdx) {
          const localSel = sIdx - windowStartIdx;
          const sCol = localSel % cols;
          const sRow = Math.floor(localSel / cols);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(sCol * pitch - 0.5, sRow * pitch - 0.5, cellSize + 1, cellSize + 1);
        }
      }

      // Hovered cell reticle
      if (hoveredBlock) {
        const hIdx = blockIndexById.get(hoveredBlock.id);
        if (hIdx !== undefined && hIdx >= windowStartIdx && hIdx <= windowEndIdx) {
          const localHover = hIdx - windowStartIdx;
          const hCol = localHover % cols;
          const hRow = Math.floor(localHover / cols);
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(hCol * pitch - 0.5, hRow * pitch - 0.5, cellSize + 1, cellSize + 1);
        }
      }

      ctx.restore();
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [
    useDirectCanvas,
    canvasLayout,
    visibleBlocks,
    windowStartIdx,
    windowEndIdx,
    highlightFilter,
    activeBlockIndex,
    selectedBlock,
    hoveredBlock,
    queuedRepairSet,
    queuedRepairBlockIds,
    blockIndexById
  ]);

  useEffect(() => {
    if (!useDirectCanvas) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    return () => {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [useDirectCanvas]);

  const getBlockIndexFromCanvasEvent = React.useCallback(
    (clientX: number, clientY: number): number | null => {
      const canvas = canvasRef.current;
      if (!canvas || visibleBlocks.length === 0) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
      const col = Math.floor(x / canvasLayout.pitch);
      const row = Math.floor(y / canvasLayout.pitch);
      if (col < 0 || col >= canvasLayout.cols || row < 0) return null;
      const localIdx = row * canvasLayout.cols + col;
      if (localIdx < 0 || localIdx >= visibleBlocks.length) return null;
      return windowStartIdx + localIdx;
    },
    [canvasLayout, visibleBlocks.length, windowStartIdx]
  );

  // Live ref for non-passive mouse-wheel zoom handler
  const wheelStateRef = useRef({
    zoomLevel,
    maxZoom,
    blocksLength: blocks.length,
    visibleLength: visibleBlocks.length,
    windowStartIdx,
    windowEndIdx,
    useDirectCanvas,
    viewCenterIndex,
    canvasLayout
  });
  wheelStateRef.current = {
    zoomLevel,
    maxZoom,
    blocksLength: blocks.length,
    visibleLength: visibleBlocks.length,
    windowStartIdx,
    windowEndIdx,
    useDirectCanvas,
    viewCenterIndex,
    canvasLayout
  };

  // Native non-passive wheel zoom centered on pointer LBA block
  useEffect(() => {
    const viewport = gridViewportRef.current;
    if (!viewport) return;

    const handleNativeWheel = (e: WheelEvent) => {
      const state = wheelStateRef.current;
      if (state.blocksLength === 0 || e.deltaY === 0) return;

      // Allow normal page scroll downward when already zoomed out to 1x overview
      if (e.deltaY > 0 && state.zoomLevel <= 1) return;

      e.preventDefault();

      // Determine anchor block index directly under cursor
      let anchorIdx: number | null = null;
      if (state.useDirectCanvas && canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        const cx = Math.max(0, Math.min(rect.width - 1, e.clientX - rect.left));
        const cy = Math.max(0, Math.min(rect.height - 1, e.clientY - rect.top));
        const col = Math.min(
          state.canvasLayout.cols - 1,
          Math.max(0, Math.floor(cx / state.canvasLayout.pitch))
        );
        const row = Math.max(0, Math.floor(cy / state.canvasLayout.pitch));
        const localIdx = Math.min(
          Math.max(0, state.visibleLength - 1),
          Math.max(0, row * state.canvasLayout.cols + col)
        );
        anchorIdx = state.windowStartIdx + localIdx;
      } else {
        const targetEl = (e.target as HTMLElement | null)?.closest?.('[data-block-index]') as
          | HTMLElement
          | null;
        if (targetEl?.dataset.blockIndex) {
          const parsed = Number(targetEl.dataset.blockIndex);
          if (Number.isFinite(parsed)) {
            anchorIdx = Math.max(0, Math.min(state.blocksLength - 1, parsed));
          }
        }
        if (anchorIdx === null) {
          const rect = viewport.getBoundingClientRect();
          const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
          anchorIdx = Math.round(
            state.windowStartIdx + ry * Math.max(0, state.windowEndIdx - state.windowStartIdx)
          );
        }
      }

      if (anchorIdx === null) {
        anchorIdx = Math.round(state.viewCenterIndex);
      }

      const factor = Math.abs(e.deltaY) >= 80 ? 1.55 : 1.3;
      let nextZoom = state.zoomLevel;
      if (e.deltaY < 0) {
        nextZoom =
          state.zoomLevel <= 1
            ? Math.min(state.maxZoom, Math.max(1.6, Number((1 * factor).toFixed(2))))
            : Math.min(state.maxZoom, Number((state.zoomLevel * factor).toFixed(2)));
        if (nextZoom >= state.maxZoom * 0.94) nextZoom = state.maxZoom;
      } else {
        nextZoom = Number((state.zoomLevel / factor).toFixed(2));
        if (nextZoom <= 1.15) nextZoom = 1;
      }

      if (nextZoom === state.zoomLevel) return;

      const oldWindowSize = Math.max(1, state.windowEndIdx - state.windowStartIdx + 1);
      const fractionInWindow = Math.max(
        0,
        Math.min(1, (anchorIdx - state.windowStartIdx) / oldWindowSize)
      );
      const newWindowSize = computeWindowSize(nextZoom, state.blocksLength);

      setZoomLevel(nextZoom);
      setFollowScanHead(false);

      if (nextZoom <= 1) {
        setViewCenterIndex(Math.floor(state.blocksLength / 2));
      } else {
        const newStart = anchorIdx - fractionInWindow * newWindowSize;
        const minCenter = Math.floor(newWindowSize / 2);
        const maxCenter = Math.max(minCenter, state.blocksLength - Math.ceil(newWindowSize / 2));
        const clampedCenter = Math.max(
          minCenter,
          Math.min(maxCenter, Math.round(newStart + newWindowSize / 2))
        );
        setViewCenterIndex(clampedCenter);
      }
    };

    viewport.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleNativeWheel);
    };
  }, [computeWindowSize]);


  // 2D Drag-to-Pan across zoomed canvas or DOM grid
  const panListenersRef = useRef<{
    move: (ev: MouseEvent) => void;
    up: () => void;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (panListenersRef.current) {
        window.removeEventListener('mousemove', panListenersRef.current.move);
        window.removeEventListener('mouseup', panListenersRef.current.up);
        window.removeEventListener('blur', panListenersRef.current.up);
        panListenersRef.current = null;
      }
    };
  }, []);

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    suppressNextClickRef.current = false;
    if (e.button !== 0 || zoomLevel <= 1 || blocks.length === 0) return;
    if (e.target instanceof HTMLElement && e.target.closest('button')) return;

    let cols = canvasLayout.cols;
    let pitch = canvasLayout.pitch;
    if (!useDirectCanvas && domGridRef.current) {
      const computedCols = window
        .getComputedStyle(domGridRef.current)
        .gridTemplateColumns.trim()
        .split(/\s+/).length;
      cols = Math.max(1, computedCols || 12);
      pitch = Math.max(14, domGridRef.current.clientWidth / cols);
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const startCenter = viewCenterIndex;
    const winSize = Math.max(1, windowSize);
    const total = blocks.length;
    let didDrag = false;

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!didDrag && Math.hypot(dx, dy) > 5) {
        didDrag = true;
        setIsPanning(true);
        setFollowScanHead(false);
      }
      if (didDrag) {
        const deltaBlocks = Math.round((-dy / pitch) * cols - dx / pitch);
        const minCenter = Math.floor(winSize / 2);
        const maxCenter = Math.max(minCenter, total - Math.ceil(winSize / 2));
        const nextCenter = Math.max(minCenter, Math.min(maxCenter, startCenter + deltaBlocks));
        setViewCenterIndex(nextCenter);
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      panListenersRef.current = null;
      if (didDrag) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      }
      setIsPanning(false);
    };

    if (panListenersRef.current) {
      window.removeEventListener('mousemove', panListenersRef.current.move);
      window.removeEventListener('mouseup', panListenersRef.current.up);
      window.removeEventListener('blur', panListenersRef.current.up);
    }
    panListenersRef.current = { move: onMove, up: onUp };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  // Panning handlers
  const handlePan = (direction: 'left' | 'right') => {
    setFollowScanHead(false);
    const shift = Math.max(20, Math.round(windowSize / 3));
    setViewCenterIndex(prev => {
      const minCenter = Math.floor(windowSize / 2);
      const maxCenter = Math.max(minCenter, blocks.length - Math.ceil(windowSize / 2));
      const next = direction === 'left' ? prev - shift : prev + shift;
      return Math.max(minCenter, Math.min(maxCenter, next));
    });
  };

  const handleZoomChange = (newZoom: ZoomLevel) => {
    const clamped = Math.max(1, Math.min(maxZoom, newZoom));
    setZoomLevel(clamped);
    if (clamped <= 1) {
      setFollowScanHead(false);
      setViewCenterIndex(Math.floor(blocks.length / 2));
    }
  };

  const handleZoomStep = (direction: 'in' | 'out') => {
    if (blocks.length === 0) return;
    if (direction === 'in') {
      const next = zoomLevel <= 1 ? Math.min(maxZoom, 2) : Math.min(maxZoom, Number((zoomLevel * 1.6).toFixed(1)));
      handleZoomChange(next >= maxZoom * 0.94 ? maxZoom : next);
    } else {
      const next = Number((zoomLevel / 1.6).toFixed(1));
      handleZoomChange(next <= 1.2 ? 1 : next);
    }
  };

  // Mini-map click & horizontal drag scrub handler
  const miniMapRef = useRef<HTMLDivElement>(null);
  const miniMapListenersRef = useRef<{
    move: (ev: MouseEvent) => void;
    up: () => void;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (miniMapListenersRef.current) {
        window.removeEventListener('mousemove', miniMapListenersRef.current.move);
        window.removeEventListener('mouseup', miniMapListenersRef.current.up);
        miniMapListenersRef.current = null;
      }
    };
  }, []);

  const scrubMiniMapAtClientX = React.useCallback(
    (clientX: number) => {
      if (!miniMapRef.current || blocks.length === 0) return;
      const rect = miniMapRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const targetIndex = Math.round(ratio * (blocks.length - 1));
      setViewCenterIndex(targetIndex);
      setFollowScanHead(false);
      if (zoomLevel <= 1) {
        setZoomLevel(inspectZoom);
      }
    },
    [blocks.length, inspectZoom, zoomLevel]
  );

  const handleMiniMapMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || blocks.length === 0) return;
    e.preventDefault();
    scrubMiniMapAtClientX(e.clientX);
    setIsScrubbingMiniMap(true);

    const onMove = (ev: MouseEvent) => {
      scrubMiniMapAtClientX(ev.clientX);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      miniMapListenersRef.current = null;
      setIsScrubbingMiniMap(false);
    };

    if (miniMapListenersRef.current) {
      window.removeEventListener('mousemove', miniMapListenersRef.current.move);
      window.removeEventListener('mouseup', miniMapListenersRef.current.up);
    }
    miniMapListenersRef.current = { move: onMove, up: onUp };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Bad sectors contained in the current zoomed viewport
  const visibleBadCount = useMemo(() => {
    let count = 0;
    for (let i = 0; i < visibleBlocks.length; i++) {
      if (visibleBlocks[i].status === 'bad') count++;
    }
    return count;
  }, [visibleBlocks]);

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 sm:p-4 shadow-xs transition-colors">
      
      {/* 1. Header with Title, Zoom Controls & Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pb-2.5 mb-2.5 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/60 text-blue-500">
            <Crosshair className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <span>디스크 물리적 표면 LBA 지도 (Sector Map)</span>
              <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded font-semibold border ${
                zoomLevel > 1 
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border-blue-500/30' 
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-300 dark:border-slate-700'
              }`}>
                {zoomLevel <= 1 ? '전체 보기 (1x)' : `줌 ${Number.isInteger(zoomLevel) ? zoomLevel : zoomLevel.toFixed(1)}x 확대`}
              </span>
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              총 {blocks.length.toLocaleString()}개 셀 중{' '}
              {useDirectCanvas
                ? `${visibleBlocks.length.toLocaleString()}개 고밀도 캔버스 표시 중`
                : `${visibleBlocks.length.toLocaleString()}개 표시 중`}
              {visibleBlocks.length > 0
                ? ` · LBA 범위: #${visibleBlocks[0].lba.toLocaleString()} ~ #${visibleBlocks[visibleBlocks.length - 1].endLba.toLocaleString()}`
                : ' · LBA 범위: N/A'}
              {' · '}
              <span className="text-blue-500 dark:text-blue-400">
                {zoomLevel > 1 ? '마우스 휠 확대/축소 · 드래그 영역 이동' : '마우스 휠로 원하는 위치 확대'}
              </span>
            </p>
          </div>
        </div>

        {/* 2. Zoom & Viewport Action Bar */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
          
          {/* Zoom Stepper & Preset Group */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-950 rounded-lg p-0.5 border border-slate-200 dark:border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => handleZoomStep('out')}
              disabled={zoomLevel <= 1}
              className="p-1 rounded text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
              title="축소 (마우스 휠 아래로)"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            {zoomPresets.map(lvl => {
              const isPresetActive = Math.abs(zoomLevel - lvl) < 0.05;
              return (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => handleZoomChange(lvl)}
                  className={`px-2 py-0.5 rounded text-xs font-mono font-semibold transition-all cursor-pointer ${
                    isPresetActive
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                  title={lvl === 1 ? '전체 디스크 지도 (1배율)' : `${lvl}배율 LBA 구간 확대`}
                >
                  {lvl}x
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => handleZoomStep('in')}
              disabled={zoomLevel >= maxZoom}
              className="p-1 rounded text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
              title="확대 (마우스 휠 위로)"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Quick Bad Sector Focus Button */}
          {badEntries.length > 0 && (
            <div className="flex items-center gap-1 bg-red-950/30 border border-red-500/40 rounded-lg px-2 py-1 text-red-400">
              <ShieldAlert className="w-3.5 h-3.5 text-red-500 shrink-0" />
              <span className="text-[11px] font-mono font-bold">
                배드 #{badSectorNavIdx + 1}/{badEntries.length}
              </span>
              <div className="flex items-center gap-0.5 ml-1">
                <button
                  onClick={handlePrevBadSector}
                  className="p-0.5 hover:bg-red-900/50 rounded text-red-300 transition-colors cursor-pointer"
                  title="이전 배드섹터 LBA로 확대 이동"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={handleNextBadSector}
                  className="p-0.5 hover:bg-red-900/50 rounded text-red-300 transition-colors cursor-pointer"
                  title="다음 배드섹터 LBA로 확대 이동"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Highlight Filter Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-950 rounded-lg p-0.5 text-xs font-medium border border-slate-200 dark:border-slate-800">
            <button
              onClick={() => setHighlightFilter('all')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                highlightFilter === 'all'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs font-semibold'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              전체
            </button>
            <button
              onClick={() => setHighlightFilter('slow')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                highlightFilter === 'slow'
                  ? 'bg-white dark:bg-slate-800 text-amber-500 shadow-xs font-semibold'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              지연만
            </button>
            <button
              onClick={() => setHighlightFilter('bad')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                highlightFilter === 'bad'
                  ? 'bg-white dark:bg-slate-800 text-red-500 shadow-xs font-semibold'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              배드만
            </button>
          </div>

          {/* Bulk Non-Contiguous Zero-Fill Selection Toggle */}
          {onToggleQueueBlock && (
            <button
              type="button"
              onClick={() => setIsBulkSelectMode(prev => !prev)}
              aria-pressed={isBulkSelectMode}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isBulkSelectMode
                  ? 'bg-cyan-600 text-white border-cyan-500 shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-cyan-500/50'
              }`}
              title="활성화하면 그리드 블록을 클릭해 비연속 다중 섹터를 수복 큐에 추가/제거할 수 있습니다 (또는 Ctrl+클릭)"
            >
              <ListChecks className="w-3.5 h-3.5 shrink-0" />
              <span>다중 선택{queuedRepairBlockIds.length > 0 ? ` (${queuedRepairBlockIds.length})` : ''}</span>
            </button>
          )}
        </div>
      </div>

      {/* Bulk Non-Contiguous Zero-Fill Queue Action Ribbon */}
      {(isBulkSelectMode || queuedRepairBlockIds.length > 0) && onBulkSelectRepairBlocks && (
        <div className="mb-2.5 p-2.5 rounded-lg border border-cyan-500/35 bg-cyan-50/70 dark:bg-cyan-950/25 flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-800 dark:text-slate-200">
            <span className="font-bold text-cyan-700 dark:text-cyan-300 flex items-center gap-1.5 whitespace-nowrap">
              <CheckSquare className="w-3.5 h-3.5 shrink-0" />
              다중 제로필(Zero-Fill) 수복 큐
            </span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums font-semibold">
              {queuedRepairBlockIds.length}개 비연속 블록 대기 중
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              (그리드 클릭, Ctrl+클릭, Shift+범위 클릭으로 자유롭게 추가/해제)
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            {badEntries.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onBulkSelectRepairBlocks(
                    badEntries.map(e => e.block.id),
                    'add'
                  )
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-red-400/50 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShieldAlert className="w-3 h-3 shrink-0" />
                <span>모든 배드섹터 추가 ({badEntries.length})</span>
              </button>
            )}
            {delayedOrBadEntries.length > badEntries.length && (
              <button
                type="button"
                onClick={() =>
                  onBulkSelectRepairBlocks(
                    delayedOrBadEntries.map(e => e.block.id),
                    'add'
                  )
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-400/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>지연·배드 모두 추가 ({delayedOrBadEntries.length})</span>
              </button>
            )}
            {zoomLevel > 1 && visibleBlocks.some(b => b.status === 'bad') && (
              <button
                type="button"
                onClick={() =>
                  onBulkSelectRepairBlocks(
                    visibleBlocks.filter(b => b.status === 'bad').map(b => b.id),
                    'add'
                  )
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>현재 줌 배드만 추가</span>
              </button>
            )}
            {queuedRepairBlockIds.length > 0 && onClearRepairQueue && (
              <button
                type="button"
                onClick={onClearRepairQueue}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="w-3 h-3 shrink-0" />
                <span>큐 비우기</span>
              </button>
            )}
            {onOpenRemapWithQueue && (
              <button
                type="button"
                disabled={queuedRepairBlockIds.length === 0}
                onClick={onOpenRemapWithQueue}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-[11px] font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed shadow-2xs"
              >
                <Wrench className="w-3 h-3 shrink-0" />
                <span>다단계 제로필 수복 실행 ({queuedRepairBlockIds.length})</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* 3. LBA Mini-Map & Defective Cluster Jumper Bar */}
      <div className="mb-2.5 space-y-1.5">
        {/* Defective LBA Cluster Quick Jumper Strip (if bad sectors exist) */}
        {badClusters.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs no-scrollbar">
            <span className="text-[10px] font-semibold text-red-500 dark:text-red-400 flex items-center gap-1 shrink-0 font-mono">
              <Flame className="w-3 h-3 text-red-500" />
              배드섹터 결함 영역 ({badClusters.length}개):
            </span>
            {badClusters.map((cluster) => {
              const isCurrentCluster = viewCenterIndex >= cluster.startIndex && viewCenterIndex <= cluster.endIndex && zoomLevel > 1;
              return (
                <button
                  key={cluster.id}
                  onClick={() => {
                    setViewCenterIndex(cluster.centerIndex);
                    setZoomLevel(inspectZoom);
                    if (cluster.badBlocksList[0] && onSelectBlock) {
                      onSelectBlock(cluster.badBlocksList[0]);
                    }
                  }}
                  className={`shrink-0 px-2.5 py-0.5 rounded text-[11px] font-mono tabular-nums transition-all flex items-center gap-1.5 cursor-pointer border ${
                    isCurrentCluster
                      ? 'bg-red-600 text-white border-red-500 font-bold shadow-xs'
                      : 'bg-red-950/20 text-red-400 border-red-500/30 hover:bg-red-900/40 hover:border-red-400'
                  }`}
                  title={`LBA #${cluster.startLba.toLocaleString()} ~ #${cluster.endLba.toLocaleString()} 결함 집중 영역으로 정밀 확대 이동`}
                >
                  <span>LBA {(cluster.startLba / 1000000).toFixed(1)}M 결함대</span>
                  <span className="text-[10px] font-bold opacity-90">
                    ({cluster.badCount}개 배드)
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Interactive LBA Mini-Map Bar */}
        <div className="bg-slate-100 dark:bg-slate-950 rounded-lg p-2 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-mono mb-1">
            <div className="flex items-center gap-1">
              <Compass className="w-3 h-3 text-blue-500" />
              <span>전체 디스크 LBA 네비게이터 (클릭 또는 드래그로 즉시 이동)</span>
            </div>
            <span>
              현재 뷰포트: {blocks.length > 0 ? `#${(windowStartIdx + 1).toLocaleString()} ~ #${(windowEndIdx + 1).toLocaleString()} (${((visibleBlocks.length / Math.max(1, blocks.length)) * 100).toFixed(1)}% 영역)` : '0개 블록 (0%)'}
            </span>
          </div>

          <div
            ref={miniMapRef}
            onMouseDown={handleMiniMapMouseDown}
            className={`relative h-4 w-full bg-slate-200 dark:bg-slate-800/90 rounded overflow-hidden group shadow-inner select-none ${
              isScrubbingMiniMap ? 'cursor-grabbing' : 'cursor-pointer'
            }`}
            title="미니맵의 원하는 LBA 위치를 클릭하거나 좌우로 드래그하면 해당 영역으로 즉시 이동합니다."
          >
            {/* Scanned Progress Fill */}
            <div 
              className="absolute top-0 bottom-0 left-0 bg-blue-500/20"
              style={{ width: `${blocks.length > 0 ? Math.min(100, (activeBlockIndex / Math.max(1, blocks.length)) * 100) : 0}%` }}
            />

            {/* Individual Bad Sector Red Indicator Dots on Mini-Map (throttled for >300 markers) */}
            {badEntries
              .filter((_, i) => badEntries.length <= 300 || i % Math.ceil(badEntries.length / 300) === 0)
              .map(({ block: b, index: bIdx }) => {
                const leftPct = (bIdx / Math.max(1, blocks.length)) * 100;
                return (
                  <div
                    key={`minimap-bad-${b.id}`}
                    className="absolute top-0 bottom-0 w-1 bg-red-500 shadow-[0_0_6px_rgba(239,68,68,1)] z-10"
                    style={{ left: `${leftPct}%` }}
                  />
                );
              })}

            {/* Queued Non-Contiguous Repair Block Cyan Markers on Mini-Map */}
            {queuedRepairBlockIds
              .filter((_, i) => queuedRepairBlockIds.length <= 300 || i % Math.ceil(queuedRepairBlockIds.length / 300) === 0)
              .map(qId => {
                const qIdx = blockIndexById.get(qId);
                if (qIdx === undefined) return null;
                const leftPct = (qIdx / Math.max(1, blocks.length)) * 100;
                return (
                  <div
                    key={`minimap-queue-${qId}`}
                    className="absolute top-0 h-2 w-1 bg-cyan-300 z-25"
                    style={{ left: `${leftPct}%` }}
                  />
                );
              })}

            {/* Active Head Position Marker */}
            {activeBlockIndex >= 0 && activeBlockIndex < blocks.length && (
              <div
                className="absolute top-0 bottom-0 w-1 bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,1)] z-20 animate-pulse"
                style={{ left: `${(activeBlockIndex / Math.max(1, blocks.length)) * 100}%` }}
              />
            )}

            {/* Viewport Zoom Lens Rectangle (Shows current viewed region) */}
            <div
              className={`absolute top-0 bottom-0 rounded-xs border-2 pointer-events-none z-30 ${
                isScrubbingMiniMap ? '' : 'transition-all'
              } ${
                zoomLevel > 1 
                  ? 'border-blue-400 bg-blue-500/25 shadow-xs' 
                  : 'border-slate-400/40 bg-transparent'
              }`}
              style={{
                left: `${(windowStartIdx / Math.max(1, blocks.length)) * 100}%`,
                width: `${blocks.length > 0 ? Math.max(2, (visibleBlocks.length / Math.max(1, blocks.length)) * 100) : 0}%`
              }}
            />
          </div>
        </div>
      </div>

      {/* 4. Zoom Panning Control Ribbon (Visible when Zoom > 1x) */}
      {zoomLevel > 1 && (
        <div className="mb-2 p-2 rounded-lg bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap text-slate-800 dark:text-slate-200 font-mono">
            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-600 text-white">
              {Number.isInteger(zoomLevel) ? zoomLevel : zoomLevel.toFixed(1)}X ZOOM
            </span>
            <span className="text-[11px]">
              셀 #{(windowStartIdx + 1).toLocaleString()} ~ #{(windowEndIdx + 1).toLocaleString()} (총 {visibleBlocks.length.toLocaleString()}개)
            </span>
            <span className="hidden md:inline-flex items-center gap-1 text-[10px] text-blue-600 dark:text-blue-300 font-sans">
              <Move className="w-3 h-3" />
              드래그로 이동 · 휠로 확대/축소
            </span>
            {visibleBadCount > 0 ? (
              <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-red-100 dark:bg-red-950 text-red-600 dark:text-red-400 border border-red-500/30">
                ⚠️ 배드섹터 {visibleBadCount}개 포함
              </span>
            ) : (
              <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400">
                ✓ 배드섹터 없음
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 self-end sm:self-center">
            {/* Follow scan head toggle */}
            <button
              onClick={() => setFollowScanHead(!followScanHead)}
              className={`px-2 py-1 rounded text-[11px] font-mono transition-colors flex items-center gap-1 cursor-pointer border ${
                followScanHead
                  ? 'bg-cyan-600 text-white border-cyan-500 font-semibold shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100'
              }`}
              title="검사 진행 헤드를 따라 줌 뷰포트가 실시간으로 자동 이동합니다"
            >
              <Navigation className={`w-3 h-3 ${followScanHead ? 'animate-spin' : ''}`} />
              <span>헤드 추적 {followScanHead ? 'ON' : 'OFF'}</span>
            </button>

            {/* Pan Left */}
            <button
              onClick={() => handlePan('left')}
              disabled={windowStartIdx === 0}
              className="p-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 text-slate-700 dark:text-slate-300 disabled:opacity-30 cursor-pointer"
              title="이전 LBA 블록 영역으로 이동"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>

            {/* Pan Right */}
            <button
              onClick={() => handlePan('right')}
              disabled={windowEndIdx >= blocks.length - 1}
              className="p-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 text-slate-700 dark:text-slate-300 disabled:opacity-30 cursor-pointer"
              title="다음 LBA 블록 영역으로 이동"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            {/* Reset to 1x */}
            <button
              onClick={() => handleZoomChange(1)}
              className="px-2 py-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 text-slate-700 dark:text-slate-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              title="전체 디스크 뷰(1x)로 복귀"
            >
              <RotateCcw className="w-3 h-3" />
              <span>전체 뷰</span>
            </button>
          </div>
        </div>
      )}

      {/* 5. Grid Canvas / Dynamic Zoom Visualizer */}
      <div
        ref={gridViewportRef}
        onMouseDown={handleViewportMouseDown}
        onMouseLeave={() => {
          setHoveredBlock(null);
          dismissHoverTooltip();
        }}
        className={`relative bg-slate-950 rounded-lg border border-slate-800/90 p-2 sm:p-2.5 select-none overflow-hidden min-h-[220px] ${
          isPanning ? 'cursor-grabbing' : zoomLevel > 1 ? 'cursor-grab' : ''
        }`}
      >
        {useDirectCanvas ? (
          <div ref={canvasWrapRef} className="relative w-full">
            <canvas
              ref={canvasRef}
              style={{
                width: `${canvasLayout.width}px`,
                height: `${canvasLayout.height}px`
              }}
              className={`block rounded-xs ${
                isPanning ? 'cursor-grabbing' : zoomLevel > 1 ? 'cursor-grab' : 'cursor-crosshair'
              }`}
              onMouseMove={e => {
                if (isPanning) {
                  dismissHoverTooltip();
                  return;
                }
                const idx = getBlockIndexFromCanvasEvent(e.clientX, e.clientY);
                if (idx === null) {
                  if (hoveredBlock) setHoveredBlock(null);
                  dismissHoverTooltip();
                  return;
                }
                const blk = blocks[idx];
                if (!hoveredBlock || hoveredBlock.id !== blk.id) {
                  setHoveredBlock(blk);
                }
                if (tooltipHideTimerRef.current !== null) {
                  window.clearTimeout(tooltipHideTimerRef.current);
                  tooltipHideTimerRef.current = null;
                }
                if (gridViewportRef.current) {
                  const vpRect = gridViewportRef.current.getBoundingClientRect();
                  const relX = e.clientX - vpRect.left;
                  const relY = e.clientY - vpRect.top;
                  setTooltipState({
                    block: blk,
                    anchorX: relX,
                    anchorTop: relY - 6,
                    anchorBottom: relY + 14,
                    viewportWidth: vpRect.width,
                    viewportHeight: vpRect.height,
                    visible: true
                  });
                }
              }}
              onMouseLeave={() => {
                setHoveredBlock(null);
                dismissHoverTooltip();
              }}
              onClick={e => {
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                const idx = getBlockIndexFromCanvasEvent(e.clientX, e.clientY);
                if (idx !== null) {
                  handleTileClick(blocks[idx], e as unknown as React.MouseEvent<HTMLDivElement>);
                }
              }}
              onDoubleClick={e => {
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                const idx = getBlockIndexFromCanvasEvent(e.clientX, e.clientY);
                if (idx !== null) {
                  const nextZoom = zoomLevel < inspectZoom ? inspectZoom : Math.min(maxZoom, Number((zoomLevel * 2).toFixed(1)));
                  focusOnBlockWithZoom(blocks[idx], nextZoom);
                }
              }}
            />

            {/* Smoothly scaled hover block highlight over HiDPI Canvas */}
            {hoveredBlock && !isPanning && (() => {
              const hIdx = blockIndexById.get(hoveredBlock.id);
              if (hIdx === undefined || hIdx < windowStartIdx || hIdx > windowEndIdx) return null;
              const localHover = hIdx - windowStartIdx;
              const hCol = localHover % canvasLayout.cols;
              const hRow = Math.floor(localHover / canvasLayout.cols);
              const baseSize = Math.max(5, Math.min(26, Math.round(canvasLayout.cellSize)));
              const cx = hCol * canvasLayout.pitch + canvasLayout.cellSize / 2;
              const cy = hRow * canvasLayout.pitch + canvasLayout.cellSize / 2;
              const fillColor =
                hIdx === activeBlockIndex
                  ? 'bg-blue-400'
                  : hoveredBlock.status === 'good'
                  ? 'bg-emerald-400'
                  : hoveredBlock.status === 'normal'
                  ? 'bg-lime-400'
                  : hoveredBlock.status === 'slow'
                  ? 'bg-amber-400'
                  : hoveredBlock.status === 'critical'
                  ? 'bg-orange-400'
                  : hoveredBlock.status === 'bad'
                  ? 'bg-red-500'
                  : 'bg-slate-600';
              return (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-0 left-0 z-25 rounded-[2px] ring-2 ring-white shadow-[0_0_12px_rgba(255,255,255,0.6)] will-change-transform transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${fillColor}`}
                  style={{
                    width: `${baseSize}px`,
                    height: `${baseSize}px`,
                    transform: `translate3d(${(cx - baseSize / 2).toFixed(1)}px, ${(cy - baseSize / 2).toFixed(1)}px, 0) scale(1.42)`
                  }}
                />
              );
            })()}
          </div>
        ) : (
          <div
            ref={domGridRef}
            className={`grid ${
              tileDensity === 'compact'
                ? visibleBlocks.length > 600
                  ? 'gap-[2px] sm:gap-[2.5px]'
                  : 'gap-[3px] sm:gap-[3.5px]'
                : tileDensity === 'medium'
                ? 'gap-1.5 sm:gap-2'
                : 'gap-2 sm:gap-2.5'
            }`}
            style={{
              gridTemplateColumns:
                tileDensity === 'compact'
                  ? visibleBlocks.length > 600
                    ? 'repeat(auto-fill, minmax(13px, 1fr))'
                    : 'repeat(auto-fill, minmax(22px, 1fr))'
                  : tileDensity === 'medium'
                  ? 'repeat(auto-fill, minmax(46px, 1fr))'
                  : 'repeat(auto-fill, minmax(78px, 1fr))'
            }}
          >
            {visibleBlocks.map((block, localIdx) => {
              const actualIndex = windowStartIdx + localIdx;
              const isActiveTile = actualIndex === activeBlockIndex;
              return (
                <SectorTile
                  key={block.id}
                  block={block}
                  blockIndex={actualIndex}
                  isActive={isActiveTile}
                  isSelected={selectedBlock?.id === block.id}
                  isQueuedForRepair={queuedRepairSet.has(block.id)}
                  isBulkSelectMode={isBulkSelectMode}
                  isZoomed={zoomLevel > 1}
                  isPanning={isPanning}
                  tileDensity={tileDensity}
                  highlightFilter={highlightFilter}
                  onHoverBlock={handleHoverBlock}
                  onTileClick={(clickedBlk, ev) => handleTileClick(clickedBlk, ev)}
                />
              );
            })}
          </div>
        )}

        {/* Unified Smooth Animated Floating Hover Tooltip (DOM Grid & HiDPI Canvas) */}
        {tooltipState && !isPanning && (() => {
          const tb = tooltipState.block;
          const estWidth = 276;
          const flipBelow = tooltipState.anchorTop < 64;
          const clampedX = Math.min(
            Math.max(8, tooltipState.anchorX - estWidth / 2),
            Math.max(8, tooltipState.viewportWidth - estWidth - 8)
          );
          const rawY = flipBelow
            ? tooltipState.anchorBottom + 10
            : tooltipState.anchorTop - 52;
          const posY = Math.min(
            Math.max(8, rawY),
            Math.max(8, tooltipState.viewportHeight - 52)
          );

          const statusMeta =
            tb.status === 'bad'
              ? { label: '불량', text: 'text-red-400', dot: 'bg-red-500' }
              : tb.status === 'critical'
              ? { label: '위험', text: 'text-orange-400', dot: 'bg-orange-500' }
              : tb.status === 'slow'
              ? { label: '느림', text: 'text-amber-300', dot: 'bg-amber-400' }
              : tb.status === 'normal'
              ? { label: '정상', text: 'text-lime-300', dot: 'bg-lime-400' }
              : tb.status === 'good'
              ? { label: '매우 빠름', text: 'text-emerald-300', dot: 'bg-emerald-400' }
              : { label: '대기', text: 'text-slate-400', dot: 'bg-slate-500' };

          const isQueued = queuedRepairSet.has(tb.id);

          return (
            <div
              role="tooltip"
              className="pointer-events-none absolute top-0 left-0 z-40 max-w-[calc(100%-16px)] rounded-md bg-slate-900/95 backdrop-blur-xs border border-slate-700/90 px-2.5 py-1.5 shadow-[0_10px_28px_rgba(2,6,23,0.72)] text-[10px] font-mono tabular-nums text-slate-100 whitespace-nowrap will-change-transform transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
              style={{
                opacity: tooltipState.visible ? 1 : 0,
                transform: `translate3d(${Math.round(clampedX)}px, ${Math.round(posY)}px, 0) scale(${tooltipState.visible ? 1 : 0.94})`
              }}
            >
              <div className="flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-xs shrink-0 ${statusMeta.dot}`} />
                <span className="font-bold text-blue-300">#{tb.id}</span>
                <span className="text-slate-500" aria-hidden="true">·</span>
                <span className={`font-semibold ${statusMeta.text}`}>{statusMeta.label}</span>
                <span className="text-slate-500" aria-hidden="true">·</span>
                <span>
                  {tb.status === 'bad'
                    ? tb.errorCode || '읽기실패'
                    : tb.responseTimeMs > 0
                    ? `${tb.responseTimeMs.toFixed(1)}ms`
                    : '--'}
                </span>
                {isQueued && (
                  <>
                    <span className="text-slate-500" aria-hidden="true">·</span>
                    <span className="text-cyan-300 font-semibold">수복큐</span>
                  </>
                )}
              </div>
              <div className="text-[9.5px] text-slate-400 mt-0.5 truncate">
                LBA #{tb.lba.toLocaleString()}
                {tb.endLba > tb.lba ? ` ~ #${tb.endLba.toLocaleString()}` : ''}
                {typeof tb.throughputMbSec === 'number' && tb.throughputMbSec > 0
                  ? ` · ${tb.throughputMbSec} MB/s`
                  : ''}
              </div>
            </div>
          );
        })()}
      </div>

      {/* 6. Sector Legend & Live Inspector Bar */}
      <div className="mt-2.5 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
        {/* High Density Legend */}
        <div className="flex items-center gap-3 sm:gap-4 flex-wrap text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-emerald-500" />
            <span>매우 빠름 (&lt;{Math.max(1, Math.min(20, Math.round(effectiveSlowMs * 0.25)))}ms)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-blue-500" />
            <span>읽는 중</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-lime-500" />
            <span>정상 (&lt;{effectiveSlowMs}ms)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-amber-500" />
            <span>느림 (&ge;{effectiveSlowMs}ms)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-orange-500" />
            <span>위험 (&ge;{effectiveCriticalMs}ms)</span>
          </div>
          <div className="flex items-center gap-1.5 text-red-500 dark:text-red-400 font-semibold">
            <span className="w-2 h-2 rounded-xs bg-red-500" />
            <span>불량(배드섹터)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-slate-800 border border-slate-700" />
            <span>대기 중</span>
          </div>
          <div className="flex items-center gap-1.5 text-cyan-600 dark:text-cyan-400 font-semibold">
            <span className="w-2 h-2 rounded-xs bg-cyan-400 ring-1 ring-cyan-300" />
            <span>복구 대기열</span>
          </div>
        </div>

        {/* Live Block Inspector Box */}
        {inspectedBlock && inspectedBlock.status !== 'unscanned' ? (
          <div className="flex items-center gap-2 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-950 rounded text-[11px] font-mono tabular-nums text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800 flex-wrap">
            <Eye className="w-3 h-3 text-blue-500" />
            <span>구역 #{inspectedBlock.id}</span>
            {inspectedBlock.zoneTag && (
              <span className="px-1.5 py-0.2 rounded bg-blue-500/10 text-blue-500 border border-blue-500/20 text-[10px]">
                {inspectedBlock.zoneTag}
              </span>
            )}
            <span className="text-slate-500">|</span>
            <span title="이 구역의 디스크 위치(LBA) 범위">위치(LBA): #{inspectedBlock.lba.toLocaleString()} ~ #{inspectedBlock.endLba.toLocaleString()}</span>
            {inspectedBlock.pinpointedLba !== undefined && (
              <>
                <span className="text-slate-500">|</span>
                <span className="text-rose-500 dark:text-rose-400 font-bold" title={inspectedBlock.pinpointNote}>
                  정확한 위치: #{inspectedBlock.pinpointedLba.toLocaleString()}~#{(inspectedBlock.pinpointedEndLba ?? inspectedBlock.pinpointedLba).toLocaleString()}
                </span>
              </>
            )}
            {(inspectedBlock.crc32Hex || inspectedBlock.checksum) && (
              <>
                <span className="text-slate-500">|</span>
                <span className="text-cyan-600 dark:text-cyan-400 font-bold" title="읽은 데이터 고유 지문(CRC32)">
                  {inspectedBlock.crc32Hex ? `검증값: ${inspectedBlock.crc32Hex}` : `읽기확인: ${inspectedBlock.checksum}`}
                </span>
              </>
            )}
            {typeof inspectedBlock.throughputMbSec === 'number' && inspectedBlock.throughputMbSec > 0 && (
              <>
                <span className="text-slate-500">|</span>
                <span className="text-violet-600 dark:text-violet-400">{inspectedBlock.throughputMbSec} MB/s</span>
              </>
            )}
            {typeof inspectedBlock.probeSampleCount === 'number' && (
              <>
                <span className="text-slate-500">|</span>
                <span className="text-slate-500 dark:text-slate-400">
                  {inspectedBlock.probeSampleCount}지점·{inspectedBlock.retryAttempts ?? 0}재확인
                </span>
              </>
            )}
            <span className="text-slate-500">|</span>
            <span className="font-semibold flex items-center gap-1.5">
              {inspectedBlock.status === 'bad' ? (
                <span className="text-red-400 font-bold flex items-center gap-1">
                  <ShieldAlert className="w-3 h-3" />
                  불량 ({inspectedBlock.errorCode || '읽기실패'})
                </span>
              ) : (
                <span className={inspectedBlock.responseTimeMs >= effectiveSlowMs ? 'text-amber-400' : 'text-emerald-400'}>
                  {inspectedBlock.responseTimeMs}ms
                  {typeof inspectedBlock.latencyMinMs === 'number' &&
                    typeof inspectedBlock.latencyMaxMs === 'number' &&
                    inspectedBlock.latencyJitterMs !== undefined &&
                    inspectedBlock.latencyJitterMs > 0 && (
                      <span className="text-[10px] text-slate-400 ml-1" title="응답 시간 최소~최대 및 흔들림">
                        ({inspectedBlock.latencyMinMs}~{inspectedBlock.latencyMaxMs} · 흔들림 ±{inspectedBlock.latencyJitterMs})
                      </span>
                    )}
                </span>
              )}
              {inspectedBlock.anomalyVerdict && (
                <span className={`px-1 rounded text-[9px] font-bold uppercase ${
                  inspectedBlock.anomalyVerdict === 'crc_mismatch'
                    ? 'bg-red-500/20 text-red-400'
                    : inspectedBlock.anomalyVerdict === 'confirmed'
                    ? 'bg-amber-500/20 text-amber-400'
                    : 'bg-emerald-500/20 text-emerald-400'
                }`}>
                  {inspectedBlock.anomalyVerdict === 'crc_mismatch'
                    ? '데이터 변조'
                    : inspectedBlock.anomalyVerdict === 'confirmed'
                    ? '확정 결함'
                    : '일시 지연'}
                </span>
              )}
            </span>

            {onReprobeBlock && (
              <button
                type="button"
                disabled={isReprobingBlockId !== null}
                onClick={() => onReprobeBlock(inspectedBlock)}
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                title="선택 구역을 5지점 반복 + 3회 재확인 + 변조 검사 + 위치 좁히기로 즉시 다시 점검합니다"
              >
                <Crosshair className="w-2.5 h-2.5" />
                <span>{isReprobingBlockId === inspectedBlock.id ? '정밀 확인 중...' : '정밀 재검사'}</span>
              </button>
            )}

            {/* Quick Zoom Button for inspected block if currently in 1x */}
            {zoomLevel <= 1 && (
              <button
                onClick={() => focusOnBlockWithZoom(inspectedBlock, inspectZoom)}
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-blue-600 hover:bg-blue-500 text-white font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer"
                title="이 구역 주변을 확대해서 자세히 봅니다"
              >
                <ZoomIn className="w-2.5 h-2.5" />
                <span>영역 확대</span>
              </button>
            )}

            {/* Toggle Individual Block in Non-Contiguous Zero-Fill Queue */}
            {onToggleQueueBlock && (
              <button
                type="button"
                onClick={() => onToggleQueueBlock(inspectedBlock.id)}
                className={`ml-1 px-1.5 py-0.2 rounded text-[10px] font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  queuedRepairSet.has(inspectedBlock.id)
                    ? 'bg-cyan-600 hover:bg-cyan-500 text-white'
                    : 'bg-slate-200 dark:bg-slate-800 hover:bg-cyan-600 hover:text-white text-slate-700 dark:text-slate-200'
                }`}
                title="이 구역을 복구 대기열에 추가하거나 뺍니다"
              >
                {queuedRepairSet.has(inspectedBlock.id) ? (
                  <>
                    <CheckSquare className="w-2.5 h-2.5" />
                    <span>복구 대기열 포함</span>
                  </>
                ) : (
                  <>
                    <Square className="w-2.5 h-2.5" />
                    <span>복구 대기열 추가</span>
                  </>
                )}
              </button>
            )}

            {/* Direct Bit Carving Trigger for Bad Block */}
            {inspectedBlock.status === 'bad' && onTriggerBitCarving && (
              <button
                onClick={() => onTriggerBitCarving(inspectedBlock.pinpointedLba ?? inspectedBlock.lba)}
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-red-600 hover:bg-red-500 text-white font-sans font-bold transition-colors flex items-center gap-1 cursor-pointer shadow-xs"
                title="이 불량 위치에 남은 파일 조각을 직접 추출해 복구합니다"
              >
                <Binary className="w-2.5 h-2.5" />
                <span>파일 조각 추출</span>
              </button>
            )}

            {/* Direct Raw LBA Hex Inspector Trigger */}
            {onOpenHexInspector && (
              <button
                onClick={() => onOpenHexInspector(inspectedBlock.pinpointedLba ?? inspectedBlock.lba)}
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer"
                title="이 구역의 원본 기록(16진수/문자)을 읽기 전용으로 확인합니다"
              >
                <Binary className="w-2.5 h-2.5" />
                <span>원본 내용 보기</span>
              </button>
            )}

            {/* Direct Affected File Tracer Trigger */}
            {onTraceLbaFile && (
              <button
                onClick={() => onTraceLbaFile(inspectedBlock.pinpointedLba ?? inspectedBlock.lba)}
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-amber-600 hover:bg-amber-500 text-white font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer"
                title="이 위치가 어떤 파일에 속해 있는지 찾아냅니다"
              >
                <FileSearch className="w-2.5 h-2.5" />
                <span>손상 파일 찾기</span>
              </button>
            )}

            {/* Direct ddrescue LBA Cloner Trigger */}
            {onCloneLbaRange && (
              <button
                onClick={() =>
                  onCloneLbaRange({
                    startLba: inspectedBlock.pinpointedLba ?? inspectedBlock.lba,
                    endLba: inspectedBlock.pinpointedEndLba ?? inspectedBlock.endLba
                  })
                }
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-sky-600 hover:bg-sky-500 text-white font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer"
                title="이 구간을 안전한 이미지 파일(.img)로 우선 백업합니다"
              >
                <HardDriveDownload className="w-2.5 h-2.5" />
                <span>안전 백업</span>
              </button>
            )}

            {/* Direct S.M.A.R.T. Remap Trigger for Bad/Slow Block */}
            {onOpenRemapForBlock && (inspectedBlock.status === 'bad' || inspectedBlock.status === 'critical' || inspectedBlock.status === 'slow') && (
              <button
                onClick={() => onOpenRemapForBlock(inspectedBlock.id, inspectedBlock.pinpointedLba ?? inspectedBlock.lba)}
                className="ml-1 px-1.5 py-0.2 rounded text-[10px] bg-emerald-600 hover:bg-emerald-500 text-white font-sans font-semibold transition-colors flex items-center gap-1 cursor-pointer"
                title="이 불량 구역을 0으로 초기화해 복구(Zero-Fill) 도구를 엽니다"
              >
                <Wrench className="w-2.5 h-2.5" />
                <span>불량 칸 복구</span>
              </button>
            )}
          </div>

        ) : (
          <div className="hidden lg:flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500 font-mono">
            <Info className="w-3 h-3 text-slate-500" />
            <span>네모 칸에 마우스를 올리거나 클릭하면 정확한 위치와 읽기 속도가 표시됩니다</span>
          </div>
        )}
      </div>
    </div>
  );
});
