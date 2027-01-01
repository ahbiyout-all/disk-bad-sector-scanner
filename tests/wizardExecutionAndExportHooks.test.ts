import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { RecoveredFileArtifact } from '../src/utils/realRecoveryEngine';
import {
  buildWizardCompletionSummary,
  formatWizardElapsedTime,
  mergeExpandedFoldersForArtifacts,
  reconcileSelectedArtifactIdsOnCompletion,
  resolveWizardLbaScope
} from '../src/hooks/useWizardScanRunner';
import {
  buildCsvExportNotice,
  buildScanDocumentTargetSnapshot,
  resolveExportTargetArtifacts,
  resolveWizardEngineLabel
} from '../src/hooks/useWizardExportAndDocuments';
import { buildArtifactCsvFilename } from '../src/utils/wizardStep4Export';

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

describe('useWizardScanRunner Pure Helpers', () => {
  it('resolves bounded LBA scopes accurately across full_media, partition, and custom_lba modes', () => {
    const partitions = [
      { label: 'EFI', startLba: 2048, endLba: 204799 },
      { label: 'Primary Data', startLba: 204800, endLba: 4096000 }
    ];

    assert.deepEqual(
      resolveWizardLbaScope('full_media', partitions, 0, 100, 500),
      { resolvedLbaStart: undefined, resolvedLbaEnd: undefined }
    );

    assert.deepEqual(
      resolveWizardLbaScope('partition', partitions, 1, 0, 0),
      { resolvedLbaStart: 204800, resolvedLbaEnd: 4096000 }
    );

    assert.deepEqual(
      resolveWizardLbaScope('partition', partitions, 9, 0, 0),
      { resolvedLbaStart: undefined, resolvedLbaEnd: undefined }
    );

    assert.deepEqual(
      resolveWizardLbaScope('custom_lba', partitions, 0, -50, 5000),
      { resolvedLbaStart: 0, resolvedLbaEnd: 5000 }
    );

    // Inverted end LBA yields undefined upper bound
    assert.deepEqual(
      resolveWizardLbaScope('custom_lba', partitions, 0, 8000, 2000),
      { resolvedLbaStart: 8000, resolvedLbaEnd: undefined }
    );
  });

  it('merges root and top-level artifact folders into expandedFolders set', () => {
    const prev = new Set<string>(['\\Existing']);
    const artifacts = [
      makeArtifact({ id: 'a', path: '\\Photos\\2026\\img.jpg' }),
      makeArtifact({ id: 'b', path: '\\Work\\Reports\\q4.pdf' }),
      makeArtifact({ id: 'c', path: '\\root.txt' })
    ];

    const next = mergeExpandedFoldersForArtifacts(prev, artifacts);
    assert.ok(next.has('\\'));
    assert.ok(next.has('\\Existing'));
    assert.ok(next.has('\\Photos'));
    assert.ok(next.has('\\Work'));
    assert.equal(prev.has('\\Photos'), false);
  });

  it('reconciles selected artifact IDs preferring deleted/carved recovery targets over existing files', () => {
    const deleted = makeArtifact({ id: 'del-1', entryStatus: 'deleted' });
    const existing = makeArtifact({ id: 'ex-1', entryStatus: 'existing' });
    const carved = makeArtifact({ id: 'carve-1', entryStatus: 'carved' });

    // Initial non-streamed batch selects only recovery targets when available
    const initial = reconcileSelectedArtifactIdsOnCompletion(
      [deleted, existing, carved],
      new Set(),
      new Set()
    );
    assert.deepEqual([...initial], ['del-1', 'carve-1']);

    // If only existing files exist, falls back to selecting all
    const existingOnly = reconcileSelectedArtifactIdsOnCompletion(
      [existing],
      new Set(),
      new Set()
    );
    assert.deepEqual([...existingOnly], ['ex-1']);

    // Streamed reconciliation drops stale IDs and auto-selects newly arrived unseen targets
    const reconciled = reconcileSelectedArtifactIdsOnCompletion(
      [deleted, existing, carved],
      new Set(['del-1', 'ex-1']),
      new Set(['del-1', 'stale-id'])
    );
    assert.deepEqual([...reconciled], ['del-1', 'carve-1']);
  });

  it('builds completion summary with minimum 1s duration and formats elapsed time in EN/KO', () => {
    const summary = buildWizardCompletionSummary({
      scenarioTitle: 'Deleted Files',
      driveModel: 'NVMe SSD',
      totalScanned: 24,
      recoveredCount: 18,
      successRatePct: 75,
      totalBytes: 2048,
      durationSeconds: 0,
      recoveredItemList: []
    });

    assert.equal(summary.durationSeconds, 1);
    assert.equal(summary.totalBytesFormatted, '2.0 KB');
    assert.equal(summary.recoveredFilesCount, 18);

    assert.equal(formatWizardElapsedTime(0, true), '0s');
    assert.equal(formatWizardElapsedTime(42, true), '42s');
    assert.equal(formatWizardElapsedTime(125, true), '2m 5s');
    assert.equal(formatWizardElapsedTime(3665, true), '1h 1m 5s');

    assert.equal(formatWizardElapsedTime(0, false), '0초');
    assert.equal(formatWizardElapsedTime(42, false), '42초');
    assert.equal(formatWizardElapsedTime(125, false), '2분 5초');
    assert.equal(formatWizardElapsedTime(3665, false), '1시간 1분 5초');
  });
});

describe('useWizardExportAndDocuments Pure Helpers & CSV Wiring', () => {
  it('resolves export target subset, engine labels, target snapshots, and CSV notices cleanly', () => {
    const a1 = makeArtifact({ id: '1', name: 'one.jpg' });
    const a2 = makeArtifact({ id: '2', name: 'two.jpg' });
    const a3 = makeArtifact({ id: '3', name: 'three.jpg' });

    assert.deepEqual(
      resolveExportTargetArtifacts(new Set(), [a1, a2], [a1, a2, a3]).map(a => a.id),
      ['1', '2']
    );
    assert.deepEqual(
      resolveExportTargetArtifacts(new Set(['3']), [a1, a2], [a1, a2, a3]).map(a => a.id),
      ['3']
    );

    assert.equal(resolveWizardEngineLabel(null), 'Web Parity Engine (5.1.0)');
    assert.equal(resolveWizardEngineLabel(null, '5.1.0'), 'Web Parity Engine (5.1.0)');
    assert.equal(
      resolveWizardEngineLabel({
        nativeDllLoaded: true,
        dllPath: 'C:\\DiskSentinelDeepRecover.dll',
        version: '5.1.0',
        capabilityMask: 0x1ff,
        selfTestPassed: true,
        supportedSignatureCount: 24,
        selfTestCrc32: 0xcbf43926,
        backendMode: 'native-deep-recover-dll'
      }),
      'DiskSentinelDeepRecover.dll v5.1.0'
    );

    const snapshot = buildScanDocumentTargetSnapshot({
      targetMode: 'file',
      targetLabel: 'demo.img (8 MB)',
      localFile: { name: 'demo.img', size: 8388608 } as File,
      localSectorSize: 512
    });
    assert.equal(snapshot.targetMode, 'file');
    assert.equal(snapshot.localFileName, 'demo.img');
    assert.equal(snapshot.localSectorSize, 512);

    assert.equal(
      buildArtifactCsvFilename('deleted_files', 999),
      'DiskSentinel-Artifacts-deleted_files-999.csv'
    );
    assert.match(buildCsvExportNotice(true, 12, 'out.csv'), /Exported 12 artifact row\(s\) as CSV \(out\.csv\)/);
    assert.match(buildCsvExportNotice(false, 12, 'out.csv'), /12개 파일 목록을 CSV\(out\.csv\)/);
  });

  it('wires execution runner, export hook, Step 4 scenario banners, CSV export, and filter reset across components', () => {
    const wizardSrc = fs.readFileSync(
      path.join(root, 'src/components/UserRecoveryWizardModal.tsx'),
      'utf8'
    );
    const runnerSrc = fs.readFileSync(
      path.join(root, 'src/hooks/useWizardScanRunner.ts'),
      'utf8'
    );
    const exportSrc = fs.readFileSync(
      path.join(root, 'src/hooks/useWizardExportAndDocuments.ts'),
      'utf8'
    );
    const bannersSrc = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep4ScenarioBanners.tsx'),
      'utf8'
    );
    const toolbarSrc = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep4Toolbar.tsx'),
      'utf8'
    );
    const tableSrc = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep4ArtifactTable.tsx'),
      'utf8'
    );
    const simpleSrc = fs.readFileSync(
      path.join(root, 'src/components/SimpleExplorerFileView.tsx'),
      'utf8'
    );

    const wizardLines = wizardSrc.split(/\r?\n/).length;
    assert.ok(
      wizardLines < 2400,
      `Expected slimmed UserRecoveryWizardModal.tsx under 2400 lines (down from 4453 in v4.7.3), got ${wizardLines}`
    );

    for (const relPath of [
      'src/hooks/useWizardScanRunner.ts',
      'src/hooks/useWizardExportAndDocuments.ts',
      'src/components/recoveryWizard/WizardStep4ScenarioBanners.tsx'
    ]) {
      assert.ok(fs.existsSync(path.join(root, relPath)), `Missing extracted module ${relPath}`);
    }

    const workbenchSrc = fs.readFileSync(
      path.join(root, 'src/components/recoveryWizard/WizardStep4Workbench.tsx'),
      'utf8'
    );
    assert.match(wizardSrc, /useWizardScanRunner/);
    assert.match(wizardSrc, /useWizardExportAndDocuments/);
    assert.match(wizardSrc, /WizardStep4ScenarioBanners/);
    assert.match(wizardSrc, /WizardStep4ExecutionLog/);
    assert.match(wizardSrc, /onExportCsv=\{handleExportArtifactCsv\}/);
    assert.match(`${wizardSrc}\n${workbenchSrc}`, /resetAllResultFiltersOnDocLoad/);

    assert.match(runnerSrc, /handleRunWizard/);
    assert.match(runnerSrc, /handleEscalateScanDepth/);
    assert.match(runnerSrc, /handleProbeScopePartitions/);
    assert.match(runnerSrc, /handleBrowsePartitionFiles/);

    assert.match(exportSrc, /buildArtifactCsv/);
    assert.match(exportSrc, /buildArtifactCsvFilename/);
    assert.match(exportSrc, /handleExportArtifactCsv/);
    assert.match(exportSrc, /checkSameDriveOverwriteRisk/);
    assert.match(exportSrc, /checkRecoveryDestSafetyNative/);
    assert.match(exportSrc, /ramDiskWarning/);

    assert.match(bannersSrc, /PartitionRecoveryWorkbench/);
    assert.match(bannersSrc, /WizardStep4ExecutionLog/);

    assert.match(toolbarSrc, /onExportCsv/);
    assert.match(toolbarSrc, /onResetFilters/);
    assert.match(tableSrc, /onResetFilters/);
    assert.match(simpleSrc, /onExportCsv/);
  });
});
