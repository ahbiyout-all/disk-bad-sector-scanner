/**
 * @file workerProtocol.ts
 * @brief Typed RPC protocol for cancelable inline Web Workers with Transferable buffers,
 *        throttled progress updates, hard termination on abort, and headless Node fallback.
 * @license Apache-2.0
 */

export interface WorkerProgressEvent {
  type: 'progress';
  id: number;
  pct: number;
  stage: string;
}

export interface WorkerResultEvent<T = unknown> {
  type: 'result';
  id: number;
  ok: true;
  data: T;
}

export interface WorkerErrorEvent {
  type: 'error';
  id: number;
  ok: false;
  error: string;
  aborted?: boolean;
}

export type WorkerOutboundMessage<T = unknown> =
  | WorkerProgressEvent
  | WorkerResultEvent<T>
  | WorkerErrorEvent;

export interface WorkerInboundRequest<P = unknown> {
  type: 'run';
  id: number;
  task: string;
  payload: P;
}

export interface WorkerInboundCancel {
  type: 'cancel';
  id: number;
}

export type WorkerInboundMessage<P = unknown> =
  | WorkerInboundRequest<P>
  | WorkerInboundCancel;

export interface WorkerRunOptions {
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
  transfer?: Transferable[];
  /** Grace window before force-terminating an unresponsive worker after abort. */
  terminateGraceMs?: number;
}

export type WorkerFactory = () => Worker;

export interface CarveSignatureSpec {
  ext: string;
  mime: string;
  header: number[];
  headerOffset?: number;
}

export interface WorkerCarveHit {
  offset: number;
  ext: string;
  mime: string;
}

export const FAST_CARVE_SIGNATURES: CarveSignatureSpec[] = [
  { ext: 'jpg', mime: 'image/jpeg', header: [0xff, 0xd8, 0xff] },
  { ext: 'png', mime: 'image/png', header: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { ext: 'pdf', mime: 'application/pdf', header: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { ext: 'zip', mime: 'application/zip', header: [0x50, 0x4b, 0x03, 0x04] },
  { ext: 'gif', mime: 'image/gif', header: [0x47, 0x49, 0x46, 0x38] },
  { ext: '7z', mime: 'application/x-7z-compressed', header: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { ext: 'rar', mime: 'application/x-rar-compressed', header: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
  { ext: 'gz', mime: 'application/gzip', header: [0x1f, 0x8b, 0x08] },
  { ext: 'mp4', mime: 'video/mp4', header: [0x66, 0x74, 0x79, 0x70], headerOffset: 4 },
  { ext: 'sqlite', mime: 'application/x-sqlite3', header: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66] },
  { ext: 'elf', mime: 'application/x-elf', header: [0x7f, 0x45, 0x4c, 0x46] },
  { ext: 'flac', mime: 'audio/flac', header: [0x66, 0x4c, 0x61, 0x43] },
  { ext: 'ogg', mime: 'audio/ogg', header: [0x4f, 0x67, 0x67, 0x53] }
];

export function createWorkerAbortError(message = 'Worker task cancelled by user'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Throttles worker -> main progress messages (~12 Hz max) while always allowing 0% and 100%.
 */
export function createProgressThrottler(
  emit: (pct: number, stage: string) => void,
  minIntervalMs = 80
): (pct: number, stage: string) => void {
  let lastEmitAt = 0;
  return (pct: number, stage: string) => {
    const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (clamped === 0 || clamped >= 100 || now - lastEmitAt >= minIntervalMs) {
      lastEmitAt = now;
      emit(clamped, stage);
    }
  };
}

export function canUseWebWorkers(): boolean {
  return typeof Worker === 'function' && typeof window !== 'undefined';
}

/**
 * Manages a lazily instantiated inline Web Worker instance with per-call cancellation
 * and automatic recreation if force-terminated on abort.
 */
export class InlineWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
      onProgress?: (pct: number, stage: string) => void;
      cleanupAbort?: () => void;
    }
  >();

  constructor(private readonly createWorker: WorkerFactory) {}

  private ensureWorker(): Worker {
    if (!this.worker) {
      const w = this.createWorker();
      w.onmessage = (ev: MessageEvent<WorkerOutboundMessage>) => {
        const msg = ev.data;
        if (!msg || typeof msg.id !== 'number') return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;

        if (msg.type === 'progress') {
          entry.onProgress?.(msg.pct, msg.stage);
          return;
        }

        this.pending.delete(msg.id);
        entry.cleanupAbort?.();
        if (msg.type === 'result') {
          entry.resolve(msg.data);
        } else {
          const err = msg.aborted ? createWorkerAbortError(msg.error) : new Error(msg.error);
          entry.reject(err);
        }
      };
      w.onerror = ev => {
        const message = ev.message || 'Inline worker runtime error';
        this.rejectAll(new Error(message));
        this.terminateNow();
      };
      this.worker = w;
    }
    return this.worker;
  }

  private rejectAll(reason: Error): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      entry.cleanupAbort?.();
      entry.reject(reason);
    }
  }

  public terminateNow(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore termination failures
      }
      this.worker = null;
    }
    this.rejectAll(createWorkerAbortError('Worker terminated'));
  }

  public run<TPayload, TResult>(
    task: string,
    payload: TPayload,
    options?: WorkerRunOptions
  ): Promise<TResult> {
    if (options?.signal?.aborted) {
      return Promise.reject(createWorkerAbortError());
    }

    const id = this.nextId++;
    const worker = this.ensureWorker();
    const graceMs = options?.terminateGraceMs ?? 60;

    return new Promise<TResult>((resolve, reject) => {
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => {
        try {
          const cancelMsg: WorkerInboundCancel = { type: 'cancel', id };
          worker.postMessage(cancelMsg);
        } catch {
          // Ignore postMessage failure if terminating
        }
        if (graceTimer) clearTimeout(graceTimer);
        graceTimer = setTimeout(() => {
          if (this.pending.has(id)) {
            this.pending.delete(id);
            reject(createWorkerAbortError());
            // Hard-terminate worker if stuck inside synchronous KDF/carving loop
            this.terminateNow();
          }
        }, graceMs);
      };

      const cleanupAbort = () => {
        if (graceTimer) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        options?.signal?.removeEventListener('abort', onAbort);
      };

      if (options?.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress: options?.onProgress,
        cleanupAbort
      });

      const req: WorkerInboundRequest<TPayload> = { type: 'run', id, task, payload };
      try {
        if (options?.transfer && options.transfer.length > 0) {
          worker.postMessage(req, options.transfer);
        } else {
          worker.postMessage(req);
        }
      } catch (err) {
        this.pending.delete(id);
        cleanupAbort();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

export type SupportedDecompressionFormat = 'deflate' | 'deflate-raw' | 'gzip';

async function strictDecompressStream(
  bytes: Uint8Array,
  format: SupportedDecompressionFormat
): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const ds = new DecompressionStream(format as CompressionFormat);
  const reader = ds.readable.getReader();
  const writer = ds.writable.getWriter();
  const chunks: Uint8Array[] = [];
  let total = 0;

  const writeDone = writer.write(copy).then(() => writer.close());
  writeDone.catch(() => {
    // Rejection is observed via await writeDone or reader.read()
  });

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  await writeDone;

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function readErrorCodeAndMessage(err: unknown): { code: string; message: string } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const message = err instanceof Error ? err.message : String(err ?? '');
  return { code, message };
}

function classifyDecompressionError(err: unknown): 'trailing' | 'truncated' | 'other' {
  const candidates: Array<{ code: string; message: string }> = [readErrorCodeAndMessage(err)];
  let cur: unknown = err;
  for (let depth = 0; depth < 2; depth++) {
    if (typeof cur === 'object' && cur !== null && 'cause' in cur) {
      cur = (cur as { cause?: unknown }).cause;
      if (cur) candidates.push(readErrorCodeAndMessage(cur));
    } else {
      break;
    }
  }
  for (const { code, message } of candidates) {
    if (
      code === 'ERR_TRAILING_JUNK_AFTER_STREAM_END' ||
      /trailing|junk|extra\s+bytes|unexpected\s+input\s+after/i.test(message)
    ) {
      return 'trailing';
    }
  }
  for (const { code, message } of candidates) {
    if (
      code === 'Z_BUF_ERROR' ||
      /unexpected\s+end|truncated|incomplete|unexpected\s+eof/i.test(message)
    ) {
      return 'truncated';
    }
  }
  return 'other';
}

function isGzipTrailingMemberError(err: unknown): boolean {
  const candidates: Array<{ code: string; message: string }> = [readErrorCodeAndMessage(err)];
  let cur: unknown = err;
  for (let depth = 0; depth < 2; depth++) {
    if (typeof cur === 'object' && cur !== null && 'cause' in cur) {
      cur = (cur as { cause?: unknown }).cause;
      if (cur) candidates.push(readErrorCodeAndMessage(cur));
    } else {
      break;
    }
  }
  return candidates.some(
    ({ code, message }) =>
      code === 'ERR_TRAILING_JUNK_AFTER_STREAM_END' ||
      code === 'Z_BUF_ERROR' ||
      /trailing|junk|incorrect\s+header\s+check|unknown\s+compression\s+method|unexpected\s+end|unexpected\s+eof/i.test(
        message
      )
  );
}

function parseGzipHeaderLength(bytes: Uint8Array): number {
  if (bytes.byteLength < 18) return -1;
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 0x08) return -1;
  const flg = bytes[3];
  if ((flg & 0xe0) !== 0) return -1; // reserved flag bits
  let pos = 10;
  if ((flg & 0x04) !== 0) {
    // FEXTRA
    if (pos + 2 > bytes.byteLength) return -1;
    const xlen = bytes[pos] | (bytes[pos + 1] << 8);
    pos += 2 + xlen;
  }
  if ((flg & 0x08) !== 0) {
    // FNAME
    while (pos < bytes.byteLength && bytes[pos] !== 0) pos++;
    pos++;
  }
  if ((flg & 0x10) !== 0) {
    // FCOMMENT
    while (pos < bytes.byteLength && bytes[pos] !== 0) pos++;
    pos++;
  }
  if ((flg & 0x02) !== 0) {
    // FHCRC
    pos += 2;
  }
  return pos + 8 < bytes.byteLength ? pos : -1;
}

async function tryDecompressFirstGzipMember(
  bytes: Uint8Array,
  firstErr: unknown
): Promise<Uint8Array> {
  const headerLen = parseGzipHeaderLength(bytes);
  if (headerLen < 0) throw firstErr;
  const maxRawLen = bytes.byteLength - headerLen - 8;
  if (maxRawLen < 2) throw firstErr;

  const rawSlice = bytes.subarray(headerLen, headerLen + maxRawLen);
  let lo = 1;
  let hi = maxRawLen;
  let foundExact = false;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    try {
      await strictDecompressStream(rawSlice.subarray(0, mid), 'deflate-raw');
      foundExact = true;
      if (lo === hi) break;
      hi = mid;
    } catch (probeErr) {
      const kind = classifyDecompressionError(probeErr);
      if (kind === 'truncated') {
        lo = mid + 1;
      } else if (kind === 'trailing') {
        if (mid === lo) throw firstErr;
        hi = mid - 1;
      } else {
        throw firstErr;
      }
    }
  }

  const memberEnd = headerLen + lo + 8;
  if (!foundExact || memberEnd >= bytes.byteLength) {
    throw firstErr;
  }
  // Re-run strict gzip decompression on the exact first member so zlib verifies header, FHCRC, CRC32, and ISIZE.
  return await strictDecompressStream(bytes.subarray(0, memberEnd), 'gzip');
}

/**
 * Inflates deflate / deflate-raw / gzip payloads via Web DecompressionStream.
 * Fast-paths exact streams and falls back to checksum-verified prefix narrowing when
 * container framing (EWF E01 table spans, QCOW2 sector rounding, ZIP descriptors) includes
 * trailing padding or checksum bytes after Z_STREAM_END.
 */
export async function decompressStreamToleratingTrailing(
  bytes: Uint8Array,
  format: SupportedDecompressionFormat
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream API is unavailable in this runtime');
  }
  try {
    return await strictDecompressStream(bytes, format);
  } catch (firstErr) {
    if (bytes.byteLength <= 1) {
      throw firstErr;
    }
    if (format === 'gzip' && isGzipTrailingMemberError(firstErr)) {
      return await tryDecompressFirstGzipMember(bytes, firstErr);
    }
    if (classifyDecompressionError(firstErr) !== 'trailing') {
      throw firstErr;
    }
    let lo = 1;
    let hi = bytes.byteLength - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      try {
        return await strictDecompressStream(bytes.subarray(0, mid), format);
      } catch (probeErr) {
        const kind = classifyDecompressionError(probeErr);
        if (kind === 'trailing') {
          hi = mid - 1;
        } else if (kind === 'truncated') {
          lo = mid + 1;
        } else {
          throw firstErr;
        }
      }
    }
    throw firstErr;
  }
}

