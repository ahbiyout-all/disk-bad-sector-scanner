/**
 * @file carveForensic.worker.ts
 * @brief Inline Web Worker for batch SHA-256 forensic hashing, PNG/JPEG/MP4 container
 *        validation and structural repair, and raw buffer magic-byte carving scans.
 * @license Apache-2.0
 */

import {
  computeSha256Hex,
  repairCorruptJpegHeader,
  repairFragmentedMp4,
  validateContainerStructure
} from '../utils/forensicAudit';
import {
  createProgressThrottler,
  FAST_CARVE_SIGNATURES,
  type WorkerCarveHit,
  type WorkerInboundMessage,
  type WorkerOutboundMessage
} from './workerProtocol';

export type { WorkerCarveHit };

const cancelledIds = new Set<number>();

interface Sha256BatchItem {
  id: string;
  bytes: Uint8Array;
}

interface ValidatePayload {
  bytes: Uint8Array;
  ext: string;
}

interface RepairPayload {
  bytes: Uint8Array;
  ext: string;
}

function scanChunkForSignatures(
  bytes: Uint8Array,
  sectorSize: number,
  maxHits: number,
  isCancelled: () => boolean,
  onProgress: (pct: number, stage: string) => void
): WorkerCarveHit[] {
  const hits: WorkerCarveHit[] = [];
  const step = Math.max(512, sectorSize || 512);
  const len = bytes.length;
  for (let off = 0; off + 16 <= len; off += step) {
    if ((off & 0x3ffff) === 0) {
      if (isCancelled()) break;
      onProgress((off / Math.max(1, len)) * 100, `Scanning offset 0x${off.toString(16)}`);
    }
    for (const sig of FAST_CARVE_SIGNATURES) {
      const hOff = sig.headerOffset ?? 0;
      if (off + hOff + sig.header.length > len) continue;
      let match = true;
      for (let i = 0; i < sig.header.length; i++) {
        if (bytes[off + hOff + i] !== sig.header[i]) {
          match = false;
          break;
        }
      }
      if (match) {
        hits.push({ offset: off, ext: sig.ext, mime: sig.mime });
        if (hits.length >= maxHits) return hits;
        break;
      }
    }
  }
  return hits;
}

function postOut(msg: WorkerOutboundMessage, transfer?: Transferable[]): void {
  const ctx = self as unknown as {
    postMessage: (message: unknown, transfer?: Transferable[]) => void;
  };
  if (transfer && transfer.length > 0) {
    ctx.postMessage(msg, transfer);
  } else {
    ctx.postMessage(msg);
  }
}

function handleRun(id: number, task: string, payload: unknown): void {
  const emitProgress = createProgressThrottler((pct, stage) => {
    postOut({ type: 'progress', id, pct, stage });
  });

  try {
    if (cancelledIds.has(id)) {
      postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
      return;
    }

    if (task === 'sha256_batch') {
      const items = payload as Sha256BatchItem[];
      const digests: Record<string, string> = {};
      for (let i = 0; i < items.length; i++) {
        if (cancelledIds.has(id)) {
          postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
          return;
        }
        digests[items[i].id] = computeSha256Hex(items[i].bytes);
        emitProgress(((i + 1) / Math.max(1, items.length)) * 100, `SHA-256 ${i + 1}/${items.length}`);
      }
      postOut({ type: 'result', id, ok: true, data: digests });
      return;
    }

    if (task === 'sha256_single') {
      const bytes = payload as Uint8Array;
      const hex = computeSha256Hex(bytes);
      postOut({ type: 'result', id, ok: true, data: hex });
      return;
    }

    if (task === 'validate_container') {
      const p = payload as ValidatePayload;
      const cleanExt = p.ext.trim().toLowerCase().replace(/^\./, '');
      const report = validateContainerStructure(p.bytes, cleanExt);
      postOut({ type: 'result', id, ok: true, data: report });
      return;
    }

    if (task === 'repair_media') {
      const p = payload as RepairPayload;
      const ext = p.ext.trim().toLowerCase().replace(/^\./, '');
      emitProgress(20, `Repairing ${ext.toUpperCase()} structure`);
      if (ext === 'jpg' || ext === 'jpeg') {
        const res = repairCorruptJpegHeader(p.bytes);
        const out = res.repaired.slice();
        emitProgress(100, 'JPEG repair complete');
        postOut({ type: 'result', id, ok: true, data: { ...res, repaired: out } }, [out.buffer]);
        return;
      }
      if (ext === 'mp4' || ext === 'mov') {
        const res = repairFragmentedMp4(p.bytes);
        const out = res.repaired.slice();
        emitProgress(100, 'MP4 repair complete');
        postOut({ type: 'result', id, ok: true, data: { ...res, repaired: out } }, [out.buffer]);
        return;
      }
      const copy = p.bytes.slice();
      postOut({ type: 'result', id, ok: true, data: { repaired: copy, actions: ['No structural repair handler for format'] } }, [copy.buffer]);
      return;
    }

    if (task === 'carve_chunk') {
      const p = payload as { bytes: Uint8Array; sectorSize?: number; maxHits?: number };
      const hits = scanChunkForSignatures(
        p.bytes,
        p.sectorSize ?? 512,
        p.maxHits ?? 4096,
        () => cancelledIds.has(id),
        emitProgress
      );
      if (cancelledIds.has(id)) {
        postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
        return;
      }
      emitProgress(100, `Found ${hits.length} signature hit(s)`);
      postOut({ type: 'result', id, ok: true, data: hits });
      return;
    }

    throw new Error(`Unknown carve/forensic worker task: ${task}`);
  } catch (err) {
    postOut({
      type: 'error',
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    });
  } finally {
    cancelledIds.delete(id);
  }
}

self.onmessage = (ev: MessageEvent<WorkerInboundMessage>) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === 'cancel') {
    cancelledIds.add(msg.id);
    return;
  }
  handleRun(msg.id, msg.task, msg.payload);
};
