/**
 * @file binaryPartitionAndEncryption.test.ts
 * @brief Binary tests for GPT Primary + Backup CRC32 partition recovery, MBR patch round-trip,
 *        and BitLocker (-FVE-FS-) / LUKS volume detection & carve/recovery exclusion guards.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  crc32IeeePartition,
  detectVbrBootInfo,
  parsePartitionTableFromRawBytes
} from '../src/utils/partitionParser';
import {
  buildMbrRecoveryPatchSector,
  RawMediaTarget,
  scanDeletedFilesReal,
  scanLostPartitionsReal,
  scanSignatureCarvingReal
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

function writeBasicDataTypeGuid(buf: Uint8Array, off: number): void {
  // EBD0A0A2-B9E5-4433-87C0-68B6B72699C7 in mixed-endian GPT byte order
  const raw = [
    0xa2, 0xa0, 0xd0, 0xeb, 0xe5, 0xb9, 0x33, 0x44,
    0x87, 0xc0, 0x68, 0xb6, 0xb7, 0x26, 0x99, 0xc7
  ];
  buf.set(raw, off);
}

function buildValidGptDiskImage(): Uint8Array {
  const sectorSize = 512;
  const totalSectors = 4096; // 2 MiB
  const img = new Uint8Array(totalSectors * sectorSize);

  // Protective MBR at LBA 0
  img[446 + 4] = 0xee;
  writeU32Le(img, 446 + 8, 1);
  writeU32Le(img, 446 + 12, totalSectors - 1);
  img[510] = 0x55;
  img[511] = 0xaa;

  // Entry array: 128 * 128 = 16384 bytes (32 sectors)
  const entries = new Uint8Array(128 * 128);
  // Partition 0: LBA 100..2099 (Basic Data NTFS)
  writeBasicDataTypeGuid(entries, 0);
  entries.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], 16);
  writeU64Le(entries, 32, 100);
  writeU64Le(entries, 40, 2099);
  writeUtf16Le(entries, 56, 'ArchiveData');

  const entriesCrc = crc32IeeePartition(entries);

  const buildGptHdr = (myLba: number, altLba: number, partEntryLba: number): Uint8Array => {
    const hdr = new Uint8Array(sectorSize);
    writeAscii(hdr, 0, 'EFI PART');
    writeU32Le(hdr, 8, 0x00010000);
    writeU32Le(hdr, 12, 92);
    writeU64Le(hdr, 24, myLba);
    writeU64Le(hdr, 32, altLba);
    writeU64Le(hdr, 40, 34);
    writeU64Le(hdr, 48, totalSectors - 34);
    hdr.set([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0, 0xb0, 0xc0, 0xd0, 0xe0, 0xf0, 0x01], 56);
    writeU64Le(hdr, 72, partEntryLba);
    writeU32Le(hdr, 80, 128);
    writeU32Le(hdr, 84, 128);
    writeU32Le(hdr, 88, entriesCrc);
    const hdrCrc = crc32IeeePartition(hdr.subarray(0, 92));
    writeU32Le(hdr, 16, hdrCrc);
    return hdr;
  };

  // Primary GPT: header at LBA 1, entries at LBA 2..33
  img.set(buildGptHdr(1, totalSectors - 1, 2), 1 * sectorSize);
  img.set(entries, 2 * sectorSize);

  // Backup GPT: entries at totalSectors - 33, header at totalSectors - 1
  img.set(entries, (totalSectors - 33) * sectorSize);
  img.set(buildGptHdr(totalSectors - 1, 1, totalSectors - 33), (totalSectors - 1) * sectorSize);

  // Stamp NTFS VBR at partition start LBA 100
  const vbrOff = 100 * sectorSize;
  img[vbrOff] = 0xeb;
  img[vbrOff + 1] = 0x52;
  img[vbrOff + 2] = 0x90;
  writeAscii(img, vbrOff + 3, 'NTFS    ');
  writeU16Le(img, vbrOff + 11, 512);
  img[vbrOff + 13] = 8;
  writeU64Le(img, vbrOff + 40, 1999);
  img[vbrOff + 510] = 0x55;
  img[vbrOff + 511] = 0xaa;

  return img;
}

describe('GPT Backup CRC32, MBR Patch & Encrypted Volume Guards', () => {
  it('validates Primary GPT CRC32 and falls back to Backup GPT when Primary is corrupted', async () => {
    const validImg = buildValidGptDiskImage();
    const resValid = await scanLostPartitionsReal(
      { kind: 'hex_buffer', bytes: validImg, label: 'Valid GPT Image' },
      undefined,
      undefined,
      undefined,
      undefined,
      { depth: 'deep', includeBackupGpt: true, includeMultiFsSuperblocks: false, includeFullDiskScan: false }
    );

    assert.equal(resValid.gptHeaderCrcValid, true);
    assert.equal(resValid.gptEntriesCrcValid, true);
    const pArchive = resValid.partitions.find(p => p.startLba === 100 && p.scheme === 'GPT');
    assert.ok(pArchive, 'Expected Primary GPT partition ArchiveData at LBA 100');
    assert.equal(pArchive.volumeLabel, 'ArchiveData');
    assert.equal(pArchive.vbrValid, true);

    // Corrupt Primary GPT signature + entries
    const damagedImg = validImg.slice();
    writeAscii(damagedImg, 1 * 512, 'BAD!PART');
    damagedImg.fill(0, 2 * 512, 3 * 512);

    const resRecovered = await scanLostPartitionsReal(
      { kind: 'hex_buffer', bytes: damagedImg, label: 'Corrupted Primary GPT Image' },
      undefined,
      undefined,
      undefined,
      undefined,
      { depth: 'deep', includeBackupGpt: true, includeMultiFsSuperblocks: false, includeFullDiskScan: false }
    );

    assert.equal(resRecovered.backupGptVerified, true);
    assert.equal(resRecovered.backupGptHeaderCrcValid, true);
    assert.equal(resRecovered.backupGptEntriesCrcValid, true);
    assert.ok((resRecovered.backupGptRecoveredCount ?? 0) >= 1);
    const restoredPart = resRecovered.partitions.find(p => p.startLba === 100 && p.recoveredFromBackupGpt);
    assert.ok(restoredPart, 'Expected ArchiveData partition to be recovered from Backup GPT');
    assert.equal(restoredPart.volumeLabel, 'ArchiveData');
  });

  it('builds a valid 512-byte MBR recovery patch sector that round-trips cleanly', () => {
    const sector = buildMbrRecoveryPatchSector([
      {
        index: 1,
        scheme: 'MBR',
        typeName: 'NTFS',
        typeCodeOrGuid: '0x07',
        filesystem: 'NTFS',
        startLba: 2048,
        endLba: 2048 + 4096 - 1,
        sectorCount: 4096,
        sizeGb: 0.002,
        sizeFormatted: '2.00 MB',
        is4kAligned: true,
        vbrValid: true,
        status: 'Healthy'
      }
    ]);

    assert.equal(sector.length, 512);
    assert.equal(sector[510], 0x55);
    assert.equal(sector[511], 0xaa);
    const parsed = parsePartitionTableFromRawBytes(Array.from(sector), 512);
    assert.equal(parsed.scheme, 'MBR');
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].startLba, 2048);
    assert.equal(parsed.entries[0].sectorCount, 4096);
  });

  it('detects BitLocker & LUKS headers and excludes encrypted spans from carving and deleted scan', async () => {
    const sectorSize = 512;
    const totalSectors = 1024;
    const img = new Uint8Array(totalSectors * sectorSize);

    // MBR Partition 1 (LBA 100..599): BitLocker (-FVE-FS-) with decoy PNG inside ciphertext
    img[446 + 4] = 0x07;
    writeU32Le(img, 446 + 8, 100);
    writeU32Le(img, 446 + 12, 500);
    // MBR Partition 2 (LBA 600..999): LUKS v1
    img[462 + 4] = 0x83;
    writeU32Le(img, 462 + 8, 600);
    writeU32Le(img, 462 + 12, 400);
    img[510] = 0x55;
    img[511] = 0xaa;

    // BitLocker VBR at LBA 100
    const blOff = 100 * sectorSize;
    img[blOff] = 0xeb;
    img[blOff + 1] = 0x58;
    img[blOff + 2] = 0x90;
    writeAscii(img, blOff + 3, '-FVE-FS-');
    writeU16Le(img, blOff + 11, 512);
    img[blOff + 13] = 8;
    img[blOff + 510] = 0x55;
    img[blOff + 511] = 0xaa;

    // Place decoy PNG signature inside BitLocker encrypted range (LBA 200)
    const decoyOff = 200 * sectorSize;
    img.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], decoyOff);
    img.set([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], decoyOff + 64);

    // LUKS v1 header at LBA 600: "LUKS\xba\xbe" + version 1 big-endian + "aes"
    const luksOff = 600 * sectorSize;
    img.set([0x4c, 0x55, 0x4b, 0x53, 0xba, 0xbe, 0x00, 0x01], luksOff);
    writeAscii(img, luksOff + 8, 'aes');

    const blInfo = detectVbrBootInfo(Array.from(img.subarray(blOff, blOff + 512)));
    assert.ok(blInfo);
    assert.ok(blInfo.filesystem.includes('BitLocker'));

    const target: RawMediaTarget = {
      kind: 'hex_buffer',
      bytes: img,
      label: 'Encrypted Mixed MBR Image'
    };

    const partRes = await scanLostPartitionsReal(target, undefined, undefined, undefined, undefined, {
      depth: 'deep',
      includeBackupGpt: false,
      includeMultiFsSuperblocks: true,
      includeFullDiskScan: false
    });
    assert.ok((partRes.encryptedVolumes?.length ?? 0) >= 2, 'Expected BitLocker and LUKS notices');
    assert.ok(partRes.encryptedVolumes!.some(v => v.kind === 'BitLocker' && v.startLba === 100));
    assert.ok(partRes.encryptedVolumes!.some(v => v.kind === 'LUKS' && v.startLba === 600));

    const carveRes = await scanSignatureCarvingReal(target, {
      fileFilterType: 'all',
      maxScanBytes: img.length
    });
    assert.ok((carveRes.encryptedVolumes?.length ?? 0) >= 2);
    const leakedCarves = carveRes.files.filter(f => f.startLba >= 100 && f.startLba <= 999);
    assert.equal(leakedCarves.length, 0, 'Encrypted LBA ranges must never yield carved ciphertext artifacts');

    const delRes = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      includeUnallocatedCarving: true
    });
    assert.ok((delRes.encryptedVolumes?.length ?? 0) >= 2);
    assert.equal(
      delRes.files.filter(f => f.startLba >= 100 && f.startLba <= 999).length,
      0,
      'Deleted scan should skip carving inside encrypted partitions'
    );
  });

  it('safely clamps malformed GPT entrySize (< 128 or huge u32) without out-of-bounds reads or OOM', () => {
    const buf = new Uint8Array(34 * 512);
    buf[446 + 4] = 0xee;
    writeU32Le(buf, 446 + 8, 1);
    writeU32Le(buf, 446 + 12, 33);
    buf[510] = 0x55;
    buf[511] = 0xaa;

    const gptOff = 512;
    writeAscii(buf, gptOff, 'EFI PART');
    writeU32Le(buf, gptOff + 12, 92);
    writeU32Le(buf, gptOff + 72, 2); // entryStartLba
    writeU32Le(buf, gptOff + 80, 128); // numEntries
    writeU32Le(buf, gptOff + 84, 0xffffffff); // corrupt entrySize

    const resHuge = parsePartitionTableFromRawBytes(Array.from(buf), 512);
    assert.equal(resHuge.scheme, 'GPT');
    assert.equal(resHuge.gptEntrySize, 4096);

    writeU32Le(buf, gptOff + 84, 4); // corrupt tiny entrySize (< 128)
    const resTiny = parsePartitionTableFromRawBytes(Array.from(buf), 512);
    assert.equal(resTiny.scheme, 'GPT');
    assert.equal(resTiny.gptEntrySize, 128);
  });
});
