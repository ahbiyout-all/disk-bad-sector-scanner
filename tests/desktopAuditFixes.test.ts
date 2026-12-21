import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scanDeletedFilesReal } from '../src/utils/recovery/deletedFilesScanner';
import {
  getDeepRecoverDllStatus,
  readArtifactReportViaDeepRecoverDllNative,
  runNativeDeepRecoverScan
} from '../src/utils/deepRecoverDllBridge';
import type { DiskDrive } from '../src/types';

const rootDir = path.resolve(import.meta.dirname, '..');

function makeTauriPhysicalDrive(driveIndex = 1): DiskDrive {
  return {
    id: `drive-tauri-physical-${driveIndex}`,
    name: `PhysicalDrive${driveIndex}`,
    model: 'Test NVMe SSD 1TB',
    serialNumber: 'SN-TEST-0001',
    firmware: 'FW1.0',
    type: 'NVMe',
    capacityGb: 512,
    totalSectors: 100_000_000,
    interface: 'NVMe PCIe 4.0',
    healthScore: 98,
    temperatureC: 37,
    powerOnHours: 240,
    mountPoint: 'D:',
    smartAttributes: [],
    hardwareSpecs: {
      logicalSectorSize: 512,
      physicalSectorSize: 4096,
      devicePhysicalPath: `\\\\.\\PhysicalDrive${driveIndex}`,
      partitions: [
        {
          letterOrMount: 'D:',
          label: 'DataVol',
          fileSystem: 'NTFS',
          totalGb: 500,
          usedGb: 120,
          freeGb: 380,
          usedPercentage: 24
        }
      ]
    } as DiskDrive['hardwareSpecs']
  };
}

describe('Desktop Audit Fixes — Protocol, IPC Fallbacks, Dialogs & Honest Labels', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('implements NVMe Device Self-Test (0x14 + Log Page 0x06) and ATA Security Erase rollback (0xF1->0xF3->0xF4 / 0xF6) in lib.rs', () => {
    const libRs = fs.readFileSync(path.join(rootDir, 'src', 'native', 'rust', 'src', 'lib.rs'), 'utf8');

    assert.match(libRs, /fn ds_is_nvme_bus_device\(/);
    assert.match(libRs, /fn ds_nvme_send_device_self_test\(/);
    assert.match(libRs, /fn ds_nvme_query_self_test_log\(/);
    // NVMe Log Page 0x06 and Admin Opcode 0x14
    assert.match(libRs, /0x14/);
    assert.match(libRs, /0x06/);

    // ATA Security Erase protocol sequence + 0xF6 Disable Password rollback
    assert.match(libRs, /const TEMP_ERASE_PW: \[u8; 32\] = \*b"DiskSentinelTempErase00000000000"/);
    assert.match(libRs, /0xF1/);
    assert.match(libRs, /0xF3/);
    assert.match(libRs, /0xF4/);
    assert.match(libRs, /0xF6/);
    assert.match(libRs, /send_ata_sec_data_out\(0xF6, pw_ref, 30\)/);
  });

  it('provides pure-Rust DeepRecover IPC fallbacks and active dialog owner + WinRT toast + background tray guardian in src-tauri/src/main.rs', () => {
    const mainRs = fs.readFileSync(path.join(rootDir, 'src-tauri', 'src', 'main.rs'), 'utf8');

    // Pure-Rust DeepRecover fallbacks
    assert.match(mainRs, /fn parse_deep_recover_media_target\(/);
    assert.match(mainRs, /fn rust_deep_recover_scan_fallback\(/);
    assert.match(mainRs, /fn rust_resolve_artifact_spans\(/);
    assert.match(mainRs, /fn rust_read_artifact_buffer_fallback\(/);
    assert.match(mainRs, /fn rust_extract_artifact_to_path_fallback\(/);
    assert.match(mainRs, /"engineSource": "rust-ipc-fallback"/);

    // Owner HWND focus for Win32 common dialogs
    assert.match(mainRs, /fn get_active_dialog_owner_hwnd\(\) -> isize/);
    assert.match(mainRs, /ofn\.hwnd_owner = owner_hwnd;/);
    assert.match(mainRs, /hwnd_owner: owner_hwnd,/);

    // WinRT Toast + longer NotifyIcon fallback & background guardian monitor
    assert.match(mainRs, /fn dispatch_windows_notification_sync\(/);
    assert.match(mainRs, /ToastNotificationManager/);
    assert.match(mainRs, /Start-Sleep -Milliseconds 6000/);
    assert.match(mainRs, /fn spawn_background_tray_guardian_monitor\(\)/);
    assert.match(mainRs, /GUARDIAN_BG_SHUTDOWN/);
  });

  it('routes deletedFilesScanner through rust-ipc-fallback when DiskSentinelDeepRecover.dll is absent', async () => {
    const invokedCmds: string[] = [];
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {},
      __TAURI__: {
        core: {
          invoke: async (cmd: string) => {
            invokedCmds.push(cmd);
            if (cmd === 'inspect_deep_recover_dll_status') {
              return {
                nativeDllLoaded: false,
                dllPath: null,
                version: '4.7.8-rust-core',
                capabilityMask: 0x1ff,
                selfTestPassed: true,
                supportedSignatureCount: 24,
                selfTestCrc32: 0xcbf43926
              };
            }
            if (cmd === 'deep_recover_scan_media') {
              return {
                engineSource: 'rust-ipc-fallback',
                scannedUnits: 128,
                detectedFsKind: 1,
                artifacts: [
                  {
                    artifactIndex: 0,
                    fsKind: 1,
                    sourceKind: 1,
                    confidencePct: 92,
                    footerVerified: true,
                    isDeleted: true,
                    isDirectory: false,
                    sizeBytes: 4096,
                    offsetBytes: 1_048_576,
                    startLba: 2048,
                    partitionStartLba: 2048,
                    bytesPerSector: 512,
                    sectorsPerCluster: 8,
                    fatStartSector: 0,
                    clusterHeapSector: 0,
                    firstCluster: 0,
                    mftRecordNumber: 42,
                    crc32: 0x1234abcd,
                    shannonEntropy: 5.4,
                    zeroPaddedSectors: 0,
                    collisionState: 0,
                    conflictPct: 0,
                    deletedTimestampUnix: 1_760_000_000,
                    validationState: 1,
                    runs: [{ lcnStart: 100, clusterCount: 1 }],
                    fileName: 'recovered_contract.pdf',
                    fullPath: '\\Users\\Docs\\recovered_contract.pdf',
                    extension: 'pdf',
                    signatureName: 'PDF Document',
                    conflictHint: ''
                  }
                ]
              };
            }
            if (cmd === 'deep_recover_read_artifact_with_report') {
              return {
                bytes: [0x25, 0x50, 0x44, 0x46],
                zeroPaddedSectors: 1,
                validationState: 3
              };
            }
            return null;
          }
        }
      }
    };

    const dllStatus = await getDeepRecoverDllStatus();
    assert.equal(dllStatus.nativeDllLoaded, false);
    assert.equal(dllStatus.backendMode, 'rust-ipc-fallback');

    const directScan = await runNativeDeepRecoverScan({
      targetPath: '\\\\.\\PhysicalDrive1',
      mode: 'deleted',
      depthMode: 0,
      maxScanBytes: 0,
      sectorSize: 512
    });
    assert.equal(directScan?.engineSource, 'rust-ipc-fallback');
    assert.equal(directScan?.artifacts.length, 1);

    const report = await readArtifactReportViaDeepRecoverDllNative({
      targetPath: '\\\\.\\PhysicalDrive1',
      artifact: directScan!.artifacts[0]
    });
    assert.equal(report?.zeroPaddedSectors, 1);
    assert.deepEqual(Array.from(report?.bytes ?? []), [0x25, 0x50, 0x44, 0x46]);

    const drive = makeTauriPhysicalDrive(1);
    const logs: string[] = [];
    const scanOut = await scanDeletedFilesReal(
      { kind: 'tauri_drive', drive },
      {
        scanDepth: 'standard',
        fileFilterType: 'all',
        onLog: msg => logs.push(msg)
      }
    );

    assert.equal(scanOut.files.length, 1);
    assert.equal(scanOut.files[0].name, 'recovered_contract.pdf');
    assert.equal(scanOut.detectedFilesystem, 'NTFS');
    assert.ok(invokedCmds.includes('deep_recover_scan_media'));
    assert.ok(logs.some(line => line.includes('DeepRecover Rust Engine')));
  });

  it('uses honest behavior-aligned copy in BitCarvingRecoveryModal and SmartRemapModal', () => {
    const bitCarveSrc = fs.readFileSync(
      path.join(rootDir, 'src', 'components', 'BitCarvingRecoveryModal.tsx'),
      'utf8'
    );
    const smartRemapSrc = fs.readFileSync(
      path.join(rootDir, 'src', 'components', 'SmartRemapModal.tsx'),
      'utf8'
    );

    // BitCarvingRecoveryModal shows ECC bits only when > 0
    assert.match(bitCarveSrc, /result\.eccRecoveredBits > 0 \?/);
    assert.match(bitCarveSrc, /헤더 시그니처 &amp; EOF 경계 스캔/);

    // SmartRemapModal removes claims of software-level ECC parity check / direct 05h remap
    assert.doesNotMatch(smartRemapSrc, /심층 3단계 ECC 정합/);
    assert.doesNotMatch(smartRemapSrc, /05h 예비 트랙 재할당 \(Remap\)/);
    assert.doesNotMatch(smartRemapSrc, /ECC 패리티 & 0x00 무결성 검증/);
    assert.match(smartRemapSrc, /프로브 \+ 0x00 재판독 검증/);
    assert.match(smartRemapSrc, /이중 덮어쓰기 재할당 유도/);
  });

  it('caches NTFS Resident payloads, guards unaligned/>2TiB DiskSpans, separates Win32 error 50/19, and disables Conveyance on NVMe', () => {
    const mainRs = fs.readFileSync(path.join(rootDir, 'src-tauri', 'src', 'main.rs'), 'utf8');
    const healthDash = [
      fs.readFileSync(path.join(rootDir, 'src', 'components', 'HealthSummaryDashboard.tsx'), 'utf8'),
      fs.readFileSync(
        path.join(rootDir, 'src', 'components', 'health', 'SmartAttributesTablePanel.tsx'),
        'utf8'
      )
    ].join('\n');

    // NTFS Resident payload cache & aligned DiskSpans > 2 TiB guard
    assert.match(mainRs, /RUST_DEEP_RECOVER_RESIDENT_CACHE/);
    assert.match(mainRs, /RecoveryDataExtent::Resident\(res_bytes\)/);
    assert.match(mainRs, /spans\.len\(\) > 1/);
    assert.match(mainRs, /\(byte_off \/ eff_ss\) <= u32::MAX as u64/);

    // Clear Win32 error 50 vs 19 sanitize diagnostics
    assert.match(mainRs, /else if win32_err == 19/);
    assert.match(mainRs, /else if win32_err == 50/);

    // NVMe drives disable ATA-only Conveyance Self-Test button
    assert.match(healthDash, /drive\.type === 'NVMe'/);
    assert.match(healthDash, /ATA\/SATA 전용 \(NVMe 미지원\)/);
    assert.match(healthDash, /NVMe Device Self-test \(0x14\)/);
  });
});

