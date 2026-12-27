import React, { useCallback, useEffect, useRef } from 'react';
import { clampCenterIndex } from '../utils/sectorGridViewport';
import { SectorGridCanvasLayout } from './useSectorGridCanvas';

export interface UseSectorGridInteractionsOptions {
  gridViewportRef: React.RefObject<HTMLDivElement | null>;
  domGridRef: React.RefObject<HTMLDivElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  canvasLayout: SectorGridCanvasLayout;
  useDirectCanvas: boolean;
  blocksLength: number;
  visibleLength: number;
  windowStartIdx: number;
  windowEndIdx: number;
  windowSize: number;
  zoomLevel: number;
  maxZoom: number;
  inspectZoom: number;
  viewCenterIndex: number;
  computeWindowSize: (targetZoom: number, total: number) => number;
  setZoomLevel: React.Dispatch<React.SetStateAction<number>>;
  setViewCenterIndex: React.Dispatch<React.SetStateAction<number>>;
  setFollowScanHead: React.Dispatch<React.SetStateAction<boolean>>;
  setIsPanning: React.Dispatch<React.SetStateAction<boolean>>;
  setIsScrubbingMiniMap: React.Dispatch<React.SetStateAction<boolean>>;
  suppressNextClickRef: React.MutableRefObject<boolean>;
}

/**
 * Encapsulates pointer-centered non-passive wheel zoom, 2D drag-to-pan across
 * canvas/DOM grids, zoom/pan stepping controls, and mini-map scrubbing.
 */
export function useSectorGridInteractions({
  gridViewportRef,
  domGridRef,
  canvasRef,
  canvasLayout,
  useDirectCanvas,
  blocksLength,
  visibleLength,
  windowStartIdx,
  windowEndIdx,
  windowSize,
  zoomLevel,
  maxZoom,
  inspectZoom,
  viewCenterIndex,
  computeWindowSize,
  setZoomLevel,
  setViewCenterIndex,
  setFollowScanHead,
  setIsPanning,
  setIsScrubbingMiniMap,
  suppressNextClickRef,
}: UseSectorGridInteractionsOptions) {
  // Live ref for non-passive mouse-wheel zoom handler
  const wheelStateRef = useRef({
    zoomLevel,
    maxZoom,
    blocksLength,
    visibleLength,
    windowStartIdx,
    windowEndIdx,
    useDirectCanvas,
    viewCenterIndex,
    canvasLayout,
  });
  wheelStateRef.current = {
    zoomLevel,
    maxZoom,
    blocksLength,
    visibleLength,
    windowStartIdx,
    windowEndIdx,
    useDirectCanvas,
    viewCenterIndex,
    canvasLayout,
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
  }, [gridViewportRef, canvasRef, computeWindowSize, setZoomLevel, setFollowScanHead, setViewCenterIndex]);

  // 2D Drag-to-Pan across zoomed canvas or DOM grid
  const panListenersRef = useRef<{
    move: (ev: MouseEvent) => void;
    up: () => void;
  } | null>(null);
  const suppressClickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (panListenersRef.current) {
        window.removeEventListener('mousemove', panListenersRef.current.move);
        window.removeEventListener('mouseup', panListenersRef.current.up);
        window.removeEventListener('blur', panListenersRef.current.up);
        panListenersRef.current = null;
      }
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    suppressNextClickRef.current = false;
    if (e.button !== 0 || zoomLevel <= 1 || blocksLength === 0) return;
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
    const total = blocksLength;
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
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressClickTimerRef.current = null;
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
    const shift = Math.max(1, Math.round(windowSize / 3));
    setViewCenterIndex(prev =>
      clampCenterIndex(direction === 'left' ? prev - shift : prev + shift, blocksLength, windowSize)
    );
  };

  const handleCenterIndexChange = useCallback(
    (nextCenter: number) => {
      setFollowScanHead(false);
      setViewCenterIndex(clampCenterIndex(nextCenter, blocksLength, windowSize));
    },
    [blocksLength, windowSize, setFollowScanHead, setViewCenterIndex]
  );

  const handleZoomChange = (newZoom: number) => {
    const clamped = Math.max(1, Math.min(maxZoom, newZoom));
    setZoomLevel(clamped);
    if (clamped <= 1) {
      setFollowScanHead(false);
      setViewCenterIndex(Math.floor(blocksLength / 2));
    }
  };

  const handleZoomStep = (direction: 'in' | 'out') => {
    if (blocksLength === 0) return;
    if (direction === 'in') {
      const next =
        zoomLevel <= 1
          ? Math.min(maxZoom, 2)
          : Math.min(maxZoom, Number((zoomLevel * 1.5).toFixed(2)));
      handleZoomChange(next >= maxZoom * 0.96 ? maxZoom : next);
    } else {
      const next = Number((zoomLevel / 1.5).toFixed(2));
      handleZoomChange(next <= 1.15 ? 1 : next);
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
        window.removeEventListener('blur', miniMapListenersRef.current.up);
        miniMapListenersRef.current = null;
      }
    };
  }, []);

  const scrubMiniMapAtClientX = useCallback(
    (clientX: number) => {
      if (!miniMapRef.current || blocksLength === 0) return;
      const rect = miniMapRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const targetIndex = Math.round(ratio * (blocksLength - 1));
      setViewCenterIndex(targetIndex);
      setFollowScanHead(false);
      if (zoomLevel <= 1) {
        setZoomLevel(inspectZoom);
      }
    },
    [blocksLength, inspectZoom, zoomLevel, setViewCenterIndex, setFollowScanHead, setZoomLevel]
  );

  const handleMiniMapMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || blocksLength === 0) return;
    e.preventDefault();
    scrubMiniMapAtClientX(e.clientX);
    setIsScrubbingMiniMap(true);

    const onMove = (ev: MouseEvent) => {
      scrubMiniMapAtClientX(ev.clientX);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      miniMapListenersRef.current = null;
      setIsScrubbingMiniMap(false);
    };

    if (miniMapListenersRef.current) {
      window.removeEventListener('mousemove', miniMapListenersRef.current.move);
      window.removeEventListener('mouseup', miniMapListenersRef.current.up);
      window.removeEventListener('blur', miniMapListenersRef.current.up);
    }
    miniMapListenersRef.current = { move: onMove, up: onUp };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  return {
    miniMapRef,
    handleViewportMouseDown,
    handlePan,
    handleCenterIndexChange,
    handleZoomChange,
    handleZoomStep,
    handleMiniMapMouseDown,
  };
}
