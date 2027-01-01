import React from 'react';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import type { WizardResizeDirection } from '../../hooks/useWizardWindowLayout';

export interface WizardResizeHandlesProps {
  en: boolean;
  onStartResize: (direction: WizardResizeDirection, e: React.MouseEvent<HTMLDivElement>) => void;
}

export const WizardResizeHandles: React.FC<WizardResizeHandlesProps> = ({ en, onStartResize }) => (
  <>
    <div
      onMouseDown={e => onStartResize('n', e)}
      className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize z-30 hover:bg-blue-500/30"
      title={en ? 'Drag to resize height' : '드래그하여 창 높이 조절'}
    />
    <div
      onMouseDown={e => onStartResize('s', e)}
      className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize z-30 hover:bg-blue-500/30"
      title={en ? 'Drag to resize height' : '드래그하여 창 높이 조절'}
    />
    <div
      onMouseDown={e => onStartResize('w', e)}
      className="absolute left-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-30 hover:bg-blue-500/30"
      title={en ? 'Drag to resize width' : '드래그하여 창 너비 조절'}
    />
    <div
      onMouseDown={e => onStartResize('e', e)}
      className="absolute right-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-30 hover:bg-blue-500/30"
      title={en ? 'Drag to resize width' : '드래그하여 창 너비 조절'}
    />
    <div
      onMouseDown={e => onStartResize('nw', e)}
      className="absolute top-0 left-0 w-3 h-3 cursor-nwse-resize z-40"
    />
    <div
      onMouseDown={e => onStartResize('ne', e)}
      className="absolute top-0 right-0 w-3 h-3 cursor-nesw-resize z-40"
    />
    <div
      onMouseDown={e => onStartResize('sw', e)}
      className="absolute bottom-0 left-0 w-3 h-3 cursor-nesw-resize z-40"
    />
    <div
      onMouseDown={e => onStartResize('se', e)}
      className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize z-40 flex items-end justify-end p-0.5 text-slate-400 hover:text-blue-500"
      title={en ? 'Drag corner to resize wizard window' : '모서리를 드래그하여 복구 마법사 창 크기 조절'}
    >
      <svg viewBox="0 0 12 12" className="w-2.5 h-2.5 fill-none stroke-current stroke-[1.5]">
        <path d="M11 5L5 11M11 9L9 11" />
      </svg>
    </div>
  </>
);

import type { RecoveryUiMode } from '../../types';

export interface WizardStepIndicatorProps {
  en: boolean;
  step: number;
  wizardUiMode?: RecoveryUiMode;
  isExecuting: boolean;
  canProceedFromStep2: boolean;
  hasPreservedResults: boolean;
  recoveredCount: number;
  onSelectStep: (step: number) => void;
}

export const WizardStepIndicator: React.FC<WizardStepIndicatorProps> = ({
  en,
  step,
  wizardUiMode = 'expert',
  isExecuting,
  canProceedFromStep2,
  hasPreservedResults,
  recoveredCount,
  onSelectStep
}) => {
  const isEasyThreeStep = wizardUiMode === 'easy' && step !== 3;
  const steps = isEasyThreeStep
    ? [
        { s: 1, label: en ? '1. What Happened?' : '1. 어떤 상황인가요?', enabled: !isExecuting },
        { s: 2, label: en ? '2. Choose Drive / Image' : '2. 드라이브 · 이미지 선택', enabled: !isExecuting },
        {
          s: 4,
          label: en ? '3. Preview & Save' : '3. 미리보기 · 저장',
          enabled: hasPreservedResults || isExecuting || step === 4
        }
      ]
    : [
        { s: 1, label: en ? '1. Scenario' : '1. 복구 시나리오', enabled: !isExecuting },
        { s: 2, label: en ? '2. Target Media' : '2. 대상 디스크/이미지', enabled: !isExecuting },
        {
          s: 3,
          label: en ? '3. Options' : '3. 상세 옵션',
          enabled: !isExecuting && (step >= 3 || canProceedFromStep2 || hasPreservedResults)
        },
        {
          s: 4,
          label: en ? '4. Results & Save' : '4. 결과 및 추출',
          enabled: hasPreservedResults || isExecuting || step === 4
        }
      ];

  return (
    <div
      className={`grid ${
        isEasyThreeStep ? 'grid-cols-3' : 'grid-cols-4'
      } border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-[#0B101D] text-xs font-semibold shrink-0`}
    >
      {steps.map(item => {
        const isCurrent = step === item.s;
        const isStep4WithResults = item.s === 4 && hasPreservedResults && !isCurrent;
        return (
          <button
            key={item.s}
            type="button"
            disabled={!item.enabled}
            onClick={() => {
              if (item.enabled) onSelectStep(item.s);
            }}
            title={
              item.enabled
                ? en
                  ? `Go to ${item.label} (preserves current scan results)`
                  : `${item.label} 단계로 이동 (기존 결과 유지)`
                : undefined
            }
            className={`py-2.5 px-3 text-center truncate border-r last:border-r-0 border-slate-200 dark:border-slate-800 transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${
              isCurrent
                ? 'bg-blue-600 text-white font-bold cursor-default'
                : isStep4WithResults
                ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 cursor-pointer font-bold'
                : item.enabled
                ? step > item.s
                  ? 'text-blue-600 dark:text-blue-400 bg-blue-600/5 hover:bg-blue-600/10 cursor-pointer'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60 cursor-pointer'
                : 'text-slate-400 dark:text-slate-600 cursor-not-allowed opacity-60'
            }`}
          >
            <span className="truncate">{item.label}</span>
            {item.s === 4 && recoveredCount > 0 && (
              <span className={`font-mono tabular-nums text-[10px] shrink-0 ${isCurrent ? 'text-blue-100' : 'text-emerald-600 dark:text-emerald-400'}`}>
                ({recoveredCount.toLocaleString()})
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export interface WizardPreservedResultsBannerProps {
  en: boolean;
  wizardUiMode?: RecoveryUiMode;
  recoveredCount: number;
  logCount: number;
  onReturnToResults: () => void;
}

export const WizardPreservedResultsBanner: React.FC<WizardPreservedResultsBannerProps> = ({
  en,
  wizardUiMode = 'expert',
  recoveredCount,
  logCount,
  onReturnToResults
}) => (
  <div className="p-2.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 flex flex-wrap items-center justify-between gap-2 text-xs">
    <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-semibold min-w-0">
      <CheckCircle2 className="w-4 h-4 shrink-0" />
      <span className="truncate tabular-nums">
        {wizardUiMode === 'easy'
          ? en
            ? `Your previous results are still ready (${recoveredCount.toLocaleString()} item(s) found).`
            : `방금 찾은 파일 결과(${recoveredCount.toLocaleString()}개)가 그대로 보관되어 있습니다.`
          : en
          ? `Current results preserved (${recoveredCount} recovered item(s) · ${logCount} log lines). Moving between steps keeps all scan data intact.`
          : `현재 스캔/문서 결과(${recoveredCount}개 파일 · 로그 ${logCount}줄)가 보존되어 있습니다. 단계 이동 시에도 결과가 유지됩니다.`}
      </span>
    </div>
    <button
      type="button"
      onClick={onReturnToResults}
      className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
    >
      <span>
        {wizardUiMode === 'easy'
          ? en ? 'Back to Found Files' : '찾은 파일 화면으로 돌아가기'
          : en ? 'Return to Step 4 Results' : '4단계 결과 화면으로 이동'}
      </span>
      <ArrowRight className="w-3 h-3" />
    </button>
  </div>
);
