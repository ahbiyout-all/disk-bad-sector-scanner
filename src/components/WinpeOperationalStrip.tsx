import React from 'react';
import { AppLocale } from '../types';
import { NativeRuntimeEnvironment } from '../utils/nativeDriveEngine';
import {
  Copy,
  Cpu,
  Download,
  HardDrive,
  Power,
  RefreshCw,
  RotateCcw,
  Terminal,
  X,
  Zap
} from 'lucide-react';

export interface WinpeTelemetrySummary {
  firmwareMode: string;
  ramFreeMb: number;
  ramTotalMb: number;
  memoryLoadPct: number;
  xFreeMb: number;
  xTotalMb: number;
  lowScratchSpace: boolean;
  offlineWindowsLetters: string[];
  recommendedOutputRoot: string | null;
}

export interface WinpeOperationalStripProps {
  runtimeEnv: NativeRuntimeEnvironment;
  winpeSummary: WinpeTelemetrySummary;
  locale: AppLocale;
  winpeBusy: boolean;
  winpeActionStatus: { kind: 'info' | 'error'; message: string } | null;
  onCopyOutputPath: (path: string) => void;
  onLoadDriver: () => void;
  onSaveLogs: () => void;
  onLaunchLite: () => void;
  onLaunchTool: (tool: 'cmd' | 'diskpart') => void;
  onRefreshEnv: () => void;
  onRequestPowerAction: (action: 'reboot' | 'shutdown') => void;
  onDismissStatus: () => void;
}

export const WinpeOperationalStrip: React.FC<WinpeOperationalStripProps> = React.memo(({
  runtimeEnv,
  winpeSummary,
  locale,
  winpeBusy,
  winpeActionStatus,
  onCopyOutputPath,
  onLoadDriver,
  onSaveLogs,
  onLaunchLite,
  onLaunchTool,
  onRefreshEnv,
  onRequestPowerAction,
  onDismissStatus
}) => {
  const en = locale === 'en';

  return (
    <section
      aria-label="WinPE Operational Strip"
      className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md px-3.5 py-2.5 space-y-2"
    >
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
          <span className="font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
            WinPE ({runtimeEnv.systemDrive}) · {winpeSummary.firmwareMode}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
          <span className="whitespace-nowrap">
            {en ? 'Free RAM' : 'RAM 여유'}{' '}
            <strong className="font-mono text-slate-900 dark:text-slate-100">
              {winpeSummary.ramFreeMb.toLocaleString()}
            </strong>{' '}
            / {winpeSummary.ramTotalMb.toLocaleString()} MB ({winpeSummary.memoryLoadPct}%)
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
          <span
            className={`whitespace-nowrap ${
              winpeSummary.lowScratchSpace ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''
            }`}
          >
            {runtimeEnv.systemDrive} {en ? 'Scratch' : '스크래치'}{' '}
            <strong className="font-mono">{winpeSummary.xFreeMb.toLocaleString()}</strong> /{' '}
            {winpeSummary.xTotalMb.toLocaleString()} MB
            {winpeSummary.lowScratchSpace
              ? en
                ? ' [Low Space Warning]'
                : ' [여유 공간 부족 주의]'
              : ''}
          </span>
          {winpeSummary.offlineWindowsLetters.length > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
              <span className="whitespace-nowrap">
                {en ? 'Offline Windows' : '오프라인 Windows'}:{' '}
                <strong className="font-mono text-slate-900 dark:text-slate-100">
                  {winpeSummary.offlineWindowsLetters.join(', ')}
                </strong>
              </span>
            </>
          )}
          {winpeSummary.recommendedOutputRoot && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">/</span>
              <button
                type="button"
                onClick={() => onCopyOutputPath(winpeSummary.recommendedOutputRoot!)}
                className="inline-flex items-center gap-1 text-left font-mono text-[11px] text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer whitespace-nowrap"
                title={
                  en
                    ? 'Click to copy recommended safe recovery output folder'
                    : '클릭하여 권장 안전 복구 저장 경로 복사'
                }
              >
                <HardDrive className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {en ? 'Safe Output' : '권장 저장'}: {winpeSummary.recommendedOutputRoot}
                </span>
                <Copy className="w-3 h-3 shrink-0 opacity-75" />
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={winpeBusy}
            onClick={onLoadDriver}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            title={
              en
                ? 'Load storage/RAID/VMD .inf driver via drvload.exe'
                : '스토리지/VMD/RAID 드라이버(.inf) 런타임 로드 (drvload)'
            }
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>DRV (.inf)</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={onSaveLogs}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            title={
              en
                ? 'Save diagnostic session log bundle to safe USB folder'
                : '세션 진단 로그(_logs)를 안전 USB에 저장'
            }
          >
            <Download className="w-3.5 h-3.5" />
            <span>{en ? 'Save Log' : '로그 저장'}</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={onLaunchLite}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            title={
              en
                ? 'Launch ultra-lightweight Pure-Rust WinPE Lite GUI'
                : '초경량 Pure-Rust WinPE Lite GUI 실행'
            }
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Lite UI</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={() => onLaunchTool('cmd')}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>CMD</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={() => onLaunchTool('diskpart')}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>DiskPart</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={onRefreshEnv}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${winpeBusy ? 'animate-spin' : ''}`} />
            <span>{en ? 'Refresh PE' : 'PE 새로고침'}</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={() => onRequestPowerAction('reboot')}
            className="px-2.5 py-1.5 rounded-md border border-amber-300 dark:border-amber-800/80 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{en ? 'Reboot' : '재부팅'}</span>
          </button>
          <button
            type="button"
            disabled={winpeBusy}
            onClick={() => onRequestPowerAction('shutdown')}
            className="px-2.5 py-1.5 rounded-md border border-rose-300 dark:border-rose-800/80 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Power className="w-3.5 h-3.5" />
            <span>{en ? 'Shutdown' : '종료'}</span>
          </button>
        </div>
      </div>

      {winpeActionStatus && (
        <div
          className={`flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-800 text-xs ${
            winpeActionStatus.kind === 'error'
              ? 'text-rose-700 dark:text-rose-400'
              : 'text-slate-700 dark:text-slate-300'
          }`}
        >
          <span className="truncate">{winpeActionStatus.message}</span>
          <button
            type="button"
            onClick={onDismissStatus}
            className="p-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="Dismiss WinPE status"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </section>
  );
});

WinpeOperationalStrip.displayName = 'WinpeOperationalStrip';
