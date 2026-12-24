import { HardwareToolTab, RecoveryToolTab, RecoveryUiMode } from '../types';
import { safeStorage } from './safeStorage';
import type { WizardScenario } from './scanResultDocument';

export const RECOVERY_UI_MODE_STORAGE_KEY = 'disksentinel_recovery_ui_mode_v1';
export const RECOVERY_WIZARD_LAUNCH_STORAGE_KEY = 'disksentinel_recovery_wizard_launch_v1';
export const RECOVERY_READ_ONLY_LOCK_KEY = 'disksentinel_recovery_readonly_lock_v1';

export const EVERYDAY_WIZARD_SCENARIOS: ReadonlyArray<WizardScenario> = [
  'deleted_files',
  'formatted_drive',
  'lost_partition'
];

export const EXPERT_WORKBENCH_CORE_TOOLS: ReadonlyArray<RecoveryToolTab> = [
  'hex',
  'cloner',
  'carving',
  'tracer',
  'repair'
];

export const HARDWARE_MAINTENANCE_TOOLS: ReadonlyArray<HardwareToolTab> = [
  'integrity',
  'remap',
  'sanitize'
];

export interface RecoveryWizardLaunchOptions {
  presetScenario?: WizardScenario;
  uiMode?: RecoveryUiMode;
  openVolumeUnlock?: boolean;
}

export interface RecoveryWizardLaunchPayload {
  selectedDriveId: string;
  badSectorRanges: Array<{ startLba: number; endLba: number }>;
  presetScenario?: WizardScenario | null;
  uiMode?: RecoveryUiMode;
  readOnlyLocked?: boolean;
  openVolumeUnlock?: boolean;
  savedAt: number;
}

export function isEverydayWizardScenario(scenario: WizardScenario): boolean {
  return (EVERYDAY_WIZARD_SCENARIOS as ReadonlyArray<string>).includes(scenario);
}

export function loadRecoveryUiMode(): RecoveryUiMode {
  try {
    const saved = safeStorage.getItem(RECOVERY_UI_MODE_STORAGE_KEY);
    return saved === 'expert' ? 'expert' : 'easy';
  } catch {
    return 'easy';
  }
}

export function saveRecoveryUiMode(mode: RecoveryUiMode): void {
  try {
    safeStorage.setItem(RECOVERY_UI_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function loadRecoveryReadOnlyLock(): boolean {
  try {
    return safeStorage.getItem(RECOVERY_READ_ONLY_LOCK_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveRecoveryReadOnlyLock(locked: boolean): void {
  try {
    safeStorage.setItem(RECOVERY_READ_ONLY_LOCK_KEY, String(locked));
  } catch {
    // ignore storage errors
  }
}
