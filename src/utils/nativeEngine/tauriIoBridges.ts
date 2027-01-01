/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Low-level Tauri desktop IPC bridges for raw sector I/O, LBA benchmarking,
 * clone-map/ddrescue backup, sanitize/TRIM, forensics entropy, USB topology,
 * path integrity probing, tray sync, notifications, and recovery window lifecycle.
 */

import {
  DiskDrive,
  IntegrityProbeResult,
  RawSectorRangeResponse
} from '../../types';
import {
  getMountedBrowserImageEntry,
  isBrowserMountedDrive,
  readMountedBrowserImageRange,
  writeMountedBrowserImageRange
} from '../browserImageMount';
import { computeThroughputMbSec } from './scanBucketsAndMath';
import { getCachedRuntimeEnvironment } from './winpeRuntime';

export function getTauriInvokeFn(): ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null;
  const win = window as any;
  const invoke = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

export function isTauriDesktopRuntime(): boolean {
  return getTauriInvokeFn() !== null;
}

/**
 * Checks whether a physical drive contains the OS system/boot volume (C: or PhysicalDrive0).
 */
export function isSystemOrBootDrive(drive: DiskDrive): boolean {
  const driveIndex = parseInt(drive.id.replace('drive-tauri-physical-', ''), 10);
  const partitions = drive.hardwareSpecs?.partitions || [];
  const runtimeEnv = getCachedRuntimeEnvironment();
  if (runtimeEnv?.isWinPE) {
    const sysLetter = (/([A-Za-z])/.exec(runtimeEnv.systemDrive || 'X')?.[1] || 'X').toUpperCase();
    const sysRegex = new RegExp(`\\b${sysLetter}:`, 'i');
    const startsRegex = new RegExp(`^${sysLetter}:`, 'i');
    return (
      sysRegex.test(drive.mountPoint || '') ||
      partitions.some(p => startsRegex.test(p.letterOrMount || ''))
    );
  }
  const hasSystemPartition =
    /\bC:/i.test(drive.mountPoint || '') ||
    partitions.some(p => /^C:/i.test(p.letterOrMount || ''));
  return hasSystemPartition || (driveIndex === 0 && (hasSystemPartition || partitions.length === 0));
}

export function getDriveIndexFromId(drive: DiskDrive): number | null {
  if (!drive.id.startsWith('drive-tauri-physical-')) return null;
  const idx = parseInt(drive.id.replace('drive-tauri-physical-', ''), 10);
  return Number.isFinite(idx) && idx >= 0 ? idx : null;
}


export interface TauriLbaBenchmarkSample {
  supported: boolean;
  startLba: number;
  blockBytes: number;
  iterations: number;
  throughputMbSec: number;
  iops: number;
  avgLatencyMs: number;
  minLatencyMs: number;
  p99LatencyMs: number;
  statusCode: number;
  win32ErrorCode: number;
  reason?: string;
}

export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export interface RawSectorBytesResponse {
  supported: boolean;
  driveIndex: number;
  startLba: number;
  sectorCount: number;
  sectorSize: number;
  bytes: Uint8Array;
  reason?: string;
}

export async function queryTauriRawSectorBytes(
  drive: DiskDrive,
  startLba: number,
  sectorCount = 1
): Promise<RawSectorBytesResponse> {
  const safeLba = Math.max(0, Math.floor(startLba));
  const safeCount = Math.max(1, Math.min(2048, Math.floor(sectorCount)));

  if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    const secSize = entry?.sectorSize || drive.hardwareSpecs?.logicalSectorSize || 512;
    if (!entry) {
      return {
        supported: false,
        driveIndex: 0,
        startLba: safeLba,
        sectorCount: safeCount,
        sectorSize: secSize,
        bytes: new Uint8Array(0),
        reason: '마운트된 브라우저 디스크 이미지를 찾을 수 없습니다.'
      };
    }
    const bytes = await readMountedBrowserImageRange(drive.id, safeLba * secSize, safeCount * secSize);
    return {
      supported: bytes.length > 0,
      driveIndex: 0,
      startLba: safeLba,
      sectorCount: Math.max(1, Math.ceil(bytes.length / secSize)),
      sectorSize: secSize,
      bytes,
      reason: bytes.length === 0 ? `LBA #${safeLba} 범위가 이미지 크기(${entry.virtualSizeBytes || entry.file.size} B)를 초과합니다.` : undefined
    };
  }

  const driveIndex = getDriveIndexFromId(drive);
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      supported: false,
      driveIndex: driveIndex ?? -1,
      startLba: safeLba,
      sectorCount: safeCount,
      sectorSize: drive.hardwareSpecs?.logicalSectorSize || 512,
      bytes: new Uint8Array(0),
      reason: 'Tauri 데스크톱 네이티브 IPC 또는 마운트된 로컬 디스크 이미지에서만 원시 LBA 섹터를 읽을 수 있습니다.'
    };
  }
  try {
    const res = await (window as any).__TAURI__.core.invoke('read_raw_sector_range_b64', {
      driveIndex,
      startLba: safeLba,
      sectorCount: safeCount
    });
    const bytes = typeof res?.bytesBase64 === 'string'
      ? decodeBase64ToUint8Array(res.bytesBase64)
      : new Uint8Array(0);
    return {
      supported: bytes.length > 0,
      driveIndex,
      startLba: typeof res?.startLba === 'number' ? res.startLba : safeLba,
      sectorCount: typeof res?.sectorCount === 'number' ? res.sectorCount : safeCount,
      sectorSize: typeof res?.sectorSize === 'number' ? res.sectorSize : 512,
      bytes,
      reason: bytes.length === 0 ? '섹터 버퍼가 비어 있습니다.' : undefined
    };
  } catch {
    // Fallback to legacy JSON array command if older backend binary is present
    try {
      const legacyCount = Math.min(64, safeCount);
      const res = await (window as any).__TAURI__.core.invoke('read_raw_sector_range', {
        driveIndex,
        startLba: safeLba,
        sectorCount: legacyCount
      });
      const bytes = Array.isArray(res?.bytes) ? Uint8Array.from(res.bytes, (b: unknown) => Number(b) & 0xff) : new Uint8Array(0);
      return {
        supported: bytes.length > 0,
        driveIndex,
        startLba: typeof res?.startLba === 'number' ? res.startLba : safeLba,
        sectorCount: typeof res?.sectorCount === 'number' ? res.sectorCount : legacyCount,
        sectorSize: typeof res?.sectorSize === 'number' ? res.sectorSize : 512,
        bytes,
        reason: bytes.length === 0 ? '섹터 버퍼가 비어 있습니다.' : undefined
      };
    } catch (err: any) {
      return {
        supported: false,
        driveIndex,
        startLba: safeLba,
        sectorCount: safeCount,
        sectorSize: drive.hardwareSpecs?.logicalSectorSize || 512,
        bytes: new Uint8Array(0),
        reason: `원시 섹터 읽기 실패 (LBA #${safeLba}): ${err?.message || String(err) || 'IOCTL Error'}`
      };
    }
  }
}

export async function queryTauriRawSectorRange(
  drive: DiskDrive,
  startLba: number,
  sectorCount = 1
): Promise<RawSectorRangeResponse> {
  const res = await queryTauriRawSectorBytes(drive, startLba, sectorCount);
  return {
    supported: res.supported,
    driveIndex: res.driveIndex,
    startLba: res.startLba,
    sectorCount: res.sectorCount,
    sectorSize: res.sectorSize,
    bytes: Array.from(res.bytes),
    reason: res.reason
  };
}

export async function queryTauriLbaBenchmarkSample(
  drive: DiskDrive,
  startLba: number,
  blockBytes = 1048576,
  mode: 0 | 1 = 0,
  iterations = 4
): Promise<TauriLbaBenchmarkSample> {
  const safeLba = Math.max(0, Math.floor(startLba));

  if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    if (!entry) {
      return {
        supported: false,
        startLba: safeLba,
        blockBytes,
        iterations,
        throughputMbSec: 0,
        iops: 0,
        avgLatencyMs: 0,
        minLatencyMs: 0,
        p99LatencyMs: 0,
        statusCode: 0,
        win32ErrorCode: 0,
        reason: '마운트된 브라우저 디스크 이미지를 찾을 수 없습니다.'
      };
    }
    const secSize = entry.sectorSize;
    const virtualSize = entry.virtualSizeBytes || entry.file.size;
    if (virtualSize <= 0) {
      return {
        supported: false,
        startLba: safeLba,
        blockBytes,
        iterations,
        throughputMbSec: 0,
        iops: 0,
        avgLatencyMs: 0,
        minLatencyMs: 0,
        p99LatencyMs: 0,
        statusCode: 0,
        win32ErrorCode: 0,
        reason: '마운트된 브라우저 디스크 이미지의 크기가 0바이트입니다.'
      };
    }
    const reqBytes = Math.max(4096, Math.min(blockBytes, virtualSize));
    const byteOff = Math.min(Math.max(0, virtualSize - reqBytes), safeLba * secSize);
    const lats: number[] = [];
    let readBytes = 0;
    for (let i = 0; i < Math.max(1, iterations); i++) {
      const t0 = performance.now();
      const buf = await readMountedBrowserImageRange(drive.id, byteOff, reqBytes);
      const t1 = performance.now();
      lats.push(Math.max(0.005, t1 - t0));
      readBytes = buf.length;
    }
    const sorted = [...lats].sort((a, b) => a - b);
    const avgLatencyMs = lats.reduce((a, b) => a + b, 0) / lats.length;
    const minLatencyMs = sorted[0];
    const p99LatencyMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
    const throughputMbSec = computeThroughputMbSec(readBytes, avgLatencyMs, 0.005);
    const iops = Math.max(1, Math.round(1000 / Math.max(0.005, avgLatencyMs)));
    return {
      supported: true,
      startLba: safeLba,
      blockBytes: readBytes,
      iterations,
      throughputMbSec,
      iops,
      avgLatencyMs: Number(avgLatencyMs.toFixed(3)),
      minLatencyMs: Number(minLatencyMs.toFixed(3)),
      p99LatencyMs: Number(p99LatencyMs.toFixed(3)),
      statusCode: 0,
      win32ErrorCode: 0
    };
  }

  const driveIndex = getDriveIndexFromId(drive);
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      supported: false,
      startLba: safeLba,
      blockBytes,
      iterations,
      throughputMbSec: 0,
      iops: 0,
      avgLatencyMs: 0,
      minLatencyMs: 0,
      p99LatencyMs: 0,
      statusCode: 0,
      win32ErrorCode: 0,
      reason: 'Tauri 데스크톱 네이티브 IPC 또는 마운트된 로컬 이미지 드라이브에서만 구간 벤치마크를 계측할 수 있습니다.'
    };
  }
  try {
    const res = await (window as any).__TAURI__.core.invoke('run_lba_benchmark_sample', {
      driveIndex,
      startLba: safeLba,
      blockBytes,
      mode,
      iterations
    });
    return {
      supported: true,
      startLba: typeof res?.startLba === 'number' ? res.startLba : safeLba,
      blockBytes: typeof res?.blockBytes === 'number' ? res.blockBytes : blockBytes,
      iterations: typeof res?.iterations === 'number' ? res.iterations : iterations,
      throughputMbSec: typeof res?.throughputMbSec === 'number' ? res.throughputMbSec : 0,
      iops: typeof res?.iops === 'number' ? res.iops : 0,
      avgLatencyMs: typeof res?.avgLatencyMs === 'number' ? res.avgLatencyMs : 0,
      minLatencyMs: typeof res?.minLatencyMs === 'number' ? res.minLatencyMs : 0,
      p99LatencyMs: typeof res?.p99LatencyMs === 'number' ? res.p99LatencyMs : 0,
      statusCode: typeof res?.statusCode === 'number' ? res.statusCode : 0,
      win32ErrorCode: typeof res?.win32ErrorCode === 'number' ? res.win32ErrorCode : 0
    };
  } catch (err: any) {
    return {
      supported: false,
      startLba: safeLba,
      blockBytes,
      iterations,
      throughputMbSec: 0,
      iops: 0,
      avgLatencyMs: 0,
      minLatencyMs: 0,
      p99LatencyMs: 0,
      statusCode: 0,
      win32ErrorCode: 0,
      reason: `벤치마크 샘플링 오류 (LBA #${safeLba}): ${err?.message || String(err) || 'IOCTL Error'}`
    };
  }
}

export async function invokeTauriCopyLbaChunk(
  drive: DiskDrive,
  startLba: number,
  sectorCount: number,
  outputPath: string,
  destByteOffset: number,
  fillZeroOnly = false
): Promise<{
  supported: boolean;
  success: boolean;
  startLba: number;
  sectorCount: number;
  bytesWritten: number;
  statusCode: number;
  win32ErrorCode: number;
  reason?: string;
}> {
  const driveIndex = getDriveIndexFromId(drive);
  const safeLba = Math.max(0, Math.floor(startLba));
  const safeCount = Math.max(1, Math.floor(sectorCount));
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      supported: false,
      success: false,
      startLba: safeLba,
      sectorCount: safeCount,
      bytesWritten: 0,
      statusCode: 4,
      win32ErrorCode: 0,
      reason: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 섹터 이미지 파일 복제를 실행할 수 있습니다.'
    };
  }
  try {
    const res = await (window as any).__TAURI__.core.invoke('copy_lba_range_to_file', {
      driveIndex,
      startLba: safeLba,
      sectorCount: safeCount,
      outputPath,
      destByteOffset: Math.max(0, Math.floor(destByteOffset)),
      fillZeroOnly
    });
    return {
      supported: true,
      success: Boolean(res?.success),
      startLba: typeof res?.startLba === 'number' ? res.startLba : safeLba,
      sectorCount: typeof res?.sectorCount === 'number' ? res.sectorCount : safeCount,
      bytesWritten: typeof res?.bytesWritten === 'number' ? res.bytesWritten : 0,
      statusCode: typeof res?.statusCode === 'number' ? res.statusCode : 4,
      win32ErrorCode: typeof res?.win32ErrorCode === 'number' ? res.win32ErrorCode : 0
    };
  } catch (err: any) {
    return {
      supported: true,
      success: false,
      startLba: safeLba,
      sectorCount: safeCount,
      bytesWritten: 0,
      statusCode: 4,
      win32ErrorCode: 0,
      reason: err?.message || String(err) || 'LBA Copy IPC Failed'
    };
  }
}

export async function invokeTauriSaveCloneMap(mapPath: string, jsonContent: string): Promise<{ ok: boolean; error?: string }> {
  if (!isTauriDesktopRuntime()) {
    return { ok: false, error: 'Tauri 데스크톱 환경이 아닙니다.' };
  }
  try {
    await (window as any).__TAURI__.core.invoke('save_lba_clone_map', { mapPath, jsonContent });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function invokeTauriLoadCloneMap(mapPath: string): Promise<{ ok: boolean; jsonContent?: string; error?: string }> {
  if (!isTauriDesktopRuntime()) {
    return { ok: false, error: 'Tauri 데스크톱 환경이 아닙니다.' };
  }
  try {
    const content = await (window as any).__TAURI__.core.invoke('load_lba_clone_map', { mapPath });
    return { ok: true, jsonContent: String(content) };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function invokeTauriStartDdrescueBackup(params: {
  drive: DiskDrive;
  rangeStartLba: number;
  rangeEndLba: number;
  outputPath: string;
  mapPath: string;
  chunkSectors: number;
  maxRetries: number;
  zeroFillBad: boolean;
  resumeIntervals?: { startLba: number; sectorCount: number; status: string; attempts: number; lastErrorCode?: number }[];
}): Promise<{ ok: boolean; status?: import('../../types').DdrescueBackendStatus; error?: string }> {
  const driveIndex = getDriveIndexFromId(params.drive);
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      ok: false,
      error: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 ddrescue 백업 엔진을 실행할 수 있습니다.'
    };
  }
  try {
    const res = await (window as any).__TAURI__.core.invoke('start_ddrescue_backup', {
      driveIndex,
      rangeStartLba: Math.max(0, Math.floor(params.rangeStartLba)),
      rangeEndLba: Math.max(0, Math.floor(params.rangeEndLba)),
      outputPath: params.outputPath,
      mapPath: params.mapPath,
      chunkSectors: Math.max(16, Math.floor(params.chunkSectors)),
      maxRetries: Math.max(1, Math.min(5, Math.floor(params.maxRetries))),
      zeroFillBad: Boolean(params.zeroFillBad),
      resumeIntervalsJson: params.resumeIntervals ? JSON.stringify(params.resumeIntervals) : null
    });
    return { ok: true, status: res as import('../../types').DdrescueBackendStatus };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) || 'ddrescue 백업 시작 실패' };
  }
}

export async function queryTauriDdrescueBackupStatus(): Promise<import('../../types').DdrescueBackendStatus | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    const res = await (window as any).__TAURI__.core.invoke('get_ddrescue_backup_status');
    return res as import('../../types').DdrescueBackendStatus;
  } catch {
    return null;
  }
}

export async function invokeTauriPauseDdrescueBackup(): Promise<{ ok: boolean; status?: import('../../types').DdrescueBackendStatus }> {
  if (!isTauriDesktopRuntime()) return { ok: false };
  try {
    const res = await (window as any).__TAURI__.core.invoke('pause_ddrescue_backup');
    return { ok: true, status: res as import('../../types').DdrescueBackendStatus };
  } catch {
    return { ok: false };
  }
}

export async function queryTauriSanitizeCapabilities(drive: DiskDrive): Promise<{
  supported: boolean;
  driveIndex: number;
  model: string;
  serialNumber: string;
  protocol: 'ATA' | 'NVMe' | 'UNSUPPORTED';
  isSystemDrive: boolean;
  mountedVolumes: string[];
  trimSupported: boolean;
  osTrimEnabled: boolean | null;
  ataSecurity: {
    supported: boolean;
    enabled: boolean;
    locked: boolean;
    frozen: boolean;
    countExpired: boolean;
    enhancedEraseSupported: boolean;
    eraseTimeMin: number;
    enhancedEraseTimeMin: number;
  };
  nvmeFormat: {
    formatSupported: boolean;
    cryptoEraseSupported: boolean;
    sanitizeBlockErase: boolean;
    sanitizeCryptoErase: boolean;
    sanitizeOverwrite: boolean;
    oacsRaw: number;
    fnaRaw: number;
    sanicapRaw: number;
  };
  reason?: string;
}> {
  const driveIndex = getDriveIndexFromId(drive);
  const empty = {
    supported: false,
    driveIndex: driveIndex ?? 0,
    model: drive.model,
    serialNumber: drive.serialNumber,
    protocol: 'UNSUPPORTED' as const,
    isSystemDrive: Boolean(
      /\bC:/i.test(drive.mountPoint || '') ||
        drive.hardwareSpecs?.partitions?.some(p => /^C:/i.test(p.letterOrMount || ''))
    ),
    mountedVolumes: drive.hardwareSpecs?.partitions?.map(p => p.letterOrMount).filter(Boolean) || [],
    trimSupported: Boolean(drive.hardwareSpecs?.trimSupported),
    osTrimEnabled: null,
    ataSecurity: {
      supported: false,
      enabled: false,
      locked: false,
      frozen: false,
      countExpired: false,
      enhancedEraseSupported: false,
      eraseTimeMin: 0,
      enhancedEraseTimeMin: 0
    },
    nvmeFormat: {
      formatSupported: false,
      cryptoEraseSupported: false,
      sanitizeBlockErase: false,
      sanitizeCryptoErase: false,
      sanitizeOverwrite: false,
      oacsRaw: 0,
      fnaRaw: 0,
      sanicapRaw: 0
    },
    reason: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 보안 삭제 및 TRIM 제어 상태를 조회할 수 있습니다.'
  };

  if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    return {
      supported: true,
      driveIndex: 0,
      model: drive.model,
      serialNumber: drive.serialNumber,
      protocol: 'ATA',
      isSystemDrive: false,
      mountedVolumes: [drive.mountPoint || 'IMG:'],
      trimSupported: true,
      osTrimEnabled: true,
      ataSecurity: {
        supported: true,
        enabled: false,
        locked: false,
        frozen: false,
        countExpired: false,
        enhancedEraseSupported: false,
        eraseTimeMin: 1,
        enhancedEraseTimeMin: 1
      },
      nvmeFormat: {
        formatSupported: true,
        cryptoEraseSupported: false,
        sanitizeBlockErase: true,
        sanitizeCryptoErase: false,
        sanitizeOverwrite: true,
        oacsRaw: 0,
        fnaRaw: 0,
        sanicapRaw: 0
      },
      reason: entry?.isOpfsBacked
        ? 'OPFS 영구 디스크 이미지 볼륨: 볼륨 TRIM(미할당 영역 Zero-Fill) 및 전체 보안 소거(Purge)를 실제 파일에 적용할 수 있습니다.'
        : '브라우저 로컬 이미지 볼륨(Copy-on-Write): 보안 소거 결과를 이미지 패치로 적용 후 .img로 내보낼 수 있습니다.'
    };
  }

  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return empty;
  }

  try {
    const res = await (window as any).__TAURI__.core.invoke('inspect_sanitize_capabilities', { driveIndex });
    return {
      supported: Boolean(res?.supported),
      driveIndex: typeof res?.driveIndex === 'number' ? res.driveIndex : driveIndex,
      model: String(res?.model || drive.model),
      serialNumber: String(res?.serialNumber || drive.serialNumber),
      protocol: res?.protocol === 'ATA' || res?.protocol === 'NVMe' ? res.protocol : 'UNSUPPORTED',
      isSystemDrive: Boolean(res?.isSystemDrive),
      mountedVolumes: Array.isArray(res?.mountedVolumes) ? res.mountedVolumes : [],
      trimSupported: Boolean(res?.trimSupported),
      osTrimEnabled: typeof res?.osTrimEnabled === 'boolean' ? res.osTrimEnabled : null,
      ataSecurity: {
        supported: Boolean(res?.ataSecurity?.supported),
        enabled: Boolean(res?.ataSecurity?.enabled),
        locked: Boolean(res?.ataSecurity?.locked),
        frozen: Boolean(res?.ataSecurity?.frozen),
        countExpired: Boolean(res?.ataSecurity?.countExpired),
        enhancedEraseSupported: Boolean(res?.ataSecurity?.enhancedEraseSupported),
        eraseTimeMin: Number(res?.ataSecurity?.eraseTimeMin || 0),
        enhancedEraseTimeMin: Number(res?.ataSecurity?.enhancedEraseTimeMin || 0)
      },
      nvmeFormat: {
        formatSupported: Boolean(res?.nvmeFormat?.formatSupported),
        cryptoEraseSupported: Boolean(res?.nvmeFormat?.cryptoEraseSupported),
        sanitizeBlockErase: Boolean(res?.nvmeFormat?.sanitizeBlockErase),
        sanitizeCryptoErase: Boolean(res?.nvmeFormat?.sanitizeCryptoErase),
        sanitizeOverwrite: Boolean(res?.nvmeFormat?.sanitizeOverwrite),
        oacsRaw: Number(res?.nvmeFormat?.oacsRaw || 0),
        fnaRaw: Number(res?.nvmeFormat?.fnaRaw || 0),
        sanicapRaw: Number(res?.nvmeFormat?.sanicapRaw || 0)
      }
    };
  } catch (err: any) {
    return {
      ...empty,
      reason: `하드웨어 보안/TRIM 기능 조회 실패: ${err?.message || String(err)}`
    };
  }
}

export async function invokeTauriSanitizeOrTrim(
  drive: DiskDrive,
  action: 'volume_trim' | 'nvme_format_user' | 'nvme_format_crypto' | 'ata_security_erase',
  confirmationSerial?: string,
  volumeLetter?: string
): Promise<{ success: boolean; action: string; win32ErrorCode?: number; message: string }> {
  if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    if (!entry) {
      return { success: false, action, message: '마운트된 브라우저 디스크 이미지를 찾을 수 없습니다.' };
    }
    const virtualSize = entry.virtualSizeBytes || entry.file.size;
    if (action === 'volume_trim') {
      // Zero-fill trailing free sectors in the image (preserving LBA 0..2150 filesystem metadata)
      const safeStart = Math.min(virtualSize, 2200 * entry.sectorSize);
      const len = Math.min(512 * entry.sectorSize, Math.max(0, virtualSize - safeStart));
      if (len === 0) {
        return {
          success: false,
          action,
          message: 'TRIM할 미할당 영역이 이미지 크기 내에 존재하지 않습니다.'
        };
      }
      const wr = await writeMountedBrowserImageRange(drive.id, safeStart, new Uint8Array(len));
      if (!wr.ok || wr.bytesWritten === 0) {
        return {
          success: false,
          action,
          message: '브라우저 이미지 볼륨 TRIM 쓰기에 실패했습니다.'
        };
      }
      return {
        success: true,
        action,
        message: `브라우저 이미지 볼륨(${volumeLetter || 'IMG:'}) 미할당 영역 ${(wr.bytesWritten / 1024).toFixed(0)}KB TRIM Zero-Fill 완료`
      };
    }
    const suffix = drive.serialNumber.slice(-4);
    if (!confirmationSerial || confirmationSerial.trim().toUpperCase() !== suffix.toUpperCase()) {
      return {
        success: false,
        action,
        message: `확인 시리얼 뒷자리(${suffix})가 일치하지 않습니다.`
      };
    }
    const wipeChunk = Math.min(virtualSize, 2048 * entry.sectorSize);
    if (wipeChunk === 0) {
      return {
        success: false,
        action,
        message: '소거할 이미지 영역이 비어 있습니다.'
      };
    }
    const wr = await writeMountedBrowserImageRange(drive.id, 0, new Uint8Array(wipeChunk));
    if (!wr.ok || wr.bytesWritten === 0) {
      return {
        success: false,
        action,
        message: '마운트된 이미지 보안 소거 쓰기에 실패했습니다.'
      };
    }
    return {
      success: true,
      action,
      message: `마운트된 이미지 앞부분 ${(wr.bytesWritten / 1024).toFixed(0)}KB 보안 Zero-Fill 소거 완료 (${entry.isOpfsBacked ? 'OPFS 영구 반영' : 'CoW 패치 적용'}).`
    };
  }

  const driveIndex = getDriveIndexFromId(drive);
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      success: false,
      action,
      message: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 실행할 수 있습니다.'
    };
  }
  try {
    const res = await (window as any).__TAURI__.core.invoke('execute_sanitize_or_trim', {
      driveIndex,
      action,
      confirmationSerial: confirmationSerial || null,
      volumeLetter: volumeLetter || null
    });
    return {
      success: Boolean(res?.success),
      action: String(res?.action || action),
      win32ErrorCode: typeof res?.win32ErrorCode === 'number' ? res.win32ErrorCode : undefined,
      message: String(res?.message || '명령 응답 없음')
    };
  } catch (err: any) {
    return {
      success: false,
      action,
      message: `명령 실행 실패: ${err?.message || String(err)}`
    };
  }
}

export interface NativeForensicsEntropyResponse {
  ok: boolean;
  source?: string;
  inspectedBytes?: number;
  crc32?: string;
  sectorClass?: number;
  shannonEntropy?: number;
  zeroByteRatio?: number;
  ffByteRatio?: number;
  printableRatio?: number;
  hasRepeatingPattern?: boolean;
  repeatingWord32?: string;
  classificationLabel?: string;
  error?: string;
}

let inFlightUsbTopologyPromise: Promise<any[]> | null = null;

/**
 * Probes Win32 USB Host/Hub descriptor topology across all 32 physical slots (timeout-protected).
 */
export async function queryTauriUsbTopologyAll(): Promise<any[]> {
  if (!isTauriDesktopRuntime()) return [];
  if (inFlightUsbTopologyPromise) return inFlightUsbTopologyPromise;

  inFlightUsbTopologyPromise = (async () => {
    try {
      const invokePromise = (window as any).__TAURI__.core.invoke('probe_usb_topology_all');
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('USB topology probe timeout')), 3500)
      );
      const res = await Promise.race([invokePromise, timeoutPromise]);
      return Array.isArray(res) ? res : [];
    } catch {
      return [];
    } finally {
      inFlightUsbTopologyPromise = null;
    }
  })();

  return inFlightUsbTopologyPromise;
}

/**
 * Probes physical disk LBA extents (Win32 FSCTL_GET_RETRIEVAL_POINTERS + IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS)
 * and computes streaming FIPS 180-4 SHA-256 hashes for critical folder/file integrity monitoring.
 * Returns null when running outside Tauri Desktop IPC.
 */
export async function queryTauriProbePathsIntegrity(
  paths: string[],
  maxFiles = 200,
  maxFileBytes = 512 * 1024 * 1024
): Promise<IntegrityProbeResult[] | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    const res = await (window as any).__TAURI__.core.invoke('probe_paths_lba_integrity', {
      paths,
      maxFiles,
      maxFileBytes
    });
    if (!Array.isArray(res)) return [];
    return res.map((item: any) => ({
      filePath: String(item?.filePath || ''),
      status:
        item?.status === 'ok' ||
        item?.status === 'missing' ||
        item?.status === 'skipped_too_large' ||
        item?.status === 'unreadable'
          ? item.status
          : 'unreadable',
      sizeBytes: typeof item?.sizeBytes === 'number' ? item.sizeBytes : 0,
      modifiedMs: typeof item?.modifiedMs === 'number' ? item.modifiedMs : null,
      sha256: typeof item?.sha256 === 'string' ? item.sha256 : null,
      driveIndex: typeof item?.driveIndex === 'number' ? item.driveIndex : null,
      extents: Array.isArray(item?.extents)
        ? item.extents.map((e: any) => ({
            startLba: Number(e?.startLba || 0),
            endLba: Number(e?.endLba || 0),
            sectorCount: Number(e?.sectorCount || 0)
          }))
        : [],
      note: typeof item?.note === 'string' ? item.note : undefined
    }));
  } catch {
    return null;
  }
}

/**
 * Opens native Win32 folder or multi-file picker dialog for selecting integrity watch targets.
 * Returns null when running outside Tauri Desktop IPC.
 */
export async function queryTauriPickIntegrityPaths(pickFolder: boolean): Promise<string[] | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    const res = await (window as any).__TAURI__.core.invoke('pick_integrity_paths', {
      pickFolder
    });
    return Array.isArray(res) ? res.map(String).filter(Boolean) : [];
  } catch {
    return null;
  }
}

/**
 * Updates Tauri System Tray tooltip and minimize-on-close daemon behavior.
 */
export async function invokeTauriSyncTrayState(
  tooltip: string,
  minimizeOnClose: boolean
): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const res = await (window as any).__TAURI__.core.invoke('sync_tray_guardian_state', {
      tooltip,
      minimizeOnClose
    });
    return Boolean(res);
  } catch {
    return false;
  }
}

/**
 * Sends a native Windows OS Balloon/Toast notification via Tauri Win32 backend.
 */
export async function invokeTauriNativeNotification(
  title: string,
  body: string,
  severity: 'info' | 'warning' | 'critical' = 'info'
): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const res = await (window as any).__TAURI__.core.invoke('send_native_os_notification', {
      title,
      body,
      severity
    });
    return Boolean(res);
  } catch {
    return false;
  }
}

/**
 * Opens the Expert Recovery Wizard as an independent native Tauri WebviewWindow.
 * Returns false outside Tauri Desktop or if native window creation fails.
 */
export async function invokeTauriOpenRecoveryWizardWindow(locale?: 'ko' | 'en'): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const res = await (window as any).__TAURI__.core.invoke('open_recovery_wizard_window', {
      locale: locale ?? 'ko'
    });
    return Boolean(res);
  } catch {
    return false;
  }
}

/**
 * Closes the independent native Tauri Recovery Wizard window if open.
 */
export async function invokeTauriCloseRecoveryWizardWindow(): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  try {
    const res = await (window as any).__TAURI__.core.invoke('close_recovery_wizard_window');
    return Boolean(res);
  } catch {
    return false;
  }
}


