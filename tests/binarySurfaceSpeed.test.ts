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
  computeThroughputMbSec,
  DEFAULT_SURFACE_PRECISION_OPTIONS,
  estimateSurfaceCoverageMetrics,
  resolveMediaScanChunkSectors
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
  it('computes high-speed NVMe throughput accurately without legacy 50us (1,250 MB/s) cap', () => {
    // 2 MiB read in 0.400 ms = 5,000.0 MiB/s
    assert.equal(computeThroughputMbSec(2 * 1024 * 1024, 0.4), 5000);
    // 64 KiB read in 0.010 ms = 6,250.0 MiB/s (previously capped at 1,250.0 MB/s by 0.05ms floor)
    assert.equal(computeThroughputMbSec(64 * 1024, 0.01), 6250);
    // 512 KiB read in 2.5 ms = 200.0 MiB/s (typical HDD sequential outer track)
    assert.equal(computeThroughputMbSec(512 * 1024, 2.5), 200);
  });

  it('guards bad/negative latencies and zero bytes cleanly', () => {
    assert.equal(computeThroughputMbSec(2 * 1024 * 1024, -1), 0);
    assert.equal(computeThroughputMbSec(0, 1.0), 0);
    assert.equal(computeThroughputMbSec(Number.NaN, 1.0), 0);
    assert.equal(computeThroughputMbSec(4096, Number.POSITIVE_INFINITY), 0);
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
});
