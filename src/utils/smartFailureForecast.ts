/**
 * @file smartFailureForecast.ts
 * @brief Predictive S.M.A.R.T. failure probability forecasting engine combining
 *        historical health snapshots, surface scan records, Weibull conditional
 *        hazard curves, and OLS regression trends with 95% prediction bands.
 * @license Apache-2.0
 */

import {
  DiskDrive,
  DriveSmartAttribute,
  SavedScanRecord,
  SmartHistorySnapshot
} from '../types';
import { matchesDriveRecord } from './smartHistoryStore';
import {
  computeWeibullRul,
  extractWeibullInputFromDrive,
  projectSmartDegradationTrend,
  resolveDriveMediaTypeCode,
  SmartHistoryPointInput,
  SmartTrendProjectionReport,
  WeibullRulInput,
  WeibullRulReport
} from './predictiveAnalyticsBridge';

import { safeStorage } from './safeStorage';

export type ForecastHorizonDays = 30 | 90 | 180 | 365;

export const FAILURE_WARNING_THRESHOLD_PCT = 20;
export const FAILURE_CRITICAL_THRESHOLD_PCT = 50;
export const FORECAST_RISK_THRESHOLDS_STORAGE_KEY = 'disk_scanner_forecast_risk_thresholds';
const AVG_DAILY_POH = 8.0;

export interface ForecastRiskThresholds {
  /** Threshold (%) above which a drive moves from nominal to watch. */
  watchPct: number;
  /** Threshold (%) above which a drive is flagged elevated (warning). */
  warningPct: number;
  /** Threshold (%) above which a drive is flagged critical. */
  criticalPct: number;
  /** Positive regression slope (%/day) that promotes a drive to watch. */
  slopeWatchPctPerDay: number;
  /** Days-to-warning ETA threshold that elevates risk even before probability crosses warningPct. */
  warningEtaDays: number;
  /** Days-to-critical ETA threshold that escalates risk to critical. */
  criticalEtaDays: number;
}

export const DEFAULT_FORECAST_RISK_THRESHOLDS: ForecastRiskThresholds = {
  watchPct: 8,
  warningPct: FAILURE_WARNING_THRESHOLD_PCT,
  criticalPct: FAILURE_CRITICAL_THRESHOLD_PCT,
  slopeWatchPctPerDay: 0.05,
  warningEtaDays: 60,
  criticalEtaDays: 30
};

export type ForecastThresholdPresetKey = 'strict' | 'balanced' | 'relaxed';

export const FORECAST_THRESHOLD_PRESETS: Record<
  ForecastThresholdPresetKey,
  {
    key: ForecastThresholdPresetKey;
    labelKo: string;
    descriptionKo: string;
    thresholds: ForecastRiskThresholds;
  }
> = {
  strict: {
    key: 'strict',
    labelKo: '민감 (사전 예방)',
    descriptionKo: '백업이 중요한 서버/업무용 드라이브용 — 조기 경고 기준 강화',
    thresholds: {
      watchPct: 5,
      warningPct: 12,
      criticalPct: 35,
      slopeWatchPctPerDay: 0.03,
      warningEtaDays: 90,
      criticalEtaDays: 45
    }
  },
  balanced: {
    key: 'balanced',
    labelKo: '표준 (권장)',
    descriptionKo: '일반 데스크톱/NAS 환경에 맞춘 기본 균형 기준',
    thresholds: { ...DEFAULT_FORECAST_RISK_THRESHOLDS }
  },
  relaxed: {
    key: 'relaxed',
    labelKo: '완화 (노이즈 감소)',
    descriptionKo: '노후 보조 드라이브용 — 높은 위험 수준에만 경보 발생',
    thresholds: {
      watchPct: 15,
      warningPct: 30,
      criticalPct: 65,
      slopeWatchPctPerDay: 0.12,
      warningEtaDays: 30,
      criticalEtaDays: 14
    }
  }
};

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function normalizeForecastRiskThresholds(
  input?: Partial<ForecastRiskThresholds> | null
): ForecastRiskThresholds {
  const raw = input ?? {};
  let watchPct = Math.round(clampFinite(raw.watchPct, DEFAULT_FORECAST_RISK_THRESHOLDS.watchPct, 1, 40) * 10) / 10;
  let warningPct = Math.round(clampFinite(raw.warningPct, DEFAULT_FORECAST_RISK_THRESHOLDS.warningPct, 2, 85) * 10) / 10;
  let criticalPct = Math.round(clampFinite(raw.criticalPct, DEFAULT_FORECAST_RISK_THRESHOLDS.criticalPct, 5, 99) * 10) / 10;
  const slopeWatchPctPerDay =
    Math.round(clampFinite(raw.slopeWatchPctPerDay, DEFAULT_FORECAST_RISK_THRESHOLDS.slopeWatchPctPerDay, 0.01, 5) * 100) /
    100;
  let warningEtaDays = Math.round(
    clampFinite(raw.warningEtaDays, DEFAULT_FORECAST_RISK_THRESHOLDS.warningEtaDays, 7, 365)
  );
  let criticalEtaDays = Math.round(
    clampFinite(raw.criticalEtaDays, DEFAULT_FORECAST_RISK_THRESHOLDS.criticalEtaDays, 3, 180)
  );

  // Guarantee strict monotonic probability ordering: watch < warning < critical
  if (warningPct <= watchPct) {
    warningPct = Math.min(85, watchPct + 1);
  }
  if (criticalPct <= warningPct) {
    criticalPct = Math.min(99, warningPct + 1);
  }
  if (watchPct >= warningPct) {
    watchPct = Math.max(1, warningPct - 1);
  }
  // Guarantee critical ETA <= warning ETA
  if (criticalEtaDays > warningEtaDays) {
    criticalEtaDays = Math.max(3, warningEtaDays);
  }

  return {
    watchPct,
    warningPct,
    criticalPct,
    slopeWatchPctPerDay,
    warningEtaDays,
    criticalEtaDays
  };
}

export function validateForecastRiskThresholds(
  candidate: ForecastRiskThresholds
): string | null {
  if (!Number.isFinite(candidate.watchPct) || candidate.watchPct < 1 || candidate.watchPct > 40) {
    return '관찰 임계치(%)는 1~40 사이여야 합니다.';
  }
  if (!Number.isFinite(candidate.warningPct) || candidate.warningPct < 2 || candidate.warningPct > 85) {
    return '주의 임계치(%)는 2~85 사이여야 합니다.';
  }
  if (!Number.isFinite(candidate.criticalPct) || candidate.criticalPct < 5 || candidate.criticalPct > 99) {
    return '위험 임계치(%)는 5~99 사이여야 합니다.';
  }
  if (candidate.watchPct >= candidate.warningPct || candidate.warningPct >= candidate.criticalPct) {
    return '확률 임계치는 반드시 관찰 < 주의 < 위험 순서여야 합니다.';
  }
  if (
    !Number.isFinite(candidate.slopeWatchPctPerDay) ||
    candidate.slopeWatchPctPerDay < 0.01 ||
    candidate.slopeWatchPctPerDay > 5
  ) {
    return '회귀 기울기 경보 기준(%/일)은 0.01~5.00 사이여야 합니다.';
  }
  if (!Number.isFinite(candidate.warningEtaDays) || candidate.warningEtaDays < 7 || candidate.warningEtaDays > 365) {
    return '주의 도달 ETA 기준(일)은 7~365일 사이여야 합니다.';
  }
  if (!Number.isFinite(candidate.criticalEtaDays) || candidate.criticalEtaDays < 3 || candidate.criticalEtaDays > 180) {
    return '위험 도달 ETA 기준(일)은 3~180일 사이여야 합니다.';
  }
  if (candidate.criticalEtaDays > candidate.warningEtaDays) {
    return '위험 도달 ETA 기준(일)은 주의 도달 ETA 기준(일)보다 작거나 같아야 합니다.';
  }
  return null;
}

export function matchForecastThresholdPreset(
  thresholds: ForecastRiskThresholds
): ForecastThresholdPresetKey | 'custom' {
  const norm = normalizeForecastRiskThresholds(thresholds);
  for (const key of ['strict', 'balanced', 'relaxed'] as const) {
    const target = FORECAST_THRESHOLD_PRESETS[key].thresholds;
    if (
      norm.watchPct === target.watchPct &&
      norm.warningPct === target.warningPct &&
      norm.criticalPct === target.criticalPct &&
      norm.slopeWatchPctPerDay === target.slopeWatchPctPerDay &&
      norm.warningEtaDays === target.warningEtaDays &&
      norm.criticalEtaDays === target.criticalEtaDays
    ) {
      return key;
    }
  }
  return 'custom';
}

export function loadForecastRiskThresholds(): ForecastRiskThresholds {
  try {
    const saved = safeStorage.getItem(FORECAST_RISK_THRESHOLDS_STORAGE_KEY);
    if (!saved) return { ...DEFAULT_FORECAST_RISK_THRESHOLDS };
    const parsed = JSON.parse(saved);
    if (parsed && typeof parsed === 'object') {
      return normalizeForecastRiskThresholds(parsed as Partial<ForecastRiskThresholds>);
    }
  } catch {
    // Fall back safely to defaults on corrupted storage
  }
  return { ...DEFAULT_FORECAST_RISK_THRESHOLDS };
}

export function saveForecastRiskThresholds(thresholds: ForecastRiskThresholds): void {
  try {
    const normalized = normalizeForecastRiskThresholds(thresholds);
    safeStorage.setItem(FORECAST_RISK_THRESHOLDS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota errors
  }
}

export interface ForecastHistoryPoint {
  key: string;
  timestamp: number;
  dayOffsetFromNow: number;
  shortDate: string;
  fullDate: string;
  sourceKind: 'scan' | 'snapshot' | 'live';
  healthScore: number | null;
  temperatureC: number | null;
  powerOnHours: number | null;
  badSectorCount: number | null;
  reallocatedCount: number;
  pendingCount: number;
  uncorrectableCount: number;
  failureProb30dPct: number;
  failureProb90dPct: number;
  failureProb365dPct: number;
  /** Synthesized 90-day composite failure probability combining Weibull + health/bad-sector penalties */
  compositeFailureProbPct: number;
}

export interface ForecastCurvePoint {
  dayOffsetFromNow: number;
  timestamp: number;
  probabilityPct: number;
  lower95Pct?: number;
  upper95Pct?: number;
}

export interface ForecastPrimaryDriver {
  id: string;
  labelKo: string;
  valueText: string;
  severity: 'info' | 'warning' | 'critical';
}

export interface SmartFailureForecastResult {
  horizonDays: ForecastHorizonDays;
  referenceTimestamp: number;
  modelMode: 'hybrid_regression' | 'weibull_baseline' | 'insufficient_data';
  riskLevel: 'nominal' | 'watch' | 'elevated' | 'critical' | 'unavailable';
  historyPoints: ForecastHistoryPoint[];
  regressionPoints: ForecastCurvePoint[];
  weibullBaselineCurve: ForecastCurvePoint[];
  regressionReport: SmartTrendProjectionReport | null;
  currentWeibull: WeibullRulReport | null;
  hasSufficientTrendData: boolean;
  hasConfidenceBand: boolean;
  residualStdErrorPct: number;
  observationSpanDays: number;
  slopePctPerDay: number | null;
  rSquared: number | null;
  currentProbPct: number | null;
  forecast30dPct: number | null;
  forecast90dPct: number | null;
  forecast180dPct: number | null;
  forecast365dPct: number | null;
  horizonForecastPct: number | null;
  weibullHorizonPct: number | null;
  regressionHorizonPct: number | null;
  daysToWarning20: number | null;
  daysToCritical50: number | null;
  thresholds: ForecastRiskThresholds;
  primaryDrivers: ForecastPrimaryDriver[];
}

export interface SmartFailureForecastInput {
  drive: DiskDrive;
  smartSnapshots?: SmartHistorySnapshot[];
  scanRecords?: SavedScanRecord[];
  horizonDays?: ForecastHorizonDays;
  includeLiveSnapshot?: boolean;
  nowMs?: number;
  overrideWeibull?: WeibullRulReport | null;
  riskThresholds?: Partial<ForecastRiskThresholds>;
}

function clampPct(val: number, hi = 99.9): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(hi, Math.max(0, val));
}

function parseRawCounter(rawValue?: string | null): number {
  if (!rawValue) return 0;
  const firstToken = String(rawValue).split(/[\s(/,:]+/)[0]?.replace(/,/g, '');
  const parsed = Number(firstToken ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

function formatShortDate(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--/--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}/${dd}`;
}

function extractDefectCounts(attrs: DriveSmartAttribute[]) {
  let reallocated = 0;
  let pending = 0;
  let uncorrectable = 0;
  let smartPoh: number | null = null;
  let smartTemp: number | null = null;
  let unsafeShutdowns = 0;

  for (const attr of attrs) {
    const val = parseRawCounter(attr.raw);
    if (attr.id === 0x05) reallocated += val;
    else if (attr.id === 0xc5) pending += val;
    else if (attr.id === 0xbb || attr.id === 0xc6) uncorrectable += val;
    else if (attr.id === 0x09 && val > 0) smartPoh = val;
    else if ((attr.id === 0xc2 || attr.id === 0xbe) && val > 0 && val < 120) smartTemp = val;
    else if (attr.id === 0xc0) unsafeShutdowns = Math.max(unsafeShutdowns, val);
  }

  return { reallocated, pending, uncorrectable, smartPoh, smartTemp, unsafeShutdowns };
}

/**
 * Two-sided 95% Student's t critical quantile for small sample regression bands.
 */
function studentTCritical95(df: number): number {
  if (df <= 1) return 6.314; // Conservative fallback to avoid exploding bands when df=1
  if (df === 2) return 4.303;
  if (df === 3) return 3.182;
  if (df === 4) return 2.776;
  if (df === 5) return 2.571;
  if (df === 6) return 2.447;
  if (df <= 8) return 2.306;
  if (df <= 12) return 2.179;
  if (df <= 20) return 2.086;
  if (df <= 30) return 2.042;
  return 1.96;
}

/**
 * Conditional Weibull failure probability P(T <= t0 + dt | T > t0)
 */
function weibullConditionalPct(
  t0Hours: number,
  deltaHours: number,
  beta: number,
  etaHours: number
): number {
  if (etaHours <= 1 || deltaHours <= 0 || beta <= 0) return 0;
  const r0 = Math.min(50, Math.max(0, t0Hours) / etaHours);
  const r1 = Math.min(50, Math.max(0, t0Hours + deltaHours) / etaHours);
  const diff = Math.pow(r0, beta) - Math.pow(r1, beta);
  if (!Number.isFinite(diff)) return 99.9;
  if (diff >= 0) return 0;
  if (diff < -60) return 99.9;
  return clampPct((1 - Math.exp(diff)) * 100);
}

/**
 * Combines Weibull conditional 90d probability with observed health score and
 * confirmed surface bad-sector penalties so historical health degradation trends
 * directly reflect in the failure forecast even before firmware counters jump.
 */
function computePointFailureRisk(params: {
  drive: DiskDrive;
  attrs: DriveSmartAttribute[];
  healthScore: number | null;
  temperatureC: number | null;
  powerOnHours: number | null;
  badSectorCount: number | null;
}) {
  const counts = extractDefectCounts(params.attrs);
  const specs = params.drive.hardwareSpecs;
  const effectivePoh = Math.max(
    0,
    Math.round(params.powerOnHours ?? counts.smartPoh ?? params.drive.powerOnHours ?? specs?.powerOnHours ?? 0)
  );
  const effectiveTemp =
    params.temperatureC ?? counts.smartTemp ?? params.drive.temperatureC ?? specs?.currentTempC ?? 0;

  const hasWeibullSignals =
    params.attrs.length > 0 ||
    params.powerOnHours !== null ||
    counts.smartPoh !== null ||
    params.drive.powerOnHours !== null ||
    (specs?.percentageUsed !== null && specs?.percentageUsed !== undefined);

  let prob30 = 0;
  let prob90 = 0;
  let prob365 = 0;

  if (hasWeibullSignals) {
    const weibullInput: WeibullRulInput = {
      mediaType: resolveDriveMediaTypeCode(params.drive),
      powerOnHours: effectivePoh,
      temperatureCelsius: effectiveTemp > 0 && effectiveTemp < 150 ? Math.round(effectiveTemp) : 0,
      percentageUsed: Math.max(0, Math.round(specs?.percentageUsed ?? 0)),
      availableSparePct: Math.max(0, Math.round(specs?.availableSparePercent ?? 100)),
      reallocatedSectors: counts.reallocated,
      pendingSectors: counts.pending,
      uncorrectableErrors: Math.max(counts.uncorrectable, specs?.mediaErrors ?? 0),
      unsafeShutdowns: Math.max(counts.unsafeShutdowns, specs?.unsafeShutdowns ?? 0),
      avgDailyPowerOnHours: AVG_DAILY_POH
    };
    const report = computeWeibullRul(weibullInput);
    prob30 = report.failureProb30dPct;
    prob90 = report.failureProb90dPct;
    prob365 = report.failureProb365dPct;
  }

  // Incorporate health-score degradation penalty (smooth bounded risk lift)
  let healthPenalty = 0;
  if (params.healthScore !== null && Number.isFinite(params.healthScore)) {
    const deficit = Math.max(0, 100 - Math.min(100, params.healthScore));
    if (deficit > 0) {
      healthPenalty = Math.min(58, Math.pow(deficit / 100, 1.35) * 68);
    }
  }

  // Incorporate confirmed surface bad sectors when recorded in a scan
  let badPenalty = 0;
  if (params.badSectorCount !== null && params.badSectorCount > 0) {
    badPenalty = Math.min(40, 8 + Math.log1p(params.badSectorCount) * 7.5);
  }

  // Combine via noisy-OR probability union so combined risk stays calibrated in [0, 99.9]%
  const pWeibull = clampPct(prob90, 99.9) / 100;
  const pAux = clampPct(healthPenalty + badPenalty, 95) / 100;
  const compositePct = clampPct((1 - (1 - pWeibull) * (1 - pAux)) * 100, 99.9);

  return {
    counts,
    effectivePoh,
    effectiveTemp: effectiveTemp > 0 && effectiveTemp < 150 ? effectiveTemp : null,
    failureProb30dPct: Number(clampPct(prob30).toFixed(2)),
    failureProb90dPct: Number(clampPct(prob90).toFixed(2)),
    failureProb365dPct: Number(clampPct(prob365).toFixed(2)),
    compositeFailureProbPct: Number(compositePct.toFixed(2))
  };
}

function buildPrimaryDrivers(
  drive: DiskDrive,
  latestPoint: ForecastHistoryPoint | null,
  currentWeibull: WeibullRulReport | null
): ForecastPrimaryDriver[] {
  const drivers: ForecastPrimaryDriver[] = [];
  if (latestPoint) {
    if (latestPoint.pendingCount > 0) {
      drivers.push({
        id: 'pending',
        labelKo: '보류 섹터 (0xC5)',
        valueText: `${latestPoint.pendingCount.toLocaleString()}개`,
        severity: latestPoint.pendingCount >= 8 ? 'critical' : 'warning'
      });
    }
    if (latestPoint.reallocatedCount > 0) {
      drivers.push({
        id: 'reallocated',
        labelKo: '치환 섹터 (0x05)',
        valueText: `${latestPoint.reallocatedCount.toLocaleString()}개`,
        severity: latestPoint.reallocatedCount >= 16 ? 'critical' : 'warning'
      });
    }
    if (latestPoint.uncorrectableCount > 0) {
      drivers.push({
        id: 'uncorrectable',
        labelKo: '복구 불가 오류 (0xBB/C6)',
        valueText: `${latestPoint.uncorrectableCount.toLocaleString()}건`,
        severity: 'critical'
      });
    }
    if (latestPoint.badSectorCount !== null && latestPoint.badSectorCount > 0) {
      drivers.push({
        id: 'surface-bad',
        labelKo: '표면 배드섹터',
        valueText: `${latestPoint.badSectorCount.toLocaleString()}개`,
        severity: latestPoint.badSectorCount >= 5 ? 'critical' : 'warning'
      });
    }
    if (latestPoint.temperatureC !== null && latestPoint.temperatureC >= 48) {
      drivers.push({
        id: 'temp',
        labelKo: '작동 온도',
        valueText: `${Math.round(latestPoint.temperatureC)}°C`,
        severity: latestPoint.temperatureC >= 58 ? 'critical' : 'warning'
      });
    }
    if (latestPoint.healthScore !== null && latestPoint.healthScore < 85) {
      drivers.push({
        id: 'health',
        labelKo: '건강 점수 저하',
        valueText: `${Math.round(latestPoint.healthScore)}%`,
        severity: latestPoint.healthScore < 50 ? 'critical' : 'warning'
      });
    }
  }

  const pctUsed = drive.hardwareSpecs?.percentageUsed;
  if (typeof pctUsed === 'number' && pctUsed >= 50) {
    drivers.push({
      id: 'pct-used',
      labelKo: 'SSD 수명 소진율',
      valueText: `${pctUsed}%`,
      severity: pctUsed >= 85 ? 'critical' : 'warning'
    });
  }

  if (drivers.length === 0 && currentWeibull) {
    drivers.push({
      id: 'baseline',
      labelKo: '기본 열화 요인',
      valueText: currentWeibull.primaryRiskFactor,
      severity: currentWeibull.riskGradeCode >= 3 ? 'warning' : 'info'
    });
  }

  return drivers.slice(0, 4);
}

/**
 * Generates the complete predictive S.M.A.R.T. failure probability forecast
 * combining historical snapshots, scan records, OLS linear regression, and
 * Weibull conditional hazard curves. Never fabricates fake history.
 */
export function buildSmartFailureForecast(
  input: SmartFailureForecastInput
): SmartFailureForecastResult {
  const {
    drive,
    smartSnapshots = [],
    scanRecords = [],
    horizonDays = 90,
    includeLiveSnapshot = true,
    overrideWeibull,
    riskThresholds
  } = input;

  const activeThresholds = normalizeForecastRiskThresholds(riskThresholds);

  const weibullInput = extractWeibullInputFromDrive(drive);
  const currentWeibull =
    overrideWeibull !== undefined
      ? overrideWeibull
      : weibullInput
      ? computeWeibullRul(weibullInput)
      : null;

  const driveScans = scanRecords
    .filter(rec => matchesDriveRecord(rec, drive))
    .sort((a, b) => a.timestamp - b.timestamp);

  const driveSnaps = smartSnapshots
    .filter(snap => matchesDriveRecord(snap, drive))
    .sort((a, b) => a.timestamp - b.timestamp);

  const hasLiveSignals =
    drive.smartAttributes.length > 0 ||
    drive.healthScore !== null ||
    drive.powerOnHours !== null ||
    (drive.hardwareSpecs?.percentageUsed !== null && drive.hardwareSpecs?.percentageUsed !== undefined);

  const rawMerged: Array<{
    key: string;
    timestamp: number;
    shortDate: string;
    fullDate: string;
    sourceKind: 'scan' | 'snapshot' | 'live';
    healthScore: number | null;
    temperatureC: number | null;
    powerOnHours: number | null;
    badSectorCount: number | null;
    attrs: DriveSmartAttribute[];
  }> = [];

  for (const rec of driveScans) {
    rawMerged.push({
      key: `scan-${rec.id}`,
      timestamp: rec.timestamp,
      shortDate: formatShortDate(rec.timestamp),
      fullDate: rec.date || new Date(rec.timestamp).toLocaleString('ko-KR'),
      sourceKind: 'scan',
      healthScore: rec.healthScore,
      temperatureC: null,
      powerOnHours: null,
      badSectorCount: rec.badCount,
      attrs: Array.isArray(rec.smartSnapshot) ? rec.smartSnapshot : []
    });
  }

  for (const snap of driveSnaps) {
    const nearScan = driveScans.some(
      rec => Math.abs(rec.timestamp - snap.timestamp) < 45_000
    );
    if (nearScan && snap.source === 'auto-poll') continue;
    rawMerged.push({
      key: `snap-${snap.id}`,
      timestamp: snap.timestamp,
      shortDate: formatShortDate(snap.timestamp),
      fullDate: new Date(snap.timestamp).toLocaleString('ko-KR'),
      sourceKind: 'snapshot',
      healthScore: snap.healthScore,
      temperatureC: snap.temperatureC,
      powerOnHours: snap.powerOnHours,
      badSectorCount: null,
      attrs: Array.isArray(snap.smartAttributes) ? snap.smartAttributes : []
    });
  }

  rawMerged.sort((a, b) => a.timestamp - b.timestamp);

  const referenceTimestamp =
    input.nowMs ??
    (rawMerged.length > 0 ? Math.max(Date.now(), rawMerged[rawMerged.length - 1].timestamp) : Date.now());

  if (includeLiveSignals(includeLiveSnapshot, hasLiveSignals)) {
    const last = rawMerged[rawMerged.length - 1];
    const shouldAppendLive = !last || referenceTimestamp - last.timestamp >= 60_000;
    if (shouldAppendLive) {
      rawMerged.push({
        key: `live-${drive.id}`,
        timestamp: referenceTimestamp,
        shortDate: 'Live',
        fullDate: '현재 실시간 S.M.A.R.T. 측정값',
        sourceKind: 'live',
        healthScore: drive.healthScore,
        temperatureC: drive.temperatureC,
        powerOnHours: drive.powerOnHours,
        badSectorCount: null,
        attrs: drive.smartAttributes
      });
    }
  }

  const historyPoints: ForecastHistoryPoint[] = rawMerged.map(item => {
    const risk = computePointFailureRisk({
      drive,
      attrs: item.attrs,
      healthScore: item.healthScore,
      temperatureC: item.temperatureC,
      powerOnHours: item.powerOnHours,
      badSectorCount: item.badSectorCount
    });
    return {
      key: item.key,
      timestamp: item.timestamp,
      dayOffsetFromNow: (item.timestamp - referenceTimestamp) / 86_400_000,
      shortDate: item.shortDate,
      fullDate: item.fullDate,
      sourceKind: item.sourceKind,
      healthScore: item.healthScore,
      temperatureC: risk.effectiveTemp,
      powerOnHours: risk.effectivePoh || null,
      badSectorCount: item.badSectorCount,
      reallocatedCount: risk.counts.reallocated,
      pendingCount: risk.counts.pending,
      uncorrectableCount: risk.counts.uncorrectable,
      failureProb30dPct: risk.failureProb30dPct,
      failureProb90dPct: risk.failureProb90dPct,
      failureProb365dPct: risk.failureProb365dPct,
      compositeFailureProbPct: risk.compositeFailureProbPct
    };
  });

  // Build Weibull conditional baseline curve from t=0 to t=+horizonDays
  const weibullBaselineCurve: ForecastCurvePoint[] = [];
  const basePoh = Math.max(
    0,
    drive.powerOnHours ?? drive.hardwareSpecs?.powerOnHours ?? historyPoints[historyPoints.length - 1]?.powerOnHours ?? 0
  );
  const latestPoint = historyPoints[historyPoints.length - 1] ?? null;

  if (currentWeibull) {
    const steps = 16;
    const baseOffset = latestPoint
      ? Math.max(0, latestPoint.compositeFailureProbPct - latestPoint.failureProb90dPct)
      : 0;
    for (let i = 0; i <= steps; i++) {
      const day = (horizonDays * i) / steps;
      const condPct = weibullConditionalPct(
        basePoh,
        day * AVG_DAILY_POH,
        currentWeibull.weibullShapeBeta,
        currentWeibull.weibullScaleEtaHours
      );
      // Anchor smoothly to current composite probability using noisy-OR
      const anchoredPct = clampPct(
        (1 - (1 - condPct / 100) * (1 - baseOffset / 100)) * 100,
        99.9
      );
      weibullBaselineCurve.push({
        dayOffsetFromNow: day,
        timestamp: referenceTimestamp + day * 86_400_000,
        probabilityPct: Number(anchoredPct.toFixed(2))
      });
    }
  }

  // Fit OLS regression over historical failure probability points
  const olsInputs: SmartHistoryPointInput[] = historyPoints.map(pt => ({
    timestampSec: pt.timestamp / 1000,
    value: pt.compositeFailureProbPct
  }));

  const regressionReport =
    olsInputs.length >= 2
      ? projectSmartDegradationTrend(
          olsInputs,
          activeThresholds.warningPct,
          activeThresholds.criticalPct,
          false
        )
      : null;

  const hasSufficientTrendData = Boolean(
    regressionReport &&
      regressionReport.validPointCount >= 2 &&
      regressionReport.observationSpanDays >= 1 / 24
  );

  // Compute residual standard error & prediction interval geometry
  const regressionPoints: ForecastCurvePoint[] = [];
  let residualStdErrorPct = 0;
  let hasConfidenceBand = false;

  if (hasSufficientTrendData && regressionReport) {
    const minDay = historyPoints[0].dayOffsetFromNow;
    const xs = historyPoints.map(pt => pt.dayOffsetFromNow - minDay);
    const ys = historyPoints.map(pt => pt.compositeFailureProbPct);
    const n = xs.length;
    const meanX = xs.reduce((a, b) => a + b, 0) / n;
    const sxx = xs.reduce((sum, x) => sum + (x - meanX) * (x - meanX), 0);

    const sse = xs.reduce((sum, x, idx) => {
      const pred = regressionReport.interceptValue + regressionReport.slopePerDay * x;
      const err = ys[idx] - pred;
      return sum + err * err;
    }, 0);

    if (n >= 3 && sxx > 1e-12) {
      residualStdErrorPct = Math.sqrt(sse / (n - 2));
      hasConfidenceBand = true;
    } else if (n === 2) {
      // Floor uncertainty modestly when only 2 observations exist
      residualStdErrorPct = 0;
    }

    const tCrit = studentTCritical95(Math.max(1, n - 2));
    const buildCurvePoint = (dayOffsetFromNow: number): ForecastCurvePoint => {
      const x = dayOffsetFromNow - minDay;
      const rawPred = regressionReport.interceptValue + regressionReport.slopePerDay * x;
      const probabilityPct = Number(clampPct(rawPred, 99.9).toFixed(2));
      const pt: ForecastCurvePoint = {
        dayOffsetFromNow,
        timestamp: referenceTimestamp + dayOffsetFromNow * 86_400_000,
        probabilityPct
      };
      if (hasConfidenceBand) {
        const leverage = Math.sqrt(1 + 1 / n + (x - meanX) * (x - meanX) / sxx);
        const minBand = Math.max(0.8, residualStdErrorPct);
        const halfWidth = tCrit * minBand * leverage;
        pt.lower95Pct = Number(clampPct(rawPred - halfWidth, 99.9).toFixed(2));
        pt.upper95Pct = Number(clampPct(rawPred + halfWidth, 99.9).toFixed(2));
      }
      return pt;
    };

    // Historical span points (evenly sampled + actual first/last)
    const histSteps = Math.max(1, Math.min(12, Math.ceil(Math.abs(minDay) / 2)));
    for (let i = 0; i < histSteps; i++) {
      const d = minDay + ((0 - minDay) * i) / histSteps;
      regressionPoints.push(buildCurvePoint(d));
    }
    regressionPoints.push(buildCurvePoint(0));

    // Forward forecast span points
    const fwdSteps = 14;
    for (let i = 1; i <= fwdSteps; i++) {
      const d = (horizonDays * i) / fwdSteps;
      regressionPoints.push(buildCurvePoint(d));
    }
  }

  const evalRegressionAt = (daysAhead: number): number | null => {
    if (!hasSufficientTrendData || !regressionReport) return null;
    const val = regressionReport.latestValue + regressionReport.slopePerDay * daysAhead;
    return Number(clampPct(val, 99.9).toFixed(2));
  };

  const evalWeibullAt = (daysAhead: number): number | null => {
    if (!currentWeibull) return null;
    const baseOffset = latestPoint
      ? Math.max(0, latestPoint.compositeFailureProbPct - latestPoint.failureProb90dPct)
      : 0;
    const cond = weibullConditionalPct(
      basePoh,
      daysAhead * AVG_DAILY_POH,
      currentWeibull.weibullShapeBeta,
      currentWeibull.weibullScaleEtaHours
    );
    return Number(clampPct((1 - (1 - cond / 100) * (1 - baseOffset / 100)) * 100, 99.9).toFixed(2));
  };

  const modelMode: SmartFailureForecastResult['modelMode'] = hasSufficientTrendData
    ? 'hybrid_regression'
    : currentWeibull || historyPoints.length > 0
    ? 'weibull_baseline'
    : 'insufficient_data';

  const pickForecast = (daysAhead: number): number | null => {
    const reg = evalRegressionAt(daysAhead);
    const wb = evalWeibullAt(daysAhead);
    if (reg !== null && wb !== null) {
      // Blend toward conservative higher-risk signal only when regression is significant,
      // otherwise gently weight Weibull baseline with historical trend
      if (regressionReport?.isStatisticallySignificant) {
        return Number(clampPct(0.65 * reg + 0.35 * wb, 99.9).toFixed(2));
      }
      return Number(clampPct(0.45 * reg + 0.55 * wb, 99.9).toFixed(2));
    }
    return reg ?? wb;
  };

  const forecast30dPct = pickForecast(30);
  const forecast90dPct = pickForecast(90);
  const forecast180dPct = pickForecast(180);
  const forecast365dPct = pickForecast(365);
  const horizonForecastPct = pickForecast(horizonDays);
  const weibullHorizonPct = evalWeibullAt(horizonDays);
  const regressionHorizonPct = evalRegressionAt(horizonDays);

  const currentProbPct =
    latestPoint?.compositeFailureProbPct ?? currentWeibull?.failureProb90dPct ?? null;

  const daysToWarning20 =
    regressionReport && regressionReport.projectedDaysToWarning >= 0
      ? Math.round(regressionReport.projectedDaysToWarning)
      : null;
  const daysToCritical50 =
    regressionReport && regressionReport.projectedDaysToCritical >= 0
      ? Math.round(regressionReport.projectedDaysToCritical)
      : null;

  let riskLevel: SmartFailureForecastResult['riskLevel'] = 'unavailable';
  if (modelMode !== 'insufficient_data') {
    const refPct = Math.max(currentProbPct ?? 0, forecast90dPct ?? 0);
    if (
      refPct >= activeThresholds.criticalPct ||
      (daysToCritical50 !== null && daysToCritical50 <= activeThresholds.criticalEtaDays) ||
      (currentWeibull?.riskGradeCode ?? 0) >= 4
    ) {
      riskLevel = 'critical';
    } else if (
      refPct >= activeThresholds.warningPct ||
      (daysToWarning20 !== null && daysToWarning20 <= activeThresholds.warningEtaDays) ||
      (currentWeibull?.riskGradeCode ?? 0) >= 3
    ) {
      riskLevel = 'elevated';
    } else if (
      refPct >= activeThresholds.watchPct ||
      (regressionReport?.trendDirection === 1 &&
        (regressionReport.slopePerDay ?? 0) > activeThresholds.slopeWatchPctPerDay) ||
      (currentWeibull?.riskGradeCode ?? 0) >= 2
    ) {
      riskLevel = 'watch';
    } else {
      riskLevel = 'nominal';
    }
  }

  return {
    horizonDays,
    referenceTimestamp,
    modelMode,
    riskLevel,
    historyPoints,
    regressionPoints,
    weibullBaselineCurve,
    regressionReport,
    currentWeibull,
    hasSufficientTrendData,
    hasConfidenceBand,
    residualStdErrorPct: Number(residualStdErrorPct.toFixed(2)),
    observationSpanDays: regressionReport?.observationSpanDays ?? 0,
    slopePctPerDay: hasSufficientTrendData && regressionReport ? Number(regressionReport.slopePerDay.toFixed(3)) : null,
    rSquared: hasSufficientTrendData && regressionReport ? Number(regressionReport.rSquared.toFixed(3)) : null,
    currentProbPct,
    forecast30dPct,
    forecast90dPct,
    forecast180dPct,
    forecast365dPct,
    horizonForecastPct,
    weibullHorizonPct,
    regressionHorizonPct,
    daysToWarning20,
    daysToCritical50,
    thresholds: activeThresholds,
    primaryDrivers: buildPrimaryDrivers(drive, latestPoint, currentWeibull)
  };
}

function includeLiveSignals(includeLive: boolean, hasLive: boolean): boolean {
  return includeLive && hasLive;
}

export interface ForecastReportSummary {
  modelMode: SmartFailureForecastResult['modelMode'];
  riskLevel: SmartFailureForecastResult['riskLevel'];
  historyCount: number;
  observationSpanDays: number;
  currentProbPct: number | null;
  forecast30dPct: number | null;
  forecast90dPct: number | null;
  forecast365dPct: number | null;
  slopePctPerDay: number | null;
  rSquared: number | null;
  daysToWarning20: number | null;
  daysToCritical50: number | null;
  thresholds: ForecastRiskThresholds;
  primaryDrivers: ForecastPrimaryDriver[];
}

/**
 * Builds a deterministic predictive failure probability summary strictly from
 * a SavedScanRecord plus any matching historical snapshots/scans belonging to the
 * same physical drive. Returns null when no real telemetry exists.
 */
export function buildForecastSummaryFromScanRecord(
  record: SavedScanRecord,
  smartSnapshots: SmartHistorySnapshot[] = [],
  scanRecords: SavedScanRecord[] = [],
  riskThresholds?: Partial<ForecastRiskThresholds>
): ForecastReportSummary | null {
  const attrs = Array.isArray(record.smartSnapshot) ? record.smartSnapshot : [];
  const tempAttr = attrs.find(a => a.id === 0xc2 || a.id === 0xbe);
  const pohAttr = attrs.find(a => a.id === 0x09);
  const tempRaw = tempAttr ? parseRawCounter(tempAttr.raw) : 0;
  const pohRaw = pohAttr ? parseRawCounter(pohAttr.raw) : 0;

  const syntheticDrive: DiskDrive = {
    id: record.driveId,
    name: record.driveModel,
    model: record.driveModel,
    serialNumber: record.driveSerial,
    firmware: '',
    type: /nvme/i.test(record.driveModel) ? 'NVMe' : /ssd/i.test(record.driveModel) ? 'SSD' : 'HDD',
    capacityGb: record.driveCapacityGb > 0 ? record.driveCapacityGb : null,
    totalSectors: 0,
    interface: 'SATA/NVMe',
    healthScore: record.healthScore,
    temperatureC: tempRaw > 0 && tempRaw < 120 ? tempRaw : null,
    powerOnHours: pohRaw > 0 ? pohRaw : null,
    smartAttributes: attrs
  };

  // Return null strictly when neither the record nor matching history contains real telemetry
  const recordHasTelemetry =
    attrs.length > 0 || record.healthScore !== null || record.badCount > 0;
  if (!recordHasTelemetry && smartSnapshots.length === 0 && scanRecords.length === 0) {
    return null;
  }

  // Ensure the target scan record itself is included once in the history timeline
  const mergedScans = recordHasTelemetry
    ? scanRecords.some(r => r.id === record.id)
      ? scanRecords
      : [...scanRecords, record]
    : scanRecords.filter(r => r.id !== record.id);

  const forecast = buildSmartFailureForecast({
    drive: syntheticDrive,
    smartSnapshots,
    scanRecords: mergedScans,
    horizonDays: 90,
    includeLiveSnapshot: false,
    nowMs: record.timestamp,
    riskThresholds
  });

  if (forecast.modelMode === 'insufficient_data') {
    return null;
  }

  return {
    modelMode: forecast.modelMode,
    riskLevel: forecast.riskLevel,
    historyCount: forecast.historyPoints.length,
    observationSpanDays: Number(forecast.observationSpanDays.toFixed(1)),
    currentProbPct: forecast.currentProbPct,
    forecast30dPct: forecast.forecast30dPct,
    forecast90dPct: forecast.forecast90dPct,
    forecast365dPct: forecast.forecast365dPct,
    slopePctPerDay: forecast.slopePctPerDay,
    rSquared: forecast.rSquared,
    daysToWarning20: forecast.daysToWarning20,
    daysToCritical50: forecast.daysToCritical50,
    thresholds: forecast.thresholds,
    primaryDrivers: forecast.primaryDrivers
  };
}

