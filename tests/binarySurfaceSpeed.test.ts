/**
 * @file binarySurfaceSpeed.test.ts
 * @brief Surface scan throughput calculation & media DMA chunk sizing unit tests:
 *        - Verifies removal of legacy 50us latency clamp (1,250 MB/s cap)
 *        - Verifies NVMe / SATA SSD / HDD media-matched DMA burst chunk sector counts (512e & 4Kn)
 *        - Verifies USB policy chunk override and bad/invalid I/O zero-throughput guards
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DiskDrive, UsbSurfaceScanPolicy } from '../src/types';
import {
  BYTES_PER_DECIMAL_MB,
  computeBatchWeightedThroughputMbSec,
  computeThroughputMbSec,
  DEFAULT_SURFACE_PRECISION_OPTIONS,
  estimateSurfaceCoverageMetrics,
  resolveMediaScanChunkSectors,
  resolveTypicalSpeedBandLabel
} from '../src/utils/nativeDriveEngine';

function makeTestDrive(
  type: DiskDrive['type'],
  logicalSectorSize = 512,
  totalSectors = 2_000_000_000
): DiskDrive {
  return {
    id: `drive-tauri-physical-0-${type.toLowerCase()}`,
    name: `Test ${type}`,
    model: `Test ${type} Drive`,
    serialNumber: 'SN-SPEED-TEST',
    firmware: '1.0',
    type,
    capacityGb: 1000,
    totalSectors,
    interface: type === 'NVMe' ? 'PCIe 4.0 x4' : 'SATA III',
    healthScore: 100,
    temperatureC: 36,
    powerOnHours: 100,
    smartAttributes: [],
    hardwareSpecs: {
      vendorName: 'Test',
      modelNumber: `Test-${type}`,
      serialNumber: 'SN-SPEED-TEST',
      firmwareRevision: '1.0',
      busType: type === 'NVMe' ? 'NVMe' : type === 'USB' ? 'USB' : 'SATA',
      busInterfaceSpeed: type === 'NVMe' ? '64 Gbps' : '6 Gbps',
      formFactor: 'M.2 / 2.5"',
      totalCapacityBytes: totalSectors * logicalSectorSize,
      totalCapacityGb: 1000,
      totalLbaSectors: totalSectors,
      logicalSectorSize,
      physicalSectorSize: Math.max(logicalSectorSize, 4096),
      isAdvancedFormat: logicalSectorSize >= 4096,
      partitionStyle: 'GPT (GUID Partition Table)',
      alignmentStatus: 'Aligned (4K sector boundary)',
      mediaType: type === 'HDD' ? 'Mechanical HDD (Magnetic Platter)' : type === 'USB' ? 'Flash Memory Card / USB BOT' : 'SSD (Non-Volatile NAND Flash)',
      rotationalSpeedRpm: type === 'HDD' ? 7200 : null,
      trimSupported: type !== 'HDD',
      trimActive: type !== 'HDD',
      smartSupported: true,
      smartActive: true,
      ncqSupported: true,
      queueDepth: type === 'NVMe' ? 64 : 32,
      volatileWriteCache: true,
      writeCacheFlushSupported: true,
      readLookAheadSupported: true,
      apmAamSupported: false,
      hostReadsTb: null,
      hostWritesTb: null,
      percentageUsed: null,
      availableSparePercent: null,
      powerOnHours: 100,
      powerCycles: 10,
      unsafeShutdowns: 0,
      mediaErrors: 0,
      currentTempC: 36,
      maxTempRecordedC: 42,
      warningTempThresholdC: 70,
      measuredKernelLatencyUs: null,
      measuredSequentialReadMbSec: null,
      measuredSequentialWriteMbSec: null,
      measuredRandom4kReadIops: null,
      probeTimestamp: Date.now(),
      probeMethod: 'Tauri Desktop Native IPC',
      partitions: []
    }
  };
}

describe('Surface Scan Speed & Chunk Sizing Audit', () => {
  it('computes SI decimal MB/s (1,000,000 bytes/s) aligned with HDD, SATA2, SATA3, and NVMe specs', () => {
    assert.equal(BYTES_PER_DECIMAL_MB, 1_000_000);
    // NVMe (500+ MB/s): 2 MiB read in 0.400 ms = 5,242.9 SI MB/s; 2,000,000 bytes in 0.400 ms = 5,000.0 SI MB/s
    assert.equal(computeThroughputMbSec(2 * 1024 * 1024, 0.4), 5242.9);
    assert.equal(computeThroughputMbSec(2_000_000, 0.4), 5000);
    // 64 KiB read in 0.010 ms = 6,553.6 SI MB/s (no 50us / 1,250 MB/s legacy clamp)
    assert.equal(computeThroughputMbSec(64 * 1024, 0.01), 6553.6);
    // SATA3 (400~550 MB/s): 1 MiB read in 2.0 ms = 524.3 SI MB/s (vs 500.0 binary MiB/s)
    assert.equal(computeThroughputMbSec(1024 * 1024, 2.0), 524.3);
    // SATA2 (200~250 MB/s): 1 MiB read in 4.5 ms = 233.0 SI MB/s
    assert.equal(computeThroughputMbSec(1024 * 1024, 4.5), 233);
    // HDD (100~200 MB/s): 512 KiB read in 3.0 ms = 174.8 SI MB/s; 1,000,000 bytes in 6.25 ms = 160.0 SI MB/s
    assert.equal(computeThroughputMbSec(512 * 1024, 3.0), 174.8);
    assert.equal(computeThroughputMbSec(1_000_000, 6.25), 160);
  });

  it('guards bad/negative latencies and zero bytes cleanly', () => {
    assert.equal(computeThroughputMbSec(2 * 1024 * 1024, -1), 0);
    assert.equal(computeThroughputMbSec(0, 1.0), 0);
    assert.equal(computeThroughputMbSec(Number.NaN, 1.0), 0);
    assert.equal(computeThroughputMbSec(4096, Number.POSITIVE_INFINITY), 0);
  });

  it('labels standard interface speed bands for HDD, SATA2, SATA3, and NVMe', () => {
    const hdd = makeTestDrive('HDD');
    const sata3 = makeTestDrive('SSD');
    const sata2 = makeTestDrive('SSD');
    sata2.interface = 'SATA II 3Gbps';
    const nvme = makeTestDrive('NVMe');

    assert.match(resolveTypicalSpeedBandLabel(hdd), /100~200 MB\/s/);
    assert.match(resolveTypicalSpeedBandLabel(sata2), /200~250 MB\/s/);
    assert.match(resolveTypicalSpeedBandLabel(sata3), /400~550 MB\/s/);
    assert.match(resolveTypicalSpeedBandLabel(nvme), /500\+ MB\/s/);
  });

  it('selects media-matched DMA burst chunk sizes for NVMe (2MiB), SSD (1MiB), and HDD (512KiB) on 512B and 4Kn drives', () => {
    const nvme512 = makeTestDrive('NVMe', 512);
    const ssd512 = makeTestDrive('SSD', 512);
    const hdd512 = makeTestDrive('HDD', 512);

    assert.equal(resolveMediaScanChunkSectors(nvme512), 4096); // 2 MiB
    assert.equal(resolveMediaScanChunkSectors(ssd512), 2048); // 1 MiB
    assert.equal(resolveMediaScanChunkSectors(hdd512), 1024); // 512 KiB

    // 4Kn native 4096-byte sectors should scale byte volume proportionally instead of multiplying by 8x
    const nvme4k = makeTestDrive('NVMe', 4096);
    const hdd4k = makeTestDrive('HDD', 4096);
    assert.equal(resolveMediaScanChunkSectors(nvme4k), 512); // 512 * 4096 = 2 MiB
    assert.equal(resolveMediaScanChunkSectors(hdd4k), 128); // 128 * 4096 = 512 KiB
  });

  it('honors USB scan policy chunkSectors override when supplied', () => {
    const usbDrive = makeTestDrive('USB', 512);
    const usbPolicy: UsbSurfaceScanPolicy = {
      profileKey: 'usb3_bot_flash',
      profileName: 'USB 3.0 BOT Flash',
      generation: 'usb_3_0_gen1',
      generationLabel: 'USB 3.0 / 3.2 Gen1 (5 Gbps)',
      transport: 'BOT',
      deviceClass: 'flash_thumb',
      deviceClassLabel: 'USB Flash Drive',
      methodId: 'usb_bot_jitter_filter',
      chunkKb: 128,
      chunkSectors: 256,
      batchSize: 4,
      slowThresholdMs: 120,
      criticalThresholdMs: 400,
      ioTimeoutMs: 5000,
      maxRetries: 1,
      retryDelayMs: 30,
      cooldownEveryNBlocks: 0,
      cooldownMs: 0,
      thermalCapC: 65,
      rationale: 'Unit test'
    };

    assert.equal(resolveMediaScanChunkSectors(usbDrive, 'usb_bot_jitter_filter', usbPolicy), 256);
  });

  it('reflects media chunk sizing in surface coverage estimation metrics', () => {
    const nvme = makeTestDrive('NVMe', 512, 1_000_000_000);
    const estimate = estimateSurfaceCoverageMetrics(nvme, 1000, DEFAULT_SURFACE_PRECISION_OPTIONS);
    // 1000 blocks * 3 sub-samples * 4096 sectors = 12,288,000 sectors
    assert.equal(estimate.estimatedReadSectors, 12_288_000);
    assert.equal(estimate.isFullSurface, false);
  });

  it('prevents isolated TRIM/DRAM zero-latency cache hits from spiking batch throughput averages', () => {
    const oneMib = 1024 * 1024;
    // 7 normal SATA3 1 MiB reads (~2.1 ms each = ~499.3 MB/s) + 1 TRIM/DRAM hit (0.03 ms = 34,952.5 MB/s)
    const exactSamples = [
      ...Array.from({ length: 7 }, () => ({ bytesTransferred: oneMib, elapsedMs: 2.1 })),
      { bytesTransferred: oneMib, elapsedMs: 0.03 }
    ];
    // Total bytes = 8 MiB (8,388,608 B), total elapsed = 14.73 ms -> 569.5 SI MB/s (NOT 4,800+ MB/s arithmetic mean)
    const exactBatchSpeed = computeBatchWeightedThroughputMbSec(exactSamples);
    assert.equal(exactBatchSpeed, 569.5);
    assert.ok(exactBatchSpeed < 600, 'SATA3 batch speed must remain within physical bus bounds');

    // Harmonic fallback when only throughputMbSec + weight are available
    const fallbackSamples = [
      ...Array.from({ length: 7 }, () => ({ throughputMbSec: 500.0, weight: 2048 })),
      { throughputMbSec: 30000.0, weight: 2048 }
    ];
    const fallbackBatchSpeed = computeBatchWeightedThroughputMbSec(fallbackSamples);
    assert.equal(fallbackBatchSpeed, 570.1);
  });
});
