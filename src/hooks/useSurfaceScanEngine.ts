import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DiagnosticTask,
  DiskDrive,
  ErrorLogItem,
  MainAppTab,
  SavedScanRecord,
  ScanTelemetry,
  SectorBlock,
  SpecializedScanMethodId,
  SurfacePrecisionOptions,
  SurfaceScanCheckpoint,
  SurfaceScanPrecisionLevel,
  SurfaceTestType,
  UsbSurfaceScanPolicy
} from '../types';
import type { BucketKey } from '../components/ResponseBucketsBar';
import {
  generateBlocksForDrive,
  resolveRecommendedBlockCount,
  SURFACE_RESOLUTION_OPTIONS
} from '../utils/drivePresets';
import {
  buildScanBlockSequence,
  classifyResponseBucket,
  computeBatchWeightedThroughputMbSec,
  createEmptyResponseBuckets,
  DEFAULT_SURFACE_PRECISION_OPTIONS,
  estimateSurfaceCoverageMetrics,
  executePrecisionBlockBatch,
  executeRealZeroFillRepairBlock,
  isSafeEraseTarget,
  reprobeSingleBlockPrecision,
  rescanAllDrives,
  resolveEffectiveLatencyThresholds,
  resolveMediaScanChunkSectors
} from '../utils/nativeDriveEngine';
import { getDefaultMethodForDrive, SCAN_METHOD_DEFINITIONS } from '../utils/scanProfiles';
import { resolveUsbSurfaceScanPolicy } from '../utils/usbScanMatrix';
import {
  buildCheckpointFromTask,
  clearScanCheckpoint,
  loadScanCheckpoint,
  restoreTaskFromCheckpoint,
  saveScanCheckpoint
} from '../utils/scanCheckpoint';
import { AdaptiveScanTracker } from '../utils/scanSpeedAndEta';
import { createScanRecordFromSession } from '../utils/reportGenerator';
import { analyzePredictiveFailure, ContiguousDegradationZone, PredictiveFailureReport } from '../utils/predictiveFailureAnalysis';
import { calculateHardwareVitals } from '../utils/hardwareTelemetry';
import { safeStorage } from '../utils/safeStorage';

export interface UseSurfaceScanEngineOptions {
  drives: DiskDrive[];
  setDrives: React.Dispatch<React.SetStateAction<DiskDrive[]>>;
  drivesRef: React.MutableRefObject<DiskDrive[]>;
  activeDrive: DiskDrive | undefined;
  activeDriveRef: React.MutableRefObject<DiskDrive | undefined>;
  usbPolicyOverrides: Record<string, string>;
  activeTab: MainAppTab;
  surfaceScanSubTab: 'map' | 'graph' | 'analytics' | 'hardware' | 'config';
  setSurfaceScanSubTab: React.Dispatch<React.SetStateAction<'map' | 'graph' | 'analytics' | 'hardware' | 'config'>>;
  setDetectedPartitions: React.Dispatch<React.SetStateAction<any[]>>;
  dispatchNotification: (title: string, body: string, severity?: 'info' | 'warning' | 'critical') => void;
  onRescanDrives: () => Promise<void>;
  onScanCompleted: (record: SavedScanRecord) => void;
}

export function useSurfaceScanEngine({
  setDrives,
  drivesRef,
  activeDrive,
  activeDriveRef,
  usbPolicyOverrides,
  activeTab,
  surfaceScanSubTab,
  setSurfaceScanSubTab,
  setDetectedPartitions,
  dispatchNotification,
  onRescanDrives,
  onScanCompleted
}: UseSurfaceScanEngineOptions) {
  // Surface Scan Precision Options (persisted)
  const [surfacePrecisionOptions, setSurfacePrecisionOptions] = useState<SurfacePrecisionOptions>(() => {
    const raw = safeStorage.getItem('disk_scanner_precision_options_v1');
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            ...DEFAULT_SURFACE_PRECISION_OPTIONS,
            ...parsed
          };
        }
      } catch {
        // ignore invalid saved JSON
      }
    }
    return DEFAULT_SURFACE_PRECISION_OPTIONS;
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_precision_options_v1', JSON.stringify(surfacePrecisionOptions));
  }, [surfacePrecisionOptions]);
  const surfacePrecisionRef = useRef<SurfacePrecisionOptions>(surfacePrecisionOptions);
  surfacePrecisionRef.current = surfacePrecisionOptions;

  const [scanBlockCount, setScanBlockCount] = useState<number>(() => {
    if (surfacePrecisionOptions.autoSyncResolution !== false) {
      return resolveRecommendedBlockCount(surfacePrecisionOptions.precisionLevel);
    }
    const saved = Number(safeStorage.getItem('disk_scanner_block_count'));
    return (SURFACE_RESOLUTION_OPTIONS as readonly number[]).includes(saved)
      ? saved
      : resolveRecommendedBlockCount(surfacePrecisionOptions.precisionLevel);
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_block_count', String(scanBlockCount));
  }, [scanBlockCount]);

  const applyPrecisionPreset = useCallback((level: SurfaceScanPrecisionLevel) => {
    const autoSync = surfacePrecisionRef.current.autoSyncResolution !== false;
    setSurfacePrecisionOptions(prev => {
      if (level === 'standard') {
        return {
          ...prev,
          precisionLevel: 'standard',
          subSamplesPerBlock: 1,
          anomalyReVerifyRetries: 0,
          enableBinaryDrilldown: false,
          enableCrcStabilityCheck: false
        };
      }
      if (level === 'exhaustive_drill') {
        return {
          ...prev,
          precisionLevel: 'exhaustive_drill',
          subSamplesPerBlock: 5,
          anomalyReVerifyRetries: 3,
          enableBinaryDrilldown: true,
          enableCrcStabilityCheck: true
        };
      }
      if (level === 'full_surface') {
        return {
          ...prev,
          precisionLevel: 'full_surface',
          subSamplesPerBlock: 5,
          anomalyReVerifyRetries: 2,
          enableBinaryDrilldown: true,
          enableCrcStabilityCheck: false
        };
      }
      return {
        ...prev,
        precisionLevel: 'multi_point',
        subSamplesPerBlock: 3,
        anomalyReVerifyRetries: 2,
        enableBinaryDrilldown: true,
        enableCrcStabilityCheck: false
      };
    });
    if (autoSync) {
      setScanBlockCount(resolveRecommendedBlockCount(level));
    }
  }, []);

  const [selectedMethodId, setSelectedMethodId] = useState<SpecializedScanMethodId>('nvme_multiqueue_direct');
  const [selectedTestType, setSelectedTestType] = useState<SurfaceTestType>('verify');
  const [rangeStartPct, setRangeStartPct] = useState<number>(0);
  const [rangeEndPct, setRangeEndPct] = useState<number>(100);
  const [lbaRangeMode, setLbaRangeMode] = useState<'percent' | 'lba'>('percent');
  const [customLbaStart, setCustomLbaStart] = useState<number>(0);
  const [customLbaEnd, setCustomLbaEnd] = useState<number>(0);
  const [isReprobingBlockId, setIsReprobingBlockId] = useState<number | null>(null);
  const [activeBucketFilter, setActiveBucketFilter] = useState<BucketKey | null>(null);
  const [idleBlocks, setIdleBlocks] = useState<SectorBlock[]>([]);
  const [selectedBlock, setSelectedBlock] = useState<SectorBlock | null>(null);
  const [queuedRepairBlockIds, setQueuedRepairBlockIds] = useState<number[]>([]);
  const lastInitializedDriveRef = useRef<{
    id: string;
    totalSectors: number;
    blockCount: number;
    lbaRangeMode: 'percent' | 'lba';
    customLbaStart: number;
    customLbaEnd: number;
  } | null>(null);

  const [tasks, setTasks] = useState<DiagnosticTask[]>([]);
  const tasksRef = useRef<DiagnosticTask[]>(tasks);
  tasksRef.current = tasks;
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const activeTaskIdRef = useRef<string | null>(activeTaskId);
  activeTaskIdRef.current = activeTaskId;

  const [scanMode, setScanMode] = useState<'quick' | 'full'>('full');
  const [scanSpeedMultiplier, setScanSpeedMultiplier] = useState<number>(() => {
    const saved = Number(safeStorage.getItem('disk_scanner_speed_multiplier'));
    return [1, 2, 5, 10].includes(saved) ? saved : 2;
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_speed_multiplier', String(scanSpeedMultiplier));
  }, [scanSpeedMultiplier]);

  const [errorLogs, setErrorLogs] = useState<ErrorLogItem[]>([]);
  const emittedDegradationKeysRef = useRef<Set<string>>(new Set());
  const [alertBannerVisible, setAlertBannerVisible] = useState<boolean>(false);
  const [latestBadLba, setLatestBadLba] = useState<number | undefined>(undefined);
  const [resumableCheckpoint, setResumableCheckpoint] = useState<SurfaceScanCheckpoint | null>(null);
  const abortedTaskIdsRef = useRef<Set<string>>(new Set());

  const [isAutoRepairMode, setIsAutoRepairMode] = useState<boolean>(() => {
    const saved = safeStorage.getItem('disk_scanner_auto_repair_mode');
    return saved === 'true';
  });
  const isAutoRepairModeRef = useRef<boolean>(isAutoRepairMode);
  useEffect(() => {
    isAutoRepairModeRef.current = isAutoRepairMode;
    safeStorage.setItem('disk_scanner_auto_repair_mode', String(isAutoRepairMode));
  }, [isAutoRepairMode]);
  const handleToggleAutoRepairMode = useCallback(() => {
    setIsAutoRepairMode(prev => !prev);
  }, []);

  const activeUsbPolicy: UsbSurfaceScanPolicy | undefined = useMemo(() => {
    if (!activeDrive) return undefined;
    return resolveUsbSurfaceScanPolicy(
      activeDrive,
      selectedMethodId,
      usbPolicyOverrides[activeDrive.id]
    );
  }, [activeDrive, selectedMethodId, usbPolicyOverrides]);

  const activeTask = useMemo(() => {
    if (!activeDrive) return null;
    const exact = tasks.find(t => t.id === activeTaskId);
    if (exact && exact.driveId === activeDrive.id) return exact;
    const runningForDrive = tasks.find(t => t.driveId === activeDrive.id && t.status === 'running');
    if (runningForDrive) return runningForDrive;
    return tasks.find(t => t.driveId === activeDrive.id) || null;
  }, [tasks, activeTaskId, activeDrive]);

  const initDriveBlocks = useCallback(
    (
      drive: DiskDrive,
      overrideRangeMode?: 'percent' | 'lba',
      overrideStart?: number,
      overrideEnd?: number
    ) => {
      const mode = overrideRangeMode ?? lbaRangeMode;
      const maxLba = Math.max(0, (drive.totalSectors || 1) - 1);
      const startLba = mode === 'lba' ? Math.max(0, Math.min(maxLba, overrideStart ?? customLbaStart)) : 0;
      const endLba = mode === 'lba' ? Math.max(startLba, Math.min(maxLba, overrideEnd ?? customLbaEnd)) : maxLba;
      const { blocks: initialBlocks } = generateBlocksForDrive(
        drive,
        scanBlockCount,
        mode === 'lba' ? { startLba, endLba } : undefined
      );
      lastInitializedDriveRef.current = {
        id: drive.id,
        totalSectors: drive.totalSectors,
        blockCount: scanBlockCount,
        lbaRangeMode: mode,
        customLbaStart: startLba,
        customLbaEnd: endLba
      };
      setIdleBlocks(initialBlocks);
      setSelectedBlock(null);
    },
    [scanBlockCount, lbaRangeMode, customLbaStart, customLbaEnd]
  );

  const blocks = useMemo(
    () => (activeTask ? activeTask.blocks : idleBlocks),
    [activeTask, idleBlocks]
  );
  const blocksRef = useRef<SectorBlock[]>(blocks);
  blocksRef.current = blocks;

  const activeBlockIndex = activeTask ? activeTask.currentBlockIndex : -1;
  const scanStatus: ScanTelemetry['status'] = activeTask
    ? activeTask.status === 'running'
      ? 'scanning'
      : activeTask.status === 'queued'
      ? 'paused'
      : activeTask.status
    : 'idle';
  const elapsedSeconds = activeTask ? activeTask.elapsedSeconds : 0;
  const prevScanStatusRef = useRef<ScanTelemetry['status']>(scanStatus);
  useEffect(() => {
    const prevStatus = prevScanStatusRef.current;
    prevScanStatusRef.current = scanStatus;
    if (scanStatus === 'scanning' && prevStatus !== 'scanning' && surfaceScanSubTab === 'config') {
      setSurfaceScanSubTab('map');
    }
  }, [scanStatus, surfaceScanSubTab, setSurfaceScanSubTab]);

  // Derived block counts (single pass)
  const { goodCount, normalCount, slowCount, criticalCount, badCount } = useMemo(() => {
    let good = 0;
    let normal = 0;
    let slow = 0;
    let critical = 0;
    let bad = 0;
    for (let i = 0; i < blocks.length; i++) {
      const s = blocks[i].status;
      if (s === 'good') good++;
      else if (s === 'normal') normal++;
      else if (s === 'slow') slow++;
      else if (s === 'critical') critical++;
      else if (s === 'bad') bad++;
    }
    return {
      goodCount: good,
      normalCount: normal,
      slowCount: slow,
      criticalCount: critical,
      badCount: bad
    };
  }, [blocks]);

  // Initialize blank blocks on drive change, block count change, or LBA range change
  useEffect(() => {
    if (!activeDrive) {
      setIdleBlocks([]);
      setSelectedBlock(null);
      lastInitializedDriveRef.current = null;
      return;
    }
    const last = lastInitializedDriveRef.current;
    const driveChanged = !last || last.id !== activeDrive.id;
    const maxLba = Math.max(0, (activeDrive.totalSectors || 1) - 1);
    if (driveChanged) {
      setLbaRangeMode('percent');
      setCustomLbaStart(0);
      setCustomLbaEnd(maxLba);
      setDetectedPartitions([]);
      initDriveBlocks(activeDrive, 'percent', 0, maxLba);
      return;
    }
    const capacityOrGranularityUpdatedWhileIdle =
      !activeTask &&
      (last.totalSectors !== activeDrive.totalSectors ||
        last.blockCount !== scanBlockCount ||
        last.lbaRangeMode !== lbaRangeMode ||
        (lbaRangeMode === 'lba' &&
          (last.customLbaStart !== customLbaStart || last.customLbaEnd !== customLbaEnd)));

    if (capacityOrGranularityUpdatedWhileIdle) {
      initDriveBlocks(activeDrive);
    }
  }, [activeDrive, activeTask, scanBlockCount, lbaRangeMode, customLbaStart, customLbaEnd, initDriveBlocks, setDetectedPartitions]);

  const handleToggleRepairQueueBlock = useCallback((blockId: number) => {
    setQueuedRepairBlockIds(prev =>
      prev.includes(blockId) ? prev.filter(id => id !== blockId) : [...prev, blockId]
    );
  }, []);

  const handleBulkSelectRepairBlocks = useCallback(
    (blockIds: number[], mode: 'add' | 'replace' | 'remove') => {
      if (mode === 'replace') {
        setQueuedRepairBlockIds(Array.from(new Set(blockIds)));
        return;
      }
      if (mode === 'add') {
        setQueuedRepairBlockIds(prev => {
          const next = new Set(prev);
          blockIds.forEach(id => next.add(id));
          return Array.from(next);
        });
        return;
      }
      const removeSet = new Set(blockIds);
      setQueuedRepairBlockIds(prev => prev.filter(id => !removeSet.has(id)));
    },
    []
  );

  const handleClearRepairQueue = useCallback(() => {
    setQueuedRepairBlockIds([]);
  }, []);

  const handleRepairSectors = useCallback(
    (driveId: string, repairedBlockIds: number[], latencyByBlockId?: Record<number, number>) => {
      if (repairedBlockIds.length === 0) return;
      const uniqueIds = Array.from(new Set(repairedBlockIds));
      const repairedIdSet = new Set(uniqueIds);

      const patchBlocks = (list: SectorBlock[]) =>
        list.map(b =>
          repairedIdSet.has(b.id)
            ? {
                ...b,
                status: 'good' as const,
                responseTimeMs: latencyByBlockId?.[b.id] ?? (b.responseTimeMs > 0 ? b.responseTimeMs : 0),
                errorCode: undefined
              }
            : b
        );

      if (activeDriveRef.current?.id === driveId) {
        setIdleBlocks(prev => patchBlocks(prev));
        setQueuedRepairBlockIds(prev => prev.filter(id => !repairedIdSet.has(id)));
        setSelectedBlock(prev =>
          prev && repairedIdSet.has(prev.id)
            ? {
                ...prev,
                status: 'good',
                responseTimeMs: latencyByBlockId?.[prev.id] ?? (prev.responseTimeMs > 0 ? prev.responseTimeMs : 0),
                errorCode: undefined
              }
            : prev
        );
      }
      setTasks(prev =>
        prev.map(t => {
          if (t.driveId !== driveId) return t;
          const nextBlocks = patchBlocks(t.blocks);
          const nextBuckets = createEmptyResponseBuckets();
          for (let i = 0; i < nextBlocks.length; i++) {
            const nb = nextBlocks[i];
            if (nb.status !== 'unscanned') {
              const bk = classifyResponseBucket(nb.status, nb.responseTimeMs);
              nextBuckets[bk] = nextBuckets[bk] + 1;
            }
          }
          return { ...t, blocks: nextBlocks, buckets: nextBuckets };
        })
      );

      const driveTask = tasksRef.current.find(t => t.driveId === driveId);
      const sourceBlocks = driveTask ? driveTask.blocks : blocksRef.current;
      const firstRepairedBlock = sourceBlocks.find(b => repairedIdSet.has(b.id));
      const firstBlockLatency = firstRepairedBlock
        ? latencyByBlockId?.[firstRepairedBlock.id] ??
          (firstRepairedBlock.responseTimeMs > 0 ? firstRepairedBlock.responseTimeMs : 0)
        : 0;
      const newLog: ErrorLogItem = {
        id: `repair-log-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
        blockIndex: uniqueIds[0] || 0,
        lba: firstRepairedBlock?.lba ?? 0,
        status: 'repaired',
        latencyMs: firstBlockLatency,
        errorCode: 'REPAIRED_ZEROFILL',
        description: `0x00 제로필 덮어쓰기 및 검증 완료 (${uniqueIds.length}개 블록), 하드웨어 S.M.A.R.T. 카운터 재조회 요청`,
        methodContext: 'S.M.A.R.T. Sector Remapping Engine'
      };

      setErrorLogs(prev => [newLog, ...prev].slice(0, 200));
      void onRescanDrives();
    },
    [activeDriveRef, onRescanDrives]
  );

  const handleDegradationWarning = useCallback(
    (zone: ContiguousDegradationZone, report: PredictiveFailureReport) => {
      const currentDrive = activeDriveRef.current;
      if (!currentDrive) return;
      const scopedKey = `${currentDrive.id}:${zone.warningKey}`;
      if (emittedDegradationKeysRef.current.has(scopedKey)) return;
      emittedDegradationKeysRef.current.add(scopedKey);

      const newLog: ErrorLogItem = {
        id: `degradation-${Date.now()}-${zone.startBlockId}`,
        timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
        blockIndex: zone.startBlockId,
        lba: zone.startLba,
        status: 'critical',
        latencyMs: Number(zone.meanLatencyMs.toFixed(1)),
        errorCode: 'DEGRADATION_WARNING',
        description: `Degradation Warning: 연속 물리 구간 LBA #${zone.startLba.toLocaleString()}~#${zone.endLba.toLocaleString()} (${zone.blockCount}개 섹터 연속 ≥100ms, 평균 ${zone.meanLatencyMs.toFixed(1)}ms, 최대 Z=${zone.maxZScore.toFixed(2)}σ, 위험도 ${report.degradationRiskScore}/100)`,
        methodContext: 'Predictive Failure Analysis (Z-Score)'
      };
      setErrorLogs(prev => [newLog, ...prev.slice(0, 199)]);

      dispatchNotification(
        '선제적 물리 열화 경고 (Degradation Warning)',
        `LBA #${zone.startLba.toLocaleString()}~#${zone.endLba.toLocaleString()} 연속 ${zone.blockCount}개 섹터가 100ms 임계치를 초과했습니다 (최대 Z=${zone.maxZScore.toFixed(2)}σ).`
      );
    },
    [activeDriveRef, dispatchNotification]
  );

  useEffect(() => {
    if (scanStatus !== 'scanning' || activeTab === 'scan') return;
    const report = analyzePredictiveFailure(blocks, {
      latencyThresholdMs: 100,
      minContiguousCount: 3,
      scanMode
    });
    for (const zone of report.contiguousZones) {
      handleDegradationWarning(zone, report);
    }
  }, [activeTab, blocks, scanMode, scanStatus, handleDegradationWarning]);

  const scanTrackersRef = useRef<Map<string, AdaptiveScanTracker>>(new Map());
  const getOrCreateTaskTracker = useCallback(
    (task: DiagnosticTask, sectorBytes = 512): AdaptiveScanTracker => {
      let tracker = scanTrackersRef.current.get(task.id);
      if (!tracker) {
        tracker = new AdaptiveScanTracker({ windowMs: 3000, pauseGapThresholdMs: 1200 });
        if (task.completedSteps > 0) {
          tracker.seedCheckpoint({
            activeElapsedSec: Math.max(0, task.elapsedSeconds),
            completedUnits: task.completedSteps,
            totalUnits: task.stepSequence.length,
            scannedBytes: Math.max(0, (task.sectorsScannedCount ?? 0) * sectorBytes),
            speedMbPerSec: task.speedMbPerSec
          });
        }
        if (task.status === 'paused') {
          tracker.setPaused(true);
        }
        scanTrackersRef.current.set(task.id, tracker);
      }
      return tracker;
    },
    []
  );

  const totalScanned = goodCount + normalCount + slowCount + criticalCount + badCount;
  const scannedPercentage =
    activeTask && activeTask.stepSequence.length > 0
      ? (activeTask.completedSteps / activeTask.stepSequence.length) * 100
      : blocks.length > 0
      ? (totalScanned / blocks.length) * 100
      : 0;
  const currentLba = activeTask ? activeTask.currentLba : blocks[0]?.lba || 0;

  const activeTrackerSnap = activeTask
    ? scanTrackersRef.current.get(activeTask.id)?.getSnapshot()
    : undefined;
  const blocksPerSecond =
    activeTrackerSnap && activeTrackerSnap.unitsPerSec > 0
      ? activeTrackerSnap.unitsPerSec
      : elapsedSeconds > 0
      ? totalScanned / elapsedSeconds
      : 0;
  const remainingSteps = activeTask
    ? Math.max(0, activeTask.stepSequence.length - activeTask.completedSteps)
    : Math.max(0, blocks.length - totalScanned);
  const rawTaskEta = activeTask
    ? activeTask.etaSeconds !== undefined
      ? activeTask.etaSeconds
      : activeTrackerSnap?.etaSeconds ?? null
    : null;
  const etaCalculating = scanStatus === 'scanning' && Boolean(activeTask) && rawTaskEta === null;
  const remainingSeconds =
    rawTaskEta !== null
      ? rawTaskEta
      : blocksPerSecond > 0
      ? Math.ceil(remainingSteps / blocksPerSecond)
      : 0;
  const scanSpeedMbPerSec = scanStatus === 'scanning' && activeTask ? activeTask.speedMbPerSec : 0;

  const effectiveLatencyThresholds = useMemo(() => {
    if (!activeDrive) return { goodMs: 10, slowMs: 150, criticalMs: 500 };
    return resolveEffectiveLatencyThresholds(
      activeDrive,
      activeTask?.methodId || selectedMethodId,
      activeUsbPolicy,
      activeTask?.precisionOptions || surfacePrecisionOptions
    );
  }, [
    activeDrive,
    activeTask?.methodId,
    activeTask?.precisionOptions,
    selectedMethodId,
    activeUsbPolicy,
    surfacePrecisionOptions
  ]);

  const coverageEstimate = useMemo(() => {
    if (!activeDrive) return null;
    const customRange =
      activeTask && (activeTask.customLbaStart !== undefined || activeTask.customLbaEnd !== undefined)
        ? { startLba: activeTask.customLbaStart, endLba: activeTask.customLbaEnd }
        : lbaRangeMode === 'lba'
        ? { startLba: customLbaStart, endLba: customLbaEnd }
        : {
            startLba: Math.floor(((activeDrive.totalSectors || 1) * rangeStartPct) / 100),
            endLba: Math.max(0, Math.floor(((activeDrive.totalSectors || 1) * rangeEndPct) / 100) - 1)
          };
    return estimateSurfaceCoverageMetrics(
      activeDrive,
      blocks.length,
      activeTask?.precisionOptions || surfacePrecisionOptions,
      activeUsbPolicy,
      customRange
    );
  }, [
    activeDrive,
    blocks.length,
    activeTask,
    surfacePrecisionOptions,
    activeUsbPolicy,
    lbaRangeMode,
    customLbaStart,
    customLbaEnd,
    rangeStartPct,
    rangeEndPct
  ]);

  const precisionAggregate = useMemo(() => {
    let subProbes = 0;
    let confirmed = 0;
    let transient = 0;
    let crcMismatch = 0;
    let maxJitter = 0;
    let sectorsScanned = 0;
    let targetSectors = 0;
    const totalB = blocks.length;
    const hasTask = Boolean(activeTask);
    const rangeLo = hasTask
      ? Math.max(0, Math.min(totalB - 1, activeTask!.startBlock))
      : lbaRangeMode === 'percent' && totalB > 0
      ? Math.floor((Math.max(0, Math.min(95, rangeStartPct)) / 100) * (totalB - 1))
      : 0;
    const rangeHi = hasTask
      ? Math.max(rangeLo, Math.min(totalB - 1, activeTask!.endBlock))
      : lbaRangeMode === 'percent' && totalB > 0
      ? Math.max(rangeLo, Math.floor((Math.max(1, Math.min(100, rangeEndPct)) / 100) * (totalB - 1)))
      : totalB - 1;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (i >= rangeLo && i <= rangeHi) {
        targetSectors += Math.max(1, b.endLba - b.lba + 1);
      }
      if (b.status === 'unscanned') continue;
      subProbes += b.probeSampleCount ?? 1;
      sectorsScanned +=
        b.sectorsSwept ??
        Math.min(
          activeDrive ? resolveMediaScanChunkSectors(activeDrive, activeTask?.methodId, activeUsbPolicy) : 1024,
          Math.max(1, b.endLba - b.lba + 1)
        );
      if (b.anomalyVerdict === 'confirmed') confirmed++;
      else if (b.anomalyVerdict === 'transient_spike') transient++;
      else if (b.anomalyVerdict === 'crc_mismatch') crcMismatch++;
      if (typeof b.latencyJitterMs === 'number' && b.latencyJitterMs > maxJitter) {
        maxJitter = b.latencyJitterMs;
      }
    }
    const coveragePct =
      targetSectors > 0 ? Math.min(100, Number(((sectorsScanned / targetSectors) * 100).toFixed(4))) : 0;
    return {
      subProbes,
      confirmed,
      transient,
      crcMismatch,
      maxJitter: Number(maxJitter.toFixed(2)),
      sectorsScanned,
      targetSectors,
      coveragePct
    };
  }, [blocks, activeTask, activeDrive, activeUsbPolicy, lbaRangeMode, rangeStartPct, rangeEndPct]);

  const telemetry: ScanTelemetry = useMemo(
    () => ({
      currentBlockIndex: activeBlockIndex >= 0 ? activeBlockIndex : 0,
      totalBlocks: blocks.length,
      currentLba,
      scannedPercentage,
      elapsedSeconds,
      remainingSeconds,
      etaCalculating,
      scanSpeedBlocksPerSec: Number(blocksPerSecond.toFixed(1)),
      scanSpeedMbPerSec,
      goodCount,
      normalCount,
      slowCount,
      criticalCount,
      badCount,
      status: scanStatus,
      activeMethodId: activeTask?.methodId || selectedMethodId,
      activeMethodName: SCAN_METHOD_DEFINITIONS[activeTask?.methodId || selectedMethodId]?.nameKo,
      precisionLevel: (activeTask?.precisionOptions || surfacePrecisionOptions).precisionLevel,
      subProbesExecuted: activeTask?.subProbesExecuted ?? precisionAggregate.subProbes,
      confirmedAnomalyCount: activeTask?.confirmedAnomalyCount ?? precisionAggregate.confirmed,
      transientSpikeCount: activeTask?.transientSpikeCount ?? precisionAggregate.transient,
      crcMismatchCount: activeTask?.crcMismatchCount ?? precisionAggregate.crcMismatch,
      maxJitterMs: activeTask?.maxJitterMs ?? precisionAggregate.maxJitter,
      effectiveSlowThresholdMs: effectiveLatencyThresholds.slowMs,
      effectiveCriticalThresholdMs: effectiveLatencyThresholds.criticalMs,
      sectorsScannedCount: activeTask?.sectorsScannedCount ?? precisionAggregate.sectorsScanned,
      targetSectorsCount: precisionAggregate.targetSectors,
      coveragePercent:
        precisionAggregate.targetSectors > 0
          ? Math.min(
              100,
              Number(
                (
                  ((activeTask?.sectorsScannedCount ?? precisionAggregate.sectorsScanned) /
                    precisionAggregate.targetSectors) *
                  100
                ).toFixed(4)
              )
            )
          : 0
    }),
    [
      activeBlockIndex,
      blocks.length,
      currentLba,
      scannedPercentage,
      elapsedSeconds,
      remainingSeconds,
      etaCalculating,
      blocksPerSecond,
      scanSpeedMbPerSec,
      goodCount,
      normalCount,
      slowCount,
      criticalCount,
      badCount,
      scanStatus,
      activeTask,
      selectedMethodId,
      surfacePrecisionOptions,
      precisionAggregate,
      effectiveLatencyThresholds.slowMs,
      effectiveLatencyThresholds.criticalMs
    ]
  );

  const vitals = useMemo(
    () => (activeDrive ? calculateHardwareVitals(activeDrive, telemetry, scanSpeedMultiplier) : null),
    [activeDrive, telemetry, scanSpeedMultiplier]
  );
  const currentTemp = vitals ? vitals.temperatureC : null;

  const calculatedHealth: number | null = !activeDrive
    ? null
    : activeDrive.healthScore !== null
    ? Math.max(10, Math.round(activeDrive.healthScore - badCount * 12 - criticalCount * 2 - slowCount * 0.4))
    : totalScanned > 0
    ? Math.max(10, Math.round(100 - badCount * 12 - criticalCount * 2 - slowCount * 0.4))
    : null;

  // Refresh resumable scan checkpoint whenever active drive changes
  useEffect(() => {
    if (!activeDrive) {
      setResumableCheckpoint(null);
      return;
    }
    setResumableCheckpoint(loadScanCheckpoint(activeDrive.id));
  }, [activeDrive?.id]);

  // Save resumable checkpoints on unload
  useEffect(() => {
    const handleBeforeUnload = () => {
      for (const task of tasksRef.current) {
        if ((task.status === 'running' || task.status === 'paused') && task.completedSteps > 0) {
          saveScanCheckpoint(buildCheckpointFromTask(task));
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const scanLoopRef = useRef<NodeJS.Timeout | null>(null);
  const timerLoopRef = useRef<NodeJS.Timeout | null>(null);
  const inFlightDrivesRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const onScanCompletedRef = useRef(onScanCompleted);
  onScanCompletedRef.current = onScanCompleted;

  const hasRunningTask = tasks.some(t => t.status === 'running');
  useEffect(() => {
    if (!hasRunningTask) {
      if (timerLoopRef.current) {
        clearInterval(timerLoopRef.current);
        timerLoopRef.current = null;
      }
      return;
    }

    timerLoopRef.current = setInterval(() => {
      setTasks(prev =>
        prev.map(t => (t.status === 'running' ? { ...t, elapsedSeconds: t.elapsedSeconds + 1 } : t))
      );
    }, 1000);

    return () => {
      if (timerLoopRef.current) {
        clearInterval(timerLoopRef.current);
        timerLoopRef.current = null;
      }
    };
  }, [hasRunningTask]);

  const taskQueueStatusKey = tasks.map(t => `${t.id}:${t.driveId}:${t.status}`).join('|');
  useEffect(() => {
    setTasks(prev => {
      const hasPromotable = prev.some(t => {
        if (t.status !== 'queued') return false;
        const busyDrive = prev.some(other => other.driveId === t.driveId && other.status === 'running');
        return !busyDrive;
      });
      if (!hasPromotable) return prev;
      const busyDrives = new Set(prev.filter(t => t.status === 'running').map(t => t.driveId));
      return prev.map(t => {
        if (t.status === 'queued' && !busyDrives.has(t.driveId)) {
          busyDrives.add(t.driveId);
          return { ...t, status: 'running' };
        }
        return t;
      });
    });
  }, [taskQueueStatusKey]);

  // Multi-Task Concurrent Execution Loop
  useEffect(() => {
    if (!hasRunningTask) {
      if (scanLoopRef.current) {
        clearInterval(scanLoopRef.current);
        scanLoopRef.current = null;
      }
      return;
    }

    const stepInterval = Math.max(4, Math.floor(16 / scanSpeedMultiplier));
    let isCancelled = false;

    const finalizeTask = async (finishedTask: DiagnosticTask) => {
      scanTrackersRef.current.delete(finishedTask.id);
      clearScanCheckpoint(finishedTask.driveId);
      if (activeDriveRef.current?.id === finishedTask.driveId) {
        setResumableCheckpoint(null);
      }
      const badTotal = finishedTask.buckets.bad;
      dispatchNotification(
        `디스크 [${finishedTask.testType.toUpperCase()}] 검사 완료`,
        `${finishedTask.driveModel}: ${badTotal > 0 ? `배드섹터 ${badTotal}개 발견` : '배드섹터 없음 (정상)'}`,
        badTotal > 0 ? 'critical' : 'info'
      );

      let finalDrives: DiskDrive[];
      try {
        finalDrives = await rescanAllDrives(drivesRef.current);
      } catch (err) {
        console.warn('rescanAllDrives failed during task finalization:', err);
        finalDrives = drivesRef.current;
      }
      if (!isMountedRef.current) return;
      setDrives(finalDrives);
      const finalDrive =
        finalDrives.find(d => d.id === finishedTask.driveId) ||
        drivesRef.current.find(d => d.id === finishedTask.driveId);
      if (!finalDrive) return;

      const newRecord = createScanRecordFromSession(
        finalDrive,
        finishedTask.scanMode,
        finishedTask.blocks,
        finishedTask.elapsedSeconds,
        finishedTask.methodId,
        finishedTask.precisionOptions?.precisionLevel,
        { startBlock: finishedTask.startBlock, endBlock: finishedTask.endBlock }
      );
      onScanCompletedRef.current(newRecord);
    };

    scanLoopRef.current = setInterval(() => {
      if (isCancelled) return;
      const runningTasks = tasksRef.current.filter(t => t.status === 'running');

      for (const task of runningTasks) {
        if (inFlightDrivesRef.current.has(task.driveId)) continue;

        if (task.completedSteps >= task.stepSequence.length) {
          inFlightDrivesRef.current.add(task.driveId);
          setTasks(prev =>
            prev.map(t =>
              t.id === task.id && t.status === 'running'
                ? { ...t, status: 'completed', finishedAt: Date.now() }
                : t
            )
          );
          void finalizeTask(task).finally(() => {
            inFlightDrivesRef.current.delete(task.driveId);
          });
          continue;
        }

        const targetDrive = drivesRef.current.find(d => d.id === task.driveId);
        if (!targetDrive) {
          setTasks(prev =>
            prev.map(t => (t.id === task.id ? { ...t, status: 'aborted', finishedAt: Date.now() } : t))
          );
          continue;
        }

        const taskUsbPolicy = resolveUsbSurfaceScanPolicy(
          targetDrive,
          task.methodId,
          usbPolicyOverrides[targetDrive.id]
        );

        const taskPrecision = task.precisionOptions || surfacePrecisionRef.current;
        const baseBatchSize =
          task.testType === 'erase'
            ? 1
            : targetDrive.id.startsWith('drive-tauri-physical-')
            ? taskUsbPolicy
              ? scanSpeedMultiplier >= 4
                ? Math.min(16, Math.max(2, taskUsbPolicy.batchSize * 2))
                : taskUsbPolicy.batchSize
              : scanSpeedMultiplier >= 4
              ? 16
              : 8
            : scanSpeedMultiplier >= 4
            ? 8
            : 4;
        const highDensityBoost = task.blocks.length >= 20000 ? 3 : task.blocks.length >= 5000 ? 2 : 1;
        const batchSize =
          task.testType === 'erase' || taskPrecision.precisionLevel === 'full_surface'
            ? 1
            : taskPrecision.precisionLevel === 'exhaustive_drill'
            ? Math.min(16, Math.max(2, Math.min(6, baseBatchSize) * highDensityBoost))
            : taskPrecision.precisionLevel === 'multi_point'
            ? Math.min(20, Math.max(4, Math.min(8, baseBatchSize) * highDensityBoost))
            : Math.min(32, baseBatchSize * highDensityBoost);

        const batchStartStep = task.completedSteps;
        const batchSteps = task.stepSequence.slice(batchStartStep, batchStartStep + batchSize);
        if (batchSteps.length === 0) continue;

        const batchBlocks = batchSteps
          .map(s => task.blocks[s.blockIndex])
          .filter((b): b is SectorBlock => Boolean(b));
        if (batchBlocks.length === 0) continue;

        inFlightDrivesRef.current.add(task.driveId);

        void (async () => {
          try {
            const batchResults = await executePrecisionBlockBatch(
              targetDrive,
              task.methodId,
              batchBlocks,
              task.blocks.length,
              task.testType,
              taskPrecision,
              taskUsbPolicy,
              () =>
                isCancelled ||
                abortedTaskIdsRef.current.has(task.id) ||
                tasksRef.current.find(t => t.id === task.id)?.status !== 'running'
            );

            if (isCancelled || abortedTaskIdsRef.current.has(task.id)) return;
            const latestTask = tasksRef.current.find(t => t.id === task.id);
            if (!latestTask || latestTask.status !== 'running' || latestTask.completedSteps !== batchStartStep) {
              return;
            }

            const unsafeResult = batchResults.find(r => r.errorCode === 'ERASE_BLOCKED_UNSAFE_TARGET');
            if (unsafeResult) {
              const targetBlockLba = latestTask.blocks[unsafeResult.blockIndex]?.lba ?? 0;
              const guardLog: ErrorLogItem = {
                id: `erase-guard-${Date.now()}-${unsafeResult.blockIndex}`,
                timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
                blockIndex: unsafeResult.blockIndex,
                lba: targetBlockLba,
                status: 'bad',
                latencyMs: -1,
                errorCode: unsafeResult.errorCode,
                description: `안전 가드 차단: [${targetDrive.model}]은 OS 시스템/부트 드라이브 보호 대상이거나 비Tauri 대상이므로 Erase 쓰기가 중단되었습니다.`,
                methodContext: 'Safe Erase Guard'
              };
              setErrorLogs(prev => [guardLog, ...prev.slice(0, 199)]);
              setTasks(prev =>
                prev.map(t => (t.id === task.id ? { ...t, status: 'aborted', finishedAt: Date.now() } : t))
              );
              return;
            }

            const timestampStr = new Date().toLocaleTimeString('ko-KR', { hour12: false });
            const nowMs = Date.now();
            const newLogs: ErrorLogItem[] = [];
            const repairedIndices: number[] = [];
            const repairedLatencies: Record<number, number> = {};
            let hasBadInBatch = false;
            let lastBadLbaInBatch: number | null = null;
            let batchSubProbes = 0;
            let batchConfirmed = 0;
            let batchTransient = 0;
            let batchCrcMismatch = 0;
            let batchMaxJitter = 0;
            let batchSectorsSwept = 0;

            const resolvedItems: Array<{
              idx: number;
              passSide: 'outer' | 'inner' | 'sequential';
              targetBlockLba: number;
              resolvedStatus: 'good' | 'normal' | 'slow' | 'critical' | 'bad';
              resolvedLatency: number;
              throughputMbSec: number;
              checksum?: string;
              resolvedErrorCode?: string;
              zoneTag?: (typeof batchResults)[number]['zoneTag'];
              latencyMinMs?: number;
              latencyMaxMs?: number;
              latencyJitterMs?: number;
              probeSampleCount?: number;
              retryAttempts?: number;
              anomalyVerdict?: 'confirmed' | 'transient_spike' | 'crc_mismatch';
              pinpointedLba?: number;
              pinpointedEndLba?: number;
              pinpointNote?: string;
              crc32Hex?: string;
              sectorsSwept?: number;
              ioBytesTransferred?: number;
              ioElapsedMs?: number;
            }> = [];

            const count = Math.min(batchSteps.length, batchResults.length);
            for (let i = 0; i < count; i++) {
              const step = batchSteps[i];
              const probeResult = batchResults[i];
              const idx = step.blockIndex;
              const targetBlock = latestTask.blocks[idx];
              if (!targetBlock) continue;

              const targetBlockLba = probeResult.pinpointedLba ?? targetBlock.lba;
              let resolvedStatus = probeResult.status;
              let resolvedLatency = probeResult.latencyMs;
              let resolvedErrorCode = probeResult.errorCode;

              batchSubProbes += probeResult.probeSampleCount ?? 1;
              batchSectorsSwept +=
                probeResult.sectorsSwept ??
                Math.min(
                  resolveMediaScanChunkSectors(targetDrive, task.methodId, taskUsbPolicy),
                  Math.max(1, targetBlock.endLba - targetBlock.lba + 1)
                );
              if (probeResult.anomalyVerdict === 'confirmed') batchConfirmed++;
              else if (probeResult.anomalyVerdict === 'transient_spike') batchTransient++;
              else if (probeResult.anomalyVerdict === 'crc_mismatch') batchCrcMismatch++;
              if (typeof probeResult.latencyJitterMs === 'number' && probeResult.latencyJitterMs > batchMaxJitter) {
                batchMaxJitter = probeResult.latencyJitterMs;
              }

              if (resolvedStatus === 'bad' && isAutoRepairModeRef.current && task.testType !== 'erase') {
                const repairRes = await executeRealZeroFillRepairBlock(idx, targetBlockLba, targetDrive);
                if (!isCancelled && repairRes.success) {
                  resolvedStatus = 'good';
                  resolvedLatency = repairRes.latencyMs;
                  resolvedErrorCode = undefined;
                  repairedIndices.push(idx);
                  repairedLatencies[idx] = repairRes.latencyMs;
                }
              }

              const verdictTag =
                probeResult.anomalyVerdict === 'crc_mismatch'
                  ? '[CRC32 불일치] '
                  : probeResult.anomalyVerdict === 'confirmed'
                  ? '[재검증 확정] '
                  : probeResult.anomalyVerdict === 'transient_spike'
                  ? '[일시 스파이크] '
                  : '';
              const pinpointText =
                probeResult.pinpointedLba !== undefined
                  ? ` · 정밀 위치 LBA #${probeResult.pinpointedLba.toLocaleString()}~#${(probeResult.pinpointedEndLba ?? probeResult.pinpointedLba).toLocaleString()}`
                  : '';
              const jitterText =
                typeof probeResult.latencyJitterMs === 'number' && probeResult.latencyJitterMs > 0
                  ? ` · 지터 ${probeResult.latencyJitterMs}ms`
                  : '';

              if (resolvedStatus === 'bad') {
                hasBadInBatch = true;
                lastBadLbaInBatch = targetBlockLba;
                newLogs.push({
                  id: `log-${nowMs}-${idx}`,
                  timestamp: timestampStr,
                  blockIndex: idx,
                  lba: targetBlockLba,
                  status: 'bad',
                  latencyMs: -1,
                  errorCode: resolvedErrorCode || 'UNC',
                  description: `${verdictTag}섹터 I/O 오류 [${task.testType.toUpperCase()}]: ${resolvedErrorCode || '판독/검증 실패'} (LBA #${targetBlockLba.toLocaleString()}${pinpointText})`,
                  methodContext: `${task.testType.toUpperCase()} Precision Engine`
                });
              } else if (resolvedStatus === 'critical' || resolvedStatus === 'slow') {
                newLogs.push({
                  id: `log-${nowMs}-${idx}`,
                  timestamp: timestampStr,
                  blockIndex: idx,
                  lba: targetBlockLba,
                  status: resolvedStatus,
                  latencyMs: resolvedLatency,
                  errorCode: resolvedErrorCode || 'LATENCY',
                  description: `${verdictTag}응답 지연 감지 (${resolvedLatency}ms${jitterText}) - [${task.testType.toUpperCase()}]${pinpointText}`,
                  methodContext: `${task.testType.toUpperCase()} Precision Engine`
                });
              }

              resolvedItems.push({
                idx,
                passSide: step.passSide,
                targetBlockLba: targetBlock.lba,
                resolvedStatus,
                resolvedLatency,
                throughputMbSec: probeResult.throughputMbSec,
                checksum: probeResult.checksum,
                resolvedErrorCode,
                zoneTag: probeResult.zoneTag,
                latencyMinMs: probeResult.latencyMinMs,
                latencyMaxMs: probeResult.latencyMaxMs,
                latencyJitterMs: probeResult.latencyJitterMs,
                probeSampleCount: probeResult.probeSampleCount,
                retryAttempts: probeResult.retryAttempts,
                anomalyVerdict: probeResult.anomalyVerdict,
                pinpointedLba: probeResult.pinpointedLba,
                pinpointedEndLba: probeResult.pinpointedEndLba,
                pinpointNote: probeResult.pinpointNote,
                crc32Hex: probeResult.crc32Hex,
                sectorsSwept: probeResult.sectorsSwept,
                ioBytesTransferred: probeResult.ioBytesTransferred,
                ioElapsedMs: probeResult.ioElapsedMs
              });
            }

            if (isCancelled || abortedTaskIdsRef.current.has(task.id)) return;
            if (repairedIndices.length > 0) {
              handleRepairSectors(targetDrive.id, repairedIndices, repairedLatencies);
            }
            if (hasBadInBatch) {
              setAlertBannerVisible(true);
              if (lastBadLbaInBatch !== null) {
                setLatestBadLba(lastBadLbaInBatch);
              }
            }
            if (newLogs.length > 0) {
              setErrorLogs(prev => [...newLogs.reverse(), ...prev].slice(0, 200));
            }

            if (resolvedItems.length > 0) {
              setTasks(prev =>
                prev.map(t => {
                  if (t.id !== task.id || t.status !== 'running' || t.completedSteps !== batchStartStep) return t;
                  const nextBlocks = [...t.blocks];
                  const nextBuckets = { ...t.buckets };
                  const baseSeq = t.completedSteps;
                  const appendedTrace = resolvedItems.map((item, offset) => {
                    nextBlocks[item.idx] = {
                      ...nextBlocks[item.idx],
                      status: item.resolvedStatus,
                      responseTimeMs: item.resolvedLatency,
                      throughputMbSec: item.throughputMbSec,
                      checksum: item.checksum,
                      errorCode: item.resolvedErrorCode,
                      zoneTag: item.zoneTag,
                      latencyMinMs: item.latencyMinMs,
                      latencyMaxMs: item.latencyMaxMs,
                      latencyJitterMs: item.latencyJitterMs,
                      probeSampleCount: item.probeSampleCount,
                      retryAttempts: item.retryAttempts,
                      anomalyVerdict: item.anomalyVerdict,
                      pinpointedLba: item.pinpointedLba,
                      pinpointedEndLba: item.pinpointedEndLba,
                      pinpointNote: item.pinpointNote,
                      crc32Hex: item.crc32Hex,
                      sectorsSwept: item.sectorsSwept,
                      timestamp: nowMs
                    };
                    const finalBucket = classifyResponseBucket(item.resolvedStatus, item.resolvedLatency);
                    nextBuckets[finalBucket] = nextBuckets[finalBucket] + 1;
                    return {
                      seqIndex: baseSeq + offset,
                      blockId: item.idx,
                      lba: item.targetBlockLba,
                      latencyMs: item.resolvedLatency,
                      throughputMbSec: item.throughputMbSec,
                      status: item.resolvedStatus,
                      passSide: item.passSide,
                      latencyMinMs: item.latencyMinMs,
                      latencyMaxMs: item.latencyMaxMs,
                      jitterMs: item.latencyJitterMs,
                      anomalyVerdict: item.anomalyVerdict
                    };
                  });
                  const lastItem = resolvedItems[resolvedItems.length - 1];
                  const batchAvgSpeed = computeBatchWeightedThroughputMbSec(
                    resolvedItems
                      .filter(
                        item =>
                          item.resolvedStatus !== 'bad' &&
                          (item.throughputMbSec > 0 || (item.ioBytesTransferred ?? 0) > 0)
                      )
                      .map(item => ({
                        throughputMbSec: item.throughputMbSec,
                        bytesTransferred: item.ioBytesTransferred,
                        elapsedMs: item.ioElapsedMs,
                        weight: item.sectorsSwept ?? 1
                      }))
                  );
                  const nextSpeedMbPerSec =
                    batchAvgSpeed > 0
                      ? t.speedMbPerSec > 0
                        ? Number((t.speedMbPerSec * 0.4 + batchAvgSpeed * 0.6).toFixed(1))
                        : batchAvgSpeed
                      : t.speedMbPerSec;
                  const sectorBytes = targetDrive.hardwareSpecs?.logicalSectorSize ?? 512;
                  const tracker = getOrCreateTaskTracker(t, sectorBytes);
                  const sampleTs = performance.now();
                  for (const item of resolvedItems) {
                    const itemBytes =
                      item.ioBytesTransferred && item.ioBytesTransferred > 0
                        ? item.ioBytesTransferred
                        : Math.max(1, item.sectorsSwept ?? 1) * sectorBytes;
                    const itemMs =
                      item.ioElapsedMs && item.ioElapsedMs > 0
                        ? item.ioElapsedMs
                        : Math.max(1, item.resolvedLatency > 0 ? item.resolvedLatency : 1);
                    if (item.resolvedStatus !== 'bad') {
                      tracker.recordIoSample(itemBytes, itemMs, sampleTs);
                    }
                  }
                  const nextCompletedSteps = t.completedSteps + resolvedItems.length;
                  const nextSectorsScanned = (t.sectorsScannedCount ?? 0) + batchSectorsSwept;
                  const estTotalTargetBytes =
                    nextCompletedSteps > 0 && nextSectorsScanned > 0
                      ? Math.round((nextSectorsScanned / nextCompletedSteps) * t.stepSequence.length * sectorBytes)
                      : undefined;
                  const trackerSnap = tracker.updateProgress({
                    percent: (nextCompletedSteps / Math.max(1, t.stepSequence.length)) * 100,
                    completedUnits: nextCompletedSteps,
                    totalUnits: t.stepSequence.length,
                    scannedBytes: nextSectorsScanned * sectorBytes,
                    totalTargetBytes: estTotalTargetBytes,
                    measuredSpeedMbSec: batchAvgSpeed > 0 ? batchAvgSpeed : nextSpeedMbPerSec,
                    stageKey: t.testType,
                    byteLinearStage: true,
                    timestampMs: sampleTs
                  });
                  const calibratedSpeedMbSec =
                    trackerSnap.speedMbSec > 0 ? trackerSnap.speedMbSec : nextSpeedMbPerSec;
                  const MAX_LBA_TRACE_POINTS = 6000;
                  const mergedTrace =
                    t.lbaTrace.length + appendedTrace.length > MAX_LBA_TRACE_POINTS
                      ? [
                          ...t.lbaTrace.slice(-Math.max(0, MAX_LBA_TRACE_POINTS - appendedTrace.length)),
                          ...appendedTrace
                        ]
                      : [...t.lbaTrace, ...appendedTrace];
                  const updatedTask: DiagnosticTask = {
                    ...t,
                    blocks: nextBlocks,
                    buckets: nextBuckets,
                    lbaTrace: mergedTrace,
                    completedSteps: nextCompletedSteps,
                    currentBlockIndex: lastItem.idx,
                    currentLba: lastItem.pinpointedLba ?? lastItem.targetBlockLba,
                    speedMbPerSec: calibratedSpeedMbSec,
                    etaSeconds: trackerSnap.etaSeconds,
                    subProbesExecuted: (t.subProbesExecuted ?? 0) + batchSubProbes,
                    confirmedAnomalyCount: (t.confirmedAnomalyCount ?? 0) + batchConfirmed,
                    transientSpikeCount: (t.transientSpikeCount ?? 0) + batchTransient,
                    crcMismatchCount: (t.crcMismatchCount ?? 0) + batchCrcMismatch,
                    maxJitterMs: Math.max(t.maxJitterMs ?? 0, batchMaxJitter),
                    sectorsScannedCount: nextSectorsScanned
                  };
                  if (updatedTask.completedSteps % 15 < resolvedItems.length) {
                    saveScanCheckpoint(buildCheckpointFromTask(updatedTask));
                  }
                  return updatedTask;
                })
              );
            }
          } catch (err: unknown) {
            if (!isCancelled && isMountedRef.current && !abortedTaskIdsRef.current.has(task.id)) {
              const errMsg = err instanceof Error ? err.message : String(err);
              const errLog: ErrorLogItem = {
                id: `scan-err-${Date.now()}-${batchStartStep}`,
                timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
                blockIndex: batchSteps[0]?.blockIndex ?? task.currentBlockIndex,
                lba: batchBlocks[0]?.lba ?? task.currentLba,
                status: 'bad',
                latencyMs: -1,
                errorCode: 'SCAN_BATCH_ERROR',
                description: `표면 검사 배치 오류로 작업을 일시 정지했습니다: ${errMsg}`,
                methodContext: `${task.testType.toUpperCase()} Precision Engine`
              };
              setErrorLogs(prev => [errLog, ...prev.slice(0, 199)]);
              scanTrackersRef.current.get(task.id)?.setPaused(true);
              dispatchNotification(
                '표면 검사 오류 — 일시 정지됨',
                `${task.driveModel}: ${errMsg}`,
                'critical'
              );
              setTasks(prev =>
                prev.map(t => {
                  if (t.id !== task.id || t.status !== 'running') return t;
                  const paused = { ...t, status: 'paused' as const };
                  if (paused.completedSteps > 0) {
                    const cp = buildCheckpointFromTask(paused);
                    saveScanCheckpoint(cp);
                    if (activeDriveRef.current?.id === paused.driveId) {
                      setResumableCheckpoint(cp);
                    }
                  }
                  return paused;
                })
              );
            }
          } finally {
            inFlightDrivesRef.current.delete(task.driveId);
          }
        })();
      }
    }, stepInterval);

    return () => {
      isCancelled = true;
      if (scanLoopRef.current) {
        clearInterval(scanLoopRef.current);
        scanLoopRef.current = null;
      }
    };
  }, [
    hasRunningTask,
    scanSpeedMultiplier,
    dispatchNotification,
    handleRepairSectors,
    usbPolicyOverrides,
    activeDriveRef,
    drivesRef,
    setDrives,
    getOrCreateTaskTracker
  ]);

  const createAndEnqueueTask = useCallback(
    (
      startImmediately = true,
      forcedTestType?: SurfaceTestType,
      options?: { overrideDriveId?: string; overrideScanMode?: 'quick' | 'full' }
    ) => {
      const targetDrive = options?.overrideDriveId
        ? drivesRef.current.find(d => d.id === options.overrideDriveId)
        : activeDriveRef.current;
      if (!targetDrive) return;
      const testTypeToRun = forcedTestType || selectedTestType;
      const modeToRun = options?.overrideScanMode || scanMode;

      if (testTypeToRun === 'erase') {
        const guard = isSafeEraseTarget(targetDrive);
        if (!guard.allowed) {
          const warnLog: ErrorLogItem = {
            id: `erase-blocked-${Date.now()}`,
            timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
            blockIndex: 0,
            lba: 0,
            status: 'bad',
            latencyMs: -1,
            errorCode: 'ERASE_SAFETY_GUARD',
            description: guard.reason || '안전 가드: 물리 드라이브에는 Erase 작업을 시작할 수 없습니다.',
            methodContext: 'Safe Erase Guard'
          };
          setErrorLogs(prev => [warnLog, ...prev].slice(0, 200));
          return;
        }
      }

      const useExactLba = lbaRangeMode === 'lba' && !options?.overrideDriveId;
      const maxDriveLba = Math.max(0, (targetDrive.totalSectors || 1) - 1);
      const exactStart = useExactLba ? Math.max(0, Math.min(maxDriveLba, Math.floor(customLbaStart))) : undefined;
      const exactEnd = useExactLba
        ? Math.max(exactStart ?? 0, Math.min(maxDriveLba, Math.floor(customLbaEnd)))
        : undefined;

      const { blocks: initialBlocks } = generateBlocksForDrive(
        targetDrive,
        scanBlockCount,
        useExactLba ? { startLba: exactStart, endLba: exactEnd } : undefined
      );
      const totalB = initialBlocks.length;
      const clampedStartPct = Math.max(0, Math.min(95, rangeStartPct));
      const clampedEndPct = Math.max(clampedStartPct + 1, Math.min(100, rangeEndPct));
      const startBlock = useExactLba ? 0 : Math.floor((clampedStartPct / 100) * (totalB - 1));
      const endBlock = useExactLba
        ? Math.max(0, totalB - 1)
        : Math.max(startBlock, Math.floor((clampedEndPct / 100) * (totalB - 1)));

      const stepSequence = buildScanBlockSequence(totalB, startBlock, endBlock, modeToRun, testTypeToRun);
      const safeGuard = testTypeToRun === 'erase' ? isSafeEraseTarget(targetDrive) : undefined;

      const driveBusy = tasksRef.current.some(t => t.driveId === targetDrive.id && t.status === 'running');
      const initialStatus: DiagnosticTask['status'] =
        startImmediately && !driveBusy ? 'running' : 'queued';

      const taskPrecision: SurfacePrecisionOptions = {
        ...surfacePrecisionRef.current,
        customLbaStart: exactStart,
        customLbaEnd: exactEnd
      };

      const newTask: DiagnosticTask = {
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        driveId: targetDrive.id,
        driveModel: targetDrive.model,
        driveType: targetDrive.type,
        testType: testTypeToRun,
        scanMode: modeToRun,
        methodId: options?.overrideDriveId ? getDefaultMethodForDrive(targetDrive) : selectedMethodId,
        status: initialStatus,
        startBlock,
        endBlock,
        stepSequence,
        completedSteps: 0,
        currentBlockIndex: stepSequence[0]?.blockIndex ?? 0,
        currentLba: initialBlocks[stepSequence[0]?.blockIndex ?? 0]?.lba ?? 0,
        speedMultiplier: scanSpeedMultiplier,
        speedMbPerSec: 0,
        elapsedSeconds: 0,
        buckets: createEmptyResponseBuckets(),
        blocks: initialBlocks,
        lbaTrace: [],
        eraseTargetLabel: safeGuard?.targetLabel,
        createdAt: Date.now(),
        precisionOptions: taskPrecision,
        subProbesExecuted: 0,
        confirmedAnomalyCount: 0,
        transientSpikeCount: 0,
        crcMismatchCount: 0,
        maxJitterMs: 0,
        customLbaStart: exactStart,
        customLbaEnd: exactEnd,
        sectorsScannedCount: 0
      };

      if (!options?.overrideDriveId || options.overrideDriveId === activeDriveRef.current?.id) {
        emittedDegradationKeysRef.current.clear();
        setActiveBucketFilter(null);
        setActiveTaskId(newTask.id);
      }
      setTasks(prev => [newTask, ...prev]);
    },
    [
      drivesRef,
      activeDriveRef,
      selectedTestType,
      rangeStartPct,
      rangeEndPct,
      lbaRangeMode,
      customLbaStart,
      customLbaEnd,
      scanBlockCount,
      scanMode,
      selectedMethodId,
      scanSpeedMultiplier
    ]
  );

  const handleReprobeBlockPrecision = useCallback(
    async (block: SectorBlock) => {
      if (!activeDrive || isReprobingBlockId !== null) return;
      const reqDrive = activeDrive;
      const reqDriveId = activeDrive.id;
      const reqTaskId = activeTask?.id ?? null;
      const reqMethodId = activeTask?.methodId || selectedMethodId;
      const reqTestType = activeTask?.testType || selectedTestType;
      const reqUsbPolicy = activeUsbPolicy;
      setIsReprobingBlockId(block.id);
      try {
        const result = await reprobeSingleBlockPrecision(
          reqDrive,
          reqMethodId,
          block,
          blocksRef.current.length,
          reqTestType,
          reqUsbPolicy
        );
        if (!result || !isMountedRef.current) return;

        const patched: SectorBlock = {
          ...block,
          status: result.status,
          responseTimeMs: result.latencyMs,
          throughputMbSec: result.throughputMbSec,
          checksum: result.checksum,
          errorCode: result.errorCode,
          zoneTag: result.zoneTag,
          latencyMinMs: result.latencyMinMs,
          latencyMaxMs: result.latencyMaxMs,
          latencyJitterMs: result.latencyJitterMs,
          probeSampleCount: result.probeSampleCount,
          retryAttempts: result.retryAttempts,
          anomalyVerdict: result.anomalyVerdict,
          pinpointedLba: result.pinpointedLba,
          pinpointedEndLba: result.pinpointedEndLba,
          pinpointNote: result.pinpointNote,
          crc32Hex: result.crc32Hex,
          sectorsSwept: result.sectorsSwept ?? block.sectorsSwept,
          timestamp: Date.now()
        };

        if (reqTaskId) {
          setTasks(prev =>
            prev.map(t => {
              if (t.id !== reqTaskId) return t;
              const nextBlocks = t.blocks.map(b => (b.id === block.id ? patched : b));
              const nextBuckets = createEmptyResponseBuckets();
              let nextSubProbes = 0;
              let nextConfirmed = 0;
              let nextTransient = 0;
              let nextCrcMismatch = 0;
              let nextMaxJitter = 0;
              let nextSectorsScanned = 0;
              for (let i = 0; i < nextBlocks.length; i++) {
                const nb = nextBlocks[i];
                if (nb.status !== 'unscanned') {
                  const bk = classifyResponseBucket(nb.status, nb.responseTimeMs);
                  nextBuckets[bk] = nextBuckets[bk] + 1;
                  nextSubProbes += nb.probeSampleCount ?? 1;
                  nextSectorsScanned +=
                    nb.sectorsSwept ??
                    Math.min(
                      resolveMediaScanChunkSectors(reqDrive, reqMethodId, reqUsbPolicy),
                      Math.max(1, nb.endLba - nb.lba + 1)
                    );
                  if (nb.anomalyVerdict === 'confirmed') nextConfirmed++;
                  else if (nb.anomalyVerdict === 'transient_spike') nextTransient++;
                  else if (nb.anomalyVerdict === 'crc_mismatch') nextCrcMismatch++;
                  if (typeof nb.latencyJitterMs === 'number' && nb.latencyJitterMs > nextMaxJitter) {
                    nextMaxJitter = nb.latencyJitterMs;
                  }
                }
              }
              return {
                ...t,
                blocks: nextBlocks,
                buckets: nextBuckets,
                subProbesExecuted: nextSubProbes,
                confirmedAnomalyCount: nextConfirmed,
                transientSpikeCount: nextTransient,
                crcMismatchCount: nextCrcMismatch,
                maxJitterMs: Number(nextMaxJitter.toFixed(2)),
                sectorsScannedCount: nextSectorsScanned
              };
            })
          );
        } else if (activeDriveRef.current?.id === reqDriveId) {
          setIdleBlocks(prev => prev.map(b => (b.id === block.id ? patched : b)));
        }

        if (activeDriveRef.current?.id !== reqDriveId) return;
        setSelectedBlock(patched);

        const timestampStr = new Date().toLocaleTimeString('ko-KR', { hour12: false });
        const verdictText = result.anomalyVerdict ? ` [${result.anomalyVerdict}]` : '';
        const logStatus: ErrorLogItem['status'] =
          result.status === 'bad'
            ? 'bad'
            : result.status === 'critical'
            ? 'critical'
            : result.status === 'slow'
            ? 'slow'
            : 'repaired';
        setErrorLogs(prev => [
          {
            id: `drill-${Date.now()}-${block.id}`,
            timestamp: timestampStr,
            blockIndex: block.id,
            lba: result.pinpointedLba ?? block.lba,
            status: logStatus,
            latencyMs: result.latencyMs,
            errorCode:
              result.errorCode ||
              (result.status === 'good' || result.status === 'normal' ? 'DRILL_OK' : 'DRILL_ALERT'),
            description: `블록 #${block.id} 정밀 드릴다운 재검사 (${result.probeSampleCount}점 · 재시도 ${result.retryAttempts}회): ${result.status.toUpperCase()} (${result.latencyMs >= 0 ? `${result.latencyMs}ms, 지터 ${result.latencyJitterMs}ms` : 'ERR'})${verdictText}${result.pinpointNote ? ` · ${result.pinpointNote}` : ''}`,
            methodContext: 'On-Demand Precision Drilldown'
          },
          ...prev.slice(0, 199)
        ]);
      } catch (err: unknown) {
        if (isMountedRef.current && activeDriveRef.current?.id === reqDriveId) {
          const errMsg = err instanceof Error ? err.message : String(err);
          setErrorLogs(prev => [
            {
              id: `drill-err-${Date.now()}-${block.id}`,
              timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
              blockIndex: block.id,
              lba: block.lba,
              status: 'bad',
              latencyMs: -1,
              errorCode: 'DRILL_ERROR',
              description: `블록 #${block.id} 정밀 드릴다운 재검사 실패: ${errMsg}`,
              methodContext: 'On-Demand Precision Drilldown'
            },
            ...prev.slice(0, 199)
          ]);
        }
      } finally {
        if (isMountedRef.current) {
          setIsReprobingBlockId(null);
        }
      }
    },
    [activeDrive, activeDriveRef, activeTask, selectedMethodId, selectedTestType, activeUsbPolicy, isReprobingBlockId]
  );

  const handlePauseTask = useCallback(
    (taskId: string) => {
      scanTrackersRef.current.get(taskId)?.setPaused(true);
      setTasks(prev =>
        prev.map(t => {
          if (t.id === taskId && t.status === 'running') {
            const paused = { ...t, status: 'paused' as const };
            if (paused.completedSteps > 0) {
              const cp = buildCheckpointFromTask(paused);
              saveScanCheckpoint(cp);
              if (activeDriveRef.current?.id === paused.driveId) {
                setResumableCheckpoint(cp);
              }
            }
            return paused;
          }
          return t;
        })
      );
    },
    [activeDriveRef]
  );

  const handleResumeTask = useCallback((taskId: string) => {
    scanTrackersRef.current.get(taskId)?.setPaused(false);
    setTasks(prev => {
      const target = prev.find(t => t.id === taskId);
      if (!target) return prev;
      const driveBusy = prev.some(t => t.id !== taskId && t.driveId === target.driveId && t.status === 'running');
      return prev.map(t => (t.id === taskId ? { ...t, status: driveBusy ? 'queued' : 'running' } : t));
    });
  }, []);

  const handleStopTask = useCallback(
    (taskId: string) => {
      abortedTaskIdsRef.current.add(taskId);
      scanTrackersRef.current.delete(taskId);
      const target = tasksRef.current.find(t => t.id === taskId);
      if (target) {
        clearScanCheckpoint(target.driveId);
        if (activeDriveRef.current?.id === target.driveId) {
          setResumableCheckpoint(null);
        }
      }
      setTasks(prev =>
        prev.map(t =>
          t.id === taskId && (t.status === 'running' || t.status === 'paused' || t.status === 'queued')
            ? { ...t, status: 'aborted', finishedAt: Date.now() }
            : t
        )
      );
    },
    [activeDriveRef]
  );

  const handleRemoveTask = useCallback((taskId: string) => {
    scanTrackersRef.current.delete(taskId);
    setTasks(prev => prev.filter(t => t.id !== taskId));
    if (activeTaskIdRef.current === taskId) {
      setActiveTaskId(null);
    }
  }, []);

  const handleClearFinishedTasks = useCallback(() => {
    setTasks(prev => prev.filter(t => t.status !== 'completed' && t.status !== 'aborted'));
  }, []);

  const handleStartScan = useCallback(() => {
    const task = activeTask;
    if (task && task.status === 'paused') {
      handleResumeTask(task.id);
      return;
    }
    createAndEnqueueTask(true);
  }, [activeTask, createAndEnqueueTask, handleResumeTask]);

  const handlePauseScan = useCallback(() => {
    if (activeTask) handlePauseTask(activeTask.id);
  }, [activeTask, handlePauseTask]);

  const handleResumeScan = useCallback(() => {
    if (activeTask) handleResumeTask(activeTask.id);
  }, [activeTask, handleResumeTask]);

  const handleStopScan = useCallback(() => {
    if (activeTask) handleStopTask(activeTask.id);
  }, [activeTask, handleStopTask]);

  const handleResumeFromCheckpoint = useCallback(() => {
    if (!activeDrive || !resumableCheckpoint) return;
    const restoredTask = restoreTaskFromCheckpoint(activeDrive, resumableCheckpoint, scanSpeedMultiplier, true);
    getOrCreateTaskTracker(restoredTask, activeDrive.hardwareSpecs?.logicalSectorSize ?? 512);
    setSelectedMethodId(restoredTask.methodId);
    setSelectedTestType(restoredTask.testType);
    setScanMode(restoredTask.scanMode);
    if (restoredTask.precisionOptions) {
      setSurfacePrecisionOptions(restoredTask.precisionOptions);
    }
    if (
      restoredTask.blocks.length > 0 &&
      (SURFACE_RESOLUTION_OPTIONS as readonly number[]).includes(restoredTask.blocks.length)
    ) {
      setScanBlockCount(restoredTask.blocks.length);
    }
    if (restoredTask.customLbaStart !== undefined || restoredTask.customLbaEnd !== undefined) {
      const maxLba = Math.max(0, (activeDrive.totalSectors || 1) - 1);
      setLbaRangeMode('lba');
      setCustomLbaStart(restoredTask.customLbaStart ?? 0);
      setCustomLbaEnd(restoredTask.customLbaEnd ?? maxLba);
      setRangeStartPct(0);
      setRangeEndPct(100);
    } else {
      setLbaRangeMode('percent');
      setRangeStartPct(Math.round((restoredTask.startBlock / Math.max(1, restoredTask.blocks.length - 1)) * 100));
      setRangeEndPct(Math.round((restoredTask.endBlock / Math.max(1, restoredTask.blocks.length - 1)) * 100));
    }
    setActiveTaskId(restoredTask.id);
    setResumableCheckpoint(null);
    setTasks(prev => [restoredTask, ...prev.filter(t => t.driveId !== activeDrive.id || t.status === 'completed')]);
  }, [activeDrive, getOrCreateTaskTracker, resumableCheckpoint, scanSpeedMultiplier]);

  const handleDiscardCheckpoint = useCallback(() => {
    if (!activeDrive) return;
    clearScanCheckpoint(activeDrive.id);
    setResumableCheckpoint(null);
  }, [activeDrive]);

  const handleResetScan = useCallback(() => {
    const driveIdToReset = activeDrive?.id;
    const taskToResetId = activeTask?.id;
    if (activeTask && (activeTask.status === 'running' || activeTask.status === 'paused' || activeTask.status === 'queued')) {
      handleStopTask(activeTask.id);
    }
    if (driveIdToReset) {
      clearScanCheckpoint(driveIdToReset);
      setResumableCheckpoint(null);
      setTasks(prev =>
        prev.filter(
          t =>
            !(
              t.driveId === driveIdToReset &&
              (t.id === taskToResetId || t.status === 'aborted' || t.status === 'completed' || t.status === 'paused')
            )
        )
      );
    }
    setActiveTaskId(null);
    setActiveBucketFilter(null);
    setQueuedRepairBlockIds([]);
    setLatestBadLba(undefined);
    emittedDegradationKeysRef.current.clear();
    if (activeDrive) {
      initDriveBlocks(activeDrive);
    } else {
      setIdleBlocks([]);
    }
    setErrorLogs([]);
    setAlertBannerVisible(false);
  }, [activeDrive, activeTask, handleStopTask, initDriveBlocks]);

  const handleSelectBucket = useCallback((bucket: BucketKey | null) => {
    setActiveBucketFilter(bucket);
    if (!bucket) return;
    const match = blocksRef.current.find(b => {
      if (b.status === 'unscanned') return false;
      return classifyResponseBucket(b.status, b.responseTimeMs) === bucket;
    });
    if (match) {
      setSelectedBlock(match);
    }
  }, []);

  const syncTaskForDriveChange = useCallback(
    (driveId: string, nextDrive?: DiskDrive) => {
      setQueuedRepairBlockIds([]);
      if (nextDrive) {
        setSelectedMethodId(getDefaultMethodForDrive(nextDrive));
      }
      const existingTaskForDrive =
        tasksRef.current.find(t => t.driveId === driveId && t.status === 'running') ||
        tasksRef.current.find(t => t.driveId === driveId);
      setActiveTaskId(existingTaskForDrive ? existingTaskForDrive.id : null);
      setActiveBucketFilter(null);
    },
    []
  );

  return {
    surfacePrecisionOptions,
    setSurfacePrecisionOptions,
    scanBlockCount,
    setScanBlockCount,
    applyPrecisionPreset,
    selectedMethodId,
    setSelectedMethodId,
    selectedTestType,
    setSelectedTestType,
    rangeStartPct,
    setRangeStartPct,
    rangeEndPct,
    setRangeEndPct,
    lbaRangeMode,
    setLbaRangeMode,
    customLbaStart,
    setCustomLbaStart,
    customLbaEnd,
    setCustomLbaEnd,
    isReprobingBlockId,
    activeBucketFilter,
    setActiveBucketFilter,
    blocks,
    selectedBlock,
    setSelectedBlock,
    queuedRepairBlockIds,
    setQueuedRepairBlockIds,
    tasks,
    tasksRef,
    activeTask,
    setActiveTaskId,
    scanMode,
    setScanMode,
    scanSpeedMultiplier,
    setScanSpeedMultiplier,
    errorLogs,
    setErrorLogs,
    alertBannerVisible,
    setAlertBannerVisible,
    latestBadLba,
    resumableCheckpoint,
    isAutoRepairMode,
    setIsAutoRepairMode,
    handleToggleAutoRepairMode,
    activeUsbPolicy,
    activeBlockIndex,
    scanStatus,
    elapsedSeconds,
    totalScanned,
    scannedPercentage,
    currentLba,
    goodCount,
    normalCount,
    slowCount,
    criticalCount,
    badCount,
    telemetry,
    effectiveLatencyThresholds,
    coverageEstimate,
    currentTemp,
    calculatedHealth,
    handleToggleRepairQueueBlock,
    handleBulkSelectRepairBlocks,
    handleClearRepairQueue,
    handleRepairSectors,
    handleDegradationWarning,
    createAndEnqueueTask,
    handleReprobeBlockPrecision,
    handlePauseTask,
    handleResumeTask,
    handleStopTask,
    handleRemoveTask,
    handleClearFinishedTasks,
    handleStartScan,
    handlePauseScan,
    handleResumeScan,
    handleStopScan,
    handleResumeFromCheckpoint,
    handleDiscardCheckpoint,
    handleResetScan,
    handleSelectBucket,
    syncTaskForDriveChange
  };
}
