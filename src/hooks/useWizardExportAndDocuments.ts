/**
 * @file useWizardExportAndDocuments.ts
 * @brief Streaming folder/ZIP/CSV/JSON export and portable .dsscan.json save/load hook
 *        extracted from UserRecoveryWizardModal, preserving same-drive & WinPE X: RAM-disk guards.
 * @license Apache-2.0
 */

import { useEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { DiskDrive } from '../types';
import { PROJECT_INFO } from '../config/projectInfo';
import {
  ArtifactDamageReport,
  checkSameDriveOverwriteRisk,
  formatByteSize,
  MountedPatchOutcome,
  RawMediaTarget,
  RecoverabilityGrade,
  RecoveredFileArtifact,
  ScanContinuationState,
  ScanDepthCustomOverrides,
  ScanDepthMode,
  triggerBlobDownload
} from '../utils/realRecoveryEngine';
import {
  checkRecoveryDestSafetyNative,
  DeepRecoverDllStatus,
  pickRecoveryOutputDirNative,
  writeRecoveredFileChunkToDirNative,
  writeRecoveredFileToDirNative
} from '../utils/deepRecoverDllBridge';
import {
  buildStoredZipUint8Array,
  computeCrc32Ieee,
  finalizeCrc32Ieee,
  updateCrc32Ieee
} from '../utils/storedZip';
import { isTauriDesktopRuntime } from '../utils/nativeDriveEngine';
import type { RecoverySummaryData } from '../components/RecoveryCompletionSummaryModal';
import {
  hydrateArtifactsFromScanDocument,
  hydrateResultSummaryFromScanDocument,
  parseScanDocumentJson,
  SavedRecoveryScanDocument,
  serializeScanDocument,
  WizardResultSummary,
  WizardScenario
} from '../utils/scanResultDocument';
import {
  buildDamageAuditSummaryText,
  isExistingFolderFile
} from '../utils/recoveryEnhancements';
import { resolveUniqueExportPath } from '../utils/wizardExportHelpers';
import type { WipePatternMode } from '../utils/recoveryDllBridge';
import type { PartitionPatchPlan } from '../utils/partitionEnhancements';
import {
  buildArtifactCsv,
  buildArtifactCsvFilename,
  buildRecoveredZipFilename,
  buildRecoveryManifestItem,
  buildRecoveryManifestJson,
  buildRecoveryReportFilename,
  buildScanDocumentFilename
} from '../utils/wizardStep4Export';
import { mergeExpandedFoldersForArtifacts, SavedPartitionWorkbenchState } from './useWizardScanRunner';
import { computeSha256HexAsync } from '../utils/forensicAudit';

export interface WizardExportProgressState {
  currentFile: string;
  fileIndex: number;
  totalFiles: number;
  bytesWritten: number;
  totalBytes: number;
  retries: number;
  zeroPaddedSectors: number;
}

export interface LoadedScanDocMetadata {
  fileName: string;
  createdAtIso: string;
  embeddedCount: number;
  totalCount: number;
  targetLabel: string;
}

export function resolveExportTargetArtifacts(
  selectedArtifactIds: Set<string>,
  filteredArtifacts: RecoveredFileArtifact[],
  gradedArtifacts: RecoveredFileArtifact[]
): RecoveredFileArtifact[] {
  if (selectedArtifactIds.size === 0) return filteredArtifacts;
  return gradedArtifacts.filter(a => selectedArtifactIds.has(a.id));
}

export function resolveWizardEngineLabel(
  deepRecoverStatus: DeepRecoverDllStatus | null,
  fallbackVersion = PROJECT_INFO.versionNumber
): string {
  return deepRecoverStatus?.nativeDllLoaded
    ? `DiskSentinelDeepRecover.dll v${deepRecoverStatus.version}`
    : `Web Parity Engine (${deepRecoverStatus?.version || fallbackVersion})`;
}

export function buildScanDocumentTargetSnapshot(params: {
  targetMode: 'drive' | 'file';
  targetLabel: string;
  currentDrive?: DiskDrive;
  localFile: File | null;
  localSectorSize: number;
}): SavedRecoveryScanDocument['targetSnapshot'] {
  return {
    targetMode: params.targetMode,
    targetLabel: params.targetLabel,
    ...(params.currentDrive
      ? {
          driveId: params.currentDrive.id,
          driveModel: params.currentDrive.model,
          devicePhysicalPath: params.currentDrive.hardwareSpecs?.devicePhysicalPath,
          mountPoint: params.currentDrive.mountPoint
        }
      : {}),
    ...(params.localFile
      ? {
          localFileName: params.localFile.name,
          localFileSize: params.localFile.size,
          localSectorSize: params.localSectorSize
        }
      : {})
  };
}

export function buildCsvExportNotice(
  en: boolean,
  exportedCount: number,
  csvFileName: string
): string {
  return en
    ? `Exported ${exportedCount} artifact row(s) as CSV (${csvFileName}).`
    : `선택/표시된 ${exportedCount}개 파일 목록을 CSV(${csvFileName})로 저장했습니다.`;
}

export interface UseWizardExportAndDocumentsOptions {
  isOpen: boolean;
  en: boolean;
  fallbackVersion?: string;
  activeScenario: WizardScenario;
  setActiveScenario: Dispatch<SetStateAction<WizardScenario>>;
  targetMode: 'drive' | 'file';
  currentDrive?: DiskDrive;
  localFile: File | null;
  localSectorSize: number;
  deepRecoverStatus: DeepRecoverDllStatus | null;
  resolveMediaTarget: () => RawMediaTarget | null;
  getTargetLabel: () => string;
  sourceDiskName?: string;
  gradedArtifacts: RecoveredFileArtifact[];
  filteredArtifacts: RecoveredFileArtifact[];
  selectedArtifactIds: Set<string>;
  setSelectedArtifactIds: Dispatch<SetStateAction<Set<string>>>;
  preserveFolderStructure: boolean;
  isExecuting: boolean;
  executionLog: string[];
  setExecutionLog: Dispatch<SetStateAction<string[]>>;
  setExecutionError: Dispatch<SetStateAction<string | null>>;
  resultSummary: WizardResultSummary | null;
  setResultSummary: Dispatch<SetStateAction<WizardResultSummary | null>>;
  recoveredArtifacts: RecoveredFileArtifact[];
  setRecoveredArtifacts: Dispatch<SetStateAction<RecoveredFileArtifact[]>>;
  setScanSessionNonce: Dispatch<SetStateAction<number>>;
  setIsExportingSelection: Dispatch<SetStateAction<boolean>>;
  setExportProgress: Dispatch<SetStateAction<WizardExportProgressState | null>>;
  setLastDamageAuditText: Dispatch<SetStateAction<string | null>>;
  setExportNotice: Dispatch<SetStateAction<string | null>>;
  setPatchedImageOutcome: Dispatch<SetStateAction<MountedPatchOutcome | null>>;
  completionSummaryData: RecoverySummaryData;
  setCompletionSummaryData: Dispatch<SetStateAction<RecoverySummaryData>>;
  isSavingScanDoc: boolean;
  setIsSavingScanDoc: Dispatch<SetStateAction<boolean>>;
  setLoadedScanDocMeta: Dispatch<SetStateAction<LoadedScanDocMetadata | null>>;
  scanDocInputRef: RefObject<HTMLInputElement | null>;
  // Scan option state & setters for save/restore
  fileFilterType: string;
  setFileFilterType: Dispatch<SetStateAction<string>>;
  scanDepth: ScanDepthMode;
  setScanDepth: Dispatch<SetStateAction<ScanDepthMode>>;
  scanDepthOverrides: ScanDepthCustomOverrides;
  setScanDepthOverrides: Dispatch<SetStateAction<ScanDepthCustomOverrides>>;
  activeDepthIsCustom: boolean;
  scanScopeMode: 'full_media' | 'partition' | 'custom_lba';
  setScanScopeMode: Dispatch<SetStateAction<'full_media' | 'partition' | 'custom_lba'>>;
  customStartLba: number;
  setCustomStartLba: Dispatch<SetStateAction<number>>;
  customEndLba: number;
  setCustomEndLba: Dispatch<SetStateAction<number>>;
  includeJournalAndCarving: boolean;
  setIncludeJournalAndCarving: Dispatch<SetStateAction<boolean>>;
  setPreserveFolderStructure: Dispatch<SetStateAction<boolean>>;
  maxScanMb: number;
  setMaxScanMb: Dispatch<SetStateAction<number>>;
  cloneStartLba: number;
  setCloneStartLba: Dispatch<SetStateAction<number>>;
  cloneSectorSpan: number;
  setCloneSectorSpan: Dispatch<SetStateAction<number>>;
  carveTargetLba: number;
  setCarveTargetLba: Dispatch<SetStateAction<number>>;
  carveInputHex: string;
  setCarveInputHex: Dispatch<SetStateAction<string>>;
  mftTargetLba: number;
  setMftTargetLba: Dispatch<SetStateAction<number>>;
  wipeMode: WipePatternMode;
  setWipeMode: Dispatch<SetStateAction<WipePatternMode>>;
  wipeSeedStr: string;
  setWipeSeedStr: Dispatch<SetStateAction<string>>;
  wipeTargetLba: number;
  setWipeTargetLba: Dispatch<SetStateAction<number>>;
  sanitizeApplyPatch: boolean;
  setSanitizeApplyPatch: Dispatch<SetStateAction<boolean>>;
  setScanContinuationState: Dispatch<SetStateAction<ScanContinuationState | null>>;
  setSavedPartitionWorkbench: Dispatch<SetStateAction<SavedPartitionWorkbenchState | null>>;
  setLastAppliedPartitionPlan: Dispatch<SetStateAction<PartitionPatchPlan | null>>;
  setPartitionBackupConfirmed: Dispatch<SetStateAction<boolean>>;
  setPartitionDiffAckChecked: Dispatch<SetStateAction<boolean>>;
  setSelectedPartitionIds: Dispatch<SetStateAction<Set<string>>>;
  setPatchTargetScheme: Dispatch<SetStateAction<'GPT' | 'MBR'>>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  resetAllResultFiltersOnDocLoad: () => void;
  clearPreviewState: () => void;
  setStep: Dispatch<SetStateAction<number>>;
  setProgressPct: Dispatch<SetStateAction<number>>;
  setProgressStatusText: Dispatch<SetStateAction<string>>;
  onPreviewArtifact: (artifact: RecoveredFileArtifact) => Promise<void>;
}

export function useWizardExportAndDocuments(opts: UseWizardExportAndDocumentsOptions) {
  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!opts.isOpen) {
      exportAbortRef.current?.abort();
    }
  }, [opts.isOpen]);

  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
    };
  }, []);

  const abortExportRef = () => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const handleDownloadArtifact = async (artifact: RecoveredFileArtifact) => {
    if (artifact.sizeBytes > 256 * 1024 * 1024) {
      opts.setExportNotice(
        opts.en
          ? `File "${artifact.name}" (${artifact.sizeFormatted}) exceeds 256 MB. Use "Save to Folder" streaming direct extraction instead of browser memory download.`
          : `"${artifact.name}" (${artifact.sizeFormatted}) 파일은 256 MB 이상 대용량이므로 브라우저 메모리 다운로드 대신 "폴더에 직접 복구" 스트리밍 저장을 이용해 주세요.`
      );
      return;
    }
    try {
      const bytes = await artifact.extractPayload();
      if (bytes.length > 0) {
        triggerBlobDownload(bytes, artifact.name);
      } else {
        opts.setExportNotice(
          opts.en
            ? `File "${artifact.name}" contained 0 readable bytes.`
            : `"${artifact.name}"에서 읽을 수 있는 바이너리 데이터가 없습니다.`
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.setExportNotice(msg);
      opts.setExecutionError(msg);
    }
  };

  const handleExportArtifactCsv = () => {
    const targets = resolveExportTargetArtifacts(
      opts.selectedArtifactIds,
      opts.filteredArtifacts,
      opts.gradedArtifacts
    );
    if (targets.length === 0) return;
    const csvText = buildArtifactCsv(targets, opts.sourceDiskName);
    const csvName = buildArtifactCsvFilename(opts.activeScenario);
    triggerBlobDownload(csvText, csvName, 'text/csv;charset=utf-8');
    opts.setExportNotice(buildCsvExportNotice(opts.en, targets.length, csvName));
  };

  const handleDownloadSelectedZip = async () => {
    const targets = resolveExportTargetArtifacts(
      opts.selectedArtifactIds,
      opts.filteredArtifacts,
      opts.gradedArtifacts
    );
    if (targets.length === 0) return;

    const totalPlannedBytes = targets.reduce((acc, t) => acc + (t.sizeBytes || 0), 0);
    if (totalPlannedBytes > 256 * 1024 * 1024) {
      opts.setExportNotice(
        opts.en
          ? `Selected dataset (${formatByteSize(totalPlannedBytes)}) exceeds 256 MB ZIP buffer limit. Please use "Save to Folder" for memory-safe streaming extraction.`
          : `선택한 복구 데이터(${formatByteSize(totalPlannedBytes)})가 256 MB를 초과합니다. 메모리 초과 없이 저장하려면 "폴더에 직접 복구" 스트리밍 저장을 사용해 주세요.`
      );
      return;
    }

    opts.setIsExportingSelection(true);
    opts.setExportNotice(null);
    try {
      const entries: Array<{ name: string; bytes: Uint8Array }> = [];
      const manifestItems: Array<Record<string, unknown>> = [];
      const usedRelPaths = new Set<string>();
      const separatePartitions =
        new Set(
          targets
            .map(t => t.partitionStartLba)
            .filter((v): v is number => v !== undefined)
        ).size > 1;

      for (const item of targets) {
        const bytes = await item.extractPayload();
        if (bytes.length > 0) {
          const { exportRelPath } = resolveUniqueExportPath(
            item,
            opts.preserveFolderStructure,
            usedRelPaths,
            { separatePartitions }
          );
          entries.push({ name: exportRelPath, bytes });
          const crc = computeCrc32Ieee(bytes);
          const shaHex = await computeSha256HexAsync(bytes);
          manifestItems.push(buildRecoveryManifestItem(item, exportRelPath, bytes.length, crc, shaHex));
        }
      }
      if (entries.length === 0) {
        opts.setExportNotice(
          opts.en
            ? 'Selected items contained 0 readable bytes.'
            : '선택한 항목에서 읽을 수 있는 바이너리 데이터가 없습니다.'
        );
        return;
      }
      if (opts.preserveFolderStructure) {
        const manifestJson = buildRecoveryManifestJson({
          engineLabel: resolveWizardEngineLabel(opts.deepRecoverStatus, opts.fallbackVersion),
          scenario: opts.activeScenario,
          preserveFolderStructure: true,
          files: manifestItems
        });
        entries.push({
          name: 'recovery_manifest.json',
          bytes: new TextEncoder().encode(manifestJson)
        });
      }
      const zipBytes = buildStoredZipUint8Array(entries);
      const zipName = buildRecoveredZipFilename(opts.activeScenario);
      triggerBlobDownload(zipBytes, zipName, 'application/zip');
      opts.setExportNotice(
        opts.en
          ? `Downloaded ${manifestItems.length} recovered file(s)${opts.preserveFolderStructure ? ' with folder tree + manifest' : ''} inside ${zipName} (${formatByteSize(zipBytes.length)}).`
          : `선택한 ${manifestItems.length}개 파일을 ${opts.preserveFolderStructure ? '폴더 구조 및 무결성 매니페스트와 함께 ' : ''}ZIP(${zipName}, ${formatByteSize(zipBytes.length)})으로 저장했습니다.`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.setExportNotice(msg);
      opts.setExecutionError(msg);
    } finally {
      opts.setIsExportingSelection(false);
    }
  };

  const handleSaveSelectedToFolder = async () => {
    const targets = resolveExportTargetArtifacts(
      opts.selectedArtifactIds,
      opts.filteredArtifacts,
      opts.gradedArtifacts
    );
    if (targets.length === 0) return;
    opts.setIsExportingSelection(true);
    opts.setExportNotice(null);
    opts.setExecutionError(null);
    opts.setLastDamageAuditText(null);
    const expAbort = new AbortController();
    exportAbortRef.current = expAbort;
    const totalBatchBytes = targets.reduce((acc, t) => acc + Math.max(0, t.sizeBytes || 0), 0);

    try {
      const manifestItems: Array<Record<string, unknown>> = [];
      const auditItems: Array<{
        exportPath: string;
        sizeBytes: number;
        recoverabilityGrade?: RecoverabilityGrade;
        recoverabilityScore?: number;
        damageReport?: ArtifactDamageReport;
      }> = [];
      const mediaTarget = opts.resolveMediaTarget();
      const sourceTargetHint =
        opts.targetMode === 'file'
          ? opts.localFile?.name || ''
          : opts.currentDrive?.hardwareSpecs?.devicePhysicalPath ||
            opts.currentDrive?.mountPoint ||
            opts.currentDrive?.id ||
            '';

      let cumulativeBytesWritten = 0;
      let totalRetryCount = 0;
      let totalZeroPaddedSectors = 0;

      const buildManifestJson = () =>
        buildRecoveryManifestJson({
          engineLabel: resolveWizardEngineLabel(opts.deepRecoverStatus, opts.fallbackVersion),
          scenario: opts.activeScenario,
          preserveFolderStructure: opts.preserveFolderStructure,
          totalRetries: totalRetryCount,
          totalZeroPaddedSectors,
          files: manifestItems
        });

      if (isTauriDesktopRuntime()) {
        const dirPath = await pickRecoveryOutputDirNative();
        if (!dirPath) {
          return;
        }

        const safetyCheck = await checkRecoveryDestSafetyNative(sourceTargetHint, dirPath);
        const clientRisk = checkSameDriveOverwriteRisk(mediaTarget, dirPath);
        if ((safetyCheck && !safetyCheck.safe) || (!safetyCheck && clientRisk.isSameDrive)) {
          const reason = safetyCheck && !safetyCheck.safe ? safetyCheck.reason : clientRisk.reason;
          const blockedMsg = opts.en
            ? `Overwrite Protection Blocked Export: ${reason}`
            : `동일 드라이브 덮어쓰기 차단이 복구 저장을 중단했습니다: ${reason}`;
          opts.setExportNotice(blockedMsg);
          opts.setExecutionError(blockedMsg);
          opts.setExecutionLog(prev => [...prev, `[Safety Guard] ${blockedMsg}`]);
          return;
        }

        const ramWarningBanner =
          safetyCheck?.isRamDisk && safetyCheck.ramDiskWarning
            ? `${safetyCheck.ramDiskWarning}${
                safetyCheck.recommendedOutputRoot
                  ? opts.en
                    ? ` (Recommended safe USB: ${safetyCheck.recommendedOutputRoot})`
                    : ` (권장 USB 안전 경로: ${safetyCheck.recommendedOutputRoot})`
                  : ''
              }`
            : null;
        if (ramWarningBanner) {
          opts.setExecutionLog(prev => [...prev, `[WinPE RAM 경고] ${ramWarningBanner}`]);
        }

        const usedRelPaths = new Set<string>();
        const separatePartitions =
          new Set(
            targets
              .map(t => t.partitionStartLba)
              .filter((v): v is number => v !== undefined)
          ).size > 1;
        let savedCount = 0;
        const failedNativeFiles: string[] = [];

        for (let idx = 0; idx < targets.length; idx++) {
          if (expAbort.signal.aborted) break;
          const item = targets[idx];
          const { relFolder, safeName, exportRelPath } = resolveUniqueExportPath(
            item,
            opts.preserveFolderStructure,
            usedRelPaths,
            { separatePartitions }
          );

          let writtenBytes = 0;
          let crcHex = '0x00000000';
          let itemDamageReport: ArtifactDamageReport | undefined = item.damageReport;
          let lastOutPath: string | null = null;
          let writeFailed = false;

          if (item.streamExtractPayload) {
            let runningCrc = 0xffffffff;
            let firstChunk = true;
            const fileAbort = new AbortController();
            const onParentAbort = () => fileAbort.abort();
            expAbort.signal.addEventListener('abort', onParentAbort, { once: true });
            try {
              const streamRes = await item.streamExtractPayload(
                async chunk => {
                  if (chunk.length === 0 || writeFailed) return;
                  runningCrc = updateCrc32Ieee(runningCrc, chunk);
                  const outPath = await writeRecoveredFileChunkToDirNative(
                    dirPath,
                    safeName,
                    chunk,
                    !firstChunk,
                    relFolder || undefined,
                    sourceTargetHint
                  );
                  if (outPath) {
                    lastOutPath = outPath;
                  } else {
                    writeFailed = true;
                    fileAbort.abort();
                    return;
                  }
                  firstChunk = false;
                },
                {
                  signal: fileAbort.signal,
                  maxRetries: 3,
                  onProgress: fileWritten => {
                    opts.setExportProgress({
                      currentFile: item.name,
                      fileIndex: idx + 1,
                      totalFiles: targets.length,
                      bytesWritten: cumulativeBytesWritten + fileWritten,
                      totalBytes: totalBatchBytes,
                      retries: totalRetryCount,
                      zeroPaddedSectors: totalZeroPaddedSectors
                    });
                  }
                }
              );
              writtenBytes = streamRes.bytesWritten;
              itemDamageReport = streamRes.damageReport;
              crcHex = `0x${finalizeCrc32Ieee(runningCrc).toString(16).toUpperCase().padStart(8, '0')}`;
            } finally {
              expAbort.signal.removeEventListener('abort', onParentAbort);
            }
          } else {
            const bytes = await item.extractPayload();
            if (bytes.length > 0) {
              lastOutPath = await writeRecoveredFileToDirNative(
                dirPath,
                safeName,
                bytes,
                relFolder || undefined,
                sourceTargetHint
              );
              if (!lastOutPath) {
                writeFailed = true;
              }
              writtenBytes = bytes.length;
              crcHex = `0x${computeCrc32Ieee(bytes).toString(16).toUpperCase().padStart(8, '0')}`;
            }
          }

          if (writtenBytes > 0 && lastOutPath && !writeFailed) {
            savedCount++;
            cumulativeBytesWritten += writtenBytes;
            const itemRetries = itemDamageReport?.totalRetries ?? 0;
            const itemZeroSectors = itemDamageReport?.zeroPaddedSectors ?? item.zeroPaddedSectors ?? 0;
            totalRetryCount += itemRetries;
            totalZeroPaddedSectors += itemZeroSectors;

            opts.setExportProgress({
              currentFile: item.name,
              fileIndex: idx + 1,
              totalFiles: targets.length,
              bytesWritten: cumulativeBytesWritten,
              totalBytes: totalBatchBytes,
              retries: totalRetryCount,
              zeroPaddedSectors: totalZeroPaddedSectors
            });

            auditItems.push({
              exportPath: exportRelPath,
              sizeBytes: writtenBytes,
              recoverabilityGrade: item.recoverabilityGrade,
              recoverabilityScore: item.recoverabilityScore,
              damageReport: itemDamageReport
            });

            manifestItems.push({
              exportPath: exportRelPath,
              originalPath: item.recycleBinOriginalPath || item.path,
              sizeBytes: writtenBytes,
              crc32Hex: crcHex,
              startLba: item.startLba,
              recoverabilityGrade: item.recoverabilityGrade || 'C',
              recoverabilityScore: item.recoverabilityScore ?? item.confidencePct,
              confidencePct: item.confidencePct,
              collisionState: item.collisionState || 'intact',
              conflictPct: item.conflictPct ?? 0,
              conflictingOwnerHint: item.conflictingOwnerHint || null,
              validationState: item.validationState || 'unverified',
              validationNote: item.validationNote || null,
              zeroPaddedSectors: itemZeroSectors,
              isFragmented: Boolean(item.isFragmented),
              fragmentCount: item.fragmentCount ?? 1,
              recycleBinRecovered: Boolean(item.recycleBinRecovered),
              damageReport: itemDamageReport || null,
              journalSource: item.journalSource || item.sourceMethod,
              deletedTimestampIso: item.deletedTimestampIso || null
            });
          } else if (writtenBytes > 0 || writeFailed) {
            failedNativeFiles.push(item.name);
          }
        }

        const metadataWarnings: string[] = [];
        if (opts.preserveFolderStructure && manifestItems.length > 0) {
          const manifestOut = await writeRecoveredFileToDirNative(
            dirPath,
            'recovery_manifest.json',
            new TextEncoder().encode(buildManifestJson()),
            undefined,
            sourceTargetHint
          );
          if (!manifestOut) {
            metadataWarnings.push('recovery_manifest.json');
          }
        }
        if (auditItems.length > 0 && (opts.preserveFolderStructure || totalRetryCount > 0 || totalZeroPaddedSectors > 0)) {
          const auditText = buildDamageAuditSummaryText(auditItems);
          opts.setLastDamageAuditText(auditText);
          const auditOut = await writeRecoveredFileToDirNative(
            dirPath,
            'damage_audit_report.txt',
            new TextEncoder().encode(auditText),
            undefined,
            sourceTargetHint
          );
          if (!auditOut) {
            metadataWarnings.push('damage_audit_report.txt');
          }
        }
        const failSample = failedNativeFiles.slice(0, 3).join(', ');
        const failureSuffix =
          failedNativeFiles.length > 0
            ? opts.en
              ? ` · Failed: ${failedNativeFiles.length} file(s) (${failSample}${failedNativeFiles.length > 3 ? '…' : ''})`
              : ` · 저장 실패 ${failedNativeFiles.length}건 (${failSample}${failedNativeFiles.length > 3 ? ' 외' : ''})`
            : '';
        const metaSuffix =
          metadataWarnings.length > 0
            ? opts.en
              ? ` · Metadata write failed: ${metadataWarnings.join(', ')}`
              : ` · 부가 파일 저장 실패: ${metadataWarnings.join(', ')}`
            : '';
        const baseNotice = expAbort.signal.aborted
          ? opts.en
            ? `Streaming export stopped cleanly after saving ${savedCount} file(s) (${formatByteSize(cumulativeBytesWritten)}).${failureSuffix}${metaSuffix}`
            : `스트리밍 저장이 중단되어 ${savedCount}개 파일(${formatByteSize(cumulativeBytesWritten)})까지 저장했습니다.${failureSuffix}${metaSuffix}`
          : opts.en
          ? `Streamed ${savedCount} file(s) (${formatByteSize(cumulativeBytesWritten)}) to ${dirPath}${
              totalZeroPaddedSectors > 0 || totalRetryCount > 0
                ? ` · Retries: ${totalRetryCount}, 0x00 Pad: ${totalZeroPaddedSectors}s`
                : ''
            }${failureSuffix}${metaSuffix}`
          : `선택한 ${savedCount}개 파일(${formatByteSize(cumulativeBytesWritten)})을 폴더(${dirPath})에 스트리밍 복구 저장했습니다.${
              totalZeroPaddedSectors > 0 || totalRetryCount > 0
                ? ` (재시도 ${totalRetryCount}회 · 0x00 패딩 ${totalZeroPaddedSectors}섹터)`
                : ''
            }${failureSuffix}${metaSuffix}`;
        if (failedNativeFiles.length > 0) {
          opts.setExecutionError(
            opts.en
              ? `Native folder write failed for ${failedNativeFiles.length} file(s): ${failSample}`
              : `네이티브 폴더 저장 실패 ${failedNativeFiles.length}건: ${failSample}`
          );
        }
        opts.setExportNotice(ramWarningBanner ? `${baseNotice} — ⚠ ${ramWarningBanner}` : baseNotice);
        return;
      }

      type BrowserDirHandle = {
        name?: string;
        getDirectoryHandle: (name: string, opts: { create: boolean }) => Promise<BrowserDirHandle>;
        getFileHandle: (name: string, opts: { create: boolean }) => Promise<{
          createWritable: () => Promise<{
            write: (data: ArrayBuffer) => Promise<void>;
            close: () => Promise<void>;
            abort?: () => Promise<void>;
          }>;
        }>;
      };
      const pickerWin = window as unknown as {
        showDirectoryPicker?: () => Promise<BrowserDirHandle>;
      };

      if (typeof pickerWin.showDirectoryPicker === 'function') {
        let rootDirHandle: BrowserDirHandle | null = null;
        try {
          rootDirHandle = await pickerWin.showDirectoryPicker();
        } catch (err: unknown) {
          if (err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'AbortError') {
            return;
          }
          // Picker unavailable/blocked (e.g., cross-origin iframe): fall back to ZIP download below.
          rootDirHandle = null;
        }

        if (rootDirHandle) {
          const chosenDirName = rootDirHandle.name || '';
          const clientRisk = checkSameDriveOverwriteRisk(mediaTarget, chosenDirName);
          if (clientRisk.isSameDrive) {
            const blockedMsg = opts.en
              ? `Overwrite Protection Blocked Export: ${clientRisk.reason}`
              : `동일 드라이브 덮어쓰기 차단이 복구 저장을 중단했습니다: ${clientRisk.reason}`;
            opts.setExportNotice(blockedMsg);
            opts.setExecutionError(blockedMsg);
            opts.setExecutionLog(prev => [...prev, `[Safety Guard] ${blockedMsg}`]);
            return;
          }

          const usedRelPaths = new Set<string>();
          const separatePartitions =
            new Set(
              targets
                .map(t => t.partitionStartLba)
                .filter((v): v is number => v !== undefined)
            ).size > 1;
          let savedCount = 0;

          for (let idx = 0; idx < targets.length; idx++) {
            if (expAbort.signal.aborted) break;
            const item = targets[idx];
            const { subSegments, safeName, exportRelPath } = resolveUniqueExportPath(
              item,
              opts.preserveFolderStructure,
              usedRelPaths,
              { separatePartitions }
            );
            let targetDir = rootDirHandle;
            for (const seg of subSegments) {
              targetDir = await targetDir.getDirectoryHandle(seg, { create: true });
            }

            const fh = await targetDir.getFileHandle(safeName, { create: true });
            const writable = await fh.createWritable();
            let writtenBytes = 0;
            let crcHex = '0x00000000';
            let itemDamageReport: ArtifactDamageReport | undefined = item.damageReport;

            let streamAborted = false;
            let writeFailed = false;
            try {
              if (item.streamExtractPayload) {
                let runningCrc = 0xffffffff;
                const streamRes = await item.streamExtractPayload(
                  async chunk => {
                    if (chunk.length === 0) return;
                    runningCrc = updateCrc32Ieee(runningCrc, chunk);
                    const copy = new Uint8Array(chunk.byteLength);
                    copy.set(chunk);
                    await writable.write(copy.buffer);
                  },
                  {
                    signal: expAbort.signal,
                    maxRetries: 3,
                    onProgress: fileWritten => {
                      opts.setExportProgress({
                        currentFile: item.name,
                        fileIndex: idx + 1,
                        totalFiles: targets.length,
                        bytesWritten: cumulativeBytesWritten + fileWritten,
                        totalBytes: totalBatchBytes,
                        retries: totalRetryCount,
                        zeroPaddedSectors: totalZeroPaddedSectors
                      });
                    }
                  }
                );
                streamAborted = Boolean(streamRes.aborted || expAbort.signal.aborted);
                writtenBytes = streamRes.bytesWritten;
                itemDamageReport = streamRes.damageReport;
                crcHex = `0x${finalizeCrc32Ieee(runningCrc).toString(16).toUpperCase().padStart(8, '0')}`;
              } else {
                const bytes = await item.extractPayload();
                if (bytes.length > 0 && !expAbort.signal.aborted) {
                  const copy = new Uint8Array(bytes.byteLength);
                  copy.set(bytes);
                  await writable.write(copy.buffer);
                  writtenBytes = bytes.length;
                  crcHex = `0x${computeCrc32Ieee(bytes).toString(16).toUpperCase().padStart(8, '0')}`;
                } else if (expAbort.signal.aborted) {
                  streamAborted = true;
                }
              }
            } catch (writeErr) {
              writeFailed = true;
              throw writeErr;
            } finally {
              if (streamAborted || writeFailed) {
                if (typeof writable.abort === 'function') {
                  await writable.abort().catch(() => {});
                } else {
                  await writable.close().catch(() => {});
                }
              } else {
                await writable.close();
              }
            }

            if (writtenBytes > 0 && !streamAborted) {
              savedCount++;
              cumulativeBytesWritten += writtenBytes;
              const itemRetries = itemDamageReport?.totalRetries ?? 0;
              const itemZeroSectors = itemDamageReport?.zeroPaddedSectors ?? item.zeroPaddedSectors ?? 0;
              totalRetryCount += itemRetries;
              totalZeroPaddedSectors += itemZeroSectors;

              opts.setExportProgress({
                currentFile: item.name,
                fileIndex: idx + 1,
                totalFiles: targets.length,
                bytesWritten: cumulativeBytesWritten,
                totalBytes: totalBatchBytes,
                retries: totalRetryCount,
                zeroPaddedSectors: totalZeroPaddedSectors
              });

              auditItems.push({
                exportPath: exportRelPath,
                sizeBytes: writtenBytes,
                recoverabilityGrade: item.recoverabilityGrade,
                recoverabilityScore: item.recoverabilityScore,
                damageReport: itemDamageReport
              });

              manifestItems.push({
                exportPath: exportRelPath,
                originalPath: item.recycleBinOriginalPath || item.path,
                sizeBytes: writtenBytes,
                crc32Hex: crcHex,
                startLba: item.startLba,
                recoverabilityGrade: item.recoverabilityGrade || 'C',
                recoverabilityScore: item.recoverabilityScore ?? item.confidencePct,
                confidencePct: item.confidencePct,
                collisionState: item.collisionState || 'intact',
                conflictPct: item.conflictPct ?? 0,
                conflictingOwnerHint: item.conflictingOwnerHint || null,
                validationState: item.validationState || 'unverified',
                validationNote: item.validationNote || null,
                zeroPaddedSectors: itemZeroSectors,
                isFragmented: Boolean(item.isFragmented),
                fragmentCount: item.fragmentCount ?? 1,
                recycleBinRecovered: Boolean(item.recycleBinRecovered),
                damageReport: itemDamageReport || null,
                journalSource: item.journalSource || item.sourceMethod,
                deletedTimestampIso: item.deletedTimestampIso || null
              });
            }
          }

          if (opts.preserveFolderStructure && manifestItems.length > 0) {
            const manifestBytes = new TextEncoder().encode(buildManifestJson());
            const mCopy = new Uint8Array(manifestBytes.byteLength);
            mCopy.set(manifestBytes);
            const mfh = await rootDirHandle.getFileHandle('recovery_manifest.json', { create: true });
            const mw = await mfh.createWritable();
            await mw.write(mCopy.buffer);
            await mw.close();
          }

          if (auditItems.length > 0 && (opts.preserveFolderStructure || totalRetryCount > 0 || totalZeroPaddedSectors > 0)) {
            const auditText = buildDamageAuditSummaryText(auditItems);
            opts.setLastDamageAuditText(auditText);
            const auditBytes = new TextEncoder().encode(auditText);
            const aCopy = new Uint8Array(auditBytes.byteLength);
            aCopy.set(auditBytes);
            const afh = await rootDirHandle.getFileHandle('damage_audit_report.txt', { create: true });
            const aw = await afh.createWritable();
            await aw.write(aCopy.buffer);
            await aw.close();
          }

          opts.setExportNotice(
            expAbort.signal.aborted
              ? opts.en
                ? `Streaming export stopped after saving ${savedCount} file(s) (${formatByteSize(cumulativeBytesWritten)}).`
                : `스트리밍 저장이 중단되어 ${savedCount}개 파일(${formatByteSize(cumulativeBytesWritten)})까지 저장했습니다.`
              : opts.en
              ? `Streamed ${savedCount} file(s) (${formatByteSize(cumulativeBytesWritten)}) directly to your selected folder.${
                  totalZeroPaddedSectors > 0 || totalRetryCount > 0
                    ? ` Retries: ${totalRetryCount}, 0x00 Pad: ${totalZeroPaddedSectors}s.`
                    : ''
                }`
              : `선택한 로컬 폴더에 ${savedCount}개 파일(${formatByteSize(cumulativeBytesWritten)})을 스트리밍 직접 저장했습니다.${
                  totalZeroPaddedSectors > 0 || totalRetryCount > 0
                    ? ` (재시도 ${totalRetryCount}회 · 0x00 패딩 ${totalZeroPaddedSectors}섹터)`
                    : ''
                }`
          );
          return;
        }
      }

      await handleDownloadSelectedZip();
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      opts.setExportNotice(errMsg);
      opts.setExecutionError(errMsg);
    } finally {
      exportAbortRef.current = null;
      opts.setExportProgress(null);
      opts.setIsExportingSelection(false);
    }
  };

  const handleExportJsonReport = () => {
    const reportObj = {
      exportedAt: new Date().toISOString(),
      scenario: opts.activeScenario,
      target: opts.getTargetLabel(),
      summary: opts.completionSummaryData,
      logs: opts.executionLog
    };
    triggerBlobDownload(
      JSON.stringify(reportObj, null, 2),
      buildRecoveryReportFilename(opts.activeScenario),
      'application/json'
    );
  };

  const handleBatchDownloadAll = async () => {
    await handleDownloadSelectedZip();
  };

  const handleSaveScanDocument = async () => {
    if (opts.isExecuting || opts.isSavingScanDoc) return;
    if (opts.recoveredArtifacts.length === 0 && opts.resultSummary === null && opts.executionLog.length === 0) return;

    opts.setIsSavingScanDoc(true);
    opts.setExportNotice(null);
    opts.setExecutionError(null);
    try {
      const doc: SavedRecoveryScanDocument = await serializeScanDocument({
        appEngineVersion: resolveWizardEngineLabel(opts.deepRecoverStatus, opts.fallbackVersion),
        activeScenario: opts.activeScenario,
        targetSnapshot: buildScanDocumentTargetSnapshot({
          targetMode: opts.targetMode,
          targetLabel: opts.getTargetLabel(),
          currentDrive: opts.currentDrive,
          localFile: opts.localFile,
          localSectorSize: opts.localSectorSize
        }),
        scanOptions: {
          fileFilterType: opts.fileFilterType,
          scanDepth: opts.scanDepth,
          scanDepthOverrides: opts.activeDepthIsCustom ? opts.scanDepthOverrides : undefined,
          scanScopeMode: opts.scanScopeMode,
          customStartLba: opts.customStartLba,
          customEndLba: opts.customEndLba,
          includeJournalAndCarving: opts.includeJournalAndCarving,
          preserveFolderStructure: opts.preserveFolderStructure,
          maxScanMb: opts.maxScanMb,
          cloneStartLba: opts.cloneStartLba,
          cloneSectorSpan: opts.cloneSectorSpan,
          carveTargetLba: opts.carveTargetLba,
          carveInputHex: opts.carveInputHex,
          mftTargetLba: opts.mftTargetLba,
          wipeMode: opts.wipeMode,
          wipeSeedStr: opts.wipeSeedStr,
          wipeTargetLba: opts.wipeTargetLba,
          sanitizeApplyPatch: opts.sanitizeApplyPatch
        },
        completionSummaryData: opts.completionSummaryData,
        executionLog: opts.executionLog,
        resultSummary: opts.resultSummary,
        artifacts: opts.recoveredArtifacts
      });

      const jsonStr = JSON.stringify(doc, null, 2);
      const docName = buildScanDocumentFilename(opts.activeScenario);
      triggerBlobDownload(jsonStr, docName, 'application/json');
      opts.setExportNotice(
        opts.en
          ? `Saved portable scan document ${docName} (${doc.stats.embeddedPayloadArtifacts}/${doc.stats.totalArtifacts} file payloads embedded, ${formatByteSize(doc.stats.totalEmbeddedBytes)}). Load it later to recover without re-scanning.`
          : `스캔 결과 문서(${docName})를 저장했습니다 (${doc.stats.embeddedPayloadArtifacts}/${doc.stats.totalArtifacts}개 파일 바이너리 포함 · ${formatByteSize(doc.stats.totalEmbeddedBytes)}). 나중에 문서만 불러와 재스캔 없이 복구할 수 있습니다.`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.setExecutionError(msg);
      opts.setExportNotice(msg);
    } finally {
      opts.setIsSavingScanDoc(false);
    }
  };

  const handleLoadScanDocumentFile = async (file: File | null | undefined) => {
    if (!file || opts.isExecuting) return;
    opts.setExecutionError(null);
    opts.setExportNotice(null);
    try {
      const text = await file.text();
      const doc = parseScanDocumentJson(text);
      const hydratedArtifacts = hydrateArtifactsFromScanDocument(doc, opts.resolveMediaTarget);
      const hydratedSummary = hydrateResultSummaryFromScanDocument(doc, hydratedArtifacts);

      opts.clearPreviewState();
      opts.setActiveScenario(doc.activeScenario);
      opts.setScanContinuationState(null);
      if (doc.scanOptions) {
        opts.setFileFilterType(doc.scanOptions.fileFilterType ?? 'all');
        opts.setScanDepth(doc.scanOptions.scanDepth ?? 'deep');
        opts.setScanDepthOverrides(doc.scanOptions.scanDepthOverrides ?? {});
        opts.setScanScopeMode(doc.scanOptions.scanScopeMode ?? 'full_media');
        opts.setCustomStartLba(doc.scanOptions.customStartLba ?? 0);
        opts.setCustomEndLba(doc.scanOptions.customEndLba ?? 0);
        opts.setIncludeJournalAndCarving(doc.scanOptions.includeJournalAndCarving ?? true);
        opts.setPreserveFolderStructure(doc.scanOptions.preserveFolderStructure ?? true);
        opts.setMaxScanMb(doc.scanOptions.maxScanMb ?? 32);
        opts.setCloneStartLba(doc.scanOptions.cloneStartLba ?? 0);
        opts.setCloneSectorSpan(doc.scanOptions.cloneSectorSpan ?? 2048);
        opts.setCarveTargetLba(doc.scanOptions.carveTargetLba ?? 0);
        opts.setCarveInputHex(doc.scanOptions.carveInputHex ?? '');
        opts.setMftTargetLba(doc.scanOptions.mftTargetLba ?? 2048);
        opts.setWipeMode(doc.scanOptions.wipeMode ?? 3);
        opts.setWipeSeedStr(doc.scanOptions.wipeSeedStr ?? '0x123456789ABCDEF0');
        opts.setWipeTargetLba(doc.scanOptions.wipeTargetLba ?? 0);
        opts.setSanitizeApplyPatch(doc.scanOptions.sanitizeApplyPatch ?? false);
      }

      opts.setRecoveredArtifacts(hydratedArtifacts);
      opts.setScanSessionNonce(n => n + 1);
      opts.setResultSummary(hydratedSummary);
      opts.setSavedPartitionWorkbench(null);
      opts.setLastAppliedPartitionPlan(null);
      opts.setPartitionBackupConfirmed(false);
      opts.setPartitionDiffAckChecked(false);
      if (hydratedSummary?.type === 'lost_partition') {
        const optIds = hydratedSummary.result.partitions
          .map((p, idx) => ({
            p,
            id: p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`
          }))
          .filter(x => x.p.recommendedSelected)
          .map(x => x.id);
        opts.setSelectedPartitionIds(
          new Set(
            optIds.length > 0
              ? optIds
              : hydratedSummary.result.partitions.map(
                  (p, idx) => p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`
                )
          )
        );
        opts.setPatchTargetScheme(
          hydratedSummary.result.scheme === 'MBR' && hydratedSummary.result.partitions.length <= 4
            ? 'MBR'
            : 'GPT'
        );
      }
      opts.setCompletionSummaryData(
        doc.completionSummaryData || {
          scenarioTitle: doc.activeScenario.toUpperCase().replace(/_/g, ' '),
          driveModel: doc.targetSnapshot?.targetLabel || 'Loaded Scan Document',
          totalFilesScanCount: hydratedArtifacts.length,
          recoveredFilesCount: hydratedArtifacts.length,
          successRatePct: 100,
          totalBytesFormatted: formatByteSize(
            hydratedArtifacts.reduce((acc, item) => acc + item.sizeBytes, 0)
          ),
          durationSeconds: 1,
          recoveredItemList: []
        }
      );

      const loadLogLine = `[Scan Document] Loaded "${file.name}" (${doc.stats.embeddedPayloadArtifacts}/${doc.stats.totalArtifacts} embedded payloads ready without disk re-scan).`;
      opts.setExecutionLog([...(doc.executionLog || []), loadLogLine]);
      opts.setLoadedScanDocMeta({
        fileName: file.name,
        createdAtIso: doc.createdAtIso,
        embeddedCount: doc.stats.embeddedPayloadArtifacts,
        totalCount: doc.stats.totalArtifacts,
        targetLabel: doc.targetSnapshot?.targetLabel || 'Offline Snapshot'
      });

      const hydratedRecoveryTargets = hydratedArtifacts.filter(a => !isExistingFolderFile(a));
      opts.setSelectedArtifactIds(
        new Set((hydratedRecoveryTargets.length > 0 ? hydratedRecoveryTargets : hydratedArtifacts).map(a => a.id))
      );
      opts.setExpandedFolders(mergeExpandedFoldersForArtifacts(new Set<string>(['\\']), hydratedArtifacts));
      opts.resetAllResultFiltersOnDocLoad();
      opts.setPatchedImageOutcome(null);
      opts.setProgressPct(100);
      opts.setProgressStatusText(
        opts.en
          ? `Restored scan document "${file.name}" (${hydratedArtifacts.length} items ready)`
          : `스캔 결과 문서 "${file.name}" 로드 완료 (${hydratedArtifacts.length}건 재스캔 없이 복구 가능)`
      );
      opts.setExportNotice(
        opts.en
          ? `Loaded "${file.name}" — ${doc.stats.embeddedPayloadArtifacts}/${doc.stats.totalArtifacts} file(s) ready for immediate recovery without re-scanning.`
          : `문서 "${file.name}"에서 스캔 결과를 불러왔습니다 (${doc.stats.embeddedPayloadArtifacts}/${doc.stats.totalArtifacts}개 파일 즉시 복구 가능 · 재스캔 불필요).`
      );
      opts.setStep(4);

      if (hydratedArtifacts.length > 0) {
        void opts.onPreviewArtifact(hydratedRecoveryTargets[0] || hydratedArtifacts[0]);
      }
    } catch (err: unknown) {
      opts.setExecutionError(err instanceof Error ? err.message : String(err));
    } finally {
      if (opts.scanDocInputRef.current) {
        opts.scanDocInputRef.current.value = '';
      }
    }
  };

  return {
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
  };
}
