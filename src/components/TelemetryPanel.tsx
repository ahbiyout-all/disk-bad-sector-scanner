import React from 'react';
import { DiskDrive, ScanTelemetry, UsbSurfaceScanPolicy } from '../types';
import { calculateHardwareVitals } from '../utils/hardwareTelemetry';
import { DS_GetNvmeDeepTelemetry } from '../utils/nativeDllBridge';
import { isNativeHardwareRuntime } from '../utils/nativeDriveEngine';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import {
  detectUsbPortBottleneck,
  generationIdToLabel,
  resolveDriveUsbTopology
} from '../utils/usbScanMatrix';
import { Play, Pause, Square, RotateCcw, FileText, Zap, Clock, Activity, Gauge, Thermometer, Disc, Cpu, Share2, ShieldCheck } from 'lucide-react';

interface TelemetryPanelProps {
  drive: DiskDrive;
  telemetry: ScanTelemetry;
  scanMode: 'quick' | 'full';
  onChangeScanMode: (mode: 'quick' | 'full') => void;
  scanSpeedMultiplier: number;
  onChangeSpeedMultiplier: (speed: number) => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onReset: () => void;
  onOpenReport: () => void;
  onExportResults?: () => void;
  activeUsbPolicy?: UsbSurfaceScanPolicy;
}

export const TelemetryPanel: React.FC<TelemetryPanelProps> = ({
  drive,
  telemetry,
  scanMode,
  onChangeScanMode,
  scanSpeedMultiplier,
  onChangeSpeedMultiplier,
  onStart,
  onPause,
  onResume,
  onStop,
  onReset,
  onOpenReport,
  onExportResults,
  activeUsbPolicy
}) => {
  const formatTime = (totalSeconds: number) => {
    if (isNaN(totalSeconds) || totalSeconds < 0 || totalSeconds === Infinity) return '--:--';
    const mins = Math.floor(totalSeconds / 60);
    const secs = Math.floor(totalSeconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const isScanning = telemetry.status === 'scanning';
  const isPaused = telemetry.status === 'paused';
  const isCompleted = telemetry.status === 'completed';
  const isIdle = telemetry.status === 'idle' || telemetry.status === 'aborted';

  // Calculate Real-time Hardware Vitals
  const vitals = calculateHardwareVitals(drive, telemetry, scanSpeedMultiplier);

  // NVMe Deep Telemetry (Log Page 02h - null when kernel Log 02h unavailable)
  const nvmeTelemetry = DS_GetNvmeDeepTelemetry(drive);
  const isTauri = isNativeHardwareRuntime() || drive.id.startsWith('drive-tauri-physical-');
  const isBrowserImg = isBrowserMountedDrive(drive);
  const usbTopo = resolveDriveUsbTopology(drive);
  const usbBottleneck = usbTopo ? detectUsbPortBottleneck(drive, usbTopo) : undefined;

  const tempPercent = vitals.temperatureC !== null ? Math.min(100, (vitals.temperatureC / 70) * 100) : 0;
  const powerPercent = vitals.powerWatts !== null ? Math.min(100, (vitals.powerWatts / 12) * 100) : 0;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 sm:p-4 shadow-xs transition-colors">
      {/* Top Controls Row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        {/* Playback Buttons */}
        <div className="flex items-center gap-2 flex-wrap">
          {isIdle && (
            <button
              onClick={onStart}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              검사 시작
            </button>
          )}

          {isScanning && (
            <button
              onClick={onPause}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs font-medium bg-amber-500 hover:bg-amber-600 text-white shadow-xs transition-colors cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5 fill-current" />
              일시 정지
            </button>
          )}

          {isPaused && (
            <button
              onClick={onResume}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              계속
            </button>
          )}

          {(isScanning || isPaused) && (
            <button
              onClick={onStop}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-slate-800 hover:bg-slate-700 text-white transition-colors cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              중지
            </button>
          )}

          {(isCompleted || telemetry.status === 'aborted' || isPaused) && (
            <button
              onClick={onReset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              초기화
            </button>
          )}

          <button
            onClick={onOpenReport}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-xs min-h-[34px]"
            title="진단 보고서 열기"
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>진단 보고서</span>
          </button>

          {onExportResults && (
            <button
              onClick={onExportResults}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors cursor-pointer shadow-xs min-h-[34px]"
              title="CSV 또는 PDF 파일로 저장"
            >
              <Share2 className="w-3.5 h-3.5 shrink-0" />
              <span>내보내기</span>
            </button>
          )}
        </div>

        {/* Scan Mode & Speed Selectors */}
        <div className="flex items-center justify-between sm:justify-start gap-2 flex-wrap">
          <div className="flex items-center bg-slate-100 dark:bg-slate-950 p-0.5 rounded border border-slate-200 dark:border-slate-800 text-xs">
            <button
              disabled={isScanning}
              onClick={() => onChangeScanMode('quick')}
              title="빠른 검사 (Quick Scan): 매 10번째 블록만 샘플링"
              className={`px-2.5 py-1 rounded transition-colors ${
                scanMode === 'quick'
                  ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 font-semibold shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-50'
              }`}
            >
              빠른 검사
            </button>
            <button
              disabled={isScanning}
              onClick={() => onChangeScanMode('full')}
              title="전체 검사 (Full Scan): 모든 블록 100% 검사"
              className={`px-2.5 py-1 rounded transition-colors ${
                scanMode === 'full'
                  ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 font-semibold shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-50'
              }`}
            >
              전체 검사
            </button>
          </div>

          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-950 p-0.5 rounded border border-slate-200 dark:border-slate-800 text-xs font-mono">
            <Zap className="w-3 h-3 text-amber-500 ml-1 mr-0.5" />
            {[1, 2, 5, 10].map((spd) => (
              <button
                key={spd}
                onClick={() => onChangeSpeedMultiplier(spd)}
                className={`px-1.5 py-0.5 rounded text-[11px] transition-colors ${
                  scanSpeedMultiplier === spd
                    ? 'bg-blue-600 text-white font-bold'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
                title={`스캔 배치 크기 ${spd}x 배속`}
              >
                {spd === 10 ? 'MAX' : `${spd}x`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Progress Bar & LBA Counter */}
      <div className="mt-3">
        <div className="flex items-center justify-between mb-1 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-900 dark:text-slate-100 font-mono">
              검사 진행률: {telemetry.scannedPercentage.toFixed(1)}%
            </span>
            <span className="text-slate-400 dark:text-slate-500 font-mono text-[11px]">
              ({telemetry.currentBlockIndex.toLocaleString()} / {telemetry.totalBlocks.toLocaleString()} 블록)
            </span>
          </div>
          <div className="font-mono text-slate-500 dark:text-slate-400 text-xs">
            Current LBA: #{telemetry.currentLba.toLocaleString()}
          </div>
        </div>

        <div className="h-2 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden flex">
          <div
            className={`h-full transition-all duration-100 ${
              telemetry.badCount > 0 ? 'bg-amber-500' : 'bg-blue-600'
            }`}
            style={{ width: `${Math.min(100, telemetry.scannedPercentage)}%` }}
          />
        </div>
      </div>

      {/* High Density Telemetry Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-2.5 mt-3 tabular-nums">
        <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>Scan Speed</span>
            <Gauge className="w-3 h-3 text-blue-400" />
          </div>
          <div className="text-sm sm:text-base font-semibold font-mono text-emerald-600 dark:text-emerald-400">
            {telemetry.scanSpeedMbPerSec.toFixed(1)} <span className="text-[10px] font-normal text-slate-400">MB/s</span>
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>Elapsed / ETA</span>
            <Clock className="w-3 h-3 text-slate-400" />
          </div>
          <div className="text-sm font-semibold font-mono text-slate-900 dark:text-slate-100">
            {formatTime(telemetry.elapsedSeconds)}{' '}
            <span className="text-[11px] font-normal text-slate-400">~{formatTime(telemetry.remainingSeconds)}</span>
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>Healthy (&lt;{Math.max(1, Math.min(20, Math.round((telemetry.effectiveSlowThresholdMs ?? 150) * 0.25)))}ms)</span>
            <span className="w-1.5 h-1.5 rounded-xs bg-emerald-500" />
          </div>
          <div className="text-sm sm:text-base font-semibold font-mono text-emerald-600 dark:text-emerald-400">
            {telemetry.goodCount.toLocaleString()}
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>Normal (&lt;{telemetry.effectiveSlowThresholdMs ?? 150}ms)</span>
            <span className="w-1.5 h-1.5 rounded-xs bg-lime-500" />
          </div>
          <div className="text-sm sm:text-base font-semibold font-mono text-lime-600 dark:text-lime-400">
            {telemetry.normalCount.toLocaleString()}
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
          <div className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>Delayed (&ge;{telemetry.effectiveSlowThresholdMs ?? 150}ms)</span>
            <span className="w-1.5 h-1.5 rounded-xs bg-amber-500" />
          </div>
          <div className="text-sm sm:text-base font-semibold font-mono text-amber-600 dark:text-amber-400">
            {(telemetry.slowCount + telemetry.criticalCount).toLocaleString()}
          </div>
        </div>

        <div className={`p-2.5 rounded-lg border transition-colors ${
          telemetry.badCount > 0
            ? 'bg-red-950/30 border-red-500/30 text-red-400'
            : 'bg-slate-50 dark:bg-slate-950/80 border-slate-200 dark:border-slate-800'
        }`}>
          <div className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>Bad Blocks</span>
            <span className={`w-1.5 h-1.5 rounded-xs ${telemetry.badCount > 0 ? 'bg-red-500' : 'bg-slate-500'}`} />
          </div>
          <div className={`text-sm sm:text-base font-semibold font-mono ${telemetry.badCount > 0 ? 'text-red-400' : 'text-slate-400'}`}>
            {telemetry.badCount.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Precision Probing & Re-Verification Strip */}
      <div className="mt-2 px-3 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-sans font-semibold text-slate-700 dark:text-slate-300">
            정밀도:{' '}
            {telemetry.precisionLevel === 'full_surface'
              ? '전면 100% 순차'
              : telemetry.precisionLevel === 'exhaustive_drill'
              ? '초정밀 5점+CRC'
              : telemetry.precisionLevel === 'standard'
              ? '표준 1점'
              : '정밀 3점 교차'}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>
            물리 커버리지{' '}
            <b className="text-slate-900 dark:text-slate-100">
              {(telemetry.coveragePercent ?? 0) >= 1
                ? `${(telemetry.coveragePercent ?? 0).toFixed(1)}%`
                : `${(telemetry.coveragePercent ?? 0).toFixed(3)}%`}
            </b>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>서브 프로브 <b className="text-slate-900 dark:text-slate-100">{(telemetry.subProbesExecuted ?? 0).toLocaleString()}회</b></span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>최대 지터 <b className="text-slate-900 dark:text-slate-100">{(telemetry.maxJitterMs ?? 0).toFixed(2)}ms</b></span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            확정 이상 <b className={(telemetry.confirmedAnomalyCount ?? 0) > 0 ? 'text-amber-500' : 'text-slate-700 dark:text-slate-300'}>{telemetry.confirmedAnomalyCount ?? 0}</b>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>
            일시 스파이크 완화 <b className="text-emerald-600 dark:text-emerald-400">{telemetry.transientSpikeCount ?? 0}</b>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>
            CRC32 불일치 <b className={(telemetry.crcMismatchCount ?? 0) > 0 ? 'text-red-500' : 'text-slate-700 dark:text-slate-300'}>{telemetry.crcMismatchCount ?? 0}</b>
          </span>
        </div>
      </div>

      {/* Real-time Hardware Status Monitoring Section */}
      <div className="mt-3.5 pt-3 border-t border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-blue-500" />
            <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
              하드웨어 상태
            </h4>
          </div>
          <div className="flex items-center gap-2 text-[10px] text-slate-500 dark:text-slate-400 font-mono">
            <span className="inline-flex items-center gap-1">
              <span className={`w-1.5 h-1.5 rounded-full ${vitals.isSensorAvailable ? 'bg-emerald-500' : 'bg-slate-400'}`}></span>
              {vitals.isSensorAvailable ? '센서 연결됨' : '센서 N/A'}
            </span>
            <span>•</span>
            <span className="truncate max-w-[200px]">{drive.model}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {/* 1. Real-time Temperature */}
          <div className={`p-3 rounded-lg border transition-all ${
            vitals.thermalStatus === 'critical'
              ? 'bg-red-950/20 border-red-500/50 text-red-300'
              : vitals.thermalStatus === 'warm'
              ? 'bg-amber-950/20 border-amber-500/40 text-amber-300'
              : 'bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800/80'
          }`}>
            <div className="flex items-center justify-between mb-1.5 flex-wrap gap-1">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1">
                <Thermometer className={`w-3.5 h-3.5 ${
                  vitals.thermalStatus === 'critical' ? 'text-red-500' :
                  vitals.thermalStatus === 'warm' ? 'text-amber-500' :
                  vitals.thermalStatus === 'normal' ? 'text-blue-500' : 'text-slate-400'
                }`} />
                실시간 작동 온도
              </span>
              <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                vitals.thermalStatus === 'critical'
                  ? 'bg-red-500/20 text-red-400 border border-red-500/40'
                  : vitals.thermalStatus === 'warm'
                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40'
                  : vitals.thermalStatus === 'normal'
                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                  : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-300 dark:border-slate-700'
              }`}>
                {vitals.thermalStatus === 'critical' ? '🔥 고온 경고' :
                 vitals.thermalStatus === 'warm' ? '작동 발열' :
                 vitals.thermalStatus === 'normal' ? '정상 (Cool)' : '센서 N/A'}
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div className="text-xl sm:text-2xl font-black font-mono tracking-tight text-slate-900 dark:text-slate-100">
                {vitals.temperatureC !== null ? (
                  <>
                    {vitals.temperatureC.toFixed(1)} <span className="text-sm font-semibold text-slate-400">°C</span>
                  </>
                ) : (
                  <span className="text-slate-400">N/A</span>
                )}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                변동:{' '}
                <span className={
                  vitals.tempDeltaFromBaseline !== null && vitals.tempDeltaFromBaseline > 0
                    ? 'text-amber-500 font-semibold'
                    : 'text-slate-400'
                }>
                  {vitals.tempDeltaFromBaseline !== null
                    ? `${vitals.tempDeltaFromBaseline > 0 ? '+' : ''}${vitals.tempDeltaFromBaseline.toFixed(1)}°C`
                    : 'N/A'}
                </span>
              </div>
            </div>

            <div className="mt-2 space-y-1">
              <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden flex">
                <div
                  className={`h-full transition-all duration-300 ${
                    vitals.temperatureC === null ? 'bg-slate-400' :
                    vitals.temperatureC > 50 ? 'bg-red-500' : vitals.temperatureC > 42 ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}
                  style={{ width: `${tempPercent}%` }}
                />
              </div>
              <div className="flex justify-between text-[9px] font-mono text-slate-400">
                <span>기준 {drive.temperatureC !== null ? `${drive.temperatureC}°C` : 'N/A'}</span>
                <span>한계 65°C</span>
              </div>
            </div>
          </div>

          {/* 2. Real-time Power Consumption */}
          <div className="p-3 rounded-lg border bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800/80">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1">
                <Zap className="w-3.5 h-3.5 text-amber-500" />
                실시간 전력 소비량
              </span>
              <span className="text-[10px] font-mono font-medium px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 truncate max-w-[155px]">
                {vitals.powerRailText}
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div className="text-xl sm:text-2xl font-black font-mono tracking-tight text-amber-600 dark:text-amber-400">
                {vitals.powerWatts !== null ? (
                  <>
                    {vitals.powerWatts.toFixed(2)} <span className="text-sm font-semibold text-slate-400">W</span>
                  </>
                ) : (
                  <span className="text-slate-400">N/A</span>
                )}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                전류: <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {vitals.powerCurrentMa !== null ? `${vitals.powerCurrentMa} mA` : 'N/A'}
                </span>
              </div>
            </div>

            <div className="mt-2 space-y-1">
              <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden flex">
                <div
                  className="h-full bg-amber-500 transition-all duration-300"
                  style={{ width: `${powerPercent}%` }}
                />
              </div>
              <div className="flex justify-between text-[9px] font-mono text-slate-400">
                <span>전압 {vitals.powerVoltageV !== null ? `${vitals.powerVoltageV}V` : 'N/A'}</span>
                <span>부하 {vitals.controllerLoadPct !== null ? `${vitals.controllerLoadPct}%` : 'N/A'}</span>
              </div>
            </div>
          </div>

          {/* 3. Real-time RPM / Engine Speed */}
          <div className="p-3 rounded-lg border bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800/80">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1">
                {vitals.isMechanicalHdd ? (
                  <Disc className="w-3.5 h-3.5 text-blue-500" />
                ) : (
                  <Cpu className="w-3.5 h-3.5 text-cyan-500" />
                )}
                {vitals.isMechanicalHdd ? '회전 속도 (RPM)' : '스토리지 엔진 유형'}
              </span>
              <span className={`text-[10px] font-mono font-medium px-1.5 py-0.2 rounded ${
                vitals.isMechanicalHdd
                  ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                  : 'bg-cyan-500/20 text-cyan-400 border border-cyan-500/30'
              }`}>
                {vitals.isMechanicalHdd ? 'Spindle Motor' : 'Solid State'}
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div className="text-lg sm:text-xl font-extrabold font-mono tracking-tight text-slate-900 dark:text-slate-100 truncate max-w-[230px]">
                {vitals.rpmDisplay}
              </div>
            </div>

            <div className="mt-2 text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center justify-between pt-1 border-t border-slate-200 dark:border-slate-800">
              <span className="truncate max-w-[190px]">{vitals.rpmSubtext}</span>
              <span className="font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                부하 {vitals.controllerLoadPct !== null ? `${vitals.controllerLoadPct}%` : 'N/A'}
              </span>
            </div>
          </div>
        </div>

        {/* Drive Interface Hardware Telemetry Banner */}
        <div className="mt-2.5 p-2 sm:p-2.5 rounded-lg border bg-slate-50/90 dark:bg-slate-950/80 border-slate-200 dark:border-slate-800/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            {drive.type === 'NVMe' ? (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-cyan-100 dark:bg-cyan-950/80 text-cyan-700 dark:text-cyan-400 border border-cyan-500/30">
                  NVMe Log 02h
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  {nvmeTelemetry ? (
                    <>
                      가용 예비영역: <b className="font-mono text-emerald-600 dark:text-emerald-400">{nvmeTelemetry.availableSpare !== null ? `${nvmeTelemetry.availableSpare}%` : 'N/A'}</b> &nbsp;|&nbsp;
                      수명 마모율: <b className="font-mono text-blue-600 dark:text-blue-400">{nvmeTelemetry.percentageUsed !== null ? `${nvmeTelemetry.percentageUsed}%` : 'N/A'}</b> &nbsp;|&nbsp;
                      누적 쓰기(TBW): <b className="font-mono text-amber-600 dark:text-amber-400">{nvmeTelemetry.dataUnitsWrittenTb !== null ? `${nvmeTelemetry.dataUnitsWrittenTb.toFixed(1)} TB` : 'N/A'}</b>
                    </>
                  ) : (
                    <>NVMe Log Page 02h 커널 데이터 미수신 (Windows 관리자 권한 데스크톱 환경 필요)</>
                  )}
                </span>
              </>
            ) : drive.type === 'HDD' || drive.type === 'EXTERNAL_HDD' ? (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-100 dark:bg-sky-950/80 text-sky-700 dark:text-sky-400 border border-sky-500/30">
                  ATA S.M.A.R.T. Log
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  스핀들 엔진: <b className="font-mono text-emerald-600 dark:text-emerald-400">{drive.hardwareSpecs?.rotationalSpeedRpm ? `${drive.hardwareSpecs.rotationalSpeedRpm.toLocaleString()} RPM` : 'N/A'}</b> &nbsp;|&nbsp;
                  치환 섹터(05h): <b className="font-mono text-blue-600 dark:text-blue-400">{drive.smartAttributes.find(a => a.id === 5)?.raw || 'N/A'}</b> &nbsp;|&nbsp;
                  총 사용시간: <b className="font-mono text-amber-600 dark:text-amber-400">{drive.powerOnHours !== null ? `${drive.powerOnHours.toLocaleString()} 시간` : 'N/A'}</b>
                </span>
              </>
            ) : drive.type === 'SSD' || drive.type === 'EXTERNAL_SSD' ? (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-teal-100 dark:bg-teal-950/80 text-teal-700 dark:text-teal-400 border border-teal-500/30">
                  {isTauri ? 'SATA AHCI / IOCTL' : 'SATA / NAND Flash'}
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  플래시 잔여/마모: <b className="font-mono text-emerald-600 dark:text-emerald-400">
                    {drive.smartAttributes.find(a => a.id === 231 || a.id === 177 || a.id === 173 || a.id === 233)?.raw ||
                      (drive.hardwareSpecs?.percentageUsed !== null && drive.hardwareSpecs?.percentageUsed !== undefined ? `${drive.hardwareSpecs.percentageUsed}%` : 'N/A')}
                  </b> &nbsp;|&nbsp;
                  예비 셀 잔여율: <b className="font-mono text-blue-600 dark:text-blue-400">
                    {drive.smartAttributes.find(a => a.id === 232 || a.id === 170)?.raw ||
                      (drive.hardwareSpecs?.availableSparePercent !== null && drive.hardwareSpecs?.availableSparePercent !== undefined ? `${drive.hardwareSpecs.availableSparePercent}%` : 'N/A')}
                  </b> &nbsp;|&nbsp;
                  전원 인가 횟수: <b className="font-mono text-amber-600 dark:text-amber-400">
                    {drive.smartAttributes.find(a => a.id === 12)?.raw ||
                      (drive.hardwareSpecs?.powerCycles !== null && drive.hardwareSpecs?.powerCycles !== undefined ? `${drive.hardwareSpecs.powerCycles}회` : 'N/A')}
                  </b>
                </span>
              </>
            ) : (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-100 dark:bg-blue-950/80 text-blue-700 dark:text-blue-400 border border-blue-500/30 whitespace-nowrap shrink-0">
                  {usbTopo ? `${generationIdToLabel(usbTopo.generation)} · ${usbTopo.transport}` : 'USB (Win32 PnP 프로브 미수신)'}
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  브릿지: <b className="font-mono text-blue-600 dark:text-blue-400">{usbTopo?.bridgeChipset || drive.bridgeChipset || 'N/A'}</b> &nbsp;|&nbsp;
                  {activeUsbPolicy ? (
                    <>
                      청크: <b className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">{activeUsbPolicy.chunkKb}KB</b> &nbsp;|&nbsp;
                      판정: <b className="font-mono tabular-nums text-amber-600 dark:text-amber-400">{activeUsbPolicy.slowThresholdMs}/{activeUsbPolicy.criticalThresholdMs}ms</b> &nbsp;|&nbsp;
                      쿨다운: <b className="font-mono tabular-nums text-slate-600 dark:text-slate-300">{activeUsbPolicy.cooldownEveryNBlocks > 0 ? `${activeUsbPolicy.cooldownEveryNBlocks}블록/${activeUsbPolicy.cooldownMs}ms` : '없음'}</b>
                    </>
                  ) : (
                    <>
                      프로토콜: <b className="font-mono text-emerald-600 dark:text-emerald-400">{drive.usbProtocol || 'N/A'}</b> &nbsp;|&nbsp;
                      포맷: <b className="font-mono text-amber-600 dark:text-amber-400">{drive.fileSystem || 'N/A'}</b>
                    </>
                  )}
                </span>
              </>
            )}
            {usbTopo && (drive.type === 'EXTERNAL_SSD' || drive.type === 'EXTERNAL_HDD' || drive.type === 'NVMe') && (
              <span className="text-[10px] font-mono tabular-nums text-cyan-600 dark:text-cyan-400">
                [{generationIdToLabel(usbTopo.generation)} / {usbTopo.transport}
                {activeUsbPolicy ? ` · ${activeUsbPolicy.chunkKb}KB / ${activeUsbPolicy.slowThresholdMs}ms` : ''}]
              </span>
            )}
            {usbBottleneck && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                {usbBottleneck}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
            <span className={`w-1.5 h-1.5 rounded-full ${isTauri || isBrowserImg ? 'bg-emerald-500' : 'bg-slate-400'}`}></span>
            <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1 whitespace-nowrap">
              <ShieldCheck className="w-3 h-3 text-emerald-500" />
              {isTauri ? 'Tauri Win32 Direct IOCTL' : isBrowserImg ? 'Browser OPFS / Image Block I/O' : 'Tauri IPC 대기 중'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
