import React, { Suspense } from 'react';
import {
  AppLocale,
  CommandPaletteAction,
  DiskDrive,
  RecoveryToolTab,
  RecoveryUiMode,
  SavedScanRecord,
  SectorBlock,
  SmartHistorySnapshot
} from '../types';
import { PROJECT_INFO, ReleaseInfo } from '../config/projectInfo';
import type { WizardScenario } from '../utils/scanResultDocument';
import type { ForecastRiskThresholds } from '../utils/smartFailureForecast';
import { UserRecoveryWizardModal } from './UserRecoveryWizardModal';
import { WinpePowerConfirmModal } from './WinpePowerConfirmModal';

const ReportModal = React.lazy(() => import('./ReportModal').then(m => ({ default: m.ReportModal })));
const ExportModal = React.lazy(() => import('./ExportModal').then(m => ({ default: m.ExportModal })));
const UpdateModal = React.lazy(() => import('./UpdateModal').then(m => ({ default: m.UpdateModal })));
const ScanCompletionSummaryModal = React.lazy(() =>
  import('./ScanCompletionSummaryModal').then(m => ({ default: m.ScanCompletionSummaryModal }))
);
const CommandPaletteModal = React.lazy(() =>
  import('./CommandPaletteModal').then(m => ({ default: m.CommandPaletteModal }))
);

const EMPTY_SMART_SNAPSHOTS: SmartHistorySnapshot[] = [];
const EMPTY_SCAN_RECORDS: SavedScanRecord[] = [];

export interface AppModalsProps {
  locale: AppLocale;
  drives: DiskDrive[];
  selectedDriveId: string;
  smartSnapshots?: SmartHistorySnapshot[];
  scanRecords?: SavedScanRecord[];
  forecastRiskThresholds?: Partial<ForecastRiskThresholds>;
  activeReportRecord: SavedScanRecord | null;
  onCloseReport: () => void;
  completedSummaryRecord: SavedScanRecord | null;
  onCloseCompletedSummary: () => void;
  onOpenReportFromSummary: (rec: SavedScanRecord) => void;
  onOpenClonerFromSummary?: () => void;
  onOpenRemapFromSummary: () => void;
  onTraceBadLbaFromSummary?: (lba: number) => void;
  exportTargetRecord: SavedScanRecord | null;
  onCloseExport: () => void;
  resolveBadBlocksForRecord: (record: SavedScanRecord) => SectorBlock[];
  isUpdateModalOpen: boolean;
  updateRelease: ReleaseInfo | null;
  updateSource: 'github-live' | 'error';
  updateErrorMessage?: string;
  onCloseUpdateModal: () => void;
  onCheckUpdatesAgain: () => void;
  isCommandPaletteOpen: boolean;
  onCloseCommandPalette: () => void;
  commandPaletteActions: CommandPaletteAction[];
  isRecoveryWizardOpen: boolean;
  onCloseRecoveryWizard: () => void;
  wizardBadSectorRanges: Array<{ startLba: number; endLba: number }>;
  recoveryUiMode: RecoveryUiMode;
  onChangeRecoveryUiMode: (mode: RecoveryUiMode) => void;
  recoveryReadOnlyLock: boolean;
  onToggleRecoveryReadOnlyLock: () => void;
  wizardPresetScenario: WizardScenario | null;
  wizardOpenUnlockOnLaunch: boolean;
  wizardLaunchNonce: number;
  onOpenRecoveryWorkbenchFromWizard: (tool: RecoveryToolTab) => void;
  winpePowerAction: 'reboot' | 'shutdown' | null;
  winpeBusy: boolean;
  isScanning: boolean;
  onCancelWinpePower: () => void;
  onConfirmWinpePower: () => void;
}

export function AppModals({
  locale,
  drives,
  selectedDriveId,
  smartSnapshots = EMPTY_SMART_SNAPSHOTS,
  scanRecords = EMPTY_SCAN_RECORDS,
  forecastRiskThresholds,
  activeReportRecord,
  onCloseReport,
  completedSummaryRecord,
  onCloseCompletedSummary,
  onOpenReportFromSummary,
  onOpenClonerFromSummary,
  onOpenRemapFromSummary,
  onTraceBadLbaFromSummary,
  exportTargetRecord,
  onCloseExport,
  resolveBadBlocksForRecord,
  isUpdateModalOpen,
  updateRelease,
  updateSource,
  updateErrorMessage,
  onCloseUpdateModal,
  onCheckUpdatesAgain,
  isCommandPaletteOpen,
  onCloseCommandPalette,
  commandPaletteActions,
  isRecoveryWizardOpen,
  onCloseRecoveryWizard,
  wizardBadSectorRanges,
  recoveryUiMode,
  onChangeRecoveryUiMode,
  recoveryReadOnlyLock,
  onToggleRecoveryReadOnlyLock,
  wizardPresetScenario,
  wizardOpenUnlockOnLaunch,
  wizardLaunchNonce,
  onOpenRecoveryWorkbenchFromWizard,
  winpePowerAction,
  winpeBusy,
  isScanning,
  onCancelWinpePower,
  onConfirmWinpePower
}: AppModalsProps) {
  return (
    <>
      <Suspense fallback={null}>
        {activeReportRecord && (
          <ReportModal
            record={activeReportRecord}
            badBlocks={resolveBadBlocksForRecord(activeReportRecord)}
            smartSnapshots={smartSnapshots}
            scanRecords={scanRecords}
            forecastRiskThresholds={forecastRiskThresholds}
            onClose={onCloseReport}
          />
        )}

        {completedSummaryRecord && (
          <ScanCompletionSummaryModal
            isOpen={!!completedSummaryRecord}
            record={completedSummaryRecord}
            drive={drives.find(d => d.id === completedSummaryRecord.driveId) || null}
            locale={locale}
            onClose={onCloseCompletedSummary}
            onOpenFullReport={onOpenReportFromSummary}
            onOpenCloner={onOpenClonerFromSummary}
            onOpenRepair={onOpenRemapFromSummary}
            onTraceBadLba={onTraceBadLbaFromSummary}
          />
        )}

        {exportTargetRecord && (
          <ExportModal
            isOpen={!!exportTargetRecord}
            record={exportTargetRecord}
            badBlocks={resolveBadBlocksForRecord(exportTargetRecord)}
            smartSnapshots={smartSnapshots}
            scanRecords={scanRecords}
            forecastRiskThresholds={forecastRiskThresholds}
            onClose={onCloseExport}
          />
        )}

        {isUpdateModalOpen && (
          <UpdateModal
            isOpen={isUpdateModalOpen}
            release={updateRelease}
            currentVersion={PROJECT_INFO.version}
            source={updateSource}
            errorMessage={updateErrorMessage}
            onClose={onCloseUpdateModal}
            onCheckAgain={onCheckUpdatesAgain}
          />
        )}

        {isCommandPaletteOpen && (
          <CommandPaletteModal
            isOpen={isCommandPaletteOpen}
            onClose={onCloseCommandPalette}
            actions={commandPaletteActions}
            locale={locale}
          />
        )}

        <UserRecoveryWizardModal
          isOpen={isRecoveryWizardOpen}
          isStandaloneWindow={false}
          onClose={onCloseRecoveryWizard}
          drives={drives}
          selectedDriveId={selectedDriveId}
          locale={locale}
          badSectorRanges={wizardBadSectorRanges}
          uiMode={recoveryUiMode}
          onChangeUiMode={onChangeRecoveryUiMode}
          readOnlyLocked={recoveryReadOnlyLock}
          onToggleReadOnlyLock={onToggleRecoveryReadOnlyLock}
          presetScenario={wizardPresetScenario}
          openUnlockOnLaunch={wizardOpenUnlockOnLaunch}
          launchNonce={wizardLaunchNonce}
          onOpenWorkbenchTool={onOpenRecoveryWorkbenchFromWizard}
        />
      </Suspense>

      <WinpePowerConfirmModal
        action={winpePowerAction}
        locale={locale}
        busy={winpeBusy}
        isScanning={isScanning}
        onCancel={onCancelWinpePower}
        onConfirm={onConfirmWinpePower}
      />
    </>
  );
}
