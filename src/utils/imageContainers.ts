/**
 * @file imageContainers.ts
 * @brief Pure-TypeScript Virtual Disk & Forensic Image Container Reader.
 *        Transparently translates virtual guest byte offsets to container host offsets
 *        for Fixed/Dynamic VHD, VHDX, MonolithicSparse VMDK, QCOW2, EWF (E01), and Raw (.img/.dd/.iso).
 * @license Apache-2.0
 */

export type ImageContainerFormat =
  | 'raw'
  | 'vhd-fixed'
  | 'vhd-dynamic'
  | 'vhdx'
  | 'vmdk-sparse'
  | 'qcow2'
  | 'ewf-e01';

export interface VirtualDiskContainer {
  format: ImageContainerFormat;
  formatLabel: string;
  virtualSizeBytes: number;
  sectorSize: number;
  readRange(byteOffset: number, byteLength: number): Promise<Uint8Array>;
  metadataSummary?: Record<string, string | number | boolean>;
}

export interface ByteSourceReader {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function createFileByteSource(file: File): ByteSourceReader {
  return {
    size: file.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      if (offset < 0 || offset >= file.size || length <= 0) {
        return new Uint8Array(0);
      }
      const end = Math.min(file.size, offset + length);
      const ab = await file.slice(offset, end).arrayBuffer();
      return new Uint8Array(ab);
    }
  };
}

export function createMemoryByteSource(bytes: Uint8Array): ByteSourceReader {
  return {
    size: bytes.length,
    async read(offset: number, length: number): Promise<Uint8Array> {
      if (offset < 0 || offset >= bytes.length || length <= 0) {
        return new Uint8Array(0);
      }
      const end = Math.min(bytes.length, offset + length);
      return bytes.slice(offset, end);
    }
  };
}

function u16Le(b: Uint8Array, off: number): number {
  if (off + 1 >= b.length) return 0;
  return (b[off] | (b[off + 1] << 8)) >>> 0;
}

function u32Le(b: Uint8Array, off: number): number {
  if (off + 3 >= b.length) return 0;
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
}

function u32Be(b: Uint8Array, off: number): number {
  if (off + 3 >= b.length) return 0;
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

function u64Le(b: Uint8Array, off: number): number {
  if (off + 7 >= b.length) return 0;
  const lo = u32Le(b, off);
  const hi = u32Le(b, off + 4);
  return hi * 4294967296 + lo;
}

function u64Be(b: Uint8Array, off: number): number {
  if (off + 7 >= b.length) return 0;
  const hi = u32Be(b, off);
  const lo = u32Be(b, off + 4);
  return hi * 4294967296 + lo;
}

function u64LeBig(b: Uint8Array, off: number): bigint {
  if (off + 7 >= b.length) return 0n;
  const lo = BigInt(u32Le(b, off));
  const hi = BigInt(u32Le(b, off + 4));
  return (hi << 32n) | lo;
}

function u64BeBig(b: Uint8Array, off: number): bigint {
  if (off + 7 >= b.length) return 0n;
  const hi = BigInt(u32Be(b, off));
  const lo = BigInt(u32Be(b, off + 4));
  return (hi << 32n) | lo;
}

function asciiAt(b: Uint8Array, off: number, len: number): string {
  let out = '';
  const end = Math.min(b.length, off + len);
  for (let i = off; i < end; i++) {
    if (b[i] === 0) break;
    out += String.fromCharCode(b[i]);
  }
  return out;
}

function matchBytes(b: Uint8Array, off: number, sig: number[]): boolean {
  if (off < 0 || off + sig.length > b.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (b[off + i] !== sig[i]) return false;
  }
  return true;
}

function guidLeString(b: Uint8Array, off: number): string {
  if (off + 16 > b.length) return '';
  const h = (n: number, p: number) => n.toString(16).toUpperCase().padStart(p, '0');
  const d1 = h(u32Le(b, off), 8);
  const d2 = h(u16Le(b, off + 4), 4);
  const d3 = h(u16Le(b, off + 6), 4);
  let d4 = '';
  for (let i = 8; i < 10; i++) d4 += h(b[off + i], 2);
  let d5 = '';
  for (let i = 10; i < 16; i++) d5 += h(b[off + i], 2);
  return `${d1}-${d2}-${d3}-${d4}-${d5}`;
}

async function decompressStreamBytes(
  compressed: Uint8Array,
  format: 'deflate' | 'deflate-raw'
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const { decompressChunkInWorker } = await import('./workerPool');
      return await decompressChunkInWorker(compressed, format);
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. VHD (Fixed & Dynamic) Reader
// ---------------------------------------------------------------------------

async function tryOpenVhd(src: ByteSourceReader): Promise<VirtualDiskContainer | null> {
  if (src.size < 512) return null;
  const footer = await src.read(src.size - 512, 512);
  if (footer.length < 512 || asciiAt(footer, 0, 8) !== 'conectix') {
    return null;
  }

  const diskType = u32Be(footer, 60);
  const currentSize = u64Be(footer, 48);
  const dataOffset = u64Be(footer, 16);

  if (diskType === 2) {
    // Fixed VHD
    const virtualSizeBytes = Math.min(currentSize || src.size - 512, src.size - 512);
    return {
      format: 'vhd-fixed',
      formatLabel: 'Microsoft VHD (Fixed)',
      virtualSizeBytes,
      sectorSize: 512,
      async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
        if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0) return new Uint8Array(0);
        const take = Math.min(byteLength, virtualSizeBytes - byteOffset);
        return src.read(byteOffset, take);
      },
      metadataSummary: {
        diskType: 'Fixed',
        virtualSizeBytes
      }
    };
  }

  if (diskType === 3 && dataOffset > 0 && dataOffset + 1024 <= src.size) {
    // Dynamic VHD
    const dynHdr = await src.read(dataOffset, 1024);
    if (dynHdr.length < 64 || asciiAt(dynHdr, 0, 8) !== 'cxsparse') return null;

    const tableOffset = u64Be(dynHdr, 16);
    const maxTableEntries = u32Be(dynHdr, 28);
    const blockSize = u32Be(dynHdr, 32);
    if (blockSize === 0 || (blockSize & 511) !== 0 || maxTableEntries === 0) return null;

    const batBytesLen = Math.min(maxTableEntries * 4, Math.max(0, src.size - tableOffset));
    const batRaw = await src.read(tableOffset, batBytesLen);
    const bat = new Uint32Array(maxTableEntries);
    for (let i = 0; i < maxTableEntries && i * 4 + 3 < batRaw.length; i++) {
      bat[i] = u32Be(batRaw, i * 4);
    }

    const sectorsPerBlock = Math.floor(blockSize / 512);
    const bitmapRawBytes = Math.ceil(sectorsPerBlock / 8);
    const bitmapPaddedBytes = Math.ceil(bitmapRawBytes / 512) * 512;
    const virtualSizeBytes = currentSize || maxTableEntries * blockSize;

    return {
      format: 'vhd-dynamic',
      formatLabel: 'Microsoft VHD (Dynamic)',
      virtualSizeBytes,
      sectorSize: 512,
      async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
        if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0) {
          return new Uint8Array(0);
        }
        const totalOut = Math.min(byteLength, virtualSizeBytes - byteOffset);
        const out = new Uint8Array(totalOut);
        let cursor = 0;

        while (cursor < totalOut) {
          const guestPos = byteOffset + cursor;
          const blockIdx = Math.floor(guestPos / blockSize);
          const offInBlock = guestPos % blockSize;
          const take = Math.min(totalOut - cursor, blockSize - offInBlock);

          if (blockIdx < bat.length) {
            const batSec = bat[blockIdx];
            if (batSec !== 0xffffffff) {
              const physDataBase = batSec * 512 + bitmapPaddedBytes;
              const physOff = physDataBase + offInBlock;
              if (physOff < src.size) {
                const chunk = await src.read(physOff, take);
                out.set(chunk.subarray(0, take), cursor);
              }
            }
          }
          cursor += take;
        }
        return out;
      },
      metadataSummary: {
        diskType: 'Dynamic',
        blockSize,
        batEntries: maxTableEntries,
        virtualSizeBytes
      }
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// 2. VHDX Reader
// ---------------------------------------------------------------------------

const VHDX_REGION_BAT = '2DC27766-F623-4200-9D64-115E9BFD4A08';
const VHDX_REGION_META = '8B7CA206-4790-4B9A-B8FE-575F050F886E';
const VHDX_META_FILE_PARAMS = 'CAA16737-FA36-4D43-B3B6-33F0AA44E76B';
const VHDX_META_VIRTUAL_SIZE = '2FA54224-CD1B-4876-B211-5DBED83BF4B8';
const VHDX_META_LOGICAL_SEC = '8141BF1D-A96F-4709-BA47-F233A8FAAB5F';

async function tryOpenVhdx(src: ByteSourceReader): Promise<VirtualDiskContainer | null> {
  if (src.size < 256 * 1024) return null;
  const sig = await src.read(0, 8);
  if (asciiAt(sig, 0, 8) !== 'vhdxfile') return null;

  // Inspect Region Table 1 at 192 KiB (0x30000) or Region Table 2 at 256 KiB (0x40000)
  let regBytes = await src.read(0x30000, 65536);
  if (asciiAt(regBytes, 0, 4) !== 'regi') {
    regBytes = await src.read(0x40000, 65536);
  }
  if (regBytes.length < 32 || asciiAt(regBytes, 0, 4) !== 'regi') return null;

  const regCount = Math.min(2047, u32Le(regBytes, 8));
  let batOffset = 0;
  let batLength = 0;
  let metaOffset = 0;
  let metaLength = 0;

  for (let i = 0; i < regCount; i++) {
    const eOff = 16 + i * 32;
    if (eOff + 32 > regBytes.length) break;
    const guid = guidLeString(regBytes, eOff);
    const fOff = u64Le(regBytes, eOff + 16);
    const len = u32Le(regBytes, eOff + 24);
    if (guid === VHDX_REGION_BAT) {
      batOffset = fOff;
      batLength = len;
    } else if (guid === VHDX_REGION_META) {
      metaOffset = fOff;
      metaLength = len;
    }
  }

  if (batOffset === 0 || metaOffset === 0) return null;

  const metaBytes = await src.read(metaOffset, Math.min(metaLength || 65536, 1024 * 1024));
  if (metaBytes.length < 32 || asciiAt(metaBytes, 0, 8) !== 'metadata') return null;

  const metaEntries = Math.min(2047, u16Le(metaBytes, 10));
  let blockSize = 32 * 1024 * 1024;
  let virtualSizeBytes = 0;
  let sectorSize = 512;

  for (let i = 0; i < metaEntries; i++) {
    const eOff = 32 + i * 32;
    if (eOff + 32 > metaBytes.length) break;
    const itemGuid = guidLeString(metaBytes, eOff);
    const itemOff = u32Le(metaBytes, eOff + 16);
    const itemLen = u32Le(metaBytes, eOff + 20);
    if (itemOff + itemLen > metaBytes.length) continue;

    if (itemGuid === VHDX_META_FILE_PARAMS && itemLen >= 4) {
      blockSize = u32Le(metaBytes, itemOff) || blockSize;
    } else if (itemGuid === VHDX_META_VIRTUAL_SIZE && itemLen >= 8) {
      virtualSizeBytes = u64Le(metaBytes, itemOff);
    } else if (itemGuid === VHDX_META_LOGICAL_SEC && itemLen >= 4) {
      sectorSize = u32Le(metaBytes, itemOff) || 512;
    }
  }

  if (virtualSizeBytes <= 0 || blockSize <= 0) return null;

  const chunkRatio = Math.max(1, Math.floor((8388608 * sectorSize) / blockSize));
  const payloadBlocks = Math.ceil(virtualSizeBytes / blockSize);
  const totalBatSlots = payloadBlocks + Math.floor((payloadBlocks - 1) / chunkRatio);
  const batBytes = await src.read(batOffset, Math.min(batLength || totalBatSlots * 8, totalBatSlots * 8));

  return {
    format: 'vhdx',
    formatLabel: 'Microsoft VHDX',
    virtualSizeBytes,
    sectorSize,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0) {
        return new Uint8Array(0);
      }
      const totalOut = Math.min(byteLength, virtualSizeBytes - byteOffset);
      const out = new Uint8Array(totalOut);
      let cursor = 0;

      while (cursor < totalOut) {
        const guestPos = byteOffset + cursor;
        const payloadIdx = Math.floor(guestPos / blockSize);
        const offInBlock = guestPos % blockSize;
        const take = Math.min(totalOut - cursor, blockSize - offInBlock);

        const batSlot = payloadIdx + Math.floor(payloadIdx / chunkRatio);
        const bOff = batSlot * 8;
        if (bOff + 8 <= batBytes.length) {
          const entry = u64LeBig(batBytes, bOff);
          const state = Number(entry & 0x7n);
          const fileMbOffset = Number(entry >> 20n);
          if ((state === 6 || state === 3) && fileMbOffset > 0) {
            const physOff = fileMbOffset * 1048576 + offInBlock;
            if (physOff < src.size) {
              const chunk = await src.read(physOff, take);
              out.set(chunk.subarray(0, take), cursor);
            }
          }
        }
        cursor += take;
      }
      return out;
    },
    metadataSummary: {
      blockSize,
      sectorSize,
      payloadBlocks,
      virtualSizeBytes
    }
  };
}

// ---------------------------------------------------------------------------
// 3. VMDK (MonolithicSparse KDMV) Reader
// ---------------------------------------------------------------------------

async function tryOpenVmdkSparse(src: ByteSourceReader): Promise<VirtualDiskContainer | null> {
  if (src.size < 512) return null;
  const hdr = await src.read(0, 512);
  // Magic "KDMV" (0x4B, 0x44, 0x4D, 0x56)
  if (!matchBytes(hdr, 0, [0x4b, 0x44, 0x4d, 0x56])) return null;

  const flags = u32Le(hdr, 8);
  const capacitySectors = u64Le(hdr, 12);
  const grainSizeSectors = u64Le(hdr, 20);
  const numGtesPerGt = u32Le(hdr, 44) || 512;
  const gdOffsetSectors = u64Le(hdr, 56);
  const compressAlg = u16Le(hdr, 77);
  const isCompressed = (flags & (1 << 16)) !== 0 || compressAlg === 1;

  if (capacitySectors === 0 || grainSizeSectors === 0 || gdOffsetSectors === 0) return null;

  const grainSizeBytes = grainSizeSectors * 512;
  const virtualSizeBytes = capacitySectors * 512;
  const totalGrains = Math.ceil(capacitySectors / grainSizeSectors);
  const numGdEntries = Math.ceil(totalGrains / numGtesPerGt);

  const gdBytes = await src.read(gdOffsetSectors * 512, numGdEntries * 4);
  const gd = new Uint32Array(numGdEntries);
  for (let i = 0; i < numGdEntries && i * 4 + 3 < gdBytes.length; i++) {
    gd[i] = u32Le(gdBytes, i * 4);
  }

  const gtCache = new Map<number, Uint32Array>();

  const readGrainTable = async (gdIndex: number): Promise<Uint32Array | null> => {
    if (gdIndex >= gd.length) return null;
    const gtSec = gd[gdIndex];
    if (gtSec === 0) return null;
    const cached = gtCache.get(gdIndex);
    if (cached) return cached;
    const gtRaw = await src.read(gtSec * 512, numGtesPerGt * 4);
    const gt = new Uint32Array(numGtesPerGt);
    for (let i = 0; i < numGtesPerGt && i * 4 + 3 < gtRaw.length; i++) {
      gt[i] = u32Le(gtRaw, i * 4);
    }
    gtCache.set(gdIndex, gt);
    return gt;
  };

  return {
    format: 'vmdk-sparse',
    formatLabel: isCompressed ? 'VMware VMDK (Stream-Optimized)' : 'VMware VMDK (Sparse)',
    virtualSizeBytes,
    sectorSize: 512,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0) return new Uint8Array(0);
      const totalOut = Math.min(byteLength, virtualSizeBytes - byteOffset);
      const out = new Uint8Array(totalOut);
      let cursor = 0;

      while (cursor < totalOut) {
        const guestPos = byteOffset + cursor;
        const grainIdx = Math.floor(guestPos / grainSizeBytes);
        const offInGrain = guestPos % grainSizeBytes;
        const take = Math.min(totalOut - cursor, grainSizeBytes - offInGrain);

        const gdIdx = Math.floor(grainIdx / numGtesPerGt);
        const gtIdx = grainIdx % numGtesPerGt;
        const gt = await readGrainTable(gdIdx);

        if (gt && gtIdx < gt.length && gt[gtIdx] !== 0) {
          const grainSec = gt[gtIdx];
          if (isCompressed) {
            const markerAndMax = await src.read(grainSec * 512, 12 + grainSizeBytes + 512);
            if (markerAndMax.length > 12) {
              const compSize = u32Le(markerAndMax, 8);
              const inflated = await decompressStreamBytes(
                markerAndMax.subarray(12, Math.min(markerAndMax.length, 12 + compSize)),
                'deflate'
              );
              if (!inflated) {
                throw new Error(`VMDK compressed grain #${grainIdx} could not be decompressed`);
              }
              if (offInGrain < inflated.length) {
                const avail = Math.min(take, inflated.length - offInGrain);
                out.set(inflated.subarray(offInGrain, offInGrain + avail), cursor);
              }
            }
          } else {
            const physOff = grainSec * 512 + offInGrain;
            if (physOff < src.size) {
              const chunk = await src.read(physOff, take);
              out.set(chunk.subarray(0, take), cursor);
            }
          }
        }
        cursor += take;
      }
      return out;
    },
    metadataSummary: {
      grainSizeBytes,
      totalGrains,
      compressed: isCompressed,
      virtualSizeBytes
    }
  };
}

// ---------------------------------------------------------------------------
// 4. QCOW2 Reader (L1 / L2 tables + zlib cluster decompression)
// ---------------------------------------------------------------------------

async function tryOpenQcow2(src: ByteSourceReader): Promise<VirtualDiskContainer | null> {
  if (src.size < 104) return null;
  const hdr = await src.read(0, 104);
  if (!matchBytes(hdr, 0, [0x51, 0x46, 0x49, 0xfb])) return null; // "QFI\xfb"

  const version = u32Be(hdr, 4);
  if (version !== 2 && version !== 3) return null;

  const clusterBits = u32Be(hdr, 20);
  if (clusterBits < 9 || clusterBits > 21) return null;
  const clusterSize = 1 << clusterBits;
  const virtualSizeBytes = u64Be(hdr, 24);
  const l1Size = u32Be(hdr, 36);
  const l1Offset = u64Be(hdr, 40);
  if (virtualSizeBytes === 0 || l1Size === 0 || l1Offset === 0) return null;

  const l1Raw = await src.read(l1Offset, l1Size * 8);
  const l2EntriesPerCluster = Math.floor(clusterSize / 8);
  const l2Cache = new Map<number, Uint8Array>();

  const getL2Bytes = async (l1Idx: number): Promise<Uint8Array | null> => {
    if (l1Idx * 8 + 7 >= l1Raw.length) return null;
    const l1Entry = u64BeBig(l1Raw, l1Idx * 8);
    const l2Off = Number(l1Entry & 0x00fffffffffffe00n);
    if (l2Off === 0) return null;
    const cached = l2Cache.get(l1Idx);
    if (cached) return cached;
    const bytes = await src.read(l2Off, clusterSize);
    l2Cache.set(l1Idx, bytes);
    return bytes;
  };

  return {
    format: 'qcow2',
    formatLabel: `QEMU QCOW2 (v${version})`,
    virtualSizeBytes,
    sectorSize: 512,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0) return new Uint8Array(0);
      const totalOut = Math.min(byteLength, virtualSizeBytes - byteOffset);
      const out = new Uint8Array(totalOut);
      let cursor = 0;

      while (cursor < totalOut) {
        const guestPos = byteOffset + cursor;
        const clusterIdx = Math.floor(guestPos / clusterSize);
        const offInCluster = guestPos % clusterSize;
        const take = Math.min(totalOut - cursor, clusterSize - offInCluster);

        const l1Idx = Math.floor(clusterIdx / l2EntriesPerCluster);
        const l2Idx = clusterIdx % l2EntriesPerCluster;
        const l2Bytes = await getL2Bytes(l1Idx);

        if (l2Bytes && l2Idx * 8 + 7 < l2Bytes.length) {
          const l2Entry = u64BeBig(l2Bytes, l2Idx * 8);
          const isCompressed = (l2Entry & (1n << 62n)) !== 0n;
          if (isCompressed) {
            const x = 62 - (clusterBits - 8);
            const offsetMask = (1n << BigInt(x)) - 1n;
            const hostOff = Number(l2Entry & offsetMask);
            const nbSectors = Number((l2Entry >> BigInt(x)) & ((1n << BigInt(62 - x)) - 1n)) + 1;
            const compBuf = await src.read(hostOff, nbSectors * 512);
            const inflated = await decompressStreamBytes(compBuf, 'deflate-raw');
            if (!inflated) {
              throw new Error(`QCOW2 compressed cluster #${clusterIdx} could not be decompressed`);
            }
            if (offInCluster < inflated.length) {
              const avail = Math.min(take, inflated.length - offInCluster);
              out.set(inflated.subarray(offInCluster, offInCluster + avail), cursor);
            }
          } else {
            const hostClusterOff = Number(l2Entry & 0x00fffffffffffe00n);
            if (hostClusterOff > 0) {
              const physOff = hostClusterOff + offInCluster;
              if (physOff < src.size) {
                const chunk = await src.read(physOff, take);
                out.set(chunk.subarray(0, take), cursor);
              }
            }
          }
        }
        cursor += take;
      }
      return out;
    },
    metadataSummary: {
      version,
      clusterSize,
      l1Size,
      virtualSizeBytes
    }
  };
}

// ---------------------------------------------------------------------------
// 5. EWF / EnCase E01 Reader
// ---------------------------------------------------------------------------

interface EwfChunkEntry {
  offset: number;
  compressed: boolean;
  sizeHint: number;
}

async function tryOpenEwfE01(src: ByteSourceReader): Promise<VirtualDiskContainer | null> {
  if (src.size < 13 + 76) return null;
  const magic = await src.read(0, 13);
  if (!matchBytes(magic, 0, [0x45, 0x56, 0x46, 0x09, 0x0d, 0x0a, 0xff, 0x00])) {
    return null;
  }

  let cursor = 13;
  let chunkCount = 0;
  let sectorsPerChunk = 64;
  let bytesPerSector = 512;
  let sectorCount = 0;
  let sectorsBaseOffset = 0;
  let sectorsEndOffset = 0;
  const chunkEntries: EwfChunkEntry[] = [];

  for (let guard = 0; guard < 128 && cursor + 76 <= src.size; guard++) {
    const secHdr = await src.read(cursor, 76);
    if (secHdr.length < 76) break;
    const secType = asciiAt(secHdr, 0, 16);
    const nextOff = u64Le(secHdr, 16);
    const secSize = u64Le(secHdr, 24);

    if ((secType === 'volume' || secType === 'disk') && cursor + 76 + 24 <= src.size) {
      const volData = await src.read(cursor + 76, 36);
      chunkCount = u32Le(volData, 4) || chunkCount;
      sectorsPerChunk = u32Le(volData, 8) || 64;
      bytesPerSector = u32Le(volData, 12) || 512;
      const scLo = u32Le(volData, 16);
      const scHi = u32Le(volData, 20);
      sectorCount = scHi > 0 && scHi < 65536 ? scHi * 4294967296 + scLo : scLo;
    } else if (secType === 'sectors') {
      sectorsBaseOffset = cursor + 76;
      if (secSize > 76) sectorsEndOffset = cursor + secSize;
    } else if (secType === 'table' && cursor + 76 + 24 <= src.size) {
      const tblHdr = await src.read(cursor + 76, 24);
      const entryCount = u32Le(tblHdr, 0);
      const tableBase = u64Le(tblHdr, 8);
      if (entryCount > 0 && cursor + 76 + 24 + entryCount * 4 <= src.size) {
        const rawEntries = await src.read(cursor + 76 + 24, entryCount * 4);
        const tableStartIdx = chunkEntries.length;
        for (let i = 0; i < entryCount; i++) {
          const rawVal = u32Le(rawEntries, i * 4);
          const compressed = (rawVal & 0x80000000) !== 0;
          const relOff = rawVal & 0x7fffffff;
          const absOff =
            tableBase > 0
              ? tableBase + relOff
              : sectorsBaseOffset > 0 && relOff < sectorsBaseOffset
              ? sectorsBaseOffset + relOff
              : relOff;
          chunkEntries.push({ offset: absOff, compressed, sizeHint: 0 });
        }
        const sectionLimit = sectorsEndOffset > 0 ? Math.min(sectorsEndOffset, cursor) : cursor;
        for (let i = tableStartIdx; i < chunkEntries.length; i++) {
          const cur = chunkEntries[i].offset;
          const nxt =
            i + 1 < chunkEntries.length
              ? chunkEntries[i + 1].offset
              : sectionLimit;
          chunkEntries[i].sizeHint =
            nxt > cur ? nxt - cur : sectorsPerChunk * bytesPerSector + 64;
        }
      }
    }

    if (secType === 'done' || secType === 'next' || nextOff <= cursor || secSize === 0) break;
    cursor = nextOff;
  }

  if (chunkEntries.length === 0) return null;

  const chunkSize = sectorsPerChunk * bytesPerSector;
  const virtualSizeBytes =
    sectorCount > 0 ? sectorCount * bytesPerSector : (chunkCount || chunkEntries.length) * chunkSize;

  return {
    format: 'ewf-e01',
    formatLabel: 'EnCase EWF (E01)',
    virtualSizeBytes,
    sectorSize: bytesPerSector,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0) return new Uint8Array(0);
      const totalOut = Math.min(byteLength, virtualSizeBytes - byteOffset);
      const out = new Uint8Array(totalOut);
      let pos = 0;

      while (pos < totalOut) {
        const guestPos = byteOffset + pos;
        const cIdx = Math.floor(guestPos / chunkSize);
        const offInChunk = guestPos % chunkSize;
        const take = Math.min(totalOut - pos, chunkSize - offInChunk);

        if (cIdx < chunkEntries.length) {
          const entry = chunkEntries[cIdx];
          const readLen = entry.compressed
            ? (entry.sizeHint > 0 ? Math.min(entry.sizeHint, chunkSize * 2) : chunkSize + 64)
            : Math.max(entry.sizeHint, chunkSize);
          const rawBuf = await src.read(entry.offset, readLen);
          if (entry.compressed) {
            const inflated = await decompressStreamBytes(rawBuf, 'deflate');
            if (!inflated) {
              throw new Error(`EWF E01 compressed chunk #${cIdx} could not be decompressed`);
            }
            if (offInChunk < inflated.length) {
              const avail = Math.min(take, inflated.length - offInChunk);
              out.set(inflated.subarray(offInChunk, offInChunk + avail), pos);
            }
          } else if (offInChunk < rawBuf.length) {
            const avail = Math.min(take, rawBuf.length - offInChunk);
            out.set(rawBuf.subarray(offInChunk, offInChunk + avail), pos);
          }
        }
        pos += take;
      }
      return out;
    },
    metadataSummary: {
      chunkCount: chunkEntries.length,
      sectorsPerChunk,
      sectorSize: bytesPerSector,
      virtualSizeBytes
    }
  };
}

// ---------------------------------------------------------------------------
// Unified Auto-Detector
// ---------------------------------------------------------------------------

export async function openVirtualDiskContainer(
  src: ByteSourceReader,
  sectorSizeHint = 512
): Promise<VirtualDiskContainer> {
  const detectors = [tryOpenEwfE01, tryOpenQcow2, tryOpenVmdkSparse, tryOpenVhdx, tryOpenVhd];
  for (const detect of detectors) {
    const opened = await detect(src);
    if (opened) return opened;
  }

  return {
    format: 'raw',
    formatLabel: 'Raw Sector Image (.img/.dd)',
    virtualSizeBytes: src.size,
    sectorSize: sectorSizeHint,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      return src.read(byteOffset, byteLength);
    }
  };
}

export async function openFileImageContainer(
  file: File,
  sectorSizeHint = 512
): Promise<VirtualDiskContainer> {
  return openVirtualDiskContainer(createFileByteSource(file), sectorSizeHint);
}

/**
 * Inspects a virtual/forensic disk image path via the native Rust IPC command
 * (`v5_inspect_virtual_container`) when running in Tauri Desktop, falling back
 * to `openFileImageContainer` when a browser File handle is supplied.
 */
export async function inspectVirtualContainerNative(
  path: string,
  fallbackFile?: File
): Promise<{
  format: string;
  virtualSizeBytes: number;
  sectorSize: number;
  blockSizeBytes?: number;
  description: string;
  engine: 'tauri-rust' | 'ts-parity';
} | null> {
  const { invokeV5InspectVirtualContainer } = await import('./nativeEngine/v5ParityBridges');
  const nativeInfo = await invokeV5InspectVirtualContainer(path);
  if (nativeInfo) {
    return {
      format: nativeInfo.format,
      virtualSizeBytes: nativeInfo.virtualSizeBytes,
      sectorSize: nativeInfo.sectorSize,
      blockSizeBytes: nativeInfo.blockSizeBytes,
      description: nativeInfo.description,
      engine: 'tauri-rust'
    };
  }
  if (!fallbackFile) return null;
  const opened = await openFileImageContainer(fallbackFile);
  return {
    format: opened.format,
    virtualSizeBytes: opened.virtualSizeBytes,
    sectorSize: opened.sectorSize,
    description: opened.formatLabel,
    engine: 'ts-parity'
  };
}

