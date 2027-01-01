import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  evaluatePartitionRecoveryPlaybook,
  evaluateSectorRemapPlaybook,
  summarizeBadSectorRanges
} from '../src/utils/wizardSafetyPlaybooks';
import { WizardSafetyGuidePanel } from '../src/components/recoveryWizard/WizardSafetyGuidePanel';
import { WizardStep1Scenario } from '../src/components/recoveryWizard/WizardStep1Scenario';
import { WizardStep4ScenarioBanners } from '../src/components/recoveryWizard/WizardStep4ScenarioBanners';
import { resolveScanDepthProfile } from '../src/utils/realRecoveryEngine';

describe('Recovery Wizard Safety Playbooks', () => {
  it('summarizes bad-sector ranges cleanly without mutating or crashing on invalid bounds', () => {
    assert.deepEqual(summarizeBadSectorRanges([]), {
      rangeCount: 0,
      totalSectors: 0,
      firstStartLba: null,
      lastEndLba: null
    });

    const summary = summarizeBadSectorRanges([
      { startLba: 2048, endLba: 2175 },
      { startLba: 10500, endLba: 10245 } // inverted input normalized safely
    ]);
    assert.equal(summary.rangeCount, 2);
    assert.equal(summary.totalSectors, 128 + 256);
    assert.equal(summary.firstStartLba, 2048);
    assert.equal(summary.lastEndLba, 10500);
  });

  it('evaluates safe sector remapping steps and raises warning when unlocked before cloning', () => {
    const lockedWithBad = evaluateSectorRemapPlaybook({
      badSectorRanges: [{ startLba: 10752, endLba: 11263 }],
      readOnlyLocked: true
    });
    assert.equal(lockedWithBad.totalSteps, 5);
    assert.equal(lockedWithBad.completedCount, 1);
    assert.equal(lockedWithBad.steps[0].status, 'done');
    assert.equal(lockedWithBad.steps[1].status, 'active');
    assert.equal(lockedWithBad.hasBlockingWarning, false);

    const unlockedNoClone = evaluateSectorRemapPlaybook({
      badSectorRanges: [{ startLba: 10752, endLba: 11263 }],
      readOnlyLocked: false
    });
    assert.equal(unlockedNoClone.hasBlockingWarning, true);
    assert.ok(unlockedNoClone.blockingMessageEn);
    assert.equal(unlockedNoClone.steps[3].status, 'warning');

    const clonedAndVerified = evaluateSectorRemapPlaybook({
      badSectorRanges: [{ startLba: 10752, endLba: 11263 }],
      readOnlyLocked: false,
      checkedStepIds: new Set(['remap_clone', 'remap_verify'])
    });
    assert.equal(clonedAndVerified.hasBlockingWarning, false);
    assert.equal(clonedAndVerified.completedCount, 3);
    assert.equal(clonedAndVerified.progressPct, 60);
    assert.equal(clonedAndVerified.steps[3].status, 'active');
  });

  it('evaluates safe partition recovery steps across overlap conflict, backup, and rollback states', () => {
    const preScan = evaluatePartitionRecoveryPlaybook({
      readOnlyLocked: true,
      canPatchImage: false,
      hasScannedPartitions: false,
      candidateCount: 0,
      selectedCount: 0,
      hasOverlapConflict: false,
      backupConfirmed: false,
      diffAckChecked: false,
      hasSessionRollback: false
    });
    assert.equal(preScan.completedCount, 0);
    assert.equal(preScan.steps[0].status, 'active');

    const overlap = evaluatePartitionRecoveryPlaybook({
      readOnlyLocked: true,
      canPatchImage: true,
      hasScannedPartitions: true,
      candidateCount: 3,
      selectedCount: 2,
      hasOverlapConflict: true,
      backupConfirmed: false,
      diffAckChecked: false,
      hasSessionRollback: false
    });
    assert.equal(overlap.hasBlockingWarning, true);
    assert.equal(overlap.steps[1].status, 'warning');

    const readyToRollback = evaluatePartitionRecoveryPlaybook({
      readOnlyLocked: false,
      canPatchImage: true,
      hasScannedPartitions: true,
      candidateCount: 2,
      selectedCount: 2,
      hasOverlapConflict: false,
      backupConfirmed: true,
      diffAckChecked: true,
      hasSessionRollback: true,
      checkedStepIds: new Set(['part_preview'])
    });
    assert.equal(readyToRollback.hasBlockingWarning, false);
    assert.equal(readyToRollback.completedCount, 5);
    assert.equal(readyToRollback.progressPct, 100);
  });

  it('SSR-renders WizardSafetyGuidePanel, WizardStep1Scenario, and Step 4 partition guidance cleanly', () => {
    const remapHtml = renderToStaticMarkup(
      React.createElement(WizardSafetyGuidePanel, {
        en: true,
        initialTrack: 'sector_remap',
        badSectorRanges: [{ startLba: 500, endLba: 627 }],
        readOnlyLocked: false,
        onUnlockReadOnly: () => {},
        onOpenWorkbenchTool: () => {}
      })
    );
    assert.match(remapHtml, /Safe Sector Remapping &amp; Zero-Fill Checklist/);
    assert.match(remapHtml, /Safety Action Recommended/);
    assert.match(remapHtml, /Open ddrescue Cloner/);
    assert.match(remapHtml, /Open Sector Repair/);

    const step1HtmlKo = renderToStaticMarkup(
      React.createElement(WizardStep1Scenario, {
        en: false,
        wizardUiMode: 'expert',
        activeScenario: 'lost_partition',
        onSelectScenario: () => {},
        onSwitchUiMode: () => {},
        onOpenScanDocument: () => {},
        onOpenWorkbenchTool: () => {},
        badSectorRanges: [],
        readOnlyLocked: true
      })
    );
    assert.match(step1HtmlKo, /안전한 파티션 테이블 복구 단계별 가이드/);
    assert.match(step1HtmlKo, /쓰기 리맵 시도 \(HDD 전용·실험적\)/);

    const step4Html = renderToStaticMarkup(
      React.createElement(WizardStep4ScenarioBanners, {
        en: true,
        isExecuting: false,
        wizardUiMode: 'expert',
        resultSummary: {
          type: 'lost_partition',
          result: {
            scheme: 'GPT',
            mbrSignatureValid: true,
            primaryGptHeaderPresent: true,
            backupGptVerified: true,
            totalMediaSectors: 16384,
            sectorSize: 512,
            partitions: [
              {
                id: 'p1',
                index: 1,
                scheme: 'GPT',
                typeName: 'Basic Data',
                filesystem: 'NTFS',
                startLba: 2048,
                endLba: 10000,
                sectorCount: 7953,
                sizeBytes: 7953 * 512,
                sizeFormatted: '3.9 MiB',
                bootable: false,
                grade: 'A',
                confidenceScore: 95,
                source: 'primary_gpt'
              },
              {
                id: 'p2',
                index: 2,
                scheme: 'GPT',
                typeName: 'Basic Data',
                filesystem: 'exFAT',
                startLba: 8000,
                endLba: 14000,
                sectorCount: 6001,
                sizeBytes: 6001 * 512,
                sizeFormatted: '2.9 MiB',
                bootable: false,
                grade: 'C',
                confidenceScore: 70,
                source: 'vbr_scan',
                hasOverlapConflict: true
              }
            ] as any,
            scannedBytes: 16384 * 512,
            diagnosticNote: 'Found overlapping candidates'
          } as any
        },
        scanContinuationState: null,
        loadedScanDocMeta: null,
        activeDepthProfile: resolveScanDepthProfile('standard'),
        onEscalateScanDepth: () => {},
        isExportingSelection: false,
        exportProgress: null,
        onCancelExport: () => {},
        exportNotice: null,
        lastDamageAuditText: null,
        patchedImageOutcome: null,
        savedPartitionWorkbench: null,
        onReturnToPartitionWorkbench: () => {},
        hasBaseMediaTarget: true,
        onOpenUnlockModal: () => {},
        canPatchImage: true,
        readOnlyLocked: true,
        selectedPartitionIds: new Set(['p1', 'p2']),
        onTogglePartitionSelection: () => {},
        onSelectOptimalNonOverlappingPartitions: () => {},
        onSelectAllPartitions: () => {},
        patchTargetScheme: 'GPT',
        onChangePatchTargetScheme: () => {},
        activePartitionPatchPlan: null,
        partitionBackupConfirmed: false,
        partitionDiffAckChecked: false,
        onToggleDiffAck: () => {},
        onDownloadPartitionBackupSnapshot: () => {},
        onApplyVerifiedPartitionPatch: () => {},
        onRollbackPatchedPartitionTable: () => {},
        hasSessionRollback: false,
        isApplyingPartitionPatch: false,
        onBrowsePartitionFiles: () => {},
        wipeTargetLba: 0,
        onApplySanitizePatchNow: () => {},
        badSectorRanges: [{ startLba: 500, endLba: 505 }],
        onOpenWorkbenchTool: () => {}
      })
    );
    assert.match(step4Html, /Safe Partition Table Recovery Guide/);
    assert.match(step4Html, /LBA overlap conflict detected/);
    assert.match(step4Html, /Save Backup/);
  });
});
