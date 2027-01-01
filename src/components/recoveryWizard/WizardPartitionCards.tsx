/**
 * @file WizardPartitionCards.tsx
 * @brief Quick one-click partition selector cards with friendly filesystem labels, capacities,
 *        and file counts for Step 4 recovery results.
 * @license Apache-2.0
 */

import React from 'react';
import { AlertTriangle, FolderSearch, HardDrive, Lock } from 'lucide-react';
import type { DetectedPartitionSummary } from '../../utils/realRecoveryEngine';

export interface PartitionCardTab extends DetectedPartitionSummary {
  count: number;
  safeCount?: number;
}

export interface WizardPartitionCardsProps {
  en: boolean;
  partitionTabs: PartitionCardTab[];
  totalFilesCount: number;
  totalSafeCount?: number;
  unassignedCarvedCount: number;
  partitionFilter: 'all' | 'carved' | number;
  onChangePartitionFilter: (next: 'all' | 'carved' | number) => void;
  easyMode?: boolean;
}

function getFriendlyFsDisplay(fsRaw: string, en: boolean): string {
  const fs = (fsRaw || 'Volume').trim();
  const upper = fs.toUpperCase();
  if (upper.includes('NTFS')) return en ? 'Windows (NTFS)' : 'Windows (NTFS)';
  if (upper.includes('EXFAT')) return en ? 'External (exFAT)' : '대용량 외장 (exFAT)';
  if (upper.includes('FAT32') || upper.includes('FAT16') || upper === 'FAT') {
    return en ? `USB / SD (${fs})` : `USB · SD (${fs})`;
  }
  if (upper.includes('EXT4') || upper.includes('EXT3') || upper.includes('EXT2') || upper.includes('XFS') || upper.includes('BTRFS')) {
    return en ? `Linux (${fs})` : `Linux (${fs})`;
  }
  if (upper.includes('APFS') || upper.includes('HFS')) {
    return en ? `Mac (${fs})` : `Mac (${fs})`;
  }
  return fs;
}

export const WizardPartitionCards: React.FC<WizardPartitionCardsProps> = ({
  en,
  partitionTabs,
  totalFilesCount,
  totalSafeCount,
  unassignedCarvedCount,
  partitionFilter,
  onChangePartitionFilter,
  easyMode = true
}) => {
  const shouldRender =
    partitionTabs.length > 1 || (partitionTabs.length === 1 && unassignedCarvedCount > 0);
  if (!shouldRender) return null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
          <HardDrive className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>
            {easyMode
              ? en
                ? `Found ${partitionTabs.length} drive areas — click one to filter files`
                : `찾은 드라이브 구역 ${partitionTabs.length}개 · 클릭해 바로 파일 보기`
              : en
              ? `Detected Partitions (${partitionTabs.length})`
              : `검출된 파티션 (${partitionTabs.length}개)`}
          </span>
        </div>
        {partitionFilter !== 'all' && (
          <button
            type="button"
            onClick={() => onChangePartitionFilter('all')}
            className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
          >
            {en ? 'Show all partitions' : '전체 구역 다시 보기'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2">
        <button
          type="button"
          aria-pressed={partitionFilter === 'all'}
          onClick={() => onChangePartitionFilter('all')}
          className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer flex flex-col justify-between gap-1 ${
            partitionFilter === 'all'
              ? 'border-blue-600 bg-blue-600/10 dark:bg-blue-500/15 text-slate-900 dark:text-slate-100'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5 min-w-0">
            <span className="text-xs font-bold truncate">
              {easyMode
                ? en ? 'All Areas' : '전체 구역'
                : en ? 'All Partitions' : '전체 파티션'}
            </span>
            <span className="text-[11px] font-semibold tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
              {en
                ? `${totalFilesCount.toLocaleString()} files`
                : `${totalFilesCount.toLocaleString()}개`}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
            {typeof totalSafeCount === 'number'
              ? en
                ? `${totalSafeCount.toLocaleString()} ready to open`
                : `바로 열림 ${totalSafeCount.toLocaleString()}개`
              : en
              ? `${partitionTabs.length} drive sections combined`
              : `${partitionTabs.length}개 구역 통합 보기`}
          </div>
        </button>

        {partitionTabs.map(pt => {
          const active = partitionFilter === pt.startLba;
          const fsText = getFriendlyFsDisplay(pt.filesystem, en);
          const metaParts = [
            pt.sizeFormatted || null,
            !easyMode ? `LBA #${pt.startLba.toLocaleString()}` : null
          ].filter(Boolean);

          return (
            <button
              key={`${pt.index}-${pt.startLba}`}
              type="button"
              aria-pressed={active}
              title={`LBA #${pt.startLba.toLocaleString()}–#${pt.endLba.toLocaleString()} · ${pt.scheme} · ${pt.filesystem}${pt.hasOverlapConflict ? (en ? ' · Overlap conflict' : ' · 구간 중첩') : ''}`}
              onClick={() => onChangePartitionFilter(pt.startLba)}
              className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer flex flex-col justify-between gap-1 ${
                active
                  ? 'border-blue-600 bg-blue-600/10 dark:bg-blue-500/15 text-slate-900 dark:text-slate-100'
                  : pt.hasOverlapConflict
                  ? 'border-amber-400/70 bg-amber-50/50 dark:bg-amber-950/20 text-slate-800 dark:text-slate-100 hover:border-amber-500'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <span className="inline-flex items-center gap-1 text-xs font-bold truncate min-w-0">
                  {pt.encryptedKind && <Lock className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />}
                  {pt.hasOverlapConflict && !pt.encryptedKind && (
                    <AlertTriangle className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                  )}
                  <span className="truncate">{pt.label}</span>
                </span>
                <span
                  className={`text-[11px] font-bold tabular-nums shrink-0 ${
                    active
                      ? 'text-blue-700 dark:text-blue-300'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {en ? `${pt.count.toLocaleString()} files` : `${pt.count.toLocaleString()}개`}
                </span>
              </div>

              <div className="flex items-center justify-between gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 min-w-0 tabular-nums">
                <span className="truncate">
                  {easyMode ? fsText : pt.filesystem}
                  {metaParts.length > 0 ? ` · ${metaParts.join(' · ')}` : ''}
                </span>
                {typeof pt.safeCount === 'number' && pt.count > 0 && (
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium shrink-0">
                    {en ? `${pt.safeCount} OK` : `${pt.safeCount} 정상`}
                  </span>
                )}
              </div>
            </button>
          );
        })}

        {unassignedCarvedCount > 0 && (
          <button
            type="button"
            aria-pressed={partitionFilter === 'carved'}
            onClick={() => onChangePartitionFilter('carved')}
            className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer flex flex-col justify-between gap-1 ${
              partitionFilter === 'carved'
                ? 'border-amber-600 bg-amber-500/15 text-slate-900 dark:text-slate-100'
                : 'border-amber-300/70 dark:border-amber-600/40 bg-white dark:bg-[#0D1322] text-slate-800 dark:text-slate-200 hover:border-amber-500'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5 min-w-0">
              <span className="inline-flex items-center gap-1 text-xs font-bold truncate">
                <FolderSearch className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  {easyMode
                    ? en ? 'Other Found' : '추가 정밀탐색'
                    : en ? 'Unallocated Carved' : '비할당 카빙'}
                </span>
              </span>
              <span className="text-[11px] font-bold tabular-nums text-amber-700 dark:text-amber-400 shrink-0">
                {en
                  ? `${unassignedCarvedCount.toLocaleString()} files`
                  : `${unassignedCarvedCount.toLocaleString()}개`}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {en ? 'Found outside partition boundaries' : '파티션 경계 밖에서 찾은 파일'}
            </div>
          </button>
        )}
      </div>
    </div>
  );
};
