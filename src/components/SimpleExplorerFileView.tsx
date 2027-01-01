/**
 * @file SimpleExplorerFileView.tsx
 * @brief Everyday Windows Explorer-style file browser for deleted/formatted recovery results.
 *        Features folder tree sidebar, clickable breadcrumb bar, large thumbnail/icon cards,
 *        plain-language recoverability labels, one-click preview & save, and collapsible
 *        technical details (LBA, grade scores, CRC32, Hex).
 * @license Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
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
  Trash2,
  Wrench
} from 'lucide-react';
import {
  ArtifactValidationState,
  formatByteSize,
  RecoveredFileArtifact,
  triggerBlobDownload
} from '../utils/realRecoveryEngine';
import {
  repairCorruptJpegHeader,
  repairFragmentedMp4
} from '../utils/forensicAudit';
import {
  FolderTreeNode,
  extractArtifactParentFolder
} from '../utils/wizardExportHelpers';
import {
  FriendlyDiskLabel,
  getFriendlyFileOriginInfo,
  getFriendlyFolderName,
  getPlainRecoverabilityVerdict,
  isThumbnailSupportedImage
} from '../utils/recoveryDisplayLabels';
import { useArtifactThumbnails } from '../hooks/useArtifactThumbnails';
import {
  WizardPartitionCards,
  type PartitionCardTab
} from './recoveryWizard/WizardPartitionCards';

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
  sourceDiskInfo?: FriendlyDiskLabel | null;
  gradedArtifacts: RecoveredFileArtifact[];
  scopedArtifacts?: RecoveredFileArtifact[];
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
  onClearContentFiltersKeepFolder?: () => void;
  gradeSummaryCounts: {
    total: number;
    safeCount: number;
    noiseCount?: number;
    duplicateCount?: number;
    cleanHiddenCount?: number;
    existingCount: number;
    recoveryTargetCount: number;
  };
  hideNoiseArtifacts?: boolean;
  hideDuplicateArtifacts?: boolean;
  onToggleCleanView?: () => void;
  preserveFolderStructure: boolean;
  onChangePreserveFolderStructure: (val: boolean) => void;
  isExportingSelection: boolean;
  onSaveSelectedToFolder: () => void;
  onDownloadSelectedZip: () => void;
  onExportCsv?: () => void;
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
  partitionTabs?: PartitionCardTab[];
  totalSafeCount?: number;
  unassignedCarvedCount?: number;
  partitionFilter?: 'all' | 'carved' | number;
  onChangePartitionFilter?: (value: 'all' | 'carved' | number) => void;
  showPartitionBadge?: boolean;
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

function getArtifactOriginVisual(artifact: RecoveredFileArtifact, isExisting: boolean) {
  if (isExisting) {
    return {
      cardClass:
        'border-emerald-300/75 dark:border-emerald-500/30 bg-emerald-50/25 dark:bg-emerald-950/10 hover:border-emerald-400 dark:hover:border-emerald-500/50',
      rowClass: 'hover:bg-emerald-500/[0.06]',
      nameClass: 'text-emerald-800 dark:text-emerald-300 font-medium',
      stageClass: 'bg-emerald-50/40 dark:bg-emerald-950/20'
    };
  }
  const isCarved =
    artifact.entryStatus === 'carved' || artifact.collisionState === 'carved_unallocated';
  if (artifact.recycleBinRecovered) {
    return {
      cardClass:
        'border-sky-300/80 dark:border-sky-500/35 bg-sky-50/35 dark:bg-sky-950/15 hover:border-sky-400 dark:hover:border-sky-400/60',
      rowClass: 'hover:bg-sky-500/[0.07]',
      nameClass: 'text-sky-700 dark:text-sky-300 font-semibold',
      stageClass: 'bg-sky-50/50 dark:bg-sky-950/25'
    };
  }
  if (isCarved) {
    return {
      cardClass:
        'border-amber-300/80 dark:border-amber-500/35 bg-amber-50/35 dark:bg-amber-950/15 hover:border-amber-400 dark:hover:border-amber-400/60',
      rowClass: 'hover:bg-amber-500/[0.07]',
      nameClass: 'text-amber-800 dark:text-amber-300 font-semibold',
      stageClass: 'bg-amber-50/50 dark:bg-amber-950/25'
    };
  }
  return {
    cardClass:
      'border-rose-300/80 dark:border-rose-500/40 bg-rose-50/35 dark:bg-rose-950/15 hover:border-rose-400 dark:hover:border-rose-400/60',
    rowClass: 'hover:bg-rose-500/[0.07]',
    nameClass: 'text-rose-700 dark:text-rose-300 font-semibold',
    stageClass: 'bg-rose-50/50 dark:bg-rose-950/25'
  };
}

export const SimpleExplorerFileView: React.FC<SimpleExplorerFileViewProps> = ({
  en,
  datasetResetKey,
  workbenchPaneHeightPx,
  sourceDiskInfo,
  gradedArtifacts,
  scopedArtifacts,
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
  onClearContentFiltersKeepFolder,
  gradeSummaryCounts,
  hideNoiseArtifacts = false,
  hideDuplicateArtifacts = false,
  onToggleCleanView,
  preserveFolderStructure,
  onChangePreserveFolderStructure,
  isExportingSelection,
  onSaveSelectedToFolder,
  onDownloadSelectedZip,
  onExportCsv,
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
  onChangePreviewMode,
  partitionTabs = [],
  totalSafeCount,
  unassignedCarvedCount = 0,
  partitionFilter = 'all',
  onChangePartitionFilter,
  showPartitionBadge = false
}) => {
  const [explorerLayout, setExplorerLayout] = useState<'grid' | 'list'>('grid');
  const [showTechDetails, setShowTechDetails] = useState<boolean>(false);
  const [isRepairingPreview, setIsRepairingPreview] = useState<boolean>(false);
  const [repairNote, setRepairNote] = useState<{ ok: boolean; text: string } | null>(null);
  const centerListScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (centerListScrollRef.current) {
      centerListScrollRef.current.scrollTop = 0;
    }
  }, [selectedFolderPath, partitionFilter]);

  useEffect(() => {
    setRepairNote(null);
    setIsRepairingPreview(false);
  }, [previewArtifact?.id]);

  const visibleSlice = useMemo(
    () => filteredArtifacts.slice(0, visibleRowLimit),
    [filteredArtifacts, visibleRowLimit]
  );

  const validDatasetIds = useMemo(
    () => new Set(gradedArtifacts.map(a => a.id)),
    [gradedArtifacts]
  );

  const selectedTotalCount = useMemo(() => {
    let count = 0;
    for (const id of selectedArtifactIds) {
      if (validDatasetIds.has(id)) count++;
    }
    return count;
  }, [selectedArtifactIds, validDatasetIds]);

  const selectedInViewCount = useMemo(() => {
    let count = 0;
    for (const a of filteredArtifacts) {
      if (selectedArtifactIds.has(a.id)) count++;
    }
    return count;
  }, [filteredArtifacts, selectedArtifactIds]);

  const activeScopeArtifacts = scopedArtifacts ?? gradedArtifacts;

  const unfilteredFolderCount = useMemo(() => {
    if (selectedFolderPath === '__ALL__') return activeScopeArtifacts.length;
    const selectedLower = selectedFolderPath.toLowerCase();
    let count = 0;
    for (const a of activeScopeArtifacts) {
      const parentLower = extractArtifactParentFolder(a).toLowerCase();
      if (selectedLower === '\\') {
        if (parentLower === '\\') count++;
      } else if (parentLower === selectedLower || parentLower.startsWith(`${selectedLower}\\`)) {
        count++;
      }
    }
    return count;
  }, [activeScopeArtifacts, selectedFolderPath]);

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
    const isSelected = selectedFolderPath.toLowerCase() === node.path.toLowerCase();
    const countHere = node.path === '\\' ? node.directCount : node.totalCount;
    const recHere = node.path === '\\' ? node.directRecoveryCount : node.recoveryTargetCount;
    const existHere = node.path === '\\' ? node.directExistingCount : node.existingCount;
    const label = getFriendlyFolderName(node.path, node.name, en);
    const isRecycle = node.name.toLowerCase() === '$recycle.bin';
    const isCarvedSpecial = node.isSpecial;
    const onlyDeleted = recHere > 0 && existHere === 0;
    const onlyExisting = recHere === 0 && existHere > 0;
    const mixedItems = recHere > 0 && existHere > 0;

    const rowStateClass = isSelected
      ? 'bg-blue-600 text-white font-semibold'
      : isRecycle
      ? 'text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 font-medium'
      : isCarvedSpecial
      ? 'text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 font-medium'
      : onlyDeleted
      ? 'text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 font-medium'
      : onlyExisting
      ? 'text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10'
      : 'text-slate-800 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/70 font-medium';

    const iconColorClass = isSelected
      ? 'text-white'
      : isRecycle
      ? 'text-sky-500 dark:text-sky-400'
      : isCarvedSpecial
      ? 'text-amber-500 dark:text-amber-400'
      : onlyDeleted
      ? 'text-rose-500 dark:text-rose-400'
      : onlyExisting
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-amber-500 dark:text-amber-400';

    return (
      <div key={node.path}>
        <div
          onClick={() => onSelectFolderPath(node.path)}
          style={{ paddingLeft: `${Math.min(node.depth, 4) * 10 + 6}px` }}
          className={`flex items-center gap-1.5 px-2 py-1.5 rounded cursor-pointer transition-colors ${rowStateClass}`}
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

          {isRecycle ? (
            <Trash2 className={`w-3.5 h-3.5 shrink-0 ${iconColorClass}`} />
          ) : isExpanded && hasKids ? (
            <FolderOpen className={`w-3.5 h-3.5 shrink-0 ${iconColorClass}`} />
          ) : (
            <Folder className={`w-3.5 h-3.5 shrink-0 ${iconColorClass}`} />
          )}

          <span className="truncate flex-1 text-xs">{label}</span>

          <span className="tabular-nums text-[11px] shrink-0">
            {mixedItems ? (
              isSelected ? (
                <span className="text-blue-100">
                  {en ? `${recHere}/${countHere}` : `${recHere}삭제/${existHere}`}
                </span>
              ) : (
                <span>
                  <span className="text-rose-600 dark:text-rose-400 font-semibold">
                    {en ? recHere : `${recHere}삭제`}
                  </span>
                  <span className="text-slate-400 mx-0.5">/</span>
                  <span className="text-emerald-600 dark:text-emerald-400">{existHere}</span>
                </span>
              )
            ) : (
              <span
                className={
                  isSelected
                    ? 'text-blue-100'
                    : onlyDeleted
                    ? 'text-rose-600 dark:text-rose-400 font-semibold'
                    : isCarvedSpecial
                    ? 'text-amber-600 dark:text-amber-400 font-semibold'
                    : isRecycle
                    ? 'text-sky-600 dark:text-sky-400 font-semibold'
                    : 'text-emerald-600 dark:text-emerald-400'
                }
              >
                {onlyDeleted && gradeSummaryCounts.existingCount > 0 && !en
                  ? `${recHere}삭제`
                  : countHere}
              </span>
            )}
          </span>
        </div>
        {hasKids && isExpanded && (
          <div>{node.children.map(ch => renderFolderTreeNode(ch))}</div>
        )}
      </div>
    );
  };

  const previewVerdict = previewArtifact
    ? getPlainRecoverabilityVerdict(previewArtifact, en, previewValidation)
    : null;
  const previewOriginInfo = previewArtifact
    ? getFriendlyFileOriginInfo(previewArtifact, en)
    : null;

  const totalPartitionSafeCount = useMemo(() => {
    if (typeof totalSafeCount === 'number') return totalSafeCount;
    let safe = 0;
    for (const a of gradedArtifacts) {
      if (a.recoverabilityGrade === 'A' || a.recoverabilityGrade === 'B') safe++;
    }
    return safe;
  }, [totalSafeCount, gradedArtifacts]);

  const handleEasyRepairAndSave = () => {
    if (!previewArtifact || !previewBytes || isRepairingPreview) return;
    const ext = (previewArtifact.extension || '').trim().toLowerCase().replace(/^\./, '');
    if (ext !== 'jpg' && ext !== 'jpeg' && ext !== 'mp4' && ext !== 'mov') return;
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'video/mp4';
    const outName = previewArtifact.name.replace(/(\.[^.]+)?$/i, '_repaired$1');
    setIsRepairingPreview(true);
    setRepairNote(null);
    void import('../utils/workerPool')
      .then(({ repairMediaInWorker }) => repairMediaInWorker(previewBytes, ext))
      .then(res => {
        triggerBlobDownload(res.repaired, outName, mime);
        setRepairNote({
          ok: true,
          text: en
            ? `Repaired and saved as ${outName}`
            : `구조 복구 후 ${outName} 저장 완료`
        });
      })
      .catch(() => {
        try {
          const fallbackRes =
            ext === 'jpg' || ext === 'jpeg'
              ? repairCorruptJpegHeader(previewBytes)
              : repairFragmentedMp4(previewBytes);
          triggerBlobDownload(fallbackRes.repaired, outName, mime);
          setRepairNote({
            ok: true,
            text: en
              ? `Repaired and saved as ${outName}`
              : `구조 복구 후 ${outName} 저장 완료`
          });
        } catch (err: unknown) {
          setRepairNote({
            ok: false,
            text:
              err instanceof Error
                ? err.message
                : en
                ? 'Could not repair this file automatically.'
                : '자동 수복에 실패했습니다.'
          });
        }
      })
      .finally(() => setIsRepairingPreview(false));
  };

  return (
    <div className="space-y-2.5">
      {onChangePartitionFilter && (
        <WizardPartitionCards
          en={en}
          partitionTabs={partitionTabs}
          totalFilesCount={gradedArtifacts.length}
          totalSafeCount={totalPartitionSafeCount}
          unassignedCarvedCount={unassignedCarvedCount}
          partitionFilter={partitionFilter}
          onChangePartitionFilter={onChangePartitionFilter}
          easyMode={true}
        />
      )}
      {/* Row 1: Fixed 2-Tier Filters + Selection & Recovery Actions (Prevents wrap jitter during live scan) */}
      <div className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#090D16] flex flex-col gap-2">
        {/* Tier 1: Status & Category Filters + Auto-Select Healthy */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto">
            {gradeSummaryCounts.existingCount > 0 && (
              <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-xs font-semibold shrink-0">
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
            <div className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-xs font-medium shrink-0">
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
          </div>

          <button
            type="button"
            onClick={onSelectSafeOnly}
            className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>
              {en
                ? `Select Ready-to-Open (${gradeSummaryCounts.safeCount})`
                : `바로 열 수 있는 파일 선택 (${gradeSummaryCounts.safeCount})`}
            </span>
          </button>
        </div>

        {/* Tier 2: Folder Structure Option & Recovery Export CTAs */}
        <div className="flex items-center justify-between gap-2 min-w-0 pt-1.5 border-t border-slate-200/70 dark:border-slate-800/80">
          <label
            className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer px-1 py-1 whitespace-nowrap shrink-0"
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
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isExportingSelection || (selectedTotalCount === 0 && filteredArtifacts.length === 0)}
              onClick={onSaveSelectedToFolder}
              className="px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums"
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
              <span>
                {en
                  ? `Recover Selected (${selectedTotalCount || filteredArtifacts.length})`
                  : `선택 파일 복구하기 (${selectedTotalCount || filteredArtifacts.length})`}
              </span>
            </button>
            <button
              type="button"
              disabled={isExportingSelection || (selectedTotalCount === 0 && filteredArtifacts.length === 0)}
              onClick={onDownloadSelectedZip}
              className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0D1322] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Archive className="w-3.5 h-3.5 shrink-0" />
              <span>{en ? 'Save as ZIP' : 'ZIP으로 저장'}</span>
            </button>
            {onExportCsv && (
              <button
                type="button"
                disabled={isExportingSelection || (selectedTotalCount === 0 && filteredArtifacts.length === 0)}
                onClick={onExportCsv}
                title={en ? 'Export filtered or selected file metadata list as UTF-8 CSV' : '선택/표시된 파일 목록을 UTF-8 CSV로 내보내기'}
                className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0D1322] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>{en ? 'Export CSV' : 'CSV 목록'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Explorer Breadcrumb + Simple Search + Sort + Grid/List Switch (Fixed single line) */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
          <button
            type="button"
            onClick={onToggleShowFolderTree}
            title={en ? 'Show/hide folder panel' : '폴더 창 열기/닫기'}
            className={`px-2 py-1 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap ${
              showFolderTree
                ? 'border-blue-500/50 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            <FolderTree className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">{en ? 'Folders' : '폴더 목록'}</span>
          </button>

          <nav
            aria-label={en ? 'Folder location' : '폴더 경로'}
            className="flex items-center gap-1 text-xs min-w-0 shrink-0"
          >
            <button
              type="button"
              onClick={() => onSelectFolderPath('__ALL__')}
              title={sourceDiskInfo?.detail}
              className={`px-2 py-1 rounded inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 max-w-[260px] ${
                selectedFolderPath === '__ALL__'
                  ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-900 dark:text-slate-100'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span className="truncate">
                {sourceDiskInfo
                  ? sourceDiskInfo.displayName
                  : en
                  ? 'All Found Files'
                  : '찾은 모든 파일'}
              </span>
            </button>
            {breadcrumbSegments.map((seg, idx) => (
              <React.Fragment key={seg.path}>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => onSelectFolderPath(seg.path)}
                  className={`px-1.5 py-1 rounded truncate max-w-[160px] cursor-pointer shrink-0 ${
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

        <div className="flex items-center gap-2 shrink-0">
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
            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-xs shrink-0"
          >
            <option value="grade:desc">{en ? 'Best Chance First' : '복구 잘 되는 순'}</option>
            <option value="deletedAt:desc">{en ? 'Most Recent First' : '최근 삭제 · 수정 순'}</option>
            <option value="size:desc">{en ? 'Largest Size First' : '크기 큰 순'}</option>
            <option value="name:asc">{en ? 'Name (A–Z)' : '이름 순'}</option>
          </select>

          {onToggleCleanView && (
            <button
              type="button"
              onClick={onToggleCleanView}
              title={
                en
                  ? 'Hide 0-byte system files, temp junk, and duplicate copies (keeps the best copy).'
                  : '0바이트 시스템 파일, 임시 잡파일, 중복 항목을 숨기고 가장 상태 좋은 파일만 표시합니다.'
              }
              className={`px-2 py-1 rounded border text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                hideNoiseArtifacts && hideDuplicateArtifacts
                  ? 'border-blue-500 bg-blue-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090D16] text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              {en
                ? `Hide Junk & Dupes (${gradeSummaryCounts.cleanHiddenCount ?? ((gradeSummaryCounts.noiseCount ?? 0) + (gradeSummaryCounts.duplicateCount ?? 0))})`
                : `중복·잡파일 숨김 (${gradeSummaryCounts.cleanHiddenCount ?? ((gradeSummaryCounts.noiseCount ?? 0) + (gradeSummaryCounts.duplicateCount ?? 0))})`}
            </button>
          )}

          <div className="inline-flex items-center p-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16] shrink-0">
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
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
                <span>{en ? 'Folders' : '폴더 탐색'}</span>
                <span className="tabular-nums text-[11px] text-slate-400">
                  {activeScopeArtifacts.length.toLocaleString()}
                </span>
              </div>
              {sourceDiskInfo && (
                <div
                  title={sourceDiskInfo.detail}
                  className="flex items-center gap-1.5 text-[11px] text-blue-700 dark:text-blue-300 font-medium min-w-0"
                >
                  <HardDrive className="w-3 h-3 shrink-0" />
                  <span className="truncate">{sourceDiskInfo.displayName}</span>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable] p-1.5 space-y-0.5">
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
                  {activeScopeArtifacts.length}
                </span>
              </button>
              {renderFolderTreeNode(folderTree)}
            </div>
            <div className="px-2.5 py-1.5 border-t border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-[#0D1322] flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                <span>{en ? 'Deleted' : '삭제됨'}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                <span>{en ? 'Deep Scan/Mixed' : '정밀탐색·혼합'}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-sky-500 shrink-0" />
                <span>{en ? 'Recycle Bin' : '휴지통'}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span>{en ? 'Existing' : '현재 폴더'}</span>
              </span>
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
          {/* Sub-header selection counter (scoped accurately to currently displayed items) */}
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#090D16] flex items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200 font-medium min-w-0">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={handleToggleSelectAllVisible}
                className="rounded border-slate-300 text-blue-600 cursor-pointer shrink-0"
              />
              <span className="tabular-nums truncate">
                {en
                  ? `Showing ${filteredArtifacts.length.toLocaleString()} item(s)`
                  : `표시된 파일 ${filteredArtifacts.length.toLocaleString()}개`}
                {(selectedInViewCount > 0 || selectedTotalCount > 0) && (
                  <span className="text-blue-600 dark:text-blue-400 font-semibold ml-1.5">
                    ·{' '}
                    {en
                      ? `${selectedInViewCount.toLocaleString()} selected`
                      : `${selectedInViewCount.toLocaleString()}개 선택됨`}
                    {selectedTotalCount !== selectedInViewCount && (
                      <span className="text-slate-500 dark:text-slate-400 font-normal ml-1">
                        ({en ? `Total ${selectedTotalCount.toLocaleString()}` : `전체 ${selectedTotalCount.toLocaleString()}개`})
                      </span>
                    )}
                  </span>
                )}
              </span>
            </label>
            {selectedTotalCount > 0 && (
              <button
                type="button"
                onClick={() => onSetSelectedArtifactIds(new Set())}
                className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
              >
                {en ? 'Clear selection' : '선택 해제'}
              </button>
            )}
          </div>

          <div
            ref={centerListScrollRef}
            className="flex-1 overflow-y-auto [scrollbar-gutter:stable] p-2.5"
          >
            {filteredArtifacts.length === 0 ? (
              <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center p-6 space-y-3">
                <FolderOpen className="w-10 h-10 text-slate-300 dark:text-slate-700" />
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {en ? 'No matching files in this view' : '이 조건에 맞는 파일이 없습니다'}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedFolderPath !== '__ALL__' && unfilteredFolderCount > 0
                      ? en
                        ? `This folder contains ${unfilteredFolderCount.toLocaleString()} file(s), hidden by your active category, status, or search filter.`
                        : `선택한 폴더에 ${unfilteredFolderCount.toLocaleString()}개의 파일이 있지만 현재 검색어·분류 필터에 가려져 있습니다.`
                      : en
                      ? 'Try switching folders or resetting your active search and category filters.'
                      : '다른 폴더를 선택하거나 검색어·분류 필터를 초기화해 보세요.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {selectedFolderPath !== '__ALL__' && unfilteredFolderCount > 0 && onClearContentFiltersKeepFolder && (
                    <button
                      type="button"
                      onClick={onClearContentFiltersKeepFolder}
                      className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>
                        {en
                          ? `Show ${unfilteredFolderCount.toLocaleString()} File(s) in This Folder`
                          : `이 폴더 파일 ${unfilteredFolderCount.toLocaleString()}개 바로 보기`}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{en ? 'Show All Files' : '조건 초기화하고 전체 보기'}</span>
                  </button>
                </div>
              </div>
            ) : explorerLayout === 'grid' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {visibleSlice.map(f => {
                    const checked = selectedArtifactIds.has(f.id);
                    const isPreviewed = previewArtifact?.id === f.id;
                    const verdict = getPlainRecoverabilityVerdict(f, en);
                    const originInfo = getFriendlyFileOriginInfo(f, en);
                    const originVisual = getArtifactOriginVisual(f, originInfo.isExisting);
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
                            ? 'border-blue-500 ring-2 ring-blue-500/70 bg-blue-50/40 dark:bg-blue-500/10'
                            : originVisual.cardClass
                        }`}
                      >
                        {/* Thumbnail / File Icon Stage */}
                        <div
                          className={`relative h-24 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-center overflow-hidden ${originVisual.stageClass}`}
                        >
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
                        <div className="p-2 space-y-1 flex-1 flex flex-col justify-between min-h-[76px]">
                          <div>
                            <div
                              className={`text-xs truncate leading-4 ${originVisual.nameClass}`}
                              title={f.name}
                            >
                              {f.name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate leading-4">
                              {f.sizeFormatted}
                              {f.deletedTimestampIso || f.modifiedTimestampIso
                                ? ` · ${(f.deletedTimestampIso || f.modifiedTimestampIso || '').slice(0, 10)}`
                                : ''}
                            </div>
                          </div>

                          <div className="pt-1 border-t border-slate-100 dark:border-slate-800/80 space-y-0.5">
                            <div className={`text-[11px] font-semibold leading-4 truncate ${verdict.textClass}`} title={verdict.shortReason}>
                              {verdict.shortLabel}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate leading-3.5" title={verdict.shortReason}>
                              {verdict.shortReason}
                            </div>
                            <div className={`text-[10px] font-medium truncate leading-3.5 ${originInfo.textClass}`}>
                              <span>{originInfo.label}</span>
                              {showPartitionBadge && f.partitionLabel && (
                                <span className="text-indigo-700 dark:text-indigo-300 font-semibold">
                                  {' · '}{f.partitionLabel}
                                </span>
                              )}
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
                  const verdict = getPlainRecoverabilityVerdict(f, en);
                  const originInfo = getFriendlyFileOriginInfo(f, en);
                  const originVisual = getArtifactOriginVisual(f, originInfo.isExisting);
                  const visual = getFileTypeVisual(f.extension, f.category);
                  const VisualIcon = visual.Icon;

                  return (
                    <div
                      key={f.id}
                      onClick={() => onPreviewArtifact(f)}
                      className={`px-2 py-2 flex items-center gap-2.5 cursor-pointer transition-colors rounded ${
                        isPreviewed
                          ? 'bg-blue-500/10 ring-1 ring-inset ring-blue-500/40'
                          : originVisual.rowClass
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
                        <div className={`text-xs truncate ${originVisual.nameClass}`}>
                          {f.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate flex items-center gap-1.5">
                          <span className={`font-semibold shrink-0 ${verdict.textClass}`}>
                            {verdict.shortLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{verdict.shortReason}</span>
                          <span aria-hidden="true">·</span>
                          <span className={`shrink-0 ${originInfo.textClass}`}>
                            {originInfo.label}
                          </span>
                          {showPartitionBadge && f.partitionLabel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-indigo-700 dark:text-indigo-300 font-semibold shrink-0">
                                {f.partitionLabel}
                              </span>
                            </>
                          )}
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
                    <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] ${previewOriginInfo.textClass}`}>
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${previewOriginInfo.dotClass}`} />
                      <span>{previewOriginInfo.label}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                        {previewArtifact.sizeFormatted}
                      </span>
                      {sourceDiskInfo && (
                        <>
                          <span className="text-slate-400">·</span>
                          <span
                            title={sourceDiskInfo.detail}
                            className="text-slate-600 dark:text-slate-300 font-medium truncate max-w-[180px]"
                          >
                            {sourceDiskInfo.shortBadge}
                          </span>
                        </>
                      )}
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

          <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable] p-3 flex flex-col gap-2.5">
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
                  {previewBytes.length === 0
                    ? en
                      ? 'File payload is empty (0 B) or overwritten'
                      : '파일 내용이 비어 있거나(0 B) 덮어쓰여져 미리볼 수 없습니다'
                    : en
                    ? 'Visual preview is unavailable for this format'
                    : '이 파일 형식은 미리보기를 지원하지 않습니다'}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {previewBytes.length === 0
                    ? en
                      ? 'No readable bytes could be extracted for this item.'
                      : '추출 가능한 데이터 블록이 남아 있지 않은 항목입니다.'
                    : en
                    ? 'You can still recover and open it using the Save button above.'
                    : '미리보기 없이도 상단의 "이 파일 저장" 버튼으로 바로 복구할 수 있습니다.'}
                </p>
              </div>
            )}
          </div>

          {/* Plain-Language Verdict Banner + Structural Repair + Collapsible Technical Details Accordion */}
          {previewArtifact && previewVerdict && (
            <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1322] p-2.5 space-y-2 text-xs">
              <div className={`p-2 rounded border space-y-1 ${previewVerdict.bannerClass}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-xs">
                    {previewVerdict.label}
                  </span>
                  {previewVerdict.canAttemptRepair && previewBytes && previewBytes.length > 0 && (
                    <button
                      type="button"
                      disabled={isRepairingPreview}
                      onClick={handleEasyRepairAndSave}
                      className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Wrench className="w-3 h-3 shrink-0" />
                      <span>
                        {isRepairingPreview
                          ? en ? 'Repairing...' : '수복 중...'
                          : en ? 'Repair & Save' : '손상 수복 후 저장'}
                      </span>
                    </button>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed">
                  {previewVerdict.shortReason} — {previewVerdict.description}
                </p>
                {repairNote && (
                  <p className={`text-[11px] font-semibold ${repairNote.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                    {repairNote.text}
                  </p>
                )}
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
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
