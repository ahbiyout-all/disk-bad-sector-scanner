/**
 * @file recoveryOverwriteGuard.ts
 * @brief Same-Drive / Same-Partition Overwrite Protection Guard utilities
 *        Prevents recovery, carving, or cloning workflows from writing output
 *        onto any partition or physical drive currently being scanned or recovered.
 * @license Apache-2.0
 */

import { AppLocale, DiskDrive } from '../types';

export interface ProtectedDrivePartitionSummary {
  driveId: string;
  driveModel: string;
  physicalDiskNumber: number | null;
  driveLetters: string[];
  posixMounts: string[];
  physicalDevicePaths: string[];
  imageNames: string[];
  displayLabels: string[];
}

export interface RecoveryOverwriteGuardResult {
  blocked: boolean;
  safe: boolean;
  isSameDrive: boolean;
  isSamePartition: boolean;
  matchedDriveId: string | null;
  matchedDriveModel: string | null;
  matchedPartitionLabel: string | null;
  matchedIsScanning: boolean;
  reason: string;
}

const WINDOWS_DRIVE_LETTER_RE = /^(?:\\\\[.?]\\)?([A-Za-z]):(?:[\\/]|$)/;
const WINDOWS_PHYSICAL_DRIVE_RE = /^\\\\[.?]\\physicaldrive(\d+)$/i;

export function extractWindowsDriveLetter(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const match = WINDOWS_DRIVE_LETTER_RE.exec(trimmed);
  if (match) {
    return match[1].toUpperCase();
  }
  // Handle single-letter partition string like "E" or "E:"
  if (/^[A-Za-z]:?$/.test(trimmed)) {
    return trimmed[0].toUpperCase();
  }
  return null;
}

export function normalizePosixMountPath(rawPath: string): string | null {
  const trimmed = rawPath.trim().replace(/\\/g, '/');
  if (!trimmed.startsWith('/')) return null;
  if (trimmed === '/') return '/';
  return trimmed.replace(/\/+$/, '');
}

export function extractPhysicalDiskNumber(drive: DiskDrive): number | null {
  const physPath = (drive.hardwareSpecs?.devicePhysicalPath || '').trim();
  const physMatch = WINDOWS_PHYSICAL_DRIVE_RE.exec(physPath);
  if (physMatch) {
    const parsed = parseInt(physMatch[1], 10);
    if (!Number.isNaN(parsed)) return parsed;
  }
  if (drive.id.startsWith('drive-tauri-physical-')) {
    const idx = parseInt(drive.id.replace('drive-tauri-physical-', ''), 10);
    if (!Number.isNaN(idx)) return idx;
  }
  return null;
}

export function extractProtectedPartitionsForDrive(drive: DiskDrive): ProtectedDrivePartitionSummary {
  const letters = new Set<string>();
  const posixMounts = new Set<string>();
  const physPaths = new Set<string>();
  const imageNames = new Set<string>();
  const displayLabels = new Set<string>();

  const addMountToken = (token?: string | null) => {
    if (!token) return;
    const trimmed = token.trim();
    if (!trimmed) return;
    const winLetter = extractWindowsDriveLetter(trimmed);
    if (winLetter) {
      letters.add(winLetter);
      displayLabels.add(`${winLetter}:\\`);
      return;
    }
    const posix = normalizePosixMountPath(trimmed);
    if (posix) {
      if (posix.startsWith('/dev/')) {
        physPaths.add(posix.toLowerCase());
      } else {
        posixMounts.add(posix);
      }
      displayLabels.add(posix);
      return;
    }
    if (/^\\\\[.?]\\/i.test(trimmed)) {
      physPaths.add(trimmed.toLowerCase());
      displayLabels.add(trimmed);
    }
  };

  addMountToken(drive.mountPoint);
  addMountToken(drive.hardwareSpecs?.devicePhysicalPath);

  if (Array.isArray(drive.hardwareSpecs?.partitions)) {
    for (const part of drive.hardwareSpecs.partitions) {
      addMountToken(part.letterOrMount);
    }
  }

  if (drive.id.startsWith('drive-browser-img-') || drive.id.startsWith('drive-opfs-')) {
    if (drive.name?.trim()) imageNames.add(drive.name.trim().toLowerCase());
    if (drive.model?.trim()) imageNames.add(drive.model.trim().toLowerCase());
  }

  const physicalDiskNumber = extractPhysicalDiskNumber(drive);
  if (physicalDiskNumber !== null) {
    physPaths.add(`\\\\.\\physicaldrive${physicalDiskNumber}`);
  }

  if (displayLabels.size === 0) {
    if (physicalDiskNumber !== null) {
      displayLabels.add(`PhysicalDrive${physicalDiskNumber}`);
    } else if (drive.model?.trim()) {
      displayLabels.add(drive.model.trim());
    }
  }

  return {
    driveId: drive.id,
    driveModel: drive.model || drive.name || drive.id,
    physicalDiskNumber,
    driveLetters: Array.from(letters),
    posixMounts: Array.from(posixMounts),
    physicalDevicePaths: Array.from(physPaths),
    imageNames: Array.from(imageNames),
    displayLabels: Array.from(displayLabels)
  };
}

function isExternalPosixMountPrefix(posixPathLower: string): boolean {
  return (
    posixPathLower.startsWith('/volumes/') ||
    posixPathLower.startsWith('/mnt/') ||
    posixPathLower.startsWith('/media/') ||
    posixPathLower.startsWith('/run/media/')
  );
}

export function deduplicateDrives(drives: Array<DiskDrive | undefined | null>): DiskDrive[] {
  const map = new Map<string, DiskDrive>();
  for (const d of drives) {
    if (!d || !d.id) continue;
    if (!map.has(d.id)) {
      map.set(d.id, d);
    }
  }
  return Array.from(map.values());
}

export function evaluateRecoveryOverwriteRisk(params: {
  protectedDrives: Array<DiskDrive | undefined | null>;
  destPath: string;
  scanningDriveIds?: string[];
  locale?: AppLocale;
}): RecoveryOverwriteGuardResult {
  const en = params.locale === 'en';
  const drives = deduplicateDrives(params.protectedDrives);
  const scanningSet = new Set(params.scanningDriveIds || []);
  const destTrim = params.destPath.trim();

  if (!destTrim) {
    return {
      blocked: true,
      safe: false,
      isSameDrive: false,
      isSamePartition: false,
      matchedDriveId: null,
      matchedDriveModel: null,
      matchedPartitionLabel: null,
      matchedIsScanning: false,
      reason: en
        ? 'Specify a destination folder or drive path on a separate partition before starting recovery.'
        : '복구 작업을 시작하기 전에 원본과 분리된 대상 저장 폴더 또는 드라이브 경로를 지정하세요.'
    };
  }

  const destLetter = extractWindowsDriveLetter(destTrim);
  const destPosix = normalizePosixMountPath(destTrim);
  const destLower = destTrim.toLowerCase();
  const destPhysMatch = WINDOWS_PHYSICAL_DRIVE_RE.exec(destTrim);
  const destPhysNum = destPhysMatch ? parseInt(destPhysMatch[1], 10) : null;
  const destBaseName = destLower.split(/[\\/]/).filter(Boolean).pop() || destLower;

  for (const drive of drives) {
    const summary = extractProtectedPartitionsForDrive(drive);
    const isScanning = scanningSet.has(drive.id);
    const roleLabelKo = isScanning ? '현재 스캔 중인 드라이브' : '복구 대상 드라이브';
    const roleLabelEn = isScanning ? 'currently scanning drive' : 'active recovery source drive';

    // 1. Windows drive letter / partition match
    if (destLetter && summary.driveLetters.includes(destLetter)) {
      const primaryMountLetter = drive.mountPoint ? extractWindowsDriveLetter(drive.mountPoint) : null;
      const isDirectMount = primaryMountLetter === destLetter;
      const partLabel = `${destLetter}:\\`;
      return {
        blocked: true,
        safe: false,
        isSameDrive: true,
        isSamePartition: true,
        matchedDriveId: drive.id,
        matchedDriveModel: summary.driveModel,
        matchedPartitionLabel: partLabel,
        matchedIsScanning: isScanning,
        reason: en
          ? isDirectMount
            ? `Blocked: Destination (${partLabel}) is on the same partition as the ${roleLabelEn} (${summary.driveModel}). Save recovered files to a separate drive to prevent overwriting deleted data.`
            : `Blocked: Destination (${partLabel}) belongs to a partition on the same physical disk (${summary.driveModel}) as the ${roleLabelEn}. Choose a different physical drive.`
          : isDirectMount
          ? `차단됨: 복구 저장 경로(${partLabel})가 ${roleLabelKo}(${summary.driveModel})의 동일 파티션입니다. 삭제 파일 클러스터 덮어쓰기를 방지하기 위해 다른 드라이브/파티션을 지정하세요.`
          : `차단됨: 복구 저장 경로(${partLabel})가 ${roleLabelKo}(${summary.driveModel})와 동일한 물리 디스크의 파티션입니다. 다른 물리 드라이브를 지정하세요.`
      };
    }

    // 2. POSIX / macOS / Linux mount path match
    if (destPosix) {
      const destPosixLower = destPosix.toLowerCase();
      for (const mount of summary.posixMounts) {
        const mountLower = mount.toLowerCase();
        const matchedRoot =
          mountLower === '/'
            ? destPosixLower === '/' || !isExternalPosixMountPrefix(destPosixLower)
            : destPosixLower === mountLower || destPosixLower.startsWith(`${mountLower}/`);
        if (matchedRoot) {
          return {
            blocked: true,
            safe: false,
            isSameDrive: true,
            isSamePartition: true,
            matchedDriveId: drive.id,
            matchedDriveModel: summary.driveModel,
            matchedPartitionLabel: mount,
            matchedIsScanning: isScanning,
            reason: en
              ? `Blocked: Destination (${destTrim}) resides inside the mounted partition (${mount}) of the ${roleLabelEn} (${summary.driveModel}).`
              : `차단됨: 복구 저장 경로(${destTrim})가 ${roleLabelKo}(${summary.driveModel})의 동일 마운트 파티션(${mount}) 내부입니다. 다른 드라이브를 지정하세요.`
          };
        }
      }

      if (
        summary.physicalDevicePaths.some(
          dev => destPosixLower === dev || destPosixLower.startsWith(`${dev}/`)
        )
      ) {
        return {
          blocked: true,
          safe: false,
          isSameDrive: true,
          isSamePartition: true,
          matchedDriveId: drive.id,
          matchedDriveModel: summary.driveModel,
          matchedPartitionLabel: destPosix,
          matchedIsScanning: isScanning,
          reason: en
            ? `Blocked: Destination (${destTrim}) targets the raw device of ${roleLabelEn} (${summary.driveModel}).`
            : `차단됨: 복구 저장 경로(${destTrim})가 ${roleLabelKo}(${summary.driveModel})의 원시 장치 경로와 동일합니다.`
        };
      }
    }

    // 3. Raw Windows PhysicalDriveN match
    if (
      destPhysNum !== null &&
      summary.physicalDiskNumber !== null &&
      destPhysNum === summary.physicalDiskNumber
    ) {
      return {
        blocked: true,
        safe: false,
        isSameDrive: true,
        isSamePartition: true,
        matchedDriveId: drive.id,
        matchedDriveModel: summary.driveModel,
        matchedPartitionLabel: `PhysicalDrive${destPhysNum}`,
        matchedIsScanning: isScanning,
        reason: en
          ? `Blocked: Destination matches PhysicalDrive${destPhysNum} (${summary.driveModel}).`
          : `차단됨: 복구 대상 경로가 ${roleLabelKo}(PhysicalDrive${destPhysNum} · ${summary.driveModel})와 동일한 물리 드라이브입니다.`
      };
    }

    // 4. Browser mounted image filename collision
    if (
      summary.imageNames.length > 0 &&
      destBaseName &&
      summary.imageNames.some(img => img === destBaseName || img === destLower)
    ) {
      return {
        blocked: true,
        safe: false,
        isSameDrive: true,
        isSamePartition: true,
        matchedDriveId: drive.id,
        matchedDriveModel: summary.driveModel,
        matchedPartitionLabel: destBaseName,
        matchedIsScanning: isScanning,
        reason: en
          ? `Blocked: Cannot overwrite mounted source image (${destBaseName}).`
          : `차단됨: 마운트된 원본 디스크 이미지(${destBaseName})와 동일한 이름/경로로 덮어쓸 수 없습니다.`
      };
    }
  }

  return {
    blocked: false,
    safe: true,
    isSameDrive: false,
    isSamePartition: false,
    matchedDriveId: null,
    matchedDriveModel: null,
    matchedPartitionLabel: null,
    matchedIsScanning: false,
    reason: en
      ? 'Destination path is isolated from all active and scanning partitions.'
      : '스캔 및 복구 중인 원본 드라이브/파티션과 분리된 안전한 저장 경로입니다.'
  };
}

export function suggestSafeRecoveryOutputDir(
  protectedDrives: Array<DiskDrive | undefined | null>,
  allDrives?: DiskDrive[]
): string {
  const blockedLetters = new Set<string>();
  const hasAnyPosixOnlyMount = { value: false };
  const protectedList = deduplicateDrives(protectedDrives);

  for (const d of protectedList) {
    const summary = extractProtectedPartitionsForDrive(d);
    for (const l of summary.driveLetters) {
      blockedLetters.add(l);
    }
    if (summary.driveLetters.length === 0 && summary.posixMounts.length > 0) {
      hasAnyPosixOnlyMount.value = true;
    }
  }

  if (allDrives && allDrives.length > 0) {
    for (const d of allDrives) {
      if (protectedList.some(p => p.id === d.id)) continue;
      const summary = extractProtectedPartitionsForDrive(d);
      const safeLetter = summary.driveLetters.find(l => !blockedLetters.has(l));
      if (safeLetter) {
        return `${safeLetter}:\\DiskSentinel_Recovery`;
      }
      const safePosix = summary.posixMounts.find(
        m => m !== '/' && !protectedList.some(p => extractProtectedPartitionsForDrive(p).posixMounts.includes(m))
      );
      if (safePosix) {
        return `${safePosix}/DiskSentinel_Recovery`;
      }
    }
  }

  if (hasAnyPosixOnlyMount.value && blockedLetters.size === 0) {
    return '/tmp/DiskSentinel_Recovery';
  }

  const candidates = ['D', 'E', 'F', 'G', 'H', 'R', 'S', 'Z', 'C'];
  const picked = candidates.find(l => !blockedLetters.has(l)) || 'Z';
  return `${picked}:\\DiskSentinel_Recovery`;
}

let registeredDrivesCache: DiskDrive[] = [];
let registeredScanningDriveIdsCache: string[] = [];

export function registerOverwriteGuardContext(
  drives: Array<DiskDrive | undefined | null>,
  scanningDriveIds: string[] = []
): void {
  registeredDrivesCache = deduplicateDrives(drives);
  registeredScanningDriveIdsCache = Array.from(new Set(scanningDriveIds));
}

function buildFallbackProbeDriveFromId(driveId: string): DiskDrive | null {
  const trimmed = driveId.trim();
  if (!trimmed) return null;

  const winLetter = extractWindowsDriveLetter(trimmed);
  const posix = normalizePosixMountPath(trimmed);
  const physMatch = /physical(?:drive)?[-_]?(\d+)/i.exec(trimmed);
  const devicePhysicalPath = physMatch ? `\\\\.\\PhysicalDrive${physMatch[1]}` : undefined;

  if (!winLetter && !posix && !devicePhysicalPath) {
    return null;
  }

  return {
    id: trimmed,
    name: trimmed,
    model: trimmed,
    serialNumber: '',
    firmware: '',
    type: 'SSD',
    capacityGb: null,
    totalSectors: 0,
    interface: '',
    healthScore: null,
    temperatureC: null,
    powerOnHours: null,
    smartAttributes: [],
    mountPoint: winLetter ? `${winLetter}:\\` : posix || undefined,
    hardwareSpecs: devicePhysicalPath
      ? {
          devicePhysicalPath,
          vendorName: '',
          modelNumber: trimmed,
          serialNumber: '',
          firmwareRevision: '',
          busType: 'Unknown',
          busInterfaceSpeed: '',
          formFactor: '',
          totalCapacityBytes: null,
          totalCapacityGb: null,
          totalLbaSectors: null,
          logicalSectorSize: 512,
          physicalSectorSize: 512,
          isAdvancedFormat: null,
          partitionStyle: 'Unknown',
          alignmentStatus: 'N/A',
          mediaType: 'Unknown',
          rotationalSpeedRpm: null,
          trimSupported: null,
          trimActive: null,
          smartSupported: false,
          smartActive: false,
          ncqSupported: null,
          queueDepth: null,
          volatileWriteCache: null,
          writeCacheFlushSupported: null,
          readLookAheadSupported: null,
          apmAamSupported: null,
          hostReadsTb: null,
          hostWritesTb: null,
          percentageUsed: null,
          availableSparePercent: null,
          powerOnHours: null,
          powerCycles: null,
          unsafeShutdowns: null,
          mediaErrors: null,
          currentTempC: null,
          maxTempRecordedC: null,
          warningTempThresholdC: null,
          measuredKernelLatencyUs: null,
          measuredSequentialReadMbSec: null,
          measuredSequentialWriteMbSec: null,
          measuredRandom4kReadIops: null,
          probeTimestamp: 0,
          probeMethod: 'Tauri Desktop Native IPC'
        }
      : undefined
  };
}

/**
 * Checks whether writing recovery output to `targetPath` is safe with respect
 * to `driveId` and any currently scanning drives.
 * Returns `true` when safe, or `false` when an overwrite conflict is detected.
 */
export function isOverwriteSafe(
  driveId: string,
  targetPath: string,
  options?: {
    drives?: Array<DiskDrive | undefined | null>;
    scanningDriveIds?: string[];
  }
): boolean {
  const destTrim = (targetPath || '').trim();
  if (!destTrim) return false;

  const sourceDrives = options?.drives
    ? deduplicateDrives(options.drives)
    : registeredDrivesCache;
  const scanningIds = options?.scanningDriveIds ?? registeredScanningDriveIdsCache;
  const scanningSet = new Set(scanningIds);

  const normalizedId = (driveId || '').trim();
  const idWinLetter = normalizedId ? extractWindowsDriveLetter(normalizedId) : null;

  const matchedDrive = normalizedId
    ? sourceDrives.find(d => {
        if (d.id === normalizedId) return true;
        if (idWinLetter) {
          const summary = extractProtectedPartitionsForDrive(d);
          if (summary.driveLetters.includes(idWinLetter)) return true;
        }
        return false;
      }) || buildFallbackProbeDriveFromId(normalizedId)
    : null;

  const scanningDrives = sourceDrives.filter(d => scanningSet.has(d.id));
  const protectedDrives = deduplicateDrives([matchedDrive, ...scanningDrives]);

  if (protectedDrives.length === 0) {
    return true;
  }

  const evalResult = evaluateRecoveryOverwriteRisk({
    protectedDrives,
    destPath: destTrim,
    scanningDriveIds: scanningIds
  });

  return evalResult.safe && !evalResult.blocked;
}
