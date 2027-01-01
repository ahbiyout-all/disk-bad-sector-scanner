import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import type { DiskDrive } from '../src/types';

import {
  carveChunkInWorker,
  computeSha256BatchInWorker,
  computeSha256InWorker,
  decompressChunkInWorker,
  isWorkerPoolActive,
  reconstructRaid5XorInWorker,
  repairMediaInWorker,
  runArgon2InWorker,
  validateContainerInWorker
} from '../src/utils/workerPool';
import { argon2HashSync } from '../src/utils/argon2Pure';
import * as recoveryBarrel from '../src/utils/recoveryEnhancements';
import * as pauseRecycle from '../src/utils/recoveryEnhancements/pauseAndRecycle';
import * as gradingDedup from '../src/utils/recoveryEnhancements/gradingAndDedup';
import * as previewDamage from '../src/utils/recoveryEnhancements/previewAndDamage';
import * as originalNames from '../src/utils/recoveryEnhancements/originalNames';
import * as cryptoBarrel from '../src/utils/volumeCryptoDecryptor';
import * as cryptoPrimitives from '../src/utils/volumeCrypto/cryptoPrimitives';
import * as bitlockerEngine from '../src/utils/volumeCrypto/bitlockerEngine';
import * as luksEngine from '../src/utils/volumeCrypto/luksEngine';
import * as veracryptScanner from '../src/utils/volumeCrypto/veracryptAndScanner';
import { EXTENDED_SMART_DEFINITIONS } from '../src/utils/smartAttributeCatalog';
import { EXTENDED_SMART_DEFINITIONS as SMART_DEFS_DIRECT } from '../src/utils/smartCatalog/smartDefinitions';

const ROOT = path.resolve(import.meta.dirname, '..');

test('workerPool headless fallback matches synchronous Argon2id bit-for-bit', async () => {
  assert.equal(isWorkerPoolActive(), false, 'Node test runner has no browser Worker global');
  const params = {
    password: new TextEncoder().encode('winpe-recovery-secret'),
    salt: new TextEncoder().encode('salt-16-bytes!!!'),
    timeCost: 1,
    memoryKiB: 256,
    parallelism: 1,
    hashLength: 32,
    type: 2 as const
  };
  const syncTag = argon2HashSync(params);
  const poolTag = await runArgon2InWorker(params);
  assert.deepEqual(poolTag, syncTag);
});

test('workerPool SHA-256 single & batch deduplication work identically', async () => {
  const a = new TextEncoder().encode('disk-bad-sector-scanner-v5');
  const b = new TextEncoder().encode('disk-bad-sector-scanner-v5');
  const c = new TextEncoder().encode('different-evidence-payload');

  const hA = await computeSha256InWorker(a);
  assert.equal(hA.length, 64);

  const batch = await computeSha256BatchInWorker([
    { id: 'a', bytes: a },
    { id: 'b', bytes: b },
    { id: 'c', bytes: c }
  ]);
  assert.equal(batch.a, hA);
  assert.equal(batch.b, hA);
  assert.notEqual(batch.c, hA);
});

test('workerPool carving, RAID 5 XOR, deflation decompression, and media repair', async () => {
  // 1. Carving
  const img = new Uint8Array(512 * 6);
  img.set([0xff, 0xd8, 0xff, 0xe0], 0);
  img.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 1024);
  img.set([0x25, 0x50, 0x44, 0x46, 0x2d], 2048);
  const hits = await carveChunkInWorker(img, 512, 16);
  assert.deepEqual(
    hits.map((h) => h.ext),
    ['jpg', 'png', 'pdf']
  );

  // 2. RAID 5 degraded single-missing XOR
  const d0 = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
  const d1 = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
  const missing = new Uint8Array([0x55, 0x66, 0x77, 0x88]);
  const parity = new Uint8Array(4).map((_, i) => d0[i] ^ d1[i] ^ missing[i]);
  const rebuilt = await reconstructRaid5XorInWorker([d0, d1, parity], 4);
  assert.deepEqual(rebuilt, missing);

  // 3. Deflate / deflate-raw decompression (including trailing framing bytes + corrupt rejection)
  const sample = new TextEncoder().encode('VMDK/QCOW2/E01 compressed chunk payload '.repeat(64));
  const compressed = new Uint8Array(deflateSync(sample));
  const inflated = await decompressChunkInWorker(compressed, 'deflate');
  assert.deepEqual(inflated, sample);

  const paddedDeflate = new Uint8Array(compressed.length + 12);
  paddedDeflate.set(compressed, 0);
  paddedDeflate.set([0xde, 0xad, 0xbe, 0xef, 0xaa, 0xbb, 0xcc, 0xdd, 1, 2, 3, 4], compressed.length);
  assert.deepEqual(await decompressChunkInWorker(paddedDeflate, 'deflate'), sample);

  const compressedRaw = new Uint8Array(deflateRawSync(sample));
  const paddedRaw = new Uint8Array(compressedRaw.length + 8);
  paddedRaw.set(compressedRaw, 0);
  paddedRaw.set([9, 8, 7, 6, 5, 4, 3, 2], compressedRaw.length);
  assert.deepEqual(await decompressChunkInWorker(paddedRaw, 'deflate-raw'), sample);

  await assert.rejects(decompressChunkInWorker(compressed.subarray(0, compressed.length - 3), 'deflate'));
  await assert.rejects(decompressChunkInWorker(new Uint8Array([0x78, 0x9c, 0xff, 0xff, 0x00]), 'deflate'));

  // 4. JPEG EOI repair & validation (valid 16-byte APP0 header, missing EOI)
  const badJpg = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00
  ]);
  const jpgFixed = await repairMediaInWorker(badJpg, 'jpg');
  assert.equal(jpgFixed.repaired.at(-2), 0xff);
  assert.equal(jpgFixed.repaired.at(-1), 0xd9);
  assert.ok(jpgFixed.actions.length >= 1);

  const report = await validateContainerInWorker(jpgFixed.repaired, 'jpg');
  assert.equal(report.format, 'jpg');
  assert.equal(report.hasFooter, true);
});

test('workerPool honors AbortSignal across long-running operations', async () => {
  const ac = new AbortController();
  ac.abort();

  await assert.rejects(
    runArgon2InWorker(
      {
        password: new Uint8Array([1, 2, 3]),
        salt: new Uint8Array(16),
        timeCost: 1,
        memoryKiB: 128,
        parallelism: 1,
        hashLength: 32
      },
      { signal: ac.signal }
    ),
    { name: 'AbortError' }
  );
  await assert.rejects(
    computeSha256BatchInWorker([{ id: 'x', bytes: new Uint8Array([9]) }], { signal: ac.signal }),
    { name: 'AbortError' }
  );
  await assert.rejects(carveChunkInWorker(new Uint8Array(1024), 512, 10, { signal: ac.signal }), {
    name: 'AbortError'
  });
  await assert.rejects(reconstructRaid5XorInWorker([new Uint8Array(4)], 4, { signal: ac.signal }), {
    name: 'AbortError'
  });
  await assert.rejects(decompressChunkInWorker(new Uint8Array([1]), 'deflate', { signal: ac.signal }), {
    name: 'AbortError'
  });
});

test('decomposed TypeScript facades preserve 100% re-export identity', () => {
  // recoveryEnhancements barrel
  assert.equal(recoveryBarrel.identifyDuplicateArtifactIds, gradingDedup.identifyDuplicateArtifactIds);
  assert.equal(recoveryBarrel.isLowValueSystemNoise, gradingDedup.isLowValueSystemNoise);
  assert.equal(recoveryBarrel.ScanPauseController, pauseRecycle.ScanPauseController);
  assert.equal(recoveryBarrel.parseZipCentralDirectoryPreview, previewDamage.parseZipCentralDirectoryPreview);
  assert.equal(
    recoveryBarrel.enrichRecoveredArtifactOriginalNames,
    originalNames.enrichRecoveredArtifactOriginalNames
  );

  // volumeCryptoDecryptor barrel
  assert.equal(cryptoBarrel.AesCipher, cryptoPrimitives.AesCipher);
  assert.equal(cryptoBarrel.inspectBitLockerVolumeHeader, bitlockerEngine.inspectBitLockerVolumeHeader);
  assert.equal(cryptoBarrel.inspectLuksVolumeHeader, luksEngine.inspectLuksVolumeHeader);
  assert.equal(cryptoBarrel.unlockVeraCryptVolume, veracryptScanner.unlockVeraCryptVolume);

  // smartAttributeCatalog split
  assert.equal(EXTENDED_SMART_DEFINITIONS, SMART_DEFS_DIRECT);
});

test('native Rust v5.0 parity modules and Tauri IPC handlers are cleanly registered', () => {
  const rustLib = fs.readFileSync(path.join(ROOT, 'src/native/rust/src/lib.rs'), 'utf8');
  for (const modName of ['containers', 'raid', 'multi_os_fs', 'argon2_pure', 'forensic_audit']) {
    assert.ok(rustLib.includes(`pub mod ${modName};`), `lib.rs must export pub mod ${modName};`);
    const modPath = path.join(ROOT, `src/native/rust/src/${modName}.rs`);
    assert.ok(fs.existsSync(modPath), `${modName}.rs must exist`);
  }

  const containersRs = fs.readFileSync(path.join(ROOT, 'src/native/rust/src/containers.rs'), 'utf8');
  for (const fnName of [
    'try_open_vhdx_layout',
    'try_open_vmdk_layout',
    'try_open_qcow2_layout',
    'try_open_ewf_layout'
  ]) {
    assert.ok(containersRs.includes(`fn ${fnName}`), `containers.rs must define ${fnName}`);
  }
  assert.ok(!containersRs.includes('use open_vhdx_from_source'), 'stale stub message must be gone');

  const v5Ipc = fs.readFileSync(path.join(ROOT, 'src-tauri/src/v5_parity_commands.rs'), 'utf8');
  assert.ok(!v5Ipc.includes('unwrap_or(&format!'), 'E0716 temporary borrow must not exist');

  const tauriMain = fs.readFileSync(path.join(ROOT, 'src-tauri/src/main.rs'), 'utf8');
  assert.ok(tauriMain.includes('mod v5_parity_commands;'));
  for (const cmd of [
    'v5_inspect_virtual_container',
    'v5_inspect_multi_os_fs',
    'v5_auto_detect_raid',
    'v5_validate_forensic_container',
    'v5_repair_media_container',
    'v5_argon2_derive_hex'
  ]) {
    assert.ok(tauriMain.includes(`v5_parity_commands::${cmd}`), `main.rs must register ${cmd}`);
  }

  const benchmarkScript = fs.readFileSync(path.join(ROOT, 'scripts/benchmark-recovery.ts'), 'utf8');
  assert.ok(benchmarkScript.includes('RAID 5 Degraded XOR Rebuild'));
  assert.ok(benchmarkScript.includes('Argon2id'));

  assert.ok(
    containersRs.includes('Compressed QCOW2 cluster') &&
      containersRs.includes('Compressed EWF E01 chunk'),
    'Rust container reader must fail explicitly on compressed chunks instead of returning silent zeroes'
  );

  const workerProto = fs.readFileSync(path.join(ROOT, 'src/workers/workerProtocol.ts'), 'utf8');
  assert.ok(
    workerProto.includes("this.rejectAll(createWorkerAbortError('Worker terminated'))"),
    'terminateNow must reject pending promises to avoid hanging callers'
  );

  const unlockModal = fs.readFileSync(path.join(ROOT, 'src/components/VolumeUnlockModal.tsx'), 'utf8');
  assert.ok(
    unlockModal.includes('terminateCryptoWorkers'),
    'VolumeUnlockModal Cancel must only terminate crypto workers'
  );
});

test('InlineWorkerClient.terminateNow rejects pending calls with AbortError', async () => {
  const { InlineWorkerClient } = await import('../src/workers/workerProtocol');
  let terminated = false;
  const fakeWorker = {
    onmessage: null,
    onerror: null,
    postMessage: () => {},
    terminate: () => {
      terminated = true;
    }
  } as unknown as Worker;

  const client = new InlineWorkerClient(() => fakeWorker);
  const pending = client.run('argon2_hash', {});
  client.terminateNow();
  assert.equal(terminated, true);
  await assert.rejects(pending, { name: 'AbortError' });
});

test('Audit Pass 2 regressions: 13-sig carving fallback, RAID export guard, worker XOR tail, and explicit container errors', async () => {
  // 1. Carving fallback supports extended signatures (not just the original 5)
  const img = new Uint8Array(512 * 5);
  img.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // gif
  img.set([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], 512); // 7z
  img.set([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66], 1024); // sqlite
  img.set([0x66, 0x4c, 0x61, 0x43], 1536); // flac
  img.set([0x4f, 0x67, 0x67, 0x53], 2048); // ogg
  const hits = await carveChunkInWorker(img, 512, 16);
  assert.deepEqual(
    hits.map((h) => h.ext),
    ['gif', '7z', 'sqlite', 'flac', 'ogg']
  );

  // 2. Virtual RAID drive refuses to export empty 0-byte stub
  const { exportMountedBrowserImageBlob, mountVirtualContainerDrive, unmountBrowserImageDrive } = await import(
    '../src/utils/browserImageMount'
  );
  const { createMemoryByteSource, openVirtualDiskContainer } = await import('../src/utils/imageContainers');
  const fakeRaidContainer = await openVirtualDiskContainer(createMemoryByteSource(new Uint8Array(4096)));
  const raidId = 'drive-browser-image-vraid-audit-test';
  await mountVirtualContainerDrive(fakeRaidContainer, {
    customId: raidId,
    displayName: 'Audit Test RAID',
    displayModel: 'Audit Test RAID'
  });
  try {
    const exported = await exportMountedBrowserImageBlob(raidId);
    assert.equal(exported, null, 'virtual RAID stub must not export a 0-byte file');
  } finally {
    await unmountBrowserImageDrive(raidId, false);
  }

  // 3. containerRaid.worker.ts tail-byte loop uses bWords * 4
  const containerWorker = fs.readFileSync(path.join(ROOT, 'src/workers/containerRaid.worker.ts'), 'utf8');
  assert.ok(
    containerWorker.includes('for (let i = bWords * 4; i < Math.min(p.targetLength, blk.byteLength); i++)'),
    'raid5_xor tail loop must start at bWords * 4 so aligned short blocks do not skip bytes'
  );

  // 4. imageContainers.ts fails loudly on compressed chunk failure & scopes E01 table sizeHints
  const imgContainers = fs.readFileSync(path.join(ROOT, 'src/utils/imageContainers.ts'), 'utf8');
  assert.ok(imgContainers.includes('VMDK compressed grain #'));
  assert.ok(imgContainers.includes('QCOW2 compressed cluster #'));
  assert.ok(imgContainers.includes('EWF E01 compressed chunk #'));
  assert.ok(imgContainers.includes('for (let i = tableStartIdx; i < chunkEntries.length; i++)'));

  // 5. RaidReconstructorPanel.tsx catches autoDetectRaidGeometry errors
  const raidPanel = fs.readFileSync(path.join(ROOT, 'src/components/RaidReconstructorPanel.tsx'), 'utf8');
  assert.ok(raidPanel.includes('Failed to probe member disks for RAID geometry.'));

  // 6. luksEngine.ts tracks per-slot afHashAlg and matched digest
  const luksSrc = fs.readFileSync(path.join(ROOT, 'src/utils/volumeCrypto/luksEngine.ts'), 'utf8');
  assert.ok(luksSrc.includes('slot.afHashAlg || summary.hashSpec'));
  assert.ok(luksSrc.includes('Array.isArray(d.keyslots) && d.keyslots.includes(kIdx)'));
});

test('Audit Pass 3 regressions: OPFS virtual container flush guard, virtualSizeBytes bounds, partial abort status, and stream fail-fast', async () => {
  const {
    flushMountedBrowserImageToOpfs,
    mountVirtualContainerDrive,
    unmountBrowserImageDrive
  } = await import('../src/utils/browserImageMount');
  const { createMemoryByteSource, openVirtualDiskContainer } = await import('../src/utils/imageContainers');
  const { invokeTauriSanitizeOrTrim, queryTauriLbaBenchmarkSample } = await import(
    '../src/utils/nativeEngine/tauriIoBridges'
  );

  // 1. Virtual RAID drive (file.size === 0, virtualSizeBytes > 0) works for benchmark/sanitize and refuses raw OPFS flush
  const virtualBytes = new Uint8Array(2 * 1024 * 1024); // 2 MiB virtual disk
  const container = await openVirtualDiskContainer(createMemoryByteSource(virtualBytes));
  const raidId = 'drive-browser-image-vraid-audit3-test';
  const drive = await mountVirtualContainerDrive(container, {
    customId: raidId,
    displayName: 'Audit3 Virtual Disk',
    displayModel: 'Audit3 Virtual Disk'
  });
  try {
    assert.equal(await flushMountedBrowserImageToOpfs(raidId), false);

    const bench = await queryTauriLbaBenchmarkSample(drive, 0, 65536, 0, 1);
    assert.equal(bench.supported, true, 'benchmark should use virtualSizeBytes even when backing file.size === 0');
    assert.ok(bench.blockBytes > 0);

    const suffix = drive.serialNumber.slice(-4);
    const wipe = await invokeTauriSanitizeOrTrim(drive, 'ata_security_erase', suffix);
    assert.equal(wipe.success, true, 'sanitize should wipe against virtualSizeBytes rather than 0-byte backing file');
    assert.match(wipe.message, /1024KB/);

    const trim = await invokeTauriSanitizeOrTrim(drive, 'volume_trim', undefined, 'RAID:');
    assert.equal(trim.success, true, 'TRIM should use virtualSizeBytes on a 2 MiB virtual RAID volume');
  } finally {
    await unmountBrowserImageDrive(raidId, false);
  }

  // 2. badSectorRepairEngine marks aborted mid-range with partial verified sectors as 'partial'
  const repairSrc = fs.readFileSync(path.join(ROOT, 'src/utils/badSectorRepairEngine.ts'), 'utf8');
  assert.ok(
    repairSrc.includes('aborted && rangeVerified > 0 && rangeVerified < srcRange.sectorCount'),
    'aborted mid-range repair/verify must report partial rather than repaired/verified_ok'
  );

  // 3. useWizardExportAndDocuments aborts streaming immediately when native chunk write fails
  const exportHookSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useWizardExportAndDocuments.ts'), 'utf8');
  assert.ok(
    exportHookSrc.includes('fileAbort.abort();'),
    'native Tauri stream export must abort remaining chunks when a chunk write fails'
  );
  assert.ok(
    exportHookSrc.includes('if (chunk.length === 0 || writeFailed) return;'),
    'native Tauri stream export must skip appending chunks after writeFailed'
  );
});

test('Audit Pass 4 regressions: crypto AbortSignal, dotted container extensions, degraded RAID 1, integrity refs, and checkpoint sync', async () => {
  // 1. BitLocker stretchBitLockerKey + unlockBitLockerVolume & VeraCrypt unlockVeraCryptVolume honor AbortSignal
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    bitlockerEngine.stretchBitLockerKey(new Uint8Array(32), new Uint8Array(16), 128, undefined, preAborted.signal),
    { name: 'AbortError' }
  );

  // Abort mid-stretch via progress callback
  const midAbort = new AbortController();
  await assert.rejects(
    bitlockerEngine.stretchBitLockerKey(
      new Uint8Array(32),
      new Uint8Array(16),
      70000,
      () => {
        midAbort.abort();
      },
      midAbort.signal
    ),
    { name: 'AbortError' }
  );

  const dummyTarget = { kind: 'hex_buffer' as const, bytes: new Uint8Array(4096), sectorSize: 512, label: 'abort-test-buffer' };
  await assert.rejects(
    bitlockerEngine.unlockBitLockerVolume(dummyTarget, {
      volumeOffsetBytes: 0,
      recoveryPassword: '000000-000000-000000-000000-000000-000000-000000-000000',
      stretchRoundsOverride: 16,
      signal: preAborted.signal
    }),
    { name: 'AbortError' }
  );
  await assert.rejects(
    veracryptScanner.unlockVeraCryptVolume(dummyTarget, {
      volumeOffsetBytes: 0,
      passphrase: 'test-passphrase',
      iterationsOverride: 4,
      signal: preAborted.signal
    }),
    { name: 'AbortError' }
  );

  // 2. workerPool validateContainerInWorker & repairMediaInWorker normalize leading dots / whitespace / casing
  const badJpg = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00
  ]);
  const dottedFix = await repairMediaInWorker(badJpg, ' .JPG ');
  assert.equal(dottedFix.repaired.at(-2), 0xff);
  assert.equal(dottedFix.repaired.at(-1), 0xd9);
  assert.ok(!dottedFix.actions.some(a => a.includes('지원되지 않는')));

  const dottedReport = await validateContainerInWorker(dottedFix.repaired, '.JPEG');
  assert.equal(dottedReport.hasHeader, true);
  assert.equal(dottedReport.hasFooter, true);

  // 3. Degraded RAID 1 capacity & read work even when slot 0 is missing
  const {
    computeRaidVirtualCapacityBytes,
    createMissingRaidMember,
    createRaidVirtualContainer
  } = await import('../src/utils/raidReconstructor');
  const mirrorPayload = new Uint8Array(8192);
  mirrorPayload.set([0xde, 0xad, 0xbe, 0xef, 0x42, 0x43], 512);
  const healthyMirror = {
    id: 'healthy-mirror-1',
    label: 'Healthy Mirror #2',
    sizeBytes: mirrorPayload.length,
    sectorSize: 512,
    isMissing: false,
    readRange: async (off: number, len: number) => mirrorPayload.slice(off, off + len)
  };
  const degradedRaid1Config = {
    level: 'raid1' as const,
    stripeSizeBytes: 65536,
    dataOffsetBytes: 0,
    members: [createMissingRaidMember(0, 0, 512), healthyMirror]
  };
  assert.equal(computeRaidVirtualCapacityBytes(degradedRaid1Config), 8192);
  const raidContainer = createRaidVirtualContainer(degradedRaid1Config);
  assert.equal(raidContainer.virtualSizeBytes, 8192);
  const readBack = await raidContainer.readRange(512, 6);
  assert.deepEqual(Array.from(readBack), [0xde, 0xad, 0xbe, 0xef, 0x42, 0x43]);

  // 4. FolderLbaIntegrityPanel updates watchRootsRef/entriesRef synchronously & RaidReconstructorPanel supports degraded RAID 1
  const integritySrc = fs.readFileSync(path.join(ROOT, 'src/components/FolderLbaIntegrityPanel.tsx'), 'utf8');
  assert.ok(integritySrc.includes('watchRootsRef.current = nextRoots;'));
  assert.ok(integritySrc.includes('entriesRef.current = nextEntries;'));
  const raidPanelSrc = fs.readFileSync(path.join(ROOT, 'src/components/RaidReconstructorPanel.tsx'), 'utf8');
  assert.ok(raidPanelSrc.includes('maxMissingAllowed') && raidPanelSrc.includes('Math.max(0, slots.length - 1)'));

  // 5. useSurfaceScanEngine restores LBA range, resolution, and precision options from checkpoint
  const scanHookSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useSurfaceScanEngine.ts'), 'utf8');
  assert.ok(scanHookSrc.includes('setSurfacePrecisionOptions(restoredTask.precisionOptions);'));
  assert.ok(scanHookSrc.includes('setScanBlockCount(restoredTask.blocks.length);'));
  assert.ok(scanHookSrc.includes("setLbaRangeMode('lba');"));
  assert.ok(scanHookSrc.includes('activeTask && (activeTask.customLbaStart !== undefined || activeTask.customLbaEnd !== undefined)'));
});

test('Round 2 regressions: gzip trailing padding and carved ZIP EOCD comment length', async () => {
  const { decompressStreamToleratingTrailing } = await import('../src/workers/workerProtocol');
  const payload = new TextEncoder().encode('gzip-trailing-padding-regression-payload-'.repeat(40));
  const gz = new Uint8Array(gzipSync(payload));

  const withBytes = (extra: number[]) => {
    const out = new Uint8Array(gz.length + extra.length);
    out.set(gz, 0);
    out.set(extra, gz.length);
    return out;
  };

  assert.deepEqual(await decompressStreamToleratingTrailing(withBytes([1, 2, 3, 4]), 'gzip'), payload);
  assert.deepEqual(await decompressStreamToleratingTrailing(withBytes([0xaa]), 'gzip'), payload);
  assert.deepEqual(await decompressStreamToleratingTrailing(withBytes(new Array(16).fill(0)), 'gzip'), payload);
  assert.deepEqual(
    await decompressStreamToleratingTrailing(withBytes([0x1f, 0x8b, 0x09, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]), 'gzip'),
    payload
  );

  // Truncated gzip and CRC-corrupted gzip must still fail
  await assert.rejects(decompressStreamToleratingTrailing(gz.subarray(0, gz.length - 1), 'gzip'));
  const badCrc = gz.slice();
  badCrc[badCrc.length - 8] ^= 0xff;
  await assert.rejects(decompressStreamToleratingTrailing(badCrc, 'gzip'));

  // Carved ZIP preserves non-zero EOCD archive comment length
  const { buildStoredZipUint8Array } = await import('../src/utils/storedZip');
  const { scanSignatureCarvingReal } = await import('../src/utils/recovery/signatureCarver');
  const zipBase = buildStoredZipUint8Array([
    { name: 'note.txt', bytes: new TextEncoder().encode('hello carved zip') }
  ]);
  const comment = new TextEncoder().encode('ARCHIVE-COMMENT-END');
  const zipWithComment = new Uint8Array(zipBase.length + comment.length);
  zipWithComment.set(zipBase, 0);
  zipWithComment[zipBase.length - 2] = comment.length & 0xff;
  zipWithComment[zipBase.length - 1] = (comment.length >>> 8) & 0xff;
  zipWithComment.set(comment, zipBase.length);

  const disk = new Uint8Array(4096);
  disk.set(zipWithComment, 512);
  const carved = await scanSignatureCarvingReal(
    { kind: 'hex_buffer', bytes: disk, label: 'zip-comment-disk' },
    { maxFiles: 10 }
  );
  const zipHit = carved.files.find(f => f.extension === 'zip');
  assert.ok(zipHit, 'Expected carved ZIP hit');
  assert.equal(zipHit.sizeBytes, zipWithComment.length);
  const extracted = await zipHit.extractPayload();
  assert.deepEqual(extracted.subarray(extracted.length - comment.length), comment);
});

test('Round 4 regressions: Tauri verify_lba_block authority, virtualSizeBytes benchmark, PPTX trimming, BitLocker wipe, and Rust RAID 5 capacity', async () => {
  // 1. badSectorRepairEngine does not override verify_lba_block failure with a partial 8-sector read
  const { executeBadSectorRangeRepair } = await import('../src/utils/badSectorRepairEngine');
  const prevWin = (globalThis as Record<string, unknown>).window;
  let verifyCalls = 0;
  let rawReadCalls = 0;
  (globalThis as Record<string, unknown>).window = {
    __TAURI__: {
      core: {
        invoke: async (cmd: string, args: Record<string, unknown>) => {
          if (cmd === 'verify_lba_block') {
            verifyCalls++;
            return {
              startLba: args.lba,
              sectorCount: args.sectorCount,
              latencyMs: 2.5,
              statusCode: 4,
              win32ErrorCode: 23 // ERROR_CRC
            };
          }
          if (cmd === 'read_raw_sector_range_b64') {
            rawReadCalls++;
            const count = Number(args.sectorCount || 1);
            return {
              startLba: args.startLba,
              sectorCount: count,
              sectorSize: 512,
              bytesBase64: Buffer.alloc(count * 512, 0xaa).toString('base64')
            };
          }
          return null;
        }
      }
    }
  };
  try {
    const tauriDrive = {
      id: 'drive-tauri-physical-2',
      name: 'Disk 2',
      model: 'Tauri Test HDD',
      serialNumber: 'SN-R4-001',
      firmware: '1.0',
      interface: 'SATA',
      type: 'HDD' as const,
      capacityGb: 1,
      totalSectors: 2048,
      temperatureC: 35,
      healthScore: 90,
      powerOnHours: 100,
      mountPoint: '',
      smartAttributes: [],
      hardwareSpecs: {
        busType: 'SATA',
        logicalSectorSize: 512,
        physicalSectorSize: 512,
        devicePhysicalPath: '\\\\.\\PhysicalDrive2'
      } as DiskDrive['hardwareSpecs']
    };
    const report = await executeBadSectorRangeRepair(
      tauriDrive,
      [{ id: 'r4-verify', startLba: 100, endLba: 163, sectorCount: 64, source: 'manual', status: 'pending' }],
      [],
      {
        mode: 'verify_only',
        pattern: 'zero_00',
        chunkSectors: 64,
        maxRetries: 0,
        verifyAfterWrite: true,
        bisectOnFailure: false,
        stopOnError: false,
        locale: 'en'
      }
    );
    assert.ok(verifyCalls >= 1);
    assert.equal(rawReadCalls, 0, 'real verify_lba_block failure must not be overridden by a partial read');
    assert.equal(report.sectorsVerified, 0);
    assert.equal(report.sectorsFailed, 64);
    assert.match(report.results[0].detail, /WIN32_ERROR_23/);
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  }

  // 2. measureNativeDriveIoBenchmark uses virtualSizeBytes when entry.file.size === 0
  const { mountVirtualContainerDrive, unmountBrowserImageDrive } = await import('../src/utils/browserImageMount');
  const { createMemoryByteSource, openVirtualDiskContainer } = await import('../src/utils/imageContainers');
  const { measureNativeDriveIoBenchmark } = await import('../src/utils/nativeDriveEngine');
  const vContainer = await openVirtualDiskContainer(createMemoryByteSource(new Uint8Array(1024 * 1024)));
  const vId = 'drive-browser-image-vraid-round4-bench';
  const vDrive = await mountVirtualContainerDrive(vContainer, {
    customId: vId,
    displayName: 'Round4 Virtual Bench',
    displayModel: 'Round4 Virtual Bench'
  });
  try {
    const bench = await measureNativeDriveIoBenchmark(vDrive);
    assert.equal(bench.supported, true, 'virtual RAID drive with file.size === 0 must still benchmark via virtualSizeBytes');
    assert.ok(bench.benchmarkReadMbSec !== null && bench.benchmarkReadMbSec > 0);
  } finally {
    await unmountBrowserImageDrive(vId, false);
  }

  // 3. detectTrimmedPayloadEnd trims PPTX archives including EOCD comment length
  const { buildStoredZipUint8Array } = await import('../src/utils/storedZip');
  const { detectTrimmedPayloadEnd } = await import('../src/utils/recovery/recoveryMediaIo');
  const pptxZip = buildStoredZipUint8Array([
    { name: 'ppt/presentation.xml', bytes: new TextEncoder().encode('<p:presentation/>') }
  ]);
  const pptxComment = new TextEncoder().encode('PPTX-COMMENT');
  const pptxWithTrailing = new Uint8Array(pptxZip.length + pptxComment.length + 64);
  pptxWithTrailing.set(pptxZip, 0);
  pptxWithTrailing[pptxZip.length - 2] = pptxComment.length & 0xff;
  pptxWithTrailing[pptxZip.length - 1] = (pptxComment.length >>> 8) & 0xff;
  pptxWithTrailing.set(pptxComment, pptxZip.length);
  pptxWithTrailing.fill(0xfe, pptxZip.length + pptxComment.length);
  const trimmed = detectTrimmedPayloadEnd(pptxWithTrailing, 'Office Presentation', 'pptx');
  assert.equal(trimmed.footerVerified, true);
  assert.equal(trimmed.trimmedLen, pptxZip.length + pptxComment.length);

  // 4. BitLocker engine wipes AES key schedules when throwing prior to return
  const bitlockerSrc = fs.readFileSync(path.join(ROOT, 'src/utils/volumeCrypto/bitlockerEngine.ts'), 'utf8');
  assert.ok(bitlockerSrc.includes('if (!overlayReturned)'));
  assert.ok(bitlockerSrc.includes('overlayReturned = true;'));

  // 5. Rust RAID module excludes missing members from degraded capacity calculation
  const raidRs = fs.readFileSync(path.join(ROOT, 'src/native/rust/src/raid.rs'), 'utf8');
  assert.ok(raidRs.includes('healthy_min_cap'));
  assert.ok(raidRs.includes('raid5_degraded_handles_empty_missing_buffer'));
});

test('Round 5 regressions: 4Kn/512B VBR tracer offsets, NTFS negative spc & FAT32 custom backup VBR, scan_lba_batch blockId & CRC fallback', async () => {
  // 1. FAT32 & exFAT LBA tracer on a 4096B physical-sector disk with 512B VBR BPB
  const { traceLbaWizardReal } = await import('../src/utils/recovery/lbaTraceAndClone');
  const { scanLostPartitionsReal } = await import('../src/utils/recovery/partitionScanner');
  const physSec = 4096;
  const vbrBps = 512;
  const writeU16 = (buf: Uint8Array, off: number, v: number) => {
    buf[off] = v & 0xff;
    buf[off + 1] = (v >>> 8) & 0xff;
  };
  const writeU32 = (buf: Uint8Array, off: number, v: number) => {
    buf[off] = v & 0xff;
    buf[off + 1] = (v >>> 8) & 0xff;
    buf[off + 2] = (v >>> 16) & 0xff;
    buf[off + 3] = (v >>> 24) & 0xff;
  };

  // Build 4096B-sector FAT32 MBR image: partition starts at physical LBA 1 (byte 4096)
  const fatImg = new Uint8Array(64 * physSec);
  // MBR entry 0: type 0x0C, startLba=1, sectors=60
  fatImg[446 + 4] = 0x0c;
  writeU32(fatImg, 446 + 8, 1);
  writeU32(fatImg, 446 + 12, 60);
  fatImg[510] = 0x55;
  fatImg[511] = 0xaa;

  const partBase = 1 * physSec;
  writeU16(fatImg, partBase + 11, vbrBps); // BPB_BytsPerSec = 512
  fatImg[partBase + 13] = 8; // BPB_SecPerClus = 8 (4096B cluster)
  writeU16(fatImg, partBase + 14, 16); // BPB_RsvdSecCnt = 16
  fatImg[partBase + 16] = 2; // BPB_NumFATs = 2
  writeU32(fatImg, partBase + 32, 480); // BPB_TotSec32 (in 512B units)
  writeU32(fatImg, partBase + 36, 8); // BPB_FATSz32 = 8
  writeU32(fatImg, partBase + 44, 2); // BPB_RootClus = 2
  writeU16(fatImg, partBase + 50, 8); // BPB_BkBootSec = 8 (non-default)
  fatImg.set(new TextEncoder().encode('FAT32   '), partBase + 82);
  fatImg[partBase + 510] = 0x55;
  fatImg[partBase + 511] = 0xaa;
  // Backup VBR at +8 * 512 bytes (NOT +6)
  fatImg.set(fatImg.subarray(partBase, partBase + 512), partBase + 8 * vbrBps);

  // FAT1 at partBase + 16 * 512: cluster 2 (root) EOC, cluster 3 (file) EOC
  const fat1Off = partBase + 16 * vbrBps;
  writeU32(fatImg, fat1Off + 2 * 4, 0x0fffffff);
  writeU32(fatImg, fat1Off + 3 * 4, 0x0fffffff);

  // Heap starts at partBase + (16 + 2 * 8) * 512 = partBase + 32 * 512
  const fatHeapOff = partBase + 32 * vbrBps;
  // Root dir entry for REPORT.TXT at cluster 3, size 512
  fatImg.set(new TextEncoder().encode('REPORT  TXT'), fatHeapOff);
  fatImg[fatHeapOff + 11] = 0x20;
  writeU16(fatImg, fatHeapOff + 26, 3);
  writeU32(fatImg, fatHeapOff + 28, 512);

  // Physical LBA covering cluster 3: partBase + (32 + 8) * 512 = 4096 + 20480 = 24576 -> LBA 6
  const fatTrace = await traceLbaWizardReal(
    { kind: 'local_file', file: new File([fatImg], 'fat32-4k.img'), sectorSize: physSec },
    6
  );
  assert.equal(fatTrace.filesystem, 'FAT32');
  assert.ok(
    fatTrace.affectedFiles.some(f => f.fileName === 'REPORT.TXT'),
    'FAT32 tracer must resolve REPORT.TXT when physical sectorSize (4096) != VBR bps (512)'
  );

  // Orphan FAT32 partitionScanner test verifies custom BPB_BkBootSec = 8 (seeded candidate LBA 34)
  const fatOrphanImg = new Uint8Array(64 * physSec);
  fatOrphanImg.set(fatImg.subarray(partBase, partBase + 16 * vbrBps), 34 * physSec);
  const fatScan = await scanLostPartitionsReal(
    { kind: 'local_file', file: new File([fatOrphanImg], 'fat32-orphan-4k.img'), sectorSize: physSec },
    undefined,
    undefined,
    undefined,
    undefined,
    { depth: 'full' }
  );
  const orphanFat = fatScan.partitions.find(p => p.startLba === 34 && p.filesystem === 'FAT32');
  assert.ok(orphanFat, 'expected orphan FAT32 partition at LBA 34');
  assert.equal(orphanFat?.backupVbrVerified, true, 'FAT32 orphan must verify BPB_BkBootSec (8)');

  // 2. exFAT LBA tracer on a 4096B physical-sector disk with 512B VBR BPB
  const exImg = new Uint8Array(64 * physSec);
  exImg[446 + 4] = 0x07;
  writeU32(exImg, 446 + 8, 1);
  writeU32(exImg, 446 + 12, 60);
  exImg[510] = 0x55;
  exImg[511] = 0xaa;
  exImg.set(new TextEncoder().encode('EXFAT   '), partBase + 3);
  exImg[partBase + 108] = 9; // BytesPerSectorShift = 9 -> 512B
  exImg[partBase + 109] = 3; // SectorsPerClusterShift = 3 -> 8 sectors (4096B)
  exImg[partBase + 110] = 1; // NumberOfFats = 1
  writeU32(exImg, partBase + 80, 24); // FatOffset = 24
  writeU32(exImg, partBase + 84, 8); // FatLength = 8
  writeU32(exImg, partBase + 88, 32); // ClusterHeapOffset = 32
  writeU32(exImg, partBase + 96, 2); // FirstClusterOfRootDirectory = 2
  exImg[partBase + 510] = 0x55;
  exImg[partBase + 511] = 0xaa;

  // Root dir at heap cluster 2: File(0x85) + Stream(0xC0, NoFatChain) + Name(0xC1, "EX.BIN")
  const exHeapOff = partBase + 32 * vbrBps;
  exImg[exHeapOff + 0] = 0x85;
  exImg[exHeapOff + 1] = 2; // SecondaryCount = 2
  exImg[exHeapOff + 32 + 0] = 0xc0;
  exImg[exHeapOff + 32 + 1] = 0x02; // NoFatChain
  exImg[exHeapOff + 32 + 3] = 6; // NameLength = 6
  writeU32(exImg, exHeapOff + 32 + 20, 4); // FirstCluster = 4
  writeU32(exImg, exHeapOff + 32 + 24, 512); // DataLength = 512
  exImg[exHeapOff + 64 + 0] = 0xc1;
  const exName = 'EX.BIN';
  for (let i = 0; i < exName.length; i++) {
    writeU16(exImg, exHeapOff + 64 + 2 + i * 2, exName.charCodeAt(i));
  }
  // Cluster 4 byte offset = 4096 + (32 + 2 * 8) * 512 = 4096 + 24576 = 28672 -> LBA 7
  const exTrace = await traceLbaWizardReal(
    { kind: 'local_file', file: new File([exImg], 'exfat-4k.img'), sectorSize: physSec },
    7
  );
  assert.equal(exTrace.filesystem, 'exFAT');
  assert.ok(
    exTrace.affectedFiles.some(f => f.fileName === 'EX.BIN'),
    'exFAT tracer must resolve EX.BIN when physical sectorSize (4096) != VBR bps (512)'
  );

  // 3. NTFS partitionScanner handles negative sectorsPerCluster byte encoding (0xF6 = 1024B)
  const ntfsImg = new Uint8Array(64 * 512);
  ntfsImg[446 + 4] = 0x07;
  writeU32(ntfsImg, 446 + 8, 8);
  writeU32(ntfsImg, 446 + 12, 48);
  ntfsImg[510] = 0x55;
  ntfsImg[511] = 0xaa;
  const ntfsBase = 8 * 512;
  ntfsImg.set(new TextEncoder().encode('NTFS    '), ntfsBase + 3);
  writeU16(ntfsImg, ntfsBase + 11, 512);
  ntfsImg[ntfsBase + 13] = 0xf6; // 2^(256 - 246) = 1024 bytes/cluster
  writeU32(ntfsImg, ntfsBase + 0x28, 48); // TotalSectors = 48
  writeU32(ntfsImg, ntfsBase + 0x30, 4); // MftStartLcn = 4 -> 4 * 1024 = 4096B after partition start
  ntfsImg[ntfsBase + 510] = 0x55;
  ntfsImg[ntfsBase + 511] = 0xaa;
  ntfsImg.set(new TextEncoder().encode('FILE'), ntfsBase + 4 * 1024);
  const ntfsScan = await scanLostPartitionsReal(
    { kind: 'local_file', file: new File([ntfsImg], 'ntfs-neg-spc.img'), sectorSize: 512 },
    undefined,
    undefined,
    undefined,
    undefined,
    { depth: 'standard' }
  );
  const ntfsPart = ntfsScan.partitions.find(p => p.startLba === 8 && p.filesystem.startsWith('NTFS'));
  assert.ok(ntfsPart, 'expected NTFS partition at LBA 8');
  assert.equal(ntfsPart?.fsRootVerified, true, 'NTFS MFT probe must decode negative spc byte encoding');

  // 4. precisionScanEngine maps out-of-order scan_lba_batch results by blockId & preserves CRC on fallback
  const { executePrecisionBlockBatch } = await import('../src/utils/nativeEngine/precisionScanEngine');
  const prevWin = (globalThis as Record<string, unknown>).window;
  let forceThrow = false;
  const crcCheckFlags: boolean[] = [];
  (globalThis as Record<string, unknown>).window = {
    __TAURI__: {
      core: {
        invoke: async (cmd: string, args: Record<string, unknown>) => {
          if (cmd === 'scan_lba_batch') {
            const items = (args.items as Array<{ blockId: number }>) || [];
            if (forceThrow) {
              if (items.length > 1) throw new Error('batch unsupported');
              crcCheckFlags.push(Boolean(args.crcCheck));
              return [{ blockId: 0, latencyMs: 3, statusCode: 0, win32ErrorCode: 0, crc32Hex: 'DEADBEEF' }];
            }
            // Reverse result order while preserving blockId
            return [...items].reverse().map(it => ({
              blockId: it.blockId,
              latencyMs: it.blockId === 1 ? -1 : 2.5,
              statusCode: it.blockId === 1 ? 4 : 0,
              win32ErrorCode: it.blockId === 1 ? 23 : 0
            }));
          }
          return null;
        }
      }
    }
  };
  try {
    const tauriDrive = {
      id: 'drive-tauri-physical-5',
      name: 'Disk 5',
      model: 'Round5 Tauri HDD',
      serialNumber: 'SN-R5-001',
      firmware: '1.0',
      interface: 'SATA',
      type: 'HDD' as const,
      capacityGb: 1,
      totalSectors: 16384,
      temperatureC: 35,
      healthScore: 90,
      powerOnHours: 100,
      mountPoint: '',
      smartAttributes: [],
      hardwareSpecs: {
        busType: 'SATA',
        logicalSectorSize: 512,
        physicalSectorSize: 512,
        devicePhysicalPath: '\\\\.\\PhysicalDrive5'
      } as DiskDrive['hardwareSpecs']
    };
    const blocks = [{ id: 0, lba: 0, endLba: 8191, status: 'unscanned' as const, responseTimeMs: 0 }];
    const opts = {
      precisionLevel: 'full_surface' as const,
      subSamplesPerBlock: 1 as const,
      anomalyReVerifyRetries: 0 as const,
      enableBinaryDrilldown: false,
      enableCrcStabilityCheck: true,
      customLatencyUnit: 'ms' as const,
      customSlowThresholdMs: 100,
      customCriticalThresholdMs: 500
    };
    const res1 = await executePrecisionBlockBatch(tauriDrive, 'hdd_sequential_zone', blocks, 1, 'read', opts);
    assert.equal(res1[0].status, 'bad');
    assert.equal(res1[0].pinpointedLba, 4096, 'out-of-order blockId=1 must pinpoint LBA 4096, not LBA 0');

    forceThrow = true;
    await executePrecisionBlockBatch(tauriDrive, 'hdd_sequential_zone', blocks, 1, 'read', opts);
    assert.ok(crcCheckFlags.length >= 1 && crcCheckFlags.every(Boolean), 'fallback probeSubLbaWindow must preserve enableCrcStabilityCheck');
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  }
});

test('Round 6 regressions: HFS+ totalNodes offset, APFS Date/mode guards, XFS 32-bit shift, ext4 1KB-on-4Kn LBA math, native range scaling', async () => {
  // 1. HFS+ BTHeaderRec.totalNodes reads offset +22 (not +32 clumpSize)
  const { scanHfsPlusPartitionDeletedFiles } = await import('../src/utils/recovery/deletedFiles/hfsPlusScanner');
  const hfsImg = new Uint8Array(64 * 4096);
  const w16be = (b: Uint8Array, o: number, v: number) => { b[o] = (v >>> 8) & 0xff; b[o + 1] = v & 0xff; };
  const w32be = (b: Uint8Array, o: number, v: number) => {
    b[o] = (v >>> 24) & 0xff;
    b[o + 1] = (v >>> 16) & 0xff;
    b[o + 2] = (v >>> 8) & 0xff;
    b[o + 3] = v & 0xff;
  };
  const vhOff = 1024;
  w16be(hfsImg, vhOff + 0, 0x482b); // 'H+'
  w16be(hfsImg, vhOff + 2, 4);
  w32be(hfsImg, vhOff + 40, 4096); // blockSize
  w32be(hfsImg, vhOff + 44, 64); // totalBlocks
  // catalogFile.logicalSize = 8192, extents[0] = { startBlock: 2, blockCount: 2 }
  w32be(hfsImg, vhOff + 272 + 4, 8192);
  w32be(hfsImg, vhOff + 272 + 16, 2);
  w32be(hfsImg, vhOff + 272 + 20, 2);
  // Catalog header node at block 2 (offset 8192)
  const catOff = 2 * 4096;
  hfsImg[catOff + 8] = 1; // kBTHeaderNode
  w32be(hfsImg, catOff + 14 + 10, 1); // firstLeafNode = 1
  w16be(hfsImg, catOff + 14 + 18, 4096); // nodeSize = 4096
  w32be(hfsImg, catOff + 14 + 22, 2); // totalNodes = 2 (correct offset)
  w32be(hfsImg, catOff + 14 + 32, 4194304); // clumpSize = 4 MiB (wrong old offset)
  // Leaf node at block 3 (offset 12288)
  hfsImg[3 * 4096 + 8] = 0xff;

  const hfsStages: Array<{ totalEstimated: number; truncated: boolean }> = [];
  await scanHfsPlusPartitionDeletedFiles({
    target: { kind: 'local_file', file: new File([hfsImg], 'hfs.img'), sectorSize: 512 },
    part: { index: 1, name: 'HFS+', startLba: 0, endLba: 511, label: 'P1 HFS+' },
    sectorSize: 512,
    totalBytes: hfsImg.length,
    depth: 'standard',
    depthProfile: { maxMftRecordsCap: 1000, maxDirQueueCap: 100, activeFilesPerFsCap: 100, ext4MaxGroups: 4, usnBudgetBytes: 0, jbd2BudgetBytes: 0, carveMaxBytes: 0, carveMaxFiles: 0, enableExt4IndirectBlocks: false, enableI30IndexScan: false, enableLogFileScan: false, enableUsnScan: false, enableFatDeepScan: false, labelKo: '', labelEn: '' },
    includeJournal: false,
    filter: 'all',
    options: {},
    recovered: [],
    knownNameHints: [],
    discoveredOffsets: new Set(),
    activeByteSpansRaw: [],
    partitionCursors: [],
    activeFilesPerFsCap: 100,
    setDetectedFs: () => {},
    addEntriesScanned: () => {},
    getTotalEntriesScanned: () => 1,
    upsertStageCoverage: stage => hfsStages.push({ totalEstimated: stage.totalEstimated, truncated: stage.truncated }),
    buildCoverageReport: () => ({ overallCoveragePct: 100, truncated: false, stages: [], depth: 'standard' }),
    emitProgressWithLiveFiles: () => {}
  } as unknown as Parameters<typeof scanHfsPlusPartitionDeletedFiles>[0]);
  assert.equal(hfsStages.length, 1);
  assert.equal(hfsStages[0].totalEstimated, 2, 'HFS+ totalNodes must be read from BTHeaderRec+22, not clumpSize at +32');
  assert.equal(hfsStages[0].truncated, false);

  // 2. APFS scanner guards val.length < 74 and invalid modNs Date range
  const apfsSrc = fs.readFileSync(path.join(ROOT, 'src/utils/recovery/deletedFiles/apfsScanner.ts'), 'utf8');
  assert.ok(apfsSrc.includes('val.length >= 74 ? readU16Le(val, 72) : 0'));
  assert.ok(apfsSrc.includes('modMs <= 4102444800000'));

  // 3. XFS scanner avoids signed 32-bit left shift for inode numbers
  const xfsSrc = fs.readFileSync(path.join(ROOT, 'src/utils/recovery/deletedFiles/xfsScanner.ts'), 'utf8');
  assert.ok(!xfsSrc.includes('(agBlk << inopblog)'));
  assert.ok(xfsSrc.includes('agBlk * Math.pow(2, inopblog)'));

  // 4. ext4 scanner computes 1KB-block LBA ranges via byte offsets divided by physical sectorSize
  const { scanExt4PartitionDeletedFiles } = await import('../src/utils/recovery/deletedFiles/ext4Scanner');
  const ext4Phys = 4096;
  const ext4Img = new Uint8Array(32 * ext4Phys); // 128 KiB (128 x 1KB blocks)
  const w16le = (b: Uint8Array, o: number, v: number) => { b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; };
  const w32le = (b: Uint8Array, o: number, v: number) => {
    b[o] = v & 0xff;
    b[o + 1] = (v >>> 8) & 0xff;
    b[o + 2] = (v >>> 16) & 0xff;
    b[o + 3] = (v >>> 24) & 0xff;
  };
  const partOff = 1 * ext4Phys; // physical LBA 1
  const sbOff = partOff + 1024;
  w32le(ext4Img, sbOff + 0x00, 32); // inodesCount
  w32le(ext4Img, sbOff + 0x04, 64); // blocksCount (1KB blocks)
  w32le(ext4Img, sbOff + 0x14, 1); // firstDataBlock = 1
  w32le(ext4Img, sbOff + 0x18, 0); // logBlkSz = 0 -> 1024B blockSize
  w32le(ext4Img, sbOff + 0x20, 64); // blocksPerGroup
  w32le(ext4Img, sbOff + 0x28, 32); // inodesPerGroup
  w16le(ext4Img, sbOff + 0x38, 0xef53); // EXT4 magic
  w16le(ext4Img, sbOff + 0x58, 128); // inodeSize = 128
  // Group descriptor table at block 2 (partOff + 2048)
  const bgdOff = partOff + 2 * 1024;
  w32le(ext4Img, bgdOff + 0x08, 4); // inodeTableBlk = 4 (partOff + 4096)
  // Deleted inode #11 (index 10) at inodeTable + 10 * 128
  const inoOff = partOff + 4 * 1024 + 10 * 128;
  w16le(ext4Img, inoOff + 0x00, 0x81a4); // regular file
  w32le(ext4Img, inoOff + 0x04, 1024); // size = 1024B
  w32le(ext4Img, inoOff + 0x14, 1700000000); // dtime
  w16le(ext4Img, inoOff + 0x1a, 0); // links = 0
  w32le(ext4Img, inoOff + 0x28, 12); // direct block 0 = block 12 (byte partOff + 12*1024 = 4096 + 12288 = 16384 -> physical LBA 4)
  ext4Img.set(new TextEncoder().encode('HELLO'), partOff + 12 * 1024);

  const ext4Found: Array<{ clusterRanges?: Array<{ startLba: number; endLba: number }> }> = [];
  await scanExt4PartitionDeletedFiles({
    target: { kind: 'local_file', file: new File([ext4Img], 'ext4-4kn.img'), sectorSize: ext4Phys },
    part: { index: 1, name: 'ext4', startLba: 1, endLba: 31, label: 'P1 ext4' },
    sectorSize: ext4Phys,
    totalBytes: ext4Img.length,
    depth: 'standard',
    depthProfile: { maxMftRecordsCap: 1000, maxDirQueueCap: 100, activeFilesPerFsCap: 100, ext4MaxGroups: 4, usnBudgetBytes: 0, jbd2BudgetBytes: 0, carveMaxBytes: 0, carveMaxFiles: 0, enableExt4IndirectBlocks: false, enableI30IndexScan: false, enableLogFileScan: false, enableUsnScan: false, enableFatDeepScan: false, labelKo: '', labelEn: '' },
    includeJournal: false,
    filter: 'all',
    options: {},
    recovered: ext4Found as any,
    knownNameHints: [],
    discoveredOffsets: new Set(),
    activeByteSpansRaw: [],
    partitionCursors: [],
    activeFilesPerFsCap: 100,
    setDetectedFs: () => {},
    addEntriesScanned: () => {},
    getTotalEntriesScanned: () => 1,
    upsertStageCoverage: () => {},
    buildCoverageReport: () => ({ overallCoveragePct: 100, truncated: false, stages: [], depth: 'standard' }),
    emitProgressWithLiveFiles: () => {}
  } as unknown as Parameters<typeof scanExt4PartitionDeletedFiles>[0]);
  assert.equal(ext4Found.length, 1);
  assert.deepEqual(
    ext4Found[0].clusterRanges,
    [{ startLba: 4, endLba: 4 }],
    '1KB ext4 block 12 on 4Kn disk at LBA 1 must map to physical LBA 4..4, not LBA 13..13'
  );

  // 5. deletedFilesScanner native range mapping converts bytes via physical sectorSize
  const dfsSrc = fs.readFileSync(path.join(ROOT, 'src/utils/recovery/deletedFilesScanner.ts'), 'utf8');
  assert.ok(dfsSrc.includes('const startByte = partStartLba * sectorSize + r.lcnStart * clusBytes;'));
  assert.ok(dfsSrc.includes('Math.ceil(na.sizeBytes / sectorSize) - 1'));
});

test('Round 7 regressions: C++ native startLba*sectorSize scaling, NTFS negative BPB_SecPerClus & shift guards in C++/Rust, RAID NTFS negative spc scoring', async () => {
  // 1. DiskSentinelDeepRecover.cpp must never multiply partition startLba by VBR bps
  const cppSrc = fs.readFileSync(path.join(ROOT, 'src/native/DiskSentinelDeepRecover.cpp'), 'utf8');
  assert.ok(!/partStartLba\s*\*\s*bps\b/.test(cppSrc), 'C++ must use partStartLba * sess->sectorSize');
  assert.ok(!/\(\s*part\.startLba\s*\+/.test(cppSrc), 'C++ FAT32/exFAT offsets must separate part.startLba * sess->sectorSize from VBR sectors');
  assert.ok(!/\(\s*art\.partitionStartLba\s*\+/.test(cppSrc), 'C++ payload extraction must use art.partitionStartLba * sess->sectorSize');
  assert.ok(!/art\.partitionStartLba\s*\*\s*std::max<uint32_t>\(512U,\s*art\.bytesPerSector\)/.test(cppSrc));
  assert.ok(cppSrc.includes('int8_t signedSpc = static_cast<int8_t>(sec[13]);'));
  assert.ok(cppSrc.includes('recShift >= 9 && recShift <= 16'));

  // 2. Rust NTFS recovery scanner decodes negative BPB_SecPerClus and guards rec_sz_raw shift
  const rustSrc = fs.readFileSync(path.join(ROOT, 'src/native/rust/src/recovery_core.rs'), 'utf8');
  assert.ok(rustSrc.includes('let raw_spc = vbr[13] as i8;'));
  assert.ok(rustSrc.includes('(9..=16).contains(&shift)'));

  // 3. raidReconstructor scores NTFS boot sectors with negative BPB_SecPerClus (0xF6 = 1024B) identically to positive power-of-2
  const { autoDetectRaidGeometry } = await import('../src/utils/raidReconstructor');
  const makeNtfsVbr = (spcByte: number) => {
    const buf = new Uint8Array(65536);
    buf[0] = 0xeb;
    buf[1] = 0x52;
    buf[2] = 0x90;
    buf.set(new TextEncoder().encode('NTFS    '), 3);
    buf[11] = 0x00;
    buf[12] = 0x02; // 512B/sector
    buf[13] = spcByte;
    buf[510] = 0x55;
    buf[511] = 0xaa;
    return buf;
  };
  const makeMembers = (buf: Uint8Array) => [
    { id: 'm0', label: 'Disk 0', sizeBytes: buf.length, sectorSize: 512, readRange: async (off: number, len: number) => buf.subarray(off, off + len) },
    { id: 'm1', label: 'Disk 1', sizeBytes: buf.length, sectorSize: 512, readRange: async (off: number, len: number) => buf.subarray(off, off + len) }
  ];
  const posGuesses = await autoDetectRaidGeometry(makeMembers(makeNtfsVbr(8)));
  const negGuesses = await autoDetectRaidGeometry(makeMembers(makeNtfsVbr(0xf6)));
  assert.ok(posGuesses.length > 0 && negGuesses.length > 0);
  assert.equal(negGuesses[0].score, posGuesses[0].score, 'NTFS negative BPB_SecPerClus (0xF6) must receive full BPB score bonus');
});

test('Round 8 regressions: native ZIP EOCD comment length, Forensics NTFS negative spc, DeepRecover USN_RECORD_V3, exFAT shift clamp, deletedTimestampUnix Date guard', () => {
  // 1. DiskSentinelRecovery.cpp includes ZIP EOCD comment length and guards bounds
  const recCpp = fs.readFileSync(path.join(ROOT, 'src/native/DiskSentinelRecovery.cpp'), 'utf8');
  assert.ok(recCpp.includes('dsr_u16le(pBuffer + (size_t)eofOff, 20)'));
  assert.ok(recCpp.includes('(uint64_t)eofOff + 22ULL + (uint64_t)commentLen'));

  // 2. DiskSentinelForensics.cpp accepts negative NTFS BPB_SecPerClus encoding
  const forCpp = fs.readFileSync(path.join(ROOT, 'src/native/DiskSentinelForensics.cpp'), 'utf8');
  assert.ok(forCpp.includes('bool validNegSpc = (signedSpc < 0) && negShift >= 9 && negShift <= 24;'));
  assert.ok(forCpp.includes('outInfo->sectorsPerCluster = clusterBytes / bps;'));

  // 3. DiskSentinelDeepRecover.cpp parses USN_RECORD_V3 and clamps exFAT shift sum <= 25
  const deepCpp = fs.readFileSync(path.join(ROOT, 'src/native/DiskSentinelDeepRecover.cpp'), 'utf8');
  assert.ok(deepCpp.includes('bool isV3 = (majVer == 3 && minVer == 0 && recLen >= 76);'));
  assert.ok(deepCpp.includes('uint8_t maxSpcShift = static_cast<uint8_t>(25 - bpsShift);'));

  // 4. Rust recovery_core.rs clamps exFAT shift sum <= 25
  const rustSrc = fs.readFileSync(path.join(ROOT, 'src/native/rust/src/recovery_core.rs'), 'utf8');
  assert.ok(rustSrc.includes('let spc_shift = vbr[109].min(25 - bps_shift);'));

  // 5. deletedFilesScanner.ts guards native deletedTimestampUnix before calling toISOString()
  const dfsSrc = fs.readFileSync(path.join(ROOT, 'src/utils/recovery/deletedFilesScanner.ts'), 'utf8');
  assert.ok(dfsSrc.includes('na.deletedTimestampUnix <= 4102444800'));
});

test('Round 9 regressions: 4Kn/512B NTFS byte-offset LBA tracing and extent mapping in ntfsScanner, lbaTraceAndClone, and lbaFileTracer', async () => {
  // 1. Source invariants: zero remaining startLba + ... * spc or hardcoded NTFS $Boot +15
  for (const rel of [
    'src/utils/recovery/deletedFiles/ntfsScanner.ts',
    'src/utils/recovery/lbaTraceAndClone.ts',
    'src/utils/lbaFileTracer.ts'
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/\.startLba\s*\+[^\n;]*\*\s*spc\b/.test(src), `${rel} must not mix startLba with VBR spc`);
  }
  const tracerSrc = fs.readFileSync(path.join(ROOT, 'src/utils/lbaFileTracer.ts'), 'utf8');
  assert.ok(!tracerSrc.includes('matchingPartition.startLba + 15'), 'lbaFileTracer $Boot extent must scale by physical sectorSize');
  assert.ok(tracerSrc.includes('const byteSpanToLbaRange = (startByte: number, byteLen: number) => {'));

  // 2. Functional test: traceLbaWizardReal on a 4096B physical-sector disk with a 512B-sector NTFS partition at LBA 1
  const { traceLbaWizardReal } = await import('../src/utils/recovery/lbaTraceAndClone');
  const physSec = 4096;
  const img = new Uint8Array(36 * physSec);
  const w16le = (buf: Uint8Array, off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
  };
  const w32le = (buf: Uint8Array, off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
    buf[off + 2] = (val >>> 16) & 0xff;
    buf[off + 3] = (val >>> 24) & 0xff;
  };
  const writeMftHeader = (off: number, recNum: number) => {
    img.set(new TextEncoder().encode('FILE'), off);
    w16le(img, off + 4, 0x30); // USA offset
    w16le(img, off + 6, 3); // USA count
    w16le(img, off + 20, 0x38); // first attr offset
    w16le(img, off + 22, 0x0001); // flags: in use
    w32le(img, off + 24, 1024); // used size
    w32le(img, off + 28, 1024); // alloc size
    w32le(img, off + 44, recNum); // record number
    w16le(img, off + 0x30, 0x0001); // USA sequence value
    w16le(img, off + 0x1fe, 0x0001); // fixup end of 1st 512B
    w16le(img, off + 0x3fe, 0x0001); // fixup end of 2nd 512B
  };

  // MBR partition #1: NTFS (0x07), startLba = 1 (byte 4096), sectorCount = 30
  img[446 + 4] = 0x07;
  w32le(img, 446 + 8, 1);
  w32le(img, 446 + 12, 30);
  img[510] = 0x55;
  img[511] = 0xaa;

  // NTFS VBR at physical LBA 1 (byte 4096): bps=512, spc=8 (clusterBytes=4096), mftStartLcn=1
  const partOff = physSec;
  img.set([0xeb, 0x52, 0x90], partOff);
  img.set(new TextEncoder().encode('NTFS    '), partOff + 3);
  w16le(img, partOff + 11, 512);
  img[partOff + 13] = 8;
  w32le(img, partOff + 40, 240);
  w32le(img, partOff + 48, 1); // mftStartLcn = 1 (byte 8192, physical LBA 2)
  w32le(img, partOff + 56, 2); // mftMirrLcn = 2
  img[partOff + 64] = 0xf6; // -10 => 1024B MFT records
  img[partOff + 510] = 0x55;
  img[partOff + 511] = 0xaa;

  // $MFT record #0 at byte 8192: non-resident $DATA run lcn=1, len=8 clusters (records 0..31)
  const mftBase = partOff + 4096;
  writeMftHeader(mftBase, 0);
  w32le(img, mftBase + 0x38, 0x80);
  w32le(img, mftBase + 0x3c, 72);
  img[mftBase + 0x40] = 1; // non-resident
  w32le(img, mftBase + 0x50, 7); // last VCN
  w16le(img, mftBase + 0x58, 64); // run list offset
  img.set([0x11, 0x08, 0x01, 0x00], mftBase + 0x78);
  w32le(img, mftBase + 0x80, 0xffffffff);

  // User file record #24 at byte 8192 + 24*1024: NTFS4K.TXT with non-resident $DATA run at LCN 10 (byte 4096 + 10*4096 = 45056 -> physical LBA 11)
  const uOff = mftBase + 24 * 1024;
  writeMftHeader(uOff, 24);
  const name = 'NTFS4K.TXT';
  const nameAttrLen = 24 + 66 + name.length * 2;
  const alignedNameLen = Math.ceil(nameAttrLen / 8) * 8;
  let ap = uOff + 0x38;
  w32le(img, ap, 0x30); // $FILE_NAME
  w32le(img, ap + 4, alignedNameLen);
  img[ap + 8] = 0; // resident
  w32le(img, ap + 16, 66 + name.length * 2);
  w16le(img, ap + 20, 24);
  w32le(img, ap + 24, 5); // parent = root (5)
  img[ap + 24 + 64] = name.length;
  img[ap + 24 + 65] = 1; // Win32 namespace
  for (let i = 0; i < name.length; i++) w16le(img, ap + 24 + 66 + i * 2, name.charCodeAt(i));
  ap += alignedNameLen;

  w32le(img, ap, 0x80); // $DATA non-resident
  w32le(img, ap + 4, 72);
  img[ap + 8] = 1;
  w32le(img, ap + 24, 0); // last VCN
  w16le(img, ap + 32, 64); // run list offset
  w32le(img, ap + 48, 4096); // real data size
  img.set([0x11, 0x01, 0x0a, 0x00], ap + 64); // len=1, lcn=10
  ap += 72;
  w32le(img, ap, 0xffffffff);

  const res = await traceLbaWizardReal(
    { kind: 'local_file', file: new File([img], 'ntfs-4kn.img'), sectorSize: physSec },
    11
  );
  assert.equal(res.filesystem, 'NTFS');
  assert.equal(res.targetLcn, 10, '4Kn NTFS physical LBA 11 in partition at LBA 1 must map to LCN 10, not floor(10/8)=1');
  const hit = res.affectedFiles.find(f => f.fileName === 'NTFS4K.TXT');
  assert.ok(hit, 'Expected NTFS4K.TXT to match physical LBA 11');
  assert.deepEqual(
    hit.extents.map(e => ({ startLba: e.startLba, endLba: e.endLba })),
    [{ startLba: 11, endLba: 11 }],
    '4Kn NTFS LCN 10 extent must map to physical LBA 11..11, not 1 + 10*8 = 81'
  );
});

test('Round 10 regressions: 4Kn/512B FAT32/exFAT clusterRanges, partitionScanner VBR scaling, sub-4K endLba rounding, and C++ DeepRecover guards', async () => {
  // 1. Functional test: scanFat32PartitionDeletedFiles on 4096B physical-sector disk with 512B-sector FAT32 (spc=8 => clusterBytes=4096)
  const { scanFat32PartitionDeletedFiles } = await import('../src/utils/recovery/deletedFiles/fat32Scanner');
  const physSec = 4096;
  const bps = 512;
  const spc = 8; // 4096B cluster = 1 physical LBA, 8 logical 512B sectors
  const clusterBytes = bps * spc;
  const partStartLba = 1; // byte 4096
  const partOff = partStartLba * physSec;
  const img = new Uint8Array(16 * physSec);
  const w16le = (buf: Uint8Array, off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
  };
  const w32le = (buf: Uint8Array, off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
    buf[off + 2] = (val >>> 16) & 0xff;
    buf[off + 3] = (val >>> 24) & 0xff;
  };

  // FAT32 VBR: reserved=8, numFATs=1, fatSize=8 => heapStart = 16 logical sectors = 8192B (2 physical LBAs after partOff)
  const vbr = new Uint8Array(512);
  vbr.set([0xeb, 0x58, 0x90], 0);
  vbr.set(new TextEncoder().encode('MSDOS5.0'), 3);
  w16le(vbr, 11, bps);
  vbr[13] = spc;
  w16le(vbr, 14, 8); // reserved sectors
  vbr[16] = 1; // numFATs
  w32le(vbr, 32, 120); // total logical sectors
  w32le(vbr, 36, 8); // fatSizeSectors
  w32le(vbr, 44, 2); // rootCluster = 2
  vbr.set(new TextEncoder().encode('FAT32   '), 82);
  vbr[510] = 0x55;
  vbr[511] = 0xaa;
  img.set(vbr, partOff);

  // Root directory at cluster 2 (byte partOff + 16*512 = 12288 -> physical LBA 3)
  const heapBase = partOff + 16 * bps;
  const rootOff = heapBase;
  // Deleted 8.3 entry: "_EL4K   TXT", firstCluster = 3, fileSize = 4096B (1 cluster = 1 physical LBA at LBA 4)
  img.set([0xe5, 0x45, 0x4c, 0x34, 0x4b, 0x20, 0x20, 0x20, 0x54, 0x58, 0x54], rootOff);
  img[rootOff + 11] = 0x20;
  w16le(img, rootOff + 20, 0);
  w16le(img, rootOff + 26, 3); // firstCluster = 3
  w32le(img, rootOff + 28, 4096); // fileSize = 4096B
  // Non-zero payload in cluster 3 (byte 12288 + 4096 = 16384 -> physical LBA 4)
  img.set(new TextEncoder().encode('FAT32_4KN_PAYLOAD'), heapBase + clusterBytes);

  const fatFound: Array<{ name: string; clusterRanges?: Array<{ startLba: number; endLba: number }> }> = [];
  await scanFat32PartitionDeletedFiles({
    target: { kind: 'local_file', file: new File([img], 'fat32-4kn.img'), sectorSize: physSec },
    part: { index: 1, name: 'fat32', startLba: partStartLba, endLba: 15, label: 'P1 FAT32' },
    sectorSize: physSec,
    totalBytes: img.length,
    depth: 'standard',
    depthProfile: { maxMftRecordsCap: 1000, maxDirQueueCap: 100, activeFilesPerFsCap: 100, ext4MaxGroups: 4, usnBudgetBytes: 0, jbd2BudgetBytes: 0, carveMaxBytes: 0, carveMaxFiles: 0, enableExt4IndirectBlocks: false, enableI30IndexScan: false, enableLogFileScan: false, enableUsnScan: false, enableFatDeepScan: false, fatDirReadCap: 65536, exfatDirReadCap: 65536, labelKo: '', labelEn: '' },
    includeJournal: false,
    filter: 'all',
    options: {},
    recovered: fatFound as any,
    recycleBinIMap: new Map(),
    knownNameHints: [],
    discoveredOffsets: new Set(),
    activeByteSpansRaw: [],
    partitionCursors: [],
    maxDirQueueCap: 100,
    activeFilesPerFsCap: 100,
    setDetectedFs: () => {},
    addEntriesScanned: () => {},
    getTotalEntriesScanned: () => 1,
    upsertStageCoverage: () => {},
    buildCoverageReport: () => ({ overallCoveragePct: 100, truncated: false, stages: [], depth: 'standard' }),
    emitProgressWithLiveFiles: () => {},
    vbr,
    bps,
    spc,
    clusterBytes
  } as unknown as Parameters<typeof scanFat32PartitionDeletedFiles>[0]);
  const delFat = fatFound.find(f => f.name.endsWith('TXT'));
  assert.ok(delFat, 'Expected deleted FAT32 file to be discovered');
  assert.deepEqual(
    delFat.clusterRanges,
    [{ startLba: 4, endLba: 4 }],
    '4Kn FAT32 1-cluster (4096B) file at LBA 4 must span LBA 4..4, not LBA 4..11'
  );

  // 2. Source invariants across scanners & native DeepRecover
  for (const rel of [
    'src/utils/recovery/deletedFiles/fat32Scanner.ts',
    'src/utils/recovery/deletedFiles/exfatScanner.ts'
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!src.includes('neededClus * spc'), `${rel} must compute endLba from clusterBytes, not VBR spc`);
  }
  const partSrc = fs.readFileSync(path.join(ROOT, 'src/utils/recovery/partitionScanner.ts'), 'utf8');
  assert.ok(!partSrc.includes('tailLba - ntfsTotalSec'), 'partitionScanner must scale tail NTFS VBR total sectors by VBR bps');
  assert.ok(partSrc.includes('const ntfsPhysSectors = ntfsTotalSec > 0 ? Math.max(1, Math.ceil((ntfsTotalSec * tailBps) / sectorSize)) : 0;'));
  for (const rel of [
    'src/utils/recovery/deletedFiles/hfsPlusScanner.ts',
    'src/utils/recovery/deletedFiles/apfsScanner.ts',
    'src/utils/recovery/deletedFiles/xfsScanner.ts',
    'src/utils/recovery/deletedFiles/btrfsScanner.ts'
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!src.includes('startLba + secCnt - 1') && !src.includes('startLba + sc - 1'), `${rel} must compute endLba from end byte offset`);
  }
  const deepCpp = fs.readFileSync(path.join(ROOT, 'src/native/DiskSentinelDeepRecover.cpp'), 'utf8');
  assert.ok(deepCpp.includes('if (blkNum < ext4Sb.firstDataBlock || ext4Sb.blocksPerGroup == 0) return false;'));
  assert.ok(deepCpp.includes('art.bytesPerSector = blkSz;'));
  assert.ok(deepCpp.includes('estPhys = (vbr.totalSectors * static_cast<uint64_t>(vbr.bytesPerSector) + sess->sectorSize - 1ULL) / sess->sectorSize;'));
});

