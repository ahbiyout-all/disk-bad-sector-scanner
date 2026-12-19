/**
 * @file demoScanScenario.ts
 * @brief Deterministic bad-sector demo scan scenario exclusively for the
 *        browser Visual Simulator volume. Never alters physical drives or
 *        user-mounted local disk images.
 * @license Apache-2.0
 */

export const BAD_SECTOR_DEMO_DRIVE_ID = 'drive-browser-image-demo-bad-sectors-8mb';
export const BAD_SECTOR_DEMO_FILE_NAME = 'DiskSentinel_Demo_BadSectors_8MB.img';

export interface DemoFaultZone {
  id: string;
  startLba: number;
  endLba: number;
  status: 'slow' | 'critical' | 'bad';
  simulatedLatencyMs: number;
  errorCode?: string;
  labelKo: string;
  labelEn: string;
}

/**
 * Carefully distributed defect zones across the 16,384-sector (8 MiB) demo volume
 * so users immediately observe healthy blocks, wear delays, critical stalls,
 * and bad-sector clusters during a live surface scan.
 */
export const BAD_SECTOR_DEMO_FAULT_ZONES: readonly DemoFaultZone[] = [
  {
    id: 'demo-slow-zone-1',
    startLba: 3072,
    endLba: 3583,
    status: 'slow',
    simulatedLatencyMs: 92,
    errorCode: 'DEMO_SIMULATED_WEAR_DELAY',
    labelKo: '시뮬레이션 지연 구역 (마모 징후)',
    labelEn: 'Simulated slow read zone (wear pattern)'
  },
  {
    id: 'demo-critical-zone-1',
    startLba: 7168,
    endLba: 7679,
    status: 'critical',
    simulatedLatencyMs: 340,
    errorCode: 'DEMO_SIMULATED_RETRY_STALL',
    labelKo: '시뮬레이션 심각 지연 구역 (재시도 병목)',
    labelEn: 'Simulated critical stall zone (retry spike)'
  },
  {
    id: 'demo-bad-zone-1',
    startLba: 10752,
    endLba: 11263,
    status: 'bad',
    simulatedLatencyMs: -1,
    errorCode: 'UNC (DEMO_SIMULATED_BAD_SECTOR)',
    labelKo: '시뮬레이션 배드섹터 클러스터 #1',
    labelEn: 'Simulated bad sector cluster #1'
  },
  {
    id: 'demo-bad-zone-2',
    startLba: 13824,
    endLba: 14079,
    status: 'bad',
    simulatedLatencyMs: -1,
    errorCode: 'UNC (DEMO_SIMULATED_BAD_SECTOR)',
    labelKo: '시뮬레이션 배드섹터 클러스터 #2',
    labelEn: 'Simulated bad sector cluster #2'
  }
];

const SEVERITY_RANK: Record<'slow' | 'critical' | 'bad', number> = {
  slow: 1,
  critical: 2,
  bad: 3
};

export function isBadSectorDemoDriveId(driveId?: string | null): boolean {
  return driveId === BAD_SECTOR_DEMO_DRIVE_ID;
}

/**
 * Returns the highest-severity simulated fault overlapping [startLba, endLba]
 * ONLY when driveId strictly matches BAD_SECTOR_DEMO_DRIVE_ID.
 * Returns null for all physical drives and user-mounted local image files.
 */
export function evaluateDemoSectorFault(
  driveId: string | undefined | null,
  startLba: number,
  endLba: number
): DemoFaultZone | null {
  if (!isBadSectorDemoDriveId(driveId)) {
    return null;
  }
  const lo = Math.min(startLba, endLba);
  const hi = Math.max(startLba, endLba);
  let worst: DemoFaultZone | null = null;
  for (const zone of BAD_SECTOR_DEMO_FAULT_ZONES) {
    if (zone.startLba <= hi && zone.endLba >= lo) {
      if (!worst || SEVERITY_RANK[zone.status] > SEVERITY_RANK[worst.status]) {
        worst = zone;
      }
    }
  }
  return worst;
}
