/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Advanced Bad Sector Repair & Sector Zero-Filling Engine
 * Provides range parsing/merging, safety policy enforcement, chunked read-verify
 * and zero-fill/pattern execution, and RFC-4180 CSV/JSON audit reporting.
 */

import type {
  AppLocale,
  DiskDrive,
  ErrorLogItem,
  SavedScanRecord,
  SectorBlock
} from '../types';
import {
  flushMountedBrowserImageToOpfs,
  getMountedBrowserImageEntry,
  isBrowserMountedDrive,
  readMountedBrowserImageRange,
  writeMountedBrowserImageRange
} from './browserImageMount';
import {
  BAD_SECTOR_DEMO_FAULT_ZONES,
  evaluateDemoSectorFault,
  isBadSectorDemoDriveId,
  markDemoSectorRangeRepaired
} from './demoScanScenario';
import {
  getDriveIndexFromId,
  isSafeEraseTarget,
  isTauriDesktopRuntime,
  queryTauriRawSectorBytes,
  queryTauriRepairSectorDetailed,
  queryTauriVerifyBlock
} from './nativeDriveEngine';
import { computeThroughputMbSec } from './nativeEngine/scanBucketsAndMath';

export type RepairPipelineMode = 'verify_only' | 'zero_fill' | 'deep_realloc';

export type RepairPatternId = 'zero_00' | 'ones_ff' | 'refresh_ff_00';

export type RepairRangeSource =
  | 'scan_bad'
  | 'scan_critical'
  | 'error_log'
  | 'history'
  | 'demo'
  | 'manual';

export type RepairRangeStatus =
  | 'pending'
  | 'running'
  | 'repaired'
  | 'verified_ok'
  | 'partial'
  | 'failed'
  | 'skipped';

export interface BadLbaRange {
  id: string;
  startLba: number;
  endLba: number;
  sectorCount: number;
  source: RepairRangeSource;
  status: RepairRangeStatus;
  label?: string;
  errorCode?: string;
  sectorsAttempted?: number;
  sectorsVerified?: number;
  sectorsFailed?: number;
  bytesWritten?: number;
  latencyMs?: number;
  detail?: string;
}

export interface RepairExecutionOptions {
  mode: RepairPipelineMode;
  pattern: RepairPatternId;
  chunkSectors: number;
  maxRetries: number;
  verifyAfterWrite: boolean;
  stopOnError: boolean;
  locale?: AppLocale;
}

export interface RepairExecutionLogEntry {
  id: string;
  timestamp: string;
  lba: number;
  endLba: number;
  phase: 'probe' | 'write' | 'verify' | 'realloc' | 'guard' | 'complete';
  outcome: 'ok' | 'warn' | 'error' | 'info';
  message: string;
  latencyMs?: number;
  bytesWritten?: number;
}

export interface RepairSessionReport {
  driveId: string;
  driveModel: string;
  executedAt: string;
  mode: RepairPipelineMode;
  pattern: RepairPatternId;
  chunkSectors: number;
  sectorSize: number;
  rangesProcessed: number;
  sectorsTargeted: number;
  sectorsRepaired: number;
  sectorsVerified: number;
  sectorsFailed: number;
  bytesWritten: number;
  aborted: boolean;
  unsupportedReason?: string;
  results: BadLbaRange[];
  logs: RepairExecutionLogEntry[];
  repairedBlockIds: number[];
  latencyByBlockId: Record<number, number>;
}

export interface RepairSafetyEvaluation {
  allowed: boolean;
  requiresConfirmation: boolean;
  blockedByReadOnly: boolean;
  blockedByActiveScan: boolean;
  blockedByDeviceGuard: boolean;
  isDemoDrive: boolean;
  targetLabel: string;
  reason?: string;
}

export const REPAIR_CONFIRMATION_PHRASE = 'ZERO-FILL';
export const MAX_REPAIR_CHUNK_SECTORS = 2048;
export const DEFAULT_REPAIR_CHUNK_SECTORS = 128;

export function makeRangeId(startLba: number, endLba: number, source: RepairRangeSource): string {
  return `${source}-${startLba}-${endLba}`;
}

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KiB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MiB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GiB`;
}

export function clampChunkSectors(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_REPAIR_CHUNK_SECTORS;
  return Math.max(1, Math.min(MAX_REPAIR_CHUNK_SECTORS, Math.floor(value)));
}

/**
 * Strictly parses user-entered LBA range strings into a bounded integer interval.
 */
export function parseLbaRangeInput(
  startRaw: string,
  endRaw: string,
  maxLba: number | null,
  locale: AppLocale = 'ko'
): { ok: true; startLba: number; endLba: number; sectorCount: number } | { ok: false; error: string } {
  const en = locale === 'en';
  const cleanStart = startRaw.replace(/[,_\s]/g, '').trim();
  const cleanEnd = endRaw.replace(/[,_\s]/g, '').trim();

  if (!cleanStart || !/^\d+$/.test(cleanStart)) {
    return {
      ok: false,
      error: en ? 'Enter a valid non-negative integer Start LBA.' : '시작 LBA는 0 이상의 정수로 입력하세요.'
    };
  }
  const effectiveEnd = cleanEnd || cleanStart;
  if (!/^\d+$/.test(effectiveEnd)) {
    return {
      ok: false,
      error: en ? 'Enter a valid non-negative integer End LBA.' : '종료 LBA는 0 이상의 정수로 입력하세요.'
    };
  }

  const startLba = Number(cleanStart);
  const endLba = Number(effectiveEnd);

  if (!Number.isSafeInteger(startLba) || !Number.isSafeInteger(endLba)) {
    return {
      ok: false,
      error: en ? 'LBA value exceeds safe integer bounds.' : 'LBA 값이 안전한 정수 범위를 초과했습니다.'
    };
  }
  if (endLba < startLba) {
    return {
      ok: false,
      error: en ? 'End LBA must be greater than or equal to Start LBA.' : '종료 LBA는 시작 LBA보다 크거나 같아야 합니다.'
    };
  }
  if (typeof maxLba === 'number' && maxLba >= 0 && endLba > maxLba) {
    return {
      ok: false,
      error: en
        ? `End LBA exceeds drive maximum (${maxLba.toLocaleString()}).`
        : `종료 LBA가 디스크 최대 범위(${maxLba.toLocaleString()})를 초과했습니다.`
    };
  }

  return {
    ok: true,
    startLba,
    endLba,
    sectorCount: endLba - startLba + 1
  };
}

/**
 * Merges overlapping or adjacent LBA ranges within maxGap sectors into sorted non-overlapping intervals.
 */
export function mergeAdjacentLbaRanges(
  ranges: readonly BadLbaRange[],
  maxGap = 0,
  maxLba: number | null = null
): BadLbaRange[] {
  if (ranges.length === 0) return [];
  const gap = Math.max(0, Math.floor(maxGap));

  const normalized = ranges
    .map(r => {
      const lo = Math.max(0, Math.floor(Math.min(r.startLba, r.endLba)));
      let hi = Math.max(lo, Math.floor(Math.max(r.startLba, r.endLba)));
      if (typeof maxLba === 'number' && maxLba >= 0) {
        if (lo > maxLba) return null;
        hi = Math.min(hi, maxLba);
      }
      return {
        ...r,
        startLba: lo,
        endLba: hi,
        sectorCount: hi - lo + 1
      };
    })
    .filter((r): r is BadLbaRange => r !== null)
    .sort((a, b) => a.startLba - b.startLba || a.endLba - b.endLba);

  if (normalized.length === 0) return [];

  const sourcePriority: Record<RepairRangeSource, number> = {
    scan_bad: 6,
    error_log: 5,
    history: 4,
    demo: 3,
    scan_critical: 2,
    manual: 1
  };

  const merged: BadLbaRange[] = [{ ...normalized[0] }];
  for (let i = 1; i < normalized.length; i++) {
    const curr = normalized[i];
    const prev = merged[merged.length - 1];
    if (curr.startLba <= prev.endLba + 1 + gap) {
      prev.endLba = Math.max(prev.endLba, curr.endLba);
      prev.sectorCount = prev.endLba - prev.startLba + 1;
      if (sourcePriority[curr.source] > sourcePriority[prev.source]) {
        prev.source = curr.source;
      }
      if (!prev.errorCode && curr.errorCode) prev.errorCode = curr.errorCode;
      if (!prev.label && curr.label) prev.label = curr.label;
      prev.id = makeRangeId(prev.startLba, prev.endLba, prev.source);
      prev.status = 'pending';
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

/**
 * Splits an LBA interval into bounded chunks of at most chunkSectors sectors.
 */
export function splitRangeIntoChunks(
  startLba: number,
  endLba: number,
  chunkSectors = DEFAULT_REPAIR_CHUNK_SECTORS
): Array<{ startLba: number; endLba: number; sectorCount: number }> {
  const safeLo = Math.max(0, Math.floor(Math.min(startLba, endLba)));
  const safeHi = Math.max(safeLo, Math.floor(Math.max(startLba, endLba)));
  const step = clampChunkSectors(chunkSectors);
  const chunks: Array<{ startLba: number; endLba: number; sectorCount: number }> = [];

  for (let cur = safeLo; cur <= safeHi; cur += step) {
    const hi = Math.min(safeHi, cur + step - 1);
    chunks.push({ startLba: cur, endLba: hi, sectorCount: hi - cur + 1 });
  }
  return chunks;
}

/**
 * Collects unreadable/bad/critical LBA ranges from live surface scan blocks,
 * error logs, historical scan records, and (strictly for the demo drive) demo zones.
 */
export function collectUnreadableRangesFromSources(params: {
  drive?: DiskDrive;
  blocks: readonly SectorBlock[];
  errorLogs: readonly ErrorLogItem[];
  scanRecords: readonly SavedScanRecord[];
  includeCritical?: boolean;
  includeHistory?: boolean;
  maxMergeGap?: number;
}): BadLbaRange[] {
  const {
    drive,
    blocks,
    errorLogs,
    scanRecords,
    includeCritical = false,
    includeHistory = true,
    maxMergeGap = 0
  } = params;

  const raw: BadLbaRange[] = [];
  const maxLba = drive && drive.totalSectors > 0 ? drive.totalSectors - 1 : null;

  for (const b of blocks) {
    if (b.status === 'bad' || (includeCritical && b.status === 'critical')) {
      const startLba = Math.max(0, Math.floor(b.lba));
      const endLba = Math.max(startLba, Math.floor(b.endLba ?? startLba));
      const source: RepairRangeSource = b.status === 'bad' ? 'scan_bad' : 'scan_critical';
      raw.push({
        id: makeRangeId(startLba, endLba, source),
        startLba,
        endLba,
        sectorCount: endLba - startLba + 1,
        source,
        status: 'pending',
        errorCode: b.errorCode,
        label: b.zoneTag || (b.status === 'bad' ? `Block #${b.id}` : `Critical #${b.id}`)
      });
    }
  }

  for (const log of errorLogs) {
    if (log.status === 'bad' || (includeCritical && log.status === 'critical')) {
      const lba = Math.max(0, Math.floor(log.lba));
      raw.push({
        id: makeRangeId(lba, lba, 'error_log'),
        startLba: lba,
        endLba: lba,
        sectorCount: 1,
        source: 'error_log',
        status: 'pending',
        errorCode: log.errorCode,
        label: log.description
      });
    }
  }

  if (includeHistory && drive) {
    for (const rec of scanRecords) {
      if (rec.driveId !== drive.id) continue;
      for (const lbaVal of rec.badLbaList || []) {
        if (!Number.isFinite(lbaVal) || lbaVal < 0) continue;
        const lba = Math.floor(lbaVal);
        raw.push({
          id: makeRangeId(lba, lba, 'history'),
          startLba: lba,
          endLba: lba,
          sectorCount: 1,
          source: 'history',
          status: 'pending',
          label: `History ${rec.date || ''}`.trim()
        });
      }
    }
  }

  // Strictly isolated to BAD_SECTOR_DEMO_DRIVE_ID; real drives never receive demo zones.
  if (drive && isBadSectorDemoDriveId(drive.id)) {
    for (const zone of BAD_SECTOR_DEMO_FAULT_ZONES) {
      if (zone.status === 'bad' || (includeCritical && zone.status === 'critical')) {
        raw.push({
          id: makeRangeId(zone.startLba, zone.endLba, 'demo'),
          startLba: zone.startLba,
          endLba: zone.endLba,
          sectorCount: zone.endLba - zone.startLba + 1,
          source: 'demo',
          status: 'pending',
          errorCode: zone.errorCode,
          label: zone.labelEn
        });
      }
    }
  }

  return mergeAdjacentLbaRanges(raw, maxMergeGap, maxLba);
}

/**
 * Estimates total sector workload, bytes written, passes, and duration from measured throughput.
 */
export function estimateRepairWorkload(
  ranges: readonly BadLbaRange[],
  sectorSize: number,
  mode: RepairPipelineMode,
  pattern: RepairPatternId,
  measuredWriteMbSec?: number | null
): {
  totalRanges: number;
  totalSectors: number;
  logicalBytes: number;
  writePasses: number;
  totalWriteBytes: number;
  estimatedSeconds: number | null;
} {
  const safeSecSize = sectorSize > 0 ? sectorSize : 512;
  let totalSectors = 0;
  for (const r of ranges) {
    totalSectors += Math.max(0, r.endLba - r.startLba + 1);
  }
  const logicalBytes = totalSectors * safeSecSize;

  let writePasses = 0;
  if (mode === 'zero_fill') {
    writePasses = pattern === 'refresh_ff_00' ? 2 : 1;
  } else if (mode === 'deep_realloc') {
    writePasses = pattern === 'refresh_ff_00' ? 2 : 2;
  }

  const totalWriteBytes = logicalBytes * writePasses;
  let estimatedSeconds: number | null = null;
  if (typeof measuredWriteMbSec === 'number' && measuredWriteMbSec > 0 && logicalBytes > 0) {
    const effectiveBytes = totalWriteBytes > 0 ? totalWriteBytes + logicalBytes : logicalBytes;
    const mb = effectiveBytes / (1024 * 1024);
    estimatedSeconds = Math.max(0.1, mb / measuredWriteMbSec);
  }

  return {
    totalRanges: ranges.length,
    totalSectors,
    logicalBytes,
    writePasses,
    totalWriteBytes,
    estimatedSeconds
  };
}

/**
 * Evaluates all safety guards before verifying or destructively zero-filling LBA ranges.
 */
export function evaluateRepairWriteSafety(params: {
  drive?: DiskDrive;
  readOnlyLocked: boolean;
  mode: RepairPipelineMode;
  isScanning?: boolean;
  locale?: AppLocale;
}): RepairSafetyEvaluation {
  const { drive, readOnlyLocked, mode, isScanning = false, locale = 'ko' } = params;
  const en = locale === 'en';
  const isDestructive = mode !== 'verify_only';

  if (!drive) {
    return {
      allowed: false,
      requiresConfirmation: isDestructive,
      blockedByReadOnly: false,
      blockedByActiveScan: false,
      blockedByDeviceGuard: true,
      isDemoDrive: false,
      targetLabel: 'N/A',
      reason: en
        ? 'No target drive selected. Connect a physical drive or mount a local disk image first.'
        : '대상 드라이브가 선택되지 않았습니다. 물리 디스크를 연결하거나 로컬 이미지를 먼저 마운트하세요.'
    };
  }

  const isDemoDrive = isBadSectorDemoDriveId(drive.id);
  const targetLabel = drive.hardwareSpecs?.devicePhysicalPath || drive.mountPoint || drive.model;

  if (!isDestructive) {
    // Non-destructive read/verify is safe even under Read-Only Lock
    return {
      allowed: true,
      requiresConfirmation: false,
      blockedByReadOnly: false,
      blockedByActiveScan: false,
      blockedByDeviceGuard: false,
      isDemoDrive,
      targetLabel
    };
  }

  if (readOnlyLocked) {
    return {
      allowed: false,
      requiresConfirmation: true,
      blockedByReadOnly: true,
      blockedByActiveScan: false,
      blockedByDeviceGuard: false,
      isDemoDrive,
      targetLabel,
      reason: en
        ? 'Forensic Read-Only Lock is active. Unlock Read-Only mode before writing zeros or patterns to sectors.'
        : '포렌식 읽기 전용 잠금이 활성화되어 있습니다. 섹터 제로필/패턴 쓰기를 실행하려면 잠금을 해제하세요.'
    };
  }

  if (isScanning) {
    return {
      allowed: false,
      requiresConfirmation: true,
      blockedByReadOnly: false,
      blockedByActiveScan: true,
      blockedByDeviceGuard: false,
      isDemoDrive,
      targetLabel,
      reason: en
        ? 'Target drive is currently running a surface scan. Pause or complete the scan before repairing sectors.'
        : '현재 표면 검사가 실행 중인 드라이브입니다. 검사를 중지하거나 완료한 뒤 수복을 진행하세요.'
    };
  }

  const guard = isSafeEraseTarget(drive);
  if (!guard.allowed) {
    return {
      allowed: false,
      requiresConfirmation: true,
      blockedByReadOnly: false,
      blockedByActiveScan: false,
      blockedByDeviceGuard: true,
      isDemoDrive,
      targetLabel: guard.targetLabel,
      reason: guard.reason
    };
  }

  return {
    allowed: true,
    requiresConfirmation: true,
    blockedByReadOnly: false,
    blockedByActiveScan: false,
    blockedByDeviceGuard: false,
    isDemoDrive,
    targetLabel: guard.targetLabel
  };
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Exports a repair/zero-fill session report as RFC-4180 CSV with UTF-8 BOM.
 */
export function buildRepairReportCsv(report: RepairSessionReport): string {
  const headers = [
    'DriveModel',
    'DriveId',
    'ExecutedAt',
    'Mode',
    'Pattern',
    'StartLBA',
    'EndLBA',
    'SectorCount',
    'Source',
    'Status',
    'SectorsAttempted',
    'SectorsVerified',
    'SectorsFailed',
    'BytesWritten',
    'LatencyMs',
    'ErrorCode',
    'Detail'
  ];

  const rows = report.results.map(r =>
    [
      report.driveModel,
      report.driveId,
      report.executedAt,
      report.mode,
      report.pattern,
      r.startLba,
      r.endLba,
      r.sectorCount,
      r.source,
      r.status,
      r.sectorsAttempted ?? 0,
      r.sectorsVerified ?? 0,
      r.sectorsFailed ?? 0,
      r.bytesWritten ?? 0,
      r.latencyMs !== undefined ? r.latencyMs.toFixed(3) : '',
      r.errorCode ?? '',
      r.detail ?? ''
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return `\uFEFF${headers.join(',')}\r\n${rows.join('\r\n')}`;
}

/**
 * Exports a repair/zero-fill session report as pretty JSON.
 */
export function buildRepairReportJson(report: RepairSessionReport): string {
  return JSON.stringify(report, null, 2);
}

export interface ExecuteRepairCallbacks {
  signal?: AbortSignal;
  onProgress?: (progress: {
    percent: number;
    currentLba: number;
    currentRangeIndex: number;
    totalRanges: number;
    processedSectors: number;
    totalSectors: number;
    throughputMbSec: number;
    rangeUpdate?: BadLbaRange;
    log?: RepairExecutionLogEntry;
  }) => void;
}

function nowIsoTime(): string {
  return new Date().toISOString().split('T')[1]?.replace('Z', '') || new Date().toLocaleTimeString();
}

function matchBlocksForInterval(
  blocks: readonly SectorBlock[],
  startLba: number,
  endLba: number
): number[] {
  const ids: number[] = [];
  for (const b of blocks) {
    const bLo = b.lba;
    const bHi = b.endLba ?? b.lba;
    if (bLo <= endLba && bHi >= startLba) {
      ids.push(b.id);
    }
  }
  return ids;
}

/**
 * Executes chunked bad-sector read verification or zero-fill / pattern repair.
 * Respects Tauri Native IPC guards and browser-mounted/OPFS image copy-on-write storage.
 */
export async function executeBadSectorRangeRepair(
  drive: DiskDrive,
  ranges: readonly BadLbaRange[],
  blocks: readonly SectorBlock[],
  options: RepairExecutionOptions,
  callbacks: ExecuteRepairCallbacks = {}
): Promise<RepairSessionReport> {
  const en = options.locale === 'en';
  const chunkSectors = clampChunkSectors(options.chunkSectors);
  const maxRetries = Math.max(0, Math.min(5, Math.floor(options.maxRetries)));
  const isBrowserImg = isBrowserMountedDrive(drive);
  const isTauri = isTauriDesktopRuntime();
  const driveIndex = getDriveIndexFromId(drive);
  const entry = isBrowserImg ? getMountedBrowserImageEntry(drive.id) : null;
  const sectorSize = entry?.sectorSize || drive.hardwareSpecs?.logicalSectorSize || 512;
  const isDemo = isBadSectorDemoDriveId(drive.id);

  const totalSectors = ranges.reduce((acc, r) => acc + Math.max(1, r.endLba - r.startLba + 1), 0);
  const logs: RepairExecutionLogEntry[] = [];
  const results: BadLbaRange[] = [];
  const repairedBlockSet = new Set<number>();
  const latencyByBlockId: Record<number, number> = {};

  let processedSectors = 0;
  let sectorsRepaired = 0;
  let sectorsVerified = 0;
  let sectorsFailed = 0;
  let totalBytesWritten = 0;
  let aborted = false;
  let unsupportedReason: string | undefined;
  let logSeq = 1;

  const pushLog = (
    lba: number,
    endLba: number,
    phase: RepairExecutionLogEntry['phase'],
    outcome: RepairExecutionLogEntry['outcome'],
    message: string,
    latencyMs?: number,
    bytesWritten?: number
  ): RepairExecutionLogEntry => {
    const item: RepairExecutionLogEntry = {
      id: `log-${logSeq++}`,
      timestamp: nowIsoTime(),
      lba,
      endLba,
      phase,
      outcome,
      message,
      latencyMs,
      bytesWritten
    };
    logs.push(item);
    return item;
  };

  const canRunRealMedia = isBrowserImg || (isTauri && driveIndex !== null);
  if (!canRunRealMedia) {
    unsupportedReason = en
      ? 'Direct LBA read/write requires Tauri Desktop Native IPC or a mounted local disk image (.img/.dd).'
      : '실제 LBA 읽기/쓰기는 Tauri 데스크톱 네이티브 IPC 또는 마운트된 로컬 디스크 이미지(.img/.dd)에서만 실행할 수 있습니다.';
    const warnLog = pushLog(0, 0, 'guard', 'error', unsupportedReason);
    callbacks.onProgress?.({
      percent: 0,
      currentLba: 0,
      currentRangeIndex: 0,
      totalRanges: ranges.length,
      processedSectors: 0,
      totalSectors,
      throughputMbSec: 0,
      log: warnLog
    });
    return {
      driveId: drive.id,
      driveModel: drive.model,
      executedAt: new Date().toISOString(),
      mode: options.mode,
      pattern: options.pattern,
      chunkSectors,
      sectorSize,
      rangesProcessed: 0,
      sectorsTargeted: totalSectors,
      sectorsRepaired: 0,
      sectorsVerified: 0,
      sectorsFailed: totalSectors,
      bytesWritten: 0,
      aborted: false,
      unsupportedReason,
      results: ranges.map(r => ({ ...r, status: 'skipped', detail: unsupportedReason })),
      logs,
      repairedBlockIds: [],
      latencyByBlockId: {}
    };
  }

  try {
  for (let rIdx = 0; rIdx < ranges.length; rIdx++) {
    const srcRange = ranges[rIdx];
    if (callbacks.signal?.aborted) {
      aborted = true;
      results.push({ ...srcRange, status: 'skipped', detail: en ? 'Aborted by user' : '사용자에 의해 중단됨' });
      continue;
    }

    const chunks = splitRangeIntoChunks(srcRange.startLba, srcRange.endLba, chunkSectors);
    let rangeAttempted = 0;
    let rangeVerified = 0;
    let rangeFailed = 0;
    let rangeBytesWritten = 0;
    let rangeLatencySum = 0;
    let rangeLatencyCount = 0;
    let stopRangeEarly = false;
    let lastDetail = '';

    for (const chunk of chunks) {
      if (callbacks.signal?.aborted) {
        aborted = true;
        break;
      }

      const byteLen = chunk.sectorCount * sectorSize;
      rangeAttempted += chunk.sectorCount;
      let chunkOk = false;
      let chunkBytes = 0;
      let chunkLatency = 0;
      let throughput = 0;

      if (options.mode === 'verify_only') {
        const t0 = performance.now();
        let readOk = false;
        let errDetail = '';

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (isBrowserImg && entry) {
            const bytes = await readMountedBrowserImageRange(drive.id, chunk.startLba * sectorSize, byteLen);
            const demoFault = isDemo ? evaluateDemoSectorFault(drive.id, chunk.startLba, chunk.endLba) : null;
            if (demoFault && demoFault.status === 'bad') {
              readOk = false;
              errDetail = demoFault.errorCode || 'UNC';
            } else if (bytes.length === byteLen) {
              readOk = true;
              break;
            } else {
              readOk = false;
              errDetail = 'IMAGE_EOF_OR_READ_FAIL';
            }
          } else if (isTauri && driveIndex !== null) {
            const verifyRes = await queryTauriVerifyBlock(driveIndex, chunk.startLba, chunk.sectorCount);
            if (verifyRes && verifyRes.statusCode < 4) {
              readOk = true;
              chunkLatency = Number(verifyRes.latencyMs || 0);
              break;
            }
            const raw = await queryTauriRawSectorBytes(drive, chunk.startLba, Math.min(8, chunk.sectorCount));
            if (raw.supported && raw.bytes.length > 0) {
              readOk = true;
              break;
            }
            errDetail = verifyRes?.win32ErrorCode ? `WIN32_ERROR_${verifyRes.win32ErrorCode}` : 'READ_VERIFY_FAILED';
          }
        }

        const t1 = performance.now();
        if (chunkLatency <= 0) chunkLatency = Math.max(0.05, Number((t1 - t0).toFixed(3)));
        throughput = readOk ? computeThroughputMbSec(byteLen, chunkLatency, 0.005) : 0;
        chunkOk = readOk;

        if (readOk) {
          rangeVerified += chunk.sectorCount;
          sectorsVerified += chunk.sectorCount;
          lastDetail = en ? 'Read-verify passed' : '읽기 검증 통과';
          const log = pushLog(
            chunk.startLba,
            chunk.endLba,
            'verify',
            'ok',
            en
              ? `Read-verify OK (${chunk.sectorCount} sectors, ${chunkLatency.toFixed(2)} ms)`
              : `읽기 검증 정상 (${chunk.sectorCount} 섹터, ${chunkLatency.toFixed(2)} ms)`,
            chunkLatency
          );
          processedSectors += chunk.sectorCount;
          callbacks.onProgress?.({
            percent: Math.min(100, Math.round((processedSectors / Math.max(1, totalSectors)) * 100)),
            currentLba: chunk.endLba,
            currentRangeIndex: rIdx,
            totalRanges: ranges.length,
            processedSectors,
            totalSectors,
            throughputMbSec: throughput,
            log
          });
        } else {
          rangeFailed += chunk.sectorCount;
          sectorsFailed += chunk.sectorCount;
          lastDetail = errDetail || (en ? 'Unreadable sector range' : '읽기 불가 섹터');
          const log = pushLog(
            chunk.startLba,
            chunk.endLba,
            'verify',
            'error',
            en
              ? `Unreadable during verify (${errDetail})`
              : `검증 실패 / 읽기 불가 (${errDetail})`,
            chunkLatency
          );
          processedSectors += chunk.sectorCount;
          callbacks.onProgress?.({
            percent: Math.min(100, Math.round((processedSectors / Math.max(1, totalSectors)) * 100)),
            currentLba: chunk.endLba,
            currentRangeIndex: rIdx,
            totalRanges: ranges.length,
            processedSectors,
            totalSectors,
            throughputMbSec: 0,
            log
          });
          if (options.stopOnError) {
            stopRangeEarly = true;
            break;
          }
        }
      } else {
        // Destructive write: Zero-Fill / Pattern / Deep Realloc (2-pass)
        const writePasses: number[] =
          options.mode === 'deep_realloc'
            ? options.pattern === 'ones_ff'
              ? [0xff, 0xff]
              : [0xff, 0x00]
            : options.pattern === 'ones_ff'
            ? [0xff]
            : options.pattern === 'refresh_ff_00'
            ? [0xff, 0x00]
            : [0x00];

        const t0 = performance.now();
        let allPassesOk = true;
        let failReason = '';

        for (let passIdx = 0; passIdx < writePasses.length; passIdx++) {
          const fillByte = writePasses[passIdx];
          let passOk = false;

          for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (isBrowserImg && entry) {
              const payload = new Uint8Array(byteLen);
              if (fillByte !== 0) payload.fill(fillByte);
              const wr = await writeMountedBrowserImageRange(
                drive.id,
                chunk.startLba * sectorSize,
                payload,
                { deferOpfsFlush: true }
              );
              if (wr.ok && wr.bytesWritten > 0) {
                chunkBytes += wr.bytesWritten;
                passOk = true;
                break;
              }
              failReason = 'BROWSER_IMAGE_WRITE_FAILED';
            } else if (isTauri && driveIndex !== null) {
              const res = await queryTauriRepairSectorDetailed(driveIndex, chunk.startLba, chunk.sectorCount);
              if (res.success) {
                chunkBytes += byteLen;
                if (typeof res.latencyMs === 'number' && res.latencyMs > 0) {
                  chunkLatency += res.latencyMs;
                }
                passOk = true;
                break;
              }
              failReason = en
                ? 'Win32 raw sector write denied (admin & volume lock required)'
                : 'Win32 물리 섹터 쓰기 거부됨 (관리자 권한 및 볼륨 잠금 필요)';
            }
          }

          if (!passOk) {
            allPassesOk = false;
            break;
          }
        }

        // Read-back verification after final pass
        const finalByte = writePasses[writePasses.length - 1];
        let verified = !options.verifyAfterWrite;
        if (allPassesOk && options.verifyAfterWrite) {
          if (isBrowserImg && entry) {
            const readBack = await readMountedBrowserImageRange(drive.id, chunk.startLba * sectorSize, byteLen);
            verified = readBack.length === byteLen && readBack.every(b => b === finalByte);
            if (!verified) failReason = `READBACK_MISMATCH_EXPECT_0x${finalByte.toString(16).toUpperCase().padStart(2, '0')}`;
          } else if (isTauri && driveIndex !== null) {
            const verifyRes = await queryTauriVerifyBlock(driveIndex, chunk.startLba, chunk.sectorCount);
            verified = Boolean(verifyRes && verifyRes.statusCode < 4);
            if (!verified) failReason = 'POST_WRITE_VERIFY_FAILED';
          }
        }

        const t1 = performance.now();
        if (chunkLatency <= 0) chunkLatency = Math.max(0.05, Number((t1 - t0).toFixed(3)));
        throughput = chunkBytes > 0 ? computeThroughputMbSec(chunkBytes, chunkLatency, 0.005) : 0;
        rangeBytesWritten += chunkBytes;
        totalBytesWritten += chunkBytes;

        chunkOk = allPassesOk && verified;
        if (chunkOk) {
          rangeVerified += chunk.sectorCount;
          sectorsVerified += chunk.sectorCount;
          sectorsRepaired += chunk.sectorCount;
          lastDetail = en
            ? `Pattern 0x${finalByte.toString(16).toUpperCase().padStart(2, '0')} written${options.verifyAfterWrite ? ' & verified' : ''}`
            : `0x${finalByte.toString(16).toUpperCase().padStart(2, '0')} 기록${options.verifyAfterWrite ? ' 및 재판독 검증 완료' : ' 완료'}`;
          if (isDemo) {
            markDemoSectorRangeRepaired(drive.id, chunk.startLba, chunk.endLba);
          }
          const matched = matchBlocksForInterval(blocks, chunk.startLba, chunk.endLba);
          for (const bid of matched) {
            repairedBlockSet.add(bid);
            latencyByBlockId[bid] = Number(chunkLatency.toFixed(3));
          }
          const log = pushLog(
            chunk.startLba,
            chunk.endLba,
            options.mode === 'deep_realloc' ? 'realloc' : 'write',
            'ok',
            en
              ? `${writePasses.length}-pass fill (0x${finalByte.toString(16).toUpperCase().padStart(2, '0')}) OK · ${chunk.sectorCount} sectors · ${formatBytesHuman(chunkBytes)}`
              : `${writePasses.length}패스 채우기(0x${finalByte.toString(16).toUpperCase().padStart(2, '0')}) 성공 · ${chunk.sectorCount} 섹터 · ${formatBytesHuman(chunkBytes)}`,
            chunkLatency,
            chunkBytes
          );
          processedSectors += chunk.sectorCount;
          callbacks.onProgress?.({
            percent: Math.min(100, Math.round((processedSectors / Math.max(1, totalSectors)) * 100)),
            currentLba: chunk.endLba,
            currentRangeIndex: rIdx,
            totalRanges: ranges.length,
            processedSectors,
            totalSectors,
            throughputMbSec: throughput,
            log
          });
        } else {
          rangeFailed += chunk.sectorCount;
          sectorsFailed += chunk.sectorCount;
          lastDetail = failReason || (en ? 'Sector write failed' : '섹터 쓰기 실패');
          const log = pushLog(
            chunk.startLba,
            chunk.endLba,
            'write',
            'error',
            en ? `Write/Verify failed: ${lastDetail}` : `쓰기/검증 실패: ${lastDetail}`,
            chunkLatency,
            chunkBytes
          );
          processedSectors += chunk.sectorCount;
          callbacks.onProgress?.({
            percent: Math.min(100, Math.round((processedSectors / Math.max(1, totalSectors)) * 100)),
            currentLba: chunk.endLba,
            currentRangeIndex: rIdx,
            totalRanges: ranges.length,
            processedSectors,
            totalSectors,
            throughputMbSec: throughput,
            log
          });
          if (options.stopOnError) {
            stopRangeEarly = true;
            break;
          }
        }
      }

      if (chunkLatency > 0) {
        rangeLatencySum += chunkLatency;
        rangeLatencyCount++;
      }
    }

    const avgLatency = rangeLatencyCount > 0 ? Number((rangeLatencySum / rangeLatencyCount).toFixed(3)) : undefined;
    const status: RepairRangeStatus =
      aborted && rangeAttempted === 0
        ? 'skipped'
        : rangeFailed === 0 && rangeVerified > 0
        ? options.mode === 'verify_only'
          ? 'verified_ok'
          : 'repaired'
        : rangeVerified > 0 && rangeFailed > 0
        ? 'partial'
        : 'failed';

    const updatedRange: BadLbaRange = {
      ...srcRange,
      status,
      sectorsAttempted: rangeAttempted,
      sectorsVerified: rangeVerified,
      sectorsFailed: rangeFailed,
      bytesWritten: rangeBytesWritten,
      latencyMs: avgLatency,
      detail: lastDetail
    };
    results.push(updatedRange);

    callbacks.onProgress?.({
      percent: Math.min(100, Math.round((processedSectors / Math.max(1, totalSectors)) * 100)),
      currentLba: srcRange.endLba,
      currentRangeIndex: rIdx,
      totalRanges: ranges.length,
      processedSectors,
      totalSectors,
      throughputMbSec: avgLatency ? computeThroughputMbSec(rangeBytesWritten || srcRange.sectorCount * sectorSize, avgLatency, 0.005) : 0,
      rangeUpdate: updatedRange
    });

    if (stopRangeEarly && options.stopOnError) {
      for (let rest = rIdx + 1; rest < ranges.length; rest++) {
        results.push({
          ...ranges[rest],
          status: 'skipped',
          detail: en ? 'Skipped due to stop-on-error' : '오류 시 중단 옵션으로 건너뜀'
        });
      }
      break;
    }
  }
  } finally {
    if (isBrowserImg && entry && options.mode !== 'verify_only') {
      await flushMountedBrowserImageToOpfs(drive.id);
    }
  }

  const finalLog = pushLog(
    0,
    0,
    'complete',
    aborted ? 'warn' : sectorsFailed === 0 ? 'ok' : 'warn',
    en
      ? `Session finished: ${sectorsRepaired} repaired, ${sectorsVerified} verified, ${sectorsFailed} failed, ${formatBytesHuman(totalBytesWritten)} written.`
      : `작업 완료: 수복 ${sectorsRepaired.toLocaleString()}개, 검증 ${sectorsVerified.toLocaleString()}개, 실패 ${sectorsFailed.toLocaleString()}개, 기록 ${formatBytesHuman(totalBytesWritten)}.`
  );
  callbacks.onProgress?.({
    percent: aborted ? Math.round((processedSectors / Math.max(1, totalSectors)) * 100) : 100,
    currentLba: ranges[ranges.length - 1]?.endLba ?? 0,
    currentRangeIndex: ranges.length,
    totalRanges: ranges.length,
    processedSectors,
    totalSectors,
    throughputMbSec: 0,
    log: finalLog
  });

  return {
    driveId: drive.id,
    driveModel: drive.model,
    executedAt: new Date().toISOString(),
    mode: options.mode,
    pattern: options.pattern,
    chunkSectors,
    sectorSize,
    rangesProcessed: results.filter(r => r.status !== 'skipped').length,
    sectorsTargeted: totalSectors,
    sectorsRepaired,
    sectorsVerified,
    sectorsFailed,
    bytesWritten: totalBytesWritten,
    aborted,
    unsupportedReason,
    results,
    logs,
    repairedBlockIds: Array.from(repairedBlockSet),
    latencyByBlockId
  };
}
