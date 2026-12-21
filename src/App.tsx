import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import {
  MainAppTab,
  RecoveryToolTab,
  SavedScanRecord,
  SectorBlock,
  SpecializedScanMethodId,
  HardwareToolTab,
  SettingsPanelTab
} from './types';
import { soundManager } from './utils/audio';
import { createScanRecordFromSession } from './utils/reportGenerator';
import { saveCustomSmartThresholds } from './utils/smartThresholds';
import { saveUserSmartAliases } from './utils/smartAttributeCatalog';
import type { OptionsModalSubTab } from './components/OptionsModal';
import type { ExternalDeviceModalTab } from './components/ExternalDeviceModal';
import { Sidebar } from './components/Sidebar';
import { Navbar } from './components/Navbar';
import { ErrorLogsView } from './components/ErrorLogsView';
import { HealthSummaryDashboard } from './components/HealthSummaryDashboard';
import { HistoryAndComparison } from './components/HistoryAndComparison';
import { AlertBanner } from './components/AlertBanner';
import { UserRecoveryWizardModal } from './components/UserRecoveryWizardModal';
import { WinpeOperationalStrip } from './components/WinpeOperationalStrip';
import { BackgroundTelemetryRefresher } from './components/BackgroundTelemetryRefresher';
import { AppModals } from './components/AppModals';
import { AppFooter } from './components/AppFooter';
import { EmptyDriveOnboardingCard } from './components/EmptyDriveOnboardingCard';
import { BrowserSimulatorStrip } from './components/BrowserSimulatorStrip';
import { SurfaceScanWorkspace } from './components/SurfaceScanWorkspace';
import type { GuidedGoalId } from './components/GuidedGoalCards';

import { useAppPreferences } from './hooks/useAppPreferences';
import { useHardwareDrives } from './hooks/useHardwareDrives';
import { useWinpeSession } from './hooks/useWinpeSession';
import { useSurfaceScanEngine } from './hooks/useSurfaceScanEngine';
import { useWatchdogAndHistory } from './hooks/useWatchdogAndHistory';
import { useRecoveryWizardController } from './hooks/useRecoveryWizardController';
import { useCommandPaletteAndShortcuts } from './hooks/useCommandPaletteAndShortcuts';
import { useHardwareSafetyEffects } from './hooks/useHardwareSafetyEffects';

const FleetOverviewDashboard = React.lazy(() =>
  import('./components/FleetOverviewDashboard').then(m => ({ default: m.FleetOverviewDashboard }))
);
const RecoveryWorkbench = React.lazy(() =>
  import('./components/RecoveryWorkbench').then(m => ({ default: m.RecoveryWorkbench }))
);
const HardwareToolsWorkbench = React.lazy(() =>
  import('./components/HardwareToolsWorkbench').then(m => ({ default: m.HardwareToolsWorkbench }))
);
const SettingsWorkbench = React.lazy(() =>
  import('./components/SettingsWorkbench').then(m => ({ default: m.SettingsWorkbench }))
);

import { getDefaultMethodForDrive } from './utils/scanProfiles';
import { invokeTauriNativeNotification } from './utils/nativeDriveEngine';
import { safeStorage } from './utils/safeStorage';
import { DiskSentinelMigrationBundle, mergeScanRecords } from './utils/dataMigration';
import { DriveVerdictActionId } from './utils/driveVerdict';
import { isBrowserMountedDrive } from './utils/browserImageMount';
import { saveRecoveryUiMode } from './utils/recoveryUiMode';

export default function App() {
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
  const [surfaceScanSubTab, setSurfaceScanSubTab] = useState<
    'map' | 'graph' | 'analytics' | 'hardware' | 'config'
  >('map');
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
  const [fileTracerTargetLba, setFileTracerTargetLba] = useState<number>(0);
  const [optionsModalInitialTab, setOptionsModalInitialTab] = useState<OptionsModalSubTab>('general');
  const [smartRemapTargetLba, setSmartRemapTargetLba] = useState<number | null>(null);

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

  // 4. Scan History, SMART Thresholds, Watchdog & GitHub Updates Hook
  const watchdogHistory = useWatchdogAndHistory({
    drives: hardware.drives,
    drivesRef: hardware.drivesRef,
    tasksRef: scanEngine.tasksRef,
    createAndEnqueueTask: scanEngine.createAndEnqueueTask,
    dispatchNotification: prefs.dispatchNotification,
    setErrorLogs: scanEngine.setErrorLogs,
    onOpenSmartThresholdsSettings: () => openSettingsPanel('options', 'smart_thresholds')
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
          void Notification.requestPermission().then(perm => {
            prefs.setNotificationPermission(perm);
            prefs.setNotificationsEnabled(perm === 'granted');
          });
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
    },
    [prefs, scanEngine, watchdogHistory]
  );

  const handleOpenCurrentReport = useCallback(() => {
    if (!hardware.activeDrive) return;
    const effMode = scanEngine.activeTask ? scanEngine.activeTask.scanMode : scanEngine.scanMode;
    const effMethod = scanEngine.activeTask ? scanEngine.activeTask.methodId : scanEngine.selectedMethodId;
    const effPrecision =
      scanEngine.activeTask?.precisionOptions?.precisionLevel ??
      scanEngine.surfacePrecisionOptions.precisionLevel;
    const effRange = scanEngine.activeTask
      ? { startBlock: scanEngine.activeTask.startBlock, endBlock: scanEngine.activeTask.endBlock }
      : undefined;
    setActiveReportRecord(
      createScanRecordFromSession(
        hardware.activeDrive,
        effMode,
        scanEngine.blocks,
        scanEngine.elapsedSeconds,
        effMethod,
        effPrecision,
        effRange
      )
    );
  }, [hardware.activeDrive, scanEngine]);

  const handleOpenExportModal = useCallback(
    (record?: SavedScanRecord) => {
      if (record) {
        setExportTargetRecord(record);
        return;
      }
      if (!hardware.activeDrive) return;
      const effMode = scanEngine.activeTask ? scanEngine.activeTask.scanMode : scanEngine.scanMode;
      const effMethod = scanEngine.activeTask ? scanEngine.activeTask.methodId : scanEngine.selectedMethodId;
      const effPrecision =
        scanEngine.activeTask?.precisionOptions?.precisionLevel ??
        scanEngine.surfacePrecisionOptions.precisionLevel;
      const effRange = scanEngine.activeTask
        ? { startBlock: scanEngine.activeTask.startBlock, endBlock: scanEngine.activeTask.endBlock }
        : undefined;
      setExportTargetRecord(
        createScanRecordFromSession(
          hardware.activeDrive,
          effMode,
          scanEngine.blocks,
          scanEngine.elapsedSeconds,
          effMethod,
          effPrecision,
          effRange
        )
      );
    },
    [hardware.activeDrive, scanEngine]
  );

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

  // 6. Keyboard Shortcuts & Command Palette Hook
  const handleExportCurrent = useCallback(() => handleOpenExportModal(), [handleOpenExportModal]);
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
    (record: SavedScanRecord): SectorBlock[] => {
      const liveBad = scanEngine.blocks.filter(b => b.status === 'bad');
      if (hardware.activeDriveRef.current?.id === record.driveId) {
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
    },
    [scanEngine.blocks, hardware.activeDriveRef]
  );

  const handleToggleSidebarCollapse = useCallback(() => setSidebarCollapsed(p => !p), []);
  const handleOpenMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const handleCloseMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);
  const handleOpenWatchdogTool = useCallback(() => openHardwareTool('watchdog'), [openHardwareTool]);
  const handleOpenUpdateModal = useCallback(() => watchdogHistory.setIsUpdateModalOpen(true), [watchdogHistory]);
  const handleDismissAlertBanner = useCallback(() => scanEngine.setAlertBannerVisible(false), [scanEngine]);

  if (wizardCtrl.isRecoveryWizardStandalone) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 font-sans">
        <UserRecoveryWizardModal
          isOpen={true}
          isStandaloneWindow={true}
          onClose={wizardCtrl.handleCloseStandaloneWizardWindow}
          drives={hardware.drives}
          selectedDriveId={wizardCtrl.standaloneWizardInitialDriveId || hardware.selectedDriveId}
          locale={locale}
          badSectorRanges={
            wizardCtrl.standaloneWizardBadRanges.length > 0
              ? wizardCtrl.standaloneWizardBadRanges
              : wizardCtrl.wizardBadSectorRanges
          }
          uiMode={wizardCtrl.recoveryUiMode}
          onChangeUiMode={wizardCtrl.handleChangeRecoveryUiMode}
          readOnlyLocked={wizardCtrl.recoveryReadOnlyLock}
          onToggleReadOnlyLock={wizardCtrl.handleToggleRecoveryReadOnlyLock}
          presetScenario={wizardCtrl.standaloneWizardInitialScenario}
          launchNonce={wizardCtrl.standaloneWizardLaunchNonce}
          onOpenWorkbenchTool={tool => {
            try {
              safeStorage.setItem(
                'disk_scanner_open_workbench_tool',
                JSON.stringify({ tool, savedAt: Date.now() })
              );
            } catch {
              // ignore
            }
            wizardCtrl.handleCloseStandaloneWizardWindow();
          }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 flex font-sans transition-colors duration-150">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        collapsed={sidebarCollapsed}
        onToggleCollapse={handleToggleSidebarCollapse}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={handleCloseMobileSidebar}
        locale={locale}
        drivesCount={hardware.drives.length}
        badCount={scanEngine.badCount}
        errorLogCount={scanEngine.errorLogs.length}
        scanRecordsCount={watchdogHistory.scanRecords.length}
        isScanning={scanEngine.telemetry.status === 'scanning'}
        healthScore={scanEngine.calculatedHealth}
        isNativeReady={
          hardware.bridgeDiagnostics.tauriAvailable ||
          hardware.bridgeDiagnostics.bridgeReachable ||
          isBrowserMountedDrive(hardware.activeDrive)
        }
        isBrowserSimulatorMode={hardware.isBrowserSimulatorMode}
        watchdogRuleCount={watchdogHistory.enabledWatchdogRuleCount}
        watchdogAlertCount={watchdogHistory.watchdogEvents.length}
        hasUpdate={watchdogHistory.hasUpdate}
        latestVersion={watchdogHistory.updateRelease?.version}
        onOpenWatchdog={handleOpenWatchdogTool}
        onOpenUpdateModal={handleOpenUpdateModal}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <Navbar
          drives={hardware.drives}
          selectedDriveId={hardware.selectedDriveId}
          onSelectDrive={handleDriveChange}
          activeTab={activeTab}
          onToggleMobileMenu={handleOpenMobileSidebar}
          isDarkMode={isDarkMode}
          onToggleDarkMode={prefs.handleToggleDarkMode}
          isMuted={prefs.isMuted}
          onToggleMute={prefs.handleToggleMute}
          notificationPermission={prefs.notificationPermission}
          notificationsEnabled={prefs.notificationsEnabled}
          onRequestNotification={prefs.handleRequestNotification}
          onToggleNotificationsEnabled={prefs.handleToggleNotificationsEnabled}
          currentHealthScore={scanEngine.calculatedHealth}
          onRescanDrives={hardware.handleRescanDrives}
          isRescanning={hardware.isRescanningDrives}
          onExportResults={handleExportCurrent}
          onOpenReport={handleOpenCurrentReport}
          locale={locale}
          onChangeLocale={prefs.handleChangeLocale}
          onMountLocalImage={hardware.handleTriggerLocalImagePicker}
        />

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3 sm:px-5 py-3.5 sm:py-4 space-y-3">
          <input
            ref={hardware.localImageInputRef}
            type="file"
            accept=".img,.dd,.bin,.raw,.iso,.vhd,*/*"
            className="hidden"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) {
                void hardware.handleMountLocalImageFile(file);
              }
            }}
          />

          <AlertBanner
            badCount={scanEngine.badCount}
            latestBadLba={scanEngine.latestBadLba}
            visible={scanEngine.alertBannerVisible}
            onOpenReport={handleOpenCurrentReport}
            onDismiss={handleDismissAlertBanner}
            notificationPermission={prefs.notificationPermission}
            onRequestNotification={prefs.handleRequestNotification}
          />

          {hardware.runtimeEnv?.isWinPE && winpe.winpeSummary && (
            <WinpeOperationalStrip
              runtimeEnv={hardware.runtimeEnv}
              winpeSummary={winpe.winpeSummary}
              locale={locale}
              winpeBusy={winpe.winpeBusy}
              winpeActionStatus={winpe.winpeActionStatus}
              onCopyOutputPath={path => void winpe.handleCopyWinpeOutputPath(path)}
              onLoadDriver={() => void winpe.handleLoadWinpeDriver()}
              onSaveLogs={() => void winpe.handleSaveWinpeLogs()}
              onLaunchLite={() => void winpe.handleLaunchWinpeLite()}
              onLaunchTool={tool => void winpe.handleLaunchWinpeTool(tool)}
              onRefreshEnv={() => void winpe.handleRefreshWinpeEnv()}
              onRequestPowerAction={action => winpe.setWinpePowerModalAction(action)}
              onDismissStatus={() => winpe.setWinpeActionStatus(null)}
            />
          )}

          {hardware.isBrowserSimulatorMode && hardware.activeDrive && activeTab === 'scan' && (
            <BrowserSimulatorStrip
              locale={locale}
              activeDrive={hardware.activeDrive}
              isMountingImage={hardware.isMountingImage}
              onTriggerLocalImagePicker={hardware.handleTriggerLocalImagePicker}
              onMountSampleDrive={() => void hardware.handleMountOpfsDiagnosticDrive()}
              onRunBadSectorDemo={() => void handleLaunchBadSectorDemoScan()}
              onExportActiveBrowserImage={() => void hardware.handleExportActiveBrowserImage()}
              onTraceDemoBadLba={lba => openRecoveryTool('tracer', { targetLba: lba })}
              onPreviewDemoReport={handleOpenCurrentReport}
            />
          )}

          {!['history', 'fleet', 'recovery', 'tools', 'settings'].includes(activeTab) && !hardware.activeDrive && (
            <EmptyDriveOnboardingCard
              locale={locale}
              isInitialProbing={hardware.isInitialProbing}
              isMountingImage={hardware.isMountingImage}
              bridgeDiagnostics={hardware.bridgeDiagnostics}
              runtimeEnv={hardware.runtimeEnv}
              scanRecordsCount={watchdogHistory.scanRecords.length}
              onMountOpfsDiagnosticDrive={() => void hardware.handleMountOpfsDiagnosticDrive()}
              onRunBadSectorDemo={() => void handleLaunchBadSectorDemoScan()}
              onTriggerLocalImagePicker={hardware.handleTriggerLocalImagePicker}
              onOpenRecoveryWizard={() => wizardCtrl.handleOpenRecoveryWizard()}
              onRecheckNative={() => void hardware.checkNativeEngineConnection(true)}
              onOpenHistory={() => setActiveTab('history')}
            />
          )}

          {activeTab === 'scan' && hardware.activeDrive && (
            <SurfaceScanWorkspace
              locale={locale}
              activeDrive={hardware.activeDrive}
              drives={hardware.drives}
              telemetry={scanEngine.telemetry}
              calculatedHealth={scanEngine.calculatedHealth}
              temperatureC={scanEngine.currentTemp}
              lifespanSummary={scanEngine.activeDriveLifespan}
              onVerdictAction={handleVerdictAction}
              scanMode={scanEngine.scanMode}
              onChangeScanMode={scanEngine.setScanMode}
              scanSpeedMultiplier={scanEngine.scanSpeedMultiplier}
              onChangeSpeedMultiplier={scanEngine.setScanSpeedMultiplier}
              onStartScan={scanEngine.handleStartScan}
              onPauseScan={scanEngine.handlePauseScan}
              onResumeScan={scanEngine.handleResumeScan}
              onStopScan={scanEngine.handleStopScan}
              onResetScan={scanEngine.handleResetScan}
              onOpenReport={handleOpenCurrentReport}
              onExportResults={handleExportCurrent}
              activeUsbPolicy={scanEngine.activeUsbPolicy}
              activeTask={scanEngine.activeTask}
              resumableCheckpoint={scanEngine.resumableCheckpoint}
              onResumeFromCheckpoint={scanEngine.handleResumeFromCheckpoint}
              onDiscardCheckpoint={scanEngine.handleDiscardCheckpoint}
              surfaceScanSubTab={surfaceScanSubTab}
              onChangeSurfaceScanSubTab={setSurfaceScanSubTab}
              blocks={scanEngine.blocks}
              activeBlockIndex={scanEngine.activeBlockIndex}
              selectedBlock={scanEngine.selectedBlock}
              onSelectBlock={scanEngine.setSelectedBlock}
              queuedRepairBlockIds={scanEngine.queuedRepairBlockIds}
              onToggleQueueBlock={scanEngine.handleToggleRepairQueueBlock}
              onBulkSelectRepairBlocks={scanEngine.handleBulkSelectRepairBlocks}
              onClearRepairQueue={scanEngine.handleClearRepairQueue}
              onReprobeBlock={scanEngine.handleReprobeBlockPrecision}
              isReprobingBlockId={scanEngine.isReprobingBlockId}
              effectiveLatencyThresholds={scanEngine.effectiveLatencyThresholds}
              badCount={scanEngine.badCount}
              slowCount={scanEngine.slowCount}
              criticalCount={scanEngine.criticalCount}
              goodCount={scanEngine.goodCount}
              normalCount={scanEngine.normalCount}
              tasks={scanEngine.tasks}
              onSelectTask={taskId => {
                const found = scanEngine.tasks.find(t => t.id === taskId);
                scanEngine.setActiveTaskId(taskId);
                if (found && found.driveId !== hardware.selectedDriveId) {
                  hardware.setSelectedDriveId(found.driveId);
                }
              }}
              onPauseTask={scanEngine.handlePauseTask}
              onResumeTask={scanEngine.handleResumeTask}
              onStopTask={scanEngine.handleStopTask}
              onRemoveTask={scanEngine.handleRemoveTask}
              onClearFinishedTasks={scanEngine.handleClearFinishedTasks}
              selectedTestType={scanEngine.selectedTestType}
              onChangeSelectedTestType={scanEngine.setSelectedTestType}
              selectedMethodId={scanEngine.selectedMethodId}
              onChangeSelectedMethodId={scanEngine.setSelectedMethodId}
              isUsbPolicyManual={Boolean(hardware.usbPolicyOverrides[hardware.activeDrive.id])}
              lbaRangeMode={scanEngine.lbaRangeMode}
              onChangeLbaRangeMode={scanEngine.setLbaRangeMode}
              rangeStartPct={scanEngine.rangeStartPct}
              onChangeRangeStartPct={scanEngine.setRangeStartPct}
              rangeEndPct={scanEngine.rangeEndPct}
              onChangeRangeEndPct={scanEngine.setRangeEndPct}
              customLbaStart={scanEngine.customLbaStart}
              onChangeCustomLbaStart={scanEngine.setCustomLbaStart}
              customLbaEnd={scanEngine.customLbaEnd}
              onChangeCustomLbaEnd={scanEngine.setCustomLbaEnd}
              detectedPartitions={hardware.detectedPartitions}
              isProbingPartitions={hardware.isProbingPartitions}
              onDetectPartitionBounds={() => void hardware.handleDetectPartitionBounds()}
              activeBucketFilter={scanEngine.activeBucketFilter}
              onSelectBucket={scanEngine.handleSelectBucket}
              onClearBucketFilter={() => scanEngine.setActiveBucketFilter(null)}
              surfacePrecisionOptions={scanEngine.surfacePrecisionOptions}
              onChangeSurfacePrecisionOptions={scanEngine.setSurfacePrecisionOptions}
              onApplyPrecisionPreset={scanEngine.applyPrecisionPreset}
              coverageEstimate={scanEngine.coverageEstimate}
              scanBlockCount={scanEngine.scanBlockCount}
              onChangeScanBlockCount={scanEngine.setScanBlockCount}
              thermalHistoryByDrive={hardware.thermalHistoryByDrive}
              isTauriRuntime={hardware.isNativeRuntime}
              isThermalPolling={hardware.isThermalPolling}
              onToggleThermalPolling={() => hardware.setIsThermalPolling(prev => !prev)}
              onPollTemperatures={() => void hardware.handlePollTemperatures()}
              onRepairSectors={scanEngine.handleRepairSectors}
              onDegradationWarning={scanEngine.handleDegradationWarning}
              onStartQuickTaskFromConfig={() => {
                scanEngine.createAndEnqueueTask(true);
                setSurfaceScanSubTab('map');
              }}
              onOpenRecoveryTool={openRecoveryTool}
              onOpenHardwareTool={openHardwareTool}
              onOpenUsbMatrix={() => openExternalDeviceModal('matrix')}
              onOpenGuide={() => openSettingsPanel('guide')}
              onSwitchMainTab={setActiveTab}
              onSelectGuidedGoal={handleSelectGuidedGoal}
            />
          )}

          {activeTab === 'logs' && hardware.activeDrive && (
            <ErrorLogsView
              logs={scanEngine.errorLogs}
              blocks={scanEngine.blocks}
              badCount={scanEngine.badCount}
              latestBadLba={scanEngine.latestBadLba}
              onClearLogs={() => scanEngine.setErrorLogs([])}
              onSelectLbaOnMap={lba => {
                const found = scanEngine.blocks.find(b => b.lba === lba);
                if (found) scanEngine.setSelectedBlock(found);
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
              }}
              onOpenRecoveryTool={openRecoveryTool}
              onOpenHardwareTool={openHardwareTool}
            />
          )}

          {activeTab === 'health' && hardware.activeDrive && (
            <HealthSummaryDashboard
              drive={hardware.activeDrive}
              telemetry={scanEngine.telemetry}
              calculatedHealth={scanEngine.calculatedHealth}
              blocks={scanEngine.blocks}
              activeMethodId={scanEngine.selectedMethodId}
              scanMode={scanEngine.scanMode}
              scanRecords={watchdogHistory.scanRecords}
              smartSnapshots={watchdogHistory.smartSnapshots}
              customSmartThresholds={watchdogHistory.customSmartThresholds}
              forecastRiskThresholds={watchdogHistory.forecastRiskThresholds}
              userSmartAliases={watchdogHistory.userSmartAliases}
              onUpdateUserSmartAliases={watchdogHistory.handleUpdateUserSmartAliases}
              onLinkSmartThresholdRule={watchdogHistory.handleLinkSmartThresholdRule}
              onRecordSmartSnapshot={watchdogHistory.handleRecordSmartSnapshot}
              onOpenThresholdSettings={() => openSettingsPanel('options', 'smart_thresholds')}
              onSelectBlock={b => {
                scanEngine.setSelectedBlock(b);
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
              }}
              onStartScan={() => {
                setSurfaceScanSubTab('map');
                setActiveTab('scan');
                scanEngine.handleStartScan();
              }}
              onRefreshSmart={() => {
                void hardware.handleRescanDrives();
              }}
              onOpenVendorModal={() => openHardwareTool('vendor')}
              onOpenRemapModal={() => openHardwareTool('remap')}
              onOpenHardwareDetails={() => openHardwareTool('specs')}
              viewMode="health_only"
            />
          )}

          {activeTab === 'smart' && hardware.activeDrive && (
            <div className="space-y-3">
              <HealthSummaryDashboard
                drive={hardware.activeDrive}
                telemetry={scanEngine.telemetry}
                calculatedHealth={scanEngine.calculatedHealth}
                scanRecords={watchdogHistory.scanRecords}
                smartSnapshots={watchdogHistory.smartSnapshots}
                customSmartThresholds={watchdogHistory.customSmartThresholds}
                forecastRiskThresholds={watchdogHistory.forecastRiskThresholds}
                userSmartAliases={watchdogHistory.userSmartAliases}
                onUpdateUserSmartAliases={watchdogHistory.handleUpdateUserSmartAliases}
                onLinkSmartThresholdRule={watchdogHistory.handleLinkSmartThresholdRule}
                onRecordSmartSnapshot={watchdogHistory.handleRecordSmartSnapshot}
                onOpenThresholdSettings={() => openSettingsPanel('options', 'smart_thresholds')}
                onStartScan={() => {
                  setSurfaceScanSubTab('map');
                  setActiveTab('scan');
                  scanEngine.handleStartScan();
                }}
                onRefreshSmart={() => {
                  void hardware.handleRescanDrives();
                  setSmartLogRefreshSignal(prev => prev + 1);
                }}
                onOpenVendorModal={() => openHardwareTool('vendor')}
                onOpenRemapModal={() => openHardwareTool('remap')}
                onOpenHardwareDetails={() => openHardwareTool('specs')}
                onOpenFeaturesModal={() => openHardwareTool('features')}
                viewMode="smart_only"
                isTauriRuntime={hardware.isNativeRuntime}
                smartSelfTestState={hardware.smartSelfTestByDrive[hardware.activeDrive.id] || null}
                onRunSmartSelfTest={type => void hardware.handleRunSmartSelfTest(type)}
                onPollSmartSelfTest={() => void hardware.handlePollSmartSelfTest(hardware.activeDrive?.id)}
                smartLogRefreshSignal={smartLogRefreshSignal}
              />
            </div>
          )}

          {activeTab === 'history' && (
            <HistoryAndComparison
              records={watchdogHistory.scanRecords}
              onDeleteRecord={id => {
                watchdogHistory.setScanRecords(prev => prev.filter(r => r.id !== id));
              }}
              onClearAll={() => {
                watchdogHistory.setScanRecords([]);
              }}
              onViewRecordReport={record => setActiveReportRecord(record)}
              onExportRecord={record => handleOpenExportModal(record)}
            />
          )}

          {activeTab === 'fleet' && (
            <Suspense fallback={null}>
              <FleetOverviewDashboard
                drives={hardware.drives}
                selectedDriveId={hardware.selectedDriveId}
                locale={locale}
                smartSnapshots={watchdogHistory.smartSnapshots}
                scanRecords={watchdogHistory.scanRecords}
                forecastRiskThresholds={watchdogHistory.forecastRiskThresholds}
                isRescanning={hardware.isRescanningDrives}
                onRescanDrives={hardware.handleRescanDrives}
                onSelectDriveForScan={driveId => {
                  handleDriveChange(driveId);
                  setSurfaceScanSubTab('map');
                  setActiveTab('scan');
                }}
                onOpenHardwareDetails={driveId => {
                  handleDriveChange(driveId);
                  openHardwareTool('specs');
                }}
                onOpenUsbMatrix={driveId => {
                  handleDriveChange(driveId);
                  openExternalDeviceModal('matrix');
                }}
                onBatchQuickAudit={driveIds => {
                  driveIds.forEach(dId => {
                    scanEngine.createAndEnqueueTask(true, 'verify', {
                      overrideDriveId: dId,
                      overrideScanMode: 'quick'
                    });
                  });
                  setSurfaceScanSubTab('map');
                  setActiveTab('scan');
                }}
                onOpenParallelScan={() => openHardwareTool('parallel')}
              />
            </Suspense>
          )}

          {activeTab === 'recovery' && (
            <Suspense fallback={null}>
              <RecoveryWorkbench
                activeTool={activeRecoveryTool}
                onSelectTool={setActiveRecoveryTool}
                uiMode={wizardCtrl.recoveryUiMode}
                onChangeUiMode={wizardCtrl.handleChangeRecoveryUiMode}
                readOnlyLocked={wizardCtrl.recoveryReadOnlyLock}
                onToggleReadOnlyLock={wizardCtrl.handleToggleRecoveryReadOnlyLock}
                onOpenHardwareMaintenanceTool={tool => openHardwareTool(tool)}
                activeDrive={hardware.activeDrive}
                drives={hardware.drives}
                scanningDriveIds={scanEngine.tasks.filter(t => t.status === 'running').map(t => t.driveId)}
                blocks={scanEngine.blocks}
                errorLogs={scanEngine.errorLogs}
                scanRecords={watchdogHistory.scanRecords}
                locale={locale}
                hexInspectorTargetLba={hexInspectorTargetLba}
                bitCarvingTargetLba={bitCarvingTargetLba}
                fileTracerTargetLba={fileTracerTargetLba}
                lbaClonerRange={lbaClonerRange}
                onRepairSectors={scanEngine.handleRepairSectors}
                onOpenHexInspector={lba => openRecoveryTool('hex', { targetLba: lba })}
                onOpenLbaCloner={range => openRecoveryTool('cloner', { range })}
                onRescanDrives={hardware.handleRescanDrives}
                isRescanning={hardware.isRescanningDrives}
                onOpenRecoveryWizard={options => wizardCtrl.handleOpenRecoveryWizard(options)}
                onMountOpfsDiagnosticDrive={hardware.handleMountOpfsDiagnosticDrive}
                onMountLocalImage={hardware.handleTriggerLocalImagePicker}
                onOpenReportPreview={handleOpenCurrentReport}
              />
            </Suspense>
          )}

          {activeTab === 'tools' && (
            <Suspense fallback={null}>
              <HardwareToolsWorkbench
                activeTool={activeHardwareTool}
                onSelectTool={setActiveHardwareTool}
                drives={hardware.drives}
                activeDrive={hardware.activeDrive}
                selectedDriveId={hardware.selectedDriveId}
                telemetry={scanEngine.telemetry}
                blocks={scanEngine.blocks}
                errorLogs={scanEngine.errorLogs}
                badLbaHistory={watchdogHistory.scanRecords.flatMap(r => r.badLbaList || [])}
                locale={locale}
                highestTemp={scanEngine.currentTemp}
                hasBadSector={scanEngine.badCount > 0}
                externalTab={externalModalTab}
                usbPolicyOverrides={hardware.usbPolicyOverrides}
                watchdogRules={watchdogHistory.watchdogRules}
                watchdogEvents={watchdogHistory.watchdogEvents}
                userSmartAliases={watchdogHistory.userSmartAliases}
                smartRemapTargetLba={smartRemapTargetLba}
                queuedRepairBlockIds={scanEngine.queuedRepairBlockIds}
                readOnlyLocked={wizardCtrl.recoveryReadOnlyLock}
                onToggleReadOnlyLock={wizardCtrl.handleToggleRecoveryReadOnlyLock}
                onUnlockReadOnly={wizardCtrl.handleUnlockRecoveryReadOnlyLock}
                onSyncRepairQueue={scanEngine.setQueuedRepairBlockIds}
                onRepairSectors={scanEngine.handleRepairSectors}
                onNotifyIntegrityAlert={(title, body, severity) =>
                  prefs.dispatchNotification(title, body, severity)
                }
                onSelectDrive={handleDriveChange}
                onEjectDrive={hardware.handleEjectDrive}
                onRescanDrives={hardware.handleRescanDrives}
                isRescanning={hardware.isRescanningDrives}
                onApplyUsbMatrixPolicy={handleApplyUsbMatrixPolicy}
                onBenchmarkComplete={hardware.handleBenchmarkComplete}
                onTriggerNotification={prefs.dispatchNotification}
                onUpdateWatchdogRules={watchdogHistory.handleUpdateWatchdogRules}
                onClearWatchdogEvents={watchdogHistory.handleClearWatchdogEvents}
                onRunWatchdogNow={watchdogHistory.runWatchdogEvaluation}
                onOpenHexInspector={(lba = 0) => openRecoveryTool('hex', { targetLba: lba })}
                onOpenLbaCloner={range => openRecoveryTool('cloner', { range })}
                onOpenFileTracer={lba => openRecoveryTool('tracer', { targetLba: lba })}
                onOpenRemapModal={() => openHardwareTool('remap')}
                onOpenSanitizeTrim={() => openHardwareTool('sanitize')}
                onMountOpfsDiagnosticDrive={hardware.handleMountOpfsDiagnosticDrive}
                onMountLocalImage={hardware.handleTriggerLocalImagePicker}
              />
            </Suspense>
          )}

          {activeTab === 'settings' && (
            <Suspense fallback={null}>
              <SettingsWorkbench
                activePanel={activeSettingsPanel}
                onSelectPanel={setActiveSettingsPanel}
                optionsInitialSubTab={optionsModalInitialTab}
                locale={locale}
                isDarkMode={isDarkMode}
                onToggleDarkMode={prefs.handleToggleDarkMode}
                isMuted={prefs.isMuted}
                onToggleMute={prefs.handleToggleMute}
                notificationPermission={prefs.notificationPermission}
                notificationsEnabled={prefs.notificationsEnabled}
                onRequestNotification={prefs.handleRequestNotification}
                onToggleNotificationsEnabled={prefs.handleToggleNotificationsEnabled}
                scanSpeedMultiplier={scanEngine.scanSpeedMultiplier}
                onChangeSpeedMultiplier={scanEngine.setScanSpeedMultiplier}
                isAutoRepairMode={scanEngine.isAutoRepairMode}
                onToggleAutoRepairMode={scanEngine.handleToggleAutoRepairMode}
                customSmartThresholds={watchdogHistory.customSmartThresholds}
                onUpdateCustomSmartThresholds={watchdogHistory.handleUpdateCustomSmartThresholds}
                forecastRiskThresholds={watchdogHistory.forecastRiskThresholds}
                onUpdateForecastRiskThresholds={watchdogHistory.handleUpdateForecastRiskThresholds}
                customSmartAliases={watchdogHistory.userSmartAliases}
                activeDriveSmartAttributes={hardware.activeDrive?.smartAttributes || []}
                scanRecords={watchdogHistory.scanRecords}
                onImportMigration={handleImportMigration}
                onChangeLocale={prefs.handleChangeLocale}
                minimizeToTray={prefs.minimizeToTray}
                onToggleMinimizeToTray={() => prefs.setMinimizeToTray(p => !p)}
                nativeOsNotificationsEnabled={prefs.nativeOsNotificationsEnabled}
                onToggleNativeOsNotifications={() => prefs.setNativeOsNotificationsEnabled(p => !p)}
                onTestNativeOsNotification={() => {
                  void invokeTauriNativeNotification(
                    'Disk Bad Sector Scanner Test Alert',
                    en
                      ? 'Native OS Watchdog notification channel is active.'
                      : '네이티브 OS 워치독 알림 채널이 정상 작동 중입니다.',
                    'info'
                  );
                }}
                onOpenVendorDiagnostics={() => openHardwareTool('vendor')}
                onOpenSupportedCatalog={() => openHardwareTool('catalog')}
                onOpenUpdateModal={handleOpenUpdateModal}
              />
            </Suspense>
          )}
        </main>

        <BackgroundTelemetryRefresher
          drives={hardware.drives}
          onUpdateDrives={hardware.setDrives}
          isScanning={scanEngine.scanStatus === 'scanning'}
          isActive={
            (activeTab === 'tools' && activeHardwareTool === 'watchdog') ||
            activeTab === 'health' ||
            activeTab === 'smart' ||
            activeTab === 'fleet'
          }
        />

        <AppModals
          locale={locale}
          drives={hardware.drives}
          selectedDriveId={hardware.selectedDriveId}
          smartSnapshots={watchdogHistory.smartSnapshots}
          scanRecords={watchdogHistory.scanRecords}
          forecastRiskThresholds={watchdogHistory.forecastRiskThresholds}
          activeReportRecord={activeReportRecord}
          onCloseReport={() => setActiveReportRecord(null)}
          completedSummaryRecord={completedSummaryRecord}
          onCloseCompletedSummary={() => setCompletedSummaryRecord(null)}
          onOpenReportFromSummary={rec => setActiveReportRecord(rec)}
          onOpenRemapFromSummary={() => openHardwareTool('remap')}
          onTraceBadLbaFromSummary={lba => openRecoveryTool('tracer', { targetLba: lba })}
          exportTargetRecord={exportTargetRecord}
          onCloseExport={() => setExportTargetRecord(null)}
          resolveBadBlocksForRecord={resolveBadBlocksForRecord}
          isUpdateModalOpen={watchdogHistory.isUpdateModalOpen}
          updateRelease={watchdogHistory.updateRelease}
          updateSource={watchdogHistory.updateSource}
          updateErrorMessage={watchdogHistory.updateErrorMessage}
          onCloseUpdateModal={() => watchdogHistory.setIsUpdateModalOpen(false)}
          onCheckUpdatesAgain={() => watchdogHistory.checkUpdates(true)}
          isCommandPaletteOpen={palette.isCommandPaletteOpen}
          onCloseCommandPalette={() => palette.setIsCommandPaletteOpen(false)}
          commandPaletteActions={palette.commandPaletteActions}
          isRecoveryWizardOpen={wizardCtrl.isRecoveryWizardOpen}
          onCloseRecoveryWizard={() => wizardCtrl.setIsRecoveryWizardOpen(false)}
          wizardBadSectorRanges={wizardCtrl.wizardBadSectorRanges}
          recoveryUiMode={wizardCtrl.recoveryUiMode}
          onChangeRecoveryUiMode={wizardCtrl.handleChangeRecoveryUiMode}
          recoveryReadOnlyLock={wizardCtrl.recoveryReadOnlyLock}
          onToggleRecoveryReadOnlyLock={wizardCtrl.handleToggleRecoveryReadOnlyLock}
          wizardPresetScenario={wizardCtrl.wizardPresetScenario}
          wizardOpenUnlockOnLaunch={wizardCtrl.wizardOpenUnlockOnLaunch}
          wizardLaunchNonce={wizardCtrl.wizardLaunchNonce}
          onOpenRecoveryWorkbenchFromWizard={tool => {
            wizardCtrl.setIsRecoveryWizardOpen(false);
            openRecoveryTool(tool);
          }}
          winpePowerAction={winpe.winpePowerModalAction}
          winpeBusy={winpe.winpeBusy}
          isScanning={scanEngine.tasks.some(t => t.status === 'scanning')}
          onCancelWinpePower={() => winpe.setWinpePowerModalAction(null)}
          onConfirmWinpePower={() => void winpe.handleConfirmWinpePower()}
        />

        <AppFooter
          locale={locale}
          isBrowserSimulatorMode={hardware.isBrowserSimulatorMode}
          onCheckUpdates={() => void watchdogHistory.checkUpdates(true)}
          onOpenAbout={() => openSettingsPanel('about')}
        />
      </div>
    </div>
  );
}
