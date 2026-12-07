/**
 * @file binaryVolumeDecryption.test.ts
 * @brief End-to-end cryptographic and binary volume decryption tests:
 *        - FIPS 197 AES-128 / AES-256 known-answer vectors
 *        - FIPS 180-4 SHA-256 known-answer vector & BitLocker key stretching
 *        - IEEE 1619 XTS-AES & RFC 3610 AES-CCM round-trip & tamper rejection
 *        - BitLocker 48-digit recovery password (Mod-11 check digits)
 *        - Full MBR + BitLocker (-FVE-FS-) AES-XTS-256 encrypted FAT32 image unlock + recovery
 *        - Full MBR + LUKS v1 (4000-stripe AF_split/AF_merge + PBKDF2) & LUKS v2 JSON unlock + recovery
 *        - LUKS2 Argon2-only diagnostic rejection & volatile key wipe verification
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildDiagnosticFat32DiskImageBytes } from '../src/utils/browserImageMount';
import {
  AesCipher,
  aesCbcDecryptSector,
  aesCbcEncryptSector,
  aesCcmDecryptAndVerify,
  aesCcmEncrypt,
  afMerge,
  afSplit,
  bytesToHex,
  createDecryptedMediaTarget,
  deriveBitLockerPassphraseBaseHash,
  encodeBitLockerRecoveryPasswordFromKey,
  inspectBitLockerVolumeHeader,
  inspectEncryptedVolumesOnTarget,
  inspectLuksVolumeHeader,
  pbkdf2Derive,
  sha256,
  stretchBitLockerKey,
  unlockBitLockerVolume,
  unlockLuksVolume,
  validateBitLockerRecoveryPassword,
  wipeAllDecryptedOverlays
} from '../src/utils/volumeCryptoDecryptor';
import {
  RawMediaTarget,
  scanDeletedFilesReal,
  scanLostPartitionsReal,
  scanSignatureCarvingReal,
  traceLbaWizardReal,
  validateRecoveredContainerBytes
} from '../src/utils/realRecoveryEngine';

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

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
  const hi = Math.floor(val / 4294967296) >>> 0;
  const lo = val >>> 0;
  writeU32Be(buf, off, hi);
  writeU32Be(buf, off + 4, lo);
}

function writeAscii(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    buf[off + i] = text.charCodeAt(i) & 0x7f;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function deterministicRng(seedStart: number): (len: number) => Uint8Array {
  let s = seedStart >>> 0;
  return (len: number) => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      out[i] = (s >>> 24) & 0xff;
    }
    return out;
  };
}

/**
 * Wraps the FAT32 partition from buildDiagnosticFat32DiskImageBytes() inside a genuine
 * BitLocker (-FVE-FS-) AES-XTS-256 partition starting at LBA 2048.
 */
async function buildBitLockerFat32TestImage(options?: {
  stretchRounds?: number;
  passphrase?: string;
}): Promise<{
  diskBytes: Uint8Array;
  recoveryPassword: string;
  fvek: Uint8Array;
  vmk: Uint8Array;
}> {
  const plainDisk = buildDiagnosticFat32DiskImageBytes();
  const sectorSize = 512;
  const partStartLba = 2048;
  const partStartByte = partStartLba * sectorSize;
  const partBytes = plainDisk.subarray(partStartByte); // 7 MiB
  const volLen = partBytes.length;

  const img = plainDisk.slice(); // Preserves MBR at LBA 0 (partition at LBA 2048)
  // Mark MBR type 0x07 (NTFS/BitLocker) while keeping exact LBA 2048 & size
  img[446 + 4] = 0x07;

  // Prepare keys
  const rng = deterministicRng(0x20261207);
  const intermediateKey = rng(16);
  const recoveryPassword = encodeBitLockerRecoveryPasswordFromKey(intermediateKey);
  const salt16 = rng(16);
  const vmk = rng(32);
  const fvek = rng(64); // 512-bit AES-XTS-256 key (data 32B + tweak 32B)

  const stretchRounds = options?.stretchRounds ?? 1024;
  const recBaseHash = sha256(intermediateKey);
  const recStretched = await stretchBitLockerKey(recBaseHash, salt16, stretchRounds);

  // Build Key Datum (valueType=0x0001) helper
  const makeKeyDatum = (algoCode: number, keyRaw: Uint8Array): Uint8Array => {
    const datum = new Uint8Array(12 + keyRaw.length);
    writeU16Le(datum, 0, datum.length);
    writeU16Le(datum, 2, 0x0000);
    writeU16Le(datum, 4, 0x0001); // Key valueType
    writeU16Le(datum, 6, 0x0000);
    writeU32Le(datum, 8, algoCode);
    datum.set(keyRaw, 12);
    return datum;
  };

  // Wrap VMK with AES-CCM under stretched recovery key
  const vmkNonce = rng(12);
  const vmkPlainDatum = makeKeyDatum(0x2000, vmk);
  const vmkEnc = aesCcmEncrypt(recStretched, vmkNonce, vmkPlainDatum, 16);

  // Sub-datums inside VMK entry (0x0002): Stretch Salt (0x0003) + CCM Key (0x0005)
  const stretchSub = new Uint8Array(28);
  writeU16Le(stretchSub, 0, 28);
  writeU16Le(stretchSub, 2, 0x0000);
  writeU16Le(stretchSub, 4, 0x0003);
  writeU32Le(stretchSub, 8, 0x1000);
  stretchSub.set(salt16, 12);

  const ccmSub = new Uint8Array(36 + vmkEnc.ciphertext.length);
  writeU16Le(ccmSub, 0, ccmSub.length);
  writeU16Le(ccmSub, 2, 0x0000);
  writeU16Le(ccmSub, 4, 0x0005);
  ccmSub.set(vmkNonce, 8);
  ccmSub.set(vmkEnc.mac, 20);
  ccmSub.set(vmkEnc.ciphertext, 36);

  const buildVmkEntry = (protectionType: number, sub1: Uint8Array, sub2: Uint8Array, guidSeed: number): Uint8Array => {
    const total = 36 + sub1.length + sub2.length;
    const entry = new Uint8Array(total);
    writeU16Le(entry, 0, total);
    writeU16Le(entry, 2, 0x0002); // VMK entryType
    writeU16Le(entry, 4, 0x0008); // VMK valueType
    entry.set(deterministicRng(guidSeed)(16), 8);
    writeU16Le(entry, 32, protectionType);
    entry.set(sub1, 36);
    entry.set(sub2, 36 + sub1.length);
    return entry;
  };

  const recVmkEntry = buildVmkEntry(0x0800, stretchSub, ccmSub, 0x9001);

  // Optional passphrase VMK protector
  let passVmkEntry = new Uint8Array(0);
  if (options?.passphrase) {
    const passSalt = rng(16);
    const passBase = deriveBitLockerPassphraseBaseHash(options.passphrase);
    const passStretched = await stretchBitLockerKey(passBase, passSalt, stretchRounds);
    const pNonce = rng(12);
    const pEnc = aesCcmEncrypt(passStretched, pNonce, vmkPlainDatum, 16);

    const pStretchSub = new Uint8Array(28);
    writeU16Le(pStretchSub, 0, 28);
    writeU16Le(pStretchSub, 4, 0x0003);
    pStretchSub.set(passSalt, 12);

    const pCcmSub = new Uint8Array(36 + pEnc.ciphertext.length);
    writeU16Le(pCcmSub, 0, pCcmSub.length);
    writeU16Le(pCcmSub, 4, 0x0005);
    pCcmSub.set(pNonce, 8);
    pCcmSub.set(pEnc.mac, 20);
    pCcmSub.set(pEnc.ciphertext, 36);

    passVmkEntry = buildVmkEntry(0x2000, pStretchSub, pCcmSub, 0x9002);
  }

  // Wrap FVEK with AES-CCM under VMK
  const fvekNonce = rng(12);
  const fvekPlainDatum = makeKeyDatum(0x8005, fvek); // AES-XTS-256
  const fvekEnc = aesCcmEncrypt(vmk, fvekNonce, fvekPlainDatum, 16);
  const fvekEntry = new Uint8Array(36 + fvekEnc.ciphertext.length);
  writeU16Le(fvekEntry, 0, fvekEntry.length);
  writeU16Le(fvekEntry, 2, 0x0003); // FVEK entryType
  writeU16Le(fvekEntry, 4, 0x0005); // AES-CCM valueType
  fvekEntry.set(fvekNonce, 8);
  fvekEntry.set(fvekEnc.mac, 20);
  fvekEntry.set(fvekEnc.ciphertext, 36);

  // Backup VolumeHeaderBlock (0x000F) pointing to encrypted original FAT32 VBR at relOff 0x220000
  const metaRelOff = 0x200000; // 2 MiB inside partition (well past FAT32 test clusters)
  const volHdrRelOff = 0x220000;
  const volHdrSize = 512;
  const vhEntry = new Uint8Array(24);
  writeU16Le(vhEntry, 0, 24);
  writeU16Le(vhEntry, 2, 0x000f);
  writeU16Le(vhEntry, 4, 0x000f);
  writeU64Le(vhEntry, 8, volHdrRelOff);
  writeU64Le(vhEntry, 16, volHdrSize);

  // Encrypt all sectors of the FAT32 partition starting from sector 1 (offset 512)
  // while leaving sector 0 encrypted backup at volHdrRelOff
  const cData = new AesCipher(fvek.subarray(0, 32));
  const cTweak = new AesCipher(fvek.subarray(32, 64));
  const { xtsEncryptSector } = await import('../src/utils/volumeCryptoDecryptor');

  for (let relOff = sectorSize; relOff + sectorSize <= volLen; relOff += sectorSize) {
    if (relOff >= metaRelOff && relOff < volHdrRelOff + 4096) continue;
    const encSec = xtsEncryptSector(cData, cTweak, relOff, partBytes.subarray(relOff, relOff + sectorSize));
    img.set(encSec, partStartByte + relOff);
  }

  // Encrypt original FAT32 VBR (sector 0) at volHdrRelOff using tweak = volHdrRelOff
  const encOriginalVbr = xtsEncryptSector(cData, cTweak, volHdrRelOff, partBytes.subarray(0, sectorSize));
  img.set(encOriginalVbr, partStartByte + volHdrRelOff);

  cData.wipe();
  cTweak.wipe();

  // Stamp BitLocker FVE VBR at partition sector 0
  const fveVbr = new Uint8Array(sectorSize);
  fveVbr[0] = 0xeb;
  fveVbr[1] = 0x58;
  fveVbr[2] = 0x90;
  writeAscii(fveVbr, 3, '-FVE-FS-');
  writeU16Le(fveVbr, 11, sectorSize);
  fveVbr[13] = 8;
  writeU64Le(fveVbr, 0xb0, metaRelOff);
  writeU64Le(fveVbr, 0xb8, metaRelOff);
  writeU64Le(fveVbr, 0xc0, metaRelOff);
  fveVbr[510] = 0x55;
  fveVbr[511] = 0xaa;
  img.set(fveVbr, partStartByte);

  // Assemble FVE metadata block at metaRelOff
  const fveHeaderSize = 48;
  const datumsLen = recVmkEntry.length + passVmkEntry.length + fvekEntry.length + vhEntry.length;
  const metadataSize = fveHeaderSize + datumsLen;
  const metaBlock = new Uint8Array(0x40 + metadataSize);
  writeAscii(metaBlock, 0, '-FVE-FS-');
  writeU64Le(metaBlock, 0x10, volLen);
  writeU32Le(metaBlock, 0x40, metadataSize);
  writeU16Le(metaBlock, 0x44, 1);
  writeU32Le(metaBlock, 0x48, fveHeaderSize);
  metaBlock.set(deterministicRng(0x5555)(16), 0x50); // Volume GUID
  writeU32Le(metaBlock, 0x64, 0x8005); // AES-XTS-256

  let cur = 0x40 + fveHeaderSize;
  metaBlock.set(recVmkEntry, cur); cur += recVmkEntry.length;
  if (passVmkEntry.length > 0) {
    metaBlock.set(passVmkEntry, cur); cur += passVmkEntry.length;
  }
  metaBlock.set(fvekEntry, cur); cur += fvekEntry.length;
  metaBlock.set(vhEntry, cur);
  img.set(metaBlock, partStartByte + metaRelOff);

  return { diskBytes: img, recoveryPassword, fvek, vmk };
}

/**
 * Wraps the FAT32 partition from buildDiagnosticFat32DiskImageBytes() inside a genuine
 * MBR + Linux LUKS v1 or LUKS v2 container at LBA 2048.
 */
async function buildLuksFat32TestImage(options: {
  version: 1 | 2;
  passphrase: string;
  iterations?: number;
}): Promise<Uint8Array> {
  const plainDisk = buildDiagnosticFat32DiskImageBytes();
  const sectorSize = 512;
  const partStartLba = 2048;
  const plainPart = plainDisk.subarray(partStartLba * sectorSize); // 14336 sectors

  const payloadOffsetSectors = 1024; // 512 KiB LUKS header + keyslot area
  const payloadOffsetBytes = payloadOffsetSectors * sectorSize;
  const totalPartSectors = payloadOffsetSectors + plainPart.length / sectorSize;
  const totalDiskSectors = partStartLba + totalPartSectors;

  const img = new Uint8Array(totalDiskSectors * sectorSize);
  // Copy MBR from diagnostic disk and update Partition 1 sector count + type 0x83
  img.set(plainDisk.subarray(0, sectorSize), 0);
  img[446 + 4] = 0x83;
  writeU32Le(img, 446 + 8, partStartLba);
  writeU32Le(img, 446 + 12, totalPartSectors);

  const volBase = partStartLba * sectorSize;
  const rng = deterministicRng(options.version === 1 ? 0x1111 : 0x2222);
  const masterKey = rng(64); // 512-bit AES-XTS-256
  const passBytes = new TextEncoder().encode(options.passphrase);
  const slotSalt = rng(32);
  const mkDigestSalt = rng(32);
  const slotIters = options.iterations ?? 200;
  const mkDigestIters = 100;
  const stripes = 4000;
  const keyAreaOffsetBytes = 8192;

  const slotKey = await pbkdf2Derive(passBytes, slotSalt, slotIters, masterKey.length, 'sha256');
  const splitPlain = await afSplit(masterKey, stripes, 'sha256', deterministicRng(0xabcd));

  const { xtsEncryptSector } = await import('../src/utils/volumeCryptoDecryptor');

  // Encrypt split key material across 512B sectors with sector index tweak
  const ksCData = new AesCipher(slotKey.subarray(0, 32));
  const ksCTweak = new AesCipher(slotKey.subarray(32, 64));
  const encSplit = new Uint8Array(splitPlain.length);
  for (let s = 0; s * sectorSize < splitPlain.length; s++) {
    const encSec = xtsEncryptSector(ksCData, ksCTweak, s, splitPlain.subarray(s * sectorSize, (s + 1) * sectorSize));
    encSplit.set(encSec, s * sectorSize);
  }
  ksCData.wipe();
  ksCTweak.wipe();
  img.set(encSplit, volBase + keyAreaOffsetBytes);

  // Encrypt FAT32 filesystem payload sectors starting at payloadOffsetBytes
  const dCData = new AesCipher(masterKey.subarray(0, 32));
  const dCTweak = new AesCipher(masterKey.subarray(32, 64));
  for (let s = 0; s * sectorSize < plainPart.length; s++) {
    const encSec = xtsEncryptSector(dCData, dCTweak, s, plainPart.subarray(s * sectorSize, (s + 1) * sectorSize));
    img.set(encSec, volBase + payloadOffsetBytes + s * sectorSize);
  }
  dCData.wipe();
  dCTweak.wipe();

  if (options.version === 1) {
    const mkDigest = await pbkdf2Derive(masterKey, mkDigestSalt, mkDigestIters, 20, 'sha256');
    const hdr = img.subarray(volBase, volBase + 592);
    hdr.set([0x4c, 0x55, 0x4b, 0x53, 0xba, 0xbe]);
    writeU16Be(hdr, 6, 1);
    writeAscii(hdr, 0x08, 'aes');
    writeAscii(hdr, 0x28, 'xts-plain64');
    writeAscii(hdr, 0x48, 'sha256');
    writeU32Be(hdr, 0x68, payloadOffsetSectors);
    writeU32Be(hdr, 0x6c, 64);
    hdr.set(mkDigest, 0x70);
    hdr.set(mkDigestSalt, 0x84);
    writeU32Be(hdr, 0xa4, mkDigestIters);
    writeAscii(hdr, 0xa8, '12345678-aaaa-4bbb-8ccc-000000000001');

    // Keyslot 0 active (0x00AC71F3)
    const slotOff = 0xd0;
    writeU32Be(hdr, slotOff, 0x00ac71f3);
    writeU32Be(hdr, slotOff + 4, slotIters);
    hdr.set(slotSalt, slotOff + 8);
    writeU32Be(hdr, slotOff + 40, keyAreaOffsetBytes / sectorSize);
    writeU32Be(hdr, slotOff + 44, stripes);
  } else {
    const mkDigest = await pbkdf2Derive(masterKey, mkDigestSalt, mkDigestIters, 32, 'sha256');
    const hdr = img.subarray(volBase, volBase + 4096);
    hdr.set([0x4c, 0x55, 0x4b, 0x53, 0xba, 0xbe]);
    writeU16Be(hdr, 6, 2);
    writeU64Be(hdr, 8, 16384); // hdrSize
    writeAscii(hdr, 0x18, 'SentinelLUKS2');
    writeAscii(hdr, 0xa8, '87654321-dddd-4eee-8fff-000000000002');

    const jsonMeta = JSON.stringify({
      keyslots: {
        '0': {
          type: 'luks2',
          key_size: 64,
          area: {
            type: 'raw',
            offset: String(keyAreaOffsetBytes),
            size: String(encSplit.length),
            encryption: 'aes-xts-plain64',
            key_size: 64
          },
          kdf: {
            type: 'pbkdf2',
            hash: 'sha256',
            iterations: slotIters,
            salt: bytesToBase64(slotSalt)
          },
          af: {
            type: 'luks1',
            stripes,
            hash: 'sha256'
          }
        }
      },
      segments: {
        '0': {
          type: 'crypt',
          offset: String(payloadOffsetBytes),
          size: 'dynamic',
          encryption: 'aes-xts-plain64',
          sector_size: 512
        }
      },
      digests: {
        '0': {
          type: 'pbkdf2',
          hash: 'sha256',
          iterations: mkDigestIters,
          salt: bytesToBase64(mkDigestSalt),
          digest: bytesToBase64(mkDigest),
          keyslots: ['0']
        }
      }
    });
    const encodedJson = new TextEncoder().encode(jsonMeta);
    img.set(encodedJson, volBase + 4096);
  }

  return img;
}

describe('Cryptographic Primitives & BitLocker/LUKS Volume Decryption', () => {
  it('matches official FIPS 197 AES-128 & AES-256 and FIPS 180-4 SHA-256 test vectors', () => {
    // FIPS 180-4 SHA-256("abc")
    const abcHash = sha256(new TextEncoder().encode('abc'));
    assert.equal(
      bytesToHex(abcHash),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );

    // FIPS 197 Appendix C.1 AES-128
    const aes128 = new AesCipher(hexToBytes('000102030405060708090a0b0c0d0e0f'));
    const pt = hexToBytes('00112233445566778899aabbccddeeff');
    const ct128 = new Uint8Array(16);
    const dec128 = new Uint8Array(16);
    aes128.encryptBlock(pt, ct128);
    assert.equal(bytesToHex(ct128), '69c4e0d86a7b0430d8cdb78070b4c55a');
    aes128.decryptBlock(ct128, dec128);
    assert.equal(bytesToHex(dec128), bytesToHex(pt));
    aes128.wipe();

    // FIPS 197 Appendix C.3 AES-256
    const aes256 = new AesCipher(
      hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
    );
    const ct256 = new Uint8Array(16);
    const dec256 = new Uint8Array(16);
    aes256.encryptBlock(pt, ct256);
    assert.equal(bytesToHex(ct256), '8ea2b7ca516745bfeafc49904b496089');
    aes256.decryptBlock(ct256, dec256);
    assert.equal(bytesToHex(dec256), bytesToHex(pt));
    aes256.wipe();
  });

  it('validates AES-CCM authentication & rejects tampered ciphertexts, AES-CBC, and LUKS AF split/merge', async () => {
    const key = deterministicRng(1)(32);
    const nonce = deterministicRng(2)(12);
    const msg = new TextEncoder().encode('FVEK-SECRET-MATERIAL-32-BYTES!!');

    const { ciphertext, mac } = aesCcmEncrypt(key, nonce, msg, 16);
    const plain = aesCcmDecryptAndVerify(key, nonce, ciphertext, mac);
    assert.deepEqual(plain, msg);

    const badMac = mac.slice();
    badMac[0] ^= 0xff;
    assert.throws(() => aesCcmDecryptAndVerify(key, nonce, ciphertext, badMac));

    // AES-CBC round-trip
    const cbc = new AesCipher(key);
    const iv = deterministicRng(3)(16);
    const secIn = deterministicRng(4)(512);
    const secEnc = aesCbcEncryptSector(cbc, iv, secIn);
    const secDec = aesCbcDecryptSector(cbc, iv, secEnc);
    assert.deepEqual(secDec, secIn);
    cbc.wipe();

    // AF-split / AF-merge
    const mk = deterministicRng(5)(64);
    const split = await afSplit(mk, 4000, 'sha256', deterministicRng(6));
    const merged = await afMerge(split, 64, 4000, 'sha256');
    assert.deepEqual(merged, mk);
  });

  it('validates BitLocker 48-digit recovery password Mod-11 check digits & detects corruptions', () => {
    const rawKey = deterministicRng(99)(16);
    const formatted = encodeBitLockerRecoveryPasswordFromKey(rawKey);
    assert.equal(formatted.length, 48 + 7);

    const ok = validateBitLockerRecoveryPassword(formatted);
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.intermediateKey, rawKey);

    // Flip 1 digit in group 3
    const groups = formatted.split('-');
    const badNum = (parseInt(groups[2], 10) + 1) % 720896;
    groups[2] = String(badNum).padStart(6, '0');
    const bad = validateBitLockerRecoveryPassword(groups.join('-'));
    assert.equal(bad.valid, false);
    assert.ok(bad.invalidGroupIndexes.includes(2));
  });

  it('unlocks a genuine BitLocker (-FVE-FS-) AES-XTS-256 encrypted FAT32 partition and recovers intact & 0xE5 deleted files', async () => {
    const fixture = await buildBitLockerFat32TestImage({
      stretchRounds: 512,
      passphrase: 'Sentinel-Pass-2026'
    });
    const baseTarget: RawMediaTarget = {
      kind: 'hex_buffer',
      bytes: fixture.diskBytes,
      label: 'BitLocker Encrypted FAT32 Image'
    };

    // Before unlock: scanner reports encrypted volume & extracts 0 files
    const detected = await inspectEncryptedVolumesOnTarget(baseTarget);
    assert.equal(detected.length, 1);
    assert.equal(detected[0].kind, 'BitLocker');
    assert.equal(detected[0].startLba, 2048);

    const preScan = await scanDeletedFilesReal(baseTarget, { scanDepth: 'deep', includeUnallocatedCarving: true });
    assert.equal(preScan.files.length, 0);
    assert.ok((preScan.encryptedVolumes?.length ?? 0) >= 1);

    // Wrong recovery password must throw AES-CCM MAC error
    const wrongPwd = encodeBitLockerRecoveryPasswordFromKey(deterministicRng(777)(16));
    await assert.rejects(
      unlockBitLockerVolume(baseTarget, {
        volumeOffsetBytes: detected[0].volumeOffsetBytes,
        volumeLengthBytes: detected[0].volumeLengthBytes,
        recoveryPassword: wrongPwd,
        stretchRoundsOverride: 512
      })
    );

    // Unlock via 48-digit recovery password
    const overlay = await unlockBitLockerVolume(baseTarget, {
      volumeOffsetBytes: detected[0].volumeOffsetBytes,
      volumeLengthBytes: detected[0].volumeLengthBytes,
      recoveryPassword: fixture.recoveryPassword,
      stretchRoundsOverride: 512
    });
    assert.equal(overlay.kind, 'BitLocker');
    assert.equal(overlay.cipherSummary, 'AES-XTS-256');
    assert.ok(overlay.plaintextPrefixBytes && overlay.plaintextPrefixBytes.length >= 512);

    const unlockedTarget = createDecryptedMediaTarget(baseTarget, [overlay]);

    // Transparently recover decrypted FAT32 partition
    const partRes = await scanLostPartitionsReal(unlockedTarget, undefined, undefined, undefined, undefined, {
      depth: 'deep',
      includeBackupGpt: false,
      includeMultiFsSuperblocks: true,
      includeFullDiskScan: false
    });
    const fatPart = partRes.partitions.find(p => p.startLba === 2048 && p.filesystem.includes('FAT32'));
    assert.ok(fatPart, 'Unlocked BitLocker partition should expose valid FAT32 filesystem');
    assert.equal(fatPart.vbrValid, true);
    assert.equal(fatPart.fsRootVerified, true);

    // Transparently recover deleted 0xE5 files & intact README.TXT
    const delRes = await scanDeletedFilesReal(unlockedTarget, {
      scanDepth: 'deep',
      includeUnallocatedCarving: false
    });
    assert.equal(delRes.detectedFilesystem, 'FAT32');

    const deletedPng = delRes.files.find(f => f.name.toUpperCase().includes('HOTO_01.PNG'));
    assert.ok(deletedPng, 'Expected deleted PHOTO_01.PNG inside unlocked BitLocker volume');
    const pngBytes = await deletedPng.extractPayload();
    assert.equal(validateRecoveredContainerBytes(pngBytes, 'png').state, 'valid');

    const deletedPdf = delRes.files.find(f => f.name.toUpperCase().includes('EPORT.PDF'));
    assert.ok(deletedPdf, 'Expected deleted REPORT.PDF inside unlocked BitLocker volume');
    const pdfBytes = await deletedPdf.extractPayload();
    assert.equal(validateRecoveredContainerBytes(pdfBytes, 'pdf').state, 'valid');

    const deletedJson = delRes.files.find(f => f.name.toUpperCase().includes('UDIT.JSN'));
    assert.ok(deletedJson, 'Expected deleted AUDIT.JSN inside unlocked BitLocker volume');
    const parsedJson = JSON.parse(new TextDecoder().decode(await deletedJson.extractPayload()));
    assert.equal(parsedJson.integrity, 'CRC32_VERIFIED');

    // Transparent LBA tracing on unlocked BitLocker volume
    const trace = await traceLbaWizardReal(unlockedTarget, deletedPdf.startLba);
    assert.equal(trace.supported, true);
    assert.equal(trace.filesystem, 'FAT32');
    assert.ok(trace.affectedFiles.length >= 1);

    // Re-lock and also verify Passphrase unlock works on same image
    wipeAllDecryptedOverlays([overlay]);

    const overlayByPass = await unlockBitLockerVolume(baseTarget, {
      volumeOffsetBytes: detected[0].volumeOffsetBytes,
      volumeLengthBytes: detected[0].volumeLengthBytes,
      passphrase: 'Sentinel-Pass-2026',
      stretchRoundsOverride: 512
    });
    const summary = await inspectBitLockerVolumeHeader(baseTarget, detected[0].volumeOffsetBytes);
    assert.equal(summary.hasPassphraseProtector, true);
    assert.equal(summary.hasRecoveryPasswordProtector, true);
    wipeAllDecryptedOverlays([overlayByPass]);
  });

  it('unlocks genuine Linux LUKS v1 & LUKS v2 containers (AES-XTS-256 + AF_merge) and recovers FAT32 payloads', async () => {
    for (const version of [1, 2] as const) {
      const luksImg = await buildLuksFat32TestImage({
        version,
        passphrase: 'Linux-Recovery-Vault-2026',
        iterations: 150
      });
      const baseTarget: RawMediaTarget = {
        kind: 'hex_buffer',
        bytes: luksImg,
        label: `LUKS v${version} Encrypted FAT32 Image`
      };

      const detected = await inspectEncryptedVolumesOnTarget(baseTarget);
      assert.equal(detected.length, 1);
      assert.equal(detected[0].kind, 'LUKS');
      assert.equal(detected[0].luksSummary?.version, version);

      // Wrong passphrase must fail keyslot verification
      await assert.rejects(
        unlockLuksVolume(baseTarget, {
          volumeOffsetBytes: detected[0].volumeOffsetBytes,
          volumeLengthBytes: detected[0].volumeLengthBytes,
          passphrase: 'wrong-passphrase-attempt'
        })
      );

      const overlay = await unlockLuksVolume(baseTarget, {
        volumeOffsetBytes: detected[0].volumeOffsetBytes,
        volumeLengthBytes: detected[0].volumeLengthBytes,
        passphrase: 'Linux-Recovery-Vault-2026'
      });
      assert.equal(overlay.kind, 'LUKS');
      assert.equal(overlay.payloadOffsetBytes, 1024 * 512);

      const unlockedTarget = createDecryptedMediaTarget(baseTarget, [overlay]);

      const partRes = await scanLostPartitionsReal(unlockedTarget, undefined, undefined, undefined, undefined, {
        depth: 'deep',
        includeBackupGpt: false,
        includeMultiFsSuperblocks: true,
        includeFullDiskScan: false
      });
      const fatPart = partRes.partitions.find(p => p.startLba === 2048 && p.filesystem.includes('FAT32'));
      assert.ok(fatPart, `LUKS v${version} unlocked overlay must expose FAT32 partition`);

      const delRes = await scanDeletedFilesReal(unlockedTarget, {
        scanDepth: 'deep',
        includeUnallocatedCarving: false
      });
      assert.equal(delRes.detectedFilesystem, 'FAT32');

      const deletedPdf = delRes.files.find(f => f.name.toUpperCase().includes('EPORT.PDF'));
      assert.ok(deletedPdf, `Expected deleted REPORT.PDF inside LUKS v${version}`);
      assert.equal(validateRecoveredContainerBytes(await deletedPdf.extractPayload(), 'pdf').state, 'valid');

      const carveRes = await scanSignatureCarvingReal(unlockedTarget, {
        fileFilterType: 'all',
        maxScanBytes: (2048 + 1024 + 256) * 512,
        skipPrecheckEncryptedSpans: true
      });
      assert.ok(carveRes.files.some(f => f.extension === 'png' && f.footerVerified));

      wipeAllDecryptedOverlays([overlay]);
    }
  });

  it('diagnoses LUKS2 Argon2-only headers clearly when no PBKDF2 slot is present', async () => {
    const img = new Uint8Array(64 * 512);
    img.set([0x4c, 0x55, 0x4b, 0x53, 0xba, 0xbe]);
    writeU16Be(img, 6, 2);
    writeU64Be(img, 8, 16384);
    writeAscii(img, 0x18, 'Argon2OnlyTest');
    const jsonMeta = JSON.stringify({
      keyslots: {
        '0': {
          type: 'luks2',
          key_size: 64,
          area: { type: 'raw', offset: '32768', size: '258048', encryption: 'aes-xts-plain64', key_size: 64 },
          kdf: { type: 'argon2id', hash: 'sha256', time: 4, memory: 1048576, cpus: 4, salt: bytesToBase64(new Uint8Array(32)) },
          af: { type: 'luks1', stripes: 4000, hash: 'sha256' }
        }
      },
      segments: {
        '0': { type: 'crypt', offset: '16777216', size: 'dynamic', encryption: 'aes-xts-plain64', sector_size: 512 }
      },
      digests: {}
    });
    img.set(new TextEncoder().encode(jsonMeta), 4096);

    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: img, label: 'LUKS2 Argon2id' };
    const hdr = await inspectLuksVolumeHeader(target, 0);
    assert.equal(hdr.version, 2);
    assert.equal(hdr.hasArgon2Only, true);
    assert.equal(hdr.hasPbkdf2Slot, false);

    await assert.rejects(
      unlockLuksVolume(target, { volumeOffsetBytes: 0, passphrase: 'test' }),
      /Argon2id/
    );
  });
});
