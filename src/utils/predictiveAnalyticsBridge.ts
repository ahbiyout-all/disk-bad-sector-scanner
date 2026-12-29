/**
 * @file predictiveAnalyticsBridge.ts
 * @brief OLS Linear Trend Projection Bridge for real accumulated S.M.A.R.T. history.
 *        Hardcoded Weibull RUL and Arrhenius wear-stress estimators have been removed.
 * @license Apache-2.0
 */

import { isTauriDesktopRuntime } from './nativeDriveEngine';

export interface SmartHistoryPointInput {
  timestampSec: number;
  value: number;
}

export interface SmartTrendProjectionReport {
  engineSource: 'native-cpp-dll' | 'rust-parity-fallback' | 'ts-parity';
  validPointCount: number;
  trendDirection: 0 | 1 | 2; // 0=Stable, 1=Degrading, 2=Improving
  isStatisticallySignificant: boolean;
  observationSpanDays: number;
  latestValue: number;
  slopePerDay: number;
  interceptValue: number;
  rSquared: number;
  projectedValue30d: number;
  projectedDaysToWarning: number;  // -1 if not trending toward warning, 0 if already breached
  projectedDaysToCritical: number; // -1 if not trending toward critical, 0 if already breached
}

function clamp(val: number, lo: number, hi: number): number {
  if (!Number.isFinite(val)) return lo;
  return Math.min(hi, Math.max(lo, val));
}

export function projectSmartDegradationTrend(
  points: SmartHistoryPointInput[],
  warningThreshold: number,
  criticalThreshold: number,
  lowerIsWorse: boolean
): SmartTrendProjectionReport {
  const finitePts = points.filter(p => Number.isFinite(p.timestampSec) && Number.isFinite(p.value));
  if (finitePts.length === 0) {
    return {
      engineSource: 'ts-parity',
      validPointCount: 0,
      trendDirection: 0,
      isStatisticallySignificant: false,
      observationSpanDays: 0,
      latestValue: 0,
      slopePerDay: 0,
      interceptValue: 0,
      rSquared: 0,
      projectedValue30d: 0,
      projectedDaysToWarning: -1,
      projectedDaysToCritical: -1
    };
  }

  let minTs = finitePts[0].timestampSec;
  let maxTs = finitePts[0].timestampSec;
  let latestTs = finitePts[0].timestampSec;
  let latestValue = finitePts[0].value;
  for (const p of finitePts) {
    if (p.timestampSec < minTs) minTs = p.timestampSec;
    if (p.timestampSec > maxTs) maxTs = p.timestampSec;
    if (p.timestampSec >= latestTs) {
      latestTs = p.timestampSec;
      latestValue = p.value;
    }
  }

  const observationSpanDays = Math.max(0, (maxTs - minTs) / 86400);
  // Require at least 1 hour of observation span to prevent huge daily slope extrapolation from sub-minute samples
  if (finitePts.length < 2 || maxTs === minTs || observationSpanDays < 1 / 24) {
    return {
      engineSource: 'ts-parity',
      validPointCount: finitePts.length,
      trendDirection: 0,
      isStatisticallySignificant: false,
      observationSpanDays,
      latestValue,
      slopePerDay: 0,
      interceptValue: latestValue,
      rSquared: 0,
      projectedValue30d: latestValue,
      projectedDaysToWarning: -1,
      projectedDaysToCritical: -1
    };
  }

  let meanX = 0;
  let meanY = 0;
  for (const p of finitePts) {
    meanX += (p.timestampSec - minTs) / 86400;
    meanY += p.value;
  }
  meanX /= finitePts.length;
  meanY /= finitePts.length;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of finitePts) {
    const dx = (p.timestampSec - minTs) / 86400 - meanX;
    const dy = p.value - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  const slopePerDay = sxx > 1e-12 ? sxy / sxx : 0;
  const interceptValue = meanY - slopePerDay * meanX;
  const rSquared = sxx > 1e-12 && syy > 1e-12 ? clamp((sxy * sxy) / (sxx * syy), 0, 1) : 0;
  const projectedValue30d = latestValue + slopePerDay * 30;

  const eps = 1e-6;
  let trendDirection: 0 | 1 | 2 = 0;
  if (lowerIsWorse) {
    if (slopePerDay < -eps) trendDirection = 1;
    else if (slopePerDay > eps) trendDirection = 2;
  } else {
    if (slopePerDay > eps) trendDirection = 1;
    else if (slopePerDay < -eps) trendDirection = 2;
  }

  const computeDaysTo = (threshold: number): number => {
    if (!Number.isFinite(threshold) || threshold < 0) return -1;
    if (lowerIsWorse) {
      if (latestValue <= threshold) return 0;
      if (slopePerDay >= -eps) return -1;
      return Math.min(36500, (latestValue - threshold) / -slopePerDay);
    }
    if (latestValue >= threshold) return 0;
    if (slopePerDay <= eps) return -1;
    return Math.min(36500, (threshold - latestValue) / slopePerDay);
  };

  return {
    engineSource: 'ts-parity',
    validPointCount: finitePts.length,
    trendDirection,
    isStatisticallySignificant: finitePts.length >= 3 && rSquared >= 0.35 && Math.abs(slopePerDay) > eps,
    observationSpanDays,
    latestValue,
    slopePerDay,
    interceptValue,
    rSquared,
    projectedValue30d,
    projectedDaysToWarning: computeDaysTo(warningThreshold),
    projectedDaysToCritical: computeDaysTo(criticalThreshold)
  };
}

export async function runSmartTrendProjection(
  points: SmartHistoryPointInput[],
  warningThreshold: number,
  criticalThreshold: number,
  lowerIsWorse: boolean
): Promise<SmartTrendProjectionReport> {
  if (isTauriDesktopRuntime()) {
    try {
      const invoke = (window as any).__TAURI__.core.invoke;
      return (await invoke('project_smart_degradation_trend', {
        points,
        warningThreshold,
        criticalThreshold,
        lowerIsWorse
      })) as SmartTrendProjectionReport;
    } catch {
      // Fallback to TypeScript parity
    }
  }
  return projectSmartDegradationTrend(points, warningThreshold, criticalThreshold, lowerIsWorse);
}
