import React from 'react';
import { SavedScanRecord } from '../types';
import { getDemoFaultSummary } from '../utils/demoScanScenario';
import { 
  ShieldCheck, 
  ShieldAlert, 
  X, 
  Clock, 
  Activity, 
  FileSearch,
  FileText, 
  Wrench, 
  CheckCircle2, 
  AlertTriangle 
} from 'lucide-react';

interface ScanCompletionSummaryModalProps {
  isOpen: boolean;
  record: SavedScanRecord | null;
  onClose: () => void;
  onOpenFullReport: (record: SavedScanRecord) => void;
  onOpenRepair?: () => void;
  onTraceBadLba?: (lba: number) => void;
}

export const ScanCompletionSummaryModal: React.FC<ScanCompletionSummaryModalProps> = ({
  isOpen,
  record,
  onClose,
  onOpenFullReport,
  onOpenRepair,
  onTraceBadLba
}) => {
  if (!isOpen || !record) return null;

  const hasBadSectors = record.badCount > 0;
  const demoSummary = getDemoFaultSummary(record.driveId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/80 backdrop-blur-xs overflow-y-auto animate-in fade-in zoom-in-95 duration-200">
      <div className="relative w-full max-w-lg bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-md shadow-2xl overflow-hidden flex flex-col font-sans">
        
        {/* Header Banner */}
        <div className={`px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between ${
          hasBadSectors
            ? 'bg-red-600 text-white'
            : 'bg-blue-600 text-white'
        }`}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-md bg-white/15 border border-white/20 flex items-center justify-center shrink-0">
              {hasBadSectors ? (
                <ShieldAlert className="w-5 h-5 text-white" />
              ) : (
                <ShieldCheck className="w-5 h-5 text-white" />
              )}
            </div>
            <div>
              <div className="text-[10px] font-mono uppercase tracking-wider text-white/80">
                검사 완료 요약
              </div>
              <h2 className="text-base font-bold tracking-tight">
                {hasBadSectors ? '불량 구역(배드섹터) 발견 경고' : '디스크 표면 검사 정상 완료'}
              </h2>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-white/80 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body Content */}
        <div className="p-5 space-y-4 text-xs">
          
          {/* Status Message Card */}
          <div className={`p-3.5 rounded-xl border flex items-start gap-3 ${
            hasBadSectors
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/50 text-red-800 dark:text-red-200'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/50 text-emerald-800 dark:text-emerald-200'
          }`}>
            {hasBadSectors ? (
              <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <div className="font-bold text-sm">
                {hasBadSectors 
                  ? `총 ${record.badCount}개의 읽지 못하는 불량 구역(배드섹터)이 발견되었습니다.` 
                  : '검사한 모든 디스크 구역이 정상 상태입니다.'}
              </div>
              <p className="text-[11px] opacity-90 leading-relaxed">
                {hasBadSectors 
                  ? '데이터를 잃지 않도록 즉시 중요한 파일부터 다른 드라이브에 백업하신 뒤 복구 도구를 이용해 보세요.' 
                  : '현재 디스크의 저장 상태와 읽기 응답 속도에 특별한 이상이 없습니다.'}
              </p>
            </div>
          </div>

          {/* Quick Metrics Grid */}
          <div className="grid grid-cols-2 gap-2.5 font-mono text-[11px] tabular-nums">
            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px]">검사한 디스크</div>
              <div className="font-bold text-slate-800 dark:text-slate-200 truncate" title={record.driveModel}>
                {record.driveModel}
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px]">검사 방식 · 실제 검사 비율</div>
              <div className="font-bold text-slate-800 dark:text-slate-200">
                {record.precisionLevel === 'full_surface'
                  ? '전체 100% 빠짐없이'
                  : record.precisionLevel === 'exhaustive_drill'
                  ? '초정밀 5점+변조확인'
                  : record.precisionLevel === 'multi_point'
                  ? '꼼꼼 3점 표본 검사'
                  : record.scanMode === 'full'
                  ? '빠른 1점 표본 검사'
                  : '초고속 간이 검사'}
                {typeof record.coveragePercent === 'number' && (
                  <span className="ml-1.5 text-[10px] text-cyan-600 dark:text-cyan-400">
                    ({record.coveragePercent >= 99.9 ? '100%' : `${record.coveragePercent}%`} 확인)
                  </span>
                )}
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px]">총 소요 시간</div>
              <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-blue-500" />
                <span>{Math.floor(record.durationSeconds / 60)}분 {Math.floor(record.durationSeconds % 60)}초</span>
              </div>
            </div>

            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-0.5">
              <div className="text-slate-400 text-[10px]">
                {typeof record.avgSpeedMbSec === 'number' && record.avgSpeedMbSec > 0 ? '평균 전송 속도' : '평균 응답 지연'}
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
                시뮬레이션 데모 볼륨 결과 안내
              </div>
              <p className="leading-relaxed opacity-90">{demoSummary.disclaimerKo}</p>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono tabular-nums text-[10px]">
                {demoSummary.zones.map(zone => (
                  <span key={zone.id}>
                    {zone.status.toUpperCase()} #{zone.startLba.toLocaleString()}~#{zone.endLba.toLocaleString()}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Action Footer Buttons */}
          <div className="pt-2 flex flex-col sm:flex-row flex-wrap items-center gap-2">
            <button
              onClick={() => {
                onClose();
                onOpenFullReport(record);
              }}
              className="w-full sm:flex-1 py-2 px-4 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span>상세 진단서 보기</span>
            </button>

            {demoSummary && onTraceBadLba && (
              <button
                onClick={() => {
                  onClose();
                  onTraceBadLba(demoSummary.primaryBadLba);
                }}
                className="w-full sm:flex-1 py-2 px-4 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FileSearch className="w-4 h-4 shrink-0" />
                <span>불량 LBA 역추적</span>
              </button>
            )}

            {hasBadSectors && onOpenRepair && (
              <button
                onClick={() => {
                  onClose();
                  onOpenRepair();
                }}
                className="w-full sm:flex-1 py-2 px-4 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Wrench className="w-4 h-4 shrink-0" />
                <span>불량 구역 복구 열기</span>
              </button>
            )}

            <button
              onClick={onClose}
              className="w-full sm:w-auto py-2 px-4 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold text-xs transition-colors cursor-pointer whitespace-nowrap"
            >
              확인
            </button>
          </div>

        </div>

      </div>
    </div>
  );
};
