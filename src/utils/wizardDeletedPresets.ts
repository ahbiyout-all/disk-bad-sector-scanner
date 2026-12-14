/**
 * @file wizardDeletedPresets.ts
 * @brief Everyday-language preset definitions and state-matching helpers for
 *        the Deleted File Recovery (`deleted_files`) wizard scenario.
 * @license Apache-2.0
 */

import {
  resolveScanDepthProfile,
  ScanDepthCustomOverrides,
  ScanDepthMode
} from './recovery/recoveryMediaIo';

export type DeletedFilePresetId =
  | 'recent_recycle'
  | 'balanced_all'
  | 'photos_images'
  | 'work_docs'
  | 'videos_audio'
  | 'deep_exhaustive';

export interface DeletedFilePreset {
  id: DeletedFilePresetId;
  titleKo: string;
  titleEn: string;
  descKo: string;
  descEn: string;
  summaryKo: string;
  summaryEn: string;
  recommended?: boolean;
  fileFilterType: 'all' | 'photos' | 'docs' | 'videos' | 'archives';
  scanDepth: ScanDepthMode;
  includeJournalAndCarving: boolean;
  preserveFolderStructure: boolean;
  scanDepthOverrides: ScanDepthCustomOverrides;
}

export const DELETED_FILE_PRESETS: ReadonlyArray<DeletedFilePreset> = [
  {
    id: 'recent_recycle',
    titleKo: '방금 지운 파일 · 휴지통 비움',
    titleEn: 'Just Deleted / Emptied Trash',
    descKo: '방금 지웠거나 휴지통을 비운 파일의 원래 이름과 폴더를 빠르게 찾습니다.',
    descEn: 'Quickly recover recently deleted files or emptied Trash with original names.',
    summaryKo: '전체 형식 · 빠른 속도 · 이름·폴더 우선',
    summaryEn: 'All files · Fast speed · Names & folders first',
    fileFilterType: 'all',
    scanDepth: 'standard',
    includeJournalAndCarving: false,
    preserveFolderStructure: true,
    scanDepthOverrides: {}
  },
  {
    id: 'balanced_all',
    titleKo: '일반 삭제 파일 종합 찾기',
    titleEn: 'General Deleted Files',
    recommended: true,
    descKo: '언제 지웠는지 잘 모를 때, 폴더 기록과 남은 데이터 흔적을 함께 찾습니다.',
    descEn: 'Balanced scan combining deleted folder records and leftover raw data.',
    summaryKo: '전체 형식 · 균형 속도 · 이름 + 흔적 동시 복구',
    summaryEn: 'All files · Balanced · Records + raw recovery',
    fileFilterType: 'all',
    scanDepth: 'deep',
    includeJournalAndCarving: true,
    preserveFolderStructure: true,
    scanDepthOverrides: {}
  },
  {
    id: 'photos_images',
    titleKo: '지운 사진 · 이미지 집중 복구',
    titleEn: 'Deleted Photos & Images',
    descKo: 'JPG, PNG, GIF, 카메라 원본(RAW) 등 사라진 사진·그림만 골라 찾습니다.',
    descEn: 'Focus specifically on deleted photos, screenshots, and RAW images.',
    summaryKo: '사진·그림만 · 정밀 찾기 · 사진 내용 복구 포함',
    summaryEn: 'Photos only · Balanced · Header recovery',
    fileFilterType: 'photos',
    scanDepth: 'deep',
    includeJournalAndCarving: true,
    preserveFolderStructure: true,
    scanDepthOverrides: {}
  },
  {
    id: 'work_docs',
    titleKo: '업무 문서 · 엑셀 · PDF 찾기',
    titleEn: 'Work Docs · Excel · PDF',
    descKo: '지워진 워드, 엑셀, 파워포인트, PDF, 텍스트 문서만 집중적으로 찾습니다.',
    descEn: 'Focus on deleted Word, Excel, PowerPoint, PDF, and text files.',
    summaryKo: '문서·표·PDF · 정밀 찾기 · 원본 폴더 유지',
    summaryEn: 'Documents only · Balanced · Keep folders',
    fileFilterType: 'docs',
    scanDepth: 'deep',
    includeJournalAndCarving: true,
    preserveFolderStructure: true,
    scanDepthOverrides: {}
  },
  {
    id: 'videos_audio',
    titleKo: '지운 동영상 · 음성 파일 찾기',
    titleEn: 'Deleted Videos & Audio',
    descKo: '용량이 큰 동영상(MP4, AVI, MOV)과 녹음·음악 파일의 흔적을 넓게 찾습니다.',
    descEn: 'Search deleted video clips and audio recordings across a wider recovery span.',
    summaryKo: '영상·음성만 · 넓은 범위 복구 · 128MB 데이터 탐색',
    summaryEn: 'Video & audio · Extended 128MB data span',
    fileFilterType: 'videos',
    scanDepth: 'deep',
    includeJournalAndCarving: true,
    preserveFolderStructure: true,
    scanDepthOverrides: {
      carveMaxBytes: 128 * 1024 * 1024
    }
  },
  {
    id: 'deep_exhaustive',
    titleKo: '오래된 파일 끝까지 정밀 찾기',
    titleEn: 'Old Deletions · Thorough Search',
    descKo: '오래전에 지웠거나 흔적이 희미한 파일까지 디스크 끝까지 꼼꼼히 찾습니다.',
    descEn: 'Exhaustive search across the entire scope for older deletions (takes longer).',
    summaryKo: '전체 형식 · 최대 정밀 · 전체 구간 꼼꼼히',
    summaryEn: 'All files · Maximum precision · Full span',
    fileFilterType: 'all',
    scanDepth: 'full',
    includeJournalAndCarving: true,
    preserveFolderStructure: true,
    scanDepthOverrides: {}
  }
];

export interface DeletedFilePresetMatchInput {
  fileFilterType: string;
  scanDepth: ScanDepthMode;
  includeJournalAndCarving: boolean;
  preserveFolderStructure: boolean;
  scanDepthOverrides: ScanDepthCustomOverrides;
}

function areProfilesEqual(
  a: ReturnType<typeof resolveScanDepthProfile>,
  b: ReturnType<typeof resolveScanDepthProfile>
): boolean {
  return (
    a.depth === b.depth &&
    a.maxMftRecordsCap === b.maxMftRecordsCap &&
    a.maxDirQueueCap === b.maxDirQueueCap &&
    a.activeFilesPerFsCap === b.activeFilesPerFsCap &&
    a.ext4MaxGroups === b.ext4MaxGroups &&
    a.usnBudgetBytes === b.usnBudgetBytes &&
    a.jbd2BudgetBytes === b.jbd2BudgetBytes &&
    a.carveMaxBytes === b.carveMaxBytes &&
    a.carveMaxFiles === b.carveMaxFiles &&
    a.enableNtfsOrphanMftCarving === b.enableNtfsOrphanMftCarving &&
    a.enableNtfsLogFileDeepParse === b.enableNtfsLogFileDeepParse &&
    a.enableExfatDirChainFollow === b.enableExfatDirChainFollow &&
    a.enableExt4IndirectBlocks === b.enableExt4IndirectBlocks
  );
}

export function matchDeletedFilePreset(
  input: DeletedFilePresetMatchInput
): DeletedFilePresetId | null {
  const currentProfile = resolveScanDepthProfile(input.scanDepth, input.scanDepthOverrides);
  for (const preset of DELETED_FILE_PRESETS) {
    if (
      preset.fileFilterType !== input.fileFilterType ||
      preset.scanDepth !== input.scanDepth ||
      preset.includeJournalAndCarving !== input.includeJournalAndCarving ||
      preset.preserveFolderStructure !== input.preserveFolderStructure
    ) {
      continue;
    }
    const presetProfile = resolveScanDepthProfile(preset.scanDepth, preset.scanDepthOverrides);
    if (areProfilesEqual(currentProfile, presetProfile)) {
      return preset.id;
    }
  }
  return null;
}
