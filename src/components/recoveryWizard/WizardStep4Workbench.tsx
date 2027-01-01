/**
 * @file WizardStep4Workbench.tsx
 * @brief Interactive Step 4 file recovery workbench switcher extracted from UserRecoveryWizardModal:
 *        renders SimpleExplorerFileView (Easy mode), the full Expert toolbar + folder tree + table +
 *        rich preview pane, or the empty/encrypted volume notice.
 * @license Apache-2.0
 */

import React from 'react';
import {
  SimpleExplorerFileView
} from '../SimpleExplorerFileView';
import { WizardStep4Toolbar, type WizardStep4ToolbarProps } from './WizardStep4Toolbar';
import { WizardStep4FolderTree } from './WizardStep4FolderTree';
import { WizardStep4ArtifactTable } from './WizardStep4ArtifactTable';
import {
  PreviewDerivedSummary,
  WizardStep4PreviewPane
} from './WizardStep4PreviewPane';
import type {
  ArtifactValidationState,
  RecoveredFileArtifact
} from '../../utils/realRecoveryEngine';
import type { FriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';
import type { RecoveryUiMode } from '../../types';
import type { WizardResultSummary } from '../../utils/scanResultDocument';
import type { FolderTreeNode } from '../../utils/wizardExportHelpers';
import type {
  RecoveryEntryStatusFilter,
  RecoveryExtensionCount,
  RecoveryGradeSummaryCounts,
  RecoverySizeFilter,
  RecoverySortField,
  RecoverySourceFilter,
  RecoveryTimeFilter,
  RecoveryTriagePreset
} from '../../utils/wizardStep4Export';

export interface WizardStep4WorkbenchProps {
  en: boolean;
  wizardUiMode: RecoveryUiMode;
  resultSummary: WizardResultSummary | null;
  datasetResetKey: string;
  workbenchPaneHeightPx: number;
  sourceDiskInfo: FriendlyDiskLabel | null;
  gradedArtifacts: RecoveredFileArtifact[];
  partitionScopedArtifacts: RecoveredFileArtifact[];
  filteredArtifacts: RecoveredFileArtifact[];
  visibleRowLimit: number;
  onShowMoreRows: () => void;
  folderTree: FolderTreeNode;
  selectedFolderPath: string;
  onSelectFolderPath: (path: string) => void;
  expandedFolders: Set<string>;
  onToggleExpandFolder: (path: string) => void;
  showFolderTree: boolean;
  onToggleShowFolderTree: () => void;
  selectedArtifactIds: Set<string>;
  onSetSelectedArtifactIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  entryStatusFilter: RecoveryEntryStatusFilter;
  onChangeEntryStatusFilter: (v: RecoveryEntryStatusFilter) => void;
  artifactCategoryFilter: WizardStep4ToolbarProps['artifactCategoryFilter'];
  onChangeCategoryFilter: WizardStep4ToolbarProps['setArtifactCategoryFilter'];
  artifactSearchQuery: string;
  onChangeSearchQuery: (v: string) => void;
  searchMode: 'plain' | 'regex';
  onToggleSearchMode: () => void;
  searchError: string | null;
  triagePreset: RecoveryTriagePreset;
  onChangeTriagePreset: (v: RecoveryTriagePreset) => void;
  gradeFilter: WizardStep4ToolbarProps['gradeFilter'];
  onChangeGradeFilter: WizardStep4ToolbarProps['setGradeFilter'];
  sourceFilter: RecoverySourceFilter;
  onChangeSourceFilter: (v: RecoverySourceFilter) => void;
  sizeFilter: RecoverySizeFilter;
  onChangeSizeFilter: (v: RecoverySizeFilter) => void;
  customMinKb: string;
  onChangeCustomMinKb: (v: string) => void;
  customMaxKb: string;
  onChangeCustomMaxKb: (v: string) => void;
  timeFilter: RecoveryTimeFilter;
  onChangeTimeFilter: (v: RecoveryTimeFilter) => void;
  artifactExtFilter: string;
  onChangeExtFilter: (v: string) => void;
  availableExtensions: RecoveryExtensionCount[];
  artifactCollisionFilter: WizardStep4ToolbarProps['artifactCollisionFilter'];
  onChangeCollisionFilter: WizardStep4ToolbarProps['setArtifactCollisionFilter'];
  artifactValidationFilter: WizardStep4ToolbarProps['artifactValidationFilter'];
  onChangeValidationFilter: WizardStep4ToolbarProps['setArtifactValidationFilter'];
  hideNoiseArtifacts: boolean;
  onChangeHideNoiseArtifacts: (v: boolean) => void;
  hideDuplicateArtifacts: boolean;
  onChangeHideDuplicateArtifacts: (v: boolean) => void;
  onToggleCleanView: () => void;
  sortField: RecoverySortField;
  sortDir: 'asc' | 'desc';
  onChangeSort: (field: RecoverySortField, dir: 'asc' | 'desc') => void;
  onSortHeaderClick: (field: RecoverySortField, defaultDir: 'asc' | 'desc') => void;
  onSelectSafeOnly: () => void;
  onResetSimpleFilters: () => void;
  onResetExpertFilters: () => void;
  onClearContentFiltersKeepFolder: () => void;
  scopedGradeSummaryCounts: RecoveryGradeSummaryCounts;
  preserveFolderStructure: boolean;
  onChangePreserveFolderStructure: (v: boolean) => void;
  isExportingSelection: boolean;
  onSaveSelectedToFolder: () => void;
  onDownloadSelectedZip: () => void;
  onExportCsv: () => void;
  onPreviewArtifact: (artifact: RecoveredFileArtifact) => void;
  onDownloadArtifact: (artifact: RecoveredFileArtifact) => void;
  previewArtifact: RecoveredFileArtifact | null;
  previewArtifactId: string | null;
  isLoadingPreview: boolean;
  previewBytes: Uint8Array | null;
  previewTruncatedHint: boolean;
  previewImageUrl: string | null;
  previewMediaUrl: { url: string; kind: 'video' | 'audio'; mime: string } | null;
  previewCrc32: string | null;
  previewValidation: { state: ArtifactValidationState; note: string } | null;
  previewDerived: PreviewDerivedSummary | null;
  previewMode: 'auto' | 'hex';
  onChangePreviewMode: (mode: 'auto' | 'hex') => void;
  partitionTabs: WizardStep4ToolbarProps['partitionTabs'];
  unassignedCarvedCount: number;
  partitionFilter: WizardStep4ToolbarProps['partitionFilter'];
  onChangePartitionFilter: (next: WizardStep4ToolbarProps['partitionFilter']) => void;
  hasMultiPartitions: boolean;
}

export const WizardStep4Workbench: React.FC<WizardStep4WorkbenchProps> = (p) => {
  const { en, resultSummary, gradedArtifacts, wizardUiMode } = p;

  if (resultSummary?.type !== 'lost_partition' && gradedArtifacts.length > 0) {
    if (wizardUiMode === 'easy') {
      return (
        <SimpleExplorerFileView
          en={en}
          datasetResetKey={p.datasetResetKey}
          workbenchPaneHeightPx={p.workbenchPaneHeightPx}
          sourceDiskInfo={p.sourceDiskInfo}
          gradedArtifacts={gradedArtifacts}
          scopedArtifacts={p.partitionScopedArtifacts}
          filteredArtifacts={p.filteredArtifacts}
          visibleRowLimit={p.visibleRowLimit}
          onShowMoreRows={p.onShowMoreRows}
          folderTree={p.folderTree}
          selectedFolderPath={p.selectedFolderPath}
          onSelectFolderPath={p.onSelectFolderPath}
          expandedFolders={p.expandedFolders}
          onToggleExpandFolder={p.onToggleExpandFolder}
          showFolderTree={p.showFolderTree}
          onToggleShowFolderTree={p.onToggleShowFolderTree}
          selectedArtifactIds={p.selectedArtifactIds}
          onSetSelectedArtifactIds={p.onSetSelectedArtifactIds}
          entryStatusFilter={p.entryStatusFilter}
          onChangeEntryStatusFilter={p.onChangeEntryStatusFilter}
          artifactCategoryFilter={p.artifactCategoryFilter}
          onChangeCategoryFilter={p.onChangeCategoryFilter}
          artifactSearchQuery={p.artifactSearchQuery}
          onChangeSearchQuery={p.onChangeSearchQuery}
          sortField={p.sortField}
          sortDir={p.sortDir}
          onChangeSort={p.onChangeSort}
          onSelectSafeOnly={p.onSelectSafeOnly}
          onResetFilters={p.onResetSimpleFilters}
          onClearContentFiltersKeepFolder={p.onClearContentFiltersKeepFolder}
          gradeSummaryCounts={p.scopedGradeSummaryCounts}
          hideNoiseArtifacts={p.hideNoiseArtifacts}
          hideDuplicateArtifacts={p.hideDuplicateArtifacts}
          onToggleCleanView={p.onToggleCleanView}
          preserveFolderStructure={p.preserveFolderStructure}
          onChangePreserveFolderStructure={p.onChangePreserveFolderStructure}
          isExportingSelection={p.isExportingSelection}
          onSaveSelectedToFolder={p.onSaveSelectedToFolder}
          onDownloadSelectedZip={p.onDownloadSelectedZip}
          onExportCsv={p.onExportCsv}
          onPreviewArtifact={p.onPreviewArtifact}
          onDownloadArtifact={p.onDownloadArtifact}
          previewArtifact={p.previewArtifact}
          isLoadingPreview={p.isLoadingPreview}
          previewBytes={p.previewBytes}
          previewTruncatedHint={p.previewTruncatedHint}
          previewImageUrl={p.previewImageUrl}
          previewMediaUrl={p.previewMediaUrl}
          previewCrc32={p.previewCrc32}
          previewValidation={p.previewValidation}
          previewDerived={p.previewDerived}
          previewMode={p.previewMode}
          onChangePreviewMode={p.onChangePreviewMode}
          partitionTabs={p.partitionTabs}
          totalSafeCount={p.scopedGradeSummaryCounts.safeCount}
          unassignedCarvedCount={p.unassignedCarvedCount}
          partitionFilter={p.partitionFilter}
          onChangePartitionFilter={p.onChangePartitionFilter}
          showPartitionBadge={p.hasMultiPartitions}
        />
      );
    }

    return (
      <div className="space-y-2">
        <WizardStep4Toolbar
          en={en}
          triagePreset={p.triagePreset}
          setTriagePreset={p.onChangeTriagePreset}
          entryStatusFilter={p.entryStatusFilter}
          setEntryStatusFilter={p.onChangeEntryStatusFilter}
          gradeSummaryCounts={p.scopedGradeSummaryCounts}
          gradedArtifactsCount={gradedArtifacts.length}
          filteredArtifactsCount={p.filteredArtifacts.length}
          selectedArtifactCount={p.selectedArtifactIds.size}
          preserveFolderStructure={p.preserveFolderStructure}
          setPreserveFolderStructure={p.onChangePreserveFolderStructure}
          isExportingSelection={p.isExportingSelection}
          onSelectSafeGradeOnly={p.onSelectSafeOnly}
          onSaveSelectedToFolder={p.onSaveSelectedToFolder}
          onDownloadSelectedZip={p.onDownloadSelectedZip}
          onExportCsv={p.onExportCsv}
          onResetFilters={p.onResetExpertFilters}
          showFolderTree={p.showFolderTree}
          onToggleFolderTree={p.onToggleShowFolderTree}
          artifactSearchQuery={p.artifactSearchQuery}
          setArtifactSearchQuery={p.onChangeSearchQuery}
          searchMode={p.searchMode}
          onToggleSearchMode={p.onToggleSearchMode}
          searchError={p.searchError}
          gradeFilter={p.gradeFilter}
          setGradeFilter={p.onChangeGradeFilter}
          sourceFilter={p.sourceFilter}
          setSourceFilter={p.onChangeSourceFilter}
          sizeFilter={p.sizeFilter}
          setSizeFilter={p.onChangeSizeFilter}
          customMinKb={p.customMinKb}
          setCustomMinKb={p.onChangeCustomMinKb}
          customMaxKb={p.customMaxKb}
          setCustomMaxKb={p.onChangeCustomMaxKb}
          timeFilter={p.timeFilter}
          setTimeFilter={p.onChangeTimeFilter}
          artifactCategoryFilter={p.artifactCategoryFilter}
          setArtifactCategoryFilter={p.onChangeCategoryFilter}
          artifactExtFilter={p.artifactExtFilter}
          setArtifactExtFilter={p.onChangeExtFilter}
          availableExtensions={p.availableExtensions}
          artifactCollisionFilter={p.artifactCollisionFilter}
          setArtifactCollisionFilter={p.onChangeCollisionFilter}
          artifactValidationFilter={p.artifactValidationFilter}
          setArtifactValidationFilter={p.onChangeValidationFilter}
          hideNoiseArtifacts={p.hideNoiseArtifacts}
          setHideNoiseArtifacts={p.onChangeHideNoiseArtifacts}
          hideDuplicateArtifacts={p.hideDuplicateArtifacts}
          setHideDuplicateArtifacts={p.onChangeHideDuplicateArtifacts}
          resultSummary={resultSummary}
          sourceDiskInfo={p.sourceDiskInfo}
          partitionTabs={p.partitionTabs}
          unassignedCarvedCount={p.unassignedCarvedCount}
          partitionFilter={p.partitionFilter}
          setPartitionFilter={p.onChangePartitionFilter}
        />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {p.showFolderTree && (
            <WizardStep4FolderTree
              en={en}
              workbenchPaneHeightPx={p.workbenchPaneHeightPx}
              sourceDiskInfo={p.sourceDiskInfo}
              totalArtifactsCount={p.partitionScopedArtifacts.length}
              existingCount={p.scopedGradeSummaryCounts.existingCount}
              folderTree={p.folderTree}
              selectedFolderPath={p.selectedFolderPath}
              onSelectFolderPath={p.onSelectFolderPath}
              expandedFolders={p.expandedFolders}
              onToggleExpandFolder={p.onToggleExpandFolder}
            />
          )}

          <WizardStep4ArtifactTable
            en={en}
            showFolderTree={p.showFolderTree}
            workbenchPaneHeightPx={p.workbenchPaneHeightPx}
            sourceDiskInfo={p.sourceDiskInfo}
            showPartitionBadge={p.hasMultiPartitions}
            filteredArtifacts={p.filteredArtifacts}
            visibleRowLimit={p.visibleRowLimit}
            onShowMoreRows={p.onShowMoreRows}
            selectedArtifactIds={p.selectedArtifactIds}
            onChangeSelectedArtifactIds={p.onSetSelectedArtifactIds}
            previewArtifactId={p.previewArtifactId}
            sortField={p.sortField}
            onSortHeaderClick={p.onSortHeaderClick}
            onPreviewArtifact={p.onPreviewArtifact}
            onDownloadArtifact={p.onDownloadArtifact}
            onResetFilters={p.onResetExpertFilters}
          />

          <WizardStep4PreviewPane
            en={en}
            showFolderTree={p.showFolderTree}
            workbenchPaneHeightPx={p.workbenchPaneHeightPx}
            sourceDiskInfo={p.sourceDiskInfo}
            previewArtifact={p.previewArtifact}
            previewMode={p.previewMode}
            setPreviewMode={p.onChangePreviewMode}
            previewTruncatedHint={p.previewTruncatedHint}
            isLoadingPreview={p.isLoadingPreview}
            previewBytes={p.previewBytes}
            previewImageUrl={p.previewImageUrl}
            previewMediaUrl={p.previewMediaUrl}
            previewDerived={p.previewDerived}
            previewCrc32={p.previewCrc32}
            previewValidation={p.previewValidation}
          />
        </div>
      </div>
    );
  }

  if (resultSummary?.type === 'deleted_files' || resultSummary?.type === 'formatted_drive') {
    return (
      <div className="p-4 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090D16] text-xs text-slate-600 dark:text-slate-400">
        {resultSummary.encryptedVolumes && resultSummary.encryptedVolumes.length > 0
          ? en
            ? `Scan stopped over ${resultSummary.encryptedVolumes.map(v => v.kind).join('/')} encrypted ciphertext. Unlock the volume with its recovery key or passphrase before scanning for files.`
            : `${resultSummary.encryptedVolumes.map(v => v.kind).join('/')} 암호화 볼륨으로 보호되어 파일 목록을 직접 해독할 수 없습니다. 복구 키/암호로 잠금을 해제한 뒤 다시 스캔해 주세요.`
          : en
          ? 'No matching deleted entries or file signatures were detected in the scanned range.'
          : '스캔된 구간에서 조건에 일치하는 삭제 파일 또는 시그니처가 검출되지 않았습니다.'}
      </div>
    );
  }

  return null;
};
