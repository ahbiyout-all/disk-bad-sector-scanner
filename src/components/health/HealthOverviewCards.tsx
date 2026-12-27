import React from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Clock,
  Cpu,
  Disc,
  HardDrive,
  Thermometer,
  Usb,
  Zap
} from 'lucide-react';
import { DiskDrive, DriveSmartAttribute, ScanTelemetry } from '../../types';
import { formatHexAttributeId } from '../../utils/smartThresholds';
import { ResolvedSmartAttributeInfo } from '../../utils/smartAttributeCatalog';
import { calculateHardwareVitals } from '../../utils/hardwareTelemetry';

export interface ThresholdBreachSummaryItem {
  attr: DriveSmartAttribute;
  resolved: ResolvedSmartAttributeInfo;
  severity: 'none' | 'good' | 'warning' | 'critical';
  isFirmwareBreach: boolean;
  reason: string;
}

interface HealthOverviewCardsProps {
  drive: DiskDrive;
  telemetry: ScanTelemetry;
  calculatedHealth: number | null;
  vitals: ReturnType<typeof calculateHardwareVitals>;
  thresholdBreaches: ThresholdBreachSummaryItem[];
  hasFirmwareBreaches: boolean;
  hasCriticalBreaches: boolean;
  onOpenHardwareDetails?: () => void;
}

export const HealthOverviewCards: React.FC<HealthOverviewCardsProps> = ({
  drive,
  telemetry,
  calculatedHealth,
  vitals,
  thresholdBreaches,
  hasFirmwareBreaches,
  hasCriticalBreaches,
  onOpenHardwareDetails
}) => {
  const totalScanned =
    telemetry.goodCount +
    telemetry.normalCount +
    telemetry.slowCount +
    telemetry.criticalCount +
    telemetry.badCount;
  const denom = Math.max(1, totalScanned);
  const goodPct = ((telemetry.goodCount / denom) * 100).toFixed(1);
  const normalPct = ((telemetry.normalCount / denom) * 100).toFixed(1);
  const slowPct = ((telemetry.slowCount / denom) * 100).toFixed(1);
  const criticalPct = ((telemetry.criticalCount / denom) * 100).toFixed(1);
  const badPct = ((telemetry.badCount / denom) * 100).toFixed(1);

  let healthColor = 'text-slate-400 stroke-slate-400';
  let healthBg =
    'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300';
  let healthTitle = '센서 미제공 (N/A)';
  let healthDesc =
    '커널 S.M.A.R.T. 센서가 미감지 상태입니다. Tauri 데스크톱 환경에서 표면 검사를 실행하면 실제 I/O 응답 기반 건강도 지수가 산출됩니다.';

  if (calculatedHealth !== null) {
    healthColor = 'text-emerald-500 stroke-emerald-500';
    healthBg =
      'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300';
    healthTitle = '정상 (Good)';
    healthDesc = '디스크 물리적 표면 및 S.M.A.R.T. 건강 상태가 매우 양호합니다.';

    if (calculatedHealth < 50 || telemetry.badCount >= 5) {
      healthColor = 'text-red-500 stroke-red-500';
      healthBg =
        'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300';
      healthTitle = '백업 · 교체 권장 (Critical)';
      healthDesc =
        '다수의 불량 섹터 또는 손상이 감지되었습니다. 아직 읽기·복사는 가능하므로 먼저 중요 데이터를 백업한 뒤 교체를 권장합니다.';
    } else if (calculatedHealth < 80 || telemetry.badCount > 0 || telemetry.criticalCount > 0) {
      healthColor = 'text-amber-500 stroke-amber-500';
      healthBg =
        'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300';
      healthTitle = '주의 관찰 (Warning)';
      healthDesc =
        '불안정 섹터 또는 지연 블록이 감지되었습니다. 정상 사용은 가능하나 진행성 손상 여부를 면밀히 관찰하십시오.';
    }
  }

  const hasThresholdBreaches = thresholdBreaches.length > 0;
  const radius = 64;
  const circumference = 2 * Math.PI * radius;
  const gaugePercent = calculatedHealth !== null ? calculatedHealth : 0;
  const strokeDashoffset = circumference - (gaugePercent / 100) * circumference;

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
      {/* Overall Health Gauge Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 shadow-xs flex flex-col items-center justify-center text-center relative overflow-hidden">
        <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
          Overall Health Score
        </h3>

        <div className="relative w-36 h-36 flex items-center justify-center my-1">
          <svg className="w-full h-full transform -rotate-90" viewBox="0 0 160 160">
            <circle
              cx="80"
              cy="80"
              r={radius}
              className="stroke-slate-100 dark:stroke-slate-800"
              strokeWidth="12"
              fill="transparent"
            />
            <circle
              cx="80"
              cy="80"
              r={radius}
              className={`transition-all duration-700 ease-out ${healthColor}`}
              strokeWidth="12"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
              strokeLinecap="round"
              fill="transparent"
            />
          </svg>

          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-3xl font-extrabold font-mono tracking-tight text-slate-900 dark:text-slate-100">
              {calculatedHealth !== null ? `${calculatedHealth}%` : 'N/A'}
            </span>
            <span className="text-[11px] font-semibold mt-0.5 text-slate-500 dark:text-slate-400">
              {healthTitle}
            </span>
          </div>
        </div>

        <div className={`mt-1 px-2.5 py-1 rounded border text-[11px] font-medium ${healthBg}`}>
          {healthDesc}
        </div>

        {hasThresholdBreaches && (
          <div className="relative group/gaugeTip mt-2 w-full">
            <div
              className={`px-2 py-1 rounded border text-[10px] font-bold flex items-center justify-center gap-1.5 cursor-help shadow-2xs ${
                hasCriticalBreaches
                  ? 'bg-red-600/15 border-red-500/40 text-red-700 dark:text-red-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300'
              }`}
            >
              {hasCriticalBreaches ? (
                <AlertOctagon className="w-3.5 h-3.5 text-red-500 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              )}
              <span>
                {hasFirmwareBreaches
                  ? '펌웨어 한계 초과'
                  : hasCriticalBreaches
                  ? '조기 백업 권고 (임계치)'
                  : '주의 관찰 (임계치)'}{' '}
                {thresholdBreaches.length}건 감지
              </span>
            </div>
            <div
              className={`absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 hidden group-hover/gaugeTip:flex flex-col z-30 w-72 p-2.5 rounded-lg bg-slate-900/95 dark:bg-slate-950/98 text-white border shadow-xl backdrop-blur-md text-[10px] text-left font-sans ${
                hasCriticalBreaches ? 'border-red-500/60' : 'border-amber-500/60'
              }`}
            >
              <div
                className={`font-bold flex items-center gap-1 border-b border-slate-700 pb-1 mb-1 ${
                  hasCriticalBreaches ? 'text-red-400' : 'text-amber-400'
                }`}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                임계치 위반 목록 (펌웨어 및 사용자 설정)
              </div>
              <div className="space-y-1">
                {thresholdBreaches.map(b => (
                  <div key={b.attr.id} className="text-slate-300">
                    • <strong className="text-white">{formatHexAttributeId(b.attr.id)}</strong>{' '}
                    {b.resolved.resolvedName.split('(')[0]}:{' '}
                    <span
                      className={
                        b.severity === 'critical'
                          ? 'text-red-300 font-semibold'
                          : 'text-amber-300 font-semibold'
                      }
                    >
                      {b.isFirmwareBreach
                        ? '제조사 한계 초과'
                        : b.severity === 'critical'
                        ? '조기 백업 권고'
                        : '주의 관찰'}
                    </span>{' '}
                    — {b.reason}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Latency Distribution Summary Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 shadow-xs flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              응답 속도 분포 요약 그래프
            </h3>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
              {totalScanned} 검사됨
            </span>
          </div>

          <div className="h-2.5 w-full rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800 mb-3 shadow-inner">
            <div style={{ width: `${goodPct}%` }} className="bg-emerald-500 h-full transition-all" title={`정상: ${goodPct}%`} />
            <div style={{ width: `${normalPct}%` }} className="bg-lime-500 h-full transition-all" title={`양호: ${normalPct}%`} />
            <div style={{ width: `${slowPct}%` }} className="bg-amber-500 h-full transition-all" title={`지연: ${slowPct}%`} />
            <div style={{ width: `${criticalPct}%` }} className="bg-orange-600 h-full transition-all" title={`위험: ${criticalPct}%`} />
            <div style={{ width: `${badPct}%` }} className="bg-red-600 h-full transition-all" title={`배드섹터: ${badPct}%`} />
          </div>

          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between py-0.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span className="text-slate-600 dark:text-slate-300">정상 (&lt;10ms)</span>
              </div>
              <div className="font-mono text-slate-900 dark:text-slate-100 font-medium text-[11px]">
                {telemetry.goodCount.toLocaleString()} ({goodPct}%)
              </div>
            </div>

            <div className="flex items-center justify-between py-0.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-lime-500" />
                <span className="text-slate-600 dark:text-slate-300">양호 (&lt;50ms)</span>
              </div>
              <div className="font-mono text-slate-900 dark:text-slate-100 font-medium text-[11px]">
                {telemetry.normalCount.toLocaleString()} ({normalPct}%)
              </div>
            </div>

            <div className="flex items-center justify-between py-0.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-amber-500" />
                <span className="text-slate-600 dark:text-slate-300">경고 지연 (&lt;150ms)</span>
              </div>
              <div className="font-mono text-slate-900 dark:text-slate-100 font-medium text-[11px]">
                {telemetry.slowCount.toLocaleString()} ({slowPct}%)
              </div>
            </div>

            <div className="flex items-center justify-between py-0.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-orange-600" />
                <span className="text-slate-600 dark:text-slate-300">심각 지연 (&lt;500ms)</span>
              </div>
              <div className="font-mono text-slate-900 dark:text-slate-100 font-medium text-[11px]">
                {telemetry.criticalCount.toLocaleString()} ({criticalPct}%)
              </div>
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 font-semibold text-red-500">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                <span>배드섹터 (손상 블록)</span>
              </div>
              <div className="font-mono font-bold text-red-500 text-[11px]">
                {telemetry.badCount.toLocaleString()} ({badPct}%)
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Hardware Specs & Vital Stats Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 shadow-xs flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              {drive.isExternal ? (
                <Usb className="w-3.5 h-3.5 text-blue-500" />
              ) : (
                <HardDrive className="w-3.5 h-3.5 text-slate-500" />
              )}
              <span>{drive.isExternal ? '외장 저장장치 사양' : '드라이브 하드웨어 사양'}</span>
            </h3>
            <div className="flex items-center gap-1">
              {drive.isExternal && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60">
                  {drive.mountPoint || '외장'}
                </span>
              )}
              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800/60">
                {drive.type}
              </span>
            </div>
          </div>

          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between py-0.5 border-b border-slate-100 dark:border-slate-800/80">
              <span className="text-slate-500 dark:text-slate-400">모델명</span>
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 text-right truncate max-w-[180px]">
                {drive.model}
              </span>
            </div>
            <div className="flex justify-between py-0.5 border-b border-slate-100 dark:border-slate-800/80">
              <span className="text-slate-500 dark:text-slate-400">시리얼 번호</span>
              <span className="font-mono text-slate-700 dark:text-slate-300 truncate max-w-[180px]">
                {drive.serialNumber}
              </span>
            </div>
            <div className="flex justify-between py-0.5 border-b border-slate-100 dark:border-slate-800/80">
              <span className="text-slate-500 dark:text-slate-400">인터페이스</span>
              <span className="font-mono text-slate-700 dark:text-slate-300 truncate max-w-[190px]">
                {drive.interface}
              </span>
            </div>

            {drive.isExternal && drive.bridgeChipset && (
              <div className="flex justify-between py-0.5 border-b border-slate-100 dark:border-slate-800/80">
                <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Cpu className="w-3 h-3 text-blue-400" />
                  브릿지 컨트롤러
                </span>
                <span className="font-mono text-blue-600 dark:text-blue-400 text-right truncate max-w-[170px]">
                  {drive.bridgeChipset}
                </span>
              </div>
            )}

            {drive.isExternal && drive.fileSystem && (
              <div className="flex justify-between py-0.5 border-b border-slate-100 dark:border-slate-800/80">
                <span className="text-slate-500 dark:text-slate-400">파일시스템</span>
                <span className="font-mono text-slate-700 dark:text-slate-300 font-semibold">
                  {drive.fileSystem}
                </span>
              </div>
            )}

            <div className="flex justify-between py-0.5 border-b border-slate-100 dark:border-slate-800/80">
              <span className="text-slate-500 dark:text-slate-400">전체 용량 / 섹터</span>
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                {drive.capacityGb !== null ? `${drive.capacityGb} GB` : 'N/A'} (
                {drive.totalSectors > 0 ? `${drive.totalSectors.toLocaleString()} LBA` : 'LBA N/A'})
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div className="flex items-center gap-2 p-1.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <Thermometer
              className={`w-3.5 h-3.5 ${
                vitals.temperatureC !== null && vitals.temperatureC > 45
                  ? 'text-amber-500'
                  : 'text-blue-500'
              }`}
            />
            <div>
              <div className="text-[9px] uppercase font-semibold text-slate-500">작동 온도</div>
              <div className="text-xs font-bold font-mono text-slate-900 dark:text-slate-100">
                {vitals.temperatureC !== null ? `${vitals.temperatureC.toFixed(1)}°C` : 'N/A'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 p-1.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <Zap className="w-3.5 h-3.5 text-amber-500" />
            <div>
              <div className="text-[9px] uppercase font-semibold text-slate-500">소비 전력</div>
              <div className="text-xs font-bold font-mono text-amber-600 dark:text-amber-400">
                {vitals.powerWatts !== null ? `${vitals.powerWatts.toFixed(2)}W` : 'N/A'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 p-1.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {vitals.isMechanicalHdd ? (
              <Disc className="w-3.5 h-3.5 text-blue-500" />
            ) : (
              <Cpu className="w-3.5 h-3.5 text-cyan-500" />
            )}
            <div className="truncate">
              <div className="text-[9px] uppercase font-semibold text-slate-500">
                {vitals.isMechanicalHdd ? '회전 속도' : '스토리지 엔진'}
              </div>
              <div className="text-[11px] font-bold font-mono text-slate-900 dark:text-slate-100 truncate">
                {vitals.rpmDisplay}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 p-1.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <Clock className="w-3.5 h-3.5 text-blue-500" />
            <div>
              <div className="text-[9px] uppercase font-semibold text-slate-500">사용 시간</div>
              <div className="text-xs font-bold font-mono text-slate-900 dark:text-slate-100">
                {drive.powerOnHours !== null ? `${drive.powerOnHours.toLocaleString()}h` : 'N/A'}
              </div>
            </div>
          </div>
        </div>

        {onOpenHardwareDetails && (
          <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800">
            <button
              onClick={onOpenHardwareDetails}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800/80 bg-blue-50/80 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-xs font-bold transition-all cursor-pointer shadow-2xs"
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>디스크 장치 상세 스펙 &amp; 하드웨어 정보 보기</span>
              <ArrowRight className="w-3.5 h-3.5 ml-auto text-blue-400" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
