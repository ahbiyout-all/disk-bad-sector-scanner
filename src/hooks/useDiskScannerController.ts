import { useState, useEffect, useRef, useCallback } from 'react';
import {
  DiskDrive,
  HardwareToolTab,
  MainAppTab,
  RecoveryToolTab,
  SavedScanRecord,
  SectorBlock,
  SettingsPanelTab,
  SpecializedScanMethodId,
  SurfaceScanPrecisionLevel
} from '../types';
import type { OptionsModalSubTab } from '../components/OptionsModal';
import type { ExternalDeviceModalTab } from '../components/ExternalDeviceModal';
import type { GuidedGoalId } from '../components/GuidedGoalCards';
import { soundManager } from '../utils/audio';
import { createScanRecordFromSession } from '../utils/reportGenerator';
import { saveCustomSmartThresholds } from '../utils/smartThresholds';
import { saveUserSmartAliases } from '../utils/smartAttributeCatalog';
import { getDefaultMethodForDrive } from '../utils/scanProfiles';
import { invokeTauriNativeNotification } from '../utils/nativeDriveEngine';
import { safeStorage } from '../utils/safeStorage';
import { DiskSentinelMigrationBundle, mergeScanRecords } from '../utils/dataMigration';
import { DriveVerdictActionId } from '../utils/driveVerdict';
import { saveRecoveryUiMode } from '../utils/recoveryUiMode';
import { findBlockContainingLba } from '../utils/sectorGridViewport';

import { useAppPreferences } from './useAppPreferences';
import { useHardwareDrives } from './useHardwareDrives';
import { useWinpeSession } from './useWinpeSession';
import { useSurfaceScanEngine } from './useSurfaceScanEngine';
import { useWatchdogAndHistory } from './useWatchdogAndHistory';
import { useRecoveryWizardController } from './useRecoveryWizardController';
import { useCommandPaletteAndShortcuts } from './useCommandPaletteAndShortcuts';
import { useHardwareSafetyEffects } from './useHardwareSafetyEffects';

export type SurfaceScanSubTab = 'map' | 'graph' | 'analytics' | 'hardware' | 'config';

export interface ActiveSessionScanMeta {
  scanMode: 'quick' | 'full';
  methodId: SpecializedScanMethodId;
  precisionLevel: SurfaceScanPrecisionLevel;
  targetBlockRange?: { startBlock: number; endBlock: number };
}

/**
 * Resolves effective scan mode, algorithm, precision, and block range from the active task
 * when present, falling back to the workbench defaults.
 */
export function resolveActiveSessionScanMeta(params: {
  activeTask?: {
    scanMode: 'quick' | 'full';
    methodId: SpecializedScanMethodId;
    precisionOptions?: { precisionLevel?: SurfaceScanPrecisionLevel };
    startBlock: number;
    endBlock: number;
  } | null;
  scanMode: 'quick' | 'full';
  selectedMethodId: SpecializedScanMethodId;
  precisionLevel: SurfaceScanPrecisionLevel;
}): ActiveSessionScanMeta {
  const { activeTask, scanMode, selectedMethodId, precisionLevel } = params;
  return {
    scanMode: activeTask ? activeTask.scanMode : scanMode,
    methodId: activeTask ? activeTask.methodId : selectedMethodId,
    precisionLevel: activeTask?.precisionOptions?.precisionLevel ?? precisionLevel,
    targetBlockRange: activeTask
      ? { startBlock: activeTask.startBlock, endBlock: activeTask.endBlock }
      : undefined
  };
}

/**
 * Resolves bad-sector blocks for a saved scan record, preferring live blocks when the
 * active drive and fault count match, otherwise synthesizing recorded UNC entries.
 */
export function resolveBadBlocksForScanRecord(
  record: SavedScanRecord,
  liveBlocks: SectorBlock[],
  activeDriveId?: string | null
): SectorBlock[] {
  const liveBad = liveBlocks.filter(b => b.status === 'bad');
  if (activeDriveId && activeDriveId === record.driveId) {
    if (record.badCount === 0) return [];
    if (liveBad.length === record.badCount && liveBad.length === record.badLbaList.length) {
      const recordedSet = new Set(record.badLbaList);
      if (liveBad.every(b => recordedSet.has(b.lba))) {
        return liveBad;
      }
    }
  }
  return record.badLbaList.map((lba, idx) => ({
    id: idx,
    lba,
    endLba: lba + 127,
    status: 'bad' as const,
    responseTimeMs: -1,
    errorCode: 'UNC (Recorded Bad LBA)'
  }));
}

/**
 * Builds a SavedScanRecord snapshot for the currently active drive session.
 */
export function buildCurrentSessionRecord(
  activeDrive: DiskDrive,
  meta: ActiveSessionScanMeta,
  blocks: SectorBlock[],
  elapsedSeconds: number
): SavedScanRecord {
  return createScanRecordFromSession(
    activeDrive,
    meta.scanMode,
    blocks,
    elapsedSeconds,
    meta.methodId,
    meta.precisionLevel,
    meta.targetBlockRange
  );
}

/**
 * Central application orchestration hook decoupling navigation, workbench routing,
 * modal targets, cross-hook bridges, and action handlers from App.tsx.
 */
export function useDiskScannerController() {
  const prefs = useAppPreferences();
  const { locale, isDarkMode } = prefs;
  const en = locale === 'en';

  // Navigation & Workbench UI State
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => safeStorage.getItem('disk_scanner_sidebar_collapsed') === 'true'
  );
  useEffect(() => {
    safeStorage.setItem('disk_scanner_sidebar_collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);
  const [smartLogRefreshSignal, setSmartLogRefreshSignal] = useState<number>(0);

  const [activeTab, setActiveTab] = useState<MainAppTab>('scan');
  const [surfaceScanSubTab, setSurfaceScanSubTab] = useState<SurfaceScanSubTab>('map');
  const [activeRecoveryTool, setActiveRecoveryTool] = useState<RecoveryToolTab>('hex');
  const [activeHardwareTool, setActiveHardwareTool] = useState<HardwareToolTab>('specs');
  const [activeSettingsPanel, setActiveSettingsPanel] = useState<SettingsPanelTab>('options');
  const [externalModalTab, setExternalModalTab] = useState<ExternalDeviceModalTab>('connected');

  const [activeReportRecord, setActiveReportRecord] = useState<SavedScanRecord | null>(null);
  const [exportTargetRecord, setExportTargetRecord] = useState<SavedScanRecord | null>(null);
  const [completedSummaryRecord, setCompletedSummaryRecord] = useState<SavedScanRecord | null>(null);

  const [bitCarvingTargetLba, setBitCarvingTargetLba] = useState<number>(0);
  const [hexInspectorTargetLba, setHexInspectorTargetLba] = useState<number>(0);
  const [lbaClonerRange, setLbaClonerRange] = useState<{ startLba: number; endLba: number } | null>(null);
  const [repairTargetRange, setRepairTargetRange] = useState<{ startLba: number; endLba: number } | null>(null);
  const [fileTracerTargetLba, setFileTracerTargetLba] = useState<number>(0);
  const [optionsModalInitialTab, setOptionsModalInitialTab] = useState<OptionsModalSubTab>('general');
  const [smartRemapTargetLba, setSmartRemapTargetLba] = useState<number | null>(null);
  const [focusLbaSignal, setFocusLbaSignal] = useState<{ lba: number; seq: number } | null>(null);

  const setSelectedMethodIdBridgeRef = useRef<(id: SpecializedScanMethodId) => void>(() => {});
  const onScanCompletedBridgeRef = useRef<(rec: SavedScanRecord) => void>(() => {});

  // 1. Hardware & Browser Image Mount Hook
  const hardware = useHardwareDrives({
    dispatchNotification: prefs.dispatchNotification,
    onDriveAutoSelected: drive => {
      setSelectedMethodIdBridgeRef.current(getDefaultMethodForDrive(drive));
    },
    onSmartLogRefreshNeeded: () => {
      setSmartLogRefreshSignal(prev => prev + 1);
    }
  });

  // 2. Surface Scan Engine & Task Orchestration Hook
  const scanEngine = useSurfaceScanEngine({
    drives: hardware.drives,
    setDrives: hardware.setDrives,
    drivesRef: hardware.drivesRef,
    activeDrive: hardware.activeDrive,
    activeDriveRef: hardware.activeDriveRef,
    usbPolicyOverrides: hardware.usbPolicyOverrides,
    activeTab,
    surfaceScanSubTab,
    setSurfaceScanSubTab,
    setDetectedPartitions: hardware.setDetectedPartitions,
    dispatchNotification: prefs.dispatchNotification,
    onRescanDrives: hardware.handleRescanDrives,
    onScanCompleted: record => onScanCompletedBridgeRef.current(record)
  });

  setSelectedMethodIdBridgeRef.current = scanEngine.setSelectedMethodId;

  // 3. WinPE Offline Recovery Session Hook
  const winpe = useWinpeSession({
    runtimeEnv: hardware.runtimeEnv,
    setRuntimeEnv: hardware.setRuntimeEnv,
    activeDrive: hardware.activeDrive,
    locale,
    isScanning: scanEngine.scanStatus === 'scanning'
  });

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

  const handleOpenSmartThresholdsSettings = useCallback(
    () => openSettingsPanel('options', 'smart_thresholds'),
    [openSettingsPanel]
  );

  // 4. Scan History, SMART Thresholds, Watchdog & GitHub Updates Hook
  const watchdogHistory = useWatchdogAndHistory({
    drives: hardware.drives,
    drivesRef: hardware.drivesRef,
    tasksRef: scanEngine.tasksRef,
    createAndEnqueueTask: scanEngine.createAndEnqueueTask,
    dispatchNotification: prefs.dispatchNotification,
    setErrorLogs: scanEngine.setErrorLogs,
    onOpenSmartThresholdsSettings: handleOpenSmartThresholdsSettings
  });

  onScanCompletedBridgeRef.current = (newRecord: SavedScanRecord) => {
    watchdogHistory.setScanRecords(prev => [newRecord, ...prev].slice(0, 200));
    setCompletedSummaryRecord(newRecord);
  };

  // 5. Data Recovery Wizard & Standalone Window Controller Hook
  const handleOpenRecoveryWorkbenchFromStorage = useCallback((tool: RecoveryToolTab) => {
    setActiveRecoveryTool(tool);
    setActiveTab('recovery');
  }, []);

  const wizardCtrl = useRecoveryWizardController({
    locale,
    selectedDriveId: hardware.selectedDriveId,
    blocks: scanEngine.blocks,
    scanRecords: watchdogHistory.scanRecords,
    onOpenRecoveryWorkbenchTool: handleOpenRecoveryWorkbenchFromStorage
  });

  // 6. Thermal Overheat Warning & Tauri System Tray Sync
  useHardwareSafetyEffects({
    currentTemp: scanEngine.currentTemp,
    activeBlockIndex: scanEngine.activeBlockIndex,
    currentLba: scanEngine.currentLba,
    setErrorLogs: scanEngine.setErrorLogs,
    dispatchNotification: prefs.dispatchNotification,
    isNativeRuntime: hardware.isNativeRuntime,
    isWinPE: Boolean(hardware.runtimeEnv?.isWinPE),
    drivesCount: hardware.drives.length,
    activeDrive: hardware.activeDrive,
    calculatedHealth: scanEngine.calculatedHealth,
    badCount: scanEngine.badCount,
    minimizeToTray: prefs.minimizeToTray,
    scanStatus: scanEngine.scanStatus
  });

  const openRecoveryTool = useCallback(
    (
      tool: RecoveryToolTab,
      opts?: { targetLba?: number; range?: { startLba: number; endLba: number } | null }
    ) => {
      if (tool === 'hex' && typeof opts?.targetLba === 'number') setHexInspectorTargetLba(opts.targetLba);
      if (tool === 'carving' && typeof opts?.targetLba === 'number') setBitCarvingTargetLba(opts.targetLba);
      if (tool === 'tracer' && typeof opts?.targetLba === 'number') setFileTracerTargetLba(opts.targetLba);
      if (tool === 'cloner' && opts && 'range' in opts) setLbaClonerRange(opts.range ?? null);
      if (tool === 'repair' && opts && 'range' in opts) setRepairTargetRange(opts.range ?? null);
      wizardCtrl.setRecoveryUiMode('expert');
      saveRecoveryUiMode('expert');
      setActiveRecoveryTool(tool);
      setActiveTab('recovery');
    },
    [wizardCtrl]
  );

  const openHardwareTool = useCallback(
    (
      tool: HardwareToolTab,
      extTabOrOpts?:
        | ExternalDeviceModalTab
        | { extTab?: ExternalDeviceModalTab; targetLba?: number }
    ) => {
      const extTab = typeof extTabOrOpts === 'string' ? extTabOrOpts : extTabOrOpts?.extTab;
      if (tool === 'usb' && extTab) setExternalModalTab(extTab);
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

  const openExternalDeviceModal = useCallback((tab: ExternalDeviceModalTab = 'connected') => {
    setExternalModalTab(tab);
    setActiveHardwareTool('usb');
    setActiveTab('tools');
  }, []);

  const handleApplyUsbMatrixPolicy = useCallback(
    (driveId: string, profileKey: string | null, recommendedMethodId?: SpecializedScanMethodId) => {
      hardware.setUsbPolicyOverrides(prev => {
        const next = { ...prev };
        if (profileKey === null) delete next[driveId];
        else next[driveId] = profileKey;
        return next;
      });
      if (recommendedMethodId && hardware.activeDrive?.id === driveId) {
        scanEngine.setSelectedMethodId(recommendedMethodId);
      }
    },
    [hardware, scanEngine]
  );

  const handleDriveChange = useCallback(
    (driveId: string) => {
      hardware.setSelectedDriveId(driveId);
      const nextDrive = hardware.drives.find(d => d.id === driveId) || hardware.drives[0];
      scanEngine.syncTaskForDriveChange(driveId, nextDrive);
    },
    [hardware, scanEngine]
  );

  const handleImportMigration = useCallback(
    (bundle: DiskSentinelMigrationBundle, strategy: 'merge' | 'replace') => {
      prefs.setIsDarkMode(bundle.settings.isDarkMode);
      prefs.setIsMuted(bundle.settings.isMuted);
      soundManager.setMuted(bundle.settings.isMuted);
      soundManager.setVolume(bundle.settings.volumePercent / 100);
      scanEngine.setScanSpeedMultiplier(bundle.settings.scanSpeedMultiplier);
      scanEngine.setIsAutoRepairMode(bundle.settings.isAutoRepairMode);

      if (bundle.settings.notificationsAllowed) {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
          void Notification.requestPermission()
            .then(perm => {
              prefs.setNotificationPermission(perm);
              prefs.setNotificationsEnabled(perm === 'granted');
            })
            .catch(() => {});
        } else {
          prefs.setNotificationsEnabled(
            typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted'
          );
        }
      } else {
        prefs.setNotificationsEnabled(false);
      }

      watchdogHistory.setScanRecords(prev => mergeScanRecords(prev, bundle.scanRecords, strategy));
      if (Array.isArray(bundle.settings.customSmartThresholds)) {
        watchdogHistory.setCustomSmartThresholds(bundle.settings.customSmartThresholds);
        saveCustomSmartThresholds(bundle.settings.customSmartThresholds);
      }
      if (Array.isArray(bundle.settings.customSmartAliases)) {
        watchdogHistory.setUserSmartAliases(bundle.settings.customSmartAliases);
        saveUserSmartAliases(bundle.settings.customSmartAliases);
      }
      if (bundle.settings.forecastRiskThresholds) {
        watchdogHistory.handleUpdateForecastRiskThresholds(bundle.settings.forecastRiskThresholds);
      }
    },
    [prefs, scanEngine, watchdogHistory]
  );

  const createCurrentReportRecord = useCallback((): SavedScanRecord | null => {
    if (!hardware.activeDrive) return null;
    const meta = resolveActiveSessionScanMeta({
      activeTask: scanEngine.activeTask,
      scanMode: scanEngine.scanMode,
      selectedMethodId: scanEngine.selectedMethodId,
      precisionLevel: scanEngine.surfacePrecisionOptions.precisionLevel
    });
    return buildCurrentSessionRecord(
      hardware.activeDrive,
      meta,
      scanEngine.blocks,
      scanEngine.elapsedSeconds
    );
  }, [hardware.activeDrive, scanEngine]);

  const handleOpenCurrentReport = useCallback(() => {
    const rec = createCurrentReportRecord();
    if (rec) setActiveReportRecord(rec);
  }, [createCurrentReportRecord]);

  const handleOpenExportModal = useCallback(
    (record?: SavedScanRecord) => {
      if (record) {
        setExportTargetRecord(record);
        return;
      }
      const rec = createCurrentReportRecord();
      if (rec) setExportTargetRecord(rec);
    },
    [createCurrentReportRecord]
  );

  const handleExportCurrent = useCallback(() => handleOpenExportModal(), [handleOpenExportModal]);

  const handleVerdictAction = useCallback(
    (actionId: DriveVerdictActionId) => {
      switch (actionId) {
        case 'start_quick_scan':
          scanEngine.setScanMode('quick');
          scanEngine.createAndEnqueueTask(true, undefined, { overrideScanMode: 'quick' });
          break;
        case 'start_full_scan':
          scanEngine.setScanMode('full');
          scanEngine.createAndEnqueueTask(true, undefined, { overrideScanMode: 'full' });
          break;
        case 'pause_scan':
          scanEngine.handlePauseScan();
          break;
        case 'resume_scan':
          scanEngine.handleResumeScan();
          break;
        case 'open_recovery_wizard':
          wizardCtrl.handleOpenRecoveryWizard();
          break;
        case 'open_remap':
          openHardwareTool('remap');
          break;
        case 'open_report':
          handleOpenCurrentReport();
          break;
        case 'open_health':
          setActiveTab('health');
          break;
      }
    },
    [scanEngine, handleOpenCurrentReport, wizardCtrl, openHardwareTool]
  );

  const handleSelectGuidedGoal = useCallback(
    (goal: GuidedGoalId) => {
      switch (goal) {
        case 'quick_health':
          setActiveTab('health');
          break;
        case 'full_scan':
          scanEngine.setScanMode('full');
          setSurfaceScanSubTab('map');
          scanEngine.createAndEnqueueTask(true, undefined, { overrideScanMode: 'full' });
          break;
        case 'recover_files':
          wizardCtrl.handleOpenRecoveryWizard({ presetScenario: 'deleted_files', uiMode: 'easy' });
          break;
        case 'archive_partition':
          openHardwareTool('integrity');
          break;
      }
    },
    [scanEngine, wizardCtrl, openHardwareTool]
  );

  const handleLaunchBadSectorDemoScan = useCallback(async () => {
    const mounted = await hardware.handleMountBadSectorDemoDrive();
    if (!mounted) return;
    hardware.activeDriveRef.current = mounted;
    setActiveTab('scan');
    setSurfaceScanSubTab('map');
    scanEngine.setScanMode('full');
    scanEngine.createAndEnqueueTask(true, undefined, { overrideDriveId: mounted.id, overrideScanMode: 'full' });
  }, [hardware, scanEngine]);

  // 7. Keyboard Shortcuts & Command Palette Hook
  const palette = useCommandPaletteAndShortcuts({
    locale,
    isDarkMode,
    onToggleDarkMode: prefs.handleToggleDarkMode,
    onChangeLocale: prefs.handleChangeLocale,
    activeDrive: hardware.activeDrive,
    activeDriveRef: hardware.activeDriveRef,
    drives: hardware.drives,
    selectedBlock: scanEngine.selectedBlock,
    latestBadLba: scanEngine.latestBadLba,
    scanStatus: scanEngine.scanStatus,
    handleStartScan: scanEngine.handleStartScan,
    handlePauseScan: scanEngine.handlePauseScan,
    handleResumeScan: scanEngine.handleResumeScan,
    handleResetScan: scanEngine.handleResetScan,
    onRescanDrives: hardware.handleRescanDrives,
    onSelectDrive: handleDriveChange,
    setActiveTab,
    openRecoveryTool,
    openHardwareTool,
    openSettingsPanel,
    openExternalDeviceModal,
    handleOpenRecoveryWizard: wizardCtrl.handleOpenRecoveryWizard,
    handleOpenCurrentReport,
    handleOpenExportModal: handleExportCurrent,
    isRecoveryWizardOpen: wizardCtrl.isRecoveryWizardOpen,
    isRecoveryWizardStandalone: wizardCtrl.isRecoveryWizardStandalone
  });

  const resolveBadBlocksForRecord = useCallback(
    (record: SavedScanRecord): SectorBlock[] =>
      resolveBadBlocksForScanRecord(record, scanEngine.blocks, hardware.activeDriveRef.current?.id),
    [scanEngine.blocks, hardware.activeDriveRef]
  );

  const handleSelectTask = useCallback(
    (taskId: string) => {
      const found = scanEngine.tasks.find(t => t.id === taskId);
      scanEngine.setActiveTaskId(taskId);
      if (found && found.driveId !== hardware.selectedDriveId) {
        hardware.setSelectedDriveId(found.driveId);
      }
    },
    [scanEngine, hardware]
  );

  const handleSelectLbaOnErrorLog = useCallback(
    (lba: number) => {
      const found = findBlockContainingLba(scanEngine.blocks, lba);
      if (found) scanEngine.setSelectedBlock(found.block);
      setFocusLbaSignal(prev => ({ lba, seq: (prev?.seq ?? 0) + 1 }));
      setSurfaceScanSubTab('map');
      setActiveTab('scan');
    },
    [scanEngine]
  );

  const handleInspectLbaInGrid = useCallback(
    (lba: number) => {
      const found = findBlockContainingLba(scanEngine.blocks, lba);
      if (found) scanEngine.setSelectedBlock(found.block);
      setFocusLbaSignal(prev => ({ lba, seq: (prev?.seq ?? 0) + 1 }));
      setSurfaceScanSubTab('map');
      setActiveTab('scan');
    },
    [scanEngine]
  );

  const handleBatchQuickAudit = useCallback(
    (driveIds: string[]) => {
      driveIds.forEach(dId => {
        scanEngine.createAndEnqueueTask(true, 'verify', {
          overrideDriveId: dId,
          overrideScanMode: 'quick'
        });
      });
      setSurfaceScanSubTab('map');
      setActiveTab('scan');
    },
    [scanEngine]
  );

  const handleTestNativeOsNotification = useCallback(() => {
    void invokeTauriNativeNotification(
      'Disk Bad Sector Scanner Test Alert',
      en
        ? 'Native OS Watchdog notification channel is active.'
        : '네이티브 OS 워치독 알림 채널이 정상 작동 중입니다.',
      'info'
    );
  }, [en]);

  const handlePersistStandaloneWorkbenchTool = useCallback(
    (tool: RecoveryToolTab) => {
      try {
        safeStorage.setItem(
          'disk_scanner_open_workbench_tool',
          JSON.stringify({ tool, savedAt: Date.now() })
        );
      } catch {
        // ignore storage errors
      }
      wizardCtrl.handleCloseStandaloneWizardWindow();
    },
    [wizardCtrl]
  );

  const handleToggleSidebarCollapse = useCallback(() => setSidebarCollapsed(p => !p), []);
  const handleOpenMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const handleCloseMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);
  const handleOpenWatchdogTool = useCallback(() => openHardwareTool('watchdog'), [openHardwareTool]);
  const handleOpenUpdateModal = useCallback(() => watchdogHistory.setIsUpdateModalOpen(true), [watchdogHistory]);
  const handleDismissAlertBanner = useCallback(() => scanEngine.setAlertBannerVisible(false), [scanEngine]);
  const handleRefreshSmartWithLogs = useCallback(() => {
    void hardware.handleRescanDrives();
    setSmartLogRefreshSignal(prev => prev + 1);
  }, [hardware]);
  const handleStartScanFromHealth = useCallback(() => {
    setSurfaceScanSubTab('map');
    setActiveTab('scan');
    scanEngine.handleStartScan();
  }, [scanEngine]);
  const handleSelectBlockFromHealth = useCallback(
    (block: SectorBlock) => {
      scanEngine.setSelectedBlock(block);
      setSurfaceScanSubTab('map');
      setActiveTab('scan');
    },
    [scanEngine]
  );

  return {
    prefs,
    locale,
    isDarkMode,
    hardware,
    winpe,
    scanEngine,
    watchdogHistory,
    wizardCtrl,
    palette,

    // Navigation & modal UI state
    sidebarCollapsed,
    mobileSidebarOpen,
    smartLogRefreshSignal,
    activeTab,
    setActiveTab,
    surfaceScanSubTab,
    setSurfaceScanSubTab,
    activeRecoveryTool,
    setActiveRecoveryTool,
    activeHardwareTool,
    setActiveHardwareTool,
    activeSettingsPanel,
    setActiveSettingsPanel,
    externalModalTab,
    activeReportRecord,
    setActiveReportRecord,
    exportTargetRecord,
    setExportTargetRecord,
    completedSummaryRecord,
    setCompletedSummaryRecord,
    bitCarvingTargetLba,
    hexInspectorTargetLba,
    lbaClonerRange,
    repairTargetRange,
    fileTracerTargetLba,
    optionsModalInitialTab,
    smartRemapTargetLba,
    focusLbaSignal,

    // Orchestration handlers
    openSettingsPanel,
    openRecoveryTool,
    openHardwareTool,
    openExternalDeviceModal,
    handleApplyUsbMatrixPolicy,
    handleDriveChange,
    handleImportMigration,
    handleOpenCurrentReport,
    handleOpenExportModal,
    handleExportCurrent,
    handleVerdictAction,
    handleSelectGuidedGoal,
    handleLaunchBadSectorDemoScan,
    resolveBadBlocksForRecord,
    handleSelectTask,
    handleSelectLbaOnErrorLog,
    handleInspectLbaInGrid,
    handleBatchQuickAudit,
    handleTestNativeOsNotification,
    handlePersistStandaloneWorkbenchTool,
    handleToggleSidebarCollapse,
    handleOpenMobileSidebar,
    handleCloseMobileSidebar,
    handleOpenWatchdogTool,
    handleOpenUpdateModal,
    handleDismissAlertBanner,
    handleRefreshSmartWithLogs,
    handleStartScanFromHealth,
    handleSelectBlockFromHealth
  };
}
