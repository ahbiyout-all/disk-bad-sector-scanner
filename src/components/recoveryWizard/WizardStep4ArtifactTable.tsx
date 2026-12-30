import React from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Download,
  Eye,
  FileCheck,
  FileSearch,
  RotateCcw,
  ShieldAlert,
  Trash2
} from 'lucide-react';
import type {
  ArtifactCollisionState,
  RecoveredFileArtifact
} from '../../utils/realRecoveryEngine';
import { isExistingFolderFile } from '../../utils/recoveryEnhancements';
import type { FriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';
import { getGradeBadgeClasses } from '../../utils/wizardExportHelpers';
import type { RecoverySortField } from '../../utils/wizardStep4Export';

export interface WizardStep4ArtifactTableProps {
  en: boolean;
  showFolderTree: boolean;
  workbenchPaneHeightPx: number;
  sourceDiskInfo?: FriendlyDiskLabel | null;
  showPartitionBadge?: boolean;
  filteredArtifacts: RecoveredFileArtifact[];
  visibleRowLimit: number;
  onShowMoreRows: () => void;
  selectedArtifactIds: Set<string>;
  onChangeSelectedArtifactIds: (next: Set<string>) => void;
  previewArtifactId: string | null;
  sortField: RecoverySortField;
  onSortHeaderClick: (field: RecoverySortField, defaultDir: 'asc' | 'desc') => void;
  onPreviewArtifact: (artifact: RecoveredFileArtifact) => void;
  onDownloadArtifact: (artifact: RecoveredFileArtifact) => void;
  onResetFilters?: () => void;
}

export const WizardStep4ArtifactTable: React.FC<WizardStep4ArtifactTableProps> = ({
  en,
  showFolderTree,
  workbenchPaneHeightPx,
  sourceDiskInfo,
  showPartitionBadge = false,
  filteredArtifacts,
  visibleRowLimit,
  onShowMoreRows,
  selectedArtifactIds,
  onChangeSelectedArtifactIds,
  previewArtifactId,
  onSortHeaderClick,
  onPreviewArtifact,
  onDownloadArtifact,
  onResetFilters
}) => (
  <div
    style={{ height: `${workbenchPaneHeightPx}px` }}
    className={`${
      showFolderTree ? 'lg:col-span-5' : 'lg:col-span-7'
    } border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden min-h-[260px] overflow-y-auto [scrollbar-gutter:stable]`}
  >
    <table className="w-full text-left text-xs font-mono">
      <thead className="bg-slate-100 dark:bg-[#0B101D] text-slate-500 sticky top-0 z-10">
        <tr>
          <th className="p-2 w-8">
            <input
              type="checkbox"
              checked={
                filteredArtifacts.length > 0 &&
                filteredArtifacts.every(a => selectedArtifactIds.has(a.id))
              }
              onChange={e => {
                const next = new Set(selectedArtifactIds);
                if (e.target.checked) {
                  filteredArtifacts.forEach(a => next.add(a.id));
                } else {
                  filteredArtifacts.forEach(a => next.delete(a.id));
                }
                onChangeSelectedArtifactIds(next);
              }}
              className="rounded border-slate-300 text-blue-600"
            />
          </th>
          <th
            onClick={() => onSortHeaderClick('grade', 'desc')}
            className="p-2 cursor-pointer select-none hover:text-slate-800 dark:hover:text-slate-200 whitespace-nowrap"
          >
            <span className="inline-flex items-center gap-1">
              <span>{en ? 'Grade' : '등급'}</span>
              <ArrowDownUp className="w-3 h-3 opacity-60" />
            </span>
          </th>
          <th
            onClick={() => onSortHeaderClick('name', 'asc')}
            className="p-2 cursor-pointer select-none hover:text-slate-800 dark:hover:text-slate-200"
          >
            <span className="inline-flex items-center gap-1">
              <span>{en ? 'File & Path' : '파일 · 복원 경로'}</span>
              <ArrowDownUp className="w-3 h-3 opacity-60" />
            </span>
          </th>
          <th
            onClick={() => onSortHeaderClick('size', 'desc')}
            className="p-2 cursor-pointer select-none hover:text-slate-800 dark:hover:text-slate-200 whitespace-nowrap"
          >
            <span className="inline-flex items-center gap-1">
              <span>{en ? 'Size' : '크기'}</span>
              <ArrowDownUp className="w-3 h-3 opacity-60" />
            </span>
          </th>
          <th
            onClick={() => onSortHeaderClick('deletedAt', 'desc')}
            className="p-2 cursor-pointer select-none hover:text-slate-800 dark:hover:text-slate-200 whitespace-nowrap"
          >
            <span className="inline-flex items-center gap-1">
              <span>{en ? 'Integrity / Time' : '상태 / 시각'}</span>
              <ArrowDownUp className="w-3 h-3 opacity-60" />
            </span>
          </th>
          <th className="p-2 text-right">{en ? 'Actions' : '저장'}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
        {filteredArtifacts.length === 0 ? (
          <tr>
            <td colSpan={6} className="p-6 text-center text-slate-500 font-sans space-y-2.5">
              <div>
                {en
                  ? 'No artifacts match the active triage preset, folder, or filter criteria.'
                  : '선택한 등급·폴더·필터 조건에 일치하는 파일이 없습니다.'}
              </div>
              {onResetFilters && (
                <div>
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{en ? 'Reset All Filters' : '모든 필터 초기화'}</span>
                  </button>
                </div>
              )}
            </td>
          </tr>
        ) : (
          <>
            {filteredArtifacts.slice(0, visibleRowLimit).map(f => {
              const checked = selectedArtifactIds.has(f.id);
              const isPreviewed = previewArtifactId === f.id;
              const colState: ArtifactCollisionState = f.collisionState || 'intact';
              const isExisting = isExistingFolderFile(f);
              const isCarvedTarget =
                !isExisting && (f.entryStatus === 'carved' || colState === 'carved_unallocated');
              const isDeletedTarget = !isExisting && !isCarvedTarget;
              const grade = f.recoverabilityGrade || 'C';
              const score = f.recoverabilityScore ?? f.confidencePct;
              const stateMeta =
                colState === 'bad_sector_overlap'
                  ? {
                      label: en ? 'Bad Sector' : '배드섹터 중첩',
                      cls: `text-red-600 dark:text-red-400 ${
                        isExisting ? 'font-sans not-italic font-semibold' : 'font-mono italic font-bold'
                      }`
                    }
                  : colState === 'overwritten'
                  ? {
                      label: en
                        ? `Overwritten (${f.conflictPct ?? 100}%)`
                        : `덮어쓰기 (${f.conflictPct ?? 100}%)`,
                      cls: 'text-red-600 dark:text-red-400 font-mono italic font-bold'
                    }
                  : colState === 'partial_collision'
                  ? {
                      label: en
                        ? `Collision (${f.conflictPct ?? 0}%)`
                        : `부분 충돌 (${f.conflictPct ?? 0}%)`,
                      cls: 'text-amber-700 dark:text-amber-300 font-mono italic font-bold'
                    }
                  : isCarvedTarget
                  ? {
                      label: en ? 'Target · Carved' : '복구대상 · 카빙',
                      cls: 'text-amber-700 dark:text-amber-300 font-mono italic font-bold'
                    }
                  : isExisting
                  ? {
                      label: en ? 'In Folder (Active)' : '현재 폴더 존재',
                      cls: 'text-emerald-700 dark:text-emerald-400 font-sans not-italic font-normal'
                    }
                  : {
                      label: en ? 'Target · Recoverable' : '복구대상 · 무결',
                      cls: 'text-rose-600 dark:text-rose-400 font-mono italic font-bold'
                    };

              const rowToneCls = isPreviewed
                ? 'bg-blue-600/10 dark:bg-blue-500/15'
                : isDeletedTarget
                ? 'bg-rose-500/[0.035] dark:bg-rose-500/[0.05] hover:bg-rose-500/[0.08]'
                : isCarvedTarget
                ? 'bg-amber-500/[0.035] dark:bg-amber-500/[0.05] hover:bg-amber-500/[0.08]'
                : 'hover:bg-slate-50 dark:hover:bg-slate-900/50';

              const nameToneCls = isExisting
                ? 'font-sans not-italic font-normal text-emerald-700 dark:text-emerald-400'
                : isCarvedTarget
                ? 'font-mono italic font-bold underline decoration-dotted decoration-amber-500/70 underline-offset-2 text-amber-700 dark:text-amber-300'
                : 'font-mono italic font-bold underline decoration-dashed decoration-rose-500/70 underline-offset-2 text-rose-600 dark:text-rose-400';

              const sublineToneCls = isExisting
                ? 'font-sans not-italic text-slate-500 dark:text-slate-400'
                : isCarvedTarget
                ? 'font-mono italic text-amber-700/80 dark:text-amber-300/80'
                : 'font-mono italic text-rose-600/80 dark:text-rose-400/80';

              const displayTimestamp = f.deletedTimestampIso || f.modifiedTimestampIso;

              return (
                <tr
                  key={f.id}
                  onClick={() => onPreviewArtifact(f)}
                  className={`cursor-pointer transition-colors ${rowToneCls}`}
                >
                  <td className="p-2" onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => {
                        const next = new Set(selectedArtifactIds);
                        if (e.target.checked) next.add(f.id);
                        else next.delete(f.id);
                        onChangeSelectedArtifactIds(next);
                      }}
                      className="rounded border-slate-300 text-blue-600"
                    />
                  </td>
                  <td className="p-2 whitespace-nowrap">
                    <span
                      title={f.gradeBreakdown?.reasons.join(' · ')}
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono font-bold text-[11px] tabular-nums ${getGradeBadgeClasses(
                        grade
                      )}`}
                    >
                      <span>{grade}</span>
                      <span className="opacity-75 text-[10px]">{score}</span>
                    </span>
                  </td>
                  <td className="p-2">
                    <div className={`flex items-center gap-1.5 max-w-[200px] ${nameToneCls}`}>
                      {colState === 'bad_sector_overlap' || colState === 'overwritten' ? (
                        <ShieldAlert className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      ) : colState === 'partial_collision' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      ) : isExisting ? (
                        <FileCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : isCarvedTarget ? (
                        <FileSearch className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400 shrink-0" />
                      )}
                      <span
                        className="truncate"
                        title={
                          f.originalNameFallback
                            ? en
                              ? `${f.name} (resolved from ${f.originalNameFallback})`
                              : `${f.name} (이전 식별명: ${f.originalNameFallback})`
                            : f.name
                        }
                      >
                        {f.name}
                      </span>
                    </div>
                    <div className={`text-[10px] truncate max-w-[200px] ${sublineToneCls}`}>
                      <span
                        className={
                          isExisting
                            ? 'font-sans not-italic font-semibold text-emerald-700 dark:text-emerald-400 mr-1'
                            : isCarvedTarget
                            ? 'font-mono italic font-bold text-amber-700 dark:text-amber-300 mr-1'
                            : 'font-mono italic font-bold text-rose-600 dark:text-rose-400 mr-1'
                        }
                      >
                        {isExisting
                          ? en
                            ? '[Existing]'
                            : '[현존]'
                          : isCarvedTarget
                          ? en
                            ? '[Carved]'
                            : '[복구·카빙]'
                          : en
                          ? '[Deleted]'
                          : '[복구·삭제]'}
                      </span>
                      {showPartitionBadge && f.partitionLabel ? (
                        <span
                          title={
                            f.partitionStartLba !== undefined
                              ? `${f.partitionLabel} · LBA #${f.partitionStartLba.toLocaleString()}`
                              : f.partitionLabel
                          }
                          className="text-indigo-700 dark:text-indigo-300 not-italic font-semibold mr-1"
                        >
                          [{f.partitionLabel}]
                        </span>
                      ) : sourceDiskInfo ? (
                        <span
                          title={sourceDiskInfo.detail}
                          className="text-blue-600 dark:text-blue-400 not-italic font-semibold mr-1"
                        >
                          [{sourceDiskInfo.shortBadge}]
                        </span>
                      ) : null}
                      {f.path}
                      {f.recycleBinRecovered
                        ? en
                          ? ' · $Recycle.Bin Restored'
                          : ' · 휴지통 복원'
                        : f.journalSource
                        ? ` · ${f.journalSource}`
                        : ''}
                      {f.originalNameSource && !f.recycleBinRecovered
                        ? en
                          ? ` · Name: ${f.originalNameSource}`
                          : ` · 원본명: ${f.originalNameSource}`
                        : ''}
                      {f.isFragmented
                        ? en
                          ? ` · ${f.fragmentCount || 2} frags`
                          : ` · 단편(${f.fragmentCount || 2})`
                        : ''}
                      {(f.mergedDuplicateCount ?? 0) > 0
                        ? en
                          ? ` · +${f.mergedDuplicateCount} dup`
                          : ` · 중복${f.mergedDuplicateCount}병합`
                        : ''}
                    </div>
                  </td>
                  <td className="p-2 tabular-nums whitespace-nowrap">{f.sizeFormatted}</td>
                  <td className="p-2 tabular-nums whitespace-nowrap">
                    <div className={stateMeta.cls}>{stateMeta.label}</div>
                    <div className="text-[10px] text-slate-400">
                      {displayTimestamp
                        ? displayTimestamp.replace('T', ' ').slice(0, 16)
                        : f.validationState === 'valid'
                        ? en
                          ? 'Struct Valid'
                          : '구조 검증됨'
                        : f.validationState === 'zero_padded'
                        ? en
                          ? `0x00 Pad (${f.zeroPaddedSectors ?? 0}s)`
                          : `0x00 패딩 (${f.zeroPaddedSectors ?? 0}섹터)`
                        : f.validationState === 'truncated_footer'
                        ? en
                          ? 'Truncated EOF'
                          : '푸터 누락'
                        : `LBA #${f.startLba.toLocaleString()}`}
                    </div>
                  </td>
                  <td className="p-2 text-right whitespace-nowrap" onClick={e => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onPreviewArtifact(f)}
                        className="p-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                        title={en ? 'Preview' : '미리보기'}
                      >
                        <Eye className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadArtifact(f)}
                        className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold cursor-pointer inline-flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        <span>{en ? 'Save' : '저장'}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {filteredArtifacts.length > visibleRowLimit && (
              <tr>
                <td colSpan={6} className="p-2.5 text-center bg-slate-50 dark:bg-[#090D16]">
                  <button
                    type="button"
                    onClick={onShowMoreRows}
                    className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-xs font-semibold text-blue-600 dark:text-blue-400 cursor-pointer tabular-nums"
                  >
                    {en
                      ? `Show +200 more (${visibleRowLimit} / ${filteredArtifacts.length.toLocaleString()} shown)`
                      : `200개 더 보기 (현재 ${visibleRowLimit} / 전체 ${filteredArtifacts.length.toLocaleString()}건)`}
                  </button>
                </td>
              </tr>
            )}
          </>
        )}
      </tbody>
    </table>
  </div>
);
