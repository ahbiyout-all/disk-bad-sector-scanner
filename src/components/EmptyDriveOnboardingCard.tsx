import React from 'react';
import { AppLocale } from '../types';
import { NativeRuntimeEnvironment } from '../utils/nativeDriveEngine';
import {
  AlertTriangle,
  ArrowRight,
  Database,
  FolderOpen,
  Monitor,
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
  onRunBadSectorDemo?: () => void;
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
  onRunBadSectorDemo,
  onTriggerLocalImagePicker,
  onOpenRecoveryWizard,
  onRecheckNative,
  onOpenHistory
}) => {
  const en = locale === 'en';
  const isDesktopReady = bridgeDiagnostics.tauriAvailable || bridgeDiagnostics.bridgeReachable;

  return (
    <section className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg p-5 sm:p-7 space-y-5">
      {isInitialProbing ? (
        <div className="py-10 flex flex-col items-center justify-center text-center space-y-2.5">
          <RefreshCw className="w-6 h-6 text-blue-600 dark:text-blue-400 animate-spin" />
          <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {en ? 'Detecting storage devices and images...' : '스토리지 장치 및 디스크 이미지 확인 중...'}
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Monitor className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>
                  {runtimeEnv?.isWinPE
                    ? en ? 'WinPE Recovery Environment' : 'WinPE 오프라인 복구 환경'
                    : isDesktopReady
                    ? en ? 'Desktop Hardware Mode' : '데스크톱 하드웨어 모드'
                    : en ? 'Web Visual Simulator Mode' : '웹 비주얼 시뮬레이터 모드'}
                </span>
              </div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                {en ? 'Open a Disk Image or Connect a Drive' : '디스크 이미지 파일 열기 또는 샘플 드라이브 실행'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
                {en
                  ? 'Mount a local .img, .dd, or .bin disk image to inspect partitions, simulate surface scans, and preview file recovery directly in your browser.'
                  : '가지고 계신 디스크 이미지(.img/.dd/.bin)를 마운트하거나 8MB 샘플 이미지를 열어 표면 검사 지도와 파일 복구 흐름을 바로 체험해 보세요.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onTriggerLocalImagePicker}
                disabled={isMountingImage}
                className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                <span>{en ? 'Open Image File (.img/.dd)' : '디스크 이미지 열기 (.img/.dd)'}</span>
              </button>

              <button
                type="button"
                onClick={onMountOpfsDiagnosticDrive}
                disabled={isMountingImage}
                className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Database className={`w-3.5 h-3.5 ${isMountingImage ? 'animate-spin' : ''}`} />
                <span>{en ? 'Load 8MB Sample Drive' : '8MB 샘플 이미지 로드'}</span>
              </button>

              {onRunBadSectorDemo && (
                <button
                  type="button"
                  onClick={onRunBadSectorDemo}
                  disabled={isMountingImage}
                  className="px-3.5 py-2 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{en ? 'Demo Bad Sectors' : '배드섹터 체험 스캔'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onOpenRecoveryWizard}
                className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
              >
                <Wand2 className="w-3.5 h-3.5 shrink-0" />
                <span>{en ? 'Recovery Wizard' : '복구 마법사'}</span>
              </button>

              {isDesktopReady && (
                <button
                  type="button"
                  onClick={onRecheckNative}
                  disabled={bridgeDiagnostics.checking}
                  className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${bridgeDiagnostics.checking ? 'animate-spin' : ''}`} />
                  <span>{en ? 'Rescan Drives' : '장치 재확인'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1">
              <div className="font-bold text-slate-900 dark:text-slate-100">
                {en ? 'Browser Visual Simulator' : '웹 브라우저 이미지 분석'}
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                {en
                  ? 'Safely analyze local image dumps (.img, .dd, .bin) or the 8MB diagnostic volume in browser memory without touching physical hardware.'
                  : '브라우저 메모리/OPFS에서 로컬 백업 이미지나 8MB 샘플 드라이브의 섹터 지도, 지연 분포, 파일 복구 과정을 안전하게 시뮬레이션합니다.'}
              </p>
            </div>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-1">
              <div className="font-bold text-slate-900 dark:text-slate-100">
                {en ? 'Real Physical Drive Access (Desktop / WinPE)' : '실제 물리 디스크 정밀 진단 (데스크톱 / WinPE)'}
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                {en
                  ? 'Run the Windows Desktop executable as Administrator or boot the WinPE All-in-One edition for raw NVMe/SATA/USB S.M.A.R.T. and sector repair.'
                  : 'Windows 데스크톱 앱을 관리자 권한으로 실행하거나 WinPE 에디션으로 부팅하면 실제 SSD·HDD·USB의 S.M.A.R.T.와 배드섹터 수복을 직접 수행합니다.'}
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
