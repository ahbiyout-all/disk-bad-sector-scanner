/**
 * @file v5ParityBridges.ts
 * @brief Modular Tauri v2 IPC bridges for all 6 v5.1 native Rust parity commands
 *        exposed in `src-tauri/src/v5_parity_commands.rs`.
 *        Returns `null` outside Tauri Desktop or on IPC failure so callers degrade
 *        cleanly to the Web Worker / pure-TS parity engines.
 * @license Apache-2.0
 */

import { getTauriInvokeFn, isTauriDesktopRuntime } from './tauriIoBridges';

export interface V5VirtualContainerInfo {
  format: string;
  virtualSizeBytes: number;
  sectorSize: number;
  blockSizeBytes: number;
  description: string;
  supportsCompressedChunks: boolean;
}

export interface V5MultiOsSuperblockInfo {
  kind: string;
  blockSize: number;
  totalBlocks: number;
  totalBytes: number;
  label: string;
  isEncryptedHint: boolean;
  detail: string;
}

export interface V5MultiOsVolumeHit {
  fsKind: string;
  name: string;
  path: string;
  byteOffset: number;
  sizeBytes: number;
  isDeleted: boolean;
}

export interface V5MultiOsFsInspectResult {
  superblock: V5MultiOsSuperblockInfo | null;
  hitCount: number;
  hits: V5MultiOsVolumeHit[];
}

export interface V5RaidMemberPayload {
  id: string;
  bytes: Uint8Array;
  isMissing?: boolean;
}

export interface V5RaidCandidate {
  level: string;
  stripeSizeBytes: number;
  diskOrder: string[];
  score: number;
  reason: string;
}

export interface V5ForensicValidationResult {
  format: string;
  isValid: boolean;
  canAutoRepair: boolean;
  issues: string[];
  detail: string;
}

export interface V5MediaRepairResult {
  repaired: Uint8Array;
  actions: string[];
}

export type V5Argon2Variant = 'argon2d' | 'argon2i' | 'argon2id';

export interface V5Argon2DeriveParams {
  variant: V5Argon2Variant;
  password: Uint8Array;
  salt: Uint8Array;
  timeCost: number;
  memoryKiB: number;
  parallelism: number;
  tagLen: number;
}

export interface V5EngineAccelerationStatus {
  mode: 'tauri-rust' | 'web-worker' | 'main-thread';
  label: string;
  labelEn: string;
  nativeIpcActive: boolean;
}

/**
 * Returns the active v5.1 compute acceleration tier for UI transparency.
 */
export function getV5AccelerationStatus(): V5EngineAccelerationStatus {
  if (isTauriDesktopRuntime()) {
    return {
      mode: 'tauri-rust',
      label: 'Rust 네이티브 v5.1',
      labelEn: 'Rust Native v5.1',
      nativeIpcActive: true
    };
  }
  const hasWorker = typeof Worker !== 'undefined' && typeof Blob !== 'undefined';
  if (hasWorker) {
    return {
      mode: 'web-worker',
      label: 'Web Worker v5.1',
      labelEn: 'Web Worker v5.1',
      nativeIpcActive: false
    };
  }
  return {
    mode: 'main-thread',
    label: 'TS 패리티 v5.1',
    labelEn: 'TS Parity v5.1',
    nativeIpcActive: false
  };
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * 1) Inspect a virtual or forensic disk container file path via native Rust IPC
 *    (`v5_inspect_virtual_container`).
 */
export async function invokeV5InspectVirtualContainer(
  path: string
): Promise<V5VirtualContainerInfo | null> {
  const invoke = getTauriInvokeFn();
  if (!invoke || !path.trim()) return null;
  try {
    const res = (await invoke('v5_inspect_virtual_container', { path })) as Partial<V5VirtualContainerInfo> | null;
    if (!res || typeof res.format !== 'string') return null;
    return {
      format: res.format,
      virtualSizeBytes: Number(res.virtualSizeBytes || 0),
      sectorSize: Number(res.sectorSize || 512),
      blockSizeBytes: Number(res.blockSizeBytes || 0),
      description: String(res.description || ''),
      supportsCompressedChunks: Boolean(res.supportsCompressedChunks)
    };
  } catch {
    return null;
  }
}

/**
 * 2) Inspect multi-OS filesystem superblocks & markers (HFS+/HFSX/XFS/APFS/Btrfs)
 *    via native Rust IPC (`v5_inspect_multi_os_fs`).
 */
export async function invokeV5InspectMultiOsFs(
  bytes: Uint8Array
): Promise<V5MultiOsFsInspectResult | null> {
  const invoke = getTauriInvokeFn();
  if (!invoke || bytes.byteLength === 0) return null;
  try {
    const res = (await invoke('v5_inspect_multi_os_fs', {
      bytes: Array.from(bytes)
    })) as Partial<V5MultiOsFsInspectResult> | null;
    if (!res) return null;
    const sb = res.superblock;
    const hits = Array.isArray(res.hits) ? res.hits : [];
    return {
      superblock:
        sb && typeof sb.kind === 'string'
          ? {
              kind: sb.kind,
              blockSize: Number(sb.blockSize || 0),
              totalBlocks: Number(sb.totalBlocks || 0),
              totalBytes: Number(sb.totalBytes || 0),
              label: String(sb.label || ''),
              isEncryptedHint: Boolean(sb.isEncryptedHint),
              detail: String(sb.detail || '')
            }
          : null,
      hitCount: typeof res.hitCount === 'number' ? res.hitCount : hits.length,
      hits: hits.map(h => ({
        fsKind: String(h.fsKind || ''),
        name: String(h.name || ''),
        path: String(h.path || ''),
        byteOffset: Number(h.byteOffset || 0),
        sizeBytes: Number(h.sizeBytes || 0),
        isDeleted: Boolean(h.isDeleted)
      }))
    };
  } catch {
    return null;
  }
}

/**
 * 3) Auto-detect software RAID geometry (level, stripe size, disk order)
 *    via native Rust IPC (`v5_auto_detect_raid`).
 */
export async function invokeV5AutoDetectRaid(
  members: V5RaidMemberPayload[],
  stripeCandidates?: number[]
): Promise<V5RaidCandidate[] | null> {
  const invoke = getTauriInvokeFn();
  if (!invoke || members.length < 2) return null;
  try {
    const serialized = members.map(m => ({
      id: m.id,
      bytes: Array.from(m.bytes),
      isMissing: Boolean(m.isMissing)
    }));
    const res = await invoke('v5_auto_detect_raid', {
      members: serialized,
      stripeCandidates: stripeCandidates ?? null
    });
    if (!Array.isArray(res)) return null;
    return res
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map(c => ({
        level: String(c.level || ''),
        stripeSizeBytes: Number(c.stripeSizeBytes || 0),
        diskOrder: Array.isArray(c.diskOrder) ? c.diskOrder.map(String) : [],
        score: Number(c.score || 0),
        reason: String(c.reason || '')
      }));
  } catch {
    return null;
  }
}

/**
 * 4) Validate forensic media container structure (JPG/PNG/MP4/MOV/PDF/ZIP/OOXML)
 *    via native Rust IPC (`v5_validate_forensic_container`).
 */
export async function invokeV5ValidateForensicContainer(
  bytes: Uint8Array,
  ext: string
): Promise<V5ForensicValidationResult | null> {
  const invoke = getTauriInvokeFn();
  if (!invoke || bytes.byteLength === 0) return null;
  try {
    const res = (await invoke('v5_validate_forensic_container', {
      bytes: Array.from(bytes),
      ext
    })) as Partial<V5ForensicValidationResult> | null;
    if (!res || typeof res.format !== 'string') return null;
    return {
      format: res.format,
      isValid: Boolean(res.isValid),
      canAutoRepair: Boolean(res.canAutoRepair),
      issues: Array.isArray(res.issues) ? res.issues.map(String) : [],
      detail: String(res.detail || '')
    };
  } catch {
    return null;
  }
}

/**
 * 5) Repair corrupt JPEG EOI or fragmented MP4/MOV Fast-Start structure
 *    via native Rust IPC (`v5_repair_media_container`).
 */
export async function invokeV5RepairMediaContainer(
  bytes: Uint8Array,
  ext: string
): Promise<V5MediaRepairResult | null> {
  const invoke = getTauriInvokeFn();
  if (!invoke || bytes.byteLength === 0) return null;
  try {
    const res = (await invoke('v5_repair_media_container', {
      bytes: Array.from(bytes),
      ext
    })) as { repairedBytes?: unknown; actions?: unknown } | null;
    if (!res || !Array.isArray(res.repairedBytes)) return null;
    const repaired = Uint8Array.from(res.repairedBytes, v => Number(v) & 0xff);
    return {
      repaired,
      actions: Array.isArray(res.actions) ? res.actions.map(String) : []
    };
  } catch {
    return null;
  }
}

/**
 * 6) Derive memory-hard RFC 9106 Argon2id/Argon2i/Argon2d digest on Rust's
 *    blocking thread pool (`v5_argon2_derive_hex`).
 *    Always zeroes the caller-copied password array after invoking IPC.
 */
export async function invokeV5Argon2DeriveHex(
  params: V5Argon2DeriveParams
): Promise<Uint8Array | null> {
  const invoke = getTauriInvokeFn();
  if (!invoke) return null;
  const pwdArr = Array.from(params.password);
  const saltArr = Array.from(params.salt);
  try {
    const hex = await invoke('v5_argon2_derive_hex', {
      variant: params.variant,
      password: pwdArr,
      salt: saltArr,
      timeCost: Math.max(1, Math.floor(params.timeCost)),
      memoryKib: Math.max(8, Math.floor(params.memoryKiB)),
      parallelism: Math.max(1, Math.floor(params.parallelism)),
      tagLen: Math.max(4, Math.floor(params.tagLen))
    });
    if (typeof hex !== 'string') return null;
    return hexToBytes(hex);
  } catch {
    return null;
  } finally {
    pwdArr.fill(0);
    saltArr.fill(0);
  }
}
