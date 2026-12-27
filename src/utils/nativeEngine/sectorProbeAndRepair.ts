/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Physical sector probing, zero-fill soft repair, bit carving, tray guardian,
 * parallel scan, eject, block verify IPC, and strict Erase safety guards.
 */

import {
  DiskDrive,
  SpecializedScanMethodId,
  SectorState
} from '../../types';
import {
  getMountedBrowserImageEntry,
  isBrowserMountedDrive,
  readMountedBrowserImageRange,
  unmountBrowserImageDrive,
  writeMountedBrowserImageRange
} from '../browserImageMount';
import { evaluateDemoSectorFault, markDemoSectorRangeRepaired } from '../demoScanScenario';
import {
  computeThroughputMbSec,
  resolveMediaScanChunkSectors
} from './scanBucketsAndMath';
import { getCachedRuntimeEnvironment } from './winpeRuntime';
import {
  getDriveIndexFromId,
  isSystemOrBootDrive,
  isTauriDesktopRuntime
} from './tauriIoBridges';


/**
 * Real Physical Sector Probe via Tauri Desktop Native IPC (`scan_lba_block`).
 */
export async function executeRealPhysicalSectorProbe(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  blockIndex: number,
  totalBlocks: number
): Promise<{
  status: 'good' | 'normal' | 'slow' | 'critical' | 'bad';
  latencyMs: number;
  throughputMbSec: number;
  errorCode?: string;
  checksum?: string;
  zoneTag?: 'Outer Track' | 'Middle Zone' | 'Inner Track' | 'MBR/FAT Area' | 'NAND Die Ch1' | 'NAND Die Ch2' | 'UASP Stream';
}> {
  const progressRatio = blockIndex / Math.max(1, totalBlocks);

  let zoneTag: 'Outer Track' | 'Middle Zone' | 'Inner Track' | 'MBR/FAT Area' | 'NAND Die Ch1' | 'NAND Die Ch2' | 'UASP Stream' | undefined;
  if (drive.type === 'HDD' || methodId.startsWith('hdd')) {
    if (progressRatio < 0.33) zoneTag = 'Outer Track';
    else if (progressRatio < 0.66) zoneTag = 'Middle Zone';
    else zoneTag = 'Inner Track';
  } else if (drive.type === 'NVMe' || methodId.startsWith('nvme')) {
    zoneTag = blockIndex % 2 === 0 ? 'NAND Die Ch1' : 'NAND Die Ch2';
  } else if (methodId === 'usb_uasp_streaming') {
    zoneTag = 'UASP Stream';
  } else if (methodId === 'usb_fat_meta_priority' && progressRatio < 0.05) {
    zoneTag = 'MBR/FAT Area';
  }

  if (drive.id.startsWith('drive-tauri-physical-') && isTauriDesktopRuntime()) {
    if (drive.totalSectors <= 0) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'UNKNOWN_DISK_GEOMETRY',
        zoneTag
      };
    }

    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex === null) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'INVALID_DRIVE_INDEX',
        zoneTag
      };
    }
    const startLba = (BigInt(blockIndex) * BigInt(drive.totalSectors)) / BigInt(Math.max(1, totalBlocks));
    const startLbaNum = Math.min(drive.totalSectors - 1, Number(startLba));
    const targetChunk = resolveMediaScanChunkSectors(drive, methodId);
    const sectorCount = Math.max(1, Math.min(targetChunk, drive.totalSectors - startLbaNum));
    const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;

    try {
      const res = await queryTauriScanBlock(driveIndex, startLbaNum, sectorCount);
      if (res) {
        const rawLatencyMs = Number(res.latencyMs ?? 0);
        const latencyMs = res.statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
        const status: 'good' | 'normal' | 'slow' | 'critical' | 'bad' =
          res.statusCode === 0 ? (latencyMs < 10 ? 'good' : 'normal') :
          res.statusCode === 1 ? 'normal' :
          res.statusCode === 2 ? 'slow' :
          res.statusCode === 3 ? 'critical' : 'bad';

        const throughputMbSec =
          status !== 'bad'
            ? computeThroughputMbSec(sectorCount * secBytes, latencyMs)
            : 0;

        return {
          status,
          latencyMs,
          throughputMbSec,
          errorCode: res.statusCode >= 4 ? `WIN32_ERROR_${res.win32ErrorCode}` : undefined,
          checksum: status !== 'bad' ? 'WIN32_IO_OK' : undefined,
          zoneTag
        };
      }
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'WIN32_IOCTL_NO_RESPONSE',
        zoneTag
      };
    } catch (err: any) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: `WIN32_IO_ERROR: ${err?.message || 'Access Denied'}`,
        zoneTag
      };
    }
  }

  if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    if (!entry || drive.totalSectors <= 0) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'BROWSER_IMAGE_NOT_MOUNTED',
        zoneTag
      };
    }
    const secBytes = entry.sectorSize;
    const startLba = (BigInt(blockIndex) * BigInt(drive.totalSectors)) / BigInt(Math.max(1, totalBlocks));
    const startLbaNum = Math.min(drive.totalSectors - 1, Number(startLba));
    const targetChunk = resolveMediaScanChunkSectors(drive, methodId);
    const sectorCount = Math.max(1, Math.min(targetChunk, drive.totalSectors - startLbaNum));
    const t0 = performance.now();
    const bytes = await readMountedBrowserImageRange(drive.id, startLbaNum * secBytes, sectorCount * secBytes);
    const t1 = performance.now();
    const latencyMs = Math.max(0.005, Number((t1 - t0).toFixed(3)));
    if (bytes.length === 0) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'IMAGE_EOF_OR_READ_FAIL',
        zoneTag
      };
    }
    const demoFault = evaluateDemoSectorFault(drive.id, startLbaNum, startLbaNum + sectorCount - 1);
    if (demoFault) {
      return {
        status: demoFault.status,
        latencyMs: demoFault.simulatedLatencyMs,
        throughputMbSec:
          demoFault.status === 'bad'
            ? 0
            : computeThroughputMbSec(bytes.length, demoFault.simulatedLatencyMs, 0.005),
        errorCode: demoFault.errorCode,
        checksum: demoFault.status === 'bad' ? undefined : 'DEMO_SIMULATED_FAULT',
        zoneTag
      };
    }
    const throughputMbSec = computeThroughputMbSec(bytes.length, latencyMs, 0.005);
    const status: 'good' | 'normal' | 'slow' | 'critical' | 'bad' =
      latencyMs < 15 ? 'good' : latencyMs < 50 ? 'normal' : latencyMs < 150 ? 'slow' : 'critical';
    return {
      status,
      latencyMs,
      throughputMbSec,
      checksum: 'BROWSER_IMG_READ_OK',
      zoneTag
    };
  }

  return {
    status: 'bad',
    latencyMs: -1,
    throughputMbSec: 0,
    errorCode: 'TAURI_NATIVE_IPC_REQUIRED (물리 디스크 또는 로컬 디스크 이미지 마운트 필요)',
    zoneTag
  };
}

/**
 * Real Zero-Fill Block Repair Engine via Tauri Desktop Native IPC (`attempt_sector_repair`)
 * or Browser Mounted Disk Image Copy-on-Write / OPFS Sector Writer.
 */
export async function executeRealZeroFillRepairBlock(
  _blockIndex: number,
  lba: number,
  drive?: DiskDrive
): Promise<{
  success: boolean;
  latencyMs: number;
  throughputMbSec: number;
  bytesWritten: number;
  verifiedZeros: boolean;
  unsupportedReason?: string;
}> {
  if (drive && isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    if (!entry) {
      return {
        success: false,
        latencyMs: 0,
        throughputMbSec: 0,
        bytesWritten: 0,
        verifiedZeros: false,
        unsupportedReason: '마운트된 브라우저 디스크 이미지를 찾을 수 없습니다.'
      };
    }
    const secBytes = entry.sectorSize;
    const remainingSectors = drive.totalSectors > 0 ? Math.max(1, drive.totalSectors - lba) : 128;
    const sectorCount = Math.max(1, Math.min(128, remainingSectors));
    const zeros = new Uint8Array(sectorCount * secBytes);
    const t0 = performance.now();
    const wr = await writeMountedBrowserImageRange(drive.id, lba * secBytes, zeros);
    const readBack = await readMountedBrowserImageRange(drive.id, lba * secBytes, wr.bytesWritten);
    const t1 = performance.now();
    const verifiedZeros = readBack.length > 0 && readBack.every(b => b === 0);
    if (wr.ok && verifiedZeros) {
      markDemoSectorRangeRepaired(drive.id, lba, lba + sectorCount - 1);
    }
    const latencyMs = Math.max(0.05, Number((t1 - t0).toFixed(3)));
    const throughputMbSec = wr.ok
      ? computeThroughputMbSec(wr.bytesWritten, latencyMs, 0.005)
      : 0;
    return {
      success: wr.ok && verifiedZeros,
      latencyMs,
      throughputMbSec,
      bytesWritten: wr.bytesWritten,
      verifiedZeros
    };
  }

  const driveIndex = drive ? getDriveIndexFromId(drive) : null;
  if (drive && driveIndex !== null && isTauriDesktopRuntime()) {
    const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;
    const remainingSectors = drive.totalSectors > 0 ? Math.max(1, drive.totalSectors - lba) : 128;
    const sectorCount = Math.max(1, Math.min(128, remainingSectors));
    const bytesWrittenTotal = sectorCount * secBytes;
    const t0 = performance.now();
    const repairRes = await queryTauriRepairSectorDetailed(driveIndex, lba, sectorCount);
    const t1 = performance.now();
    const success = repairRes.success;
    const latencyMs =
      typeof repairRes.latencyMs === 'number' && repairRes.latencyMs > 0
        ? repairRes.latencyMs
        : Math.max(0.01, Number((t1 - t0).toFixed(3)));
    const throughputMbSec = success
      ? computeThroughputMbSec(bytesWrittenTotal, latencyMs, 0.005)
      : 0;

    return {
      success,
      latencyMs,
      throughputMbSec,
      bytesWritten: success ? bytesWrittenTotal : 0,
      verifiedZeros: success,
      unsupportedReason: success ? undefined : 'Win32 물리 디스크 쓰기 거부됨 (관리자 권한 및 볼륨 잠금 해제 필요)'
    };
  }

  return {
    success: false,
    latencyMs: 0,
    throughputMbSec: 0,
    bytesWritten: 0,
    verifiedZeros: false,
    unsupportedReason: 'Tauri 데스크톱 네이티브 IPC 또는 마운트된 로컬 이미지 드라이브에서만 섹터 수복을 수행할 수 있습니다.'
  };
}

/**
 * Real Raw Sector Reading via Tauri Core IPC
 */
export async function queryTauriRawSector(driveIndex: number, lba: number, size: number): Promise<Uint8Array | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    const bytes = await (window as any).__TAURI__.core.invoke('read_raw_sector', { driveIndex, lba, size });
    if (bytes instanceof Uint8Array) return bytes;
    if (Array.isArray(bytes)) return new Uint8Array(bytes);
  } catch (err) {
    console.warn('Tauri raw sector read failed:', err);
  }
  return null;
}

/**
 * Real Native Bit Carving via Tauri Core IPC
 */
export async function queryTauriBitCarving(driveIndex: number, lba: number, clusterSpan: number): Promise<any | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await (window as any).__TAURI__.core.invoke('execute_bit_carving', {
      driveIndex,
      lba,
      clusterSpan
    });
  } catch (err) {
    console.warn('Tauri bit carving failed:', err);
    return null;
  }
}

/**
 * Real Native Tray Guardian Poll via Tauri Core IPC
 */
export async function queryTauriTrayGuardianCheck(
  pollIntervalSec: number,
  tempThresholdC: number,
  alertOnPendingSector: boolean
): Promise<any | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await (window as any).__TAURI__.core.invoke('run_tray_guardian_check', {
      pollIntervalSec,
      tempThresholdC,
      alertOnPendingSector
    });
  } catch (err) {
    console.warn('Tauri tray guardian failed:', err);
    return null;
  }
}

/**
 * Real Multi-Drive Parallel Scanning via Tauri Core IPC
 */
export async function queryTauriParallelScan(targets: any[]): Promise<any[] | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await (window as any).__TAURI__.core.invoke('scan_multiple_drives_parallel', { targets });
  } catch (err) {
    console.warn('Tauri parallel scan failed:', err);
    return null;
  }
}

/**
 * Real Sector Repair via Tauri Core IPC (with measured Win32 repair latencyMs)
 */
export async function queryTauriRepairSectorDetailed(
  driveIndex: number,
  lba: number,
  count: number
): Promise<{ success: boolean; latencyMs: number | null }> {
  if (!isTauriDesktopRuntime()) return { success: false, latencyMs: null };
  try {
    const res = await (window as any).__TAURI__.core.invoke('attempt_sector_repair', { driveIndex, lba, count });
    return {
      success: !!res?.success,
      latencyMs: typeof res?.latencyMs === 'number' && Number.isFinite(res.latencyMs) ? res.latencyMs : null
    };
  } catch (err) {
    console.warn('Tauri sector repair failed:', err);
    return { success: false, latencyMs: null };
  }
}

export async function queryTauriRepairSector(driveIndex: number, lba: number, count: number): Promise<boolean> {
  const res = await queryTauriRepairSectorDetailed(driveIndex, lba, count);
  return res.success;
}

/**
 * Real Windows Hardware Safe Eject (FSCTL_LOCK_VOLUME + FSCTL_DISMOUNT_VOLUME + IOCTL_STORAGE_EJECT_MEDIA + CM_Request_Device_EjectW)
 */
export async function invokeTauriEjectPhysicalDrive(
  drive: DiskDrive
): Promise<{ success: boolean; message: string; win32ErrorCode?: number }> {
  if (isBrowserMountedDrive(drive)) {
    await unmountBrowserImageDrive(drive.id, true);
    return {
      success: true,
      message: `${drive.model} 브라우저 이미지 마운트 해제 완료`
    };
  }
  const driveIndex = getDriveIndexFromId(drive);
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      success: false,
      message: '하드웨어 안전 제거는 Tauri Windows 데스크톱 네이티브 IPC 환경에서만 실행할 수 있습니다.'
    };
  }
  try {
    const res = await (window as any).__TAURI__.core.invoke('eject_physical_drive', { driveIndex });
    return {
      success: Boolean(res?.success),
      message: String(res?.message || (res?.success ? '장치 안전 제거 완료' : '하드웨어 안전 제거 실패')),
      win32ErrorCode: typeof res?.win32ErrorCode === 'number' ? res.win32ErrorCode : undefined
    };
  } catch (err: any) {
    return {
      success: false,
      message: `하드웨어 안전 제거 IPC 오류: ${err?.message || String(err) || 'Unknown Error'}`
    };
  }
}

/**
 * Real Sector Scanning via Tauri Core IPC
 */
export async function queryTauriScanBlock(driveIndex: number, lba: number, sectorCount: number): Promise<any | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await (window as any).__TAURI__.core.invoke('scan_lba_block', { driveIndex, lba, sectorCount });
  } catch (err) {
    console.warn('Tauri scan block failed:', err);
    return null;
  }
}


/**
 * Strict Erase Safety Guard:
 * Blocks writes outside Tauri Desktop IPC and protects OS boot/system drives (C: / PhysicalDrive0).
 * Only secondary / external non-system physical drives in Tauri Desktop runtime may run Erase surface verification.
 */
export function isSafeEraseTarget(drive: DiskDrive): {
  allowed: boolean;
  targetLabel: string;
  reason?: string;
} {
  const path = drive.hardwareSpecs?.devicePhysicalPath || drive.mountPoint || drive.model;

  if (isBrowserMountedDrive(drive)) {
    return {
      allowed: true,
      targetLabel: path
    };
  }

  if (!isTauriDesktopRuntime() || !drive.id.startsWith('drive-tauri-physical-')) {
    return {
      allowed: false,
      targetLabel: path,
      reason: 'Tauri 데스크톱 물리 디스크 또는 마운트된 로컬 이미지 드라이브만 Erase 대상이 될 수 있습니다.'
    };
  }

  if (isSystemOrBootDrive(drive)) {
    const runtimeEnv = getCachedRuntimeEnvironment();
    return {
      allowed: false,
      targetLabel: path,
      reason: runtimeEnv?.isWinPE
        ? `WinPE 실행 디스크(${runtimeEnv.systemDrive}) 보호: 현재 부팅 중인 WinPE 매체는 Erase 쓰기가 차단됩니다.`
        : 'OS 시스템/부트 드라이브 보호: C: 또는 부트 파티션이 포함된 기본 디스크(PhysicalDrive0)는 Erase 쓰기가 차단됩니다. 외장/보조 물리 디스크를 선택하세요.'
    };
  }

  return {
    allowed: true,
    targetLabel: path
  };
}

/**
 * Hardware Surface Verify via Tauri Core IPC (`IOCTL_DISK_VERIFY` + Read fallback)
 */
export async function queryTauriVerifyBlock(driveIndex: number, lba: number, sectorCount: number): Promise<any | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await (window as any).__TAURI__.core.invoke('verify_lba_block', { driveIndex, lba, sectorCount });
  } catch (err) {
    console.warn('Tauri verify_lba_block failed:', err);
    return null;
  }
}
