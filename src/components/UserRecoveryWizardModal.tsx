/**
 * @file UserRecoveryWizardModal.tsx
 * @brief Genuine User & Expert Data Recovery, Partition & Forensics Wizard.
 *        Operates directly on Tauri Win32 Physical Drives OR user-selected Local Disk Images / Files
 *        via File.slice() streaming, with real file extraction & JSON report downloads.
 * @license Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PROJECT_INFO } from '../config/projectInfo';
import {
  AppLocale,
  DiskDrive,
  RecoveryToolTab,
  RecoveryUiMode
} from '../types';
import {
  applyMultiSegmentPatchToMountedOrLocalImage,
  applyPatchToMountedOrLocalImage,
  ArtifactValidationState,
  DecryptedVolumeOverlay,
  formatByteSize,
  MountedPatchOutcome,
  RawMediaTarget,
  recommendScanDepthAndEta,
  RecoverabilityGrade,
  RecoveredFileArtifact,
  resolveScanDepthProfile,
  ScanContinuationState,
  ScanDepthCustomOverrides,
  ScanDepthMode,
  triggerBlobDownload,
  validateRecoveredContainerBytes
} from '../utils/realRecoveryEngine';
import {
  createDecryptedMediaTarget,
  wipeAllDecryptedOverlays
} from '../utils/volumeCryptoDecryptor';
import { VolumeUnlockModal } from './VolumeUnlockModal';
import {
  applyPatchPlanSegmentsPreview,
  buildPartitionTablePatchPlan,
  buildRollbackRestoreSegmentsFromPlan,
  PartitionPatchPlan
} from '../utils/partitionEnhancements';
import { SimpleExplorerFileView } from './SimpleExplorerFileView';
import {
  DeepRecoverDllStatus,
  getDeepRecoverDllStatus
} from '../utils/deepRecoverDllBridge';
import { computeCrc32Ieee } from '../utils/storedZip';
import { WipePatternMode } from '../utils/recoveryDllBridge';
import { isTauriDesktopRuntime } from '../utils/nativeDriveEngine';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import {
  RecoveryCompletionSummaryModal,
  RecoverySummaryData
} from './RecoveryCompletionSummaryModal';
import {
  WizardResultSummary,
  WizardScenario
} from '../utils/scanResultDocument';
import {
  compileArtifactSearchMatcher,
  decodeTextWithAutoEncoding,
  detectZeroPaddedOffsetRanges,
  enrichArtifactWithGrading,
  extractImageMetadataSummary,
  extractPdfMetadataSummary,
  isExistingFolderFile,
  parseZipCentralDirectoryPreview
} from '../utils/recoveryEnhancements';
import {
  isEverydayWizardScenario,
  loadRecoveryUiMode,
  saveRecoveryUiMode
} from '../utils/recoveryUiMode';
import {
  buildRecoveryFolderTree,
  FolderTreeNode
} from '../utils/wizardExportHelpers';
import {
  DeletedFilePreset,
  matchDeletedFilePreset
} from '../utils/wizardDeletedPresets';
import { formatFriendlyDiskLabel } from '../utils/recoveryDisplayLabels';
import { useWizardWindowLayout } from '../hooks/useWizardWindowLayout';
import {
  formatWizardElapsedTime,
  SavedPartitionWorkbenchState,
  useWizardScanRunner
} from '../hooks/useWizardScanRunner';
import {
  LoadedScanDocMetadata,
  useWizardExportAndDocuments,
  WizardExportProgressState
} from '../hooks/useWizardExportAndDocuments';
import {
  WizardPreservedResultsBanner,
  WizardResizeHandles,
  WizardStepIndicator
} from './recoveryWizard/WizardStepIndicator';
import { WizardStep1Scenario } from './recoveryWizard/WizardStep1Scenario';
import { WizardStep2Target } from './recoveryWizard/WizardStep2Target';
import { WizardStep3Config } from './recoveryWizard/WizardStep3Config';
import {
  WizardStep4InitialProgress,
  WizardStep4UnifiedBanner
} from './recoveryWizard/WizardStep4ProgressBanner';
import { WizardStep4Toolbar } from './recoveryWizard/WizardStep4Toolbar';
import { WizardStep4FolderTree } from './recoveryWizard/WizardStep4FolderTree';
import { WizardStep4ArtifactTable } from './recoveryWizard/WizardStep4ArtifactTable';
import { WizardStep4PreviewPane } from './recoveryWizard/WizardStep4PreviewPane';
import {
  WizardStep4ExecutionLog,
  WizardStep4ScenarioBanners
} from './recoveryWizard/WizardStep4ScenarioBanners';
import { WizardFooterNav } from './recoveryWizard/WizardFooterNav';
import {
  computeAvailableExtensions,
  computeGradeSummaryCounts,
  filterAndSortRecoveryArtifacts,
  type RecoverySortField
} from '../utils/wizardStep4Export';
import {
  KeyRound,
  Lock,
  Maximize2,
  Minimize2,
  RotateCcw,
  Save,
  Unlock,
  Upload,
  Wand2,
  X
} from 'lucide-react';

interface UserRecoveryWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  drives: DiskDrive[];
  selectedDriveId: string;
  locale: AppLocale;
  badSectorRanges?: Array<{ startLba: number; endLba: number }>;
  isStandaloneWindow?: boolean;
  uiMode?: RecoveryUiMode;
  onChangeUiMode?: (mode: RecoveryUiMode) => void;
  readOnlyLocked?: boolean;
  onToggleReadOnlyLock?: () => void;
  presetScenario?: WizardScenario | null;
  openUnlockOnLaunch?: boolean;
  launchNonce?: number;
  onOpenWorkbenchTool?: (tool: RecoveryToolTab) => void;
}

// Export path & folder tree helpers extracted to ../utils/wizardExportHelpers

// WizardScenario and WizardResultSummary imported from ../utils/scanResultDocument
// Modal size persistence moved to ../hooks/useWizardWindowLayout

export const UserRecoveryWizardModal: React.FC<UserRecoveryWizardModalProps> = ({
  isOpen,
  onClose,
  drives,
  selectedDriveId,
  locale,
  badSectorRanges = [],
  isStandaloneWindow = false,
  uiMode,
  onChangeUiMode,
  readOnlyLocked = true,
  onToggleReadOnlyLock,
  presetScenario = null,
  openUnlockOnLaunch = false,
  launchNonce,
  onOpenWorkbenchTool
}) => {
  const en = locale === 'en';
  const [wizardUiMode, setWizardUiMode] = useState<RecoveryUiMode>(
    () => uiMode ?? loadRecoveryUiMode()
  );
  const [activeScenario, setActiveScenario] = useState<WizardScenario>(() =>
    presetScenario && isEverydayWizardScenario(presetScenario) ? presetScenario : 'deleted_files'
  );
  const [step, setStep] = useState<number>(1);
  const lastAppliedLaunchNonceRef = useRef<number>(-1);
  const [targetMode, setTargetMode] = useState<'drive' | 'file'>(() =>
    drives.length > 0 && isTauriDesktopRuntime() ? 'drive' : 'file'
  );
  const [targetDriveId, setTargetDriveId] = useState<string>(selectedDriveId || drives[0]?.id || '');
  const [localFile, setLocalFile] = useState<File | null>(null);
  const [localSectorSize, setLocalSectorSize] = useState<number>(512);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [unlockedOverlays, setUnlockedOverlays] = useState<DecryptedVolumeOverlay[]>([]);
  const [isUnlockModalOpen, setIsUnlockModalOpen] = useState<boolean>(false);
  const unlockedOverlaysRef = useRef<DecryptedVolumeOverlay[]>([]);
  unlockedOverlaysRef.current = unlockedOverlays;

  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [executionLog, setExecutionLog] = useState<string[]>([]);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [resultSummary, setResultSummary] = useState<WizardResultSummary | null>(null);
  const [recoveredArtifacts, setRecoveredArtifacts] = useState<RecoveredFileArtifact[]>([]);
  const [scanSessionNonce, setScanSessionNonce] = useState<number>(0);
  const [isPaused, setIsPaused] = useState<boolean>(false);

  // Recovery Completion Summary Modal state
  const [isCompletionModalOpen, setIsCompletionModalOpen] = useState<boolean>(false);
  const [completionSummaryData, setCompletionSummaryData] = useState<RecoverySummaryData>({
    scenarioTitle: 'Data Recovery',
    driveModel: 'No Target',
    totalFilesScanCount: 0,
    recoveredFilesCount: 0,
    successRatePct: 0,
    totalBytesFormatted: '0 B',
    durationSeconds: 0,
    recoveredItemList: []
  });

  // Scenario-specific parameters
  const [fileFilterType, setFileFilterType] = useState<string>('all');
  const [scanDepth, setScanDepth] = useState<ScanDepthMode>('deep');
  const [scanDepthOverrides, setScanDepthOverrides] = useState<ScanDepthCustomOverrides>({});
  const [showCustomDepthDrawer, setShowCustomDepthDrawer] = useState<boolean>(false);
  const [scanContinuationState, setScanContinuationState] = useState<ScanContinuationState | null>(null);
  const [isEscalatingScan, setIsEscalatingScan] = useState<boolean>(false);
  const [scanScopeMode, setScanScopeMode] = useState<'full_media' | 'partition' | 'custom_lba'>('full_media');
  const [customStartLba, setCustomStartLba] = useState<number>(0);
  const [customEndLba, setCustomEndLba] = useState<number>(0);
  const [probedScopePartitions, setProbedScopePartitions] = useState<
    Array<{ label: string; startLba: number; endLba: number }>
  >([]);
  const [selectedScopePartitionIdx, setSelectedScopePartitionIdx] = useState<number>(0);
  const [isProbingScopePartitions, setIsProbingScopePartitions] = useState<boolean>(false);
  const [includeJournalAndCarving, setIncludeJournalAndCarving] = useState<boolean>(true);
  const [preserveFolderStructure, setPreserveFolderStructure] = useState<boolean>(true);
  const [maxScanMb, setMaxScanMb] = useState<number>(32);
  const [cloneStartLba, setCloneStartLba] = useState<number>(0);
  const [cloneSectorSpan, setCloneSectorSpan] = useState<number>(2048);
  const [carveTargetLba, setCarveTargetLba] = useState<number>(0);
  const [carveInputHex, setCarveInputHex] = useState<string>('');
  const [mftTargetLba, setMftTargetLba] = useState<number>(2048);
  const [wipeMode, setWipeMode] = useState<WipePatternMode>(3);
  const [wipeSeedStr, setWipeSeedStr] = useState<string>('0x123456789ABCDEF0');
  const [wipeTargetLba, setWipeTargetLba] = useState<number>(0);
  const [sanitizeApplyPatch, setSanitizeApplyPatch] = useState<boolean>(false);

  // DeepRecover DLL status & Step 4 workbench state
  const [deepRecoverStatus, setDeepRecoverStatus] = useState<DeepRecoverDllStatus | null>(null);
  const [partitionIncludeBackupGpt, setPartitionIncludeBackupGpt] = useState<boolean>(true);
  const [partitionIncludeMultiFs, setPartitionIncludeMultiFs] = useState<boolean>(true);
  const [selectedPartitionIds, setSelectedPartitionIds] = useState<Set<string>>(new Set());
  const [patchTargetScheme, setPatchTargetScheme] = useState<'GPT' | 'MBR'>('GPT');
  const [partitionBackupConfirmed, setPartitionBackupConfirmed] = useState<boolean>(false);
  const [partitionDiffAckChecked, setPartitionDiffAckChecked] = useState<boolean>(false);
  const [isApplyingPartitionPatch, setIsApplyingPartitionPatch] = useState<boolean>(false);
  const [lastAppliedPartitionPlan, setLastAppliedPartitionPlan] = useState<PartitionPatchPlan | null>(null);
  const [savedPartitionWorkbench, setSavedPartitionWorkbench] = useState<SavedPartitionWorkbenchState | null>(null);
  const [selectedArtifactIds, setSelectedArtifactIds] = useState<Set<string>>(new Set());
  const [artifactSearchQuery, setArtifactSearchQuery] = useState<string>('');
  const [searchMode, setSearchMode] = useState<'plain' | 'regex'>('plain');
  const [triagePreset, setTriagePreset] = useState<'all' | 'safe' | 'partial'>('all');
  const [entryStatusFilter, setEntryStatusFilter] = useState<'all' | 'recovery_target' | 'existing'>('all');
  const [gradeFilter, setGradeFilter] = useState<'all' | RecoverabilityGrade>('all');
  const [sizeFilter, setSizeFilter] = useState<'all' | 'lt_100k' | '100k_10m' | 'gt_10m' | 'custom'>('all');
  const [customMinKb, setCustomMinKb] = useState<string>('');
  const [customMaxKb, setCustomMaxKb] = useState<string>('');
  const [timeFilter, setTimeFilter] = useState<'all' | 'has_ts' | '24h' | '7d' | '30d'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'recycle_bin' | 'fs_meta' | 'orphan' | 'carved'>('all');
  const [hideNoiseArtifacts, setHideNoiseArtifacts] = useState<boolean>(false);
  const [hideDuplicateArtifacts, setHideDuplicateArtifacts] = useState<boolean>(false);
  const [sortField, setSortField] = useState<'grade' | 'name' | 'size' | 'deletedAt' | 'lba'>('grade');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [visibleRowLimit, setVisibleRowLimit] = useState<number>(200);
  const [artifactCategoryFilter, setArtifactCategoryFilter] = useState<string>('all');
  const [artifactExtFilter, setArtifactExtFilter] = useState<string>('all');
  const [artifactCollisionFilter, setArtifactCollisionFilter] = useState<string>('all');
  const [artifactValidationFilter, setArtifactValidationFilter] = useState<string>('all');
  const [partitionFilter, setPartitionFilter] = useState<'all' | 'carved' | number>('all');
  const [selectedFolderPath, setSelectedFolderPath] = useState<string>('__ALL__');
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set(['\\']));
  const [showFolderTree, setShowFolderTree] = useState<boolean>(true);
  const [isExportingSelection, setIsExportingSelection] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<WizardExportProgressState | null>(null);
  const [lastDamageAuditText, setLastDamageAuditText] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [patchedImageOutcome, setPatchedImageOutcome] = useState<MountedPatchOutcome | null>(null);

  // Preview pane state
  const [previewArtifactId, setPreviewArtifactId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'auto' | 'hex'>('auto');
  const [isLoadingPreview, setIsLoadingPreview] = useState<boolean>(false);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewTruncatedHint, setPreviewTruncatedHint] = useState<boolean>(false);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [previewMediaUrl, setPreviewMediaUrl] = useState<{
    url: string;
    kind: 'video' | 'audio';
    mime: string;
  } | null>(null);
  const [previewCrc32, setPreviewCrc32] = useState<string | null>(null);
  const [previewValidation, setPreviewValidation] = useState<{
    state: ArtifactValidationState;
    note: string;
  } | null>(null);
  const previewReqIdRef = useRef<number>(0);

  const formatTimeDisplay = (totalSec: number): string => formatWizardElapsedTime(totalSec, en);

  // Resizable wizard window layout state (extracted to useWizardWindowLayout hook)
  const {
    isMaximized,
    setIsMaximized,
    isResizingWindow,
    effectiveModalWidth,
    effectiveModalHeight,
    workbenchPaneHeightPx,
    startWindowResize
  } = useWizardWindowLayout(isStandaloneWindow);
  const [logExpanded, setLogExpanded] = useState<boolean>(false);

  // Portable Scan Document (.dsscan.json) Save/Load state
  const scanDocInputRef = useRef<HTMLInputElement | null>(null);
  const [isSavingScanDoc, setIsSavingScanDoc] = useState<boolean>(false);
  const [loadedScanDocMeta, setLoadedScanDocMeta] = useState<LoadedScanDocMetadata | null>(null);



  useEffect(() => {
    if (isOpen) {
      void getDeepRecoverDllStatus().then(setDeepRecoverStatus);
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
    };
  }, [previewImageUrl]);

  useEffect(() => {
    return () => {
      if (previewMediaUrl?.url) URL.revokeObjectURL(previewMediaUrl.url);
    };
  }, [previewMediaUrl]);

  useEffect(() => {
    if (uiMode) {
      setWizardUiMode(uiMode);
    }
  }, [uiMode]);

  useEffect(() => {
    if (!isOpen) return;
    if (typeof launchNonce === 'number' && launchNonce === lastAppliedLaunchNonceRef.current) {
      return;
    }
    if (typeof launchNonce === 'number') {
      lastAppliedLaunchNonceRef.current = launchNonce;
    }
      if (presetScenario) {
      const normalizedScenario: WizardScenario = isEverydayWizardScenario(presetScenario)
        ? presetScenario
        : 'deleted_files';
      setActiveScenario(normalizedScenario);
      if (!isEverydayWizardScenario(presetScenario)) {
        setWizardUiMode('expert');
      }
      if (!isExecuting && recoveredArtifacts.length === 0 && resultSummary === null && executionLog.length === 0) {
        setStep(2);
      }
    }
    if (openUnlockOnLaunch) {
      setIsUnlockModalOpen(true);
    }
  }, [isOpen, presetScenario, openUnlockOnLaunch, launchNonce, isExecuting, recoveredArtifacts.length, resultSummary, executionLog.length]);

  useEffect(() => {
    const selectableDrives = drives.filter(d => isTauriDesktopRuntime() || isBrowserMountedDrive(d));
    if (selectableDrives.length > 0) {
      setTargetDriveId(prev =>
        selectableDrives.some(d => d.id === prev) ? prev : selectedDriveId || selectableDrives[0].id
      );
      if (!localFile) setTargetMode('drive');
    } else if (!localFile) {
      setTargetMode('file');
    }
  }, [drives, selectedDriveId, localFile]);

  useEffect(() => {
    if (!isOpen) {
      previewReqIdRef.current += 1;
      setPreviewBytes(null);
      setPreviewImageUrl(prev => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setPreviewMediaUrl(prev => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return null;
      });
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      wipeAllDecryptedOverlays(unlockedOverlaysRef.current);
    };
  }, []);

  useEffect(() => {
    setVisibleRowLimit(200);
  }, [
    selectedFolderPath,
    artifactCategoryFilter,
    artifactExtFilter,
    triagePreset,
    entryStatusFilter,
    gradeFilter,
    sourceFilter,
    sizeFilter,
    timeFilter,
    artifactCollisionFilter,
    artifactValidationFilter,
    hideNoiseArtifacts,
    artifactSearchQuery,
    searchMode
  ]);

  const currentDrive = useMemo(() => {
    return drives.find(d => d.id === targetDriveId) || drives[0];
  }, [drives, targetDriveId]);

  const activeDepthProfile = useMemo(
    () => resolveScanDepthProfile(scanDepth, scanDepthOverrides),
    [scanDepth, scanDepthOverrides]
  );

  const activeDeletedPresetId = useMemo(
    () =>
      matchDeletedFilePreset({
        fileFilterType,
        scanDepth,
        includeJournalAndCarving,
        preserveFolderStructure,
        scanDepthOverrides
      }),
    [
      fileFilterType,
      scanDepth,
      includeJournalAndCarving,
      preserveFolderStructure,
      scanDepthOverrides
    ]
  );

  const applyDeletedFilePreset = (preset: DeletedFilePreset) => {
    setFileFilterType(preset.fileFilterType);
    setScanDepth(preset.scanDepth);
    setIncludeJournalAndCarving(preset.includeJournalAndCarving);
    setPreserveFolderStructure(preset.preserveFolderStructure);
    setScanDepthOverrides({ ...preset.scanDepthOverrides });
  };

  const depthRecommendation = useMemo(() => {
    const isFileTarget = targetMode === 'file' && Boolean(localFile);
    const sectorSz = isFileTarget
      ? localSectorSize
      : currentDrive?.hardwareSpecs?.logicalSectorSize ?? 512;
    let totalMediaBytes = 0;
    if (isFileTarget && localFile) {
      totalMediaBytes = localFile.size;
    } else if (currentDrive) {
      totalMediaBytes =
        currentDrive.hardwareSpecs?.totalCapacityBytes ??
        (currentDrive.totalSectors > 0
          ? currentDrive.totalSectors * sectorSz
          : Math.round((currentDrive.capacityGb ?? 0) * 1024 * 1024 * 1024));
    }

    let scopedBytes = totalMediaBytes;
    if (scanScopeMode === 'partition') {
      const p = probedScopePartitions[selectedScopePartitionIdx];
      if (p && p.endLba >= p.startLba) {
        scopedBytes = (p.endLba - p.startLba + 1) * sectorSz;
      }
    } else if (scanScopeMode === 'custom_lba' && customEndLba > customStartLba) {
      scopedBytes = (customEndLba - customStartLba + 1) * sectorSz;
    }

    const ifaceStr = [
      currentDrive?.type || '',
      currentDrive?.hardwareSpecs?.busType || '',
      currentDrive?.hardwareSpecs?.busInterfaceSpeed || '',
      currentDrive?.interface || ''
    ]
      .filter(Boolean)
      .join(' ');

    return recommendScanDepthAndEta({
      targetBytes: scopedBytes,
      interfaceType: ifaceStr,
      isLocalFile: isFileTarget,
      includeJournalAndCarving
    });
  }, [
    targetMode,
    localFile,
    localSectorSize,
    currentDrive,
    scanScopeMode,
    probedScopePartitions,
    selectedScopePartitionIdx,
    customStartLba,
    customEndLba,
    includeJournalAndCarving
  ]);

  const gradedArtifacts = useMemo(() => {
    return recoveredArtifacts.map(a => (a.recoverabilityGrade ? a : enrichArtifactWithGrading(a)));
  }, [recoveredArtifacts]);

  const gradeSummaryCounts = useMemo(
    () => computeGradeSummaryCounts(gradedArtifacts),
    [gradedArtifacts]
  );

  const availableExtensions = useMemo(
    () => computeAvailableExtensions(gradedArtifacts),
    [gradedArtifacts]
  );

  const partitionTabs = useMemo(() => {
    const countByLba = new Map<number, number>();
    for (const a of gradedArtifacts) {
      if (a.partitionStartLba !== undefined) {
        countByLba.set(a.partitionStartLba, (countByLba.get(a.partitionStartLba) || 0) + 1);
      }
    }
    const summaryParts =
      resultSummary?.type === 'deleted_files' || resultSummary?.type === 'formatted_drive'
        ? resultSummary.detectedPartitions
        : undefined;
    if (summaryParts && summaryParts.length > 0) {
      return summaryParts.map(p => ({
        ...p,
        count: countByLba.get(p.startLba) ?? 0
      }));
    }
    const derived = new Map<number, { index: number; startLba: number; endLba: number; filesystem: string; label: string; scheme: 'MBR' | 'GPT' | 'VBR_ORPHAN' | 'DIRECT'; count: number }>();
    for (const a of gradedArtifacts) {
      if (a.partitionStartLba === undefined) continue;
      const existing = derived.get(a.partitionStartLba);
      if (existing) {
        existing.count++;
        if (a.startLba > existing.endLba) existing.endLba = a.startLba;
      } else {
        const idx = a.partitionIndex ?? derived.size + 1;
        derived.set(a.partitionStartLba, {
          index: idx,
          startLba: a.partitionStartLba,
          endLba: a.startLba,
          filesystem: (a.partitionLabel || '').replace(/^P\d+\s*/i, '') || 'Volume',
          label: a.partitionLabel || `P${idx}`,
          scheme: a.partitionScheme || 'DIRECT',
          count: 1
        });
      }
    }
    return Array.from(derived.values()).sort((a, b) => a.index - b.index || a.startLba - b.startLba);
  }, [gradedArtifacts, resultSummary]);

  const unassignedCarvedCount = useMemo(
    () =>
      gradedArtifacts.filter(
        a =>
          a.partitionStartLba === undefined &&
          (a.entryStatus === 'carved' || a.collisionState === 'carved_unallocated')
      ).length,
    [gradedArtifacts]
  );

  const hasMultiPartitions = partitionTabs.length > 1;

  const partitionScopedArtifacts = useMemo(() => {
    if (partitionFilter === 'all') return gradedArtifacts;
    if (partitionFilter === 'carved') {
      return gradedArtifacts.filter(
        a =>
          a.partitionStartLba === undefined &&
          (a.entryStatus === 'carved' || a.collisionState === 'carved_unallocated')
      );
    }
    return gradedArtifacts.filter(a => a.partitionStartLba === partitionFilter);
  }, [gradedArtifacts, partitionFilter]);

  const folderTree = useMemo<FolderTreeNode>(
    () => buildRecoveryFolderTree(partitionScopedArtifacts),
    [partitionScopedArtifacts]
  );

  const compiledSearch = useMemo(
    () => compileArtifactSearchMatcher(artifactSearchQuery, searchMode),
    [artifactSearchQuery, searchMode]
  );

  const filteredArtifacts = useMemo(
    () =>
      filterAndSortRecoveryArtifacts(
        gradedArtifacts,
        {
          triagePreset,
          entryStatusFilter,
          gradeFilter,
          hideNoiseArtifacts,
          hideDuplicateArtifacts,
          sourceFilter,
          sizeFilter,
          customMinKb,
          customMaxKb,
          timeFilter,
          selectedFolderPath,
          artifactCategoryFilter,
          artifactExtFilter,
          artifactCollisionFilter,
          artifactValidationFilter,
          sortField,
          sortDir,
          partitionFilter
        },
        compiledSearch.matcher
      ),
    [
      gradedArtifacts,
      triagePreset,
      entryStatusFilter,
      gradeFilter,
      hideNoiseArtifacts,
      hideDuplicateArtifacts,
      sourceFilter,
      sizeFilter,
      customMinKb,
      customMaxKb,
      timeFilter,
      selectedFolderPath,
      compiledSearch,
      artifactCategoryFilter,
      artifactExtFilter,
      artifactCollisionFilter,
      artifactValidationFilter,
      sortField,
      sortDir,
      partitionFilter
    ]
  );

  const previewArtifact = useMemo(
    () => gradedArtifacts.find(a => a.id === previewArtifactId) || null,
    [gradedArtifacts, previewArtifactId]
  );

  const previewDerived = useMemo(() => {
    if (!previewArtifact || !previewBytes) {
      return null;
    }
    const ext = (previewArtifact.extension || '').toLowerCase();
    const zipInfo =
      ['zip', 'docx', 'xlsx', 'pptx', 'jar', 'apk', 'odt'].includes(ext) ||
      (previewBytes.length >= 4 &&
        previewBytes[0] === 0x50 &&
        previewBytes[1] === 0x4b &&
        previewBytes[2] === 0x03 &&
        previewBytes[3] === 0x04)
        ? parseZipCentralDirectoryPreview(previewBytes)
        : null;
    const imageMeta = ['jpg', 'jpeg', 'png'].includes(ext)
      ? extractImageMetadataSummary(previewBytes, ext)
      : null;
    const pdfMeta = ext === 'pdf' ? extractPdfMetadataSummary(previewBytes) : null;
    const isTextLike = [
      'txt',
      'json',
      'jsn',
      'xml',
      'csv',
      'log',
      'md',
      'ini',
      'html',
      'htm',
      'sql',
      'ts',
      'tsx',
      'js',
      'yaml',
      'yml',
      'cfg',
      'conf',
      'rtf',
      'pdf'
    ].includes(ext);
    const decodedText = isTextLike ? decodeTextWithAutoEncoding(previewBytes) : null;
    const zeroRuns = detectZeroPaddedOffsetRanges(previewBytes, 512);
    return {
      zipInfo,
      imageMeta,
      pdfMeta,
      isTextLike,
      decodedText,
      zeroRuns
    };
  }, [previewArtifact, previewBytes]);

  const activePartitionPatchPlan = useMemo<PartitionPatchPlan | null>(() => {
    if (resultSummary?.type !== 'lost_partition') return null;
    const selectedParts = resultSummary.result.partitions.filter((p, idx) =>
      selectedPartitionIds.has(p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`)
    );
    if (selectedParts.length === 0) return null;
    return buildPartitionTablePatchPlan({
      partitions: selectedParts,
      targetScheme: patchTargetScheme,
      sectorSize: resultSummary.result.sectorSize,
      totalSectors: resultSummary.result.totalMediaSectors || 0,
      rawPrimaryBytes: resultSummary.result.rawHeaderTableBytes,
      rawBackupTailBytes: resultSummary.result.rawBackupGptBytes,
      backupTailStartLba: resultSummary.result.backupTailStartLba,
      existingDiskGuid: resultSummary.result.gptDiskGuid
    });
  }, [resultSummary, selectedPartitionIds, patchTargetScheme]);

  const prevFolderSelectionRef = useRef<string>(selectedFolderPath);
  const handlePreviewArtifactRef = useRef<((artifact: RecoveredFileArtifact) => Promise<void>) | null>(null);

  useEffect(() => {
    const folderChanged = prevFolderSelectionRef.current !== selectedFolderPath;
    if (folderChanged) {
      prevFolderSelectionRef.current = selectedFolderPath;
    }
    if (!isOpen || step !== 4 || resultSummary?.type === 'lost_partition') {
      return;
    }
    if (filteredArtifacts.length === 0) {
      if (folderChanged) {
        previewReqIdRef.current += 1;
        setPreviewArtifactId(null);
        setPreviewBytes(null);
        setPreviewTruncatedHint(false);
        setPreviewCrc32(null);
        setPreviewValidation(null);
      }
      return;
    }
    const stillVisible = Boolean(
      previewArtifactId && filteredArtifacts.some(a => a.id === previewArtifactId)
    );
    if ((folderChanged && !stillVisible) || (!previewArtifactId && selectedFolderPath !== '__ALL__')) {
      const preferred =
        filteredArtifacts.find(a => !isExistingFolderFile(a)) || filteredArtifacts[0];
      if (preferred && preferred.id !== previewArtifactId) {
        void handlePreviewArtifactRef.current?.(preferred);
      }
    }
  }, [
    isOpen,
    step,
    resultSummary?.type,
    selectedFolderPath,
    filteredArtifacts,
    previewArtifactId
  ]);

  const canUseDrive = (d?: DiskDrive) => Boolean(d && (isTauriDesktopRuntime() || isBrowserMountedDrive(d)));

  const resolveBaseMediaTarget = (): RawMediaTarget | null => {
    if (targetMode === 'drive' && canUseDrive(currentDrive) && currentDrive) {
      return { kind: 'tauri_drive', drive: currentDrive };
    }
    if (targetMode === 'file' && localFile) {
      return { kind: 'local_file', file: localFile, sectorSize: localSectorSize };
    }
    if (canUseDrive(currentDrive) && currentDrive) {
      return { kind: 'tauri_drive', drive: currentDrive };
    }
    return null;
  };

  const resolveMediaTarget = (): RawMediaTarget | null => {
    const base = resolveBaseMediaTarget();
    if (!base) return null;
    if (unlockedOverlays.length > 0) {
      return createDecryptedMediaTarget(base, unlockedOverlays);
    }
    return base;
  };

  const getTargetLabel = (): string => {
    if (targetMode === 'file' && localFile) {
      return `${localFile.name} (${formatByteSize(localFile.size)})`;
    }
    if (currentDrive) {
      return `${currentDrive.model} (${currentDrive.hardwareSpecs?.devicePhysicalPath || currentDrive.mountPoint || currentDrive.id})`;
    }
    if (activeScenario === 'carving') return 'Custom Hex Stream';
    if (activeScenario === 'sanitize') return 'Single-LBA Pattern Check';
    return 'No Target Mounted';
  };

  const sourceDiskInfo = useMemo(
    () =>
      loadedScanDocMeta
        ? formatFriendlyDiskLabel({
            fallbackLabel: loadedScanDocMeta.targetLabel,
            en
          })
        : formatFriendlyDiskLabel({
            drive: targetMode === 'drive' ? currentDrive : null,
            localFile: targetMode === 'file' ? localFile : null,
            fallbackLabel:
              activeScenario === 'carving'
                ? 'Custom Hex Stream'
                : activeScenario === 'sanitize'
                ? 'Single-LBA Pattern Check'
                : null,
            en
          }),
    [loadedScanDocMeta, targetMode, currentDrive, localFile, activeScenario, en]
  );

  const canProceedFromStep2 = (): boolean => {
    if (activeScenario === 'carving') {
      return true; // Can analyze hex stream even without block device
    }
    return resolveMediaTarget() !== null;
  };

  const clearPreviewState = () => {
    previewReqIdRef.current += 1;
    setPreviewArtifactId(null);
    setPreviewBytes(null);
    setPreviewTruncatedHint(false);
    setPreviewCrc32(null);
    setPreviewValidation(null);
    if (previewImageUrl) {
      URL.revokeObjectURL(previewImageUrl);
      setPreviewImageUrl(null);
    }
    if (previewMediaUrl?.url) {
      URL.revokeObjectURL(previewMediaUrl.url);
      setPreviewMediaUrl(null);
    }
  };

  const resetResultFiltersBeforeRun = () => {
    setTriagePreset('all');
    setEntryStatusFilter('all');
    setGradeFilter('all');
    setSourceFilter('all');
    setSizeFilter('all');
    setTimeFilter('all');
    setHideNoiseArtifacts(false);
    setVisibleRowLimit(200);
    setArtifactExtFilter('all');
    setArtifactCollisionFilter('all');
    setArtifactValidationFilter('all');
    setPartitionFilter('all');
    setSelectedFolderPath('__ALL__');
    setExpandedFolders(new Set(['\\']));
  };

  const resetAllResultFiltersOnDocLoad = () => {
    setSelectedFolderPath('__ALL__');
    setArtifactSearchQuery('');
    setSearchMode('plain');
    setTriagePreset('all');
    setEntryStatusFilter('all');
    setGradeFilter('all');
    setSourceFilter('all');
    setSizeFilter('all');
    setCustomMinKb('');
    setCustomMaxKb('');
    setTimeFilter('all');
    setHideNoiseArtifacts(false);
    setHideDuplicateArtifacts(false);
    setVisibleRowLimit(200);
    setArtifactCategoryFilter('all');
    setArtifactExtFilter('all');
    setArtifactCollisionFilter('all');
    setArtifactValidationFilter('all');
    setPartitionFilter('all');
  };

  const handlePreviewArtifact = async (artifact: RecoveredFileArtifact) => {
    const reqId = ++previewReqIdRef.current;
    setPreviewArtifactId(artifact.id);
    setIsLoadingPreview(true);
    setPreviewBytes(null);
    setPreviewTruncatedHint(false);
    setPreviewCrc32(null);
    setPreviewValidation(null);
    if (previewImageUrl) {
      URL.revokeObjectURL(previewImageUrl);
      setPreviewImageUrl(null);
    }
    if (previewMediaUrl?.url) {
      URL.revokeObjectURL(previewMediaUrl.url);
      setPreviewMediaUrl(null);
    }
    try {
      let bytes: Uint8Array;
      let truncated = false;
      const PREVIEW_CAP_BYTES = 8 * 1024 * 1024;
      if (artifact.sizeBytes > PREVIEW_CAP_BYTES && artifact.streamExtractPayload) {
        const previewAbort = new AbortController();
        const chunks: Uint8Array[] = [];
        let collected = 0;
        await artifact.streamExtractPayload(
          chunk => {
            const need = Math.min(chunk.length, PREVIEW_CAP_BYTES - collected);
            if (need > 0) {
              chunks.push(need === chunk.length ? chunk : chunk.subarray(0, need));
              collected += need;
            }
            if (collected >= PREVIEW_CAP_BYTES) {
              truncated = true;
              previewAbort.abort();
            }
          },
          { signal: previewAbort.signal }
        );
        bytes = new Uint8Array(collected);
        let pos = 0;
        for (const c of chunks) {
          bytes.set(c, pos);
          pos += c.length;
        }
      } else {
        bytes = await artifact.extractPayload();
      }
      if (previewReqIdRef.current !== reqId) return;
      setPreviewBytes(bytes);
      setPreviewTruncatedHint(truncated);
      const crc = computeCrc32Ieee(bytes);
      setPreviewCrc32(`0x${crc.toString(16).toUpperCase().padStart(8, '0')}`);
      const liveVal = validateRecoveredContainerBytes(
        bytes,
        artifact.extension,
        artifact.zeroPaddedSectors ?? 0
      );
      setPreviewValidation(liveVal);

      const ext = artifact.extension.toLowerCase();
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext) && bytes.length > 0) {
        const mime =
          ext === 'png'
            ? 'image/png'
            : ext === 'gif'
            ? 'image/gif'
            : ext === 'webp'
            ? 'image/webp'
            : ext === 'bmp'
            ? 'image/bmp'
            : 'image/jpeg';
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        setPreviewImageUrl(URL.createObjectURL(new Blob([copy.buffer], { type: mime })));
      } else if (['mp4', 'webm', 'mov', 'mkv', 'mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext) && bytes.length > 0) {
        const isVideo = ['mp4', 'webm', 'mov', 'mkv'].includes(ext);
        const mime =
          ext === 'mp4'
            ? 'video/mp4'
            : ext === 'webm'
            ? 'video/webm'
            : ext === 'mov'
            ? 'video/quicktime'
            : ext === 'mkv'
            ? 'video/x-matroska'
            : ext === 'mp3'
            ? 'audio/mpeg'
            : ext === 'wav'
            ? 'audio/wav'
            : ext === 'ogg'
            ? 'audio/ogg'
            : ext === 'flac'
            ? 'audio/flac'
            : 'audio/mp4';
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        setPreviewMediaUrl({
          url: URL.createObjectURL(new Blob([copy.buffer], { type: mime })),
          kind: isVideo ? 'video' : 'audio',
          mime
        });
      }
    } catch {
      if (previewReqIdRef.current === reqId) {
        setPreviewBytes(new Uint8Array(0));
      }
    } finally {
      if (previewReqIdRef.current === reqId) {
        setIsLoadingPreview(false);
      }
    }
  };
  handlePreviewArtifactRef.current = handlePreviewArtifact;

  const {
    progressPct,
    setProgressPct,
    progressStatusText,
    setProgressStatusText,
    progressDetail,
    scanElapsedSec,
    scanEstimatedRemainingSec,
    logContainerRef,
    resetRunnerControllers,
    handleTogglePauseScan,
    handleFinishPausedWithPartialResults,
    handleCancelWizard,
    handleProbeScopePartitions,
    handleRunWizard,
    handleEscalateScanDepth,
    handleBrowsePartitionFiles,
    handleReturnToPartitionWorkbench
  } = useWizardScanRunner({
    isOpen,
    en,
    fallbackVersion: PROJECT_INFO.versionNumber,
    activeScenario,
    targetMode,
    currentDrive,
    deepRecoverStatus,
    badSectorRanges,
    resolveMediaTarget,
    getTargetLabel,
    fileFilterType,
    scanDepth,
    setScanDepth,
    scanDepthOverrides,
    setScanDepthOverrides,
    scanContinuationState,
    setScanContinuationState,
    scanScopeMode,
    setScanScopeMode,
    customStartLba,
    customEndLba,
    probedScopePartitions,
    setProbedScopePartitions,
    selectedScopePartitionIdx,
    setSelectedScopePartitionIdx,
    setIsProbingScopePartitions,
    includeJournalAndCarving,
    maxScanMb,
    cloneStartLba,
    cloneSectorSpan,
    carveTargetLba,
    carveInputHex,
    mftTargetLba,
    wipeMode,
    wipeSeedStr,
    wipeTargetLba,
    sanitizeApplyPatch,
    partitionIncludeBackupGpt,
    partitionIncludeMultiFs,
    selectedPartitionIds,
    setSelectedPartitionIds,
    setPatchTargetScheme,
    setPartitionBackupConfirmed,
    setPartitionDiffAckChecked,
    setLastAppliedPartitionPlan,
    savedPartitionWorkbench,
    setSavedPartitionWorkbench,
    isExecuting,
    setIsExecuting,
    isPaused,
    setIsPaused,
    setIsEscalatingScan,
    executionLog,
    setExecutionLog,
    setExecutionError,
    resultSummary,
    setResultSummary,
    recoveredArtifacts,
    setRecoveredArtifacts,
    setScanSessionNonce,
    setLoadedScanDocMeta,
    setStep,
    setSelectedArtifactIds,
    setExpandedFolders,
    setExportNotice,
    setLastDamageAuditText,
    setPatchedImageOutcome,
    setCompletionSummaryData,
    resetResultFiltersBeforeRun,
    clearPreviewBeforeRun: clearPreviewState,
    onPreviewArtifact: handlePreviewArtifact
  });

  const {
    abortExportRef,
    handleCancelExport,
    handleDownloadArtifact,
    handleExportArtifactCsv,
    handleDownloadSelectedZip,
    handleSaveSelectedToFolder,
    handleExportJsonReport,
    handleBatchDownloadAll,
    handleSaveScanDocument,
    handleLoadScanDocumentFile
  } = useWizardExportAndDocuments({
    isOpen,
    en,
    fallbackVersion: PROJECT_INFO.versionNumber,
    activeScenario,
    setActiveScenario,
    targetMode,
    currentDrive,
    localFile,
    localSectorSize,
    deepRecoverStatus,
    resolveMediaTarget,
    getTargetLabel,
    sourceDiskName: sourceDiskInfo?.displayName,
    gradedArtifacts,
    filteredArtifacts,
    selectedArtifactIds,
    setSelectedArtifactIds,
    preserveFolderStructure,
    isExecuting,
    executionLog,
    setExecutionLog,
    setExecutionError,
    resultSummary,
    setResultSummary,
    recoveredArtifacts,
    setRecoveredArtifacts,
    setScanSessionNonce,
    setIsExportingSelection,
    setExportProgress,
    setLastDamageAuditText,
    setExportNotice,
    setPatchedImageOutcome,
    completionSummaryData,
    setCompletionSummaryData,
    isSavingScanDoc,
    setIsSavingScanDoc,
    setLoadedScanDocMeta,
    scanDocInputRef,
    fileFilterType,
    setFileFilterType,
    scanDepth,
    setScanDepth,
    scanDepthOverrides,
    setScanDepthOverrides,
    activeDepthIsCustom: activeDepthProfile.isCustom,
    scanScopeMode,
    setScanScopeMode,
    customStartLba,
    setCustomStartLba,
    customEndLba,
    setCustomEndLba,
    includeJournalAndCarving,
    setIncludeJournalAndCarving,
    setPreserveFolderStructure,
    maxScanMb,
    setMaxScanMb,
    cloneStartLba,
    setCloneStartLba,
    cloneSectorSpan,
    setCloneSectorSpan,
    carveTargetLba,
    setCarveTargetLba,
    carveInputHex,
    setCarveInputHex,
    mftTargetLba,
    setMftTargetLba,
    wipeMode,
    setWipeMode,
    wipeSeedStr,
    setWipeSeedStr,
    wipeTargetLba,
    setWipeTargetLba,
    sanitizeApplyPatch,
    setSanitizeApplyPatch,
    setScanContinuationState,
    setSavedPartitionWorkbench,
    setLastAppliedPartitionPlan,
    setPartitionBackupConfirmed,
    setPartitionDiffAckChecked,
    setSelectedPartitionIds,
    setPatchTargetScheme,
    setExpandedFolders,
    resetAllResultFiltersOnDocLoad,
    clearPreviewState,
    setStep,
    setProgressPct,
    setProgressStatusText,
    onPreviewArtifact: handlePreviewArtifact
  });

  if (!isOpen) return null;

  const handleResetWizard = () => {
    resetRunnerControllers();
    abortExportRef();
    clearPreviewState();

    const selectableDrives = drives.filter(canUseDrive);
    setActiveScenario('deleted_files');
    setStep(1);
    setTargetMode(selectableDrives.length > 0 ? 'drive' : 'file');
    setTargetDriveId(
      selectableDrives.some(d => d.id === selectedDriveId)
        ? selectedDriveId
        : selectableDrives[0]?.id || drives[0]?.id || ''
    );
    setLocalFile(null);
    setLocalSectorSize(512);
    setUnlockedOverlays(prev => {
      wipeAllDecryptedOverlays(prev);
      return [];
    });
    setIsUnlockModalOpen(false);
    setIsDraggingFile(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }

    setIsExecuting(false);
    setExecutionLog([]);
    setExecutionError(null);
    setResultSummary(null);
    setRecoveredArtifacts([]);
    setScanSessionNonce(n => n + 1);
    setIsCompletionModalOpen(false);
    setCompletionSummaryData({
      scenarioTitle: 'Data Recovery',
      driveModel: 'No Target',
      totalFilesScanCount: 0,
      recoveredFilesCount: 0,
      successRatePct: 0,
      totalBytesFormatted: '0 B',
      durationSeconds: 0,
      recoveredItemList: []
    });

    setFileFilterType('all');
    setScanDepth('deep');
    setScanDepthOverrides({});
    setShowCustomDepthDrawer(false);
    setScanContinuationState(null);
    setIsEscalatingScan(false);
    setScanScopeMode('full_media');
    setCustomStartLba(0);
    setCustomEndLba(0);
    setProbedScopePartitions([]);
    setSelectedScopePartitionIdx(0);
    setIsProbingScopePartitions(false);
    setIncludeJournalAndCarving(true);
    setPreserveFolderStructure(true);
    setPartitionIncludeBackupGpt(true);
    setPartitionIncludeMultiFs(true);
    setSelectedPartitionIds(new Set());
    setPatchTargetScheme('GPT');
    setPartitionBackupConfirmed(false);
    setPartitionDiffAckChecked(false);
    setIsApplyingPartitionPatch(false);
    setLastAppliedPartitionPlan(null);
    setSavedPartitionWorkbench(null);
    setMaxScanMb(32);
    setCloneStartLba(0);
    setCloneSectorSpan(2048);
    setCarveTargetLba(0);
    setCarveInputHex('');
    setMftTargetLba(2048);
    setWipeMode(3);
    setWipeSeedStr('0x123456789ABCDEF0');
    setWipeTargetLba(0);
    setSanitizeApplyPatch(false);

    setSelectedArtifactIds(new Set());
    resetAllResultFiltersOnDocLoad();
    setSortField('grade');
    setSortDir('desc');
    setExpandedFolders(new Set(['\\']));
    setShowFolderTree(true);
    setIsExportingSelection(false);
    setExportProgress(null);
    setLastDamageAuditText(null);
    setExportNotice(null);
    setPatchedImageOutcome(null);

    setPreviewMode('auto');
    setIsLoadingPreview(false);
    setLoadedScanDocMeta(null);
    setIsSavingScanDoc(false);
    if (scanDocInputRef.current) {
      scanDocInputRef.current.value = '';
    }
  };

  const handleSelectSafeGradeOnly = () => {
    const hasRecoveryTargets = filteredArtifacts.some(a => !isExistingFolderFile(a));
    const safeIds = new Set(
      filteredArtifacts
        .filter(
          a =>
            (!hasRecoveryTargets || !isExistingFolderFile(a)) &&
            (a.recoverabilityGrade === 'A' || a.recoverabilityGrade === 'B')
        )
        .map(a => a.id)
    );
    setSelectedArtifactIds(safeIds);
  };

  const handleSwitchResultViewMode = (nextMode: RecoveryUiMode) => {
    setWizardUiMode(nextMode);
    saveRecoveryUiMode(nextMode);
    onChangeUiMode?.(nextMode);
    if (nextMode === 'easy') {
      // Clear expert-only filters that are hidden in Simple Explorer View
      setSearchMode('plain');
      setTriagePreset('all');
      setGradeFilter('all');
      setSourceFilter('all');
      setSizeFilter('all');
      setCustomMinKb('');
      setCustomMaxKb('');
      setTimeFilter('all');
      setArtifactExtFilter('all');
      setArtifactCollisionFilter('all');
      setArtifactValidationFilter('all');
      setPartitionFilter('all');
      setHideNoiseArtifacts(false);
      setHideDuplicateArtifacts(false);
    }
  };

  const handleResetSimpleFilters = () => {
    setSelectedFolderPath('__ALL__');
    setEntryStatusFilter('all');
    setArtifactCategoryFilter('all');
    setArtifactSearchQuery('');
    setTriagePreset('all');
    setPartitionFilter('all');
    setHideNoiseArtifacts(false);
    setHideDuplicateArtifacts(false);
  };

  const handleClearContentFiltersKeepFolder = () => {
    setEntryStatusFilter('all');
    setArtifactCategoryFilter('all');
    setArtifactSearchQuery('');
    setTriagePreset('all');
    setHideNoiseArtifacts(false);
    setHideDuplicateArtifacts(false);
  };

  const datasetResetKey = `${scanSessionNonce}-${resultSummary?.type || 'none'}-${loadedScanDocMeta?.fileName || 'live'}`;

  const handleSortHeaderClick = (field: RecoverySortField, defaultDir: 'asc' | 'desc') => {
    if (sortField === field) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(defaultDir);
    }
  };


  const handleTogglePartitionSelection = (id: string) => {
    setSelectedPartitionIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectOptimalNonOverlappingPartitions = () => {
    if (resultSummary?.type !== 'lost_partition') return;
    const optimalIds = resultSummary.result.partitions
      .map((p, idx) => ({
        p,
        id: p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`
      }))
      .filter(x => x.p.recommendedSelected)
      .map(x => x.id);
    setSelectedPartitionIds(new Set(optimalIds));
  };

  const handleSelectAllPartitions = (selectAll: boolean) => {
    if (resultSummary?.type !== 'lost_partition') return;
    if (!selectAll) {
      setSelectedPartitionIds(new Set());
      return;
    }
    setSelectedPartitionIds(
      new Set(
        resultSummary.result.partitions.map(
          (p, idx) => p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`
        )
      )
    );
  };

  const handleDownloadPartitionBackupSnapshot = () => {
    if (!activePartitionPatchPlan) return;
    const stamp = Date.now();
    triggerBlobDownload(
      activePartitionPatchPlan.backupPackageJson,
      `DiskSentinel-LBA-Backup-${stamp}.bak.json`,
      'application/json'
    );
    setPartitionBackupConfirmed(true);
    setExportNotice(
      en
        ? `Saved pre-patch LBA rollback snapshot (DiskSentinel-LBA-Backup-${stamp}.bak.json). Verified safety check enabled.`
        : `패치 적용 전 원본 LBA 백업 스냅샷(DiskSentinel-LBA-Backup-${stamp}.bak.json)을 저장했습니다. 이제 안전 패치를 적용할 수 있습니다.`
    );
  };

  const handleApplyVerifiedPartitionPatch = async () => {
    if (resultSummary?.type !== 'lost_partition' || !activePartitionPatchPlan) return;
    const mediaTarget = resolveMediaTarget();
    if (!mediaTarget) return;
    setExecutionError(null);
    setIsApplyingPartitionPatch(true);
    try {
      const segments = applyPatchPlanSegmentsPreview(activePartitionPatchPlan);
      const outcome = await applyMultiSegmentPatchToMountedOrLocalImage(mediaTarget, segments);
      setLastAppliedPartitionPlan(activePartitionPatchPlan);
      setPatchedImageOutcome(outcome);
      setExportNotice(outcome.message);
      setExecutionLog(prev => [
        ...prev,
        `[${activePartitionPatchPlan.targetScheme} Patch] ${outcome.message} (CRC32=${outcome.crc32Hex})`
      ]);
    } catch (err: any) {
      setExecutionError(err?.message || String(err));
    } finally {
      setIsApplyingPartitionPatch(false);
    }
  };

  const handleRollbackPatchedPartitionTable = async () => {
    if (!lastAppliedPartitionPlan) return;
    const mediaTarget = resolveMediaTarget();
    if (!mediaTarget) return;
    setExecutionError(null);
    setIsApplyingPartitionPatch(true);
    try {
      const rollbackSegments = buildRollbackRestoreSegmentsFromPlan(lastAppliedPartitionPlan);
      const outcome = await applyMultiSegmentPatchToMountedOrLocalImage(mediaTarget, rollbackSegments);
      setLastAppliedPartitionPlan(null);
      setPatchedImageOutcome(outcome);
      setExportNotice(
        en
          ? `Rolled back partition table to pre-patch state (${outcome.crc32Hex}).`
          : `파티션 테이블을 패치 이전 원본 상태로 안전하게 롤백했습니다 (${outcome.crc32Hex}).`
      );
      setExecutionLog(prev => [
        ...prev,
        `[Partition Rollback] Restored original LBA sectors (${outcome.crc32Hex}).`
      ]);
    } catch (err: any) {
      setExecutionError(err?.message || String(err));
    } finally {
      setIsApplyingPartitionPatch(false);
    }
  };

  const handleApplySanitizePatchNow = async () => {
    if (resultSummary?.type !== 'sanitize') return;
    if (readOnlyLocked) {
      setExecutionError(
        en
          ? 'Read-Only Forensic Lock is active. Unlock Read-Only Lock before writing wipe patterns.'
          : '포렌식 읽기 전용 잠금이 활성화되어 있습니다. 소거 패치를 기록하려면 읽기 전용 잠금을 해제하세요.'
      );
      return;
    }
    const mediaTarget = resolveMediaTarget();
    if (!mediaTarget) return;
    setExecutionError(null);
    try {
      const patchBytes = new Uint8Array(resultSummary.audit.gen.bytes);
      const outcome = await applyPatchToMountedOrLocalImage(
        mediaTarget,
        resultSummary.audit.targetLba * resultSummary.audit.sectorSize,
        patchBytes
      );
      setPatchedImageOutcome(outcome);
      setExportNotice(outcome.message);
      setExecutionLog(prev => [...prev, `[Sanitize Patch] ${outcome.message} (CRC32=${outcome.crc32Hex})`]);
      setResultSummary({
        type: 'sanitize',
        audit: {
          ...resultSummary.audit,
          verify: {
            ...resultSummary.audit.verify,
            verifiedClean: true,
            residualNonMatchingBytes: 0
          }
        }
      });
    } catch (err: unknown) {
      setExecutionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileChosen = (file: File | null | undefined) => {
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.dsscan.json')) {
      void handleLoadScanDocumentFile(file);
      return;
    }
    setUnlockedOverlays(prev => {
      wipeAllDecryptedOverlays(prev);
      return [];
    });
    setLocalFile(file);
    setTargetMode('file');
    setExecutionError(null);
  };

  const hasPreservedResults =
    recoveredArtifacts.length > 0 || resultSummary !== null || executionLog.length > 0;

  return (
    <>
      <input
        ref={scanDocInputRef}
        type="file"
        accept=".json,.dsscan.json,application/json"
        className="hidden"
        onChange={e => void handleLoadScanDocumentFile(e.target.files?.[0])}
      />
      <div
        className={
          isStandaloneWindow
            ? 'fixed inset-0 z-50 flex flex-col bg-white dark:bg-[#0F172A] select-none overflow-hidden'
            : 'fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-3 bg-slate-950/80 backdrop-blur-xs select-none'
        }
        onClick={() => {
          if (!isStandaloneWindow && !isExecuting && !isResizingWindow) {
            onClose();
          }
        }}
        role={isStandaloneWindow ? 'main' : 'dialog'}
        aria-modal={isStandaloneWindow ? undefined : true}
      >
        <div
          style={
            isStandaloneWindow
              ? undefined
              : {
                  width: `${effectiveModalWidth}px`,
                  height: `${effectiveModalHeight}px`,
                  maxWidth: 'calc(100vw - 16px)',
                  maxHeight: 'calc(100vh - 16px)'
                }
          }
          className={
            isStandaloneWindow
              ? 'relative w-full h-full bg-white dark:bg-[#0F172A] overflow-hidden flex flex-col'
              : `relative bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl overflow-hidden flex flex-col ${
                  isResizingWindow ? '' : 'transition-[width,height] duration-150 ease-out'
                }`
          }
          onClick={isStandaloneWindow ? undefined : e => e.stopPropagation()}
        >
          {/* Interactive Resize Handles (Edges + Corners) when docked as an overlay window */}
          {!isStandaloneWindow && (
            <WizardResizeHandles en={en} onStartResize={startWindowResize} />
          )}

          {/* Header */}
          <div
            onDoubleClick={isStandaloneWindow ? undefined : () => setIsMaximized(prev => !prev)}
            className="flex items-center justify-between gap-2 px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] shrink-0"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 rounded-md bg-blue-600/10 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 shrink-0">
                <Wand2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                    {en ? 'Comprehensive Data Recovery & Partition Wizard' : '통합 데이터 복구 및 파티션 마법사'}
                  </h2>
                  {isStandaloneWindow && (
                    <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400 whitespace-nowrap">
                      · {en ? 'Standalone Window' : '독립 창'}
                    </span>
                  )}
                  {deepRecoverStatus && (
                    <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                      ·{' '}
                      {deepRecoverStatus.nativeDllLoaded
                        ? `DiskSentinelDeepRecover.dll v${deepRecoverStatus.version}`
                        : `Web Parity Engine (${deepRecoverStatus.version})`}
                    </span>
                  )}
                  {!isStandaloneWindow && (
                    <span className="hidden md:inline text-[10px] font-mono tabular-nums text-slate-400">
                      ({effectiveModalWidth}×{effectiveModalHeight})
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {en
                    ? 'Full-media NTFS / FAT32 / exFAT & 16+ signature recovery · Portable scan document save/load'
                    : '전체 미디어 NTFS·FAT32·exFAT 및 16+ 시그니처 심층 복구 · 스캔 결과 문서 저장/불러오기(재스캔 생략)'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {onToggleReadOnlyLock && (
                <button
                  type="button"
                  aria-pressed={readOnlyLocked}
                  onClick={onToggleReadOnlyLock}
                  title={
                    readOnlyLocked
                      ? en
                        ? 'Forensic Read-Only Lock active: prevents partition table writes'
                        : '읽기 전용 보호 잠금 활성: 파티션 패치 등 디스크 쓰기를 차단합니다'
                      : en
                      ? 'Write-enabled mode: click to re-enable Read-Only Lock'
                      : '쓰기 허용 상태: 클릭하면 읽기 전용 잠금을 다시 켭니다'
                  }
                  className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    readOnlyLocked
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                  }`}
                >
                  {readOnlyLocked ? (
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="hidden lg:inline">
                    {readOnlyLocked
                      ? en ? 'Read-Only ON' : '읽기 전용 ON'
                      : en ? 'Read-Only Unlocked' : '읽기 전용 해제됨'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsUnlockModalOpen(true)}
                disabled={isExecuting || !resolveBaseMediaTarget()}
                title={
                  en
                    ? 'Unlock BitLocker (-FVE-FS-) or Linux LUKS encrypted volumes in volatile memory'
                    : 'BitLocker (-FVE-FS-) 또는 Linux LUKS 암호화 볼륨을 메모리에서 복호화 잠금 해제'
                }
                className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 ${
                  unlockedOverlays.length > 0
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline">
                  {unlockedOverlays.length > 0
                    ? en
                      ? `Decrypted (${unlockedOverlays.length})`
                      : `복호화됨 (${unlockedOverlays.length})`
                    : en
                    ? 'BitLocker / LUKS'
                    : '암호볼륨 해제'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => scanDocInputRef.current?.click()}
                disabled={isExecuting}
                title={en ? 'Load a saved .dsscan.json document to recover without re-scanning' : '저장된 스캔 결과 문서(.dsscan.json)를 열어 재스캔 없이 복구'}
                className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span className="hidden sm:inline">{en ? 'Load Scan Doc' : '스캔 문서 열기'}</span>
              </button>
              {hasPreservedResults && !isExecuting && (
                <button
                  type="button"
                  onClick={() => void handleSaveScanDocument()}
                  disabled={isSavingScanDoc}
                  title={en ? 'Save scan results & payloads as a portable document (.dsscan.json)' : '현재 스캔 결과를 문서(.dsscan.json)로 저장해 나중에 재스캔 없이 복구'}
                  className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {isSavingScanDoc
                      ? en ? 'Saving...' : '저장 중...'
                      : en ? 'Save Scan Doc' : '스캔 문서 저장'}
                  </span>
                </button>
              )}
              {!isStandaloneWindow && (
                <button
                  type="button"
                  onClick={() => setIsMaximized(prev => !prev)}
                  title={isMaximized ? (en ? 'Restore Window Size' : '이전 창 크기로 복원') : (en ? 'Maximize Wizard Window' : '복구 마법사 창 최대화')}
                  className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  {isMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>
              )}
              <button
                type="button"
                onClick={handleResetWizard}
                disabled={isExecuting || isExportingSelection}
                title={en ? 'Reset all wizard options, target, and results' : '마법사 단계·대상·옵션 및 결과를 처음 상태로 초기화'}
                className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden md:inline">{en ? 'Reset' : '초기화'}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className={
                  isStandaloneWindow
                    ? 'px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0'
                    : 'p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer shrink-0'
                }
              >
                <X className="w-4 h-4" />
                {isStandaloneWindow && <span>{en ? 'Close Window' : '창 닫기'}</span>}
              </button>
            </div>
          </div>

          {/* Clickable Step Indicator Bar (navigating between steps preserves all results) */}
          <WizardStepIndicator
            en={en}
            step={step}
            isExecuting={isExecuting}
            canProceedFromStep2={canProceedFromStep2()}
            hasPreservedResults={hasPreservedResults}
            recoveredCount={recoveredArtifacts.length}
            onSelectStep={setStep}
          />

          {/* Wizard Body */}
          <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable] p-5 sm:p-6 space-y-5 text-slate-800 dark:text-slate-200 text-xs sm:text-sm select-text">
            {hasPreservedResults && !isExecuting && step < 4 && (
              <WizardPreservedResultsBanner
                en={en}
                recoveredCount={recoveredArtifacts.length}
                logCount={executionLog.length}
                onReturnToResults={() => setStep(4)}
              />
            )}
            {step === 1 && (
              <WizardStep1Scenario
                en={en}
                wizardUiMode={wizardUiMode}
                activeScenario={activeScenario}
                onSelectScenario={setActiveScenario}
                onSwitchUiMode={nextMode => {
                  setWizardUiMode(nextMode);
                  saveRecoveryUiMode(nextMode);
                  onChangeUiMode?.(nextMode);
                  if (!isEverydayWizardScenario(activeScenario)) {
                    setActiveScenario('deleted_files');
                  }
                }}
                onOpenScanDocument={() => scanDocInputRef.current?.click()}
                onOpenWorkbenchTool={onOpenWorkbenchTool}
                badSectorRanges={badSectorRanges}
                readOnlyLocked={readOnlyLocked}
                onUnlockReadOnly={onToggleReadOnlyLock}
              />
            )}

            {step === 2 && (
              <WizardStep2Target
                en={en}
                drives={drives}
                targetMode={targetMode}
                onChangeTargetMode={setTargetMode}
                targetDriveId={targetDriveId}
                onChangeTargetDriveId={setTargetDriveId}
                localFile={localFile}
                onSetLocalFile={setLocalFile}
                localSectorSize={localSectorSize}
                onChangeLocalSectorSize={setLocalSectorSize}
                isDraggingFile={isDraggingFile}
                onChangeDraggingFile={setIsDraggingFile}
                fileInputRef={fileInputRef}
                onFileChosen={handleFileChosen}
                hasBaseMediaTarget={Boolean(resolveBaseMediaTarget())}
                unlockedOverlays={unlockedOverlays}
                onOpenUnlockModal={() => setIsUnlockModalOpen(true)}
              />
            )}

            {step === 3 && (
              <WizardStep3Config
                en={en}
                activeScenario={activeScenario}
                targetLabel={getTargetLabel()}
                executionError={executionError}
                activeDeletedPresetId={activeDeletedPresetId}
                applyDeletedFilePreset={applyDeletedFilePreset}
                fileFilterType={fileFilterType}
                setFileFilterType={setFileFilterType}
                scanDepth={scanDepth}
                setScanDepth={setScanDepth}
                setScanDepthOverrides={setScanDepthOverrides}
                activeDepthProfile={activeDepthProfile}
                depthRecommendation={depthRecommendation}
                showCustomDepthDrawer={showCustomDepthDrawer}
                setShowCustomDepthDrawer={setShowCustomDepthDrawer}
                includeJournalAndCarving={includeJournalAndCarving}
                setIncludeJournalAndCarving={setIncludeJournalAndCarving}
                preserveFolderStructure={preserveFolderStructure}
                setPreserveFolderStructure={setPreserveFolderStructure}
                maxScanMb={maxScanMb}
                setMaxScanMb={setMaxScanMb}
                hasMediaTarget={Boolean(resolveMediaTarget())}
                isProbingScopePartitions={isProbingScopePartitions}
                onProbeScopePartitions={() => void handleProbeScopePartitions()}
                scanScopeMode={scanScopeMode}
                setScanScopeMode={setScanScopeMode}
                probedScopePartitions={probedScopePartitions}
                selectedScopePartitionIdx={selectedScopePartitionIdx}
                setSelectedScopePartitionIdx={setSelectedScopePartitionIdx}
                customStartLba={customStartLba}
                setCustomStartLba={setCustomStartLba}
                customEndLba={customEndLba}
                setCustomEndLba={setCustomEndLba}
                partitionIncludeBackupGpt={partitionIncludeBackupGpt}
                setPartitionIncludeBackupGpt={setPartitionIncludeBackupGpt}
                partitionIncludeMultiFs={partitionIncludeMultiFs}
                setPartitionIncludeMultiFs={setPartitionIncludeMultiFs}
                onBackToStep1={() => {
                  setActiveScenario('deleted_files');
                  setStep(1);
                }}
                badSectorRanges={badSectorRanges}
                readOnlyLocked={readOnlyLocked}
                onUnlockReadOnly={onToggleReadOnlyLock}
                onOpenWorkbenchTool={onOpenWorkbenchTool}
              />
            )}

            {step === 4 && (
              <div className="space-y-4">
                {isExecuting &&
                !(
                  (activeScenario === 'deleted_files' || activeScenario === 'formatted_drive') &&
                  gradedArtifacts.length > 0
                ) ? (
                  <WizardStep4InitialProgress
                    en={en}
                    isPaused={isPaused}
                    activeScenario={activeScenario}
                    progressPct={progressPct}
                    progressStatusText={progressStatusText}
                    progressDetail={progressDetail}
                    scanElapsedSec={scanElapsedSec}
                    scanEstimatedRemainingSec={scanEstimatedRemainingSec}
                    executionLog={executionLog}
                    logContainerRef={logContainerRef}
                    formatTimeDisplay={formatTimeDisplay}
                    onTogglePauseScan={handleTogglePauseScan}
                    onFinishPartial={handleFinishPausedWithPartialResults}
                    onCancelWizard={handleCancelWizard}
                  />
                ) : (
                  <div className="space-y-4">
                    <WizardStep4UnifiedBanner
                      en={en}
                      isExecuting={isExecuting}
                      isPaused={isPaused}
                      isEscalatingScan={isEscalatingScan}
                      isSavingScanDoc={isSavingScanDoc}
                      activeScenario={activeScenario}
                      wizardUiMode={wizardUiMode}
                      executionError={executionError}
                      progressPct={progressPct}
                      progressStatusText={progressStatusText}
                      progressDetail={progressDetail}
                      scanElapsedSec={scanElapsedSec}
                      scanEstimatedRemainingSec={scanEstimatedRemainingSec}
                      gradedArtifactsCount={gradedArtifacts.length}
                      recoveredFilesCount={completionSummaryData.recoveredFilesCount}
                      gradeSummaryCounts={gradeSummaryCounts}
                      resultSummary={resultSummary}
                      formatTimeDisplay={formatTimeDisplay}
                      onTogglePauseScan={handleTogglePauseScan}
                      onFinishPartial={handleFinishPausedWithPartialResults}
                      onCancelWizard={handleCancelWizard}
                      onSwitchResultViewMode={handleSwitchResultViewMode}
                      onSaveScanDocument={() => void handleSaveScanDocument()}
                      onOpenCompletionModal={() => setIsCompletionModalOpen(true)}
                    />

                    <WizardStep4ScenarioBanners
                      en={en}
                      isExecuting={isExecuting}
                      wizardUiMode={wizardUiMode}
                      resultSummary={resultSummary}
                      scanContinuationState={scanContinuationState}
                      loadedScanDocMeta={loadedScanDocMeta}
                      activeDepthProfile={activeDepthProfile}
                      onEscalateScanDepth={(depth, overrides) => void handleEscalateScanDepth(depth, overrides)}
                      isExportingSelection={isExportingSelection}
                      exportProgress={exportProgress}
                      onCancelExport={handleCancelExport}
                      exportNotice={exportNotice}
                      lastDamageAuditText={lastDamageAuditText}
                      patchedImageOutcome={patchedImageOutcome}
                      savedPartitionWorkbench={savedPartitionWorkbench}
                      onReturnToPartitionWorkbench={handleReturnToPartitionWorkbench}
                      hasBaseMediaTarget={Boolean(resolveBaseMediaTarget())}
                      onOpenUnlockModal={() => setIsUnlockModalOpen(true)}
                      canPatchImage={targetMode === 'file' || isBrowserMountedDrive(currentDrive)}
                      readOnlyLocked={readOnlyLocked}
                      onUnlockReadOnly={onToggleReadOnlyLock}
                      selectedPartitionIds={selectedPartitionIds}
                      onTogglePartitionSelection={handleTogglePartitionSelection}
                      onSelectOptimalNonOverlappingPartitions={handleSelectOptimalNonOverlappingPartitions}
                      onSelectAllPartitions={handleSelectAllPartitions}
                      patchTargetScheme={patchTargetScheme}
                      onChangePatchTargetScheme={setPatchTargetScheme}
                      activePartitionPatchPlan={activePartitionPatchPlan}
                      partitionBackupConfirmed={partitionBackupConfirmed}
                      partitionDiffAckChecked={partitionDiffAckChecked}
                      onToggleDiffAck={setPartitionDiffAckChecked}
                      onDownloadPartitionBackupSnapshot={handleDownloadPartitionBackupSnapshot}
                      onApplyVerifiedPartitionPatch={() => void handleApplyVerifiedPartitionPatch()}
                      onRollbackPatchedPartitionTable={() => void handleRollbackPatchedPartitionTable()}
                      hasSessionRollback={Boolean(lastAppliedPartitionPlan)}
                      isApplyingPartitionPatch={isApplyingPartitionPatch}
                      onBrowsePartitionFiles={partition => void handleBrowsePartitionFiles(partition)}
                      wipeTargetLba={wipeTargetLba}
                      onApplySanitizePatchNow={() => void handleApplySanitizePatchNow()}
                      badSectorRanges={badSectorRanges}
                      onOpenWorkbenchTool={onOpenWorkbenchTool}
                    />

                    {/* Step 4 Interactive File Workbench: Simple Explorer View (Default) OR Full Expert Forensic Workbench */}
                    {resultSummary?.type !== 'lost_partition' && gradedArtifacts.length > 0 ? (
                      wizardUiMode === 'easy' ? (
                        <SimpleExplorerFileView
                          en={en}
                          datasetResetKey={datasetResetKey}
                          workbenchPaneHeightPx={workbenchPaneHeightPx}
                          sourceDiskInfo={sourceDiskInfo}
                          gradedArtifacts={gradedArtifacts}
                          filteredArtifacts={filteredArtifacts}
                          visibleRowLimit={visibleRowLimit}
                          onShowMoreRows={() => setVisibleRowLimit(prev => prev + 200)}
                          folderTree={folderTree}
                          selectedFolderPath={selectedFolderPath}
                          onSelectFolderPath={setSelectedFolderPath}
                          expandedFolders={expandedFolders}
                          onToggleExpandFolder={path =>
                            setExpandedFolders(prev => {
                              const next = new Set(prev);
                              if (next.has(path)) next.delete(path);
                              else next.add(path);
                              return next;
                            })
                          }
                          showFolderTree={showFolderTree}
                          onToggleShowFolderTree={() => setShowFolderTree(prev => !prev)}
                          selectedArtifactIds={selectedArtifactIds}
                          onSetSelectedArtifactIds={setSelectedArtifactIds}
                          entryStatusFilter={entryStatusFilter}
                          onChangeEntryStatusFilter={setEntryStatusFilter}
                          artifactCategoryFilter={artifactCategoryFilter}
                          onChangeCategoryFilter={setArtifactCategoryFilter}
                          artifactSearchQuery={artifactSearchQuery}
                          onChangeSearchQuery={setArtifactSearchQuery}
                          sortField={sortField}
                          sortDir={sortDir}
                          onChangeSort={(field, dir) => {
                            setSortField(field);
                            setSortDir(dir);
                          }}
                          onSelectSafeOnly={handleSelectSafeGradeOnly}
                          onResetFilters={handleResetSimpleFilters}
                          onClearContentFiltersKeepFolder={handleClearContentFiltersKeepFolder}
                          gradeSummaryCounts={gradeSummaryCounts}
                          hideNoiseArtifacts={hideNoiseArtifacts}
                          hideDuplicateArtifacts={hideDuplicateArtifacts}
                          onToggleCleanView={() => {
                            const next = !(hideNoiseArtifacts && hideDuplicateArtifacts);
                            setHideNoiseArtifacts(next);
                            setHideDuplicateArtifacts(next);
                          }}
                          preserveFolderStructure={preserveFolderStructure}
                          onChangePreserveFolderStructure={setPreserveFolderStructure}
                          isExportingSelection={isExportingSelection}
                          onSaveSelectedToFolder={() => void handleSaveSelectedToFolder()}
                          onDownloadSelectedZip={() => void handleDownloadSelectedZip()}
                          onExportCsv={handleExportArtifactCsv}
                          onPreviewArtifact={artifact => void handlePreviewArtifact(artifact)}
                          onDownloadArtifact={artifact => void handleDownloadArtifact(artifact)}
                          previewArtifact={previewArtifact}
                          isLoadingPreview={isLoadingPreview}
                          previewBytes={previewBytes}
                          previewTruncatedHint={previewTruncatedHint}
                          previewImageUrl={previewImageUrl}
                          previewMediaUrl={previewMediaUrl}
                          previewCrc32={previewCrc32}
                          previewValidation={previewValidation}
                          previewDerived={previewDerived}
                          previewMode={previewMode}
                          onChangePreviewMode={setPreviewMode}
                          partitionTabs={partitionTabs}
                          unassignedCarvedCount={unassignedCarvedCount}
                          partitionFilter={partitionFilter}
                          onChangePartitionFilter={next => {
                            setPartitionFilter(next);
                            setSelectedFolderPath('__ALL__');
                          }}
                          showPartitionBadge={hasMultiPartitions}
                        />
                      ) : (
                      <div className="space-y-2">
                        <WizardStep4Toolbar
                          en={en}
                          triagePreset={triagePreset}
                          setTriagePreset={setTriagePreset}
                          entryStatusFilter={entryStatusFilter}
                          setEntryStatusFilter={setEntryStatusFilter}
                          gradeSummaryCounts={gradeSummaryCounts}
                          gradedArtifactsCount={gradedArtifacts.length}
                          filteredArtifactsCount={filteredArtifacts.length}
                          selectedArtifactCount={selectedArtifactIds.size}
                          preserveFolderStructure={preserveFolderStructure}
                          setPreserveFolderStructure={setPreserveFolderStructure}
                          isExportingSelection={isExportingSelection}
                          onSelectSafeGradeOnly={handleSelectSafeGradeOnly}
                          onSaveSelectedToFolder={() => void handleSaveSelectedToFolder()}
                          onDownloadSelectedZip={() => void handleDownloadSelectedZip()}
                          onExportCsv={handleExportArtifactCsv}
                          onResetFilters={resetAllResultFiltersOnDocLoad}
                          showFolderTree={showFolderTree}
                          onToggleFolderTree={() => setShowFolderTree(prev => !prev)}
                          artifactSearchQuery={artifactSearchQuery}
                          setArtifactSearchQuery={setArtifactSearchQuery}
                          searchMode={searchMode}
                          onToggleSearchMode={() => setSearchMode(prev => (prev === 'plain' ? 'regex' : 'plain'))}
                          searchError={compiledSearch.error}
                          gradeFilter={gradeFilter}
                          setGradeFilter={setGradeFilter}
                          sourceFilter={sourceFilter}
                          setSourceFilter={setSourceFilter}
                          sizeFilter={sizeFilter}
                          setSizeFilter={setSizeFilter}
                          customMinKb={customMinKb}
                          setCustomMinKb={setCustomMinKb}
                          customMaxKb={customMaxKb}
                          setCustomMaxKb={setCustomMaxKb}
                          timeFilter={timeFilter}
                          setTimeFilter={setTimeFilter}
                          artifactCategoryFilter={artifactCategoryFilter}
                          setArtifactCategoryFilter={setArtifactCategoryFilter}
                          artifactExtFilter={artifactExtFilter}
                          setArtifactExtFilter={setArtifactExtFilter}
                          availableExtensions={availableExtensions}
                          artifactCollisionFilter={artifactCollisionFilter}
                          setArtifactCollisionFilter={setArtifactCollisionFilter}
                          artifactValidationFilter={artifactValidationFilter}
                          setArtifactValidationFilter={setArtifactValidationFilter}
                          hideNoiseArtifacts={hideNoiseArtifacts}
                          setHideNoiseArtifacts={setHideNoiseArtifacts}
                          hideDuplicateArtifacts={hideDuplicateArtifacts}
                          setHideDuplicateArtifacts={setHideDuplicateArtifacts}
                          resultSummary={resultSummary}
                          sourceDiskInfo={sourceDiskInfo}
                          partitionTabs={partitionTabs}
                          unassignedCarvedCount={unassignedCarvedCount}
                          partitionFilter={partitionFilter}
                          setPartitionFilter={next => {
                            setPartitionFilter(next);
                            setSelectedFolderPath('__ALL__');
                          }}
                        />

                        {/* Split Grid: Folder Tree (optional) + Artifact Table + Rich Multi-Format Preview Pane */}
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                          {showFolderTree && (
                            <WizardStep4FolderTree
                              en={en}
                              workbenchPaneHeightPx={workbenchPaneHeightPx}
                              sourceDiskInfo={sourceDiskInfo}
                              totalArtifactsCount={gradedArtifacts.length}
                              existingCount={gradeSummaryCounts.existingCount}
                              folderTree={folderTree}
                              selectedFolderPath={selectedFolderPath}
                              onSelectFolderPath={setSelectedFolderPath}
                              expandedFolders={expandedFolders}
                              onToggleExpandFolder={path =>
                                setExpandedFolders(prev => {
                                  const next = new Set(prev);
                                  if (next.has(path)) next.delete(path);
                                  else next.add(path);
                                  return next;
                                })
                              }
                            />
                          )}

                          <WizardStep4ArtifactTable
                            en={en}
                            showFolderTree={showFolderTree}
                            workbenchPaneHeightPx={workbenchPaneHeightPx}
                            sourceDiskInfo={sourceDiskInfo}
                            showPartitionBadge={hasMultiPartitions}
                            filteredArtifacts={filteredArtifacts}
                            visibleRowLimit={visibleRowLimit}
                            onShowMoreRows={() => setVisibleRowLimit(prev => prev + 200)}
                            selectedArtifactIds={selectedArtifactIds}
                            onChangeSelectedArtifactIds={setSelectedArtifactIds}
                            previewArtifactId={previewArtifactId}
                            sortField={sortField}
                            onSortHeaderClick={handleSortHeaderClick}
                            onPreviewArtifact={f => void handlePreviewArtifact(f)}
                            onDownloadArtifact={f => void handleDownloadArtifact(f)}
                            onResetFilters={resetAllResultFiltersOnDocLoad}
                          />

                          <WizardStep4PreviewPane
                            en={en}
                            showFolderTree={showFolderTree}
                            workbenchPaneHeightPx={workbenchPaneHeightPx}
                            sourceDiskInfo={sourceDiskInfo}
                            previewArtifact={previewArtifact}
                            previewMode={previewMode}
                            setPreviewMode={setPreviewMode}
                            previewTruncatedHint={previewTruncatedHint}
                            isLoadingPreview={isLoadingPreview}
                            previewBytes={previewBytes}
                            previewImageUrl={previewImageUrl}
                            previewMediaUrl={previewMediaUrl}
                            previewDerived={previewDerived}
                            previewCrc32={previewCrc32}
                            previewValidation={previewValidation}
                          />
                        </div>
                      </div>
                      )
                    ) : (
                      (resultSummary?.type === 'deleted_files' || resultSummary?.type === 'formatted_drive') && (
                        <div className="p-4 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] text-xs text-slate-600 dark:text-slate-400">
                          {resultSummary.encryptedVolumes && resultSummary.encryptedVolumes.length > 0
                            ? en
                              ? `Scan stopped over ${resultSummary.encryptedVolumes.map(v => v.kind).join('/')} encrypted ciphertext. Unlock the volume with its recovery key or passphrase before scanning for files.`
                              : `${resultSummary.encryptedVolumes.map(v => v.kind).join('/')} 암호화 볼륨으로 보호되어 파일 목록을 직접 해독할 수 없습니다. 복구 키/암호로 잠금을 해제한 뒤 다시 스캔해 주세요.`
                            : en
                            ? 'No matching deleted entries or file signatures were detected in the scanned range.'
                            : '스캔된 구간에서 조건에 일치하는 삭제 파일 또는 시그니처가 검출되지 않았습니다.'}
                        </div>
                      )
                    )}

                    <WizardStep4ExecutionLog
                      en={en}
                      wizardUiMode={wizardUiMode}
                      logExpanded={logExpanded}
                      onToggleLogExpanded={() => setLogExpanded(prev => !prev)}
                      executionLog={executionLog}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <WizardFooterNav
            en={en}
            step={step}
            isExecuting={isExecuting}
            isPaused={isPaused}
            isExportingSelection={isExportingSelection}
            hasPreservedResults={hasPreservedResults}
            canProceedFromStep2={canProceedFromStep2()}
            activeScenario={activeScenario}
            onPrevStep={() => setStep(prev => Math.max(1, prev - 1))}
            onNextStep={() => setStep(prev => prev + 1)}
            onViewResults={() => setStep(4)}
            onRunWizard={() => void handleRunWizard()}
            onTogglePauseScan={handleTogglePauseScan}
            onCancelWizard={handleCancelWizard}
            onResetWizard={handleResetWizard}
            onClose={onClose}
          />
        </div>
      </div>

      {/* Recovery Completion Summary Modal */}
      <RecoveryCompletionSummaryModal
        isOpen={isCompletionModalOpen}
        onClose={() => setIsCompletionModalOpen(false)}
        locale={locale}
        summaryData={
          sourceDiskInfo
            ? { ...completionSummaryData, driveModel: sourceDiskInfo.displayName }
            : completionSummaryData
        }
        onExportReport={handleExportJsonReport}
        onOpenFolder={recoveredArtifacts.length > 0 ? () => void handleBatchDownloadAll() : undefined}
        onDownloadItem={
          recoveredArtifacts.length > 0
            ? async (_idx, item) => {
                const match = recoveredArtifacts.find(a => a.id === item.id || a.name === item.name);
                if (match) await handleDownloadArtifact(match);
              }
            : undefined
        }
      />

      {/* BitLocker / LUKS Encrypted Volume Unlock Modal (Volatile RAM Only) */}
      <VolumeUnlockModal
        isOpen={isUnlockModalOpen}
        onClose={() => setIsUnlockModalOpen(false)}
        mediaTarget={resolveBaseMediaTarget()}
        targetLabel={getTargetLabel()}
        locale={locale}
        unlockedOverlays={unlockedOverlays}
        onVolumeUnlocked={overlay => {
          setUnlockedOverlays(prev => {
            const existing = prev.filter(o => o.volumeOffsetBytes === overlay.volumeOffsetBytes);
            wipeAllDecryptedOverlays(existing);
            return [...prev.filter(o => o.volumeOffsetBytes !== overlay.volumeOffsetBytes), overlay];
          });
          setExecutionLog(prev => [
            ...prev,
            `[Crypto Unlock] ${overlay.kind} volume unlocked in volatile RAM (${overlay.cipherSummary} · ${overlay.protectorSummary}).`
          ]);
        }}
        onLockOverlay={overlayId => {
          setUnlockedOverlays(prev => {
            const targetOv = prev.filter(o => o.id === overlayId);
            wipeAllDecryptedOverlays(targetOv);
            return prev.filter(o => o.id !== overlayId);
          });
          setExecutionLog(prev => [
            ...prev,
            `[Crypto Lock] Re-locked volume and zero-wiped key material from RAM.`
          ]);
        }}
        onLockAll={() => {
          setUnlockedOverlays(prev => {
            wipeAllDecryptedOverlays(prev);
            return [];
          });
          setExecutionLog(prev => [
            ...prev,
            `[Crypto Lock] All decrypted volume keys zero-wiped from RAM.`
          ]);
        }}
        onUnlockedAndStartScan={() => {
          if (step === 1 || step === 2 || step === 3 || step === 4) {
            void handleRunWizard();
          }
        }}
      />
    </>
  );
};
