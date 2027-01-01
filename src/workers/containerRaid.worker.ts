/**
 * @file containerRaid.worker.ts
 * @brief Inline Web Worker for virtual disk container deflate/zlib chunk inflation
 *        (using concurrent Blob.stream().pipeThrough DecompressionStream) and
 *        degraded RAID 5 real-time XOR parity reconstruction.
 * @license Apache-2.0
 */

import {
  createProgressThrottler,
  decompressStreamToleratingTrailing,
  type WorkerInboundMessage,
  type WorkerOutboundMessage
} from './workerProtocol';

const cancelledIds = new Set<number>();

interface DecompressPayload {
  bytes: Uint8Array;
  format: 'deflate' | 'deflate-raw' | 'gzip';
}

interface Raid5XorPayload {
  /** All present sibling stripe blocks (equal length). Missing block is reconstructed via XOR. */
  presentBlocks: Uint8Array[];
  targetLength: number;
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

async function handleRun(id: number, task: string, payload: unknown): Promise<void> {
  const emitProgress = createProgressThrottler((pct, stage) => {
    postOut({ type: 'progress', id, pct, stage });
  });

  try {
    if (cancelledIds.has(id)) {
      postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
      return;
    }

    if (task === 'decompress_chunk') {
      const p = payload as DecompressPayload;
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('DecompressionStream API is unavailable in this worker runtime');
      }
      const out = await decompressStreamToleratingTrailing(p.bytes, p.format);
      if (cancelledIds.has(id)) {
        postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
        return;
      }
      postOut({ type: 'result', id, ok: true, data: out }, [out.buffer]);
      return;
    }

    if (task === 'raid5_xor') {
      const p = payload as Raid5XorPayload;
      const out = new Uint8Array(p.targetLength);
      const blocks = p.presentBlocks;
      if (blocks.length > 0) {
        const words = Math.floor(p.targetLength / 4);
        const outView = new Uint32Array(out.buffer, out.byteOffset, words);
        for (let b = 0; b < blocks.length; b++) {
          if (cancelledIds.has(id)) {
            postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
            return;
          }
          const blk = blocks[b];
          const bAligned = (blk.byteOffset & 3) === 0;
          const bWords = Math.min(words, Math.floor(blk.byteLength / 4));
          if (bAligned) {
            const view = new Uint32Array(blk.buffer, blk.byteOffset, bWords);
            for (let i = 0; i < bWords; i++) outView[i] ^= view[i];
          } else {
            const byteEnd = Math.min(p.targetLength, blk.byteLength);
            for (let i = 0; i < byteEnd; i++) out[i] ^= blk[i];
            continue;
          }
          for (let i = bWords * 4; i < Math.min(p.targetLength, blk.byteLength); i++) {
            out[i] ^= blk[i];
          }
          emitProgress(((b + 1) / blocks.length) * 100, `XOR member ${b + 1}/${blocks.length}`);
        }
      }
      postOut({ type: 'result', id, ok: true, data: out }, [out.buffer]);
      return;
    }

    throw new Error(`Unknown container/RAID worker task: ${task}`);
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
  void handleRun(msg.id, msg.task, msg.payload);
};
