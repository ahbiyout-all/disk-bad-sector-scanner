/**
 * @file recoveryOriginalFilenames.test.ts
 * @brief Comprehensive tests for genuine original filename and directory-path preservation
 *        across enrichment heuristics, async OOXML/ODF inflation, EOF container trailers,
 *        FAT32 NTRes + $Recycle.Bin, exFAT deleted subdirs + $I/$R, ext4 multi-block dirs,
 *        and NTFS $UsnJrnl V3 / $LogFile RCRD correlation.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';

import {
  RawMediaTarget,
  RecoveredFileArtifact,
  scanDeletedFilesReal
} from '../src/utils/realRecoveryEngine';
import {
  enrichRecoveredArtifactOriginalNames,
  extractAsyncContainerOriginalFilename,
  extractEmbeddedOriginalFilenameFromBytes,
  isBetterFilename,
  isSyntheticOrMangledName,
  parseZipCentralDirectoryPreview
} from '../src/utils/recoveryEnhancements';
import { buildStoredZipUint8Array } from '../src/utils/storedZip';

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

function writeU32Be(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function writeU64Le(buf: Uint8Array, off: number, val: number): void {
  writeU32Le(buf, off, val >>> 0);
  writeU32Le(buf, off + 4, Math.floor(val / 4294967296) >>> 0);
}

function writeAscii(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    buf[off + i] = text.charCodeAt(i) & 0x7f;
  }
}

function writeUtf16Le(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    writeU16Le(buf, off + i * 2, text.charCodeAt(i));
  }
}

function buildRecycleBinIV2(origPath: string, origSize: number): Uint8Array {
  const buf = new Uint8Array(28 + (origPath.length + 1) * 2);
  writeU64Le(buf, 0, 2); // version 2
  writeU64Le(buf, 8, origSize);
  writeU64Le(buf, 16, 133800000000000000);
  writeU32Le(buf, 24, origPath.length + 1);
  writeUtf16Le(buf, 28, origPath);
  return buf;
}

function buildSingleDeflatedZip(entries: Array<{ name: string; bytes: Uint8Array; stored?: boolean }>): Uint8Array {
  const chunks: Uint8Array[] = [];
  const cds: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = new TextEncoder().encode(e.name);
    const method = e.stored ? 0 : 8;
    const compressed = e.stored ? e.bytes : deflateRawSync(e.bytes);
    const lfh = new Uint8Array(30 + nameBytes.length);
    writeU32Le(lfh, 0, 0x04034b50);
    writeU16Le(lfh, 4, 20);
    writeU16Le(lfh, 8, method);
    writeU32Le(lfh, 18, compressed.length);
    writeU32Le(lfh, 22, e.bytes.length);
    writeU16Le(lfh, 26, nameBytes.length);
    lfh.set(nameBytes, 30);

    chunks.push(lfh, compressed);

    const cd = new Uint8Array(46 + nameBytes.length);
    writeU32Le(cd, 0, 0x02014b50);
    writeU16Le(cd, 4, 20);
    writeU16Le(cd, 6, 20);
    writeU16Le(cd, 10, method);
    writeU32Le(cd, 20, compressed.length);
    writeU32Le(cd, 24, e.bytes.length);
    writeU16Le(cd, 28, nameBytes.length);
    writeU32Le(cd, 42, offset);
    cd.set(nameBytes, 46);
    cds.push(cd);

    offset += lfh.length + compressed.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const c of cds) cdSize += c.length;
  const eocd = new Uint8Array(22);
  writeU32Le(eocd, 0, 0x06054b50);
  writeU16Le(eocd, 8, entries.length);
  writeU16Le(eocd, 10, entries.length);
  writeU32Le(eocd, 12, cdSize);
  writeU32Le(eocd, 16, cdStart);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  for (const c of cds) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

describe('Original Filename Recovery Enhancements', () => {
  it('detects case-insensitive FAT32 mangled names and safely upgrades uppercase DOS 8.3 names', () => {
    assert.equal(isSyntheticOrMangledName('_eport.pdf'), true);
    assert.equal(isSyntheticOrMangledName('_HOTO12.JPG'), true);

    assert.equal(isBetterFilename('Annual_Report_2026.pdf', 'ANNUALRE.PDF'), true);
    assert.equal(isBetterFilename('Annual_Report_2026.pdf', 'REPORT~1.PDF'), true);
    assert.equal(isBetterFilename('Unrelated_Notes.pdf', 'ANNUALRE.PDF'), false);
    assert.equal(isBetterFilename('Report_2026.docx', 'ANNUALRE.PDF'), false);
  });

  it('parses Central Directory from tail buffer on >70KB ZIPs and decompresses OOXML core.xml titles', async () => {
    // 1. Large ZIP (>80KB) whose EOCD + CD reside outside the first 64KB
    const bigPayload = new Uint8Array(82 * 1024);
    for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = i & 0xff;
    const largeZip = buildStoredZipUint8Array([
      { name: 'ProjectAlphaArchive/data.bin', bytes: bigPayload }
    ]);
    assert.ok(largeZip.length > 82 * 1024);

    const head64k = largeZip.subarray(0, 65536);
    const tail32k = largeZip.subarray(largeZip.length - 32768);
    const cdInfo = parseZipCentralDirectoryPreview(head64k, tail32k, largeZip.length);
    assert.ok(cdInfo);
    assert.equal(cdInfo.entries[0]?.name, 'ProjectAlphaArchive/data.bin');

    const zipNameMatch = extractEmbeddedOriginalFilenameFromBytes(
      head64k,
      'zip',
      'Carved_0001_LBA100.zip',
      tail32k,
      largeZip.length
    );
    assert.equal(zipNameMatch?.fileName, 'ProjectAlphaArchive.zip');

    // 2. Deflate-compressed DOCX with <dc:title> in docProps/core.xml
    const docxBytes = buildSingleDeflatedZip([
      { name: '[Content_Types].xml', bytes: new TextEncoder().encode('<Types/>') },
      { name: 'word/document.xml', bytes: new TextEncoder().encode('<w:document/>') },
      {
        name: 'docProps/core.xml',
        bytes: new TextEncoder().encode(
          '<?xml version="1.0"?><cp:coreProperties><dc:title>Security_Audit_2026</dc:title></cp:coreProperties>'
        )
      }
    ]);
    const docxArtifact: RecoveredFileArtifact = {
      id: 'carved-docx',
      name: 'Carved_0009_LBA900.zip',
      extension: 'zip',
      category: 'archives',
      sizeBytes: docxBytes.length,
      sizeFormatted: `${docxBytes.length} B`,
      path: '\\__Unallocated_Carved\\Carved_0009_LBA900.zip',
      offsetBytes: 900 * 512,
      startLba: 900,
      confidencePct: 90,
      status: 'Recoverable',
      sourceMethod: 'Signature Carver',
      entryStatus: 'carved',
      extractPayload: async () => docxBytes
    };

    const enriched = await enrichRecoveredArtifactOriginalNames([docxArtifact], {
      readHeaderBytes: async () => docxBytes.subarray(0, Math.min(65536, docxBytes.length)),
      readTailBytes: async () => docxBytes.subarray(Math.max(0, docxBytes.length - 65536))
    });
    assert.equal(enriched[0].name, 'Security_Audit_2026.docx');
    assert.equal(enriched[0].extension, 'docx');
    assert.equal(enriched[0].originalNameFallback, 'Carved_0009_LBA900.zip');

    // 3. Direct async deflate check for ODT meta.xml <dc:title>
    const odtBytes = buildSingleDeflatedZip([
      { name: 'mimetype', bytes: new TextEncoder().encode('application/vnd.oasis.opendocument.text'), stored: true },
      {
        name: 'meta.xml',
        bytes: new TextEncoder().encode(
          '<?xml version="1.0"?><office:document-meta><office:meta><dc:title>Board_Minutes_Q4</dc:title></office:meta></office:document-meta>'
        )
      }
    ]);
    const odtDirect = await extractAsyncContainerOriginalFilename(odtBytes, 'zip', 'Carved_0010.zip');
    assert.equal(odtDirect?.fileName, 'Board_Minutes_Q4.odt');
    assert.equal(odtDirect?.extension, 'odt');
  });

  it('extracts embedded original names from PDF EOF/UTF-16BE trailers, MP4 moov tail, MP3 ID3v1, TAR, FLAC, and EML', () => {
    // PDF UTF-16BE hex literal in EOF trailer past 256KB
    const pdfHead = new Uint8Array(270 * 1024).fill(0x20);
    writeAscii(pdfHead, 0, '%PDF-1.6\n');
    // UTF-16BE for "Budget_Plan_2026": 42 00 75 00 ...
    const titleStr = 'Budget_Plan_2026';
    let hex = 'FEFF';
    for (let i = 0; i < titleStr.length; i++) {
      hex += titleStr.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
    }
    const trailerText = `\n1 0 obj<</Title <${hex}>>>endobj\n%%EOF`;
    writeAscii(pdfHead, pdfHead.length - trailerText.length, trailerText);
    const pdfMatch = extractEmbeddedOriginalFilenameFromBytes(
      pdfHead.subarray(0, 65536),
      'pdf',
      'Carved_1.pdf',
      pdfHead.subarray(pdfHead.length - 4096),
      pdfHead.length
    );
    assert.equal(pdfMatch?.fileName, 'Budget_Plan_2026.pdf');

    // MP4 ftyp + mdat head + ©nam moov tail
    const mp4Head = new Uint8Array(64);
    writeU32Be(mp4Head, 0, 20);
    writeAscii(mp4Head, 4, 'ftypisom');
    const mp4Title = new TextEncoder().encode('Drone_Coastal_View');
    const dataBoxLen = 16 + mp4Title.length;
    const namBoxLen = 8 + dataBoxLen;
    const mp4Tail = new Uint8Array(namBoxLen + 16);
    writeU32Be(mp4Tail, 0, namBoxLen);
    mp4Tail[4] = 0xa9; // ©
    writeAscii(mp4Tail, 5, 'nam');
    writeU32Be(mp4Tail, 8, dataBoxLen);
    writeAscii(mp4Tail, 12, 'data');
    mp4Tail.set(mp4Title, 24);
    const mp4Match = extractEmbeddedOriginalFilenameFromBytes(mp4Head, 'mp4', 'Carved_2.mp4', mp4Tail, 500000);
    assert.equal(mp4Match?.fileName, 'Drone_Coastal_View.mp4');

    // MP3 ID3v1 tail TAG
    const mp3Head = new Uint8Array(128);
    mp3Head[0] = 0xff;
    mp3Head[1] = 0xfb;
    const mp3Tail = new Uint8Array(128);
    writeAscii(mp3Tail, 0, 'TAG');
    writeAscii(mp3Tail, 3, 'Midnight Echo');
    const mp3Match = extractEmbeddedOriginalFilenameFromBytes(mp3Head, 'mp3', 'Carved_3.mp3', mp3Tail, 250000);
    assert.equal(mp3Match?.fileName, 'Midnight Echo.mp3');

    // TAR USTAR entry
    const tar = new Uint8Array(512);
    writeAscii(tar, 0, 'release_bundle/manifest.json');
    writeAscii(tar, 257, 'ustar');
    const tarMatch = extractEmbeddedOriginalFilenameFromBytes(tar, 'bin', 'Carved_4.bin');
    assert.equal(tarMatch?.fileName, 'release_bundle.tar');

    // FLAC Vorbis TITLE=
    const flac = new Uint8Array(256);
    writeAscii(flac, 0, 'fLaC');
    writeAscii(flac, 48, 'TITLE=Symphony No 9');
    const flacMatch = extractEmbeddedOriginalFilenameFromBytes(flac, 'flac', 'Carved_5.flac');
    assert.equal(flacMatch?.fileName, 'Symphony No 9.flac');

    // EML RFC 822 Subject UTF-8 Base64 MIME encoded word
    const emlB64 = Buffer.from('Quarterly Tax Invoice', 'utf8').toString('base64');
    const eml = new TextEncoder().encode(
      `From: Archive Mailer\r\nMIME-Version: 1.0\r\nSubject: =?UTF-8?B?${emlB64}?=\r\n\r\nBody\r\n`
    );
    const emlMatch = extractEmbeddedOriginalFilenameFromBytes(eml, 'eml', 'Carved_6.eml');
    assert.equal(emlMatch?.fileName, 'Quarterly Tax Invoice.eml');
  });

  it('restores FAT32 NTRes lowercase names and pairs deleted _I/_R even when filtering photos only', async () => {
    const sectorSize = 512;
    const spc = 2; // 1024B cluster
    const partStartLba = 64;
    const totalSectors = 1024;
    const reserved = 32;
    const fatSz = 8;
    const fatHeapStart = reserved + 2 * fatSz; // 48
    const img = new Uint8Array(totalSectors * sectorSize);

    // MBR partition 0: FAT32 LBA (0x0C)
    img[446 + 4] = 0x0c;
    writeU32Le(img, 446 + 8, partStartLba);
    writeU32Le(img, 446 + 12, totalSectors - partStartLba);
    img[510] = 0x55;
    img[511] = 0xaa;

    const vbrOff = partStartLba * sectorSize;
    img[vbrOff] = 0xeb;
    img[vbrOff + 1] = 0x58;
    img[vbrOff + 2] = 0x90;
    writeAscii(img, vbrOff + 3, 'MSDOS5.0');
    writeU16Le(img, vbrOff + 11, sectorSize);
    img[vbrOff + 13] = spc;
    writeU16Le(img, vbrOff + 14, reserved);
    img[vbrOff + 16] = 2; // numFATs
    writeU32Le(img, vbrOff + 32, totalSectors - partStartLba);
    writeU32Le(img, vbrOff + 36, fatSz);
    writeU32Le(img, vbrOff + 44, 2); // root cluster = 2
    writeAscii(img, vbrOff + 82, 'FAT32   ');
    img[vbrOff + 510] = 0x55;
    img[vbrOff + 511] = 0xaa;

    const clusterOff = (clus: number) => (partStartLba + fatHeapStart + (clus - 2) * spc) * sectorSize;
    const rootOff = clusterOff(2);

    // Entry 0 (active): NOTES.TXT with NTRes = 0x18 (both base and ext lowercase -> notes.txt)
    const notePayload = new TextEncoder().encode('Meeting notes text.');
    img.set(notePayload, clusterOff(3));
    writeAscii(img, rootOff + 0, 'NOTES   TXT');
    img[rootOff + 11] = 0x20;
    img[rootOff + 12] = 0x18;
    writeU16Le(img, rootOff + 26, 3);
    writeU32Le(img, rootOff + 28, notePayload.length);

    // Entry 1 (deleted $I without image ext): _I112233  (parsed regardless of 'photos' filter!)
    const iMeta = buildRecycleBinIV2('C:\\Users\\Travel\\sunset_jeju.jpg', 320);
    img.set(iMeta, clusterOff(4));
    img[rootOff + 32] = 0xe5;
    writeAscii(img, rootOff + 33, 'I112233    ');
    img[rootOff + 32 + 11] = 0x20;
    writeU16Le(img, rootOff + 32 + 26, 4);
    writeU32Le(img, rootOff + 32 + 28, iMeta.length);

    // Entry 2 (deleted $R photo): _R112233.JPG
    const jpgPayload = new Uint8Array(320).fill(0xaa);
    jpgPayload.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46], 0);
    jpgPayload[318] = 0xff;
    jpgPayload[319] = 0xd9;
    img.set(jpgPayload, clusterOff(5));
    img[rootOff + 64] = 0xe5;
    writeAscii(img, rootOff + 65, 'R112233 JPG');
    img[rootOff + 64 + 11] = 0x20;
    writeU16Le(img, rootOff + 64 + 26, 5);
    writeU32Le(img, rootOff + 64 + 28, jpgPayload.length);

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'FAT32 NTRes+Recycle' };

    // Filter 'all' checks active NTRes lowercase notes.txt
    const allRes = await scanDeletedFilesReal(target, { scanDepth: 'deep', includeUnallocatedCarving: false });
    const noteFile = allRes.files.find(f => f.name === 'notes.txt');
    assert.ok(noteFile, 'Expected NTRes lowercase restoration to notes.txt');

    // Filter 'photos' still parses _I112233 and restores _R112233.JPG -> sunset_jeju.jpg!
    const photoRes = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      fileFilterType: 'photos',
      includeUnallocatedCarving: false
    });
    const jeju = photoRes.files.find(f => f.name === 'sunset_jeju.jpg');
    assert.ok(jeju, 'Expected $Recycle.Bin photo paired even when filter=photos');
    assert.equal(jeju.path, '\\Users\\Travel\\sunset_jeju.jpg');
    assert.equal(jeju.recycleBinRecovered, true);
  });

  it('preserves original exFAT deleted subdirectory names without __Deleted_ prefix and correlates $Recycle.Bin', async () => {
    const sectorSize = 512;
    const spc = 2; // 1024B cluster
    const partStartLba = 64;
    const totalSectors = 1024;
    const fatOffsetSec = 24;
    const fatLenSec = 8;
    const heapSec = 40;
    const img = new Uint8Array(totalSectors * sectorSize);

    // MBR partition 0 -> exFAT (0x07)
    img[446 + 4] = 0x07;
    writeU32Le(img, 446 + 8, partStartLba);
    writeU32Le(img, 446 + 12, totalSectors - partStartLba);
    img[510] = 0x55;
    img[511] = 0xaa;

    const vbrOff = partStartLba * sectorSize;
    img[vbrOff] = 0xeb;
    img[vbrOff + 1] = 0x76;
    img[vbrOff + 2] = 0x90;
    writeAscii(img, vbrOff + 3, 'EXFAT   ');
    writeU64Le(img, vbrOff + 64, partStartLba);
    writeU64Le(img, vbrOff + 72, totalSectors - partStartLba);
    writeU32Le(img, vbrOff + 80, fatOffsetSec);
    writeU32Le(img, vbrOff + 84, fatLenSec);
    writeU32Le(img, vbrOff + 88, heapSec);
    writeU32Le(img, vbrOff + 92, 200);
    writeU32Le(img, vbrOff + 96, 2); // root cluster = 2
    img[vbrOff + 108] = 9; // 512B
    img[vbrOff + 109] = 1; // 2 sectors/cluster
    img[vbrOff + 510] = 0x55;
    img[vbrOff + 511] = 0xaa;

    const clusterOff = (clus: number) => (partStartLba + heapSec + (clus - 2) * spc) * sectorSize;
    const writeExfatEntrySet = (
      buf: Uint8Array,
      off: number,
      deleted: boolean,
      isDir: boolean,
      name: string,
      firstCluster: number,
      dataLen: number
    ): number => {
      buf[off] = deleted ? 0x05 : 0x85;
      buf[off + 1] = 2; // secondary count
      writeU16Le(buf, off + 4, isDir ? 0x0010 : 0x0020);
      const sOff = off + 32;
      buf[sOff] = deleted ? 0x40 : 0xc0;
      buf[sOff + 1] = 0x03; // NoFatChain
      buf[sOff + 3] = name.length;
      writeU32Le(buf, sOff + 20, firstCluster);
      writeU64Le(buf, sOff + 24, dataLen);
      const nOff = off + 64;
      buf[nOff] = deleted ? 0x41 : 0xc1;
      writeUtf16Le(buf, nOff + 2, name.slice(0, 15));
      return off + 96;
    };

    // Root cluster 2 -> deleted folder "Contracts" at cluster 3
    let rCur = clusterOff(2);
    rCur = writeExfatEntrySet(img, rCur, true, true, 'Contracts', 3, 1024);

    // Cluster 3 (deleted subdirectory) -> deleted file "nda_signed.pdf" at cluster 4
    const pdfPayload = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
    img.set(pdfPayload, clusterOff(4));
    let subCur = clusterOff(3);
    subCur = writeExfatEntrySet(img, subCur, true, false, 'nda_signed.pdf', 4, pdfPayload.length);

    // Also add $I / $R in root (cluster 5 & 6)
    const iMeta = buildRecycleBinIV2('D:\\Archive\\design_mock.png', 64);
    img.set(iMeta, clusterOff(5));
    const pngPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    img.set(pngPayload, clusterOff(6));
    rCur = writeExfatEntrySet(img, rCur, false, false, '$I556677.png', 5, iMeta.length);
    writeExfatEntrySet(img, rCur, true, false, '$R556677.png', 6, pngPayload.length);

    const res = await scanDeletedFilesReal(
      { kind: 'hex_buffer', bytes: img, label: 'exFAT Deleted Dir Image' },
      { scanDepth: 'deep', includeUnallocatedCarving: false }
    );
    assert.equal(res.detectedFilesystem, 'exFAT');
    const nda = res.files.find(f => f.name === 'nda_signed.pdf');
    assert.ok(nda, 'Expected nda_signed.pdf inside deleted exFAT subfolder');
    assert.equal(nda.path, '\\Contracts\\nda_signed.pdf');

    const mockPng = res.files.find(f => f.name === 'design_mock.png');
    assert.ok(mockPng, 'Expected exFAT $I/$R correlation to restore design_mock.png');
    assert.equal(mockPng.path, '\\Archive\\design_mock.png');
  });

  it('scans multi-block ext4 directories beyond block 0 and keeps active names intact over slack', async () => {
    const sectorSize = 512;
    const partStartLba = 64;
    const blockSize = 1024;
    const totalBlocks = 128;
    const img = new Uint8Array(partStartLba * sectorSize + totalBlocks * blockSize);

    // MBR partition 0 -> Linux ext4 (0x83)
    img[446 + 4] = 0x83;
    writeU32Le(img, 446 + 8, partStartLba);
    writeU32Le(img, 446 + 12, Math.floor((totalBlocks * blockSize) / sectorSize));
    img[510] = 0x55;
    img[511] = 0xaa;

    const partOff = partStartLba * sectorSize;
    // Superblock at block 1 (partOff + 1024)
    const sbOff = partOff + 1024;
    writeU32Le(img, sbOff + 0x00, 64); // inodes_count
    writeU32Le(img, sbOff + 0x04, totalBlocks);
    writeU32Le(img, sbOff + 0x14, 1); // first_data_block
    writeU32Le(img, sbOff + 0x18, 0); // blockSize = 1024
    writeU32Le(img, sbOff + 0x20, totalBlocks); // blocks_per_group
    writeU32Le(img, sbOff + 0x28, 64); // inodes_per_group
    writeU16Le(img, sbOff + 0x38, 0xef53);
    writeU16Le(img, sbOff + 0x58, 256); // inode_size

    // BGD at block 2
    const bgdOff = partOff + 2 * blockSize;
    writeU32Le(img, bgdOff + 0x00, 3); // block bitmap = blk 3
    writeU32Le(img, bgdOff + 0x08, 5); // inode table = blk 5 (blks 5..20)

    const writeExtentInode = (ino: number, mode: number, links: number, dtime: number, size: number, blkStart: number, blkLen: number) => {
      const inOff = partOff + 5 * blockSize + (ino - 1) * 256;
      writeU16Le(img, inOff + 0x00, mode);
      writeU32Le(img, inOff + 0x04, size);
      writeU32Le(img, inOff + 0x14, dtime);
      writeU16Le(img, inOff + 0x1a, links);
      const eh = inOff + 0x28;
      writeU16Le(img, eh + 0, 0xf30a);
      writeU16Le(img, eh + 2, 1);
      writeU16Le(img, eh + 6, 0);
      writeU16Le(img, eh + 12 + 4, blkLen);
      writeU16Le(img, eh + 12 + 6, 0);
      writeU32Le(img, eh + 12 + 8, blkStart);
    };

    const writeDirEnt = (buf: Uint8Array, pos: number, inode: number, recLen: number, fileType: number, name: string) => {
      writeU32Le(buf, pos, inode);
      writeU16Le(buf, pos + 4, recLen);
      buf[pos + 6] = name.length;
      buf[pos + 7] = fileType;
      writeAscii(buf, pos + 8, name);
    };

    // Root inode 2 spans TWO directory blocks: block 24 and block 25!
    writeExtentInode(2, 0x41ed, 2, 0, 2048, 24, 2);

    // Block 24: '.' + '..' + active file (inode 11, valid.txt) + filler spanning end of blk 24
    const blk24 = partOff + 24 * blockSize;
    writeDirEnt(img, blk24 + 0, 2, 12, 2, '.');
    writeDirEnt(img, blk24 + 12, 2, 12, 2, '..');
    // Active entry takes remaining 1000 bytes; plant a stale slack entry for inode 11 inside its slack to verify slack does NOT clobber active name!
    writeDirEnt(img, blk24 + 24, 11, blockSize - 24, 1, 'active_keep.txt');
    writeDirEnt(img, blk24 + 64, 11, 24, 1, 'stale_slack_wrong.txt');

    // Block 25 (2nd directory block!): deleted file inode 12 -> quarterly_ledger_2026.pdf
    const blk25 = partOff + 25 * blockSize;
    writeDirEnt(img, blk25 + 0, 12, blockSize, 1, 'quarterly_ledger_2026.pdf');

    const activePayload = new TextEncoder().encode('ACTIVE_KEEP_PAYLOAD');
    img.set(activePayload, partOff + 30 * blockSize);
    writeExtentInode(11, 0x81a4, 1, 0, activePayload.length, 30, 1);

    const pdfPayload = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
    img.set(pdfPayload, partOff + 31 * blockSize);
    writeExtentInode(12, 0x81a4, 0, 1767000000, pdfPayload.length, 31, 1);

    const res = await scanDeletedFilesReal(
      { kind: 'hex_buffer', bytes: img, label: 'ext4 Multi-Block Dir Image' },
      { scanDepth: 'deep', includeUnallocatedCarving: false }
    );
    assert.equal(res.detectedFilesystem, 'ext4');

    const deletedLedger = res.files.find(f => f.name === 'quarterly_ledger_2026.pdf');
    assert.ok(deletedLedger, 'Expected filename from 2nd block of multi-block ext4 directory');
    assert.equal(deletedLedger.entryStatus, 'deleted');

    const activeKeep = res.files.find(f => f.name === 'active_keep.txt');
    assert.ok(activeKeep, 'Expected active filename preserved instead of slack overwrite');
  });

  it('decodes NTFS $UsnJrnl:$J USN_RECORD_V3 to restore deleted Win32 filenames', async () => {
    const sectorSize = 512;
    const spc = 8;
    const clusterSize = sectorSize * spc; // 4096
    const partStartLba = 64;
    const totalSectors = 2048;
    const img = new Uint8Array(totalSectors * sectorSize);

    img[446 + 4] = 0x07;
    writeU32Le(img, 446 + 8, partStartLba);
    writeU32Le(img, 446 + 12, totalSectors - partStartLba);
    img[510] = 0x55;
    img[511] = 0xaa;

    const vbrOff = partStartLba * sectorSize;
    img[vbrOff] = 0xeb;
    img[vbrOff + 1] = 0x52;
    img[vbrOff + 2] = 0x90;
    writeAscii(img, vbrOff + 3, 'NTFS    ');
    writeU16Le(img, vbrOff + 11, sectorSize);
    img[vbrOff + 13] = spc;
    writeU64Le(img, vbrOff + 40, totalSectors - partStartLba - 1);
    writeU64Le(img, vbrOff + 48, 4); // $MFT LCN 4
    writeU64Le(img, vbrOff + 56, 4);
    img[vbrOff + 0x40] = 0xf6; // 1024B MFT records
    img[vbrOff + 510] = 0x55;
    img[vbrOff + 511] = 0xaa;

    const makeFnAttr = (parentRec: number, size: number, ns: number, name: string): Uint8Array => {
      const cLen = 66 + name.length * 2;
      const tot = (24 + cLen + 7) & ~7;
      const a = new Uint8Array(tot);
      writeU32Le(a, 0, 0x30);
      writeU32Le(a, 4, tot);
      writeU32Le(a, 16, cLen);
      writeU16Le(a, 20, 24);
      writeU64Le(a, 24, parentRec);
      writeU64Le(a, 24 + 48, size);
      a[24 + 64] = name.length;
      a[24 + 65] = ns;
      writeUtf16Le(a, 24 + 66, name);
      return a;
    };

    const makeNrData = (size: number, runs: number[], streamName?: string): Uint8Array => {
      const nameBytesLen = streamName ? streamName.length * 2 : 0;
      const runOff = (64 + nameBytesLen + 7) & ~7;
      const tot = (runOff + runs.length + 1 + 7) & ~7;
      const a = new Uint8Array(tot);
      writeU32Le(a, 0, 0x80);
      writeU32Le(a, 4, tot);
      a[8] = 1;
      if (streamName) {
        a[9] = streamName.length;
        writeU16Le(a, 10, 64);
        writeUtf16Le(a, 64, streamName);
      }
      writeU16Le(a, 32, runOff);
      writeU64Le(a, 40, size);
      writeU64Le(a, 48, size);
      a.set(runs, runOff);
      return a;
    };

    const makeMftRec = (num: number, flags: number, attrs: Uint8Array[]): Uint8Array => {
      const rec = new Uint8Array(1024);
      writeAscii(rec, 0, 'FILE');
      writeU16Le(rec, 4, 48);
      writeU16Le(rec, 6, 3);
      writeU16Le(rec, 20, 56);
      writeU16Le(rec, 22, flags);
      writeU32Le(rec, 44, num);
      let cur = 56;
      for (const a of attrs) {
        rec.set(a, cur);
        cur += a.length;
      }
      writeU32Le(rec, cur, 0xffffffff);
      writeU32Le(rec, 24, cur + 4);
      writeU32Le(rec, 28, 1024);
      return rec;
    };

    const mftBase = vbrOff + 4 * clusterSize;
    img.set(makeMftRec(0, 0x01, [makeFnAttr(5, 32768, 3, '$MFT'), makeNrData(32768, [0x11, 0x08, 0x04])]), mftBase);
    img.set(makeMftRec(5, 0x03, [makeFnAttr(5, 0, 3, '.')]), mftBase + 5 * 1024);
    img.set(makeMftRec(24, 0x03, [makeFnAttr(5, 0, 3, 'Projects')]), mftBase + 24 * 1024);

    // Record 11: $UsnJrnl with $J stream at LCN 14 (1 cluster)
    img.set(
      makeMftRec(11, 0x01, [makeFnAttr(5, 0, 3, '$UsnJrnl'), makeNrData(clusterSize, [0x11, 0x01, 0x0e], '$J')]),
      mftBase + 11 * 1024
    );

    // Record 25: deleted file whose $MFT has only a DOS 8.3 short alias inside \Projects,
    // while USN_RECORD_V3 in LCN 14 has the real Win32 long filename!
    const pdfPayload = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
    img.set(pdfPayload, vbrOff + 16 * clusterSize);
    img.set(
      makeMftRec(25, 0x00, [
        makeFnAttr(24, pdfPayload.length, 2, 'TAXAUD~1.PDF'),
        makeNrData(pdfPayload.length, [0x11, 0x01, 0x10])
      ]),
      mftBase + 25 * 1024
    );

    // Populate USN_RECORD_V3 at LCN 14
    const usnOff = vbrOff + 14 * clusterSize;
    const usnName = 'Tax_Audit_Final_2026.pdf';
    const usnRecLen = (76 + usnName.length * 2 + 7) & ~7;
    writeU32Le(img, usnOff + 0, usnRecLen);
    writeU16Le(img, usnOff + 4, 3); // MajorVersion = 3
    writeU16Le(img, usnOff + 6, 0); // MinorVersion = 0
    writeU32Le(img, usnOff + 8, 25); // FileReferenceNumber (16 bytes) -> MFT #25
    writeU32Le(img, usnOff + 24, 24); // ParentFileReferenceNumber (16 bytes) -> \Projects (#24)
    writeU64Le(img, usnOff + 48, 133800000000000000); // Timestamp (offset 0x30)
    writeU32Le(img, usnOff + 56, 0x00000200); // USN_REASON_FILE_DELETE (offset 0x38)
    writeU16Le(img, usnOff + 72, usnName.length * 2); // FileNameLength
    writeU16Le(img, usnOff + 74, 76); // FileNameOffset
    writeUtf16Le(img, usnOff + 76, usnName);

    const res = await scanDeletedFilesReal(
      { kind: 'hex_buffer', bytes: img, label: 'NTFS USN_RECORD_V3 Image' },
      { scanDepth: 'deep', includeUnallocatedCarving: false, includeJournalAnalysis: true }
    );
    assert.equal(res.detectedFilesystem, 'NTFS');
    const taxFile = res.files.find(f => f.name === usnName);
    assert.ok(taxFile, 'Expected USN_RECORD_V3 to upgrade TAXAUD~1.PDF to Tax_Audit_Final_2026.pdf');
    assert.equal(taxFile.path, '\\Projects\\Tax_Audit_Final_2026.pdf');
    assert.ok((taxFile.journalSource || '').includes('$UsnJrnl'));
    assert.ok(taxFile.deletedTimestampIso?.startsWith('2024-12-'), `Expected decoded USN_RECORD_V3 timestamp, got ${taxFile.deletedTimestampIso}`);
  });
});
