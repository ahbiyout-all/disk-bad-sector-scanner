/**
 * @file binaryNtfsMft.test.ts
 * @brief Binary tests for NTFS $MFT USA fixups, $I30 INDX fixups, signed negative/positive
 *        Data Runs, Win32 vs DOS filename priority, and resident/non-resident file recovery.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyNtfsIndxUsaFixup,
  applyNtfsUsaFixup,
  decodeNtfsDataRuns,
  parseDetailedNtfsRecord,
  parseNtfsI30IndexNode,
  RawMediaTarget,
  scanDeletedFilesReal
} from '../src/utils/realRecoveryEngine';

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

function writeU64Le(buf: Uint8Array, off: number, val: number): void {
  const lo = val >>> 0;
  const hi = Math.floor(val / 4294967296) >>> 0;
  writeU32Le(buf, off, lo);
  writeU32Le(buf, off + 4, hi);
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

function makeMinimalPng(tag: string): Uint8Array {
  const tagBytes = new TextEncoder().encode(tag);
  const ihdrChunk = new Uint8Array([
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00,
    0x90, 0x77, 0x53, 0xde
  ]);
  const textChunkLen = tagBytes.length;
  const textChunk = new Uint8Array(12 + textChunkLen);
  textChunk[3] = textChunkLen & 0xff;
  writeAscii(textChunk, 4, 'tEXt');
  textChunk.set(tagBytes, 8);

  const iend = new Uint8Array([
    0x00, 0x00, 0x00, 0x00,
    0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82
  ]);

  const out = new Uint8Array(8 + ihdrChunk.length + textChunk.length + iend.length);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  out.set(ihdrChunk, 8);
  out.set(textChunk, 8 + ihdrChunk.length);
  out.set(iend, 8 + ihdrChunk.length + textChunk.length);
  return out;
}

function buildFileNameAttr(
  parentRec: number,
  fileSize: number,
  namespace: number,
  name: string,
  filetime = 133500000000000000
): Uint8Array {
  const contentLen = 66 + name.length * 2;
  const totalLen = (24 + contentLen + 7) & ~7;
  const attr = new Uint8Array(totalLen);
  writeU32Le(attr, 0, 0x30); // $FILE_NAME
  writeU32Le(attr, 4, totalLen);
  attr[8] = 0; // resident
  writeU32Le(attr, 16, contentLen);
  writeU16Le(attr, 20, 24);
  const c = 24;
  writeU64Le(attr, c + 0, parentRec);
  writeU64Le(attr, c + 8, filetime);
  writeU64Le(attr, c + 16, filetime);
  writeU64Le(attr, c + 24, filetime);
  writeU64Le(attr, c + 32, filetime);
  writeU64Le(attr, c + 40, fileSize);
  writeU64Le(attr, c + 48, fileSize);
  attr[c + 64] = name.length;
  attr[c + 65] = namespace;
  writeUtf16Le(attr, c + 66, name);
  return attr;
}

function buildResidentDataAttr(payload: Uint8Array): Uint8Array {
  const totalLen = (24 + payload.length + 7) & ~7;
  const attr = new Uint8Array(totalLen);
  writeU32Le(attr, 0, 0x80); // $DATA
  writeU32Le(attr, 4, totalLen);
  attr[8] = 0;
  writeU32Le(attr, 16, payload.length);
  writeU16Le(attr, 20, 24);
  attr.set(payload, 24);
  return attr;
}

function buildNonResidentDataAttr(realSize: number, encodedRuns: Uint8Array): Uint8Array {
  const runOff = 64;
  const totalLen = (runOff + encodedRuns.length + 1 + 7) & ~7;
  const attr = new Uint8Array(totalLen);
  writeU32Le(attr, 0, 0x80);
  writeU32Le(attr, 4, totalLen);
  attr[8] = 1; // non-resident
  writeU16Le(attr, 32, runOff);
  writeU64Le(attr, 40, realSize);
  writeU64Le(attr, 48, realSize);
  attr.set(encodedRuns, runOff);
  attr[runOff + encodedRuns.length] = 0x00; // run terminator
  return attr;
}

function buildMftRecord(
  recordNumber: number,
  flags: number,
  attrs: Uint8Array[],
  usn = 0x1234
): Uint8Array {
  const rec = new Uint8Array(1024);
  writeAscii(rec, 0, 'FILE');
  const usaOff = 48;
  writeU16Le(rec, 4, usaOff);
  writeU16Le(rec, 6, 3); // USN + 2 sector fixups (1024B)
  const firstAttrOff = 56;
  writeU16Le(rec, 20, firstAttrOff);
  writeU16Le(rec, 22, flags);
  writeU32Le(rec, 44, recordNumber);

  let cursor = firstAttrOff;
  for (const attr of attrs) {
    rec.set(attr, cursor);
    cursor += attr.length;
  }
  writeU32Le(rec, cursor, 0xffffffff);
  writeU32Le(rec, 24, cursor + 4);
  writeU32Le(rec, 28, 1024);

  // Apply USA protection: move bytes at sector ends [510..511] and [1022..1023] into USA array
  writeU16Le(rec, usaOff, usn);
  rec[usaOff + 2] = rec[510];
  rec[usaOff + 3] = rec[511];
  rec[usaOff + 4] = rec[1022];
  rec[usaOff + 5] = rec[1023];
  writeU16Le(rec, 510, usn);
  writeU16Le(rec, 1022, usn);
  return rec;
}

describe('NTFS $MFT / $I30 / Data Runs Binary Engine', () => {
  it('restores sector tail bytes via USA fixup and rejects corrupted headers', () => {
    const orig = buildMftRecord(24, 0x01, [
      buildFileNameAttr(5, 16, 1, 'hello.txt'),
      buildResidentDataAttr(new TextEncoder().encode('OK'))
    ], 0xabcd);
    // Stamp known sentinel bytes across sector 1 boundary (offset 510..511) inside USA array
    orig[50] = 0x55;
    orig[51] = 0xaa;

    const ok = applyNtfsUsaFixup(orig);
    assert.equal(ok, true);
    assert.equal(orig[510], 0x55);
    assert.equal(orig[511], 0xaa);

    const bad = new Uint8Array(1024);
    assert.equal(applyNtfsUsaFixup(bad), false);
  });

  it('decodes NTFS signed variable-length Data Runs including negative delta seeks', () => {
    // Run 1: len=1 byte (2 clusters), off=1 byte (+20 -> LCN 20): header 0x11, 0x02, 0x14
    // Run 2: len=1 byte (1 cluster), off=1 byte (-5  -> LCN 15): header 0x11, 0x01, 0xfb
    // End: 0x00
    const rawRuns = new Uint8Array([0x11, 0x02, 0x14, 0x11, 0x01, 0xfb, 0x00]);
    const decoded = decodeNtfsDataRuns(rawRuns, 0, rawRuns.length);

    assert.equal(decoded.length, 2);
    assert.deepEqual(decoded[0], { lcnStart: 20, clusterCount: 2, vcnStart: 0 });
    assert.deepEqual(decoded[1], { lcnStart: 15, clusterCount: 1, vcnStart: 2 });
  });

  it('parses $I30 INDX blocks after INDX USA fixup including slack entries', () => {
    const indx = new Uint8Array(4096);
    writeAscii(indx, 0, 'INDX');
    const usaOff = 40;
    writeU16Le(indx, 4, usaOff);
    writeU16Le(indx, 6, 9);
    writeU16Le(indx, usaOff, 0x7777);

    // Node header at offset 24
    const nodeHdr = 24;
    const firstEntryRel = 32; // relative to nodeHdr -> offset 56
    const entryOff = nodeHdr + firstEntryRel;
    const fnPayload = buildFileNameAttr(5, 4096, 1, 'slack_report.pdf').subarray(24);
    const entryLen = (16 + fnPayload.length + 7) & ~7;
    writeU64Le(indx, entryOff, 42); // mftRef = 42
    writeU16Le(indx, entryOff + 8, entryLen);
    writeU16Le(indx, entryOff + 10, fnPayload.length);
    writeU32Le(indx, entryOff + 12, 0);
    indx.set(fnPayload, entryOff + 16);

    // Terminator entry immediately after
    const termOff = entryOff + entryLen;
    writeU16Le(indx, termOff + 8, 16);
    writeU32Le(indx, termOff + 12, 0x02); // last entry flag

    writeU32Le(indx, nodeHdr, firstEntryRel);
    writeU32Le(indx, nodeHdr + 4, termOff + 16 - nodeHdr);
    writeU32Le(indx, nodeHdr + 8, 4096 - nodeHdr);

    assert.equal(applyNtfsIndxUsaFixup(indx), true);
    const entries = parseNtfsI30IndexNode(indx, nodeHdr, indx.length, true);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].mftRef, 42);
    assert.equal(entries[0].fileName, 'slack_report.pdf');
    assert.equal(entries[0].fileSizeBytes, 4096);
  });

  it('recovers deleted resident, Win32-prioritized, and negative-delta fragmented NTFS files from disk image', async () => {
    const sectorSize = 512;
    const spc = 8; // 4096 bytes / cluster
    const clusterSize = sectorSize * spc;
    const partStartLba = 64;
    const totalSectors = 2048; // 1 MiB image
    const img = new Uint8Array(totalSectors * sectorSize);

    // MBR partition #0 -> NTFS (0x07), starts at LBA 64
    const p0 = 446;
    img[p0 + 4] = 0x07;
    writeU32Le(img, p0 + 8, partStartLba);
    writeU32Le(img, p0 + 12, totalSectors - partStartLba);
    img[510] = 0x55;
    img[511] = 0xaa;

    // NTFS VBR at partStartLba
    const vbrOff = partStartLba * sectorSize;
    img[vbrOff] = 0xeb;
    img[vbrOff + 1] = 0x52;
    img[vbrOff + 2] = 0x90;
    writeAscii(img, vbrOff + 3, 'NTFS    ');
    writeU16Le(img, vbrOff + 11, sectorSize);
    img[vbrOff + 13] = spc;
    writeU64Le(img, vbrOff + 40, totalSectors - partStartLba - 1);
    writeU64Le(img, vbrOff + 48, 4); // $MFT starts at LCN 4
    writeU64Le(img, vbrOff + 56, 8); // $MFTMirr
    img[vbrOff + 0x40] = 0xf6; // -10 => 1024 byte MFT records
    img[vbrOff + 510] = 0x55;
    img[vbrOff + 511] = 0xaa;

    const mftBaseOff = vbrOff + 4 * clusterSize;

    // Record 0 ($MFT): non-resident cover of 8 clusters at LCN 4 (up to 32 records)
    const mft0 = buildMftRecord(0, 0x01, [
      buildFileNameAttr(5, 32768, 3, '$MFT'),
      buildNonResidentDataAttr(32768, new Uint8Array([0x11, 0x08, 0x04]))
    ]);
    img.set(mft0, mftBaseOff + 0 * 1024);

    // Record 5 (Root Directory)
    const mft5 = buildMftRecord(5, 0x03, [
      buildFileNameAttr(5, 0, 3, '.')
    ]);
    img.set(mft5, mftBaseOff + 5 * 1024);

    // Record 24: Deleted resident text file
    const residentPayload = new TextEncoder().encode('NTFS_RESIDENT_DELETED_DATA_VERIFY_2026');
    const mft24 = buildMftRecord(24, 0x00, [
      buildFileNameAttr(5, residentPayload.length, 1, 'secret_note.txt'),
      buildResidentDataAttr(residentPayload)
    ]);
    img.set(mft24, mftBaseOff + 24 * 1024);

    // Record 25: Deleted non-resident PNG with DOS alias first, Win32 long name second
    const pngBytes = makeMinimalPng('Title\0ntfs_photo');
    // Put PNG bytes at LCN 12
    img.set(pngBytes, vbrOff + 12 * clusterSize);
    const mft25 = buildMftRecord(25, 0x00, [
      buildFileNameAttr(5, pngBytes.length, 2, 'VACATI~1.PNG'),
      buildFileNameAttr(5, pngBytes.length, 1, 'vacation_highres.png'),
      buildNonResidentDataAttr(pngBytes.length, new Uint8Array([0x11, 0x01, 0x0c])) // 1 cluster at LCN 12
    ]);
    img.set(mft25, mftBaseOff + 25 * 1024);

    // Record 26: Deleted fragmented PDF across LCN 22 (1 cluster) + LCN 18 (1 cluster via delta -4)
    const pdfPart1 = new TextEncoder().encode('%PDF-1.7\n%');
    const pdfChunk1 = new Uint8Array(clusterSize).fill(0x20);
    pdfChunk1.set(pdfPart1, 0);
    const pdfTail = new TextEncoder().encode('\n1 0 obj<<>>endobj\n%%EOF\n');
    const pdfTotalSize = clusterSize + pdfTail.length;
    img.set(pdfChunk1, vbrOff + 22 * clusterSize);
    img.set(pdfTail, vbrOff + 18 * clusterSize);

    // Data run: 1 cluster @ LCN 22 (0x16), then 1 cluster @ delta -4 (0xfc) -> LCN 18
    const mft26 = buildMftRecord(26, 0x00, [
      buildFileNameAttr(5, pdfTotalSize, 1, 'fragmented_contract.pdf'),
      buildNonResidentDataAttr(pdfTotalSize, new Uint8Array([0x11, 0x01, 0x16, 0x11, 0x01, 0xfc]))
    ]);
    img.set(mft26, mftBaseOff + 26 * 1024);

    // Sanity check direct parser on MFT 26
    const parsed26 = parseDetailedNtfsRecord(img.subarray(mftBaseOff + 26 * 1024, mftBaseOff + 27 * 1024), 26);
    assert.ok(parsed26);
    assert.equal(parsed26.inUse, false);
    assert.equal(parsed26.dataRuns.length, 2);
    assert.equal(parsed26.dataRuns[0].lcnStart, 22);
    assert.equal(parsed26.dataRuns[1].lcnStart, 18);

    const target: RawMediaTarget = {
      kind: 'hex_buffer',
      bytes: img,
      label: 'Synthetic NTFS Binary Image'
    };

    const res = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      includeUnallocatedCarving: false
    });

    assert.equal(res.detectedFilesystem, 'NTFS');

    const resNote = res.files.find(f => f.name === 'secret_note.txt');
    assert.ok(resNote, 'Expected resident deleted secret_note.txt');
    assert.equal(resNote.entryStatus, 'deleted');
    assert.deepEqual(await resNote.extractPayload(), residentPayload);

    const resPng = res.files.find(f => f.name === 'vacation_highres.png');
    assert.ok(resPng, 'Expected Win32 filename vacation_highres.png instead of DOS alias VACATI~1.PNG');
    assert.equal(resPng.entryStatus, 'deleted');
    assert.deepEqual(await resPng.extractPayload(), pngBytes);

    const resPdf = res.files.find(f => f.name === 'fragmented_contract.pdf');
    assert.ok(resPdf, 'Expected fragmented negative-delta deleted PDF');
    assert.equal(resPdf.entryStatus, 'deleted');
    assert.equal(resPdf.isFragmented, true);
    assert.equal(resPdf.fragmentCount, 2);
    const extractedPdf = await resPdf.extractPayload();
    assert.equal(extractedPdf.length, pdfTotalSize);
    const pdfStr = new TextDecoder().decode(extractedPdf);
    assert.ok(pdfStr.startsWith('%PDF-1.7'));
    assert.ok(pdfStr.endsWith('%%EOF\n'));
  });
});
