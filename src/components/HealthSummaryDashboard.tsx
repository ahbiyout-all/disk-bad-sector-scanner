import React, { useMemo, useState } from 'react';
import {
  CustomSmartThresholdRule,
  DiskDrive,
  ScanTelemetry,
  SectorBlock,
  SpecializedScanMethodId,
  SmartSelfTestState,
  SmartSelfTestType,
  SavedScanRecord,
  SmartExtendedLogsResponse,
  SmartHistorySnapshot,
  SmartThresholdComparison
} from '../types';
import { calculateHardwareVitals } from '../utils/hardwareTelemetry';
import { evaluateSmartAttributeThreshold } from '../utils/smartThresholds';
import { ForecastRiskThresholds } from '../utils/smartFailureForecast';
import {
  loadUserSmartAliases,
  matchSmartDriveRule,
  resolveSmartAttributeInfo,
  UserSmartAliasRecord
} from '../utils/smartAttributeCatalog';
import {
  detectVendor,
  getVendorProfile,
  getDriveMediaAnalysis,
  getTailoredActionMethods
} from '../utils/vendorDiagnostics';
import { TemperatureLineChart } from './TemperatureLineChart';
import { LatencyHistogramDashboard } from './LatencyHistogramDashboard';
import { SmartAttributeTrendChart } from './SmartAttributeTrendChart';
import { SmartExtendedLogsPanel } from './SmartExtendedLogsPanel';
import { HealthOverviewCards } from './health/HealthOverviewCards';
import { PredictivePrognosticsPanel } from './health/PredictivePrognosticsPanel';
import { SmartAttributesTablePanel } from './health/SmartAttributesTablePanel';
import { FirmwareDiagnosticLogStream } from './health/FirmwareDiagnosticLogStream';
import {
  computeWeibullRul,
  evaluateThermalWearStress,
  extractThermalWearInputFromDrive,
  extractWeibullInputFromDrive,
  runPredictiveWeibullRul,
  runThermalWearEvaluation,
  ThermalWearReport,
  WeibullRulReport
} from '../utils/predictiveAnalyticsBridge';
import { AlertTriangle, ArrowRight, Cpu, Sparkles } from 'lucide-react';

interface HealthSummaryDashboardProps {
  drive: DiskDrive;
  telemetry: ScanTelemetry;
  calculatedHealth: number | null;
  blocks?: SectorBlock[];
  activeMethodId?: SpecializedScanMethodId;
  scanMode?: 'quick' | 'full';
  onSelectBlock?: (block: SectorBlock) => void;
  onStartScan?: () => void;
  onRefreshSmart?: () => void;
  onOpenVendorModal?: () => void;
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
  forecastRiskThresholds?: Partial<ForecastRiskThresholds>;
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
  blocks,
  activeMethodId,
  scanMode = 'full',
  onSelectBlock,
  onStartScan,
  onRefreshSmart,
  onOpenVendorModal,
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
  forecastRiskThresholds,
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
  const mediaAnalysis = getDriveMediaAnalysis(drive);
  const tailoredActions = getTailoredActionMethods(drive, telemetry);
  const vitals = calculateHardwareVitals(drive, telemetry, 1);

  const weibullInput = useMemo(() => extractWeibullInputFromDrive(drive), [drive]);
  const thermalInput = useMemo(() => extractThermalWearInputFromDrive(drive), [drive]);

  const syncWeibullReport = useMemo<WeibullRulReport | null>(
    () => (weibullInput ? computeWeibullRul(weibullInput) : null),
    [weibullInput]
  );
  const syncThermalReport = useMemo<ThermalWearReport | null>(
    () => (thermalInput ? evaluateThermalWearStress(thermalInput) : null),
    [thermalInput]
  );

  const [nativeWeibullReport, setNativeWeibullReport] = useState<WeibullRulReport | null>(null);
  const [nativeThermalReport, setNativeThermalReport] = useState<ThermalWearReport | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    if (!isTauriRuntime) {
      setNativeWeibullReport(null);
      setNativeThermalReport(null);
      return;
    }
    if (weibullInput) {
      runPredictiveWeibullRul(weibullInput).then(res => {
        if (!cancelled) setNativeWeibullReport(res);
      });
    } else {
      setNativeWeibullReport(null);
    }
    if (thermalInput) {
      runThermalWearEvaluation(thermalInput).then(res => {
        if (!cancelled) setNativeThermalReport(res);
      });
    } else {
      setNativeThermalReport(null);
    }
    return () => {
      cancelled = true;
    };
  }, [isTauriRuntime, weibullInput, thermalInput]);

  const weibullReport = nativeWeibullReport ?? syncWeibullReport;
  const thermalWearReport = nativeThermalReport ?? syncThermalReport;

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

          <PredictivePrognosticsPanel
            drive={drive}
            scanRecords={scanRecords}
            smartSnapshots={smartSnapshots}
            weibullReport={weibullReport}
            thermalWearReport={thermalWearReport}
            riskThresholds={forecastRiskThresholds}
            onRecordSmartSnapshot={onRecordSmartSnapshot}
            onStartScan={onStartScan}
            locale={locale}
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

          {blocks && (
            <LatencyHistogramDashboard
              blocks={blocks}
              drive={drive}
              activeMethodId={activeMethodId}
              scanMode={scanMode}
              isScanning={telemetry.status === 'scanning'}
              onSelectBlock={onSelectBlock}
              onStartScan={onStartScan}
              onOpenRemapModal={onOpenRemapModal}
            />
          )}

          {/* Vendor & Storage Media Tailored Action Banner */}
          <div className="p-3.5 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-gradient-to-r from-blue-50/80 via-white to-slate-50 dark:from-blue-950/30 dark:via-slate-900 dark:to-slate-900 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-lg bg-blue-600 text-white font-bold shrink-0 shadow-xs mt-0.5">
                <Cpu className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-slate-900 dark:text-slate-100">
                    제조사 및 저장매체 특성 진단: {vendorProfile.nameKo}
                  </span>
                  <span className={`px-2 py-0.2 rounded text-[10px] font-bold ${vendorProfile.badgeColor}`}>
                    {vendorProfile.vendor.toUpperCase()}
                  </span>
                  <span className="px-2 py-0.2 rounded text-[10px] font-mono bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border border-blue-500/20">
                    {mediaAnalysis.connectionCategoryKo}
                  </span>
                </div>

                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
                  <strong>주요 컨트롤러:</strong> {vendorProfile.controllerFamily} •{' '}
                  <strong className="ml-1">대역폭/전력:</strong> {mediaAnalysis.busBandwidth} /{' '}
                  {mediaAnalysis.powerDelivery}
                </p>

                <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-2 font-mono">
                  <span>권장 맞춤 조치 ({tailoredActions.length}건 준비됨):</span>
                  <span className="font-semibold text-blue-600 dark:text-blue-400">
                    1. {tailoredActions[0]?.title || '제조사 진단'}
                  </span>
                </div>
              </div>
            </div>

            {onOpenVendorModal && (
              <button
                onClick={onOpenVendorModal}
                className="shrink-0 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer self-end md:self-center"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span>제조사 차별화 조치 센터</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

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
