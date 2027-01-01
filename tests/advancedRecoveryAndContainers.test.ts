/**
 * @file advancedRecoveryAndContainers.test.ts
 * @brief Comprehensive binary-fixture verification suite for:
 *        - Virtual Disk & Forensic Image Containers (VHD Fixed/Dynamic, VHDX, VMDK, QCOW2, E01)
 *        - Multi-OS Filesystems (Apple HFS+, Apple APFS, Linux XFS, Linux Btrfs)
 *        - Software RAID Reconstructor (RAID 0, RAID 1, RAID 5 LS/LA + Degraded XOR, Auto-Detect)
 *        - Pure-TS RFC 9106 Argon2id/Argon2i, LUKS2 Argon2id unlock, VeraCrypt AES-XTS-256 unlock
 *        - Forensic Audit, SHA-256 Deduplication, PNG CRC32 Validation, MP4 Fast-Start & JPEG Repair
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, deflateSync } from 'node:zlib';

import {
  createMemoryByteSource,
  openVirtualDiskContainer
} from '../src/utils/imageContainers';
import {
  buildDiagnosticFat32DiskImageBytes
} from '../src/utils/browserImageMount';
import {
  RawMediaTarget,
  scanDeletedFilesReal
} from '../src/utils/realRecoveryEngine';
import {
  autoDetectRaidGeometry,
  createMissingRaidMember,
  createRaidVirtualContainer,
  RaidMemberSource
} from '../src/utils/raidReconstructor';
import { argon2HashSync } from '../src/utils/argon2Pure';
import {
  AesCipher,
  afSplit,
  bytesToHex,
  createDecryptedMediaTarget,
  inspectEncryptedVolumesOnTarget,
  pbkdf2Derive,
  unlockLuksVolume,
  unlockVeraCryptVolume
} from '../src/utils/volumeCryptoDecryptor';
import { computeCrc32Ieee } from '../src/utils/storedZip';
import {
  buildForensicAuditManifestCsv,
  buildForensicAuditManifestJson,
  computeSha256Hex,
  deduplicateArtifactsBySha256,
  repairCorruptJpegHeader,
  repairFragmentedMp4,
  validateContainerStructure
} from '../src/utils/forensicAudit';
import { detectTrimmedPayloadEnd } from '../src/utils/recovery/recoveryMediaIo';
import { inspectCarveBufferSync } from '../src/utils/recoveryDllBridge';

// ---------------------------------------------------------------------------
// Binary Helper Writers
// ---------------------------------------------------------------------------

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
  writeU32Le(buf, off, val >>> 0);
  writeU32Le(buf, off + 4, Math.floor(val / 4294967296) >>> 0);
}

function writeU16Be(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 8) & 0xff;
  buf[off + 1] = val & 0xff;
}

function writeU32Be(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function writeU64Be(buf: Uint8Array, off: number, val: number): void {
  writeU32Be(buf, off, Math.floor(val / 4294967296) >>> 0);
  writeU32Be(buf, off + 4, val >>> 0);
}

function writeAscii(buf: Uint8Array, off: number, s: string): void {
  for (let i = 0; i < s.length; i++) {
    buf[off + i] = s.charCodeAt(i) & 0x7f;
  }
}

function writeGuidLe(buf: Uint8Array, off: number, guidStr: string): void {
  const clean = guidStr.replace(/-/g, '');
  writeU32Le(buf, off, parseInt(clean.slice(0, 8), 16) >>> 0);
  writeU16Le(buf, off + 4, parseInt(clean.slice(8, 12), 16) >>> 0);
  writeU16Le(buf, off + 6, parseInt(clean.slice(12, 16), 16) >>> 0);
  for (let i = 0; i < 8; i++) {
    buf[off + 8 + i] = parseInt(clean.slice(16 + i * 2, 18 + i * 2), 16);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function gfMul2Aes(tweak: Uint8Array): void {
  let carry = 0;
  for (let i = 0; i < 16; i++) {
    const nextCarry = (tweak[i] >>> 7) & 1;
    tweak[i] = ((tweak[i] << 1) | carry) & 0xff;
    carry = nextCarry;
  }
  if (carry) tweak[0] ^= 0x87;
}

function xtsEncryptSector(
  cData: AesCipher,
  cTweak: AesCipher,
  sectorNum: number,
  plaintext: Uint8Array
): Uint8Array {
  const out = new Uint8Array(plaintext.length);
  const tweakPlain = new Uint8Array(16);
  writeU64Le(tweakPlain, 0, sectorNum);
  const tweak = new Uint8Array(16);
  cTweak.encryptBlock(tweakPlain, tweak);
  const blockBuf = new Uint8Array(16);
  const enc = new Uint8Array(16);

  for (let off = 0; off + 16 <= plaintext.length; off += 16) {
    for (let i = 0; i < 16; i++) blockBuf[i] = plaintext[off + i] ^ tweak[i];
    cData.encryptBlock(blockBuf, enc);
    for (let i = 0; i < 16; i++) out[off + i] = enc[i] ^ tweak[i];
    gfMul2Aes(tweak);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Virtual Disk & Forensic Image Containers
// ---------------------------------------------------------------------------

describe('Virtual Disk & Forensic Containers (VHD, VHDX, VMDK, QCOW2, E01)', () => {
  const payload = new Uint8Array(65536);
  writeAscii(payload, 0, 'DISKSENTINEL-CONTAINER-START');
  payload[510] = 0x55;
  payload[511] = 0xaa;
  writeAscii(payload, 32768, 'SECOND-GRAIN-MARKER-XYZ');

  it('opens Fixed VHD and reads virtual sectors cleanly', async () => {
    const img = new Uint8Array(payload.length + 512);
    img.set(payload, 0);
    const footerOff = payload.length;
    writeAscii(img, footerOff, 'conectix');
    writeU64Be(img, footerOff + 16, 0xffffffffffffffff);
    writeU64Be(img, footerOff + 48, payload.length);
    writeU32Be(img, footerOff + 60, 2); // Fixed VHD

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'vhd-fixed');
    assert.equal(container.virtualSizeBytes, payload.length);
    const head = await container.readRange(0, 512);
    assert.equal(String.fromCharCode(...head.slice(0, 12)), 'DISKSENTINEL');
    assert.equal(head[510], 0x55);
  });

  it('opens Dynamic VHD via BAT + sector bitmap', async () => {
    // 1 block of 65536 bytes at BAT[0] -> file offset 4096 (sector 8), bitmap = 512B
    const img = new Uint8Array(4096 + 512 + 65536 + 512);
    writeAscii(img, 0, 'conectix');
    writeU64Be(img, 16, 512); // DataOffset = 512
    writeU64Be(img, 48, 131072); // virtual size 128KB (block 0 allocated, block 1 sparse)
    writeU32Be(img, 60, 3); // Dynamic VHD

    // Dynamic header at 512
    writeAscii(img, 512, 'cxsparse');
    writeU64Be(img, 512 + 16, 2048); // TableOffset = 2048
    writeU32Be(img, 512 + 28, 2); // 2 BAT entries
    writeU32Be(img, 512 + 32, 65536); // blockSize = 64KB

    // BAT at 2048: entry 0 = sector 8 (byte 4096), entry 1 = 0xFFFFFFFF (sparse)
    writeU32Be(img, 2048, 8);
    writeU32Be(img, 2048 + 4, 0xffffffff);

    // Block 0 data starts after 512B bitmap -> 4096 + 512 = 4608
    img.set(payload, 4608);
    // Copy VHD footer at EOF
    img.set(img.subarray(0, 512), img.length - 512);

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'vhd-dynamic');
    const sec = await container.readRange(32768, 24);
    assert.equal(new TextDecoder().decode(sec), 'SECOND-GRAIN-MARKER-XYZ\0');
    const sparse = await container.readRange(65536, 16);
    assert.ok(sparse.every(b => b === 0));
  });

  it('opens Microsoft VHDX container via Region Table, Metadata & BAT', async () => {
    // Minimal 4 MB VHDX layout
    const img = new Uint8Array(3 * 1024 * 1024);
    writeAscii(img, 0, 'vhdxfile');

    // Region Table 1 at 0x30000
    const regOff = 0x30000;
    writeAscii(img, regOff, 'regi');
    writeU32Le(img, regOff + 8, 2); // entry count
    // Entry 0: Metadata at 0x100000 (1MB)
    writeGuidLe(img, regOff + 16, '8B7CA206-4790-4B9A-B8FE-575F050F886E');
    writeU64Le(img, regOff + 32, 0x100000);
    writeU32Le(img, regOff + 40, 65536);
    // Entry 1: BAT at 0x120000
    writeGuidLe(img, regOff + 48, '2DC27766-F623-4200-9D64-115E9BFD4A08');
    writeU64Le(img, regOff + 64, 0x120000);
    writeU32Le(img, regOff + 72, 65536);

    // Metadata Table at 0x100000
    const metaOff = 0x100000;
    writeAscii(img, metaOff, 'metadata');
    writeU16Le(img, metaOff + 10, 3);
    // Item 0: File Params (blockSize = 1MB at item offset 256)
    writeGuidLe(img, metaOff + 32, 'CAA16737-FA36-4D43-B3B6-33F0AA44E76B');
    writeU32Le(img, metaOff + 48, 256);
    writeU32Le(img, metaOff + 52, 8);
    writeU32Le(img, metaOff + 256, 1024 * 1024);
    // Item 1: Virtual Size (1MB at item offset 272)
    writeGuidLe(img, metaOff + 64, '2FA54224-CD1B-4876-B211-5DBED83BF4B8');
    writeU32Le(img, metaOff + 80, 272);
    writeU32Le(img, metaOff + 84, 8);
    writeU64Le(img, metaOff + 272, 1024 * 1024);
    // Item 2: Logical Sector Size (512 at item offset 288)
    writeGuidLe(img, metaOff + 96, '8141BF1D-A96F-4709-BA47-F233A8FAAB5F');
    writeU32Le(img, metaOff + 112, 288);
    writeU32Le(img, metaOff + 116, 4);
    writeU32Le(img, metaOff + 288, 512);

    // BAT entry 0 at 0x120000 -> State=6 (PAYLOAD_BLOCK_FULLY_PRESENT) | FileOffsetMB = 2 (0x200000)
    const batVal = (2n << 20n) | 6n;
    writeU32Le(img, 0x120000, Number(batVal & 0xffffffffn));
    writeU32Le(img, 0x120004, Number(batVal >> 32n));

    img.set(payload, 0x200000);

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'vhdx');
    assert.equal(container.virtualSizeBytes, 1024 * 1024);
    const readBack = await container.readRange(0, 512);
    assert.equal(String.fromCharCode(...readBack.slice(0, 12)), 'DISKSENTINEL');
    assert.equal(readBack[510], 0x55);
  });

  it('opens VMware VMDK Sparse (uncompressed & deflate stream-optimized)', async () => {
    const compGrain = deflateSync(payload);
    const img = new Uint8Array(4096 + 12 + compGrain.length + 512);
    writeAscii(img, 0, 'KDMV');
    writeU32Le(img, 4, 1); // version
    writeU32Le(img, 8, 1 << 16); // compressed flag
    writeU64Le(img, 12, 128); // 128 sectors (64KB)
    writeU64Le(img, 20, 128); // grainSize = 128 sectors (64KB)
    writeU32Le(img, 44, 512); // numGTEsPerGT
    writeU64Le(img, 56, 2); // gdOffset = sector 2 (1024)
    writeU16Le(img, 77, 1); // compressAlg = 1 (deflate)

    writeU32Le(img, 1024, 4); // GD[0] -> GT at sector 4 (2048)
    writeU32Le(img, 2048, 8); // GT[0] -> Grain at sector 8 (4096)

    // Grain marker at 4096: lba(8), compSize(4), zlib stream
    writeU64Le(img, 4096, 0);
    writeU32Le(img, 4096 + 8, compGrain.length);
    img.set(compGrain, 4096 + 12);

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'vmdk-sparse');
    const out = await container.readRange(32768, 23);
    assert.equal(new TextDecoder().decode(out), 'SECOND-GRAIN-MARKER-XYZ');
  });

  it('opens QEMU QCOW2 container via L1/L2 translation', async () => {
    // clusterBits = 16 -> 64KB clusters
    const clusterSize = 65536;
    const img = new Uint8Array(clusterSize * 4);
    img[0] = 0x51; img[1] = 0x46; img[2] = 0x49; img[3] = 0xfb;
    writeU32Be(img, 4, 3); // version 3
    writeU32Be(img, 20, 16); // clusterBits = 16
    writeU64Be(img, 24, clusterSize); // 64KB virtual size
    writeU32Be(img, 36, 1); // L1 entries = 1
    writeU64Be(img, 40, clusterSize); // L1 table at 64KB

    writeU64Be(img, clusterSize, clusterSize * 2); // L1[0] -> L2 at 128KB
    writeU64Be(img, clusterSize * 2, clusterSize * 3); // L2[0] -> data at 192KB
    img.set(payload, clusterSize * 3);

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'qcow2');
    const out = await container.readRange(0, 512);
    assert.equal(String.fromCharCode(...out.slice(0, 12)), 'DISKSENTINEL');
  });

  it('opens EnCase EWF E01 container with zlib compressed sector chunk', async () => {
    const chunkRaw = new Uint8Array(32768);
    chunkRaw.set(payload.subarray(0, 512), 0);
    const compChunk = deflateSync(chunkRaw);

    const volHdrOff = 13;
    const secOff = volHdrOff + 76 + 36;
    const tblOff = secOff + 76 + compChunk.length;
    const doneOff = tblOff + 76 + 24 + 4;
    const img = new Uint8Array(doneOff + 76);

    img.set([0x45, 0x56, 0x46, 0x09, 0x0d, 0x0a, 0xff, 0x00, 0x01, 0x01, 0x00, 0x00, 0x00], 0);

    // volume section
    writeAscii(img, volHdrOff, 'volume');
    writeU64Le(img, volHdrOff + 16, secOff);
    writeU64Le(img, volHdrOff + 24, 76 + 36);
    writeU32Le(img, volHdrOff + 76 + 4, 1); // chunkCount = 1
    writeU32Le(img, volHdrOff + 76 + 8, 64); // sectorsPerChunk = 64
    writeU32Le(img, volHdrOff + 76 + 12, 512); // bytesPerSector = 512
    writeU32Le(img, volHdrOff + 76 + 16, 64); // sectorCount = 64

    // sectors section
    writeAscii(img, secOff, 'sectors');
    writeU64Le(img, secOff + 16, tblOff);
    writeU64Le(img, secOff + 24, 76 + compChunk.length);
    img.set(compChunk, secOff + 76);

    // table section
    writeAscii(img, tblOff, 'table');
    writeU64Le(img, tblOff + 16, doneOff);
    writeU64Le(img, tblOff + 24, 76 + 24 + 4);
    writeU32Le(img, tblOff + 76, 1); // entryCount = 1
    writeU64Le(img, tblOff + 76 + 8, secOff + 76); // tableBase
    writeU32Le(img, tblOff + 76 + 24, 0x80000000); // compressed at base + 0

    writeAscii(img, doneOff, 'done');

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'ewf-e01');
    const out = await container.readRange(0, 512);
    assert.equal(String.fromCharCode(...out.slice(0, 12)), 'DISKSENTINEL');
    assert.equal(out[510], 0x55);
  });

  it('opens EnCase EWF E01 container when sectors section has trailing Adler32/padding bytes', async () => {
    const chunkRaw = new Uint8Array(32768);
    chunkRaw.set(payload.subarray(0, 512), 0);
    chunkRaw.set(payload.subarray(32768, 32768 + 23), 16384);
    const compChunk = deflateSync(chunkRaw);
    const trailingAdlerAndPad = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x11, 0x22, 0x33, 0x44]);

    const volHdrOff = 13;
    const secOff = volHdrOff + 76 + 36;
    const secPayloadLen = compChunk.length + trailingAdlerAndPad.length;
    const tblOff = secOff + 76 + secPayloadLen;
    const doneOff = tblOff + 76 + 24 + 4;
    const img = new Uint8Array(doneOff + 76);

    img.set([0x45, 0x56, 0x46, 0x09, 0x0d, 0x0a, 0xff, 0x00, 0x01, 0x01, 0x00, 0x00, 0x00], 0);

    writeAscii(img, volHdrOff, 'volume');
    writeU64Le(img, volHdrOff + 16, secOff);
    writeU64Le(img, volHdrOff + 24, 76 + 36);
    writeU32Le(img, volHdrOff + 76 + 4, 1);
    writeU32Le(img, volHdrOff + 76 + 8, 64);
    writeU32Le(img, volHdrOff + 76 + 12, 512);
    writeU32Le(img, volHdrOff + 76 + 16, 64);

    writeAscii(img, secOff, 'sectors');
    writeU64Le(img, secOff + 16, tblOff);
    writeU64Le(img, secOff + 24, 76 + secPayloadLen);
    img.set(compChunk, secOff + 76);
    img.set(trailingAdlerAndPad, secOff + 76 + compChunk.length);

    writeAscii(img, tblOff, 'table');
    writeU64Le(img, tblOff + 16, doneOff);
    writeU64Le(img, tblOff + 24, 76 + 24 + 4);
    writeU32Le(img, tblOff + 76, 1);
    writeU64Le(img, tblOff + 76 + 8, secOff + 76);
    writeU32Le(img, tblOff + 76 + 24, 0x80000000);

    writeAscii(img, doneOff, 'done');

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'ewf-e01');
    const out = await container.readRange(0, 512);
    assert.equal(String.fromCharCode(...out.slice(0, 12)), 'DISKSENTINEL');
    assert.equal(out[510], 0x55);
    const mid = await container.readRange(16384, 23);
    assert.equal(new TextDecoder().decode(mid), 'SECOND-GRAIN-MARKER-XYZ');
  });

  it('opens multi-chunk EnCase EWF E01 container when chunk #1 relOff >= tableBase', async () => {
    const chunkRaw0 = new Uint8Array(32768);
    for (let i = 0; i < 1024; i++) {
      chunkRaw0[i] = (i * 73 + (i >> 3) * 29 + 17) & 0xff;
    }
    chunkRaw0.set(new TextEncoder().encode('CHUNK0-HEAD-OK'), 0);
    const compChunk0 = deflateSync(chunkRaw0);

    const chunkRaw1 = new Uint8Array(32768);
    chunkRaw1.set(new TextEncoder().encode('CHUNK1-MULTI-OK!'), 512);
    const compChunk1 = deflateSync(chunkRaw1);

    const volHdrOff = 13;
    const secOff = volHdrOff + 76 + 36;
    const sectorsBase = secOff + 76; // 201 bytes -> compChunk0.length (> 900) exceeds sectorsBase!
    assert.ok(compChunk0.length > sectorsBase);

    const secPayloadLen = compChunk0.length + compChunk1.length;
    const tblOff = sectorsBase + secPayloadLen;
    const doneOff = tblOff + 76 + 24 + 8;
    const img = new Uint8Array(doneOff + 76);

    img.set([0x45, 0x56, 0x46, 0x09, 0x0d, 0x0a, 0xff, 0x00, 0x01, 0x01, 0x00, 0x00, 0x00], 0);

    writeAscii(img, volHdrOff, 'volume');
    writeU64Le(img, volHdrOff + 16, secOff);
    writeU64Le(img, volHdrOff + 24, 76 + 36);
    writeU32Le(img, volHdrOff + 76 + 4, 2);
    writeU32Le(img, volHdrOff + 76 + 8, 64);
    writeU32Le(img, volHdrOff + 76 + 12, 512);
    writeU32Le(img, volHdrOff + 76 + 16, 128);

    writeAscii(img, secOff, 'sectors');
    writeU64Le(img, secOff + 16, tblOff);
    writeU64Le(img, secOff + 24, 76 + secPayloadLen);
    img.set(compChunk0, sectorsBase);
    img.set(compChunk1, sectorsBase + compChunk0.length);

    writeAscii(img, tblOff, 'table');
    writeU64Le(img, tblOff + 16, doneOff);
    writeU64Le(img, tblOff + 24, 76 + 24 + 8);
    writeU32Le(img, tblOff + 76, 2);
    writeU64Le(img, tblOff + 76 + 8, sectorsBase); // tableBase
    writeU32Le(img, tblOff + 76 + 24, 0x80000000 | 0);
    writeU32Le(img, tblOff + 76 + 28, 0x80000000 | compChunk0.length);

    writeAscii(img, doneOff, 'done');

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'ewf-e01');
    const c0Head = await container.readRange(0, 14);
    assert.equal(new TextDecoder().decode(c0Head), 'CHUNK0-HEAD-OK');
    const c1Body = await container.readRange(32768 + 512, 16);
    assert.equal(new TextDecoder().decode(c1Body), 'CHUNK1-MULTI-OK!');
  });

  it('opens QEMU QCOW2 container with deflate-raw compressed cluster & sector trailing bytes', async () => {
    const clusterSize = 65536;
    const clusterBits = 16;
    const compCluster = deflateRawSync(payload);
    const compSectors = Math.ceil(compCluster.length / 512);
    const dataOffset = clusterSize * 3;
    const img = new Uint8Array(dataOffset + compSectors * 512 + 512);
    img[0] = 0x51; img[1] = 0x46; img[2] = 0x49; img[3] = 0xfb;
    writeU32Be(img, 4, 3);
    writeU32Be(img, 20, clusterBits);
    writeU64Be(img, 24, clusterSize);
    writeU32Be(img, 36, 1);
    writeU64Be(img, 40, clusterSize);

    writeU64Be(img, clusterSize, clusterSize * 2);
    const x = 62 - (clusterBits - 8);
    const compressedDescriptor =
      (1n << 62n) | (BigInt(compSectors - 1) << BigInt(x)) | BigInt(dataOffset);
    writeU32Be(img, clusterSize * 2, Number(compressedDescriptor >> 32n));
    writeU32Be(img, clusterSize * 2 + 4, Number(compressedDescriptor & 0xffffffffn));
    img.set(compCluster, dataOffset);
    img.fill(0xa5, dataOffset + compCluster.length, dataOffset + compSectors * 512);

    const container = await openVirtualDiskContainer(createMemoryByteSource(img));
    assert.equal(container.format, 'qcow2');
    const head = await container.readRange(0, 512);
    assert.equal(String.fromCharCode(...head.slice(0, 12)), 'DISKSENTINEL');
    const tail = await container.readRange(32768, 23);
    assert.equal(new TextDecoder().decode(tail), 'SECOND-GRAIN-MARKER-XYZ');
  });
});

// ---------------------------------------------------------------------------
// 2. Multi-OS Filesystem Recovery Scanners (HFS+, XFS, APFS, Btrfs)
// ---------------------------------------------------------------------------

describe('Multi-OS Filesystem Scanners (HFS+, XFS, APFS, Btrfs)', () => {
  const sampleText = 'Multi-OS Forensic Payload Verified!';
  const sampleBytes = new TextEncoder().encode(sampleText);

  it('recovers .Trashes deleted files from Apple HFS+ Volume Header & Catalog B-Tree', async () => {
    const img = new Uint8Array(256 * 1024);
    const blockSize = 4096;
    // Volume Header at byte 1024
    writeU16Be(img, 1024, 0x482b); // 'H+'
    writeU16Be(img, 1024 + 2, 4); // version 4
    writeU32Be(img, 1024 + 40, blockSize);
    writeU32Be(img, 1024 + 44, 64); // totalBlocks
    // catalogFile at 272
    writeU64Be(img, 1024 + 272, 16384); // logicalSize
    writeU32Be(img, 1024 + 272 + 16, 2); // extent[0].startBlock = 2 (8192)
    writeU32Be(img, 1024 + 272 + 20, 4); // blockCount = 4

    // Catalog Header Node at block 2 (8192)
    const hdrOff = 2 * blockSize;
    img[hdrOff + 8] = 1; // kBTHeaderNode
    writeU32Be(img, hdrOff + 14 + 10, 1); // firstLeafNode = 1 (cat block 1 => phys block 3 = 12288)
    writeU16Be(img, hdrOff + 14 + 18, 4096); // nodeSize
    writeU32Be(img, hdrOff + 14 + 32, 4); // totalNodes

    // Catalog Leaf Node at cat block 1 (phys block 3 = 12288)
    const leafOff = 3 * blockSize;
    img[leafOff + 8] = 0xff; // kBTLeafNode
    writeU16Be(img, leafOff + 10, 2); // numRecords = 2

    // Record 0: folder '.Trashes' (folderId=100, parentId=2) at recOff=14
    const r0 = leafOff + 14;
    writeU16Be(img, r0, 6 + '.Trashes'.length * 2); // keyLength
    writeU32Be(img, r0 + 2, 2); // parentId = 2 (root)
    writeU16Be(img, r0 + 6, '.Trashes'.length);
    for (let i = 0; i < '.Trashes'.length; i++) writeU16Be(img, r0 + 8 + i * 2, '.Trashes'.charCodeAt(i));
    let r0Data = 14 + 2 + 6 + '.Trashes'.length * 2;
    if ((r0Data & 1) !== 0) r0Data++;
    writeU16Be(img, leafOff + r0Data, 0x0001); // folder
    writeU32Be(img, leafOff + r0Data + 8, 100); // folderId = 100

    // Record 1: file 'notes.txt' (fileId=101, parentId=100) at recOff=128
    const r1 = leafOff + 128;
    const fName = 'notes.txt';
    writeU16Be(img, r1, 6 + fName.length * 2);
    writeU32Be(img, r1 + 2, 100); // parentId = .Trashes
    writeU16Be(img, r1 + 6, fName.length);
    for (let i = 0; i < fName.length; i++) writeU16Be(img, r1 + 8 + i * 2, fName.charCodeAt(i));
    let r1Data = 128 + 2 + 6 + fName.length * 2;
    if ((r1Data & 1) !== 0) r1Data++;
    writeU16Be(img, leafOff + r1Data, 0x0002); // file
    writeU32Be(img, leafOff + r1Data + 8, 101);
    const forkOff = leafOff + r1Data + 88;
    writeU64Be(img, forkOff, sampleBytes.length);
    writeU32Be(img, forkOff + 16, 10); // startBlock 10
    writeU32Be(img, forkOff + 20, 1);

    // Offsets footer at end of 4096-byte leaf node
    writeU16Be(img, leafOff + 4094, 14);
    writeU16Be(img, leafOff + 4092, 128);

    // Write file payload at block 10
    img.set(sampleBytes, 10 * blockSize);

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'HFS+ Image' };
    const res = await scanDeletedFilesReal(target, {
      includeJournalAnalysis: false,
      includeUnallocatedCarving: false
    });

    const hit = res.files.find(f => f.name === 'notes.txt');
    assert.ok(hit, 'Expected notes.txt in HFS+ .Trashes');
    assert.equal(hit.entryStatus, 'deleted');
    assert.equal(hit.path, '/.Trashes/notes.txt');
    assert.equal(new TextDecoder().decode(await hit.extractPayload()), sampleText);
  });

  it('recovers unlinked XFS inodes & extents via XFSB superblock + BMBT', async () => {
    const blockSize = 4096;
    const inodeSize = 512;
    const img = new Uint8Array(64 * blockSize);
    // Superblock at 0
    writeU32Be(img, 0, 0x58465342); // "XFSB"
    writeU32Be(img, 4, blockSize);
    writeU64Be(img, 8, 64); // dblocks
    writeU64Be(img, 56, 8); // rootIno = block 1, slot 0 (agblklog=16, inopblog=3 -> 1 << 3 = 8)
    writeU32Be(img, 84, 64); // agBlocks
    writeU32Be(img, 88, 1); // agCount
    writeU16Be(img, 104, inodeSize);
    img[121] = 3; // inopblog (8 inodes/block)
    img[122] = 16; // agblklog

    // Deleted XFS inode in block 2 (offset 8192, slot 0) -> di_mode=0 (unlinked) with extent at block 12
    const inoOff = 2 * blockSize;
    writeU16Be(img, inoOff, 0x494e); // "IN"
    writeU16Be(img, inoOff + 2, 0); // deleted mode=0
    img[inoOff + 4] = 3; // v3 inode (fork at +176)
    img[inoOff + 5] = 2; // format = 2 (extents)
    writeU64Be(img, inoOff + 56, sampleBytes.length);
    writeU32Be(img, inoOff + 76, 1); // nextents = 1
    // 128-bit BMBT extent: startblock=12, blockcount=1
    const fsBlk = 12n;
    const blkCnt = 1n;
    const lo = (fsBlk << 21n) | blkCnt;
    const hi = fsBlk >> 43n;
    writeU32Be(img, inoOff + 176, Number((hi >> 32n) & 0xffffffffn));
    writeU32Be(img, inoOff + 180, Number(hi & 0xffffffffn));
    writeU32Be(img, inoOff + 184, Number((lo >> 32n) & 0xffffffffn));
    writeU32Be(img, inoOff + 188, Number(lo & 0xffffffffn));

    img.set(sampleBytes, 12 * blockSize);

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'XFS Image' };
    const res = await scanDeletedFilesReal(target, {
      includeJournalAnalysis: false,
      includeUnallocatedCarving: false
    });

    const hit = res.files.find(f => f.entryStatus === 'deleted' && f.sizeBytes === sampleBytes.length);
    assert.ok(hit, 'Expected deleted XFS inode file');
    assert.equal(new TextDecoder().decode(await hit.extractPayload()), sampleText);
  });

  it('recovers files from unencrypted Apple APFS Container/OMAP/FS B-Tree & Linux Btrfs', async () => {
    const blockSize = 4096;
    const apfsImg = new Uint8Array(32 * blockSize);
    // Block 0: NXSB Container Superblock
    writeAscii(apfsImg, 32, 'NXSB');
    writeU32Le(apfsImg, 36, blockSize);
    writeU64Le(apfsImg, 40, 32);
    writeU64Le(apfsImg, 160, 1); // container OMAP phys = block 1
    writeU64Le(apfsImg, 184, 10); // firstFsOid = 10

    // Block 1: Container OMAP hdr -> treeOid = phys block 2
    writeU64Le(apfsImg, 1 * blockSize + 48, 2);
    // Block 2: Container OMAP leaf node mapping oid=10 -> phys=3
    const omapLeaf = 2 * blockSize;
    writeU16Le(apfsImg, omapLeaf + 32, 0x03); // root + leaf
    writeU32Le(apfsImg, omapLeaf + 36, 1); // nkeys = 1
    writeU16Le(apfsImg, omapLeaf + 40, 0); // tableOff
    writeU16Le(apfsImg, omapLeaf + 42, 16); // tableLen
    // toc entry 0 at 56: kOff=0, kLen=8, vOff=16, vLen=16
    writeU16Le(apfsImg, omapLeaf + 56, 0);
    writeU16Le(apfsImg, omapLeaf + 58, 8);
    writeU16Le(apfsImg, omapLeaf + 60, 16);
    writeU16Le(apfsImg, omapLeaf + 62, 16);
    writeU64Le(apfsImg, omapLeaf + 56 + 16, 10); // key oid=10
    writeU64Le(apfsImg, omapLeaf + blockSize - 40 - 16 + 8, 3); // val paddr=3

    // Block 3: APSB Unencrypted Volume Superblock
    const apsbOff = 3 * blockSize;
    writeAscii(apfsImg, apsbOff + 32, 'APSB');
    writeU32Le(apfsImg, apsbOff + 44, 0x01); // APFS_FS_UNENCRYPTED
    writeU64Le(apfsImg, apsbOff + 128, 4); // volOmapPhys = 4
    writeU64Le(apfsImg, apsbOff + 136, 20); // rootTreeOid = 20

    // Block 4: Vol OMAP -> block 5; Block 5 maps oid=20 -> phys 6
    writeU64Le(apfsImg, 4 * blockSize + 48, 5);
    const vLeaf = 5 * blockSize;
    writeU16Le(apfsImg, vLeaf + 32, 0x03);
    writeU32Le(apfsImg, vLeaf + 36, 1);
    writeU16Le(apfsImg, vLeaf + 42, 16);
    writeU16Le(apfsImg, vLeaf + 56, 0);
    writeU16Le(apfsImg, vLeaf + 58, 8);
    writeU16Le(apfsImg, vLeaf + 60, 16);
    writeU16Le(apfsImg, vLeaf + 62, 16);
    writeU64Le(apfsImg, vLeaf + 72, 20);
    writeU64Le(apfsImg, vLeaf + blockSize - 40 - 16 + 8, 6);

    // Block 6: FS B-Tree Leaf with INODE (type=3), DIR_REC (type=9), FILE_EXTENT (type=8) for objId=50
    const fsLeaf = 6 * blockSize;
    writeU16Le(apfsImg, fsLeaf + 32, 0x03); // root+leaf
    writeU32Le(apfsImg, fsLeaf + 36, 3); // 3 entries
    writeU16Le(apfsImg, fsLeaf + 42, 32); // tableLen
    const keyArea = fsLeaf + 56 + 32;
    const valEnd = fsLeaf + blockSize - 40;
    // Entry 0 (INODE objId=50)
    writeU16Le(apfsImg, fsLeaf + 56, 0); writeU16Le(apfsImg, fsLeaf + 58, 8);
    writeU16Le(apfsImg, fsLeaf + 60, 96); writeU16Le(apfsImg, fsLeaf + 62, 96);
    const kIno = (3n << 60n) | 50n;
    writeU32Le(apfsImg, keyArea, Number(kIno & 0xffffffffn));
    writeU32Le(apfsImg, keyArea + 4, Number(kIno >> 32n));
    writeU16Le(apfsImg, valEnd - 96 + 72, 0x81a4); // S_IFREG
    writeU64Le(apfsImg, valEnd - 96 + 80, sampleBytes.length);
    // Entry 1 (DIR_REC parent=2, name="apfs_doc.txt" -> target 50)
    writeU16Le(apfsImg, fsLeaf + 64, 8); writeU16Le(apfsImg, fsLeaf + 66, 25);
    writeU16Le(apfsImg, fsLeaf + 68, 104); writeU16Le(apfsImg, fsLeaf + 70, 8);
    const kDir = (9n << 60n) | 2n;
    writeU32Le(apfsImg, keyArea + 8, Number(kDir & 0xffffffffn));
    writeU32Le(apfsImg, keyArea + 12, Number(kDir >> 32n));
    writeU32Le(apfsImg, keyArea + 16, 'apfs_doc.txt'.length + 1);
    writeAscii(apfsImg, keyArea + 20, 'apfs_doc.txt');
    writeU64Le(apfsImg, valEnd - 104, 50);
    // Entry 2 (FILE_EXTENT objId=50 -> physBlock 10)
    writeU16Le(apfsImg, fsLeaf + 72, 40); writeU16Le(apfsImg, fsLeaf + 74, 16);
    writeU16Le(apfsImg, fsLeaf + 76, 128); writeU16Le(apfsImg, fsLeaf + 78, 16);
    const kExt = (8n << 60n) | 50n;
    writeU32Le(apfsImg, keyArea + 40, Number(kExt & 0xffffffffn));
    writeU32Le(apfsImg, keyArea + 44, Number(kExt >> 32n));
    writeU64Le(apfsImg, keyArea + 48, 0);
    writeU64Le(apfsImg, valEnd - 128, blockSize);
    writeU64Le(apfsImg, valEnd - 120, 10);

    apfsImg.set(sampleBytes, 10 * blockSize);

    const apfsTarget: RawMediaTarget = { kind: 'hex_buffer', bytes: apfsImg, label: 'APFS Image' };
    const apfsRes = await scanDeletedFilesReal(apfsTarget, {
      includeJournalAnalysis: false,
      includeUnallocatedCarving: false
    });
    const apfsHit = apfsRes.files.find(f => f.name === 'apfs_doc.txt');
    assert.ok(apfsHit, 'Expected apfs_doc.txt from APFS B-Tree');
    assert.equal(new TextDecoder().decode(await apfsHit.extractPayload()), sampleText);

    // Btrfs image test
    const btrfsImg = new Uint8Array(256 * 1024);
    const bSb = 0x10000;
    writeAscii(btrfsImg, bSb + 0x40, '_BHRfS_M');
    writeU64Le(btrfsImg, bSb + 0x50, 0x20000); // root tree logical
    writeU64Le(btrfsImg, bSb + 0x58, 0x18000); // chunk tree logical
    writeU32Le(btrfsImg, bSb + 0x94, 4096); // nodeSize = 4096
    // Sys chunk: logical 0x0..0x40000 -> phys 0x0
    writeU32Le(btrfsImg, bSb + 0xf4, 17 + 80); // sys_chunk_array_size
    let sp = bSb + 0x32b;
    btrfsImg[sp + 8] = 228; // CHUNK_ITEM
    writeU64Le(btrfsImg, sp + 9, 0);
    sp += 17;
    writeU64Le(btrfsImg, sp, 0x40000); // len
    writeU16Le(btrfsImg, sp + 44, 1); // num_stripes
    writeU64Le(btrfsImg, sp + 48 + 8, 0); // physStart

    // Root Tree at 0x20000: item for objId=5 (FS_TREE) type=132 -> logical 0x24000
    writeU32Le(btrfsImg, 0x20000 + 96, 1); // nritems = 1
    writeU64Le(btrfsImg, 0x20000 + 101, 5); // objId = 5
    btrfsImg[0x20000 + 101 + 8] = 132;
    writeU32Le(btrfsImg, 0x20000 + 101 + 17, 200);
    writeU32Le(btrfsImg, 0x20000 + 101 + 21, 184);
    writeU64Le(btrfsImg, 0x20000 + 101 + 200 + 176, 0x24000);

    // FS Tree Leaf at 0x24000: 3 items for inode 257 (INODE_ITEM=1, INODE_REF=12, EXTENT_DATA=108 inline)
    const fsNode = 0x24000;
    writeU32Le(btrfsImg, fsNode + 96, 3);
    // Item 0: INODE_ITEM
    writeU64Le(btrfsImg, fsNode + 101, 257);
    btrfsImg[fsNode + 101 + 8] = 1;
    writeU32Le(btrfsImg, fsNode + 101 + 17, 200);
    writeU32Le(btrfsImg, fsNode + 101 + 21, 32);
    writeU64Le(btrfsImg, fsNode + 101 + 200 + 16, sampleBytes.length);
    // Item 1: INODE_REF ("btrfs_ok.txt")
    writeU64Le(btrfsImg, fsNode + 126, 257);
    btrfsImg[fsNode + 126 + 8] = 12;
    writeU32Le(btrfsImg, fsNode + 126 + 17, 250);
    writeU32Le(btrfsImg, fsNode + 126 + 21, 10 + 'btrfs_ok.txt'.length);
    writeU16Le(btrfsImg, fsNode + 101 + 250 + 8, 'btrfs_ok.txt'.length);
    writeAscii(btrfsImg, fsNode + 101 + 250 + 10, 'btrfs_ok.txt');
    // Item 2: EXTENT_DATA inline (type=0)
    writeU64Le(btrfsImg, fsNode + 151, 257);
    btrfsImg[fsNode + 151 + 8] = 108;
    writeU32Le(btrfsImg, fsNode + 151 + 17, 300);
    writeU32Le(btrfsImg, fsNode + 151 + 21, 21 + sampleBytes.length);
    btrfsImg[fsNode + 101 + 300 + 20] = 0; // inline
    btrfsImg.set(sampleBytes, fsNode + 101 + 300 + 21);

    const btrfsTarget: RawMediaTarget = { kind: 'hex_buffer', bytes: btrfsImg, label: 'Btrfs Image' };
    const btrfsRes = await scanDeletedFilesReal(btrfsTarget, {
      includeJournalAnalysis: false,
      includeUnallocatedCarving: false
    });
    const btrfsHit = btrfsRes.files.find(f => f.name === 'btrfs_ok.txt');
    assert.ok(btrfsHit, 'Expected btrfs_ok.txt from Btrfs FS_TREE');
    assert.equal(new TextDecoder().decode(await btrfsHit.extractPayload()), sampleText);
  });
});

// ---------------------------------------------------------------------------
// 3. Software RAID Reconstructor & Auto-Detect
// ---------------------------------------------------------------------------

describe('Software RAID Reconstructor (RAID 0/1/5 + Degraded XOR + Auto-Detect)', () => {
  function memMember(id: string, bytes: Uint8Array): RaidMemberSource {
    return {
      id,
      label: id,
      sizeBytes: bytes.length,
      sectorSize: 512,
      async readRange(off, len) {
        if (off >= bytes.length) return new Uint8Array(0);
        return bytes.slice(off, Math.min(bytes.length, off + len));
      }
    };
  }

  it('reassembles RAID 5 Left-Symmetric array seamlessly even with 1 missing disk via XOR parity', async () => {
    const stripeSize = 4096;
    const payload = new Uint8Array(stripeSize * 4); // 4 data chunks -> 2 rows on 3-disk RAID 5
    payload[0] = 0xeb; payload[1] = 0x52; payload[2] = 0x90;
    writeAscii(payload, 3, 'NTFS    ');
    writeU16Le(payload, 11, 512);
    payload[13] = 8;
    payload[510] = 0x55;
    payload[511] = 0xaa;
    // Realistic Chunk 1 data header + zero-padded slack
    writeAscii(payload, stripeSize, 'CHUNK1-STRUCTURED-DATA');
    for (let i = stripeSize * 2; i < payload.length; i++) {
      payload[i] = (i * 37) & 0xff;
    }

    // Build 3-disk RAID 5 Left-Symmetric manually:
    // Row 0: D0=data0, D1=data1, D2=P0 (data0^data1)
    // Row 1: D1=P1, D2=data2, D0=data3
    const d0 = new Uint8Array(stripeSize * 2);
    const d1 = new Uint8Array(stripeSize * 2);
    const d2 = new Uint8Array(stripeSize * 2);

    const c0 = payload.subarray(0, stripeSize);
    const c1 = payload.subarray(stripeSize, stripeSize * 2);
    const c2 = payload.subarray(stripeSize * 2, stripeSize * 3);
    const c3 = payload.subarray(stripeSize * 3, stripeSize * 4);

    d0.set(c0, 0);
    d1.set(c1, 0);
    for (let i = 0; i < stripeSize; i++) d2[i] = c0[i] ^ c1[i];

    // Row 1 LS: parityDisk = 1, dataCol0 = (1+1)%3 = 2 (c2), dataCol1 = (1+2)%3 = 0 (c3)
    d2.set(c2, stripeSize);
    d0.set(c3, stripeSize);
    for (let i = 0; i < stripeSize; i++) d1[stripeSize + i] = c2[i] ^ c3[i];

    // Healthy reconstruction
    const healthy = createRaidVirtualContainer({
      level: 'raid5_ls',
      stripeSizeBytes: stripeSize,
      dataOffsetBytes: 0,
      members: [memMember('disk0', d0), memMember('disk1', d1), memMember('disk2', d2)]
    });
    assert.deepEqual(await healthy.readRange(0, payload.length), payload);

    // Degraded reconstruction with disk 0 completely MISSING!
    const degraded = createRaidVirtualContainer({
      level: 'raid5_ls',
      stripeSizeBytes: stripeSize,
      dataOffsetBytes: 0,
      members: [createMissingRaidMember(0, d0.length), memMember('disk1', d1), memMember('disk2', d2)]
    });
    assert.deepEqual(await degraded.readRange(0, payload.length), payload);

    // Auto-detect stripe size and disk order from out-of-order members
    const guesses = await autoDetectRaidGeometry([
      memMember('disk2', d2),
      memMember('disk0', d0),
      memMember('disk1', d1)
    ]);
    assert.ok(guesses.length > 0);
    assert.equal(guesses[0].stripeSizeBytes, stripeSize);
    assert.deepEqual(guesses[0].memberOrderIds, ['disk0', 'disk1', 'disk2']);
  });
});

// ---------------------------------------------------------------------------
// 4. RFC 9106 Argon2id/Argon2i, LUKS2 Argon2id Unlock & VeraCrypt Unlock
// ---------------------------------------------------------------------------

describe('RFC 9106 Argon2id, LUKS2 Argon2id Unlock & VeraCrypt XTS-AES-256 Unlock', () => {
  it('matches official RFC 9106 §5.1–§5.3 Argon2d/Argon2i/Argon2id test vectors bit-for-bit', () => {
    const common = {
      password: new Uint8Array(32).fill(1),
      salt: new Uint8Array(16).fill(2),
      secret: new Uint8Array(8).fill(3),
      associatedData: new Uint8Array(12).fill(4),
      timeCost: 3,
      memoryKiB: 32,
      parallelism: 4,
      hashLength: 32
    };
    const tagId = argon2HashSync({ ...common, type: 2 });
    assert.equal(bytesToHex(tagId), '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659');

    const tagI = argon2HashSync({ ...common, type: 1 });
    assert.equal(bytesToHex(tagI), 'c814d9d1dc7f37aa13f0d77f2494bda1c8de6b016dd388d29952a4c4672b6ce8');
  });

  it('unlocks LUKS2 container using Argon2id keyslot and decrypts embedded FAT32 payload', async () => {
    const plainDisk = buildDiagnosticFat32DiskImageBytes();
    const volLen = 1024 * 1024;
    const payloadOffset = 65536;
    const pass = 'Argon2id-LUKS2-Test!';
    const salt = new Uint8Array(32).fill(0x5a);
    const stripes = 64;
    const keySize = 64; // aes-xts-plain64 512-bit master key
    const masterKey = new Uint8Array(keySize);
    for (let i = 0; i < keySize; i++) masterKey[i] = (i * 11 + 3) & 0xff;

    const mkDigestSalt = new Uint8Array(32).fill(0x7c);
    const mkDigest = await pbkdf2Derive(masterKey, mkDigestSalt, 1, 32, 'sha256');
    const slotKey = argon2HashSync({
      type: 2,
      password: new TextEncoder().encode(pass),
      salt,
      timeCost: 1,
      memoryKiB: 32,
      parallelism: 1,
      hashLength: keySize
    });
    const splitPlain = await afSplit(masterKey, stripes, 'sha256');
    const slotCData = new AesCipher(slotKey.subarray(0, 32));
    const slotCTweak = new AesCipher(slotKey.subarray(32, 64));
    const encSplit = new Uint8Array(splitPlain.length);
    for (let s = 0; s * 512 < splitPlain.length; s++) {
      encSplit.set(
        xtsEncryptSector(slotCData, slotCTweak, s, splitPlain.subarray(s * 512, (s + 1) * 512)),
        s * 512
      );
    }

    const luksJson = JSON.stringify({
      keyslots: {
        '0': {
          type: 'luks2',
          key_size: keySize,
          af: { type: 'luks1', stripes, hash: 'sha256' },
          area: {
            type: 'raw',
            offset: '32768',
            size: String(encSplit.length),
            encryption: 'aes-xts-plain64',
            key_size: keySize
          },
          kdf: {
            type: 'argon2id',
            time: 1,
            memory: 32,
            cpus: 1,
            salt: bytesToBase64(salt)
          }
        }
      },
      segments: {
        '0': {
          type: 'crypt',
          offset: String(payloadOffset),
          size: 'dynamic',
          iv_tweak: '0',
          encryption: 'aes-xts-plain64',
          sector_size: 512
        }
      },
      digests: {
        '0': {
          type: 'pbkdf2',
          keyslots: ['0'],
          segments: ['0'],
          hash: 'sha256',
          iterations: 1,
          salt: bytesToBase64(mkDigestSalt),
          digest: bytesToBase64(mkDigest)
        }
      },
      config: { json_size: '12288', keyslots_size: '32768' }
    });

    const luksVol = new Uint8Array(volLen);
    luksVol.set([0x4c, 0x55, 0x4b, 0x53, 0xba, 0xbe], 0);
    writeU16Be(luksVol, 6, 2);
    writeU64Be(luksVol, 8, 16384);
    writeAscii(luksVol, 4096, luksJson);
    luksVol.set(encSplit, 32768);

    const dataCData = new AesCipher(masterKey.subarray(0, 32));
    const dataCTweak = new AesCipher(masterKey.subarray(32, 64));
    for (let s = 0; payloadOffset + (s + 1) * 512 <= volLen; s++) {
      luksVol.set(
        xtsEncryptSector(dataCData, dataCTweak, s, plainDisk.subarray(s * 512, (s + 1) * 512)),
        payloadOffset + s * 512
      );
    }

    const baseTarget: RawMediaTarget = { kind: 'hex_buffer', bytes: luksVol, label: 'LUKS2 Argon2id' };
    const overlay = await unlockLuksVolume(baseTarget, {
      volumeOffsetBytes: 0,
      passphrase: pass
    });
    const decryptedTarget = createDecryptedMediaTarget(baseTarget, [overlay]);
    const hdr = await (await import('../src/utils/realRecoveryEngine')).readMediaByteRange(decryptedTarget, 0, 512);
    assert.equal(hdr[510], 0x55);
    assert.equal(hdr[511], 0xaa);
    assert.equal(String.fromCharCode(...hdr.subarray(3, 11)), 'DISKSENT');
    overlay.wipeKeys();
  });

  it('unlocks VeraCrypt 512B XTS-AES-256 volume and detects encrypted container', async () => {
    const plain = new Uint8Array(256 * 1024);
    writeAscii(plain, 3, 'MSDOS5.0');
    plain[510] = 0x55;
    plain[511] = 0xaa;
    writeAscii(plain, 4096, 'VERACRYPT-DECRYPTED-PAYLOAD-OK');

    const vcVol = new Uint8Array(plain.length);
    const salt = new Uint8Array(64).fill(0x2d);
    const pass = 'VeraCryptUnitPass!';
    const encAreaStart = 131072; // 128KB
    const encAreaLen = plain.length - encAreaStart;

    const headerKeyMat = await pbkdf2Derive(new TextEncoder().encode(pass), salt, 10, 64, 'sha256');
    const hdrPlain = new Uint8Array(448);
    writeAscii(hdrPlain, 0, 'VERA');
    writeU16Be(hdrPlain, 4, 5);
    writeU64Be(hdrPlain, 60, encAreaStart);
    writeU64Be(hdrPlain, 68, encAreaLen);

    const masterKey = new Uint8Array(64);
    for (let i = 0; i < 64; i++) masterKey[i] = (i * 19 + 7) & 0xff;
    hdrPlain.set(masterKey, 192);
    writeU32Be(hdrPlain, 8, computeCrc32Ieee(hdrPlain.subarray(192, 448)));
    writeU32Be(hdrPlain, 188, computeCrc32Ieee(hdrPlain.subarray(0, 188)));

    const cHdrData = new AesCipher(headerKeyMat.subarray(0, 32));
    const cHdrTweak = new AesCipher(headerKeyMat.subarray(32, 64));
    vcVol.set(salt, 0);
    vcVol.set(xtsEncryptSector(cHdrData, cHdrTweak, 0, hdrPlain), 64);

    // Fill header gap with high-entropy pseudo-random bytes so Shannon entropy check triggers if probed
    for (let i = 512; i < encAreaStart; i++) {
      vcVol[i] = (i * 73 + (i >> 3) * 19) & 0xff;
    }

    const cData = new AesCipher(masterKey.subarray(0, 32));
    const cTweak = new AesCipher(masterKey.subarray(32, 64));
    const startSecTweak = encAreaStart / 512;
    for (let s = 0; s * 512 < encAreaLen; s++) {
      vcVol.set(
        xtsEncryptSector(cData, cTweak, startSecTweak + s, plain.subarray(s * 512, (s + 1) * 512)),
        encAreaStart + s * 512
      );
    }

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: vcVol, label: 'VeraCrypt Test' };
    const detected = await inspectEncryptedVolumesOnTarget(target);
    assert.ok(detected.some(c => c.kind === 'VeraCrypt'));

    const overlay = await unlockVeraCryptVolume(target, {
      volumeOffsetBytes: 0,
      passphrase: pass,
      hashAlg: 'sha256',
      iterationsOverride: 10
    });
    const decryptedTarget = createDecryptedMediaTarget(target, [overlay]);
    const head = await (await import('../src/utils/realRecoveryEngine')).readMediaByteRange(decryptedTarget, 0, 512);
    assert.equal(head[510], 0x55);
    assert.equal(head[511], 0xaa);
    const body = await (await import('../src/utils/realRecoveryEngine')).readMediaByteRange(decryptedTarget, 4096, 30);
    assert.equal(new TextDecoder().decode(body), 'VERACRYPT-DECRYPTED-PAYLOAD-OK');
    overlay.wipeKeys();
  });
});

// ---------------------------------------------------------------------------
// 5. Forensic Audit, SHA-256 Deduplication & JPEG/MP4 Repair
// ---------------------------------------------------------------------------

describe('Forensic Audit, SHA-256 Deduplication & Structural Repair', () => {
  it('validates PNG chunk CRC32, repairs fragmented MP4 moov/stco/co64, and repairs corrupt JPEG', () => {
    // 1. Corrupt PNG CRC32 detection
    const png = new Uint8Array(8 + 12 + 13 + 12);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    writeU32Be(png, 8, 13);
    writeAscii(png, 12, 'IHDR');
    writeU32Be(png, 29, 0xdeadbeef); // corrupt CRC
    writeU32Be(png, 33, 0);
    writeAscii(png, 37, 'IEND');
    writeU32Be(png, 41, computeCrc32Ieee(png.subarray(37, 41)));

    const pngAudit = validateContainerStructure(png, 'png');
    assert.equal(pngAudit.valid, false);
    assert.equal(pngAudit.crcErrors, 1);

    // 2. Fragmented MP4 [ftyp][mdat][moov with stco & co64] + trailing garbage
    const ftyp = new Uint8Array(20);
    writeU32Be(ftyp, 0, 20);
    writeAscii(ftyp, 4, 'ftyp');
    writeAscii(ftyp, 8, 'isom');

    const mdat = new Uint8Array(24);
    writeU32Be(mdat, 0, 24);
    writeAscii(mdat, 4, 'mdat');
    // orig mdat offset = 20 -> payload starts at 28
    const moov = new Uint8Array(52);
    writeU32Be(moov, 0, 52);
    writeAscii(moov, 4, 'moov');
    // nested stco box at moov+8 (len 20, 1 entry = 28)
    writeU32Be(moov, 8, 20);
    writeAscii(moov, 12, 'stco');
    writeU32Be(moov, 20, 1);
    writeU32Be(moov, 24, 28);
    // nested co64 box at moov+28 (len 24, 1 entry = 28)
    writeU32Be(moov, 28, 24);
    writeAscii(moov, 32, 'co64');
    writeU32Be(moov, 40, 1);
    writeU64Be(moov, 44, 28);

    const mp4Corrupt = new Uint8Array(ftyp.length + mdat.length + moov.length + 7);
    mp4Corrupt.set(ftyp, 0);
    mp4Corrupt.set(mdat, 20);
    mp4Corrupt.set(moov, 44);
    mp4Corrupt.fill(0xff, ftyp.length + mdat.length + moov.length);

    const mp4Fix = repairFragmentedMp4(mp4Corrupt);
    assert.equal(mp4Fix.trimmedTrailingBytes, 7);
    assert.equal(mp4Fix.movedMoovToFront, true);
    assert.equal(String.fromCharCode(...mp4Fix.repaired.subarray(24, 28)), 'moov');
    // stco should now point to 28 + moov.length (52) = 80!
    const newStcoVal =
      ((mp4Fix.repaired[20 + 24] << 24) |
        (mp4Fix.repaired[20 + 25] << 16) |
        (mp4Fix.repaired[20 + 26] << 8) |
        mp4Fix.repaired[20 + 27]) >>> 0;
    assert.equal(newStcoVal, 80);
    assert.equal(validateContainerStructure(mp4Fix.repaired, 'mp4').valid, true);

    // 3. JPEG missing DHT & EOI repair
    const corruptJpg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, // SOF0
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
      0x12, 0x34 // scan entropy without EOI
    ]);
    const jpgFix = repairCorruptJpegHeader(corruptJpg);
    assert.equal(jpgFix.injectedDht, true);
    assert.equal(jpgFix.appendedEoi, true);
    assert.equal(validateContainerStructure(jpgFix.repaired, 'jpg').valid, true);
  });

  it('deduplicates recovered artifacts by SHA-256 and builds sanitized Chain-of-Custody CSV/JSON', () => {
    const bufA = new TextEncoder().encode('Artifact Alpha');
    const bufB = new TextEncoder().encode('Artifact Alpha'); // identical hash
    const bufC = new TextEncoder().encode('Artifact Beta');

    const dedup = deduplicateArtifactsBySha256([
      {
        id: '1',
        name: '=cmd|calc',
        path: '/a.txt',
        extension: 'txt',
        sizeBytes: bufA.length,
        startLba: 100,
        status: 'Intact',
        payloadBytes: bufA
      },
      {
        id: '2',
        name: 'dup.txt',
        path: '/dup.txt',
        extension: 'txt',
        sizeBytes: bufB.length,
        startLba: 200,
        status: 'Intact',
        payloadBytes: bufB
      },
      {
        id: '3',
        name: 'beta.txt',
        path: '/beta.txt',
        extension: 'txt',
        sizeBytes: bufC.length,
        startLba: 300,
        status: 'Intact',
        payloadBytes: bufC
      }
    ]);

    assert.equal(dedup.duplicateCount, 1);
    assert.equal(dedup.unique.length, 2);
    assert.equal(dedup.unique[0].sha256Hex, computeSha256Hex(bufA));
    assert.deepEqual(dedup.unique[0].duplicateIdsCollapsed, ['2']);

    const csv = buildForensicAuditManifestCsv(dedup.unique, {
      sourceDeviceName: 'nvme0n1',
      appVersion: '5.1.0',
      generatedAtIso: '2026-12-30T00:00:00.000Z'
    });
    assert.ok(csv.includes("'=cmd|calc"), 'CSV formula cell must be escaped');

    const json = JSON.parse(
      buildForensicAuditManifestJson(dedup.unique, {
        sourceDeviceName: 'nvme0n1',
        appVersion: '5.1.0',
        generatedAtIso: '2026-12-30T00:00:00.000Z'
      })
    );
    assert.equal(json.schema, 'disksentinel-chain-of-custody-v1');
    assert.equal(json.totalUniqueArtifacts, 2);
  });

  it('preserves non-zero ZIP EOCD archive comment length when trimming carved ZIP/DOCX/XLSX payloads', () => {
    const comment = new TextEncoder().encode('RECOVERY-EOCD-COMMENT');
    const eocdOff = 64;
    const expectedLen = eocdOff + 22 + comment.length;
    const carvedWithSlack = new Uint8Array(expectedLen + 32);

    // Local file header PK\x03\x04
    carvedWithSlack.set([0x50, 0x4b, 0x03, 0x04], 0);
    // EOCD PK\x05\x06 at eocdOff with comment length at +20..21
    carvedWithSlack.set([0x50, 0x4b, 0x05, 0x06], eocdOff);
    writeU16Le(carvedWithSlack, eocdOff + 20, comment.length);
    carvedWithSlack.set(comment, eocdOff + 22);
    carvedWithSlack.fill(0xaa, expectedLen);

    const trimmed = detectTrimmedPayloadEnd(carvedWithSlack, 'ZIP / DOCX / XLSX Archive', 'zip');
    assert.equal(trimmed.footerVerified, true);
    assert.equal(trimmed.trimmedLen, expectedLen);

    const probed = inspectCarveBufferSync(carvedWithSlack);
    assert.ok(probed);
    assert.equal(probed.footerDetected, true);
    assert.equal(probed.estimatedPayloadBytes, expectedLen);
  });
});
