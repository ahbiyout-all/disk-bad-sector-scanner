/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Surface scan block batch execution, adaptive precision sub-window probing,
 * suspect block drilldown, full-block sweeps, and single-block reprobing.
 */

import {
  DiskDrive,
  SpecializedScanMethodId,
  SectorBlock,
  SurfacePrecisionOptions,
  SurfaceTestType,
  UsbSurfaceScanPolicy
} from '../../types';
import {
  getMountedBrowserImageEntry,
  isBrowserMountedDrive,
  readMountedBrowserImageRange
} from '../browserImageMount';
import { evaluateDemoSectorFault, isBadSectorDemoDriveId } from '../demoScanScenario';
import { resolveUsbSurfaceScanPolicy } from '../usbScanMatrix';
import {
  DEFAULT_SURFACE_PRECISION_OPTIONS,
  EffectiveLatencyThresholds,
  classifyLatencyWithThresholds,
  computeBufferCrc32Hex,
  computeThroughputMbSec,
  resolveEffectiveLatencyThresholds,
  resolveMediaScanChunkSectors
} from './scanBucketsAndMath';
import {
  getDriveIndexFromId,
  isTauriDesktopRuntime,
  queryTauriRawSectorBytes
} from './tauriIoBridges';
import {
  executeRealPhysicalSectorProbe,
  executeRealZeroFillRepairBlock,
  isSafeEraseTarget,
  queryTauriRepairSectorDetailed,
  queryTauriScanBlock,
  queryTauriVerifyBlock
} from './sectorProbeAndRepair';

/**
 * Executes a single HDDScan Surface Test probe (Verify / Read / Butterfly / Non-System Erase)
 */
export async function executeHddScanBlockProbe(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  blockIndex: number,
  totalBlocks: number,
  testType: SurfaceTestType
): Promise<{
  status: 'good' | 'normal' | 'slow' | 'critical' | 'bad';
  latencyMs: number;
  throughputMbSec: number;
  errorCode?: string;
  checksum?: string;
  zoneTag?: 'Outer Track' | 'Middle Zone' | 'Inner Track' | 'MBR/FAT Area' | 'NAND Die Ch1' | 'NAND Die Ch2' | 'UASP Stream';
}> {
  if (testType === 'erase') {
    const guard = isSafeEraseTarget(drive);
    if (!guard.allowed) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'ERASE_BLOCKED_UNSAFE_TARGET'
      };
    }

    if (drive.totalSectors <= 0) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'UNKNOWN_DISK_GEOMETRY'
      };
    }

    if (isBrowserMountedDrive(drive)) {
      const startLba = (BigInt(blockIndex) * BigInt(drive.totalSectors)) / BigInt(Math.max(1, totalBlocks));
      const startLbaNum = Math.min(drive.totalSectors - 1, Number(startLba));
      const repair = await executeRealZeroFillRepairBlock(blockIndex, startLbaNum, drive);
      if (!repair.success) {
        return {
          status: 'bad',
          latencyMs: -1,
          throughputMbSec: 0,
          errorCode: 'BROWSER_IMG_ERASE_FAILED'
        };
      }
      return {
        status: repair.latencyMs >= 150 ? 'critical' : repair.latencyMs >= 50 ? 'slow' : repair.latencyMs >= 20 ? 'normal' : 'good',
        latencyMs: repair.latencyMs,
        throughputMbSec: repair.throughputMbSec,
        checksum: 'BROWSER_IMG_ZERO_ERASE_OK'
      };
    }

    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex === null) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'INVALID_DRIVE_INDEX'
      };
    }
    const startLba = (BigInt(blockIndex) * BigInt(drive.totalSectors)) / BigInt(Math.max(1, totalBlocks));
    const startLbaNum = Math.min(drive.totalSectors - 1, Number(startLba));
    const sectorCount = Math.max(1, Math.min(128, drive.totalSectors - startLbaNum));
    const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;
    const t0 = performance.now();
    const repairRes = await queryTauriRepairSectorDetailed(driveIndex, startLbaNum, sectorCount);
    const ok = repairRes.success;
    const latencyMs =
      typeof repairRes.latencyMs === 'number' && repairRes.latencyMs > 0
        ? repairRes.latencyMs
        : Math.max(0.005, Number((performance.now() - t0).toFixed(3)));
    const throughputMbSec = ok
      ? computeThroughputMbSec(sectorCount * secBytes, latencyMs, 0.005)
      : 0;

    if (!ok) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'WIN32_ERASE_ACCESS_DENIED'
      };
    }

    return {
      status: latencyMs >= 150 ? 'critical' : latencyMs >= 50 ? 'slow' : latencyMs >= 20 ? 'normal' : 'good',
      latencyMs,
      throughputMbSec,
      checksum: 'WIN32_ZERO_ERASE_OK'
    };
  }

  if (testType === 'verify' && drive.id.startsWith('drive-tauri-physical-') && isTauriDesktopRuntime()) {
    if (drive.totalSectors <= 0) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'UNKNOWN_DISK_GEOMETRY'
      };
    }

    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex === null) {
      return {
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'INVALID_DRIVE_INDEX'
      };
    }
    const startLba = (BigInt(blockIndex) * BigInt(drive.totalSectors)) / BigInt(Math.max(1, totalBlocks));
    const startLbaNum = Math.min(drive.totalSectors - 1, Number(startLba));
    const targetChunk = resolveMediaScanChunkSectors(drive, methodId);
    const sectorCount = Math.max(1, Math.min(targetChunk, drive.totalSectors - startLbaNum));
    const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;

    const verifyRes = await queryTauriVerifyBlock(driveIndex, startLbaNum, sectorCount);
    if (verifyRes) {
      const rawLatencyMs = Number(verifyRes.latencyMs ?? 0);
      const latencyMs = verifyRes.statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
      const status: 'good' | 'normal' | 'slow' | 'critical' | 'bad' =
        verifyRes.statusCode === 0 ? (latencyMs < 10 ? 'good' : 'normal') :
        verifyRes.statusCode === 1 ? 'normal' :
        verifyRes.statusCode === 2 ? 'slow' :
        verifyRes.statusCode === 3 ? 'critical' : 'bad';
      const throughputMbSec =
        status !== 'bad'
          ? computeThroughputMbSec(sectorCount * secBytes, latencyMs)
          : 0;

      return {
        status,
        latencyMs,
        throughputMbSec,
        errorCode: verifyRes.statusCode >= 4 ? `VERIFY_WIN32_${verifyRes.win32ErrorCode}` : undefined,
        checksum: status !== 'bad' ? 'IOCTL_DISK_VERIFY_OK' : undefined
      };
    }
  }

  // Read / Butterfly / Verify fallback via Tauri Win32 PhysicalDrive I/O
  return executeRealPhysicalSectorProbe(drive, methodId, blockIndex, totalBlocks);
}

export interface HddScanBlockProbeResult {
  blockIndex: number;
  status: 'good' | 'normal' | 'slow' | 'critical' | 'bad';
  latencyMs: number;
  throughputMbSec: number;
  errorCode?: string;
  checksum?: string;
  zoneTag?: 'Outer Track' | 'Middle Zone' | 'Inner Track' | 'MBR/FAT Area' | 'NAND Die Ch1' | 'NAND Die Ch2' | 'UASP Stream';
}


function computeZoneTagForBlock(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  blockIndex: number,
  totalBlocks: number
): HddScanBlockProbeResult['zoneTag'] {
  const progressRatio = blockIndex / Math.max(1, totalBlocks);
  if (drive.type === 'HDD' || methodId.startsWith('hdd')) {
    if (progressRatio < 0.33) return 'Outer Track';
    if (progressRatio < 0.66) return 'Middle Zone';
    return 'Inner Track';
  }
  if (drive.type === 'NVMe' || methodId.startsWith('nvme')) {
    return blockIndex % 2 === 0 ? 'NAND Die Ch1' : 'NAND Die Ch2';
  }
  if (methodId === 'usb_uasp_streaming') {
    return 'UASP Stream';
  }
  if (methodId === 'usb_fat_meta_priority' && progressRatio < 0.05) {
    return 'MBR/FAT Area';
  }
  return undefined;
}

/**
 * Executes a batch of HDDScan Surface Test probes in a single Tauri Core IPC call.
 */
export async function executeHddScanBlockBatch(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  blockIndices: number[],
  totalBlocks: number,
  testType: SurfaceTestType,
  usbPolicy?: UsbSurfaceScanPolicy
): Promise<HddScanBlockProbeResult[]> {
  if (blockIndices.length === 0) return [];

  if (testType === 'erase') {
    const guard = isSafeEraseTarget(drive);
    if (!guard.allowed) {
      return [
        {
          blockIndex: blockIndices[0],
          status: 'bad',
          latencyMs: -1,
          throughputMbSec: 0,
          errorCode: 'ERASE_BLOCKED_UNSAFE_TARGET'
        }
      ];
    }
    const results: HddScanBlockProbeResult[] = [];
    for (const blockIndex of blockIndices) {
      const res = await executeHddScanBlockProbe(drive, methodId, blockIndex, totalBlocks, testType);
      results.push({ blockIndex, ...res });
    }
    return results;
  }

  const effectivePolicy = usbPolicy ?? resolveUsbSurfaceScanPolicy(drive, methodId);

  if (drive.id.startsWith('drive-tauri-physical-') && isTauriDesktopRuntime()) {
    if (drive.totalSectors <= 0) {
      return blockIndices.map(blockIndex => ({
        blockIndex,
        status: 'bad' as const,
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'UNKNOWN_DISK_GEOMETRY',
        zoneTag: computeZoneTagForBlock(drive, methodId, blockIndex, totalBlocks)
      }));
    }

    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex === null) {
      return blockIndices.map(blockIndex => ({
        blockIndex,
        status: 'bad' as const,
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'INVALID_DRIVE_INDEX',
        zoneTag: computeZoneTagForBlock(drive, methodId, blockIndex, totalBlocks)
      }));
    }
    const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;
    const safeTotalBlocks = Math.max(1, totalBlocks);
    const verifyMode = testType === 'verify';
    const targetChunkSectors = resolveMediaScanChunkSectors(drive, methodId, effectivePolicy);

    const items = blockIndices.slice(0, 128).map(blockIndex => {
      const startLba = (BigInt(blockIndex) * BigInt(drive.totalSectors)) / BigInt(safeTotalBlocks);
      const startLbaNum = Math.min(drive.totalSectors - 1, Number(startLba));
      const sectorCount = Math.max(1, Math.min(targetChunkSectors, drive.totalSectors - startLbaNum));
      return {
        blockId: blockIndex,
        lba: startLbaNum,
        sectorCount
      };
    });

    const nativePolicyArg = effectivePolicy
      ? {
          slowThresholdMs: effectivePolicy.slowThresholdMs,
          criticalThresholdMs: effectivePolicy.criticalThresholdMs,
          maxRetries: effectivePolicy.maxRetries,
          retryDelayMs: effectivePolicy.retryDelayMs,
          cooldownEveryNBlocks: effectivePolicy.cooldownEveryNBlocks,
          cooldownMs: effectivePolicy.cooldownMs
        }
      : null;

    try {
      const batchRes = await (window as any).__TAURI__.core.invoke('scan_lba_batch', {
        driveIndex,
        items,
        verifyMode,
        policy: nativePolicyArg
      });

      if (Array.isArray(batchRes) && batchRes.length > 0) {
        const itemsById = new Map(items.map(item => [item.blockId, item]));
        return batchRes.map((res: any, i: number) => {
          const fallbackItem =
            typeof res?.blockId === 'number'
              ? itemsById.get(res.blockId) ?? items[i]
              : items[i];
          const blockIndex = typeof res?.blockId === 'number' ? res.blockId : (fallbackItem?.blockId ?? i);
          const sectorCount = typeof res?.sectorCount === 'number' ? res.sectorCount : (fallbackItem?.sectorCount ?? targetChunkSectors);
          const rawLatencyMs = Number(res?.latencyMs ?? 0);
          const statusCode = Number(res?.statusCode ?? 4);
          const win32ErrorCode = Number(res?.win32ErrorCode ?? 0);
          const latencyMs = statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
          const status: 'good' | 'normal' | 'slow' | 'critical' | 'bad' =
            statusCode === 0 ? (effectivePolicy || latencyMs < 10 ? 'good' : 'normal') :
            statusCode === 1 ? 'normal' :
            statusCode === 2 ? 'slow' :
            statusCode === 3 ? 'critical' : 'bad';
          const throughputMbSec =
            status !== 'bad'
              ? computeThroughputMbSec(sectorCount * secBytes, latencyMs)
              : 0;

          return {
            blockIndex,
            status,
            latencyMs,
            throughputMbSec,
            errorCode: statusCode >= 4
              ? `${verifyMode ? 'VERIFY_WIN32_' : 'WIN32_ERROR_'}${win32ErrorCode}`
              : undefined,
            checksum: status !== 'bad'
              ? (verifyMode ? 'IOCTL_DISK_VERIFY_OK' : 'WIN32_IO_OK')
              : undefined,
            zoneTag: computeZoneTagForBlock(drive, methodId, blockIndex, totalBlocks)
          };
        });
      }
    } catch (err) {
      console.warn('Tauri scan_lba_batch failed, falling back to single-block probes:', err);
    }
  }

  const fallbackResults: HddScanBlockProbeResult[] = [];
  for (const blockIndex of blockIndices) {
    const res = await executeHddScanBlockProbe(drive, methodId, blockIndex, totalBlocks, testType);
    fallbackResults.push({ blockIndex, ...res });
  }
  return fallbackResults;
}

// ============================================================================
// High-Precision Surface Scan Engine (Multi-Point, Re-Verify, CRC32 & Drilldown)
// ============================================================================


export interface PrecisionBlockProbeResult extends HddScanBlockProbeResult {
  targetLba: number;
  latencyMinMs: number;
  latencyMaxMs: number;
  latencyJitterMs: number;
  probeSampleCount: number;
  retryAttempts: number;
  anomalyVerdict?: 'confirmed' | 'transient_spike' | 'crc_mismatch';
  pinpointedLba?: number;
  pinpointedEndLba?: number;
  pinpointNote?: string;
  crc32Hex?: string;
  sectorsSwept?: number;
  ioBytesTransferred?: number;
  ioElapsedMs?: number;
  aborted?: boolean;
}

interface SubWindowProbeOutcome {
  lba: number;
  endLba: number;
  sectorCount: number;
  status: 'good' | 'normal' | 'slow' | 'critical' | 'bad';
  latencyMs: number;
  throughputMbSec: number;
  errorCode?: string;
  crc32Hex?: string;
  crcMismatch?: boolean;
  checksum?: string;
}

async function probeSubLbaWindow(
  drive: DiskDrive,
  startLba: number,
  sectorCount: number,
  testType: SurfaceTestType,
  thresholds: EffectiveLatencyThresholds,
  computeCrc: boolean
): Promise<SubWindowProbeOutcome> {
  const safeTotal = Math.max(1, drive.totalSectors || 1);
  const clampedStart = Math.max(0, Math.min(safeTotal - 1, Math.floor(startLba)));
  const clampedCount = Math.max(1, Math.min(sectorCount, safeTotal - clampedStart));
  const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;

  if (drive.id.startsWith('drive-tauri-physical-') && isTauriDesktopRuntime()) {
    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex === null) {
      return {
        lba: clampedStart,
        endLba: clampedStart + clampedCount - 1,
        sectorCount: clampedCount,
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'INVALID_DRIVE_INDEX'
      };
    }

    if (computeCrc && testType !== 'verify') {
      try {
        const batchRes = await (window as any).__TAURI__.core.invoke('scan_lba_batch', {
          driveIndex,
          items: [{ blockId: 0, lba: clampedStart, sectorCount: clampedCount }],
          verifyMode: false,
          policy: null,
          crcCheck: true
        });
        const first = Array.isArray(batchRes) ? batchRes[0] : null;
        if (first) {
          const statusCode = Number(first.statusCode ?? 4);
          const win32ErrorCode = Number(first.win32ErrorCode ?? 0);
          const rawLatencyMs = Number(first.latencyMs ?? 0);
          const latencyMs = statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
          const crc32Hex =
            typeof first.crc32Hex === 'string' && first.crc32Hex.length > 0
              ? first.crc32Hex
              : undefined;
          const crcMismatch = Boolean(first.crcMismatch);
          if (statusCode < 4 && crc32Hex) {
            const throughputMbSec = computeThroughputMbSec(clampedCount * secBytes, latencyMs);
            return {
              lba: clampedStart,
              endLba: clampedStart + clampedCount - 1,
              sectorCount: clampedCount,
              status: crcMismatch ? 'bad' : classifyLatencyWithThresholds(latencyMs, thresholds),
              latencyMs,
              throughputMbSec,
              crc32Hex,
              crcMismatch,
              errorCode: crcMismatch ? 'CRC32_READ_INSTABILITY' : undefined,
              checksum: `CRC32:${crc32Hex}`
            };
          }
          if (statusCode >= 4) {
            return {
              lba: clampedStart,
              endLba: clampedStart + clampedCount - 1,
              sectorCount: clampedCount,
              status: 'bad',
              latencyMs: -1,
              throughputMbSec: 0,
              errorCode: `WIN32_ERROR_${win32ErrorCode}`
            };
          }
        }
      } catch {
        // Fallback below if IPC command signature is unavailable
      }

      const crcSectors = Math.min(clampedCount, Math.max(1, Math.floor(16384 / secBytes)));
      const raw = await queryTauriRawSectorBytes(drive, clampedStart, crcSectors);
      if (!raw.supported || raw.bytes.length === 0) {
        return {
          lba: clampedStart,
          endLba: clampedStart + crcSectors - 1,
          sectorCount: crcSectors,
          status: 'bad',
          latencyMs: -1,
          throughputMbSec: 0,
          errorCode: raw.reason || 'RAW_SECTOR_READ_FAILED'
        };
      }
      const scanFallback = await queryTauriScanBlock(driveIndex, clampedStart, clampedCount);
      const latencyMs =
        scanFallback && Number(scanFallback.statusCode ?? 4) < 4
          ? Math.max(0.001, Number(scanFallback.latencyMs ?? 1))
          : 1;
      const crc32Hex = computeBufferCrc32Hex(raw.bytes);
      const throughputMbSec = computeThroughputMbSec(clampedCount * secBytes, latencyMs);
      return {
        lba: clampedStart,
        endLba: clampedStart + clampedCount - 1,
        sectorCount: clampedCount,
        status: classifyLatencyWithThresholds(latencyMs, thresholds),
        latencyMs,
        throughputMbSec,
        crc32Hex,
        checksum: `CRC32:${crc32Hex}`
      };
    }

    try {
      const res =
        testType === 'verify'
          ? await queryTauriVerifyBlock(driveIndex, clampedStart, clampedCount)
          : await queryTauriScanBlock(driveIndex, clampedStart, clampedCount);
      if (res) {
        const rawLatencyMs = Number(res.latencyMs ?? 0);
        const statusCode = Number(res.statusCode ?? 4);
        const latencyMs = statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
        const status: SubWindowProbeOutcome['status'] =
          statusCode >= 4 ? 'bad' : classifyLatencyWithThresholds(latencyMs, thresholds);
        const throughputMbSec =
          status !== 'bad'
            ? computeThroughputMbSec(clampedCount * secBytes, latencyMs)
            : 0;
        return {
          lba: clampedStart,
          endLba: clampedStart + clampedCount - 1,
          sectorCount: clampedCount,
          status,
          latencyMs,
          throughputMbSec,
          errorCode:
            statusCode >= 4
              ? `${testType === 'verify' ? 'VERIFY_WIN32_' : 'WIN32_ERROR_'}${res.win32ErrorCode ?? 0}`
              : undefined,
          checksum:
            status !== 'bad'
              ? testType === 'verify'
                ? 'IOCTL_DISK_VERIFY_OK'
                : 'WIN32_IO_OK'
              : undefined
        };
      }
    } catch (err: any) {
      return {
        lba: clampedStart,
        endLba: clampedStart + clampedCount - 1,
        sectorCount: clampedCount,
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: `WIN32_IO_ERROR: ${err?.message || 'Access Denied'}`
      };
    }
  }

  if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    if (!entry || drive.totalSectors <= 0) {
      return {
        lba: clampedStart,
        endLba: clampedStart + clampedCount - 1,
        sectorCount: clampedCount,
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'BROWSER_IMAGE_NOT_MOUNTED'
      };
    }
    const imgSecBytes = entry.sectorSize || secBytes;
    const browserCount = Math.min(computeCrc ? 64 : 256, clampedCount);
    const t0 = performance.now();
    const bytes = await readMountedBrowserImageRange(
      drive.id,
      clampedStart * imgSecBytes,
      browserCount * imgSecBytes
    );
    const t1 = performance.now();
    const latencyMs = Math.max(0.005, Number((t1 - t0).toFixed(3)));
    if (bytes.length === 0) {
      return {
        lba: clampedStart,
        endLba: clampedStart + browserCount - 1,
        sectorCount: browserCount,
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'IMAGE_EOF_OR_READ_FAIL'
      };
    }
    const crc32Hex = computeBufferCrc32Hex(bytes);
    const demoFault = evaluateDemoSectorFault(drive.id, clampedStart, clampedStart + browserCount - 1);
    if (demoFault) {
      return {
        lba: clampedStart,
        endLba: clampedStart + browserCount - 1,
        sectorCount: browserCount,
        status: demoFault.status,
        latencyMs: demoFault.simulatedLatencyMs,
        throughputMbSec:
          demoFault.status === 'bad'
            ? 0
            : computeThroughputMbSec(bytes.length, demoFault.simulatedLatencyMs, 0.005),
        errorCode: demoFault.errorCode,
        crc32Hex: demoFault.status === 'bad' ? undefined : crc32Hex,
        checksum: demoFault.status === 'bad' ? undefined : `CRC32:${crc32Hex}`
      };
    }
    const throughputMbSec = computeThroughputMbSec(bytes.length, latencyMs, 0.005);
    return {
      lba: clampedStart,
      endLba: clampedStart + browserCount - 1,
      sectorCount: browserCount,
      status: classifyLatencyWithThresholds(latencyMs, thresholds),
      latencyMs,
      throughputMbSec,
      crc32Hex,
      checksum: `CRC32:${crc32Hex}`
    };
  }

  return {
    lba: clampedStart,
    endLba: clampedStart + clampedCount - 1,
    sectorCount: clampedCount,
    status: 'bad',
    latencyMs: -1,
    throughputMbSec: 0,
    errorCode: 'TAURI_NATIVE_IPC_REQUIRED'
  };
}

function buildSampleLbasForBlock(block: SectorBlock, requestedSamples: number, chunkSectors: number): number[] {
  const start = Math.max(0, block.lba);
  const end = Math.max(start, block.endLba);
  const span = end - start + 1;
  if (requestedSamples <= 1 || span <= chunkSectors) {
    return [start];
  }
  const tailStart = Math.max(start, end - Math.min(chunkSectors, span) + 1);
  if (tailStart <= start) return [start];

  const fractions =
    requestedSamples >= 5
      ? [0, 0.25, 0.5, 0.75, 1]
      : requestedSamples >= 3
      ? [0, 0.5, 1]
      : [0];

  const seen = new Set<number>();
  const lbas: number[] = [];
  for (const frac of fractions) {
    const lba = frac === 1 ? tailStart : start + Math.floor((tailStart - start) * frac);
    if (!seen.has(lba)) {
      seen.add(lba);
      lbas.push(lba);
    }
  }
  return lbas;
}

const STATUS_SEVERITY: Record<'good' | 'normal' | 'slow' | 'critical' | 'bad', number> = {
  good: 0,
  normal: 1,
  slow: 2,
  critical: 3,
  bad: 4
};

async function verifyAndDrillSuspectBlock(
  drive: DiskDrive,
  block: SectorBlock,
  worstOutcome: SubWindowProbeOutcome,
  testType: SurfaceTestType,
  thresholds: EffectiveLatencyThresholds,
  precisionOptions: SurfacePrecisionOptions,
  chunkSectors: number
): Promise<{
  finalStatus: 'good' | 'normal' | 'slow' | 'critical' | 'bad';
  finalLatencyMs: number;
  retryAttempts: number;
  anomalyVerdict?: 'confirmed' | 'transient_spike' | 'crc_mismatch';
  pinpointedLba?: number;
  pinpointedEndLba?: number;
  pinpointNote?: string;
  errorCode?: string;
  crc32Hex?: string;
}> {
  let finalStatus = worstOutcome.status;
  let finalLatencyMs = worstOutcome.latencyMs;
  let retryAttempts = 0;
  let anomalyVerdict: 'confirmed' | 'transient_spike' | 'crc_mismatch' | undefined;
  let errorCode = worstOutcome.errorCode;
  let crc32Hex = worstOutcome.crc32Hex;

  // Deterministic demo faults should never be overwritten by a clean retry read
  if (isBadSectorDemoDriveId(drive.id)) {
    return {
      finalStatus: worstOutcome.status,
      finalLatencyMs: worstOutcome.latencyMs,
      retryAttempts: worstOutcome.status === 'bad' ? 2 : 1,
      anomalyVerdict: 'confirmed',
      pinpointedLba: worstOutcome.lba,
      pinpointedEndLba: worstOutcome.endLba,
      pinpointNote: `시뮬레이터 데모 결함 구간: #${worstOutcome.lba.toLocaleString()}~#${worstOutcome.endLba.toLocaleString()} (물리 디스크와 무관)`,
      errorCode: worstOutcome.errorCode,
      crc32Hex: worstOutcome.crc32Hex
    };
  }

  // 1. Double-read CRC32 stability check if enabled
  if (worstOutcome.crcMismatch) {
    return {
      finalStatus: 'bad',
      finalLatencyMs: worstOutcome.latencyMs,
      retryAttempts: 1,
      anomalyVerdict: 'crc_mismatch',
      pinpointedLba: worstOutcome.lba,
      pinpointedEndLba: worstOutcome.endLba,
      pinpointNote: `네이티브 이중 판독 CRC32 불일치 (${worstOutcome.crc32Hex || 'ERR'})`,
      errorCode: 'CRC32_READ_INSTABILITY',
      crc32Hex: worstOutcome.crc32Hex
    };
  }

  const crcAlreadyCheckedByNative =
    Boolean(worstOutcome.crc32Hex) &&
    drive.id.startsWith('drive-tauri-physical-') &&
    isTauriDesktopRuntime();

  if (precisionOptions.enableCrcStabilityCheck && worstOutcome.status !== 'bad' && !crcAlreadyCheckedByNative) {
    const secBytes = Math.max(512, drive.hardwareSpecs?.logicalSectorSize || 512);
    const crcSectors = Math.min(worstOutcome.sectorCount, Math.max(1, Math.floor(16384 / secBytes)));
    const crcSecond = await probeSubLbaWindow(
      drive,
      worstOutcome.lba,
      crcSectors,
      testType,
      thresholds,
      true
    );
    retryAttempts++;
    if (
      crcSecond.status === 'bad' ||
      crcSecond.crcMismatch ||
      (worstOutcome.crc32Hex && crcSecond.crc32Hex && worstOutcome.crc32Hex !== crcSecond.crc32Hex)
    ) {
      return {
        finalStatus: 'bad',
        finalLatencyMs: crcSecond.status === 'bad' ? -1 : Math.max(finalLatencyMs, crcSecond.latencyMs),
        retryAttempts,
        anomalyVerdict: 'crc_mismatch',
        pinpointedLba: worstOutcome.lba,
        pinpointedEndLba: worstOutcome.endLba,
        pinpointNote: `이중 판독 CRC32 불일치 (${worstOutcome.crc32Hex || 'N/A'} ≠ ${crcSecond.crc32Hex || 'ERR'})`,
        errorCode: crcSecond.errorCode || 'CRC32_READ_INSTABILITY',
        crc32Hex: crcSecond.crc32Hex || crc32Hex
      };
    }
    crc32Hex = crcSecond.crc32Hex || crc32Hex;
  }

  // 2. Multi-pass anomaly re-verification
  if (
    precisionOptions.anomalyReVerifyRetries > 0 &&
    (finalStatus === 'slow' || finalStatus === 'critical' || finalStatus === 'bad')
  ) {
    let persistentAnomalyHits = 0;
    let maxObserved = finalLatencyMs;
    let recoveredSamples = 0;
    let lastRecoveredLatency = finalLatencyMs;
    const tries = precisionOptions.anomalyReVerifyRetries;

    for (let r = 0; r < tries; r++) {
      retryAttempts++;
      const retryOutcome = await probeSubLbaWindow(
        drive,
        worstOutcome.lba,
        worstOutcome.sectorCount,
        testType,
        thresholds,
        precisionOptions.enableCrcStabilityCheck
      );
      if (retryOutcome.status === 'bad') {
        persistentAnomalyHits++;
        errorCode = retryOutcome.errorCode || errorCode;
      } else if (retryOutcome.status === 'slow' || retryOutcome.status === 'critical') {
        persistentAnomalyHits++;
        if (retryOutcome.latencyMs > maxObserved) maxObserved = retryOutcome.latencyMs;
      } else {
        recoveredSamples++;
        lastRecoveredLatency = retryOutcome.latencyMs;
      }
    }

    if (persistentAnomalyHits === 0 && recoveredSamples === tries) {
      anomalyVerdict = 'transient_spike';
      if (finalStatus === 'bad') {
        // Intermittent read failure that recovered on re-read — never treat as totally healthy
        finalStatus = 'critical';
        errorCode = `${errorCode || 'INTERMITTENT_IO'} (RECOVERED_ON_RETRY)`;
      } else {
        finalStatus = 'normal';
        finalLatencyMs = Number(((Math.max(0, finalLatencyMs) + lastRecoveredLatency) / 2).toFixed(2));
        errorCode = undefined;
      }
    } else {
      anomalyVerdict = 'confirmed';
      if (finalStatus !== 'bad' && maxObserved > 0) {
        finalLatencyMs = maxObserved;
      }
    }
  } else if (finalStatus === 'slow' || finalStatus === 'critical' || finalStatus === 'bad') {
    anomalyVerdict = 'confirmed';
  }

  // 3. Adaptive binary LBA sub-window drilldown when anomaly persists
  let pinpointedLba: number | undefined;
  let pinpointedEndLba: number | undefined;
  let pinpointNote: string | undefined;

  if (
    precisionOptions.enableBinaryDrilldown &&
    (finalStatus === 'slow' || finalStatus === 'critical' || finalStatus === 'bad') &&
    block.endLba - block.lba > 32
  ) {
    let lo = block.lba;
    let hi = block.endLba;
    const minWindow = Math.min(16, Math.max(4, Math.floor(chunkSectors / 4)));
    let stepsDone = 0;

    // Narrow to the worse half up to 5 steps
    while (hi - lo + 1 > minWindow && stepsDone < 5) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const subChunk = Math.max(4, Math.min(64, Math.floor((mid - lo + 1) / 2)));
      const leftProbe = await probeSubLbaWindow(drive, lo, subChunk, testType, thresholds, false);
      const rightStart = Math.min(hi, mid + 1);
      const rightProbe = await probeSubLbaWindow(drive, rightStart, subChunk, testType, thresholds, false);
      stepsDone++;

      const leftScore = leftProbe.status === 'bad' ? 1e9 : leftProbe.latencyMs;
      const rightScore = rightProbe.status === 'bad' ? 1e9 : rightProbe.latencyMs;

      if (leftScore >= rightScore) {
        hi = mid;
        if (leftProbe.status === 'bad') {
          finalStatus = 'bad';
          finalLatencyMs = -1;
          errorCode = leftProbe.errorCode || errorCode;
        }
      } else {
        lo = rightStart;
        if (rightProbe.status === 'bad') {
          finalStatus = 'bad';
          finalLatencyMs = -1;
          errorCode = rightProbe.errorCode || errorCode;
        }
      }
    }

    pinpointedLba = lo;
    pinpointedEndLba = hi;
    pinpointNote = `이진 LBA 드릴다운 (${stepsDone}단계): #${lo.toLocaleString()}~#${hi.toLocaleString()}`;
  }

  return {
    finalStatus,
    finalLatencyMs,
    retryAttempts,
    anomalyVerdict,
    pinpointedLba,
    pinpointedEndLba,
    pinpointNote,
    errorCode,
    crc32Hex
  };
}


async function sweepFullBlockPrecision(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  blk: SectorBlock,
  totalBlocks: number,
  testType: SurfaceTestType,
  thresholds: EffectiveLatencyThresholds,
  precisionOptions: SurfacePrecisionOptions,
  usbPolicy?: UsbSurfaceScanPolicy,
  shouldAbort?: () => boolean
): Promise<PrecisionBlockProbeResult> {
  const safeTotal = Math.max(1, drive.totalSectors || 1);
  const startLba = Math.max(0, Math.min(safeTotal - 1, blk.lba));
  const endLba = Math.max(startLba, Math.min(safeTotal - 1, blk.endLba));
  const totalBlockSectors = endLba - startLba + 1;
  const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;

  const defaultSweepChunk = secBytes >= 4096 ? 512 : 4096; // ~2 MB sequential window
  const sweepChunkSectors = usbPolicy
    ? Math.max(256, Math.min(defaultSweepChunk, usbPolicy.chunkSectors * 8))
    : defaultSweepChunk;

  const subWindows: Array<{ lba: number; sectorCount: number }> = [];
  let cursor = startLba;
  while (cursor <= endLba) {
    const count = Math.min(sweepChunkSectors, endLba - cursor + 1);
    subWindows.push({ lba: cursor, sectorCount: count });
    cursor += count;
  }

  let worstOutcome: SubWindowProbeOutcome | null = null;
  let minLat = Infinity;
  let maxLat = 0;
  let latSum = 0;
  let validCount = 0;
  let totalBytesSwept = 0;
  let totalIoMs = 0;
  let sweptWindowsCount = 0;
  let sweptSectorsActual = 0;
  let abortedMidBlock = false;

  const updateAggregate = (outcome: SubWindowProbeOutcome) => {
    sweptWindowsCount++;
    sweptSectorsActual += outcome.sectorCount;
    if (
      !worstOutcome ||
      STATUS_SEVERITY[outcome.status] > STATUS_SEVERITY[worstOutcome.status] ||
      (outcome.status === worstOutcome.status && outcome.latencyMs > worstOutcome.latencyMs)
    ) {
      worstOutcome = outcome;
    }
    if (outcome.latencyMs >= 0) {
      if (outcome.latencyMs < minLat) minLat = outcome.latencyMs;
      if (outcome.latencyMs > maxLat) maxLat = outcome.latencyMs;
      latSum += outcome.latencyMs;
      validCount++;
      totalIoMs += outcome.latencyMs;
      totalBytesSwept += outcome.sectorCount * secBytes;
    }
  };

  if (drive.id.startsWith('drive-tauri-physical-') && isTauriDesktopRuntime()) {
    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex !== null) {
      const verifyMode = testType === 'verify';
      const batchLimit = verifyMode ? 32 : 128;
      const nativePolicyArg = usbPolicy
        ? {
            slowThresholdMs: usbPolicy.slowThresholdMs,
            criticalThresholdMs: usbPolicy.criticalThresholdMs,
            maxRetries: usbPolicy.maxRetries,
            retryDelayMs: usbPolicy.retryDelayMs,
            cooldownEveryNBlocks: usbPolicy.cooldownEveryNBlocks,
            cooldownMs: usbPolicy.cooldownMs
          }
        : null;

      for (let off = 0; off < subWindows.length; off += batchLimit) {
        if (shouldAbort?.()) {
          abortedMidBlock = true;
          break;
        }
        const slice = subWindows.slice(off, off + batchLimit);
        const items = slice.map((w, idx) => ({
          blockId: off + idx,
          lba: w.lba,
          sectorCount: w.sectorCount
        }));
        try {
          const useCrcInBatch = precisionOptions.enableCrcStabilityCheck && !verifyMode;
          const batchRes = await (window as any).__TAURI__.core.invoke('scan_lba_batch', {
            driveIndex,
            items,
            verifyMode,
            policy: nativePolicyArg,
            crcCheck: useCrcInBatch
          });
          if (Array.isArray(batchRes) && batchRes.length > 0) {
            for (let i = 0; i < batchRes.length; i++) {
              const res = batchRes[i];
              const resBlockId = typeof res?.blockId === 'number' ? res.blockId : -1;
              const w =
                (resBlockId >= off && resBlockId < off + slice.length
                  ? slice[resBlockId - off]
                  : undefined) ?? slice[i];
              if (!w) continue;
              const rawLatencyMs = Number(res?.latencyMs ?? 0);
              const statusCode = Number(res?.statusCode ?? 4);
              const win32ErrorCode = Number(res?.win32ErrorCode ?? 0);
              const crc32Hex =
                typeof res?.crc32Hex === 'string' && res.crc32Hex.length > 0
                  ? res.crc32Hex
                  : undefined;
              const crcMismatch = Boolean(res?.crcMismatch);
              const latencyMs = statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
              const status: SubWindowProbeOutcome['status'] =
                statusCode >= 4 || crcMismatch ? 'bad' : classifyLatencyWithThresholds(latencyMs, thresholds);
              const throughputMbSec =
                status !== 'bad'
                  ? computeThroughputMbSec(w.sectorCount * secBytes, latencyMs)
                  : 0;
              updateAggregate({
                lba: w.lba,
                endLba: w.lba + w.sectorCount - 1,
                sectorCount: w.sectorCount,
                status,
                latencyMs,
                throughputMbSec,
                crc32Hex,
                crcMismatch,
                errorCode:
                  statusCode >= 4
                    ? `${verifyMode ? 'VERIFY_WIN32_' : 'WIN32_ERROR_'}${win32ErrorCode}`
                    : crcMismatch
                    ? 'CRC32_READ_INSTABILITY'
                    : undefined,
                checksum:
                  status !== 'bad'
                    ? crc32Hex
                      ? `CRC32:${crc32Hex}`
                      : verifyMode
                      ? 'IOCTL_DISK_VERIFY_OK'
                      : 'FULL_SWEEP_OK'
                    : undefined
              });
            }
            continue;
          }
        } catch {
          // fallback per-window below
        }

        for (const w of slice) {
          if (shouldAbort?.()) {
            abortedMidBlock = true;
            break;
          }
          const outcome = await probeSubLbaWindow(
            drive,
            w.lba,
            w.sectorCount,
            testType,
            thresholds,
            Boolean(precisionOptions.enableCrcStabilityCheck && testType !== 'verify')
          );
          updateAggregate(outcome);
        }
        if (abortedMidBlock) break;
      }
    } else {
      worstOutcome = {
        lba: startLba,
        endLba,
        sectorCount: totalBlockSectors,
        status: 'bad',
        latencyMs: -1,
        throughputMbSec: 0,
        errorCode: 'INVALID_DRIVE_INDEX'
      };
    }
  } else if (isBrowserMountedDrive(drive)) {
    const entry = getMountedBrowserImageEntry(drive.id);
    const imgSecBytes = entry?.sectorSize || secBytes;
    const browserSliceSectors = imgSecBytes >= 4096 ? 512 : 4096; // 2 MB slice
    let bCursor = startLba;
    while (bCursor <= endLba) {
      if (shouldAbort?.()) {
        abortedMidBlock = true;
        break;
      }
      const count = Math.min(browserSliceSectors, endLba - bCursor + 1);
      const t0 = performance.now();
      const bytes = await readMountedBrowserImageRange(drive.id, bCursor * imgSecBytes, count * imgSecBytes);
      const t1 = performance.now();
      const latencyMs = Math.max(0.005, Number((t1 - t0).toFixed(3)));
      if (bytes.length === 0) {
        updateAggregate({
          lba: bCursor,
          endLba: bCursor + count - 1,
          sectorCount: count,
          status: 'bad',
          latencyMs: -1,
          throughputMbSec: 0,
          errorCode: 'IMAGE_EOF_OR_READ_FAIL'
        });
      } else {
        const crc32Hex = precisionOptions.enableCrcStabilityCheck ? computeBufferCrc32Hex(bytes) : undefined;
        const demoFault = evaluateDemoSectorFault(drive.id, bCursor, bCursor + count - 1);
        if (demoFault) {
          updateAggregate({
            lba: bCursor,
            endLba: bCursor + count - 1,
            sectorCount: count,
            status: demoFault.status,
            latencyMs: demoFault.simulatedLatencyMs,
            throughputMbSec:
              demoFault.status === 'bad'
                ? 0
                : computeThroughputMbSec(bytes.length, demoFault.simulatedLatencyMs, 0.005),
            errorCode: demoFault.errorCode,
            crc32Hex: demoFault.status === 'bad' ? undefined : crc32Hex,
            checksum: demoFault.status === 'bad' ? undefined : 'DEMO_SIMULATED_FAULT'
          });
        } else {
          const throughputMbSec = computeThroughputMbSec(bytes.length, latencyMs, 0.005);
          updateAggregate({
            lba: bCursor,
            endLba: bCursor + count - 1,
            sectorCount: count,
            status: classifyLatencyWithThresholds(latencyMs, thresholds),
            latencyMs,
            throughputMbSec,
            crc32Hex,
            checksum: crc32Hex ? `CRC32:${crc32Hex}` : 'BROWSER_FULL_SWEEP_OK'
          });
        }
      }
      bCursor += count;
    }
  } else {
    worstOutcome = {
      lba: startLba,
      endLba,
      sectorCount: totalBlockSectors,
      status: 'bad',
      latencyMs: -1,
      throughputMbSec: 0,
      errorCode: 'TAURI_NATIVE_IPC_REQUIRED'
    };
  }

  const resolvedWorst: SubWindowProbeOutcome =
    worstOutcome ?? {
      lba: startLba,
      endLba,
      sectorCount: totalBlockSectors,
      status: 'bad',
      latencyMs: -1,
      throughputMbSec: 0,
      errorCode: 'SWEEP_ABORTED_OR_EMPTY'
    };

  const avgLat = validCount > 0 ? Number((latSum / validCount).toFixed(3)) : -1;
  const minLatencyMs = Number.isFinite(minLat) ? Number(minLat.toFixed(3)) : -1;
  const maxLatencyMs = validCount > 0 ? Number(maxLat.toFixed(3)) : -1;
  const jitterMs =
    minLatencyMs >= 0 && maxLatencyMs >= 0
      ? Number(Math.max(0, maxLatencyMs - minLatencyMs).toFixed(3))
      : 0;
  const sweepThroughput = computeThroughputMbSec(totalBytesSwept, totalIoMs);

  let finalStatus = resolvedWorst.status;
  let finalLatencyMs =
    finalStatus === 'bad'
      ? -1
      : finalStatus === 'slow' || finalStatus === 'critical'
      ? maxLatencyMs
      : avgLat;

  let retryAttempts = 0;
  let anomalyVerdict: PrecisionBlockProbeResult['anomalyVerdict'];
  let pinpointedLba: number | undefined;
  let pinpointedEndLba: number | undefined;
  let pinpointNote: string | undefined;
  let errorCode = resolvedWorst.errorCode;
  let crc32Hex = resolvedWorst.crc32Hex;

  if (
    !shouldAbort?.() &&
    (finalStatus === 'slow' || finalStatus === 'critical' || finalStatus === 'bad')
  ) {
    const suspectBlock: SectorBlock = {
      ...blk,
      lba: resolvedWorst.lba,
      endLba: resolvedWorst.endLba
    };
    const verified = await verifyAndDrillSuspectBlock(
      drive,
      suspectBlock,
      resolvedWorst,
      testType,
      thresholds,
      precisionOptions,
      Math.min(128, resolvedWorst.sectorCount)
    );
    finalStatus = verified.finalStatus;
    finalLatencyMs = verified.finalLatencyMs;
    retryAttempts = verified.retryAttempts;
    anomalyVerdict = verified.anomalyVerdict;
    pinpointedLba = verified.pinpointedLba ?? resolvedWorst.lba;
    pinpointedEndLba = verified.pinpointedEndLba ?? resolvedWorst.endLba;
    pinpointNote = verified.pinpointNote ?? `전면 순차 결함 구간: #${resolvedWorst.lba.toLocaleString()}~#${resolvedWorst.endLba.toLocaleString()}`;
    errorCode = verified.errorCode;
    crc32Hex = verified.crc32Hex || crc32Hex;
  }

  return {
    blockIndex: blk.id,
    targetLba: blk.lba,
    status: finalStatus,
    latencyMs: finalLatencyMs,
    throughputMbSec: sweepThroughput,
    errorCode,
    checksum: crc32Hex ? `CRC32:${crc32Hex}` : resolvedWorst.checksum,
    zoneTag: computeZoneTagForBlock(drive, methodId, blk.id, totalBlocks),
    latencyMinMs: minLatencyMs,
    latencyMaxMs: finalLatencyMs > maxLatencyMs ? finalLatencyMs : maxLatencyMs,
    latencyJitterMs: jitterMs,
    probeSampleCount: Math.max(1, sweptWindowsCount),
    retryAttempts,
    anomalyVerdict,
    pinpointedLba,
    pinpointedEndLba,
    pinpointNote,
    crc32Hex,
    sectorsSwept: Math.max(1, sweptSectorsActual || totalBlockSectors),
    ioBytesTransferred: totalBytesSwept,
    ioElapsedMs: totalIoMs,
    aborted: abortedMidBlock || Boolean(shouldAbort?.())
  };
}

export async function executePrecisionBlockBatch(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  blocksToProbe: SectorBlock[],
  totalBlocks: number,
  testType: SurfaceTestType,
  precisionOptions: SurfacePrecisionOptions = DEFAULT_SURFACE_PRECISION_OPTIONS,
  usbPolicy?: UsbSurfaceScanPolicy,
  shouldAbort?: () => boolean
): Promise<PrecisionBlockProbeResult[]> {
  if (blocksToProbe.length === 0) return [];

  const thresholds = resolveEffectiveLatencyThresholds(drive, methodId, usbPolicy, precisionOptions);
  const effectivePolicy = usbPolicy ?? resolveUsbSurfaceScanPolicy(drive, methodId);
  const chunkSectors = resolveMediaScanChunkSectors(drive, methodId, effectivePolicy);

  if (testType === 'erase') {
    const eraseRes = await executeHddScanBlockBatch(
      drive,
      methodId,
      blocksToProbe.map(b => b.id),
      totalBlocks,
      testType,
      usbPolicy
    );
    return eraseRes.map((r, i) => {
      const blk = blocksToProbe[i];
      return {
        ...r,
        targetLba: blk?.lba ?? 0,
        latencyMinMs: r.latencyMs,
        latencyMaxMs: r.latencyMs,
        latencyJitterMs: 0,
        probeSampleCount: 1,
        retryAttempts: 0,
        sectorsSwept: blk ? Math.max(1, blk.endLba - blk.lba + 1) : 1
      };
    });
  }

  // Full-Surface 100% Sequential Sector Sweep (no skipped LBAs)
  if (precisionOptions.precisionLevel === 'full_surface') {
    const fullResults: PrecisionBlockProbeResult[] = [];
    for (const blk of blocksToProbe) {
      if (shouldAbort?.()) break;
      const res = await sweepFullBlockPrecision(
        drive,
        methodId,
        blk,
        totalBlocks,
        testType,
        thresholds,
        precisionOptions,
        effectivePolicy,
        shouldAbort
      );
      if (res.aborted) break;
      fullResults.push(res);
    }
    return fullResults;
  }

  const samplesPerBlock =
    precisionOptions.precisionLevel === 'exhaustive_drill'
      ? Math.max(3, precisionOptions.subSamplesPerBlock)
      : precisionOptions.precisionLevel === 'multi_point'
      ? Math.max(1, precisionOptions.subSamplesPerBlock)
      : 1;

  // Fast path: 1-point Standard scan on Tauri PhysicalDrive without mandatory CRC check uses batch IPC,
  // then re-classifies using effective media thresholds + runs anomaly re-verify only on flagged blocks
  if (
    samplesPerBlock === 1 &&
    !precisionOptions.enableCrcStabilityCheck &&
    drive.id.startsWith('drive-tauri-physical-') &&
    isTauriDesktopRuntime()
  ) {
    const batchRes = await executeHddScanBlockBatch(
      drive,
      methodId,
      blocksToProbe.map(b => b.id),
      totalBlocks,
      testType,
      usbPolicy
    );

    const secBytes = Math.max(512, drive.hardwareSpecs?.logicalSectorSize || 512);
    const out: PrecisionBlockProbeResult[] = [];
    for (let i = 0; i < batchRes.length; i++) {
      const r = batchRes[i];
      const blk = blocksToProbe[i];
      if (!blk) continue;
      const swept = Math.min(chunkSectors, Math.max(1, blk.endLba - blk.lba + 1));
      const reclassifiedStatus: PrecisionBlockProbeResult['status'] =
        r.status === 'bad'
          ? 'bad'
          : classifyLatencyWithThresholds(Math.max(0.001, r.latencyMs), thresholds);

      let finalResult: PrecisionBlockProbeResult = {
        ...r,
        status: reclassifiedStatus,
        targetLba: blk.lba,
        latencyMinMs: r.latencyMs,
        latencyMaxMs: r.latencyMs,
        latencyJitterMs: 0,
        probeSampleCount: 1,
        retryAttempts: 0,
        sectorsSwept: swept,
        ioBytesTransferred: reclassifiedStatus !== 'bad' ? swept * secBytes : 0,
        ioElapsedMs: reclassifiedStatus !== 'bad' && r.latencyMs > 0 ? r.latencyMs : 0
      };

      if (
        (reclassifiedStatus === 'slow' || reclassifiedStatus === 'critical' || reclassifiedStatus === 'bad') &&
        (precisionOptions.anomalyReVerifyRetries > 0 || precisionOptions.enableBinaryDrilldown)
      ) {
        const verified = await verifyAndDrillSuspectBlock(
          drive,
          blk,
          {
            lba: blk.lba,
            endLba: Math.min(blk.endLba, blk.lba + chunkSectors - 1),
            sectorCount: chunkSectors,
            status: reclassifiedStatus,
            latencyMs: r.latencyMs,
            throughputMbSec: r.throughputMbSec,
            errorCode: r.errorCode,
            checksum: r.checksum
          },
          testType,
          thresholds,
          precisionOptions,
          chunkSectors
        );
        finalResult = {
          ...finalResult,
          status: verified.finalStatus,
          latencyMs: verified.finalLatencyMs,
          latencyMaxMs:
            verified.finalLatencyMs > 0
              ? Math.max(finalResult.latencyMaxMs, verified.finalLatencyMs)
              : finalResult.latencyMaxMs,
          latencyJitterMs:
            verified.finalLatencyMs > 0 && finalResult.latencyMinMs > 0
              ? Number(Math.abs(verified.finalLatencyMs - finalResult.latencyMinMs).toFixed(2))
              : 0,
          retryAttempts: verified.retryAttempts,
          anomalyVerdict: verified.anomalyVerdict,
          pinpointedLba: verified.pinpointedLba,
          pinpointedEndLba: verified.pinpointedEndLba,
          pinpointNote: verified.pinpointNote,
          errorCode: verified.errorCode
        };
      }
      out.push(finalResult);
    }
    return out;
  }

  // Multi-point (3-pt / 5-pt) & Browser Mounted / CRC-Verified Precision Probing
  const secBytes = Math.max(512, drive.hardwareSpecs?.logicalSectorSize || 512);
  const safeTotalSectors = Math.max(1, drive.totalSectors || 1);
  const perBlockSamplePlans = blocksToProbe.map(blk => {
    const sampleLbas = buildSampleLbasForBlock(blk, samplesPerBlock, chunkSectors);
    if (
      typeof blk.pinpointedLba === 'number' &&
      blk.pinpointedLba >= blk.lba &&
      blk.pinpointedLba <= blk.endLba &&
      !sampleLbas.includes(blk.pinpointedLba)
    ) {
      sampleLbas.unshift(blk.pinpointedLba);
    }
    return { blk, sampleLbas };
  });

  // Fast batched Tauri IPC path for multi-point probes (including native double-read CRC32 verification)
  const batchedOutcomesByBlock = new Map<number, SubWindowProbeOutcome[]>();
  if (
    drive.id.startsWith('drive-tauri-physical-') &&
    isTauriDesktopRuntime()
  ) {
    const driveIndex = getDriveIndexFromId(drive);
    if (driveIndex !== null) {
      const verifyMode = testType === 'verify';
      const useCrcInBatch = precisionOptions.enableCrcStabilityCheck && !verifyMode;
      const nativePolicyArg = effectivePolicy
        ? {
            slowThresholdMs: effectivePolicy.slowThresholdMs,
            criticalThresholdMs: effectivePolicy.criticalThresholdMs,
            maxRetries: effectivePolicy.maxRetries,
            retryDelayMs: effectivePolicy.retryDelayMs,
            cooldownEveryNBlocks: effectivePolicy.cooldownEveryNBlocks,
            cooldownMs: effectivePolicy.cooldownMs
          }
        : null;

      const flatRequests: Array<{
        blockId: number;
        sampleIdx: number;
        lba: number;
        sectorCount: number;
      }> = [];
      for (const plan of perBlockSamplePlans) {
        plan.sampleLbas.forEach((sLba, sIdx) => {
          const clampedStart = Math.max(0, Math.min(safeTotalSectors - 1, Math.floor(sLba)));
          const sectorCount = Math.max(1, Math.min(chunkSectors, safeTotalSectors - clampedStart));
          flatRequests.push({
            blockId: plan.blk.id,
            sampleIdx: sIdx,
            lba: clampedStart,
            sectorCount
          });
        });
      }

      let batchFailed = false;
      for (let off = 0; off < flatRequests.length; off += 128) {
        if (shouldAbort?.()) break;
        const slice = flatRequests.slice(off, off + 128);
        const items = slice.map((r, i) => ({
          blockId: off + i,
          lba: r.lba,
          sectorCount: r.sectorCount
        }));
        try {
          const batchRes = await (window as any).__TAURI__.core.invoke('scan_lba_batch', {
            driveIndex,
            items,
            verifyMode,
            policy: nativePolicyArg,
            crcCheck: useCrcInBatch
          });
          if (!Array.isArray(batchRes) || batchRes.length === 0) {
            batchFailed = true;
            break;
          }
          for (let i = 0; i < batchRes.length; i++) {
            const res = batchRes[i];
            if (!res) continue;
            const resBlockId = typeof res?.blockId === 'number' ? res.blockId : -1;
            const req =
              (resBlockId >= off && resBlockId < off + slice.length
                ? slice[resBlockId - off]
                : undefined) ?? slice[i];
            if (!req) continue;
            const rawLatencyMs = Number(res?.latencyMs ?? 0);
            const statusCode = Number(res?.statusCode ?? 4);
            const win32ErrorCode = Number(res?.win32ErrorCode ?? 0);
            const crc32Hex =
              typeof res?.crc32Hex === 'string' && res.crc32Hex.length > 0
                ? res.crc32Hex
                : undefined;
            const crcMismatch = Boolean(res?.crcMismatch);
            const latencyMs = statusCode >= 4 ? -1 : Math.max(0.001, rawLatencyMs);
            const status: SubWindowProbeOutcome['status'] =
              statusCode >= 4 || crcMismatch ? 'bad' : classifyLatencyWithThresholds(latencyMs, thresholds);
            const throughputMbSec =
              status !== 'bad'
                ? computeThroughputMbSec(req.sectorCount * secBytes, latencyMs)
                : 0;
            const list = batchedOutcomesByBlock.get(req.blockId) ?? [];
            list.push({
              lba: req.lba,
              endLba: req.lba + req.sectorCount - 1,
              sectorCount: req.sectorCount,
              status,
              latencyMs,
              throughputMbSec,
              crc32Hex,
              crcMismatch,
              errorCode:
                statusCode >= 4
                  ? `${verifyMode ? 'VERIFY_WIN32_' : 'WIN32_ERROR_'}${win32ErrorCode}`
                  : crcMismatch
                  ? 'CRC32_READ_INSTABILITY'
                  : undefined,
              checksum:
                status !== 'bad'
                  ? crc32Hex
                    ? `CRC32:${crc32Hex}`
                    : verifyMode
                    ? 'IOCTL_DISK_VERIFY_OK'
                    : 'WIN32_IO_OK'
                  : undefined
            });
            batchedOutcomesByBlock.set(req.blockId, list);
          }
        } catch {
          batchFailed = true;
          break;
        }
      }
      if (batchFailed) {
        batchedOutcomesByBlock.clear();
      }
    }
  }

  const results: PrecisionBlockProbeResult[] = [];
  for (const { blk, sampleLbas } of perBlockSamplePlans) {
    if (shouldAbort?.()) break;

    let outcomes = batchedOutcomesByBlock.get(blk.id);
    if (!outcomes || outcomes.length === 0) {
      outcomes = [];
      for (const sLba of sampleLbas) {
        if (shouldAbort?.()) break;
        const outcome = await probeSubLbaWindow(
          drive,
          sLba,
          chunkSectors,
          testType,
          thresholds,
          precisionOptions.enableCrcStabilityCheck
        );
        outcomes.push(outcome);
      }
    }
    if (outcomes.length === 0) break;

    let worstOutcome = outcomes[0];
    let minLat = Infinity;
    let maxLat = 0;
    let validLatSum = 0;
    let validBytesSum = 0;
    let validCount = 0;
    let sectorsSweptBlock = 0;

    for (const o of outcomes) {
      sectorsSweptBlock += o.sectorCount;
      if (STATUS_SEVERITY[o.status] > STATUS_SEVERITY[worstOutcome.status]) {
        worstOutcome = o;
      } else if (
        o.status === worstOutcome.status &&
        o.latencyMs > worstOutcome.latencyMs
      ) {
        worstOutcome = o;
      }
      if (o.latencyMs >= 0) {
        if (o.latencyMs < minLat) minLat = o.latencyMs;
        if (o.latencyMs > maxLat) maxLat = o.latencyMs;
        validLatSum += o.latencyMs;
        validBytesSum += o.sectorCount * secBytes;
        validCount++;
      }
    }

    const avgLat = validCount > 0 ? Number((validLatSum / validCount).toFixed(3)) : -1;
    const minLatencyMs = Number.isFinite(minLat) ? Number(minLat.toFixed(3)) : -1;
    const maxLatencyMs = validCount > 0 ? Number(maxLat.toFixed(3)) : -1;
    const jitterMs =
      minLatencyMs >= 0 && maxLatencyMs >= 0
        ? Number(Math.max(0, maxLatencyMs - minLatencyMs).toFixed(3))
        : 0;
    const avgThroughput =
      validCount > 0 && validLatSum > 0
        ? computeThroughputMbSec(validBytesSum, validLatSum)
        : 0;

    let finalStatus = worstOutcome.status;
    // Report worst latency when anomaly occurred, otherwise average across samples for clean stability
    let finalLatencyMs =
      finalStatus === 'bad'
        ? -1
        : finalStatus === 'slow' || finalStatus === 'critical'
        ? maxLatencyMs
        : avgLat;

    let retryAttempts = 0;
    let anomalyVerdict: PrecisionBlockProbeResult['anomalyVerdict'];
    let pinpointedLba: number | undefined;
    let pinpointedEndLba: number | undefined;
    let pinpointNote: string | undefined;
    let errorCode = worstOutcome.errorCode;
    let crc32Hex = worstOutcome.crc32Hex;

    const hasNativeCrcMismatch = outcomes.some(o => o.crcMismatch);
    const crcAlreadyVerifiedInNativeBatch =
      outcomes.length > 0 && outcomes.every(o => Boolean(o.crc32Hex) && !o.crcMismatch);

    if (
      finalStatus === 'slow' ||
      finalStatus === 'critical' ||
      finalStatus === 'bad' ||
      hasNativeCrcMismatch ||
      (precisionOptions.enableCrcStabilityCheck && !crcAlreadyVerifiedInNativeBatch)
    ) {
      const verified = await verifyAndDrillSuspectBlock(
        drive,
        blk,
        worstOutcome,
        testType,
        thresholds,
        precisionOptions,
        chunkSectors
      );
      finalStatus = verified.finalStatus;
      finalLatencyMs = verified.finalLatencyMs;
      retryAttempts = verified.retryAttempts;
      anomalyVerdict = verified.anomalyVerdict;
      pinpointedLba = verified.pinpointedLba;
      pinpointedEndLba = verified.pinpointedEndLba;
      pinpointNote = verified.pinpointNote;
      errorCode = verified.errorCode;
      crc32Hex = verified.crc32Hex || crc32Hex;
    }

    results.push({
      blockIndex: blk.id,
      targetLba: blk.lba,
      status: finalStatus,
      latencyMs: finalLatencyMs,
      throughputMbSec: avgThroughput,
      errorCode,
      checksum: crc32Hex ? `CRC32:${crc32Hex}` : worstOutcome.checksum,
      zoneTag: computeZoneTagForBlock(drive, methodId, blk.id, totalBlocks),
      latencyMinMs: minLatencyMs,
      latencyMaxMs: finalLatencyMs > maxLatencyMs ? finalLatencyMs : maxLatencyMs,
      latencyJitterMs: jitterMs,
      probeSampleCount: outcomes.length,
      retryAttempts,
      anomalyVerdict,
      pinpointedLba,
      pinpointedEndLba,
      pinpointNote,
      crc32Hex,
      sectorsSwept: Math.min(sectorsSweptBlock, Math.max(1, blk.endLba - blk.lba + 1)),
      ioBytesTransferred: validBytesSum,
      ioElapsedMs: validLatSum
    });
  }

  return results;
}

/**
 * On-demand single-block high-precision re-probe (5-Point + 3x Retry + CRC32 + Binary Drilldown)
 */
export async function reprobeSingleBlockPrecision(
  drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  block: SectorBlock,
  totalBlocks: number,
  testType: SurfaceTestType,
  usbPolicy?: UsbSurfaceScanPolicy
): Promise<PrecisionBlockProbeResult | null> {
  const exhaustiveOptions: SurfacePrecisionOptions = {
    precisionLevel: 'exhaustive_drill',
    subSamplesPerBlock: 5,
    anomalyReVerifyRetries: 3,
    enableBinaryDrilldown: true,
    enableCrcStabilityCheck: true
  };
  const results = await executePrecisionBlockBatch(
    drive,
    methodId,
    [block],
    totalBlocks,
    testType === 'erase' ? 'read' : testType,
    exhaustiveOptions,
    usbPolicy
  );
  return results[0] ?? null;
}
