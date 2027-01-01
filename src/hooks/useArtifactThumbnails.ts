/**
 * @file useArtifactThumbnails.ts
 * @brief Progressive, concurrency-capped thumbnail generator & cache for visible image cards
 *        in Simple Explorer View. Avoids reading thousands of payloads upfront and cleans up
 *        all Object URLs on reset or unmount.
 * @license Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import type { RecoveredFileArtifact } from '../utils/realRecoveryEngine';
import {
  getImageMimeForExtension,
  isThumbnailSupportedImage
} from '../utils/recoveryDisplayLabels';

export type ThumbnailEntry =
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'failed' };

const MAX_CONCURRENT_THUMBNAILS = 2;
const MAX_CACHED_THUMBNAILS = 160;

export function useArtifactThumbnails(
  visibleArtifacts: ReadonlyArray<RecoveredFileArtifact>,
  enabled: boolean,
  resetIdentity: number | string
): Record<string, ThumbnailEntry> {
  const [entries, setEntries] = useState<Record<string, ThumbnailEntry>>({});
  const cacheRef = useRef<Map<string, ThumbnailEntry>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const sessionIdRef = useRef<number>(0);

  const clearCacheAndRevoke = () => {
    inFlightRef.current.clear();
    for (const val of cacheRef.current.values()) {
      if (val.status === 'ready') {
        URL.revokeObjectURL(val.url);
      }
    }
    cacheRef.current.clear();
  };

  // Revoke all object URLs on unmount or when dataset identity changes
  useEffect(() => {
    sessionIdRef.current += 1;
    clearCacheAndRevoke();
    setEntries(prev => (Object.keys(prev).length === 0 ? prev : {}));

    return () => {
      sessionIdRef.current += 1;
      clearCacheAndRevoke();
    };
  }, [resetIdentity]);

  useEffect(() => {
    if (!enabled) {
      sessionIdRef.current += 1;
      clearCacheAndRevoke();
      setEntries(prev => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }

    const currentSession = sessionIdRef.current;
    const queue = visibleArtifacts.filter(
      a =>
        isThumbnailSupportedImage(a) &&
        !cacheRef.current.has(a.id) &&
        !inFlightRef.current.has(a.id)
    );

    if (queue.length === 0) return;

    let cancelled = false;
    let cursor = 0;
    let flushScheduled = false;
    let flushRafId = 0;

    const commitSnapshot = () => {
      flushScheduled = false;
      if (cancelled || sessionIdRef.current !== currentSession) return;
      const snapshot: Record<string, ThumbnailEntry> = {};
      for (const [k, v] of cacheRef.current.entries()) {
        snapshot[k] = v;
      }
      setEntries(snapshot);
    };

    const scheduleFlush = () => {
      if (cancelled || sessionIdRef.current !== currentSession || flushScheduled) return;
      flushScheduled = true;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        flushRafId = window.requestAnimationFrame(commitSnapshot);
      } else {
        commitSnapshot();
      }
    };

    const trimOldestIfNeeded = () => {
      while (cacheRef.current.size > MAX_CACHED_THUMBNAILS) {
        const firstKey = cacheRef.current.keys().next().value;
        if (!firstKey) break;
        const removed = cacheRef.current.get(firstKey);
        if (removed?.status === 'ready') {
          URL.revokeObjectURL(removed.url);
        }
        cacheRef.current.delete(firstKey);
      }
    };

    const runWorker = async () => {
      while (!cancelled && sessionIdRef.current === currentSession) {
        const nextIndex = cursor++;
        if (nextIndex >= queue.length) break;
        const artifact = queue[nextIndex];
        if (cacheRef.current.has(artifact.id) || inFlightRef.current.has(artifact.id)) {
          continue;
        }

        inFlightRef.current.add(artifact.id);
        cacheRef.current.set(artifact.id, { status: 'loading' });
        scheduleFlush();

        try {
          const bytes = await artifact.extractPayload();
          if (cancelled || sessionIdRef.current !== currentSession) {
            if (
              cancelled &&
              sessionIdRef.current === currentSession &&
              cacheRef.current.get(artifact.id)?.status === 'loading'
            ) {
              cacheRef.current.delete(artifact.id);
            }
            break;
          }
          if (!bytes || bytes.length < 16) {
            cacheRef.current.set(artifact.id, { status: 'failed' });
          } else {
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            const mime = getImageMimeForExtension(artifact.extension);
            const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
            cacheRef.current.set(artifact.id, { status: 'ready', url });
            trimOldestIfNeeded();
          }
        } catch {
          if (sessionIdRef.current === currentSession) {
            cacheRef.current.set(artifact.id, { status: 'failed' });
          }
        } finally {
          inFlightRef.current.delete(artifact.id);
          scheduleFlush();
        }
      }
    };

    const workerCount = Math.min(MAX_CONCURRENT_THUMBNAILS, queue.length);
    for (let i = 0; i < workerCount; i++) {
      void runWorker();
    }

    return () => {
      cancelled = true;
      if (flushRafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(flushRafId);
      }
    };
  }, [visibleArtifacts, enabled]);

  return entries;
}
