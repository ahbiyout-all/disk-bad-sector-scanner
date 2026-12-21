import React, { useEffect, useState } from 'react';
import { RotateCcw, TrendingUp } from 'lucide-react';
import {
  DEFAULT_FORECAST_RISK_THRESHOLDS,
  FORECAST_THRESHOLD_PRESETS,
  ForecastRiskThresholds,
  ForecastThresholdPresetKey,
  matchForecastThresholdPreset,
  validateForecastRiskThresholds
} from '../../utils/smartFailureForecast';
import { ModalNoticeBanner } from '../shared/ModalNoticeBanner';

export interface ForecastRiskThresholdCardProps {
  thresholds: ForecastRiskThresholds;
  onChange: (next: ForecastRiskThresholds) => void;
}

type DraftFields = Record<keyof ForecastRiskThresholds, string>;

function toDraft(t: ForecastRiskThresholds): DraftFields {
  return {
    watchPct: String(t.watchPct),
    warningPct: String(t.warningPct),
    criticalPct: String(t.criticalPct),
    slopeWatchPctPerDay: String(t.slopeWatchPctPerDay),
    warningEtaDays: String(t.warningEtaDays),
    criticalEtaDays: String(t.criticalEtaDays)
  };
}

export const ForecastRiskThresholdCard: React.FC<ForecastRiskThresholdCardProps> = ({
  thresholds,
  onChange
}) => {
  const [draft, setDraft] = useState<DraftFields>(() => toDraft(thresholds));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedFlag, setSavedFlag] = useState<boolean>(false);

  useEffect(() => {
    setDraft(toDraft(thresholds));
  }, [thresholds]);

  const activePreset = matchForecastThresholdPreset(thresholds);

  const handleApplyPreset = (presetKey: ForecastThresholdPresetKey) => {
    const next = { ...FORECAST_THRESHOLD_PRESETS[presetKey].thresholds };
    setErrorMsg(null);
    setDraft(toDraft(next));
    onChange(next);
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 1600);
  };

  const handleReset = () => {
    const next = { ...DEFAULT_FORECAST_RISK_THRESHOLDS };
    setErrorMsg(null);
    setDraft(toDraft(next));
    onChange(next);
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 1600);
  };

  const handleFieldChange = (field: keyof ForecastRiskThresholds, value: string) => {
    const nextDraft = { ...draft, [field]: value };
    setDraft(nextDraft);

    const candidate: ForecastRiskThresholds = {
      watchPct: Number(nextDraft.watchPct),
      warningPct: Number(nextDraft.warningPct),
      criticalPct: Number(nextDraft.criticalPct),
      slopeWatchPctPerDay: Number(nextDraft.slopeWatchPctPerDay),
      warningEtaDays: Number(nextDraft.warningEtaDays),
      criticalEtaDays: Number(nextDraft.criticalEtaDays)
    };

    const err = validateForecastRiskThresholds(candidate);
    if (err) {
      setErrorMsg(err);
      return;
    }

    setErrorMsg(null);
    onChange(candidate);
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 1600);
  };

  return (
    <section
      className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3.5"
      aria-label="예측 고장 확률 자동 경보 임계치 설정"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
        <div className="space-y-0.5">
          <h4 className="font-bold text-xs text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            <span>예측 고장 확률 자동 위험 임계치 (Failure Forecast Risk Rules)</span>
            {activePreset === 'custom' && (
              <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                · 사용자 맞춤
              </span>
            )}
          </h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            여기서 지정한 확률·기울기·도달일(ETA) 기준은 예측 차트 보조선, 플릿 고위험 필터 및 PDF/CSV/HTML 보고서 판정에 즉시 반영됩니다.
          </p>
        </div>

        <button
          type="button"
          onClick={handleReset}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          <span>기본값 복원</span>
        </button>
      </div>

      {/* Presets */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {(['strict', 'balanced', 'relaxed'] as const).map(key => {
          const preset = FORECAST_THRESHOLD_PRESETS[key];
          const isActive = activePreset === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => handleApplyPreset(key)}
              aria-pressed={isActive}
              className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                isActive
                  ? 'border-blue-500 bg-blue-50/80 dark:bg-blue-950/35 text-blue-900 dark:text-blue-100'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
                <span>{preset.labelKo}</span>
                <span className="font-mono tabular-nums text-[10px] opacity-80">
                  {preset.thresholds.warningPct}% / {preset.thresholds.criticalPct}%
                </span>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {preset.descriptionKo}
              </p>
            </button>
          );
        })}
      </div>

      {/* Numeric Threshold Inputs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            관찰 임계치 (%)
          </span>
          <input
            type="number"
            min={1}
            max={40}
            step={0.5}
            value={draft.watchPct}
            onChange={e => handleFieldChange('watchPct', e.target.value)}
            aria-label="예측 관찰 임계치 퍼센트"
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-amber-700 dark:text-amber-400">
            주의(경고) 임계치 (%)
          </span>
          <input
            type="number"
            min={2}
            max={85}
            step={1}
            value={draft.warningPct}
            onChange={e => handleFieldChange('warningPct', e.target.value)}
            aria-label="예측 주의 임계치 퍼센트"
            className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700/80 bg-white dark:bg-slate-900 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-red-700 dark:text-red-400">
            치명적 위험 임계치 (%)
          </span>
          <input
            type="number"
            min={5}
            max={99}
            step={1}
            value={draft.criticalPct}
            onChange={e => handleFieldChange('criticalPct', e.target.value)}
            aria-label="예측 위험 임계치 퍼센트"
            className="w-full px-2.5 py-1.5 rounded-lg border border-red-300 dark:border-red-700/80 bg-white dark:bg-slate-900 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-red-500"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            기울기 경보 (%/일)
          </span>
          <input
            type="number"
            min={0.01}
            max={5}
            step={0.01}
            value={draft.slopeWatchPctPerDay}
            onChange={e => handleFieldChange('slopeWatchPctPerDay', e.target.value)}
            aria-label="회귀 기울기 경보 기준"
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            주의 도달 ETA (일)
          </span>
          <input
            type="number"
            min={7}
            max={365}
            step={1}
            value={draft.warningEtaDays}
            onChange={e => handleFieldChange('warningEtaDays', e.target.value)}
            aria-label="주의 임계치 도달 예상 일수 기준"
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            위험 도달 ETA (일)
          </span>
          <input
            type="number"
            min={3}
            max={180}
            step={1}
            value={draft.criticalEtaDays}
            onChange={e => handleFieldChange('criticalEtaDays', e.target.value)}
            aria-label="위험 임계치 도달 예상 일수 기준"
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </label>
      </div>

      {errorMsg && (
        <ModalNoticeBanner
          tone="danger"
          title="임계치 범위 오류 (이전 유효 설정이 유지됩니다)"
          description={errorMsg}
        />
      )}
      {!errorMsg && savedFlag && (
        <ModalNoticeBanner
          tone="success"
          title="예측 고장 확률 임계치가 저장되어 차트·플릿·보고서에 반영되었습니다."
        />
      )}
    </section>
  );
};
