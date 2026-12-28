/**
 * @file postScanGuidance.ts
 * @brief Pure helpers that convert scan completion outcomes and drive metadata into
 *        clear everyday next-step actions and clone-before-repair readiness checklists.
 * @license Apache-2.0
 */

import type { AppLocale, DiskDrive, SavedScanRecord } from '../types';
import { formatFriendlyDiskLabel, FriendlyDiskLabel } from './recoveryDisplayLabels';
import { REPAIR_CONFIRMATION_PHRASE, RepairPipelineMode } from './badSectorRepairEngine';

export type PostScanActionId = 'clone' | 'trace' | 'report' | 'repair' | 'done';

export interface PostScanActionStep {
  id: PostScanActionId;
  label: string;
  hint: string;
  primary: boolean;
}

export interface PostScanGuidancePlan {
  urgency: 'critical' | 'caution' | 'healthy';
  badgeLabel: string;
  headline: string;
  summary: string;
  diskInfo: FriendlyDiskLabel | null;
  actions: PostScanActionStep[];
}

export function buildPostScanNextSteps(params: {
  record: Pick<SavedScanRecord, 'driveId' | 'driveModel' | 'badCount' | 'slowCount' | 'criticalCount'>;
  drive?: DiskDrive | null;
  locale: AppLocale;
  hasTraceableLba?: boolean;
}): PostScanGuidancePlan {
  const { record, drive, locale, hasTraceableLba = false } = params;
  const en = locale === 'en';
  const diskInfo = formatFriendlyDiskLabel({
    drive: drive ?? null,
    fallbackLabel: record.driveModel,
    en
  });
  const displayDisk = diskInfo?.displayName || record.driveModel;

  if (record.badCount > 0) {
    return {
      urgency: 'critical',
      badgeLabel: en ? 'Action Needed' : '즉시 조치 권장',
      headline: en
        ? `Back up ${displayDisk} before attempting any repair`
        : `${displayDisk} — 수복 전에 먼저 중요 파일을 백업하세요`,
      summary: en
        ? `${record.badCount.toLocaleString()} unreadable bad sector(s) were detected. Clone or copy important files to another healthy drive first, then inspect which files overlap the damaged area.`
        : `읽기 불가 구역(배드섹터) ${record.badCount.toLocaleString()}개가 발견되었습니다. 수복 작업을 바로 실행하면 원본 데이터가 손실될 수 있으므로 다른 정상 드라이브로 복제·백업한 뒤 손상된 파일을 확인하세요.`,
      diskInfo,
      actions: [
        {
          id: 'clone',
          label: en ? '1. Clone / Back Up First' : '1. 안전 복제·백업 먼저 하기',
          hint: en ? 'Safest first step before any write operation' : '쓰기 작업 전 데이터를 지키는 가장 안전한 첫 단계',
          primary: true
        },
        ...(hasTraceableLba
          ? [
              {
                id: 'trace' as const,
                label: en ? '2. Check Affected Files' : '2. 손상 구간 파일 확인',
                hint: en ? 'See which files sit on bad sectors' : '불량 구역과 겹치는 파일 이름 확인',
                primary: false
              }
            ]
          : []),
        {
          id: 'report',
          label: en ? 'Save Diagnostic Report' : '진단서 보기·저장',
          hint: en ? 'Export PDF, HTML, or CSV record' : 'PDF/HTML/CSV 검사 기록 보관',
          primary: false
        },
        {
          id: 'repair',
          label: en ? 'Open Repair Tool (After Backup)' : '백업 후 수복 도구 열기',
          hint: en ? 'Only after important data is safely backed up' : '중요 데이터 백업 완료 후에만 진행 권장',
          primary: false
        }
      ]
    };
  }

  const warningCount = (record.criticalCount || 0) + (record.slowCount || 0);
  if (warningCount > 0) {
    return {
      urgency: 'caution',
      badgeLabel: en ? 'Keep an Eye On It' : '주의 관찰 권장',
      headline: en
        ? `No bad sectors found on ${displayDisk}, but some slow areas exist`
        : `${displayDisk} — 불량 구역은 없지만 느린 구간이 있습니다`,
      summary: en
        ? `${warningCount.toLocaleString()} slow or high-latency area(s) were observed. Save this report as a baseline and consider backing up irreplaceable files if delays grow over time.`
        : `응답이 지연된 구간 ${warningCount.toLocaleString()}개가 관찰되었습니다. 현재 결과를 진단서로 저장해 두고, 지연이 늘어난다면 중요 파일을 미리 백업하세요.`,
      diskInfo,
      actions: [
        {
          id: 'report',
          label: en ? 'Save Baseline Report' : '기준 진단서 저장하기',
          hint: en ? 'Compare against future scans' : '다음 검사와 비교할 수 있도록 보관',
          primary: true
        },
        {
          id: 'clone',
          label: en ? 'Preventive Backup / Clone' : '예방 차원 복제·백업',
          hint: en ? 'Optional extra safety for important files' : '중요 자료가 있다면 미리 사본 만들기',
          primary: false
        },
        {
          id: 'done',
          label: en ? 'Done' : '확인',
          hint: en ? 'Return to dashboard' : '대시보드로 돌아가기',
          primary: false
        }
      ]
    };
  }

  return {
    urgency: 'healthy',
    badgeLabel: en ? 'Healthy Result' : '정상 완료',
    headline: en
      ? `${displayDisk} passed with no unreadable areas`
      : `${displayDisk} — 검사한 구역이 모두 정상입니다`,
    summary: en
      ? 'No bad sectors were detected in this scan. You can save the diagnostic report for your records or finish now.'
      : '이번 검사 범위에서 불량 구역이나 심각한 지연이 발견되지 않았습니다. 필요하면 진단서를 저장해 보관하세요.',
    diskInfo,
    actions: [
      {
        id: 'report',
        label: en ? 'View / Save Report' : '상세 진단서 보기',
        hint: en ? 'Keep a clean health record' : '정상 검사 기록 저장',
        primary: true
      },
      {
        id: 'done',
        label: en ? 'Done' : '확인',
        hint: en ? 'Close summary' : '요약 창 닫기',
        primary: false
      }
    ]
  };
}

export interface CloneBeforeRepairStep {
  id: 'backup' | 'media' | 'unlock';
  number: 1 | 2 | 3;
  title: string;
  description: string;
  status: 'done' | 'pending' | 'warning' | 'blocked';
}

export interface CloneBeforeRepairReadiness {
  isDestructive: boolean;
  readyToExecute: boolean;
  mediaCaveat: string;
  steps: CloneBeforeRepairStep[];
}

export function describeStorageReallocCaveat(
  drive: Pick<DiskDrive, 'type' | 'isExternal' | 'hardwareSpecs' | 'model'> | null | undefined,
  locale: AppLocale
): { kind: 'cmr_hdd' | 'ssd_nvme' | 'usb_bridge' | 'unknown'; message: string } {
  const en = locale === 'en';
  if (!drive) {
    return {
      kind: 'unknown',
      message: en
        ? 'Physical reallocation behavior depends on the drive controller; back up before writing.'
        : '물리 재할당 동작은 컨트롤러마다 다르므로 쓰기 전 반드시 백업하세요.'
    };
  }
  const busType = (drive.hardwareSpecs?.busType || '').toUpperCase();
  const isUsb = drive.isExternal || busType.includes('USB') || drive.type === 'SD_CARD';
  if (isUsb) {
    return {
      kind: 'usb_bridge',
      message: en
        ? 'USB / external bridge drive: low-level firmware reallocation requests are often blocked or ignored by the bridge chip.'
        : 'USB/외장 브릿지 연결 장치: 브릿지 칩셋이 펌웨어 재할당 요청을 차단하거나 무시할 수 있습니다.'
    };
  }
  if (drive.type === 'NVMe' || drive.type === 'SSD') {
    return {
      kind: 'ssd_nvme',
      message: en
        ? 'SSD / NVMe drive: zero-filling does not directly map around physical flash blocks because the controller FTL manages wear leveling internally.'
        : 'SSD/NVMe 장치: 내부 FTL이 블록 매핑을 관리하므로 제로필이 특정 물리 셀의 재할당을 보장하지 않습니다.'
    };
  }
  return {
    kind: 'cmr_hdd',
    message: en
      ? 'HDD drive: zero-filling asks firmware to remap pending sectors on CMR HDDs, though SMR HDDs may delay physical reallocation.'
      : 'HDD 장치: 일반 CMR HDD는 보류 섹터 재할당을 요청하지만, SMR 방식 HDD는 물리 재할당이 보장되지 않습니다.'
  };
}

export function evaluateCloneBeforeRepairReadiness(params: {
  drive?: Pick<DiskDrive, 'type' | 'isExternal' | 'hardwareSpecs' | 'model'> | null;
  mode: RepairPipelineMode;
  hasClonedFirst: boolean;
  backupConfirmed: boolean;
  confirmPhrase: string;
  readOnlyLocked: boolean;
  safetyAllowed: boolean;
  locale: AppLocale;
}): CloneBeforeRepairReadiness {
  const {
    drive,
    mode,
    hasClonedFirst,
    backupConfirmed,
    confirmPhrase,
    readOnlyLocked,
    safetyAllowed,
    locale
  } = params;
  const en = locale === 'en';
  const isDestructive = mode !== 'verify_only';
  const media = describeStorageReallocCaveat(drive, locale);
  const phraseOk = confirmPhrase.trim().toUpperCase() === REPAIR_CONFIRMATION_PHRASE;
  const backupStepDone = backupConfirmed;
  const unlockStepDone = safetyAllowed && !readOnlyLocked && phraseOk;

  const steps: CloneBeforeRepairStep[] = [
    {
      id: 'backup',
      number: 1,
      title: en ? 'Clone / Back Up First' : '먼저 복제·백업 완료',
      description: backupConfirmed
        ? en
          ? 'You confirmed important files are already backed up.'
          : '중요 파일 백업 완료를 직접 확인했습니다.'
        : hasClonedFirst
        ? en
          ? 'Image Cloner was opened for this drive. Once your backup finishes, check the confirmation box below.'
          : '이 디스크의 복제 도구를 열었습니다. 백업이 완료되면 아래 확인란에 체크해 주세요.'
        : en
        ? 'Run the LBA Image Cloner before writing zeros so unreadable files can still be salvaged.'
        : '제로필 전에 이미지 복제기로 손상 구역을 먼저 백업하면 중요 파일을 지킬 수 있습니다.',
      status: backupConfirmed ? 'done' : hasClonedFirst ? 'warning' : 'pending'
    },
    {
      id: 'media',
      number: 2,
      title: en ? 'Understand Drive Behavior' : '저장장치 특성 확인',
      description: media.message,
      status: media.kind === 'cmr_hdd' ? 'done' : 'warning'
    },
    {
      id: 'unlock',
      number: 3,
      title: en ? 'Unlock & Confirm Phrase' : '쓰기 잠금 해제 및 확인 문구',
      description: !safetyAllowed
        ? en
          ? readOnlyLocked
            ? 'Read-Only Lock is active. Unlock write mode only after Step 1 is done.'
            : 'This drive is protected from destructive writes.'
          : readOnlyLocked
          ? '읽기 전용 안전 잠금이 켜져 있습니다. 1단계 백업 후 해제하세요.'
          : '시스템·보호 정책으로 인해 쓰기 작업이 차단되어 있습니다.'
        : phraseOk
        ? en
          ? `Confirmation phrase (${REPAIR_CONFIRMATION_PHRASE}) verified.`
          : `확인 문구(${REPAIR_CONFIRMATION_PHRASE}) 입력이 완료되었습니다.`
        : en
        ? `Type ${REPAIR_CONFIRMATION_PHRASE} below to arm the destructive write pipeline.`
        : `실행 전 아래 입력란에 ${REPAIR_CONFIRMATION_PHRASE}를 입력해 주세요.`,
      status: !safetyAllowed ? 'blocked' : unlockStepDone ? 'done' : 'pending'
    }
  ];

  return {
    isDestructive,
    readyToExecute: !isDestructive || (backupStepDone && unlockStepDone),
    mediaCaveat: media.message,
    steps
  };
}
