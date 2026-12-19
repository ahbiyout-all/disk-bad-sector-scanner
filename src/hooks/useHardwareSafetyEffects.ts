import type React from 'react';
import { useEffect, useRef } from 'react';
import { DiskDrive, ErrorLogItem, ScanTelemetry } from '../types';
import { soundManager } from '../utils/audio';
import { invokeTauriSyncTrayState } from '../utils/nativeDriveEngine';

export interface UseHardwareSafetyEffectsOptions {
  currentTemp: number | null;
  activeBlockIndex: number;
  currentLba: number;
  setErrorLogs: React.Dispatch<React.SetStateAction<ErrorLogItem[]>>;
  dispatchNotification: (title: string, body: string, severity?: 'info' | 'warning' | 'critical') => void;
  isNativeRuntime: boolean;
  isWinPE: boolean;
  drivesCount: number;
  activeDrive: DiskDrive | undefined;
  calculatedHealth: number | null;
  badCount: number;
  minimizeToTray: boolean;
  scanStatus: ScanTelemetry['status'];
}

export function useHardwareSafetyEffects({
  currentTemp,
  activeBlockIndex,
  currentLba,
  setErrorLogs,
  dispatchNotification,
  isNativeRuntime,
  isWinPE,
  drivesCount,
  activeDrive,
  calculatedHealth,
  badCount,
  minimizeToTray,
  scanStatus
}: UseHardwareSafetyEffectsOptions) {
  const notifiedOverheatRef = useRef<boolean>(false);

  useEffect(() => {
    if (currentTemp !== null && currentTemp > 60) {
      if (!notifiedOverheatRef.current) {
        notifiedOverheatRef.current = true;
        soundManager.playWarningTone();
        const newLog: ErrorLogItem = {
          id: `overheat-log-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
          blockIndex: activeBlockIndex >= 0 ? activeBlockIndex : 0,
          lba: currentLba,
          status: 'critical',
          latencyMs: 0,
          errorCode: 'OVERHEAT_ALERT',
          description: `[과열 경고] 현재 저장장치 온도가 ${currentTemp.toFixed(1)}°C에 도달하여 안전 임계치(60.0°C)를 초과했습니다.`,
          methodContext: 'Hardware Thermal Monitor'
        };
        setErrorLogs(prev => [newLog, ...prev].slice(0, 200));
        dispatchNotification(
          '디스크 과열 위험 경고',
          `현재 드라이브 온도가 ${currentTemp.toFixed(1)}°C입니다. 즉각적인 쿨링 또는 작업 중단을 권장합니다.`
        );
      }
    } else {
      notifiedOverheatRef.current = false;
    }
  }, [currentTemp, activeBlockIndex, currentLba, setErrorLogs, dispatchNotification]);

  const lastTraySyncRef = useRef<{ payloadKey: string; syncedAt: number }>({
    payloadKey: '',
    syncedAt: 0
  });
  const roundedTrayTemp = currentTemp !== null ? Math.round(currentTemp) : null;

  useEffect(() => {
    if (!isNativeRuntime || isWinPE) return;
    const activeSummary = activeDrive
      ? `${activeDrive.model} (${calculatedHealth !== null ? `${calculatedHealth}%` : 'N/A'}, ${roundedTrayTemp !== null ? `${roundedTrayTemp}°C` : 'N/A'}, BAD:${badCount})`
      : 'No drive selected';
    const tooltip = `Disk Bad Sector Scanner · ${drivesCount} Drives · ${activeSummary}`;
    const payloadKey = `${tooltip}|${minimizeToTray}`;
    const now = Date.now();
    if (
      lastTraySyncRef.current.payloadKey === payloadKey ||
      (scanStatus === 'scanning' && now - lastTraySyncRef.current.syncedAt < 2000)
    ) {
      return;
    }
    lastTraySyncRef.current = { payloadKey, syncedAt: now };
    void invokeTauriSyncTrayState(tooltip, minimizeToTray);
  }, [
    isNativeRuntime,
    isWinPE,
    drivesCount,
    activeDrive,
    calculatedHealth,
    roundedTrayTemp,
    badCount,
    minimizeToTray,
    scanStatus
  ]);
}
