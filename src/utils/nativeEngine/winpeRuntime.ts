/**
 * @file winpeRuntime.ts
 * @brief WinPE runtime environment probing, safe non-boot output volume selection,
 *        and Tauri WinPE utility/driver/power IPC wrappers extracted from nativeDriveEngine.ts.
 * @license Apache-2.0
 */

function getWinpeTauriInvokeFn(): ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null;
  const win = window as any;
  const invoke = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

export interface WinpeVolumeInfo {
  letter: string;
  label: string;
  filesystem: string;
  driveType: number;
  driveIndex: number | null;
  freeBytes: number;
  totalBytes: number;
  isWinpeBoot: boolean;
  isOfflineWindows: boolean;
  isWritableCandidate: boolean;
}

export interface NativeRuntimeEnvironment {
  isWinPE: boolean;
  edition: 'winpe-standalone' | 'portable-standalone' | 'desktop';
  systemDrive: string;
  exeDir: string;
  webviewFixedRuntimePath: string | null;
  webviewUserDataFolder: string | null;
  hasExplorerShell: boolean;
  firmwareMode?: string;
  totalRamBytes?: number;
  availRamBytes?: number;
  memoryLoadPct?: number;
  xDriveTotalBytes?: number;
  xDriveFreeBytes?: number;
  recommendedOutputRoot?: string | null;
  offlineWindowsLetters?: string[];
  volumes?: WinpeVolumeInfo[];
}

export interface WinpeEnvironmentSummary {
  isWinPE: boolean;
  lowScratchSpace: boolean;
  xFreeMb: number;
  xTotalMb: number;
  ramFreeMb: number;
  ramTotalMb: number;
  memoryLoadPct: number;
  firmwareMode: string;
  offlineWindowsLetters: string[];
  recommendedOutputRoot: string | null;
  safeVolume: WinpeVolumeInfo | null;
}

let cachedRuntimeEnvironment: NativeRuntimeEnvironment | null = null;

export function getCachedRuntimeEnvironment(): NativeRuntimeEnvironment | null {
  return cachedRuntimeEnvironment;
}

/**
 * Selects the safest writable non-WinPE-boot recovery volume, excluding any
 * currently inspected source physical drive index and preferring removable/USB media.
 */
export function pickSafeWinpeOutputVolume(
  env: NativeRuntimeEnvironment | null | undefined,
  excludedDriveIndex?: number | null
): WinpeVolumeInfo | null {
  const vols = Array.isArray(env?.volumes) ? env.volumes : [];
  if (vols.length === 0) return null;
  const candidates = vols.filter(v => {
    if (v.isWinpeBoot || !v.isWritableCandidate || v.freeBytes <= 0) return false;
    if (
      typeof excludedDriveIndex === 'number' &&
      excludedDriveIndex >= 0 &&
      v.driveIndex !== null &&
      v.driveIndex === excludedDriveIndex
    ) {
      return false;
    }
    return true;
  });
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const score = (v: WinpeVolumeInfo) => {
      const removableRank = v.driveType === 2 ? 2 : v.driveType === 3 ? 1 : 0;
      const cleanOsRank = v.isOfflineWindows ? 0 : 1;
      return { removableRank, cleanOsRank, free: v.freeBytes };
    };
    const sa = score(a);
    const sb = score(b);
    if (sb.removableRank !== sa.removableRank) return sb.removableRank - sa.removableRank;
    if (sb.cleanOsRank !== sa.cleanOsRank) return sb.cleanOsRank - sa.cleanOsRank;
    return sb.free - sa.free;
  });
  return candidates[0];
}

export function summarizeWinpeEnvironment(
  env: NativeRuntimeEnvironment | null | undefined,
  excludedDriveIndex?: number | null
): WinpeEnvironmentSummary {
  const isWinPE = Boolean(env?.isWinPE);
  const xFreeBytes = typeof env?.xDriveFreeBytes === 'number' ? env.xDriveFreeBytes : 0;
  const xTotalBytes = typeof env?.xDriveTotalBytes === 'number' ? env.xDriveTotalBytes : 0;
  const ramFreeBytes = typeof env?.availRamBytes === 'number' ? env.availRamBytes : 0;
  const ramTotalBytes = typeof env?.totalRamBytes === 'number' ? env.totalRamBytes : 0;
  const toMb = (b: number) => Math.round((b / (1024 * 1024)) * 10) / 10;
  const xFreeMb = toMb(xFreeBytes);
  const safeVol = pickSafeWinpeOutputVolume(env, excludedDriveIndex);

  return {
    isWinPE,
    lowScratchSpace: isWinPE && xTotalBytes > 0 && xFreeBytes < 64 * 1024 * 1024,
    xFreeMb,
    xTotalMb: toMb(xTotalBytes),
    ramFreeMb: toMb(ramFreeBytes),
    ramTotalMb: toMb(ramTotalBytes),
    memoryLoadPct: typeof env?.memoryLoadPct === 'number' ? env.memoryLoadPct : 0,
    firmwareMode: typeof env?.firmwareMode === 'string' && env.firmwareMode ? env.firmwareMode : 'Unknown',
    offlineWindowsLetters: Array.isArray(env?.offlineWindowsLetters) ? env.offlineWindowsLetters : [],
    recommendedOutputRoot:
      safeVol ? `${safeVol.letter}\\DiskSentinel_Recovery` : env?.recommendedOutputRoot ?? null,
    safeVolume: safeVol
  };
}

/**
 * Queries the native Tauri backend to check whether the app is executing inside
 * Windows Preinstallation Environment (WinPE) or Portable/Desktop Windows.
 */
export async function probeTauriRuntimeEnvironment(
  forceRefresh = false
): Promise<NativeRuntimeEnvironment | null> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) return null;
  if (!forceRefresh && cachedRuntimeEnvironment !== null) {
    return cachedRuntimeEnvironment;
  }
  try {
    const res = await invoke('get_runtime_environment');
    if (res && typeof res === 'object') {
      const r = res as Record<string, unknown>;
      const rawVolumes = Array.isArray(r.volumes) ? r.volumes : [];
      const volumes: WinpeVolumeInfo[] = rawVolumes
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map(item => ({
          letter: typeof item.letter === 'string' ? item.letter : '',
          label: typeof item.label === 'string' ? item.label : '',
          filesystem: typeof item.filesystem === 'string' ? item.filesystem : '',
          driveType: typeof item.driveType === 'number' ? item.driveType : 0,
          driveIndex: typeof item.driveIndex === 'number' ? item.driveIndex : null,
          freeBytes: typeof item.freeBytes === 'number' ? item.freeBytes : 0,
          totalBytes: typeof item.totalBytes === 'number' ? item.totalBytes : 0,
          isWinpeBoot: Boolean(item.isWinpeBoot),
          isOfflineWindows: Boolean(item.isOfflineWindows),
          isWritableCandidate: Boolean(item.isWritableCandidate)
        }))
        .filter(v => v.letter.length > 0);

      const parsed: NativeRuntimeEnvironment = {
        isWinPE: Boolean(r.isWinPE),
        edition:
          r.edition === 'winpe-standalone'
            ? 'winpe-standalone'
            : r.edition === 'portable-standalone'
            ? 'portable-standalone'
            : 'desktop',
        systemDrive: typeof r.systemDrive === 'string' ? r.systemDrive : 'C:',
        exeDir: typeof r.exeDir === 'string' ? r.exeDir : '',
        webviewFixedRuntimePath:
          typeof r.webviewFixedRuntimePath === 'string' ? r.webviewFixedRuntimePath : null,
        webviewUserDataFolder:
          typeof r.webviewUserDataFolder === 'string' ? r.webviewUserDataFolder : null,
        hasExplorerShell: r.hasExplorerShell !== false,
        firmwareMode: typeof r.firmwareMode === 'string' ? r.firmwareMode : undefined,
        totalRamBytes: typeof r.totalRamBytes === 'number' ? r.totalRamBytes : undefined,
        availRamBytes: typeof r.availRamBytes === 'number' ? r.availRamBytes : undefined,
        memoryLoadPct: typeof r.memoryLoadPct === 'number' ? r.memoryLoadPct : undefined,
        xDriveTotalBytes: typeof r.xDriveTotalBytes === 'number' ? r.xDriveTotalBytes : undefined,
        xDriveFreeBytes: typeof r.xDriveFreeBytes === 'number' ? r.xDriveFreeBytes : undefined,
        recommendedOutputRoot:
          typeof r.recommendedOutputRoot === 'string' ? r.recommendedOutputRoot : null,
        offlineWindowsLetters: Array.isArray(r.offlineWindowsLetters)
          ? r.offlineWindowsLetters.filter((x): x is string => typeof x === 'string')
          : undefined,
        volumes: volumes.length > 0 ? volumes : undefined
      };
      cachedRuntimeEnvironment = parsed;
      (globalThis as any).__DS_RUNTIME_ENV__ = parsed;
      return parsed;
    }
  } catch {
    // older host without get_runtime_environment
  }
  return null;
}

export async function invokeTauriLaunchWinpeUtility(
  tool: 'cmd' | 'diskpart' | 'notepad'
): Promise<string> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) {
    throw new Error('Tauri 네이티브 런타임에서만 WinPE 유틸리티를 실행할 수 있습니다.');
  }
  const res = await invoke('launch_winpe_utility', { tool });
  return typeof res === 'string' ? res : String(res ?? '');
}

export async function invokeTauriExecuteWinpePower(
  action: 'reboot' | 'shutdown'
): Promise<string> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) {
    throw new Error('Tauri 네이티브 런타임에서만 WinPE 전원 제어를 실행할 수 있습니다.');
  }
  const res = await invoke('execute_winpe_power', { action });
  return typeof res === 'string' ? res : String(res ?? '');
}

export async function invokeTauriLoadWinpeInfDriver(infPath?: string): Promise<string> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) {
    throw new Error('Tauri 네이티브 런타임에서만 WinPE 드라이버(.inf)를 로드할 수 있습니다.');
  }
  const res = await invoke('load_winpe_inf_driver', { infPath: infPath ?? null });
  return typeof res === 'string' ? res : String(res ?? '');
}

export async function invokeTauriLaunchWinpeLiteUi(): Promise<string> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) {
    throw new Error('Tauri 네이티브 런타임에서만 WinPE Lite UI를 실행할 수 있습니다.');
  }
  const res = await invoke('launch_winpe_lite_ui');
  return typeof res === 'string' ? res : String(res ?? '');
}

export async function invokeTauriSaveWinpeSessionLogs(params: {
  destDir?: string | null;
  summaryText: string;
  badLbasCsv?: string | null;
}): Promise<string> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) {
    throw new Error('Tauri 네이티브 런타임에서만 USB 진단 로그 저장을 실행할 수 있습니다.');
  }
  const res = await invoke('save_winpe_session_logs', {
    destDir: params.destDir ?? null,
    summaryText: params.summaryText,
    badLbasCsv: params.badLbasCsv ?? null
  });
  return typeof res === 'string' ? res : String(res ?? '');
}

export async function invokeTauriSetWinpeDiskAttributes(params: {
  driveIndex: number;
  setOnline?: boolean;
  setReadonly?: boolean;
}): Promise<string> {
  const invoke = getWinpeTauriInvokeFn();
  if (!invoke) {
    throw new Error('Tauri 네이티브 런타임에서만 물리 디스크 온라인/읽기전용 속성을 제어할 수 있습니다.');
  }
  const res = await invoke('set_winpe_disk_attributes', {
    driveIndex: params.driveIndex,
    setOnline: params.setOnline ?? null,
    setReadonly: params.setReadonly ?? null
  });
  return typeof res === 'string' ? res : String(res ?? '');
}
