/**
 * @file WizardModalHeader.tsx
 * @brief Extracted header bar for UserRecoveryWizardModal displaying title,
 *        native/worker v5.1 engine status, Read-Only Lock toggle, BitLocker/LUKS unlock,
 *        scan document save/load, maximize, reset, and close controls.
 * @license Apache-2.0
 */

import React from 'react';
import {
  KeyRound,
  Lock,
  Maximize2,
  Minimize2,
  RotateCcw,
  Save,
  Unlock,
  Upload,
  Wand2,
  X
} from 'lucide-react';
import type { DeepRecoverDllStatus } from '../../utils/deepRecoverDllBridge';
import { getV5AccelerationStatus } from '../../utils/nativeEngine/v5ParityBridges';

export interface WizardModalHeaderProps {
  en: boolean;
  isStandaloneWindow: boolean;
  isMaximized: boolean;
  effectiveModalWidth: number;
  effectiveModalHeight: number;
  deepRecoverStatus: DeepRecoverDllStatus | null;
  readOnlyLocked: boolean;
  onToggleReadOnlyLock?: () => void;
  isExecuting: boolean;
  isExportingSelection: boolean;
  hasBaseMediaTarget: boolean;
  unlockedOverlaysCount: number;
  hasPreservedResults: boolean;
  isSavingScanDoc: boolean;
  onToggleMaximize: () => void;
  onOpenUnlockModal: () => void;
  onTriggerLoadScanDoc: () => void;
  onSaveScanDocument: () => void;
  onResetWizard: () => void;
  onClose: () => void;
}

export const WizardModalHeader: React.FC<WizardModalHeaderProps> = ({
  en,
  isStandaloneWindow,
  isMaximized,
  effectiveModalWidth,
  effectiveModalHeight,
  deepRecoverStatus,
  readOnlyLocked,
  onToggleReadOnlyLock,
  isExecuting,
  isExportingSelection,
  hasBaseMediaTarget,
  unlockedOverlaysCount,
  hasPreservedResults,
  isSavingScanDoc,
  onToggleMaximize,
  onOpenUnlockModal,
  onTriggerLoadScanDoc,
  onSaveScanDocument,
  onResetWizard,
  onClose
}) => {
  const accel = getV5AccelerationStatus();

  return (
    <div
      onDoubleClick={isStandaloneWindow ? undefined : onToggleMaximize}
      className="flex items-center justify-between gap-2 px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] shrink-0"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="p-2 rounded-md bg-blue-600/10 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 shrink-0">
          <Wand2 className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate">
              {en ? 'Comprehensive Data Recovery & Partition Wizard' : '통합 데이터 복구 및 파티션 마법사'}
            </h2>
            {isStandaloneWindow && (
              <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400 whitespace-nowrap">
                · {en ? 'Standalone Window' : '독립 창'}
              </span>
            )}
            {deepRecoverStatus && (
              <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                ·{' '}
                {deepRecoverStatus.nativeDllLoaded
                  ? `DiskSentinelDeepRecover.dll v${deepRecoverStatus.version}`
                  : `Web Parity Engine (${deepRecoverStatus.version})`}
              </span>
            )}
            <span
              className="hidden sm:inline text-[11px] font-mono text-blue-600 dark:text-blue-400 whitespace-nowrap"
              title={
                accel.nativeIpcActive
                  ? en
                    ? 'Accelerated by Tauri v5.1 native Rust IPC commands'
                    : 'Tauri v5.1 네이티브 Rust IPC 명령으로 가속됨'
                  : en
                  ? 'Running in browser with inline Web Workers and TS parity fallback'
                  : '브라우저 인라인 Web Worker 및 TS 패리티 엔진으로 동작 중'
              }
            >
              · {en ? accel.labelEn : accel.label}
            </span>
            {!isStandaloneWindow && (
              <span className="hidden md:inline text-[10px] font-mono tabular-nums text-slate-400">
                ({effectiveModalWidth}×{effectiveModalHeight})
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {en
              ? 'Full-media NTFS / FAT32 / exFAT & 16+ signature recovery · Portable scan document save/load'
              : '전체 미디어 NTFS·FAT32·exFAT 및 16+ 시그니처 심층 복구 · 스캔 결과 문서 저장/불러오기(재스캔 생략)'}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {onToggleReadOnlyLock && (
          <button
            type="button"
            aria-pressed={readOnlyLocked}
            onClick={onToggleReadOnlyLock}
            title={
              readOnlyLocked
                ? en
                  ? 'Forensic Read-Only Lock active: prevents partition table writes'
                  : '읽기 전용 보호 잠금 활성: 파티션 패치 등 디스크 쓰기를 차단합니다'
                : en
                ? 'Write-enabled mode: click to re-enable Read-Only Lock'
                : '쓰기 허용 상태: 클릭하면 읽기 전용 잠금을 다시 켭니다'
            }
            className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              readOnlyLocked
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
            }`}
          >
            {readOnlyLocked ? (
              <Lock className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Unlock className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden lg:inline">
              {readOnlyLocked
                ? en ? 'Read-Only ON' : '읽기 전용 ON'
                : en ? 'Read-Only Unlocked' : '읽기 전용 해제됨'}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={onOpenUnlockModal}
          disabled={isExecuting || !hasBaseMediaTarget}
          title={
            en
              ? 'Unlock BitLocker (-FVE-FS-) or Linux LUKS encrypted volumes in volatile memory'
              : 'BitLocker (-FVE-FS-) 또는 Linux LUKS 암호화 볼륨을 메모리에서 복호화 잠금 해제'
          }
          className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 ${
            unlockedOverlaysCount > 0
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
              : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
          }`}
        >
          <KeyRound className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden md:inline">
            {unlockedOverlaysCount > 0
              ? en
                ? `Decrypted (${unlockedOverlaysCount})`
                : `복호화됨 (${unlockedOverlaysCount})`
              : en
              ? 'BitLocker / LUKS'
              : '암호볼륨 해제'}
          </span>
        </button>
        <button
          type="button"
          onClick={onTriggerLoadScanDoc}
          disabled={isExecuting}
          title={en ? 'Load a saved .dsscan.json document to recover without re-scanning' : '저장된 스캔 결과 문서(.dsscan.json)를 열어 재스캔 없이 복구'}
          className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <Upload className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span className="hidden sm:inline">{en ? 'Load Scan Doc' : '스캔 문서 열기'}</span>
        </button>
        {hasPreservedResults && !isExecuting && (
          <button
            type="button"
            onClick={onSaveScanDocument}
            disabled={isSavingScanDoc}
            title={en ? 'Save scan results & payloads as a portable document (.dsscan.json)' : '현재 스캔 결과를 문서(.dsscan.json)로 저장해 나중에 재스캔 없이 복구'}
            className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {isSavingScanDoc
                ? en ? 'Saving...' : '저장 중...'
                : en ? 'Save Scan Doc' : '스캔 문서 저장'}
            </span>
          </button>
        )}
        {!isStandaloneWindow && (
          <button
            type="button"
            onClick={onToggleMaximize}
            title={isMaximized ? (en ? 'Restore Window Size' : '이전 창 크기로 복원') : (en ? 'Maximize Wizard Window' : '복구 마법사 창 최대화')}
            className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            {isMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        )}
        <button
          type="button"
          onClick={onResetWizard}
          disabled={isExecuting || isExportingSelection}
          title={en ? 'Reset all wizard options, target, and results' : '마법사 단계·대상·옵션 및 결과를 처음 상태로 초기화'}
          className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span className="hidden md:inline">{en ? 'Reset' : '초기화'}</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className={
            isStandaloneWindow
              ? 'px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0'
              : 'p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer shrink-0'
          }
        >
          <X className="w-4 h-4" />
          {isStandaloneWindow && <span>{en ? 'Close Window' : '창 닫기'}</span>}
        </button>
      </div>
    </div>
  );
};
