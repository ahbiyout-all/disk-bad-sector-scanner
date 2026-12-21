/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Surface Scan Buckets, Sequencing, Throughput Math & CRC32 Helpers
 * Extracted from nativeDriveEngine.ts for focused testability and reuse.
 */

import {
  DiskDrive,
  ResponseBucketCounts,
  SectorState,
  SpecializedScanMethodId,
  SurfacePrecisionOptions,
  SurfaceTestType,
  UsbSurfaceScanPolicy
} from '../../types';
import { SCAN_METHOD_DEFINITIONS } from '../scanProfiles';

/**
 * Creates a clean 7-bucket HDDScan latency histogram map
 */
export function createEmptyResponseBuckets(): ResponseBucketCounts {
  return {
    lt5ms: 0,
    lt20ms: 0,
    lt50ms: 0,
    lt150ms: 0,
    lt500ms: 0,
    gt500ms: 0,
    bad: 0
  };
}

/**
 * Classifies a probed sector block into the classic 7-tier HDDScan response bucket
 */
export function classifyResponseBucket(status: SectorState, latencyMs: number): keyof ResponseBucketCounts {
  if (status === 'bad' || latencyMs < 0) return 'bad';
  if (latencyMs < 5) return 'lt5ms';
  if (latencyMs < 20) return 'lt20ms';
  if (latencyMs < 50) return 'lt50ms';
  if (latencyMs < 150) return 'lt150ms';
  if (latencyMs < 500) return 'lt500ms';
  return 'gt500ms';
}

/**
 * Generates ordered LBA block indices for Sequential (Verify/Read/Erase) or Butterfly Read.
 * Quick Scan samples every 10th block (stride = 10) for rapid drive health overview.
 */
export function buildScanBlockSequence(
  totalBlocks: number,
  startBlock: number,
  endBlock: number,
  scanMode: 'quick' | 'full',
  testType: SurfaceTestType
): { blockIndex: number; passSide: 'outer' | 'inner' | 'sequential' }[] {
  if (totalBlocks <= 0) return [];
  const loBound = Math.max(0, Math.min(totalBlocks - 1, Math.floor(startBlock)));
  const hiBound = Math.max(loBound, Math.min(totalBlocks - 1, Math.floor(endBlock)));
  const stride = scanMode === 'quick' ? 10 : 1;

  const indices: number[] = [];
  for (let i = loBound; i <= hiBound; i += stride) {
    indices.push(i);
  }
  if (indices.length === 0) {
    indices.push(loBound);
  }

  if (testType !== 'butterfly') {
    return indices.map(blockIndex => ({ blockIndex, passSide: 'sequential' as const }));
  }

  // Butterfly Read alternates strictly between outer edge and inner edge
  const sequence: { blockIndex: number; passSide: 'outer' | 'inner' | 'sequential' }[] = [];
  let left = 0;
  let right = indices.length - 1;
  while (left <= right) {
    sequence.push({ blockIndex: indices[left], passSide: 'outer' });
    if (left !== right) {
      sequence.push({ blockIndex: indices[right], passSide: 'inner' });
    }
    left++;
    right--;
  }
  return sequence;
}

/**
 * Standard decimal megabyte (1,000,000 bytes/sec = SI MB/s), matching
 * HDD (100~200 MB/s), SATA II (200~250 MB/s), SATA III (400~550 MB/s),
 * NVMe (500+ MB/s) manufacturer specs and storage benchmark tools.
 */
export const BYTES_PER_DECIMAL_MB = 1_000_000;

/**
 * Computes throughput in standard SI decimal MB/s (1,000,000 bytes/s) without artificial 50us latency caps.
 */
export function computeThroughputMbSec(
  bytesTransferred: number,
  latencyMs: number,
  minLatencyFloorMs = 0.001
): number {
  if (!Number.isFinite(bytesTransferred) || bytesTransferred <= 0) return 0;
  if (!Number.isFinite(latencyMs) || latencyMs < 0) return 0;
  const safeMs = Math.max(minLatencyFloorMs, latencyMs);
  return Number(((bytesTransferred / BYTES_PER_DECIMAL_MB) / (safeMs / 1000)).toFixed(1));
}

export interface WeightedThroughputSample {
  throughputMbSec?: number | null;
  bytesTransferred?: number;
  elapsedMs?: number;
  weight?: number;
}

/**
 * Computes physically accurate aggregate SI MB/s throughput across blocks or probe samples.
 * Uses exact total bytes / total I/O elapsed time when available, or byte/sector-weighted
 * harmonic averaging so isolated TRIM/DRAM cache zero-latency outliers cannot inflate speeds.
 */
export function computeBatchWeightedThroughputMbSec(samples: WeightedThroughputSample[]): number {
  let exactBytes = 0;
  let exactMs = 0;
  let weightedNumer = 0;
  let weightedDenom = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (
      typeof s.bytesTransferred === 'number' &&
      Number.isFinite(s.bytesTransferred) &&
      s.bytesTransferred > 0 &&
      typeof s.elapsedMs === 'number' &&
      Number.isFinite(s.elapsedMs) &&
      s.elapsedMs > 0
    ) {
      exactBytes += s.bytesTransferred;
      exactMs += s.elapsedMs;
      continue;
    }
    const spd = s.throughputMbSec;
    if (typeof spd === 'number' && Number.isFinite(spd) && spd > 0) {
      const w =
        typeof s.weight === 'number' && Number.isFinite(s.weight) && s.weight > 0
          ? s.weight
          : 1;
      weightedNumer += w;
      weightedDenom += w / spd;
    }
  }

  if (exactBytes > 0 && exactMs > 0) {
    return computeThroughputMbSec(exactBytes, exactMs);
  }
  if (weightedNumer > 0 && weightedDenom > 0) {
    return Number((weightedNumer / weightedDenom).toFixed(1));
  }
  return 0;
}

/**
 * Returns a human-readable general SI MB/s reference speed band for the given drive interface.
 */
export function resolveTypicalSpeedBandLabel(drive: DiskDrive): string {
  const linkProbe = drive.hardwareSpecs?.linkProbe;
  const ifaceUpper = `${drive.interface || ''} ${drive.hardwareSpecs?.busInterfaceSpeed || ''} ${drive.usbProtocol || ''}`.toUpperCase();
  if (drive.type === 'NVMe' || ifaceUpper.includes('NVME') || ifaceUpper.includes('PCIE')) {
    return 'NVMe 일반 500+ MB/s';
  }
  if (drive.type === 'SSD') {
    if (linkProbe?.sataCurrentGen === 2 || /SATA\s*II\b|SATA2|3\s*GBPS|3\.0\s*GBPS/i.test(ifaceUpper)) {
      return 'SATA2 일반 200~250 MB/s';
    }
    return 'SATA3 일반 400~550 MB/s';
  }
  if (drive.type === 'HDD') {
    return 'HDD 일반 100~200 MB/s';
  }
  if (drive.type === 'EXTERNAL_SSD') {
    if (drive.connectionType === 'thunderbolt' || ifaceUpper.includes('USB4')) {
      return 'NVMe/USB4 일반 500+ MB/s';
    }
    return '외장 SSD 일반 400~550+ MB/s';
  }
  if (drive.type === 'EXTERNAL_HDD') {
    return '외장 HDD 일반 100~180 MB/s';
  }
  if (drive.isUsb2 || /USB\s*2\.0/i.test(ifaceUpper)) {
    return 'USB 2.0 일반 25~40 MB/s';
  }
  return '표준 SI 단위 (1MB = 1,000,000B)';
}

/**
 * Resolves optimal sequential DMA probe chunk size (in logical sectors) matched to
 * C++/Rust MaximumTransferLength so syscall/IPC overhead does not throttle NVMe/SSD speeds.
 */
export function resolveMediaScanChunkSectors(
  drive: DiskDrive,
  methodId?: SpecializedScanMethodId,
  usbPolicy?: UsbSurfaceScanPolicy
): number {
  if (usbPolicy) {
    return Math.max(1, Math.min(4096, usbPolicy.chunkSectors));
  }
  const secBytes = Math.max(512, drive.hardwareSpecs?.logicalSectorSize || 512);
  const targetBytes =
    drive.type === 'NVMe' || methodId?.startsWith('nvme')
      ? 2 * 1024 * 1024 // 2 MiB (4096 x 512B) — matches DMA burst buffer for PCIe NVMe
      : drive.type === 'SSD' || methodId?.startsWith('ssd')
      ? 1024 * 1024 // 1 MiB (2048 x 512B) — saturates SATA III (~550 MB/s)
      : 512 * 1024; // 512 KiB (1024 x 512B) — balances HDD outer/inner track read speed & latency
  const computed = Math.max(128, Math.round(targetBytes / secBytes));
  return Math.min(4096, computed);
}

// ============================================================================
// High-Precision Surface Scan Thresholds, CRC32 & Coverage Estimation
// ============================================================================

export const DEFAULT_SURFACE_PRECISION_OPTIONS: SurfacePrecisionOptions = {
  precisionLevel: 'multi_point',
  subSamplesPerBlock: 3,
  anomalyReVerifyRetries: 2,
  enableBinaryDrilldown: true,
  enableCrcStabilityCheck: false,
  autoSyncResolution: true
};

export interface EffectiveLatencyThresholds {
  goodMs: number;
  slowMs: number;
  criticalMs: number;
}

export function resolveEffectiveLatencyThresholds(
  _drive: DiskDrive,
  methodId: SpecializedScanMethodId,
  usbPolicy?: UsbSurfaceScanPolicy,
  precisionOptions?: SurfacePrecisionOptions
): EffectiveLatencyThresholds {
  const methodDef = SCAN_METHOD_DEFINITIONS[methodId];
  const baseSlow = usbPolicy?.slowThresholdMs ?? methodDef?.slowThresholdMs ?? 150;
  const baseCrit = usbPolicy?.criticalThresholdMs ?? methodDef?.criticalThresholdMs ?? 500;

  const slowMs = Math.max(
    2,
    typeof precisionOptions?.slowThresholdOverrideMs === 'number' &&
      Number.isFinite(precisionOptions.slowThresholdOverrideMs) &&
      precisionOptions.slowThresholdOverrideMs >= 2
      ? Math.round(precisionOptions.slowThresholdOverrideMs)
      : baseSlow
  );

  const rawCrit =
    typeof precisionOptions?.criticalThresholdOverrideMs === 'number' &&
    Number.isFinite(precisionOptions.criticalThresholdOverrideMs) &&
    precisionOptions.criticalThresholdOverrideMs > slowMs
      ? Math.round(precisionOptions.criticalThresholdOverrideMs)
      : baseCrit;

  const criticalMs = Math.max(slowMs + 5, rawCrit);
  const goodMs = Math.max(1, Math.min(20, Math.round(slowMs * 0.25)));

  return { goodMs, slowMs, criticalMs };
}

export function classifyLatencyWithThresholds(
  latencyMs: number,
  thresholds: EffectiveLatencyThresholds
): 'good' | 'normal' | 'slow' | 'critical' {
  if (latencyMs < thresholds.goodMs) return 'good';
  if (latencyMs < thresholds.slowMs) return 'normal';
  if (latencyMs < thresholds.criticalMs) return 'slow';
  return 'critical';
}

const IEEE_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeBufferCrc32Hex(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = IEEE_CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export interface SurfaceCoverageEstimate {
  targetSectors: number;
  estimatedReadSectors: number;
  coveragePercent: number;
  estimatedReadBytes: number;
  estimatedSeconds: number;
  isFullSurface: boolean;
}

export function estimateSurfaceCoverageMetrics(
  drive: DiskDrive,
  totalBlocks: number,
  precisionOptions: SurfacePrecisionOptions,
  usbPolicy?: UsbSurfaceScanPolicy,
  customRange?: { startLba?: number; endLba?: number }
): SurfaceCoverageEstimate {
  const safeTotalSectors = Math.max(1, drive.totalSectors || 1);
  const startLba = Math.max(0, Math.min(safeTotalSectors - 1, customRange?.startLba ?? 0));
  const endLba = Math.max(startLba, Math.min(safeTotalSectors - 1, customRange?.endLba ?? safeTotalSectors - 1));
  const targetSectors = Math.max(1, endLba - startLba + 1);
  const secBytes = drive.hardwareSpecs?.logicalSectorSize || 512;

  const isFullSurface = precisionOptions.precisionLevel === 'full_surface';
  const chunkSectors = resolveMediaScanChunkSectors(drive, undefined, usbPolicy);
  const samples =
    precisionOptions.precisionLevel === 'exhaustive_drill'
      ? Math.max(3, precisionOptions.subSamplesPerBlock)
      : precisionOptions.precisionLevel === 'multi_point'
      ? Math.max(1, precisionOptions.subSamplesPerBlock)
      : 1;

  const estimatedReadSectors = isFullSurface
    ? targetSectors
    : Math.min(targetSectors, Math.max(1, totalBlocks) * samples * chunkSectors);

  const coveragePercent = Math.min(100, Number(((estimatedReadSectors / targetSectors) * 100).toFixed(4)));
  const estimatedReadBytes = estimatedReadSectors * secBytes;

  const sustainedMbPerSec =
    drive.type === 'NVMe'
      ? 1800
      : drive.type === 'SSD'
      ? 450
      : drive.type === 'USB'
      ? 75
      : 145; // Typical 1TB+ HDD average sequential throughput (~145 MB/s)

  const readSeconds = estimatedReadBytes / BYTES_PER_DECIMAL_MB / sustainedMbPerSec;
  const seekOverheadPerProbeSec =
    drive.type === 'NVMe' || drive.type === 'SSD'
      ? 0.0004
      : drive.type === 'USB'
      ? 0.004
      : 0.008;
  const seekSeconds = isFullSurface
    ? 0
    : Math.max(1, totalBlocks) * samples * seekOverheadPerProbeSec;

  const estimatedSeconds = Math.max(1, Math.round(readSeconds + seekSeconds));

  return {
    targetSectors,
    estimatedReadSectors,
    coveragePercent,
    estimatedReadBytes,
    estimatedSeconds,
    isFullSurface
  };
}
