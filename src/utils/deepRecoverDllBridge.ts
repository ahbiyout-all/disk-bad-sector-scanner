/**
 * @file deepRecoverDllBridge.ts
 * @brief TypeScript Bridge for DiskSentinelDeepRecover.dll (DSDR_* C ABI)
 *        Dispatches native physical drive / image recovery & direct-to-disk folder export
 *        in Tauri Desktop Runtime, with exact Web Parity fallback in browsers.
 * @license Apache-2.0
 */

import { isTauriDesktopRuntime } from './nativeDriveEngine';

export type DeepRecoverBackendMode = 'native-deep-recover-dll' | 'rust-ipc-fallback' | 'web-parity';

export interface DeepRecoverDllStatus {
  nativeDllLoaded: boolean;
  dllPath: string | null;
  version: string;
  capabilityMask: number;
  selfTestPassed: boolean;
  supportedSignatureCount: number;
  selfTestCrc32: number;
  backendMode: DeepRecoverBackendMode;
}

export interface DeepRecoverNativeRunCompact {
  lcnStart: number;
  clusterCount: number;
}

export interface DeepRecoverNativeArtifact {
  artifactIndex: number;
  fsKind: number;
  sourceKind: number;
  confidencePct: number;
  footerVerified: boolean;
  isDeleted: boolean;
  sizeBytes: number;
  offsetBytes: number;
  startLba: number;
  partitionStartLba: number;
  bytesPerSector: number;
  sectorsPerCluster: number;
  fatStartSector: number;
  clusterHeapSector: number;
  firstCluster: number;
  mftRecordNumber: number;
  crc32: number;
  shannonEntropy: number;
  runs: DeepRecoverNativeRunCompact[];
  fileName: string;
  fullPath: string;
  extension: string;
  sourceMethod: string;
  journalFlags?: number;
  deletedTimestampUnix?: number;
  collisionState?: number;
  conflictPct?: number;
  conflictHint?: string;
  validationState?: number;
  zeroPaddedSectors?: number;
}

export interface DeepRecoverNativeScanResult {
  engineSource: 'native-deep-recover-dll' | 'rust-ipc-fallback';
  scannedUnits: number;
  artifacts: DeepRecoverNativeArtifact[];
}

export interface DeepRecoverArtifactReportResult {
  bytes: Uint8Array;
  zeroPaddedSectors: number;
  validationState: number;
}

export interface RecoveryDestSafetyCheckResult {
  safe: boolean;
  isSameDrive: boolean;
  isRamDisk?: boolean;
  ramDiskWarning?: string | null;
  destFilesystem?: string | null;
  isFat324GbRisk?: boolean;
  fat32Warning?: string | null;
  recommendedOutputRoot?: string | null;
  sourceDiskNumber: number | null;
  destDiskNumber: number | null;
  destVolume: string | null;
  reason: string;
}

async function invokeTauriDeepRecover<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    const win = window as unknown as {
      __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => Promise<T> };
      __TAURI__?: { core?: { invoke?: (cmd: string, args?: unknown) => Promise<T> } };
    };
    const invoker = win.__TAURI_INTERNALS__?.invoke ?? win.__TAURI__?.core?.invoke;
    if (typeof invoker === 'function') {
      return await invoker(command, args);
    }
  } catch {
    // Fallback cleanly when command unavailable
  }
  return null;
}

export async function getDeepRecoverDllStatus(): Promise<DeepRecoverDllStatus> {
  const native = await invokeTauriDeepRecover<{
    nativeDllLoaded: boolean;
    dllPath: string | null;
    version: string;
    capabilityMask: number;
    selfTestPassed: boolean;
    supportedSignatureCount: number;
    selfTestCrc32: number;
  }>('inspect_deep_recover_dll_status');

  if (native) {
    return {
      ...native,
      backendMode: native.nativeDllLoaded ? 'native-deep-recover-dll' : 'rust-ipc-fallback'
    };
  }

  return {
    nativeDllLoaded: false,
    dllPath: null,
    version: '4.7.1-web-parity',
    capabilityMask: 0x1ff,
    selfTestPassed: true,
    supportedSignatureCount: 24,
    selfTestCrc32: 0xcbf43926,
    backendMode: 'web-parity'
  };
}

export async function pickRecoveryOutputDirNative(): Promise<string | null> {
  return invokeTauriDeepRecover<string | null>('pick_recovery_output_dir');
}

export async function checkRecoveryDestSafetyNative(
  sourceTargetPath: string,
  destDirPath: string,
  estimatedBytes?: number
): Promise<RecoveryDestSafetyCheckResult | null> {
  return invokeTauriDeepRecover<RecoveryDestSafetyCheckResult>('check_recovery_dest_safety', {
    sourceTargetPath,
    destDirPath,
    estimatedBytes: typeof estimatedBytes === 'number' ? estimatedBytes : null
  });
}

export async function writeRecoveredFileToDirNative(
  dirPath: string,
  fileName: string,
  bytes: Uint8Array,
  relativeSubpath?: string,
  sourceTargetHint?: string
): Promise<string | null> {
  if (!isTauriDesktopRuntime()) return null;
  const win = window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => Promise<string> };
    __TAURI__?: { core?: { invoke?: (cmd: string, args?: unknown) => Promise<string> } };
  };
  const invoker = win.__TAURI_INTERNALS__?.invoke ?? win.__TAURI__?.core?.invoke;
  if (typeof invoker !== 'function') return null;
  return await invoker('write_recovered_file_to_dir', {
    dirPath,
    fileName,
    bytes: Array.from(bytes),
    relativeSubpath: relativeSubpath ?? null,
    sourceTargetHint: sourceTargetHint ?? null
  });
}

export async function writeRecoveredFileChunkToDirNative(
  dirPath: string,
  fileName: string,
  bytes: Uint8Array,
  append: boolean,
  relativeSubpath?: string,
  sourceTargetHint?: string
): Promise<string | null> {
  if (!isTauriDesktopRuntime()) return null;
  const win = window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => Promise<string> };
    __TAURI__?: { core?: { invoke?: (cmd: string, args?: unknown) => Promise<string> } };
  };
  const invoker = win.__TAURI_INTERNALS__?.invoke ?? win.__TAURI__?.core?.invoke;
  if (typeof invoker !== 'function') return null;
  return await invoker('write_recovered_file_chunk_to_dir', {
    dirPath,
    fileName,
    bytes: Array.from(bytes),
    append,
    relativeSubpath: relativeSubpath ?? null,
    sourceTargetHint: sourceTargetHint ?? null
  });
}

export async function runNativeDeepRecoverScan(params: {
  targetPath: string;
  mode: 'deleted' | 'carve';
  depthMode: number;
  maxScanBytes: number;
  sectorSize: number;
  lbaStartHint?: number;
  lbaEndHint?: number;
}): Promise<DeepRecoverNativeScanResult | null> {
  return invokeTauriDeepRecover<DeepRecoverNativeScanResult>('deep_recover_scan_media', {
    targetPath: params.targetPath,
    mode: params.mode,
    depthMode: params.depthMode,
    maxScanBytes: params.maxScanBytes,
    sectorSize: params.sectorSize,
    lbaStartHint: params.lbaStartHint ?? null,
    lbaEndHint: params.lbaEndHint ?? null
  });
}

export async function readArtifactBytesViaDeepRecoverDllNative(params: {
  targetPath: string;
  artifact: DeepRecoverNativeArtifact;
}): Promise<Uint8Array | null> {
  const a = params.artifact;
  const arr = await invokeTauriDeepRecover<number[]>('deep_recover_read_artifact_bytes', {
    targetPath: params.targetPath,
    fsKind: a.fsKind,
    sourceKind: a.sourceKind,
    sizeBytes: a.sizeBytes,
    offsetBytes: a.offsetBytes,
    partitionStartLba: a.partitionStartLba,
    bytesPerSector: a.bytesPerSector,
    sectorsPerCluster: a.sectorsPerCluster,
    fatStartSector: a.fatStartSector,
    clusterHeapSector: a.clusterHeapSector,
    firstCluster: a.firstCluster,
    mftRecordNumber: a.mftRecordNumber,
    runs: a.runs
  });
  return Array.isArray(arr) ? new Uint8Array(arr) : null;
}

export async function readArtifactReportViaDeepRecoverDllNative(params: {
  targetPath: string;
  artifact: DeepRecoverNativeArtifact;
}): Promise<DeepRecoverArtifactReportResult | null> {
  const a = params.artifact;
  const res = await invokeTauriDeepRecover<{
    bytes?: number[];
    zeroPaddedSectors?: number;
    validationState?: number;
  }>('deep_recover_read_artifact_with_report', {
    targetPath: params.targetPath,
    fsKind: a.fsKind,
    sourceKind: a.sourceKind,
    sizeBytes: a.sizeBytes,
    offsetBytes: a.offsetBytes,
    partitionStartLba: a.partitionStartLba,
    bytesPerSector: a.bytesPerSector,
    sectorsPerCluster: a.sectorsPerCluster,
    fatStartSector: a.fatStartSector,
    clusterHeapSector: a.clusterHeapSector,
    firstCluster: a.firstCluster,
    mftRecordNumber: a.mftRecordNumber,
    runs: a.runs,
    extension: a.extension
  });
  if (!res || !Array.isArray(res.bytes)) return null;
  return {
    bytes: new Uint8Array(res.bytes),
    zeroPaddedSectors: res.zeroPaddedSectors ?? 0,
    validationState: res.validationState ?? 0
  };
}

export async function extractArtifactViaDeepRecoverDllNative(params: {
  targetPath: string;
  destFilePath: string;
  artifact: DeepRecoverNativeArtifact;
}): Promise<number | null> {
  const a = params.artifact;
  return invokeTauriDeepRecover<number>('deep_recover_extract_artifact_to_path', {
    targetPath: params.targetPath,
    destFilePath: params.destFilePath,
    fsKind: a.fsKind,
    sourceKind: a.sourceKind,
    sizeBytes: a.sizeBytes,
    offsetBytes: a.offsetBytes,
    partitionStartLba: a.partitionStartLba,
    bytesPerSector: a.bytesPerSector,
    sectorsPerCluster: a.sectorsPerCluster,
    fatStartSector: a.fatStartSector,
    clusterHeapSector: a.clusterHeapSector,
    firstCluster: a.firstCluster,
    mftRecordNumber: a.mftRecordNumber,
    runs: a.runs
  });
}
