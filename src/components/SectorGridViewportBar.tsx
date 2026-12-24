import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Navigation,
  Grid3X3,
  Binary,
  FileSearch,
  HardDriveDownload,
  Wrench,
  X,
} from 'lucide-react';
import { SectorBlock, SectorState } from '../types';
import {
  ZOOM_SLIDER_MAX,
  SUB_BLOCK_SLICE_OPTIONS,
  SubBlockSlice,
  SubBlockSliceCount,
  buildSubBlockSlices,
  computePanBounds,
  formatZoomFactor,
  panRatioToCenterIndex,
  sliderPositionToZoom,
  zoomToSliderPosition,
} from '../utils/sectorGridViewport';

export interface SectorGridViewportBarProps {
  totalBlocks: number;
  zoomLevel: number;
  maxZoom: number;
  viewCenterIndex: number;
  windowStartIdx: number;
  windowEndIdx: number;
  windowSize: number;
  visibleCount: number;
  visibleBadCount: number;
  followScanHead: boolean;
  hasSelectedOrInspectedBlock: boolean;
  showSubBlockStrip: boolean;
  locale?: 'ko' | 'en';
  onZoomChange: (nextZoom: number) => void;
  onZoomStep: (direction: 'in' | 'out') => void;
  onCenterIndexChange: (nextCenter: number) => void;
  onPan: (direction: 'left' | 'right') => void;
  onToggleFollowScanHead: () => void;
  onToggleSubBlockStrip: () => void;
}

export const SectorGridViewportBar: React.FC<SectorGridViewportBarProps> = ({
  totalBlocks,
  zoomLevel,
  maxZoom,
  viewCenterIndex,
  windowStartIdx,
  windowEndIdx,
  windowSize,
  visibleCount,
  visibleBadCount,
  followScanHead,
  hasSelectedOrInspectedBlock,
  showSubBlockStrip,
  locale = 'ko',
  onZoomChange,
  onZoomStep,
  onCenterIndexChange,
  onPan,
  onToggleFollowScanHead,
  onToggleSubBlockStrip,
}) => {
  const en = locale === 'en';
  const isDisabled = totalBlocks <= 1;
  const zoomSliderValue = zoomToSliderPosition(zoomLevel, maxZoom);
  const { minCenter, maxCenter, canPan } = computePanBounds(totalBlocks, windowSize);
  const clampedCenter = Math.max(minCenter, Math.min(maxCenter, Math.round(viewCenterIndex)));
  const panPct = totalBlocks > 0
    ? Number((((clampedCenter + 0.5) / Math.max(1, totalBlocks)) * 100).toFixed(1))
    : 0;
  const coveragePct = totalBlocks > 0
    ? Number(((visibleCount / Math.max(1, totalBlocks)) * 100).toFixed(1))
    : 0;

  return (
    <div
      className="mb-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80 px-3 py-2 space-y-2"
      role="region"
      aria-label={en ? 'Surface grid zoom and pan controls' : '표면 그리드 줌 및 팬 제어'}
    >
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 lg:gap-4 items-center">
        {/* Continuous Logarithmic Zoom Slider */}
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 w-9">
            {en ? 'Zoom' : '확대'}
          </span>
          <button
            type="button"
            disabled={isDisabled || zoomLevel <= 1}
            onClick={() => onZoomStep('out')}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed shrink-0"
            title={en ? 'Zoom out' : '축소'}
            aria-label={en ? 'Zoom out' : '축소'}
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={0}
            max={ZOOM_SLIDER_MAX}
            step={1}
            value={zoomSliderValue}
            disabled={isDisabled || maxZoom <= 1}
            onChange={(e) => {
              const nextZoom = sliderPositionToZoom(Number(e.target.value), maxZoom);
              onZoomChange(nextZoom);
            }}
            aria-label={en ? 'Zoom level slider' : '확대 배율 슬라이더'}
            className="w-full min-w-[84px] h-1.5 rounded-lg appearance-none bg-slate-200 dark:bg-slate-800 accent-blue-600 dark:accent-blue-400 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          />
          <button
            type="button"
            disabled={isDisabled || zoomLevel >= maxZoom}
            onClick={() => onZoomStep('in')}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed shrink-0"
            title={en ? 'Zoom in' : '확대'}
            aria-label={en ? 'Zoom in' : '확대'}
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono tabular-nums text-[11px] font-bold text-slate-800 dark:text-slate-100 w-12 text-right whitespace-nowrap shrink-0">
            {formatZoomFactor(zoomLevel)}
          </span>
          <span className="font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 hidden sm:inline">
            {visibleCount.toLocaleString()} {en ? 'cells' : '칸'} · {coveragePct}%
          </span>
        </div>

        {/* Continuous Pan Slider across Full LBA Range */}
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 w-9">
            {en ? 'Pan' : '이동'}
          </span>
          <button
            type="button"
            disabled={!canPan || clampedCenter <= minCenter}
            onClick={() => onCenterIndexChange(minCenter)}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed shrink-0"
            title={en ? 'Jump to start' : '디스크 처음으로 이동'}
            aria-label={en ? 'Jump to start' : '디스크 처음으로 이동'}
          >
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canPan || windowStartIdx <= 0}
            onClick={() => onPan('left')}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed shrink-0"
            title={en ? 'Pan left' : '이전 영역으로 이동'}
            aria-label={en ? 'Pan left' : '이전 영역으로 이동'}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={minCenter}
            max={maxCenter}
            step={1}
            value={clampedCenter}
            disabled={!canPan}
            onChange={(e) => {
              const raw = Number(e.target.value);
              const ratio = maxCenter > minCenter ? (raw - minCenter) / (maxCenter - minCenter) : 0;
              onCenterIndexChange(panRatioToCenterIndex(ratio, totalBlocks, windowSize));
            }}
            aria-label={en ? 'Pan position slider' : '영역 이동 슬라이더'}
            className="w-full min-w-[84px] h-1.5 rounded-lg appearance-none bg-slate-200 dark:bg-slate-800 accent-cyan-600 dark:accent-cyan-400 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          />
          <button
            type="button"
            disabled={!canPan || windowEndIdx >= totalBlocks - 1}
            onClick={() => onPan('right')}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed shrink-0"
            title={en ? 'Pan right' : '다음 영역으로 이동'}
            aria-label={en ? 'Pan right' : '다음 영역으로 이동'}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canPan || clampedCenter >= maxCenter}
            onClick={() => onCenterIndexChange(maxCenter)}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed shrink-0"
            title={en ? 'Jump to end' : '디스크 끝으로 이동'}
            aria-label={en ? 'Jump to end' : '디스크 끝으로 이동'}
          >
            <ChevronsRight className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono tabular-nums text-[10px] text-slate-600 dark:text-slate-300 w-11 text-right whitespace-nowrap shrink-0">
            {totalBlocks > 0 ? `${panPct.toFixed(0)}%` : '0%'}
          </span>
        </div>
      </div>

      {/* Compact Viewport Telemetry & Utility Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-800/80 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-slate-600 dark:text-slate-300">
          <span>
            {totalBlocks > 0
              ? `#${(windowStartIdx + 1).toLocaleString()}–#${(windowEndIdx + 1).toLocaleString()} / ${totalBlocks.toLocaleString()}`
              : en
              ? 'No blocks loaded'
              : '표시할 블록 없음'}
          </span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
          <span className={visibleBadCount > 0 ? 'font-bold text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}>
            {visibleBadCount > 0
              ? en
                ? `${visibleBadCount} bad in view`
                : `현재 영역 배드 ${visibleBadCount}개`
              : en
              ? '0 bad in view'
              : '배드 없음'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            disabled={!hasSelectedOrInspectedBlock}
            onClick={onToggleSubBlockStrip}
            aria-pressed={showSubBlockStrip}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              showSubBlockStrip
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-indigo-500/50'
            }`}
            title={en ? 'Inspect selected block at sub-block LBA resolution' : '선택한 블록을 세부 LBA 단위로 분해해 확인'}
          >
            <Grid3X3 className="w-3 h-3 shrink-0" />
            <span>{en ? 'Sub-Block' : '세부 블록'}</span>
          </button>

          {zoomLevel > 1 && (
            <button
              type="button"
              onClick={onToggleFollowScanHead}
              aria-pressed={followScanHead}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                followScanHead
                  ? 'bg-cyan-600 text-white border-cyan-500 font-semibold'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title={en ? 'Auto-pan viewport to follow active scan head' : '검사 진행 헤드를 따라 뷰포트를 자동 이동합니다'}
            >
              <Navigation className="w-3 h-3 shrink-0" />
              <span>{en ? `Follow ${followScanHead ? 'ON' : 'OFF'}` : `헤드 추적 ${followScanHead ? 'ON' : 'OFF'}`}</span>
            </button>
          )}

          {zoomLevel > 1 && (
            <button
              type="button"
              onClick={() => onZoomChange(1)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              title={en ? 'Reset to full disk view (1x)' : '전체 디스크 뷰(1x)로 복귀'}
            >
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>{en ? 'Reset 1x' : '1x 초기화'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export interface SubBlockPrecisionStripProps {
  block: SectorBlock;
  sliceCount: SubBlockSliceCount;
  locale?: 'ko' | 'en';
  onChangeSliceCount: (count: SubBlockSliceCount) => void;
  onClose: () => void;
  onOpenHexInspector?: (lba: number) => void;
  onTraceLbaFile?: (lba: number) => void;
  onCloneLbaRange?: (range: { startLba: number; endLba: number }) => void;
  onOpenRemapForBlock?: (blockId: number, lba: number) => void;
}

function getSliceColorClass(status: SectorState, intersectsPinpoint: boolean): string {
  if (intersectsPinpoint) {
    return 'bg-red-500 hover:bg-red-400 border-red-300/90';
  }
  switch (status) {
    case 'bad':
      return 'bg-red-600/90 hover:bg-red-500 border-red-400/60';
    case 'critical':
      return 'bg-orange-500 hover:bg-orange-400 border-orange-300/60';
    case 'slow':
      return 'bg-amber-500 hover:bg-amber-400 border-amber-300/60';
    case 'normal':
      return 'bg-lime-500/85 hover:bg-lime-400 border-lime-300/40';
    case 'good':
      return 'bg-emerald-500/85 hover:bg-emerald-400 border-emerald-300/40';
    default:
      return 'bg-slate-600 hover:bg-slate-500 border-slate-500/50';
  }
}

export const SubBlockPrecisionStrip: React.FC<SubBlockPrecisionStripProps> = ({
  block,
  sliceCount,
  locale = 'ko',
  onChangeSliceCount,
  onClose,
  onOpenHexInspector,
  onTraceLbaFile,
  onCloneLbaRange,
  onOpenRemapForBlock,
}) => {
  const en = locale === 'en';
  const slices = React.useMemo(() => buildSubBlockSlices(block, sliceCount), [block, sliceCount]);
  const [selectedSliceIdx, setSelectedSliceIdx] = React.useState<number>(() => {
    const pinIdx = slices.findIndex((s) => s.intersectsPinpoint);
    return pinIdx >= 0 ? pinIdx : 0;
  });

  React.useEffect(() => {
    const pinIdx = slices.findIndex((s) => s.intersectsPinpoint);
    setSelectedSliceIdx(pinIdx >= 0 ? pinIdx : 0);
  }, [block.id, slices]);

  const activeSlice: SubBlockSlice | undefined =
    slices[Math.min(Math.max(0, selectedSliceIdx), Math.max(0, slices.length - 1))];

  return (
    <div
      className="mt-2.5 rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/40 dark:bg-indigo-950/20 p-2.5 space-y-2"
      role="region"
      aria-label={en ? 'Sub-block LBA precision inspector' : '세부 블록 LBA 정밀 검사'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-800 dark:text-slate-100">
          <span className="inline-flex items-center gap-1.5 font-bold text-indigo-700 dark:text-indigo-300 whitespace-nowrap">
            <Grid3X3 className="w-3.5 h-3.5 shrink-0" />
            {en ? `Sub-Block Inspector · Block #${block.id}` : `세부 블록 정밀 보기 · 구역 #${block.id}`}
          </span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
            LBA #{block.lba.toLocaleString()}–#{block.endLba.toLocaleString()}
          </span>
          {block.pinpointedLba !== undefined && (
            <>
              <span className="text-slate-400" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[11px] font-bold text-red-600 dark:text-red-400">
                {en ? 'Pinpoint' : '정확 위치'} #{block.pinpointedLba.toLocaleString()}–#{(block.pinpointedEndLba ?? block.pinpointedLba).toLocaleString()}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
            {en ? 'Slices:' : '분할:'}
          </span>
          <div className="flex items-center rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
            {SUB_BLOCK_SLICE_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => onChangeSliceCount(opt)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  sliceCount === opt
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label={en ? 'Close sub-block inspector' : '세부 블록 보기 닫기'}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Sub-Block LBA Strip */}
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${Math.min(slices.length, 16)}, minmax(0, 1fr))` }}
      >
        {slices.map((slice) => {
          const isSelected = activeSlice?.sliceIndex === slice.sliceIndex;
          return (
            <button
              key={slice.sliceIndex}
              type="button"
              onClick={() => setSelectedSliceIdx(slice.sliceIndex)}
              className={`h-6 rounded-xs border transition-transform cursor-pointer ${getSliceColorClass(
                slice.estimatedStatus,
                slice.intersectsPinpoint
              )} ${
                isSelected ? 'ring-2 ring-indigo-500 dark:ring-white scale-y-110 z-10' : 'opacity-90 hover:opacity-100'
              }`}
              title={`#${slice.sliceIndex + 1} · LBA #${slice.startLba.toLocaleString()}–#${slice.endLba.toLocaleString()} (${slice.sectorCount.toLocaleString()} ${en ? 'sectors' : '섹터'})`}
              aria-label={`Slice ${slice.sliceIndex + 1}, LBA ${slice.startLba} to ${slice.endLba}`}
            />
          );
        })}
      </div>

      {/* Active Slice Details & Direct Actions */}
      {activeSlice && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-slate-700 dark:text-slate-200">
            <span className="font-bold">
              {en ? `Slice ${activeSlice.sliceIndex + 1}/${slices.length}` : `구간 ${activeSlice.sliceIndex + 1}/${slices.length}`}
            </span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>
              LBA #{activeSlice.startLba.toLocaleString()}–#{activeSlice.endLba.toLocaleString()}
            </span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>
              {activeSlice.sectorCount.toLocaleString()} {en ? 'sectors' : '섹터'}
            </span>
            {activeSlice.intersectsPinpoint && (
              <>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className="font-bold text-red-600 dark:text-red-400">
                  {en ? 'Overlaps pinpointed defect' : '확정 결함 위치 포함'}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            {onOpenHexInspector && (
              <button
                type="button"
                onClick={() => onOpenHexInspector(activeSlice.startLba)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[10px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                <Binary className="w-2.5 h-2.5" />
                <span>{en ? 'Hex' : '원본 보기'}</span>
              </button>
            )}
            {onTraceLbaFile && (
              <button
                type="button"
                onClick={() => onTraceLbaFile(activeSlice.startLba)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileSearch className="w-2.5 h-2.5" />
                <span>{en ? 'Trace' : '파일 추적'}</span>
              </button>
            )}
            {onCloneLbaRange && (
              <button
                type="button"
                onClick={() => onCloneLbaRange({ startLba: activeSlice.startLba, endLba: activeSlice.endLba })}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                <HardDriveDownload className="w-2.5 h-2.5" />
                <span>{en ? 'Clone' : '안전 백업'}</span>
              </button>
            )}
            {onOpenRemapForBlock && (block.status === 'bad' || block.status === 'critical' || block.status === 'slow') && (
              <button
                type="button"
                onClick={() => onOpenRemapForBlock(block.id, activeSlice.startLba)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                <Wrench className="w-2.5 h-2.5" />
                <span>{en ? 'Repair' : '수복 실행'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
