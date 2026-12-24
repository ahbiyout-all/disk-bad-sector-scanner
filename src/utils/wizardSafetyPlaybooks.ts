/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Recovery Wizard Safety Playbooks
 * Deterministic step-by-step evaluators and bilingual guidance for safe sector
 * remapping (zero-fill / reallocation) and safe partition table recovery.
 */

import type { RecoveryToolTab } from '../types';

export type SafetyPlaybookTrack = 'partition_recovery' | 'sector_remap';

export type PlaybookStepStatus = 'done' | 'active' | 'warning' | 'pending';

export interface PlaybookStepItem {
  id: string;
  order: number;
  status: PlaybookStepStatus;
  titleKo: string;
  titleEn: string;
  detailKo: string;
  detailEn: string;
  cautionKo?: string;
  cautionEn?: string;
  actionTool?: RecoveryToolTab;
  actionLabelKo?: string;
  actionLabelEn?: string;
  canAcknowledgeManually?: boolean;
  isManuallyChecked?: boolean;
}

export interface PlaybookEvaluation {
  track: SafetyPlaybookTrack;
  titleKo: string;
  titleEn: string;
  summaryKo: string;
  summaryEn: string;
  completedCount: number;
  totalSteps: number;
  progressPct: number;
  hasBlockingWarning: boolean;
  blockingMessageKo?: string;
  blockingMessageEn?: string;
  steps: PlaybookStepItem[];
}

export interface BadSectorRangeSummary {
  rangeCount: number;
  totalSectors: number;
  firstStartLba: number | null;
  lastEndLba: number | null;
}

export interface SectorRemapPlaybookInput {
  badSectorRanges: ReadonlyArray<{ startLba: number; endLba: number }>;
  readOnlyLocked: boolean;
  checkedStepIds?: ReadonlySet<string>;
}

export interface PartitionRecoveryPlaybookInput {
  readOnlyLocked: boolean;
  canPatchImage: boolean;
  hasScannedPartitions: boolean;
  candidateCount: number;
  selectedCount: number;
  hasOverlapConflict: boolean;
  backupConfirmed: boolean;
  diffAckChecked: boolean;
  hasSessionRollback: boolean;
  checkedStepIds?: ReadonlySet<string>;
}

/**
 * Summarizes queued bad-sector intervals without mutating input arrays.
 */
export function summarizeBadSectorRanges(
  ranges: ReadonlyArray<{ startLba: number; endLba: number }>
): BadSectorRangeSummary {
  if (!ranges || ranges.length === 0) {
    return { rangeCount: 0, totalSectors: 0, firstStartLba: null, lastEndLba: null };
  }
  let totalSectors = 0;
  let firstStartLba = Infinity;
  let lastEndLba = -Infinity;

  for (const r of ranges) {
    if (!Number.isFinite(r.startLba) || !Number.isFinite(r.endLba)) continue;
    const lo = Math.max(0, Math.floor(Math.min(r.startLba, r.endLba)));
    const hi = Math.max(lo, Math.floor(Math.max(r.startLba, r.endLba)));
    totalSectors += hi - lo + 1;
    if (lo < firstStartLba) firstStartLba = lo;
    if (hi > lastEndLba) lastEndLba = hi;
  }

  if (!Number.isFinite(firstStartLba) || !Number.isFinite(lastEndLba)) {
    return { rangeCount: 0, totalSectors: 0, firstStartLba: null, lastEndLba: null };
  }

  return {
    rangeCount: ranges.length,
    totalSectors,
    firstStartLba,
    lastEndLba
  };
}

/**
 * Evaluates live step readiness for safe bad-sector remapping and zero-filling.
 */
export function evaluateSectorRemapPlaybook(
  input: SectorRemapPlaybookInput
): PlaybookEvaluation {
  const checked = input.checkedStepIds ?? new Set<string>();
  const summary = summarizeBadSectorRanges(input.badSectorRanges);
  const hasBadRanges = summary.rangeCount > 0;

  const step1Done = hasBadRanges || checked.has('remap_assess');
  const step2Done = checked.has('remap_clone');
  const step3Done = checked.has('remap_verify');
  const step4Done = checked.has('remap_execute');
  const step5Done = checked.has('remap_audit');

  const rawSteps: Array<Omit<PlaybookStepItem, 'status'>> = [
    {
      id: 'remap_assess',
      order: 1,
      titleKo: '읽기 불가 LBA 구간 확인 및 쓰기 잠금 유지',
      titleEn: 'Assess Unreadable LBAs While Read-Only Is Active',
      detailKo: hasBadRanges
        ? `감지된 배드섹터 ${summary.rangeCount}개 구간(${summary.totalSectors.toLocaleString()} 섹터, LBA ${summary.firstStartLba?.toLocaleString()}~${summary.lastEndLba?.toLocaleString()})을 확인했습니다. 진단 단계에서는 읽기 전용 잠금을 유지하세요.`
        : '표면 검사나 오류 로그에서 읽기 불가(UNC/TIMEOUT) LBA 범위를 먼저 확보하세요. 아직 배드섹터가 없다면 수동 점검으로 진행할 수 있습니다.',
      detailEn: hasBadRanges
        ? `Detected ${summary.rangeCount} bad range(s) (${summary.totalSectors.toLocaleString()} sectors, LBA ${summary.firstStartLba?.toLocaleString()}–${summary.lastEndLba?.toLocaleString()}). Keep Read-Only Lock ON during assessment.`
        : 'Collect unreadable (UNC/TIMEOUT) LBA ranges from a surface scan or error logs first. You may acknowledge this step manually for clean drives.',
      cautionKo: '원인 파악 전 바로 덮어쓰기를 시작하면 복구 가능한 파일까지 영구 손실됩니다.',
      cautionEn: 'Writing before assessing bad LBAs permanently destroys otherwise recoverable data.',
      actionTool: 'tracer',
      actionLabelKo: '영향 파일 역추적',
      actionLabelEn: 'Trace Affected Files',
      canAcknowledgeManually: !hasBadRanges,
      isManuallyChecked: checked.has('remap_assess')
    },
    {
      id: 'remap_clone',
      order: 2,
      titleKo: '정상 영역 선행 클로닝 (ddrescue 백업)',
      titleEn: 'Clone Healthy Data First (ddrescue)',
      detailKo: '제로필·재할당 쓰기 전에 정상 섹터를 별도 저장장치의 .img 백업 이미지로 먼저 복제하세요. 물리적 고장 징후가 있으면 백업 후 즉시 디스크를 교체합니다.',
      detailEn: 'Clone readable sectors into an .img backup on a separate drive before any zero-fill write. Replace the disk if physical errors escalate.',
      cautionKo: '원본과 동일한 드라이브 또는 WinPE RAM 디스크(X:)에 백업하지 마세요.',
      cautionEn: 'Never clone onto the failing source drive or the volatile WinPE RAM disk (X:).',
      actionTool: 'cloner',
      actionLabelKo: 'ddrescue 클로닝 열기',
      actionLabelEn: 'Open ddrescue Cloner',
      canAcknowledgeManually: true,
      isManuallyChecked: step2Done
    },
    {
      id: 'remap_verify',
      order: 3,
      titleKo: '비파괴 읽기 검증으로 실제 불량 섹터 분리',
      titleEn: 'Run Non-Destructive Read-Verify Probe',
      detailKo: '배드섹터 수복 도구의 "읽기 검증만" 모드로 일시적 지연(Transient)과 영구 읽기 불가(Hard UNC) 구간을 구분하세요.',
      detailEn: 'Use Verify Only mode inside Sector Repair to separate transient delays from persistent hard read failures without modifying bytes.',
      actionTool: 'repair',
      actionLabelKo: '배드섹터 수복 도구 열기',
      actionLabelEn: 'Open Sector Repair',
      canAcknowledgeManually: true,
      isManuallyChecked: step3Done
    },
    {
      id: 'remap_execute',
      order: 4,
      titleKo: '쓰기 잠금 해제 후 확인된 제로필·재할당 실행',
      titleEn: 'Unlock Read-Only & Run Confirmed Zero-Fill',
      detailKo: '백업 완료를 확인하고 읽기 전용 잠금을 해제한 뒤, 0x00 또는 2패스(0xFF→0x00) 덮어쓰기로 펌웨어 섹터 재할당을 유도하세요.',
      detailEn: 'After verifying backups, unlock Read-Only mode and write 0x00 or 2-pass (0xFF → 0x00) patterns to trigger firmware sector reallocation.',
      cautionKo: input.readOnlyLocked
        ? '현재 읽기 전용 잠금이 켜져 있어 파괴적 쓰기가 안전하게 차단되어 있습니다.'
        : '쓰기 잠금이 해제되어 있습니다. OS/부트 디스크가 아닌지 확인하고 ZERO-FILL 확인 문구를 입력하세요.',
      cautionEn: input.readOnlyLocked
        ? 'Read-Only Lock is currently ON, keeping destructive writes safely blocked.'
        : 'Read-Only Lock is unlocked. Verify target is non-OS media and enter the ZERO-FILL confirmation phrase.',
      actionTool: 'repair',
      actionLabelKo: '제로필 실행 화면',
      actionLabelEn: 'Go to Zero-Fill',
      canAcknowledgeManually: true,
      isManuallyChecked: step4Done
    },
    {
      id: 'remap_audit',
      order: 5,
      titleKo: '재판독 검증 · 감사 리포트 저장 · SMART 재점검',
      titleEn: 'Confirm Read-Back, Export Audit & Recheck S.M.A.R.T.',
      detailKo: '쓰기 후 재판독 검증 통과 여부와 CSV/JSON 감사 리포트를 보관하고, S.M.A.R.T. 05(재할당)·C5(보류)·C6(복구불가) 수치가 더 증가하지 않는지 추적하세요.',
      detailEn: 'Save the CSV/JSON audit report, verify read-back passed, and monitor S.M.A.R.T. 05 (Reallocated), C5 (Pending), and C6 (Uncorrectable) counts.',
      cautionKo: '제로필 후에도 실패 섹터가 남으면 물리 매체 손상이므로 데이터 이관 후 드라이브를 교체하세요.',
      cautionEn: 'If any sector remains unreadable after zero-fill, migrate data immediately and replace the drive.',
      canAcknowledgeManually: true,
      isManuallyChecked: step5Done
    }
  ];

  const doneFlags = [step1Done, step2Done, step3Done, step4Done, step5Done];
  let firstIncompleteAssigned = false;

  const steps: PlaybookStepItem[] = rawSteps.map((s, idx) => {
    let status: PlaybookStepStatus = 'pending';
    if (doneFlags[idx]) {
      status = 'done';
    } else if (!firstIncompleteAssigned) {
      status = idx === 3 && !input.readOnlyLocked && !step2Done ? 'warning' : 'active';
      firstIncompleteAssigned = true;
    } else if (idx === 3 && !input.readOnlyLocked && !step2Done) {
      status = 'warning';
    }
    return { ...s, status };
  });

  const completedCount = doneFlags.filter(Boolean).length;
  const hasBlockingWarning = !input.readOnlyLocked && !step2Done && hasBadRanges;

  return {
    track: 'sector_remap',
    titleKo: '안전한 섹터 재매핑 · 제로필 체크리스트',
    titleEn: 'Safe Sector Remapping & Zero-Fill Checklist',
    summaryKo: hasBadRanges
      ? `${summary.rangeCount}개 불량 구간 감지 · 클로닝 선행 후 검증→제로필 순서 권장`
      : '읽기 전용 진단에서 백업 클로닝, 검증, 제로필, 감사 저장까지의 표준 안전 절차',
    summaryEn: hasBadRanges
      ? `${summary.rangeCount} bad range(s) detected · Clone first, then verify before zero-filling`
      : 'Standard safety sequence from read-only assessment through cloning, zero-fill, and audit export',
    completedCount,
    totalSteps: steps.length,
    progressPct: Math.round((completedCount / steps.length) * 100),
    hasBlockingWarning,
    blockingMessageKo: hasBlockingWarning
      ? '백업 클로닝 확인 전에 쓰기 잠금이 해제되었습니다. 데이터 손실 방지를 위해 잠금을 켜고 클로닝부터 진행하세요.'
      : undefined,
    blockingMessageEn: hasBlockingWarning
      ? 'Read-Only Lock is unlocked before backup cloning was confirmed. Re-enable lock and clone readable data first.'
      : undefined,
    steps
  };
}

/**
 * Evaluates live step readiness for safe MBR/GPT partition table recovery.
 */
export function evaluatePartitionRecoveryPlaybook(
  input: PartitionRecoveryPlaybookInput
): PlaybookEvaluation {
  const checked = input.checkedStepIds ?? new Set<string>();

  const step1Done = input.hasScannedPartitions || checked.has('part_scan');
  const step2Done =
    (input.hasScannedPartitions && input.selectedCount > 0 && !input.hasOverlapConflict) ||
    checked.has('part_resolve');
  const step3Done = checked.has('part_preview');
  const step4Done = input.backupConfirmed || checked.has('part_backup');
  const step5Done = (input.diffAckChecked && input.hasSessionRollback) || checked.has('part_patch');

  const rawSteps: Array<Omit<PlaybookStepItem, 'status'>> = [
    {
      id: 'part_scan',
      order: 1,
      titleKo: '읽기 전용 상태에서 파티션 · Backup GPT 탐색',
      titleEn: 'Scan MBR, Primary & Backup GPT in Read-Only Mode',
      detailKo: input.hasScannedPartitions
        ? `총 ${input.candidateCount}개의 파티션 후보가 식별되었습니다. 이 단계까지는 디스크의 어떤 섹터도 변경되지 않았습니다.`
        : 'LBA 0~33 헤더, 디스크 끝 Backup GPT, 다중 OS 슈퍼블록 옵션을 켜고 읽기 전용으로 스캔을 실행하세요.',
      detailEn: input.hasScannedPartitions
        ? `Identified ${input.candidateCount} partition candidate(s). No disk sectors have been modified yet.`
        : 'Enable Backup GPT and Multi-OS superblock options, then run the scan safely in Read-Only mode.',
      actionTool: 'hex',
      actionLabelKo: 'Hex & GPT 원시 확인',
      actionLabelEn: 'Inspect Hex & GPT',
      canAcknowledgeManually: !input.hasScannedPartitions,
      isManuallyChecked: checked.has('part_scan')
    },
    {
      id: 'part_resolve',
      order: 2,
      titleKo: '후보 경계 검토 및 LBA 중첩 충돌 해소',
      titleEn: 'Verify Candidate Boundaries & Resolve Overlaps',
      detailKo: input.hasOverlapConflict
        ? '선택한 파티션 중 LBA 구간이 겹치는 충돌이 있습니다. 신뢰도 등급(A~F)이 높은 비상충 조합만 선택하세요.'
        : input.selectedCount > 0
        ? `충돌 없는 파티션 ${input.selectedCount}개가 선택되었습니다. 시작/종료 LBA와 파일시스템을 다시 확인하세요.`
        : '발견된 후보 중 복구할 파티션을 선택하고 "최적 비중첩 조합 선택"으로 겹침 충돌을 피하세요.',
      detailEn: input.hasOverlapConflict
        ? 'Selected partitions overlap in LBA space. Select a conflict-free set favoring higher A–F confidence grades.'
        : input.selectedCount > 0
        ? `${input.selectedCount} non-overlapping partition(s) selected. Double-check start/end LBAs and filesystem types.`
        : 'Pick candidate partitions or use Optimal Non-Overlapping selection to eliminate LBA boundary conflicts.',
      cautionKo: input.hasOverlapConflict
        ? '겹치는 파티션을 그대로 기록하면 파일시스템 메타데이터가 깨집니다.'
        : '실종된 파티션 경계를 잘못 쓰면 정상 볼륨까지 RAW로 바뀔 수 있습니다.',
      cautionEn: input.hasOverlapConflict
        ? 'Writing overlapping partition entries corrupts filesystem metadata.'
        : 'Writing incorrect boundaries can turn healthy volumes into RAW.',
      canAcknowledgeManually: !input.hasOverlapConflict && !input.hasScannedPartitions,
      isManuallyChecked: checked.has('part_resolve')
    },
    {
      id: 'part_preview',
      order: 3,
      titleKo: '테이블 쓰기 전 파티션 내부 파일 미리보기',
      titleEn: 'Browse Internal Files Before Writing Partition Table',
      detailKo: '각 후보 카드의 "내부 파일 보기"를 열어 실제 사진·문서·폴더가 정상적으로 보이는지 먼저 검증하고 필요 시 즉시 추출하세요.',
      detailEn: 'Click "Browse Files Inside" on candidate cards to confirm your real folders and files are readable—and export critical files before patching.',
      canAcknowledgeManually: true,
      isManuallyChecked: step3Done
    },
    {
      id: 'part_backup',
      order: 4,
      titleKo: '패치 전 LBA 0..33 / Backup GPT 안전 백업 저장',
      titleEn: 'Download Pre-Patch LBA Backup Snapshot',
      detailKo: input.backupConfirmed
        ? '복구 전 파티션 테이블 백업 스냅샷이 저장되었습니다. 문제가 생기면 언제든 원래 상태로 되돌릴 수 있습니다.'
        : '패치 적용 전 반드시 원본 MBR/GPT 섹터 스냅샷을 별도 안전한 경로에 다운로드하여 보관하세요.',
      detailEn: input.backupConfirmed
        ? 'Pre-patch backup snapshot saved. You can roll back the partition table if anything looks unexpected.'
        : 'Download and store the original MBR/GPT sector snapshot in a safe location before applying any patch.',
      cautionKo: '백업 파일은 반드시 복구 대상과 다른 드라이브에 보관하세요.',
      cautionEn: 'Always store the backup snapshot on a different drive than the target.',
      canAcknowledgeManually: false,
      isManuallyChecked: step4Done
    },
    {
      id: 'part_patch',
      order: 5,
      titleKo: '섹터 Diff 확인 후 검증 패치 적용 및 롤백 준비',
      titleEn: 'Review Sector Diff, Apply Patch & Verify Rollback',
      detailKo: input.hasSessionRollback
        ? '패치가 적용되었으며 세션 내 즉시 롤백 스냅샷이 활성 상태입니다. 인식 결과가 다르면 즉시 롤백하세요.'
        : input.canPatchImage
        ? '변경되는 섹터 Diff를 확인하고 동의 체크 후 검증 패치를 적용하세요. 적용 직후 마운트 결과나 수정된 .img를 검증합니다.'
        : '현재 대상은 안전을 위해 직접 패치가 비활성화되어 있습니다. 필요 시 내부 파일을 먼저 추출하거나 로컬 이미지(.img)로 복제 후 패치하세요.',
      detailEn: input.hasSessionRollback
        ? 'Verified patch applied with an active session rollback snapshot. Roll back immediately if mounted layout looks wrong.'
        : input.canPatchImage
        ? 'Inspect the sector Diff, check acknowledgement, and apply the verified patch. Validate the resulting image right away.'
        : 'Direct patching is disabled for safety on this target. Export files first or clone to a local .img file before patching.',
      canAcknowledgeManually: !input.canPatchImage,
      isManuallyChecked: checked.has('part_patch')
    }
  ];

  const doneFlags = [step1Done, step2Done, step3Done, step4Done, step5Done];
  let firstIncompleteAssigned = false;

  const steps: PlaybookStepItem[] = rawSteps.map((s, idx) => {
    let status: PlaybookStepStatus = 'pending';
    if (idx === 1 && input.hasOverlapConflict) {
      status = 'warning';
      firstIncompleteAssigned = true;
    } else if (doneFlags[idx]) {
      status = 'done';
    } else if (!firstIncompleteAssigned) {
      status = 'active';
      firstIncompleteAssigned = true;
    }
    return { ...s, status };
  });

  const completedCount = doneFlags.filter(Boolean).length;
  const hasBlockingWarning = input.hasOverlapConflict || (input.hasScannedPartitions && !input.backupConfirmed && input.diffAckChecked);

  return {
    track: 'partition_recovery',
    titleKo: '안전한 파티션 테이블 복구 단계별 가이드',
    titleEn: 'Safe Partition Table Recovery Guide',
    summaryKo: input.hasOverlapConflict
      ? 'LBA 중첩 충돌 감지 — 패치 전 비중첩 후보로 먼저 정리하세요'
      : input.backupConfirmed
      ? '원본 섹터 백업 완료 · 내부 파일 확인 및 Diff 승인 후 안전하게 복원 가능'
      : '스캔 → 충돌 해소 → 파일 미리보기 → 백업 저장 → Diff 확인 및 패치 순서로 진행하세요',
    summaryEn: input.hasOverlapConflict
      ? 'LBA overlap conflict detected — resolve to non-overlapping candidates before patching'
      : input.backupConfirmed
      ? 'Pre-patch backup saved · verify files and sector Diff before restoring'
      : 'Follow: Scan → Resolve Overlaps → Preview Files → Save Backup → Review Diff & Patch',
    completedCount,
    totalSteps: steps.length,
    progressPct: Math.round((completedCount / steps.length) * 100),
    hasBlockingWarning,
    blockingMessageKo: input.hasOverlapConflict
      ? '선택된 파티션 후보 간 LBA 구간이 겹칩니다. 비중첩 조합을 선택하기 전에는 패치를 적용하지 마세요.'
      : input.hasScannedPartitions && !input.backupConfirmed && input.diffAckChecked
      ? 'Diff 확인 전에 4단계 "복구 전 안전 백업 저장"을 먼저 완료하세요.'
      : undefined,
    blockingMessageEn: input.hasOverlapConflict
      ? 'Selected partition candidates overlap in LBA space. Resolve conflicts before writing the partition table.'
      : input.hasScannedPartitions && !input.backupConfirmed && input.diffAckChecked
      ? 'Save the pre-patch safety backup snapshot (Step 4) before acknowledging Diff and patching.'
      : undefined,
    steps
  };
}
