import {
  DiskDrive,
  SavedScanRecord,
  SectorBlock,
  SmartHistorySnapshot,
} from '../types';
import {
  WearTtfResult,
  WearTtfRiskTier,
  buildWearRegressionTtf,
  formatTtfDuration,
} from './wearRegressionEngine';
import {
  FirmwareLogSummary,
  buildFirmwareDiagnosticStream,
  summarizeFirmwareDiagnosticStream,
} from './firmwareDiagnosticLogEngine';

export interface ReportWearTtfSummary {
  supported: boolean;
  reasonKo?: string;
  metricLabelKo: string;
  currentWearPct: number | null;
  thresholdPct: number;
  projectedTtfDays: number | null;
  projectedTtfLabelKo: string;
  projectedFailureDateIso: string | null;
  earliestTtfDays: number | null;
  latestTtfDays: number | null;
  slopePerDay: number | null;
  slopePer1000Hours: number | null;
  rSquared: number | null;
  sampleCount: number;
  confidenceLevel: 'high' | 'medium' | 'low' | 'baseline' | null;
  riskTier: WearTtfRiskTier;
  riskTierLabelKo: string;
}

export interface ReportFirmwareErrorCodeCount {
  code: string;
  severity: 'critical' | 'error' | 'warning' | 'info';
  count: number;
  summary: string;
  sampleLba: number | null;
}

export interface ReportFirmwareErrorSummary {
  counts: FirmwareLogSummary;
  topIssues: ReportFirmwareErrorCodeCount[];
  surfaceErrorCodes: Array<{ code: string; count: number }>;
  totalSurfaceFaults: number;
}

export interface ReportDiagnosticsSummary {
  wear: ReportWearTtfSummary;
  firmware: ReportFirmwareErrorSummary;
}

function inferDriveTypeFromRecord(record: SavedScanRecord): DiskDrive['type'] {
  const hint = `${record.driveModel} ${record.scanMethodName ?? ''}`.toUpperCase();
  if (hint.includes('NVME')) return 'NVMe';
  if (hint.includes('SD') && hint.includes('CARD')) return 'SD_CARD';
  if (hint.includes('USB') || hint.includes('FLASH')) return 'USB';
  if (hint.includes('SSD')) return 'SSD';
  return 'HDD';
}

function buildSnapshotDrive(
  record: SavedScanRecord,
  matchingSnapshots: SmartHistorySnapshot[]
): DiskDrive {
  const latestSnap = matchingSnapshots.length > 0
    ? [...matchingSnapshots].sort((a, b) => b.timestamp - a.timestamp)[0]
    : null;
  const attrs = record.smartSnapshot?.length
    ? record.smartSnapshot
    : latestSnap?.smartAttributes ?? [];
  const pohAttr = attrs.find(a => a.id === 9 || a.id === 0x09);
  const parsedPoh = pohAttr ? Number.parseInt(String(pohAttr.raw).replace(/[^0-9]/g, ''), 10) : NaN;
  const tempAttr = attrs.find(a => a.id === 194 || a.id === 0xc2 || a.id === 190);
  const parsedTemp = tempAttr ? Number.parseInt(String(tempAttr.raw).replace(/[^0-9-]/g, ''), 10) : NaN;
  const inferredType = inferDriveTypeFromRecord(record);

  return {
    id: record.driveId,
    name: record.driveModel,
    model: record.driveModel,
    serialNumber: record.driveSerial,
    firmware: 'N/A',
    type: inferredType,
    capacityGb: record.driveCapacityGb,
    totalSectors: record.targetSectorsCount ?? Math.max(0, Math.round((record.driveCapacityGb * 1024 ** 3) / 512)),
    interface: inferredType === 'NVMe' ? 'NVMe PCIe' : inferredType === 'USB' ? 'USB' : 'SATA',
    healthScore: record.healthScore ?? latestSnap?.healthScore ?? null,
    temperatureC: Number.isFinite(parsedTemp) ? parsedTemp : latestSnap?.temperatureC ?? null,
    powerOnHours: Number.isFinite(parsedPoh) ? parsedPoh : latestSnap?.powerOnHours ?? null,
    smartAttributes: attrs,
  };
}

function formatRiskTierKo(tier: WearTtfRiskTier): string {
  switch (tier) {
    case 'critical':
      return '위험 (교체 권고)';
    case 'warning':
      return '주의 (백업 권장)';
    case 'moderate':
      return '추적 관찰';
    case 'healthy':
      return '안정';
    default:
      return '데이터 부족';
  }
}

function summarizeWear(result: WearTtfResult): ReportWearTtfSummary {
  return {
    supported: result.supported,
    reasonKo: result.reasonKo,
    metricLabelKo: result.metricLabelKo,
    currentWearPct: result.currentWearPct,
    thresholdPct: result.thresholdPct,
    projectedTtfDays: result.projectedTtfDays,
    projectedTtfLabelKo: formatTtfDuration(result.projectedTtfDays, 'ko'),
    projectedFailureDateIso: result.projectedFailureDateIso,
    earliestTtfDays: result.earliestTtfDays,
    latestTtfDays: result.latestTtfDays,
    slopePerDay: result.regression?.slopePerDay ?? null,
    slopePer1000Hours: result.regression?.slopePer1000Hours ?? null,
    rSquared: result.regression?.rSquared ?? null,
    sampleCount: result.historyPoints.length,
    confidenceLevel: result.regression?.confidenceLevel ?? null,
    riskTier: result.riskTier,
    riskTierLabelKo: formatRiskTierKo(result.riskTier),
  };
}

/**
 * Computes report-ready wear Time-to-Failure (OLS regression) and firmware/surface
 * error summaries strictly from real scan record data, S.M.A.R.T. snapshots, and
 * captured bad-block entries.
 */
export function buildReportDiagnosticsSummary(
  record: SavedScanRecord,
  badBlocks: SectorBlock[] = [],
  smartSnapshots: SmartHistorySnapshot[] = [],
  nowMs?: number
): ReportDiagnosticsSummary {
  const matchingSnapshots = smartSnapshots.filter(
    s =>
      (record.driveSerial && s.driveSerial === record.driveSerial) ||
      (record.driveId && s.driveId === record.driveId)
  );
  const drive = buildSnapshotDrive(record, matchingSnapshots);

  const wearResult = buildWearRegressionTtf({
    drive,
    smartSnapshots: matchingSnapshots,
    nowMs: nowMs ?? (Number.isFinite(record.timestamp) && record.timestamp > 0 ? record.timestamp : Date.now()),
  });

  const firmwareEntries = buildFirmwareDiagnosticStream({
    drive,
    smartSnapshots: matchingSnapshots,
  });
  const counts = summarizeFirmwareDiagnosticStream(firmwareEntries);

  const issueMap = new Map<string, ReportFirmwareErrorCodeCount>();
  const severityRank: Record<ReportFirmwareErrorCodeCount['severity'], number> = {
    critical: 4,
    error: 3,
    warning: 2,
    info: 1,
  };

  for (const entry of firmwareEntries) {
    if (entry.severity === 'info') continue;
    const key = entry.errorCode || entry.mnemonic || 'UNKNOWN';
    const existing = issueMap.get(key);
    if (existing) {
      existing.count += 1;
      if (severityRank[entry.severity] > severityRank[existing.severity]) {
        existing.severity = entry.severity;
      }
      if (existing.sampleLba === null && entry.lba !== null) {
        existing.sampleLba = entry.lba;
      }
    } else {
      issueMap.set(key, {
        code: key,
        severity: entry.severity,
        count: 1,
        summary: entry.summary,
        sampleLba: entry.lba,
      });
    }
  }

  const topIssues = Array.from(issueMap.values())
    .sort((a, b) => {
      const rankDiff = severityRank[b.severity] - severityRank[a.severity];
      if (rankDiff !== 0) return rankDiff;
      return b.count - a.count;
    })
    .slice(0, 5);

  const surfaceCodeMap = new Map<string, number>();
  for (const blk of badBlocks) {
    if (blk.status !== 'bad' && blk.status !== 'critical' && !blk.errorCode) continue;
    const code = (blk.errorCode || 'UNC').trim();
    surfaceCodeMap.set(code, (surfaceCodeMap.get(code) ?? 0) + 1);
  }
  const surfaceErrorCodes = Array.from(surfaceCodeMap.entries())
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);

  return {
    wear: summarizeWear(wearResult),
    firmware: {
      counts,
      topIssues,
      surfaceErrorCodes,
      totalSurfaceFaults: badBlocks.length,
    },
  };
}
