/**
 * @file WizardStep4ScenarioBanners.tsx
 * @brief Step 4 status/escalation/export banners, scenario-specific result panes
 *        (Lost Partition Workbench, ddrescue clone, bit carving, MFT trace, sanitize),
 *        BitLocker/LUKS unlock callouts, and execution log drawer extracted from UserRecoveryWizardModal.
 * @license Apache-2.0
 */

import React from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Download,
  FileText,
  HardDrive,
  KeyRound,
  Lock,
  ShieldAlert,
  Wrench
} from 'lucide-react';
import {
  formatByteSize,
  MountedPatchOutcome,
  RecoveredPartitionArtifact,
  ScanContinuationState,
  ScanDepthCustomOverrides,
  ScanDepthMode,
  ScanDepthProfile,
  triggerBlobDownload
} from '../../utils/realRecoveryEngine';
import type { PartitionPatchPlan } from '../../utils/partitionEnhancements';
import type { WizardResultSummary } from '../../utils/scanResultDocument';
import type { RecoveryToolTab, RecoveryUiMode } from '../../types';
import { PartitionRecoveryWorkbench } from '../PartitionRecoveryWorkbench';
import { WizardSafetyGuidePanel } from './WizardSafetyGuidePanel';
import type { LoadedScanDocMetadata, WizardExportProgressState } from '../../hooks/useWizardExportAndDocuments';
import type { SavedPartitionWorkbenchState } from '../../hooks/useWizardScanRunner';

export interface WizardStep4ScenarioBannersProps {
  en: boolean;
  isExecuting: boolean;
  wizardUiMode: RecoveryUiMode;
  resultSummary: WizardResultSummary | null;
  scanContinuationState: ScanContinuationState | null;
  loadedScanDocMeta: LoadedScanDocMetadata | null;
  activeDepthProfile: ScanDepthProfile;
  onEscalateScanDepth: (nextDepth: ScanDepthMode, nextOverrides?: ScanDepthCustomOverrides) => void;
  isExportingSelection: boolean;
  exportProgress: WizardExportProgressState | null;
  onCancelExport: () => void;
  exportNotice: string | null;
  lastDamageAuditText: string | null;
  patchedImageOutcome: MountedPatchOutcome | null;
  savedPartitionWorkbench: SavedPartitionWorkbenchState | null;
  onReturnToPartitionWorkbench: () => void;
  hasBaseMediaTarget: boolean;
  onOpenUnlockModal: () => void;
  // Lost Partition Workbench
  canPatchImage: boolean;
  readOnlyLocked: boolean;
  onUnlockReadOnly?: () => void;
  selectedPartitionIds: Set<string>;
  onTogglePartitionSelection: (id: string) => void;
  onSelectOptimalNonOverlappingPartitions: () => void;
  onSelectAllPartitions: (selectAll: boolean) => void;
  patchTargetScheme: 'GPT' | 'MBR';
  onChangePatchTargetScheme: (scheme: 'GPT' | 'MBR') => void;
  activePartitionPatchPlan: PartitionPatchPlan | null;
  partitionBackupConfirmed: boolean;
  partitionDiffAckChecked: boolean;
  onToggleDiffAck: (checked: boolean) => void;
  onDownloadPartitionBackupSnapshot: () => void;
  onApplyVerifiedPartitionPatch: () => void;
  onRollbackPatchedPartitionTable: () => void;
  hasSessionRollback: boolean;
  isApplyingPartitionPatch: boolean;
  onBrowsePartitionFiles: (partition: RecoveredPartitionArtifact) => void;
  // Sanitize
  wipeTargetLba: number;
  onApplySanitizePatchNow: () => void;
  // Safety Playbook links
  badSectorRanges?: ReadonlyArray<{ startLba: number; endLba: number }>;
  onOpenWorkbenchTool?: (tool: RecoveryToolTab) => void;
}

export const WizardStep4ScenarioBanners: React.FC<WizardStep4ScenarioBannersProps> = ({
  en,
  isExecuting,
  wizardUiMode,
  resultSummary,
  scanContinuationState,
  loadedScanDocMeta,
  activeDepthProfile,
  onEscalateScanDepth,
  isExportingSelection,
  exportProgress,
  onCancelExport,
  exportNotice,
  lastDamageAuditText,
  patchedImageOutcome,
  savedPartitionWorkbench,
  onReturnToPartitionWorkbench,
  hasBaseMediaTarget,
  onOpenUnlockModal,
  canPatchImage,
  readOnlyLocked,
  onUnlockReadOnly,
  selectedPartitionIds,
  onTogglePartitionSelection,
  onSelectOptimalNonOverlappingPartitions,
  onSelectAllPartitions,
  patchTargetScheme,
  onChangePatchTargetScheme,
  activePartitionPatchPlan,
  partitionBackupConfirmed,
  partitionDiffAckChecked,
  onToggleDiffAck,
  onDownloadPartitionBackupSnapshot,
  onApplyVerifiedPartitionPatch,
  onRollbackPatchedPartitionTable,
  hasSessionRollback,
  isApplyingPartitionPatch,
  onBrowsePartitionFiles,
  wipeTargetLba,
  onApplySanitizePatchNow,
  badSectorRanges = [],
  onOpenWorkbenchTool
}) => {
  return (
    <>
      {!isExecuting &&
        resultSummary?.type === 'deleted_files' &&
        resultSummary.coverageReport &&
        resultSummary.coverageReport.isTruncated && (
          <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {en
                    ? `Scan Depth Cap Reached (${resultSummary.coverageReport.overallCoveragePct}% overall coverage)`
                    : `일부 탐색 단계가 깊이 상한에 도달했습니다 (전체 커버리지 ${resultSummary.coverageReport.overallCoveragePct}%)`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-amber-900/90 dark:text-amber-200/90">
                {resultSummary.coverageReport.stages.map(st => (
                  <span key={st.stage}>
                    {en ? st.labelEn : st.labelKo}: <strong>{st.coveragePct}%</strong>
                    {st.truncated && st.skippedCount > 0
                      ? en
                        ? ` (${st.skippedCount.toLocaleString()} skipped)`
                        : ` (미탐색 ${st.skippedCount.toLocaleString()})`
                      : ''}
                  </span>
                ))}
              </div>
            </div>
            {scanContinuationState && !loadedScanDocMeta && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {resultSummary.coverageReport.nextRecommendedDepth ? (
                  <button
                    type="button"
                    onClick={() =>
                      onEscalateScanDepth(
                        resultSummary.coverageReport!.nextRecommendedDepth!,
                        {}
                      )
                    }
                    className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {resultSummary.coverageReport.nextRecommendedDepth === 'deep'
                        ? en
                          ? 'Resume Remaining Regions (Deep Scan)'
                          : '미탐색 구간 이어서 확장 스캔 (심층 정밀)'
                        : en
                        ? 'Resume Remaining Regions (Full Exhaustive)'
                        : '미탐색 구간 이어서 확장 스캔 (전체 전수)'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      onEscalateScanDepth('full', {
                        maxMftRecordsCap: activeDepthProfile.maxMftRecordsCap * 2,
                        maxDirQueueCap: activeDepthProfile.maxDirQueueCap * 2,
                        ext4MaxGroups: activeDepthProfile.ext4MaxGroups * 2,
                        carveMaxBytes: 0,
                        carveMaxFiles: Math.min(10000, activeDepthProfile.carveMaxFiles * 2)
                      })
                    }
                    className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {en
                        ? 'Double Caps & Resume Remaining Regions'
                        : '세부 상한 2배 확장 후 미탐색 구간 이어서 스캔'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

      {loadedScanDocMeta && (
        <div className="p-2.5 rounded-md border border-blue-500/30 bg-blue-500/10 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-800 dark:text-blue-200">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="truncate">
              <strong>{loadedScanDocMeta.fileName}</strong>
              {' · '}
              {en
                ? `Scan-free recovery active (${loadedScanDocMeta.embeddedCount}/${loadedScanDocMeta.totalCount} embedded · Source: ${loadedScanDocMeta.targetLabel})`
                : `문서 기반 즉시 복구 모드 (${loadedScanDocMeta.embeddedCount}/${loadedScanDocMeta.totalCount}개 내장 페이로드 · 원본: ${loadedScanDocMeta.targetLabel})`}
            </span>
          </div>
          <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
            {loadedScanDocMeta.createdAtIso.replace('T', ' ').slice(0, 19)}
          </span>
        </div>
      )}

      {isExportingSelection && exportProgress && (
        <div className="p-2.5 rounded-md border border-blue-500/30 bg-blue-500/10 space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-blue-700 dark:text-blue-300 truncate max-w-[420px]">
              {en ? 'Streaming Recovery:' : '스트리밍 직접 추출:'}{' '}
              <span className="font-mono">{exportProgress.currentFile}</span> (
              {exportProgress.fileIndex}/{exportProgress.totalFiles})
            </span>
            <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
              <span>
                {formatByteSize(exportProgress.bytesWritten)} /{' '}
                {formatByteSize(exportProgress.totalBytes)}
              </span>
              {(exportProgress.retries > 0 || exportProgress.zeroPaddedSectors > 0) && (
                <span className="text-amber-600 dark:text-amber-400">
                  {en
                    ? `Retry ${exportProgress.retries} · 0x00 Pad ${exportProgress.zeroPaddedSectors}s`
                    : `재시도 ${exportProgress.retries}회 · 0x00 패딩 ${exportProgress.zeroPaddedSectors}s`}
                </span>
              )}
              <button
                type="button"
                onClick={onCancelExport}
                className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold cursor-pointer"
              >
                {en ? 'Stop' : '중단'}
              </button>
            </div>
          </div>
          <div className="h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-150"
              style={{
                width: `${
                  exportProgress.totalBytes > 0
                    ? Math.min(100, Math.round((exportProgress.bytesWritten / exportProgress.totalBytes) * 100))
                    : 0
                }%`
              }}
            />
          </div>
        </div>
      )}

      {exportNotice && (
        <div
          className={`p-2.5 rounded-md border text-xs flex flex-wrap items-center justify-between gap-2 ${
            exportNotice.includes('Overwrite Protection') || exportNotice.includes('동일 드라이브')
              ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300 font-semibold'
              : exportNotice.includes('WinPE RAM')
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 font-medium'
              : 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            {(exportNotice.includes('Overwrite Protection') ||
              exportNotice.includes('동일 드라이브') ||
              exportNotice.includes('WinPE RAM')) && (
              <ShieldAlert className="w-4 h-4 shrink-0" />
            )}
            <span>{exportNotice}</span>
          </span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {lastDamageAuditText && (
              <button
                type="button"
                onClick={() =>
                  triggerBlobDownload(
                    lastDamageAuditText,
                    `damage_audit_report_${Date.now()}.txt`,
                    'text/plain'
                  )
                }
                className="px-2.5 py-1 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
              >
                <FileText className="w-3 h-3" />
                <span>{en ? 'Damage Audit Log (.txt)' : '손상 감사 로그 (.txt)'}</span>
              </button>
            )}
            {patchedImageOutcome && (
              <button
                type="button"
                onClick={() => triggerBlobDownload(patchedImageOutcome.blob, patchedImageOutcome.fileName)}
                className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                <span>{en ? 'Download Patched .img' : '수정된 .img 다운로드'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {savedPartitionWorkbench && resultSummary?.type === 'deleted_files' && (
        <div className="p-2.5 rounded-md border border-blue-500/40 bg-blue-500/10 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-blue-800 dark:text-blue-200 font-semibold">
            <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>
              {en
                ? `Browsing internal files inside ${savedPartitionWorkbench.partitionLabel}`
                : `파티션 [${savedPartitionWorkbench.partitionLabel}] 내부 파일 탐색 모드`}
            </span>
          </div>
          <button
            type="button"
            disabled={isExecuting}
            onClick={onReturnToPartitionWorkbench}
            className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{en ? 'Back to Partition Workbench' : '파티션 작업대로 돌아가기'}</span>
          </button>
        </div>
      )}

      {resultSummary?.type === 'lost_partition' && (
        <>
          {resultSummary.result.encryptedVolumes && resultSummary.result.encryptedVolumes.length > 0 && (
            <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 min-w-0">
                <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="font-semibold truncate">
                  {en
                    ? `Encrypted partition detected (${resultSummary.result.encryptedVolumes.map(v => v.kind).join(', ')}) — unlock in RAM to inspect internal filesystems.`
                    : `암호화된 파티션 감지 (${resultSummary.result.encryptedVolumes.map(v => v.kind).join(', ')}) — 잠금 해제 후 내부 파일시스템($MFT·FAT32·ext4) 탐색 가능`}
                </span>
              </div>
              {hasBaseMediaTarget && (
                <button
                  type="button"
                  onClick={onOpenUnlockModal}
                  className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{en ? 'Unlock Encrypted Partition' : '복구 키·암호로 잠금 해제'}</span>
                </button>
              )}
            </div>
          )}
          {(() => {
            const chosen = resultSummary.result.partitions.filter((p, idx) =>
              selectedPartitionIds.has(p.id || `part-${p.startLba}-${p.scheme}-${idx + 1}`)
            );
            let selectedHasOverlap = false;
            for (let i = 0; i < chosen.length && !selectedHasOverlap; i++) {
              for (let j = i + 1; j < chosen.length; j++) {
                if (chosen[i].startLba <= chosen[j].endLba && chosen[j].startLba <= chosen[i].endLba) {
                  selectedHasOverlap = true;
                  break;
                }
              }
            }
            return (
              <WizardSafetyGuidePanel
                en={en}
                initialTrack="partition_recovery"
                allowTrackSwitch={true}
                defaultExpanded={selectedHasOverlap || !partitionBackupConfirmed}
                badSectorRanges={badSectorRanges}
                readOnlyLocked={readOnlyLocked}
                onUnlockReadOnly={onUnlockReadOnly}
                onOpenWorkbenchTool={onOpenWorkbenchTool}
                onDownloadPartitionBackupSnapshot={onDownloadPartitionBackupSnapshot}
                partitionState={{
                  canPatchImage,
                  hasScannedPartitions: true,
                  candidateCount: resultSummary.result.partitions.length,
                  selectedCount: selectedPartitionIds.size,
                  hasOverlapConflict: selectedHasOverlap,
                  backupConfirmed: partitionBackupConfirmed,
                  diffAckChecked: partitionDiffAckChecked,
                  hasSessionRollback
                }}
              />
            );
          })()}
          <PartitionRecoveryWorkbench
            en={en}
            uiMode={wizardUiMode}
            result={resultSummary.result}
            canPatchImage={canPatchImage}
            readOnlyLocked={readOnlyLocked}
            onUnlockReadOnly={onUnlockReadOnly}
            selectedPartitionIds={selectedPartitionIds}
            onTogglePartitionId={onTogglePartitionSelection}
            onSelectOptimalNonOverlapping={onSelectOptimalNonOverlappingPartitions}
            onSelectAllPartitions={onSelectAllPartitions}
            patchTargetScheme={patchTargetScheme}
            onChangePatchTargetScheme={onChangePatchTargetScheme}
            patchPlan={activePartitionPatchPlan}
            backupConfirmed={partitionBackupConfirmed}
            diffAckChecked={partitionDiffAckChecked}
            onToggleDiffAck={onToggleDiffAck}
            onDownloadBackupSnapshot={onDownloadPartitionBackupSnapshot}
            onApplyVerifiedPatch={onApplyVerifiedPartitionPatch}
            onRollbackPatchedImage={onRollbackPatchedPartitionTable}
            hasSessionRollback={hasSessionRollback}
            isApplyingPatch={isApplyingPartitionPatch}
            onBrowsePartitionFiles={onBrowsePartitionFiles}
          />
        </>
      )}

      {resultSummary?.type === 'bad_sector_clone' && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="font-mono font-bold tabular-nums">
            LBA {resultSummary.result.rangeStartLba.toLocaleString()}~{resultSummary.result.rangeEndLba.toLocaleString()} ·{' '}
            {formatByteSize(resultSummary.result.clonedBytesCount)} ({resultSummary.result.plan.intervals.length} intervals)
          </div>
          <div className="flex items-center gap-2">
            {resultSummary.result.clonedSliceBytes && resultSummary.result.clonedSliceBytes.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  triggerBlobDownload(
                    resultSummary.result.clonedSliceBytes!,
                    `Clone_LBA_${resultSummary.result.rangeStartLba}_${resultSummary.result.rangeEndLba}.img`
                  )
                }
                className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Download className="w-3 h-3" />
                <span>{en ? 'Download .img' : '이미지(.img) 저장'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                triggerBlobDownload(
                  resultSummary.result.mapJsonContent,
                  `Clone_LBA_${resultSummary.result.rangeStartLba}.map.json`,
                  'application/json'
                )
              }
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Download className="w-3 h-3" />
              <span>{en ? 'Download .map.json' : '도메인 맵(.map.json) 저장'}</span>
            </button>
          </div>
        </div>
      )}

      {resultSummary?.type === 'carving' && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
          <span className="font-bold text-blue-600 dark:text-blue-400">
            {resultSummary.report.signatureName} (.{resultSummary.report.fileExtension}) · {resultSummary.report.confidenceScore}% · Entropy {resultSummary.report.shannonEntropy.toFixed(3)} · CRC32 0x{resultSummary.report.crc32.toString(16).toUpperCase().padStart(8, '0')}
          </span>
        </div>
      )}

      {resultSummary?.type === 'mft' && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] text-xs font-semibold">
          {resultSummary.trace.diagnosticNote}
        </div>
      )}

      {resultSummary?.type === 'sanitize' && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
          <div className="space-y-0.5">
            <span className="font-bold block">
              {en ? 'Single-LBA Pattern Check (NOT NIST Erase Audit):' : '단일 섹터 바이트 비교 (전체 보안 소거 감사 아님):'}{' '}
              {resultSummary.audit.verify.verifiedClean
                ? 'MATCH (0% Diff)'
                : `Mismatch ${(
                    (resultSummary.audit.verify.checkedBytes > 0
                      ? resultSummary.audit.verify.residualNonMatchingBytes /
                        resultSummary.audit.verify.checkedBytes
                      : 0) * 100
                  ).toFixed(2)}%`}
            </span>
            <span className="text-[10px] font-sans text-amber-700 dark:text-amber-300 block">
              {en
                ? 'Compares 1 LBA only; cannot verify full-disk or SSD/NVMe FTL erasure.'
                : '지정한 1개 섹터만 비교하므로 전체 디스크·SSD/NVMe 보안 소거를 입증하지 못합니다.'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-sans">
            {canPatchImage && (
              <button
                type="button"
                disabled={readOnlyLocked}
                onClick={onApplySanitizePatchNow}
                className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Wrench className="w-3 h-3" />
                <span>
                  {readOnlyLocked
                    ? en ? 'Locked (Read-Only)' : '읽기 전용 잠금됨'
                    : en ? 'Apply Single-LBA Patch & Verify' : '마운트 이미지에 단일 섹터 패치·비교'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                triggerBlobDownload(
                  resultSummary.audit.certificateJson,
                  `Single_LBA_Check_${wipeTargetLba}.json`,
                  'application/json'
                )
              }
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Download className="w-3 h-3" />
              <span>{en ? 'Check Result (.json)' : '단일 섹터 비교 결과 (.json)'}</span>
            </button>
          </div>
        </div>
      )}

      {(resultSummary?.type === 'deleted_files' || resultSummary?.type === 'formatted_drive') &&
        resultSummary.encryptedVolumes &&
        resultSummary.encryptedVolumes.length > 0 && (
          <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-start justify-between gap-3 text-xs">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="font-bold text-amber-800 dark:text-amber-300">
                  {en
                    ? `Encrypted Volume Detected (${resultSummary.encryptedVolumes.map(v => v.kind).join(', ')}) — Decryption Key Required`
                    : `암호화된 볼륨 시그니처 감지 (${resultSummary.encryptedVolumes.map(v => v.kind).join(', ')}) — 잠금 해제 필요`}
                </div>
                <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                  {en
                    ? 'Encrypted BitLocker or LUKS ciphertext cannot be parsed directly. Unlock the volume in volatile RAM using your BitLocker 48-digit recovery key or LUKS passphrase, then re-scan immediately.'
                    : 'BitLocker 또는 LUKS로 암호화된 볼륨은 복구 키(48자리)나 암호로 잠금을 해제한 후 내부 파일시스템($MFT·FAT32·ext4)을 복호화하여 스캔할 수 있습니다.'}
                </p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-amber-800 dark:text-amber-300 tabular-nums pt-0.5">
                  {resultSummary.encryptedVolumes.map((ev, i) => (
                    <span key={`${ev.kind}-${ev.startLba}-${i}`}>
                      [{ev.kind}] LBA {ev.startLba.toLocaleString()}~{ev.endLba.toLocaleString()} ({ev.note})
                    </span>
                  ))}
                </div>
              </div>
            </div>
            {hasBaseMediaTarget && (
              <button
                type="button"
                onClick={onOpenUnlockModal}
                className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{en ? 'Enter Recovery Key / Passphrase' : '복구 키·암호로 잠금 해제'}</span>
              </button>
            )}
          </div>
        )}
    </>
  );
};

export interface WizardStep4ExecutionLogProps {
  en: boolean;
  wizardUiMode: RecoveryUiMode;
  logExpanded: boolean;
  onToggleLogExpanded: () => void;
  executionLog: string[];
}

export const WizardStep4ExecutionLog: React.FC<WizardStep4ExecutionLogProps> = ({
  en,
  wizardUiMode,
  logExpanded,
  onToggleLogExpanded,
  executionLog
}) => {
  if (wizardUiMode === 'expert' || logExpanded) {
    return (
      <div className="border border-slate-800 rounded-md bg-slate-900 overflow-hidden">
        <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[11px] font-mono text-slate-400">
          <span>
            {en ? `Execution Log (${executionLog.length} lines)` : `실행 로그 (${executionLog.length}줄)`}
          </span>
          <button
            type="button"
            onClick={onToggleLogExpanded}
            className="text-blue-400 hover:text-blue-300 cursor-pointer"
          >
            {logExpanded ? (en ? 'Compact' : '접기') : (en ? 'Expand Log' : '로그 크게 보기')}
          </button>
        </div>
        <div
          className={`p-3 text-slate-300 font-mono text-[11px] overflow-y-auto space-y-0.5 ${
            logExpanded ? 'max-h-72' : 'max-h-28'
          }`}
        >
          {executionLog.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      </div>
    );
  }
  if (executionLog.length > 0) {
    return (
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onToggleLogExpanded}
          className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
        >
          {en
            ? `Show scan activity log (${executionLog.length})`
            : `스캔 작업 기록 펼치기 (${executionLog.length}줄)`}
        </button>
      </div>
    );
  }
  return null;
};
