/**
 * @file ntfsMftBinary.ts
 * @brief Low-level NTFS $MFT / $I30 INDX binary record parsers, USA fixup verification,
 *        and signed variable-length Data Run decoders.
 * @license Apache-2.0
 */

import {
  decodeUtf16LeSegment,
  readSignedVarIntLe,
  readU16Le,
  readU32Le,
  readU64Le,
  readUnsignedVarIntLe
} from "./recoveryMediaIo";

export function applyNtfsUsaFixup(recordBytes: Uint8Array): boolean {
  if (recordBytes.length < 512) return false;
  if (
    recordBytes[0] !== 0x46 ||
    recordBytes[1] !== 0x49 ||
    recordBytes[2] !== 0x4c ||
    recordBytes[3] !== 0x45
  ) {
    return false;
  }
  const usaOffset = readU16Le(recordBytes, 4);
  const usaCount = readU16Le(recordBytes, 6);
  if (usaOffset < 42 || usaCount < 2 || usaOffset + usaCount * 2 > recordBytes.length) {
    return false;
  }
  const usnLo = recordBytes[usaOffset];
  const usnHi = recordBytes[usaOffset + 1];
  for (let sec = 1; sec < usaCount; sec++) {
    const sectorEnd = sec * 512 - 2;
    if (sectorEnd + 1 >= recordBytes.length) break;
    if (recordBytes[sectorEnd] === usnLo && recordBytes[sectorEnd + 1] === usnHi) {
      recordBytes[sectorEnd] = recordBytes[usaOffset + sec * 2];
      recordBytes[sectorEnd + 1] = recordBytes[usaOffset + sec * 2 + 1];
    }
  }
  return true;
}

export function decodeNtfsDataRuns(
  attrBytes: Uint8Array,
  runListStart: number,
  maxEnd: number
): { lcnStart: number; clusterCount: number; vcnStart: number }[] {
  const runs: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let pos = runListStart;
  let prevLcn = 0;
  let curVcn = 0;
  while (pos < maxEnd && pos < attrBytes.length) {
    const header = attrBytes[pos++];
    if (header === 0) break;
    const lenSize = header & 0x0f;
    const offSize = (header >> 4) & 0x0f;
    if (lenSize === 0 || pos + lenSize + offSize > maxEnd || pos + lenSize + offSize > attrBytes.length) break;
    const clusterCount = readUnsignedVarIntLe(attrBytes, pos, lenSize);
    pos += lenSize;
    const lcnDelta = offSize > 0 ? readSignedVarIntLe(attrBytes, pos, offSize) : 0;
    pos += offSize;
    if (offSize > 0 && clusterCount > 0) {
      const lcnStart = prevLcn + lcnDelta;
      prevLcn = lcnStart;
      if (lcnStart >= 0) runs.push({ lcnStart, clusterCount, vcnStart: curVcn });
    }
    curVcn += clusterCount;
  }
  return runs;
}

export function filetimeToIso(ft: number): string | undefined {
  if (!Number.isFinite(ft) || ft < 116444736000000000) return undefined;
  const unixMs = Math.floor((ft - 116444736000000000) / 10000);
  if (unixMs <= 0 || unixMs > 4102444800000) return undefined;
  try {
    return new Date(unixMs).toISOString();
  } catch {
    return undefined;
  }
}

export interface NtfsI30IndexEntry {
  mftRef: number;
  parentRef: number;
  fileSizeBytes: number;
  deletedTimestampIso?: string;
  fileName: string;
  isSlack: boolean;
}

export function applyNtfsIndxUsaFixup(indxBytes: Uint8Array): boolean {
  if (
    indxBytes.length < 512 ||
    indxBytes[0] !== 0x49 ||
    indxBytes[1] !== 0x4e ||
    indxBytes[2] !== 0x44 ||
    indxBytes[3] !== 0x58
  ) {
    return false;
  }
  const usaOffset = readU16Le(indxBytes, 4);
  const usaCount = readU16Le(indxBytes, 6);
  if (usaOffset < 24 || usaCount < 2 || usaOffset + usaCount * 2 > indxBytes.length) {
    return false;
  }
  const usnLo = indxBytes[usaOffset];
  const usnHi = indxBytes[usaOffset + 1];
  for (let sec = 1; sec < usaCount; sec++) {
    const sectorEnd = sec * 512 - 2;
    if (sectorEnd + 1 >= indxBytes.length) break;
    if (indxBytes[sectorEnd] === usnLo && indxBytes[sectorEnd + 1] === usnHi) {
      indxBytes[sectorEnd] = indxBytes[usaOffset + sec * 2];
      indxBytes[sectorEnd + 1] = indxBytes[usaOffset + sec * 2 + 1];
    }
  }
  return true;
}

export function parseNtfsI30IndexNode(
  buf: Uint8Array,
  nodeHeaderOff: number,
  maxLen: number,
  scanSlack: boolean
): NtfsI30IndexEntry[] {
  const out: NtfsI30IndexEntry[] = [];
  if (nodeHeaderOff + 16 > maxLen) return out;
  const firstRel = readU32Le(buf, nodeHeaderOff);
  const endRel = readU32Le(buf, nodeHeaderOff + 4);
  const allocRel = readU32Le(buf, nodeHeaderOff + 8);
  let cur = nodeHeaderOff + firstRel;
  const usedEnd = Math.min(maxLen, nodeHeaderOff + Math.max(firstRel, endRel));
  const allocEnd = Math.min(maxLen, nodeHeaderOff + Math.max(endRel, allocRel));

  const tryDecode = (off: number, lim: number, isSlack: boolean): { ok: boolean; step: number } => {
    if (off + 16 > lim) return { ok: false, step: 0 };
    const mftRef = readU32Le(buf, off);
    const eLen = readU16Le(buf, off + 8);
    const fnLen = readU16Le(buf, off + 10);
    const eFlags = readU32Le(buf, off + 12);
    if (eLen < 16 || eLen > 600 || eLen % 8 !== 0 || off + eLen > lim) return { ok: false, step: 0 };
    if ((eFlags & 0x02) !== 0) return { ok: true, step: eLen };
    if (mftRef < 24 || fnLen < 66 || 16 + fnLen > eLen) return { ok: true, step: eLen };
    const fnOff = off + 16;
    const pRec = readU32Le(buf, fnOff);
    const realSz = readU64Le(buf, fnOff + 48);
    const nameLen = buf[fnOff + 64];
    if (nameLen === 0 || 66 + nameLen * 2 > fnLen) return { ok: true, step: eLen };
    const nm = decodeUtf16LeSegment(buf, fnOff + 66, nameLen, fnOff + fnLen);
    if (nm && nm !== '.' && nm !== '..' && !nm.startsWith('$') && realSz > 0) {
      const tsIso = filetimeToIso(readU64Le(buf, fnOff + 24));
      out.push({
        mftRef,
        parentRef: pRec,
        fileSizeBytes: realSz,
        deletedTimestampIso: tsIso,
        fileName: nm,
        isSlack
      });
    }
    return { ok: true, step: eLen };
  };

  while (cur + 16 <= usedEnd) {
    const res = tryDecode(cur, usedEnd, false);
    if (!res.ok) break;
    const eFlags = readU32Le(buf, cur + 12);
    cur += res.step;
    if ((eFlags & 0x02) !== 0) break;
  }

  if (scanSlack && allocEnd > cur + 84) {
    let sOff = (cur + 7) & ~7;
    while (sOff + 84 <= allocEnd) {
      const mftRef = readU32Le(buf, sOff);
      const eLen = readU16Le(buf, sOff + 8);
      const fnLen = readU16Le(buf, sOff + 10);
      if (mftRef >= 24 && mftRef < 0x1000000 && eLen >= 84 && eLen <= 600 && eLen % 8 === 0 && fnLen >= 66 && 16 + fnLen <= eLen && sOff + eLen <= allocEnd) {
        const res = tryDecode(sOff, allocEnd, true);
        if (res.ok && res.step >= 84) {
          sOff += res.step;
          continue;
        }
      }
      sOff += 8;
    }
  }
  return out;
}

export interface DetailedNtfsMftRecord {
  recordNumber: number;
  inUse: boolean;
  isDirectory: boolean;
  fileName: string;
  parentRecordNumber: number;
  namespace: number;
  isResidentData: boolean;
  residentPayload?: Uint8Array;
  fileSizeBytes: number;
  modifiedTimestampIso?: string;
  dataRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[];
  usnJRuns?: { lcnStart: number; clusterCount: number; vcnStart: number }[];
  i30RootEntries?: NtfsI30IndexEntry[];
  i30AllocRuns?: { lcnStart: number; clusterCount: number; vcnStart: number }[];
}

export function parseDetailedNtfsRecord(rawRecord: Uint8Array, recordIndex: number): DetailedNtfsMftRecord | null {
  if (
    rawRecord.length < 512 ||
    rawRecord[0] !== 0x46 ||
    rawRecord[1] !== 0x49 ||
    rawRecord[2] !== 0x4c ||
    rawRecord[3] !== 0x45
  ) {
    return null;
  }
  const buf = rawRecord.slice();
  if (!applyNtfsUsaFixup(buf)) return null;

  const flags = readU16Le(buf, 22);
  const inUse = (flags & 0x01) !== 0;
  const isDirectory = (flags & 0x02) !== 0;
  const firstAttrOff = readU16Le(buf, 20);
  const bytesUsed = Math.min(buf.length, readU32Le(buf, 24) || buf.length);
  const selfRecNum = readU32Le(buf, 44) || recordIndex;

  let bestFileName = '';
  let bestNamespace = -1;
  let parentRecordNumber = 5;
  let fileSizeBytes = 0;
  let modifiedTimestampIso: string | undefined;
  let isResidentData = false;
  let residentPayload: Uint8Array | undefined;
  let dataRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] = [];
  let usnJRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] | undefined;
  let i30RootEntries: NtfsI30IndexEntry[] | undefined;
  let i30AllocRuns: { lcnStart: number; clusterCount: number; vcnStart: number }[] | undefined;

  let off = firstAttrOff;
  while (off + 16 <= bytesUsed) {
    const attrType = readU32Le(buf, off);
    if (attrType === 0xffffffff || attrType === 0) break;
    const attrLen = readU32Le(buf, off + 4);
    if (attrLen < 16 || off + attrLen > bytesUsed) break;
    const nonResident = buf[off + 8] !== 0;

    if (attrType === 0x10 && !nonResident) {
      const contentLen = readU32Le(buf, off + 16);
      const contentOff = off + readU16Le(buf, off + 20);
      if (contentLen >= 32 && contentOff + 32 <= off + attrLen) {
        const modFt = readU64Le(buf, contentOff + 8);
        const mftChgFt = readU64Le(buf, contentOff + 16);
        modifiedTimestampIso = filetimeToIso(mftChgFt > 0 ? mftChgFt : modFt);
      }
    }

    if (attrType === 0x30 && !nonResident) {
      const contentLen = readU32Le(buf, off + 16);
      const contentOff = off + readU16Le(buf, off + 20);
      if (contentLen >= 66 && contentOff + 66 <= off + attrLen) {
        const parentRefLo = readU32Le(buf, contentOff);
        const parentRefHi = readU16Le(buf, contentOff + 4);
        const pRec = parentRefHi * 4294967296 + parentRefLo;
        const realSize = readU64Le(buf, contentOff + 48);
        const nameLen = buf[contentOff + 64];
        const ns = buf[contentOff + 65];
        const decodedName = decodeUtf16LeSegment(buf, contentOff + 66, nameLen, off + attrLen);
        const rank = (n: number) => (n === 1 || n === 3 ? 3 : n === 0 ? 2 : 1);
        if (decodedName && rank(ns) >= rank(bestNamespace)) {
          bestFileName = decodedName;
          bestNamespace = ns;
          parentRecordNumber = pRec;
          if (fileSizeBytes === 0 && realSize > 0) fileSizeBytes = realSize;
          if (!modifiedTimestampIso) {
            const fnMftFt = readU64Le(buf, contentOff + 24);
            modifiedTimestampIso = filetimeToIso(fnMftFt);
          }
        }
      }
    }

    if (attrType === 0x80) {
      const attrNameLen = buf[off + 9];
      if (attrNameLen === 0) {
        if (!nonResident) {
          isResidentData = true;
          const resSize = readU32Le(buf, off + 16);
          const resOff = off + readU16Le(buf, off + 20);
          if (resSize > 0 && resOff + resSize <= off + attrLen) {
            fileSizeBytes = resSize;
            residentPayload = buf.slice(resOff, resOff + resSize);
          }
        } else if (attrLen >= 64) {
          const realSize = readU64Le(buf, off + 48);
          if (realSize > 0) fileSizeBytes = realSize;
          const runListRel = readU16Le(buf, off + 32);
          if (runListRel >= 64 && off + runListRel < off + attrLen) {
            dataRuns = dataRuns.concat(decodeNtfsDataRuns(buf, off + runListRel, off + attrLen));
          }
        }
      } else if (attrNameLen === 2 && nonResident && attrLen >= 64) {
        const attrNameOff = readU16Le(buf, off + 10);
        const streamName = decodeUtf16LeSegment(buf, off + attrNameOff, attrNameLen, off + attrLen);
        if (streamName === '$J') {
          const runListRel = readU16Le(buf, off + 32);
          if (runListRel >= 64 && off + runListRel < off + attrLen) {
            usnJRuns = (usnJRuns || []).concat(decodeNtfsDataRuns(buf, off + runListRel, off + attrLen));
          }
        }
      }
    }

    if (attrType === 0x90 && !nonResident) {
      const attrNameLen = buf[off + 9];
      const attrNameOff = readU16Le(buf, off + 10);
      const streamName = attrNameLen === 4 ? decodeUtf16LeSegment(buf, off + attrNameOff, attrNameLen, off + attrLen) : '';
      if (streamName === '$I30' || attrNameLen === 0) {
        const contentLen = readU32Le(buf, off + 16);
        const contentOff = off + readU16Le(buf, off + 20);
        if (contentLen >= 32 && contentOff + 32 <= off + attrLen && readU32Le(buf, contentOff) === 0x30) {
          const parsedRoot = parseNtfsI30IndexNode(buf, contentOff + 16, off + attrLen, true);
          if (parsedRoot.length > 0) {
            i30RootEntries = (i30RootEntries || []).concat(parsedRoot);
          }
        }
      }
    }

    if (attrType === 0xa0 && nonResident && attrLen >= 64) {
      const attrNameLen = buf[off + 9];
      const attrNameOff = readU16Le(buf, off + 10);
      const streamName = attrNameLen === 4 ? decodeUtf16LeSegment(buf, off + attrNameOff, attrNameLen, off + attrLen) : '';
      if (streamName === '$I30' || attrNameLen === 0) {
        const runListRel = readU16Le(buf, off + 32);
        if (runListRel >= 64 && off + runListRel < off + attrLen) {
          i30AllocRuns = (i30AllocRuns || []).concat(decodeNtfsDataRuns(buf, off + runListRel, off + attrLen));
        }
      }
    }

    off += attrLen;
  }

  return {
    recordNumber: selfRecNum,
    inUse,
    isDirectory,
    fileName: bestFileName,
    parentRecordNumber,
    namespace: bestNamespace,
    isResidentData,
    residentPayload,
    fileSizeBytes,
    modifiedTimestampIso,
    dataRuns,
    usnJRuns,
    i30RootEntries,
    i30AllocRuns
  };
}
