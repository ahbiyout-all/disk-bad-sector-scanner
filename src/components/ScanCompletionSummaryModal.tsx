import React, { useMemo } from 'react';
import { AppLocale, DiskDrive, SavedScanRecord } from '../types';
import { getDemoFaultSummary } from '../utils/demoScanScenario';
import { buildPostScanNextSteps, PostScanActionId } from '../utils/postScanGuidance';
import {
  ShieldCheck,
  ShieldAlert,
  X,
  Clock,
  Activity,
  Copy,
  FileSearch,
  FileText,
  Wrench,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';

interface ScanCompletionSummaryModalProps {
  isOpen: boolean;
  record: SavedScanRecord | null;
  drive?: DiskDrive | null;
  locale?: AppLocale;
  onClose: () => void;
  onOpenFullReport: (record: SavedScanRecord) => void;
  onOpenCloner?: () => void;
  onOpenRepair?: () => void;
  onTraceBadLba?: (lba: number) => void;
}

export const ScanCompletionSummaryModal: React.FC<ScanCompletionSummaryModalProps> = ({
  isOpen,
  record,
  drive,
  locale = 'ko',
  onClose,
  onOpenFullReport,
  onOpenCloner,
  onOpenRepair,
  onTraceBadLba
}) => {
  const en = locale === 'en';
  const demoSummary = useMemo(
    () => (record ? getDemoFaultSummary(record.driveId) : null),
    [record]
  );

  const guidance = useMemo(() => {
    if (!record) return null;
    const hasTraceableLba = Boolean((demoSummary && onTraceBadLba) || (record.badLbaList?.length && onTraceBadLba));
    return buildPostScanNextSteps({
      record,
      drive,
      locale,
      hasTraceableLba
    });
  }, [record, drive, locale, demoSummary, onTraceBadLba]);

  if (!isOpen || !record || !guidance) return null;

  const hasBadSectors = record.badCount > 0;
  const primaryBadLba = demoSummary?.primaryBadLba ?? record.badLbaList?.[0] ?? null;

  const handleActionClick = (id: PostScanActionId) => {
    onClose();
    if (id === 'clone') {
      if (onOpenCloner) onOpenCloner();
      else onOpenFullReport(record);
    } else if (id === 'trace' && primaryBadLba !== null && onTraceBadLba) {
      onTraceBadLba(primaryBadLba);
    } else if (id === 'report') {
      onOpenFullReport(record);
    } else if (id === 'repair' && onOpenRepair) {
      onOpenRepair();
    }
  };

  const renderActionIcon = (id: PostScanActionId) => {
    if (id === 'clone') return <Copy className="w-4 h-4 shrink-0" />;
    if (id === 'trace') return <FileSearch className="w-4 h-4 shrink-0" />;
    if (id === 'repair') return <Wrench className="w-4 h-4 shrink-0" />;
    if (id === 'report') return <FileText className="w-4 h-4 shrink-0" />;
    return <CheckCircle2 className="w-4 h-4 shrink-0" />;
  };

  const visibleActions = guidance.actions.filter(a => {
    if (a.id === 'clone' && !onOpenCloner) return false;
    if (a.id === 'repair' && !onOpenRepair) return false;
    if (a.id === 'trace' && (primaryBadLba === null || !onTraceBadLba)) return false;
    return true;
  });

  const displayDiskName = guidance.diskInfo?.displayName || record.driveModel;
  const displayDiskDetail = guidance.diskInfo?.detail || record.driveModel;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/80 backdrop-blur-xs overflow-y-auto animate-in fade-in zoom-in-95 duration-200">
      <div className="relative w-full max-w-lg bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md shadow-2xl overflow-hidden flex flex-col font-sans">

        {/* Header Banner */}
        <div className={`px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between ${
          hasBadSectors
            ? 'bg-red-600 text-white'
            : guidance.urgency === 'caution'
            ? 'bg-amber-600 text-white'
            : 'bg-blue-600 text-white'
        }`}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-md bg-white/15 border border-white/20 flex items-center justify-center shrink-0">
              {hasBadSectors ? (
                <ShieldAlert className="w-5 h-5 text-white" />
              ) : (
                <ShieldCheck className="w-5 h-5 text-white" />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-mono uppercase tracking-wider text-white/80">
                {en ? 'Scan Summary' : '검사 완료 요약'} · {guidance.badgeLabel}
              </div>
              <h2 className="text-base font-bold tracking-tight truncate">
                {hasBadSectors
                  ? en ? 'Bad Sectors Detected' : '불량 구역(배드섹터) 발견 경고'
                  : guidance.urgency === 'caution'
                  ? en ? 'Scan Complete · Slow Areas Found' : '검사 완료 · 지연 구간 주의'
                  : en ? 'Surface Scan Completed' : '디스크 표면 검사 정상 완료'}
              </h2>
            </div>
          </div>

          <button
            onClick={onClose}
            aria-label={en ? 'Close' : '닫기'}
            className="p-1.5 text-white/80 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body Content */}
        <div className="p-5 space-y-4 text-xs">

          {/* One-Click Next-Step Guidance Card */}
          <div className={`p-3.5 rounded-lg border flex items-start gap-3 ${
            hasBadSectors
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/50 text-red-900 dark:text-red-100'
              : guidance.urgency === 'caution'
              ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/50 text-amber-900 dark:text-amber-100'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/50 text-emerald-900 dark:text-emerald-100'
          }`}>
            {hasBadSectors || guidance.urgency === 'caution' ? (
              <AlertTriangle className={`w-5 h-5 shrink-0 mt-0.5 ${hasBadSectors ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`} />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1 min-w-0">
              <div className="font-bold text-sm leading-snug">
                {guidance.headline}
              </div>
              <p className="text-[11px] opacity-90 leading-relaxed">
                {guidance.summary}
              </p>
            </div>
          </div>

          {/* Quick Metrics Grid */}
          <div className="grid grid-cols-2 gap-2.5 font-mono text-[11px] tabular-nums">
            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px] font-sans">{en ? 'Scanned Disk' : '검사한 디스크'}</div>
              <div className="font-bold font-sans text-slate-800 dark:text-slate-200 truncate" title={displayDiskDetail}>
                {displayDiskName}
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px] font-sans">{en ? 'Scan Depth · Coverage' : '검사 방식 · 실제 검사 비율'}</div>
              <div className="font-bold text-slate-800 dark:text-slate-200">
                {record.precisionLevel === 'full_surface'
                  ? en ? 'Full 100%' : '전체 100% 빠짐없이'
                  : record.precisionLevel === 'exhaustive_drill'
                  ? en ? 'Deep 5-Pt + CRC' : '초정밀 5점+변조확인'
                  : record.precisionLevel === 'multi_point'
                  ? en ? 'Balanced 3-Pt' : '꼼꼼 3점 표본 검사'
                  : record.scanMode === 'full'
                  ? en ? 'Fast 1-Pt' : '빠른 1점 표본 검사'
                  : en ? 'Quick Check' : '초고속 간이 검사'}
                {typeof record.coveragePercent === 'number' && (
                  <span className="ml-1.5 text-[10px] text-cyan-600 dark:text-cyan-400">
                    ({record.coveragePercent >= 99.9 ? '100%' : `${record.coveragePercent}%`})
                  </span>
                )}
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px] font-sans">{en ? 'Duration' : '총 소요 시간'}</div>
              <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-blue-500" />
                <span>
                  {en
                    ? `${Math.floor(record.durationSeconds / 60)}m ${Math.floor(record.durationSeconds % 60)}s`
                    : `${Math.floor(record.durationSeconds / 60)}분 ${Math.floor(record.durationSeconds % 60)}초`}
                </span>
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px] font-sans">
                {typeof record.avgSpeedMbSec === 'number' && record.avgSpeedMbSec > 0
                  ? en ? 'Avg Speed' : '평균 전송 속도'
                  : en ? 'Avg Latency' : '평균 응답 지연'}
              </div>
              <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1">
                <Activity className="w-3.5 h-3.5 text-emerald-500" />
                <span>
                  {typeof record.avgSpeedMbSec === 'number' && record.avgSpeedMbSec > 0
                    ? `${record.avgSpeedMbSec.toFixed(1)} MB/s`
                    : `${record.avgLatencyMs} ms`}
                </span>
              </div>
            </div>
          </div>

          {demoSummary && (
            <div className="p-3 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 space-y-1.5 text-[11px]">
              <div className="font-bold text-amber-800 dark:text-amber-300">
                {en ? 'Simulated Demo Volume Notice' : '시뮬레이션 데모 볼륨 결과 안내'}
              </div>
              <p className="leading-relaxed opacity-90">{en ? demoSummary.disclaimerEn : demoSummary.disclaimerKo}</p>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono tabular-nums text-[10px]">
                {demoSummary.zones.map(zone => (
                  <span key={zone.id}>
                    {zone.status.toUpperCase()} #{zone.startLba.toLocaleString()}~#{zone.endLba.toLocaleString()}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Guided Next-Step Action Buttons */}
          <div className="pt-2 space-y-2">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {en ? 'Recommended Next Steps' : '권장 다음 단계'}
            </div>
            <div className="flex flex-col sm:flex-row flex-wrap items-stretch gap-2">
              {visibleActions.map(action => {
                const isPrimary = action.primary;
                const cls = isPrimary
                  ? hasBadSectors
                    ? 'bg-red-600 hover:bg-red-500 text-white font-bold'
                    : 'bg-blue-600 hover:bg-blue-500 text-white font-bold'
                  : action.id === 'repair'
                  ? 'border border-amber-400/70 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-semibold'
                  : action.id === 'trace'
                  ? 'border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-700 dark:text-rose-200 font-semibold'
                  : 'border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold';
                return (
                  <button
                    key={action.id}
                    type="button"
                    title={action.hint}
                    onClick={() => handleActionClick(action.id)}
                    className={`w-full sm:flex-1 py-2 px-3 rounded-md text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${cls}`}
                  >
                    {renderActionIcon(action.id)}
                    <span>{action.label}</span>
                  </button>
                );
              })}

              {!visibleActions.some(a => a.id === 'done') && (
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto py-2 px-4 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold text-xs transition-colors cursor-pointer whitespace-nowrap"
                >
                  {en ? 'Close' : '닫기'}
                </button>
              )}
            </div>
          </div>

        </div>

      </div>
    </div>
  );
};
