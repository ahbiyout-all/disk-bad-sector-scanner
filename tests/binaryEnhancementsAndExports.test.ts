/**
 * @file binaryEnhancementsAndExports.test.ts
 * @brief Binary tests for filename enrichment, duplicate artifact collapsing,
 *        ReDoS-safe search matcher, scan document serialization, and wizard export helpers.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  beginMediaIoMeter,
  endMediaIoMeter,
  RawMediaTarget,
  recordMediaIoSample,
  RecoveredFileArtifact,
  resolveScanDepthProfile,
  snapshotMediaIoStats
} from '../src/utils/realRecoveryEngine';
import {
  compileArtifactSearchMatcher,
  deduplicateRecoveredArtifacts,
  extractEmbeddedOriginalFilenameFromBytes,
  isBetterFilename
} from '../src/utils/recoveryEnhancements';
import {
  hydrateArtifactsFromScanDocument,
  parseScanDocumentJson,
  serializeScanDocument
} from '../src/utils/scanResultDocument';
import {
  buildRecoveryFolderTree,
  buildRelativeExportSegments,
  extractArtifactParentFolder,
  resolveUniqueExportPath,
  sanitizeExportSegment
} from '../src/utils/wizardExportHelpers';
import { buildStoredZipUint8Array } from '../src/utils/storedZip';

function makeArtifact(overrides: Partial<RecoveredFileArtifact>, payload = new Uint8Array([1, 2, 3])): RecoveredFileArtifact {
  return {
    id: overrides.id ?? 'art-1',
    name: overrides.name ?? 'file.bin',
    extension: overrides.extension ?? 'bin',
    category: overrides.category ?? 'other',
    sizeBytes: overrides.sizeBytes ?? payload.length,
    sizeFormatted: overrides.sizeFormatted ?? `${payload.length} B`,
    path: overrides.path ?? '\\Users\\Test\\file.bin',
    offsetBytes: overrides.offsetBytes ?? 4096,
    startLba: overrides.startLba ?? 8,
    confidencePct: overrides.confidencePct ?? 95,
    status: overrides.status ?? 'Recoverable',
    sourceMethod: overrides.sourceMethod ?? 'Test',
    entryStatus: overrides.entryStatus ?? 'deleted',
    extractPayload: async () => payload,
    ...overrides
  };
}

describe('Filename Enrichment, Deduplication, Scan Document & Export Helpers', () => {
  it('ranks genuine filenames higher than synthetic carved or DOS 8.3 aliases', () => {
    assert.equal(isBetterFilename('Annual_Budget_2026.pdf', 'Carved_0001_LBA200.pdf'), true);
    assert.equal(isBetterFilename('Vacation_Seoul.jpg', 'VACATI~1.JPG'), true);
    assert.equal(isBetterFilename('Carved_0002_LBA400.png', 'family_portrait.png'), false);
  });

  it('extracts embedded original filenames from binary GZIP, PDF, HTML, and ZIP headers', () => {
    // GZIP FNAME (flags bit 3 = 0x08)
    const gzipName = new TextEncoder().encode('server_dump.tar\0');
    const gzipBytes = new Uint8Array(10 + gzipName.length + 4);
    gzipBytes.set([0x1f, 0x8b, 0x08, 0x08, 0, 0, 0, 0, 0, 3], 0);
    gzipBytes.set(gzipName, 10);
    const gzMatch = extractEmbeddedOriginalFilenameFromBytes(gzipBytes, 'gz');
    assert.equal(gzMatch?.fileName, 'server_dump.tar.gz');

    // PDF /Title (...)
    const pdfBytes = new TextEncoder().encode('%PDF-1.5\n1 0 obj<</Title(Contract Draft 2026)>>endobj\n%%EOF');
    const pdfMatch = extractEmbeddedOriginalFilenameFromBytes(pdfBytes, 'pdf');
    assert.equal(pdfMatch?.fileName, 'Contract Draft 2026.pdf');

    // HTML <title>
    const htmlBytes = new TextEncoder().encode('<!doctype html><html><head><title>Invoice Summary</title></head></html>');
    const htmlMatch = extractEmbeddedOriginalFilenameFromBytes(htmlBytes, 'html');
    assert.equal(htmlMatch?.fileName, 'Invoice Summary.html');

    // Spec-compliant ZIP archive built via storedZip (Local + Central Directory + EOCD)
    const zipBytes = buildStoredZipUint8Array([
      { name: 'ArchitectureBundle/readme.md', bytes: new TextEncoder().encode('# Spec') }
    ]);
    const zipMatch = extractEmbeddedOriginalFilenameFromBytes(zipBytes, 'zip');
    assert.equal(zipMatch?.fileName, 'ArchitectureBundle.zip');
  });

  it('deduplicates duplicate offset artifacts while keeping the superior name and merge count', () => {
    const a1 = makeArtifact({
      id: 'carved-1',
      name: 'Carved_0001_LBA200.pdf',
      extension: 'pdf',
      path: '\\__Unallocated_Carved\\Carved_0001_LBA200.pdf',
      offsetBytes: 102400,
      startLba: 200,
      sizeBytes: 4096,
      sourceMethod: 'Signature Carver'
    });
    const a2 = makeArtifact({
      id: 'mft-1',
      name: 'Tax_Receipt_2025.pdf',
      extension: 'pdf',
      path: '\\Users\\Docs\\Tax_Receipt_2025.pdf',
      offsetBytes: 102400,
      startLba: 200,
      sizeBytes: 4096,
      sourceMethod: 'NTFS $MFT',
      confidencePct: 98
    });

    const deduped = deduplicateRecoveredArtifacts([a1, a2]);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0].name, 'Tax_Receipt_2025.pdf');
    assert.equal(deduped[0].mergedDuplicateCount, 1);
  });

  it('compiles wildcard and regex filters safely while blocking ReDoS expressions', () => {
    const glob = compileArtifactSearchMatcher('*.png', 'regex');
    assert.equal(glob.error, null);
    assert.ok(glob.matcher);
    assert.equal(glob.matcher('beach.PNG'), true);
    assert.equal(glob.matcher('notes.txt'), false);

    const badRegex = compileArtifactSearchMatcher('(a+)+b', 'regex');
    assert.ok(badRegex.error, 'Nested quantifier regex must be blocked');
    assert.equal(badRegex.matcher, null);
  });

  it('round-trips scan documents with embedded binary payloads safely', async () => {
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const art = makeArtifact(
      {
        id: 'doc-png',
        name: 'shot.png',
        extension: 'png',
        category: 'photos',
        sizeBytes: payload.length,
        path: '\\Pictures\\shot.png'
      },
      payload
    );

    const doc = await serializeScanDocument({
      appEngineVersion: '4.6.9',
      activeScenario: 'deleted_files',
      targetSnapshot: {
        targetMode: 'file',
        targetLabel: 'Test Image',
        localFileName: 'test-image.img',
        localFileSize: 10485760,
        localSectorSize: 512
      },
      scanOptions: {
        fileFilterType: 'all',
        scanDepth: 'deep',
        scanScopeMode: 'full_media',
        customStartLba: 0,
        customEndLba: 0,
        includeJournalAndCarving: true,
        preserveFolderStructure: true,
        maxScanMb: 10,
        cloneStartLba: 0,
        cloneSectorSpan: 512,
        carveTargetLba: 0,
        carveInputHex: '',
        mftTargetLba: 0,
        wipeMode: 0,
        wipeSeedStr: '0x00',
        wipeTargetLba: 0,
        sanitizeApplyPatch: false
      },
      completionSummaryData: {
        scenarioTitle: 'Test Scan',
        driveModel: 'Test Image',
        totalFilesScanCount: 1,
        recoveredFilesCount: 1,
        successRatePct: 100,
        totalBytesFormatted: '8 B',
        durationSeconds: 1
      },
      executionLog: ['Scan completed'],
      resultSummary: {
        type: 'deleted_files',
        files: [art],
        detectedFilesystem: 'FAT32',
        scannedCount: 1
      },
      artifacts: [art]
    });

    const parsed = parseScanDocumentJson(JSON.stringify(doc));
    assert.equal(parsed.artifacts.length, 1);
    const hydrated = hydrateArtifactsFromScanDocument(parsed);
    assert.deepEqual(await hydrated[0].extractPayload(), payload);
  });

  it('sanitizes export segments, resolves duplicate export paths, and builds folder tree counts', () => {
    assert.equal(sanitizeExportSegment('bad<file>:name?.txt'), 'bad_file__name_.txt');
    assert.equal(
      extractArtifactParentFolder(makeArtifact({ name: 'a.jpg', path: '\\Photos\\2026\\a.jpg' })),
      '\\Photos\\2026'
    );
    assert.deepEqual(
      buildRelativeExportSegments(makeArtifact({ name: 'a.jpg', path: '\\Photos\\2026\\a.jpg' }), true),
      { subSegments: ['Photos', '2026'], relFolder: 'Photos/2026' }
    );

    const used = new Set<string>();
    const r1 = resolveUniqueExportPath(makeArtifact({ name: 'report.pdf', path: '\\Docs\\report.pdf' }), true, used);
    const r2 = resolveUniqueExportPath(makeArtifact({ name: 'REPORT.pdf', path: '\\Docs\\REPORT.pdf' }), true, used);
    assert.equal(r1.exportRelPath, 'Docs/report.pdf');
    assert.equal(r2.exportRelPath, 'Docs/REPORT_2.pdf');

    const tree = buildRecoveryFolderTree([
      makeArtifact({ id: '1', name: 'a.png', path: '\\Photos\\a.png', entryStatus: 'deleted' }),
      makeArtifact({ id: '2', name: 'b.png', path: '\\Photos\\b.png', entryStatus: 'existing' }),
      makeArtifact({
        id: '3',
        name: 'Carved_JPG_1.jpg',
        path: '\\__Unallocated_Carved\\Carved_JPG_1.jpg',
        collisionState: 'carved_unallocated',
        entryStatus: 'carved'
      })
    ]);

    assert.equal(tree.totalCount, 3);
    assert.equal(tree.recoveryTargetCount, 2);
    assert.equal(tree.existingCount, 1);
    // Special __Unallocated_Carved sorts after normal folders
    assert.equal(tree.children[0].name, 'Photos');
    assert.equal(tree.children[1].name, '__Unallocated_Carved');

    // Drive-letter & trailing-slash normalization + case-insensitive folder merging
    assert.equal(
      extractArtifactParentFolder(makeArtifact({ name: 'a.pdf', path: 'C:\\Docs\\a.pdf' })),
      '\\Docs'
    );
    assert.equal(
      extractArtifactParentFolder(makeArtifact({ name: 'backup.db', path: 'D:\\backup.db\\' })),
      '\\'
    );
    const caseTree = buildRecoveryFolderTree([
      makeArtifact({ id: 'c1', name: 'a.png', path: '\\Photos\\a.png', entryStatus: 'deleted' }),
      makeArtifact({ id: 'c2', name: 'b.png', path: '\\photos\\b.png', entryStatus: 'existing' })
    ]);
    assert.equal(caseTree.children.length, 1);
    assert.equal(caseTree.children[0].totalCount, 2);
    assert.equal(caseTree.children[0].recoveryTargetCount, 1);
    assert.equal(caseTree.children[0].existingCount, 1);
  });

  it('tracks pause-aware SI MB/s disk scan speed across nested I/O meter scopes', () => {
    const target: RawMediaTarget = {
      kind: 'hex_buffer',
      bytes: new Uint8Array(1024),
      label: 'meter-test'
    };

    beginMediaIoMeter(target);
    beginMediaIoMeter(target); // nested scope (e.g. carving inside deleted scan)

    // Two 1,000,000-byte reads 5ms apart -> 2 MB over ~6ms window
    recordMediaIoSample(target, 1_000_000, 2, 1000);
    recordMediaIoSample(target, 1_000_000, 2, 1005);
    const snap1 = snapshotMediaIoStats(target, 1006);
    assert.equal(snap1.totalBytes, 2_000_000);
    assert.ok(snap1.speedMbSec > 200 && snap1.speedMbSec < 350, `Expected ~285 MB/s, got ${snap1.speedMbSec}`);

    // Simulate a 5000ms pause followed by two 500,000-byte reads 5ms apart (~200 MB/s post-resume)
    recordMediaIoSample(target, 500_000, 2.5, 6005);
    recordMediaIoSample(target, 500_000, 2.5, 6010);
    const snap2 = snapshotMediaIoStats(target, 6012);
    assert.equal(snap2.totalBytes, 3_000_000);
    assert.ok(snap2.speedMbSec >= 100 && snap2.speedMbSec <= 250, `Pause gap must not drag speed near zero, got ${snap2.speedMbSec}`);

    // Nested end preserves active meter until outer end
    endMediaIoMeter(target);
    assert.equal(snapshotMediaIoStats(target, 6012).totalBytes, 3_000_000);
    endMediaIoMeter(target);
    assert.equal(snapshotMediaIoStats(target, 6012).totalBytes, 0);
  });

  it('scales filesystem scan depth caps monotonically across standard, deep, and full presets', () => {
    const std = resolveScanDepthProfile('standard');
    const deep = resolveScanDepthProfile('deep');
    const full = resolveScanDepthProfile('full');

    assert.ok(std.maxMftRecordsCap < deep.maxMftRecordsCap);
    assert.ok(deep.maxMftRecordsCap < full.maxMftRecordsCap);
    assert.ok(std.maxDirQueueCap < deep.maxDirQueueCap);
    assert.ok(deep.maxDirQueueCap < full.maxDirQueueCap);
    assert.ok(std.ext4MaxGroups < deep.ext4MaxGroups);
    assert.ok(deep.ext4MaxGroups < full.ext4MaxGroups);
    assert.ok(std.usnBudgetBytes < deep.usnBudgetBytes);
    assert.ok(deep.usnBudgetBytes < full.usnBudgetBytes);
    assert.ok(std.carveMaxFiles < deep.carveMaxFiles);
    assert.ok(deep.carveMaxFiles < full.carveMaxFiles);
    assert.equal(full.carveMaxBytes, 0);
  });
});

