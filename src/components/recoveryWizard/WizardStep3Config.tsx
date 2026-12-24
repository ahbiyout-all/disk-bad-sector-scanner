/**
 * @file WizardStep3Config.tsx
 * @brief Step 3 configuration view for the Recovery Wizard: deleted-file quick presets,
 *        capacity-aware scan depth advisor, custom depth tuning drawer, LBA scope selector,
 *        and lost-partition recovery flags.
 * @license Apache-2.0
 */

import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileText,
  Film,
  HardDrive,
  Image as ImageIcon,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2
} from 'lucide-react';
import {
  formatByteSize,
  recommendScanDepthAndEta,
  resolveBaseScanDepthProfile,
  resolveScanDepthProfile,
  ScanDepthCustomOverrides,
  ScanDepthMode
} from '../../utils/realRecoveryEngine';
import { isEverydayWizardScenario } from '../../utils/recoveryUiMode';
import { WizardScenario } from '../../utils/scanResultDocument';
import {
  DELETED_FILE_PRESETS,
  DeletedFilePreset,
  DeletedFilePresetId
} from '../../utils/wizardDeletedPresets';
import { RecoveryToolTab } from '../../types';
import { WizardSafetyGuidePanel } from './WizardSafetyGuidePanel';

export interface WizardStep3ConfigProps {
  en: boolean;
  activeScenario: WizardScenario;
  targetLabel: string;
  executionError: string | null;
  activeDeletedPresetId: DeletedFilePresetId | null;
  applyDeletedFilePreset: (preset: DeletedFilePreset) => void;
  fileFilterType: string;
  setFileFilterType: (value: string) => void;
  scanDepth: ScanDepthMode;
  setScanDepth: (depth: ScanDepthMode) => void;
  setScanDepthOverrides: React.Dispatch<React.SetStateAction<ScanDepthCustomOverrides>>;
  activeDepthProfile: ReturnType<typeof resolveScanDepthProfile>;
  depthRecommendation: ReturnType<typeof recommendScanDepthAndEta>;
  showCustomDepthDrawer: boolean;
  setShowCustomDepthDrawer: React.Dispatch<React.SetStateAction<boolean>>;
  includeJournalAndCarving: boolean;
  setIncludeJournalAndCarving: (value: boolean) => void;
  preserveFolderStructure: boolean;
  setPreserveFolderStructure: (value: boolean) => void;
  maxScanMb: number;
  setMaxScanMb: (value: number) => void;
  hasMediaTarget: boolean;
  isProbingScopePartitions: boolean;
  onProbeScopePartitions: () => void;
  scanScopeMode: 'full_media' | 'partition' | 'custom_lba';
  setScanScopeMode: (mode: 'full_media' | 'partition' | 'custom_lba') => void;
  probedScopePartitions: Array<{ label: string; startLba: number; endLba: number }>;
  selectedScopePartitionIdx: number;
  setSelectedScopePartitionIdx: (idx: number) => void;
  customStartLba: number;
  setCustomStartLba: (lba: number) => void;
  customEndLba: number;
  setCustomEndLba: (lba: number) => void;
  partitionIncludeBackupGpt: boolean;
  setPartitionIncludeBackupGpt: (value: boolean) => void;
  partitionIncludeMultiFs: boolean;
  setPartitionIncludeMultiFs: (value: boolean) => void;
  onBackToStep1: () => void;
  badSectorRanges?: ReadonlyArray<{ startLba: number; endLba: number }>;
  readOnlyLocked?: boolean;
  onUnlockReadOnly?: () => void;
  onOpenWorkbenchTool?: (tool: RecoveryToolTab) => void;
}

const PRESET_ICON_MAP: Record<DeletedFilePresetId, React.ComponentType<{ className?: string }>> = {
  recent_recycle: Trash2,
  balanced_all: Sparkles,
  photos_images: ImageIcon,
  work_docs: FileText,
  videos_audio: Film,
  deep_exhaustive: Search
};

export const WizardStep3Config: React.FC<WizardStep3ConfigProps> = ({
  en,
  activeScenario,
  targetLabel,
  executionError,
  activeDeletedPresetId,
  applyDeletedFilePreset,
  fileFilterType,
  setFileFilterType,
  scanDepth,
  setScanDepth,
  setScanDepthOverrides,
  activeDepthProfile,
  depthRecommendation,
  showCustomDepthDrawer,
  setShowCustomDepthDrawer,
  includeJournalAndCarving,
  setIncludeJournalAndCarving,
  preserveFolderStructure,
  setPreserveFolderStructure,
  maxScanMb,
  setMaxScanMb,
  hasMediaTarget,
  isProbingScopePartitions,
  onProbeScopePartitions,
  scanScopeMode,
  setScanScopeMode,
  probedScopePartitions,
  selectedScopePartitionIdx,
  setSelectedScopePartitionIdx,
  customStartLba,
  setCustomStartLba,
  customEndLba,
  setCustomEndLba,
  partitionIncludeBackupGpt,
  setPartitionIncludeBackupGpt,
  partitionIncludeMultiFs,
  setPartitionIncludeMultiFs,
  onBackToStep1,
  badSectorRanges = [],
  readOnlyLocked = true,
  onUnlockReadOnly,
  onOpenWorkbenchTool
}) => {
  const baseDepthProfile = resolveBaseScanDepthProfile(scanDepth);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          {en ? 'Configure Recovery Parameters' : '복구 세부 옵션 설정'}
        </h3>
        <span className="text-[11px] font-mono text-blue-600 dark:text-blue-400 truncate max-w-[320px]">
          {targetLabel}
        </span>
      </div>

      {executionError && (
        <div className="p-3 rounded-md bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{executionError}</span>
        </div>
      )}

      {activeScenario === 'deleted_files' && (
        <div className="space-y-3">
          {/* Plain-Language Situation Presets for Deleted File Recovery */}
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  {en ? 'Quick Situation Presets' : '상황별 간편 프리셋'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Choose what happened in plain terms — recovery options below update automatically.'
                    : '찾고 싶은 상황을 고르면 아래 파일 필터와 탐색 방식이 자동으로 맞춰집니다.'}
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                  activeDeletedPresetId
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {activeDeletedPresetId
                  ? (() => {
                      const found = DELETED_FILE_PRESETS.find(
                        p => p.id === activeDeletedPresetId
                      );
                      return found
                        ? `${en ? 'Active:' : '적용됨:'} ${en ? found.titleEn : found.titleKo}`
                        : '';
                    })()
                  : en
                  ? 'Custom settings'
                  : '직접 세부 조정 중'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {DELETED_FILE_PRESETS.map(preset => {
                const isSelected = activeDeletedPresetId === preset.id;
                const PresetIcon = PRESET_ICON_MAP[preset.id];
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => applyDeletedFilePreset(preset)}
                    className={`text-left p-2.5 rounded-md border transition-colors cursor-pointer flex flex-col justify-between gap-2 ${
                      isSelected
                        ? 'border-blue-600 bg-blue-50/80 dark:bg-blue-950/35 text-slate-900 dark:text-slate-100'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] hover:border-blue-400 dark:hover:border-blue-600 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <PresetIcon
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isSelected
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          />
                          <span className="text-xs font-bold leading-snug">
                            {en ? preset.titleEn : preset.titleKo}
                          </span>
                        </div>
                        {isSelected ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                        ) : (
                          preset.recommended && (
                            <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 whitespace-nowrap shrink-0">
                              {en ? 'Recommended' : '권장'}
                            </span>
                          )
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                        {en ? preset.descEn : preset.descKo}
                      </p>
                    </div>
                    <div className="pt-1 border-t border-slate-100 dark:border-slate-800/80 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      {en ? preset.summaryEn : preset.summaryKo}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {en ? 'Target File Category Filter' : '복구할 파일 종류 필터'}
              </label>
              <select
                value={fileFilterType}
                onChange={e => setFileFilterType(e.target.value)}
                className="w-full p-2.5 rounded-md text-xs bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="all">{en ? 'All File Types' : '모든 파일 형식 (All File Types)'}</option>
                <option value="photos">
                  {en
                    ? 'Photos & Images (.jpg, .png, .gif, .bmp, .webp)'
                    : '사진 및 이미지 (.jpg, .png, .gif, .bmp, .webp)'}
                </option>
                <option value="docs">
                  {en
                    ? 'Documents (.pdf, .docx, .xlsx, .txt, .json)'
                    : '문서 및 스프레드시트 (.pdf, .docx, .xlsx, .txt, .json)'}
                </option>
                <option value="videos">
                  {en ? 'Videos & Audio (.mp4, .avi, .wav)' : '동영상 및 오디오 (.mp4, .avi, .wav)'}
                </option>
                <option value="archives">
                  {en ? 'Archives (.zip, .7z, .rar, .gz)' : '압축 파일 (.zip, .7z, .rar, .gz)'}
                </option>
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {en ? 'Filesystem Scan Depth' : '탐색 정밀도 (스캔 깊이)'}
                </label>
                {activeDepthProfile.isCustom && (
                  <span className="text-[11px] font-mono text-blue-600 dark:text-blue-400 font-semibold">
                    {en ? 'Custom Tuned' : '세부 수치 사용자 조정됨'}
                  </span>
                )}
              </div>
              <select
                value={scanDepth}
                onChange={e => {
                  setScanDepth(e.target.value as ScanDepthMode);
                  setScanDepthOverrides({});
                }}
                className="w-full p-2.5 rounded-md text-xs bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="standard">
                  {en
                    ? 'Fast · Just Deleted (16K MFT · 128 Dirs · 4MB Carve)'
                    : '빠른 찾기 · 방금 지운 파일용 (MFT 16,384 · 4MB)'}
                </option>
                <option value="deep">
                  {en
                    ? 'Balanced · Recommended (131K MFT · 1,024 Dirs · 32MB Carve)'
                    : '정밀 찾기 · 일반 권장 (MFT 131,072 · 32MB)'}
                </option>
                <option value="full">
                  {en
                    ? 'Thorough · Full Span (All MFT · 16K Dirs · 100% Media Carve)'
                    : '전체 끝까지 찾기 · 오래된 파일용 (전체 MFT · 100% 카빙)'}
                </option>
              </select>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                {scanDepth === 'standard'
                  ? en
                    ? 'Quick check for recently deleted files on USBs and small volumes.'
                    : '소용량 드라이브나 방금 삭제한 파일을 빠르게 찾을 때 적합합니다.'
                  : scanDepth === 'deep'
                  ? en
                    ? 'Balanced scan covering $MFT/$I30/FAT/ext4 trees + 32MB unallocated carving.'
                    : '일반 디스크 복구에 권장되며 대다수 파일시스템 메타데이터와 32MB 카빙을 함께 탐색합니다.'
                  : en
                  ? 'Exhaustive scan across all MFT/ext4 groups and entire unallocated span (takes longer on large disks).'
                  : '전체 MFT·ext4 그룹·비할당 영역 끝까지 전수 탐색합니다. 대용량 디스크에서는 파티션/LBA 범위 지정을 권장합니다.'}
              </p>
            </div>
          </div>

          {/* Capacity-Aware Depth Advisor + Per-Tier ETA + Collapsible Custom Numeric Controls */}
          <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                  <HardDrive className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>{en ? 'Capacity & Speed Advisor' : '용량·속도 기반 깊이 권장'}</span>
                  <span className="font-mono tabular-nums text-[11px] font-normal text-slate-500 dark:text-slate-400">
                    {depthRecommendation.interfaceLabel}
                    {' · '}
                    {depthRecommendation.targetScopeBytes > 0
                      ? formatByteSize(depthRecommendation.targetScopeBytes)
                      : en
                      ? 'Target Unmounted'
                      : '대상 미선택'}
                    {' · '}
                    {en ? 'Recommended:' : '권장:'}{' '}
                    <strong className="text-blue-600 dark:text-blue-400">
                      {depthRecommendation.recommendedDepth === 'standard'
                        ? en
                          ? 'Standard Quick'
                          : '표준 빠른 스캔'
                        : depthRecommendation.recommendedDepth === 'deep'
                        ? en
                          ? 'Deep Scan'
                          : '심층 정밀 스캔'
                        : en
                        ? 'Full Exhaustive'
                        : '전체 전수 스캔'}
                    </strong>
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en ? depthRecommendation.reasonEn : depthRecommendation.reasonKo}
                </div>
                {depthRecommendation.targetScopeBytes > 0 && (
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-0.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{en ? 'Est. Time:' : '예상 소요:'}</span>
                    </span>
                    <span
                      className={
                        scanDepth === 'standard' ? 'font-bold text-blue-600 dark:text-blue-400' : ''
                      }
                    >
                      {en ? 'Standard' : '표준'}{' '}
                      {en
                        ? depthRecommendation.estimates.standard.estimatedLabelEn
                        : depthRecommendation.estimates.standard.estimatedLabelKo}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span
                      className={
                        scanDepth === 'deep' ? 'font-bold text-blue-600 dark:text-blue-400' : ''
                      }
                    >
                      {en ? 'Deep' : '심층'}{' '}
                      {en
                        ? depthRecommendation.estimates.deep.estimatedLabelEn
                        : depthRecommendation.estimates.deep.estimatedLabelKo}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span
                      className={
                        scanDepth === 'full' ? 'font-bold text-blue-600 dark:text-blue-400' : ''
                      }
                    >
                      {en ? 'Full' : '전체'}{' '}
                      {en
                        ? depthRecommendation.estimates.full.estimatedLabelEn
                        : depthRecommendation.estimates.full.estimatedLabelKo}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(scanDepth !== depthRecommendation.recommendedDepth ||
                  activeDepthProfile.isCustom) && (
                  <button
                    type="button"
                    onClick={() => {
                      setScanDepth(depthRecommendation.recommendedDepth);
                      setScanDepthOverrides({});
                    }}
                    className="px-2.5 py-1 rounded border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-[11px] font-semibold text-blue-700 dark:text-blue-300 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {en ? 'Apply Recommended' : '적정 깊이 적용'}
                  </button>
                )}
                <button
                  type="button"
                  aria-expanded={showCustomDepthDrawer}
                  onClick={() => setShowCustomDepthDrawer(prev => !prev)}
                  className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <SlidersHorizontal className="w-3 h-3 shrink-0" />
                  <span>{en ? 'Custom Depth Tuning' : '세부 깊이 사용자 지정'}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                      showCustomDepthDrawer ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              </div>
            </div>

            {showCustomDepthDrawer && (
              <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">
                    {en
                      ? 'Fine-tune record/directory caps & damaged metadata recovery engines. Unedited fields inherit the active preset.'
                      : '메타데이터 상한 수치와 손상 복원 옵션을 개별 조정합니다. 수정하지 않은 항목은 위 프리셋 기준값을 따릅니다.'}
                  </span>
                  {activeDepthProfile.isCustom && (
                    <button
                      type="button"
                      onClick={() => setScanDepthOverrides({})}
                      className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="w-3 h-3 shrink-0" />
                      <span>{en ? 'Reset to Preset' : '프리셋 기본값 복원'}</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {en ? 'NTFS $MFT Record Cap' : 'NTFS $MFT 레코드 상한'}
                    </label>
                    <select
                      value={activeDepthProfile.maxMftRecordsCap}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          maxMftRecordsCap: Number(e.target.value)
                        }))
                      }
                      className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[4096, 16384, 65536, 131072, 524288, 2097152, 4194304].map(val => (
                        <option key={val} value={val}>
                          {val.toLocaleString()} {en ? 'records' : '개'}
                          {val === baseDepthProfile.maxMftRecordsCap
                            ? en
                              ? ' (Preset)'
                              : ' (프리셋)'
                            : ''}
                        </option>
                      ))}
                      {![4096, 16384, 65536, 131072, 524288, 2097152, 4194304].includes(
                        activeDepthProfile.maxMftRecordsCap
                      ) && (
                        <option value={activeDepthProfile.maxMftRecordsCap}>
                          {activeDepthProfile.maxMftRecordsCap.toLocaleString()}{' '}
                          {en ? 'records' : '개'}
                        </option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {en
                        ? 'Folder Traversal Cap (FAT/exFAT/$I30)'
                        : '폴더 탐색 큐 상한 (FAT·exFAT·$I30)'}
                    </label>
                    <select
                      value={activeDepthProfile.maxDirQueueCap}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          maxDirQueueCap: Number(e.target.value)
                        }))
                      }
                      className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[64, 128, 512, 1024, 4096, 16384, 32768].map(val => (
                        <option key={val} value={val}>
                          {val.toLocaleString()} {en ? 'dirs' : '개 폴더'}
                          {val === baseDepthProfile.maxDirQueueCap
                            ? en
                              ? ' (Preset)'
                              : ' (프리셋)'
                            : ''}
                        </option>
                      ))}
                      {![64, 128, 512, 1024, 4096, 16384, 32768].includes(
                        activeDepthProfile.maxDirQueueCap
                      ) && (
                        <option value={activeDepthProfile.maxDirQueueCap}>
                          {activeDepthProfile.maxDirQueueCap.toLocaleString()}{' '}
                          {en ? 'dirs' : '개 폴더'}
                        </option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {en ? 'Linux ext4 Group Cap' : 'Linux ext4 블록 그룹 상한'}
                    </label>
                    <select
                      value={activeDepthProfile.ext4MaxGroups}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          ext4MaxGroups: Number(e.target.value)
                        }))
                      }
                      className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[16, 32, 128, 256, 1024, 4096, 8192].map(val => (
                        <option key={val} value={val}>
                          {val.toLocaleString()} {en ? 'groups' : '개 그룹'}
                          {val === baseDepthProfile.ext4MaxGroups
                            ? en
                              ? ' (Preset)'
                              : ' (프리셋)'
                            : ''}
                        </option>
                      ))}
                      {![16, 32, 128, 256, 1024, 4096, 8192].includes(
                        activeDepthProfile.ext4MaxGroups
                      ) && (
                        <option value={activeDepthProfile.ext4MaxGroups}>
                          {activeDepthProfile.ext4MaxGroups.toLocaleString()}{' '}
                          {en ? 'groups' : '개 그룹'}
                        </option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {en
                        ? 'Journal Budget ($UsnJrnl / JBD2)'
                        : '저널 분석 예산 ($UsnJrnl · JBD2)'}
                    </label>
                    <select
                      value={activeDepthProfile.usnBudgetBytes}
                      onChange={e => {
                        const bytesVal = Number(e.target.value);
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          usnBudgetBytes: bytesVal,
                          jbd2BudgetBytes: Math.min(32 * 1024 * 1024, bytesVal * 2)
                        }));
                      }}
                      className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[
                        512 * 1024,
                        1024 * 1024,
                        2 * 1024 * 1024,
                        4 * 1024 * 1024,
                        8 * 1024 * 1024,
                        16 * 1024 * 1024
                      ].map(val => (
                        <option key={val} value={val}>
                          {formatByteSize(val)}
                          {val === baseDepthProfile.usnBudgetBytes
                            ? en
                              ? ' (Preset)'
                              : ' (프리셋)'
                            : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {en ? 'Unallocated Carve Window' : '비할당 시그니처 카빙 범위'}
                    </label>
                    <select
                      value={activeDepthProfile.carveMaxBytes}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          carveMaxBytes: Number(e.target.value)
                        }))
                      }
                      className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[
                        { v: 4 * 1024 * 1024, l: '4 MB' },
                        { v: 16 * 1024 * 1024, l: '16 MB' },
                        { v: 32 * 1024 * 1024, l: '32 MB' },
                        { v: 128 * 1024 * 1024, l: '128 MB' },
                        { v: 512 * 1024 * 1024, l: '512 MB' },
                        { v: 0, l: en ? '100% Full Media' : '전체 미디어 100%' }
                      ].map(item => (
                        <option key={item.v} value={item.v}>
                          {item.l}
                          {item.v === baseDepthProfile.carveMaxBytes
                            ? en
                              ? ' (Preset)'
                              : ' (프리셋)'
                            : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {en ? 'Max Carved Signatures' : '카빙 최대 파일 상한'}
                    </label>
                    <select
                      value={activeDepthProfile.carveMaxFiles}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          carveMaxFiles: Number(e.target.value)
                        }))
                      }
                      className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    >
                      {[60, 120, 250, 1000, 2500, 5000].map(val => (
                        <option key={val} value={val}>
                          {val.toLocaleString()} {en ? 'files' : '개'}
                          {val === baseDepthProfile.carveMaxFiles
                            ? en
                              ? ' (Preset)'
                              : ' (프리셋)'
                            : ''}
                        </option>
                      ))}
                      {![60, 120, 250, 1000, 2500, 5000].includes(
                        activeDepthProfile.carveMaxFiles
                      ) && (
                        <option value={activeDepthProfile.carveMaxFiles}>
                          {activeDepthProfile.carveMaxFiles.toLocaleString()}{' '}
                          {en ? 'files' : '개'}
                        </option>
                      )}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeDepthProfile.enableNtfsOrphanMftCarving}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          enableNtfsOrphanMftCarving: e.target.checked
                        }))
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      {en
                        ? 'NTFS Orphan FILE Record Slack Carving + $MFTMirr Fallback'
                        : 'NTFS 고아 FILE 레코드 카빙 + $MFTMirr 백업 폴백'}
                    </span>
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeDepthProfile.enableNtfsLogFileDeepParse}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          enableNtfsLogFileDeepParse: e.target.checked
                        }))
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      {en
                        ? 'NTFS $LogFile RCRD Transaction Filename Mining'
                        : 'NTFS $LogFile RCRD 트랜잭션 파일명 심층 복원'}
                    </span>
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeDepthProfile.enableExfatDirChainFollow}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          enableExfatDirChainFollow: e.target.checked
                        }))
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      {en
                        ? 'exFAT Fragmented Directory FAT-Chain Traversal'
                        : 'exFAT 단편화 디렉토리 FAT 체인 추적 (NoFatChain=0)'}
                    </span>
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeDepthProfile.enableExt4IndirectBlocks}
                      onChange={e =>
                        setScanDepthOverrides(prev => ({
                          ...prev,
                          enableExt4IndirectBlocks: e.target.checked
                        }))
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      {en
                        ? 'ext4 Indirect & Double-Indirect Block Pointer Traversal'
                        : 'ext4 간접·이중간접 블록 포인터(i_block[12/13]) 복원'}
                    </span>
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <label className="flex items-start gap-2.5 p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] cursor-pointer">
              <input
                type="checkbox"
                checked={includeJournalAndCarving}
                onChange={e => setIncludeJournalAndCarving(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-600"
              />
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {en
                    ? 'NTFS Journal ($UsnJrnl / $LogFile) & Unallocated Carving'
                    : 'NTFS 저널($UsnJrnl/$LogFile) 상관분석 + 비할당 카빙 병행'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Correlate deletion timestamps & recover unlinked/carved raw headers alongside FS trees.'
                    : '삭제 시각 저널 추적과 메타데이터 유실 시그니처 카빙을 동시에 수행합니다.'}
                </div>
              </div>
            </label>
            <label className="flex items-start gap-2.5 p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] cursor-pointer">
              <input
                type="checkbox"
                checked={preserveFolderStructure}
                onChange={e => setPreserveFolderStructure(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-600"
              />
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {en
                    ? 'Preserve Folder Tree & Recovery Manifest'
                    : '원본 폴더 구조 유지 복구 및 무결성 매니페스트 생성'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Recreate deleted/orphan directory trees and export recovery_manifest.json (CRC32 + LBA).'
                    : '재구성된 디렉토리 계층을 그대로 저장하고 CRC32·충돌 진단 JSON 매니페스트를 포함합니다.'}
                </div>
              </div>
            </label>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {en
              ? 'Parses NTFS ($MFT, $I30 B-tree slack, $Bitmap, $UsnJrnl/$LogFile), FAT32 0xE5, exFAT, and Linux ext4 (inodes, extent tree 0xF30A, JBD2 journal), with 0x00 zero-padding over bad sectors.'
              : 'NTFS($MFT·$I30 인덱스 B-트리·$Bitmap·$UsnJrnl/$LogFile), FAT32 0xE5, exFAT, Linux ext4(아이노드·0xF30A 익스텐트·JBD2 저널)를 통합 파싱하며, 배드섹터 중첩 구간은 0x00 패딩 복구 및 컨테이너 무결성 자동 검증을 수행합니다.'}
          </p>
        </div>
      )}

      {activeScenario === 'formatted_drive' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {en ? 'File Type Filter' : '카빙 대상 파일 필터'}
              </label>
              <select
                value={fileFilterType}
                onChange={e => setFileFilterType(e.target.value)}
                className="w-full p-2.5 rounded-md text-xs bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-700"
              >
                <option value="all">
                  {en
                    ? 'All 24+ Supported Signatures'
                    : '전체 지원 시그니처 (24종 · OOXML/OLE2/RAW 포함)'}
                </option>
                <option value="photos">
                  {en
                    ? 'Photos & Camera RAW (.jpg, .png, .cr2, .nef, .arw, .dng)'
                    : '사진 및 카메라 RAW (.jpg, .png, .cr2, .nef, .arw, .dng)'}
                </option>
                <option value="docs">
                  {en
                    ? 'PDF & Office (.docx, .xlsx, .pptx, .doc, .xls)'
                    : 'PDF 및 오피스 문서 (.docx, .xlsx, .pptx, .doc, .xls)'}
                </option>
                <option value="archives">
                  {en ? 'ZIP / 7z / RAR / GZIP' : 'ZIP / 7z / RAR / GZIP 압축'}
                </option>
                <option value="videos">{en ? 'MP4 / AVI / WAV Media' : '동영상 및 오디오'}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {en ? 'Scan Scope / Window' : '스캔 범위'}
              </label>
              <select
                value={maxScanMb}
                onChange={e => setMaxScanMb(Number(e.target.value))}
                className="w-full p-2.5 rounded-md text-xs font-mono bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-700"
              >
                <option value={8}>8 MB (Fast Scan)</option>
                <option value={32}>32 MB (Standard)</option>
                <option value={128}>128 MB (Deep Scan)</option>
                <option value={512}>512 MB (Extended)</option>
                <option value={0}>
                  {en ? 'Full Media (100% Disk / Image)' : '전체 미디어 100% 스캔 (Full Image)'}
                </option>
              </select>
            </div>
          </div>
        </div>
      )}

      {(activeScenario === 'deleted_files' || activeScenario === 'formatted_drive') && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                {en ? 'Target LBA Range Scope' : '스캔 LBA 구간 지정'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {en
                  ? 'Restrict scanning to a detected partition or custom Start/End LBA bounds to speed up large-disk recovery.'
                  : '대용량 드라이브에서 전체 스캔 대신 특정 파티션 또는 사용자 지정 LBA 구간만 정밀 스캔합니다.'}
              </div>
            </div>
            <button
              type="button"
              disabled={isProbingScopePartitions || !hasMediaTarget}
              onClick={onProbeScopePartitions}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isProbingScopePartitions
                ? en
                  ? 'Probing...'
                  : '파티션 탐지 중...'
                : en
                ? 'Detect Partitions'
                : '파티션 목록 빠른 탐지'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-slate-200/60 dark:bg-slate-900 w-fit">
            <button
              type="button"
              onClick={() => setScanScopeMode('full_media')}
              className={`px-3 py-1 rounded text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                scanScopeMode === 'full_media'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {en ? 'Full Media' : '전체 미디어'}
            </button>
            <button
              type="button"
              onClick={() => setScanScopeMode('partition')}
              className={`px-3 py-1 rounded text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                scanScopeMode === 'partition'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {en ? 'Partition Range' : '파티션 범위'}
            </button>
            <button
              type="button"
              onClick={() => setScanScopeMode('custom_lba')}
              className={`px-3 py-1 rounded text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                scanScopeMode === 'custom_lba'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {en ? 'Custom LBA' : '사용자 지정 LBA'}
            </button>
          </div>

          {scanScopeMode === 'partition' && (
            <div>
              {probedScopePartitions.length > 0 ? (
                <select
                  value={selectedScopePartitionIdx}
                  onChange={e => setSelectedScopePartitionIdx(Number(e.target.value))}
                  className="w-full p-2 rounded-md text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                >
                  {probedScopePartitions.map((p, idx) => (
                    <option key={`${p.startLba}-${idx}`} value={idx}>
                      {p.label}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Click "Detect Partitions" above to list MBR/GPT/VBR bounds, or switch to Custom LBA.'
                    : '"파티션 목록 빠른 탐지"를 누르거나 사용자 지정 LBA로 직접 구간을 입력하세요.'}
                </div>
              )}
            </div>
          )}

          {scanScopeMode === 'custom_lba' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  {en ? 'Start LBA' : '시작 LBA (Start LBA)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={customStartLba}
                  onChange={e => setCustomStartLba(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full p-2 rounded-md font-mono tabular-nums text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  {en ? 'End LBA (0 = To Media EOF)' : '종료 LBA (0 = 미디어 끝까지)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={customEndLba}
                  onChange={e => setCustomEndLba(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full p-2 rounded-md font-mono tabular-nums text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {activeScenario === 'lost_partition' && (
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {en
                ? 'Full-Disk Partition & Superblock Scan Depth'
                : '사라진 드라이브(파티션) 찾는 깊이'}
            </label>
            <select
              value={scanDepth}
              onChange={e => setScanDepth(e.target.value as ScanDepthMode)}
              className="w-full p-2.5 rounded-md text-xs bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            >
              <option value="standard">
                {en
                  ? 'Fast Alignment Probe (LBA 0..33 + Tail Backup GPT + 1MB Coarse Stride)'
                  : '빠른 기본 찾기 (앞·뒤 백업 목차 + 1MB 주요 경계 우선 탐색)'}
              </option>
              <option value="deep">
                {en
                  ? 'Standard Full-Disk Scan (Full Media 1MB Stride + Smart Volume Jump)'
                  : '꼼꼼 전체 찾기 (디스크 처음부터 끝까지 1MB 간격 전체 탐색)'}
              </option>
              <option value="full">
                {en
                  ? 'Forensic Exhaustive Scan (64KB Sector Stride + Btrfs +64KB Probe)'
                  : '초정밀 샅샅이 찾기 (64KB 촘촘한 간격 + 손상 백업 흔적 탐색)'}
              </option>
            </select>
            {depthRecommendation.targetScopeBytes > 0 && (
              <div className="mt-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {depthRecommendation.interfaceLabel} ·{' '}
                {formatByteSize(depthRecommendation.targetScopeBytes)} · {en ? 'Est.' : '예상'}{' '}
                {en
                  ? depthRecommendation.estimates[scanDepth].estimatedLabelEn
                  : depthRecommendation.estimates[scanDepth].estimatedLabelKo}
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex items-start gap-2.5 p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] cursor-pointer">
              <input
                type="checkbox"
                checked={partitionIncludeBackupGpt}
                onChange={e => setPartitionIncludeBackupGpt(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-600"
              />
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {en
                    ? 'Backup GPT & Tail NTFS Boot Sector Recovery'
                    : '디스크 끝 백업 목차(Backup GPT · VBR)에서 복원'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Recovers entries from tail EFI PART arrays & NTFS end-of-volume boot sectors even if LBA 0..33 was wiped.'
                    : '앞부분 목차가 지워져도 디스크 맨 뒤에 남아 있는 백업 목차로 드라이브 구역을 되살립니다.'}
                </div>
              </div>
            </label>
            <label className="flex items-start gap-2.5 p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] cursor-pointer">
              <input
                type="checkbox"
                checked={partitionIncludeMultiFs}
                onChange={e => setPartitionIncludeMultiFs(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-600"
              />
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {en
                    ? 'Multi-OS Superblock Decoder (ext4 · XFS · Btrfs · APFS · HFS+)'
                    : 'Mac · 리눅스 · NAS 드라이브 형식도 함께 찾기'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {en
                    ? 'Detects NTFS, FAT32, exFAT VBRs alongside Linux & macOS volume superblocks and grades each A–F.'
                    : '윈도우(NTFS/FAT32/exFAT)뿐 아니라 리눅스(ext4·XFS·Btrfs)·Mac 구역도 찾아 신뢰도 등급(A~F)을 매깁니다.'}
                </div>
              </div>
            </label>
          </div>

          <WizardSafetyGuidePanel
            en={en}
            initialTrack="partition_recovery"
            allowTrackSwitch={true}
            defaultExpanded={true}
            badSectorRanges={badSectorRanges}
            readOnlyLocked={readOnlyLocked}
            onUnlockReadOnly={onUnlockReadOnly}
            onOpenWorkbenchTool={onOpenWorkbenchTool}
            partitionState={{
              canPatchImage: false,
              hasScannedPartitions: false,
              candidateCount: 0,
              selectedCount: 0,
              hasOverlapConflict: false,
              backupConfirmed: false,
              diffAckChecked: false,
              hasSessionRollback: false
            }}
          />
        </div>
      )}

      {activeScenario !== 'lost_partition' && badSectorRanges.length > 0 && (
        <WizardSafetyGuidePanel
          en={en}
          initialTrack="sector_remap"
          allowTrackSwitch={true}
          defaultExpanded={false}
          badSectorRanges={badSectorRanges}
          readOnlyLocked={readOnlyLocked}
          onUnlockReadOnly={onUnlockReadOnly}
          onOpenWorkbenchTool={onOpenWorkbenchTool}
        />
      )}

      {!isEverydayWizardScenario(activeScenario) && (
        <div className="p-3.5 rounded-md border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-amber-800 dark:text-amber-300 font-semibold">
            {en
              ? 'This legacy scenario now runs directly in the Expert Recovery Workbench without Wizard duplication.'
              : '선택한 작업은 이제 중복 없는 전문가 워크벤치에서 실행됩니다. 일반 복구 시나리오를 선택하거나 1단계에서 도구를 열어주세요.'}
          </span>
          <button
            type="button"
            onClick={onBackToStep1}
            className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer whitespace-nowrap"
          >
            {en ? 'Back to Step 1' : '1단계로 이동'}
          </button>
        </div>
      )}
    </div>
  );
};
