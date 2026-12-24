import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  DiskDrive,
  SmartExtendedLogsResponse,
  SmartHistorySnapshot,
} from '../src/types';
import {
  buildFirmwareDiagnosticStream,
  decodeAtaErrorRegisters,
  decodeVendorSpecificErrorCode,
  exportFirmwareDiagnosticStream,
  filterFirmwareDiagnosticEntries,
  parseRawVendorDiagnosticText,
  summarizeFirmwareDiagnosticStream,
} from '../src/utils/firmwareDiagnosticLogEngine';
import { FirmwareDiagnosticLogStream } from '../src/components/health/FirmwareDiagnosticLogStream';

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drv-sam-990',
    name: 'Samsung SSD 990 PRO 2TB',
    model: 'Samsung SSD 990 PRO 2TB',
    serialNumber: 'S6Z2NJ0T000001A',
    firmware: '4B2QJXD7',
    type: 'NVMe',
    capacityGb: 2000,
    totalSectors: 3907029168,
    interface: 'PCIe 4.0 x4 NVMe',
    healthScore: 84,
    temperatureC: 48,
    powerOnHours: 1420,
    smartAttributes: [
      {
        id: 5,
        name: 'Reallocated Sectors Count',
        current: 92,
        worst: 92,
        threshold: 10,
        raw: '6',
        status: 'warning',
        description: 'Remapped defect sectors',
      },
      {
        id: 198,
        name: 'Offline Uncorrectable',
        current: 90,
        worst: 90,
        threshold: 0,
        raw: '2',
        status: 'critical',
        description: 'Uncorrectable offline sectors',
      },
      {
        id: 9,
        name: 'Power-On Hours',
        current: 100,
        worst: 100,
        threshold: 0,
        raw: '1420',
        status: 'good',
        description: 'Total powered hours',
      },
    ],
    ...overrides,
  };
}

test('decodeAtaErrorRegisters decodes STS, ERR, and CMD bitflags accurately', () => {
  const decoded = decodeAtaErrorRegisters(0x51, 0x40, 0x25);
  assert.deepEqual(decoded.statusBits, ['DRDY', 'DSC', 'ERR']);
  assert.deepEqual(decoded.errorBits, ['UNC']);
  assert.equal(decoded.commandName, 'READ DMA EXT');
  assert.match(decoded.summaryText, /UNC/);
  assert.match(decoded.summaryText, /READ DMA EXT/);

  const icrc = decodeAtaErrorRegisters(0x51, 0x84, 0x60);
  assert.ok(icrc.errorBits.includes('ICRC/BBK'));
  assert.ok(icrc.errorBits.includes('ABRT'));
  assert.equal(icrc.commandName, 'READ FPDMA QUEUED (NCQ)');
});

test('decodeVendorSpecificErrorCode produces vendor-aware analysis', () => {
  const samsungUnc = decodeVendorSpecificErrorCode('samsung', 'UNC', 'ATA');
  assert.match(samsungUnc, /Samsung/i);
  assert.match(samsungUnc, /Uncorrectable/i);

  const nvmeMdie = decodeVendorSpecificErrorCode('wd', 'NVME-MDIE', 'NVMe');
  assert.match(nvmeMdie, /NVMe/i);
  assert.match(nvmeMdie, /Media and Data Integrity/i);
});

test('buildFirmwareDiagnosticStream combines native logs, snapshot deltas, and telemetry', () => {
  const drive = makeDrive();
  const nativeLogs: SmartExtendedLogsResponse = {
    supported: true,
    protocol: 'ATA',
    totalErrorCount: 1,
    errorLogs: [
      {
        errorNumber: 12,
        lifeTimeHours: 1418,
        lba: 107187,
        statusFlags: 0x51,
        errorFlags: 0x40,
        errorMnemonic: 'UNC',
        commandReg: 0x25,
      },
    ],
    selfTestLogs: [
      {
        index: 1,
        testCode: 1,
        testType: 'Short offline',
        statusCode: 0x00,
        statusText: 'Completed without error',
        remainingPct: 0,
        lifeTimeHours: 1400,
        failingLba: null,
      },
    ],
  };

  const snapshots: SmartHistorySnapshot[] = [
    {
      id: 'snap-1',
      driveId: drive.id,
      driveModel: drive.model,
      driveSerial: drive.serialNumber,
      timestamp: 1700000000000,
      source: 'manual',
      healthScore: 95,
      temperatureC: 40,
      powerOnHours: 1200,
      smartAttributes: [
        {
          id: 5,
          name: 'Reallocated Sectors Count',
          current: 98,
          worst: 98,
          threshold: 10,
          raw: '2',
          status: 'warning',
          description: '',
        },
      ],
    },
    {
      id: 'snap-2',
      driveId: drive.id,
      driveModel: drive.model,
      driveSerial: drive.serialNumber,
      timestamp: 1700086400000,
      source: 'manual',
      healthScore: 84,
      temperatureC: 48,
      powerOnHours: 1420,
      smartAttributes: [
        {
          id: 5,
          name: 'Reallocated Sectors Count',
          current: 92,
          worst: 92,
          threshold: 10,
          raw: '6',
          status: 'warning',
          description: '',
        },
      ],
    },
  ];

  const entries = buildFirmwareDiagnosticStream({
    drive,
    nativeLogs,
    smartSnapshots: snapshots,
  });

  // 1 native error + 1 selftest + 1 snapshot delta + 2 active telemetry attributes = 5
  assert.equal(entries.length, 5);
  assert.equal(entries[0].severity, 'critical');
  assert.ok(entries.some((e) => e.source === 'ata_error_log' && e.lba === 107187));
  assert.ok(entries.some((e) => e.source === 'smart_delta' && e.errorCode === 'SMART-05'));
  assert.ok(entries.some((e) => e.source === 'selftest_log' && e.severity === 'info'));
  // Healthy attr ID 9 must NOT produce a noisy error entry
  assert.ok(!entries.some((e) => e.attributeId === 9));

  const summary = summarizeFirmwareDiagnosticStream(entries);
  assert.equal(summary.total, 5);
  assert.equal(summary.withLbaCount, 1);
  assert.ok(summary.critical >= 2);

  const lbaOnly = filterFirmwareDiagnosticEntries(entries, {
    severity: 'all',
    source: 'all',
    searchQuery: '',
    onlyWithLba: true,
  });
  assert.equal(lbaOnly.length, 1);
  assert.equal(lbaOnly[0].lba, 107187);

  const jsonOut = exportFirmwareDiagnosticStream(entries, drive, 'json');
  const parsedJson = JSON.parse(jsonOut);
  assert.equal(parsedJson.summary.total, 5);
  assert.equal(parsedJson.drive.firmware, '4B2QJXD7');

  const logOut = exportFirmwareDiagnosticStream(entries, drive, 'log');
  assert.match(logOut, /Firmware Diagnostic Log Stream/);
  assert.match(logOut, /LBA=107187/);
});

test('parseRawVendorDiagnosticText parses smartctl, nvme-cli, and raw register lines', () => {
  const drive = makeDrive({ type: 'HDD', interface: 'SATA 6Gb/s' });
  const sample = [
    'Error 12 occurred at disk power-on lifetime: 1420 hours',
    'Error: UNC at LBA = 0x01a2b3 = 107187',
    'error_count : 4 status_field : 0x4281 lba : 994812',
    'STS=0x51 ERR=0x80 CMD=0x60 LBA=4455',
    'unrelated header line',
  ].join('\n');

  const result = parseRawVendorDiagnosticText(sample, drive);
  assert.equal(result.entries.length, 3);
  assert.equal(result.skippedLines, 1);
  assert.equal(result.entries[0].errorCode, 'UNC');
  assert.equal(result.entries[0].lba, 107187);
  assert.equal(result.entries[0].lifeTimeHours, 1420);
  assert.equal(result.entries[1].protocol, 'NVMe');
  assert.equal(result.entries[1].lba, 994812);
  assert.equal(result.entries[2].commandReg, 0x60);
  assert.equal(result.entries[2].lba, 4455);
});

test('SSR smoke test renders FirmwareDiagnosticLogStream in both populated and empty states', () => {
  const drive = makeDrive();
  const nativeLogs: SmartExtendedLogsResponse = {
    supported: true,
    protocol: 'ATA',
    totalErrorCount: 1,
    errorLogs: [
      {
        errorNumber: 7,
        lifeTimeHours: 1419,
        lba: 55102,
        statusFlags: 0x51,
        errorFlags: 0x40,
        errorMnemonic: 'UNC',
        commandReg: 0x25,
      },
    ],
    selfTestLogs: [],
  };

  const populatedHtml = renderToStaticMarkup(
    React.createElement(FirmwareDiagnosticLogStream, {
      drive,
      nativeLogs,
      isTauriRuntime: true,
      locale: 'en',
    })
  );
  assert.match(populatedHtml, /Firmware Diagnostic Log Stream/);
  assert.match(populatedHtml, /UNC/);
  assert.match(populatedHtml, /55,102/);
  assert.match(populatedHtml, /READ DMA EXT/);

  const healthyDrive = makeDrive({ smartAttributes: [] });
  const emptyHtml = renderToStaticMarkup(
    React.createElement(FirmwareDiagnosticLogStream, {
      drive: healthyDrive,
      nativeLogs: null,
      isTauriRuntime: false,
      locale: 'ko',
    })
  );
  assert.match(emptyHtml, /펌웨어 진단 로그 스트림/);
  assert.match(emptyHtml, /기록된 저수준 펌웨어 오류가 없습니다/);
});
