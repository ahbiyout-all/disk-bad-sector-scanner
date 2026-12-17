import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense } from 'react';
import {
  AppLocale,
  CommandPaletteAction,
  DiskDrive,
  SectorBlock,
  ScanTelemetry,
  ErrorLogItem,
  SavedScanRecord,
  SpecializedScanMethodId,
  MainAppTab,
  RecoveryToolTab,
  RecoveryUiMode,
  HardwareToolTab,
  SettingsPanelTab,
  SurfaceScanCheckpoint,
  SurfaceTestType,
  DiagnosticTask,
  SmartSelfTestState,
  SmartSelfTestType,
  ThermalHistoryPoint,
  DiskHardwareSpecs,
  WatchdogRule,
  WatchdogBaselineSnapshot,
  WatchdogTriggerEvent,
  SmartHistorySnapshot,
  CustomSmartThresholdRule,
  SmartThresholdComparison,
  UsbSurfaceScanPolicy,
  SurfacePrecisionOptions,
  SurfaceScanPrecisionLevel,
  PartitionEntryRecord
} from './types';
import {
  generateBlocksForDrive,
  SURFACE_RESOLUTION_OPTIONS,
  resolveRecommendedBlockCount
} from './utils/drivePresets';
import { soundManager } from './utils/audio';
import { createScanRecordFromSession } from './utils/reportGenerator';
import {
  loadSmartHistorySnapshots,
  recordSmartSnapshotForDrive
} from './utils/smartHistoryStore';
import {
  loadCustomSmartThresholds,
  saveCustomSmartThresholds
} from './utils/smartThresholds';
import {
  loadUserSmartAliases,
  saveUserSmartAliases,
  UserSmartAliasRecord
} from './utils/smartAttributeCatalog';
import type { OptionsModalSubTab } from './components/OptionsModal';
import type { ExternalDeviceModalTab } from './components/ExternalDeviceModal';
import { resolveUsbSurfaceScanPolicy } from './utils/usbScanMatrix';
import { Sidebar } from './components/Sidebar';
import { Navbar } from './components/Navbar';
import { SectorGrid } from './components/SectorGrid';
import { TelemetryPanel } from './components/TelemetryPanel';
import { ErrorLogStream } from './components/ErrorLogStream';
import { HighRiskSectorClusterWidget } from './components/HighRiskSectorClusterWidget';
import { HealthSummaryDashboard } from './components/HealthSummaryDashboard';
import { HistoryAndComparison } from './components/HistoryAndComparison';
import { AlertBanner } from './components/AlertBanner';
import { ScanMethodSelector } from './components/ScanMethodSelector';
import { LatencyHistogramDashboard } from './components/LatencyHistogramDashboard';
import { ResponseBucketsBar, BucketKey } from './components/ResponseBucketsBar';
import { LbaGraphView } from './components/LbaGraphView';
import { TaskManagerPanel } from './components/TaskManagerPanel';
import { ThermalMonitorWidget } from './components/ThermalMonitorWidget';
import { UserRecoveryWizardModal } from './components/UserRecoveryWizardModal';

const ReportModal = React.lazy(() => import('./components/ReportModal').then(m => ({ default: m.ReportModal })));
const ExportModal = React.lazy(() => import('./components/ExportModal').then(m => ({ default: m.ExportModal })));
const UpdateModal = React.lazy(() => import('./components/UpdateModal').then(m => ({ default: m.UpdateModal })));
const ScanCompletionSummaryModal = React.lazy(() => import('./components/ScanCompletionSummaryModal').then(m => ({ default: m.ScanCompletionSummaryModal })));
const FleetOverviewDashboard = React.lazy(() => import('./components/FleetOverviewDashboard').then(m => ({ default: m.FleetOverviewDashboard })));
const CommandPaletteModal = React.lazy(() => import('./components/CommandPaletteModal').then(m => ({ default: m.CommandPaletteModal })));
const RecoveryWorkbench = React.lazy(() => import('./components/RecoveryWorkbench').then(m => ({ default: m.RecoveryWorkbench })));
const HardwareToolsWorkbench = React.lazy(() => import('./components/HardwareToolsWorkbench').then(m => ({ default: m.HardwareToolsWorkbench })));
const SettingsWorkbench = React.lazy(() => import('./components/SettingsWorkbench').then(m => ({ default: m.SettingsWorkbench })));

import { loadSavedLocale, saveLocale, t } from './utils/i18n';
import {
  buildCheckpointFromTask,
  clearScanCheckpoint,
  loadScanCheckpoint,
  restoreTaskFromCheckpoint,
  saveScanCheckpoint
} from './utils/scanCheckpoint';
import {
  evaluateWatchdogRules,
  loadWatchdogBaselines,
  loadWatchdogEvents,
  loadWatchdogRules,
  saveWatchdogBaselines,
  saveWatchdogEvents,
  saveWatchdogRules
} from './utils/watchdogEngine';
import { checkForGithubReleaseUpdate } from './utils/updater';
import { PROJECT_INFO, ReleaseInfo } from './config/projectInfo';
import { SCAN_METHOD_DEFINITIONS, getDefaultMethodForDrive } from './utils/scanProfiles';
import {
  executeRealZeroFillRepairBlock,
  rescanAllDrives,
  isTauriDesktopRuntime,
  isNativeHardwareRuntime,
  detectNativeBridgeAvailable,
  createEmptyResponseBuckets,
  classifyResponseBucket,
  buildScanBlockSequence,
  isSafeEraseTarget,
  executePrecisionBlockBatch,
  reprobeSingleBlockPrecision,
  estimateSurfaceCoverageMetrics,
  DEFAULT_SURFACE_PRECISION_OPTIONS,
  resolveEffectiveLatencyThresholds,
  queryTauriRawSectorBytes,
  queryTauriRunSmartSelfTest,
  queryTauriSmartSelfTestStatus,
  queryTauriPollTemperatures,
  invokeTauriEjectPhysicalDrive,
  invokeTauriSyncTrayState,
  invokeTauriNativeNotification,
  invokeTauriOpenRecoveryWizardWindow,
  invokeTauriCloseRecoveryWizardWindow,
  isSystemOrBootDrive,
  getDriveIndexFromId,
  resolveMediaScanChunkSectors,
  computeBatchWeightedThroughputMbSec,
  probeTauriRuntimeEnvironment,
  summarizeWinpeEnvironment,
  invokeTauriLaunchWinpeUtility,
  invokeTauriExecuteWinpePower,
  invokeTauriLoadWinpeInfDriver,
  invokeTauriLaunchWinpeLiteUi,
  invokeTauriSaveWinpeSessionLogs,
  NativeRuntimeEnvironment
} from './utils/nativeDriveEngine';
import { AdaptiveScanTracker } from './utils/scanSpeedAndEta';
import { parsePartitionTableFromRawBytes } from './utils/partitionParser';
import { calculateHardwareVitals } from './utils/hardwareTelemetry';
import { classifyFutureDriveStandards } from './utils/vendorDiagnostics';
import { safeStorage } from './utils/safeStorage';
import { DiskSentinelMigrationBundle, mergeScanRecords } from './utils/dataMigration';
import { ContiguousDegradationZone, PredictiveFailureReport, analyzePredictiveFailure } from './utils/predictiveFailureAnalysis';
import {
  createAndMountOpfsDiagnosticDrive,
  exportMountedBrowserImageBlob,
  isBrowserMountedDrive,
  mountBrowserImageFile
} from './utils/browserImageMount';
import { triggerBlobDownload } from './utils/realRecoveryEngine';
import type { WizardScenario } from './utils/scanResultDocument';
import {
  isEverydayWizardScenario,
  loadRecoveryReadOnlyLock,
  loadRecoveryUiMode,
  RECOVERY_READ_ONLY_LOCK_KEY,
  RECOVERY_UI_MODE_STORAGE_KEY,
  RECOVERY_WIZARD_LAUNCH_STORAGE_KEY,
  RecoveryWizardLaunchOptions,
  RecoveryWizardLaunchPayload,
  saveRecoveryReadOnlyLock,
  saveRecoveryUiMode
} from './utils/recoveryUiMode';
import {
  BookOpen,
  Building2,
  Sparkles,
  Usb,
  ArrowRight,
  ShieldAlert,
  Play,
  Layers,
  SlidersHorizontal,
  RefreshCw,
  Zap,
  RotateCcw,
  Wand2,
  Database,
  FolderOpen,
  Download,
  Activity,
  BarChart3,
  Cpu,
  Crosshair,
  Terminal,
  Power,
  HardDrive,
  Copy,
  AlertTriangle,
  X
} from 'lucide-react';

export default function App() {
  // Theme & Locale state
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    const saved = safeStorage.getItem('disk_scanner_dark_mode');
    if (saved !== null) return saved === 'true';
    return true; // Default to dark mode for diagnostic monitors
  });
  const [locale, setLocale] = useState<AppLocale>(() => loadSavedLocale());
  const en = locale === 'en';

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
  const handleChangeLocale = useCallback((nextLocale: AppLocale) => {
    setLocale(nextLocale);
    saveLocale(nextLocale);
  }, []);

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    safeStorage.setItem('disk_scanner_dark_mode', String(isDarkMode));
  }, [isDarkMode]);

  // Audio mute state
  const [isMuted, setIsMuted] = useState<boolean>(() => soundManager.getMuted());
  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    soundManager.setMuted(nextMuted);
  };

  // Browser Notification state
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'default';
  });

  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() => {
    const saved = safeStorage.getItem('disk_scanner_notifications_enabled');
    if (saved !== null) return saved === 'true';
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission === 'granted';
    }
    return false;
  });

  useEffect(() => {
    safeStorage.setItem('disk_scanner_notifications_enabled', String(notificationsEnabled));
  }, [notificationsEnabled]);

  const handleRequestNotification = async () => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const perm = await Notification.requestPermission();
        setNotificationPermission(perm);
        if (perm === 'granted') {
          setNotificationsEnabled(true);
          new Notification('디스크 배드섹터 검사기 알림 활성화', {
            body: '배드섹터 및 심각한 디스크 오류 검출 시 즉각 알림이 전송됩니다.',
            icon: '/favicon.ico'
          });
        }
      } catch (err) {
        console.error('Notification permission request error:', err);
      }
    }
  };

  const handleToggleNotificationsEnabled = useCallback(() => {
    if (notificationPermission !== 'granted') {
      void handleRequestNotification();
      return;
    }
    setNotificationsEnabled(prev => !prev);
  }, [notificationPermission]);

  // Native OS Notification & Tauri System Tray Preferences
  const [minimizeToTray, setMinimizeToTray] = useState<boolean>(() => {
    return safeStorage.getItem('disk_scanner_minimize_to_tray') === 'true';
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_minimize_to_tray', String(minimizeToTray));
  }, [minimizeToTray]);

  const [nativeOsNotificationsEnabled, setNativeOsNotificationsEnabled] = useState<boolean>(() => {
    return safeStorage.getItem('disk_scanner_native_os_notifications') !== 'false';
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_native_os_notifications', String(nativeOsNotificationsEnabled));
  }, [nativeOsNotificationsEnabled]);
  const nativeOsNotificationsRef = useRef<boolean>(nativeOsNotificationsEnabled);
  nativeOsNotificationsRef.current = nativeOsNotificationsEnabled;

  const dispatchNotification = useCallback((title: string, body: string, severity: 'info' | 'warning' | 'critical' = 'info') => {
    if (nativeOsNotificationsRef.current) {
      void invokeTauriNativeNotification(title, body, severity);
    }
    if (
      notificationsEnabled &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        new Notification(title, {
          body,
          icon: '/favicon.ico'
        });
      } catch {
        // Ignore fallback
      }
    }
  }, [notificationsEnabled]);

  // Drive Selection & Management (Tauri Native IPC Exclusive)
  const [drives, setDrives] = useState<DiskDrive[]>([]);
  const [selectedDriveId, setSelectedDriveId] = useState<string>('');
  const [isInitialProbing, setIsInitialProbing] = useState<boolean>(true);
  const [externalModalTab, setExternalModalTab] = useState<ExternalDeviceModalTab>('connected');
  const [usbPolicyOverrides, setUsbPolicyOverrides] = useState<Record<string, string>>({});
  const [bridgeDiagnostics, setBridgeDiagnostics] = useState<{
    tauriAvailable: boolean;
    bridgeReachable: boolean;
    bridgeElevated: boolean;
    checkedAt: number | null;
    checking: boolean;
  }>(() => ({
    tauriAvailable: isTauriDesktopRuntime(),
    bridgeReachable: false,
    bridgeElevated: false,
    checkedAt: null,
    checking: true
  }));
  const [runtimeEnv, setRuntimeEnv] = useState<NativeRuntimeEnvironment | null>(null);
  const [winpeActionStatus, setWinpeActionStatus] = useState<{ kind: 'info' | 'error'; message: string } | null>(null);
  const [winpePowerModalAction, setWinpePowerModalAction] = useState<'reboot' | 'shutdown' | null>(null);
  const [winpeBusy, setWinpeBusy] = useState<boolean>(false);

  const activeDrive: DiskDrive | undefined = drives.find(d => d.id === selectedDriveId) || drives[0];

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
        setWinpeActionStatus({ kind: 'info', message: en ? 'WinPE environment telemetry refreshed.' : 'WinPE 시스템 및 볼륨 상태를 새로고침했습니다.' });
      }
    } catch (e) {
      setWinpeActionStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      setWinpeBusy(false);
    }
  }, [en]);

  const handleLaunchWinpeTool = useCallback(async (tool: 'cmd' | 'diskpart') => {
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriLaunchWinpeUtility(tool);
      setWinpeActionStatus({ kind: 'info', message: msg });
    } catch (e) {
      setWinpeActionStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      setWinpeBusy(false);
    }
  }, []);

  const handleCopyWinpeOutputPath = useCallback(async (targetPath: string) => {
    try {
      await navigator.clipboard.writeText(targetPath);
      setWinpeActionStatus({
        kind: 'info',
        message: en ? `Copied safe output path: ${targetPath}` : `권장 복구 저장 경로를 복사했습니다: ${targetPath}`
      });
    } catch {
      setWinpeActionStatus({
        kind: 'info',
        message: en ? `Safe output path: ${targetPath}` : `권장 복구 저장 경로: ${targetPath}`
      });
    }
  }, [en]);

  const handleConfirmWinpePower = useCallback(async () => {
    if (!winpePowerModalAction) return;
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriExecuteWinpePower(winpePowerModalAction);
      setWinpeActionStatus({ kind: 'info', message: msg });
      setWinpePowerModalAction(null);
    } catch (e) {
      setWinpeActionStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      setWinpePowerModalAction(null);
    } finally {
      setWinpeBusy(false);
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
      setWinpeActionStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      setWinpeBusy(false);
    }
  }, []);

  const handleLaunchWinpeLite = useCallback(async () => {
    setWinpeBusy(true);
    try {
      const msg = await invokeTauriLaunchWinpeLiteUi();
      setWinpeActionStatus({ kind: 'info', message: msg });
    } catch (e) {
      setWinpeActionStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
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
        d ? `Active Drive: ${d.model} (SN: ${d.serialNumber || '-'}, Bus: ${d.interface || d.type}, Health: ${d.healthScore ?? '-'}%, Temp: ${d.temperatureC ?? '-'}C)` : 'Active Drive: None',
        `Mounted Volumes: ${(runtimeEnv?.volumes || []).map(v => `${v.letter}[${v.filesystem || 'RAW'}]`).join(', ') || 'None'}`
      ];
      const destDir = winpeSummary?.recommendedOutputRoot || null;
      const savedPath = await invokeTauriSaveWinpeSessionLogs({
        destDir,
        summaryText: lines.join('\r\n')
      });
      setWinpeActionStatus({
        kind: 'info',
        message: en ? `WinPE session log saved to USB: ${savedPath}` : `WinPE 세션 진단 로그 USB 저장 완료: ${savedPath}`
      });
    } catch (e) {
      setWinpeActionStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      setWinpeBusy(false);
    }
  }, [activeDrive, runtimeEnv, winpeSummary, en]);

  // Idle-only WinPE volume hot-plug watcher (polls lightweight Win32 volume telemetry, zero SMART/disk I/O during scans)
  const isAppScanningRef = useRef<boolean>(false);
  useEffect(() => {
    if (!runtimeEnv?.isWinPE) return;
    let prevVolSig = (runtimeEnv.volumes || []).map(v => v.letter).sort().join(',');
    const timer = window.setInterval(async () => {
      if (isAppScanningRef.current) return;
      const nextEnv = await probeTauriRuntimeEnvironment(true);
      if (!nextEnv) return;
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
    }, 6000);
    return () => window.clearInterval(timer);
  }, [runtimeEnv?.isWinPE, en]);

  // Sidebar & Workbench Navigation State
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => safeStorage.getItem('disk_scanner_sidebar_collapsed') === 'true'
  );
  useEffect(() => {
    safeStorage.setItem('disk_scanner_sidebar_collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);

  const [smartLogRefreshSignal, setSmartLogRefreshSignal] = useState<number>(0);
  const [isRescanningDrives, setIsRescanningDrives] = useState<boolean>(false);

  // Active Primary Workspace / Telemetry / Workbench Tab
  const [activeTab, setActiveTab] = useState<MainAppTab>('scan');
  const [surfaceScanSubTab, setSurfaceScanSubTab] = useState<'map' | 'graph' | 'analytics' | 'hardware' | 'config'>('map');
  const [activeRecoveryTool, setActiveRecoveryTool] = useState<RecoveryToolTab>('hex');
  const [recoveryUiMode, setRecoveryUiMode] = useState<RecoveryUiMode>(() => loadRecoveryUiMode());
  const handleChangeRecoveryUiMode = useCallback((mode: RecoveryUiMode) => {
    setRecoveryUiMode(mode);
    saveRecoveryUiMode(mode);
  }, []);
  const [recoveryReadOnlyLock, setRecoveryReadOnlyLock] = useState<boolean>(() => loadRecoveryReadOnlyLock());
  const handleToggleRecoveryReadOnlyLock = useCallback(() => {
    setRecoveryReadOnlyLock(prev => {
      const next = !prev;
      saveRecoveryReadOnlyLock(next);
      return next;
    });
  }, []);
  const handleUnlockRecoveryReadOnlyLock = useCallback(() => {
    setRecoveryReadOnlyLock(false);
    saveRecoveryReadOnlyLock(false);
  }, []);
  const [activeHardwareTool, setActiveHardwareTool] = useState<HardwareToolTab>('specs');
  const [activeSettingsPanel, setActiveSettingsPanel] = useState<SettingsPanelTab>('options');

  // Storage Media Tailored Inspection Method State
  const [selectedMethodId, setSelectedMethodId] = useState<SpecializedScanMethodId>('nvme_multiqueue_direct');

  const activeUsbPolicy: UsbSurfaceScanPolicy | undefined = useMemo(() => {
    if (!activeDrive) return undefined;
    return resolveUsbSurfaceScanPolicy(
      activeDrive,
      selectedMethodId,
      usbPolicyOverrides[activeDrive.id]
    );
  }, [activeDrive, selectedMethodId, usbPolicyOverrides]);

  const openExternalDeviceModal = useCallback((tab: ExternalDeviceModalTab = 'connected') => {
    setExternalModalTab(tab);
    setActiveHardwareTool('usb');
    setActiveTab('tools');
  }, []);

  const handleApplyUsbMatrixPolicy = useCallback(
    (
      driveId: string,
      profileKey: string | null,
      recommendedMethodId?: SpecializedScanMethodId
    ) => {
      setUsbPolicyOverrides(prev => {
        const next = { ...prev };
        if (profileKey === null) {
          delete next[driveId];
        } else {
          next[driveId] = profileKey;
        }
        return next;
      });
      if (recommendedMethodId && activeDrive?.id === driveId) {
        setSelectedMethodId(recommendedMethodId);
      }
    },
    [activeDrive?.id]
  );

  // HDDScan Diagnostic Configuration State
  const [selectedTestType, setSelectedTestType] = useState<SurfaceTestType>('verify');
  const [rangeStartPct, setRangeStartPct] = useState<number>(0);
  const [rangeEndPct, setRangeEndPct] = useState<number>(100);
  const [lbaRangeMode, setLbaRangeMode] = useState<'percent' | 'lba'>('percent');
  const [customLbaStart, setCustomLbaStart] = useState<number>(0);
  const [customLbaEnd, setCustomLbaEnd] = useState<number>(0);
  const [detectedPartitions, setDetectedPartitions] = useState<PartitionEntryRecord[]>([]);
  const [isProbingPartitions, setIsProbingPartitions] = useState<boolean>(false);
  const [isReprobingBlockId, setIsReprobingBlockId] = useState<number | null>(null);
  const [activeBucketFilter, setActiveBucketFilter] = useState<BucketKey | null>(null);

  // Blank preview blocks for idle selected drive (before a task is started)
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

  // Multi-Task Queue Manager State
  const [tasks, setTasks] = useState<DiagnosticTask[]>([]);
  const tasksRef = useRef<DiagnosticTask[]>(tasks);
  tasksRef.current = tasks;
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const activeTaskIdRef = useRef<string | null>(activeTaskId);
  activeTaskIdRef.current = activeTaskId;

  // Live Thermal Monitor & SMART Self-Test State
  const [isNativeRuntime, setIsNativeRuntime] = useState<boolean>(() => isNativeHardwareRuntime());
  const isTauriRuntime = isNativeRuntime;
  const [isThermalPolling, setIsThermalPolling] = useState<boolean>(() => isNativeHardwareRuntime());
  const [thermalHistoryByDrive, setThermalHistoryByDrive] = useState<Record<string, ThermalHistoryPoint[]>>({});
  const [smartSelfTestByDrive, setSmartSelfTestByDrive] = useState<Record<string, SmartSelfTestState>>({});

  const userUnmountedDiagnosticRef = useRef<boolean>(false);
  const selectedDriveIdRef = useRef<string>(selectedDriveId);
  selectedDriveIdRef.current = selectedDriveId;
  const topDrivesRef = useRef<DiskDrive[]>([]);
  topDrivesRef.current = drives;
  const engineCheckPromiseRef = useRef<Promise<DiskDrive[]> | null>(null);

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
          rescanAllDrives(topDrivesRef.current, forceRefresh),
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
            allDrives = await rescanAllDrives(topDrivesRef.current, true);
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
            setSelectedMethodId(getDefaultMethodForDrive(allDrives[0]));
          }
        } else {
          setSelectedDriveId('');
        }

        const nativeActive =
          tauriOk ||
          isNativeHardwareRuntime() ||
          allDrives.some(d => d.id.startsWith('drive-tauri-physical-'));

        setIsNativeRuntime(nativeActive);
        if (nativeActive) {
          setIsThermalPolling(true);
        } else {
          setIsThermalPolling(false);
        }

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

  // Probe Real Native OS Hardware Storage on Mount (Tauri Desktop IPC)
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

  const localImageInputRef = useRef<HTMLInputElement | null>(null);
  const [isMountingImage, setIsMountingImage] = useState<boolean>(false);

  const handleMountOpfsDiagnosticDrive = useCallback(async () => {
    userUnmountedDiagnosticRef.current = false;
    setIsMountingImage(true);
    try {
      const mounted = await createAndMountOpfsDiagnosticDrive();
      const updated = await checkNativeEngineConnection();
      setSelectedDriveId(mounted.id);
      setSelectedMethodId(getDefaultMethodForDrive(mounted));
      soundManager.playSuccess();
      dispatchNotification(
        '진단용 FAT32 디스크 이미지 마운트 완료',
        `${mounted.model} (${updated.length}개 장치 활성) — 표면 검사 및 복구 도구를 바로 실행할 수 있습니다.`
      );
    } catch (err) {
      console.error('Failed to mount OPFS diagnostic drive:', err);
    } finally {
      setIsMountingImage(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleMountLocalImageFile = useCallback(async (file: File) => {
    setIsMountingImage(true);
    try {
      const mounted = await mountBrowserImageFile(file, {
        sectorSize: 512,
        persistToOpfs: file.size <= 32 * 1024 * 1024
      });
      await checkNativeEngineConnection();
      setSelectedDriveId(mounted.id);
      setSelectedMethodId(getDefaultMethodForDrive(mounted));
      soundManager.playSuccess();
      dispatchNotification(
        '로컬 디스크 이미지 마운트 완료',
        `${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB) 장치가 연결되었습니다.`
      );
    } catch (err) {
      console.error('Failed to mount local image file:', err);
    } finally {
      setIsMountingImage(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleExportActiveBrowserImage = useCallback(async () => {
    if (!activeDrive || !isBrowserMountedDrive(activeDrive)) return;
    const exported = await exportMountedBrowserImageBlob(activeDrive.id);
    if (exported) {
      triggerBlobDownload(exported.blob, exported.fileName);
      soundManager.playSuccess();
    }
  }, [activeDrive]);

  const handleRescanDrives = useCallback(async () => {
    setIsRescanningDrives(true);
    try {
      const updated = await checkNativeEngineConnection(true);
      soundManager.playClick();
      if (updated.length > 0) {
        dispatchNotification('디스크 장치 재검색 완료', `스토리지 장치 ${updated.length}대가 진단 엔진에 인식되었습니다.`);
      }
    } catch (err) {
      console.error('Error rescanning drives:', err);
    } finally {
      setIsRescanningDrives(false);
    }
  }, [checkNativeEngineConnection, dispatchNotification]);

  const handleEjectDrive = useCallback(async (ejectDriveId: string): Promise<{ success: boolean; message: string }> => {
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
    setDrives(prev => {
      const remaining = prev.filter(d => d.id !== ejectDriveId);
      if (selectedDriveId === ejectDriveId) {
        setSelectedDriveId(remaining[0]?.id ?? '');
      }
      return remaining;
    });
    return { success: true, message: res.message };
  }, [selectedDriveId]);

  // Focused task for active drive & inspector stage
  const activeTask = useMemo(() => {
    if (!activeDrive) return null;
    const exact = tasks.find(t => t.id === activeTaskId);
    if (exact && exact.driveId === activeDrive.id) return exact;
    const runningForDrive = tasks.find(t => t.driveId === activeDrive.id && t.status === 'running');
    if (runningForDrive) return runningForDrive;
    return tasks.find(t => t.driveId === activeDrive.id) || null;
  }, [tasks, activeTaskId, activeDrive]);

  // Initialize blank blocks preview when drive changes
  const initDriveBlocks = useCallback((drive: DiskDrive, overrideRangeMode?: 'percent' | 'lba', overrideStart?: number, overrideEnd?: number) => {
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
  }, [scanBlockCount, lbaRangeMode, customLbaStart, customLbaEnd]);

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
  isAppScanningRef.current = scanStatus === 'scanning';
  const prevScanStatusRef = useRef<ScanTelemetry['status']>(scanStatus);
  useEffect(() => {
    const prevStatus = prevScanStatusRef.current;
    prevScanStatusRef.current = scanStatus;
    if (scanStatus === 'scanning' && prevStatus !== 'scanning' && surfaceScanSubTab === 'config') {
      setSurfaceScanSubTab('map');
    }
  }, [scanStatus, surfaceScanSubTab]);

  // Non-contiguous Bulk Repair Queue Handlers
  const handleToggleRepairQueueBlock = useCallback((blockId: number) => {
    setQueuedRepairBlockIds(prev =>
      prev.includes(blockId) ? prev.filter(id => id !== blockId) : [...prev, blockId]
    );
  }, []);

  const handleBulkSelectRepairBlocks = useCallback((blockIds: number[], mode: 'add' | 'replace' | 'remove') => {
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
  }, []);

  const handleClearRepairQueue = useCallback(() => {
    setQueuedRepairBlockIds([]);
  }, []);

  // S.M.A.R.T Sector Remapping & Zero-Fill Repair Handler (Preserves measured I/O latency & triggers real firmware re-read)
  const handleRepairSectors = useCallback((
    driveId: string,
    repairedBlockIds: number[],
    latencyByBlockId?: Record<number, number>
  ) => {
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
    }
    setTasks(prev =>
      prev.map(t =>
        t.driveId === driveId
          ? {
              ...t,
              blocks: patchBlocks(t.blocks)
            }
          : t
      )
    );

    const driveTask = tasksRef.current.find(t => t.driveId === driveId);
    const sourceBlocks = driveTask ? driveTask.blocks : blocksRef.current;
    const firstRepairedBlock = sourceBlocks.find(b => repairedIdSet.has(b.id));
    const firstBlockLatency = firstRepairedBlock
      ? (latencyByBlockId?.[firstRepairedBlock.id] ?? (firstRepairedBlock.responseTimeMs > 0 ? firstRepairedBlock.responseTimeMs : 0))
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
    soundManager.playSuccess();
    void handleRescanDrives();
  }, [handleRescanDrives]);

  // Telemetry & Scan Settings
  const [scanMode, setScanMode] = useState<'quick' | 'full'>('full');

  const [scanSpeedMultiplier, setScanSpeedMultiplier] = useState<number>(() => {
    const saved = Number(safeStorage.getItem('disk_scanner_speed_multiplier'));
    return [1, 2, 5, 10].includes(saved) ? saved : 2;
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_speed_multiplier', String(scanSpeedMultiplier));
  }, [scanSpeedMultiplier]);

  // Live Error Log Stream & Preemptive Degradation Warning Deduplication
  const [errorLogs, setErrorLogs] = useState<ErrorLogItem[]>([]);
  const emittedDegradationKeysRef = useRef<Set<string>>(new Set());

  const handleDegradationWarning = useCallback(
    (zone: ContiguousDegradationZone, report: PredictiveFailureReport) => {
      const currentDrive = activeDriveRef.current;
      if (!currentDrive) return;
      const scopedKey = `${currentDrive.id}:${zone.warningKey}`;
      if (emittedDegradationKeysRef.current.has(scopedKey)) {
        return;
      }
      emittedDegradationKeysRef.current.add(scopedKey);

      soundManager.playWarningTone();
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
        '⚠️ 선제적 물리 열화 경고 (Degradation Warning)',
        `LBA #${zone.startLba.toLocaleString()}~#${zone.endLba.toLocaleString()} 연속 ${zone.blockCount}개 섹터가 100ms 임계치를 초과했습니다 (최대 Z=${zone.maxZScore.toFixed(2)}σ).`
      );
    },
    [dispatchNotification]
  );

  // Maintain preemptive Degradation Warning monitoring when user switches away from the Scan tab mid-scan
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

  // Alert Banner State
  const [alertBannerVisible, setAlertBannerVisible] = useState<boolean>(false);
  const [latestBadLba, setLatestBadLba] = useState<number | undefined>(undefined);

  // Overheat Banner Dismissal State
  const [isOverheatDismissed, setIsOverheatDismissed] = useState<boolean>(false);

  // Auto-Repair Mode State (Persisted in safeStorage)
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

  // Scan History & Report State (Stores only genuine user-performed scan records)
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

  // Persistent genuine S.M.A.R.T. snapshot history for long-term degradation charts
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

  const handleImportMigration = useCallback(
    (bundle: DiskSentinelMigrationBundle, strategy: 'merge' | 'replace') => {
      setIsDarkMode(bundle.settings.isDarkMode);
      setIsMuted(bundle.settings.isMuted);
      soundManager.setMuted(bundle.settings.isMuted);
      soundManager.setVolume(bundle.settings.volumePercent / 100);
      setScanSpeedMultiplier(bundle.settings.scanSpeedMultiplier);
      setIsAutoRepairMode(bundle.settings.isAutoRepairMode);

      if (bundle.settings.notificationsAllowed) {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
          void Notification.requestPermission().then(perm => {
            setNotificationPermission(perm);
            setNotificationsEnabled(perm === 'granted');
          });
        } else {
          setNotificationsEnabled(
            typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted'
          );
        }
      } else {
        setNotificationsEnabled(false);
      }

      setScanRecords(prev => mergeScanRecords(prev, bundle.scanRecords, strategy));
      if (Array.isArray(bundle.settings.customSmartThresholds)) {
        setCustomSmartThresholds(bundle.settings.customSmartThresholds);
        saveCustomSmartThresholds(bundle.settings.customSmartThresholds);
      }
      if (Array.isArray(bundle.settings.customSmartAliases)) {
        setUserSmartAliases(bundle.settings.customSmartAliases);
        saveUserSmartAliases(bundle.settings.customSmartAliases);
      }
    },
    []
  );

  // Active Report Modal
  const [activeReportRecord, setActiveReportRecord] = useState<SavedScanRecord | null>(null);
  const [exportTargetRecord, setExportTargetRecord] = useState<SavedScanRecord | null>(null);
  const [completedSummaryRecord, setCompletedSummaryRecord] = useState<SavedScanRecord | null>(null);

  // GitHub Real-time Update System State & Remaining Transient Overlays
  const [updateRelease, setUpdateRelease] = useState<ReleaseInfo | null>(null);
  const [hasUpdate, setHasUpdate] = useState<boolean>(false);
  const [updateSource, setUpdateSource] = useState<'github-live' | 'error'>('error');
  const [updateErrorMessage, setUpdateErrorMessage] = useState<string | undefined>(undefined);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const [isRecoveryWizardOpen, setIsRecoveryWizardOpen] = useState<boolean>(false);
  const [wizardPresetScenario, setWizardPresetScenario] = useState<WizardScenario | null>(null);
  const [wizardOpenUnlockOnLaunch, setWizardOpenUnlockOnLaunch] = useState<boolean>(false);
  const [wizardLaunchNonce, setWizardLaunchNonce] = useState<number>(0);
  const isWizardStandaloneEntry =
    typeof window !== 'undefined' &&
    ((window as unknown as { __DS_WINDOW_MODE__?: string }).__DS_WINDOW_MODE__ === 'recovery-wizard' ||
      new URLSearchParams(window.location.search).get('window') === 'recovery-wizard');
  const [isRecoveryWizardStandalone, setIsRecoveryWizardStandalone] = useState<boolean>(
    isWizardStandaloneEntry
  );
  const [standaloneWizardBadRanges, setStandaloneWizardBadRanges] = useState<Array<{ startLba: number; endLba: number }>>(() => {
    if (!isWizardStandaloneEntry) return [];
    try {
      const raw = safeStorage.getItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Partial<RecoveryWizardLaunchPayload>;
      return Array.isArray(parsed.badSectorRanges) ? parsed.badSectorRanges : [];
    } catch {
      return [];
    }
  });
  const [standaloneWizardInitialDriveId, setStandaloneWizardInitialDriveId] = useState<string>(() => {
    if (!isWizardStandaloneEntry) return '';
    try {
      const raw = safeStorage.getItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY);
      if (!raw) return '';
      const parsed = JSON.parse(raw) as Partial<RecoveryWizardLaunchPayload>;
      return typeof parsed.selectedDriveId === 'string' ? parsed.selectedDriveId : '';
    } catch {
      return '';
    }
  });
  const [standaloneWizardInitialScenario, setStandaloneWizardInitialScenario] = useState<WizardScenario | null>(() => {
    if (!isWizardStandaloneEntry) return null;
    try {
      const raw = safeStorage.getItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<RecoveryWizardLaunchPayload>;
      return parsed.presetScenario ?? null;
    } catch {
      return null;
    }
  });
  const [standaloneWizardLaunchNonce, setStandaloneWizardLaunchNonce] = useState<number>(() => {
    if (!isWizardStandaloneEntry) return 0;
    try {
      const raw = safeStorage.getItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY);
      if (!raw) return 0;
      const parsed = JSON.parse(raw) as Partial<RecoveryWizardLaunchPayload>;
      return typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
    } catch {
      return 0;
    }
  });

  useEffect(() => {
    const handleUiModeSync = (ev: StorageEvent) => {
      if (ev.key === RECOVERY_UI_MODE_STORAGE_KEY && (ev.newValue === 'easy' || ev.newValue === 'expert')) {
        setRecoveryUiMode(ev.newValue);
      }
      if (ev.key === RECOVERY_READ_ONLY_LOCK_KEY && (ev.newValue === 'true' || ev.newValue === 'false')) {
        setRecoveryReadOnlyLock(ev.newValue === 'true');
      }
      if (!isRecoveryWizardStandalone && ev.key === 'disk_scanner_open_workbench_tool' && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue) as { tool?: RecoveryToolTab };
          if (
            parsed.tool === 'hex' ||
            parsed.tool === 'cloner' ||
            parsed.tool === 'carving' ||
            parsed.tool === 'tracer'
          ) {
            setRecoveryUiMode('expert');
            saveRecoveryUiMode('expert');
            setActiveRecoveryTool(parsed.tool);
            setActiveTab('recovery');
          }
        } catch {
          // ignore malformed payload
        }
      }
    };
    window.addEventListener('storage', handleUiModeSync);
    return () => window.removeEventListener('storage', handleUiModeSync);
  }, [isRecoveryWizardStandalone]);

  useEffect(() => {
    if (!isRecoveryWizardStandalone) return;
    document.title =
      locale === 'en'
        ? 'Comprehensive Data Recovery & Partition Wizard - Disk Bad Sector Scanner'
        : '통합 데이터 복구 및 파티션 마법사 - Disk Bad Sector Scanner';
    const handleLaunchSync = (ev: StorageEvent) => {
      if (ev.key !== RECOVERY_WIZARD_LAUNCH_STORAGE_KEY || !ev.newValue) return;
      try {
        const parsed = JSON.parse(ev.newValue) as Partial<RecoveryWizardLaunchPayload>;
        if (typeof parsed.selectedDriveId === 'string') {
          setStandaloneWizardInitialDriveId(parsed.selectedDriveId);
        }
        if (Array.isArray(parsed.badSectorRanges)) {
          setStandaloneWizardBadRanges(parsed.badSectorRanges);
        }
        if (parsed.uiMode === 'easy' || parsed.uiMode === 'expert') {
          setRecoveryUiMode(parsed.uiMode);
        }
        if (typeof parsed.readOnlyLocked === 'boolean') {
          setRecoveryReadOnlyLock(parsed.readOnlyLocked);
        }
        setStandaloneWizardInitialScenario(parsed.presetScenario ?? null);
        if (typeof parsed.savedAt === 'number') {
          setStandaloneWizardLaunchNonce(parsed.savedAt);
        }
      } catch {
        // Ignore malformed launch payload
      }
    };
    window.addEventListener('storage', handleLaunchSync);
    return () => window.removeEventListener('storage', handleLaunchSync);
  }, [isRecoveryWizardStandalone, locale]);

  // Workbench Tool Target Parameters
  const [bitCarvingTargetLba, setBitCarvingTargetLba] = useState<number>(0);
  const [hexInspectorTargetLba, setHexInspectorTargetLba] = useState<number>(0);
  const [lbaClonerRange, setLbaClonerRange] = useState<{ startLba: number; endLba: number } | null>(null);
  const [fileTracerTargetLba, setFileTracerTargetLba] = useState<number>(0);
  const [optionsModalInitialTab, setOptionsModalInitialTab] = useState<OptionsModalSubTab>('general');
  const [customSmartThresholds, setCustomSmartThresholds] = useState<CustomSmartThresholdRule[]>(() =>
    loadCustomSmartThresholds()
  );
  const handleUpdateCustomSmartThresholds = useCallback((nextRules: CustomSmartThresholdRule[]) => {
    setCustomSmartThresholds(nextRules);
    saveCustomSmartThresholds(nextRules);
  }, []);
  const [userSmartAliases, setUserSmartAliases] = useState<UserSmartAliasRecord[]>(() =>
    loadUserSmartAliases()
  );
  const handleUpdateUserSmartAliases = useCallback((nextAliases: UserSmartAliasRecord[]) => {
    setUserSmartAliases(nextAliases);
    saveUserSmartAliases(nextAliases);
  }, []);
  const [smartRemapTargetLba, setSmartRemapTargetLba] = useState<number | null>(null);
  const [resumableCheckpoint, setResumableCheckpoint] = useState<SurfaceScanCheckpoint | null>(null);
  const abortedTaskIdsRef = useRef<Set<string>>(new Set());

  const openRecoveryTool = useCallback(
    (
      tool: RecoveryToolTab,
      opts?: {
        targetLba?: number;
        range?: { startLba: number; endLba: number } | null;
      }
    ) => {
      if (tool === 'hex' && typeof opts?.targetLba === 'number') {
        setHexInspectorTargetLba(opts.targetLba);
      }
      if (tool === 'carving' && typeof opts?.targetLba === 'number') {
        setBitCarvingTargetLba(opts.targetLba);
      }
      if (tool === 'tracer' && typeof opts?.targetLba === 'number') {
        setFileTracerTargetLba(opts.targetLba);
      }
      if (tool === 'cloner' && opts && 'range' in opts) {
        setLbaClonerRange(opts.range ?? null);
      }
      setRecoveryUiMode('expert');
      saveRecoveryUiMode('expert');
      setActiveRecoveryTool(tool);
      setActiveTab('recovery');
    },
    []
  );

  const openHardwareTool = useCallback(
    (
      tool: HardwareToolTab,
      extTabOrOpts?:
        | ExternalDeviceModalTab
        | {
            extTab?: ExternalDeviceModalTab;
            targetLba?: number;
          }
    ) => {
      const extTab = typeof extTabOrOpts === 'string' ? extTabOrOpts : extTabOrOpts?.extTab;
      if (tool === 'usb' && extTab) {
        setExternalModalTab(extTab);
      }
      if (tool === 'remap') {
        const tLba =
          typeof extTabOrOpts === 'object' && extTabOrOpts !== null ? extTabOrOpts.targetLba : undefined;
        setSmartRemapTargetLba(typeof tLba === 'number' ? tLba : null);
      }
      setActiveHardwareTool(tool);
      setActiveTab('tools');
    },
    []
  );

  const openSettingsPanel = useCallback(
    (panel: SettingsPanelTab, optionsSubTab?: OptionsModalSubTab) => {
      if (panel === 'options' && optionsSubTab) {
        setOptionsModalInitialTab(optionsSubTab);
      }
      setActiveSettingsPanel(panel);
      setActiveTab('settings');
    },
    []
  );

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
        openSettingsPanel('options', 'smart_thresholds');
      }
    },
    [openSettingsPanel]
  );

  // Persistent Background Watchdog Rules, SMART Baselines & Event Feed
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

  // Real-time Update Checker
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

  // Run update check on mount with automatic notification popup
  useEffect(() => {
    // Check GitHub releases after a short gentle delay on app load
    const timer = setTimeout(() => {
      checkUpdates(false);
    }, 1200);
    return () => clearTimeout(timer);
  }, [checkUpdates]);

  // Refs for multi-task execution loop
  const scanLoopRef = useRef<NodeJS.Timeout | null>(null);
  const timerLoopRef = useRef<NodeJS.Timeout | null>(null);
  const inFlightDrivesRef = useRef<Set<string>>(new Set());
  const activeDriveRef = useRef<DiskDrive | undefined>(activeDrive);
  activeDriveRef.current = activeDrive;
  const drivesRef = useRef<DiskDrive[]>(drives);
  drivesRef.current = drives;
  const selectedMethodIdRef = useRef<SpecializedScanMethodId>(selectedMethodId);
  selectedMethodIdRef.current = selectedMethodId;
  const scanModeRef = useRef<'quick' | 'full'>(scanMode);
  scanModeRef.current = scanMode;

  // Derived counts (single-pass memoized)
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
  }, [activeDrive, activeTask, scanBlockCount, lbaRangeMode, customLbaStart, customLbaEnd, initDriveBlocks]);

  // Real-time speed calculation
  const totalScanned = goodCount + normalCount + slowCount + criticalCount + badCount;
  const scannedPercentage = activeTask && activeTask.stepSequence.length > 0
    ? (activeTask.completedSteps / activeTask.stepSequence.length) * 100
    : blocks.length > 0
    ? (totalScanned / blocks.length) * 100
    : 0;
  const currentLba = activeTask
    ? activeTask.currentLba
    : blocks[0]?.lba || 0;

  const scanTrackersRef = useRef<Map<string, AdaptiveScanTracker>>(new Map());
  const getOrCreateTaskTracker = useCallback((task: DiagnosticTask, sectorBytes = 512): AdaptiveScanTracker => {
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
  }, []);

  const activeTrackerSnap = activeTask ? scanTrackersRef.current.get(activeTask.id)?.getSnapshot() : undefined;
  const blocksPerSecond =
    activeTrackerSnap && activeTrackerSnap.unitsPerSec > 0
      ? activeTrackerSnap.unitsPerSec
      : elapsedSeconds > 0
      ? totalScanned / elapsedSeconds
      : 0;
  const remainingSteps = activeTask
    ? Math.max(0, activeTask.stepSequence.length - activeTask.completedSteps)
    : Math.max(0, blocks.length - totalScanned);
  const rawTaskEta = activeTask ? (activeTask.etaSeconds !== undefined ? activeTask.etaSeconds : activeTrackerSnap?.etaSeconds ?? null) : null;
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
  }, [activeDrive, activeTask?.methodId, activeTask?.precisionOptions, selectedMethodId, activeUsbPolicy, surfacePrecisionOptions]);

  const coverageEstimate = useMemo(() => {
    if (!activeDrive) return null;
    const customRange =
      lbaRangeMode === 'lba'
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
    activeTask?.precisionOptions,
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
      sectorsScanned += b.sectorsSwept ?? Math.min(activeDrive ? resolveMediaScanChunkSectors(activeDrive, activeTask?.methodId, activeUsbPolicy) : 1024, Math.max(1, b.endLba - b.lba + 1));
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
  }, [blocks, activeTask, lbaRangeMode, rangeStartPct, rangeEndPct]);

  const telemetry: ScanTelemetry = {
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
  };

  // Real-time Hardware Vitals (strictly nullable when sensors unavailable)
  const vitals = activeDrive ? calculateHardwareVitals(activeDrive, telemetry, scanSpeedMultiplier) : null;
  const currentTemp = vitals ? vitals.temperatureC : null;

  const notifiedOverheatRef = useRef<boolean>(false);

  // Real-time Overheat Warning Monitor (Threshold: 60°C, active only with real temp sensor)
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
          description: `🚨 [과열 경고] 현재 저장장치 내부 온도가 ${currentTemp.toFixed(1)}°C에 도달하여 안전 임계치(60.0°C)를 초과했습니다! 수명 단축 및 스로틀링 유발 위험이 있습니다.`,
          methodContext: 'Hardware Thermal Monitor'
        };
        setErrorLogs(prev => [newLog, ...prev].slice(0, 200));

        dispatchNotification(
          '🔥 디스크 과열 위험 경고!',
          `현재 드라이브 온도가 안전 한계치인 60°C를 초과한 ${currentTemp.toFixed(1)}°C입니다. 즉각적인 조치 또는 쿨링을 권장합니다.`
        );
      }
    } else {
      notifiedOverheatRef.current = false;
    }
  }, [currentTemp, activeBlockIndex, currentLba, dispatchNotification]);

  useEffect(() => {
    if (currentTemp === null || currentTemp <= 60) {
      setIsOverheatDismissed(false);
    }
  }, [currentTemp]);

  // Dynamic health score calculation (null until hardware health or scan samples exist)
  const calculatedHealth: number | null = !activeDrive
    ? null
    : activeDrive.healthScore !== null
    ? Math.max(10, Math.round(activeDrive.healthScore - (badCount * 12) - (criticalCount * 2) - (slowCount * 0.4)))
    : totalScanned > 0
    ? Math.max(10, Math.round(100 - (badCount * 12) - (criticalCount * 2) - (slowCount * 0.4)))
    : null;

  // Sync Tauri v2 System Tray Tooltip & Close-to-Tray Preference (disabled in WinPE without Explorer shell)
  useEffect(() => {
    if (!isTauriRuntime || runtimeEnv?.isWinPE) return;
    const activeSummary = activeDrive
      ? `${activeDrive.model} (${calculatedHealth !== null ? `${calculatedHealth}%` : 'N/A'}, ${currentTemp !== null ? `${currentTemp.toFixed(0)}°C` : 'N/A'}, BAD:${badCount})`
      : 'No drive selected';
    const tooltip = `Disk Bad Sector Scanner · ${drives.length} Drives · ${activeSummary}`;
    void invokeTauriSyncTrayState(tooltip, minimizeToTray);
  }, [isTauriRuntime, runtimeEnv?.isWinPE, drives.length, activeDrive, calculatedHealth, currentTemp, badCount, minimizeToTray]);

  // Refresh resumable scan checkpoint whenever active drive changes
  useEffect(() => {
    if (!activeDrive) {
      setResumableCheckpoint(null);
      return;
    }
    setResumableCheckpoint(loadScanCheckpoint(activeDrive.id));
  }, [activeDrive?.id]);

  // Save resumable checkpoints & release audio resources on unload/unmount
  useEffect(() => {
    const handleBeforeUnload = () => {
      for (const task of tasksRef.current) {
        if ((task.status === 'running' || task.status === 'paused') && task.completedSteps > 0) {
          saveScanCheckpoint(buildCheckpointFromTask(task));
        }
      }
      soundManager.dispose();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      soundManager.dispose();
    };
  }, []);

  // Poll OS Physical Drive Temperatures every 4s in Tauri Desktop runtime
  const handlePollTemperatures = useCallback(async () => {
    if (!isTauriRuntime) return;
    const knownIndices = drivesRef.current
      .filter(d => d.id.startsWith('drive-tauri-physical-'))
      .map(d => parseInt(d.id.replace('drive-tauri-physical-', ''), 10))
      .filter(n => Number.isFinite(n) && n >= 0);
    const readings = await queryTauriPollTemperatures(knownIndices.length > 0 ? knownIndices : undefined);
    if (readings.length === 0) return;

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
        if (!hit || hit.temperatureC === null || hit.temperatureC === d.temperatureC) return d;
        mutated = true;
        return {
          ...d,
          temperatureC: hit.temperatureC,
          hardwareSpecs:
            d.hardwareSpecs && d.hardwareSpecs.currentTempC == null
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
        next[dId] = [...existing.slice(-59), { timestamp: now, label, temperatureC: r.temperatureC }];
      }
      return next;
    });
  }, [isTauriRuntime]);

  useEffect(() => {
    if (!isTauriRuntime || !isThermalPolling) return;
    void handlePollTemperatures();
    const timer = setInterval(() => {
      void handlePollTemperatures();
    }, 4000);
    return () => clearInterval(timer);
  }, [isTauriRuntime, isThermalPolling, handlePollTemperatures]);

  // S.M.A.R.T. Self-Test Runner & Polling
  const smartSelfTestByDriveRef = useRef(smartSelfTestByDrive);
  smartSelfTestByDriveRef.current = smartSelfTestByDrive;

  const handlePollSmartSelfTest = useCallback(async (targetDriveId?: string) => {
    const driveIdToPoll = targetDriveId || activeDriveRef.current?.id;
    if (!driveIdToPoll || !driveIdToPoll.startsWith('drive-tauri-physical-')) return;
    const driveIndex = parseInt(driveIdToPoll.replace('drive-tauri-physical-', ''), 10);
    const prevEntry = smartSelfTestByDriveRef.current[driveIdToPoll];
    const existingType = prevEntry?.testType || null;
    const status = await queryTauriSmartSelfTestStatus(driveIndex, driveIdToPoll, existingType);
    setSmartSelfTestByDrive(prev => ({
      ...prev,
      [driveIdToPoll]: status
    }));
    if (
      prevEntry?.status === 'running' &&
      (status.status === 'completed' || status.status === 'aborted')
    ) {
      setSmartLogRefreshSignal(prev => prev + 1);
    }
  }, []);

  const handleRunSmartSelfTest = useCallback(async (testType: SmartSelfTestType | 'abort') => {
    const target = activeDriveRef.current;
    if (!target || !target.id.startsWith('drive-tauri-physical-')) return;
    const driveIndex = parseInt(target.id.replace('drive-tauri-physical-', ''), 10);
    const res = await queryTauriRunSmartSelfTest(driveIndex, testType);

    setSmartSelfTestByDrive(prev => ({
      ...prev,
      [target.id]: {
        driveId: target.id,
        supported: res.supported,
        status: !res.supported ? 'unsupported' : testType === 'abort' ? 'aborted' : res.accepted ? 'running' : 'idle',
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
  }, [handlePollSmartSelfTest]);

  const hasRunningSmartSelfTest = (Object.values(smartSelfTestByDrive) as SmartSelfTestState[]).some(
    s => s.status === 'running'
  );
  useEffect(() => {
    if (!hasRunningSmartSelfTest) return;

    const timer = setInterval(() => {
      const runningEntries = (Object.values(smartSelfTestByDriveRef.current) as SmartSelfTestState[]).filter(
        s => s.status === 'running'
      );
      for (const entry of runningEntries) {
        void handlePollSmartSelfTest(entry.driveId);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [hasRunningSmartSelfTest, handlePollSmartSelfTest]);

  // Elapsed timer loop for all running tasks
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

  // Promote queued tasks whenever no task is currently running for their driveId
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

  // Multi-Task Concurrent Execution Loop (parallel across drives, strictly serialized per drive)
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
      soundManager.playCompletionChime();
      const badTotal = finishedTask.buckets.bad;
      dispatchNotification(
        `디스크 [${finishedTask.testType.toUpperCase()}] 검사 완료`,
        `${finishedTask.driveModel}: ${badTotal > 0 ? `⚠️ 배드섹터 ${badTotal}개 발견!` : '배드섹터 없음 (정상)'}`,
        badTotal > 0 ? 'critical' : 'info'
      );

      const finalDrives = await rescanAllDrives(drivesRef.current);
      if (isCancelled) return;
      setDrives(finalDrives);
      const finalDrive = finalDrives.find(d => d.id === finishedTask.driveId) || drivesRef.current.find(d => d.id === finishedTask.driveId);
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
      setScanRecords(prev => [newRecord, ...prev].slice(0, 200));
      setCompletedSummaryRecord(newRecord);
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
        const batchSteps = task.stepSequence.slice(
          batchStartStep,
          batchStartStep + batchSize
        );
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
            if (!latestTask || latestTask.status !== 'running' || latestTask.completedSteps !== batchStartStep) return;

            const unsafeResult = batchResults.find(r => r.errorCode === 'ERASE_BLOCKED_UNSAFE_TARGET');
            if (unsafeResult) {
              const targetBlockLba = latestTask.blocks[unsafeResult.blockIndex]?.lba ?? 0;
              soundManager.playBadSectorAlert();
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
            let hasWarnInBatch = false;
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
              zoneTag?: typeof batchResults[number]['zoneTag'];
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
              batchSectorsSwept += probeResult.sectorsSwept ?? Math.min(resolveMediaScanChunkSectors(targetDrive, task.methodId, taskUsbPolicy), Math.max(1, targetBlock.endLba - targetBlock.lba + 1));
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
                hasWarnInBatch = true;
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
              soundManager.playBadSectorAlert();
              setAlertBannerVisible(true);
              if (lastBadLbaInBatch !== null) {
                setLatestBadLba(lastBadLbaInBatch);
              }
            } else if (hasWarnInBatch) {
              soundManager.playWarningTone();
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
                      .filter(item => item.resolvedStatus !== 'bad' && (item.throughputMbSec > 0 || (item.ioBytesTransferred ?? 0) > 0))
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
                    trackerSnap.speedMbSec > 0
                      ? trackerSnap.speedMbSec
                      : nextSpeedMbPerSec;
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
  }, [hasRunningTask, scanSpeedMultiplier, dispatchNotification, handleRepairSectors]);

  // Task & Scan Controls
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
      const endBlock = useExactLba ? Math.max(0, totalB - 1) : Math.max(startBlock, Math.floor((clampedEndPct / 100) * (totalB - 1)));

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
    [selectedTestType, rangeStartPct, rangeEndPct, lbaRangeMode, customLbaStart, customLbaEnd, scanBlockCount, scanMode, selectedMethodId, scanSpeedMultiplier]
  );

  // Detect real MBR/GPT partition LBA boundaries for 1-click targeted scanning
  const handleDetectPartitionBounds = useCallback(async () => {
    if (!activeDrive) return;
    setIsProbingPartitions(true);
    try {
      const raw = await queryTauriRawSectorBytes(activeDrive, 0, 34);
      if (raw.supported && raw.bytes.length >= 512) {
        const parsed = parsePartitionTableFromRawBytes(Array.from(raw.bytes), raw.sectorSize);
        setDetectedPartitions(parsed.entries.filter(p => p.sectorCount > 0));
      } else {
        setDetectedPartitions([]);
      }
    } catch {
      setDetectedPartitions([]);
    } finally {
      setIsProbingPartitions(false);
    }
  }, [activeDrive]);

  // On-demand single-block 5-Point + 3x Retry + CRC32 + Binary Drilldown re-probe
  const handleReprobeBlockPrecision = useCallback(
    async (block: SectorBlock) => {
      if (!activeDrive || isReprobingBlockId !== null) return;
      setIsReprobingBlockId(block.id);
      try {
        const currentMethod = activeTask?.methodId || selectedMethodId;
        const currentTestType = activeTask?.testType || selectedTestType;
        const result = await reprobeSingleBlockPrecision(
          activeDrive,
          currentMethod,
          block,
          blocksRef.current.length,
          currentTestType,
          activeUsbPolicy
        );
        if (!result) return;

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

        if (activeTask) {
          setTasks(prev =>
            prev.map(t => {
              if (t.id !== activeTask.id) return t;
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
                  nextSectorsScanned += nb.sectorsSwept ?? Math.min(resolveMediaScanChunkSectors(activeDrive, activeTask?.methodId, activeUsbPolicy), Math.max(1, nb.endLba - nb.lba + 1));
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
        } else {
          setIdleBlocks(prev => prev.map(b => (b.id === block.id ? patched : b)));
        }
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
            errorCode: result.errorCode || (result.status === 'good' || result.status === 'normal' ? 'DRILL_OK' : 'DRILL_ALERT'),
            description: `블록 #${block.id} 정밀 드릴다운 재검사 (${result.probeSampleCount}점 · 재시도 ${result.retryAttempts}회): ${result.status.toUpperCase()} (${result.latencyMs >= 0 ? `${result.latencyMs}ms, 지터 ${result.latencyJitterMs}ms` : 'ERR'})${verdictText}${result.pinpointNote ? ` · ${result.pinpointNote}` : ''}`,
            methodContext: 'On-Demand Precision Drilldown'
          },
          ...prev.slice(0, 199)
        ]);
      } finally {
        setIsReprobingBlockId(null);
      }
    },
    [activeDrive, activeTask, selectedMethodId, selectedTestType, activeUsbPolicy, isReprobingBlockId]
  );

  // Background Anomaly Watchdog Evaluation & Scheduled Quick Scan Dispatcher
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
      dispatchNotification(`🛡️ 가디언 워치독: ${first.ruleName}`, first.message);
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
  }, [createAndEnqueueTask, dispatchNotification]);

  const hasDrivesForWatchdog = drives.length > 0;
  useEffect(() => {
    if (!hasDrivesForWatchdog) return;
    runWatchdogEvaluation();
    const interval = setInterval(runWatchdogEvaluation, 60_000);
    return () => clearInterval(interval);
  }, [hasDrivesForWatchdog, runWatchdogEvaluation]);

  const handleBenchmarkComplete = useCallback(
    (driveId: string, specsPatch: Partial<DiskHardwareSpecs>) => {
      setDrives(prev =>
        prev.map(d =>
          d.id === driveId && d.hardwareSpecs
            ? {
                ...d,
                hardwareSpecs: {
                  ...d.hardwareSpecs,
                  ...specsPatch
                }
              }
            : d
        )
      );
    },
    []
  );

  const handlePauseTask = useCallback((taskId: string) => {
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
  }, []);

  const handleResumeTask = useCallback((taskId: string) => {
    scanTrackersRef.current.get(taskId)?.setPaused(false);
    setTasks(prev => {
      const target = prev.find(t => t.id === taskId);
      if (!target) return prev;
      const driveBusy = prev.some(t => t.id !== taskId && t.driveId === target.driveId && t.status === 'running');
      return prev.map(t =>
        t.id === taskId ? { ...t, status: driveBusy ? 'queued' : 'running' } : t
      );
    });
  }, []);

  const handleStopTask = useCallback((taskId: string) => {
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
  }, []);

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

  const handleStartScan = () => {
    if (activeTask && activeTask.status === 'paused') {
      handleResumeTask(activeTask.id);
      return;
    }
    createAndEnqueueTask(true);
  };

  const handlePauseScan = () => {
    if (activeTask) handlePauseTask(activeTask.id);
  };

  const handleResumeScan = () => {
    if (activeTask) handleResumeTask(activeTask.id);
  };

  const handleStopScan = () => {
    if (activeTask) handleStopTask(activeTask.id);
  };

  const handleResumeFromCheckpoint = useCallback(() => {
    if (!activeDrive || !resumableCheckpoint) return;
    const restoredTask = restoreTaskFromCheckpoint(activeDrive, resumableCheckpoint, scanSpeedMultiplier, true);
    getOrCreateTaskTracker(restoredTask, activeDrive.hardwareSpecs?.logicalSectorSize ?? 512);
    setSelectedMethodId(restoredTask.methodId);
    setSelectedTestType(restoredTask.testType);
    setScanMode(restoredTask.scanMode);
    setRangeStartPct(Math.round((restoredTask.startBlock / Math.max(1, restoredTask.blocks.length - 1)) * 100));
    setRangeEndPct(Math.round((restoredTask.endBlock / Math.max(1, restoredTask.blocks.length - 1)) * 100));
    setActiveTaskId(restoredTask.id);
    setResumableCheckpoint(null);
    setTasks(prev => [restoredTask, ...prev.filter(t => t.driveId !== activeDrive.id || t.status === 'completed')]);
  }, [activeDrive, getOrCreateTaskTracker, resumableCheckpoint, scanSpeedMultiplier]);

  const handleDiscardCheckpoint = useCallback(() => {
    if (!activeDrive) return;
    clearScanCheckpoint(activeDrive.id);
    setResumableCheckpoint(null);
  }, [activeDrive]);

  const handleResetScan = () => {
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
  };

  const handleDriveChange = (driveId: string) => {
    setSelectedDriveId(driveId);
    setQueuedRepairBlockIds([]);
    const nextDrive = drives.find(d => d.id === driveId) || drives[0];
    if (nextDrive) {
      setSelectedMethodId(getDefaultMethodForDrive(nextDrive));
    }
    const existingTaskForDrive =
      tasks.find(t => t.driveId === driveId && t.status === 'running') ||
      tasks.find(t => t.driveId === driveId);
    setActiveTaskId(existingTaskForDrive ? existingTaskForDrive.id : null);
    setActiveBucketFilter(null);
  };

  const handleSelectBucket = useCallback(
    (bucket: BucketKey | null) => {
      setActiveBucketFilter(bucket);
      if (!bucket) return;
      const match = blocksRef.current.find(b => {
        if (b.status === 'unscanned') return false;
        return classifyResponseBucket(b.status, b.responseTimeMs) === bucket;
      });
      if (match) {
        setSelectedBlock(match);
      }
    },
    []
  );

  // Open Current Live Diagnostic Report
  const handleOpenCurrentReport = () => {
    if (!activeDrive) return;
    const effMode = activeTask ? activeTask.scanMode : scanMode;
    const effMethod = activeTask ? activeTask.methodId : selectedMethodId;
    const effPrecision = activeTask?.precisionOptions?.precisionLevel ?? surfacePrecisionOptions.precisionLevel;
    const effRange = activeTask
      ? { startBlock: activeTask.startBlock, endBlock: activeTask.endBlock }
      : undefined;
    const record = createScanRecordFromSession(activeDrive, effMode, blocks, elapsedSeconds, effMethod, effPrecision, effRange);
    setActiveReportRecord(record);
  };

  // Open Export Modal (CSV / PDF / Print / JSON)
  const handleOpenExportModal = (record?: SavedScanRecord) => {
    if (record) {
      setExportTargetRecord(record);
    } else {
      if (!activeDrive) return;
      const effMode = activeTask ? activeTask.scanMode : scanMode;
      const effMethod = activeTask ? activeTask.methodId : selectedMethodId;
      const effPrecision = activeTask?.precisionOptions?.precisionLevel ?? surfacePrecisionOptions.precisionLevel;
      const effRange = activeTask
        ? { startBlock: activeTask.startBlock, endBlock: activeTask.endBlock }
        : undefined;
      const current = createScanRecordFromSession(activeDrive, effMode, blocks, elapsedSeconds, effMethod, effPrecision, effRange);
      setExportTargetRecord(current);
    }
  };

  const shortcutHandlersRef = useRef({
    handleStartScan,
    handlePauseScan,
    handleResumeScan,
    handleResetScan
  });
  shortcutHandlersRef.current = {
    handleStartScan,
    handlePauseScan,
    handleResumeScan,
    handleResetScan
  };

  // Native Desktop Keyboard Shortcuts Handler
  useEffect(() => {
    const handleDesktopKeyDown = (e: KeyboardEvent) => {
      if (isRecoveryWizardOpen || isRecoveryWizardStandalone) {
        return;
      }
      // Ignore if user is currently typing in an input or textarea
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }

      // F1: Help Guide Panel
      if (e.key === 'F1') {
        e.preventDefault();
        openSettingsPanel('guide');
        return;
      }

      // F5: Hardware Rescan
      if (e.key === 'F5') {
        e.preventDefault();
        void handleRescanDrives();
        return;
      }

      // Ctrl + K / Cmd + K : Command Palette
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen(prev => !prev);
        return;
      }

      if (e.key === 'Escape' && isCommandPaletteOpen) {
        e.preventDefault();
        setIsCommandPaletteOpen(false);
        return;
      }

      // Ctrl + , : Preferences Panel
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        openSettingsPanel('options', 'general');
        return;
      }

      // Space: Start/Pause Scan
      if (e.code === 'Space') {
        e.preventDefault();
        if (!activeDriveRef.current) return;
        if (scanStatus === 'scanning') {
          shortcutHandlersRef.current.handlePauseScan();
        } else if (scanStatus === 'paused') {
          shortcutHandlersRef.current.handleResumeScan();
        } else {
          shortcutHandlersRef.current.handleStartScan();
        }
        return;
      }

      // R: Reset
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (!activeDriveRef.current) return;
        shortcutHandlersRef.current.handleResetScan();
        return;
      }

      // 1 ~ 0: Sidebar Section Switching
      if (e.key === '1') setActiveTab('fleet');
      if (e.key === '2') setActiveTab('scan');
      if (e.key === '3') setActiveTab('logs');
      if (e.key === '4') setActiveTab('health');
      if (e.key === '5') setActiveTab('smart');
      if (e.key === '6') setActiveTab('history');
      if (e.key === '7') setActiveTab('recovery');
      if (e.key === '8') setActiveTab('tools');
      if (e.key === '0') setActiveTab('settings');
    };

    window.addEventListener('keydown', handleDesktopKeyDown);
    return () => window.removeEventListener('keydown', handleDesktopKeyDown);
  }, [scanStatus, handleRescanDrives, isCommandPaletteOpen, openSettingsPanel, isRecoveryWizardOpen, isRecoveryWizardStandalone]);

  const wizardBadSectorRanges = useMemo(() => {
    const ranges: Array<{ startLba: number; endLba: number }> = [];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.status === 'bad' || b.status === 'critical') {
        ranges.push({ startLba: b.lba, endLba: b.endLba });
      }
    }
    for (const rec of scanRecords) {
      if (rec.driveId !== selectedDriveId || !rec.badLbaList) continue;
      for (const lba of rec.badLbaList) {
        ranges.push({ startLba: lba, endLba: lba });
      }
    }
    return ranges;
  }, [blocks, scanRecords, selectedDriveId]);

  const handleOpenRecoveryWizard = useCallback(
    (options?: RecoveryWizardLaunchOptions) => {
      const presetScenario = options?.presetScenario ?? null;
      const effectiveMode: RecoveryUiMode =
        presetScenario && !isEverydayWizardScenario(presetScenario)
          ? 'expert'
          : options?.uiMode ?? recoveryUiMode;

      if (effectiveMode !== recoveryUiMode || options?.uiMode) {
        setRecoveryUiMode(effectiveMode);
        saveRecoveryUiMode(effectiveMode);
      }

      const savedAt = Date.now();
      try {
        const payload: RecoveryWizardLaunchPayload = {
          selectedDriveId,
          badSectorRanges: wizardBadSectorRanges,
          presetScenario,
          uiMode: effectiveMode,
          readOnlyLocked: recoveryReadOnlyLock,
          openVolumeUnlock: Boolean(options?.openVolumeUnlock),
          savedAt
        };
        safeStorage.setItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage errors
      }

      if (isTauriDesktopRuntime()) {
        void invokeTauriOpenRecoveryWizardWindow(locale).then(opened => {
          if (!opened) {
            setWizardPresetScenario(presetScenario);
            setWizardOpenUnlockOnLaunch(Boolean(options?.openVolumeUnlock));
            setWizardLaunchNonce(prev => prev + 1);
            setIsRecoveryWizardOpen(true);
          }
        });
        return;
      }

      setWizardPresetScenario(presetScenario);
      setWizardOpenUnlockOnLaunch(Boolean(options?.openVolumeUnlock));
      setWizardLaunchNonce(prev => prev + 1);
      setIsRecoveryWizardOpen(true);
    },
    [selectedDriveId, wizardBadSectorRanges, locale, recoveryUiMode, recoveryReadOnlyLock]
  );

  const handleCloseStandaloneWizardWindow = useCallback(() => {
    if (isTauriDesktopRuntime()) {
      void invokeTauriCloseRecoveryWizardWindow().then(closed => {
        if (!closed) {
          try {
            window.close();
          } catch {
            // ignore
          }
          setIsRecoveryWizardStandalone(false);
        }
      });
      return;
    }
    if (typeof window !== 'undefined' && window.location.search.includes('window=recovery-wizard')) {
      const nextUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl || '/');
    }
    setIsRecoveryWizardStandalone(false);
  }, []);

  const commandPaletteActions = useMemo<CommandPaletteAction[]>(() => {
    const en = locale === 'en';
    const actions: CommandPaletteAction[] = [
      { id: 'tab-fleet', label: t(locale, 'tab.fleet'), description: en ? 'Multi-drive fleet dashboard & audit' : '전체 디스크 플릿 비교 대시보드', category: 'navigation', shortcut: '1', keywords: ['fleet', 'all', 'disks'], execute: () => setActiveTab('fleet') },
      { id: 'tab-scan', label: t(locale, 'tab.scan'), description: en ? 'Surface scan & LBA map' : '실시간 표면 검사 및 LBA 맵', category: 'navigation', shortcut: '2', keywords: ['surface', 'lba', 'verify', 'read'], execute: () => setActiveTab('scan') },
      { id: 'tab-logs', label: t(locale, 'tab.logs'), description: en ? 'Real-time error & delay stream' : '결함 및 지연 이벤트 로그', category: 'navigation', shortcut: '3', keywords: ['log', 'error', 'unc'], execute: () => setActiveTab('logs') },
      { id: 'tab-health', label: t(locale, 'tab.health'), description: en ? 'Health score & thermal chart' : '종합 건강도 및 발열 추이', category: 'navigation', shortcut: '4', keywords: ['temp', 'thermal', 'health'], execute: () => setActiveTab('health') },
      { id: 'tab-smart', label: t(locale, 'tab.smart'), description: en ? 'S.M.A.R.T. attributes & self-test' : 'S.M.A.R.T. 속성 및 자가진단', category: 'navigation', shortcut: '5', keywords: ['smart', 'attribute', 'nvme'], execute: () => setActiveTab('smart') },
      { id: 'tab-history', label: t(locale, 'tab.history'), description: en ? 'Scan history & SMART attribute diff' : '검사 기록 및 SMART 변화 대조', category: 'navigation', shortcut: '6', keywords: ['history', 'diff', 'compare'], execute: () => setActiveTab('history') },
      { id: 'tab-recovery', label: t(locale, 'tab.recovery'), description: en ? 'Everyday file/partition recovery & Expert forensic tools' : '일반 삭제·포맷·파티션 복구 및 전문가 도구', category: 'navigation', shortcut: '7', keywords: ['recovery', 'deleted', 'partition', 'forensics', 'repair', 'integrity'], execute: () => setActiveTab('recovery') },
      { id: 'tab-tools', label: t(locale, 'tab.tools'), description: en ? 'Hardware specs, benchmark, USB matrix & watchdog' : '하드웨어 스펙, 벤치마크, USB 매트릭스, 워치독', category: 'navigation', shortcut: '8', keywords: ['hardware', 'tools', 'watchdog'], execute: () => setActiveTab('tools') },
      { id: 'tab-settings', label: t(locale, 'tab.settings'), description: en ? 'Preferences, SMART thresholds, DLL docs & help' : '환경설정, SMART 임계치, DLL 명세 및 도움말', category: 'navigation', shortcut: '0', keywords: ['settings', 'options', 'docs', 'help'], execute: () => setActiveTab('settings') },
      { id: 'tool-recover-deleted', label: en ? 'Recover Deleted Files (Easy Mode)' : '삭제된 파일 되살리기 (일반 복구)', description: en ? 'Recycle Bin, $MFT, FAT32 & ext4 file recovery' : '휴지통 · MFT · FAT32 삭제 파일 원본명 복구', category: 'tools', keywords: ['delete', 'undelete', 'mft', 'fat32', '삭제', '복구'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'deleted_files', uiMode: 'easy' }) },
      { id: 'tool-recover-formatted', label: en ? 'Recover Formatted Drive (Easy Mode)' : '포맷·초기화된 드라이브 복구 (일반 복구)', description: en ? 'Signature recovery for formatted drives & USB' : '포맷된 드라이브 사진·문서·영상 시그니처 복구', category: 'tools', keywords: ['format', 'formatted', 'signature', '포맷', '초기화'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'formatted_drive', uiMode: 'easy' }) },
      { id: 'tool-recover-partition', label: en ? 'Recover Lost / RAW Partition (Easy Mode)' : '사라진 드라이브 · 파티션 복구 (일반 복구)', description: en ? 'GPT/MBR & VBR search and partition repair' : '사라진 드라이브 · RAW 오류 · 파티션 테이블 복구', category: 'tools', keywords: ['partition', 'raw', 'gpt', 'mbr', '파티션'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'lost_partition', uiMode: 'easy' }) },
      { id: 'tool-unlock-encrypted', label: en ? 'Unlock BitLocker / LUKS Encrypted Volume' : 'BitLocker · LUKS 암호화 볼륨 복호화 잠금 해제', description: en ? '48-digit recovery key, passphrase & keyfile in-memory decryption' : '48자리 복구 키 · 암호 · 키파일 메모리 전용 실시간 복호화', category: 'tools', keywords: ['bitlocker', 'luks', 'decrypt', 'unlock', '암호화', '복호화', '잠금해제'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'deleted_files', uiMode: 'easy', openVolumeUnlock: true }) },
      { id: 'tool-integrity', label: t(locale, 'tab.integrity'), description: en ? 'Static archive SHA-256 bit-rot & bad LBA overlap check' : '사진·백업 등 보관용 폴더 손상(Bit-Rot) 및 배드섹터 중첩 점검', category: 'tools', keywords: ['integrity', 'sha256', 'bitrot', 'folder', 'archive', '보관', '손상'], execute: () => openHardwareTool('integrity') },
      { id: 'tool-hw', label: en ? 'Hardware Architecture & Link Speed' : '하드웨어 상세 스펙 및 링크 속도', category: 'tools', keywords: ['pcie', 'sata', 'controller', 'identify'], disabled: !activeDrive, execute: () => openHardwareTool('specs') },
      { id: 'tool-features', label: en ? 'ATA/NVMe Hardware Features (AAM/APM)' : 'ATA/NVMe 기능 제어 (AAM/APM)', category: 'tools', keywords: ['aam', 'apm', 'cache'], disabled: !activeDrive, execute: () => openHardwareTool('features') },
      { id: 'tool-hex', label: en ? 'Raw LBA Hex & MBR/GPT Inspector' : 'LBA 헥스 뷰어 & MBR/GPT 파티션', category: 'tools', keywords: ['hex', 'mbr', 'gpt', 'sector'], disabled: !activeDrive, execute: () => openRecoveryTool('hex', { targetLba: selectedBlock?.lba ?? 0 }) },
      { id: 'tool-bench', label: en ? 'LBA Zone I/O Benchmark Profiler' : '실측 스토리지 I/O 벤치마크 프로파일러', category: 'tools', keywords: ['benchmark', 'iops', 'throughput'], disabled: !activeDrive, execute: () => openHardwareTool('benchmark') },
      { id: 'tool-cloner', label: en ? 'ddrescue LBA Image Cloner' : 'ddrescue LBA 구간 안전 이미지 백업', category: 'tools', keywords: ['clone', 'ddrescue', 'backup'], disabled: !activeDrive, execute: () => openRecoveryTool('cloner', { range: selectedBlock ? { startLba: selectedBlock.lba, endLba: selectedBlock.endLba } : null }) },
      { id: 'tool-tracer', label: en ? 'Affected File Tracer (MFT/FAT)' : '손상 LBA 영향 파일 추적기', category: 'tools', keywords: ['file', 'mft', 'ntfs', 'tracer'], disabled: !activeDrive, execute: () => openRecoveryTool('tracer', { targetLba: selectedBlock?.lba ?? latestBadLba ?? 0 }) },
      { id: 'tool-carving', label: en ? 'Bit Carving & ECC Recovery' : '비트 카빙 & ECC 패리티 수복', category: 'tools', keywords: ['carving', 'recovery', 'ecc'], disabled: !activeDrive, execute: () => openRecoveryTool('carving', { targetLba: latestBadLba ?? selectedBlock?.lba ?? 0 }) },
      { id: 'tool-remap', label: en ? 'S.M.A.R.T. Remap & Zero-Fill Repair' : 'S.M.A.R.T. 섹터 재매핑 & 제로필 수복', category: 'tools', keywords: ['remap', 'zerofill', 'repair'], disabled: !activeDrive, execute: () => openHardwareTool('remap') },
      { id: 'tool-sanitize', label: en ? 'NVMe/ATA Sanitize & TRIM' : 'NVMe/ATA 보안 삭제 & SSD TRIM', category: 'tools', keywords: ['trim', 'sanitize', 'erase'], disabled: !activeDrive, execute: () => openHardwareTool('sanitize') },
      { id: 'tool-usb', label: en ? 'External Storage & USB Scan Matrix' : '외장 장치 및 USB 표면검사 매트릭스', category: 'tools', keywords: ['usb', 'uasp', 'bot', 'external'], execute: () => openExternalDeviceModal('matrix') },
      { id: 'tool-recovery-wizard', label: en ? 'Data Recovery & Expert Forensics Wizard' : '통합 데이터 복구 및 전문가 마법사', category: 'tools', keywords: ['wizard', 'recovery', 'forensics', 'carving', 'sanitize'], execute: () => handleOpenRecoveryWizard() },
      { id: 'tool-parallel', label: en ? 'Parallel Multi-Drive Scanner' : '병렬 다중 드라이브 스캐너', category: 'tools', keywords: ['parallel', 'rayon', 'multi'], execute: () => openHardwareTool('parallel') },
      { id: 'tool-tray', label: en ? 'Background Watchdog & Tray Guardian' : '백그라운드 워치독 & 트레이 가디언', category: 'tools', keywords: ['watchdog', 'tray', 'alert'], execute: () => openHardwareTool('watchdog') },
      { id: 'tool-vendor', label: en ? 'Vendor Specific Diagnostics' : '제조사 특화 펌웨어 진단', category: 'tools', keywords: ['vendor', 'samsung', 'wd'], disabled: !activeDrive, execute: () => openHardwareTool('vendor') },
      { id: 'tool-catalog', label: en ? 'Supported Hardware Catalog' : '지원 하드웨어 카탈로그', category: 'tools', keywords: ['catalog', 'hardware'], execute: () => openHardwareTool('catalog') },
      { id: 'tool-dlldoc', label: en ? 'Native Core & DLL Technical Docs' : '네이티브 코어 & DLL 기술 명세', category: 'tools', keywords: ['dll', 'api', 'docs'], execute: () => openSettingsPanel('dlldocs') },
      { id: 'act-rescan', label: en ? 'Rescan Physical Drives' : '물리 드라이브 전체 재검색', category: 'actions', shortcut: 'F5', keywords: ['rescan', 'refresh'], execute: () => { void handleRescanDrives(); } },
      { id: 'act-report', label: en ? 'Open Diagnostic Report' : '현재 세션 진단 보고서 열기', category: 'actions', keywords: ['report', 'pdf', 'print'], disabled: !activeDrive, execute: handleOpenCurrentReport },
      { id: 'act-export', label: en ? 'Export Results (CSV/JSON/PDF)' : '진단 결과 내보내기 (CSV/JSON/PDF)', category: 'actions', keywords: ['export', 'csv'], disabled: !activeDrive, execute: () => handleOpenExportModal() },
      { id: 'act-options', label: en ? 'Preferences & Thresholds' : '환경설정 및 SMART 임계치', category: 'actions', shortcut: 'Ctrl+,', keywords: ['options', 'settings', 'threshold'], execute: () => openSettingsPanel('options', 'general') },
      { id: 'act-guide', label: en ? 'Diagnostic & Recovery Guide' : '도움말 및 단축키 가이드', category: 'actions', shortcut: 'F1', keywords: ['help', 'guide', 'manual'], execute: () => openSettingsPanel('guide') },
      { id: 'act-theme', label: isDarkMode ? (en ? 'Switch to Light Mode' : '라이트 모드로 전환') : (en ? 'Switch to Dark Mode' : '다크 모드로 전환'), category: 'actions', keywords: ['theme', 'dark', 'light'], execute: () => setIsDarkMode(p => !p) },
      { id: 'act-locale', label: locale === 'ko' ? 'Switch UI Language to English (EN)' : '인터페이스 언어를 한국어(KO)로 전환', category: 'actions', keywords: ['language', 'english', 'korean'], execute: () => handleChangeLocale(locale === 'ko' ? 'en' : 'ko') }
    ];

    drives.forEach(d => {
      actions.push({
        id: `drive-${d.id}`,
        label: `${d.model} (${d.mountPoint || d.hardwareSpecs?.busType || d.type})`,
        description: `${d.capacityGb !== null ? `${d.capacityGb} GB` : 'N/A'} · ${d.healthScore !== null ? `${d.healthScore}%` : 'N/A'}`,
        category: 'drive',
        keywords: [d.model, d.serialNumber, d.type, d.mountPoint || ''],
        execute: () => handleDriveChange(d.id)
      });
    });

    return actions;
  }, [locale, activeDrive, drives, selectedBlock, latestBadLba, isDarkMode, handleRescanDrives, handleChangeLocale, openRecoveryTool, openHardwareTool, openSettingsPanel, openExternalDeviceModal, handleOpenRecoveryWizard]);

  const resolveBadBlocksForRecord = useCallback((record: SavedScanRecord): SectorBlock[] => {
    const liveBad = blocks.filter(b => b.status === 'bad');
    if (activeDriveRef.current?.id === record.driveId) {
      if (record.badCount === 0) return [];
      if (liveBad.length === record.badCount) return liveBad;
    }
    return record.badLbaList.map((lba, idx) => ({
      id: idx,
      lba,
      endLba: lba + 127,
      status: 'bad' as const,
      responseTimeMs: -1,
      errorCode: 'UNC (Recorded Bad LBA)'
    }));
  }, [blocks]);

  if (isRecoveryWizardStandalone) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 font-sans">
        <UserRecoveryWizardModal
          isOpen={true}
          isStandaloneWindow={true}
          onClose={handleCloseStandaloneWizardWindow}
          drives={drives}
          selectedDriveId={standaloneWizardInitialDriveId || selectedDriveId}
          locale={locale}
          badSectorRanges={
            standaloneWizardBadRanges.length > 0 ? standaloneWizardBadRanges : wizardBadSectorRanges
          }
          uiMode={recoveryUiMode}
          onChangeUiMode={handleChangeRecoveryUiMode}
          readOnlyLocked={recoveryReadOnlyLock}
          onToggleReadOnlyLock={handleToggleRecoveryReadOnlyLock}
          presetScenario={standaloneWizardInitialScenario}
          launchNonce={standaloneWizardLaunchNonce}
          onOpenWorkbenchTool={tool => {
            try {
              safeStorage.setItem(
                'disk_scanner_open_workbench_tool',
                JSON.stringify({ tool, savedAt: Date.now() })
              );
            } catch {
              // ignore
            }
            handleCloseStandaloneWizardWindow();
          }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 flex font-sans transition-colors duration-150">
      {/* Left Collapsible Navigation Rail + Mobile Drawer */}
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(p => !p)}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        locale={locale}
        drivesCount={drives.length}
        badCount={badCount}
        errorLogCount={errorLogs.length}
        scanRecordsCount={scanRecords.length}
        isScanning={telemetry.status === 'scanning'}
        healthScore={calculatedHealth}
        isNativeReady={bridgeDiagnostics.tauriAvailable || bridgeDiagnostics.bridgeReachable || isBrowserMountedDrive(activeDrive)}
        watchdogRuleCount={watchdogRules.filter(r => r.enabled).length}
        watchdogAlertCount={watchdogEvents.length}
        hasUpdate={hasUpdate}
        latestVersion={updateRelease?.version}
        onOpenWatchdog={() => openHardwareTool('watchdog')}
        onOpenUpdateModal={() => setIsUpdateModalOpen(true)}
      />

      {/* Right Main Shell Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Streamlined 1-Row 3-Zone Top Context Bar */}
        <Navbar
          drives={drives}
          selectedDriveId={selectedDriveId}
          onSelectDrive={handleDriveChange}
          activeTab={activeTab}
          onToggleMobileMenu={() => setMobileSidebarOpen(true)}
          isDarkMode={isDarkMode}
          onToggleDarkMode={() => setIsDarkMode(!isDarkMode)}
          isMuted={isMuted}
          onToggleMute={handleToggleMute}
          notificationPermission={notificationPermission}
          notificationsEnabled={notificationsEnabled}
          onRequestNotification={handleRequestNotification}
          onToggleNotificationsEnabled={handleToggleNotificationsEnabled}
          currentHealthScore={calculatedHealth}
          onRescanDrives={handleRescanDrives}
          isRescanning={isRescanningDrives}
          onExportResults={() => handleOpenExportModal()}
          onOpenReport={handleOpenCurrentReport}
          locale={locale}
          onChangeLocale={handleChangeLocale}
          onMountLocalImage={() => localImageInputRef.current?.click()}
        />

        {/* Main Workspace Viewport */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3 sm:px-5 py-3.5 sm:py-4 space-y-3">
          <input
            ref={localImageInputRef}
            type="file"
            accept=".img,.dd,.bin,.raw,.iso,.vhd,*/*"
            className="hidden"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) {
                void handleMountLocalImageFile(file);
              }
            }}
          />

          {/* Real-time Alert Banner when Bad Sectors are detected */}
          <AlertBanner
            badCount={badCount}
            latestBadLba={latestBadLba}
            visible={alertBannerVisible}
            onOpenReport={handleOpenCurrentReport}
            onDismiss={() => setAlertBannerVisible(false)}
            notificationPermission={notificationPermission}
            onRequestNotification={handleRequestNotification}
          />

          {/* WinPE Offline Recovery Operational Strip (when running inside WinPE) */}
          {runtimeEnv?.isWinPE && winpeSummary && (
            <section
              aria-label="WinPE Operational Strip"
              className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md px-3.5 py-2.5 space-y-2"
            >
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                  <span className="font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    WinPE ({runtimeEnv.systemDrive}) · {winpeSummary.firmwareMode}
                  </span>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
                  <span className="whitespace-nowrap">
                    RAM 여유 <strong className="font-mono text-slate-900 dark:text-slate-100">{winpeSummary.ramFreeMb.toLocaleString()}</strong> / {winpeSummary.ramTotalMb.toLocaleString()} MB ({winpeSummary.memoryLoadPct}%)
                  </span>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
                  <span className={`whitespace-nowrap ${winpeSummary.lowScratchSpace ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''}`}>
                    {runtimeEnv.systemDrive} 스크래치 <strong className="font-mono">{winpeSummary.xFreeMb.toLocaleString()}</strong> / {winpeSummary.xTotalMb.toLocaleString()} MB
                    {winpeSummary.lowScratchSpace ? ' [여유 공간 부족 주의]' : ''}
                  </span>
                  {winpeSummary.offlineWindowsLetters.length > 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
                      <span className="whitespace-nowrap">
                        오프라인 Windows: <strong className="font-mono text-slate-900 dark:text-slate-100">{winpeSummary.offlineWindowsLetters.join(', ')}</strong>
                      </span>
                    </>
                  )}
                  {winpeSummary.recommendedOutputRoot && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyWinpeOutputPath(winpeSummary.recommendedOutputRoot!)}
                        className="inline-flex items-center gap-1 text-left font-mono text-[11px] text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer whitespace-nowrap"
                        title={en ? 'Click to copy recommended safe recovery output folder' : '클릭하여 권장 안전 복구 저장 경로 복사'}
                      >
                        <HardDrive className="w-3.5 h-3.5 shrink-0" />
                        <span>권장 저장: {winpeSummary.recommendedOutputRoot}</span>
                        <Copy className="w-3 h-3 shrink-0 opacity-75" />
                      </button>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => void handleLoadWinpeDriver()}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                    title={en ? 'Load storage/RAID/VMD .inf driver via drvload.exe' : '스토리지/VMD/RAID 드라이버(.inf) 런타임 로드 (drvload)'}
                  >
                    <Cpu className="w-3.5 h-3.5" />
                    <span>{en ? 'DRV (.inf)' : 'DRV (.inf)'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => void handleSaveWinpeLogs()}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                    title={en ? 'Save diagnostic session log bundle to safe USB folder' : '세션 진단 로그(_logs)를 안전 USB에 저장'}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{en ? 'Save Log' : '로그 저장'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => void handleLaunchWinpeLite()}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                    title={en ? 'Launch ultra-lightweight Pure-Rust WinPE Lite GUI' : '초경량 Pure-Rust WinPE Lite GUI 실행'}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{en ? 'Lite UI' : 'Lite UI'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => void handleLaunchWinpeTool('cmd')}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>CMD</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => void handleLaunchWinpeTool('diskpart')}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    <span>DiskPart</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => void handleRefreshWinpeEnv()}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${winpeBusy ? 'animate-spin' : ''}`} />
                    <span>{en ? 'Refresh PE' : 'PE 새로고침'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => setWinpePowerModalAction('reboot')}
                    className="px-2.5 py-1.5 rounded-md border border-amber-300 dark:border-amber-800/80 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{en ? 'Reboot' : '재부팅'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={winpeBusy}
                    onClick={() => setWinpePowerModalAction('shutdown')}
                    className="px-2.5 py-1.5 rounded-md border border-rose-300 dark:border-rose-800/80 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{en ? 'Shutdown' : '종료'}</span>
                  </button>
                </div>
              </div>

              {winpeActionStatus && (
                <div className={`flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-800 text-xs ${
                  winpeActionStatus.kind === 'error'
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-slate-700 dark:text-slate-300'
                }`}>
                  <span className="truncate">{winpeActionStatus.message}</span>
                  <button
                    type="button"
                    onClick={() => setWinpeActionStatus(null)}
                    className="p-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                    aria-label="Dismiss WinPE status"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Browser Empty State & Immediate Image Mount / Native Tauri Guide */}
          {!['history', 'fleet', 'recovery', 'tools', 'settings'].includes(activeTab) && !activeDrive && (
            <section className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-5 sm:p-7 space-y-5">
              {isInitialProbing ? (
                <div className="py-10 flex flex-col items-center justify-center text-center space-y-2.5">
                  <RefreshCw className="w-6 h-6 text-blue-500 animate-spin" />
                <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  스토리지 장치 및 OPFS 이미지 확인 중...
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                  <div className="space-y-1">
                    <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                      {locale === 'en' ? 'Mount Disk Image or Connect Physical Drive' : '디스크 이미지 마운트 또는 물리 디스크 연결'}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                      {locale === 'en'
                        ? 'Create a real OPFS 8MB FAT32 diagnostic volume or load a local .img/.dd/.bin file to run Surface Scan, Hex/GPT, Bit Carving, File Tracer, SMART Remap, and ddrescue cloning right in your browser.'
                        : '브라우저에서 8MB FAT32 진단 이미지를 즉시 생성·마운트하거나 로컬 디스크 이미지(.img/.dd/.bin)를 열어 표면 검사, Hex/GPT, 비트 카빙, 파일 추적, 리맵 및 ddrescue 복제를 바로 실행할 수 있습니다.'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleMountOpfsDiagnosticDrive()}
                      disabled={isMountingImage}
                      className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Database className={`w-3.5 h-3.5 ${isMountingImage ? 'animate-spin' : ''}`} />
                      <span>{locale === 'en' ? 'Mount 8MB FAT32 Diagnostic Volume' : '진단용 이미지 생성 및 마운트 (OPFS 8MB)'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => localImageInputRef.current?.click()}
                      disabled={isMountingImage}
                      className="px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>{locale === 'en' ? 'Mount Local Image (.img/.dd)' : '로컬 이미지 마운트 (.img/.dd)'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenRecoveryWizard()}
                      className="px-3.5 py-2 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      <span>{locale === 'en' ? 'Recovery Wizard' : '복구 마법사'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void checkNativeEngineConnection(true)}
                      disabled={bridgeDiagnostics.checking}
                      className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${bridgeDiagnostics.checking ? 'animate-spin' : ''}`} />
                      <span>{locale === 'en' ? 'Recheck Native' : '장치 재확인'}</span>
                    </button>
                  </div>
                </div>

                {/* Live Runtime Connection Diagnostic Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-md divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
                  <div className="p-3 space-y-0.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {runtimeEnv?.isWinPE ? 'WinPE 복구 에디션' : 'Tauri 데스크톱 IPC'}
                    </div>
                    <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {bridgeDiagnostics.tauriAvailable
                        ? runtimeEnv?.isWinPE
                          ? `WinPE (${runtimeEnv.systemDrive})`
                          : runtimeEnv?.edition === 'portable-standalone'
                          ? '연결됨 (Portable)'
                          : '연결됨'
                        : '미감지'}
                    </div>
                  </div>
                  <div className="p-3 space-y-0.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">로컬 Win32 브릿지</div>
                    <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {bridgeDiagnostics.bridgeReachable ? '연결됨' : '미연결'}
                    </div>
                  </div>
                  <div className="p-3 space-y-0.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">확인 시각</div>
                    <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {bridgeDiagnostics.checkedAt
                        ? new Date(bridgeDiagnostics.checkedAt).toLocaleTimeString('ko-KR', { hour12: false })
                        : '-'}
                    </div>
                  </div>
                </div>

                {/* Concise Native Launch Instructions */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-1">
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      1. Tauri 데스크톱 앱 실행
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">
                      <code className="font-mono font-semibold text-slate-800 dark:text-slate-200">DiskBadSectorScanner.exe</code>를 관리자 권한으로 실행하세요.
                    </p>
                  </div>

                  <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-1">
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      2. 개발 환경 실행
                    </div>
                    <pre className="px-2.5 py-1.5 rounded bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto">
                      npm run tauri:dev
                    </pre>
                  </div>
                </div>

                {scanRecords.length > 0 && (
                  <div className="pt-2 flex items-center justify-between border-t border-slate-200 dark:border-slate-800 text-xs">
                    <span className="text-slate-500 dark:text-slate-400">
                      저장된 검사 기록 <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{scanRecords.length}건</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTab('history')}
                      className="inline-flex items-center gap-1 font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      <span>기록 보기</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {/* Tab 1: Live Surface Scan View — Persistent Compact Controls + 5 Single-Screen Sub-Tabs */}
        {activeTab === 'scan' && activeDrive && (
          <div className="w-full space-y-2.5">
            {/* Persistent Top Telemetry & Playback Controls Strip */}
            <TelemetryPanel
              drive={activeDrive}
              telemetry={telemetry}
              scanMode={scanMode}
              onChangeScanMode={setScanMode}
              scanSpeedMultiplier={scanSpeedMultiplier}
              onChangeSpeedMultiplier={setScanSpeedMultiplier}
              onStart={handleStartScan}
              onPause={handlePauseScan}
              onResume={handleResumeScan}
              onStop={handleStopScan}
              onReset={handleResetScan}
              onOpenReport={handleOpenCurrentReport}
              onExportResults={() => handleOpenExportModal()}
              activeUsbPolicy={activeUsbPolicy}
              sectionMode="controls_only"
            />

            {/* Resumable Scan Checkpoint Banner */}
            {!activeTask && resumableCheckpoint && (
              <div className="p-2.5 rounded-md border border-blue-500/40 bg-blue-50/70 dark:bg-blue-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-bold text-blue-800 dark:text-blue-200 flex items-center gap-1.5">
                    <RotateCcw className="w-3.5 h-3.5 text-blue-500" />
                    <span>{t(locale, 'checkpoint.found')}</span>
                  </div>
                  <div className="text-[11px] font-mono text-blue-700/80 dark:text-blue-300/80 tabular-nums">
                    {resumableCheckpoint.testType.toUpperCase()} ({resumableCheckpoint.scanMode}) ·{' '}
                    {Math.round((resumableCheckpoint.completedSteps / Math.max(1, resumableCheckpoint.totalSteps)) * 100)}% ({resumableCheckpoint.completedSteps}/{resumableCheckpoint.totalSteps}) ·{' '}
                    {new Date(resumableCheckpoint.savedAt).toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleResumeFromCheckpoint}
                    className="px-3 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer whitespace-nowrap"
                  >
                    {t(locale, 'checkpoint.resume')}
                  </button>
                  <button
                    type="button"
                    onClick={handleDiscardCheckpoint}
                    className="px-3 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold cursor-pointer whitespace-nowrap"
                  >
                    {t(locale, 'checkpoint.discard')}
                  </button>
                </div>
              </div>
            )}

            {/* Sub-Tab Navigation Bar: Separates Map, Graph, Analytics, Hardware/Queue, and Config into Single-Screen Views */}
            <div className="flex items-center justify-between gap-2 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg p-1.5 shadow-xs overflow-x-auto">
              <div className="flex items-center gap-1 shrink-0" role="tablist" aria-label={en ? 'Surface scan views' : '디스크 표면검사 세부 탭'}>
                {(
                  [
                    {
                      id: 'map',
                      label: en ? 'LBA Sector Map' : 'LBA 섹터 지도',
                      icon: <Crosshair className="w-3.5 h-3.5 shrink-0" />,
                      meta: `${blocks.length >= 1000 ? `${Math.round(blocks.length / 1000)}k` : blocks.length}`
                    },
                    {
                      id: 'graph',
                      label: en ? 'Speed Graph & Buckets' : '속도 그래프 · 지연 구간',
                      icon: <Activity className="w-3.5 h-3.5 shrink-0" />,
                      meta: badCount > 0 ? `${badCount} BAD` : undefined
                    },
                    {
                      id: 'analytics',
                      label: en ? 'Histogram & Predictive' : '응답 통계 · 열화 예측',
                      icon: <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                    },
                    {
                      id: 'hardware',
                      label: en ? 'Hardware & Task Queue' : '하드웨어 상태 · 작업 큐',
                      icon: <Cpu className="w-3.5 h-3.5 shrink-0" />,
                      meta: tasks.length > 0 ? `${tasks.length}` : undefined
                    },
                    {
                      id: 'config',
                      label: en ? 'Scan Config & Method' : '검사 설정 · 방식',
                      icon: <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                    }
                  ] as const
                ).map(tab => {
                  const isActive = surfaceScanSubTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setSurfaceScanSubTab(tab.id)}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {tab.icon}
                      <span>{tab.label}</span>
                      {'meta' in tab && tab.meta && (
                        <span
                          className={`text-[10px] font-mono tabular-nums ${
                            isActive ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          ({tab.meta})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="hidden xl:flex items-center gap-2 pr-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                <span className="font-semibold text-slate-700 dark:text-slate-200 truncate max-w-[180px]">
                  {activeDrive.model}
                </span>
                <span aria-hidden="true">·</span>
                <span>{activeDrive.capacityGb !== null ? `${activeDrive.capacityGb}GB` : 'N/A'}</span>
                <span aria-hidden="true">·</span>
                <span className="uppercase">{selectedTestType}</span>
              </div>
            </div>

            {/* Sub-Tab 1: LBA Sector Map (Full Single-Screen Canvas / Tile Visualizer) */}
            {surfaceScanSubTab === 'map' && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md text-[11px]">
                  <div className="flex items-center gap-2 flex-wrap font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span className="font-bold text-slate-800 dark:text-slate-100">
                      {activeTask ? activeTask.testType.toUpperCase() : selectedTestType.toUpperCase()}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      {lbaRangeMode === 'lba'
                        ? `LBA #${customLbaStart.toLocaleString()}~#${customLbaEnd.toLocaleString()}`
                        : `${Math.max(0, Math.min(95, rangeStartPct))}~${Math.max(Math.max(0, Math.min(95, rangeStartPct)) + 1, Math.min(100, rangeEndPct))}%`}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      임계 {effectiveLatencyThresholds.slowMs}/{effectiveLatencyThresholds.criticalMs}ms
                    </span>
                    {activeBucketFilter && (
                      <>
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <button
                          type="button"
                          onClick={() => setActiveBucketFilter(null)}
                          className="text-blue-600 dark:text-blue-400 font-bold hover:underline cursor-pointer"
                          title="지연 구간 필터 해제"
                        >
                          필터: {activeBucketFilter} ✕
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="inline-flex border border-slate-200 dark:border-slate-700 rounded overflow-hidden">
                      {(
                        [
                          { id: 'standard', label: en ? 'Std 1-Pt · 1k' : '빠른 1점 · 1k' },
                          { id: 'multi_point', label: en ? 'Precision 3-Pt · 5k' : '꼼꼼 3점 · 5k' },
                          { id: 'exhaustive_drill', label: en ? 'Drill 5-Pt+CRC · 20k' : '정밀 5점 · 20k' },
                          { id: 'full_surface', label: en ? 'Full 100% · 50k' : '전체 100% · 50k' }
                        ] as const
                      ).map(p => (
                        <button
                          key={p.id}
                          type="button"
                          disabled={scanStatus === 'scanning'}
                          onClick={() => applyPrecisionPreset(p.id)}
                          title={`선택 시 LBA 지도 셀 ${resolveRecommendedBlockCount(p.id).toLocaleString()}개${surfacePrecisionOptions.autoSyncResolution !== false ? ' 자동 적용' : ''}`}
                          className={`px-2 py-0.5 text-[10px] font-semibold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            surfacePrecisionOptions.precisionLevel === p.id
                              ? p.id === 'full_surface'
                                ? 'bg-blue-600 text-white'
                                : 'bg-emerald-600 text-white'
                              : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setActiveTab('logs')}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <span>오류 기록</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <SectorGrid
                  blocks={blocks}
                  activeBlockIndex={activeBlockIndex}
                  selectedBlock={selectedBlock}
                  onSelectBlock={b => setSelectedBlock(b)}
                  queuedRepairBlockIds={queuedRepairBlockIds}
                  onToggleQueueBlock={handleToggleRepairQueueBlock}
                  onBulkSelectRepairBlocks={handleBulkSelectRepairBlocks}
                  onClearRepairQueue={handleClearRepairQueue}
                  onOpenRemapWithQueue={() => openHardwareTool('remap')}
                  onTriggerBitCarving={lba => openRecoveryTool('carving', { targetLba: lba })}
                  onOpenHexInspector={lba => openRecoveryTool('hex', { targetLba: lba })}
                  onTraceLbaFile={lba => openRecoveryTool('tracer', { targetLba: lba })}
                  onCloneLbaRange={range => openRecoveryTool('cloner', { range })}
                  onOpenRemapForBlock={(blockId, lba) => {
                    setQueuedRepairBlockIds(prev => (prev.includes(blockId) ? prev : [...prev, blockId]));
                    openHardwareTool('remap', { targetLba: lba });
                  }}
                  onReprobeBlock={handleReprobeBlockPrecision}
                  isReprobingBlockId={isReprobingBlockId}
                  effectiveSlowMs={effectiveLatencyThresholds.slowMs}
                  effectiveCriticalMs={effectiveLatencyThresholds.criticalMs}
                />
              </div>
            )}

            {/* Sub-Tab 2: Real-Time Speed Graph & HDDScan 7-Bucket Latency Counters */}
            {surfaceScanSubTab === 'graph' && (
              <div className="space-y-2.5">
                <ResponseBucketsBar
                  buckets={activeTask ? activeTask.buckets : createEmptyResponseBuckets()}
                  activeBucket={activeBucketFilter}
                  onSelectBucket={handleSelectBucket}
                />

                <LbaGraphView
                  trace={activeTask ? activeTask.lbaTrace : []}
                  blocks={blocks}
                  testType={activeTask ? activeTask.testType : selectedTestType}
                  totalSectors={activeDrive.totalSectors || 0}
                  slowThresholdMs={effectiveLatencyThresholds.slowMs}
                  criticalThresholdMs={effectiveLatencyThresholds.criticalMs}
                  onSelectBlock={b => {
                    setSelectedBlock(b);
                    setSurfaceScanSubTab('map');
                  }}
                />

                <div className="p-2.5 rounded-md bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <div className="flex items-center gap-2 flex-wrap font-mono tabular-nums">
                    <span className="font-sans font-semibold text-slate-700 dark:text-slate-300">요약:</span>
                    <span className={`font-bold ${badCount > 0 ? 'text-red-500' : 'text-emerald-500'}`}>
                      불량 {badCount}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">|</span>
                    <span className="text-amber-500 font-bold">느림 {slowCount + criticalCount}</span>
                    <span className="text-slate-300 dark:text-slate-700">|</span>
                    <span className="text-emerald-500 font-bold">정상 {goodCount + normalCount}</span>
                    <span className="text-slate-300 dark:text-slate-700">|</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      세부 점검 {(telemetry.subProbesExecuted ?? 0).toLocaleString()}회
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setSurfaceScanSubTab('map')}
                      className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer transition-colors"
                    >
                      <span>LBA 지도에서 보기</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('logs')}
                      className="inline-flex items-center gap-1 font-bold text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 cursor-pointer transition-colors"
                    >
                      <span>오류 기록 보기</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Sub-Tab 3: D3 Latency Histogram & Z-Score Predictive Failure Analysis */}
            {surfaceScanSubTab === 'analytics' && (
              <LatencyHistogramDashboard
                blocks={blocks}
                drive={activeDrive}
                activeMethodId={selectedMethodId}
                scanMode={scanMode}
                isScanning={scanStatus === 'scanning'}
                onSelectBlock={b => {
                  setSelectedBlock(b);
                  setSurfaceScanSubTab('map');
                }}
                onStartScan={() => {
                  setSurfaceScanSubTab('map');
                  handleStartScan();
                }}
                onOpenRemapModal={() => openHardwareTool('remap')}
                onDegradationWarning={handleDegradationWarning}
              />
            )}

            {/* Sub-Tab 4: Hardware Vitals, Multi-Task Queue & Thermal Monitor */}
            {surfaceScanSubTab === 'hardware' && (
              <div className="space-y-3">
                <TelemetryPanel
                  drive={activeDrive}
                  telemetry={telemetry}
                  scanMode={scanMode}
                  onChangeScanMode={setScanMode}
                  scanSpeedMultiplier={scanSpeedMultiplier}
                  onChangeSpeedMultiplier={setScanSpeedMultiplier}
                  onStart={handleStartScan}
                  onPause={handlePauseScan}
                  onResume={handleResumeScan}
                  onStop={handleStopScan}
                  onReset={handleResetScan}
                  onOpenReport={handleOpenCurrentReport}
                  onExportResults={() => handleOpenExportModal()}
                  activeUsbPolicy={activeUsbPolicy}
                  sectionMode="hardware_only"
                />

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                  <div className="lg:col-span-6">
                    <TaskManagerPanel
                      tasks={tasks}
                      activeTaskId={activeTask?.id || null}
                      onSelectTask={taskId => {
                        const found = tasks.find(t => t.id === taskId);
                        setActiveTaskId(taskId);
                        if (found && found.driveId !== selectedDriveId) setSelectedDriveId(found.driveId);
                      }}
                      onPauseTask={handlePauseTask}
                      onResumeTask={handleResumeTask}
                      onStopTask={handleStopTask}
                      onRemoveTask={handleRemoveTask}
                      onClearFinished={handleClearFinishedTasks}
                    />
                  </div>
                  <div className="lg:col-span-6">
                    <ThermalMonitorWidget
                      drives={drives}
                      activeDriveId={activeDrive.id}
                      historyByDrive={thermalHistoryByDrive}
                      isTauriRuntime={isTauriRuntime}
                      isPollingEnabled={isThermalPolling}
                      onTogglePolling={() => setIsThermalPolling(prev => !prev)}
                      onPollNow={() => void handlePollTemperatures()}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Sub-Tab 5: Scan Method, Precision Engine, Range & Cell Density Configuration */}
            {surfaceScanSubTab === 'config' && (
              <div className="space-y-2.5">
                <ScanMethodSelector
                  activeDrive={activeDrive}
                  activeMethodId={selectedMethodId}
                  onSelectMethod={setSelectedMethodId}
                  isScanning={scanStatus === 'scanning'}
                  blocks={blocks}
                  onRepairSectors={handleRepairSectors}
                  onOpenRemapModal={() => openHardwareTool('remap')}
                  activeUsbPolicy={activeUsbPolicy}
                  isUsbPolicyManual={Boolean(usbPolicyOverrides[activeDrive.id])}
                  onOpenUsbMatrix={() => openExternalDeviceModal('matrix')}
                />

                <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
                  <div className="flex items-center justify-between pb-2.5 border-b border-slate-200 dark:border-slate-800 gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <SlidersHorizontal className="w-4 h-4 text-blue-500" />
                      <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {en ? 'Surface Scan Configuration & Precision Engine' : '표면 검사 방법 및 정밀도 설정'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openSettingsPanel('guide')}
                        className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        {en ? 'Glossary & Help' : '쉬운 용어 · 도움말'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSurfaceScanSubTab('map')}
                        className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                      >
                        {en ? 'View LBA Map →' : 'LBA 지도로 돌아가기 →'}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    {/* Left Column: Precision Depth, Coverage, Granular Tuners & Latency Overrides */}
                    <div className="lg:col-span-7 space-y-3">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                          {en ? 'Surface Probing Precision Profile' : '검사 깊이 선택 (속도 vs 꼼꼼함)'}
                        </label>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          적용 기준: 느림 {effectiveLatencyThresholds.slowMs}ms · 심각 {effectiveLatencyThresholds.criticalMs}ms
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(
                          [
                            {
                              id: 'standard',
                              title: '빠른 표본 검사 (1지점 · 1,000셀)',
                              sub: '구역 앞쪽(64KB)만 빠르게 읽어 전체 상태를 신속 파악'
                            },
                            {
                              id: 'multi_point',
                              title: '꼼꼼 표본 검사 (3지점 · 5,000셀)',
                              sub: '앞·중간·끝 3곳을 확인하고 느리면 자동 재검사'
                            },
                            {
                              id: 'exhaustive_drill',
                              title: '초정밀 + 변조 확인 (5지점 · 20,000셀)',
                              sub: '5곳 점검 + 3회 재확인 + 두 번 읽어 데이터 변조(CRC) 점검'
                            },
                            {
                              id: 'full_surface',
                              title: '전체 100% 빠짐없이 (50,000셀)',
                              sub: '건너뛰는 구역 없이 처음~끝 전수 검사 (1TB HDD 1~2시간)'
                            }
                          ] as const
                        ).map(preset => {
                          const selected = surfacePrecisionOptions.precisionLevel === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => applyPrecisionPreset(preset.id)}
                              className={`text-left p-2.5 rounded-md border transition-colors cursor-pointer ${
                                selected
                                  ? preset.id === 'full_surface'
                                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/35 text-blue-900 dark:text-blue-200'
                                    : 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-200'
                                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                              }`}
                            >
                              <div className="text-xs font-bold">{preset.title}</div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                                {preset.sub}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {coverageEstimate && (
                        <div className="px-3 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-700 dark:text-slate-300">
                            <span className="font-sans font-bold">
                              {coverageEstimate.isFullSurface ? '전체 실제 검사 비율' : '표본 검사 비율'}:
                            </span>
                            <span className={coverageEstimate.isFullSurface ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-amber-600 dark:text-amber-400 font-bold'}>
                              {coverageEstimate.coveragePercent >= 1
                                ? `${coverageEstimate.coveragePercent.toFixed(1)}%`
                                : `${coverageEstimate.coveragePercent.toFixed(3)}%`}
                            </span>
                            <span className="text-slate-400">·</span>
                            <span>
                              실제 판독 {(coverageEstimate.estimatedReadBytes / (1024 * 1024 * 1024) >= 1
                                ? `${(coverageEstimate.estimatedReadBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
                                : `${(coverageEstimate.estimatedReadBytes / (1024 * 1024)).toFixed(1)} MB`)} /{' '}
                              {((coverageEstimate.targetSectors * (activeDrive.hardwareSpecs?.logicalSectorSize || 512)) / (1024 * 1024 * 1024)).toFixed(1)} GB
                            </span>
                          </div>
                          <div className="text-slate-600 dark:text-slate-400">
                            예상 소요:{' '}
                            <b className="text-slate-900 dark:text-slate-100">
                              {coverageEstimate.estimatedSeconds >= 3600
                                ? `${Math.floor(coverageEstimate.estimatedSeconds / 3600)}시간 ${Math.floor((coverageEstimate.estimatedSeconds % 3600) / 60)}분`
                                : coverageEstimate.estimatedSeconds >= 60
                                ? `${Math.floor(coverageEstimate.estimatedSeconds / 60)}분 ${coverageEstimate.estimatedSeconds % 60}초`
                                : `${coverageEstimate.estimatedSeconds}초`}
                            </b>
                          </div>
                        </div>
                      )}

                      {/* Granular Precision Tuners */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-1">
                          <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                            {surfacePrecisionOptions.precisionLevel === 'full_surface'
                              ? '구역당 확인 지점 (전체 100% 활성)'
                              : '구역당 확인 지점 수'}
                          </div>
                          <div className="grid grid-cols-3 gap-1 font-mono">
                            {([1, 3, 5] as const).map(n => (
                              <button
                                key={n}
                                type="button"
                                onClick={() =>
                                  setSurfacePrecisionOptions(prev => ({
                                    ...prev,
                                    precisionLevel: prev.precisionLevel === 'full_surface' ? (n === 1 ? 'standard' : 'multi_point') : prev.precisionLevel,
                                    subSamplesPerBlock: n
                                  }))
                                }
                                className={`py-1 rounded text-[11px] font-bold cursor-pointer border ${
                                  surfacePrecisionOptions.precisionLevel !== 'full_surface' &&
                                  surfacePrecisionOptions.subSamplesPerBlock === n
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {n}지점
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-1">
                          <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">느린 구역 자동 재확인</div>
                          <div className="grid grid-cols-3 gap-1 font-mono">
                            {([0, 2, 3] as const).map(r => (
                              <button
                                key={r}
                                type="button"
                                onClick={() => setSurfacePrecisionOptions(prev => ({ ...prev, anomalyReVerifyRetries: r }))}
                                className={`py-1 rounded text-[11px] font-bold cursor-pointer border ${
                                  surfacePrecisionOptions.anomalyReVerifyRetries === r
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {r === 0 ? '끄기' : `${r}회`}
                              </button>
                            ))}
                          </div>
                        </div>

                        <label className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center justify-between gap-2 cursor-pointer">
                          <div>
                            <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200">불량 위치 자동 좁히기</div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">고장 시작 지점 정밀 추적</div>
                          </div>
                          <input
                            type="checkbox"
                            checked={surfacePrecisionOptions.enableBinaryDrilldown}
                            onChange={e =>
                              setSurfacePrecisionOptions(prev => ({ ...prev, enableBinaryDrilldown: e.target.checked }))
                            }
                            className="w-4 h-4 accent-blue-600 cursor-pointer"
                          />
                        </label>

                        <label className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center justify-between gap-2 cursor-pointer">
                          <div>
                            <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200">데이터 변조 이중 확인</div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">두 번 읽어 숨은 손상(CRC) 점검</div>
                          </div>
                          <input
                            type="checkbox"
                            checked={surfacePrecisionOptions.enableCrcStabilityCheck}
                            onChange={e =>
                              setSurfacePrecisionOptions(prev => ({ ...prev, enableCrcStabilityCheck: e.target.checked }))
                            }
                            className="w-4 h-4 accent-blue-600 cursor-pointer"
                          />
                        </label>
                      </div>

                      {/* Latency Threshold Custom Overrides */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
                        <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                          <span className="text-slate-500 text-[10px] font-sans font-semibold">느림 기준(ms)</span>
                          <input
                            type="number"
                            min={2}
                            max={5000}
                            placeholder={`자동 (${effectiveLatencyThresholds.slowMs})`}
                            value={surfacePrecisionOptions.slowThresholdOverrideMs ?? ''}
                            onChange={e => {
                              const val = e.target.value.trim();
                              setSurfacePrecisionOptions(prev => ({
                                ...prev,
                                slowThresholdOverrideMs: val === '' ? undefined : Math.max(2, Number(val) || 2)
                              }));
                            }}
                            className="w-20 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums"
                          />
                        </label>
                        <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                          <span className="text-slate-500 text-[10px] font-sans font-semibold">심각 기준(ms)</span>
                          <input
                            type="number"
                            min={10}
                            max={10000}
                            placeholder={`자동 (${effectiveLatencyThresholds.criticalMs})`}
                            value={surfacePrecisionOptions.criticalThresholdOverrideMs ?? ''}
                            onChange={e => {
                              const val = e.target.value.trim();
                              setSurfacePrecisionOptions(prev => ({
                                ...prev,
                                criticalThresholdOverrideMs: val === '' ? undefined : Math.max(10, Number(val) || 10)
                              }));
                            }}
                            className="w-20 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setSurfacePrecisionOptions(prev => ({
                              ...prev,
                              slowThresholdOverrideMs: undefined,
                              criticalThresholdOverrideMs: undefined
                            }))
                          }
                          className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-sans text-[11px] font-semibold cursor-pointer"
                        >
                          기본 기준 복원
                        </button>
                      </div>
                    </div>

                    {/* Right Column: Surface Test Mode, Target Range, Cell Density & Start Action */}
                    <div className="lg:col-span-5 space-y-3 lg:border-l lg:border-slate-200 dark:lg:border-slate-800 lg:pl-4">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                          {en ? 'Surface Test Method (HDDScan Standard)' : '검사 동작 방식 선택 (읽기·검증·쓰기)'}
                        </label>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              { id: 'verify', label: '자체 검증 (Verify)', sub: '디스크 내부 오류 확인' },
                              { id: 'read', label: '순차 읽기 (Read)', sub: '일반 읽기 속도·오류 확인' },
                              { id: 'butterfly', label: '왕복 점검 (Butterfly)', sub: '바깥↔안쪽 헤드 점검' },
                              { id: 'erase', label: '안전 쓰기 (Erase)', sub: '빈 외장 디스크 쓰기 점검' }
                            ] as { id: SurfaceTestType; label: string; sub: string }[]
                          ).map(mode => {
                            const selected = selectedTestType === mode.id;
                            return (
                              <button
                                key={mode.id}
                                type="button"
                                onClick={() => setSelectedTestType(mode.id)}
                                className={`text-left p-2 rounded-md border transition-colors cursor-pointer ${
                                  selected
                                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/45 text-blue-700 dark:text-blue-300 font-bold'
                                    : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                <div className="text-xs font-mono font-bold">{mode.label}</div>
                                <div className="text-[10px] text-slate-500 dark:text-slate-400">{mode.sub}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                            {en ? 'Scan Target Range' : '검사할 범위 선택'}
                          </label>
                          <div className="inline-flex border border-slate-200 dark:border-slate-700 rounded overflow-hidden text-[10px]">
                            <button
                              type="button"
                              onClick={() => setLbaRangeMode('percent')}
                              className={`px-2 py-0.5 font-semibold cursor-pointer ${
                                lbaRangeMode === 'percent'
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              비율 (%)
                            </button>
                            <button
                              type="button"
                              onClick={() => setLbaRangeMode('lba')}
                              className={`px-2 py-0.5 font-semibold cursor-pointer ${
                                lbaRangeMode === 'lba'
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              정확한 위치 (LBA)
                            </button>
                          </div>
                        </div>

                        {lbaRangeMode === 'percent' ? (
                          <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                            <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                              <span className="text-slate-500 text-[10px]">시작 %</span>
                              <input
                                type="number"
                                min={0}
                                max={95}
                                value={rangeStartPct}
                                onChange={e => {
                                  const parsed = Number(e.target.value);
                                  const nextStart = Number.isFinite(parsed) ? Math.max(0, Math.min(95, Math.round(parsed))) : 0;
                                  setRangeStartPct(nextStart);
                                  if (rangeEndPct <= nextStart) setRangeEndPct(Math.min(100, nextStart + 5));
                                }}
                                className="w-16 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                              />
                            </label>
                            <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                              <span className="text-slate-500 text-[10px]">종료 %</span>
                              <input
                                type="number"
                                min={5}
                                max={100}
                                value={rangeEndPct}
                                onChange={e => {
                                  const parsed = Number(e.target.value);
                                  const nextEnd = Number.isFinite(parsed) ? Math.max(5, Math.min(100, Math.round(parsed))) : 100;
                                  setRangeEndPct(nextEnd);
                                  if (rangeStartPct >= nextEnd) setRangeStartPct(Math.max(0, nextEnd - 5));
                                }}
                                className="w-16 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                              />
                            </label>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                              <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                                <span className="text-slate-500 text-[10px]">시작 LBA</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={Math.max(0, (activeDrive.totalSectors || 1) - 1)}
                                  value={customLbaStart}
                                  onChange={e => {
                                    const maxS = Math.max(0, (activeDrive.totalSectors || 1) - 1);
                                    const val = Math.max(0, Math.min(maxS, Math.floor(Number(e.target.value) || 0)));
                                    setCustomLbaStart(val);
                                    if (customLbaEnd < val) setCustomLbaEnd(val);
                                  }}
                                  className="w-24 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                                />
                              </label>
                              <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                                <span className="text-slate-500 text-[10px]">종료 LBA</span>
                                <input
                                  type="number"
                                  min={customLbaStart}
                                  max={Math.max(0, (activeDrive.totalSectors || 1) - 1)}
                                  value={customLbaEnd}
                                  onChange={e => {
                                    const maxS = Math.max(0, (activeDrive.totalSectors || 1) - 1);
                                    const val = Math.max(customLbaStart, Math.min(maxS, Math.floor(Number(e.target.value) || 0)));
                                    setCustomLbaEnd(val);
                                  }}
                                  className="w-24 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                                />
                              </label>
                            </div>
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <button
                                type="button"
                                disabled={isProbingPartitions}
                                onClick={() => void handleDetectPartitionBounds()}
                                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[10px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                              >
                                {isProbingPartitions ? '파티션 조회 중...' : '파티션 LBA 경계 자동 탐지'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setCustomLbaStart(0);
                                  setCustomLbaEnd(Math.max(0, (activeDrive.totalSectors || 1) - 1));
                                }}
                                className="text-[10px] font-mono text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                              >
                                전체 LBA (0~{Math.max(0, (activeDrive.totalSectors || 1) - 1).toLocaleString()})
                              </button>
                            </div>
                            {detectedPartitions.length > 0 && (
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {detectedPartitions.map((part, idx) => (
                                  <button
                                    key={`${part.scheme}-${part.index}-${idx}`}
                                    type="button"
                                    onClick={() => {
                                      const maxS = Math.max(0, (activeDrive.totalSectors || 1) - 1);
                                      setCustomLbaStart(Math.max(0, Math.min(maxS, part.startLba)));
                                      setCustomLbaEnd(Math.max(0, Math.min(maxS, part.endLba)));
                                    }}
                                    className="px-2 py-0.5 rounded border border-blue-500/30 bg-blue-50 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-900/40 text-[10px] font-mono text-blue-700 dark:text-blue-300 cursor-pointer tabular-nums"
                                  >
                                    {part.name} ({part.startLba.toLocaleString()}~{part.endLba.toLocaleString()} · {part.sizeGb}GB)
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                            {en ? 'LBA Map Cell Density (1k – 50k Cells)' : 'LBA 지도 셀 갯수 (최대 50k)'}
                          </label>
                          <div className="flex items-center gap-2">
                            {blocks.length > 0 && (
                              <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                셀당 ~{Math.max(1, (blocks[0].endLba - blocks[0].lba + 1)).toLocaleString()} 섹터
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const nextSync = !(surfacePrecisionOptions.autoSyncResolution !== false);
                                setSurfacePrecisionOptions(prev => ({
                                  ...prev,
                                  autoSyncResolution: nextSync
                                }));
                                if (nextSync) {
                                  setScanBlockCount(resolveRecommendedBlockCount(surfacePrecisionOptions.precisionLevel));
                                }
                              }}
                              aria-pressed={surfacePrecisionOptions.autoSyncResolution !== false}
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                                surfacePrecisionOptions.autoSyncResolution !== false
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                              title="검사 깊이를 바꿀 때 LBA 지도 셀 갯수를 자동으로 함께 조정합니다"
                            >
                              {en
                                ? surfacePrecisionOptions.autoSyncResolution !== false
                                  ? 'Auto Sync ON'
                                  : 'Manual Pin'
                                : surfacePrecisionOptions.autoSyncResolution !== false
                                ? '정밀도 자동 연동'
                                : '수동 고정'}
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-6 gap-1">
                          {SURFACE_RESOLUTION_OPTIONS.map(cnt => (
                            <button
                              key={cnt}
                              type="button"
                              onClick={() => {
                                setSurfacePrecisionOptions(prev => ({
                                  ...prev,
                                  autoSyncResolution: false
                                }));
                                setScanBlockCount(cnt);
                              }}
                              className={`py-1.5 rounded text-xs font-mono font-bold transition-colors cursor-pointer border ${
                                scanBlockCount === cnt
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              {cnt >= 1000 ? `${cnt / 1000}k` : cnt}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            createAndEnqueueTask(true);
                            setSurfaceScanSubTab('map');
                          }}
                          className="w-full py-2 px-4 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer inline-flex items-center justify-center gap-1.5"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>{en ? 'Start Scan & View LBA Map' : '즉시 정밀 검사 실행 및 LBA 지도 보기'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Error Logs & Activity Stream View */}
        {activeTab === 'logs' && activeDrive && (
          <div className="space-y-3">
            <HighRiskSectorClusterWidget
              logs={errorLogs}
              onSelectLba={(lba) => {
                const found = blocks.find(b => b.lba === lba);
                if (found) setSelectedBlock(found);
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
              }}
              onTraceRange={(startLba, endLba) => openRecoveryTool('tracer', { targetLba: startLba })}
              onCloneRange={(startLba, endLba) => openRecoveryTool('cloner', { range: { startLba, endLba } })}
              onOpenHex={(lba) => openRecoveryTool('hex', { targetLba: lba })}
            />

            <ErrorLogStream
              logs={errorLogs}
              onClearLogs={() => setErrorLogs([])}
              onSelectLogLba={(lba) => {
                const found = blocks.find(b => b.lba === lba);
                if (found) setSelectedBlock(found);
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
              }}
              onTraceLogLba={(lba) => openRecoveryTool('tracer', { targetLba: lba })}
              onOpenHexLogLba={(lba) => openRecoveryTool('hex', { targetLba: lba })}
              onCloneLogLba={(lba) => openRecoveryTool('cloner', { range: { startLba: lba, endLba: lba + 2048 } })}
            />

            {/* Action Card when errors exist */}
            {badCount > 0 && (
              <div className="p-4 rounded-md bg-white dark:bg-[#0F172A] border border-red-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="font-bold text-red-600 dark:text-red-400 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-red-500" />
                    <span>배드섹터 {badCount}개 검출</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    제로필 수복 또는 비트 카빙 복구를 실행할 수 있습니다.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => {
                      const badLba = latestBadLba ?? blocks.find(b => b.status === 'bad')?.lba ?? blocks[0]?.lba ?? 0;
                      openRecoveryTool('carving', { targetLba: badLba });
                    }}
                    className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold transition-colors cursor-pointer"
                  >
                    비트 카빙 수복
                  </button>
                  <button
                    onClick={() => openHardwareTool('remap')}
                    className="px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white font-bold transition-colors cursor-pointer"
                  >
                    S.M.A.R.T. 제로필 재할당
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Health Summary & Temperature Trend Dashboard */}
        {activeTab === 'health' && activeDrive && (
          <HealthSummaryDashboard
            drive={activeDrive}
            telemetry={telemetry}
            calculatedHealth={calculatedHealth}
            blocks={blocks}
            activeMethodId={selectedMethodId}
            scanMode={scanMode}
            scanRecords={scanRecords}
            smartSnapshots={smartSnapshots}
            customSmartThresholds={customSmartThresholds}
            userSmartAliases={userSmartAliases}
            onUpdateUserSmartAliases={handleUpdateUserSmartAliases}
            onLinkSmartThresholdRule={handleLinkSmartThresholdRule}
            onRecordSmartSnapshot={handleRecordSmartSnapshot}
            onOpenThresholdSettings={() => openSettingsPanel('options', 'smart_thresholds')}
            onSelectBlock={(b) => {
              setSelectedBlock(b);
              setSurfaceScanSubTab('map');
              setActiveTab('scan');
            }}
            onStartScan={() => {
              setSurfaceScanSubTab('map');
              setActiveTab('scan');
              handleStartScan();
            }}
            onRefreshSmart={() => {
              void handleRescanDrives();
            }}
            onOpenVendorModal={() => openHardwareTool('vendor')}
            onOpenRemapModal={() => openHardwareTool('remap')}
            onOpenHardwareDetails={() => openHardwareTool('specs')}
            viewMode="health_only"
          />
        )}

        {/* Tab 4: S.M.A.R.T. Attributes & Hardware Self-Test View */}
        {activeTab === 'smart' && activeDrive && (
          <div className="space-y-3">
            <HealthSummaryDashboard
              drive={activeDrive}
              telemetry={telemetry}
              calculatedHealth={calculatedHealth}
              scanRecords={scanRecords}
              smartSnapshots={smartSnapshots}
              customSmartThresholds={customSmartThresholds}
              userSmartAliases={userSmartAliases}
              onUpdateUserSmartAliases={handleUpdateUserSmartAliases}
              onLinkSmartThresholdRule={handleLinkSmartThresholdRule}
              onRecordSmartSnapshot={handleRecordSmartSnapshot}
              onOpenThresholdSettings={() => openSettingsPanel('options', 'smart_thresholds')}
              onStartScan={() => {
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
                handleStartScan();
              }}
              onRefreshSmart={() => {
                void handleRescanDrives();
                setSmartLogRefreshSignal(prev => prev + 1);
              }}
              onOpenVendorModal={() => openHardwareTool('vendor')}
              onOpenRemapModal={() => openHardwareTool('remap')}
              onOpenHardwareDetails={() => openHardwareTool('specs')}
              onOpenFeaturesModal={() => openHardwareTool('features')}
              viewMode="smart_only"
              isTauriRuntime={isTauriRuntime}
              smartSelfTestState={smartSelfTestByDrive[activeDrive.id] || null}
              onRunSmartSelfTest={type => void handleRunSmartSelfTest(type)}
              onPollSmartSelfTest={() => void handlePollSmartSelfTest(activeDrive.id)}
              smartLogRefreshSignal={smartLogRefreshSignal}
            />
          </div>
        )}

        {/* Tab 5: History & Comparison Dashboard */}
        {activeTab === 'history' && (
          <HistoryAndComparison
            records={scanRecords}
            onDeleteRecord={(id) => {
              setScanRecords(prev => prev.filter(r => r.id !== id));
            }}
            onClearAll={() => {
              setScanRecords([]);
            }}
            onViewRecordReport={(record) => {
              setActiveReportRecord(record);
            }}
            onExportRecord={(record) => {
              handleOpenExportModal(record);
            }}
          />
        )}

        {/* Tab 6: Multi-Drive Fleet Overview Dashboard */}
        {activeTab === 'fleet' && (
          <Suspense fallback={null}>
            <FleetOverviewDashboard
              drives={drives}
              selectedDriveId={selectedDriveId}
              locale={locale}
              isRescanning={isRescanningDrives}
              onRescanDrives={handleRescanDrives}
              onSelectDriveForScan={(driveId) => {
                handleDriveChange(driveId);
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
              }}
              onOpenHardwareDetails={(driveId) => {
                handleDriveChange(driveId);
                openHardwareTool('specs');
              }}
              onOpenUsbMatrix={(driveId) => {
                handleDriveChange(driveId);
                openExternalDeviceModal('matrix');
              }}
              onBatchQuickAudit={(driveIds) => {
                driveIds.forEach(dId => {
                  createAndEnqueueTask(true, 'verify', { overrideDriveId: dId, overrideScanMode: 'quick' });
                });
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
              }}
              onOpenParallelScan={() => openHardwareTool('parallel')}
            />
          </Suspense>
        )}

        {/* Inline Pure Forensic & Recovery Workbench */}
        {activeTab === 'recovery' && (
          <Suspense fallback={null}>
            <RecoveryWorkbench
              activeTool={activeRecoveryTool}
              onSelectTool={setActiveRecoveryTool}
              uiMode={recoveryUiMode}
              onChangeUiMode={handleChangeRecoveryUiMode}
              readOnlyLocked={recoveryReadOnlyLock}
              onToggleReadOnlyLock={handleToggleRecoveryReadOnlyLock}
              onOpenHardwareMaintenanceTool={tool => openHardwareTool(tool)}
              activeDrive={activeDrive}
              drives={drives}
              scanningDriveIds={tasks.filter(t => t.status === 'running').map(t => t.driveId)}
              blocks={blocks}
              errorLogs={errorLogs}
              scanRecords={scanRecords}
              locale={locale}
              hexInspectorTargetLba={hexInspectorTargetLba}
              bitCarvingTargetLba={bitCarvingTargetLba}
              fileTracerTargetLba={fileTracerTargetLba}
              lbaClonerRange={lbaClonerRange}
              onRepairSectors={handleRepairSectors}
              onOpenHexInspector={(lba) => openRecoveryTool('hex', { targetLba: lba })}
              onOpenLbaCloner={(range) => openRecoveryTool('cloner', { range })}
              onRescanDrives={handleRescanDrives}
              isRescanning={isRescanningDrives}
              onOpenRecoveryWizard={(options) => handleOpenRecoveryWizard(options)}
              onMountOpfsDiagnosticDrive={handleMountOpfsDiagnosticDrive}
              onMountLocalImage={() => localImageInputRef.current?.click()}
            />
          </Suspense>
        )}

        {/* Tab 9: Inline Hardware, Maintenance & Watchdog Tools Workbench */}
        {activeTab === 'tools' && (
          <Suspense fallback={null}>
            <HardwareToolsWorkbench
              activeTool={activeHardwareTool}
              onSelectTool={setActiveHardwareTool}
              drives={drives}
              activeDrive={activeDrive}
              selectedDriveId={selectedDriveId}
              telemetry={telemetry}
              blocks={blocks}
              errorLogs={errorLogs}
              badLbaHistory={scanRecords.flatMap(r => r.badLbaList || [])}
              locale={locale}
              highestTemp={currentTemp}
              hasBadSector={badCount > 0}
              externalTab={externalModalTab}
              usbPolicyOverrides={usbPolicyOverrides}
              watchdogRules={watchdogRules}
              watchdogEvents={watchdogEvents}
              userSmartAliases={userSmartAliases}
              smartRemapTargetLba={smartRemapTargetLba}
              queuedRepairBlockIds={queuedRepairBlockIds}
              readOnlyLocked={recoveryReadOnlyLock}
              onToggleReadOnlyLock={handleToggleRecoveryReadOnlyLock}
              onUnlockReadOnly={handleUnlockRecoveryReadOnlyLock}
              onSyncRepairQueue={setQueuedRepairBlockIds}
              onRepairSectors={handleRepairSectors}
              onNotifyIntegrityAlert={(title, body, severity) => dispatchNotification(title, body, severity)}
              onSelectDrive={handleDriveChange}
              onEjectDrive={handleEjectDrive}
              onRescanDrives={handleRescanDrives}
              isRescanning={isRescanningDrives}
              onApplyUsbMatrixPolicy={handleApplyUsbMatrixPolicy}
              onBenchmarkComplete={handleBenchmarkComplete}
              onTriggerNotification={dispatchNotification}
              onUpdateWatchdogRules={handleUpdateWatchdogRules}
              onClearWatchdogEvents={handleClearWatchdogEvents}
              onRunWatchdogNow={runWatchdogEvaluation}
              onOpenHexInspector={(lba = 0) => openRecoveryTool('hex', { targetLba: lba })}
              onOpenLbaCloner={(range) => openRecoveryTool('cloner', { range })}
              onOpenFileTracer={(lba) => openRecoveryTool('tracer', { targetLba: lba })}
              onOpenRemapModal={() => openHardwareTool('remap')}
              onOpenSanitizeTrim={() => openHardwareTool('sanitize')}
              onMountOpfsDiagnosticDrive={handleMountOpfsDiagnosticDrive}
              onMountLocalImage={() => localImageInputRef.current?.click()}
            />
          </Suspense>
        )}

        {/* Tab 10: Inline Settings, Native DLL Specs, User Guide & About */}
        {activeTab === 'settings' && (
          <Suspense fallback={null}>
            <SettingsWorkbench
              activePanel={activeSettingsPanel}
              onSelectPanel={setActiveSettingsPanel}
              optionsInitialSubTab={optionsModalInitialTab}
              locale={locale}
              isDarkMode={isDarkMode}
              onToggleDarkMode={() => setIsDarkMode(!isDarkMode)}
              isMuted={isMuted}
              onToggleMute={handleToggleMute}
              notificationPermission={notificationPermission}
              notificationsEnabled={notificationsEnabled}
              onRequestNotification={handleRequestNotification}
              onToggleNotificationsEnabled={handleToggleNotificationsEnabled}
              scanSpeedMultiplier={scanSpeedMultiplier}
              onChangeSpeedMultiplier={setScanSpeedMultiplier}
              isAutoRepairMode={isAutoRepairMode}
              onToggleAutoRepairMode={handleToggleAutoRepairMode}
              customSmartThresholds={customSmartThresholds}
              onUpdateCustomSmartThresholds={handleUpdateCustomSmartThresholds}
              customSmartAliases={userSmartAliases}
              activeDriveSmartAttributes={activeDrive?.smartAttributes || []}
              scanRecords={scanRecords}
              onImportMigration={handleImportMigration}
              onChangeLocale={handleChangeLocale}
              minimizeToTray={minimizeToTray}
              onToggleMinimizeToTray={() => setMinimizeToTray(p => !p)}
              nativeOsNotificationsEnabled={nativeOsNotificationsEnabled}
              onToggleNativeOsNotifications={() => setNativeOsNotificationsEnabled(p => !p)}
              onTestNativeOsNotification={() => {
                void invokeTauriNativeNotification(
                  'Disk Bad Sector Scanner Test Alert',
                  locale === 'en'
                    ? 'Native OS Watchdog notification channel is active.'
                    : '네이티브 OS 워치독 알림 채널이 정상 작동 중입니다.',
                  'info'
                );
              }}
              onOpenVendorDiagnostics={() => openHardwareTool('vendor')}
              onOpenSupportedCatalog={() => openHardwareTool('catalog')}
              onOpenUpdateModal={() => setIsUpdateModalOpen(true)}
            />
          </Suspense>
        )}
      </main>

      {/* Background Telemetry Refresh for Tray Guardian & Dashboard */}
      <BackgroundTelemetryRefresher
        drives={drives}
        onUpdateDrives={setDrives}
        isScanning={scanStatus === 'scanning'}
        isActive={
          (activeTab === 'tools' && activeHardwareTool === 'watchdog') ||
          activeTab === 'health' ||
          activeTab === 'smart' ||
          activeTab === 'fleet'
        }
      />

      {/* Transient Dialogs Only (Report, Export, Completion Summary, Update, Command Palette) */}
      <Suspense fallback={null}>
        {activeReportRecord && (
          <ReportModal
            record={activeReportRecord}
            badBlocks={resolveBadBlocksForRecord(activeReportRecord)}
            onClose={() => setActiveReportRecord(null)}
          />
        )}

        {completedSummaryRecord && (
          <ScanCompletionSummaryModal
            isOpen={!!completedSummaryRecord}
            record={completedSummaryRecord}
            onClose={() => setCompletedSummaryRecord(null)}
            onOpenFullReport={(rec) => {
              setActiveReportRecord(rec);
            }}
            onOpenRepair={() => openHardwareTool('remap')}
          />
        )}

        {exportTargetRecord && (
          <ExportModal
            isOpen={!!exportTargetRecord}
            record={exportTargetRecord}
            badBlocks={resolveBadBlocksForRecord(exportTargetRecord)}
            onClose={() => setExportTargetRecord(null)}
          />
        )}

        {isUpdateModalOpen && (
          <UpdateModal
            isOpen={isUpdateModalOpen}
            release={updateRelease}
            currentVersion={PROJECT_INFO.version}
            source={updateSource}
            errorMessage={updateErrorMessage}
            onClose={() => setIsUpdateModalOpen(false)}
            onCheckAgain={() => checkUpdates(true)}
          />
        )}

        {isCommandPaletteOpen && (
          <CommandPaletteModal
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            actions={commandPaletteActions}
            locale={locale}
          />
        )}

        <UserRecoveryWizardModal
          isOpen={isRecoveryWizardOpen}
          isStandaloneWindow={false}
          onClose={() => setIsRecoveryWizardOpen(false)}
          drives={drives}
          selectedDriveId={selectedDriveId}
          locale={locale}
          badSectorRanges={wizardBadSectorRanges}
          uiMode={recoveryUiMode}
          onChangeUiMode={handleChangeRecoveryUiMode}
          readOnlyLocked={recoveryReadOnlyLock}
          onToggleReadOnlyLock={handleToggleRecoveryReadOnlyLock}
          presetScenario={wizardPresetScenario}
          openUnlockOnLaunch={wizardOpenUnlockOnLaunch}
          launchNonce={wizardLaunchNonce}
          onOpenWorkbenchTool={tool => {
            setIsRecoveryWizardOpen(false);
            openRecoveryTool(tool);
          }}
        />
      </Suspense>

      {/* WinPE Power Action Confirmation Modal (wpeutil reboot / shutdown) */}
      {winpePowerModalAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="winpe-power-modal-title"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                <h2 id="winpe-power-modal-title" className="text-base font-bold">
                  {winpePowerModalAction === 'reboot'
                    ? en ? 'Confirm WinPE Reboot' : 'WinPE 시스템 재부팅 확인'
                    : en ? 'Confirm WinPE Shutdown' : 'WinPE 시스템 종료 확인'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setWinpePowerModalAction(null)}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 space-y-2 leading-relaxed">
              <p>
                {winpePowerModalAction === 'reboot'
                  ? en
                    ? 'Execute wpeutil reboot to restart this WinPE session? Any unsaved data stored on the volatile X: RAM disk will be lost.'
                    : 'wpeutil reboot 명령으로 시스템을 재부팅하시겠습니까? 휘발성 X: RAM 디스크에 임시 저장된 미백업 데이터는 즉시 소실됩니다.'
                  : en
                  ? 'Execute wpeutil shutdown to power off this WinPE session? Any unsaved data stored on the volatile X: RAM disk will be lost.'
                  : 'wpeutil shutdown 명령으로 시스템 전원을 끄시겠습니까? 휘발성 X: RAM 디스크에 임시 저장된 미백업 데이터는 즉시 소실됩니다.'}
              </p>
              {tasks.some(t => t.status === 'scanning') && (
                <p className="font-semibold text-rose-700 dark:text-rose-400">
                  {en
                    ? 'Warning: A surface scan task is currently active.'
                    : '주의: 현재 표면 검사 작업이 진행 중입니다.'}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setWinpePowerModalAction(null)}
                className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                {en ? 'Cancel' : '취소'}
              </button>
              <button
                type="button"
                disabled={winpeBusy}
                onClick={() => void handleConfirmWinpePower()}
                className={`px-3.5 py-2 rounded-md text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 ${
                  winpePowerModalAction === 'shutdown'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : 'bg-amber-600 hover:bg-amber-500'
                }`}
              >
                {winpePowerModalAction === 'reboot'
                  ? en ? 'Reboot Now' : '재부팅 실행'
                  : en ? 'Shutdown Now' : '종료 실행'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Compact Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800/80 py-2 bg-white/70 dark:bg-[#0F172A]/70 text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-[1440px] mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-medium text-slate-700 dark:text-slate-300">
            {PROJECT_INFO.appName} {PROJECT_INFO.version}
          </span>

          <div className="flex flex-wrap items-center justify-center gap-3 text-[11px]">
            <a
              href={PROJECT_INFO.developer.blogUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-amber-500 dark:hover:text-amber-400 font-mono transition-colors"
            >
              <BookOpen className="w-3.5 h-3.5 text-amber-500" />
              <span>Blog</span>
            </a>
            <a
              href={PROJECT_INFO.developer.affiliation.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-blue-500 dark:hover:text-blue-400 font-mono transition-colors"
            >
              <Building2 className="w-3.5 h-3.5 text-blue-500" />
              <span>CISNet</span>
            </a>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => checkUpdates(true)}
              className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:border-blue-500 text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3 h-3 text-blue-500" />
              <span>업데이트 확인</span>
            </button>
            <button
              onClick={() => openSettingsPanel('about')}
              className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              정보
            </button>
          </div>
        </div>
      </footer>

      {/* Bottom Status Bar */}
      <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-3 py-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2 overflow-x-auto select-none tabular-nums">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${
              !activeDrive ? 'bg-amber-500' :
              scanStatus === 'scanning' ? 'bg-blue-500' :
              scanStatus === 'paused' ? 'bg-amber-500' :
              scanStatus === 'completed' ? 'bg-emerald-500' :
              'bg-slate-400'
            }`} />
            <span className="font-semibold text-slate-700 dark:text-slate-200 font-sans">
              {
                !activeDrive ? '이미지/장치 대기' :
                scanStatus === 'scanning' ? `검사 중 (${scannedPercentage.toFixed(1)}%)` :
                scanStatus === 'paused' ? '일시 정지' :
                scanStatus === 'completed' ? '완료' :
                '준비'
              }
            </span>
          </div>

          <span className="text-slate-300 dark:text-slate-700">|</span>
          <span className="truncate max-w-[240px]">
            {activeDrive
              ? `${activeDrive.name} (${activeDrive.capacityGb !== null ? `${activeDrive.capacityGb} GB` : 'N/A'})`
              : '장착된 디스크 또는 이미지 없음'}
          </span>

          {activeDrive && (
            <>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">|</span>
              <span className="hidden sm:inline">LBA 0~{(activeDrive.totalSectors || 0).toLocaleString()}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span className="hidden md:inline text-emerald-600 dark:text-emerald-400 font-semibold">
            {activeDrive
              ? isBrowserMountedDrive(activeDrive)
                ? 'Browser OPFS / File.slice()'
                : activeDrive.hardwareSpecs?.probeMethod || 'Tauri IPC'
              : 'OPFS / Tauri IPC'}
          </span>
          <span className="text-slate-300 dark:text-slate-700 hidden md:inline">|</span>
          <span>건강: <strong className={calculatedHealth === null ? 'text-slate-400' : calculatedHealth >= 80 ? 'text-emerald-500' : 'text-red-500'}>{calculatedHealth !== null ? `${calculatedHealth}%` : 'N/A'}</strong></span>
          <span className="text-slate-300 dark:text-slate-700">|</span>
          <span>온도: <strong>{currentTemp !== null ? `${currentTemp.toFixed(0)}°C` : 'N/A'}</strong></span>
        </div>
      </div>
      </div>
    </div>
  );
}

/**
 * Lightweight background component that periodically polls hardware temperatures (every 10s)
 * and runs a cached full drive/SMART refresh every 30s when no surface scan is running.
 */
function BackgroundTelemetryRefresher({
  drives,
  onUpdateDrives,
  isActive,
  isScanning
}: {
  drives: DiskDrive[];
  onUpdateDrives: React.Dispatch<React.SetStateAction<DiskDrive[]>>;
  isActive: boolean;
  isScanning: boolean;
}) {
  const drivesRef = useRef<DiskDrive[]>(drives);
  drivesRef.current = drives;
  const isScanningRef = useRef<boolean>(isScanning);
  isScanningRef.current = isScanning;
  const inFlightRef = useRef<boolean>(false);
  const tickRef = useRef<number>(0);
  const hasDrives = drives.length > 0;

  useEffect(() => {
    if (!isActive || !hasDrives) return;

    const interval = setInterval(async () => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      tickRef.current += 1;
      try {
        const snapshot = drivesRef.current;
        if (snapshot.length === 0) return;

        // Every 3rd tick (30s) when idle, do a full S.M.A.R.T. & drive inventory check
        if (tickRef.current % 3 === 0 && !isScanningRef.current) {
          const updated = await rescanAllDrives(snapshot, false);
          if (updated.length === 0) return;

          onUpdateDrives(prev => {
            const prevById = new Map<string, DiskDrive>(prev.map(d => [d.id, d] as const));
            let hasChanged = updated.length !== prev.length;

            const merged = updated.map(nextDrive => {
              const existing = prevById.get(nextDrive.id);
              if (!existing) {
                hasChanged = true;
                return nextDrive;
              }
              const smartSig = (d: DiskDrive) =>
                d.smartAttributes.map(a => `${a.id}:${a.current}:${a.raw}`).join('|');

              if (
                existing.temperatureC !== nextDrive.temperatureC ||
                existing.healthScore !== nextDrive.healthScore ||
                existing.powerOnHours !== nextDrive.powerOnHours ||
                smartSig(existing) !== smartSig(nextDrive)
              ) {
                hasChanged = true;
              }

              return {
                ...nextDrive,
                hardwareSpecs: nextDrive.hardwareSpecs
                  ? {
                      ...nextDrive.hardwareSpecs,
                      currentTempC:
                        nextDrive.hardwareSpecs.currentTempC ?? existing.hardwareSpecs?.currentTempC,
                      measuredKernelLatencyUs:
                        existing.hardwareSpecs?.measuredKernelLatencyUs ??
                        nextDrive.hardwareSpecs.measuredKernelLatencyUs,
                      measuredSequentialReadMbSec:
                        existing.hardwareSpecs?.measuredSequentialReadMbSec ??
                        nextDrive.hardwareSpecs.measuredSequentialReadMbSec,
                      measuredSequentialWriteMbSec:
                        existing.hardwareSpecs?.measuredSequentialWriteMbSec ??
                        nextDrive.hardwareSpecs.measuredSequentialWriteMbSec,
                      measuredRandom4kReadIops:
                        existing.hardwareSpecs?.measuredRandom4kReadIops ??
                        nextDrive.hardwareSpecs.measuredRandom4kReadIops
                    }
                  : existing.hardwareSpecs
              };
            });

            return hasChanged ? merged : prev;
          });
          return;
        }

        // Otherwise run lightweight non-blocking temperature poll only
        const physicalIndices = snapshot
          .map(d => getDriveIndexFromId(d))
          .filter((idx): idx is number => idx !== null);
        if (physicalIndices.length === 0) return;

        const temps = await queryTauriPollTemperatures(physicalIndices);
        if (temps.length === 0) return;

        const tempByIdx = new Map<number, number>();
        for (const item of temps) {
          if (item.temperatureC !== null) {
            tempByIdx.set(item.driveIndex, item.temperatureC);
          }
        }
        if (tempByIdx.size === 0) return;

        onUpdateDrives(prev => {
          let changed = false;
          const next = prev.map(d => {
            const idx = getDriveIndexFromId(d);
            if (idx === null) return d;
            const nextTemp = tempByIdx.get(idx);
            if (nextTemp === undefined || nextTemp === d.temperatureC) return d;
            changed = true;
            return {
              ...d,
              temperatureC: nextTemp,
              hardwareSpecs: d.hardwareSpecs
                ? { ...d.hardwareSpecs, currentTempC: nextTemp }
                : d.hardwareSpecs
            };
          });
          return changed ? next : prev;
        });
      } catch {
        // Silent background error
      } finally {
        inFlightRef.current = false;
      }
    }, 10000);

    return () => clearInterval(interval);
  }, [isActive, hasDrives, onUpdateDrives]);

  return null;
}

