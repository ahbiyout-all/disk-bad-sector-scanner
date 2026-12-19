import React from 'react';
import { AppLocale } from '../types';
import { NativeRuntimeEnvironment } from '../utils/nativeDriveEngine';
import {
  ArrowRight,
  Database,
  FolderOpen,
  RefreshCw,
  Wand2
} from 'lucide-react';

export interface EmptyDriveOnboardingCardProps {
  locale: AppLocale;
  isInitialProbing: boolean;
  isMountingImage: boolean;
  bridgeDiagnostics: {
    tauriAvailable: boolean;
    bridgeReachable: boolean;
    checking: boolean;
    checkedAt: number | null;
  };
  runtimeEnv: NativeRuntimeEnvironment | null;
  scanRecordsCount: number;
  onMountOpfsDiagnosticDrive: () => void;
  onTriggerLocalImagePicker: () => void;
  onOpenRecoveryWizard: () => void;
  onRecheckNative: () => void;
  onOpenHistory: () => void;
}

export const EmptyDriveOnboardingCard: React.FC<EmptyDriveOnboardingCardProps> = React.memo(({
  locale,
  isInitialProbing,
  isMountingImage,
  bridgeDiagnostics,
  runtimeEnv,
  scanRecordsCount,
  onMountOpfsDiagnosticDrive,
  onTriggerLocalImagePicker,
  onOpenRecoveryWizard,
  onRecheckNative,
  onOpenHistory
}) => {
  const en = locale === 'en';

  return (
    <section className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-5 sm:p-7 space-y-5">
      {isInitialProbing ? (
        <div className="py-10 flex flex-col items-center justify-center text-center space-y-2.5">
          <RefreshCw className="w-6 h-6 text-blue-500 animate-spin" />
          <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {en ? 'Detecting storage devices and images...' : '스토리지 장치 및 디스크 이미지 확인 중...'}
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                {en ? 'Connect a Drive or Open a Disk Image' : '디스크 이미지 마운트 또는 물리 디스크 연결'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                {en
                  ? 'Try the built-in 8MB diagnostic volume or load a local .img/.dd/.bin file to check disk health and recover lost files.'
                  : '브라우저에서 8MB 진단 이미지를 바로 열어보거나 로컬 디스크 이미지(.img/.dd/.bin)를 연결해 건강 상태 점검과 파일 복구를 즉시 실행할 수 있습니다.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onMountOpfsDiagnosticDrive}
                disabled={isMountingImage}
                className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Database className={`w-3.5 h-3.5 ${isMountingImage ? 'animate-spin' : ''}`} />
                <span>
                  {en
                    ? 'Mount 8MB Diagnostic Volume'
                    : '진단용 이미지 생성 및 마운트 (OPFS 8MB)'}
                </span>
              </button>
              <button
                type="button"
                onClick={onTriggerLocalImagePicker}
                disabled={isMountingImage}
                className="px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{en ? 'Open Image File (.img/.dd)' : '로컬 이미지 열기 (.img/.dd)'}</span>
              </button>
              <button
                type="button"
                onClick={onOpenRecoveryWizard}
                className="px-3.5 py-2 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>{en ? 'Recovery Wizard' : '파일 복구 마법사'}</span>
              </button>
              <button
                type="button"
                onClick={onRecheckNative}
                disabled={bridgeDiagnostics.checking}
                className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${bridgeDiagnostics.checking ? 'animate-spin' : ''}`} />
                <span>{en ? 'Rescan Drives' : '장치 재확인'}</span>
              </button>
            </div>
          </div>

          {/* Live Runtime Connection Diagnostic Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-md divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
            <div className="p-3 space-y-0.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {runtimeEnv?.isWinPE
                  ? en
                    ? 'WinPE Recovery Edition'
                    : 'WinPE 복구 에디션'
                  : en
                  ? 'Desktop Hardware Access'
                  : 'Tauri 데스크톱 IPC'}
              </div>
              <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {bridgeDiagnostics.tauriAvailable
                  ? runtimeEnv?.isWinPE
                    ? `WinPE (${runtimeEnv.systemDrive})`
                    : runtimeEnv?.edition === 'portable-standalone'
                    ? en
                      ? 'Connected (Portable)'
                      : '연결됨 (Portable)'
                    : en
                    ? 'Connected'
                    : '연결됨'
                  : en
                  ? 'Browser Mode'
                  : '미감지 (웹 모드)'}
              </div>
            </div>
            <div className="p-3 space-y-0.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {en ? 'Local Win32 Bridge' : '로컬 Win32 브릿지'}
              </div>
              <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {bridgeDiagnostics.bridgeReachable
                  ? en
                    ? 'Connected'
                    : '연결됨'
                  : en
                  ? 'Not Connected'
                  : '미연결'}
              </div>
            </div>
            <div className="p-3 space-y-0.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {en ? 'Last Checked' : '확인 시각'}
              </div>
              <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {bridgeDiagnostics.checkedAt
                  ? new Date(bridgeDiagnostics.checkedAt).toLocaleTimeString(en ? 'en-US' : 'ko-KR', {
                      hour12: false
                    })
                  : '-'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-1">
              <div className="font-bold text-slate-900 dark:text-slate-100">
                {en ? '1. Run Desktop App for Real Drives' : '1. 실제 물리 디스크 검사'}
              </div>
              <p className="text-slate-600 dark:text-slate-400">
                {en ? (
                  <>
                    Launch <code className="font-mono font-semibold text-slate-800 dark:text-slate-200">DiskBadSectorScanner.exe</code> as Administrator to scan internal SSDs/HDDs and USB drives directly.
                  </>
                ) : (
                  <>
                    <code className="font-mono font-semibold text-slate-800 dark:text-slate-200">DiskBadSectorScanner.exe</code>를 관리자 권한으로 실행하면 연결된 SSD·HDD·USB를 직접 검사합니다.
                  </>
                )}
              </p>
            </div>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-1">
              <div className="font-bold text-slate-900 dark:text-slate-100">
                {en ? '2. Or Mount a Backup Disk Image' : '2. 웹 브라우저에서 바로 체험·분석'}
              </div>
              <p className="text-slate-600 dark:text-slate-400">
                {en
                  ? 'Click Mount 8MB Diagnostic Volume above to test surface scanning and recovery features safely without physical drives.'
                  : '위의 진단용 이미지 생성 버튼을 누르면 실제 물리 디스크 없이도 표면 검사와 복구 기능을 안전하게 실행할 수 있습니다.'}
              </p>
            </div>
          </div>

          {scanRecordsCount > 0 && (
            <div className="pt-2 flex items-center justify-between border-t border-slate-200 dark:border-slate-800 text-xs">
              <span className="text-slate-500 dark:text-slate-400">
                {en ? 'Saved scan records:' : '저장된 검사 기록'}{' '}
                <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {en ? `${scanRecordsCount}` : `${scanRecordsCount}건`}
                </strong>
              </span>
              <button
                type="button"
                onClick={onOpenHistory}
                className="inline-flex items-center gap-1 font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>{en ? 'View History' : '기록 보기'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
});

EmptyDriveOnboardingCard.displayName = 'EmptyDriveOnboardingCard';
