import React from 'react';
import { ArrowRight, Pause, Play, RotateCcw, Square } from 'lucide-react';
import type { RecoveryUiMode } from '../../types';
import type { WizardScenario } from '../../utils/scanResultDocument';

export interface WizardFooterNavProps {
  en: boolean;
  step: number;
  wizardUiMode?: RecoveryUiMode;
  isExecuting: boolean;
  isPaused: boolean;
  isExportingSelection: boolean;
  hasPreservedResults: boolean;
  canProceedFromStep2: boolean;
  activeScenario: WizardScenario;
  onPrevStep: () => void;
  onNextStep: () => void;
  onStartEasyScan?: () => void;
  onCustomizeOptions?: () => void;
  onViewResults: () => void;
  onRunWizard: () => void;
  onTogglePauseScan: () => void;
  onCancelWizard: () => void;
  onResetWizard: () => void;
  onClose: () => void;
}

export const WizardFooterNav: React.FC<WizardFooterNavProps> = ({
  en,
  step,
  wizardUiMode = 'expert',
  isExecuting,
  isPaused,
  isExportingSelection,
  hasPreservedResults,
  canProceedFromStep2,
  activeScenario,
  onPrevStep,
  onNextStep,
  onStartEasyScan,
  onCustomizeOptions,
  onViewResults,
  onRunWizard,
  onTogglePauseScan,
  onCancelWizard,
  onResetWizard,
  onClose
}) => {
  const isEasyStep2FastLaunch = wizardUiMode === 'easy' && step === 2;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] shrink-0">
      <button
        type="button"
        onClick={onPrevStep}
        disabled={step === 1 || isExecuting}
        className="px-4 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
      >
        {en ? 'Previous' : '이전'}
      </button>

      <div className="flex flex-wrap items-center gap-2">
        {hasPreservedResults && !isExecuting && step < 4 && (
          <button
            type="button"
            onClick={onViewResults}
            className="px-3.5 py-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <span>
              {wizardUiMode === 'easy'
                ? en ? 'View Found Files' : '찾은 파일 보기'
                : en ? 'View Preserved Results (Step 4)' : '보존된 결과 보기 (4단계)'}
            </span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
        {isEasyStep2FastLaunch ? (
          <>
            {onCustomizeOptions && (
              <button
                type="button"
                disabled={!canProceedFromStep2}
                onClick={onCustomizeOptions}
                className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
              >
                {en ? 'Options' : '세부 옵션'}
              </button>
            )}
            <button
              type="button"
              disabled={!canProceedFromStep2 || isExecuting}
              onClick={onStartEasyScan || onRunWizard}
              className="px-5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{en ? 'Start Safe Scan' : '안전 복구 스캔 시작'}</span>
            </button>
          </>
        ) : step < 3 ? (
          <button
            type="button"
            disabled={step === 2 && !canProceedFromStep2}
            onClick={onNextStep}
            className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <span>{en ? 'Next' : '다음'}</span>
          </button>
        ) : step === 3 ? (
          <button
            type="button"
            onClick={onRunWizard}
            disabled={isExecuting}
            className="px-5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{en ? 'Execute Recovery Scan' : '실제 복구 스캔 및 추출 실행'}</span>
          </button>
        ) : isExecuting ? (
          <div className="flex items-center gap-2">
            {(activeScenario === 'deleted_files' ||
              activeScenario === 'formatted_drive' ||
              activeScenario === 'lost_partition') && (
              <button
                type="button"
                onClick={onTogglePauseScan}
                className={`px-4 py-2 rounded-md text-white text-xs font-bold shadow-xs cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  isPaused ? 'bg-blue-600 hover:bg-blue-500' : 'bg-amber-600 hover:bg-amber-500'
                }`}
              >
                {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{isPaused ? (en ? 'Resume' : '재개') : en ? 'Pause' : '일시정지'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onCancelWizard}
              className="px-5 py-2 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow-xs cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{en ? 'Abort Scan' : '작업 중단'}</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onResetWizard}
              disabled={isExportingSelection}
              className="px-4 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{en ? 'New Scan (Reset)' : '새 복구 (초기화)'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-xs cursor-pointer whitespace-nowrap shrink-0"
            >
              {en ? 'Finish & Close' : '완료 및 닫기'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
