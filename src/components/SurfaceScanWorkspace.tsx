import React from 'react';
import {
  AppLocale,
  DiagnosticTask,
  DiskDrive,
  HardwareToolTab,
  MainAppTab,
  PartitionEntryRecord,
  RecoveryToolTab,
  ScanTelemetry,
  SectorBlock,
  SpecializedScanMethodId,
  SurfacePrecisionOptions,
  SurfaceScanCheckpoint,
  SurfaceScanPrecisionLevel,
  SurfaceTestType,
  ThermalHistoryPoint,
  UsbSurfaceScanPolicy
} from '../types';
import {
  SURFACE_RESOLUTION_OPTIONS,
  resolveRecommendedBlockCount
} from '../utils/drivePresets';
import { t } from '../utils/i18n';
import { createEmptyResponseBuckets, SurfaceCoverageEstimate } from '../utils/nativeDriveEngine';
import { ContiguousDegradationZone, PredictiveFailureReport } from '../utils/predictiveFailureAnalysis';
import { DriveLifespanPrediction } from '../utils/predictiveAnalyticsBridge';
import { DriveVerdictActionId } from '../utils/driveVerdict';
import { DriveActionVerdictCard } from './DriveActionVerdictCard';
import { GuidedGoalCards, GuidedGoalId } from './GuidedGoalCards';
import { TelemetryPanel } from './TelemetryPanel';
import { SectorGrid } from './SectorGrid';
import { ResponseBucketsBar, BucketKey } from './ResponseBucketsBar';
import { LbaGraphView } from './LbaGraphView';
import { LatencyHistogramDashboard } from './LatencyHistogramDashboard';
import { TaskManagerPanel } from './TaskManagerPanel';
import { ThermalMonitorWidget } from './ThermalMonitorWidget';
import { ScanMethodSelector } from './ScanMethodSelector';
import {
  Activity,
  ArrowRight,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Cpu,
  Crosshair,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Wrench
} from 'lucide-react';

export type SurfaceScanSubTab = 'map' | 'graph' | 'analytics' | 'hardware' | 'config';

export interface SurfaceScanWorkspaceProps {
  locale: AppLocale;
  activeDrive: DiskDrive;
  drives: DiskDrive[];
  telemetry: ScanTelemetry;
  calculatedHealth: number | null;
  temperatureC: number | null;
  lifespanSummary: DriveLifespanPrediction | null;
  onVerdictAction: (actionId: DriveVerdictActionId) => void;
  scanMode: 'quick' | 'full';
  onChangeScanMode: (mode: 'quick' | 'full') => void;
  scanSpeedMultiplier: number;
  onChangeSpeedMultiplier: (speed: number) => void;
  onStartScan: () => void;
  onPauseScan: () => void;
  onResumeScan: () => void;
  onStopScan: () => void;
  onResetScan: () => void;
  onOpenReport: () => void;
  onExportResults: () => void;
  activeUsbPolicy?: UsbSurfaceScanPolicy;
  activeTask: DiagnosticTask | null;
  resumableCheckpoint: SurfaceScanCheckpoint | null;
  onResumeFromCheckpoint: () => void;
  onDiscardCheckpoint: () => void;
  surfaceScanSubTab: SurfaceScanSubTab;
  onChangeSurfaceScanSubTab: (tab: SurfaceScanSubTab) => void;
  blocks: SectorBlock[];
  activeBlockIndex: number;
  selectedBlock: SectorBlock | null;
  onSelectBlock: (block: SectorBlock | null) => void;
  focusLbaSignal?: { lba: number; seq: number } | null;
  queuedRepairBlockIds: number[];
  onToggleQueueBlock: (blockId: number) => void;
  onBulkSelectRepairBlocks: (blockIds: number[], mode: 'add' | 'replace' | 'remove') => void;
  onClearRepairQueue: () => void;
  onReprobeBlock: (block: SectorBlock) => void;
  isReprobingBlockId: number | null;
  effectiveLatencyThresholds: { goodMs: number; slowMs: number; criticalMs: number };
  badCount: number;
  slowCount: number;
  criticalCount: number;
  goodCount: number;
  normalCount: number;
  tasks: DiagnosticTask[];
  onSelectTask: (taskId: string) => void;
  onPauseTask: (taskId: string) => void;
  onResumeTask: (taskId: string) => void;
  onStopTask: (taskId: string) => void;
  onRemoveTask: (taskId: string) => void;
  onClearFinishedTasks: () => void;
  selectedTestType: SurfaceTestType;
  onChangeSelectedTestType: (mode: SurfaceTestType) => void;
  selectedMethodId: SpecializedScanMethodId;
  onChangeSelectedMethodId: (id: SpecializedScanMethodId) => void;
  isUsbPolicyManual: boolean;
  lbaRangeMode: 'percent' | 'lba';
  onChangeLbaRangeMode: (mode: 'percent' | 'lba') => void;
  rangeStartPct: number;
  onChangeRangeStartPct: (val: number) => void;
  rangeEndPct: number;
  onChangeRangeEndPct: (val: number) => void;
  customLbaStart: number;
  onChangeCustomLbaStart: (val: number) => void;
  customLbaEnd: number;
  onChangeCustomLbaEnd: (val: number) => void;
  detectedPartitions: PartitionEntryRecord[];
  isProbingPartitions: boolean;
  onDetectPartitionBounds: () => void;
  activeBucketFilter: BucketKey | null;
  onSelectBucket: (bucket: BucketKey | null) => void;
  onClearBucketFilter: () => void;
  surfacePrecisionOptions: SurfacePrecisionOptions;
  onChangeSurfacePrecisionOptions: React.Dispatch<React.SetStateAction<SurfacePrecisionOptions>>;
  onApplyPrecisionPreset: (level: SurfaceScanPrecisionLevel) => void;
  coverageEstimate: SurfaceCoverageEstimate | null;
  scanBlockCount: number;
  onChangeScanBlockCount: (cnt: number) => void;
  thermalHistoryByDrive: Record<string, ThermalHistoryPoint[]>;
  isTauriRuntime: boolean;
  isThermalPolling: boolean;
  onToggleThermalPolling: () => void;
  onPollTemperatures: () => void;
  onRepairSectors: (driveId: string, blockIds: number[], repairedLatencies: Record<number, number>) => void;
  onDegradationWarning: (zone: ContiguousDegradationZone, report: PredictiveFailureReport) => void;
  onStartQuickTaskFromConfig: () => void;
  onOpenRecoveryTool: (
    tool: RecoveryToolTab,
    opts?: { targetLba?: number; range?: { startLba: number; endLba: number } | null }
  ) => void;
  onOpenHardwareTool: (tool: HardwareToolTab, opts?: { targetLba?: number }) => void;
  onOpenUsbMatrix: () => void;
  onOpenGuide: () => void;
  onSwitchMainTab: (tab: MainAppTab) => void;
  onSelectGuidedGoal: (goal: GuidedGoalId) => void;
}

export const SurfaceScanWorkspace: React.FC<SurfaceScanWorkspaceProps> = React.memo(({
  locale,
  activeDrive,
  drives,
  telemetry,
  calculatedHealth,
  temperatureC,
  lifespanSummary,
  onVerdictAction,
  scanMode,
  onChangeScanMode,
  scanSpeedMultiplier,
  onChangeSpeedMultiplier,
  onStartScan,
  onPauseScan,
  onResumeScan,
  onStopScan,
  onResetScan,
  onOpenReport,
  onExportResults,
  activeUsbPolicy,
  activeTask,
  resumableCheckpoint,
  onResumeFromCheckpoint,
  onDiscardCheckpoint,
  surfaceScanSubTab,
  onChangeSurfaceScanSubTab,
  blocks,
  activeBlockIndex,
  selectedBlock,
  onSelectBlock,
  focusLbaSignal = null,
  queuedRepairBlockIds,
  onToggleQueueBlock,
  onBulkSelectRepairBlocks,
  onClearRepairQueue,
  onReprobeBlock,
  isReprobingBlockId,
  effectiveLatencyThresholds,
  badCount,
  slowCount,
  criticalCount,
  goodCount,
  normalCount,
  tasks,
  onSelectTask,
  onPauseTask,
  onResumeTask,
  onStopTask,
  onRemoveTask,
  onClearFinishedTasks,
  selectedTestType,
  onChangeSelectedTestType,
  selectedMethodId,
  onChangeSelectedMethodId,
  isUsbPolicyManual,
  lbaRangeMode,
  onChangeLbaRangeMode,
  rangeStartPct,
  onChangeRangeStartPct,
  rangeEndPct,
  onChangeRangeEndPct,
  customLbaStart,
  onChangeCustomLbaStart,
  customLbaEnd,
  onChangeCustomLbaEnd,
  detectedPartitions,
  isProbingPartitions,
  onDetectPartitionBounds,
  activeBucketFilter,
  onSelectBucket,
  onClearBucketFilter,
  surfacePrecisionOptions,
  onChangeSurfacePrecisionOptions,
  onApplyPrecisionPreset,
  coverageEstimate,
  scanBlockCount,
  onChangeScanBlockCount,
  thermalHistoryByDrive,
  isTauriRuntime,
  isThermalPolling,
  onToggleThermalPolling,
  onPollTemperatures,
  onRepairSectors,
  onDegradationWarning,
  onStartQuickTaskFromConfig,
  onOpenRecoveryTool,
  onOpenHardwareTool,
  onOpenUsbMatrix,
  onOpenGuide,
  onSwitchMainTab,
  onSelectGuidedGoal
}) => {
  const en = locale === 'en';
  const scanStatus = telemetry.status;
  const [advancedDrawerOpen, setAdvancedDrawerOpen] = React.useState<boolean>(false);
  const showAdvancedTabs = advancedDrawerOpen || surfaceScanSubTab !== 'map';

  const precisionLabel =
    surfacePrecisionOptions.precisionLevel === 'full_surface'
      ? en ? 'Full 100% (50k)' : '전체 100% (50k)'
      : surfacePrecisionOptions.precisionLevel === 'exhaustive_drill'
      ? en ? 'Deep Drill + CRC (20k)' : '초정밀 5점+CRC (20k)'
      : surfacePrecisionOptions.precisionLevel === 'multi_point'
      ? en ? 'Balanced 3-Pt (5k)' : '꼼꼼 3점 (5k)'
      : en ? 'Fast Check 1-Pt (1k)' : '빠른 검사 1점 (1k)';

  return (
    <div className="w-full space-y-2.5">
      {/* Everyday Plain-Language Verdict & Guided Next Step */}
      <DriveActionVerdictCard
        drive={activeDrive}
        telemetry={telemetry}
        calculatedHealth={calculatedHealth}
        temperatureC={temperatureC}
        lifespanSummary={lifespanSummary}
        locale={locale}
        onAction={onVerdictAction}
      />

      {/* Upfront Guided Goal Cards for Everyday Users (hidden while scan is actively running) */}
      <GuidedGoalCards
        locale={locale}
        isScanning={scanStatus === 'scanning'}
        onSelectGoal={onSelectGuidedGoal}
      />

      {/* Streamlined Top Telemetry & Playback Controls Strip */}
      <TelemetryPanel
        drive={activeDrive}
        telemetry={telemetry}
        scanMode={scanMode}
        onChangeScanMode={onChangeScanMode}
        scanSpeedMultiplier={scanSpeedMultiplier}
        onChangeSpeedMultiplier={onChangeSpeedMultiplier}
        onStart={onStartScan}
        onPause={onPauseScan}
        onResume={onResumeScan}
        onStop={onStopScan}
        onReset={onResetScan}
        onOpenReport={onOpenReport}
        onExportResults={onExportResults}
        activeUsbPolicy={activeUsbPolicy}
        sectionMode="controls_only"
        locale={locale}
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
              onClick={onResumeFromCheckpoint}
              className="px-3 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer whitespace-nowrap"
            >
              {t(locale, 'checkpoint.resume')}
            </button>
            <button
              type="button"
              onClick={onDiscardCheckpoint}
              className="px-3 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold cursor-pointer whitespace-nowrap"
            >
              {t(locale, 'checkpoint.discard')}
            </button>
          </div>
        </div>
      )}

      {/* Sub-Tab Navigation Bar (Sector Map + Tucked-Away Advanced Technician Tools) */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg p-1.5">
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={en ? 'Surface scan views' : '디스크 표면검사 세부 탭'}>
          <button
            type="button"
            role="tab"
            aria-selected={surfaceScanSubTab === 'map'}
            onClick={() => onChangeSurfaceScanSubTab('map')}
            className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              surfaceScanSubTab === 'map'
                ? 'bg-blue-600 text-white'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5 shrink-0" />
            <span>{en ? 'Sector Map' : 'LBA 섹터 지도'}</span>
            <span
              className={`text-[10px] font-mono tabular-nums ${
                surfaceScanSubTab === 'map' ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
              }`}
            >
              ({blocks.length >= 1000 ? `${Math.round(blocks.length / 1000)}k` : blocks.length})
            </span>
          </button>

          {showAdvancedTabs &&
            (
              [
                {
                  id: 'graph',
                  label: en ? 'Speed Graph' : '속도 그래프 · 지연 구간',
                  icon: <Activity className="w-3.5 h-3.5 shrink-0" />,
                  meta: badCount > 0 ? `${badCount} BAD` : undefined
                },
                {
                  id: 'analytics',
                  label: en ? 'Response Analytics' : '응답 통계 · 열화 예측',
                  icon: <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                },
                {
                  id: 'hardware',
                  label: en ? 'Hardware & Queue' : '하드웨어 상태 · 작업 큐',
                  icon: <Cpu className="w-3.5 h-3.5 shrink-0" />,
                  meta: tasks.length > 0 ? `${tasks.length}` : undefined
                },
                {
                  id: 'config',
                  label: en ? 'Scan Settings' : '검사 설정 · 방식',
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
                  onClick={() => onChangeSurfaceScanSubTab(tab.id)}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-blue-600 text-white'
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

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (showAdvancedTabs && surfaceScanSubTab !== 'map') {
                onChangeSurfaceScanSubTab('map');
                setAdvancedDrawerOpen(false);
              } else {
                setAdvancedDrawerOpen(prev => !prev);
              }
            }}
            aria-expanded={showAdvancedTabs}
            className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <Wrench className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
            <span>
              {showAdvancedTabs
                ? en ? 'Hide Advanced Tools' : '고급 도구 접기'
                : en ? 'Advanced Technician Tools' : '기술자 고급 도구'}
            </span>
            {showAdvancedTabs ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          <div className="hidden xl:flex items-center gap-2 pr-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
            <span className="font-semibold text-slate-700 dark:text-slate-200 truncate max-w-[180px]">
              {activeDrive.model}
            </span>
            <span aria-hidden="true">·</span>
            <span>{activeDrive.capacityGb !== null ? `${activeDrive.capacityGb}GB` : 'N/A'}</span>
          </div>
        </div>
      </div>

      {/* Sub-Tab 1: LBA Sector Map (Decluttered compact status strip + grid) */}
      {surfaceScanSubTab === 'map' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md text-[11px]">
            <div className="flex items-center gap-2 flex-wrap text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-800 dark:text-slate-100">{precisionLabel}</span>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {lbaRangeMode === 'lba'
                  ? `LBA #${customLbaStart.toLocaleString()}~#${customLbaEnd.toLocaleString()}`
                  : `${Math.max(0, Math.min(95, rangeStartPct))}~${Math.max(Math.max(0, Math.min(95, rangeStartPct)) + 1, Math.min(100, rangeEndPct))}%`}
              </span>
              {activeBucketFilter && (
                <>
                  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={onClearBucketFilter}
                    className="text-blue-600 dark:text-blue-400 font-bold hover:underline cursor-pointer"
                    title={en ? 'Clear latency filter' : '지연 구간 필터 해제'}
                  >
                    {en ? 'Filter' : '필터'}: {activeBucketFilter} ✕
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={() => onChangeSurfaceScanSubTab('config')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer whitespace-nowrap shrink-0"
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>{en ? 'Change Depth / Range' : '검사 깊이·범위 변경'}</span>
              </button>
              <button
                type="button"
                onClick={() => onSwitchMainTab('logs')}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>{en ? 'Error Logs' : '오류 기록'}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>

          <SectorGrid
            blocks={blocks}
            activeBlockIndex={activeBlockIndex}
            selectedBlock={selectedBlock}
            onSelectBlock={onSelectBlock}
            queuedRepairBlockIds={queuedRepairBlockIds}
            onToggleQueueBlock={onToggleQueueBlock}
            onBulkSelectRepairBlocks={onBulkSelectRepairBlocks}
            onClearRepairQueue={onClearRepairQueue}
            onOpenRemapWithQueue={() => onOpenHardwareTool('remap')}
            onTriggerBitCarving={lba => onOpenRecoveryTool('carving', { targetLba: lba })}
            onOpenHexInspector={lba => onOpenRecoveryTool('hex', { targetLba: lba })}
            onTraceLbaFile={lba => onOpenRecoveryTool('tracer', { targetLba: lba })}
            onCloneLbaRange={range => onOpenRecoveryTool('cloner', { range })}
            onOpenRemapForBlock={(blockId, lba) => {
              if (!queuedRepairBlockIds.includes(blockId)) {
                onToggleQueueBlock(blockId);
              }
              onOpenHardwareTool('remap', { targetLba: lba });
            }}
            onReprobeBlock={onReprobeBlock}
            isReprobingBlockId={isReprobingBlockId}
            effectiveSlowMs={effectiveLatencyThresholds.slowMs}
            effectiveCriticalMs={effectiveLatencyThresholds.criticalMs}
            locale={locale}
            focusLbaSignal={focusLbaSignal}
          />
        </div>
      )}

      {/* Sub-Tab 2: Real-Time Speed Graph & HDDScan 7-Bucket Latency Counters */}
      {surfaceScanSubTab === 'graph' && (
        <div className="space-y-2.5">
          <ResponseBucketsBar
            buckets={activeTask ? activeTask.buckets : createEmptyResponseBuckets()}
            activeBucket={activeBucketFilter}
            onSelectBucket={onSelectBucket}
          />

          <LbaGraphView
            trace={activeTask ? activeTask.lbaTrace : []}
            blocks={blocks}
            testType={activeTask ? activeTask.testType : selectedTestType}
            totalSectors={activeDrive.totalSectors || 0}
            slowThresholdMs={effectiveLatencyThresholds.slowMs}
            criticalThresholdMs={effectiveLatencyThresholds.criticalMs}
            onSelectBlock={b => {
              onSelectBlock(b);
              onChangeSurfaceScanSubTab('map');
            }}
          />

          <div className="p-2.5 rounded-md bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <div className="flex items-center gap-2 flex-wrap font-mono tabular-nums">
              <span className="font-sans font-semibold text-slate-700 dark:text-slate-300">{en ? 'Summary:' : '요약:'}</span>
              <span className={`font-bold ${badCount > 0 ? 'text-red-500' : 'text-emerald-500'}`}>
                {en ? 'Bad' : '불량'} {badCount}
              </span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span className="text-amber-500 font-bold">{en ? 'Slow' : '느림'} {slowCount + criticalCount}</span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span className="text-emerald-500 font-bold">{en ? 'Healthy' : '정상'} {goodCount + normalCount}</span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span className="text-slate-500 dark:text-slate-400">
                {en ? 'Sub-probes' : '세부 점검'} {(telemetry.subProbesExecuted ?? 0).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onChangeSurfaceScanSubTab('map')}
                className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer transition-colors"
              >
                <span>{en ? 'View on Sector Map' : 'LBA 지도에서 보기'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onSwitchMainTab('logs')}
                className="inline-flex items-center gap-1 font-bold text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 cursor-pointer transition-colors"
              >
                <span>{en ? 'View Error Logs' : '오류 기록 보기'}</span>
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
            onSelectBlock(b);
            onChangeSurfaceScanSubTab('map');
          }}
          onStartScan={() => {
            onChangeSurfaceScanSubTab('map');
            onStartScan();
          }}
          onOpenRemapModal={() => onOpenHardwareTool('remap')}
          onDegradationWarning={onDegradationWarning}
        />
      )}

      {/* Sub-Tab 4: Hardware Vitals, Multi-Task Queue & Thermal Monitor */}
      {surfaceScanSubTab === 'hardware' && (
        <div className="space-y-3">
          <TelemetryPanel
            drive={activeDrive}
            telemetry={telemetry}
            scanMode={scanMode}
            onChangeScanMode={onChangeScanMode}
            scanSpeedMultiplier={scanSpeedMultiplier}
            onChangeSpeedMultiplier={onChangeSpeedMultiplier}
            onStart={onStartScan}
            onPause={onPauseScan}
            onResume={onResumeScan}
            onStop={onStopScan}
            onReset={onResetScan}
            onOpenReport={onOpenReport}
            onExportResults={onExportResults}
            activeUsbPolicy={activeUsbPolicy}
            sectionMode="hardware_only"
            locale={locale}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            <div className="lg:col-span-6">
              <TaskManagerPanel
                tasks={tasks}
                activeTaskId={activeTask?.id || null}
                onSelectTask={onSelectTask}
                onPauseTask={onPauseTask}
                onResumeTask={onResumeTask}
                onStopTask={onStopTask}
                onRemoveTask={onRemoveTask}
                onClearFinished={onClearFinishedTasks}
              />
            </div>
            <div className="lg:col-span-6">
              <ThermalMonitorWidget
                drives={drives}
                activeDriveId={activeDrive.id}
                historyByDrive={thermalHistoryByDrive}
                isTauriRuntime={isTauriRuntime}
                isPollingEnabled={isThermalPolling}
                onTogglePolling={onToggleThermalPolling}
                onPollNow={onPollTemperatures}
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
            onSelectMethod={onChangeSelectedMethodId}
            isScanning={scanStatus === 'scanning'}
            blocks={blocks}
            onRepairSectors={onRepairSectors}
            onOpenRemapModal={() => onOpenHardwareTool('remap')}
            activeUsbPolicy={activeUsbPolicy}
            isUsbPolicyManual={isUsbPolicyManual}
            onOpenUsbMatrix={onOpenUsbMatrix}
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
                  onClick={onOpenGuide}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  {en ? 'Glossary & Help' : '쉬운 용어 · 도움말'}
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSurfaceScanSubTab('map')}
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
                    {en
                      ? `Thresholds: Slow ${effectiveLatencyThresholds.slowMs}ms · Critical ${effectiveLatencyThresholds.criticalMs}ms`
                      : `적용 기준: 느림 ${effectiveLatencyThresholds.slowMs}ms · 심각 ${effectiveLatencyThresholds.criticalMs}ms`}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(
                    [
                      {
                        id: 'standard',
                        title: en ? 'Fast Sample (1-Pt · 1k cells)' : '빠른 표본 검사 (1지점 · 1,000셀)',
                        sub: en ? 'Quickly reads start of each area (64KB)' : '구역 앞쪽(64KB)만 빠르게 읽어 전체 상태를 신속 파악'
                      },
                      {
                        id: 'multi_point',
                        title: en ? 'Balanced Sample (3-Pt · 5k cells)' : '꼼꼼 표본 검사 (3지점 · 5,000셀)',
                        sub: en ? 'Probes start, middle & end with auto recheck' : '앞·중간·끝 3곳을 확인하고 느리면 자동 재검사'
                      },
                      {
                        id: 'exhaustive_drill',
                        title: en ? 'Deep Drill + CRC (5-Pt · 20k)' : '초정밀 + 변조 확인 (5지점 · 20,000셀)',
                        sub: en ? '5 probes + 3 retries + double-read CRC check' : '5곳 점검 + 3회 재확인 + 두 번 읽어 데이터 변조(CRC) 점검'
                      },
                      {
                        id: 'full_surface',
                        title: en ? 'Full 100% Surface (50k cells)' : '전체 100% 빠짐없이 (50,000셀)',
                        sub: en ? 'Reads every sector sequentially without gaps' : '건너뛰는 구역 없이 처음~끝 전수 검사 (1TB HDD 1~2시간)'
                      }
                    ] as const
                  ).map(preset => {
                    const selected = surfacePrecisionOptions.precisionLevel === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onApplyPrecisionPreset(preset.id)}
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
                        {coverageEstimate.isFullSurface
                          ? en ? 'Full Coverage' : '전체 실제 검사 비율'
                          : en ? 'Sample Coverage' : '표본 검사 비율'}
                        :
                      </span>
                      <span className={coverageEstimate.isFullSurface ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-amber-600 dark:text-amber-400 font-bold'}>
                        {coverageEstimate.coveragePercent >= 1
                          ? `${coverageEstimate.coveragePercent.toFixed(1)}%`
                          : `${coverageEstimate.coveragePercent.toFixed(3)}%`}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span>
                        {en ? 'Read' : '실제 판독'}{' '}
                        {coverageEstimate.estimatedReadBytes / (1024 * 1024 * 1024) >= 1
                          ? `${(coverageEstimate.estimatedReadBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
                          : `${(coverageEstimate.estimatedReadBytes / (1024 * 1024)).toFixed(1)} MB`}{' '}
                        /{' '}
                        {((coverageEstimate.targetSectors * (activeDrive.hardwareSpecs?.logicalSectorSize || 512)) / (1024 * 1024 * 1024)).toFixed(1)} GB
                      </span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">
                      {en ? 'Est. Time:' : '예상 소요:'}{' '}
                      <b className="text-slate-900 dark:text-slate-100">
                        {coverageEstimate.estimatedSeconds >= 3600
                          ? `${Math.floor(coverageEstimate.estimatedSeconds / 3600)}${en ? 'h ' : '시간 '}${Math.floor((coverageEstimate.estimatedSeconds % 3600) / 60)}${en ? 'm' : '분'}`
                          : coverageEstimate.estimatedSeconds >= 60
                          ? `${Math.floor(coverageEstimate.estimatedSeconds / 60)}${en ? 'm ' : '분 '}${coverageEstimate.estimatedSeconds % 60}${en ? 's' : '초'}`
                          : `${coverageEstimate.estimatedSeconds}${en ? 's' : '초'}`}
                      </b>
                    </div>
                  </div>
                )}

                {/* Granular Precision Tuners */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-1">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                      {surfacePrecisionOptions.precisionLevel === 'full_surface'
                        ? en ? 'Probes per block (Full 100% active)' : '구역당 확인 지점 (전체 100% 활성)'
                        : en ? 'Probes per block' : '구역당 확인 지점 수'}
                    </div>
                    <div className="grid grid-cols-3 gap-1 font-mono">
                      {([1, 3, 5] as const).map(n => (
                        <button
                          key={n}
                          type="button"
                          onClick={() =>
                            onChangeSurfacePrecisionOptions(prev => ({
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
                          {n}{en ? 'pt' : '지점'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-1">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                      {en ? 'Auto-Recheck Slow Blocks' : '느린 구역 자동 재확인'}
                    </div>
                    <div className="grid grid-cols-3 gap-1 font-mono">
                      {([0, 2, 3] as const).map(r => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => onChangeSurfacePrecisionOptions(prev => ({ ...prev, anomalyReVerifyRetries: r }))}
                          className={`py-1 rounded text-[11px] font-bold cursor-pointer border ${
                            surfacePrecisionOptions.anomalyReVerifyRetries === r
                              ? 'bg-blue-600 border-blue-600 text-white'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {r === 0 ? (en ? 'Off' : '끄기') : `${r}x`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center justify-between gap-2 cursor-pointer">
                    <div>
                      <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                        {en ? 'Narrow Down Bad Spot' : '불량 위치 자동 좁히기'}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {en ? 'Pinpoint exact fault start LBA' : '고장 시작 지점 정밀 추적'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={surfacePrecisionOptions.enableBinaryDrilldown}
                      onChange={e =>
                        onChangeSurfacePrecisionOptions(prev => ({ ...prev, enableBinaryDrilldown: e.target.checked }))
                      }
                      className="w-4 h-4 accent-blue-600 cursor-pointer"
                    />
                  </label>

                  <label className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex items-center justify-between gap-2 cursor-pointer">
                    <div>
                      <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                        {en ? 'Double-Read CRC Check' : '데이터 변조 이중 확인'}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {en ? 'Catch silent corruption' : '두 번 읽어 숨은 손상(CRC) 점검'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={surfacePrecisionOptions.enableCrcStabilityCheck}
                      onChange={e =>
                        onChangeSurfacePrecisionOptions(prev => ({ ...prev, enableCrcStabilityCheck: e.target.checked }))
                      }
                      className="w-4 h-4 accent-blue-600 cursor-pointer"
                    />
                  </label>
                </div>

                {/* Latency Threshold Custom Overrides */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
                  <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                    <span className="text-slate-500 text-[10px] font-sans font-semibold">{en ? 'Slow (ms)' : '느림 기준(ms)'}</span>
                    <input
                      type="number"
                      min={2}
                      max={5000}
                      placeholder={`Auto (${effectiveLatencyThresholds.slowMs})`}
                      value={surfacePrecisionOptions.slowThresholdOverrideMs ?? ''}
                      onChange={e => {
                        const val = e.target.value.trim();
                        onChangeSurfacePrecisionOptions(prev => ({
                          ...prev,
                          slowThresholdOverrideMs: val === '' ? undefined : Math.max(2, Number(val) || 2)
                        }));
                      }}
                      className="w-20 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums"
                    />
                  </label>
                  <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                    <span className="text-slate-500 text-[10px] font-sans font-semibold">{en ? 'Critical (ms)' : '심각 기준(ms)'}</span>
                    <input
                      type="number"
                      min={10}
                      max={10000}
                      placeholder={`Auto (${effectiveLatencyThresholds.criticalMs})`}
                      value={surfacePrecisionOptions.criticalThresholdOverrideMs ?? ''}
                      onChange={e => {
                        const val = e.target.value.trim();
                        onChangeSurfacePrecisionOptions(prev => ({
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
                      onChangeSurfacePrecisionOptions(prev => ({
                        ...prev,
                        slowThresholdOverrideMs: undefined,
                        criticalThresholdOverrideMs: undefined
                      }))
                    }
                    className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-sans text-[11px] font-semibold cursor-pointer"
                  >
                    {en ? 'Reset Defaults' : '기본 기준 복원'}
                  </button>
                </div>
              </div>

              {/* Right Column: Surface Test Mode, Target Range, Cell Density & Start Action */}
              <div className="lg:col-span-5 space-y-3 lg:border-l lg:border-slate-200 dark:lg:border-slate-800 lg:pl-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                    {en ? 'Surface Test Method' : '검사 동작 방식 선택 (읽기·검증·쓰기)'}
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'verify', label: en ? 'Verify' : '자체 검증 (Verify)', sub: en ? 'Drive internal error check' : '디스크 내부 오류 확인' },
                        { id: 'read', label: en ? 'Read' : '순차 읽기 (Read)', sub: en ? 'Standard sequential read' : '일반 읽기 속도·오류 확인' },
                        { id: 'butterfly', label: en ? 'Butterfly' : '왕복 점검 (Butterfly)', sub: en ? 'Outer/inner seek check' : '바깥↔안쪽 헤드 점검' },
                        { id: 'erase', label: en ? 'Safe Erase' : '안전 쓰기 (Erase)', sub: en ? 'Empty external write test' : '빈 외장 디스크 쓰기 점검' }
                      ] as { id: SurfaceTestType; label: string; sub: string }[]
                    ).map(mode => {
                      const selected = selectedTestType === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => onChangeSelectedTestType(mode.id)}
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
                        onClick={() => onChangeLbaRangeMode('percent')}
                        className={`px-2 py-0.5 font-semibold cursor-pointer ${
                          lbaRangeMode === 'percent'
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {en ? 'Percent (%)' : '비율 (%)'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onChangeLbaRangeMode('lba')}
                        className={`px-2 py-0.5 font-semibold cursor-pointer ${
                          lbaRangeMode === 'lba'
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {en ? 'Exact LBA' : '정확한 위치 (LBA)'}
                      </button>
                    </div>
                  </div>

                  {lbaRangeMode === 'percent' ? (
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                      <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                        <span className="text-slate-500 text-[10px]">{en ? 'Start %' : '시작 %'}</span>
                        <input
                          type="number"
                          min={0}
                          max={95}
                          value={rangeStartPct}
                          onChange={e => {
                            const parsed = Number(e.target.value);
                            const nextStart = Number.isFinite(parsed) ? Math.max(0, Math.min(95, Math.round(parsed))) : 0;
                            onChangeRangeStartPct(nextStart);
                            if (rangeEndPct <= nextStart) onChangeRangeEndPct(Math.min(100, nextStart + 5));
                          }}
                          className="w-16 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                      </label>
                      <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                        <span className="text-slate-500 text-[10px]">{en ? 'End %' : '종료 %'}</span>
                        <input
                          type="number"
                          min={5}
                          max={100}
                          value={rangeEndPct}
                          onChange={e => {
                            const parsed = Number(e.target.value);
                            const nextEnd = Number.isFinite(parsed) ? Math.max(5, Math.min(100, Math.round(parsed))) : 100;
                            onChangeRangeEndPct(nextEnd);
                            if (rangeStartPct >= nextEnd) onChangeRangeStartPct(Math.max(0, nextEnd - 5));
                          }}
                          className="w-16 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                        />
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                        <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                          <span className="text-slate-500 text-[10px]">{en ? 'Start LBA' : '시작 LBA'}</span>
                          <input
                            type="number"
                            min={0}
                            max={Math.max(0, (activeDrive.totalSectors || 1) - 1)}
                            value={customLbaStart}
                            onChange={e => {
                              const maxS = Math.max(0, (activeDrive.totalSectors || 1) - 1);
                              const val = Math.max(0, Math.min(maxS, Math.floor(Number(e.target.value) || 0)));
                              onChangeCustomLbaStart(val);
                              if (customLbaEnd < val) onChangeCustomLbaEnd(val);
                            }}
                            className="w-24 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                          />
                        </label>
                        <label className="flex items-center justify-between p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                          <span className="text-slate-500 text-[10px]">{en ? 'End LBA' : '종료 LBA'}</span>
                          <input
                            type="number"
                            min={customLbaStart}
                            max={Math.max(0, (activeDrive.totalSectors || 1) - 1)}
                            value={customLbaEnd}
                            onChange={e => {
                              const maxS = Math.max(0, (activeDrive.totalSectors || 1) - 1);
                              const val = Math.max(customLbaStart, Math.min(maxS, Math.floor(Number(e.target.value) || 0)));
                              onChangeCustomLbaEnd(val);
                            }}
                            className="w-24 bg-transparent text-right font-bold text-slate-900 dark:text-slate-100 focus:outline-none"
                          />
                        </label>
                      </div>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <button
                          type="button"
                          disabled={isProbingPartitions}
                          onClick={onDetectPartitionBounds}
                          className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[10px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          {isProbingPartitions
                            ? en ? 'Detecting...' : '파티션 조회 중...'
                            : en ? 'Detect Partition Bounds' : '파티션 LBA 경계 자동 탐지'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onChangeCustomLbaStart(0);
                            onChangeCustomLbaEnd(Math.max(0, (activeDrive.totalSectors || 1) - 1));
                          }}
                          className="text-[10px] font-mono text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {en ? 'Full LBA' : '전체 LBA'} (0~{Math.max(0, (activeDrive.totalSectors || 1) - 1).toLocaleString()})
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
                                onChangeCustomLbaStart(Math.max(0, Math.min(maxS, part.startLba)));
                                onChangeCustomLbaEnd(Math.max(0, Math.min(maxS, part.endLba)));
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
                          {en ? '~' : '셀당 ~'}{Math.max(1, (blocks[0].endLba - blocks[0].lba + 1)).toLocaleString()} {en ? 'sec/cell' : '섹터'}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const nextSync = !(surfacePrecisionOptions.autoSyncResolution !== false);
                          onChangeSurfacePrecisionOptions(prev => ({
                            ...prev,
                            autoSyncResolution: nextSync
                          }));
                          if (nextSync) {
                            onChangeScanBlockCount(resolveRecommendedBlockCount(surfacePrecisionOptions.precisionLevel));
                          }
                        }}
                        aria-pressed={surfacePrecisionOptions.autoSyncResolution !== false}
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                          surfacePrecisionOptions.autoSyncResolution !== false
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                        title={en ? 'Automatically match map cell count to precision level' : '검사 깊이를 바꿀 때 LBA 지도 셀 갯수를 자동으로 함께 조정합니다'}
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
                          onChangeSurfacePrecisionOptions(prev => ({
                            ...prev,
                            autoSyncResolution: false
                          }));
                          onChangeScanBlockCount(cnt);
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
                    onClick={onStartQuickTaskFromConfig}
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
  );
});

SurfaceScanWorkspace.displayName = 'SurfaceScanWorkspace';
