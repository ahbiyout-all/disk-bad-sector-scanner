/**
 * @file recoveryDisplayLabels.ts
 * @brief Converts technical forensic grades, collision states, filesystem identifiers, and
 *        folder markers into clear, everyday user-friendly language for Simple Explorer View.
 * @license Apache-2.0
 */

import type { DiskDrive } from '../types';
import type {
  ArtifactCollisionState,
  ArtifactValidationState,
  RecoverabilityGrade,
  RecoveredFileArtifact,
  RecoveredPartitionArtifact
} from './realRecoveryEngine';
import { formatByteSize } from './realRecoveryEngine';
import { isExistingFolderFile } from './recoveryEnhancements';

export interface FriendlyGradeInfo {
  label: string;
  shortLabel: string;
  shortReason: string;
  description: string;
  dotClass: string;
  textClass: string;
  bannerClass: string;
}

export function getFriendlyGradeInfo(
  grade: RecoverabilityGrade | undefined,
  en: boolean
): FriendlyGradeInfo {
  switch (grade) {
    case 'A':
      return {
        label: en ? 'Ready to open' : '바로 열 수 있음',
        shortLabel: en ? 'Ready to open' : '바로 열 수 있음',
        shortReason: en ? 'File data is completely intact' : '파일 데이터가 온전히 남아 있음',
        description: en
          ? 'This file is completely intact and should open normally after saving.'
          : '파일 손상 없이 저장 후 바로 정상적으로 열 수 있습니다.',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400',
        bannerClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
      };
    case 'B':
      return {
        label: en ? 'Likely opens' : '정상 열림 예상',
        shortLabel: en ? 'Likely opens' : '정상 열림 예상',
        shortReason: en ? 'Core data and structure look good' : '핵심 데이터와 구조가 양호함',
        description: en
          ? 'Almost all data is intact and expected to open cleanly.'
          : '대부분의 데이터가 온전하여 저장 후 정상적으로 열릴 가능성이 높습니다.',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400',
        bannerClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
      };
    case 'C':
      return {
        label: en ? 'May be damaged' : '일부 손상 주의',
        shortLabel: en ? 'May be damaged' : '일부 손상 주의',
        shortReason: en ? 'Check preview before saving' : '미리보기로 열리는지 확인 필요',
        description: en
          ? 'Some parts may be overwritten or incomplete. Check the preview before saving.'
          : '일부 구간이 비어 있거나 덮어쓰였을 수 있으니 미리보기로 먼저 확인해 보세요.',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400',
        bannerClass: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      };
    case 'D':
      return {
        label: en ? 'Damaged · Partial only' : '손상됨 · 일부만 복구',
        shortLabel: en ? 'Damaged · Partial' : '손상됨 · 일부만 열림',
        shortReason: en ? 'Overwritten or unreadable sectors found' : '덮어쓰이거나 읽지 못한 구간 있음',
        description: en
          ? 'Overwritten areas or bad sectors were detected; only part of the file may open.'
          : '다른 데이터에 덮였거나 손상 구간이 겹쳐 파일의 일부만 열릴 수 있습니다.',
        dotClass: 'bg-orange-500',
        textClass: 'text-orange-700 dark:text-orange-400',
        bannerClass: 'border-orange-500/35 bg-orange-500/10 text-orange-800 dark:text-orange-300'
      };
    default:
      return {
        label: en ? 'Unlikely to open' : '열리지 않을 수 있음',
        shortLabel: en ? 'Unlikely to open' : '열리지 않을 수 있음',
        shortReason: en ? 'Most file data is missing or overwritten' : '데이터 대부분이 유실되거나 덮어쓰임',
        description: en
          ? 'Most of the original file data appears lost or overwritten by newer files.'
          : '원본 데이터 대부분이 새 파일에 덮이거나 유실되어 열리지 않을 가능성이 높습니다.',
        dotClass: 'bg-red-500',
        textClass: 'text-red-700 dark:text-red-400',
        bannerClass: 'border-red-500/35 bg-red-500/10 text-red-800 dark:text-red-300'
      };
  }
}

export interface PlainRecoverabilityVerdict extends FriendlyGradeInfo {
  canAttemptRepair: boolean;
}

export function getPlainRecoverabilityVerdict(
  artifact: RecoveredFileArtifact,
  en: boolean,
  liveValidation?: { state: ArtifactValidationState; note?: string } | null
): PlainRecoverabilityVerdict {
  const base = getFriendlyGradeInfo(artifact.recoverabilityGrade, en);
  const ext = (artifact.extension || '').toLowerCase().replace(/^\./, '');
  const repairSupportedExt = ext === 'jpg' || ext === 'jpeg' || ext === 'mp4' || ext === 'mov';
  const validationState: ArtifactValidationState | undefined = liveValidation?.state || artifact.validationState;
  const colState: ArtifactCollisionState = artifact.collisionState || 'intact';
  const zeroPadded = artifact.zeroPaddedSectors ?? 0;

  let shortReason = base.shortReason;
  let description = base.description;

  if (artifact.sizeBytes === 0) {
    return {
      ...getFriendlyGradeInfo('F', en),
      shortReason: en ? 'Empty file (0 B)' : '빈 파일 (0 B)',
      description: en
        ? 'This directory entry has 0 bytes recorded and contains no recoverable file content.'
        : '파일 크기가 0바이트로 기록되어 있어 복원할 실제 내용이 남아 있지 않습니다.',
      canAttemptRepair: false
    };
  }

  if (colState === 'overwritten') {
    shortReason = en ? 'Overwritten by newer files' : '새 파일에 의해 일부 덮어쓰기됨';
    description = en
      ? 'Another file saved later reused part of this disk space.'
      : '삭제 이후 저장된 다른 파일이 이 공간의 일부를 다시 사용했습니다.';
  } else if (colState === 'bad_sector_overlap') {
    shortReason = en ? 'Overlaps a damaged disk area' : '손상된 디스크 구간과 겹쳐 있음';
    description = en
      ? 'Part of this file sits on unreadable sectors and was padded safely.'
      : '파일 일부가 읽을 수 없는 배드섹터 구간에 걸쳐 있어 해당 영역을 비워서 읽었습니다.';
  } else if (colState === 'partial_collision') {
    shortReason = en ? 'Shares space with another file' : '다른 파일과 저장 공간 일부 겹침';
    description = en
      ? 'A newer file partially overlaps this location; preview to verify contents.'
      : '다른 파일과 저장 공간이 일부 겹쳐 있으니 미리보기로 내용을 확인해 보세요.';
  } else if (zeroPadded > 0 || validationState === 'zero_padded') {
    shortReason =
      zeroPadded > 0
        ? en
          ? `${zeroPadded.toLocaleString()} unreadable block(s) skipped`
          : `읽지 못한 구간 ${zeroPadded.toLocaleString()}개 건너뜀`
        : en
        ? 'Contains blank zero-filled sections'
        : '일부 구간이 빈(0) 데이터로 채워짐';
  } else if (validationState === 'truncated_footer') {
    shortReason = repairSupportedExt
      ? en
        ? 'File ending missing (auto-repairable)'
        : '끝부분 누락 (자동 수복 가능)'
      : en
      ? 'File ending is incomplete'
      : '파일 끝부분이 일부 잘려 있음';
  } else if (validationState === 'header_only') {
    shortReason = repairSupportedExt
      ? en
        ? 'Only file start found (try repair)'
        : '파일 시작만 발견 (수복 시도 가능)'
      : en
      ? 'Only file header was recovered'
      : '파일 시작 헤더 일부만 남아 있음';
  } else if (validationState === 'valid' && (artifact.recoverabilityGrade === 'A' || artifact.recoverabilityGrade === 'B')) {
    shortReason = en ? 'Structure checked · intact' : '파일 구조 검사 통과 · 정상';
  } else if (artifact.entryStatus === 'existing') {
    shortReason = en ? 'Still intact in original folder' : '원래 폴더에 온전히 남아 있음';
  }

  const needsRepair =
    repairSupportedExt &&
    (validationState === 'truncated_footer' ||
      validationState === 'header_only' ||
      validationState === 'zero_padded' ||
      artifact.recoverabilityGrade === 'C' ||
      artifact.recoverabilityGrade === 'D');

  return {
    ...base,
    shortReason,
    description,
    canAttemptRepair: needsRepair
  };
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

