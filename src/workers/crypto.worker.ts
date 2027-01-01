/**
 * @file crypto.worker.ts
 * @brief Inline Web Worker for memory-hard RFC 9106 Argon2id/Argon2i/Argon2d KDF,
 *        SHA-256 hashing, and IEEE 1619 XTS-AES sector decryption.
 *        Always wipes key/password buffers immediately on completion, error, or cancellation.
 * @license Apache-2.0
 */

import { argon2HashAsync, type Argon2Params } from '../utils/argon2Pure';
import {
  AesCipher,
  sha256,
  wipeBytes,
  xtsDecryptSector
} from '../utils/volumeCrypto/cryptoPrimitives';
import {
  createProgressThrottler,
  type WorkerInboundMessage,
  type WorkerOutboundMessage
} from './workerProtocol';

const cancelledIds = new Set<number>();

interface XtsDecryptWorkerPayload {
  key: Uint8Array;
  data: Uint8Array;
  sectorSize: number;
  startSectorIndex: number;
}

interface Sha256WorkerPayload {
  data: Uint8Array;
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

    if (task === 'argon2_hash') {
      const p = payload as Argon2Params;
      const typeLabel = p.type === 0 ? 'Argon2d' : p.type === 1 ? 'Argon2i' : 'Argon2id';
      emitProgress(5, `${typeLabel} (${Math.round(p.memoryKiB / 1024)} MiB, t=${p.timeCost})`);
      let derived: Uint8Array | null = null;
      try {
        derived = await argon2HashAsync(p, pct => {
          emitProgress(pct, `${typeLabel} key derivation (${pct}%)`);
        });
        if (cancelledIds.has(id)) {
          wipeBytes(derived);
          postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
          return;
        }
        emitProgress(100, `${typeLabel} complete`);
        const out = derived.slice();
        postOut({ type: 'result', id, ok: true, data: out }, [out.buffer]);
      } finally {
        wipeBytes(p.password, p.secret, derived);
      }
      return;
    }

    if (task === 'sha256') {
      const p = payload as Sha256WorkerPayload;
      const digest = sha256(p.data);
      const out = digest.slice();
      postOut({ type: 'result', id, ok: true, data: out }, [out.buffer]);
      return;
    }

    if (task === 'xts_decrypt_range') {
      const p = payload as XtsDecryptWorkerPayload;
      const keyCopy = p.key.slice();
      const out = p.data.slice();
      try {
        const half = Math.floor(keyCopy.length / 2);
        const cipherData = new AesCipher(keyCopy.subarray(0, half));
        const cipherTweak = new AesCipher(keyCopy.subarray(half));
        const sectorSize = Math.max(512, p.sectorSize || 512);
        const totalSectors = Math.ceil(out.length / sectorSize);
        for (let s = 0; s < totalSectors; s++) {
          if (cancelledIds.has(id)) {
            wipeBytes(out);
            postOut({ type: 'error', id, ok: false, error: 'Cancelled', aborted: true });
            return;
          }
          const off = s * sectorSize;
          const end = Math.min(out.length, off + sectorSize);
          const sectorSlice = out.subarray(off, end);
          const decrypted = xtsDecryptSector(
            cipherData,
            cipherTweak,
            p.startSectorIndex + s,
            sectorSlice
          );
          out.set(decrypted.subarray(0, sectorSlice.length), off);
          if ((s & 63) === 0) {
            emitProgress((s / Math.max(1, totalSectors)) * 100, `XTS sector ${s + 1}/${totalSectors}`);
          }
        }
        emitProgress(100, 'XTS decrypt complete');
        postOut({ type: 'result', id, ok: true, data: out }, [out.buffer]);
      } finally {
        wipeBytes(p.key, keyCopy);
      }
      return;
    }

    throw new Error(`Unknown crypto worker task: ${task}`);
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
