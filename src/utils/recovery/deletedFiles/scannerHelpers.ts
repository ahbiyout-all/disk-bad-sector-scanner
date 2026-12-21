/**
 * @file scannerHelpers.ts
 * @brief Pure span-merging, bad-sector overlap, directory-cluster heuristics, and
 *        native collision/journal label mappers extracted from deletedFilesScanner.ts.
 * @license Apache-2.0
 */

import type { ArtifactCollisionState } from '../recoveryMediaIo';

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
