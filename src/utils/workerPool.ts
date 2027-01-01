/**
 * @file workerPool.ts
 * @brief Lazily initialized inline Web Worker pool for Disk Bad Sector Scanner v5.0.
 *        Uses dynamic Vite `?worker&inline` bundles so single-file WinPE/offline HTML builds
 *        stay 100% self-contained while headless Node/tsx tests never try to load `?worker&inline`.
 * @license Apache-2.0
 */

import {
  canUseWebWorkers,
  createWorkerAbortError,
  decompressStreamToleratingTrailing,
  FAST_CARVE_SIGNATURES,
  InlineWorkerClient,
  type WorkerCarveHit,
  type WorkerRunOptions
} from '../workers/workerProtocol';
import { argon2HashAsync, argon2HashSync, type Argon2Params } from './argon2Pure';
import {
  computeSha256Hex,
  computeSha256HexAsync,
  repairCorruptJpegHeader,
  repairFragmentedMp4,
  validateContainerStructure,
  type ContainerStructureReport
} from './forensicAudit';
import {
  invokeV5Argon2DeriveHex,
  invokeV5RepairMediaContainer,
  invokeV5ValidateForensicContainer,
  type V5Argon2Variant
} from './nativeEngine/v5ParityBridges';

let cryptoClient: InlineWorkerClient | null = null;
let carveClient: InlineWorkerClient | null = null;
let containerClient: InlineWorkerClient | null = null;
let workerSpawnBlocked = false;

function workersAllowed(): boolean {
  return !workerSpawnBlocked && canUseWebWorkers();
}

async function getCryptoClient(): Promise<InlineWorkerClient | null> {
  if (!workersAllowed()) return null;
  if (!cryptoClient) {
    try {
      const mod = await import('../workers/crypto.worker?worker&inline');
      const probe = new mod.default();
      probe.terminate();
      cryptoClient = new InlineWorkerClient(() => new mod.default());
    } catch {
      workerSpawnBlocked = true;
      return null;
    }
  }
  return cryptoClient;
}

async function getCarveClient(): Promise<InlineWorkerClient | null> {
  if (!workersAllowed()) return null;
  if (!carveClient) {
    try {
      const mod = await import('../workers/carveForensic.worker?worker&inline');
      const probe = new mod.default();
      probe.terminate();
      carveClient = new InlineWorkerClient(() => new mod.default());
    } catch {
      workerSpawnBlocked = true;
      return null;
    }
  }
  return carveClient;
}

async function getContainerClient(): Promise<InlineWorkerClient | null> {
  if (!workersAllowed()) return null;
  if (!containerClient) {
    try {
      const mod = await import('../workers/containerRaid.worker?worker&inline');
      const probe = new mod.default();
      probe.terminate();
      containerClient = new InlineWorkerClient(() => new mod.default());
    } catch {
      workerSpawnBlocked = true;
      return null;
    }
  }
  return containerClient;
}

export function terminateCryptoWorkers(): void {
  cryptoClient?.terminateNow();
}

export function terminateAllWorkers(): void {
  cryptoClient?.terminateNow();
  carveClient?.terminateNow();
  containerClient?.terminateNow();
}

export function isWorkerPoolActive(): boolean {
  return workersAllowed();
}

/**
 * Runs memory-hard RFC 9106 Argon2id/Argon2i/Argon2d inside the inline crypto worker
 * so WebView2 / browser UI threads remain responsive and cancelable.
 */
export async function runArgon2InWorker(
  params: Argon2Params,
  options?: WorkerRunOptions
): Promise<Uint8Array> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  const variant: V5Argon2Variant =
    params.type === 0 ? 'argon2d' : params.type === 1 ? 'argon2i' : 'argon2id';
  const hasExtraAuth = Boolean(
    (params.secret && params.secret.length > 0) ||
      (params.associatedData && params.associatedData.length > 0)
  );
  if (!hasExtraAuth) {
    const nativeDerived = await invokeV5Argon2DeriveHex({
      variant,
      password: params.password,
      salt: params.salt,
      timeCost: params.timeCost,
      memoryKiB: params.memoryKiB,
      parallelism: params.parallelism,
      tagLen: params.hashLength
    });
    if (nativeDerived) {
      if (options?.signal?.aborted) {
        nativeDerived.fill(0);
        throw createWorkerAbortError();
      }
      options?.onProgress?.(100, `Rust ${variant} complete`);
      return nativeDerived;
    }
  }
  const client = await getCryptoClient();
  if (!client) {
    const out = await argon2HashAsync(params);
    if (options?.signal?.aborted) {
      out.fill(0);
      throw createWorkerAbortError();
    }
    return out;
  }

  const pwdCopy = params.password.slice();
  const saltCopy = params.salt.slice();
  const secretCopy = params.secret?.slice();
  const adCopy = params.associatedData?.slice();
  const transfer: Transferable[] = [pwdCopy.buffer, saltCopy.buffer];
  if (secretCopy) transfer.push(secretCopy.buffer);
  if (adCopy) transfer.push(adCopy.buffer);

  return client.run<Argon2Params, Uint8Array>(
    'argon2_hash',
    {
      password: pwdCopy,
      salt: saltCopy,
      timeCost: params.timeCost,
      memoryKiB: params.memoryKiB,
      parallelism: params.parallelism,
      hashLength: params.hashLength,
      type: params.type,
      secret: secretCopy,
      associatedData: adCopy
    },
    { ...options, transfer }
  );
}

/**
 * Computes SHA-256 hex digest off the main thread (falls back to WebCrypto/pure-TS in Node).
 */
export async function computeSha256InWorker(
  bytes: Uint8Array,
  options?: WorkerRunOptions
): Promise<string> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  if (!workersAllowed() || bytes.byteLength < 64 * 1024) {
    return computeSha256HexAsync(bytes);
  }
  const client = await getCarveClient();
  if (!client) {
    return computeSha256HexAsync(bytes);
  }
  const copy = bytes.slice();
  return client.run<Uint8Array, string>('sha256_single', copy, {
    ...options,
    transfer: [copy.buffer]
  });
}

/**
 * Batch-hashes multiple artifacts off the main thread for SHA-256 deduplication.
 */
export async function computeSha256BatchInWorker(
  items: Array<{ id: string; bytes: Uint8Array }>,
  options?: WorkerRunOptions
): Promise<Record<string, string>> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  const client = items.length > 0 ? await getCarveClient() : null;
  if (!client || items.length === 0) {
    const out: Record<string, string> = {};
    for (let i = 0; i < items.length; i++) {
      if (options?.signal?.aborted) throw createWorkerAbortError();
      out[items[i].id] = computeSha256Hex(items[i].bytes);
      options?.onProgress?.(((i + 1) / items.length) * 100, `SHA-256 ${i + 1}/${items.length}`);
    }
    return out;
  }
  const copies = items.map(it => ({ id: it.id, bytes: it.bytes.slice() }));
  const transfer = copies.map(c => c.bytes.buffer);
  return client.run<typeof copies, Record<string, string>>('sha256_batch', copies, {
    ...options,
    transfer
  });
}

export async function validateContainerInWorker(
  bytes: Uint8Array,
  ext: string,
  options?: WorkerRunOptions
): Promise<ContainerStructureReport> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  const normalizedExt = ext.trim().toLowerCase().replace(/^\./, '');
  const rustSupported = ['png', 'jpg', 'jpeg', 'mp4', 'mov'].includes(normalizedExt);
  const nativeVal = rustSupported ? await invokeV5ValidateForensicContainer(bytes, normalizedExt) : null;
  if (nativeVal) {
    if (options?.signal?.aborted) throw createWorkerAbortError();
    const detailText = nativeVal.detail || '';
    const hasFlag = (name: string): boolean | undefined => {
      const m = detailText.match(new RegExp(`\\b${name}=(true|false)\\b`, 'i'));
      return m ? m[1].toLowerCase() === 'true' : undefined;
    };
    const isJpeg = normalizedExt === 'jpg' || normalizedExt === 'jpeg' || nativeVal.format === 'jpeg' || nativeVal.format === 'jpg';
    const isMp4 = normalizedExt === 'mp4' || normalizedExt === 'mov';
    const isPng = normalizedExt === 'png' || nativeVal.format === 'png';

    const hasHeader = isJpeg
      ? hasFlag('SOI') ?? !nativeVal.issues.some(i => /SOI|header|signature|magic/i.test(i))
      : isMp4
      ? hasFlag('ftyp') ?? !nativeVal.issues.some(i => /ftyp|header|signature|magic/i.test(i))
      : nativeVal.isValid || !nativeVal.issues.some(i => /header|signature|magic/i.test(i));

    const hasFooter = isJpeg
      ? hasFlag('EOI') ?? !nativeVal.issues.some(i => /EOI|footer|terminator/i.test(i))
      : isMp4
      ? hasFlag('moov') ?? !nativeVal.issues.some(i => /moov|footer|truncated/i.test(i))
      : nativeVal.isValid || !nativeVal.issues.some(i => /footer|IEND|trailer|truncated/i.test(i));

    const details: ContainerStructureReport['details'] = {};
    if (isJpeg) {
      const sofFlag = hasFlag('SOF');
      const sosFlag = hasFlag('SOS');
      if (sofFlag !== undefined) details.hasSof = sofFlag;
      details.hasDht = hasFlag('DHT') ?? !nativeVal.issues.some(i => /DHT/i.test(i));
      if (sosFlag !== undefined) details.hasSos = sosFlag;
    } else if (isMp4) {
      details.hasFtyp = hasHeader;
      details.hasMoov = hasFlag('moov') ?? !nativeVal.issues.some(i => /moov/i.test(i));
      details.hasMdat = hasFlag('mdat') ?? !nativeVal.issues.some(i => /mdat/i.test(i));
    } else if (isPng) {
      const mChunks = detailText.match(/Checked\s+(\d+)\s+PNG/i);
      if (mChunks) details.chunkCount = Number(mChunks[1]);
    }

    return {
      format: isJpeg ? 'jpg' : nativeVal.format,
      valid: nativeVal.isValid,
      hasHeader,
      hasFooter,
      crcErrors: nativeVal.issues.filter(i => /crc/i.test(i)).length,
      warnings: nativeVal.issues,
      details
    };
  }
  if (!workersAllowed() || bytes.byteLength < 128 * 1024) {
    return validateContainerStructure(bytes, normalizedExt);
  }
  const client = await getCarveClient();
  if (!client) {
    return validateContainerStructure(bytes, normalizedExt);
  }
  const copy = bytes.slice();
  return client.run<{ bytes: Uint8Array; ext: string }, ContainerStructureReport>(
    'validate_container',
    { bytes: copy, ext: normalizedExt },
    { ...options, transfer: [copy.buffer] }
  );
}

export async function repairMediaInWorker(
  bytes: Uint8Array,
  ext: string,
  options?: WorkerRunOptions
): Promise<{ repaired: Uint8Array; actions: string[] }> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  const normalizedExt = ext.trim().toLowerCase().replace(/^\./, '');
  const nativeRep = await invokeV5RepairMediaContainer(bytes, normalizedExt);
  if (nativeRep) {
    if (options?.signal?.aborted) throw createWorkerAbortError();
    return nativeRep;
  }
  const client = await getCarveClient();
  if (!client) {
    if (normalizedExt === 'jpg' || normalizedExt === 'jpeg') {
      const res = repairCorruptJpegHeader(bytes);
      return { repaired: res.repaired, actions: res.actions };
    }
    if (normalizedExt === 'mp4' || normalizedExt === 'mov') {
      const res = repairFragmentedMp4(bytes);
      return { repaired: res.repaired, actions: res.actions };
    }
    return { repaired: bytes.slice(), actions: ['No structural repair handler for format'] };
  }
  const copy = bytes.slice();
  const res = await client.run<
    { bytes: Uint8Array; ext: string },
    { repaired: Uint8Array; actions?: string[] }
  >('repair_media', { bytes: copy, ext: normalizedExt }, { ...options, transfer: [copy.buffer] });
  return {
    repaired: res.repaired,
    actions: res.actions ?? []
  };
}

export async function carveChunkInWorker(
  bytes: Uint8Array,
  sectorSize = 512,
  maxHits = 4096,
  options?: WorkerRunOptions
): Promise<WorkerCarveHit[]> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  const client = await getCarveClient();
  if (!client) {
    const hits: WorkerCarveHit[] = [];
    const step = Math.max(512, sectorSize);
    for (let o = 0; o + 16 <= bytes.length; o += step) {
      if (options?.signal?.aborted) throw createWorkerAbortError();
      for (const s of FAST_CARVE_SIGNATURES) {
        const hOff = s.headerOffset ?? 0;
        if (o + hOff + s.header.length > bytes.length) continue;
        let ok = true;
        for (let i = 0; i < s.header.length; i++) {
          if (bytes[o + hOff + i] !== s.header[i]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          hits.push({ offset: o, ext: s.ext, mime: s.mime });
          if (hits.length >= maxHits) return hits;
          break;
        }
      }
    }
    return hits;
  }
  const copy = bytes.slice();
  return client.run<
    { bytes: Uint8Array; sectorSize: number; maxHits: number },
    WorkerCarveHit[]
  >('carve_chunk', { bytes: copy, sectorSize, maxHits }, { ...options, transfer: [copy.buffer] });
}

export async function reconstructRaid5XorInWorker(
  presentBlocks: Uint8Array[],
  targetLength: number,
  options?: WorkerRunOptions
): Promise<Uint8Array> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  if (!workersAllowed() || targetLength < 64 * 1024) {
    const out = new Uint8Array(targetLength);
    for (const blk of presentBlocks) {
      const end = Math.min(targetLength, blk.byteLength);
      for (let i = 0; i < end; i++) out[i] ^= blk[i];
    }
    return out;
  }
  const client = await getContainerClient();
  if (!client) {
    const out = new Uint8Array(targetLength);
    for (const blk of presentBlocks) {
      const end = Math.min(targetLength, blk.byteLength);
      for (let i = 0; i < end; i++) out[i] ^= blk[i];
    }
    return out;
  }
  const copies = presentBlocks.map(b => b.slice());
  return client.run<
    { presentBlocks: Uint8Array[]; targetLength: number },
    Uint8Array
  >(
    'raid5_xor',
    { presentBlocks: copies, targetLength },
    { ...options, transfer: copies.map(c => c.buffer) }
  );
}

export async function decompressChunkInWorker(
  bytes: Uint8Array,
  format: 'deflate' | 'deflate-raw' | 'gzip',
  options?: WorkerRunOptions
): Promise<Uint8Array> {
  if (options?.signal?.aborted) throw createWorkerAbortError();
  if (!workersAllowed() || bytes.byteLength < 32 * 1024) {
    return decompressStreamToleratingTrailing(bytes, format);
  }
  const client = await getContainerClient();
  if (!client) {
    return decompressStreamToleratingTrailing(bytes, format);
  }
  const copy = bytes.slice();
  return client.run<{ bytes: Uint8Array; format: string }, Uint8Array>(
    'decompress_chunk',
    { bytes: copy, format },
    { ...options, transfer: [copy.buffer] }
  );
}

export { argon2HashSync };
