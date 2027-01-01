/**
 * @file pauseAndRecycle.ts
 * @brief Cooperative scan pause/resume controller and Windows $Recycle.Bin ($I/$R) correlator.
 * @license Apache-2.0
 */

import type { RecoveredFileArtifact } from "../realRecoveryEngine";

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

export function readU32LeUtil(buf: Uint8Array, off: number): number {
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

export const utf16Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;

export function extractRecycleBinKey(fileName: string): { kind: 'I' | 'R' | null; key: string } {
  const base = (fileName || '').split(/[\\/]/).pop() || '';
  // FAT32/exFAT 0xE5 deletion replaces leading '$' with '_' (_IXXXXXX / _RXXXXXX)
  const m = base.match(/^[$_]([IR])([A-Za-z0-9._-]+)$/i);
  if (!m) return { kind: null, key: '' };
  const kind = m[1].toUpperCase() as 'I' | 'R';
  return { kind, key: m[2].toUpperCase() };
}

export function isDosShortAlias(name: string): boolean {
  const base = (name || '').split(/[\\/]/).pop() || '';
  if (!base) return false;
  if (/~\d+(\.|$)/.test(base)) return true;
  return false;
}

export function isSyntheticOrMangledName(name: string): boolean {
  const base = (name || '').split(/[\\/]/).pop() || '';
  if (!base) return true;
  if (/^Carved_\d+_LBA\d+\./i.test(base)) return true;
  if (/^(ext4_)?(MFT|inode)_\d+(\.[a-z0-9]+)?$/i.test(base)) return true;
  if (extractRecycleBinKey(base).kind === 'R') return true;
  // FAT32 0xE5 deleted 8.3 short name (_EPORT.PDF / _eport.pdf)
  if (/^_[A-Z0-9~!#$%^&(){}'@`-]{1,7}(\.[A-Z0-9]{1,3})?$/i.test(base)) return true;
  if (isDosShortAlias(base)) return true;
  return false;
}

export function isPureUpperDos83Name(name: string): boolean {
  const base = (name || '').split(/[\\/]/).pop() || '';
  if (!base) return false;
  return /^[A-Z0-9_!#$%&'()\-@^`{}~]{1,8}(\.[A-Z0-9]{1,3})?$/.test(base);
}

export function isBetterFilename(candidate: string, existing?: string): boolean {
  const c = (candidate || '').trim();
  if (!c || c === '.' || c === '..') return false;
  const e = (existing || '').trim();
  if (!e || e === '.' || e === '..') return true;
  if (c === e) return false;

  const cSynth = isSyntheticOrMangledName(c);
  const eSynth = isSyntheticOrMangledName(e);
  if (!cSynth && eSynth) return true;
  if (cSynth && !eSynth) return false;

  const cShort = isDosShortAlias(c);
  const eShort = isDosShortAlias(e);
  if (!cShort && eShort) return true;
  if (cShort && !eShort) return false;

  const cDot = c.lastIndexOf('.');
  const eDot = e.lastIndexOf('.');
  const cStem = cDot > 0 ? c.slice(0, cDot) : c;
  const eStem = eDot > 0 ? e.slice(0, eDot) : e;
  const cExt = cDot > 0 ? c.slice(cDot + 1).toLowerCase() : '';
  const eExt = eDot > 0 ? e.slice(eDot + 1).toLowerCase() : '';

  // Upgrade uppercase DOS 8.3 short names without ~1 (e.g. ANNUALRE.PDF -> Annual_Report_2026.pdf)
  // when extensions match and the candidate preserves the 8.3 stem characters.
  if (isPureUpperDos83Name(e) && !isPureUpperDos83Name(c) && c.length > e.length && (!eExt || cExt === eExt)) {
    const normE = eStem.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const normC = cStem.replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (normE.length >= 3 && normC.startsWith(normE)) {
      return true;
    }
  }

  // Prefer longer descriptive name if one is a truncated short name
  if (c.length > e.length && c.toLowerCase().includes(eStem.toLowerCase())) {
    return true;
  }
  return false;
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
 * Restores original file names, original directory trees (including deleted `$Rxxxxxx\...` subfolders),
 * unique size+extension fallback matches, and deletion timestamps.
 */
export async function correlateWindowsRecycleBinArtifacts(
  artifacts: RecoveredFileArtifact[],
  externalIMap?: Map<string, RecycleBinIMetadata>,
  onLog?: (msg: string) => void
): Promise<RecoveredFileArtifact[]> {
  const iMap = new Map<string, RecycleBinIMetadata>(externalIMap ? Array.from(externalIMap.entries()) : []);
  const pairedIKeys = new Set<string>();

  // Step 1: Parse any discovered $Ixxxxxx / _Ixxxxxx records in the artifact list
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

  const findMetaForKey = (key: string): { matchedKey: string; meta: RecycleBinIMetadata } | null => {
    if (!key) return null;
    const direct = iMap.get(key);
    if (direct) return { matchedKey: key, meta: direct };
    const stem = key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : key;
    for (const [k, v] of iMap.entries()) {
      if (k === key || k === stem || k.startsWith(`${stem}.`)) {
        return { matchedKey: k, meta: v };
      }
    }
    return null;
  };

  let matchedCount = 0;
  const intermediate: RecoveredFileArtifact[] = [];

  for (const a of artifacts) {
    // Skip raw $Ixxxxxx 544-byte metadata helper entries once parsed into iMap
    const { kind, key } = extractRecycleBinKey(a.name);
    if (kind === 'I' && iMap.has(key)) {
      continue;
    }

    if (kind === 'R' && key) {
      const hit = findMetaForKey(key);
      if (hit) {
        matchedCount++;
        pairedIKeys.add(hit.matchedKey);
        const restoredTreePath = normalizeRestoredRecyclePath(hit.meta.originalFullPath);
        const restoredExt = hit.meta.originalFileName.includes('.')
          ? hit.meta.originalFileName.split('.').pop()!.toLowerCase()
          : a.extension;

        intermediate.push({
          ...a,
          name: hit.meta.originalFileName,
          extension: restoredExt,
          path: restoredTreePath,
          deletedTimestampIso: hit.meta.deletedTimestampIso || a.deletedTimestampIso,
          recycleBinRecovered: true,
          recycleBinOriginalPath: hit.meta.originalFullPath,
          originalNameSource: '$Recycle.Bin ($I/$R)',
          originalNameFallback: a.originalNameFallback || a.name,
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

    // Step 2b: Folder deletion in $Recycle.Bin ($Rxxxxxx\sub\report.pdf -> original folder path prefix)
    const lowerPath = (a.path || '').replace(/\//g, '\\');
    const folderMatch = lowerPath.match(/\\(?:\$Recycle\.Bin|RECYCLER)\\(?:[^\\]+\\)?([$_]R[A-Za-z0-9_-]+)\\(.+)$/i);
    if (folderMatch) {
      const folderRInfo = extractRecycleBinKey(folderMatch[1]);
      const relSubPath = folderMatch[2];
      const hit = findMetaForKey(folderRInfo.key);
      if (hit) {
        matchedCount++;
        pairedIKeys.add(hit.matchedKey);
        const baseOriginal = normalizeRestoredRecyclePath(hit.meta.originalFullPath).replace(/\\+$/, '');
        const restoredTreePath = `${baseOriginal}\\${relSubPath}`;
        intermediate.push({
          ...a,
          path: restoredTreePath,
          deletedTimestampIso: a.deletedTimestampIso || hit.meta.deletedTimestampIso,
          recycleBinRecovered: true,
          recycleBinOriginalPath: `${hit.meta.originalFullPath.replace(/\\+$/, '')}\\${relSubPath}`,
          originalNameSource: a.originalNameSource || '$Recycle.Bin 폴더 경로 복원',
          isOrphanPath: false
        });
        continue;
      }
    }

    intermediate.push(a);
  }

  // Step 3: Unique (originalSizeBytes, extension) fallback pairing for remaining unused $I records
  // against synthetic/carved/mangled files whose $MFT/$R name was lost
  const unusedBuckets = new Map<string, Array<{ key: string; meta: RecycleBinIMetadata }>>();
  for (const [k, meta] of iMap.entries()) {
    if (pairedIKeys.has(k) || meta.originalSizeBytes <= 0) continue;
    const ext = meta.originalFileName.includes('.')
      ? meta.originalFileName.split('.').pop()!.toLowerCase()
      : '';
    if (!ext) continue;
    const bKey = `${meta.originalSizeBytes}:${ext}`;
    const arr = unusedBuckets.get(bKey) || [];
    arr.push({ key: k, meta });
    unusedBuckets.set(bKey, arr);
  }

  const out: RecoveredFileArtifact[] = [];
  if (unusedBuckets.size > 0) {
    for (const a of intermediate) {
      if (!a.recycleBinRecovered && !isExistingFolderFile(a) && isSyntheticOrMangledName(a.name)) {
        const ext = (a.extension || (a.name.includes('.') ? a.name.split('.').pop()! : '')).toLowerCase();
        const bKey = `${a.sizeBytes}:${ext}`;
        const candidates = unusedBuckets.get(bKey);
        if (candidates && candidates.length === 1) {
          const hit = candidates[0];
          unusedBuckets.delete(bKey); // consume 1-to-1 unique match
          matchedCount++;
          const restoredTreePath = normalizeRestoredRecyclePath(hit.meta.originalFullPath);
          out.push({
            ...a,
            name: hit.meta.originalFileName,
            extension: ext,
            path: restoredTreePath,
            deletedTimestampIso: a.deletedTimestampIso || hit.meta.deletedTimestampIso,
            recycleBinRecovered: true,
            recycleBinOriginalPath: hit.meta.originalFullPath,
            originalNameSource: '$Recycle.Bin ($I 크기·형식 매칭)',
            originalNameFallback: a.originalNameFallback || a.name,
            journalSource: a.journalSource
              ? `${a.journalSource}+$Recycle.Bin($I)`
              : '$Recycle.Bin($I)',
            isOrphanPath: false
          });
          continue;
        }
      }
      out.push(a);
    }
  } else {
    out.push(...intermediate);
  }

  if (matchedCount > 0) {
    onLog?.(
      `[$Recycle.Bin Correlator] Paired ${matchedCount} deleted $R/folder/orphan payload(s) with $I metadata (restored original filenames, paths & deletion timestamps).`
    );
  }
  return out;
}

export function isExistingFolderFile(
  artifact: Pick<RecoveredFileArtifact, 'entryStatus' | 'journalSource'>
): boolean {
  if (artifact.entryStatus === 'existing') return true;
  if (artifact.entryStatus === 'deleted' || artifact.entryStatus === 'carved') return false;
  return (artifact.journalSource || '').toLowerCase().includes('(active)');
}

