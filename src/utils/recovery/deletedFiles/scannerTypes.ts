/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Shared Filesystem Scanner Context
 * Common state & callbacks passed to NTFS, FAT32, exFAT, and ext4 deleted-file scanners.
 */

import type { VbrBootInfo } from '../../../types';
import type { KnownFilenameHint, RecycleBinIMetadata } from '../../recoveryEnhancements';
import type {
  PartitionContinuationCursor,
  RawMediaTarget,
  RecoveredFileArtifact,
  RecoveryProgressInfo,
  ScanContinuationState,
  ScanCoverageReport,
  ScanDepthMode,
  ScanStageCoverage,
  resolveScanDepthProfile
} from '../recoveryMediaIo';
import type { NumericSpan } from './scannerHelpers';
import type { ScanDeletedFilesRealOptions } from '../deletedFilesScanner';

export interface CandidatePartitionSpan {
  startLba: number;
  endLba: number;
  name: string;
  index?: number;
  label?: string;
  volumeLabel?: string;
  scheme?: 'MBR' | 'GPT' | 'VBR_ORPHAN' | 'DIRECT';
  sizeFormatted?: string;
  grade?: 'A' | 'B' | 'C' | 'D' | 'F';
  confidenceScore?: number;
  hasOverlapConflict?: boolean;
  recommendedSelected?: boolean;
}

export interface FilesystemPartitionScanContext {
  target: RawMediaTarget;
  part: CandidatePartitionSpan;
  sectorSize: number;
  totalBytes: number;
  depth: ScanDepthMode;
  depthProfile: ReturnType<typeof resolveScanDepthProfile>;
  includeJournal: boolean;
  includeCarve: boolean;
  filter: string;
  options: ScanDeletedFilesRealOptions;
  continuationFrom?: ScanContinuationState;
  priorArtifacts: RecoveredFileArtifact[];
  recovered: RecoveredFileArtifact[];
  recycleBinIMap: Map<string, RecycleBinIMetadata>;
  knownNameHints: KnownFilenameHint[];
  discoveredOffsets: Set<number>;
  activeByteSpansRaw: NumericSpan[];
  partitionCursors: PartitionContinuationCursor[];
  maxMftRecordsCap: number;
  maxDirQueueCap: number;
  activeFilesPerFsCap: number;
  getTotalEntriesScanned: () => number;
  addEntriesScanned: (delta: number) => void;
  setDetectedFs: (fs: string) => void;
  upsertStageCoverage: (entry: ScanStageCoverage) => void;
  buildCoverageReport: () => ScanCoverageReport;
  emitProgressWithLiveFiles: (
    percent: number,
    statusText: string,
    processedUnits?: number,
    totalUnits?: number,
    forceSnapshot?: boolean,
    extra?: Partial<RecoveryProgressInfo>
  ) => void;
}

export interface VbrFilesystemScanContext extends FilesystemPartitionScanContext {
  vbr: Uint8Array;
  vbrInfo: VbrBootInfo;
  bps: number;
  spc: number;
  clusterBytes: number;
}
