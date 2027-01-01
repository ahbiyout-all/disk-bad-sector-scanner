/**
 * @file UsbWriteLockPanel.tsx
 * @brief Interactive sudden USB flash drive write-protection / read-only lock
 *        diagnostic, software remediation, and offline CLI recovery panel.
 * @license Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Unlock,
  Wrench
} from 'lucide-react';
import {
  DiskDrive,
  UsbWriteLockCause,
  UsbWriteLockDiagnosisReport,
  UsbWriteLockLayerStatus,
  UsbWriteLockRemediationAction
} from '../types';
import {
  buildUsbWriteLockRecoveryCommands,
  diagnoseUsbWriteLock,
  remediateUsbWriteLock
} from '../utils/usbWriteLockManager';
import {
  getDriveIndexFromId,
  isSystemOrBootDrive,
  isTauriDesktopRuntime
} from '../utils/nativeDriveEngine';

interface UsbWriteLockPanelProps {
  drives: DiskDrive[];
  selectedDrive: DiskDrive | undefined;
  onSelectDrive: (id: string) => void;
  onRescanDrives?: () => Promise<unknown> | void;
  onFeedback: (type: 'success' | 'error', message: string, durationMs?: number) => void;
}

const CAUSE_LABEL_MAP: Record<
  UsbWriteLockCause,
  { title: string; tone: 'emerald' | 'amber' | 'rose' | 'slate' }
> = {
  NORMAL_WRITABLE: { title: '정상 (쓰기 가능)', tone: 'emerald' },
  SOFTWARE_DISK_READONLY: { title: 'OS 읽기 전용 속성 잠금', tone: 'amber' },
  WINDOWS_REGISTRY_POLICY: { title: 'Windows 레지스트리 쓰기 금지', tone: 'amber' },
  MIXED_SOFTWARE_LOCKS: { title: '복합 소프트웨어 쓰기 잠금', tone: 'amber' },
  FILESYSTEM_DIRTY_OR_VOLUME_LOCK: { title: '파일시스템 Dirty Bit / 마운트 오류', tone: 'amber' },
  HARDWARE_CONTROLLER_EOL_LOCK: { title: '하드웨어/컨트롤러 보호 잠금 의심', tone: 'rose' },
  SIMULATION_UNAVAILABLE: { title: '웹 미리보기 (진단 대기 · 오프라인 가이드)', tone: 'slate' }
};

function layerStatusStyle(status: UsbWriteLockLayerStatus['status']): string {
  switch (status) {
    case 'OK':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'LOCKED':
      return 'text-rose-600 dark:text-rose-400';
    case 'WARN':
      return 'text-amber-600 dark:text-amber-400';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

export const UsbWriteLockPanel: React.FC<UsbWriteLockPanelProps> = ({
  drives,
  selectedDrive,
  onSelectDrive,
  onRescanDrives,
  onFeedback
}) => {
  const [report, setReport] = useState<UsbWriteLockDiagnosisReport | null>(null);
  const [isDiagnosing, setIsDiagnosing] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<UsbWriteLockRemediationAction | null>(null);
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const reqIdRef = useRef<number>(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nativeRuntime = isTauriDesktopRuntime();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      reqIdRef.current += 1;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    reqIdRef.current += 1;
    setReport(null);
    setIsDiagnosing(false);
    setBusyAction(null);
  }, [selectedDrive?.id]);

  const sortedDrives = useMemo(() => {
    return [...drives].sort((a, b) => Number(Boolean(b.isExternal)) - Number(Boolean(a.isExternal)));
  }, [drives]);

  const driveIndex = useMemo(
    () => (selectedDrive ? getDriveIndexFromId(selectedDrive) : null),
    [selectedDrive]
  );

  const isProtected = useMemo(
    () => (selectedDrive ? isSystemOrBootDrive(selectedDrive) : false),
    [selectedDrive]
  );

  const offlineCommands = useMemo(
    () => (selectedDrive ? buildUsbWriteLockRecoveryCommands(selectedDrive, driveIndex) : []),
    [selectedDrive, driveIndex]
  );

  const handleDiagnose = async () => {
    if (!selectedDrive || isDiagnosing || busyAction) return;
    const reqId = ++reqIdRef.current;
    setIsDiagnosing(true);
    try {
      const next = await diagnoseUsbWriteLock(selectedDrive);
      if (!isMountedRef.current || reqIdRef.current !== reqId) return;
      setReport(next);
      onFeedback(
        next.cause === 'HARDWARE_CONTROLLER_EOL_LOCK' ? 'error' : 'success',
        `[${selectedDrive.model}] 쓰기 잠금 진단 완료: ${CAUSE_LABEL_MAP[next.cause].title}`,
        4000
      );
    } catch (err) {
      if (!isMountedRef.current || reqIdRef.current !== reqId) return;
      const message = err instanceof Error ? err.message : String(err);
      onFeedback('error', `쓰기 잠금 진단 실패: ${message}`, 5000);
    } finally {
      if (isMountedRef.current && reqIdRef.current === reqId) {
        setIsDiagnosing(false);
      }
    }
  };

  const handleRemediate = async (action: UsbWriteLockRemediationAction) => {
    if (!selectedDrive || isDiagnosing || busyAction) return;
    const reqId = ++reqIdRef.current;
    setBusyAction(action);
    try {
      const res = await remediateUsbWriteLock(selectedDrive, action);
      if (!isMountedRef.current || reqIdRef.current !== reqId) return;
      if (res.updatedDiagnosis) {
        setReport(res.updatedDiagnosis);
      }
      onFeedback(res.success && !res.stillWriteProtected ? 'success' : 'error', res.message, 5500);
      if (res.success && onRescanDrives) {
        await Promise.resolve(onRescanDrives()).catch(() => undefined);
      }
    } catch (err) {
      if (!isMountedRef.current || reqIdRef.current !== reqId) return;
      const message = err instanceof Error ? err.message : String(err);
      onFeedback('error', `쓰기 잠금 해제 실패: ${message}`, 5000);
    } finally {
      if (isMountedRef.current && reqIdRef.current === reqId) {
        setBusyAction(null);
      }
    }
  };

  const handleCopyCommand = async (id: string, cmdText: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmdText);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      if (!isMountedRef.current) return;
      setCopiedCmdId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (isMountedRef.current) setCopiedCmdId(null);
      }, 2200);
      onFeedback('success', '복구 명령어를 클립보드에 복사했습니다.', 2500);
    } catch {
      onFeedback('error', '클립보드 복사에 실패했습니다. 명령어를 직접 선택해 복사해 주세요.', 4000);
    }
  };

  const canModifyDisk = Boolean(selectedDrive) && nativeRuntime && !isProtected;
  const canModifyRegistry = Boolean(selectedDrive) && nativeRuntime;
  const causeMeta = report ? CAUSE_LABEL_MAP[report.cause] : null;

  return (
    <div className="space-y-4">
      {/* Intro & Target Selector */}
      <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#090D16] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
          <div className="space-y-1">
            <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-amber-500" />
              갑작스러운 USB 쓰기 잠금(Read-Only) 원인 판별 및 해제
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              비정상 분리·보안 정책으로 생긴 <strong>소프트웨어 쓰기 잠금</strong>(OS 디스크 속성·레지스트리 WriteProtect·Dirty Bit)과
              <strong> USB 컨트롤러/NAND 수명 만료(EOL) 하드웨어 잠금</strong>(Win32 Error 19)을 구분합니다.
              {!nativeRuntime && (
                <span className="block mt-1 text-amber-700 dark:text-amber-300 font-medium">
                  웹 브라우저에서는 OS 디스크 속성·레지스트리를 변경할 수 없으며 오프라인 diskpart 명령어 안내로만 동작합니다.
                </span>
              )}
            </p>
          </div>
          <span className="font-mono text-[10px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
            {nativeRuntime ? 'NATIVE IOCTL READY' : 'OFFLINE CLI GUIDE'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-end">
          <label className="space-y-1 block">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              점검 대상 드라이브
            </span>
            <select
              value={selectedDrive?.id || ''}
              onChange={e => onSelectDrive(e.target.value)}
              disabled={isDiagnosing || Boolean(busyAction) || sortedDrives.length === 0}
              className="w-full px-2.5 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-slate-100"
            >
              {sortedDrives.length === 0 ? (
                <option value="">감지된 드라이브 없음</option>
              ) : (
                sortedDrives.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.isExternal ? '[외장/USB] ' : '[내장] '}
                    {d.model}
                    {d.mountPoint ? ` (${d.mountPoint})` : ''}
                    {d.capacityGb !== null ? ` · ${d.capacityGb}GB` : ''}
                  </option>
                ))
              )}
            </select>
          </label>

          <button
            type="button"
            onClick={() => void handleDiagnose()}
            disabled={!selectedDrive || isDiagnosing || Boolean(busyAction)}
            className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isDiagnosing ? 'animate-spin' : ''}`} />
            <span>{isDiagnosing ? '쓰기 잠금 계층 진단 중...' : '쓰기 잠금 정밀 진단'}</span>
          </button>
        </div>

        {selectedDrive && isProtected && (
          <div className="p-2.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>시스템/부트 드라이브 보호됨:</strong> OS가 설치된 드라이브는 디스크 읽기 전용 속성 직접 변경이 안전 차단됩니다. (전역 USB 레지스트리 정책 조회·해제는 가능)
            </span>
          </div>
        )}
      </div>

      {/* Diagnostic Verdict & 5-Layer Table */}
      {report && causeMeta && (
        <div className="rounded-md border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-[#0F172A]">
          <div
            className={`px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 ${
              causeMeta.tone === 'emerald'
                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                : causeMeta.tone === 'rose'
                ? 'bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'
                : causeMeta.tone === 'amber'
                ? 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-2 font-bold text-xs">
              {causeMeta.tone === 'emerald' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
              ) : causeMeta.tone === 'rose' ? (
                <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
              ) : causeMeta.tone === 'amber' ? (
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
              ) : (
                <HardDrive className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <span>판정: {causeMeta.title}</span>
              <span className="font-mono text-[10px] opacity-75">
                ({report.cause})
              </span>
            </div>
            <span className="font-mono text-[10px] opacity-75 tabular-nums">
              {new Date(report.executedAt).toLocaleTimeString('ko-KR')}
            </span>
          </div>

          <div className="p-3.5 space-y-2 border-b border-slate-200 dark:border-slate-800 text-[11px]">
            <p className="font-semibold text-slate-800 dark:text-slate-100">{report.summary}</p>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{report.recommendation}</p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[10px] text-slate-500 uppercase tracking-wider">
                  <th className="py-2 px-3">검사 계층</th>
                  <th className="py-2 px-3 whitespace-nowrap">상태</th>
                  <th className="py-2 px-3">상세 진단 내용</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {report.layers.map(layer => (
                  <tr key={layer.id}>
                    <td className="py-2 px-3 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {layer.label}
                    </td>
                    <td className={`py-2 px-3 font-mono font-bold whitespace-nowrap ${layerStatusStyle(layer.status)}`}>
                      {layer.status}
                    </td>
                    <td className="py-2 px-3 text-slate-600 dark:text-slate-400 leading-relaxed">
                      {layer.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Hardware Controller EOL Warning */}
      {report?.cause === 'HARDWARE_CONTROLLER_EOL_LOCK' && (
        <div className="p-3.5 rounded-md border border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-200 space-y-1.5 text-[11px]">
          <div className="font-bold flex items-center gap-1.5 text-xs">
            <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
            <span>하드웨어 보호 잠금 주의 — 반복 포맷·쓰기 시도 금지</span>
          </div>
          <p className="leading-relaxed">
            SD 어댑터/보안 USB의 물리적 쓰기 금지 스위치가 꺼져 있음에도 OS/레지스트리 해제 후 Error 19가 계속된다면,
            컨트롤러가 NAND 수명 만료 또는 FTL 손상으로부터 데이터를 보호하기 위해 스스로 영구 읽기 전용 모드로 잠근 상태입니다.
            즉시 읽기 전용 상태로 중요 파일 백업·이미지 복제를 진행하고 매체를 교체하세요.
          </p>
        </div>
      )}

      {/* One-Click Software Remediation Controls */}
      <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2">
          <span className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
            <Wrench className="w-3.5 h-3.5 text-cyan-500" />
            원클릭 소프트웨어 쓰기 잠금 해제 (비파괴)
          </span>
          <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
            {nativeRuntime ? '관리자 권한 필요' : 'Tauri 데스크톱 전용'}
          </span>
        </div>

        <div className="p-3.5 space-y-2.5">
          {!nativeRuntime && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-2.5 py-2">
              현재 웹 미리보기 환경에서는 OS 커널·레지스트리를 직접 수정할 수 없어 자동 해제 버튼이 비활성화됩니다.
              Windows 데스크톱 앱(관리자 권한)으로 실행하거나 아래 오프라인 복구 명령어를 복사해 실행하세요.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!canModifyDisk || isDiagnosing || Boolean(busyAction)}
              onClick={() => void handleRemediate('clear_all_software_locks')}
              className="py-2 px-3 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Unlock className={`w-3.5 h-3.5 ${busyAction === 'clear_all_software_locks' ? 'animate-spin' : ''}`} />
              <span>
                {busyAction === 'clear_all_software_locks'
                  ? '일괄 해제 및 재검증 중...'
                  : '소프트웨어 잠금 일괄 해제 + 재검증'}
              </span>
            </button>

            <button
              type="button"
              disabled={!canModifyDisk || isDiagnosing || Boolean(busyAction)}
              onClick={() => void handleRemediate('clear_disk_readonly')}
              className="py-2 px-3 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-800 dark:text-slate-100 font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>OS 읽기 전용 속성 해제 (diskpart 동등)</span>
            </button>

            <button
              type="button"
              disabled={!canModifyRegistry || isDiagnosing || Boolean(busyAction)}
              onClick={() => void handleRemediate('clear_registry_policy')}
              className="py-2 px-3 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-800 dark:text-slate-100 font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5 text-blue-500" />
              <span>레지스트리 WriteProtect = 0 해제</span>
            </button>

            <button
              type="button"
              disabled={!canModifyDisk || isDiagnosing || Boolean(busyAction)}
              onClick={() => void handleRemediate('rescan_disk_properties')}
              className="py-2 px-3 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-800 dark:text-slate-100 font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-cyan-500 ${busyAction === 'rescan_disk_properties' ? 'animate-spin' : ''}`} />
              <span>디스크 속성 재동기화 (재인식)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Offline Copyable Recovery Commands */}
      {offlineCommands.length > 0 && (
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <span className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-slate-500" />
              오프라인 수동 복구 명령어 (관리자 CMD / PowerShell / Linux)
            </span>
            <span className="text-[10px] font-mono text-slate-400">원클릭 복사</span>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {offlineCommands.map(item => (
              <div key={item.id} className="p-3 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[11px] font-bold text-slate-800 dark:text-slate-100">
                      <span className="font-mono text-[10px] text-blue-600 dark:text-blue-400">
                        [{item.platform}]
                      </span>
                      <span>{item.title}</span>
                    </div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(item.blockedForSystemDrive)}
                    onClick={() => void handleCopyCommand(item.id, item.command)}
                    className="shrink-0 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCmdId === item.id ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-500" />
                        <span>복사됨</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>복사</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-2.5 rounded bg-slate-950 text-slate-100 font-mono text-[10px] leading-relaxed overflow-x-auto select-all">
                  {item.command}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
