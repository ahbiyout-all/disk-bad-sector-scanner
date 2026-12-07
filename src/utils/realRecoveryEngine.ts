/**
 * @file realRecoveryEngine.ts
 * @brief Unified barrel module re-exporting the modularized Real Binary Recovery Engine.
 *        Implementation lives in ./recovery/{recoveryMediaIo,ntfsMftBinary,partitionScanner,signatureCarver,deletedFilesScanner,lbaTraceAndClone}.ts
 * @license Apache-2.0
 */

export * from "./recovery/recoveryMediaIo";
export * from "./recovery/ntfsMftBinary";
export * from "./recovery/partitionScanner";
export * from "./recovery/signatureCarver";
export * from "./recovery/deletedFilesScanner";
export * from "./recovery/lbaTraceAndClone";
