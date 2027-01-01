import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DiskDrive,
  PartitionEntryRecord,
  SmartSelfTestState,
  SmartSelfTestType,
  ThermalHistoryPoint
} from '../types';
import {
  detectNativeBridgeAvailable,
  invokeTauriEjectPhysicalDrive,
  isNativeHardwareRuntime,
  isSystemOrBootDrive,
  isTauriDesktopRuntime,
  NativeRuntimeEnvironment,
  probeTauriRuntimeEnvironment,
  queryTauriPollTemperatures,
  queryTauriRawSectorBytes,
  queryTauriRunSmartSelfTest,
  queryTauriSmartSelfTestStatus,
  rescanAllDrives
} from '../utils/nativeDriveEngine';
import {
  createAndMountBadSectorDemoDrive,
  createAndMountOpfsDiagnosticDrive,
  exportMountedBrowserImageBlob,
  isBrowserMountedDrive,
  mountBrowserImageFile
} from '../utils/browserImageMount';
import { parsePartitionTableFromRawBytes } from '../utils/partitionParser';
import { triggerBlobDownload } from '../utils/realRecoveryEngine';

export interface BridgeDiagnosticsState {
  tauriAvailable: boolean;
  bridgeReachable: boolean;
  bridgeElevated: boolean;
  checkedAt: number | null;
  checking: boolean;
}

export interface UseHardwareDrivesOptions {
  dispatchNotification: (title: string, body: string, severity?: 'info' | 'warning' | 'critical') => void;
  onDriveAutoSelected?: (drive: DiskDrive) => void;
  onSmartLogRefreshNeeded?: () => void;
}

export function useHardwareDrives({
  dispatchNotification,
  onDriveAutoSelected,
  onSmartLogRefreshNeeded
}: UseHardwareDrivesOptions) {
  const [drives, setDrives] = useState<DiskDrive[]>([]);
  const [selectedDriveId, setSelectedDriveId] = useState<string>('');
  const [isInitialProbing, setIsInitialProbing] = useState<boolean>(true);
  const [isRescanningDrives, setIsRescanningDrives] = useState<boolean>(false);
  const [usbPolicyOverrides, setUsbPolicyOverrides] = useState<Record<string, string>>({});
  const [bridgeDiagnostics, setBridgeDiagnostics] = useState<BridgeDiagnosticsState>(() => ({
    tauriAvailable: isTauriDesktopRuntime(),
    bridgeReachable: false,
    bridgeElevated: false,
    checkedAt: null,
    checking: true
  }));
  const [runtimeEnv, setRuntimeEnv] = useState<NativeRuntimeEnvironment | null>(null);
  const [isNativeRuntime, setIsNativeRuntime] = useState<boolean>(() => isNativeHardwareRuntime());
  const [isThermalPolling, setIsThermalPolling] = useState<boolean>(() => isNativeHardwareRuntime());
  const [thermalHistoryByDrive, setThermalHistoryByDrive] = useState<Record<string, ThermalHistoryPoint[]>>({});
  const [smartSelfTestByDrive, setSmartSelfTestByDrive] = useState<Record<string, SmartSelfTestState>>({});
  const [detectedPartitions, setDetectedPartitions] = useState<PartitionEntryRecord[]>([]);
  const [isProbingPartitions, setIsProbingPartitions] = useState<boolean>(false);
  const [isMountingImage, setIsMountingImage] = useState<boolean>(false);

  const localImageInputRef = useRef<HTMLInputElement | null>(null);
  const userUnmountedDiagnosticRef = useRef<boolean>(false);
  const selectedDriveIdRef = useRef<string>(selectedDriveId);
  selectedDriveIdRef.current = selectedDriveId;
  const drivesRef = useRef<DiskDrive[]>(drives);
  drivesRef.current = drives;
  const engineCheckPromiseRef = useRef<Promise<DiskDrive[]> | null>(null);
  const onDriveAutoSelectedRef = useRef(onDriveAutoSelected);
  onDriveAutoSelectedRef.current = onDriveAutoSelected;
  const onSmartLogRefreshNeededRef = useRef(onSmartLogRefreshNeeded);
  onSmartLogRefreshNeededRef.current = onSmartLogRefreshNeeded;
  const isMountedRef = useRef<boolean>(true);
  const thermalPollInFlightRef = useRef<boolean>(false);
  const partitionProbeSeqRef = useRef<number>(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const activeDrive: DiskDrive | undefined =
    drives.find(d => d.id === selectedDriveId) || drives[0];
  const activeDriveRef = useRef<DiskDrive | undefined>(activeDrive);
  activeDriveRef.current = activeDrive;

  const checkNativeEngineConnection = useCallback(async (forceRefresh = false): Promise<DiskDrive[]> => {
    if (!forceRefresh && engineCheckPromiseRef.current) {
      return engineCheckPromiseRef.current;
    }

    const run = (async (): Promise<DiskDrive[]> => {
      setBridgeDiagnostics(prev => ({ ...prev, checking: true }));
      try {
        const envInfo = await probeTauriRuntimeEnvironment(forceRefresh);
        if (envInfo) {
          setRuntimeEnv(envInfo);
        }
        const [discoveredDrives, bridgeOk] = await Promise.all([
          rescanAllDrives(drivesRef.current, forceRefresh),
          detectNativeBridgeAvailable(true)
        ]);
        const tauriOk = isTauriDesktopRuntime();

        let allDrives = discoveredDrives;
        if (
          allDrives.length === 0 &&
          !tauriOk &&
          !bridgeOk &&
          !userUnmountedDiagnosticRef.current
        ) {
          try {
            await createAndMountOpfsDiagnosticDrive();
            allDrives = await rescanAllDrives(drivesRef.current, true);
          } catch {
            // ignore OPFS auto-mount failure if storage is unavailable
          }
        }

        setDrives(allDrives);
        if (allDrives.length > 0) {
          const currentSelectedId = selectedDriveIdRef.current;
          const currentStillExists = allDrives.some(d => d.id === currentSelectedId);
          if (!currentStillExists) {
            setSelectedDriveId(allDrives[0].id);
            onDriveAutoSelectedRef.current?.(allDrives[0]);
          }
        } else {
          setSelectedDriveId('');
        }

        const nativeActive =
          tauriOk ||
          isNativeHardwareRuntime() ||
          allDrives.some(d => d.id.startsWith('drive-tauri-physical-'));

        setIsNativeRuntime(nativeActive);
        setIsThermalPolling(nativeActive);

        setBridgeDiagnostics({
          tauriAvailable: tauriOk,
          bridgeReachable: bridgeOk,
          bridgeElevated: bridgeOk || nativeActive,
          checkedAt: Date.now(),
          checking: false
        });
        return allDrives;
      } catch {
        setBridgeDiagnostics({
          tauriAvailable: isTauriDesktopRuntime(),
          bridgeReachable: false,
          bridgeElevated: false,
          checkedAt: Date.now(),
          checking: false
        });
        return [] as DiskDrive[];
      } finally {
        setIsInitialProbing(false);
        engineCheckPromiseRef.current = null;
      }
    })();

    engineCheckPromiseRef.current = run;
    return run;
  }, []);

  const startupAutoRetryDoneRef = useRef<boolean>(false);

  // Probe Real Native OS Hardware Storage on Mount
  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;
    void checkNativeEngineConnection().then(initialDrives => {
      if (
        cancelled ||
        startupAutoRetryDoneRef.current ||
        !isTauriDesktopRuntime() ||
        initialDrives.length > 0
      ) {
        return;
      }
      startupAutoRetryDoneRef.current = true;
      retryTimer = window.setTimeout(() => {
        if (!cancelled) {
          void checkNativeEngineConnection(true);
        }
      }, 1200);
    });
    return () => {
      cancelled = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [checkNativeEngineConnection]);

  // Keep local 127.0.0.1 Win32 launcher HTTP server alive while the UI tab remains open
  useEffect(() => {
    if (!bridgeDiagnostics.bridgeReachable || typeof window === 'undefined') return;
    const host = window.location.hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') return;

    let stopped = false;
    const sendHeartbeat = () => {
      if (stopped) return;
      void fetch('/api/native/heartbeat', {
        cache: 'no-store',
        keepalive: true
      }).catch(() => {});
    };

    sendHeartbeat();
    const timerId = window.setInterval(sendHeartbeat, 15000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
        void checkNativeEngineConnection();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stopped = true;
      window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [bridgeDiagnostics.bridgeReachable, checkNativeEngineConnection]);

  const handleMountOpfsDiagnosticDrive = useCallback(async () => {
    userUnmountedDiagnosticRef.current = false;
    setIsMountingImage(true);
    try {
      const mounted = await createAndMountOpfsDiagnosticDrive();
      const updated = await checkNativeEngineConnection(true);
      setSelectedDriveId(mounted.id);
      onDriveAutoSelectedRef.current?.(mounted);
      dispatchNotification(
        '진단용 FAT32 디스크 이미지 마운트 완료',
        `${mounted.model} (${updated.length}개 장치 활성) — 표면 검사 및 복구 도구를 바로 실행할 수 있습니다.`
      );
    } catch (err) {
      console.error('Failed to mount OPFS diagnostic drive:', err);
      dispatchNotification(
        '진단용 디스크 이미지 마운트 실패',
        err instanceof Error ? err.message : String(err),
        'warning'
      );
    } finally {
      if (isMountedRef.current) setIsMountingImage(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleMountBadSectorDemoDrive = useCallback(async (): Promise<DiskDrive | null> => {
    userUnmountedDiagnosticRef.current = false;
    setIsMountingImage(true);
    try {
      const mounted = await createAndMountBadSectorDemoDrive();
      const updated = await checkNativeEngineConnection(true);
      drivesRef.current = updated;
      if (!isMountedRef.current) return null;
      setSelectedDriveId(mounted.id);
      onDriveAutoSelectedRef.current?.(mounted);
      dispatchNotification(
        '배드섹터 체험용 데모 볼륨 마운트 완료',
        `${mounted.model} — 지연·위험·배드섹터 시뮬레이션 구간이 포함된 가상 이미지로, 실제 디스크와는 무관합니다.`
      );
      return mounted;
    } catch (err) {
      console.error('Failed to mount bad-sector demo drive:', err);
      dispatchNotification(
        '데모 볼륨 마운트 실패',
        err instanceof Error ? err.message : String(err),
        'warning'
      );
      return null;
    } finally {
      if (isMountedRef.current) setIsMountingImage(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleMountLocalImageFile = useCallback(async (file: File) => {
    setIsMountingImage(true);
    try {
      const mounted = await mountBrowserImageFile(file, {
        sectorSize: 512,
        persistToOpfs: file.size <= 32 * 1024 * 1024
      });
      await checkNativeEngineConnection(true);
      if (!isMountedRef.current) return;
      setSelectedDriveId(mounted.id);
      onDriveAutoSelectedRef.current?.(mounted);
      dispatchNotification(
        '로컬 디스크 이미지 마운트 완료',
        `${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB) 장치가 연결되었습니다.`
      );
    } catch (err) {
      console.error('Failed to mount local image file:', err);
      dispatchNotification(
        '로컬 디스크 이미지 마운트 실패',
        err instanceof Error ? err.message : String(err),
        'warning'
      );
    } finally {
      if (isMountedRef.current) setIsMountingImage(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleExportActiveBrowserImage = useCallback(async () => {
    if (!activeDrive || !isBrowserMountedDrive(activeDrive)) return;
    const exported = await exportMountedBrowserImageBlob(activeDrive.id);
    if (exported) {
      triggerBlobDownload(exported.blob, exported.fileName);
    } else {
      dispatchNotification(
        '이미지 내보내기 불가',
        '가상 RAID 드라이브 또는 수정된 압축 컨테이너(.vhd/.vhdx/.vmdk/.qcow2/.e01)는 원본 파일 내보내기를 지원하지 않습니다. 복구/복제(.img) 기능을 사용해 주세요.',
        'warning'
      );
    }
  }, [activeDrive, dispatchNotification]);

  const handleRescanDrives = useCallback(async () => {
    setIsRescanningDrives(true);
    try {
      const updated = await checkNativeEngineConnection(true);
      if (updated.length > 0) {
        dispatchNotification(
          '디스크 장치 재검색 완료',
          `스토리지 장치 ${updated.length}대가 진단 엔진에 인식되었습니다.`
        );
      }
    } catch (err) {
      console.error('Error rescanning drives:', err);
    } finally {
      setIsRescanningDrives(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleEjectDrive = useCallback(
    async (ejectDriveId: string): Promise<{ success: boolean; message: string }> => {
      const targetDrive = drivesRef.current.find(d => d.id === ejectDriveId);
      if (!targetDrive) {
        return { success: false, message: '대상 드라이브를 찾을 수 없습니다.' };
      }
      if (isSystemOrBootDrive(targetDrive)) {
        return {
          success: false,
          message: 'OS 시스템/부트 드라이브(C: 또는 PhysicalDrive0)는 안전상 분리할 수 없습니다.'
        };
      }
      const res = await invokeTauriEjectPhysicalDrive(targetDrive);
      if (!res.success) {
        return { success: false, message: res.message };
      }
      if (ejectDriveId === 'drive-browser-image-opfs-diagnostic-8mb') {
        userUnmountedDiagnosticRef.current = true;
      }
      const remaining = drivesRef.current.filter(d => d.id !== ejectDriveId);
      setDrives(remaining);
      if (selectedDriveIdRef.current === ejectDriveId) {
        setSelectedDriveId(remaining[0]?.id ?? '');
      }
      return { success: true, message: res.message };
    },
    []
  );

  // Detect real MBR/GPT partition LBA boundaries for 1-click targeted scanning
  const handleDetectPartitionBounds = useCallback(async () => {
    const target = activeDriveRef.current;
    if (!target) return;
    const reqSeq = ++partitionProbeSeqRef.current;
    setIsProbingPartitions(true);
    try {
      const raw = await queryTauriRawSectorBytes(target, 0, 34);
      if (
        !isMountedRef.current ||
        reqSeq !== partitionProbeSeqRef.current ||
        activeDriveRef.current?.id !== target.id
      ) {
        return;
      }
      if (raw.supported && raw.bytes.length >= 512) {
        const parsed = parsePartitionTableFromRawBytes(Array.from(raw.bytes), raw.sectorSize);
        setDetectedPartitions(parsed.entries.filter(p => p.sectorCount > 0));
      } else {
        setDetectedPartitions([]);
      }
    } catch {
      if (
        isMountedRef.current &&
        reqSeq === partitionProbeSeqRef.current &&
        activeDriveRef.current?.id === target.id
      ) {
        setDetectedPartitions([]);
      }
    } finally {
      if (isMountedRef.current && reqSeq === partitionProbeSeqRef.current) {
        setIsProbingPartitions(false);
      }
    }
  }, []);

  // Poll OS Physical Drive Temperatures every 4s in Tauri Desktop runtime
  const handlePollTemperatures = useCallback(async () => {
    if (!isNativeRuntime || thermalPollInFlightRef.current) return;
    thermalPollInFlightRef.current = true;
    try {
      const knownIndices = drivesRef.current
        .filter(d => d.id.startsWith('drive-tauri-physical-'))
        .map(d => parseInt(d.id.replace('drive-tauri-physical-', ''), 10))
        .filter(n => Number.isFinite(n) && n >= 0);
      const readings = await queryTauriPollTemperatures(
        knownIndices.length > 0 ? knownIndices : undefined
      );
      if (!isMountedRef.current || readings.length === 0) return;

      const now = Date.now();
      const label = new Date(now).toLocaleTimeString('ko-KR', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });

      setDrives(prev => {
        let mutated = false;
        const next = prev.map(d => {
          if (!d.id.startsWith('drive-tauri-physical-')) return d;
          const idx = parseInt(d.id.replace('drive-tauri-physical-', ''), 10);
          const hit = readings.find(r => r.driveIndex === idx);
          if (
            !hit ||
            hit.temperatureC === null ||
            (hit.temperatureC === d.temperatureC &&
              (!d.hardwareSpecs || d.hardwareSpecs.currentTempC === hit.temperatureC))
          ) {
            return d;
          }
          mutated = true;
          return {
            ...d,
            temperatureC: hit.temperatureC,
            hardwareSpecs: d.hardwareSpecs
              ? { ...d.hardwareSpecs, currentTempC: hit.temperatureC }
              : d.hardwareSpecs
          };
        });
        return mutated ? next : prev;
      });

      setThermalHistoryByDrive(prev => {
        const next = { ...prev };
        for (const r of readings) {
          if (r.temperatureC === null) continue;
          const dId = `drive-tauri-physical-${r.driveIndex}`;
          const existing = next[dId] || [];
          next[dId] = [
            ...existing.slice(-59),
            { timestamp: now, label, temperatureC: r.temperatureC }
          ];
        }
        return next;
      });
    } catch (err) {
      console.error('Temperature poll failed:', err);
    } finally {
      thermalPollInFlightRef.current = false;
    }
  }, [isNativeRuntime]);

  useEffect(() => {
    if (!isNativeRuntime || !isThermalPolling) return;
    void handlePollTemperatures();
    const timer = setInterval(() => {
      void handlePollTemperatures();
    }, 4000);
    return () => clearInterval(timer);
  }, [isNativeRuntime, isThermalPolling, handlePollTemperatures]);

  // S.M.A.R.T. Self-Test Runner & Polling
  const smartSelfTestByDriveRef = useRef(smartSelfTestByDrive);
  smartSelfTestByDriveRef.current = smartSelfTestByDrive;
  const smartSelfTestPollInFlightRef = useRef<Set<string>>(new Set());

  const handlePollSmartSelfTest = useCallback(async (targetDriveId?: string) => {
    const driveIdToPoll = targetDriveId || activeDriveRef.current?.id;
    if (!driveIdToPoll || !driveIdToPoll.startsWith('drive-tauri-physical-')) return;
    if (smartSelfTestPollInFlightRef.current.has(driveIdToPoll)) return;
    const driveIndex = parseInt(driveIdToPoll.replace('drive-tauri-physical-', ''), 10);
    if (!Number.isFinite(driveIndex) || driveIndex < 0) return;

    const prevEntry = smartSelfTestByDriveRef.current[driveIdToPoll];
    const existingType = prevEntry?.testType || null;
    smartSelfTestPollInFlightRef.current.add(driveIdToPoll);
    try {
      const status = await queryTauriSmartSelfTestStatus(driveIndex, driveIdToPoll, existingType);
      setSmartSelfTestByDrive(prev => ({
        ...prev,
        [driveIdToPoll]: status
      }));
      if (
        prevEntry?.status === 'running' &&
        (status.status === 'completed' || status.status === 'aborted')
      ) {
        onSmartLogRefreshNeededRef.current?.();
      }
    } catch (err) {
      console.error('S.M.A.R.T. self-test poll failed:', err);
    } finally {
      smartSelfTestPollInFlightRef.current.delete(driveIdToPoll);
    }
  }, []);

  const handleRunSmartSelfTest = useCallback(
    async (testType: SmartSelfTestType | 'abort') => {
      const target = activeDriveRef.current;
      if (!target || !target.id.startsWith('drive-tauri-physical-')) return;
      const driveIndex = parseInt(target.id.replace('drive-tauri-physical-', ''), 10);
      if (!Number.isFinite(driveIndex) || driveIndex < 0) return;

      try {
        const res = await queryTauriRunSmartSelfTest(driveIndex, testType);

        setSmartSelfTestByDrive(prev => ({
          ...prev,
          [target.id]: {
            driveId: target.id,
            supported: res.supported,
            status: !res.supported
              ? 'unsupported'
              : testType === 'abort'
              ? 'aborted'
              : res.accepted
              ? 'running'
              : 'idle',
            testType: testType === 'abort' ? null : testType,
            progressPct: testType === 'abort' ? 0 : 5,
            executionCode: res.executionCode ?? null,
            statusText: res.statusText,
            startedAt: Date.now(),
            lastUpdatedAt: Date.now()
          }
        }));

        if (res.accepted && testType !== 'abort') {
          void handlePollSmartSelfTest(target.id);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setSmartSelfTestByDrive(prev => ({
          ...prev,
          [target.id]: {
            driveId: target.id,
            supported: true,
            status: 'idle',
            testType: null,
            progressPct: 0,
            executionCode: null,
            statusText: `자가진단 요청 실패: ${message}`,
            startedAt: prev[target.id]?.startedAt ?? null,
            lastUpdatedAt: Date.now()
          }
        }));
      }
    },
    [handlePollSmartSelfTest]
  );

  const hasRunningSmartSelfTest = (
    Object.values(smartSelfTestByDrive) as SmartSelfTestState[]
  ).some(s => s.status === 'running');

  useEffect(() => {
    if (!hasRunningSmartSelfTest) return;
    const timer = setInterval(() => {
      const runningEntries = (
        Object.values(smartSelfTestByDriveRef.current) as SmartSelfTestState[]
      ).filter(s => s.status === 'running');
      for (const entry of runningEntries) {
        void handlePollSmartSelfTest(entry.driveId);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [hasRunningSmartSelfTest, handlePollSmartSelfTest]);

  const handleTriggerLocalImagePicker = useCallback(() => {
    localImageInputRef.current?.click();
  }, []);

  const isBrowserSimulatorMode =
    !isNativeRuntime && !bridgeDiagnostics.tauriAvailable && !bridgeDiagnostics.bridgeReachable;

  return {
    drives,
    setDrives,
    drivesRef,
    selectedDriveId,
    setSelectedDriveId,
    activeDrive,
    activeDriveRef,
    isInitialProbing,
    isRescanningDrives,
    usbPolicyOverrides,
    setUsbPolicyOverrides,
    bridgeDiagnostics,
    runtimeEnv,
    setRuntimeEnv,
    isNativeRuntime,
    isBrowserSimulatorMode,
    isThermalPolling,
    setIsThermalPolling,
    thermalHistoryByDrive,
    smartSelfTestByDrive,
    detectedPartitions,
    setDetectedPartitions,
    isProbingPartitions,
    isMountingImage,
    localImageInputRef,
    checkNativeEngineConnection,
    handleMountOpfsDiagnosticDrive,
    handleMountBadSectorDemoDrive,
    handleMountLocalImageFile,
    handleExportActiveBrowserImage,
    handleTriggerLocalImagePicker,
    handleRescanDrives,
    handleEjectDrive,
    handleDetectPartitionBounds,
    handlePollTemperatures,
    handlePollSmartSelfTest,
    handleRunSmartSelfTest
  };
}
