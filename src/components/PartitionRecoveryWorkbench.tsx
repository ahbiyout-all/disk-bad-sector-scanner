/**
 * @file PartitionRecoveryWorkbench.tsx
 * @brief Step 4 Interactive Partition Recovery Workbench:
 *        - Disk LBA Proportional Visual Bar with Overlap Conflict Highlighting
 *        - 4-Axis A-F Confidence Grading & Weighted-Interval Optimal Conflict Resolution
 *        - Pre-Patch LBA Backup + Sector Diff Verification + Multi-Segment Patch & Rollback
 *        - Direct Partition-Scoped Internal File Browsing Trigger
 * @license Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  FolderOpen,
  HardDrive,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench
} from 'lucide-react';
import { RecoveryUiMode } from '../types';
import {
  RealPartitionRecoveryResult,
  RecoverabilityGrade,
  RecoveredPartitionArtifact,
  formatByteSize,
  triggerBlobDownload
} from '../utils/realRecoveryEngine';
import { PartitionPatchPlan } from '../utils/partitionEnhancements';
import { getFriendlyPartitionInfo } from '../utils/recoveryDisplayLabels';

export interface PartitionRecoveryWorkbenchProps {
  en: boolean;
  uiMode?: RecoveryUiMode;
  result: RealPartitionRecoveryResult;
  canPatchImage: boolean;
  selectedPartitionIds: Set<string>;
  onTogglePartitionId: (id: string) => void;
  onSelectOptimalNonOverlapping: () => void;
  onSelectAllPartitions: (selectAll: boolean) => void;
  patchTargetScheme: 'GPT' | 'MBR';
  onChangePatchTargetScheme: (scheme: 'GPT' | 'MBR') => void;
  patchPlan: PartitionPatchPlan | null;
  backupConfirmed: boolean;
  diffAckChecked: boolean;
  onToggleDiffAck: (checked: boolean) => void;
  onDownloadBackupSnapshot: () => void;
  onApplyVerifiedPatch: () => Promise<void>;
  onRollbackPatchedImage: () => Promise<void>;
  hasSessionRollback: boolean;
  isApplyingPatch: boolean;
  onBrowsePartitionFiles: (partition: RecoveredPartitionArtifact) => void;
  readOnlyLocked?: boolean;
  onUnlockReadOnly?: () => void;
}

function getPartitionId(p: RecoveredPartitionArtifact, idx: number): string {
  return p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`;
}

function getGradeBoxStyle(grade?: RecoverabilityGrade): string {
  switch (grade) {
    case 'A':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40';
    case 'B':
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40';
    case 'C':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40';
    case 'D':
      return 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/40';
    default:
      return 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/40';
  }
}

export const PartitionRecoveryWorkbench: React.FC<PartitionRecoveryWorkbenchProps> = ({
  en,
  uiMode = 'easy',
  result,
  canPatchImage,
  selectedPartitionIds,
  onTogglePartitionId,
  onSelectOptimalNonOverlapping,
  onSelectAllPartitions,
  patchTargetScheme,
  onChangePatchTargetScheme,
  patchPlan,
  backupConfirmed,
  diffAckChecked,
  onToggleDiffAck,
  onDownloadBackupSnapshot,
  onApplyVerifiedPatch,
  onRollbackPatchedImage,
  hasSessionRollback,
  isApplyingPatch,
  onBrowsePartitionFiles,
  readOnlyLocked = false,
  onUnlockReadOnly
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'optimal' | 'conflicts'>('all');
  const [inspectedPartitionId, setInspectedPartitionId] = useState<string | null>(null);
  const [showSimpleAdvancedPatch, setShowSimpleAdvancedPatch] = useState<boolean>(false);

  const partitionsWithIds = useMemo(
    () =>
      result.partitions.map((p, idx) => ({
        partition: p,
        id: getPartitionId(p, idx)
      })),
    [result.partitions]
  );

  const totalMediaSectors = useMemo(() => {
    const maxEnd = partitionsWithIds.reduce(
      (mx, item) => Math.max(mx, item.partition.endLba + 1),
      0
    );
    return Math.max(result.totalMediaSectors || 0, maxEnd, 1);
  }, [result.totalMediaSectors, partitionsWithIds]);

  const optimalCount = useMemo(
    () => partitionsWithIds.filter(x => x.partition.recommendedSelected).length,
    [partitionsWithIds]
  );

  const conflictCount = useMemo(
    () => partitionsWithIds.filter(x => x.partition.hasOverlapConflict).length,
    [partitionsWithIds]
  );

  const filteredPartitions = useMemo(() => {
    if (filterMode === 'optimal') {
      return partitionsWithIds.filter(x => x.partition.recommendedSelected);
    }
    if (filterMode === 'conflicts') {
      return partitionsWithIds.filter(x => x.partition.hasOverlapConflict);
    }
    return partitionsWithIds;
  }, [partitionsWithIds, filterMode]);

  const selectedHasOverlap = useMemo(() => {
    const chosen = partitionsWithIds
      .filter(x => selectedPartitionIds.has(x.id))
      .map(x => x.partition);
    for (let i = 0; i < chosen.length; i++) {
      for (let j = i + 1; j < chosen.length; j++) {
        if (chosen[i].startLba <= chosen[j].endLba && chosen[j].startLba <= chosen[i].endLba) {
          return true;
        }
      }
    }
    return false;
  }, [partitionsWithIds, selectedPartitionIds]);

  const inspectedItem = useMemo(
    () => partitionsWithIds.find(x => x.id === inspectedPartitionId) || null,
    [partitionsWithIds, inspectedPartitionId]
  );

  if (uiMode === 'easy') {
    const simpleVisiblePartitions =
      filterMode === 'optimal'
        ? partitionsWithIds.filter(x => x.partition.recommendedSelected)
        : partitionsWithIds;

    return (
      <div className="space-y-3 text-xs">
        {/* Simple Drive Explorer Header */}
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2.5">
          <div className="space-y-0.5">
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>
                {en
                  ? `Found ${partitionsWithIds.length} Lost Drive Candidate(s)`
                  : `발견된 드라이브(파티션) ${partitionsWithIds.length}개`}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {en
                ? 'Click "Browse Files Inside" on any drive card below to view and recover your photos or documents.'
                : '원하는 드라이브 카드의 "이 드라이브 안의 파일 보기"를 누르면 내부의 파일을 바로 확인하고 저장할 수 있습니다.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {conflictCount > 0 && (
              <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className={`px-2.5 py-1 rounded cursor-pointer transition-colors tabular-nums ${
                    filterMode !== 'optimal'
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {en ? `All (${partitionsWithIds.length})` : `전체 (${partitionsWithIds.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('optimal')}
                  className={`px-2.5 py-1 rounded cursor-pointer transition-colors tabular-nums ${
                    filterMode === 'optimal'
                      ? 'bg-emerald-600 text-white font-semibold'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {en ? `Recommended (${optimalCount})` : `추천 드라이브만 (${optimalCount})`}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onSelectOptimalNonOverlapping}
              className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{en ? 'Auto-Pick Safe Drives' : '추천 드라이브 자동 선택'}</span>
            </button>
          </div>
        </div>

        {/* BitLocker / LUKS Encrypted Volume Notice */}
        {result.encryptedVolumes && result.encryptedVolumes.length > 0 && (
          <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 flex items-start gap-2.5 text-xs">
            <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="font-bold text-amber-800 dark:text-amber-300">
                {en
                  ? `Password-Protected Drive Detected (${result.encryptedVolumes.map(v => v.kind).join(', ')})`
                  : `암호로 잠긴 드라이브가 감지됨 (${result.encryptedVolumes.map(v => v.kind).join(', ')})`}
              </div>
              <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                {en
                  ? 'Unlock this drive with your recovery key or passphrase above to see files inside.'
                  : '위 안내의 "복구 키·암호로 잠금 해제" 버튼을 눌러 잠금을 풀면 내부 파일을 열람할 수 있습니다.'}
              </p>
            </div>
          </div>
        )}

        {/* Windows "This PC" Style Drive Cards Grid */}
        {simpleVisiblePartitions.length === 0 ? (
          <div className="p-8 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] text-center space-y-2">
            <HardDrive className="w-9 h-9 mx-auto text-slate-300 dark:text-slate-700" />
            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              {en ? 'No lost drive candidates found' : '조건에 맞는 드라이브가 없습니다'}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {en
                ? 'Try switching to Expert mode or running a deeper scan in Step 3.'
                : '전체 보기 전환 또는 3단계에서 정밀 스캔으로 다시 탐색해 보세요.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {simpleVisiblePartitions.map(({ partition: p, id }) => {
              const info = getFriendlyPartitionInfo(p, en);
              const isSelected = selectedPartitionIds.has(id);
              const isInspected = inspectedPartitionId === id;
              const barPct =
                p.grade === 'A'
                  ? 96
                  : p.grade === 'B'
                  ? 82
                  : p.grade === 'C'
                  ? 58
                  : p.grade === 'D'
                  ? 34
                  : 18;
              const barColorClass = p.hasOverlapConflict
                ? 'bg-amber-500'
                : p.grade === 'A' || p.grade === 'B'
                ? 'bg-blue-600'
                : p.grade === 'C'
                ? 'bg-amber-500'
                : 'bg-red-500';

              return (
                <div
                  key={id}
                  className={`p-3.5 rounded-md border transition-colors flex flex-col justify-between gap-3 ${
                    isSelected
                      ? 'border-blue-500/70 bg-blue-50/30 dark:bg-blue-500/[0.06]'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322]'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="w-10 h-10 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] flex items-center justify-center shrink-0">
                          <HardDrive className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                            {info.displayTitle}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {info.friendlyFormat}
                          </div>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
                          {p.sizeFormatted}
                        </div>
                        <div className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${info.healthTextClass}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${info.healthDotClass}`} />
                          <span>{info.healthLabel}</span>
                        </div>
                      </div>
                    </div>

                    {/* Windows-style capacity/health bar */}
                    <div className="h-1.5 w-full rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded ${barColorClass}`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {info.healthDescription}
                    </p>
                  </div>

                  <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onTogglePartitionId(id)}
                        className="rounded border-slate-300 text-blue-600 cursor-pointer"
                      />
                      <span>{en ? 'Include in drive restore' : '드라이브 복원에 포함'}</span>
                    </label>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setInspectedPartitionId(prev => (prev === id ? null : id))
                        }
                        className={`px-2 py-1.5 rounded border text-xs font-medium cursor-pointer inline-flex items-center gap-1 ${
                          isInspected
                            ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{en ? 'Details' : '세부 정보'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onBrowsePartitionFiles(p)}
                        className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>{en ? 'Browse Files Inside' : '이 드라이브 안의 파일 보기'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Selected Partition Technical Drawer (only if user clicked Details) */}
        {inspectedItem && (
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                #{inspectedItem.partition.index} {inspectedItem.partition.filesystem} ·{' '}
                <span className="font-mono text-[11px] text-slate-500">
                  LBA {inspectedItem.partition.startLba.toLocaleString()}~
                  {inspectedItem.partition.endLba.toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPartitionId(null)}
                className="px-2 py-1 rounded text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
              >
                {en ? 'Close' : '닫기'}
              </button>
            </div>
            {inspectedItem.partition.gradeBreakdown && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] tabular-nums">
                <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[10px]">{en ? 'Table / CRC32' : '테이블 · CRC32'}</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {inspectedItem.partition.gradeBreakdown.tableIntegrity} / 25
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[10px]">{en ? 'Boot / Superblock' : 'VBR · 슈퍼블록'}</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {inspectedItem.partition.gradeBreakdown.bootOrSuperblock} / 25
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[10px]">{en ? '4K Align & Bounds' : '4K 정렬 · 범위'}</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {inspectedItem.partition.gradeBreakdown.alignmentAndBounds} / 25
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[10px]">{en ? 'Root Metadata' : '루트 메타 검증'}</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {inspectedItem.partition.gradeBreakdown.fsRootAccessibility} / 25
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Simplified Partition Table Restore Card + Collapsible Technical Diff */}
        <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5 text-sm">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>
                  {en ? 'Restore Selected Drive Layout' : '선택한 드라이브 구조 안전하게 되살리기'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {en
                  ? 'Save a backup copy first, then apply the restored drive table safely. (Browsing files above does not change your disk.)'
                  : '먼저 백업을 저장한 뒤 체크한 드라이브 구조를 복원할 수 있습니다. (단순히 내부 파일만 꺼내 보실 때는 변경이 필요 없습니다.)'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowSimpleAdvancedPatch(prev => !prev)}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>
                {en
                  ? 'Technical Details (LBA · Sector Diff)'
                  : '상세 기술 정보 보기 (LBA · 섹터 Diff)'}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${
                  showSimpleAdvancedPatch ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>

          {selectedHasOverlap && (
            <div className="p-2.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {en
                    ? 'Two selected drives overlap the same space. Pick only one or auto-select recommended drives.'
                    : '선택한 드라이브 중 영역이 서로 겹치는 항목이 있습니다. 하나만 고르거나 자동 선택을 눌러 주세요.'}
                </span>
              </span>
              <button
                type="button"
                onClick={onSelectOptimalNonOverlapping}
                className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                {en ? 'Auto-Pick Safe Drives' : '겹치지 않게 자동 선택'}
              </button>
            </div>
          )}

          {patchPlan && patchPlan.diffRows.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs text-slate-700 dark:text-slate-200 font-medium">
                <input
                  type="checkbox"
                  checked={backupConfirmed || diffAckChecked}
                  onChange={e => onToggleDiffAck(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600"
                />
                <span>
                  {en
                    ? 'I understand this updates the drive partition layout'
                    : '드라이브 구조 복원 내용을 확인했습니다'}
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onDownloadBackupSnapshot}
                  className="px-3 py-1.5 rounded border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {backupConfirmed
                      ? en ? '1. Backup Saved ✓' : '1. 복구 전 백업 저장됨 ✓'
                      : en ? '1. Save Safety Backup' : '1. 복구 전 안전 백업 저장'}
                  </span>
                </button>

                {readOnlyLocked ? (
                  <span className="inline-flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 font-semibold">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>{en ? 'Read-Only Protection On' : '읽기 전용 보호 켜짐'}</span>
                    {onUnlockReadOnly && (
                      <button
                        type="button"
                        onClick={onUnlockReadOnly}
                        className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer"
                      >
                        {en ? 'Allow Write' : '보호 해제'}
                      </button>
                    )}
                  </span>
                ) : canPatchImage ? (
                  <button
                    type="button"
                    disabled={
                      isApplyingPatch ||
                      selectedPartitionIds.size === 0 ||
                      selectedHasOverlap ||
                      (!backupConfirmed && !diffAckChecked)
                    }
                    onClick={() => void onApplyVerifiedPatch()}
                    className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>
                      {isApplyingPatch
                        ? en ? 'Restoring...' : '복원 적용 중...'
                        : en ? '2. Restore Drive Layout' : '2. 드라이브 구조 복원 적용'}
                    </span>
                  </button>
                ) : (
                  <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
                    {en
                      ? 'Direct drive write is protected; recover files using "Browse Files Inside" above.'
                      : '실제 디스크 보호를 위해 쓰기가 차단되어 있습니다. 위 "이 드라이브 안의 파일 보기"로 파일을 안전하게 저장하세요.'}
                  </span>
                )}

                {hasSessionRollback && canPatchImage && !readOnlyLocked && (
                  <button
                    type="button"
                    disabled={isApplyingPatch}
                    onClick={() => void onRollbackPatchedImage()}
                    className="px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-xs font-bold cursor-pointer inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{en ? 'Undo Restore' : '되돌리기'}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {showSimpleAdvancedPatch && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2 text-[11px] font-mono text-slate-600 dark:text-slate-300">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {result.scheme} · {result.sectorSize} B/sec ·{' '}
                  {totalMediaSectors.toLocaleString()} LBA · GPT {patchTargetScheme}
                </span>
                <div className="inline-flex items-center gap-1.5 font-sans">
                  <button
                    type="button"
                    onClick={() => onChangePatchTargetScheme('GPT')}
                    className={`px-2 py-0.5 rounded border cursor-pointer ${
                      patchTargetScheme === 'GPT'
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    GPT
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangePatchTargetScheme('MBR')}
                    className={`px-2 py-0.5 rounded border cursor-pointer ${
                      patchTargetScheme === 'MBR'
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    MBR
                  </button>
                </div>
              </div>
              {patchPlan && patchPlan.diffRows.length > 0 && (
                <div className="space-y-1">
                  {patchPlan.diffRows.map(row => (
                    <div key={row.region} className="p-1.5 rounded bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800">
                      <div className="font-semibold">
                        {row.region} ({row.lbaRange}) — {row.beforeSummary} → {row.afterSummary}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 text-xs">
      {/* 1. Table & CRC32 Diagnostic Strip (Zero-Pill clean typographic metadata) */}
      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
          <span className="font-bold text-slate-900 dark:text-slate-100">
            {result.scheme} · {result.sectorSize} B/sec
          </span>
          <span aria-hidden="true" className="text-slate-400">·</span>
          <span className={result.mbrSignatureValid ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
            MBR 0x55AA: {result.mbrSignatureValid ? 'OK' : 'Invalid'}
          </span>
          {result.scheme === 'GPT' && (
            <>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span className={result.gptHeaderCrcValid && result.gptEntriesCrcValid !== false ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                Primary GPT CRC: {result.gptHeaderCrcValid ? 'Hdr OK' : 'Hdr BAD'} / {result.gptEntriesCrcValid === false ? 'Arr BAD' : 'Arr OK'}
              </span>
            </>
          )}
          <span aria-hidden="true" className="text-slate-400">·</span>
          <span className={result.backupGptVerified ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'}>
            Backup GPT: {result.backupGptVerified
              ? `Valid (${result.backupGptHeaderCrcValid ? 'Hdr OK' : 'Hdr WARN'}${
                  (result.backupGptRecoveredCount ?? 0) > 0
                    ? ` · ${result.backupGptRecoveredCount} Restored`
                    : ''
                })`
              : 'Not Found'}
          </span>
          {conflictCount > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                {en ? `LBA Overlaps: ${conflictCount}` : `LBA 중첩 후보: ${conflictCount}건`}
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              triggerBlobDownload(
                result.rawHeaderTableBytes,
                `Primary_LBA0_33_${Date.now()}.bin`
              )
            }
            className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Download className="w-3 h-3" />
            <span>{en ? 'Primary LBA 0..33 (.bin)' : 'LBA 0..33 백업 (.bin)'}</span>
          </button>
          {result.rawBackupGptBytes && result.rawBackupGptBytes.length > 0 && (
            <button
              type="button"
              onClick={() =>
                triggerBlobDownload(
                  result.rawBackupGptBytes!,
                  `BackupGPT_Tail_${Date.now()}.bin`
                )
              }
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Download className="w-3 h-3" />
              <span>{en ? 'Backup GPT Tail (.bin)' : 'Backup GPT 백업 (.bin)'}</span>
            </button>
          )}
        </div>
      </div>

      {/* 1b. BitLocker / LUKS Encrypted Volume Notice */}
      {result.encryptedVolumes && result.encryptedVolumes.length > 0 && (
        <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 flex items-start gap-2.5 text-xs">
          <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <div className="font-bold text-amber-800 dark:text-amber-300">
              {en
                ? `Encrypted Volume Signature Detected (${result.encryptedVolumes.map(v => v.kind).join(', ')})`
                : `암호화된 볼륨 시그니처 감지 (${result.encryptedVolumes.map(v => v.kind).join(', ')})`}
            </div>
            <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
              {en
                ? 'Raw NTFS $MFT or file entries cannot be decoded until decrypted with your BitLocker recovery key (or LUKS passphrase). You can still safely clone raw sectors with ddrescue or inspect partition headers.'
                : '암호화된 볼륨은 BitLocker 복구 키 또는 LUKS 암호로 잠금을 해제하기 전까지 $MFT 및 파일 목록을 직접 해독할 수 없습니다. 원본 보존을 위해 ddrescue 클로닝이나 헤더 검사만 수행하세요.'}
            </p>
            <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-amber-800 dark:text-amber-300 tabular-nums pt-0.5">
              {result.encryptedVolumes.map((ev, i) => (
                <span key={`${ev.kind}-${ev.startLba}-${i}`}>
                  [{ev.kind}] LBA {ev.startLba.toLocaleString()}~{ev.endLba.toLocaleString()} ({ev.note})
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 2. Proportional Disk LBA Visual Map Bar */}
      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>{en ? 'Disk LBA Map & Overlap Inspector' : '디스크 LBA 레이아웃 및 중첩 충돌 맵'}</span>
          </div>
          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            0 ~ {totalMediaSectors.toLocaleString()} LBA · {formatByteSize(totalMediaSectors * result.sectorSize)}
          </div>
        </div>

        <div className="relative h-10 w-full rounded border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-[#080C15] overflow-hidden">
          {partitionsWithIds.map(({ partition: p, id }) => {
            const leftPct = Math.max(0, Math.min(99, (p.startLba / totalMediaSectors) * 100));
            const rawWidthPct = (Math.max(1, p.sectorCount) / totalMediaSectors) * 100;
            const widthPct = Math.max(1.5, Math.min(100 - leftPct, rawWidthPct));
            const isSelected = selectedPartitionIds.has(id);
            const isInspected = inspectedPartitionId === id;

            let toneClass =
              'bg-slate-400/25 border-slate-500/50 text-slate-700 dark:text-slate-300 hover:bg-slate-400/40';
            if (p.hasOverlapConflict && !isSelected) {
              toneClass =
                'bg-amber-500/20 border-amber-500/70 text-amber-800 dark:text-amber-300 hover:bg-amber-500/30';
            } else if (isSelected && p.hasOverlapConflict && selectedHasOverlap) {
              toneClass =
                'bg-amber-500/35 border-amber-500 text-amber-950 dark:text-amber-100';
            } else if (isSelected) {
              toneClass =
                p.grade === 'A' || p.grade === 'B'
                  ? 'bg-emerald-500/30 border-emerald-500 text-emerald-950 dark:text-emerald-100 hover:bg-emerald-500/40'
                  : 'bg-blue-500/30 border-blue-500 text-blue-950 dark:text-blue-100 hover:bg-blue-500/40';
            }

            return (
              <button
                key={id}
                type="button"
                onClick={() => setInspectedPartitionId(prev => (prev === id ? null : id))}
                title={`#${p.index} ${p.filesystem} | LBA ${p.startLba.toLocaleString()}~${p.endLba.toLocaleString()} (${p.sizeFormatted}) | Grade ${p.grade || 'C'} (${p.confidenceScore ?? 0}점)`}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                className={`absolute top-1 bottom-1 border rounded-xs px-1 flex items-center justify-center overflow-hidden text-[10px] font-mono font-bold tabular-nums cursor-pointer transition-colors ${toneClass} ${
                  isInspected ? 'ring-2 ring-blue-500 z-20' : isSelected ? 'z-10' : 'z-0'
                }`}
              >
                <span className="truncate">
                  #{p.index} {p.filesystem.split(' ')[0]} [{p.grade || 'C'}]
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <span>
            {en
              ? 'Selected for rebuild'
              : '테이블 재구성 선택됨'} ·{' '}
            <strong className="text-emerald-600 dark:text-emerald-400">
              {en ? 'Green/Blue = Active' : '초록/파랑 = 선택 포함'}
            </strong>{' '}
            ·{' '}
            <strong className="text-amber-600 dark:text-amber-400">
              {en ? 'Amber = LBA Overlap Conflict' : '주황 = LBA 중첩 충돌'}
            </strong>{' '}
            · {en ? 'Click any block to inspect VBR/Superblock' : '블록을 클릭하면 VBR/슈퍼블록 상세를 볼 수 있습니다'}
          </span>
        </div>
      </div>

      {/* 3. Conflict Resolution & Filter Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16] text-xs font-semibold">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterMode === 'all'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {en ? `All (${partitionsWithIds.length})` : `전체 후보 (${partitionsWithIds.length})`}
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('optimal')}
            className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterMode === 'optimal'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10'
            }`}
          >
            {en ? `Non-Overlapping Optimal (${optimalCount})` : `비충돌 최적 조합 (${optimalCount})`}
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('conflicts')}
            className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filterMode === 'conflicts'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-amber-700 dark:text-amber-400 hover:bg-amber-500/10'
            }`}
          >
            {en ? `Conflicts (${conflictCount})` : `중첩 충돌 (${conflictCount})`}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSelectOptimalNonOverlapping}
            className="px-2.5 py-1 rounded border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <CheckCircle2 className="w-3 h-3" />
            <span>{en ? 'Auto-Resolve Overlaps (Optimal)' : '충돌 없는 최적 조합 자동 선택'}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onSelectAllPartitions(selectedPartitionIds.size < partitionsWithIds.length)
            }
            className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            {selectedPartitionIds.size < partitionsWithIds.length
              ? en ? 'Select All' : '전체 선택'
              : en ? 'Clear Selection' : '선택 해제'}
          </button>
        </div>
      </div>

      {/* 4. Interactive Partition Candidates Grid */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-[#0D1322]">
        <div className="max-h-60 overflow-y-auto overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 dark:bg-[#0B101D] text-slate-500 dark:text-slate-400 sticky top-0 z-10 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="p-2 w-8 text-center">{en ? 'Use' : '포함'}</th>
                <th className="p-2 w-16">{en ? 'Grade' : '등급'}</th>
                <th className="p-2">{en ? 'Filesystem / Label' : '파일시스템 · 라벨'}</th>
                <th className="p-2">{en ? 'Discovery Sources' : '탐지 출처'}</th>
                <th className="p-2 text-right">{en ? 'Start ~ End LBA' : 'LBA 범위'}</th>
                <th className="p-2 text-right">{en ? 'Size' : '용량'}</th>
                <th className="p-2">{en ? 'Integrity & Conflict' : '정합성 · 충돌'}</th>
                <th className="p-2 text-right">{en ? 'Actions' : '작업'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredPartitions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6 text-center text-slate-500 dark:text-slate-400">
                    {filterMode === 'conflicts'
                      ? en
                        ? 'No overlapping LBA partition conflicts detected.'
                        : '서로 LBA 범위가 겹치는 충돌 후보가 없습니다.'
                      : en
                      ? 'No partition signatures discovered. Try switching Scan Depth to Deep / Forensic in Step 3.'
                      : '식별된 파티션이 없습니다. 3단계에서 정밀 섹터 경계 스캔으로 다시 탐색해 보세요.'}
                  </td>
                </tr>
              ) : (
                filteredPartitions.map(({ partition: p, id }) => {
                  const isSelected = selectedPartitionIds.has(id);
                  const isInspected = inspectedPartitionId === id;
                  const bd = p.gradeBreakdown;
                  const scoreTooltip = bd
                    ? `Table/CRC ${bd.tableIntegrity}/25 · Boot/SB ${bd.bootOrSuperblock}/25 · Align/Bounds ${bd.alignmentAndBounds}/25 · Root ${bd.fsRootAccessibility}/25`
                    : `${p.confidenceScore ?? 0}/100`;

                  return (
                    <tr
                      key={id}
                      className={`transition-colors ${
                        isInspected
                          ? 'bg-blue-500/10'
                          : isSelected
                          ? 'bg-emerald-500/5 hover:bg-emerald-500/10'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                      }`}
                    >
                      <td className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => onTogglePartitionId(id)}
                          className="rounded border-slate-300 text-blue-600 cursor-pointer"
                        />
                      </td>
                      <td className="p-2" title={scoreTooltip}>
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${getGradeBoxStyle(
                            p.grade
                          )}`}
                        >
                          <span>{p.grade || 'C'}</span>
                          <span className="opacity-75 text-[10px]">{p.confidenceScore ?? 60}</span>
                        </span>
                      </td>
                      <td className="p-2">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          #{p.index} {p.filesystem}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                          {p.volumeLabel ? `${p.volumeLabel} · ` : ''}
                          {p.typeName}
                        </div>
                      </td>
                      <td className="p-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {(p.discoverySources && p.discoverySources.length > 0
                          ? p.discoverySources
                          : [p.scheme]
                        ).join(' · ')}
                      </td>
                      <td className="p-2 text-right font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {p.startLba.toLocaleString()}~{p.endLba.toLocaleString()}
                      </td>
                      <td className="p-2 text-right font-mono text-[11px] tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {p.sizeFormatted}
                      </td>
                      <td className="p-2 text-[11px]">
                        <div className="text-slate-700 dark:text-slate-300">
                          {p.is4kAligned ? '4K 정렬' : '비정렬'} ·{' '}
                          <span
                            className={
                              p.vbrValid || p.superblockVerified || p.backupVbrVerified
                                ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                : 'text-slate-500'
                            }
                          >
                            {p.status}
                          </span>
                        </div>
                        {p.hasOverlapConflict && (
                          <div className="text-amber-600 dark:text-amber-400 font-semibold">
                            {en ? 'LBA overlap conflict' : 'LBA 구간 중첩 충돌'}
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onBrowsePartitionFiles(p)}
                            className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            title={
                              en
                                ? 'Scan & browse deleted/existing files inside this partition'
                                : '이 파티션 LBA 구간 내부의 파일을 즉시 탐색합니다'
                            }
                          >
                            <FolderOpen className="w-3 h-3" />
                            <span>{en ? 'Browse Files' : '내부 파일 탐색'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setInspectedPartitionId(prev => (prev === id ? null : id))
                            }
                            className={`px-2 py-1 rounded border text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                              isInspected
                                ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                                : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <Eye className="w-3 h-3" />
                            <span>Hex</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 5. Selected Partition 4-Axis Score & VBR/Superblock Hex Inspector */}
      {inspectedItem && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              #{inspectedItem.partition.index} {inspectedItem.partition.filesystem} ·{' '}
              <span className="font-mono text-[11px] text-slate-500">
                LBA {inspectedItem.partition.startLba.toLocaleString()}~{inspectedItem.partition.endLba.toLocaleString()}
                {inspectedItem.partition.partitionGuid
                  ? ` · GUID ${inspectedItem.partition.partitionGuid}`
                  : ''}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {inspectedItem.partition.headerBytes && inspectedItem.partition.headerBytes.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    triggerBlobDownload(
                      inspectedItem.partition.headerBytes!,
                      `Partition_${inspectedItem.partition.index}_LBA${inspectedItem.partition.startLba}_Header.bin`
                    )
                  }
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3 h-3" />
                  <span>{en ? 'Save Header (.bin)' : '부트/슈퍼블록(.bin) 저장'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setInspectedPartitionId(null)}
                className="px-2 py-1 rounded text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
              >
                {en ? 'Close' : '닫기'}
              </button>
            </div>
          </div>

          {inspectedItem.partition.gradeBreakdown && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] tabular-nums">
              <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 text-[10px]">{en ? 'Table / CRC32' : '테이블 · CRC32'}</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {inspectedItem.partition.gradeBreakdown.tableIntegrity} / 25
                </div>
              </div>
              <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 text-[10px]">{en ? 'Boot / Superblock' : 'VBR · 슈퍼블록'}</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {inspectedItem.partition.gradeBreakdown.bootOrSuperblock} / 25
                </div>
              </div>
              <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 text-[10px]">{en ? '4K Align & Bounds' : '4K 정렬 · LBA 범위'}</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {inspectedItem.partition.gradeBreakdown.alignmentAndBounds} / 25
                </div>
              </div>
              <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 text-[10px]">{en ? 'Root / Metadata' : '루트 메타 검증'}</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {inspectedItem.partition.gradeBreakdown.fsRootAccessibility} / 25
                </div>
              </div>
            </div>
          )}

          {inspectedItem.partition.headerBytes && inspectedItem.partition.headerBytes.length > 0 && (
            <div className="p-2 rounded bg-slate-900 text-emerald-400 font-mono text-[10px] leading-snug max-h-36 overflow-y-auto overflow-x-auto tabular-nums">
              {Array.from(
                { length: Math.min(24, Math.ceil(inspectedItem.partition.headerBytes.length / 16)) },
                (_, row) => {
                  const off = row * 16;
                  const slice: number[] = Array.from(
                    inspectedItem.partition.headerBytes!.subarray(off, off + 16),
                    (val) => Number(val)
                  );
                  const hexCols = slice
                    .map((b: number) => b.toString(16).toUpperCase().padStart(2, '0'))
                    .join(' ')
                    .padEnd(47, ' ');
                  const ascii = slice
                    .map((b: number) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
                    .join('');
                  return (
                    <div key={off} className="whitespace-pre">
                      {`${off.toString(16).toUpperCase().padStart(4, '0')}  ${hexCols}  |${ascii}|`}
                    </div>
                  );
                }
              )}
            </div>
          )}
        </div>
      )}

      {/* 6. Pre-Patch LBA Backup + Sector Diff Simulation + Safe Patch Panel */}
      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                {en
                  ? 'Partition Table Reconstruction, Pre-Patch Backup & Sector Diff Verification'
                  : '파티션 테이블 재구성 · 적용 전 원본 백업 & 섹터 Diff 안전 검증'}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {en
                ? 'Automatically recalculates GPT Header/Entries IEEE 802.3 CRC32 or MBR entries and verifies read-back integrity.'
                : '선택한 파티션 조합으로 GPT 헤더·엔트리 IEEE 802.3 CRC32를 자동 재계산하거나 MBR 테이블을 생성해 변경점을 검증합니다.'}
            </div>
          </div>

          <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16] text-xs font-semibold shrink-0">
            <button
              type="button"
              onClick={() => onChangePatchTargetScheme('GPT')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                patchTargetScheme === 'GPT'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {en ? 'GPT (Primary + Backup CRC32)' : 'GPT 복원 (CRC32 재계산)'}
            </button>
            <button
              type="button"
              onClick={() => onChangePatchTargetScheme('MBR')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                patchTargetScheme === 'MBR'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {en ? 'Legacy MBR (Max 4)' : 'MBR (최대 4개)'}
            </button>
          </div>
        </div>

        {selectedHasOverlap && (
          <div className="p-2 rounded border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2 text-[11px] font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {en
                  ? 'Selected partitions have overlapping LBA bounds. Resolve conflicts before applying a table patch.'
                  : '현재 체크된 파티션 중에 LBA 구간이 겹치는 항목이 있습니다. 패치 전 충돌을 해소해 주세요.'}
              </span>
            </span>
            <button
              type="button"
              onClick={onSelectOptimalNonOverlapping}
              className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              {en ? 'Auto-Fix Overlaps' : '충돌 자동 해소'}
            </button>
          </div>
        )}

        {patchPlan && patchPlan.diffRows.length > 0 ? (
          <div className="space-y-2">
            <div className="border border-slate-200 dark:border-slate-800 rounded overflow-hidden">
              <table className="w-full text-left text-[11px] font-mono border-collapse">
                <thead className="bg-slate-100 dark:bg-[#0B101D] text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="p-1.5">{en ? 'Region' : '대상 영역'}</th>
                    <th className="p-1.5">{en ? 'Change Summary' : '변경 요약'}</th>
                    <th className="p-1.5">{en ? 'Before -> After Hex' : '변경 전 -> 후 비교'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {patchPlan.diffRows.map(row => (
                    <tr key={row.region} className={row.hasChanges ? 'bg-blue-500/5' : ''}>
                      <td className="p-1.5 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        <div>{row.region}</div>
                        <div className="text-[10px] text-slate-500">{row.lbaRange}</div>
                      </td>
                      <td className="p-1.5 font-sans text-slate-700 dark:text-slate-300">
                        <div className="font-semibold">{row.description}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {row.beforeSummary} → <span className="text-emerald-600 dark:text-emerald-400">{row.afterSummary}</span>
                        </div>
                      </td>
                      <td className="p-1.5 text-[10px] tabular-nums">
                        <div className="text-slate-400 truncate max-w-[260px]">
                          - {row.beforeHexSnippet}
                        </div>
                        <div className="text-emerald-600 dark:text-emerald-400 truncate max-w-[260px]">
                          + {row.afterHexSnippet}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {en ? 'Diff:' : '변경 바이트:'} <strong>{patchPlan.totalChangedBytes.toLocaleString()} B</strong>
                  {patchPlan.gptHeaderCrc32Hex && ` · Hdr CRC ${patchPlan.gptHeaderCrc32Hex}`}
                </span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-200 font-semibold">
                  <input
                    type="checkbox"
                    checked={backupConfirmed || diffAckChecked}
                    onChange={e => onToggleDiffAck(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>
                    {en
                      ? 'Backup & sector diff verified'
                      : '원본 백업 및 섹터 Diff 변경점 확인 완료'}
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onDownloadBackupSnapshot}
                  className="px-3 py-1.5 rounded border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {backupConfirmed
                      ? en ? '1. Rollback Backup Saved ✓' : '1. 원본 LBA 백업 저장됨 ✓'
                      : en ? '1. Save Rollback Backup (.json)' : '1. 적용 전 원본 LBA 백업 저장'}
                  </span>
                </button>

                {readOnlyLocked ? (
                  <span className="inline-flex items-center gap-2 text-[11px] text-amber-700 dark:text-amber-300 font-semibold">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {en
                        ? 'Read-Only Forensic Lock active (table write blocked).'
                        : '읽기 전용 잠금 활성 (패치·롤백 쓰기 차단됨)'}
                    </span>
                    {onUnlockReadOnly && (
                      <button
                        type="button"
                        onClick={onUnlockReadOnly}
                        className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {en ? 'Unlock' : '잠금 해제'}
                      </button>
                    )}
                  </span>
                ) : canPatchImage ? (
                  <button
                    type="button"
                    disabled={
                      isApplyingPatch ||
                      selectedPartitionIds.size === 0 ||
                      selectedHasOverlap ||
                      (!backupConfirmed && !diffAckChecked)
                    }
                    onClick={() => void onApplyVerifiedPatch()}
                    className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>
                      {isApplyingPatch
                        ? en ? 'Applying & Verifying...' : '패치 및 CRC 검증 중...'
                        : en ? '2. Apply Verified Patch to Image' : '2. 검증된 안전 패치 적용'}
                    </span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 font-semibold">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {en
                        ? 'Physical drive direct write blocked; mount .img/.dd to apply patch.'
                        : '물리 드라이브 직접 덮어쓰기 보호 중 (이미지 파일 마운트 시 적용 가능)'}
                    </span>
                  </span>
                )}

                {hasSessionRollback && canPatchImage && !readOnlyLocked && (
                  <button
                    type="button"
                    disabled={isApplyingPatch}
                    onClick={() => void onRollbackPatchedImage()}
                    className="px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{en ? 'Rollback Patch' : '패치 전 상태로 롤백'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] text-[11px] text-slate-500 dark:text-slate-400">
            {en
              ? 'Select one or more non-overlapping partitions above to generate a live GPT/MBR sector Diff plan.'
              : '위 테이블에서 1개 이상의 파티션을 체크하면 GPT/MBR 재구성 섹터 Diff가 실시간으로 계산됩니다.'}
          </div>
        )}
      </div>
    </div>
  );
};
