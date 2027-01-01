import React from 'react';
import {
  ArrowRight,
  Binary,
  FileSearch,
  FileText,
  HardDrive,
  Layers,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Wrench
} from 'lucide-react';
import type { RecoveryToolTab, RecoveryUiMode } from '../../types';
import type { WizardScenario } from '../../utils/scanResultDocument';
import { WizardSafetyGuidePanel } from './WizardSafetyGuidePanel';

export interface WizardStep1ScenarioProps {
  en: boolean;
  wizardUiMode: RecoveryUiMode;
  activeScenario: WizardScenario;
  onSelectScenario: (scenario: WizardScenario) => void;
  onSwitchUiMode: (mode: RecoveryUiMode) => void;
  onOpenScanDocument: () => void;
  onOpenWorkbenchTool?: (tool: RecoveryToolTab) => void;
  badSectorRanges?: ReadonlyArray<{ startLba: number; endLba: number }>;
  readOnlyLocked?: boolean;
  onUnlockReadOnly?: () => void;
}

export const WizardStep1Scenario: React.FC<WizardStep1ScenarioProps> = ({
  en,
  wizardUiMode,
  activeScenario,
  onSelectScenario,
  onSwitchUiMode,
  onOpenScanDocument,
  onOpenWorkbenchTool,
  badSectorRanges = [],
  readOnlyLocked = true,
  onUnlockReadOnly
}) => {
  const everydayScenarioCards: Array<{
    id: WizardScenario;
    title: string;
    meta: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
    color: string;
  }> = [
    {
      id: 'deleted_files',
      title:
        wizardUiMode === 'easy'
          ? en ? 'I accidentally deleted files' : '실수로 파일을 지웠어요'
          : en ? 'Deleted File Recovery (MFT / FAT32)' : '삭제된 파일 되살리기 (휴지통 · MFT · FAT32)',
      meta:
        wizardUiMode === 'easy'
          ? en ? 'Recycle Bin · Original folders & filenames' : '휴지통 · 원래 파일 이름 및 폴더 유지'
          : en ? 'Recycle Bin · NTFS · FAT32 · ext4' : '휴지통 · $MFT · FAT32 · ext4',
      desc: en
        ? wizardUiMode === 'easy'
          ? 'Find deleted photos, documents, or emptied Recycle Bin files with their original names and folders.'
          : 'Scan unlinked $MFT records & FAT32 0xE5 entries to extract recoverable files with original filenames.'
        : '실수로 지웠거나 휴지통을 비운 파일의 이름과 폴더 기록을 찾아 원본대로 복구합니다.',
      icon: Trash2,
      color: 'text-blue-500'
    },
    {
      id: 'formatted_drive',
      title:
        wizardUiMode === 'easy'
          ? en ? 'Drive was formatted or erased' : '드라이브가 포맷 · 초기화됐어요'
          : en ? 'Formatted Media Signature Carver' : '포맷 · 초기화된 드라이브 파일 찾기 (시그니처 복구)',
      meta:
        wizardUiMode === 'easy'
          ? en ? 'Photos · Documents · Videos · Archives' : '사진 · 문서 · 동영상 · 압축파일 정밀 스캔'
          : en ? 'JPEG · PNG · PDF · ZIP · MP4 · WAV' : '사진 · 문서 · 영상 · 압축 시그니처',
      desc: en
        ? wizardUiMode === 'easy'
          ? 'Deep-scan a quick-formatted USB, SD card, or drive by file content to rescue photos, PDFs, and videos.'
          : 'Scan raw sectors/images for JPEG, PNG, PDF, ZIP, MP4, WAV, GIF headers & footers.'
        : '빠른 포맷 등으로 목록이 지워진 디스크·USB에서 사진·문서·영상 파일을 직접 찾아 꺼냅니다.',
      icon: HardDrive,
      color: 'text-sky-500'
    },
    {
      id: 'lost_partition',
      title:
        wizardUiMode === 'easy'
          ? en ? 'Drive disappeared or asks to format' : '드라이브가 안 보이거나 포맷하라고 떠요'
          : en ? 'Lost Partition & MBR/GPT Recovery' : '사라진 드라이브 · RAW 오류 복구 (파티션 · GPT)',
      meta:
        wizardUiMode === 'easy'
          ? en ? 'RAW errors · Missing drive letter · Read-only safe' : 'RAW 오류 · 사라진 파티션 읽기 전용 복원'
          : en ? 'MBR · GPT · Backup Header · RAW Fix' : '파티션 · MBR/GPT · RAW 복원',
      desc: en
        ? wizardUiMode === 'easy'
          ? 'Locate missing drive sections on RAW or unallocated disks so you can browse and save your files safely.'
          : 'Full-disk VBR & Backup GPT CRC recovery, multi-FS superblocks, LBA overlap solver & Diff patch.'
        : '갑자기 드라이브가 안 보이거나 포맷하라고 뜰 때 숨겨진 구역(파티션·MBR/GPT)을 찾아 복원합니다.',
      icon: RotateCcw,
      color: 'text-blue-600'
    }
  ];

  const expertWorkbenchLaunchers: Array<{
    tool: RecoveryToolTab;
    title: string;
    meta: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
    color: string;
  }> = [
    {
      tool: 'hex',
      title: 'Hex & GPT',
      meta: en ? 'MBR · GPT · VBR · BitLocker/LUKS' : '원시 섹터 · MBR/GPT · BitLocker/LUKS 감지',
      desc: en
        ? 'Inspect LBA 0..33 partition headers, VBR boot sectors, and encrypted container signatures in Read-Only mode.'
        : 'LBA 0~33 파티션 테이블, VBR 부트 섹터 및 BitLocker/LUKS 암호화 시그니처를 읽기 전용으로 정밀 검사합니다.',
      icon: Binary,
      color: 'text-blue-500'
    },
    {
      tool: 'cloner',
      title: en ? 'ddrescue Image Cloner' : 'ddrescue 클로닝',
      meta: en ? 'Copying · Trimming · .map.json' : '배드섹터 우회 · .img · .map.json 생성',
      desc: en
        ? 'Rescue failing drives first with multi-pass sector copying while skipping read errors into a safe .img backup.'
        : '불량 섹터가 있는 디스크의 건강한 영역부터 안전하게 이미지(.img)로 통백업하고 맵 파일을 생성합니다.',
      icon: Layers,
      color: 'text-amber-500'
    },
    {
      tool: 'carving',
      title: en ? 'Bit Carving (Header Match)' : '비트 카빙',
      meta: en ? 'Header Bit-Flip Tolerance · Entropy · CRC32' : '시그니처 · 헤더 비트 반전 허용 · 엔트로피',
      desc: en
        ? 'Scan raw sectors (default capped window) with up to 2-bit magic-header tolerance, entropy check, and CRC32. Not true ECC error correction.'
        : '원시 섹터에서 파일 시그니처와 엔트로피·CRC32를 분석합니다. (최대 2비트 헤더 반전 허용 매칭이며 실제 ECC 복원이 아님)',
      icon: Sparkles,
      color: 'text-blue-500'
    },
    {
      tool: 'tracer',
      title: en ? 'Affected File Tracer' : '파일 추적',
      meta: en ? 'NTFS $MFT · FAT32 Data Runs' : '배드 LBA 영향 파일 · $MFT 역추적',
      desc: en
        ? 'Map damaged physical LBA sectors directly back to impacted NTFS $MFT or FAT32 files and folder paths.'
        : '스캔에서 발견된 배드섹터 LBA에 어떤 파일과 폴더가 걸쳐 있는지 $MFT/FAT32 메타데이터로 역추적합니다.',
      icon: FileSearch,
      color: 'text-sky-600'
    },
    {
      tool: 'repair',
      title: en ? 'HDD Write Remap (Experimental)' : '쓰기 리맵 시도 (HDD 전용·실험적)',
      meta: en ? 'Verify · 0x00 / 0xFF · Clone First' : '읽기 검증 · 복제 선행 · SSD/NVMe 수복 불가',
      desc: en
        ? 'Non-destructive read verify or confirmed overwrite to request HDD reallocation. SSD/NVMe FTL cannot physically repair cells via LBA writes.'
        : '비파괴 읽기 검증 또는 복제 후 쓰기 리맵을 시도합니다. SSD/NVMe는 FTL 특성상 덮어쓰기로 물리 셀 수복이 되지 않습니다.',
      icon: Wrench,
      color: 'text-rose-500'
    }
  ];

  const renderScenarioCard = (
    sc: (typeof everydayScenarioCards)[number],
    compact = false
  ) => {
    const Icon = sc.icon;
    const active = activeScenario === sc.id;
    return (
      <button
        key={sc.id}
        type="button"
        onClick={() => onSelectScenario(sc.id)}
        className={`p-3.5 rounded-md border text-left flex items-start gap-3 transition-colors cursor-pointer ${
          active
            ? 'border-blue-600 bg-blue-600/10 dark:bg-blue-500/15 shadow-xs'
            : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-slate-50 dark:bg-[#090D16]'
        }`}
      >
        <div className={`p-2 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shrink-0 ${sc.color}`}>
          <Icon className={compact ? 'w-4 h-4' : 'w-5 h-5'} />
        </div>
        <div className="space-y-1 min-w-0">
          <div className="font-bold text-slate-900 dark:text-slate-100 text-xs sm:text-sm leading-snug">
            {sc.title}
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
            {sc.meta}
          </div>
          <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            {sc.desc}
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <div className="text-xs min-w-0">
            <span className="font-bold text-slate-800 dark:text-slate-100">
              {en
                ? 'Have a saved scan result document (.dsscan.json)?'
                : '이전에 저장한 스캔 결과 문서(.dsscan.json)가 있나요?'}
            </span>
            <span className="text-slate-500 dark:text-slate-400 ml-1.5">
              {en
                ? 'Open it directly to preview and recover files with zero disk re-scan.'
                : '디스크를 다시 스캔하지 않고 문서만 읽어 즉시 미리보기·복구할 수 있습니다.'}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenScanDocument}
          className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>{en ? 'Open Scan Document & Recover' : '스캔 문서 불러와 바로 복구'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
        <div className="space-y-0.5 min-w-0">
          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
            {wizardUiMode === 'easy'
              ? en
                ? 'Everyday Recovery Tasks (Frequently Used)'
                : '자주 쓰는 일반 복구 기능 (삭제 파일 · 포맷 · 파티션)'
              : en
              ? 'Guided Recovery Workflows & Forensic Workbench Launchers'
              : '기본 복구 시나리오 및 순수 포렌식 워크벤치 (5종)'}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {wizardUiMode === 'easy'
              ? en
                ? 'Showing the 3 most common file and partition recovery workflows. Switch to Expert Tools for low-level forensic inspection.'
                : '일반 사용자가 가장 자주 사용하는 3가지 복구 기능만 모았습니다. Hex·클로닝·카빙·추적·배드섹터 수복은 전문가 모드에서 실행하세요.'
              : en
              ? 'Run guided recovery below or jump directly into the 5 forensic & repair tools in the main Recovery Workbench. Sanitize & Archive Bit-Rot Check live in Hardware & Watchdog.'
              : '아래 3가지 마법사 복구를 실행하거나, 메인 워크벤치의 전문가 도구 5종(Hex & GPT·ddrescue·카빙·파일 추적·배드섹터 수복)으로 바로 이동할 수 있습니다.'}
          </p>
        </div>

        <div
          role="group"
          aria-label={en ? 'Wizard scenario mode' : '마법사 작업 모드 전환'}
          className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 shrink-0"
        >
          <button
            type="button"
            aria-pressed={wizardUiMode === 'easy'}
            onClick={() => onSwitchUiMode('easy')}
            className={`h-7 px-3 rounded text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              wizardUiMode === 'easy'
                ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {en ? 'Easy Mode' : '간편 모드'}
          </button>
          <button
            type="button"
            aria-pressed={wizardUiMode === 'expert'}
            onClick={() => onSwitchUiMode('expert')}
            className={`h-7 px-3 rounded text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              wizardUiMode === 'expert'
                ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {en ? 'Expert Tools' : '전문가 모드'}
          </button>
        </div>
      </div>

      {wizardUiMode === 'easy' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 items-stretch">
            {everydayScenarioCards.map(sc => renderScenarioCard(sc))}
          </div>
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-600 dark:text-slate-400">
              {en
                ? 'Need Hex & GPT inspection, ddrescue cloning, bit carving, or LBA file tracing?'
                : 'Hex & GPT, ddrescue 안전 클로닝, 비트 카빙, 배드 LBA 파일 추적이 필요하신가요?'}
            </span>
            <button
              type="button"
              onClick={() => onSwitchUiMode('expert')}
              className="px-3 h-7 rounded border border-blue-600/40 bg-blue-600/10 hover:bg-blue-600/15 text-blue-700 dark:text-blue-300 text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              {en ? 'Show Expert Tools' : '전문가 모드 전환'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
              {en ? 'Guided Wizard Scenarios (3 Core Workflows)' : '단계별 복구 마법사 (기본 시나리오 3종)'}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-stretch">
              {everydayScenarioCards.map(sc => renderScenarioCard(sc, true))}
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                {en
                  ? 'Pure Recovery & Forensic Workbench Tools (5 Direct Launchers)'
                  : '순수 복구 · 포렌식 워크벤치 도구 바로 열기 (5종)'}
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {en
                  ? 'Protected by Read-Only Lock & BitLocker/LUKS Detection'
                  : '읽기 전용 잠금 · BitLocker/LUKS 감지 적용'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-stretch">
              {expertWorkbenchLaunchers.map(item => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.tool}
                    type="button"
                    disabled={!onOpenWorkbenchTool}
                    onClick={() => onOpenWorkbenchTool?.(item.tool)}
                    className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 hover:border-blue-500/60 bg-slate-50 dark:bg-[#090D16] text-left flex items-start justify-between gap-3 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={`p-2 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shrink-0 ${item.color}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="space-y-1 min-w-0">
                        <div className="font-bold text-slate-900 dark:text-slate-100 text-xs sm:text-sm leading-snug">
                          {item.title}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                          {item.meta}
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                          {item.desc}
                        </div>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                  </button>
                );
              })}
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {en
                ? 'Note: Destructive erase & continuous monitoring tools (Sanitize & TRIM, Archive Bit-Rot Check) are organized under Hardware & Watchdog Tools.'
                : '참고: 완전 소거·상시 감시 도구(Sanitize & TRIM, 보관 폴더 손상 점검)는 메인 창의 [하드웨어·감시 도구] 탭에 분리 배치되어 있습니다.'}
            </p>
          </div>
        </div>
      )}

      <WizardSafetyGuidePanel
        en={en}
        initialTrack={badSectorRanges.length > 0 ? 'sector_remap' : 'partition_recovery'}
        allowTrackSwitch={true}
        defaultExpanded={badSectorRanges.length > 0 || activeScenario === 'lost_partition'}
        badSectorRanges={badSectorRanges}
        readOnlyLocked={readOnlyLocked}
        onUnlockReadOnly={onUnlockReadOnly}
        onOpenWorkbenchTool={onOpenWorkbenchTool}
      />
    </div>
  );
};
