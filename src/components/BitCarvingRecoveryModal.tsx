import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  Wrench,
  Download,
  CheckCircle2,
  AlertCircle,
  Binary,
  Sparkles,
  RefreshCw,
  Eye,
  Square
} from 'lucide-react';
import {
  DS_ExecuteBitCarvingRecovery,
  DSCarvedSectorResult
} from '../utils/nativeDllBridge';
import {
  RecoveryCarveInspectionReport,
  runRecoveryCarveInspection
} from '../utils/recoveryDllBridge';
import {
  isNativeHardwareRuntime,
  isTauriDesktopRuntime,
  queryTauriRawSectorBytes
} from '../utils/nativeDriveEngine';
import { isBrowserMountedDrive } from '../utils/browserImageMount';
import { detectTrimmedPayloadEnd } from '../utils/realRecoveryEngine';
import {
  checkRecoveryDestSafetyNative,
  writeRecoveredFileToDirNative
} from '../utils/deepRecoverDllBridge';
import { evaluateRecoveryOverwriteRisk, isOverwriteSafe } from '../utils/recoveryOverwriteGuard';
import { computeCrc32Ieee } from '../utils/storedZip';
import { DiskDrive } from '../types';
import { AdaptiveScanTracker, formatScanDuration } from '../utils/scanSpeedAndEta';
import { formatByteSize } from '../utils/recovery/recoveryMediaIo';

interface BitCarvingRecoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialLba?: number;
  drive?: DiskDrive;
  driveModel?: string;
  isInline?: boolean;
  recoveryDestPath?: string;
  overwriteGuardBlocked?: boolean;
  overwriteGuardReason?: string;
  protectedDrives?: DiskDrive[];
  onBeforeRecoveryAction?: (actionLabel: string) => boolean;
}

const IMAGE_PREVIEW_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);

function getMimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
}

export const BitCarvingRecoveryModal: React.FC<BitCarvingRecoveryModalProps> = ({
  isOpen,
  onClose,
  initialLba = 0,
  drive,
  driveModel,
  isInline = false,
  recoveryDestPath,
  overwriteGuardBlocked = false,
  overwriteGuardReason,
  protectedDrives = [],
  onBeforeRecoveryAction,
}) => {
  const [targetLba, setTargetLba] = useState<number>(initialLba);
  const [clusterSpan, setClusterSpan] = useState<number>(8);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [isSweeping, setIsSweeping] = useState<boolean>(false);
  const [sweepProgress, setSweepProgress] = useState<{ scanned: number; total: number } | null>(null);
  const [sweepStats, setSweepStats] = useState<{
    speedMbSec: number;
    scannedBytes: number;
    etaSeconds: number | null;
    elapsedSec: number;
  } | null>(null);
  const [sweepHits, setSweepHits] = useState<
    Array<{
      lba: number;
      signatureName: string;
      fileExtension: string;
      confidenceScore: number;
      estimatedPayloadBytes: number;
    }>
  >([]);
  const [result, setResult] = useState<DSCarvedSectorResult | null>(null);
  const [carveReport, setCarveReport] = useState<RecoveryCarveInspectionReport | null>(null);
  const [carvedPayloadBytes, setCarvedPayloadBytes] = useState<Uint8Array | null>(null);
  const [previewMode, setPreviewMode] = useState<'auto' | 'hex'>('auto');
  const [guardNotice, setGuardNotice] = useState<{
    type: 'error' | 'warning' | 'success';
    message: string;
  } | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const activeDriveIdRef = useRef<string | undefined>(drive?.id);
  activeDriveIdRef.current = drive?.id;
  const carveReqIdRef = useRef<number>(0);
  const sweepAbortRef = useRef<boolean>(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      carveReqIdRef.current += 1;
      sweepAbortRef.current = true;
    };
  }, []);

  useEffect(() => {
    carveReqIdRef.current += 1;
    sweepAbortRef.current = true;
    setIsProcessing(false);
    setIsSweeping(false);
    setSweepProgress(null);
    setSweepStats(null);
    if (isOpen) {
      setTargetLba(initialLba);
      setResult(null);
      setCarveReport(null);
      setCarvedPayloadBytes(null);
      setSweepHits([]);
      setPreviewMode('auto');
    } else {
      setResult(null);
      setCarveReport(null);
      setCarvedPayloadBytes(null);
      setSweepHits([]);
    }
  }, [isOpen, initialLba, drive?.id]);

  const resolvedExt = (
    carveReport?.fileExtension ||
    (result?.signatureType === 1
      ? 'jpg'
      : result?.signatureType === 2
      ? 'png'
      : result?.signatureType === 3
      ? 'pdf'
      : result?.signatureType === 4
      ? 'zip'
      : result?.signatureType === 5
      ? 'mp4'
      : 'bin')
  ).toLowerCase();

  const carvedPreviewUrl = useMemo(() => {
    if (!carvedPayloadBytes || carvedPayloadBytes.length === 0) return null;
    if (!IMAGE_PREVIEW_EXTS.has(resolvedExt)) return null;
    const copy = new Uint8Array(carvedPayloadBytes.byteLength);
    copy.set(carvedPayloadBytes);
    return URL.createObjectURL(new Blob([copy], { type: getMimeForExt(resolvedExt) }));
  }, [carvedPayloadBytes, resolvedExt]);

  useEffect(() => {
    return () => {
      if (carvedPreviewUrl) {
        URL.revokeObjectURL(carvedPreviewUrl);
      }
    };
  }, [carvedPreviewUrl]);

  const carvedTextPreview = useMemo(() => {
    if (!carvedPayloadBytes || carvedPayloadBytes.length === 0) return null;
    if (resolvedExt !== 'txt' && resolvedExt !== 'log' && resolvedExt !== 'json' && resolvedExt !== 'csv') {
      return null;
    }
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(
        carvedPayloadBytes.subarray(0, Math.min(carvedPayloadBytes.length, 16384))
      );
    } catch {
      return null;
    }
  }, [carvedPayloadBytes, resolvedExt]);

  const secSize = drive?.hardwareSpecs?.logicalSectorSize || 512;
  const effectiveDriveModel = drive?.model || drive?.name || driveModel || '물리 디스크 미선택';

  if (!isOpen) return null;

  const verifyOverwriteGuardBeforeAction = (actionLabel: string): boolean => {
    if (onBeforeRecoveryAction && !onBeforeRecoveryAction(actionLabel)) {
      setGuardNotice({
        type: 'error',
        message:
          overwriteGuardReason ||
          '동일 드라이브 덮어쓰기 보호 장치에 의해 차단되었습니다. 다른 파티션/드라이브 저장 경로를 지정한 뒤 다시 시도하세요.'
      });
      return false;
    }
    if (overwriteGuardBlocked) {
      setGuardNotice({
        type: 'error',
        message:
          overwriteGuardReason ||
          '동일 드라이브 덮어쓰기 보호 장치에 의해 차단되었습니다. 다른 파티션/드라이브 저장 경로를 지정한 뒤 다시 시도하세요.'
      });
      return false;
    }
    if (recoveryDestPath !== undefined) {
      const candidateDrives = drive ? [drive, ...protectedDrives] : protectedDrives;
      const safe = isOverwriteSafe(drive?.id || '', recoveryDestPath, { drives: candidateDrives });
      if (!safe) {
        const evalRes = evaluateRecoveryOverwriteRisk({
          protectedDrives: candidateDrives,
          destPath: recoveryDestPath
        });
        setGuardNotice({ type: 'error', message: evalRes.reason });
        return false;
      }
    }
    setGuardNotice(null);
    return true;
  };

  const inspectSingleLba = async (lbaToInspect: number) => {
    if (!verifyOverwriteGuardBeforeAction('LBA 비트 카빙')) return;
    const reqId = ++carveReqIdRef.current;
    const reqDriveId = drive?.id;
    setTargetLba(lbaToInspect);
    setIsProcessing(true);
    setResult(null);
    setCarveReport(null);
    setCarvedPayloadBytes(null);
    setPreviewMode('auto');

    try {
      const carved = await DS_ExecuteBitCarvingRecovery(lbaToInspect, clusterSpan, drive);
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        activeDriveIdRef.current !== reqDriveId ||
        carveReqIdRef.current !== reqId
      ) {
        return;
      }
      setResult(carved);

      if (carved.isSalvaged) {
        let rawBytes: Uint8Array | null = null;
        if (
          drive &&
          ((drive.id.startsWith('drive-tauri-physical-') && isNativeHardwareRuntime()) ||
            isBrowserMountedDrive(drive))
        ) {
          const totalSectors = Math.max(1, drive.totalSectors || 4096);
          const remainingSectors = Math.max(1, totalSectors - lbaToInspect);
          // Read up to 4096 sectors (2 MB) so EOF markers inside larger files are captured cleanly
          const spanSectors = Math.min(4096, Math.max(clusterSpan, Math.min(remainingSectors, 4096)));
          const rawRes = await queryTauriRawSectorBytes(drive, lbaToInspect, spanSectors);
          if (
            !isMountedRef.current ||
            !isOpenRef.current ||
            activeDriveIdRef.current !== reqDriveId ||
            carveReqIdRef.current !== reqId
          ) {
            return;
          }
          if (rawRes.supported && rawRes.bytes.length > 0) {
            rawBytes = rawRes.bytes;
          }
        }
        if (!rawBytes && carved.hexPreview) {
          const hexTokens = carved.hexPreview.trim().split(/\s+/).filter(Boolean);
          rawBytes = new Uint8Array(hexTokens.map(h => parseInt(h, 16) || 0));
        }
        if (rawBytes && rawBytes.length > 0) {
          const headerSlice = rawBytes.subarray(0, Math.min(rawBytes.length, 256 * 1024));
          const inspected = await runRecoveryCarveInspection(headerSlice);
          if (
            !isMountedRef.current ||
            !isOpenRef.current ||
            activeDriveIdRef.current !== reqDriveId ||
            carveReqIdRef.current !== reqId
          ) {
            return;
          }

          let finalBytes = rawBytes;
          if (inspected) {
            const trimmed = detectTrimmedPayloadEnd(
              rawBytes,
              inspected.signatureName,
              inspected.fileExtension
            );
            if (trimmed.footerVerified && trimmed.trimmedLen > 0 && trimmed.trimmedLen <= rawBytes.length) {
              finalBytes = rawBytes.slice(0, trimmed.trimmedLen);
              inspected.footerDetected = true;
              inspected.isTruncated = false;
              inspected.estimatedPayloadBytes = finalBytes.length;
              inspected.crc32 = computeCrc32Ieee(finalBytes);
            } else {
              const fallbackLen = Math.min(rawBytes.length, Math.max(carved.carvedSizeBytes, clusterSpan * secSize));
              finalBytes = rawBytes.slice(0, fallbackLen);
              inspected.crc32 = computeCrc32Ieee(finalBytes);
            }
          }
          setCarveReport(inspected);
          setCarvedPayloadBytes(finalBytes);
        }
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        isOpenRef.current &&
        activeDriveIdRef.current === reqDriveId &&
        carveReqIdRef.current === reqId
      ) {
        const message = err instanceof Error ? err.message : String(err);
        setGuardNotice({
          type: 'error',
          message: `LBA #${lbaToInspect.toLocaleString()} 비트 카빙 검사 실패: ${message}`
        });
      }
    } finally {
      if (
        isMountedRef.current &&
        activeDriveIdRef.current === reqDriveId &&
        carveReqIdRef.current === reqId
      ) {
        setIsProcessing(false);
      }
    }
  };

  const handleStartCarving = async () => {
    await inspectSingleLba(targetLba);
  };

  const handleStopSweep = () => {
    sweepAbortRef.current = true;
  };

  const handleSweepVolumeSignatures = async () => {
    if (!drive || isProcessing || isSweeping) return;
    if (!verifyOverwriteGuardBeforeAction('볼륨 전체 시그니처 카빙')) return;
    const reqId = ++carveReqIdRef.current;
    const reqDriveId = drive.id;
    sweepAbortRef.current = false;
    setIsSweeping(true);
    setSweepHits([]);
    setSweepStats(null);
    const total = Math.max(1, drive.totalSectors || 4096);
    const maxScanSectors = Math.min(total, 65536);
    const totalTargetBytes = maxScanSectors * secSize;
    const sweepTracker = new AdaptiveScanTracker({ windowMs: 2500, pauseGapThresholdMs: 1200 });
    setSweepProgress({ scanned: 0, total: maxScanSectors });

    const found: Array<{
      lba: number;
      signatureName: string;
      fileExtension: string;
      confidenceScore: number;
      estimatedPayloadBytes: number;
    }> = [];

    try {
      for (let start = 0; start < maxScanSectors; start += 256) {
        if (
          sweepAbortRef.current ||
          !isMountedRef.current ||
          !isOpenRef.current ||
          activeDriveIdRef.current !== reqDriveId ||
          carveReqIdRef.current !== reqId
        ) {
          break;
        }
        const take = Math.min(256, maxScanSectors - start);
        const ioT0 = performance.now();
        const batch = await queryTauriRawSectorBytes(drive, start, take);
        const ioMs = Math.max(0.05, performance.now() - ioT0);
        const scannedNow = Math.min(maxScanSectors, start + take);
        if (batch.supported && batch.bytes.length > 0) {
          sweepTracker.recordIoSample(batch.bytes.length, ioMs);
        }
        const snap = sweepTracker.updateProgress({
          percent: (scannedNow / Math.max(1, maxScanSectors)) * 100,
          completedUnits: scannedNow,
          totalUnits: maxScanSectors,
          scannedBytes: scannedNow * secSize,
          totalTargetBytes,
          stageKey: 'bit_carving_sweep',
          byteLinearStage: true
        });
        if (!batch.supported || batch.bytes.length < secSize) {
          setSweepProgress({ scanned: scannedNow, total: maxScanSectors });
          setSweepStats({
            speedMbSec: snap.speedMbSec,
            scannedBytes: snap.scannedBytes,
            etaSeconds: snap.etaSeconds,
            elapsedSec: Math.round(snap.activeElapsedMs / 1000)
          });
          continue;
        }

        for (let s = 0; s < take; s += 1) {
          if (sweepAbortRef.current) break;
          const off = s * secSize;
          if (off + 32 > batch.bytes.length) break;
          const slice = batch.bytes.subarray(off, Math.min(batch.bytes.length, off + secSize * 4));
          let nonZero = false;
          for (let k = 0; k < Math.min(32, slice.length); k++) {
            if (slice[k] !== 0) {
              nonZero = true;
              break;
            }
          }
          if (!nonZero) continue;

          const report = await runRecoveryCarveInspection(slice);
          if (
            report &&
            report.signatureType > 0 &&
            !report.isZeroFilled &&
            report.confidenceScore >= 50 &&
            report.fileExtension !== 'bin'
          ) {
            found.push({
              lba: start + s,
              signatureName: report.signatureName,
              fileExtension: report.fileExtension,
              confidenceScore: report.confidenceScore,
              estimatedPayloadBytes: report.estimatedPayloadBytes
            });
          }
        }

        if (
          isMountedRef.current &&
          isOpenRef.current &&
          activeDriveIdRef.current === reqDriveId &&
          carveReqIdRef.current === reqId
        ) {
          const postSnap = sweepTracker.getSnapshot();
          setSweepHits([...found]);
          setSweepProgress({ scanned: scannedNow, total: maxScanSectors });
          setSweepStats({
            speedMbSec: postSnap.speedMbSec,
            scannedBytes: postSnap.scannedBytes,
            etaSeconds: postSnap.etaSeconds,
            elapsedSec: Math.round(postSnap.activeElapsedMs / 1000)
          });
        }
        await new Promise(r => setTimeout(r, 0));
      }

      if (
        !sweepAbortRef.current &&
        isMountedRef.current &&
        isOpenRef.current &&
        activeDriveIdRef.current === reqDriveId &&
        carveReqIdRef.current === reqId
      ) {
        setSweepHits(found);
        if (found.length > 0) {
          await inspectSingleLba(found[0].lba);
        }
      }
    } finally {
      if (isMountedRef.current && activeDriveIdRef.current === reqDriveId && carveReqIdRef.current === reqId) {
        setIsSweeping(false);
        setSweepProgress(null);
        setSweepStats(null);
      }
    }
  };

  const handleExportCarvedData = async () => {
    if (!result || !result.isSalvaged) return;
    if (!verifyOverwriteGuardBeforeAction('카빙 파일 복구 저장')) return;

    let blobPayload: Uint8Array | null = carvedPayloadBytes;
    if (!blobPayload && drive && ((drive.id.startsWith('drive-tauri-physical-') && isNativeHardwareRuntime()) || isBrowserMountedDrive(drive))) {
      const spanSectors = Math.max(1, Math.min(4096, Math.ceil(result.carvedSizeBytes / secSize)));
      const rawRes = await queryTauriRawSectorBytes(drive, targetLba, spanSectors);
      if (rawRes.supported && rawRes.bytes.length > 0) {
        blobPayload = rawRes.bytes;
      }
    }

    if (!blobPayload) {
      const hexTokens = result.hexPreview.trim().split(/\s+/).filter(Boolean);
      blobPayload = new Uint8Array(hexTokens.map(h => parseInt(h, 16) || 0));
    }

    const fileName = `DiskSentinel-Carved-LBA${targetLba}.${resolvedExt}`;

    if (isTauriDesktopRuntime() && recoveryDestPath?.trim()) {
      const sourceTargetHint =
        drive?.hardwareSpecs?.devicePhysicalPath || drive?.mountPoint || drive?.id || '';
      const nativeSafety = await checkRecoveryDestSafetyNative(sourceTargetHint, recoveryDestPath.trim());
      if (nativeSafety && !nativeSafety.safe) {
        setGuardNotice({ type: 'error', message: nativeSafety.reason });
        return;
      }
      try {
        const writtenPath = await writeRecoveredFileToDirNative(
          recoveryDestPath.trim(),
          fileName,
          blobPayload,
          undefined,
          sourceTargetHint
        );
        if (writtenPath) {
          if (nativeSafety?.isRamDisk && nativeSafety.ramDiskWarning) {
            setGuardNotice({
              type: 'warning',
              message: `복구 파일 저장 완료: ${writtenPath} — ⚠ ${nativeSafety.ramDiskWarning}`
            });
          } else {
            setGuardNotice({
              type: 'success',
              message: `복구 파일 저장 완료: ${writtenPath}`
            });
          }
          return;
        }
      } catch (err: any) {
        setGuardNotice({
          type: 'error',
          message: err?.message || String(err) || '네이티브 경로 저장 중 오류가 발생했습니다.'
        });
        return;
      }
    }

    const safeCopy = new Uint8Array(blobPayload.byteLength);
    safeCopy.set(blobPayload);
    const blob = new Blob([safeCopy], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const displayBytesCount = carvedPayloadBytes?.length ?? result?.carvedSizeBytes ?? 0;

  return (
    <div
      className={
        isInline
          ? 'w-full font-sans'
          : 'fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-150'
      }
    >
      <div
        className={
          isInline
            ? 'relative w-full bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden flex flex-col font-sans'
            : 'relative w-full max-w-3xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md shadow-xl overflow-hidden my-auto max-h-[94vh] flex flex-col font-sans'
        }
      >

        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-blue-600 flex items-center justify-center text-white font-bold">
              <Binary className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  비트 카빙 심층 복구 엔진 (Bit Carving &amp; Signature Scanner)
                </h2>
                <span className="text-[10px] font-mono font-semibold text-blue-600 dark:text-blue-400">
                  · Raw LBA Salvager
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isBrowserMountedDrive(drive)
                  ? '마운트된 브라우저 디스크 이미지(OPFS / .img)의 지정된 LBA 섹터에서 매직 바이트 시그니처와 EOF 경계를 판독해 복구합니다'
                  : 'Tauri 데스크톱 네이티브 IPC를 통해 물리 디스크 Raw LBA 섹터에서 매직 바이트 시그니처와 EOF 경계를 판독해 복구합니다'}
              </p>
            </div>
          </div>

          {!isInline && (
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-md hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Content */}
        <div className={`p-4 sm:p-5 space-y-4 text-xs ${isInline ? '' : 'overflow-y-auto'}`}>
          {(overwriteGuardBlocked || guardNotice) && (
            <div
              className={`p-3 rounded-lg border flex items-start gap-2 text-xs ${
                overwriteGuardBlocked || guardNotice?.type === 'error'
                  ? 'border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                  : guardNotice?.type === 'warning'
                  ? 'border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                  : 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {overwriteGuardBlocked || guardNotice?.type === 'error' ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              ) : guardNotice?.type === 'warning' ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-500" />
              )}
              <span>
                {overwriteGuardBlocked
                  ? overwriteGuardReason ||
                    '동일 드라이브 덮어쓰기 보호 장치에 의해 복구 작업이 차단되었습니다.'
                  : guardNotice?.message}
              </span>
            </div>
          )}

          {/* Target LBA & Span Config */}
          <div className="p-3.5 rounded-lg border bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-blue-500" />
                수복 대상 물리 섹터 (Physical LBA) 및 탐색 클러스터 범위
              </div>
              <span className="text-[10px] font-mono text-blue-600 dark:text-blue-400 font-semibold">
                {isNativeHardwareRuntime()
                  ? 'Tauri Win32 Raw LBA Active'
                  : isBrowserMountedDrive(drive)
                  ? 'Browser OPFS / Image LBA Active'
                  : 'Tauri IPC 또는 이미지 마운트 필요'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] text-slate-600 dark:text-slate-400 block mb-1">
                  대상 LBA 번호
                </label>
                <input
                  type="number"
                  value={targetLba}
                  onChange={(e) => setTargetLba(Math.max(0, Number(e.target.value) || 0))}
                  disabled={isProcessing || isSweeping}
                  className="w-full text-xs font-mono p-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="text-[11px] text-slate-600 dark:text-slate-400 block mb-1">
                  최소 탐색 클러스터 스팬 (EOF 자동 확장 최대 2MB)
                </label>
                <select
                  value={clusterSpan}
                  onChange={(e) => setClusterSpan(Number(e.target.value))}
                  disabled={isProcessing || isSweeping}
                  className="w-full text-xs p-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  <option value={4}>4개 섹터 (2 KB 단일 블록)</option>
                  <option value={8}>8개 섹터 (4 KB 표준 클러스터)</option>
                  <option value={16}>16개 섹터 (8 KB 확장 클러스터)</option>
                  <option value={32}>32개 섹터 (16 KB 미디어 블록)</option>
                  <option value={64}>64개 섹터 (32 KB 심층 탐색)</option>
                </select>
              </div>

              <div className="flex items-end gap-1.5">
                <button
                  type="button"
                  onClick={handleStartCarving}
                  disabled={isProcessing || isSweeping}
                  className="flex-1 py-2 px-3 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-blue-400 text-white flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer"
                >
                  {isProcessing ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      분석 중...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      LBA 카빙
                    </>
                  )}
                </button>
                {isSweeping ? (
                  <button
                    type="button"
                    onClick={handleStopSweep}
                    className="py-2 px-3 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-500 text-white flex items-center justify-center gap-1 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>중지</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSweepVolumeSignatures}
                    disabled={!drive || isProcessing}
                    className="py-2 px-3 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white flex items-center justify-center gap-1 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>전체 탐색</span>
                  </button>
                )}
              </div>
            </div>

            {sweepProgress && (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                  <span>섹터 단위 시그니처 전체 스캔 진행 중...</span>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span title="표준 SI 디스크 검색 속도 (1 MB/s = 1,000,000 B/s)">
                      속도:{' '}
                      <strong className="text-cyan-700 dark:text-cyan-300">
                        {sweepStats && sweepStats.speedMbSec > 0
                          ? `${sweepStats.speedMbSec.toFixed(1)} MB/s`
                          : '측정 중'}
                      </strong>
                      {sweepStats && sweepStats.scannedBytes > 0
                        ? ` (${formatByteSize(sweepStats.scannedBytes)})`
                        : ''}
                    </span>
                    <span>
                      경과 {formatScanDuration(sweepStats?.elapsedSec ?? 0)} · 남은{' '}
                      <strong className="text-amber-700 dark:text-amber-300">
                        {sweepStats && sweepStats.etaSeconds !== null
                          ? `~${formatScanDuration(sweepStats.etaSeconds)}`
                          : '계산 중'}
                      </strong>
                    </span>
                    <span>
                      {sweepProgress.scanned.toLocaleString()} / {sweepProgress.total.toLocaleString()} LBA (발견 {sweepHits.length}건)
                    </span>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-150"
                    style={{
                      width: `${Math.min(100, Math.round((sweepProgress.scanned / Math.max(1, sweepProgress.total)) * 100))}%`
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 font-mono">
              <span>
                대상 장치: {effectiveDriveModel} | 오프셋: {(targetLba * secSize).toLocaleString()} 바이트 위치 ({secSize}B/섹터)
              </span>
              {isBrowserMountedDrive(drive) && (
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { lba: 2128, label: 'LBA 2128 · PNG' },
                    { lba: 2136, label: 'LBA 2136 · 삭제 PNG' },
                    { lba: 2144, label: 'LBA 2144 · 삭제 PDF' }
                  ].map(preset => (
                    <button
                      key={preset.lba}
                      type="button"
                      disabled={isProcessing || isSweeping}
                      onClick={() => void inspectSingleLba(preset.lba)}
                      className="px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-500 text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {sweepHits.length > 0 && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  볼륨 시그니처 탐색 결과 ({sweepHits.length}개 파일 헤더 발견 — 클릭하여 복구/미리보기):
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {sweepHits.map(hit => (
                    <button
                      key={hit.lba}
                      type="button"
                      onClick={() => void inspectSingleLba(hit.lba)}
                      className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer transition-colors ${
                        targetLba === hit.lba
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-blue-500'
                      }`}
                    >
                      LBA #{hit.lba} · {hit.signatureName} (.{hit.fileExtension}, {hit.confidenceScore}%)
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Recovery Results Section */}
          {result && (
            <div className="space-y-3 animate-in fade-in duration-200">
              {result.isSalvaged ? (
                <>
                  <div className="p-3.5 rounded-lg border bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500/50 text-emerald-800 dark:text-emerald-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                        <span className="font-bold text-sm">
                          {carveReport?.signatureName || result.signatureName} 식별 및 EOF 수복 완료
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-3 flex-wrap">
                        <span>
                          수복 페이로드 크기: <b className="font-mono">{(displayBytesCount / 1024).toFixed(2)} KB</b> ({displayBytesCount.toLocaleString()} B)
                        </span>
                        {result.eccRecoveredBits > 0 ? (
                          <span>ECC 교정 비트: <b className="font-mono text-blue-600 dark:text-blue-400">{result.eccRecoveredBits}비트</b></span>
                        ) : (
                          <span>검출 방식: <b className="font-mono text-blue-600 dark:text-blue-400">헤더 시그니처 &amp; EOF 경계 스캔</b></span>
                        )}
                      </div>
                    </div>

                    <button
                      onClick={handleExportCarvedData}
                      className="px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 shrink-0 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      복구 파일 저장 (.{resolvedExt})
                    </button>
                  </div>

                  {carveReport && (
                    <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          Deep 16-Signature Carve Telemetry ({carveReport.signatureName})
                        </span>
                        <span className="font-mono text-blue-600 dark:text-blue-400">
                          {carveReport.engineSource === 'native-cpp-dll'
                            ? 'DiskSentinelRecovery.dll'
                            : carveReport.engineSource === 'rust-parity-fallback'
                            ? 'Recovery Rust Parity'
                            : 'TS Mathematical Parity'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                        <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                          <div className="text-[10px] font-sans text-slate-500">신뢰도 / 확장자</div>
                          <div className="font-bold text-emerald-600 dark:text-emerald-400">
                            {carveReport.confidenceScore}% · .{carveReport.fileExtension}
                          </div>
                        </div>
                        <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                          <div className="text-[10px] font-sans text-slate-500">트레일러 / 완결성</div>
                          <div className="font-bold text-slate-800 dark:text-slate-200 truncate">
                            {carveReport.footerDetected
                              ? carveReport.footerMarker || 'EOF Verified'
                              : carveReport.isTruncated
                              ? 'Truncated (EOF 미검출)'
                              : carveReport.isZeroFilled
                              ? 'All-Zero Sector'
                              : `${carveReport.estimatedPayloadBytes.toLocaleString()} B`}
                          </div>
                        </div>
                        <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                          <div className="text-[10px] font-sans text-slate-500">Shannon Entropy</div>
                          <div className="font-bold text-blue-600 dark:text-blue-400">
                            {carveReport.shannonEntropy.toFixed(3)} bits/B
                          </div>
                        </div>
                        <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                          <div className="text-[10px] font-sans text-slate-500">
                            {carveReport.nearMatchBitFlips > 0 ? 'Hamming 비트 반전' : 'IEEE CRC32'}
                          </div>
                          <div className="font-bold text-slate-800 dark:text-slate-200">
                            {carveReport.nearMatchBitFlips > 0
                              ? `${carveReport.nearMatchBitFlips} bit flip · 0x${carveReport.crc32.toString(16).toUpperCase().padStart(8, '0')}`
                              : `0x${carveReport.crc32.toString(16).toUpperCase().padStart(8, '0')}`}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Live Carved Payload Preview + Raw Hex Dump */}
                  {(carvedPreviewUrl || carvedTextPreview || result.hexPreview) && (
                    <div className="rounded-lg border border-slate-800 bg-slate-900 text-slate-100 overflow-hidden">
                      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 text-[10px] font-mono">
                        <div className="flex items-center gap-1.5 text-slate-300">
                          <Eye className="w-3.5 h-3.5 text-blue-400" />
                          <span>
                            {carvedPreviewUrl || carvedTextPreview
                              ? `카빙 복원 미리보기 (${resolvedExt.toUpperCase()} · ${displayBytesCount.toLocaleString()} B)`
                              : `Raw Sector Binary Hex Dump (LBA ${result.sourceLba})`}
                          </span>
                        </div>
                        {(carvedPreviewUrl || carvedTextPreview) && result.hexPreview && (
                          <div className="inline-flex rounded border border-slate-700 overflow-hidden">
                            <button
                              type="button"
                              onClick={() => setPreviewMode('auto')}
                              className={`px-2 py-0.5 cursor-pointer ${
                                previewMode === 'auto' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              미디어 미리보기
                            </button>
                            <button
                              type="button"
                              onClick={() => setPreviewMode('hex')}
                              className={`px-2 py-0.5 cursor-pointer ${
                                previewMode === 'hex' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              Hex 덤프
                            </button>
                          </div>
                        )}
                      </div>

                      {previewMode === 'auto' && carvedPreviewUrl ? (
                        <div className="p-3 flex flex-col items-center justify-center bg-slate-950/80">
                          <img
                            src={carvedPreviewUrl}
                            alt={`Carved LBA ${targetLba}`}
                            className="max-h-56 w-auto rounded border border-slate-800 object-contain"
                          />
                        </div>
                      ) : previewMode === 'auto' && carvedTextPreview ? (
                        <pre className="p-3 text-[11px] leading-relaxed text-slate-200 max-h-48 overflow-auto whitespace-pre-wrap font-mono">
                          {carvedTextPreview}
                        </pre>
                      ) : (
                        <div className="p-3 font-mono text-[11px] space-y-1.5">
                          <div className="overflow-x-auto py-1">
                            <pre className="text-emerald-400 font-mono text-[11px] leading-relaxed">
                              {result.hexPreview}
                            </pre>
                          </div>

                          <div className="border-t border-slate-800 pt-1 text-[10px] text-slate-400 flex items-center justify-between">
                            <span>ASCII 디코딩 미리보기:</span>
                            <span className="text-slate-200 font-mono truncate max-w-[400px]">
                              {result.rawAsciiPreview}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="p-4 rounded-lg border bg-amber-50 dark:bg-amber-950/30 border-amber-500/40 text-amber-900 dark:text-amber-200 space-y-2">
                  <div className="flex items-center gap-2 font-bold text-sm">
                    <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>{result.signatureName}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
                    {result.errorReason || '직접 섹터 핸들 권한이 없어 비트 카빙을 수행할 수 없습니다. 가짜 바이너리 덤프는 생성되지 않습니다.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Informational Guidelines */}
          <div className="p-3 rounded-lg border bg-slate-50 dark:bg-slate-900/30 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-[11px] space-y-1">
            <div className="font-semibold text-slate-700 dark:text-slate-300">
              비트 카빙(Bit Carving) 동작 기준 안내
            </div>
            <p>
              1. <strong>Raw LBA 직독 및 EOF 트림</strong>: 마운트된 브라우저 디스크 이미지(OPFS/.img) 또는 Tauri 데스크톱 물리 디스크(<code className="font-mono">\\.\PhysicalDriveN</code>)의 지정된 LBA 오프셋에서 최대 2MB 윈도우를 판독하여 파일 시그니처와 EOF 경계를 정확히 절단·복원합니다.
            </p>
            <p>
              2. <strong>무가공 원칙</strong>: 실물 디스크 핸들이나 마운트된 이미지가 없는 상태에서는 가짜 섹터 Hex 데이터를 생성하지 않고 마운트/연결 필요 상태를 명확히 보고합니다.
            </p>
          </div>
        </div>

        {/* Footer */}
        {!isInline && (
          <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-end">
            <button
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 dark:bg-slate-200 dark:hover:bg-slate-100 text-white dark:text-slate-900 transition-colors cursor-pointer"
            >
              닫기
            </button>
          </div>
        )}

      </div>
    </div>
  );
};
