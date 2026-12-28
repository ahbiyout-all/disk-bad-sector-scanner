import React, { Suspense, useMemo } from 'react';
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
import { isBrowserMountedDrive } from './utils/browserImageMount';
import { useDiskScannerController } from './hooks/useDiskScannerController';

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

export default function App() {
  const ctrl = useDiskScannerController();
  const {
    prefs,
    locale,
    isDarkMode,
    hardware,
    winpe,
    scanEngine,
    watchdogHistory,
    wizardCtrl,
    palette
  } = ctrl;

  const scanningDriveIds = useMemo(
    () => scanEngine.tasks.filter(t => t.status === 'running').map(t => t.driveId),
    [scanEngine.tasks]
  );

  const badLbaHistory = useMemo(
    () => watchdogHistory.scanRecords.flatMap(r => r.badLbaList || []),
    [watchdogHistory.scanRecords]
  );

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
          onOpenWorkbenchTool={ctrl.handlePersistStandaloneWorkbenchTool}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 flex font-sans transition-colors duration-150">
      <Sidebar
        activeTab={ctrl.activeTab}
        onSelectTab={ctrl.setActiveTab}
        collapsed={ctrl.sidebarCollapsed}
        onToggleCollapse={ctrl.handleToggleSidebarCollapse}
        mobileOpen={ctrl.mobileSidebarOpen}
        onCloseMobile={ctrl.handleCloseMobileSidebar}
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
        onOpenWatchdog={ctrl.handleOpenWatchdogTool}
        onOpenUpdateModal={ctrl.handleOpenUpdateModal}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <Navbar
          drives={hardware.drives}
          selectedDriveId={hardware.selectedDriveId}
          onSelectDrive={ctrl.handleDriveChange}
          activeTab={ctrl.activeTab}
          onToggleMobileMenu={ctrl.handleOpenMobileSidebar}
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
          onExportResults={ctrl.handleExportCurrent}
          onOpenReport={ctrl.handleOpenCurrentReport}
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
              if (file) void hardware.handleMountLocalImageFile(file);
            }}
          />

          <AlertBanner
            badCount={scanEngine.badCount}
            latestBadLba={scanEngine.latestBadLba}
            visible={scanEngine.alertBannerVisible}
            onOpenReport={ctrl.handleOpenCurrentReport}
            onDismiss={ctrl.handleDismissAlertBanner}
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

          {hardware.isBrowserSimulatorMode && hardware.activeDrive && ctrl.activeTab === 'scan' && (
            <BrowserSimulatorStrip
              locale={locale}
              activeDrive={hardware.activeDrive}
              isMountingImage={hardware.isMountingImage}
              onTriggerLocalImagePicker={hardware.handleTriggerLocalImagePicker}
              onMountSampleDrive={() => void hardware.handleMountOpfsDiagnosticDrive()}
              onRunBadSectorDemo={() => void ctrl.handleLaunchBadSectorDemoScan()}
              onExportActiveBrowserImage={() => void hardware.handleExportActiveBrowserImage()}
              onTraceDemoBadLba={lba => ctrl.openRecoveryTool('tracer', { targetLba: lba })}
              onPreviewDemoReport={ctrl.handleOpenCurrentReport}
            />
          )}

          {!['history', 'fleet', 'recovery', 'tools', 'settings'].includes(ctrl.activeTab) &&
            !hardware.activeDrive && (
              <EmptyDriveOnboardingCard
                locale={locale}
                isInitialProbing={hardware.isInitialProbing}
                isMountingImage={hardware.isMountingImage}
                bridgeDiagnostics={hardware.bridgeDiagnostics}
                runtimeEnv={hardware.runtimeEnv}
                scanRecordsCount={watchdogHistory.scanRecords.length}
                onMountOpfsDiagnosticDrive={() => void hardware.handleMountOpfsDiagnosticDrive()}
                onRunBadSectorDemo={() => void ctrl.handleLaunchBadSectorDemoScan()}
                onTriggerLocalImagePicker={hardware.handleTriggerLocalImagePicker}
                onOpenRecoveryWizard={() => wizardCtrl.handleOpenRecoveryWizard()}
                onRecheckNative={() => void hardware.checkNativeEngineConnection(true)}
                onOpenHistory={() => ctrl.setActiveTab('history')}
              />
            )}

          {ctrl.activeTab === 'scan' && hardware.activeDrive && (
            <SurfaceScanWorkspace
              locale={locale}
              activeDrive={hardware.activeDrive}
              drives={hardware.drives}
              telemetry={scanEngine.telemetry}
              calculatedHealth={scanEngine.calculatedHealth}
              temperatureC={scanEngine.currentTemp}
              lifespanSummary={scanEngine.activeDriveLifespan}
              onVerdictAction={ctrl.handleVerdictAction}
              scanMode={scanEngine.scanMode}
              onChangeScanMode={scanEngine.setScanMode}
              scanSpeedMultiplier={scanEngine.scanSpeedMultiplier}
              onChangeSpeedMultiplier={scanEngine.setScanSpeedMultiplier}
              onStartScan={scanEngine.handleStartScan}
              onPauseScan={scanEngine.handlePauseScan}
              onResumeScan={scanEngine.handleResumeScan}
              onStopScan={scanEngine.handleStopScan}
              onResetScan={scanEngine.handleResetScan}
              onOpenReport={ctrl.handleOpenCurrentReport}
              onExportResults={ctrl.handleExportCurrent}
              activeUsbPolicy={scanEngine.activeUsbPolicy}
              activeTask={scanEngine.activeTask}
              resumableCheckpoint={scanEngine.resumableCheckpoint}
              onResumeFromCheckpoint={scanEngine.handleResumeFromCheckpoint}
              onDiscardCheckpoint={scanEngine.handleDiscardCheckpoint}
              surfaceScanSubTab={ctrl.surfaceScanSubTab}
              onChangeSurfaceScanSubTab={ctrl.setSurfaceScanSubTab}
              blocks={scanEngine.blocks}
              activeBlockIndex={scanEngine.activeBlockIndex}
              selectedBlock={scanEngine.selectedBlock}
              onSelectBlock={scanEngine.setSelectedBlock}
              focusLbaSignal={ctrl.focusLbaSignal}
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
              onSelectTask={ctrl.handleSelectTask}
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
                ctrl.setSurfaceScanSubTab('map');
              }}
              onOpenRecoveryTool={ctrl.openRecoveryTool}
              onOpenHardwareTool={ctrl.openHardwareTool}
              onOpenUsbMatrix={() => ctrl.openExternalDeviceModal('matrix')}
              onOpenGuide={() => ctrl.openSettingsPanel('guide')}
              onSwitchMainTab={ctrl.setActiveTab}
              onSelectGuidedGoal={ctrl.handleSelectGuidedGoal}
            />
          )}

          {ctrl.activeTab === 'logs' && hardware.activeDrive && (
            <ErrorLogsView
              logs={scanEngine.errorLogs}
              blocks={scanEngine.blocks}
              badCount={scanEngine.badCount}
              latestBadLba={scanEngine.latestBadLba}
              onClearLogs={() => scanEngine.setErrorLogs([])}
              onSelectLbaOnMap={ctrl.handleSelectLbaOnErrorLog}
              onOpenRecoveryTool={ctrl.openRecoveryTool}
              onOpenHardwareTool={ctrl.openHardwareTool}
            />
          )}

          {(ctrl.activeTab === 'health' || ctrl.activeTab === 'smart') &&
            hardware.activeDrive &&
            (() => {
              const commonHealthProps = {
                drive: hardware.activeDrive,
                telemetry: scanEngine.telemetry,
                calculatedHealth: scanEngine.calculatedHealth,
                scanRecords: watchdogHistory.scanRecords,
                smartSnapshots: watchdogHistory.smartSnapshots,
                customSmartThresholds: watchdogHistory.customSmartThresholds,
                forecastRiskThresholds: watchdogHistory.forecastRiskThresholds,
                userSmartAliases: watchdogHistory.userSmartAliases,
                onUpdateUserSmartAliases: watchdogHistory.handleUpdateUserSmartAliases,
                onLinkSmartThresholdRule: watchdogHistory.handleLinkSmartThresholdRule,
                onRecordSmartSnapshot: watchdogHistory.handleRecordSmartSnapshot,
                onOpenThresholdSettings: () => ctrl.openSettingsPanel('options', 'smart_thresholds'),
                onStartScan: ctrl.handleStartScanFromHealth,
                onOpenVendorModal: () => ctrl.openHardwareTool('vendor'),
                onOpenRemapModal: () => ctrl.openHardwareTool('remap'),
                onOpenHardwareDetails: () => ctrl.openHardwareTool('specs'),
                locale
              };
              if (ctrl.activeTab === 'health') {
                return (
                  <HealthSummaryDashboard
                    {...commonHealthProps}
                    blocks={scanEngine.blocks}
                    activeMethodId={scanEngine.selectedMethodId}
                    scanMode={scanEngine.scanMode}
                    onSelectBlock={ctrl.handleSelectBlockFromHealth}
                    onRefreshSmart={() => void hardware.handleRescanDrives()}
                    viewMode="health_only"
                  />
                );
              }
              return (
                <div className="space-y-3">
                  <HealthSummaryDashboard
                    {...commonHealthProps}
                    onRefreshSmart={ctrl.handleRefreshSmartWithLogs}
                    onOpenFeaturesModal={() => ctrl.openHardwareTool('features')}
                    viewMode="smart_only"
                    isTauriRuntime={hardware.isNativeRuntime}
                    smartSelfTestState={hardware.smartSelfTestByDrive[hardware.activeDrive.id] || null}
                    onRunSmartSelfTest={type => void hardware.handleRunSmartSelfTest(type)}
                    onPollSmartSelfTest={() => void hardware.handlePollSmartSelfTest(hardware.activeDrive?.id)}
                    smartLogRefreshSignal={ctrl.smartLogRefreshSignal}
                    onInspectLbaInGrid={ctrl.handleInspectLbaInGrid}
                    onOpenHexInspector={lba => ctrl.openRecoveryTool('hex', { targetLba: lba })}
                    onTraceLbaFile={lba => ctrl.openRecoveryTool('tracer', { targetLba: lba })}
                    onOpenRepairRange={range => ctrl.openRecoveryTool('repair', { range })}
                  />
                </div>
              );
            })()}

          {ctrl.activeTab === 'history' && (
            <HistoryAndComparison
              records={watchdogHistory.scanRecords}
              onDeleteRecord={id => watchdogHistory.setScanRecords(prev => prev.filter(r => r.id !== id))}
              onClearAll={() => watchdogHistory.setScanRecords([])}
              onViewRecordReport={record => ctrl.setActiveReportRecord(record)}
              onExportRecord={record => ctrl.handleOpenExportModal(record)}
            />
          )}

          {ctrl.activeTab === 'fleet' && (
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
                  ctrl.handleDriveChange(driveId);
                  ctrl.setSurfaceScanSubTab('map');
                  ctrl.setActiveTab('scan');
                }}
                onOpenHardwareDetails={driveId => {
                  ctrl.handleDriveChange(driveId);
                  ctrl.openHardwareTool('specs');
                }}
                onOpenUsbMatrix={driveId => {
                  ctrl.handleDriveChange(driveId);
                  ctrl.openExternalDeviceModal('matrix');
                }}
                onBatchQuickAudit={ctrl.handleBatchQuickAudit}
                onOpenParallelScan={() => ctrl.openHardwareTool('parallel')}
              />
            </Suspense>
          )}

          {ctrl.activeTab === 'recovery' && (
            <Suspense fallback={null}>
              <RecoveryWorkbench
                activeTool={ctrl.activeRecoveryTool}
                onSelectTool={ctrl.setActiveRecoveryTool}
                uiMode={wizardCtrl.recoveryUiMode}
                onChangeUiMode={wizardCtrl.handleChangeRecoveryUiMode}
                readOnlyLocked={wizardCtrl.recoveryReadOnlyLock}
                onToggleReadOnlyLock={wizardCtrl.handleToggleRecoveryReadOnlyLock}
                onOpenHardwareMaintenanceTool={tool => ctrl.openHardwareTool(tool)}
                activeDrive={hardware.activeDrive}
                drives={hardware.drives}
                scanningDriveIds={scanningDriveIds}
                blocks={scanEngine.blocks}
                errorLogs={scanEngine.errorLogs}
                scanRecords={watchdogHistory.scanRecords}
                locale={locale}
                hexInspectorTargetLba={ctrl.hexInspectorTargetLba}
                bitCarvingTargetLba={ctrl.bitCarvingTargetLba}
                fileTracerTargetLba={ctrl.fileTracerTargetLba}
                lbaClonerRange={ctrl.lbaClonerRange}
                repairTargetRange={ctrl.repairTargetRange}
                onRepairSectors={scanEngine.handleRepairSectors}
                onOpenHexInspector={lba => ctrl.openRecoveryTool('hex', { targetLba: lba })}
                onOpenLbaCloner={range => ctrl.openRecoveryTool('cloner', { range })}
                onRescanDrives={hardware.handleRescanDrives}
                isRescanning={hardware.isRescanningDrives}
                onOpenRecoveryWizard={options => wizardCtrl.handleOpenRecoveryWizard(options)}
                onMountOpfsDiagnosticDrive={hardware.handleMountOpfsDiagnosticDrive}
                onMountLocalImage={hardware.handleTriggerLocalImagePicker}
                onOpenReportPreview={ctrl.handleOpenCurrentReport}
              />
            </Suspense>
          )}

          {ctrl.activeTab === 'tools' && (
            <Suspense fallback={null}>
              <HardwareToolsWorkbench
                activeTool={ctrl.activeHardwareTool}
                onSelectTool={ctrl.setActiveHardwareTool}
                drives={hardware.drives}
                activeDrive={hardware.activeDrive}
                selectedDriveId={hardware.selectedDriveId}
                telemetry={scanEngine.telemetry}
                blocks={scanEngine.blocks}
                errorLogs={scanEngine.errorLogs}
                badLbaHistory={badLbaHistory}
                locale={locale}
                highestTemp={scanEngine.currentTemp}
                hasBadSector={scanEngine.badCount > 0}
                externalTab={ctrl.externalModalTab}
                usbPolicyOverrides={hardware.usbPolicyOverrides}
                watchdogRules={watchdogHistory.watchdogRules}
                watchdogEvents={watchdogHistory.watchdogEvents}
                userSmartAliases={watchdogHistory.userSmartAliases}
                smartRemapTargetLba={ctrl.smartRemapTargetLba}
                queuedRepairBlockIds={scanEngine.queuedRepairBlockIds}
                readOnlyLocked={wizardCtrl.recoveryReadOnlyLock}
                onToggleReadOnlyLock={wizardCtrl.handleToggleRecoveryReadOnlyLock}
                onUnlockReadOnly={wizardCtrl.handleUnlockRecoveryReadOnlyLock}
                onSyncRepairQueue={scanEngine.setQueuedRepairBlockIds}
                onRepairSectors={scanEngine.handleRepairSectors}
                onNotifyIntegrityAlert={(title, body, severity) =>
                  prefs.dispatchNotification(title, body, severity)
                }
                onSelectDrive={ctrl.handleDriveChange}
                onEjectDrive={hardware.handleEjectDrive}
                onRescanDrives={hardware.handleRescanDrives}
                isRescanning={hardware.isRescanningDrives}
                onApplyUsbMatrixPolicy={ctrl.handleApplyUsbMatrixPolicy}
                onBenchmarkComplete={hardware.handleBenchmarkComplete}
                onTriggerNotification={prefs.dispatchNotification}
                onUpdateWatchdogRules={watchdogHistory.handleUpdateWatchdogRules}
                onClearWatchdogEvents={watchdogHistory.handleClearWatchdogEvents}
                onRunWatchdogNow={watchdogHistory.runWatchdogEvaluation}
                onOpenHexInspector={(lba = 0) => ctrl.openRecoveryTool('hex', { targetLba: lba })}
                onOpenLbaCloner={range => ctrl.openRecoveryTool('cloner', { range })}
                onOpenFileTracer={lba => ctrl.openRecoveryTool('tracer', { targetLba: lba })}
                onOpenRemapModal={() => ctrl.openHardwareTool('remap')}
                onOpenSanitizeTrim={() => ctrl.openHardwareTool('sanitize')}
                onMountOpfsDiagnosticDrive={hardware.handleMountOpfsDiagnosticDrive}
                onMountLocalImage={hardware.handleTriggerLocalImagePicker}
              />
            </Suspense>
          )}

          {ctrl.activeTab === 'settings' && (
            <Suspense fallback={null}>
              <SettingsWorkbench
                activePanel={ctrl.activeSettingsPanel}
                onSelectPanel={ctrl.setActiveSettingsPanel}
                optionsInitialSubTab={ctrl.optionsModalInitialTab}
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
                onImportMigration={ctrl.handleImportMigration}
                onChangeLocale={prefs.handleChangeLocale}
                minimizeToTray={prefs.minimizeToTray}
                onToggleMinimizeToTray={() => prefs.setMinimizeToTray(p => !p)}
                nativeOsNotificationsEnabled={prefs.nativeOsNotificationsEnabled}
                onToggleNativeOsNotifications={() => prefs.setNativeOsNotificationsEnabled(p => !p)}
                onTestNativeOsNotification={ctrl.handleTestNativeOsNotification}
                onOpenVendorDiagnostics={() => ctrl.openHardwareTool('vendor')}
                onOpenUpdateModal={ctrl.handleOpenUpdateModal}
              />
            </Suspense>
          )}
        </main>

        <BackgroundTelemetryRefresher
          drives={hardware.drives}
          onUpdateDrives={hardware.setDrives}
          isScanning={scanEngine.scanStatus === 'scanning'}
          isActive={
            (ctrl.activeTab === 'tools' && ctrl.activeHardwareTool === 'watchdog') ||
            ctrl.activeTab === 'health' ||
            ctrl.activeTab === 'smart' ||
            ctrl.activeTab === 'fleet'
          }
        />

        <AppModals
          locale={locale}
          drives={hardware.drives}
          selectedDriveId={hardware.selectedDriveId}
          smartSnapshots={watchdogHistory.smartSnapshots}
          scanRecords={watchdogHistory.scanRecords}
          forecastRiskThresholds={watchdogHistory.forecastRiskThresholds}
          activeReportRecord={ctrl.activeReportRecord}
          onCloseReport={() => ctrl.setActiveReportRecord(null)}
          completedSummaryRecord={ctrl.completedSummaryRecord}
          onCloseCompletedSummary={() => ctrl.setCompletedSummaryRecord(null)}
          onOpenReportFromSummary={rec => ctrl.setActiveReportRecord(rec)}
          onOpenClonerFromSummary={() => {
            const rec = ctrl.completedSummaryRecord;
            if (rec && rec.driveId !== hardware.selectedDriveId) {
              ctrl.handleDriveChange(rec.driveId);
            }
            const lbas = rec?.badLbaList ?? [];
            const range =
              lbas.length > 0
                ? { startLba: Math.min(...lbas), endLba: Math.max(...lbas) }
                : null;
            ctrl.openRecoveryTool('cloner', { range });
          }}
          onOpenRemapFromSummary={() => {
            const rec = ctrl.completedSummaryRecord;
            if (rec && rec.driveId !== hardware.selectedDriveId) {
              ctrl.handleDriveChange(rec.driveId);
            }
            const firstLba = rec?.badLbaList?.[0];
            ctrl.openHardwareTool(
              'remap',
              typeof firstLba === 'number' ? { targetLba: firstLba } : undefined
            );
          }}
          onTraceBadLbaFromSummary={lba => {
            const rec = ctrl.completedSummaryRecord;
            if (rec && rec.driveId !== hardware.selectedDriveId) {
              ctrl.handleDriveChange(rec.driveId);
            }
            ctrl.openRecoveryTool('tracer', { targetLba: lba });
          }}
          exportTargetRecord={ctrl.exportTargetRecord}
          onCloseExport={() => ctrl.setExportTargetRecord(null)}
          resolveBadBlocksForRecord={ctrl.resolveBadBlocksForRecord}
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
            ctrl.openRecoveryTool(tool);
          }}
          winpePowerAction={winpe.winpePowerModalAction}
          winpeBusy={winpe.winpeBusy}
          isScanning={scanEngine.tasks.some(t => t.status === 'running')}
          onCancelWinpePower={() => winpe.setWinpePowerModalAction(null)}
          onConfirmWinpePower={() => void winpe.handleConfirmWinpePower()}
        />

        <AppFooter
          locale={locale}
          isBrowserSimulatorMode={hardware.isBrowserSimulatorMode}
          onCheckUpdates={() => void watchdogHistory.checkUpdates(true)}
          onOpenAbout={() => ctrl.openSettingsPanel('about')}
        />
      </div>
    </div>
  );
}
