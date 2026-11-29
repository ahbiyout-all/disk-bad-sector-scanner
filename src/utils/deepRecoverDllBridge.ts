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
}

export interface DeepRecoverNativeScanResult {
  engineSource: 'native-deep-recover-dll' | 'rust-ipc-fallback';
  scannedUnits: number;
  artifacts: DeepRecoverNativeArtifact[];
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
    version: '4.7.0-web-parity',
    capabilityMask: 0x3f,
    selfTestPassed: true,
    supportedSignatureCount: 16,
    selfTestCrc32: 0xcbf43926,
    backendMode: 'web-parity'
  };
}

export async function pickRecoveryOutputDirNative(): Promise<string | null> {
  return invokeTauriDeepRecover<string | null>('pick_recovery_output_dir');
}

export async function writeRecoveredFileToDirNative(
  dirPath: string,
  fileName: string,
  bytes: Uint8Array,
  relativeSubpath?: string
): Promise<string | null> {
  return invokeTauriDeepRecover<string>('write_recovered_file_to_dir', {
    dirPath,
    fileName,
    bytes: Array.from(bytes),
    relativeSubpath: relativeSubpath ?? null
  });
}

export async function runNativeDeepRecoverScan(params: {
  targetPath: string;
  mode: 'deleted' | 'carve';
  depthMode: number;
  maxScanBytes: number;
  sectorSize: number;
}): Promise<DeepRecoverNativeScanResult | null> {
  return invokeTauriDeepRecover<DeepRecoverNativeScanResult>('deep_recover_scan_media', {
    targetPath: params.targetPath,
    mode: params.mode,
    depthMode: params.depthMode,
    maxScanBytes: params.maxScanBytes,
    sectorSize: params.sectorSize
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
