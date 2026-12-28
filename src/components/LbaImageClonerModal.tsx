import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  HardDrive,
  Play,
  Pause,
  RotateCcw,
  Save,
  FolderOpen,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Layers,
  Eraser,
  RefreshCw,
  Activity,
  Download
} from 'lucide-react';
import {
  DdrescueBackendStatus,
  DdrescueRetryEvent,
  DiskDrive,
  LbaCloneSessionState,
  PartitionEntryRecord
} from '../types';
import { formatFriendlyDiskLabel } from '../utils/recoveryDisplayLabels';
import { ModalNoticeBanner } from './shared/ModalNoticeBanner';
import {
  coalesceCloneIntervals,
  createInitialCloneSession,
  getDefaultClonePaths,
  parseCloneMapJson,
  serializeCloneMapJson,
  summarizeCloneStats,
  validateCloneOutputPath
} from '../utils/lbaImageCloner';
import {
  invokeTauriCopyLbaChunk,
  invokeTauriLoadCloneMap,
  invokeTauriPauseDdrescueBackup,
  invokeTauriSaveCloneMap,
  invokeTauriStartDdrescueBackup,
  isTauriDesktopRuntime,
  queryTauriDdrescueBackupStatus,
  queryTauriRawSectorRange
} from '../utils/nativeDriveEngine';
import {
  RecoveryDdrescuePlanResult,
  runRecoveryDdrescuePlan
} from '../utils/recoveryDllBridge';
import { parsePartitionTableFromRawBytes } from '../utils/partitionParser';
import { isBrowserMountedDrive, readMountedBrowserImageRange } from '../utils/browserImageMount';
import { triggerBlobDownload } from '../utils/realRecoveryEngine';
import { isOverwriteSafe } from '../utils/recoveryOverwriteGuard';
import {
  buildCheckpointFromLoadedMap,
  buildCloneCheckpointFromSession,
  clearAllCloneCheckpointData,
  clearCloneCheckpoint,
  CloneCheckpointRecord,
  deleteClonePartialBytesFromOpfs,
  loadCloneCheckpoint,
  loadClonePartialBytesFromOpfs,
  restoreSessionFromCloneCheckpoint,
  saveCloneCheckpoint,
  saveClonePartialBytesToOpfs
} from '../utils/cloneCheckpoint';
import { AdaptiveScanTracker, formatScanDuration } from '../utils/scanSpeedAndEta';

interface LbaImageClonerModalProps {
  isOpen: boolean;
  onClose: () => void;
  drive: DiskDrive;
  initialRange?: { startLba: number; endLba: number } | null;
  isInline?: boolean;
  additionalProtectedDrives?: DiskDrive[];
  workbenchDestDir?: string;
  overwriteGuardBlocked?: boolean;
  overwriteGuardReason?: string;
  readOnlyLocked?: boolean;
  onBeforeRecoveryAction?: (actionLabel: string, overrideTargetPath?: string) => boolean;
}

export const LbaImageClonerModal: React.FC<LbaImageClonerModalProps> = ({
  isOpen,
  onClose,
  drive,
  initialRange,
  isInline = false,
  additionalProtectedDrives = [],
  workbenchDestDir,
  overwriteGuardBlocked = false,
  overwriteGuardReason,
  readOnlyLocked = false,
  onBeforeRecoveryAction
}) => {
  const maxLba = Math.max(0, (drive.totalSectors || 2048) - 1);
  const sectorSize = drive.hardwareSpecs?.logicalSectorSize || 512;

  const [startLbaInput, setStartLbaInput] = useState<string>('0');
  const [endLbaInput, setEndLbaInput] = useState<string>('2047');
  const [chunkSectors, setChunkSectors] = useState<number>(128);
  const [maxRetries, setMaxRetries] = useState<number>(3);
  const [autoZeroFillBad, setAutoZeroFillBad] = useState<boolean>(false);
  const [outputPath, setOutputPath] = useState<string>('');
  const [mapPath, setMapPath] = useState<string>('');
  const [partitions, setPartitions] = useState<PartitionEntryRecord[]>([]);
  const [session, setSession] = useState<LbaCloneSessionState | null>(null);
  const [backendStatus, setBackendStatus] = useState<DdrescueBackendStatus | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isZeroFilling, setIsZeroFilling] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [recoveryPlan, setRecoveryPlan] = useState<RecoveryDdrescuePlanResult | null>(null);
  const [pendingCheckpoint, setPendingCheckpoint] = useState<CloneCheckpointRecord | null>(null);
  const [isRestoringCheckpoint, setIsRestoringCheckpoint] = useState<boolean>(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const clonedBytesRef = useRef<Uint8Array | null>(null);
  const cloneStopRequestedRef = useRef<boolean>(false);
  const mapFileInputRef = useRef<HTMLInputElement | null>(null);
  const [hasDownloadableImage, setHasDownloadableImage] = useState<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const activeDriveIdRef = useRef<string>(drive.id);
  activeDriveIdRef.current = drive.id;
  const planReqIdRef = useRef<number>(0);
  const lastCheckpointSaveAtRef = useRef<number>(0);
  const lastOpfsSaveAtRef = useRef<number>(0);
  const latestTauriSnapRef = useRef<DdrescueBackendStatus | null>(null);
  const maxRetriesRef = useRef<number>(maxRetries);
  maxRetriesRef.current = maxRetries;
  const autoZeroFillRef = useRef<boolean>(autoZeroFillBad);
  autoZeroFillRef.current = autoZeroFillBad;
  const clonerTrackerRef = useRef<AdaptiveScanTracker>(new AdaptiveScanTracker({ windowMs: 3000 }));
  const prevPollBytesRef = useRef<number>(0);
  const prevPollTsRef = useRef<number>(0);
  const tauriActive = isTauriDesktopRuntime() && drive.id.startsWith('drive-tauri-physical-');
  const browserImageActive = isBrowserMountedDrive(drive);
  const mediaActive = tauriActive || browserImageActive;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cloneStopRequestedRef.current = true;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      clonedBytesRef.current = null;
    };
  }, []);

  const resolveClonePathsForRange = (sLba: number, eLba: number): { outputPath: string; mapPath: string } => {
    const defaults = getDefaultClonePaths(drive, sLba, eLba, additionalProtectedDrives);
    const trimmedDir = (workbenchDestDir || '').trim().replace(/[\\/]+$/, '');
    if (trimmedDir && validateCloneOutputPath(drive, trimmedDir, additionalProtectedDrives).valid) {
      const sep = trimmedDir.includes('/') && !trimmedDir.includes('\\') ? '/' : '\\';
      const driveIdx = drive.id.startsWith('drive-tauri-physical-')
        ? parseInt(drive.id.replace('drive-tauri-physical-', ''), 10) || 0
        : 0;
      const customOut = `${trimmedDir}${sep}PhysicalDrive${driveIdx}_LBA_${sLba}_${eLba}.img`;
      return {
        outputPath: customOut,
        mapPath: `${customOut}.map.json`
      };
    }
    return {
      outputPath: defaults.outputPath,
      mapPath: defaults.mapPath
    };
  };

  const buildSessionFromSnap = (snap: DdrescueBackendStatus): LbaCloneSessionState => ({
    version: 2,
    driveId: browserImageActive ? drive.id : `drive-tauri-physical-${snap.driveIndex}`,
    driveModel: snap.driveModel || drive.model,
    driveSerial: snap.driveSerial || drive.serialNumber,
    sectorSize: snap.sectorSize || sectorSize,
    rangeStartLba: snap.rangeStartLba,
    rangeEndLba: snap.rangeEndLba,
    outputPath: snap.outputPath,
    mapPath: snap.mapPath,
    phase: snap.phase === 'error' ? 'paused' : snap.phase,
    chunkSectors: snap.chunkSectors,
    copiedSectors: snap.finishedSectors,
    badSectors: snap.badSectors,
    retriedSectors: snap.totalRetryAttempts,
    bytesWritten: snap.bytesWritten,
    startedAt: Date.now() - snap.elapsedMs,
    updatedAt: Date.now(),
    intervals: snap.intervals
  });

  const persistCheckpointFromSnap = (
    snap: DdrescueBackendStatus,
    options?: { force?: boolean; saveOpfsBytes?: boolean; opfsBuffer?: Uint8Array | null }
  ) => {
    const sess = buildSessionFromSnap(snap);
    if (snap.phase === 'completed') {
      clearCloneCheckpoint(sess.driveId);
      if (browserImageActive) {
        void deleteClonePartialBytesFromOpfs(sess.driveId);
      }
      setPendingCheckpoint(null);
      return;
    }

    const now = Date.now();
    if (!options?.force && now - lastCheckpointSaveAtRef.current < 1800) {
      return;
    }
    lastCheckpointSaveAtRef.current = now;

    const bufToSave = options?.opfsBuffer ?? clonedBytesRef.current;
    const shouldSaveOpfs =
      browserImageActive &&
      Boolean(bufToSave && bufToSave.length > 0) &&
      (options?.saveOpfsBytes || options?.force || now - lastOpfsSaveAtRef.current >= 5000);

    const cp = buildCloneCheckpointFromSession(sess, {
      maxRetries: snap.maxRetries || maxRetriesRef.current,
      autoZeroFillBad: snap.zeroFillBad ?? autoZeroFillRef.current,
      elapsedMs: snap.elapsedMs,
      rescuedOnRetrySectors: snap.rescuedOnRetrySectors,
      hasOpfsPartialBytes: browserImageActive && Boolean(bufToSave && bufToSave.length > 0),
      sourceRuntime: browserImageActive ? 'browser' : 'tauri'
    });
    saveCloneCheckpoint(cp);

    if (shouldSaveOpfs && bufToSave) {
      lastOpfsSaveAtRef.current = now;
      void saveClonePartialBytesToOpfs(sess.driveId, bufToSave).then(ok => {
        if (!ok) {
          saveCloneCheckpoint({ ...cp, hasOpfsPartialBytes: false });
        }
      });
    }
  };

  const syncSnapshotToSession = (snap: DdrescueBackendStatus) => {
    setBackendStatus(snap);
    setSession(buildSessionFromSnap(snap));
  };

  useEffect(() => {
    if (!isOpen) {
      cloneStopRequestedRef.current = true;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      clonedBytesRef.current = null;
      setHasDownloadableImage(false);
      return;
    }

    const sLba = initialRange ? Math.max(0, Math.floor(initialRange.startLba)) : 0;
    const defaultSpan = Math.min(maxLba, sLba + 16383);
    const eLba = initialRange ? Math.max(sLba, Math.min(maxLba, Math.floor(initialRange.endLba))) : defaultSpan;

    setStartLbaInput(String(sLba));
    setEndLbaInput(String(eLba));

    const resolvedPaths = resolveClonePathsForRange(sLba, eLba);
    setOutputPath(resolvedPaths.outputPath);
    setMapPath(resolvedPaths.mapPath);
    setSession(null);
    setBackendStatus(null);
    setRecoveryPlan(null);
    setPendingCheckpoint(null);
    setStatusMessage(null);
    setErrorMessage(null);
    clonedBytesRef.current = null;
    cloneStopRequestedRef.current = false;
    setHasDownloadableImage(false);
    lastCheckpointSaveAtRef.current = 0;
    lastOpfsSaveAtRef.current = 0;
    latestTauriSnapRef.current = null;
    clonerTrackerRef.current.reset();
    prevPollBytesRef.current = 0;
    prevPollTsRef.current = 0;

    let cancelled = false;
    if (mediaActive) {
      const parsedIdx = parseInt(drive.id.replace('drive-tauri-physical-', ''), 10);
      const expectedIdx = Number.isNaN(parsedIdx) ? null : parsedIdx;
      void (async () => {
        const [rangeRes, liveSnap] = await Promise.all([
          queryTauriRawSectorRange(drive, 0, 34),
          tauriActive ? queryTauriDdrescueBackupStatus() : Promise.resolve(null)
        ]);
        if (cancelled || !isMountedRef.current) return;
        if (rangeRes.supported && rangeRes.bytes.length >= 512) {
          const parsed = parsePartitionTableFromRawBytes(rangeRes.bytes, rangeRes.sectorSize || 512);
          setPartitions(parsed.entries);
        } else {
          setPartitions([]);
        }
        if (
          liveSnap &&
          liveSnap.isRunning &&
          (expectedIdx === null || liveSnap.driveIndex === expectedIdx)
        ) {
          clonerTrackerRef.current.seedCheckpoint({
            activeElapsedSec: liveSnap.elapsedMs / 1000,
            speedMbPerSec: liveSnap.throughputMbSec,
            completedUnits: liveSnap.finishedSectors + liveSnap.badSectors,
            totalUnits: liveSnap.totalSectors,
            scannedBytes: liveSnap.bytesWritten,
            totalTargetBytes: liveSnap.totalSectors * (liveSnap.sectorSize || sectorSize)
          });
          prevPollBytesRef.current = liveSnap.bytesWritten;
          prevPollTsRef.current = performance.now();
          latestTauriSnapRef.current = liveSnap;
          syncSnapshotToSession(liveSnap);
          setIsRunning(true);
          setPendingCheckpoint(null);
          return;
        }
        setIsRunning(false);

        let bestCp: CloneCheckpointRecord | null = loadCloneCheckpoint(drive.id);

        // In Tauri mode, auto-probe saved or default .map.json so paused/crashed disk sessions recover even without localStorage
        if (tauriActive) {
          const candidateMapPaths = Array.from(
            new Set([bestCp?.mapPath, resolvedPaths.mapPath].filter((p): p is string => Boolean(p && p.trim())))
          );
          for (const candidatePath of candidateMapPaths) {
            const loadedRes = await invokeTauriLoadCloneMap(candidatePath);
            if (cancelled || !isMountedRef.current) return;
            if (loadedRes.ok && loadedRes.jsonContent) {
              const parsedMap = parseCloneMapJson(loadedRes.jsonContent);
              if (parsedMap && (!parsedMap.driveId || parsedMap.driveId === drive.id)) {
                const diskCp = buildCheckpointFromLoadedMap(parsedMap, drive.id, 'tauri');
                if (diskCp && (!bestCp || diskCp.savedAt >= bestCp.savedAt)) {
                  bestCp = diskCp;
                }
              }
            }
          }
        }

        // Also check if an in-memory paused/error backend snapshot exists for this drive
        if (
          !bestCp &&
          liveSnap &&
          !liveSnap.isRunning &&
          (liveSnap.phase === 'paused' || liveSnap.phase === 'error') &&
          (expectedIdx === null || liveSnap.driveIndex === expectedIdx)
        ) {
          const snapSess = buildSessionFromSnap(liveSnap);
          const snapCp = buildCloneCheckpointFromSession(snapSess, {
            maxRetries: liveSnap.maxRetries || 3,
            autoZeroFillBad: liveSnap.zeroFillBad,
            elapsedMs: liveSnap.elapsedMs,
            rescuedOnRetrySectors: liveSnap.rescuedOnRetrySectors,
            sourceRuntime: 'tauri'
          });
          if (snapCp.phase !== 'completed') {
            bestCp = snapCp;
          }
        }

        if (bestCp && !cancelled && isMountedRef.current) {
          setPendingCheckpoint(bestCp);
        }
      })();
    } else {
      setPartitions([]);
      setIsRunning(false);
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, drive.id, initialRange, maxLba, tauriActive, mediaActive]);

  useEffect(() => {
    if (!isRunning || !isOpen || !tauriActive) {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    const poll = async () => {
      const snap = await queryTauriDdrescueBackupStatus();
      if (!snap) return;
      const now = performance.now();
      const prevBytes = prevPollBytesRef.current;
      const prevTs = prevPollTsRef.current;
      if (prevTs > 0 && snap.bytesWritten > prevBytes) {
        clonerTrackerRef.current.recordIoSample(
          snap.bytesWritten - prevBytes,
          Math.max(5, now - prevTs)
        );
      }
      prevPollBytesRef.current = snap.bytesWritten;
      prevPollTsRef.current = now;

      const effSecSize = snap.sectorSize || sectorSize;
      const totalTargetBytes = Math.max(1, snap.totalSectors * effSecSize);
      const doneWorkUnits =
        snap.phase === 'copying'
          ? Math.max(0, snap.totalSectors - snap.nonTriedSectors)
          : snap.finishedSectors + snap.badSectors;
      const trackerSnap = clonerTrackerRef.current.updateProgress({
        percent:
          snap.phase === 'completed'
            ? 100
            : (doneWorkUnits / Math.max(1, snap.totalSectors)) * 100,
        completedUnits: doneWorkUnits,
        totalUnits: snap.totalSectors,
        scannedBytes: snap.bytesWritten,
        totalTargetBytes,
        measuredSpeedMbSec: snap.throughputMbSec > 0 ? snap.throughputMbSec : undefined,
        stageKey: `ddrescue_${snap.phase}`,
        byteLinearStage: snap.phase === 'copying'
      });

      const enrichedSnap: DdrescueBackendStatus = {
        ...snap,
        etaSeconds: snap.phase === 'completed' ? 0 : trackerSnap.etaSeconds
      };

      latestTauriSnapRef.current = enrichedSnap;
      syncSnapshotToSession(enrichedSnap);

      if (!enrichedSnap.isRunning) {
        setIsRunning(false);
        persistCheckpointFromSnap(enrichedSnap, { force: true });
        if (snap.phase === 'completed') {
          setStatusMessage(
            `다중 패스 백업 완료 — 복구 ${snap.finishedSectors.toLocaleString()} 섹터 (재시도 구출 ${snap.rescuedOnRetrySectors.toLocaleString()}건, 영구 BAD ${snap.badSectors.toLocaleString()}건)`
          );
        } else if (snap.phase === 'paused') {
          setStatusMessage('Tauri 백엔드 백업이 일시 정지되었으며 이어하기 체크포인트(.map.json)가 저장되었습니다.');
        } else if (snap.phase === 'error') {
          setErrorMessage(snap.lastError || 'ddrescue 백엔드 작업 중 오류가 발생했습니다. 체크포인트에서 이어서 재개할 수 있습니다.');
        }
      } else {
        persistCheckpointFromSnap(snap);
      }
    };

    pollTimerRef.current = setInterval(() => {
      void poll();
    }, 150);

    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (latestTauriSnapRef.current && latestTauriSnapRef.current.isRunning) {
        persistCheckpointFromSnap(latestTauriSnapRef.current, { force: true });
      }
    };
  }, [isRunning, isOpen, tauriActive]);

  useEffect(() => {
    const reqId = ++planReqIdRef.current;
    const reqDriveId = drive.id;
    if (!isOpen || !session || session.intervals.length === 0) {
      setRecoveryPlan(null);
      return;
    }
    void runRecoveryDdrescuePlan(session.intervals, chunkSectors).then(plan => {
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        activeDriveIdRef.current !== reqDriveId ||
        planReqIdRef.current !== reqId
      ) {
        return;
      }
      setRecoveryPlan(plan);
    });
  }, [isOpen, drive.id, session, chunkSectors]);

  const pathValidation = useMemo(() => {
    const startNum = Number(startLbaInput) || 0;
    const endNum = Number(endLbaInput) || 0;
    const estBytes = Math.max(1, endNum >= startNum ? endNum - startNum + 1 : 1) * sectorSize;
    const outCheck = validateCloneOutputPath(drive, outputPath, additionalProtectedDrives, [], {
      estimatedBytes: estBytes
    });
    if (!outCheck.valid) return outCheck;
    if (mapPath.trim()) {
      const mapCheck = validateCloneOutputPath(drive, mapPath, additionalProtectedDrives, []);
      if (!mapCheck.valid) return mapCheck;
    }
    if (overwriteGuardBlocked) {
      return {
        valid: false,
        reason:
          overwriteGuardReason ||
          'Workbench 동일 드라이브 덮어쓰기 보호 장치에 의해 복제 작업이 차단되었습니다.'
      };
    }
    return { valid: true };
  }, [
    drive,
    outputPath,
    mapPath,
    startLbaInput,
    endLbaInput,
    sectorSize,
    additionalProtectedDrives,
    overwriteGuardBlocked,
    overwriteGuardReason
  ]);

  const stats = useMemo(
    () => (session ? summarizeCloneStats(session) : null),
    [session]
  );

  const multiPassMetrics = useMemo(() => {
    const total = backendStatus?.totalSectors || stats?.totalSectors || Math.max(1, (Number(endLbaInput) || 0) - (Number(startLbaInput) || 0) + 1);
    const nonTried = backendStatus?.nonTriedSectors ?? stats?.nonTriedSectors ?? total;
    const nonTrimmed = backendStatus?.nonTrimmedSectors ?? stats?.nonTrimmedSectors ?? 0;
    const nonScraped = backendStatus?.nonScrapedSectors ?? stats?.nonScrapedSectors ?? 0;

    // Pass 1 completion = fraction of range no longer in `non_tried`
    const pass1Done = Math.max(0, total - nonTried);
    const pass1Pct = total > 0 ? Math.min(100, Number(((pass1Done / total) * 100).toFixed(1))) : 0;

    // Pass 2 completion = once pass 1 finishes or trimming starts, fraction resolved out of trimmed pool
    const pass2Attempted = backendStatus?.pass2AttemptedSectors ?? 0;
    const pass2Pool = pass2Attempted + nonTrimmed;
    const pass2Pct =
      nonTried === 0 && nonTrimmed === 0 && total > 0 && session
        ? 100
        : pass2Pool > 0
        ? Math.min(100, Number(((pass2Attempted / pass2Pool) * 100).toFixed(1)))
        : 0;

    // Pass 3 completion = fraction of scraping sectors attempted/resolved
    const pass3Attempted = backendStatus?.pass3AttemptedSectors ?? 0;
    const pass3Pool = pass3Attempted + nonScraped;
    const pass3Pct =
      nonTried === 0 && nonTrimmed === 0 && nonScraped === 0 && total > 0 && session
        ? 100
        : pass3Pool > 0
        ? Math.min(100, Number(((pass3Attempted / pass3Pool) * 100).toFixed(1)))
        : 0;

    const totalRetries = backendStatus?.totalRetryAttempts ?? session?.retriedSectors ?? 0;
    const rescuedOnRetry = backendStatus?.rescuedOnRetrySectors ?? 0;
    const retryEvents: DdrescueRetryEvent[] = backendStatus?.recentEvents ? [...backendStatus.recentEvents].reverse() : [];

    return {
      pass1Pct,
      pass1Rescued: backendStatus?.pass1RescuedSectors ?? stats?.finishedSectors ?? 0,
      pass2Pct,
      pass2Rescued: backendStatus?.pass2RescuedSectors ?? 0,
      pass2Queued: nonTrimmed,
      pass3Pct,
      pass3Queued: nonScraped,
      totalRetries,
      rescuedOnRetry,
      retryEvents
    };
  }, [backendStatus, stats, session, startLbaInput, endLbaInput]);

  if (!isOpen) return null;

  const parsedStart = Math.max(0, Math.min(maxLba, Math.floor(Number(startLbaInput) || 0)));
  const parsedEnd = Math.max(parsedStart, Math.min(maxLba, Math.floor(Number(endLbaInput) || parsedStart)));
  const rangeSectorCount = parsedEnd - parsedStart + 1;
  const estimatedSizeMb = ((rangeSectorCount * sectorSize) / (1024 * 1024)).toFixed(2);

  const applyLoadedMapJson = async (jsonContent: string) => {
    const loaded = parseCloneMapJson(jsonContent);
    if (!loaded) {
      setErrorMessage('유효한 ddrescue 복제 맵 JSON 형식이 아닙니다.');
      return;
    }
    const plan = await runRecoveryDdrescuePlan(loaded.intervals, loaded.chunkSectors || chunkSectors);
    setStartLbaInput(String(loaded.rangeStartLba));
    setEndLbaInput(String(loaded.rangeEndLba));
    setOutputPath(loaded.outputPath);
    setMapPath(loaded.mapPath);
    setChunkSectors(loaded.chunkSectors);
    setBackendStatus(null);
    clonedBytesRef.current = null;
    setHasDownloadableImage(false);
    setPendingCheckpoint(null);
    setRecoveryPlan(plan);
    const nextSession: LbaCloneSessionState = {
      ...loaded,
      phase: plan.completed ? 'completed' : 'paused',
      intervals: plan.intervals.length > 0 ? plan.intervals : loaded.intervals
    };
    setSession(nextSession);
    if (!plan.completed) {
      const cp = buildCloneCheckpointFromSession(nextSession, {
        maxRetries,
        autoZeroFillBad,
        elapsedMs: Math.max(0, (loaded.updatedAt || 0) - (loaded.startedAt || 0)),
        sourceRuntime: browserImageActive ? 'browser' : 'tauri'
      });
      saveCloneCheckpoint(cp);
    }
    setStatusMessage(
      `복제 맵 로드 완료 — 구간 ${loaded.intervals.length}개 → ${plan.coalescedIntervalCount}개 병합 복원 (${plan.suggestedPhase})`
    );
  };

  const handleLoadMap = async () => {
    setErrorMessage(null);
    if (!tauriActive) {
      mapFileInputRef.current?.click();
      return;
    }
    const res = await invokeTauriLoadCloneMap(mapPath);
    if (!res.ok || !res.jsonContent) {
      setErrorMessage(res.error || '맵 파일을 불러올 수 없습니다.');
      return;
    }
    await applyLoadedMapJson(res.jsonContent);
  };

  const handleSaveMap = async () => {
    if (!session) return;
    const targetMapPath = session.mapPath || mapPath;
    if (onBeforeRecoveryAction && !onBeforeRecoveryAction('도메인 맵(.map.json) 저장', targetMapPath)) {
      setErrorMessage(pathValidation.reason || '동일 드라이브 덮어쓰기 보호 장치에 의해 맵 저장이 차단되었습니다.');
      return;
    }
    if (!pathValidation.valid) {
      setErrorMessage(pathValidation.reason || '동일 드라이브 덮어쓰기 보호 장치에 의해 맵 저장이 차단되었습니다.');
      return;
    }
    const json = serializeCloneMapJson(session);
    if (!tauriActive) {
      const baseName = targetMapPath.split(/[\\/]/).pop() || 'ddrescue_clone.map.json';
      triggerBlobDownload(new Blob([json], { type: 'application/json' }), baseName);
      setStatusMessage(`복제 도메인 맵(.map.json) 다운로드 완료: ${baseName}`);
      return;
    }
    const res = await invokeTauriSaveCloneMap(targetMapPath, json);
    if (res.ok) {
      setStatusMessage(`복제 상태 맵 저장됨: ${targetMapPath}`);
    } else if (res.error) {
      setErrorMessage(res.error);
    }
  };

  const handleDownloadClonedImage = () => {
    const buf = clonedBytesRef.current;
    if (!buf || buf.length === 0) return;
    if (onBeforeRecoveryAction && !onBeforeRecoveryAction('복제 이미지(.img) 다운로드', outputPath)) {
      return;
    }
    const fileName =
      outputPath.split(/[\\/]/).pop()?.trim() ||
      `${drive.model.replace(/[^a-zA-Z0-9._-]/g, '_')}_LBA${parsedStart}-${parsedEnd}.img`;
    const copy = new Uint8Array(buf.length);
    copy.set(buf);
    triggerBlobDownload(new Blob([copy.buffer], { type: 'application/octet-stream' }), fileName);
    setStatusMessage(`복제 이미지 파일 다운로드 시작: ${fileName} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
  };

  const handleDiscardCheckpoint = async () => {
    setPendingCheckpoint(null);
    await clearAllCloneCheckpointData(drive.id);
    setStatusMessage('저장된 클로닝 이어하기 체크포인트를 삭제했습니다.');
  };

  const handleResumeCheckpoint = async (cp: CloneCheckpointRecord, autoStart: boolean) => {
    if (isRunning || isRestoringCheckpoint) return;
    setIsRestoringCheckpoint(true);
    setErrorMessage(null);
    try {
      const restoredSession = restoreSessionFromCloneCheckpoint(cp);
      const effectiveChunk = cp.chunkSectors || chunkSectors;
      const effectiveRetries = cp.maxRetries || maxRetries;
      const effectiveZeroFill = readOnlyLocked ? false : cp.autoZeroFillBad;

      setStartLbaInput(String(cp.rangeStartLba));
      setEndLbaInput(String(cp.rangeEndLba));
      setOutputPath(cp.outputPath);
      setMapPath(cp.mapPath);
      setChunkSectors(effectiveChunk);
      setMaxRetries(effectiveRetries);
      setAutoZeroFillBad(effectiveZeroFill);

      const totalCloneSectors = Math.max(1, restoredSession.rangeEndLba - restoredSession.rangeStartLba + 1);
      const totalBytes = totalCloneSectors * (cp.sectorSize || sectorSize);
      let restoredOpfsBuf: Uint8Array | null = null;
      if (browserImageActive && cp.hasOpfsPartialBytes) {
        restoredOpfsBuf = await loadClonePartialBytesFromOpfs(drive.id, totalBytes);
        if (!isMountedRef.current || !isOpenRef.current) return;
        clonedBytesRef.current = restoredOpfsBuf;
        setHasDownloadableImage(Boolean(restoredOpfsBuf && cp.copiedSectors > 0));
      } else {
        clonedBytesRef.current = null;
        setHasDownloadableImage(false);
      }

      const plan = await runRecoveryDdrescuePlan(restoredSession.intervals, effectiveChunk);
      if (!isMountedRef.current || !isOpenRef.current) return;
      const normalizedSession: LbaCloneSessionState = {
        ...restoredSession,
        phase: plan.completed ? 'completed' : 'paused',
        intervals: plan.intervals.length > 0 ? plan.intervals : restoredSession.intervals
      };
      setRecoveryPlan(plan);
      setSession(normalizedSession);
      setBackendStatus(null);
      setPendingCheckpoint(null);

      if (autoStart && !plan.completed) {
        await handleStartBackendDdrescue(true, {
          overrideSession: normalizedSession,
          overrideChunkSectors: effectiveChunk,
          overrideMaxRetries: effectiveRetries,
          overrideZeroFillBad: effectiveZeroFill,
          preloadedBuffer: restoredOpfsBuf
        });
      } else {
        setStatusMessage(
          restoredOpfsBuf
            ? `체크포인트 복원 완료 (OPFS 부분 이미지 + ${cp.copiedSectors.toLocaleString()} 완료 섹터). "맵 이어받기 재개"를 누르면 중단 지점부터 이어갑니다.`
            : `체크포인트 복원 완료 (${cp.copiedSectors.toLocaleString()} 완료 섹터, 구간 ${normalizedSession.intervals.length}개). "맵 이어받기 재개"를 누르면 중단 지점부터 이어갑니다.`
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsRestoringCheckpoint(false);
      }
    }
  };

  const handleStartBackendDdrescue = async (
    resumeExisting = false,
    resumeOverrides?: {
      overrideSession?: LbaCloneSessionState;
      overrideChunkSectors?: number;
      overrideMaxRetries?: number;
      overrideZeroFillBad?: boolean;
      preloadedBuffer?: Uint8Array | null;
    }
  ) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingCheckpoint(null);

    const activeSession = resumeOverrides?.overrideSession ?? (resumeExisting ? session : null);
    const effOutputPath = activeSession?.outputPath || outputPath;
    const effMapPath = activeSession?.mapPath || mapPath;
    const effChunkSectors = resumeOverrides?.overrideChunkSectors ?? chunkSectors;
    const effMaxRetries = resumeOverrides?.overrideMaxRetries ?? maxRetries;
    const effZeroFillBad = readOnlyLocked
      ? false
      : (resumeOverrides?.overrideZeroFillBad ?? autoZeroFillBad);

    const actionLabel = resumeExisting ? 'ddrescue 복제 이어받기 재개' : '다중 패스 이미지 복제 시작';
    const localSafe = isOverwriteSafe(drive.id, effOutputPath, {
      drives: [drive, ...additionalProtectedDrives]
    });
    const outCheck = validateCloneOutputPath(drive, effOutputPath, additionalProtectedDrives);
    const mapCheck = effMapPath.trim()
      ? validateCloneOutputPath(drive, effMapPath, additionalProtectedDrives)
      : { valid: true };
    if (
      (onBeforeRecoveryAction && !onBeforeRecoveryAction(actionLabel, effOutputPath)) ||
      !localSafe ||
      !outCheck.valid ||
      !mapCheck.valid ||
      overwriteGuardBlocked
    ) {
      setErrorMessage(
        outCheck.reason ||
          mapCheck.reason ||
          overwriteGuardReason ||
          pathValidation.reason ||
          '동일 드라이브 덮어쓰기 보호 장치에 의해 복제가 차단되었습니다.'
      );
      return;
    }

    if (!mediaActive) {
      setErrorMessage(
        'Tauri 데스크톱 네이티브 IPC 환경 또는 마운트된 브라우저 디스크 이미지(.img/OPFS)에서만 섹터 이미지 복제를 실행할 수 있습니다.'
      );
      return;
    }

    const baseSession =
      resumeExisting && activeSession
        ? activeSession
        : createInitialCloneSession(drive, parsedStart, parsedEnd, effOutputPath, effMapPath, effChunkSectors);

    if (!resumeExisting) {
      clearCloneCheckpoint(drive.id);
      if (browserImageActive) {
        void deleteClonePartialBytesFromOpfs(drive.id);
      }
    }

    if (browserImageActive) {
      const totalCloneSectors = Math.max(1, baseSession.rangeEndLba - baseSession.rangeStartLba + 1);
      const totalBytes = totalCloneSectors * sectorSize;
      if (totalBytes > 256 * 1024 * 1024) {
        setErrorMessage('브라우저 메모리 복제 최대 범위(256 MB)를 초과했습니다. 시작/종료 LBA 범위를 256 MB 이하로 분할 지정하세요.');
        return;
      }

      const activeBufCandidate = resumeOverrides?.preloadedBuffer ?? clonedBytesRef.current;
      const reusedExistingBuffer = Boolean(
        resumeExisting && activeBufCandidate && activeBufCandidate.length === totalBytes
      );
      const imageBuf = reusedExistingBuffer && activeBufCandidate
        ? activeBufCandidate
        : new Uint8Array(totalBytes);
      clonedBytesRef.current = imageBuf;
      cloneStopRequestedRef.current = false;
      setHasDownloadableImage(false);
      setIsRunning(true);

      const priorElapsedMs =
        resumeExisting && baseSession.updatedAt > baseSession.startedAt
          ? baseSession.updatedAt - baseSession.startedAt
          : 0;
      const startedAt = Date.now() - priorElapsedMs;
      clonerTrackerRef.current.reset();
      const workingIntervals = [...baseSession.intervals];
      const existingFinished = workingIntervals.filter(iv => iv.status === 'finished');
      const nextIntervals = [...workingIntervals.filter(iv => iv.status === 'finished' || iv.status === 'bad_sector')];

      let finishedSectors = existingFinished.reduce((acc, iv) => acc + iv.sectorCount, 0);
      let badSectors = workingIntervals
        .filter(iv => iv.status === 'bad_sector')
        .reduce((acc, iv) => acc + iv.sectorCount, 0);

      if (resumeExisting && priorElapsedMs > 0) {
        clonerTrackerRef.current.seedCheckpoint({
          activeElapsedSec: priorElapsedMs / 1000,
          completedUnits: finishedSectors + badSectors,
          totalUnits: totalCloneSectors,
          scannedBytes: finishedSectors * sectorSize,
          totalTargetBytes: totalBytes
        });
      }

      const pendingWork: Array<{ startLba: number; sectorCount: number }> = workingIntervals
        .filter(iv => iv.status !== 'finished' && iv.status !== 'bad_sector')
        .map(iv => ({ startLba: iv.startLba, sectorCount: iv.sectorCount }));

      if (!resumeExisting && pendingWork.length === 0) {
        pendingWork.push({ startLba: baseSession.rangeStartLba, sectorCount: totalCloneSectors });
      }

      let cursorStopLba = baseSession.rangeStartLba;
      let activeSegIdx = 0;
      let activeSegCursor = pendingWork[0]?.startLba ?? baseSession.rangeStartLba;
      let activeSegRem = pendingWork[0]?.sectorCount ?? 0;
      let cloneError: unknown = null;

      try {
        // Hydrate pre-existing finished intervals from the mounted image when resuming without OPFS/in-memory bytes
        if (resumeExisting && !reusedExistingBuffer && existingFinished.length > 0) {
          for (const iv of existingFinished) {
            let cursor = iv.startLba;
            let rem = iv.sectorCount;
            while (rem > 0) {
              if (!isMountedRef.current || !isOpenRef.current || cloneStopRequestedRef.current) {
                break;
              }
              const take = Math.min(Math.max(128, effChunkSectors), rem);
              const chunkBytes = await readMountedBrowserImageRange(drive.id, cursor * sectorSize, take * sectorSize);
              const destOffset = (cursor - baseSession.rangeStartLba) * sectorSize;
              if (chunkBytes.length > 0 && destOffset >= 0 && destOffset + chunkBytes.length <= imageBuf.length) {
                imageBuf.set(chunkBytes, destOffset);
              }
              cursor += take;
              rem -= take;
            }
            if (cloneStopRequestedRef.current || !isMountedRef.current || !isOpenRef.current) {
              break;
            }
          }
        }

        for (let segIdx = 0; segIdx < pendingWork.length; segIdx++) {
          const seg = pendingWork[segIdx];
          let cursor = seg.startLba;
          let rem = seg.sectorCount;
          activeSegIdx = segIdx;
          activeSegCursor = cursor;
          activeSegRem = rem;
          cursorStopLba = cursor;
          while (rem > 0) {
            if (!isMountedRef.current || !isOpenRef.current || cloneStopRequestedRef.current) {
              break;
            }
            const take = Math.min(effChunkSectors, rem);
            const byteOffset = cursor * sectorSize;
            const byteLen = take * sectorSize;
            const readT0 = performance.now();
            const chunkBytes = await readMountedBrowserImageRange(drive.id, byteOffset, byteLen);
            const readMs = Math.max(0.05, performance.now() - readT0);
            clonerTrackerRef.current.recordIoSample(
              chunkBytes.length > 0 ? chunkBytes.length : byteLen,
              readMs
            );
            const destOffset = (cursor - baseSession.rangeStartLba) * sectorSize;
            if (chunkBytes.length > 0 && destOffset >= 0 && destOffset + chunkBytes.length <= imageBuf.length) {
              imageBuf.set(chunkBytes, destOffset);
              finishedSectors += take;
              nextIntervals.push({
                startLba: cursor,
                sectorCount: take,
                status: 'finished',
                attempts: 1
              });
            } else {
              badSectors += take;
              nextIntervals.push({
                startLba: cursor,
                sectorCount: take,
                status: 'bad_sector',
                attempts: effMaxRetries
              });
            }
            cursor += take;
            rem -= take;
            activeSegCursor = cursor;
            activeSegRem = rem;
            cursorStopLba = cursor;

            const elapsedMs = Math.max(1, Date.now() - startedAt);
            const bytesWritten = finishedSectors * sectorSize;
            const doneUnits = finishedSectors + badSectors;
            const trackerSnap = clonerTrackerRef.current.updateProgress({
              percent: (doneUnits / Math.max(1, totalCloneSectors)) * 100,
              completedUnits: doneUnits,
              totalUnits: totalCloneSectors,
              scannedBytes: bytesWritten,
              totalTargetBytes: totalBytes,
              stageKey: 'ddrescue_copying',
              byteLinearStage: true
            });
            const throughputMbSec =
              trackerSnap.speedMbSec > 0
                ? trackerSnap.speedMbSec
                : bytesWritten / 1_000_000 / (elapsedMs / 1000);
            const remainingCurrentSeg =
              rem > 0 ? [{ startLba: cursor, sectorCount: rem, status: 'non_tried' as const, attempts: 0 }] : [];
            const remainingOtherSegs = pendingWork.slice(segIdx + 1).map(p => ({
              startLba: p.startLba,
              sectorCount: p.sectorCount,
              status: 'non_tried' as const,
              attempts: 0
            }));
            const snapshotIntervals = coalesceCloneIntervals([
              ...nextIntervals,
              ...remainingCurrentSeg,
              ...remainingOtherSegs
            ]);

            const snap: DdrescueBackendStatus = {
              isRunning: true,
              phase: 'copying',
              driveIndex: 0,
              driveModel: drive.model,
              driveSerial: drive.serialNumber,
              sectorSize,
              rangeStartLba: baseSession.rangeStartLba,
              rangeEndLba: baseSession.rangeEndLba,
              totalSectors: totalCloneSectors,
              outputPath: baseSession.outputPath,
              mapPath: baseSession.mapPath,
              chunkSectors: effChunkSectors,
              maxRetries: effMaxRetries,
              zeroFillBad: effZeroFillBad,
              currentLba: cursor,
              finishedSectors,
              nonTriedSectors: Math.max(0, totalCloneSectors - finishedSectors - badSectors),
              nonTrimmedSectors: 0,
              nonScrapedSectors: 0,
              badSectors,
              pass1AttemptedSectors: finishedSectors + badSectors,
              pass1RescuedSectors: finishedSectors,
              pass2RescuedSectors: 0,
              pass2AttemptedSectors: 0,
              pass3AttemptedSectors: 0,
              pass3RescuedSectors: 0,
              rescuedOnRetrySectors: 0,
              totalRetryAttempts: 0,
              bytesWritten,
              elapsedMs,
              throughputMbSec,
              etaSeconds: trackerSnap.etaSeconds,
              intervals: snapshotIntervals,
              recentEvents: []
            };
            syncSnapshotToSession(snap);
            persistCheckpointFromSnap(snap, { opfsBuffer: imageBuf });
            await new Promise(r => setTimeout(r, 4));
          }
          if (cloneStopRequestedRef.current || !isMountedRef.current || !isOpenRef.current) {
            // Preserve untouched intervals for paused/interrupted segments so resume skips finished and retries pending
            const untouchedCurrent =
              rem > 0 ? [{ startLba: cursor, sectorCount: rem, status: 'non_tried' as const, attempts: 0 }] : [];
            const untouchedOther = pendingWork.slice(segIdx + 1).map(p => ({
              startLba: p.startLba,
              sectorCount: p.sectorCount,
              status: 'non_tried' as const,
              attempts: 0
            }));
            nextIntervals.push(...untouchedCurrent, ...untouchedOther);
            break;
          }
        }
      } catch (err: unknown) {
        cloneError = err;
        const untouchedCurrent =
          activeSegRem > 0
            ? [{ startLba: activeSegCursor, sectorCount: activeSegRem, status: 'non_tried' as const, attempts: 0 }]
            : [];
        const untouchedOther = pendingWork.slice(activeSegIdx + 1).map(p => ({
          startLba: p.startLba,
          sectorCount: p.sectorCount,
          status: 'non_tried' as const,
          attempts: 0
        }));
        nextIntervals.push(...untouchedCurrent, ...untouchedOther);
      } finally {
        const wasInterrupted =
          Boolean(cloneError) || cloneStopRequestedRef.current || !isMountedRef.current || !isOpenRef.current;
        const finalElapsedMs = Math.max(1, Date.now() - startedAt);
        const finalBytesWritten = finishedSectors * sectorSize;
        const coalescedFinal = coalesceCloneIntervals(nextIntervals);
        const hasPendingAfter = coalescedFinal.some(
          iv => iv.status === 'non_tried' || iv.status === 'non_trimmed' || iv.status === 'non_scraped'
        );
        const finalPhase: DdrescueBackendStatus['phase'] =
          wasInterrupted && hasPendingAfter ? 'paused' : cloneError ? 'error' : 'completed';

        const finalSnap: DdrescueBackendStatus = {
          isRunning: false,
          phase: finalPhase,
          driveIndex: 0,
          driveModel: drive.model,
          driveSerial: drive.serialNumber,
          sectorSize,
          rangeStartLba: baseSession.rangeStartLba,
          rangeEndLba: baseSession.rangeEndLba,
          totalSectors: totalCloneSectors,
          outputPath: baseSession.outputPath,
          mapPath: baseSession.mapPath,
          chunkSectors: effChunkSectors,
          maxRetries: effMaxRetries,
          zeroFillBad: effZeroFillBad,
          currentLba: wasInterrupted ? cursorStopLba : baseSession.rangeEndLba,
          finishedSectors,
          nonTriedSectors: Math.max(0, totalCloneSectors - finishedSectors - badSectors),
          nonTrimmedSectors: 0,
          nonScrapedSectors: 0,
          badSectors,
          pass1AttemptedSectors: finishedSectors + badSectors,
          pass1RescuedSectors: finishedSectors,
          pass2RescuedSectors: 0,
          pass2AttemptedSectors: 0,
          pass3AttemptedSectors: 0,
          pass3RescuedSectors: 0,
          rescuedOnRetrySectors: 0,
          totalRetryAttempts: 0,
          bytesWritten: finalBytesWritten,
          elapsedMs: finalElapsedMs,
          throughputMbSec:
            clonerTrackerRef.current.getSnapshot().speedMbSec ||
            finalBytesWritten / 1_000_000 / (finalElapsedMs / 1000),
          etaSeconds: finalPhase === 'completed' ? 0 : clonerTrackerRef.current.getSnapshot().etaSeconds,
          intervals: coalescedFinal,
          recentEvents: []
        };

        persistCheckpointFromSnap(finalSnap, {
          force: true,
          saveOpfsBytes: finalPhase === 'paused' || finalPhase === 'error',
          opfsBuffer: imageBuf
        });

        if (isMountedRef.current && isOpenRef.current) {
          syncSnapshotToSession(finalSnap);
          setIsRunning(false);
          setHasDownloadableImage(finalBytesWritten > 0);
          if (cloneError) {
            const msg = cloneError instanceof Error ? cloneError.message : String(cloneError);
            setErrorMessage(
              `브라우저 LBA 이미지 복제 중 오류가 발생했습니다: ${msg}${
                hasPendingAfter ? ' (체크포인트가 자동 저장되어 이어서 재개할 수 있습니다.)' : ''
              }`
            );
          } else {
            setStatusMessage(
              finalPhase === 'paused'
                ? '브라우저 LBA 이미지 복제가 일시 정지되었으며 이어하기 체크포인트가 자동 저장되었습니다.'
                : `브라우저 LBA 이미지 복제 완료 — ${finishedSectors.toLocaleString()} 섹터(${(finalBytesWritten / (1024 * 1024)).toFixed(2)} MB) 추출 완료. 하단 "복제 이미지(.img) 다운로드"로 저장하세요.`
            );
          }
        }
      }
      return;
    }

    try {
      const res = await invokeTauriStartDdrescueBackup({
        drive,
        rangeStartLba: baseSession.rangeStartLba,
        rangeEndLba: baseSession.rangeEndLba,
        outputPath: baseSession.outputPath,
        mapPath: baseSession.mapPath,
        chunkSectors: effChunkSectors,
        maxRetries: effMaxRetries,
        zeroFillBad: effZeroFillBad,
        resumeIntervals: resumeExisting && activeSession ? activeSession.intervals : undefined
      });

      if (!res.ok || !res.status) {
        setErrorMessage(res.error || 'ddrescue 백엔드 엔진 시작에 실패했습니다.');
        return;
      }

      clonerTrackerRef.current.reset();
      if (resumeExisting && activeSession) {
        const priorSec = Math.max(0, (activeSession.updatedAt - activeSession.startedAt) / 1000);
        clonerTrackerRef.current.seedCheckpoint({
          activeElapsedSec: priorSec,
          completedUnits: activeSession.copiedSectors + activeSession.badSectors,
          totalUnits: Math.max(1, activeSession.rangeEndLba - activeSession.rangeStartLba + 1),
          scannedBytes: activeSession.bytesWritten,
          totalTargetBytes:
            Math.max(1, activeSession.rangeEndLba - activeSession.rangeStartLba + 1) *
            (activeSession.sectorSize || sectorSize)
        });
      }
      prevPollBytesRef.current = res.status.bytesWritten;
      prevPollTsRef.current = performance.now();
      latestTauriSnapRef.current = res.status;
      syncSnapshotToSession(res.status);
      persistCheckpointFromSnap(res.status, { force: true });
      setIsRunning(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`ddrescue 백엔드 엔진 호출 중 오류가 발생했습니다: ${msg}`);
    }
  };

  const handlePauseBackendDdrescue = async () => {
    if (browserImageActive) {
      cloneStopRequestedRef.current = true;
      return;
    }
    try {
      const res = await invokeTauriPauseDdrescueBackup();
      if (res.ok && res.status) {
        latestTauriSnapRef.current = res.status;
        syncSnapshotToSession(res.status);
        persistCheckpointFromSnap(res.status, { force: true });
      } else if (!res.ok) {
        setErrorMessage('ddrescue 일시 정지 요청에 실패했습니다.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`ddrescue 일시 정지 요청 실패: ${msg}`);
    }
  };

  const handleZeroFillBadSectors = async () => {
    if (!session || !mediaActive || isRunning || isZeroFilling || readOnlyLocked) return;
    const badIntervals = session.intervals.filter(iv => iv.status === 'bad_sector');
    if (badIntervals.length === 0) return;

    if (browserImageActive && clonedBytesRef.current) {
      let zeroed = 0;
      for (const iv of badIntervals) {
        const startByte = (iv.startLba - session.rangeStartLba) * session.sectorSize;
        const len = iv.sectorCount * session.sectorSize;
        if (startByte >= 0 && startByte + len <= clonedBytesRef.current.length) {
          clonedBytesRef.current.fill(0, startByte, startByte + len);
          zeroed += iv.sectorCount;
        }
      }
      if (zeroed > 0) {
        const updatedSession: LbaCloneSessionState = { ...session, updatedAt: Date.now() };
        setSession(updatedSession);
        try {
          const opfsSaved = await saveClonePartialBytesToOpfs(updatedSession.driveId, clonedBytesRef.current);
          const cp = buildCloneCheckpointFromSession(updatedSession, {
            maxRetries,
            autoZeroFillBad,
            elapsedMs: Math.max(0, updatedSession.updatedAt - updatedSession.startedAt),
            sourceRuntime: 'browser',
            hasOpfsPartialBytes: opfsSaved
          });
          saveCloneCheckpoint(cp);
          setStatusMessage(
            `복제 버퍼 내 BAD 섹터 ${zeroed.toLocaleString()}개 영역에 0x00 패딩을 적용했습니다.${
              opfsSaved ? ' (OPFS 체크포인트 갱신 완료)' : ''
            }`
          );
        } catch {
          setStatusMessage(`복제 버퍼 내 BAD 섹터 ${zeroed.toLocaleString()}개 영역에 0x00 패딩을 적용했습니다.`);
        }
      } else {
        setStatusMessage(`복제 버퍼 내 BAD 섹터 ${zeroed.toLocaleString()}개 영역에 0x00 패딩을 적용했습니다.`);
      }
      return;
    }

    setIsZeroFilling(true);
    setErrorMessage(null);
    let filledCount = 0;
    let failedCount = 0;
    try {
      for (const iv of badIntervals) {
        let rem = iv.sectorCount;
        let cursor = iv.startLba;
        while (rem > 0) {
          if (!isMountedRef.current || !isOpenRef.current) return;
          const chunk = Math.min(2048, rem);
          const destOffset = (cursor - session.rangeStartLba) * session.sectorSize;
          const res = await invokeTauriCopyLbaChunk(
            drive,
            cursor,
            chunk,
            session.outputPath,
            destOffset,
            true
          );
          if (!isMountedRef.current || !isOpenRef.current) return;
          if (res.success) {
            filledCount += chunk;
          } else {
            failedCount += chunk;
          }
          cursor += chunk;
          rem -= chunk;
        }
      }
      if (!isMountedRef.current || !isOpenRef.current) return;
      if (failedCount > 0) {
        setErrorMessage(`일부 불량 구간(${failedCount.toLocaleString()} 섹터)에 0x00 패딩을 기록하지 못했습니다.`);
      }
      if (filledCount > 0) {
        setStatusMessage(`복구 불가 BAD 섹터 ${filledCount.toLocaleString()}개 영역에 0x00 패딩을 기록했습니다.`);
      }
    } finally {
      if (isMountedRef.current) {
        setIsZeroFilling(false);
      }
    }
  };

  const currentPhase = backendStatus?.phase || session?.phase || 'idle';
  const renderPhaseBadge = (phase: string) => {
    switch (phase) {
      case 'copying':
        return 'Pass 1 · 고속 순방향 복사 (Copying)';
      case 'trimming':
        return 'Pass 2 · 결함 경계 분할 (Trimming)';
      case 'retrying':
        return 'Pass 3 · 단일 섹터 정밀 스크래핑 & 재시도 (Retrying)';
      case 'completed':
        return '완료 (Completed)';
      case 'paused':
        return '일시 정지 (Paused)';
      case 'error':
        return '오류 중단 (Error)';
      default:
        return '대기 중 (Ready)';
    }
  };

  const elapsedSec = backendStatus ? (backendStatus.elapsedMs / 1000).toFixed(1) : '0.0';
  const writtenMb = session ? (session.bytesWritten / (1024 * 1024)).toFixed(2) : '0.00';

  return (
    <div
      className={
        isInline
          ? 'w-full font-sans'
          : 'fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-xs overflow-y-auto'
      }
    >
      <div
        className={
          isInline
            ? 'relative w-full bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden flex flex-col font-sans'
            : 'relative w-full max-w-5xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md shadow-xl overflow-hidden my-auto max-h-[94vh] flex flex-col font-sans'
        }
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-blue-600 flex items-center justify-center text-white">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  ddrescue 다중 패스 LBA 이미지 백업 &amp; 섹터 구출
                </h2>
                <span className="text-[10px] font-mono font-semibold text-blue-600 dark:text-blue-400">
                  · Tauri Native Thread Engine
                </span>
              </div>
              {(() => {
                const friendly = formatFriendlyDiskLabel({ drive, en: false });
                return (
                  <p
                    title={friendly?.detail || drive.model}
                    className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate"
                  >
                    <span className="font-sans font-medium text-slate-700 dark:text-slate-200">
                      {friendly?.displayName || drive.model}
                    </span>{' '}
                    · S/N {drive.serialNumber} · Max LBA #{maxLba.toLocaleString()} ({sectorSize} B/sector)
                  </p>
                );
              })()}
            </div>
          </div>

          {!isInline && (
            <button
              type="button"
              onClick={() => {
                if (!isRunning) onClose();
              }}
              disabled={isRunning}
              className="p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded transition-colors cursor-pointer disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className={`p-4 sm:p-5 space-y-4 text-xs ${isInline ? '' : 'overflow-y-auto'}`}>
          {!mediaActive && (
            <ModalNoticeBanner
              tone="warning"
              title="Tauri 데스크톱 IPC 또는 브라우저 이미지 마운트 필요"
              description="물리 디스크 직접 복제는 Tauri 데스크톱 앱에서 실행되며, 웹에서는 OPFS/로컬 디스크 이미지(.img/.dd)를 장착하면 브라우저 ddrescue 복제 및 이미지 다운로드를 즉시 실행할 수 있습니다."
            />
          )}

          {/* Auto-Detected Resume Checkpoint Banner */}
          {pendingCheckpoint && !isRunning && (
            <div className="p-3.5 rounded-lg border border-blue-500/40 bg-blue-50/80 dark:bg-blue-950/30 text-slate-900 dark:text-slate-100 space-y-2.5">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="flex items-start gap-2.5 min-w-0">
                  <RotateCcw className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-xs font-bold text-blue-900 dark:text-blue-200">
                      이전 미완료 클로닝 체크포인트 감지됨
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      범위 LBA #{pendingCheckpoint.rangeStartLba.toLocaleString()}~#{pendingCheckpoint.rangeEndLba.toLocaleString()} · 복구 완료{' '}
                      <strong>{pendingCheckpoint.copiedSectors.toLocaleString()}</strong> /{' '}
                      {(pendingCheckpoint.rangeEndLba - pendingCheckpoint.rangeStartLba + 1).toLocaleString()} 섹터 (
                      {(
                        ((pendingCheckpoint.copiedSectors + pendingCheckpoint.badSectors) /
                          Math.max(1, pendingCheckpoint.rangeEndLba - pendingCheckpoint.rangeStartLba + 1)) *
                        100
                      ).toFixed(1)}
                      %)
                      {pendingCheckpoint.badSectors > 0 ? ` · BAD ${pendingCheckpoint.badSectors.toLocaleString()}` : ''}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      저장 시각: {new Date(pendingCheckpoint.savedAt).toLocaleString('ko-KR')} · 대상:{' '}
                      {pendingCheckpoint.sourceRuntime === 'browser'
                        ? pendingCheckpoint.hasOpfsPartialBytes
                          ? 'OPFS 부분 복제 버퍼 보존됨'
                          : '메타 맵(마운트 이미지에서 완료 구간 재수화)'
                        : pendingCheckpoint.outputPath}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  <button
                    type="button"
                    disabled={isRestoringCheckpoint || !mediaActive}
                    onClick={() => void handleResumeCheckpoint(pendingCheckpoint, true)}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    체크포인트에서 이어서 복제
                  </button>
                  <button
                    type="button"
                    disabled={isRestoringCheckpoint}
                    onClick={() => void handleResumeCheckpoint(pendingCheckpoint, false)}
                    className="px-2.5 py-1.5 rounded-lg border border-blue-400/50 bg-white dark:bg-slate-900 hover:bg-blue-50 dark:hover:bg-slate-800 text-blue-700 dark:text-blue-300 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
                  >
                    세션만 불러오기
                  </button>
                  <button
                    type="button"
                    disabled={isRestoringCheckpoint}
                    onClick={() => void handleDiscardCheckpoint()}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
                  >
                    체크포인트 삭제
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Quick Partition Presets */}
          {partitions.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                탐지된 파티션 범위 빠른 선택 (LBA 0~33 GPT/MBR)
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {partitions.map(part => (
                  <button
                    key={`${part.index}-${part.startLba}`}
                    type="button"
                    disabled={isRunning}
                    onClick={() => {
                      const s = part.startLba;
                      const e = part.endLba;
                      setStartLbaInput(String(s));
                      setEndLbaInput(String(e));
                      const d = resolveClonePathsForRange(s, e);
                      setOutputPath(d.outputPath);
                      setMapPath(d.mapPath);
                    }}
                    className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-blue-500 text-[11px] font-mono text-slate-700 dark:text-slate-300 cursor-pointer disabled:opacity-40"
                  >
                    #{part.index} {part.name} ({part.sizeGb}GB · LBA {part.startLba.toLocaleString()}~{part.endLba.toLocaleString()})
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Range, Chunk, Retry Policy & Output Paths */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                시작 LBA
              </label>
              <input
                type="number"
                min={0}
                max={maxLba}
                disabled={isRunning}
                value={startLbaInput}
                onChange={e => setStartLbaInput(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                종료 LBA (예상 {estimatedSizeMb} MB)
              </label>
              <input
                type="number"
                min={0}
                max={maxLba}
                disabled={isRunning}
                value={endLbaInput}
                onChange={e => setEndLbaInput(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                Pass 1 청크 크기
              </label>
              <select
                value={chunkSectors}
                disabled={isRunning}
                onChange={e => setChunkSectors(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
              >
                <option value={64}>64 Sectors (32 KB)</option>
                <option value={128}>128 Sectors (64 KB)</option>
                <option value={512}>512 Sectors (256 KB)</option>
                <option value={2048}>2048 Sectors (1 MB)</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                Pass 3 최대 재시도 (Max Retries)
              </label>
              <select
                value={maxRetries}
                disabled={isRunning}
                onChange={e => setMaxRetries(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
              >
                <option value={1}>1회 (빠른 격리)</option>
                <option value={2}>2회 재시도</option>
                <option value={3}>3회 재시도 (표준)</option>
                <option value={4}>4회 재시도</option>
                <option value={5}>5회 정밀 재시도</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                대상 이미지 출력 경로 (.img — 반드시 다른 물리 드라이브에 저장)
              </label>
              <input
                type="text"
                disabled={isRunning}
                value={outputPath}
                onChange={e => {
                  setOutputPath(e.target.value);
                  setMapPath(`${e.target.value.trim()}.map.json`);
                }}
                placeholder="D:\DiskSentinel_Recovery\disk_rescue.img"
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                이어받기 도메인 맵 (.map.json)
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  disabled={isRunning}
                  value={mapPath}
                  onChange={e => setMapPath(e.target.value)}
                  className="flex-1 min-w-0 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] text-slate-900 dark:text-slate-100"
                />
                <input
                  ref={mapFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={async e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const txt = await file.text();
                    await applyLoadedMapJson(txt);
                  }}
                />
                <button
                  type="button"
                  disabled={isRunning || !mediaActive}
                  onClick={() => void handleLoadMap()}
                  title="기존 .map.json 복제 세션 불러오기"
                  className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-40"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="md:col-span-4 flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isRunning || readOnlyLocked}
                  checked={readOnlyLocked ? false : autoZeroFillBad}
                  onChange={e => setAutoZeroFillBad(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 disabled:opacity-40"
                />
                <span>
                  최대 재시도 실패 섹터에 자동으로 0x00 패딩 기록 (파일시스템 이미지 오프셋 정렬 유지)
                  {readOnlyLocked && (
                    <span className="ml-1.5 text-amber-600 dark:text-amber-400 font-semibold">
                      · 읽기 전용 잠금 활성
                    </span>
                  )}
                </span>
              </label>
              <span className="text-[10px] font-mono text-slate-500">
                대상: {rangeSectorCount.toLocaleString()} Sectors
              </span>
            </div>
          </div>

          {!pathValidation.valid && (
            <div className="p-2.5 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{pathValidation.reason}</span>
              </div>
              {!isRunning && (
                <button
                  type="button"
                  onClick={() => {
                    const s = Math.max(0, Number(startLbaInput) || 0);
                    const e = Math.max(s, Number(endLbaInput) || s);
                    const defaults = getDefaultClonePaths(drive, s, e, additionalProtectedDrives);
                    setOutputPath(defaults.outputPath);
                    setMapPath(defaults.mapPath);
                  }}
                  className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  안전 경로 자동 지정
                </button>
              )}
            </div>
          )}

          {/* Multi-Pass Rescue Pipeline & Progress Visualization */}
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-3.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-blue-500" />
                <span className="font-bold text-slate-900 dark:text-white">
                  {renderPhaseBadge(currentPhase)}
                </span>
                {backendStatus && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                    LBA #{backendStatus.currentLba.toLocaleString()}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                <span className="text-slate-500 dark:text-slate-400">{writtenMb} MB</span>
                <span className="text-slate-500 dark:text-slate-400">{elapsedSec}s</span>
                {backendStatus && (backendStatus.isRunning || backendStatus.phase === 'paused') && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    {backendStatus.etaSeconds === 0
                      ? '남은 0초'
                      : typeof backendStatus.etaSeconds === 'number' && backendStatus.etaSeconds > 0
                      ? `~${formatScanDuration(backendStatus.etaSeconds)}`
                      : '계산 중'}
                  </span>
                )}
                <span className="text-blue-600 dark:text-blue-400 font-bold">
                  {backendStatus ? `${backendStatus.throughputMbSec.toFixed(1)} MB/s` : '0.0 MB/s'}
                </span>
                <span className="text-slate-900 dark:text-white font-bold">
                  {stats ? `${stats.rescuedPct}%` : '0.00%'}
                </span>
              </div>
            </div>

            {/* 3-Pass Dedicated Pipeline Progress Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {/* Pass 1 */}
              <div className={`p-3 rounded-lg border transition-colors ${
                currentPhase === 'copying'
                  ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
              }`}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
                    Pass 1 · 고속 복사 (Copying)
                  </span>
                  <span className="text-[11px] font-mono font-bold text-blue-600 dark:text-blue-400">
                    {multiPassMetrics.pass1Pct}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden mb-1.5">
                  <div
                    className="h-full bg-blue-500 transition-all duration-200"
                    style={{ width: `${multiPassMetrics.pass1Pct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>성공: {multiPassMetrics.pass1Rescued.toLocaleString()} sec</span>
                  <span>청크: {chunkSectors}</span>
                </div>
              </div>

              {/* Pass 2 */}
              <div className={`p-3 rounded-lg border transition-colors ${
                currentPhase === 'trimming'
                  ? 'border-amber-500 bg-amber-50/70 dark:bg-amber-950/30'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
              }`}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
                    Pass 2 · 경계 분할 (Trimming)
                  </span>
                  <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                    {multiPassMetrics.pass2Pct}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden mb-1.5">
                  <div
                    className="h-full bg-amber-500 transition-all duration-200"
                    style={{ width: `${multiPassMetrics.pass2Pct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>분할 구출: {multiPassMetrics.pass2Rescued.toLocaleString()} sec</span>
                  <span>대기: {multiPassMetrics.pass2Queued.toLocaleString()}</span>
                </div>
              </div>

              {/* Pass 3 */}
              <div className={`p-3 rounded-lg border transition-colors ${
                currentPhase === 'retrying'
                  ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/30'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
              }`}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
                    Pass 3 · 스크래핑 (Retrying)
                  </span>
                  <span className="text-[11px] font-mono font-bold text-orange-600 dark:text-orange-400">
                    {multiPassMetrics.pass3Pct}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden mb-1.5">
                  <div
                    className="h-full bg-orange-500 transition-all duration-200"
                    style={{ width: `${multiPassMetrics.pass3Pct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>재시도 구출: {multiPassMetrics.rescuedOnRetry.toLocaleString()}</span>
                  <span>총 재시도: {multiPassMetrics.totalRetries.toLocaleString()}회</span>
                </div>
              </div>
            </div>

            {/* Domain Interval Bar */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                <span>도메인 섹터 맵 (복구 완료 / 분할 대기 / 스크래핑 / 영구 불량)</span>
                <span className="font-mono">
                  {session ? `Intervals: ${session.intervals.length.toLocaleString()}` : 'Ready'}
                </span>
              </div>
              <div className="w-full h-4 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden flex border border-slate-300/60 dark:border-slate-700/60">
                {session && stats && stats.totalSectors > 0 ? (
                  session.intervals.slice(0, 240).map((iv, idx) => {
                    const pct = (iv.sectorCount / stats.totalSectors) * 100;
                    const bg =
                      iv.status === 'finished'
                        ? iv.attempts > 1
                          ? 'bg-teal-500'
                          : 'bg-emerald-500'
                        : iv.status === 'bad_sector'
                        ? 'bg-red-500'
                        : iv.status === 'non_scraped'
                        ? 'bg-orange-500'
                        : iv.status === 'non_trimmed'
                        ? 'bg-amber-400'
                        : 'bg-slate-400/30';
                    return (
                      <div
                        key={`${iv.startLba}-${idx}`}
                        className={`h-full ${bg}`}
                        style={{ width: `${Math.max(0.25, pct)}%` }}
                        title={`LBA #${iv.startLba.toLocaleString()} (${iv.sectorCount.toLocaleString()} sectors) · 상태: ${iv.status} · 시도/재시도: ${iv.attempts}회${iv.lastErrorCode ? ` · Win32 Error ${iv.lastErrorCode}` : ''}`}
                      />
                    );
                  })
                ) : (
                  <div className="h-full w-full bg-slate-300/40 dark:bg-slate-700/30" />
                )}
              </div>
              <div className="flex items-center gap-3 flex-wrap text-[10px] text-slate-500 dark:text-slate-400 pt-0.5">
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-emerald-500" />1차 복사 완료</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-teal-500" />재시도 구출</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-amber-400" />Trimming 대기</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-orange-500" />Scraping 대기</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-red-500" />영구 불량 (BAD)</span>
              </div>
              {recoveryPlan && (
                <div className="pt-1.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  <span>
                    {recoveryPlan.engineSource === 'native-cpp-dll'
                      ? 'DiskSentinelRecovery.dll'
                      : recoveryPlan.engineSource === 'rust-parity-fallback'
                      ? 'Recovery Rust Parity'
                      : 'TS Parity'}{' '}
                    · 병합 구간 {recoveryPlan.coalescedIntervalCount.toLocaleString()}개
                  </span>
                  <span>
                    권고 다음 패스: <strong className="text-blue-600 dark:text-blue-400 uppercase">{recoveryPlan.suggestedPhase}</strong>
                    {recoveryPlan.hasNextWork
                      ? ` (LBA #${recoveryPlan.nextWorkStartLba.toLocaleString()} · ${recoveryPlan.nextWorkSectorCount} sec)`
                      : ' (전 구간 처리 완료)'}
                  </span>
                </div>
              )}
            </div>

            {/* 6-Card Telemetry Strip with Retry Counts */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono tabular-nums">
              <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="text-[10px] text-slate-500 font-sans">복구 완료 (Finished)</div>
                <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
                  {stats ? stats.finishedSectors.toLocaleString() : 0}
                </div>
              </div>
              <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="text-[10px] text-slate-500 font-sans">미시도 (Non-Tried)</div>
                <div className="text-sm font-bold text-slate-700 dark:text-slate-300">
                  {stats ? stats.nonTriedSectors.toLocaleString() : rangeSectorCount.toLocaleString()}
                </div>
              </div>
              <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="text-[10px] text-slate-500 font-sans">경계/스크래핑 대기</div>
                <div className="text-sm font-bold text-amber-600 dark:text-amber-400">
                  {stats ? (stats.nonTrimmedSectors + stats.nonScrapedSectors).toLocaleString() : 0}
                </div>
              </div>
              <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="text-[10px] text-slate-500 font-sans">총 재시도 횟수</div>
                <div className="text-sm font-bold text-blue-600 dark:text-blue-400">
                  {multiPassMetrics.totalRetries.toLocaleString()}회
                </div>
              </div>
              <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="text-[10px] text-slate-500 font-sans">재시도 구출 성공</div>
                <div className="text-sm font-bold text-teal-600 dark:text-teal-400">
                  {multiPassMetrics.rescuedOnRetry.toLocaleString()}
                </div>
              </div>
              <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
                <div className="text-[10px] text-slate-500 font-sans">영구 불량 (BAD)</div>
                <div className="text-sm font-bold text-red-600 dark:text-red-400">
                  {stats ? stats.badSectors.toLocaleString() : 0}
                </div>
              </div>
            </div>

            {/* Live Pass 2/3 Retry & Escalation Log */}
            {multiPassMetrics.retryEvents.length > 0 && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-200 overflow-hidden">
                <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[10px] font-mono text-slate-400">
                  <span className="inline-flex items-center gap-1.5 font-sans font-bold text-slate-200">
                    <Activity className="w-3 h-3 text-orange-400" />
                    최근 멀티패스 재시도 및 결함 격리 로그
                  </span>
                  <span>최근 {multiPassMetrics.retryEvents.length}건</span>
                </div>
                <div className="max-h-32 overflow-y-auto divide-y divide-slate-800/80 font-mono text-[10px] tabular-nums">
                  {multiPassMetrics.retryEvents.map((ev, i) => (
                    <div key={`${ev.timestampMs}-${ev.lba}-${i}`} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 uppercase">
                          {ev.phase}
                        </span>
                        <span className="text-slate-200 font-semibold">
                          LBA #{ev.lba.toLocaleString()} ({ev.sectorCount} sec)
                        </span>
                        <span className="text-slate-400 inline-flex items-center gap-1">
                          <RefreshCw className="w-2.5 h-2.5" />
                          시도 {ev.attempt}/{ev.maxRetries}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {ev.win32ErrorCode > 0 && (
                          <span className="text-slate-400">Err #{ev.win32ErrorCode}</span>
                        )}
                        <span className={`px-1.5 py-0.2 rounded font-bold ${
                          ev.outcome === 'recovered'
                            ? 'bg-emerald-950 text-emerald-400 border border-emerald-700/40'
                            : ev.outcome === 'permanent_bad'
                            ? 'bg-red-950 text-red-400 border border-red-700/40'
                            : 'bg-amber-950 text-amber-300 border border-amber-700/40'
                        }`}>
                          {ev.outcome === 'recovered'
                            ? '재시도 복구'
                            : ev.outcome === 'permanent_bad'
                            ? '영구 BAD'
                            : '하위 패스 이관'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {errorMessage && (
            <div className="p-2.5 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {statusMessage && (
            <div className="p-2.5 rounded-lg border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusMessage}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            {session && (
              <button
                type="button"
                disabled={isRunning || !mediaActive}
                onClick={() => void handleSaveMap()}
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
                onClick={handleDownloadClonedImage}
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
                onClick={() => void handleZeroFillBadSectors()}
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
                onClick={() => void handlePauseBackendDdrescue()}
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
                    onClick={() => void handleStartBackendDdrescue(true)}
                    className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    맵 이어받기 재개
                  </button>
                )}
                <button
                  type="button"
                  disabled={!mediaActive}
                  onClick={() => void handleStartBackendDdrescue(false)}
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
      </div>
    </div>
  );
};
