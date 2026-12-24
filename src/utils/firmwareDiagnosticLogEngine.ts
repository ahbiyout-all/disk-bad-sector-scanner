import {
  DiskDrive,
  DriveSmartAttribute,
  SmartExtendedLogsResponse,
  SmartHistorySnapshot,
} from '../types';
import {
  StorageVendor,
  detectVendor,
  getVendorProfile,
} from './vendorDiagnostics';

export type FirmwareLogSeverity = 'critical' | 'error' | 'warning' | 'info';

export type FirmwareLogSource =
  | 'ata_error_log'
  | 'nvme_error_log'
  | 'selftest_log'
  | 'smart_delta'
  | 'smart_telemetry'
  | 'imported_raw';

export type FirmwareLogProtocol = 'ATA' | 'NVMe' | 'SCSI' | 'VENDOR' | 'UNSUPPORTED';

export interface FirmwareLogEntry {
  id: string;
  seq: number;
  source: FirmwareLogSource;
  protocol: FirmwareLogProtocol;
  severity: FirmwareLogSeverity;
  vendorKey: StorageVendor;
  logPageHex: string;
  errorCode: string;
  mnemonic: string;
  summary: string;
  decodedExplanation: string;
  lifeTimeHours: number | null;
  lba: number | null;
  statusReg: number | null;
  errorReg: number | null;
  commandReg: number | null;
  rawHex: string | null;
  timestampLabel: string;
  attributeId?: number;
}

export interface DecodedAtaRegisters {
  statusBits: string[];
  errorBits: string[];
  commandName: string;
  summaryText: string;
}

export interface FirmwareLogFilterState {
  severity: 'all' | FirmwareLogSeverity;
  source: 'all' | FirmwareLogSource;
  searchQuery: string;
  onlyWithLba: boolean;
}

export interface FirmwareLogSummary {
  total: number;
  critical: number;
  error: number;
  warning: number;
  info: number;
  withLbaCount: number;
  uniqueCodes: number;
}

export interface ParsedVendorLogResult {
  entries: FirmwareLogEntry[];
  parsedLines: number;
  skippedLines: number;
  detectedProtocol: FirmwareLogProtocol;
}

export interface BuildFirmwareStreamInput {
  drive: DiskDrive;
  nativeLogs?: SmartExtendedLogsResponse | null;
  smartSnapshots?: SmartHistorySnapshot[];
  importedEntries?: FirmwareLogEntry[];
}

const ATA_COMMAND_MAP: Record<number, string> = {
  0x20: 'READ SECTOR(S)',
  0x24: 'READ SECTOR(S) EXT',
  0x25: 'READ DMA EXT',
  0x29: 'READ MULTIPLE EXT',
  0x2f: 'READ LOG EXT',
  0x30: 'WRITE SECTOR(S)',
  0x34: 'WRITE SECTOR(S) EXT',
  0x35: 'WRITE DMA EXT',
  0x39: 'WRITE MULTIPLE EXT',
  0x3f: 'WRITE LOG EXT',
  0x40: 'READ VERIFY SECTOR(S)',
  0x42: 'READ VERIFY EXT',
  0x47: 'READ LOG DMA EXT',
  0x57: 'WRITE LOG DMA EXT',
  0x60: 'READ FPDMA QUEUED (NCQ)',
  0x61: 'WRITE FPDMA QUEUED (NCQ)',
  0xb0: 'SMART EXECUTE',
  0xc4: 'READ MULTIPLE',
  0xc5: 'WRITE MULTIPLE',
  0xc8: 'READ DMA',
  0xca: 'WRITE DMA',
  0xe7: 'FLUSH CACHE',
  0xea: 'FLUSH CACHE EXT',
  0xec: 'IDENTIFY DEVICE',
};

const ERROR_ATTR_IDS = new Set([
  1, 5, 7, 10, 11, 184, 187, 188, 196, 197, 198, 199, 200, 201,
]);

const THERMAL_ATTR_IDS = new Set([190, 194]);
const WEAR_ATTR_IDS = new Set([177, 202, 231, 232, 233]);

function toHexByte(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '--';
  return `0x${(Math.max(0, Math.floor(val)) & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

function parseRawNumber(rawValue: string | number | undefined): number {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) ? rawValue : 0;
  }
  if (!rawValue) return 0;
  const cleaned = String(rawValue).trim();
  const hexMatch = cleaned.match(/^0x([0-9a-f]+)$/i);
  if (hexMatch) {
    return Number.parseInt(hexMatch[1], 16) || 0;
  }
  const numMatch = cleaned.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return numMatch ? Number.parseFloat(numMatch[0]) : 0;
}

function extractPowerOnHours(drive: DiskDrive): number | null {
  if (typeof drive.powerOnHours === 'number' && Number.isFinite(drive.powerOnHours) && drive.powerOnHours >= 0) {
    return Math.round(drive.powerOnHours);
  }
  const attr = drive.smartAttributes.find((a) => a.id === 9);
  if (!attr) return null;
  const parsed = parseRawNumber(attr.raw);
  return parsed > 0 ? Math.round(parsed) : null;
}

export function inferDriveProtocol(drive: DiskDrive, nativeLogs?: SmartExtendedLogsResponse | null): FirmwareLogProtocol {
  if (nativeLogs?.protocol === 'ATA' || nativeLogs?.protocol === 'NVMe') {
    return nativeLogs.protocol;
  }
  const text = `${drive.interface || ''} ${drive.usbProtocol || ''} ${drive.type || ''} ${drive.model || ''}`.toUpperCase();
  if (text.includes('NVME') || text.includes('PCIE')) return 'NVMe';
  if (text.includes('SAS') || text.includes('SCSI')) return 'SCSI';
  if (text.includes('SATA') || text.includes('ATA') || text.includes('HDD') || text.includes('SSD')) return 'ATA';
  return 'VENDOR';
}

/**
 * Decodes ATA Status, Error, and Command register bytes into human-readable bit flags.
 */
export function decodeAtaErrorRegisters(
  statusReg: number | null,
  errorReg: number | null,
  commandReg: number | null
): DecodedAtaRegisters {
  const statusBits: string[] = [];
  if (statusReg !== null && Number.isFinite(statusReg)) {
    const s = statusReg & 0xff;
    if (s & 0x80) statusBits.push('BSY');
    if (s & 0x40) statusBits.push('DRDY');
    if (s & 0x20) statusBits.push('DF');
    if (s & 0x10) statusBits.push('DSC');
    if (s & 0x08) statusBits.push('DRQ');
    if (s & 0x04) statusBits.push('CORR');
    if (s & 0x02) statusBits.push('IDX');
    if (s & 0x01) statusBits.push('ERR');
  }

  const errorBits: string[] = [];
  if (errorReg !== null && Number.isFinite(errorReg)) {
    const e = errorReg & 0xff;
    if (e & 0x80) errorBits.push('ICRC/BBK');
    if (e & 0x40) errorBits.push('UNC');
    if (e & 0x20) errorBits.push('MC');
    if (e & 0x10) errorBits.push('IDNF');
    if (e & 0x08) errorBits.push('MCR');
    if (e & 0x04) errorBits.push('ABRT');
    if (e & 0x02) errorBits.push('NM');
    if (e & 0x01) errorBits.push('AMNF');
  }

  const cmdByte = commandReg !== null && Number.isFinite(commandReg) ? commandReg & 0xff : null;
  const commandName = cmdByte !== null
    ? ATA_COMMAND_MAP[cmdByte] || `VENDOR CMD ${toHexByte(cmdByte)}`
    : 'UNKNOWN CMD';

  const parts: string[] = [];
  if (statusReg !== null) parts.push(`STS ${toHexByte(statusReg)} [${statusBits.join('|') || 'CLEAR'}]`);
  if (errorReg !== null) parts.push(`ERR ${toHexByte(errorReg)} [${errorBits.join('|') || 'NONE'}]`);
  if (commandReg !== null) parts.push(`CMD ${toHexByte(commandReg)} (${commandName})`);

  return {
    statusBits,
    errorBits,
    commandName,
    summaryText: parts.join(' · ') || 'No register bytes captured',
  };
}

/**
 * Returns vendor- and protocol-specific diagnostic context for a low-level error code.
 */
export function decodeVendorSpecificErrorCode(
  vendorKey: StorageVendor,
  errorCode: string,
  protocol: FirmwareLogProtocol
): string {
  const code = errorCode.toUpperCase();
  const profile = getVendorProfile(vendorKey);
  const vendorLabel = profile.nameEn || vendorKey.toUpperCase();

  if (code.includes('UNC') || code.includes('MEDIA') || code === 'SMART-198' || code === 'SMART-187') {
    return `${vendorLabel} (${protocol}): Uncorrectable media read failure. Back up readable LBA ranges first, then verify whether Pending Sector (0xC5) clears via reallocation.`;
  }
  if (code.includes('ICRC') || code === 'SMART-199') {
    return `${vendorLabel} (${protocol}): Interface CRC checksum fault on SATA/bridge cable or host controller link. Reseat or replace data cable and monitor count stability.`;
  }
  if (code.includes('IDNF')) {
    return `${vendorLabel} (${protocol}): Requested LBA address was not found in controller translation map. May indicate corrupted FTL/servo table or truncated HPA/DCO sizing.`;
  }
  if (code.includes('ABRT') || code.includes('TIMEOUT') || code === 'SMART-188') {
    return `${vendorLabel} (${protocol}): Command aborted or exceeded firmware timeout window. Common during deep recovery retries, power droop, or unstable USB-SATA bridges.`;
  }
  if (code.includes('MDIE') || code.includes('NVME-01')) {
    return `${vendorLabel} (NVMe): Controller recorded a Media and Data Integrity Error in Log Page 0x02/0x01. Clone critical namespaces immediately and inspect NAND spare reserve.`;
  }
  if (code === 'SMART-05' || code === 'SMART-196' || code === 'SMART-197') {
    return `${vendorLabel} (${protocol}): Defect management table reported relocated or pending sectors. Track delta growth across successive snapshots.`;
  }
  if (code === 'SMART-184') {
    return `${vendorLabel} (${protocol}): End-to-End SRAM/DRAM buffer parity mismatch inside controller cache path.`;
  }
  if (code.startsWith('ST-')) {
    return `${vendorLabel} (${protocol}): Firmware self-test log entry (Log Page 0x06) captured directly from non-volatile drive storage.`;
  }
  if (code.includes('TEMP') || code === 'SMART-190' || code === 'SMART-194') {
    return `${vendorLabel} (${protocol}): Elevated operating temperature increases NAND retention decay and spindle bearing stress.`;
  }
  if (code.includes('SPARE') || code.includes('WEAR') || code === 'SMART-177' || code === 'SMART-231' || code === 'SMART-232' || code === 'SMART-233') {
    return `${vendorLabel} (${protocol}): Flash endurance/spare telemetry event reported by controller wear-leveling engine.`;
  }

  return `${vendorLabel} (${protocol}): Vendor-specific firmware diagnostic event logged under ${code}. Cross-check with ${profile.officialToolName}.`;
}

function classifyErrorSeverity(mnemonic: string, errorFlags: number): FirmwareLogSeverity {
  const upper = mnemonic.toUpperCase();
  if (upper.includes('UNC') || upper.includes('DF') || upper.includes('CRITICAL') || upper.includes('MDIE') || (errorFlags & 0x40)) {
    return 'critical';
  }
  if (upper.includes('IDNF') || upper.includes('ICRC') || upper.includes('ABRT') || upper.includes('AMNF') || (errorFlags & 0x95)) {
    return 'error';
  }
  if (upper.includes('TIMEOUT') || upper.includes('WARN') || upper.includes('RETRY')) {
    return 'warning';
  }
  return 'warning';
}

function formatAttributeCode(attr: DriveSmartAttribute): string {
  return `SMART-${attr.id.toString(10).padStart(2, '0')}`;
}

function formatAttributeHexPage(attrId: number): string {
  return `0x${(Math.max(0, attrId) & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

function formatSnapshotTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return 'Live';
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

/**
 * Builds the unified firmware diagnostic log stream strictly from real drive data:
 * native extended logs (0x01/0x06), snapshot deltas, current S.M.A.R.T. attributes,
 * and optional user-imported vendor diagnostic dumps.
 */
export function buildFirmwareDiagnosticStream({
  drive,
  nativeLogs,
  smartSnapshots = [],
  importedEntries = [],
}: BuildFirmwareStreamInput): FirmwareLogEntry[] {
  const vendorKey = detectVendor(drive);
  const protocol = inferDriveProtocol(drive, nativeLogs);
  const drivePoh = extractPowerOnHours(drive);
  const entries: FirmwareLogEntry[] = [];
  let seq = 1;

  // 1. Native firmware error logs (ATA Log 0x01 / NVMe Log 0x01)
  if (nativeLogs?.supported && nativeLogs.errorLogs.length > 0) {
    const source: FirmwareLogSource = nativeLogs.protocol === 'NVMe' ? 'nvme_error_log' : 'ata_error_log';
    for (const log of nativeLogs.errorLogs) {
      const code = (log.errorMnemonic || `ERR-${log.errorNumber}`).toUpperCase();
      const severity = classifyErrorSeverity(code, log.errorFlags);
      const decodedRegs = decodeAtaErrorRegisters(log.statusFlags, log.errorFlags, log.commandReg);
      entries.push({
        id: `fw-err-${log.errorNumber}-${log.lifeTimeHours}`,
        seq: seq++,
        source,
        protocol: nativeLogs.protocol,
        severity,
        vendorKey,
        logPageHex: '0x01',
        errorCode: code,
        mnemonic: log.errorMnemonic || code,
        summary: `Firmware error #${log.errorNumber}: ${log.errorMnemonic || code} (${decodedRegs.commandName})`,
        decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, code, nativeLogs.protocol),
        lifeTimeHours: Number.isFinite(log.lifeTimeHours) ? log.lifeTimeHours : drivePoh,
        lba: typeof log.lba === 'number' && Number.isFinite(log.lba) ? log.lba : null,
        statusReg: Number.isFinite(log.statusFlags) ? log.statusFlags : null,
        errorReg: Number.isFinite(log.errorFlags) ? log.errorFlags : null,
        commandReg: Number.isFinite(log.commandReg) ? log.commandReg : null,
        rawHex: `${toHexByte(log.statusFlags)} ${toHexByte(log.errorFlags)} ${toHexByte(log.commandReg)}`,
        timestampLabel: `${log.lifeTimeHours.toLocaleString()}h POH`,
      });
    }
  }

  // 2. Native Self-Test Log Page (0x06) entries
  if (nativeLogs?.supported && nativeLogs.selfTestLogs.length > 0) {
    for (const st of nativeLogs.selfTestLogs) {
      const severity: FirmwareLogSeverity =
        st.statusCode === 0x00
          ? 'info'
          : st.statusCode === 0x0f
          ? 'info'
          : st.statusCode === 0x01 || st.statusCode === 0x02
          ? 'warning'
          : 'critical';
      const code = `ST-0x${(st.statusCode & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
      entries.push({
        id: `fw-st-${st.index}-${st.lifeTimeHours}`,
        seq: seq++,
        source: 'selftest_log',
        protocol: nativeLogs.protocol,
        severity,
        vendorKey,
        logPageHex: '0x06',
        errorCode: code,
        mnemonic: st.statusText || code,
        summary: `Self-Test #${st.index} (${st.testType}): ${st.statusText}`,
        decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, code, nativeLogs.protocol),
        lifeTimeHours: Number.isFinite(st.lifeTimeHours) ? st.lifeTimeHours : drivePoh,
        lba: typeof st.failingLba === 'number' && Number.isFinite(st.failingLba) ? st.failingLba : null,
        statusReg: st.statusCode,
        errorReg: null,
        commandReg: 0xb0,
        rawHex: `0x06 ${toHexByte(st.statusCode)} ${toHexByte(st.remainingPct)}`,
        timestampLabel: `${st.lifeTimeHours.toLocaleString()}h POH`,
      });
    }
  }

  // 3. Real S.M.A.R.T. snapshot delta events for this drive
  const driveSnapshots = smartSnapshots
    .filter((s) => s.driveId === drive.id && Array.isArray(s.smartAttributes))
    .sort((a, b) => a.timestamp - b.timestamp);

  if (driveSnapshots.length >= 2) {
    for (let i = 1; i < driveSnapshots.length; i++) {
      const prev = driveSnapshots[i - 1];
      const curr = driveSnapshots[i];
      const prevMap = new Map(prev.smartAttributes.map((a) => [a.id, a]));
      for (const attr of curr.smartAttributes) {
        const prevAttr = prevMap.get(attr.id);
        if (!prevAttr) continue;
        const prevRaw = parseRawNumber(prevAttr.raw);
        const currRaw = parseRawNumber(attr.raw);
        if (ERROR_ATTR_IDS.has(attr.id) && currRaw > prevRaw) {
          const delta = currRaw - prevRaw;
          const code = `SMART-${attr.id.toString(10).padStart(2, '0')}`;
          entries.push({
            id: `delta-${curr.timestamp}-${attr.id}`,
            seq: seq++,
            source: 'smart_delta',
            protocol,
            severity: attr.id === 5 || attr.id === 197 || attr.id === 198 ? 'critical' : 'warning',
            vendorKey,
            logPageHex: formatAttributeHexPage(attr.id),
            errorCode: code,
            mnemonic: `DELTA +${delta}`,
            summary: `${attr.name} (ID ${attr.id}) increased from ${prevRaw} to ${currRaw} (+${delta})`,
            decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, code, protocol),
            lifeTimeHours: curr.powerOnHours ?? drivePoh,
            lba: null,
            statusReg: null,
            errorReg: null,
            commandReg: null,
            rawHex: null,
            timestampLabel: formatSnapshotTime(curr.timestamp),
            attributeId: attr.id,
          });
        }
      }
    }
  }

  // 4. Current live S.M.A.R.T. vendor/error telemetry flags
  for (const attr of drive.smartAttributes) {
    const rawNum = parseRawNumber(attr.raw);
    const isCriticalStatus = attr.status === 'critical';
    const isWarningStatus = attr.status === 'warning';
    const isErrorCounterActive = ERROR_ATTR_IDS.has(attr.id) && rawNum > 0;
    const isThermalHigh = THERMAL_ATTR_IDS.has(attr.id) && rawNum >= 50;
    const isWearAlert = WEAR_ATTR_IDS.has(attr.id) && attr.current <= 20;

    if (!isCriticalStatus && !isWarningStatus && !isErrorCounterActive && !isThermalHigh && !isWearAlert) {
      continue;
    }

    const code = formatAttributeCode(attr);
    const severity: FirmwareLogSeverity = isCriticalStatus || (attr.id === 198 && rawNum > 0) || (attr.id === 187 && rawNum > 0)
      ? 'critical'
      : isWarningStatus || isErrorCounterActive || isWearAlert
      ? 'warning'
      : 'info';

    entries.push({
      id: `smart-attr-${attr.id}`,
      seq: seq++,
      source: 'smart_telemetry',
      protocol,
      severity,
      vendorKey,
      logPageHex: formatAttributeHexPage(attr.id),
      errorCode: code,
      mnemonic: attr.status.toUpperCase(),
      summary: `${attr.name} (ID ${attr.id}): value ${attr.current}/${attr.worst} (thresh ${attr.threshold}), raw=${attr.raw}`,
      decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, code, protocol),
      lifeTimeHours: drivePoh,
      lba: null,
      statusReg: null,
      errorReg: null,
      commandReg: null,
      rawHex: `ID=${formatAttributeHexPage(attr.id)} CUR=${toHexByte(attr.current)} WST=${toHexByte(attr.worst)} THR=${toHexByte(attr.threshold)}`,
      timestampLabel: drivePoh !== null ? `${drivePoh.toLocaleString()}h POH` : 'Live',
      attributeId: attr.id,
    });
  }

  // 5. Imported vendor diagnostic entries
  for (const imp of importedEntries) {
    entries.push({
      ...imp,
      seq: seq++,
    });
  }

  const severityWeight: Record<FirmwareLogSeverity, number> = {
    critical: 0,
    error: 1,
    warning: 2,
    info: 3,
  };

  return entries.sort((a, b) => {
    const sw = severityWeight[a.severity] - severityWeight[b.severity];
    if (sw !== 0) return sw;
    if (a.lifeTimeHours !== null && b.lifeTimeHours !== null && a.lifeTimeHours !== b.lifeTimeHours) {
      return b.lifeTimeHours - a.lifeTimeHours;
    }
    return a.seq - b.seq;
  });
}

/**
 * Parses pasted or loaded vendor diagnostic log text (`smartctl -l error`, `nvme error-log`,
 * or raw hex register lines) into structured stream entries.
 */
export function parseRawVendorDiagnosticText(
  rawText: string,
  drive: DiskDrive
): ParsedVendorLogResult {
  const vendorKey = detectVendor(drive);
  const fallbackProtocol = inferDriveProtocol(drive);
  const lines = rawText.split(/\r?\n/);
  const entries: FirmwareLogEntry[] = [];
  let parsedLines = 0;
  let skippedLines = 0;
  let detectedProtocol: FirmwareLogProtocol = fallbackProtocol;

  let currentSmartctlErrorNum: number | null = null;
  let currentSmartctlPoh: number | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;

    // smartctl ATA Error header: "Error 12 occurred at disk power-on lifetime: 1420 hours"
    const smartctlHeader = trimmed.match(/Error\s+(\d+)\s+occurred\s+at\s+disk\s+power-on\s+lifetime:\s*(\d+)\s*hours/i);
    if (smartctlHeader) {
      detectedProtocol = 'ATA';
      currentSmartctlErrorNum = Number.parseInt(smartctlHeader[1], 10);
      currentSmartctlPoh = Number.parseInt(smartctlHeader[2], 10);
      parsedLines++;
      continue;
    }

    // smartctl ATA Error detail line: "Error: UNC at LBA = 0x01a2b3 = 107187" or "Error: ABRT ..."
    const smartctlErr = trimmed.match(/Error:\s*([A-Z0-9_/-]+)(?:.*?LBA\s*=\s*(?:0x[0-9a-f]+\s*=\s*)?(\d+|0x[0-9a-f]+))?/i);
    if (smartctlErr) {
      detectedProtocol = 'ATA';
      const mnemonic = smartctlErr[1].toUpperCase();
      const lba = smartctlErr[2] ? parseRawNumber(smartctlErr[2]) : null;
      const errNum = currentSmartctlErrorNum ?? entries.length + 1;
      const errorReg = mnemonic.includes('UNC') ? 0x40 : mnemonic.includes('IDNF') ? 0x10 : mnemonic.includes('ICRC') ? 0x80 : mnemonic.includes('ABRT') ? 0x04 : null;
      entries.push({
        id: `imp-ata-${errNum}-${idx}`,
        seq: idx + 1,
        source: 'imported_raw',
        protocol: 'ATA',
        severity: classifyErrorSeverity(mnemonic, errorReg ?? 0),
        vendorKey,
        logPageHex: '0x01',
        errorCode: mnemonic,
        mnemonic,
        summary: `Imported ATA Error #${errNum}: ${trimmed}`,
        decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, mnemonic, 'ATA'),
        lifeTimeHours: currentSmartctlPoh,
        lba,
        statusReg: errorReg !== null ? 0x51 : null,
        errorReg,
        commandReg: null,
        rawHex: errorReg !== null ? `0x51 ${toHexByte(errorReg)}` : null,
        timestampLabel: currentSmartctlPoh !== null ? `${currentSmartctlPoh.toLocaleString()}h POH` : `Line ${idx + 1}`,
      });
      parsedLines++;
      continue;
    }

    // nvme-cli error-log line: e.g. "error_count : 3 ... status_field : 0x4281 ... lba : 994812"
    const nvmeMatch = trimmed.match(/(?:error_count|err_cnt)\s*[:=]\s*(\d+)/i);
    if (nvmeMatch) {
      detectedProtocol = 'NVMe';
      const count = Number.parseInt(nvmeMatch[1], 10);
      const lbaMatch = trimmed.match(/\blba\s*[:=]\s*(0x[0-9a-f]+|\d+)/i);
      const statusMatch = trimmed.match(/status(?:_field)?\s*[:=]\s*(0x[0-9a-f]+|\d+)/i);
      const lba = lbaMatch ? parseRawNumber(lbaMatch[1]) : null;
      const statusVal = statusMatch ? parseRawNumber(statusMatch[1]) : null;
      entries.push({
        id: `imp-nvme-${count}-${idx}`,
        seq: idx + 1,
        source: 'imported_raw',
        protocol: 'NVMe',
        severity: lba !== null ? 'critical' : 'error',
        vendorKey,
        logPageHex: '0x01',
        errorCode: 'NVME-MDIE',
        mnemonic: 'NVME_ERR',
        summary: `Imported NVMe Error #${count}: ${trimmed}`,
        decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, 'NVME-MDIE', 'NVMe'),
        lifeTimeHours: null,
        lba,
        statusReg: statusVal,
        errorReg: null,
        commandReg: null,
        rawHex: statusVal !== null ? `STS=${toHexByte(statusVal)}` : null,
        timestampLabel: `Line ${idx + 1}`,
      });
      parsedLines++;
      continue;
    }

    // Generic register/LBA diagnostic line: STS=0x51 ERR=0x40 CMD=0x25 LBA=12345
    const genericMatch = trimmed.match(/(UNC|ICRC|IDNF|ABRT|AMNF|TIMEOUT|MDIE|ERR|STS|LBA\s*[:=#]\s*\d+)/i);
    if (genericMatch) {
      const stsMatch = trimmed.match(/\b(?:STS|STATUS)\s*[:=]\s*(0x[0-9a-f]+|\d+)/i);
      const errMatch = trimmed.match(/\b(?:ERR|ERROR)\s*[:=]\s*(0x[0-9a-f]+|\d+)/i);
      const cmdMatch = trimmed.match(/\b(?:CMD|COMMAND)\s*[:=]\s*(0x[0-9a-f]+|\d+)/i);
      const lbaMatch = trimmed.match(/\bLBA\s*[:=#]\s*(0x[0-9a-f]+|\d+)/i);
      const stsVal = stsMatch ? parseRawNumber(stsMatch[1]) : null;
      const errVal = errMatch ? parseRawNumber(errMatch[1]) : null;
      const cmdVal = cmdMatch ? parseRawNumber(cmdMatch[1]) : null;
      const lbaVal = lbaMatch ? parseRawNumber(lbaMatch[1]) : null;
      const code = genericMatch[1].toUpperCase().replace(/\s+/g, '');

      entries.push({
        id: `imp-raw-${idx}`,
        seq: idx + 1,
        source: 'imported_raw',
        protocol: fallbackProtocol,
        severity: classifyErrorSeverity(code, errVal ?? 0),
        vendorKey,
        logPageHex: 'RAW',
        errorCode: code.startsWith('LBA') ? 'LBA-EVT' : code,
        mnemonic: code.startsWith('LBA') ? 'LBA_EVENT' : code,
        summary: trimmed,
        decodedExplanation: decodeVendorSpecificErrorCode(vendorKey, code, fallbackProtocol),
        lifeTimeHours: null,
        lba: lbaVal,
        statusReg: stsVal,
        errorReg: errVal,
        commandReg: cmdVal,
        rawHex: stsVal !== null || errVal !== null || cmdVal !== null
          ? `${toHexByte(stsVal)} ${toHexByte(errVal)} ${toHexByte(cmdVal)}`
          : null,
        timestampLabel: `Line ${idx + 1}`,
      });
      parsedLines++;
    } else {
      skippedLines++;
    }
  }

  return {
    entries,
    parsedLines,
    skippedLines,
    detectedProtocol,
  };
}

/**
 * Filters firmware diagnostic log entries by severity, source, LBA presence, and free-text query.
 */
export function filterFirmwareDiagnosticEntries(
  entries: FirmwareLogEntry[],
  filter: FirmwareLogFilterState
): FirmwareLogEntry[] {
  const q = filter.searchQuery.trim().toLowerCase();
  return entries.filter((entry) => {
    if (filter.severity !== 'all' && entry.severity !== filter.severity) {
      return false;
    }
    if (filter.source !== 'all' && entry.source !== filter.source) {
      return false;
    }
    if (filter.onlyWithLba && entry.lba === null) {
      return false;
    }
    if (q) {
      const haystack = [
        entry.errorCode,
        entry.mnemonic,
        entry.summary,
        entry.logPageHex,
        entry.rawHex || '',
        entry.lba !== null ? String(entry.lba) : '',
        entry.attributeId !== undefined ? String(entry.attributeId) : '',
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Computes summary counts across the current firmware diagnostic stream.
 */
export function summarizeFirmwareDiagnosticStream(
  entries: FirmwareLogEntry[]
): FirmwareLogSummary {
  const codes = new Set<string>();
  let critical = 0;
  let error = 0;
  let warning = 0;
  let info = 0;
  let withLbaCount = 0;

  for (const e of entries) {
    codes.add(e.errorCode);
    if (e.severity === 'critical') critical++;
    else if (e.severity === 'error') error++;
    else if (e.severity === 'warning') warning++;
    else info++;
    if (e.lba !== null) withLbaCount++;
  }

  return {
    total: entries.length,
    critical,
    error,
    warning,
    info,
    withLbaCount,
    uniqueCodes: codes.size,
  };
}

/**
 * Serializes the firmware diagnostic stream to downloadable JSON or structured plain-text log output.
 */
export function exportFirmwareDiagnosticStream(
  entries: FirmwareLogEntry[],
  drive: DiskDrive,
  format: 'json' | 'log'
): string {
  const summary = summarizeFirmwareDiagnosticStream(entries);
  if (format === 'json') {
    return JSON.stringify(
      {
        drive: {
          id: drive.id,
          model: drive.model,
          serial: drive.serialNumber,
          firmware: drive.firmware,
          protocol: inferDriveProtocol(drive),
        },
        exportedAt: new Date().toISOString(),
        summary,
        entries,
      },
      null,
      2
    );
  }

  const header = [
    `# Firmware Diagnostic Log Stream`,
    `# Drive: ${drive.model} (FW: ${drive.firmware || 'N/A'}, SN: ${drive.serialNumber || 'N/A'})`,
    `# Total: ${summary.total} | Critical: ${summary.critical} | Error: ${summary.error} | Warning: ${summary.warning} | Info: ${summary.info}`,
    `#`,
  ];

  const rows = entries.map((e) => {
    const lbaPart = e.lba !== null ? ` LBA=${e.lba}` : '';
    const regPart = e.rawHex ? ` REG=[${e.rawHex}]` : '';
    return `[#${String(e.seq).padStart(3, '0')}] [${e.severity.toUpperCase()}] [${e.protocol}/${e.logPageHex}] ${e.errorCode} (${e.timestampLabel})${lbaPart}${regPart} :: ${e.summary}`;
  });

  return [...header, ...rows].join('\n');
}
