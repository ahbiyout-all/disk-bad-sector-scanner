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

interface LbaInterval {
  startLba: number;
  endLba: number;
}

let repairedDemoRanges: LbaInterval[] = [];

function mergeIntervals(intervals: LbaInterval[]): LbaInterval[] {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a.startLba - b.startLba);
  const merged: LbaInterval[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.startLba <= last.endLba + 1) {
      last.endLba = Math.max(last.endLba, cur.endLba);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function subtractIntervals(base: LbaInterval, removals: readonly LbaInterval[]): LbaInterval[] {
  let remaining: LbaInterval[] = [base];
  for (const rem of removals) {
    const next: LbaInterval[] = [];
    for (const seg of remaining) {
      if (rem.endLba < seg.startLba || rem.startLba > seg.endLba) {
        next.push(seg);
      } else {
        if (seg.startLba < rem.startLba) {
          next.push({ startLba: seg.startLba, endLba: rem.startLba - 1 });
        }
        if (seg.endLba > rem.endLba) {
          next.push({ startLba: rem.endLba + 1, endLba: seg.endLba });
        }
      }
    }
    remaining = next;
    if (remaining.length === 0) break;
  }
  return remaining;
}

export function isBadSectorDemoDriveId(driveId?: string | null): boolean {
  return driveId === BAD_SECTOR_DEMO_DRIVE_ID;
}

/**
 * Records a simulated repair over [startLba, endLba] exclusively for
 * BAD_SECTOR_DEMO_DRIVE_ID so subsequent Verify Only checks and rescans pass.
 */
export function markDemoSectorRangeRepaired(
  driveId: string | undefined | null,
  startLba: number,
  endLba: number
): void {
  if (!isBadSectorDemoDriveId(driveId)) return;
  if (!Number.isFinite(startLba) || !Number.isFinite(endLba)) return;
  const lo = Math.max(0, Math.floor(Math.min(startLba, endLba)));
  const hi = Math.max(lo, Math.floor(Math.max(startLba, endLba)));
  repairedDemoRanges = mergeIntervals([...repairedDemoRanges, { startLba: lo, endLba: hi }]);
}

/**
 * Clears simulated repair history when mounting a fresh demo volume.
 */
export function resetDemoRepairedRanges(): void {
  repairedDemoRanges = [];
}

/**
 * Returns the highest-severity simulated fault overlapping [startLba, endLba]
 * ONLY when driveId strictly matches BAD_SECTOR_DEMO_DRIVE_ID.
 * Excludes sub-ranges already repaired via markDemoSectorRangeRepaired.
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
  const activeSegments =
    repairedDemoRanges.length > 0
      ? subtractIntervals({ startLba: lo, endLba: hi }, repairedDemoRanges)
      : [{ startLba: lo, endLba: hi }];
  if (activeSegments.length === 0) {
    return null;
  }
  let worst: DemoFaultZone | null = null;
  for (const zone of BAD_SECTOR_DEMO_FAULT_ZONES) {
    const overlapsActive = activeSegments.some(
      seg => zone.startLba <= seg.endLba && zone.endLba >= seg.startLba
    );
    if (overlapsActive) {
      if (!worst || SEVERITY_RANK[zone.status] > SEVERITY_RANK[worst.status]) {
        worst = zone;
      }
    }
  }
  return worst;
}

export interface DemoFaultSummary {
  driveId: string;
  fileName: string;
  primaryBadLba: number;
  zones: readonly DemoFaultZone[];
  disclaimerKo: string;
  disclaimerEn: string;
}

/**
 * Returns the start LBA of the first deterministic bad-sector cluster in the
 * browser demo volume so UI actions can jump straight to it in LbaFileTracerModal.
 */
export function getPrimaryDemoBadLba(): number {
  const firstBad = BAD_SECTOR_DEMO_FAULT_ZONES.find(zone => zone.status === 'bad');
  return firstBad ? firstBad.startLba : BAD_SECTOR_DEMO_FAULT_ZONES[0].startLba;
}

/**
 * Returns the simulated fault zone containing a single target LBA strictly for
 * BAD_SECTOR_DEMO_DRIVE_ID. Returns null for all real drives and non-demo images.
 */
export function describeDemoFaultForLba(
  driveId: string | undefined | null,
  lba: number
): DemoFaultZone | null {
  if (!Number.isFinite(lba)) {
    return null;
  }
  const normalizedLba = Math.max(0, Math.floor(lba));
  return evaluateDemoSectorFault(driveId, normalizedLba, normalizedLba);
}

/**
 * Returns a complete read-only summary of all simulated fault zones for the
 * bad-sector demo volume, or null for every physical drive or user-mounted image.
 */
export function getDemoFaultSummary(
  driveId: string | undefined | null
): DemoFaultSummary | null {
  if (!isBadSectorDemoDriveId(driveId)) {
    return null;
  }
  return {
    driveId: BAD_SECTOR_DEMO_DRIVE_ID,
    fileName: BAD_SECTOR_DEMO_FILE_NAME,
    primaryBadLba: getPrimaryDemoBadLba(),
    zones: BAD_SECTOR_DEMO_FAULT_ZONES,
    disclaimerKo:
      '이 진단 결과의 지연·위험·배드섹터 구간은 8MB 체험용 데모 볼륨에 주입된 시뮬레이션 데이터이며, 실제 물리 저장장치 상태와 무관합니다.',
    disclaimerEn:
      'Slow, critical, and bad-sector zones shown here are deterministic simulated faults injected solely into the 8MB demo volume and do not reflect any physical storage hardware.'
  };
}

