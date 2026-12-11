import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdaptiveScanTracker,
  BYTES_PER_SI_MB,
  computeSiThroughputMbSec,
  computeWeightedThroughputMbSec,
  formatScanDuration
} from '../src/utils/scanSpeedAndEta';

describe('SI Decimal Disk Throughput & AdaptiveScanTracker ETA Engine', () => {
  it('computes exact SI decimal MB/s and resists outliers via weighted harmonic averaging', () => {
    assert.equal(BYTES_PER_SI_MB, 1_000_000);
    assert.equal(computeSiThroughputMbSec(1_000_000, 1000), 1.0);
    assert.equal(computeSiThroughputMbSec(500_000_000, 1000), 500.0);
    assert.equal(computeSiThroughputMbSec(0, 100), 0);
    assert.equal(computeSiThroughputMbSec(1024, -5), 0);

    // Byte+elapsed pair aggregation uses exact sum(bytes) / sum(elapsedMs)
    const exactWeighted = computeWeightedThroughputMbSec([
      { bytesTransferred: 100_000_000, elapsedMs: 500 },
      { bytesTransferred: 100_000_000, elapsedMs: 1500 }
    ]);
    assert.equal(exactWeighted, 100.0);

    // Throughput-only samples use weighted harmonic mean rather than arithmetic inflation
    // Two equal-weight samples at 100 MB/s and 900 MB/s -> harmonic mean = 180 MB/s (vs 500 arithmetic)
    const harmonic = computeWeightedThroughputMbSec([
      { throughputMbSec: 100, weight: 1 },
      { throughputMbSec: 900, weight: 1 }
    ]);
    assert.equal(harmonic, 180.0);
  });

  it('excludes user pauses and OS/tab sleep gaps from active elapsed, speed, and ETA', () => {
    let now = 1_000;
    const tracker = new AdaptiveScanTracker({ nowFn: () => now, windowMs: 3000, pauseGapThresholdMs: 1200 });

    // 4 steady samples over 1.2s at ~200 MB/s (40 MB per 200ms)
    for (let i = 0; i < 6; i++) {
      now += 200;
      tracker.recordIoSample(40_000_000, 200, now);
      tracker.updateProgress({
        completedUnits: (i + 1) * 10,
        totalUnits: 100,
        scannedBytes: (i + 1) * 40_000_000,
        totalTargetBytes: 400_000_000,
        byteLinearStage: true,
        timestampMs: now
      });
    }

    const beforePause = tracker.getSnapshot(now);
    assert.equal(beforePause.activeElapsedSec, 1);
    assert.ok(beforePause.speedMbSec >= 180 && beforePause.speedMbSec <= 220, `unexpected speed ${beforePause.speedMbSec}`);

    // Pause for 15 seconds: active elapsed & window speed must remain intact
    tracker.setPaused(true, now);
    now += 15_000;
    const duringPause = tracker.getSnapshot(now);
    assert.equal(duringPause.activeElapsedMs, beforePause.activeElapsedMs);

    tracker.setPaused(false, now);
    now += 200;
    tracker.recordIoSample(40_000_000, 200, now);
    const afterResume = tracker.updateProgress({
      completedUnits: 70,
      totalUnits: 100,
      scannedBytes: 280_000_000,
      totalTargetBytes: 400_000_000,
      byteLinearStage: true,
      timestampMs: now
    });
    assert.ok(afterResume.activeElapsedMs < 2_000, `pause leaked into activeElapsedMs: ${afterResume.activeElapsedMs}`);
    assert.ok(afterResume.speedMbSec >= 160, `speed collapsed after pause: ${afterResume.speedMbSec}`);

    // Unannounced 6,000ms OS sleep jump (>5000ms clamp & >1200ms window reset)
    now += 6_000;
    tracker.recordIoSample(40_000_000, 200, now);
    const afterSleep = tracker.updateProgress({
      completedUnits: 80,
      totalUnits: 100,
      scannedBytes: 320_000_000,
      totalTargetBytes: 400_000_000,
      byteLinearStage: true,
      timestampMs: now
    });
    assert.ok(afterSleep.activeElapsedMs < 2_500, `sleep jump leaked into activeElapsedMs: ${afterSleep.activeElapsedMs}`);
    assert.ok(afterSleep.speedMbSec >= 150, `sleep gap distorted speed: ${afterSleep.speedMbSec}`);
  });

  it('gates ETA during initial warmup, blends byte+unit factors, and returns 0 on completion', () => {
    let now = 5_000;
    const tracker = new AdaptiveScanTracker({ nowFn: () => now });

    // First sample at 0ms elapsed & <2% progress -> warmup gating returns null ETA
    tracker.recordIoSample(1_000_000, 10, now);
    const initial = tracker.updateProgress({
      percent: 1,
      completedUnits: 1,
      totalUnits: 100,
      scannedBytes: 1_000_000,
      totalTargetBytes: 100_000_000,
      byteLinearStage: true,
      timestampMs: now
    });
    assert.equal(initial.etaSeconds, null);

    // Advance steadily: 10 MB every 200ms = 50 MB/s over 1,000 MB total (~20s total)
    for (let i = 1; i <= 5; i++) {
      now += 200;
      tracker.recordIoSample(10_000_000, 200, now);
      tracker.updateProgress({
        percent: i * 1,
        completedUnits: i * 10,
        totalUnits: 1000,
        scannedBytes: i * 10_000_000,
        totalTargetBytes: 1_000_000_000,
        byteLinearStage: true,
        timestampMs: now
      });
    }

    const warmed = tracker.getSnapshot(now);
    assert.ok(warmed.etaSeconds !== null && warmed.etaSeconds >= 10 && warmed.etaSeconds <= 30, `unexpected warmed ETA: ${warmed.etaSeconds}`);

    // Completing units/percent must immediately yield 0
    now += 200;
    const completed = tracker.updateProgress({
      percent: 100,
      completedUnits: 1000,
      totalUnits: 1000,
      scannedBytes: 1_000_000_000,
      totalTargetBytes: 1_000_000_000,
      timestampMs: now
    });
    assert.equal(completed.etaSeconds, 0);
  });

  it('handles stage transitions cleanly and damps isolated slowdown spikes via hysteresis', () => {
    let now = 10_000;
    const tracker = new AdaptiveScanTracker({ nowFn: () => now });

    // Stage 1: metadata parse
    for (let i = 0; i < 4; i++) {
      now += 250;
      tracker.recordIoSample(25_000_000, 250, now);
      tracker.updateProgress({
        stageKey: 'ntfs_mft',
        completedUnits: (i + 1) * 25,
        totalUnits: 1000,
        scannedBytes: (i + 1) * 25_000_000,
        totalTargetBytes: 2_000_000_000,
        byteLinearStage: false,
        timestampMs: now
      });
    }
    const beforeStageSwitch = tracker.getSnapshot(now);
    assert.ok(beforeStageSwitch.etaSeconds !== null && beforeStageSwitch.etaSeconds > 0);

    // Stage 2: linear carving rebase + establish steady baseline ETA
    for (let i = 0; i < 4; i++) {
      now += 250;
      tracker.recordIoSample(25_000_000, 250, now);
      tracker.updateProgress({
        stageKey: 'unallocated_carve',
        completedUnits: 100 + (i + 1) * 25,
        totalUnits: 1000,
        scannedBytes: 100_000_000 + (i + 1) * 25_000_000,
        totalTargetBytes: 2_000_000_000,
        byteLinearStage: true,
        timestampMs: now
      });
    }
    const baseline = tracker.getSnapshot(now);
    assert.ok(baseline.etaSeconds !== null && baseline.etaSeconds > 5);

    // Single isolated bad-sector stall (10x slower for 1 tick): hysteresis should keep ETA rise bounded
    now += 500;
    tracker.recordIoSample(1_000_000, 500, now);
    const singleSpike = tracker.updateProgress({
      stageKey: 'unallocated_carve',
      completedUnits: 201,
      totalUnits: 1000,
      scannedBytes: 201_000_000,
      totalTargetBytes: 2_000_000_000,
      byteLinearStage: true,
      timestampMs: now
    });
    assert.ok(
      singleSpike.etaSeconds !== null && singleSpike.etaSeconds < baseline.etaSeconds! * 1.35,
      `isolated spike inflated ETA too sharply: baseline=${baseline.etaSeconds}, spike=${singleSpike.etaSeconds}`
    );

    // Sustained slowdown for 3 more ticks (>=3 slowdownStreak): ETA should respond upward meaningfully
    let sustained = singleSpike;
    for (let k = 0; k < 4; k++) {
      now += 500;
      tracker.recordIoSample(1_000_000, 500, now);
      sustained = tracker.updateProgress({
        stageKey: 'unallocated_carve',
        completedUnits: 202 + k,
        totalUnits: 1000,
        scannedBytes: (202 + k) * 1_000_000,
        totalTargetBytes: 2_000_000_000,
        byteLinearStage: true,
        timestampMs: now
      });
    }
    assert.ok(
      sustained.etaSeconds !== null && sustained.etaSeconds > singleSpike.etaSeconds!,
      `sustained slowdown failed to raise ETA: spike=${singleSpike.etaSeconds}, sustained=${sustained.etaSeconds}`
    );
  });

  it('restores checkpoint state accurately and formats ko/en durations', () => {
    let now = 50_000;
    const tracker = new AdaptiveScanTracker({ nowFn: () => now });
    tracker.seedCheckpoint({
      activeElapsedSec: 120,
      speedMbPerSec: 250,
      completedUnits: 500,
      totalUnits: 1000,
      scannedBytes: 30_000_000_000,
      totalTargetBytes: 60_000_000_000,
      timestampMs: now
    });

    const snap = tracker.getSnapshot(now);
    assert.equal(snap.activeElapsedSec, 120);
    assert.equal(snap.speedMbSec, 250);
    assert.equal(snap.scannedBytes, 30_000_000_000);
    assert.ok(snap.etaSeconds !== null && snap.etaSeconds >= 100 && snap.etaSeconds <= 140);

    assert.equal(formatScanDuration(0, 'ko'), '0초');
    assert.equal(formatScanDuration(45, 'ko'), '45초');
    assert.equal(formatScanDuration(125, 'ko'), '2분 5초');
    assert.equal(formatScanDuration(3665, 'ko'), '1시간 1분 5초');
    assert.equal(formatScanDuration(3665, 'en'), '1h 1m 5s');
  });
});
