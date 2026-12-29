import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppLocale, RecoveryToolTab, RecoveryUiMode, SavedScanRecord, SectorBlock } from '../types';
import {
  invokeTauriCloseRecoveryWizardWindow,
  invokeTauriOpenRecoveryWizardWindow,
  isTauriDesktopRuntime
} from '../utils/nativeDriveEngine';
import {
  isEverydayWizardScenario,
  loadRecoveryReadOnlyLock,
  loadRecoveryUiMode,
  RECOVERY_READ_ONLY_LOCK_KEY,
  RECOVERY_UI_MODE_STORAGE_KEY,
  RECOVERY_WIZARD_LAUNCH_STORAGE_KEY,
  RecoveryWizardLaunchOptions,
  RecoveryWizardLaunchPayload,
  saveRecoveryReadOnlyLock,
  saveRecoveryUiMode
} from '../utils/recoveryUiMode';
import { safeStorage } from '../utils/safeStorage';
import type { WizardScenario } from '../utils/scanResultDocument';

export interface UseRecoveryWizardControllerOptions {
  locale: AppLocale;
  selectedDriveId: string;
  blocks: SectorBlock[];
  scanRecords: SavedScanRecord[];
  onOpenRecoveryWorkbenchTool: (tool: RecoveryToolTab) => void;
}

function readStandalonePayload(): Partial<RecoveryWizardLaunchPayload> | null {
  try {
    const raw = safeStorage.getItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<RecoveryWizardLaunchPayload>;
  } catch {
    return null;
  }
}

export function useRecoveryWizardController({
  locale,
  selectedDriveId,
  blocks,
  scanRecords,
  onOpenRecoveryWorkbenchTool
}: UseRecoveryWizardControllerOptions) {
  const en = locale === 'en';
  const [recoveryUiMode, setRecoveryUiMode] = useState<RecoveryUiMode>(() => loadRecoveryUiMode());
  const handleChangeRecoveryUiMode = useCallback((mode: RecoveryUiMode) => {
    setRecoveryUiMode(mode);
    saveRecoveryUiMode(mode);
  }, []);

  const [recoveryReadOnlyLock, setRecoveryReadOnlyLock] = useState<boolean>(() =>
    loadRecoveryReadOnlyLock()
  );
  const handleToggleRecoveryReadOnlyLock = useCallback(() => {
    setRecoveryReadOnlyLock(prev => {
      const next = !prev;
      saveRecoveryReadOnlyLock(next);
      return next;
    });
  }, []);
  const handleUnlockRecoveryReadOnlyLock = useCallback(() => {
    setRecoveryReadOnlyLock(false);
    saveRecoveryReadOnlyLock(false);
  }, []);

  const [isRecoveryWizardOpen, setIsRecoveryWizardOpen] = useState<boolean>(false);
  const [wizardPresetScenario, setWizardPresetScenario] = useState<WizardScenario | null>(null);
  const [wizardOpenUnlockOnLaunch, setWizardOpenUnlockOnLaunch] = useState<boolean>(false);
  const [wizardLaunchNonce, setWizardLaunchNonce] = useState<number>(0);

  const isWizardStandaloneEntry =
    typeof window !== 'undefined' &&
    ((window as unknown as { __DS_WINDOW_MODE__?: string }).__DS_WINDOW_MODE__ === 'recovery-wizard' ||
      new URLSearchParams(window.location.search).get('window') === 'recovery-wizard');

  const [isRecoveryWizardStandalone, setIsRecoveryWizardStandalone] = useState<boolean>(
    isWizardStandaloneEntry
  );
  const [standaloneWizardBadRanges, setStandaloneWizardBadRanges] = useState<
    Array<{ startLba: number; endLba: number }>
  >(() => {
    if (!isWizardStandaloneEntry) return [];
    const parsed = readStandalonePayload();
    return Array.isArray(parsed?.badSectorRanges) ? parsed.badSectorRanges : [];
  });
  const [standaloneWizardInitialDriveId, setStandaloneWizardInitialDriveId] = useState<string>(() => {
    if (!isWizardStandaloneEntry) return '';
    const parsed = readStandalonePayload();
    return typeof parsed?.selectedDriveId === 'string' ? parsed.selectedDriveId : '';
  });
  const [standaloneWizardInitialScenario, setStandaloneWizardInitialScenario] =
    useState<WizardScenario | null>(() => {
      if (!isWizardStandaloneEntry) return null;
      const parsed = readStandalonePayload();
      return parsed?.presetScenario ?? null;
    });
  const [standaloneWizardLaunchNonce, setStandaloneWizardLaunchNonce] = useState<number>(() => {
    if (!isWizardStandaloneEntry) return 0;
    const parsed = readStandalonePayload();
    return typeof parsed?.savedAt === 'number' ? parsed.savedAt : 0;
  });
  const [standaloneWizardOpenUnlockOnLaunch, setStandaloneWizardOpenUnlockOnLaunch] = useState<boolean>(() => {
    if (!isWizardStandaloneEntry) return false;
    const parsed = readStandalonePayload();
    return Boolean(parsed?.openVolumeUnlock);
  });

  useEffect(() => {
    const handleUiModeSync = (ev: StorageEvent) => {
      if (ev.key === RECOVERY_UI_MODE_STORAGE_KEY && (ev.newValue === 'easy' || ev.newValue === 'expert')) {
        setRecoveryUiMode(ev.newValue);
      }
      if (ev.key === RECOVERY_READ_ONLY_LOCK_KEY && (ev.newValue === 'true' || ev.newValue === 'false')) {
        setRecoveryReadOnlyLock(ev.newValue === 'true');
      }
      if (!isRecoveryWizardStandalone && ev.key === 'disk_scanner_open_workbench_tool' && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue) as { tool?: RecoveryToolTab };
          if (
            parsed.tool === 'hex' ||
            parsed.tool === 'cloner' ||
            parsed.tool === 'carving' ||
            parsed.tool === 'tracer' ||
            parsed.tool === 'repair'
          ) {
            setRecoveryUiMode('expert');
            saveRecoveryUiMode('expert');
            onOpenRecoveryWorkbenchTool(parsed.tool);
          }
        } catch {
          // ignore malformed payload
        }
      }
    };
    window.addEventListener('storage', handleUiModeSync);
    return () => window.removeEventListener('storage', handleUiModeSync);
  }, [isRecoveryWizardStandalone, onOpenRecoveryWorkbenchTool]);

  useEffect(() => {
    if (!isRecoveryWizardStandalone) return;
    document.title = en
      ? 'Comprehensive Data Recovery & Partition Wizard - Disk Bad Sector Scanner'
      : '통합 데이터 복구 및 파티션 마법사 - Disk Bad Sector Scanner';
    const handleLaunchSync = (ev: StorageEvent) => {
      if (ev.key !== RECOVERY_WIZARD_LAUNCH_STORAGE_KEY || !ev.newValue) return;
      try {
        const parsed = JSON.parse(ev.newValue) as Partial<RecoveryWizardLaunchPayload>;
        if (typeof parsed.selectedDriveId === 'string') {
          setStandaloneWizardInitialDriveId(parsed.selectedDriveId);
        }
        if (Array.isArray(parsed.badSectorRanges)) {
          setStandaloneWizardBadRanges(parsed.badSectorRanges);
        }
        if (parsed.uiMode === 'easy' || parsed.uiMode === 'expert') {
          setRecoveryUiMode(parsed.uiMode);
        }
        if (typeof parsed.readOnlyLocked === 'boolean') {
          setRecoveryReadOnlyLock(parsed.readOnlyLocked);
        }
        setStandaloneWizardInitialScenario(parsed.presetScenario ?? null);
        setStandaloneWizardOpenUnlockOnLaunch(Boolean(parsed.openVolumeUnlock));
        if (typeof parsed.savedAt === 'number') {
          setStandaloneWizardLaunchNonce(parsed.savedAt);
        }
      } catch {
        // Ignore malformed launch payload
      }
    };
    window.addEventListener('storage', handleLaunchSync);
    return () => window.removeEventListener('storage', handleLaunchSync);
  }, [isRecoveryWizardStandalone, en]);

  const wizardBadSectorRanges = useMemo(() => {
    const ranges: Array<{ startLba: number; endLba: number }> = [];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.status === 'bad' || b.status === 'critical') {
        ranges.push({ startLba: b.lba, endLba: b.endLba });
      }
    }
    for (const rec of scanRecords) {
      if (rec.driveId !== selectedDriveId || !rec.badLbaList) continue;
      for (const lba of rec.badLbaList) {
        ranges.push({ startLba: lba, endLba: lba });
      }
    }
    return ranges;
  }, [blocks, scanRecords, selectedDriveId]);

  const handleOpenRecoveryWizard = useCallback(
    (options?: RecoveryWizardLaunchOptions) => {
      const presetScenario = options?.presetScenario ?? null;
      const effectiveMode: RecoveryUiMode =
        presetScenario && !isEverydayWizardScenario(presetScenario)
          ? 'expert'
          : options?.uiMode ?? recoveryUiMode;

      if (effectiveMode !== recoveryUiMode || options?.uiMode) {
        setRecoveryUiMode(effectiveMode);
        saveRecoveryUiMode(effectiveMode);
      }

      const savedAt = Date.now();
      try {
        const payload: RecoveryWizardLaunchPayload = {
          selectedDriveId,
          badSectorRanges: wizardBadSectorRanges,
          presetScenario,
          uiMode: effectiveMode,
          readOnlyLocked: recoveryReadOnlyLock,
          openVolumeUnlock: Boolean(options?.openVolumeUnlock),
          savedAt
        };
        safeStorage.setItem(RECOVERY_WIZARD_LAUNCH_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage errors
      }

      if (isTauriDesktopRuntime()) {
        void invokeTauriOpenRecoveryWizardWindow(locale).then(opened => {
          if (!opened) {
            setWizardPresetScenario(presetScenario);
            setWizardOpenUnlockOnLaunch(Boolean(options?.openVolumeUnlock));
            setWizardLaunchNonce(prev => prev + 1);
            setIsRecoveryWizardOpen(true);
          }
        });
        return;
      }

      setWizardPresetScenario(presetScenario);
      setWizardOpenUnlockOnLaunch(Boolean(options?.openVolumeUnlock));
      setWizardLaunchNonce(prev => prev + 1);
      setIsRecoveryWizardOpen(true);
    },
    [selectedDriveId, wizardBadSectorRanges, locale, recoveryUiMode, recoveryReadOnlyLock]
  );

  const handleCloseStandaloneWizardWindow = useCallback(() => {
    if (isTauriDesktopRuntime()) {
      void invokeTauriCloseRecoveryWizardWindow().then(closed => {
        if (!closed) {
          try {
            window.close();
          } catch {
            // ignore
          }
          setIsRecoveryWizardStandalone(false);
        }
      });
      return;
    }
    if (typeof window !== 'undefined' && window.location.search.includes('window=recovery-wizard')) {
      const nextUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl || '/');
    }
    setIsRecoveryWizardStandalone(false);
  }, []);

  return {
    recoveryUiMode,
    setRecoveryUiMode,
    handleChangeRecoveryUiMode,
    recoveryReadOnlyLock,
    handleToggleRecoveryReadOnlyLock,
    handleUnlockRecoveryReadOnlyLock,
    isRecoveryWizardOpen,
    setIsRecoveryWizardOpen,
    wizardPresetScenario,
    wizardOpenUnlockOnLaunch,
    wizardLaunchNonce,
    isRecoveryWizardStandalone,
    standaloneWizardBadRanges,
    standaloneWizardInitialDriveId,
    standaloneWizardInitialScenario,
    standaloneWizardOpenUnlockOnLaunch,
    standaloneWizardLaunchNonce,
    wizardBadSectorRanges,
    handleOpenRecoveryWizard,
    handleCloseStandaloneWizardWindow
  };
}
