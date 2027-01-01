/**
 * @file forensicAudit.ts
 * @brief Deep container structural validation (PNG CRC32, JPEG marker tree, ISO BMFF MP4, PDF, ZIP),
 *        JPEG Huffman/EOI & MP4 fast-start stco repair helpers, FIPS 180-4 SHA-256 deduplication,
 *        and Chain-of-Custody forensic audit manifest builders.
 * @license Apache-2.0
 */

import { computeCrc32Ieee } from './storedZip';
import { bytesToHex, sha256 } from './volumeCrypto/cryptoPrimitives';
import { readU16Be, readU32Be, readU64Le } from './binaryRead';

export interface ContainerStructureReport {
  format: string;
  valid: boolean;
  hasHeader: boolean;
  hasFooter: boolean;
  crcErrors: number;
  warnings: string[];
  details: {
    hasSof?: boolean;
    hasDht?: boolean;
    hasSos?: boolean;
    hasFtyp?: boolean;
    hasMoov?: boolean;
    hasMdat?: boolean;
    validBoxBytes?: number;
    chunkCount?: number;
  };
}

export function computeSha256Hex(bytes: Uint8Array): string {
  const digest = sha256(bytes);
  return bytesToHex(digest);
}

export async function computeSha256HexAsync(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const dig = await subtle.digest('SHA-256', copy);
      return bytesToHex(new Uint8Array(dig));
    } catch {
      // fallback to pure-TS SHA-256 below
    }
  }
  return computeSha256Hex(bytes);
}

export function validateContainerStructure(bytes: Uint8Array, ext: string): ContainerStructureReport {
  const e = ext.trim().toLowerCase().replace(/^\./, '');
  const warnings: string[] = [];

  if (e === 'png') {
    const hasHeader =
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
    if (!hasHeader) {
      return {
        format: 'png',
        valid: false,
        hasHeader: false,
        hasFooter: false,
        crcErrors: 0,
        warnings: ['Missing PNG 8-byte signature'],
        details: {}
      };
    }

    let pos = 8;
    let chunkCount = 0;
    let crcErrors = 0;
    let hasIhdr = false;
    let hasIend = false;

    while (pos + 12 <= bytes.length) {
      const len = readU32Be(bytes, pos);
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      if (pos + 12 + len > bytes.length) {
        warnings.push(`Truncated PNG chunk '${type}' at 0x${pos.toString(16)}`);
        break;
      }
      const crcCalc = computeCrc32Ieee(bytes.subarray(pos + 4, pos + 8 + len));
      const crcStored = readU32Be(bytes, pos + 8 + len);
      if (crcCalc !== crcStored) {
        crcErrors++;
        warnings.push(`CRC32 mismatch in PNG chunk '${type}'`);
      }
      if (chunkCount === 0 && type === 'IHDR') hasIhdr = true;
      chunkCount++;
      pos += 12 + len;
      if (type === 'IEND') {
        hasIend = true;
        break;
      }
    }

    if (!hasIhdr) warnings.push('First chunk is not IHDR');
    if (!hasIend) warnings.push('Missing IEND terminator chunk');

    return {
      format: 'png',
      valid: hasHeader && hasIhdr && hasIend && crcErrors === 0,
      hasHeader,
      hasFooter: hasIend,
      crcErrors,
      warnings,
      details: { chunkCount }
    };
  }

  if (e === 'jpg' || e === 'jpeg') {
    const hasHeader = bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
    if (!hasHeader) {
      return {
        format: 'jpg',
        valid: false,
        hasHeader: false,
        hasFooter: false,
        crcErrors: 0,
        warnings: ['Missing JPEG SOI (FF D8)'],
        details: {}
      };
    }

    let pos = 2;
    let hasSof = false;
    let hasDht = false;
    let hasSos = false;
    let hasFooter = false;

    while (pos + 2 <= bytes.length) {
      if (bytes[pos] !== 0xff) {
        if (hasSos) {
          pos++;
          continue;
        }
        warnings.push(`Unexpected JPEG stream byte at 0x${pos.toString(16)}`);
        break;
      }
      const marker = bytes[pos + 1];
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        pos += 2;
        continue;
      }
      if (marker === 0xd9) {
        hasFooter = true;
        break;
      }
      if (marker === 0xff) {
        pos++;
        continue;
      }
      if (pos + 4 > bytes.length) break;
      const segLen = readU16Be(bytes, pos + 2);
      if (segLen < 2 || pos + 2 + segLen > bytes.length) {
        warnings.push(`Truncated JPEG marker 0xFF${marker.toString(16).toUpperCase()}`);
        break;
      }
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
        hasSof = true;
      } else if (marker === 0xc4) {
        hasDht = true;
      } else if (marker === 0xda) {
        hasSos = true;
        pos += 2 + segLen;
        while (pos + 1 < bytes.length) {
          if (bytes[pos] === 0xff) {
            const nxt = bytes[pos + 1];
            if (nxt === 0x00 || (nxt >= 0xd0 && nxt <= 0xd7) || nxt === 0xff) {
              pos += nxt === 0xff ? 1 : 2;
              continue;
            }
            if (nxt === 0xd9) {
              hasFooter = true;
              break;
            }
          }
          pos++;
        }
        if (hasFooter) break;
        continue;
      }
      pos += 2 + segLen;
    }

    if (!hasSof) warnings.push('Missing JPEG Start of Frame (SOF0/SOF2)');
    if (!hasDht) warnings.push('Missing JPEG Huffman Table (DHT 0xFFC4)');
    if (!hasSos) warnings.push('Missing JPEG Start of Scan (SOS 0xFFDA)');
    if (!hasFooter) warnings.push('Missing JPEG EOI (0xFFD9)');

    return {
      format: 'jpg',
      valid: hasHeader && hasSof && hasSos && hasFooter,
      hasHeader,
      hasFooter,
      crcErrors: 0,
      warnings,
      details: { hasSof, hasDht, hasSos }
    };
  }

  if (e === 'mp4' || e === 'mov') {
    let pos = 0;
    let hasFtyp = false;
    let hasMoov = false;
    let hasMdat = false;
    let validBoxBytes = 0;

    while (pos + 8 <= bytes.length) {
      let boxSize = readU32Be(bytes, pos);
      const tag = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      if (!/^[a-zA-Z0-9 _]{4}$/.test(tag)) break;
      if (boxSize === 0) {
        boxSize = bytes.length - pos;
      } else if (boxSize === 1 && pos + 16 <= bytes.length) {
        boxSize = readU32Be(bytes, pos + 8) * 4294967296 + readU32Be(bytes, pos + 12);
      }
      if (boxSize < 8 || pos + boxSize > bytes.length) {
        warnings.push(`Truncated ISO BMFF box '${tag}' at 0x${pos.toString(16)}`);
        break;
      }
      if (tag === 'ftyp') hasFtyp = true;
      if (tag === 'moov') hasMoov = true;
      if (tag === 'mdat') hasMdat = true;
      pos += boxSize;
      validBoxBytes = pos;
    }

    if (!hasFtyp) warnings.push('Missing ftyp box');
    if (!hasMoov) warnings.push('Missing moov atom (unfinalized or fragmented stream)');
    if (!hasMdat) warnings.push('Missing mdat media payload');

    return {
      format: e,
      valid: hasFtyp && hasMoov && hasMdat && validBoxBytes === bytes.length,
      hasHeader: hasFtyp,
      hasFooter: hasMoov && validBoxBytes > 0,
      crcErrors: 0,
      warnings,
      details: { hasFtyp, hasMoov, hasMdat, validBoxBytes }
    };
  }

  if (e === 'pdf') {
    const asciiHead = new TextDecoder().decode(bytes.subarray(0, Math.min(1024, bytes.length)));
    const asciiTail = new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - 1024)));
    const hasHeader = asciiHead.startsWith('%PDF-');
    const hasFooter = asciiTail.includes('%%EOF');
    if (!hasHeader) warnings.push('Missing %PDF- header');
    if (!hasFooter) warnings.push('Missing %%EOF trailer');
    return {
      format: 'pdf',
      valid: hasHeader && hasFooter,
      hasHeader,
      hasFooter,
      crcErrors: 0,
      warnings,
      details: {}
    };
  }

  if (e === 'zip' || e === 'docx' || e === 'xlsx' || e === 'pptx') {
    const hasHeader = bytes.length >= 30 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    let hasFooter = false;
    for (let i = Math.max(0, bytes.length - 65558); i + 4 <= bytes.length; i++) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
        hasFooter = true;
        break;
      }
    }
    if (!hasHeader) warnings.push('Missing ZIP local file header');
    if (!hasFooter) warnings.push('Missing ZIP EOCD record');
    return {
      format: e,
      valid: hasHeader && hasFooter,
      hasHeader,
      hasFooter,
      crcErrors: 0,
      warnings,
      details: {}
    };
  }

  // Fallback check
  void readU64Le;
  return {
    format: e || 'bin',
    valid: bytes.length > 0,
    hasHeader: bytes.length > 0,
    hasFooter: false,
    crcErrors: 0,
    warnings,
    details: {}
  };
}

// ---------------------------------------------------------------------------
// ISO BMFF (MP4/MOV) Structural Repair & Fast-Start Relocation
// ---------------------------------------------------------------------------

function adjustMoovChunkOffsets(moovBox: Uint8Array, delta: number): Uint8Array {
  if (delta === 0) return moovBox;
  const out = moovBox.slice();
  // Walk nested container atoms for 'stco' (32-bit offsets) and 'co64' (64-bit offsets)
  for (let i = 4; i + 16 <= out.length; i++) {
    const tag = String.fromCharCode(out[i], out[i + 1], out[i + 2], out[i + 3]);
    const boxLen = readU32Be(out, i - 4);
    if (boxLen < 16 || i - 4 + boxLen > out.length) continue;

    if (tag === 'stco') {
      const entryCount = readU32Be(out, i + 8);
      const maxEntries = Math.min(entryCount, Math.floor((boxLen - 16) / 4));
      for (let k = 0; k < maxEntries; k++) {
        const p = i + 12 + k * 4;
        const nextVal = (readU32Be(out, p) + delta) >>> 0;
        out[p] = (nextVal >>> 24) & 0xff;
        out[p + 1] = (nextVal >>> 16) & 0xff;
        out[p + 2] = (nextVal >>> 8) & 0xff;
        out[p + 3] = nextVal & 0xff;
      }
    } else if (tag === 'co64') {
      const entryCount = readU32Be(out, i + 8);
      const maxEntries = Math.min(entryCount, Math.floor((boxLen - 16) / 8));
      for (let k = 0; k < maxEntries; k++) {
        const p = i + 12 + k * 8;
        const cur = BigInt(readU32Be(out, p)) * 4294967296n + BigInt(readU32Be(out, p + 4));
        const next = cur + BigInt(delta);
        const hi = Number((next >> 32n) & 0xffffffffn) >>> 0;
        const lo = Number(next & 0xffffffffn) >>> 0;
        out[p] = (hi >>> 24) & 0xff;
        out[p + 1] = (hi >>> 16) & 0xff;
        out[p + 2] = (hi >>> 8) & 0xff;
        out[p + 3] = hi & 0xff;
        out[p + 4] = (lo >>> 24) & 0xff;
        out[p + 5] = (lo >>> 16) & 0xff;
        out[p + 6] = (lo >>> 8) & 0xff;
        out[p + 7] = lo & 0xff;
      }
    }
  }
  return out;
}

export function repairFragmentedMp4(bytes: Uint8Array): {
  repaired: Uint8Array;
  trimmedTrailingBytes: number;
  movedMoovToFront: boolean;
  actions: string[];
} {
  const actions: string[] = [];
  const boxes: Array<{ tag: string; origStart: number; slice: Uint8Array }> = [];
  let pos = 0;

  while (pos + 8 <= bytes.length) {
    let size = readU32Be(bytes, pos);
    const tag = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    if (size === 0) {
      size = bytes.length - pos;
    } else if (size === 1 && pos + 16 <= bytes.length) {
      size = readU32Be(bytes, pos + 8) * 4294967296 + readU32Be(bytes, pos + 12);
    }
    if (!/^[a-zA-Z0-9 _]{4}$/.test(tag) || size < 8 || pos + size > bytes.length) {
      break;
    }
    boxes.push({ tag, origStart: pos, slice: bytes.subarray(pos, pos + size) });
    pos += size;
  }

  const trimmedTrailingBytes = Math.max(0, bytes.length - pos);
  if (trimmedTrailingBytes > 0) {
    actions.push(`Trimmed ${trimmedTrailingBytes} trailing partial/corrupt bytes after last valid BMFF box`);
  }

  const moovIdx = boxes.findIndex(b => b.tag === 'moov');
  const mdatIdx = boxes.findIndex(b => b.tag === 'mdat');
  let movedMoovToFront = false;

  if (moovIdx >= 0 && mdatIdx >= 0 && moovIdx > mdatIdx) {
    const ftypBoxes = boxes.filter(b => b.tag === 'ftyp');
    const otherBoxes = boxes.filter((b, idx) => b.tag !== 'ftyp' && idx !== moovIdx);
    const preMdatBytes =
      ftypBoxes.reduce((s, b) => s + b.slice.length, 0) +
      boxes[moovIdx].slice.length +
      otherBoxes
        .slice(0, otherBoxes.findIndex(b => b === boxes[mdatIdx]))
        .reduce((s, b) => s + b.slice.length, 0);
    const mdatDelta = preMdatBytes - boxes[mdatIdx].origStart;
    const moovBox = adjustMoovChunkOffsets(boxes[moovIdx].slice, mdatDelta);
    const ordered = [...ftypBoxes.map(b => b.slice), moovBox, ...otherBoxes.map(b => b.slice)];
    const totalLen = ordered.reduce((s, b) => s + b.length, 0);
    const out = new Uint8Array(totalLen);
    let w = 0;
    for (const part of ordered) {
      out.set(part, w);
      w += part.length;
    }
    movedMoovToFront = true;
    actions.push('Relocated moov box before mdat (fast-start) and shifted stco/co64 chunk offsets');
    return { repaired: out, trimmedTrailingBytes, movedMoovToFront, actions };
  }

  const out = new Uint8Array(pos);
  out.set(bytes.subarray(0, pos));
  return { repaired: out, trimmedTrailingBytes, movedMoovToFront, actions };
}

// ---------------------------------------------------------------------------
// JPEG Missing DHT / EOI Header Repair
// ---------------------------------------------------------------------------

// Minimal canonical baseline Huffman header (ISO/IEC 10918-1 Annex K.3 Luma DC table segment)
const CANONICAL_JPEG_DHT_SEGMENT = new Uint8Array([
  0xff, 0xc4, 0x00, 0x1f, 0x00,
  0x00, 0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b
]);

function extractDhtSegments(refJpeg: Uint8Array): Uint8Array[] {
  const segs: Uint8Array[] = [];
  if (refJpeg.length < 4 || refJpeg[0] !== 0xff || refJpeg[1] !== 0xd8) return segs;
  let pos = 2;
  while (pos + 4 <= refJpeg.length) {
    if (refJpeg[pos] !== 0xff) break;
    const marker = refJpeg[pos + 1];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      pos += 2;
      continue;
    }
    const len = readU16Be(refJpeg, pos + 2);
    if (len < 2 || pos + 2 + len > refJpeg.length) break;
    if (marker === 0xc4) {
      segs.push(refJpeg.subarray(pos, pos + 2 + len));
    }
    pos += 2 + len;
  }
  return segs;
}

export function repairCorruptJpegHeader(
  bytes: Uint8Array,
  referenceHealthyJpeg?: Uint8Array
): {
  repaired: Uint8Array;
  injectedDht: boolean;
  appendedEoi: boolean;
  actions: string[];
} {
  const actions: string[] = [];
  const check = validateContainerStructure(bytes, 'jpg');
  if (bytes.length < 4 || !check.hasHeader) {
    return { repaired: bytes.slice(), injectedDht: false, appendedEoi: false, actions: ['Missing SOI; cannot repair'] };
  }

  let sosPos = -1;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) break;
    const marker = bytes[pos + 1];
    if (marker === 0xda) {
      sosPos = pos;
      break;
    }
    if (marker === 0xd9) break;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      pos += 2;
      continue;
    }
    const len = readU16Be(bytes, pos + 2);
    if (len < 2 || pos + 2 + len > bytes.length) break;
    pos += 2 + len;
  }

  let working = bytes.slice();
  let injectedDht = false;
  if (!check.details.hasDht && sosPos > 0) {
    const refSegs = referenceHealthyJpeg ? extractDhtSegments(referenceHealthyJpeg) : [];
    const dhtBytes = refSegs.length > 0
      ? refSegs.reduce((acc, s) => {
          const merged = new Uint8Array(acc.length + s.length);
          merged.set(acc, 0);
          merged.set(s, acc.length);
          return merged;
        }, new Uint8Array(0))
      : CANONICAL_JPEG_DHT_SEGMENT;

    const merged = new Uint8Array(working.length + dhtBytes.length);
    merged.set(working.subarray(0, sosPos), 0);
    merged.set(dhtBytes, sosPos);
    merged.set(working.subarray(sosPos), sosPos + dhtBytes.length);
    working = merged;
    injectedDht = true;
    actions.push(refSegs.length > 0 ? 'Transplanted DHT Huffman tables from reference JPEG' : 'Injected canonical baseline JPEG DHT table before SOS');
  }

  let appendedEoi = false;
  if (!check.hasFooter) {
    const withEoi = new Uint8Array(working.length + 2);
    withEoi.set(working, 0);
    withEoi[working.length] = 0xff;
    withEoi[working.length + 1] = 0xd9;
    working = withEoi;
    appendedEoi = true;
    actions.push('Appended missing EOI (0xFFD9)');
  }

  return { repaired: working, injectedDht, appendedEoi, actions };
}

// ---------------------------------------------------------------------------
// SHA-256 Deduplication & Chain-of-Custody Forensic Audit Manifest
// ---------------------------------------------------------------------------

export interface HashableArtifactInput {
  id: string;
  name: string;
  path: string;
  extension: string;
  sizeBytes: number;
  startLba: number;
  status: string;
  payloadBytes: Uint8Array;
}

export interface DeduplicatedArtifactRecord {
  id: string;
  name: string;
  path: string;
  extension: string;
  sizeBytes: number;
  startLba: number;
  status: string;
  sha256Hex: string;
  structureValid: boolean;
  validationWarnings: string[];
  duplicateIdsCollapsed: string[];
}

export function deduplicateArtifactsBySha256(
  items: HashableArtifactInput[]
): {
  unique: DeduplicatedArtifactRecord[];
  duplicateCount: number;
} {
  const byHash = new Map<string, DeduplicatedArtifactRecord>();
  let duplicateCount = 0;

  for (const item of items) {
    const hash = computeSha256Hex(item.payloadBytes);
    const existing = byHash.get(hash);
    if (existing) {
      existing.duplicateIdsCollapsed.push(item.id);
      duplicateCount++;
      continue;
    }
    const validation = validateContainerStructure(item.payloadBytes, item.extension);
    byHash.set(hash, {
      id: item.id,
      name: item.name,
      path: item.path,
      extension: item.extension,
      sizeBytes: item.sizeBytes,
      startLba: item.startLba,
      status: item.status,
      sha256Hex: hash,
      structureValid: validation.valid,
      validationWarnings: validation.warnings,
      duplicateIdsCollapsed: []
    });
  }

  return { unique: Array.from(byHash.values()), duplicateCount };
}

export interface ForensicAuditMetadata {
  caseId?: string;
  sourceDeviceName: string;
  appVersion: string;
  generatedAtIso?: string;
}

export function buildForensicAuditManifestJson(
  records: DeduplicatedArtifactRecord[],
  meta: ForensicAuditMetadata
): string {
  return JSON.stringify(
    {
      schema: 'disksentinel-chain-of-custody-v1',
      appVersion: meta.appVersion,
      caseId: meta.caseId || `CASE-${Date.now()}`,
      generatedAt: meta.generatedAtIso || new Date().toISOString(),
      sourceDevice: meta.sourceDeviceName,
      totalUniqueArtifacts: records.length,
      artifacts: records
    },
    null,
    2
  );
}

function escapeManifestCsvCell(raw: string | number): string {
  const str = String(raw ?? '');
  const trimmed = str.trimStart();
  const safe =
    /^[=+@\t\r]/.test(trimmed) || (trimmed.startsWith('-') && !/^-\d+(\.\d+)?$/.test(trimmed))
      ? `'${str}`
      : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildForensicAuditManifestCsv(
  records: DeduplicatedArtifactRecord[],
  meta: ForensicAuditMetadata
): string {
  const header = [
    'SourceDevice',
    'AppVersion',
    'ArtifactId',
    'FileName',
    'Path',
    'Extension',
    'SizeBytes',
    'StartLba',
    'SHA256',
    'StructureValid',
    'DuplicatesCollapsed',
    'Warnings'
  ].join(',');

  const lines = records.map(r =>
    [
      meta.sourceDeviceName,
      meta.appVersion,
      r.id,
      r.name,
      r.path,
      r.extension,
      r.sizeBytes,
      r.startLba,
      r.sha256Hex,
      r.structureValid ? 'PASS' : 'WARN',
      r.duplicateIdsCollapsed.length,
      r.validationWarnings.join('; ')
    ]
      .map(escapeManifestCsvCell)
      .join(',')
  );

  return '\uFEFF' + [header, ...lines].join('\r\n');
}
