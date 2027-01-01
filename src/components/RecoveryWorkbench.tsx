/**
 * @file RecoveryWorkbench.tsx
 * @brief Recovery Workbench featuring structured JSON scenario guide data,
 *        visual Stepper UI, and an 'Auto Wizard Execution' button for Step 1.
 * @license Apache-2.0
 */

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  AppLocale,
  DiskDrive,
  ErrorLogItem,
  RecoveryToolTab,
  RecoveryUiMode,
  SavedScanRecord,
  SectorBlock
} from '../types';
import { t } from '../utils/i18n';
import {
  loadRecoveryUiMode,
  RecoveryWizardLaunchOptions,
  saveRecoveryUiMode
} from '../utils/recoveryUiMode';
import {
  ArrowRight,
  Binary,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileSearch,
  FileText,
  FolderOpen,
  HardDrive,
  HelpCircle,
  KeyRound,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  Wrench,
  X
} from 'lucide-react';
import { SectorHexPartitionModal } from './SectorHexPartitionModal';
import { BitCarvingRecoveryModal } from './BitCarvingRecoveryModal';
import { LbaFileTracerModal } from './LbaFileTracerModal';
import { LbaImageClonerModal } from './LbaImageClonerModal';
import { BadSectorRepairPanel } from './BadSectorRepairPanel';
import { collectUnreadableRangesFromSources } from '../utils/badSectorRepairEngine';
import {
  getDriveIndexFromId,
  isTauriDesktopRuntime,
  queryTauriRawSectorBytes,
  queryTauriRawSectorRange
} from '../utils/nativeDriveEngine';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import { runForensicsPartitionInspection } from '../utils/forensicsDllBridge';
import { runRecoveryCarveInspection, runRecoveryDdrescuePlan } from '../utils/recoveryDllBridge';
import { traceAffectedFilesForLba } from '../utils/lbaFileTracer';
import {
  checkRecoveryDestSafetyNative,
  pickRecoveryOutputDirNative
} from '../utils/deepRecoverDllBridge';
import {
  deduplicateDrives,
  evaluateRecoveryOverwriteRisk,
  evaluateWinpePathSafety,
  extractProtectedPartitionsForDrive,
  isOverwriteSafe,
  registerOverwriteGuardContext,
  suggestSafeRecoveryOutputDir
} from '../utils/recoveryOverwriteGuard';

export interface RecoveryWorkbenchProps {
  activeTool: RecoveryToolTab;
  onSelectTool: (tool: RecoveryToolTab) => void;
  uiMode?: RecoveryUiMode;
  onChangeUiMode?: (mode: RecoveryUiMode) => void;
  readOnlyLocked?: boolean;
  onToggleReadOnlyLock?: () => void;
  onOpenHardwareMaintenanceTool?: (tool: 'sanitize' | 'integrity') => void;
  activeDrive?: DiskDrive;
  drives?: DiskDrive[];
  scanningDriveIds?: string[];
  blocks: SectorBlock[];
  errorLogs: ErrorLogItem[];
  scanRecords: SavedScanRecord[];
  locale: AppLocale;
  hexInspectorTargetLba: number;
  bitCarvingTargetLba: number;
  fileTracerTargetLba: number;
  lbaClonerRange: { startLba: number; endLba: number } | null;
  repairTargetRange?: { startLba: number; endLba: number } | null;
  onRepairSectors: (
    driveId: string,
    repairedBlockIds: number[],
    latencyByBlockId?: Record<number, number>
  ) => void;
  onOpenHexInspector: (lba: number) => void;
  onOpenLbaCloner: (range: { startLba: number; endLba: number }) => void;
  onRescanDrives: () => Promise<void>;
  isRescanning?: boolean;
  onOpenRecoveryWizard?: (options?: RecoveryWizardLaunchOptions) => void;
  onMountOpfsDiagnosticDrive?: () => Promise<void> | void;
  onMountLocalImage?: () => void;
  onOpenReportPreview?: () => void;
}

export interface RecoveryStepItem {
  step: number;
  titleKo: string;
  titleEn: string;
  descriptionKo: string;
  descriptionEn: string;
  actionHintKo: string;
  actionHintEn: string;
}

export interface RecoveryScenarioGuide {
  scenarioId: RecoveryToolTab;
  nameKo: string;
  nameEn: string;
  steps: RecoveryStepItem[];
}

/**
 * Structured JSON Guide Dataset for Recovery Scenarios in RecoveryWorkbench
 */
const RECOVERY_SCENARIO_GUIDES_JSON: Record<RecoveryToolTab, RecoveryScenarioGuide> = {
  hex: {
    scenarioId: 'hex',
    nameKo: '파티션 및 Hex 분석 복구',
    nameEn: 'Partition & Hex Analysis Recovery',
    steps: [
      {
        step: 1,
        titleKo: '파티션 테이블 탐색',
        titleEn: 'Scan Partition Table',
        descriptionKo: 'LBA 0 영역의 MBR 또는 GPT 헤더를 판독하여 디스크 파티션 구조를 파악합니다.',
        descriptionEn: 'Inspect MBR or GPT headers at LBA 0 to identify partition layout.',
        actionHintKo: '드라이브를 연결하고 Hex & GPT 탭을 선택하세요.',
        actionHintEn: 'Connect drive and select Hex & GPT tab.'
      },
      {
        step: 2,
        titleKo: '볼륨 부트 레코드(VBR) 검증',
        titleEn: 'Verify VBR Boot Sector',
        descriptionKo: 'NTFS, exFAT 또는 FAT32 파일 시스템의 부트 시그니처(0x55AA)를 검증합니다.',
        descriptionEn: 'Verify boot signature (0x55AA) for NTFS, exFAT, or FAT32 file systems.',
        actionHintKo: '부트 섹터 시그니처 유효성을 확인합니다.',
        actionHintEn: 'Confirm boot sector signature validity.'
      },
      {
        step: 3,
        titleKo: 'LBA 오프셋 수동 검사',
        titleEn: 'Inspect Sector Offset',
        descriptionKo: '손상된 디렉토리 엔트리나 부트 코어 영역으로 이동하여 헥스 바이트를 분석합니다.',
        descriptionEn: 'Navigate to damaged directory entries or boot code to analyze hex bytes.',
        actionHintKo: '원하시는 LBA 번호를 입력하여 바이트를 검사하세요.',
        actionHintEn: 'Input target LBA number to inspect raw bytes.'
      },
      {
        step: 4,
        titleKo: '파티션 테이블 복원',
        titleEn: 'Restore Partition Entry',
        descriptionKo: '실종된 파티션 경계 및 시작 LBA를 재지정하여 운영체제가 볼륨을 인식하도록 복구합니다.',
        descriptionEn: 'Reassign lost partition boundaries so the OS recognizes the volume.',
        actionHintKo: '복원된 파티션 설정을 적용합니다.',
        actionHintEn: 'Apply restored partition configuration.'
      }
    ]
  },
  carving: {
    scenarioId: 'carving',
    nameKo: '파일 비트 카빙 복구',
    nameEn: 'File Bit Carving Recovery',
    steps: [
      {
        step: 1,
        titleKo: '대상 드라이브 및 이미지 로드',
        titleEn: 'Load Target Drive',
        descriptionKo: '삭제되거나 손상된 파일이 위치했던 물리 디스크 또는 볼륨 버퍼를 불러옵니다.',
        descriptionEn: 'Load the physical disk or volume buffer containing deleted/damaged files.',
        actionHintKo: '비트 카빙 탭을 선택하고 드라이브를 지정하세요.',
        actionHintEn: 'Select Bit Carving tab and choose target drive.'
      },
      {
        step: 2,
        titleKo: '16종 이상 파일 시그니처 선택',
        titleEn: 'Select File Signatures',
        descriptionKo: '복구할 파일 포맷(JPEG, PNG, PDF, ZIP, MP4 등)의 헤더/푸터 규칙을 선택합니다.',
        descriptionEn: 'Select header/footer rules for file formats (JPEG, PNG, PDF, ZIP, MP4, etc.).',
        actionHintKo: '필요한 파일 확장자를 체크하세요.',
        actionHintEn: 'Check required file extensions.'
      },
      {
        step: 3,
        titleKo: '헤더 비트 반전 허용 매칭 & 엔트로피',
        titleEn: 'Header Bit-Flip Tolerance & Entropy',
        descriptionKo: '매직 헤더에서 최대 2비트까지 반전된 패턴을 관대하게 식별하고 Shannon Entropy (H)를 분석합니다. (실제 ECC 데이터 복원 아님)',
        descriptionEn: 'Matches magic headers with up to 2 flipped bits and analyzes Shannon Entropy (H). Not true ECC payload correction.',
        actionHintKo: '카빙 분석 버튼을 클릭하여 결과를 확인하세요.',
        actionHintEn: 'Click carving analysis to review results.'
      },
      {
        step: 4,
        titleKo: '파일 추출 및 저장 완료',
        titleEn: 'Extract & Save Files',
        descriptionKo: '정상 복원된 페이로드 데이터를 안전한 외부 경로에 추출합니다.',
        descriptionEn: 'Extract successfully restored payload data to a safe external path.',
        actionHintKo: '복구된 파일을 안전한 디렉토리에 저장하세요.',
        actionHintEn: 'Save recovered files to a safe directory.'
      }
    ]
  },
  tracer: {
    scenarioId: 'tracer',
    nameKo: '손상 LBA 파일 역추적',
    nameEn: 'Damaged LBA File Tracer',
    steps: [
      {
        step: 1,
        titleKo: '배드섹터 / 손상 LBA 지정',
        titleEn: 'Specify Bad LBA',
        descriptionKo: '표면 검사 결과에서 확인된 읽기 지연 또는 배드섹터 LBA 번호를 입력합니다.',
        descriptionEn: 'Input slow or unreadable bad sector LBA number from surface scans.',
        actionHintKo: '파일 추적 탭에서 손상된 LBA를 입력하세요.',
        actionHintEn: 'Enter damaged LBA in File Tracer tab.'
      },
      {
        step: 2,
        titleKo: '$MFT 및 클러스터(LCN) 매핑',
        titleEn: 'Map MFT & Clusters',
        descriptionKo: 'NTFS 파일 시스템의 `$MFT` 레코드와 비거주 데이터 Runlist를 추적합니다.',
        descriptionEn: 'Trace NTFS `$MFT` records and non-resident data runlists.',
        actionHintKo: 'MFT 레코드 스캔을 실행합니다.',
        actionHintEn: 'Run MFT record scan.'
      },
      {
        step: 3,
        titleKo: '영향받는 파일 식별',
        titleEn: 'Identify Affected Files',
        descriptionKo: '해당 배드섹터 LBA를 포함하고 있는 파일명, 전체 경로 및 시스템 메타파일을 확인합니다.',
        descriptionEn: 'Locate filenames, full paths, and system meta-files impacted by the bad LBA.',
        actionHintKo: '결과 테이블에서 영향받은 파일을 확인하세요.',
        actionHintEn: 'Review affected files in the result table.'
      },
      {
        step: 4,
        titleKo: '안전 클로닝 연계 복구',
        titleEn: 'Link Safe Cloning',
        descriptionKo: '발견된 영향 구역을 ddrescue 클로너로 넘겨 안전하게 백업 및 복구합니다.',
        descriptionEn: 'Transfer affected extents to ddrescue cloner for safe backup.',
        actionHintKo: 'ddrescue 클로너로 이동하여 복구를 진행하세요.',
        actionHintEn: 'Proceed to ddrescue cloner for extraction.'
      }
    ]
  },
  cloner: {
    scenarioId: 'cloner',
    nameKo: 'ddrescue 멀티패스 클로닝',
    nameEn: 'ddrescue Multi-Pass Cloner',
    steps: [
      {
        step: 1,
        titleKo: '소스 드라이브 및 LBA 범위 설정',
        titleEn: 'Set Source & LBA Range',
        descriptionKo: '배드섹터가 발생한 원본 드라이브와 복제할 전체 LBA 범위를 지정합니다.',
        descriptionEn: 'Specify failing source drive and total LBA range to clone.',
        actionHintKo: 'ddrescue 클로닝 탭에서 범위를 설정하세요.',
        actionHintEn: 'Configure range in ddrescue cloning tab.'
      },
      {
        step: 2,
        titleKo: '타깃 이미지 및 맵 경로 지정',
        titleEn: 'Set Target Image & Map Path',
        descriptionKo: '결과물이 저장될 백업 이미지(.img/.dd)와 도메인 맵 파일 경로를 입력합니다.',
        descriptionEn: 'Input backup image (.img/.dd) and domain map file paths.',
        actionHintKo: '저장 경로를 확인하고 백업 파일을 지정하세요.',
        actionHintEn: 'Confirm save path and specify backup file.'
      },
      {
        step: 3,
        titleKo: '멀티패스 (Copying ➔ Trimming)',
        titleEn: 'Run Multi-Pass (Copying/Trim)',
        descriptionKo: '정상 영역을 빠르게 복사한 뒤(Copying) 배드섹터 경계면을 정밀 트리밍(Trimming)합니다.',
        descriptionEn: 'Fast copy normal sectors first, then precisely trim bad sector boundaries.',
        actionHintKo: '클론 작업을 시작하고 진행률을 모니터링하세요.',
        actionHintEn: 'Start clone job and monitor progress.'
      },
      {
        step: 4,
        titleKo: '도메인 맵(.map) 최종 검증',
        titleEn: 'Verify Domain Map Report',
        descriptionKo: '성공적으로 복제된 섹터 통계와 `.map` 도메인 상태 리포트를 확인합니다.',
        descriptionEn: 'Review successfully cloned sector stats and `.map` domain report.',
        actionHintKo: '복제 완료 리포트를 확인하고 이미지를 활용하세요.',
        actionHintEn: 'Check completion report and utilize the image.'
      }
    ]
  },
  repair: {
    scenarioId: 'repair',
    nameKo: '배드섹터 수복 · 섹터 제로필',
    nameEn: 'Bad Sector Repair & Zero-Fill',
    steps: [
      {
        step: 1,
        titleKo: '중요 데이터 선행 클로닝',
        titleEn: 'Clone Critical Data First',
        descriptionKo: '제로필 쓰기는 해당 LBA 데이터를 영구 삭제합니다. 중요 파일은 먼저 ddrescue 클로너로 백업하세요.',
        descriptionEn: 'Zero-filling permanently erases targeted LBA bytes. Clone important data first with ddrescue.',
        actionHintKo: '대기열 행의 클론 아이콘으로 백업하거나 읽기 검증만 모드를 선택하세요.',
        actionHintEn: 'Use the clone action on any row or run Verify Only mode first.'
      },
      {
        step: 2,
        titleKo: '읽기 불가 LBA 구간 대기열 구성',
        titleEn: 'Queue Unreadable LBA Ranges',
        descriptionKo: '표면 검사·오류 로그에서 감지된 배드섹터를 자동 불러오거나 수동으로 시작/종료 LBA를 추가합니다.',
        descriptionEn: 'Auto-import bad ranges from scans/logs or manually enter Start/End LBA intervals.',
        actionHintKo: '자동 마법사 실행 또는 진단 불러오기 버튼을 클릭하세요.',
        actionHintEn: 'Click Auto Wizard Execution or Auto-Import.'
      },
      {
        step: 3,
        titleKo: '패턴 제로필 및 재할당 요청',
        titleEn: 'Run Zero-Fill & Remap Request',
        descriptionKo: '읽기 전용 잠금을 해제하고 0x00, 0xFF 또는 2패스(0xFF→0x00) 덮어쓰기로 CMR HDD 펌웨어 재할당을 요청합니다. (SMR/SSD/NVMe/USB 브릿지에서는 물리 재할당 미보장)',
        descriptionEn: 'Unlock Read-Only mode and write 0x00, 0xFF, or 2-pass patterns to request CMR HDD firmware remapping. (Not guaranteed on SMR/SSD/NVMe/USB bridges.)',
        actionHintKo: '확인 문구 ZERO-FILL 입력 후 수복을 실행하세요.',
        actionHintEn: 'Type ZERO-FILL confirmation and run repair.'
      },
      {
        step: 4,
        titleKo: '재판독 검증 및 감사 리포트 저장',
        titleEn: 'Verify Read-Back & Export Log',
        descriptionKo: '수복 완료 섹터의 재판독 검증 결과를 확인하고 CSV/JSON 감사 리포트를 보관합니다.',
        descriptionEn: 'Confirm post-write read-back results and export the CSV/JSON audit report.',
        actionHintKo: '실패가 남으면 물리 매체 손상이므로 드라이브를 교체하세요.',
        actionHintEn: 'Replace the drive if sectors remain unreadable after zero-fill.'
      }
    ]
  }
};

export const RecoveryWorkbench: React.FC<RecoveryWorkbenchProps> = ({
  activeTool,
  onSelectTool,
  uiMode,
  onChangeUiMode,
  readOnlyLocked = true,
  onToggleReadOnlyLock,
  onOpenHardwareMaintenanceTool,
  activeDrive,
  drives = [],
  scanningDriveIds = [],
  blocks,
  errorLogs,
  scanRecords,
  locale,
  hexInspectorTargetLba,
  bitCarvingTargetLba,
  fileTracerTargetLba,
  lbaClonerRange,
  repairTargetRange = null,
  onRepairSectors,
  onOpenHexInspector,
  onOpenLbaCloner,
  onRescanDrives,
  isRescanning = false,
  onOpenRecoveryWizard,
  onMountOpfsDiagnosticDrive,
  onMountLocalImage,
  onOpenReportPreview
}) => {
  const en = locale === 'en';
  const [internalUiMode, setInternalUiMode] = useState<RecoveryUiMode>(() => loadRecoveryUiMode());
  const currentUiMode: RecoveryUiMode = uiMode ?? internalUiMode;
  const handleModeSwitch = useCallback(
    (nextMode: RecoveryUiMode) => {
      setInternalUiMode(nextMode);
      saveRecoveryUiMode(nextMode);
      onChangeUiMode?.(nextMode);
    },
    [onChangeUiMode]
  );

  const [currentStep, setCurrentStep] = useState<number>(1);
  const [isGuideExpanded, setIsGuideExpanded] = useState<boolean>(true);
  const [isAutoRunning, setIsAutoRunning] = useState<boolean>(false);
  const [autoRunMessage, setAutoRunMessage] = useState<string | null>(null);
  const [autoRunStatus, setAutoRunStatus] = useState<'info' | 'success' | 'warning'>('info');

  const scanningDriveIdSet = useMemo(() => new Set(scanningDriveIds), [scanningDriveIds]);
  const scanningDrives = useMemo(
    () => drives.filter(d => scanningDriveIdSet.has(d.id)),
    [drives, scanningDriveIdSet]
  );
  const protectedDrives = useMemo(
    () => deduplicateDrives([activeDrive, ...scanningDrives]),
    [activeDrive, scanningDrives]
  );
  const protectedPartitionLabels = useMemo(() => {
    const labels: string[] = [];
    for (const d of protectedDrives) {
      const summary = extractProtectedPartitionsForDrive(d);
      const isScan = scanningDriveIdSet.has(d.id);
      const partText = summary.displayLabels.length > 0 ? summary.displayLabels.join(', ') : summary.driveModel;
      labels.push(isScan ? `${partText} (${en ? 'Scanning' : '스캔 중'})` : partText);
    }
    return labels;
  }, [protectedDrives, scanningDriveIdSet, en]);

  const [destHasManualEdit, setDestHasManualEdit] = useState<boolean>(false);
  const [recoveryDestPath, setRecoveryDestPath] = useState<string>(() =>
    suggestSafeRecoveryOutputDir([activeDrive, ...scanningDrives], drives)
  );
  const [nativeSafetyOverride, setNativeSafetyOverride] = useState<{
    safe: boolean;
    reason: string;
    isRamDisk?: boolean;
    ramDiskWarning?: string | null;
    recommendedOutputRoot?: string | null;
  } | null>(null);
  const [overwriteWarningModal, setOverwriteWarningModal] = useState<{
    isOpen: boolean;
    driveId: string;
    driveModel: string;
    targetPath: string;
    actionLabel: string;
    reason: string;
  } | null>(null);
  const nativeCheckSeqRef = useRef<number>(0);

  useEffect(() => {
    registerOverwriteGuardContext([...drives, activeDrive], scanningDriveIds);
  }, [drives, activeDrive, scanningDriveIds]);

  useEffect(() => {
    if (!destHasManualEdit) {
      setRecoveryDestPath(suggestSafeRecoveryOutputDir(protectedDrives, drives));
    }
  }, [destHasManualEdit, protectedDrives, drives]);

  useEffect(() => {
    const trimmed = recoveryDestPath.trim();
    if (!isTauriDesktopRuntime() || !trimmed || protectedDrives.length === 0) {
      setNativeSafetyOverride(null);
      return;
    }

    const reqSeq = ++nativeCheckSeqRef.current;
    const timer = setTimeout(() => {
      void (async () => {
        let ramNotice: {
          isRamDisk?: boolean;
          ramDiskWarning?: string | null;
          recommendedOutputRoot?: string | null;
          reason: string;
        } | null = null;

        for (const drv of protectedDrives) {
          const sourceHint =
            drv.hardwareSpecs?.devicePhysicalPath || drv.mountPoint || drv.id || '';
          if (!sourceHint) continue;
          const nativeRes = await checkRecoveryDestSafetyNative(sourceHint, trimmed);
          if (nativeCheckSeqRef.current !== reqSeq) return;
          if (nativeRes && !nativeRes.safe) {
            setNativeSafetyOverride({
              safe: false,
              reason: nativeRes.reason,
              isRamDisk: nativeRes.isRamDisk,
              ramDiskWarning: nativeRes.ramDiskWarning,
              recommendedOutputRoot: nativeRes.recommendedOutputRoot
            });
            return;
          }
          if (nativeRes?.isRamDisk && !ramNotice) {
            ramNotice = {
              isRamDisk: true,
              ramDiskWarning: nativeRes.ramDiskWarning ?? null,
              recommendedOutputRoot: nativeRes.recommendedOutputRoot ?? null,
              reason: nativeRes.reason
            };
          }
        }
        if (nativeCheckSeqRef.current === reqSeq) {
          setNativeSafetyOverride(
            ramNotice ? { safe: true, ...ramNotice } : null
          );
        }
      })();
    }, 120);

    return () => {
      clearTimeout(timer);
    };
  }, [recoveryDestPath, protectedDrives]);

  const overwriteGuard = useMemo(() => {
    const clientRes = evaluateRecoveryOverwriteRisk({
      protectedDrives,
      destPath: recoveryDestPath,
      scanningDriveIds,
      locale
    });
    if (clientRes.blocked) return clientRes;
    if (nativeSafetyOverride && !nativeSafetyOverride.safe) {
      return {
        ...clientRes,
        blocked: true,
        safe: false,
        isSameDrive: true,
        isSamePartition: true,
        reason: nativeSafetyOverride.reason
      };
    }
    return clientRes;
  }, [protectedDrives, recoveryDestPath, scanningDriveIds, locale, nativeSafetyOverride]);

  const winpeRamCaution = useMemo(() => {
    const clientWinpe = evaluateWinpePathSafety(recoveryDestPath, { locale });
    if (nativeSafetyOverride?.isRamDisk) {
      return {
        isRamDisk: true,
        warning:
          nativeSafetyOverride.ramDiskWarning ||
          clientWinpe.reason ||
          (en
            ? 'Destination is on the volatile WinPE RAM disk (X:). Files will be lost on reboot.'
            : '대상 경로가 휘발성 WinPE RAM 디스크(X:)입니다. 재부팅 시 파일이 소멸되므로 외장 USB 저장을 권장합니다.'),
        recommendedRoot:
          nativeSafetyOverride.recommendedOutputRoot || clientWinpe.recommendedOutputRoot
      };
    }
    if (clientWinpe.isRamDisk && clientWinpe.reason) {
      return {
        isRamDisk: true,
        warning: clientWinpe.reason,
        recommendedRoot: clientWinpe.recommendedOutputRoot
      };
    }
    return { isRamDisk: false, warning: null as string | null, recommendedRoot: null as string | null };
  }, [recoveryDestPath, locale, en, nativeSafetyOverride]);

  const handleBrowseRecoveryDest = async () => {
    if (isTauriDesktopRuntime()) {
      const picked = await pickRecoveryOutputDirNative();
      if (picked) {
        setDestHasManualEdit(true);
        setRecoveryDestPath(picked);
      }
      return;
    }

    const pickerWin = window as unknown as {
      showDirectoryPicker?: () => Promise<{ name?: string }>;
    };
    if (typeof pickerWin.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await pickerWin.showDirectoryPicker();
        if (dirHandle?.name) {
          setDestHasManualEdit(true);
          setRecoveryDestPath(dirHandle.name);
        }
      } catch {
        // User cancelled directory picker
      }
    }
  };

  const verifyRecoveryActionSafety = useCallback(
    (actionLabel: string, overrideTargetPath?: string): boolean => {
      const effectivePath = (overrideTargetPath ?? recoveryDestPath).trim();
      const targetDriveId = scanningDrives[0]?.id || activeDrive?.id || '';

      const safe = isOverwriteSafe(targetDriveId, effectivePath, {
        drives: protectedDrives,
        scanningDriveIds
      });

      const usingDefaultWorkbenchPath = overrideTargetPath === undefined;
      const blocked = !safe || (usingDefaultWorkbenchPath && overwriteGuard.blocked);
      if (!blocked) {
        return true;
      }

      const detailed = evaluateRecoveryOverwriteRisk({
        protectedDrives,
        destPath: effectivePath,
        scanningDriveIds,
        locale
      });
      const resolvedReason =
        usingDefaultWorkbenchPath && overwriteGuard.blocked
          ? overwriteGuard.reason
          : detailed.reason;

      setOverwriteWarningModal({
        isOpen: true,
        driveId: detailed.matchedDriveId || targetDriveId,
        driveModel:
          detailed.matchedDriveModel ||
          scanningDrives[0]?.model ||
          activeDrive?.model ||
          targetDriveId,
        targetPath: effectivePath || (en ? '(Not specified)' : '(경로 미지정)'),
        actionLabel,
        reason: resolvedReason
      });
      return false;
    },
    [
      recoveryDestPath,
      scanningDrives,
      activeDrive,
      protectedDrives,
      scanningDriveIds,
      overwriteGuard,
      locale,
      en
    ]
  );

  // Retrieve structured JSON scenario guide data for activeTool
  const scenarioGuide = useMemo(() => {
    return RECOVERY_SCENARIO_GUIDES_JSON[activeTool] || RECOVERY_SCENARIO_GUIDES_JSON.hex;
  }, [activeTool]);

  const activeStepItem = scenarioGuide.steps.find(s => s.step === currentStep) || scenarioGuide.steps[0];

  const handleAutoWizardRun = async () => {
    const requiresSaveDestinationGuard =
      activeTool === 'carving' ||
      activeTool === 'cloner' ||
      activeTool === 'tracer' ||
      activeTool === 'hex';
    if (
      requiresSaveDestinationGuard &&
      !verifyRecoveryActionSafety(en ? 'Auto Wizard Execution' : '자동 마법사 파일 복구 실행')
    ) {
      setAutoRunStatus('warning');
      setAutoRunMessage(
        en
          ? `Blocked by Same-Drive Overwrite Protection Guard: ${overwriteGuard.reason}`
          : `동일 드라이브 덮어쓰기 보호 장치가 복구 작업 시작을 차단했습니다: ${overwriteGuard.reason}`
      );
      return;
    }

    setIsAutoRunning(true);
    setCurrentStep(1);
    setAutoRunStatus('info');
    setAutoRunMessage(en ? 'Executing Step 1 real diagnostics...' : '1단계 실제 진단 및 데이터 수집 실행 중...');

    try {
      const tauriReady = isTauriDesktopRuntime();

      if (!activeDrive) {
        setAutoRunStatus('warning');
        setAutoRunMessage(
          en
            ? 'No physical drive attached. Connect via Tauri Desktop or open the Expert Recovery Wizard to analyze a local .img/.dd file.'
            : '연결된 물리 드라이브가 없습니다. Tauri 데스크톱을 연결하거나 "전문가 복구 마법사"에서 로컬 이미지(.img/.dd) 파일을 선택하세요.'
        );
        return;
      }

      const browserImgReady = isBrowserMountedDrive(activeDrive);
      const mediaReady = tauriReady || browserImgReady;

      if (activeTool === 'hex') {
        if (!mediaReady) {
          setAutoRunStatus('warning');
          setAutoRunMessage(
            en
              ? 'Raw sector inspection requires Tauri Desktop IPC or a mounted disk image (.img/.dd).'
              : '원시 섹터(LBA 0~33) 판독에는 Tauri 데스크톱 IPC 또는 마운트된 디스크 이미지(.img/.dd)가 필요합니다.'
          );
          return;
        }
        const res = await queryTauriRawSectorRange(activeDrive, 0, 34);
        if (!res.supported || res.bytes.length < 512) {
          setAutoRunStatus('warning');
          setAutoRunMessage(res.reason || (en ? 'Failed to read LBA 0..33 partition table.' : 'LBA 0~33 파티션 테이블을 읽지 못했습니다.'));
          return;
        }
        const pt = await runForensicsPartitionInspection(res.bytes, res.sectorSize || 512);
        onOpenHexInspector(0);
        setAutoRunStatus('success');
        setAutoRunMessage(
          en
            ? `Step 1 complete: Detected ${pt.parsed.scheme} scheme (${pt.parsed.entries.length} partitions, MBR 0x55AA=${pt.parsed.mbrSignatureValid ? 'OK' : 'Invalid'}).`
            : `1단계 완료: ${pt.parsed.scheme} 구조 감지 (파티션 ${pt.parsed.entries.length}개, MBR 0x55AA=${pt.parsed.mbrSignatureValid ? '유효' : '무효'}). 2단계로 이동합니다.`
        );
        setCurrentStep(2);
        return;
      }

      if (activeTool === 'carving') {
        const driveIdx = getDriveIndexFromId(activeDrive);
        const firstBad = blocks.find(b => b.status === 'bad')?.lba ?? bitCarvingTargetLba;
        if (!mediaReady || (!browserImgReady && driveIdx === null)) {
          setAutoRunStatus('warning');
          setAutoRunMessage(
            en
              ? 'Raw LBA carving requires Tauri Desktop IPC or a mounted disk image (.img/.bin).'
              : 'Raw LBA 카빙에는 Tauri 데스크톱 IPC 또는 마운트된 디스크 이미지(.img/.bin)가 필요합니다.'
          );
          return;
        }
        const rawRes = await queryTauriRawSectorBytes(activeDrive, firstBad, 8);
        if (!rawRes.supported || rawRes.bytes.length === 0) {
          setAutoRunStatus('warning');
          setAutoRunMessage(rawRes.reason || (en ? `Could not read raw bytes at LBA #${firstBad}.` : `LBA #${firstBad} 원시 바이트 판독에 실패했습니다.`));
          return;
        }
        const carve = await runRecoveryCarveInspection(rawRes.bytes);
        if (!carve) {
          setAutoRunStatus('warning');
          setAutoRunMessage(
            en
              ? `No recognizable carving signature returned for LBA #${firstBad}.`
              : `LBA #${firstBad}에서 유효한 카빙 시그니처 분석 결과를 얻지 못했습니다.`
          );
          return;
        }
        setAutoRunStatus('success');
        setAutoRunMessage(
          en
            ? `Step 1 complete at LBA #${firstBad}: ${carve.signatureName} (confidence ${carve.confidenceScore}%, CRC32 0x${carve.crc32.toString(16).toUpperCase()}).`
            : `1단계 완료 (LBA #${firstBad}): ${carve.signatureName} 식별 (신뢰도 ${carve.confidenceScore}%, CRC32 0x${carve.crc32.toString(16).toUpperCase()}). 2단계로 이동합니다.`
        );
        setCurrentStep(2);
        return;
      }

      if (activeTool === 'tracer') {
        const targetLba =
          fileTracerTargetLba > 0
            ? fileTracerTargetLba
            : blocks.find(b => b.status === 'bad')?.lba ?? errorLogs[0]?.lba ?? 2048;
        const traceRes = await traceAffectedFilesForLba(activeDrive, targetLba);
        if (!traceRes.supported) {
          setAutoRunStatus('warning');
          setAutoRunMessage(traceRes.diagnosticNote);
          return;
        }
        setAutoRunStatus('success');
        setAutoRunMessage(
          en
            ? `Step 1 complete (LBA #${targetLba}): ${traceRes.filesystem} · ${traceRes.affectedFiles.length} affected file(s) across ${traceRes.mftRecordsScanned} records.`
            : `1단계 완료 (LBA #${targetLba}): ${traceRes.filesystem} · ${traceRes.mftRecordsScanned}개 레코드 분석, 영향 파일 ${traceRes.affectedFiles.length}건 식별. 2단계로 이동합니다.`
        );
        setCurrentStep(2);
        return;
      }

      if (activeTool === 'cloner') {
        const sLba = lbaClonerRange ? lbaClonerRange.startLba : 0;
        const maxLba = Math.max(sLba, (activeDrive.totalSectors || 2048) - 1);
        const eLba = lbaClonerRange ? lbaClonerRange.endLba : Math.min(maxLba, sLba + 16383);
        const plan = await runRecoveryDdrescuePlan(
          [{ startLba: sLba, sectorCount: Math.max(1, eLba - sLba + 1), status: 'non_tried', attempts: 0 }],
          128
        );
        onOpenLbaCloner({ startLba: sLba, endLba: eLba });
        setAutoRunStatus('success');
        setAutoRunMessage(
          en
            ? `Step 1 complete: Range LBA ${sLba.toLocaleString()}~${eLba.toLocaleString()} initialized (${plan.intervals.length} domain interval).`
            : `1단계 완료: LBA ${sLba.toLocaleString()}~${eLba.toLocaleString()} 복제 범위 및 ddrescue 플랜(${plan.intervals.length}개 구간) 설정됨. 2단계로 이동합니다.`
        );
        setCurrentStep(2);
        return;
      }

      if (activeTool === 'repair') {
        const detected = collectUnreadableRangesFromSources({
          drive: activeDrive,
          blocks,
          errorLogs,
          scanRecords,
          includeCritical: false
        });
        if (detected.length === 0) {
          setAutoRunStatus('info');
          setAutoRunMessage(
            en
              ? 'Step 1 complete: No unreadable bad LBA ranges detected yet. Run a surface scan or add a manual LBA range below.'
              : '1단계 완료: 현재 감지된 읽기 불가 배드섹터 구간이 없습니다. 표면 검사를 실행하거나 아래에서 LBA 범위를 직접 입력하세요.'
          );
          setCurrentStep(2);
          return;
        }
        const totalBadSectors = detected.reduce((acc, r) => acc + r.sectorCount, 0);
        setAutoRunStatus('success');
        setAutoRunMessage(
          en
            ? `Step 1 complete: Found ${detected.length} unreadable LBA range(s) (${totalBadSectors.toLocaleString()} sectors). Review and clone critical files before zero-filling.`
            : `1단계 완료: 읽기 불가 LBA 구간 ${detected.length}개(${totalBadSectors.toLocaleString()} 섹터)가 확인되었습니다. 제로필 전 중요 파일을 먼저 백업하세요.`
        );
        setCurrentStep(2);
      }
    } catch (err: any) {
      setAutoRunStatus('warning');
      setAutoRunMessage(err?.message || String(err) || 'Auto wizard execution failed.');
    } finally {
      setIsAutoRunning(false);
    }
  };

  const badRangeBadgeCount = useMemo(() => {
    const count = blocks.filter(b => b.status === 'bad').length;
    return count > 0 ? String(count) : undefined;
  }, [blocks]);

  const expertCoreTools: {
    id: RecoveryToolTab;
    label: string;
    icon: React.ReactNode;
    badge?: string;
  }[] = [
    {
      id: 'hex',
      label: en ? 'Hex & GPT' : 'Hex & GPT',
      icon: <Binary className="w-3.5 h-3.5 shrink-0" />
    },
    {
      id: 'cloner',
      label: en ? 'ddrescue Clone' : 'ddrescue 클로닝',
      icon: <HardDrive className="w-3.5 h-3.5 shrink-0" />
    },
    {
      id: 'carving',
      label: en ? 'Bit Carving' : '비트 카빙',
      icon: <Sparkles className="w-3.5 h-3.5 shrink-0" />
    },
    {
      id: 'tracer',
      label: en ? 'File Tracer' : '파일 추적',
      icon: <FileSearch className="w-3.5 h-3.5 shrink-0" />
    },
    {
      id: 'repair',
      label: en ? 'Write Remap (HDD)' : '쓰기 리맵 (HDD)',
      icon: <Wrench className="w-3.5 h-3.5 shrink-0" />,
      badge: badRangeBadgeCount
    }
  ];

  const everydayCards: Array<{
    scenario: 'deleted_files' | 'formatted_drive' | 'lost_partition';
    title: string;
    meta: string;
    desc: string;
    cta: string;
    icon: React.ComponentType<{ className?: string }>;
    iconTone: string;
  }> = [
    {
      scenario: 'deleted_files',
      title: en ? 'Deleted File Recovery' : '삭제된 파일 되살리기',
      meta: en ? 'Recycle Bin · NTFS $MFT · FAT32 · ext4' : '휴지통 · $MFT · FAT32 · ext4',
      desc: en
        ? 'Find deleted photos, documents, and folders with original filenames and directory structure.'
        : '실수로 지웠거나 휴지통을 비운 파일의 원래 이름과 폴더 구조를 찾아 안전하게 복원합니다.',
      cta: en ? 'Recover Deleted Files' : '삭제 파일 복구 시작',
      icon: Trash2,
      iconTone: 'text-blue-600 dark:text-blue-400'
    },
    {
      scenario: 'formatted_drive',
      title: en ? 'Formatted Drive Recovery' : '포맷 · 초기화된 드라이브 복구',
      meta: en ? 'Signature Scan · Photo · Video · Office' : '시그니처 스캔 · 사진 · 문서 · 영상',
      desc: en
        ? 'Scan raw sectors of quick-formatted drives or USB sticks to rescue files by file header signatures.'
        : '빠른 포맷 등으로 목록이 사라진 디스크·USB에서 파일 시그니처를 분석해 데이터를 찾아냅니다.',
      cta: en ? 'Scan Formatted Drive' : '포맷 복구 시작',
      icon: HardDrive,
      iconTone: 'text-sky-600 dark:text-sky-400'
    },
    {
      scenario: 'lost_partition',
      title: en ? 'Lost Partition & RAW Repair' : '사라진 드라이브 · 파티션 복구',
      meta: en ? 'MBR · GPT · Backup Header · RAW Fix' : 'MBR / GPT · Backup GPT · RAW 오류',
      desc: en
        ? 'Locate hidden or RAW partitions, verify VBR/GPT headers, browse files inside, and restore partition tables.'
        : '드라이브가 안 보이거나 포맷하라고 뜰 때 숨겨진 파티션과 GPT/MBR 테이블을 찾아 복원합니다.',
      cta: en ? 'Recover Lost Partitions' : '파티션 복구 시작',
      icon: RotateCcw,
      iconTone: 'text-indigo-600 dark:text-indigo-400'
    }
  ];

  const renderExpertToolButton = (tool: {
    id: RecoveryToolTab;
    label: string;
    icon: React.ReactNode;
    badge?: string;
  }) => {
    const active = activeTool === tool.id;
    return (
      <button
        key={tool.id}
        type="button"
        onClick={() => {
          onSelectTool(tool.id);
          setCurrentStep(1);
          setAutoRunMessage(null);
        }}
        className={`h-9 px-2.5 border-b-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
          active
            ? 'border-blue-600 text-blue-600 dark:text-blue-400'
            : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
        }`}
      >
        {tool.icon}
        <span>{tool.label}</span>
        {tool.badge && (
          <span className="font-mono text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded bg-red-600/15 text-red-600 dark:text-red-400">
            {tool.badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-3">
      {/* Top Recovery Workspace Mode Bar (Easy Mode <-> Expert Tools) */}
      <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
            {currentUiMode === 'easy'
              ? en
                ? 'Everyday File & Partition Recovery'
                : '자주 쓰는 삭제 파일 · 파티션 복구'
              : en
              ? 'Expert Forensic & Hardware Tools'
              : '전문가 · 저수준 포렌식 도구'}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          {activeDrive ? (
            <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 min-w-0">
              <span className="truncate max-w-[220px]">{activeDrive.model}</span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                {activeDrive.capacityGb !== null ? `${activeDrive.capacityGb} GB` : 'N/A'}
              </span>
            </div>
          ) : (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {en ? 'Select a drive or image in Step 2' : '드라이브 미선택 (마법사에서 이미지 선택 가능)'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onToggleReadOnlyLock && (
            <button
              type="button"
              aria-pressed={readOnlyLocked}
              onClick={onToggleReadOnlyLock}
              title={
                readOnlyLocked
                  ? en
                    ? 'Forensic Read-Only Lock active: prevents accidental sector zero-fill, padding, or partition writes'
                    : '포렌식 읽기 전용 잠금 활성: 실수로 섹터 패치나 0x00 패딩을 기록하는 것을 차단합니다'
                  : en
                  ? 'Write-enabled mode: click to re-enable Read-Only Forensic Lock'
                  : '쓰기 허용 상태: 클릭하면 읽기 전용 보호 잠금을 다시 켭니다'
              }
              className={`h-8 px-2.5 rounded-md border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                readOnlyLocked
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15'
              }`}
            >
              {readOnlyLocked ? (
                <Lock className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Unlock className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>
                {readOnlyLocked
                  ? en ? 'Read-Only Lock ON' : '읽기 전용 잠금 ON'
                  : en ? 'Read-Only Unlocked' : '읽기 전용 해제됨'}
              </span>
            </button>
          )}

          <div
            role="group"
            aria-label={en ? 'Recovery workspace mode' : '복구 작업 모드 전환'}
            className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900"
          >
            <button
              type="button"
              aria-pressed={currentUiMode === 'easy'}
              onClick={() => handleModeSwitch('easy')}
              className={`h-7 px-3 rounded text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                currentUiMode === 'easy'
                  ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {en ? 'Easy Mode' : '간편 모드'}
            </button>
            <button
              type="button"
              aria-pressed={currentUiMode === 'expert'}
              onClick={() => handleModeSwitch('expert')}
              className={`h-7 px-3 rounded text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                currentUiMode === 'expert'
                  ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {en ? 'Expert Tools' : '전문가 모드'}
            </button>
          </div>

          {onOpenRecoveryWizard && (
            <button
              type="button"
              onClick={() => onOpenRecoveryWizard({ uiMode: currentUiMode })}
              className="px-3 h-8 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>
                {currentUiMode === 'easy'
                  ? en
                    ? 'Open Recovery Wizard'
                    : '복구 마법사 열기'
                  : en
                  ? 'Expert Recovery Wizard'
                  : '전문가 복구 마법사'}
              </span>
            </button>
          )}
        </div>
      </div>

      {currentUiMode === 'easy' ? (
        <div className="space-y-3">
          {/* 3 Primary Everyday Recovery Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5 items-stretch">
            {everydayCards.map(card => {
              const Icon = card.icon;
              return (
                <section
                  key={card.scenario}
                  className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-4 flex flex-col justify-between gap-4 hover:border-blue-500/60 transition-colors"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start gap-3">
                      <div className={`w-9 h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex items-center justify-center shrink-0 ${card.iconTone}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-snug">
                          {card.title}
                        </h3>
                        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                          {card.meta}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {card.desc}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onOpenRecoveryWizard?.({
                        presetScenario: card.scenario,
                        uiMode: 'easy'
                      })
                    }
                    className="w-full h-9 px-3.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center justify-between transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>{card.cta}</span>
                    <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </section>
              );
            })}
          </div>

          {/* Quick Media / Encrypted Volume / Expert Mode Utility Strip */}
          <section
            aria-label={en ? 'Media Preparation & Advanced Options' : '이미지 준비 및 추가 복구 옵션'}
            className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800"
          >
            {/* Column 1: Media & Image Mounting */}
            <div className="p-3.5 flex flex-col justify-between gap-2.5 min-w-0">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <HardDrive className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>{en ? 'Disk & Image Source' : '디스크 · 이미지 연결'}</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {en
                    ? 'Mount a local .img/.dd file, OPFS test image, or rescan drives'
                    : '로컬 이미지(.img/.dd) 연결, OPFS 테스트 볼륨 및 장치 재검색'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onMountLocalImage && (
                  <button
                    type="button"
                    onClick={onMountLocalImage}
                    className="h-7 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <FolderOpen className="w-3 h-3 shrink-0" />
                    <span>{en ? 'Load .img/.dd' : '로컬 이미지'}</span>
                  </button>
                )}
                {onMountOpfsDiagnosticDrive && (
                  <button
                    type="button"
                    onClick={() => void onMountOpfsDiagnosticDrive()}
                    className="h-7 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <HardDrive className="w-3 h-3 shrink-0" />
                    <span>{en ? '8MB Test Image' : '테스트 이미지'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onRescanDrives()}
                  disabled={isRescanning}
                  title={t(locale, 'nav.rescan')}
                  className="h-7 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3 h-3 shrink-0 ${isRescanning ? 'animate-spin' : ''}`} />
                  <span>{en ? 'Rescan' : '재검색'}</span>
                </button>
              </div>
            </div>

            {/* Column 2: Encrypted Volume Unlock & Saved Scan Document */}
            <div className="p-3.5 flex flex-col justify-between gap-2.5 min-w-0">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <KeyRound className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>{en ? 'Encrypted Volume & Scan File' : '암호화 해제 · 스캔 문서'}</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {en
                    ? 'Unlock BitLocker/LUKS drives or restore a .dsscan.json report'
                    : 'BitLocker·LUKS 잠금 해제 및 저장된 .dsscan.json 불러오기'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onOpenRecoveryWizard && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenRecoveryWizard({
                        presetScenario: 'deleted_files',
                        uiMode: 'easy',
                        openVolumeUnlock: true
                      })
                    }
                    className="h-7 px-2.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <KeyRound className="w-3 h-3 shrink-0" />
                    <span>{en ? 'BitLocker / LUKS' : 'BitLocker · LUKS 복호화'}</span>
                  </button>
                )}
                {onOpenRecoveryWizard && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenRecoveryWizard({
                        presetScenario: 'deleted_files',
                        uiMode: 'easy'
                      })
                    }
                    className="h-7 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <FileText className="w-3 h-3 shrink-0" />
                    <span>{en ? 'Load .dsscan.json' : '스캔 문서 (.dsscan)'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Column 3: Expert Forensic Tools Switch */}
            <div className="p-3.5 flex flex-col justify-between gap-2.5 min-w-0">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <Wrench className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>{en ? 'Expert Forensic Tools' : '저수준 전문가 도구 (5종)'}</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {en
                    ? 'Hex & GPT · ddrescue · Bit Carving · File Tracer · Sector Repair'
                    : 'Hex & GPT · ddrescue 클로닝 · 비트 카빙 · 파일 추적 · 배드섹터 수복'}
                </p>
              </div>
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => handleModeSwitch('expert')}
                  className="h-7 px-3 rounded border border-blue-600/40 bg-blue-600/10 hover:bg-blue-600/15 text-blue-700 dark:text-blue-300 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <span>{en ? 'Switch to Expert Mode' : '전문가 도구로 전환'}</span>
                  <ArrowRight className="w-3 h-3 shrink-0" />
                </button>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <>
          {/* Expert Tools Sub-Tab Bar (5 Core Forensic & Recovery Tools) */}
          <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md px-3 flex items-center justify-between gap-3 overflow-x-auto scrollbar-thin">
            <nav aria-label="Expert Recovery Tools" className="flex items-center gap-1">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 pr-1.5 whitespace-nowrap shrink-0">
                {en ? 'Forensic Tools' : '순수 복구 · 포렌식'}
              </span>
              {expertCoreTools.map(renderExpertToolButton)}
            </nav>

            <div className="flex items-center gap-3 shrink-0">
              {onOpenHardwareMaintenanceTool && (
                <button
                  type="button"
                  onClick={() => onOpenHardwareMaintenanceTool('integrity')}
                  className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Wrench className="w-3 h-3" />
                  <span>{en ? 'Hardware & Watchdog (Remap · Sanitize · Archive Check)' : '하드웨어·감시 (리맵·Sanitize·보관점검)'}</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
              {activeDrive && (
                <div className="hidden xl:flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                  <span className="truncate max-w-[160px]">{activeDrive.model}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeDrive.capacityGb !== null ? `${activeDrive.capacityGb} GB` : 'N/A'}</span>
                </div>
              )}
            </div>
          </div>

      {/* Same-Drive / Same-Partition Overwrite Protection Guard */}
      <section
        aria-label={en ? 'Same-Drive Overwrite Protection Guard' : '동일 드라이브 덮어쓰기 보호 장치'}
        className={`rounded-md border p-3.5 transition-colors ${
          overwriteGuard.blocked
            ? 'bg-red-50/70 dark:bg-red-950/25 border-red-500/40'
            : 'bg-white dark:bg-[#0F172A] border-slate-200 dark:border-slate-800'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {overwriteGuard.blocked ? (
                <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              )}
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {en ? 'Same-Drive Overwrite Protection Guard' : '동일 드라이브 덮어쓰기 보호 장치'}
              </span>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
              <span
                className={`font-semibold ${
                  overwriteGuard.blocked
                    ? 'text-red-700 dark:text-red-300'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {overwriteGuard.blocked
                  ? en
                    ? 'Blocked (Same Partition / Drive Conflict)'
                    : '복구 차단됨 (동일 파티션/드라이브 충돌)'
                  : en
                  ? 'Protected (Isolated Destination Confirmed)'
                  : '보호 활성 (분리된 저장 경로 확인)'}
              </span>
              {protectedPartitionLabels.length > 0 && (
                <>
                  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400 truncate">
                    {en ? 'Guarded Source: ' : '보호 원본: '}
                    {protectedPartitionLabels.join(' / ')}
                  </span>
                </>
              )}
            </div>
            <p
              className={`text-[11px] leading-relaxed ${
                overwriteGuard.blocked
                  ? 'text-red-700 dark:text-red-300 font-medium'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {overwriteGuard.reason}
            </p>
            {!overwriteGuard.blocked && winpeRamCaution.isRamDisk && winpeRamCaution.warning && (
              <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300 font-medium">
                {winpeRamCaution.warning}
              </p>
            )}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0 lg:min-w-[440px]">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="workbench-recovery-dest-input" className="sr-only">
                {en ? 'Recovery destination path' : '복구 파일 저장 경로'}
              </label>
              <input
                id="workbench-recovery-dest-input"
                type="text"
                value={recoveryDestPath}
                onChange={e => {
                  setDestHasManualEdit(true);
                  setRecoveryDestPath(e.target.value);
                }}
                placeholder={en ? 'e.g. D:\\DiskSentinel_Recovery' : '예: D:\\DiskSentinel_Recovery'}
                className={`w-full h-8 px-2.5 rounded border font-mono text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none ${
                  overwriteGuard.blocked
                    ? 'border-red-500 focus:border-red-600'
                    : winpeRamCaution.isRamDisk
                    ? 'border-amber-500 focus:border-amber-600'
                    : 'border-slate-300 dark:border-slate-700 focus:border-blue-500'
                }`}
              />
            </div>

            <button
              type="button"
              onClick={() => void handleBrowseRecoveryDest()}
              className="h-8 px-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{en ? 'Browse' : '폴더 선택'}</span>
            </button>

            {(overwriteGuard.blocked || (winpeRamCaution.isRamDisk && winpeRamCaution.recommendedRoot)) && (
              <button
                type="button"
                onClick={() => {
                  setDestHasManualEdit(false);
                  const nextRoot =
                    winpeRamCaution.recommendedRoot ||
                    suggestSafeRecoveryOutputDir(protectedDrives, drives);
                  setRecoveryDestPath(nextRoot);
                }}
                className="h-8 px-3 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  {winpeRamCaution.isRamDisk && !overwriteGuard.blocked
                    ? en
                      ? 'Use Safe USB'
                      : 'USB 안전 경로'
                    : en
                    ? 'Use Safe Path'
                    : '안전 경로 적용'}
                </span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Structured JSON Scenario Guide & Stepper UI Banner with Auto Wizard Button */}
      <div className="bg-white dark:bg-[#0F172A] border border-blue-600/30 rounded-md shadow-xs overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 bg-blue-600/10 dark:bg-blue-600/15 border-b border-blue-600/20">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
              {en ? scenarioGuide.nameEn : scenarioGuide.nameKo} — {en ? 'Interactive Stepper Guide' : '인터랙티브 단계별 가이드'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAutoWizardRun}
              disabled={isAutoRunning}
              className="px-2.5 h-6 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shadow-xs cursor-pointer flex items-center gap-1 disabled:opacity-50 transition-colors"
            >
              <Play className={`w-3 h-3 ${isAutoRunning ? 'animate-spin' : ''}`} />
              <span>{en ? 'Auto Wizard Execution' : '자동 마법사 실행'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCurrentStep(1);
                setAutoRunMessage(null);
                setAutoRunStatus('info');
              }}
              disabled={isAutoRunning || (currentStep === 1 && !autoRunMessage)}
              title={en ? 'Reset stepper guide to Step 1' : '가이드 단계 및 자동 실행 상태 초기화'}
              className="px-2 h-6 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 disabled:opacity-40 transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{en ? 'Reset' : '초기화'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsGuideExpanded(!isGuideExpanded)}
              className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer flex items-center gap-1 text-xs font-medium"
            >
              <span>{isGuideExpanded ? (en ? 'Collapse' : '접기') : (en ? 'Expand' : '펼치기')}</span>
              {isGuideExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {isGuideExpanded && (
          <div className="p-4 space-y-4">
            {autoRunMessage && (
              <div
                className={`flex items-center justify-between gap-2 p-2.5 rounded border text-xs font-semibold ${
                  autoRunStatus === 'success'
                    ? 'bg-emerald-600/10 border-emerald-600/30 text-emerald-700 dark:text-emerald-300'
                    : autoRunStatus === 'warning'
                    ? 'bg-amber-600/10 border-amber-600/30 text-amber-800 dark:text-amber-300'
                    : 'bg-blue-600/10 border-blue-600/30 text-blue-700 dark:text-blue-300'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {isAutoRunning ? (
                    <Cpu className="w-4 h-4 animate-spin shrink-0" />
                  ) : autoRunStatus === 'warning' ? (
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  )}
                  <span>{autoRunMessage}</span>
                </div>
                {!isAutoRunning && (
                  <button
                    type="button"
                    onClick={() => setAutoRunMessage(null)}
                    className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer shrink-0 px-1.5"
                  >
                    {en ? 'Dismiss' : '닫기'}
                  </button>
                )}
              </div>
            )}

            {/* Visual Stepper Progress Bar */}
            <div className="relative flex items-center justify-between max-w-3xl mx-auto py-2">
              {/* Connecting Line */}
              <div className="absolute left-6 right-6 top-1/2 -translate-y-1/2 h-0.5 bg-slate-200 dark:bg-slate-800 z-0" />

              {scenarioGuide.steps.map(s => {
                const isCompleted = s.step < currentStep;
                const isCurrent = s.step === currentStep;
                return (
                  <button
                    key={s.step}
                    type="button"
                    onClick={() => setCurrentStep(s.step)}
                    className="relative z-10 flex flex-col items-center group cursor-pointer focus:outline-none"
                  >
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-mono font-bold transition-all ${
                        isCompleted
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : isCurrent
                          ? 'bg-blue-600 text-white ring-4 ring-blue-600/20 shadow-sm scale-110'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 group-hover:bg-slate-200 dark:group-hover:bg-slate-700'
                      }`}
                    >
                      {isCompleted ? <Check className="w-4 h-4 stroke-[3]" /> : s.step}
                    </div>
                    <span className={`mt-1.5 text-[11px] font-semibold transition-colors text-center max-w-[100px] truncate ${
                      isCurrent ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-slate-600 dark:text-slate-400'
                    }`}>
                      {en ? s.titleEn : s.titleKo}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Current Step Detailed Action Card */}
            <div className="p-4 rounded-md bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-600/20 text-blue-600 dark:text-blue-300">
                    STEP {activeStepItem.step} / {scenarioGuide.steps.length}
                  </span>
                  <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {en ? activeStepItem.titleEn : activeStepItem.titleKo}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {en ? activeStepItem.descriptionEn : activeStepItem.descriptionKo}
                </p>
                <div className="text-[11px] text-blue-600 dark:text-blue-400 font-medium flex items-center gap-1.5 pt-0.5">
                  <Sparkles className="w-3 h-3 shrink-0" />
                  <span>{en ? activeStepItem.actionHintEn : activeStepItem.actionHintKo}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                <button
                  type="button"
                  onClick={() => setCurrentStep(prev => Math.max(1, prev - 1))}
                  disabled={currentStep === 1 || isAutoRunning}
                  className="px-3 h-8 rounded border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  {en ? 'Previous Step' : '이전 단계'}
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentStep(prev => Math.min(scenarioGuide.steps.length, prev + 1))}
                  disabled={currentStep === scenarioGuide.steps.length || isAutoRunning}
                  className="px-3 h-8 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer disabled:opacity-40 flex items-center gap-1"
                >
                  <span>{en ? 'Next Step' : '다음 단계'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Drive-Required Forensic Recovery Tools */}
      {!activeDrive ? (
        <section className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-500 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {t(locale, 'workbench.needDriveTitle')}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl">
                {t(locale, 'workbench.needDriveDesc')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
            {onMountOpfsDiagnosticDrive && (
              <button
                type="button"
                onClick={() => void onMountOpfsDiagnosticDrive()}
                className="h-8 px-3.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{en ? 'Mount 8MB OPFS Image' : '진단용 이미지 마운트 (OPFS 8MB)'}</span>
              </button>
            )}
            {onMountLocalImage && (
              <button
                type="button"
                onClick={onMountLocalImage}
                className="h-8 px-3.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FileSearch className="w-3.5 h-3.5" />
                <span>{en ? 'Load .img/.dd File' : '로컬 이미지 파일 마운트'}</span>
              </button>
            )}
            {onOpenRecoveryWizard && (
              <button
                type="button"
                onClick={() => onOpenRecoveryWizard({ uiMode: currentUiMode })}
                className="h-8 px-3.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{en ? 'Expert Recovery Wizard' : '복구 마법사 열기'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void onRescanDrives()}
              disabled={isRescanning}
              className="h-8 px-3.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRescanning ? 'animate-spin' : ''}`} />
              <span>{t(locale, 'nav.rescan')}</span>
            </button>
          </div>
        </section>
      ) : (
        <div>
          {activeTool === 'hex' && (
            <SectorHexPartitionModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drive={activeDrive}
              initialLba={hexInspectorTargetLba}
              recoveryDestPath={recoveryDestPath}
              overwriteGuardBlocked={overwriteGuard.blocked}
              overwriteGuardReason={overwriteGuard.reason}
              onBeforeRecoveryAction={label => verifyRecoveryActionSafety(label)}
              readOnlyLocked={readOnlyLocked}
            />
          )}

          {activeTool === 'cloner' && (
            <LbaImageClonerModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drive={activeDrive}
              initialRange={lbaClonerRange}
              additionalProtectedDrives={scanningDrives}
              workbenchDestDir={recoveryDestPath}
              overwriteGuardBlocked={overwriteGuard.blocked}
              overwriteGuardReason={overwriteGuard.reason}
              onBeforeRecoveryAction={(label, path) => verifyRecoveryActionSafety(label, path)}
              readOnlyLocked={readOnlyLocked}
            />
          )}

          {activeTool === 'carving' && (
            <BitCarvingRecoveryModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              initialLba={bitCarvingTargetLba}
              drive={activeDrive}
              driveModel={activeDrive.model}
              recoveryDestPath={recoveryDestPath}
              overwriteGuardBlocked={overwriteGuard.blocked}
              overwriteGuardReason={overwriteGuard.reason}
              protectedDrives={protectedDrives}
              onBeforeRecoveryAction={label => verifyRecoveryActionSafety(label)}
            />
          )}

          {activeTool === 'tracer' && (
            <LbaFileTracerModal
              key={activeDrive.id}
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drive={activeDrive}
              initialLba={fileTracerTargetLba}
              sectorBlocks={blocks}
              errorLogs={errorLogs}
              badLbaHistory={scanRecords
                .filter(r => r.driveId === activeDrive.id)
                .flatMap(r => r.badLbaList || [])}
              onOpenHexInspector={onOpenHexInspector}
              onOpenLbaCloner={onOpenLbaCloner}
              onOpenReportPreview={onOpenReportPreview}
              onRepairSectors={onRepairSectors}
              overwriteGuardBlocked={overwriteGuard.blocked}
              overwriteGuardReason={overwriteGuard.reason}
              onBeforeRecoveryAction={label => verifyRecoveryActionSafety(label)}
              readOnlyLocked={readOnlyLocked}
              onUnlockReadOnly={onToggleReadOnlyLock}
            />
          )}

          {activeTool === 'repair' && (
            <BadSectorRepairPanel
              key={activeDrive.id}
              drive={activeDrive}
              blocks={blocks}
              errorLogs={errorLogs}
              scanRecords={scanRecords}
              locale={locale}
              readOnlyLocked={readOnlyLocked}
              onUnlockReadOnly={onToggleReadOnlyLock}
              isScanning={scanningDriveIdSet.has(activeDrive.id)}
              initialRange={repairTargetRange}
              onRepairSectors={onRepairSectors}
              onOpenHexInspector={onOpenHexInspector}
              onOpenLbaCloner={onOpenLbaCloner}
              onBeforeRecoveryAction={label => verifyRecoveryActionSafety(label)}
            />
          )}
        </div>
      )}
        </>
      )}

      {/* Overwrite Risk Warning Modal */}
      {overwriteWarningModal?.isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="overwrite-warning-modal-title"
        >
          <div className="w-full max-w-lg bg-white dark:bg-[#0F172A] border border-red-500/40 rounded-md shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-red-500/20 bg-red-50 dark:bg-red-950/30 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-red-700 dark:text-red-300">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <h2 id="overwrite-warning-modal-title" className="text-sm font-bold">
                  {en ? 'Same-Drive Overwrite Risk Warning' : '동일 드라이브 덮어쓰기 경고'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOverwriteWarningModal(null)}
                aria-label={en ? 'Close warning' : '경고 창 닫기'}
                className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                {en
                  ? `Blocked "${overwriteWarningModal.actionLabel}" because the selected save path conflicts with a drive currently being scanned or recovered.`
                  : `선택한 저장 경로가 현재 스캔 또는 복구 대상 드라이브와 충돌하여 "${overwriteWarningModal.actionLabel}" 작업을 차단했습니다.`}
              </p>

              <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 divide-y divide-slate-200 dark:divide-slate-800 font-mono tabular-nums text-[11px]">
                <div className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="font-sans text-slate-500 dark:text-slate-400">
                    {en ? 'Scanning / Source Drive' : '스캔 / 원본 드라이브'}
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {overwriteWarningModal.driveModel || overwriteWarningModal.driveId || 'N/A'}
                  </span>
                </div>
                <div className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="font-sans text-slate-500 dark:text-slate-400">
                    {en ? 'Selected Destination Path' : '선택된 저장 경로'}
                  </span>
                  <span className="font-semibold text-red-700 dark:text-red-300 truncate">
                    {overwriteWarningModal.targetPath}
                  </span>
                </div>
              </div>

              <div className="p-2.5 rounded border border-red-500/30 bg-red-50/60 dark:bg-red-950/20 text-red-700 dark:text-red-300 text-[11px] leading-relaxed">
                {overwriteWarningModal.reason}
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setOverwriteWarningModal(null);
                  document.getElementById('workbench-recovery-dest-input')?.focus();
                }}
                className="h-8 px-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                {en ? 'Change Path Manually' : '경로 직접 수정'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDestHasManualEdit(false);
                  setRecoveryDestPath(suggestSafeRecoveryOutputDir(protectedDrives, drives));
                  setOverwriteWarningModal(null);
                }}
                className="h-8 px-3.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{en ? 'Use Safe Path' : '안전 경로로 즉시 변경'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
