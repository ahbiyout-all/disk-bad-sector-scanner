import {
  DiskDrive,
  DriveSmartAttribute,
  SmartThresholdComparison
} from '../types';
import { safeStorage } from './safeStorage';
import { detectVendor, getVendorProfile, StorageVendor } from './vendorDiagnostics';
import {
  MatchedSmartDriveRuleInfo,
  matchSmartDriveRule,
  SMART_DRIVE_FAMILY_RULES,
  SmartCheckEvaluateBy,
  SmartDriveRuleDefinition,
  SmartRawDecodeKind,
  SmartVendorOverrideDef
} from './smartDriveDatabase';

export type {
  MatchedSmartDriveRuleInfo,
  SmartCheckEvaluateBy,
  SmartDriveRuleDefinition,
  SmartRawDecodeKind,
  SmartVendorOverrideDef
};
export { matchSmartDriveRule, SMART_DRIVE_FAMILY_RULES };

export type SmartAttributeSourceKind =
  | 'user_custom'
  | 'vendor_specific'
  | 'standard_ata'
  | 'unknown_vendor';

export interface SmartAttributeDefinition {
  id: number;
  name: string;
  nameKo: string;
  descriptionKo: string;
  decoder: SmartRawDecodeKind;
  defaultMode: SmartThresholdComparison;
  defaultWarning: number | null;
  defaultCritical: number | null;
  evaluateBy?: SmartCheckEvaluateBy;
  vendorOverrides?: Partial<Record<StorageVendor, SmartVendorOverrideDef>>;
}

export interface SmartRaw48DecodeResult {
  bytesLe: [number, number, number, number, number, number];
  hexBytesLe: string;
  hexBytesBe: string;
  rawHexNormalized: string;
  u48: number;
  u32Lo: number;
  u16Hi: number;
  words: [number, number, number];
  primaryNumericValue: number | null;
  unitSummary: string;
  decoderKind: SmartRawDecodeKind;
  unknownHints: string[];
}

export interface UserSmartAliasRecord {
  key: string;
  scope: 'vendor' | 'global';
  vendor?: StorageVendor;
  attributeId: number;
  customName: string;
  memo: string;
  updatedAt: number;
}

export interface ResolvedSmartAttributeInfo {
  attributeId: number;
  hexId: string;
  resolvedName: string;
  resolvedNameKo: string;
  descriptionKo: string;
  originalNativeName: string;
  sourceKind: SmartAttributeSourceKind;
  sourceLabel: string;
  vendorKey: StorageVendor;
  vendorDisplayName: string;
  isUnknown: boolean;
  isVendorSpecificMatch: boolean;
  evaluateBy: SmartCheckEvaluateBy;
  matchedDriveRule?: MatchedSmartDriveRuleInfo;
  decodedRaw: SmartRaw48DecodeResult;
  userAlias?: UserSmartAliasRecord;
  recommendedMode: SmartThresholdComparison;
  recommendedWarning: number | null;
  recommendedCritical: number | null;
}

const CUSTOM_SMART_ALIASES_STORAGE_KEY = 'disk_smart_custom_aliases_v1';

import { EXTENDED_SMART_DEFINITIONS } from "./smartCatalog/smartDefinitions";

export { EXTENDED_SMART_DEFINITIONS };

const DEFINITIONS_BY_ID = new Map<number, SmartAttributeDefinition>(
  EXTENDED_SMART_DEFINITIONS.map(def => [def.id, def])
);

export function getSmartDefinitionById(id: number): SmartAttributeDefinition | undefined {
  return DEFINITIONS_BY_ID.get(id);
}

export function extract48BitRawBytesLe(
  attr?: Pick<DriveSmartAttribute, 'raw' | 'rawHex'>
): [number, number, number, number, number, number] {
  if (!attr) return [0, 0, 0, 0, 0, 0];

  const hexStr = (attr.rawHex || '').trim();
  const cleanHex = hexStr.replace(/^0x/i, '').replace(/[^0-9a-fA-F]/g, '');
  if (cleanHex.length > 0 && cleanHex.length <= 16) {
    const padded = cleanHex.padStart(12, '0').slice(-12);
    // rawHex represents 48-bit integer in big-endian hex string: B5 B4 B3 B2 B1 B0
    const b5 = parseInt(padded.slice(0, 2), 16) || 0;
    const b4 = parseInt(padded.slice(2, 4), 16) || 0;
    const b3 = parseInt(padded.slice(4, 6), 16) || 0;
    const b2 = parseInt(padded.slice(6, 8), 16) || 0;
    const b1 = parseInt(padded.slice(8, 10), 16) || 0;
    const b0 = parseInt(padded.slice(10, 12), 16) || 0;
    return [b0, b1, b2, b3, b4, b5];
  }

  const rawStr = String(attr.raw ?? '').trim();
  if (rawStr) {
    const hexMatch = rawStr.match(/^0x([0-9a-fA-F]+)/);
    if (hexMatch) {
      const padded = hexMatch[1].padStart(12, '0').slice(-12);
      const b5 = parseInt(padded.slice(0, 2), 16) || 0;
      const b4 = parseInt(padded.slice(2, 4), 16) || 0;
      const b3 = parseInt(padded.slice(4, 6), 16) || 0;
      const b2 = parseInt(padded.slice(6, 8), 16) || 0;
      const b1 = parseInt(padded.slice(8, 10), 16) || 0;
      const b0 = parseInt(padded.slice(10, 12), 16) || 0;
      return [b0, b1, b2, b3, b4, b5];
    }

    const headToken = rawStr.split(/[(/:\s°℃]+/)[0]?.replace(/,/g, '') ?? '';
    if (/^\d+$/.test(headToken)) {
      try {
        let val = BigInt(headToken);
        if (val < 0n) val = 0n;
        const out: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
        for (let i = 0; i < 6; i++) {
          out[i] = Number((val >> BigInt(i * 8)) & 0xFFn);
        }
        return out;
      } catch {
        const num = Math.max(0, Math.floor(Number(headToken)));
        if (Number.isFinite(num)) {
          return [
            num & 0xFF,
            (num >>> 8) & 0xFF,
            (num >>> 16) & 0xFF,
            (num >>> 24) & 0xFF,
            Math.floor(num / 0x100000000) & 0xFF,
            Math.floor(num / 0x10000000000) & 0xFF
          ];
        }
      }
    }
  }

  return [0, 0, 0, 0, 0, 0];
}

function formatByteSizeFromBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${bytes.toLocaleString()} B`;
}

export function decodeSmartRaw48Bit(
  attr: Pick<DriveSmartAttribute, 'id' | 'raw' | 'rawHex' | 'current'>,
  decoderKind: SmartRawDecodeKind = 'integer',
  isUnknown = false
): SmartRaw48DecodeResult {
  const bytesLe = extract48BitRawBytesLe(attr);
  const [b0, b1, b2, b3, b4, b5] = bytesLe;

  const u48 =
    b0 +
    b1 * 256 +
    b2 * 65536 +
    b3 * 16777216 +
    b4 * 4294967296 +
    b5 * 1099511627776;
  const u32Lo = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  const u16Hi = b4 | (b5 << 8);
  const words: [number, number, number] = [
    b0 | (b1 << 8),
    b2 | (b3 << 8),
    b4 | (b5 << 8)
  ];

  const hexPair = (v: number) => v.toString(16).padStart(2, '0').toUpperCase();
  const hexBytesLe = bytesLe.map(hexPair).join(' ');
  const hexBytesBe = [...bytesLe].reverse().map(hexPair).join(' ');
  const rawHexNormalized = `0x${[...bytesLe].reverse().map(hexPair).join('')}`;

  let unitSummary = '';
  let primaryNumericValue: number | null = u48;

  switch (decoderKind) {
    case 'temp_minmax': {
      const currC = b0;
      primaryNumericValue = currC;
      // Common ATA/Seagate/WD packing: B2=Min (or B4=Max, B2=Min)
      const candidates: number[] = [];
      if (b2 > 5 && b2 < 100 && b1 === 0) candidates.push(b2);
      if (b4 > 5 && b4 < 100 && b3 === 0) candidates.push(b4);
      if (candidates.length === 2) {
        const minT = Math.min(candidates[0], candidates[1]);
        const maxT = Math.max(candidates[0], candidates[1]);
        unitSummary = `${currC}°C (최저 ${minT}°C / 최고 ${maxT}°C)`;
      } else if (candidates.length === 1) {
        const bound = candidates[0];
        unitSummary =
          bound >= currC
            ? `${currC}°C (최고 ${bound}°C)`
            : `${currC}°C (최저 ${bound}°C)`;
      } else {
        unitSummary = `${currC}°C`;
      }
      break;
    }
    case 'seagate_48bit': {
      unitSummary = `오류 ${u16Hi.toLocaleString()}건 · 연산 ${u32Lo.toLocaleString()}회`;
      break;
    }
    case 'hours_and_ms': {
      const hours = u32Lo;
      primaryNumericValue = hours;
      const days = (hours / 24).toFixed(1);
      unitSummary =
        u16Hi > 0
          ? `${hours.toLocaleString()}시간 (${days}일) · 하위틱 ${u16Hi.toLocaleString()}`
          : `${hours.toLocaleString()}시간 (약 ${days}일)`;
      break;
    }
    case 'milliseconds': {
      const sec = (u48 / 1000).toFixed(2);
      unitSummary = u48 >= 1000 ? `${u48.toLocaleString()} ms (${sec}초)` : `${u48} ms`;
      break;
    }
    case 'percent_left': {
      const pct = b0 <= 100 ? b0 : attr.current;
      unitSummary = `${pct}% 잔여`;
      break;
    }
    case 'lba_512b': {
      const totalBytes = u48 * 512;
      unitSummary = `${u48.toLocaleString()} 섹터 (${formatByteSizeFromBytes(totalBytes)})`;
      break;
    }
    case 'gib_units': {
      const tb = (u48 / 1024).toFixed(2);
      unitSummary =
        u48 >= 1024 ? `${u48.toLocaleString()} GiB (${tb} TiB)` : `${u48.toLocaleString()} GiB`;
      break;
    }
    case 'mib_units': {
      const gb = (u48 / 1024).toFixed(2);
      unitSummary =
        u48 >= 1024 ? `${u48.toLocaleString()} MiB (${gb} GiB)` : `${u48.toLocaleString()} MiB`;
      break;
    }
    case 'units_32mib': {
      const bytes = u48 * 32 * 1024 * 1024;
      unitSummary = `${u48.toLocaleString()} × 32MiB (${formatByteSizeFromBytes(bytes)})`;
      break;
    }
    case 'u16_words': {
      unitSummary = `W0=${words[0].toLocaleString()} · W1=${words[1].toLocaleString()} · W2=${words[2].toLocaleString()}`;
      break;
    }
    case 'bitfield_hex': {
      unitSummary = `하위16=${words[0].toLocaleString()} (0x${words[0].toString(16).toUpperCase().padStart(4, '0')})`;
      break;
    }
    default: {
      unitSummary = u48.toLocaleString();
      break;
    }
  }

  const unknownHints: string[] = [];
  if (isUnknown) {
    if (u48 === 0) {
      unknownHints.push('카운터 0 (누적 이벤트 미발생 또는 비활성 지표)');
    } else {
      if (words[1] > 0 || words[2] > 0) {
        unknownHints.push(
          `16비트 분할 카운터 가능성 (W0=${words[0]}, W1=${words[1]}, W2=${words[2]})`
        );
      }
      if (u16Hi > 0 && u32Lo > 0) {
        unknownHints.push(
          `상위16비트(${u16Hi}) + 하위32비트(${u32Lo.toLocaleString()}) 복합 지표 가능성`
        );
      }
      if (b0 >= 15 && b0 <= 85 && b1 === 0 && (b2 >= 10 && b2 <= 95) && b3 === 0) {
        unknownHints.push(`바이트별 온도/백분율 패킹 추정 (B0=${b0}, B2=${b2})`);
      }
      if (u48 <= 0xffffffff && unknownHints.length === 0) {
        unknownHints.push(`단일 32비트 누적 카운터 추정 (${u32Lo.toLocaleString()})`);
      }
    }
  }

  return {
    bytesLe,
    hexBytesLe,
    hexBytesBe,
    rawHexNormalized,
    u48,
    u32Lo,
    u16Hi,
    words,
    primaryNumericValue,
    unitSummary,
    decoderKind,
    unknownHints
  };
}

export function buildAliasKey(
  attributeId: number,
  scope: 'vendor' | 'global',
  vendor?: StorageVendor
): string {
  return scope === 'vendor' && vendor ? `${vendor}:${attributeId}` : `global:${attributeId}`;
}

export function loadUserSmartAliases(): UserSmartAliasRecord[] {
  const raw = safeStorage.getItem(CUSTOM_SMART_ALIASES_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return normalizeUserSmartAliases(parsed);
  } catch {
    return [];
  }
}

export function normalizeUserSmartAliases(raw: unknown): UserSmartAliasRecord[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, UserSmartAliasRecord>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const attributeId = Number(r.attributeId);
    if (!Number.isInteger(attributeId) || attributeId < 1 || attributeId > 255) continue;
    const customName = typeof r.customName === 'string' ? r.customName.trim() : '';
    const memo = typeof r.memo === 'string' ? r.memo.trim() : '';
    if (!customName && !memo) continue;

    const scope: 'vendor' | 'global' =
      r.scope === 'vendor' && typeof r.vendor === 'string' ? 'vendor' : 'global';
    const vendor = scope === 'vendor' ? (r.vendor as StorageVendor) : undefined;
    const key = buildAliasKey(attributeId, scope, vendor);

    byKey.set(key, {
      key,
      scope,
      ...(vendor ? { vendor } : {}),
      attributeId,
      customName,
      memo,
      updatedAt:
        typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)
          ? r.updatedAt
          : Date.now()
    });
  }
  return Array.from(byKey.values()).sort((a, b) => a.attributeId - b.attributeId);
}

export function saveUserSmartAliases(records: UserSmartAliasRecord[]): void {
  const normalized = normalizeUserSmartAliases(records);
  safeStorage.setItem(CUSTOM_SMART_ALIASES_STORAGE_KEY, JSON.stringify(normalized));
}

export function upsertUserSmartAlias(
  records: UserSmartAliasRecord[],
  entry: Omit<UserSmartAliasRecord, 'key' | 'updatedAt'>
): UserSmartAliasRecord[] {
  const key = buildAliasKey(entry.attributeId, entry.scope, entry.vendor);
  const filtered = records.filter(r => r.key !== key);
  if (!entry.customName.trim() && !entry.memo.trim()) {
    saveUserSmartAliases(filtered);
    return filtered;
  }
  const next: UserSmartAliasRecord[] = [
    ...filtered,
    {
      key,
      scope: entry.scope,
      ...(entry.scope === 'vendor' && entry.vendor ? { vendor: entry.vendor } : {}),
      attributeId: entry.attributeId,
      customName: entry.customName.trim(),
      memo: entry.memo.trim(),
      updatedAt: Date.now()
    }
  ];
  saveUserSmartAliases(next);
  return normalizeUserSmartAliases(next);
}

export function deleteUserSmartAlias(
  records: UserSmartAliasRecord[],
  key: string
): UserSmartAliasRecord[] {
  const next = records.filter(r => r.key !== key);
  saveUserSmartAliases(next);
  return next;
}

export function findMatchingUserAlias(
  attributeId: number,
  vendorKey: StorageVendor,
  aliases: UserSmartAliasRecord[]
): UserSmartAliasRecord | undefined {
  return (
    aliases.find(a => a.scope === 'vendor' && a.vendor === vendorKey && a.attributeId === attributeId) ||
    aliases.find(a => a.scope === 'global' && a.attributeId === attributeId)
  );
}

function isPlaceholderVendorSpecificName(rawName: string): boolean {
  const trimmed = rawName.trim().toLowerCase();
  return (
    !trimmed ||
    trimmed === 'vendor specific attribute' ||
    trimmed === 'vendor specific' ||
    /^attribute\s+0x[0-9a-f]+$/i.test(trimmed) ||
    /^attribute\s+[0-9a-f]+h$/i.test(trimmed)
  );
}

export function resolveSmartAttributeInfo(
  attr: DriveSmartAttribute,
  drive?: DiskDrive | null,
  userAliases: UserSmartAliasRecord[] = []
): ResolvedSmartAttributeInfo {
  const matchedRule = matchSmartDriveRule(drive);
  const vendorKey: StorageVendor = drive
    ? detectVendor(drive) !== 'generic'
      ? detectVendor(drive)
      : matchedRule?.vendor || 'generic'
    : 'generic';
  const vendorProfile = getVendorProfile(vendorKey);
  const hexId = `0x${Math.max(0, Math.min(255, Math.round(attr.id)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()}`;

  const def = DEFINITIONS_BY_ID.get(attr.id);
  const modelOverride = matchedRule?.attributeOverrides?.[attr.id];
  const vendorOverride = modelOverride || def?.vendorOverrides?.[vendorKey];
  const checkDbRule = matchedRule?.checkSmartDbRules?.[attr.id];
  const userAlias = findMatchingUserAlias(attr.id, vendorKey, userAliases);

  const originalNativeName = attr.name || 'Vendor Specific Attribute';
  const hasUsefulNativeName = !isPlaceholderVendorSpecificName(originalNativeName);

  const baseDecoder: SmartRawDecodeKind =
    vendorOverride?.decoder || def?.decoder || 'integer';

  const isUnknownCatalog = !def && !modelOverride && !hasUsefulNativeName && !userAlias?.customName;
  const decodedRaw = decodeSmartRaw48Bit(attr, baseDecoder, isUnknownCatalog);

  const recommendedMode = vendorOverride?.defaultMode || def?.defaultMode || 'raw_above';
  const evaluateBy: SmartCheckEvaluateBy =
    checkDbRule?.evaluateBy ||
    vendorOverride?.evaluateBy ||
    def?.evaluateBy ||
    (recommendedMode === 'normalized_below' ? 'VALUE' : 'RAW_VALUE');

  const matchedDriveRuleInfo: MatchedSmartDriveRuleInfo | undefined = matchedRule
    ? {
        id: matchedRule.id,
        familyName: matchedRule.familyName,
        vendor: matchedRule.vendor,
        controllerOrArch: matchedRule.controllerOrArch,
        referenceSource: matchedRule.referenceSource
      }
    : undefined;

  let resolvedName: string;
  let resolvedNameKo: string;
  let descriptionKo: string;
  let sourceKind: SmartAttributeSourceKind;
  let sourceLabel: string;

  if (userAlias && userAlias.customName) {
    resolvedName = userAlias.customName;
    resolvedNameKo = userAlias.customName;
    descriptionKo =
      userAlias.memo ||
      vendorOverride?.descriptionKo ||
      def?.descriptionKo ||
      attr.description ||
      `사용자가 직접 지정한 속성 (${hexId})`;
    sourceKind = 'user_custom';
    sourceLabel =
      userAlias.scope === 'vendor'
        ? `사용자 지정 (${vendorProfile.nameKo})`
        : '사용자 지정 (전체)';
  } else if (modelOverride) {
    resolvedName = modelOverride.name;
    resolvedNameKo = modelOverride.nameKo;
    descriptionKo = userAlias?.memo ? `${userAlias.memo} · ${modelOverride.descriptionKo}` : modelOverride.descriptionKo;
    sourceKind = 'vendor_specific';
    sourceLabel = `${matchedRule!.referenceSource} (${matchedRule!.familyName.split('(')[0].trim()})`;
  } else if (vendorOverride) {
    resolvedName = vendorOverride.name;
    resolvedNameKo = vendorOverride.nameKo;
    descriptionKo = userAlias?.memo ? `${userAlias.memo} · ${vendorOverride.descriptionKo}` : vendorOverride.descriptionKo;
    sourceKind = 'vendor_specific';
    sourceLabel = `${vendorProfile.nameKo} 특화`;
  } else if (def) {
    resolvedName = def.name;
    resolvedNameKo = def.nameKo;
    descriptionKo = userAlias?.memo ? `${userAlias.memo} · ${def.descriptionKo}` : def.descriptionKo;
    sourceKind = 'standard_ata';
    sourceLabel = '표준 ATA DB';
  } else if (hasUsefulNativeName) {
    resolvedName = originalNativeName;
    resolvedNameKo = originalNativeName;
    descriptionKo = userAlias?.memo || attr.description || '하드웨어 커널 보고 속성';
    sourceKind = 'standard_ata';
    sourceLabel = '커널 보고';
  } else {
    resolvedName = `Vendor Specific Attribute (${hexId})`;
    resolvedNameKo = `제조사 미확인 특화 속성 (${hexId})`;
    descriptionKo =
      userAlias?.memo ||
      (decodedRaw.unknownHints.length > 0
        ? `미확인 제조사 고유 지표 · ${decodedRaw.unknownHints[0]}`
        : `표준 및 ${vendorProfile.nameKo} DB에 등록되지 않은 제조사 고유 속성입니다. Hex 바이트 분해를 참고하거나 직접 이름을 편집할 수 있습니다.`);
    sourceKind = 'unknown_vendor';
    sourceLabel = '미확인 특화';
  }

  return {
    attributeId: attr.id,
    hexId,
    resolvedName,
    resolvedNameKo,
    descriptionKo,
    originalNativeName,
    sourceKind,
    sourceLabel,
    vendorKey,
    vendorDisplayName: vendorProfile.nameKo,
    isUnknown: sourceKind === 'unknown_vendor',
    isVendorSpecificMatch: Boolean(vendorOverride),
    evaluateBy,
    matchedDriveRule: matchedDriveRuleInfo,
    decodedRaw,
    userAlias,
    recommendedMode,
    recommendedWarning:
      checkDbRule?.warning !== undefined
        ? checkDbRule.warning
        : vendorOverride?.defaultWarning !== undefined
        ? vendorOverride.defaultWarning
        : def?.defaultWarning ?? null,
    recommendedCritical:
      checkDbRule?.critical !== undefined
        ? checkDbRule.critical
        : vendorOverride?.defaultCritical !== undefined
        ? vendorOverride.defaultCritical
        : def?.defaultCritical ?? null
  };
}

export function buildUnknownSmartDiagnosticBundle(
  drive: DiskDrive,
  resolvedList: ResolvedSmartAttributeInfo[],
  options?: { includeSerial?: boolean }
): string {
  const unknownItems = resolvedList.filter(r => r.isUnknown);
  const targetItems = unknownItems.length > 0 ? unknownItems : resolvedList;
  const vendorKey = detectVendor(drive);
  const vendorProfile = getVendorProfile(vendorKey);
  const matchedRule = matchSmartDriveRule(drive);

  const serialMasked = options?.includeSerial
    ? drive.serialNumber
    : drive.serialNumber && drive.serialNumber !== 'N/A'
    ? `${drive.serialNumber.slice(0, 3)}***${drive.serialNumber.slice(-2)}`
    : 'REDACTED';

  const payload = {
    schema: 'disksentinel-smart-db-contribution-v1',
    capturedAt: new Date().toISOString(),
    drive: {
      detectedVendor: vendorKey,
      vendorDisplay: vendorProfile.nameEn,
      matchedDriveRule: matchedRule
        ? {
            id: matchedRule.id,
            familyName: matchedRule.familyName,
            controllerOrArch: matchedRule.controllerOrArch,
            referenceSource: matchedRule.referenceSource
          }
        : null,
      model: drive.model,
      firmware: drive.firmware,
      interface: drive.interface,
      type: drive.type,
      capacityGb: drive.capacityGb,
      serialNumber: serialMasked
    },
    unknownAttributesCount: unknownItems.length,
    attributes: targetItems.map(item => {
      const rawAttr = drive.smartAttributes.find(a => a.id === item.attributeId);
      return {
        idDec: item.attributeId,
        idHex: item.hexId,
        current: rawAttr?.current ?? null,
        worst: rawAttr?.worst ?? null,
        threshold: rawAttr?.threshold ?? null,
        evaluateBy: item.evaluateBy,
        rawDecimal: rawAttr?.raw ?? '0',
        rawHex48Be: item.decodedRaw.rawHexNormalized,
        bytesLe: item.decodedRaw.hexBytesLe,
        wordsU16: item.decodedRaw.words,
        u32Lo: item.decodedRaw.u32Lo,
        u16Hi: item.decodedRaw.u16Hi,
        inferredHints: item.decodedRaw.unknownHints,
        userCustomName: item.userAlias?.customName || null,
        userMemo: item.userAlias?.memo || null
      };
    })
  };

  return JSON.stringify(payload, null, 2);
}

