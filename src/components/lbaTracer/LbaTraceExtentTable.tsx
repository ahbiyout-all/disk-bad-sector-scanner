import React from 'react';
import { Binary, FolderTree, Layers } from 'lucide-react';
import { LbaFileTraceResult } from '../../types';
import { ModalEmptyState } from '../shared/ModalEmptyState';

export interface LbaTraceExtentTableProps {
  traceResult: LbaFileTraceResult;
  formatBytes: (bytes: number) => string;
  onOpenHexInspector?: (lba: number) => void;
  onOpenLbaCloner?: (range: { startLba: number; endLba: number }) => void;
}

export const LbaTraceExtentTable: React.FC<LbaTraceExtentTableProps> = ({
  traceResult,
  formatBytes,
  onOpenHexInspector,
  onOpenLbaCloner,
}) => {
  if (traceResult.affectedFiles.length === 0) {
    return (
      <ModalEmptyState
        title="매핑된 영향 파일이 없습니다"
        description={
          <>
            스캔된 범위에서 매핑된 파일이 없습니다. 상단의 <span className="font-semibold">관계 트리</span> 탭에서 파티션 및 클러스터(LCN) 위치와 주변 섹터 복제 옵션을 확인하세요.
          </>
        }
      />
    );
  }

  return (
    <div className="space-y-2.5">
      {traceResult.affectedFiles.map((file, idx) => (
        <div
          key={`${file.mftRecordNumber ?? idx}-${file.fileName}`}
          className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 space-y-2"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FolderTree className="w-4 h-4 text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="font-bold text-slate-900 dark:text-white truncate">
                  {file.fullPath}
                </div>
                <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  {file.filesystem} · 크기 {formatBytes(file.fileSizeBytes)}
                  {file.mftRecordNumber !== undefined && ` · MFT #${file.mftRecordNumber}`}
                  {file.isSystemMetafile && ' · NTFS 메타파일'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onOpenHexInspector && (
                <button
                  type="button"
                  onClick={() => onOpenHexInspector(traceResult.targetLba)}
                  className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <Binary className="w-3 h-3" />
                  LBA 헥스 확인
                </button>
              )}
              {onOpenLbaCloner && file.extents.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const first = file.extents[0];
                    const last = file.extents[file.extents.length - 1];
                    onOpenLbaCloner({
                      startLba: first.startLba,
                      endLba: last.endLba,
                    });
                  }}
                  className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Layers className="w-3 h-3" />
                  이 LBA 범위 이미지 백업
                </button>
              )}
            </div>
          </div>

          {file.note && (
            <div className="text-[11px] text-slate-600 dark:text-slate-400">{file.note}</div>
          )}

          {file.extents.length > 0 && (
            <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-800 pt-2">
              <table className="w-full text-left text-[11px] font-mono tabular-nums">
                <thead>
                  <tr className="text-slate-500 dark:text-slate-400 border-b border-slate-200/70 dark:border-slate-800">
                    <th className="py-1 px-2">VCN Offset</th>
                    <th className="py-1 px-2">LCN Cluster</th>
                    <th className="py-1 px-2">Clusters</th>
                    <th className="py-1 px-2">Start LBA</th>
                    <th className="py-1 px-2">End LBA</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/60">
                  {file.extents.slice(0, 16).map((ext, eIdx) => {
                    const containsTarget =
                      traceResult.targetLba >= ext.startLba &&
                      traceResult.targetLba <= ext.endLba;
                    return (
                      <tr
                        key={eIdx}
                        className={
                          containsTarget
                            ? 'bg-red-500/10 text-red-700 dark:text-red-300 font-bold'
                            : 'text-slate-700 dark:text-slate-300'
                        }
                      >
                        <td className="py-1 px-2">{ext.vcnStart.toLocaleString()}</td>
                        <td className="py-1 px-2">{ext.lcnStart.toLocaleString()}</td>
                        <td className="py-1 px-2">{ext.clusterCount.toLocaleString()}</td>
                        <td className="py-1 px-2">#{ext.startLba.toLocaleString()}</td>
                        <td className="py-1 px-2">#{ext.endLba.toLocaleString()}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </div>
  );
};
