/**
 * @file recoveryEnhancements.ts
 * @brief Enterprise recovery enhancements: Pause/Resume scan controller,
 *        Windows $Recycle.Bin ($I/$R) parser & correlator, 4-axis A-F recoverability grader,
 *        multi-source deduplicator, ZIP Central Directory & EXIF/PDF preview inspectors,
 *        regex/glob search & bad-sector damage audit utilities.
 * @license Apache-2.0
 */

import type {
  ArtifactCollisionState,
  ArtifactDamageReport,
  ArtifactGradeBreakdown,
  ArtifactValidationState,
  RecoverabilityGrade,
  RecoveredFileArtifact
} from './realRecoveryEngine';

// ---------------------------------------------------------------------------
// 1. Cooperative Scan Pause / Resume Controller
// ---------------------------------------------------------------------------

export class ScanPauseController {
  private paused = false;
  private forceFinishPartial = false;
  private waiters: Array<() => void> = [];
  private listeners = new Set<(paused: boolean) => void>();

  public isPaused(): boolean {
    return this.paused;
  }

  public isPartialFinishRequested(): boolean {
    return this.forceFinishPartial;
  }

  public pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.notify();
  }

  public resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const pending = this.waiters.splice(0, this.waiters.length);
    for (const resolve of pending) resolve();
    this.notify();
  }

  public requestFinishWithPartialResults(): void {
    this.forceFinishPartial = true;
    this.resume();
  }

  public reset(): void {
    this.paused = false;
    this.forceFinishPartial = false;
    const pending = this.waiters.splice(0, this.waiters.length);
    for (const resolve of pending) resolve();
    this.notify();
  }

  public subscribe(fn: (paused: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn(this.paused);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  /**
   * Suspends loop execution while paused, waking immediately on resume or abort.
   * Returns `false` if execution should exit cleanly (aborted or partial finish requested).
   */
  public async waitIfPaused(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted || this.forceFinishPartial) return false;
    if (!this.paused) return true;

    await new Promise<void>(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      };
      const onAbort = () => done();
      if (signal) {
        if (signal.aborted) {
          done();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(done);
      if (!this.paused) done();
    });

    return !signal?.aborted && !this.forceFinishPartial;
  }
}

// ---------------------------------------------------------------------------
// 2. Windows $Recycle.Bin ($I / $R) Metadata Parser & Correlator
// ---------------------------------------------------------------------------

export interface RecycleBinIMetadata {
  version: 1 | 2;
  originalSizeBytes: number;
  deletedTimestampIso?: string;
  originalFullPath: string;
  originalFileName: string;
  recycleKey: string; // e.g. "ABC123.PDF" or "ABC123"
}

function readU32LeUtil(buf: Uint8Array, off: number): number {
  if (off + 3 >= buf.length) return 0;
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function readU64LeUtil(buf: Uint8Array, off: number): number {
  if (off + 7 >= buf.length) return 0;
  return readU32LeUtil(buf, off + 4) * 4294967296 + readU32LeUtil(buf, off);
}

function filetimeToIsoUtil(ft: number): string | undefined {
  if (!Number.isFinite(ft) || ft < 116444736000000000) return undefined;
  const unixMs = Math.floor((ft - 116444736000000000) / 10000);
  if (unixMs <= 0 || unixMs > 4102444800000) return undefined;
  try {
    return new Date(unixMs).toISOString();
  } catch {
    return undefined;
  }
}

const utf16Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;

export function extractRecycleBinKey(fileName: string): { kind: 'I' | 'R' | null; key: string } {
  const base = (fileName || '').split(/[\\/]/).pop() || '';
  const m = base.match(/^\$([IR])([A-Za-z0-9._-]+)$/i);
  if (!m) return { kind: null, key: '' };
  const kind = m[1].toUpperCase() as 'I' | 'R';
  return { kind, key: m[2].toUpperCase() };
}

export function parseRecycleBinIMetadata(bytes: Uint8Array, fileNameHint = ''): RecycleBinIMetadata | null {
  if (bytes.length < 28) return null;
  const verLo = readU32LeUtil(bytes, 0);
  const verHi = readU32LeUtil(bytes, 4);
  if (verHi !== 0 || (verLo !== 1 && verLo !== 2)) return null;

  const originalSizeBytes = readU64LeUtil(bytes, 8);
  const deletedFt = readU64LeUtil(bytes, 16);
  const deletedTimestampIso = filetimeToIsoUtil(deletedFt);

  let rawPath = '';
  if (verLo === 1) {
    if (bytes.length < 32) return null;
    const maxBytes = Math.min(520, bytes.length - 24);
    const slice = bytes.subarray(24, 24 + maxBytes);
    rawPath = utf16Decoder
      ? utf16Decoder.decode(slice)
      : String.fromCharCode(...Array.from(slice).filter((_, idx) => idx % 2 === 0));
  } else {
    const pathChars = readU32LeUtil(bytes, 24);
    if (pathChars === 0 || pathChars > 2048 || 28 + pathChars * 2 > bytes.length + 2) {
      // Fallback: decode until NUL
      const slice = bytes.subarray(28, Math.min(bytes.length, 28 + 1024));
      rawPath = utf16Decoder ? utf16Decoder.decode(slice) : '';
    } else {
      const byteLen = Math.min(bytes.length - 28, pathChars * 2);
      const slice = bytes.subarray(28, 28 + byteLen);
      rawPath = utf16Decoder ? utf16Decoder.decode(slice) : '';
    }
  }

  const nulIdx = rawPath.indexOf('\0');
  const cleanFull = (nulIdx >= 0 ? rawPath.slice(0, nulIdx) : rawPath).trim().replace(/\//g, '\\');
  if (!cleanFull || !cleanFull.includes('\\')) return null;

  const originalFileName = cleanFull.split('\\').filter(Boolean).pop() || '';
  if (!originalFileName) return null;

  const keyInfo = extractRecycleBinKey(fileNameHint);
  return {
    version: verLo as 1 | 2,
    originalSizeBytes,
    deletedTimestampIso,
    originalFullPath: cleanFull,
    originalFileName,
    recycleKey: keyInfo.key
  };
}

/**
 * Normalizes a Windows full path (e.g. `C:\Users\Alice\Doc.pdf`) into a wizard tree path (`\Users\Alice\Doc.pdf`).
 */
function normalizeRestoredRecyclePath(fullPath: string): string {
  const noDrive = fullPath.replace(/^[A-Za-z]:/, '').replace(/\//g, '\\').replace(/\\+/g, '\\');
  return noDrive.startsWith('\\') ? noDrive : `\\${noDrive}`;
}

/**
 * Post-scan correlator pairing Windows `$Recycle.Bin` `$I*` metadata entries with `$R*` data payloads.
 * Restores original file names, original directory trees, and deletion timestamps.
 */
export async function correlateWindowsRecycleBinArtifacts(
  artifacts: RecoveredFileArtifact[],
  externalIMap?: Map<string, RecycleBinIMetadata>,
  onLog?: (msg: string) => void
): Promise<RecoveredFileArtifact[]> {
  const iMap = new Map<string, RecycleBinIMetadata>(externalIMap ? Array.from(externalIMap.entries()) : []);

  // Step 1: Parse any discovered $Ixxxxxx records in the artifact list
  for (const a of artifacts) {
    const { kind, key } = extractRecycleBinKey(a.name);
    if (kind === 'I' && key && !iMap.has(key) && a.sizeBytes >= 28 && a.sizeBytes <= 8192) {
      try {
        const bytes = await a.extractPayload();
        const meta = parseRecycleBinIMetadata(bytes, a.name);
        if (meta) {
          iMap.set(key, meta);
        }
      } catch {
        // Ignore unreadable $I metadata
      }
    }
  }

  if (iMap.size === 0) return artifacts;

  let matchedCount = 0;
  const out: RecoveredFileArtifact[] = [];

  for (const a of artifacts) {
    const { kind, key } = extractRecycleBinKey(a.name);
    if (kind === 'R' && key) {
      // Match exact key (e.g. "ABC123.PDF") or stem without extension
      const stem = key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : key;
      const meta =
        iMap.get(key) ||
        Array.from(iMap.entries()).find(([k]) => k === key || k.startsWith(`${stem}.`) || k === stem)?.[1];

      if (meta) {
        matchedCount++;
        const restoredTreePath = normalizeRestoredRecyclePath(meta.originalFullPath);
        const restoredExt = meta.originalFileName.includes('.')
          ? meta.originalFileName.split('.').pop()!.toLowerCase()
          : a.extension;

        out.push({
          ...a,
          name: meta.originalFileName,
          extension: restoredExt,
          path: restoredTreePath,
          deletedTimestampIso: meta.deletedTimestampIso || a.deletedTimestampIso,
          recycleBinRecovered: true,
          recycleBinOriginalPath: meta.originalFullPath,
          journalSource: a.journalSource
            ? a.journalSource.includes('$Recycle.Bin')
              ? a.journalSource
              : `${a.journalSource}+$Recycle.Bin($I/$R)`
            : '$Recycle.Bin($I/$R)',
          sourceMethod: `${a.sourceMethod} → $Recycle.Bin 복원(${a.name})`,
          isOrphanPath: false
        });
        continue;
      }
    }
    out.push(a);
  }

  if (matchedCount > 0) {
    onLog?.(
      `[$Recycle.Bin Correlator] Paired ${matchedCount} deleted $R payload(s) with $I metadata (restored original paths & deletion timestamps).`
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. 4-Axis Precision Recoverability Grading (A-F)
// ---------------------------------------------------------------------------

export function scoreToGrade(score: number): RecoverabilityGrade {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 55) return 'C';
  if (score >= 30) return 'D';
  return 'F';
}

export function computeRecoverabilityGrading(artifact: RecoveredFileArtifact): {
  grade: RecoverabilityGrade;
  score: number;
  breakdown: ArtifactGradeBreakdown;
} {
  const cState: ArtifactCollisionState = artifact.collisionState || 'intact';
  const conflictPct = Math.max(0, Math.min(100, artifact.conflictPct ?? 0));
  const zeroSectors = artifact.zeroPaddedSectors ?? 0;

  // Axis 1: Cluster allocation integrity (40 pts)
  let clusterIntegrityPts = 40;
  if (cState === 'overwritten') {
    clusterIntegrityPts = Math.max(0, Math.round(((100 - conflictPct) / 100) * 14));
  } else if (cState === 'partial_collision') {
    clusterIntegrityPts = Math.max(8, Math.round(40 * (1 - conflictPct / 100)));
  } else if (cState === 'bad_sector_overlap') {
    clusterIntegrityPts = Math.max(10, 32 - Math.min(20, zeroSectors * 4));
  } else if (cState === 'carved_unallocated') {
    clusterIntegrityPts = artifact.isFragmented ? 30 : 35;
  } else {
    clusterIntegrityPts = 40;
  }

  // Axis 2: Container / Signature structure validation (30 pts)
  const vState: ArtifactValidationState = artifact.validationState || 'unverified';
  let containerValidationPts = 18;
  if (vState === 'valid') containerValidationPts = 30;
  else if (vState === 'truncated_footer') containerValidationPts = 19;
  else if (vState === 'zero_padded') containerValidationPts = Math.max(10, 22 - Math.min(10, zeroSectors * 2));
  else if (vState === 'header_only') containerValidationPts = 15;
  else if (artifact.footerVerified === true) containerValidationPts = 28;

  // Axis 3: Entropy & non-zero payload health (15 pts)
  let entropyHealthPts = 14;
  if (artifact.sizeBytes === 0) {
    entropyHealthPts = 0;
  } else if (cState === 'overwritten' && (artifact.conflictingOwnerHint || '').toLowerCase().includes('zero')) {
    entropyHealthPts = 1;
  } else if (artifact.shannonEntropy !== undefined) {
    if (artifact.shannonEntropy <= 0.15) entropyHealthPts = 2;
    else if (artifact.shannonEntropy >= 1.5) entropyHealthPts = 15;
    else entropyHealthPts = 10;
  } else if (zeroSectors > 0) {
    entropyHealthPts = 9;
  }

  // Axis 4: Metadata / reassembly completeness (15 pts)
  let metadataCompletenessPts = 12;
  const jSrc = (artifact.journalSource || artifact.sourceMethod || '').toLowerCase();
  if (artifact.recycleBinRecovered || jSrc.includes('$mft') || jSrc.includes('ext4') || jSrc.includes('fat')) {
    metadataCompletenessPts = artifact.isOrphanPath ? 12 : 15;
  } else if (jSrc.includes('carv')) {
    metadataCompletenessPts = artifact.footerVerified ? 13 : 9;
  }
  if (artifact.isFragmented && !artifact.footerVerified) {
    metadataCompletenessPts = Math.max(6, metadataCompletenessPts - 3);
  }

  // Hard ceiling rules so severely damaged or empty files cannot falsely earn A/B
  let total = Math.max(
    0,
    Math.min(100, clusterIntegrityPts + containerValidationPts + entropyHealthPts + metadataCompletenessPts)
  );
  if (artifact.sizeBytes === 0) total = Math.min(total, 18);
  if (cState === 'overwritten' && conflictPct >= 80) total = Math.min(total, 28);
  if (cState === 'bad_sector_overlap' && zeroSectors > 0) total = Math.min(total, 72);

  const grade = scoreToGrade(total);
  const reasons: string[] = [
    `클러스터 무결성 ${clusterIntegrityPts}/40`,
    `컨테이너 구조 ${containerValidationPts}/30`,
    `엔트로피/실데이터 ${entropyHealthPts}/15`,
    `메타데이터 완결성 ${metadataCompletenessPts}/15`
  ];
  if (artifact.recycleBinRecovered) reasons.push('휴지통($I/$R) 원본 경로·시각 복원됨');
  if (zeroSectors > 0) reasons.push(`배드섹터 ${zeroSectors}섹터 0x00 패딩`);
  if (artifact.isFragmented) reasons.push(`단편화 재조립 (${artifact.fragmentCount || 2}구간)`);

  return {
    grade,
    score: total,
    breakdown: {
      clusterIntegrityPts,
      containerValidationPts,
      entropyHealthPts,
      metadataCompletenessPts,
      reasons
    }
  };
}

export function enrichArtifactWithGrading(artifact: RecoveredFileArtifact): RecoveredFileArtifact {
  const { grade, score, breakdown } = computeRecoverabilityGrading(artifact);
  return {
    ...artifact,
    recoverabilityGrade: grade,
    recoverabilityScore: score,
    gradeBreakdown: breakdown
  };
}

// ---------------------------------------------------------------------------
// 4. Multi-Source Artifact Deduplication & Noise Collapse
// ---------------------------------------------------------------------------

function sourcePriorityScore(a: RecoveredFileArtifact): number {
  let s = 0;
  if (a.recycleBinRecovered) s += 100;
  const js = (a.journalSource || a.sourceMethod || '').toLowerCase();
  if (js.includes('$mft') || js.includes('ext4') || js.includes('fat32') || js.includes('exfat')) s += 60;
  if (js.includes('$usnjrnl') || js.includes('$logfile') || js.includes('jbd2')) s += 20;
  if (js.includes('$i30')) s += 15;
  if (a.collisionState === 'carved_unallocated' || js === 'carved') s += 10;
  if (!a.isOrphanPath) s += 12;
  if (a.footerVerified) s += 8;
  return s + (a.confidencePct || 0) * 0.05;
}

export function deduplicateRecoveredArtifacts(
  artifacts: RecoveredFileArtifact[],
  onLog?: (msg: string) => void
): RecoveredFileArtifact[] {
  if (artifacts.length <= 1) return artifacts.map(enrichArtifactWithGrading);

  const byKey = new Map<string, RecoveredFileArtifact>();
  let collapsed = 0;

  for (const raw of artifacts) {
    const item = enrichArtifactWithGrading(raw);
    const lbaBucket = item.startLba > 0 ? item.startLba : -1;
    // Key by start LBA + exact size if LBA > 0; resident/metadata-only records keep unique id key
    const dedupKey =
      lbaBucket > 0 && item.sizeBytes > 0
        ? `lba:${lbaBucket}:sz:${item.sizeBytes}`
        : `id:${item.id}`;

    const existing = byKey.get(dedupKey);
    if (!existing) {
      byKey.set(dedupKey, item);
      continue;
    }

    collapsed++;
    const keepNew = sourcePriorityScore(item) > sourcePriorityScore(existing);
    const winner = keepNew ? item : existing;
    const loser = keepNew ? existing : item;

    const mergedCount = (existing.mergedDuplicateCount || 0) + (item.mergedDuplicateCount || 0) + 1;
    const mergedSource =
      winner.journalSource && loser.journalSource && !winner.journalSource.includes(loser.journalSource)
        ? `${winner.journalSource}+${loser.journalSource}`
        : winner.journalSource || loser.journalSource;

    byKey.set(
      dedupKey,
      enrichArtifactWithGrading({
        ...winner,
        mergedDuplicateCount: mergedCount,
        journalSource: mergedSource,
        footerVerified: winner.footerVerified || loser.footerVerified,
        deletedTimestampIso: winner.deletedTimestampIso || loser.deletedTimestampIso
      })
    );
  }

  if (collapsed > 0) {
    onLog?.(`[Deduplicator] Merged ${collapsed} duplicate detection(s) sharing identical start LBA & file size.`);
  }

  return Array.from(byKey.values());
}

export function isLowValueSystemNoise(artifact: RecoveredFileArtifact): boolean {
  if (artifact.sizeBytes <= 0) return true;
  const lowerName = (artifact.name || '').toLowerCase();
  if (
    lowerName === 'desktop.ini' ||
    lowerName === 'thumbs.db' ||
    lowerName === '.ds_store' ||
    lowerName.startsWith('$')
  ) {
    return true;
  }
  const lowerPath = (artifact.path || '').toLowerCase();
  if (lowerPath.includes('\\$extend\\') || lowerPath.includes('\\system volume information\\')) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 5. Search Compiler (Plain / Glob / Regex)
// ---------------------------------------------------------------------------

export function compileArtifactSearchMatcher(
  query: string,
  mode: 'plain' | 'regex'
): { matcher: ((text: string) => boolean) | null; error: string | null } {
  const trimmed = query.trim();
  if (!trimmed) return { matcher: null, error: null };

  if (mode === 'plain') {
    const q = trimmed.toLowerCase();
    return {
      matcher: (text: string) => text.toLowerCase().includes(q),
      error: null
    };
  }

  // Support simple glob shorthand if user enters `*.jpg` without regex escapes
  let pattern = trimmed;
  if (/^\*\.[\w.-]+$/.test(trimmed)) {
    pattern = `^.*\\.${trimmed.slice(2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  }

  if (pattern.length > 160) {
    return {
      matcher: null,
      error: '정규식 패턴은 160자 이하로 입력해 주세요.'
    };
  }

  // Reject nested-quantifier patterns that can cause catastrophic backtracking
  if (/(\([^)]*[+*][^)]*\)|\[[^\]]*\])[+*?{]/.test(pattern) || /\\[1-9][+*?{]/.test(pattern)) {
    return {
      matcher: null,
      error: '성능 저하를 유발할 수 있는 중첩 반복 정규식은 사용할 수 없습니다.'
    };
  }

  try {
    const re = new RegExp(pattern, 'i');
    return {
      matcher: (text: string) => re.test(text),
      error: null
    };
  } catch (err: any) {
    return {
      matcher: null,
      error: err?.message || 'Invalid Regular Expression'
    };
  }
}

// ---------------------------------------------------------------------------
// 6. Rich Multi-Format Preview Inspectors (ZIP/OOXML, EXIF/PNG, PDF, Encoding, Zero-Runs)
// ---------------------------------------------------------------------------

export interface ZipArchiveEntryPreview {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  crc32Hex: string;
  isDirectory: boolean;
}

export interface ZipArchivePreviewInfo {
  entries: ZipArchiveEntryPreview[];
  totalEntriesDeclared: number;
  truncatedParse: boolean;
}

export function parseZipCentralDirectoryPreview(bytes: Uint8Array): ZipArchivePreviewInfo | null {
  if (bytes.length < 22) return null;
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    return null;
  }

  const entries: ZipArchiveEntryPreview[] = [];
  let truncatedParse = false;
  let totalDeclared = 0;

  // 1. Try End of Central Directory (PK\x05\x06) near tail
  const searchStart = Math.max(0, bytes.length - 65558);
  let eocdOff = -1;
  for (let p = bytes.length - 22; p >= searchStart; p--) {
    if (bytes[p] === 0x50 && bytes[p + 1] === 0x4b && bytes[p + 2] === 0x05 && bytes[p + 3] === 0x06) {
      eocdOff = p;
      break;
    }
  }

  const utf8Dec = new TextDecoder('utf-8', { fatal: false });

  if (eocdOff >= 0) {
    totalDeclared = bytes[eocdOff + 10] | (bytes[eocdOff + 11] << 8);
    const cdOffset = readU32LeUtil(bytes, eocdOff + 16);
    let pos = cdOffset;
    while (pos + 46 <= eocdOff && entries.length < 300) {
      if (readU32LeUtil(bytes, pos) !== 0x02014b50) break;
      const method = bytes[pos + 10] | (bytes[pos + 11] << 8);
      const crc = readU32LeUtil(bytes, pos + 16);
      const compSz = readU32LeUtil(bytes, pos + 20);
      const uncompSz = readU32LeUtil(bytes, pos + 24);
      const nameLen = bytes[pos + 28] | (bytes[pos + 29] << 8);
      const extraLen = bytes[pos + 30] | (bytes[pos + 31] << 8);
      const commentLen = bytes[pos + 32] | (bytes[pos + 33] << 8);
      if (pos + 46 + nameLen > bytes.length) break;
      const name = utf8Dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      entries.push({
        name,
        compressedSize: compSz,
        uncompressedSize: uncompSz,
        method,
        crc32Hex: `0x${crc.toString(16).toUpperCase().padStart(8, '0')}`,
        isDirectory: name.endsWith('/')
      });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    if (entries.length > 0) {
      return {
        entries,
        totalEntriesDeclared: Math.max(totalDeclared, entries.length),
        truncatedParse: false
      };
    }
  }

  // 2. Fallback for truncated/damaged ZIP: scan Local File Headers (PK\x03\x04) linearly
  truncatedParse = true;
  let pos = 0;
  while (pos + 30 <= bytes.length && entries.length < 200) {
    if (bytes[pos] !== 0x50 || bytes[pos + 1] !== 0x4b || bytes[pos + 2] !== 0x03 || bytes[pos + 3] !== 0x04) {
      break;
    }
    const method = bytes[pos + 8] | (bytes[pos + 9] << 8);
    const crc = readU32LeUtil(bytes, pos + 14);
    const compSz = readU32LeUtil(bytes, pos + 18);
    const uncompSz = readU32LeUtil(bytes, pos + 22);
    const nameLen = bytes[pos + 26] | (bytes[pos + 27] << 8);
    const extraLen = bytes[pos + 28] | (bytes[pos + 29] << 8);
    if (nameLen === 0 || pos + 30 + nameLen > bytes.length) break;
    const name = utf8Dec.decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    entries.push({
      name,
      compressedSize: compSz,
      uncompressedSize: uncompSz,
      method,
      crc32Hex: `0x${crc.toString(16).toUpperCase().padStart(8, '0')}`,
      isDirectory: name.endsWith('/')
    });
    const next = pos + 30 + nameLen + extraLen + compSz;
    if (next <= pos || next >= bytes.length) break;
    pos = next;
  }

  return entries.length > 0
    ? { entries, totalEntriesDeclared: entries.length, truncatedParse }
    : null;
}

export interface ImageExifMetadataSummary {
  dimensions?: string;
  cameraMake?: string;
  cameraModel?: string;
  capturedAt?: string;
}

export function extractImageMetadataSummary(bytes: Uint8Array, extHint: string): ImageExifMetadataSummary | null {
  const ext = extHint.toLowerCase();
  if (ext === 'png' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const w = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
    const h = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
    if (w > 0 && h > 0 && w < 65536 && h < 65536) {
      return { dimensions: `${w} × ${h} px` };
    }
    return null;
  }

  if ((ext === 'jpg' || ext === 'jpeg') && bytes.length >= 24 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const out: ImageExifMetadataSummary = {};
    let pos = 2;
    while (pos + 4 <= bytes.length && pos < 256 * 1024) {
      if (bytes[pos] !== 0xff) break;
      const marker = bytes[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
        pos += 2;
        continue;
      }
      const segLen = (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (segLen < 2 || pos + 2 + segLen > bytes.length) break;

      // SOF0 / SOF2 dimensions
      if ((marker === 0xc0 || marker === 0xc2) && segLen >= 7) {
        const h = (bytes[pos + 5] << 8) | bytes[pos + 6];
        const w = (bytes[pos + 7] << 8) | bytes[pos + 8];
        if (w > 0 && h > 0) out.dimensions = `${w} × ${h} px`;
      }

      // APP1 Exif ASCII probe
      if (marker === 0xe1 && segLen > 16) {
        const exifHdr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        if (exifHdr === 'Exif') {
          const tiffStart = pos + 10;
          const isLe = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
          const isBe = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
          if (isLe || isBe) {
            const r16 = (o: number) =>
              isLe ? bytes[o] | (bytes[o + 1] << 8) : (bytes[o] << 8) | bytes[o + 1];
            const r32 = (o: number) =>
              isLe
                ? readU32LeUtil(bytes, o)
                : (((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0);
            const ifd0Off = tiffStart + r32(tiffStart + 4);
            if (ifd0Off + 2 <= pos + 2 + segLen) {
              const tagCount = Math.min(48, r16(ifd0Off));
              for (let t = 0; t < tagCount; t++) {
                const tOff = ifd0Off + 2 + t * 12;
                if (tOff + 12 > pos + 2 + segLen) break;
                const tag = r16(tOff);
                const type = r16(tOff + 2);
                const cnt = r32(tOff + 4);
                if (type === 2 && cnt > 1 && cnt < 64) {
                  const valOff = cnt <= 4 ? tOff + 8 : tiffStart + r32(tOff + 8);
                  if (valOff >= tiffStart && valOff + cnt <= pos + 2 + segLen) {
                    const str = String.fromCharCode(...Array.from(bytes.subarray(valOff, valOff + cnt - 1)))
                      .replace(/\0/g, '')
                      .trim();
                    if (tag === 0x010f && str) out.cameraMake = str;
                    else if (tag === 0x0110 && str) out.cameraModel = str;
                    else if ((tag === 0x0132 || tag === 0x9003) && str) out.capturedAt = str;
                  }
                }
              }
            }
          }
        }
      }
      pos += 2 + segLen;
    }
    return out.dimensions || out.cameraMake || out.cameraModel || out.capturedAt ? out : null;
  }
  return null;
}

export interface PdfMetadataSummary {
  pdfVersion: string;
  estimatedPages: number;
  hasXref: boolean;
  hasEof: boolean;
  titleHint?: string;
}

export function extractPdfMetadataSummary(bytes: Uint8Array): PdfMetadataSummary | null {
  if (bytes.length < 8) return null;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 32)));
  const verMatch = head.match(/^%PDF-(\d\.\d)/);
  if (!verMatch) return null;

  const fullText = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 512 * 1024)));
  const pageMatches = fullText.match(/\/Type\s*\/Page\b(?!s)/g);
  const titleMatch = fullText.match(/\/Title\s*\(([^)]{1,80})\)/);
  return {
    pdfVersion: verMatch[1],
    estimatedPages: pageMatches ? pageMatches.length : 1,
    hasXref: fullText.includes('xref') || fullText.includes('/XRef'),
    hasEof: fullText.includes('%%EOF'),
    titleHint: titleMatch ? titleMatch[1].trim() : undefined
  };
}

export function decodeTextWithAutoEncoding(bytes: Uint8Array): { text: string; encoding: string } {
  const sample = bytes.subarray(0, Math.min(bytes.length, 48 * 1024));
  if (sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe) {
    return {
      text: new TextDecoder('utf-16le', { fatal: false }).decode(sample.subarray(2)),
      encoding: 'UTF-16LE (BOM)'
    };
  }
  if (sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff) {
    return {
      text: new TextDecoder('utf-16be', { fatal: false }).decode(sample.subarray(2)),
      encoding: 'UTF-16BE (BOM)'
    };
  }
  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true }).decode(sample);
    return { text: strictUtf8, encoding: 'UTF-8' };
  } catch {
    try {
      const eucKr = new TextDecoder('euc-kr', { fatal: false }).decode(sample);
      return { text: eucKr, encoding: 'EUC-KR / CP949' };
    } catch {
      return {
        text: new TextDecoder('utf-8', { fatal: false }).decode(sample),
        encoding: 'UTF-8 (Lossy)'
      };
    }
  }
}

export function detectZeroPaddedOffsetRanges(
  bytes: Uint8Array,
  sectorSize = 512
): Array<{ offsetBytes: number; lengthBytes: number }> {
  const spans: Array<{ offsetBytes: number; lengthBytes: number }> = [];
  const step = Math.max(512, sectorSize);
  let runStart = -1;

  for (let off = 0; off + step <= bytes.length; off += step) {
    let allZero = true;
    for (let k = 0; k < step; k++) {
      if (bytes[off + k] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      if (runStart < 0) runStart = off;
    } else if (runStart >= 0) {
      spans.push({ offsetBytes: runStart, lengthBytes: off - runStart });
      runStart = -1;
    }
  }
  if (runStart >= 0) {
    spans.push({ offsetBytes: runStart, lengthBytes: bytes.length - runStart });
  }
  return spans;
}

// ---------------------------------------------------------------------------
// 7. Damage Audit Report Formatter
// ---------------------------------------------------------------------------

export function buildDamageAuditSummaryText(
  items: Array<{
    exportPath: string;
    sizeBytes: number;
    recoverabilityGrade?: RecoverabilityGrade;
    recoverabilityScore?: number;
    damageReport?: ArtifactDamageReport;
  }>
): string {
  const lines: string[] = [
    '=== DiskSentinel Recovery Damage & Sector Retry Audit Report ===',
    `Generated At: ${new Date().toISOString()}`,
    `Total Audited Files: ${items.length}`,
    ''
  ];

  const damaged = items.filter(i => (i.damageReport?.zeroPaddedSectors ?? 0) > 0 || (i.damageReport?.totalRetries ?? 0) > 0);
  lines.push(`Files With Bad-Sector Retries or 0x00 Padding: ${damaged.length}`);
  lines.push('----------------------------------------------------------------');

  for (const item of items) {
    const dr = item.damageReport;
    const padSectors = dr?.zeroPaddedSectors ?? 0;
    const retries = dr?.totalRetries ?? 0;
    lines.push(
      `[Grade ${item.recoverabilityGrade || '?'} / ${item.recoverabilityScore ?? 0}%] ${item.exportPath} (${item.sizeBytes} B) | Intact=${dr?.intactRatePct ?? 100}% | Retries=${retries} | 0x00 Padded Sectors=${padSectors}`
    );
    if (dr && dr.damagedSectors.length > 0) {
      for (const ds of dr.damagedSectors.slice(0, 20)) {
        lines.push(
          `   -> LBA #${ds.lba} (fileOffset=0x${ds.byteOffsetInFile.toString(16).toUpperCase()}, ${ds.lengthBytes} B) | attempts=${ds.attempts} | ${
            ds.zeroPadded ? '0x00 PADDED' : ds.recoveredOnRetry ? 'RECOVERED ON RETRY' : 'OK'
          }`
        );
      }
      if (dr.damagedSectors.length > 20) {
        lines.push(`   ... (+${dr.damagedSectors.length - 20} more damaged sector entries)`);
      }
    }
  }

  return lines.join('\n');
}
