/**
 * @file DiskSentinelDeepRecover.h
 * @brief Dedicated High-Performance Deep Data Recovery & Extraction Shared Library
 * @details Pure C++17 standalone shared library (DiskSentinelDeepRecover.dll / libDiskSentinelDeepRecover.so)
 *          designed specifically for real end-to-end recovery execution:
 *          1. Direct 64-bit Win32 / POSIX Raw Media & Image File Streaming Session I/O
 *          2. Full NTFS ($MFT USA Fixup, Resident & Multi-Run $DATA), FAT32 (0xE5 + LFN + FAT1 Chain),
 *             and exFAT (0x85/0x05/0xC0/0xC1 + NoFatChain/FAT) Deleted File Recovery
 *          3. Full-Media Multi-Signature Streaming Carver with EOF Footer Verification (16+ Formats)
 *          4. Direct Artifact Extraction to Memory Buffer or Local Disk File Path (256KB Streaming)
 *          5. MBR/GPT Partition Table Sector Builder & Safe Image Patch/Read-Back Verifier
 * @license Apache-2.0
 */

#ifndef DISKSENTINEL_DEEP_RECOVER_H
#define DISKSENTINEL_DEEP_RECOVER_H

#include <stdint.h>
#include <stdbool.h>

#ifdef _WIN32
  #ifdef DSDR_EXPORTS
    #define DSDR_API extern "C" __declspec(dllexport)
  #else
    #define DSDR_API extern "C" __declspec(dllimport)
  #endif
  #define DSDR_CALL __stdcall
#else
  #define DSDR_API extern "C" __attribute__((visibility("default")))
  #define DSDR_CALL
#endif

#pragma pack(push, 8)

#define DSDR_CAP_DIRECT_MEDIA_IO  0x01U
#define DSDR_CAP_NTFS_DEEP        0x02U
#define DSDR_CAP_FAT32_EXFAT      0x04U
#define DSDR_CAP_STREAM_CARVE     0x08U
#define DSDR_CAP_DIRECT_EXPORT    0x10U
#define DSDR_CAP_PATCH_REBUILD    0x20U

typedef void* DSDRSessionHandle;

typedef enum {
    DSDR_FS_UNKNOWN = 0,
    DSDR_FS_NTFS    = 1,
    DSDR_FS_FAT32   = 2,
    DSDR_FS_EXFAT   = 3,
    DSDR_FS_CARVED  = 4,
    DSDR_FS_EXT4    = 5
} DSDRFilesystemKind;

typedef enum {
    DSDR_SRC_CARVED_SPAN   = 0,
    DSDR_SRC_NTFS_RESIDENT = 1,
    DSDR_SRC_NTFS_DATARUNS = 2,
    DSDR_SRC_FAT32_CHAIN   = 3,
    DSDR_SRC_EXFAT_CONTIG  = 4,
    DSDR_SRC_EXFAT_CHAIN   = 5,
    DSDR_SRC_NTFS_I30      = 6,
    DSDR_SRC_EXT4_EXTENT   = 7,
    DSDR_SRC_EXT4_DIRECT   = 8,
    DSDR_SRC_EXT4_JOURNAL  = 9
} DSDRArtifactSourceKind;

typedef enum {
    DSDR_VAL_UNVERIFIED       = 0,
    DSDR_VAL_VALID            = 1,
    DSDR_VAL_TRUNCATED_FOOTER = 2,
    DSDR_VAL_ZERO_PADDED      = 3,
    DSDR_VAL_HEADER_ONLY      = 4
} DSDRContainerValidationState;

typedef enum {
    DSDR_DEPTH_STANDARD = 0,
    DSDR_DEPTH_DEEP     = 1,
    DSDR_DEPTH_FULL     = 2
} DSDRScanDepthMode;

#define DSDR_DEPTH_FLAG_NO_CARVE   0x100U
#define DSDR_DEPTH_FLAG_NO_JOURNAL 0x200U

typedef enum {
    DSDR_COLLISION_INTACT             = 0,
    DSDR_COLLISION_PARTIAL            = 1,
    DSDR_COLLISION_OVERWRITTEN        = 2,
    DSDR_COLLISION_BAD_SECTOR_OVERLAP = 3,
    DSDR_COLLISION_CARVED_UNALLOCATED = 4
} DSDRCollisionState;

#define DSDR_JFLAG_MFT_RECORD     0x01U
#define DSDR_JFLAG_USNJRNL        0x02U
#define DSDR_JFLAG_LOGFILE        0x04U
#define DSDR_JFLAG_ORPHAN_DIR     0x08U
#define DSDR_JFLAG_FAT32_DEL_DIR  0x10U
#define DSDR_JFLAG_EXFAT_DEL_DIR  0x20U
#define DSDR_JFLAG_CARVED_UNALLOC 0x40U
#define DSDR_JFLAG_NTFS_I30       0x80U
#define DSDR_JFLAG_EXT4_JOURNAL   0x100U

typedef struct {
    char     version[32];
    uint32_t capabilityMask;
    uint8_t  selfTestPassed;
    uint8_t  reserved0[3];
    uint32_t supportedSignatureCount;
    uint32_t selfTestCrc32;
} DSDREngineInfo;

typedef struct {
    uint64_t totalBytes;
    uint64_t totalSectors;
    uint32_t sectorSize;
    uint8_t  isPhysicalDrive;
    uint8_t  isWritable;
    uint8_t  reserved0[2];
} DSDRMediaGeometry;

typedef struct {
    uint32_t percent;
    uint32_t aborted;
    uint64_t processedUnits;
    uint64_t totalUnits;
    uint32_t foundCount;
    uint32_t stageCode;
    char     statusMessage[160];
} DSDRSessionProgress;

typedef struct {
    uint32_t index;
    uint32_t schemeCode; // 1 = MBR, 2 = GPT, 3 = VBR_ORPHAN
    uint32_t fsKind;     // DSDRFilesystemKind
    uint8_t  mbrTypeByte;
    uint8_t  vbrValid;
    uint8_t  is4kAligned;
    uint8_t  reserved0;
    uint64_t startLba;
    uint64_t endLba;
    uint64_t sectorCount;
    char     filesystemName[32];
    char     statusLabel[64];
} DSDRPartitionEntry;

typedef struct {
    uint32_t lcnStart;
    uint32_t clusterCount;
} DSDRClusterRunCompact;

#define DSDR_MAX_INLINE_RUNS 16

typedef struct {
    uint32_t artifactIndex;
    uint32_t fsKind;          // DSDRFilesystemKind
    uint32_t sourceKind;      // DSDRArtifactSourceKind
    uint32_t confidencePct;
    uint8_t  footerVerified;
    uint8_t  isDeleted;
    uint8_t  isDirectory;
    uint8_t  reserved0;
    uint64_t sizeBytes;
    uint64_t offsetBytes;
    uint64_t startLba;
    uint64_t partitionStartLba;
    uint32_t bytesPerSector;
    uint32_t sectorsPerCluster;
    uint32_t fatStartSector;  // Relative to partitionStartLba
    uint32_t clusterHeapSector; // Relative to partitionStartLba
    uint32_t firstCluster;
    uint32_t mftRecordNumber;
    uint32_t crc32;
    double   shannonEntropy;
    uint32_t runCount;
    DSDRClusterRunCompact runs[DSDR_MAX_INLINE_RUNS];
    char     fileNameUtf8[192];
    char     fullPathUtf8[256];
    char     extension[16];
    char     sourceMethod[64];
    uint32_t journalFlags;
    uint64_t deletedTimestampUnix;
    uint32_t collisionState;    // DSDRCollisionState
    uint32_t conflictPct;
    char     conflictHintUtf8[64];
    uint32_t validationState;   // DSDRContainerValidationState
    uint32_t zeroPaddedSectors; // Number of unreadable sectors zero-padded during recovery
} DSDRArtifactDescriptor;

DSDR_API bool DSDR_CALL DSDR_GetEngineInfo(DSDREngineInfo* outInfo);

DSDR_API bool DSDR_CALL DSDR_OpenMediaSession(
    const char* utf8TargetPath,
    uint32_t sectorSizeHint,
    uint8_t writable,
    DSDRSessionHandle* outHandle
);

DSDR_API bool DSDR_CALL DSDR_SetSessionLbaBounds(
    DSDRSessionHandle handle,
    uint64_t startLba,
    uint64_t endLba
);

DSDR_API bool DSDR_CALL DSDR_GetMediaGeometry(
    DSDRSessionHandle handle,
    DSDRMediaGeometry* outGeom
);

DSDR_API void DSDR_CALL DSDR_CloseMediaSession(DSDRSessionHandle handle);

DSDR_API bool DSDR_CALL DSDR_AbortSession(DSDRSessionHandle handle);

DSDR_API bool DSDR_CALL DSDR_GetSessionProgress(
    DSDRSessionHandle handle,
    DSDRSessionProgress* outProgress
);

DSDR_API bool DSDR_CALL DSDR_ScanPartitionsAndVbr(
    DSDRSessionHandle handle,
    DSDRPartitionEntry* outParts,
    uint32_t maxParts,
    uint32_t* outCount
);

DSDR_API bool DSDR_CALL DSDR_ScanDeletedFilesystemArtifacts(
    DSDRSessionHandle handle,
    uint32_t depthMode,
    DSDRArtifactDescriptor* outArtifacts,
    uint32_t maxArtifacts,
    uint32_t* outCount,
    uint64_t* outEntriesScanned
);

DSDR_API bool DSDR_CALL DSDR_ScanSignatureCarving(
    DSDRSessionHandle handle,
    uint64_t maxScanBytes,
    DSDRArtifactDescriptor* outArtifacts,
    uint32_t maxArtifacts,
    uint32_t* outCount,
    uint64_t* outBytesScanned
);

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToBuffer(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    uint8_t* outBuffer,
    uint32_t maxBufferBytes,
    uint32_t* outBytesWritten
);

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToBufferWithReport(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    uint8_t* outBuffer,
    uint32_t maxBufferBytes,
    uint32_t* outBytesWritten,
    uint32_t* outZeroPaddedSectors,
    uint32_t* outValidationState
);

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToFile(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    const char* destFilePathUtf8,
    uint64_t* outBytesWritten
);

DSDR_API bool DSDR_CALL DSDR_BuildMbrRecoverySector(
    const DSDRPartitionEntry* parts,
    uint32_t partCount,
    const uint8_t* existingLba0OrNull,
    uint8_t* outSector512
);

DSDR_API bool DSDR_CALL DSDR_WriteImageSectorAndVerify(
    DSDRSessionHandle handle,
    uint64_t startLba,
    const uint8_t* dataBytes,
    uint32_t byteLength,
    uint32_t* outVerifiedCrc32
);

#pragma pack(pop)

#endif // DISKSENTINEL_DEEP_RECOVER_H
