import React, { useEffect, useMemo, useState, useRef } from 'react';
import {
  Terminal,
  RefreshCw,
  Upload,
  Download,
  Copy,
  Check,
  Search,
  Pause,
  Play,
  Trash2,
  AlertOctagon,
  AlertTriangle,
  Info,
  X,
  RotateCcw,
  Crosshair,
  Binary,
  FileSearch,
  Wrench,
} from 'lucide-react';
import {
  DiskDrive,
  SmartExtendedLogsResponse,
  SmartHistorySnapshot,
} from '../../types';
import { detectVendor, getVendorProfile } from '../../utils/vendorDiagnostics';
import { buildRepairRangeForLba } from '../../utils/sectorGridViewport';
import {
  FirmwareLogEntry,
  FirmwareLogFilterState,
  FirmwareLogSeverity,
  FirmwareLogSource,
  buildFirmwareDiagnosticStream,
  decodeAtaErrorRegisters,
  exportFirmwareDiagnosticStream,
  filterFirmwareDiagnosticEntries,
  inferDriveProtocol,
  parseRawVendorDiagnosticText,
  summarizeFirmwareDiagnosticStream,
} from '../../utils/firmwareDiagnosticLogEngine';

export interface FirmwareDiagnosticLogStreamProps {
  drive: DiskDrive;
  nativeLogs?: SmartExtendedLogsResponse | null;
  smartSnapshots?: SmartHistorySnapshot[];
  isTauriRuntime?: boolean;
  locale?: 'ko' | 'en';
  onRefresh?: () => void;
  onInspectLbaInGrid?: (lba: number) => void;
  onOpenHexInspector?: (lba: number) => void;
  onTraceLbaFile?: (lba: number) => void;
  onOpenRepairRange?: (range: { startLba: number; endLba: number }) => void;
}

const DEFAULT_FILTER: FirmwareLogFilterState = {
  severity: 'all',
  source: 'all',
  searchQuery: '',
  onlyWithLba: false,
};

function getSeverityStyle(severity: FirmwareLogSeverity): {
  text: string;
  bg: string;
  labelEn: string;
  labelKo: string;
} {
  switch (severity) {
    case 'critical':
      return {
        text: 'text-red-600 dark:text-red-400',
        bg: 'bg-red-50/70 dark:bg-red-950/30',
        labelEn: 'CRIT',
        labelKo: '치명',
      };
    case 'error':
      return {
        text: 'text-orange-600 dark:text-orange-400',
        bg: 'bg-orange-50/60 dark:bg-orange-950/25',
        labelEn: 'ERR',
        labelKo: '오류',
      };
    case 'warning':
      return {
        text: 'text-amber-600 dark:text-amber-400',
        bg: 'bg-amber-50/50 dark:bg-amber-950/20',
        labelEn: 'WARN',
        labelKo: '경고',
      };
    default:
      return {
        text: 'text-blue-600 dark:text-blue-400',
        bg: 'bg-blue-50/40 dark:bg-blue-950/20',
        labelEn: 'INFO',
        labelKo: '정보',
      };
  }
}

function getSourceLabel(source: FirmwareLogSource, en: boolean): string {
  switch (source) {
    case 'ata_error_log':
      return en ? 'ATA 01h' : 'ATA 01h';
    case 'nvme_error_log':
      return en ? 'NVMe 01h' : 'NVMe 01h';
    case 'selftest_log':
      return en ? 'Self-Test 06h' : '자가진단 06h';
    case 'smart_delta':
      return en ? 'SMART Delta' : 'SMART 변화';
    case 'smart_telemetry':
      return en ? 'Telemetry' : '실시간 지표';
    case 'imported_raw':
      return en ? 'Imported' : '가져옴';
  }
}

function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const FirmwareDiagnosticLogStream: React.FC<FirmwareDiagnosticLogStreamProps> = ({
  drive,
  nativeLogs = null,
  smartSnapshots = [],
  isTauriRuntime = false,
  locale = 'ko',
  onRefresh,
  onInspectLbaInGrid,
  onOpenHexInspector,
  onTraceLbaFile,
  onOpenRepairRange,
}) => {
  const en = locale === 'en';
  const vendorKey = detectVendor(drive);
  const vendorProfile = getVendorProfile(vendorKey);
  const protocol = inferDriveProtocol(drive, nativeLogs);

  const [filter, setFilter] = useState<FirmwareLogFilterState>(DEFAULT_FILTER);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [showImportDrawer, setShowImportDrawer] = useState<boolean>(false);
  const [rawImportText, setRawImportText] = useState<string>('');
  const [importedEntries, setImportedEntries] = useState<FirmwareLogEntry[]>([]);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const frozenSnapshotRef = useRef<FirmwareLogEntry[] | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const copyTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
        copyTimeoutRef.current = null;
      }
    };
  }, []);

  const liveEntries = useMemo(
    () =>
      buildFirmwareDiagnosticStream({
        drive,
        nativeLogs,
        smartSnapshots,
        importedEntries,
      }),
    [drive, nativeLogs, smartSnapshots, importedEntries]
  );

  const allEntries = isPaused && frozenSnapshotRef.current ? frozenSnapshotRef.current : liveEntries;
  const summary = useMemo(() => summarizeFirmwareDiagnosticStream(allEntries), [allEntries]);
  const filteredEntries = useMemo(
    () => filterFirmwareDiagnosticEntries(allEntries, filter),
    [allEntries, filter]
  );

  const selectedEntry = useMemo(() => {
    if (selectedEntryId) {
      const exact = filteredEntries.find((e) => e.id === selectedEntryId);
      if (exact) return exact;
    }
    return filteredEntries[0] ?? null;
  }, [filteredEntries, selectedEntryId]);

  const decodedRegs = useMemo(() => {
    if (!selectedEntry) return null;
    if (
      selectedEntry.statusReg === null &&
      selectedEntry.errorReg === null &&
      selectedEntry.commandReg === null
    ) {
      return null;
    }
    return decodeAtaErrorRegisters(
      selectedEntry.statusReg,
      selectedEntry.errorReg,
      selectedEntry.commandReg
    );
  }, [selectedEntry]);

  const handleTogglePause = () => {
    if (!isPaused) {
      frozenSnapshotRef.current = liveEntries;
      setIsPaused(true);
    } else {
      frozenSnapshotRef.current = null;
      setIsPaused(false);
    }
  };

  const handleParseImport = () => {
    const trimmed = rawImportText.trim();
    if (!trimmed) return;
    const result = parseRawVendorDiagnosticText(trimmed, drive);
    if (result.entries.length === 0) {
      setImportNotice(
        en
          ? `No recognizable error records found (${result.skippedLines} lines skipped).`
          : `인식 가능한 오류 로그 줄이 없습니다 (${result.skippedLines}줄 건너뜀).`
      );
      return;
    }
    setImportedEntries((prev) => [...result.entries, ...prev]);
    setRawImportText('');
    setShowImportDrawer(false);
    setSelectedEntryId(result.entries[0].id);
    setImportNotice(
      en
        ? `Imported ${result.entries.length} ${result.detectedProtocol} diagnostic entries.`
        : `${result.detectedProtocol} 펌웨어 진단 항목 ${result.entries.length}건을 불러왔습니다.`
    );
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (!isMountedRef.current) return;
      if (typeof reader.result === 'string') {
        setRawImportText(reader.result);
        setShowImportDrawer(true);
      }
    };
    reader.onerror = () => {
      if (!isMountedRef.current) return;
      setImportNotice(
        en
          ? `Failed to read log file "${file.name}".`
          : `로그 파일 "${file.name}" 읽기에 실패했습니다.`
      );
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleExport = (format: 'json' | 'log') => {
    const safeModel = (drive.model || 'drive').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 32);
    const content = exportFirmwareDiagnosticStream(filteredEntries, drive, format);
    const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8';
    triggerTextDownload(content, `firmware_diag_${safeModel}.${format}`, mime);
  };

  const handleCopyText = async (text: string, token: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      if (!isMountedRef.current) return;
      setCopiedId(token);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => {
        copyTimeoutRef.current = null;
        if (isMountedRef.current) {
          setCopiedId((prev) => (prev === token ? null : prev));
        }
      }, 1500);
    } catch {
      // Clipboard write may be denied inside restricted iframes
    }
  };

  const hasActiveFilter =
    filter.severity !== 'all' ||
    filter.source !== 'all' ||
    filter.onlyWithLba ||
    filter.searchQuery.trim().length > 0;

  return (
    <section
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 sm:p-4 shadow-xs space-y-3"
      aria-label={en ? 'Firmware diagnostic log stream viewer' : '펌웨어 진단 로그 스트림 뷰어'}
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-200 dark:border-slate-800">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-1.5 whitespace-nowrap">
              <Terminal className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
              <span>
                {en
                  ? 'Firmware Diagnostic Log Stream'
                  : '펌웨어 진단 로그 스트림'}
              </span>
            </h3>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {vendorProfile.nameEn} · {protocol}
            </span>
            {drive.firmware && (
              <>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  FW {drive.firmware}
                </span>
              </>
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {isTauriRuntime && nativeLogs?.supported
              ? en
                ? 'Live stream combining ATA/NVMe firmware logs (01h/06h), S.M.A.R.T. deltas, and active error telemetry.'
                : 'ATA/NVMe 펌웨어 로그(01h/06h), S.M.A.R.T. 변화 이력 및 활성 오류 지표를 실시간 통합 스트림으로 표시합니다.'
              : en
              ? 'Inspects drive S.M.A.R.T. error telemetry, snapshot deltas, and imported smartctl / nvme error-log dumps.'
              : '실제 S.M.A.R.T. 오류 지표, 스냅샷 변화 이력 및 가져온 smartctl / nvme error-log 덤프를 분석합니다.'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            onClick={handleTogglePause}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isPaused
                ? 'bg-amber-600 text-white border-amber-500'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            {isPaused ? <Play className="w-3 h-3 shrink-0" /> : <Pause className="w-3 h-3 shrink-0" />}
            <span>{isPaused ? (en ? 'Resume' : '재개') : (en ? 'Freeze' : '일시정지')}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowImportDrawer((prev) => !prev)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3 h-3 shrink-0" />
            <span>{en ? 'Import Log' : '로그 가져오기'}</span>
          </button>

          <button
            type="button"
            disabled={filteredEntries.length === 0}
            onClick={() => handleExport('log')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            title={en ? 'Export filtered stream as .log' : '필터된 스트림을 .log 파일로 내보내기'}
          >
            <Download className="w-3 h-3 shrink-0" />
            <span>.LOG</span>
          </button>

          <button
            type="button"
            disabled={filteredEntries.length === 0}
            onClick={() => handleExport('json')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            title={en ? 'Export filtered stream as .json' : '필터된 스트림을 .json 파일로 내보내기'}
          >
            <Download className="w-3 h-3 shrink-0" />
            <span>.JSON</span>
          </button>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3 shrink-0" />
              <span>{en ? 'Refresh' : '새로고침'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline KPI Strip (unboxed, tabular numerals) */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
        <span>
          {en ? 'Events' : '전체'}: <strong className="text-slate-900 dark:text-slate-100">{summary.total}</strong>
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
        <span className={summary.critical > 0 ? 'text-red-600 dark:text-red-400 font-bold' : ''}>
          {en ? 'Critical' : '치명'}: {summary.critical}
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
        <span className={summary.error > 0 ? 'text-orange-600 dark:text-orange-400 font-bold' : ''}>
          {en ? 'Errors' : '오류'}: {summary.error}
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
        <span className={summary.warning > 0 ? 'text-amber-600 dark:text-amber-400 font-bold' : ''}>
          {en ? 'Warnings' : '경고'}: {summary.warning}
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
        <span>
          {en ? 'With LBA' : 'LBA 포함'}: {summary.withLbaCount}
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
        <span>
          {en ? 'Codes' : '코드 종류'}: {summary.uniqueCodes}
        </span>
      </div>

      {importNotice && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-cyan-200 dark:border-cyan-900/60 bg-cyan-50/70 dark:bg-cyan-950/30 text-[11px] text-cyan-800 dark:text-cyan-200">
          <span>{importNotice}</span>
          <button
            type="button"
            onClick={() => setImportNotice(null)}
            className="text-cyan-600 dark:text-cyan-400 hover:opacity-75 cursor-pointer"
            aria-label={en ? 'Dismiss notice' : '알림 닫기'}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible Raw Vendor Log Importer */}
      {showImportDrawer && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
              {en
                ? 'Paste smartctl -l error / nvme error-log / raw hex register lines'
                : 'smartctl -l error / nvme error-log / 원시 레지스터 로그 붙여넣기'}
            </span>
            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.log,.dump"
                onChange={handleFileImport}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-2 py-0.5 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                {en ? 'Load File' : '파일 선택'}
              </button>
              <button
                type="button"
                onClick={() => setShowImportDrawer(false)}
                className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                aria-label={en ? 'Close importer' : '가져오기 닫기'}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <textarea
            value={rawImportText}
            onChange={(e) => setRawImportText(e.target.value)}
            rows={4}
            placeholder={
              en
                ? 'Error 12 occurred at disk power-on lifetime: 1420 hours\nError: UNC at LBA = 0x01a2b3 = 107187\nSTS=0x51 ERR=0x40 CMD=0x25 LBA=107187'
                : 'Error 12 occurred at disk power-on lifetime: 1420 hours\nError: UNC at LBA = 0x01a2b3 = 107187\nSTS=0x51 ERR=0x40 CMD=0x25 LBA=107187'
            }
            className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-[11px] font-mono text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
          />

          <div className="flex items-center justify-between gap-2">
            {importedEntries.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setImportedEntries([]);
                  setImportNotice(en ? 'Cleared imported entries.' : '가져온 로그 항목을 비웠습니다.');
                }}
                className="inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400 hover:underline cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>{en ? `Clear imported (${importedEntries.length})` : `가져온 로그 비우기 (${importedEntries.length})`}</span>
              </button>
            ) : (
              <span />
            )}

            <button
              type="button"
              disabled={!rawImportText.trim()}
              onClick={handleParseImport}
              className="px-3 py-1 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              {en ? 'Parse into Stream' : '스트림에 추가'}
            </button>
          </div>
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filter.searchQuery}
            onChange={(e) => setFilter((prev) => ({ ...prev, searchQuery: e.target.value }))}
            placeholder={
              en
                ? 'Search code, LBA, mnemonic, hex...'
                : '코드, LBA, 니모닉, 레지스터 검색...'
            }
            aria-label={en ? 'Filter firmware diagnostic logs' : '펌웨어 진단 로그 검색'}
            className="w-full pl-8 pr-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
          />
        </div>

        <select
          value={filter.severity}
          onChange={(e) =>
            setFilter((prev) => ({
              ...prev,
              severity: e.target.value as 'all' | FirmwareLogSeverity,
            }))
          }
          aria-label={en ? 'Filter by severity' : '심각도 필터'}
          className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
        >
          <option value="all">{en ? 'All Severities' : '전체 심각도'}</option>
          <option value="critical">{en ? 'Critical' : '치명'}</option>
          <option value="error">{en ? 'Error' : '오류'}</option>
          <option value="warning">{en ? 'Warning' : '경고'}</option>
          <option value="info">{en ? 'Info' : '정보'}</option>
        </select>

        <select
          value={filter.source}
          onChange={(e) =>
            setFilter((prev) => ({
              ...prev,
              source: e.target.value as 'all' | FirmwareLogSource,
            }))
          }
          aria-label={en ? 'Filter by log source' : '로그 소스 필터'}
          className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
        >
          <option value="all">{en ? 'All Sources' : '전체 소스'}</option>
          <option value="ata_error_log">ATA Error (01h)</option>
          <option value="nvme_error_log">NVMe Error (01h)</option>
          <option value="selftest_log">{en ? 'Self-Test (06h)' : 'Self-Test (06h)'}</option>
          <option value="smart_delta">{en ? 'SMART Delta' : 'SMART 변화'}</option>
          <option value="smart_telemetry">{en ? 'Telemetry' : '실시간 지표'}</option>
          <option value="imported_raw">{en ? 'Imported' : '가져옴'}</option>
        </select>

        <button
          type="button"
          onClick={() => setFilter((prev) => ({ ...prev, onlyWithLba: !prev.onlyWithLba }))}
          aria-pressed={filter.onlyWithLba}
          className={`px-2 py-1 rounded border font-mono transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            filter.onlyWithLba
              ? 'bg-cyan-600 text-white border-cyan-500 font-semibold'
              : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          {en ? 'LBA Only' : 'LBA만'}
        </button>

        {hasActiveFilter && (
          <button
            type="button"
            onClick={() => setFilter(DEFAULT_FILTER)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{en ? 'Reset' : '초기화'}</span>
          </button>
        )}
      </div>

      {/* Main Stream + Decoder Split */}
      {filteredEntries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/40 p-6 text-center space-y-1.5">
          <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <Info className="w-4 h-4 text-blue-500 shrink-0" />
            <span>
              {hasActiveFilter
                ? en
                  ? 'No diagnostic entries match the current filters'
                  : '현재 필터 조건에 일치하는 진단 로그가 없습니다'
                : en
                ? 'No low-level firmware errors recorded for this drive'
                : '이 드라이브에서 기록된 저수준 펌웨어 오류가 없습니다'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {hasActiveFilter
              ? en
                ? 'Reset filters or broaden the search query to inspect other entries.'
                : '필터를 초기화하거나 검색어를 변경해 다른 항목을 확인하세요.'
              : en
              ? 'Active S.M.A.R.T. alerts, snapshot deltas, native 01h/06h logs, or imported smartctl/nvme dumps appear here.'
              : '활성 S.M.A.R.T. 경고, 스냅샷 변화, 네이티브 01h/06h 로그 또는 가져온 smartctl/nvme 덤프가 여기에 표시됩니다.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
          {/* Stream Table */}
          <div className="xl:col-span-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden">
            <div className="max-h-72 overflow-y-auto overflow-x-auto">
              <table className="w-full text-left text-[11px] font-mono tabular-nums">
                <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-[10px] uppercase text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-2 py-1.5 font-semibold">#</th>
                    <th className="px-2 py-1.5 font-semibold">{en ? 'Sev' : '등급'}</th>
                    <th className="px-2 py-1.5 font-semibold">{en ? 'Source' : '소스'}</th>
                    <th className="px-2 py-1.5 font-semibold">{en ? 'Code' : '코드'}</th>
                    <th className="px-2 py-1.5 font-semibold">{en ? 'Summary' : '요약'}</th>
                    <th className="px-2 py-1.5 font-semibold text-right">LBA</th>
                    <th className="px-2 py-1.5 font-semibold text-right">{en ? 'Time' : '시점'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                  {filteredEntries.map((entry) => {
                    const sev = getSeverityStyle(entry.severity);
                    const isSelected = selectedEntry?.id === entry.id;
                    return (
                      <tr
                        key={entry.id}
                        onClick={() => setSelectedEntryId(entry.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-cyan-50 dark:bg-cyan-950/50'
                            : 'hover:bg-white dark:hover:bg-slate-900/70'
                        }`}
                      >
                        <td className="px-2 py-1.5 text-slate-400 whitespace-nowrap">
                          {String(entry.seq).padStart(2, '0')}
                        </td>
                        <td className={`px-2 py-1.5 font-bold whitespace-nowrap ${sev.text}`}>
                          {en ? sev.labelEn : sev.labelKo}
                        </td>
                        <td className="px-2 py-1.5 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {getSourceLabel(entry.source, en)}
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {entry.errorCode}
                        </td>
                        <td className="px-2 py-1.5 text-slate-700 dark:text-slate-300 font-sans max-w-[260px] truncate">
                          {entry.summary}
                        </td>
                        <td className="px-2 py-1.5 text-right whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {entry.lba !== null ? entry.lba.toLocaleString() : '-'}
                        </td>
                        <td className="px-2 py-1.5 text-right whitespace-nowrap text-slate-500 dark:text-slate-400">
                          {entry.timestampLabel}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Low-Level Decoder Inspector */}
          {selectedEntry && (
            <aside className="xl:col-span-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 p-3 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-mono font-bold text-slate-900 dark:text-slate-100">
                    {selectedEntry.severity === 'critical' || selectedEntry.severity === 'error' ? (
                      <AlertOctagon className={`w-3.5 h-3.5 shrink-0 ${getSeverityStyle(selectedEntry.severity).text}`} />
                    ) : selectedEntry.severity === 'warning' ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-500" />
                    ) : (
                      <Info className="w-3.5 h-3.5 shrink-0 text-blue-500" />
                    )}
                    <span className="truncate">{selectedEntry.errorCode}</span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                    {selectedEntry.protocol} · Page {selectedEntry.logPageHex} · {getSourceLabel(selectedEntry.source, en)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyText(
                      `${selectedEntry.errorCode} | ${selectedEntry.summary}${
                        selectedEntry.lba !== null ? ` | LBA=${selectedEntry.lba}` : ''
                      }${selectedEntry.rawHex ? ` | REG=${selectedEntry.rawHex}` : ''}`,
                      selectedEntry.id
                    )
                  }
                  className="p-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer shrink-0"
                  title={en ? 'Copy entry details' : '항목 상세 복사'}
                >
                  {copiedId === selectedEntry.id ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed">
                {selectedEntry.summary}
              </div>

              <div className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {en ? 'Vendor Decoder Analysis' : '제조사 컨트롤러 분석'}
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  {selectedEntry.decodedExplanation}
                </p>
              </div>

              {decodedRegs && (
                <div className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 space-y-1 font-mono text-[10.5px] tabular-nums">
                  <div className="font-sans text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {en ? 'Register Bitfield Decode' : '레지스터 비트 디코드'}
                  </div>
                  <div className="text-slate-700 dark:text-slate-200 break-words">
                    {decodedRegs.summaryText}
                  </div>
                </div>
              )}

              {(selectedEntry.lba !== null || selectedEntry.rawHex) && (
                <div className="grid grid-cols-1 gap-1 font-mono text-[10.5px] tabular-nums text-slate-600 dark:text-slate-300">
                  {selectedEntry.lba !== null && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">LBA</span>
                      <span>
                        {selectedEntry.lba.toLocaleString()} (0x{selectedEntry.lba.toString(16).toUpperCase()})
                      </span>
                    </div>
                  )}
                  {selectedEntry.rawHex && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">RAW HEX</span>
                      <span>{selectedEntry.rawHex}</span>
                    </div>
                  )}
                </div>
              )}

              {selectedEntry.lba !== null &&
                (onInspectLbaInGrid || onOpenHexInspector || onTraceLbaFile || onOpenRepairRange) && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {en ? 'Jump to Tool' : '도구로 바로 이동'}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {onInspectLbaInGrid && (
                        <button
                          type="button"
                          onClick={() => onInspectLbaInGrid(selectedEntry.lba!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[10.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Crosshair className="w-3 h-3 shrink-0" />
                          <span>{en ? 'Grid' : '표면 지도'}</span>
                        </button>
                      )}
                      {onOpenHexInspector && (
                        <button
                          type="button"
                          onClick={() => onOpenHexInspector(selectedEntry.lba!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-[10.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Binary className="w-3 h-3 shrink-0" />
                          <span>{en ? 'Hex' : '원본 보기'}</span>
                        </button>
                      )}
                      {onTraceLbaFile && (
                        <button
                          type="button"
                          onClick={() => onTraceLbaFile(selectedEntry.lba!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-[10.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <FileSearch className="w-3 h-3 shrink-0" />
                          <span>{en ? 'Trace' : '파일 추적'}</span>
                        </button>
                      )}
                      {onOpenRepairRange && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenRepairRange(
                              buildRepairRangeForLba(selectedEntry.lba!, drive.totalSectors)
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Wrench className="w-3 h-3 shrink-0" />
                          <span>{en ? 'Repair' : '수복 도구'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
            </aside>
          )}
        </div>
      )}
    </section>
  );
};
