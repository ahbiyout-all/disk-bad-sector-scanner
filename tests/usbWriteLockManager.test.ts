/**
 * @file usbWriteLockManager.test.ts
 * @brief Unit tests for sudden USB write-protection diagnostics, offline CLI generation,
 *        system-drive safety guards, and ExternalDeviceModal / Tauri IPC wiring.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { DiskDrive } from '../src/types';
import {
  buildUsbWriteLockRecoveryCommands,
  classifyUsbWriteLockCause,
  diagnoseUsbWriteLock,
  extractNormalizedVolumeLetters,
  remediateUsbWriteLock
} from '../src/utils/usbWriteLockManager';

function makeDrive(overrides: Partial<DiskDrive> = {}): DiskDrive {
  return {
    id: 'drive-tauri-physical-2',
    name: 'SanDisk Ultra USB 3.0',
    model: 'SanDisk Ultra USB 3.0',
    serialNumber: '4C53000123456789',
    firmware: '1.00',
    interface: 'USB 3.0',
    type: 'USB',
    isExternal: true,
    capacityGb: 64,
    totalSectors: 125_000_000,
    mountPoint: 'E:',
    healthScore: 88,
    temperatureC: 36,
    powerOnHours: 120,
    smartAttributes: [],
    ...overrides
  };
}

describe('usbWriteLockManager', () => {
  it('classifies every sudden USB write-lock scenario accurately', () => {
    const sandbox = classifyUsbWriteLockCause({
      isSupportedRuntime: false,
      isDiskOffline: false,
      isDiskReadOnly: false,
      registryWriteProtectValue: null,
      kernelIsWritable: null,
      kernelWin32ErrorCode: null,
      dirtyVolumes: []
    });
    assert.equal(sandbox.cause, 'SIMULATION_UNAVAILABLE');
    assert.equal(sandbox.canAutoRemediate, false);
    assert.equal(sandbox.layers.length, 5);

    const mixed = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: true,
      registryWriteProtectValue: 1,
      kernelIsWritable: false,
      kernelWin32ErrorCode: 19,
      dirtyVolumes: []
    });
    assert.equal(mixed.cause, 'MIXED_SOFTWARE_LOCKS');
    assert.equal(mixed.canAutoRemediate, true);

    const diskRo = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: true,
      registryWriteProtectValue: 0,
      kernelIsWritable: false,
      kernelWin32ErrorCode: 19,
      dirtyVolumes: []
    });
    assert.equal(diskRo.cause, 'SOFTWARE_DISK_READONLY');
    assert.equal(diskRo.canAutoRemediate, true);

    const regRo = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: false,
      registryWriteProtectValue: 1,
      kernelIsWritable: false,
      kernelWin32ErrorCode: 19,
      dirtyVolumes: []
    });
    assert.equal(regRo.cause, 'WINDOWS_REGISTRY_POLICY');
    assert.equal(regRo.canAutoRemediate, true);

    const regRoNonOne = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: false,
      registryWriteProtectValue: 2,
      kernelIsWritable: false,
      kernelWin32ErrorCode: 19,
      dirtyVolumes: []
    });
    assert.equal(regRoNonOne.cause, 'WINDOWS_REGISTRY_POLICY');
    assert.equal(regRoNonOne.canAutoRemediate, true);
    assert.ok(regRoNonOne.summary.includes('WriteProtect=2'));

    const hwEol = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: false,
      registryWriteProtectValue: 0,
      kernelIsWritable: false,
      kernelWin32ErrorCode: 19,
      dirtyVolumes: []
    });
    assert.equal(hwEol.cause, 'HARDWARE_CONTROLLER_EOL_LOCK');
    assert.equal(hwEol.canAutoRemediate, false);
    assert.equal(
      hwEol.layers.find(l => l.id === 'controller_nand_eol')?.status,
      'LOCKED'
    );

    const dirty = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: false,
      registryWriteProtectValue: null,
      kernelIsWritable: true,
      kernelWin32ErrorCode: 0,
      dirtyVolumes: ['E:']
    });
    assert.equal(dirty.cause, 'FILESYSTEM_DIRTY_OR_VOLUME_LOCK');
    assert.equal(dirty.canAutoRemediate, false);

    const normal = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline: false,
      isDiskReadOnly: false,
      registryWriteProtectValue: 0,
      kernelIsWritable: true,
      kernelWin32ErrorCode: 0,
      dirtyVolumes: []
    });
    assert.equal(normal.cause, 'NORMAL_WRITABLE');
    assert.equal(normal.canAutoRemediate, false);
  });

  it('extracts normalized volume letters and builds safe offline CLI commands', () => {
    const usb = makeDrive({ mountPoint: 'f:\\, g:' });
    assert.deepEqual(extractNormalizedVolumeLetters(usb), ['F:', 'G:']);

    const usbCommands = buildUsbWriteLockRecoveryCommands(usb, 2);
    const diskpartCmd = usbCommands.find(c => c.id === 'win_diskpart_clear');
    assert.ok(diskpartCmd);
    assert.ok(diskpartCmd.command.includes('select disk 2'));
    assert.ok(diskpartCmd.command.includes('attributes disk clear readonly'));
    assert.equal(Boolean(diskpartCmd.blockedForSystemDrive), false);

    const chkdskCmd = usbCommands.find(c => c.id === 'win_chkdsk');
    assert.ok(chkdskCmd);
    assert.ok(chkdskCmd.command.includes('chkdsk F: /f /x'));

    const osDrive = makeDrive({
      id: 'drive-tauri-physical-0',
      model: 'NVMe OS Drive',
      isExternal: false,
      mountPoint: 'C:'
    });
    const osCommands = buildUsbWriteLockRecoveryCommands(osDrive, 0);
    const osDiskpart = osCommands.find(c => c.id === 'win_diskpart_clear');
    assert.equal(osDiskpart?.blockedForSystemDrive, true);
  });

  it('enforces honest sandbox fallback and system-drive refusal on remediation', async () => {
    const usb = makeDrive();
    const diag = await diagnoseUsbWriteLock(usb);
    assert.equal(diag.cause, 'SIMULATION_UNAVAILABLE');
    assert.equal(diag.canAutoRemediate, false);

    const osDrive = makeDrive({
      id: 'drive-tauri-physical-0',
      isExternal: false,
      mountPoint: 'C:'
    });
    const blocked = await remediateUsbWriteLock(osDrive, 'clear_disk_readonly');
    assert.equal(blocked.success, false);
    assert.match(blocked.message, /안전 차단/);
  });

  it('wires writelock tab in ExternalDeviceModal and native commands in Tauri main.rs', () => {
    const modalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ExternalDeviceModal.tsx'),
      'utf8'
    );
    assert.ok(modalSrc.includes("'writelock'"));
    assert.ok(modalSrc.includes('UsbWriteLockPanel'));

    const tauriSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src-tauri/src/main.rs'),
      'utf8'
    );
    assert.ok(tauriSrc.includes('async fn diagnose_usb_write_lock'));
    assert.ok(tauriSrc.includes('async fn remediate_usb_write_lock'));
    assert.ok(tauriSrc.includes('IOCTL_DISK_IS_WRITABLE_RAW'));
    assert.ok(tauriSrc.includes('FSCTL_IS_VOLUME_DIRTY_RAW'));
    assert.ok(tauriSrc.includes('diagnose_usb_write_lock,'));
    assert.ok(tauriSrc.includes('remediate_usb_write_lock,'));
  });
});
