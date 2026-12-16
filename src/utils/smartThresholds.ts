import {
  CustomSmartThresholdRule,
  DriveSmartAttribute,
  SmartThresholdComparison
} from '../types';
import { safeStorage } from './safeStorage';
import { EXTENDED_SMART_DEFINITIONS } from './smartAttributeCatalog';

const CUSTOM_SMART_THRESHOLDS_STORAGE_KEY = 'disk_custom_smart_thresholds_v1';

export interface SmartAttributeCatalogEntry {
  id: number;
  name: string;
  nameKo: string;
  defaultMode: SmartThresholdComparison;
  defaultWarning: number | null;
  defaultCritical: number | null;
  note: string;
}

export const SMART_ATTRIBUTE_CATALOG: SmartAttributeCatalogEntry[] =
  EXTENDED_SMART_DEFINITIONS.map(def => ({
    id: def.id,
    name: def.name,
    nameKo: def.nameKo,
    defaultMode: def.defaultMode,
    defaultWarning: def.defaultWarning,
    defaultCritical: def.defaultCritical,
    note: def.descriptionKo
  }));

const DEFAULT_RULE_IDS = [1, 5, 197, 198, 187, 199, 10, 194, 231];

export function createDefaultSmartThresholdRules(): CustomSmartThresholdRule[] {
  return DEFAULT_RULE_IDS.map(id => {
    const entry = SMART_ATTRIBUTE_CATALOG.find(c => c.id === id)!;
    return {
      id: `smart-rule-${entry.id}`,
      attributeId: entry.id,
      attributeName: entry.name,
      comparisonMode: entry.defaultMode,
      defaultWarning: entry.defaultWarning,
      defaultCritical: entry.defaultCritical,
      warningThreshold: entry.defaultWarning,
      criticalThreshold: entry.defaultCritical,
      enabled: true,
      isCustomAttribute: false
    };
  });
}

export const DEFAULT_SMART_THRESHOLD_RULES: CustomSmartThresholdRule[] =
  createDefaultSmartThresholdRules();

export function formatHexAttributeId(id: number): string {
  return `${Math.max(0, Math.min(255, Math.round(id)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()}h`;
}

export function parseAttributeIdInput(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let parsed = NaN;
  if (/^0x[0-9a-fA-F]+$/i.test(trimmed)) {
    parsed = parseInt(trimmed.slice(2), 16);
  } else if (/^[0-9a-fA-F]+h$/i.test(trimmed)) {
    parsed = parseInt(trimmed.slice(0, -1), 16);
  } else if (/^\d+$/.test(trimmed)) {
    parsed = parseInt(trimmed, 10);
  } else if (/^[0-9a-fA-F]{1,2}$/.test(trimmed) && /[a-fA-F]/.test(trimmed)) {
    parsed = parseInt(trimmed, 16);
  }

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 255) {
    return null;
  }
  return parsed;
}

export function parseSmartAttributeNumericRaw(attr?: DriveSmartAttribute): number | null {
  if (!attr) return null;
  const rawStr = String(attr.raw ?? '').trim();
  let parsedNumeric: number | null = null;

  if (rawStr) {
    const hexMatch = rawStr.match(/^0x([0-9a-fA-F]+)/);
    if (hexMatch) {
      const parsedHex = parseInt(hexMatch[1], 16);
      if (Number.isFinite(parsedHex)) parsedNumeric = parsedHex;
    }

    if (parsedNumeric === null) {
      const headToken = rawStr.split(/[(/:\s°℃]+/)[0]?.replace(/,/g, '') ?? '';
      if (/^-?\d+(\.\d+)?$/.test(headToken)) {
        const parsedDec = Number(headToken);
        if (Number.isFinite(parsedDec)) parsedNumeric = Math.max(0, parsedDec);
      }
    }
  }

  if (parsedNumeric === null && attr.rawHex) {
    const cleanHex = attr.rawHex.trim().replace(/^0x/i, '');
    if (/^[0-9a-fA-F]+$/.test(cleanHex)) {
      const parsed = parseInt(cleanHex, 16);
      if (Number.isFinite(parsed)) parsedNumeric = parsed;
    }
  }

  if (parsedNumeric !== null && (attr.id === 190 || attr.id === 194) && parsedNumeric > 255) {
    return parsedNumeric & 0xFF;
  }

  return parsedNumeric;
}

export function validateThresholdPair(
  mode: SmartThresholdComparison,
  warningThreshold: number | null,
  criticalThreshold: number | null
): { valid: boolean; error?: string } {
  if (warningThreshold !== null) {
    if (!Number.isFinite(warningThreshold) || warningThreshold < 0) {
      return { valid: false, error: '주의(Warning) 임계치는 0 이상의 숫자여야 합니다.' };
    }
    if (mode === 'normalized_below' && warningThreshold > 255) {
      return { valid: false, error: '정규화 점수 임계치는 0 ~ 255 범위여야 합니다.' };
    }
  }

  if (criticalThreshold !== null) {
    if (!Number.isFinite(criticalThreshold) || criticalThreshold < 0) {
      return { valid: false, error: '위험(Critical) 임계치는 0 이상의 숫자여야 합니다.' };
    }
    if (mode === 'normalized_below' && criticalThreshold > 255) {
      return { valid: false, error: '정규화 점수 임계치는 0 ~ 255 범위여야 합니다.' };
    }
  }

  if (warningThreshold !== null && criticalThreshold !== null) {
    if (mode === 'raw_above' && criticalThreshold < warningThreshold) {
      return {
        valid: false,
        error: '원시값 증가(≥) 모드에서는 위험(Critical) 임계치가 주의(Warning)보다 크거나 같아야 합니다.'
      };
    }
    if (mode === 'normalized_below' && criticalThreshold > warningThreshold) {
      return {
        valid: false,
        error: '정규화 점수 하락(≤) 모드에서는 위험(Critical) 임계치가 주의(Warning)보다 작거나 같아야 합니다.'
      };
    }
  }

  return { valid: true };
}

export function reconcileThresholdPairForModeSwitch(
  nextMode: SmartThresholdComparison,
  warningThreshold: number | null,
  criticalThreshold: number | null,
  attributeId?: number
): { warningThreshold: number | null; criticalThreshold: number | null; adjusted: boolean } {
  if (validateThresholdPair(nextMode, warningThreshold, criticalThreshold).valid) {
    return { warningThreshold, criticalThreshold, adjusted: false };
  }

  const catalogEntry =
    typeof attributeId === 'number'
      ? SMART_ATTRIBUTE_CATALOG.find(c => c.id === attributeId)
      : undefined;
  if (
    catalogEntry &&
    catalogEntry.defaultMode === nextMode &&
    validateThresholdPair(nextMode, catalogEntry.defaultWarning, catalogEntry.defaultCritical).valid
  ) {
    return {
      warningThreshold: catalogEntry.defaultWarning,
      criticalThreshold: catalogEntry.defaultCritical,
      adjusted: true
    };
  }

  if (nextMode === 'normalized_below') {
    const canSwapAsScores =
      warningThreshold !== null &&
      criticalThreshold !== null &&
      warningThreshold <= 255 &&
      criticalThreshold <= 255 &&
      criticalThreshold > warningThreshold &&
      criticalThreshold >= 15;
    if (canSwapAsScores) {
      return {
        warningThreshold: criticalThreshold,
        criticalThreshold: warningThreshold,
        adjusted: true
      };
    }
    return {
      warningThreshold: 30,
      criticalThreshold: 15,
      adjusted: true
    };
  }

  return {
    warningThreshold: 1,
    criticalThreshold: 10,
    adjusted: true
  };
}

export function normalizeCustomSmartThresholdRules(raw: unknown): CustomSmartThresholdRule[] {
  const defaults = createDefaultSmartThresholdRules();
  if (!Array.isArray(raw)) return defaults;

  const byAttrId = new Map<number, CustomSmartThresholdRule>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const attrId = Number(r.attributeId);
    if (!Number.isInteger(attrId) || attrId < 1 || attrId > 255) continue;

    const catalogEntry = SMART_ATTRIBUTE_CATALOG.find(c => c.id === attrId);
    const mode: SmartThresholdComparison =
      r.comparisonMode === 'normalized_below' ? 'normalized_below' : 'raw_above';

    const warn =
      r.warningThreshold === null || r.warningThreshold === undefined || r.warningThreshold === ''
        ? null
        : Number(r.warningThreshold);
    const crit =
      r.criticalThreshold === null || r.criticalThreshold === undefined || r.criticalThreshold === ''
        ? null
        : Number(r.criticalThreshold);

    const safeWarn = warn !== null && Number.isFinite(warn) && warn >= 0 ? warn : null;
    const safeCrit = crit !== null && Number.isFinite(crit) && crit >= 0 ? crit : null;

    const validation = validateThresholdPair(mode, safeWarn, safeCrit);
    const defaultWarning =
      typeof r.defaultWarning === 'number' && Number.isFinite(r.defaultWarning)
        ? r.defaultWarning
        : catalogEntry?.defaultWarning ?? null;
    const defaultCritical =
      typeof r.defaultCritical === 'number' && Number.isFinite(r.defaultCritical)
        ? r.defaultCritical
        : catalogEntry?.defaultCritical ?? null;

    byAttrId.set(attrId, {
      id: typeof r.id === 'string' && r.id.trim() ? r.id : `smart-rule-${attrId}`,
      attributeId: attrId,
      attributeName:
        typeof r.attributeName === 'string' && r.attributeName.trim()
          ? r.attributeName.trim()
          : catalogEntry?.name || `Attribute ${formatHexAttributeId(attrId)}`,
      comparisonMode: mode,
      defaultWarning,
      defaultCritical,
      warningThreshold: validation.valid ? safeWarn : defaultWarning,
      criticalThreshold: validation.valid ? safeCrit : defaultCritical,
      enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
      isCustomAttribute:
        typeof r.isCustomAttribute === 'boolean'
          ? r.isCustomAttribute
          : !DEFAULT_RULE_IDS.includes(attrId)
    });
  }

  // Ensure built-in defaults are always present unless explicitly edited; preserve order
  const merged: CustomSmartThresholdRule[] = defaults.map(def => byAttrId.get(def.attributeId) || def);
  byAttrId.forEach((rule, attrId) => {
    if (!DEFAULT_RULE_IDS.includes(attrId)) {
      merged.push(rule);
    }
  });

  return merged;
}

export function loadCustomSmartThresholds(): CustomSmartThresholdRule[] {
  const raw = safeStorage.getItem(CUSTOM_SMART_THRESHOLDS_STORAGE_KEY);
  if (!raw) return createDefaultSmartThresholdRules();
  try {
    return normalizeCustomSmartThresholdRules(JSON.parse(raw));
  } catch {
    return createDefaultSmartThresholdRules();
  }
}

export function saveCustomSmartThresholds(rules: CustomSmartThresholdRule[]): void {
  const normalized = normalizeCustomSmartThresholdRules(rules);
  safeStorage.setItem(CUSTOM_SMART_THRESHOLDS_STORAGE_KEY, JSON.stringify(normalized));
}

export type SmartThresholdSensitivityPresetId = 'strict' | 'standard' | 'relaxed';

const SENSITIVITY_OVERRIDES: Record<
  SmartThresholdSensitivityPresetId,
  Record<number, { warning: number | null; critical: number | null }>
> = {
  strict: {
    1: { warning: 1, critical: 10 },
    5: { warning: 1, critical: 5 },
    10: { warning: 1, critical: 3 },
    187: { warning: 1, critical: 5 },
    194: { warning: 45, critical: 55 },
    197: { warning: 1, critical: 5 },
    198: { warning: 1, critical: 3 },
    199: { warning: 1, critical: 10 },
    231: { warning: 25, critical: 15 }
  },
  standard: {},
  relaxed: {
    1: { warning: 10, critical: 100 },
    5: { warning: 10, critical: 50 },
    10: { warning: 3, critical: 15 },
    187: { warning: 5, critical: 25 },
    194: { warning: 55, critical: 65 },
    197: { warning: 5, critical: 25 },
    198: { warning: 3, critical: 15 },
    199: { warning: 20, critical: 100 },
    231: { warning: 10, critical: 5 }
  }
};

export function applyThresholdSensitivityPreset(
  rules: CustomSmartThresholdRule[],
  preset: SmartThresholdSensitivityPresetId
): CustomSmartThresholdRule[] {
  if (preset === 'standard') {
    const customExtras = rules.filter(r => r.isCustomAttribute);
    return [...createDefaultSmartThresholdRules(), ...customExtras];
  }

  const defaults = createDefaultSmartThresholdRules();
  const overrides = SENSITIVITY_OVERRIDES[preset];
  const updatedDefaults = defaults.map(def => {
    const ov = overrides[def.attributeId];
    if (!ov) return def;
    return {
      ...def,
      warningThreshold: ov.warning,
      criticalThreshold: ov.critical,
      enabled: true
    };
  });
  const customExtras = rules.filter(r => r.isCustomAttribute);
  return [...updatedDefaults, ...customExtras];
}

export function isRuleModifiedFromDefault(rule: CustomSmartThresholdRule): boolean {
  if (rule.isCustomAttribute) return true;
  const catalogEntry = SMART_ATTRIBUTE_CATALOG.find(c => c.id === rule.attributeId);
  if (!catalogEntry) return true;
  return (
    rule.comparisonMode !== catalogEntry.defaultMode ||
    rule.warningThreshold !== rule.defaultWarning ||
    rule.criticalThreshold !== rule.defaultCritical ||
    !rule.enabled
  );
}

export interface SmartAttributeEvaluationResult {
  severity: 'good' | 'warning' | 'critical';
  isBreached: boolean;
  isFirmwareBreach: boolean;
  isCustomThresholdTrigger: boolean;
  isModifiedRule: boolean;
  reason: string;
  matchedRule?: CustomSmartThresholdRule;
  evaluatedNumericValue: number | null;
}

export function evaluateSmartAttributeThreshold(
  attr: DriveSmartAttribute,
  rules: CustomSmartThresholdRule[]
): SmartAttributeEvaluationResult {
  const rawNumeric = parseSmartAttributeNumericRaw(attr);

  // 1. Hard firmware safety floor (Current <= Vendor Threshold)
  if (attr.threshold > 0 && attr.current > 0 && attr.current <= attr.threshold) {
    const matchedRule = rules.find(r => r.attributeId === attr.id);
    return {
      severity: 'critical',
      isBreached: true,
      isFirmwareBreach: true,
      isCustomThresholdTrigger: false,
      isModifiedRule: matchedRule ? isRuleModifiedFromDefault(matchedRule) : false,
      reason: `현재 점수(${attr.current})가 제조사 안전 한계(${attr.threshold}) 이하로 내려갔습니다. 읽기·백업은 가능하지만 중요 자료를 옮긴 뒤 교체를 권장합니다.`,
      matchedRule,
      evaluatedNumericValue: attr.current
    };
  }

  // 2. Match enabled custom/configurable rule
  const rule = rules.find(r => r.enabled && r.attributeId === attr.id);
  if (rule && (rule.warningThreshold !== null || rule.criticalThreshold !== null)) {
    const modified = isRuleModifiedFromDefault(rule);
    const val = rule.comparisonMode === 'raw_above' ? rawNumeric : attr.current;

    if (val !== null && Number.isFinite(val)) {
      const critHit =
        rule.criticalThreshold !== null &&
        (rule.comparisonMode === 'raw_above'
          ? val >= rule.criticalThreshold
          : val <= rule.criticalThreshold);

      if (critHit) {
        const opLabel = rule.comparisonMode === 'raw_above' ? '≥' : '≤';
        const metricLabel =
          rule.comparisonMode === 'raw_above' ? `원시값(${val.toLocaleString()})` : `정규화 점수(${val})`;
        return {
          severity: 'critical',
          isBreached: true,
          isFirmwareBreach: false,
          isCustomThresholdTrigger: true,
          isModifiedRule: modified,
          reason: `${metricLabel}이 ${modified ? '사용자 지정 ' : ''}위험 임계치(${opLabel} ${rule.criticalThreshold!.toLocaleString()})에 도달했습니다. 장치 사용이 즉시 불가능해지는 것은 아니며, 중요 파일 백업을 권장합니다.`,
          matchedRule: rule,
          evaluatedNumericValue: val
        };
      }

      const warnHit =
        rule.warningThreshold !== null &&
        (rule.comparisonMode === 'raw_above'
          ? val >= rule.warningThreshold
          : val <= rule.warningThreshold);

      if (warnHit) {
        const opLabel = rule.comparisonMode === 'raw_above' ? '≥' : '≤';
        const metricLabel =
          rule.comparisonMode === 'raw_above' ? `원시값(${val.toLocaleString()})` : `정규화 점수(${val})`;
        return {
          severity: 'warning',
          isBreached: true,
          isFirmwareBreach: false,
          isCustomThresholdTrigger: true,
          isModifiedRule: modified,
          reason: `${metricLabel}이 ${modified ? '사용자 지정 ' : ''}주의 임계치(${opLabel} ${rule.warningThreshold!.toLocaleString()})에 도달했습니다. 정상 사용은 가능하며 수치 증가 여부를 관찰하세요.`,
          matchedRule: rule,
          evaluatedNumericValue: val
        };
      }

      // Custom rule active and value is within configured Warning/Critical bounds
      return {
        severity: 'good',
        isBreached: false,
        isFirmwareBreach: false,
        isCustomThresholdTrigger: false,
        isModifiedRule: modified,
        reason: '',
        matchedRule: rule,
        evaluatedNumericValue: val
      };
    }
  }

  // 3. Fallback to firmware-reported status when no active rule matches
  if (attr.status === 'critical') {
    return {
      severity: 'critical',
      isBreached: true,
      isFirmwareBreach: true,
      isCustomThresholdTrigger: false,
      isModifiedRule: false,
      reason: `하드웨어 커널 보고 임계 상태(Critical)입니다 (Raw: ${attr.raw}).`,
      evaluatedNumericValue: rawNumeric
    };
  }

  if (attr.status === 'warning') {
    return {
      severity: 'warning',
      isBreached: false,
      isFirmwareBreach: false,
      isCustomThresholdTrigger: false,
      isModifiedRule: false,
      reason: `주의 관찰 대상 속성입니다 (Raw: ${attr.raw}).`,
      evaluatedNumericValue: rawNumeric
    };
  }

  return {
    severity: 'good',
    isBreached: false,
    isFirmwareBreach: false,
    isCustomThresholdTrigger: false,
    isModifiedRule: false,
    reason: '',
    evaluatedNumericValue: rawNumeric
  };
}
