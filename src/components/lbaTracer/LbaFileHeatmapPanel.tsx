import React from 'react';
import { Binary, Flame, Grid3x3, Layers } from 'lucide-react';
import { LbaAffectedFileRecord, LbaFileTraceResult } from '../../types';
import { FileLbaHeatmapSummary, LbaHeatmapCell } from '../../utils/fileLbaHeatmap';
import { ForensicsExtentHeatmapReport } from '../../utils/forensicsDllBridge';
import {
  getFileNodeKey,
  getSeverityCellClasses,
  getSeverityTextLabel,
  getSeverityTextTone,
} from './tracerTreeHelpers';

export interface LbaFileHeatmapPanelProps {
  traceResult: LbaFileTraceResult;
  selectedFileKey: string;
  file: LbaAffectedFileRecord;
  heatmap: FileLbaHeatmapSummary;
  nativeExtentHeatmap: ForensicsExtentHeatmapReport | null;
  inspectedHeatmapCell: LbaHeatmapCell | null;
  overwriteGuardBlocked: boolean;
  onSelectFileKey: (key: string) => void;
  onSelectHeatmapCellIdx: (idx: number | null) => void;
  onHoverHeatmapCellIdx: (idx: number | null) => void;
  onExpandGroup: (groupKey: string) => void;
  onBeforeRecoveryAction?: (label: string) => boolean;
  onOpenHexInspector?: (lba: number) => void;
  onOpenLbaCloner?: (range: { startLba: number; endLba: number }) => void;
}

export const LbaFileHeatmapPanel: React.FC<LbaFileHeatmapPanelProps> = ({
  traceResult,
  selectedFileKey,
  file,
  heatmap,
  nativeExtentHeatmap,
  inspectedHeatmapCell,
  overwriteGuardBlocked,
  onSelectFileKey,
  onSelectHeatmapCellIdx,
  onHoverHeatmapCellIdx,
  onExpandGroup,
  onBeforeRecoveryAction,
  onOpenHexInspector,
  onOpenLbaCloner,
}) => {
  return (
    <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-4 space-y-3">
      {/* Top Row: Selected File Summary + Total LBA Span */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <Flame className="w-4 h-4 text-rose-500 shrink-0" />
            <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate">
              선택 파일 전체 LBA 범위 그룹화 및 배드섹터 밀도 히트맵
            </h4>
          </div>
          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
            {file.fullPath} · {heatmap.groups.length}개 LBA 그룹 · {heatmap.fragmentCount}개 Data Run
            {heatmap.isResidentFallbackSpan && ' · $MFT 상주 섹터 윈도우 기준'}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {traceResult.affectedFiles.length > 1 && (
            <select
              value={selectedFileKey}
              onChange={(e) => {
                onSelectFileKey(e.target.value);
                onSelectHeatmapCellIdx(null);
                onHoverHeatmapCellIdx(null);
              }}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px] font-mono text-slate-800 dark:text-slate-200 max-w-[200px]"
            >
              {traceResult.affectedFiles.map((f, idx) => {
                const key = getFileNodeKey(f, idx);
                return (
                  <option key={key} value={key}>
                    {f.fileName}
                  </option>
                );
              })}
            </select>
          )}

          {onOpenLbaCloner && (
            <button
              type="button"
              onClick={() => {
                if (onBeforeRecoveryAction && !onBeforeRecoveryAction('전체 LBA 범위 복제 전환')) {
                  return;
                }
                if (overwriteGuardBlocked) return;
                onOpenLbaCloner({
                  startLba: heatmap.globalStartLba,
                  endLba: heatmap.globalEndLba,
                });
              }}
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Layers className="w-3 h-3" />
              전체 LBA 범위 복제
            </button>
          )}
        </div>
      </div>

      {/* 4-column Tabular Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums">
        <div className="px-2.5 py-2 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <div className="text-[10px] font-sans text-slate-500 dark:text-slate-400">전체 LBA 스팬</div>
          <div className="text-[11px] font-bold text-slate-900 dark:text-slate-100 truncate">
            #{heatmap.globalStartLba.toLocaleString()} ~ #{heatmap.globalEndLba.toLocaleString()}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            {heatmap.totalSpanSectors.toLocaleString()} sectors span
          </div>
        </div>

        <div className="px-2.5 py-2 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <div className="text-[10px] font-sans text-slate-500 dark:text-slate-400">점유 섹터 / LBA 그룹</div>
          <div className="text-[11px] font-bold text-blue-600 dark:text-blue-400">
            {heatmap.allocatedSectors.toLocaleString()} sec · {heatmap.groups.length}개 그룹
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            유효 점유율 {Math.min(100, Math.round((heatmap.allocatedSectors / heatmap.totalSpanSectors) * 100))}%
          </div>
        </div>

        <div className="px-2.5 py-2 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <div className="text-[10px] font-sans text-slate-500 dark:text-slate-400">탐지 배드 / 이상 섹터</div>
          <div className="text-[11px] font-bold text-red-600 dark:text-red-400">
            배드 {heatmap.totalBadHits} · 심각 {heatmap.totalCriticalHits} · 지연 {heatmap.totalSlowHits}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            스캔 커버리지 {heatmap.scannedCoveragePct}%
          </div>
        </div>

        <div className="px-2.5 py-2 rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
          <div className="text-[10px] font-sans text-slate-500 dark:text-slate-400">최대 배드섹터 밀도</div>
          <div className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
            전체 {heatmap.overallBadDensityPct}%
            {heatmap.hottestGroupIndex !== null && ` · 그룹 #${heatmap.hottestGroupIndex} 집중`}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            추적 LBA #{traceResult.targetLba.toLocaleString()}
          </div>
        </div>
      </div>

      {nativeExtentHeatmap && (
        <div className="px-3 py-1.5 rounded border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
          <span className="font-sans font-semibold text-blue-700 dark:text-blue-300">
            {nativeExtentHeatmap.engineSource === 'native-cpp-dll'
              ? 'DiskSentinelForensics.dll O(N log M) 익스텐트 검증'
              : 'Forensics Rust Parity 익스텐트 검증'}
          </span>
          <span>
            영향 익스텐트 {nativeExtentHeatmap.impactedExtentCount}/{nativeExtentHeatmap.totalExtents}개 · 최고 셀 밀도{' '}
            {nativeExtentHeatmap.peakCellDensityPct.toFixed(1)}% · 단편화 확산{' '}
            {(nativeExtentHeatmap.fragmentationSpreadScore * 100).toFixed(0)}%
          </span>
        </div>
      )}

      {/* Grouped LBA Zone Summary Strip */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span>LBA 그룹별 공간 분포 및 배드 밀도 ({heatmap.groups.length}개 그룹)</span>
          <span>총 {heatmap.totalSpanSectors.toLocaleString()} Sectors</span>
        </div>
        <div className="flex items-stretch gap-1 w-full overflow-x-auto pb-0.5">
          {heatmap.groups.map((grp) => {
            const widthPct = Math.max(
              10,
              Math.round((grp.allocatedSectors / Math.max(1, heatmap.allocatedSectors)) * 100)
            );
            const isSelectedCellInGroup =
              inspectedHeatmapCell !== null &&
              inspectedHeatmapCell.endLba >= grp.startLba &&
              inspectedHeatmapCell.startLba <= grp.endLba;

            return (
              <button
                key={grp.groupIndex}
                type="button"
                onClick={() => {
                  const firstCellIdx = heatmap.cells.findIndex(
                    (c) => c.endLba >= grp.startLba && c.startLba <= grp.endLba
                  );
                  if (firstCellIdx >= 0) onSelectHeatmapCellIdx(firstCellIdx);
                  onExpandGroup(`${selectedFileKey}-grp-${grp.groupIndex}`);
                }}
                style={{ flexBasis: `${widthPct}%`, minWidth: '104px' }}
                className={`text-left rounded border px-2 py-1.5 transition-colors cursor-pointer ${
                  isSelectedCellInGroup
                    ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    그룹 #{grp.groupIndex}
                  </span>
                  <span className={`font-bold tabular-nums ${getSeverityTextTone(grp.severity)}`}>
                    {grp.badDensityPct}%
                  </span>
                </div>
                <div className="text-[9px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                  #{grp.startLba.toLocaleString()}~#{grp.endLba.toLocaleString()}
                </div>
                <div className="mt-1 h-1.5 w-full rounded-xs overflow-hidden bg-slate-200 dark:bg-slate-800">
                  <div
                    className={`h-full ${getSeverityCellClasses(grp.severity).split(' ')[0]}`}
                    style={{ width: `${Math.max(grp.scanned ? 100 : 30, grp.badDensityPct)}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 48-Cell Bad-Sector Density Heatmap Matrix */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span className="flex items-center gap-1.5 font-sans font-semibold text-slate-700 dark:text-slate-300">
            <Grid3x3 className="w-3.5 h-3.5 text-blue-500" />
            LBA 구간별 배드섹터 밀도 히트맵 ({heatmap.cells.length}개 섹션 분할)
          </span>
          <div className="flex flex-wrap items-center gap-2 text-[10px]">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-slate-100 dark:bg-slate-900 border border-dashed border-slate-400" />
              공백
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-slate-200 dark:bg-slate-800 border border-slate-400/50" />
              미스캔
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-emerald-500" />
              정상 0%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-amber-400" />
              1~14%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-orange-500" />
              15~39%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-red-500" />
              40~69%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-rose-700" />
              70%+
            </span>
          </div>
        </div>

        <div
          className="grid gap-1 p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60"
          style={{
            gridTemplateColumns: `repeat(${Math.min(16, Math.max(8, heatmap.cells.length))}, minmax(0, 1fr))`,
          }}
        >
          {heatmap.cells.map((cell) => {
            const isSelected = inspectedHeatmapCell?.cellIndex === cell.cellIndex;
            return (
              <button
                key={cell.cellIndex}
                type="button"
                onMouseEnter={() => onHoverHeatmapCellIdx(cell.cellIndex)}
                onMouseLeave={() => onHoverHeatmapCellIdx(null)}
                onClick={() => onSelectHeatmapCellIdx(cell.cellIndex)}
                title={`LBA #${cell.startLba.toLocaleString()}~#${cell.endLba.toLocaleString()} | ${getSeverityTextLabel(cell.severity)} | 밀도 ${cell.badDensityPct}%`}
                className={`relative h-6 rounded-[3px] transition-transform cursor-pointer flex items-center justify-center ${getSeverityCellClasses(
                  cell.severity
                )} ${isSelected ? 'ring-2 ring-blue-500 dark:ring-blue-400 scale-[1.06] z-10' : 'hover:opacity-90'}`}
              >
                {cell.containsTargetLba && (
                  <span className="w-2 h-2 rounded-full bg-white shadow-xs border border-red-900" />
                )}
              </button>
            );
          })}
        </div>

        {/* Inspected Cell Detail Bar */}
        {inspectedHeatmapCell && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 font-mono tabular-nums text-[11px]">
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  셀 #{inspectedHeatmapCell.cellIndex + 1}: LBA #{inspectedHeatmapCell.startLba.toLocaleString()} ~ #
                  {inspectedHeatmapCell.endLba.toLocaleString()}
                </span>
                <span className={`font-bold ${getSeverityTextTone(inspectedHeatmapCell.severity)}`}>
                  {getSeverityTextLabel(inspectedHeatmapCell.severity)} · 밀도 {inspectedHeatmapCell.badDensityPct}%
                </span>
                {inspectedHeatmapCell.containsTargetLba && (
                  <span className="font-bold text-red-600 dark:text-red-400">
                    (추적 LBA #{traceResult.targetLba.toLocaleString()} 포함)
                  </span>
                )}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                구간 {inspectedHeatmapCell.sectorCount.toLocaleString()} sectors ·{' '}
                {inspectedHeatmapCell.occupiesFileExtent
                  ? `소속 Run: ${inspectedHeatmapCell.overlappingExtentIndices.map((i) => `#${i + 1}`).join(', ')}`
                  : '단편화 공백 구간 (파일 미점유)'}{' '}
                · 배드 {inspectedHeatmapCell.badCount} / 심각 {inspectedHeatmapCell.criticalCount} / 지연{' '}
                {inspectedHeatmapCell.slowCount}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onOpenHexInspector && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenHexInspector(
                      inspectedHeatmapCell.containsTargetLba
                        ? traceResult.targetLba
                        : inspectedHeatmapCell.startLba
                    )
                  }
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[10px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <Binary className="w-3 h-3" />
                  셀 HEX
                </button>
              )}
              {onOpenLbaCloner && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenLbaCloner({
                      startLba: inspectedHeatmapCell.startLba,
                      endLba: inspectedHeatmapCell.endLba,
                    })
                  }
                  className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Layers className="w-3 h-3" />
                  셀 구간 백업
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
