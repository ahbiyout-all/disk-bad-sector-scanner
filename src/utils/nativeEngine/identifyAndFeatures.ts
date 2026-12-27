/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - ATA/NVMe Identify Decoders, Hardware Feature Commands & SMART Extended Logs
 * Extracted from nativeDriveEngine.ts for clean modularization and unit testability.
 */

import {
  DiskDrive,
  DriveFeatureStatus,
  DriveIdentifyField,
  DriveIdentifySnapshot,
  SmartExtendedLogsResponse
} from '../../types';
import {
  getMountedBrowserImageEntry,
  isBrowserMountedDrive,
  readMountedBrowserImageRange
} from '../browserImageMount';

function getIdentifyTauriInvokeFn(): ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null;
  const win = window as any;
  const invoke = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

function hasTauriRuntime(): boolean {
  return getIdentifyTauriInvokeFn() !== null;
}

function resolvePhysicalDriveIndex(drive: DiskDrive): number | null {
  if (!drive.id.startsWith('drive-tauri-physical-')) return null;
  const idx = parseInt(drive.id.replace('drive-tauri-physical-', ''), 10);
  return Number.isFinite(idx) && idx >= 0 ? idx : null;
}

function readAtaAsciiString(bytes: number[], startWord: number, wordCount: number): string {
  const chars: string[] = [];
  for (let w = 0; w < wordCount; w++) {
    const idx = (startWord + w) * 2;
    if (idx + 1 >= bytes.length) break;
    // ATA ASCII strings swap high and low bytes within each 16-bit word
    const c1 = bytes[idx + 1];
    const c2 = bytes[idx];
    if (c1 >= 32 && c1 <= 126) chars.push(String.fromCharCode(c1));
    if (c2 >= 32 && c2 <= 126) chars.push(String.fromCharCode(c2));
  }
  return chars.join('').trim();
}

function readLeU16(bytes: number[], wordIndex: number): number {
  const idx = wordIndex * 2;
  if (idx + 1 >= bytes.length) return 0;
  return (bytes[idx] | (bytes[idx + 1] << 8)) >>> 0;
}

function formatWordHex(val: number): string {
  return `0x${val.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function decodeAtaIdentifyBytes(bytes: number[]): DriveIdentifyField[] {
  if (bytes.length < 512) return [];
  const fields: DriveIdentifyField[] = [];

  const w0 = readLeU16(bytes, 0);
  const w47 = readLeU16(bytes, 47);
  const w49 = readLeU16(bytes, 49);
  const w53 = readLeU16(bytes, 53);
  const w63 = readLeU16(bytes, 63);
  const w69 = readLeU16(bytes, 69);
  const w75 = readLeU16(bytes, 75);
  const w76 = readLeU16(bytes, 76);
  const w78 = readLeU16(bytes, 78);
  const w80 = readLeU16(bytes, 80);
  const w82 = readLeU16(bytes, 82);
  const w83 = readLeU16(bytes, 83);
  const w85 = readLeU16(bytes, 85);
  const w86 = readLeU16(bytes, 86);
  const w88 = readLeU16(bytes, 88);
  const w91 = readLeU16(bytes, 91);
  const w94 = readLeU16(bytes, 94);
  const w106 = readLeU16(bytes, 106);
  const w128 = readLeU16(bytes, 128);
  const w169 = readLeU16(bytes, 169);
  const w217 = readLeU16(bytes, 217);

  // LBA48 total sectors (Words 100..103) and LBA28 fallback (Words 60..61)
  let lba48 = 0n;
  for (let i = 0; i < 4; i++) {
    lba48 |= BigInt(readLeU16(bytes, 100 + i)) << BigInt(i * 16);
  }
  const lba28 = BigInt((readLeU16(bytes, 60) | (readLeU16(bytes, 61) << 16)) >>> 0);
  const effectiveLba = lba48 > 0n ? lba48 : lba28;

  // Serial (10..19), Firmware (23..26), Model (27..46)
  const serial = readAtaAsciiString(bytes, 10, 10) || 'N/A';
  const firmware = readAtaAsciiString(bytes, 23, 4) || 'N/A';
  const model = readAtaAsciiString(bytes, 27, 20) || 'N/A';

  // WWN (Words 108..111)
  const wwnWords = [108, 109, 110, 111].map(w => readLeU16(bytes, w).toString(16).toUpperCase().padStart(4, '0'));

  // ATA Major Version (Word 80)
  let ataStd = 'ATA/ATAPI';
  if ((w80 & (1 << 11)) !== 0) ataStd = 'ACS-4 (ATA-11)';
  else if ((w80 & (1 << 10)) !== 0) ataStd = 'ACS-3 (ATA-10)';
  else if ((w80 & (1 << 9)) !== 0) ataStd = 'ACS-2 (ATA-9)';
  else if ((w80 & (1 << 8)) !== 0) ataStd = 'ATA8-ACS';
  else if ((w80 & (1 << 7)) !== 0) ataStd = 'ATA/ATAPI-7';

  // SATA speed (Word 76)
  const sataRates: string[] = [];
  if ((w76 & (1 << 1)) !== 0) sataRates.push('Gen1 (1.5Gb/s)');
  if ((w76 & (1 << 2)) !== 0) sataRates.push('Gen2 (3.0Gb/s)');
  if ((w76 & (1 << 3)) !== 0) sataRates.push('Gen3 (6.0Gb/s)');
  const ncqSupported = (w76 & (1 << 8)) !== 0;
  const ncqDepth = ncqSupported ? (w75 & 0x1F) + 1 : 0;

  // UDMA Modes (Word 88)
  const udmaSupportedMask = w88 & 0xFF;
  const udmaActiveMask = (w88 >> 8) & 0xFF;
  let maxUdma = -1;
  let activeUdma = -1;
  for (let b = 0; b <= 6; b++) {
    if ((udmaSupportedMask & (1 << b)) !== 0) maxUdma = b;
    if ((udmaActiveMask & (1 << b)) !== 0) activeUdma = b;
  }

  // Sector geometry (Word 106)
  const physPerLogicalExp = (w106 & 0xC000) === 0x4000 && (w106 & (1 << 13)) !== 0 ? (w106 & 0x0F) : 0;
  const logicalPerSector = (w106 & (1 << 12)) !== 0
    ? ((readLeU16(bytes, 117) | (readLeU16(bytes, 118) << 16)) >>> 0) * 2
    : 512;
  const physicalSectorBytes = logicalPerSector * Math.pow(2, physPerLogicalExp);

  // RPM (Word 217)
  const rpmLabel =
    w217 === 0x0001
      ? 'Non-Rotating Media (SSD / Flash)'
      : w217 > 0x0400 && w217 !== 0xFFFF
      ? `${w217.toLocaleString()} RPM`
      : 'Not Reported';

  fields.push(
    {
      wordIndex: '0',
      byteOffsetStart: 0,
      byteLength: 2,
      name: 'General Configuration',
      rawHex: formatWordHex(w0),
      decodedValue: (w0 & 0x8000) === 0 ? `ATA Device · ${(w0 & 0x0080) !== 0 ? 'Removable' : 'Fixed Media'}` : 'Non-ATA / ATAPI',
      category: 'General'
    },
    {
      wordIndex: '10..19',
      byteOffsetStart: 20,
      byteLength: 20,
      name: 'Serial Number (ATA ASCII)',
      rawHex: bytes.slice(20, 24).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      decodedValue: serial,
      category: 'General'
    },
    {
      wordIndex: '23..26',
      byteOffsetStart: 46,
      byteLength: 8,
      name: 'Firmware Revision',
      rawHex: bytes.slice(46, 54).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      decodedValue: firmware,
      category: 'General'
    },
    {
      wordIndex: '27..46',
      byteOffsetStart: 54,
      byteLength: 40,
      name: 'Model Number',
      rawHex: bytes.slice(54, 58).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      decodedValue: model,
      category: 'General'
    },
    {
      wordIndex: '108..111',
      byteOffsetStart: 216,
      byteLength: 8,
      name: 'World Wide Name (WWN)',
      rawHex: wwnWords.join('-'),
      decodedValue: `IEEE OUI-64: ${wwnWords.join('')}`,
      category: 'General'
    },
    {
      wordIndex: '80',
      byteOffsetStart: 160,
      byteLength: 2,
      name: 'ATA/ATAPI Major Version',
      rawHex: formatWordHex(w80),
      decodedValue: ataStd,
      category: 'General'
    },
    {
      wordIndex: '217',
      byteOffsetStart: 434,
      byteLength: 2,
      name: 'Nominal Media Rotation Rate',
      rawHex: formatWordHex(w217),
      decodedValue: rpmLabel,
      category: 'Geometry'
    },
    {
      wordIndex: lba48 > 0n ? '100..103' : '60..61',
      byteOffsetStart: lba48 > 0n ? 200 : 120,
      byteLength: lba48 > 0n ? 8 : 4,
      name: lba48 > 0n ? '48-bit LBA Addressable Sectors' : '28-bit LBA Addressable Sectors',
      rawHex: `0x${effectiveLba.toString(16).toUpperCase()}`,
      decodedValue: `${effectiveLba.toLocaleString()} sectors (${((Number(effectiveLba) * logicalPerSector) / (1024 ** 3)).toFixed(2)} GiB)`,
      category: 'Geometry'
    },
    {
      wordIndex: '106',
      byteOffsetStart: 212,
      byteLength: 2,
      name: 'Physical / Logical Sector Size',
      rawHex: formatWordHex(w106),
      decodedValue: `Logical ${logicalPerSector}B · Physical ${physicalSectorBytes}B`,
      category: 'Geometry'
    },
    {
      wordIndex: '47 / 49',
      byteOffsetStart: 94,
      byteLength: 6,
      name: 'Multiple R/W & DMA / LBA Caps',
      rawHex: `${formatWordHex(w47)} / ${formatWordHex(w49)}`,
      decodedValue: `Max ${w47 & 0xFF} sec/DRQ · DMA:${(w49 & (1 << 8)) !== 0 ? 'Yes' : 'No'} · LBA:${(w49 & (1 << 9)) !== 0 ? 'Yes' : 'No'}`,
      category: 'Transfer'
    },
    {
      wordIndex: '76 / 75',
      byteOffsetStart: 150,
      byteLength: 4,
      name: 'SATA Signaling & NCQ Depth',
      rawHex: `${formatWordHex(w76)} / ${formatWordHex(w75)}`,
      decodedValue: `${sataRates.length > 0 ? sataRates.join(', ') : 'Parallel/Bridge'} · NCQ: ${ncqSupported ? `Supported (QD ${ncqDepth})` : 'No'}`,
      category: 'Transfer'
    },
    {
      wordIndex: '78',
      byteOffsetStart: 156,
      byteLength: 2,
      name: 'SATA Capabilities (DIPM / SSP)',
      rawHex: formatWordHex(w78),
      decodedValue: `Device Initiated PM: ${(w78 & (1 << 3)) !== 0 ? 'Yes' : 'No'} · DevSleep: ${(w78 & (1 << 8)) !== 0 ? 'Yes' : 'No'}`,
      category: 'Power'
    },
    {
      wordIndex: '88 / 63',
      byteOffsetStart: 176,
      byteLength: 2,
      name: 'UltraDMA & Multiword DMA Modes',
      rawHex: `${formatWordHex(w88)} / ${formatWordHex(w63)}`,
      decodedValue: maxUdma >= 0 ? `Max UDMA${maxUdma} · Active ${activeUdma >= 0 ? `UDMA${activeUdma}` : 'None'}` : 'PIO / Non-UDMA',
      category: 'Transfer'
    },
    {
      wordIndex: '169 / 69',
      byteOffsetStart: 338,
      byteLength: 2,
      name: 'Data Set Management (TRIM)',
      rawHex: `${formatWordHex(w169)} / ${formatWordHex(w69)}`,
      decodedValue: `TRIM: ${(w169 & 1) !== 0 ? 'Supported' : 'No'} · RZAT/DRAT: ${(w69 & (1 << 5)) !== 0 ? 'Zero-Read' : (w69 & (1 << 14)) !== 0 ? 'Deterministic' : 'Standard'}`,
      category: 'Transfer'
    },
    {
      wordIndex: '82 / 85',
      byteOffsetStart: 164,
      byteLength: 2,
      name: 'SMART, Write Cache & Look-Ahead',
      rawHex: `${formatWordHex(w82)} / ${formatWordHex(w85)}`,
      decodedValue: `SMART: ${(w82 & 1) !== 0 ? ((w85 & 1) !== 0 ? 'Enabled' : 'Disabled') : 'Unsupported'} · Cache: ${(w82 & (1 << 5)) !== 0 ? ((w85 & (1 << 5)) !== 0 ? 'Enabled' : 'Disabled') : 'Unsupported'} · Look-Ahead: ${(w82 & (1 << 6)) !== 0 ? ((w85 & (1 << 6)) !== 0 ? 'Enabled' : 'Disabled') : 'Unsupported'}`,
      category: 'Power'
    },
    {
      wordIndex: '83 / 86',
      byteOffsetStart: 166,
      byteLength: 2,
      name: 'AAM, APM & 48-bit LBA Feature Set',
      rawHex: `${formatWordHex(w83)} / ${formatWordHex(w86)}`,
      decodedValue: `AAM: ${(w83 & (1 << 9)) !== 0 ? ((w86 & (1 << 9)) !== 0 ? 'Enabled' : 'Disabled') : 'Unsupported'} · APM: ${(w83 & (1 << 3)) !== 0 ? ((w86 & (1 << 3)) !== 0 ? 'Enabled' : 'Disabled') : 'Unsupported'}`,
      category: 'Power'
    },
    {
      wordIndex: '91',
      byteOffsetStart: 182,
      byteLength: 2,
      name: 'Current APM Level',
      rawHex: formatWordHex(w91),
      decodedValue: (w83 & (1 << 3)) !== 0 ? `0x${(w91 & 0xFF).toString(16).toUpperCase().padStart(2, '0')} (${w91 & 0xFF})` : 'N/A (APM Unsupported)',
      category: 'Power'
    },
    {
      wordIndex: '94',
      byteOffsetStart: 188,
      byteLength: 2,
      name: 'Current / Recommended AAM Value',
      rawHex: formatWordHex(w94),
      decodedValue: (w83 & (1 << 9)) !== 0
        ? `Current: 0x${(w94 & 0xFF).toString(16).toUpperCase().padStart(2, '0')} (${w94 & 0xFF}) · Vendor Rec: 0x${((w94 >> 8) & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`
        : 'N/A (AAM Unsupported)',
      category: 'Power'
    },
    {
      wordIndex: '128',
      byteOffsetStart: 256,
      byteLength: 2,
      name: 'Security Status & Freeze Lock',
      rawHex: formatWordHex(w128),
      decodedValue: `Supported: ${(w128 & 1) !== 0 ? 'Yes' : 'No'} · Enabled: ${(w128 & (1 << 1)) !== 0 ? 'Locked' : 'Unlocked'} · Frozen: ${(w128 & (1 << 3)) !== 0 ? 'Frozen' : 'Not Frozen'} · Enhanced Erase: ${(w128 & (1 << 5)) !== 0 ? 'Yes' : 'No'}`,
      category: 'Security'
    }
  );

  void w53;
  return fields;
}

export function decodeNvmeIdentifyBytes(bytes: number[]): DriveIdentifyField[] {
  if (bytes.length < 512) return [];
  const asciiSlice = (start: number, len: number) =>
    bytes
      .slice(start, start + len)
      .map(b => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ''))
      .join('')
      .trim();
  const u16At = (off: number) => ((bytes[off] || 0) | ((bytes[off + 1] || 0) << 8)) >>> 0;
  const u32At = (off: number) =>
    ((bytes[off] || 0) | ((bytes[off + 1] || 0) << 8) | ((bytes[off + 2] || 0) << 16) | ((bytes[off + 3] || 0) << 24)) >>> 0;

  const vid = u16At(0);
  const ssvid = u16At(2);
  const serial = asciiSlice(4, 20) || 'N/A';
  const model = asciiSlice(24, 40) || 'N/A';
  const fw = asciiSlice(64, 8) || 'N/A';
  const ver = u32At(80);
  const verMajor = (ver >> 16) & 0xFFFF;
  const verMinor = (ver >> 8) & 0xFF;
  const verTert = ver & 0xFF;
  const mdts = bytes[77] || 0;
  const wctempK = u16At(266);
  const cctempK = u16At(268);
  const npss = bytes[263] || 0;
  const apsta = bytes[265] || 0;
  const oncs = u16At(520); // may be beyond 512 preview, safely 0 if truncated

  return [
    {
      wordIndex: '0x00..0x03',
      byteOffsetStart: 0,
      byteLength: 4,
      name: 'PCI Vendor / Subsystem VID',
      rawHex: `0x${vid.toString(16).toUpperCase().padStart(4, '0')} / 0x${ssvid.toString(16).toUpperCase().padStart(4, '0')}`,
      decodedValue: `VID 0x${vid.toString(16).toUpperCase().padStart(4, '0')} · SSVID 0x${ssvid.toString(16).toUpperCase().padStart(4, '0')}`,
      category: 'General'
    },
    {
      wordIndex: '0x04..0x17',
      byteOffsetStart: 4,
      byteLength: 20,
      name: 'Serial Number (SN)',
      rawHex: bytes.slice(4, 8).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      decodedValue: serial,
      category: 'General'
    },
    {
      wordIndex: '0x18..0x3F',
      byteOffsetStart: 24,
      byteLength: 40,
      name: 'Model Number (MN)',
      rawHex: bytes.slice(24, 28).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      decodedValue: model,
      category: 'General'
    },
    {
      wordIndex: '0x40..0x47',
      byteOffsetStart: 64,
      byteLength: 8,
      name: 'Firmware Revision (FR)',
      rawHex: bytes.slice(64, 72).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      decodedValue: fw,
      category: 'General'
    },
    {
      wordIndex: '0x50..0x53',
      byteOffsetStart: 80,
      byteLength: 4,
      name: 'NVMe Spec Version (VER)',
      rawHex: `0x${ver.toString(16).toUpperCase().padStart(8, '0')}`,
      decodedValue: ver > 0 ? `NVMe ${verMajor}.${verMinor}.${verTert}` : 'N/A',
      category: 'Transfer'
    },
    {
      wordIndex: '0x4D',
      byteOffsetStart: 77,
      byteLength: 1,
      name: 'Max Data Transfer Size (MDTS)',
      rawHex: `0x${mdts.toString(16).toUpperCase().padStart(2, '0')}`,
      decodedValue: mdts > 0 ? `2^${mdts} pages (${Math.pow(2, mdts) * 4} KiB max)` : 'Unlimited',
      category: 'Transfer'
    },
    {
      wordIndex: '0x107..0x109',
      byteOffsetStart: 263,
      byteLength: 3,
      name: 'Power States (NPSS / APSTA)',
      rawHex: `${npss} / 0x${apsta.toString(16).toUpperCase().padStart(2, '0')}`,
      decodedValue: `${npss + 1} Power States · APST: ${(apsta & 1) !== 0 ? 'Supported' : 'No'}`,
      category: 'Power'
    },
    {
      wordIndex: '0x10A..0x10D',
      byteOffsetStart: 266,
      byteLength: 4,
      name: 'Warning / Critical Composite Temp',
      rawHex: `0x${wctempK.toString(16).toUpperCase()} / 0x${cctempK.toString(16).toUpperCase()}`,
      decodedValue: `${wctempK >= 273 ? `${wctempK - 273}°C` : 'N/A'} warn / ${cctempK >= 273 ? `${cctempK - 273}°C` : 'N/A'} critical`,
      category: 'Power'
    }
  ];

  void oncs;
}

export async function queryTauriDriveIdentify(drive: DiskDrive): Promise<DriveIdentifySnapshot> {
  if (isBrowserMountedDrive(drive)) {
    try {
      const entry = getMountedBrowserImageEntry(drive.id);
      const rawArr = entry
        ? Array.from(await readMountedBrowserImageRange(drive.id, 0, entry.sectorSize))
        : [];
      const fields: DriveIdentifyField[] = [
        { wordIndex: 'LBA 0', byteOffsetStart: 0, byteLength: 64, name: 'Model / Volume', rawHex: '-', decodedValue: drive.model, category: 'General' },
        { wordIndex: 'Geometry', byteOffsetStart: 0, byteLength: 4, name: 'Logical Sector Size', rawHex: '-', decodedValue: `${entry?.sectorSize || 512} Bytes`, category: 'Geometry' },
        { wordIndex: 'Capacity', byteOffsetStart: 0, byteLength: 8, name: 'Total LBA Sectors', rawHex: '-', decodedValue: drive.totalSectors.toLocaleString(), category: 'Geometry' },
        {
          wordIndex: 'Partition',
          byteOffsetStart: 510,
          byteLength: 2,
          name: 'Partition Table Scheme',
          rawHex: rawArr.length >= 512 ? `0x${rawArr[510].toString(16).padStart(2, '0')}${rawArr[511].toString(16).padStart(2, '0')}` : '-',
          decodedValue: drive.hardwareSpecs?.partitionStyle || 'MBR (Master Boot Record)',
          category: 'General'
        },
        {
          wordIndex: 'Engine',
          byteOffsetStart: 0,
          byteLength: 4,
          name: 'I/O Interface',
          rawHex: '-',
          decodedValue: entry?.isOpfsBacked ? 'OPFS Persistent Volume' : 'Browser File.slice() CoW',
          category: 'Transfer'
        }
      ];
      return {
        supported: true,
        protocol: 'ATA',
        rawBytes: rawArr,
        decodedFields: fields
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        supported: false,
        protocol: 'UNSUPPORTED',
        rawBytes: [],
        decodedFields: [],
        reason: `브라우저 이미지 LBA 0 Identify 조회 실패: ${msg}`
      };
    }
  }

  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (!hasTauriRuntime() || driveIndex === null) {
    return {
      supported: false,
      protocol: 'UNSUPPORTED',
      rawBytes: [],
      decodedFields: [],
      reason: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 512바이트 Drive Identify 원시 데이터를 조회할 수 있습니다.'
    };
  }
  try {
    const res: any = await (window as any).__TAURI__.core.invoke('get_drive_identify_data', { driveIndex });
    const supported = Boolean(res?.supported);
    const protocol: DriveIdentifySnapshot['protocol'] =
      res?.protocol === 'ATA' || res?.protocol === 'NVMe' ? res.protocol : 'UNSUPPORTED';
    const rawBytes: number[] = Array.isArray(res?.rawBytes) ? res.rawBytes.map((n: any) => Number(n) & 0xFF) : [];
    const decodedFields =
      supported && protocol === 'ATA'
        ? decodeAtaIdentifyBytes(rawBytes)
        : supported && protocol === 'NVMe'
        ? decodeNvmeIdentifyBytes(rawBytes)
        : [];
    return {
      supported,
      protocol,
      rawBytes,
      decodedFields,
      reason: typeof res?.reason === 'string' ? res.reason : undefined
    };
  } catch (err: any) {
    return {
      supported: false,
      protocol: 'UNSUPPORTED',
      rawBytes: [],
      decodedFields: [],
      reason: `Identify 조회 실패: ${err?.message || 'IOCTL Error'}`
    };
  }
}

export async function queryTauriDriveFeatures(drive: DiskDrive): Promise<DriveFeatureStatus> {
  if (isBrowserMountedDrive(drive)) {
    return {
      driveIndex: 0,
      protocol: 'ATA',
      isAtaPassthroughAvailable: false,
      powerMode: 'active_idle',
      aamSupported: false,
      aamEnabled: false,
      aamCurrent: null,
      aamRecommended: null,
      apmSupported: false,
      apmEnabled: false,
      apmCurrent: null,
      pmSupported: false,
      writeCacheSupported: true,
      writeCacheEnabled: true,
      readLookAheadSupported: true,
      readLookAheadEnabled: true,
      reason: '브라우저 마운트 디스크 이미지(File.slice/OPFS) 모드로 동작 중입니다. 하드웨어 AAM/APM 레지스터 제어는 물리 디스크 전용입니다.'
    };
  }

  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (!hasTauriRuntime() || driveIndex === null) {
    return {
      driveIndex: driveIndex ?? 0,
      protocol: 'UNSUPPORTED',
      isAtaPassthroughAvailable: false,
      powerMode: 'unknown',
      aamSupported: false,
      aamEnabled: false,
      aamCurrent: null,
      aamRecommended: null,
      apmSupported: false,
      apmEnabled: false,
      apmCurrent: null,
      pmSupported: false,
      writeCacheSupported: false,
      writeCacheEnabled: false,
      readLookAheadSupported: false,
      readLookAheadEnabled: false,
      reason: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 ATA/NVMe 하드웨어 기능 제어를 사용할 수 있습니다.'
    };
  }
  try {
    const res: any = await (window as any).__TAURI__.core.invoke('get_drive_features', { driveIndex });
    return {
      driveIndex,
      protocol: res?.protocol === 'ATA' || res?.protocol === 'NVMe' ? res.protocol : 'UNSUPPORTED',
      isAtaPassthroughAvailable: Boolean(res?.isAtaPassthroughAvailable),
      powerMode:
        res?.powerMode === 'active_idle' || res?.powerMode === 'standby' || res?.powerMode === 'sleep'
          ? res.powerMode
          : 'unknown',
      aamSupported: Boolean(res?.aamSupported),
      aamEnabled: Boolean(res?.aamEnabled),
      aamCurrent: typeof res?.aamCurrent === 'number' ? res.aamCurrent : null,
      aamRecommended: typeof res?.aamRecommended === 'number' ? res.aamRecommended : null,
      apmSupported: Boolean(res?.apmSupported),
      apmEnabled: Boolean(res?.apmEnabled),
      apmCurrent: typeof res?.apmCurrent === 'number' ? res.apmCurrent : null,
      pmSupported: Boolean(res?.pmSupported),
      writeCacheSupported: Boolean(res?.writeCacheSupported),
      writeCacheEnabled: Boolean(res?.writeCacheEnabled),
      readLookAheadSupported: Boolean(res?.readLookAheadSupported),
      readLookAheadEnabled: Boolean(res?.readLookAheadEnabled),
      reason: typeof res?.reason === 'string' ? res.reason : undefined
    };
  } catch (err: any) {
    return {
      driveIndex,
      protocol: 'UNSUPPORTED',
      isAtaPassthroughAvailable: false,
      powerMode: 'unknown',
      aamSupported: false,
      aamEnabled: false,
      aamCurrent: null,
      aamRecommended: null,
      apmSupported: false,
      apmEnabled: false,
      apmCurrent: null,
      pmSupported: false,
      writeCacheSupported: false,
      writeCacheEnabled: false,
      readLookAheadSupported: false,
      readLookAheadEnabled: false,
      reason: `하드웨어 기능 조회 실패: ${err?.message || 'IOCTL Error'}`
    };
  }
}

async function invokeFeatureCommand(command: string, args: Record<string, unknown>): Promise<{ success: boolean; message: string }> {
  if (!hasTauriRuntime()) {
    return {
      success: false,
      message: 'Tauri 데스크톱 네이티브 IPC 환경이 필요합니다.'
    };
  }
  try {
    const res: any = await (window as any).__TAURI__.core.invoke(command, args);
    return {
      success: Boolean(res?.success),
      message: String(res?.message || (res?.success ? '명령 실행 완료' : '컨트롤러가 명령을 거부했습니다.'))
    };
  } catch (err: any) {
    return {
      success: false,
      message: `명령 전송 오류: ${err?.message || 'IOCTL Error'}`
    };
  }
}

export async function invokeTauriSetAam(drive: DiskDrive, enable: boolean, level: number) {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (driveIndex === null) return { success: false, message: '물리 디스크 핸들이 아닙니다.' };
  return invokeFeatureCommand('set_drive_aam', { driveIndex, enable, level: Math.max(0x80, Math.min(0xFE, Math.round(level))) });
}

export async function invokeTauriSetApm(drive: DiskDrive, enable: boolean, level: number) {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (driveIndex === null) return { success: false, message: '물리 디스크 핸들이 아닙니다.' };
  return invokeFeatureCommand('set_drive_apm', { driveIndex, enable, level: Math.max(0x01, Math.min(0xFE, Math.round(level))) });
}

export async function invokeTauriSetWriteCache(drive: DiskDrive, enable: boolean) {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (driveIndex === null) return { success: false, message: '물리 디스크 핸들이 아닙니다.' };
  return invokeFeatureCommand('set_drive_write_cache', { driveIndex, enable });
}

export async function invokeTauriSetReadLookAhead(drive: DiskDrive, enable: boolean) {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (driveIndex === null) return { success: false, message: '물리 디스크 핸들이 아닙니다.' };
  return invokeFeatureCommand('set_drive_read_look_ahead', { driveIndex, enable });
}

export async function invokeTauriSetStandbyTimer(drive: DiskDrive, timerCode: number) {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (driveIndex === null) return { success: false, message: '물리 디스크 핸들이 아닙니다.' };
  return invokeFeatureCommand('set_drive_standby_timer', { driveIndex, timerCode: Math.max(0, Math.min(255, Math.round(timerCode))) });
}

export async function invokeTauriSpindownNow(drive: DiskDrive) {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (driveIndex === null) return { success: false, message: '물리 디스크 핸들이 아닙니다.' };
  return invokeFeatureCommand('spindown_drive_now', { driveIndex });
}

export async function queryTauriSmartExtendedLogs(drive: DiskDrive): Promise<SmartExtendedLogsResponse> {
  const driveIndex = resolvePhysicalDriveIndex(drive);
  if (!hasTauriRuntime() || driveIndex === null) {
    return {
      supported: false,
      protocol: 'UNSUPPORTED',
      selfTestLogs: [],
      errorLogs: [],
      totalErrorCount: 0,
      reason: 'Tauri 데스크톱 네이티브 IPC 환경(Windows 관리자 권한)에서만 펌웨어 Self-Test / 오류 로그(06h/01h)를 조회할 수 있습니다.'
    };
  }
  try {
    const res: any = await (window as any).__TAURI__.core.invoke('get_smart_extended_logs', { driveIndex });
    return {
      supported: Boolean(res?.supported),
      protocol: res?.protocol === 'ATA' || res?.protocol === 'NVMe' ? res.protocol : 'UNSUPPORTED',
      selfTestLogs: Array.isArray(res?.selfTestLogs) ? res.selfTestLogs : [],
      errorLogs: Array.isArray(res?.errorLogs) ? res.errorLogs : [],
      totalErrorCount: typeof res?.totalErrorCount === 'number' ? res.totalErrorCount : 0,
      reason: typeof res?.reason === 'string' ? res.reason : undefined
    };
  } catch (err: any) {
    return {
      supported: false,
      protocol: 'UNSUPPORTED',
      selfTestLogs: [],
      errorLogs: [],
      totalErrorCount: 0,
      reason: `확장 로그 조회 실패: ${err?.message || 'IOCTL Error'}`
    };
  }
}
