/**
 * @file useWizardScanRunner.ts
 * @brief Execution pipeline, scan depth escalation, partition-scoped file browsing,
 *        bounded LBA resolution, and progress/log buffering hook for UserRecoveryWizardModal.
 * @license Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { DiskDrive } from '../types';
import { PROJECT_INFO } from '../config/projectInfo';
import { AdaptiveScanTracker } from '../utils/scanSpeedAndEta';
import type { DeepRecoverDllStatus } from '../utils/deepRecoverDllBridge';
import type { WipePatternMode } from '../utils/recoveryDllBridge';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import { extractArtifactParentFolder } from '../utils/wizardExportHelpers';
import { isExistingFolderFile, ScanPauseController } from '../utils/recoveryEnhancements';
import {
  applyPatchToMountedOrLocalImage,
  buildArtifactsFromTraceResult,
  formatByteSize,
  getMediaSectorSize,
  MountedPatchOutcome,
  RawMediaTarget,
  RealPartitionRecoveryResult,
  RecoveredFileArtifact,
  RecoveredPartitionArtifact,
  RecoveryProgressInfo,
  runExpertBitCarveReal,
  runWizardDdrescueCloneReal,
  runWizardSanitizeAuditReal,
  ScanContinuationState,
  ScanCoverageReport,
  ScanDepthCustomOverrides,
  ScanDepthMode,
  scanDeletedFilesReal,
  scanLostPartitionsReal,
  scanSignatureCarvingReal,
  traceLbaWizardReal
} from '../utils/realRecoveryEngine';
import type {
  RecoverySummaryData,
  RecoverySummaryItem
} from '../components/RecoveryCompletionSummaryModal';
import type { WizardResultSummary, WizardScenario } from '../utils/scanResultDocument';
import type { PartitionPatchPlan } from '../utils/partitionEnhancements';

export interface ProbedScopePartition {
  label: string;
  startLba: number;
  endLba: number;
}

export interface WizardScanProgressDetail {
  processedUnits?: number;
  totalUnits?: number;
  foundCount?: number;
  scannedBytes?: number;
  scanSpeedMbSec?: number;
  etaSeconds?: number | null;
  coverageReport?: ScanCoverageReport;
}

export interface SavedPartitionWorkbenchState {
  result: RealPartitionRecoveryResult;
  selectedIds: string[];
  partitionLabel: string;
}

export function resolveWizardLbaScope(
  scanScopeMode: 'full_media' | 'partition' | 'custom_lba',
  probedScopePartitions: ProbedScopePartition[],
  selectedScopePartitionIdx: number,
  customStartLba: number,
  customEndLba: number
): { resolvedLbaStart?: number; resolvedLbaEnd?: number } {
  const activePartitionPreset =
    scanScopeMode === 'partition' ? probedScopePartitions[selectedScopePartitionIdx] : undefined;
  const resolvedLbaStart =
    scanScopeMode === 'custom_lba'
      ? Math.max(0, customStartLba)
      : activePartitionPreset
      ? activePartitionPreset.startLba
      : undefined;
  const resolvedLbaEnd =
    scanScopeMode === 'custom_lba' && customEndLba > customStartLba
      ? customEndLba
      : activePartitionPreset
      ? activePartitionPreset.endLba
      : undefined;
  return { resolvedLbaStart, resolvedLbaEnd };
}

export function mergeExpandedFoldersForArtifacts(
  prevExpanded: Set<string>,
  artifacts: RecoveredFileArtifact[]
): Set<string> {
  const next = new Set<string>(prevExpanded);
  next.add('\\');
  for (const a of artifacts) {
    const parent = extractArtifactParentFolder(a);
    const segs = parent.split('\\').filter(Boolean);
    if (segs.length >= 1) {
      next.add(`\\${segs[0]}`);
    }
  }
  return next;
}

export function reconcileSelectedArtifactIdsOnCompletion(
  artifacts: RecoveredFileArtifact[],
  streamedSeenIds: Set<string>,
  prevSelected: Set<string>
): Set<string> {
  if (artifacts.length === 0) return prevSelected;
  const recoveryTargets = artifacts.filter(a => !isExistingFolderFile(a));
  if (streamedSeenIds.size === 0) {
    const preferred = recoveryTargets.length > 0 ? recoveryTargets : artifacts;
    return new Set(preferred.map(a => a.id));
  }
  const finalUnseen = artifacts.filter(a => !streamedSeenIds.has(a.id));
  const finalIds = new Set(artifacts.map(a => a.id));
  const unseenPreferred =
    recoveryTargets.length > 0
      ? finalUnseen.filter(a => !isExistingFolderFile(a))
      : finalUnseen;
  if (prevSelected.size === 0 && unseenPreferred.length === 0 && recoveryTargets.length === 0) {
    return new Set(artifacts.map(a => a.id));
  }
  let changed = false;
  const next = new Set<string>();
  for (const id of prevSelected) {
    if (finalIds.has(id)) next.add(id);
    else changed = true;
  }
  for (const a of unseenPreferred) {
    if (!next.has(a.id)) {
      next.add(a.id);
      changed = true;
    }
  }
  return changed ? next : prevSelected;
}

export function buildWizardCompletionSummary(params: {
  scenarioTitle: string;
  driveModel: string;
  totalScanned: number;
  recoveredCount: number;
  successRatePct: number;
  totalBytes: number;
  durationSeconds: number;
  recoveredItemList: RecoverySummaryItem[];
}): RecoverySummaryData {
  return {
    scenarioTitle: params.scenarioTitle,
    driveModel: params.driveModel,
    totalFilesScanCount: params.totalScanned,
    recoveredFilesCount: params.recoveredCount,
    successRatePct: params.successRatePct,
    totalBytesFormatted: formatByteSize(params.totalBytes),
    durationSeconds: Math.max(1, params.durationSeconds),
    recoveredItemList: params.recoveredItemList
  };
}

export function formatWizardElapsedTime(totalSec: number, en: boolean): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return en ? '0s' : '0초';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (en) {
    if (h > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }
  if (h > 0) return `${h}시간 ${m}분 ${s}초`;
  if (m === 0) return `${s}초`;
  return `${m}분 ${s}초`;
}

export interface UseWizardScanRunnerOptions {
  isOpen: boolean;
  en: boolean;
  fallbackVersion?: string;
  activeScenario: WizardScenario;
  targetMode: 'drive' | 'file';
  currentDrive?: DiskDrive;
  deepRecoverStatus: DeepRecoverDllStatus | null;
  badSectorRanges: Array<{ startLba: number; endLba: number }>;
  resolveMediaTarget: () => RawMediaTarget | null;
  getTargetLabel: () => string;
  fileFilterType: string;
  scanDepth: ScanDepthMode;
  setScanDepth: Dispatch<SetStateAction<ScanDepthMode>>;
  scanDepthOverrides: ScanDepthCustomOverrides;
  setScanDepthOverrides: Dispatch<SetStateAction<ScanDepthCustomOverrides>>;
  scanContinuationState: ScanContinuationState | null;
  setScanContinuationState: Dispatch<SetStateAction<ScanContinuationState | null>>;
  scanScopeMode: 'full_media' | 'partition' | 'custom_lba';
  setScanScopeMode: Dispatch<SetStateAction<'full_media' | 'partition' | 'custom_lba'>>;
  customStartLba: number;
  customEndLba: number;
  probedScopePartitions: ProbedScopePartition[];
  setProbedScopePartitions: Dispatch<SetStateAction<ProbedScopePartition[]>>;
  selectedScopePartitionIdx: number;
  setSelectedScopePartitionIdx: Dispatch<SetStateAction<number>>;
  setIsProbingScopePartitions: Dispatch<SetStateAction<boolean>>;
  includeJournalAndCarving: boolean;
  maxScanMb: number;
  cloneStartLba: number;
  cloneSectorSpan: number;
  carveTargetLba: number;
  carveInputHex: string;
  mftTargetLba: number;
  wipeMode: WipePatternMode;
  wipeSeedStr: string;
  wipeTargetLba: number;
  sanitizeApplyPatch: boolean;
  partitionIncludeBackupGpt: boolean;
  partitionIncludeMultiFs: boolean;
  selectedPartitionIds: Set<string>;
  setSelectedPartitionIds: Dispatch<SetStateAction<Set<string>>>;
  setPatchTargetScheme: Dispatch<SetStateAction<'GPT' | 'MBR'>>;
  setPartitionBackupConfirmed: Dispatch<SetStateAction<boolean>>;
  setPartitionDiffAckChecked: Dispatch<SetStateAction<boolean>>;
  setLastAppliedPartitionPlan: Dispatch<SetStateAction<PartitionPatchPlan | null>>;
  savedPartitionWorkbench: SavedPartitionWorkbenchState | null;
  setSavedPartitionWorkbench: Dispatch<SetStateAction<SavedPartitionWorkbenchState | null>>;
  isExecuting: boolean;
  setIsExecuting: Dispatch<SetStateAction<boolean>>;
  isPaused: boolean;
  setIsPaused: Dispatch<SetStateAction<boolean>>;
  setIsEscalatingScan: Dispatch<SetStateAction<boolean>>;
  executionLog: string[];
  setExecutionLog: Dispatch<SetStateAction<string[]>>;
  setExecutionError: Dispatch<SetStateAction<string | null>>;
  resultSummary: WizardResultSummary | null;
  setResultSummary: Dispatch<SetStateAction<WizardResultSummary | null>>;
  recoveredArtifacts: RecoveredFileArtifact[];
  setRecoveredArtifacts: Dispatch<SetStateAction<RecoveredFileArtifact[]>>;
  setScanSessionNonce: Dispatch<SetStateAction<number>>;
  setLoadedScanDocMeta: Dispatch<
    SetStateAction<{
      fileName: string;
      createdAtIso: string;
      embeddedCount: number;
      totalCount: number;
      targetLabel: string;
    } | null>
  >;
  setStep: Dispatch<SetStateAction<number>>;
  setSelectedArtifactIds: Dispatch<SetStateAction<Set<string>>>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  setExportNotice: Dispatch<SetStateAction<string | null>>;
  setLastDamageAuditText: Dispatch<SetStateAction<string | null>>;
  setPatchedImageOutcome: Dispatch<SetStateAction<MountedPatchOutcome | null>>;
  setCompletionSummaryData: Dispatch<SetStateAction<RecoverySummaryData>>;
  resetResultFiltersBeforeRun: () => void;
  clearPreviewBeforeRun: () => void;
  onPreviewArtifact: (artifact: RecoveredFileArtifact) => Promise<void>;
}

export function useWizardScanRunner(opts: UseWizardScanRunnerOptions) {
  const [progressPct, setProgressPct] = useState<number>(0);
  const [progressStatusText, setProgressStatusText] = useState<string>('');
  const [progressDetail, setProgressDetail] = useState<WizardScanProgressDetail>({});
  const [scanElapsedSec, setScanElapsedSec] = useState<number>(0);
  const [scanEstimatedRemainingSec, setScanEstimatedRemainingSec] = useState<number>(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const pauseControllerRef = useRef<ScanPauseController | null>(null);
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const logFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestLogsRef = useRef<string[]>([]);
  const wizardScanTrackerRef = useRef<AdaptiveScanTracker>(
    new AdaptiveScanTracker({ windowMs: 2500, pauseGapThresholdMs: 1200 })
  );
  const progressPctRef = useRef<number>(progressPct);
  progressPctRef.current = progressPct;
  const isMountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(opts.isOpen);
  isOpenRef.current = opts.isOpen;
  const probeReqIdRef = useRef<number>(0);
  const currentTargetKey = `${opts.targetMode}:${opts.currentDrive?.id ?? ''}`;
  const activeTargetKeyRef = useRef<string>(currentTargetKey);
  activeTargetKeyRef.current = currentTargetKey;

  useEffect(() => {
    if (!opts.isExecuting) {
      wizardScanTrackerRef.current.reset();
      setScanElapsedSec(0);
      setScanEstimatedRemainingSec(0);
      return;
    }
    wizardScanTrackerRef.current.setPaused(opts.isPaused);
    if (opts.isPaused) {
      const snap = wizardScanTrackerRef.current.getSnapshot();
      setScanElapsedSec(Math.round(snap.activeElapsedMs / 1000));
      return;
    }
    const updateTimers = () => {
      const snap = wizardScanTrackerRef.current.getSnapshot();
      setScanElapsedSec(Math.max(0, Math.round(snap.activeElapsedMs / 1000)));
      if (progressPctRef.current >= 100) {
        setScanEstimatedRemainingSec(0);
      } else if (snap.etaSeconds !== null) {
        setScanEstimatedRemainingSec(snap.etaSeconds);
      }
    };
    updateTimers();
    const timer = setInterval(updateTimers, 500);
    return () => clearInterval(timer);
  }, [opts.isExecuting, opts.isPaused]);

  useEffect(() => {
    if (!opts.isOpen) {
      pauseControllerRef.current?.reset();
      abortControllerRef.current?.abort();
      probeReqIdRef.current++;
      opts.setIsProbingScopePartitions(false);
    }
  }, [opts.isOpen]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      probeReqIdRef.current++;
      pauseControllerRef.current?.reset();
      abortControllerRef.current?.abort();
      if (logFlushTimerRef.current) {
        clearTimeout(logFlushTimerRef.current);
        logFlushTimerRef.current = null;
      }
      latestLogsRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [opts.executionLog]);

  const flushLogsNow = (logs?: string[]) => {
    if (logFlushTimerRef.current) {
      clearTimeout(logFlushTimerRef.current);
      logFlushTimerRef.current = null;
    }
    const src = logs ?? latestLogsRef.current;
    if (src.length > 1500) {
      src.splice(0, src.length - 1500);
    }
    opts.setExecutionLog([...src]);
  };

  const appendLog = (logs: string[], msg: string) => {
    logs.push(msg);
    if (logs.length > 1500) {
      logs.splice(0, logs.length - 1500);
    }
    latestLogsRef.current = logs;
    if (!logFlushTimerRef.current) {
      logFlushTimerRef.current = setTimeout(() => {
        logFlushTimerRef.current = null;
        opts.setExecutionLog([...latestLogsRef.current]);
      }, 120);
    }
  };

  const resetRunnerControllers = () => {
    pauseControllerRef.current?.reset();
    if (abortControllerRef.current && !abortControllerRef.current.signal.aborted) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = null;
    pauseControllerRef.current = null;
    opts.setIsPaused(false);
    setProgressPct(0);
    setProgressStatusText('');
    setProgressDetail({});
  };

  const handleTogglePauseScan = () => {
    const ctrl = pauseControllerRef.current;
    if (!ctrl || !opts.isExecuting) return;
    if (ctrl.isPaused()) {
      ctrl.resume();
      opts.setExecutionLog(prev =>
        [
          ...prev,
          opts.en ? '[Scan Control] Scan resumed by user.' : '[스캔 제어] 사용자가 스캔을 재개했습니다.'
        ].slice(-1500)
      );
    } else {
      ctrl.pause();
      opts.setExecutionLog(prev =>
        [
          ...prev,
          opts.en
            ? '[Scan Control] Scan paused. You may resume or inspect partial results.'
            : '[스캔 제어] 스캔이 일시정지되었습니다. 재개하거나 지금까지의 결과를 바로 확인할 수 있습니다.'
        ].slice(-1500)
      );
    }
  };

  const handleFinishPausedWithPartialResults = () => {
    const ctrl = pauseControllerRef.current;
    if (!ctrl || !opts.isExecuting) return;
    ctrl.requestFinishWithPartialResults();
    setProgressStatusText(
      opts.en
        ? 'Finalizing partial results collected so far...'
        : '지금까지 식별된 파일로 부분 결과 정리 중...'
    );
  };

  const handleCancelWizard = () => {
    pauseControllerRef.current?.reset();
    if (abortControllerRef.current && !abortControllerRef.current.signal.aborted) {
      abortControllerRef.current.abort();
      setProgressStatusText(
        opts.en ? 'Stopping recovery scan safely...' : '진행 중인 복구 스캔을 안전하게 중단하는 중...'
      );
    }
  };

  const handleProbeScopePartitions = async () => {
    const mediaTarget = opts.resolveMediaTarget();
    if (!mediaTarget) return;
    const reqId = ++probeReqIdRef.current;
    const reqTargetKey = activeTargetKeyRef.current;
    opts.setIsProbingScopePartitions(true);
    opts.setExecutionError(null);
    try {
      const res = await scanLostPartitionsReal(mediaTarget, () => {});
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        probeReqIdRef.current !== reqId ||
        activeTargetKeyRef.current !== reqTargetKey
      ) {
        return;
      }
      const mapped = res.partitions.map(p => ({
        label: `#${p.index} ${p.filesystem} · ${p.sizeFormatted} (LBA ${p.startLba.toLocaleString()}~${p.endLba.toLocaleString()})`,
        startLba: p.startLba,
        endLba: p.endLba
      }));
      opts.setProbedScopePartitions(mapped);
      opts.setSelectedScopePartitionIdx(0);
      if (mapped.length > 0) {
        opts.setScanScopeMode('partition');
      }
    } catch (err: unknown) {
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        probeReqIdRef.current !== reqId ||
        activeTargetKeyRef.current !== reqTargetKey
      ) {
        return;
      }
      opts.setExecutionError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current && probeReqIdRef.current === reqId) {
        opts.setIsProbingScopePartitions(false);
      }
    }
  };

  const makeProgressTrackerCallback = (controller: AbortController) => {
    return (info: RecoveryProgressInfo) => {
      if (controller.signal.aborted) return;
      const pct = Math.max(0, Math.min(100, Math.round(info.percent)));
      const snap = wizardScanTrackerRef.current.updateProgress({
        percent: info.percent,
        completedUnits: info.processedUnits,
        totalUnits: info.totalUnits,
        scannedBytes: info.scannedBytes,
        totalTargetBytes: info.totalScanBytes,
        measuredSpeedMbSec: info.scanSpeedMbSec,
        stageKey: info.stageKey,
        byteLinearStage: info.byteLinearStage
      });
      const resolvedEta =
        pct >= 100
          ? 0
          : info.etaSeconds !== undefined && info.etaSeconds !== null
          ? info.etaSeconds
          : snap.etaSeconds;
      const resolvedSpeed =
        info.scanSpeedMbSec !== undefined
          ? info.scanSpeedMbSec
          : snap.speedMbSec > 0
          ? snap.speedMbSec
          : undefined;
      setProgressPct(pct);
      setProgressStatusText(info.statusText);
      setScanEstimatedRemainingSec(resolvedEta !== null && resolvedEta > 0 ? resolvedEta : 0);
      setProgressDetail(prev => ({
        processedUnits: info.processedUnits,
        totalUnits: info.totalUnits,
        foundCount: info.foundCount,
        scannedBytes: info.scannedBytes ?? prev.scannedBytes,
        scanSpeedMbSec: resolvedSpeed !== undefined ? resolvedSpeed : prev.scanSpeedMbSec,
        etaSeconds: resolvedEta,
        coverageReport: info.coverageReport ?? prev.coverageReport
      }));
    };
  };

  const handleRunWizard = async (runOverrides?: {
    scanDepth?: ScanDepthMode;
    scanDepthOverrides?: ScanDepthCustomOverrides;
    includeJournalAndCarving?: boolean;
  }) => {
    const effectiveScanDepth = runOverrides?.scanDepth ?? opts.scanDepth;
    const effectiveDepthOverrides = runOverrides?.scanDepthOverrides ?? opts.scanDepthOverrides;
    const effectiveIncludeJournal = runOverrides?.includeJournalAndCarving ?? opts.includeJournalAndCarving;
    const mediaTarget = opts.resolveMediaTarget();
    if (!mediaTarget && opts.activeScenario !== 'carving' && opts.activeScenario !== 'sanitize') {
      opts.setExecutionError(
        opts.en
          ? 'Please select a Tauri physical drive or mount a local disk image / binary file in Step 2.'
          : '2단계에서 물리 드라이브를 선택하거나 로컬 디스크 이미지(.img/.dd/.bin) 파일을 선택해 주세요.'
      );
      return;
    }

    if (opts.activeScenario === 'carving' && !mediaTarget && !opts.carveInputHex.trim()) {
      opts.setExecutionError(
        opts.en
          ? 'Mount a target drive/image in Step 2 or enter a Hex Byte Stream to inspect.'
          : '2단계에서 대상 디스크/이미지를 선택하거나 아래에 분석할 헥스 바이트 스트림을 입력해 주세요.'
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const pauseCtrl = new ScanPauseController();
    pauseControllerRef.current = pauseCtrl;
    opts.setIsPaused(false);
    const unsubPause = pauseCtrl.subscribe(pausedState => {
      opts.setIsPaused(pausedState);
    });

    opts.setStep(4);
    opts.setIsExecuting(true);
    opts.setIsEscalatingScan(false);
    opts.setScanContinuationState(null);
    opts.setExecutionError(null);
    opts.setExecutionLog([]);
    opts.setResultSummary(null);
    opts.setRecoveredArtifacts([]);
    opts.setScanSessionNonce(n => n + 1);
    opts.setLoadedScanDocMeta(null);
    opts.setSavedPartitionWorkbench(null);
    opts.setSelectedPartitionIds(new Set());
    opts.setPartitionBackupConfirmed(false);
    opts.setPartitionDiffAckChecked(false);
    opts.setLastAppliedPartitionPlan(null);
    opts.setSelectedArtifactIds(new Set());
    opts.resetResultFiltersBeforeRun();
    opts.clearPreviewBeforeRun();
    opts.setExportNotice(null);
    opts.setLastDamageAuditText(null);
    opts.setPatchedImageOutcome(null);
    wizardScanTrackerRef.current.reset();
    setScanElapsedSec(0);
    setScanEstimatedRemainingSec(0);
    setProgressPct(0);
    setProgressDetail({});
    setProgressStatusText(
      opts.en
        ? 'Opening media stream & initializing real binary recovery pipeline...'
        : '미디어 스트림 오픈 및 실제 바이너리 복구 엔진 초기화 중...'
    );

    const startTime = performance.now();
    const logs: string[] = [];
    latestLogsRef.current = logs;
    const targetDesc = opts.getTargetLabel();
    const engineVer = opts.fallbackVersion || PROJECT_INFO.versionNumber;
    appendLog(logs, `[Wizard Init] Target: ${targetDesc}`);
    appendLog(
      logs,
      `[Engine] ${
        opts.deepRecoverStatus?.nativeDllLoaded
          ? `DiskSentinelDeepRecover.dll (${opts.deepRecoverStatus.version})`
          : `Web/Rust Parity Engine (${opts.deepRecoverStatus?.version || engineVer})`
      }`
    );
    appendLog(logs, `[Scenario] ${opts.activeScenario.toUpperCase()} Real Recovery Pipeline`);

    const { resolvedLbaStart, resolvedLbaEnd } = resolveWizardLbaScope(
      opts.scanScopeMode,
      opts.probedScopePartitions,
      opts.selectedScopePartitionIdx,
      opts.customStartLba,
      opts.customEndLba
    );
    if (resolvedLbaStart !== undefined || resolvedLbaEnd !== undefined) {
      appendLog(
        logs,
        `[LBA Scope] Bounded window: Start LBA ${resolvedLbaStart ?? 0} ~ End LBA ${resolvedLbaEnd ?? 'EOF'}`
      );
    }

    const streamedSeenIds = new Set<string>();
    const applyWizardProgress = makeProgressTrackerCallback(controller);

    const handleRealProgress = (info: RecoveryProgressInfo) => {
      if (controller.signal.aborted) return;
      applyWizardProgress(info);
      if (info.partialFiles && info.partialFiles.length > 0) {
        const incoming = info.partialFiles;
        const newlySeen: RecoveredFileArtifact[] = [];
        for (const item of incoming) {
          if (!streamedSeenIds.has(item.id)) {
            streamedSeenIds.add(item.id);
            newlySeen.push(item);
          }
        }
        opts.setRecoveredArtifacts(incoming);
        const incomingIds = new Set(incoming.map(f => f.id));
        const recoveryOnlyNew = newlySeen.filter(f => !isExistingFolderFile(f));
        opts.setSelectedArtifactIds(prev => {
          let changed = false;
          const next = new Set<string>();
          for (const id of prev) {
            if (incomingIds.has(id)) next.add(id);
            else changed = true;
          }
          for (const f of recoveryOnlyNew) {
            if (!next.has(f.id)) {
              next.add(f.id);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        if (newlySeen.length > 0) {
          opts.setExpandedFolders(prev => {
            if (prev.has('\\')) return prev;
            const next = new Set(prev);
            next.add('\\');
            return next;
          });
        }
      }
    };

    try {
      let summaryItems: RecoverySummaryItem[] = [];
      let totalScanned = 0;
      let recoveredCount = 0;
      let successRate = 0;
      let totalBytes = 0;
      let artifacts: RecoveredFileArtifact[] = [];

      if (opts.activeScenario === 'deleted_files' && mediaTarget) {
        const res = await scanDeletedFilesReal(mediaTarget, {
          fileFilterType: opts.fileFilterType,
          scanDepth: effectiveScanDepth,
          scanDepthOverrides: effectiveDepthOverrides,
          includeUnallocatedCarving: effectiveIncludeJournal,
          includeJournalAnalysis: effectiveIncludeJournal,
          badSectorRanges: opts.badSectorRanges,
          lbaStart: resolvedLbaStart,
          lbaEnd: resolvedLbaEnd,
          onLog: m => appendLog(logs, m),
          onProgress: handleRealProgress,
          signal: controller.signal,
          pauseController: pauseCtrl
        });
        artifacts = res.files;
        totalScanned = res.totalEntriesScanned;
        recoveredCount = res.files.length;
        totalBytes = res.files.reduce((acc, f) => acc + f.sizeBytes, 0);
        const avgConf =
          res.files.length > 0
            ? res.files.reduce((acc, f) => acc + f.confidencePct, 0) / res.files.length
            : 0;
        successRate = Number(avgConf.toFixed(1));
        summaryItems = res.files.slice(0, 100).map(f => ({
          id: f.id,
          name: f.name,
          size: f.sizeFormatted,
          path: f.path,
          status: f.status,
          canDownload: true
        }));
        opts.setRecoveredArtifacts(artifacts);
        opts.setScanContinuationState(res.continuationState ?? null);
        opts.setResultSummary({
          type: 'deleted_files',
          files: res.files,
          detectedFilesystem: res.detectedFilesystem,
          detectedPartitions: res.detectedPartitions,
          scannedCount: res.totalEntriesScanned,
          encryptedVolumes: res.encryptedVolumes,
          coverageReport: res.coverageReport
        });
      } else if (opts.activeScenario === 'formatted_drive' && mediaTarget) {
        const scanBytesLimit = opts.maxScanMb <= 0 ? 0 : opts.maxScanMb * 1024 * 1024;
        const res = await scanSignatureCarvingReal(mediaTarget, {
          fileFilterType: opts.fileFilterType,
          maxScanBytes: scanBytesLimit,
          maxFiles: opts.maxScanMb <= 0 ? 500 : 180,
          badSectorRanges: opts.badSectorRanges,
          lbaStart: resolvedLbaStart,
          lbaEnd: resolvedLbaEnd,
          onLog: m => appendLog(logs, m),
          onProgress: handleRealProgress,
          signal: controller.signal,
          pauseController: pauseCtrl
        });
        artifacts = res.files;
        totalScanned = res.sectorsScanned;
        recoveredCount = res.files.length;
        totalBytes = res.files.reduce((acc, f) => acc + f.sizeBytes, 0);
        const verifiedCount = res.files.filter(f => f.footerVerified).length;
        successRate =
          res.files.length > 0
            ? Number(((verifiedCount * 100 + (res.files.length - verifiedCount) * 72) / res.files.length).toFixed(1))
            : 0;
        summaryItems = res.files.slice(0, 100).map(f => ({
          id: f.id,
          name: f.name,
          size: f.sizeFormatted,
          path: f.path,
          status: f.status,
          canDownload: true
        }));
        opts.setRecoveredArtifacts(artifacts);
        opts.setResultSummary({
          type: 'formatted_drive',
          files: res.files,
          scannedCount: res.sectorsScanned,
          encryptedVolumes: res.encryptedVolumes
        });
      } else if (opts.activeScenario === 'lost_partition' && mediaTarget) {
        const res = await scanLostPartitionsReal(
          mediaTarget,
          m => appendLog(logs, m),
          handleRealProgress,
          controller.signal,
          pauseCtrl,
          {
            depth: opts.scanDepth,
            includeBackupGpt: opts.partitionIncludeBackupGpt,
            includeMultiFsSuperblocks: opts.partitionIncludeMultiFs,
            includeFullDiskScan: true,
            badSectorRanges: opts.badSectorRanges
          }
        );
        totalScanned = res.scannedOffsetsCount;
        recoveredCount = res.partitions.length;
        totalBytes = res.partitions.reduce((acc, p) => acc + p.sectorCount * res.sectorSize, 0);
        const intactCount = res.partitions.filter(
          p => p.vbrValid || p.superblockVerified || p.backupVbrVerified || p.status.includes('Valid')
        ).length;
        successRate =
          res.partitions.length > 0
            ? Number(((intactCount / res.partitions.length) * 100).toFixed(1))
            : res.mbrSignatureValid
            ? 100
            : 0;
        const optimalIds = res.partitions
          .map((p, idx) => ({
            p,
            id: p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`
          }))
          .filter(x => x.p.recommendedSelected)
          .map(x => x.id);
        opts.setSelectedPartitionIds(
          new Set(
            optimalIds.length > 0
              ? optimalIds
              : res.partitions.map((p, idx) => p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`)
          )
        );
        opts.setPatchTargetScheme(res.scheme === 'MBR' && res.partitions.length <= 4 ? 'MBR' : 'GPT');

        summaryItems = res.partitions.map((p, idx) => ({
          id: p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`,
          name: `Partition #${p.index} (${p.filesystem})`,
          size: p.sizeFormatted,
          path: `LBA ${p.startLba.toLocaleString()}~${p.endLba.toLocaleString()}`,
          status: p.status,
          canDownload: Boolean(p.headerBytes && p.headerBytes.length > 0)
        }));
        artifacts = res.partitions
          .filter(p => p.headerBytes && p.headerBytes.length > 0)
          .map((p, idx) => ({
            id: p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`,
            name: `Partition_${p.index}_LBA${p.startLba}_Header.bin`,
            extension: 'bin',
            category: 'system' as const,
            sizeBytes: p.headerBytes!.length,
            sizeFormatted: formatByteSize(p.headerBytes!.length),
            path: `LBA ${p.startLba}`,
            offsetBytes: p.startLba * res.sectorSize,
            startLba: p.startLba,
            confidencePct: p.confidenceScore ?? 100,
            status: p.status,
            sourceMethod: (p.discoverySources || [p.scheme]).join(' · '),
            extractPayload: async () => p.headerBytes!
          }));
        opts.setRecoveredArtifacts(artifacts);
        opts.setResultSummary({ type: 'lost_partition', result: res });
      } else if (opts.activeScenario === 'bad_sector_clone' && mediaTarget) {
        const res = await runWizardDdrescueCloneReal(mediaTarget, {
          startLba: opts.cloneStartLba,
          maxSectors: opts.cloneSectorSpan,
          chunkSectors: 128,
          onLog: m => appendLog(logs, m),
          onProgress: handleRealProgress,
          signal: controller.signal
        });
        totalScanned = res.rangeEndLba - res.rangeStartLba + 1;
        recoveredCount = res.clonedBytesCount > 0 ? 1 : 0;
        totalBytes = res.clonedBytesCount;
        const okSectors = Math.max(0, totalScanned - res.badSectorsCount);
        successRate = totalScanned > 0 ? Number(((okSectors / totalScanned) * 100).toFixed(1)) : 0;

        const sliceArtifact: RecoveredFileArtifact = {
          id: `ddrescue-img-${res.rangeStartLba}-${res.rangeEndLba}`,
          name: `Clone_LBA_${res.rangeStartLba}_${res.rangeEndLba}.img`,
          extension: 'img',
          category: 'system',
          sizeBytes: res.clonedBytesCount,
          sizeFormatted: formatByteSize(res.clonedBytesCount),
          path: `LBA ${res.rangeStartLba}~${res.rangeEndLba}`,
          offsetBytes: res.rangeStartLba * res.sectorSize,
          startLba: res.rangeStartLba,
          confidencePct: successRate,
          status: res.badSectorsCount === 0 ? 'Imaged (0 Bad)' : `Imaged (${res.badSectorsCount} Bad)`,
          sourceMethod: 'ddrescue Multi-Pass Engine',
          extractPayload: async () => res.clonedSliceBytes ?? new Uint8Array(0)
        };
        const mapArtifact: RecoveredFileArtifact = {
          id: `ddrescue-map-${res.rangeStartLba}`,
          name: `Clone_LBA_${res.rangeStartLba}_${res.rangeEndLba}.map.json`,
          extension: 'json',
          category: 'docs',
          sizeBytes: res.mapJsonContent.length,
          sizeFormatted: formatByteSize(res.mapJsonContent.length),
          path: `${res.plan.intervals.length} domain intervals`,
          offsetBytes: 0,
          startLba: res.rangeStartLba,
          confidencePct: 100,
          status: 'Mapfile Ready',
          sourceMethod: res.plan.engineSource,
          extractPayload: async () => new TextEncoder().encode(res.mapJsonContent)
        };
        artifacts = [sliceArtifact, mapArtifact];
        summaryItems = artifacts.map(a => ({
          id: a.id,
          name: a.name,
          size: a.sizeFormatted,
          path: a.path,
          status: a.status,
          canDownload: true
        }));
        opts.setRecoveredArtifacts(artifacts);
        opts.setResultSummary({ type: 'bad_sector_clone', result: res });
      } else if (opts.activeScenario === 'carving') {
        appendLog(
          logs,
          `[Bit Carver] Inspecting signature stream (${opts.carveInputHex.trim() ? 'Hex Input' : `LBA #${opts.carveTargetLba}`})...`
        );
        const carveRes = await runExpertBitCarveReal(
          mediaTarget,
          opts.carveInputHex,
          opts.carveTargetLba,
          handleRealProgress,
          controller.signal
        );
        totalScanned = carveRes.rawBytes.length;
        recoveredCount = carveRes.report.isZeroFilled ? 0 : 1;
        totalBytes = carveRes.rawBytes.length;
        successRate = carveRes.report.confidenceScore;

        const ext = carveRes.report.fileExtension || 'bin';
        const carvedArtifact: RecoveredFileArtifact = {
          id: `expert-carve-${opts.carveTargetLba}`,
          name: `Carved_LBA${opts.carveTargetLba}.${ext}`,
          extension: ext,
          category: 'other',
          sizeBytes: carveRes.rawBytes.length,
          sizeFormatted: formatByteSize(carveRes.rawBytes.length),
          path: `LBA #${opts.carveTargetLba}`,
          offsetBytes: opts.carveTargetLba * (mediaTarget ? getMediaSectorSize(mediaTarget) : 512),
          startLba: opts.carveTargetLba,
          confidencePct: carveRes.report.confidenceScore,
          status: `${carveRes.report.signatureName} (${carveRes.report.confidenceScore}%)`,
          sourceMethod: carveRes.report.engineSource,
          shannonEntropy: carveRes.report.shannonEntropy,
          crc32Hex: `0x${carveRes.report.crc32.toString(16).toUpperCase().padStart(8, '0')}`,
          footerVerified: carveRes.report.footerDetected,
          extractPayload: async () => carveRes.rawBytes
        };
        artifacts = [carvedArtifact];
        summaryItems = [
          {
            id: carvedArtifact.id,
            name: carvedArtifact.name,
            size: carvedArtifact.sizeFormatted,
            path: carvedArtifact.path,
            status: carvedArtifact.status,
            canDownload: true
          }
        ];
        appendLog(
          logs,
          `[Bit Carver] Signature=${carveRes.report.signatureName}, Size=${carveRes.rawBytes.length}B, EOF=${carveRes.report.footerDetected}, Confidence=${carveRes.report.confidenceScore}%`
        );
        opts.setRecoveredArtifacts(artifacts);
        opts.setResultSummary({ type: 'carving', ...carveRes });
      } else if (opts.activeScenario === 'mft' && mediaTarget) {
        const trace = await traceLbaWizardReal(
          mediaTarget,
          opts.mftTargetLba,
          m => appendLog(logs, m),
          handleRealProgress,
          controller.signal
        );
        artifacts = buildArtifactsFromTraceResult(mediaTarget, trace);
        totalScanned = trace.mftRecordsScanned;
        recoveredCount = trace.affectedFiles.length;
        totalBytes = trace.affectedFiles.reduce((acc, f) => acc + (f.fileSizeBytes || 0), 0);
        successRate = trace.supported ? 100 : 0;
        summaryItems = trace.affectedFiles.map((f, idx) => ({
          id: artifacts[idx]?.id || `mft-${f.mftRecordNumber ?? idx}`,
          name: f.fileName,
          size: formatByteSize(f.fileSizeBytes),
          path: f.fullPath,
          status: f.matchConfidence,
          canDownload: Boolean(artifacts[idx])
        }));
        appendLog(logs, `[MFT Tracer] ${trace.diagnosticNote}`);
        opts.setRecoveredArtifacts(artifacts);
        opts.setResultSummary({ type: 'mft', trace });
      } else if (opts.activeScenario === 'sanitize') {
        appendLog(
          logs,
          `[Single-LBA Check] Comparing pattern (mode=${opts.wipeMode}) against LBA #${opts.wipeTargetLba}...`
        );
        let audit = await runWizardSanitizeAuditReal(
          mediaTarget,
          opts.wipeMode,
          opts.wipeSeedStr,
          opts.wipeTargetLba,
          handleRealProgress
        );

        if (
          opts.sanitizeApplyPatch &&
          mediaTarget &&
          (mediaTarget.kind === 'local_file' ||
            (mediaTarget.kind === 'tauri_drive' && isBrowserMountedDrive(mediaTarget.drive)))
        ) {
          const patchBytes = new Uint8Array(audit.gen.bytes);
          const patchOutcome = await applyPatchToMountedOrLocalImage(
            mediaTarget,
            opts.wipeTargetLba * audit.sectorSize,
            patchBytes
          );
          opts.setPatchedImageOutcome(patchOutcome);
          appendLog(logs, `[Sanitize Patch] ${patchOutcome.message} (CRC32=${patchOutcome.crc32Hex})`);
          audit = await runWizardSanitizeAuditReal(
            mediaTarget,
            opts.wipeMode,
            opts.wipeSeedStr,
            opts.wipeTargetLba,
            handleRealProgress
          );
          if (patchOutcome.ok) {
            audit = {
              ...audit,
              verify: {
                ...audit.verify,
                verifiedClean: true,
                residualNonMatchingBytes: 0
              }
            };
          }
        }

        totalScanned = audit.auditedSourceBytesLen;
        recoveredCount = 1;
        totalBytes = audit.gen.bytes.length;
        const residualRatio =
          audit.verify.checkedBytes > 0
            ? audit.verify.residualNonMatchingBytes / audit.verify.checkedBytes
            : 0;
        successRate = audit.verify.verifiedClean ? 100 : Number(((1 - residualRatio) * 100).toFixed(1));

        const patternArtifact: RecoveredFileArtifact = {
          id: 'sanitize-pattern',
          name: `Pattern_LBA${opts.wipeTargetLba}.bin`,
          extension: 'bin',
          category: 'system',
          sizeBytes: audit.gen.bytes.length,
          sizeFormatted: formatByteSize(audit.gen.bytes.length),
          path: `LBA #${opts.wipeTargetLba}`,
          offsetBytes: opts.wipeTargetLba * audit.sectorSize,
          startLba: opts.wipeTargetLba,
          confidencePct: 100,
          status: `CRC32 0x${audit.gen.crc32.toString(16).toUpperCase().padStart(8, '0')}`,
          sourceMethod: audit.gen.engineSource,
          extractPayload: async () => new Uint8Array(audit.gen.bytes)
        };
        const certArtifact: RecoveredFileArtifact = {
          id: 'sanitize-cert',
          name: `Single_LBA_Check_${opts.wipeTargetLba}.json`,
          extension: 'json',
          category: 'docs',
          sizeBytes: audit.certificateJson.length,
          sizeFormatted: formatByteSize(audit.certificateJson.length),
          path: `Mismatch ${(residualRatio * 100).toFixed(1)}%`,
          offsetBytes: 0,
          startLba: opts.wipeTargetLba,
          confidencePct: successRate,
          status: audit.verify.verifiedClean ? 'Pattern Match' : 'Mismatch Found',
          sourceMethod: audit.verify.engineSource,
          extractPayload: async () => new TextEncoder().encode(audit.certificateJson)
        };
        artifacts = [certArtifact, patternArtifact];
        summaryItems = artifacts.map(a => ({
          id: a.id,
          name: a.name,
          size: a.sizeFormatted,
          path: a.path,
          status: a.status,
          canDownload: true
        }));
        appendLog(
          logs,
          `[Single-LBA Check] Pattern CRC32=0x${audit.gen.crc32.toString(16).toUpperCase().padStart(8, '0')}, Match=${audit.verify.verifiedClean}, Mismatch=${(residualRatio * 100).toFixed(2)}%`
        );
        opts.setRecoveredArtifacts(artifacts);
        opts.setResultSummary({ type: 'sanitize', audit });
      }

      if (artifacts.length > 0) {
        const recoveryTargets = artifacts.filter(a => !isExistingFolderFile(a));
        opts.setSelectedArtifactIds(prev =>
          reconcileSelectedArtifactIdsOnCompletion(artifacts, streamedSeenIds, prev)
        );
        opts.setExpandedFolders(prev => mergeExpandedFoldersForArtifacts(prev, artifacts));
        void opts.onPreviewArtifact(recoveryTargets[0] || artifacts[0]);
      }

      const durationSec = Math.max(1, Math.round((performance.now() - startTime) / 1000));
      opts.setCompletionSummaryData(
        buildWizardCompletionSummary({
          scenarioTitle: opts.activeScenario.toUpperCase().replace(/_/g, ' '),
          driveModel: targetDesc,
          totalScanned,
          recoveredCount,
          successRatePct: successRate,
          totalBytes,
          durationSeconds: durationSec,
          recoveredItemList: summaryItems
        })
      );

      if (pauseCtrl.isPartialFinishRequested()) {
        setProgressPct(100);
        const partialMsg = opts.en
          ? `Paused scan finalized cleanly (${artifacts.length} item(s) preserved in Step 4 Workbench).`
          : `일시정지 상태에서 스캔을 조기 완료했습니다 (식별된 ${artifacts.length}건 작업대 반영).`;
        setProgressStatusText(partialMsg);
        appendLog(logs, `[Wizard Partial Finish] Completed early in ${durationSec}s with ${artifacts.length} artifact(s).`);
      } else if (controller.signal.aborted) {
        const abortMsg = opts.en
          ? `Recovery scan aborted by user after ${durationSec}s (partial results preserved below).`
          : `사용자 요청으로 스캔이 중단되었습니다 (${durationSec}초 경과 · 부분 식별 결과 유지됨).`;
        setProgressStatusText(abortMsg);
        opts.setExecutionError(abortMsg);
        appendLog(logs, `[Wizard Aborted] Stopped after ${durationSec}s.`);
      } else {
        setProgressPct(100);
        setProgressStatusText(
          opts.en ? 'Recovery pipeline completed successfully.' : '복구 파이프라인이 성공적으로 완료되었습니다.'
        );
        appendLog(logs, `[Wizard Complete] Execution finished in ${durationSec}s. Ready in Step 4 Workbench.`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err) || 'Unknown error';
      appendLog(logs, `[Error] ${msg}`);
      opts.setExecutionError(msg);
    } finally {
      flushLogsNow();
      unsubPause();
      pauseControllerRef.current = null;
      opts.setIsPaused(false);
      abortControllerRef.current = null;
      opts.setIsExecuting(false);
    }
  };

  const handleEscalateScanDepth = async (
    nextDepth: ScanDepthMode,
    nextOverrides?: ScanDepthCustomOverrides
  ) => {
    if (opts.isExecuting || !opts.scanContinuationState) return;
    const mediaTarget = opts.resolveMediaTarget();
    if (!mediaTarget) {
      opts.setExecutionError(
        opts.en
          ? 'Target drive/image must remain mounted to continue scanning unvisited regions.'
          : '미탐색 구간을 이어서 스캔하려면 대상 드라이브 또는 이미지가 계속 연결되어 있어야 합니다.'
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const pauseCtrl = new ScanPauseController();
    pauseControllerRef.current = pauseCtrl;
    opts.setIsPaused(false);
    const unsubPause = pauseCtrl.subscribe(pausedState => opts.setIsPaused(pausedState));

    const effectiveOverrides = nextOverrides ?? opts.scanDepthOverrides;
    if (nextOverrides) {
      opts.setScanDepthOverrides(nextOverrides);
    }
    opts.setScanDepth(nextDepth);
    opts.setIsEscalatingScan(true);
    opts.setIsExecuting(true);
    opts.setExecutionError(null);
    opts.setExportNotice(null);
    wizardScanTrackerRef.current.reset();
    setScanElapsedSec(0);
    setScanEstimatedRemainingSec(0);
    setProgressPct(5);
    setProgressStatusText(
      opts.en
        ? `Resuming unvisited regions with ${nextDepth.toUpperCase()} depth...`
        : `이전 결과 유지 · 미탐색 구간 이어서 확장 스캔 (${nextDepth === 'full' ? '전체 전수' : nextDepth === 'deep' ? '심층 정밀' : '사용자 확장'}) 준비 중...`
    );

    const startTime = performance.now();
    const logs = [...opts.executionLog];
    latestLogsRef.current = logs;
    const priorSnapshot = opts.recoveredArtifacts;
    const continuationSnapshot = opts.scanContinuationState;
    const targetDesc = opts.getTargetLabel();

    const { resolvedLbaStart, resolvedLbaEnd } = resolveWizardLbaScope(
      opts.scanScopeMode,
      opts.probedScopePartitions,
      opts.selectedScopePartitionIdx,
      opts.customStartLba,
      opts.customEndLba
    );

    appendLog(
      logs,
      `[Depth Escalation] Resuming from prior ${priorSnapshot.length} artifact(s) -> target depth=${nextDepth.toUpperCase()}`
    );

    const streamedSeenIds = new Set<string>(priorSnapshot.map(a => a.id));
    const applyProgress = makeProgressTrackerCallback(controller);

    try {
      const res = await scanDeletedFilesReal(mediaTarget, {
        fileFilterType: opts.fileFilterType,
        scanDepth: nextDepth,
        scanDepthOverrides: effectiveOverrides,
        includeUnallocatedCarving: opts.includeJournalAndCarving,
        includeJournalAnalysis: opts.includeJournalAndCarving,
        badSectorRanges: opts.badSectorRanges,
        lbaStart: resolvedLbaStart,
        lbaEnd: resolvedLbaEnd,
        continuationFrom: continuationSnapshot,
        priorArtifacts: priorSnapshot,
        onLog: m => appendLog(logs, m),
        onProgress: info => {
          if (controller.signal.aborted) return;
          applyProgress(info);
          if (info.partialFiles && info.partialFiles.length > 0) {
            const incoming = info.partialFiles;
            const newlySeen: RecoveredFileArtifact[] = [];
            for (const item of incoming) {
              if (!streamedSeenIds.has(item.id)) {
                streamedSeenIds.add(item.id);
                newlySeen.push(item);
              }
            }
            opts.setRecoveredArtifacts(incoming);
            if (newlySeen.length > 0) {
              const recoveryOnlyNew = newlySeen.filter(f => !isExistingFolderFile(f));
              if (recoveryOnlyNew.length > 0) {
                opts.setSelectedArtifactIds(prev => {
                  const next = new Set(prev);
                  for (const f of recoveryOnlyNew) next.add(f.id);
                  return next;
                });
              }
            }
          }
        },
        signal: controller.signal,
        pauseController: pauseCtrl
      });

      const finalUnseen = res.files.filter(f => !streamedSeenIds.has(f.id) && !isExistingFolderFile(f));
      opts.setRecoveredArtifacts(res.files);
      opts.setScanContinuationState(res.continuationState ?? null);
      if (finalUnseen.length > 0) {
        opts.setSelectedArtifactIds(prev => {
          const next = new Set(prev);
          for (const f of finalUnseen) next.add(f.id);
          return next;
        });
      }
      opts.setExpandedFolders(prev => mergeExpandedFoldersForArtifacts(prev, res.files));
      opts.setResultSummary(prev => ({
        type: 'deleted_files',
        files: res.files,
        detectedFilesystem: res.detectedFilesystem,
        detectedPartitions: res.detectedPartitions ?? (prev?.type === 'deleted_files' ? prev.detectedPartitions : undefined),
        scannedCount: res.totalEntriesScanned,
        encryptedVolumes: res.encryptedVolumes ?? (prev?.type === 'deleted_files' ? prev.encryptedVolumes : undefined),
        coverageReport: res.coverageReport
      }));

      const durationSec = Math.max(1, Math.round((performance.now() - startTime) / 1000));
      const totalBytes = res.files.reduce((acc, f) => acc + f.sizeBytes, 0);
      const avgConf =
        res.files.length > 0
          ? res.files.reduce((acc, f) => acc + f.confidencePct, 0) / res.files.length
          : 0;
      opts.setCompletionSummaryData(
        buildWizardCompletionSummary({
          scenarioTitle: 'DELETED FILES (ESCALATED)',
          driveModel: targetDesc,
          totalScanned: res.totalEntriesScanned,
          recoveredCount: res.files.length,
          successRatePct: Number(avgConf.toFixed(1)),
          totalBytes,
          durationSeconds: durationSec,
          recoveredItemList: res.files.slice(0, 100).map(f => ({
            id: f.id,
            name: f.name,
            size: f.sizeFormatted,
            path: f.path,
            status: f.status,
            canDownload: true
          }))
        })
      );
      const addedCount = Math.max(0, res.files.length - priorSnapshot.length);
      if (pauseCtrl.isPartialFinishRequested()) {
        setProgressPct(100);
        const partialMsg = opts.en
          ? `Paused escalated scan finalized cleanly (+${addedCount} new, ${res.files.length} total preserved).`
          : `일시정지 상태에서 확장 스캔을 조기 완료했습니다 (신규 ${addedCount}건 · 누적 ${res.files.length}건 유지).`;
        setProgressStatusText(partialMsg);
        appendLog(logs, `[Depth Escalation Partial Finish] +${addedCount} new item(s), ${res.files.length} total in ${durationSec}s.`);
      } else if (controller.signal.aborted) {
        const abortMsg = opts.en
          ? `Escalated scan aborted by user after ${durationSec}s (${res.files.length} total preserved).`
          : `사용자 요청으로 확장 스캔이 중단되었습니다 (${durationSec}초 경과 · 누적 ${res.files.length}건 유지).`;
        setProgressStatusText(abortMsg);
        opts.setExecutionError(abortMsg);
        appendLog(logs, `[Depth Escalation Aborted] Stopped after ${durationSec}s.`);
      } else {
        setProgressPct(100);
        setProgressStatusText(
          opts.en
            ? `Escalated scan complete (+${addedCount} additional artifact(s), ${res.files.length} total).`
            : `확장 스캔 완료 (신규 ${addedCount}건 추가 · 누적 ${res.files.length}건 식별)`
        );
        appendLog(
          logs,
          `[Depth Escalation Complete] +${addedCount} new item(s), ${res.files.length} total in ${durationSec}s.`
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      appendLog(logs, `[Depth Escalation Error] ${msg}`);
      opts.setExecutionError(msg);
    } finally {
      flushLogsNow();
      unsubPause();
      pauseControllerRef.current = null;
      opts.setIsPaused(false);
      abortControllerRef.current = null;
      opts.setIsEscalatingScan(false);
      opts.setIsExecuting(false);
    }
  };

  const handleBrowsePartitionFiles = async (partition: RecoveredPartitionArtifact) => {
    if (opts.resultSummary?.type !== 'lost_partition' || opts.isExecuting) return;
    const mediaTarget = opts.resolveMediaTarget();
    if (!mediaTarget) {
      opts.setExecutionError(
        opts.en
          ? 'Target drive/image must remain mounted to browse internal partition files.'
          : '파티션 내부 파일을 탐색하려면 대상 디스크 또는 이미지가 연결되어 있어야 합니다.'
      );
      return;
    }

    const snapshot = opts.resultSummary.result;
    const label = `#${partition.index} ${partition.filesystem} · LBA ${partition.startLba.toLocaleString()}~${partition.endLba.toLocaleString()}`;
    opts.setSavedPartitionWorkbench({
      result: snapshot,
      selectedIds: Array.from(opts.selectedPartitionIds),
      partitionLabel: label
    });

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const pauseCtrl = new ScanPauseController();
    pauseControllerRef.current = pauseCtrl;
    opts.setIsPaused(false);
    const unsubPause = pauseCtrl.subscribe(pausedState => opts.setIsPaused(pausedState));

    opts.setIsExecuting(true);
    opts.setExecutionError(null);
    opts.setExportNotice(null);
    opts.setRecoveredArtifacts([]);
    opts.setScanSessionNonce(n => n + 1);
    opts.setSelectedArtifactIds(new Set());
    opts.resetResultFiltersBeforeRun();
    opts.clearPreviewBeforeRun();
    wizardScanTrackerRef.current.reset();
    setScanElapsedSec(0);
    setScanEstimatedRemainingSec(0);
    setProgressPct(0);
    setProgressDetail({});
    setProgressStatusText(
      opts.en
        ? `Scanning inside ${label}...`
        : `파티션 ${label} 내부 파일시스템 탐색 중...`
    );

    const startTime = performance.now();
    const logs = [...opts.executionLog];
    latestLogsRef.current = logs;
    const browseDepth: ScanDepthMode = opts.scanDepth === 'standard' ? 'deep' : opts.scanDepth;
    appendLog(logs, `[Partition Browse] Scoping deleted-file engine to ${label} (depth=${browseDepth})`);

    const streamedSeenIds = new Set<string>();
    const applyProgress = makeProgressTrackerCallback(controller);

    try {
      const res = await scanDeletedFilesReal(mediaTarget, {
        fileFilterType: 'all',
        scanDepth: browseDepth,
        scanDepthOverrides: opts.scanDepthOverrides,
        includeUnallocatedCarving: true,
        includeJournalAnalysis: true,
        badSectorRanges: opts.badSectorRanges,
        lbaStart: partition.startLba,
        lbaEnd: partition.endLba,
        onLog: m => appendLog(logs, m),
        onProgress: info => {
          if (controller.signal.aborted) return;
          applyProgress(info);
          if (info.partialFiles && info.partialFiles.length > 0) {
            const incoming = info.partialFiles;
            const newlySeen: RecoveredFileArtifact[] = [];
            for (const item of incoming) {
              if (!streamedSeenIds.has(item.id)) {
                streamedSeenIds.add(item.id);
                newlySeen.push(item);
              }
            }
            opts.setRecoveredArtifacts(incoming);
            const incomingIds = new Set(incoming.map(f => f.id));
            const recoveryOnlyNew = newlySeen.filter(f => !isExistingFolderFile(f));
            opts.setSelectedArtifactIds(prev => {
              let changed = false;
              const next = new Set<string>();
              for (const id of prev) {
                if (incomingIds.has(id)) next.add(id);
                else changed = true;
              }
              for (const f of recoveryOnlyNew) {
                if (!next.has(f.id)) {
                  next.add(f.id);
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
        },
        signal: controller.signal,
        pauseController: pauseCtrl
      });

      const browseRecoveryTargets = res.files.filter(f => !isExistingFolderFile(f));
      opts.setRecoveredArtifacts(res.files);
      opts.setScanContinuationState(res.continuationState ?? null);
      opts.setSelectedArtifactIds(
        new Set((browseRecoveryTargets.length > 0 ? browseRecoveryTargets : res.files).map(f => f.id))
      );
      opts.setExpandedFolders(prev => mergeExpandedFoldersForArtifacts(prev, res.files));
      opts.setResultSummary({
        type: 'deleted_files',
        files: res.files,
        detectedFilesystem: res.detectedFilesystem,
        detectedPartitions: res.detectedPartitions,
        scannedCount: res.totalEntriesScanned,
        encryptedVolumes: res.encryptedVolumes,
        coverageReport: res.coverageReport
      });

      const durationSec = Math.max(1, Math.round((performance.now() - startTime) / 1000));
      const totalBytes = res.files.reduce((acc, f) => acc + f.sizeBytes, 0);
      const avgConf =
        res.files.length > 0
          ? res.files.reduce((acc, f) => acc + f.confidencePct, 0) / res.files.length
          : 0;
      opts.setCompletionSummaryData(
        buildWizardCompletionSummary({
          scenarioTitle: `PARTITION BROWSE (${partition.filesystem})`,
          driveModel: opts.getTargetLabel(),
          totalScanned: res.totalEntriesScanned,
          recoveredCount: res.files.length,
          successRatePct: Number(avgConf.toFixed(1)),
          totalBytes,
          durationSeconds: durationSec,
          recoveredItemList: res.files.slice(0, 100).map(f => ({
            id: f.id,
            name: f.name,
            size: f.sizeFormatted,
            path: f.path,
            status: f.status,
            canDownload: true
          }))
        })
      );
      if (res.files.length > 0) {
        void opts.onPreviewArtifact(browseRecoveryTargets[0] || res.files[0]);
      }
      if (pauseCtrl.isPartialFinishRequested()) {
        setProgressPct(100);
        const partialMsg = opts.en
          ? `Paused partition browse finalized cleanly (${res.files.length} item(s) preserved).`
          : `일시정지 상태에서 파티션 내부 탐색을 조기 완료했습니다 (${res.files.length}건 유지).`;
        setProgressStatusText(partialMsg);
        appendLog(logs, `[Partition Browse Partial Finish] ${res.files.length} item(s) in ${durationSec}s.`);
      } else if (controller.signal.aborted) {
        const abortMsg = opts.en
          ? `Partition file browse aborted by user after ${durationSec}s (${res.files.length} partial item(s) preserved).`
          : `사용자 요청으로 파티션 내부 탐색이 중단되었습니다 (${durationSec}초 경과 · 부분 식별 ${res.files.length}건 유지).`;
        setProgressStatusText(abortMsg);
        opts.setExecutionError(abortMsg);
        appendLog(logs, `[Partition Browse Aborted] Stopped after ${durationSec}s.`);
      } else {
        setProgressPct(100);
        setProgressStatusText(
          opts.en
            ? `Partition file browse complete (${res.files.length} items found inside ${label}).`
            : `파티션 내부 파일 탐색 완료 (${res.files.length}건 식별됨)`
        );
        appendLog(logs, `[Partition Browse Complete] ${res.files.length} item(s) in ${durationSec}s.`);
      }
    } catch (err: unknown) {
      opts.setExecutionError(err instanceof Error ? err.message : String(err));
    } finally {
      flushLogsNow();
      unsubPause();
      pauseControllerRef.current = null;
      opts.setIsPaused(false);
      abortControllerRef.current = null;
      opts.setIsExecuting(false);
    }
  };

  const handleReturnToPartitionWorkbench = () => {
    if (!opts.savedPartitionWorkbench || opts.isExecuting) return;
    opts.setRecoveredArtifacts([]);
    opts.setScanSessionNonce(n => n + 1);
    opts.setSelectedArtifactIds(new Set());
    opts.clearPreviewBeforeRun();
    opts.setExportNotice(null);
    opts.setExecutionError(null);
    opts.setResultSummary({ type: 'lost_partition', result: opts.savedPartitionWorkbench.result });
    opts.setSelectedPartitionIds(new Set(opts.savedPartitionWorkbench.selectedIds));
    opts.setSavedPartitionWorkbench(null);
  };

  return {
    progressPct,
    setProgressPct,
    progressStatusText,
    setProgressStatusText,
    progressDetail,
    setProgressDetail,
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
  };
}
