import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

const WIZARD_MODAL_SIZE_KEY = 'disksentinel_wizard_modal_size_v1';

export type WizardResizeDirection = 'e' | 'w' | 's' | 'n' | 'se' | 'sw' | 'ne' | 'nw';

export function useWizardWindowLayout(isStandaloneWindow: boolean) {
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [modalSize, setModalSize] = useState<{ width: number; height: number }>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const defaultSize = {
      width: Math.min(1340, Math.max(720, Math.round(vw * 0.9))),
      height: Math.min(900, Math.max(520, Math.round(vh * 0.9)))
    };
    try {
      const raw =
        typeof window !== 'undefined' ? window.localStorage.getItem(WIZARD_MODAL_SIZE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown };
        if (typeof parsed.width === 'number' && typeof parsed.height === 'number') {
          return {
            width: Math.min(vw - 16, Math.max(720, Math.round(parsed.width))),
            height: Math.min(vh - 16, Math.max(500, Math.round(parsed.height)))
          };
        }
      }
    } catch {
      // Ignore storage access errors
    }
    return defaultSize;
  });

  const [isResizingWindow, setIsResizingWindow] = useState<boolean>(false);
  const [viewportDims, setViewportDims] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900
  }));

  useEffect(() => {
    const handleViewportResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setViewportDims({ width: vw, height: vh });
      setModalSize(prev => ({
        width: Math.min(Math.max(320, vw - 16), Math.max(720, prev.width)),
        height: Math.min(Math.max(320, vh - 16), Math.max(500, prev.height))
      }));
    };
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, []);

  const resizeListenersRef = useRef<{
    move: (ev: MouseEvent) => void;
    up: () => void;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (resizeListenersRef.current) {
        window.removeEventListener('mousemove', resizeListenersRef.current.move);
        window.removeEventListener('mouseup', resizeListenersRef.current.up);
        window.removeEventListener('blur', resizeListenersRef.current.up);
        resizeListenersRef.current = null;
      }
    };
  }, []);

  const startWindowResize = useCallback(
    (direction: WizardResizeDirection, e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const startX = e.clientX;
      const startY = e.clientY;
      const baseWidth = isMaximized ? Math.max(720, vw - 24) : modalSize.width;
      const baseHeight = isMaximized ? Math.max(500, vh - 24) : modalSize.height;

      if (isMaximized) {
        setIsMaximized(false);
      }
      setIsResizingWindow(true);

      let latestSize = { width: baseWidth, height: baseHeight };
      const onMove = (moveEvt: MouseEvent) => {
        const dx = moveEvt.clientX - startX;
        const dy = moveEvt.clientY - startY;
        let nextW = baseWidth;
        let nextH = baseHeight;

        if (direction.includes('e')) nextW = baseWidth + dx * 2;
        if (direction.includes('w')) nextW = baseWidth - dx * 2;
        if (direction.includes('s')) nextH = baseHeight + dy * 2;
        if (direction.includes('n')) nextH = baseHeight - dy * 2;

        const maxW = Math.max(320, window.innerWidth - 16);
        const maxH = Math.max(360, window.innerHeight - 16);
        const clampedW = Math.min(maxW, Math.max(Math.min(720, maxW), Math.round(nextW)));
        const clampedH = Math.min(maxH, Math.max(Math.min(500, maxH), Math.round(nextH)));
        latestSize = { width: clampedW, height: clampedH };
        setModalSize(latestSize);
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onUp);
        resizeListenersRef.current = null;
        setIsResizingWindow(false);
        try {
          window.localStorage.setItem(WIZARD_MODAL_SIZE_KEY, JSON.stringify(latestSize));
        } catch {
          // Ignore storage write errors
        }
      };

      if (resizeListenersRef.current) {
        window.removeEventListener('mousemove', resizeListenersRef.current.move);
        window.removeEventListener('mouseup', resizeListenersRef.current.up);
        window.removeEventListener('blur', resizeListenersRef.current.up);
      }
      resizeListenersRef.current = { move: onMove, up: onUp };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onUp);
    },
    [isMaximized, modalSize.height, modalSize.width]
  );

  const effectiveModalWidth = isStandaloneWindow
    ? viewportDims.width
    : isMaximized
    ? Math.max(720, viewportDims.width - 20)
    : Math.min(modalSize.width, Math.max(320, viewportDims.width - 16));
  const effectiveModalHeight = isStandaloneWindow
    ? viewportDims.height
    : isMaximized
    ? Math.max(500, viewportDims.height - 20)
    : Math.min(modalSize.height, Math.max(360, viewportDims.height - 16));
  const workbenchPaneHeightPx = Math.max(280, effectiveModalHeight - (isStandaloneWindow ? 345 : 365));

  return {
    isMaximized,
    setIsMaximized,
    isResizingWindow,
    effectiveModalWidth,
    effectiveModalHeight,
    workbenchPaneHeightPx,
    startWindowResize
  };
}
