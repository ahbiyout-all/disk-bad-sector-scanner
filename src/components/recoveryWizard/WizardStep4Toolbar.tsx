import React from 'react';
import {
  AlertTriangle,
  Archive,
  FileCheck,
  FileSearch,
  FileSpreadsheet,
  FolderOpen,
  FolderTree,
  HardDrive,
  Lock,
  RotateCcw,
  Search,
  Trash2
} from 'lucide-react';
import type { DetectedPartitionSummary, RecoverabilityGrade } from '../../utils/realRecoveryEngine';
import type { FriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';
import type { WizardResultSummary } from '../../utils/scanResultDocument';
import type {
  RecoveryEntryStatusFilter,
  RecoveryExtensionCount,
  RecoveryGradeSummaryCounts,
  RecoverySizeFilter,
  RecoverySourceFilter,
  RecoveryTimeFilter,
  RecoveryTriagePreset
} from '../../utils/wizardStep4Export';

export interface WizardStep4ToolbarProps {
  en: boolean;
  triagePreset: RecoveryTriagePreset;
  setTriagePreset: (value: RecoveryTriagePreset) => void;
  entryStatusFilter: RecoveryEntryStatusFilter;
  setEntryStatusFilter: (value: RecoveryEntryStatusFilter) => void;
  gradeSummaryCounts: RecoveryGradeSummaryCounts;
  gradedArtifactsCount: number;
  filteredArtifactsCount: number;
  selectedArtifactCount: number;
  preserveFolderStructure: boolean;
  setPreserveFolderStructure: (value: boolean) => void;
  isExportingSelection: boolean;
  onSelectSafeGradeOnly: () => void;
  onSaveSelectedToFolder: () => void;
  onDownloadSelectedZip: () => void;
  onExportCsv: () => void;
  onResetFilters?: () => void;
  showFolderTree: boolean;
  onToggleFolderTree: () => void;
  artifactSearchQuery: string;
  setArtifactSearchQuery: (value: string) => void;
  searchMode: 'plain' | 'regex';
  onToggleSearchMode: () => void;
  searchError: string | null;
  gradeFilter: 'all' | RecoverabilityGrade;
  setGradeFilter: (value: 'all' | RecoverabilityGrade) => void;
  sourceFilter: RecoverySourceFilter;
  setSourceFilter: (value: RecoverySourceFilter) => void;
  sizeFilter: RecoverySizeFilter;
  setSizeFilter: (value: RecoverySizeFilter) => void;
  customMinKb: string;
  setCustomMinKb: (value: string) => void;
  customMaxKb: string;
  setCustomMaxKb: (value: string) => void;
  timeFilter: RecoveryTimeFilter;
  setTimeFilter: (value: RecoveryTimeFilter) => void;
  artifactCategoryFilter: string;
  setArtifactCategoryFilter: (value: string) => void;
  artifactExtFilter: string;
  setArtifactExtFilter: (value: string) => void;
  availableExtensions: RecoveryExtensionCount[];
  artifactCollisionFilter: string;
  setArtifactCollisionFilter: (value: string) => void;
  artifactValidationFilter: string;
  setArtifactValidationFilter: (value: string) => void;
  hideNoiseArtifacts: boolean;
  setHideNoiseArtifacts: (value: boolean) => void;
  hideDuplicateArtifacts?: boolean;
  setHideDuplicateArtifacts?: (value: boolean) => void;
  resultSummary: WizardResultSummary;
  sourceDiskInfo?: FriendlyDiskLabel | null;
  partitionTabs?: Array<DetectedPartitionSummary & { count: number }>;
  unassignedCarvedCount?: number;
  partitionFilter?: 'all' | 'carved' | number;
  setPartitionFilter?: (value: 'all' | 'carved' | number) => void;
}

export const WizardStep4Toolbar: React.FC<WizardStep4ToolbarProps> = ({
  en,
  triagePreset,
  setTriagePreset,
  entryStatusFilter,
  setEntryStatusFilter,
  gradeSummaryCounts,
  gradedArtifactsCount,
  filteredArtifactsCount,
  selectedArtifactCount,
  preserveFolderStructure,
  setPreserveFolderStructure,
  isExportingSelection,
  onSelectSafeGradeOnly,
  onSaveSelectedToFolder,
  onDownloadSelectedZip,
  onExportCsv,
  onResetFilters,
  showFolderTree,
  onToggleFolderTree,
  artifactSearchQuery,
  setArtifactSearchQuery,
  searchMode,
  onToggleSearchMode,
  searchError,
  gradeFilter,
  setGradeFilter,
  sourceFilter,
  setSourceFilter,
  sizeFilter,
  setSizeFilter,
  customMinKb,
  setCustomMinKb,
  customMaxKb,
  setCustomMaxKb,
  timeFilter,
  setTimeFilter,
  artifactCategoryFilter,
  setArtifactCategoryFilter,
  artifactExtFilter,
  setArtifactExtFilter,
  availableExtensions,
  artifactCollisionFilter,
  setArtifactCollisionFilter,
  artifactValidationFilter,
  setArtifactValidationFilter,
  hideNoiseArtifacts,
  setHideNoiseArtifacts,
  hideDuplicateArtifacts = false,
  setHideDuplicateArtifacts,
  resultSummary,
  sourceDiskInfo,
  partitionTabs = [],
  unassignedCarvedCount = 0,
  partitionFilter = 'all',
  setPartitionFilter
}) => {
  const effectiveExportCount = selectedArtifactCount || filteredArtifactsCount;
  const hasMultiPartitions = partitionTabs.length > 1;
  const hasActiveFilter =
    filteredArtifactsCount < gradedArtifactsCount ||
    artifactSearchQuery.trim() !== '' ||
    gradeFilter !== 'all' ||
    sourceFilter !== 'all' ||
    sizeFilter !== 'all' ||
    timeFilter !== 'all' ||
    artifactCategoryFilter !== 'all' ||
    artifactExtFilter !== 'all' ||
    artifactCollisionFilter !== 'all' ||
    artifactValidationFilter !== 'all' ||
    triagePreset !== 'all' ||
    entryStatusFilter !== 'all' ||
    partitionFilter !== 'all' ||
    hideNoiseArtifacts ||
    hideDuplicateArtifacts;

  return (
    <>
      {hasMultiPartitions && setPartitionFilter && (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-indigo-200/80 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-950/20 text-[11px]">
          <span className="inline-flex items-center gap-1 font-semibold text-indigo-800 dark:text-indigo-200 mr-1 shrink-0">
            <HardDrive className="w-3.5 h-3.5 shrink-0" />
            <span>
              {en
                ? `Detected Partitions (${partitionTabs.length}):`
                : `검출된 파티션 (${partitionTabs.length}개):`}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setPartitionFilter('all')}
            className={`px-2 py-0.5 rounded border font-semibold cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
              partitionFilter === 'all'
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-indigo-200 dark:border-indigo-700/60 bg-white dark:bg-[#0D1322] text-slate-700 dark:text-slate-200 hover:bg-indigo-100/70 dark:hover:bg-indigo-900/40'
            }`}
          >
            {en ? `All (${gradedArtifactsCount})` : `전체 (${gradedArtifactsCount})`}
          </button>
          {partitionTabs.map(pt => {
            const active = partitionFilter === pt.startLba;
            const titleParts = [
              `LBA #${pt.startLba.toLocaleString()}–#${pt.endLba.toLocaleString()}`,
              pt.scheme,
              pt.sizeFormatted,
              pt.grade ? `Grade ${pt.grade}` : undefined,
              pt.hasOverlapConflict
                ? en
                  ? 'Overlaps another candidate partition'
                  : '다른 후보 파티션과 LBA 구간 중첩'
                : undefined
            ].filter(Boolean);
            return (
              <button
                key={`${pt.index}-${pt.startLba}`}
                type="button"
                title={titleParts.join(' · ')}
                onClick={() => setPartitionFilter(pt.startLba)}
                className={`px-2 py-0.5 rounded border font-medium cursor-pointer transition-colors whitespace-nowrap inline-flex items-center gap-1 tabular-nums ${
                  active
                    ? 'border-blue-600 bg-blue-600 text-white font-semibold'
                    : pt.hasOverlapConflict
                    ? 'border-amber-400/70 bg-amber-50/80 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 hover:bg-amber-100/70'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {pt.encryptedKind && <Lock className="w-3 h-3 shrink-0" />}
                {pt.hasOverlapConflict && !active && (
                  <AlertTriangle className="w-3 h-3 text-amber-500 shrink-0" />
                )}
                <span>{pt.label}</span>
                {pt.sizeFormatted && <span className="opacity-70 text-[10px]">· {pt.sizeFormatted}</span>}
                <span className="opacity-80">({pt.count})</span>
              </button>
            );
          })}
          {unassignedCarvedCount > 0 && (
            <button
              type="button"
              onClick={() => setPartitionFilter('carved')}
              className={`px-2 py-0.5 rounded border font-medium cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                partitionFilter === 'carved'
                  ? 'border-amber-600 bg-amber-600 text-white font-semibold'
                  : 'border-amber-300/70 dark:border-amber-600/40 bg-white dark:bg-[#0D1322] text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30'
              }`}
            >
              {en ? `Unallocated Carved (${unassignedCarvedCount})` : `비할당 카빙 (${unassignedCarvedCount})`}
            </button>
          )}
        </div>
      )}
      {/* Row 1: Recoverability Triage Presets & Export Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16] text-xs font-semibold">
            <button
              type="button"
              onClick={() => setTriagePreset('all')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                triagePreset === 'all'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {en ? `All (${gradeSummaryCounts.total})` : `전체 (${gradeSummaryCounts.total})`}
            </button>
            <button
              type="button"
              onClick={() => setTriagePreset('safe')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                triagePreset === 'safe'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10'
              }`}
            >
              {en ? `Safe A–B (${gradeSummaryCounts.safeCount})` : `안전 복구 A~B (${gradeSummaryCounts.safeCount})`}
            </button>
            <button
              type="button"
              onClick={() => setTriagePreset('partial')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                triagePreset === 'partial'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-amber-700 dark:text-amber-400 hover:bg-amber-500/10'
              }`}
            >
              {en ? `Incl. Partial A–D (${gradeSummaryCounts.partialCount})` : `부분 손상 포함 A~D (${gradeSummaryCounts.partialCount})`}
            </button>
          </div>

          {gradeSummaryCounts.existingCount > 0 && (
            <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16] text-xs font-semibold">
              <button
                type="button"
                onClick={() => setEntryStatusFilter('all')}
                className={`px-2 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                  entryStatusFilter === 'all'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {en ? `Both (${gradeSummaryCounts.total})` : `모두 (${gradeSummaryCounts.total})`}
              </button>
              <button
                type="button"
                onClick={() => setEntryStatusFilter('recovery_target')}
                className={`px-2 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums font-mono italic font-bold ${
                  entryStatusFilter === 'recovery_target'
                    ? 'bg-rose-600 text-white shadow-xs not-italic'
                    : 'text-rose-600 dark:text-rose-400 hover:bg-rose-500/10'
                }`}
              >
                {en
                  ? `Targets (${gradeSummaryCounts.recoveryTargetCount})`
                  : `복구대상 (${gradeSummaryCounts.recoveryTargetCount})`}
              </button>
              <button
                type="button"
                onClick={() => setEntryStatusFilter('existing')}
                className={`px-2 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums font-sans not-italic ${
                  entryStatusFilter === 'existing'
                    ? 'bg-emerald-600 text-white shadow-xs font-semibold'
                    : 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 font-normal'
                }`}
              >
                {en
                  ? `Existing (${gradeSummaryCounts.existingCount})`
                  : `현재 폴더 (${gradeSummaryCounts.existingCount})`}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onSelectSafeGradeOnly}
            className="px-2.5 py-1 rounded border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0"
          >
            {en ? 'Select A–B Only' : '안전 등급(A~B)만 선택'}
          </button>

          {gradeSummaryCounts.recycleCount > 0 && (
            <span className="text-[11px] font-mono tabular-nums text-sky-700 dark:text-sky-300">
              $Recycle.Bin: {gradeSummaryCounts.recycleCount}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] whitespace-nowrap"
            title={en ? 'Recreate directory hierarchy & write recovery_manifest.json + damage_audit_report.txt' : '복원 폴더 계층 유지 및 무결성 매니페스트·손상 감사 로그 포함'}
          >
            <input
              type="checkbox"
              checked={preserveFolderStructure}
              onChange={e => setPreserveFolderStructure(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>{en ? 'Keep Folders' : '폴더 구조 유지'}</span>
          </label>
          <button
            type="button"
            disabled={isExportingSelection || filteredArtifactsCount === 0}
            onClick={onSaveSelectedToFolder}
            className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>
              {en
                ? `Save to Folder (${effectiveExportCount})`
                : `폴더에 직접 복구 (${effectiveExportCount})`}
            </span>
          </button>
          <button
            type="button"
            disabled={isExportingSelection || filteredArtifactsCount === 0}
            onClick={onDownloadSelectedZip}
            className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>
              {en ? `Download ZIP (${effectiveExportCount})` : 'ZIP 저장'}
            </span>
          </button>
          <button
            type="button"
            disabled={isExportingSelection || effectiveExportCount === 0}
            onClick={onExportCsv}
            title={en ? 'Export filtered or selected file metadata list as UTF-8 CSV' : '선택/표시된 파일 목록을 UTF-8 CSV로 내보내기'}
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{en ? `CSV (${effectiveExportCount})` : `CSV (${effectiveExportCount})`}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Search (Plain/Regex/Glob) + Multi-Facet Filters */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleFolderTree}
          title={en ? 'Toggle folder tree' : '폴더 트리 표시/숨기기'}
          className={`px-2 py-1.5 rounded border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0 ${
            showFolderTree
              ? 'border-blue-500/60 bg-blue-500/10 text-blue-600 dark:text-blue-400'
              : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-slate-600 dark:text-slate-300'
          }`}
        >
          <FolderTree className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{en ? 'Tree' : '폴더'}</span>
        </button>

        <div className="flex items-center">
          <div className="relative min-w-[155px] max-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={artifactSearchQuery}
              onChange={e => setArtifactSearchQuery(e.target.value)}
              placeholder={
                searchMode === 'regex'
                  ? en
                    ? 'Regex or *.ext (e.g. ^img_\\d+)'
                    : '정규식 또는 *.ext (예: ^doc_\\d+)'
                  : en
                  ? 'Search file, path, hint...'
                  : '파일명·경로·원인 검색...'
              }
              className={`w-full pl-8 pr-2 py-1.5 rounded-l border text-xs bg-slate-50 dark:bg-[#090D16] ${
                searchError
                  ? 'border-red-500 text-red-600 dark:text-red-300'
                  : 'border-slate-200 dark:border-slate-700'
              }`}
            />
          </div>
          <button
            type="button"
            onClick={onToggleSearchMode}
            title={en ? 'Toggle Regex / Glob (*.ext) search mode' : '정규식(Regex) / 와일드카드(*.ext) 검색 전환'}
            className={`px-2 py-1.5 rounded-r border-y border-r text-[11px] font-mono font-bold cursor-pointer transition-colors ${
              searchMode === 'regex'
                ? 'border-blue-500 bg-blue-600 text-white'
                : 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            .*
          </button>
        </div>

        <select
          value={gradeFilter}
          onChange={e => setGradeFilter(e.target.value as 'all' | RecoverabilityGrade)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs font-mono"
        >
          <option value="all">{en ? 'Grade: All' : '등급: 전체'}</option>
          <option value="A">{en ? 'Grade A (90+)' : '등급 A (90+)'}</option>
          <option value="B">{en ? 'Grade B (75+)' : '등급 B (75+)'}</option>
          <option value="C">{en ? 'Grade C (55+)' : '등급 C (55+)'}</option>
          <option value="D">{en ? 'Grade D (30+)' : '등급 D (30+)'}</option>
          <option value="F">{en ? 'Grade F (<30)' : '등급 F (<30)'}</option>
        </select>

        <select
          value={sourceFilter}
          onChange={e => setSourceFilter(e.target.value as RecoverySourceFilter)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
        >
          <option value="all">{en ? 'Origin: All' : '출현: 전체'}</option>
          <option value="recycle_bin">{en ? '$Recycle.Bin ($I/$R)' : '휴지통($I/$R) 복원'}</option>
          <option value="fs_meta">{en ? 'FS Metadata' : '파일시스템 메타'}</option>
          <option value="orphan">{en ? 'Orphaned Tree' : '고아 디렉토리'}</option>
          <option value="carved">{en ? 'Signature Carved' : '비할당 카빙'}</option>
        </select>

        <select
          value={sizeFilter}
          onChange={e => setSizeFilter(e.target.value as RecoverySizeFilter)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
        >
          <option value="all">{en ? 'Size: All' : '크기: 전체'}</option>
          <option value="lt_100k">&lt; 100 KB</option>
          <option value="100k_10m">100 KB ~ 10 MB</option>
          <option value="gt_10m">&gt; 10 MB</option>
          <option value="custom">{en ? 'Custom KB' : '크기 직접 입력'}</option>
        </select>

        {sizeFilter === 'custom' && (
          <div className="inline-flex items-center gap-1 text-[11px] font-mono">
            <input
              type="number"
              min={0}
              value={customMinKb}
              onChange={e => setCustomMinKb(e.target.value)}
              placeholder={en ? 'Min KB' : '최소KB'}
              className="w-16 px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] tabular-nums"
            />
            <span className="text-slate-400">~</span>
            <input
              type="number"
              min={0}
              value={customMaxKb}
              onChange={e => setCustomMaxKb(e.target.value)}
              placeholder={en ? 'Max KB' : '최대KB'}
              className="w-16 px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] tabular-nums"
            />
          </div>
        )}

        <select
          value={timeFilter}
          onChange={e => setTimeFilter(e.target.value as RecoveryTimeFilter)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
        >
          <option value="all">{en ? 'Timestamp: All' : '삭제/수정 시각: 전체'}</option>
          <option value="has_ts">{en ? 'Has Timestamp' : '시각 기록 있음'}</option>
          <option value="24h">{en ? 'Last 24h' : '최근 24시간'}</option>
          <option value="7d">{en ? 'Last 7 days' : '최근 7일'}</option>
          <option value="30d">{en ? 'Last 30 days' : '최근 30일'}</option>
        </select>

        <select
          value={artifactCategoryFilter}
          onChange={e => setArtifactCategoryFilter(e.target.value)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
        >
          <option value="all">{en ? `Category (${gradedArtifactsCount})` : `분류 전체 (${gradedArtifactsCount})`}</option>
          <option value="photos">{en ? 'Photos' : '사진/이미지'}</option>
          <option value="docs">{en ? 'Docs' : '문서'}</option>
          <option value="archives">{en ? 'Archives' : '압축'}</option>
          <option value="videos">{en ? 'Media' : '미디어'}</option>
          <option value="system">{en ? 'System/Bin' : '시스템/VBR'}</option>
          <option value="other">{en ? 'Other' : '기타'}</option>
        </select>

        <select
          value={artifactExtFilter}
          onChange={e => setArtifactExtFilter(e.target.value)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs font-mono"
        >
          <option value="all">{en ? 'Ext: All' : '확장자: 전체'}</option>
          {availableExtensions.map(item => (
            <option key={item.ext} value={item.ext}>
              .{item.ext} ({item.count})
            </option>
          ))}
        </select>

        <select
          value={artifactCollisionFilter}
          onChange={e => setArtifactCollisionFilter(e.target.value)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
        >
          <option value="all">{en ? 'Integrity: All' : '충돌: 전체'}</option>
          <option value="intact">{en ? 'Intact (Clean)' : '무결 (충돌 없음)'}</option>
          <option value="partial_collision">{en ? 'Partial Collision' : '부분 클러스터 충돌'}</option>
          <option value="overwritten">{en ? 'Overwritten' : '덮어쓰기됨'}</option>
          <option value="bad_sector_overlap">{en ? 'Bad Sector Overlap' : '배드섹터 중첩'}</option>
          <option value="carved_unallocated">{en ? 'Carved Raw' : '비할당 카빙'}</option>
        </select>

        <select
          value={artifactValidationFilter}
          onChange={e => setArtifactValidationFilter(e.target.value)}
          className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
        >
          <option value="all">{en ? 'Structure: All' : '구조 검증: 전체'}</option>
          <option value="valid">{en ? 'Valid Header+Footer' : '완전 구조 검증'}</option>
          <option value="zero_padded">{en ? '0x00 Zero-Padded' : '0x00 패딩 복구'}</option>
          <option value="truncated_footer">{en ? 'Truncated Footer' : '푸터 누락(절단)'}</option>
          <option value="header_only">{en ? 'Header Only' : '헤더만 확인'}</option>
        </select>

        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] tabular-nums">
          <input
            type="checkbox"
            checked={hideNoiseArtifacts}
            onChange={e => setHideNoiseArtifacts(e.target.checked)}
            className="rounded border-slate-300 text-blue-600"
          />
          <span>
            {en
              ? `Hide Noise (${gradeSummaryCounts.noiseCount})`
              : `0B·시스템 노이즈 숨김 (${gradeSummaryCounts.noiseCount})`}
          </span>
        </label>

        {setHideDuplicateArtifacts && (
          <label
            title={
              en
                ? 'Hides lower-quality duplicate entries (same CRC, LBA, or name+size) so the best copy stays visible.'
                : '같은 파일의 중복·저품질 항목(CRC/LBA/이름+크기 일치)을 숨기고 가장 잘 복구되는 원본만 남깁니다.'
            }
            className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] tabular-nums"
          >
            <input
              type="checkbox"
              checked={hideDuplicateArtifacts}
              onChange={e => setHideDuplicateArtifacts(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>
              {en
                ? `Hide Duplicates (${gradeSummaryCounts.duplicateCount ?? 0})`
                : `중복 파일 숨김 (${gradeSummaryCounts.duplicateCount ?? 0})`}
            </span>
          </label>
        )}

        {hasActiveFilter && onResetFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            title={en ? 'Clear search query and all active filters' : '검색어 및 모든 필터 조건 초기화'}
            className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{en ? 'Reset Filters' : '필터 초기화'}</span>
          </button>
        )}
      </div>

      {searchError && (
        <div className="text-[11px] font-mono text-red-600 dark:text-red-400">
          {en ? `Regex error: ${searchError}` : `정규식 오류: ${searchError}`}
        </div>
      )}

      {(gradeSummaryCounts.existingCount > 0 || resultSummary?.type === 'deleted_files' || sourceDiskInfo) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#090D16] text-[11px]">
          {sourceDiskInfo && (
            <span
              title={sourceDiskInfo.detail}
              className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300 font-semibold max-w-[320px] shrink-0"
            >
              <HardDrive className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {en ? `Source: ${sourceDiskInfo.displayName}` : `원본 디스크: ${sourceDiskInfo.displayName}`}
              </span>
            </span>
          )}
          <span className="text-slate-500 dark:text-slate-400 font-semibold">
            {en ? 'Display Legend:' : '파일 구분:'}
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-sans not-italic font-normal">
            <FileCheck className="w-3.5 h-3.5 shrink-0" />
            <span>
              {en
                ? 'Upright Sans · Normal = Existing File in Folder'
                : '정자체(보통) · 에메랄드 = 현재 폴더 존재 파일'}
            </span>
          </span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-mono italic font-bold underline decoration-dashed decoration-rose-500/70 underline-offset-2">
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              {en
                ? 'Italic Bold Mono + Dashed = Recovery Target (Deleted)'
                : '기울임·굵은고정폭+점선 · 로즈 = 복구대상 (삭제됨)'}
            </span>
          </span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300 font-mono italic font-bold underline decoration-dotted decoration-amber-500/70 underline-offset-2">
            <FileSearch className="w-3.5 h-3.5 shrink-0" />
            <span>
              {en
                ? 'Italic Bold Mono + Dotted = Recovery Target (Carved)'
                : '기울임·굵은고정폭+점선 · 앰버 = 복구대상 (비할당 카빙)'}
            </span>
          </span>
        </div>
      )}
    </>
  );
};
