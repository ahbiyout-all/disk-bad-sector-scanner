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
import {
  applyPatchPlanSegmentsPreview,
  buildPartitionTablePatchPlan,
  buildRollbackRestoreSegmentsFromPlan,
  PartitionPatchPlan
} from '../utils/partitionEnhancements';
import {
  DeepRecoverDllStatus,
  getDeepRecoverDllStatus
} from '../utils/deepRecoverDllBridge';
import { computeCrc32Ieee } from '../utils/storedZip';
import { WipePatternMode } from '../utils/recoveryDllBridge';
import { readMediaByteRange } from '../utils/recovery/recoveryMediaIo';
import { isTauriDesktopRuntime } from '../utils/nativeDriveEngine';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import { RecoverySummaryData } from './RecoveryCompletionSummaryModal';
import { WizardSecondaryModals } from './recoveryWizard/WizardSecondaryModals';
import {
  WizardResultSummary,
  WizardScenario
} from '../utils/scanResultDocument';
import {
  compileArtifactSearchMatcher,
  enrichArtifactWithGrading,
  isExistingFolderFile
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
import { WizardModalHeader } from './recoveryWizard/WizardModalHeader';
import { WizardStep4Workbench } from './recoveryWizard/WizardStep4Workbench';
import {
  WizardStep4ExecutionLog,
  WizardStep4ScenarioBanners
} from './recoveryWizard/WizardStep4ScenarioBanners';
import { WizardFooterNav } from './recoveryWizard/WizardFooterNav';
import {
  buildPreviewDerivedSummary,
  computeAvailableExtensions,
  computeGradeSummaryCounts,
  computePartitionTabsForArtifacts,
  filterAndSortRecoveryArtifacts,
  type RecoverySortField
} from '../utils/wizardStep4Export';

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
  const hasCustomizedStep3Ref = useRef<boolean>(false);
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
    searchMode,
    partitionFilter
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

  const partitionTabs = useMemo(
    () => computePartitionTabsForArtifacts(gradedArtifacts, resultSummary),
    [gradedArtifacts, resultSummary]
  );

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

  const scopedGradeSummaryCounts = useMemo(
    () =>
      partitionFilter === 'all'
        ? gradeSummaryCounts
        : computeGradeSummaryCounts(partitionScopedArtifacts),
    [partitionFilter, gradeSummaryCounts, partitionScopedArtifacts]
  );

  const availableExtensions = useMemo(
    () => computeAvailableExtensions(partitionScopedArtifacts),
    [partitionScopedArtifacts]
  );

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

  const previewDerived = useMemo(
    () => buildPreviewDerivedSummary(previewArtifact, previewBytes),
    [previewArtifact, previewBytes]
  );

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
    hasCustomizedStep3Ref.current = false;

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
      const readBackBytes = await readMediaByteRange(mediaTarget, resultSummary.audit.targetLba * resultSummary.audit.sectorSize, resultSummary.audit.sectorSize);
      let residual = 0;
      let firstMismatchOffset = -1;
      if (readBackBytes.length === patchBytes.length) {
        for (let i = 0; i < patchBytes.length; i++) {
          if (readBackBytes[i] !== patchBytes[i]) {
            if (firstMismatchOffset === -1) firstMismatchOffset = i;
            residual++;
          }
        }
      } else {
        residual = Math.abs(patchBytes.length - readBackBytes.length);
        firstMismatchOffset = Math.min(readBackBytes.length, patchBytes.length);
      }
      setResultSummary({
        type: 'sanitize',
        audit: {
          ...resultSummary.audit,
          verify: {
            ...resultSummary.audit.verify,
            checkedBytes: readBackBytes.length,
            verifiedClean: residual === 0,
            residualNonMatchingBytes: residual,
            firstMismatchOffset,
            crc32: readBackBytes.length === patchBytes.length ? computeCrc32Ieee(readBackBytes) : resultSummary.audit.verify.crc32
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

          <WizardModalHeader
            en={en}
            isStandaloneWindow={isStandaloneWindow}
            isMaximized={isMaximized}
            effectiveModalWidth={effectiveModalWidth}
            effectiveModalHeight={effectiveModalHeight}
            deepRecoverStatus={deepRecoverStatus}
            readOnlyLocked={readOnlyLocked}
            onToggleReadOnlyLock={onToggleReadOnlyLock}
            isExecuting={isExecuting}
            isExportingSelection={isExportingSelection}
            hasBaseMediaTarget={Boolean(resolveBaseMediaTarget())}
            unlockedOverlaysCount={unlockedOverlays.length}
            hasPreservedResults={hasPreservedResults}
            isSavingScanDoc={isSavingScanDoc}
            onToggleMaximize={() => setIsMaximized(prev => !prev)}
            onOpenUnlockModal={() => setIsUnlockModalOpen(true)}
            onTriggerLoadScanDoc={() => scanDocInputRef.current?.click()}
            onSaveScanDocument={() => void handleSaveScanDocument()}
            onResetWizard={handleResetWizard}
            onClose={onClose}
          />

          {/* Clickable Step Indicator Bar (navigating between steps preserves all results) */}
          <WizardStepIndicator
            en={en}
            step={step}
            wizardUiMode={wizardUiMode}
            isExecuting={isExecuting}
            canProceedFromStep2={canProceedFromStep2()}
            hasPreservedResults={hasPreservedResults}
            recoveredCount={recoveredArtifacts.length}
            onSelectStep={nextStep => {
              if (nextStep === 3) hasCustomizedStep3Ref.current = true;
              setStep(nextStep);
            }}
          />

          {/* Wizard Body */}
          <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable] p-5 sm:p-6 space-y-5 text-slate-800 dark:text-slate-200 text-xs sm:text-sm select-text">
            {hasPreservedResults && !isExecuting && step < 4 && (
              <WizardPreservedResultsBanner
                en={en}
                wizardUiMode={wizardUiMode}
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
                wizardUiMode={wizardUiMode}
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
                depthRecommendationSummary={en ? depthRecommendation.reasonEn : depthRecommendation.reasonKo}
                onOpenAdvancedOptions={() => {
                  hasCustomizedStep3Ref.current = true;
                  setStep(3);
                }}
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

                    <WizardStep4Workbench
                      en={en}
                      wizardUiMode={wizardUiMode}
                      resultSummary={resultSummary}
                      datasetResetKey={datasetResetKey}
                      workbenchPaneHeightPx={workbenchPaneHeightPx}
                      sourceDiskInfo={sourceDiskInfo}
                      gradedArtifacts={gradedArtifacts}
                      partitionScopedArtifacts={partitionScopedArtifacts}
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
                      searchMode={searchMode}
                      onToggleSearchMode={() => setSearchMode(prev => (prev === 'plain' ? 'regex' : 'plain'))}
                      searchError={compiledSearch.error}
                      triagePreset={triagePreset}
                      onChangeTriagePreset={setTriagePreset}
                      gradeFilter={gradeFilter}
                      onChangeGradeFilter={setGradeFilter}
                      sourceFilter={sourceFilter}
                      onChangeSourceFilter={setSourceFilter}
                      sizeFilter={sizeFilter}
                      onChangeSizeFilter={setSizeFilter}
                      customMinKb={customMinKb}
                      onChangeCustomMinKb={setCustomMinKb}
                      customMaxKb={customMaxKb}
                      onChangeCustomMaxKb={setCustomMaxKb}
                      timeFilter={timeFilter}
                      onChangeTimeFilter={setTimeFilter}
                      artifactExtFilter={artifactExtFilter}
                      onChangeExtFilter={setArtifactExtFilter}
                      availableExtensions={availableExtensions}
                      artifactCollisionFilter={artifactCollisionFilter}
                      onChangeCollisionFilter={setArtifactCollisionFilter}
                      artifactValidationFilter={artifactValidationFilter}
                      onChangeValidationFilter={setArtifactValidationFilter}
                      hideNoiseArtifacts={hideNoiseArtifacts}
                      onChangeHideNoiseArtifacts={setHideNoiseArtifacts}
                      hideDuplicateArtifacts={hideDuplicateArtifacts}
                      onChangeHideDuplicateArtifacts={setHideDuplicateArtifacts}
                      onToggleCleanView={() => {
                        const next = !(hideNoiseArtifacts && hideDuplicateArtifacts);
                        setHideNoiseArtifacts(next);
                        setHideDuplicateArtifacts(next);
                      }}
                      sortField={sortField}
                      sortDir={sortDir}
                      onChangeSort={(field, dir) => {
                        setSortField(field);
                        setSortDir(dir);
                      }}
                      onSortHeaderClick={handleSortHeaderClick}
                      onSelectSafeOnly={handleSelectSafeGradeOnly}
                      onResetSimpleFilters={handleResetSimpleFilters}
                      onResetExpertFilters={resetAllResultFiltersOnDocLoad}
                      onClearContentFiltersKeepFolder={handleClearContentFiltersKeepFolder}
                      scopedGradeSummaryCounts={scopedGradeSummaryCounts}
                      preserveFolderStructure={preserveFolderStructure}
                      onChangePreserveFolderStructure={setPreserveFolderStructure}
                      isExportingSelection={isExportingSelection}
                      onSaveSelectedToFolder={() => void handleSaveSelectedToFolder()}
                      onDownloadSelectedZip={() => void handleDownloadSelectedZip()}
                      onExportCsv={handleExportArtifactCsv}
                      onPreviewArtifact={f => void handlePreviewArtifact(f)}
                      onDownloadArtifact={f => void handleDownloadArtifact(f)}
                      previewArtifact={previewArtifact}
                      previewArtifactId={previewArtifactId}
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
                      hasMultiPartitions={hasMultiPartitions}
                    />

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
            wizardUiMode={wizardUiMode}
            isExecuting={isExecuting}
            isPaused={isPaused}
            isExportingSelection={isExportingSelection}
            hasPreservedResults={hasPreservedResults}
            canProceedFromStep2={canProceedFromStep2()}
            activeScenario={activeScenario}
            onPrevStep={() =>
              setStep(prev =>
                prev === 4 && wizardUiMode === 'easy' && !hasCustomizedStep3Ref.current
                  ? 2
                  : Math.max(1, prev - 1)
              )
            }
            onNextStep={() => setStep(prev => prev + 1)}
            onStartEasyScan={() => {
              if (!hasCustomizedStep3Ref.current && activeScenario === 'deleted_files') {
                setScanDepth(depthRecommendation.recommendedDepth);
                setScanDepthOverrides({});
                setIncludeJournalAndCarving(true);
                setPreserveFolderStructure(true);
                void handleRunWizard({
                  scanDepth: depthRecommendation.recommendedDepth,
                  scanDepthOverrides: {},
                  includeJournalAndCarving: true
                });
                return;
              }
              void handleRunWizard();
            }}
            onCustomizeOptions={() => {
              hasCustomizedStep3Ref.current = true;
              setStep(3);
            }}
            onViewResults={() => setStep(4)}
            onRunWizard={() => void handleRunWizard()}
            onTogglePauseScan={handleTogglePauseScan}
            onCancelWizard={handleCancelWizard}
            onResetWizard={handleResetWizard}
            onClose={onClose}
          />
        </div>
      </div>

      <WizardSecondaryModals
        locale={locale}
        step={step}
        sourceDiskInfo={sourceDiskInfo}
        isCompletionModalOpen={isCompletionModalOpen}
        onCloseCompletionModal={() => setIsCompletionModalOpen(false)}
        completionSummaryData={completionSummaryData}
        recoveredArtifacts={recoveredArtifacts}
        onExportJsonReport={handleExportJsonReport}
        onBatchDownloadAll={handleBatchDownloadAll}
        onDownloadArtifact={handleDownloadArtifact}
        isUnlockModalOpen={isUnlockModalOpen}
        onCloseUnlockModal={() => setIsUnlockModalOpen(false)}
        mediaTarget={resolveBaseMediaTarget()}
        targetLabel={getTargetLabel()}
        unlockedOverlays={unlockedOverlays}
        onSetUnlockedOverlays={setUnlockedOverlays}
        onAppendLog={line => setExecutionLog(prev => [...prev, line])}
        onRunWizard={handleRunWizard}
      />
    </>
  );
};
