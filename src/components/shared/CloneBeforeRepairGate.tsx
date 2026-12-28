/**
 * @file CloneBeforeRepairGate.tsx
 * @brief Calm 3-step guided readiness checklist encouraging users to clone/back up
 *        unreadable LBA ranges before running destructive zero-fill sector repair.
 * @license Apache-2.0
 */

import React from 'react';
import { AlertTriangle, CheckCircle2, Copy, Lock, ShieldAlert } from 'lucide-react';
import type { CloneBeforeRepairReadiness } from '../../utils/postScanGuidance';

export interface CloneBeforeRepairGateProps {
  en: boolean;
  readiness: CloneBeforeRepairReadiness;
  diskDisplayName?: string;
  isRunning?: boolean;
  onLaunchCloner: () => void;
}

export const CloneBeforeRepairGate: React.FC<CloneBeforeRepairGateProps> = ({
  en,
  readiness,
  diskDisplayName,
  isRunning = false,
  onLaunchCloner
}) => {
  if (!readiness.isDestructive) return null;

  return (
    <div
      className="rounded-md border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/20 p-3 space-y-2.5"
      aria-label={en ? 'Clone before repair checklist' : '수복 전 복제·백업 안내 체크리스트'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-bold text-amber-900 dark:text-amber-200 truncate">
              {en
                ? '3-Step Safety Guide Before Repair'
                : '수복 전 안전 확인 3단계 가이드'}
              {diskDisplayName ? ` · ${diskDisplayName}` : ''}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={isRunning}
          onClick={onLaunchCloner}
          className="h-7 px-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
        >
          <Copy className="w-3 h-3 shrink-0" />
          <span>{en ? 'Open Image Cloner' : '백업 복제기 열기'}</span>
        </button>
      </div>

      <ol className="space-y-1.5">
        {readiness.steps.map(step => {
          const icon =
            step.status === 'done' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : step.status === 'warning' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : step.status === 'blocked' ? (
              <Lock className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <span className="w-3.5 h-3.5 rounded-full border border-slate-400 dark:border-slate-500 text-[9px] font-bold text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0 mt-0.5">
                {step.number}
              </span>
            );

          return (
            <li
              key={step.id}
              className="flex items-start gap-2 text-[11px] leading-snug text-slate-700 dark:text-slate-300"
            >
              {icon}
              <div className="min-w-0">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {step.number}. {step.title}:{' '}
                </span>
                <span>{step.description}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
