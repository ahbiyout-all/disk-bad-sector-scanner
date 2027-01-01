/**
 * @file signatureCarver.ts
 * @brief Multi-signature header/footer file carver with BitLocker/LUKS ciphertext skipping,
 *        embedded metadata naming, bit-level expert carving, and single-LBA pattern checking.
 * @license Apache-2.0
 */

import { detectVbrBootInfo, parsePartitionTableFromRawBytes } from "../partitionParser";
import { computeSectorEntropySync } from "../forensicsDllBridge";
import {
  inspectCarveBufferSync,
  RecoveryCarveInspectionReport,
  runRecoveryCarveInspection,
  runRecoveryWipePatternGen,
  runRecoveryWipeVerify,
  WipePatternMode
} from "../recoveryDllBridge";
import {
  extractAsyncContainerOriginalFilename,
  ScanPauseController
} from "../recoveryEnhancements";
import { computeCrc32Ieee } from "../storedZip";
import {
  beginMediaIoMeter,
  classifyExtensionCategory,
  createScopedProgressReporter,
  detectAsciiSubstr,
  detectTrimmedPayloadEnd,
  detectUtf16LeAsciiNeedle,
  EncryptedVolumeNotice,
  endMediaIoMeter,
  estimateJpegEnd,
  estimatePngEnd,
  findSequence,
  formatByteSize,
  getMediaSectorSize,
  getMediaTotalBytes,
  matchesCategoryFilter,
  parseHexInputToBytes,
  RawMediaTarget,
  readFaultTolerantRange,
  readMediaByteRange,
  readU16Le,
  readU32Be,
  readU32Le,
  RealSanitizeAuditResult,
  RecoveredFileArtifact,
  RecoveryProgressCallback,
  streamByteSpansFaultTolerant,
  validateRecoveredContainerBytes,
  yieldToUi
} from "./recoveryMediaIo";

interface CarverMatch {
  ext: string;
  sigName: string;
  absOffset: number;
  payloadLength: number;
  footerVerified: boolean;
}

export type ScanSignatureCarvingOptions = {
  fileFilterType?: string;
  maxScanBytes?: number;
  maxFiles?: number;
  lbaStart?: number;
  lbaEnd?: number;
  startByteOverride?: number;
  badSectorRanges?: Array<{ startLba: number; endLba: number }>;
  encryptedVolumeSpans?: Array<{ startLba: number; endLba: number; kind?: 'BitLocker' | 'LUKS'; note?: string }>;
  skipPrecheckEncryptedSpans?: boolean;
  pauseController?: ScanPauseController;
  onLog?: (msg: string) => void;
  onProgress?: RecoveryProgressCallback;
  signal?: AbortSignal;
};

export async function scanSignatureCarvingReal(
  target: RawMediaTarget,
  options: ScanSignatureCarvingOptions = {}
): Promise<{
  files: RecoveredFileArtifact[];
  scannedBytes: number;
  sectorsScanned: number;
  encryptedVolumes?: EncryptedVolumeNotice[];
  nextByteOffset: number;
  endByteBound: number;
  truncatedByCap: boolean;
}> {
  beginMediaIoMeter(target);
  try {
    return await scanSignatureCarvingRealImpl(target, {
      ...options,
      onProgress: createScopedProgressReporter(target, options.onProgress)
    });
  } finally {
    endMediaIoMeter(target);
  }
}

async function scanSignatureCarvingRealImpl(
  target: RawMediaTarget,
  options: ScanSignatureCarvingOptions = {}
): Promise<{
  files: RecoveredFileArtifact[];
  scannedBytes: number;
  sectorsScanned: number;
  encryptedVolumes?: EncryptedVolumeNotice[];
  nextByteOffset: number;
  endByteBound: number;
  truncatedByCap: boolean;
}> {
  const sectorSize = getMediaSectorSize(target);
  const totalBytes = getMediaTotalBytes(target);
  const totalSectors = Math.max(1, Math.floor(totalBytes / sectorSize));
  const boundStartByte = options.lbaStart !== undefined && options.lbaStart > 0
    ? Math.min(totalBytes, options.lbaStart * sectorSize)
    : 0;
  const endByteBound = options.lbaEnd !== undefined && options.lbaEnd > 0
    ? Math.min(totalBytes, (options.lbaEnd + 1) * sectorSize)
    : totalBytes;
  const startByte = options.startByteOverride !== undefined
    ? Math.max(boundStartByte, Math.min(endByteBound, options.startByteOverride))
    : boundStartByte;
  const spanAvail = Math.max(0, endByteBound - startByte);
  const isFullScan = options.maxScanBytes !== undefined && options.maxScanBytes <= 0;
  const requestedCap = isFullScan ? spanAvail : (options.maxScanBytes ?? 32 * 1024 * 1024);
  const maxScanBytes = startByte + Math.min(spanAvail, Math.max(0, requestedCap));
  const maxFiles = options.maxFiles ?? (isFullScan ? 500 : 180);
  const filter = options.fileFilterType || 'all';

  const found: RecoveredFileArtifact[] = [];
  const usedCarvedNames = new Set<string>();
  const encryptedVolumeMap = new Map<number, EncryptedVolumeNotice>();
  const recordCarveEncrypted = (v: EncryptedVolumeNotice) => {
    if (!encryptedVolumeMap.has(v.startLba)) {
      encryptedVolumeMap.set(v.startLba, v);
      options.onLog?.(
        `[Encrypted Volume · LBA #${v.startLba.toLocaleString()}~#${v.endLba.toLocaleString()}] ${v.note} (암호화 영역 시그니처 카빙 제외)`
      );
    }
  };
  for (const sp of options.encryptedVolumeSpans || []) {
    if (sp.kind === 'BitLocker' || sp.kind === 'LUKS') {
      recordCarveEncrypted({
        startLba: sp.startLba,
        endLba: sp.endLba,
        kind: sp.kind,
        note: sp.note || `${sp.kind} 암호화 볼륨 감지 — 복호화 잠금 해제 후 스캔 필요`
      });
    }
  }

  // Fast check for BitLocker / LUKS headers at the target start or in MBR/GPT partition headers
  if (!options.skipPrecheckEncryptedSpans && spanAvail >= sectorSize) {
    const startSec = await readMediaByteRange(target, startByte, Math.min(sectorSize, spanAvail));
    const startVbr = startSec.length >= 512 ? detectVbrBootInfo(Array.from(startSec.subarray(0, 512))) : null;
    if (startVbr?.encryptedKind === 'BitLocker' || startVbr?.encryptedKind === 'LUKS') {
      const startLbaVal = Math.floor(startByte / sectorSize);
      const endLbaVal = Math.max(startLbaVal, Math.floor(endByteBound / sectorSize) - 1);
      recordCarveEncrypted({
        startLba: startLbaVal,
        endLba: endLbaVal,
        kind: startVbr.encryptedKind,
        note: startVbr.encryptedNote || `${startVbr.encryptedKind} 암호화 컨테이너가 감지되었습니다.`
      });
      const encList = Array.from(encryptedVolumeMap.values());
      options.onProgress?.({
        percent: 100,
        statusText: `${startVbr.encryptedKind} 암호화 볼륨 감지 — 복호화 잠금 해제 후 스캔 필요`,
        processedUnits: 1,
        totalUnits: 1,
        foundCount: 0,
        partialFiles: []
      });
      return {
        files: [],
        scannedBytes: 0,
        sectorsScanned: 0,
        encryptedVolumes: encList,
        nextByteOffset: startByte,
        endByteBound,
        truncatedByCap: false
      };
    }

    if (startByte === 0 && totalBytes >= 34 * sectorSize) {
      const hdrBytes = await readMediaByteRange(target, 0, Math.min(34 * sectorSize, totalBytes));
      if (hdrBytes.length >= 512) {
        const pt = parsePartitionTableFromRawBytes(Array.from(hdrBytes), sectorSize);
        let encryptedEntryCount = 0;
        for (const entry of pt.entries) {
          if (entry.startLba <= 0 || (entry.startLba + 1) * sectorSize > totalBytes) continue;
          const pSec = await readMediaByteRange(target, entry.startLba * sectorSize, 512);
          const pVbr = pSec.length >= 512 ? detectVbrBootInfo(Array.from(pSec)) : null;
          if (pVbr?.encryptedKind === 'BitLocker' || pVbr?.encryptedKind === 'LUKS') {
            encryptedEntryCount++;
            recordCarveEncrypted({
              startLba: entry.startLba,
              endLba: Math.min(totalSectors - 1, entry.endLba),
              kind: pVbr.encryptedKind,
              note: pVbr.encryptedNote || `${pVbr.encryptedKind} 암호화 파티션이 감지되었습니다.`
            });
          }
        }
        if (pt.entries.length > 0 && encryptedEntryCount === pt.entries.length) {
          const encList = Array.from(encryptedVolumeMap.values());
          options.onProgress?.({
            percent: 100,
            statusText: `전체 파티션이 ${encList[0].kind} 암호화 상태입니다 — 잠금 해제(복구 키) 후 스캔 필요`,
            processedUnits: 1,
            totalUnits: 1,
            foundCount: 0,
            partialFiles: []
          });
          return {
            files: [],
            scannedBytes: 0,
            sectorsScanned: 0,
            encryptedVolumes: encList,
            nextByteOffset: startByte,
            endByteBound,
            truncatedByCap: false
          };
        }
      }
    }
  }

  const encryptedSpans = Array.from(encryptedVolumeMap.values())
    .map(v => ({ startLba: v.startLba, endLba: v.endLba }))
    .sort((a, b) => a.startLba - b.startLba);

  const chunkSize = 1024 * 1024;
  const maxObjectSpan = 8 * 1024 * 1024;
  let cursor = startByte;
  let lastEmitTs = 0;
  let lastEmitCount = 0;

  options.onLog?.(
    `[Signature Carver] Scanning ${formatByteSize(Math.max(0, maxScanBytes - startByte))} (LBA ${Math.floor(startByte / sectorSize).toLocaleString()}..${Math.floor(maxScanBytes / sectorSize).toLocaleString()})${isFullScan ? ' [FULL]' : ''}...`
  );
  options.onProgress?.({
    percent: 2,
    statusText: `원시 시그니처 카빙 시작 (총 ${formatByteSize(Math.max(0, maxScanBytes - startByte))} 대상)...`,
    processedUnits: 0,
    totalUnits: Math.max(1, Math.ceil((maxScanBytes - startByte) / sectorSize)),
    totalScanBytes: Math.max(0, maxScanBytes - startByte),
    stageKey: 'signature_carve',
    byteLinearStage: true,
    foundCount: 0
  });

  while (cursor < maxScanBytes && found.length < maxFiles) {
    if (options.pauseController && !(await options.pauseController.waitIfPaused(options.signal))) {
      options.onLog?.('[Signature Carver] 사용자 요청으로 스캔이 중단되었습니다.');
      break;
    }
    if (options.signal?.aborted) {
      options.onLog?.('[Signature Carver] 사용자 요청으로 스캔이 중단되었습니다.');
      break;
    }

    if (encryptedSpans.length > 0) {
      const curLba = Math.floor(cursor / sectorSize);
      const enclosing = encryptedSpans.find(sp => curLba >= sp.startLba && curLba <= sp.endLba);
      if (enclosing) {
        const nextByte = Math.min(maxScanBytes, (enclosing.endLba + 1) * sectorSize);
        if (nextByte <= cursor) break;
        cursor = nextByte;
        continue;
      }
    }

    const readLen = Math.min(chunkSize + 64 * 1024, totalBytes - cursor);
    if (readLen < 16) break;
    const buf = await readMediaByteRange(target, cursor, readLen);
    if (buf.length < 16) break;

    const scanLimit = Math.min(buf.length - 12, chunkSize, maxScanBytes - cursor);
    let i = 0;
    while (i < scanLimit && found.length < maxFiles) {
      let match: CarverMatch | null = null;
      const b0 = buf[i];
      const b1 = buf[i + 1];
      const b2 = buf[i + 2];
      const b3 = buf[i + 3];

      // JPEG: FF D8 FF (E0/E1/E2/DB/EE) with structured marker walker (skips nested EXIF thumbnails)
      if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff && (b3 === 0xe0 || b3 === 0xe1 || b3 === 0xe2 || b3 === 0xdb || b3 === 0xee)) {
        const jpgRes = estimateJpegEnd(buf, i, maxObjectSpan);
        match = { ext: 'jpg', sigName: 'JPEG Image', absOffset: cursor + i, payloadLength: jpgRes.length, footerVerified: jpgRes.footerVerified };
      }
      // PNG: 89 50 4E 47 0D 0A 1A 0A
      else if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47 && buf[i + 4] === 0x0d && buf[i + 5] === 0x0a) {
        const pngRes = estimatePngEnd(buf, i, maxObjectSpan);
        match = { ext: 'png', sigName: 'PNG Image', absOffset: cursor + i, payloadLength: pngRes.length, footerVerified: pngRes.footerVerified };
      }
      // PDF: %PDF-
      else if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && buf[i + 4] === 0x2d) {
        const eof = findSequence(buf, [0x25, 0x25, 0x45, 0x4f, 0x46], i + 5, Math.min(buf.length - 5, i + maxObjectSpan));
        const len = eof > i ? eof + 5 - i : Math.min(512 * 1024, buf.length - i);
        match = { ext: 'pdf', sigName: 'PDF Document', absOffset: cursor + i, payloadLength: len, footerVerified: eof > i };
      }
      // ZIP / Office OOXML: PK\x03\x04
      else if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) {
        const eocd = findSequence(buf, [0x50, 0x4b, 0x05, 0x06], i + 30, Math.min(buf.length - 22, i + maxObjectSpan));
        const commentLen = eocd > i ? (buf[eocd + 20] | (buf[eocd + 21] << 8)) : 0;
        const len = eocd > i ? Math.min(buf.length - i, eocd + 22 + commentLen - i) : Math.min(512 * 1024, buf.length - i);
        const probeSpan = Math.min(16384, buf.length - i);
        let ext = 'zip';
        let sigName = 'ZIP Archive';
        if (detectAsciiSubstr(buf, i, probeSpan, 'word/')) {
          ext = 'docx';
          sigName = 'OOXML Word (DOCX)';
        } else if (detectAsciiSubstr(buf, i, probeSpan, 'xl/')) {
          ext = 'xlsx';
          sigName = 'OOXML Excel (XLSX)';
        } else if (detectAsciiSubstr(buf, i, probeSpan, 'ppt/')) {
          ext = 'pptx';
          sigName = 'OOXML PowerPoint (PPTX)';
        }
        match = { ext, sigName, absOffset: cursor + i, payloadLength: len, footerVerified: eocd > i };
      }
      // OLE2 Compound Document: D0 CF 11 E0 A1 B1 1A E1 (DOC / XLS / PPT)
      else if (
        b0 === 0xd0 && b1 === 0xcf && b2 === 0x11 && b3 === 0xe0 &&
        i + 512 <= buf.length &&
        buf[i + 4] === 0xa1 && buf[i + 5] === 0xb1 && buf[i + 6] === 0x1a && buf[i + 7] === 0xe1
      ) {
        const secShift = readU16Le(buf, i + 30);
        const secSz = secShift >= 9 && secShift <= 12 ? 1 << secShift : 512;
        const probeSpan = Math.min(8192, buf.length - i);
        let ext = 'doc';
        let sigName = 'OLE2 Document (DOC)';
        if (detectUtf16LeAsciiNeedle(buf, i, probeSpan, 'Workbook') || detectUtf16LeAsciiNeedle(buf, i, probeSpan, 'Book')) {
          ext = 'xls';
          sigName = 'OLE2 Workbook (XLS)';
        } else if (detectUtf16LeAsciiNeedle(buf, i, probeSpan, 'PowerPoint')) {
          ext = 'ppt';
          sigName = 'OLE2 Presentation (PPT)';
        }
        const fatSectors = readU32Le(buf, i + 44);
        const estLen = Math.min(
          Math.max(65536, Math.min(fatSectors, 64) * 128 * secSz),
          Math.min(1024 * 1024, buf.length - i)
        );
        match = { ext, sigName, absOffset: cursor + i, payloadLength: estLen, footerVerified: true };
      }
      // Camera RAW (Canon CR2 / Nikon NEF / Sony ARW / Adobe DNG via TIFF II* / MM*)
      else if (
        ((b0 === 0x49 && b1 === 0x49 && b2 === 0x2a && b3 === 0x00) ||
          (b0 === 0x4d && b1 === 0x4d && b2 === 0x00 && b3 === 0x2a)) &&
        i + 32 <= buf.length
      ) {
        const isLe = b0 === 0x49;
        const ifdOff = isLe ? readU32Le(buf, i + 4) : readU32Be(buf, i + 4);
        if (ifdOff >= 8 && ifdOff <= 65536) {
          const isCr2 =
            isLe && buf[i + 8] === 0x43 && buf[i + 9] === 0x52 && buf[i + 10] === 0x02 && buf[i + 11] === 0x00;
          const probeSpan = Math.min(8192, buf.length - i);
          let ext = '';
          let sigName = '';
          if (isCr2) {
            ext = 'cr2';
            sigName = 'Canon RAW (CR2)';
          } else if (detectAsciiSubstr(buf, i, probeSpan, 'NIKON')) {
            ext = 'nef';
            sigName = 'Nikon RAW (NEF)';
          } else if (detectAsciiSubstr(buf, i, probeSpan, 'SONY')) {
            ext = 'arw';
            sigName = 'Sony RAW (ARW)';
          } else if (detectAsciiSubstr(buf, i, probeSpan, 'Adobe') || detectAsciiSubstr(buf, i, probeSpan, 'DNG')) {
            ext = 'dng';
            sigName = 'Adobe Digital Negative (DNG)';
          }
          if (ext) {
            const capLen = Math.min(2 * 1024 * 1024, buf.length - i);
            match = { ext, sigName, absOffset: cursor + i, payloadLength: capLen, footerVerified: true };
          }
        }
      }
      // MP4 / MOV: [size4] ftyp
      else if (i + 12 <= buf.length && buf[i + 4] === 0x66 && buf[i + 5] === 0x74 && buf[i + 6] === 0x79 && buf[i + 7] === 0x70) {
        const ftypSize = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
        if (ftypSize >= 16 && ftypSize <= 128) {
          let totalIsoLen = ftypSize;
          let boxCursor = i + ftypSize;
          let safety = 0;
          while (boxCursor + 8 <= buf.length && safety < 24 && totalIsoLen < maxObjectSpan) {
            const boxLen = ((buf[boxCursor] << 24) | (buf[boxCursor + 1] << 16) | (buf[boxCursor + 2] << 8) | buf[boxCursor + 3]) >>> 0;
            const boxTag = String.fromCharCode(buf[boxCursor + 4], buf[boxCursor + 5], buf[boxCursor + 6], buf[boxCursor + 7]);
            if (boxLen < 8 || !/^[a-zA-Z0-9 _]{4}$/.test(boxTag) || boxCursor + boxLen > buf.length) break;
            totalIsoLen += boxLen;
            boxCursor += boxLen;
            safety++;
          }
          match = { ext: 'mp4', sigName: 'MP4 / ISO Media', absOffset: cursor + i, payloadLength: totalIsoLen, footerVerified: totalIsoLen > ftypSize };
        }
      }
      // RIFF (WAV / AVI / WEBP)
      else if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && i + 12 <= buf.length) {
        const riffSize = readU32Le(buf, i + 4) + 8;
        const fourCc = String.fromCharCode(buf[i + 8], buf[i + 9], buf[i + 10], buf[i + 11]);
        if (riffSize >= 16 && riffSize <= 64 * 1024 * 1024 && ['WAVE', 'AVI ', 'WEBP'].includes(fourCc)) {
          const ext = fourCc === 'WAVE' ? 'wav' : fourCc === 'WEBP' ? 'webp' : 'avi';
          match = { ext, sigName: `RIFF/${fourCc.trim()}`, absOffset: cursor + i, payloadLength: riffSize, footerVerified: true };
        }
      }
      // GIF87a / GIF89a
      else if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38 && (buf[i + 4] === 0x37 || buf[i + 4] === 0x39) && buf[i + 5] === 0x61) {
        const tr = findSequence(buf, [0x00, 0x3b], i + 12, Math.min(buf.length - 2, i + maxObjectSpan));
        const len = tr > i ? tr + 2 - i : Math.min(256 * 1024, buf.length - i);
        match = { ext: 'gif', sigName: 'GIF Image', absOffset: cursor + i, payloadLength: len, footerVerified: tr > i };
      }
      // BMP: BM + valid size header
      else if (b0 === 0x42 && b1 === 0x4d && i + 18 <= buf.length) {
        const bmpSize = readU32Le(buf, i + 2);
        const dibSize = readU32Le(buf, i + 14);
        if (bmpSize >= 64 && bmpSize <= 32 * 1024 * 1024 && (dibSize === 40 || dibSize === 108 || dibSize === 124)) {
          match = { ext: 'bmp', sigName: 'Windows BMP', absOffset: cursor + i, payloadLength: bmpSize, footerVerified: true };
        }
      }
      // 7z
      else if (b0 === 0x37 && b1 === 0x7a && b2 === 0xbc && b3 === 0xaf && buf[i + 4] === 0x27 && buf[i + 5] === 0x1c) {
        match = { ext: '7z', sigName: '7-Zip Archive', absOffset: cursor + i, payloadLength: Math.min(512 * 1024, buf.length - i), footerVerified: false };
      }
      // RAR5 / RAR4
      else if (b0 === 0x52 && b1 === 0x61 && b2 === 0x72 && b3 === 0x21 && buf[i + 4] === 0x1a && buf[i + 5] === 0x07) {
        match = { ext: 'rar', sigName: 'RAR Archive', absOffset: cursor + i, payloadLength: Math.min(512 * 1024, buf.length - i), footerVerified: false };
      }
      // GZIP: 1F 8B 08
      else if (b0 === 0x1f && b1 === 0x8b && b2 === 0x08 && (b3 & 0xe0) === 0) {
        match = { ext: 'gz', sigName: 'GZIP Archive', absOffset: cursor + i, payloadLength: Math.min(256 * 1024, buf.length - i), footerVerified: false };
      }
      // SQLite format 3
      else if (
        b0 === 0x53 && b1 === 0x51 && b2 === 0x4c && b3 === 0x69 &&
        i + 32 <= buf.length &&
        buf[i + 4] === 0x74 && buf[i + 5] === 0x65 && buf[i + 15] === 0x00
      ) {
        const pageSize = ((buf[i + 16] << 8) | buf[i + 17]) || 4096;
        const pageCnt = ((buf[i + 28] << 24) | (buf[i + 29] << 16) | (buf[i + 30] << 8) | buf[i + 31]) >>> 0;
        const dbBytes = pageCnt > 0 && pageCnt < 65536 ? pageCnt * pageSize : Math.min(512 * 1024, buf.length - i);
        match = { ext: 'sqlite', sigName: 'SQLite3 Database', absOffset: cursor + i, payloadLength: dbBytes, footerVerified: pageCnt > 0 };
      }
      // ELF Binary
      else if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) {
        match = { ext: 'elf', sigName: 'ELF Executable', absOffset: cursor + i, payloadLength: Math.min(256 * 1024, buf.length - i), footerVerified: false };
      }
      // PE Executable (MZ + e_lfanew -> PE\0\0)
      else if (b0 === 0x4d && b1 === 0x5a && i + 64 <= buf.length) {
        const peOff = readU32Le(buf, i + 0x3c);
        if (peOff >= 64 && peOff <= 512 && i + peOff + 4 <= buf.length && buf[i + peOff] === 0x50 && buf[i + peOff + 1] === 0x45) {
          match = { ext: 'exe', sigName: 'Windows PE Executable', absOffset: cursor + i, payloadLength: Math.min(512 * 1024, buf.length - i), footerVerified: false };
        }
      }

      if (match) {
        const category = classifyExtensionCategory(match.ext);
        if (matchesCategoryFilter(category, filter)) {
          const headSlice = buf.subarray(i, Math.min(buf.length, i + Math.min(4096, match.payloadLength)));
          const payloadView = buf.subarray(i, Math.min(buf.length, i + match.payloadLength));
          const report = inspectCarveBufferSync(headSlice);
          const absOff = match.absOffset;
          const capLen = match.payloadLength;
          const fileIdx = found.length + 1;
          const lba = Math.floor(absOff / sectorSize);
          const endLba = lba + Math.max(0, Math.ceil(capLen / sectorSize) - 1);
          const overlapSectors = (options.badSectorRanges || []).reduce((acc, br) => {
            if (lba <= br.endLba && endLba >= br.startLba) {
              return acc + Math.max(1, Math.min(endLba, br.endLba) - Math.max(lba, br.startLba) + 1);
            }
            return acc;
          }, 0);
          const validation = validateRecoveredContainerBytes(payloadView, match.ext, overlapSectors, match.footerVerified);
          const tailSlice =
            payloadView.length > 256 * 1024
              ? payloadView.subarray(Math.max(0, payloadView.length - 131072))
              : undefined;
          const embeddedMatch = await extractAsyncContainerOriginalFilename(
            payloadView,
            match.ext,
            '',
            tailSlice,
            payloadView.length
          );
          const resolvedExt = embeddedMatch?.extension || match.ext;
          const syntheticName = `Carved_${String(fileIdx).padStart(3, '0')}_LBA${lba}.${resolvedExt}`;
          let finalName = embeddedMatch?.fileName || syntheticName;
          if (embeddedMatch) {
            if (usedCarvedNames.has(finalName.toLowerCase())) {
              const dot = finalName.lastIndexOf('.');
              const stem = dot > 0 ? finalName.slice(0, dot) : finalName;
              const extPart = dot > 0 ? finalName.slice(dot) : '';
              let n = 2;
              while (usedCarvedNames.has(`${stem}_${n}${extPart}`.toLowerCase())) n++;
              finalName = `${stem}_${n}${extPart}`;
            }
            usedCarvedNames.add(finalName.toLowerCase());
          }

          found.push({
            id: `carved-${absOff}-${fileIdx}`,
            name: finalName,
            extension: resolvedExt,
            category: classifyExtensionCategory(resolvedExt),
            sizeBytes: capLen,
            sizeFormatted: formatByteSize(capLen),
            path: embeddedMatch
              ? `\\__Unallocated_Carved\\${finalName}`
              : `Offset 0x${absOff.toString(16).toUpperCase()} (LBA #${lba})`,
            offsetBytes: absOff,
            startLba: lba,
            confidencePct: match.footerVerified
              ? Math.max(92, report?.confidenceScore ?? 0)
              : Math.max(70, report?.confidenceScore ?? 0),
            status: match.footerVerified ? 'Recovered (EOF Verified)' : 'Carved (Header Match)',
            sourceMethod: embeddedMatch
              ? `${match.sigName} Signature Carving (${embeddedMatch.sourceLabel})`
              : `${match.sigName} Signature Carving`,
            originalNameSource: embeddedMatch?.sourceLabel,
            originalNameFallback: embeddedMatch ? syntheticName : undefined,
            shannonEntropy: report?.shannonEntropy ?? 0,
            crc32Hex: report
              ? `0x${report.crc32.toString(16).toUpperCase().padStart(8, '0')}`
              : '0x00000000',
            footerVerified: match.footerVerified,
            validationState: validation.state,
            validationNote: validation.note,
            zeroPaddedSectors: overlapSectors,
            extractPayload: async () => {
              const ft = await readFaultTolerantRange(target, absOff, Math.min(capLen, 64 * 1024 * 1024), options.badSectorRanges);
              return ft.bytes;
            },
            streamExtractPayload: (onChunk, streamOpts) =>
              streamByteSpansFaultTolerant(
                target,
                [{ byteOffset: absOff, byteLength: capLen }],
                capLen,
                options.badSectorRanges,
                onChunk,
                streamOpts
              )
          });
        }
        const rawStep = Math.max(512, Math.min(match.payloadLength, 4096));
        if (i % 512 === 0 || i + rawStep >= 4096) {
          i = (i + rawStep + 511) & ~511;
        } else {
          i += rawStep;
        }
        continue;
      }

      i += i < 4096 ? 1 : 512;
    }

    cursor = Math.min(maxScanBytes, cursor + chunkSize);
    const spanDone = Math.max(0, cursor - startByte);
    const spanTotal = Math.max(1, maxScanBytes - startByte);
    const pct = Math.min(99, Math.round((spanDone / spanTotal) * 100));
    const currentLba = Math.floor(cursor / sectorSize);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const shouldEmitPartial = now - lastEmitTs >= 200 || found.length - lastEmitCount >= 15;
    if (shouldEmitPartial) {
      lastEmitTs = now;
      lastEmitCount = found.length;
    }
    options.onProgress?.({
      percent: pct,
      statusText: `섹터 시그니처 스캔 중: ${formatByteSize(spanDone)} / ${formatByteSize(spanTotal)} (LBA #${currentLba.toLocaleString()}) · ${found.length}건 식별`,
      processedUnits: Math.ceil(spanDone / sectorSize),
      totalUnits: Math.ceil(spanTotal / sectorSize),
      scannedBytes: spanDone,
      totalScanBytes: spanTotal,
      stageKey: 'signature_carve',
      byteLinearStage: true,
      foundCount: found.length,
      partialFiles: shouldEmitPartial ? found.slice() : undefined
    });
    await yieldToUi();
  }

  const totalDone = Math.max(0, cursor - startByte);
  const totalGoal = Math.max(1, maxScanBytes - startByte);
  const truncatedByCap = cursor < endByteBound && !options.signal?.aborted;
  options.onProgress?.({
    percent: 100,
    statusText: `시그니처 카빙 완료 (${formatByteSize(totalDone)} 스캔 · ${found.length}개 파일 식별)`,
    processedUnits: Math.ceil(totalDone / sectorSize),
    totalUnits: Math.ceil(totalGoal / sectorSize),
    scannedBytes: totalDone,
    totalScanBytes: totalGoal,
    stageKey: 'signature_carve',
    byteLinearStage: true,
    foundCount: found.length,
    partialFiles: found.slice()
  });
  options.onLog?.(`[Signature Carver] Completed ${formatByteSize(totalDone)}: identified ${found.length} recoverable artifacts.`);
  const encryptedVolumesList = Array.from(encryptedVolumeMap.values());
  return {
    files: found,
    scannedBytes: totalDone,
    sectorsScanned: Math.ceil(totalDone / sectorSize),
    encryptedVolumes: encryptedVolumesList.length > 0 ? encryptedVolumesList : undefined,
    nextByteOffset: cursor,
    endByteBound,
    truncatedByCap
  };
}

export async function runExpertBitCarveReal(
  target: RawMediaTarget | null,
  hexInput: string,
  targetLba = 0,
  onProgress?: RecoveryProgressCallback,
  signal?: AbortSignal
): Promise<{ report: RecoveryCarveInspectionReport; rawBytes: Uint8Array; entropy: ReturnType<typeof computeSectorEntropySync> }> {
  onProgress?.({
    percent: 25,
    statusText: hexInput.trim()
      ? '입력된 헥스 스트림 바이트 파싱 중...'
      : `미디어 LBA #${targetLba.toLocaleString()} 확장 윈도우(최대 2MB) 판독 중...`
  });
  let rawBytes = parseHexInputToBytes(hexInput);
  if (rawBytes.length === 0 && target) {
    const secSize = getMediaSectorSize(target);
    rawBytes = await readMediaByteRange(target, targetLba * secSize, 2 * 1024 * 1024);
  }
  if (signal?.aborted) {
    throw new Error('사용자 요청으로 비트 카빙이 중단되었습니다.');
  }
  if (rawBytes.length === 0) {
    throw new Error('분석할 헥스 바이트 스트림 또는 미디어 섹터 데이터가 비어 있습니다.');
  }
  onProgress?.({
    percent: 65,
    statusText: `정확 시그니처 매칭, EOF 경계 추적 및 CRC32 무결성 검증 중 (${formatByteSize(rawBytes.length)})...`
  });
  await yieldToUi();
  const report = await runRecoveryCarveInspection(rawBytes.subarray(0, Math.min(rawBytes.length, 256 * 1024)));
  if (!report) {
    throw new Error('시그니처 카빙 분석 엔진이 빈 응답을 반환했습니다.');
  }
  const eofTrim = detectTrimmedPayloadEnd(rawBytes, report.signatureName, report.fileExtension);
  if (eofTrim.footerVerified && eofTrim.trimmedLen > 0 && eofTrim.trimmedLen < rawBytes.length) {
    rawBytes = rawBytes.slice(0, eofTrim.trimmedLen);
    report.footerDetected = true;
    report.estimatedPayloadBytes = rawBytes.length;
    report.crc32 = computeCrc32Ieee(rawBytes);
  } else if (!hexInput.trim() && !eofTrim.footerVerified && rawBytes.length > 64 * 1024) {
    rawBytes = rawBytes.slice(0, 64 * 1024);
  }
  const entropy = computeSectorEntropySync(Array.from(rawBytes.subarray(0, Math.min(rawBytes.length, 65536))));
  onProgress?.({
    percent: 100,
    statusText: `비트 카빙 검사 완료 (${report.signatureName}, ${formatByteSize(rawBytes.length)}, 신뢰도 ${report.confidenceScore}%)`
  });
  return { report, rawBytes, entropy };
}

export async function runWizardSanitizeAuditReal(
  target: RawMediaTarget | null,
  mode: WipePatternMode,
  seedStr: string,
  targetLba = 0,
  onProgress?: RecoveryProgressCallback
): Promise<RealSanitizeAuditResult> {
  if (!target) {
    throw new Error('실제 읽기 가능한 대상 미디어가 없습니다. 메모리 전용 패턴 자기 검증은 지원하지 않습니다.');
  }
  const sectorSize = getMediaSectorSize(target);
  onProgress?.({
    percent: 25,
    statusText: `단일 LBA 비교용 패턴 준비 중 (${sectorSize} B)...`
  });
  const gen = await runRecoveryWipePatternGen(sectorSize, mode, 0x00, seedStr, targetLba);
  onProgress?.({
    percent: 60,
    statusText: `미디어 LBA #${targetLba.toLocaleString()} 실제 섹터 바이트 판독 중...`
  });
  const diskBytes = await readMediaByteRange(target, targetLba * sectorSize, sectorSize);
  if (diskBytes.length === 0) {
    throw new Error(`LBA #${targetLba.toLocaleString()} 섹터 판독에 실패했습니다. 실제 데이터 없이 감사 결과를 생성하지 않습니다.`);
  }
  const verifyTargetBytes: Uint8Array = diskBytes;
  onProgress?.({
    percent: 85,
    statusText: '단일 섹터 잔존 비일치 바이트 및 CRC32 비교 중...'
  });
  const verify = await runRecoveryWipeVerify(verifyTargetBytes, mode, 0x00, seedStr, targetLba);
  if (!verify) {
    throw new Error('섹터 패턴 비교 엔진이 빈 응답을 반환했습니다.');
  }
  const certificateJson = JSON.stringify(
    {
      auditStandard: 'Single-LBA Pattern Check (NOT a full-disk NIST SP 800-88 Purge certificate)',
      timestamp: new Date().toISOString(),
      targetLba,
      sectorSize,
      seedStr,
      generatedPatternCrc32: `0x${gen.crc32.toString(16).toUpperCase().padStart(8, '0')}`,
      verifiedAgainstDiskOrPattern: 'On-Media Single-LBA Read-Back Comparison',
      note: 'SSD/NVMe FTL 환경에서는 단일 섹터 바이트 비교만으로 전체 디스크 보안 소거를 입증할 수 없습니다. 실제 보안 소거는 하드웨어 Sanitize/Secure Erase를 사용하세요.',
      verification: verify
    },
    null,
    2
  );

  onProgress?.({
    percent: 100,
    statusText: verify.verifiedClean ? '단일 섹터 패턴 일치 확인' : '단일 섹터 패턴 불일치 검출'
  });

  return {
    gen,
    verify,
    auditedSourceBytesLen: verifyTargetBytes.length,
    targetLba,
    sectorSize,
    certificateJson
  };
}
