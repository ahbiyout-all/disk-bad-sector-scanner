import React, { useMemo, useState } from 'react';
import { TrendingUp, Camera, Info } from 'lucide-react';
import { DiskDrive, SmartHistorySnapshot } from '../../types';
import { ThermalWearReport } from '../../utils/predictiveAnalyticsBridge';
import {
  WearHistoryPoint,
  buildWearRegressionTtf,
  formatTtfDuration,
} from '../../utils/wearRegressionEngine';

export interface WearRegressionTtfChartProps {
  drive: DiskDrive;
  smartSnapshots?: SmartHistorySnapshot[];
  thermalWearReport?: ThermalWearReport | null;
  onRecordSmartSnapshot?: (drive: DiskDrive) => void;
  locale?: 'ko' | 'en';
}

const THRESHOLD_OPTIONS = [80, 90, 100] as const;

const CHART_W = 720;
const CHART_H = 220;
const PAD = { top: 20, right: 24, bottom: 32, left: 42 };
const PLOT_W = CHART_W - PAD.left - PAD.right;
const PLOT_H = CHART_H - PAD.top - PAD.bottom;

function riskColorClass(tier: string): string {
  switch (tier) {
    case 'critical':
      return 'text-red-600 dark:text-red-400';
    case 'warning':
      return 'text-amber-600 dark:text-amber-400';
    case 'moderate':
      return 'text-blue-600 dark:text-blue-400';
    case 'healthy':
      return 'text-emerald-600 dark:text-emerald-400';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

function confidenceLabel(
  level: 'high' | 'medium' | 'low' | 'baseline',
  en: boolean
): string {
  switch (level) {
    case 'high':
      return en ? 'High confidence' : '높은 신뢰도';
    case 'medium':
      return en ? 'Medium confidence' : '보통 신뢰도';
    case 'low':
      return en ? 'Low confidence' : '낮은 신뢰도';
    case 'baseline':
      return en ? 'Lifetime avg baseline' : '누적 평균 기준선';
  }
}

export const WearRegressionTtfChart: React.FC<WearRegressionTtfChartProps> = ({
  drive,
  smartSnapshots = [],
  thermalWearReport = null,
  onRecordSmartSnapshot,
  locale = 'ko',
}) => {
  const en = locale === 'en';
  const [thresholdPct, setThresholdPct] = useState<number>(100);
  const [hoveredPoint, setHoveredPoint] = useState<WearHistoryPoint | null>(null);

  const result = useMemo(
    () =>
      buildWearRegressionTtf({
        drive,
        smartSnapshots,
        thermalWearReport,
        thresholdPct,
      }),
    [drive, smartSnapshots, thermalWearReport, thresholdPct]
  );

  // Coordinate mapping for SVG plot
  const plotGeometry = useMemo(() => {
    if (!result.supported || result.projectionCurve.length === 0) return null;

    const minAge = result.projectionCurve[0].ageDays;
    const maxAge = Math.max(
      minAge + 1,
      result.projectionCurve[result.projectionCurve.length - 1].ageDays
    );
    const spanAge = Math.max(1, maxAge - minAge);

    const xOf = (age: number) => PAD.left + ((age - minAge) / spanAge) * PLOT_W;
    const yOf = (wear: number) => PAD.top + ((100 - Math.max(0, Math.min(100, wear))) / 100) * PLOT_H;

    const historyLinePath = result.historyPoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xOf(pt.ageDays).toFixed(1)} ${yOf(pt.wearPct).toFixed(1)}`)
      .join(' ');

    const regressionLinePath = result.projectionCurve
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xOf(pt.ageDays).toFixed(1)} ${yOf(pt.projectedWearPct).toFixed(1)}`)
      .join(' ');

    const futureCurve = result.projectionCurve.filter((pt) => !pt.isHistorical || pt.ageDays === result.currentAgeDays);
    const bandPath =
      futureCurve.length >= 2
        ? [
            ...futureCurve.map(
              (pt, i) => `${i === 0 ? 'M' : 'L'} ${xOf(pt.ageDays).toFixed(1)} ${yOf(pt.upperBandPct).toFixed(1)}`
            ),
            ...[...futureCurve]
              .reverse()
              .map((pt) => `L ${xOf(pt.ageDays).toFixed(1)} ${yOf(pt.lowerBandPct).toFixed(1)}`),
            'Z',
          ].join(' ')
        : '';

    const nowX = xOf(result.currentAgeDays);
    const thresholdY = yOf(result.thresholdPct);

    const crossingAge =
      result.projectedTtfDays !== null && result.projectedTtfDays > 0
        ? result.currentAgeDays + result.projectedTtfDays
        : null;
    const showCrossingMarker = crossingAge !== null && crossingAge <= maxAge;

    // 4 clean x-axis tick labels
    const ticks = [0, 0.33, 0.66, 1].map((ratio) => {
      const age = minAge + spanAge * ratio;
      const rel = Math.round(age - result.currentAgeDays);
      let label: string;
      if (Math.abs(rel) <= 1) label = en ? 'Now' : '현재';
      else if (rel < 0) label = `${rel}d`;
      else if (rel >= 365) label = `+${(rel / 365).toFixed(1)}y`;
      else label = `+${rel}d`;
      return { x: xOf(age), label };
    });

    return {
      xOf,
      yOf,
      historyLinePath,
      regressionLinePath,
      bandPath,
      nowX,
      thresholdY,
      crossingX: showCrossingMarker && crossingAge !== null ? xOf(crossingAge) : null,
      crossingY: thresholdY,
      ticks,
    };
  }, [result, en]);

  return (
    <section
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 shadow-xs space-y-3"
      aria-label={en ? 'Wear level time-to-failure regression chart' : '마모도 기반 수명 도달 회귀 예측 차트'}
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-1.5 whitespace-nowrap">
              <TrendingUp className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>
                {en
                  ? 'Wear-Level Time-to-Failure Regression'
                  : '마모도 기반 수명 도달(TTF) 회귀 예측'}
              </span>
            </h3>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {en ? result.metricLabelEn : result.metricLabelKo}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {en
              ? 'Linear OLS projection with 95% confidence band estimating when cumulative wear reaches your target threshold.'
              : '누적 마모 스냅샷의 선형 회귀(OLS) 및 95% 신뢰 대역을 이용해 임계 마모도 도달 시점을 예측합니다.'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
            {en ? 'Target:' : '임계:'}
          </span>
          <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
            {THRESHOLD_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setThresholdPct(opt)}
                className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  thresholdPct === opt
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                {opt}%
              </button>
            ))}
          </div>

          {onRecordSmartSnapshot && (
            <button
              type="button"
              onClick={() => onRecordSmartSnapshot(drive)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
              title={en ? 'Record current wear snapshot' : '현재 마모 상태 스냅샷 저장'}
            >
              <Camera className="w-3 h-3 shrink-0" />
              <span>{en ? 'Snapshot' : '스냅샷 기록'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline KPI Strip */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
        <span>
          {en ? 'Current Wear' : '현재 마모'}:{' '}
          <strong className="text-slate-900 dark:text-slate-100">
            {result.currentWearPct !== null ? `${result.currentWearPct.toFixed(1)}%` : 'N/A'}
          </strong>
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
        <span>
          {en ? 'Projected TTF' : '예상 잔여 수명(TTF)'}:{' '}
          <strong className={riskColorClass(result.riskTier)}>
            {formatTtfDuration(result.projectedTtfDays, en ? 'en' : 'ko')}
          </strong>
        </span>
        {result.projectedFailureDateIso && (
          <>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span>
              {en ? 'Est. EOL' : '예상 도달일'}:{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {result.projectedFailureDateIso}
              </strong>
            </span>
          </>
        )}
        {result.regression && (
          <>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span>
              {en ? 'Rate' : '마모율'}: {result.regression.slopePer1000Hours.toFixed(2)}%/1000h
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span>
              R²={result.regression.rSquared.toFixed(2)}
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span className="text-slate-500 dark:text-slate-400">
              {confidenceLabel(result.regression.confidenceLevel, en)}
            </span>
          </>
        )}
      </div>

      {/* Chart or Empty State */}
      {!result.supported || !plotGeometry ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/40 p-6 text-center space-y-2">
          <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <Info className="w-4 h-4 text-indigo-500 shrink-0" />
            <span>
              {en ? 'Insufficient wear history for regression' : '회귀 예측을 위한 마모 이력이 부족합니다'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
            {en ? result.reasonEn : result.reasonKo}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="relative rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/70 p-2 overflow-hidden">
            <svg
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              className="w-full h-auto block select-none"
              role="img"
              aria-label={
                en
                  ? `Linear regression chart projecting wear to ${result.thresholdPct}% threshold`
                  : `${result.thresholdPct}% 임계치까지의 마모도 회귀 예측 차트`
              }
            >
              {/* Y Gridlines */}
              {[0, 25, 50, 75, 100].map((val) => {
                const y = plotGeometry.yOf(val);
                return (
                  <g key={val}>
                    <line
                      x1={PAD.left}
                      y1={y}
                      x2={CHART_W - PAD.right}
                      y2={y}
                      className="stroke-slate-200 dark:stroke-slate-800"
                      strokeWidth={1}
                    />
                    <text
                      x={PAD.left - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono tabular-nums"
                    >
                      {val}%
                    </text>
                  </g>
                );
              })}

              {/* 95% Confidence Band */}
              {plotGeometry.bandPath && (
                <path
                  d={plotGeometry.bandPath}
                  className="fill-indigo-500/15 dark:fill-indigo-400/15"
                />
              )}

              {/* Failure Threshold Line */}
              <line
                x1={PAD.left}
                y1={plotGeometry.thresholdY}
                x2={CHART_W - PAD.right}
                y2={plotGeometry.thresholdY}
                className="stroke-red-500/80 dark:stroke-red-400/80"
                strokeWidth={1.25}
                strokeDasharray="5 4"
              />
              <text
                x={CHART_W - PAD.right - 2}
                y={Math.max(PAD.top + 10, plotGeometry.thresholdY - 4)}
                textAnchor="end"
                className="fill-red-600 dark:fill-red-400 text-[10px] font-mono font-semibold"
              >
                {en ? `Threshold ${result.thresholdPct}%` : `임계 ${result.thresholdPct}%`}
              </text>

              {/* Vertical "Now" Divider */}
              <line
                x1={plotGeometry.nowX}
                y1={PAD.top}
                x2={plotGeometry.nowX}
                y2={CHART_H - PAD.bottom}
                className="stroke-slate-400/70 dark:stroke-slate-600"
                strokeWidth={1}
                strokeDasharray="3 3"
              />

              {/* OLS Regression Line */}
              <path
                d={plotGeometry.regressionLinePath}
                fill="none"
                className="stroke-indigo-600 dark:stroke-indigo-400"
                strokeWidth={1.75}
                strokeDasharray="6 4"
              />

              {/* Historical Observed Polyline */}
              <path
                d={plotGeometry.historyLinePath}
                fill="none"
                className="stroke-emerald-600 dark:stroke-emerald-400"
                strokeWidth={2}
              />

              {/* Historical Scatter Points */}
              {result.historyPoints.map((pt) => {
                const cx = plotGeometry.xOf(pt.ageDays);
                const cy = plotGeometry.yOf(pt.wearPct);
                const isHovered = hoveredPoint?.id === pt.id;
                return (
                  <circle
                    key={pt.id}
                    cx={cx}
                    cy={cy}
                    r={isHovered ? 5.5 : pt.isLiveReading ? 4.5 : 3.5}
                    className={`cursor-pointer stroke-white dark:stroke-slate-950 ${
                      pt.isOriginAnchor
                        ? 'fill-slate-400 dark:fill-slate-500'
                        : pt.isLiveReading
                        ? 'fill-cyan-500'
                        : 'fill-emerald-600 dark:fill-emerald-400'
                    }`}
                    strokeWidth={1.5}
                    onMouseEnter={() => setHoveredPoint(pt)}
                    onMouseLeave={() => setHoveredPoint(null)}
                  />
                );
              })}

              {/* Projected TTF Threshold Crossing Marker */}
              {plotGeometry.crossingX !== null && (
                <g>
                  <circle
                    cx={plotGeometry.crossingX}
                    cy={plotGeometry.crossingY}
                    r={5}
                    className="fill-red-500 stroke-white dark:stroke-slate-950"
                    strokeWidth={1.5}
                  />
                  <text
                    x={Math.min(CHART_W - PAD.right - 4, plotGeometry.crossingX)}
                    y={Math.min(CHART_H - PAD.bottom - 8, plotGeometry.crossingY + 14)}
                    textAnchor={plotGeometry.crossingX > CHART_W - 110 ? 'end' : 'middle'}
                    className="fill-red-600 dark:fill-red-400 text-[10px] font-mono font-bold"
                  >
                    {result.projectedFailureDateIso || 'TTF'}
                  </text>
                </g>
              )}

              {/* X-Axis Tick Labels */}
              {plotGeometry.ticks.map((t, idx) => (
                <text
                  key={idx}
                  x={t.x}
                  y={CHART_H - 10}
                  textAnchor={idx === 0 ? 'start' : idx === plotGeometry.ticks.length - 1 ? 'end' : 'middle'}
                  className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {t.label}
                </text>
              ))}
            </svg>
          </div>

          {/* Legend & Hover Telemetry / Baseline Honesty Note */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-emerald-600 dark:bg-emerald-400 inline-block" />
                {en ? 'Observed Wear' : '실측 마모'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 border-t border-dashed border-indigo-600 dark:border-indigo-400 inline-block" />
                {en ? 'OLS Projection' : '선형 회귀 예측'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2 rounded-xs bg-indigo-500/20 inline-block" />
                {en ? '95% Band' : '95% 신뢰 구간'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-red-500 inline-block" />
                {en ? 'TTF Crossing' : '임계 도달 예상'}
              </span>
            </div>

            {hoveredPoint ? (
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                {hoveredPoint.label} · {hoveredPoint.wearPct.toFixed(1)}%
                {hoveredPoint.powerOnHours !== null ? ` · ${hoveredPoint.powerOnHours.toLocaleString()}h POH` : ''}
              </span>
            ) : result.regression?.isBaselineAnchorOnly ? (
              <span className="font-mono text-amber-600 dark:text-amber-400">
                {en
                  ? 'Baseline uses 0h→POH avg slope; capture more snapshots for higher accuracy.'
                  : '단일 실측 기반 누적 평균 기울기입니다. 스냅샷을 추가하면 정확도가 높아집니다.'}
              </span>
            ) : (
              <span className="font-mono tabular-nums">
                {result.earliestTtfDays !== null && result.latestTtfDays !== null
                  ? en
                    ? `Window: ${Math.round(result.earliestTtfDays)}d – ${Math.round(result.latestTtfDays)}d`
                    : `예측 범위: ${Math.round(result.earliestTtfDays)}일 – ${Math.round(result.latestTtfDays)}일`
                  : en
                  ? `${result.historyPoints.length} data points`
                  : `관측점 ${result.historyPoints.length}개`}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
