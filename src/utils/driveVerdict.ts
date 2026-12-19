import { AppLocale, DiskDrive, ScanTelemetry } from '../types';
import {
  DriveLifespanPrediction,
  formatPredictedLifespanSummary,
  summarizeDriveLifespanPrediction
} from './predictiveAnalyticsBridge';

export type DriveVerdictSeverity = 'critical' | 'warning' | 'healthy' | 'scanning' | 'ready';

export type DriveVerdictActionId =
  | 'start_quick_scan'
  | 'start_full_scan'
  | 'open_recovery_wizard'
  | 'open_remap'
  | 'open_report'
  | 'open_health'
  | 'pause_scan'
  | 'resume_scan';

export interface DriveVerdictAction {
  id: DriveVerdictActionId;
  label: string;
}

export interface DriveActionVerdict {
  severity: DriveVerdictSeverity;
  statusTag: string;
  headline: string;
  summary: string;
  lifespanLabel: string;
  reasons: string[];
  nextSteps: string[];
  primaryAction: DriveVerdictAction | null;
  secondaryAction: DriveVerdictAction | null;
}

export interface EvaluateDriveVerdictInput {
  drive?: DiskDrive | null;
  telemetry: Pick<
    ScanTelemetry,
    | 'status'
    | 'badCount'
    | 'criticalCount'
    | 'slowCount'
    | 'scannedPercentage'
    | 'crcMismatchCount'
  >;
  calculatedHealth: number | null;
  temperatureC: number | null;
  lifespanSummary?: DriveLifespanPrediction | null;
  locale?: AppLocale;
}

export function evaluateDriveActionVerdict(input: EvaluateDriveVerdictInput): DriveActionVerdict {
  const {
    drive,
    telemetry,
    calculatedHealth,
    temperatureC,
    locale = 'ko'
  } = input;
  const en = locale === 'en';

  if (!drive) {
    return {
      severity: 'ready',
      statusTag: en ? 'STANDBY' : '대기 중',
      headline: en ? 'Select a drive or mount an image to check' : '검사할 디스크나 이미지 파일을 먼저 선택하세요',
      summary: en
        ? 'Connect a physical drive or load a disk image file to view health status and next steps.'
        : '물리 디스크를 연결하거나 복구할 이미지 파일을 열면 상태 진단과 권장 조치를 바로 안내해 드립니다.',
      lifespanLabel: 'N/A',
      reasons: [],
      nextSteps: [
        en ? 'Select a drive from the top bar or click Mount Image.' : '상단 드롭다운에서 디스크를 선택하거나 이미지 파일을 마운트하세요.',
        en ? 'Run Quick Scan first for a fast 1-minute health check.' : '처음 점검할 때는 빠른 검사로 1분 안에 전체 이상 유무를 확인하세요.'
      ],
      primaryAction: null,
      secondaryAction: null
    };
  }

  const lifespan =
    input.lifespanSummary !== undefined
      ? input.lifespanSummary
      : summarizeDriveLifespanPrediction(drive);
  const lifespanLabel = lifespan?.estimatedRulDays !== null && lifespan?.estimatedRulDays !== undefined
    ? formatPredictedLifespanSummary(lifespan.estimatedRulDays, locale)
    : lifespan?.tbwRemainingYears !== null && lifespan?.tbwRemainingYears !== undefined
    ? en
      ? `~${lifespan.tbwRemainingYears.toFixed(1)}y TBW`
      : `약 ${lifespan.tbwRemainingYears.toFixed(1)}년 (TBW)`
    : 'N/A';

  const badCount = Math.max(0, telemetry.badCount || 0);
  const crcCount = Math.max(0, telemetry.crcMismatchCount || 0);
  const slowOrCrit = Math.max(0, (telemetry.slowCount || 0) + (telemetry.criticalCount || 0));
  const critCount = Math.max(0, telemetry.criticalCount || 0);
  const health = calculatedHealth;
  const temp = typeof temperatureC === 'number' && Number.isFinite(temperatureC) ? temperatureC : null;
  const isOverheat = temp !== null && temp >= 60;
  const shortRul =
    lifespan?.estimatedRulDays !== null &&
    lifespan?.estimatedRulDays !== undefined &&
    lifespan.estimatedRulDays <= 180;
  const criticalRul =
    (lifespan?.riskGradeCode ?? 0) >= 4 ||
    (lifespan?.estimatedRulDays !== null &&
      lifespan?.estimatedRulDays !== undefined &&
      lifespan.estimatedRulDays <= 45);
  const highWear =
    typeof lifespan?.percentageUsed === 'number' && lifespan.percentageUsed >= 90;

  const reasons: string[] = [];
  if (badCount > 0) {
    reasons.push(
      en
        ? `${badCount} unreadable bad sector(s) detected on disk surface.`
        : `표면 검사에서 읽을 수 없는 불량 구역(배드섹터) ${badCount.toLocaleString()}개가 발견되었습니다.`
    );
  }
  if (crcCount > 0) {
    reasons.push(
      en
        ? `${crcCount} sector(s) returned inconsistent data on repeated reads (silent corruption).`
        : `같은 위치를 두 번 읽었을 때 값이 달라지는 데이터 변조가 ${crcCount.toLocaleString()}곳에서 감지되었습니다.`
    );
  }
  if (health !== null && health < 50) {
    reasons.push(
      en
        ? `Hardware health score dropped to ${health}% (critical threshold).`
        : `장치 건강도가 ${health}%까지 낮아져 교체 또는 즉시 백업이 필요한 수준입니다.`
    );
  } else if (health !== null && health < 80) {
    reasons.push(
      en
        ? `Hardware health score is ${health}% (early wear or minor warning counters).`
        : `장치 건강도가 ${health}%로 초기 마모 또는 주의 항목이 확인됩니다.`
    );
  }
  if (isOverheat && temp !== null) {
    reasons.push(
      en
        ? `Drive temperature reached ${temp.toFixed(1)}°C (above 60°C safe limit).`
        : `디스크 온도가 ${temp.toFixed(1)}°C로 안전 권장 기준(60°C)을 초과했습니다.`
    );
  }
  if (criticalRul) {
    reasons.push(
      en
        ? `Estimated remaining lifespan is critically short (${lifespanLabel}).`
        : `예측 잔여 수명이 매우 짧아(${lifespanLabel}) 갑작스러운 고장 위험이 높습니다.`
    );
  } else if (shortRul || (lifespan?.riskGradeCode ?? 0) >= 3) {
    reasons.push(
      en
        ? `Predicted lifespan warning (${lifespanLabel}) based on S.M.A.R.T. wear history.`
        : `S.M.A.R.T. 마모 이력 기준 예측 수명 주의(${lifespanLabel}) 단계입니다.`
    );
  }
  if (highWear && lifespan?.percentageUsed !== null && lifespan?.percentageUsed !== undefined) {
    reasons.push(
      en
        ? `Flash endurance usage reached ${lifespan.percentageUsed}%.`
        : `SSD 플래시 수명 사용률이 ${lifespan.percentageUsed}%에 도달했습니다.`
    );
  }
  if (critCount >= 3 || slowOrCrit >= 10) {
    reasons.push(
      en
        ? `${slowOrCrit} sectors responded noticeably slower than normal latency.`
        : `응답이 느리거나 지연된 구역이 ${slowOrCrit.toLocaleString()}곳 확인되었습니다.`
    );
  }

  // 1. Live scanning or paused state
  if (telemetry.status === 'scanning' || telemetry.status === 'paused') {
    const isPaused = telemetry.status === 'paused';
    const pct = Math.max(0, Math.min(100, telemetry.scannedPercentage || 0));
    const hasLiveIssue = badCount > 0 || crcCount > 0 || isOverheat;
    return {
      severity: hasLiveIssue ? (badCount > 0 || crcCount > 0 ? 'critical' : 'warning') : 'scanning',
      statusTag: isPaused ? (en ? 'PAUSED' : '일시 중지') : en ? 'SCANNING' : '검사 중',
      headline: hasLiveIssue
        ? en
          ? 'Issue spotted during scan — back up key files as soon as possible'
          : '검사 도중 이상 징후가 감지되었습니다 — 중요 파일 백업을 준비하세요'
        : isPaused
        ? en
          ? `Scan paused at ${pct.toFixed(1)}% — resume anytime`
          : `${pct.toFixed(1)}%에서 일시 중지됨 — 언제든 이어서 검사할 수 있습니다`
        : en
        ? `Checking disk surface (${pct.toFixed(1)}% complete)`
        : `디스크 상태를 차례대로 확인하고 있습니다 (${pct.toFixed(1)}% 진행)`,
      summary: isOverheat && temp !== null
        ? en
          ? `Temperature is ${temp.toFixed(1)}°C. Consider pausing briefly to let the drive cool.`
          : `현재 온도가 ${temp.toFixed(1)}°C로 높습니다. 잠시 일시 정지해 식힌 뒤 이어서 검사하면 더 안전합니다.`
        : en
        ? 'You can continue working while the scan checks for slow or unreadable sectors.'
        : '불량 구역이나 지연 응답이 있는지 확인 중입니다. 검사 중에도 복구·상태 탭을 확인할 수 있습니다.',
      lifespanLabel,
      reasons,
      nextSteps: [
        isPaused
          ? en
            ? 'Click Resume to continue from the current sector.'
            : '준비되면 계속 버튼을 눌러 중단된 위치부터 이어서 검사하세요.'
          : en
          ? 'Wait for completion or pause if drive temperature exceeds 60°C.'
          : '검사가 끝날 때까지 기다리거나, 온도가 60°C를 넘으면 잠시 쉬었다가 재개하세요.',
        badCount > 0
          ? en
            ? 'Do not write new files to this drive; run File Recovery first after stopping.'
            : '불량 구역이 추가 발견되고 있으니 새 파일 저장을 피하고 복구 마법사로 백업하세요.'
          : en
          ? 'Once complete, you will get a plain-language verdict and next-step buttons.'
          : '검사가 끝나면 상태 판정과 바로 실행할 수 있는 다음 조치를 안내해 드립니다.'
      ],
      primaryAction: isPaused
        ? { id: 'resume_scan', label: en ? 'Resume Scan' : '검사 계속하기' }
        : { id: 'pause_scan', label: en ? 'Pause Scan' : '잠시 일시 정지' },
      secondaryAction:
        badCount > 0
          ? { id: 'open_recovery_wizard', label: en ? 'Back Up / Recover Files' : '중요 파일 복구·백업' }
          : null
    };
  }

  // 2. Critical condition (Bad sectors, silent CRC corruption, very low health, or critical RUL)
  const isCritical =
    badCount > 0 ||
    crcCount > 0 ||
    (health !== null && health < 50) ||
    criticalRul;

  if (isCritical) {
    return {
      severity: 'critical',
      statusTag: en ? 'ACTION REQUIRED' : '즉시 조치 필요',
      headline: en
        ? 'Back up important files to another drive right away'
        : '데이터 손실 위험 — 지금 바로 다른 드라이브로 중요 파일을 백업하세요',
      summary:
        reasons[0] ||
        (en
          ? 'Critical hardware degradation was detected on this storage device.'
          : '저장장치에서 심각한 손상 또는 수명 임계 징후가 확인되었습니다.'),
      lifespanLabel,
      reasons,
      nextSteps: [
        en
          ? '1. Copy photos, documents, and essential data to a separate healthy drive first.'
          : '1단계: 새 파일을 저장하지 말고 사진·문서 등 중요 파일부터 다른 정상 드라이브에 백업하세요.',
        en
          ? '2. Use the Recovery Wizard if normal Windows Explorer copying fails or hangs.'
          : '2단계: 일반 복사가 멈추거나 파일이 사라졌다면 아래 파일 복구 마법사로 안전하게 추출하세요.',
        badCount > 0
          ? en
            ? '3. After backing up data, isolate/remap bad sectors or plan drive replacement.'
            : '3단계: 백업을 마친 뒤 불량 구역 격리(리맵)를 시도하거나 교체를 진행하세요.'
          : en
          ? '3. Replace the failing drive before continuing everyday OS workloads.'
          : '3단계: 중요 데이터를 옮긴 뒤에는 가급적 빠른 시일 내 저장장치를 교체하시기 바랍니다.'
      ],
      primaryAction: {
        id: 'open_recovery_wizard',
        label: en ? 'Open File Recovery Wizard' : '파일 복구·백업 마법사 열기'
      },
      secondaryAction:
        badCount > 0
          ? { id: 'open_remap', label: en ? 'Isolate Bad Sectors' : '불량 구역 수복/격리' }
          : { id: 'open_report', label: en ? 'View Diagnostic Report' : '진단 보고서 보기' }
    };
  }

  // 3. Warning / Caution (Overheat, slow clusters, moderate health drop, or short predicted lifespan)
  const isWarning =
    isOverheat ||
    (health !== null && health < 80) ||
    critCount >= 3 ||
    slowOrCrit >= 10 ||
    shortRul ||
    (lifespan?.riskGradeCode ?? 0) >= 3 ||
    highWear;

  if (isWarning) {
    return {
      severity: 'warning',
      statusTag: en ? 'BACKUP ADVISED' : '주의 · 백업 권장',
      headline: isOverheat
        ? en
          ? 'Drive is running hot — cool down before heavy scanning'
          : '디스크 발열이 높습니다 — 쿨링 확인 후 백업·점검을 권장합니다'
        : en
        ? 'Early aging or wear detected — schedule a backup and full check'
        : '초기 노화·수명 주의 신호가 있습니다 — 정기 백업을 권장합니다',
      summary:
        reasons[0] ||
        (en
          ? 'Drive is still usable, but wear or latency metrics suggest preparing a backup.'
          : '당장 사용 불가능한 상태는 아니지만, 수명·지연 지표상 중요 자료 백업을 권장합니다.'),
      lifespanLabel,
      reasons,
      nextSteps: [
        en
          ? '1. Keep recent backups of irreplaceable files on another drive or cloud.'
          : '1단계: 중요한 업무 파일·사진은 다른 디스크나 클라우드에 여분 사본을 유지하세요.',
        isOverheat
          ? en
            ? '2. Improve PC airflow or USB hub ventilation so temperature stays below 55°C.'
            : '2단계: 본체 통풍이나 외장 케이스 발열을 낮춰 온도가 55°C 이하로 유지되게 해주세요.'
          : en
          ? '2. Run a Full Scan to verify whether slow areas turn into unreadable sectors.'
          : '2단계: 시간이 있을 때 전체 정밀 검사로 느린 구역이 배드섹터로 악화되지 않았는지 확인하세요.',
        en
          ? '3. Check S.M.A.R.T. & Predicted Lifespan details to plan timely replacement.'
          : '3단계: 건강도 탭에서 예상 수명 변화 추이를 확인하며 교체 시기를 미리 잡아 두세요.'
      ],
      primaryAction:
        telemetry.status === 'completed'
          ? { id: 'open_health', label: en ? 'Review Health & Lifespan' : '건강도·예측 수명 확인' }
          : { id: 'start_full_scan', label: en ? 'Run Full Surface Check' : '전체 정밀 검사 실행' },
      secondaryAction: {
        id: 'open_recovery_wizard',
        label: en ? 'Recover / Back Up Files' : '파일 복구·백업 열기'
      }
    };
  }

  // 4. Clean completed scan
  if (telemetry.status === 'completed') {
    return {
      severity: 'healthy',
      statusTag: en ? 'ALL CLEAR' : '정상 · 이상 없음',
      headline: en
        ? 'Drive passed surface scan with zero bad sectors'
        : '검사 결과 이상 없음 — 안심하고 사용하셔도 됩니다',
      summary:
        lifespanLabel !== 'N/A'
          ? en
            ? `All tested areas responded cleanly. Estimated remaining lifespan: ${lifespanLabel}.`
            : `검사한 모든 구역이 정상 응답했습니다. 현재 장치 기준 예상 잔여 수명은 ${lifespanLabel}입니다.`
          : en
          ? 'All tested sectors responded within healthy latency limits.'
          : '검사한 모든 구역이 정상 응답 속도 범위 안에서 통과했습니다.',
      lifespanLabel,
      reasons: [],
      nextSteps: [
        en
          ? '1. Save or export a diagnostic report if you want a timestamped baseline.'
          : '1단계: 필요하면 진단 보고서 버튼으로 오늘 점검 결과를 기록으로 보관하세요.',
        en
          ? '2. Looking for accidentally deleted files? Open the Recovery Wizard anytime.'
          : '2단계: 실수로 지운 파일이나 사진이 있다면 파일 복구 마법사에서 바로 찾아볼 수 있습니다.'
      ],
      primaryAction: { id: 'open_report', label: en ? 'Save / View Report' : '진단 보고서 보기' },
      secondaryAction: {
        id: 'open_recovery_wizard',
        label: en ? 'Find Deleted Files' : '삭제된 파일 찾기'
      }
    };
  }

  // 5. Initial idle ready state
  return {
    severity: 'ready',
    statusTag: en ? 'READY TO CHECK' : '검사 준비됨',
    headline: en
      ? 'Start with a 1-minute Quick Scan to check drive health'
      : '먼저 1분 빠른 검사로 디스크 이상 여부를 확인해 보세요',
    summary:
      lifespanLabel !== 'N/A'
        ? en
          ? `Hardware telemetry looks normal (Est. lifespan: ${lifespanLabel}). Run Quick Scan to verify the disk surface.`
          : `현재 센서·S.M.A.R.T. 상태는 양호합니다 (예상 수명 ${lifespanLabel}). 빠른 검사로 실제 표면 오류까지 확인해 보세요.`
        : en
        ? 'Run a non-destructive Quick Scan first, or jump straight to File Recovery if you lost files.'
        : '데이터를 건드리지 않는 빠른 검사로 상태를 확인하거나, 지워진 파일이 있다면 바로 복구를 시작할 수 있습니다.',
    lifespanLabel,
    reasons: [],
    nextSteps: [
      en
        ? '1. Quick Scan samples key areas in ~1 minute without modifying any files.'
        : '1단계: 빠른 검사는 데이터를 전혀 건드리지 않고 약 1분 안에 주요 구역 이상을 점검합니다.',
      en
        ? '2. Use Full Scan only if you suspect hidden errors or slowdowns.'
        : '2단계: 컴퓨터가 유독 느리거나 파일 복사 오류가 났다면 전체 검사로 끝까지 확인하세요.'
    ],
    primaryAction: { id: 'start_quick_scan', label: en ? 'Run Quick Check' : '빠른 건강 검사 시작' },
    secondaryAction: {
      id: 'open_recovery_wizard',
      label: en ? 'Recover Lost Files' : '삭제/손실 파일 복구'
    }
  };
}
