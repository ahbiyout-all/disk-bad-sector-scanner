/**
 * @file ClonerCheckpointBanner.tsx
 * @brief Auto-detected incomplete ddrescue clone checkpoint resume banner.
 * @license Apache-2.0
 */

import React from 'react';
import { Play, RotateCcw } from 'lucide-react';
import type { CloneCheckpointRecord } from '../../utils/cloneCheckpoint';

export interface ClonerCheckpointBannerProps {
  pendingCheckpoint: CloneCheckpointRecord;
  isRestoringCheckpoint: boolean;
  mediaActive: boolean;
  onResumeCheckpoint: (checkpoint: CloneCheckpointRecord, startImmediately: boolean) => void;
  onDiscardCheckpoint: () => void;
}

export const ClonerCheckpointBanner: React.FC<ClonerCheckpointBannerProps> = ({
  pendingCheckpoint,
  isRestoringCheckpoint,
  mediaActive,
  onResumeCheckpoint,
  onDiscardCheckpoint
}) => {
  const totalSectors = Math.max(1, pendingCheckpoint.rangeEndLba - pendingCheckpoint.rangeStartLba + 1);
  const donePct = (
    ((pendingCheckpoint.copiedSectors + pendingCheckpoint.badSectors) / totalSectors) *
    100
  ).toFixed(1);

  return (
    <div className="p-3.5 rounded-lg border border-blue-500/40 bg-blue-50/80 dark:bg-blue-950/30 text-slate-900 dark:text-slate-100 space-y-2.5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-2.5 min-w-0">
          <RotateCcw className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5 min-w-0">
            <div className="text-xs font-bold text-blue-900 dark:text-blue-200">
              이전 미완료 클로닝 체크포인트 감지됨
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
              범위 LBA #{pendingCheckpoint.rangeStartLba.toLocaleString()}~#{pendingCheckpoint.rangeEndLba.toLocaleString()} · 복구 완료{' '}
              <strong>{pendingCheckpoint.copiedSectors.toLocaleString()}</strong> /{' '}
              {totalSectors.toLocaleString()} 섹터 ({donePct}%)
              {pendingCheckpoint.badSectors > 0 ? ` · BAD ${pendingCheckpoint.badSectors.toLocaleString()}` : ''}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
              저장 시각: {new Date(pendingCheckpoint.savedAt).toLocaleString('ko-KR')} · 대상:{' '}
              {pendingCheckpoint.sourceRuntime === 'browser'
                ? pendingCheckpoint.hasOpfsPartialBytes
                  ? 'OPFS 부분 복제 버퍼 보존됨'
                  : '메타 맵(마운트 이미지에서 완료 구간 재수화)'
                : pendingCheckpoint.outputPath}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            disabled={isRestoringCheckpoint || !mediaActive}
            onClick={() => onResumeCheckpoint(pendingCheckpoint, true)}
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            <Play className="w-3 h-3 fill-current" />
            체크포인트에서 이어서 복제
          </button>
          <button
            type="button"
            disabled={isRestoringCheckpoint}
            onClick={() => onResumeCheckpoint(pendingCheckpoint, false)}
            className="px-2.5 py-1.5 rounded-lg border border-blue-400/50 bg-white dark:bg-slate-900 hover:bg-blue-50 dark:hover:bg-slate-800 text-blue-700 dark:text-blue-300 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            세션만 불러오기
          </button>
          <button
            type="button"
            disabled={isRestoringCheckpoint}
            onClick={onDiscardCheckpoint}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            체크포인트 삭제
          </button>
        </div>
      </div>
    </div>
  );
};
