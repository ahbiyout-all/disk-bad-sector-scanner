import {
  ParsedPartitionTable,
  PartitionEntryRecord,
  VbrBootInfo
} from '../types';

const MBR_TYPE_NAMES: Record<number, string> = {
  0x00: 'Empty',
  0x01: 'FAT12',
  0x04: 'FAT16 (<32MB)',
  0x05: 'Extended CHS',
  0x06: 'FAT16B',
  0x07: 'NTFS / exFAT / HPFS',
  0x0b: 'FAT32 (CHS)',
  0x0c: 'FAT32 (LBA)',
  0x0e: 'FAT16B (LBA)',
  0x0f: 'Extended LBA',
  0x27: 'Windows Recovery (Hidden)',
  0x82: 'Linux Swap',
  0x83: 'Linux Native (ext4/xfs)',
  0x8e: 'Linux LVM',
  0xee: 'GPT Protective MBR',
  0xef: 'EFI System Partition'
};

const GPT_TYPE_GUIDS: Record<string, string> = {
  'C12A7328-F81F-11D2-BA4B-00A0C93EC93B': 'EFI System Partition',
  'E3C9E316-0B5C-4DB8-817D-F92DF00215AE': 'Microsoft Reserved (MSR)',
  'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7': 'Basic Data (NTFS/exFAT/FAT32)',
  'DE94BBA4-06D1-4D40-A16A-BFD50179D6AC': 'Windows Recovery Environment',
  '0FC63DAF-8483-4772-8E79-3D69D8477DE4': 'Linux Filesystem Data',
  '0657FD6D-A4AB-43C4-84E5-0933C84B4F4F': 'Linux Swap',
  'E6D6D379-F507-44C2-A23C-238F2A3DF928': 'Linux LVM',
  '48465300-0000-11AA-AA11-00306543ECAC': 'Apple HFS+',
  '7C3457EF-0000-11AA-AA11-00306543ECAC': 'Apple APFS',
  '53746F72-6167-11AA-AA11-00306543ECAC': 'Apple CoreStorage (Encrypted/Fusion)',
  'CA7D7CCB-63ED-4C53-861C-1742536059CC': 'Linux LUKS Encrypted Volume',
  '4967D63B-2E29-4AD8-8399-F6A339E3D001': 'Microsoft BitLocker Encrypted Volume'
};

function readU16Le(bytes: number[], off: number): number {
  if (off + 1 >= bytes.length) return 0;
  return (bytes[off] | (bytes[off + 1] << 8)) >>> 0;
}

function readU32Le(bytes: number[], off: number): number {
  if (off + 3 >= bytes.length) return 0;
  return (
    (bytes[off] |
      (bytes[off + 1] << 8) |
      (bytes[off + 2] << 16) |
      (bytes[off + 3] << 24)) >>>
    0
  );
}

function readU64LeNumber(bytes: number[], off: number): number {
  if (off + 7 >= bytes.length) return 0;
  const lo = readU32Le(bytes, off);
  const hi = readU32Le(bytes, off + 4);
  return hi * 4294967296 + lo;
}

function formatGuid(bytes: number[], off: number): string {
  if (off + 15 >= bytes.length) return '00000000-0000-0000-0000-000000000000';
  const d1 = readU32Le(bytes, off).toString(16).toUpperCase().padStart(8, '0');
  const d2 = readU16Le(bytes, off + 4).toString(16).toUpperCase().padStart(4, '0');
  const d3 = readU16Le(bytes, off + 6).toString(16).toUpperCase().padStart(4, '0');
  const d4 = bytes
    .slice(off + 8, off + 10)
    .map(b => b.toString(16).toUpperCase().padStart(2, '0'))
    .join('');
  const d5 = bytes
    .slice(off + 10, off + 16)
    .map(b => b.toString(16).toUpperCase().padStart(2, '0'))
    .join('');
  return `${d1}-${d2}-${d3}-${d4}-${d5}`;
}

function decodeUtf16LeName(bytes: number[], off: number, byteLen: number): string {
  const chars: string[] = [];
  for (let i = 0; i + 1 < byteLen && off + i + 1 < bytes.length; i += 2) {
    const code = readU16Le(bytes, off + i);
    if (code === 0) break;
    chars.push(String.fromCharCode(code));
  }
  return chars.join('').trim();
}

export function crc32IeeePartition(slice: ArrayLike<number>): number {
  let crc = 0xffffffff;
  for (let i = 0; i < slice.length; i++) {
    crc ^= slice[i];
    for (let bit = 0; bit < 8; bit++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (~crc) >>> 0;
}

function readU16Be(bytes: ArrayLike<number>, off: number): number {
  if (off + 1 >= bytes.length) return 0;
  return ((bytes[off] << 8) | bytes[off + 1]) >>> 0;
}

function readU32Be(bytes: ArrayLike<number>, off: number): number {
  if (off + 3 >= bytes.length) return 0;
  return (
    ((bytes[off] << 24) |
      (bytes[off + 1] << 16) |
      (bytes[off + 2] << 8) |
      bytes[off + 3]) >>>
    0
  );
}

function readU64BeNumber(bytes: ArrayLike<number>, off: number): number {
  if (off + 7 >= bytes.length) return 0;
  const hi = readU32Be(bytes, off);
  const lo = readU32Be(bytes, off + 4);
  return hi * 4294967296 + lo;
}

function decodeAsciiTrimmed(bytes: ArrayLike<number>, off: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, off + len);
  for (let i = off; i < end; i++) {
    const c = bytes[i];
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trim();
}

/**
 * Parses raw LBA 0..33 bytes from a physical drive into MBR or GPT partition metadata.
 */
export function parsePartitionTableFromRawBytes(
  bytes: number[],
  sectorSize = 512
): ParsedPartitionTable {
  const safeSecSize = sectorSize >= 512 ? sectorSize : 512;
  const sigLow = bytes[510] ?? 0;
  const sigHigh = bytes[511] ?? 0;
  const mbrSigHex = `0x${((sigHigh << 8) | sigLow).toString(16).toUpperCase().padStart(4, '0')}`;
  const mbrSignatureValid = sigLow === 0x55 && sigHigh === 0xaa;

  // Parse MBR 4 primary entries at 0x1BE (446)
  const mbrEntries: PartitionEntryRecord[] = [];
  let protectiveMbrDetected = false;

  if (bytes.length >= 512) {
    for (let idx = 0; idx < 4; idx++) {
      const base = 446 + idx * 16;
      const bootFlag = bytes[base];
      const partType = bytes[base + 4];
      const startLba = readU32Le(bytes, base + 8);
      const sectorCount = readU32Le(bytes, base + 12);

      if (partType === 0 || sectorCount === 0) continue;
      if (partType === 0xee) protectiveMbrDetected = true;

      const sizeGb = Number(((sectorCount * safeSecSize) / (1024 * 1024 * 1024)).toFixed(2));
      mbrEntries.push({
        index: idx + 1,
        scheme: 'MBR',
        typeName: MBR_TYPE_NAMES[partType] || `MBR Type 0x${partType.toString(16).toUpperCase().padStart(2, '0')}`,
        typeCodeOrGuid: `0x${partType.toString(16).toUpperCase().padStart(2, '0')}`,
        name: `MBR Partition #${idx + 1}`,
        bootable: bootFlag === 0x80,
        startLba,
        endLba: startLba + sectorCount - 1,
        sectorCount,
        sizeGb,
        is4kAligned: (startLba * safeSecSize) % 4096 === 0
      });
    }
  }

  // Check LBA 1 for GPT Header ("EFI PART" = 45 46 49 20 50 41 52 54)
  const gptOff = safeSecSize;
  if (bytes.length >= gptOff + 92) {
    const gptSig = String.fromCharCode(...bytes.slice(gptOff, gptOff + 8));
    if (gptSig === 'EFI PART') {
      const headerSize = readU32Le(bytes, gptOff + 12);
      const storedCrc = readU32Le(bytes, gptOff + 16);
      let gptHeaderCrcValid = false;
      let computedHeaderCrc = 0;
      if (headerSize >= 92 && headerSize <= safeSecSize && bytes.length >= gptOff + headerSize) {
        const headerCopy = bytes.slice(gptOff, gptOff + headerSize);
        if (headerCopy.length >= 20) {
          headerCopy[16] = 0;
          headerCopy[17] = 0;
          headerCopy[18] = 0;
          headerCopy[19] = 0;
        }
        computedHeaderCrc = crc32IeeePartition(headerCopy);
        gptHeaderCrcValid = computedHeaderCrc === storedCrc;
      }

      const gptPrimaryLba = readU64LeNumber(bytes, gptOff + 24);
      const gptBackupLba = readU64LeNumber(bytes, gptOff + 32);
      const gptFirstUsableLba = readU64LeNumber(bytes, gptOff + 40);
      const gptLastUsableLba = readU64LeNumber(bytes, gptOff + 48);
      const gptDiskGuid = formatGuid(bytes, gptOff + 56);
      const entryStartLba = readU64LeNumber(bytes, gptOff + 72);
      const numEntries = readU32Le(bytes, gptOff + 80);
      const entrySize = Math.min(4096, Math.max(128, readU32Le(bytes, gptOff + 84) || 128));
      const storedEntriesCrc = readU32Le(bytes, gptOff + 88);

      const entriesByteOffset = entryStartLba * safeSecSize;
      const expectedArrayBytes = numEntries * entrySize;
      let gptEntriesCrcValid: boolean | undefined;
      let computedEntriesCrc: number | undefined;
      if (
        expectedArrayBytes > 0 &&
        expectedArrayBytes <= 1024 * 1024 &&
        entriesByteOffset + expectedArrayBytes <= bytes.length
      ) {
        computedEntriesCrc = crc32IeeePartition(
          bytes.slice(entriesByteOffset, entriesByteOffset + expectedArrayBytes)
        );
        gptEntriesCrcValid = computedEntriesCrc === storedEntriesCrc;
      }

      const gptEntries: PartitionEntryRecord[] = [];
      const maxReadable = Math.min(
        numEntries,
        Math.floor(Math.max(0, bytes.length - entriesByteOffset) / entrySize)
      );

      for (let i = 0; i < maxReadable; i++) {
        const eOff = entriesByteOffset + i * entrySize;
        if (eOff + 128 > bytes.length) break;
        const typeGuid = formatGuid(bytes, eOff);
        if (typeGuid === '00000000-0000-0000-0000-000000000000') continue;

        const partitionGuid = formatGuid(bytes, eOff + 16);
        const firstLba = readU64LeNumber(bytes, eOff + 32);
        const lastLba = readU64LeNumber(bytes, eOff + 40);
        const attrFlagsLo = readU32Le(bytes, eOff + 48);
        const name = decodeUtf16LeName(bytes, eOff + 56, 72) || `Partition #${gptEntries.length + 1}`;
        const sectorCount = lastLba >= firstLba ? lastLba - firstLba + 1 : 0;
        const sizeGb = Number(((sectorCount * safeSecSize) / (1024 * 1024 * 1024)).toFixed(2));

        gptEntries.push({
          index: i + 1,
          scheme: 'GPT',
          typeName: GPT_TYPE_GUIDS[typeGuid] || 'GPT Custom / Vendor Partition',
          typeCodeOrGuid: typeGuid,
          partitionGuid,
          name,
          bootable: (attrFlagsLo & 0x04) !== 0,
          startLba: firstLba,
          endLba: lastLba,
          sectorCount,
          sizeGb,
          is4kAligned: (firstLba * safeSecSize) % 4096 === 0
        });
      }

      return {
        scheme: 'GPT',
        sectorSize: safeSecSize,
        mbrSignatureHex: mbrSigHex,
        mbrSignatureValid,
        protectiveMbrDetected,
        gptHeaderSignature: gptSig,
        gptHeaderCrcValid,
        gptEntriesCrcValid,
        gptStoredHeaderCrc32: storedCrc,
        gptComputedHeaderCrc32: computedHeaderCrc,
        gptStoredEntriesCrc32: storedEntriesCrc,
        gptComputedEntriesCrc32: computedEntriesCrc,
        gptPartitionEntryLba: entryStartLba,
        gptNumEntries: numEntries,
        gptEntrySize: entrySize,
        gptDiskGuid,
        gptPrimaryLba,
        gptBackupLba,
        gptFirstUsableLba,
        gptLastUsableLba,
        entries: gptEntries
      };
    }
  }

  return {
    scheme: mbrEntries.length > 0 || mbrSignatureValid ? 'MBR' : 'UNINITIALIZED',
    sectorSize: safeSecSize,
    mbrSignatureHex: mbrSigHex,
    mbrSignatureValid,
    protectiveMbrDetected,
    entries: mbrEntries
  };
}

export interface BackupGptParseResult {
  found: boolean;
  headerLba: number;
  headerCrcValid: boolean;
  entriesCrcValid: boolean;
  storedHeaderCrc32: number;
  computedHeaderCrc32: number;
  storedEntriesCrc32: number;
  computedEntriesCrc32: number;
  diskGuid: string;
  firstUsableLba: number;
  lastUsableLba: number;
  partitionEntryLba: number;
  numEntries: number;
  entrySize: number;
  entries: PartitionEntryRecord[];
}

/**
 * Inspects the tail of a disk/image for a Backup GPT Header ("EFI PART") and its preceding Partition Entry Array.
 */
export function parseBackupGptFromTailBytes(
  tailBytes: Uint8Array,
  tailStartLba: number,
  sectorSize: number,
  totalSectors: number
): BackupGptParseResult | null {
  const safeSecSize = sectorSize >= 512 ? sectorSize : 512;
  if (tailBytes.length < safeSecSize) return null;

  // Search backwards from last sector in tailBytes for "EFI PART"
  const tailSectors = Math.floor(tailBytes.length / safeSecSize);
  let headerRelSec = -1;
  for (let s = tailSectors - 1; s >= 0; s--) {
    const off = s * safeSecSize;
    if (
      tailBytes[off] === 0x45 &&
      tailBytes[off + 1] === 0x46 &&
      tailBytes[off + 2] === 0x49 &&
      tailBytes[off + 3] === 0x20 &&
      tailBytes[off + 4] === 0x50 &&
      tailBytes[off + 5] === 0x41 &&
      tailBytes[off + 6] === 0x52 &&
      tailBytes[off + 7] === 0x54
    ) {
      headerRelSec = s;
      break;
    }
  }
  if (headerRelSec < 0) return null;

  const hOff = headerRelSec * safeSecSize;
  const headerArr = Array.from(tailBytes.subarray(hOff, hOff + safeSecSize));
  if (headerArr.length < 92) return null;

  const headerSize = readU32Le(headerArr, 12);
  const storedHeaderCrc32 = readU32Le(headerArr, 16);
  let headerCrcValid = false;
  let computedHeaderCrc32 = 0;
  if (headerSize >= 92 && headerSize <= headerArr.length) {
    const hdrCopy = headerArr.slice(0, headerSize);
    hdrCopy[16] = 0;
    hdrCopy[17] = 0;
    hdrCopy[18] = 0;
    hdrCopy[19] = 0;
    computedHeaderCrc32 = crc32IeeePartition(hdrCopy);
    headerCrcValid = computedHeaderCrc32 === storedHeaderCrc32;
  }

  const myLba = readU64LeNumber(headerArr, 24) || tailStartLba + headerRelSec;
  const firstUsableLba = readU64LeNumber(headerArr, 40) || 34;
  const lastUsableLba = readU64LeNumber(headerArr, 48) || Math.max(34, totalSectors - 34);
  const diskGuid = formatGuid(headerArr, 56);
  const entryStartLba = readU64LeNumber(headerArr, 72);
  const numEntries = readU32Le(headerArr, 80) || 128;
  const entrySize = Math.min(4096, Math.max(128, readU32Le(headerArr, 84) || 128));
  const storedEntriesCrc32 = readU32Le(headerArr, 88);

  const relEntryByteOffset = (entryStartLba - tailStartLba) * safeSecSize;
  const expectedArrayBytes = numEntries * entrySize;
  let entriesCrcValid = false;
  let computedEntriesCrc32 = 0;
  const entries: PartitionEntryRecord[] = [];

  if (
    relEntryByteOffset >= 0 &&
    expectedArrayBytes > 0 &&
    expectedArrayBytes <= 1024 * 1024 &&
    relEntryByteOffset + expectedArrayBytes <= tailBytes.length
  ) {
    const arrSlice = tailBytes.subarray(relEntryByteOffset, relEntryByteOffset + expectedArrayBytes);
    computedEntriesCrc32 = crc32IeeePartition(arrSlice);
    entriesCrcValid = computedEntriesCrc32 === storedEntriesCrc32;

    const arrBytes = Array.from(arrSlice);
    for (let i = 0; i < numEntries; i++) {
      const eOff = i * entrySize;
      if (eOff + 128 > arrBytes.length) break;
      const typeGuid = formatGuid(arrBytes, eOff);
      if (typeGuid === '00000000-0000-0000-0000-000000000000') continue;
      const partitionGuid = formatGuid(arrBytes, eOff + 16);
      const firstLba = readU64LeNumber(arrBytes, eOff + 32);
      const lastLba = readU64LeNumber(arrBytes, eOff + 40);
      const attrFlagsLo = readU32Le(arrBytes, eOff + 48);
      const name = decodeUtf16LeName(arrBytes, eOff + 56, 72) || `Backup Partition #${entries.length + 1}`;
      const sectorCount = lastLba >= firstLba ? lastLba - firstLba + 1 : 0;
      if (sectorCount === 0 || firstLba === 0) continue;
      entries.push({
        index: i + 1,
        scheme: 'GPT',
        typeName: GPT_TYPE_GUIDS[typeGuid] || 'GPT Custom / Vendor Partition',
        typeCodeOrGuid: typeGuid,
        partitionGuid,
        name,
        bootable: (attrFlagsLo & 0x04) !== 0,
        startLba: firstLba,
        endLba: lastLba,
        sectorCount,
        sizeGb: Number(((sectorCount * safeSecSize) / (1024 * 1024 * 1024)).toFixed(2)),
        is4kAligned: (firstLba * safeSecSize) % 4096 === 0
      });
    }
  }

  return {
    found: true,
    headerLba: myLba,
    headerCrcValid,
    entriesCrcValid,
    storedHeaderCrc32,
    computedHeaderCrc32,
    storedEntriesCrc32,
    computedEntriesCrc32,
    diskGuid,
    firstUsableLba,
    lastUsableLba,
    partitionEntryLba: entryStartLba,
    numEntries,
    entrySize,
    entries
  };
}

/**
 * Inspects a single 512B+ sector buffer for NTFS / exFAT / FAT32 Volume Boot Record signatures.
 */
export function detectVbrBootInfo(bytes: number[]): VbrBootInfo | null {
  if (bytes.length < 512) return null;
  const sigValid = bytes[510] === 0x55 && bytes[511] === 0xaa;
  const oemBytes = bytes.slice(3, 11);
  const oemId = oemBytes
    .map(b => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ' '))
    .join('')
    .trim();

  if (oemId.startsWith('NTFS')) {
    const bps = readU16Le(bytes, 11) || 512;
    const rawSpc = bytes[13] || 8;
    const clusterSizeBytes = rawSpc >= 128 ? 1 << (256 - rawSpc) : bps * rawSpc;
    const spc = rawSpc >= 128 ? Math.max(1, clusterSizeBytes / bps) : rawSpc;
    return {
      filesystem: 'NTFS',
      oemId,
      bytesPerSector: bps,
      sectorsPerCluster: spc,
      clusterSizeBytes,
      signatureValid: sigValid
    };
  }

  if (oemId.startsWith('EXFAT')) {
    const bpsShift = bytes[108] || 9;
    const spcShift = bytes[109] || 3;
    const bps = 1 << Math.min(16, Math.max(9, bpsShift));
    const spc = 1 << Math.min(25, spcShift);
    return {
      filesystem: 'exFAT',
      oemId,
      bytesPerSector: bps,
      sectorsPerCluster: spc,
      clusterSizeBytes: bps * spc,
      signatureValid: sigValid
    };
  }

  // Windows BitLocker (-FVE-FS-) Encrypted Volume Boot Record
  const fveSig = String.fromCharCode(...bytes.slice(3, 11));
  if (fveSig === '-FVE-FS-') {
    const bps = readU16Le(bytes, 11) || 512;
    const spc = bytes[13] || 8;
    return {
      filesystem: 'BitLocker',
      oemId: fveSig,
      bytesPerSector: bps,
      sectorsPerCluster: spc,
      clusterSizeBytes: bps * spc,
      signatureValid: sigValid,
      encryptedKind: 'BitLocker',
      encryptedNote:
        'Windows BitLocker (-FVE-FS-) 암호화 볼륨이 감지되었습니다. 복구 키(48자리)로 잠금을 해제해야 파일 시스템을 복호화할 수 있습니다.'
    };
  }

  // Linux LUKS Header ("LUKS\xBA\xBE")
  if (
    bytes[0] === 0x4c &&
    bytes[1] === 0x55 &&
    bytes[2] === 0x4b &&
    bytes[3] === 0x53 &&
    bytes[4] === 0xba &&
    bytes[5] === 0xbe
  ) {
    const luksVer = (bytes[6] << 8) | bytes[7];
    return {
      filesystem: 'LUKS',
      oemId: `LUKS v${luksVer || 1}`,
      bytesPerSector: 512,
      sectorsPerCluster: 8,
      clusterSizeBytes: 4096,
      signatureValid: true,
      encryptedKind: 'LUKS',
      encryptedNote: `Linux LUKS v${luksVer || 1} 암호화 컨테이너가 감지되었습니다. 암호 키(Passphrase/Keyfile)로 복호화한 후 스캔해야 합니다.`
    };
  }

  const fat32Label = String.fromCharCode(...bytes.slice(82, 87)).trim();
  if (fat32Label === 'FAT32') {
    const bps = readU16Le(bytes, 11) || 512;
    const spc = bytes[13] || 8;
    return {
      filesystem: 'FAT32',
      oemId: oemId || 'FAT32',
      bytesPerSector: bps,
      sectorsPerCluster: spc,
      clusterSizeBytes: bps * spc,
      signatureValid: sigValid
    };
  }

  return null;
}

export interface ExtendedFilesystemSignature {
  filesystem: 'NTFS' | 'FAT32' | 'exFAT' | 'ext4' | 'ext3' | 'ext2' | 'XFS' | 'Btrfs' | 'HFS+' | 'APFS' | 'Linux Swap' | 'BitLocker' | 'LUKS';
  estimatedSectors: number;
  blockOrClusterBytes: number;
  signatureValid: boolean;
  volumeLabel?: string;
  encryptedKind?: 'BitLocker' | 'LUKS' | null;
  detailNote: string;
}

/**
 * Probes a >=4KB buffer starting at a partition candidate LBA for VBRs and multi-OS superblocks
 * (NTFS, FAT32, exFAT, BitLocker, LUKS, ext2/3/4 at +1024B, XFS at +0, HFS+/HFSX at +1024B, APFS at +32B, Linux Swap at +4086B).
 */
export function detectExtendedSuperblockInfo(
  probeBytes: Uint8Array,
  sectorSize: number,
  totalDiskSectors: number
): ExtendedFilesystemSignature | null {
  const safeSecSize = sectorSize >= 512 ? sectorSize : 512;
  if (probeBytes.length < 512) return null;

  const firstSectorArr = Array.from(probeBytes.subarray(0, 512));
  const vbr = detectVbrBootInfo(firstSectorArr);
  if (vbr && vbr.signatureValid) {
    if (vbr.filesystem === 'BitLocker') {
      const fveSec = readU64LeNumber(firstSectorArr, 0x28) || readU32Le(firstSectorArr, 32);
      const estSec = fveSec > 16 && fveSec <= totalDiskSectors ? fveSec : Math.max(2048, Math.floor(totalDiskSectors * 0.25));
      return {
        filesystem: 'BitLocker',
        estimatedSectors: estSec,
        blockOrClusterBytes: vbr.clusterSizeBytes,
        signatureValid: true,
        encryptedKind: 'BitLocker',
        detailNote: `BitLocker Encrypted Volume (-FVE-FS-, ${vbr.bytesPerSector}B/sec)`
      };
    } else if (vbr.filesystem === 'LUKS') {
      const payloadSec = readU64BeNumber(probeBytes, 8);
      const estSec = payloadSec > 16 && payloadSec <= totalDiskSectors ? payloadSec : Math.max(2048, Math.floor(totalDiskSectors * 0.25));
      return {
        filesystem: 'LUKS',
        estimatedSectors: estSec,
        blockOrClusterBytes: 4096,
        signatureValid: true,
        encryptedKind: 'LUKS',
        detailNote: `Linux LUKS Encrypted Container (${vbr.oemId})`
      };
    } else if (vbr.filesystem === 'NTFS') {
      const ntfsTotalSec = readU64LeNumber(firstSectorArr, 0x28);
      if (ntfsTotalSec > 16 && ntfsTotalSec <= totalDiskSectors) {
        return {
          filesystem: 'NTFS',
          estimatedSectors: ntfsTotalSec,
          blockOrClusterBytes: vbr.clusterSizeBytes,
          signatureValid: true,
          detailNote: `NTFS VBR (${vbr.bytesPerSector}B/sec, ${vbr.sectorsPerCluster}spc)`
        };
      }
    } else if (vbr.filesystem === 'FAT32') {
      const fatTotalSec = readU32Le(firstSectorArr, 32) || readU16Le(firstSectorArr, 19);
      const label = decodeAsciiTrimmed(firstSectorArr, 71, 11);
      if (fatTotalSec > 16 && fatTotalSec <= totalDiskSectors) {
        return {
          filesystem: 'FAT32',
          estimatedSectors: fatTotalSec,
          blockOrClusterBytes: vbr.clusterSizeBytes,
          signatureValid: true,
          volumeLabel: label && label !== 'NO NAME' ? label : undefined,
          detailNote: `FAT32 BPB (${vbr.clusterSizeBytes}B cluster)`
        };
      }
    } else if (vbr.filesystem === 'exFAT') {
      const volLen = readU64LeNumber(firstSectorArr, 72);
      if (volLen > 16 && volLen <= totalDiskSectors) {
        return {
          filesystem: 'exFAT',
          estimatedSectors: volLen,
          blockOrClusterBytes: vbr.clusterSizeBytes,
          signatureValid: true,
          detailNote: `exFAT VBR (${vbr.clusterSizeBytes}B cluster)`
        };
      }
    }
  }

  // XFS Superblock at +0 ("XFSB")
  if (
    probeBytes[0] === 0x58 &&
    probeBytes[1] === 0x46 &&
    probeBytes[2] === 0x53 &&
    probeBytes[3] === 0x42 &&
    probeBytes.length >= 128
  ) {
    const blkSz = readU32Be(probeBytes, 4);
    const dblocks = readU64BeNumber(probeBytes, 8);
    if (blkSz >= 512 && blkSz <= 65536 && (blkSz & (blkSz - 1)) === 0 && dblocks > 16) {
      const estSec = Math.min(totalDiskSectors, Math.floor((dblocks * blkSz) / safeSecSize));
      const label = decodeAsciiTrimmed(probeBytes, 108, 12);
      return {
        filesystem: 'XFS',
        estimatedSectors: estSec,
        blockOrClusterBytes: blkSz,
        signatureValid: true,
        volumeLabel: label || undefined,
        detailNote: `XFS Superblock (blk=${blkSz}B, dblocks=${dblocks})`
      };
    }
  }

  // Apple APFS Container Superblock ("NXSB" at offset +32 after 32B obj_phys_t header)
  if (
    probeBytes.length >= 64 &&
    probeBytes[32] === 0x4e &&
    probeBytes[33] === 0x58 &&
    probeBytes[34] === 0x53 &&
    probeBytes[35] === 0x42
  ) {
    const blkSz = readU32Le(Array.from(probeBytes.subarray(0, 64)), 36);
    const blkCount = readU64LeNumber(Array.from(probeBytes.subarray(0, 64)), 40);
    if (blkSz >= 4096 && blkSz <= 65536 && blkCount > 8) {
      const estSec = Math.min(totalDiskSectors, Math.floor((blkCount * blkSz) / safeSecSize));
      return {
        filesystem: 'APFS',
        estimatedSectors: estSec,
        blockOrClusterBytes: blkSz,
        signatureValid: true,
        detailNote: `APFS Container NXSB (${blkSz}B blocks)`
      };
    }
  }

  // Linux ext2/ext3/ext4 Superblock at +1024B (magic 0xEF53 at +0x38 = 1080)
  if (probeBytes.length >= 1380) {
    const sbArr = Array.from(probeBytes.subarray(1024, Math.min(probeBytes.length, 2048)));
    if (sbArr.length >= 256 && readU16Le(sbArr, 0x38) === 0xef53) {
      const logBlkSz = readU32Le(sbArr, 0x18);
      if (logBlkSz <= 6) {
        const blkSz = 1024 << logBlkSz;
        const incompat = readU32Le(sbArr, 0x60);
        const compat = readU32Le(sbArr, 0x5c);
        const blocksLo = readU32Le(sbArr, 0x04);
        const blocksHi = (incompat & 0x80) !== 0 && sbArr.length >= 0x154 ? readU32Le(sbArr, 0x150) : 0;
        const totalBlocks = blocksHi * 4294967296 + blocksLo;
        const estSec = Math.min(totalDiskSectors, Math.floor((totalBlocks * blkSz) / safeSecSize));
        if (estSec > 16) {
          const isExt4 = (incompat & 0x40) !== 0 || (incompat & 0x80) !== 0;
          const isExt3 = !isExt4 && (compat & 0x04) !== 0;
          const fs: 'ext4' | 'ext3' | 'ext2' = isExt4 ? 'ext4' : isExt3 ? 'ext3' : 'ext2';
          const label = decodeAsciiTrimmed(sbArr, 0x78, 16);
          return {
            filesystem: fs,
            estimatedSectors: estSec,
            blockOrClusterBytes: blkSz,
            signatureValid: true,
            volumeLabel: label || undefined,
            detailNote: `${fs} Superblock 0xEF53 (blk=${blkSz}B)`
          };
        }
      }
    }

    // Apple HFS+ / HFSX Volume Header at +1024B ("H+" 0x482B or "HX" 0x4858)
    const hfsSig = readU16Be(probeBytes, 1024);
    const hfsVer = readU16Be(probeBytes, 1026);
    if ((hfsSig === 0x482b && hfsVer === 4) || (hfsSig === 0x4858 && hfsVer === 5)) {
      const blkSz = readU32Be(probeBytes, 1024 + 40);
      const totalBlks = readU32Be(probeBytes, 1024 + 44);
      if (blkSz >= 512 && blkSz <= 65536 && totalBlks > 8) {
        const estSec = Math.min(totalDiskSectors, Math.floor((totalBlks * blkSz) / safeSecSize));
        return {
          filesystem: 'HFS+',
          estimatedSectors: estSec,
          blockOrClusterBytes: blkSz,
          signatureValid: true,
          detailNote: `${hfsSig === 0x4858 ? 'HFSX' : 'HFS+'} Volume Header (${blkSz}B block)`
        };
      }
    }
  }

  // Linux Swap at offset 4086 ("SWAPSPACE2" / "SWAP-SPACE")
  if (probeBytes.length >= 4096) {
    const swapTag = decodeAsciiTrimmed(probeBytes, 4086, 10);
    if (swapTag === 'SWAPSPACE2' || swapTag === 'SWAP-SPACE') {
      const lastPage = readU32Le(Array.from(probeBytes.subarray(1024, 1040)), 4);
      const estSec = Math.min(totalDiskSectors, Math.floor(((lastPage + 1) * 4096) / safeSecSize));
      const label = decodeAsciiTrimmed(probeBytes, 1052, 16);
      if (estSec > 8) {
        return {
          filesystem: 'Linux Swap',
          estimatedSectors: estSec,
          blockOrClusterBytes: 4096,
          signatureValid: true,
          volumeLabel: label || undefined,
          detailNote: `${swapTag} (${lastPage + 1} pages)`
        };
      }
    }
  }

  return null;
}

/**
 * Inspects a buffer read at partitionStart + 0x10000 (64 KiB) for a Btrfs superblock ("_BHRfS_M" at +0x40).
 */
export function detectBtrfsSuperblockAt64K(
  sbBytes: Uint8Array,
  sectorSize: number,
  totalDiskSectors: number
): ExtendedFilesystemSignature | null {
  if (sbBytes.length < 0x180) return null;
  const sig = String.fromCharCode(...Array.from(sbBytes.subarray(0x40, 0x48)));
  if (sig !== '_BHRfS_M') return null;
  const sbArr = Array.from(sbBytes.subarray(0, 0x200));
  const totalBytes = readU64LeNumber(sbArr, 0x70);
  const sectorSz = readU32Le(sbArr, 0x90) || 4096;
  const safeSecSize = sectorSize >= 512 ? sectorSize : 512;
  const estSec = Math.min(totalDiskSectors, Math.floor(totalBytes / safeSecSize));
  if (estSec <= 16) return null;
  const label = decodeAsciiTrimmed(sbArr, 0x12b, 64);
  return {
    filesystem: 'Btrfs',
    estimatedSectors: estSec,
    blockOrClusterBytes: sectorSz,
    signatureValid: true,
    volumeLabel: label || undefined,
    detailNote: `Btrfs Superblock (${sectorSz}B sectorsize)`
  };
}

