/**
 * @file binaryCloningAndCheckpoints.test.ts
 * @brief Binary tests for ddrescue multi-pass interval state machine, checkpoint persistence & resume,
 *        runWizardDdrescueCloneReal slice extraction, and EOF trim / container structural validation.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DiskDrive, LbaCloneDomainInterval } from '../src/types';
import {
  applyCloneIntervalUpdate,
  coalesceCloneIntervals,
  createInitialCloneSession,
  parseCloneMapJson,
  pickNextCloneWorkUnit,
  serializeCloneMapJson,
  summarizeCloneStats
} from '../src/utils/lbaImageCloner';
import {
  buildCheckpointFromLoadedMap,
  buildCloneCheckpointFromSession,
  clearCloneCheckpoint,
  hasCloneProgress,
  hasIncompleteCloneWork,
  loadCloneCheckpoint,
  restoreSessionFromCloneCheckpoint,
  saveCloneCheckpoint
} from '../src/utils/cloneCheckpoint';
import {
  detectTrimmedPayloadEnd,
  RawMediaTarget,
  runWizardDdrescueCloneReal,
  validateRecoveredContainerBytes
} from '../src/utils/realRecoveryEngine';

const sampleDrive: DiskDrive = {
  id: 'drive-tauri-physical-2',
  name: 'Test PhysicalDrive2',
  model: 'DiskSentinel Test NVMe',
  serialNumber: 'SN-TEST-2026',
  firmware: 'FW-1.0',
  type: 'NVMe',
  capacityGb: 1,
  totalSectors: 2048,
  interface: 'NVMe',
  healthScore: 99,
  temperatureC: 35,
  powerOnHours: 100,
  smartAttributes: []
};

function installMockLocalStorage(): { restore: () => void } {
  const store = new Map<string, string>();
  const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); }
    }
  });
  return {
    restore: () => {
      if (hadOwn && prevDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  };
}

describe('ddrescue Interval State Machine & Checkpoints', () => {
  let storageRestore: (() => void) | null = null;

  beforeEach(() => {
    storageRestore = installMockLocalStorage().restore;
  });

  afterEach(() => {
    storageRestore?.();
    storageRestore = null;
  });

  it('progresses through Copying -> Trimming -> Retrying -> Completed and coalesces intervals', () => {
    let session = createInitialCloneSession(
      sampleDrive,
      0,
      255,
      'D:\\Recovery\\test.img',
      'D:\\Recovery\\test.img.map.json',
      128
    );

    // Pass 1 step 1: Copying 0..127 succeeds
    const u1 = pickNextCloneWorkUnit(session);
    assert.deepEqual(u1, { phase: 'copying', startLba: 0, sectorCount: 128 });
    session.intervals = applyCloneIntervalUpdate(session.intervals, 0, 128, 'finished', 1, 0);

    // Pass 1 step 2: Copying 128..255 hits read error -> non_trimmed
    const u2 = pickNextCloneWorkUnit(session);
    assert.deepEqual(u2, { phase: 'copying', startLba: 128, sectorCount: 128 });
    session.intervals = applyCloneIntervalUpdate(session.intervals, 128, 128, 'non_trimmed', 1, 23);

    // Pass 2: Trimming splits 128..255 in 16-sector slices
    const u3 = pickNextCloneWorkUnit(session);
    assert.ok(u3 && u3.phase === 'trimming' && u3.startLba === 128 && u3.sectorCount === 16);
    session.intervals = applyCloneIntervalUpdate(session.intervals, 128, 16, 'finished', 1, 0);
    // Coalescing preserves attempt count per interval: 0..127 (attempts:1) and 128..143 (attempts:2)
    assert.equal(session.intervals[0].startLba, 0);
    assert.equal(session.intervals[0].sectorCount, 128);
    assert.equal(session.intervals[1].startLba, 128);
    assert.equal(session.intervals[1].sectorCount, 16);
    assert.equal(session.intervals[1].status, 'finished');
    assert.equal(session.intervals[1].attempts, 2);

    // Mark remaining 144..255 as non_scraped except last sector bad
    session.intervals = applyCloneIntervalUpdate(session.intervals, 144, 112, 'non_scraped', 1, 23);
    const u4 = pickNextCloneWorkUnit(session);
    assert.deepEqual(u4, { phase: 'retrying', startLba: 144, sectorCount: 1 });

    session.intervals = applyCloneIntervalUpdate(session.intervals, 144, 111, 'finished', 1, 0);
    session.intervals = applyCloneIntervalUpdate(session.intervals, 255, 1, 'bad_sector', 3, 23);

    const stats = summarizeCloneStats(session);
    assert.equal(stats.completed, true);
    assert.equal(stats.finishedSectors, 255);
    assert.equal(stats.badSectors, 1);
    assert.equal(stats.suggestedPhase, 'completed');

    const mapRoundTrip = parseCloneMapJson(serializeCloneMapJson(session));
    assert.ok(mapRoundTrip);
    assert.ok(mapRoundTrip.intervals.length >= 2);
  });

  it('saves, loads, restores session checkpoints, and sanitizes prototype keys', () => {
    let intervals: LbaCloneDomainInterval[] = [
      { startLba: 0, sectorCount: 512, status: 'finished', attempts: 1, lastErrorCode: 0 },
      { startLba: 512, sectorCount: 512, status: 'non_tried', attempts: 0 }
    ];
    intervals = coalesceCloneIntervals(intervals);
    assert.equal(hasCloneProgress(intervals), true);
    assert.equal(hasIncompleteCloneWork(intervals), true);

    const session = createInitialCloneSession(
      sampleDrive,
      0,
      1023,
      'E:\\Clone\\out.img',
      'E:\\Clone\\out.img.map.json',
      128
    );
    session.intervals = intervals;
    session.phase = 'paused';
    session.copiedSectors = 512;
    session.bytesWritten = 512 * 512;

    const cp = buildCloneCheckpointFromSession(session, {
      maxRetries: 3,
      autoZeroFillBad: true,
      elapsedMs: 1200,
      sourceRuntime: 'tauri'
    });
    saveCloneCheckpoint(cp);

    const loaded = loadCloneCheckpoint(sampleDrive.id);
    assert.ok(loaded);
    assert.equal(loaded.copiedSectors, 512);
    assert.equal(loaded.sourceRuntime, 'tauri');

    const restored = restoreSessionFromCloneCheckpoint(loaded);
    assert.equal(restored.phase, 'paused');
    assert.equal(restored.intervals.length, 2);
    assert.equal(restored.copiedSectors, 512);
    const restoredStats = summarizeCloneStats(restored);
    assert.equal(restoredStats.nonTriedSectors, 512);
    assert.equal(restoredStats.suggestedPhase, 'copying');

    const parsedMap = parseCloneMapJson(serializeCloneMapJson(session));
    assert.ok(parsedMap);
    const mapCp = buildCheckpointFromLoadedMap(parsedMap, sampleDrive.id, 'browser');
    assert.ok(mapCp);
    assert.equal(mapCp.sourceRuntime, 'browser');
    assert.equal(mapCp.copiedSectors, 512);

    // Inject malicious __proto__ key inside checkpoint storage map and verify safe parsing
    globalThis.localStorage.setItem(
      'disksentinel_clone_checkpoints_v1',
      JSON.stringify({
        ['__proto__']: { polluted: true },
        [sampleDrive.id]: {
          version: 1,
          driveId: sampleDrive.id,
          driveModel: 'M',
          driveSerial: 'S',
          sectorSize: 512,
          rangeStartLba: 0,
          rangeEndLba: 10,
          outputPath: 'a',
          mapPath: 'b',
          chunkSectors: 128,
          maxRetries: 3,
          autoZeroFillBad: true,
          phase: 'paused',
          copiedSectors: 5,
          badSectors: 0,
          retriedSectors: 0,
          rescuedOnRetrySectors: 0,
          bytesWritten: 2560,
          elapsedMs: 100,
          hasOpfsPartialBytes: false,
          savedAt: 2,
          sourceRuntime: 'browser',
          intervals: [
            { startLba: 0, sectorCount: 5, status: 'finished', attempts: 1 },
            { startLba: 5, sectorCount: 6, status: 'non_tried', attempts: 0 }
          ]
        }
      })
    );
    const sanitized = loadCloneCheckpoint(sampleDrive.id);
    assert.ok(sanitized);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    clearCloneCheckpoint(sampleDrive.id);
    assert.equal(loadCloneCheckpoint(sampleDrive.id), null);
  });

  it('clones exact raw sector spans via runWizardDdrescueCloneReal and validates container EOF trimming', async () => {
    const raw = new Uint8Array(64 * 512);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 17 + 3) & 0xff;
    const target: RawMediaTarget = { kind: 'hex_buffer', bytes: raw, label: 'Clone Test Buffer' };

    const cloneRes = await runWizardDdrescueCloneReal(target, {
      startLba: 8,
      maxSectors: 24,
      chunkSectors: 16
    });
    assert.equal(cloneRes.clonedBytesCount, 24 * 512);
    assert.equal(cloneRes.badSectorsCount, 0);
    assert.deepEqual(cloneRes.clonedSliceBytes, raw.subarray(8 * 512, 32 * 512));
    assert.ok(JSON.parse(cloneRes.mapJsonContent).plan.intervals.length >= 1);

    // JPEG with embedded EXIF APP1 SOI..EOI thumbnail followed by main SOS + EOI
    const jpegWithExif = new Uint8Array(4096);
    jpegWithExif.set([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20], 0); // SOI + APP1 (34B -> ends at 36)
    jpegWithExif.set([0xff, 0xd8, 0xff, 0xdb, 0xff, 0xd9], 12); // nested thumbnail SOI..EOI inside APP1!
    jpegWithExif.set([0xff, 0xda, 0x00, 0x08, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0xff, 0xd9], 36); // SOS (8B hdr + data) + EOI at 46..47
    const jpegTrim = detectTrimmedPayloadEnd(jpegWithExif, 'JPEG Image', 'jpg');
    assert.equal(jpegTrim.footerVerified, true);
    assert.equal(jpegTrim.trimmedLen, 48, 'JPEG EOF scanner must ignore nested APP1 EXIF thumbnail EOI');
    assert.equal(validateRecoveredContainerBytes(jpegWithExif.subarray(0, jpegTrim.trimmedLen), 'jpg').state, 'valid');

    // ZIP with End of Central Directory (PK 05 06)
    const zipBytes = new Uint8Array(512);
    zipBytes.set([0x50, 0x4b, 0x03, 0x04], 0);
    zipBytes.set([0x50, 0x4b, 0x05, 0x06], 128); // comment len = 0 -> ends at 128 + 22 = 150
    const zipTrim = detectTrimmedPayloadEnd(zipBytes, 'ZIP Archive', 'zip');
    assert.equal(zipTrim.footerVerified, true);
    assert.equal(zipTrim.trimmedLen, 150);
    assert.equal(validateRecoveredContainerBytes(zipBytes.subarray(0, zipTrim.trimmedLen), 'zip').state, 'valid');

    // RIFF/WAV
    const wavBytes = new Uint8Array(256);
    wavBytes.set([0x52, 0x49, 0x46, 0x46, 0x40, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45], 0); // size = 64 + 8 = 72
    const wavTrim = detectTrimmedPayloadEnd(wavBytes, 'WAVE Audio', 'wav');
    assert.equal(wavTrim.footerVerified, true);
    assert.equal(wavTrim.trimmedLen, 72);
    assert.equal(validateRecoveredContainerBytes(wavBytes.subarray(0, wavTrim.trimmedLen), 'wav').state, 'valid');
  });
});
