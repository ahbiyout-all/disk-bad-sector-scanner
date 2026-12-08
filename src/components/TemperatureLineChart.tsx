import React, { useState, useEffect, useRef, useMemo } from 'react';
import { DiskDrive } from '../types';
import {
  Thermometer,
  TrendingUp,
  TrendingDown,
  Clock,
  Flame,
  Activity,
  Info
} from 'lucide-react';

interface TemperaturePoint {
  timeOffsetSeconds: number;
  temperature: number;
  timestamp: number;
}

interface TemperatureLineChartProps {
  drive: DiskDrive;
  currentTemperature: number | null;
  isScanning?: boolean;
}

export const TemperatureLineChart: React.FC<TemperatureLineChartProps> = ({
  drive,
  currentTemperature
}) => {
  const WINDOW_SECONDS = 600;

  // Record ONLY genuine measured temperature points — zero fabricated backfill curves
  const [history, setHistory] = useState<TemperaturePoint[]>(() =>
    currentTemperature !== null
      ? [{ timeOffsetSeconds: 0, temperature: Number(currentTemperature.toFixed(1)), timestamp: Date.now() }]
      : []
  );

  const lastDriveIdRef = useRef(drive.id);
  const currentTempRef = useRef<number | null>(currentTemperature);
  currentTempRef.current = currentTemperature;
  const hasTempSensor = currentTemperature !== null;

  // Reset timeline on drive switch
  useEffect(() => {
    if (lastDriveIdRef.current !== drive.id) {
      lastDriveIdRef.current = drive.id;
      const t = currentTempRef.current;
      setHistory(
        t !== null
          ? [{ timeOffsetSeconds: 0, temperature: Number(t.toFixed(1)), timestamp: Date.now() }]
          : []
      );
    }
  }, [drive.id]);

  // Append genuine polled thermal readings every 4 seconds when hardware sensor is present
  useEffect(() => {
    if (!hasTempSensor) {
      setHistory([]);
      return;
    }

    const timer = setInterval(() => {
      const sampledTemp = currentTempRef.current;
      if (sampledTemp === null) return;
      setHistory(prev => {
        const now = Date.now();
        const updated = prev
          .map(p => ({
            ...p,
            timeOffsetSeconds: Math.round((p.timestamp - now) / 1000)
          }))
          .filter(p => p.timeOffsetSeconds >= -WINDOW_SECONDS);

        updated.push({
          timeOffsetSeconds: 0,
          temperature: Number(sampledTemp.toFixed(1)),
          timestamp: now
        });
        return updated;
      });
    }, 4000);

    return () => clearInterval(timer);
  }, [hasTempSensor, WINDOW_SECONDS]);

  const stats = useMemo(() => {
    if (currentTemperature === null || history.length === 0) {
      return { min: null, max: null, avg: null, delta: null };
    }
    const temps = history.map(p => p.temperature);
    const min = Math.min(...temps);
    const max = Math.max(...temps);
    const avg = Number((temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1));
    const first = history[0]?.temperature ?? currentTemperature;
    const delta = Number((currentTemperature - first).toFixed(1));
    return { min, max, avg, delta };
  }, [history, currentTemperature]);

  // Hover Tooltip Interaction hooks must be declared unconditionally before any return
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  if (currentTemperature === null) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 shadow-xs transition-colors">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shrink-0">
              <Thermometer className="w-4 h-4 text-slate-400" />
            </div>
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">
                실시간 디스크 온도 변화 추이
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                NVMe Log 02h / ATA S.M.A.R.T. 온도 센서 기반 열화 프로파일
              </p>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded text-[10px] font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
            온도 센서 N/A
          </span>
        </div>

        <div className="p-6 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 text-center space-y-1.5">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
            하드웨어 온도 센서 미제공 (N/A)
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-lg mx-auto leading-relaxed">
            일반 웹 브라우저 또는 패스스루 미지원 USB 브릿지 장치에서는 물리 디스크의 서멀 센서 레지스터를 읽을 수 없으므로 가상 온도 곡선을 생성하지 않습니다.
            Windows Tauri 데스크톱 관리자 권한으로 실행 시 실제 하드웨어 온도가 실시간 기록됩니다.
          </p>
        </div>
      </div>
    );
  }

  let thermalGrade = {
    title: '정상 동작 범위',
    colorText: 'text-emerald-500 dark:text-emerald-400',
    colorBg: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60',
    colorBadge: 'bg-emerald-500',
    gradientStart: '#10B981',
    gradientEnd: '#059669',
    advice: '스토리지 낸드 셀 및 메커니컬 모터가 최적 온도로 안정 작동 중입니다.'
  };

  if (currentTemperature >= 60) {
    thermalGrade = {
      title: '과열 한계 도달 (위험)',
      colorText: 'text-red-500 dark:text-red-400',
      colorBg: 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800/60',
      colorBadge: 'bg-red-500',
      gradientStart: '#EF4444',
      gradientEnd: '#B91C1C',
      advice: '60°C 초과 고열로 낸드 플래시 데이터 보존성 저하 및 서멀 스로틀링 발생 가능. 쿨링 권장.'
    };
  } else if (currentTemperature >= 52) {
    thermalGrade = {
      title: '고열 주의 구간',
      colorText: 'text-orange-500 dark:text-orange-400',
      colorBg: 'bg-orange-50 dark:bg-orange-950/40 border-orange-200 dark:border-orange-800/60',
      colorBadge: 'bg-orange-500',
      gradientStart: '#F97316',
      gradientEnd: '#EA580C',
      advice: '장시간 연속 부하로 온도가 상승 중입니다. 팬 속도 증가 또는 통풍 확보가 필요합니다.'
    };
  } else if (currentTemperature >= 45) {
    thermalGrade = {
      title: '온도 상승 구간 (관찰)',
      colorText: 'text-amber-500 dark:text-amber-400',
      colorBg: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60',
      colorBadge: 'bg-amber-500',
      gradientStart: '#F59E0B',
      gradientEnd: '#D97706',
      advice: '정상 작동 한계(45°C)에 근접하고 있습니다. 부하 지속 시 발열 추세를 점검하십시오.'
    };
  }

  const chartWidth = 840;
  const chartHeight = 220;
  const padding = { top: 25, right: 30, bottom: 35, left: 50 };
  const innerWidth = chartWidth - padding.left - padding.right;
  const innerHeight = chartHeight - padding.top - padding.bottom;

  const yMin = Math.min(25, Math.floor((stats.min ?? currentTemperature) - 3));
  const yMax = Math.max(68, Math.ceil((stats.max ?? currentTemperature) + 4));

  const getX = (timeOffset: number) => {
    const ratio = (timeOffset + WINDOW_SECONDS) / WINDOW_SECONDS;
    return padding.left + ratio * innerWidth;
  };

  const getY = (temp: number) => {
    const ratio = (temp - yMin) / (yMax - yMin);
    return padding.top + innerHeight - ratio * innerHeight;
  };

  const pointsString = history.map(p => `${getX(p.timeOffsetSeconds)},${getY(p.temperature)}`).join(' ');
  const areaPath = history.length > 1
    ? `M ${getX(history[0].timeOffsetSeconds)},${padding.top + innerHeight} L ${history.map(p => `${getX(p.timeOffsetSeconds)},${getY(p.temperature)}`).join(' L ')} L ${getX(history[history.length - 1].timeOffsetSeconds)},${padding.top + innerHeight} Z`
    : '';

  const yOverheat60 = getY(60);
  const yCaution45 = getY(45);
  const yBase30 = getY(30);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || history.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const svgX = (mouseX / rect.width) * chartWidth;

    let closestIdx = 0;
    let minDiff = Infinity;
    history.forEach((p, idx) => {
      const px = getX(p.timeOffsetSeconds);
      const diff = Math.abs(px - svgX);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = idx;
      }
    });
    setHoverIndex(closestIdx);
  };

  const handleMouseLeave = () => {
    setHoverIndex(null);
  };

  const hoveredPoint = hoverIndex !== null ? history[hoverIndex] : null;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 shadow-xs transition-colors">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2">
            <div className={`p-1.5 rounded-md ${thermalGrade.colorBg} shrink-0`}>
              <Thermometer className={`w-4 h-4 ${thermalGrade.colorText}`} />
            </div>
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <span>실시간 디스크 온도 변화 추이 ({history.length}개 실측 샘플)</span>
                <span className="hidden sm:inline-block text-[10px] font-mono px-1.5 py-0.2 rounded font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                  실시간 계측 롤링 그래프
                </span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                커널 온도 센서에서 4초 간격으로 실측 수집된 드라이브 열 변화 추이
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          <div className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-2 ${thermalGrade.colorBg}`}>
            <Flame className={`w-3.5 h-3.5 ${thermalGrade.colorText} shrink-0 animate-pulse`} />
            <div>
              <div className="text-[9px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                현재 온도
              </div>
              <div className={`text-sm sm:text-base font-extrabold font-mono tracking-tight ${thermalGrade.colorText}`}>
                {currentTemperature.toFixed(1)}°C
              </div>
            </div>
          </div>

          <div className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center gap-2">
            <TrendingDown className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            <div>
              <div className="text-[9px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                관측 최저
              </div>
              <div className="text-xs sm:text-sm font-bold font-mono text-slate-800 dark:text-slate-200">
                {stats.min !== null ? `${stats.min.toFixed(1)}°C` : 'N/A'}
              </div>
            </div>
          </div>

          <div className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center gap-2">
            <TrendingUp className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            <div>
              <div className="text-[9px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                관측 최고
              </div>
              <div className="text-xs sm:text-sm font-bold font-mono text-slate-800 dark:text-slate-200">
                {stats.max !== null ? `${stats.max.toFixed(1)}°C` : 'N/A'}
              </div>
            </div>
          </div>

          <div className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center gap-2">
            <Activity className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            <div>
              <div className="text-[9px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400">
                평균 (변화량)
              </div>
              <div className="text-xs sm:text-sm font-bold font-mono text-slate-800 dark:text-slate-200">
                {stats.avg !== null ? `${stats.avg.toFixed(1)}°C` : 'N/A'}
                {stats.delta !== null && (
                  <span className={`text-[10px] ml-1 font-semibold ${
                    stats.delta > 0 ? 'text-rose-500' : stats.delta < 0 ? 'text-blue-500' : 'text-slate-400'
                  }`}>
                    ({stats.delta > 0 ? `+${stats.delta}` : stats.delta}°C)
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="relative w-full overflow-hidden select-none bg-slate-50/60 dark:bg-slate-950/60 rounded-lg border border-slate-200 dark:border-slate-800/80 p-1 sm:p-2">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="w-full h-48 sm:h-56 cursor-crosshair overflow-visible"
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          <defs>
            <linearGradient id="tempGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={thermalGrade.gradientStart} stopOpacity="0.35" />
              <stop offset="60%" stopColor={thermalGrade.gradientEnd} stopOpacity="0.10" />
              <stop offset="100%" stopColor={thermalGrade.gradientEnd} stopOpacity="0.0" />
            </linearGradient>

            <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
              <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor={thermalGrade.gradientStart} floodOpacity="0.4" />
            </filter>
          </defs>

          {yOverheat60 >= padding.top && yOverheat60 <= padding.top + innerHeight && (
            <g>
              <line x1={padding.left} y1={yOverheat60} x2={padding.left + innerWidth} y2={yOverheat60} stroke="#EF4444" strokeWidth="1.2" strokeDasharray="4 4" strokeOpacity="0.8" />
              <text x={padding.left + innerWidth - 6} y={yOverheat60 - 5} textAnchor="end" className="fill-red-500 dark:fill-red-400 text-[10px] font-mono font-bold">
                60°C 과열 한계선
              </text>
            </g>
          )}

          {yCaution45 >= padding.top && yCaution45 <= padding.top + innerHeight && (
            <g>
              <line x1={padding.left} y1={yCaution45} x2={padding.left + innerWidth} y2={yCaution45} stroke="#F59E0B" strokeWidth="1" strokeDasharray="3 3" strokeOpacity="0.7" />
              <text x={padding.left + innerWidth - 6} y={yCaution45 - 5} textAnchor="end" className="fill-amber-600 dark:fill-amber-400 text-[10px] font-mono font-bold">
                45°C 주의선
              </text>
            </g>
          )}

          {yBase30 >= padding.top && yBase30 <= padding.top + innerHeight && (
            <g>
              <line x1={padding.left} y1={yBase30} x2={padding.left + innerWidth} y2={yBase30} stroke="#94A3B8" strokeWidth="0.8" strokeDasharray="2 2" strokeOpacity="0.3" />
              <text x={padding.left + innerWidth - 6} y={yBase30 - 4} textAnchor="end" className="fill-slate-400 text-[9px] font-mono">
                30°C 상온 기저선
              </text>
            </g>
          )}

          {[yMin, 35, 45, 55, 65].filter(t => t >= yMin && t <= yMax).map(t => {
            const y = getY(t);
            return (
              <g key={t}>
                <line x1={padding.left - 4} y1={y} x2={padding.left + innerWidth} y2={y} stroke="#CBD5E1" className="dark:stroke-slate-800" strokeWidth="0.5" strokeOpacity="0.4" />
                <text x={padding.left - 8} y={y + 3} textAnchor="end" className="fill-slate-400 text-[10px] font-mono">
                  {t}°C
                </text>
              </g>
            );
          })}

          {areaPath && (
            <path d={areaPath} fill="url(#tempGradient)" className="transition-all duration-300" />
          )}

          {history.length > 1 && (
            <polyline
              points={pointsString}
              fill="none"
              stroke={thermalGrade.gradientStart}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#glow)"
              className="transition-all duration-300"
            />
          )}

          {history.length > 0 && (() => {
            const last = history[history.length - 1];
            const cx = getX(last.timeOffsetSeconds);
            const cy = getY(last.temperature);
            return (
              <g>
                <circle cx={cx} cy={cy} r="6" fill={thermalGrade.gradientStart} fillOpacity="0.3" className="animate-ping" />
                <circle cx={cx} cy={cy} r="4" fill={thermalGrade.gradientStart} stroke="#FFFFFF" strokeWidth="1.5" />
              </g>
            );
          })()}

          {hoveredPoint && (
            <g>
              <line x1={getX(hoveredPoint.timeOffsetSeconds)} y1={padding.top} x2={getX(hoveredPoint.timeOffsetSeconds)} y2={padding.top + innerHeight} stroke="#3B82F6" strokeWidth="1.2" strokeDasharray="3 3" />
              <circle cx={getX(hoveredPoint.timeOffsetSeconds)} cy={getY(hoveredPoint.temperature)} r="5" fill="#FFFFFF" stroke="#3B82F6" strokeWidth="2.5" />
            </g>
          )}

          {[
            { offset: -600, label: '-10분' },
            { offset: -480, label: '-8분' },
            { offset: -360, label: '-6분' },
            { offset: -240, label: '-4분' },
            { offset: -120, label: '-2분' },
            { offset: 0, label: '현재 (Now)' },
          ].map(tick => {
            const x = getX(tick.offset);
            return (
              <g key={tick.offset}>
                <line x1={x} y1={padding.top + innerHeight} x2={x} y2={padding.top + innerHeight + 4} stroke="#94A3B8" strokeWidth="1" />
                <text
                  x={x}
                  y={padding.top + innerHeight + 17}
                  textAnchor={tick.offset === 0 ? 'end' : tick.offset === -600 ? 'start' : 'middle'}
                  className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono font-medium"
                >
                  {tick.label}
                </text>
              </g>
            );
          })}
        </svg>

        {hoveredPoint && (
          <div className="absolute top-3 left-1/2 transform -translate-x-1/2 pointer-events-none px-3 py-1.5 rounded-lg bg-slate-900/95 text-white border border-slate-700 shadow-xl backdrop-blur-xs text-xs flex items-center gap-3 font-mono animate-in fade-in duration-100">
            <div className="flex items-center gap-1.5 text-slate-300">
              <Clock className="w-3.5 h-3.5 text-blue-400" />
              <span>
                {hoveredPoint.timeOffsetSeconds === 0
                  ? '현재 시각'
                  : `${Math.abs(Math.round(hoveredPoint.timeOffsetSeconds / 60))}분 ${Math.abs(hoveredPoint.timeOffsetSeconds % 60)}초 전`}
              </span>
            </div>
            <div className="h-3 w-px bg-slate-700" />
            <div className="flex items-center gap-1.5 font-bold">
              <Thermometer className="w-3.5 h-3.5 text-rose-400" />
              <span className="text-amber-300">{hoveredPoint.temperature.toFixed(1)}°C</span>
            </div>
          </div>
        )}
      </div>

      <div className={`mt-2.5 p-2.5 rounded-lg border text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 ${thermalGrade.colorBg}`}>
        <div className="flex items-center gap-2">
          <div className={`w-2.5 h-2.5 rounded-full ${thermalGrade.colorBadge} shrink-0 animate-ping`} />
          <span className="font-bold">열 상태 진단: {thermalGrade.title}</span>
          <span className="text-[11px] text-slate-600 dark:text-slate-300">— {thermalGrade.advice}</span>
        </div>

        <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-2 shrink-0">
          <Info className="w-3.5 h-3.5" />
          <span>권장 보증 정격: 0°C ~ 45°C</span>
        </div>
      </div>
    </div>
  );
};
