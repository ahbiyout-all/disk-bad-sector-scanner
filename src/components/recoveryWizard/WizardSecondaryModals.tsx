/**
 * @file WizardSecondaryModals.tsx
 * @brief Renders secondary modal dialogs launched from UserRecoveryWizardModal:
 *        RecoveryCompletionSummaryModal and volatile-RAM VolumeUnlockModal.
 * @license Apache-2.0
 */

import React from 'react';
import { AppLocale } from '../../types';
import {
  DecryptedVolumeOverlay,
  RawMediaTarget,
  RecoveredFileArtifact
} from '../../utils/realRecoveryEngine';
import { wipeAllDecryptedOverlays } from '../../utils/volumeCryptoDecryptor';
import {
  RecoveryCompletionSummaryModal,
  RecoverySummaryData
} from '../RecoveryCompletionSummaryModal';
import { VolumeUnlockModal } from '../VolumeUnlockModal';
import type { FriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';

export interface WizardSecondaryModalsProps {
  locale: AppLocale;
  step: number;
  sourceDiskInfo: FriendlyDiskLabel | null;
  isCompletionModalOpen: boolean;
  onCloseCompletionModal: () => void;
  completionSummaryData: RecoverySummaryData;
  recoveredArtifacts: RecoveredFileArtifact[];
  onExportJsonReport: () => void;
  onBatchDownloadAll: () => Promise<void>;
  onDownloadArtifact: (artifact: RecoveredFileArtifact) => Promise<void>;
  isUnlockModalOpen: boolean;
  onCloseUnlockModal: () => void;
  mediaTarget: RawMediaTarget | null;
  targetLabel: string;
  unlockedOverlays: DecryptedVolumeOverlay[];
  onSetUnlockedOverlays: React.Dispatch<React.SetStateAction<DecryptedVolumeOverlay[]>>;
  onAppendLog: (line: string) => void;
  onRunWizard: () => Promise<void>;
}

export const WizardSecondaryModals: React.FC<WizardSecondaryModalsProps> = ({
  locale,
  step,
  sourceDiskInfo,
  isCompletionModalOpen,
  onCloseCompletionModal,
  completionSummaryData,
  recoveredArtifacts,
  onExportJsonReport,
  onBatchDownloadAll,
  onDownloadArtifact,
  isUnlockModalOpen,
  onCloseUnlockModal,
  mediaTarget,
  targetLabel,
  unlockedOverlays,
  onSetUnlockedOverlays,
  onAppendLog,
  onRunWizard
}) => {
  return (
    <>
      {/* Recovery Completion Summary Modal */}
      <RecoveryCompletionSummaryModal
        isOpen={isCompletionModalOpen}
        onClose={onCloseCompletionModal}
        locale={locale}
        summaryData={
          sourceDiskInfo
            ? { ...completionSummaryData, driveModel: sourceDiskInfo.displayName }
            : completionSummaryData
        }
        onExportReport={onExportJsonReport}
        onOpenFolder={recoveredArtifacts.length > 0 ? () => void onBatchDownloadAll() : undefined}
        onDownloadItem={
          recoveredArtifacts.length > 0
            ? async (_idx, item) => {
                const match = recoveredArtifacts.find(a => a.id === item.id || a.name === item.name);
                if (match) await onDownloadArtifact(match);
              }
            : undefined
        }
      />

      {/* BitLocker / LUKS Encrypted Volume Unlock Modal (Volatile RAM Only) */}
      <VolumeUnlockModal
        isOpen={isUnlockModalOpen}
        onClose={onCloseUnlockModal}
        mediaTarget={mediaTarget}
        targetLabel={targetLabel}
        locale={locale}
        unlockedOverlays={unlockedOverlays}
        onVolumeUnlocked={overlay => {
          onSetUnlockedOverlays(prev => {
            const existing = prev.filter(o => o.volumeOffsetBytes === overlay.volumeOffsetBytes);
            wipeAllDecryptedOverlays(existing);
            return [...prev.filter(o => o.volumeOffsetBytes !== overlay.volumeOffsetBytes), overlay];
          });
          onAppendLog(
            `[Crypto Unlock] ${overlay.kind} volume unlocked in volatile RAM (${overlay.cipherSummary} · ${overlay.protectorSummary}).`
          );
        }}
        onLockOverlay={overlayId => {
          onSetUnlockedOverlays(prev => {
            const targetOv = prev.filter(o => o.id === overlayId);
            wipeAllDecryptedOverlays(targetOv);
            return prev.filter(o => o.id !== overlayId);
          });
          onAppendLog(
            `[Crypto Lock] Re-locked volume and zero-wiped key material from RAM.`
          );
        }}
        onLockAll={() => {
          onSetUnlockedOverlays(prev => {
            wipeAllDecryptedOverlays(prev);
            return [];
          });
          onAppendLog(
            `[Crypto Lock] All decrypted volume keys zero-wiped from RAM.`
          );
        }}
        onUnlockedAndStartScan={() => {
          if (step === 1 || step === 2 || step === 3 || step === 4) {
            void onRunWizard();
          }
        }}
      />
    </>
  );
};
