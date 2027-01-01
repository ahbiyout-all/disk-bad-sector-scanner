import React from 'react';
import {
  AppLocale,
  DiskDrive,
  ErrorLogItem,
  HardwareToolTab,
  ScanTelemetry,
  SectorBlock,
  SpecializedScanMethodId,
  WatchdogRule,
  WatchdogTriggerEvent
} from '../types';
import { t } from '../utils/i18n';
import { UserSmartAliasRecord } from '../utils/smartAttributeCatalog';
import {
  Activity,
  Cpu,
  Eraser,
  FolderLock,
  Layers,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Unlock,
  Usb
} from 'lucide-react';
import { isTauriDesktopRuntime } from '../utils/nativeDriveEngine';
import { DiskHardwareDetailsModal } from './DiskHardwareDetailsModal';
import { ExternalDeviceModal, ExternalDeviceModalTab } from './ExternalDeviceModal';
import { RaidReconstructorPanel } from './RaidReconstructorPanel';
import { TrayGuardianModal } from './TrayGuardianModal';
import { DriveFeaturesModal } from './DriveFeaturesModal';
import { FolderLbaIntegrityPanel } from './FolderLbaIntegrityPanel';
import { SanitizeTrimModal } from './SanitizeTrimModal';

export interface HardwareToolsWorkbenchProps {
  activeTool: HardwareToolTab;
  onSelectTool: (tool: HardwareToolTab) => void;
  drives: DiskDrive[];
  activeDrive?: DiskDrive;
  selectedDriveId: string;
  telemetry: ScanTelemetry;
  blocks: SectorBlock[];
  errorLogs: ErrorLogItem[];
  badLbaHistory?: number[];
  locale: AppLocale;
  highestTemp: number | null;
  hasBadSector: boolean;
  externalTab?: ExternalDeviceModalTab;
  usbPolicyOverrides: Record<string, string>;
  watchdogRules: WatchdogRule[];
  watchdogEvents: WatchdogTriggerEvent[];
  userSmartAliases?: UserSmartAliasRecord[];
  readOnlyLocked?: boolean;
  onToggleReadOnlyLock?: () => void;
  onUnlockReadOnly?: () => void;
  onNotifyIntegrityAlert?: (title: string, body: string, severity: 'warning' | 'critical') => void;
  onSelectDrive: (id: string) => void;
  onEjectDrive: (id: string) => Promise<{ success: boolean; message: string }> | void;
  onRescanDrives: () => Promise<void>;
  isRescanning?: boolean;
  onApplyUsbMatrixPolicy: (
    driveId: string,
    profileKey: string | null,
    recommendedMethodId?: SpecializedScanMethodId
  ) => void;
  onTriggerNotification: (
    title: string,
    body: string,
    severity?: 'info' | 'warning' | 'critical'
  ) => void;
  onUpdateWatchdogRules: (rules: WatchdogRule[]) => void;
  onClearWatchdogEvents: () => void;
  onRunWatchdogNow: () => void;
  onOpenHexInspector: (lba?: number) => void;
  onOpenLbaCloner: (range: { startLba: number; endLba: number }) => void;
  onOpenFileTracer: (lba: number) => void;
  onOpenRemapModal?: () => void;
  onOpenSanitizeTrim?: () => void;
  onMountOpfsDiagnosticDrive?: () => Promise<void> | void;
  onMountLocalImage?: () => void;
}

export const HardwareToolsWorkbench: React.FC<HardwareToolsWorkbenchProps> = ({
  activeTool,
  onSelectTool,
  drives,
  activeDrive,
  selectedDriveId,
  blocks,
  errorLogs,
  badLbaHistory = [],
  locale,
  highestTemp,
  hasBadSector,
  externalTab = 'connected',
  usbPolicyOverrides,
  watchdogRules,
  watchdogEvents,
  userSmartAliases = [],
  readOnlyLocked = true,
  onToggleReadOnlyLock,
  onUnlockReadOnly,
  onNotifyIntegrityAlert,
  onSelectDrive,
  onEjectDrive,
  onRescanDrives,
  isRescanning = false,
  onApplyUsbMatrixPolicy,
  onTriggerNotification,
  onUpdateWatchdogRules,
  onClearWatchdogEvents,
  onRunWatchdogNow,
  onOpenHexInspector,
  onOpenLbaCloner,
  onOpenFileTracer,
  onOpenSanitizeTrim,
  onMountOpfsDiagnosticDrive,
  onMountLocalImage
}) => {
  const en = locale === 'en';

  const hardwareTools: {
    id: HardwareToolTab;
    label: string;
    icon: React.ReactNode;
    driveRequired: boolean;
    badge?: string;
    badgeTone?: 'amber' | 'red';
  }[] = [
    {
      id: 'specs',
      label: en ? 'Specs & Link' : '스펙·링크',
      icon: <Cpu className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: true
    },
    {
      id: 'usb',
      label: en ? 'External & USB' : '외장·USB',
      icon: <Usb className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: false
    },
    {
      id: 'raid',
      label: en ? 'Virtual RAID' : '가상 RAID 재구성',
      icon: <Layers className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: false
    },
    {
      id: 'watchdog',
      label: en ? 'Watchdog' : '워치독',
      icon: <ShieldCheck className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: false,
      badge: watchdogEvents.length > 0 ? String(watchdogEvents.length) : undefined,
      badgeTone: 'amber'
    },
    {
      id: 'features',
      label: en ? 'APM / Cache' : '전원·캐시 제어',
      icon: <Sliders className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: true
    }
  ];

  const maintenanceTools: {
    id: HardwareToolTab;
    label: string;
    icon: React.ReactNode;
    driveRequired: boolean;
    badge?: string;
    badgeTone?: 'amber' | 'red';
  }[] = [
    {
      id: 'integrity',
      label: t(locale, 'tab.integrity'),
      icon: <FolderLock className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: false
    },
    {
      id: 'sanitize',
      label: en ? 'Sanitize & TRIM' : 'Sanitize & TRIM',
      icon: <Eraser className="w-3.5 h-3.5 shrink-0" />,
      driveRequired: true
    }
  ];

  const allTools = [...hardwareTools, ...maintenanceTools];
  const resolvedToolId: HardwareToolTab = allTools.some(item => item.id === activeTool)
    ? activeTool
    : 'specs';
  const activeConfig = allTools.find(item => item.id === resolvedToolId) || hardwareTools[0];
  const needsDrive = activeConfig.driveRequired && !activeDrive;
  const isNativeDesktop = isTauriDesktopRuntime();

  const renderToolTab = (tool: (typeof allTools)[number]) => {
    const active = activeTool === tool.id;
    return (
      <button
        key={tool.id}
        type="button"
        onClick={() => onSelectTool(tool.id)}
        className={`h-10 px-2.5 border-b-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
          active
            ? 'border-blue-600 text-blue-600 dark:text-blue-400'
            : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
        }`}
      >
        {tool.icon}
        <span>{tool.label}</span>
        {tool.badge && (
          <span
            className={`font-mono text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded ${
              tool.badgeTone === 'red'
                ? 'bg-red-600/15 text-red-600 dark:text-red-400'
                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            }`}
          >
            {tool.badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-3">
      {/* Compact Horizontal Sub-Tab Bar */}
      <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md px-3 flex items-center justify-between gap-3 overflow-x-auto scrollbar-thin">
        <nav aria-label="Hardware and Watchdog Tools" className="flex items-center gap-1">
          {hardwareTools.map(renderToolTab)}
          <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 mx-1 shrink-0" aria-hidden="true" />
          {maintenanceTools.map(renderToolTab)}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          {onToggleReadOnlyLock && (
            <button
              type="button"
              aria-pressed={readOnlyLocked}
              onClick={onToggleReadOnlyLock}
              title={
                readOnlyLocked
                  ? en
                    ? 'Forensic Read-Only Lock active: Bad Sector Repair (Zero-Fill) & Sanitize writes are blocked until unlocked'
                    : '읽기 전용 잠금 활성: 배드섹터 수복(제로필) 및 Sanitize 쓰기 실행이 잠겨 있습니다'
                  : en
                  ? 'Write-enabled mode: click to re-enable Read-Only Protection Lock'
                  : '쓰기 허용 상태: 클릭하면 읽기 전용 잠금을 다시 켭니다'
              }
              className={`h-7 px-2.5 rounded border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                readOnlyLocked
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15'
              }`}
            >
              {readOnlyLocked ? (
                <Lock className="w-3 h-3 shrink-0" />
              ) : (
                <Unlock className="w-3 h-3 shrink-0" />
              )}
              <span>
                {readOnlyLocked
                  ? en ? 'Read-Only ON' : '읽기 전용 ON'
                  : en ? 'Write Unlocked' : '쓰기 허용'}
              </span>
            </button>
          )}

          <div className="hidden xl:flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
            <Activity className="w-3.5 h-3.5 text-blue-500" />
            <span>{drives.length} {en ? 'Drives' : '대 연결'}</span>
          </div>
        </div>
      </div>

      {/* Drive-Required Guardrail or Active Inline Tool */}
      {needsDrive ? (
        <section className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-500 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {t(locale, 'workbench.needDriveTitle')}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl">
                {t(locale, 'workbench.needDriveDesc')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
            {onMountOpfsDiagnosticDrive && (
              <button
                type="button"
                onClick={() => void onMountOpfsDiagnosticDrive()}
                className="h-8 px-3.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>{en ? 'Mount 8MB OPFS Image' : '진단용 이미지 마운트 (OPFS 8MB)'}</span>
              </button>
            )}
            {onMountLocalImage && (
              <button
                type="button"
                onClick={onMountLocalImage}
                className="h-8 px-3.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{en ? 'Load .img/.dd File' : '로컬 이미지 마운트'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void onRescanDrives()}
              disabled={isRescanning}
              className="h-8 px-3.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRescanning ? 'animate-spin' : ''}`} />
              <span>{t(locale, 'nav.rescan')}</span>
            </button>
          </div>
        </section>
      ) : (
        <div>
          {!isNativeDesktop && (resolvedToolId === 'features' || resolvedToolId === 'sanitize') && (
            <div className="mb-3 p-3 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 flex items-start gap-2.5 text-xs">
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {en
                    ? 'Desktop Native (Administrator) Required for Direct Hardware Control'
                    : 'Tauri 데스크톱(관리자 권한) 전용 하드웨어 제어 기능'}
                </div>
                <p className="text-[11px] opacity-90 mt-0.5">
                  {en
                    ? 'Browser sandbox cannot issue raw ATA SET FEATURES, NVMe Format/Sanitize, or TRIM IOCTLs to physical disks. Inspect parameters here or launch the desktop build for live execution.'
                    : '웹 브라우저 샌드박스 환경에서는 물리 디스크에 ATA SET FEATURES, NVMe Sanitize 또는 OS TRIM IOCTL을 직접 전송할 수 없습니다. 실제 실행은 Tauri 데스크톱 앱(관리자 권한)에서 지원됩니다.'}
                </p>
              </div>
            </div>
          )}

          {resolvedToolId === 'specs' && activeDrive && (
            <DiskHardwareDetailsModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drive={activeDrive}
              userSmartAliases={userSmartAliases}
              onRescanHardware={onRescanDrives}
              onOpenHexInspector={onOpenHexInspector}
            />
          )}

          {resolvedToolId === 'usb' && (
            <ExternalDeviceModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drives={drives}
              selectedDriveId={selectedDriveId}
              onSelectDrive={onSelectDrive}
              onEjectDrive={onEjectDrive}
              onRescanDrives={onRescanDrives}
              initialTab={externalTab}
              usbPolicyOverrides={usbPolicyOverrides}
              onApplyUsbMatrixPolicy={onApplyUsbMatrixPolicy}
            />
          )}

          {resolvedToolId === 'raid' && (
            <RaidReconstructorPanel
              drives={drives}
              locale={locale}
              onSelectDrive={onSelectDrive}
              onRescanDrives={onRescanDrives}
              onMountLocalImage={onMountLocalImage}
            />
          )}

          {resolvedToolId === 'watchdog' && (
            <TrayGuardianModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drives={drives}
              highestTemp={highestTemp}
              hasBadSector={hasBadSector}
              onTriggerNotification={(title, body) => onTriggerNotification(title, body, 'warning')}
              watchdogRules={watchdogRules}
              onUpdateWatchdogRules={onUpdateWatchdogRules}
              watchdogEvents={watchdogEvents}
              onClearWatchdogEvents={onClearWatchdogEvents}
              onRunWatchdogNow={onRunWatchdogNow}
            />
          )}

          {resolvedToolId === 'features' && activeDrive && (
            <DriveFeaturesModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drive={activeDrive}
              onOpenSanitizeTrim={() => {
                if (onOpenSanitizeTrim) {
                  onOpenSanitizeTrim();
                } else {
                  onSelectTool('sanitize');
                }
              }}
            />
          )}

          {resolvedToolId === 'integrity' && (
            <FolderLbaIntegrityPanel
              drives={drives}
              activeDrive={activeDrive}
              sectorBlocks={blocks}
              errorLogs={errorLogs}
              badLbaHistory={badLbaHistory}
              locale={locale}
              onNotifyIntegrityAlert={onNotifyIntegrityAlert}
              onOpenHexInspector={lba => onOpenHexInspector(lba)}
              onOpenLbaCloner={onOpenLbaCloner}
              onOpenFileTracer={onOpenFileTracer}
            />
          )}

          {resolvedToolId === 'sanitize' && activeDrive && (
            <SanitizeTrimModal
              isOpen={true}
              isInline={true}
              onClose={() => {}}
              drive={activeDrive}
              onRefreshHardware={onRescanDrives}
              readOnlyLocked={readOnlyLocked}
              onUnlockReadOnly={onUnlockReadOnly}
            />
          )}
        </div>
      )}
    </div>
  );
};

