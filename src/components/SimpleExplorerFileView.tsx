/**
 * @file SimpleExplorerFileView.tsx
 * @brief Everyday Windows Explorer-style file browser for deleted/formatted recovery results.
 *        Features folder tree sidebar, clickable breadcrumb bar, large thumbnail/icon cards,
 *        plain-language recoverability labels, one-click preview & save, and collapsible
 *        technical details (LBA, grade scores, CRC32, Hex).
 * @license Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCheck,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  FolderTree,
  HardDrive,
  Image as ImageIcon,
  LayoutGrid,
  List as ListIcon,
  RotateCcw,
  Search,
  Sparkles,
  Trash2
} from 'lucide-react';
import {
  ArtifactValidationState,
  formatByteSize,
  RecoveredFileArtifact
} from '../utils/realRecoveryEngine';
import {
  FolderTreeNode,
  extractArtifactParentFolder
} from '../utils/wizardExportHelpers';
import {
  getFriendlyCollisionNote,
  getFriendlyFileOriginInfo,
  getFriendlyFolderName,
  getFriendlyGradeInfo,
  isThumbnailSupportedImage
} from '../utils/recoveryDisplayLabels';
import { useArtifactThumbnails } from '../hooks/useArtifactThumbnails';

export interface SimplePreviewDerived {
  zipInfo: {
    totalEntriesDeclared: number;
    truncatedParse: boolean;
    entries: Array<{
      name: string;
      uncompressedSize: number;
      crc32Hex: string;
    }>;
  } | null;
  imageMeta: {
    dimensions?: string;
    cameraMake?: string;
    cameraModel?: string;
    capturedAt?: string;
  } | null;
  pdfMeta: {
    pdfVersion: string;
    estimatedPages: number;
    hasXref: boolean;
    hasEof: boolean;
    titleHint?: string;
  } | null;
  isTextLike: boolean;
  decodedText: {
    encoding: string;
    text: string;
  } | null;
  zeroRuns: Array<{ offsetBytes: number; lengthBytes: number }>;
}

export interface SimpleExplorerFileViewProps {
  en: boolean;
  datasetResetKey: number | string;
  workbenchPaneHeightPx: number;
  gradedArtifacts: RecoveredFileArtifact[];
  filteredArtifacts: RecoveredFileArtifact[];
  visibleRowLimit: number;
  onShowMoreRows: () => void;
  folderTree: FolderTreeNode;
  selectedFolderPath: string;
  onSelectFolderPath: (path: string) => void;
  expandedFolders: Set<string>;
  onToggleExpandFolder: (path: string) => void;
  showFolderTree: boolean;
  onToggleShowFolderTree: () => void;
  selectedArtifactIds: Set<string>;
  onSetSelectedArtifactIds: (next: Set<string>) => void;
  entryStatusFilter: 'all' | 'recovery_target' | 'existing';
  onChangeEntryStatusFilter: (val: 'all' | 'recovery_target' | 'existing') => void;
  artifactCategoryFilter: string;
  onChangeCategoryFilter: (val: string) => void;
  artifactSearchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  sortField: 'grade' | 'name' | 'size' | 'deletedAt' | 'lba';
  sortDir: 'asc' | 'desc';
  onChangeSort: (field: 'grade' | 'name' | 'size' | 'deletedAt', dir: 'asc' | 'desc') => void;
  onSelectSafeOnly: () => void;
  onResetFilters: () => void;
  gradeSummaryCounts: {
    total: number;
    safeCount: number;
    existingCount: number;
    recoveryTargetCount: number;
  };
  preserveFolderStructure: boolean;
  onChangePreserveFolderStructure: (val: boolean) => void;
  isExportingSelection: boolean;
  onSaveSelectedToFolder: () => void;
  onDownloadSelectedZip: () => void;
  onPreviewArtifact: (artifact: RecoveredFileArtifact) => void;
  onDownloadArtifact: (artifact: RecoveredFileArtifact) => void;
  previewArtifact: RecoveredFileArtifact | null;
  isLoadingPreview: boolean;
  previewBytes: Uint8Array | null;
  previewTruncatedHint: boolean;
  previewImageUrl: string | null;
  previewMediaUrl: { url: string; kind: 'video' | 'audio'; mime: string } | null;
  previewCrc32: string | null;
  previewValidation: { state: ArtifactValidationState; note: string } | null;
  previewDerived: SimplePreviewDerived | null;
  previewMode: 'auto' | 'hex';
  onChangePreviewMode: (mode: 'auto' | 'hex') => void;
}

function getFileTypeVisual(extRaw: string, category: string) {
  const ext = (extRaw || '').toLowerCase();
  if (
    category === 'photos' ||
    ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'svg', 'raw', 'cr2', 'nef'].includes(ext)
  ) {
    return {
      Icon: ImageIcon,
      iconColor: 'text-sky-600 dark:text-sky-400',
      badgeBg: 'bg-sky-500/10'
    };
  }
  if (['mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv'].includes(ext)) {
    return {
      Icon: FileVideo,
      iconColor: 'text-violet-600 dark:text-violet-400',
      badgeBg: 'bg-violet-500/10'
    };
  }
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) {
    return {
      Icon: FileAudio,
      iconColor: 'text-fuchsia-600 dark:text-fuchsia-400',
      badgeBg: 'bg-fuchsia-500/10'
    };
  }
  if (category === 'archives' || ['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return {
      Icon: FileArchive,
      iconColor: 'text-amber-600 dark:text-amber-400',
      badgeBg: 'bg-amber-500/10'
    };
  }
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) {
    return {
      Icon: FileSpreadsheet,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      badgeBg: 'bg-emerald-500/10'
    };
  }
  if (
    category === 'docs' ||
    ['pdf', 'doc', 'docx', 'hwp', 'hwpx', 'txt', 'md', 'ppt', 'pptx', 'rtf'].includes(ext)
  ) {
    return {
      Icon: FileText,
      iconColor: 'text-blue-600 dark:text-blue-400',
      badgeBg: 'bg-blue-500/10'
    };
  }
  return {
    Icon: File,
    iconColor: 'text-slate-500 dark:text-slate-400',
    badgeBg: 'bg-slate-500/10'
  };
}

export const SimpleExplorerFileView: React.FC<SimpleExplorerFileViewProps> = ({
  en,
  datasetResetKey,
  workbenchPaneHeightPx,
  gradedArtifacts,
  filteredArtifacts,
  visibleRowLimit,
  onShowMoreRows,
  folderTree,
  selectedFolderPath,
  onSelectFolderPath,
  expandedFolders,
  onToggleExpandFolder,
  showFolderTree,
  onToggleShowFolderTree,
  selectedArtifactIds,
  onSetSelectedArtifactIds,
  entryStatusFilter,
  onChangeEntryStatusFilter,
  artifactCategoryFilter,
  onChangeCategoryFilter,
  artifactSearchQuery,
  onChangeSearchQuery,
  sortField,
  sortDir,
  onChangeSort,
  onSelectSafeOnly,
  onResetFilters,
  gradeSummaryCounts,
  preserveFolderStructure,
  onChangePreserveFolderStructure,
  isExportingSelection,
  onSaveSelectedToFolder,
  onDownloadSelectedZip,
  onPreviewArtifact,
  onDownloadArtifact,
  previewArtifact,
  isLoadingPreview,
  previewBytes,
  previewTruncatedHint,
  previewImageUrl,
  previewMediaUrl,
  previewCrc32,
  previewValidation,
  previewDerived,
  previewMode,
  onChangePreviewMode
}) => {
  const [explorerLayout, setExplorerLayout] = useState<'grid' | 'list'>('grid');
  const [showTechDetails, setShowTechDetails] = useState<boolean>(false);

  const visibleSlice = useMemo(
    () => filteredArtifacts.slice(0, visibleRowLimit),
    [filteredArtifacts, visibleRowLimit]
  );

  const thumbnailEntries = useArtifactThumbnails(
    visibleSlice,
    explorerLayout === 'grid',
    datasetResetKey
  );

  const breadcrumbSegments = useMemo(() => {
    if (selectedFolderPath === '__ALL__') {
      return [];
    }
    if (selectedFolderPath === '\\') {
      return [
        {
          path: '\\',
          label: getFriendlyFolderName('\\', '\\', en)
        }
      ];
    }
    const parts = selectedFolderPath.split('\\').filter(Boolean);
    const segs: Array<{ path: string; label: string }> = [
      { path: '\\', label: getFriendlyFolderName('\\', '\\', en) }
    ];
    let accum = '';
    for (const part of parts) {
      accum += `\\${part}`;
      segs.push({
        path: accum,
        label: getFriendlyFolderName(accum, part, en)
      });
    }
    return segs;
  }, [selectedFolderPath, en]);

  const activeCategoryButtons = [
    { id: 'all', label: en ? 'All Types' : '전체 파일' },
    { id: 'photos', label: en ? 'Photos' : '사진' },
    { id: 'docs', label: en ? 'Documents' : '문서' },
    { id: 'videos', label: en ? 'Video & Audio' : '동영상 · 음악' },
    { id: 'archives', label: en ? 'Archives' : '압축파일' }
  ];

  const allVisibleSelected =
    filteredArtifacts.length > 0 &&
    filteredArtifacts.every(a => selectedArtifactIds.has(a.id));

  const handleToggleSelectAllVisible = () => {
    const next = new Set(selectedArtifactIds);
    if (allVisibleSelected) {
      filteredArtifacts.forEach(a => next.delete(a.id));
    } else {
      filteredArtifacts.forEach(a => next.add(a.id));
    }
    onSetSelectedArtifactIds(next);
  };

  const sortSelectValue = `${sortField}:${sortDir}`;

  const renderFolderTreeNode = (node: FolderTreeNode): React.ReactNode => {
    const hasKids = node.children.length > 0;
    const isExpanded = expandedFolders.has(node.path);
    const isSelected = selectedFolderPath === node.path;
    const countHere = node.path === '\\' ? node.directCount : node.totalCount;
    const recHere = node.path === '\\' ? node.directRecoveryCount : node.recoveryTargetCount;
    const label = getFriendlyFolderName(node.path, node.name, en);

    return (
      <div key={node.path}>
        <div
          onClick={() => onSelectFolderPath(node.path)}
          style={{ paddingLeft: `${Math.min(node.depth, 4) * 10 + 6}px` }}
          className={`flex items-center gap-1.5 px-2 py-1.5 rounded cursor-pointer transition-colors ${
            isSelected
              ? 'bg-blue-600 text-white font-semibold'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
          }`}
        >
          {hasKids ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onToggleExpandFolder(node.path);
              }}
              aria-label={en ? 'Toggle subfolder' : '하위 폴더 열기/닫기'}
              className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 shrink-0 cursor-pointer"
            >
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}

          {node.name.toLowerCase() === '$recycle.bin' ? (
            <Trash2 className="w-3.5 h-3.5 shrink-0 opacity-85" />
          ) : isExpanded && hasKids ? (
            <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-85" />
          ) : (
            <Folder className="w-3.5 h-3.5 shrink-0 opacity-85" />
          )}

          <span className="truncate flex-1 text-xs">{label}</span>

          <span
            className={`tabular-nums text-[11px] shrink-0 ${
              isSelected ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            {gradeSummaryCounts.existingCount > 0 && recHere > 0
              ? en
                ? `${recHere}/${countHere}`
                : `${recHere}삭제`
              : countHere}
          </span>
        </div>
        {hasKids && isExpanded && (
          <div>{node.children.map(ch => renderFolderTreeNode(ch))}</div>
        )}
      </div>
    );
  };

  const previewGradeInfo = previewArtifact
    ? getFriendlyGradeInfo(previewArtifact.recoverabilityGrade, en)
    : null;
  const previewOriginInfo = previewArtifact
    ? getFriendlyFileOriginInfo(previewArtifact, en)
    : null;
  const previewCollisionNote = previewArtifact
    ? getFriendlyCollisionNote(previewArtifact, en)
    : null;

  return (
    <div className="space-y-2.5">
      {/* Row 1: Primary User Filters + Safe Selection + Recovery Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#090D16]">
        <div className="flex flex-wrap items-center gap-2">
          {gradeSummaryCounts.existingCount > 0 && (
            <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-xs font-semibold">
              <button
                type="button"
                onClick={() => onChangeEntryStatusFilter('recovery_target')}
                className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                  entryStatusFilter === 'recovery_target'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {en
                  ? `Deleted (${gradeSummaryCounts.recoveryTargetCount})`
                  : `복구할 삭제 파일 (${gradeSummaryCounts.recoveryTargetCount})`}
              </button>
              <button
                type="button"
                onClick={() => onChangeEntryStatusFilter('existing')}
                className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                  entryStatusFilter === 'existing'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {en
                  ? `Existing (${gradeSummaryCounts.existingCount})`
                  : `현재 있는 파일 (${gradeSummaryCounts.existingCount})`}
              </button>
              <button
                type="button"
                onClick={() => onChangeEntryStatusFilter('all')}
                className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
                  entryStatusFilter === 'all'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {en
                  ? `All (${gradeSummaryCounts.total})`
                  : `모두 (${gradeSummaryCounts.total})`}
              </button>
            </div>
          )}

          {/* File Category Quick Filter */}
          <div className="inline-flex flex-wrap items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-xs font-medium">
            {activeCategoryButtons.map(btn => (
              <button
                key={btn.id}
                type="button"
                onClick={() => onChangeCategoryFilter(btn.id)}
                className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap ${
                  artifactCategoryFilter === btn.id
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onSelectSafeOnly}
            className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>
              {en
                ? `Auto-Select Healthy (${gradeSummaryCounts.safeCount})`
                : `복구 잘 되는 파일만 선택 (${gradeSummaryCounts.safeCount})`}
            </span>
          </button>
        </div>

        {/* Recovery CTA */}
        <div className="flex flex-wrap items-center gap-2">
          <label
            className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1"
            title={
              en
                ? 'Recreate original folder hierarchy when saving files'
                : '원래 폴더 모양 그대로 나누어 저장합니다'
            }
          >
            <input
              type="checkbox"
              checked={preserveFolderStructure}
              onChange={e => onChangePreserveFolderStructure(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>{en ? 'Keep Folders' : '원래 폴더대로 저장'}</span>
          </label>
          <button
            type="button"
            disabled={isExportingSelection || filteredArtifacts.length === 0}
            onClick={onSaveSelectedToFolder}
            className="px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>
              {en
                ? `Recover Selected (${selectedArtifactIds.size || filteredArtifacts.length})`
                : `선택 파일 복구하기 (${selectedArtifactIds.size || filteredArtifacts.length})`}
            </span>
          </button>
          <button
            type="button"
            disabled={isExportingSelection || filteredArtifacts.length === 0}
            onClick={onDownloadSelectedZip}
            className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0D1322] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>{en ? 'Save as ZIP' : 'ZIP으로 저장'}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Explorer Breadcrumb + Simple Search + Sort + Grid/List Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322]">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
          <button
            type="button"
            onClick={onToggleShowFolderTree}
            title={en ? 'Show/hide folder panel' : '폴더 창 열기/닫기'}
            className={`px-2 py-1 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
              showFolderTree
                ? 'border-blue-500/50 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            <FolderTree className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{en ? 'Folders' : '폴더 목록'}</span>
          </button>

          <nav
            aria-label={en ? 'Folder location' : '폴더 경로'}
            className="flex items-center gap-1 text-xs min-w-0"
          >
            <button
              type="button"
              onClick={() => onSelectFolderPath('__ALL__')}
              className={`px-2 py-1 rounded inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                selectedFolderPath === '__ALL__'
                  ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-900 dark:text-slate-100'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>{en ? 'All Found Files' : '찾은 모든 파일'}</span>
            </button>
            {breadcrumbSegments.map((seg, idx) => (
              <React.Fragment key={seg.path}>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => onSelectFolderPath(seg.path)}
                  className={`px-1.5 py-1 rounded truncate max-w-[160px] cursor-pointer ${
                    idx === breadcrumbSegments.length - 1
                      ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {seg.label}
                </button>
              </React.Fragment>
            ))}
          </nav>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative w-44 sm:w-52">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={artifactSearchQuery}
              onChange={e => onChangeSearchQuery(e.target.value)}
              placeholder={en ? 'Search by file name...' : '파일 이름으로 찾기...'}
              className="w-full pl-8 pr-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
            />
          </div>

          <select
            value={sortSelectValue}
            onChange={e => {
              const [f, d] = e.target.value.split(':') as [
                'grade' | 'name' | 'size' | 'deletedAt',
                'asc' | 'desc'
              ];
              onChangeSort(f, d);
            }}
            aria-label={en ? 'Sort files' : '정렬 방식'}
            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs"
          >
            <option value="grade:desc">{en ? 'Best Chance First' : '복구 잘 되는 순'}</option>
            <option value="deletedAt:desc">{en ? 'Most Recent First' : '최근 삭제 · 수정 순'}</option>
            <option value="size:desc">{en ? 'Largest Size First' : '크기 큰 순'}</option>
            <option value="name:asc">{en ? 'Name (A–Z)' : '이름 순'}</option>
          </select>

          <div className="inline-flex items-center p-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16]">
            <button
              type="button"
              onClick={() => setExplorerLayout('grid')}
              title={en ? 'Large Icon / Thumbnail Grid' : '큰 카드 · 썸네일 보기'}
              className={`p-1 rounded cursor-pointer ${
                explorerLayout === 'grid'
                  ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setExplorerLayout('list')}
              title={en ? 'Compact List View' : '간단 목록 보기'}
              className={`p-1 rounded cursor-pointer ${
                explorerLayout === 'list'
                  ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <ListIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main 3-Pane Explorer Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Left Sidebar: Explorer Folder Navigation */}
        {showFolderTree && (
          <div
            style={{ height: `${workbenchPaneHeightPx}px` }}
            className="lg:col-span-3 border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-[#090D16] flex flex-col min-h-[260px] overflow-hidden"
          >
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
              <span>{en ? 'Folders' : '폴더 탐색'}</span>
              <span className="tabular-nums text-[11px] text-slate-400">
                {gradedArtifacts.length.toLocaleString()}
              </span>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              <button
                type="button"
                onClick={() => onSelectFolderPath('__ALL__')}
                className={`w-full text-left px-2 py-1.5 rounded flex items-center justify-between gap-1.5 cursor-pointer transition-colors text-xs ${
                  selectedFolderPath === '__ALL__'
                    ? 'bg-blue-600 text-white font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <HardDrive className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{en ? 'All Folders' : '전체 폴더 한눈에 보기'}</span>
                </span>
                <span className="tabular-nums text-[11px] opacity-80 shrink-0">
                  {gradedArtifacts.length}
                </span>
              </button>
              {renderFolderTreeNode(folderTree)}
            </div>
          </div>
        )}

        {/* Center: Explorer Cards / Clean List */}
        <div
          style={{ height: `${workbenchPaneHeightPx}px` }}
          className={`${
            showFolderTree ? 'lg:col-span-5' : 'lg:col-span-7'
          } border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-[#0D1322] flex flex-col min-h-[260px] overflow-hidden`}
        >
          {/* Sub-header selection counter */}
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#090D16] flex items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200 font-medium">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={handleToggleSelectAllVisible}
                className="rounded border-slate-300 text-blue-600 cursor-pointer"
              />
              <span className="tabular-nums">
                {en
                  ? `Showing ${filteredArtifacts.length.toLocaleString()} item(s)`
                  : `표시된 파일 ${filteredArtifacts.length.toLocaleString()}개`}
                {selectedArtifactIds.size > 0 && (
                  <span className="text-blue-600 dark:text-blue-400 font-semibold ml-1.5">
                    · {en ? `${selectedArtifactIds.size} selected` : `${selectedArtifactIds.size}개 선택됨`}
                  </span>
                )}
              </span>
            </label>
            {selectedArtifactIds.size > 0 && (
              <button
                type="button"
                onClick={() => onSetSelectedArtifactIds(new Set())}
                className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                {en ? 'Clear selection' : '선택 해제'}
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2.5">
            {filteredArtifacts.length === 0 ? (
              <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center p-6 space-y-3">
                <FolderOpen className="w-10 h-10 text-slate-300 dark:text-slate-700" />
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {en ? 'No matching files in this view' : '이 조건에 맞는 파일이 없습니다'}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {en
                      ? 'Try switching folders or resetting your active search and category filters.'
                      : '다른 폴더를 선택하거나 검색어·분류 필터를 초기화해 보세요.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onResetFilters}
                  className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{en ? 'Show All Files' : '조건 초기화하고 전체 보기'}</span>
                </button>
              </div>
            ) : explorerLayout === 'grid' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {visibleSlice.map(f => {
                    const checked = selectedArtifactIds.has(f.id);
                    const isPreviewed = previewArtifact?.id === f.id;
                    const gradeInfo = getFriendlyGradeInfo(f.recoverabilityGrade, en);
                    const originInfo = getFriendlyFileOriginInfo(f, en);
                    const visual = getFileTypeVisual(f.extension, f.category);
                    const VisualIcon = visual.Icon;
                    const thumb = thumbnailEntries[f.id];
                    const showImageThumb = thumb?.status === 'ready';
                    const isImageLoading =
                      isThumbnailSupportedImage(f) && thumb?.status === 'loading';
                    const extLabel = (f.extension || 'FILE').toUpperCase().slice(0, 5);

                    return (
                      <div
                        key={f.id}
                        onClick={() => onPreviewArtifact(f)}
                        className={`group rounded-md border overflow-hidden cursor-pointer transition-colors flex flex-col ${
                          isPreviewed
                            ? 'border-blue-500 ring-1 ring-blue-500 bg-blue-50/40 dark:bg-blue-500/10'
                            : checked
                            ? 'border-blue-500/60 bg-blue-500/[0.04]'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        {/* Thumbnail / File Icon Stage */}
                        <div className="relative h-24 bg-slate-50 dark:bg-[#090D16] border-b border-slate-200 dark:border-slate-800 flex items-center justify-center overflow-hidden">
                          {showImageThumb ? (
                            <img
                              src={thumb.url}
                              alt={f.name}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="flex flex-col items-center gap-1">
                              <div
                                className={`w-10 h-10 rounded-lg flex items-center justify-center ${visual.badgeBg} ${
                                  isImageLoading ? 'animate-pulse' : ''
                                }`}
                              >
                                <VisualIcon className={`w-5 h-5 ${visual.iconColor}`} />
                              </div>
                              <span className="text-[10px] font-semibold tracking-wider text-slate-400">
                                {extLabel}
                              </span>
                            </div>
                          )}

                          {/* Top-left Select Checkbox */}
                          <div
                            onClick={e => e.stopPropagation()}
                            className="absolute top-1.5 left-1.5 bg-white/90 dark:bg-slate-900/90 rounded p-0.5 border border-slate-200 dark:border-slate-700 flex items-center justify-center"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              aria-label={f.name}
                              onChange={e => {
                                const next = new Set(selectedArtifactIds);
                                if (e.target.checked) next.add(f.id);
                                else next.delete(f.id);
                                onSetSelectedArtifactIds(next);
                              }}
                              className="rounded border-slate-300 text-blue-600 cursor-pointer"
                            />
                          </div>

                          {/* Top-right Quick Save Button */}
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              onDownloadArtifact(f);
                            }}
                            title={en ? 'Save this file' : '이 파일 바로 저장'}
                            className="absolute top-1.5 right-1.5 p-1 rounded bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Card Details */}
                        <div className="p-2 space-y-1 flex-1 flex flex-col justify-between">
                          <div>
                            <div
                              className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate"
                              title={f.name}
                            >
                              {f.name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                              {f.sizeFormatted}
                              {f.deletedTimestampIso || f.modifiedTimestampIso
                                ? ` · ${(f.deletedTimestampIso || f.modifiedTimestampIso || '').slice(0, 10)}`
                                : ''}
                            </div>
                          </div>

                          <div className="pt-1 border-t border-slate-100 dark:border-slate-800/80 space-y-0.5">
                            <div className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${gradeInfo.textClass}`}>
                              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${gradeInfo.dotClass}`} />
                              <span className="truncate">{gradeInfo.shortLabel}</span>
                            </div>
                            <div className={`text-[10px] truncate ${originInfo.textClass}`}>
                              {originInfo.label}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {filteredArtifacts.length > visibleRowLimit && (
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={onShowMoreRows}
                      className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-blue-600 dark:text-blue-400 cursor-pointer tabular-nums"
                    >
                      {en
                        ? `Show +200 more (${visibleRowLimit} / ${filteredArtifacts.length.toLocaleString()})`
                        : `200개 더 보기 (현재 ${visibleRowLimit} / 전체 ${filteredArtifacts.length.toLocaleString()}개)`}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {visibleSlice.map(f => {
                  const checked = selectedArtifactIds.has(f.id);
                  const isPreviewed = previewArtifact?.id === f.id;
                  const gradeInfo = getFriendlyGradeInfo(f.recoverabilityGrade, en);
                  const originInfo = getFriendlyFileOriginInfo(f, en);
                  const visual = getFileTypeVisual(f.extension, f.category);
                  const VisualIcon = visual.Icon;

                  return (
                    <div
                      key={f.id}
                      onClick={() => onPreviewArtifact(f)}
                      className={`px-2 py-2 flex items-center gap-2.5 cursor-pointer transition-colors rounded ${
                        isPreviewed
                          ? 'bg-blue-500/10'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={f.name}
                          onChange={e => {
                            const next = new Set(selectedArtifactIds);
                            if (e.target.checked) next.add(f.id);
                            else next.delete(f.id);
                            onSetSelectedArtifactIds(next);
                          }}
                          className="rounded border-slate-300 text-blue-600 cursor-pointer"
                        />
                      </div>

                      <div className={`w-8 h-8 rounded flex items-center justify-center shrink-0 ${visual.badgeBg}`}>
                        <VisualIcon className={`w-4 h-4 ${visual.iconColor}`} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {f.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate flex items-center gap-1.5">
                          <span className={originInfo.textClass}>{originInfo.label}</span>
                          <span aria-hidden="true">·</span>
                          <span className={`inline-flex items-center gap-1 ${gradeInfo.textClass}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${gradeInfo.dotClass}`} />
                            <span>{gradeInfo.shortLabel}</span>
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0 tabular-nums">
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          {f.sizeFormatted}
                        </div>
                        {(f.deletedTimestampIso || f.modifiedTimestampIso) && (
                          <div className="text-[10px] text-slate-400">
                            {(f.deletedTimestampIso || f.modifiedTimestampIso || '').slice(0, 10)}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onDownloadArtifact(f);
                        }}
                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 shrink-0"
                      >
                        <Download className="w-3 h-3" />
                        <span>{en ? 'Save' : '저장'}</span>
                      </button>
                    </div>
                  );
                })}
                {filteredArtifacts.length > visibleRowLimit && (
                  <div className="pt-3 pb-1 text-center">
                    <button
                      type="button"
                      onClick={onShowMoreRows}
                      className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-blue-600 dark:text-blue-400 cursor-pointer tabular-nums"
                    >
                      {en
                        ? `Show +200 more (${visibleRowLimit} / ${filteredArtifacts.length.toLocaleString()})`
                        : `200개 더 보기 (현재 ${visibleRowLimit} / 전체 ${filteredArtifacts.length.toLocaleString()}개)`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Panel: Rich File Preview + Plain Summary + Collapsible Technical Drawer */}
        <div
          style={{ height: `${workbenchPaneHeightPx}px` }}
          className={`${
            showFolderTree ? 'lg:col-span-4' : 'lg:col-span-5'
          } border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-[#090D16] flex flex-col min-h-[260px] overflow-hidden`}
        >
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-white dark:bg-[#0D1322]">
            <div className="min-w-0 flex-1">
              {previewArtifact ? (
                <div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    {previewArtifact.name}
                  </div>
                  {previewOriginInfo && (
                    <div className={`inline-flex items-center gap-1.5 text-[11px] ${previewOriginInfo.textClass}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${previewOriginInfo.dotClass}`} />
                      <span>{previewOriginInfo.label}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                        {previewArtifact.sizeFormatted}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {en ? 'File Preview' : '파일 미리보기'}
                </div>
              )}
            </div>

            {previewArtifact && (
              <button
                type="button"
                onClick={() => onDownloadArtifact(previewArtifact)}
                className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{en ? 'Save This File' : '이 파일 저장'}</span>
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2.5">
            {isLoadingPreview ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 text-slate-500 py-8">
                <div className="w-6 h-6 border-2 border-slate-300 dark:border-slate-700 border-t-blue-600 rounded-full animate-spin" />
                <span className="text-xs">
                  {en ? 'Loading preview...' : '파일 내용을 불러오는 중...'}
                </span>
              </div>
            ) : !previewArtifact || !previewBytes ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 text-slate-500 py-8 px-4">
                <Eye className="w-8 h-8 text-slate-300 dark:text-slate-700" />
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {en ? 'Click any file card on the left' : '왼쪽에서 파일을 클릭해 내용을 미리 확인하세요'}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Photos, documents, videos, audio, and ZIP archives can be previewed before saving.'
                    : '사진·문서·동영상·음악·압축파일 내용을 복구 전에 미리 살펴볼 수 있습니다.'}
                </p>
              </div>
            ) : previewMode === 'auto' && previewImageUrl ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 min-h-0">
                <img
                  src={previewImageUrl}
                  alt={previewArtifact.name}
                  className="max-h-[calc(100%-36px)] max-w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 object-contain"
                />
                <div className="text-[11px] text-slate-500 dark:text-slate-400 text-center tabular-nums">
                  {previewDerived?.imageMeta?.dimensions && (
                    <span>
                      {en ? 'Resolution' : '해상도'} {previewDerived.imageMeta.dimensions}
                    </span>
                  )}
                  {(previewDerived?.imageMeta?.cameraMake ||
                    previewDerived?.imageMeta?.cameraModel ||
                    previewDerived?.imageMeta?.capturedAt) && (
                    <span className="ml-2 text-sky-600 dark:text-sky-400">
                      {[
                        previewDerived.imageMeta.cameraMake,
                        previewDerived.imageMeta.cameraModel,
                        previewDerived.imageMeta.capturedAt
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </div>
              </div>
            ) : previewMode === 'auto' && previewMediaUrl ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 p-2">
                {previewMediaUrl.kind === 'video' ? (
                  <video
                    controls
                    src={previewMediaUrl.url}
                    className="max-h-[220px] w-full rounded border border-slate-700 bg-black"
                  />
                ) : (
                  <audio controls src={previewMediaUrl.url} className="w-full" />
                )}
                {previewTruncatedHint && (
                  <div className="text-[11px] text-amber-600 dark:text-amber-400">
                    {en ? 'Showing first 8 MB preview sample' : '대용량 파일의 앞부분 8 MB 미리보기입니다'}
                  </div>
                )}
              </div>
            ) : previewMode === 'auto' && previewDerived?.zipInfo ? (
              <div className="flex-1 flex flex-col min-h-0 space-y-2">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {en
                    ? `Archive contains ${previewDerived.zipInfo.totalEntriesDeclared} item(s)`
                    : `압축 파일 안에 총 ${previewDerived.zipInfo.totalEntriesDeclared}개의 항목이 있습니다`}
                </div>
                <div className="flex-1 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900">
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px]">
                    {previewDerived.zipInfo.entries.map((entry, idx) => (
                      <div
                        key={`${entry.name}-${idx}`}
                        className="px-2.5 py-1.5 flex items-center justify-between gap-2"
                      >
                        <span className="truncate text-slate-700 dark:text-slate-200">
                          {entry.name}
                        </span>
                        <span className="tabular-nums text-slate-500 shrink-0">
                          {formatByteSize(entry.uncompressedSize)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : previewMode === 'auto' && previewDerived?.pdfMeta ? (
              <div className="flex-1 flex flex-col min-h-0 space-y-2">
                <div className="p-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs flex items-center justify-between">
                  <span className="font-semibold text-blue-600 dark:text-blue-400">
                    {en
                      ? `PDF Document (~${previewDerived.pdfMeta.estimatedPages} pages)`
                      : `PDF 문서 (약 ${previewDerived.pdfMeta.estimatedPages}페이지)`}
                  </span>
                  {previewDerived.pdfMeta.titleHint && (
                    <span className="text-slate-500 truncate max-w-[160px]">
                      {previewDerived.pdfMeta.titleHint}
                    </span>
                  )}
                </div>
                <pre className="flex-1 min-h-[120px] p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 text-xs leading-relaxed whitespace-pre-wrap break-all overflow-y-auto font-sans">
                  {previewDerived.decodedText?.text || ''}
                </pre>
              </div>
            ) : previewMode === 'auto' &&
              previewDerived?.isTextLike &&
              previewDerived.decodedText ? (
              <pre className="flex-1 min-h-[140px] p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 text-xs leading-relaxed whitespace-pre-wrap break-all overflow-y-auto font-sans">
                {previewDerived.decodedText.text}
              </pre>
            ) : previewMode === 'hex' ? (
              <div className="flex-1 min-h-[140px] p-2.5 rounded bg-slate-900 text-emerald-400 font-mono text-[10px] leading-snug overflow-x-auto overflow-y-auto tabular-nums">
                {Array.from(
                  { length: Math.min(80, Math.ceil(previewBytes.length / 16)) },
                  (_, row) => {
                    const off = row * 16;
                    const slice = previewBytes.subarray(off, off + 16);
                    const byteArr = Array.from<number>(slice);
                    const hexCols = byteArr
                      .map((b: number) => b.toString(16).toUpperCase().padStart(2, '0'))
                      .join(' ')
                      .padEnd(47, ' ');
                    const ascii = byteArr
                      .map((b: number) =>
                        b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'
                      )
                      .join('');
                    return (
                      <div key={off} className="whitespace-pre">
                        {`${off.toString(16).toUpperCase().padStart(6, '0')}  ${hexCols}  |${ascii}|`}
                      </div>
                    );
                  }
                )}
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 p-4 rounded border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322]">
                <FileCheck className="w-8 h-8 text-slate-400" />
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {en
                    ? 'Visual preview is unavailable for this format'
                    : '이 파일 형식은 미리보기를 지원하지 않습니다'}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'You can still recover and open it using the Save button above.'
                    : '미리보기 없이도 상단의 "이 파일 저장" 버튼으로 바로 복구할 수 있습니다.'}
                </p>
              </div>
            )}
          </div>

          {/* Plain-Language Health Card + Collapsible Technical Details Accordion */}
          {previewArtifact && previewGradeInfo && (
            <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] p-2.5 space-y-2 text-xs">
              <div className="space-y-1">
                <div className={`inline-flex items-center gap-1.5 font-semibold ${previewGradeInfo.textClass}`}>
                  <span className={`w-2 h-2 rounded-full shrink-0 ${previewGradeInfo.dotClass}`} />
                  <span>{previewGradeInfo.label}</span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  {previewCollisionNote || previewGradeInfo.description}
                </p>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="truncate">
                    {en ? 'Folder:' : '원래 위치:'}{' '}
                    {getFriendlyFolderName(
                      extractArtifactParentFolder(previewArtifact),
                      extractArtifactParentFolder(previewArtifact).split('\\').filter(Boolean).pop() || '\\',
                      en
                    )}
                  </span>
                  {(previewArtifact.deletedTimestampIso || previewArtifact.modifiedTimestampIso) && (
                    <span className="inline-flex items-center gap-1 tabular-nums shrink-0">
                      <Clock className="w-3 h-3" />
                      {(previewArtifact.deletedTimestampIso || previewArtifact.modifiedTimestampIso || '')
                        .replace('T', ' ')
                        .slice(0, 16)}
                    </span>
                  )}
                </div>
              </div>

              <div className="border-t border-slate-100 dark:border-slate-800 pt-1.5">
                <button
                  type="button"
                  onClick={() => setShowTechDetails(prev => !prev)}
                  className="w-full flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer py-0.5"
                >
                  <span>
                    {en
                      ? 'Technical Details (LBA · Score · Hex)'
                      : '상세 기술 정보 보기 (LBA · 등급 점수 · Hex)'}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${
                      showTechDetails ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showTechDetails && (
                  <div className="mt-2 p-2 rounded bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800 font-mono text-[10px] tabular-nums text-slate-600 dark:text-slate-300 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        Grade {previewArtifact.recoverabilityGrade || 'C'} (
                        {previewArtifact.recoverabilityScore ?? previewArtifact.confidencePct}/100)
                      </span>
                      <span>CRC32 {previewCrc32 || '-'}</span>
                    </div>
                    {previewArtifact.gradeBreakdown && (
                      <div className="text-slate-500 dark:text-slate-400">
                        C:{previewArtifact.gradeBreakdown.clusterIntegrityPts}/40 · S:
                        {previewArtifact.gradeBreakdown.containerValidationPts}/30 · E:
                        {previewArtifact.gradeBreakdown.entropyHealthPts}/15 · M:
                        {previewArtifact.gradeBreakdown.metadataCompletenessPts}/15
                      </div>
                    )}
                    <div className="text-slate-500 dark:text-slate-400 break-all">
                      LBA #{previewArtifact.startLba.toLocaleString()} ·{' '}
                      {previewArtifact.journalSource || previewArtifact.sourceMethod}
                      {(previewValidation?.note || previewArtifact.validationNote) &&
                        ` · ${previewValidation?.note || previewArtifact.validationNote}`}
                    </div>
                    <div className="flex items-center gap-2 pt-0.5 font-sans">
                      <button
                        type="button"
                        onClick={() =>
                          onChangePreviewMode(previewMode === 'hex' ? 'auto' : 'hex')
                        }
                        className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                      >
                        {previewMode === 'hex'
                          ? en ? 'Switch back to Normal Preview' : '일반 미리보기로 돌아가기'
                          : en ? 'Inspect Raw Hex Bytes' : '바이너리 Hex 보기'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
