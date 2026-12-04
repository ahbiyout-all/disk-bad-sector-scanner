import {
  DiagnosticTask,
  DiskDrive,
  SectorBlock,
  SurfaceScanCheckpoint,
  SurfaceScanCheckpointBlockPatch
} from '../types';
import { generateBlocksForDrive, TOTAL_SCAN_BLOCKS } from './drivePresets';
import { buildScanBlockSequence, classifyResponseBucket, createEmptyResponseBuckets } from './nativeDriveEngine';
import { safeStorage } from './safeStorage';

const CHECKPOINT_STORAGE_KEY = 'disksentinel_scan_checkpoints_v1';
const CHECKPOINT_VERSION = 1;

function readAllCheckpoints(): Record<string, SurfaceScanCheckpoint> {
  const raw = safeStorage.getItem(CHECKPOINT_STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const valid: Record<string, SurfaceScanCheckpoint> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === 'object' &&
        (v as SurfaceScanCheckpoint).version === CHECKPOINT_VERSION &&
        typeof (v as SurfaceScanCheckpoint).driveId === 'string' &&
        typeof (v as SurfaceScanCheckpoint).completedSteps === 'number'
      ) {
        valid[k] = v as SurfaceScanCheckpoint;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function writeAllCheckpoints(map: Record<string, SurfaceScanCheckpoint>): void {
  try {
    safeStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Evict older checkpoints if quota is tight
    const entries = Object.entries(map).sort((a, b) => b[1].savedAt - a[1].savedAt);
    if (entries.length > 1) {
      try {
        safeStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, 1))));
      } catch {
        // Ignore quota errors cleanly
      }
    }
  }
}

export function buildCheckpointFromTask(task: DiagnosticTask, driveSerial = ''): SurfaceScanCheckpoint {
  const scannedBlocks: SurfaceScanCheckpointBlockPatch[] = [];
  const compactMode = task.blocks.length > 5000;
  for (let i = 0; i < task.blocks.length; i++) {
    const b = task.blocks[i];
    if (b.status !== 'unscanned') {
      const isAnomalous =
        b.status === 'slow' ||
        b.status === 'critical' ||
        b.status === 'bad' ||
        b.anomalyVerdict === 'crc_mismatch' ||
        b.anomalyVerdict === 'confirmed';
      if (compactMode && !isAnomalous) {
        scannedBlocks.push({
          id: b.id,
          status: b.status,
          responseTimeMs: b.responseTimeMs,
          sectorsSwept: b.sectorsSwept
        });
      } else {
        scannedBlocks.push({
          id: b.id,
          status: b.status,
          responseTimeMs: b.responseTimeMs,
          throughputMbSec: b.throughputMbSec,
          errorCode: b.errorCode,
          latencyMinMs: b.latencyMinMs,
          latencyMaxMs: b.latencyMaxMs,
          latencyJitterMs: b.latencyJitterMs,
          probeSampleCount: b.probeSampleCount,
          retryAttempts: b.retryAttempts,
          anomalyVerdict: b.anomalyVerdict,
          pinpointedLba: b.pinpointedLba,
          pinpointedEndLba: b.pinpointedEndLba,
          pinpointNote: b.pinpointNote,
          crc32Hex: b.crc32Hex,
          zoneTag: b.zoneTag,
          sectorsSwept: b.sectorsSwept
        });
      }
    }
  }

  return {
    version: CHECKPOINT_VERSION,
    driveId: task.driveId,
    driveModel: task.driveModel,
    driveSerial,
    totalBlocks: task.blocks.length,
    testType: task.testType,
    scanMode: task.scanMode,
    methodId: task.methodId,
    startBlock: task.startBlock,
    endBlock: task.endBlock,
    completedSteps: task.completedSteps,
    totalSteps: task.stepSequence.length,
    currentBlockIndex: task.currentBlockIndex,
    currentLba: task.currentLba,
    elapsedSeconds: task.elapsedSeconds,
    speedMbPerSec: task.speedMbPerSec,
    buckets: { ...task.buckets },
    scannedBlocks,
    savedAt: Date.now(),
    precisionOptions: task.precisionOptions,
    subProbesExecuted: task.subProbesExecuted,
    confirmedAnomalyCount: task.confirmedAnomalyCount,
    transientSpikeCount: task.transientSpikeCount,
    crcMismatchCount: task.crcMismatchCount,
    maxJitterMs: task.maxJitterMs,
    customLbaStart: task.customLbaStart,
    customLbaEnd: task.customLbaEnd,
    sectorsScannedCount: task.sectorsScannedCount
  };
}

export function saveScanCheckpoint(checkpoint: SurfaceScanCheckpoint): void {
  if (!checkpoint.driveId || checkpoint.completedSteps <= 0) return;
  if (checkpoint.completedSteps >= checkpoint.totalSteps) {
    clearScanCheckpoint(checkpoint.driveId);
    return;
  }
  const map = readAllCheckpoints();
  map[checkpoint.driveId] = checkpoint;
  writeAllCheckpoints(map);
}

export function loadScanCheckpoint(driveId: string): SurfaceScanCheckpoint | null {
  if (!driveId) return null;
  const map = readAllCheckpoints();
  const hit = map[driveId];
  if (!hit) return null;
  if (hit.completedSteps <= 0 || hit.completedSteps >= hit.totalSteps) return null;
  return hit;
}

export function listScanCheckpoints(): SurfaceScanCheckpoint[] {
  const map = readAllCheckpoints();
  return Object.values(map)
    .filter(c => c.completedSteps > 0 && c.completedSteps < c.totalSteps)
    .sort((a, b) => b.savedAt - a.savedAt);
}

export function clearScanCheckpoint(driveId: string): void {
  if (!driveId) return;
  const map = readAllCheckpoints();
  if (driveId in map) {
    delete map[driveId];
    writeAllCheckpoints(map);
  }
}

export function restoreTaskFromCheckpoint(
  drive: DiskDrive,
  checkpoint: SurfaceScanCheckpoint,
  speedMultiplier = 2,
  autoStart = false
): DiagnosticTask {
  const blockCount = checkpoint.totalBlocks > 0 ? checkpoint.totalBlocks : TOTAL_SCAN_BLOCKS;
  const lbaRange =
    typeof checkpoint.customLbaStart === 'number' || typeof checkpoint.customLbaEnd === 'number'
      ? { startLba: checkpoint.customLbaStart, endLba: checkpoint.customLbaEnd }
      : undefined;
  const { blocks } = generateBlocksForDrive(drive, blockCount, lbaRange);
  const stepSequence = buildScanBlockSequence(
    blocks.length,
    checkpoint.startBlock,
    checkpoint.endBlock,
    checkpoint.scanMode,
    checkpoint.testType
  );

  const patchById = new Map<number, SurfaceScanCheckpointBlockPatch>(
    checkpoint.scannedBlocks.map(p => [p.id, p] as const)
  );
  const recalculatedBuckets = createEmptyResponseBuckets();
  const patchedBlocks: SectorBlock[] = blocks.map(b => {
    const patch = patchById.get(b.id);
    if (!patch) return b;
    const bucket = classifyResponseBucket(patch.status, patch.responseTimeMs);
    recalculatedBuckets[bucket] = recalculatedBuckets[bucket] + 1;
    return {
      ...b,
      status: patch.status,
      responseTimeMs: patch.responseTimeMs,
      throughputMbSec: patch.throughputMbSec,
      errorCode: patch.errorCode,
      latencyMinMs: patch.latencyMinMs,
      latencyMaxMs: patch.latencyMaxMs,
      latencyJitterMs: patch.latencyJitterMs,
      probeSampleCount: patch.probeSampleCount,
      retryAttempts: patch.retryAttempts,
      anomalyVerdict: patch.anomalyVerdict,
      pinpointedLba: patch.pinpointedLba,
      pinpointedEndLba: patch.pinpointedEndLba,
      pinpointNote: patch.pinpointNote,
      crc32Hex: patch.crc32Hex,
      zoneTag: patch.zoneTag,
      sectorsSwept: patch.sectorsSwept
    };
  });

  const safeCompleted = Math.min(checkpoint.completedSteps, stepSequence.length);
  const restoredTrace = stepSequence.slice(0, safeCompleted).map((step, seqIdx) => {
    const blk = patchedBlocks[step.blockIndex];
    return {
      seqIndex: seqIdx,
      blockId: step.blockIndex,
      lba: blk?.lba ?? 0,
      latencyMs: blk?.responseTimeMs ?? 0,
      throughputMbSec: blk?.throughputMbSec ?? checkpoint.speedMbPerSec ?? 0,
      status: blk?.status ?? 'unscanned',
      passSide: step.passSide,
      latencyMinMs: blk?.latencyMinMs,
      latencyMaxMs: blk?.latencyMaxMs,
      jitterMs: blk?.latencyJitterMs,
      anomalyVerdict: blk?.anomalyVerdict
    };
  });

  return {
    id: `task-resumed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    driveId: drive.id,
    driveModel: drive.model,
    driveType: drive.type,
    testType: checkpoint.testType,
    scanMode: checkpoint.scanMode,
    methodId: checkpoint.methodId,
    status: autoStart ? 'running' : 'paused',
    startBlock: checkpoint.startBlock,
    endBlock: checkpoint.endBlock,
    stepSequence,
    completedSteps: safeCompleted,
    currentBlockIndex: checkpoint.currentBlockIndex,
    currentLba: checkpoint.currentLba,
    speedMultiplier,
    speedMbPerSec: checkpoint.speedMbPerSec,
    elapsedSeconds: checkpoint.elapsedSeconds,
    buckets: recalculatedBuckets,
    blocks: patchedBlocks,
    lbaTrace: restoredTrace,
    createdAt: Date.now(),
    precisionOptions: checkpoint.precisionOptions,
    subProbesExecuted: checkpoint.subProbesExecuted,
    confirmedAnomalyCount: checkpoint.confirmedAnomalyCount,
    transientSpikeCount: checkpoint.transientSpikeCount,
    crcMismatchCount: checkpoint.crcMismatchCount,
    maxJitterMs: checkpoint.maxJitterMs,
    customLbaStart: checkpoint.customLbaStart,
    customLbaEnd: checkpoint.customLbaEnd,
    sectorsScannedCount: checkpoint.sectorsScannedCount
  };
}
