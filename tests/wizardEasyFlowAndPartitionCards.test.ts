import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WizardStepIndicator } from '../src/components/recoveryWizard/WizardStepIndicator';
import { WizardStep1Scenario } from '../src/components/recoveryWizard/WizardStep1Scenario';
import { WizardStep2Target } from '../src/components/recoveryWizard/WizardStep2Target';
import { WizardFooterNav } from '../src/components/recoveryWizard/WizardFooterNav';
import { WizardPartitionCards } from '../src/components/recoveryWizard/WizardPartitionCards';
import { SimpleExplorerFileView } from '../src/components/SimpleExplorerFileView';
import { getPlainRecoverabilityVerdict } from '../src/utils/recoveryDisplayLabels';
import { computePartitionTabsForArtifacts } from '../src/utils/wizardStep4Export';
import type { RecoveredFileArtifact } from '../src/utils/realRecoveryEngine';
import type { FolderTreeNode } from '../src/utils/wizardExportHelpers';

function makeArtifact(overrides: Partial<RecoveredFileArtifact>): RecoveredFileArtifact {
  return {
    id: overrides.id ?? 'art-1',
    name: overrides.name ?? 'holiday_pic.jpg',
    path: overrides.path ?? '\\Photos\\holiday_pic.jpg',
    extension: overrides.extension ?? 'jpg',
    category: overrides.category ?? 'photos',
    sizeBytes: overrides.sizeBytes ?? 128000,
    sizeFormatted: overrides.sizeFormatted ?? '125 KB',
    offsetBytes: (overrides.startLba ?? 4096) * 512,
    startLba: overrides.startLba ?? 4096,
    confidencePct: overrides.confidencePct ?? 95,
    status: overrides.status ?? 'Recoverable',
    sourceMethod: overrides.sourceMethod ?? 'NTFS MFT',
    entryStatus: overrides.entryStatus ?? 'deleted',
    recoverabilityGrade: overrides.recoverabilityGrade ?? 'A',
    collisionState: overrides.collisionState ?? 'intact',
    extractPayload: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    ...overrides
  };
}

describe('Redesigned Recovery Wizard Easy Mode & Step 4 Partition Cards', () => {
  it('renders fast 3-step indicator in Easy Mode and preserves 4-step indicator in Expert Mode', () => {
    const easyHtmlEn = renderToStaticMarkup(
      React.createElement(WizardStepIndicator, {
        en: true,
        step: 2,
        wizardUiMode: 'easy',
        isExecuting: false,
        canProceedFromStep2: true,
        hasPreservedResults: false,
        recoveredCount: 0,
        onSelectStep: () => {}
      })
    );
    assert.match(easyHtmlEn, /grid-cols-3/);
    assert.match(easyHtmlEn, /1\. What Happened\?/);
    assert.match(easyHtmlEn, /2\. Choose Drive \/ Image/);
    assert.match(easyHtmlEn, /3\. Preview &amp; Save/);
    assert.doesNotMatch(easyHtmlEn, /Options/);

    const easyHtmlKo = renderToStaticMarkup(
      React.createElement(WizardStepIndicator, {
        en: false,
        step: 1,
        wizardUiMode: 'easy',
        isExecuting: false,
        canProceedFromStep2: false,
        hasPreservedResults: false,
        recoveredCount: 0,
        onSelectStep: () => {}
      })
    );
    assert.match(easyHtmlKo, /1\. 어떤 상황인가요\?/);
    assert.match(easyHtmlKo, /2\. 드라이브 · 이미지 선택/);
    assert.match(easyHtmlKo, /3\. 미리보기 · 저장/);

    const expertHtml = renderToStaticMarkup(
      React.createElement(WizardStepIndicator, {
        en: true,
        step: 2,
        wizardUiMode: 'expert',
        isExecuting: false,
        canProceedFromStep2: true,
        hasPreservedResults: false,
        recoveredCount: 0,
        onSelectStep: () => {}
      })
    );
    assert.match(expertHtml, /grid-cols-4/);
    assert.match(expertHtml, /3\. Options/);
    assert.match(expertHtml, /4\. Results &amp; Save/);
  });

  it('renders everyday Step 1 problem statements, Step 2 auto-default hint, and Start Safe Scan footer CTA', () => {
    const step1Easy = renderToStaticMarkup(
      React.createElement(WizardStep1Scenario, {
        en: true,
        wizardUiMode: 'easy',
        activeScenario: 'deleted_files',
        onSelectScenario: () => {},
        onSwitchUiMode: () => {},
        onOpenScanDocument: () => {}
      })
    );
    assert.match(step1Easy, /I accidentally deleted files/);
    assert.match(step1Easy, /Drive was formatted or erased/);
    assert.match(step1Easy, /Drive disappeared or asks to format/);

    const step2Easy = renderToStaticMarkup(
      React.createElement(WizardStep2Target, {
        en: false,
        wizardUiMode: 'easy',
        drives: [],
        targetMode: 'file',
        onChangeTargetMode: () => {},
        targetDriveId: '',
        onChangeTargetDriveId: () => {},
        localFile: { name: 'usb_backup.img', size: 8 * 1024 * 1024 } as File,
        onSetLocalFile: () => {},
        localSectorSize: 512,
        onChangeLocalSectorSize: () => {},
        isDraggingFile: false,
        onChangeDraggingFile: () => {},
        fileInputRef: { current: null },
        onFileChosen: () => {},
        hasBaseMediaTarget: true,
        unlockedOverlays: [],
        onOpenUnlockModal: () => {},
        depthRecommendationSummary: '최적 깊이 권장 · 약 5초 소요',
        onOpenAdvancedOptions: () => {}
      })
    );
    assert.match(step2Easy, /안전 스캔 설정이 자동으로 준비/);
    assert.match(step2Easy, /세부 옵션 직접 조정/);

    const footerEasyStep2En = renderToStaticMarkup(
      React.createElement(WizardFooterNav, {
        en: true,
        step: 2,
        wizardUiMode: 'easy',
        isExecuting: false,
        isPaused: false,
        isExportingSelection: false,
        hasPreservedResults: false,
        canProceedFromStep2: true,
        activeScenario: 'deleted_files',
        onPrevStep: () => {},
        onNextStep: () => {},
        onStartEasyScan: () => {},
        onCustomizeOptions: () => {},
        onViewResults: () => {},
        onRunWizard: () => {},
        onTogglePauseScan: () => {},
        onCancelWizard: () => {},
        onResetWizard: () => {},
        onClose: () => {}
      })
    );
    assert.match(footerEasyStep2En, /Start Safe Scan/);
    assert.match(footerEasyStep2En, /Options/);
  });

  it('produces plain-language recoverability verdicts with context-aware short reasons in EN and KO', () => {
    const healthy = getPlainRecoverabilityVerdict(makeArtifact({ recoverabilityGrade: 'A' }), true);
    assert.equal(healthy.shortLabel, 'Ready to open');
    assert.equal(healthy.canAttemptRepair, false);

    const badSector = getPlainRecoverabilityVerdict(
      makeArtifact({
        recoverabilityGrade: 'C',
        collisionState: 'bad_sector_overlap'
      }),
      true
    );
    assert.equal(badSector.shortLabel, 'May be damaged');
    assert.match(badSector.shortReason, /damaged disk area/i);

    const truncated_footerJpg = getPlainRecoverabilityVerdict(
      makeArtifact({
        extension: 'jpg',
        recoverabilityGrade: 'C',
        validationState: 'truncated_footer'
      }),
      false
    );
    assert.equal(truncated_footerJpg.shortLabel, '일부 손상 주의');
    assert.match(truncated_footerJpg.shortReason, /자동 수복 가능/);
    assert.equal(truncated_footerJpg.canAttemptRepair, true);

    const zeroByte = getPlainRecoverabilityVerdict(
      makeArtifact({ sizeBytes: 0, recoverabilityGrade: 'A' }),
      true
    );
    assert.equal(zeroByte.shortLabel, 'Unlikely to open');
    assert.match(zeroByte.shortReason, /Empty file \(0 B\)/);
  });

  it('computes partition file + safe counts and renders one-click partition cards + plain preview verdict', () => {
    const a1 = makeArtifact({
      id: 'p1-a',
      name: 'vacation.jpg',
      partitionIndex: 1,
      partitionStartLba: 2048,
      partitionLabel: 'P1 NTFS',
      recoverabilityGrade: 'A',
      validationState: 'truncated_footer'
    });
    const a2 = makeArtifact({
      id: 'p2-a',
      name: 'tax_2026.pdf',
      extension: 'pdf',
      category: 'docs',
      partitionIndex: 2,
      partitionStartLba: 204800,
      partitionLabel: 'P2 exFAT',
      recoverabilityGrade: 'C',
      collisionState: 'partial_collision'
    });
    const carved = makeArtifact({
      id: 'carved-1',
      name: 'clip.mp4',
      extension: 'mp4',
      category: 'videos',
      entryStatus: 'carved',
      collisionState: 'carved_unallocated',
      recoverabilityGrade: 'B'
    });

    const tabs = computePartitionTabsForArtifacts([a1, a2, carved], {
      type: 'deleted_files',
      files: [a1, a2, carved],
      scannedCount: 3,
      detectedPartitions: [
        {
          index: 1,
          startLba: 2048,
          endLba: 204799,
          filesystem: 'NTFS',
          label: 'Windows C',
          scheme: 'GPT',
          sizeFormatted: '100 GB'
        },
        {
          index: 2,
          startLba: 204800,
          endLba: 409600,
          filesystem: 'exFAT',
          label: 'Backup USB',
          scheme: 'GPT',
          sizeFormatted: '200 GB'
        }
      ]
    });

    assert.equal(tabs.length, 2);
    assert.equal(tabs[0].count, 1);
    assert.equal(tabs[0].safeCount, 1);
    assert.equal(tabs[1].count, 1);
    assert.equal(tabs[1].safeCount, 0);

    const cardsHtml = renderToStaticMarkup(
      React.createElement(WizardPartitionCards, {
        en: true,
        partitionTabs: tabs,
        totalFilesCount: 3,
        totalSafeCount: 2,
        unassignedCarvedCount: 1,
        partitionFilter: 'all',
        onChangePartitionFilter: () => {},
        easyMode: true
      })
    );
    assert.match(cardsHtml, /All Areas/);
    assert.match(cardsHtml, /Windows C/);
    assert.match(cardsHtml, /Windows \(NTFS\)/);
    assert.match(cardsHtml, /100 GB/);
    assert.match(cardsHtml, /Backup USB/);
    assert.match(cardsHtml, /Other Found/);

    const folderTree: FolderTreeNode = {
      path: '\\',
      name: '\\',
      depth: 0,
      isSpecial: false,
      directCount: 3,
      directRecoveryCount: 3,
      directExistingCount: 0,
      totalCount: 3,
      recoveryTargetCount: 3,
      existingCount: 0,
      conflictCount: 0,
      children: []
    };

    const explorerHtml = renderToStaticMarkup(
      React.createElement(SimpleExplorerFileView, {
        en: true,
        datasetResetKey: 'test-1',
        workbenchPaneHeightPx: 460,
        gradedArtifacts: [a1, a2, carved],
        filteredArtifacts: [a1, a2, carved],
        visibleRowLimit: 200,
        onShowMoreRows: () => {},
        folderTree,
        selectedFolderPath: '__ALL__',
        onSelectFolderPath: () => {},
        expandedFolders: new Set(['\\']),
        onToggleExpandFolder: () => {},
        showFolderTree: true,
        onToggleShowFolderTree: () => {},
        selectedArtifactIds: new Set(['p1-a']),
        onSetSelectedArtifactIds: () => {},
        entryStatusFilter: 'all',
        onChangeEntryStatusFilter: () => {},
        artifactCategoryFilter: 'all',
        onChangeCategoryFilter: () => {},
        artifactSearchQuery: '',
        onChangeSearchQuery: () => {},
        sortField: 'grade',
        sortDir: 'desc',
        onChangeSort: () => {},
        onSelectSafeOnly: () => {},
        onResetFilters: () => {},
        gradeSummaryCounts: {
          total: 3,
          safeCount: 2,
          existingCount: 0,
          recoveryTargetCount: 3
        },
        preserveFolderStructure: true,
        onChangePreserveFolderStructure: () => {},
        isExportingSelection: false,
        onSaveSelectedToFolder: () => {},
        onDownloadSelectedZip: () => {},
        onPreviewArtifact: () => {},
        onDownloadArtifact: () => {},
        previewArtifact: a1,
        isLoadingPreview: false,
        previewBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
        previewTruncatedHint: false,
        previewImageUrl: null,
        previewMediaUrl: null,
        previewCrc32: '0x12345678',
        previewValidation: { state: 'truncated_footer', note: 'Missing JPEG EOI' },
        previewDerived: null,
        previewMode: 'auto',
        onChangePreviewMode: () => {},
        partitionTabs: tabs,
        totalSafeCount: 2,
        unassignedCarvedCount: 1,
        partitionFilter: 'all',
        onChangePartitionFilter: () => {},
        showPartitionBadge: true
      })
    );
    assert.match(explorerHtml, /Ready to open/);
    assert.match(explorerHtml, /Select Ready-to-Open \(2\)/);
    assert.match(explorerHtml, /Repair &amp; Save/);
    assert.match(explorerHtml, /File ending missing \(auto-repairable\)/);
  });
});
