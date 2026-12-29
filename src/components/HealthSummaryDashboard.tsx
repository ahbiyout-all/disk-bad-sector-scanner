import React, { useMemo, useState } from 'react';
import {
  CustomSmartThresholdRule,
  DiskDrive,
  ScanTelemetry,
  SmartSelfTestState,
  SmartSelfTestType,
  SavedScanRecord,
  SmartExtendedLogsResponse,
  SmartHistorySnapshot,
  SmartThresholdComparison
} from '../types';
import { calculateHardwareVitals } from '../utils/hardwareTelemetry';
import { evaluateSmartAttributeThreshold } from '../utils/smartThresholds';
import {
  loadUserSmartAliases,
  matchSmartDriveRule,
  resolveSmartAttributeInfo,
  UserSmartAliasRecord
} from '../utils/smartAttributeCatalog';
import {
  detectVendor,
  getVendorProfile
} from '../utils/vendorDiagnostics';
import { TemperatureLineChart } from './TemperatureLineChart';
import { SmartAttributeTrendChart } from './SmartAttributeTrendChart';
import { SmartExtendedLogsPanel } from './SmartExtendedLogsPanel';
import { HealthOverviewCards } from './health/HealthOverviewCards';
import { SmartAttributesTablePanel } from './health/SmartAttributesTablePanel';
import { FirmwareDiagnosticLogStream } from './health/FirmwareDiagnosticLogStream';
import { AlertTriangle } from 'lucide-react';

interface HealthSummaryDashboardProps {
  drive: DiskDrive;
  telemetry: ScanTelemetry;
  calculatedHealth: number | null;
  onStartScan?: () => void;
  onRefreshSmart?: () => void;
  onOpenRemapModal?: () => void;
  onOpenHardwareDetails?: () => void;
  onOpenFeaturesModal?: () => void;
  viewMode?: 'all' | 'health_only' | 'smart_only';
  smartSelfTestState?: SmartSelfTestState | null;
  onRunSmartSelfTest?: (testType: SmartSelfTestType | 'abort') => void;
  onPollSmartSelfTest?: () => void;
  smartLogRefreshSignal?: number;
  isTauriRuntime?: boolean;
  scanRecords?: SavedScanRecord[];
  smartSnapshots?: SmartHistorySnapshot[];
  onRecordSmartSnapshot?: (drive: DiskDrive) => void;
  customSmartThresholds?: CustomSmartThresholdRule[];
  onOpenThresholdSettings?: () => void;
  userSmartAliases?: UserSmartAliasRecord[];
  onUpdateUserSmartAliases?: (aliases: UserSmartAliasRecord[]) => void;
  onLinkSmartThresholdRule?: (input: {
    attributeId: number;
    attributeName: string;
    comparisonMode: SmartThresholdComparison;
    warningThreshold: number | null;
    criticalThreshold: number | null;
    openSettings?: boolean;
  }) => void;
  locale?: 'ko' | 'en';
  onInspectLbaInGrid?: (lba: number) => void;
  onOpenHexInspector?: (lba: number) => void;
  onTraceLbaFile?: (lba: number) => void;
  onOpenRepairRange?: (range: { startLba: number; endLba: number }) => void;
}

const EMPTY_SCAN_RECORDS: SavedScanRecord[] = [];
const EMPTY_SMART_SNAPSHOTS: SmartHistorySnapshot[] = [];
const EMPTY_CUSTOM_THRESHOLDS: CustomSmartThresholdRule[] = [];

export const HealthSummaryDashboard: React.FC<HealthSummaryDashboardProps> = ({
  drive,
  telemetry,
  calculatedHealth,
  onStartScan,
  onRefreshSmart,
  onOpenRemapModal,
  onOpenHardwareDetails,
  onOpenFeaturesModal,
  viewMode = 'all',
  smartSelfTestState,
  onRunSmartSelfTest,
  onPollSmartSelfTest,
  smartLogRefreshSignal = 0,
  isTauriRuntime = false,
  scanRecords = EMPTY_SCAN_RECORDS,
  smartSnapshots = EMPTY_SMART_SNAPSHOTS,
  onRecordSmartSnapshot,
  customSmartThresholds = EMPTY_CUSTOM_THRESHOLDS,
  onOpenThresholdSettings,
  userSmartAliases,
  onUpdateUserSmartAliases,
  onLinkSmartThresholdRule,
  locale = 'ko',
  onInspectLbaInGrid,
  onOpenHexInspector,
  onTraceLbaFile,
  onOpenRepairRange
}) => {
  const [nativeExtendedLogs, setNativeExtendedLogs] = useState<SmartExtendedLogsResponse | null>(null);
  const [localAliases, setLocalAliases] = useState<UserSmartAliasRecord[]>(() =>
    loadUserSmartAliases()
  );
  const effectiveAliases = userSmartAliases ?? localAliases;
  const commitAliases = (next: UserSmartAliasRecord[]) => {
    if (onUpdateUserSmartAliases) {
      onUpdateUserSmartAliases(next);
    } else {
      setLocalAliases(next);
    }
  };

  const vendorKey = detectVendor(drive);
  const vendorProfile = getVendorProfile(vendorKey);
  const matchedDriveRule = matchSmartDriveRule(drive);
  const vitals = calculateHardwareVitals(drive, telemetry, 1);

  const evaluatedAttributes = useMemo(
    () =>
      drive.smartAttributes.map(attr => ({
        attr,
        resolved: resolveSmartAttributeInfo(attr, drive, effectiveAliases),
        evalResult: evaluateSmartAttributeThreshold(attr, customSmartThresholds)
      })),
    [drive, effectiveAliases, customSmartThresholds]
  );

  const thresholdBreaches = useMemo(
    () =>
      evaluatedAttributes
        .filter(item => item.evalResult.isBreached)
        .map(item => ({
          attr: item.attr,
          resolved: item.resolved,
          ...item.evalResult
        })),
    [evaluatedAttributes]
  );

  const criticalThresholdBreaches = thresholdBreaches.filter(b => b.severity === 'critical');
  const hasFirmwareBreaches = criticalThresholdBreaches.some(b => b.isFirmwareBreach);
  const hasThresholdBreaches = thresholdBreaches.length > 0;
  const hasCriticalBreaches = criticalThresholdBreaches.length > 0;
  const hasSmartData = drive.smartAttributes.length > 0;

  return (
    <div className="space-y-3 sm:space-y-4">
      {viewMode !== 'smart_only' && (
        <>
          <HealthOverviewCards
            drive={drive}
            telemetry={telemetry}
            calculatedHealth={calculatedHealth}
            vitals={vitals}
            thresholdBreaches={thresholdBreaches}
            hasFirmwareBreaches={hasFirmwareBreaches}
            hasCriticalBreaches={hasCriticalBreaches}
            onOpenHardwareDetails={onOpenHardwareDetails}
          />

          <TemperatureLineChart
            drive={drive}
            currentTemperature={vitals.temperatureC}
            isScanning={telemetry.status === 'scanning'}
          />

          <SmartAttributeTrendChart
            drive={drive}
            scanRecords={scanRecords}
            smartSnapshots={smartSnapshots}
            customSmartThresholds={customSmartThresholds}
            userSmartAliases={effectiveAliases}
            onStartScan={onStartScan}
            onRecordSmartSnapshot={onRecordSmartSnapshot}
          />

          {drive.isUsb2 && (
            <div className="p-3.5 rounded-lg border border-amber-300/80 dark:border-amber-800/60 bg-amber-50/50 dark:bg-amber-950/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold flex items-center gap-1.5">
                    <span>USB 2.0 레거시 인터페이스 검사 주의 사항</span>
                    <span className="px-1.5 py-0.2 rounded text-[10px] font-mono bg-amber-200/80 dark:bg-amber-900 text-amber-800 dark:text-amber-300 font-semibold">
                      최대 480Mbps (~35MB/s)
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80 leading-relaxed">
                    USB 2.0은 5V 500mA(2.5W) 전력 및 단일 큐 BOT 방식으로 동작합니다. 전원 부족 시 외장 HDD의 불안정 섹터(Pending Sector)가 유발될 수 있으며, 전송 대역폭 한계로 고속 버스트 스캔 속도가 약 30MB/s 내외로 제한됩니다.
                  </p>
                </div>
              </div>
              <span className="shrink-0 px-2.5 py-1 rounded bg-amber-600 text-white text-[11px] font-semibold">
                BOT 프로토콜 제한
              </span>
            </div>
          )}
        </>
      )}

      {viewMode !== 'health_only' && (
        <>
          {viewMode === 'smart_only' && (
            <SmartAttributeTrendChart
              drive={drive}
              scanRecords={scanRecords}
              smartSnapshots={smartSnapshots}
              customSmartThresholds={customSmartThresholds}
              userSmartAliases={effectiveAliases}
              onStartScan={onStartScan}
              onRecordSmartSnapshot={onRecordSmartSnapshot}
            />
          )}

          <SmartAttributesTablePanel
            drive={drive}
            vendorKey={vendorKey}
            vendorProfile={vendorProfile}
            matchedDriveRule={matchedDriveRule}
            evaluatedAttributes={evaluatedAttributes}
            thresholdBreaches={thresholdBreaches}
            hasFirmwareBreaches={hasFirmwareBreaches}
            hasCriticalBreaches={hasCriticalBreaches}
            hasThresholdBreaches={hasThresholdBreaches}
            hasSmartData={hasSmartData}
            effectiveAliases={effectiveAliases}
            onCommitAliases={commitAliases}
            customSmartThresholds={customSmartThresholds}
            isTauriRuntime={isTauriRuntime}
            smartSelfTestState={smartSelfTestState}
            onRunSmartSelfTest={onRunSmartSelfTest}
            onPollSmartSelfTest={onPollSmartSelfTest}
            onRefreshSmart={onRefreshSmart}
            onOpenRemapModal={onOpenRemapModal}
            onOpenThresholdSettings={onOpenThresholdSettings}
            onOpenFeaturesModal={onOpenFeaturesModal}
            onLinkSmartThresholdRule={onLinkSmartThresholdRule}
          />

          <SmartExtendedLogsPanel
            drive={drive}
            isTauriRuntime={isTauriRuntime}
            refreshSignal={smartLogRefreshSignal}
            onLogsLoaded={setNativeExtendedLogs}
          />

          <FirmwareDiagnosticLogStream
            drive={drive}
            nativeLogs={nativeExtendedLogs}
            smartSnapshots={smartSnapshots}
            isTauriRuntime={isTauriRuntime}
            locale={locale}
            onRefresh={onRefreshSmart}
            onInspectLbaInGrid={onInspectLbaInGrid}
            onOpenHexInspector={onOpenHexInspector}
            onTraceLbaFile={onTraceLbaFile}
            onOpenRepairRange={onOpenRepairRange}
          />
        </>
      )}
    </div>
  );
};
