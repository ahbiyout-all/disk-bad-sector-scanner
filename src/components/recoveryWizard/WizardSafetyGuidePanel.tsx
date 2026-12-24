/**
 * @file WizardSafetyGuidePanel.tsx
 * @brief Interactive step-by-step safety guidance card for Safe Partition Table Recovery
 *        and Safe Sector Remapping & Zero-Fill inside the Recovery Wizard modal.
 * @license Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Download,
  Lock,
  ShieldCheck,
  Unlock
} from 'lucide-react';
import type { RecoveryToolTab } from '../../types';
import {
  evaluatePartitionRecoveryPlaybook,
  evaluateSectorRemapPlaybook,
  PartitionRecoveryPlaybookInput,
  PlaybookStepStatus,
  SafetyPlaybookTrack,
  summarizeBadSectorRanges
} from '../../utils/wizardSafetyPlaybooks';
import { ModalNoticeBanner } from '../shared/ModalNoticeBanner';

export interface WizardSafetyGuidePanelProps {
  en: boolean;
  initialTrack?: SafetyPlaybookTrack;
  allowTrackSwitch?: boolean;
  defaultExpanded?: boolean;
  badSectorRanges?: ReadonlyArray<{ startLba: number; endLba: number }>;
  readOnlyLocked: boolean;
  onUnlockReadOnly?: () => void;
  onOpenWorkbenchTool?: (tool: RecoveryToolTab) => void;
  partitionState?: Omit<PartitionRecoveryPlaybookInput, 'readOnlyLocked' | 'checkedStepIds'>;
  onDownloadPartitionBackupSnapshot?: () => void;
}

const STATUS_META: Record<
  PlaybookStepStatus,
  { ko: string; en: string; textCls: string; iconCls: string }
> = {
  done: {
    ko: '완료',
    en: 'Done',
    textCls: 'text-emerald-700 dark:text-emerald-400',
    iconCls: 'text-emerald-600 dark:text-emerald-400'
  },
  active: {
    ko: '다음 단계',
    en: 'Next',
    textCls: 'text-blue-700 dark:text-blue-400',
    iconCls: 'text-blue-600 dark:text-blue-400'
  },
  warning: {
    ko: '주의 필요',
    en: 'Attention',
    textCls: 'text-amber-700 dark:text-amber-400',
    iconCls: 'text-amber-600 dark:text-amber-400'
  },
  pending: {
    ko: '대기',
    en: 'Pending',
    textCls: 'text-slate-500 dark:text-slate-400',
    iconCls: 'text-slate-400 dark:text-slate-600'
  }
};

function renderStepIcon(status: PlaybookStepStatus, className: string) {
  switch (status) {
    case 'done':
      return <CheckCircle2 className={className} />;
    case 'warning':
      return <AlertTriangle className={className} />;
    case 'active':
    case 'pending':
    default:
      return <Circle className={className} />;
  }
}

export const WizardSafetyGuidePanel: React.FC<WizardSafetyGuidePanelProps> = ({
  en,
  initialTrack = 'partition_recovery',
  allowTrackSwitch = true,
  defaultExpanded = true,
  badSectorRanges = [],
  readOnlyLocked,
  onUnlockReadOnly,
  onOpenWorkbenchTool,
  partitionState,
  onDownloadPartitionBackupSnapshot
}) => {
  const [activeTrack, setActiveTrack] = useState<SafetyPlaybookTrack>(initialTrack);
  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());

  const badSummary = useMemo(
    () => summarizeBadSectorRanges(badSectorRanges),
    [badSectorRanges]
  );

  const toggleManualCheck = (stepId: string) => {
    setCheckedIds(prev => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  };

  const evaluation = useMemo(() => {
    if (activeTrack === 'sector_remap') {
      return evaluateSectorRemapPlaybook({
        badSectorRanges,
        readOnlyLocked,
        checkedStepIds: checkedIds
      });
    }
    return evaluatePartitionRecoveryPlaybook({
      readOnlyLocked,
      canPatchImage: partitionState?.canPatchImage ?? false,
      hasScannedPartitions: partitionState?.hasScannedPartitions ?? false,
      candidateCount: partitionState?.candidateCount ?? 0,
      selectedCount: partitionState?.selectedCount ?? 0,
      hasOverlapConflict: partitionState?.hasOverlapConflict ?? false,
      backupConfirmed: partitionState?.backupConfirmed ?? false,
      diffAckChecked: partitionState?.diffAckChecked ?? false,
      hasSessionRollback: partitionState?.hasSessionRollback ?? false,
      checkedStepIds: checkedIds
    });
  }, [activeTrack, badSectorRanges, readOnlyLocked, checkedIds, partitionState]);

  return (
    <section
      aria-label={en ? evaluation.titleEn : evaluation.titleKo}
      className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden text-xs"
    >
      {/* Header Bar */}
      <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-[#090D16] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {en ? evaluation.titleEn : evaluation.titleKo}
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
                {evaluation.completedCount}/{evaluation.totalSteps} {en ? 'steps' : '단계'}
              </span>
              {badSummary.rangeCount > 0 && activeTrack === 'sector_remap' && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="font-mono tabular-nums text-[11px] text-amber-700 dark:text-amber-400">
                    {badSummary.rangeCount} {en ? 'bad range(s)' : '불량 구간'}
                  </span>
                </>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {en ? evaluation.summaryEn : evaluation.summaryKo}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {allowTrackSwitch && (
            <div
              role="group"
              aria-label={en ? 'Safety playbook track' : '안전 가이드 주제 선택'}
              className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900"
            >
              <button
                type="button"
                aria-pressed={activeTrack === 'partition_recovery'}
                onClick={() => {
                  setActiveTrack('partition_recovery');
                  setExpanded(true);
                }}
                className={`h-6 px-2.5 rounded text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  activeTrack === 'partition_recovery'
                    ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {en ? 'Partition Recovery' : '파티션 복구'}
              </button>
              <button
                type="button"
                aria-pressed={activeTrack === 'sector_remap'}
                onClick={() => {
                  setActiveTrack('sector_remap');
                  setExpanded(true);
                }}
                className={`h-6 px-2.5 rounded text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  activeTrack === 'sector_remap'
                    ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {en ? 'Sector Remapping' : '섹터 재매핑'}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setExpanded(prev => !prev)}
            className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <span>{expanded ? (en ? 'Hide' : '접기') : (en ? 'Show Guide' : '가이드 펼치기')}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Slim Hairline Progress Track */}
      <div className="h-1 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div
          className={`h-full transition-all duration-150 ${
            evaluation.hasBlockingWarning
              ? 'bg-amber-500'
              : evaluation.progressPct === 100
              ? 'bg-emerald-600'
              : 'bg-blue-600'
          }`}
          style={{ width: `${evaluation.progressPct}%` }}
        />
      </div>

      {expanded && (
        <div className="p-3.5 space-y-2.5">
          {evaluation.hasBlockingWarning && (evaluation.blockingMessageEn || evaluation.blockingMessageKo) && (
            <ModalNoticeBanner
              tone="warning"
              title={en ? 'Safety Action Recommended' : '안전 조치 확인 필요'}
              description={en ? evaluation.blockingMessageEn : evaluation.blockingMessageKo}
              action={
                activeTrack === 'sector_remap' && !readOnlyLocked && onUnlockReadOnly ? (
                  <button
                    type="button"
                    onClick={onUnlockReadOnly}
                    className="h-7 px-2.5 rounded-md border border-amber-500/40 bg-amber-600/15 hover:bg-amber-600/25 text-amber-900 dark:text-amber-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Lock className="w-3 h-3 shrink-0" />
                    <span>{en ? 'Re-Lock Read-Only' : '읽기 전용 다시 잠그기'}</span>
                  </button>
                ) : undefined
              }
            />
          )}

          {/* Ordered Step Checklist */}
          <ol className="divide-y divide-slate-200/80 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
            {evaluation.steps.map(step => {
              const meta = STATUS_META[step.status];
              const isBackupStepAction =
                activeTrack === 'partition_recovery' &&
                step.id === 'part_backup' &&
                !step.isManuallyChecked &&
                Boolean(onDownloadPartitionBackupSnapshot) &&
                Boolean(partitionState?.hasScannedPartitions);

              return (
                <li
                  key={step.id}
                  className={`px-3 py-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 ${
                    step.status === 'active'
                      ? 'bg-blue-50/50 dark:bg-blue-950/20'
                      : step.status === 'warning'
                      ? 'bg-amber-50/60 dark:bg-amber-950/20'
                      : 'bg-white dark:bg-[#0F172A]'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <span className={`mt-0.5 shrink-0 ${meta.iconCls}`}>
                      {renderStepIcon(step.status, 'w-4 h-4')}
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          {String(step.order).padStart(2, '0')}.
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {en ? step.titleEn : step.titleKo}
                        </span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                        <span className={`text-[11px] font-semibold ${meta.textCls}`}>
                          {en ? meta.en : meta.ko}
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                        {en ? step.detailEn : step.detailKo}
                      </p>
                      {(step.cautionEn || step.cautionKo) && (
                        <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300/90">
                          {en ? step.cautionEn : step.cautionKo}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Step Actions / Manual Acknowledgement */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0 sm:pl-2">
                    {isBackupStepAction && (
                      <button
                        type="button"
                        onClick={onDownloadPartitionBackupSnapshot}
                        className="h-7 px-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3 h-3 shrink-0" />
                        <span>{en ? 'Save Backup' : '백업 저장'}</span>
                      </button>
                    )}

                    {activeTrack === 'sector_remap' &&
                      step.id === 'remap_execute' &&
                      readOnlyLocked &&
                      onUnlockReadOnly && (
                        <button
                          type="button"
                          onClick={onUnlockReadOnly}
                          className="h-7 px-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Unlock className="w-3 h-3 shrink-0" />
                          <span>{en ? 'Unlock Writes' : '쓰기 해제'}</span>
                        </button>
                      )}

                    {step.actionTool && onOpenWorkbenchTool && (
                      <button
                        type="button"
                        onClick={() => onOpenWorkbenchTool(step.actionTool!)}
                        className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <span>{en ? step.actionLabelEn : step.actionLabelKo}</span>
                        <ArrowUpRight className="w-3 h-3 shrink-0" />
                      </button>
                    )}

                    {step.canAcknowledgeManually && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={checkedIds.has(step.id)}
                          onChange={() => toggleManualCheck(step.id)}
                          className="rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500"
                        />
                        <span>{en ? 'Confirmed' : '확인됨'}</span>
                      </label>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
};
