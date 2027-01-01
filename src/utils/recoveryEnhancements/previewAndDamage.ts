/**
 * @file previewAndDamage.ts
 * @brief ZIP Central Directory, EXIF/PNG, PDF, auto-encoding text previews, and zero-run damage audit.
 * @license Apache-2.0
 */

import type { ArtifactDamageReport, RecoverabilityGrade } from "../realRecoveryEngine";
import { readU32LeUtil } from "./pauseAndRecycle";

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

export function parseZipCentralDirectoryPreview(
  bytes: Uint8Array,
  tailBytes?: Uint8Array,
  totalSizeBytes?: number
): ZipArchivePreviewInfo | null {
  if (bytes.length < 22) return null;
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    return null;
  }

  const entries: ZipArchiveEntryPreview[] = [];
  let truncatedParse = false;
  let totalDeclared = 0;
  const utf8Dec = new TextDecoder('utf-8', { fatal: false });

  const parseCdFromBuffer = (buf: Uint8Array, bufFileBaseOffset: number): boolean => {
    const searchStart = Math.max(0, buf.length - 65558);
    let eocdOff = -1;
    for (let p = buf.length - 22; p >= searchStart; p--) {
      if (buf[p] === 0x50 && buf[p + 1] === 0x4b && buf[p + 2] === 0x05 && buf[p + 3] === 0x06) {
        eocdOff = p;
        break;
      }
    }
    if (eocdOff < 0) return false;

    totalDeclared = buf[eocdOff + 10] | (buf[eocdOff + 11] << 8);
    const absCdOffset = readU32LeUtil(buf, eocdOff + 16);
    const relCdOffset = absCdOffset - bufFileBaseOffset;
    if (relCdOffset >= 0 && relCdOffset < eocdOff) {
      let pos = relCdOffset;
      while (pos + 46 <= eocdOff && entries.length < 300) {
        if (readU32LeUtil(buf, pos) !== 0x02014b50) break;
        const method = buf[pos + 10] | (buf[pos + 11] << 8);
        const crc = readU32LeUtil(buf, pos + 16);
        const compSz = readU32LeUtil(buf, pos + 20);
        const uncompSz = readU32LeUtil(buf, pos + 24);
        const nameLen = buf[pos + 28] | (buf[pos + 29] << 8);
        const extraLen = buf[pos + 30] | (buf[pos + 31] << 8);
        const commentLen = buf[pos + 32] | (buf[pos + 33] << 8);
        if (pos + 46 + nameLen > buf.length) break;
        const name = utf8Dec.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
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
      if (entries.length > 0) return true;
    }

    // Fallback: scan buffer directly for PK\x01\x02 Central Directory headers when CD spans boundary
    for (let scan = 0; scan + 46 <= eocdOff && entries.length < 300; ) {
      if (readU32LeUtil(buf, scan) === 0x02014b50) {
        const method = buf[scan + 10] | (buf[scan + 11] << 8);
        const crc = readU32LeUtil(buf, scan + 16);
        const compSz = readU32LeUtil(buf, scan + 20);
        const uncompSz = readU32LeUtil(buf, scan + 24);
        const nameLen = buf[scan + 28] | (buf[scan + 29] << 8);
        const extraLen = buf[scan + 30] | (buf[scan + 31] << 8);
        const commentLen = buf[scan + 32] | (buf[scan + 33] << 8);
        if (nameLen > 0 && nameLen <= 512 && scan + 46 + nameLen <= eocdOff) {
          const name = utf8Dec.decode(buf.subarray(scan + 46, scan + 46 + nameLen));
          if (!/[\x00-\x1f]/.test(name)) {
            entries.push({
              name,
              compressedSize: compSz,
              uncompressedSize: uncompSz,
              method,
              crc32Hex: `0x${crc.toString(16).toUpperCase().padStart(8, '0')}`,
              isDirectory: name.endsWith('/')
            });
            scan += 46 + nameLen + extraLen + commentLen;
            continue;
          }
        }
      }
      scan++;
    }
    return entries.length > 0;
  };

  // 1. Try End of Central Directory (PK\x05\x06) in head buffer first, then tail buffer
  if (parseCdFromBuffer(bytes, 0)) {
    return {
      entries,
      totalEntriesDeclared: Math.max(totalDeclared, entries.length),
      truncatedParse: false
    };
  }
  if (tailBytes && tailBytes.length >= 22) {
    const tailBase = Math.max(0, (totalSizeBytes ?? tailBytes.length) - tailBytes.length);
    if (parseCdFromBuffer(tailBytes, tailBase)) {
      return {
        entries,
        totalEntriesDeclared: Math.max(totalDeclared, entries.length),
        truncatedParse: entries.length < totalDeclared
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

