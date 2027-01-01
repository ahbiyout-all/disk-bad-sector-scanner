/**
 * @file ClonerFooterControls.tsx
 * @brief Footer action bar for LbaImageClonerModal (map save, image download,
 *        bad-sector zero-fill, pause/resume/start, close).
 * @license Apache-2.0
 */

import React from 'react';
import { Download, Eraser, Pause, Play, RotateCcw, Save } from 'lucide-react';
import type { LbaCloneSessionState } from '../../types';
import type { ClonerStatsSummary } from './ClonerPipelineDashboard';

export interface ClonerFooterControlsProps {
  session: LbaCloneSessionState | null;
  stats: ClonerStatsSummary | null;
  isRunning: boolean;
  isZeroFilling: boolean;
  mediaActive: boolean;
  tauriActive: boolean;
  browserImageActive: boolean;
  hasDownloadableImage: boolean;
  readOnlyLocked: boolean;
  isInline: boolean;
  onSaveMap: () => void;
  onDownloadClonedImage: () => void;
  onZeroFillBadSectors: () => void;
  onPause: () => void;
  onStart: (resumeFromPaused: boolean) => void;
  onClose: () => void;
}

export const ClonerFooterControls: React.FC<ClonerFooterControlsProps> = ({
  session,
  stats,
  isRunning,
  isZeroFilling,
  mediaActive,
  tauriActive,
  browserImageActive,
  hasDownloadableImage,
  readOnlyLocked,
  isInline,
  onSaveMap,
  onDownloadClonedImage,
  onZeroFillBadSectors,
  onPause,
  onStart,
  onClose
}) => (
  <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between flex-wrap gap-2">
    <div className="flex items-center gap-2 flex-wrap">
      {session && (
        <button
          type="button"
          disabled={isRunning || !mediaActive}
          onClick={onSaveMap}
          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
        >
          <Save className="w-3.5 h-3.5" />
          {tauriActive ? '맵 저장' : '도메인 맵(.map.json) 다운로드'}
        </button>
      )}
      {browserImageActive && hasDownloadableImage && (
        <button
          type="button"
          disabled={isRunning}
          onClick={onDownloadClonedImage}
          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
        >
          <Download className="w-3.5 h-3.5" />
          복제 이미지(.img) 다운로드
        </button>
      )}
      {session && stats && stats.badSectors > 0 && (
        <button
          type="button"
          disabled={isRunning || isZeroFilling || !mediaActive || readOnlyLocked}
          onClick={onZeroFillBadSectors}
          title={readOnlyLocked ? '읽기 전용 포렌식 잠금이 활성화되어 0x00 패딩 쓰기가 차단됩니다.' : undefined}
          className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Eraser className="w-3.5 h-3.5" />
          {isZeroFilling ? '0x00 패딩 중...' : readOnlyLocked ? '불량 구간 0x00 패딩 (잠금됨)' : '불량 구간 0x00 패딩'}
        </button>
      )}
    </div>

    <div className="flex items-center gap-2">
      {isRunning ? (
        <button
          type="button"
          onClick={onPause}
          className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <Pause className="w-3.5 h-3.5" />
          일시 정지 &amp; 맵 저장
        </button>
      ) : (
        <>
          {session && session.phase === 'paused' && (
            <button
              type="button"
              disabled={!mediaActive}
              onClick={() => onStart(true)}
              className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              맵 이어받기 재개
            </button>
          )}
          <button
            type="button"
            disabled={!mediaActive}
            onClick={() => onStart(false)}
            className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            다중 패스 이미지 복제 시작
          </button>
        </>
      )}

      {!isInline && (
        <button
          type="button"
          disabled={isRunning}
          onClick={onClose}
          className="px-3.5 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold cursor-pointer disabled:opacity-40"
        >
          닫기
        </button>
      )}
    </div>
  </div>
);
