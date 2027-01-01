import { ShieldAlert } from 'lucide-react';
import { ErrorLogItem, RecoveryToolTab, SectorBlock } from '../types';
import { HighRiskSectorClusterWidget } from './HighRiskSectorClusterWidget';
import { ErrorLogStream } from './ErrorLogStream';

export interface ErrorLogsViewProps {
  logs: ErrorLogItem[];
  blocks: SectorBlock[];
  badCount: number;
  latestBadLba: number | null;
  onClearLogs: () => void;
  onSelectLbaOnMap: (lba: number) => void;
  onOpenRecoveryTool: (
    tool: RecoveryToolTab,
    opts?: { targetLba?: number; range?: { startLba: number; endLba: number } | null }
  ) => void;
}

export function ErrorLogsView({
  logs,
  blocks,
  badCount,
  latestBadLba,
  onClearLogs,
  onSelectLbaOnMap,
  onOpenRecoveryTool
}: ErrorLogsViewProps) {
  return (
    <div className="space-y-3">
      <HighRiskSectorClusterWidget
        logs={logs}
        onSelectLba={onSelectLbaOnMap}
        onTraceRange={startLba => onOpenRecoveryTool('tracer', { targetLba: startLba })}
        onCloneRange={(startLba, endLba) =>
          onOpenRecoveryTool('cloner', { range: { startLba, endLba } })
        }
        onOpenHex={lba => onOpenRecoveryTool('hex', { targetLba: lba })}
      />

      <ErrorLogStream
        logs={logs}
        onClearLogs={onClearLogs}
        onSelectLogLba={onSelectLbaOnMap}
        onTraceLogLba={lba => onOpenRecoveryTool('tracer', { targetLba: lba })}
        onOpenHexLogLba={lba => onOpenRecoveryTool('hex', { targetLba: lba })}
        onCloneLogLba={lba =>
          onOpenRecoveryTool('cloner', { range: { startLba: lba, endLba: lba + 2048 } })
        }
      />

      {badCount > 0 && (
        <div className="p-4 rounded-md bg-white dark:bg-[#0F172A] border border-red-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="space-y-1">
            <div className="font-bold text-red-600 dark:text-red-400 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-red-500" />
              <span>배드섹터 {badCount}개 검출</span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              원본 손상을 막기 위해 쓰기/초기화 작업 전 먼저 LBA 구간을 이미지로 복제하거나 영향받는 파일을 추적하세요.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={() => {
                const badLba =
                  latestBadLba ??
                  blocks.find(b => b.status === 'bad')?.lba ??
                  blocks[0]?.lba ??
                  0;
                onOpenRecoveryTool('cloner', { range: { startLba: badLba, endLba: badLba + 2048 } });
              }}
              className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-colors cursor-pointer"
            >
              LBA 구간 이미지 복제 (Clone First)
            </button>
            <button
              onClick={() => {
                const badLba =
                  latestBadLba ??
                  blocks.find(b => b.status === 'bad')?.lba ??
                  blocks[0]?.lba ??
                  0;
                onOpenRecoveryTool('tracer', { targetLba: badLba });
              }}
              className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold transition-colors cursor-pointer"
            >
              영향 파일 추적
            </button>
            <button
              onClick={() => {
                const badLba =
                  latestBadLba ??
                  blocks.find(b => b.status === 'bad')?.lba ??
                  blocks[0]?.lba ??
                  0;
                onOpenRecoveryTool('carving', { targetLba: badLba });
              }}
              className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold transition-colors cursor-pointer"
            >
              시그니처 카빙 복구
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
