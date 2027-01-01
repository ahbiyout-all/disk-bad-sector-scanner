/**
 * @file raidReconstructor.ts
 * @brief Virtual Software RAID Reconstructor (RAID 0, RAID 1, RAID 5 LS/LA/RS/RA, JBOD).
 *        Supports degraded RAID 5 XOR parity recovery when 1 member disk is missing,
 *        plus automatic stripe-size / disk-order geometry probing.
 * @license Apache-2.0
 */

import { DiskDrive } from '../types';
import { VirtualDiskContainer } from './imageContainers';
import { RawMediaTarget, readMediaByteRange } from './recovery/recoveryMediaIo';

export type RaidLevelId =
  | 'raid0'
  | 'raid1'
  | 'raid5_ls'
  | 'raid5_la'
  | 'raid5_rs'
  | 'raid5_ra'
  | 'jbod';

export interface RaidMemberSource {
  id: string;
  label: string;
  sizeBytes: number;
  sectorSize: number;
  isMissing?: boolean;
  readRange: (byteOffset: number, byteLength: number) => Promise<Uint8Array>;
}

export interface RaidArrayConfig {
  level: RaidLevelId;
  stripeSizeBytes: number; // e.g., 4096, 16384, 65536, 131072, 262144
  dataOffsetBytes: number; // e.g., mdadm superblock offset or 0
  members: RaidMemberSource[]; // ordered slots (missing disk has isMissing=true)
}

export interface RaidGeometryGuess {
  level: RaidLevelId;
  stripeSizeBytes: number;
  memberOrderIds: string[];
  score: number;
  detectedHint: string;
}

export function createRaidMemberFromDrive(drive: DiskDrive): RaidMemberSource {
  const target: RawMediaTarget = { kind: 'tauri_drive', drive };
  const sectorSize = drive.hardwareSpecs?.logicalSectorSize || 512;
  const sizeBytes =
    drive.hardwareSpecs?.totalCapacityBytes ??
    Math.max(sectorSize, (drive.totalSectors || 1) * sectorSize);

  return {
    id: drive.id,
    label: `${drive.model} (${drive.mountPoint || drive.type})`,
    sizeBytes,
    sectorSize,
    isMissing: false,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      return readMediaByteRange(target, byteOffset, byteLength);
    }
  };
}

export function createMissingRaidMember(slotIndex: number, sizeBytes: number, sectorSize = 512): RaidMemberSource {
  return {
    id: `missing-slot-${slotIndex}`,
    label: `[Missing Member #${slotIndex + 1} · XOR Reconstructed]`,
    sizeBytes,
    sectorSize,
    isMissing: true,
    async readRange(_byteOffset: number, byteLength: number): Promise<Uint8Array> {
      return new Uint8Array(Math.max(0, byteLength));
    }
  };
}

export function computeRaidVirtualCapacityBytes(config: RaidArrayConfig): number {
  const n = config.members.length;
  if (n === 0) return 0;
  const usableMembers = config.members.map(m =>
    Math.max(0, m.sizeBytes - Math.max(0, config.dataOffsetBytes))
  );
  const minUsable = Math.min(...usableMembers);

  switch (config.level) {
    case 'jbod':
      return usableMembers.reduce((sum, s) => sum + s, 0);
    case 'raid1': {
      let minHealthy = 0;
      for (let i = 0; i < config.members.length; i++) {
        if (!config.members[i].isMissing && usableMembers[i] > 0) {
          minHealthy = minHealthy === 0 ? usableMembers[i] : Math.min(minHealthy, usableMembers[i]);
        }
      }
      return minHealthy;
    }
    case 'raid0':
      return minUsable * n;
    case 'raid5_ls':
    case 'raid5_la':
    case 'raid5_rs':
    case 'raid5_ra':
      return n >= 3 ? minUsable * (n - 1) : 0;
    default:
      return 0;
  }
}

export function mapRaid5StripeMember(
  level: 'raid5_ls' | 'raid5_la' | 'raid5_rs' | 'raid5_ra',
  stripeRow: number,
  dataCol: number,
  numDisks: number
): { dataDiskIdx: number; parityDiskIdx: number } {
  const parityDiskIdx =
    level === 'raid5_ls' || level === 'raid5_la'
      ? (numDisks - 1 - (stripeRow % numDisks) + numDisks) % numDisks
      : stripeRow % numDisks;

  if (level === 'raid5_ls' || level === 'raid5_rs') {
    const dataDiskIdx = (parityDiskIdx + 1 + dataCol) % numDisks;
    return { dataDiskIdx, parityDiskIdx };
  }

  // Asymmetric: ascending 0..N-1 skipping parityDiskIdx
  let seen = 0;
  for (let d = 0; d < numDisks; d++) {
    if (d === parityDiskIdx) continue;
    if (seen === dataCol) return { dataDiskIdx: d, parityDiskIdx };
    seen++;
  }
  return { dataDiskIdx: 0, parityDiskIdx };
}

export function createRaidVirtualContainer(config: RaidArrayConfig): VirtualDiskContainer {
  const n = config.members.length;
  const stripeSize = Math.max(512, config.stripeSizeBytes || 65536);
  const dataOff = Math.max(0, config.dataOffsetBytes || 0);
  const sectorSize =
    config.members.find(m => !m.isMissing && m.sectorSize > 0)?.sectorSize ||
    config.members[0]?.sectorSize ||
    512;
  const virtualSizeBytes = computeRaidVirtualCapacityBytes(config);
  const missingCount = config.members.filter(m => m.isMissing).length;

  const readMemberSafe = async (
    idx: number,
    physOff: number,
    len: number
  ): Promise<Uint8Array> => {
    const m = config.members[idx];
    if (!m || m.isMissing) return new Uint8Array(len);
    const out = await m.readRange(physOff, len);
    if (out.length === len) return out;
    const padded = new Uint8Array(len);
    padded.set(out.subarray(0, Math.min(len, out.length)));
    return padded;
  };

  const readRaid5MissingReconstructed = async (
    missingDiskIdx: number,
    physOff: number,
    len: number
  ): Promise<Uint8Array> => {
    const presentBlocks: Uint8Array[] = [];
    for (let d = 0; d < n; d++) {
      if (d === missingDiskIdx) continue;
      presentBlocks.push(await readMemberSafe(d, physOff, len));
    }
    if (len >= 64 * 1024) {
      const { reconstructRaid5XorInWorker } = await import('./workerPool');
      return reconstructRaid5XorInWorker(presentBlocks, len);
    }
    const out = new Uint8Array(len);
    for (const chunk of presentBlocks) {
      for (let i = 0; i < len; i++) {
        out[i] ^= chunk[i];
      }
    }
    return out;
  };

  const formatTitleMap: Record<RaidLevelId, string> = {
    raid0: `Software RAID 0 (${n}x Stripe ${Math.round(stripeSize / 1024)}KB)`,
    raid1: `Software RAID 1 (${n}x Mirror)`,
    raid5_ls: `Software RAID 5 Left-Symmetric (${n} disks${missingCount ? ', Degraded XOR' : ''})`,
    raid5_la: `Software RAID 5 Left-Asymmetric (${n} disks${missingCount ? ', Degraded XOR' : ''})`,
    raid5_rs: `Software RAID 5 Right-Symmetric (${n} disks${missingCount ? ', Degraded XOR' : ''})`,
    raid5_ra: `Software RAID 5 Right-Asymmetric (${n} disks${missingCount ? ', Degraded XOR' : ''})`,
    jbod: `JBOD / Linear Span (${n} disks)`
  };

  return {
    format: 'raw',
    formatLabel: formatTitleMap[config.level],
    virtualSizeBytes,
    sectorSize,
    async readRange(byteOffset: number, byteLength: number): Promise<Uint8Array> {
      if (byteOffset < 0 || byteOffset >= virtualSizeBytes || byteLength <= 0 || n === 0) {
        return new Uint8Array(0);
      }
      const totalOut = Math.min(byteLength, virtualSizeBytes - byteOffset);
      const out = new Uint8Array(totalOut);
      let cursor = 0;

      if (config.level === 'raid1') {
        const healthyIdx = config.members.findIndex(m => !m.isMissing);
        if (healthyIdx < 0) return out;
        return readMemberSafe(healthyIdx, dataOff + byteOffset, totalOut);
      }

      if (config.level === 'jbod') {
        while (cursor < totalOut) {
          let remOff = byteOffset + cursor;
          let matched = false;
          for (let d = 0; d < n; d++) {
            const cap = Math.max(0, config.members[d].sizeBytes - dataOff);
            if (remOff < cap) {
              const take = Math.min(totalOut - cursor, cap - remOff);
              const chunk = await readMemberSafe(d, dataOff + remOff, take);
              out.set(chunk, cursor);
              cursor += take;
              matched = true;
              break;
            }
            remOff -= cap;
          }
          if (!matched) break;
        }
        return out;
      }

      if (config.level === 'raid0') {
        while (cursor < totalOut) {
          const guestPos = byteOffset + cursor;
          const globalChunkIdx = Math.floor(guestPos / stripeSize);
          const offInStripe = guestPos % stripeSize;
          const take = Math.min(totalOut - cursor, stripeSize - offInStripe);
          const diskIdx = globalChunkIdx % n;
          const stripeRow = Math.floor(globalChunkIdx / n);
          const physOff = dataOff + stripeRow * stripeSize + offInStripe;
          const chunk = await readMemberSafe(diskIdx, physOff, take);
          out.set(chunk, cursor);
          cursor += take;
        }
        return out;
      }

      // RAID 5 variants (n >= 3)
      if (n < 3) return out;
      const dataCols = n - 1;
      while (cursor < totalOut) {
        const guestPos = byteOffset + cursor;
        const globalDataChunk = Math.floor(guestPos / stripeSize);
        const offInStripe = guestPos % stripeSize;
        const take = Math.min(totalOut - cursor, stripeSize - offInStripe);
        const stripeRow = Math.floor(globalDataChunk / dataCols);
        const dataCol = globalDataChunk % dataCols;
        const { dataDiskIdx } = mapRaid5StripeMember(config.level, stripeRow, dataCol, n);
        const physOff = dataOff + stripeRow * stripeSize + offInStripe;

        const targetMember = config.members[dataDiskIdx];
        const chunk =
          targetMember && !targetMember.isMissing
            ? await readMemberSafe(dataDiskIdx, physOff, take)
            : missingCount === 1
            ? await readRaid5MissingReconstructed(dataDiskIdx, physOff, take)
            : new Uint8Array(take);
        out.set(chunk, cursor);
        cursor += take;
      }

      return out;
    },
    metadataSummary: {
      raidLevel: config.level,
      memberCount: n,
      missingCount,
      stripeSizeBytes: stripeSize,
      dataOffsetBytes: dataOff,
      virtualSizeBytes
    }
  };
}

function permuteIndices(n: number, limit = 24): number[][] {
  const res: number[][] = [];
  const used = new Array<boolean>(n).fill(false);
  const cur: number[] = [];
  const dfs = () => {
    if (res.length >= limit) return;
    if (cur.length === n) {
      res.push([...cur]);
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = true;
      cur.push(i);
      dfs();
      cur.pop();
      used[i] = false;
    }
  };
  dfs();
  return res;
}

function scoreBootAndSuperblockSignature(head: Uint8Array): { score: number; hint: string } {
  if (head.length < 512) return { score: 0, hint: '' };
  let score = 0;
  const hints: string[] = [];

  if (head[510] === 0x55 && head[511] === 0xaa) {
    score += 40;
    hints.push('MBR 0x55AA');
  }
  if (head.length >= 520) {
    const efi = String.fromCharCode(...Array.from(head.subarray(512, 520)));
    if (efi === 'EFI PART') {
      score += 55;
      hints.push('GPT EFI PART');
    }
  }
  const oem = String.fromCharCode(...Array.from(head.subarray(3, 11)));
  const bps = head[11] | (head[12] << 8);
  const spc = head[13];
  const validBps = bps === 512 || bps === 1024 || bps === 2048 || bps === 4096;
  const validSpc = spc > 0 && (spc & (spc - 1)) === 0;
  const ntfsShift = spc >= 128 ? 256 - spc : 0;
  const validNtfsSpc = validSpc || (ntfsShift >= 9 && ntfsShift <= 24);
  const validJump = head[0] === 0xeb || head[0] === 0xe9;
  if (oem.startsWith('NTFS')) {
    score += 45 + (validJump && validBps && validNtfsSpc ? 20 : 0);
    hints.push('NTFS Boot');
  } else if (oem.startsWith('EXFAT')) {
    score += 45 + (validJump ? 15 : 0);
    hints.push('exFAT Boot');
  } else if (validJump && validBps && validSpc && head[510] === 0x55 && head[511] === 0xaa) {
    const fatSig = String.fromCharCode(...Array.from(head.subarray(82, 87)));
    if (fatSig === 'FAT32') {
      score += 45;
      hints.push('FAT32 Boot');
    }
  }
  if (head.length >= 1082 && head[1080] === 0x53 && head[1081] === 0xef) {
    score += 45;
    hints.push('ext4 Superblock');
  }
  if (head[0] === 0x58 && head[1] === 0x46 && head[2] === 0x53 && head[3] === 0x42) {
    score += 45;
    hints.push('XFS Superblock');
  }
  return { score, hint: hints.join(' + ') };
}

function scoreDataChunkCoherence(chunk: Uint8Array, head: Uint8Array): number {
  if (chunk.length < 512) return 0;
  let zeroCount = 0;
  let printableCount = 0;
  for (let i = 0; i < 512; i++) {
    const b = chunk[i];
    if (b === 0) zeroCount++;
    else if (b >= 32 && b <= 126) printableCount++;
  }
  let bonus = 0;
  // Clean unallocated/filesystem data chunks typically have structured zero runs or ASCII text
  if (zeroCount >= 256) bonus += 12;
  else if (zeroCount >= 64) bonus += 6;
  if (printableCount >= 16) bonus += 4;
  // Penalize chunks that look like head ^ data (e.g., spurious 0x55AA bleed at 510..511 when chunk1 is not its own boot sector)
  if (head.length >= 512 && head[510] === 0x55 && head[511] === 0xaa && chunk[510] === 0x55 && chunk[511] === 0xaa) {
    const chunkOem = String.fromCharCode(...Array.from(chunk.subarray(3, 11)));
    const isOwnFs = chunkOem.startsWith('NTFS') || chunkOem.startsWith('EXFAT') || String.fromCharCode(...Array.from(chunk.subarray(82, 87))) === 'FAT32';
    if (!isOwnFs) {
      bonus -= 15; // strong sign this block is P0 = D0 ^ zero_chunk1 rather than DataChunk1
    }
  }
  return bonus;
}

export async function autoDetectRaidGeometry(
  members: RaidMemberSource[],
  dataOffsetBytes = 0
): Promise<RaidGeometryGuess[]> {
  if (members.length < 2) return [];
  const candidateStripes = [4096, 16384, 65536, 131072];

  try {
    const { isTauriDesktopRuntime } = await import('./nativeEngine/tauriIoBridges');
    if (isTauriDesktopRuntime()) {
      const { invokeV5AutoDetectRaid } = await import('./nativeEngine/v5ParityBridges');
      const probeBytes = Math.max(...candidateStripes) * 2;
      const payloads = await Promise.all(
        members.map(async m => ({
          id: m.id,
          isMissing: Boolean(m.isMissing),
          bytes: m.isMissing
            ? new Uint8Array(0)
            : await m.readRange(dataOffsetBytes, Math.min(probeBytes, Math.max(0, m.sizeBytes - dataOffsetBytes)))
        }))
      );
      const nativeHits = await invokeV5AutoDetectRaid(payloads, candidateStripes);
      if (nativeHits && nativeHits.length > 0) {
        const mapped: RaidGeometryGuess[] = [];
        for (const hit of nativeHits) {
          const lvl = hit.level as RaidLevelId;
          if (
            lvl === 'raid0' ||
            lvl === 'raid1' ||
            lvl === 'raid5_ls' ||
            lvl === 'raid5_la' ||
            lvl === 'raid5_rs' ||
            lvl === 'raid5_ra' ||
            lvl === 'jbod'
          ) {
            const resolvedOrder = hit.diskOrder.map(entry => {
              if (members.some(m => m.id === entry)) return entry;
              if (/^\d+$/.test(entry)) {
                const idx = Number(entry);
                if (idx >= 0 && idx < members.length) return members[idx].id;
              }
              return entry;
            });
            mapped.push({
              level: lvl,
              stripeSizeBytes: hit.stripeSizeBytes,
              memberOrderIds: resolvedOrder,
              score: hit.score,
              detectedHint: `${hit.reason} [Rust v5.1]`
            });
          }
        }
        if (mapped.length > 0) return mapped.slice(0, 6);
      }
    }
  } catch {
    // Graceful fallback to pure-TS geometry auto-detection
  }

  const guesses: RaidGeometryGuess[] = [];
  const perms = permuteIndices(members.length, 24);
  const candidateLevels: RaidLevelId[] =
    members.length >= 3 ? ['raid5_ls', 'raid0', 'raid5_la'] : ['raid0', 'raid1'];

  // Pre-verify Row 0 XOR parity across stripe candidates for RAID 5 disambiguation
  const stripeXorValid = new Map<number, boolean>();
  if (members.length >= 3) {
    for (const stripe of candidateStripes) {
      const sampleLen = Math.min(512, stripe);
      const chunks = await Promise.all(
        members.map(m => (m.isMissing ? Promise.resolve(new Uint8Array(0)) : m.readRange(dataOffsetBytes, sampleLen)))
      );
      if (chunks.every(c => c.length === sampleLen)) {
        let anyNonZero = false;
        let allXorZero = true;
        for (let i = 0; i < sampleLen; i++) {
          let x = 0;
          for (let d = 0; d < chunks.length; d++) {
            x ^= chunks[d][i];
            if (chunks[d][i] !== 0) anyNonZero = true;
          }
          if (x !== 0) {
            allXorZero = false;
            break;
          }
        }
        stripeXorValid.set(stripe, anyNonZero && allXorZero);
      } else {
        stripeXorValid.set(stripe, false);
      }
    }
  }

  for (const level of candidateLevels) {
    const stripesToCheck = level === 'raid1' ? [65536] : candidateStripes;
    const permsToCheck = level === 'raid1' ? [perms[0]] : perms;
    for (const perm of permsToCheck) {
      const ordered = perm.map(i => members[i]);
      for (const stripe of stripesToCheck) {
        const v = createRaidVirtualContainer({
          level,
          stripeSizeBytes: stripe,
          dataOffsetBytes,
          members: ordered
        });
        const head = await v.readRange(0, Math.min(2048, v.virtualSizeBytes));
        const { score: baseScore, hint } = scoreBootAndSuperblockSignature(head);
        if (baseScore > 0) {
          let totalScore = baseScore;
          const isRaid5 = level.startsWith('raid5_');
          if (isRaid5 && stripeXorValid.get(stripe)) {
            totalScore += 35;
          }
          if (v.virtualSizeBytes >= stripe + 512) {
            const chunk1 = await v.readRange(stripe, 512);
            totalScore += scoreDataChunkCoherence(chunk1, head);
          }
          guesses.push({
            level,
            stripeSizeBytes: stripe,
            memberOrderIds: ordered.map(m => m.id),
            score: totalScore,
            detectedHint: isRaid5 && stripeXorValid.get(stripe) ? `${hint} (XOR Parity OK)` : hint
          });
        }
      }
    }
  }

  return guesses.sort((a, b) => b.score - a.score).slice(0, 6);
}
