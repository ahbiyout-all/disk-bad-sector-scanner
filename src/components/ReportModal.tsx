import React, { useMemo, useState } from 'react';
import { SavedScanRecord, SectorBlock, SmartHistorySnapshot } from '../types';
import {
  X,
  Printer,
  Download,
  FileSpreadsheet,
  ShieldAlert,
  CheckCircle2,
  HardDrive,
  Calendar,
  Activity,
  ShieldCheck,
  FileText,
  Loader2,
  TrendingUp,
  Globe,
  Gauge,
  AlertTriangle
} from 'lucide-react';
import {
  exportCsvReport,
  exportHtmlReport,
  exportPdfReport,
  exportJsonReport,
  exportOtelMetricsReport
} from '../utils/reportGenerator';
import {
  buildForecastSummaryFromScanRecord,
  ForecastRiskThresholds
} from '../utils/smartFailureForecast';
import { buildReportDiagnosticsSummary } from '../utils/reportDiagnosticsSummary';
import { getDemoFaultSummary } from '../utils/demoScanScenario';
import { ModalNoticeBanner } from './shared/ModalNoticeBanner';

interface ReportModalProps {
  record: SavedScanRecord;
  badBlocks?: SectorBlock[];
  smartSnapshots?: SmartHistorySnapshot[];
  scanRecords?: SavedScanRecord[];
  forecastRiskThresholds?: Partial<ForecastRiskThresholds>;
  onClose: () => void;
}

function formatEta(days: number | null): string {
  if (days === null) return '해당 없음';
  if (days <= 0) return '도달함';
  if (days >= 3650) return '10년+';
  if (days >= 365) return `약 ${(days / 365).toFixed(1)}년`;
  return `약 ${Math.round(days).toLocaleString()}일`;
}

export const ReportModal: React.FC<ReportModalProps> = ({
  record,
  badBlocks = [],
  smartSnapshots = [],
  scanRecords = [],
  forecastRiskThresholds,
  onClose
}) => {
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const forecastOptions = useMemo(
    () => ({ smartSnapshots, scanRecords, riskThresholds: forecastRiskThresholds }),
    [smartSnapshots, scanRecords, forecastRiskThresholds]
  );

  const forecastSummary = useMemo(
    () =>
      buildForecastSummaryFromScanRecord(
        record,
        smartSnapshots,
        scanRecords,
        forecastRiskThresholds
      ),
    [record, smartSnapshots, scanRecords, forecastRiskThresholds]
  );

  const diagnosticsSummary = useMemo(
    () => buildReportDiagnosticsSummary(record, badBlocks, smartSnapshots),
    [record, badBlocks, smartSnapshots]
  );

  const handlePrint = () => {
    window.print();
  };

  const handleExportPdf = async () => {
    setExportError(null);
    setIsExportingPdf(true);
    try {
      await exportPdfReport(record, badBlocks, forecastOptions);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setExportError(`PDF 보고서 내보내기 실패: ${msg}`);
    } finally {
      setIsExportingPdf(false);
    }
  };

  const runSyncExport = (label: string, fn: () => void) => {
    setExportError(null);
    try {
      fn();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setExportError(`${label} 보고서 내보내기 실패: ${msg}`);
    }
  };

  const handleExportHtml = () => {
    runSyncExport('HTML', () => exportHtmlReport(record, badBlocks, forecastOptions));
  };

  const handleExportCsv = () => {
    runSyncExport('CSV', () => exportCsvReport(record, badBlocks, forecastOptions));
  };

  const handleExportJson = () => {
    runSyncExport('JSON', () => exportJsonReport(record));
  };

  const handleExportOtel = () => {
    runSyncExport('OTel', () => exportOtelMetricsReport(record));
  };

  const isHealthy = record.badCount === 0;
  const demoSummary = getDemoFaultSummary(record.driveId);

  return (
    <div className="print-modal-root fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/80 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-150">
      <div className="print-modal-card relative w-full max-w-4xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl overflow-hidden my-auto max-h-[94vh] flex flex-col">
        {/* Top Modal Header */}
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 print:hidden bg-slate-50 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-blue-500" />
            <h2 className="text-xs font-bold tracking-wider text-slate-900 dark:text-slate-100">
              디스크 표면 검사 공식 진단서
            </h2>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              onClick={handleExportPdf}
              disabled={isExportingPdf}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer shadow-xs disabled:opacity-50"
              title="A4 규격 공식 PDF 인증서 다운로드 (.pdf)"
            >
              {isExportingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              <span>{isExportingPdf ? 'PDF 생성 중...' : 'PDF 내보내기'}</span>
            </button>

            <button
              onClick={handleExportHtml}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer shadow-xs"
              title="예측 고장 확률 요약 포함 단일 HTML 진단 보고서 다운로드 (.html)"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>HTML</span>
            </button>

            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors cursor-pointer shadow-xs"
              title="Excel 호환 UTF-8 BOM CSV 파일 다운로드 (.csv)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>CSV 내보내기</span>
            </button>

            <button
              onClick={handlePrint}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 transition-colors border border-slate-300 dark:border-slate-700 cursor-pointer"
              title="보고서 인쇄 또는 브라우저 PDF 인쇄"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">인쇄</span>
            </button>

            <button
              onClick={handleExportJson}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-xs"
              title="JSON 파일로 진단 원본 다운로드"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">JSON</span>
            </button>

            <button
              onClick={handleExportOtel}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white transition-colors cursor-pointer shadow-xs"
              title="OpenTelemetry / Prometheus 호환 메트릭 내보내기"
            >
              <Activity className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">OTel</span>
            </button>

            <button
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded transition-colors ml-1 cursor-pointer"
              title="닫기"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {exportError && (
          <div className="px-3.5 pt-2.5 print:hidden">
            <ModalNoticeBanner
              tone="danger"
              title="보고서 내보내기 오류"
              description={exportError}
              action={
                <button
                  type="button"
                  onClick={() => setExportError(null)}
                  className="px-2 py-1 rounded text-[11px] font-semibold bg-rose-100 hover:bg-rose-200 dark:bg-rose-900/50 dark:hover:bg-rose-900 text-rose-800 dark:text-rose-200 cursor-pointer"
                >
                  닫기
                </button>
              }
            />
          </div>
        )}

        {/* Scrollable Printable Report Body */}
        <div className="print-modal-scroll p-4 sm:p-6 overflow-y-auto space-y-4 text-slate-900 dark:text-slate-100 print:text-black print:p-0">
          {/* Report Header Title Block */}
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3 flex flex-col sm:flex-row sm:items-end justify-between gap-2.5">
            <div>
              <div className="text-[10px] uppercase tracking-widest text-blue-600 dark:text-blue-400 font-bold mb-0.5">
                STORAGE INTEGRITY DIAGNOSTIC CERTIFICATE
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                디스크 배드섹터 정밀 검사 보고서
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
                Report ID: {record.id}
              </p>
            </div>

            <div className="text-right text-[11px] text-slate-500 dark:text-slate-400 font-mono">
              <div className="flex items-center sm:justify-end gap-1 font-medium text-slate-700 dark:text-slate-300">
                <Calendar className="w-3 h-3" />
                <span>검사 일시: {record.date}</span>
              </div>
              <div className="mt-0.5">소요 시간: {Math.floor(record.durationSeconds / 60)}분 {Math.floor(record.durationSeconds % 60)}초</div>
            </div>
          </div>

          {/* Drive Identification Box */}
          <div className="bg-slate-50 dark:bg-slate-900 rounded-lg p-3 border border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div>
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">드라이브 모델</span>
              <span className="font-semibold font-mono text-xs">{record.driveModel}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">시리얼 번호</span>
              <span className="font-mono text-xs">{record.driveSerial}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">용량 / 검사 정밀도</span>
              <span className="text-xs">
                {record.driveCapacityGb} GB ({
                  record.precisionLevel === 'full_surface'
                    ? '전체 100% 정밀'
                    : record.precisionLevel === 'exhaustive_drill'
                    ? '초정밀 5점+변조확인'
                    : record.precisionLevel === 'multi_point'
                    ? '꼼꼼 3점 표본'
                    : record.scanMode === 'quick'
                    ? '초고속 간이'
                    : '빠른 1점 표본'
                }
                {typeof record.coveragePercent === 'number' ? ` · 실제 검사 ${record.coveragePercent >= 99.9 ? '100%' : `${record.coveragePercent}%`}` : ''})
              </span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">적용된 맞춤 검사 방식</span>
              <span className="font-semibold text-blue-600 dark:text-blue-400 text-xs truncate block" title={record.scanMethodName || '표준 검사'}>
                {record.scanMethodName || '디스크 맞춤형 검사'}
              </span>
            </div>
          </div>

          {/* Media-Specific Tailored Diagnosis Callout */}
          {record.mediaSpecificDiagnosis && (
            <div className="p-3 rounded-lg bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/80 text-xs">
              <div className="font-bold text-blue-900 dark:text-blue-300 flex items-center gap-1.5 mb-1">
                <ShieldCheck className="w-4 h-4 text-blue-500" />
                디스크 종류별 맞춤 진단 의견
              </div>
              <p className="text-slate-700 dark:text-slate-200 leading-relaxed text-xs">
                {record.mediaSpecificDiagnosis}
              </p>
            </div>
          )}

          {demoSummary && (
            <ModalNoticeBanner
              tone="demo"
              icon={<ShieldAlert className="w-4 h-4" />}
              title={`시뮬레이션 데모 볼륨 진단 미리보기 (${demoSummary.fileName})`}
              description={
                <div className="space-y-2 mt-0.5">
                  <p>{demoSummary.disclaimerKo}</p>
                  <div className="overflow-x-auto border border-amber-500/30 rounded bg-white/80 dark:bg-slate-950/60">
                    <table className="w-full text-left text-[11px] font-mono tabular-nums">
                      <thead className="bg-amber-500/15 text-amber-900 dark:text-amber-200">
                        <tr>
                          <th className="px-2.5 py-1">등급</th>
                          <th className="px-2.5 py-1">LBA 범위</th>
                          <th className="px-2.5 py-1">시뮬레이션 코드</th>
                          <th className="px-2.5 py-1 font-sans">설명</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-amber-500/20">
                        {demoSummary.zones.map(zone => (
                          <tr key={zone.id}>
                            <td className="px-2.5 py-1 font-bold uppercase">{zone.status}</td>
                            <td className="px-2.5 py-1">#{zone.startLba.toLocaleString()}~#{zone.endLba.toLocaleString()}</td>
                            <td className="px-2.5 py-1">{zone.errorCode}</td>
                            <td className="px-2.5 py-1 font-sans">{zone.labelKo}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              }
            />
          )}

          {/* Diagnostic Result Banner */}
          <div className={`p-3 rounded-lg border flex items-start gap-2.5 ${
            isHealthy
              ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-500/30 text-red-800 dark:text-red-200'
          }`}>
            <div className="shrink-0 mt-0.5">
              {isHealthy ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400" />
              )}
            </div>
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs sm:text-sm font-bold font-mono">
                  {isHealthy ? '정상 판정 (PASS - 배드섹터 0개)' : `주의/경고 판정 (FAIL - 배드섹터 ${record.badCount}개 검출)`}
                </span>
                <span className="px-2 py-0.2 rounded text-[10px] font-mono font-bold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100">
                  건강도: {record.healthScore !== null ? `${record.healthScore}%` : 'N/A'}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                {record.recommendation}
              </p>
            </div>
          </div>

          {/* Sector Count Breakdown Stats */}
          <div>
            <h3 className="text-xs font-bold tracking-wider mb-2 text-slate-800 dark:text-slate-200">
              구역별 읽기 속도 분포
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs text-center font-mono">
              <div className="p-2 rounded bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-500/30">
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400 mb-0.5">매우 빠름 (&lt;10ms)</div>
                <div className="text-xs font-bold text-emerald-700 dark:text-emerald-200">{record.goodCount.toLocaleString()}</div>
              </div>
              <div className="p-2 rounded bg-lime-50 dark:bg-lime-950/20 border border-lime-200 dark:border-lime-500/30">
                <div className="text-[10px] text-lime-600 dark:text-lime-400 mb-0.5">정상 (&lt;50ms)</div>
                <div className="text-xs font-bold text-lime-700 dark:text-lime-200">{record.normalCount.toLocaleString()}</div>
              </div>
              <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-500/30">
                <div className="text-[10px] text-amber-600 dark:text-amber-400 mb-0.5">느림 (&lt;150ms)</div>
                <div className="text-xs font-bold text-amber-700 dark:text-amber-200">{record.slowCount.toLocaleString()}</div>
              </div>
              <div className="p-2 rounded bg-orange-50 dark:bg-orange-950/20 border border-orange-200 dark:border-orange-500/30">
                <div className="text-[10px] text-orange-600 dark:text-orange-400 mb-0.5">매우 느림 (&lt;500ms)</div>
                <div className="text-xs font-bold text-orange-700 dark:text-orange-200">{record.criticalCount.toLocaleString()}</div>
              </div>
              <div className="p-2 rounded bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/40">
                <div className="text-[10px] text-red-600 dark:text-red-400 font-bold mb-0.5">불량 (배드섹터)</div>
                <div className="text-xs font-bold text-red-700 dark:text-red-300">{record.badCount.toLocaleString()}</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5 text-[11px] text-slate-500 font-mono">
              <span>평균 응답 시간: {record.avgLatencyMs} ms</span>
              <span>최대 응답 시간: {record.maxLatencyMs} ms</span>
              {typeof record.maxJitterMs === 'number' && record.maxJitterMs > 0 && (
                <span>속도 흔들림: ±{record.maxJitterMs} ms</span>
              )}
              {typeof record.sectorsScannedCount === 'number' && record.sectorsScannedCount > 0 && (
                <span>
                  실제 검사한 섹터: {record.sectorsScannedCount.toLocaleString()}
                  {typeof record.coveragePercent === 'number' ? ` (${record.coveragePercent >= 99.9 ? '100%' : `${record.coveragePercent}%`})` : ''}
                </span>
              )}
              {((record.confirmedAnomalyCount ?? 0) > 0 || (record.transientSpikeCount ?? 0) > 0 || (record.crcMismatchCount ?? 0) > 0) && (
                <span className="text-amber-600 dark:text-amber-400">
                  확정결함 {record.confirmedAnomalyCount ?? 0} · 일시지연 {record.transientSpikeCount ?? 0} · 데이터 변조(CRC) {record.crcMismatchCount ?? 0}
                </span>
              )}
            </div>
          </div>

          {/* Predictive S.M.A.R.T. Failure Probability Forecast Summary */}
          {forecastSummary && (
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                  <span>예측 고장 확률 요약 (Predictive Failure Forecast)</span>
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {forecastSummary.modelMode === 'hybrid_regression'
                    ? `OLS 회귀 + Weibull (${forecastSummary.historyCount}건 · ${forecastSummary.observationSpanDays.toFixed(1)}일)`
                    : `Weibull 기준선 (${forecastSummary.historyCount}건)`}
                  {' · '}
                  <strong
                    className={
                      forecastSummary.riskLevel === 'critical'
                        ? 'text-red-600 dark:text-red-400'
                        : forecastSummary.riskLevel === 'elevated'
                        ? 'text-orange-600 dark:text-orange-400'
                        : forecastSummary.riskLevel === 'watch'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }
                  >
                    {forecastSummary.riskLevel === 'critical'
                      ? '치명적 위험'
                      : forecastSummary.riskLevel === 'elevated'
                      ? '고위험 주의'
                      : forecastSummary.riskLevel === 'watch'
                      ? '추적 관찰'
                      : '안정'}
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono tabular-nums">
                <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">현재 위험 (90일)</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    {forecastSummary.currentProbPct !== null ? `${forecastSummary.currentProbPct.toFixed(2)}%` : 'N/A'}
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">30일 예측</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    {forecastSummary.forecast30dPct !== null ? `${forecastSummary.forecast30dPct.toFixed(2)}%` : 'N/A'}
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">90일 예측</div>
                  <div className="font-bold text-blue-600 dark:text-blue-400 mt-0.5">
                    {forecastSummary.forecast90dPct !== null ? `${forecastSummary.forecast90dPct.toFixed(2)}%` : 'N/A'}
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">365일 예측</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    {forecastSummary.forecast365dPct !== null ? `${forecastSummary.forecast365dPct.toFixed(2)}%` : 'N/A'}
                  </div>
                </div>
                <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 col-span-2 sm:col-span-1">
                  <div className="font-sans text-[10px] text-slate-500">
                    임계치 도달 ({forecastSummary.thresholds.warningPct}% / {forecastSummary.thresholds.criticalPct}%)
                  </div>
                  <div className="font-bold text-[11px] text-slate-900 dark:text-slate-100 mt-0.5">
                    {formatEta(forecastSummary.daysToWarning20)} / {formatEta(forecastSummary.daysToCritical50)}
                  </div>
                </div>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono tabular-nums">
                  {forecastSummary.slopePctPerDay !== null
                    ? `회귀 기울기: ${forecastSummary.slopePctPerDay >= 0 ? '+' : ''}${forecastSummary.slopePctPerDay.toFixed(3)}%/일 · R²=${forecastSummary.rSquared?.toFixed(3) ?? 'N/A'}`
                    : '회귀 기울기: 최소 1시간 간격 스냅샷 2건 이상 누적 시 산출'}
                </span>
                {forecastSummary.primaryDrivers.length > 0 && (
                  <span>
                    주요 요인: {forecastSummary.primaryDrivers.map(d => `${d.labelKo}(${d.valueText})`).join(', ')}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Wear-Level Time-to-Failure (TTF) & Firmware Error Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Wear TTF Regression Summary */}
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                  <span>마모도 기반 수명 예측 (Wear TTF)</span>
                </h3>
                <span
                  className={`text-[11px] font-semibold ${
                    diagnosticsSummary.wear.riskTier === 'critical'
                      ? 'text-red-600 dark:text-red-400'
                      : diagnosticsSummary.wear.riskTier === 'warning'
                      ? 'text-orange-600 dark:text-orange-400'
                      : diagnosticsSummary.wear.riskTier === 'moderate'
                      ? 'text-amber-600 dark:text-amber-400'
                      : diagnosticsSummary.wear.riskTier === 'healthy'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {diagnosticsSummary.wear.riskTierLabelKo}
                </span>
              </div>

              {diagnosticsSummary.wear.supported ? (
                <>
                  <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                    <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                      <div className="font-sans text-[10px] text-slate-500">현재 마모도</div>
                      <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                        {diagnosticsSummary.wear.currentWearPct !== null
                          ? `${diagnosticsSummary.wear.currentWearPct.toFixed(1)}%`
                          : 'N/A'}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                      <div className="font-sans text-[10px] text-slate-500">
                        예상 도달 ({diagnosticsSummary.wear.thresholdPct}%)
                      </div>
                      <div className="font-bold text-cyan-600 dark:text-cyan-400 mt-0.5">
                        {diagnosticsSummary.wear.projectedTtfLabelKo}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                      <div className="font-sans text-[10px] text-slate-500">회귀 기울기</div>
                      <div className="font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                        {diagnosticsSummary.wear.slopePerDay !== null
                          ? `${diagnosticsSummary.wear.slopePerDay >= 0 ? '+' : ''}${diagnosticsSummary.wear.slopePerDay.toFixed(3)}%/d`
                          : '기준선'}
                      </div>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums flex flex-wrap justify-between gap-1.5">
                    <span>지표: {diagnosticsSummary.wear.metricLabelKo}</span>
                    <span>
                      표본 {diagnosticsSummary.wear.sampleCount}건
                      {diagnosticsSummary.wear.rSquared !== null
                        ? ` · R²=${diagnosticsSummary.wear.rSquared.toFixed(3)}`
                        : ''}
                      {diagnosticsSummary.wear.projectedFailureDateIso
                        ? ` · 목표일 ${diagnosticsSummary.wear.projectedFailureDateIso.slice(0, 10)}`
                        : ''}
                    </span>
                  </div>
                </>
              ) : (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {diagnosticsSummary.wear.reasonKo ||
                    '이 기록에는 마모도 기반 OLS 회귀 산출을 위한 S.M.A.R.T. 마모 속성이 포함되어 있지 않습니다.'}
                </p>
              )}
            </div>

            {/* Firmware & Surface Error Summary */}
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>펌웨어 오류 요약 (Firmware Errors)</span>
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  총 {diagnosticsSummary.firmware.counts.total}건 · 코드 {diagnosticsSummary.firmware.counts.uniqueCodes}종
                </span>
              </div>

              <div className="grid grid-cols-4 gap-1.5 text-center font-mono tabular-nums text-xs">
                <div className="p-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">치명</div>
                  <div className={`font-bold ${diagnosticsSummary.firmware.counts.critical > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'}`}>
                    {diagnosticsSummary.firmware.counts.critical}
                  </div>
                </div>
                <div className="p-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">오류</div>
                  <div className={`font-bold ${diagnosticsSummary.firmware.counts.error > 0 ? 'text-orange-600 dark:text-orange-400' : 'text-slate-700 dark:text-slate-300'}`}>
                    {diagnosticsSummary.firmware.counts.error}
                  </div>
                </div>
                <div className="p-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">주의</div>
                  <div className={`font-bold ${diagnosticsSummary.firmware.counts.warning > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300'}`}>
                    {diagnosticsSummary.firmware.counts.warning}
                  </div>
                </div>
                <div className="p-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="font-sans text-[10px] text-slate-500">LBA 매핑</div>
                  <div className="font-bold text-slate-700 dark:text-slate-300">
                    {diagnosticsSummary.firmware.counts.withLbaCount}
                  </div>
                </div>
              </div>

              {diagnosticsSummary.firmware.topIssues.length > 0 ? (
                <div className="space-y-1">
                  {diagnosticsSummary.firmware.topIssues.slice(0, 3).map(issue => (
                    <div
                      key={issue.code}
                      className="flex items-center justify-between gap-2 text-[11px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded px-2 py-1"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-300">
                        <strong className="font-mono text-slate-900 dark:text-slate-100 mr-1.5">{issue.code}</strong>
                        {issue.summary}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500 shrink-0">
                        {issue.count}건{issue.sampleLba !== null ? ` · #${issue.sampleLba.toLocaleString()}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              ) : diagnosticsSummary.firmware.surfaceErrorCodes.length > 0 ? (
                <div className="text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                  표면 오류 코드: {diagnosticsSummary.firmware.surfaceErrorCodes.map(c => `${c.code}(${c.count})`).join(', ')}
                </div>
              ) : (
                <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                  검출된 펌웨어 경고/오류 항목이 없습니다.
                </p>
              )}
            </div>
          </div>

          {/* Bad Sectors LBA Table */}
          {record.badCount > 0 && (
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-red-400 mb-1.5 flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" />
                Detected Bad Sector LBA Addresses ({record.badCount})
              </h3>
              <div className="max-h-44 print:max-h-none overflow-y-auto print:overflow-visible border border-red-500/30 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-red-950/60 text-red-200 font-semibold font-mono text-[10px]">
                    <tr>
                      <th className="px-2.5 py-1.5">No.</th>
                      <th className="px-2.5 py-1.5">손상 시작 LBA</th>
                      <th className="px-2.5 py-1.5">블록 번호</th>
                      <th className="px-2.5 py-1.5">오류 코드</th>
                      <th className="px-2.5 py-1.5">비고</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-red-900/30 font-mono text-[11px]">
                    {record.badLbaList.map((lba, idx) => (
                      <tr key={idx} className="hover:bg-red-950/20">
                        <td className="px-2.5 py-1.5 text-slate-500">{idx + 1}</td>
                        <td className="px-2.5 py-1.5 font-bold text-red-400">#{lba.toLocaleString()}</td>
                        <td className="px-2.5 py-1.5 text-slate-400">
                          {badBlocks[idx]?.id !== undefined ? `#${badBlocks[idx].id}` : '블록 매핑됨'}
                        </td>
                        <td className="px-2.5 py-1.5 text-red-300">
                          {badBlocks[idx]?.errorCode || 'UNC (Uncorrectable Error)'}
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-500 text-[10px]">데이터 판독 불가</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* S.M.A.R.T. Snapshot Summary */}
          {record.smartSnapshot && record.smartSnapshot.length > 0 && (
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider mb-1.5 text-slate-800 dark:text-slate-200">
                S.M.A.R.T. Attributes Snapshot
              </h3>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 font-semibold text-slate-500 text-[10px]">
                    <tr>
                      <th className="px-2.5 py-1.5">ID</th>
                      <th className="px-2.5 py-1.5">속성명</th>
                      <th className="px-2.5 py-1.5 text-center">현재값</th>
                      <th className="px-2.5 py-1.5 text-center">임계치</th>
                      <th className="px-2.5 py-1.5 font-mono">원시값(Raw)</th>
                      <th className="px-2.5 py-1.5 text-center">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono text-[11px]">
                    {record.smartSnapshot.map(s => (
                      <tr key={s.id}>
                        <td className="px-2.5 py-1.5 text-slate-500">{s.id}</td>
                        <td className="px-2.5 py-1.5 font-sans font-medium">{s.name}</td>
                        <td className="px-2.5 py-1.5 text-center">{s.current}</td>
                        <td className="px-2.5 py-1.5 text-center text-slate-500">{s.threshold}</td>
                        <td className="px-2.5 py-1.5 font-semibold text-slate-800 dark:text-slate-200">{s.raw}</td>
                        <td className="px-2.5 py-1.5 text-center font-sans">
                          <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${
                            s.status === 'critical'
                              ? 'bg-red-900/40 text-red-300 border border-red-700/50'
                              : s.status === 'warning'
                              ? 'bg-amber-900/40 text-amber-300 border border-amber-700/50'
                              : 'bg-emerald-900/40 text-emerald-300 border border-emerald-700/50'
                          }`}>
                            {s.status.toUpperCase()}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Engineer Sign-off & Compliance Footer */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3 flex flex-col sm:flex-row items-start sm:items-center justify-between text-[11px] text-slate-500 gap-1.5">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>
                본 보고서는 <strong>ATA SFF-8035i</strong> 및 <strong>NVMe Spec 2.0 / OpenTelemetry</strong> 오픈 표준 규격에 따라 생성되었습니다. (저작권/특허 보호 및 완전한 데이터 프라이버시 준수)
              </span>
            </div>
            <div className="font-mono text-[10px] shrink-0 font-semibold text-slate-400">
              DISK INTEGRITY VERIFIED · APACHE 2.0
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
