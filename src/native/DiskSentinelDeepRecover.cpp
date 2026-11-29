/**
 * @file DiskSentinelDeepRecover.cpp
 * @brief Dedicated High-Performance Deep Data Recovery & Extraction Shared Library
 * @details Pure C++17 implementation of:
 *          - 64-bit Win32 / POSIX raw disk and image file I/O
 *          - MBR / GPT / Orphan VBR (NTFS, FAT32, exFAT) discovery & MBR rebuild
 *          - NTFS $MFT USA Fixup + Resident/Non-Resident Data Run extraction
 *          - FAT32 0xE5 + UTF-16 LFN + FAT1 cluster chain traversal
 *          - exFAT 0x85/0x05/0xC0/0xC1 + NoFatChain & FAT chain traversal
 *          - Multi-signature 1MB streaming carver with EOF boundary verification
 *          - Streaming direct-to-file recovery output & CRC32 read-back image patching
 * @license Apache-2.0
 */

#ifndef DSDR_EXPORTS
#define DSDR_EXPORTS
#endif
#include "DiskSentinelDeepRecover.h"

static_assert(sizeof(DSDRArtifactDescriptor) == 840, "DSDRArtifactDescriptor ABI layout must be 840 bytes");

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <queue>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>

#ifdef _WIN32
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
  #include <winioctl.h>
#else
  #include <errno.h>
  #include <fcntl.h>
  #include <sys/stat.h>
  #include <unistd.h>
#endif

namespace {

static void dsdr_strcpy(char* dst, const char* src, size_t dstSize) {
    if (!dst || dstSize == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t i = 0;
    while (i + 1 < dstSize && src[i] != '\0') {
        dst[i] = src[i];
        ++i;
    }
    dst[i] = '\0';
}

struct DSDRCrc32Table {
    uint32_t t[256];
    DSDRCrc32Table() {
        for (uint32_t i = 0; i < 256; ++i) {
            uint32_t c = i;
            for (int k = 0; k < 8; ++k) {
                c = (c >> 1) ^ ((c & 1U) ? 0xEDB88320U : 0U);
            }
            t[i] = c;
        }
    }
};

static const DSDRCrc32Table& dsdr_crc_table() {
    static const DSDRCrc32Table s_tbl;
    return s_tbl;
}

static uint32_t dsdr_crc32_ieee(const uint8_t* data, uint32_t len) {
    if (!data || len == 0) return 0U;
    const DSDRCrc32Table& tbl = dsdr_crc_table();
    uint32_t crc = 0xFFFFFFFFU;
    for (uint32_t i = 0; i < len; ++i) {
        crc = tbl.t[(crc ^ data[i]) & 0xFFU] ^ (crc >> 8);
    }
    return ~crc;
}

static inline uint16_t u16le(const uint8_t* b, size_t off) {
    return static_cast<uint16_t>(b[off]) | (static_cast<uint16_t>(b[off + 1]) << 8);
}

static inline uint32_t u32le(const uint8_t* b, size_t off) {
    return static_cast<uint32_t>(b[off]) |
           (static_cast<uint32_t>(b[off + 1]) << 8) |
           (static_cast<uint32_t>(b[off + 2]) << 16) |
           (static_cast<uint32_t>(b[off + 3]) << 24);
}

static inline uint64_t u64le(const uint8_t* b, size_t off) {
    return static_cast<uint64_t>(u32le(b, off)) |
           (static_cast<uint64_t>(u32le(b, off + 4)) << 32);
}

static inline void write_u16le(uint8_t* b, size_t off, uint16_t v) {
    b[off] = static_cast<uint8_t>(v & 0xFFU);
    b[off + 1] = static_cast<uint8_t>((v >> 8) & 0xFFU);
}

static inline void write_u32le(uint8_t* b, size_t off, uint32_t v) {
    b[off] = static_cast<uint8_t>(v & 0xFFU);
    b[off + 1] = static_cast<uint8_t>((v >> 8) & 0xFFU);
    b[off + 2] = static_cast<uint8_t>((v >> 16) & 0xFFU);
    b[off + 3] = static_cast<uint8_t>((v >> 24) & 0xFFU);
}

static uint64_t read_uvarint_le(const uint8_t* b, size_t off, int len) {
    uint64_t v = 0;
    for (int i = 0; i < len && i < 8; ++i) {
        v |= (static_cast<uint64_t>(b[off + i]) << (i * 8));
    }
    return v;
}

static int64_t read_svarint_le(const uint8_t* b, size_t off, int len) {
    if (len <= 0 || len > 8) return 0;
    uint64_t v = read_uvarint_le(b, off, len);
    if (len < 8 && (b[off + len - 1] & 0x80U) != 0U) {
        v |= (~0ULL << (len * 8));
    }
    return static_cast<int64_t>(v);
}

static std::string utf16le_to_utf8(const uint8_t* buf, size_t byteOff, size_t charCount, size_t boundEnd) {
    if (byteOff >= boundEnd || charCount == 0) return "";
    size_t maxChars = std::min(charCount, (boundEnd - byteOff) / 2);
    std::string out;
    out.reserve(maxChars * 2);
    for (size_t i = 0; i < maxChars; ++i) {
        uint16_t ch = u16le(buf, byteOff + i * 2);
        if (ch == 0 || ch == 0xFFFFU) break;
        if (ch < 0x80U) {
            out.push_back(static_cast<char>(ch));
        } else if (ch < 0x800U) {
            out.push_back(static_cast<char>(0xC0U | (ch >> 6)));
            out.push_back(static_cast<char>(0x80U | (ch & 0x3FU)));
        } else {
            out.push_back(static_cast<char>(0xE0U | (ch >> 12)));
            out.push_back(static_cast<char>(0x80U | ((ch >> 6) & 0x3FU)));
            out.push_back(static_cast<char>(0x80U | (ch & 0x3FU)));
        }
    }
    return out;
}

static std::string extract_ext_lower(const std::string& name) {
    size_t dot = name.find_last_of('.');
    if (dot == std::string::npos || dot + 1 >= name.size()) return "bin";
    std::string ext = name.substr(dot + 1);
    for (char& c : ext) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    if (ext.size() > 15) ext.resize(15);
    return ext;
}

static double compute_entropy(const uint8_t* data, size_t len) {
    if (!data || len == 0) return 0.0;
    uint32_t hist[256] = {};
    for (size_t i = 0; i < len; ++i) hist[data[i]]++;
    double ent = 0.0;
    const double inv = 1.0 / static_cast<double>(len);
    for (int i = 0; i < 256; ++i) {
        if (hist[i] > 0) {
            double p = static_cast<double>(hist[i]) * inv;
            ent -= p * std::log2(p);
        }
    }
    return ent < 0.0 ? 0.0 : ent;
}

struct MediaSession {
    std::string pathUtf8;
    uint64_t totalBytes = 0;
    uint64_t totalSectors = 0;
    uint32_t sectorSize = 512;
    bool isPhysicalDrive = false;
    bool isWritable = false;

#ifdef _WIN32
    HANDLE hFile = INVALID_HANDLE_VALUE;
#else
    int fd = -1;
#endif

    std::mutex ioMutex;
    std::mutex progMutex;
    std::atomic<bool> aborted{false};
    DSDRSessionProgress progress{};

    void set_progress(uint32_t pct, uint64_t proc, uint64_t tot, uint32_t found, uint32_t stage, const char* msg) {
        std::lock_guard<std::mutex> lk(progMutex);
        progress.percent = pct > 100 ? 100 : pct;
        progress.aborted = aborted.load(std::memory_order_relaxed) ? 1U : 0U;
        progress.processedUnits = proc;
        progress.totalUnits = tot;
        progress.foundCount = found;
        progress.stageCode = stage;
        dsdr_strcpy(progress.statusMessage, msg ? msg : "", sizeof(progress.statusMessage));
    }

    bool read_range(uint64_t byteOffset, uint32_t length, std::vector<uint8_t>& out) {
        out.clear();
        if (length == 0 || byteOffset >= totalBytes) return false;
        uint64_t safeLen = std::min<uint64_t>(length, totalBytes - byteOffset);
        if (safeLen == 0) return false;

        std::lock_guard<std::mutex> lk(ioMutex);

        // For physical drives on Win32, align reads to sectorSize
        uint64_t alignedOff = byteOffset;
        uint32_t intraSkip = 0;
        uint64_t alignedLen = safeLen;
        if (isPhysicalDrive && sectorSize >= 512) {
            alignedOff = (byteOffset / sectorSize) * sectorSize;
            intraSkip = static_cast<uint32_t>(byteOffset - alignedOff);
            uint64_t totalNeed = intraSkip + safeLen;
            alignedLen = ((totalNeed + sectorSize - 1) / sectorSize) * sectorSize;
        }

        std::vector<uint8_t> tmp(static_cast<size_t>(alignedLen), 0);
        uint64_t totalRead = 0;

#ifdef _WIN32
        if (hFile == INVALID_HANDLE_VALUE) return false;
        LARGE_INTEGER li{};
        li.QuadPart = static_cast<LONGLONG>(alignedOff);
        if (!SetFilePointerEx(hFile, li, nullptr, FILE_BEGIN)) return false;
        while (totalRead < alignedLen) {
            DWORD chunk = static_cast<DWORD>(std::min<uint64_t>(1024ULL * 1024ULL, alignedLen - totalRead));
            DWORD got = 0;
            if (!ReadFile(hFile, tmp.data() + totalRead, chunk, &got, nullptr) || got == 0) {
                break;
            }
            totalRead += got;
        }
#else
        if (fd < 0) return false;
        while (totalRead < alignedLen) {
            size_t chunk = static_cast<size_t>(std::min<uint64_t>(1024ULL * 1024ULL, alignedLen - totalRead));
            ssize_t got = ::pread(fd, tmp.data() + totalRead, chunk, static_cast<off_t>(alignedOff + totalRead));
            if (got <= 0) break;
            totalRead += static_cast<uint64_t>(got);
        }
#endif

        if (totalRead <= intraSkip) return false;
        size_t copyBytes = static_cast<size_t>(std::min<uint64_t>(safeLen, totalRead - intraSkip));
        out.assign(tmp.begin() + intraSkip, tmp.begin() + intraSkip + copyBytes);
        return !out.empty();
    }

    bool write_range(uint64_t byteOffset, const uint8_t* data, uint32_t length) {
        if (!isWritable || isPhysicalDrive || !data || length == 0) return false;
        if (byteOffset + length > totalBytes) return false;
        std::lock_guard<std::mutex> lk(ioMutex);

        uint64_t written = 0;
#ifdef _WIN32
        if (hFile == INVALID_HANDLE_VALUE) return false;
        LARGE_INTEGER li{};
        li.QuadPart = static_cast<LONGLONG>(byteOffset);
        if (!SetFilePointerEx(hFile, li, nullptr, FILE_BEGIN)) return false;
        while (written < length) {
            DWORD chunk = static_cast<DWORD>(std::min<uint64_t>(1024ULL * 1024ULL, length - written));
            DWORD put = 0;
            if (!WriteFile(hFile, data + written, chunk, &put, nullptr) || put == 0) return false;
            written += put;
        }
        FlushFileBuffers(hFile);
#else
        if (fd < 0) return false;
        while (written < length) {
            size_t chunk = static_cast<size_t>(std::min<uint64_t>(1024ULL * 1024ULL, length - written));
            ssize_t put = ::pwrite(fd, data + written, chunk, static_cast<off_t>(byteOffset + written));
            if (put <= 0) return false;
            written += static_cast<uint64_t>(put);
        }
        ::fsync(fd);
#endif
        return written == length;
    }

    ~MediaSession() {
#ifdef _WIN32
        if (hFile != INVALID_HANDLE_VALUE) {
            CloseHandle(hFile);
            hFile = INVALID_HANDLE_VALUE;
        }
#else
        if (fd >= 0) {
            ::close(fd);
            fd = -1;
        }
#endif
    }
};

struct VbrSummary {
    DSDRFilesystemKind fs = DSDR_FS_UNKNOWN;
    uint32_t bytesPerSector = 512;
    uint32_t sectorsPerCluster = 8;
    uint64_t totalSectors = 0;
    bool signatureValid = false;
};

static bool detect_vbr(const uint8_t* sec, size_t len, VbrSummary& out) {
    if (!sec || len < 512) return false;
    bool sigOk = (sec[510] == 0x55U && sec[511] == 0xAAU);
    if (!sigOk) return false;

    if (std::memcmp(sec + 3, "NTFS", 4) == 0) {
        out.fs = DSDR_FS_NTFS;
        out.bytesPerSector = u16le(sec, 11);
        if (out.bytesPerSector < 512) out.bytesPerSector = 512;
        out.sectorsPerCluster = sec[13] ? sec[13] : 8;
        out.totalSectors = u64le(sec, 0x28);
        out.signatureValid = true;
        return true;
    }
    if (std::memcmp(sec + 3, "EXFAT   ", 8) == 0) {
        out.fs = DSDR_FS_EXFAT;
        uint8_t bpsShift = sec[108] >= 9 && sec[108] <= 12 ? sec[108] : 9;
        uint8_t spcShift = sec[109] <= 20 ? sec[109] : 3;
        out.bytesPerSector = 1U << bpsShift;
        out.sectorsPerCluster = 1U << spcShift;
        out.totalSectors = u64le(sec, 72);
        out.signatureValid = true;
        return true;
    }
    if (std::memcmp(sec + 82, "FAT32", 5) == 0) {
        out.fs = DSDR_FS_FAT32;
        out.bytesPerSector = u16le(sec, 11);
        if (out.bytesPerSector < 512) out.bytesPerSector = 512;
        out.sectorsPerCluster = sec[13] ? sec[13] : 8;
        uint32_t s32 = u32le(sec, 32);
        out.totalSectors = s32 ? s32 : u16le(sec, 19);
        out.signatureValid = true;
        return true;
    }
    return false;
}

static uint64_t filetime_to_unix(uint64_t ft) {
    if (ft < 116444736000000000ULL) return 0ULL;
    return (ft - 116444736000000000ULL) / 10000000ULL;
}

static bool apply_ntfs_usa_fixup(uint8_t* rec, size_t len) {
    if (len < 512 || std::memcmp(rec, "FILE", 4) != 0) return false;
    uint16_t usaOff = u16le(rec, 4);
    uint16_t usaCnt = u16le(rec, 6);
    if (usaOff < 42 || usaCnt < 2 || static_cast<size_t>(usaOff) + usaCnt * 2U > len) return false;
    uint8_t usn0 = rec[usaOff];
    uint8_t usn1 = rec[usaOff + 1];
    for (uint16_t s = 1; s < usaCnt; ++s) {
        size_t secEnd = static_cast<size_t>(s) * 512U - 2U;
        if (secEnd + 1 >= len) break;
        if (rec[secEnd] == usn0 && rec[secEnd + 1] == usn1) {
            rec[secEnd] = rec[usaOff + s * 2U];
            rec[secEnd + 1] = rec[usaOff + s * 2U + 1U];
        }
    }
    return true;
}

struct ParsedMftRec {
    uint32_t recNum = 0;
    uint32_t parentRecNum = 5;
    bool inUse = false;
    bool isDir = false;
    bool isResident = false;
    uint64_t fileSize = 0;
    uint64_t mftRecordByteOffset = 0;
    uint64_t stdModTimeUnix = 0;
    std::string fileName;
    int bestNamespace = -1;
    std::vector<uint8_t> residentBytes;
    std::vector<DSDRClusterRunCompact> runs;
    std::vector<DSDRClusterRunCompact> usnJRuns;
    uint64_t usnJSize = 0;
};

static bool parse_ntfs_record(const uint8_t* raw, size_t len, uint32_t hintIdx, ParsedMftRec& out) {
    if (len < 512 || std::memcmp(raw, "FILE", 4) != 0) return false;
    std::vector<uint8_t> buf(raw, raw + len);
    if (!apply_ntfs_usa_fixup(buf.data(), buf.size())) return false;

    uint16_t flags = u16le(buf.data(), 22);
    out.inUse = (flags & 0x01U) != 0U;
    out.isDir = (flags & 0x02U) != 0U;
    uint16_t firstAttr = u16le(buf.data(), 20);
    uint32_t usedBytes = std::min<uint32_t>(static_cast<uint32_t>(buf.size()), u32le(buf.data(), 24) ? u32le(buf.data(), 24) : static_cast<uint32_t>(buf.size()));
    uint32_t selfIdx = u32le(buf.data(), 44);
    out.recNum = selfIdx ? selfIdx : hintIdx;

    auto decodeRunsFromAttr = [&](size_t off, uint32_t attrLen, std::vector<DSDRClusterRunCompact>& targetRuns) {
        if (attrLen < 64) return;
        uint16_t runRel = u16le(buf.data(), off + 32);
        if (runRel < 64 || off + runRel >= off + attrLen) return;
        size_t p = off + runRel;
        size_t maxE = off + attrLen;
        int64_t prevLcn = 0;
        while (p < maxE) {
            uint8_t hdr = buf[p++];
            if (hdr == 0) break;
            int lenSz = hdr & 0x0F;
            int offSz = (hdr >> 4) & 0x0F;
            if (lenSz == 0 || p + lenSz + offSz > maxE) break;
            uint64_t cCnt = read_uvarint_le(buf.data(), p, lenSz);
            p += lenSz;
            int64_t delta = offSz > 0 ? read_svarint_le(buf.data(), p, offSz) : 0;
            p += offSz;
            if (offSz > 0 && cCnt > 0) {
                int64_t lcn = prevLcn + delta;
                prevLcn = lcn;
                if (lcn >= 0) {
                    DSDRClusterRunCompact cr{};
                    cr.lcnStart = static_cast<uint32_t>(lcn);
                    cr.clusterCount = static_cast<uint32_t>(cCnt);
                    targetRuns.push_back(cr);
                }
            }
        }
    };

    size_t off = firstAttr;
    while (off + 16 <= usedBytes) {
        uint32_t attrType = u32le(buf.data(), off);
        if (attrType == 0xFFFFFFFFU || attrType == 0) break;
        uint32_t attrLen = u32le(buf.data(), off + 4);
        if (attrLen < 16 || off + attrLen > usedBytes) break;
        bool nonRes = buf[off + 8] != 0;

        if (attrType == 0x10U && !nonRes) {
            uint32_t cLen = u32le(buf.data(), off + 16);
            size_t cOff = off + u16le(buf.data(), off + 20);
            if (cLen >= 32 && cOff + 32 <= off + attrLen) {
                uint64_t modFt = u64le(buf.data(), cOff + 8);
                uint64_t mftChgFt = u64le(buf.data(), cOff + 16);
                out.stdModTimeUnix = filetime_to_unix(mftChgFt > 0 ? mftChgFt : modFt);
            }
        } else if (attrType == 0x30U && !nonRes) {
            uint32_t cLen = u32le(buf.data(), off + 16);
            size_t cOff = off + u16le(buf.data(), off + 20);
            if (cLen >= 66 && cOff + 66 <= off + attrLen) {
                uint32_t pRec = u32le(buf.data(), cOff);
                uint64_t realSize = u64le(buf.data(), cOff + 48);
                uint8_t nameLen = buf[cOff + 64];
                uint8_t ns = buf[cOff + 65];
                auto rank = [](int n) { return (n == 1 || n == 3) ? 3 : (n == 0 ? 2 : 1); };
                std::string nm = utf16le_to_utf8(buf.data(), cOff + 66, nameLen, off + attrLen);
                if (!nm.empty() && rank(ns) >= rank(out.bestNamespace)) {
                    out.fileName = nm;
                    out.bestNamespace = ns;
                    out.parentRecNum = pRec;
                    if (out.fileSize == 0 && realSize > 0) out.fileSize = realSize;
                    if (out.stdModTimeUnix == 0) {
                        uint64_t fnMftFt = u64le(buf.data(), cOff + 24);
                        out.stdModTimeUnix = filetime_to_unix(fnMftFt);
                    }
                }
            }
        } else if (attrType == 0x80U) {
            uint8_t attrNameLen = buf[off + 9];
            if (attrNameLen == 0) {
                if (!nonRes) {
                    out.isResident = true;
                    uint32_t rLen = u32le(buf.data(), off + 16);
                    size_t rOff = off + u16le(buf.data(), off + 20);
                    if (rLen > 0 && rOff + rLen <= off + attrLen) {
                        out.fileSize = rLen;
                        out.residentBytes.assign(buf.begin() + rOff, buf.begin() + rOff + rLen);
                    }
                } else if (attrLen >= 64) {
                    uint64_t realSize = u64le(buf.data(), off + 48);
                    if (realSize > 0) out.fileSize = realSize;
                    decodeRunsFromAttr(off, attrLen, out.runs);
                }
            } else if (attrNameLen == 2 && nonRes && attrLen >= 64) {
                uint16_t attrNameOff = u16le(buf.data(), off + 10);
                std::string sName = utf16le_to_utf8(buf.data(), off + attrNameOff, attrNameLen, off + attrLen);
                if (sName == "$J") {
                    out.usnJSize = u64le(buf.data(), off + 48);
                    decodeRunsFromAttr(off, attrLen, out.usnJRuns);
                }
            }
        }
        off += attrLen;
    }
    return true;
}

struct LcnInterval {
    uint64_t start = 0;
    uint64_t end = 0; // exclusive
};

static void merge_lcn_intervals(std::vector<LcnInterval>& intervals) {
    if (intervals.empty()) return;
    std::sort(intervals.begin(), intervals.end(), [](const LcnInterval& a, const LcnInterval& b) {
        return a.start < b.start || (a.start == b.start && a.end < b.end);
    });
    size_t writeIdx = 0;
    for (size_t i = 1; i < intervals.size(); ++i) {
        if (intervals[i].start <= intervals[writeIdx].end) {
            if (intervals[i].end > intervals[writeIdx].end) {
                intervals[writeIdx].end = intervals[i].end;
            }
        } else {
            intervals[++writeIdx] = intervals[i];
        }
    }
    intervals.resize(writeIdx + 1);
}

static bool lcn_in_intervals(const std::vector<LcnInterval>& merged, uint64_t lcn) {
    if (merged.empty()) return false;
    auto it = std::upper_bound(merged.begin(), merged.end(), lcn, [](uint64_t val, const LcnInterval& iv) {
        return val < iv.start;
    });
    if (it == merged.begin()) return false;
    --it;
    return lcn >= it->start && lcn < it->end;
}

class NtfsBitmapProbe {
public:
    NtfsBitmapProbe(MediaSession* s, uint64_t pStartLba, uint32_t bpsVal, uint32_t spcVal, const std::vector<DSDRClusterRunCompact>& runs)
        : sess(s), partStartLba(pStartLba), bps(bpsVal), spc(spcVal), bitmapRuns(runs) {
        available = (sess != nullptr && bps > 0 && spc > 0 && !bitmapRuns.empty());
    }

    bool is_valid() const { return available; }

    bool is_cluster_allocated(uint64_t lcn, bool& outBit) {
        outBit = false;
        if (!available) return false;
        uint64_t byteOff = lcn >> 3;
        uint8_t bitMask = static_cast<uint8_t>(1U << (lcn & 7U));
        uint64_t pageIdx = byteOff / 4096ULL;
        auto it = pageCache.find(pageIdx);
        if (it == pageCache.end()) {
            std::vector<uint8_t> page;
            if (!read_virtual_slice(pageIdx * 4096ULL, 4096U, page)) {
                return false;
            }
            it = pageCache.emplace(pageIdx, std::move(page)).first;
        }
        size_t inPage = static_cast<size_t>(byteOff % 4096ULL);
        if (inPage >= it->second.size()) return false;
        outBit = (it->second[inPage] & bitMask) != 0U;
        return true;
    }

private:
    bool read_virtual_slice(uint64_t vOff, uint32_t len, std::vector<uint8_t>& out) {
        uint64_t clusBytes = static_cast<uint64_t>(bps) * spc;
        uint64_t curV = 0;
        for (const auto& r : bitmapRuns) {
            uint64_t runBytes = static_cast<uint64_t>(r.clusterCount) * clusBytes;
            if (vOff < curV + runBytes) {
                uint64_t intra = vOff - curV;
                uint32_t take = static_cast<uint32_t>(std::min<uint64_t>(len, runBytes - intra));
                uint64_t diskOff = partStartLba * bps + static_cast<uint64_t>(r.lcnStart) * clusBytes + intra;
                return sess->read_range(diskOff, take, out);
            }
            curV += runBytes;
        }
        return false;
    }

    MediaSession* sess = nullptr;
    uint64_t partStartLba = 0;
    uint32_t bps = 512;
    uint32_t spc = 8;
    bool available = false;
    std::vector<DSDRClusterRunCompact> bitmapRuns;
    std::unordered_map<uint64_t, std::vector<uint8_t>> pageCache;
};

struct UsnJournalHit {
    uint32_t mftRecNum = 0;
    uint32_t parentRecNum = 5;
    uint64_t timestampUnix = 0;
    uint32_t reason = 0;
    std::string fileName;
};

static void scan_usnjrnl_j_records(
    MediaSession* sess,
    uint64_t partStartLba,
    uint32_t bps,
    uint32_t spc,
    const std::vector<DSDRClusterRunCompact>& jRuns,
    uint64_t maxBytesBudget,
    std::unordered_map<uint32_t, UsnJournalHit>& outByMftRec
) {
    if (!sess || jRuns.empty() || bps == 0 || spc == 0) return;
    uint64_t clusBytes = static_cast<uint64_t>(bps) * spc;
    uint64_t scanned = 0;

    // Scan from most recent runs backward so newest deletions take precedence
    for (auto it = jRuns.rbegin(); it != jRuns.rend() && scanned < maxBytesBudget; ++it) {
        if (sess->aborted.load(std::memory_order_relaxed)) break;
        uint64_t runTotal = static_cast<uint64_t>(it->clusterCount) * clusBytes;
        uint64_t runBase = partStartLba * bps + static_cast<uint64_t>(it->lcnStart) * clusBytes;
        uint64_t takeRun = std::min<uint64_t>(runTotal, maxBytesBudget - scanned);
        uint64_t startInRun = runTotal > takeRun ? (runTotal - takeRun) : 0ULL;

        uint64_t cursor = 0;
        while (cursor < takeRun) {
            uint32_t slice = static_cast<uint32_t>(std::min<uint64_t>(262144ULL, takeRun - cursor));
            std::vector<uint8_t> buf;
            if (!sess->read_range(runBase + startInRun + cursor, slice, buf) || buf.size() < 64) break;

            size_t pos = 0;
            while (pos + 60 <= buf.size()) {
                uint32_t recLen = u32le(buf.data(), pos);
                uint16_t majVer = u16le(buf.data(), pos + 4);
                uint16_t minVer = u16le(buf.data(), pos + 6);
                if (recLen >= 60 && recLen <= 2048 && (recLen % 8U) == 0U && majVer == 2 && minVer == 0 && pos + recLen <= buf.size()) {
                    uint16_t nameLen = u16le(buf.data(), pos + 56);
                    uint16_t nameOff = u16le(buf.data(), pos + 58);
                    if (nameLen >= 2 && nameOff >= 60 && static_cast<uint32_t>(nameOff) + nameLen <= recLen) {
                        uint32_t mftRec = u32le(buf.data(), pos + 8);
                        uint32_t pRec = u32le(buf.data(), pos + 16);
                        uint64_t tsUnix = filetime_to_unix(u64le(buf.data(), pos + 32));
                        uint32_t reason = u32le(buf.data(), pos + 40);
                        std::string fn = utf16le_to_utf8(buf.data(), pos + nameOff, nameLen / 2U, pos + recLen);
                        if (!fn.empty() && mftRec > 0) {
                            auto existing = outByMftRec.find(mftRec);
                            bool isDeleteReason = (reason & 0x00009000U) != 0U; // FILE_DELETE (0x8000) | RENAME_OLD_NAME (0x1000)
                            if (existing == outByMftRec.end() ||
                                (isDeleteReason && ((existing->second.reason & 0x00009000U) == 0U || tsUnix >= existing->second.timestampUnix))) {
                                outByMftRec[mftRec] = UsnJournalHit{mftRec, pRec, tsUnix, reason, fn};
                            }
                        }
                        pos += recLen;
                        continue;
                    }
                }
                pos += 8;
            }
            cursor += slice;
            scanned += slice;
        }
    }
}

static bool scan_logfile_has_rcrd(
    MediaSession* sess,
    uint64_t partStartLba,
    uint32_t bps,
    uint32_t spc,
    const std::vector<DSDRClusterRunCompact>& logRuns,
    std::vector<uint8_t>& outSampleBuf
) {
    if (!sess || logRuns.empty() || bps == 0 || spc == 0) return false;
    uint64_t clusBytes = static_cast<uint64_t>(bps) * spc;
    uint64_t cap = 512ULL * 1024ULL;
    for (const auto& r : logRuns) {
        if (outSampleBuf.size() >= cap) break;
        uint64_t runOff = partStartLba * bps + static_cast<uint64_t>(r.lcnStart) * clusBytes;
        uint32_t take = static_cast<uint32_t>(std::min<uint64_t>(static_cast<uint64_t>(r.clusterCount) * clusBytes, cap - outSampleBuf.size()));
        std::vector<uint8_t> chunk;
        if (sess->read_range(runOff, take, chunk) && !chunk.empty()) {
            outSampleBuf.insert(outSampleBuf.end(), chunk.begin(), chunk.end());
        }
    }
    for (size_t i = 0; i + 4096 <= outSampleBuf.size(); i += 4096) {
        if (std::memcmp(outSampleBuf.data() + i, "RCRD", 4) == 0) {
            return true;
        }
    }
    return false;
}

static bool logfile_contains_utf16_name(const std::vector<uint8_t>& logBuf, const std::string& utf8Name) {
    if (logBuf.size() < 4096 || utf8Name.size() < 3) return false;
    std::vector<uint8_t> needle;
    needle.reserve(utf8Name.size() * 2);
    for (unsigned char c : utf8Name) {
        if (c >= 0x80U) return false; // fast ASCII check
        needle.push_back(c);
        needle.push_back(0x00U);
    }
    if (needle.empty() || logBuf.size() < needle.size()) return false;
    auto it = std::search(logBuf.begin(), logBuf.end(), needle.begin(), needle.end());
    return it != logBuf.end();
}

static bool looks_like_fat32_dir_cluster(const std::vector<uint8_t>& buf) {
    if (buf.size() < 64) return false;
    if (buf[0] == '.' && buf[1] == ' ') return true;
    int plausible = 0;
    size_t limit = std::min<size_t>(buf.size() / 32, 16);
    for (size_t i = 0; i < limit; ++i) {
        size_t e = i * 32;
        uint8_t fb = buf[e];
        if (fb == 0x00U) break;
        uint8_t attr = buf[e + 11];
        if (attr == 0x0FU || ((attr & 0xC0U) == 0 && (fb == 0xE5U || (fb >= 0x20U && fb <= 0x7EU)))) {
            plausible++;
        }
    }
    return plausible >= 2;
}

static bool looks_like_exfat_dir_cluster(const std::vector<uint8_t>& buf) {
    if (buf.size() < 96) return false;
    for (size_t i = 0; i < std::min<size_t>(buf.size() / 32, 8); ++i) {
        uint8_t et = buf[i * 32];
        if (et == 0x85U || et == 0x05U) return true;
    }
    return false;
}

static int find_seq(const uint8_t* hay, size_t hayLen, const uint8_t* needle, size_t nLen, size_t from, size_t maxIdx) {
    if (hayLen < nLen || from > maxIdx) return -1;
    size_t limit = std::min(hayLen - nLen, maxIdx);
    for (size_t i = from; i <= limit; ++i) {
        if (hay[i] == needle[0] && std::memcmp(hay + i, needle, nLen) == 0) {
            return static_cast<int>(i);
        }
    }
    return -1;
}

static bool follow_fat32_chain(
    MediaSession* sess,
    uint64_t partStartLba,
    uint32_t fatStartSector,
    uint32_t bps,
    uint32_t firstCluster,
    uint32_t maxClusters,
    std::vector<uint32_t>& outClusters
) {
    outClusters.clear();
    if (firstCluster < 2) return false;
    std::set<uint32_t> visited;
    uint32_t cur = firstCluster;
    std::vector<uint8_t> secBuf;
    uint32_t cachedSec = UINT32_MAX;

    while (cur >= 2 && cur < 0x0FFFFFF8U && visited.insert(cur).second && outClusters.size() < maxClusters) {
        outClusters.push_back(cur);
        uint64_t fatByteOff = static_cast<uint64_t>(cur) * 4ULL;
        uint32_t fatSecIdx = static_cast<uint32_t>(fatByteOff / bps);
        uint32_t inSec = static_cast<uint32_t>(fatByteOff % bps);
        if (fatSecIdx != cachedSec) {
            if (!sess->read_range((partStartLba + fatStartSector + fatSecIdx) * bps, bps, secBuf)) break;
            cachedSec = fatSecIdx;
        }
        if (inSec + 4 > secBuf.size()) break;
        uint32_t next = u32le(secBuf.data(), inSec) & 0x0FFFFFFFU;
        if (next < 2 || next >= 0x0FFFFFF8U) break;
        cur = next;
    }
    return !outClusters.empty();
}

static bool follow_exfat_chain(
    MediaSession* sess,
    uint64_t partStartLba,
    uint32_t fatStartSector,
    uint32_t bps,
    uint32_t firstCluster,
    uint32_t maxClusters,
    std::vector<uint32_t>& outClusters
) {
    outClusters.clear();
    if (firstCluster < 2) return false;
    std::set<uint32_t> visited;
    uint32_t cur = firstCluster;
    std::vector<uint8_t> secBuf;
    uint32_t cachedSec = UINT32_MAX;

    while (cur >= 2 && cur < 0xFFFFFFF8U && visited.insert(cur).second && outClusters.size() < maxClusters) {
        outClusters.push_back(cur);
        uint64_t fatByteOff = static_cast<uint64_t>(cur) * 4ULL;
        uint32_t fatSecIdx = static_cast<uint32_t>(fatByteOff / bps);
        uint32_t inSec = static_cast<uint32_t>(fatByteOff % bps);
        if (fatSecIdx != cachedSec) {
            if (!sess->read_range((partStartLba + fatStartSector + fatSecIdx) * bps, bps, secBuf)) break;
            cachedSec = fatSecIdx;
        }
        if (inSec + 4 > secBuf.size()) break;
        uint32_t next = u32le(secBuf.data(), inSec);
        if (next < 2 || next >= 0xFFFFFFF8U) break;
        cur = next;
    }
    return !outClusters.empty();
}

static bool read_artifact_payload(
    MediaSession* sess,
    const DSDRArtifactDescriptor& art,
    uint64_t maxBytes,
    std::vector<uint8_t>& outBytes
) {
    outBytes.clear();
    uint64_t targetSize = std::min(art.sizeBytes, maxBytes);
    if (targetSize == 0) return false;

    if (art.sourceKind == DSDR_SRC_CARVED_SPAN || art.sourceKind == DSDR_SRC_EXFAT_CONTIG) {
        return sess->read_range(art.offsetBytes, static_cast<uint32_t>(targetSize), outBytes);
    }

    if (art.sourceKind == DSDR_SRC_NTFS_RESIDENT) {
        std::vector<uint8_t> mftRecBuf;
        if (!sess->read_range(art.offsetBytes, 4096U, mftRecBuf) || mftRecBuf.size() < 512U) return false;
        uint32_t allocRecSz = u32le(mftRecBuf.data(), 28);
        if (allocRecSz < 512U || allocRecSz > mftRecBuf.size() || (allocRecSz & (allocRecSz - 1U)) != 0U) {
            allocRecSz = std::min<uint32_t>(static_cast<uint32_t>(mftRecBuf.size()), 1024U);
        }
        ParsedMftRec parsed{};
        if (!parse_ntfs_record(mftRecBuf.data(), allocRecSz, art.mftRecordNumber, parsed)) {
            return false;
        }
        if (parsed.residentBytes.empty()) return false;
        size_t take = static_cast<size_t>(std::min<uint64_t>(parsed.residentBytes.size(), targetSize));
        outBytes.assign(parsed.residentBytes.begin(), parsed.residentBytes.begin() + take);
        return !outBytes.empty();
    }

    if (art.sourceKind == DSDR_SRC_NTFS_DATARUNS) {
        uint64_t clusBytes = static_cast<uint64_t>(art.sectorsPerCluster) * art.bytesPerSector;
        if (clusBytes == 0) return false;
        outBytes.reserve(static_cast<size_t>(targetSize));
        uint32_t runLimit = std::min<uint32_t>(art.runCount, DSDR_MAX_INLINE_RUNS);
        for (uint32_t r = 0; r < runLimit && outBytes.size() < targetSize; ++r) {
            uint64_t runLen = std::min<uint64_t>(static_cast<uint64_t>(art.runs[r].clusterCount) * clusBytes, targetSize - outBytes.size());
            uint64_t off = art.partitionStartLba * art.bytesPerSector + static_cast<uint64_t>(art.runs[r].lcnStart) * clusBytes;
            std::vector<uint8_t> chunk;
            if (!sess->read_range(off, static_cast<uint32_t>(runLen), chunk)) break;
            outBytes.insert(outBytes.end(), chunk.begin(), chunk.end());
        }
        return !outBytes.empty();
    }

    if (art.sourceKind == DSDR_SRC_FAT32_CHAIN || art.sourceKind == DSDR_SRC_EXFAT_CHAIN) {
        uint64_t clusBytes = static_cast<uint64_t>(art.sectorsPerCluster) * art.bytesPerSector;
        if (clusBytes == 0) return false;
        uint32_t maxClus = static_cast<uint32_t>((targetSize + clusBytes - 1) / clusBytes);
        std::vector<uint32_t> clusters;
        bool chained = (art.sourceKind == DSDR_SRC_FAT32_CHAIN)
            ? follow_fat32_chain(sess, art.partitionStartLba, art.fatStartSector, art.bytesPerSector, art.firstCluster, maxClus, clusters)
            : follow_exfat_chain(sess, art.partitionStartLba, art.fatStartSector, art.bytesPerSector, art.firstCluster, maxClus, clusters);
        if (!chained) {
            // Unlinked/zeroed FAT deleted file fallback: contiguous cluster read
            return sess->read_range(art.offsetBytes, static_cast<uint32_t>(targetSize), outBytes);
        }
        outBytes.reserve(static_cast<size_t>(targetSize));
        for (uint32_t c : clusters) {
            if (outBytes.size() >= targetSize) break;
            uint64_t take = std::min<uint64_t>(clusBytes, targetSize - outBytes.size());
            uint64_t off = (art.partitionStartLba + art.clusterHeapSector + static_cast<uint64_t>(c - 2) * art.sectorsPerCluster) * art.bytesPerSector;
            std::vector<uint8_t> chunk;
            if (!sess->read_range(off, static_cast<uint32_t>(take), chunk)) break;
            outBytes.insert(outBytes.end(), chunk.begin(), chunk.end());
        }
        return !outBytes.empty();
    }

    return false;
}

} // namespace

DSDR_API bool DSDR_CALL DSDR_GetEngineInfo(DSDREngineInfo* outInfo) {
    if (!outInfo) return false;
    std::memset(outInfo, 0, sizeof(*outInfo));
    dsdr_strcpy(outInfo->version, "4.7.0-deep-recover", sizeof(outInfo->version));
    outInfo->capabilityMask =
        DSDR_CAP_DIRECT_MEDIA_IO |
        DSDR_CAP_NTFS_DEEP |
        DSDR_CAP_FAT32_EXFAT |
        DSDR_CAP_STREAM_CARVE |
        DSDR_CAP_DIRECT_EXPORT |
        DSDR_CAP_PATCH_REBUILD;
    outInfo->supportedSignatureCount = 16;
    const char* probe = "123456789";
    uint32_t crc = dsdr_crc32_ieee(reinterpret_cast<const uint8_t*>(probe), 9);
    outInfo->selfTestCrc32 = crc;
    outInfo->selfTestPassed = (crc == 0xCBF43926U) ? 1U : 0U;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_OpenMediaSession(
    const char* utf8TargetPath,
    uint32_t sectorSizeHint,
    uint8_t writable,
    DSDRSessionHandle* outHandle
) {
    if (!utf8TargetPath || !utf8TargetPath[0] || !outHandle) return false;
    *outHandle = nullptr;

    auto* sess = new MediaSession();
    sess->pathUtf8 = utf8TargetPath;
    sess->sectorSize = sectorSizeHint >= 512 ? sectorSizeHint : 512;
    sess->isWritable = writable != 0;

    std::string lower = utf8TargetPath;
    for (char& c : lower) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    sess->isPhysicalDrive =
        (lower.rfind("\\\\.\\physicaldrive", 0) == 0) ||
        (lower.rfind("/dev/", 0) == 0);

    if (sess->isPhysicalDrive) {
        sess->isWritable = false; // Safety guardrail: never write directly to raw physical drives from deep recover session
    }

#ifdef _WIN32
    int wlen = MultiByteToWideChar(CP_UTF8, 0, utf8TargetPath, -1, nullptr, 0);
    if (wlen <= 0) {
        delete sess;
        return false;
    }
    std::wstring wpath(static_cast<size_t>(wlen), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, utf8TargetPath, -1, &wpath[0], wlen);
    DWORD access = GENERIC_READ | (sess->isWritable ? GENERIC_WRITE : 0);
    DWORD share = FILE_SHARE_READ | FILE_SHARE_WRITE;
    sess->hFile = CreateFileW(wpath.c_str(), access, share, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (sess->hFile == INVALID_HANDLE_VALUE) {
        delete sess;
        return false;
    }
    if (sess->isPhysicalDrive) {
        GET_LENGTH_INFORMATION lenInfo{};
        DWORD bytesRet = 0;
        if (DeviceIoControl(sess->hFile, IOCTL_DISK_GET_LENGTH_INFO, nullptr, 0, &lenInfo, sizeof(lenInfo), &bytesRet, nullptr)) {
            sess->totalBytes = static_cast<uint64_t>(lenInfo.Length.QuadPart);
        }
        DISK_GEOMETRY geo{};
        if (DeviceIoControl(sess->hFile, IOCTL_DISK_GET_DRIVE_GEOMETRY, nullptr, 0, &geo, sizeof(geo), &bytesRet, nullptr)) {
            if (geo.BytesPerSector >= 512) sess->sectorSize = geo.BytesPerSector;
        }
    } else {
        LARGE_INTEGER fsz{};
        if (GetFileSizeEx(sess->hFile, &fsz)) {
            sess->totalBytes = static_cast<uint64_t>(fsz.QuadPart);
        }
    }
#else
    int flags = sess->isWritable ? O_RDWR : O_RDONLY;
    sess->fd = ::open(utf8TargetPath, flags);
    if (sess->fd < 0) {
        delete sess;
        return false;
    }
    struct stat st{};
    if (::fstat(sess->fd, &st) == 0 && st.st_size > 0) {
        sess->totalBytes = static_cast<uint64_t>(st.st_size);
    } else {
        off_t endPos = ::lseek(sess->fd, 0, SEEK_END);
        if (endPos > 0) sess->totalBytes = static_cast<uint64_t>(endPos);
    }
#endif

    if (sess->totalBytes == 0) {
        delete sess;
        return false;
    }
    sess->totalSectors = sess->totalBytes / sess->sectorSize;
    sess->set_progress(0, 0, sess->totalSectors, 0, 0, "Media session ready");
    *outHandle = static_cast<DSDRSessionHandle>(sess);
    return true;
}

DSDR_API bool DSDR_CALL DSDR_GetMediaGeometry(DSDRSessionHandle handle, DSDRMediaGeometry* outGeom) {
    if (!handle || !outGeom) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    std::memset(outGeom, 0, sizeof(*outGeom));
    outGeom->totalBytes = sess->totalBytes;
    outGeom->totalSectors = sess->totalSectors;
    outGeom->sectorSize = sess->sectorSize;
    outGeom->isPhysicalDrive = sess->isPhysicalDrive ? 1U : 0U;
    outGeom->isWritable = sess->isWritable ? 1U : 0U;
    return true;
}

DSDR_API void DSDR_CALL DSDR_CloseMediaSession(DSDRSessionHandle handle) {
    if (!handle) return;
    auto* sess = static_cast<MediaSession*>(handle);
    delete sess;
}

DSDR_API bool DSDR_CALL DSDR_AbortSession(DSDRSessionHandle handle) {
    if (!handle) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    sess->aborted.store(true, std::memory_order_relaxed);
    return true;
}

DSDR_API bool DSDR_CALL DSDR_GetSessionProgress(DSDRSessionHandle handle, DSDRSessionProgress* outProgress) {
    if (!handle || !outProgress) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    std::lock_guard<std::mutex> lk(sess->progMutex);
    *outProgress = sess->progress;
    outProgress->aborted = sess->aborted.load(std::memory_order_relaxed) ? 1U : 0U;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_ScanPartitionsAndVbr(
    DSDRSessionHandle handle,
    DSDRPartitionEntry* outParts,
    uint32_t maxParts,
    uint32_t* outCount
) {
    if (!handle || !outParts || !outCount || maxParts == 0) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    sess->aborted.store(false, std::memory_order_relaxed);
    *outCount = 0;

    std::vector<uint8_t> hdr;
    if (!sess->read_range(0, 34U * sess->sectorSize, hdr) || hdr.size() < 512) return false;

    uint32_t written = 0;
    std::set<uint64_t> knownLbas;
    bool mbrSig = (hdr[510] == 0x55U && hdr[511] == 0xAAU);

    // Check GPT at LBA 1
    bool hasGpt = hdr.size() >= sess->sectorSize + 92 && std::memcmp(hdr.data() + sess->sectorSize, "EFI PART", 8) == 0;
    if (hasGpt) {
        uint64_t entryStartLba = u64le(hdr.data() + sess->sectorSize, 72);
        uint32_t numEntries = u32le(hdr.data() + sess->sectorSize, 80);
        uint32_t entrySz = u32le(hdr.data() + sess->sectorSize, 84);
        if (entrySz < 128) entrySz = 128;
        size_t eBase = static_cast<size_t>(entryStartLba * sess->sectorSize);
        for (uint32_t i = 0; i < numEntries && written < maxParts; ++i) {
            size_t eOff = eBase + static_cast<size_t>(i) * entrySz;
            if (eOff + 128 > hdr.size()) break;
            bool allZero = true;
            for (int k = 0; k < 16; ++k) {
                if (hdr[eOff + k] != 0) { allZero = false; break; }
            }
            if (allZero) continue;
            uint64_t fLba = u64le(hdr.data(), eOff + 32);
            uint64_t lLba = u64le(hdr.data(), eOff + 40);
            if (lLba < fLba) continue;
            knownLbas.insert(fLba);

            DSDRPartitionEntry pe{};
            pe.index = written + 1;
            pe.schemeCode = 2;
            pe.startLba = fLba;
            pe.endLba = lLba;
            pe.sectorCount = lLba - fLba + 1;
            pe.is4kAligned = ((fLba * sess->sectorSize) % 4096ULL) == 0 ? 1U : 0U;

            std::vector<uint8_t> vbrSec;
            VbrSummary vbr{};
            if (sess->read_range(fLba * sess->sectorSize, sess->sectorSize, vbrSec) && detect_vbr(vbrSec.data(), vbrSec.size(), vbr)) {
                pe.fsKind = vbr.fs;
                pe.vbrValid = 1U;
                const char* fn = vbr.fs == DSDR_FS_NTFS ? "NTFS" : (vbr.fs == DSDR_FS_EXFAT ? "exFAT" : "FAT32");
                dsdr_strcpy(pe.filesystemName, fn, sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "GPT + VBR Intact", sizeof(pe.statusLabel));
            } else {
                pe.fsKind = DSDR_FS_UNKNOWN;
                dsdr_strcpy(pe.filesystemName, "GPT Data", sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "GPT Entry Valid", sizeof(pe.statusLabel));
            }
            outParts[written++] = pe;
        }
    } else if (mbrSig) {
        for (uint32_t i = 0; i < 4 && written < maxParts; ++i) {
            size_t b = 446 + i * 16;
            uint8_t pType = hdr[b + 4];
            uint32_t sLba = u32le(hdr.data(), b + 8);
            uint32_t cnt = u32le(hdr.data(), b + 12);
            if (pType == 0 || cnt == 0 || pType == 0xEEU) continue;
            knownLbas.insert(sLba);

            DSDRPartitionEntry pe{};
            pe.index = written + 1;
            pe.schemeCode = 1;
            pe.mbrTypeByte = pType;
            pe.startLba = sLba;
            pe.endLba = sLba + cnt - 1;
            pe.sectorCount = cnt;
            pe.is4kAligned = ((static_cast<uint64_t>(sLba) * sess->sectorSize) % 4096ULL) == 0 ? 1U : 0U;

            std::vector<uint8_t> vbrSec;
            VbrSummary vbr{};
            if (sess->read_range(static_cast<uint64_t>(sLba) * sess->sectorSize, sess->sectorSize, vbrSec) && detect_vbr(vbrSec.data(), vbrSec.size(), vbr)) {
                pe.fsKind = vbr.fs;
                pe.vbrValid = 1U;
                const char* fn = vbr.fs == DSDR_FS_NTFS ? "NTFS" : (vbr.fs == DSDR_FS_EXFAT ? "exFAT" : "FAT32");
                dsdr_strcpy(pe.filesystemName, fn, sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "MBR + VBR Intact", sizeof(pe.statusLabel));
            } else {
                dsdr_strcpy(pe.filesystemName, "MBR Partition", sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "MBR Entry Valid", sizeof(pe.statusLabel));
            }
            outParts[written++] = pe;
        }
    }

    // Probe orphan VBRs at alignment boundaries up to 64MB
    std::vector<uint64_t> candidates = {0, 63, 128, 2048, 4096, 32768, 65536};
    uint64_t maxProbeLba = std::min<uint64_t>(sess->totalSectors, (64ULL * 1024ULL * 1024ULL) / sess->sectorSize);
    for (uint64_t lba = 2048; lba < maxProbeLba; lba += 2048) {
        if (std::find(candidates.begin(), candidates.end(), lba) == candidates.end()) {
            candidates.push_back(lba);
        }
    }

    for (size_t ci = 0; ci < candidates.size() && written < maxParts; ++ci) {
        if (sess->aborted.load(std::memory_order_relaxed)) break;
        uint64_t cLba = candidates[ci];
        if (knownLbas.count(cLba) || cLba >= sess->totalSectors) continue;
        std::vector<uint8_t> sec;
        VbrSummary vbr{};
        if (sess->read_range(cLba * sess->sectorSize, sess->sectorSize, sec) && detect_vbr(sec.data(), sec.size(), vbr)) {
            uint64_t est = vbr.totalSectors > 0 && cLba + vbr.totalSectors <= sess->totalSectors
                ? vbr.totalSectors
                : (sess->totalSectors - cLba);
            DSDRPartitionEntry pe{};
            pe.index = written + 1;
            pe.schemeCode = 3;
            pe.fsKind = vbr.fs;
            pe.mbrTypeByte = vbr.fs == DSDR_FS_FAT32 ? 0x0CU : 0x07U;
            pe.vbrValid = 1U;
            pe.is4kAligned = ((cLba * sess->sectorSize) % 4096ULL) == 0 ? 1U : 0U;
            pe.startLba = cLba;
            pe.endLba = cLba + est - 1;
            pe.sectorCount = est;
            const char* fn = vbr.fs == DSDR_FS_NTFS ? "NTFS" : (vbr.fs == DSDR_FS_EXFAT ? "exFAT" : "FAT32");
            dsdr_strcpy(pe.filesystemName, fn, sizeof(pe.filesystemName));
            dsdr_strcpy(pe.statusLabel, "Lost Partition VBR Discovered", sizeof(pe.statusLabel));
            outParts[written++] = pe;
        }
        uint32_t pct = static_cast<uint32_t>(40 + ((ci + 1) * 58) / std::max<size_t>(1, candidates.size()));
        sess->set_progress(pct, ci + 1, candidates.size(), written, 1, "Probing VBR alignment boundaries");
    }

    sess->set_progress(100, candidates.size(), candidates.size(), written, 1, "Partition scan completed");
    *outCount = written;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_ScanDeletedFilesystemArtifacts(
    DSDRSessionHandle handle,
    uint32_t depthMode,
    DSDRArtifactDescriptor* outArtifacts,
    uint32_t maxArtifacts,
    uint32_t* outCount,
    uint64_t* outEntriesScanned
) {
    if (!handle || !outArtifacts || !outCount || maxArtifacts == 0) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    sess->aborted.store(false, std::memory_order_relaxed);
    *outCount = 0;
    if (outEntriesScanned) *outEntriesScanned = 0;

    uint32_t rawDepth = depthMode & 0xFFU;
    bool enableCarve = (depthMode & DSDR_DEPTH_FLAG_NO_CARVE) == 0U && rawDepth >= DSDR_DEPTH_DEEP;
    bool enableJournal = (depthMode & DSDR_DEPTH_FLAG_NO_JOURNAL) == 0U;

    std::vector<DSDRPartitionEntry> parts(32);
    uint32_t partCount = 0;
    DSDR_ScanPartitionsAndVbr(handle, parts.data(), 32, &partCount);
    if (partCount == 0) {
        DSDRPartitionEntry direct{};
        direct.startLba = 0;
        direct.sectorCount = sess->totalSectors;
        parts[0] = direct;
        partCount = 1;
    }

    uint32_t maxNtfsRecs = rawDepth == DSDR_DEPTH_FULL ? 262144U : (rawDepth == DSDR_DEPTH_DEEP ? 32768U : 4096U);
    uint32_t maxFatDirs = rawDepth == DSDR_DEPTH_FULL ? 1024U : (rawDepth == DSDR_DEPTH_DEEP ? 256U : 32U);

    uint32_t written = 0;
    uint64_t totalEntries = 0;
    std::set<uint64_t> discoveredOffsets;
    std::vector<LcnInterval> activeByteSpans;

    for (uint32_t pi = 0; pi < partCount && written < maxArtifacts; ++pi) {
        if (sess->aborted.load(std::memory_order_relaxed)) break;
        const auto& part = parts[pi];
        std::vector<uint8_t> vbrSec;
        VbrSummary vbr{};
        if (!sess->read_range(part.startLba * sess->sectorSize, sess->sectorSize, vbrSec) || !detect_vbr(vbrSec.data(), vbrSec.size(), vbr)) {
            continue;
        }

        uint32_t bps = vbr.bytesPerSector;
        uint32_t spc = vbr.sectorsPerCluster;
        uint64_t clusBytes = static_cast<uint64_t>(bps) * spc;

        if (vbr.fs == DSDR_FS_NTFS) {
            uint64_t mftLcn = u64le(vbrSec.data(), 0x30);
            int8_t recByte = static_cast<int8_t>(vbrSec[0x40]);
            uint32_t recSize = recByte < 0 ? (1U << (-recByte)) : static_cast<uint32_t>(recByte) * bps * spc;
            if (recSize < 512 || recSize > 16384) recSize = 1024;

            std::vector<uint8_t> rec0;
            std::vector<DSDRClusterRunCompact> mftRuns;
            if (sess->read_range(part.startLba * sess->sectorSize + mftLcn * clusBytes, recSize, rec0)) {
                ParsedMftRec p0;
                if (parse_ntfs_record(rec0.data(), rec0.size(), 0, p0) && !p0.runs.empty()) {
                    mftRuns = p0.runs;
                }
            }
            if (mftRuns.empty()) {
                mftRuns.push_back({static_cast<uint32_t>(mftLcn), 2048U});
            }

            struct NameNode {
                std::string name;
                uint32_t parent = 5;
                bool inUse = true;
            };
            std::unordered_map<uint32_t, NameNode> nameCache;
            std::vector<ParsedMftRec> deletedList;
            std::vector<LcnInterval> activeLcnExtents;
            std::vector<DSDRClusterRunCompact> logFileRuns;
            std::vector<DSDRClusterRunCompact> bitmapRuns;
            std::vector<DSDRClusterRunCompact> usnJRuns;
            uint32_t scanned = 0;

            for (const auto& run : mftRuns) {
                if (sess->aborted.load(std::memory_order_relaxed) || scanned >= maxNtfsRecs) break;
                uint64_t runOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(run.lcnStart) * clusBytes;
                uint64_t runBytes = std::min<uint64_t>(static_cast<uint64_t>(run.clusterCount) * clusBytes, static_cast<uint64_t>(maxNtfsRecs - scanned) * recSize);
                uint64_t cur = 0;
                while (cur < runBytes && scanned < maxNtfsRecs) {
                    if (sess->aborted.load(std::memory_order_relaxed)) break;
                    uint32_t slice = static_cast<uint32_t>(std::min<uint64_t>(262144ULL, runBytes - cur));
                    std::vector<uint8_t> batch;
                    if (!sess->read_range(runOff + cur, slice, batch) || batch.size() < recSize) break;
                    uint32_t cnt = static_cast<uint32_t>(batch.size() / recSize);
                    for (uint32_t i = 0; i < cnt; ++i) {
                        ParsedMftRec rec;
                        uint64_t exactRecOffset = runOff + cur + static_cast<uint64_t>(i) * recSize;
                        if (parse_ntfs_record(batch.data() + i * recSize, recSize, scanned, rec)) {
                            rec.mftRecordByteOffset = exactRecOffset;
                            if (!rec.fileName.empty()) {
                                nameCache[rec.recNum] = NameNode{rec.fileName, rec.parentRecNum, rec.inUse};
                            }
                            if (rec.recNum == 2 && !rec.runs.empty()) {
                                logFileRuns = rec.runs;
                            } else if (rec.recNum == 6 && !rec.runs.empty()) {
                                bitmapRuns = rec.runs;
                            } else if (rec.fileName == "$UsnJrnl" && !rec.usnJRuns.empty()) {
                                usnJRuns = rec.usnJRuns;
                            }
                            if (rec.inUse && !rec.isDir && rec.recNum >= 24) {
                                for (const auto& ar : rec.runs) {
                                    if (ar.clusterCount > 0) {
                                        activeLcnExtents.push_back({ar.lcnStart, static_cast<uint64_t>(ar.lcnStart) + ar.clusterCount});
                                        uint64_t byteStart = part.startLba * sess->sectorSize + static_cast<uint64_t>(ar.lcnStart) * clusBytes;
                                        activeByteSpans.push_back({byteStart, byteStart + static_cast<uint64_t>(ar.clusterCount) * clusBytes});
                                    }
                                }
                            }
                            if (!rec.inUse && !rec.isDir && (!rec.fileName.empty() || !rec.runs.empty() || rec.isResident) &&
                                (rec.fileName.empty() || rec.fileName[0] != '$') && rec.fileSize > 0) {
                                deletedList.push_back(std::move(rec));
                            }
                        }
                        scanned++;
                        totalEntries++;
                    }
                    cur += slice;
                    uint32_t pct = static_cast<uint32_t>(10 + (scanned * 65ULL) / std::max<uint32_t>(1, maxNtfsRecs));
                    sess->set_progress(pct, scanned, maxNtfsRecs, static_cast<uint32_t>(deletedList.size()), 2, "Scanning NTFS $MFT & metadata");
                }
            }

            merge_lcn_intervals(activeLcnExtents);
            NtfsBitmapProbe bitmapProbe(sess, part.startLba, bps, spc, bitmapRuns);

            std::unordered_map<uint32_t, UsnJournalHit> usnMap;
            std::vector<uint8_t> logBuf;
            bool hasLogRcrd = false;
            if (enableJournal) {
                if (!usnJRuns.empty()) {
                    sess->set_progress(78, scanned, maxNtfsRecs, static_cast<uint32_t>(deletedList.size()), 2, "Correlating NTFS $UsnJrnl:$J entries");
                    uint64_t usnBudget = (rawDepth == DSDR_DEPTH_FULL) ? (4ULL * 1024ULL * 1024ULL) : (2ULL * 1024ULL * 1024ULL);
                    scan_usnjrnl_j_records(sess, part.startLba, bps, spc, usnJRuns, usnBudget, usnMap);
                }
                if (!logFileRuns.empty()) {
                    hasLogRcrd = scan_logfile_has_rcrd(sess, part.startLba, bps, spc, logFileRuns, logBuf);
                }
            }

            struct PathResult {
                std::string fullPath;
                bool isOrphan = false;
            };
            auto buildPath = [&](uint32_t recNum, uint32_t fallbackParent, const std::string& fallbackName) -> PathResult {
                std::vector<std::string> segs;
                std::set<uint32_t> seen;
                uint32_t cur = recNum;
                bool brokenChain = false;
                bool deletedAncestor = false;
                bool first = true;

                while (cur != 5 && seen.insert(cur).second && segs.size() < 20) {
                    auto it = nameCache.find(cur);
                    if (it == nameCache.end()) {
                        if (first && !fallbackName.empty()) {
                            segs.push_back(fallbackName);
                            cur = fallbackParent;
                            first = false;
                            continue;
                        }
                        brokenChain = true;
                        break;
                    }
                    first = false;
                    if (!it->second.name.empty() && it->second.name != ".") segs.push_back(it->second.name);
                    if (!it->second.inUse && cur != recNum) deletedAncestor = true;
                    cur = it->second.parent;
                }
                if (cur != 5 && seen.size() >= 20) brokenChain = true;
                if (segs.empty()) {
                    return {"\\__Orphaned_Dirs\\MFT_" + std::to_string(recNum), true};
                }
                std::string p = brokenChain ? "\\__Orphaned_Dirs" : "";
                for (auto it = segs.rbegin(); it != segs.rend(); ++it) {
                    p += "\\" + *it;
                }
                return {p, brokenChain || deletedAncestor};
            };

            for (const auto& rec : deletedList) {
                if (written >= maxArtifacts) break;
                auto usnIt = usnMap.find(rec.recNum);
                std::string effName = !rec.fileName.empty()
                    ? rec.fileName
                    : (usnIt != usnMap.end() ? usnIt->second.fileName : ("MFT_" + std::to_string(rec.recNum) + ".bin"));
                uint32_t effParent = !rec.fileName.empty()
                    ? rec.parentRecNum
                    : (usnIt != usnMap.end() ? usnIt->second.parentRecNum : rec.parentRecNum);

                DSDRArtifactDescriptor art{};
                art.artifactIndex = written + 1;
                art.fsKind = DSDR_FS_NTFS;
                art.isDeleted = 1U;
                art.sizeBytes = rec.fileSize;
                art.partitionStartLba = part.startLba;
                art.bytesPerSector = bps;
                art.sectorsPerCluster = spc;
                art.mftRecordNumber = rec.recNum;
                art.journalFlags = DSDR_JFLAG_MFT_RECORD;
                art.deletedTimestampUnix = (usnIt != usnMap.end() && usnIt->second.timestampUnix > 0)
                    ? usnIt->second.timestampUnix
                    : rec.stdModTimeUnix;
                if (usnIt != usnMap.end()) {
                    art.journalFlags |= DSDR_JFLAG_USNJRNL;
                }
                if (hasLogRcrd && logfile_contains_utf16_name(logBuf, effName)) {
                    art.journalFlags |= DSDR_JFLAG_LOGFILE;
                }

                PathResult pr = buildPath(rec.recNum, effParent, effName);
                if (pr.isOrphan) art.journalFlags |= DSDR_JFLAG_ORPHAN_DIR;

                if (rec.isResident) {
                    art.sourceKind = DSDR_SRC_NTFS_RESIDENT;
                    art.confidencePct = 100;
                    art.collisionState = DSDR_COLLISION_INTACT;
                    art.conflictPct = 0;
                    dsdr_strcpy(art.conflictHintUtf8, "Resident inside $MFT record (0 external clusters)", sizeof(art.conflictHintUtf8));
                    art.offsetBytes = rec.mftRecordByteOffset > 0
                        ? rec.mftRecordByteOffset
                        : (part.startLba * sess->sectorSize + mftLcn * clusBytes + static_cast<uint64_t>(rec.recNum) * recSize);
                    art.startLba = art.offsetBytes / sess->sectorSize;
                } else {
                    art.sourceKind = DSDR_SRC_NTFS_DATARUNS;
                    art.runCount = static_cast<uint32_t>(std::min<size_t>(rec.runs.size(), DSDR_MAX_INLINE_RUNS));
                    for (uint32_t r = 0; r < art.runCount; ++r) {
                        art.runs[r] = rec.runs[r];
                    }
                    if (art.runCount > 0) {
                        art.offsetBytes = part.startLba * sess->sectorSize + static_cast<uint64_t>(art.runs[0].lcnStart) * clusBytes;
                        art.startLba = art.offsetBytes / sess->sectorSize;

                        uint64_t totalRunClus = 0;
                        uint64_t conflictClus = 0;
                        uint64_t activeOverlapClus = 0;
                        uint64_t checkedCap = 0;
                        for (const auto& run : rec.runs) {
                            totalRunClus += run.clusterCount;
                            for (uint32_t k = 0; k < run.clusterCount && checkedCap < 4096ULL; ++k, ++checkedCap) {
                                uint64_t lcn = static_cast<uint64_t>(run.lcnStart) + k;
                                bool inActive = lcn_in_intervals(activeLcnExtents, lcn);
                                bool bitAlloc = false;
                                if (bitmapProbe.is_valid()) {
                                    bitmapProbe.is_cluster_allocated(lcn, bitAlloc);
                                }
                                if (inActive) activeOverlapClus++;
                                if (inActive || bitAlloc) conflictClus++;
                            }
                        }

                        std::vector<uint8_t> probe;
                        bool nonZero = sess->read_range(art.offsetBytes, static_cast<uint32_t>(std::min<uint64_t>(512, art.sizeBytes)), probe) &&
                            std::any_of(probe.begin(), probe.end(), [](uint8_t b) { return b != 0; });

                        uint32_t cPct = checkedCap > 0 ? static_cast<uint32_t>((conflictClus * 100ULL) / checkedCap) : 0U;
                        art.conflictPct = cPct;

                        if (!nonZero && (cPct > 0 || totalRunClus > 0)) {
                            art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                            art.confidencePct = cPct >= 80U ? 15U : 30U;
                            dsdr_strcpy(art.conflictHintUtf8, "Zeroed/TRIM or overwritten initial cluster", sizeof(art.conflictHintUtf8));
                        } else if (cPct >= 80U) {
                            art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                            art.confidencePct = std::max<uint32_t>(18U, 100U - cPct);
                            std::string hint = activeOverlapClus > 0
                                ? ("Reallocated to active file (" + std::to_string(cPct) + "% overlap)")
                                : ("$Bitmap allocated (" + std::to_string(cPct) + "% clusters)");
                            dsdr_strcpy(art.conflictHintUtf8, hint.c_str(), sizeof(art.conflictHintUtf8));
                        } else if (cPct > 0U) {
                            art.collisionState = DSDR_COLLISION_PARTIAL;
                            art.confidencePct = std::max<uint32_t>(25U, 95U - cPct);
                            std::string hint = "Partial cluster collision (" + std::to_string(cPct) + "%)";
                            dsdr_strcpy(art.conflictHintUtf8, hint.c_str(), sizeof(art.conflictHintUtf8));
                        } else {
                            art.collisionState = DSDR_COLLISION_INTACT;
                            art.confidencePct = nonZero ? 96U : 40U;
                            dsdr_strcpy(art.conflictHintUtf8, "Unallocated clusters verified ($Bitmap=0)", sizeof(art.conflictHintUtf8));
                        }
                    } else {
                        art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                        art.conflictPct = 100;
                        art.confidencePct = 18;
                        dsdr_strcpy(art.conflictHintUtf8, "No intact $DATA cluster runs remaining", sizeof(art.conflictHintUtf8));
                    }
                }
                if (art.offsetBytes > 0) discoveredOffsets.insert(art.offsetBytes);
                std::string ext = extract_ext_lower(effName);
                std::string sm = "NTFS $MFT";
                if (art.journalFlags & DSDR_JFLAG_USNJRNL) sm += "+$UsnJrnl";
                if (art.journalFlags & DSDR_JFLAG_LOGFILE) sm += "+$LogFile";
                dsdr_strcpy(art.fileNameUtf8, effName.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, pr.fullPath.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                dsdr_strcpy(art.sourceMethod, sm.c_str(), sizeof(art.sourceMethod));
                outArtifacts[written++] = art;
            }
        } else if (vbr.fs == DSDR_FS_FAT32) {
            uint16_t resSec = u16le(vbrSec.data(), 14);
            uint8_t numFats = vbrSec[16];
            uint32_t fatSz = u32le(vbrSec.data(), 36);
            uint32_t heapStart = resSec + static_cast<uint32_t>(numFats) * fatSz;
            uint32_t rootClus = u32le(vbrSec.data(), 44);

            std::unordered_map<uint32_t, std::vector<uint8_t>> fatSecCache;
            auto readFat32Entry = [&](uint32_t clus) -> uint32_t {
                uint64_t offB = static_cast<uint64_t>(clus) * 4ULL;
                uint32_t secIdx = static_cast<uint32_t>(offB / bps);
                uint32_t inSec = static_cast<uint32_t>(offB % bps);
                auto it = fatSecCache.find(secIdx);
                if (it == fatSecCache.end()) {
                    std::vector<uint8_t> secBuf;
                    if (!sess->read_range((part.startLba + resSec + secIdx) * bps, bps, secBuf)) return 0x0FFFFFFFU;
                    it = fatSecCache.emplace(secIdx, std::move(secBuf)).first;
                }
                if (inSec + 4 > it->second.size()) return 0x0FFFFFFFU;
                return u32le(it->second.data(), inSec) & 0x0FFFFFFFU;
            };

            struct PendingFatDel {
                DSDRArtifactDescriptor art;
                uint32_t neededClus = 1;
            };
            std::vector<PendingFatDel> pendingFat;
            std::set<uint32_t> activeClusters;

            struct DirJob { uint32_t clus; std::string prefix; bool fromDeletedDir; };
            std::queue<DirJob> q;
            std::set<uint32_t> visited;
            q.push({rootClus, "", false});

            while (!q.empty() && visited.size() < maxFatDirs && (written + pendingFat.size()) < maxArtifacts) {
                if (sess->aborted.load(std::memory_order_relaxed)) break;
                DirJob job = q.front();
                q.pop();
                if (job.clus < 2 || !visited.insert(job.clus).second) continue;

                std::vector<uint32_t> dirChain;
                follow_fat32_chain(sess, part.startLba, resSec, bps, job.clus, 16, dirChain);
                if (dirChain.empty()) dirChain.push_back(job.clus);

                std::vector<std::string> lfnParts;
                for (uint32_t dClus : dirChain) {
                    uint64_t dirOff = (part.startLba + heapStart + static_cast<uint64_t>(dClus - 2) * spc) * bps;
                    std::vector<uint8_t> dirBytes;
                    if (!sess->read_range(dirOff, spc * bps, dirBytes)) continue;
                    size_t cnt = dirBytes.size() / 32;
                    for (size_t idx = 0; idx < cnt && (written + pendingFat.size()) < maxArtifacts; ++idx) {
                        totalEntries++;
                        size_t e = idx * 32;
                        uint8_t fb = dirBytes[e];
                        if (fb == 0x00U) break;
                        uint8_t attr = dirBytes[e + 11];
                        if (attr == 0x0FU) {
                            const int offs[13] = {1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30};
                            std::string seg;
                            for (int o : offs) {
                                uint16_t ch = u16le(dirBytes.data(), e + o);
                                if (ch == 0 || ch == 0xFFFFU) break;
                                uint8_t tmp[2] = {static_cast<uint8_t>(ch & 0xFFU), static_cast<uint8_t>(ch >> 8)};
                                seg += utf16le_to_utf8(tmp, 0, 1, 2);
                            }
                            lfnParts.insert(lfnParts.begin(), seg);
                            continue;
                        }
                        if (attr & 0x08U) {
                            lfnParts.clear();
                            continue;
                        }
                        uint32_t fClus = (static_cast<uint32_t>(u16le(dirBytes.data(), e + 20)) << 16) | u16le(dirBytes.data(), e + 26);
                        bool isDir = (attr & 0x10U) != 0U;

                        auto trim83 = [&](size_t start, size_t len, bool replaceDel) {
                            std::string s;
                            for (size_t k = 0; k < len; ++k) {
                                uint8_t ch = dirBytes[e + start + k];
                                if (k == 0 && replaceDel) ch = '_';
                                if (ch != ' ') s.push_back(static_cast<char>(ch));
                            }
                            return s;
                        };

                        if (fb != 0xE5U) {
                            std::string actNm = trim83(0, 8, false);
                            std::string actFull = !lfnParts.empty() ? [&]() {
                                std::string out;
                                for (const auto& lp : lfnParts) out += lp;
                                return out;
                            }() : actNm;
                            lfnParts.clear();
                            if (isDir && fClus >= 2 && actNm != "." && actNm != "..") {
                                q.push({fClus, job.prefix + "\\" + actFull, job.fromDeletedDir});
                            } else if (!isDir && fClus >= 2) {
                                std::vector<uint32_t> actChain;
                                follow_fat32_chain(sess, part.startLba, resSec, bps, fClus, 256, actChain);
                                for (uint32_t ac : actChain) {
                                    activeClusters.insert(ac);
                                    uint64_t bOff = (part.startLba + heapStart + static_cast<uint64_t>(ac - 2) * spc) * bps;
                                    activeByteSpans.push_back({bOff, bOff + clusBytes});
                                }
                            }
                            continue;
                        }

                        std::string sName = trim83(0, 8, true);
                        std::string sExt = trim83(8, 3, false);
                        std::string name;
                        if (!lfnParts.empty()) {
                            for (const auto& lp : lfnParts) name += lp;
                        } else {
                            name = sExt.empty() ? sName : (sName + "." + sExt);
                        }
                        lfnParts.clear();

                        if (isDir) {
                            if (fClus >= 2 && sName != "." && sName != ".." && !visited.count(fClus)) {
                                uint64_t probeOff = (part.startLba + heapStart + static_cast<uint64_t>(fClus - 2) * spc) * bps;
                                std::vector<uint8_t> dProbe;
                                if (sess->read_range(probeOff, bps, dProbe) && looks_like_fat32_dir_cluster(dProbe)) {
                                    q.push({fClus, job.prefix + "\\__Deleted_" + name, true});
                                }
                            }
                            continue;
                        }

                        uint32_t fSize = u32le(dirBytes.data(), e + 28);
                        if (fClus < 2 || fSize == 0) continue;

                        DSDRArtifactDescriptor art{};
                        art.fsKind = DSDR_FS_FAT32;
                        art.sourceKind = DSDR_SRC_FAT32_CHAIN;
                        art.isDeleted = 1U;
                        art.sizeBytes = fSize;
                        art.partitionStartLba = part.startLba;
                        art.bytesPerSector = bps;
                        art.sectorsPerCluster = spc;
                        art.fatStartSector = resSec;
                        art.clusterHeapSector = heapStart;
                        art.firstCluster = fClus;
                        art.offsetBytes = (part.startLba + heapStart + static_cast<uint64_t>(fClus - 2) * spc) * bps;
                        art.startLba = art.offsetBytes / sess->sectorSize;
                        art.journalFlags = job.fromDeletedDir ? DSDR_JFLAG_FAT32_DEL_DIR : 0U;

                        std::string fp = job.prefix + "\\" + name;
                        std::string ext = extract_ext_lower(name);
                        dsdr_strcpy(art.fileNameUtf8, name.c_str(), sizeof(art.fileNameUtf8));
                        dsdr_strcpy(art.fullPathUtf8, fp.c_str(), sizeof(art.fullPathUtf8));
                        dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                        dsdr_strcpy(art.sourceMethod, job.fromDeletedDir ? "FAT32 Deleted Dir + 0xE5" : "DSDR Native FAT32 0xE5 + Chain", sizeof(art.sourceMethod));

                        uint32_t needClus = static_cast<uint32_t>(std::max<uint64_t>(1ULL, std::min<uint64_t>(256ULL, (fSize + clusBytes - 1ULL) / clusBytes)));
                        pendingFat.push_back(PendingFatDel{art, needClus});
                    }
                }
                sess->set_progress(std::min<uint32_t>(85, 15 + static_cast<uint32_t>(visited.size() * 2)), visited.size(), maxFatDirs, written + static_cast<uint32_t>(pendingFat.size()), 2, "Traversing FAT32 directory clusters");
            }

            for (auto& pd : pendingFat) {
                if (written >= maxArtifacts) break;
                uint32_t collisions = 0;
                for (uint32_t k = 0; k < pd.neededClus; ++k) {
                    uint32_t c = pd.art.firstCluster + k;
                    if (activeClusters.count(c) || readFat32Entry(c) != 0U) {
                        collisions++;
                    }
                }
                uint32_t cPct = pd.neededClus > 0 ? static_cast<uint32_t>((collisions * 100ULL) / pd.neededClus) : 0U;
                std::vector<uint8_t> probe;
                bool hasData = sess->read_range(pd.art.offsetBytes, static_cast<uint32_t>(std::min<uint64_t>(512, pd.art.sizeBytes)), probe) &&
                    std::any_of(probe.begin(), probe.end(), [](uint8_t b) { return b != 0; });

                pd.art.artifactIndex = written + 1;
                pd.art.conflictPct = cPct;
                if (!hasData) {
                    pd.art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                    pd.art.confidencePct = 32;
                    dsdr_strcpy(pd.art.conflictHintUtf8, "Zeroed cluster payload", sizeof(pd.art.conflictHintUtf8));
                } else if (cPct >= 80U) {
                    pd.art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                    pd.art.confidencePct = std::max<uint32_t>(20U, 95U - cPct);
                    std::string hint = "FAT1 cluster allocated to newer file (" + std::to_string(cPct) + "%)";
                    dsdr_strcpy(pd.art.conflictHintUtf8, hint.c_str(), sizeof(pd.art.conflictHintUtf8));
                } else if (cPct > 0U) {
                    pd.art.collisionState = DSDR_COLLISION_PARTIAL;
                    pd.art.confidencePct = std::max<uint32_t>(30U, 94U - cPct);
                    std::string hint = "Partial FAT1 cluster overlap (" + std::to_string(cPct) + "%)";
                    dsdr_strcpy(pd.art.conflictHintUtf8, hint.c_str(), sizeof(pd.art.conflictHintUtf8));
                } else {
                    pd.art.collisionState = DSDR_COLLISION_INTACT;
                    pd.art.confidencePct = 94;
                    dsdr_strcpy(pd.art.conflictHintUtf8, "FAT1 cluster span unallocated", sizeof(pd.art.conflictHintUtf8));
                }
                if (pd.art.offsetBytes > 0) discoveredOffsets.insert(pd.art.offsetBytes);
                outArtifacts[written++] = pd.art;
            }
        } else if (vbr.fs == DSDR_FS_EXFAT) {
            uint32_t fatOffSec = u32le(vbrSec.data(), 80);
            uint32_t heapOffSec = u32le(vbrSec.data(), 88);
            uint32_t rootClus = u32le(vbrSec.data(), 96);

            std::unordered_map<uint32_t, std::vector<uint8_t>> exFatCache;
            auto readExfatEntry = [&](uint32_t clus) -> uint32_t {
                uint64_t offB = static_cast<uint64_t>(clus) * 4ULL;
                uint32_t secIdx = static_cast<uint32_t>(offB / bps);
                uint32_t inSec = static_cast<uint32_t>(offB % bps);
                auto it = exFatCache.find(secIdx);
                if (it == exFatCache.end()) {
                    std::vector<uint8_t> secBuf;
                    if (!sess->read_range((part.startLba + fatOffSec + secIdx) * bps, bps, secBuf)) return 0xFFFFFFFFU;
                    it = exFatCache.emplace(secIdx, std::move(secBuf)).first;
                }
                if (inSec + 4 > it->second.size()) return 0xFFFFFFFFU;
                return u32le(it->second.data(), inSec);
            };

            struct PendingExDel {
                DSDRArtifactDescriptor art;
                uint32_t neededClus = 1;
            };
            std::vector<PendingExDel> pendingEx;
            std::set<uint32_t> activeClusters;

            struct ExDirJob { uint32_t clus; std::string prefix; bool noFatChain; bool fromDeletedDir; };
            std::queue<ExDirJob> q;
            std::set<uint32_t> visited;
            q.push({rootClus, "", false, false});

            while (!q.empty() && visited.size() < maxFatDirs && (written + pendingEx.size()) < maxArtifacts) {
                if (sess->aborted.load(std::memory_order_relaxed)) break;
                ExDirJob job = q.front();
                q.pop();
                if (job.clus < 2 || !visited.insert(job.clus).second) continue;

                std::vector<uint32_t> dirChain;
                if (!job.noFatChain) {
                    follow_exfat_chain(sess, part.startLba, fatOffSec, bps, job.clus, 16, dirChain);
                }
                if (dirChain.empty()) dirChain.push_back(job.clus);

                for (uint32_t dClus : dirChain) {
                    uint64_t dirOff = (part.startLba + heapOffSec + static_cast<uint64_t>(dClus - 2) * spc) * bps;
                    std::vector<uint8_t> dirBytes;
                    if (!sess->read_range(dirOff, spc * bps, dirBytes)) continue;
                    size_t cnt = dirBytes.size() / 32;
                    for (size_t idx = 0; idx < cnt && (written + pendingEx.size()) < maxArtifacts; ++idx) {
                        totalEntries++;
                        size_t e = idx * 32;
                        uint8_t et = dirBytes[e];
                        if (et == 0x00U) break;
                        if (et != 0x85U && et != 0x05U) continue;
                        bool isDel = (et == 0x05U);
                        uint8_t secCnt = dirBytes[e + 1];
                        uint16_t fAttrs = u16le(dirBytes.data(), e + 4);
                        bool isDir = (fAttrs & 0x10U) != 0U;
                        if (secCnt < 2 || idx + secCnt >= cnt) continue;

                        size_t stOff = (idx + 1) * 32;
                        uint8_t stType = dirBytes[stOff];
                        if (stType != 0xC0U && stType != 0x40U) continue;
                        bool noFatChain = (dirBytes[stOff + 1] & 0x02U) != 0U;
                        uint8_t nameLen = dirBytes[stOff + 3];
                        uint64_t validDataLen = u64le(dirBytes.data(), stOff + 8);
                        uint32_t firstClus = u32le(dirBytes.data(), stOff + 20);
                        uint64_t dataLen = u64le(dirBytes.data(), stOff + 24);
                        uint64_t fSize = validDataLen > 0 ? validDataLen : dataLen;

                        std::string fullName;
                        size_t remUtf16Chars = nameLen > 0 ? nameLen : 255U;
                        for (uint8_t si = 2; si <= secCnt && idx + si < cnt && remUtf16Chars > 0; ++si) {
                            size_t nmOff = (idx + si) * 32;
                            uint8_t nt = dirBytes[nmOff];
                            if (nt == 0xC1U || nt == 0x41U) {
                                size_t chunkChars = std::min<size_t>(15U, remUtf16Chars);
                                fullName += utf16le_to_utf8(dirBytes.data(), nmOff + 2, chunkChars, nmOff + 32);
                                remUtf16Chars -= chunkChars;
                            }
                        }
                        idx += secCnt;

                        if (isDir) {
                            if (firstClus >= 2 && !visited.count(firstClus)) {
                                if (!isDel) {
                                    q.push({firstClus, job.prefix + "\\" + fullName, noFatChain, job.fromDeletedDir});
                                } else {
                                    uint64_t probeOff = (part.startLba + heapOffSec + static_cast<uint64_t>(firstClus - 2) * spc) * bps;
                                    std::vector<uint8_t> dProbe;
                                    if (sess->read_range(probeOff, bps, dProbe) && looks_like_exfat_dir_cluster(dProbe)) {
                                        q.push({firstClus, job.prefix + "\\__Deleted_" + fullName, noFatChain, true});
                                    }
                                }
                            }
                            continue;
                        }
                        if (!isDel) {
                            if (firstClus >= 2 && fSize > 0) {
                                uint32_t actNeed = static_cast<uint32_t>(std::min<uint64_t>(256ULL, (fSize + clusBytes - 1ULL) / clusBytes));
                                for (uint32_t k = 0; k < actNeed; ++k) {
                                    activeClusters.insert(firstClus + k);
                                    uint64_t bOff = (part.startLba + heapOffSec + static_cast<uint64_t>(firstClus + k - 2) * spc) * bps;
                                    activeByteSpans.push_back({bOff, bOff + clusBytes});
                                }
                            }
                            continue;
                        }
                        if (firstClus < 2 || fSize == 0) continue;

                        DSDRArtifactDescriptor art{};
                        art.fsKind = DSDR_FS_EXFAT;
                        art.sourceKind = noFatChain ? DSDR_SRC_EXFAT_CONTIG : DSDR_SRC_EXFAT_CHAIN;
                        art.isDeleted = 1U;
                        art.sizeBytes = fSize;
                        art.partitionStartLba = part.startLba;
                        art.bytesPerSector = bps;
                        art.sectorsPerCluster = spc;
                        art.fatStartSector = fatOffSec;
                        art.clusterHeapSector = heapOffSec;
                        art.firstCluster = firstClus;
                        art.offsetBytes = (part.startLba + heapOffSec + static_cast<uint64_t>(firstClus - 2) * spc) * bps;
                        art.startLba = art.offsetBytes / sess->sectorSize;
                        art.journalFlags = job.fromDeletedDir ? DSDR_JFLAG_EXFAT_DEL_DIR : 0U;

                        std::string fp = job.prefix + "\\" + fullName;
                        std::string ext = extract_ext_lower(fullName);
                        dsdr_strcpy(art.fileNameUtf8, fullName.c_str(), sizeof(art.fileNameUtf8));
                        dsdr_strcpy(art.fullPathUtf8, fp.c_str(), sizeof(art.fullPathUtf8));
                        dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                        dsdr_strcpy(art.sourceMethod, job.fromDeletedDir ? "exFAT Deleted Dir + 0x05" : "DSDR Native exFAT 0x05 Deleted", sizeof(art.sourceMethod));

                        uint32_t needClus = static_cast<uint32_t>(std::max<uint64_t>(1ULL, std::min<uint64_t>(256ULL, (fSize + clusBytes - 1ULL) / clusBytes)));
                        pendingEx.push_back(PendingExDel{art, needClus});
                    }
                }
                sess->set_progress(std::min<uint32_t>(85, 15 + static_cast<uint32_t>(visited.size() * 2)), visited.size(), maxFatDirs, written + static_cast<uint32_t>(pendingEx.size()), 2, "Traversing exFAT directory sets");
            }

            for (auto& pe : pendingEx) {
                if (written >= maxArtifacts) break;
                uint32_t collisions = 0;
                for (uint32_t k = 0; k < pe.neededClus; ++k) {
                    uint32_t c = pe.art.firstCluster + k;
                    if (activeClusters.count(c) || (! (pe.art.sourceKind == DSDR_SRC_EXFAT_CONTIG) && readExfatEntry(c) != 0U)) {
                        collisions++;
                    }
                }
                uint32_t cPct = pe.neededClus > 0 ? static_cast<uint32_t>((collisions * 100ULL) / pe.neededClus) : 0U;
                std::vector<uint8_t> probe;
                bool hasData = sess->read_range(pe.art.offsetBytes, static_cast<uint32_t>(std::min<uint64_t>(512, pe.art.sizeBytes)), probe) &&
                    std::any_of(probe.begin(), probe.end(), [](uint8_t b) { return b != 0; });

                pe.art.artifactIndex = written + 1;
                pe.art.conflictPct = cPct;
                if (!hasData) {
                    pe.art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                    pe.art.confidencePct = 32;
                    dsdr_strcpy(pe.art.conflictHintUtf8, "Zeroed cluster payload", sizeof(pe.art.conflictHintUtf8));
                } else if (cPct >= 80U) {
                    pe.art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                    pe.art.confidencePct = std::max<uint32_t>(20U, 95U - cPct);
                    dsdr_strcpy(pe.art.conflictHintUtf8, "exFAT active cluster collision", sizeof(pe.art.conflictHintUtf8));
                } else if (cPct > 0U) {
                    pe.art.collisionState = DSDR_COLLISION_PARTIAL;
                    pe.art.confidencePct = std::max<uint32_t>(30U, 94U - cPct);
                    dsdr_strcpy(pe.art.conflictHintUtf8, "Partial exFAT cluster collision", sizeof(pe.art.conflictHintUtf8));
                } else {
                    pe.art.collisionState = DSDR_COLLISION_INTACT;
                    pe.art.confidencePct = (pe.art.sourceKind == DSDR_SRC_EXFAT_CONTIG) ? 95 : 92;
                    dsdr_strcpy(pe.art.conflictHintUtf8, "exFAT cluster span unallocated", sizeof(pe.art.conflictHintUtf8));
                }
                if (pe.art.offsetBytes > 0) discoveredOffsets.insert(pe.art.offsetBytes);
                outArtifacts[written++] = pe.art;
            }
        }
    }

    // Combined Unallocated Signature Carving in deep/full modes (deduplicated)
    if (enableCarve && written < maxArtifacts && !sess->aborted.load(std::memory_order_relaxed)) {
        merge_lcn_intervals(activeByteSpans);
        uint64_t carveCap = rawDepth == DSDR_DEPTH_FULL ? (64ULL * 1024ULL * 1024ULL) : (16ULL * 1024ULL * 1024ULL);
        carveCap = std::min<uint64_t>(carveCap, sess->totalBytes);
        uint32_t carveSlots = std::min<uint32_t>(128U, maxArtifacts - written);
        std::vector<DSDRArtifactDescriptor> carved(carveSlots);
        uint32_t carvedCount = 0;
        uint64_t carvedBytes = 0;
        if (DSDR_ScanSignatureCarving(handle, carveCap, carved.data(), carveSlots, &carvedCount, &carvedBytes)) {
            totalEntries += carvedBytes / std::max<uint32_t>(512U, sess->sectorSize);
            for (uint32_t ci = 0; ci < carvedCount && written < maxArtifacts; ++ci) {
                auto& c = carved[ci];
                if (discoveredOffsets.count(c.offsetBytes) || lcn_in_intervals(activeByteSpans, c.offsetBytes)) {
                    continue;
                }
                discoveredOffsets.insert(c.offsetBytes);
                c.artifactIndex = written + 1;
                c.isDeleted = 1U;
                c.collisionState = DSDR_COLLISION_CARVED_UNALLOCATED;
                c.conflictPct = 0;
                c.journalFlags = DSDR_JFLAG_CARVED_UNALLOC;
                dsdr_strcpy(c.conflictHintUtf8, "Unallocated raw signature carve", sizeof(c.conflictHintUtf8));
                std::string carvedPath = std::string("\\__Unallocated_Carved\\") + c.fileNameUtf8;
                dsdr_strcpy(c.fullPathUtf8, carvedPath.c_str(), sizeof(c.fullPathUtf8));
                outArtifacts[written++] = c;
            }
        }
    }

    sess->set_progress(100, totalEntries, totalEntries, written, 2, "Deep filesystem + journal recovery completed");
    *outCount = written;
    if (outEntriesScanned) *outEntriesScanned = totalEntries;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_ScanSignatureCarving(
    DSDRSessionHandle handle,
    uint64_t maxScanBytes,
    DSDRArtifactDescriptor* outArtifacts,
    uint32_t maxArtifacts,
    uint32_t* outCount,
    uint64_t* outBytesScanned
) {
    if (!handle || !outArtifacts || !outCount || maxArtifacts == 0) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    sess->aborted.store(false, std::memory_order_relaxed);
    *outCount = 0;

    uint64_t scanLimitTotal = (maxScanBytes == 0 || maxScanBytes > sess->totalBytes) ? sess->totalBytes : maxScanBytes;
    const uint64_t chunkSize = 1024ULL * 1024ULL;
    const uint64_t lookahead = 8ULL * 1024ULL * 1024ULL;
    uint64_t cursor = 0;
    uint32_t written = 0;

    const uint8_t jpegEoi[2] = {0xFFU, 0xD9U};
    const uint8_t pngIend[8] = {0x49U, 0x45U, 0x4EU, 0x44U, 0xAEU, 0x42U, 0x60U, 0x82U};
    const uint8_t pdfEof[5]  = {0x25U, 0x25U, 0x45U, 0x4FU, 0x46U};
    const uint8_t zipEocd[4] = {0x50U, 0x4BU, 0x05U, 0x06U};
    const uint8_t gifEnd[2]  = {0x00U, 0x3BU};

    while (cursor < scanLimitTotal && written < maxArtifacts) {
        if (sess->aborted.load(std::memory_order_relaxed)) break;
        uint32_t readLen = static_cast<uint32_t>(std::min<uint64_t>(chunkSize + 65536ULL, sess->totalBytes - cursor));
        if (readLen < 16) break;

        std::vector<uint8_t> buf;
        if (!sess->read_range(cursor, readLen, buf) || buf.size() < 16) break;
        size_t innerLimit = std::min<size_t>(buf.size() - 12, static_cast<size_t>(chunkSize));
        size_t i = 0;

        while (i < innerLimit && written < maxArtifacts) {
            const uint8_t* p = buf.data() + i;
            std::string ext;
            std::string sigName;
            uint64_t payLen = 0;
            bool eofOk = false;

            if (p[0] == 0xFFU && p[1] == 0xD8U && p[2] == 0xFFU && (p[3] == 0xE0U || p[3] == 0xE1U || p[3] == 0xE2U || p[3] == 0xDBU || p[3] == 0xEEU)) {
                int pos = find_seq(buf.data(), buf.size(), jpegEoi, 2, i + 4, std::min<size_t>(buf.size() - 2, i + lookahead));
                payLen = pos > static_cast<int>(i) ? static_cast<uint64_t>(pos + 2 - i) : std::min<uint64_t>(262144ULL, buf.size() - i);
                eofOk = pos > static_cast<int>(i);
                ext = "jpg";
                sigName = "JPEG Image";
            } else if (std::memcmp(p, "\x89PNG\r\n\x1a\n", 8) == 0) {
                int pos = find_seq(buf.data(), buf.size(), pngIend, 8, i + 8, std::min<size_t>(buf.size() - 8, i + lookahead));
                payLen = pos > static_cast<int>(i) ? static_cast<uint64_t>(pos + 8 - i) : std::min<uint64_t>(262144ULL, buf.size() - i);
                eofOk = pos > static_cast<int>(i);
                ext = "png";
                sigName = "PNG Lossless Image";
            } else if (std::memcmp(p, "%PDF-", 5) == 0) {
                int pos = find_seq(buf.data(), buf.size(), pdfEof, 5, i + 5, std::min<size_t>(buf.size() - 5, i + lookahead));
                payLen = pos > static_cast<int>(i) ? static_cast<uint64_t>(pos + 5 - i) : std::min<uint64_t>(524288ULL, buf.size() - i);
                eofOk = pos > static_cast<int>(i);
                ext = "pdf";
                sigName = "PDF Document";
            } else if (p[0] == 0x50U && p[1] == 0x4BU && p[2] == 0x03U && p[3] == 0x04U) {
                int pos = find_seq(buf.data(), buf.size(), zipEocd, 4, i + 30, std::min<size_t>(buf.size() - 22, i + lookahead));
                payLen = pos > static_cast<int>(i) ? static_cast<uint64_t>(pos + 22 - i) : std::min<uint64_t>(524288ULL, buf.size() - i);
                eofOk = pos > static_cast<int>(i);
                ext = "zip";
                sigName = "ZIP / Office Archive";
            } else if (i + 12 <= buf.size() && std::memcmp(p + 4, "ftyp", 4) == 0) {
                uint32_t box0 = (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) | (static_cast<uint32_t>(p[2]) << 8) | p[3];
                if (box0 >= 16 && box0 <= 128) {
                    payLen = box0;
                    size_t bc = i + box0;
                    for (int s = 0; s < 24 && bc + 8 <= buf.size(); ++s) {
                        uint32_t bl = (static_cast<uint32_t>(buf[bc]) << 24) | (static_cast<uint32_t>(buf[bc + 1]) << 16) | (static_cast<uint32_t>(buf[bc + 2]) << 8) | buf[bc + 3];
                        if (bl < 8 || bc + bl > buf.size()) break;
                        payLen += bl;
                        bc += bl;
                    }
                    eofOk = payLen > box0;
                    ext = "mp4";
                    sigName = "MP4 / ISO Media";
                }
            } else if (std::memcmp(p, "RIFF", 4) == 0 && i + 12 <= buf.size()) {
                uint32_t rsz = u32le(p, 4) + 8U;
                if (rsz >= 16 && rsz <= 64U * 1024U * 1024U) {
                    if (std::memcmp(p + 8, "WAVE", 4) == 0) { ext = "wav"; sigName = "RIFF WAV Audio"; }
                    else if (std::memcmp(p + 8, "WEBP", 4) == 0) { ext = "webp"; sigName = "RIFF WebP Image"; }
                    else if (std::memcmp(p + 8, "AVI ", 4) == 0) { ext = "avi"; sigName = "RIFF AVI Video"; }
                    if (!ext.empty()) {
                        payLen = rsz;
                        eofOk = true;
                    }
                }
            } else if (std::memcmp(p, "GIF87a", 6) == 0 || std::memcmp(p, "GIF89a", 6) == 0) {
                int pos = find_seq(buf.data(), buf.size(), gifEnd, 2, i + 12, std::min<size_t>(buf.size() - 2, i + lookahead));
                payLen = pos > static_cast<int>(i) ? static_cast<uint64_t>(pos + 2 - i) : std::min<uint64_t>(262144ULL, buf.size() - i);
                eofOk = pos > static_cast<int>(i);
                ext = "gif";
                sigName = "GIF Image";
            } else if (std::memcmp(p, "SQLite format 3", 15) == 0 && p[15] == 0) {
                payLen = std::min<uint64_t>(1048576ULL, buf.size() - i);
                ext = "sqlite";
                sigName = "SQLite 3 Database";
            }

            if (!ext.empty() && payLen > 0) {
                uint64_t absOff = cursor + i;
                uint64_t lba = absOff / sess->sectorSize;
                uint32_t headChk = static_cast<uint32_t>(std::min<uint64_t>(4096ULL, std::min<uint64_t>(payLen, buf.size() - i)));

                DSDRArtifactDescriptor art{};
                art.artifactIndex = written + 1;
                art.fsKind = DSDR_FS_CARVED;
                art.sourceKind = DSDR_SRC_CARVED_SPAN;
                art.footerVerified = eofOk ? 1U : 0U;
                art.confidencePct = eofOk ? 96U : 74U;
                art.sizeBytes = payLen;
                art.offsetBytes = absOff;
                art.startLba = lba;
                art.bytesPerSector = sess->sectorSize;
                art.crc32 = dsdr_crc32_ieee(p, headChk);
                art.shannonEntropy = compute_entropy(p, headChk);

                std::string fname = "Carved_" + std::to_string(written + 1) + "_LBA" + std::to_string(lba) + "." + ext;
                std::string fpath = "Offset 0x" + std::to_string(absOff) + " (LBA #" + std::to_string(lba) + ")";
                std::string sm = sigName + " (DSDR Native Carver)";
                dsdr_strcpy(art.fileNameUtf8, fname.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, fpath.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                dsdr_strcpy(art.sourceMethod, sm.c_str(), sizeof(art.sourceMethod));
                outArtifacts[written++] = art;

                i += std::max<size_t>(512, static_cast<size_t>(std::min<uint64_t>(payLen, 4096ULL)));
                continue;
            }
            i += (i < 4096) ? 1 : 512;
        }

        cursor = std::min<uint64_t>(scanLimitTotal, cursor + chunkSize);
        uint32_t pct = scanLimitTotal > 0 ? static_cast<uint32_t>((cursor * 100ULL) / scanLimitTotal) : 100U;
        sess->set_progress(pct, cursor / sess->sectorSize, scanLimitTotal / sess->sectorSize, written, 3, "Streaming multi-signature carver");
    }

    sess->set_progress(100, cursor / sess->sectorSize, scanLimitTotal / sess->sectorSize, written, 3, "Signature carving completed");
    *outCount = written;
    if (outBytesScanned) *outBytesScanned = cursor;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToBuffer(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    uint8_t* outBuffer,
    uint32_t maxBufferBytes,
    uint32_t* outBytesWritten
) {
    if (!handle || !artifact || !outBuffer || !outBytesWritten || maxBufferBytes == 0) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    std::vector<uint8_t> payload;
    if (!read_artifact_payload(sess, *artifact, maxBufferBytes, payload)) {
        *outBytesWritten = 0;
        return false;
    }
    uint32_t take = static_cast<uint32_t>(std::min<size_t>(payload.size(), maxBufferBytes));
    std::memcpy(outBuffer, payload.data(), take);
    *outBytesWritten = take;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToFile(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    const char* destFilePathUtf8,
    uint64_t* outBytesWritten
) {
    if (!handle || !artifact || !destFilePathUtf8 || !destFilePathUtf8[0]) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    std::vector<uint8_t> payload;
    if (!read_artifact_payload(sess, *artifact, 256ULL * 1024ULL * 1024ULL, payload)) {
        return false;
    }

#ifdef _WIN32
    int wlen = MultiByteToWideChar(CP_UTF8, 0, destFilePathUtf8, -1, nullptr, 0);
    if (wlen <= 0) return false;
    std::wstring wpath(static_cast<size_t>(wlen), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, destFilePathUtf8, -1, &wpath[0], wlen);
    HANDLE hf = CreateFileW(wpath.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (hf == INVALID_HANDLE_VALUE) return false;
    uint64_t totalPut = 0;
    while (totalPut < payload.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(262144, payload.size() - static_cast<size_t>(totalPut)));
        DWORD put = 0;
        if (!WriteFile(hf, payload.data() + totalPut, chunk, &put, nullptr) || put == 0) {
            CloseHandle(hf);
            return false;
        }
        totalPut += put;
    }
    CloseHandle(hf);
#else
    FILE* fp = std::fopen(destFilePathUtf8, "wb");
    if (!fp) return false;
    size_t totalPut = std::fwrite(payload.data(), 1, payload.size(), fp);
    std::fclose(fp);
    if (totalPut != payload.size()) return false;
#endif

    if (outBytesWritten) *outBytesWritten = payload.size();
    return true;
}

DSDR_API bool DSDR_CALL DSDR_BuildMbrRecoverySector(
    const DSDRPartitionEntry* parts,
    uint32_t partCount,
    const uint8_t* existingLba0OrNull,
    uint8_t* outSector512
) {
    if (!parts || partCount == 0 || !outSector512) return false;
    if (existingLba0OrNull) {
        std::memcpy(outSector512, existingLba0OrNull, 446);
    } else {
        std::memset(outSector512, 0, 446);
    }
    std::memset(outSector512 + 446, 0, 64);

    uint32_t count = std::min<uint32_t>(partCount, 4U);
    for (uint32_t i = 0; i < count; ++i) {
        size_t off = 446U + i * 16U;
        const auto& p = parts[i];
        outSector512[off] = (i == 0) ? 0x80U : 0x00U;
        uint8_t pType = p.mbrTypeByte;
        if (pType == 0) {
            pType = (p.fsKind == DSDR_FS_FAT32) ? 0x0CU : 0x07U;
        }
        outSector512[off + 4] = pType;
        uint32_t s32 = static_cast<uint32_t>(std::min<uint64_t>(p.startLba, UINT32_MAX));
        uint32_t c32 = static_cast<uint32_t>(std::min<uint64_t>(p.sectorCount, UINT32_MAX));
        write_u32le(outSector512, off + 8, s32);
        write_u32le(outSector512, off + 12, c32);
    }
    outSector512[510] = 0x55U;
    outSector512[511] = 0xAAU;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_WriteImageSectorAndVerify(
    DSDRSessionHandle handle,
    uint64_t startLba,
    const uint8_t* dataBytes,
    uint32_t byteLength,
    uint32_t* outVerifiedCrc32
) {
    if (!handle || !dataBytes || byteLength == 0) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    if (sess->isPhysicalDrive || !sess->isWritable) return false;
    uint64_t byteOff = startLba * sess->sectorSize;
    if (!sess->write_range(byteOff, dataBytes, byteLength)) return false;

    std::vector<uint8_t> readBack;
    if (!sess->read_range(byteOff, byteLength, readBack) || readBack.size() != byteLength) return false;
    if (std::memcmp(readBack.data(), dataBytes, byteLength) != 0) return false;
    if (outVerifiedCrc32) *outVerifiedCrc32 = dsdr_crc32_ieee(readBack.data(), byteLength);
    return true;
}
