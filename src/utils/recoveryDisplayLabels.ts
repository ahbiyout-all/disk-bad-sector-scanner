/**
 * @file recoveryDisplayLabels.ts
 * @brief Converts technical forensic grades, collision states, filesystem identifiers, and
 *        folder markers into clear, everyday user-friendly language for Simple Explorer View.
 * @license Apache-2.0
 */

import type { DiskDrive } from '../types';
import type {
  ArtifactCollisionState,
  RecoverabilityGrade,
  RecoveredFileArtifact,
  RecoveredPartitionArtifact
} from './realRecoveryEngine';
import { formatByteSize } from './realRecoveryEngine';
import { isExistingFolderFile } from './recoveryEnhancements';

export interface FriendlyGradeInfo {
  label: string;
  shortLabel: string;
  description: string;
  dotClass: string;
  textClass: string;
}

export function getFriendlyGradeInfo(
  grade: RecoverabilityGrade | undefined,
  en: boolean
): FriendlyGradeInfo {
  switch (grade) {
    case 'A':
      return {
        label: en ? 'Recovery Chance · Very High' : '복구 가능 · 매우 높음',
        shortLabel: en ? 'Very High' : '매우 높음',
        description: en
          ? 'This file appears completely intact and should open normally after recovery.'
          : '파일 손상 없이 원본 그대로 깔끔하게 되살릴 수 있습니다.',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400'
      };
    case 'B':
      return {
        label: en ? 'Recovery Chance · High' : '복구 가능 · 높음',
        shortLabel: en ? 'High' : '높음',
        description: en
          ? 'Most data is intact and expected to recover cleanly.'
          : '대부분의 데이터가 온전하여 정상 복구가 가능합니다.',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400'
      };
    case 'C':
      return {
        label: en ? 'Partial Damage Possible' : '일부 손상 주의',
        shortLabel: en ? 'Partial Risk' : '일부 손상 주의',
        description: en
          ? 'Some parts may be overwritten. Check the preview before recovering.'
          : '일부 구간이 손상되었을 수 있으니 미리보기로 열리는지 확인해 보세요.',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400'
      };
    case 'D':
      return {
        label: en ? 'Damaged · Low Chance' : '손상 위험',
        shortLabel: en ? 'Low Chance' : '손상 위험',
        description: en
          ? 'Overwritten areas or bad sectors detected; only part of the file may open.'
          : '다른 데이터에 덮여 일부만 열리거나 깨질 수 있습니다.',
        dotClass: 'bg-orange-500',
        textClass: 'text-orange-700 dark:text-orange-400'
      };
    default:
      return {
        label: en ? 'Severely Damaged' : '손상 심함',
        shortLabel: en ? 'Damaged' : '손상 심함',
        description: en
          ? 'Most of the file data appears lost or overwritten.'
          : '데이터 대부분이 유실되어 정상적으로 열리지 않을 가능성이 높습니다.',
        dotClass: 'bg-red-500',
        textClass: 'text-red-700 dark:text-red-400'
      };
  }
}

export interface FriendlyOriginInfo {
  label: string;
  dotClass: string;
  textClass: string;
  isExisting: boolean;
}

export function getFriendlyFileOriginInfo(
  artifact: RecoveredFileArtifact,
  en: boolean
): FriendlyOriginInfo {
  const isExisting = isExistingFolderFile(artifact);
  if (isExisting) {
    return {
      label: en ? 'Currently in Folder' : '현재 있는 파일',
      dotClass: 'bg-emerald-500',
      textClass: 'text-emerald-700 dark:text-emerald-400',
      isExisting: true
    };
  }

  const colState: ArtifactCollisionState = artifact.collisionState || 'intact';
  const isCarved =
    artifact.entryStatus === 'carved' || colState === 'carved_unallocated';

  if (artifact.recycleBinRecovered) {
    return {
      label: en ? 'Found in Recycle Bin' : '휴지통에서 찾은 파일',
      dotClass: 'bg-sky-500',
      textClass: 'text-sky-700 dark:text-sky-400',
      isExisting: false
    };
  }

  if (isCarved) {
    return {
      label: en ? 'Found by Deep Scan' : '정밀 탐색으로 찾은 파일',
      dotClass: 'bg-amber-500',
      textClass: 'text-amber-700 dark:text-amber-400',
      isExisting: false
    };
  }

  return {
    label: en ? 'Deleted File' : '삭제된 파일',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-700 dark:text-rose-400',
    isExisting: false
  };
}

export function getFriendlyCollisionNote(
  artifact: RecoveredFileArtifact,
  en: boolean
): string | null {
  const colState: ArtifactCollisionState = artifact.collisionState || 'intact';
  if (colState === 'bad_sector_overlap') {
    return en
      ? 'Located near a damaged disk area'
      : '손상된 디스크 구간과 겹쳐 있음';
  }
  if (colState === 'overwritten') {
    return en
      ? 'Overwritten by newer files'
      : '새 파일에 의해 일부 덮어쓰기됨';
  }
  if (colState === 'partial_collision') {
    return en
      ? 'Partially overlaps another file'
      : '다른 파일과 저장 공간 일부 겹침';
  }
  return null;
}

export function getFriendlyFolderName(
  folderPath: string,
  rawName: string,
  en: boolean
): string {
  if (folderPath === '\\') {
    return en ? 'My Drive (Root)' : '내 드라이브 (최상위)';
  }
  const lower = rawName.toLowerCase();
  if (lower === '$recycle.bin') {
    return en ? 'Recycle Bin' : '휴지통 ($Recycle.Bin)';
  }
  if (lower.startsWith('__unallocated')) {
    return en ? 'Deep-Scanned Files' : '정밀 탐색으로 찾은 파일';
  }
  if (lower.startsWith('__orphaned')) {
    return en ? 'Folders Without Original Path' : '원래 폴더를 알 수 없는 파일';
  }
  if (lower.startsWith('__deleted')) {
    return en ? 'Deleted Items' : '삭제된 항목';
  }
  return rawName;
}

export interface FriendlyPartitionInfo {
  displayTitle: string;
  friendlyFormat: string;
  healthLabel: string;
  healthDotClass: string;
  healthTextClass: string;
  healthDescription: string;
}

export function getFriendlyPartitionInfo(
  partition: RecoveredPartitionArtifact,
  en: boolean
): FriendlyPartitionInfo {
  const fs = (partition.filesystem || 'Unknown').trim();
  const upper = fs.toUpperCase();

  let friendlyFormat = en ? `${fs} Drive` : `${fs} 드라이브`;
  if (upper.includes('NTFS')) {
    friendlyFormat = en ? 'Windows Drive (NTFS)' : 'Windows NTFS 드라이브';
  } else if (upper.includes('EXFAT')) {
    friendlyFormat = en ? 'Large External Drive (exFAT)' : '대용량 외장 드라이브 (exFAT)';
  } else if (upper.includes('FAT32') || upper.includes('FAT16') || upper.includes('FAT')) {
    friendlyFormat = en ? `USB / SD Drive (${fs})` : `범용 USB · SD 드라이브 (${fs})`;
  } else if (upper.includes('EXT4') || upper.includes('EXT3') || upper.includes('EXT2') || upper.includes('XFS') || upper.includes('BTRFS')) {
    friendlyFormat = en ? `Linux Drive (${fs})` : `Linux 드라이브 (${fs})`;
  } else if (upper.includes('APFS') || upper.includes('HFS')) {
    friendlyFormat = en ? `Mac Drive (${fs})` : `Mac 드라이브 (${fs})`;
  } else if (upper.includes('BITLOCKER') || upper.includes('LUKS')) {
    friendlyFormat = en ? `Encrypted Drive (${fs})` : `암호화된 드라이브 (${fs})`;
  }

  const cleanLabel = (partition.volumeLabel || '').trim();
  const displayTitle = cleanLabel
    ? cleanLabel
    : en
    ? `Recovered Drive #${partition.index}`
    : `찾은 드라이브 #${partition.index}`;

  if (partition.hasOverlapConflict) {
    return {
      displayTitle,
      friendlyFormat,
      healthLabel: en ? 'Overlaps Another Candidate' : '다른 후보와 영역 겹침',
      healthDotClass: 'bg-amber-500',
      healthTextClass: 'text-amber-700 dark:text-amber-400',
      healthDescription: en
        ? 'An older or duplicate partition boundary overlaps here. Browse files inside to see which one has your data.'
        : '예전 파티션 흔적과 영역이 겹칩니다. "이 드라이브 안의 파일 보기"로 내 파일이 들어 있는지 먼저 확인하세요.'
    };
  }

  const grade = partition.grade || 'C';
  if (grade === 'A' || grade === 'B') {
    return {
      displayTitle,
      friendlyFormat,
      healthLabel: en ? 'Ready to Recover' : '완전 복구 가능',
      healthDotClass: 'bg-emerald-500',
      healthTextClass: 'text-emerald-700 dark:text-emerald-400',
      healthDescription: en
        ? 'Drive structure looks healthy. You can browse files inside or include this drive for restoration.'
        : '드라이브 구조가 온전합니다. 내부 파일을 바로 열람하거나 복원 대상에 포함할 수 있습니다.'
    };
  }

  if (grade === 'C') {
    return {
      displayTitle,
      friendlyFormat,
      healthLabel: en ? 'Check Files Inside' : '일부 점검 필요',
      healthDotClass: 'bg-amber-500',
      healthTextClass: 'text-amber-700 dark:text-amber-400',
      healthDescription: en
        ? 'Some boot information is missing, so previewing files inside is recommended.'
        : '일부 시작 정보가 약하므로 먼저 내부 파일 보기로 데이터를 확인하는 것이 좋습니다.'
    };
  }

  return {
    displayTitle,
    friendlyFormat,
    healthLabel: en ? 'Damaged / Uncertain' : '손상 주의',
    healthDotClass: 'bg-red-500',
    healthTextClass: 'text-red-700 dark:text-red-400',
    healthDescription: en
      ? 'This candidate may be a leftover fragment. Check files inside before restoring.'
      : '과거 흔적이거나 손상된 영역일 수 있습니다. 파일 목록을 먼저 확인하세요.'
  };
}

const THUMBNAIL_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);
export const MAX_CARD_THUMBNAIL_BYTES = 15 * 1024 * 1024;

export function isThumbnailSupportedImage(artifact: RecoveredFileArtifact): boolean {
  const ext = (artifact.extension || '').toLowerCase();
  return (
    THUMBNAIL_IMAGE_EXTENSIONS.has(ext) &&
    artifact.sizeBytes > 0 &&
    artifact.sizeBytes <= MAX_CARD_THUMBNAIL_BYTES
  );
}

export function getImageMimeForExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'image/jpeg';
  }
}

export interface FriendlyDiskLabel {
  /** Readable headline for non-expert users, e.g. "D: · Samsung SSD 980 PRO (931GB)" */
  displayName: string;
  /** Compact prefix badge for folder roots, breadcrumbs, and table rows, e.g. "D:" or "USB" */
  shortBadge: string;
  /** Secondary technical detail shown in tooltips / sublines, e.g. "\\.\PhysicalDrive1 · NTFS" */
  detail: string;
  /** True when the recovery source is a disk image file (.img/.dd/.vhd) */
  isImage: boolean;
}

function normalizeDriveLetterPrefix(rawMount: string | undefined): string | null {
  if (!rawMount) return null;
  const trimmed = rawMount.trim();
  const winMatch = trimmed.match(/^([A-Za-z]):/);
  if (winMatch) return `${winMatch[1].toUpperCase()}:`;
  return null;
}

function formatCapacityCompact(capacityGb: number | null | undefined): string | null {
  if (capacityGb === null || capacityGb === undefined || !Number.isFinite(capacityGb) || capacityGb <= 0) {
    return null;
  }
  if (capacityGb >= 1000) {
    const tb = capacityGb / 1000;
    return `${Number.isInteger(tb) ? tb : tb.toFixed(1)}TB`;
  }
  if (capacityGb < 1) {
    return `${Math.max(1, Math.round(capacityGb * 1024))}MB`;
  }
  return `${Math.round(capacityGb * 10) / 10}GB`;
}

function stripLeadingDrivePrefix(text: string, driveLetter: string | null): string {
  if (!driveLetter) return text;
  const escaped = driveLetter.replace(':', '');
  const re = new RegExp(`^${escaped}:(?:\\\\|\\/|\\s*·\\s*|\\s+-\\s*|\\s+)`, 'i');
  return text.replace(re, '').trim();
}

function hasTrailingCapacityHint(text: string): boolean {
  return /\(\s*\d+(?:\.\d+)?\s*(?:MB|GB|TB|PB|MiB|GiB|TiB)\s*\)$/i.test(text);
}

function humanizeBarePhysicalDriveName(text: string, en: boolean): string {
  const m = text.match(/^(?:\\\\\.\\)?PhysicalDrive(\d+)$/i);
  if (m) {
    return en ? `Disk ${m[1]}` : `디스크 ${m[1]}`;
  }
  return text;
}

export function formatFriendlyDiskLabel(params: {
  drive?: Pick<
    DiskDrive,
    'id' | 'name' | 'model' | 'mountPoint' | 'capacityGb' | 'fileSystem' | 'isExternal' | 'hardwareSpecs' | 'type'
  > | null;
  localFile?: { name: string; size: number } | null;
  fallbackLabel?: string | null;
  en: boolean;
}): FriendlyDiskLabel | null {
  const { drive, localFile, fallbackLabel, en } = params;

  if (localFile && localFile.name) {
    const sizeText = Number.isFinite(localFile.size) && localFile.size > 0
      ? formatByteSize(localFile.size)
      : null;
    const baseName = localFile.name.trim();
    const displayName = sizeText ? `${baseName} (${sizeText})` : baseName;
    return {
      displayName,
      shortBadge: en ? 'IMG' : '이미지',
      detail: en ? `Disk image file · ${displayName}` : `디스크 이미지 파일 · ${displayName}`,
      isImage: true
    };
  }

  if (drive) {
    const driveLetter = normalizeDriveLetterPrefix(drive.mountPoint);
    const rawName = (drive.name || '').trim();
    const rawModel = (drive.model || '').trim();
    // Prefer a human-friendly model name; humanize bare PhysicalDrive strings and dedupe leading drive letters
    const pickedModel = rawModel || rawName || (en ? 'Unknown Disk' : '알 수 없는 디스크');
    const dedupedModel = stripLeadingDrivePrefix(pickedModel, driveLetter) || pickedModel;
    const cleanModel = humanizeBarePhysicalDriveName(dedupedModel, en);
    const capacityText = formatCapacityCompact(drive.capacityGb);
    const fsText = (drive.fileSystem || '').trim();
    const mediaPrefix = drive.isExternal
      ? drive.type === 'SD_CARD'
        ? 'SD'
        : 'USB'
      : null;

    const headParts: string[] = [];
    if (driveLetter) {
      headParts.push(driveLetter);
    } else if (mediaPrefix) {
      headParts.push(mediaPrefix);
    }
    headParts.push(cleanModel);

    let displayName = headParts.join(' · ');
    if (capacityText && !hasTrailingCapacityHint(cleanModel)) {
      displayName = `${displayName} (${capacityText})`;
    }

    const shortBadge =
      driveLetter ||
      mediaPrefix ||
      (drive.type === 'NVMe' ? 'NVMe' : drive.type === 'SSD' ? 'SSD' : drive.type === 'HDD' ? 'HDD' : en ? 'Disk' : '디스크');

    const physPath = (
      drive.hardwareSpecs?.devicePhysicalPath ||
      drive.mountPoint ||
      (/^(?:\\\\\.\\)?PhysicalDrive\d+$/i.test(dedupedModel) ? dedupedModel : '') ||
      drive.id ||
      ''
    ).trim();
    const detailParts = [
      cleanModel,
      capacityText && !hasTrailingCapacityHint(cleanModel) ? capacityText : null,
      fsText || null,
      physPath || null,
      drive.isExternal ? (en ? 'External' : '외장') : en ? 'Internal' : '내장'
    ].filter(Boolean) as string[];

    return {
      displayName,
      shortBadge,
      detail: detailParts.join(' · '),
      isImage: false
    };
  }

  const fb = (fallbackLabel || '').trim();
  if (fb) {
    // Clean up "Model (\\.\PhysicalDrive1)" or "Model (D:\)" into headline + technical detail
    // while keeping non-path hints like "(1TB)" in the headline
    const parenMatch = fb.match(/^(.+?)\s*\((\\\\\.\\PhysicalDrive\d+|\/dev\/[^)]+|[A-Za-z]:\\?)\)$/);
    if (parenMatch) {
      const headline = humanizeBarePhysicalDriveName(parenMatch[1].trim(), en);
      const extra = parenMatch[2].trim();
      const isImgFile = /\.(img|dd|vhd|vhdx|bin|iso|raw)$/i.test(headline);
      const letter = normalizeDriveLetterPrefix(extra);
      const cleanHeadline = stripLeadingDrivePrefix(headline, letter) || headline;
      return {
        displayName: letter ? `${letter} · ${cleanHeadline}` : cleanHeadline,
        shortBadge: letter || (isImgFile ? (en ? 'IMG' : '이미지') : en ? 'Disk' : '디스크'),
        detail: `${cleanHeadline} · ${extra}`,
        isImage: isImgFile
      };
    }
    const cleanFb = humanizeBarePhysicalDriveName(fb, en);
    const isImgFile = /\.(img|dd|vhd|vhdx|bin|iso|raw)$/i.test(cleanFb);
    return {
      displayName: cleanFb,
      shortBadge: isImgFile ? (en ? 'IMG' : '이미지') : en ? 'Disk' : '디스크',
      detail: fb,
      isImage: isImgFile
    };
  }

  return null;
}

