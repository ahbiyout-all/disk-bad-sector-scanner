/**
 * @file BadSectorRepairPanel.tsx
 * @brief Advanced Bad Sector Repair & Sector Zero-Filling tool embedded in the Recovery Workbench.
 *        Supports unreadable LBA range queueing, merging, read-only verification, 0x00/0xFF/2-pass
 *        pattern zero-filling with read-back verification, safety gates, and CSV/JSON audit export.
 * @license Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Binary,
  CheckCircle2,
  Download,
  FileJson,
  HardDrive,
  Lock,
  Merge,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Trash2,
  Unlock,
  Wrench
} from 'lucide-react';
import type {
  AppLocale,
  DiskDrive,
  ErrorLogItem,
  SavedScanRecord,
  SectorBlock
} from '../types';
import {
  BadLbaRange,
  buildRepairReportCsv,
  buildRepairReportJson,
  clampChunkSectors,
  collectUnreadableRangesFromSources,
  computeOptimalSafeRepairProfile,
  estimateRepairWorkload,
  evaluateRepairWriteSafety,
  executeBadSectorRangeRepair,
  formatBytesHuman,
  makeRangeId,
  mergeAdjacentLbaRanges,
  parseLbaRangeInput,
  REPAIR_CONFIRMATION_PHRASE,
  RepairExecutionLogEntry,
  RepairPatternId,
  RepairPipelineMode,
  RepairRangeStatus,
  RepairSessionReport
} from '../utils/badSectorRepairEngine';
import { AdaptiveScanTracker, formatScanDuration } from '../utils/scanSpeedAndEta';
import { formatFriendlyDiskLabel } from '../utils/recoveryDisplayLabels';
import { evaluateCloneBeforeRepairReadiness } from '../utils/postScanGuidance';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import { isTauriDesktopRuntime } from '../utils/nativeDriveEngine';
import { ModalNoticeBanner } from './shared/ModalNoticeBanner';
import { ModalEmptyState } from './shared/ModalEmptyState';
import { CloneBeforeRepairGate } from './shared/CloneBeforeRepairGate';

export interface BadSectorRepairPanelProps {
  drive: DiskDrive;
  blocks: SectorBlock[];
  errorLogs: ErrorLogItem[];
  scanRecords: SavedScanRecord[];
  locale: AppLocale;
  readOnlyLocked: boolean;
  onUnlockReadOnly?: () => void;
  isScanning?: boolean;
  initialRange?: { startLba: number; endLba: number } | null;
  onRepairSectors: (
    driveId: string,
    repairedBlockIds: number[],
    latencyByBlockId?: Record<number, number>
  ) => void;
  onOpenHexInspector: (lba: number) => void;
  onOpenLbaCloner: (range: { startLba: number; endLba: number }) => void;
  onBeforeRecoveryAction?: (actionLabel: string) => boolean;
}

type RangeFilter = 'all' | 'pending' | 'repaired' | 'failed';

const SOURCE_LABELS: Record<BadLbaRange['source'], { ko: string; en: string }> = {
  scan_bad: { ko: '스캔 배드', en: 'Scan Bad' },
  scan_critical: { ko: '심각 지연', en: 'Critical' },
  error_log: { ko: '오류 로그', en: 'Error Log' },
  history: { ko: '과거 기록', en: 'History' },
  demo: { ko: '데모 결함', en: 'Demo Fault' },
  manual: { ko: '수동 지정', en: 'Manual' }
};

const STATUS_LABELS: Record<RepairRangeStatus, { ko: string; en: string; cls: string }> = {
  pending: { ko: '대기', en: 'Pending', cls: 'text-slate-600 dark:text-slate-400' },
  running: { ko: '진행 중', en: 'Running', cls: 'text-blue-600 dark:text-blue-400 font-semibold' },
  repaired: { ko: '수복 완료', en: 'Repaired', cls: 'text-emerald-700 dark:text-emerald-400 font-semibold' },
  verified_ok: { ko: '검증 정상', en: 'Verified OK', cls: 'text-emerald-700 dark:text-emerald-400 font-semibold' },
  partial: { ko: '부분 수복', en: 'Partial', cls: 'text-amber-700 dark:text-amber-400 font-semibold' },
  failed: { ko: '실패', en: 'Failed', cls: 'text-rose-700 dark:text-rose-400 font-semibold' },
  skipped: { ko: '건너뜀', en: 'Skipped', cls: 'text-slate-500 dark:text-slate-400' }
};

function triggerTextDownload(content: string, fileName: string, mimeType: string) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const BadSectorRepairPanel: React.FC<BadSectorRepairPanelProps> = ({
  drive,
  blocks,
  errorLogs,
  scanRecords,
  locale,
  readOnlyLocked,
  onUnlockReadOnly,
  isScanning = false,
  initialRange = null,
  onRepairSectors,
  onOpenHexInspector,
  onOpenLbaCloner,
  onBeforeRecoveryAction
}) => {
  const en = locale === 'en';
  const sectorSize = drive.hardwareSpecs?.logicalSectorSize || 512;
  const maxLba = drive.totalSectors > 0 ? drive.totalSectors - 1 : null;
  const isNativePhysicalRepair = isTauriDesktopRuntime() && !isBrowserMountedDrive(drive);

  const [mode, setMode] = useState<RepairPipelineMode>('verify_only');
  const [pattern, setPattern] = useState<RepairPatternId>('zero_00');
  const [chunkSectors, setChunkSectors] = useState<number>(128);
  const [maxRetries, setMaxRetries] = useState<number>(2);
  const [verifyAfterWrite, setVerifyAfterWrite] = useState<boolean>(true);
  const [preserveReadableSectors, setPreserveReadableSectors] = useState<boolean>(true);
  const [bisectOnFailure, setBisectOnFailure] = useState<boolean>(true);
  const [stopOnError, setStopOnError] = useState<boolean>(false);
  const [includeCritical, setIncludeCritical] = useState<boolean>(false);
  const [mergeGap, setMergeGap] = useState<number>(0);

  const [startLbaInput, setStartLbaInput] = useState<string>(
    initialRange ? String(initialRange.startLba) : ''
  );
  const [endLbaInput, setEndLbaInput] = useState<string>(
    initialRange ? String(initialRange.endLba) : ''
  );
  const [inputError, setInputError] = useState<string | null>(null);

  const [ranges, setRanges] = useState<BadLbaRange[]>(() => {
    const detected = collectUnreadableRangesFromSources({
      drive,
      blocks,
      errorLogs,
      scanRecords,
      includeCritical: false
    });
    if (initialRange) {
      const manual: BadLbaRange = {
        id: makeRangeId(initialRange.startLba, initialRange.endLba, 'manual'),
        startLba: Math.max(0, Math.floor(initialRange.startLba)),
        endLba: Math.max(Math.floor(initialRange.startLba), Math.floor(initialRange.endLba)),
        sectorCount: Math.max(1, Math.floor(initialRange.endLba) - Math.floor(initialRange.startLba) + 1),
        source: 'manual',
        status: 'pending',
        label: en ? 'Selected LBA Range' : '지정된 LBA 구간'
      };
      return mergeAdjacentLbaRanges([manual, ...detected], 0, maxLba);
    }
    return detected;
  });

  const [rangeFilter, setRangeFilter] = useState<RangeFilter>('all');
  const [backupConfirmed, setBackupConfirmed] = useState<boolean>(false);
  const [confirmPhrase, setConfirmPhrase] = useState<string>('');

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [progressPct, setProgressPct] = useState<number>(0);
  const [activeLba, setActiveLba] = useState<number | null>(null);
  const [throughputMbSec, setThroughputMbSec] = useState<number>(0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [etaSec, setEtaSec] = useState<number | null>(null);
  const [logs, setLogs] = useState<RepairExecutionLogEntry[]>([]);
  const [lastReport, setLastReport] = useState<RepairSessionReport | null>(null);
  const [hasClonedFirst, setHasClonedFirst] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: 'info' | 'success' | 'warning' | 'danger';
    title: string;
    description?: string;
  } | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const abortRef = useRef<AbortController | null>(null);
  const trackerRef = useRef<AdaptiveScanTracker>(
    new AdaptiveScanTracker({ windowMs: 2500, pauseGapThresholdMs: 1200 })
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // Sync incoming initial range when user navigates from scan map/logs
  useEffect(() => {
    if (!initialRange) return;
    setStartLbaInput(String(initialRange.startLba));
    setEndLbaInput(String(initialRange.endLba));
    setRanges(prev => {
      const manual: BadLbaRange = {
        id: makeRangeId(initialRange.startLba, initialRange.endLba, 'manual'),
        startLba: Math.max(0, Math.floor(initialRange.startLba)),
        endLba: Math.max(Math.floor(initialRange.startLba), Math.floor(initialRange.endLba)),
        sectorCount: Math.max(1, Math.floor(initialRange.endLba) - Math.floor(initialRange.startLba) + 1),
        source: 'manual',
        status: 'pending',
        label: en ? 'Selected LBA Range' : '지정된 LBA 구간'
      };
      return mergeAdjacentLbaRanges([manual, ...prev], 0, maxLba);
    });
  }, [initialRange, en, maxLba]);

  const safety = useMemo(
    () =>
      evaluateRepairWriteSafety({
        drive,
        readOnlyLocked,
        mode,
        isScanning,
        locale
      }),
    [drive, readOnlyLocked, mode, isScanning, locale]
  );

  const optimalProfile = useMemo(
    () => computeOptimalSafeRepairProfile(drive),
    [drive]
  );

  const destructiveSafety = useMemo(
    () =>
      mode === optimalProfile.mode
        ? safety
        : evaluateRepairWriteSafety({
            drive,
            readOnlyLocked,
            mode: optimalProfile.mode,
            isScanning,
            locale
          }),
    [drive, readOnlyLocked, mode, optimalProfile.mode, safety, isScanning, locale]
  );

  const workload = useMemo(
    () =>
      estimateRepairWorkload(
        ranges,
        sectorSize,
        mode,
        pattern,
        drive.hardwareSpecs?.measuredSequentialWriteMbSec
      ),
    [ranges, sectorSize, mode, pattern, drive.hardwareSpecs?.measuredSequentialWriteMbSec]
  );

  const friendlyDisk = useMemo(
    () => formatFriendlyDiskLabel({ drive, en }),
    [drive, en]
  );

  const cloneReadiness = useMemo(
    () =>
      evaluateCloneBeforeRepairReadiness({
        drive,
        mode,
        hasClonedFirst,
        backupConfirmed,
        confirmPhrase,
        readOnlyLocked,
        safetyAllowed: safety.allowed,
        locale
      }),
    [drive, mode, hasClonedFirst, backupConfirmed, confirmPhrase, readOnlyLocked, safety.allowed, locale]
  );

  const confirmationSatisfied =
    !safety.requiresConfirmation ||
    (backupConfirmed && confirmPhrase.trim().toUpperCase() === REPAIR_CONFIRMATION_PHRASE);

  const filteredRanges = useMemo(() => {
    return ranges.filter(r => {
      if (rangeFilter === 'pending') return r.status === 'pending' || r.status === 'running';
      if (rangeFilter === 'repaired') return r.status === 'repaired' || r.status === 'verified_ok';
      if (rangeFilter === 'failed') return r.status === 'failed' || r.status === 'partial';
      return true;
    });
  }, [ranges, rangeFilter]);

  const kpis = useMemo(() => {
    let repairedSectors = 0;
    let failedSectors = 0;
    let bytesWritten = 0;
    for (const r of ranges) {
      if (r.status === 'repaired' || r.status === 'verified_ok') {
        repairedSectors += r.sectorsVerified ?? r.sectorCount;
      } else if (r.status === 'partial') {
        repairedSectors += r.sectorsVerified ?? 0;
        failedSectors += r.sectorsFailed ?? 0;
      } else if (r.status === 'failed') {
        failedSectors += r.sectorsFailed ?? r.sectorCount;
      }
      bytesWritten += r.bytesWritten ?? 0;
    }
    return {
      totalRanges: ranges.length,
      totalSectors: workload.totalSectors,
      logicalBytes: workload.logicalBytes,
      repairedSectors,
      failedSectors,
      bytesWritten
    };
  }, [ranges, workload]);

  const handleImportFromSources = useCallback(
    (withCritical: boolean) => {
      const imported = collectUnreadableRangesFromSources({
        drive,
        blocks,
        errorLogs,
        scanRecords,
        includeCritical: withCritical,
        maxMergeGap: mergeGap
      });
      setRanges(imported);
      setInputError(null);
      setLastReport(null);
      if (imported.length === 0) {
        setStatusMessage({
          tone: 'info',
          title: en ? 'No unreadable LBA ranges detected' : '감지된 읽기 불가 LBA 구간이 없습니다',
          description: en
            ? 'Run a surface scan first or add a target LBA range manually below.'
            : '표면 검사를 먼저 실행하거나 아래에서 LBA 범위를 직접 추가하세요.'
        });
      } else {
        setStatusMessage({
          tone: 'success',
          title: en
            ? `Imported ${imported.length} range(s) from scan diagnostics`
            : `진단 결과에서 ${imported.length}개 LBA 구간을 불러왔습니다`,
          description: en
            ? 'Review each range and clone critical files before running destructive zero-fill.'
            : '제로필 쓰기 전 각 구간을 검토하고, 중요한 데이터는 먼저 ddrescue 클로닝으로 백업하세요.'
        });
      }
    },
    [drive, blocks, errorLogs, scanRecords, mergeGap, en]
  );

  const handleAddManualRange = () => {
    const parsed = parseLbaRangeInput(startLbaInput, endLbaInput, maxLba, locale);
    if (parsed.ok === false) {
      setInputError(parsed.error);
      return;
    }
    setInputError(null);
    const manualRange: BadLbaRange = {
      id: makeRangeId(parsed.startLba, parsed.endLba, 'manual'),
      startLba: parsed.startLba,
      endLba: parsed.endLba,
      sectorCount: parsed.sectorCount,
      source: 'manual',
      status: 'pending',
      label: en ? 'Manual LBA Range' : '수동 지정 LBA 범위'
    };
    setRanges(prev => mergeAdjacentLbaRanges([...prev, manualRange], mergeGap, maxLba));
    setStartLbaInput('');
    setEndLbaInput('');
  };

  const handleMergeRanges = () => {
    setRanges(prev => mergeAdjacentLbaRanges(prev, mergeGap, maxLba));
    setStatusMessage({
      tone: 'info',
      title: en
        ? `Merged overlapping/adjacent ranges (gap ≤ ${mergeGap} sectors)`
        : `겹치거나 인접한 LBA 구간 병합 완료 (허용 간격 ≤ ${mergeGap} 섹터)`
    });
  };

  const handleRemoveRange = (id: string) => {
    setRanges(prev => prev.filter(r => r.id !== id));
  };

  const handleAbort = () => {
    abortRef.current?.abort();
  };

  const handleRun = async (override?: {
    targetRanges?: BadLbaRange[];
    mode?: RepairPipelineMode;
    pattern?: RepairPatternId;
    chunkSectors?: number;
    maxRetries?: number;
    verifyAfterWrite?: boolean;
    preserveReadableSectors?: boolean;
    bisectOnFailure?: boolean;
    backoffRetryMs?: number;
    smartReallocUsed?: boolean;
  }) => {
    const activeRanges = override?.targetRanges ?? ranges;
    const effMode = override?.mode ?? mode;
    const effPattern = override?.pattern ?? pattern;
    const effChunkSectors = clampChunkSectors(override?.chunkSectors ?? chunkSectors);
    const effMaxRetries = override?.maxRetries ?? maxRetries;
    const effVerify = override?.verifyAfterWrite ?? verifyAfterWrite;
    const effPreserve = override?.preserveReadableSectors ?? preserveReadableSectors;
    const effBisect = override?.bisectOnFailure ?? bisectOnFailure;
    const effBackoff = override?.backoffRetryMs ?? (effMode === 'deep_realloc' ? optimalProfile.backoffRetryMs : 0);
    const effSmart = Boolean(override?.smartReallocUsed);

    if (isRunning || activeRanges.length === 0) return;

    const effSafety =
      effMode === mode
        ? safety
        : evaluateRepairWriteSafety({
            drive,
            readOnlyLocked,
            mode: effMode,
            isScanning,
            locale
          });

    if (!effSafety.allowed) {
      setStatusMessage({
        tone: 'danger',
        title: en ? 'Operation blocked by safety guard' : '안전 보호 장치에 의해 차단되었습니다',
        description: effSafety.reason
      });
      return;
    }
    const effConfirmOk =
      !effSafety.requiresConfirmation ||
      (backupConfirmed && confirmPhrase.trim().toUpperCase() === REPAIR_CONFIRMATION_PHRASE);
    if (effMode !== 'verify_only' && !effConfirmOk) {
      setStatusMessage({
        tone: 'warning',
        title: en
          ? `Confirmation required: check backup box and type ${REPAIR_CONFIRMATION_PHRASE}`
          : `확인 필요: 백업 확인 체크 및 "${REPAIR_CONFIRMATION_PHRASE}" 문구를 입력하세요`
      });
      return;
    }
    if (
      effMode !== 'verify_only' &&
      onBeforeRecoveryAction &&
      !onBeforeRecoveryAction(
        effSmart
          ? en
            ? 'One-Click Safe Sector Recovery'
            : '원클릭 안전 배드섹터 복구'
          : en
          ? 'Bad Sector Zero-Fill Repair'
          : '배드섹터 제로필 수복'
      )
    ) {
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    trackerRef.current.reset();

    setIsRunning(true);
    setProgressPct(0);
    setActiveLba(activeRanges[0].startLba);
    setThroughputMbSec(0);
    setElapsedSec(0);
    setEtaSec(null);
    setLogs([]);
    setLastReport(null);
    setStatusMessage(null);
    setRanges(
      activeRanges.map(r => ({
        ...r,
        status: 'pending',
        sectorsAttempted: 0,
        sectorsVerified: 0,
        sectorsFailed: 0,
        bytesWritten: 0,
        detail: undefined
      }))
    );

    try {
      const report = await executeBadSectorRangeRepair(
        drive,
        activeRanges,
        blocks,
        {
          mode: effMode,
          pattern: effPattern,
          chunkSectors: effChunkSectors,
          maxRetries: effMaxRetries,
          verifyAfterWrite: effVerify,
          preserveReadableSectors: effPreserve,
          bisectOnFailure: effBisect,
          backoffRetryMs: effBackoff,
          smartReallocUsed: effSmart,
          stopOnError,
          locale
        },
        {
          signal: controller.signal,
          onProgress: p => {
            if (!isMountedRef.current) return;
            setProgressPct(p.percent);
            setActiveLba(p.currentLba);
            setThroughputMbSec(p.throughputMbSec);

            const snap = trackerRef.current.updateProgress({
              percent: p.percent,
              scannedBytes: p.processedSectors * sectorSize,
              totalTargetBytes: p.totalSectors * sectorSize,
              measuredSpeedMbSec: p.throughputMbSec,
              byteLinearStage: true
            });
            setElapsedSec(snap.activeElapsedSec);
            setEtaSec(snap.etaSeconds);

            if (p.rangeUpdate) {
              const updated = p.rangeUpdate;
              setRanges(prev => prev.map(r => (r.id === updated.id ? updated : r)));
            }
            if (p.log) {
              const entry = p.log;
              setLogs(prev => [...prev.slice(-199), entry]);
            }
          }
        }
      );

      if (!isMountedRef.current) return;
      setLastReport(report);
      if (report.repairedBlockIds.length > 0 && effMode !== 'verify_only' && !report.aborted) {
        onRepairSectors(drive.id, report.repairedBlockIds, report.latencyByBlockId);
      }

      const preservedNote =
        report.preservedSectors && report.preservedSectors > 0
          ? en
            ? ` · ${report.preservedSectors.toLocaleString()} healthy sector(s) preserved`
            : ` · 정상 섹터 ${report.preservedSectors.toLocaleString()}개 보존`
          : '';
      const isolatedNote =
        report.isolatedBadLbas && report.isolatedBadLbas.length > 0
          ? en
            ? ` · ${report.isolatedBadLbas.length} exact bad LBA(s) isolated`
            : ` · 손상 LBA ${report.isolatedBadLbas.length}개 정밀 분리`
          : '';

      if (report.unsupportedReason) {
        setStatusMessage({
          tone: 'warning',
          title: en ? 'Hardware I/O backend unavailable' : '물리 I/O 백엔드 연결 필요',
          description: report.unsupportedReason
        });
      } else if (report.aborted) {
        setStatusMessage({
          tone: 'warning',
          title: en ? 'Repair session aborted by user' : '작업이 사용자에 의해 중단되었습니다',
          description: en
            ? `Processed ${report.rangesProcessed} range(s) before abort.${preservedNote}`
            : `중단 전 ${report.rangesProcessed}개 구간이 처리되었습니다.${preservedNote}`
        });
      } else if (report.sectorsFailed === 0) {
        setStatusMessage({
          tone: 'success',
          title:
            effMode === 'verify_only'
              ? en
                ? `All ${report.sectorsVerified.toLocaleString()} sector(s) passed read verification`
                : `총 ${report.sectorsVerified.toLocaleString()}개 섹터 읽기 검증 정상 완료`
              : en
              ? `Safe recovery complete (${report.sectorsRepaired.toLocaleString()} repaired${preservedNote})`
              : `안전 복구 완료 (수복 ${report.sectorsRepaired.toLocaleString()}개${preservedNote})`,
          description:
            report.bytesWritten > 0
              ? en
                ? `Total written: ${formatBytesHuman(report.bytesWritten)}. Export the audit report if needed.`
                : `총 기록량: ${formatBytesHuman(report.bytesWritten)}. 필요 시 감사 리포트를 내려받으세요.`
              : en
              ? 'All targeted sectors were already readable; no destructive writes were performed.'
              : '대상 섹터가 모두 정상 읽기가 가능하여 덮어쓰기를 생략하고 보존했습니다.'
        });
      } else {
        setStatusMessage({
          tone: 'warning',
          title: en
            ? `Completed with ${report.sectorsFailed.toLocaleString()} failed sector(s)${isolatedNote}`
            : `${report.sectorsFailed.toLocaleString()}개 실패 섹터가 남아 있습니다${isolatedNote}`,
          description: en
            ? `Unrecoverable sectors likely indicate physical media damage.${preservedNote} Clone remaining healthy data immediately and replace the drive.`
            : `수복되지 않은 섹터는 물리적 매체 손상 가능성이 높습니다.${preservedNote} 정상 데이터를 즉시 클로닝 후 드라이브 교체를 권장합니다.`
        });
      }
    } catch (err) {
      if (isMountedRef.current) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setStatusMessage({
          tone: 'danger',
          title: en ? 'Repair execution failed' : '배드섹터 수복 작업 중 오류 발생',
          description: errMsg
        });
      }
    } finally {
      abortRef.current = null;
      if (isMountedRef.current) {
        setIsRunning(false);
      }
    }
  };

  const handleOneClickSafeRecovery = async () => {
    const targetRanges =
      ranges.length > 0
        ? ranges
        : collectUnreadableRangesFromSources({
            drive,
            blocks,
            errorLogs,
            scanRecords,
            includeCritical,
            maxMergeGap: mergeGap
          });
    if (targetRanges.length === 0) {
      setStatusMessage({
        tone: 'info',
        title: en ? 'No detected bad sectors to recover' : '복구할 배드섹터가 없습니다',
        description: en
          ? 'Run a surface scan first or enter a target LBA range manually.'
          : '먼저 표면 검사를 실행하거나 LBA 구간을 직접 추가해 주세요.'
      });
      return;
    }
    setMode(optimalProfile.mode);
    setPattern(optimalProfile.pattern);
    setChunkSectors(optimalProfile.chunkSectors);
    setMaxRetries(optimalProfile.maxRetries);
    setVerifyAfterWrite(optimalProfile.verifyAfterWrite);
    setPreserveReadableSectors(optimalProfile.preserveReadableSectors);
    setBisectOnFailure(optimalProfile.bisectOnFailure);
    await handleRun({
      targetRanges,
      mode: optimalProfile.mode,
      pattern: optimalProfile.pattern,
      chunkSectors: optimalProfile.chunkSectors,
      maxRetries: optimalProfile.maxRetries,
      verifyAfterWrite: optimalProfile.verifyAfterWrite,
      preserveReadableSectors: optimalProfile.preserveReadableSectors,
      bisectOnFailure: optimalProfile.bisectOnFailure,
      backoffRetryMs: optimalProfile.backoffRetryMs,
      smartReallocUsed: true
    });
  };

  const handleExportCsv = () => {
    const report: RepairSessionReport = lastReport ?? {
      driveId: drive.id,
      driveModel: drive.model,
      executedAt: new Date().toISOString(),
      mode,
      pattern,
      chunkSectors,
      sectorSize,
      rangesProcessed: 0,
      sectorsTargeted: kpis.totalSectors,
      sectorsRepaired: kpis.repairedSectors,
      sectorsVerified: kpis.repairedSectors,
      sectorsFailed: kpis.failedSectors,
      bytesWritten: kpis.bytesWritten,
      aborted: false,
      results: ranges,
      logs,
      repairedBlockIds: [],
      latencyByBlockId: {}
    };
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    triggerTextDownload(
      buildRepairReportCsv(report),
      `DiskSentinel_BadSectorRepair_${stamp}.csv`,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const report: RepairSessionReport = lastReport ?? {
      driveId: drive.id,
      driveModel: drive.model,
      executedAt: new Date().toISOString(),
      mode,
      pattern,
      chunkSectors,
      sectorSize,
      rangesProcessed: 0,
      sectorsTargeted: kpis.totalSectors,
      sectorsRepaired: kpis.repairedSectors,
      sectorsVerified: kpis.repairedSectors,
      sectorsFailed: kpis.failedSectors,
      bytesWritten: kpis.bytesWritten,
      aborted: false,
      results: ranges,
      logs,
      repairedBlockIds: [],
      latencyByBlockId: {}
    };
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    triggerTextDownload(
      buildRepairReportJson(report),
      `DiskSentinel_BadSectorRepair_${stamp}.json`,
      'application/json;charset=utf-8'
    );
  };

  return (
    <div className="space-y-4">
      {/* Safety / Protection Notice Banner */}
      {safety.isDemoDrive ? (
        <ModalNoticeBanner
          tone="demo"
          title={
            en
              ? 'Demo Bad-Sector Image Active (Simulated Faults Only)'
              : '체험용 배드섹터 데모 이미지 활성 (시뮬레이션 전용)'
          }
          description={
            en
              ? 'Zero-filling writes safely to the in-browser 8 MB demo image and never touches physical storage hardware.'
              : '제로필 쓰기는 브라우저 내부 8MB 데모 이미지에만 적용되며 실제 물리 저장장치를 전혀 변경하지 않습니다.'
          }
        />
      ) : !safety.allowed ? (
        <ModalNoticeBanner
          tone={safety.blockedByReadOnly ? 'warning' : 'danger'}
          title={
            safety.blockedByReadOnly
              ? en
                ? 'Forensic Read-Only Lock Active (Write Modes Disabled)'
                : '포렌식 읽기 전용 잠금 활성 (쓰기 모드 차단됨)'
              : en
              ? 'Destructive Sector Writes Blocked on This Target'
              : '현재 대상 드라이브의 섹터 쓰기가 차단되었습니다'
          }
          description={safety.reason}
          action={
            safety.blockedByReadOnly && onUnlockReadOnly ? (
              <button
                type="button"
                onClick={onUnlockReadOnly}
                className="h-7 px-3 rounded-md border border-amber-500/40 bg-amber-600/15 hover:bg-amber-600/25 text-amber-800 dark:text-amber-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Unlock className="w-3.5 h-3.5 shrink-0" />
                <span>{en ? 'Unlock Write Mode' : '쓰기 허용으로 전환'}</span>
              </button>
            ) : undefined
          }
        />
      ) : (
        <ModalNoticeBanner
          tone={mode === 'verify_only' ? 'info' : 'warning'}
          title={
            mode === 'verify_only'
              ? en
                ? 'Non-Destructive Read-Verify Mode Ready'
                : '비파괴 읽기 검증 모드 준비 완료'
              : en
              ? 'Destructive Sector Zero-Fill Armed — Back Up Unreadable Ranges First'
              : '파괴적 섹터 제로필 모드 — 쓰기 전 반드시 백업/클로닝을 먼저 수행하세요'
          }
          description={
            mode === 'verify_only'
              ? en
                ? 'Safely probes each queued LBA range for read errors without modifying any sector bytes.'
                : '섹터 데이터를 변경하지 않고 대기열의 각 LBA 구간을 안전하게 재판독 검증합니다.'
              : en
              ? 'Overwriting bad sectors permanently destroys original data in those LBAs to request firmware reallocation. Note: physical remapping is NOT guaranteed on SMR HDDs, SSDs, NVMe, or USB-bridge drives. (LBA-range batch tool; single-block probe remap is in the Sector Grid modal.)'
              : '배드섹터에 0x00/0xFF를 기록하면 해당 LBA의 기존 데이터가 영구 삭제되며 펌웨어 재할당을 요청합니다. 단, SMR HDD · SSD · NVMe · USB 브릿지에서는 물리 재할당이 보장되지 않습니다. (구간 일괄 수복 전용 · 단일 블록 프로브 수복은 섹터 그리드 수복 모달 사용)'
          }
        />
      )}

      {statusMessage && (
        <ModalNoticeBanner
          tone={statusMessage.tone}
          title={statusMessage.title}
          description={statusMessage.description}
        />
      )}

      {/* 2-Column Split: Controls (Left) & LBA Range Queue (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left: Repair Configuration & Execution Controls */}
        <section className="xl:col-span-5 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-4 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Wrench className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>
                    {en ? 'Repair & Zero-Fill Pipeline' : '배드섹터 수복 · 제로필 파이프라인'}
                  </span>
                </h3>
                <p
                  title={friendlyDisk?.detail || drive.model}
                  className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 truncate"
                >
                  {friendlyDisk?.displayName || drive.model} · {sectorSize} B/sector ·{' '}
                  {maxLba !== null ? `0–${maxLba.toLocaleString()}` : 'Unknown LBA'}
                </p>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 whitespace-nowrap">
                {readOnlyLocked ? (
                  <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Unlock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                )}
                <span>{readOnlyLocked ? (en ? 'RO Lock' : '읽기 전용') : en ? 'Writable' : '쓰기 가능'}</span>
              </span>
            </div>

            {/* One-Click Adaptive Safe Recovery Card */}
            <div className="rounded-md border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/25 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-blue-900 dark:text-blue-200">
                  <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>{en ? 'One-Click Adaptive Safe Recovery' : '원클릭 안전 복구 (자동 최적화)'}</span>
                </div>
                <button
                  type="button"
                  disabled={
                    isRunning ||
                    !destructiveSafety.allowed ||
                    !backupConfirmed ||
                    confirmPhrase.trim().toUpperCase() !== REPAIR_CONFIRMATION_PHRASE
                  }
                  onClick={() => void handleOneClickSafeRecovery()}
                  className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>{en ? 'One-Click Safe Recover' : '원클릭 안전 복구 실행'}</span>
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-blue-900/85 dark:text-blue-200/85">
                {en ? optimalProfile.summaryEn : optimalProfile.summaryKo}
              </p>
              {!destructiveSafety.allowed ? (
                <p className="text-[10px] font-medium text-amber-800 dark:text-amber-300">
                  {destructiveSafety.reason}
                </p>
              ) : mode === 'verify_only' ? (
                <div className="pt-1.5 border-t border-blue-200/70 dark:border-blue-800/60 space-y-1.5">
                  <label className="flex items-start gap-2 text-[10px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={backupConfirmed}
                      disabled={isRunning}
                      onChange={e => setBackupConfirmed(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                    />
                    <span>
                      {en
                        ? 'I have backed up/cloned unreadable ranges and understand overwritten sectors are erased.'
                        : '읽기 불가 구간의 중요 파일을 백업/클로닝했으며 덮어쓴 섹터 데이터가 삭제됨을 확인합니다.'}
                    </span>
                  </label>
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="repair-oneclick-confirm-phrase"
                      className="text-[10px] font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap"
                    >
                      {en ? `Type ${REPAIR_CONFIRMATION_PHRASE}:` : `확인 문구(${REPAIR_CONFIRMATION_PHRASE}):`}
                    </label>
                    <input
                      id="repair-oneclick-confirm-phrase"
                      type="text"
                      value={confirmPhrase}
                      disabled={isRunning}
                      onChange={e => setConfirmPhrase(e.target.value)}
                      placeholder={REPAIR_CONFIRMATION_PHRASE}
                      className="flex-1 h-7 px-2 rounded border border-blue-300 dark:border-blue-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-[11px] uppercase focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              ) : (
                <p className="text-[10px] text-slate-600 dark:text-slate-400">
                  {en
                    ? `Automatically imports detected bad LBAs, preserves healthy sectors, isolates exact bad LBAs, and runs 2-pass refresh + verify after backup confirmation (${REPAIR_CONFIRMATION_PHRASE}).`
                    : `백업 확인 체크 및 "${REPAIR_CONFIRMATION_PHRASE}" 입력 후 클릭 한 번으로 배드섹터 자동 불러오기 → 정상 섹터 보존 → 이진 분할 분리 → 2패스 재할당·재판독까지 일괄 수행합니다.`}
                </p>
              )}
            </div>

            {/* Pipeline Mode Selector */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {en ? 'Execution Mode' : '작업 모드'}
              </div>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                {[
                  { id: 'verify_only' as const, label: en ? 'Verify Only' : '읽기 검증만' },
                  { id: 'zero_fill' as const, label: en ? 'Zero-Fill' : '제로필 수복' },
                  { id: 'deep_realloc' as const, label: en ? '2-Pass Realloc' : '2패스 재할당' }
                ].map(item => {
                  const active = mode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() => setMode(item.id)}
                      className={`h-8 px-2 rounded text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Fill Pattern Selector (for destructive modes) */}
            {mode !== 'verify_only' && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {en ? 'Write Pattern' : '덮어쓰기 패턴'}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { id: 'zero_00' as const, label: '0x00 Zero', desc: en ? 'Standard' : '표준 제로필' },
                    { id: 'ones_ff' as const, label: '0xFF Ones', desc: en ? 'Image only' : '이미지 전용' },
                    { id: 'refresh_ff_00' as const, label: '0xFF → 0x00', desc: en ? 'Image only' : '이미지 전용' }
                  ].map(opt => {
                    const active = pattern === opt.id;
                    const patternDisabled = isRunning || (isNativePhysicalRepair && opt.id !== 'zero_00');
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={patternDisabled}
                        onClick={() => setPattern(opt.id)}
                        className={`px-2.5 py-2 rounded-md border text-left transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          active
                            ? 'border-blue-600 bg-blue-600/10 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="font-mono text-[11px] font-bold">{opt.label}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>
                {isNativePhysicalRepair && (
                  <p className="text-[10px] text-amber-700 dark:text-amber-300">
                    {en
                      ? 'On Windows physical disks, native Win32 repair runs OS soft-repair/zeroing only; custom 0xFF patterns apply only to mounted disk images (.img/.dd).'
                      : 'Windows 물리 디스크는 OS 소프트 수복·제로필만 실행하며, 0xFF 사용자 지정 패턴은 마운트된 디스크 이미지(.img/.dd)에서만 적용됩니다.'}
                  </p>
                )}
              </div>
            )}

            {/* Chunk Size & Retry Controls */}
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {en ? 'Chunk Size (sectors)' : '청크 크기 (섹터)'}
                </span>
                <select
                  value={chunkSectors}
                  disabled={isRunning}
                  onChange={e => setChunkSectors(Number(e.target.value))}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-500"
                >
                  {[1, 8, 32, 64, 128, 256, 512, 1024].map(val => (
                    <option key={val} value={val}>
                      {val} ({formatBytesHuman(val * sectorSize)})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {en ? 'Max Retries' : '최대 재시도'}
                </span>
                <select
                  value={maxRetries}
                  disabled={isRunning}
                  onChange={e => setMaxRetries(Number(e.target.value))}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-500"
                >
                  {[0, 1, 2, 3, 5].map(val => (
                    <option key={val} value={val}>
                      {val} {en ? 'retries' : '회'}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Boolean Flags */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700 dark:text-slate-300">
              {mode !== 'verify_only' && (
                <>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={preserveReadableSectors}
                      disabled={isRunning}
                      onChange={e => setPreserveReadableSectors(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                    />
                    <span>{en ? 'Preserve readable sectors (pre-probe)' : '정상 섹터 보존 (쓰기 전 읽기 검사)'}</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={verifyAfterWrite}
                      disabled={isRunning}
                      onChange={e => setVerifyAfterWrite(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                    />
                    <span>{en ? 'Read-back verify after write' : '쓰기 후 재판독 검증'}</span>
                  </label>
                </>
              )}
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bisectOnFailure}
                  disabled={isRunning}
                  onChange={e => setBisectOnFailure(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                />
                <span>{en ? 'Binary bisect failing chunks' : '실패 구간 이진 분할 정밀 추적'}</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stopOnError}
                  disabled={isRunning}
                  onChange={e => setStopOnError(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                />
                <span>{en ? 'Stop on first failure' : '첫 오류 시 즉시 중단'}</span>
              </label>
            </div>

            {/* Manual LBA Range Entry */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {en ? 'Add Unreadable LBA Range' : '읽기 불가 LBA 구간 수동 추가'}
              </div>
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={en ? 'Start LBA' : '시작 LBA'}
                  placeholder={en ? 'Start LBA' : '시작 LBA'}
                  value={startLbaInput}
                  disabled={isRunning}
                  onChange={e => setStartLbaInput(e.target.value)}
                  className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-500"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={en ? 'End LBA' : '종료 LBA'}
                  placeholder={en ? 'End LBA (opt.)' : '종료 LBA (선택)'}
                  value={endLbaInput}
                  disabled={isRunning}
                  onChange={e => setEndLbaInput(e.target.value)}
                  className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs tabular-nums focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={handleAddManualRange}
                  className="h-8 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>{en ? 'Add' : '추가'}</span>
                </button>
              </div>
              {inputError && (
                <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">{inputError}</p>
              )}
            </div>

            {/* Guided Clone-Before-Repair Readiness Checklist */}
            {mode !== 'verify_only' && (
              <CloneBeforeRepairGate
                en={en}
                readiness={cloneReadiness}
                diskDisplayName={friendlyDisk?.shortBadge}
                isRunning={isRunning}
                onLaunchCloner={() => {
                  setHasClonedFirst(true);
                  const first = ranges[0];
                  onOpenLbaCloner(
                    first
                      ? { startLba: first.startLba, endLba: first.endLba }
                      : { startLba: 0, endLba: Math.min(maxLba ?? 2047, 2047) }
                  );
                }}
              />
            )}

            {/* Destructive Write Confirmation Gate */}
            {mode !== 'verify_only' && safety.allowed && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <label className="flex items-start gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupConfirmed}
                    disabled={isRunning}
                    onChange={e => setBackupConfirmed(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-rose-600 focus:ring-rose-500"
                  />
                  <span>
                    {en
                      ? 'I have cloned/backed up important files from the unreadable LBA ranges and understand data in overwritten sectors will be erased.'
                      : '읽기 불가 LBA 구간의 중요 파일을 이미 백업/클로닝했으며, 덮어쓴 섹터 데이터가 영구 삭제됨을 확인합니다.'}
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="repair-confirm-phrase"
                    className="text-[11px] font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap"
                  >
                    {en ? `Type ${REPAIR_CONFIRMATION_PHRASE}:` : `확인 문구(${REPAIR_CONFIRMATION_PHRASE}):`}
                  </label>
                  <input
                    id="repair-confirm-phrase"
                    type="text"
                    value={confirmPhrase}
                    disabled={isRunning}
                    onChange={e => setConfirmPhrase(e.target.value)}
                    placeholder={REPAIR_CONFIRMATION_PHRASE}
                    className="flex-1 h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-xs uppercase focus:outline-none focus:border-rose-500"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Workload Summary & Primary Action Buttons */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>
                {en ? 'Workload: ' : '작업량: '}
                {workload.totalSectors.toLocaleString()} {en ? 'sectors' : '섹터'} ·{' '}
                {formatBytesHuman(workload.logicalBytes)}
              </span>
              <span>
                {workload.writePasses > 0
                  ? en
                    ? `${workload.writePasses} pass(es) · ${formatBytesHuman(workload.totalWriteBytes)} write`
                    : `${workload.writePasses}패스 · 쓰기 ${formatBytesHuman(workload.totalWriteBytes)}`
                  : en
                  ? 'Read-only probe'
                  : '쓰기 없음 (읽기 검증)'}
                {workload.estimatedSeconds !== null && (
                  <> · ETA ~{formatScanDuration(workload.estimatedSeconds)}</>
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!isRunning ? (
                <button
                  type="button"
                  onClick={() => void handleRun()}
                  disabled={ranges.length === 0 || !safety.allowed || !confirmationSatisfied}
                  className={`flex-1 h-9 px-4 rounded-md text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                    mode === 'verify_only'
                      ? 'bg-blue-600 hover:bg-blue-500 text-white'
                      : 'bg-rose-600 hover:bg-rose-500 text-white'
                  }`}
                >
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {mode === 'verify_only'
                      ? en
                        ? 'Run Read Verification'
                        : '읽기 검증 실행'
                      : mode === 'deep_realloc'
                      ? en
                        ? 'Run 2-Pass Realloc & Zero-Fill'
                        : '2패스 재할당 · 제로필 실행'
                      : en
                      ? 'Start Zero-Fill Repair'
                      : '제로필 수복 시작'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleAbort}
                  className="flex-1 h-9 px-4 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <StopCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{en ? 'Abort Session' : '작업 중단'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={ranges.length === 0}
                className="h-9 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-45"
                title={en ? 'Export CSV audit log' : 'CSV 감사 리포트 내보내기'}
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={handleExportJson}
                disabled={ranges.length === 0}
                className="h-9 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-45"
                title={en ? 'Export JSON audit report' : 'JSON 감사 리포트 내보내기'}
              >
                <FileJson className="w-3.5 h-3.5 shrink-0" />
                <span>JSON</span>
              </button>
            </div>
          </div>
        </section>

        {/* Right: Unreadable LBA Range Queue Table */}
        <section className="xl:col-span-7 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-4 flex flex-col gap-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                {en ? 'Unreadable LBA Range Queue' : '읽기 불가 LBA 구간 대기열'}
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                · {ranges.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isRunning}
                onClick={() => handleImportFromSources(includeCritical)}
                className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className="w-3 h-3 shrink-0" />
                <span>{en ? 'Auto-Import' : '진단 불러오기'}</span>
              </button>
              <button
                type="button"
                disabled={isRunning || ranges.length < 2}
                onClick={handleMergeRanges}
                className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                <Merge className="w-3 h-3 shrink-0" />
                <span>{en ? 'Merge Adjacent' : '인접 병합'}</span>
              </button>
              <button
                type="button"
                disabled={isRunning || ranges.length === 0}
                onClick={() => {
                  setRanges([]);
                  setLastReport(null);
                }}
                className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-slate-600 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                <Trash2 className="w-3 h-3 shrink-0" />
                <span>{en ? 'Clear' : '비우기'}</span>
              </button>
            </div>
          </div>

          {/* Filter & Merge Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              {(
                [
                  { id: 'all', label: en ? 'All' : '전체' },
                  { id: 'pending', label: en ? 'Pending' : '대기' },
                  { id: 'repaired', label: en ? 'Verified/OK' : '정상/수복' },
                  { id: 'failed', label: en ? 'Failed' : '실패' }
                ] as const
              ).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRangeFilter(tab.id)}
                  className={`h-7 px-2.5 rounded text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    rangeFilter === tab.id
                      ? 'bg-white dark:bg-[#0F172A] text-blue-600 dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-400">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeCritical}
                  disabled={isRunning}
                  onChange={e => {
                    const next = e.target.checked;
                    setIncludeCritical(next);
                    handleImportFromSources(next);
                  }}
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
                <span>{en ? 'Include critical stalls' : '심각 지연 포함'}</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span>{en ? 'Merge gap:' : '병합 간격:'}</span>
                <input
                  type="number"
                  min={0}
                  max={4096}
                  step={16}
                  value={mergeGap}
                  disabled={isRunning}
                  onChange={e => setMergeGap(Math.max(0, Number(e.target.value) || 0))}
                  className="w-16 h-6 px-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px] tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>
          </div>

          {/* Range Table or Empty State */}
          {filteredRanges.length === 0 ? (
            <ModalEmptyState
              className="flex-1 min-h-[220px]"
              title={
                ranges.length === 0
                  ? en
                    ? 'No unreadable LBA ranges queued'
                    : '대기 중인 읽기 불가 LBA 구간이 없습니다'
                  : en
                  ? 'No ranges match this filter'
                  : '현재 필터에 일치하는 LBA 구간이 없습니다'
              }
              description={
                ranges.length === 0
                  ? en
                    ? 'Import detected bad sectors from surface scans and logs, or add an explicit Start/End LBA range.'
                    : '표면 검사와 오류 로그에서 감지된 배드섹터를 불러오거나, 왼쪽에서 시작/종료 LBA를 직접 입력하세요.'
                  : en
                  ? 'Switch to All to review every queued interval.'
                  : '전체 필터로 전환하여 모든 대기 구간을 확인하세요.'
              }
              action={
                ranges.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => handleImportFromSources(includeCritical)}
                    className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                    <span>{en ? 'Import Bad Sectors' : '배드섹터 자동 불러오기'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRangeFilter('all')}
                    className="h-8 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    {en ? 'Show All' : '전체 보기'}
                  </button>
                )
              }
            />
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md flex-1">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2 px-2.5 whitespace-nowrap">{en ? 'Start LBA' : '시작 LBA'}</th>
                    <th className="py-2 px-2.5 whitespace-nowrap">{en ? 'End LBA' : '종료 LBA'}</th>
                    <th className="py-2 px-2.5 text-right whitespace-nowrap">{en ? 'Sectors' : '섹터 수'}</th>
                    <th className="py-2 px-2.5 text-right whitespace-nowrap">{en ? 'Size' : '크기'}</th>
                    <th className="py-2 px-2.5 whitespace-nowrap">{en ? 'Source' : '출처'}</th>
                    <th className="py-2 px-2.5 whitespace-nowrap">{en ? 'Status' : '상태'}</th>
                    <th className="py-2 px-2.5 text-right whitespace-nowrap">{en ? 'Actions' : '도구'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredRanges.map(r => {
                    const src = SOURCE_LABELS[r.source];
                    const st = STATUS_LABELS[r.status];
                    return (
                      <tr
                        key={r.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-900/40 transition-colors"
                      >
                        <td className="py-2 px-2.5 font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {r.startLba.toLocaleString()}
                        </td>
                        <td className="py-2 px-2.5 font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {r.endLba.toLocaleString()}
                        </td>
                        <td className="py-2 px-2.5 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {r.sectorCount.toLocaleString()}
                        </td>
                        <td className="py-2 px-2.5 font-mono tabular-nums text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatBytesHuman(r.sectorCount * sectorSize)}
                        </td>
                        <td className="py-2 px-2.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {en ? src.en : src.ko}
                        </td>
                        <td className={`py-2 px-2.5 whitespace-nowrap ${st.cls}`} title={r.detail}>
                          {en ? st.en : st.ko}
                          {typeof r.latencyMs === 'number' && (
                            <span className="ml-1.5 font-mono text-[10px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                              {r.latencyMs.toFixed(1)}ms
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onOpenHexInspector(r.startLba)}
                              title={en ? 'Inspect in Hex Viewer' : 'Hex 뷰어에서 확인'}
                              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                            >
                              <Binary className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenLbaCloner({ startLba: r.startLba, endLba: r.endLba })}
                              title={en ? 'Clone range first with ddrescue' : 'ddrescue 클로너로 먼저 백업'}
                              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                            >
                              <HardDrive className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isRunning}
                              onClick={() => handleRemoveRange(r.id)}
                              title={en ? 'Remove range from queue' : '대기열에서 제거'}
                              className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/40 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer disabled:opacity-40"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* 4-Column Execution KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-3.5">
        <div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {en ? 'Queued Ranges' : '대기 구간 수'}
          </div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {kpis.totalRanges.toLocaleString()}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {en ? 'Targeted Sectors / Size' : '대상 섹터 / 용량'}
          </div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {kpis.totalSectors.toLocaleString()}{' '}
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
              · {formatBytesHuman(kpis.logicalBytes)}
            </span>
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {en ? 'Verified / Repaired' : '검증 · 수복 완료'}
          </div>
          <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
            {kpis.repairedSectors.toLocaleString()}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {en ? 'Failed / Bytes Written' : '실패 섹터 / 총 기록량'}
          </div>
          <div className="text-base font-bold font-mono tabular-nums mt-0.5">
            <span className={kpis.failedSectors > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-slate-900 dark:text-slate-100'}>
              {kpis.failedSectors.toLocaleString()}
            </span>
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1.5">
              · {formatBytesHuman(kpis.bytesWritten)}
            </span>
          </div>
        </div>
      </div>

      {/* Progress Bar & Live Sector Execution Log */}
      <section className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            {isRunning ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />
            ) : lastReport?.sectorsFailed === 0 && lastReport.rangesProcessed > 0 ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
            )}
            <span>{en ? 'Execution Progress & Audit Log' : '실행 진행률 및 감사 로그'}</span>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
            <span>{progressPct}%</span>
            {activeLba !== null && <span>· LBA #{activeLba.toLocaleString()}</span>}
            {throughputMbSec > 0 && <span>· {throughputMbSec.toFixed(1)} MB/s</span>}
            {elapsedSec > 0 && <span>· {formatScanDuration(elapsedSec)}</span>}
            {isRunning && etaSec !== null && <span>· ETA {formatScanDuration(etaSec)}</span>}
          </div>
        </div>

        <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-150 ${
              lastReport && lastReport.sectorsFailed > 0
                ? 'bg-amber-500'
                : mode === 'verify_only'
                ? 'bg-blue-600'
                : 'bg-emerald-600'
            }`}
            style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
          />
        </div>

        {logs.length === 0 ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {en
              ? 'No execution events yet. Run Read Verification or Zero-Fill Repair to record per-chunk latency, verification status, and bytes written.'
              : '아직 실행 로그가 없습니다. 읽기 검증 또는 제로필 수복을 실행하면 청크별 지연시간, 검증 결과, 기록 바이트가 기록됩니다.'}
          </p>
        ) : (
          <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-[#090D16] divide-y divide-slate-200/70 dark:divide-slate-800/80 font-mono text-[11px] tabular-nums">
            {logs.map(item => (
              <div
                key={item.id}
                className="px-3 py-1.5 flex items-start gap-2.5 text-slate-700 dark:text-slate-300"
              >
                <span className="text-slate-400 dark:text-slate-500 shrink-0">{item.timestamp}</span>
                <span
                  className={`font-bold shrink-0 w-11 ${
                    item.outcome === 'ok'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : item.outcome === 'warn'
                      ? 'text-amber-700 dark:text-amber-400'
                      : item.outcome === 'error'
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-blue-700 dark:text-blue-400'
                  }`}
                >
                  {item.outcome.toUpperCase()}
                </span>
                {item.endLba > 0 && (
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">
                    [{item.lba.toLocaleString()}–{item.endLba.toLocaleString()}]
                  </span>
                )}
                <span className="min-w-0 break-words">{item.message}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
