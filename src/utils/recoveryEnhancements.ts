/**
 * @file recoveryEnhancements.ts
 * @brief Re-export facade for modular recovery enhancement engines under ./recoveryEnhancements/*.
 * @license Apache-2.0
 */

export {
  ScanPauseController,
  extractRecycleBinKey,
  isDosShortAlias,
  isSyntheticOrMangledName,
  isPureUpperDos83Name,
  isBetterFilename,
  parseRecycleBinIMetadata,
  correlateWindowsRecycleBinArtifacts,
  isExistingFolderFile,
  type RecycleBinIMetadata
} from "./recoveryEnhancements/pauseAndRecycle";

export {
  scoreToGrade,
  computeRecoverabilityGrading,
  enrichArtifactWithGrading,
  deduplicateRecoveredArtifacts,
  isLowValueSystemNoise,
  identifyDuplicateArtifactIds,
  compileArtifactSearchMatcher
} from "./recoveryEnhancements/gradingAndDedup";

export {
  parseZipCentralDirectoryPreview,
  extractImageMetadataSummary,
  extractPdfMetadataSummary,
  decodeTextWithAutoEncoding,
  detectZeroPaddedOffsetRanges,
  buildDamageAuditSummaryText,
  type ZipArchiveEntryPreview,
  type ZipArchivePreviewInfo,
  type ImageExifMetadataSummary,
  type PdfMetadataSummary
} from "./recoveryEnhancements/previewAndDamage";

export {
  detectContainerExtensionFromMagic,
  extractEmbeddedOriginalFilenameFromBytes,
  extractAsyncContainerOriginalFilename,
  enrichRecoveredArtifactOriginalNames,
  type EmbeddedOriginalNameMatch,
  type KnownFilenameHint
} from "./recoveryEnhancements/originalNames";
