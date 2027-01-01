import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { RecoveredFileArtifact } from '../src/utils/realRecoveryEngine';
import {
  buildArtifactCsv,
  buildRecoveredZipFilename,
  buildRecoveryManifestItem,
  buildRecoveryManifestJson,
  buildRecoveryReportFilename,
  buildScanDocumentFilename,
  computeAvailableExtensions,
  computeGradeSummaryCounts,
  filterAndSortRecoveryArtifacts,
  type RecoveryArtifactFilterState
} from '../src/utils/wizardStep4Export';
import {
  BAD_SECTOR_DEMO_DRIVE_ID,
  describeDemoFaultForLba,
  getDemoFaultSummary,
  getPrimaryDemoBadLba
} from '../src/utils/demoScanScenario';

const root = process.cwd();

function makeArtifact(overrides: Partial<RecoveredFileArtifact>): RecoveredFileArtifact {
  return {
    id: overrides.id ?? 'art-1',
    name: overrides.name ?? 'report.pdf',
    path: overrides.path ?? '\\Docs\\report.pdf',
    category: overrides.category ?? 'docs',
    extension: overrides.extension ?? 'pdf',
    sizeBytes: overrides.sizeBytes ?? 4096,
    sizeFormatted: overrides.sizeFormatted ?? '4 KB',
    startLba: overrides.startLba ?? 2048,
    offsetBytes: overrides.offsetBytes ?? (overrides.startLba ?? 2048) * 512,
    confidencePct: overrides.confidencePct ?? 95,
    status: overrides.status ?? 'Recoverable',
    sourceMethod: overrides.sourceMethod ?? 'MFT',
    extractPayload: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    ...overrides
  };
}

const DEFAULT_FILTERS: RecoveryArtifactFilterState = {
  triagePreset: 'all',
  entryStatusFilter: 'all',
  gradeFilter: 'all',
  hideNoiseArtifacts: false,
  sourceFilter: 'all',
  sizeFilter: 'all',
  customMinKb: '',
  customMaxKb: '',
  timeFilter: 'all',
  selectedFolderPath: '__ALL__',
  artifactCategoryFilter: 'all',
  artifactExtFilter: 'all',
  artifactCollisionFilter: 'all',
  artifactValidationFilter: 'all',
  sortField: 'grade',
  sortDir: 'desc'
};

describe('UserRecoveryWizardModal Step 4 Extraction', () => {
  it('extracts Step 4 progress banner, toolbar, folder tree, artifact table, and export utils', () => {
    const wizardSrc = fs.readFileSync(
      path.join(root, 'src/components/UserRecoveryWizardModal.tsx'),
      'utf8'
    );
    const exportHookSrc = fs.readFileSync(
      path.join(root, 'src/hooks/useWizardExportAndDocuments.ts'),
      'utf8'
    );
    const lineCount = wizardSrc.split(/\r?\n/).length;

    assert.ok(
      lineCount < 2400,
      `Expected UserRecoveryWizardModal.tsx under 2400 lines (down from 5753), got ${lineCount}`
    );

    const newModules = [
      'src/components/recoveryWizard/WizardStep4ProgressBanner.tsx',
      'src/components/recoveryWizard/WizardStep4Toolbar.tsx',
      'src/components/recoveryWizard/WizardStep4FolderTree.tsx',
      'src/components/recoveryWizard/WizardStep4ArtifactTable.tsx',
      'src/utils/wizardStep4Export.ts'
    ];
    for (const relPath of newModules) {
      assert.ok(fs.existsSync(path.join(root, relPath)), `Missing extracted module ${relPath}`);
    }

    const workbenchSrc = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep4Workbench.tsx'),
      'utf8'
    );
    assert.match(wizardSrc, /WizardStep4InitialProgress/);
    assert.match(wizardSrc, /WizardStep4UnifiedBanner/);
    assert.match(`${wizardSrc}\n${workbenchSrc}`, /WizardStep4Toolbar/);
    assert.match(`${wizardSrc}\n${workbenchSrc}`, /WizardStep4FolderTree/);
    assert.match(`${wizardSrc}\n${workbenchSrc}`, /WizardStep4ArtifactTable/);
    assert.match(wizardSrc, /filterAndSortRecoveryArtifacts/);
    assert.match(`${wizardSrc}\n${exportHookSrc}`, /buildRecoveryManifestJson/);
  });

  it('computes summary counts and extension distributions accurately', () => {
    const sample: RecoveredFileArtifact[] = [
      makeArtifact({
        id: '1',
        name: 'vacation.jpg',
        extension: 'jpg',
        category: 'photos',
        recoverabilityGrade: 'A',
        recoverabilityScore: 96,
        entryStatus: 'deleted',
        recycleBinRecovered: true
      }),
      makeArtifact({
        id: '2',
        name: 'budget.xlsx',
        extension: 'xlsx',
        category: 'docs',
        recoverabilityGrade: 'B',
        recoverabilityScore: 82,
        entryStatus: 'existing'
      }),
      makeArtifact({
        id: '3',
        name: 'corrupt.jpg',
        extension: 'jpg',
        category: 'photos',
        recoverabilityGrade: 'F',
        recoverabilityScore: 18,
        entryStatus: 'carved',
        collisionState: 'bad_sector_overlap'
      }),
      makeArtifact({
        id: '4',
        name: 'empty.tmp',
        extension: 'tmp',
        sizeBytes: 0,
        recoverabilityGrade: 'C',
        recoverabilityScore: 58
      })
    ];

    const summary = computeGradeSummaryCounts(sample);
    assert.equal(summary.total, 4);
    assert.equal(summary.safeCount, 2);
    assert.equal(summary.partialCount, 3);
    assert.equal(summary.recycleCount, 1);
    assert.equal(summary.existingCount, 1);
    assert.equal(summary.recoveryTargetCount, 3);
    assert.ok(summary.noiseCount >= 1);

    const exts = computeAvailableExtensions(sample);
    assert.equal(exts[0].ext, 'jpg');
    assert.equal(exts[0].count, 2);
  });

  it('filters by triage preset, folder hierarchy, size, time, and search matcher, and sorts deterministically', () => {
    const nowMs = Date.parse('2026-12-19T12:00:00.000Z');
    const items: RecoveredFileArtifact[] = [
      makeArtifact({
        id: 'a',
        name: 'alpha.pdf',
        path: '\\Work\\alpha.pdf',
        sizeBytes: 2048,
        recoverabilityGrade: 'A',
        recoverabilityScore: 92,
        entryStatus: 'existing',
        deletedTimestampIso: '2026-12-19T08:00:00.000Z'
      }),
      makeArtifact({
        id: 'b',
        name: 'beta.pdf',
        path: '\\Work\\Sub\\beta.pdf',
        sizeBytes: 512000,
        recoverabilityGrade: 'A',
        recoverabilityScore: 92,
        entryStatus: 'deleted',
        deletedTimestampIso: '2026-12-10T08:00:00.000Z'
      }),
      makeArtifact({
        id: 'c',
        name: 'gamma.bin',
        path: '\\Other\\gamma.bin',
        extension: 'bin',
        sizeBytes: 20 * 1024 * 1024,
        recoverabilityGrade: 'F',
        recoverabilityScore: 15,
        entryStatus: 'carved',
        collisionState: 'carved_unallocated'
      })
    ];

    // On grade tie (92 vs 92), recovery target ('b') sorts ahead of existing ('a')
    const workSafe = filterAndSortRecoveryArtifacts(
      items,
      { ...DEFAULT_FILTERS, triagePreset: 'safe', selectedFolderPath: '\\Work' },
      null,
      nowMs
    );
    assert.deepEqual(workSafe.map(i => i.id), ['b', 'a']);

    const recentOnly = filterAndSortRecoveryArtifacts(
      items,
      { ...DEFAULT_FILTERS, timeFilter: '24h' },
      null,
      nowMs
    );
    assert.deepEqual(recentOnly.map(i => i.id), ['a']);

    const bigCarved = filterAndSortRecoveryArtifacts(
      items,
      { ...DEFAULT_FILTERS, sizeFilter: 'gt_10m', sourceFilter: 'carved' },
      value => value.toLowerCase().includes('gamma'),
      nowMs
    );
    assert.deepEqual(bigCarved.map(i => i.id), ['c']);
  });

  it('builds manifest items, JSON payload, RFC-4180 CSV with BOM, and deterministic export filenames', () => {
    const art = makeArtifact({
      name: 'note, "final".txt',
      path: '\\Docs\\note, "final".txt',
      extension: 'txt',
      startLba: 10752,
      recoverabilityGrade: 'B',
      recoverabilityScore: 84
    });

    const manifestItem = buildRecoveryManifestItem(art, 'Docs/note.txt', 128, 0x0a1b2c3d);
    assert.equal(manifestItem.crc32Hex, '0x0A1B2C3D');
    assert.equal(manifestItem.startLba, 10752);

    const json = buildRecoveryManifestJson({
      engineLabel: 'Web Parity Engine (5.1.0)',
      scenario: 'deleted_files',
      preserveFolderStructure: true,
      totalRetries: 2,
      totalZeroPaddedSectors: 1,
      generatedAt: '2026-12-19T00:00:00.000Z',
      files: [manifestItem]
    });
    const parsed = JSON.parse(json) as Record<string, unknown>;
    assert.equal(parsed.totalFiles, 1);
    assert.equal(parsed.totalRetries, 2);
    assert.equal(parsed.totalZeroPaddedSectors, 1);

    const csv = buildArtifactCsv([art]);
    assert.ok(csv.startsWith('\uFEFFName,Path,'));
    assert.ok(csv.includes('"note, ""final"".txt"'));

    assert.equal(
      buildRecoveredZipFilename('deleted_files', 123),
      'DiskSentinel-Recovered-deleted_files-123.zip'
    );
    assert.equal(
      buildScanDocumentFilename('formatted_drive', 456),
      'DiskSentinel-Scan-formatted_drive-456.dsscan.json'
    );
    assert.equal(
      buildRecoveryReportFilename('lost_partition', 789),
      'DiskSentinel-Recovery-lost_partition-789.json'
    );
  });
});

describe('Demo Bad Sectors Linked to LBA Trace & Report Preview', () => {
  it('provides strictly isolated fault descriptions and summary helpers for the demo volume only', () => {
    const primaryBad = getPrimaryDemoBadLba();
    assert.equal(primaryBad, 10752);

    assert.equal(describeDemoFaultForLba(BAD_SECTOR_DEMO_DRIVE_ID, 10752)?.status, 'bad');
    assert.equal(describeDemoFaultForLba(BAD_SECTOR_DEMO_DRIVE_ID, 3100)?.status, 'slow');
    assert.equal(describeDemoFaultForLba(BAD_SECTOR_DEMO_DRIVE_ID, 100), null);
    assert.equal(describeDemoFaultForLba(BAD_SECTOR_DEMO_DRIVE_ID, Number.NaN), null);
    assert.equal(describeDemoFaultForLba('drive-tauri-physical-0', 10752), null);
    assert.equal(describeDemoFaultForLba('drive-browser-image-opfs-diagnostic-8mb', 10752), null);

    const summary = getDemoFaultSummary(BAD_SECTOR_DEMO_DRIVE_ID);
    assert.ok(summary !== null);
    assert.equal(summary.primaryBadLba, 10752);
    assert.equal(summary.zones.length, 4);
    assert.match(summary.disclaimerEn, /simulated/i);

    assert.equal(getDemoFaultSummary('drive-tauri-physical-0'), null);
    assert.equal(getDemoFaultSummary('drive-browser-image-opfs-diagnostic-8mb'), null);
    assert.equal(getDemoFaultSummary(null), null);
  });

  it('wires demo LBA trace and report preview across BrowserSimulatorStrip, LbaFileTracerModal, ScanCompletionSummaryModal, ReportModal, and App.tsx', () => {
    const stripSrc = fs.readFileSync(path.join(root, 'src/components/BrowserSimulatorStrip.tsx'), 'utf8');
    const tracerSrc = fs.readFileSync(path.join(root, 'src/components/LbaFileTracerModal.tsx'), 'utf8');
    const summarySrc = fs.readFileSync(path.join(root, 'src/components/ScanCompletionSummaryModal.tsx'), 'utf8');
    const reportSrc = fs.readFileSync(path.join(root, 'src/components/ReportModal.tsx'), 'utf8');
    const workbenchSrc = fs.readFileSync(path.join(root, 'src/components/RecoveryWorkbench.tsx'), 'utf8');
    const modalsSrc = fs.readFileSync(path.join(root, 'src/components/AppModals.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

    assert.match(stripSrc, /onTraceDemoBadLba/);
    assert.match(stripSrc, /onPreviewDemoReport/);
    assert.match(stripSrc, /getPrimaryDemoBadLba/);

    assert.match(tracerSrc, /describeDemoFaultForLba/);
    assert.match(tracerSrc, /getDemoFaultSummary/);
    assert.match(tracerSrc, /onOpenReportPreview/);

    assert.match(summarySrc, /getDemoFaultSummary/);
    assert.match(summarySrc, /onTraceBadLba/);

    assert.match(reportSrc, /getDemoFaultSummary/);
    assert.match(workbenchSrc, /onOpenReportPreview/);
    assert.match(modalsSrc, /onTraceBadLbaFromSummary/);

    assert.match(appSrc, /onTraceDemoBadLba=/);
    assert.match(appSrc, /onPreviewDemoReport=/);
    assert.match(appSrc, /onOpenReportPreview=/);
    assert.match(appSrc, /onTraceBadLbaFromSummary=/);
  });
});
