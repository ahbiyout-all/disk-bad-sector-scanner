/**
 * @file storedZip.ts
 * @brief Zero-dependency PKZIP Stored (method=0) archive builder with IEEE CRC32 & UTF-8 filenames.
 *        Produces spec-compliant .zip archives directly from recovered binary payloads in browser or desktop.
 * @license Apache-2.0
 */

export interface StoredZipInputEntry {
  name: string;
  bytes: Uint8Array;
  modifiedAt?: Date;
}

const ZIP_CRC32_TABLE: Uint32Array = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function updateCrc32Ieee(runningCrc: number, bytes: Uint8Array): number {
  let crc = runningCrc >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = ZIP_CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return crc >>> 0;
}

export function finalizeCrc32Ieee(runningCrc: number): number {
  return (~runningCrc) >>> 0;
}

export function computeCrc32Ieee(bytes: Uint8Array): number {
  return finalizeCrc32Ieee(updateCrc32Ieee(0xffffffff, bytes));
}

function sanitizeZipEntryName(rawName: string): string {
  const cleaned = rawName
    .replace(/\\/g, '/')
    .split('/')
    .filter(seg => seg && seg !== '.' && seg !== '..')
    .map(seg => seg.replace(/[:*?"<>|\x00-\x1f]/g, '_'))
    .join('/');
  return cleaned || 'recovered_file.bin';
}

function deduplicateName(name: string, used: Set<string>): string {
  const key = name.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return name;
  }
  const slashIdx = name.lastIndexOf('/');
  const dir = slashIdx >= 0 ? name.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? name.slice(slashIdx + 1) : name;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  let counter = 2;
  while (counter < 100000) {
    const candidate = `${dir}${stem} (${counter})${ext}`;
    const cKey = candidate.toLowerCase();
    if (!used.has(cKey)) {
      used.add(cKey);
      return candidate;
    }
    counter++;
  }
  const fallback = `${dir}${stem}_${Date.now()}${ext}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const safeDate = Number.isFinite(date.getTime()) ? date : new Date();
  const year = Math.max(1980, Math.min(2107, safeDate.getFullYear()));
  const month = safeDate.getMonth() + 1;
  const day = safeDate.getDate();
  const hours = safeDate.getHours();
  const mins = safeDate.getMinutes();
  const secs = Math.floor(safeDate.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((mins & 0x3f) << 5) | (secs & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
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

/**
 * Builds a complete Stored (uncompressed, method=0) PKZIP archive in memory.
 */
export function buildStoredZipUint8Array(entries: StoredZipInputEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const usedNames = new Set<string>();
  const now = new Date();

  interface PreparedEntry {
    nameBytes: Uint8Array;
    payload: Uint8Array;
    crc32: number;
    dosTime: number;
    dosDate: number;
    localHeaderOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let localAreaBytes = 0;
  let centralAreaBytes = 0;

  for (const raw of entries) {
    const uniqueName = deduplicateName(sanitizeZipEntryName(raw.name), usedNames);
    const nameBytes = encoder.encode(uniqueName);
    const payload = raw.bytes;
    const crc32 = computeCrc32Ieee(payload);
    const { dosTime, dosDate } = toDosTimeDate(raw.modifiedAt ?? now);

    prepared.push({
      nameBytes,
      payload,
      crc32,
      dosTime,
      dosDate,
      localHeaderOffset: localAreaBytes
    });

    localAreaBytes += 30 + nameBytes.length + payload.length;
    centralAreaBytes += 46 + nameBytes.length;
  }

  const totalSize = localAreaBytes + centralAreaBytes + 22;
  const out = new Uint8Array(totalSize);
  let pos = 0;

  // 1. Local File Headers + Payloads
  for (const item of prepared) {
    writeU32Le(out, pos, 0x04034b50); // PK\x03\x04
    writeU16Le(out, pos + 4, 20); // version needed: 2.0
    writeU16Le(out, pos + 6, 0x0800); // UTF-8 filename flag
    writeU16Le(out, pos + 8, 0); // method: 0 (Stored)
    writeU16Le(out, pos + 10, item.dosTime);
    writeU16Le(out, pos + 12, item.dosDate);
    writeU32Le(out, pos + 14, item.crc32);
    writeU32Le(out, pos + 18, item.payload.length);
    writeU32Le(out, pos + 22, item.payload.length);
    writeU16Le(out, pos + 26, item.nameBytes.length);
    writeU16Le(out, pos + 28, 0); // extra length
    out.set(item.nameBytes, pos + 30);
    pos += 30 + item.nameBytes.length;
    out.set(item.payload, pos);
    pos += item.payload.length;
  }

  // 2. Central Directory
  const centralDirOffset = pos;
  for (const item of prepared) {
    writeU32Le(out, pos, 0x02014b50); // PK\x01\x02
    writeU16Le(out, pos + 4, 20); // version made by
    writeU16Le(out, pos + 6, 20); // version needed
    writeU16Le(out, pos + 8, 0x0800); // UTF-8 filename flag
    writeU16Le(out, pos + 10, 0); // method: 0 (Stored)
    writeU16Le(out, pos + 12, item.dosTime);
    writeU16Le(out, pos + 14, item.dosDate);
    writeU32Le(out, pos + 16, item.crc32);
    writeU32Le(out, pos + 20, item.payload.length);
    writeU32Le(out, pos + 24, item.payload.length);
    writeU16Le(out, pos + 28, item.nameBytes.length);
    writeU16Le(out, pos + 30, 0); // extra len
    writeU16Le(out, pos + 32, 0); // comment len
    writeU16Le(out, pos + 34, 0); // disk number start
    writeU16Le(out, pos + 36, 0); // internal attrs
    writeU32Le(out, pos + 38, 0); // external attrs
    writeU32Le(out, pos + 42, item.localHeaderOffset);
    out.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  // 3. End of Central Directory (EOCD)
  writeU32Le(out, pos, 0x06054b50); // PK\x05\x06
  writeU16Le(out, pos + 4, 0);
  writeU16Le(out, pos + 6, 0);
  writeU16Le(out, pos + 8, prepared.length);
  writeU16Le(out, pos + 10, prepared.length);
  writeU32Le(out, pos + 12, centralAreaBytes);
  writeU32Le(out, pos + 16, centralDirOffset);
  writeU16Le(out, pos + 20, 0);

  return out;
}
