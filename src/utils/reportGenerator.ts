import { DiskDrive, SavedScanRecord, SectorBlock, SmartHistorySnapshot, SpecializedScanMethodId, SurfaceScanPrecisionLevel } from '../types';
import { SCAN_METHOD_DEFINITIONS, generateMediaSpecificDiagnosis } from './scanProfiles';
import { PROJECT_INFO } from '../config/projectInfo';
import { jsPDF } from 'jspdf';
import { computeBatchWeightedThroughputMbSec } from './nativeDriveEngine';
import {
  buildForecastSummaryFromScanRecord,
  ForecastReportSummary,
  ForecastRiskThresholds
} from './smartFailureForecast';
import { buildReportDiagnosticsSummary } from './reportDiagnosticsSummary';

export interface ReportForecastOptions {
  smartSnapshots?: SmartHistorySnapshot[];
  scanRecords?: SavedScanRecord[];
  riskThresholds?: Partial<ForecastRiskThresholds>;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatForecastRiskKo(riskLevel: ForecastReportSummary['riskLevel']): string {
  switch (riskLevel) {
    case 'critical': return '치명적 위험';
    case 'elevated': return '고위험 주의';
    case 'watch': return '추적 관찰';
    case 'nominal': return '안정';
    default: return '데이터 대기';
  }
}

function formatForecastEta(days: number | null): string {
  if (days === null) return '해당 없음';
  if (days <= 0) return '도달함';
  if (days >= 3650) return '10년+';
  if (days >= 365) return `약 ${(days / 365).toFixed(1)}년`;
  return `약 ${Math.round(days)}일`;
}

export function createScanRecordFromSession(
  drive: DiskDrive,
  scanMode: 'quick' | 'full',
  blocks: SectorBlock[],
  durationSeconds: number,
  methodId?: SpecializedScanMethodId,
  precisionLevel?: SurfaceScanPrecisionLevel,
  targetBlockRange?: { startBlock: number; endBlock: number }
): SavedScanRecord {
  const scannedBlocks = blocks.filter(b => b.status !== 'unscanned');
  const goodCount = blocks.filter(b => b.status === 'good').length;
  const normalCount = blocks.filter(b => b.status === 'normal').length;
  const slowCount = blocks.filter(b => b.status === 'slow').length;
  const criticalCount = blocks.filter(b => b.status === 'critical').length;
  const badBlocks = blocks.filter(b => b.status === 'bad');
  const badCount = badBlocks.length;
  const badLbaList = badBlocks.map(b => b.pinpointedLba ?? b.lba);

  const latencies = scannedBlocks
    .filter(b => b.responseTimeMs > 0)
    .map(b => b.responseTimeMs);

  const avgLatency = latencies.length > 0 ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1)) : 0;
  const maxLatency = latencies.length > 0 ? Math.max(...latencies) : 0;

  let subProbesExecuted = 0;
  let confirmedAnomalyCount = 0;
  let transientSpikeCount = 0;
  let crcMismatchCount = 0;
  let maxJitterMs = 0;
  let sectorsScannedCount = 0;
  let targetSectorsCount = 0;
  const rangeStart = targetBlockRange
    ? Math.max(0, Math.min(blocks.length - 1, targetBlockRange.startBlock))
    : 0;
  const rangeEnd = targetBlockRange
    ? Math.max(rangeStart, Math.min(blocks.length - 1, targetBlockRange.endBlock))
    : blocks.length - 1;
  for (let i = rangeStart; i <= rangeEnd && i < blocks.length; i++) {
    const b = blocks[i];
    if (!b) continue;
    targetSectorsCount += Math.max(1, b.endLba - b.lba + 1);
  }
  for (let i = 0; i < scannedBlocks.length; i++) {
    const b = scannedBlocks[i];
    subProbesExecuted += b.probeSampleCount ?? 1;
    sectorsScannedCount += b.sectorsSwept ?? Math.min(128, Math.max(1, b.endLba - b.lba + 1));
    if (b.anomalyVerdict === 'confirmed') confirmedAnomalyCount++;
    else if (b.anomalyVerdict === 'transient_spike') transientSpikeCount++;
    else if (b.anomalyVerdict === 'crc_mismatch') crcMismatchCount++;
    if (typeof b.latencyJitterMs === 'number' && b.latencyJitterMs > maxJitterMs) {
      maxJitterMs = b.latencyJitterMs;
    }
  }
  const coveragePercent = targetSectorsCount > 0
    ? Math.min(100, Number(((sectorsScannedCount / targetSectorsCount) * 100).toFixed(4)))
    : 0;

  const weightedAvgSpeed = computeBatchWeightedThroughputMbSec(
    scannedBlocks
      .filter(b => typeof b.throughputMbSec === 'number' && b.throughputMbSec > 0)
      .map(b => ({
        throughputMbSec: b.throughputMbSec,
        weight: typeof b.sectorsSwept === 'number' && b.sectorsSwept > 0 ? b.sectorsSwept : 1
      }))
  );
  const avgSpeedMbSec = weightedAvgSpeed > 0 ? weightedAvgSpeed : undefined;

  // Calculate dynamic health score only when base hardware health or scanned blocks exist
  let calculatedHealth: number | null = null;
  if (drive.healthScore !== null || scannedBlocks.length > 0) {
    let score = drive.healthScore ?? 100;
    if (badCount > 0) {
      score = Math.max(10, score - (badCount * 12));
    }
    if (criticalCount > 0) {
      score = Math.max(20, score - (criticalCount * 3));
    }
    if (slowCount > 0) {
      score = Math.max(30, score - (slowCount * 0.5));
    }
    calculatedHealth = Math.round(score);
  }

  let recommendation = scannedBlocks.length === 0
    ? '검사된 섹터가 없어 표면 무결성 판정을 보류합니다.'
    : '디스크 상태가 매우 양호합니다. 정기적인 백업을 유지하며 정상 사용하십시오.';
  if (badCount >= 5) {
    recommendation = '【긴급 조치 요망】 다수의 물리적/논리적 배드섹터가 검출되었습니다. 즉시 중요 데이터를 다른 드라이브로 백업하고, 드라이브 교체 또는 RMA 서비스를 신청하십시오.';
  } else if (badCount > 0) {
    recommendation = '【주의 - 데이터 유실 위험】 배드섹터가 발견되었습니다. 섹터 재할당(Reallocated) 진행 여부를 관찰하고, 즉시 중요 파일 백업을 권장합니다.';
  } else if (criticalCount > 0 || slowCount > 10) {
    recommendation = '【경고】 응답 지연(>150ms) 섹터가 다수 존재하여 헤드 마모 또는 표면 열화가 진행 중일 수 있습니다. 주기적인 정밀 검사를 권장합니다.';
  }

  const activeMethod = methodId ? SCAN_METHOD_DEFINITIONS[methodId] : undefined;
  const mediaDiagnosis = methodId ? generateMediaSpecificDiagnosis(drive, methodId, badCount, slowCount, criticalCount) : undefined;

  const now = new Date();
  const dateStr = now.toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });

  return {
    id: `scan-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    driveId: drive.id,
    driveModel: drive.model,
    driveSerial: drive.serialNumber,
    driveCapacityGb: drive.capacityGb ?? 0,
    date: dateStr,
    timestamp: now.getTime(),
    scanMode,
    scanMethodId: methodId,
    scanMethodName: activeMethod?.nameKo || activeMethod?.name,
    totalBlocks: blocks.length,
    goodCount,
    normalCount,
    slowCount,
    criticalCount,
    badCount,
    badLbaList,
    healthScore: calculatedHealth,
    durationSeconds,
    avgLatencyMs: avgLatency,
    maxLatencyMs: maxLatency,
    avgSpeedMbSec,
    smartSnapshot: [...drive.smartAttributes],
    recommendation,
    mediaSpecificDiagnosis: mediaDiagnosis,
    precisionLevel,
    subProbesExecuted,
    confirmedAnomalyCount,
    transientSpikeCount,
    crcMismatchCount,
    maxJitterMs: Number(maxJitterMs.toFixed(2)),
    sectorsScannedCount,
    targetSectorsCount,
    coveragePercent
  };
}

/**
 * Enhanced CSV Exporter with complete hardware metadata and UTF-8 BOM
 */
export function exportCsvReport(
  record: SavedScanRecord,
  badBlocks: SectorBlock[] = [],
  forecastOptions?: ReportForecastOptions
) {
  const csvCell = (value: unknown): string => {
    let text = value === undefined || value === null ? '' : String(value);
    if (!/^===/.test(text) && /^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
  };

  const metadataRows = [
    ['=== Disk Bad Sector Scanner 디스크 표면 무결성 진단 보고서 ==='],
    ['보고서 ID (Report ID)', record.id],
    ['검사 일시 (Scan Date)', record.date],
    ['드라이브 모델 (Drive Model)', record.driveModel],
    ['시리얼 번호 (Serial Number)', record.driveSerial],
    ['전체 용량 (Capacity)', `${record.driveCapacityGb} GB`],
    ['검사 모드 (Scan Mode)', record.scanMode === 'quick' ? '빠른 검사 (Quick Scan)' : '정밀 검사 (Full Scan)'],
    ['적용 검사 방식 (Method)', record.scanMethodName || '표준 다이렉트 I/O'],
    ['검사 소요 시간 (Duration)', `${Math.floor(record.durationSeconds / 60)}분 ${Math.floor(record.durationSeconds % 60)}초`],
    ['종합 건강 지수 (Health Score)', record.healthScore !== null ? `${record.healthScore}%` : 'N/A'],
    ['총 블록 수 (Total Blocks)', String(record.totalBlocks)],
    ['정상 블록 (<10ms)', String(record.goodCount)],
    ['일반 블록 (<50ms)', String(record.normalCount)],
    ['지연 블록 (<150ms)', String(record.slowCount)],
    ['위험 지연 블록 (<500ms)', String(record.criticalCount)],
    ['물리/논리 배드섹터 (Bad Sectors)', String(record.badCount)],
    ['평균 응답 지연 (Avg Latency)', `${record.avgLatencyMs} ms`],
    ['최대 응답 지연 (Max Latency)', `${record.maxLatencyMs} ms`],
    ['정밀 프로빙 깊이 (Precision)', record.precisionLevel === 'full_surface' ? '전면 100% 순차 (Full Sweep)' : (record.precisionLevel || 'multi_point')],
    ['실제 판독 커버리지 (Coverage)', `${(record.coveragePercent ?? 0).toFixed(2)}% (${(record.sectorsScannedCount ?? 0).toLocaleString()} / ${(record.targetSectorsCount ?? 0).toLocaleString()} 섹터)`],
    ['누적 서브 프로브 수 (Sub-Probes)', String(record.subProbesExecuted ?? record.totalBlocks)],
    ['확정 이상 / 일시 스파이크 / CRC 불일치', `${record.confirmedAnomalyCount ?? 0} / ${record.transientSpikeCount ?? 0} / ${record.crcMismatchCount ?? 0}`],
    ['최대 레이턴시 지터 (Max Jitter)', `${record.maxJitterMs ?? 0} ms`],
    ['진단 소견 및 권장 조치', record.recommendation],
    ['공식 배포자', 'AhBiYout (CISNet - https://www.cisnet.co.kr)'],
    []
  ];

  // S.M.A.R.T. Attributes Section
  const smartRows: string[][] = [];
  if (record.smartSnapshot && record.smartSnapshot.length > 0) {
    smartRows.push(['=== S.M.A.R.T. 하드웨어 텔레메트리 스냅샷 ===']);
    smartRows.push(['속성 ID', '속성명', '현재값', '최악값', '임계값', '원시값 (Raw)', '상태']);
    record.smartSnapshot.forEach(attr => {
      smartRows.push([
        String(attr.id),
        attr.name,
        String(attr.current),
        String(attr.worst),
        String(attr.threshold),
        String(attr.raw),
        attr.status.toUpperCase()
      ]);
    });
    smartRows.push([]);
  }

  // Defective Blocks Section
  const blockRows: string[][] = [
    ['=== 검출된 결함 및 배드섹터 목록 ==='],
    ['순번 (No)', '블록 ID (Block ID)', '시작 LBA (Start LBA)', '종료 LBA (End LBA)', '드릴다운 LBA (Pinpoint LBA)', '상태 (Status)', '응답 지연 (Latency ms)', '지터 (Jitter ms)', '검증 판정 (Verdict)', '오류 코드 (Error Code)']
  ];

  if (badBlocks.length > 0) {
    badBlocks.forEach((b, idx) => {
      blockRows.push([
        String(idx + 1),
        String(b.id),
        String(b.lba),
        String(b.endLba),
        b.pinpointedLba !== undefined ? `${b.pinpointedLba}~${b.pinpointedEndLba ?? b.pinpointedLba}` : '-',
        b.status.toUpperCase(),
        String(b.responseTimeMs),
        typeof b.latencyJitterMs === 'number' ? String(b.latencyJitterMs) : '-',
        b.anomalyVerdict || '-',
        b.errorCode || 'N/A'
      ]);
    });
  } else {
    blockRows.push(['-', 'N/A', '-', '-', '-', '배드섹터 없음 (Healthy)', '-', '-', '-', '정상 (OK)']);
  }

  const forecast = buildForecastSummaryFromScanRecord(
    record,
    forecastOptions?.smartSnapshots,
    forecastOptions?.scanRecords,
    forecastOptions?.riskThresholds
  );
  const forecastRows: string[][] = [];
  if (forecast) {
    forecastRows.push(['=== 예측 고장 확률 분석 (Predictive Failure Forecast) ===']);
    forecastRows.push(['예측 모델', forecast.modelMode === 'hybrid_regression' ? 'OLS 회귀 + Weibull 혼합' : 'Weibull 기준선']);
    forecastRows.push(['위험 등급', formatForecastRiskKo(forecast.riskLevel)]);
    forecastRows.push(['관측 표본 수 / 기간', `${forecast.historyCount}건 / ${forecast.observationSpanDays.toFixed(1)}일`]);
    forecastRows.push(['현재 종합 고장 위험 (90일)', forecast.currentProbPct !== null ? `${forecast.currentProbPct.toFixed(2)}%` : 'N/A']);
    forecastRows.push(['예측 고장 확률 (30일 / 90일 / 365일)', `${forecast.forecast30dPct?.toFixed(2) ?? 'N/A'}% / ${forecast.forecast90dPct?.toFixed(2) ?? 'N/A'}% / ${forecast.forecast365dPct?.toFixed(2) ?? 'N/A'}%`]);
    forecastRows.push(['회귀 기울기 / R²', forecast.slopePctPerDay !== null ? `${forecast.slopePctPerDay >= 0 ? '+' : ''}${forecast.slopePctPerDay.toFixed(3)}%/일 / ${forecast.rSquared?.toFixed(3) ?? 'N/A'}` : 'N/A (Weibull 기준)']);
    forecastRows.push([`임계치 도달 예상 (${forecast.thresholds.warningPct}% 주의 / ${forecast.thresholds.criticalPct}% 위험)`, `${formatForecastEta(forecast.daysToWarning20)} / ${formatForecastEta(forecast.daysToCritical50)}`]);
    if (forecast.primaryDrivers.length > 0) {
      forecastRows.push(['주요 위험 요인', forecast.primaryDrivers.map(d => `${d.labelKo} (${d.valueText})`).join(', ')]);
    }
    forecastRows.push([]);
  }

  const diagnostics = buildReportDiagnosticsSummary(record, badBlocks, forecastOptions?.smartSnapshots);
  const diagnosticsRows: string[][] = [
    ['=== 마모도 수명 예측 (Wear TTF) 및 펌웨어 오류 요약 ==='],
    ['Wear TTF 상태', diagnostics.wear.riskTierLabelKo],
    ['Wear TTF 지표', diagnostics.wear.metricLabelKo],
    ['현재 마모도', diagnostics.wear.currentWearPct !== null ? `${diagnostics.wear.currentWearPct.toFixed(2)}%` : 'N/A'],
    [`예상 임계치 도달 (${diagnostics.wear.thresholdPct}%)`, diagnostics.wear.supported ? diagnostics.wear.projectedTtfLabelKo : (diagnostics.wear.reasonKo || '산출 불가')],
    ['회귀 기울기 / R²', diagnostics.wear.slopePerDay !== null ? `${diagnostics.wear.slopePerDay >= 0 ? '+' : ''}${diagnostics.wear.slopePerDay.toFixed(4)}%/일 / ${diagnostics.wear.rSquared?.toFixed(3) ?? 'N/A'}` : 'N/A'],
    ['펌웨어 로그 집계', `총 ${diagnostics.firmware.counts.total}건 (치명 ${diagnostics.firmware.counts.critical} / 오류 ${diagnostics.firmware.counts.error} / 주의 ${diagnostics.firmware.counts.warning} / 정보 ${diagnostics.firmware.counts.info} / LBA 매핑 ${diagnostics.firmware.counts.withLbaCount})`],
  ];
  if (diagnostics.firmware.topIssues.length > 0) {
    diagnosticsRows.push([
      '주요 펌웨어 오류 코드',
      diagnostics.firmware.topIssues.map(i => `${i.code}(${i.count}건): ${i.summary}`).join(' | ')
    ]);
  }
  diagnosticsRows.push([]);

  const csvContent = '\uFEFF' + [
    ...metadataRows.map(r => r.map(csvCell).join(',')),
    ...forecastRows.map(r => r.map(csvCell).join(',')),
    ...diagnosticsRows.map(r => r.map(csvCell).join(',')),
    ...smartRows.map(r => r.map(csvCell).join(',')),
    ...blockRows.map(r => r.map(csvCell).join(','))
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const safeSerial = record.driveSerial.replace(/[^a-zA-Z0-9_-]/g, '_');
  link.setAttribute('download', `DiskSentinel_Report_${safeSerial}_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * High-Resolution PDF Certificate Generator via HTML5 Canvas & jsPDF
 */
export async function exportPdfReport(
  record: SavedScanRecord,
  badBlocks: SectorBlock[] = [],
  forecastOptions?: ReportForecastOptions
): Promise<void> {
  const width = 1240;
  const height = 1754; // A4 aspect ratio @ 150 DPI
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // Top Accent Header
  const headerGrad = ctx.createLinearGradient(0, 0, width, 0);
  headerGrad.addColorStop(0, '#0F172A');
  headerGrad.addColorStop(1, '#1E3A8A');
  ctx.fillStyle = headerGrad;
  ctx.fillRect(0, 0, width, 140);

  // Decorative Top Line
  ctx.fillStyle = '#2563EB';
  ctx.fillRect(0, 0, width, 6);

  // Header Title
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 32px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif';
  ctx.fillText('Disk Bad Sector Scanner - 디스크 표면 정밀 진단 보고서', 50, 60);

  ctx.fillStyle = '#93C5FD';
  ctx.font = '600 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", monospace';
  ctx.fillText('STORAGE INTEGRITY & BAD SECTOR DIAGNOSTIC CERTIFICATE', 50, 90);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(`엔진: Disk Bad Sector Scanner ${PROJECT_INFO.version} Native Core | CISNet (AhBiYout)`, 50, 115);

  // Certificate ID badge in header
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.beginPath();
  ctx.roundRect(width - 330, 45, 280, 60, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.stroke();

  ctx.fillStyle = '#E2E8F0';
  ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
  ctx.fillText('REPORT ID', width - 315, 68);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
  const shortId = record.id.length > 25 ? record.id.substring(0, 25) + '...' : record.id;
  ctx.fillText(shortId, width - 315, 88);

  let currentY = 175;

  // --- Section 1: Hardware Specifications ---
  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('1. 하드웨어 기본 사양 및 검사 정보 (Hardware Specifications)', 50, currentY);
  currentY += 15;

  // 4 Specs Boxes
  const boxWidth = 270;
  const boxHeight = 72;
  const specs = [
    { label: '드라이브 모델 (Model)', val: record.driveModel },
    { label: '시리얼 번호 (Serial No)', val: record.driveSerial },
    { label: '전체 용량 (Capacity)', val: `${record.driveCapacityGb} GB` },
    { label: '검사 모드 / 알고리즘', val: `${record.scanMode === 'quick' ? '빠른 검사' : '정밀 검사'} / ${record.scanMethodName || '표준'}` },
  ];

  specs.forEach((item, i) => {
    const x = 50 + i * (boxWidth + 20);
    ctx.fillStyle = '#F8FAFC';
    ctx.beginPath();
    ctx.roundRect(x, currentY, boxWidth, boxHeight, 8);
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText(item.label, x + 16, currentY + 26);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 14px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", monospace';
    const textVal = item.val.length > 22 ? item.val.substring(0, 20) + '...' : item.val;
    ctx.fillText(textVal, x + 16, currentY + 52);
  });

  currentY += boxHeight + 35;

  // --- Section 2: Surface Integrity & Health Score ---
  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('2. 표면 무결성 진단 지수 및 섹터 통계 (Surface Health & Metrics)', 50, currentY);
  currentY += 15;

  // Big Card Container
  ctx.fillStyle = '#F8FAFC';
  ctx.beginPath();
  ctx.roundRect(50, currentY, 1140, 155, 10);
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.stroke();

  // Left: Health Score Box
  const score = record.healthScore;
  const scoreColor = score === null ? '#64748B' : score >= 80 ? '#10B981' : score >= 50 ? '#F59E0B' : '#EF4444';
  const scoreGrade = score === null ? 'UNAVAILABLE' : score >= 90 ? 'EXCELLENT' : score >= 75 ? 'GOOD' : score >= 50 ? 'WARNING' : 'CRITICAL';
  const scoreGradeKo = score === null ? '계측 불가' : score >= 75 ? '정상 / 양호' : score >= 50 ? '주의 요망' : '위험 (교체 권장)';

  ctx.fillStyle = scoreColor;
  ctx.beginPath();
  ctx.roundRect(75, currentY + 20, 210, 115, 10);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('종합 건강 지수', 95, currentY + 46);

  ctx.font = 'bold 44px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
  ctx.fillText(score !== null ? `${score}%` : 'N/A', 95, currentY + 92);

  ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`${scoreGrade} (${scoreGradeKo})`, 95, currentY + 118);

  // Right: 5 Sector Stat Cards
  const statBoxW = 155;
  const statBoxH = 115;
  const statStartX = 310;
  const sectorStats = [
    { label: '정상 (<10ms)', count: record.goodCount, color: '#10B981', bg: '#ECFDF5' },
    { label: '일반 (<50ms)', count: record.normalCount, color: '#3B82F6', bg: '#EFF6FF' },
    { label: '지연 (<150ms)', count: record.slowCount, color: '#F59E0B', bg: '#FFFBEB' },
    { label: '위험 (<500ms)', count: record.criticalCount, color: '#F97316', bg: '#FFF7ED' },
    { label: '배드섹터 (Error)', count: record.badCount, color: '#EF4444', bg: '#FEF2F2' },
  ];

  sectorStats.forEach((st, i) => {
    const sx = statStartX + i * (statBoxW + 15);
    ctx.fillStyle = st.bg;
    ctx.beginPath();
    ctx.roundRect(sx, currentY + 20, statBoxW, statBoxH, 8);
    ctx.fill();
    ctx.strokeStyle = st.color + '40';
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText(st.label, sx + 12, currentY + 45);

    ctx.fillStyle = st.color;
    ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
    ctx.fillText(`${st.count}`, sx + 12, currentY + 80);

    ctx.fillStyle = '#94A3B8';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const pct = record.totalBlocks > 0 ? ((st.count / record.totalBlocks) * 100).toFixed(1) : '0';
    ctx.fillText(`블록 (${pct}%)`, sx + 12, currentY + 105);
  });

  currentY += 155 + 35;

  // --- Section 3: Diagnostic Findings & Recommendations ---
  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('3. 종합 정밀 진단 소견 및 권장 조치 가이드 (Diagnostic Advice)', 50, currentY);
  currentY += 15;

  const recBoxBg = record.badCount > 0 ? '#FEF2F2' : record.slowCount > 10 ? '#FFFBEB' : '#F0FDF4';
  const recBoxBorder = record.badCount > 0 ? '#F87171' : record.slowCount > 10 ? '#FCD34D' : '#86EFAC';
  const recBoxText = record.badCount > 0 ? '#991B1B' : record.slowCount > 10 ? '#92400E' : '#166534';

  ctx.fillStyle = recBoxBg;
  ctx.beginPath();
  ctx.roundRect(50, currentY, 1140, 108, 8);
  ctx.fill();
  ctx.strokeStyle = recBoxBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = recBoxText;
  ctx.font = 'bold 14px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('【엔진 공식 진단 소견】', 70, currentY + 28);

  ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  const recLine1 = record.recommendation.length > 68 ? record.recommendation.slice(0, 68) : record.recommendation;
  const recLine2 = record.recommendation.length > 68 ? record.recommendation.slice(68) : '';
  ctx.fillText(recLine1, 70, currentY + 52, 1100);
  if (recLine2) {
    ctx.fillText(recLine2, 70, currentY + 72, 1100);
  }

  ctx.fillStyle = '#64748B';
  ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText(`검사 일시: ${record.date} | 총 소요 시간: ${Math.floor(record.durationSeconds / 60)}분 ${Math.floor(record.durationSeconds % 60)}초 | 평균 지연: ${record.avgLatencyMs}ms | 최대 지연: ${record.maxLatencyMs}ms`, 70, currentY + 95, 1100);

  currentY += 108 + 28;

  // --- Section 4: Defective Sectors Table ---
  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('4. 검출된 결함 및 배드섹터 상세 목록 (Defective Blocks List)', 50, currentY);
  currentY += 15;

  if (badBlocks.length === 0) {
    ctx.fillStyle = '#F8FAFC';
    ctx.beginPath();
    ctx.roundRect(50, currentY, 1140, 65, 8);
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.fillStyle = '#10B981';
    ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText('✓ 검사된 모든 섹터에서 물리적/논리적 배드섹터가 검출되지 않았습니다. (0 Bad Sectors - Healthy Surface)', 75, currentY + 40);
    currentY += 65 + 30;
  } else {
    // Table Header
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(50, currentY, 1140, 36);
    ctx.strokeStyle = '#CBD5E1';
    ctx.strokeRect(50, currentY, 1140, 36);

    ctx.fillStyle = '#475569';
    ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText('순번 (No)', 70, currentY + 23);
    ctx.fillText('블록 ID (Block ID)', 170, currentY + 23);
    ctx.fillText('시작 LBA 주소 (Start LBA)', 360, currentY + 23);
    ctx.fillText('상태 (Status)', 600, currentY + 23);
    ctx.fillText('응답 시간 (Latency)', 770, currentY + 23);
    ctx.fillText('에러 코드 / 하드웨어 상태', 940, currentY + 23);
    currentY += 36;

    // Display up to 7 rows
    const displayBlocks = badBlocks.slice(0, 7);
    displayBlocks.forEach((b, idx) => {
      ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC';
      ctx.fillRect(50, currentY, 1140, 32);
      ctx.strokeStyle = '#E2E8F0';
      ctx.strokeRect(50, currentY, 1140, 32);

      ctx.fillStyle = '#0F172A';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
      ctx.fillText(String(idx + 1), 70, currentY + 21);
      ctx.fillText(String(b.id), 170, currentY + 21);
      ctx.fillText(String(b.lba), 360, currentY + 21);

      ctx.fillStyle = b.status === 'bad' ? '#EF4444' : '#F97316';
      ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(b.status.toUpperCase(), 600, currentY + 21);

      ctx.fillStyle = '#475569';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
      ctx.fillText(`${b.responseTimeMs} ms`, 770, currentY + 21);
      ctx.fillText(b.errorCode || 'UNC (Uncorrectable Error)', 940, currentY + 21);

      currentY += 32;
    });

    if (badBlocks.length > 7) {
      ctx.fillStyle = '#64748B';
      ctx.font = 'italic 12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
      ctx.fillText(`* 총 ${badBlocks.length}개 결함 중 상위 7개 표시됨 (전체 상세 데이터는 함께 제공되는 CSV 파일에서 확인 가능합니다.)`, 55, currentY + 22);
      currentY += 30;
    } else {
      currentY += 15;
    }
  }

  // --- Section 5: S.M.A.R.T. Key Indicator Strip ---
  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('5. S.M.A.R.T. 핵심 하드웨어 텔레메트리 스냅샷 (Critical Attributes)', 50, currentY);
  currentY += 15;

  const smartGridW = 216;
  const smartGridH = 65;
  const smartItems = [
    { name: '재할당 섹터 (0x05)', val: record.smartSnapshot?.find(s => s.id === 5 || s.id === 0x05)?.raw ?? 'N/A' },
    { name: '보류 중 섹터 (0xC5)', val: record.smartSnapshot?.find(s => s.id === 197 || s.id === 0xC5)?.raw ?? 'N/A' },
    { name: '복구 불가 오류 (0xBB)', val: record.smartSnapshot?.find(s => s.id === 187 || s.id === 0xBB)?.raw ?? 'N/A' },
    { name: '총 사용 시간 (POH)', val: record.smartSnapshot?.find(s => s.id === 9 || s.id === 0x09)?.raw ?? 'N/A' },
    { name: '드라이브 온도 (0xC2)', val: record.smartSnapshot?.find(s => s.id === 194 || s.id === 0xC2 || s.id === 2)?.raw ?? 'N/A' },
  ];

  smartItems.forEach((it, i) => {
    const x = 50 + i * (smartGridW + 15);
    ctx.fillStyle = '#F8FAFC';
    ctx.beginPath();
    ctx.roundRect(x, currentY, smartGridW, smartGridH, 6);
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText(it.name, x + 12, currentY + 24);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 16px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
    ctx.fillText(String(it.val), x + 12, currentY + 48);
  });

  currentY += smartGridH + 30;

  // --- Section 6: Predictive Failure Probability Forecast ---
  const forecast = buildForecastSummaryFromScanRecord(
    record,
    forecastOptions?.smartSnapshots,
    forecastOptions?.scanRecords,
    forecastOptions?.riskThresholds
  );
  if (forecast && currentY + 185 < height - 95) {
    ctx.fillStyle = '#1E293B';
    ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText('6. 예측 고장 확률 및 회귀 추세 요약 (Predictive Failure Forecast)', 50, currentY);
    currentY += 14;

    const cardH = 148;
    const isHigh = forecast.riskLevel === 'critical' || forecast.riskLevel === 'elevated';
    ctx.fillStyle = isHigh ? '#FFF7ED' : '#F8FAFC';
    ctx.beginPath();
    ctx.roundRect(50, currentY, 1140, cardH, 8);
    ctx.fill();
    ctx.strokeStyle = isHigh ? '#FDBA74' : '#CBD5E1';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    const modeTitle =
      forecast.modelMode === 'hybrid_regression'
        ? `모델: OLS 회귀 + Weibull 혼합 (표본 ${forecast.historyCount}건 / 관측 ${forecast.observationSpanDays.toFixed(1)}일)`
        : `모델: Weibull 조건부 기준선 (단일/초기 관측 ${forecast.historyCount}건)`;
    ctx.fillText(modeTitle, 70, currentY + 26);

    const badgeColor =
      forecast.riskLevel === 'critical'
        ? '#DC2626'
        : forecast.riskLevel === 'elevated'
        ? '#EA580C'
        : forecast.riskLevel === 'watch'
        ? '#D97706'
        : '#059669';
    ctx.fillStyle = badgeColor;
    ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText(`위험 등급: ${formatForecastRiskKo(forecast.riskLevel)}`, 960, currentY + 26);

    const kpis = [
      { label: '현재 종합 위험 (90일)', val: forecast.currentProbPct !== null ? `${forecast.currentProbPct.toFixed(2)}%` : 'N/A' },
      { label: '30일 예측', val: forecast.forecast30dPct !== null ? `${forecast.forecast30dPct.toFixed(2)}%` : 'N/A' },
      { label: '90일 예측', val: forecast.forecast90dPct !== null ? `${forecast.forecast90dPct.toFixed(2)}%` : 'N/A' },
      { label: '365일 예측', val: forecast.forecast365dPct !== null ? `${forecast.forecast365dPct.toFixed(2)}%` : 'N/A' },
      {
        label: `임계치 도달 (${forecast.thresholds.warningPct}% / ${forecast.thresholds.criticalPct}%)`,
        val: `${formatForecastEta(forecast.daysToWarning20)} / ${formatForecastEta(forecast.daysToCritical50)}`
      }
    ];
    const kw = 208;
    kpis.forEach((k, idx) => {
      const kx = 70 + idx * (kw + 15);
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(kx, currentY + 42, kw, 62, 6);
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
      ctx.fillText(k.label, kx + 10, currentY + 64);

      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 14px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
      ctx.fillText(k.val, kx + 10, currentY + 89, kw - 16);
    });

    ctx.fillStyle = '#475569';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    const slopeInfo =
      forecast.slopePctPerDay !== null
        ? `기울기: ${forecast.slopePctPerDay >= 0 ? '+' : ''}${forecast.slopePctPerDay.toFixed(3)}%/일 · R²=${forecast.rSquared?.toFixed(3) ?? 'N/A'}`
        : '기울기: 회귀 추세선 산출 대기 (최소 1시간 간격 스냅샷 2건 필요)';
    const driverInfo =
      forecast.primaryDrivers.length > 0
        ? ` | 주요 인자: ${forecast.primaryDrivers.map(d => `${d.labelKo}(${d.valueText})`).join(', ')}`
        : '';
    ctx.fillText(slopeInfo + driverInfo, 70, currentY + 130, 1100);
    currentY += cardH + 26;
  }

  // --- Section 7: Wear-Level TTF Regression & Firmware Error Summary ---
  const diagnostics = buildReportDiagnosticsSummary(record, badBlocks, forecastOptions?.smartSnapshots);
  if (currentY + 185 < height - 92) {
    ctx.fillStyle = '#1E293B';
    ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText('7. 마모도 수명 예측(Wear TTF) 및 펌웨어 오류 요약', 50, currentY);
    currentY += 14;

    const panelW = 558;
    const panelH = 152;

    // Left panel: Wear TTF
    ctx.fillStyle = '#F8FAFC';
    ctx.beginPath();
    ctx.roundRect(50, currentY, panelW, panelH, 8);
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#0E7490';
    ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText(`Wear TTF 회귀 예측 (${diagnostics.wear.riskTierLabelKo})`, 68, currentY + 26);

    if (diagnostics.wear.supported) {
      const wearKpis = [
        { label: '현재 마모도', val: diagnostics.wear.currentWearPct !== null ? `${diagnostics.wear.currentWearPct.toFixed(1)}%` : 'N/A' },
        { label: `예상 도달 (${diagnostics.wear.thresholdPct}%)`, val: diagnostics.wear.projectedTtfLabelKo },
        { label: '기울기 (%/일)', val: diagnostics.wear.slopePerDay !== null ? `${diagnostics.wear.slopePerDay >= 0 ? '+' : ''}${diagnostics.wear.slopePerDay.toFixed(3)}` : '기준선' },
      ];
      wearKpis.forEach((wk, i) => {
        const kx = 68 + i * 176;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.roundRect(kx, currentY + 42, 166, 62, 6);
        ctx.fill();
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
        ctx.fillText(wk.label, kx + 10, currentY + 64);

        ctx.fillStyle = '#0F172A';
        ctx.font = 'bold 14px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
        ctx.fillText(wk.val, kx + 10, currentY + 88, 146);
      });

      ctx.fillStyle = '#475569';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
      const metaWear = `지표: ${diagnostics.wear.metricLabelKo} | 표본 ${diagnostics.wear.sampleCount}건${
        diagnostics.wear.rSquared !== null ? ` · R²=${diagnostics.wear.rSquared.toFixed(3)}` : ''
      }${diagnostics.wear.projectedFailureDateIso ? ` · 목표일 ${diagnostics.wear.projectedFailureDateIso.slice(0, 10)}` : ''}`;
      ctx.fillText(metaWear, 68, currentY + 130, panelW - 36);
    } else {
      ctx.fillStyle = '#475569';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
      ctx.fillText(diagnostics.wear.reasonKo || '마모도 기반 OLS 회귀 속성이 기록에 없습니다.', 68, currentY + 76, panelW - 36);
    }

    // Right panel: Firmware Error Summary
    const rightX = 50 + panelW + 24;
    ctx.fillStyle = '#F8FAFC';
    ctx.beginPath();
    ctx.roundRect(rightX, currentY, panelW, panelH, 8);
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#B45309';
    ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    ctx.fillText(`펌웨어 오류 요약 (총 ${diagnostics.firmware.counts.total}건 · 코드 ${diagnostics.firmware.counts.uniqueCodes}종)`, rightX + 18, currentY + 26);

    const fwCounts = [
      { label: '치명', val: String(diagnostics.firmware.counts.critical), color: diagnostics.firmware.counts.critical > 0 ? '#DC2626' : '#0F172A' },
      { label: '오류', val: String(diagnostics.firmware.counts.error), color: diagnostics.firmware.counts.error > 0 ? '#EA580C' : '#0F172A' },
      { label: '주의', val: String(diagnostics.firmware.counts.warning), color: diagnostics.firmware.counts.warning > 0 ? '#D97706' : '#0F172A' },
      { label: 'LBA 매핑', val: String(diagnostics.firmware.counts.withLbaCount), color: '#0F172A' },
    ];
    fwCounts.forEach((fc, i) => {
      const kx = rightX + 18 + i * 133;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(kx, currentY + 42, 123, 52, 6);
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
      ctx.fillText(fc.label, kx + 10, currentY + 60);

      ctx.fillStyle = fc.color;
      ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
      ctx.fillText(fc.val, kx + 10, currentY + 82, 103);
    });

    ctx.fillStyle = '#475569';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
    if (diagnostics.firmware.topIssues.length > 0) {
      const topText = diagnostics.firmware.topIssues
        .slice(0, 2)
        .map(it => `[${it.code}] ${it.summary} (${it.count}건)`)
        .join(' / ');
      ctx.fillText(`주요 오류: ${topText}`, rightX + 18, currentY + 124, panelW - 36);
    } else if (diagnostics.firmware.surfaceErrorCodes.length > 0) {
      const surfText = diagnostics.firmware.surfaceErrorCodes.map(c => `${c.code}(${c.count})`).join(', ');
      ctx.fillText(`표면 오류 코드: ${surfText}`, rightX + 18, currentY + 124, panelW - 36);
    } else {
      ctx.fillStyle = '#059669';
      ctx.fillText('검출된 펌웨어 경고/오류 항목이 없습니다.', rightX + 18, currentY + 124, panelW - 36);
    }
  }

  // --- Footer Seal & Certificate Notice ---
  const footerY = height - 85;
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(50, footerY);
  ctx.lineTo(width - 50, footerY);
  ctx.stroke();

  ctx.fillStyle = '#64748B';
  ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('공식 발급 엔진: Disk Bad Sector Scanner Native Core | 소속: CISNet (https://www.cisnet.co.kr) | 개발자: AhBiYout (GitHub: AhBiYout-all)', 50, footerY + 25);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif';
  ctx.fillText('본 보고서는 Windows Direct I/O 바이패스 하드웨어 텔레메트리 실측 기반으로 생성되었습니다. 공식 기술 블로그: https://ahbiyoutvibe.blogspot.com/', 50, footerY + 45);

  ctx.fillStyle = '#475569';
  ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", monospace';
  ctx.fillText('Page 1 of 1 (OFFICIAL DIAGNOSTIC CERTIFICATE)', width - 360, footerY + 35);

  // Export to jsPDF
  const imgData = canvas.toDataURL('image/png', 0.95);
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true
  });

  pdf.addImage(imgData, 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  const safeSerial = record.driveSerial.replace(/[^a-zA-Z0-9_-]/g, '_');
  pdf.save(`DiskSentinel_Diagnostic_Report_${safeSerial}_${Date.now()}.pdf`);
}

export function exportJsonReport(record: SavedScanRecord) {
  const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record, null, 2));
  const link = document.createElement('a');
  link.setAttribute('href', dataStr);
  const safeSerial = record.driveSerial.replace(/[^a-zA-Z0-9_-]/g, '_');
  link.setAttribute('download', `DiskScan_Diagnostic_${safeSerial}_${Date.now()}.json`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Generates a standalone printable HTML diagnostic certificate including the
 * predictive S.M.A.R.T. failure probability forecast summary.
 */
export function buildHtmlReportDocument(
  record: SavedScanRecord,
  badBlocks: SectorBlock[] = [],
  forecastOptions?: ReportForecastOptions
): string {
  const forecast = buildForecastSummaryFromScanRecord(
    record,
    forecastOptions?.smartSnapshots,
    forecastOptions?.scanRecords,
    forecastOptions?.riskThresholds
  );
  const isHealthy = record.badCount === 0;
  const forecastSection = forecast
    ? `<section class="card">
        <h2>예측 고장 확률 및 회귀 추세 요약 (Predictive Failure Forecast)</h2>
        <p class="meta">모델: ${
          forecast.modelMode === 'hybrid_regression'
            ? `OLS 회귀 + Weibull 혼합 (표본 ${forecast.historyCount}건 / 관측 ${forecast.observationSpanDays.toFixed(1)}일)`
            : `Weibull 조건부 기준선 (관측 ${forecast.historyCount}건)`
        } · 위험 등급: <strong>${escapeHtml(formatForecastRiskKo(forecast.riskLevel))}</strong></p>
        <div class="grid">
          <div class="kpi"><span>현재 위험 (90일)</span><strong>${forecast.currentProbPct !== null ? `${forecast.currentProbPct.toFixed(2)}%` : 'N/A'}</strong></div>
          <div class="kpi"><span>30일 예측</span><strong>${forecast.forecast30dPct !== null ? `${forecast.forecast30dPct.toFixed(2)}%` : 'N/A'}</strong></div>
          <div class="kpi"><span>90일 예측</span><strong>${forecast.forecast90dPct !== null ? `${forecast.forecast90dPct.toFixed(2)}%` : 'N/A'}</strong></div>
          <div class="kpi"><span>365일 예측</span><strong>${forecast.forecast365dPct !== null ? `${forecast.forecast365dPct.toFixed(2)}%` : 'N/A'}</strong></div>
          <div class="kpi"><span>임계치 도달 (${escapeHtml(forecast.thresholds.warningPct)}% / ${escapeHtml(forecast.thresholds.criticalPct)}%)</span><strong>${escapeHtml(formatForecastEta(forecast.daysToWarning20))} / ${escapeHtml(formatForecastEta(forecast.daysToCritical50))}</strong></div>
        </div>
        <p class="meta">${
          forecast.slopePctPerDay !== null
            ? `회귀 기울기: ${forecast.slopePctPerDay >= 0 ? '+' : ''}${forecast.slopePctPerDay.toFixed(3)}%/일 · R²=${forecast.rSquared?.toFixed(3) ?? 'N/A'}`
            : '회귀 추세선 산출 대기 (최소 1시간 간격 스냅샷 2건 필요)'
        }${
          forecast.primaryDrivers.length > 0
            ? ` · 주요 요인: ${forecast.primaryDrivers.map(d => escapeHtml(`${d.labelKo} (${d.valueText})`)).join(', ')}`
            : ''
        }</p>
      </section>`
    : '';

  const diagnostics = buildReportDiagnosticsSummary(record, badBlocks, forecastOptions?.smartSnapshots);
  const wearSection = `<section class="card">
    <h2>마모도 기반 수명 예측 (Wear TTF) 및 펌웨어 오류 요약</h2>
    <div class="split">
      <div>
        <p class="meta"><strong>Wear TTF</strong> · 상태: <strong>${escapeHtml(diagnostics.wear.riskTierLabelKo)}</strong> · 지표: ${escapeHtml(diagnostics.wear.metricLabelKo)}</p>
        ${
          diagnostics.wear.supported
            ? `<div class="grid">
                <div class="kpi"><span>현재 마모도</span><strong>${diagnostics.wear.currentWearPct !== null ? `${diagnostics.wear.currentWearPct.toFixed(1)}%` : 'N/A'}</strong></div>
                <div class="kpi"><span>예상 도달 (${escapeHtml(diagnostics.wear.thresholdPct)}%)</span><strong>${escapeHtml(diagnostics.wear.projectedTtfLabelKo)}</strong></div>
                <div class="kpi"><span>회귀 기울기</span><strong>${diagnostics.wear.slopePerDay !== null ? `${diagnostics.wear.slopePerDay >= 0 ? '+' : ''}${diagnostics.wear.slopePerDay.toFixed(3)}%/d` : '기준선'}</strong></div>
              </div>
              <p class="meta">표본 ${escapeHtml(diagnostics.wear.sampleCount)}건${diagnostics.wear.rSquared !== null ? ` · R²=${escapeHtml(diagnostics.wear.rSquared.toFixed(3))}` : ''}${diagnostics.wear.projectedFailureDateIso ? ` · 목표일 ${escapeHtml(diagnostics.wear.projectedFailureDateIso.slice(0, 10))}` : ''}</p>`
            : `<p class="meta">${escapeHtml(diagnostics.wear.reasonKo || '마모도 기반 OLS 회귀 산출을 위한 S.M.A.R.T. 마모 속성이 없습니다.')}</p>`
        }
      </div>
      <div>
        <p class="meta"><strong>펌웨어 오류 요약</strong> · 총 ${escapeHtml(diagnostics.firmware.counts.total)}건 · 코드 ${escapeHtml(diagnostics.firmware.counts.uniqueCodes)}종</p>
        <div class="grid">
          <div class="kpi"><span>치명</span><strong>${escapeHtml(diagnostics.firmware.counts.critical)}</strong></div>
          <div class="kpi"><span>오류</span><strong>${escapeHtml(diagnostics.firmware.counts.error)}</strong></div>
          <div class="kpi"><span>주의</span><strong>${escapeHtml(diagnostics.firmware.counts.warning)}</strong></div>
          <div class="kpi"><span>LBA 매핑</span><strong>${escapeHtml(diagnostics.firmware.counts.withLbaCount)}</strong></div>
        </div>
        ${
          diagnostics.firmware.topIssues.length > 0
            ? `<ul class="issue-list">${diagnostics.firmware.topIssues
                .slice(0, 4)
                .map(
                  it =>
                    `<li><code>${escapeHtml(it.code)}</code> ${escapeHtml(it.summary)} (${escapeHtml(it.count)}건${it.sampleLba !== null ? ` · #${escapeHtml(it.sampleLba.toLocaleString())}` : ''})</li>`
                )
                .join('')}</ul>`
            : diagnostics.firmware.surfaceErrorCodes.length > 0
            ? `<p class="meta">표면 오류 코드: ${diagnostics.firmware.surfaceErrorCodes.map(c => escapeHtml(`${c.code}(${c.count})`)).join(', ')}</p>`
            : '<p class="meta">검출된 펌웨어 경고/오류 항목이 없습니다.</p>'
        }
      </div>
    </div>
  </section>`;

  const badRows =
    badBlocks.length > 0
      ? badBlocks
          .slice(0, 100)
          .map(
            (b, i) => `<tr><td>${i + 1}</td><td>#${escapeHtml(b.lba.toLocaleString())}</td><td>${escapeHtml(b.status.toUpperCase())}</td><td>${escapeHtml(b.responseTimeMs)} ms</td><td>${escapeHtml(b.errorCode || 'UNC')}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5">검출된 배드섹터가 없습니다.</td></tr>';

  const smartRows =
    record.smartSnapshot && record.smartSnapshot.length > 0
      ? `<section class="card"><h2>S.M.A.R.T. 스냅샷</h2><table><thead><tr><th>ID</th><th>속성명</th><th>현재</th><th>임계치</th><th>Raw</th><th>상태</th></tr></thead><tbody>${record.smartSnapshot
          .map(
            s => `<tr><td>${escapeHtml(s.id)}</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.current)}</td><td>${escapeHtml(s.threshold)}</td><td>${escapeHtml(s.raw)}</td><td>${escapeHtml(s.status.toUpperCase())}</td></tr>`
          )
          .join('')}</tbody></table></section>`
      : '';

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<title>Disk Bad Sector Scanner Report - ${escapeHtml(record.driveModel)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans KR", sans-serif; color: #0f172a; margin: 24px; line-height: 1.5; }
  header { border-bottom: 2px solid #1e3a8a; padding-bottom: 12px; margin-bottom: 18px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  h2 { margin: 0 0 8px; font-size: 14px; color: #1e293b; }
  .meta { font-size: 12px; color: #475569; margin: 4px 0; }
  .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 14px; margin-bottom: 14px; background: #f8fafc; }
  .status { font-weight: 700; color: ${isHealthy ? '#047857' : '#b91c1c'}; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 8px 0; }
  .kpi { background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px 10px; }
  .kpi span { display: block; font-size: 11px; color: #64748b; }
  .kpi strong { font-family: monospace; font-size: 14px; }
  .split { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  .issue-list { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: #334155; }
  .issue-list li { margin: 2px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; background: #fff; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #e2e8f0; }
  footer { font-size: 11px; color: #64748b; border-top: 1px solid #cbd5e1; padding-top: 10px; margin-top: 18px; }
</style>
</head>
<body>
  <header>
    <h1>Disk Bad Sector Scanner 진단 보고서 (${escapeHtml(PROJECT_INFO.version)})</h1>
    <div class="meta">ID: ${escapeHtml(record.id)} · 일시: ${escapeHtml(record.date)} · 모델: ${escapeHtml(record.driveModel)} · S/N: ${escapeHtml(record.driveSerial)}</div>
  </header>
  <section class="card">
    <h2>판정 요약</h2>
    <p class="status">${isHealthy ? 'PASS - 배드섹터 0개' : `FAIL - 배드섹터 ${escapeHtml(record.badCount)}개`} · 건강도: ${record.healthScore !== null ? `${escapeHtml(record.healthScore)}%` : 'N/A'}</p>
    <p class="meta">${escapeHtml(record.recommendation)}</p>
    <div class="grid">
      <div class="kpi"><span>정상 (&lt;10ms)</span><strong>${escapeHtml(record.goodCount)}</strong></div>
      <div class="kpi"><span>일반 (&lt;50ms)</span><strong>${escapeHtml(record.normalCount)}</strong></div>
      <div class="kpi"><span>지연 (&lt;150ms)</span><strong>${escapeHtml(record.slowCount)}</strong></div>
      <div class="kpi"><span>위험 (&lt;500ms)</span><strong>${escapeHtml(record.criticalCount)}</strong></div>
      <div class="kpi"><span>배드섹터</span><strong>${escapeHtml(record.badCount)}</strong></div>
    </div>
  </section>
  ${forecastSection}
  ${wearSection}
  <section class="card">
    <h2>검출된 결함 목록</h2>
    <table><thead><tr><th>No.</th><th>LBA</th><th>상태</th><th>지연</th><th>코드</th></tr></thead><tbody>${badRows}</tbody></table>
  </section>
  ${smartRows}
  <footer>Disk Bad Sector Scanner ${escapeHtml(PROJECT_INFO.version)} · ATA SFF-8035i / NVMe Spec 2.0 · Apache 2.0</footer>
</body>
</html>`;
}

export function exportHtmlReport(
  record: SavedScanRecord,
  badBlocks: SectorBlock[] = [],
  forecastOptions?: ReportForecastOptions
): void {
  const html = buildHtmlReportDocument(record, badBlocks, forecastOptions);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const safeSerial = record.driveSerial.replace(/[^a-zA-Z0-9_-]/g, '_');
  link.setAttribute('download', `DiskSentinel_Diagnostic_Report_${safeSerial}_${Date.now()}.html`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * OpenTelemetry (OTel) 2026 Standard & Prometheus metric exporter
 */
export function exportOtelMetricsReport(record: SavedScanRecord) {
  const sanitize = (str: string) => str.replace(/[^a-zA-Z0-9_-]/g, '_');
  const driveLabel = `device="${sanitize(record.driveModel)}",serial="${sanitize(record.driveSerial)}"`;

  const lines = [
    ...(record.healthScore !== null
      ? [
          '# HELP storage_device_health_score Overall health score of the storage device (0-100)',
          '# TYPE storage_device_health_score gauge',
          `storage_device_health_score{${driveLabel}} ${record.healthScore}`,
          ''
        ]
      : []),
    '# HELP storage_device_bad_sectors_total Total count of physical bad sectors detected',
    '# TYPE storage_device_bad_sectors_total counter',
    `storage_device_bad_sectors_total{${driveLabel}} ${record.badCount}`,
    '',
    '# HELP storage_device_critical_latency_sectors_total Sectors with response time > 500ms',
    '# TYPE storage_device_critical_latency_sectors_total counter',
    `storage_device_critical_latency_sectors_total{${driveLabel}} ${record.criticalCount}`,
    '',
    '# HELP storage_device_slow_sectors_total Sectors with response time between 150ms and 500ms',
    '# TYPE storage_device_slow_sectors_total counter',
    `storage_device_slow_sectors_total{${driveLabel}} ${record.slowCount}`,
    '',
    '# HELP storage_device_avg_latency_ms Average read response latency across surface in milliseconds',
    '# TYPE storage_device_avg_latency_ms gauge',
    `storage_device_avg_latency_ms{${driveLabel}} ${record.avgLatencyMs}`,
    '',
    '# HELP storage_device_max_latency_ms Maximum single block latency in milliseconds',
    '# TYPE storage_device_max_latency_ms gauge',
    `storage_device_max_latency_ms{${driveLabel}} ${record.maxLatencyMs}`,
    ''
  ];

  // Append SMART attributes in OTel metric format
  if (record.smartSnapshot && record.smartSnapshot.length > 0) {
    lines.push(
      '# HELP storage_smart_attribute_value Current normalized SMART attribute value',
      '# TYPE storage_smart_attribute_value gauge'
    );
    record.smartSnapshot.forEach(attr => {
      const attrName = sanitize(attr.name.split(' ')[0]);
      lines.push(`storage_smart_attribute_value{${driveLabel},id="${attr.id}",name="${attrName}"} ${attr.current}`);
    });
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `OTel_Prometheus_Metrics_${sanitize(record.driveSerial)}_${Date.now()}.prom`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
