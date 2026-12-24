import {
  DiskDrive,
  DriveSmartAttribute,
  SmartHistorySnapshot,
} from '../types';
import { ThermalWearReport } from './predictiveAnalyticsBridge';

export type WearMetricSource =
  | 'nvme_percentage_used'
  | 'smart_wear_leveling'
  | 'smart_media_wearout'
  | 'smart_ssd_life_left'
  | 'smart_percent_lifetime'
  | 'health_depletion_index'
  | 'unavailable';

export interface WearExtractionResult {
  wearPct: number | null;
  source: WearMetricSource;
  sourceAttrId: number | null;
  sourceLabelEn: string;
  sourceLabelKo: string;
}

export interface WearHistoryPoint {
  id: string;
  timestamp: number;
  ageDays: number;
  powerOnHours: number | null;
  wearPct: number;
  healthScore: number | null;
  label: string;
  isOriginAnchor: boolean;
  isLiveReading: boolean;
  sourceAttrId: number | null;
}

export interface WearProjectionPoint {
  ageDays: number;
  timestamp: number;
  projectedWearPct: number;
  upperBandPct: number;
  lowerBandPct: number;
  isHistorical: boolean;
  isThresholdCrossing: boolean;
}

export interface OlsFitResult {
  slope: number;
  intercept: number;
  rSquared: number;
  residualStdErr: number;
  meanX: number;
  sxx: number;
  sampleCount: number;
}

export interface WearRegressionModel {
  slopePerDay: number;
  slopePer1000Hours: number;
  intercept: number;
  rSquared: number;
  residualStdErr: number;
  confidenceLevel: 'high' | 'medium' | 'low' | 'baseline';
  isBaselineAnchorOnly: boolean;
}

export type WearTtfRiskTier = 'critical' | 'warning' | 'moderate' | 'healthy' | 'unknown';

export interface WearTtfResult {
  supported: boolean;
  reasonEn?: string;
  reasonKo?: string;
  metricSource: WearMetricSource;
  metricLabelEn: string;
  metricLabelKo: string;
  thresholdPct: number;
  currentWearPct: number | null;
  historyPoints: WearHistoryPoint[];
  regression: WearRegressionModel | null;
  projectionCurve: WearProjectionPoint[];
  projectedTtfDays: number | null;
  projectedTtfHours: number | null;
  projectedFailureDateIso: string | null;
  earliestTtfDays: number | null;
  latestTtfDays: number | null;
  riskTier: WearTtfRiskTier;
  currentAgeDays: number;
}

export interface BuildWearRegressionInput {
  drive: DiskDrive;
  smartSnapshots?: SmartHistorySnapshot[];
  thermalWearReport?: ThermalWearReport | null;
  thresholdPct?: number;
  nowMs?: number;
}

const MS_PER_DAY = 86_400_000;
const MAX_DISPLAY_PROJECTION_DAYS = 3650; // 10 years cap for readable chart scale

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(100, value)).toFixed(2));
}

function parseRawNumber(raw: string | number | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (!raw) return 0;
  const cleaned = String(raw).trim();
  const hexMatch = cleaned.match(/^0x([0-9a-f]+)$/i);
  if (hexMatch) return Number.parseInt(hexMatch[1], 16) || 0;
  const match = cleaned.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return match ? Number.parseFloat(match[0]) : 0;
}

function formatShortDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return 'Live';
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Extracts normalized wear percentage (0% = new, 100% = exhausted) strictly
 * from real NVMe / ATA S.M.A.R.T. endurance attributes, with optional derived
 * health-depletion fallback when endurance attributes are absent.
 */
export function extractWearPercentFromAttributes(
  smartAttributes: DriveSmartAttribute[],
  fallbackHealthScore?: number | null
): WearExtractionResult {
  if (Array.isArray(smartAttributes) && smartAttributes.length > 0) {
    // 1. NVMe Percentage Used (raw 0..100+ directly measures wear consumed)
    const nvmeUsed = smartAttributes.find((a) =>
      /percentage\s*used|wear\s*used|endurance\s*used/i.test(a.name)
    );
    if (nvmeUsed) {
      return {
        wearPct: clampPct(parseRawNumber(nvmeUsed.raw)),
        source: 'nvme_percentage_used',
        sourceAttrId: nvmeUsed.id,
        sourceLabelEn: `NVMe Percentage Used (ID ${nvmeUsed.id})`,
        sourceLabelKo: `NVMe 사용률/마모도 (ID ${nvmeUsed.id})`,
      };
    }

    // 2. ATA ID 202 (Percent Lifetime Used) — normalized current counts down from 100
    const pctLife = smartAttributes.find((a) => a.id === 202);
    if (pctLife) {
      const wear = pctLife.current <= 100 ? 100 - pctLife.current : parseRawNumber(pctLife.raw);
      return {
        wearPct: clampPct(wear),
        source: 'smart_percent_lifetime',
        sourceAttrId: 202,
        sourceLabelEn: 'Percent Lifetime Used (ID 202)',
        sourceLabelKo: '수명 소진율 (ID 202)',
      };
    }

    // 3. ATA ID 231 (SSD Life Left) — normalized current counts down 100 -> 0
    const ssdLifeLeft = smartAttributes.find((a) => a.id === 231);
    if (ssdLifeLeft) {
      return {
        wearPct: clampPct(100 - ssdLifeLeft.current),
        source: 'smart_ssd_life_left',
        sourceAttrId: 231,
        sourceLabelEn: 'SSD Life Left Depletion (ID 231)',
        sourceLabelKo: 'SSD 잔여 수명 소진 (ID 231)',
      };
    }

    // 4. ATA ID 233 (Media Wearout Indicator) — normalized current counts down 100 -> 0
    const mediaWearout = smartAttributes.find((a) => a.id === 233);
    if (mediaWearout) {
      return {
        wearPct: clampPct(100 - mediaWearout.current),
        source: 'smart_media_wearout',
        sourceAttrId: 233,
        sourceLabelEn: 'Media Wearout Indicator (ID 233)',
        sourceLabelKo: '미디어 마모 지표 (ID 233)',
      };
    }

    // 5. ATA ID 177 (Wear Leveling Count) — normalized current counts down 100 -> 0
    const wearLevel = smartAttributes.find((a) => a.id === 177);
    if (wearLevel) {
      return {
        wearPct: clampPct(100 - wearLevel.current),
        source: 'smart_wear_leveling',
        sourceAttrId: 177,
        sourceLabelEn: 'Wear Leveling Count (ID 177)',
        sourceLabelKo: '웨어 레벨링 소진 (ID 177)',
      };
    }
  }

  // 6. Explicit fallback: Health score depletion (100 - healthScore)
  if (typeof fallbackHealthScore === 'number' && Number.isFinite(fallbackHealthScore)) {
    return {
      wearPct: clampPct(100 - fallbackHealthScore),
      source: 'health_depletion_index',
      sourceAttrId: null,
      sourceLabelEn: 'Health Depletion Index (100 - Health)',
      sourceLabelKo: '상태 점수 기반 열화 지수 (100 - 건강도)',
    };
  }

  return {
    wearPct: null,
    source: 'unavailable',
    sourceAttrId: null,
    sourceLabelEn: 'No wear telemetry available',
    sourceLabelKo: '마모도 센서 데이터 없음',
  };
}

/**
 * Fits an Ordinary Least Squares (OLS) linear model y = slope * x + intercept.
 */
export function fitOrdinaryLeastSquares(xs: number[], ys: number[]): OlsFitResult | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }

  if (sxx <= 1e-12) return null;

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;

  let sse = 0;
  for (let i = 0; i < n; i++) {
    const err = ys[i] - (slope * xs[i] + intercept);
    sse += err * err;
  }

  const rSquared = syy <= 1e-12 ? (sse <= 1e-12 ? 1 : 0) : Math.max(0, Math.min(1, 1 - sse / syy));
  const residualStdErr = n > 2 ? Math.sqrt(sse / (n - 2)) : 0;

  return {
    slope,
    intercept,
    rSquared: Number(rSquared.toFixed(4)),
    residualStdErr: Number(residualStdErr.toFixed(4)),
    meanX,
    sxx,
    sampleCount: n,
  };
}

function classifyRiskTier(ttfDays: number | null, currentWearPct: number, thresholdPct: number): WearTtfRiskTier {
  if (currentWearPct >= thresholdPct) return 'critical';
  if (ttfDays === null) return currentWearPct >= thresholdPct * 0.85 ? 'warning' : 'healthy';
  if (ttfDays <= 90) return 'critical';
  if (ttfDays <= 180) return 'warning';
  if (ttfDays <= 365) return 'moderate';
  return 'healthy';
}

function getConfidenceTMultiplier(sampleCount: number): number {
  if (sampleCount <= 2) return 2.5;
  if (sampleCount <= 4) return 2.776;
  if (sampleCount <= 8) return 2.306;
  return 1.96;
}

/**
 * Formats projected time-to-failure duration in concise plain English or Korean.
 */
export function formatTtfDuration(days: number | null, locale: 'ko' | 'en' = 'ko'): string {
  if (days === null || !Number.isFinite(days)) {
    return locale === 'en' ? 'Stable / N/A' : '안정 / N/A';
  }
  if (days <= 0) {
    return locale === 'en' ? 'Threshold reached' : '임계 도달';
  }
  if (days >= 3650) {
    return locale === 'en' ? '> 10 yr' : '10년 초과';
  }
  if (days >= 365) {
    const yrs = (days / 365).toFixed(1);
    return locale === 'en' ? `${yrs} yr (${Math.round(days)}d)` : `${yrs}년 (${Math.round(days)}일)`;
  }
  return locale === 'en' ? `${Math.round(days)} days` : `${Math.round(days)}일`;
}

/**
 * Computes historical wear-level trend points, OLS linear regression model,
 * 95% confidence band projection, and projected Time-to-Failure (TTF).
 */
export function buildWearRegressionTtf({
  drive,
  smartSnapshots = [],
  thermalWearReport = null,
  thresholdPct = 100,
  nowMs = Date.now(),
}: BuildWearRegressionInput): WearTtfResult {
  const safeThreshold = Math.max(50, Math.min(100, Math.round(thresholdPct)));
  const currentExtraction = extractWearPercentFromAttributes(
    drive.smartAttributes,
    drive.healthScore
  );

  if (currentExtraction.wearPct === null) {
    return {
      supported: false,
      reasonEn: 'No wear or health score telemetry is available for this drive.',
      reasonKo: '이 드라이브의 마모도 또는 건강도 센서 데이터를 확인할 수 없습니다.',
      metricSource: 'unavailable',
      metricLabelEn: currentExtraction.sourceLabelEn,
      metricLabelKo: currentExtraction.sourceLabelKo,
      thresholdPct: safeThreshold,
      currentWearPct: null,
      historyPoints: [],
      regression: null,
      projectionCurve: [],
      projectedTtfDays: null,
      projectedTtfHours: null,
      projectedFailureDateIso: null,
      earliestTtfDays: null,
      latestTtfDays: null,
      riskTier: 'unknown',
      currentAgeDays: 0,
    };
  }

  // Collect real historical snapshots for this drive
  const driveSnapshots = smartSnapshots
    .filter((s) => s.driveId === drive.id && Number.isFinite(s.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);

  const rawPoints: Array<{
    id: string;
    timestamp: number;
    powerOnHours: number | null;
    wearPct: number;
    healthScore: number | null;
    isOriginAnchor: boolean;
    isLiveReading: boolean;
    sourceAttrId: number | null;
  }> = [];

  for (const snap of driveSnapshots) {
    const ext = extractWearPercentFromAttributes(snap.smartAttributes, snap.healthScore);
    if (ext.wearPct === null) continue;
    rawPoints.push({
      id: `snap-${snap.id}`,
      timestamp: snap.timestamp,
      powerOnHours: snap.powerOnHours,
      wearPct: ext.wearPct,
      healthScore: snap.healthScore,
      isOriginAnchor: false,
      isLiveReading: false,
      sourceAttrId: ext.sourceAttrId,
    });
  }

  // Append current live reading if newer or distinct from last snapshot
  const lastSnap = rawPoints[rawPoints.length - 1];
  const needsLive =
    !lastSnap ||
    nowMs - lastSnap.timestamp > 60_000 ||
    Math.abs(lastSnap.wearPct - currentExtraction.wearPct) >= 0.05;

  if (needsLive) {
    rawPoints.push({
      id: `live-${drive.id}`,
      timestamp: nowMs,
      powerOnHours: drive.powerOnHours,
      wearPct: currentExtraction.wearPct,
      healthScore: drive.healthScore,
      isOriginAnchor: false,
      isLiveReading: true,
      sourceAttrId: currentExtraction.sourceAttrId,
    });
  }

  let isBaselineAnchorOnly = false;
  let originTimestamp = rawPoints[0]?.timestamp ?? nowMs;

  // If fewer than 2 distinct-time points exist, derive a single honest lifetime-average baseline
  // anchored at (POH=0, wear=0%) ONLY when real POH > 0 and current wear > 0.
  const distinctSpanMs =
    rawPoints.length >= 2 ? rawPoints[rawPoints.length - 1].timestamp - rawPoints[0].timestamp : 0;

  if (rawPoints.length < 2 || distinctSpanMs < 3_600_000) {
    if (
      typeof drive.powerOnHours === 'number' &&
      Number.isFinite(drive.powerOnHours) &&
      drive.powerOnHours > 0 &&
      currentExtraction.wearPct > 0
    ) {
      isBaselineAnchorOnly = true;
      const estimatedStartMs = nowMs - (drive.powerOnHours / 24) * MS_PER_DAY;
      originTimestamp = estimatedStartMs;
      rawPoints.unshift({
        id: `origin-${drive.id}`,
        timestamp: estimatedStartMs,
        powerOnHours: 0,
        wearPct: 0,
        healthScore: 100,
        isOriginAnchor: true,
        isLiveReading: false,
        sourceAttrId: currentExtraction.sourceAttrId,
      });
    }
  }

  // Convert timestamps to relative ageDays (prefer POH span when strictly baseline anchor)
  const historyPoints: WearHistoryPoint[] = rawPoints.map((pt) => {
    const ageDays = Number(Math.max(0, (pt.timestamp - originTimestamp) / MS_PER_DAY).toFixed(3));
    return {
      ...pt,
      ageDays,
      label: pt.isOriginAnchor
        ? '0h (Baseline)'
        : pt.isLiveReading
        ? formatShortDate(pt.timestamp)
        : formatShortDate(pt.timestamp),
    };
  });

  const currentAgeDays = historyPoints[historyPoints.length - 1]?.ageDays ?? 0;

  // Need at least 2 points spanning > 0 days to fit regression
  const xs = historyPoints.map((p) => p.ageDays);
  const ys = historyPoints.map((p) => p.wearPct);
  const fit = fitOrdinaryLeastSquares(xs, ys);

  if (!fit) {
    return {
      supported: false,
      reasonEn: 'At least 2 wear snapshots (or valid Power-On Hours with wear > 0%) are required to fit a regression trend.',
      reasonKo: '회귀 추세를 계산하려면 최소 2개의 마모 스냅샷(또는 가동시간 및 마모도 > 0%)이 필요합니다.',
      metricSource: currentExtraction.source,
      metricLabelEn: currentExtraction.sourceLabelEn,
      metricLabelKo: currentExtraction.sourceLabelKo,
      thresholdPct: safeThreshold,
      currentWearPct: currentExtraction.wearPct,
      historyPoints,
      regression: null,
      projectionCurve: [],
      projectedTtfDays: null,
      projectedTtfHours: null,
      projectedFailureDateIso: null,
      earliestTtfDays: null,
      latestTtfDays: null,
      riskTier: classifyRiskTier(null, currentExtraction.wearPct, safeThreshold),
      currentAgeDays,
    };
  }

  // Apply gentle Arrhenius thermal stress hint only if slope is positive and report available
  const slopePerDay = fit.slope;
  const slopePer1000Hours = slopePerDay * (1000 / 24);
  const confidenceLevel: WearRegressionModel['confidenceLevel'] = isBaselineAnchorOnly
    ? 'baseline'
    : fit.sampleCount >= 6 && fit.rSquared >= 0.75
    ? 'high'
    : fit.sampleCount >= 3 && fit.rSquared >= 0.45
    ? 'medium'
    : 'low';

  const regression: WearRegressionModel = {
    slopePerDay: Number(slopePerDay.toFixed(6)),
    slopePer1000Hours: Number(slopePer1000Hours.toFixed(3)),
    intercept: Number(fit.intercept.toFixed(4)),
    rSquared: fit.rSquared,
    residualStdErr: fit.residualStdErr,
    confidenceLevel,
    isBaselineAnchorOnly,
  };

  let projectedTtfDays: number | null = null;
  if (currentExtraction.wearPct >= safeThreshold) {
    projectedTtfDays = 0;
  } else if (slopePerDay > 1e-6) {
    const crossingAge = (safeThreshold - fit.intercept) / slopePerDay;
    const rawRemaining = crossingAge - currentAgeDays;
    projectedTtfDays = Number(Math.max(0, rawRemaining).toFixed(1));
  }

  // Determine projection horizon for smooth chart framing
  const thermalHintDays =
    thermalWearReport && thermalWearReport.estimatedTbwRemainingYears > 0
      ? Math.round(thermalWearReport.estimatedTbwRemainingYears * 365)
      : null;

  const baseHorizon =
    projectedTtfDays !== null && projectedTtfDays > 0
      ? Math.min(MAX_DISPLAY_PROJECTION_DAYS, Math.max(90, Math.ceil(projectedTtfDays * 1.08)))
      : thermalHintDays !== null
      ? Math.min(MAX_DISPLAY_PROJECTION_DAYS, Math.max(180, thermalHintDays))
      : 365;

  const tMult = getConfidenceTMultiplier(fit.sampleCount);
  // For baseline-only 2-point models, provide a conservative +/-15% slope uncertainty band
  const baselineSlopeBandPct = 0.15;

  const computeBand = (ageDays: number): { predicted: number; upper: number; lower: number } => {
    const predicted = fit.slope * ageDays + fit.intercept;
    if (isBaselineAnchorOnly) {
      const spread = Math.max(2, Math.abs(ageDays - currentAgeDays) * Math.abs(fit.slope) * baselineSlopeBandPct);
      return {
        predicted: clampPct(predicted),
        upper: clampPct(predicted + spread),
        lower: clampPct(predicted - spread),
      };
    }
    const leverage = fit.sxx > 1e-12 ? ((ageDays - fit.meanX) ** 2) / fit.sxx : 0;
    const minErr = Math.max(0.8, fit.residualStdErr);
    const margin = tMult * minErr * Math.sqrt(1 + 1 / fit.sampleCount + leverage);
    return {
      predicted: clampPct(predicted),
      upper: clampPct(predicted + margin),
      lower: clampPct(predicted - margin),
    };
  };

  // Build curve from start of history through projection horizon
  const projectionCurve: WearProjectionPoint[] = [];
  const histSteps = 6;
  const startAge = historyPoints[0].ageDays;
  const endAge = currentAgeDays + baseHorizon;

  if (currentAgeDays > startAge) {
    for (let i = 0; i <= histSteps; i++) {
      const age = startAge + ((currentAgeDays - startAge) * i) / histSteps;
      const b = computeBand(age);
      projectionCurve.push({
        ageDays: Number(age.toFixed(2)),
        timestamp: originTimestamp + age * MS_PER_DAY,
        projectedWearPct: b.predicted,
        upperBandPct: b.upper,
        lowerBandPct: b.lower,
        isHistorical: true,
        isThresholdCrossing: false,
      });
    }
  } else {
    const b = computeBand(currentAgeDays);
    projectionCurve.push({
      ageDays: currentAgeDays,
      timestamp: nowMs,
      projectedWearPct: b.predicted,
      upperBandPct: b.upper,
      lowerBandPct: b.lower,
      isHistorical: true,
      isThresholdCrossing: false,
    });
  }

  const futureSteps = 12;
  let crossingAdded = false;
  for (let i = 1; i <= futureSteps; i++) {
    const age = currentAgeDays + (baseHorizon * i) / futureSteps;
    const b = computeBand(age);
    const crossed =
      !crossingAdded &&
      projectedTtfDays !== null &&
      projectedTtfDays > 0 &&
      age >= currentAgeDays + projectedTtfDays;
    if (crossed) crossingAdded = true;
    projectionCurve.push({
      ageDays: Number(age.toFixed(2)),
      timestamp: originTimestamp + age * MS_PER_DAY,
      projectedWearPct: b.predicted,
      upperBandPct: b.upper,
      lowerBandPct: b.lower,
      isHistorical: false,
      isThresholdCrossing: crossed,
    });
  }

  // Approximate earliest/latest TTF bounds from confidence slopes
  let earliestTtfDays: number | null = null;
  let latestTtfDays: number | null = null;
  if (projectedTtfDays !== null && projectedTtfDays > 0 && slopePerDay > 1e-6) {
    earliestTtfDays = Number(Math.max(0, projectedTtfDays * (isBaselineAnchorOnly ? 0.85 : Math.max(0.55, 1 - fit.residualStdErr * 0.08))).toFixed(1));
    latestTtfDays = Number((projectedTtfDays * (isBaselineAnchorOnly ? 1.18 : 1.25 + fit.residualStdErr * 0.08)).toFixed(1));
  }

  const projectedTtfHours =
    projectedTtfDays !== null ? Math.round(projectedTtfDays * 24) : null;
  const projectedFailureDateIso =
    projectedTtfDays !== null && projectedTtfDays <= MAX_DISPLAY_PROJECTION_DAYS
      ? new Date(nowMs + projectedTtfDays * MS_PER_DAY).toISOString().slice(0, 10)
      : null;

  return {
    supported: true,
    metricSource: currentExtraction.source,
    metricLabelEn: currentExtraction.sourceLabelEn,
    metricLabelKo: currentExtraction.sourceLabelKo,
    thresholdPct: safeThreshold,
    currentWearPct: currentExtraction.wearPct,
    historyPoints,
    regression,
    projectionCurve,
    projectedTtfDays,
    projectedTtfHours,
    projectedFailureDateIso,
    earliestTtfDays,
    latestTtfDays,
    riskTier: classifyRiskTier(projectedTtfDays, currentExtraction.wearPct, safeThreshold),
    currentAgeDays,
  };
}
