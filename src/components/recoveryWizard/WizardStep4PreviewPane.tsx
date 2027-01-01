/**
 * @file WizardStep4PreviewPane.tsx
 * @brief Rich multi-format binary preview pane for Step 4 recovery results:
 *        images (EXIF), video/audio, ZIP/OOXML directory listing, PDF summary,
 *        auto-decoded text, and 0x00-highlighted Hex viewer with 4-axis grade footer.
 * @license Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Clock, Wrench } from 'lucide-react';
import {
  ArtifactValidationState,
  formatByteSize,
  RecoveredFileArtifact,
  triggerBlobDownload
} from '../../utils/realRecoveryEngine';
import {
  computeSha256HexAsync,
  ContainerStructureReport,
  repairCorruptJpegHeader,
  repairFragmentedMp4,
  validateContainerStructure
} from '../../utils/forensicAudit';
import {
  decodeTextWithAutoEncoding,
  detectZeroPaddedOffsetRanges,
  extractImageMetadataSummary,
  extractPdfMetadataSummary,
  isExistingFolderFile,
  parseZipCentralDirectoryPreview
} from '../../utils/recoveryEnhancements';
import type { FriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';
import { getGradeBadgeClasses } from '../../utils/wizardExportHelpers';

export interface PreviewDerivedSummary {
  zipInfo: ReturnType<typeof parseZipCentralDirectoryPreview> | null;
  imageMeta: ReturnType<typeof extractImageMetadataSummary> | null;
  pdfMeta: ReturnType<typeof extractPdfMetadataSummary> | null;
  isTextLike: boolean;
  decodedText: ReturnType<typeof decodeTextWithAutoEncoding> | null;
  zeroRuns: ReturnType<typeof detectZeroPaddedOffsetRanges>;
}

export interface WizardStep4PreviewPaneProps {
  en: boolean;
  showFolderTree: boolean;
  workbenchPaneHeightPx: number;
  sourceDiskInfo?: FriendlyDiskLabel | null;
  previewArtifact: RecoveredFileArtifact | null;
  previewMode: 'auto' | 'hex';
  setPreviewMode: (mode: 'auto' | 'hex') => void;
  previewTruncatedHint: boolean;
  isLoadingPreview: boolean;
  previewBytes: Uint8Array | null;
  previewImageUrl: string | null;
  previewMediaUrl: { url: string; kind: 'video' | 'audio'; mime: string } | null;
  previewDerived: PreviewDerivedSummary | null;
  previewCrc32: string | null;
  previewValidation: { state: ArtifactValidationState; note: string } | null;
}

export const WizardStep4PreviewPane: React.FC<WizardStep4PreviewPaneProps> = ({
  en,
  showFolderTree,
  workbenchPaneHeightPx,
  sourceDiskInfo,
  previewArtifact,
  previewMode,
  setPreviewMode,
  previewTruncatedHint,
  isLoadingPreview,
  previewBytes,
  previewImageUrl,
  previewMediaUrl,
  previewDerived,
  previewCrc32,
  previewValidation
}) => {
  const [previewSha256, setPreviewSha256] = useState<string | null>(null);
  const [deepStructure, setDeepStructure] = useState<ContainerStructureReport | null>(null);
  const [isRepairing, setIsRepairing] = useState(false);
  const [repairFeedback, setRepairFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setPreviewSha256(null);
    setRepairFeedback(null);
    if (!previewArtifact || !previewBytes || previewBytes.length === 0) return;
    void import('../../utils/workerPool')
      .then(({ computeSha256InWorker }) => computeSha256InWorker(previewBytes))
      .then(hex => {
        if (active) setPreviewSha256(hex);
      })
      .catch(() => {
        if (active) void computeSha256HexAsync(previewBytes).then(hex => { if (active) setPreviewSha256(hex); });
      });
    return () => {
      active = false;
    };
  }, [previewArtifact?.id, previewBytes]);

  useEffect(() => {
    let active = true;
    setDeepStructure(null);
    if (!previewArtifact || !previewBytes || previewBytes.length === 0) return;
    const ext = (previewArtifact.extension || '').trim().toLowerCase().replace(/^\./, '');
    if (!['png', 'jpg', 'jpeg', 'mp4', 'mov', 'pdf', 'zip', 'docx', 'xlsx', 'pptx'].includes(ext)) {
      return;
    }
    void import('../../utils/workerPool')
      .then(({ validateContainerInWorker }) => validateContainerInWorker(previewBytes, ext))
      .then(report => {
        if (active) setDeepStructure(report);
      })
      .catch(() => {
        if (active) setDeepStructure(validateContainerStructure(previewBytes, ext));
      });
    return () => {
      active = false;
    };
  }, [previewArtifact?.id, previewArtifact?.extension, previewBytes]);

  const handleDownloadStructuralRepair = () => {
    if (!previewArtifact || !previewBytes || isRepairing) return;
    const ext = (previewArtifact.extension || '').trim().toLowerCase().replace(/^\./, '');
    if (ext !== 'jpg' && ext !== 'jpeg' && ext !== 'mp4' && ext !== 'mov') return;
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'video/mp4';
    const outName = previewArtifact.name.replace(/(\.[^.]+)?$/i, '_repaired$1');
    setIsRepairing(true);
    setRepairFeedback(null);
    void import('../../utils/workerPool')
      .then(({ repairMediaInWorker }) => repairMediaInWorker(previewBytes, ext))
      .then(res => {
        triggerBlobDownload(res.repaired, outName, mime);
        const actionSummary = res.actions?.length
          ? res.actions.join(', ')
          : ext === 'jpg' || ext === 'jpeg'
          ? 'JPEG header/EOI check'
          : 'MP4 Fast-Start/moov check';
        setRepairFeedback({
          ok: true,
          text: en
            ? `Saved ${outName} (${actionSummary})`
            : `${outName} 저장 완료 (${actionSummary})`
        });
      })
      .catch(() => {
        try {
          const fallbackRes =
            ext === 'jpg' || ext === 'jpeg'
              ? repairCorruptJpegHeader(previewBytes)
              : repairFragmentedMp4(previewBytes);
          triggerBlobDownload(fallbackRes.repaired, outName, mime);
          const actionSummary = fallbackRes.actions?.length
            ? fallbackRes.actions.join(', ')
            : 'fallback repair';
          setRepairFeedback({
            ok: true,
            text: en
              ? `Saved ${outName} (${actionSummary})`
              : `${outName} 저장 완료 (${actionSummary})`
          });
        } catch (err: unknown) {
          setRepairFeedback({
            ok: false,
            text:
              err instanceof Error
                ? err.message
                : en
                ? 'Structural repair failed.'
                : '컨테이너 구조 복구에 실패했습니다.'
          });
        }
      })
      .finally(() => {
        setIsRepairing(false);
      });
  };

  return (
    <div
      style={{ height: `${workbenchPaneHeightPx}px` }}
      className={`${
        showFolderTree ? 'lg:col-span-4' : 'lg:col-span-5'
      } border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-[#090D16] flex flex-col min-h-[260px] overflow-hidden`}
    >
      <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
        <span className="truncate flex items-center gap-1.5 min-w-0">
          {previewArtifact ? (
            (() => {
              const pExisting = isExistingFolderFile(previewArtifact);
              const pCarved =
                !pExisting &&
                (previewArtifact.entryStatus === 'carved' ||
                  previewArtifact.collisionState === 'carved_unallocated');
              return (
                <>
                  <span
                    className={`shrink-0 ${
                      pExisting
                        ? 'font-sans not-italic font-semibold text-emerald-700 dark:text-emerald-400'
                        : pCarved
                        ? 'font-mono italic font-bold text-amber-700 dark:text-amber-300'
                        : 'font-mono italic font-bold text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {pExisting
                      ? en
                        ? '[Existing]'
                        : '[현존 파일]'
                      : pCarved
                      ? en
                        ? '[Target · Carved]'
                        : '[복구대상 · 카빙]'
                      : en
                      ? '[Target · Deleted]'
                      : '[복구대상 · 삭제]'}
                  </span>
                  <span
                    className={`truncate ${
                      pExisting
                        ? 'font-sans not-italic font-normal text-emerald-700 dark:text-emerald-400'
                        : pCarved
                        ? 'font-mono italic font-bold underline decoration-dotted decoration-amber-500/70 underline-offset-2 text-amber-700 dark:text-amber-300'
                        : 'font-mono italic font-bold underline decoration-dashed decoration-rose-500/70 underline-offset-2 text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {previewArtifact.name}
                  </span>
                </>
              );
            })()
          ) : (
            <span className="font-bold text-slate-700 dark:text-slate-200">
              {en ? 'Select a file to preview' : '파일을 클릭해 미리보기'}
            </span>
          )}
        </span>
        {previewArtifact && (
          <div className="flex items-center gap-1.5 shrink-0">
            {previewTruncatedHint && (
              <span className="text-[10px] font-mono text-amber-600 dark:text-amber-400">
                {en ? '8MB Sample' : '앞 8MB 샘플'}
              </span>
            )}
            <div className="inline-flex border border-slate-200 dark:border-slate-700 rounded overflow-hidden text-[10px]">
              <button
                type="button"
                onClick={() => setPreviewMode('auto')}
                className={`px-2 py-0.5 cursor-pointer ${
                  previewMode === 'auto' ? 'bg-blue-600 text-white font-bold' : 'text-slate-500'
                }`}
              >
                Auto
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('hex')}
                className={`px-2 py-0.5 cursor-pointer ${
                  previewMode === 'hex' ? 'bg-blue-600 text-white font-bold' : 'text-slate-500'
                }`}
              >
                Hex
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 text-xs flex flex-col gap-2">
        {isLoadingPreview ? (
          <div className="py-10 text-center text-slate-500 font-mono">
            {en ? 'Extracting binary stream...' : '실제 바이너리 페이로드 판독 중...'}
          </div>
        ) : !previewArtifact || !previewBytes ? (
          <div className="py-10 text-center text-slate-500">
            {en
              ? 'Click any row on the left to inspect its genuine binary/image/archive/media content.'
              : '목록에서 파일을 선택하면 이미지(EXIF)·ZIP 내부목록·PDF·텍스트(EUC-KR/UTF-8)·미디어·Hex 및 4축 점수를 표시합니다.'}
          </div>
        ) : previewMode === 'auto' && previewImageUrl ? (
          <div className="space-y-2 text-center flex-1 flex flex-col items-center justify-center min-h-0">
            <img
              src={previewImageUrl}
              alt={previewArtifact.name}
              className="max-h-[calc(100%-44px)] max-w-full mx-auto rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 object-contain"
            />
            <div className="text-[10px] font-mono tabular-nums text-slate-500 shrink-0 space-y-0.5">
              <div>
                {previewDerived?.imageMeta?.dimensions
                  ? `${previewDerived.imageMeta.dimensions} · `
                  : ''}
                {previewBytes.length.toLocaleString()} B · CRC32 {previewCrc32}
              </div>
              {(previewDerived?.imageMeta?.cameraMake ||
                previewDerived?.imageMeta?.cameraModel ||
                previewDerived?.imageMeta?.capturedAt) && (
                <div className="text-sky-600 dark:text-sky-400">
                  EXIF:{' '}
                  {[
                    previewDerived.imageMeta.cameraMake,
                    previewDerived.imageMeta.cameraModel,
                    previewDerived.imageMeta.capturedAt
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
            </div>
          </div>
        ) : previewMode === 'auto' && previewMediaUrl ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-2">
            {previewMediaUrl.kind === 'video' ? (
              <video
                controls
                src={previewMediaUrl.url}
                className="max-h-[240px] w-full rounded border border-slate-700 bg-black"
              />
            ) : (
              <audio controls src={previewMediaUrl.url} className="w-full" />
            )}
            <div className="text-[11px] font-mono tabular-nums text-slate-500">
              {previewMediaUrl.mime} · {formatByteSize(previewBytes.length)}
              {previewTruncatedHint ? ` (${en ? 'Partial stream' : '앞부분 샘플'})` : ''}
            </div>
          </div>
        ) : previewMode === 'auto' && previewDerived?.zipInfo ? (
          <div className="flex-1 flex flex-col min-h-0 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 dark:text-slate-300">
              <span className="font-bold">
                {en ? 'Archive Central Directory' : '압축 / OOXML 내부 엔트리 목록'} (
                {previewDerived.zipInfo.totalEntriesDeclared})
              </span>
              {previewDerived.zipInfo.truncatedParse && (
                <span className="text-amber-600 dark:text-amber-400">
                  {en ? 'Local Headers Only (EOCD Missing)' : 'EOCD 누락 · 로컬 헤더 기반 복구'}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900">
              <table className="w-full text-left text-[10px] font-mono">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-500 sticky top-0">
                  <tr>
                    <th className="p-1.5">{en ? 'Entry Path' : '내부 경로'}</th>
                    <th className="p-1.5 text-right">{en ? 'Size' : '원본 크기'}</th>
                    <th className="p-1.5 text-right">CRC32</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {previewDerived.zipInfo.entries.map((entry, idx) => (
                    <tr key={`${entry.name}-${idx}`}>
                      <td className="p-1.5 truncate max-w-[180px] text-slate-700 dark:text-slate-200">
                        {entry.name}
                      </td>
                      <td className="p-1.5 text-right tabular-nums text-slate-500">
                        {formatByteSize(entry.uncompressedSize)}
                      </td>
                      <td className="p-1.5 text-right tabular-nums text-slate-400">
                        {entry.crc32Hex}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : previewMode === 'auto' && previewDerived?.pdfMeta ? (
          <div className="flex-1 flex flex-col min-h-0 space-y-2">
            <div className="p-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold text-blue-600 dark:text-blue-400">
                  PDF v{previewDerived.pdfMeta.pdfVersion} · ~
                  {previewDerived.pdfMeta.estimatedPages} {en ? 'page(s)' : '페이지'}
                </span>
                <span className="text-slate-500">
                  xref:{previewDerived.pdfMeta.hasXref ? 'OK' : 'MISSING'} · EOF:
                  {previewDerived.pdfMeta.hasEof ? 'OK' : 'MISSING'}
                </span>
              </div>
              {previewDerived.pdfMeta.titleHint && (
                <div className="text-slate-600 dark:text-slate-300 truncate">
                  Title: {previewDerived.pdfMeta.titleHint}
                </div>
              )}
            </div>
            <pre className="flex-1 min-h-[120px] p-2.5 rounded bg-slate-900 text-slate-200 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all overflow-y-auto">
              {previewDerived.decodedText?.text || ''}
            </pre>
          </div>
        ) : previewMode === 'auto' &&
          previewDerived?.isTextLike &&
          previewDerived.decodedText ? (
          <div className="flex-1 flex flex-col min-h-0 space-y-1.5">
            <div className="text-[10px] font-mono text-slate-500 flex items-center justify-between">
              <span>
                {en ? 'Detected Charset:' : '감지 인코딩:'}{' '}
                <strong className="text-blue-600 dark:text-blue-400">
                  {previewDerived.decodedText.encoding}
                </strong>
              </span>
              <span className="tabular-nums">{formatByteSize(previewBytes.length)}</span>
            </div>
            <pre className="flex-1 min-h-[150px] p-2.5 rounded bg-slate-900 text-slate-200 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all overflow-y-auto">
              {previewDerived.decodedText.text}
            </pre>
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-h-0 space-y-1.5">
            {previewDerived && previewDerived.zeroRuns.length > 0 && (
              <div className="px-2 py-1 rounded border border-amber-500/40 bg-amber-500/10 text-[10px] font-mono text-amber-700 dark:text-amber-300">
                {en
                  ? `Detected ${previewDerived.zeroRuns.length} 0x00 zero-filled sector block(s) — highlighted below.`
                  : `0x00 패딩 의심 섹터 블록 ${previewDerived.zeroRuns.length}구간 감지됨 — 아래 Amber 행으로 강조 표시`}
              </div>
            )}
            <div className="flex-1 min-h-[150px] p-2.5 rounded bg-slate-900 text-emerald-400 font-mono text-[10px] leading-snug overflow-x-auto overflow-y-auto tabular-nums">
              {Array.from(
                { length: Math.min(80, Math.ceil(previewBytes.length / 16)) },
                (_, row) => {
                  const off = row * 16;
                  const slice = previewBytes.subarray(off, off + 16);
                  const byteArr = Array.from<number>(slice);
                  const isZeroRow = byteArr.length >= 16 && byteArr.every(b => b === 0);
                  const inZeroSpan =
                    isZeroRow &&
                    Boolean(
                      previewDerived?.zeroRuns.some(
                        z => off >= z.offsetBytes && off < z.offsetBytes + z.lengthBytes
                      )
                    );
                  const hexCols = byteArr
                    .map((b: number) => b.toString(16).toUpperCase().padStart(2, '0'))
                    .join(' ')
                    .padEnd(47, ' ');
                  const ascii = byteArr
                    .map((b: number) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
                    .join('');
                  return (
                    <div
                      key={off}
                      className={`whitespace-pre ${
                        inZeroSpan
                          ? 'bg-amber-500/15 text-amber-300'
                          : isZeroRow
                          ? 'text-slate-500'
                          : ''
                      }`}
                    >
                      {`${off.toString(16).toUpperCase().padStart(6, '0')}  ${hexCols}  |${ascii}|${
                        inZeroSpan ? '  [0x00 PAD]' : ''
                      }`}
                    </div>
                  );
                }
              )}
            </div>
          </div>
        )}
      </div>

      {previewArtifact && (
        <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 text-[10px] font-mono tabular-nums text-slate-500 space-y-1 bg-slate-100/50 dark:bg-[#0B101D]">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span
                className={`rounded border px-1.5 py-0.5 font-bold ${getGradeBadgeClasses(
                  previewArtifact.recoverabilityGrade
                )}`}
              >
                {previewArtifact.recoverabilityGrade || 'C'}{' '}
                {previewArtifact.recoverabilityScore ?? previewArtifact.confidencePct}
              </span>
              {previewArtifact.gradeBreakdown && (
                <span className="truncate text-slate-600 dark:text-slate-300">
                  C:{previewArtifact.gradeBreakdown.clusterIntegrityPts}/40 · S:
                  {previewArtifact.gradeBreakdown.containerValidationPts}/30 · E:
                  {previewArtifact.gradeBreakdown.entropyHealthPts}/15 · M:
                  {previewArtifact.gradeBreakdown.metadataCompletenessPts}/15
                </span>
              )}
            </span>
            <span className="shrink-0">CRC32 {previewCrc32 || '-'}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`truncate ${
                (previewValidation?.state || previewArtifact.validationState) === 'valid'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : (previewValidation?.state || previewArtifact.validationState) ===
                      'zero_padded' ||
                    (previewValidation?.state || previewArtifact.validationState) ===
                      'truncated_footer'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {previewArtifact.conflictingOwnerHint
                ? `${previewArtifact.conflictingOwnerHint} · `
                : ''}
              {previewValidation?.note ||
                previewArtifact.validationNote ||
                previewArtifact.sourceMethod}
            </span>
            {(previewArtifact.zeroPaddedSectors ?? 0) > 0 && (
              <span className="shrink-0 text-amber-600 dark:text-amber-400">
                0x00 Pad: {previewArtifact.zeroPaddedSectors}s
              </span>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 text-slate-400">
            <span
              className="truncate"
              title={sourceDiskInfo?.detail}
            >
              {sourceDiskInfo ? `[${sourceDiskInfo.shortBadge}] ` : ''}
              {previewArtifact.recycleBinOriginalPath
                ? `$I→${previewArtifact.recycleBinOriginalPath}`
                : `${previewArtifact.journalSource || previewArtifact.sourceMethod}${
                    previewArtifact.originalNameSource
                      ? ` · ${previewArtifact.originalNameSource}`
                      : ''
                  }${
                    previewArtifact.originalNameFallback
                      ? ` (${previewArtifact.originalNameFallback} → ${previewArtifact.name})`
                      : ''
                  } · LBA #${previewArtifact.startLba.toLocaleString()}${
                    previewArtifact.clusterRanges && previewArtifact.clusterRanges.length > 1
                      ? ` (${previewArtifact.clusterRanges.length} extents)`
                      : ''
                  }`}
            </span>
            {(previewArtifact.deletedTimestampIso || previewArtifact.modifiedTimestampIso) && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <Clock className="w-3 h-3" />
                {(
                  previewArtifact.deletedTimestampIso ||
                  previewArtifact.modifiedTimestampIso ||
                  ''
                )
                  .replace('T', ' ')
                  .slice(0, 19)}
              </span>
            )}
          </div>
          {(previewSha256 || deepStructure) && (
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-800/70 text-[10px]">
              <span
                className="truncate text-slate-500 dark:text-slate-400"
                title={previewSha256 ? `SHA-256: ${previewSha256}` : undefined}
              >
                {previewSha256 ? `SHA-256 ${previewSha256.slice(0, 16)}…` : ''}
                {deepStructure
                  ? `${previewSha256 ? ' · ' : ''}${
                      deepStructure.valid
                        ? en
                          ? 'Deep Container OK'
                          : '컨테이너 정밀 무결성 정상'
                        : deepStructure.warnings[0] || (en ? 'Structural Anomaly' : '컨테이너 구조 경고')
                    }`
                  : ''}
              </span>
              {deepStructure &&
                previewBytes &&
                !previewTruncatedHint &&
                ((['jpg', 'jpeg'].includes((previewArtifact.extension || '').trim().toLowerCase().replace(/^\./, '')) &&
                  (!deepStructure.details.hasDht || !deepStructure.hasFooter)) ||
                  (['mp4', 'mov'].includes((previewArtifact.extension || '').trim().toLowerCase().replace(/^\./, '')) &&
                    deepStructure.details.hasFtyp &&
                    (!deepStructure.valid || deepStructure.warnings.length > 0))) && (
                  <button
                    type="button"
                    disabled={isRepairing}
                    onClick={handleDownloadStructuralRepair}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-600/15 hover:bg-amber-600/25 disabled:opacity-50 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-semibold shrink-0 cursor-pointer"
                  >
                    <Wrench className="w-2.5 h-2.5" />
                    <span>
                      {isRepairing
                        ? en
                          ? 'Repairing…'
                          : '복구 중…'
                        : en
                        ? 'Repair & Save'
                        : '구조 복구 저장'}
                    </span>
                  </button>
                )}
            </div>
          )}
          {repairFeedback && (
            <div
              className={`text-[10px] font-mono truncate ${
                repairFeedback.ok
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
              title={repairFeedback.text}
            >
              {repairFeedback.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
