import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnknownSmartDiagnosticBundle,
  decodeSmartRaw48Bit,
  matchSmartDriveRule,
  resolveSmartAttributeInfo,
  upsertUserSmartAlias,
  UserSmartAliasRecord
} from '../src/utils/smartAttributeCatalog';
import {
  applyThresholdSensitivityPreset,
  createDefaultSmartThresholdRules,
  evaluateSmartAttributeThreshold,
  parseSmartAttributeNumericRaw,
  reconcileThresholdPairForModeSwitch,
  SMART_ATTRIBUTE_CATALOG,
  validateThresholdPair
} from '../src/utils/smartThresholds';
import { DiskDrive, DriveSmartAttribute } from '../src/types';

function makeDrive(model: string, serialNumber = 'S4ENNF0M912345'): DiskDrive {
  return {
    id: 'drive-test-0',
    name: model,
    model,
    serialNumber,
    firmware: 'EXM04B6Q',
    type: 'SSD',
    capacityGb: 1000,
    totalSectors: 1953525168,
    interface: 'SATA 6Gb/s',
    healthScore: 98,
    temperatureC: 34,
    powerOnHours: 1200,
    smartAttributes: []
  };
}

function makeAttr(
  id: number,
  raw: string,
  rawHex?: string,
  name = 'Vendor Specific Attribute'
): DriveSmartAttribute {
  return {
    id,
    name,
    current: 100,
    worst: 100,
    threshold: 10,
    raw,
    rawHex,
    status: 'good',
    description: ''
  };
}

describe('S.M.A.R.T. Vendor Specific Attribute Catalog & 48-bit Decoder', () => {
  it('resolves vendor-specific attributes accurately from drive model heuristics', () => {
    const samsungDrive = makeDrive('Samsung SSD 870 EVO 1TB');
    const crucialDrive = makeDrive('CT1000MX500SSD1 Crucial MX500');
    const kingstonDrive = makeDrive('KINGSTON SA400S37480G');

    const attrB1 = makeAttr(0xb1, '12');
    const resSamsungB1 = resolveSmartAttributeInfo(attrB1, samsungDrive);
    const resCrucialB1 = resolveSmartAttributeInfo(attrB1, crucialDrive);

    assert.equal(resSamsungB1.vendorKey, 'samsung');
    assert.match(resSamsungB1.resolvedName, /Wear Leveling Count/i);
    assert.equal(resSamsungB1.isVendorSpecificMatch, true);
    assert.equal(resSamsungB1.isUnknown, false);

    assert.equal(resCrucialB1.vendorKey, 'crucial');
    assert.match(resCrucialB1.resolvedName, /Wear Range Delta/i);
    assert.notEqual(resSamsungB1.resolvedName, resCrucialB1.resolvedName);

    const attrE9 = makeAttr(0xe9, '4200');
    const resKingstonE9 = resolveSmartAttributeInfo(attrE9, kingstonDrive);
    assert.equal(resKingstonE9.vendorKey, 'kingston');
    assert.match(resKingstonE9.resolvedName, /Lifetime Writes to Flash/i);
    assert.match(resKingstonE9.decodedRaw.unitSummary, /4,200 GiB/);
  });

  it('decodes 48-bit raw hex payloads for packed thermal, Seagate 48-bit, and unknown hints', () => {
    // Packed temperature: Curr=34 (0x22), Min=21 (0x15), Max=49 (0x31) -> BE hex 0x003100150022
    const tempAttr = makeAttr(0xc2, '210455625762', '0x003100150022', 'Temperature Celsius');
    const tempDecoded = decodeSmartRaw48Bit(tempAttr, 'temp_minmax');
    assert.equal(tempDecoded.bytesLe[0], 34);
    assert.equal(tempDecoded.bytesLe[2], 21);
    assert.equal(tempDecoded.bytesLe[4], 49);
    assert.match(tempDecoded.unitSummary, /34°C/);
    assert.match(tempDecoded.unitSummary, /최저 21°C/);
    assert.match(tempDecoded.unitSummary, /최고 49°C/);

    // Verify threshold numeric parser extracts low byte 34°C rather than packed 210B integer
    assert.equal(parseSmartAttributeNumericRaw(tempAttr), 34);
    const tempEval = evaluateSmartAttributeThreshold(tempAttr, [
      {
        id: 'smart-rule-194',
        attributeId: 194,
        attributeName: 'Temperature Celsius',
        comparisonMode: 'raw_above',
        defaultWarning: 50,
        defaultCritical: 60,
        warningThreshold: 50,
        criticalThreshold: 60,
        enabled: true
      }
    ]);
    assert.equal(tempEval.isBreached, false);
    assert.equal(tempEval.severity, 'good');

    // Seagate 48-bit split: Hi16 = 2 errors, Lo32 = 100000 ops
    const seagateAttr = makeAttr(0x01, '8689934592', '0x0002000186A0');
    const sgResolved = resolveSmartAttributeInfo(seagateAttr, makeDrive('ST2000DM008-2FR102 Seagate'));
    assert.equal(sgResolved.decodedRaw.u16Hi, 2);
    assert.equal(sgResolved.decodedRaw.u32Lo, 100000);
    assert.match(sgResolved.decodedRaw.unitSummary, /오류 2건/);
    assert.match(sgResolved.decodedRaw.unitSummary, /100,000회/);

    // Unknown ID (0xFD = 253) triggers unknown flags + byte structure hints
    const unknownAttr = makeAttr(0xfd, '0', '0x000500030019');
    const unkResolved = resolveSmartAttributeInfo(unknownAttr, makeDrive('Samsung SSD 980 PRO'));
    assert.equal(unkResolved.isUnknown, true);
    assert.equal(unkResolved.sourceKind, 'unknown_vendor');
    assert.ok(unkResolved.decodedRaw.unknownHints.length >= 1);
  });

  it('applies user custom aliases with vendor scope precedence and builds masked diagnostic DB JSON', () => {
    const samsungDrive = makeDrive('Samsung SSD 870 EVO 1TB', 'S5Y1NJ0R800123X');
    const wdDrive = makeDrive('WDC WD20EZBX-00AYRA0', 'WD-WCC7K0991122');

    let aliases: UserSmartAliasRecord[] = [];
    // Add global alias first
    aliases = upsertUserSmartAlias(aliases, {
      attributeId: 0xfd,
      scope: 'global',
      customName: 'Global Custom Counter',
      memo: '전역 메모'
    });
    // Add samsung-specific override
    aliases = upsertUserSmartAlias(aliases, {
      attributeId: 0xfd,
      scope: 'vendor',
      vendor: 'samsung',
      customName: 'Samsung Controller Telemetry Counter',
      memo: '삼성 전용 분석 메모'
    });

    const unkAttr = makeAttr(0xfd, '42', '0x00000000002A');
    samsungDrive.smartAttributes = [unkAttr, makeAttr(0xfc, '3', '0x000000000003')];

    const resOnSamsung = resolveSmartAttributeInfo(unkAttr, samsungDrive, aliases);
    const resOnWd = resolveSmartAttributeInfo(unkAttr, wdDrive, aliases);

    assert.equal(resOnSamsung.sourceKind, 'user_custom');
    assert.equal(resOnSamsung.resolvedName, 'Samsung Controller Telemetry Counter');
    assert.equal(resOnWd.resolvedName, 'Global Custom Counter');

    // Diagnostic bundle should mask serial number by default and list unknown items
    const resolvedAll = samsungDrive.smartAttributes.map(a =>
      resolveSmartAttributeInfo(a, samsungDrive, [])
    );
    const jsonText = buildUnknownSmartDiagnosticBundle(samsungDrive, resolvedAll, {
      includeSerial: false
    });
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.schema, 'disksentinel-smart-db-contribution-v1');
    assert.equal(parsed.drive.detectedVendor, 'samsung');
    assert.equal(parsed.drive.matchedDriveRule?.id, 'samsung-consumer-sata-ssd');
    assert.ok(!String(parsed.drive.serialNumber).includes('S5Y1NJ0R800123X'));
    assert.equal(parsed.unknownAttributesCount, 1);
    assert.equal(parsed.attributes[0].idDec, 0xfd);
    assert.ok(SMART_ATTRIBUTE_CATALOG.length >= 50);
  });

  it('matches drivedb.h model regexes and check_smartdb VALUE vs RAW_VALUE evaluation rules across controllers', () => {
    // 1. Samsung Datacenter PM883 vs Crucial MX500 for ID 202 (0xCA)
    const samsungDc = makeDrive('SAMSUNG MZ7LH1T9HMLT-00005 PM883');
    const crucialMx = makeDrive('CT1000MX500SSD1');
    const attr202 = makeAttr(202, '0');
    const resDc202 = resolveSmartAttributeInfo(attr202, samsungDc);
    const resMx202 = resolveSmartAttributeInfo(attr202, crucialMx);

    assert.equal(matchSmartDriveRule(samsungDc)?.id, 'samsung-datacenter-pm-sm');
    assert.equal(resDc202.resolvedName, 'Exception Mode Status');
    assert.equal(resDc202.evaluateBy, 'RAW_VALUE');

    assert.equal(matchSmartDriveRule(crucialMx)?.id, 'crucial-micron-mx-enterprise');
    assert.equal(resMx202.resolvedName, 'Percent Lifetime Remaining');
    assert.equal(resMx202.evaluateBy, 'VALUE');

    // 2. Crucial BX500 (Silicon Motion SM2258/SM2259) vs Kingston Phison vs Kingston SandForce
    const crucialBx = makeDrive('CT1000BX500SSD1');
    const kingstonSandForce = makeDrive('KINGSTON SV300S37A120G');
    const kingstonPhison = makeDrive('KINGSTON SA400S37480G');

    assert.equal(matchSmartDriveRule(crucialBx)?.id, 'smi-silicon-motion-sata-ssd');
    const bxSlcErase = resolveSmartAttributeInfo(makeAttr(148, '450'), crucialBx);
    assert.equal(bxSlcErase.resolvedName, 'Total SLC Erase Count');
    assert.equal(bxSlcErase.evaluateBy, 'RAW_VALUE');

    assert.equal(matchSmartDriveRule(kingstonSandForce)?.id, 'sandforce-sf2281-sata-ssd');
    assert.equal(
      resolveSmartAttributeInfo(makeAttr(100, '1024'), kingstonSandForce).resolvedName,
      'Gigabytes Erased'
    );

    assert.equal(matchSmartDriveRule(kingstonPhison)?.id, 'kingston-phison-sata-ssd');
    assert.equal(
      resolveSmartAttributeInfo(makeAttr(170, '262145', '0x000000040001'), kingstonPhison).resolvedName,
      'Bad Block Count (Early / Later)'
    );

    // 3. Toshiba HK4R drivedb.h 32MiB override on ID 241
    const toshibaHk = makeDrive('TOSHIBA THNSN8960PCSE HK4R');
    assert.equal(matchSmartDriveRule(toshibaHk)?.id, 'toshiba-kioxia-enterprise-hk-ssd');
    const hkWrites = resolveSmartAttributeInfo(makeAttr(241, '1024'), toshibaHk);
    assert.equal(hkWrites.resolvedName, 'Total 32MiBs Written');
    assert.equal(hkWrites.decodedRaw.decoderKind, 'units_32mib');
    assert.match(hkWrites.decodedRaw.unitSummary, /32MiB/);

    // 4. Intel DC SATA & SK hynix & Seagate IHM VALUE vs RAW_VALUE checks
    const intelDc = makeDrive('INTEL SSDSC2BB800G4');
    assert.equal(matchSmartDriveRule(intelDc)?.id, 'intel-solidigm-sata-ssd');
    assert.equal(resolveSmartAttributeInfo(makeAttr(233, '98'), intelDc).evaluateBy, 'VALUE');
    assert.equal(resolveSmartAttributeInfo(makeAttr(175, '0'), intelDc).evaluateBy, 'RAW_VALUE');

    const skHynix = makeDrive('SK hynix SC308 SATA 256GB HFS256G39TND');
    assert.equal(matchSmartDriveRule(skHynix)?.id, 'sk-hynix-sata-ssd');
    assert.equal(
      resolveSmartAttributeInfo(makeAttr(212, '0'), skHynix).resolvedName,
      'PHY Error Count'
    );

    const seagateNas = makeDrive('ST4000VN008-2DR166 IronWolf');
    assert.equal(matchSmartDriveRule(seagateNas)?.id, 'seagate-mechanical-hdd');
    assert.equal(resolveSmartAttributeInfo(makeAttr(1, '8689934592'), seagateNas).evaluateBy, 'VALUE');
    assert.equal(resolveSmartAttributeInfo(makeAttr(5, '0'), seagateNas).evaluateBy, 'RAW_VALUE');
    assert.match(
      resolveSmartAttributeInfo(makeAttr(18, '100'), seagateNas).resolvedName,
      /Head Health/i
    );
  });

  it('applies strict/standard/relaxed threshold sensitivity presets while preserving custom rules and clear usability guidance', () => {
    const base = createDefaultSmartThresholdRules();
    const withCustom = [
      ...base,
      {
        id: 'smart-rule-custom-7',
        attributeId: 7,
        attributeName: 'Seek Error Rate',
        comparisonMode: 'raw_above' as const,
        defaultWarning: 1,
        defaultCritical: 10,
        warningThreshold: 5,
        criticalThreshold: 25,
        enabled: true,
        isCustomAttribute: true
      }
    ];

    const strictRules = applyThresholdSensitivityPreset(withCustom, 'strict');
    const strictTemp = strictRules.find(r => r.attributeId === 194);
    assert.equal(strictTemp?.warningThreshold, 45);
    assert.equal(strictTemp?.criticalThreshold, 55);
    assert.ok(strictRules.some(r => r.id === 'smart-rule-custom-7'));

    const relaxedRules = applyThresholdSensitivityPreset(withCustom, 'relaxed');
    const relaxedRealloc = relaxedRules.find(r => r.attributeId === 5);
    assert.equal(relaxedRealloc?.warningThreshold, 10);
    assert.equal(relaxedRealloc?.criticalThreshold, 50);

    const standardRules = applyThresholdSensitivityPreset(relaxedRules, 'standard');
    const stdRealloc = standardRules.find(r => r.attributeId === 5);
    assert.equal(stdRealloc?.warningThreshold, stdRealloc?.defaultWarning);
    assert.equal(stdRealloc?.criticalThreshold, stdRealloc?.defaultCritical);

    // Custom critical hit clarifies drive usability & backup guidance
    const hotTempAttr = makeAttr(194, '56');
    const critEval = evaluateSmartAttributeThreshold(hotTempAttr, strictRules);
    assert.equal(critEval.severity, 'critical');
    assert.equal(critEval.isCustomThresholdTrigger, true);
    assert.equal(critEval.isFirmwareBreach, false);
    assert.match(critEval.reason, /백업/);
    assert.match(critEval.reason, /사용이 즉시 불가능해지는 것은 아니/);

    // Mode switch reconciliation never leaves an invalid warning/critical threshold pair
    const rawToNorm = reconcileThresholdPairForModeSwitch('normalized_below', 1, 10, 5);
    assert.equal(rawToNorm.adjusted, true);
    assert.equal(
      validateThresholdPair('normalized_below', rawToNorm.warningThreshold, rawToNorm.criticalThreshold).valid,
      true
    );

    const normToRaw = reconcileThresholdPairForModeSwitch('raw_above', 30, 15, 5);
    assert.equal(normToRaw.adjusted, true);
    assert.equal(
      validateThresholdPair('raw_above', normToRaw.warningThreshold, normToRaw.criticalThreshold).valid,
      true
    );
  });
});
