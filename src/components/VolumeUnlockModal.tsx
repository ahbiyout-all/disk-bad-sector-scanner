/**
 * @file VolumeUnlockModal.tsx
 * @brief Interactive BitLocker (-FVE-FS-) & Linux LUKS v1/v2 volume inspection and
 *        volatile in-memory decryption modal. Never persists keys or passphrases.
 * @license Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  FileKey2,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlock,
  X
} from 'lucide-react';
import { AppLocale } from '../types';
import {
  DecryptedVolumeOverlay,
  formatByteSize,
  RawMediaTarget
} from '../utils/realRecoveryEngine';
import {
  DetectedEncryptedVolumeCandidate,
  inspectEncryptedVolumesOnTarget,
  unlockBitLockerVolume,
  unlockLuksVolume,
  unlockVeraCryptVolume,
  validateBitLockerRecoveryPassword
} from '../utils/volumeCryptoDecryptor';

export interface VolumeUnlockModalProps {
  isOpen: boolean;
  onClose: () => void;
  mediaTarget: RawMediaTarget | null;
  targetLabel: string;
  locale: AppLocale;
  unlockedOverlays: DecryptedVolumeOverlay[];
  onVolumeUnlocked: (overlay: DecryptedVolumeOverlay) => void;
  onLockOverlay: (overlayId: string) => void;
  onLockAll: () => void;
  onUnlockedAndStartScan?: () => void;
}

export const VolumeUnlockModal: React.FC<VolumeUnlockModalProps> = ({
  isOpen,
  onClose,
  mediaTarget,
  targetLabel,
  locale,
  unlockedOverlays,
  onVolumeUnlocked,
  onLockOverlay,
  onLockAll,
  onUnlockedAndStartScan
}) => {
  const en = locale === 'en';
  const [candidates, setCandidates] = useState<DetectedEncryptedVolumeCandidate[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [isInspecting, setIsInspecting] = useState<boolean>(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  // BitLocker unlock inputs
  const [blAuthMode, setBlAuthMode] = useState<'recovery_key' | 'passphrase' | 'bek_file'>('recovery_key');
  const [blRecoveryKey, setBlRecoveryKey] = useState<string>('');
  const [blPassphrase, setBlPassphrase] = useState<string>('');
  const [blBekBytes, setBlBekBytes] = useState<Uint8Array | null>(null);
  const [blBekFileName, setBlBekFileName] = useState<string>('');

  // LUKS unlock inputs
  const [luksAuthMode, setLuksAuthMode] = useState<'passphrase' | 'keyfile'>('passphrase');
  const [luksPassphrase, setLuksPassphrase] = useState<string>('');
  const [luksKeyfileBytes, setLuksKeyfileBytes] = useState<Uint8Array | null>(null);
  const [luksKeyfileName, setLuksKeyfileName] = useState<string>('');

  // VeraCrypt / TrueCrypt unlock inputs
  const [vcPassphrase, setVcPassphrase] = useState<string>('');
  const [vcPim, setVcPim] = useState<string>('');
  const [vcHashAlg, setVcHashAlg] = useState<'sha512' | 'sha256'>('sha512');
  const [vcIsTrueCrypt, setVcIsTrueCrypt] = useState<boolean>(false);

  const [showSecretText, setShowSecretText] = useState<boolean>(false);
  const [isUnlocking, setIsUnlocking] = useState<boolean>(false);
  const [unlockPct, setUnlockPct] = useState<number>(0);
  const [unlockStatus, setUnlockStatus] = useState<string>('');
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const bekInputRef = useRef<HTMLInputElement | null>(null);
  const luksKeyInputRef = useRef<HTMLInputElement | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const inspectReqIdRef = useRef<number>(0);
  const unlockReqIdRef = useRef<number>(0);
  const unlockAbortRef = useRef<AbortController | null>(null);
  const blBekBytesRef = useRef<Uint8Array | null>(null);
  const luksKeyfileBytesRef = useRef<Uint8Array | null>(null);

  const wipeAllInputSecrets = () => {
    setBlRecoveryKey('');
    setBlPassphrase('');
    setLuksPassphrase('');
    setVcPassphrase('');
    setVcPim('');
    if (blBekBytesRef.current) {
      blBekBytesRef.current.fill(0);
      blBekBytesRef.current = null;
    }
    if (luksKeyfileBytesRef.current) {
      luksKeyfileBytesRef.current.fill(0);
      luksKeyfileBytesRef.current = null;
    }
    setBlBekBytes(null);
    setBlBekFileName('');
    setLuksKeyfileBytes(null);
    setLuksKeyfileName('');
    setShowSecretText(false);
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      inspectReqIdRef.current += 1;
      unlockReqIdRef.current += 1;
      unlockAbortRef.current?.abort();
      unlockAbortRef.current = null;
      if (blBekBytesRef.current) {
        blBekBytesRef.current.fill(0);
        blBekBytesRef.current = null;
      }
      if (luksKeyfileBytesRef.current) {
        luksKeyfileBytesRef.current.fill(0);
        luksKeyfileBytesRef.current = null;
      }
    };
  }, []);

  const runInspect = async () => {
    const reqId = ++inspectReqIdRef.current;
    if (!mediaTarget) {
      setCandidates([]);
      setIsInspecting(false);
      return;
    }
    setIsInspecting(true);
    setInspectError(null);
    try {
      const list = await inspectEncryptedVolumesOnTarget(mediaTarget);
      if (!isMountedRef.current || !isOpenRef.current || inspectReqIdRef.current !== reqId) return;
      setCandidates(list);
      setSelectedIdx(0);
    } catch (err: any) {
      if (!isMountedRef.current || !isOpenRef.current || inspectReqIdRef.current !== reqId) return;
      setInspectError(err?.message || String(err));
    } finally {
      if (isMountedRef.current && inspectReqIdRef.current === reqId) {
        setIsInspecting(false);
      }
    }
  };

  useEffect(() => {
    inspectReqIdRef.current += 1;
    unlockReqIdRef.current += 1;
    unlockAbortRef.current?.abort();
    unlockAbortRef.current = null;
    wipeAllInputSecrets();
    if (isOpen) {
      setUnlockError(null);
      setUnlockStatus('');
      setUnlockPct(0);
      setIsUnlocking(false);
      void runInspect();
    } else {
      setIsInspecting(false);
      setIsUnlocking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetLabel]);

  const selectedCandidate = candidates[selectedIdx] || null;
  const activeOverlayForSelected = useMemo(() => {
    if (!selectedCandidate) return null;
    return (
      unlockedOverlays.find(
        ov => ov.volumeOffsetBytes === selectedCandidate.volumeOffsetBytes
      ) || null
    );
  }, [selectedCandidate, unlockedOverlays]);

  const recoveryKeyValidation = useMemo(() => {
    if (!blRecoveryKey.trim()) return null;
    return validateBitLockerRecoveryPassword(blRecoveryKey);
  }, [blRecoveryKey]);

  if (!isOpen) return null;

  const handleLoadKeyBytes = async (
    file: File | undefined,
    kind: 'bek' | 'luks'
  ) => {
    if (!file) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (!isMountedRef.current || !isOpenRef.current) {
        buf.fill(0);
        return;
      }
      if (kind === 'bek') {
        if (blBekBytesRef.current) blBekBytesRef.current.fill(0);
        blBekBytesRef.current = buf;
        setBlBekBytes(buf);
        setBlBekFileName(`${file.name} (${formatByteSize(buf.length)})`);
      } else {
        if (luksKeyfileBytesRef.current) luksKeyfileBytesRef.current.fill(0);
        luksKeyfileBytesRef.current = buf;
        setLuksKeyfileBytes(buf);
        setLuksKeyfileName(`${file.name} (${formatByteSize(buf.length)})`);
      }
      setUnlockError(null);
    } catch (err: any) {
      if (isMountedRef.current && isOpenRef.current) {
        setUnlockError(
          en
            ? `Failed to read key file: ${err?.message || String(err)}`
            : `키 파일 읽기 실패: ${err?.message || String(err)}`
        );
      }
    }
  };

  const handleUnlockSelected = async () => {
    if (!mediaTarget || !selectedCandidate || isUnlocking) return;
    const reqId = ++unlockReqIdRef.current;
    unlockAbortRef.current?.abort();
    const unlockAbort = new AbortController();
    unlockAbortRef.current = unlockAbort;
    const isStale = () =>
      !isMountedRef.current || !isOpenRef.current || unlockReqIdRef.current !== reqId;

    setIsUnlocking(true);
    setUnlockError(null);
    setUnlockPct(2);
    setUnlockStatus(
      en
        ? `Initializing ${selectedCandidate.kind} key verification...`
        : `${selectedCandidate.kind} 키 검증 초기화 중...`
    );

    try {
      let overlay: DecryptedVolumeOverlay;
      if (selectedCandidate.kind === 'BitLocker') {
        overlay = await unlockBitLockerVolume(mediaTarget, {
          volumeOffsetBytes: selectedCandidate.volumeOffsetBytes,
          volumeLengthBytes: selectedCandidate.volumeLengthBytes,
          label: selectedCandidate.label,
          recoveryPassword: blAuthMode === 'recovery_key' ? blRecoveryKey : undefined,
          passphrase: blAuthMode === 'passphrase' ? blPassphrase : undefined,
          bekKeyBytes: blAuthMode === 'bek_file' && blBekBytes ? blBekBytes : undefined,
          signal: unlockAbort.signal,
          onProgress: (pct, msg) => {
            if (isStale()) return;
            setUnlockPct(pct);
            setUnlockStatus(msg);
          }
        });
      } else if (selectedCandidate.kind === 'VeraCrypt') {
        const pimNum = vcPim.trim() ? Math.max(0, parseInt(vcPim.trim(), 10) || 0) : 0;
        overlay = await unlockVeraCryptVolume(mediaTarget, {
          volumeOffsetBytes: selectedCandidate.volumeOffsetBytes,
          volumeLengthBytes: selectedCandidate.volumeLengthBytes,
          label: selectedCandidate.label,
          passphrase: vcPassphrase,
          pim: pimNum,
          hashAlg: vcHashAlg,
          isTrueCrypt: vcIsTrueCrypt,
          signal: unlockAbort.signal,
          onProgress: (pct, msg) => {
            if (isStale()) return;
            setUnlockPct(pct);
            setUnlockStatus(msg);
          }
        });
      } else {
        overlay = await unlockLuksVolume(mediaTarget, {
          volumeOffsetBytes: selectedCandidate.volumeOffsetBytes,
          volumeLengthBytes: selectedCandidate.volumeLengthBytes,
          label: selectedCandidate.label,
          passphrase: luksAuthMode === 'passphrase' ? luksPassphrase : undefined,
          keyfileBytes: luksAuthMode === 'keyfile' && luksKeyfileBytes ? luksKeyfileBytes : undefined,
          signal: unlockAbort.signal,
          onProgress: (pct, msg) => {
            if (isStale()) return;
            setUnlockPct(pct);
            setUnlockStatus(msg);
          }
        });
      }

      if (isStale()) return;
      onVolumeUnlocked(overlay);
      // Scrub passphrase inputs after successful unlock
      setBlRecoveryKey('');
      setBlPassphrase('');
      setLuksPassphrase('');
      setVcPassphrase('');
      setVcPim('');
      if (blBekBytesRef.current) {
        blBekBytesRef.current.fill(0);
        blBekBytesRef.current = null;
      }
      if (luksKeyfileBytesRef.current) {
        luksKeyfileBytesRef.current.fill(0);
        luksKeyfileBytesRef.current = null;
      }
      setBlBekBytes(null);
      setBlBekFileName('');
      setLuksKeyfileBytes(null);
      setLuksKeyfileName('');
      setUnlockPct(100);
      setUnlockStatus(
        en
          ? `Unlocked cleanly (${overlay.cipherSummary}). Scans now read decrypted plaintext transparently.`
          : `복호화 잠금 해제 완료 (${overlay.cipherSummary}) — 이제 일반 드라이브처럼 스캔·복구할 수 있습니다.`
      );
    } catch (err: any) {
      if (isStale()) return;
      setUnlockError(err?.message || String(err));
      setUnlockPct(0);
    } finally {
      if (isMountedRef.current && unlockReqIdRef.current === reqId) {
        setIsUnlocking(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!isUnlocking) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {en
                  ? 'BitLocker & LUKS Encrypted Volume Unlock'
                  : 'BitLocker · LUKS 암호화 볼륨 실시간 복호화 잠금 해제'}
              </h3>
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                {targetLabel}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isUnlocking}
            onClick={onClose}
            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 cursor-pointer disabled:opacity-40"
            aria-label={en ? 'Close' : '닫기'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Volatile RAM Security Guarantee */}
          <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-[11px] leading-relaxed">
              {en
                ? 'Zero-Persistence Guarantee: Recovery keys, passphrases, and master keys stay strictly in volatile RAM during this session and are zero-wiped immediately when locked or closed. Nothing is written to storage or .dsscan.json.'
                : '메모리 전용 보안 보증: 입력한 48자리 복구 키, 암호 및 추출된 FVEK/Master Key는 디스크나 저장소(.dsscan.json)에 절대 저장되지 않으며, 재잠금 또는 창 종료 시 즉시 RAM에서 0x00으로 소거됩니다.'}
            </div>
          </div>

          {/* Active Unlocked Summary */}
          {unlockedOverlays.length > 0 && (
            <div className="p-3 rounded-md border border-blue-500/30 bg-blue-500/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-blue-800 dark:text-blue-200 flex items-center gap-1.5">
                  <Unlock className="w-3.5 h-3.5 text-emerald-500" />
                  <span>
                    {en
                      ? `${unlockedOverlays.length} Encrypted Volume(s) Currently Unlocked`
                      : `현재 복호화 잠금 해제된 볼륨 ${unlockedOverlays.length}개`}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isUnlocking}
                  onClick={onLockAll}
                  className="px-2 py-1 rounded border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 text-[11px] font-semibold cursor-pointer"
                >
                  {en ? 'Lock All & Wipe RAM Keys' : '전체 다시 잠금 (키 소거)'}
                </button>
              </div>
              <div className="space-y-1">
                {unlockedOverlays.map(ov => (
                  <div
                    key={ov.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white/80 dark:bg-[#090D16] border border-blue-500/20 font-mono text-[11px]"
                  >
                    <span className="truncate">
                      <strong className="text-emerald-600 dark:text-emerald-400">[{ov.kind}]</strong>{' '}
                      {ov.label} · {ov.cipherSummary} · {ov.protectorSummary}
                    </span>
                    <button
                      type="button"
                      disabled={isUnlocking}
                      onClick={() => onLockOverlay(ov.id)}
                      className="text-[11px] text-red-600 dark:text-red-400 hover:underline font-sans font-semibold cursor-pointer shrink-0"
                    >
                      {en ? 'Re-lock' : '다시 잠금'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Scan / Refresh Candidates */}
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-700 dark:text-slate-200">
              {en ? 'Detected Encrypted Partitions / Containers' : '감지된 암호화 파티션 · 컨테이너'}
            </span>
            <button
              type="button"
              disabled={isInspecting || isUnlocking || !mediaTarget}
              onClick={() => void runInspect()}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3 h-3 ${isInspecting ? 'animate-spin' : ''}`} />
              <span>{en ? 'Re-detect' : '다시 탐지'}</span>
            </button>
          </div>

          <div className="p-2.5 rounded-md border border-blue-200 dark:border-blue-800/60 bg-blue-50/70 dark:bg-blue-950/25 text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
            {en
              ? 'Pure-TypeScript offline unlock supports BitLocker, LUKS1/LUKS2 (PBKDF2 & Argon2id/Argon2i up to 512 MiB), and VeraCrypt/TrueCrypt (AES-XTS-256). TPM-only BitLocker still requires: '
              : 'BitLocker · LUKS1/LUKS2(PBKDF2 및 512 MiB 이하 Argon2id/Argon2i) · VeraCrypt/TrueCrypt 오프라인 복호화를 지원합니다. TPM 전용 BitLocker는 OS 도구가 필요합니다: '}
            <span className="font-mono text-[10px] text-blue-700 dark:text-blue-300">
              manage-bde -unlock E: -RecoveryPassword … / cryptsetup open …
            </span>
          </div>

          {inspectError && (
            <div className="p-2.5 rounded border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300">
              {inspectError}
            </div>
          )}

          {isInspecting ? (
            <div className="p-6 text-center text-slate-500 dark:text-slate-400 flex flex-col items-center gap-2 border border-slate-200 dark:border-slate-800 rounded-md">
              <Cpu className="w-6 h-6 animate-spin text-blue-600" />
              <span>{en ? 'Inspecting BitLocker FVE & LUKS headers...' : 'BitLocker (-FVE-FS-) 및 LUKS 헤더 판독 중...'}</span>
            </div>
          ) : candidates.length === 0 ? (
            <div className="p-5 text-center border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-[#090D16] space-y-1">
              <HardDrive className="w-6 h-6 mx-auto text-slate-400" />
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                {en
                  ? 'No BitLocker (-FVE-FS-) or LUKS encrypted volumes detected on this target.'
                  : '현재 선택된 디스크 또는 이미지에서 BitLocker(-FVE-FS-) · LUKS 암호화 볼륨이 감지되지 않았습니다.'}
              </div>
              <p className="text-[11px] text-slate-500">
                {en
                  ? 'Standard plaintext NTFS, FAT32, exFAT, and ext4 partitions can be scanned directly without unlocking.'
                  : '일반 비암호화 NTFS · FAT32 · exFAT · ext4 볼륨은 잠금 해제 없이 바로 복구 스캔이 가능합니다.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Candidate Selector List */}
              <div className="space-y-1.5">
                {candidates.map((cand, idx) => {
                  const unlockedMatch = unlockedOverlays.find(
                    ov => ov.volumeOffsetBytes === cand.volumeOffsetBytes
                  );
                  const selected = idx === selectedIdx;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => {
                        setSelectedIdx(idx);
                        setUnlockError(null);
                      }}
                      className={`w-full text-left p-3 rounded-md border transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                        selected
                          ? 'border-blue-600 bg-blue-600/10'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] hover:border-blue-500/50'
                      }`}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300 font-mono text-[10px]">
                            {cand.kind}
                          </span>
                          <span className="truncate">{cand.label}</span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          LBA {cand.startLba.toLocaleString()}~{cand.endLba.toLocaleString()} ({formatByteSize(cand.volumeLengthBytes)})
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300">
                          {cand.diagnosticNote}
                        </div>
                      </div>
                      {unlockedMatch ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-semibold text-[11px] inline-flex items-center gap-1 shrink-0">
                          <Unlock className="w-3 h-3" />
                          {en ? 'Unlocked' : '해제됨'}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold text-[11px] inline-flex items-center gap-1 shrink-0">
                          <Lock className="w-3 h-3" />
                          {en ? 'Locked' : '잠김'}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Unlock Form for Selected Candidate */}
              {selectedCandidate && !activeOverlayForSelected && (
                <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] space-y-3">
                  {selectedCandidate.kind === 'BitLocker' ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {en ? 'BitLocker Unlock Method' : 'BitLocker 잠금 해제 수단 선택'}
                        </span>
                        <div className="inline-flex p-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                          <button
                            type="button"
                            onClick={() => setBlAuthMode('recovery_key')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                              blAuthMode === 'recovery_key'
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {en ? '48-Digit Recovery Key' : '48자리 복구 키'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setBlAuthMode('passphrase')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                              blAuthMode === 'passphrase'
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {en ? 'Passphrase' : '암호 (Passphrase)'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setBlAuthMode('bek_file')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                              blAuthMode === 'bek_file'
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {en ? '.BEK Keyfile' : '.BEK 키 파일'}
                          </button>
                        </div>
                      </div>

                      {blAuthMode === 'recovery_key' && (
                        <div className="space-y-1.5">
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            {en
                              ? '48-Digit BitLocker Recovery Password (8 groups × 6 digits)'
                              : 'BitLocker 48자리 복구 암호 (6자리 × 8그룹)'}
                          </label>
                          <input
                            type="text"
                            value={blRecoveryKey}
                            onChange={e => setBlRecoveryKey(e.target.value)}
                            placeholder="XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX"
                            className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs tracking-wider"
                          />
                          {recoveryKeyValidation && (
                            <div
                              className={`text-[11px] font-mono ${
                                recoveryKeyValidation.valid
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {recoveryKeyValidation.valid
                                ? en
                                  ? 'Mod-11 check-digit validation passed for all 8 groups.'
                                  : '8개 그룹(48자리) BitLocker Mod-11 체크섬 검증 통과 — 잠금 해제 가능'
                                : recoveryKeyValidation.errorMessage}
                            </div>
                          )}
                        </div>
                      )}

                      {blAuthMode === 'passphrase' && (
                        <div className="space-y-1.5">
                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            {en ? 'BitLocker User Passphrase' : 'BitLocker 사용자 암호 (Passphrase)'}
                          </label>
                          <div className="relative">
                            <input
                              type={showSecretText ? 'text' : 'password'}
                              value={blPassphrase}
                              onChange={e => setBlPassphrase(e.target.value)}
                              placeholder={en ? 'Enter BitLocker passphrase...' : 'BitLocker 암호 입력...'}
                              className="w-full pl-3 pr-9 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => setShowSecretText(prev => !prev)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                            >
                              {showSecretText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>
                      )}

                      {blAuthMode === 'bek_file' && (
                        <div className="space-y-2">
                          <input
                            ref={bekInputRef}
                            type="file"
                            className="hidden"
                            onChange={e => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              void handleLoadKeyBytes(file, 'bek');
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => bekInputRef.current?.click()}
                            className="w-full py-2.5 px-3 rounded border border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 bg-white dark:bg-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <FileKey2 className="w-4 h-4 text-blue-600" />
                            <span>
                              {blBekFileName || (en ? 'Choose BitLocker .BEK / 32-byte key file' : 'BitLocker .BEK 또는 32바이트 키 파일 선택')}
                            </span>
                          </button>
                        </div>
                      )}
                    </>
                  ) : selectedCandidate.kind === 'APFS_Encrypted' ? (
                    <div className="p-3 rounded border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 text-[11px] leading-relaxed">
                      {en
                        ? 'Apple APFS FileVault2 encrypted volume detected. Apple Secure Enclave / keybag unlocking requires macOS Recovery Key or DiskArbitration mount prior to scanning.'
                        : 'Apple APFS FileVault2 암호화 볼륨입니다. Apple Keybag/복구 키 복호화는 macOS 환경에서 볼륨을 잠금 해제한 뒤 이미지를 마운트해 스캔해야 합니다.'}
                    </div>
                  ) : selectedCandidate.kind === 'VeraCrypt' ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {en ? 'VeraCrypt / TrueCrypt Unlock' : 'VeraCrypt / TrueCrypt 헤더 복호화'}
                        </span>
                        <div className="flex items-center gap-2">
                          <select
                            value={vcHashAlg}
                            onChange={e => setVcHashAlg(e.target.value as 'sha512' | 'sha256')}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-mono"
                          >
                            <option value="sha512">SHA-512</option>
                            <option value="sha256">SHA-256</option>
                          </select>
                          <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={vcIsTrueCrypt}
                              onChange={e => setVcIsTrueCrypt(e.target.checked)}
                            />
                            <span>TrueCrypt</span>
                          </label>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div className="sm:col-span-2 relative">
                          <input
                            type={showSecretText ? 'text' : 'password'}
                            value={vcPassphrase}
                            onChange={e => setVcPassphrase(e.target.value)}
                            placeholder={en ? 'Enter VeraCrypt passphrase...' : 'VeraCrypt / TrueCrypt 암호 입력...'}
                            className="w-full pl-3 pr-9 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSecretText(prev => !prev)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            {showSecretText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        <input
                          type="number"
                          min={0}
                          value={vcPim}
                          onChange={e => setVcPim(e.target.value)}
                          placeholder={en ? 'PIM (optional)' : 'PIM (선택, 기본 0)'}
                          className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {en ? 'Linux LUKS Unlock Method' : 'Linux LUKS 잠금 해제 수단'}
                        </span>
                        <div className="inline-flex p-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                          <button
                            type="button"
                            onClick={() => setLuksAuthMode('passphrase')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                              luksAuthMode === 'passphrase'
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {en ? 'Passphrase' : '암호 (Passphrase)'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setLuksAuthMode('keyfile')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                              luksAuthMode === 'keyfile'
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {en ? 'Keyfile' : '키 파일 (Keyfile)'}
                          </button>
                        </div>
                      </div>

                      {selectedCandidate.luksSummary?.hasArgon2Only && (
                        <div className="p-2.5 rounded border border-blue-500/40 bg-blue-500/10 text-blue-800 dark:text-blue-200 text-[11px]">
                          {en
                            ? 'LUKS2 Argon2id/Argon2i KDF detected — pure-TS Argon2 derivation is supported up to 512 MiB slot memory.'
                            : 'LUKS2 Argon2id/Argon2i 키슬롯이 감지되었습니다 — 순수 TypeScript Argon2 엔진으로 최대 512 MiB 메모리 슬롯까지 직접 복호화를 지원합니다.'}
                        </div>
                      )}

                      {luksAuthMode === 'passphrase' ? (
                        <div className="relative">
                          <input
                            type={showSecretText ? 'text' : 'password'}
                            value={luksPassphrase}
                            onChange={e => setLuksPassphrase(e.target.value)}
                            placeholder={en ? 'Enter LUKS passphrase...' : 'LUKS 컨테이너 암호 입력...'}
                            className="w-full pl-3 pr-9 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSecretText(prev => !prev)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            {showSecretText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      ) : (
                        <>
                          <input
                            ref={luksKeyInputRef}
                            type="file"
                            className="hidden"
                            onChange={e => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              void handleLoadKeyBytes(file, 'luks');
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => luksKeyInputRef.current?.click()}
                            className="w-full py-2.5 px-3 rounded border border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 bg-white dark:bg-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <FileKey2 className="w-4 h-4 text-blue-600" />
                            <span>
                              {luksKeyfileName || (en ? 'Choose LUKS keyfile binary' : 'LUKS 바이너리 키 파일 선택')}
                            </span>
                          </button>
                        </>
                      )}
                    </>
                  )}

                  {isUnlocking && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono text-blue-600 dark:text-blue-400">
                        <span>{unlockStatus}</span>
                        <span className="tabular-nums">{unlockPct}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-blue-600 transition-all duration-150"
                          style={{ width: `${unlockPct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {unlockError && (
                    <div className="p-2.5 rounded border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300 flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{unlockError}</span>
                    </div>
                  )}

                  {selectedCandidate.kind !== 'APFS_Encrypted' && (
                    <div className="flex justify-end gap-2">
                      {isUnlocking && (
                        <button
                          type="button"
                          onClick={() => {
                            unlockReqIdRef.current += 1;
                            unlockAbortRef.current?.abort();
                            unlockAbortRef.current = null;
                            setIsUnlocking(false);
                            setUnlockPct(0);
                            setUnlockStatus(en ? 'Cancelled by user' : '사용자에 의해 취소됨');
                            void import('../utils/workerPool').then(({ terminateCryptoWorkers }) => terminateCryptoWorkers());
                          }}
                          className="px-3.5 py-2 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>{en ? 'Cancel' : '취소'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          isUnlocking ||
                          (selectedCandidate.kind === 'BitLocker' &&
                            blAuthMode === 'recovery_key' &&
                            (!recoveryKeyValidation || !recoveryKeyValidation.valid)) ||
                          (selectedCandidate.kind === 'BitLocker' && blAuthMode === 'passphrase' && !blPassphrase) ||
                          (selectedCandidate.kind === 'BitLocker' && blAuthMode === 'bek_file' && !blBekBytes) ||
                          (selectedCandidate.kind === 'LUKS' && luksAuthMode === 'passphrase' && !luksPassphrase) ||
                          (selectedCandidate.kind === 'LUKS' && luksAuthMode === 'keyfile' && !luksKeyfileBytes) ||
                          (selectedCandidate.kind === 'VeraCrypt' && !vcPassphrase)
                        }
                        onClick={() => void handleUnlockSelected()}
                        className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
                      >
                        <Unlock className="w-3.5 h-3.5" />
                        <span>
                          {isUnlocking
                            ? en ? 'Decrypting & Verifying...' : '복호화 · 키 검증 중...'
                            : en ? 'Unlock Encrypted Volume' : '볼륨 복호화 잠금 해제'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {activeOverlayForSelected && unlockStatus && !unlockError && (
                <div className="p-3 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="font-semibold">{unlockStatus}</span>
                  </div>
                  {onUnlockedAndStartScan && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onUnlockedAndStartScan();
                      }}
                      className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                    >
                      {en ? 'Re-scan Unlocked Volume Now' : '해제된 볼륨 지금 바로 스캔'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">
            {en
              ? 'AES-XTS · AES-CBC-ESSIV · RFC 3610 AES-CCM · AF-Merge'
              : '순수 로컬 암호 엔진 · AES-XTS · AES-CBC-ESSIV · AES-CCM · AF-Merge'}
          </span>
          <button
            type="button"
            disabled={isUnlocking}
            onClick={onClose}
            className="px-4 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          >
            {en ? 'Done' : '닫기'}
          </button>
        </div>
      </div>
    </div>
  );
};
