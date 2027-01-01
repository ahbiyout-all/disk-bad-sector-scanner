import React from 'react';
import { KeyRound, RotateCcw, ShieldAlert, Unlock, Upload } from 'lucide-react';
import type { DiskDrive, RecoveryUiMode } from '../../types';
import { buildDiagnosticFat32DiskImageBytes, isBrowserMountedDrive } from '../../utils/browserImageMount';
import { isTauriDesktopRuntime } from '../../utils/nativeDriveEngine';
import { DecryptedVolumeOverlay, formatByteSize } from '../../utils/realRecoveryEngine';
import { formatFriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';

export interface WizardStep2TargetProps {
  en: boolean;
  wizardUiMode?: RecoveryUiMode;
  drives: DiskDrive[];
  targetMode: 'drive' | 'file';
  onChangeTargetMode: (mode: 'drive' | 'file') => void;
  targetDriveId: string;
  onChangeTargetDriveId: (id: string) => void;
  localFile: File | null;
  onSetLocalFile: (file: File | null) => void;
  localSectorSize: number;
  onChangeLocalSectorSize: (size: number) => void;
  isDraggingFile: boolean;
  onChangeDraggingFile: (dragging: boolean) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileChosen: (file: File | null | undefined) => void;
  hasBaseMediaTarget: boolean;
  unlockedOverlays: DecryptedVolumeOverlay[];
  onOpenUnlockModal: () => void;
  depthRecommendationSummary?: string;
  onOpenAdvancedOptions?: () => void;
}

export const WizardStep2Target: React.FC<WizardStep2TargetProps> = ({
  en,
  wizardUiMode = 'expert',
  drives,
  targetMode,
  onChangeTargetMode,
  targetDriveId,
  onChangeTargetDriveId,
  localFile,
  onSetLocalFile,
  localSectorSize,
  onChangeLocalSectorSize,
  isDraggingFile,
  onChangeDraggingFile,
  fileInputRef,
  onFileChosen,
  hasBaseMediaTarget,
  unlockedOverlays,
  onOpenUnlockModal,
  depthRecommendationSummary,
  onOpenAdvancedOptions
}) => {
  const hasSelectableDrive = drives.some(d => isTauriDesktopRuntime() || isBrowserMountedDrive(d));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300">
          {wizardUiMode === 'easy'
            ? en
              ? 'Which drive or disk image do you want to recover from?'
              : '어느 드라이브나 디스크 이미지에서 파일을 찾을까요?'
            : en
            ? 'Select Physical Drive or Local Disk Image File'
            : '대상 물리 드라이브 또는 로컬 디스크 이미지 파일 선택'}
        </h3>
        {hasSelectableDrive && (
          <div className="inline-flex border border-slate-200 dark:border-slate-700 rounded overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => onChangeTargetMode('drive')}
              className={`px-3 py-1 font-semibold cursor-pointer whitespace-nowrap ${
                targetMode === 'drive'
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-300'
              }`}
            >
              {en ? 'Mounted / Physical Drive' : '연결 / 마운트 드라이브'}
            </button>
            <button
              type="button"
              onClick={() => onChangeTargetMode('file')}
              className={`px-3 py-1 font-semibold cursor-pointer whitespace-nowrap ${
                targetMode === 'file'
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-300'
              }`}
            >
              {en ? 'Disk Image File' : '이미지 파일 (.img/.dd)'}
            </button>
          </div>
        )}
      </div>

      {targetMode === 'drive' && drives.length > 0 && (
        <div className="space-y-2">
          {drives.map(d => {
            const physPath = d.hardwareSpecs?.devicePhysicalPath || d.mountPoint || d.id;
            const friendly = formatFriendlyDiskLabel({ drive: d, en });
            return (
              <label
                key={d.id}
                className={`flex items-center justify-between p-3.5 rounded-md border cursor-pointer transition-colors ${
                  targetDriveId === d.id
                    ? 'border-blue-600 bg-blue-600/10 dark:bg-blue-500/15'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16]'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <input
                    type="radio"
                    name="targetDrive"
                    checked={targetDriveId === d.id}
                    onChange={() => onChangeTargetDriveId(d.id)}
                    className="text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-slate-100 truncate">
                      {wizardUiMode === 'easy' && friendly
                        ? friendly.displayName
                        : `${d.mountPoint ? `[${d.mountPoint}] ` : ''}${d.model} (${physPath})`}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                      {wizardUiMode === 'easy' && friendly
                        ? friendly.detail
                        : `${d.capacityGb !== null ? `${d.capacityGb} GB` : 'N/A'} · FileSystem: ${d.fileSystem || 'Unknown'} · Sectors: ${d.totalSectors.toLocaleString()}`}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] font-mono text-blue-600 dark:text-blue-400 shrink-0 ml-2">
                  {d.isExternal ? (en ? 'USB / External' : '외장 / USB') : en ? 'Internal' : '내장'}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {(targetMode === 'file' || !hasSelectableDrive) && (
        <div className="space-y-3">
          <div className="p-3.5 rounded-md bg-blue-600/10 border border-blue-600/30 text-xs text-blue-800 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldAlert className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {en ? 'Local Disk Image / File Target' : '로컬 디스크 이미지 / 바이너리 파일 분석 모드'}
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                  {en
                    ? 'Select a disk image (.img, .dd, .vhd, .bin) or generate a ready-to-scan 8MB FAT32 diagnostic image with deleted files.'
                    : 'PC의 디스크 이미지(.img, .dd, .bin)를 선택하거나, 삭제 파일과 MBR/FAT32 구조가 포함된 진단용 8MB 이미지를 즉시 생성해 복구를 실행하세요.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const bytes = buildDiagnosticFat32DiskImageBytes();
                const copy = new Uint8Array(bytes.length);
                copy.set(bytes);
                const diagFile = new File([copy.buffer], 'DiskSentinel_Diag_8MB.img', {
                  type: 'application/octet-stream',
                  lastModified: Date.now()
                });
                onChangeLocalSectorSize(512);
                onFileChosen(diagFile);
              }}
              className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              {en ? 'Load 8MB FAT32 Sample Image' : '8MB FAT32 진단 이미지 즉시 장착'}
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={e => onFileChosen(e.target.files?.[0])}
          />

          <div
            onDragOver={e => {
              e.preventDefault();
              onChangeDraggingFile(true);
            }}
            onDragLeave={() => onChangeDraggingFile(false)}
            onDrop={e => {
              e.preventDefault();
              onChangeDraggingFile(false);
              onFileChosen(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`p-6 rounded-md border-2 border-dashed text-center cursor-pointer transition-colors space-y-2 ${
              isDraggingFile
                ? 'border-blue-500 bg-blue-500/10'
                : localFile
                ? 'border-emerald-500/60 bg-emerald-500/5'
                : 'border-slate-300 dark:border-slate-700 hover:border-blue-500 bg-slate-50 dark:bg-[#090D16]'
            }`}
          >
            <Upload className={`w-7 h-7 mx-auto ${localFile ? 'text-emerald-500' : 'text-blue-500'}`} />
            {localFile ? (
              <div className="space-y-1">
                <div className="font-bold text-slate-900 dark:text-slate-100 text-sm">
                  {localFile.name}
                </div>
                <div className="text-xs font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  {formatByteSize(localFile.size)} ({Math.floor(localFile.size / localSectorSize).toLocaleString()} sectors @ {localSectorSize}B)
                </div>
                <div className="text-[11px] text-slate-500">
                  {en ? 'Click or drop another file to replace' : '다른 파일을 드롭하거나 클릭하여 변경'}
                </div>
                <div>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      onSetLocalFile(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    className="mt-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{en ? 'Unmount File' : '선택 이미지 해제'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {en
                    ? 'Click to browse or drag & drop disk image (.img, .dd, .vhd, .bin) or saved scan doc (.dsscan.json)'
                    : '디스크 이미지(.img, .dd, .vhd, .bin) 또는 저장된 스캔 문서(.dsscan.json)를 클릭/드래그하여 선택'}
                </div>
                <div className="text-[11px] text-slate-500">
                  {en
                    ? 'Streaming File.slice() reader — or drop a .dsscan.json document to recover immediately without re-scanning'
                    : 'File.slice() 스트리밍 판독 — .dsscan.json 문서를 선택하면 재스캔 없이 바로 4단계 복구로 이동합니다'}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 text-xs">
            <label className="text-slate-500 dark:text-slate-400 font-semibold">
              {en ? 'Logical Sector Geometry:' : '논리 섹터 크기:'}
            </label>
            <select
              value={localSectorSize}
              onChange={e => onChangeLocalSectorSize(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
            >
              <option value={512}>512 Bytes / Sector (Standard)</option>
              <option value={4096}>4096 Bytes / Sector (4Kn)</option>
            </select>
          </div>
        </div>
      )}

      {hasBaseMediaTarget && (
        <div
          className={`p-3 rounded-md border flex flex-wrap items-center justify-between gap-2 text-xs ${
            unlockedOverlays.length > 0
              ? 'border-emerald-500/40 bg-emerald-500/10'
              : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {unlockedOverlays.length > 0 ? (
              <Unlock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <KeyRound className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                {unlockedOverlays.length > 0
                  ? en
                    ? `Decrypted Volume Overlay Active (${unlockedOverlays.map(o => o.kind).join(', ')})`
                    : `암호화 볼륨 복호화 활성화됨 (${unlockedOverlays.map(o => `${o.kind}: ${o.cipherSummary}`).join(', ')})`
                  : en
                  ? 'Encrypted Disk? (BitLocker · Linux LUKS)'
                  : 'BitLocker 또는 Linux LUKS로 암호화된 드라이브·이미지인가요?'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {en
                  ? 'Unlock with your 48-digit recovery key or passphrase in volatile memory before scanning.'
                  : '48자리 복구 키 또는 암호로 메모리에서만 안전하게 잠금을 해제하면 일반 디스크처럼 스캔·추출할 수 있습니다.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenUnlockModal}
            className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>
              {unlockedOverlays.length > 0
                ? en ? 'Manage Unlocked Keys' : '복호화 상태 관리'
                : en ? 'Inspect & Unlock Volume' : '암호화 볼륨 검사 · 해제'}
            </span>
          </button>
        </div>
      )}

      {wizardUiMode === 'easy' && hasBaseMediaTarget && (
        <div className="p-3 rounded-md border border-blue-500/25 bg-blue-500/5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <div className="font-semibold text-slate-800 dark:text-slate-200">
              {en
                ? 'Safe Auto Scan Settings Ready'
                : '드라이브 용량에 맞는 안전 스캔 설정이 자동으로 준비되었습니다'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {depthRecommendationSummary ||
                (en
                  ? 'Read-only protection active · automatic depth & original folder restoration.'
                  : '읽기 전용 보호 적용 · 권장 깊이 자동 탐색 · 원래 폴더 구조 유지')}
            </div>
          </div>
          {onOpenAdvancedOptions && (
            <button
              type="button"
              onClick={onOpenAdvancedOptions}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer whitespace-nowrap shrink-0"
            >
              {en ? 'Customize Scan Options' : '세부 옵션 직접 조정'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
