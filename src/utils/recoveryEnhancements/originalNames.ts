/**
 * @file originalNames.ts
 * @brief Container magic detection, embedded original filename extraction, and async OOXML/ODF enrichment.
 * @license Apache-2.0
 */

import type { RecoveredFileArtifact } from "../realRecoveryEngine";
import {
  isBetterFilename,
  isExistingFolderFile,
  isSyntheticOrMangledName,
  readU32LeUtil,
  utf16Decoder
} from "./pauseAndRecycle";
import { parseZipCentralDirectoryPreview } from "./previewAndDamage";

// ---------------------------------------------------------------------------
// 8. Genuine Original Filename & Container Metadata Resolver
// ---------------------------------------------------------------------------

export interface EmbeddedOriginalNameMatch {
  fileName: string;
  extension?: string;
  sourceLabel: string;
}

export interface KnownFilenameHint {
  name: string;
  parentPath?: string;
  mftRecordNumber?: number;
  inodeNum?: number;
  offsetBytes?: number;
  startLba?: number;
  sizeBytes?: number;
  deletedTimestampIso?: string;
  sourceLabel: string;
}

function sanitizeRecoveredFilenameBase(raw: string): string {
  return (raw || '')
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[_.\s-]+|[_.\s-]+$/g, '')
    .slice(0, 96);
}

function isLowSignalTitleString(raw: string): boolean {
  const s = (raw || '').trim();
  if (s.length < 2) return true;
  if (/^(untitled|document\d*|new document|microsoft word|presentation\d*|book\d*|sheet\d*|default|unknown|none|n\/a|dcim|exif|olympus digital camera|canon|nikon|sony dsc|samsung)$/i.test(s)) {
    return true;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) {
    return true;
  }
  return false;
}

function findAsciiBytesIndex(buf: Uint8Array, needle: string, from = 0, limit = buf.length): number {
  const max = Math.min(buf.length, limit) - needle.length;
  if (max < from || needle.length === 0) return -1;
  const first = needle.charCodeAt(0);
  for (let i = from; i <= max; i++) {
    if (buf[i] !== first) continue;
    let ok = true;
    for (let j = 1; j < needle.length; j++) {
      if (buf[i + j] !== needle.charCodeAt(j)) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function findUtf16LeBytesIndex(buf: Uint8Array, asciiNeedle: string, from = 0, limit = buf.length): number {
  const byteLen = asciiNeedle.length * 2;
  const max = Math.min(buf.length, limit) - byteLen;
  if (max < from || byteLen === 0) return -1;
  const first = asciiNeedle.charCodeAt(0);
  for (let i = from; i <= max; i++) {
    if (buf[i] !== first || buf[i + 1] !== 0) continue;
    let ok = true;
    for (let j = 1; j < asciiNeedle.length; j++) {
      if (buf[i + j * 2] !== asciiNeedle.charCodeAt(j) || buf[i + j * 2 + 1] !== 0) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

export function detectContainerExtensionFromMagic(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 4) return null;
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];

  if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) return 'jpg';
  if (bytes.length >= 8 && b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a) return 'png';
  if (bytes.length >= 6 && b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) return 'gif';
  if (b0 === 0x42 && b1 === 0x4d && bytes.length >= 18) {
    const dib = readU32LeUtil(bytes, 14);
    if (dib === 40 || dib === 108 || dib === 124) return 'bmp';
  }
  if (bytes.length >= 5 && b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && bytes[4] === 0x2d) return 'pdf';
  if (b0 === 0x1f && b1 === 0x8b && b2 === 0x08) return 'gz';
  if (bytes.length >= 6 && b0 === 0x37 && b1 === 0x7a && b2 === 0xbc && b3 === 0xaf && bytes[4] === 0x27 && bytes[5] === 0x1c) return '7z';
  if (bytes.length >= 6 && b0 === 0x52 && b1 === 0x61 && b2 === 0x72 && b3 === 0x21 && bytes[4] === 0x1a && bytes[5] === 0x07) return 'rar';
  if (
    bytes.length >= 265 &&
    bytes[257] === 0x75 && bytes[258] === 0x73 && bytes[259] === 0x74 && bytes[260] === 0x61 && bytes[261] === 0x72
  ) {
    return 'tar';
  }
  if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) {
    const probeLim = Math.min(bytes.length, 32768);
    if (findAsciiBytesIndex(bytes, 'word/', 26, probeLim) >= 0) return 'docx';
    if (findAsciiBytesIndex(bytes, 'xl/', 26, probeLim) >= 0) return 'xlsx';
    if (findAsciiBytesIndex(bytes, 'ppt/', 26, probeLim) >= 0) return 'pptx';
    if (findAsciiBytesIndex(bytes, 'application/vnd.oasis.opendocument.text', 26, probeLim) >= 0) return 'odt';
    if (findAsciiBytesIndex(bytes, 'application/vnd.oasis.opendocument.spreadsheet', 26, probeLim) >= 0) return 'ods';
    if (findAsciiBytesIndex(bytes, 'application/vnd.oasis.opendocument.presentation', 26, probeLim) >= 0) return 'odp';
    return 'zip';
  }
  if (
    bytes.length >= 512 &&
    b0 === 0xd0 && b1 === 0xcf && b2 === 0x11 && b3 === 0xe0 &&
    bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1
  ) {
    const probeLim = Math.min(bytes.length, 16384);
    if (findUtf16LeBytesIndex(bytes, 'HwpSummaryInformation', 512, probeLim) >= 0 || findUtf16LeBytesIndex(bytes, 'FileHeader', 512, probeLim) >= 0) return 'hwp';
    if (findUtf16LeBytesIndex(bytes, 'Workbook', 512, probeLim) >= 0 || findUtf16LeBytesIndex(bytes, 'Book', 512, probeLim) >= 0) return 'xls';
    if (findUtf16LeBytesIndex(bytes, 'PowerPoint', 512, probeLim) >= 0) return 'ppt';
    return 'doc';
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'mp4';
  if (bytes.length >= 12 && b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) {
    const fcc = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (fcc === 'WAVE') return 'wav';
    if (fcc === 'WEBP') return 'webp';
    if (fcc === 'AVI ') return 'avi';
  }
  if (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43) return 'flac';
  if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) return 'ogg';
  if ((b0 === 0x49 && b1 === 0x44 && b2 === 0x33) || (b0 === 0xff && (b1 & 0xe0) === 0xe0)) return 'mp3';
  if (bytes.length >= 16 && b0 === 0x53 && b1 === 0x51 && b2 === 0x4c && b3 === 0x69 && findAsciiBytesIndex(bytes, 'SQLite format 3', 0, 16) === 0) return 'sqlite';
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return 'elf';
  if (b0 === 0x4d && b1 === 0x5a && bytes.length >= 64) {
    const peOff = readU32LeUtil(bytes, 0x3c);
    if (peOff >= 64 && peOff <= 1024 && peOff + 4 <= bytes.length && bytes[peOff] === 0x50 && bytes[peOff + 1] === 0x45) {
      return 'exe';
    }
  }
  if (
    bytes.length >= 32 &&
    (findAsciiBytesIndex(bytes, 'From:', 0, 64) === 0 ||
      findAsciiBytesIndex(bytes, 'Return-Path:', 0, 64) === 0 ||
      findAsciiBytesIndex(bytes, 'Delivered-To:', 0, 64) === 0 ||
      findAsciiBytesIndex(bytes, 'MIME-Version:', 0, 128) >= 0) &&
    findAsciiBytesIndex(bytes, 'Subject:', 0, Math.min(bytes.length, 4096)) >= 0
  ) {
    return 'eml';
  }
  return null;
}

function decodePdfTextLiteral(rawBytes: Uint8Array): string {
  if (rawBytes.length >= 2 && rawBytes[0] === 0xfe && rawBytes[1] === 0xff) {
    const be = rawBytes.subarray(2);
    const chars: string[] = [];
    for (let i = 0; i + 1 < be.length; i += 2) {
      const code = (be[i] << 8) | be[i + 1];
      if (code === 0) break;
      chars.push(String.fromCharCode(code));
    }
    return chars.join('');
  }
  const utf8Str = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
  return utf8Str
    .replace(/\\([0-7]{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8) & 0xff))
    .replace(/\\([()\\])/g, '$1');
}

function decodePdfHexLiteral(hexText: string): string {
  const clean = hexText.replace(/\s+/g, '');
  if (clean.length < 4 || clean.length % 2 !== 0) return '';
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const val = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(val)) return '';
    bytes[i] = val;
  }
  return decodePdfTextLiteral(bytes).trim();
}

function mergeFat32MangledNameWithCandidate(currentNameHint: string, extractedTitle: string, ext: string): string {
  const safeBase = sanitizeRecoveredFilenameBase(extractedTitle);
  if (!safeBase) return '';
  // Check if 0xE5 mangled short alias (_EPORT.PDF / _eport.pdf) matches prefix of extractedTitle; keep full extracted title
  const m = (currentNameHint || '').match(/^_([A-Za-z0-9~!#$%^&(){}'@`-]{2,7})(?:\.[A-Za-z0-9]+)?$/i);
  if (m) {
    const tail = m[1].toLowerCase();
    const firstWord = safeBase.split(/[\s_-]+/)[0] || '';
    if (firstWord.length === tail.length + 1 && firstWord.slice(1).toLowerCase() === tail) {
      return safeBase.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? safeBase : `${safeBase}.${ext}`;
    }
  }
  return safeBase.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? safeBase : `${safeBase}.${ext}`;
}

function extractPdfTitleFromSlice(slice: Uint8Array): { title: string; source: string } | null {
  if (slice.length < 16) return null;
  const latin = new TextDecoder('latin1').decode(slice);
  let searchPos = 0;
  while (searchPos < latin.length) {
    const idxTitle = latin.indexOf('/Title', searchPos);
    if (idxTitle < 0) break;
    const parenStart = latin.indexOf('(', idxTitle + 6);
    const hexStart = latin.indexOf('<', idxTitle + 6);
    const useParen = parenStart > idxTitle && parenStart - idxTitle < 24 && (hexStart < 0 || parenStart < hexStart);
    const useHex = !useParen && hexStart > idxTitle && hexStart - idxTitle < 24 && latin[hexStart + 1] !== '<';

    if (useParen) {
      let pEnd = parenStart + 1;
      while (pEnd < slice.length && pEnd - parenStart < 240) {
        if (slice[pEnd] === 0x29 && slice[pEnd - 1] !== 0x5c) break;
        pEnd++;
      }
      if (pEnd > parenStart + 1 && pEnd < slice.length) {
        const decoded = decodePdfTextLiteral(slice.subarray(parenStart + 1, pEnd)).trim();
        if (!isLowSignalTitleString(decoded)) {
          return { title: decoded, source: 'PDF 제목 메타데이터' };
        }
      }
    } else if (useHex) {
      const hexEnd = latin.indexOf('>', hexStart + 1);
      if (hexEnd > hexStart + 4 && hexEnd - hexStart < 480) {
        const decoded = decodePdfHexLiteral(latin.slice(hexStart + 1, hexEnd));
        if (!isLowSignalTitleString(decoded)) {
          return { title: decoded, source: 'PDF 제목 메타데이터' };
        }
      }
    }
    searchPos = idxTitle + 6;
  }

  const xmpTitleMatch = latin.match(/<dc:title>[\s\S]{0,180}?<rdf:li[^>]*>([^<]{2,120})<\/rdf:li>/i);
  if (xmpTitleMatch && !isLowSignalTitleString(xmpTitleMatch[1])) {
    return { title: xmpTitleMatch[1].trim(), source: 'PDF XMP 제목' };
  }
  return null;
}

function extractMp4NamFromBuffer(buf: Uint8Array, ext: string, currentNameHint: string): EmbeddedOriginalNameMatch | null {
  const lim = Math.min(buf.length, 512 * 1024);
  let start = 0;
  while (start + 20 <= lim) {
    const namIdx = findAsciiBytesIndex(buf, '\xa9nam', start, lim);
    if (namIdx < 0) break;
    const dataIdx = findAsciiBytesIndex(buf, 'data', namIdx + 4, Math.min(buf.length, namIdx + 64));
    if (dataIdx >= 4 && dataIdx + 14 <= buf.length) {
      const atomSz = (((buf[dataIdx - 4] << 24) | (buf[dataIdx - 3] << 16) | (buf[dataIdx - 2] << 8) | buf[dataIdx - 1]) >>> 0);
      if (atomSz >= 18 && atomSz <= 180 && dataIdx - 4 + atomSz <= buf.length) {
        const title = new TextDecoder('utf-8', { fatal: false })
          .decode(buf.subarray(dataIdx + 12, dataIdx - 4 + atomSz))
          .replace(/\0/g, '')
          .trim();
        if (!isLowSignalTitleString(title)) {
          const effExt = ext || 'mp4';
          const name = mergeFat32MangledNameWithCandidate(currentNameHint, title, effExt);
          if (name) return { fileName: name, extension: effExt, sourceLabel: 'MP4 메타데이터 제목' };
        }
      }
    }
    start = namIdx + 4;
  }
  return null;
}

function extractVorbisTitleFromBuffer(buf: Uint8Array, ext: string, currentNameHint: string): EmbeddedOriginalNameMatch | null {
  const lim = Math.min(buf.length, 128 * 1024);
  const txt = new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, lim));
  const m = txt.match(/\bTITLE=([^\x00-\x1f]{2,120})/i);
  if (m && !isLowSignalTitleString(m[1])) {
    const title = m[1].replace(/[^\S ]+/g, ' ').trim();
    if (!isLowSignalTitleString(title)) {
      const effExt = ext || 'flac';
      const name = mergeFat32MangledNameWithCandidate(currentNameHint, title, effExt);
      if (name) return { fileName: name, extension: effExt, sourceLabel: `${effExt.toUpperCase()} Vorbis TITLE` };
    }
  }
  return null;
}

function extractOle2SummaryTitle(buf: Uint8Array, ext: string, currentNameHint: string): EmbeddedOriginalNameMatch | null {
  const lim = Math.min(buf.length, 512 * 1024);
  // Look for OLE2 SummaryInformation FMTID {F29F85E0-4FF9-1068-AB91-08002B27B3D9} LE bytes:
  // E0 85 9F F2 F9 4F 68 10 AB 91 08 00 2B 27 B3 D9
  const fmtid = [0xe0, 0x85, 0x9f, 0xf2, 0xf9, 0x4f, 0x68, 0x10, 0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9];
  for (let i = 512; i + 64 <= lim; i += 4) {
    let hit = true;
    for (let j = 0; j < 16; j++) {
      if (buf[i + j] !== fmtid[j]) {
        hit = false;
        break;
      }
    }
    if (!hit) continue;
    // PropertySet starts 28 bytes before FMTID (or FMTID + 16 = section offset)
    const secOff = readU32LeUtil(buf, i + 16);
    const propSetBase = i - 28;
    const secStart = propSetBase + secOff;
    if (propSetBase < 512 || secStart + 8 > buf.length || secOff > 4096) continue;
    const numProps = Math.min(32, readU32LeUtil(buf, secStart + 4));
    for (let p = 0; p < numProps; p++) {
      const pidOff = secStart + 8 + p * 8;
      if (pidOff + 8 > buf.length) break;
      const pid = readU32LeUtil(buf, pidOff);
      const valRel = readU32LeUtil(buf, pidOff + 4);
      if (pid === 2 && valRel >= 8 && secStart + valRel + 12 <= buf.length) {
        const vBase = secStart + valRel;
        const vt = readU32LeUtil(buf, vBase);
        const count = readU32LeUtil(buf, vBase + 4);
        if (vt === 0x1e && count >= 2 && count <= 240 && vBase + 8 + count <= buf.length) {
          const title = new TextDecoder('euc-kr', { fatal: false })
            .decode(buf.subarray(vBase + 8, vBase + 8 + count))
            .replace(/\0/g, '')
            .trim();
          if (!isLowSignalTitleString(title)) {
            const effExt = ext || 'doc';
            const name = mergeFat32MangledNameWithCandidate(currentNameHint, title, effExt);
            if (name) return { fileName: name, extension: effExt, sourceLabel: 'OLE2 SummaryInformation 제목' };
          }
        } else if (vt === 0x1f && count >= 2 && count <= 120 && vBase + 8 + count * 2 <= buf.length) {
          const title = (utf16Decoder
            ? utf16Decoder.decode(buf.subarray(vBase + 8, vBase + 8 + count * 2))
            : ''
          )
            .replace(/\0/g, '')
            .trim();
          if (!isLowSignalTitleString(title)) {
            const effExt = ext || 'doc';
            const name = mergeFat32MangledNameWithCandidate(currentNameHint, title, effExt);
            if (name) return { fileName: name, extension: effExt, sourceLabel: 'OLE2 SummaryInformation 제목' };
          }
        }
      }
    }
  }
  return null;
}

function decodeMimeHeaderSubject(raw: string): string {
  return raw
    .replace(/\r?\n[ \t]+/g, ' ')
    .replace(/=\?utf-8\?b\?([A-Za-z0-9+/=]+)\?=/gi, (_, b64: string) => {
      try {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new TextDecoder('utf-8', { fatal: false }).decode(arr);
      } catch {
        return '';
      }
    })
    .trim();
}

export function extractEmbeddedOriginalFilenameFromBytes(
  bytes: Uint8Array,
  extHint = '',
  currentNameHint = '',
  tailBytes?: Uint8Array,
  totalSizeBytes?: number
): EmbeddedOriginalNameMatch | null {
  if (!bytes || bytes.length < 8) return null;
  const detectedExt = detectContainerExtensionFromMagic(bytes);
  const ext = (detectedExt || extHint || '').toLowerCase().replace(/^\./, '');

  // 1. GZIP RFC 1952 FNAME header (exact original archived filename)
  if (bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08 && bytes.length >= 14) {
    const flg = bytes[3];
    if ((flg & 0x08) !== 0) {
      let off = 10;
      if ((flg & 0x04) !== 0 && off + 2 <= bytes.length) {
        const xlen = bytes[off] | (bytes[off + 1] << 8);
        off += 2 + xlen;
      }
      if (off < bytes.length) {
        let end = off;
        while (end < bytes.length && end - off < 240 && bytes[end] !== 0) end++;
        if (end > off && end < bytes.length) {
          const fnameRaw = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(off, end)).trim();
          const cleanBase = sanitizeRecoveredFilenameBase(fnameRaw.split(/[\\/]/).pop() || '');
          if (cleanBase && cleanBase.length >= 2) {
            const gzName = cleanBase.toLowerCase().endsWith('.gz') ? cleanBase : `${cleanBase}.gz`;
            return { fileName: gzName, extension: 'gz', sourceLabel: 'GZIP FNAME 헤더' };
          }
        }
      }
    }
  }

  // 1b. TAR USTAR primary root entry name (ustar at offset 257)
  if (
    (ext === 'tar' ||
      (bytes.length >= 265 && bytes[257] === 0x75 && bytes[258] === 0x73 && bytes[259] === 0x74 && bytes[260] === 0x61 && bytes[261] === 0x72)) &&
    bytes.length >= 265
  ) {
    let end = 0;
    while (end < 100 && bytes[end] !== 0) end++;
    if (end > 0) {
      const rawEntry = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, end)).trim();
      const firstSeg = rawEntry.split('/').filter(s => s && s !== '.' && s !== '..')[0] || '';
      const stem = firstSeg.replace(/\.[a-z0-9]{1,8}$/i, '');
      const clean = sanitizeRecoveredFilenameBase(stem);
      if (clean && clean.length >= 2 && !isLowSignalTitleString(clean)) {
        return { fileName: `${clean}.tar`, extension: 'tar', sourceLabel: 'TAR USTAR 엔트리명' };
      }
    }
  }

  // 2. Windows PE Executable / DLL VS_VERSION_INFO OriginalFilename (UTF-16LE)
  if ((ext === 'exe' || ext === 'dll' || ext === 'sys' || (bytes[0] === 0x4d && bytes[1] === 0x5a)) && bytes.length >= 128) {
    const searchPeIn = (buf: Uint8Array): EmbeddedOriginalNameMatch | null => {
      const scanLim = Math.min(buf.length, 512 * 1024);
      const keyIdx = findUtf16LeBytesIndex(buf, 'OriginalFilename', 0, scanLim);
      if (keyIdx >= 0) {
        let valStart = keyIdx + 'OriginalFilename'.length * 2 + 2;
        while (valStart + 1 < scanLim && buf[valStart] === 0 && buf[valStart + 1] === 0) {
          valStart += 2;
        }
        if (valStart + 4 <= scanLim) {
          let valEnd = valStart;
          while (valEnd + 1 < scanLim && valEnd - valStart < 240) {
            if (buf[valEnd] === 0 && buf[valEnd + 1] === 0) break;
            valEnd += 2;
          }
          if (valEnd > valStart) {
            const rawOrig = utf16Decoder ? utf16Decoder.decode(buf.subarray(valStart, valEnd)).trim() : '';
            const cleanOrig = sanitizeRecoveredFilenameBase(rawOrig.split(/[\\/]/).pop() || '');
            if (cleanOrig && /\.[a-z0-9]{2,6}$/i.test(cleanOrig)) {
              const origExt = cleanOrig.split('.').pop()!.toLowerCase();
              return { fileName: cleanOrig, extension: origExt, sourceLabel: 'PE OriginalFilename' };
            }
          }
        }
      }
      return null;
    };
    const peHit = searchPeIn(bytes) || (tailBytes ? searchPeIn(tailBytes) : null);
    if (peHit) return peHit;
  }

  // 3. PDF /Title (...) or <FEFF...> or XMP <dc:title> across head & EOF trailer
  if (ext === 'pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    const headHit = extractPdfTitleFromSlice(bytes.subarray(0, Math.min(bytes.length, 256 * 1024)));
    const tailSlice = tailBytes && tailBytes.length > 0
      ? tailBytes
      : bytes.length > 256 * 1024
      ? bytes.subarray(Math.max(0, bytes.length - 128 * 1024))
      : null;
    const hit = headHit || (tailSlice ? extractPdfTitleFromSlice(tailSlice) : null);
    if (hit) {
      const name = mergeFat32MangledNameWithCandidate(currentNameHint, hit.title, 'pdf');
      if (name) return { fileName: name, extension: 'pdf', sourceLabel: hit.source };
    }
  }

  // 4. ZIP / OOXML / ODF (stored core.xml/meta.xml or Central Directory head/tail)
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const scanStoredTitle = (buf: Uint8Array): EmbeddedOriginalNameMatch | null => {
      const rawUtf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, Math.min(buf.length, 256 * 1024)));
      const coreMatch = rawUtf8.match(/<dc:title>([^<]{2,120})<\/dc:title>/i);
      if (coreMatch && !isLowSignalTitleString(coreMatch[1])) {
        const effExt = ext || 'docx';
        const name = mergeFat32MangledNameWithCandidate(currentNameHint, coreMatch[1], effExt);
        if (name) return { fileName: name, extension: effExt, sourceLabel: 'OOXML 문서 제목' };
      }
      return null;
    };
    const storedHit = scanStoredTitle(bytes) || (tailBytes ? scanStoredTitle(tailBytes) : null);
    if (storedHit) return storedHit;

    if (ext === 'zip' || ext === '') {
      const zipInfo = parseZipCentralDirectoryPreview(bytes, tailBytes, totalSizeBytes);
      if (zipInfo && zipInfo.entries.length > 0) {
        const nonMeta = zipInfo.entries.filter(
          e =>
            !e.name.startsWith('__MACOSX/') &&
            !e.name.startsWith('META-INF/') &&
            !e.name.startsWith('_rels/') &&
            e.name !== '[Content_Types].xml'
        );
        const roots = new Set(nonMeta.map(e => e.name.split('/').filter(Boolean)[0]).filter(Boolean));
        if (roots.size === 1) {
          const onlyRoot = Array.from(roots)[0];
          const stem = onlyRoot.replace(/\.[a-z0-9]{1,8}$/i, '');
          const clean = sanitizeRecoveredFilenameBase(stem);
          if (clean && clean.length >= 2 && !isLowSignalTitleString(clean)) {
            return {
              fileName: `${clean}.zip`,
              extension: 'zip',
              sourceLabel: 'ZIP 내부 루트 엔트리명'
            };
          }
        }
      }
    }
  }

  // 4b. OLE2 Compound Document (.doc / .xls / .ppt / .hwp) SummaryInformation Title
  if (
    bytes.length >= 512 &&
    bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1
  ) {
    const oleHit = extractOle2SummaryTitle(bytes, ext || 'doc', currentNameHint) ||
      (tailBytes ? extractOle2SummaryTitle(tailBytes, ext || 'doc', currentNameHint) : null);
    if (oleHit) return oleHit;
  }

  // 5. MP3 ID3v2 TOFN / TIT2, then ID3v1 tail 'TAG' fallback
  if (bytes.length >= 24 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const ver = bytes[3];
    const tagSize =
      ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    const lim = Math.min(bytes.length, 10 + tagSize, 128 * 1024);
    let pos = 10;
    let tofn = '';
    let tit2 = '';
    if (ver === 3 || ver === 4) {
      while (pos + 10 <= lim) {
        const fid = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
        if (!/^[A-Z0-9]{4}$/.test(fid)) break;
        const fsz =
          ver === 4
            ? ((bytes[pos + 4] & 0x7f) << 21) | ((bytes[pos + 5] & 0x7f) << 14) | ((bytes[pos + 6] & 0x7f) << 7) | (bytes[pos + 7] & 0x7f)
            : (((bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7]) >>> 0);
        if (fsz <= 1 || pos + 10 + fsz > lim) break;
        if (fid === 'TOFN' || fid === 'TIT2') {
          const enc = bytes[pos + 10];
          const pay = bytes.subarray(pos + 11, pos + 10 + fsz);
          let str = '';
          if (enc === 1 || enc === 2) {
            str = new TextDecoder(enc === 2 ? 'utf-16be' : 'utf-16le', { fatal: false }).decode(pay);
          } else if (enc === 3) {
            str = new TextDecoder('utf-8', { fatal: false }).decode(pay);
          } else {
            str = new TextDecoder('euc-kr', { fatal: false }).decode(pay);
          }
          str = str.replace(/\0/g, '').trim();
          if (fid === 'TOFN' && str) tofn = str;
          if (fid === 'TIT2' && str) tit2 = str;
        }
        pos += 10 + fsz;
      }
    }
    if (tofn) {
      const clean = sanitizeRecoveredFilenameBase(tofn);
      if (clean) {
        const fname = /\.[a-z0-9]{2,5}$/i.test(clean) ? clean : `${clean}.mp3`;
        return { fileName: fname, extension: 'mp3', sourceLabel: 'ID3v2 TOFN 원본명' };
      }
    }
    if (tit2 && !isLowSignalTitleString(tit2)) {
      const name = mergeFat32MangledNameWithCandidate(currentNameHint, tit2, 'mp3');
      if (name) return { fileName: name, extension: 'mp3', sourceLabel: 'ID3v2 TIT2 제목' };
    }
  }
  const id3v1Source = tailBytes && tailBytes.length >= 128 ? tailBytes : bytes;
  if (ext === 'mp3' && id3v1Source.length >= 128) {
    const tagOff = id3v1Source.length - 128;
    if (id3v1Source[tagOff] === 0x54 && id3v1Source[tagOff + 1] === 0x41 && id3v1Source[tagOff + 2] === 0x47) {
      const rawTitle = new TextDecoder('euc-kr', { fatal: false })
        .decode(id3v1Source.subarray(tagOff + 3, tagOff + 33))
        .replace(/\0/g, '')
        .trim();
      if (!isLowSignalTitleString(rawTitle)) {
        const name = mergeFat32MangledNameWithCandidate(currentNameHint, rawTitle, 'mp3');
        if (name) return { fileName: name, extension: 'mp3', sourceLabel: 'ID3v1 TAG 제목' };
      }
    }
  }

  // 5b. FLAC / OGG Vorbis TITLE comment
  if (ext === 'flac' || ext === 'ogg' || (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) || (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53)) {
    const vHit = extractVorbisTitleFromBuffer(bytes, ext || 'flac', currentNameHint);
    if (vHit) return vHit;
  }

  // 6. JPEG EXIF DocumentName (0x010D) / ImageDescription (0x010E) / XMP <dc:title>
  if ((ext === 'jpg' || ext === 'jpeg') && bytes.length >= 32 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    let xmpTitleFallback = '';
    while (pos + 4 <= bytes.length && pos < 128 * 1024) {
      if (bytes[pos] !== 0xff) break;
      const marker = bytes[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
        pos += 2;
        continue;
      }
      const segLen = (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (segLen < 2 || pos + 2 + segLen > bytes.length) break;
      if (marker === 0xe1 && segLen > 16) {
        const hdr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        if (hdr === 'Exif') {
          const tiffStart = pos + 10;
          const isLe = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
          const isBe = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
          if (isLe || isBe) {
            const r16 = (o: number) => (isLe ? bytes[o] | (bytes[o + 1] << 8) : (bytes[o] << 8) | bytes[o + 1]);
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
                if ((tag === 0x010d || tag === 0x010e) && type === 2 && cnt > 2 && cnt < 128) {
                  const valOff = cnt <= 4 ? tOff + 8 : tiffStart + r32(tOff + 8);
                  if (valOff >= tiffStart && valOff + cnt <= pos + 2 + segLen) {
                    const str = new TextDecoder('utf-8', { fatal: false })
                      .decode(bytes.subarray(valOff, valOff + cnt - 1))
                      .replace(/\0/g, '')
                      .trim();
                    if (!isLowSignalTitleString(str)) {
                      const name = mergeFat32MangledNameWithCandidate(currentNameHint, str, 'jpg');
                      if (name) {
                        return {
                          fileName: name,
                          extension: 'jpg',
                          sourceLabel: tag === 0x010d ? 'EXIF DocumentName' : 'EXIF ImageDescription'
                        };
                      }
                    }
                  }
                }
              }
            }
          }
        } else if (!xmpTitleFallback && findAsciiBytesIndex(bytes, 'http://ns.adobe.com/xap/1.0/', pos + 4, Math.min(pos + 64, bytes.length)) >= 0) {
          const xmpStr = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(pos + 4, pos + 2 + segLen));
          const xm = xmpStr.match(/<dc:title>[\s\S]{0,180}?<rdf:li[^>]*>([^<]{2,120})<\/rdf:li>/i);
          if (xm && !isLowSignalTitleString(xm[1])) xmpTitleFallback = xm[1].trim();
        }
      }
      pos += 2 + segLen;
    }
    if (xmpTitleFallback) {
      const name = mergeFat32MangledNameWithCandidate(currentNameHint, xmpTitleFallback, 'jpg');
      if (name) return { fileName: name, extension: 'jpg', sourceLabel: 'JPEG XMP 제목' };
    }
  }

  // 7. PNG tEXt / iTXt Title / DocumentName chunk
  if ((ext === 'png' || (bytes[0] === 0x89 && bytes[1] === 0x50)) && bytes.length >= 32) {
    let pos = 8;
    while (pos + 12 <= bytes.length && pos < 64 * 1024) {
      const len = (((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0);
      const kind = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      if (len > 1024 * 1024 || pos + 12 + len > bytes.length) break;
      if (kind === 'tEXt' && len > 4) {
        const pay = bytes.subarray(pos + 8, pos + 8 + len);
        const nul = pay.indexOf(0);
        if (nul > 0 && nul + 2 < pay.length) {
          const kw = new TextDecoder('latin1').decode(pay.subarray(0, nul)).trim();
          if (/^(Title|DocumentName|Source)$/i.test(kw)) {
            const val = new TextDecoder('utf-8', { fatal: false }).decode(pay.subarray(nul + 1)).trim();
            if (!isLowSignalTitleString(val)) {
              const name = mergeFat32MangledNameWithCandidate(currentNameHint, val, 'png');
              if (name) return { fileName: name, extension: 'png', sourceLabel: `PNG ${kw}` };
            }
          }
        }
      }
      if (kind === 'IDAT' || kind === 'IEND') break;
      pos += 12 + len;
    }
  }

  // 8. RIFF WAV/AVI/WEBP INAM or XMP title
  if (bytes.length >= 32 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    const inamIdx = findAsciiBytesIndex(bytes, 'INAM', 12, Math.min(bytes.length, 32768));
    if (inamIdx >= 0 && inamIdx + 10 <= bytes.length) {
      const sz = readU32LeUtil(bytes, inamIdx + 4);
      if (sz >= 2 && sz <= 128 && inamIdx + 8 + sz <= bytes.length) {
        const raw = new TextDecoder('utf-8', { fatal: false })
          .decode(bytes.subarray(inamIdx + 8, inamIdx + 8 + sz))
          .replace(/\0/g, '')
          .trim();
        if (!isLowSignalTitleString(raw)) {
          const effExt = ext || 'wav';
          const name = mergeFat32MangledNameWithCandidate(currentNameHint, raw, effExt);
          if (name) return { fileName: name, extension: effExt, sourceLabel: 'RIFF INAM 제목' };
        }
      }
    }
    if (ext === 'webp') {
      const webpStr = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 64 * 1024)));
      const xm = webpStr.match(/<dc:title>[\s\S]{0,180}?<rdf:li[^>]*>([^<]{2,120})<\/rdf:li>/i);
      if (xm && !isLowSignalTitleString(xm[1])) {
        const name = mergeFat32MangledNameWithCandidate(currentNameHint, xm[1], 'webp');
        if (name) return { fileName: name, extension: 'webp', sourceLabel: 'WEBP XMP 제목' };
      }
    }
  }

  // 9. MP4 QuickTime ©nam title atom across head or EOF moov tail
  if ((ext === 'mp4' || ext === 'mov') && bytes.length >= 32) {
    const mp4Hit = extractMp4NamFromBuffer(bytes, ext, currentNameHint) ||
      (tailBytes ? extractMp4NamFromBuffer(tailBytes, ext, currentNameHint) : null) ||
      (bytes.length > 512 * 1024
        ? extractMp4NamFromBuffer(bytes.subarray(Math.max(0, bytes.length - 512 * 1024)), ext, currentNameHint)
        : null);
    if (mp4Hit) return mp4Hit;
  }

  // 10. HTML <title>
  if (ext === 'html' || ext === 'htm' || findAsciiBytesIndex(bytes, '<html', 0, 512) >= 0) {
    const txt = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 16384)));
    const m = txt.match(/<title[^>]*>([^<]{2,120})<\/title>/i);
    if (m && !isLowSignalTitleString(m[1])) {
      const name = mergeFat32MangledNameWithCandidate(currentNameHint, m[1], ext || 'html');
      if (name) return { fileName: name, extension: ext || 'html', sourceLabel: 'HTML <title>' };
    }
  }

  // 11. RFC 822 Email (.eml) Subject header
  if (ext === 'eml') {
    const txt = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 8192)));
    const subjMatch = txt.match(/^Subject:\s*([^\r\n]+(?:\r?\n[ \t]+[^\r\n]+)*)/im);
    if (subjMatch) {
      const decodedSubj = decodeMimeHeaderSubject(subjMatch[1]);
      if (!isLowSignalTitleString(decodedSubj)) {
        const name = mergeFat32MangledNameWithCandidate(currentNameHint, decodedSubj, 'eml');
        if (name) return { fileName: name, extension: 'eml', sourceLabel: 'EML Subject 제목' };
      }
    }
  }

  return null;
}

async function inflateDeflateRawBytes(compressed: Uint8Array): Promise<Uint8Array | null> {
  if (compressed.length === 0 || compressed.length > 512 * 1024) return null;
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const { decompressStreamToleratingTrailing } = await import('../../workers/workerProtocol');
    return await decompressStreamToleratingTrailing(compressed, 'deflate-raw');
  } catch {
    return null;
  }
}

function findZipLocalEntryPayload(
  buf: Uint8Array,
  targetEntryLower: string,
  cdSizeHint?: number
): { method: number; payload: Uint8Array } | null {
  let search = 0;
  while (search + 30 <= buf.length) {
    const lfh = findAsciiBytesIndex(buf, 'PK\x03\x04', search, buf.length);
    if (lfh < 0 || lfh + 30 > buf.length) break;
    const method = buf[lfh + 8] | (buf[lfh + 9] << 8);
    let compSz = readU32LeUtil(buf, lfh + 18);
    const nameLen = buf[lfh + 26] | (buf[lfh + 27] << 8);
    const extraLen = buf[lfh + 28] | (buf[lfh + 29] << 8);
    if (nameLen > 0 && nameLen <= 512 && lfh + 30 + nameLen <= buf.length) {
      const entryName = new TextDecoder('utf-8', { fatal: false })
        .decode(buf.subarray(lfh + 30, lfh + 30 + nameLen))
        .toLowerCase();
      if (entryName === targetEntryLower) {
        const dataStart = lfh + 30 + nameLen + extraLen;
        if (compSz === 0 && cdSizeHint && cdSizeHint > 0) compSz = cdSizeHint;
        if (compSz === 0) {
          // Bound until next PK header
          const nextPk = findAsciiBytesIndex(buf, 'PK\x03\x04', dataStart, buf.length);
          const nextCd = findAsciiBytesIndex(buf, 'PK\x01\x02', dataStart, buf.length);
          const bound = [nextPk, nextCd].filter(x => x > dataStart).sort((a, b) => a - b)[0] ?? buf.length;
          compSz = bound - dataStart;
        }
        if (compSz > 0 && dataStart + compSz <= buf.length) {
          return { method, payload: buf.subarray(dataStart, dataStart + compSz) };
        }
      }
    }
    search = lfh + 4;
  }
  return null;
}

/**
 * Async container metadata resolver supporting Deflate-compressed OOXML (`docProps/core.xml`)
 * and ODF (`meta.xml`) properties plus synchronous header/tail extractors.
 */
export async function extractAsyncContainerOriginalFilename(
  headBytes: Uint8Array,
  extHint = '',
  currentNameHint = '',
  tailBytes?: Uint8Array,
  totalSizeBytes?: number
): Promise<EmbeddedOriginalNameMatch | null> {
  const syncMatch = extractEmbeddedOriginalFilenameFromBytes(
    headBytes,
    extHint,
    currentNameHint,
    tailBytes,
    totalSizeBytes
  );
  if (syncMatch) return syncMatch;

  if (
    headBytes &&
    headBytes.length >= 30 &&
    headBytes[0] === 0x50 &&
    headBytes[1] === 0x4b &&
    headBytes[2] === 0x03 &&
    headBytes[3] === 0x04
  ) {
    const detectedExt = detectContainerExtensionFromMagic(headBytes);
    const effExt = (detectedExt || extHint || '').toLowerCase().replace(/^\./, '');
    const zipInfo = parseZipCentralDirectoryPreview(headBytes, tailBytes, totalSizeBytes);
    const targetXml =
      effExt === 'odt' || effExt === 'ods' || effExt === 'odp'
        ? 'meta.xml'
        : 'docprops/core.xml';
    const cdHit = zipInfo?.entries.find(e => e.name.toLowerCase() === targetXml);

    const candidateBufs = tailBytes ? [headBytes, tailBytes] : [headBytes];
    for (const buf of candidateBufs) {
      const entry = findZipLocalEntryPayload(buf, targetXml, cdHit?.compressedSize);
      if (!entry) continue;
      const xmlBytes =
        entry.method === 0
          ? entry.payload
          : entry.method === 8
          ? await inflateDeflateRawBytes(entry.payload)
          : null;
      if (xmlBytes && xmlBytes.length > 0) {
        const xmlText = new TextDecoder('utf-8', { fatal: false }).decode(xmlBytes);
        const titleMatch = xmlText.match(/<dc:title[^>]*>([^<]{2,140})<\/dc:title>/i);
        if (titleMatch && !isLowSignalTitleString(titleMatch[1])) {
          const outExt = effExt || (targetXml === 'meta.xml' ? 'odt' : 'docx');
          const name = mergeFat32MangledNameWithCandidate(currentNameHint, titleMatch[1], outExt);
          if (name) {
            return {
              fileName: name,
              extension: outExt,
              sourceLabel: targetXml === 'meta.xml' ? 'ODF meta.xml 제목' : 'OOXML core.xml 제목'
            };
          }
        }
      }
    }
  }

  return null;
}

function classifyExtForEnrich(ext: string): RecoveredFileArtifact['category'] {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'cr2', 'nef', 'arw', 'dng'].includes(e)) return 'photos';
  if (['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'hwp', 'txt', 'xml', 'json', 'csv', 'rtf', 'doc', 'xls', 'ppt', 'html', 'htm', 'eml'].includes(e)) return 'docs';
  if (['mp4', 'mov', 'avi', 'mkv', 'mp3', 'wav', 'flac', 'ogg', 'webm'].includes(e)) return 'videos';
  if (['zip', '7z', 'rar', 'gz', 'tar'].includes(e)) return 'archives';
  if (['sys', 'dll', 'exe', 'elf', 'sqlite', 'db', 'ntfs', 'boot'].includes(e)) return 'system';
  return 'other';
}

function replaceBasenameInPath(origPath: string, newName: string): string {
  const normalized = (origPath || '').replace(/\//g, '\\');
  if (!normalized || !normalized.includes('\\')) return `\\${newName}`;
  const lastSlash = normalized.lastIndexOf('\\');
  const dir = normalized.slice(0, lastSlash);
  return dir ? `${dir}\\${newName}` : `\\${newName}`;
}

export async function enrichRecoveredArtifactOriginalNames(
  artifacts: RecoveredFileArtifact[],
  options: {
    knownHints?: KnownFilenameHint[];
    readHeaderBytes?: (artifact: RecoveredFileArtifact) => Promise<Uint8Array | null>;
    readTailBytes?: (artifact: RecoveredFileArtifact) => Promise<Uint8Array | null>;
    onLog?: (msg: string) => void;
    signal?: AbortSignal;
  } = {}
): Promise<RecoveredFileArtifact[]> {
  if (artifacts.length === 0) return artifacts;

  // Build quick lookup indices from filesystem/journal hints
  const byOffset = new Map<number, KnownFilenameHint>();
  const byStartLba = new Map<number, KnownFilenameHint>();
  const bySizeExt = new Map<string, KnownFilenameHint[]>();
  for (const h of options.knownHints || []) {
    if (!h.name || isSyntheticOrMangledName(h.name)) continue;
    if (h.offsetBytes && h.offsetBytes > 0 && !byOffset.has(h.offsetBytes)) {
      byOffset.set(h.offsetBytes, h);
    }
    if (h.startLba && h.startLba > 0 && !byStartLba.has(h.startLba)) {
      byStartLba.set(h.startLba, h);
    }
    if (h.sizeBytes && h.sizeBytes > 0) {
      const ext = h.name.includes('.') ? h.name.split('.').pop()!.toLowerCase() : '';
      const key = `${h.sizeBytes}:${ext}`;
      const list = bySizeExt.get(key) || [];
      list.push(h);
      bySizeExt.set(key, list);
    }
  }

  let upgradedCount = 0;
  let inspectedBinary = 0;
  const maxBinaryInspections = 600;
  const out: RecoveredFileArtifact[] = [];
  const usedFolderNames = new Set<string>();

  for (const raw of artifacts) {
    if (options.signal?.aborted) {
      out.push(raw);
      continue;
    }

    let item = raw;
    const isExisting = isExistingFolderFile(item);

    if (!isExisting && !item.recycleBinRecovered) {
      // 1. Offset / StartLBA / unique size+ext match against $I30 / $UsnJrnl / $LogFile / ext4 JBD2 / FS hints
      const offHit =
        (item.offsetBytes > 0 ? byOffset.get(item.offsetBytes) : undefined) ||
        (item.startLba > 0 ? byStartLba.get(item.startLba) : undefined);
      const extKey = (item.extension || (item.name.includes('.') ? item.name.split('.').pop()! : '')).toLowerCase();
      const sizeList =
        (isSyntheticOrMangledName(item.name) || item.extension === 'bin') &&
        item.sizeBytes > 0 &&
        extKey &&
        extKey !== 'bin'
          ? bySizeExt.get(`${item.sizeBytes}:${extKey}`)
          : undefined;
      const hint = offHit || (sizeList && sizeList.length === 1 ? sizeList[0] : undefined);

      if (hint && isBetterFilename(hint.name, item.name)) {
        const newExt = hint.name.includes('.') ? hint.name.split('.').pop()!.toLowerCase() : item.extension;
        const newPath = hint.parentPath
          ? `${hint.parentPath.replace(/\\+$/, '')}\\${hint.name}`
          : replaceBasenameInPath(item.path, hint.name);
        upgradedCount++;
        item = {
          ...item,
          name: hint.name,
          extension: newExt,
          category: classifyExtForEnrich(newExt),
          path: newPath,
          deletedTimestampIso: item.deletedTimestampIso || hint.deletedTimestampIso,
          originalNameFallback: item.originalNameFallback || item.name,
          originalNameSource: hint.sourceLabel,
          isOrphanPath: hint.parentPath ? false : item.isOrphanPath
        };
      }
    }

    // 2. Binary container header + trailer inspection for synthetic/mangled names or .bin/extensionless entries
    const stillNeedsBinaryInspect =
      !isExisting &&
      !item.recycleBinRecovered &&
      item.sizeBytes > 0 &&
      inspectedBinary < maxBinaryInspections &&
      (isSyntheticOrMangledName(item.name) || item.extension === 'bin' || !item.name.includes('.'));

    if (stillNeedsBinaryInspect) {
      inspectedBinary++;
      let headerBytes: Uint8Array | null = null;
      let tailBytes: Uint8Array | null = null;
      try {
        if (options.readHeaderBytes) {
          headerBytes = await options.readHeaderBytes(item);
          if (headerBytes && options.readTailBytes && item.sizeBytes > headerBytes.length) {
            tailBytes = await options.readTailBytes(item);
          }
        } else if (item.sizeBytes <= 8 * 1024 * 1024) {
          headerBytes = await item.extractPayload();
        }
      } catch {
        headerBytes = null;
        tailBytes = null;
      }

      if (headerBytes && headerBytes.length >= 8) {
        const magicExt = detectContainerExtensionFromMagic(headerBytes);
        const embedded = await extractAsyncContainerOriginalFilename(
          headerBytes,
          magicExt || item.extension,
          item.name,
          tailBytes || undefined,
          item.sizeBytes
        );

        if (embedded && isBetterFilename(embedded.fileName, item.name)) {
          const effExt = embedded.extension || magicExt || item.extension;
          upgradedCount++;
          item = {
            ...item,
            name: embedded.fileName,
            extension: effExt,
            category: classifyExtForEnrich(effExt),
            path: replaceBasenameInPath(item.path, embedded.fileName),
            originalNameFallback: item.originalNameFallback || item.name,
            originalNameSource: embedded.sourceLabel
          };
        } else if (magicExt && (item.extension === 'bin' || !item.name.includes('.'))) {
          const baseNoExt = item.name.replace(/\.bin$/i, '');
          const updatedName = `${baseNoExt}.${magicExt}`;
          upgradedCount++;
          item = {
            ...item,
            name: updatedName,
            extension: magicExt,
            category: classifyExtForEnrich(magicExt),
            path: replaceBasenameInPath(item.path, updatedName),
            originalNameFallback: item.originalNameFallback || item.name,
            originalNameSource: `시그니처 확장자(.${magicExt})`
          };
        }
      }
    }

    // Ensure two distinct artifacts with identical restored titles in the same folder don't collide silently
    if (item.originalNameSource && !isExisting) {
      const key = `${item.path.toLowerCase()}`;
      if (usedFolderNames.has(key)) {
        const dot = item.name.lastIndexOf('.');
        const stem = dot > 0 ? item.name.slice(0, dot) : item.name;
        const extPart = dot > 0 ? item.name.slice(dot) : '';
        let suffix = 2;
        while (usedFolderNames.has(`${replaceBasenameInPath(item.path, `${stem}_${suffix}${extPart}`).toLowerCase()}`)) {
          suffix++;
        }
        const dedupName = `${stem}_${suffix}${extPart}`;
        item = {
          ...item,
          name: dedupName,
          path: replaceBasenameInPath(item.path, dedupName)
        };
      }
    }
    usedFolderNames.add(item.path.toLowerCase());
    out.push(item);
  }

  if (upgradedCount > 0) {
    options.onLog?.(
      `[Original Name Resolver] Restored genuine original filename/format metadata for ${upgradedCount} artifact(s).`
    );
  }
  return out;
}

