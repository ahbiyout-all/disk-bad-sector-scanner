import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { AppLocale } from '../types';

export interface WinpePowerConfirmModalProps {
  action: 'reboot' | 'shutdown' | null;
  locale: AppLocale;
  busy: boolean;
  isScanning: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function WinpePowerConfirmModal({
  action,
  locale,
  busy,
  isScanning,
  onCancel,
  onConfirm
}: WinpePowerConfirmModalProps) {
  if (!action) return null;
  const en = locale === 'en';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="winpe-power-modal-title"
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
            <h2 id="winpe-power-modal-title" className="text-base font-bold">
              {action === 'reboot'
                ? en ? 'Confirm WinPE Reboot' : 'WinPE 시스템 재부팅 확인'
                : en ? 'Confirm WinPE Shutdown' : 'WinPE 시스템 종료 확인'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 space-y-2 leading-relaxed">
          <p>
            {action === 'reboot'
              ? en
                ? 'Execute wpeutil reboot to restart this WinPE session? Any unsaved data stored on the volatile X: RAM disk will be lost.'
                : 'wpeutil reboot 명령으로 시스템을 재부팅하시겠습니까? 휘발성 X: RAM 디스크에 임시 저장된 미백업 데이터는 즉시 소실됩니다.'
              : en
              ? 'Execute wpeutil shutdown to power off this WinPE session? Any unsaved data stored on the volatile X: RAM disk will be lost.'
              : 'wpeutil shutdown 명령으로 시스템 전원을 끄시겠습니까? 휘발성 X: RAM 디스크에 임시 저장된 미백업 데이터는 즉시 소실됩니다.'}
          </p>
          {isScanning && (
            <p className="font-semibold text-rose-700 dark:text-rose-400">
              {en
                ? 'Warning: A surface scan task is currently active.'
                : '주의: 현재 표면 검사 작업이 진행 중입니다.'}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            {en ? 'Cancel' : '취소'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-3.5 py-2 rounded-md text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 ${
              action === 'shutdown'
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-amber-600 hover:bg-amber-500'
            }`}
          >
            {action === 'reboot'
              ? en ? 'Reboot Now' : '재부팅 실행'
              : en ? 'Shutdown Now' : '종료 실행'}
          </button>
        </div>
      </div>
    </div>
  );
}
