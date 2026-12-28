import React, { useMemo, useState } from 'react';
import { AppLocale, DiskDrive, ScanTelemetry } from '../types';
import {
  DriveVerdictActionId,
  evaluateDriveActionVerdict
} from '../utils/driveVerdict';
import { DriveLifespanPrediction } from '../utils/predictiveAnalyticsBridge';
import { formatFriendlyDiskLabel } from '../utils/recoveryDisplayLabels';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench
} from 'lucide-react';

export interface DriveActionVerdictCardProps {
  drive?: DiskDrive | null;
  telemetry: Pick<
    ScanTelemetry,
    | 'status'
    | 'badCount'
    | 'criticalCount'
    | 'slowCount'
    | 'scannedPercentage'
    | 'crcMismatchCount'
  >;
  calculatedHealth: number | null;
  temperatureC: number | null;
  lifespanSummary?: DriveLifespanPrediction | null;
  locale: AppLocale;
  onAction: (actionId: DriveVerdictActionId) => void;
}

export const DriveActionVerdictCard: React.FC<DriveActionVerdictCardProps> = React.memo(({
  drive,
  telemetry,
  calculatedHealth,
  temperatureC,
  lifespanSummary,
  locale,
  onAction
}) => {
  const en = locale === 'en';
  const [stepsExpanded, setStepsExpanded] = useState<boolean>(false);

  const verdict = useMemo(
    () =>
      evaluateDriveActionVerdict({
        drive,
        telemetry,
        calculatedHealth,
        temperatureC,
        lifespanSummary,
        locale
      }),
    [drive, telemetry, calculatedHealth, temperatureC, lifespanSummary, locale]
  );

  const friendlyDisk = useMemo(
    () => (drive ? formatFriendlyDiskLabel({ drive, en }) : null),
    [drive, en]
  );

  const isCritical = verdict.severity === 'critical';
  const isWarning = verdict.severity === 'warning';
  const isHealthy = verdict.severity === 'healthy';
  const isScanning = verdict.severity === 'scanning';

  const containerStyle = isCritical
    ? 'border-red-300 dark:border-red-800/80 bg-red-50/70 dark:bg-red-950/25'
    : isWarning
    ? 'border-amber-300 dark:border-amber-800/80 bg-amber-50/60 dark:bg-amber-950/20'
    : isHealthy
    ? 'border-emerald-300 dark:border-emerald-800/80 bg-emerald-50/60 dark:bg-emerald-950/20'
    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]';

  const tagStyle = isCritical
    ? 'text-red-700 dark:text-red-300'
    : isWarning
    ? 'text-amber-700 dark:text-amber-300'
    : isHealthy
    ? 'text-emerald-700 dark:text-emerald-300'
    : isScanning
    ? 'text-blue-600 dark:text-blue-400'
    : 'text-slate-500 dark:text-slate-400';

  const primaryBtnStyle = isCritical
    ? 'bg-red-600 hover:bg-red-500 text-white'
    : isWarning
    ? 'bg-amber-600 hover:bg-amber-500 text-white'
    : 'bg-blue-600 hover:bg-blue-500 text-white';

  const renderIcon = () => {
    if (isCritical) return <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />;
    if (isWarning) return <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />;
    if (isHealthy) return <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
    if (isScanning) return <Clock className="w-5 h-5 text-blue-500 shrink-0" />;
    return <ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />;
  };

  const renderActionIcon = (actionId: DriveVerdictActionId) => {
    if (actionId === 'start_quick_scan' || actionId === 'start_full_scan' || actionId === 'resume_scan') {
      return <Play className="w-3.5 h-3.5 fill-current shrink-0" />;
    }
    if (actionId === 'open_recovery_wizard' || actionId === 'open_remap') {
      return <Wrench className="w-3.5 h-3.5 shrink-0" />;
    }
    return <Sparkles className="w-3.5 h-3.5 shrink-0" />;
  };

  const showExpandedSteps = isCritical || stepsExpanded;

  return (
    <section
      aria-label={en ? 'Drive health verdict and recommended next step' : '디스크 상태 판정 및 권장 다음 단계'}
      className={`rounded-lg border px-3.5 py-2.5 transition-colors ${containerStyle}`}
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="mt-0.5">{renderIcon()}</div>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className={`text-[11px] font-bold uppercase tracking-wide ${tagStyle}`}>
                {verdict.statusTag}
              </span>
              {drive && (
                <>
                  {friendlyDisk && (
                    <>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                      <span
                        title={friendlyDisk.detail}
                        className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[260px]"
                      >
                        {friendlyDisk.displayName}
                      </span>
                    </>
                  )}
                  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {en ? 'Est. Lifespan' : '예상 수명'}: <strong className="text-slate-800 dark:text-slate-200">{verdict.lifespanLabel}</strong>
                  </span>
                  {calculatedHealth !== null && (
                    <>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {en ? 'Health' : '건강도'}: <strong className="text-slate-800 dark:text-slate-200">{calculatedHealth}%</strong>
                      </span>
                    </>
                  )}
                  {temperatureC !== null && (
                    <>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {temperatureC.toFixed(0)}°C
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-snug">
              {verdict.headline}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {verdict.summary}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {verdict.primaryAction && (
            <button
              type="button"
              onClick={() => onAction(verdict.primaryAction!.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold shadow-xs transition-colors cursor-pointer whitespace-nowrap ${primaryBtnStyle}`}
            >
              {renderActionIcon(verdict.primaryAction.id)}
              <span>{verdict.primaryAction.label}</span>
            </button>
          )}

          {verdict.secondaryAction && (
            <button
              type="button"
              onClick={() => onAction(verdict.secondaryAction!.id)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{verdict.secondaryAction.label}</span>
            </button>
          )}

          {!isCritical && verdict.nextSteps.length > 0 && (
            <button
              type="button"
              onClick={() => setStepsExpanded(prev => !prev)}
              aria-expanded={showExpandedSteps}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>{en ? 'Next steps' : '조치 안내'}</span>
              {showExpandedSteps ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {showExpandedSteps && (verdict.reasons.length > 0 || verdict.nextSteps.length > 0) && (
        <div className="mt-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80 grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-slate-700 dark:text-slate-300">
          {verdict.nextSteps.length > 0 && (
            <ul className="space-y-0.5">
              {verdict.nextSteps.map((step, idx) => (
                <li key={idx} className="leading-relaxed">
                  {step}
                </li>
              ))}
            </ul>
          )}
          {verdict.reasons.length > 1 && (
            <ul className="space-y-0.5 text-slate-600 dark:text-slate-400">
              {verdict.reasons.slice(1, 4).map((reason, idx) => (
                <li key={idx} className="leading-relaxed">
                  • {reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
});

DriveActionVerdictCard.displayName = 'DriveActionVerdictCard';
