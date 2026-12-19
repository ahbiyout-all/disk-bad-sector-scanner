import React, { useMemo, useState } from 'react';
import { AppLocale, DiskDrive, ScanTelemetry, UsbSurfaceScanPolicy } from '../types';
import { calculateHardwareVitals } from '../utils/hardwareTelemetry';
import { DS_GetNvmeDeepTelemetry } from '../utils/nativeDllBridge';
import { isNativeHardwareRuntime, resolveTypicalSpeedBandLabel } from '../utils/nativeDriveEngine';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import {
  detectUsbPortBottleneck,
  generationIdToLabel,
  resolveDriveUsbTopology
} from '../utils/usbScanMatrix';
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  FileText,
  Zap,
  Clock,
  Activity,
  Gauge,
  Thermometer,
  Disc,
  Cpu,
  Share2,
  ShieldCheck,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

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
  sectionMode?: 'all' | 'controls_only' | 'hardware_only';
  locale?: AppLocale;
}

export const TelemetryPanel: React.FC<TelemetryPanelProps> = React.memo(({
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
  activeUsbPolicy,
  sectionMode = 'all',
  locale = 'ko'
}) => {
  const en = locale === 'en';
  const [showTechMetrics, setShowTechMetrics] = useState<boolean>(false);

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

  // Memoize hardware vitals & interface telemetry so unrelated renders do zero extra calculation
  const showHardware = sectionMode === 'all' || sectionMode === 'hardware_only';
  const vitals = useMemo(
    () => calculateHardwareVitals(drive, telemetry, scanSpeedMultiplier),
    [drive, telemetry, scanSpeedMultiplier]
  );
  const nvmeTelemetry = useMemo(
    () => (showHardware ? DS_GetNvmeDeepTelemetry(drive) : null),
    [showHardware, drive]
  );
  const isTauri = isNativeHardwareRuntime() || drive.id.startsWith('drive-tauri-physical-');
  const isBrowserImg = isBrowserMountedDrive(drive);
  const usbTopo = useMemo(
    () => (showHardware ? resolveDriveUsbTopology(drive) : undefined),
    [showHardware, drive]
  );
  const usbBottleneck = useMemo(
    () => (usbTopo ? detectUsbPortBottleneck(drive, usbTopo) : undefined),
    [drive, usbTopo]
  );
  const speedBandLabel = useMemo(() => resolveTypicalSpeedBandLabel(drive), [drive]);

  const tempPercent = vitals.temperatureC !== null ? Math.min(100, (vitals.temperatureC / 70) * 100) : 0;
  const powerPercent = vitals.powerWatts !== null ? Math.min(100, (vitals.powerWatts / 12) * 100) : 0;

  const showControls = sectionMode === 'all' || sectionMode === 'controls_only';
  const compactControls = sectionMode === 'controls_only';
  const healthyCount = telemetry.goodCount + telemetry.normalCount;
  const slowWarnCount = telemetry.slowCount + telemetry.criticalCount;
  const hasTechAlert = (telemetry.confirmedAnomalyCount ?? 0) > 0 || (telemetry.crcMismatchCount ?? 0) > 0;

  return (
    <div className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xs transition-colors ${
      sectionMode === 'controls_only' ? 'p-2.5 sm:p-3' : 'p-3 sm:p-4'
    }`}>
      {showControls && (
      <>
      {/* Top Controls Row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-200 dark:border-slate-800">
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

          {(!compactControls || isCompleted || telemetry.badCount > 0) && (
            <button
              type="button"
              onClick={onOpenReport}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-xs min-h-[32px]"
              title={en ? 'Open Diagnostic Report' : '진단 보고서 열기'}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>{en ? 'Report' : '진단 보고서'}</span>
            </button>
          )}

          {onExportResults && (!compactControls || isCompleted || telemetry.badCount > 0) && (
            <button
              type="button"
              onClick={onExportResults}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer min-h-[32px]"
              title={en ? 'Save as CSV, JSON, or PDF' : 'CSV, JSON 또는 PDF 파일로 저장'}
            >
              <Share2 className="w-3.5 h-3.5 shrink-0" />
              <span>{en ? 'Export' : '내보내기'}</span>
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
          <div className="font-mono text-slate-500 dark:text-slate-400 text-xs" title="현재 검사 중인 디스크 내부 위치 번호(LBA)">
            현재 검사 위치(LBA): #{telemetry.currentLba.toLocaleString()}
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

      {/* Core Telemetry Cards — 4 Clear Cards in Compact Mode, 6 in Full Mode */}
      <div className={`grid gap-2 mt-2.5 tabular-nums ${
        compactControls
          ? 'grid-cols-2 lg:grid-cols-4'
          : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 sm:gap-2.5'
      }`}>
        <div
          className="bg-slate-50 dark:bg-slate-950/80 p-2 rounded-lg border border-slate-200 dark:border-slate-800"
          title={en ? 'Standard SI decimal read speed (1 MB/s = 1,000,000 bytes/s)' : '표준 SI 십진 단위 읽기 속도 (1 MB/s = 1,000,000 bytes/s)'}
        >
          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>{en ? 'Read Speed' : '읽기 속도'}</span>
            <Gauge className="w-3 h-3 text-blue-400" />
          </div>
          <div className="text-sm sm:text-base font-semibold font-mono text-emerald-600 dark:text-emerald-400">
            {telemetry.scanSpeedMbPerSec.toFixed(1)} <span className="text-[10px] font-normal text-slate-400">MB/s</span>
          </div>
          {!compactControls && (
            <div className="text-[9px] font-mono text-slate-400 truncate mt-0.5">{speedBandLabel}</div>
          )}
        </div>

        <div className="bg-slate-50 dark:bg-slate-950/80 p-2 rounded-lg border border-slate-200 dark:border-slate-800" title={en ? 'Elapsed time and estimated remaining time' : '지금까지 걸린 시간과 완료까지 남은 예상 시간'}>
          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
            <span>{en ? 'Elapsed / Left' : '경과 / 남은 시간'}</span>
            <Clock className="w-3 h-3 text-slate-400" />
          </div>
          <div className="text-sm font-semibold font-mono text-slate-900 dark:text-slate-100">
            {formatTime(telemetry.elapsedSeconds)}{' '}
            <span className="text-[11px] font-normal text-slate-400">
              {telemetry.etaCalculating ? (en ? 'Calc...' : '계산 중') : `~${formatTime(telemetry.remainingSeconds)}`}
            </span>
          </div>
        </div>

        {compactControls ? (
          <>
            <div className="bg-slate-50 dark:bg-slate-950/80 p-2 rounded-lg border border-slate-200 dark:border-slate-800" title={en ? 'Healthy sectors responding within normal speed' : '정상 속도 범위 내에서 양호하게 응답한 구역 수'}>
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
                <span>{en ? 'Healthy Areas' : '정상 구역'}</span>
                <span className="w-1.5 h-1.5 rounded-xs bg-emerald-500" />
              </div>
              <div className="text-sm sm:text-base font-semibold font-mono text-emerald-600 dark:text-emerald-400">
                {healthyCount.toLocaleString()}
              </div>
            </div>

            <div
              className={`p-2 rounded-lg border transition-colors ${
                telemetry.badCount > 0
                  ? 'bg-red-950/25 border-red-500/40'
                  : slowWarnCount > 0
                  ? 'bg-amber-950/15 border-amber-500/35'
                  : 'bg-slate-50 dark:bg-slate-950/80 border-slate-200 dark:border-slate-800'
              }`}
              title={en ? 'Slow-responding areas and unreadable bad sectors' : '응답이 느린 구역과 읽을 수 없는 불량 구역(배드섹터) 수'}
            >
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
                <span>{en ? 'Slow / Bad' : '지연 / 불량(배드)'}</span>
                <button
                  type="button"
                  onClick={() => setShowTechMetrics(prev => !prev)}
                  className={`inline-flex items-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                    hasTechAlert ? 'text-amber-500' : 'text-blue-600 dark:text-blue-400 hover:underline'
                  }`}
                  title={en ? 'Toggle detailed probing metrics' : '세부 기술 지표(지터·CRC 등) 보기/숨기기'}
                >
                  <span>{en ? 'Details' : '상세'}</span>
                  {showTechMetrics ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
              </div>
              <div className="text-sm sm:text-base font-semibold font-mono flex items-baseline gap-1.5">
                <span className={slowWarnCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}>
                  {slowWarnCount.toLocaleString()}
                </span>
                <span className="text-xs text-slate-400">/</span>
                <span className={telemetry.badCount > 0 ? 'text-red-500 font-bold' : 'text-slate-500 dark:text-slate-400'}>
                  {telemetry.badCount.toLocaleString()} {en ? 'bad' : '불량'}
                </span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800" title="지연 없이 매우 빠르게 응답한 건강한 구역 수">
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
                <span>매우 빠름 (&lt;{Math.max(1, Math.min(20, Math.round((telemetry.effectiveSlowThresholdMs ?? 150) * 0.25)))}ms)</span>
                <span className="w-1.5 h-1.5 rounded-xs bg-emerald-500" />
              </div>
              <div className="text-sm sm:text-base font-semibold font-mono text-emerald-600 dark:text-emerald-400">
                {telemetry.goodCount.toLocaleString()}
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800" title="정상 범위 내 응답 속도를 보인 구역 수">
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
                <span>정상 (&lt;{telemetry.effectiveSlowThresholdMs ?? 150}ms)</span>
                <span className="w-1.5 h-1.5 rounded-xs bg-lime-500" />
              </div>
              <div className="text-sm sm:text-base font-semibold font-mono text-lime-600 dark:text-lime-400">
                {telemetry.normalCount.toLocaleString()}
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-950/80 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800" title="읽는 데 평소보다 오래 걸려 노화·오류 징후가 의심되는 구역 수">
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
                <span>느림 · 지연 (&ge;{telemetry.effectiveSlowThresholdMs ?? 150}ms)</span>
                <span className="w-1.5 h-1.5 rounded-xs bg-amber-500" />
              </div>
              <div className="text-sm sm:text-base font-semibold font-mono text-amber-600 dark:text-amber-400">
                {slowWarnCount.toLocaleString()}
              </div>
            </div>

            <div className={`p-2.5 rounded-lg border transition-colors ${
              telemetry.badCount > 0
                ? 'bg-red-950/30 border-red-500/30 text-red-400'
                : 'bg-slate-50 dark:bg-slate-950/80 border-slate-200 dark:border-slate-800'
            }`} title="읽기/검증에 실패한 불량 구역(배드섹터) 수">
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5 flex items-center justify-between">
                <span>불량 (배드)</span>
                <span className={`w-1.5 h-1.5 rounded-xs ${telemetry.badCount > 0 ? 'bg-red-500' : 'bg-slate-500'}`} />
              </div>
              <div className={`text-sm sm:text-base font-semibold font-mono ${telemetry.badCount > 0 ? 'text-red-400' : 'text-slate-400'}`}>
                {telemetry.badCount.toLocaleString()}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Precision Probing & Re-Verification Strip (collapsible in compact dashboard mode) */}
      {(!compactControls || showTechMetrics) && (
        <div className="mt-2 px-3 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-sans font-semibold text-slate-700 dark:text-slate-300">
              {en ? 'Method' : '검사 방식'}:{' '}
              {telemetry.precisionLevel === 'full_surface'
                ? en ? 'Full 100% Surface' : '전체 100% 빠짐없이'
                : telemetry.precisionLevel === 'exhaustive_drill'
                ? en ? 'Drill 5-Pt + CRC' : '초정밀 5점+변조확인'
                : telemetry.precisionLevel === 'standard'
                ? en ? 'Quick 1-Pt' : '빠른 1점 표본'
                : en ? 'Precision 3-Pt' : '꼼꼼 3점 표본'}
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span title="전체 검사 대상 용량 중 실제로 데이터를 읽어 확인한 비율">
              {en ? 'Coverage' : '실제 검사 비율'}{' '}
              <b className="text-slate-900 dark:text-slate-100">
                {(telemetry.coveragePercent ?? 0) >= 1
                  ? `${(telemetry.coveragePercent ?? 0).toFixed(1)}%`
                  : `${(telemetry.coveragePercent ?? 0).toFixed(3)}%`}
              </b>
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span title="구역 내부에서 세부 위치를 나눠 읽은 총 점검 횟수">
              {en ? 'Probes' : '세부 점검'} <b className="text-slate-900 dark:text-slate-100">{(telemetry.subProbesExecuted ?? 0).toLocaleString()}</b>
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span title="같은 구역 내 응답 속도가 들쭉날쭉 흔들린 최대 편차(지터)">
              {en ? 'Max Jitter' : '속도 흔들림'} <b className="text-slate-900 dark:text-slate-100">{(telemetry.maxJitterMs ?? 0).toFixed(2)}ms</b>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span title="재확인 결과 실제로 반복 느리거나 오류가 확인된 구역 수">
              {en ? 'Confirmed' : '확정 결함'} <b className={(telemetry.confirmedAnomalyCount ?? 0) > 0 ? 'text-amber-500' : 'text-slate-700 dark:text-slate-300'}>{telemetry.confirmedAnomalyCount ?? 0}</b>
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span title="일시적 PC 버벅임으로 판별되어 정상 처리된 구역 수">
              {en ? 'Transient Filtered' : '일시 지연 제외'} <b className="text-emerald-600 dark:text-emerald-400">{telemetry.transientSpikeCount ?? 0}</b>
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span title="같은 위치를 두 번 읽었을 때 데이터가 달라진 숨은 손상(CRC32 불일치) 수">
              {en ? 'CRC Mismatch' : '데이터 변조(CRC)'} <b className={(telemetry.crcMismatchCount ?? 0) > 0 ? 'text-red-500' : 'text-slate-700 dark:text-slate-300'}>{telemetry.crcMismatchCount ?? 0}</b>
            </span>
          </div>
        </div>
      )}
      </>
      )}

      {/* Real-time Hardware Status Monitoring Section */}
      {showHardware && (
      <div className={showControls ? 'mt-3.5 pt-3 border-t border-slate-200 dark:border-slate-800' : ''}>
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
                {vitals.isMechanicalHdd ? '회전 디스크 (HDD)' : '반도체 디스크 (SSD)'}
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
                  NVMe 상태 기록
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  {nvmeTelemetry ? (
                    <>
                      남은 예비 공간: <b className="font-mono text-emerald-600 dark:text-emerald-400">{nvmeTelemetry.availableSpare !== null ? `${nvmeTelemetry.availableSpare}%` : 'N/A'}</b> &nbsp;|&nbsp;
                      수명 사용률: <b className="font-mono text-blue-600 dark:text-blue-400">{nvmeTelemetry.percentageUsed !== null ? `${nvmeTelemetry.percentageUsed}%` : 'N/A'}</b> &nbsp;|&nbsp;
                      누적 쓰기량: <b className="font-mono text-amber-600 dark:text-amber-400">{nvmeTelemetry.dataUnitsWrittenTb !== null ? `${nvmeTelemetry.dataUnitsWrittenTb.toFixed(1)} TB` : 'N/A'}</b>
                    </>
                  ) : (
                    <>NVMe 상세 상태 정보 미수신 (Windows 관리자 권한 데스크톱 앱 실행 필요)</>
                  )}
                </span>
              </>
            ) : drive.type === 'HDD' || drive.type === 'EXTERNAL_HDD' ? (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-100 dark:bg-sky-950/80 text-sky-700 dark:text-sky-400 border border-sky-500/30">
                  디스크 자가진단 (SMART)
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  회전 속도: <b className="font-mono text-emerald-600 dark:text-emerald-400">{drive.hardwareSpecs?.rotationalSpeedRpm ? `${drive.hardwareSpecs.rotationalSpeedRpm.toLocaleString()} RPM` : 'N/A'}</b> &nbsp;|&nbsp;
                  예비 공간 교체 수: <b className="font-mono text-blue-600 dark:text-blue-400">{drive.smartAttributes.find(a => a.id === 5)?.raw || 'N/A'}</b> &nbsp;|&nbsp;
                  총 사용시간: <b className="font-mono text-amber-600 dark:text-amber-400">{drive.powerOnHours !== null ? `${drive.powerOnHours.toLocaleString()} 시간` : 'N/A'}</b>
                </span>
              </>
            ) : drive.type === 'SSD' || drive.type === 'EXTERNAL_SSD' ? (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-teal-100 dark:bg-teal-950/80 text-teal-700 dark:text-teal-400 border border-teal-500/30">
                  {isTauri ? 'SATA 직접 연결' : 'SATA SSD'}
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  메모리 수명/마모: <b className="font-mono text-emerald-600 dark:text-emerald-400">
                    {drive.smartAttributes.find(a => a.id === 231 || a.id === 177 || a.id === 173 || a.id === 233)?.raw ||
                      (drive.hardwareSpecs?.percentageUsed !== null && drive.hardwareSpecs?.percentageUsed !== undefined ? `${drive.hardwareSpecs.percentageUsed}%` : 'N/A')}
                  </b> &nbsp;|&nbsp;
                  남은 예비 공간: <b className="font-mono text-blue-600 dark:text-blue-400">
                    {drive.smartAttributes.find(a => a.id === 232 || a.id === 170)?.raw ||
                      (drive.hardwareSpecs?.availableSparePercent !== null && drive.hardwareSpecs?.availableSparePercent !== undefined ? `${drive.hardwareSpecs.availableSparePercent}%` : 'N/A')}
                  </b> &nbsp;|&nbsp;
                  전원 켠 횟수: <b className="font-mono text-amber-600 dark:text-amber-400">
                    {drive.smartAttributes.find(a => a.id === 12)?.raw ||
                      (drive.hardwareSpecs?.powerCycles !== null && drive.hardwareSpecs?.powerCycles !== undefined ? `${drive.hardwareSpecs.powerCycles}회` : 'N/A')}
                  </b>
                </span>
              </>
            ) : (
              <>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-100 dark:bg-blue-950/80 text-blue-700 dark:text-blue-400 border border-blue-500/30 whitespace-nowrap shrink-0">
                  {usbTopo ? `${generationIdToLabel(usbTopo.generation)} · ${usbTopo.transport}` : 'USB 연결 (상세 규격 미수신)'}
                </span>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">
                  변환 칩셋: <b className="font-mono text-blue-600 dark:text-blue-400">{usbTopo?.bridgeChipset || drive.bridgeChipset || 'N/A'}</b> &nbsp;|&nbsp;
                  {activeUsbPolicy ? (
                    <>
                      읽기 단위: <b className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">{activeUsbPolicy.chunkKb}KB</b> &nbsp;|&nbsp;
                      지연 기준: <b className="font-mono tabular-nums text-amber-600 dark:text-amber-400">{activeUsbPolicy.slowThresholdMs}/{activeUsbPolicy.criticalThresholdMs}ms</b> &nbsp;|&nbsp;
                      과열 휴식: <b className="font-mono tabular-nums text-slate-600 dark:text-slate-300">{activeUsbPolicy.cooldownEveryNBlocks > 0 ? `${activeUsbPolicy.cooldownEveryNBlocks}구역마다 ${activeUsbPolicy.cooldownMs}ms` : '없음'}</b>
                    </>
                  ) : (
                    <>
                      연결 방식: <b className="font-mono text-emerald-600 dark:text-emerald-400">{drive.usbProtocol || 'N/A'}</b> &nbsp;|&nbsp;
                      파일 형식: <b className="font-mono text-amber-600 dark:text-amber-400">{drive.fileSystem || 'N/A'}</b>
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
              {isTauri ? 'PC 직접 검사 모드' : isBrowserImg ? '이미지 파일 검사 모드' : 'PC 앱 연결 대기 중'}
            </span>
          </div>
        </div>
      </div>
      )}
    </div>
  );
});

TelemetryPanel.displayName = 'TelemetryPanel';
