import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getV5AccelerationStatus,
  invokeV5Argon2DeriveHex,
  invokeV5AutoDetectRaid,
  invokeV5InspectMultiOsFs,
  invokeV5InspectVirtualContainer,
  invokeV5RepairMediaContainer,
  invokeV5ValidateForensicContainer
} from '../src/utils/nativeEngine/v5ParityBridges';
import {
  repairMediaInWorker,
  runArgon2InWorker,
  validateContainerInWorker
} from '../src/utils/workerPool';
import { inspectVirtualContainerNative } from '../src/utils/imageContainers';
import { autoDetectRaidGeometry, RaidMemberSource } from '../src/utils/raidReconstructor';

const root = process.cwd();

type MockInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

async function withMockTauri(invokeFn: MockInvoke, run: () => Promise<void>) {
  const g = globalThis as unknown as Record<string, unknown>;
  const prevWindow = g.window;
  g.window = {
    __TAURI__: {
      core: {
        invoke: invokeFn
      }
    }
  };
  try {
    await run();
  } finally {
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
  }
}

describe('v5.1.0 Native Tauri IPC Parity Bridges', () => {
  it('returns null safely for all 6 v5 IPC commands outside Tauri Desktop', async () => {
    const status = getV5AccelerationStatus();
    assert.equal(status.nativeIpcActive, false);
    assert.ok(status.mode === 'main-thread' || status.mode === 'web-worker');

    assert.equal(await invokeV5InspectVirtualContainer('C:\\disk.vhd'), null);
    assert.equal(await invokeV5InspectMultiOsFs(new Uint8Array(64)), null);
    assert.equal(
      await invokeV5AutoDetectRaid([
        { id: 'd0', bytes: new Uint8Array(512) },
        { id: 'd1', bytes: new Uint8Array(512) }
      ]),
      null
    );
    assert.equal(await invokeV5ValidateForensicContainer(new Uint8Array([0xff, 0xd8]), 'jpg'), null);
    assert.equal(await invokeV5RepairMediaContainer(new Uint8Array([0xff, 0xd8]), 'jpg'), null);
    assert.equal(
      await invokeV5Argon2DeriveHex({
        variant: 'argon2id',
        password: new Uint8Array([1, 2, 3]),
        salt: new Uint8Array(16),
        timeCost: 1,
        memoryKiB: 16,
        parallelism: 1,
        tagLen: 16
      }),
      null
    );
  });

  it('invokes exact Rust command names and argument keys when Tauri IPC is present', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    await withMockTauri(
      async (cmd, args) => {
        calls.push({ cmd, args });
        switch (cmd) {
          case 'v5_inspect_virtual_container':
            return {
              format: 'vhd',
              virtualSizeBytes: 1048576,
              sectorSize: 512,
              blockSizeBytes: 2097152,
              description: 'Mock Fixed VHD',
              supportsCompressedChunks: false
            };
          case 'v5_inspect_multi_os_fs':
            return {
              superblock: {
                kind: 'xfs',
                blockSize: 4096,
                totalBlocks: 256,
                totalBytes: 1048576,
                label: 'DATA',
                isEncryptedHint: false,
                detail: 'XFSB header'
              },
              hitCount: 1,
              hits: [
                {
                  fsKind: 'xfs',
                  name: 'report.pdf',
                  path: '/report.pdf',
                  byteOffset: 4096,
                  sizeBytes: 1200,
                  isDeleted: true
                }
              ]
            };
          case 'v5_auto_detect_raid':
            return [
              {
                level: 'raid0',
                stripeSizeBytes: 65536,
                diskOrder: ['m0', 'm1'],
                score: 91,
                reason: 'MBR 0x55AA matched'
              }
            ];
          case 'v5_validate_forensic_container':
            return {
              format: 'jpeg',
              isValid: false,
              canAutoRepair: true,
              issues: ['Missing EOI marker'],
              detail: 'Truncated JPEG footer'
            };
          case 'v5_repair_media_container':
            return {
              repairedBytes: [0xff, 0xd8, 0xff, 0xd9],
              actions: ['Appended missing JPEG EOI (0xFFD9)']
            };
          case 'v5_argon2_derive_hex':
            return 'deadbeef01020304';
          default:
            throw new Error(`Unexpected command ${cmd}`);
        }
      },
      async () => {
        const accel = getV5AccelerationStatus();
        assert.equal(accel.mode, 'tauri-rust');
        assert.equal(accel.nativeIpcActive, true);
        assert.equal(accel.labelEn, 'Rust Native v5.1');

        const c = await invokeV5InspectVirtualContainer('D:\\sample.vhd');
        assert.equal(c?.format, 'vhd');
        assert.equal(c?.virtualSizeBytes, 1048576);

        const fsInfo = await invokeV5InspectMultiOsFs(new Uint8Array([0x58, 0x46, 0x53, 0x42]));
        assert.equal(fsInfo?.superblock?.kind, 'xfs');
        assert.equal(fsInfo?.hitCount, 1);

        const raid = await invokeV5AutoDetectRaid(
          [
            { id: 'm0', bytes: new Uint8Array(16) },
            { id: 'm1', bytes: new Uint8Array(16) }
          ],
          [4096, 65536]
        );
        assert.equal(raid?.[0].level, 'raid0');
        assert.equal(raid?.[0].stripeSizeBytes, 65536);

        const val = await invokeV5ValidateForensicContainer(new Uint8Array([0xff, 0xd8]), 'jpg');
        assert.equal(val?.isValid, false);
        assert.equal(val?.canAutoRepair, true);

        const rep = await invokeV5RepairMediaContainer(new Uint8Array([0xff, 0xd8]), 'jpg');
        assert.deepEqual(Array.from(rep?.repaired || []), [0xff, 0xd8, 0xff, 0xd9]);

        const derived = await invokeV5Argon2DeriveHex({
          variant: 'argon2id',
          password: new Uint8Array([112, 97, 115, 115]),
          salt: new Uint8Array(16),
          timeCost: 2,
          memoryKiB: 32,
          parallelism: 1,
          tagLen: 8
        });
        assert.deepEqual(Array.from(derived || []), [0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);

        const argonCall = calls.find(entry => entry.cmd === 'v5_argon2_derive_hex');
        assert.ok(argonCall?.args);
        assert.equal(argonCall?.args?.memoryKib, 32);
        assert.equal(argonCall?.args?.timeCost, 2);
        assert.equal(argonCall?.args?.tagLen, 8);
        assert.equal(
          calls.map(entry => entry.cmd).join(','),
          [
            'v5_inspect_virtual_container',
            'v5_inspect_multi_os_fs',
            'v5_auto_detect_raid',
            'v5_validate_forensic_container',
            'v5_repair_media_container',
            'v5_argon2_derive_hex'
          ].join(',')
        );
      }
    );
  });

  it('rejects malformed hex from v5_argon2_derive_hex cleanly', async () => {
    await withMockTauri(
      async () => 'not-valid-hex!',
      async () => {
        const res = await invokeV5Argon2DeriveHex({
          variant: 'argon2i',
          password: new Uint8Array([1]),
          salt: new Uint8Array(16),
          timeCost: 1,
          memoryKiB: 16,
          parallelism: 1,
          tagLen: 8
        });
        assert.equal(res, null);
      }
    );
  });

  it('routes workerPool, inspectVirtualContainerNative, and autoDetectRaidGeometry native-first with clean fallback', async () => {
    await withMockTauri(
      async cmd => {
        if (cmd === 'v5_argon2_derive_hex') return '0011223344556677';
        if (cmd === 'v5_validate_forensic_container') {
          return {
            format: 'jpeg',
            isValid: false,
            canAutoRepair: true,
            issues: ['EOI missing'],
            detail: 'Rust check'
          };
        }
        if (cmd === 'v5_repair_media_container') {
          return {
            repairedBytes: [0xff, 0xd8, 0xff, 0xd9],
            actions: ['rust-eoi-fix']
          };
        }
        if (cmd === 'v5_inspect_virtual_container') {
          return {
            format: 'qcow2',
            virtualSizeBytes: 2097152,
            sectorSize: 512,
            blockSizeBytes: 65536,
            description: 'Mock QCOW2',
            supportsCompressedChunks: true
          };
        }
        if (cmd === 'v5_auto_detect_raid') {
          return [
            {
              level: 'raid5_ls',
              stripeSizeBytes: 65536,
              diskOrder: ['a', 'b', 'c'],
              score: 88,
              reason: 'Parity XOR clean'
            }
          ];
        }
        throw new Error(`Unexpected ${cmd}`);
      },
      async () => {
        const dk = await runArgon2InWorker({
          type: 2,
          password: new Uint8Array([97, 98]),
          salt: new Uint8Array(16),
          timeCost: 1,
          memoryKiB: 16,
          parallelism: 1,
          hashLength: 8
        });
        assert.deepEqual(Array.from(dk), [0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77]);

        const val = await validateContainerInWorker(new Uint8Array([0xff, 0xd8]), 'jpg');
        assert.equal(val.valid, false);
        assert.ok(val.warnings.includes('EOI missing'));

        const rep = await repairMediaInWorker(new Uint8Array([0xff, 0xd8]), 'jpg');
        assert.deepEqual(Array.from(rep.repaired), [0xff, 0xd8, 0xff, 0xd9]);
        assert.deepEqual(rep.actions, ['rust-eoi-fix']);

        const container = await inspectVirtualContainerNative('E:\\vm.qcow2');
        assert.equal(container?.engine, 'tauri-rust');
        assert.equal(container?.format, 'qcow2');

        const makeMember = (id: string): RaidMemberSource => ({
          id,
          label: id,
          sizeBytes: 1024 * 1024,
          sectorSize: 512,
          readRange: async () => new Uint8Array(4096)
        });
        const guesses = await autoDetectRaidGeometry([makeMember('a'), makeMember('b'), makeMember('c')]);
        assert.equal(guesses.length, 1);
        assert.equal(guesses[0].level, 'raid5_ls');
        assert.match(guesses[0].detectedHint, /\[Rust v5\.1\]/);
      }
    );

    // Fallback outside Tauri using a real File
    const rawFile = new File([new Uint8Array(65536)], 'fallback.img');
    const fallbackInfo = await inspectVirtualContainerNative('fallback.img', rawFile);
    assert.equal(fallbackInfo?.engine, 'ts-parity');
    assert.equal(fallbackInfo?.format, 'raw');
  });

  it('resolves numeric Rust RAID indices, parses container detail flags cleanly, and routes PDF/ZIP to TS validator', async () => {
    await withMockTauri(
      async cmd => {
        if (cmd === 'v5_auto_detect_raid') {
          return [
            {
              level: 'raid5_ls',
              stripeSizeBytes: 65536,
              diskOrder: [2, 0, 1],
              score: 95,
              reason: 'Numeric order from Rust'
            }
          ];
        }
        if (cmd === 'v5_validate_forensic_container') {
          return {
            format: 'jpeg',
            isValid: true,
            canAutoRepair: false,
            issues: [],
            detail: 'SOI=true DHT=true EOI=true'
          };
        }
        throw new Error(`Unexpected command ${cmd}`);
      },
      async () => {
        const makeMember = (id: string): RaidMemberSource => ({
          id,
          label: id,
          sizeBytes: 1024 * 1024,
          sectorSize: 512,
          readRange: async () => new Uint8Array(4096)
        });
        const guesses = await autoDetectRaidGeometry([
          makeMember('drive-alpha'),
          makeMember('drive-beta'),
          makeMember('drive-gamma')
        ]);
        assert.deepEqual(guesses[0].memberOrderIds, ['drive-gamma', 'drive-alpha', 'drive-beta']);

        const validJpg = await validateContainerInWorker(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'jpg');
        assert.equal(validJpg.valid, true);
        assert.equal(validJpg.hasHeader, true);
        assert.equal(validJpg.hasFooter, true);
        assert.equal(validJpg.details.hasDht, true);
        assert.deepEqual(validJpg.warnings, []);

        // PDF must bypass Rust no-op rule and report missing %PDF- header via TS validator
        const badPdf = await validateContainerInWorker(new Uint8Array([0x00, 0x01, 0x02, 0x03]), '.pdf');
        assert.equal(badPdf.valid, false);
        assert.equal(badPdf.hasHeader, false);
        assert.ok(badPdf.warnings.some(w => w.includes('%PDF-')));
      }
    );

    const abortedController = new AbortController();
    abortedController.abort();
    await assert.rejects(
      () =>
        runArgon2InWorker(
          {
            type: 2,
            password: new Uint8Array([1, 2, 3]),
            salt: new Uint8Array(16),
            timeCost: 1,
            memoryKiB: 16,
            parallelism: 1,
            hashLength: 8
          },
          { signal: abortedController.signal }
        ),
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );
  });
});

describe('v5.1.0 Top TS UI Modal Splits & Release Hygiene', () => {
  it('keeps both UserRecoveryWizardModal.tsx and LbaImageClonerModal.tsx cleanly under 2,000 lines', () => {
    const wizardSrc = fs.readFileSync(path.join(root, 'src/components/UserRecoveryWizardModal.tsx'), 'utf8');
    const clonerSrc = fs.readFileSync(path.join(root, 'src/components/LbaImageClonerModal.tsx'), 'utf8');
    const wizardLines = wizardSrc.split(/\r?\n/).length;
    const clonerLines = clonerSrc.split(/\r?\n/).length;

    assert.ok(wizardLines < 2000, `Expected UserRecoveryWizardModal.tsx < 2000 lines, got ${wizardLines}`);
    assert.ok(clonerLines < 2000, `Expected LbaImageClonerModal.tsx < 2000 lines, got ${clonerLines}`);

    for (const rel of [
      'src/components/recoveryWizard/WizardModalHeader.tsx',
      'src/components/recoveryWizard/WizardStep4Workbench.tsx',
      'src/components/recoveryWizard/WizardSecondaryModals.tsx',
      'src/components/cloner/ClonerCheckpointBanner.tsx',
      'src/components/cloner/ClonerPipelineDashboard.tsx',
      'src/components/cloner/ClonerFooterControls.tsx'
    ]) {
      assert.ok(fs.existsSync(path.join(root, rel)), `Missing extracted component ${rel}`);
    }

    assert.match(wizardSrc, /WizardModalHeader/);
    assert.match(wizardSrc, /WizardStep4Workbench/);
    assert.match(wizardSrc, /WizardSecondaryModals/);
    assert.match(clonerSrc, /ClonerCheckpointBanner/);
    assert.match(clonerSrc, /ClonerPipelineDashboard/);
    assert.match(clonerSrc, /ClonerFooterControls/);
  });

  it('maintains v5.1.0 version parity across core manifests and avoids personal emails', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const pkgLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    const projectInfo = fs.readFileSync(path.join(root, 'src/config/projectInfo.ts'), 'utf8');
    const tauriConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
    const cargoToml = fs.readFileSync(path.join(root, 'src-tauri/Cargo.toml'), 'utf8');

    assert.equal(pkg.version, '5.1.0');
    assert.equal(pkgLock.version, '5.1.0');
    assert.equal(pkgLock.packages?.['']?.version, '5.1.0');
    assert.equal(tauriConf.version, '5.1.0');
    assert.match(projectInfo, /versionNumber:\s*'5\.1\.0'/);
    assert.match(cargoToml, /version\s*=\s*"5\.1\.0"/);

    // Ensure no personal gmail/email leaked in new v5.1 files
    for (const rel of [
      'src/utils/nativeEngine/v5ParityBridges.ts',
      'src/components/recoveryWizard/WizardModalHeader.tsx',
      'src/components/recoveryWizard/WizardStep4Workbench.tsx',
      'src/components/recoveryWizard/WizardSecondaryModals.tsx',
      'src/components/cloner/ClonerCheckpointBanner.tsx',
      'src/components/cloner/ClonerPipelineDashboard.tsx',
      'src/components/cloner/ClonerFooterControls.tsx',
      'tests/v51NativeParityAndSplit.test.ts'
    ]) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.doesNotMatch(content, /[a-z0-9._%+-]+@gmail\.com/i, `Personal email found in ${rel}`);
    }
  });
});
