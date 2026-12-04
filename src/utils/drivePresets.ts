import { DiskDrive, SectorBlock, SurfaceScanPrecisionLevel } from '../types';

export const TOTAL_SCAN_BLOCKS = 1000;

export const SURFACE_RESOLUTION_OPTIONS = [1000, 2500, 5000, 10000, 20000, 50000] as const;

export const PRECISION_BLOCK_COUNT_MAP: Record<SurfaceScanPrecisionLevel, number> = {
  standard: 1000,
  multi_point: 5000,
  exhaustive_drill: 20000,
  full_surface: 50000
};

export function resolveRecommendedBlockCount(level: SurfaceScanPrecisionLevel): number {
  return PRECISION_BLOCK_COUNT_MAP[level] ?? 5000;
}

export function generateBlocksForDrive(
  drive: DiskDrive,
  blockCount = TOTAL_SCAN_BLOCKS,
  lbaRange?: { startLba?: number; endLba?: number }
) {
  const blocks: SectorBlock[] = [];
  const safeTotalSectors = Math.max(blockCount, drive.totalSectors || blockCount);
  const rawStart = typeof lbaRange?.startLba === 'number' && Number.isFinite(lbaRange.startLba)
    ? Math.max(0, Math.min(safeTotalSectors - 1, Math.floor(lbaRange.startLba)))
    : 0;
  const rawEnd = typeof lbaRange?.endLba === 'number' && Number.isFinite(lbaRange.endLba)
    ? Math.max(rawStart, Math.min(safeTotalSectors - 1, Math.floor(lbaRange.endLba)))
    : safeTotalSectors - 1;

  const spanSectors = Math.max(1, rawEnd - rawStart + 1);
  const effectiveBlockCount = Math.max(1, Math.min(blockCount, spanSectors));

  for (let i = 0; i < effectiveBlockCount; i++) {
    const lba = rawStart + Number((BigInt(i) * BigInt(spanSectors)) / BigInt(effectiveBlockCount));
    const nextStart = rawStart + Number((BigInt(i + 1) * BigInt(spanSectors)) / BigInt(effectiveBlockCount));
    const endLba = i === effectiveBlockCount - 1
      ? rawEnd
      : Math.max(lba, Math.min(rawEnd, nextStart - 1));

    blocks.push({
      id: i,
      lba,
      endLba,
      status: 'unscanned',
      responseTimeMs: 0
    });
  }

  return { blocks };
}
