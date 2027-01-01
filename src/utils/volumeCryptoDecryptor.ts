/**
 * @file volumeCryptoDecryptor.ts
 * @brief Re-export facade for modular cryptographic volume decryption engines under ./volumeCrypto/*.
 * @license Apache-2.0
 */

export {
  wipeBytes,
  constantTimeEqual,
  sha256,
  AesCipher,
  xtsEncryptSector,
  xtsDecryptSector,
  aesCbcEncryptSector,
  aesCbcDecryptSector,
  aesCcmEncrypt,
  aesCcmDecryptAndVerify,
  bytesToHex
} from "./volumeCrypto/cryptoPrimitives";

export {
  validateBitLockerRecoveryPassword,
  encodeBitLockerRecoveryPasswordFromKey,
  deriveBitLockerPassphraseBaseHash,
  stretchBitLockerKey,
  inspectBitLockerVolumeHeader,
  unlockBitLockerVolume,
  type BitLockerRecoveryKeyValidation,
  type BitLockerVmkInfo,
  type BitLockerHeaderSummary
} from "./volumeCrypto/bitlockerEngine";

export {
  pbkdf2Derive,
  afMerge,
  afSplit,
  inspectLuksVolumeHeader,
  unlockLuksVolume,
  type LuksKeyslotInfo,
  type LuksHeaderSummary
} from "./volumeCrypto/luksEngine";

export {
  unlockVeraCryptVolume,
  inspectEncryptedVolumesOnTarget,
  createDecryptedMediaTarget,
  wipeAllDecryptedOverlays,
  type DetectedEncryptedVolumeCandidate
} from "./volumeCrypto/veracryptAndScanner";
