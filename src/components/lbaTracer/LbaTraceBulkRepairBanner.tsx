import React from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';

export interface LbaTraceBulkRepairBannerProps {
  confirmRepairOpen: boolean;
  readOnlyLocked: boolean;
  selectedBulkFileCount: number;
  selectedBulkBadCount: number;
  repairProgress: { current: number; total: number } | null;
  repairFeedback: { type: 'success' | 'warning' | 'error'; message: string } | null;
  onCancelConfirm: () => void;
  onExecuteRepair: () => void;
  onDismissFeedback: () => void;
}

export const LbaTraceBulkRepairBanner: React.FC<LbaTraceBulkRepairBannerProps> = ({
  confirmRepairOpen,
  readOnlyLocked,
  selectedBulkFileCount,
  selectedBulkBadCount,
  repairProgress,
  repairFeedback,
  onCancelConfirm,
  onExecuteRepair,
  onDismissFeedback,
}) => {
  if (!((confirmRepairOpen && !readOnlyLocked) || repairProgress || repairFeedback)) {
    return null;
  }

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
      {confirmRepairOpen && !readOnlyLocked && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                S.M.A.R.T. 제로필 섹터 재할당 일괄 실행 확인
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                선택된 <span className="font-mono font-bold">{selectedBulkFileCount}개</span> 파일 LBA 범위 내{' '}
                <span className="font-mono font-bold text-rose-600 dark:text-rose-400">
                  {selectedBulkBadCount}개
                </span>{' '}
                배드/위험 섹터에 0x00을 기록하여 예비 섹터(Spare)로 강제 재할당합니다. 대상 섹터의 원본 데이터는 영구 덮어쓰기됩니다.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onCancelConfirm}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              취소
            </button>
            <button
              type="button"
              onClick={onExecuteRepair}
              className="px-3 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold cursor-pointer"
            >
              제로필 수복 실행
            </button>
          </div>
        </div>
      )}

      {repairProgress && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-200">
            <span className="flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-500" />
              S.M.A.R.T. 제로필 섹터 재할당 진행 중...
            </span>
            <span>
              {repairProgress.current} / {repairProgress.total}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-rose-600 transition-all"
              style={{
                width: `${Math.round((repairProgress.current / Math.max(1, repairProgress.total)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {repairFeedback && (
        <div
          className={`flex items-start justify-between gap-2 text-[11px] ${
            repairFeedback.type === 'success'
              ? 'text-emerald-700 dark:text-emerald-300'
              : repairFeedback.type === 'warning'
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-rose-700 dark:text-rose-300'
          }`}
        >
          <div className="flex items-start gap-1.5">
            {repairFeedback.type === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            )}
            <span>{repairFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={onDismissFeedback}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer shrink-0"
            aria-label="수복 결과 닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
