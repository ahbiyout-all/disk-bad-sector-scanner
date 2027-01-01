import React, { useMemo, useState } from 'react';
import { AppLocale, DiskDrive } from '../types';
import {
  autoDetectRaidGeometry,
  computeRaidVirtualCapacityBytes,
  createMissingRaidMember,
  createRaidMemberFromDrive,
  createRaidVirtualContainer,
  RaidGeometryGuess,
  RaidLevelId,
  RaidMemberSource
} from '../utils/raidReconstructor';
import { mountVirtualContainerDrive } from '../utils/browserImageMount';
import { formatByteSize } from '../utils/recovery/recoveryMediaIo';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cpu,
  HardDrive,
  Layers,
  Plus,
  Sparkles,
  Trash2
} from 'lucide-react';

export interface RaidReconstructorPanelProps {
  drives: DiskDrive[];
  locale: AppLocale;
  onSelectDrive: (driveId: string) => void;
  onRescanDrives: () => Promise<void>;
  onMountLocalImage?: () => void;
}

interface ArraySlot {
  slotId: string;
  driveId: string | 'MISSING';
}

const RAID_LEVEL_OPTIONS: Array<{ id: RaidLevelId; label: string; minDisks: number; descKo: string; descEn: string }> = [
  { id: 'raid0', label: 'RAID 0 (Stripe)', minDisks: 2, descKo: '스트라이프 분산 (속도/합산 용량)', descEn: 'Striped array across N disks' },
  { id: 'raid5_ls', label: 'RAID 5 (Left-Symmetric · mdadm)', minDisks: 3, descKo: 'Linux/NAS 기본 패리티 (1개 누락 시 XOR 복구)', descEn: 'Standard parity rotation (supports 1 missing disk)' },
  { id: 'raid5_la', label: 'RAID 5 (Left-Asymmetric)', minDisks: 3, descKo: '좌비대칭 패리티 배치', descEn: 'Left-asymmetric parity layout' },
  { id: 'raid5_rs', label: 'RAID 5 (Right-Symmetric)', minDisks: 3, descKo: '우대칭 패리티 배치', descEn: 'Right-symmetric parity layout' },
  { id: 'raid5_ra', label: 'RAID 5 (Right-Asymmetric)', minDisks: 3, descKo: '우비대칭 패리티 배치', descEn: 'Right-asymmetric parity layout' },
  { id: 'raid1', label: 'RAID 1 (Mirror)', minDisks: 2, descKo: '미러 복제본 읽기', descEn: 'Mirrored read from healthy member' },
  { id: 'jbod', label: 'JBOD / Linear Span', minDisks: 1, descKo: '디스크 순차 연결', descEn: 'Linear disk concatenation' }
];

const STRIPE_OPTIONS = [4096, 8192, 16384, 32768, 65536, 131072, 262144];

export const RaidReconstructorPanel: React.FC<RaidReconstructorPanelProps> = ({
  drives,
  locale,
  onSelectDrive,
  onRescanDrives,
  onMountLocalImage
}) => {
  const en = locale === 'en';
  const [level, setLevel] = useState<RaidLevelId>('raid5_ls');
  const [stripeSizeBytes, setStripeSizeBytes] = useState<number>(65536);
  const [dataOffsetSectors, setDataOffsetSectors] = useState<number>(0);
  const [slots, setSlots] = useState<ArraySlot[]>(() =>
    drives.slice(0, 3).map((d, i) => ({ slotId: `slot-${i}-${d.id}`, driveId: d.id }))
  );
  const [isProbing, setIsProbing] = useState(false);
  const [guesses, setGuesses] = useState<RaidGeometryGuess[]>([]);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isMounting, setIsMounting] = useState(false);

  const memberSources = useMemo<RaidMemberSource[]>(() => {
    const validDrives = slots
      .map(s => drives.find(d => d.id === s.driveId))
      .filter((d): d is DiskDrive => Boolean(d));
    const refSize =
      validDrives[0]?.hardwareSpecs?.totalCapacityBytes ??
      (validDrives[0]?.totalSectors || 1) * (validDrives[0]?.hardwareSpecs?.logicalSectorSize || 512);

    return slots.map((s, idx) => {
      if (s.driveId === 'MISSING') {
        return createMissingRaidMember(idx, refSize || 8 * 1024 * 1024);
      }
      const d = drives.find(item => item.id === s.driveId);
      if (!d) return createMissingRaidMember(idx, refSize || 8 * 1024 * 1024);
      return createRaidMemberFromDrive(d);
    });
  }, [slots, drives]);

  const virtualCapacity = useMemo(() => {
    return computeRaidVirtualCapacityBytes({
      level,
      stripeSizeBytes,
      dataOffsetBytes: dataOffsetSectors * 512,
      members: memberSources
    });
  }, [level, stripeSizeBytes, dataOffsetSectors, memberSources]);

  const missingCount = slots.filter(s => s.driveId === 'MISSING').length;
  const presentCount = slots.length - missingCount;
  const levelInfo = RAID_LEVEL_OPTIONS.find(o => o.id === level) || RAID_LEVEL_OPTIONS[0];
  const maxMissingAllowed = level.startsWith('raid5')
    ? 1
    : level === 'raid1'
    ? Math.max(0, slots.length - 1)
    : 0;
  const canAssemble =
    slots.length >= levelInfo.minDisks &&
    presentCount >= 1 &&
    virtualCapacity > 0 &&
    missingCount <= maxMissingAllowed;

  const handleAddMember = (driveId: string | 'MISSING') => {
    setSlots(prev => [...prev, { slotId: `slot-${Date.now()}-${prev.length}`, driveId }]);
  };

  const handleMoveSlot = (idx: number, dir: -1 | 1) => {
    setSlots(prev => {
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const tmp = copy[idx];
      copy[idx] = copy[nextIdx];
      copy[nextIdx] = tmp;
      return copy;
    });
  };

  const handleAutoDetect = async () => {
    const valid = memberSources.filter(m => !m.isMissing);
    if (valid.length < 2) {
      setStatusMsg({
        type: 'err',
        text: en ? 'Add at least 2 member disks/images first.' : '최소 2개 이상의 멤버 디스크 또는 이미지를 슬롯에 추가하세요.'
      });
      return;
    }
    setIsProbing(true);
    setStatusMsg(null);
    try {
      const res = await autoDetectRaidGeometry(valid, dataOffsetSectors * 512);
      setGuesses(res);
      if (res.length === 0) {
        setStatusMsg({
          type: 'err',
          text: en ? 'No MBR/GPT/VBR header matched across tested stripe permutations.' : '후보 스트라이프·순서 조합에서 MBR/GPT/파일시스템 부트 헤더를 찾지 못했습니다.'
        });
      } else {
        const usedRust = res.some(g => g.detectedHint.includes('[Rust v5.1]'));
        const engineTag = usedRust
          ? en ? 'Rust Native v5.1' : 'Rust 네이티브 v5.1'
          : en ? 'TS Parity v5.1' : 'TS 패리티 v5.1';
        setStatusMsg({
          type: 'ok',
          text: en
            ? `Found ${res.length} RAID geometry candidate(s) via ${engineTag}. Click a candidate below to apply.`
            : `${engineTag} 엔진으로 RAID 구조 후보 ${res.length}건을 찾았습니다. 아래 후보를 클릭해 적용하세요.`
        });
      }
    } catch (err: unknown) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error
          ? err.message
          : en
          ? 'Failed to probe member disks for RAID geometry.'
          : 'RAID 구조 추정 중 멤버 디스크 판독에 실패했습니다.'
      });
    } finally {
      setIsProbing(false);
    }
  };

  const handleApplyGuess = (g: RaidGeometryGuess) => {
    setLevel(g.level);
    setStripeSizeBytes(g.stripeSizeBytes);
    setSlots(g.memberOrderIds.map((id, i) => ({ slotId: `slot-guess-${i}-${id}`, driveId: id })));
    setStatusMsg({
      type: 'ok',
      text: en
        ? `Applied ${g.level.toUpperCase()} (${Math.round(g.stripeSizeBytes / 1024)}KB stripe · ${g.detectedHint})`
        : `${g.level.toUpperCase()} (${Math.round(g.stripeSizeBytes / 1024)}KB 스트라이프 · ${g.detectedHint}) 구성이 적용되었습니다.`
    });
  };

  const handleMountVirtualRaid = async () => {
    if (!canAssemble) return;
    setIsMounting(true);
    setStatusMsg(null);
    try {
      const container = createRaidVirtualContainer({
        level,
        stripeSizeBytes,
        dataOffsetBytes: dataOffsetSectors * 512,
        members: memberSources
      });
      const customId = `drive-browser-image-vraid-${level}-${Date.now()}`;
      const raidDrive = await mountVirtualContainerDrive(container, {
        customId,
        displayName: `[RAID] ${container.formatLabel} (${formatByteSize(container.virtualSizeBytes)})`,
        displayModel: container.formatLabel,
        mountPrefix: 'RAID://'
      });
      await onRescanDrives();
      onSelectDrive(raidDrive.id);
      setStatusMsg({
        type: 'ok',
        text: en
          ? `Mounted virtual RAID drive "${raidDrive.name}". You can now run Surface Scan, Partition Recovery, or File Recovery on it.`
          : `가상 RAID 드라이브("${raidDrive.name}")가 마운트되었습니다. 이제 표면 검사, 파티션 복구, 삭제 파일 복구를 바로 실행할 수 있습니다.`
      });
    } catch (err: unknown) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setIsMounting(false);
    }
  };

  return (
    <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md p-4 sm:p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-md bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
              {en ? 'Virtual Software RAID Array Reconstructor' : '소프트웨어 RAID 가상 재구성 (RAID 0/1/5 · JBOD)'}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {en
                ? 'Assemble physical drives or mounted disk images (.img/.vhd/.vmdk/.e01) into a read-only virtual RAID volume, including degraded RAID 5 XOR parity recovery.'
                : '물리 디스크 또는 마운트된 이미지(.img/.vhd/.vmdk/.e01)를 결합해 읽기 전용 가상 RAID 드라이브로 마운트합니다. RAID 5는 1개 디스크 누락 시 XOR 패리티로 실시간 복원합니다.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {onMountLocalImage && (
            <button
              type="button"
              onClick={onMountLocalImage}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{en ? 'Mount Member Image' : '멤버 이미지 불러오기'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={isProbing || memberSources.filter(m => !m.isMissing).length < 2}
            onClick={() => void handleAutoDetect()}
            className="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold cursor-pointer inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{isProbing ? (en ? 'Probing...' : '구조 탐색 중...') : en ? 'Auto-Detect Geometry' : '스트라이프·순서 자동 추정'}</span>
          </button>
        </div>
      </div>

      {/* RAID Parameters Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <label className="space-y-1">
          <span className="font-semibold text-slate-700 dark:text-slate-300 block">
            {en ? 'RAID Level & Parity Rotation' : 'RAID 레벨 및 패리티 배치'}
          </span>
          <select
            value={level}
            onChange={e => setLevel(e.target.value as RaidLevelId)}
            className="w-full h-9 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-medium"
          >
            {RAID_LEVEL_OPTIONS.map(opt => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
            {en ? levelInfo.descEn : levelInfo.descKo}
          </span>
        </label>

        <label className="space-y-1">
          <span className="font-semibold text-slate-700 dark:text-slate-300 block">
            {en ? 'Stripe / Chunk Size' : '스트라이프(청크) 크기'}
          </span>
          <select
            value={stripeSizeBytes}
            disabled={level === 'raid1' || level === 'jbod'}
            onChange={e => setStripeSizeBytes(Number(e.target.value))}
            className="w-full h-9 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-mono disabled:opacity-50"
          >
            {STRIPE_OPTIONS.map(sz => (
              <option key={sz} value={sz}>
                {sz >= 1024 ? `${sz / 1024} KB` : `${sz} B`}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="font-semibold text-slate-700 dark:text-slate-300 block">
            {en ? 'Member Start Offset (512B Sectors)' : '멤버 시작 오프셋 (512B 섹터)'}
          </span>
          <input
            type="number"
            min={0}
            value={dataOffsetSectors}
            onChange={e => setDataOffsetSectors(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
            className="w-full h-9 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-mono tabular-nums"
          />
          <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
            {en ? 'Use 0 for raw images or mdadm data-offset sectors' : '일반 이미지는 0, mdadm 슈퍼블록이 있으면 데이터 시작 섹터 입력'}
          </span>
        </label>
      </div>

      {/* Member Slots & Available Drives */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-800 dark:text-slate-200">
              {en ? `Ordered Array Slots (${slots.length})` : `어레이 멤버 순서 (${slots.length}개 슬롯)`}
            </span>
            {(level.startsWith('raid5') || level === 'raid1') && missingCount === 0 && (
              <button
                type="button"
                onClick={() => handleAddMember('MISSING')}
                className="px-2 py-1 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-semibold cursor-pointer"
              >
                + {level === 'raid1' ? (en ? 'Add Missing Mirror Slot' : '누락 미러 슬롯 추가') : (en ? 'Add Missing Disk Slot (XOR)' : '누락 디스크 슬롯 추가 (XOR)')}
              </button>
            )}
          </div>

          {slots.length === 0 ? (
            <p className="text-[11px] text-slate-500 py-4 text-center">
              {en ? 'Select drives/images from the right panel to add them in order.' : '오른쪽 목록에서 드라이브나 이미지를 선택해 순서대로 추가하세요.'}
            </p>
          ) : (
            <div className="space-y-1.5">
              {slots.map((slot, idx) => {
                const d = slot.driveId === 'MISSING' ? null : drives.find(item => item.id === slot.driveId);
                return (
                  <div
                    key={slot.slotId}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-bold text-blue-600 dark:text-blue-400 shrink-0">
                        #{idx}
                      </span>
                      <HardDrive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                        {slot.driveId === 'MISSING'
                          ? en ? 'Missing Disk (XOR Parity Reconstruction)' : '누락된 디스크 (패리티 XOR 복원)'
                          : d
                          ? `${d.model} · ${formatByteSize(d.hardwareSpecs?.totalCapacityBytes || (d.totalSectors * 512))}`
                          : slot.driveId}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveSlot(idx, -1)}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                        title={en ? 'Move Up' : '위로'}
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === slots.length - 1}
                        onClick={() => handleMoveSlot(idx, 1)}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                        title={en ? 'Move Down' : '아래로'}
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSlots(prev => prev.filter((_, i) => i !== idx))}
                        className="p-1 rounded text-red-500 hover:bg-red-500/10 cursor-pointer"
                        title={en ? 'Remove Slot' : '제거'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2">
          <span className="font-bold text-slate-800 dark:text-slate-200 block">
            {en ? `Available Drives & Images (${drives.length})` : `추가 가능한 디스크·이미지 (${drives.length})`}
          </span>
          <div className="space-y-1.5 max-h-56 overflow-y-auto">
            {drives.map(d => (
              <button
                key={d.id}
                type="button"
                onClick={() => handleAddMember(d.id)}
                className="w-full text-left flex items-center justify-between gap-2 px-2.5 py-2 rounded border border-slate-200 dark:border-slate-800 hover:border-blue-500/50 hover:bg-blue-500/5 cursor-pointer"
              >
                <span className="truncate font-medium text-slate-800 dark:text-slate-200">{d.name}</span>
                <span className="text-[11px] font-mono text-blue-600 dark:text-blue-400 shrink-0">+ 추가</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {guesses.length > 0 && (
        <div className="border border-indigo-500/30 bg-indigo-500/5 rounded-md p-3 space-y-2">
          <div className="font-bold text-indigo-700 dark:text-indigo-300">
            {en ? 'Auto-Detected RAID Geometry Candidates' : '자동 탐색된 RAID 구조 후보'}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {guesses.map((g, i) => (
              <button
                key={i}
                type="button"
                onClick={() => handleApplyGuess(g)}
                className="text-left p-2.5 rounded border border-indigo-500/30 bg-white dark:bg-slate-900 hover:border-indigo-500 cursor-pointer flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {g.level.toUpperCase()} · {Math.round(g.stripeSizeBytes / 1024)}KB Stripe
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono">{g.detectedHint}</div>
                </div>
                <span className="text-[11px] font-mono font-bold text-indigo-600 dark:text-indigo-400">
                  Score {g.score}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {statusMsg && (
        <div
          className={`p-3 rounded border text-xs flex items-center gap-2 ${
            statusMsg.type === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
        <div className="font-mono text-slate-600 dark:text-slate-400 tabular-nums">
          {en ? 'Virtual Volume Capacity:' : '재구성 가상 볼륨 용량:'}{' '}
          <strong className="text-slate-900 dark:text-white">{formatByteSize(virtualCapacity)}</strong>
          {missingCount > maxMissingAllowed && (
            <span className="ml-2 text-red-500">
              {level.startsWith('raid5')
                ? en ? '(RAID 5 allows at most 1 missing member)' : '(RAID 5는 최대 1개 누락까지만 XOR 복구 가능)'
                : level === 'raid1'
                ? en ? '(RAID 1 requires at least 1 healthy mirror disk)' : '(RAID 1은 최소 1개의 정상 미러 디스크가 필요합니다)'
                : en ? '(Missing members are not supported for this RAID level)' : '(선택한 RAID 레벨에서는 누락 디스크를 지원하지 않습니다)'}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={!canAssemble || isMounting}
          onClick={() => void handleMountVirtualRaid()}
          className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold cursor-pointer inline-flex items-center gap-1.5"
        >
          <Cpu className="w-4 h-4" />
          <span>
            {isMounting
              ? en ? 'Mounting Array...' : '가상 어레이 마운트 중...'
              : en ? 'Mount Virtual RAID Drive' : '가상 RAID 드라이브 마운트'}
          </span>
        </button>
      </div>
    </div>
  );
};
