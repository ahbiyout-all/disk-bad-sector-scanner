/**
 * @file scanSpeedAndEta.ts
 * @brief Surface-scan-calibrated SI decimal disk throughput meter (1 MB/s = 1,000,000 B/s)
 *        and pause-immune, multi-factor EWMA + byte/stage-aware ETA estimator for all
 *        scanning, searching, tracing, carving, and cloning workflows.
 * @license Apache-2.0
 */

/**
 * Standard decimal megabyte (1,000,000 bytes/sec = SI MB/s), matching
 * Surface Scan telemetry, HDD/SATA/NVMe vendor specs, and storage benchmarks.
 */
export const BYTES_PER_SI_MB = 1_000_000;

export interface WeightedSpeedSample {
  throughputMbSec?: number | null;
  bytesTransferred?: number;
  elapsedMs?: number;
  weight?: number;
}

/**
 * Computes physical throughput in SI decimal MB/s (1,000,000 B/s).
 * Returns 0 when bytes or latency are invalid or zero-bytes transferred.
 */
export function computeSiThroughputMbSec(
  bytesTransferred: number,
  latencyMs: number,
  minLatencyFloorMs = 0.001
): number {
  if (!Number.isFinite(bytesTransferred) || bytesTransferred <= 0) return 0;
  if (!Number.isFinite(latencyMs) || latencyMs < 0) return 0;
  const safeMs = Math.max(minLatencyFloorMs, latencyMs);
  return Number(((bytesTransferred / BYTES_PER_SI_MB) / (safeMs / 1000)).toFixed(1));
}

/**
 * Computes physically accurate aggregate SI MB/s throughput across batches or blocks.
 * Uses exact `sum(bytes) / sum(ioMs)` when byte/latency pairs are available, or
 * weighted harmonic averaging otherwise so zero-latency cache/TRIM hits cannot inflate speed.
 */
export function computeWeightedThroughputMbSec(samples: WeightedSpeedSample[]): number {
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
    return computeSiThroughputMbSec(exactBytes, exactMs);
  }
  if (weightedNumer > 0 && weightedDenom > 0) {
    return Number((weightedNumer / weightedDenom).toFixed(1));
  }
  return 0;
}

export function formatScanDuration(totalSec: number, locale: 'ko' | 'en' = 'ko'): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) {
    return locale === 'en' ? '0s' : '0초';
  }
  const rounded = Math.max(0, Math.round(totalSec));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (locale === 'en') {
    if (h > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }
  if (h > 0) return `${h}시간 ${m}분 ${s}초`;
  if (m > 0) return `${m}분 ${s}초`;
  return `${s}초`;
}

export interface AdaptiveScanTrackerOptions {
  /** Sliding window span in active milliseconds for instantaneous SI MB/s (default 3000ms). */
  windowMs?: number;
  /** Inter-sample gap threshold above which idle/sleep/pause time is excluded (default 1200ms). */
  pauseGapThresholdMs?: number;
  /** Optional hardware speed prior (SI MB/s) used only as a tiny initial blend before enough real samples exist. */
  initialSpeedPriorMbSec?: number;
  /** Clock provider for deterministic unit testing. */
  nowFn?: () => number;
}

export interface AdaptiveScanProgressInput {
  percent?: number;
  completedUnits?: number;
  totalUnits?: number;
  scannedBytes?: number;
  totalTargetBytes?: number;
  measuredSpeedMbSec?: number;
  stageKey?: string;
  /** Hint true when byte progress scales linearly with total remaining work (carving/cloning/surface sweep). */
  byteLinearStage?: boolean;
  timestampMs?: number;
}

export interface AdaptiveScanSnapshot {
  activeElapsedMs: number;
  activeElapsedSec: number;
  speedMbSec: number;
  rawWindowSpeedMbSec: number;
  unitsPerSec: number;
  scannedBytes: number;
  etaSeconds: number | null;
}

interface IoWindowSample {
  ts: number;
  bytes: number;
  ioMs: number;
}

function defaultClockMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Unified pause-immune disk throughput & multi-factor ETA tracker.
 * - Excludes user pauses & >1.2s OS/tab-sleep gaps from both active duration and rate math.
 * - Aggregates exact bytes / I/O time in a sliding window for true hardware SI MB/s.
 * - Blends windowed unit velocity + byte-throughput ETA + stage-transition dampening + hysteresis.
 */
export class AdaptiveScanTracker {
  private readonly windowMs: number;
  private readonly pauseGapThresholdMs: number;
  private readonly nowFn: () => number;
  private initialSpeedPriorMbSec: number;

  private started = false;
  private paused = false;
  private activeElapsedMs = 0;
  private lastClockTs = 0;

  private totalBytes = 0;
  private totalIoMs = 0;
  private lastIoTs = 0;
  private ioSamples: IoWindowSample[] = [];

  private ewmaSpeedMbSec = 0;
  private rawWindowSpeedMbSec = 0;
  private speedSampleCount = 0;

  private lastStageKey: string | undefined;
  private lastRateSampleActiveMs = 0;
  private lastRateUnits: number | undefined;
  private lastRatePct: number | undefined;
  private ewmaUnitsPerSec = 0;
  private ewmaPctPerSec = 0;

  private latestCompletedUnits: number | undefined;
  private latestTotalUnits: number | undefined;
  private latestPct: number | undefined;
  private latestScannedBytes = 0;
  private latestTotalTargetBytes: number | undefined;
  private byteLinearStage = false;

  private smoothedEtaSec: number | null = null;
  private slowdownStreak = 0;

  constructor(options: AdaptiveScanTrackerOptions = {}) {
    this.windowMs = Math.max(800, options.windowMs ?? 3000);
    this.pauseGapThresholdMs = Math.max(400, options.pauseGapThresholdMs ?? 1200);
    this.initialSpeedPriorMbSec =
      typeof options.initialSpeedPriorMbSec === 'number' && options.initialSpeedPriorMbSec > 0
        ? options.initialSpeedPriorMbSec
        : 0;
    this.nowFn = options.nowFn ?? defaultClockMs;
  }

  reset(initialSpeedPriorMbSec?: number): void {
    this.started = false;
    this.paused = false;
    this.activeElapsedMs = 0;
    this.lastClockTs = 0;
    this.totalBytes = 0;
    this.totalIoMs = 0;
    this.lastIoTs = 0;
    this.ioSamples = [];
    this.ewmaSpeedMbSec = 0;
    this.rawWindowSpeedMbSec = 0;
    this.speedSampleCount = 0;
    this.lastStageKey = undefined;
    this.lastRateSampleActiveMs = 0;
    this.lastRateUnits = undefined;
    this.lastRatePct = undefined;
    this.ewmaUnitsPerSec = 0;
    this.ewmaPctPerSec = 0;
    this.latestCompletedUnits = undefined;
    this.latestTotalUnits = undefined;
    this.latestPct = undefined;
    this.latestScannedBytes = 0;
    this.latestTotalTargetBytes = undefined;
    this.byteLinearStage = false;
    this.smoothedEtaSec = null;
    this.slowdownStreak = 0;
    if (initialSpeedPriorMbSec !== undefined) {
      this.initialSpeedPriorMbSec =
        Number.isFinite(initialSpeedPriorMbSec) && initialSpeedPriorMbSec > 0
          ? initialSpeedPriorMbSec
          : 0;
    }
  }

  seedCheckpoint(params: {
    activeElapsedSec?: number;
    speedMbPerSec?: number;
    completedUnits?: number;
    totalUnits?: number;
    scannedBytes?: number;
    totalTargetBytes?: number;
    timestampMs?: number;
  }): void {
    const now = params.timestampMs ?? this.nowFn();
    this.started = true;
    this.lastClockTs = now;
    if (typeof params.activeElapsedSec === 'number' && params.activeElapsedSec > 0) {
      this.activeElapsedMs = params.activeElapsedSec * 1000;
      this.lastRateSampleActiveMs = this.activeElapsedMs;
    }
    if (typeof params.speedMbPerSec === 'number' && params.speedMbPerSec > 0) {
      this.ewmaSpeedMbSec = params.speedMbPerSec;
      this.rawWindowSpeedMbSec = params.speedMbPerSec;
      this.speedSampleCount = 1;
    }
    if (typeof params.completedUnits === 'number' && params.completedUnits >= 0) {
      this.latestCompletedUnits = params.completedUnits;
      this.lastRateUnits = params.completedUnits;
      if (this.activeElapsedMs >= 1000 && params.completedUnits > 0) {
        this.ewmaUnitsPerSec = params.completedUnits / (this.activeElapsedMs / 1000);
      }
    }
    if (typeof params.totalUnits === 'number' && params.totalUnits > 0) {
      this.latestTotalUnits = params.totalUnits;
    }
    if (typeof params.scannedBytes === 'number' && params.scannedBytes > 0) {
      this.latestScannedBytes = params.scannedBytes;
      this.totalBytes = params.scannedBytes;
    }
    if (typeof params.totalTargetBytes === 'number' && params.totalTargetBytes > 0) {
      this.latestTotalTargetBytes = params.totalTargetBytes;
    }
  }

  private advanceClock(nowMs: number): void {
    if (!this.started) {
      this.started = true;
      this.lastClockTs = nowMs;
      return;
    }
    if (this.paused) {
      this.lastClockTs = nowMs;
      return;
    }
    const delta = Math.max(0, nowMs - this.lastClockTs);
    this.lastClockTs = nowMs;
    // Exclude abnormal UI suspension / OS sleep jumps while preserving normal polling gaps
    if (delta <= 5000) {
      this.activeElapsedMs += delta;
    } else {
      this.activeElapsedMs += 250;
    }
  }

  setPaused(paused: boolean, timestampMs?: number): void {
    const now = timestampMs ?? this.nowFn();
    this.advanceClock(now);
    this.paused = paused;
    if (!paused) {
      this.lastClockTs = now;
      this.lastIoTs = now;
      this.lastRateSampleActiveMs = this.activeElapsedMs;
    }
  }

  recordIoSample(bytesTransferred: number, ioMs: number, timestampMs?: number): void {
    const now = timestampMs ?? this.nowFn();
    this.advanceClock(now);
    if (!Number.isFinite(bytesTransferred) || bytesTransferred <= 0) return;
    const safeIoMs = Math.max(0.01, Number.isFinite(ioMs) ? ioMs : 0.01);

    this.totalBytes += bytesTransferred;
    this.totalIoMs += safeIoMs;
    if (this.totalBytes > this.latestScannedBytes) {
      this.latestScannedBytes = this.totalBytes;
    }

    // Clear stale window if there was a pause/idle gap
    if (this.lastIoTs > 0 && now - this.lastIoTs > this.pauseGapThresholdMs) {
      this.ioSamples = [];
    }
    this.lastIoTs = now;

    this.ioSamples.push({ ts: now, bytes: bytesTransferred, ioMs: safeIoMs });
    const cutoff = now - this.windowMs;
    while (this.ioSamples.length > 160 || (this.ioSamples.length > 1 && this.ioSamples[0].ts < cutoff)) {
      this.ioSamples.shift();
    }

    const windowMbSec = this.computeCurrentWindowSpeed(now);
    if (windowMbSec > 0) {
      this.rawWindowSpeedMbSec = windowMbSec;
      this.updateEwmaSpeed(windowMbSec);
    }
  }

  private computeCurrentWindowSpeed(nowMs: number): number {
    if (this.ioSamples.length === 0) return 0;
    const cutoff = nowMs - this.windowMs;
    let startIdx = 0;
    for (let i = 0; i < this.ioSamples.length; i++) {
      if (this.ioSamples[i].ts < cutoff) {
        startIdx = i + 1;
        continue;
      }
      if (i > startIdx && this.ioSamples[i].ts - this.ioSamples[i - 1].ts > this.pauseGapThresholdMs) {
        startIdx = i;
      }
    }
    const active = this.ioSamples.slice(startIdx);
    if (active.length === 0) return 0;
    if (active.length === 1) {
      return computeSiThroughputMbSec(active[0].bytes, Math.max(2, active[0].ioMs));
    }

    let bytesSum = 0;
    let spanMs = Math.max(0.5, active[0].ioMs);
    for (let i = 0; i < active.length; i++) {
      bytesSum += active[i].bytes;
      if (i > 0) {
        const dt = Math.max(0, active[i].ts - active[i - 1].ts);
        // Use real wall spacing when continuous, otherwise sum measured IO latencies
        spanMs += dt <= 800 ? Math.max(dt, active[i].ioMs * 0.5) : active[i].ioMs;
      }
    }
    return computeSiThroughputMbSec(bytesSum, Math.max(1, spanMs));
  }

  private updateEwmaSpeed(sampleMbSec: number): void {
    if (!Number.isFinite(sampleMbSec) || sampleMbSec <= 0) return;
    this.speedSampleCount += 1;
    if (this.ewmaSpeedMbSec <= 0) {
      this.ewmaSpeedMbSec = sampleMbSec;
      return;
    }
    // Faster convergence during first 5 samples, steady damping afterward
    const alpha = this.speedSampleCount <= 5 ? 0.52 : 0.34;
    this.ewmaSpeedMbSec = Number((this.ewmaSpeedMbSec * (1 - alpha) + sampleMbSec * alpha).toFixed(1));
  }

  updateProgress(input: AdaptiveScanProgressInput): AdaptiveScanSnapshot {
    const now = input.timestampMs ?? this.nowFn();
    this.advanceClock(now);

    if (input.stageKey && input.stageKey !== this.lastStageKey) {
      // Phase transition (e.g. header -> MFT -> raw carving): rebase unit/pct velocity cleanly
      this.lastStageKey = input.stageKey;
      this.lastRateSampleActiveMs = this.activeElapsedMs;
      this.lastRateUnits = input.completedUnits;
      this.lastRatePct = input.percent;
      this.ewmaUnitsPerSec = this.ewmaUnitsPerSec > 0 ? this.ewmaUnitsPerSec * 0.35 : 0;
      this.ewmaPctPerSec = this.ewmaPctPerSec > 0 ? this.ewmaPctPerSec * 0.35 : 0;
      this.slowdownStreak = 0;
    }

    if (typeof input.byteLinearStage === 'boolean') {
      this.byteLinearStage = input.byteLinearStage;
    }
    if (typeof input.totalTargetBytes === 'number' && input.totalTargetBytes > 0) {
      this.latestTotalTargetBytes = input.totalTargetBytes;
    }
    if (typeof input.scannedBytes === 'number' && input.scannedBytes >= 0) {
      this.latestScannedBytes = Math.max(this.latestScannedBytes, input.scannedBytes);
    }
    if (typeof input.totalUnits === 'number' && input.totalUnits > 0) {
      this.latestTotalUnits = input.totalUnits;
    }
    if (typeof input.completedUnits === 'number' && input.completedUnits >= 0) {
      this.latestCompletedUnits = input.completedUnits;
    }
    if (typeof input.percent === 'number' && Number.isFinite(input.percent)) {
      this.latestPct = Math.max(0, Math.min(100, input.percent));
    }

    if (typeof input.measuredSpeedMbSec === 'number' && input.measuredSpeedMbSec > 0) {
      this.rawWindowSpeedMbSec = Number(input.measuredSpeedMbSec.toFixed(1));
      this.updateEwmaSpeed(input.measuredSpeedMbSec);
    }

    // Update windowed unit & percent velocities when meaningful active time or unit delta elapsed
    const dtActiveMs = this.activeElapsedMs - this.lastRateSampleActiveMs;
    const unitDelta =
      this.latestCompletedUnits !== undefined && this.lastRateUnits !== undefined
        ? this.latestCompletedUnits - this.lastRateUnits
        : 0;
    const pctDelta =
      this.latestPct !== undefined && this.lastRatePct !== undefined
        ? this.latestPct - this.lastRatePct
        : 0;

    if (dtActiveMs >= 200 || (dtActiveMs >= 50 && (unitDelta > 0 || pctDelta >= 0.5))) {
      const dtSec = Math.max(0.05, dtActiveMs / 1000);
      if (this.latestCompletedUnits !== undefined) {
        if (this.lastRateUnits !== undefined && unitDelta > 0) {
          const instUnitRate = unitDelta / dtSec;
          this.ewmaUnitsPerSec =
            this.ewmaUnitsPerSec > 0
              ? this.ewmaUnitsPerSec * 0.65 + instUnitRate * 0.35
              : instUnitRate;
        }
        this.lastRateUnits = this.latestCompletedUnits;
      }
      if (this.latestPct !== undefined) {
        if (this.lastRatePct !== undefined && pctDelta > 0) {
          const instPctRate = pctDelta / dtSec;
          this.ewmaPctPerSec =
            this.ewmaPctPerSec > 0
              ? this.ewmaPctPerSec * 0.65 + instPctRate * 0.35
              : instPctRate;
        }
        this.lastRatePct = this.latestPct;
      }
      this.lastRateSampleActiveMs = this.activeElapsedMs;
    } else {
      if (this.lastRateUnits === undefined && this.latestCompletedUnits !== undefined) {
        this.lastRateUnits = this.latestCompletedUnits;
      }
      if (this.lastRatePct === undefined && this.latestPct !== undefined) {
        this.lastRatePct = this.latestPct;
      }
    }

    return this.getSnapshot(now);
  }

  private computeRawEtaSeconds(): number | null {
    const pct = this.latestPct;
    const totalU = this.latestTotalUnits;
    const doneU = this.latestCompletedUnits;

    if (
      (pct !== undefined && pct >= 100) ||
      (totalU !== undefined && totalU > 0 && doneU !== undefined && doneU >= totalU)
    ) {
      return 0;
    }

    const activeSec = this.activeElapsedMs / 1000;
    const hasWarmup =
      activeSec >= 0.45 ||
      (pct !== undefined && pct >= 2) ||
      (doneU !== undefined && doneU > 0 && this.ewmaUnitsPerSec > 0);
    if (!hasWarmup) {
      return null;
    }

    const effectiveSpeed =
      this.ewmaSpeedMbSec > 0
        ? this.ewmaSpeedMbSec
        : this.initialSpeedPriorMbSec > 0 && activeSec < 2
        ? this.initialSpeedPriorMbSec
        : 0;

    // 1) Byte-throughput remaining ETA
    let etaBytes: number | null = null;
    if (
      this.latestTotalTargetBytes !== undefined &&
      this.latestTotalTargetBytes > 0 &&
      this.latestScannedBytes > 0 &&
      effectiveSpeed > 0
    ) {
      const remBytes = Math.max(0, this.latestTotalTargetBytes - this.latestScannedBytes);
      etaBytes = remBytes / (effectiveSpeed * BYTES_PER_SI_MB);
    }

    // 2) Windowed EWMA unit velocity ETA
    let etaUnits: number | null = null;
    if (totalU !== undefined && totalU > 0 && doneU !== undefined && doneU >= 0) {
      const remUnits = Math.max(0, totalU - doneU);
      const rate =
        this.ewmaUnitsPerSec > 0
          ? this.ewmaUnitsPerSec
          : activeSec > 0.5 && doneU > 0
          ? doneU / activeSec
          : 0;
      if (rate > 0) {
        etaUnits = remUnits / rate;
      }
    }

    // 3) Windowed percent velocity ETA (fallback when units are unavailable)
    let etaPct: number | null = null;
    if (pct !== undefined && pct > 0 && pct < 100) {
      const ratePct =
        this.ewmaPctPerSec > 0
          ? this.ewmaPctPerSec
          : activeSec > 0.8 && pct >= 1
          ? pct / activeSec
          : 0;
      if (ratePct > 0) {
        etaPct = (100 - pct) / ratePct;
      }
    }

    // Blend factors based on workflow geometry
    if (etaBytes !== null && etaUnits !== null) {
      const byteWeight = this.byteLinearStage ? 0.65 : 0.35;
      return etaBytes * byteWeight + etaUnits * (1 - byteWeight);
    }
    if (etaBytes !== null && etaPct !== null) {
      const byteWeight = this.byteLinearStage ? 0.72 : 0.45;
      return etaBytes * byteWeight + etaPct * (1 - byteWeight);
    }
    if (etaUnits !== null) {
      return etaUnits;
    }
    if (etaBytes !== null) {
      return etaBytes;
    }
    if (etaPct !== null) {
      return etaPct;
    }
    return null;
  }

  getSnapshot(timestampMs?: number): AdaptiveScanSnapshot {
    const now = timestampMs ?? this.nowFn();
    if (this.started && !this.paused) {
      this.advanceClock(now);
    }

    const rawEta = this.computeRawEtaSeconds();
    let finalEta: number | null = null;

    if (rawEta === 0) {
      this.smoothedEtaSec = 0;
      this.slowdownStreak = 0;
      finalEta = 0;
    } else if (rawEta !== null && Number.isFinite(rawEta)) {
      if (this.smoothedEtaSec === null || this.smoothedEtaSec <= 0) {
        this.smoothedEtaSec = rawEta;
        this.slowdownStreak = 0;
      } else {
        const dtWall = Math.max(0.1, (this.activeElapsedMs - this.lastRateSampleActiveMs) / 1000);
        // Expected baseline decay since last check
        const decayedPrev = Math.max(0.5, this.smoothedEtaSec - Math.min(dtWall, 1.0));
        if (rawEta > decayedPrev * 1.18) {
          this.slowdownStreak += 1;
          // Damp isolated spikes; allow genuine sustained slowdown after 3 consecutive ticks
          const maxUpwardRatio = this.slowdownStreak >= 3 ? 0.45 : 0.16;
          const clampedTarget = decayedPrev + Math.min(rawEta - decayedPrev, decayedPrev * maxUpwardRatio + 2);
          this.smoothedEtaSec = decayedPrev * 0.55 + clampedTarget * 0.45;
        } else {
          this.slowdownStreak = 0;
          this.smoothedEtaSec = decayedPrev * 0.58 + rawEta * 0.42;
        }
      }
      finalEta = Math.max(1, Math.round(this.smoothedEtaSec));
    }

    const speedMbSec = Number((this.ewmaSpeedMbSec || this.rawWindowSpeedMbSec || 0).toFixed(1));
    const activeElapsedSec =
      this.activeElapsedMs > 0 ? Math.max(1, Math.round(this.activeElapsedMs / 1000)) : 0;

    return {
      activeElapsedMs: Math.round(this.activeElapsedMs),
      activeElapsedSec,
      speedMbSec,
      rawWindowSpeedMbSec: this.rawWindowSpeedMbSec,
      unitsPerSec: Number(this.ewmaUnitsPerSec.toFixed(2)),
      scannedBytes: this.latestScannedBytes,
      etaSeconds: finalEta
    };
  }
}
