import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SectorBlock } from '../types';

export interface SectorGridCanvasLayout {
  cols: number;
  rows: number;
  pitch: number;
  cellSize: number;
  width: number;
  height: number;
}

export interface UseSectorGridCanvasOptions {
  useDirectCanvas: boolean;
  visibleBlocks: SectorBlock[];
  windowStartIdx: number;
  windowEndIdx: number;
  highlightFilter: 'all' | 'bad' | 'slow';
  activeBlockIndex: number;
  selectedBlock?: SectorBlock | null;
  hoveredBlock?: SectorBlock | null;
  queuedRepairSet: Set<number>;
  queuedRepairBlockIds: number[];
  blockIndexById: Map<number, number>;
}

/**
 * Manages the HiDPI canvas viewport, responsive layout calculation, cell drawing,
 * and pointer-to-LBA-block hit testing for large surface scan grids.
 */
export function useSectorGridCanvas({
  useDirectCanvas,
  visibleBlocks,
  windowStartIdx,
  windowEndIdx,
  highlightFilter,
  activeBlockIndex,
  selectedBlock,
  hoveredBlock,
  queuedRepairSet,
  queuedRepairBlockIds,
  blockIndexById,
}: UseSectorGridCanvasOptions) {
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

  const canvasLayout: SectorGridCanvasLayout = useMemo(() => {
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
    blockIndexById,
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

  const getBlockIndexFromCanvasEvent = useCallback(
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

  return {
    canvasWrapRef,
    canvasRef,
    canvasLayout,
    getBlockIndexFromCanvasEvent,
  };
}
