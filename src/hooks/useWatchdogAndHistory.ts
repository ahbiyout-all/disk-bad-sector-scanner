import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CustomSmartThresholdRule,
  DiagnosticTask,
  DiskDrive,
  ErrorLogItem,
  SavedScanRecord,
  SmartHistorySnapshot,
  SmartThresholdComparison,
  SurfaceTestType,
  WatchdogBaselineSnapshot,
  WatchdogRule,
  WatchdogTriggerEvent
} from '../types';
import { loadSmartHistorySnapshots, recordSmartSnapshotForDrive } from '../utils/smartHistoryStore';
import { loadCustomSmartThresholds, saveCustomSmartThresholds } from '../utils/smartThresholds';
import {
  loadUserSmartAliases,
  saveUserSmartAliases,
  UserSmartAliasRecord
} from '../utils/smartAttributeCatalog';
import {
  ForecastRiskThresholds,
  loadForecastRiskThresholds,
  normalizeForecastRiskThresholds,
  saveForecastRiskThresholds
} from '../utils/smartFailureForecast';
import {
  evaluateWatchdogRules,
  loadWatchdogBaselines,
  loadWatchdogEvents,
  loadWatchdogRules,
  saveWatchdogBaselines,
  saveWatchdogEvents,
  saveWatchdogRules
} from '../utils/watchdogEngine';
import { checkForGithubReleaseUpdate } from '../utils/updater';
import { ReleaseInfo } from '../config/projectInfo';
import { safeStorage } from '../utils/safeStorage';
import { soundManager } from '../utils/audio';

export interface UseWatchdogAndHistoryOptions {
  drives: DiskDrive[];
  drivesRef: React.MutableRefObject<DiskDrive[]>;
  tasksRef: React.MutableRefObject<DiagnosticTask[]>;
  createAndEnqueueTask: (
    startImmediately?: boolean,
    forcedTestType?: SurfaceTestType,
    options?: { overrideDriveId?: string; overrideScanMode?: 'quick' | 'full' }
  ) => void;
  dispatchNotification: (title: string, body: string, severity?: 'info' | 'warning' | 'critical') => void;
  setErrorLogs: React.Dispatch<React.SetStateAction<ErrorLogItem[]>>;
  onOpenSmartThresholdsSettings: () => void;
}

export function useWatchdogAndHistory({
  drives,
  drivesRef,
  tasksRef,
  createAndEnqueueTask,
  dispatchNotification,
  setErrorLogs,
  onOpenSmartThresholdsSettings
}: UseWatchdogAndHistoryOptions) {
  const [scanRecords, setScanRecords] = useState<SavedScanRecord[]>(() => {
    const saved = safeStorage.getItem('disk_scan_records');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(r => r.id !== 'scan-baseline-seagate');
        }
      } catch {
        // parse error
      }
    }
    return [];
  });

  useEffect(() => {
    safeStorage.setItem('disk_scan_records', JSON.stringify(scanRecords));
  }, [scanRecords]);

  const [smartSnapshots, setSmartSnapshots] = useState<SmartHistorySnapshot[]>(() =>
    loadSmartHistorySnapshots()
  );

  useEffect(() => {
    if (drives.length === 0) return;
    setSmartSnapshots(prev => {
      let next = prev;
      for (const d of drives) {
        if (d.smartAttributes.length > 0) {
          next = recordSmartSnapshotForDrive(next, d, 'auto-poll');
        }
      }
      return next;
    });
  }, [drives]);

  const handleRecordSmartSnapshot = useCallback((drive: DiskDrive) => {
    setSmartSnapshots(prev => recordSmartSnapshotForDrive(prev, drive, 'manual'));
  }, []);

  const [customSmartThresholds, setCustomSmartThresholds] = useState<CustomSmartThresholdRule[]>(() =>
    loadCustomSmartThresholds()
  );
  const handleUpdateCustomSmartThresholds = useCallback((nextRules: CustomSmartThresholdRule[]) => {
    setCustomSmartThresholds(nextRules);
    saveCustomSmartThresholds(nextRules);
  }, []);

  const [forecastRiskThresholds, setForecastRiskThresholds] = useState<ForecastRiskThresholds>(() =>
    loadForecastRiskThresholds()
  );
  const handleUpdateForecastRiskThresholds = useCallback((next: ForecastRiskThresholds) => {
    const normalized = normalizeForecastRiskThresholds(next);
    setForecastRiskThresholds(normalized);
    saveForecastRiskThresholds(normalized);
  }, []);

  const [userSmartAliases, setUserSmartAliases] = useState<UserSmartAliasRecord[]>(() =>
    loadUserSmartAliases()
  );
  const handleUpdateUserSmartAliases = useCallback((nextAliases: UserSmartAliasRecord[]) => {
    setUserSmartAliases(nextAliases);
    saveUserSmartAliases(nextAliases);
  }, []);

  const handleLinkSmartThresholdRule = useCallback(
    (input: {
      attributeId: number;
      attributeName: string;
      comparisonMode: SmartThresholdComparison;
      warningThreshold: number | null;
      criticalThreshold: number | null;
      openSettings?: boolean;
    }) => {
      setCustomSmartThresholds(prev => {
        const existingIdx = prev.findIndex(r => r.attributeId === input.attributeId);
        let next: CustomSmartThresholdRule[];
        if (existingIdx >= 0) {
          next = prev.map((r, idx) =>
            idx === existingIdx
              ? { ...r, enabled: true, attributeName: input.attributeName || r.attributeName }
              : r
          );
        } else {
          next = [
            ...prev,
            {
              id: `smart-rule-custom-${input.attributeId}-${Date.now()}`,
              attributeId: input.attributeId,
              attributeName: input.attributeName,
              comparisonMode: input.comparisonMode,
              defaultWarning: input.warningThreshold,
              defaultCritical: input.criticalThreshold,
              warningThreshold: input.warningThreshold ?? 1,
              criticalThreshold: input.criticalThreshold ?? 10,
              enabled: true,
              isCustomAttribute: true
            }
          ];
        }
        saveCustomSmartThresholds(next);
        return next;
      });
      if (input.openSettings !== false) {
        onOpenSmartThresholdsSettings();
      }
    },
    [onOpenSmartThresholdsSettings]
  );

  // Background Watchdog Rules, SMART Baselines & Event Feed
  const [watchdogRules, setWatchdogRules] = useState<WatchdogRule[]>(() => loadWatchdogRules());
  const [watchdogBaselines, setWatchdogBaselines] = useState<Record<string, WatchdogBaselineSnapshot>>(() =>
    loadWatchdogBaselines()
  );
  const [watchdogEvents, setWatchdogEvents] = useState<WatchdogTriggerEvent[]>(() => loadWatchdogEvents());
  const watchdogRulesRef = useRef<WatchdogRule[]>(watchdogRules);
  watchdogRulesRef.current = watchdogRules;
  const watchdogBaselinesRef = useRef<Record<string, WatchdogBaselineSnapshot>>(watchdogBaselines);
  watchdogBaselinesRef.current = watchdogBaselines;

  const handleUpdateWatchdogRules = useCallback((nextRules: WatchdogRule[]) => {
    setWatchdogRules(nextRules);
    saveWatchdogRules(nextRules);
  }, []);

  const handleClearWatchdogEvents = useCallback(() => {
    setWatchdogEvents([]);
    saveWatchdogEvents([]);
  }, []);

  const runWatchdogEvaluation = useCallback(() => {
    const currentDrives = drivesRef.current;
    if (currentDrives.length === 0) return;

    const evalRes = evaluateWatchdogRules(
      currentDrives,
      watchdogRulesRef.current,
      watchdogBaselinesRef.current,
      Date.now()
    );

    if (evalRes.baselinesChanged) {
      setWatchdogBaselines(evalRes.updatedBaselines);
      saveWatchdogBaselines(evalRes.updatedBaselines);
    }

    if (evalRes.rulesChanged) {
      setWatchdogRules(evalRes.updatedRules);
      saveWatchdogRules(evalRes.updatedRules);
    }

    if (evalRes.triggeredEvents.length > 0) {
      setWatchdogEvents(prev => {
        const next = [...evalRes.triggeredEvents, ...prev].slice(0, 100);
        saveWatchdogEvents(next);
        return next;
      });

      const alertLogs: ErrorLogItem[] = evalRes.triggeredEvents.map(ev => ({
        id: `log-${ev.id}`,
        timestamp: new Date(ev.triggeredAt).toLocaleTimeString('ko-KR', { hour12: false }),
        blockIndex: 0,
        lba: 0,
        status: ev.severity === 'critical' ? 'critical' : 'slow',
        latencyMs: 0,
        errorCode: `WATCHDOG_${ev.metric.toUpperCase()}`,
        description: ev.message,
        methodContext: `Watchdog (${ev.ruleName})`
      }));
      setErrorLogs(prev => [...alertLogs, ...prev].slice(0, 200));

      const hasCritical = evalRes.triggeredEvents.some(e => e.severity === 'critical');
      if (hasCritical) {
        soundManager.playWarningTone();
      }

      const first = evalRes.triggeredEvents[0];
      dispatchNotification(
        `가디언 워치독: ${first.ruleName}`,
        first.message,
        hasCritical ? 'critical' : 'warning'
      );
    }

    for (const targetDriveId of evalRes.quickScanTargetDriveIds) {
      const alreadyQueuedOrRunning = tasksRef.current.some(
        t =>
          t.driveId === targetDriveId &&
          t.testType === 'verify' &&
          (t.status === 'running' || t.status === 'paused' || t.status === 'queued')
      );
      if (!alreadyQueuedOrRunning) {
        createAndEnqueueTask(true, 'verify', {
          overrideDriveId: targetDriveId,
          overrideScanMode: 'quick'
        });
      }
    }
  }, [createAndEnqueueTask, dispatchNotification, drivesRef, setErrorLogs, tasksRef]);

  const hasDrivesForWatchdog = drives.length > 0;
  useEffect(() => {
    if (!hasDrivesForWatchdog) return;
    runWatchdogEvaluation();
    const interval = setInterval(runWatchdogEvaluation, 60_000);
    return () => clearInterval(interval);
  }, [hasDrivesForWatchdog, runWatchdogEvaluation]);

  const enabledWatchdogRuleCount = useMemo(
    () => watchdogRules.filter(r => r.enabled).length,
    [watchdogRules]
  );

  // GitHub Release Update Checker
  const [updateRelease, setUpdateRelease] = useState<ReleaseInfo | null>(null);
  const [hasUpdate, setHasUpdate] = useState<boolean>(false);
  const [updateSource, setUpdateSource] = useState<'github-live' | 'error'>('error');
  const [updateErrorMessage, setUpdateErrorMessage] = useState<string | undefined>(undefined);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState<boolean>(false);

  const checkUpdates = useCallback(async (manual = false) => {
    try {
      const result = await checkForGithubReleaseUpdate();
      setUpdateRelease(result.release);
      setHasUpdate(result.hasUpdate);
      setUpdateSource(result.source);
      setUpdateErrorMessage(result.errorMessage);
      if (manual || result.hasUpdate) {
        setIsUpdateModalOpen(true);
      }
    } catch {
      setUpdateSource('error');
      setUpdateErrorMessage('업데이트 서버 연결 중 오류가 발생했습니다.');
      if (manual) {
        setIsUpdateModalOpen(true);
      }
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void checkUpdates(false);
    }, 1200);
    return () => clearTimeout(timer);
  }, [checkUpdates]);

  return {
    scanRecords,
    setScanRecords,
    smartSnapshots,
    handleRecordSmartSnapshot,
    customSmartThresholds,
    setCustomSmartThresholds,
    handleUpdateCustomSmartThresholds,
    forecastRiskThresholds,
    setForecastRiskThresholds,
    handleUpdateForecastRiskThresholds,
    userSmartAliases,
    setUserSmartAliases,
    handleUpdateUserSmartAliases,
    handleLinkSmartThresholdRule,
    watchdogRules,
    watchdogEvents,
    enabledWatchdogRuleCount,
    handleUpdateWatchdogRules,
    handleClearWatchdogEvents,
    runWatchdogEvaluation,
    updateRelease,
    hasUpdate,
    updateSource,
    updateErrorMessage,
    isUpdateModalOpen,
    setIsUpdateModalOpen,
    checkUpdates
  };
}
