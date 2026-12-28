import React, { useMemo, useState } from 'react';
import * as d3 from 'd3';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Play,
  ShieldAlert,
  TrendingUp
} from 'lucide-react';
import { DiskDrive, SavedScanRecord, SmartHistorySnapshot } from '../types';
import { WeibullRulReport } from '../utils/predictiveAnalyticsBridge';
import {
  buildSmartFailureForecast,
  ForecastCurvePoint,
  ForecastHistoryPoint,
  ForecastHorizonDays,
  ForecastRiskThresholds
} from '../utils/smartFailureForecast';
import { ModalNoticeBanner } from './shared/ModalNoticeBanner';
import { ModalEmptyState } from './shared/ModalEmptyState';

interface SmartFailureForecastChartProps {
  drive: DiskDrive;
  scanRecords?: SavedScanRecord[];
  smartSnapshots?: SmartHistorySnapshot[];
  weibullReport?: WeibullRulReport | null;
  riskThresholds?: Partial<ForecastRiskThresholds>;
  onRecordSmartSnapshot?: (drive: DiskDrive) => void;
  onStartScan?: () => void;
}

const HORIZON_OPTIONS: ForecastHorizonDays[] = [30, 90, 180, 365];

const SVG_WIDTH = 860;
const SVG_HEIGHT = 290;
const MARGIN = { top: 24, right: 54, bottom: 42, left: 48 };
const PLOT_WIDTH = SVG_WIDTH - MARGIN.left - MARGIN.right;
const PLOT_HEIGHT = SVG_HEIGHT - MARGIN.top - MARGIN.bottom;

function formatRelativeDay(dayOffset: number): string {
  if (Math.abs(dayOffset) < 0.5) return '현재';
  if (dayOffset < 0) {
    const abs = Math.round(Math.abs(dayOffset));
    return abs === 0 ? '현재' : `-${abs}일`;
  }
  return `+${Math.round(dayOffset)}일`;
}

function formatDaysEta(days: number | null): string {
  if (days === null) return '해당 없음';
  if (days <= 0) return '도달함';
  if (days >= 3650) return '10년+';
  if (days >= 365) return `약 ${(days / 365).toFixed(1)}년`;
  return `약 ${Math.round(days).toLocaleString()}일`;
}

function getRiskBadgeConfig(riskLevel: ReturnType<typeof buildSmartFailureForecast>['riskLevel']) {
  switch (riskLevel) {
    case 'critical':
      return {
        label: '치명적 위험',
        className: 'text-red-600 dark:text-red-400',
        Icon: AlertOctagon
      };
    case 'elevated':
      return {
        label: '고위험 주의',
        className: 'text-orange-600 dark:text-orange-400',
        Icon: ShieldAlert
      };
    case 'watch':
      return {
        label: '추적 관찰',
        className: 'text-amber-600 dark:text-amber-400',
        Icon: AlertTriangle
      };
    case 'nominal':
      return {
        label: '안정',
        className: 'text-emerald-600 dark:text-emerald-400',
        Icon: CheckCircle2
      };
    default:
      return {
        label: '데이터 대기',
        className: 'text-slate-500 dark:text-slate-400',
        Icon: Activity
      };
  }
}

export const SmartFailureForecastChart: React.FC<SmartFailureForecastChartProps> = ({
  drive,
  scanRecords = [],
  smartSnapshots = [],
  weibullReport,
  riskThresholds,
  onRecordSmartSnapshot,
  onStartScan
}) => {
  const [horizonDays, setHorizonDays] = useState<ForecastHorizonDays>(90);
  const [showRegression, setShowRegression] = useState<boolean>(true);
  const [showConfidenceBand, setShowConfidenceBand] = useState<boolean>(true);
  const [showWeibull, setShowWeibull] = useState<boolean>(true);
  const [includeLive, setIncludeLive] = useState<boolean>(true);
  const [snapshotSavedHint, setSnapshotSavedHint] = useState<boolean>(false);
  const [hoveredDay, setHoveredDay] = useState<number | null>(null);

  const hasLiveSmart = drive.smartAttributes.length > 0;

  const forecast = useMemo(
    () =>
      buildSmartFailureForecast({
        drive,
        smartSnapshots,
        scanRecords,
        horizonDays,
        includeLiveSnapshot: includeLive,
        overrideWeibull: weibullReport,
        riskThresholds
      }),
    [drive, smartSnapshots, scanRecords, horizonDays, includeLive, weibullReport, riskThresholds]
  );

  const riskBadge = getRiskBadgeConfig(forecast.riskLevel);
  const RiskIcon = riskBadge.Icon;

  const handleManualSnapshot = () => {
    if (!onRecordSmartSnapshot || !hasLiveSmart) return;
    onRecordSmartSnapshot(drive);
    setSnapshotSavedHint(true);
    setTimeout(() => setSnapshotSavedHint(false), 1800);
  };

  // Compute chart geometry using D3 linear scales
  const chartGeometry = useMemo(() => {
    const earliestDay =
      forecast.historyPoints.length > 0
        ? Math.min(0, ...forecast.historyPoints.map(p => p.dayOffsetFromNow))
        : 0;
    const minHistDay = earliestDay < -0.5 ? Math.max(-365, earliestDay) : 0;
    const minDomain = minHistDay < 0 ? minHistDay - Math.max(2, Math.abs(minHistDay) * 0.06) : -Math.max(5, horizonDays * 0.06);
    const maxDomain = horizonDays;

    const allProbValues: number[] = [
      forecast.thresholds.warningPct,
      forecast.thresholds.criticalPct
    ];
    forecast.historyPoints.forEach(p => allProbValues.push(p.compositeFailureProbPct));
    if (showRegression) {
      forecast.regressionPoints.forEach(p => {
        allProbValues.push(p.probabilityPct);
        if (showConfidenceBand && p.upper95Pct !== undefined) {
          allProbValues.push(p.upper95Pct);
        }
      });
    }
    if (showWeibull) {
      forecast.weibullBaselineCurve.forEach(p => allProbValues.push(p.probabilityPct));
    }

    const peakVal = d3.max(allProbValues) ?? 60;
    const yMax = Math.min(100, Math.max(60, Math.ceil((peakVal + 8) / 10) * 10));

    const xScale = d3.scaleLinear().domain([minDomain, maxDomain]).range([0, PLOT_WIDTH]);
    const yScale = d3.scaleLinear().domain([0, yMax]).range([PLOT_HEIGHT, 0]);

    const regHistPts = forecast.regressionPoints.filter(p => p.dayOffsetFromNow <= 0.001);
    const regFwdPts = forecast.regressionPoints.filter(p => p.dayOffsetFromNow >= -0.001);

    const lineGen = d3
      .line<ForecastCurvePoint>()
      .x(d => xScale(Math.max(minDomain, Math.min(maxDomain, d.dayOffsetFromNow))))
      .y(d => yScale(Math.max(0, Math.min(yMax, d.probabilityPct))))
      .curve(d3.curveMonotoneX);

    const areaGen = d3
      .area<ForecastCurvePoint>()
      .x(d => xScale(Math.max(minDomain, Math.min(maxDomain, d.dayOffsetFromNow))))
      .y0(d => yScale(Math.max(0, Math.min(yMax, d.lower95Pct ?? d.probabilityPct))))
      .y1(d => yScale(Math.max(0, Math.min(yMax, d.upper95Pct ?? d.probabilityPct))))
      .curve(d3.curveMonotoneX);

    const obsLineGen = d3
      .line<ForecastHistoryPoint>()
      .x(d => xScale(Math.max(minDomain, Math.min(maxDomain, d.dayOffsetFromNow))))
      .y(d => yScale(Math.max(0, Math.min(yMax, d.compositeFailureProbPct))));

    const xTicks = xScale.ticks(6);
    const yTicks = yScale.ticks(5);
    const todayX = xScale(0);

    return {
      minDomain,
      maxDomain,
      yMax,
      xScale,
      yScale,
      todayX,
      xTicks,
      yTicks,
      regHistPath: regHistPts.length >= 2 ? lineGen(regHistPts) || '' : '',
      regFwdPath: regFwdPts.length >= 2 ? lineGen(regFwdPts) || '' : '',
      confidenceBandPath:
        forecast.hasConfidenceBand && forecast.regressionPoints.length >= 2
          ? areaGen(forecast.regressionPoints) || ''
          : '',
      weibullPath:
        forecast.weibullBaselineCurve.length >= 2
          ? lineGen(forecast.weibullBaselineCurve) || ''
          : '',
      observedPath:
        forecast.historyPoints.length >= 2
          ? obsLineGen(forecast.historyPoints) || ''
          : ''
    };
  }, [forecast, horizonDays, showRegression, showConfidenceBand, showWeibull]);

  // Nearest hover readout lookup across observed points + curve points
  const hoverInfo = useMemo(() => {
    if (hoveredDay === null) return null;

    let nearestObs: ForecastHistoryPoint | null = null;
    let bestObsDist = Infinity;
    for (const pt of forecast.historyPoints) {
      const dist = Math.abs(pt.dayOffsetFromNow - hoveredDay);
      if (dist < bestObsDist) {
        bestObsDist = dist;
        nearestObs = pt;
      }
    }

    const snapToleranceDays = Math.max(2, (chartGeometry.maxDomain - chartGeometry.minDomain) * 0.035);
    const snappedObs = bestObsDist <= snapToleranceDays ? nearestObs : null;
    const focusDay = snappedObs ? snappedObs.dayOffsetFromNow : hoveredDay;

    const pickNearest = (pts: ForecastCurvePoint[]): ForecastCurvePoint | null => {
      if (pts.length === 0) return null;
      let best = pts[0];
      let minD = Math.abs(pts[0].dayOffsetFromNow - focusDay);
      for (const p of pts) {
        const d = Math.abs(p.dayOffsetFromNow - focusDay);
        if (d < minD) {
          minD = d;
          best = p;
        }
      }
      return minD <= snapToleranceDays * 3 ? best : null;
    };

    const regPt = showRegression ? pickNearest(forecast.regressionPoints) : null;
    const wbPt = showWeibull ? pickNearest(forecast.weibullBaselineCurve) : null;
    const xPx = chartGeometry.xScale(
      Math.max(chartGeometry.minDomain, Math.min(chartGeometry.maxDomain, focusDay))
    );

    return {
      dayOffset: focusDay,
      xPx,
      snappedObs,
      regPt,
      wbPt
    };
  }, [hoveredDay, forecast, chartGeometry, showRegression, showWeibull]);

  const handlePointerMove = (e: React.MouseEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * PLOT_WIDTH;
    const clampedX = Math.max(0, Math.min(PLOT_WIDTH, relX));
    setHoveredDay(chartGeometry.xScale.invert(clampedX));
  };

  return (
    <section
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 space-y-3"
      aria-label="S.M.A.R.T. 예측 고장 확률 추이 차트"
    >
      {/* Header & Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <TrendingUp className="w-4 h-4 text-blue-500 shrink-0" />
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              S.M.A.R.T. 고장 확률 예측 차트 (이력 스냅샷 · 회귀 추세 · Weibull)
            </h3>
            <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${riskBadge.className}`}>
              <RiskIcon className="w-3.5 h-3.5 shrink-0" />
              <span>{riskBadge.label}</span>
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            누적된 건강 스냅샷({forecast.historyPoints.length}건)의 OLS 선형 회귀 추세와 참고용 Weibull 기준선(고정 상수 휴리스틱)을 함께 표시합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {/* Horizon selector */}
          <div
            className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 text-[11px]"
            role="group"
            aria-label="예측 기간 선택"
          >
            {HORIZON_OPTIONS.map(days => (
              <button
                key={days}
                type="button"
                onClick={() => setHorizonDays(days)}
                className={`px-2 py-0.5 rounded font-mono tabular-nums font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  horizonDays === days
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {days}일
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowRegression(v => !v)}
            aria-pressed={showRegression}
            className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
              showRegression
                ? 'bg-blue-600/10 dark:bg-blue-500/20 border-blue-500/40 text-blue-700 dark:text-blue-300'
                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
            }`}
          >
            회귀 추세선
          </button>

          <button
            type="button"
            onClick={() => setShowConfidenceBand(v => !v)}
            aria-pressed={showConfidenceBand}
            disabled={!showRegression}
            className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              !showRegression
                ? 'opacity-45 cursor-not-allowed bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-500'
                : showConfidenceBand
                ? 'cursor-pointer bg-sky-600/10 dark:bg-sky-500/20 border-sky-500/40 text-sky-700 dark:text-sky-300'
                : 'cursor-pointer bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
            }`}
          >
            95% 구간
          </button>

          <button
            type="button"
            onClick={() => setShowWeibull(v => !v)}
            aria-pressed={showWeibull}
            className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
              showWeibull
                ? 'bg-violet-600/10 dark:bg-violet-500/20 border-violet-500/40 text-violet-700 dark:text-violet-300'
                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
            }`}
          >
            Weibull 기준선
          </button>

          {hasLiveSmart && (
            <button
              type="button"
              onClick={() => setIncludeLive(v => !v)}
              aria-pressed={includeLive}
              className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                includeLive
                  ? 'bg-slate-800 dark:bg-slate-200 border-slate-800 dark:border-slate-200 text-white dark:text-slate-900'
                  : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              현재 값 포함
            </button>
          )}

          {onRecordSmartSnapshot && hasLiveSmart && (
            <button
              type="button"
              onClick={handleManualSnapshot}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5 text-blue-500" />
              <span>{snapshotSavedHint ? '저장됨' : '스냅샷 저장'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Insufficient telemetry empty state */}
      {forecast.modelMode === 'insufficient_data' ? (
        <ModalEmptyState
          icon={<Activity className="w-8 h-8" />}
          title="예측 고장 확률 모델에 필요한 텔레메트리가 부족합니다"
          description="S.M.A.R.T. 센서 속성, 가동시간 또는 표면 검사 이력이 기록되면 Weibull 기준선과 OLS 회귀 예측 곡선이 자동으로 계산됩니다."
          action={
            onStartScan && (
              <button
                type="button"
                onClick={onStartScan}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>표면 검사 시작</span>
              </button>
            )
          }
        />
      ) : (
        <>
          {/* 4-column Forecast KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono tabular-nums py-1">
            <div>
              <div className="font-sans text-[10px] text-slate-500 dark:text-slate-400">
                현재 종합 고장 위험도 (90일)
              </div>
              <div
                className={`text-sm font-bold mt-0.5 ${
                  (forecast.currentProbPct ?? 0) >= forecast.thresholds.criticalPct
                    ? 'text-red-600 dark:text-red-400'
                    : (forecast.currentProbPct ?? 0) >= forecast.thresholds.warningPct
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {forecast.currentProbPct !== null ? `${forecast.currentProbPct.toFixed(2)}%` : 'N/A'}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-slate-500 dark:text-slate-400">
                +{horizonDays}일 예측 고장 확률
              </div>
              <div
                className={`text-sm font-bold mt-0.5 ${
                  (forecast.horizonForecastPct ?? 0) >= forecast.thresholds.criticalPct
                    ? 'text-red-600 dark:text-red-400'
                    : (forecast.horizonForecastPct ?? 0) >= forecast.thresholds.warningPct
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-blue-600 dark:text-blue-400'
                }`}
              >
                {forecast.horizonForecastPct !== null ? `${forecast.horizonForecastPct.toFixed(2)}%` : 'N/A'}
                {forecast.weibullHorizonPct !== null && forecast.regressionHorizonPct !== null && (
                  <span className="ml-1.5 text-[10px] font-normal text-slate-500 dark:text-slate-400">
                    (회귀 {forecast.regressionHorizonPct.toFixed(1)} / W {forecast.weibullHorizonPct.toFixed(1)})
                  </span>
                )}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-slate-500 dark:text-slate-400">
                회귀 기울기 · 적합도 (R²)
              </div>
              <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {forecast.slopePctPerDay !== null
                  ? `${forecast.slopePctPerDay >= 0 ? '+' : ''}${forecast.slopePctPerDay.toFixed(3)}%/일`
                  : 'Weibull 기준'}
                {forecast.rSquared !== null && (
                  <span className="ml-1.5 text-[10px] font-normal text-slate-500 dark:text-slate-400">
                    R²={forecast.rSquared.toFixed(2)}
                  </span>
                )}
              </div>
            </div>

            <div>
              <div className="font-sans text-[10px] text-slate-500 dark:text-slate-400">
                임계치 도달 예상 ({forecast.thresholds.warningPct}% / {forecast.thresholds.criticalPct}%)
              </div>
              <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                <span
                  className={
                    forecast.daysToWarning20 !== null &&
                    forecast.daysToWarning20 <= forecast.thresholds.warningEtaDays
                      ? 'text-amber-600 dark:text-amber-400'
                      : ''
                  }
                >
                  {formatDaysEta(forecast.daysToWarning20)}
                </span>
                <span className="mx-1 text-slate-400">/</span>
                <span
                  className={
                    forecast.daysToCritical50 !== null &&
                    forecast.daysToCritical50 <= forecast.thresholds.criticalEtaDays
                      ? 'text-red-600 dark:text-red-400'
                      : ''
                  }
                >
                  {formatDaysEta(forecast.daysToCritical50)}
                </span>
              </div>
            </div>
          </div>

          {/* Single-point / Weibull-baseline guidance banner */}
          {!forecast.hasSufficientTrendData && (
            <ModalNoticeBanner
              tone="info"
              title="회귀 추세선 계산을 위해 최소 1시간 이상 간격의 스냅샷 2건 이상이 필요합니다"
              description="현재는 고정 기준 상수 기반의 참고용 Weibull 휴리스틱 곡선만 표시하고 있습니다(실측 필드 데이터셋 보정 아님). 주기적인 스냅샷 저장 또는 표면 검사가 누적되면 OLS 회귀 추세선과 예측 구간이 활성화됩니다."
            />
          )}

          {/* Responsive D3-Scaled SVG Forecast Chart */}
          <div className="relative rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#090E1A] p-2">
            <svg
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              className="w-full h-auto block select-none"
              role="img"
              aria-label={`향후 ${horizonDays}일 S.M.A.R.T. 고장 확률 예측 그래프`}
            >
              <g transform={`translate(${MARGIN.left},${MARGIN.top})`}>
                {/* Forecast region background tint */}
                <rect
                  x={Math.max(0, chartGeometry.todayX)}
                  y={0}
                  width={Math.max(0, PLOT_WIDTH - Math.max(0, chartGeometry.todayX))}
                  height={PLOT_HEIGHT}
                  className="fill-blue-500/[0.04] dark:fill-blue-400/[0.06]"
                />

                {/* Horizontal Y gridlines */}
                {chartGeometry.yTicks.map(tick => {
                  const y = chartGeometry.yScale(tick);
                  return (
                    <g key={`y-${tick}`}>
                      <line
                        x1={0}
                        x2={PLOT_WIDTH}
                        y1={y}
                        y2={y}
                        className="stroke-slate-200 dark:stroke-slate-800"
                        strokeWidth={1}
                      />
                      <text
                        x={-8}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono tabular-nums"
                      >
                        {tick}%
                      </text>
                    </g>
                  );
                })}

                {/* X-axis ticks */}
                {chartGeometry.xTicks.map(tick => {
                  const x = chartGeometry.xScale(tick);
                  return (
                    <g key={`x-${tick}`}>
                      <line
                        x1={x}
                        x2={x}
                        y1={0}
                        y2={PLOT_HEIGHT}
                        className="stroke-slate-200/60 dark:stroke-slate-800/60"
                        strokeWidth={1}
                        strokeDasharray="2 4"
                      />
                      <text
                        x={x}
                        y={PLOT_HEIGHT + 18}
                        textAnchor="middle"
                        className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono tabular-nums"
                      >
                        {formatRelativeDay(tick)}
                      </text>
                    </g>
                  );
                })}

                {/* Axis labels */}
                <text
                  x={PLOT_WIDTH / 2}
                  y={PLOT_HEIGHT + 34}
                  textAnchor="middle"
                  className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                >
                  현재 시점 기준 일수 (과거 관측 ← · → 미래 예측)
                </text>

                {/* Risk threshold lines */}
                {[
                  {
                    pct: forecast.thresholds.warningPct,
                    label: `주의 ${forecast.thresholds.warningPct}%`,
                    color: '#f59e0b'
                  },
                  {
                    pct: forecast.thresholds.criticalPct,
                    label: `위험 ${forecast.thresholds.criticalPct}%`,
                    color: '#ef4444'
                  }
                ].map(th => {
                  if (th.pct > chartGeometry.yMax) return null;
                  const y = chartGeometry.yScale(th.pct);
                  return (
                    <g key={`th-${th.pct}`}>
                      <line
                        x1={0}
                        x2={PLOT_WIDTH}
                        y1={y}
                        y2={y}
                        stroke={th.color}
                        strokeOpacity={0.7}
                        strokeWidth={1}
                        strokeDasharray="4 4"
                      />
                      <text
                        x={PLOT_WIDTH + 6}
                        y={y + 3}
                        fill={th.color}
                        className="text-[9.5px] font-mono font-semibold tabular-nums"
                      >
                        {th.label}
                      </text>
                    </g>
                  );
                })}

                {/* Today vertical divider */}
                <line
                  x1={chartGeometry.todayX}
                  x2={chartGeometry.todayX}
                  y1={0}
                  y2={PLOT_HEIGHT}
                  className="stroke-slate-400 dark:stroke-slate-500"
                  strokeWidth={1.25}
                  strokeDasharray="3 3"
                />
                <text
                  x={chartGeometry.todayX}
                  y={-8}
                  textAnchor="middle"
                  className="fill-slate-600 dark:fill-slate-300 text-[10px] font-semibold"
                >
                  현재 (Today)
                </text>

                {/* 95% Regression Prediction Confidence Band */}
                {showRegression && showConfidenceBand && chartGeometry.confidenceBandPath && (
                  <path
                    d={chartGeometry.confidenceBandPath}
                    fill="#3b82f6"
                    fillOpacity={0.14}
                    stroke="#3b82f6"
                    strokeOpacity={0.28}
                    strokeWidth={0.75}
                  />
                )}

                {/* Weibull baseline conditional curve */}
                {showWeibull && chartGeometry.weibullPath && (
                  <path
                    d={chartGeometry.weibullPath}
                    fill="none"
                    stroke="#8b5cf6"
                    strokeWidth={1.8}
                    strokeDasharray="6 4"
                    strokeLinecap="round"
                  />
                )}

                {/* Historical observed polyline */}
                {chartGeometry.observedPath && (
                  <path
                    d={chartGeometry.observedPath}
                    fill="none"
                    className="stroke-slate-500 dark:stroke-slate-400"
                    strokeWidth={1.4}
                    strokeOpacity={0.75}
                  />
                )}

                {/* Regression fit (historical solid + forecast dashed) */}
                {showRegression && chartGeometry.regHistPath && (
                  <path
                    d={chartGeometry.regHistPath}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth={2.2}
                    strokeLinecap="round"
                  />
                )}
                {showRegression && chartGeometry.regFwdPath && (
                  <path
                    d={chartGeometry.regFwdPath}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth={2.2}
                    strokeDasharray="5 3"
                    strokeLinecap="round"
                  />
                )}

                {/* Observed data markers */}
                {forecast.historyPoints.map(pt => {
                  const cx = chartGeometry.xScale(
                    Math.max(chartGeometry.minDomain, Math.min(chartGeometry.maxDomain, pt.dayOffsetFromNow))
                  );
                  const cy = chartGeometry.yScale(Math.max(0, Math.min(chartGeometry.yMax, pt.compositeFailureProbPct)));
                  const isHovered = hoverInfo?.snappedObs?.key === pt.key;
                  const fillColor =
                    pt.sourceKind === 'live'
                      ? '#2563eb'
                      : pt.sourceKind === 'scan'
                      ? '#f59e0b'
                      : '#10b981';

                  if (pt.sourceKind === 'scan') {
                    const size = isHovered ? 5.5 : 4.2;
                    return (
                      <polygon
                        key={pt.key}
                        points={`${cx},${cy - size} ${cx + size},${cy} ${cx},${cy + size} ${cx - size},${cy}`}
                        fill={fillColor}
                        stroke="#ffffff"
                        strokeWidth={1.2}
                      />
                    );
                  }
                  return (
                    <circle
                      key={pt.key}
                      cx={cx}
                      cy={cy}
                      r={pt.sourceKind === 'live' ? (isHovered ? 6 : 4.8) : isHovered ? 5 : 3.8}
                      fill={pt.sourceKind === 'live' ? '#ffffff' : fillColor}
                      stroke={fillColor}
                      strokeWidth={pt.sourceKind === 'live' ? 2.4 : 1.3}
                    />
                  );
                })}

                {/* Interactive hover crosshair */}
                {hoverInfo && (
                  <g pointerEvents="none">
                    <line
                      x1={hoverInfo.xPx}
                      x2={hoverInfo.xPx}
                      y1={0}
                      y2={PLOT_HEIGHT}
                      className="stroke-slate-500/70 dark:stroke-slate-300/60"
                      strokeWidth={1}
                    />
                    {hoverInfo.regPt && (
                      <circle
                        cx={hoverInfo.xPx}
                        cy={chartGeometry.yScale(
                          Math.max(0, Math.min(chartGeometry.yMax, hoverInfo.regPt.probabilityPct))
                        )}
                        r={3.5}
                        fill="#2563eb"
                        stroke="#ffffff"
                        strokeWidth={1.2}
                      />
                    )}
                    {hoverInfo.wbPt && (
                      <circle
                        cx={hoverInfo.xPx}
                        cy={chartGeometry.yScale(
                          Math.max(0, Math.min(chartGeometry.yMax, hoverInfo.wbPt.probabilityPct))
                        )}
                        r={3.5}
                        fill="#8b5cf6"
                        stroke="#ffffff"
                        strokeWidth={1.2}
                      />
                    )}
                  </g>
                )}

                {/* Pointer hit-area */}
                <rect
                  x={0}
                  y={0}
                  width={PLOT_WIDTH}
                  height={PLOT_HEIGHT}
                  fill="transparent"
                  onMouseMove={handlePointerMove}
                  onMouseLeave={() => setHoveredDay(null)}
                  className="cursor-crosshair"
                />
              </g>
            </svg>

            {/* Floating Hover Tooltip */}
            {hoverInfo && (
              <div
                className="pointer-events-none absolute top-3 z-20 w-56 rounded-md border border-slate-300 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs shadow-lg p-2.5 text-[11px] font-mono tabular-nums space-y-1"
                style={{
                  left:
                    hoverInfo.xPx > PLOT_WIDTH * 0.62
                      ? `max(8px, calc(${((MARGIN.left + hoverInfo.xPx) / SVG_WIDTH) * 100}% - 236px))`
                      : `min(calc(100% - 232px), calc(${((MARGIN.left + hoverInfo.xPx) / SVG_WIDTH) * 100}% + 14px))`
                }}
              >
                <div className="font-sans font-semibold text-slate-900 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 pb-1">
                  {hoverInfo.snappedObs
                    ? `${hoverInfo.snappedObs.fullDate} (${hoverInfo.snappedObs.sourceKind === 'live' ? '실시간' : hoverInfo.snappedObs.sourceKind === 'scan' ? '표면 검사' : '스냅샷'})`
                    : `${formatRelativeDay(hoverInfo.dayOffset)} 예측 구간`}
                </div>
                {hoverInfo.snappedObs && (
                  <>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">관측 종합 위험</span>
                      <span className="font-bold text-slate-900 dark:text-slate-100">
                        {hoverInfo.snappedObs.compositeFailureProbPct.toFixed(2)}%
                      </span>
                    </div>
                    {hoverInfo.snappedObs.healthScore !== null && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">건강 점수</span>
                        <span>{hoverInfo.snappedObs.healthScore}%</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 text-[10px] text-slate-500">
                      <span>05h / C5h / BB·C6</span>
                      <span>
                        {hoverInfo.snappedObs.reallocatedCount} / {hoverInfo.snappedObs.pendingCount} /{' '}
                        {hoverInfo.snappedObs.uncorrectableCount}
                      </span>
                    </div>
                  </>
                )}
                {hoverInfo.regPt && (
                  <div className="flex justify-between gap-2 text-blue-600 dark:text-blue-400">
                    <span>회귀 추세</span>
                    <span className="font-semibold">
                      {hoverInfo.regPt.probabilityPct.toFixed(2)}%
                    </span>
                  </div>
                )}
                {hoverInfo.regPt && showConfidenceBand && hoverInfo.regPt.lower95Pct !== undefined && hoverInfo.regPt.upper95Pct !== undefined && (
                  <div className="flex justify-between gap-2 text-[10px] text-sky-600 dark:text-sky-400">
                    <span>95% 예측 구간</span>
                    <span>
                      {hoverInfo.regPt.lower95Pct.toFixed(1)}~{hoverInfo.regPt.upper95Pct.toFixed(1)}%
                    </span>
                  </div>
                )}
                {hoverInfo.wbPt && (
                  <div className="flex justify-between gap-2 text-violet-600 dark:text-violet-400">
                    <span>Weibull 기준</span>
                    <span className="font-semibold">
                      {hoverInfo.wbPt.probabilityPct.toFixed(2)}%
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Compact Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
                <span>스냅샷</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rotate-45 bg-amber-500 inline-block" />
                <span>표면 검사</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full border-2 border-blue-600 bg-white dark:bg-slate-900 inline-block" />
                <span>실시간 값</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 h-0.5 bg-blue-600 inline-block" />
                <span>OLS 회귀 추세선</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-2 bg-blue-500/20 border border-blue-500/40 inline-block" />
                <span>95% 예측 구간</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 h-0 border-t-2 border-dashed border-violet-500 inline-block" />
                <span>Weibull 조건부 기준선</span>
              </span>
            </div>
            <div className="font-mono tabular-nums text-[10px]">
              관측 기간 {forecast.observationSpanDays.toFixed(1)}일 · RSE {forecast.residualStdErrorPct.toFixed(2)}%
            </div>
          </div>

          {/* Primary Contributing Risk Drivers */}
          {forecast.primaryDrivers.length > 0 && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
              <span className="font-semibold text-slate-700 dark:text-slate-300">주요 위험 요인:</span>
              {forecast.primaryDrivers.map(driver => (
                <span key={driver.id} className="inline-flex items-center gap-1 font-mono tabular-nums">
                  <span className="font-sans text-slate-500 dark:text-slate-400">{driver.labelKo}</span>
                  <span
                    className={`font-semibold ${
                      driver.severity === 'critical'
                        ? 'text-red-600 dark:text-red-400'
                        : driver.severity === 'warning'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {driver.valueText}
                  </span>
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
};
