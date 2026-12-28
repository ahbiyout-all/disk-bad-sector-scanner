import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppLocale, DiskDrive, SavedScanRecord, SmartHistorySnapshot } from '../types';
import { t } from '../utils/i18n';
import { downloadFleetCsv, downloadFleetJson } from '../utils/scanDiff';
import {
  DriveLifespanPrediction,
  formatPredictedLifespanSummary,
  summarizeDriveLifespanPrediction
} from '../utils/predictiveAnalyticsBridge';
import {
  buildSmartFailureForecast,
  ForecastRiskThresholds,
  SmartFailureForecastResult
} from '../utils/smartFailureForecast';
import { detectUsbPortBottleneck, resolveDriveUsbTopology } from '../utils/usbScanMatrix';
import { formatFriendlyDiskLabel } from '../utils/recoveryDisplayLabels';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Download,
  FileJson,
  HardDrive,
  Layers,
  Play,
  Printer,
  RefreshCw,
  Search,
  Usb,
  ArrowUpDown
} from 'lucide-react';

interface FleetOverviewDashboardProps {
  drives: DiskDrive[];
  selectedDriveId: string;
  locale: AppLocale;
  smartSnapshots?: SmartHistorySnapshot[];
  scanRecords?: SavedScanRecord[];
  forecastRiskThresholds?: Partial<ForecastRiskThresholds>;
  isRescanning?: boolean;
  onRescanDrives: () => Promise<void>;
  onSelectDriveForScan: (driveId: string) => void;
  onOpenHardwareDetails: (driveId: string) => void;
  onOpenUsbMatrix: (driveId: string) => void;
  onBatchQuickAudit: (driveIds: string[]) => void;
  onOpenParallelScan?: () => void;
}

type FleetFilter = 'all' | 'internal' | 'external' | 'alerts';
type FleetSortKey = 'model' | 'health' | 'rul' | 'forecast' | 'temp' | 'poh' | 'capacity' | 'errors';

function parseAttrRawCount(drive: DiskDrive, id: number): number {
  const attr = drive.smartAttributes.find(a => a.id === id);
  if (!attr) return 0;
  const token = String(attr.raw || '').trim().split(/[\s(/,:]+/)[0] || '';
  if (/^0x[0-9a-f]+$/i.test(token)) return parseInt(token, 16) || 0;
  if (/^\d+$/.test(token)) return parseInt(token, 10) || 0;
  return 0;
}

function isDriveDowngraded(drive: DiskDrive): { downgraded: boolean; reason?: string } {
  const lp = drive.hardwareSpecs?.linkProbe;
  if (lp?.isLinkDowngraded) {
    return {
      downgraded: true,
      reason: `${lp.currentSpeedLabel || lp.linkType} < Max ${lp.maxSpeedLabel || ''}`
    };
  }
  const usbTopo = resolveDriveUsbTopology(drive);
  if (usbTopo) {
    const bottleneck = detectUsbPortBottleneck(drive, usbTopo);
    if (bottleneck) {
      return { downgraded: true, reason: bottleneck };
    }
  }
  return { downgraded: false };
}

function isDriveAlert(
  drive: DiskDrive,
  pred?: DriveLifespanPrediction,
  forecast?: SmartFailureForecastResult
): boolean {
  const reallocated = parseAttrRawCount(drive, 0x05);
  const pending = parseAttrRawCount(drive, 0xc5);
  const uncorr = parseAttrRawCount(drive, 0xc6);
  const hasCriticalSmart = drive.smartAttributes.some(a => a.status === 'critical' || a.status === 'warning');
  const lowHealth = drive.healthScore !== null && drive.healthScore < 80;
  const hot = drive.temperatureC !== null && drive.temperatureC >= 55;
  const linkWarn = isDriveDowngraded(drive).downgraded;
  const highRulRisk = (pred?.riskGradeCode ?? 0) >= 3;
  const highForecastRisk = forecast?.riskLevel === 'elevated' || forecast?.riskLevel === 'critical';
  return (
    reallocated > 0 ||
    pending > 0 ||
    uncorr > 0 ||
    hasCriticalSmart ||
    lowHealth ||
    hot ||
    linkWarn ||
    highRulRisk ||
    highForecastRisk
  );
}

export const FleetOverviewDashboard: React.FC<FleetOverviewDashboardProps> = ({
  drives,
  selectedDriveId,
  locale,
  smartSnapshots = [],
  scanRecords = [],
  forecastRiskThresholds,
  isRescanning = false,
  onRescanDrives,
  onSelectDriveForScan,
  onOpenHardwareDetails,
  onOpenUsbMatrix,
  onBatchQuickAudit,
  onOpenParallelScan
}) => {
  const [filter, setFilter] = useState<FleetFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortKey, setSortKey] = useState<FleetSortKey>('health');
  const [sortAsc, setSortAsc] = useState<boolean>(true);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const exportNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (exportNoticeTimerRef.current) {
        clearTimeout(exportNoticeTimerRef.current);
        exportNoticeTimerRef.current = null;
      }
    };
  }, []);

  const predictionsById = useMemo(() => {
    const map = new Map<string, DriveLifespanPrediction>();
    for (const d of drives) {
      map.set(d.id, summarizeDriveLifespanPrediction(d));
    }
    return map;
  }, [drives]);

  const forecastsById = useMemo(() => {
    const map = new Map<string, SmartFailureForecastResult>();
    for (const d of drives) {
      map.set(
        d.id,
        buildSmartFailureForecast({
          drive: d,
          smartSnapshots,
          scanRecords,
          horizonDays: 90,
          includeLiveSnapshot: true,
          riskThresholds: forecastRiskThresholds
        })
      );
    }
    return map;
  }, [drives, smartSnapshots, scanRecords, forecastRiskThresholds]);

  const summary = useMemo(() => {
    const internalCount = drives.filter(d => !d.isExternal).length;
    const externalCount = drives.filter(d => Boolean(d.isExternal)).length;
    const alertCount = drives.filter(d =>
      isDriveAlert(d, predictionsById.get(d.id), forecastsById.get(d.id))
    ).length;
    const downgradedCount = drives.filter(d => isDriveDowngraded(d).downgraded).length;
    const highForecastCount = drives.filter(d => {
      const f = forecastsById.get(d.id);
      return f?.riskLevel === 'elevated' || f?.riskLevel === 'critical';
    }).length;
    const regressionCount = drives.filter(
      d => forecastsById.get(d.id)?.modelMode === 'hybrid_regression'
    ).length;
    return {
      total: drives.length,
      internalCount,
      externalCount,
      alertCount,
      downgradedCount,
      highForecastCount,
      regressionCount
    };
  }, [drives, predictionsById, forecastsById]);

  const filteredDrives = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = drives.filter(d => {
      if (filter === 'internal' && d.isExternal) return false;
      if (filter === 'external' && !d.isExternal) return false;
      if (filter === 'alerts' && !isDriveAlert(d, predictionsById.get(d.id), forecastsById.get(d.id))) return false;
      if (!q) return true;
      return (
        d.model.toLowerCase().includes(q) ||
        d.serialNumber.toLowerCase().includes(q) ||
        (d.mountPoint || '').toLowerCase().includes(q) ||
        (d.hardwareSpecs?.busInterfaceSpeed || d.interface).toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'model') {
        cmp = a.model.localeCompare(b.model);
      } else if (sortKey === 'health') {
        cmp = (a.healthScore ?? 999) - (b.healthScore ?? 999);
      } else if (sortKey === 'rul') {
        const rulA = predictionsById.get(a.id)?.estimatedRulDays ?? Number.MAX_SAFE_INTEGER;
        const rulB = predictionsById.get(b.id)?.estimatedRulDays ?? Number.MAX_SAFE_INTEGER;
        cmp = rulA - rulB;
      } else if (sortKey === 'forecast') {
        const fA = forecastsById.get(a.id)?.forecast90dPct ?? -1;
        const fB = forecastsById.get(b.id)?.forecast90dPct ?? -1;
        cmp = fB - fA;
      } else if (sortKey === 'temp') {
        cmp = (b.temperatureC ?? -1) - (a.temperatureC ?? -1);
      } else if (sortKey === 'poh') {
        cmp = (b.powerOnHours ?? -1) - (a.powerOnHours ?? -1);
      } else if (sortKey === 'capacity') {
        cmp = (b.capacityGb ?? -1) - (a.capacityGb ?? -1);
      } else if (sortKey === 'errors') {
        const errA = parseAttrRawCount(a, 0x05) + parseAttrRawCount(a, 0xc5) + parseAttrRawCount(a, 0xc6);
        const errB = parseAttrRawCount(b, 0x05) + parseAttrRawCount(b, 0xc5) + parseAttrRawCount(b, 0xc6);
        cmp = errB - errA;
      }
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [drives, predictionsById, forecastsById, filter, searchQuery, sortKey, sortAsc]);

  const toggleSort = (nextKey: FleetSortKey) => {
    if (sortKey === nextKey) {
      setSortAsc(prev => !prev);
    } else {
      setSortKey(nextKey);
      setSortAsc(nextKey === 'model' || nextKey === 'health' || nextKey === 'rul');
    }
  };

  const toggleChecked = (driveId: string) => {
    setCheckedIds(prev =>
      prev.includes(driveId) ? prev.filter(id => id !== driveId) : [...prev, driveId]
    );
  };

  const targetAuditIds =
    checkedIds.length > 0
      ? checkedIds.filter(id => drives.some(d => d.id === id))
      : filteredDrives.map(d => d.id);

  const showExportNotice = (message: string) => {
    setExportNotice(message);
    if (exportNoticeTimerRef.current) {
      clearTimeout(exportNoticeTimerRef.current);
    }
    exportNoticeTimerRef.current = setTimeout(() => {
      exportNoticeTimerRef.current = null;
      setExportNotice(null);
    }, 3000);
  };

  const handleExportCsv = () => {
    const file = downloadFleetCsv(filteredDrives);
    showExportNotice(locale === 'en' ? `Saved ${file}` : `${file} 저장 완료`);
  };

  const handleExportJson = () => {
    const file = downloadFleetJson(filteredDrives);
    showExportNotice(locale === 'en' ? `Saved ${file}` : `${file} 저장 완료`);
  };

  return (
    <div className="space-y-3">
      {/* Top Action & Header Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-500 shrink-0" />
              <span>{t(locale, 'fleet.title')}</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t(locale, 'fleet.subtitle')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void onRescanDrives()}
              disabled={isRescanning}
              className="min-h-[40px] px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRescanning ? 'animate-spin' : ''}`} />
              <span>{t(locale, 'nav.rescan')}</span>
            </button>

            <button
              type="button"
              onClick={() => onBatchQuickAudit(targetAuditIds)}
              disabled={targetAuditIds.length === 0}
              className="min-h-[40px] px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>
                {t(locale, 'fleet.batchAudit')} ({targetAuditIds.length})
              </span>
            </button>

            {onOpenParallelScan && drives.length > 1 && (
              <button
                type="button"
                onClick={onOpenParallelScan}
                className="min-h-[40px] px-3 py-2 rounded-md border border-orange-500/40 bg-orange-50 dark:bg-orange-950/30 text-orange-700 dark:text-orange-300 hover:bg-orange-100 dark:hover:bg-orange-900/40 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>{locale === 'en' ? 'Parallel Scan' : 'Rayon 병렬 검사'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredDrives.length === 0}
              className="min-h-[40px] px-2.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5 text-emerald-500" />
              <span>{t(locale, 'fleet.exportCsv')}</span>
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              disabled={filteredDrives.length === 0}
              className="min-h-[40px] px-2.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              <FileJson className="w-3.5 h-3.5 text-sky-500" />
              <span>{t(locale, 'fleet.exportJson')}</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              disabled={filteredDrives.length === 0}
              className="min-h-[40px] px-2.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer print:hidden disabled:opacity-40"
            >
              <Printer className="w-3.5 h-3.5 text-slate-500" />
              <span>{t(locale, 'fleet.print')}</span>
            </button>
          </div>
        </div>

        {exportNotice && (
          <div className="mt-2.5 px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-xs font-mono text-emerald-700 dark:text-emerald-300">
            {exportNotice}
          </div>
        )}

        {/* Single-Elevation Hairline KPI Strip */}
        <div className="mt-3 grid grid-cols-2 lg:grid-cols-5 border border-slate-200 dark:border-slate-800 rounded-md divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
          <div className="p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t(locale, 'fleet.totalDrives')}
            </div>
            <div className="mt-0.5 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {summary.total}
            </div>
          </div>
          <div className="p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t(locale, 'fleet.externalDrives')}
            </div>
            <div className="mt-0.5 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {summary.internalCount} <span className="text-xs font-normal text-slate-400">/</span> {summary.externalCount}
            </div>
          </div>
          <div className="p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t(locale, 'fleet.alertDrives')}
            </div>
            <div
              className={`mt-0.5 text-lg font-mono font-bold tabular-nums ${
                summary.alertCount > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {summary.alertCount}
            </div>
          </div>
          <div className="p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {locale === 'en' ? '90d High Failure Risk' : '90일 고장 고위험'}
            </div>
            <div
              className={`mt-0.5 text-lg font-mono font-bold tabular-nums flex items-baseline gap-1.5 ${
                summary.highForecastCount > 0 ? 'text-orange-600 dark:text-orange-400' : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              <span>{summary.highForecastCount}</span>
              <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                ({summary.regressionCount} {locale === 'en' ? 'reg' : '회귀'})
              </span>
            </div>
          </div>
          <div className="p-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t(locale, 'fleet.downgradedLinks')}
            </div>
            <div
              className={`mt-0.5 text-lg font-mono font-bold tabular-nums ${
                summary.downgradedCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {summary.downgradedCount}
            </div>
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar + Fleet Comparison Matrix Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-50/50 dark:bg-slate-950/40">
          <div className="inline-flex border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden text-xs">
            {(
              [
                { id: 'all', label: locale === 'en' ? `All (${drives.length})` : `전체 (${drives.length})` },
                { id: 'internal', label: locale === 'en' ? `Internal (${summary.internalCount})` : `내장 (${summary.internalCount})` },
                { id: 'external', label: locale === 'en' ? `External (${summary.externalCount})` : `외장/USB (${summary.externalCount})` },
                { id: 'alerts', label: locale === 'en' ? `Alerts (${summary.alertCount})` : `주의·경고 (${summary.alertCount})` }
              ] as const
            ).map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={`min-h-[36px] px-3 py-1.5 font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  filter === item.id
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={locale === 'en' ? 'Filter model, serial, mount, bus...' : '모델명, 시리얼, 마운트, 버스 검색...'}
              className="w-full min-h-[36px] pl-8 pr-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>
        </div>

        {drives.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
            <HardDrive className="w-6 h-6 text-slate-400 mx-auto" />
            <p className="font-medium text-slate-700 dark:text-slate-300">{t(locale, 'fleet.empty')}</p>
          </div>
        ) : filteredDrives.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            {locale === 'en' ? 'No drives match the active filter.' : '검색 및 필터 조건에 맞는 드라이브가 없습니다.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-3 py-2.5 w-8">
                    <input
                      type="checkbox"
                      aria-label={locale === 'en' ? 'Select all visible drives' : '표시된 드라이브 전체 선택'}
                      checked={filteredDrives.length > 0 && filteredDrives.every(d => checkedIds.includes(d.id))}
                      onChange={e => {
                        if (e.target.checked) {
                          setCheckedIds(filteredDrives.map(d => d.id));
                        } else {
                          setCheckedIds([]);
                        }
                      }}
                      className="rounded border-slate-300 dark:border-slate-700 cursor-pointer"
                    />
                  </th>
                  <th className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => toggleSort('model')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <span>{locale === 'en' ? 'Drive & Mount' : '드라이브 & 볼륨'}</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5">{locale === 'en' ? 'Negotiated Link / Controller' : '링크 속도 & 컨트롤러'}</th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('capacity')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <span>{locale === 'en' ? 'Capacity / Used' : '용량 / 사용량'}</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('health')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <span>{locale === 'en' ? 'Health' : '건강도'}</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('rul')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                      title={
                        locale === 'en'
                          ? 'Heuristic Weibull Remaining Useful Life (RUL) reference index & flash wear indicator'
                          : '참고용 Weibull 잔여 수명(RUL) 휴리스틱 지표 및 SSD 마모/TBW 참고치'
                      }
                    >
                      <span>{locale === 'en' ? 'Est. Lifespan' : '예상 수명'}</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('forecast')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                      title={
                        locale === 'en'
                          ? 'Heuristic 90-day risk index from historical regression and fixed-constant Weibull baseline'
                          : '이력 회귀 추세 및 고정 상수 Weibull 기준선 기반 참고용 90일 위험 지표'
                      }
                    >
                      <span>{locale === 'en' ? '90d Forecast' : '90일 예측 위험'}</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('temp')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <span>{locale === 'en' ? 'Temp' : '온도'}</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('poh')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <span>POH</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('errors')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                    >
                      <span>05h / C5h</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">{locale === 'en' ? 'Actions' : '작업'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredDrives.map(drive => {
                  const isSelected = drive.id === selectedDriveId;
                  const linkWarn = isDriveDowngraded(drive);
                  const reallocated = parseAttrRawCount(drive, 0x05);
                  const pending = parseAttrRawCount(drive, 0xc5);
                  const smartErrSum = reallocated + pending;
                  const controllerText =
                    drive.hardwareSpecs?.linkProbe?.controllerName ||
                    drive.bridgeChipset ||
                    drive.hardwareSpecs?.controllerVendor ||
                    'N/A';

                  return (
                    <tr
                      key={drive.id}
                      className={`hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors ${
                        isSelected ? 'bg-blue-50/50 dark:bg-blue-950/20' : ''
                      }`}
                    >
                      <td className="px-3 py-2.5 align-middle">
                        <input
                          type="checkbox"
                          checked={checkedIds.includes(drive.id)}
                          onChange={() => toggleChecked(drive.id)}
                          aria-label={`${drive.model} 선택`}
                          className="rounded border-slate-300 dark:border-slate-700 cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2.5 align-middle max-w-[260px]">
                        {(() => {
                          const friendly = formatFriendlyDiskLabel({ drive, en: locale === 'en' });
                          return (
                            <>
                              <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {drive.isExternal ? (
                                  <Usb className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                                ) : (
                                  <HardDrive className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                )}
                                <span className="truncate" title={friendly?.detail || drive.model}>
                                  {friendly?.displayName || drive.model}
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                                {drive.mountPoint || 'Raw'} · S/N {drive.serialNumber}
                              </div>
                            </>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2.5 align-middle max-w-[260px]">
                        <div className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 flex-wrap">
                          <span className="truncate">
                            {drive.hardwareSpecs?.busInterfaceSpeed || drive.interface}
                          </span>
                          {linkWarn.downgraded && (
                            <span
                              title={linkWarn.reason}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700"
                            >
                              <AlertTriangle className="w-2.5 h-2.5" />
                              <span>LINK DOWNGRADE</span>
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate" title={controllerText}>
                          {controllerText}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-middle text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {drive.capacityGb !== null ? `${drive.capacityGb} GB` : 'N/A'}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {drive.usedPercentage !== null && drive.usedPercentage !== undefined
                            ? `${drive.usedPercentage}% used`
                            : 'Raw / N/A'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-middle text-right font-mono tabular-nums font-bold whitespace-nowrap">
                        <span
                          className={
                            drive.healthScore === null
                              ? 'text-slate-400'
                              : drive.healthScore >= 85
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : drive.healthScore >= 60
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {drive.healthScore !== null ? `${drive.healthScore}%` : 'N/A'}
                        </span>
                      </td>
                      {(() => {
                        const pred = predictionsById.get(drive.id);
                        const rulDays = pred?.estimatedRulDays ?? null;
                        const subParts: string[] = [];
                        if (pred?.percentageUsed !== null && pred?.percentageUsed !== undefined) {
                          subParts.push(
                            locale === 'en' ? `Wear ${pred.percentageUsed}%` : `마모 ${pred.percentageUsed}%`
                          );
                        }
                        if (pred?.tbwRemainingYears !== null && pred?.tbwRemainingYears !== undefined) {
                          subParts.push(
                            locale === 'en' ? `TBW ~${pred.tbwRemainingYears}y` : `TBW ${pred.tbwRemainingYears}년`
                          );
                        } else if (pred?.failureProb90dPct !== null && pred?.failureProb90dPct !== undefined) {
                          subParts.push(
                            locale === 'en'
                              ? `90d ${pred.failureProb90dPct.toFixed(1)}%`
                              : `90일 ${pred.failureProb90dPct.toFixed(1)}%`
                          );
                        }
                        const tooltipText = pred?.hasTelemetry
                          ? [
                              pred.primaryRiskFactor
                                ? `${locale === 'en' ? 'Primary factor' : '주요 인자'}: ${pred.primaryRiskFactor}`
                                : null,
                              pred.reliabilityIndexPct !== null
                                ? `${locale === 'en' ? 'Reliability' : '신뢰성'}: ${pred.reliabilityIndexPct}%`
                                : null,
                              pred.arrheniusAccelFactor !== null
                                ? `Arrhenius AF: ${pred.arrheniusAccelFactor}x`
                                : null
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : locale === 'en'
                          ? 'S.M.A.R.T. / NVMe telemetry unavailable'
                          : 'S.M.A.R.T. / NVMe 텔레메트리 미지원';

                        return (
                          <td
                            className="px-3 py-2.5 align-middle text-right font-mono tabular-nums whitespace-nowrap"
                            title={tooltipText}
                          >
                            <div
                              className={`font-bold ${
                                rulDays === null
                                  ? 'text-slate-400'
                                  : (pred?.riskGradeCode ?? 0) >= 3
                                  ? 'text-red-600 dark:text-red-400'
                                  : pred?.riskGradeCode === 2
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              }`}
                            >
                              {formatPredictedLifespanSummary(rulDays, locale)}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {subParts.length > 0
                                ? subParts.join(' · ')
                                : locale === 'en'
                                ? 'No S.M.A.R.T.'
                                : '센서 미지원'}
                            </div>
                          </td>
                        );
                      })()}
                      {(() => {
                        const fc = forecastsById.get(drive.id);
                        const prob = fc?.forecast90dPct ?? null;
                        const colorClass =
                          prob === null
                            ? 'text-slate-400'
                            : fc?.riskLevel === 'critical'
                            ? 'text-red-600 dark:text-red-400'
                            : fc?.riskLevel === 'elevated'
                            ? 'text-orange-600 dark:text-orange-400'
                            : fc?.riskLevel === 'watch'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400';
                        const modeLabel =
                          fc?.modelMode === 'hybrid_regression'
                            ? locale === 'en'
                              ? `Reg ${fc.slopePctPerDay !== null ? `${fc.slopePctPerDay >= 0 ? '+' : ''}${fc.slopePctPerDay.toFixed(2)}%/d` : ''}`
                              : `회귀 ${fc.slopePctPerDay !== null ? `${fc.slopePctPerDay >= 0 ? '+' : ''}${fc.slopePctPerDay.toFixed(2)}%/일` : ''}`
                            : fc?.modelMode === 'weibull_baseline'
                            ? 'Weibull'
                            : locale === 'en'
                            ? 'No data'
                            : '데이터 없음';
                        const tip = fc
                          ? `${locale === 'en' ? 'Samples' : '스냅샷'}: ${fc.historyPoints.length}${
                              fc.rSquared !== null ? ` · R²=${fc.rSquared.toFixed(2)}` : ''
                            }${
                              fc.daysToCritical50 !== null
                                ? ` · ${fc.thresholds.criticalPct}% ETA: ${fc.daysToCritical50}d`
                                : fc.daysToWarning20 !== null
                                ? ` · ${fc.thresholds.warningPct}% ETA: ${fc.daysToWarning20}d`
                                : ''
                            }`
                          : '';
                        return (
                          <td
                            className="px-3 py-2.5 align-middle text-right font-mono tabular-nums whitespace-nowrap"
                            title={tip}
                          >
                            <div className={`font-bold ${colorClass}`}>
                              {prob !== null ? `${prob.toFixed(1)}%` : 'N/A'}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {modeLabel}
                            </div>
                          </td>
                        );
                      })()}
                      <td className="px-3 py-2.5 align-middle text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                        <span
                          className={
                            drive.temperatureC === null
                              ? 'text-slate-400'
                              : drive.temperatureC >= 55
                              ? 'text-red-600 dark:text-red-400 font-bold'
                              : drive.temperatureC >= 48
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-800 dark:text-slate-200'
                          }
                        >
                          {drive.temperatureC !== null ? `${drive.temperatureC}°C` : 'N/A'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 align-middle text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {drive.powerOnHours !== null ? `${drive.powerOnHours.toLocaleString()}h` : 'N/A'}
                      </td>
                      <td className="px-3 py-2.5 align-middle text-right font-mono tabular-nums whitespace-nowrap">
                        {drive.smartAttributes.length === 0 ? (
                          <span className="text-slate-400">N/A</span>
                        ) : (
                          <span className={smartErrSum > 0 ? 'text-red-600 dark:text-red-400 font-bold' : 'text-slate-700 dark:text-slate-300'}>
                            {reallocated} / {pending}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onSelectDriveForScan(drive.id)}
                            className="min-h-[32px] px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold cursor-pointer"
                          >
                            {locale === 'en' ? 'Scan' : '검사'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenHardwareDetails(drive.id)}
                            className="min-h-[32px] px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            title={locale === 'en' ? 'Hardware specs' : '하드웨어 상세 스펙'}
                          >
                            <Cpu className="w-3 h-3" />
                            <span>{locale === 'en' ? 'Specs' : '스펙'}</span>
                          </button>
                          {drive.isExternal && (
                            <button
                              type="button"
                              onClick={() => onOpenUsbMatrix(drive.id)}
                              className="min-h-[32px] px-2 py-1 rounded border border-sky-500/40 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/30 text-[11px] font-semibold cursor-pointer"
                            >
                              USB
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
