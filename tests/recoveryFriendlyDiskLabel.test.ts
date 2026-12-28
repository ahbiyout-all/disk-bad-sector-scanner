import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatFriendlyDiskLabel } from '../src/utils/recoveryDisplayLabels';
import { buildArtifactCsv } from '../src/utils/wizardStep4Export';
import type { RecoveredFileArtifact } from '../src/utils/realRecoveryEngine';
import { WizardStep4FolderTree } from '../src/components/recoveryWizard/WizardStep4FolderTree';
import { WizardStep4Toolbar } from '../src/components/recoveryWizard/WizardStep4Toolbar';
import type { FolderTreeNode } from '../src/utils/wizardExportHelpers';

function makeSampleArtifact(): RecoveredFileArtifact {
  return {
    id: 'art-1',
    name: 'family_photo.jpg',
    path: '\\Users\\Owner\\Pictures\\family_photo.jpg',
    extension: 'jpg',
    category: 'photos',
    sizeBytes: 245760,
    sizeFormatted: '240 KB',
    offsetBytes: 4096 * 512,
    startLba: 4096,
    confidencePct: 96,
    status: 'Good',
    sourceMethod: 'NTFS MFT',
    entryStatus: 'deleted',
    recoverabilityGrade: 'A',
    collisionState: 'intact',
    extractPayload: async () => new Uint8Array(0)
  };
}

describe('Friendly Disk Label for Deleted-File Recovery Results', () => {
  it('formats a mounted internal drive with letter, model, compact capacity, and technical tooltip detail', () => {
    const label = formatFriendlyDiskLabel({
      drive: {
        id: 'disk-1',
        name: 'PhysicalDrive1',
        model: 'Samsung SSD 980 PRO',
        mountPoint: 'D:\\',
        capacityGb: 931,
        fileSystem: 'NTFS',
        isExternal: false,
        type: 'NVMe',
        hardwareSpecs: {
          devicePhysicalPath: '\\\\.\\PhysicalDrive1'
        } as any
      },
      en: false
    });

    assert.ok(label);
    assert.equal(label.displayName, 'D: · Samsung SSD 980 PRO (931GB)');
    assert.equal(label.shortBadge, 'D:');
    assert.equal(label.isImage, false);
    assert.match(label.detail, /NTFS/);
    assert.match(label.detail, /\\\\\.\\PhysicalDrive1/);
    assert.match(label.detail, /내장/);
  });

  it('formats external USB and SD drives without drive letters using media prefixes', () => {
    const usb = formatFriendlyDiskLabel({
      drive: {
        id: 'usb-1',
        name: 'SanDisk Ultra',
        model: 'SanDisk Ultra USB 3.0',
        mountPoint: '',
        capacityGb: 128,
        fileSystem: 'exFAT',
        isExternal: true,
        type: 'HDD'
      },
      en: false
    });
    assert.ok(usb);
    assert.equal(usb.shortBadge, 'USB');
    assert.equal(usb.displayName, 'USB · SanDisk Ultra USB 3.0 (128GB)');

    const sd = formatFriendlyDiskLabel({
      drive: {
        id: 'sd-1',
        name: 'Card',
        model: 'Sony Tough SDXC',
        mountPoint: '',
        capacityGb: 64,
        fileSystem: 'exFAT',
        isExternal: true,
        type: 'SD_CARD'
      },
      en: true
    });
    assert.ok(sd);
    assert.equal(sd.shortBadge, 'SD');
    assert.equal(sd.displayName, 'SD · Sony Tough SDXC (64GB)');
  });

  it('formats local disk image files and sets localized IMG badge', () => {
    const ko = formatFriendlyDiskLabel({
      localFile: { name: 'backup_usb.img', size: 1024 * 1024 * 50 },
      en: false
    });
    assert.ok(ko);
    assert.equal(ko.isImage, true);
    assert.equal(ko.shortBadge, '이미지');
    assert.match(ko.displayName, /^backup_usb\.img \(/);

    const en = formatFriendlyDiskLabel({
      localFile: { name: 'backup_usb.img', size: 1024 * 1024 * 50 },
      en: true
    });
    assert.ok(en);
    assert.equal(en.shortBadge, 'IMG');
  });

  it('parses offline .dsscan.json fallback labels without leaking raw device paths into headline', () => {
    const fromPhys = formatFriendlyDiskLabel({
      fallbackLabel: 'WD Blue 2TB (\\\\.\\PhysicalDrive2)',
      en: false
    });
    assert.ok(fromPhys);
    assert.equal(fromPhys.displayName, 'WD Blue 2TB');
    assert.equal(fromPhys.shortBadge, '디스크');
    assert.equal(fromPhys.detail, 'WD Blue 2TB · \\\\.\\PhysicalDrive2');

    const fromLetter = formatFriendlyDiskLabel({
      fallbackLabel: 'Crucial MX500 (E:\\)',
      en: true
    });
    assert.ok(fromLetter);
    assert.equal(fromLetter.displayName, 'E: · Crucial MX500');
    assert.equal(fromLetter.shortBadge, 'E:');
    assert.equal(fromLetter.detail, 'Crucial MX500 · E:\\');

    assert.equal(formatFriendlyDiskLabel({ en: false }), null);

    const keepsCapacityHint = formatFriendlyDiskLabel({
      fallbackLabel: 'Samsung T7 Shield (2TB)',
      en: false
    });
    assert.ok(keepsCapacityHint);
    assert.equal(keepsCapacityHint.displayName, 'Samsung T7 Shield (2TB)');
  });

  it('deduplicates drive letters and trailing capacities and humanizes bare PhysicalDrive names', () => {
    const deduped = formatFriendlyDiskLabel({
      drive: {
        id: 'disk-dup',
        name: 'PhysicalDrive2',
        model: 'D: WD Black SN850X (2TB)',
        mountPoint: 'D:\\',
        capacityGb: 2000,
        fileSystem: 'NTFS',
        isExternal: false,
        type: 'NVMe'
      },
      en: false
    });
    assert.ok(deduped);
    assert.equal(deduped.displayName, 'D: · WD Black SN850X (2TB)');

    const barePhys = formatFriendlyDiskLabel({
      drive: {
        id: 'disk-phys',
        name: '\\\\.\\PhysicalDrive3',
        model: '',
        mountPoint: '',
        capacityGb: 500,
        fileSystem: 'exFAT',
        isExternal: false,
        type: 'SSD'
      },
      en: false
    });
    assert.ok(barePhys);
    assert.equal(barePhys.displayName, '디스크 3 (500GB)');
    assert.match(barePhys.detail, /\\\\\.\\PhysicalDrive3/);
  });

  it('prepends SourceDisk column in CSV export only when sourceDiskName is provided and neutralizes formula prefixes', () => {
    const art = makeSampleArtifact();

    const csvWithout = buildArtifactCsv([art]);
    assert.ok(csvWithout.startsWith('\uFEFFName,Path,'));
    assert.ok(!csvWithout.includes('SourceDisk'));

    const csvWith = buildArtifactCsv([art], 'D: · Samsung SSD 980 PRO, "Rev 2" (931GB)');
    assert.ok(csvWith.startsWith('\uFEFFSourceDisk,Name,Path,'));
    assert.ok(csvWith.includes('"D: · Samsung SSD 980 PRO, ""Rev 2"" (931GB)"'));

    const formulaArt = { ...art, name: '=HYPERLINK("http://x","click")' };
    const safeCsv = buildArtifactCsv([formulaArt], '@MaliciousDisk');
    assert.ok(safeCsv.includes("'@MaliciousDisk"));
    assert.ok(safeCsv.includes('"\'=HYPERLINK(""http://x"",""click"")"'));
  });

  it('renders friendly source disk name in Expert mode folder tree and toolbar', () => {
    const sourceDiskInfo = formatFriendlyDiskLabel({
      drive: {
        id: 'disk-1',
        name: 'PhysicalDrive1',
        model: 'Samsung SSD 980 PRO',
        mountPoint: 'D:\\',
        capacityGb: 931,
        fileSystem: 'NTFS',
        isExternal: false,
        type: 'NVMe',
        hardwareSpecs: {
          devicePhysicalPath: '\\\\.\\PhysicalDrive1'
        } as any
      },
      en: false
    });

    const folderTree: FolderTreeNode = {
      path: '\\',
      name: '\\',
      depth: 0,
      isSpecial: false,
      directCount: 1,
      directRecoveryCount: 1,
      directExistingCount: 0,
      totalCount: 1,
      recoveryTargetCount: 1,
      existingCount: 0,
      conflictCount: 0,
      children: []
    };

    const treeHtml = renderToStaticMarkup(
      React.createElement(WizardStep4FolderTree, {
        en: false,
        workbenchPaneHeightPx: 420,
        sourceDiskInfo,
        totalArtifactsCount: 1,
        existingCount: 0,
        folderTree,
        selectedFolderPath: '\\',
        onSelectFolderPath: () => {},
        expandedFolders: new Set(['\\']),
        onToggleExpandFolder: () => {}
      })
    );
    assert.ok(treeHtml.includes('D: · Samsung SSD 980 PRO (931GB)'));
    assert.ok(treeHtml.includes('[D:] 루트 (\\)'));

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(WizardStep4Toolbar, {
        en: false,
        triagePreset: 'all',
        setTriagePreset: () => {},
        entryStatusFilter: 'all',
        setEntryStatusFilter: () => {},
        gradeSummaryCounts: {
          total: 1,
          safeCount: 1,
          partialCount: 0,
          recycleCount: 0,
          noiseCount: 0,
          existingCount: 0,
          recoveryTargetCount: 1
        },
        gradedArtifactsCount: 1,
        filteredArtifactsCount: 1,
        selectedArtifactCount: 1,
        preserveFolderStructure: true,
        setPreserveFolderStructure: () => {},
        isExportingSelection: false,
        onSelectSafeGradeOnly: () => {},
        onSaveSelectedToFolder: () => {},
        onDownloadSelectedZip: () => {},
        onExportCsv: () => {},
        showFolderTree: false,
        onToggleFolderTree: () => {},
        artifactSearchQuery: '',
        setArtifactSearchQuery: () => {},
        searchMode: 'plain',
        onToggleSearchMode: () => {},
        searchError: null,
        gradeFilter: 'all',
        setGradeFilter: () => {},
        sourceFilter: 'all',
        setSourceFilter: () => {},
        sizeFilter: 'all',
        setSizeFilter: () => {},
        customMinKb: '',
        setCustomMinKb: () => {},
        customMaxKb: '',
        setCustomMaxKb: () => {},
        timeFilter: 'all',
        setTimeFilter: () => {},
        artifactCategoryFilter: 'all',
        setArtifactCategoryFilter: () => {},
        artifactExtFilter: 'all',
        setArtifactExtFilter: () => {},
        availableExtensions: [],
        artifactCollisionFilter: 'all',
        setArtifactCollisionFilter: () => {},
        artifactValidationFilter: 'all',
        setArtifactValidationFilter: () => {},
        hideNoiseArtifacts: false,
        setHideNoiseArtifacts: () => {},
        resultSummary: {
          type: 'deleted_files',
          files: [],
          scannedCount: 1
        },
        sourceDiskInfo
      })
    );
    assert.ok(toolbarHtml.includes('원본 디스크'));
    assert.ok(toolbarHtml.includes('D: · Samsung SSD 980 PRO (931GB)'));
  });
});
