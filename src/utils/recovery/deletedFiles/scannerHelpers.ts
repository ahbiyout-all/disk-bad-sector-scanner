/**
 * @file scannerHelpers.ts
 * @brief Pure span-merging, bad-sector overlap, directory-cluster heuristics, and
 *        native collision/journal label mappers extracted from deletedFilesScanner.ts.
 * @license Apache-2.0
 */

import {
  readMediaByteRange,
  type ArtifactCollisionState,
  type DetectedPartitionSummary,
  type RawMediaTarget,
  type RecoveredFileArtifact,
  type RecoveredPartitionArtifact,
  type RecoveryProgressInfo
} from '../recoveryMediaIo';
import type { CandidatePartitionSpan } from './scannerTypes';

export interface NumericSpan {
  start: number;
  end: number; // exclusive
}

export function mergeNumericSpans(spans: NumericSpan[]): NumericSpan[] {
  if (spans.length === 0) return [];
  const sorted = spans.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const out: NumericSpan[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    if (sorted[i].start <= last.end) {
      if (sorted[i].end > last.end) last.end = sorted[i].end;
    } else {
      out.push({ ...sorted[i] });
    }
  }
  return out;
}

export function pointInMergedSpans(merged: NumericSpan[], val: number): boolean {
  let lo = 0;
  let hi = merged.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = merged[mid];
    if (val < s.start) hi = mid - 1;
    else if (val >= s.end) lo = mid + 1;
    else return true;
  }
  return false;
}

export function findBadSectorOverlap(
  clusterRanges: Array<{ startLba: number; endLba: number }>,
  badRanges?: Array<{ startLba: number; endLba: number }>
): { overlaps: boolean; lba?: number } {
  if (!badRanges || badRanges.length === 0 || clusterRanges.length === 0) return { overlaps: false };
  for (const cr of clusterRanges) {
    for (const br of badRanges) {
      if (cr.startLba <= br.endLba && cr.endLba >= br.startLba) {
        return { overlaps: true, lba: Math.max(cr.startLba, br.startLba) };
      }
    }
  }
  return { overlaps: false };
}

export function looksLikeFat32DirCluster(buf: Uint8Array): boolean {
  if (buf.length < 64) return false;
  if (buf[0] === 0x2e && buf[1] === 0x20) return true;
  let plausible = 0;
  const limit = Math.min(Math.floor(buf.length / 32), 16);
  for (let i = 0; i < limit; i++) {
    const e = i * 32;
    const fb = buf[e];
    if (fb === 0x00) break;
    const attr = buf[e + 11];
    if (attr === 0x0f || ((attr & 0xc0) === 0 && (fb === 0xe5 || (fb >= 0x20 && fb <= 0x7e)))) {
      plausible++;
    }
  }
  return plausible >= 2;
}

export function looksLikeExfatDirCluster(buf: Uint8Array): boolean {
  if (buf.length < 96) return false;
  const limit = Math.min(Math.floor(buf.length / 32), 8);
  for (let i = 0; i < limit; i++) {
    const et = buf[i * 32];
    if (et === 0x85 || et === 0x05) return true;
  }
  return false;
}

export function mapNativeCollisionCode(code?: number): ArtifactCollisionState {
  if (code === 1) return 'partial_collision';
  if (code === 2) return 'overwritten';
  if (code === 3) return 'bad_sector_overlap';
  if (code === 4) return 'carved_unallocated';
  return 'intact';
}

export function mapNativeJournalSource(flags?: number, fsKind?: number): string {
  if (!flags) {
    if (fsKind === 2) return 'FAT32';
    if (fsKind === 3) return 'exFAT';
    if (fsKind === 4) return 'Carved';
    if (fsKind === 5) return 'ext4';
    return '$MFT';
  }
  if ((flags & 0x40) !== 0) return 'Carved';
  const tags: string[] = [];
  if ((flags & 0x01) !== 0) tags.push('$MFT');
  if ((flags & 0x02) !== 0) tags.push('$UsnJrnl');
  if ((flags & 0x04) !== 0) tags.push('$LogFile');
  if ((flags & 0x80) !== 0) tags.push('$I30');
  if ((flags & 0x10) !== 0) tags.push('FAT32');
  if ((flags & 0x20) !== 0) tags.push('exFAT');
  if ((flags & 0x100) !== 0) tags.push('ext4+JBD2');
  if (tags.length > 0) return tags.join('+');
  return fsKind === 2 ? 'FAT32' : fsKind === 3 ? 'exFAT' : fsKind === 5 ? 'ext4' : '$MFT';
}

export function formatCollisionLabel(state: ArtifactCollisionState, conflictPct = 0): string {
  if (state === 'bad_sector_overlap') return 'Bad Sector Overlap';
  if (state === 'overwritten') return `Overwritten (${conflictPct}%)`;
  if (state === 'partial_collision') return `Partial Collision (${conflictPct}%)`;
  if (state === 'carved_unallocated') return 'Carved (Unallocated)';
  return 'Recoverable (Intact)';
}

export function formatPartitionLabel(index1Based: number, filesystem: string, volumeLabel?: string): string {
  const cleanFs = (filesystem || 'Volume').trim() || 'Volume';
  const cleanVol = (volumeLabel || '').trim();
  return cleanVol ? `P${index1Based} ${cleanFs} (${cleanVol})` : `P${index1Based} ${cleanFs}`;
}

export function mapNativeFsKindToLabel(fsKind: number): string {
  if (fsKind === 1) return 'NTFS';
  if (fsKind === 2) return 'FAT32';
  if (fsKind === 3) return 'exFAT';
  if (fsKind === 5) return 'ext4';
  return 'Unknown';
}

export function mapPartitionProgressPct(rawPct: number, sliceStart: number, sliceEnd: number): number {
  const clamped = Math.max(0, Math.min(100, rawPct));
  const normalized = clamped >= 20 && clamped <= 82 ? (clamped - 20) / 62 : clamped / 100;
  return Math.round(sliceStart + normalized * Math.max(1, sliceEnd - sliceStart));
}

export function formatMultiFilesystemSummary(fsList: string[], partitionCount: number, fallback: string): string {
  const unique: string[] = [];
  for (const fs of fsList) {
    const clean = (fs || '').trim();
    if (clean && !unique.includes(clean)) unique.push(clean);
  }
  if (unique.length === 0) return fallback;
  return partitionCount > 1 ? `${unique.join(' + ')} (${partitionCount}개 파티션)` : unique[0];
}

export function buildDetectedPartitionSummaries(candidates: CandidatePartitionSpan[]): DetectedPartitionSummary[] {
  return candidates.map((p, idx) => ({
    index: idx + 1,
    startLba: p.startLba,
    endLba: p.endLba,
    filesystem: p.name,
    label: p.label || formatPartitionLabel(idx + 1, p.name, p.volumeLabel),
    scheme: p.scheme || 'DIRECT',
    volumeLabel: p.volumeLabel,
    sizeFormatted: p.sizeFormatted,
    grade: p.grade,
    confidenceScore: p.confidenceScore,
    hasOverlapConflict: p.hasOverlapConflict,
    recommendedSelected: p.recommendedSelected
  }));
}

export function createPartitionProgressMapper(params: {
  isMultiPartition: boolean;
  partPrefix: string;
  sliceStart: number;
  sliceEnd: number;
  getFoundCount: () => number;
}): (info: RecoveryProgressInfo) => RecoveryProgressInfo {
  return (info: RecoveryProgressInfo) => ({
    ...info,
    percent: params.isMultiPartition
      ? mapPartitionProgressPct(info.percent, params.sliceStart, params.sliceEnd)
      : info.percent,
    statusText:
      params.partPrefix && info.statusText && !info.statusText.startsWith('[파티션 ')
        ? `${params.partPrefix}${info.statusText}`
        : info.statusText,
    foundCount: params.getFoundCount()
  });
}

export function createArtifactHeaderTailReaders(target: RawMediaTarget, onlyTauriDrive = false): {
  readHeaderBytes: (artifact: RecoveredFileArtifact) => Promise<Uint8Array | null>;
  readTailBytes: (artifact: RecoveredFileArtifact) => Promise<Uint8Array | null>;
} {
  const canDirectRead = () => !onlyTauriDrive || target.kind === 'tauri_drive';
  return {
    readHeaderBytes: async artifact => {
      if (artifact.offsetBytes > 0 && artifact.sizeBytes > 0 && canDirectRead()) {
        try {
          const head = await readMediaByteRange(target, artifact.offsetBytes, Math.min(65536, artifact.sizeBytes));
          if (head && head.length >= 8) return head;
        } catch {
          // fallback below
        }
      }
      return artifact.sizeBytes <= 8 * 1024 * 1024 ? artifact.extractPayload() : null;
    },
    readTailBytes: async artifact => {
      if (artifact.offsetBytes > 0 && artifact.sizeBytes > 65536 && canDirectRead()) {
        try {
          const tailLen = Math.min(131072, artifact.sizeBytes);
          const tail = await readMediaByteRange(target, artifact.offsetBytes + (artifact.sizeBytes - tailLen), tailLen);
          if (tail && tail.length >= 16) return tail;
        } catch {
          // ignore tail read error
        }
      }
      return null;
    }
  };
}

export function resolveCandidatePartitions(params: {
  partitions: RecoveredPartitionArtifact[] | undefined;
  totalSectors: number;
  hasLbaScope: boolean;
  lbaBoundStart: number;
  lbaBoundEnd: number;
}): CandidatePartitionSpan[] {
  const { partitions, totalSectors, hasLbaScope, lbaBoundStart, lbaBoundEnd } = params;
  let list: CandidatePartitionSpan[] =
    partitions && partitions.length > 0
      ? partitions.map((p, idx) => ({
          startLba: p.startLba,
          endLba: p.endLba,
          name: p.filesystem,
          index: idx + 1,
          label: formatPartitionLabel(idx + 1, p.filesystem, p.volumeLabel),
          volumeLabel: p.volumeLabel,
          scheme: p.scheme,
          sizeFormatted: p.sizeFormatted,
          grade: p.grade,
          confidenceScore: p.confidenceScore,
          hasOverlapConflict: p.hasOverlapConflict,
          recommendedSelected: p.recommendedSelected
        }))
      : [
          {
            startLba: 0,
            endLba: totalSectors - 1,
            name: 'Direct Volume',
            index: 1,
            label: formatPartitionLabel(1, 'Direct Volume'),
            scheme: 'DIRECT'
          }
        ];
  if (hasLbaScope) {
    const scopeEnd = lbaBoundEnd > 0 ? lbaBoundEnd : totalSectors - 1;
    const filtered = list.filter(p => p.startLba <= scopeEnd && p.endLba >= lbaBoundStart);
    list =
      filtered.length > 0
        ? filtered.map((p, idx) => ({
            ...p,
            index: idx + 1,
            label: formatPartitionLabel(idx + 1, p.name, p.volumeLabel)
          }))
        : [
            {
              startLba: lbaBoundStart,
              endLba: scopeEnd,
              name: 'Custom LBA Window',
              index: 1,
              label: formatPartitionLabel(1, 'Custom LBA Window'),
              scheme: 'DIRECT'
            }
          ];
  }
  return list;
}

