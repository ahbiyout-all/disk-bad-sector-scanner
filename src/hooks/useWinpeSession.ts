import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppLocale, DiskDrive } from '../types';
import {
  getDriveIndexFromId,
  invokeTauriExecuteWinpePower,
  invokeTauriLaunchWinpeLiteUi,
  invokeTauriLaunchWinpeUtility,
  invokeTauriLoadWinpeInfDriver,
  invokeTauriSaveWinpeSessionLogs,
  NativeRuntimeEnvironment,
  probeTauriRuntimeEnvironment,
  summarizeWinpeEnvironment
} from '../utils/nativeDriveEngine';

export interface UseWinpeSessionOptions {
  runtimeEnv: NativeRuntimeEnvironment | null;
  setRuntimeEnv: (env: NativeRuntimeEnvironment) => void;
  activeDrive: DiskDrive | undefined;
  locale: AppLocale;
  isScanning: boolean;
}

export function useWinpeSession({
  runtimeEnv,
  setRuntimeEnv,
  activeDrive,
  locale,
  isScanning
}: UseWinpeSessionOptions) {
  const en = locale === 'en';
  const [winpeActionStatus, setWinpeActionStatus] = useState<{
    kind: 'info' | 'error';
    message: string;
  } | null>(null);
  const [winpePowerModalAction, setWinpePowerModalAction] = useState<'reboot' | 'shutdown' | null>(null);
  const [winpeBusy, setWinpeBusy] = useState<boolean>(false);

  const isScanningRef = useRef<boolean>(isScanning);
  isScanningRef.current = isScanning;
  const isMountedRef = useRef<boolean>(true);
  const powerInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const winpeSummary = useMemo(() => {
    if (!runtimeEnv?.isWinPE) return null;
    const excludedIdx = activeDrive ? getDriveIndexFromId(activeDrive) : null;
    return summarizeWinpeEnvironment(runtimeEnv, excludedIdx);
  }, [runtimeEnv, activeDrive]);

  const handleRefreshWinpeEnv = useCallback(async () => {
    setWinpeBusy(true);
    try {
      const refreshed = await probeTauriRuntimeEnvironment(true);
      if (refreshed) {
        setRuntimeEnv(refreshed);
        setWinpeActionStatus({
          kind: 'info',
          message: en
            ? 'WinPE environment telemetry refreshed.'
            : 'WinPE 시스템 및 볼륨 상태를 새로고침했습니다.'
        });
      }
    } catch (e) {
      setWinpeActionStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e)
      });
    } finally {
      setWinpeBusy(false);
    }
  }, [en, setRuntimeEnv]);

  const handleLaunchWinpeTool = useCallback(async (tool: 'cmd' | 'diskpart') => {
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriLaunchWinpeUtility(tool);
      setWinpeActionStatus({ kind: 'info', message: msg });
    } catch (e) {
      setWinpeActionStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e)
      });
    } finally {
      setWinpeBusy(false);
    }
  }, []);

  const handleCopyWinpeOutputPath = useCallback(
    async (targetPath: string) => {
      try {
        await navigator.clipboard.writeText(targetPath);
        setWinpeActionStatus({
          kind: 'info',
          message: en
            ? `Copied safe output path: ${targetPath}`
            : `권장 복구 저장 경로를 복사했습니다: ${targetPath}`
        });
      } catch {
        setWinpeActionStatus({
          kind: 'info',
          message: en ? `Safe output path: ${targetPath}` : `권장 복구 저장 경로: ${targetPath}`
        });
      }
    },
    [en]
  );

  const handleConfirmWinpePower = useCallback(async () => {
    if (!winpePowerModalAction || powerInFlightRef.current) return;
    powerInFlightRef.current = true;
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriExecuteWinpePower(winpePowerModalAction);
      if (!isMountedRef.current) return;
      setWinpeActionStatus({ kind: 'info', message: msg });
      setWinpePowerModalAction(null);
    } catch (e) {
      if (!isMountedRef.current) return;
      setWinpeActionStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e)
      });
      setWinpePowerModalAction(null);
    } finally {
      powerInFlightRef.current = false;
      if (isMountedRef.current) setWinpeBusy(false);
    }
  }, [winpePowerModalAction]);

  const handleLoadWinpeDriver = useCallback(async () => {
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriLoadWinpeInfDriver();
      const refreshed = await probeTauriRuntimeEnvironment(true);
      if (refreshed) {
        setRuntimeEnv(refreshed);
      }
      setWinpeActionStatus({ kind: 'info', message: msg });
    } catch (e) {
      setWinpeActionStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e)
      });
    } finally {
      setWinpeBusy(false);
    }
  }, [setRuntimeEnv]);

  const handleLaunchWinpeLite = useCallback(async () => {
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriLaunchWinpeLiteUi();
      setWinpeActionStatus({ kind: 'info', message: msg });
    } catch (e) {
      setWinpeActionStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e)
      });
    } finally {
      setWinpeBusy(false);
    }
  }, []);

  const handleSaveWinpeLogs = useCallback(async () => {
    setWinpeBusy(true);
    try {
      const d = activeDrive;
      const lines = [
        '======================================================================',
        '  Disk Bad Sector Scanner - WinPE Offline Session Diagnostic Log',
        '======================================================================',
        `Timestamp: ${new Date().toISOString()}`,
        `SystemDrive: ${runtimeEnv?.systemDrive || 'X:'} | Firmware: ${winpeSummary?.firmwareMode || 'Unknown'}`,
        `RAM Free/Total: ${winpeSummary?.ramFreeMb ?? 0} / ${winpeSummary?.ramTotalMb ?? 0} MB (${winpeSummary?.memoryLoadPct ?? 0}%)`,
        `X: Scratch Free/Total: ${winpeSummary?.xFreeMb ?? 0} / ${winpeSummary?.xTotalMb ?? 0} MB`,
        d
          ? `Active Drive: ${d.model} (SN: ${d.serialNumber || '-'}, Bus: ${d.interface || d.type}, Health: ${d.healthScore ?? '-'}%, Temp: ${d.temperatureC ?? '-'}C)`
          : 'Active Drive: None',
        `Mounted Volumes: ${(runtimeEnv?.volumes || []).map(v => `${v.letter}[${v.filesystem || 'RAW'}]`).join(', ') || 'None'}`
      ];
      const destDir = winpeSummary?.recommendedOutputRoot || null;
      const savedPath = await invokeTauriSaveWinpeSessionLogs({
        destDir,
        summaryText: lines.join('\r\n')
      });
      setWinpeActionStatus({
        kind: 'info',
        message: en
          ? `WinPE session log saved to USB: ${savedPath}`
          : `WinPE 세션 진단 로그 USB 저장 완료: ${savedPath}`
      });
    } catch (e) {
      setWinpeActionStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : String(e)
      });
    } finally {
      setWinpeBusy(false);
    }
  }, [activeDrive, runtimeEnv, winpeSummary, en]);

  // Idle-only WinPE volume hot-plug watcher (polls lightweight Win32 volume telemetry, zero SMART/disk I/O during scans)
  const winpeVolumeSig = (runtimeEnv?.volumes || []).map(v => v.letter).sort().join(',');
  useEffect(() => {
    if (!runtimeEnv?.isWinPE) return;
    let cancelled = false;
    let inFlight = false;
    let prevVolSig = winpeVolumeSig;
    const timer = window.setInterval(async () => {
      if (isScanningRef.current || inFlight) return;
      inFlight = true;
      try {
        const nextEnv = await probeTauriRuntimeEnvironment(true);
        if (cancelled || !nextEnv) return;
        const nextSig = (nextEnv.volumes || []).map(v => v.letter).sort().join(',');
        if (nextSig !== prevVolSig) {
          prevVolSig = nextSig;
          setRuntimeEnv(nextEnv);
          setWinpeActionStatus({
            kind: 'info',
            message: en
              ? `Storage volume change detected (${nextSig || 'none'}). Refresh drives if needed.`
              : `WinPE USB/볼륨 변경 감지됨 (${nextSig || '없음'}) — 안전 저장 경로가 자동 갱신되었습니다.`
          });
        }
      } finally {
        inFlight = false;
      }
    }, 6000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [runtimeEnv?.isWinPE, winpeVolumeSig, en, setRuntimeEnv]);

  return {
    winpeSummary,
    winpeActionStatus,
    setWinpeActionStatus,
    winpePowerModalAction,
    setWinpePowerModalAction,
    winpeBusy,
    handleRefreshWinpeEnv,
    handleLaunchWinpeTool,
    handleCopyWinpeOutputPath,
    handleConfirmWinpePower,
    handleLoadWinpeDriver,
    handleLaunchWinpeLite,
    handleSaveWinpeLogs
  };
}
