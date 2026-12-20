import React from 'react';
import { AppLocale, DiskDrive } from '../types';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import { getPrimaryDemoBadLba, isBadSectorDemoDriveId } from '../utils/demoScanScenario';
import { AlertTriangle, Database, Download, FileSearch, FileText, FolderOpen, Monitor } from 'lucide-react';

export interface BrowserSimulatorStripProps {
  locale: AppLocale;
  activeDrive?: DiskDrive;
  isMountingImage: boolean;
  onTriggerLocalImagePicker: () => void;
  onMountSampleDrive: () => void;
  onRunBadSectorDemo?: () => void;
  onExportActiveBrowserImage?: () => void;
  onTraceDemoBadLba?: (lba: number) => void;
  onPreviewDemoReport?: () => void;
}

export const BrowserSimulatorStrip: React.FC<BrowserSimulatorStripProps> = React.memo(({
  locale,
  activeDrive,
  isMountingImage,
  onTriggerLocalImagePicker,
  onMountSampleDrive,
  onRunBadSectorDemo,
  onExportActiveBrowserImage,
  onTraceDemoBadLba,
  onPreviewDemoReport
}) => {
  const en = locale === 'en';
  const isBrowserImg = Boolean(activeDrive && isBrowserMountedDrive(activeDrive));
  const isDemoBadDrive = isBadSectorDemoDriveId(activeDrive?.id);
  const sizeLabel =
    activeDrive && activeDrive.capacityGb !== null
      ? activeDrive.capacityGb < 0.1
        ? `${Math.max(1, Math.round((activeDrive.totalSectors * 512) / (1024 * 1024)))} MB`
        : `${activeDrive.capacityGb} GB`
      : null;

  return (
    <section
      aria-label={en ? 'Visual Simulator & Disk Image Mount' : '브라우저 비주얼 시뮬레이터 및 이미지 마운트'}
      className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5"
    >
      <div className="flex items-start sm:items-center gap-2.5 min-w-0">
        <Monitor className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span className="font-bold text-slate-900 dark:text-slate-100">
              {en ? 'Web Visual Simulator' : '브라우저 비주얼 시뮬레이터'}
            </span>
            {activeDrive && (
              <>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums truncate max-w-[280px]">
                  {activeDrive.model}{sizeLabel ? ` (${sizeLabel})` : ''}
                </span>
              </>
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            {en
              ? 'Mount any local .img, .dd, or .bin disk image to preview surface scanning and file recovery safely in the browser. Physical SSD/HDD hardware repair requires the Windows Desktop or WinPE app.'
              : '로컬 디스크 이미지(.img/.dd/.bin)를 열거나 8MB 샘플 이미지로 표면 검사와 파일 복구 화면을 안전하게 체험할 수 있습니다. 실제 물리 SSD/HDD 정밀 제어는 Windows 데스크톱·WinPE 앱에서 동작합니다.'}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onTriggerLocalImagePicker}
          disabled={isMountingImage}
          className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
          <span>{en ? 'Open Disk Image' : '디스크 이미지 파일 열기'}</span>
        </button>

        <button
          type="button"
          onClick={onMountSampleDrive}
          disabled={isMountingImage}
          className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Database className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
          <span>{en ? 'Load 8MB Sample' : '8MB 샘플 로드'}</span>
        </button>

        {onRunBadSectorDemo && (
          <button
            type="button"
            onClick={onRunBadSectorDemo}
            disabled={isMountingImage}
            title={en ? 'Mount an 8MB demo volume with simulated slow, critical, and bad sector zones and start scanning' : '지연·위험·배드섹터 시뮬레이션 구간이 포함된 8MB 데모 볼륨으로 즉시 표면 검사를 시작합니다'}
            className="px-2.5 py-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{en ? 'Demo Bad Sectors' : '배드섹터 체험 스캔'}</span>
          </button>
        )}

        {isDemoBadDrive && onTraceDemoBadLba && (
          <button
            type="button"
            onClick={() => onTraceDemoBadLba(getPrimaryDemoBadLba())}
            title={en ? 'Jump to simulated bad sector cluster #1 in LBA File Tracer' : '시뮬레이션 배드섹터 클러스터 #1을 LBA 파일 역추적기에서 즉시 확인합니다'}
            className="px-2.5 py-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            <FileSearch className="w-3.5 h-3.5 shrink-0" />
            <span>{en ? `Trace LBA #${getPrimaryDemoBadLba().toLocaleString()}` : `불량 LBA 역추적`}</span>
          </button>
        )}

        {isDemoBadDrive && onPreviewDemoReport && (
          <button
            type="button"
            onClick={onPreviewDemoReport}
            title={en ? 'Preview the simulated diagnostic report certificate' : '체험용 데모 진단 결과 보고서를 미리 봅니다'}
            className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <span>{en ? 'Preview Report' : '보고서 미리보기'}</span>
          </button>
        )}

        {isBrowserImg && onExportActiveBrowserImage && (
          <button
            type="button"
            onClick={onExportActiveBrowserImage}
            className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
            title={en ? 'Download modified disk image' : '현재 마운트된 이미지 다운로드'}
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">{en ? 'Save Image' : '이미지 저장'}</span>
          </button>
        )}
      </div>
    </section>
  );
});

BrowserSimulatorStrip.displayName = 'BrowserSimulatorStrip';
