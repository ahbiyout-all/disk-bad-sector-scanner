import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Pause,
  Play,
  Save,
  Square,
  Trophy
} from 'lucide-react';
import type { RecoveryUiMode } from '../../types';
import { formatByteSize, type ScanCoverageReport } from '../../utils/realRecoveryEngine';
import type { WizardResultSummary, WizardScenario } from '../../utils/scanResultDocument';
import type { RecoveryGradeSummaryCounts } from '../../utils/wizardStep4Export';

export interface WizardStep4ProgressDetail {
  processedUnits?: number;
  totalUnits?: number;
  foundCount?: number;
  scannedBytes?: number;
  scanSpeedMbSec?: number;
  etaSeconds?: number | null;
  coverageReport?: ScanCoverageReport;
}

export interface WizardStep4InitialProgressProps {
  en: boolean;
  isPaused: boolean;
  activeScenario: WizardScenario;
  progressPct: number;
  progressStatusText: string;
  progressDetail: WizardStep4ProgressDetail;
  scanElapsedSec: number;
  scanEstimatedRemainingSec: number;
  executionLog: string[];
  logContainerRef: React.RefObject<HTMLDivElement | null>;
  formatTimeDisplay: (totalSec: number) => string;
  onTogglePauseScan: () => void;
  onFinishPartial: () => void;
  onCancelWizard: () => void;
}

export const WizardStep4InitialProgress: React.FC<WizardStep4InitialProgressProps> = ({
  en,
  isPaused,
  activeScenario,
  progressPct,
  progressStatusText,
  progressDetail,
  scanElapsedSec,
  scanEstimatedRemainingSec,
  executionLog,
  logContainerRef,
  formatTimeDisplay,
  onTogglePauseScan,
  onFinishPartial,
  onCancelWizard
}) => (
  <div className="p-6 text-center space-y-4">
    <Cpu
      className={`w-10 h-10 mx-auto ${
        isPaused ? 'text-amber-500' : 'animate-spin text-blue-600'
      }`}
    />
    <div className="space-y-1.5">
      <div className="font-bold text-slate-900 dark:text-slate-100 text-sm">
        {isPaused
          ? en
            ? 'Recovery Scan Paused'
            : '복구 스캔 일시정지됨'
          : en
          ? 'Executing Real Binary Recovery Pipeline...'
          : '실제 바이너리 복구 및 포렌식 분석 실행 중...'}
      </div>
      <div className="text-xs font-mono text-blue-600 dark:text-blue-400 font-semibold tabular-nums">
        {progressStatusText} ({progressPct}%)
      </div>
    </div>
    <div className="max-w-md mx-auto h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shadow-inner">
      <div
        className={`h-full transition-all duration-150 ease-out ${
          isPaused ? 'bg-amber-500' : 'bg-blue-600'
        }`}
        style={{ width: `${progressPct}%` }}
      />
    </div>
    <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
      <span>
        {en ? 'Progress:' : '진행률:'} <strong className="text-blue-600 dark:text-blue-400">{progressPct}%</strong>
      </span>
      <span>
        {en ? 'Elapsed:' : '진행 시간:'} <strong className="text-slate-900 dark:text-slate-100">{formatTimeDisplay(scanElapsedSec)}</strong>
      </span>
      <span>
        {en ? 'ETA:' : '예상 남은 시간:'}{' '}
        <strong className="text-amber-600 dark:text-amber-400">
          {scanEstimatedRemainingSec > 0
            ? `${en ? '~' : '약 '}${formatTimeDisplay(scanEstimatedRemainingSec)}`
            : en
            ? 'Estimating'
            : '계산 중'}
        </strong>
      </span>
      <span
        title={
          en
            ? 'Standard SI disk scan throughput (1 MB/s = 1,000,000 B/s)'
            : '표준 SI 디스크 검색 속도 (1 MB/s = 1,000,000 B/s)'
        }
      >
        {en ? 'Disk Speed:' : '디스크 검색 속도:'}{' '}
        <strong className="text-cyan-600 dark:text-cyan-400">
          {progressDetail.scanSpeedMbSec && progressDetail.scanSpeedMbSec > 0
            ? `${progressDetail.scanSpeedMbSec.toFixed(1)} MB/s`
            : en
            ? 'Measuring'
            : '측정 중'}
        </strong>
        {progressDetail.scannedBytes && progressDetail.scannedBytes > 0 ? (
          <span className="text-slate-400 dark:text-slate-500 ml-1">
            ({formatByteSize(progressDetail.scannedBytes)})
          </span>
        ) : null}
      </span>
      {progressDetail.processedUnits !== undefined && (
        <span>
          {en ? 'Processed:' : '처리 단위:'}{' '}
          <strong className="text-slate-900 dark:text-slate-100">
            {progressDetail.processedUnits.toLocaleString()}
            {progressDetail.totalUnits ? ` / ${progressDetail.totalUnits.toLocaleString()}` : ''}
          </strong>
        </span>
      )}
      {progressDetail.foundCount !== undefined && (
        <span>
          {en ? 'Discovered:' : '실시간 식별:'}{' '}
          <strong className="text-emerald-600 dark:text-emerald-400">
            {progressDetail.foundCount.toLocaleString()}
          </strong>
        </span>
      )}
    </div>
    {progressDetail.coverageReport && progressDetail.coverageReport.stages.length > 0 && (
      <div className="max-w-2xl mx-auto px-3 py-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums">
        {progressDetail.coverageReport.stages.map(st => (
          <span
            key={st.stage}
            className={`inline-flex items-center gap-1 ${
              st.truncated
                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {st.truncated && <AlertTriangle className="w-3 h-3 shrink-0" />}
            <span>{en ? st.labelEn : st.labelKo}:</span>
            <strong>{st.coveragePct}%</strong>
            {st.truncated && <span>({en ? 'Capped' : '상한 도달'})</span>}
          </span>
        ))}
      </div>
    )}
    <div
      ref={logContainerRef}
      className="max-w-2xl mx-auto p-3 rounded bg-slate-900 text-emerald-400 font-mono text-[11px] text-left max-h-[38vh] min-h-[160px] overflow-y-auto space-y-0.5"
    >
      {executionLog.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
    </div>
    <div className="flex flex-wrap items-center justify-center gap-2">
      {(activeScenario === 'deleted_files' ||
        activeScenario === 'formatted_drive' ||
        activeScenario === 'lost_partition') && (
        <button
          type="button"
          onClick={onTogglePauseScan}
          className={`px-4 py-1.5 rounded-md text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0 ${
            isPaused ? 'bg-blue-600 hover:bg-blue-500' : 'bg-amber-600 hover:bg-amber-500'
          }`}
        >
          {isPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
          <span>{isPaused ? (en ? 'Resume Scan' : '스캔 재개') : en ? 'Pause Scan' : '일시정지'}</span>
        </button>
      )}
      {isPaused && (progressDetail.foundCount ?? 0) > 0 && (
        <button
          type="button"
          onClick={onFinishPartial}
          className="px-4 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{en ? 'Use Partial Results' : '지금까지 결과 확인'}</span>
        </button>
      )}
      <button
        type="button"
        onClick={onCancelWizard}
        className="px-4 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0"
      >
        <Square className="w-3 h-3 fill-current" />
        <span>{en ? 'Abort Recovery Scan' : '스캔 즉시 중단'}</span>
      </button>
    </div>
  </div>
);

export interface WizardStep4UnifiedBannerProps {
  en: boolean;
  isExecuting: boolean;
  isPaused: boolean;
  isEscalatingScan: boolean;
  isSavingScanDoc: boolean;
  activeScenario: WizardScenario;
  wizardUiMode: RecoveryUiMode;
  executionError: string | null;
  progressPct: number;
  progressStatusText: string;
  progressDetail: WizardStep4ProgressDetail;
  scanElapsedSec: number;
  scanEstimatedRemainingSec: number;
  gradedArtifactsCount: number;
  recoveredFilesCount: number;
  gradeSummaryCounts: RecoveryGradeSummaryCounts;
  resultSummary: WizardResultSummary;
  formatTimeDisplay: (totalSec: number) => string;
  onTogglePauseScan: () => void;
  onFinishPartial: () => void;
  onCancelWizard: () => void;
  onSwitchResultViewMode: (mode: RecoveryUiMode) => void;
  onSaveScanDocument: () => void;
  onOpenCompletionModal: () => void;
}

export const WizardStep4UnifiedBanner: React.FC<WizardStep4UnifiedBannerProps> = ({
  en,
  isExecuting,
  isPaused,
  isEscalatingScan,
  isSavingScanDoc,
  activeScenario,
  wizardUiMode,
  executionError,
  progressPct,
  progressStatusText,
  progressDetail,
  scanElapsedSec,
  scanEstimatedRemainingSec,
  gradedArtifactsCount,
  recoveredFilesCount,
  gradeSummaryCounts,
  resultSummary,
  formatTimeDisplay,
  onTogglePauseScan,
  onFinishPartial,
  onCancelWizard,
  onSwitchResultViewMode,
  onSaveScanDocument,
  onOpenCompletionModal
}) => {
  if (isExecuting) {
    return (
      <div
        className={`p-3 rounded-md border space-y-2 ${
          isPaused
            ? 'border-amber-500/40 bg-amber-500/10'
            : 'border-blue-500/30 bg-blue-500/10'
        }`}
      >
        <div className="flex items-center justify-between gap-3 min-w-0 h-5 text-xs">
          <div
            className={`flex items-center gap-2 font-semibold min-w-0 flex-1 ${
              isPaused ? 'text-amber-700 dark:text-amber-300' : 'text-blue-700 dark:text-blue-300'
            }`}
          >
            <Cpu className={`w-4 h-4 shrink-0 ${isPaused ? '' : 'animate-spin'}`} />
            <span title={progressStatusText} className="font-mono tabular-nums truncate">
              {isPaused ? (en ? '[PAUSED] ' : '[일시정지] ') : ''}
              {progressStatusText}
            </span>
          </div>
          <span
            className={`font-mono font-bold tabular-nums shrink-0 ${
              isPaused ? 'text-amber-700 dark:text-amber-300' : 'text-blue-700 dark:text-blue-300'
            }`}
          >
            {progressPct}%
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden whitespace-nowrap text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
            <span className="shrink-0">
              {en ? 'Elapsed:' : '진행 시간:'}{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {formatTimeDisplay(scanElapsedSec)}
              </strong>
            </span>
            <span className="shrink-0">
              {en ? 'ETA:' : '남은 시간:'}{' '}
              <strong className="text-amber-600 dark:text-amber-400">
                {scanEstimatedRemainingSec > 0
                  ? `${en ? '~' : '약 '}${formatTimeDisplay(scanEstimatedRemainingSec)}`
                  : en
                  ? 'Estimating'
                  : '계산 중'}
              </strong>
            </span>
            <span
              className="shrink-0"
              title={
                progressDetail.scannedBytes && progressDetail.scannedBytes > 0
                  ? en
                    ? `Scanned ${formatByteSize(progressDetail.scannedBytes)} (SI 1 MB/s = 1,000,000 B/s)`
                    : `누적 스캔 ${formatByteSize(progressDetail.scannedBytes)} (표준 SI 1 MB/s = 1,000,000 B/s)`
                  : en
                  ? 'Standard SI disk scan throughput (1 MB/s = 1,000,000 B/s)'
                  : '표준 SI 디스크 검색 속도 (1 MB/s = 1,000,000 B/s)'
              }
            >
              {en ? 'Speed:' : '검색 속도:'}{' '}
              <strong className="text-cyan-600 dark:text-cyan-400">
                {progressDetail.scanSpeedMbSec && progressDetail.scanSpeedMbSec > 0
                  ? `${progressDetail.scanSpeedMbSec.toFixed(1)} MB/s`
                  : en
                  ? 'Measuring'
                  : '측정 중'}
              </strong>
            </span>
            <span className="shrink-0">
              {en ? 'Live Found:' : '실시간 식별:'}{' '}
              <strong className="text-emerald-600 dark:text-emerald-400">
                {gradedArtifactsCount.toLocaleString()}
              </strong>
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onTogglePauseScan}
              className={`px-2.5 py-1 rounded text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                isPaused ? 'bg-blue-600 hover:bg-blue-500' : 'bg-amber-600 hover:bg-amber-500'
              }`}
            >
              {isPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              <span>{isPaused ? (en ? 'Resume' : '재개') : en ? 'Pause' : '일시정지'}</span>
            </button>
            <button
              type="button"
              onClick={onFinishPartial}
              className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="w-3 h-3" />
              <span>{en ? 'Finish Partial' : '지금 결과로 완료'}</span>
            </button>
            <button
              type="button"
              onClick={onCancelWizard}
              className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{en ? 'Abort' : '중단'}</span>
            </button>
          </div>
        </div>
        <div className="h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-150 ease-out ${
              isPaused ? 'bg-amber-500' : 'bg-blue-600'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
        {progressDetail.coverageReport && progressDetail.coverageReport.stages.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {progressDetail.coverageReport.stages.map(st => (
              <span
                key={st.stage}
                className={`inline-flex items-center gap-1 ${
                  st.truncated ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''
                }`}
              >
                {st.truncated && <AlertTriangle className="w-3 h-3 shrink-0" />}
                <span>{en ? st.labelEn : st.labelKo}</span>
                <strong>{st.coveragePct}%</strong>
                {st.truncated && <span>({en ? 'Cap Reached' : '상한 도달'})</span>}
              </span>
            ))}
            {isEscalatingScan && (
              <span className="text-blue-600 dark:text-blue-400 font-semibold">
                · {en ? 'Incremental Continuation Active' : '미탐색 구간 이어서 확장 중'}
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 p-3 rounded-md border text-xs font-semibold ${
        executionError
          ? 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
          : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {executionError ? (
          <AlertTriangle className="w-5 h-5 shrink-0" />
        ) : (
          <CheckCircle2 className="w-5 h-5 shrink-0" />
        )}
        <span className="truncate">
          {executionError
            ? executionError
            : wizardUiMode === 'easy'
            ? resultSummary?.type === 'lost_partition'
              ? en
                ? `Found ${resultSummary.result.partitions.length} drive(s) — click a drive card below to browse your files.`
                : `사라진 드라이브 ${resultSummary.result.partitions.length}개를 찾았습니다 — 아래 카드에서 파일을 열어볼 수 있습니다.`
              : gradeSummaryCounts.existingCount > 0
              ? en
                ? `Found ${gradeSummaryCounts.recoveryTargetCount} deleted file(s) ready to preview & recover.`
                : `복구할 수 있는 삭제 파일 ${gradeSummaryCounts.recoveryTargetCount}개를 찾았습니다. (현재 폴더 파일 ${gradeSummaryCounts.existingCount}개 포함)`
              : en
              ? `Scan complete: found ${recoveredFilesCount} file(s) ready to preview & save.`
              : `스캔 완료: 총 ${recoveredFilesCount}개의 파일을 찾았습니다. 아래에서 미리 보고 저장하세요.`
            : gradeSummaryCounts.existingCount > 0
            ? en
              ? `Analysis complete: ${gradeSummaryCounts.recoveryTargetCount} recovery target(s) · ${gradeSummaryCounts.existingCount} existing folder file(s)`
              : `복구 분석 완료: 복구대상 ${gradeSummaryCounts.recoveryTargetCount}건 · 현재 폴더 존재 ${gradeSummaryCounts.existingCount}건 · 아래 작업대에서 구분 확인`
            : en
            ? `Analysis complete: ${recoveredFilesCount} item(s) ready · Preview & export below`
            : `복구 분석 완료: 총 ${recoveredFilesCount}건 식별됨 · 아래 작업대에서 미리보기 및 추출`}
        </span>
        {!executionError &&
          progressDetail.scanSpeedMbSec !== undefined &&
          progressDetail.scanSpeedMbSec > 0 &&
          (activeScenario === 'deleted_files' ||
            activeScenario === 'formatted_drive' ||
            activeScenario === 'lost_partition') && (
            <span
              className="shrink-0 text-[11px] font-mono tabular-nums text-emerald-700/90 dark:text-emerald-300/90"
              title={
                progressDetail.scannedBytes && progressDetail.scannedBytes > 0
                  ? en
                    ? `Total scanned: ${formatByteSize(progressDetail.scannedBytes)}`
                    : `누적 스캔량: ${formatByteSize(progressDetail.scannedBytes)}`
                  : undefined
              }
            >
              · {en ? 'Speed' : '검색 속도'} {progressDetail.scanSpeedMbSec.toFixed(1)} MB/s
            </span>
          )}
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <div
          role="group"
          aria-label={en ? 'Result view mode' : '결과 표시 방식'}
          className="inline-flex items-center p-0.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0D1322] text-[11px] font-semibold"
        >
          <button
            type="button"
            aria-pressed={wizardUiMode === 'easy'}
            onClick={() => onSwitchResultViewMode('easy')}
            className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap ${
              wizardUiMode === 'easy'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {en ? 'Simple View' : '간편 보기'}
          </button>
          <button
            type="button"
            aria-pressed={wizardUiMode === 'expert'}
            onClick={() => onSwitchResultViewMode('expert')}
            className={`px-2.5 py-1 rounded cursor-pointer transition-colors whitespace-nowrap ${
              wizardUiMode === 'expert'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {en ? 'Expert Details' : '전문가 상세'}
          </button>
        </div>
        <button
          type="button"
          onClick={onSaveScanDocument}
          disabled={isSavingScanDoc}
          className="px-3 h-7 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0"
        >
          <Save className="w-3.5 h-3.5" />
          <span>
            {isSavingScanDoc
              ? en ? 'Saving...' : '저장 중...'
              : en ? 'Save Scan Doc' : '스캔 문서 저장'}
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenCompletionModal}
          className="px-3 h-7 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0"
        >
          <Trophy className="w-3.5 h-3.5" />
          <span>{en ? 'Completion Summary' : '복구 완료 요약 보기'}</span>
        </button>
      </div>
    </div>
  );
};
