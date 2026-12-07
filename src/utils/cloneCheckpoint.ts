import {
  LbaCloneDomainInterval,
  LbaCloneSessionState
} from '../types';
import { coalesceCloneIntervals, summarizeCloneStats } from './lbaImageCloner';
import { safeStorage } from './safeStorage';

const CLONE_CHECKPOINT_STORAGE_KEY = 'disksentinel_clone_checkpoints_v1';
const CLONE_CHECKPOINT_VERSION = 1;
const OPFS_CLONE_CHECKPOINT_DIR = 'disksentinel_clone_checkpoints';
const MAX_OPFS_PARTIAL_BYTES = 256 * 1024 * 1024;

export interface CloneCheckpointRecord {
  version: number;
  driveId: string;
  driveModel: string;
  driveSerial: string;
  sectorSize: number;
  rangeStartLba: number;
  rangeEndLba: number;
  outputPath: string;
  mapPath: string;
  chunkSectors: number;
  maxRetries: number;
  autoZeroFillBad: boolean;
  phase: LbaCloneSessionState['phase'];
  copiedSectors: number;
  badSectors: number;
  retriedSectors: number;
  rescuedOnRetrySectors: number;
  bytesWritten: number;
  elapsedMs: number;
  intervals: LbaCloneDomainInterval[];
  hasOpfsPartialBytes: boolean;
  savedAt: number;
  sourceRuntime: 'tauri' | 'browser';
}

export function hasIncompleteCloneWork(intervals: LbaCloneDomainInterval[]): boolean {
  return intervals.some(
    iv =>
      iv.sectorCount > 0 &&
      (iv.status === 'non_tried' || iv.status === 'non_trimmed' || iv.status === 'non_scraped')
  );
}

export function hasCloneProgress(intervals: LbaCloneDomainInterval[]): boolean {
  return intervals.some(iv => iv.sectorCount > 0 && iv.status !== 'non_tried');
}

function readAllCloneCheckpoints(): Record<string, CloneCheckpointRecord> {
  const raw = safeStorage.getItem(CLONE_CHECKPOINT_STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const valid: Record<string, CloneCheckpointRecord> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (
        v &&
        typeof v === 'object' &&
        (v as CloneCheckpointRecord).version === CLONE_CHECKPOINT_VERSION &&
        typeof (v as CloneCheckpointRecord).driveId === 'string' &&
        typeof (v as CloneCheckpointRecord).rangeStartLba === 'number' &&
        typeof (v as CloneCheckpointRecord).rangeEndLba === 'number' &&
        Array.isArray((v as CloneCheckpointRecord).intervals)
      ) {
        valid[k] = v as CloneCheckpointRecord;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function writeAllCloneCheckpoints(map: Record<string, CloneCheckpointRecord>): void {
  const serialized = JSON.stringify(map);
  if (safeStorage.setItem(CLONE_CHECKPOINT_STORAGE_KEY, serialized)) {
    return;
  }
  const entries = Object.entries(map).sort((a, b) => b[1].savedAt - a[1].savedAt);
  if (entries.length > 1) {
    safeStorage.setItem(
      CLONE_CHECKPOINT_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries.slice(0, 1)))
    );
  }
}

export function buildCloneCheckpointFromSession(
  session: LbaCloneSessionState,
  options: {
    maxRetries: number;
    autoZeroFillBad: boolean;
    elapsedMs: number;
    rescuedOnRetrySectors?: number;
    hasOpfsPartialBytes?: boolean;
    sourceRuntime: 'tauri' | 'browser';
  }
): CloneCheckpointRecord {
  const coalesced = coalesceCloneIntervals(session.intervals);
  const stats = summarizeCloneStats({ ...session, intervals: coalesced });

  return {
    version: CLONE_CHECKPOINT_VERSION,
    driveId: session.driveId,
    driveModel: session.driveModel,
    driveSerial: session.driveSerial,
    sectorSize: session.sectorSize || 512,
    rangeStartLba: session.rangeStartLba,
    rangeEndLba: session.rangeEndLba,
    outputPath: session.outputPath,
    mapPath: session.mapPath,
    chunkSectors: session.chunkSectors,
    maxRetries: Math.max(1, Math.min(5, options.maxRetries)),
    autoZeroFillBad: Boolean(options.autoZeroFillBad),
    phase: stats.completed ? 'completed' : session.phase === 'idle' ? 'paused' : session.phase,
    copiedSectors: stats.finishedSectors,
    badSectors: stats.badSectors,
    retriedSectors: session.retriedSectors || 0,
    rescuedOnRetrySectors: options.rescuedOnRetrySectors || 0,
    bytesWritten: session.bytesWritten || stats.finishedSectors * (session.sectorSize || 512),
    elapsedMs: Math.max(0, options.elapsedMs),
    intervals: coalesced,
    hasOpfsPartialBytes: Boolean(options.hasOpfsPartialBytes),
    savedAt: Date.now(),
    sourceRuntime: options.sourceRuntime
  };
}

export function saveCloneCheckpoint(record: CloneCheckpointRecord): void {
  if (!record.driveId) return;
  const coalesced = coalesceCloneIntervals(record.intervals);
  if (
    record.phase === 'completed' ||
    !hasIncompleteCloneWork(coalesced) ||
    !hasCloneProgress(coalesced)
  ) {
    clearCloneCheckpoint(record.driveId);
    return;
  }

  const map = readAllCloneCheckpoints();
  map[record.driveId] = {
    ...record,
    intervals: coalesced,
    savedAt: record.savedAt || Date.now()
  };
  writeAllCloneCheckpoints(map);
}

export function loadCloneCheckpoint(driveId: string): CloneCheckpointRecord | null {
  if (!driveId) return null;
  const map = readAllCloneCheckpoints();
  const hit = map[driveId];
  if (!hit) return null;
  if (
    hit.phase === 'completed' ||
    !hasIncompleteCloneWork(hit.intervals) ||
    !hasCloneProgress(hit.intervals)
  ) {
    return null;
  }
  return hit;
}

export function clearCloneCheckpoint(driveId: string): void {
  if (!driveId) return;
  const map = readAllCloneCheckpoints();
  if (driveId in map) {
    delete map[driveId];
    writeAllCloneCheckpoints(map);
  }
}

export function restoreSessionFromCloneCheckpoint(cp: CloneCheckpointRecord): LbaCloneSessionState {
  const coalesced = coalesceCloneIntervals(cp.intervals);
  return {
    version: 2,
    driveId: cp.driveId,
    driveModel: cp.driveModel,
    driveSerial: cp.driveSerial,
    sectorSize: cp.sectorSize || 512,
    rangeStartLba: cp.rangeStartLba,
    rangeEndLba: cp.rangeEndLba,
    outputPath: cp.outputPath,
    mapPath: cp.mapPath,
    phase: hasIncompleteCloneWork(coalesced) ? 'paused' : 'completed',
    chunkSectors: cp.chunkSectors || 128,
    copiedSectors: cp.copiedSectors,
    badSectors: cp.badSectors,
    retriedSectors: cp.retriedSectors,
    bytesWritten: cp.bytesWritten,
    startedAt: cp.savedAt - Math.max(0, cp.elapsedMs),
    updatedAt: cp.savedAt,
    intervals: coalesced
  };
}

export function buildCheckpointFromLoadedMap(
  loaded: LbaCloneSessionState,
  driveIdFallback: string,
  sourceRuntime: 'tauri' | 'browser',
  maxRetriesFallback = 3,
  autoZeroFillBadFallback = false
): CloneCheckpointRecord | null {
  const coalesced = coalesceCloneIntervals(loaded.intervals);
  if (!hasIncompleteCloneWork(coalesced) || !hasCloneProgress(coalesced)) {
    return null;
  }
  const stats = summarizeCloneStats({ ...loaded, intervals: coalesced });
  const rawAny = loaded as unknown as { maxRetries?: number; rescuedOnRetrySectors?: number };
  const elapsedMs =
    typeof loaded.updatedAt === 'number' && typeof loaded.startedAt === 'number'
      ? Math.max(0, loaded.updatedAt - loaded.startedAt)
      : 0;

  return {
    version: CLONE_CHECKPOINT_VERSION,
    driveId: loaded.driveId || driveIdFallback,
    driveModel: loaded.driveModel,
    driveSerial: loaded.driveSerial,
    sectorSize: loaded.sectorSize || 512,
    rangeStartLba: loaded.rangeStartLba,
    rangeEndLba: loaded.rangeEndLba,
    outputPath: loaded.outputPath,
    mapPath: loaded.mapPath,
    chunkSectors: loaded.chunkSectors || 128,
    maxRetries:
      typeof rawAny.maxRetries === 'number'
        ? Math.max(1, Math.min(5, rawAny.maxRetries))
        : maxRetriesFallback,
    autoZeroFillBad: autoZeroFillBadFallback,
    phase: 'paused',
    copiedSectors: stats.finishedSectors,
    badSectors: stats.badSectors,
    retriedSectors: loaded.retriedSectors || 0,
    rescuedOnRetrySectors:
      typeof rawAny.rescuedOnRetrySectors === 'number' ? rawAny.rescuedOnRetrySectors : 0,
    bytesWritten: loaded.bytesWritten || stats.finishedSectors * (loaded.sectorSize || 512),
    elapsedMs,
    intervals: coalesced,
    hasOpfsPartialBytes: false,
    savedAt: loaded.updatedAt || Date.now(),
    sourceRuntime
  };
}

function getOpfsCheckpointFileName(driveId: string): string {
  const safe = driveId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${safe}.part.bin`;
}

async function getOpfsCheckpointDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_CLONE_CHECKPOINT_DIR, { create });
  } catch {
    return null;
  }
}

export async function saveClonePartialBytesToOpfs(
  driveId: string,
  bytes: Uint8Array
): Promise<boolean> {
  if (!driveId || bytes.length === 0 || bytes.length > MAX_OPFS_PARTIAL_BYTES) {
    return false;
  }
  const dir = await getOpfsCheckpointDir(true);
  if (!dir) return false;
  try {
    const fileHandle = await dir.getFileHandle(getOpfsCheckpointFileName(driveId), { create: true });
    const writable = await fileHandle.createWritable();
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    await writable.write(copy.buffer);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

export async function loadClonePartialBytesFromOpfs(
  driveId: string,
  expectedLength?: number
): Promise<Uint8Array | null> {
  if (!driveId) return null;
  const dir = await getOpfsCheckpointDir(false);
  if (!dir) return null;
  try {
    const fileHandle = await dir.getFileHandle(getOpfsCheckpointFileName(driveId), { create: false });
    const file = await fileHandle.getFile();
    if (typeof expectedLength === 'number' && file.size !== expectedLength) {
      return null;
    }
    if (file.size === 0 || file.size > MAX_OPFS_PARTIAL_BYTES) {
      return null;
    }
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function deleteClonePartialBytesFromOpfs(driveId: string): Promise<void> {
  if (!driveId) return;
  const dir = await getOpfsCheckpointDir(false);
  if (!dir) return;
  try {
    await dir.removeEntry(getOpfsCheckpointFileName(driveId));
  } catch {
    // ignore missing file
  }
}

export async function clearAllCloneCheckpointData(driveId: string): Promise<void> {
  clearCloneCheckpoint(driveId);
  await deleteClonePartialBytesFromOpfs(driveId);
}
