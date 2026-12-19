import React from 'react';
import { ShieldAlert } from 'lucide-react';
import { ErrorLogItem, HardwareToolTab, RecoveryToolTab, SectorBlock } from '../types';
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
  onOpenHardwareTool: (tool: HardwareToolTab) => void;
}

export function ErrorLogsView({
  logs,
  blocks,
  badCount,
  latestBadLba,
  onClearLogs,
  onSelectLbaOnMap,
  onOpenRecoveryTool,
  onOpenHardwareTool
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
              제로필 수복 또는 비트 카빙 복구를 실행할 수 있습니다.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => {
                const badLba =
                  latestBadLba ??
                  blocks.find(b => b.status === 'bad')?.lba ??
                  blocks[0]?.lba ??
                  0;
                onOpenRecoveryTool('carving', { targetLba: badLba });
              }}
              className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold transition-colors cursor-pointer"
            >
              비트 카빙 수복
            </button>
            <button
              onClick={() => onOpenHardwareTool('remap')}
              className="px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white font-bold transition-colors cursor-pointer"
            >
              S.M.A.R.T. 제로필 재할당
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
