/**
 * @file partitionEnhancements.ts
 * @brief Advanced Partition Recovery Toolkit:
 *        - 4-axis A-F Partition Confidence Grading
 *        - Multi-source deduplication & LBA Overlap Weighted-Interval Solver
 *        - Standard IEEE 802.3 CRC32 GPT (Primary + Backup) & MBR Table Builder
 *        - Pre-patch LBA Backup Package & Byte-Level Sector Diff Generator
 * @license Apache-2.0
 */

import { crc32IeeePartition } from './partitionParser';
import type {
  RealPartitionRecoveryResult,
  RecoverabilityGrade,
  RecoveredPartitionArtifact
} from './realRecoveryEngine';
import { base64ToUint8Array, uint8ArrayToBase64 } from './scanResultDocument';

export type PartitionDiscoverySource =
  | 'Primary GPT'
  | 'Backup GPT'
  | 'MBR'
  | 'Orphan VBR'
  | 'Backup VBR'
  | 'Superblock';

export interface PartitionGradeBreakdown {
  tableIntegrity: number;       // 0-25
  bootOrSuperblock: number;     // 0-25
  alignmentAndBounds: number;   // 0-25
  fsRootAccessibility: number;  // 0-25
}

export interface PartitionPatchSegment {
  label: string;
  lbaStart: number;
  sectorCount: number;
  byteOffset: number;
  beforeBytes: Uint8Array;
  afterBytes: Uint8Array;
  beforeCrc32Hex: string;
  afterCrc32Hex: string;
  changedByteCount: number;
}

export interface PartitionPatchDiffRow {
  region: string;
  lbaRange: string;
  description: string;
  beforeSummary: string;
  afterSummary: string;
  beforeHexSnippet: string;
  afterHexSnippet: string;
  hasChanges: boolean;
}

export interface PartitionRollbackBackupPackage {
  magic: 'DISKSENTINEL_LBA_BACKUP_V1';
  createdAtIso: string;
  sectorSize: number;
  totalSectors: number;
  segments: Array<{
    label: string;
    lbaStart: number;
    byteOffset: number;
    lengthBytes: number;
    beforeBase64: string;
    beforeCrc32Hex: string;
  }>;
}

export interface PartitionPatchPlan {
  targetScheme: 'GPT' | 'MBR';
  selectedPartitionCount: number;
  skippedPartitionCount: number;
  diskGuid: string;
  segments: PartitionPatchSegment[];
  diffRows: PartitionPatchDiffRow[];
  totalChangedBytes: number;
  gptHeaderCrc32Hex?: string;
  gptEntriesCrc32Hex?: string;
  backupHeaderCrc32Hex?: string;
  backupPackageJson: string;
  backupPrimaryRawBin: Uint8Array;
}

function toCrcHex(crc: number): string {
  return `0x${(crc >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

function scoreToPartitionGrade(score: number): RecoverabilityGrade {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 40) return 'D';
  return 'F';
}

function normalizeFsGroup(fs: string): string {
  const upper = fs.toUpperCase();
  if (upper.includes('NTFS')) return 'NTFS';
  if (upper.includes('EXFAT')) return 'EXFAT';
  if (upper.includes('FAT32')) return 'FAT32';
  if (upper.includes('EXT4') || upper.includes('EXT3') || upper.includes('EXT2')) return 'EXT';
  if (upper.includes('XFS')) return 'XFS';
  if (upper.includes('BTRFS')) return 'BTRFS';
  if (upper.includes('APFS')) return 'APFS';
  if (upper.includes('HFS')) return 'HFS';
  if (upper.includes('SWAP')) return 'SWAP';
  return upper;
}

export function gradeRecoveredPartition(
  p: RecoveredPartitionArtifact,
  totalMediaSectors: number,
  tableCrcHints?: {
    primaryGptHeaderValid?: boolean;
    primaryGptEntriesValid?: boolean;
    backupGptHeaderValid?: boolean;
    backupGptEntriesValid?: boolean;
    mbrSigValid?: boolean;
  }
): {
  confidenceScore: number;
  grade: RecoverabilityGrade;
  breakdown: PartitionGradeBreakdown;
} {
  const sources = p.discoverySources && p.discoverySources.length > 0 ? p.discoverySources : [
    p.scheme === 'GPT' ? 'Primary GPT' : p.scheme === 'MBR' ? 'MBR' : 'Orphan VBR'
  ];

  // Axis 1: Partition Table & CRC32 Integrity (0-25)
  let tableIntegrity = 14;
  if (sources.includes('Primary GPT')) {
    if (tableCrcHints?.primaryGptHeaderValid !== false && tableCrcHints?.primaryGptEntriesValid !== false) {
      tableIntegrity = 25;
    } else if (sources.includes('Backup GPT') && tableCrcHints?.backupGptHeaderValid) {
      tableIntegrity = 23;
    } else {
      tableIntegrity = 16;
    }
  } else if (sources.includes('Backup GPT')) {
    tableIntegrity = tableCrcHints?.backupGptHeaderValid && tableCrcHints?.backupGptEntriesValid ? 23 : 19;
  } else if (sources.includes('MBR')) {
    tableIntegrity = tableCrcHints?.mbrSigValid !== false ? 21 : 14;
  } else if (sources.includes('Backup VBR') && sources.includes('Orphan VBR')) {
    tableIntegrity = 17;
  } else {
    tableIntegrity = 14;
  }

  // Axis 2: VBR / Superblock Verification (0-25)
  let bootOrSuperblock = 9;
  if (p.vbrValid && p.backupVbrVerified) {
    bootOrSuperblock = 25;
  } else if (p.vbrValid || p.superblockVerified) {
    bootOrSuperblock = 23;
  } else if (p.backupVbrVerified) {
    bootOrSuperblock = 18;
  } else if (p.typeName.toUpperCase().includes('RESERVED') || p.typeName.toUpperCase().includes('EFI')) {
    bootOrSuperblock = 17;
  }

  // Axis 3: 4K Alignment & Physical LBA Bounds (0-25)
  let alignmentAndBounds = 4;
  const inBounds = p.startLba > 0 && p.sectorCount > 0 && (totalMediaSectors <= 0 || p.endLba < totalMediaSectors);
  const slightOvershoot = p.startLba > 0 && p.sectorCount > 0 && totalMediaSectors > 0 && p.endLba >= totalMediaSectors && p.startLba < totalMediaSectors;
  if (inBounds && p.is4kAligned) {
    alignmentAndBounds = 25;
  } else if (inBounds) {
    alignmentAndBounds = 19;
  } else if (slightOvershoot) {
    alignmentAndBounds = p.is4kAligned ? 13 : 9;
  }

  // Axis 4: Root Directory / Metadata Structure Readability (0-25)
  let fsRootAccessibility = 8;
  if (p.fsRootVerified) {
    fsRootAccessibility = 25;
  } else if (p.vbrValid || p.superblockVerified || p.backupVbrVerified) {
    fsRootAccessibility = 18;
  } else if (inBounds && p.scheme !== 'VBR_ORPHAN') {
    fsRootAccessibility = 13;
  }

  const confidenceScore = Math.max(
    0,
    Math.min(100, tableIntegrity + bootOrSuperblock + alignmentAndBounds + fsRootAccessibility)
  );
  return {
    confidenceScore,
    grade: scoreToPartitionGrade(confidenceScore),
    breakdown: {
      tableIntegrity,
      bootOrSuperblock,
      alignmentAndBounds,
      fsRootAccessibility
    }
  };
}

/**
 * Weighted Interval Scheduling DP to select the highest-scoring non-overlapping set of partitions.
 */
export function solveOptimalNonOverlappingPartitionIds(
  partitions: RecoveredPartitionArtifact[]
): Set<string> {
  const valid = partitions
    .filter(p => p.startLba > 0 && p.sectorCount > 0 && p.endLba >= p.startLba)
    .slice()
    .sort((a, b) => a.endLba - b.endLba || a.startLba - b.startLba);

  const n = valid.length;
  if (n === 0) return new Set();

  const weights = valid.map(p => {
    const score = p.confidenceScore ?? 50;
    const isBootOrTable = p.scheme !== 'VBR_ORPHAN' ? 2 : 0;
    const rootBonus = p.fsRootVerified ? 3 : 0;
    return score + isBootOrTable + rootBonus;
  });

  // pIdx[i] = largest index j < i where valid[j].endLba < valid[i].startLba
  const prevCompat = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let lo = 0;
    let hi = i - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (valid[mid].endLba < valid[i].startLba) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    prevCompat[i] = found;
  }

  const dp = new Array<number>(n).fill(0);
  const take = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const incl = weights[i] + (prevCompat[i] >= 0 ? dp[prevCompat[i]] : 0);
    const excl = i > 0 ? dp[i - 1] : 0;
    if (incl >= excl) {
      dp[i] = incl;
      take[i] = true;
    } else {
      dp[i] = excl;
      take[i] = false;
    }
  }

  const selected = new Set<string>();
  let cur = n - 1;
  while (cur >= 0) {
    if (take[cur]) {
      selected.add(valid[cur].id || `part-${valid[cur].startLba}-${valid[cur].index}`);
      cur = prevCompat[cur];
    } else {
      cur -= 1;
    }
  }
  return selected;
}

/**
 * Deduplicates partition candidates sharing start LBA, computes 4-axis A-F grades,
 * identifies LBA overlaps, and tags optimal non-overlapping recommendations.
 */
export function enrichPartitionsWithGradingAndConflicts(
  rawPartitions: RecoveredPartitionArtifact[],
  totalMediaSectors: number,
  tableCrcHints?: {
    primaryGptHeaderValid?: boolean;
    primaryGptEntriesValid?: boolean;
    backupGptHeaderValid?: boolean;
    backupGptEntriesValid?: boolean;
    mbrSigValid?: boolean;
  }
): {
  partitions: RecoveredPartitionArtifact[];
  conflictGroupCount: number;
  overlappingPairCount: number;
} {
  const byStartMap = new Map<number, RecoveredPartitionArtifact>();

  for (const cand of rawPartitions) {
    if (cand.startLba <= 0 && cand.sectorCount <= 0) continue;
    const existing = byStartMap.get(cand.startLba);
    if (!existing) {
      const initSources: PartitionDiscoverySource[] =
        cand.discoverySources && cand.discoverySources.length > 0
          ? [...cand.discoverySources]
          : [cand.scheme === 'GPT' ? 'Primary GPT' : cand.scheme === 'MBR' ? 'MBR' : 'Orphan VBR'];
      byStartMap.set(cand.startLba, {
        ...cand,
        discoverySources: initSources
      });
      continue;
    }

    const mergedSources = new Set<PartitionDiscoverySource>(existing.discoverySources || []);
    const incomingSources: PartitionDiscoverySource[] =
      cand.discoverySources && cand.discoverySources.length > 0
        ? cand.discoverySources
        : [cand.scheme === 'GPT' ? 'Primary GPT' : cand.scheme === 'MBR' ? 'MBR' : 'Orphan VBR'];
    for (const s of incomingSources) mergedSources.add(s);

    const sameFs = normalizeFsGroup(existing.filesystem) === normalizeFsGroup(cand.filesystem);
    const preferIncomingFs =
      existing.filesystem.includes('Basic Data') ||
      existing.filesystem.includes('Linux Filesystem') ||
      existing.filesystem.includes('MBR Partition') ||
      existing.filesystem.includes('GPT Data');

    const chosenScheme =
      existing.scheme === 'GPT' || cand.scheme === 'GPT'
        ? 'GPT'
        : existing.scheme === 'MBR' || cand.scheme === 'MBR'
        ? 'MBR'
        : 'VBR_ORPHAN';

    const bestSectorCount =
      existing.vbrValid && !cand.vbrValid
        ? existing.sectorCount
        : cand.vbrValid && !existing.vbrValid
        ? cand.sectorCount
        : Math.max(existing.sectorCount, cand.sectorCount);

    const bestFs =
      preferIncomingFs && !cand.filesystem.includes('GPT Data')
        ? cand.filesystem
        : sameFs && cand.vbrValid
        ? cand.filesystem
        : existing.filesystem;

    byStartMap.set(cand.startLba, {
      ...existing,
      scheme: chosenScheme,
      filesystem: bestFs,
      typeName: existing.scheme !== 'VBR_ORPHAN' ? existing.typeName : cand.typeName,
      typeCodeOrGuid: existing.typeCodeOrGuid || cand.typeCodeOrGuid,
      partitionGuid: existing.partitionGuid || cand.partitionGuid,
      volumeLabel: existing.volumeLabel || cand.volumeLabel,
      sectorCount: bestSectorCount,
      endLba: existing.startLba + bestSectorCount - 1,
      sizeGb: Math.max(existing.sizeGb, cand.sizeGb),
      sizeFormatted:
        bestSectorCount === cand.sectorCount ? cand.sizeFormatted : existing.sizeFormatted,
      vbrValid: Boolean(existing.vbrValid || cand.vbrValid),
      backupVbrVerified: Boolean(existing.backupVbrVerified || cand.backupVbrVerified),
      superblockVerified: Boolean(existing.superblockVerified || cand.superblockVerified),
      fsRootVerified: Boolean(existing.fsRootVerified || cand.fsRootVerified),
      recoveredFromBackupGpt: Boolean(existing.recoveredFromBackupGpt || cand.recoveredFromBackupGpt),
      headerBytes:
        existing.headerBytes && existing.headerBytes.length >= (cand.headerBytes?.length ?? 0)
          ? existing.headerBytes
          : cand.headerBytes,
      discoverySources: Array.from(mergedSources),
      status:
        existing.vbrValid || cand.vbrValid
          ? mergedSources.has('Backup GPT') && !mergedSources.has('Primary GPT')
            ? 'Recovered via Backup GPT + VBR'
            : 'Partition + Boot/Superblock Intact'
          : existing.status
    });
  }

  const sorted = Array.from(byStartMap.values()).sort((a, b) => a.startLba - b.startLba);

  const graded = sorted.map((p, idx) => {
    const id = p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`;
    const g = gradeRecoveredPartition(p, totalMediaSectors, tableCrcHints);
    return {
      ...p,
      id,
      index: idx + 1,
      confidenceScore: g.confidenceScore,
      grade: g.grade,
      gradeBreakdown: g.breakdown,
      overlapsWithIds: [] as string[],
      hasOverlapConflict: false
    };
  });

  // Detect pairwise LBA range overlaps
  let overlappingPairCount = 0;
  const conflictIds = new Set<string>();
  for (let i = 0; i < graded.length; i++) {
    for (let j = i + 1; j < graded.length; j++) {
      const a = graded[i];
      const b = graded[j];
      if (a.startLba <= b.endLba && b.startLba <= a.endLba) {
        overlappingPairCount++;
        a.overlapsWithIds!.push(b.id!);
        b.overlapsWithIds!.push(a.id!);
        a.hasOverlapConflict = true;
        b.hasOverlapConflict = true;
        conflictIds.add(a.id!);
        conflictIds.add(b.id!);
      }
    }
  }

  const optimalIds = solveOptimalNonOverlappingPartitionIds(graded);
  const finalList = graded.map(p => ({
    ...p,
    recommendedSelected: optimalIds.has(p.id!)
  }));

  return {
    partitions: finalList,
    conflictGroupCount: conflictIds.size,
    overlappingPairCount
  };
}

// ---------------------------------------------------------------------------
// GPT (Primary + Backup) & MBR Dual Reconstruction + Diff Plan Builder
// ---------------------------------------------------------------------------

function writeU16Le(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32Le(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

function writeU64Le(buf: Uint8Array, off: number, val: number): void {
  const safe = Math.max(0, Math.floor(val));
  const lo = safe >>> 0;
  const hi = Math.floor(safe / 4294967296) >>> 0;
  writeU32Le(buf, off, lo);
  writeU32Le(buf, off + 4, hi);
}

function generateDeterministicGuid(seed: number): string {
  const hex = (n: number, len: number) => (n >>> 0).toString(16).toUpperCase().padStart(len, '0');
  const a = (seed * 2654435761) >>> 0;
  const b = ((seed + 17) * 2246822519) >>> 0;
  const c = ((seed + 53) * 3266489917) >>> 0;
  const d = ((seed + 97) * 668265263) >>> 0;
  const d3 = (0x4000 | (b & 0x0fff)) >>> 0;
  const d4 = (0x8000 | (c & 0x3fff)) >>> 0;
  return `${hex(a, 8)}-${hex(b >>> 16, 4)}-${hex(d3, 4)}-${hex(d4, 4)}-${hex(c & 0xffff, 4)}${hex(d, 8)}`;
}

function writeGuidMixedEndian(buf: Uint8Array, off: number, guidStr: string): void {
  const clean = guidStr.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length !== 32) return;
  const d1 = parseInt(clean.slice(0, 8), 16) >>> 0;
  const d2 = parseInt(clean.slice(8, 12), 16) & 0xffff;
  const d3 = parseInt(clean.slice(12, 16), 16) & 0xffff;
  writeU32Le(buf, off, d1);
  writeU16Le(buf, off + 4, d2);
  writeU16Le(buf, off + 6, d3);
  for (let i = 0; i < 8; i++) {
    buf[off + 8 + i] = parseInt(clean.slice(16 + i * 2, 18 + i * 2), 16) & 0xff;
  }
}

function mapFilesystemToGptTypeGuid(p: RecoveredPartitionArtifact): string {
  if (p.typeCodeOrGuid && /^[0-9A-Fa-f]{8}-/.test(p.typeCodeOrGuid)) {
    return p.typeCodeOrGuid.toUpperCase();
  }
  const upper = `${p.filesystem} ${p.typeName}`.toUpperCase();
  if (upper.includes('EFI SYSTEM')) return 'C12A7328-F81F-11D2-BA4B-00A0C93EC93B';
  if (upper.includes('RESERVED') || upper.includes('MSR')) return 'E3C9E316-0B5C-4DB8-817D-F92DF00215AE';
  if (upper.includes('RECOVERY')) return 'DE94BBA4-06D1-4D40-A16A-BFD50179D6AC';
  if (upper.includes('SWAP')) return '0657FD6D-A4AB-43C4-84E5-0933C84B4F4F';
  if (upper.includes('LVM')) return 'E6D6D379-F507-44C2-A23C-238F2A3DF928';
  if (upper.includes('EXT4') || upper.includes('EXT3') || upper.includes('EXT2') || upper.includes('XFS') || upper.includes('BTRFS') || upper.includes('LINUX')) {
    return '0FC63DAF-8483-4772-8E79-3D69D8477DE4';
  }
  if (upper.includes('APFS')) return '7C3457EF-0000-11AA-AA11-00306543ECAC';
  if (upper.includes('HFS')) return '48465300-0000-11AA-AA11-00306543ECAC';
  return 'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7';
}

function mapFilesystemToMbrType(p: RecoveredPartitionArtifact): number {
  const upper = `${p.filesystem} ${p.typeName}`.toUpperCase();
  if (upper.includes('EFI SYSTEM')) return 0xef;
  if (upper.includes('FAT32')) return 0x0c;
  if (upper.includes('SWAP')) return 0x82;
  if (upper.includes('EXT') || upper.includes('XFS') || upper.includes('BTRFS') || upper.includes('LINUX')) return 0x83;
  if (upper.includes('LVM')) return 0x8e;
  return 0x07;
}

function encodeUtf16LeFixed(buf: Uint8Array, off: number, maxBytes: number, text: string): void {
  const maxChars = Math.floor(maxBytes / 2);
  for (let i = 0; i < maxChars && i < text.length; i++) {
    writeU16Le(buf, off + i * 2, text.charCodeAt(i));
  }
}

function formatHexSnippet(bytes: Uint8Array, offset: number, length = 16): string {
  const slice = bytes.subarray(offset, Math.min(bytes.length, offset + length));
  if (slice.length === 0) return '(empty)';
  return Array.from(slice)
    .map(b => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

function countByteDiffs(a: Uint8Array, b: Uint8Array): number {
  const len = Math.max(a.length, b.length);
  let diffs = 0;
  for (let i = 0; i < len; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) diffs++;
  }
  return diffs;
}

export function buildPartitionTablePatchPlan(params: {
  partitions: RecoveredPartitionArtifact[];
  targetScheme: 'GPT' | 'MBR';
  sectorSize: number;
  totalSectors: number;
  rawPrimaryBytes: Uint8Array;
  rawBackupTailBytes?: Uint8Array;
  backupTailStartLba?: number;
  existingDiskGuid?: string;
}): PartitionPatchPlan {
  const sectorSize = params.sectorSize >= 512 ? params.sectorSize : 512;
  const sorted = params.partitions
    .filter(p => p.startLba > 0 && p.sectorCount > 0)
    .slice()
    .sort((a, b) => a.startLba - b.startLba);

  const totalSectors = Math.max(
    128,
    params.totalSectors || 0,
    sorted.reduce((mx, p) => Math.max(mx, p.endLba + 40), 0)
  );
  const diskGuid =
    params.existingDiskGuid && params.existingDiskGuid !== '00000000-0000-0000-0000-000000000000'
      ? params.existingDiskGuid
      : generateDeterministicGuid(totalSectors ^ (sorted.length * 997));

  const segments: PartitionPatchSegment[] = [];
  const diffRows: PartitionPatchDiffRow[] = [];
  let skippedPartitionCount = 0;
  let gptHeaderCrc32Hex: string | undefined;
  let gptEntriesCrc32Hex: string | undefined;
  let backupHeaderCrc32Hex: string | undefined;

  if (params.targetScheme === 'MBR') {
    const validMbr = sorted.filter(p => p.startLba <= 0xffffffff && p.sectorCount <= 0xffffffff);
    const chosen = validMbr.slice(0, 4);
    skippedPartitionCount = Math.max(0, sorted.length - chosen.length);

    const beforeMbr = new Uint8Array(sectorSize);
    beforeMbr.set(params.rawPrimaryBytes.subarray(0, Math.min(sectorSize, params.rawPrimaryBytes.length)));

    const afterMbr = new Uint8Array(sectorSize);
    afterMbr.set(beforeMbr.subarray(0, 446), 0);
    for (let i = 0; i < chosen.length; i++) {
      const p = chosen[i];
      const off = 446 + i * 16;
      afterMbr[off] = i === 0 ? 0x80 : 0x00;
      afterMbr[off + 1] = 0xfe;
      afterMbr[off + 2] = 0xff;
      afterMbr[off + 3] = 0xff;
      afterMbr[off + 4] = mapFilesystemToMbrType(p);
      afterMbr[off + 5] = 0xfe;
      afterMbr[off + 6] = 0xff;
      afterMbr[off + 7] = 0xff;
      writeU32Le(afterMbr, off + 8, p.startLba >>> 0);
      writeU32Le(afterMbr, off + 12, p.sectorCount >>> 0);
    }
    afterMbr[510] = 0x55;
    afterMbr[511] = 0xaa;

    const beforeCrc = toCrcHex(crc32IeeePartition(beforeMbr));
    const afterCrc = toCrcHex(crc32IeeePartition(afterMbr));
    const changedByteCount = countByteDiffs(beforeMbr, afterMbr);

    segments.push({
      label: 'LBA 0 MBR Partition Table',
      lbaStart: 0,
      sectorCount: 1,
      byteOffset: 0,
      beforeBytes: beforeMbr,
      afterBytes: afterMbr,
      beforeCrc32Hex: beforeCrc,
      afterCrc32Hex: afterCrc,
      changedByteCount
    });

    diffRows.push({
      region: 'LBA 0 (0x1BE..0x1FE)',
      lbaRange: 'LBA 0',
      description: `MBR 4-엔트리 테이블 재구성 (${chosen.length}개 등록${skippedPartitionCount > 0 ? `, ${skippedPartitionCount}개 4슬롯/32-bit 한계 제외` : ''})`,
      beforeSummary: `Sig 0x${(beforeMbr[511] << 8 | beforeMbr[510]).toString(16).toUpperCase().padStart(4, '0')} · CRC ${beforeCrc}`,
      afterSummary: `Sig 0xAA55 · ${chosen.length} Entries · CRC ${afterCrc}`,
      beforeHexSnippet: formatHexSnippet(beforeMbr, 446, 16),
      afterHexSnippet: formatHexSnippet(afterMbr, 446, 16),
      hasChanges: changedByteCount > 0
    });
  } else {
    // Standard GPT Primary (LBA 0..33) + Backup GPT Tail
    const numEntries = 128;
    const entrySize = 128;
    const arrayBytesLen = numEntries * entrySize; // 16384 bytes
    const arraySectors = Math.ceil(arrayBytesLen / sectorSize); // 32 @ 512B, 4 @ 4096B
    const primaryTotalSectors = 2 + arraySectors; // LBA 0 (PMBR) + LBA 1 (Hdr) + Array
    const primaryBytesLen = primaryTotalSectors * sectorSize;

    const chosen = sorted.slice(0, numEntries);
    skippedPartitionCount = Math.max(0, sorted.length - chosen.length);

    const beforePrimary = new Uint8Array(primaryBytesLen);
    beforePrimary.set(
      params.rawPrimaryBytes.subarray(0, Math.min(primaryBytesLen, params.rawPrimaryBytes.length))
    );

    const afterPrimary = new Uint8Array(primaryBytesLen);
    // LBA 0: Protective MBR (0xEE)
    afterPrimary[446] = 0x00;
    afterPrimary[446 + 1] = 0x00;
    afterPrimary[446 + 2] = 0x02;
    afterPrimary[446 + 3] = 0x00;
    afterPrimary[446 + 4] = 0xee;
    afterPrimary[446 + 5] = 0xff;
    afterPrimary[446 + 6] = 0xff;
    afterPrimary[446 + 7] = 0xff;
    writeU32Le(afterPrimary, 446 + 8, 1);
    writeU32Le(afterPrimary, 446 + 12, Math.min(0xffffffff, Math.max(1, totalSectors - 1)));
    afterPrimary[510] = 0x55;
    afterPrimary[511] = 0xaa;

    // Entry Array (16384 bytes)
    const entryArray = new Uint8Array(arrayBytesLen);
    for (let i = 0; i < chosen.length; i++) {
      const p = chosen[i];
      const eOff = i * entrySize;
      const typeGuid = mapFilesystemToGptTypeGuid(p);
      const partGuid =
        p.partitionGuid && p.partitionGuid !== '00000000-0000-0000-0000-000000000000'
          ? p.partitionGuid
          : generateDeterministicGuid((p.startLba ^ (i + 1) * 131) >>> 0);
      writeGuidMixedEndian(entryArray, eOff, typeGuid);
      writeGuidMixedEndian(entryArray, eOff + 16, partGuid);
      writeU64Le(entryArray, eOff + 32, p.startLba);
      writeU64Le(entryArray, eOff + 40, p.endLba);
      writeU64Le(entryArray, eOff + 48, p.filesystem.toUpperCase().includes('RECOVERY') ? 1 : 0);
      const label = p.volumeLabel || `${p.filesystem} Partition ${i + 1}`;
      encodeUtf16LeFixed(entryArray, eOff + 56, 72, label);
    }

    const entriesCrc = crc32IeeePartition(entryArray);
    gptEntriesCrc32Hex = toCrcHex(entriesCrc);
    afterPrimary.set(entryArray, 2 * sectorSize);

    const backupHeaderLba = Math.max(primaryTotalSectors + 1, totalSectors - 1);
    const backupEntriesLba = Math.max(primaryTotalSectors, backupHeaderLba - arraySectors);
    const firstUsableLba = primaryTotalSectors;
    const lastUsableLba = Math.max(firstUsableLba, backupEntriesLba - 1);

    const buildGptHeaderSector = (myLba: number, altLba: number, entryLba: number): { sector: Uint8Array; crcHex: string } => {
      const hdr = new Uint8Array(sectorSize);
      // "EFI PART"
      hdr.set([0x45, 0x46, 0x49, 0x20, 0x50, 0x41, 0x52, 0x54], 0);
      writeU32Le(hdr, 8, 0x00010000); // Revision 1.0
      writeU32Le(hdr, 12, 92); // HeaderSize
      writeU32Le(hdr, 16, 0); // CRC32 placeholder
      writeU32Le(hdr, 20, 0);
      writeU64Le(hdr, 24, myLba);
      writeU64Le(hdr, 32, altLba);
      writeU64Le(hdr, 40, firstUsableLba);
      writeU64Le(hdr, 48, lastUsableLba);
      writeGuidMixedEndian(hdr, 56, diskGuid);
      writeU64Le(hdr, 72, entryLba);
      writeU32Le(hdr, 80, numEntries);
      writeU32Le(hdr, 84, entrySize);
      writeU32Le(hdr, 88, entriesCrc);
      const hCrc = crc32IeeePartition(hdr.subarray(0, 92));
      writeU32Le(hdr, 16, hCrc);
      return { sector: hdr, crcHex: toCrcHex(hCrc) };
    };

    const primaryHdr = buildGptHeaderSector(1, backupHeaderLba, 2);
    gptHeaderCrc32Hex = primaryHdr.crcHex;
    afterPrimary.set(primaryHdr.sector, sectorSize);

    const beforePrimCrc = toCrcHex(crc32IeeePartition(beforePrimary));
    const afterPrimCrc = toCrcHex(crc32IeeePartition(afterPrimary));
    const primaryChangedBytes = countByteDiffs(beforePrimary, afterPrimary);

    segments.push({
      label: `Primary Protective MBR + GPT (LBA 0..${primaryTotalSectors - 1})`,
      lbaStart: 0,
      sectorCount: primaryTotalSectors,
      byteOffset: 0,
      beforeBytes: beforePrimary,
      afterBytes: afterPrimary,
      beforeCrc32Hex: beforePrimCrc,
      afterCrc32Hex: afterPrimCrc,
      changedByteCount: primaryChangedBytes
    });

    // Diff row 1: LBA 0 Protective MBR
    const pmbrDiff = countByteDiffs(beforePrimary.subarray(446, 512), afterPrimary.subarray(446, 512));
    diffRows.push({
      region: 'LBA 0 Protective MBR',
      lbaRange: 'LBA 0',
      description: 'GPT 보호 MBR (0xEE) 시그니처 및 범위 설정',
      beforeSummary: `Type 0x${beforePrimary[450].toString(16).toUpperCase().padStart(2, '0')} · Sig 0x${((beforePrimary[511] << 8) | beforePrimary[510]).toString(16).toUpperCase().padStart(4, '0')}`,
      afterSummary: 'Type 0xEE (GPT Protective) · Sig 0xAA55',
      beforeHexSnippet: formatHexSnippet(beforePrimary, 446, 16),
      afterHexSnippet: formatHexSnippet(afterPrimary, 446, 16),
      hasChanges: pmbrDiff > 0
    });

    // Diff row 2: LBA 1 Primary GPT Header
    const oldHdrSig = String.fromCharCode(...Array.from(beforePrimary.subarray(sectorSize, sectorSize + 8)));
    const oldHdrCrc = toCrcHex(
      (beforePrimary[sectorSize + 16] |
        (beforePrimary[sectorSize + 17] << 8) |
        (beforePrimary[sectorSize + 18] << 16) |
        (beforePrimary[sectorSize + 19] << 24)) >>> 0
    );
    const hdrDiff = countByteDiffs(
      beforePrimary.subarray(sectorSize, sectorSize + 92),
      afterPrimary.subarray(sectorSize, sectorSize + 92)
    );
    diffRows.push({
      region: 'LBA 1 Primary GPT Header',
      lbaRange: 'LBA 1',
      description: `EFI PART 헤더 · Header/Array IEEE CRC32 자동 계산`,
      beforeSummary: oldHdrSig === 'EFI PART' ? `EFI PART · CRC ${oldHdrCrc}` : 'Missing / Corrupted Header',
      afterSummary: `EFI PART · Hdr ${gptHeaderCrc32Hex} · Arr ${gptEntriesCrc32Hex}`,
      beforeHexSnippet: formatHexSnippet(beforePrimary, sectorSize, 16),
      afterHexSnippet: formatHexSnippet(afterPrimary, sectorSize, 16),
      hasChanges: hdrDiff > 0
    });

    // Diff row 3: LBA 2..33 Primary GPT Entry Array
    const arrDiff = countByteDiffs(beforePrimary.subarray(2 * sectorSize), afterPrimary.subarray(2 * sectorSize));
    diffRows.push({
      region: `LBA 2..${primaryTotalSectors - 1} GPT Entries`,
      lbaRange: `LBA 2..${primaryTotalSectors - 1}`,
      description: `파티션 엔트리 배열 (${chosen.length}개 활성 · 128슬롯)`,
      beforeSummary: `CRC ${toCrcHex(crc32IeeePartition(beforePrimary.subarray(2 * sectorSize)))}`,
      afterSummary: `${chosen.length} Active · Entries CRC ${gptEntriesCrc32Hex}`,
      beforeHexSnippet: formatHexSnippet(beforePrimary, 2 * sectorSize, 16),
      afterHexSnippet: formatHexSnippet(afterPrimary, 2 * sectorSize, 16),
      hasChanges: arrDiff > 0
    });

    // Backup GPT Tail segment if disk has space beyond primary
    if (backupEntriesLba >= primaryTotalSectors && backupHeaderLba > backupEntriesLba) {
      const tailSectors = arraySectors + 1;
      const tailByteLen = tailSectors * sectorSize;
      const beforeTail = new Uint8Array(tailByteLen);
      if (params.rawBackupTailBytes && params.backupTailStartLba !== undefined) {
        const srcOff = (backupEntriesLba - params.backupTailStartLba) * sectorSize;
        if (srcOff >= 0 && srcOff < params.rawBackupTailBytes.length) {
          beforeTail.set(
            params.rawBackupTailBytes.subarray(srcOff, Math.min(params.rawBackupTailBytes.length, srcOff + tailByteLen))
          );
        }
      }

      const afterTail = new Uint8Array(tailByteLen);
      afterTail.set(entryArray, 0);
      const backupHdr = buildGptHeaderSector(backupHeaderLba, 1, backupEntriesLba);
      backupHeaderCrc32Hex = backupHdr.crcHex;
      afterTail.set(backupHdr.sector, arraySectors * sectorSize);

      const beforeTailCrc = toCrcHex(crc32IeeePartition(beforeTail));
      const afterTailCrc = toCrcHex(crc32IeeePartition(afterTail));
      const tailChangedBytes = countByteDiffs(beforeTail, afterTail);

      segments.push({
        label: `Backup GPT Mirror (LBA ${backupEntriesLba}..${backupHeaderLba})`,
        lbaStart: backupEntriesLba,
        sectorCount: tailSectors,
        byteOffset: backupEntriesLba * sectorSize,
        beforeBytes: beforeTail,
        afterBytes: afterTail,
        beforeCrc32Hex: beforeTailCrc,
        afterCrc32Hex: afterTailCrc,
        changedByteCount: tailChangedBytes
      });

      diffRows.push({
        region: 'Backup GPT Tail Mirror',
        lbaRange: `LBA ${backupEntriesLba}..${backupHeaderLba}`,
        description: '디스크 말단 미러 백업 GPT 배열 및 헤더 동기화',
        beforeSummary: `Tail CRC ${beforeTailCrc}`,
        afterSummary: `Hdr ${backupHeaderCrc32Hex} · Synced`,
        beforeHexSnippet: formatHexSnippet(beforeTail, arraySectors * sectorSize, 16),
        afterHexSnippet: formatHexSnippet(afterTail, arraySectors * sectorSize, 16),
        hasChanges: tailChangedBytes > 0
      });
    }
  }

  const totalChangedBytes = segments.reduce((acc, s) => acc + s.changedByteCount, 0);
  const backupPkg: PartitionRollbackBackupPackage = {
    magic: 'DISKSENTINEL_LBA_BACKUP_V1',
    createdAtIso: new Date().toISOString(),
    sectorSize,
    totalSectors,
    segments: segments.map(seg => ({
      label: seg.label,
      lbaStart: seg.lbaStart,
      byteOffset: seg.byteOffset,
      lengthBytes: seg.beforeBytes.length,
      beforeBase64: uint8ArrayToBase64(seg.beforeBytes),
      beforeCrc32Hex: seg.beforeCrc32Hex
    }))
  };

  return {
    targetScheme: params.targetScheme,
    selectedPartitionCount: sorted.length - skippedPartitionCount,
    skippedPartitionCount,
    diskGuid,
    segments,
    diffRows,
    totalChangedBytes,
    gptHeaderCrc32Hex,
    gptEntriesCrc32Hex,
    backupHeaderCrc32Hex,
    backupPackageJson: JSON.stringify(backupPkg, null, 2),
    backupPrimaryRawBin: segments[0]?.beforeBytes ?? new Uint8Array(0)
  };
}

export function extractRollbackSegmentsFromBackupJson(
  backupJson: string
): Array<{ label: string; byteOffset: number; payload: Uint8Array }> {
  const pkg = JSON.parse(backupJson) as PartitionRollbackBackupPackage;
  if (!pkg || pkg.magic !== 'DISKSENTINEL_LBA_BACKUP_V1' || !Array.isArray(pkg.segments)) {
    throw new Error('유효한 DiskSentinel LBA 백업 스냅샷이 아닙니다.');
  }
  return pkg.segments.map(s => ({
    label: s.label,
    byteOffset: s.byteOffset,
    payload: base64ToUint8Array(s.beforeBase64)
  }));
}

export function buildRollbackRestoreSegmentsFromPlan(
  plan: PartitionPatchPlan
): Array<{ label: string; byteOffset: number; payload: Uint8Array }> {
  return plan.segments.map(s => ({
    label: `Rollback ${s.label}`,
    byteOffset: s.byteOffset,
    payload: s.beforeBytes
  }));
}

export function applyPatchPlanSegmentsPreview(plan: PartitionPatchPlan): Array<{
  label: string;
  byteOffset: number;
  payload: Uint8Array;
}> {
  return plan.segments.map(s => ({
    label: s.label,
    byteOffset: s.byteOffset,
    payload: s.afterBytes
  }));
}

export function serializePartitionResultCompatibilityCheck(
  res: RealPartitionRecoveryResult
): RealPartitionRecoveryResult {
  return {
    ...res,
    partitions: res.partitions.map(p => ({ ...p }))
  };
}
