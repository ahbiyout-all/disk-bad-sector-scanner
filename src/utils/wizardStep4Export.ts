/**
 * @file wizardStep4Export.ts
 * @brief Pure filtering, sorting, summary aggregation, manifest JSON, CSV, and
 *        filename utilities extracted from UserRecoveryWizardModal Step 4.
 * @license Apache-2.0
 */

import type {
  ArtifactCollisionState,
  ArtifactValidationState,
  DetectedPartitionSummary,
  RecoverabilityGrade,
  RecoveredFileArtifact
} from './realRecoveryEngine';
import {
  decodeTextWithAutoEncoding,
  detectZeroPaddedOffsetRanges,
  extractImageMetadataSummary,
  extractPdfMetadataSummary,
  identifyDuplicateArtifactIds,
  isExistingFolderFile,
  isLowValueSystemNoise,
  parseZipCentralDirectoryPreview
} from './recoveryEnhancements';
import type { WizardResultSummary } from './scanResultDocument';
import { extractArtifactParentFolder } from './wizardExportHelpers';

export type RecoveryTriagePreset = 'all' | 'safe' | 'partial';
export type RecoveryEntryStatusFilter = 'all' | 'recovery_target' | 'existing';
export type RecoverySourceFilter = 'all' | 'recycle_bin' | 'fs_meta' | 'orphan' | 'carved';
export type RecoverySizeFilter = 'all' | 'lt_100k' | '100k_10m' | 'gt_10m' | 'custom';
export type RecoveryTimeFilter = 'all' | 'has_ts' | '24h' | '7d' | '30d';
export type RecoverySortField = 'grade' | 'name' | 'size' | 'deletedAt' | 'lba';

export interface RecoveryGradeSummaryCounts {
  total: number;
  safeCount: number;
  partialCount: number;
  recycleCount: number;
  noiseCount: number;
  duplicateCount?: number;
  cleanHiddenCount?: number;
  existingCount: number;
  recoveryTargetCount: number;
}

export interface RecoveryExtensionCount {
  ext: string;
  count: number;
}

export interface RecoveryArtifactFilterState {
  triagePreset: RecoveryTriagePreset;
  entryStatusFilter: RecoveryEntryStatusFilter;
  gradeFilter: 'all' | RecoverabilityGrade;
  hideNoiseArtifacts: boolean;
  hideDuplicateArtifacts?: boolean;
  sourceFilter: RecoverySourceFilter;
  sizeFilter: RecoverySizeFilter;
  customMinKb: string;
  customMaxKb: string;
  timeFilter: RecoveryTimeFilter;
  selectedFolderPath: string;
  artifactCategoryFilter: string;
  artifactExtFilter: string;
  artifactCollisionFilter: string;
  artifactValidationFilter: string;
  sortField: RecoverySortField;
  sortDir: 'asc' | 'desc';
  partitionFilter?: 'all' | 'carved' | number;
}

export function computeGradeSummaryCounts(
  artifacts: RecoveredFileArtifact[]
): RecoveryGradeSummaryCounts {
  let safeCount = 0;
  let partialCount = 0;
  let recycleCount = 0;
  let noiseCount = 0;
  let existingCount = 0;
  let recoveryTargetCount = 0;

  for (const a of artifacts) {
    const g = a.recoverabilityGrade || 'C';
    const isExisting = isExistingFolderFile(a);
    if (isExisting) existingCount++;
    else recoveryTargetCount++;
    if (g === 'A' || g === 'B') safeCount++;
    if (g === 'A' || g === 'B' || g === 'C' || g === 'D') partialCount++;
    if (a.recycleBinRecovered) recycleCount++;
    if (isLowValueSystemNoise(a)) noiseCount++;
  }

  const duplicateIds = identifyDuplicateArtifactIds(artifacts);
  let cleanHiddenCount = 0;
  for (const a of artifacts) {
    if (isLowValueSystemNoise(a) || duplicateIds.has(a.id)) cleanHiddenCount++;
  }
  return {
    total: artifacts.length,
    safeCount,
    partialCount,
    recycleCount,
    noiseCount,
    duplicateCount: duplicateIds.size,
    cleanHiddenCount,
    existingCount,
    recoveryTargetCount
  };
}

export function computeAvailableExtensions(
  artifacts: RecoveredFileArtifact[]
): RecoveryExtensionCount[] {
  const counts = new Map<string, number>();
  for (const a of artifacts) {
    const ext = (a.extension || 'bin').toLowerCase();
    counts.set(ext, (counts.get(ext) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([ext, count]) => ({ ext, count }))
    .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext));
}

export function filterAndSortRecoveryArtifacts(
  artifacts: RecoveredFileArtifact[],
  filters: RecoveryArtifactFilterState,
  matcher: ((value: string) => boolean) | null,
  nowMs: number = Date.now()
): RecoveredFileArtifact[] {
  const minCustomBytes = Number(filters.customMinKb) > 0 ? Number(filters.customMinKb) * 1024 : 0;
  const maxCustomBytes = Number(filters.customMaxKb) > 0 ? Number(filters.customMaxKb) * 1024 : Infinity;
  const timeWindowMs =
    filters.timeFilter === '24h'
      ? 24 * 3600 * 1000
      : filters.timeFilter === '7d'
      ? 7 * 24 * 3600 * 1000
      : filters.timeFilter === '30d'
      ? 30 * 24 * 3600 * 1000
      : 0;

  const duplicateIds = filters.hideDuplicateArtifacts
    ? identifyDuplicateArtifactIds(artifacts)
    : null;

  const matched = artifacts.filter(a => {
    const g: RecoverabilityGrade = a.recoverabilityGrade || 'C';
    const isExisting = isExistingFolderFile(a);
    if (filters.entryStatusFilter === 'existing' && !isExisting) return false;
    if (filters.entryStatusFilter === 'recovery_target' && isExisting) return false;
    if (filters.triagePreset === 'safe' && g !== 'A' && g !== 'B') return false;
    if (filters.triagePreset === 'partial' && g === 'F') return false;
    if (filters.gradeFilter !== 'all' && g !== filters.gradeFilter) return false;
    if (filters.hideNoiseArtifacts && isLowValueSystemNoise(a)) return false;
    if (duplicateIds && duplicateIds.has(a.id)) return false;
    if (filters.partitionFilter !== undefined && filters.partitionFilter !== 'all') {
      if (filters.partitionFilter === 'carved') {
        const isUnassignedCarved =
          a.partitionStartLba === undefined &&
          (a.entryStatus === 'carved' || a.collisionState === 'carved_unallocated');
        if (!isUnassignedCarved) return false;
      } else if (a.partitionStartLba !== filters.partitionFilter) {
        return false;
      }
    }

    if (filters.sourceFilter !== 'all') {
      const isCarved =
        a.collisionState === 'carved_unallocated' ||
        (a.journalSource || '').toLowerCase().includes('carv');
      if (filters.sourceFilter === 'recycle_bin' && !a.recycleBinRecovered) return false;
      if (filters.sourceFilter === 'orphan' && !a.isOrphanPath) return false;
      if (filters.sourceFilter === 'carved' && !isCarved) return false;
      if (filters.sourceFilter === 'fs_meta' && (a.recycleBinRecovered || a.isOrphanPath || isCarved)) {
        return false;
      }
    }

    if (filters.sizeFilter !== 'all') {
      if (filters.sizeFilter === 'lt_100k' && a.sizeBytes >= 100 * 1024) return false;
      if (filters.sizeFilter === '100k_10m' && (a.sizeBytes < 100 * 1024 || a.sizeBytes > 10 * 1024 * 1024)) {
        return false;
      }
      if (filters.sizeFilter === 'gt_10m' && a.sizeBytes <= 10 * 1024 * 1024) return false;
      if (filters.sizeFilter === 'custom' && (a.sizeBytes < minCustomBytes || a.sizeBytes > maxCustomBytes)) {
        return false;
      }
    }

    if (filters.timeFilter !== 'all') {
      const iso = a.deletedTimestampIso || a.modifiedTimestampIso;
      if (!iso) return false;
      if (timeWindowMs > 0) {
        const tsMs = Date.parse(iso);
        if (!Number.isFinite(tsMs) || nowMs - tsMs > timeWindowMs) return false;
      }
    }

    if (filters.selectedFolderPath !== '__ALL__') {
      const parentLower = extractArtifactParentFolder(a).toLowerCase();
      const selectedLower = filters.selectedFolderPath.toLowerCase();
      if (selectedLower === '\\') {
        if (parentLower !== '\\') return false;
      } else if (parentLower !== selectedLower && !parentLower.startsWith(`${selectedLower}\\`)) {
        return false;
      }
    }
    if (filters.artifactCategoryFilter !== 'all' && a.category !== filters.artifactCategoryFilter) return false;
    if (filters.artifactExtFilter !== 'all' && (a.extension || 'bin').toLowerCase() !== filters.artifactExtFilter) {
      return false;
    }
    if (filters.artifactCollisionFilter !== 'all') {
      const state: ArtifactCollisionState = a.collisionState || 'intact';
      if (state !== filters.artifactCollisionFilter) return false;
    }
    if (filters.artifactValidationFilter !== 'all') {
      const vState: ArtifactValidationState = a.validationState || 'unverified';
      if (vState !== filters.artifactValidationFilter) return false;
    }
    if (!matcher) return true;
    return (
      matcher(a.name) ||
      matcher(a.path) ||
      matcher(a.sourceMethod) ||
      matcher(a.journalSource || '') ||
      matcher(a.conflictingOwnerHint || '') ||
      matcher(a.validationNote || '') ||
      matcher(a.recycleBinOriginalPath || '') ||
      matcher(a.originalNameSource || '') ||
      matcher(a.originalNameFallback || '')
    );
  });

  const dirMul = filters.sortDir === 'asc' ? 1 : -1;
  matched.sort((a, b) => {
    let cmp = 0;
    if (filters.sortField === 'grade') {
      cmp = (a.recoverabilityScore ?? a.confidencePct) - (b.recoverabilityScore ?? b.confidencePct);
      if (cmp === 0) {
        const aEx = isExistingFolderFile(a) ? 1 : 0;
        const bEx = isExistingFolderFile(b) ? 1 : 0;
        if (aEx !== bEx) return aEx - bEx; // Keep recovery targets before existing files on grade ties
        cmp = a.sizeBytes - b.sizeBytes;
      }
    } else if (filters.sortField === 'name') {
      cmp = a.name.localeCompare(b.name);
    } else if (filters.sortField === 'size') {
      cmp = a.sizeBytes - b.sizeBytes;
    } else if (filters.sortField === 'lba') {
      cmp = a.startLba - b.startLba;
    } else if (filters.sortField === 'deletedAt') {
      const ta = Date.parse(a.deletedTimestampIso || a.modifiedTimestampIso || '');
      const tb = Date.parse(b.deletedTimestampIso || b.modifiedTimestampIso || '');
      const va = Number.isFinite(ta) ? ta : -Infinity;
      const vb = Number.isFinite(tb) ? tb : -Infinity;
      if (va === -Infinity && vb === -Infinity) cmp = 0;
      else if (va === -Infinity) return 1; // keep missing timestamps at bottom
      else if (vb === -Infinity) return -1;
      else cmp = va - vb;
    }
    if (cmp !== 0) return cmp * dirMul;
    return a.name.localeCompare(b.name);
  });
  return matched;
}

export function buildRecoveryManifestItem(
  item: RecoveredFileArtifact,
  exportRelPath: string,
  sizeBytes: number,
  crc32Unsigned: number,
  sha256Hex?: string
): Record<string, unknown> {
  return {
    exportPath: exportRelPath,
    originalPath: item.recycleBinOriginalPath || item.path,
    sizeBytes,
    crc32Hex: `0x${(crc32Unsigned >>> 0).toString(16).toUpperCase().padStart(8, '0')}`,
    ...(sha256Hex ? { sha256Hex } : {}),
    startLba: item.startLba,
    recoverabilityGrade: item.recoverabilityGrade || 'C',
    recoverabilityScore: item.recoverabilityScore ?? item.confidencePct,
    confidencePct: item.confidencePct,
    collisionState: item.collisionState || 'intact',
    conflictPct: item.conflictPct ?? 0,
    conflictingOwnerHint: item.conflictingOwnerHint || null,
    validationState: item.validationState || 'unverified',
    validationNote: item.validationNote || null,
    zeroPaddedSectors: item.zeroPaddedSectors ?? 0,
    isFragmented: Boolean(item.isFragmented),
    fragmentCount: item.fragmentCount ?? 1,
    recycleBinRecovered: Boolean(item.recycleBinRecovered),
    damageReport: item.damageReport || null,
    journalSource: item.journalSource || item.sourceMethod,
    deletedTimestampIso: item.deletedTimestampIso || null,
    ...(item.partitionIndex !== undefined ? { partitionIndex: item.partitionIndex } : {}),
    ...(item.partitionLabel ? { partitionLabel: item.partitionLabel } : {}),
    ...(item.partitionStartLba !== undefined ? { partitionStartLba: item.partitionStartLba } : {})
  };
}

export function buildRecoveryManifestJson(params: {
  engineLabel: string;
  scenario: string;
  preserveFolderStructure: boolean;
  files: Array<Record<string, unknown>>;
  totalRetries?: number;
  totalZeroPaddedSectors?: number;
  generatedAt?: string;
}): string {
  const payload: Record<string, unknown> = {
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    engine: params.engineLabel,
    scenario: params.scenario,
    preserveFolderStructure: params.preserveFolderStructure,
    totalFiles: params.files.length
  };
  if (typeof params.totalRetries === 'number') {
    payload.totalRetries = params.totalRetries;
  }
  if (typeof params.totalZeroPaddedSectors === 'number') {
    payload.totalZeroPaddedSectors = params.totalZeroPaddedSectors;
  }
  payload.files = params.files;
  return JSON.stringify(payload, null, 2);
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const isNumericValue = typeof value === 'number' && Number.isFinite(value);
  const str =
    !isNumericValue && /^[=+\-@\t\r]/.test(raw) && !/^-\d+(?:\.\d+)?$/.test(raw)
      ? `'${raw}`
      : raw;
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildArtifactCsv(
  artifacts: RecoveredFileArtifact[],
  sourceDiskName?: string
): string {
  const includeDisk = Boolean(sourceDiskName && sourceDiskName.trim());
  const includePartition = artifacts.some(a => a.partitionLabel || a.partitionStartLba !== undefined);
  const header = [
    ...(includeDisk ? ['SourceDisk'] : []),
    ...(includePartition ? ['Partition'] : []),
    'Name',
    'Path',
    'Extension',
    'SizeBytes',
    'StartLBA',
    'Grade',
    'Score',
    'CollisionState',
    'ValidationState',
    'Timestamp'
  ];
  const lines = [header.join(',')];
  const diskCell = includeDisk ? sourceDiskName!.trim() : '';
  for (const a of artifacts) {
    lines.push(
      [
        ...(includeDisk ? [diskCell] : []),
        ...(includePartition ? [a.partitionLabel || (a.entryStatus === 'carved' ? 'Carved' : '')] : []),
        a.name,
        a.recycleBinOriginalPath || a.path,
        a.extension || '',
        a.sizeBytes,
        a.startLba,
        a.recoverabilityGrade || 'C',
        a.recoverabilityScore ?? a.confidencePct,
        a.collisionState || 'intact',
        a.validationState || 'unverified',
        a.deletedTimestampIso || a.modifiedTimestampIso || ''
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

export function buildRecoveredZipFilename(scenario: string, timestampMs: number = Date.now()): string {
  return `DiskSentinel-Recovered-${scenario}-${timestampMs}.zip`;
}

export function buildArtifactCsvFilename(scenario: string, timestampMs: number = Date.now()): string {
  return `DiskSentinel-Artifacts-${scenario}-${timestampMs}.csv`;
}

export function buildScanDocumentFilename(scenario: string, timestampMs: number = Date.now()): string {
  return `DiskSentinel-Scan-${scenario}-${timestampMs}.dsscan.json`;
}

export function buildRecoveryReportFilename(scenario: string, timestampMs: number = Date.now()): string {
  return `DiskSentinel-Recovery-${scenario}-${timestampMs}.json`;
}

export function computePartitionTabsForArtifacts(
  gradedArtifacts: RecoveredFileArtifact[],
  resultSummary: WizardResultSummary | null
): Array<DetectedPartitionSummary & { count: number; safeCount: number }> {
  const countByLba = new Map<number, number>();
  const safeByLba = new Map<number, number>();
  for (const a of gradedArtifacts) {
    if (a.partitionStartLba !== undefined) {
      countByLba.set(a.partitionStartLba, (countByLba.get(a.partitionStartLba) || 0) + 1);
      if (a.recoverabilityGrade === 'A' || a.recoverabilityGrade === 'B') {
        safeByLba.set(a.partitionStartLba, (safeByLba.get(a.partitionStartLba) || 0) + 1);
      }
    }
  }
  const summaryParts =
    resultSummary?.type === 'deleted_files' || resultSummary?.type === 'formatted_drive'
      ? resultSummary.detectedPartitions
      : undefined;
  if (summaryParts && summaryParts.length > 0) {
    return summaryParts.map(p => ({
      ...p,
      count: countByLba.get(p.startLba) ?? 0,
      safeCount: safeByLba.get(p.startLba) ?? 0
    }));
  }
  const derived = new Map<number, DetectedPartitionSummary & { count: number; safeCount: number }>();
  for (const a of gradedArtifacts) {
    if (a.partitionStartLba === undefined) continue;
    const isSafe = a.recoverabilityGrade === 'A' || a.recoverabilityGrade === 'B';
    const existing = derived.get(a.partitionStartLba);
    if (existing) {
      existing.count++;
      if (isSafe) existing.safeCount++;
      if (a.startLba > existing.endLba) existing.endLba = a.startLba;
    } else {
      const idx = a.partitionIndex ?? derived.size + 1;
      derived.set(a.partitionStartLba, {
        index: idx,
        startLba: a.partitionStartLba,
        endLba: a.startLba,
        filesystem: (a.partitionLabel || '').replace(/^P\d+\s*/i, '') || 'Volume',
        label: a.partitionLabel || `P${idx}`,
        scheme: a.partitionScheme || 'DIRECT',
        count: 1,
        safeCount: isSafe ? 1 : 0
      });
    }
  }
  return Array.from(derived.values()).sort((a, b) => a.index - b.index || a.startLba - b.startLba);
}

const PREVIEW_TEXT_EXTENSIONS = new Set([
  'txt', 'json', 'jsn', 'xml', 'csv', 'log', 'md', 'ini', 'html', 'htm',
  'sql', 'ts', 'tsx', 'js', 'yaml', 'yml', 'cfg', 'conf', 'rtf', 'pdf'
]);

export function buildPreviewDerivedSummary(
  previewArtifact: RecoveredFileArtifact | null,
  previewBytes: Uint8Array | null
) {
  if (!previewArtifact || !previewBytes) return null;
  const ext = (previewArtifact.extension || '').toLowerCase();
  const zipInfo =
    ['zip', 'docx', 'xlsx', 'pptx', 'jar', 'apk', 'odt'].includes(ext) ||
    (previewBytes.length >= 4 &&
      previewBytes[0] === 0x50 &&
      previewBytes[1] === 0x4b &&
      previewBytes[2] === 0x03 &&
      previewBytes[3] === 0x04)
      ? parseZipCentralDirectoryPreview(previewBytes)
      : null;
  const imageMeta = ['jpg', 'jpeg', 'png'].includes(ext)
    ? extractImageMetadataSummary(previewBytes, ext)
    : null;
  const pdfMeta = ext === 'pdf' ? extractPdfMetadataSummary(previewBytes) : null;
  const isTextLike = PREVIEW_TEXT_EXTENSIONS.has(ext);
  return {
    zipInfo,
    imageMeta,
    pdfMeta,
    isTextLike,
    decodedText: isTextLike ? decodeTextWithAutoEncoding(previewBytes) : null,
    zeroRuns: detectZeroPaddedOffsetRanges(previewBytes, 512)
  };
}

