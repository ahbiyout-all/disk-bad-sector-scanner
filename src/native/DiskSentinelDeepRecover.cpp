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

static_assert(sizeof(DSDRArtifactDescriptor) == 848, "DSDRArtifactDescriptor ABI layout must be 848 bytes");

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

static inline uint32_t u32be(const uint8_t* b, size_t off) {
    return (static_cast<uint32_t>(b[off]) << 24) |
           (static_cast<uint32_t>(b[off + 1]) << 16) |
           (static_cast<uint32_t>(b[off + 2]) << 8) |
           static_cast<uint32_t>(b[off + 3]);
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
    uint64_t lbaBoundStart = 0;
    uint64_t lbaBoundEnd = 0; // 0 = unbounded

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

    bool read_range_fault_tolerant(uint64_t byteOffset, uint32_t length, std::vector<uint8_t>& out, uint32_t* outZeroPaddedSectors) {
        if (outZeroPaddedSectors) *outZeroPaddedSectors = 0;
        out.clear();
        if (length == 0 || byteOffset >= totalBytes) return false;
        uint64_t safeLen = std::min<uint64_t>(length, totalBytes - byteOffset);
        if (safeLen == 0) return false;

        if (read_range(byteOffset, static_cast<uint32_t>(safeLen), out) && out.size() == safeLen) {
            return true;
        }

        // Sector-by-sector fault-tolerant fallback with 0x00 zero-padding on unreadable sectors
        out.assign(static_cast<size_t>(safeLen), 0x00U);
        uint32_t step = sectorSize >= 512U ? sectorSize : 512U;
        uint64_t cur = byteOffset;
        uint64_t end = byteOffset + safeLen;
        uint32_t paddedCount = 0;

        while (cur < end) {
            uint64_t secOff = (cur / step) * step;
            uint32_t intra = static_cast<uint32_t>(cur - secOff);
            uint32_t take = static_cast<uint32_t>(std::min<uint64_t>(step - intra, end - cur));
            std::vector<uint8_t> secBuf;
            if (read_range(secOff, step, secBuf) && secBuf.size() >= intra + take) {
                std::memcpy(out.data() + (cur - byteOffset), secBuf.data() + intra, take);
            } else {
                paddedCount++;
            }
            cur += take;
        }

        if (outZeroPaddedSectors) *outZeroPaddedSectors = paddedCount;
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
        int8_t signedSpc = static_cast<int8_t>(sec[13]);
        if (signedSpc < 0) {
            int shift = -static_cast<int>(signedSpc);
            out.sectorsPerCluster = (shift >= 9 && shift <= 24)
                ? std::max<uint32_t>(1U, (1U << shift) / out.bytesPerSector)
                : 8U;
        } else {
            out.sectorsPerCluster = sec[13] ? sec[13] : 8;
        }
        out.totalSectors = u64le(sec, 0x28);
        out.signatureValid = true;
        return true;
    }
    if (std::memcmp(sec + 3, "EXFAT   ", 8) == 0) {
        out.fs = DSDR_FS_EXFAT;
        uint8_t bpsShift = sec[108] >= 9 && sec[108] <= 12 ? sec[108] : 9;
        uint8_t maxSpcShift = static_cast<uint8_t>(25 - bpsShift);
        uint8_t spcShift = sec[109] <= maxSpcShift ? sec[109] : 3;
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

static bool is_recycle_bin_entry_name(const std::string& name) {
    if (name.size() < 3) return false;
    if (name[0] != '$' && name[0] != '_') return false;
    char k = name[1];
    return (k == 'I' || k == 'i' || k == 'R' || k == 'r');
}

static bool is_dos_short_alias_name(const std::string& name) {
    if (name.empty()) return false;
    for (size_t i = 0; i + 1 < name.size(); ++i) {
        if (name[i] == '~' && name[i + 1] >= '0' && name[i + 1] <= '9') {
            return true;
        }
    }
    return false;
}

static bool is_better_filename_cpp(const std::string& candidate, const std::string& existing) {
    if (candidate.empty() || candidate == "." || candidate == "..") return false;
    if (existing.empty() || existing == "." || existing == "..") return true;
    if (candidate == existing) return false;
    bool cShort = is_dos_short_alias_name(candidate);
    bool eShort = is_dos_short_alias_name(existing);
    if (!cShort && eShort) return true;
    if (cShort && !eShort) return false;
    return false;
}

static std::string sanitize_carved_filename_cpp(const std::string& raw) {
    std::string out;
    out.reserve(std::min<size_t>(raw.size(), 96U));
    for (unsigned char c : raw) {
        if (out.size() >= 96U) break;
        if (c < 0x20U || c == '<' || c == '>' || c == ':' || c == '"' || c == '/' || c == '\\' || c == '|' || c == '?' || c == '*') {
            out.push_back('_');
        } else {
            out.push_back(static_cast<char>(c));
        }
    }
    while (!out.empty() && (out.front() == ' ' || out.front() == '_' || out.front() == '.')) out.erase(out.begin());
    while (!out.empty() && (out.back() == ' ' || out.back() == '_' || out.back() == '.')) out.pop_back();
    return out;
}

static std::string extract_embedded_name_cpp(const uint8_t* p, size_t len, const std::string& ext) {
    if (!p || len < 14) return "";
    if (ext == "gz" && p[0] == 0x1FU && p[1] == 0x8BU && p[2] == 0x08U && (p[3] & 0x08U) != 0U) {
        size_t off = 10U;
        if ((p[3] & 0x04U) != 0U && off + 2U <= len) {
            uint16_t xlen = u16le(p, off);
            off += 2U + xlen;
        }
        size_t end = off;
        while (end < len && end - off < 160U && p[end] != 0) ++end;
        if (end > off && end < len) {
            std::string raw(reinterpret_cast<const char*>(p + off), end - off);
            std::string clean = sanitize_carved_filename_cpp(raw);
            if (clean.size() >= 2) {
                return clean.size() > 3 && clean.substr(clean.size() - 3) == ".gz" ? clean : (clean + ".gz");
            }
        }
    } else if (ext == "tar" && len >= 265 && std::memcmp(p + 257, "ustar", 5) == 0) {
        size_t end = 0;
        while (end < 100 && p[end] != 0) ++end;
        if (end > 0) {
            std::string entry(reinterpret_cast<const char*>(p), end);
            size_t slash = entry.find('/');
            std::string rootSeg = (slash == std::string::npos) ? entry : entry.substr(0, slash);
            if (!rootSeg.empty() && rootSeg != "." && rootSeg != "..") {
                size_t dot = rootSeg.rfind('.');
                std::string stem = (dot != std::string::npos && dot > 0) ? rootSeg.substr(0, dot) : rootSeg;
                std::string clean = sanitize_carved_filename_cpp(stem);
                if (clean.size() >= 2) return clean + ".tar";
            }
        }
    } else if (ext == "pdf" && len >= 64 && std::memcmp(p, "%PDF-", 5) == 0) {
        auto scanPdfTitleRange = [&](size_t startOff, size_t endOff) -> std::string {
            for (size_t k = startOff; k + 8 < endOff; ++k) {
                if (std::memcmp(p + k, "/Title", 6) == 0) {
                    size_t lp = k + 6;
                    while (lp < endOff && lp < k + 24 && p[lp] != '(') ++lp;
                    if (lp < endOff && p[lp] == '(') {
                        size_t rp = lp + 1;
                        while (rp < endOff && rp - lp < 160 && p[rp] != ')') ++rp;
                        if (rp > lp + 2 && rp < endOff && !(static_cast<uint8_t>(p[lp + 1]) == 0xFE && static_cast<uint8_t>(p[lp + 2]) == 0xFF)) {
                            std::string raw(reinterpret_cast<const char*>(p + lp + 1), rp - (lp + 1));
                            std::string clean = sanitize_carved_filename_cpp(raw);
                            if (clean.size() >= 3) return clean + ".pdf";
                        }
                    }
                }
            }
            return "";
        };
        std::string headHit = scanPdfTitleRange(5, std::min<size_t>(len, 65536U));
        if (!headHit.empty()) return headHit;
        if (len > 65536U) {
            std::string tailHit = scanPdfTitleRange(len > 131072U ? len - 131072U : 5U, len);
            if (!tailHit.empty()) return tailHit;
        }
    }
    return "";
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
    std::vector<uint8_t> indexRootBytes;
    std::vector<DSDRClusterRunCompact> indexAllocRuns;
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
        } else if (attrType == 0x90U && !nonRes) {
            uint8_t attrNameLen = buf[off + 9];
            uint16_t attrNameOff = u16le(buf.data(), off + 10);
            std::string iName = attrNameLen > 0 ? utf16le_to_utf8(buf.data(), off + attrNameOff, attrNameLen, off + attrLen) : "";
            if (iName == "$I30" || attrNameLen == 0) {
                uint32_t cLen = u32le(buf.data(), off + 16);
                size_t cOff = off + u16le(buf.data(), off + 20);
                if (cLen >= 32 && cOff + cLen <= off + attrLen) {
                    out.indexRootBytes.assign(buf.begin() + cOff, buf.begin() + cOff + cLen);
                }
            }
        } else if (attrType == 0xA0U && nonRes && attrLen >= 64) {
            uint8_t attrNameLen = buf[off + 9];
            uint16_t attrNameOff = u16le(buf.data(), off + 10);
            std::string iName = attrNameLen > 0 ? utf16le_to_utf8(buf.data(), off + attrNameOff, attrNameLen, off + attrLen) : "";
            if (iName == "$I30" || attrNameLen == 0) {
                decodeRunsFromAttr(off, attrLen, out.indexAllocRuns);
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
                uint64_t diskOff = partStartLba * sess->sectorSize + static_cast<uint64_t>(r.lcnStart) * clusBytes + intra;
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
        uint64_t runBase = partStartLba * sess->sectorSize + static_cast<uint64_t>(it->lcnStart) * clusBytes;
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
                bool isV2 = (majVer == 2 && minVer == 0 && recLen >= 60);
                bool isV3 = (majVer == 3 && minVer == 0 && recLen >= 76);
                if ((isV2 || isV3) && recLen <= 2048 && (recLen % 8U) == 0U && pos + recLen <= buf.size()) {
                    uint16_t nameLen = u16le(buf.data(), pos + (isV3 ? 72 : 56));
                    uint16_t nameOff = u16le(buf.data(), pos + (isV3 ? 74 : 58));
                    uint16_t minNameOff = isV3 ? 76 : 60;
                    if (nameLen >= 2 && nameOff >= minNameOff && static_cast<uint32_t>(nameOff) + nameLen <= recLen) {
                        uint32_t mftRec = u32le(buf.data(), pos + 8);
                        uint32_t pRec = u32le(buf.data(), pos + (isV3 ? 24 : 16));
                        uint64_t tsUnix = filetime_to_unix(u64le(buf.data(), pos + (isV3 ? 48 : 32)));
                        uint32_t reason = u32le(buf.data(), pos + (isV3 ? 56 : 40));
                        std::string fn = utf16le_to_utf8(buf.data(), pos + nameOff, nameLen / 2U, pos + recLen);
                        if (!fn.empty() && mftRec > 0) {
                            auto existing = outByMftRec.find(mftRec);
                            bool isDeleteReason = (reason & 0x00001200U) != 0U; // FILE_DELETE (0x0200) | RENAME_OLD_NAME (0x1000)
                            if (existing == outByMftRec.end() ||
                                is_better_filename_cpp(fn, existing->second.fileName) ||
                                (isDeleteReason && ((existing->second.reason & 0x00001200U) == 0U || tsUnix >= existing->second.timestampUnix))) {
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
        uint64_t runOff = partStartLba * sess->sectorSize + static_cast<uint64_t>(r.lcnStart) * clusBytes;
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
    if (!sess || firstCluster < 2 || bps == 0) return false;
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
            uint64_t readOff = partStartLba * sess->sectorSize + static_cast<uint64_t>(fatStartSector + fatSecIdx) * bps;
            if (!sess->read_range(readOff, bps, secBuf)) break;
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
    if (!sess || firstCluster < 2 || bps == 0) return false;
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
            uint64_t readOff = partStartLba * sess->sectorSize + static_cast<uint64_t>(fatStartSector + fatSecIdx) * bps;
            if (!sess->read_range(readOff, bps, secBuf)) break;
            cachedSec = fatSecIdx;
        }
        if (inSec + 4 > secBuf.size()) break;
        uint32_t next = u32le(secBuf.data(), inSec);
        if (next < 2 || next >= 0xFFFFFFF8U) break;
        cur = next;
    }
    return !outClusters.empty();
}

static int find_seq_rev(const uint8_t* hay, size_t hayLen, const uint8_t* needle, size_t nLen, size_t minFrom) {
    if (hayLen < nLen || minFrom >= hayLen) return -1;
    for (size_t i = hayLen - nLen; ; --i) {
        if (hay[i] == needle[0] && std::memcmp(hay + i, needle, nLen) == 0) {
            return static_cast<int>(i);
        }
        if (i <= minFrom) break;
    }
    return -1;
}

static uint32_t validate_container_structure(const std::vector<uint8_t>& buf, const std::string& extLower, uint32_t zeroPaddedSectors) {
    if (buf.size() < 8) return DSDR_VAL_UNVERIFIED;
    const uint8_t* d = buf.data();
    size_t n = buf.size();
    uint32_t baseState = DSDR_VAL_UNVERIFIED;

    if (extLower == "jpg" || extLower == "jpeg") {
        if (d[0] == 0xFFU && d[1] == 0xD8U && d[2] == 0xFFU) {
            const uint8_t eoi[2] = {0xFFU, 0xD9U};
            bool hasEoi = find_seq_rev(d, n, eoi, 2, n > 512 ? n - 512 : 2) >= 0 || find_seq(d, n, eoi, 2, 3, n - 2) >= 0;
            baseState = hasEoi ? DSDR_VAL_VALID : DSDR_VAL_TRUNCATED_FOOTER;
        }
    } else if (extLower == "png") {
        if (n >= 16 && std::memcmp(d, "\x89PNG\r\n\x1a\n", 8) == 0) {
            const uint8_t ihdr[4] = {'I', 'H', 'D', 'R'};
            const uint8_t iend[8] = {0x49U, 0x45U, 0x4EU, 0x44U, 0xAEU, 0x42U, 0x60U, 0x82U};
            bool hasIhdr = find_seq(d, std::min<size_t>(n, 64), ihdr, 4, 8, std::min<size_t>(n, 64) - 4) >= 0;
            bool hasIend = n >= 16 && find_seq(d, n, iend, 8, 8, n - 8) >= 0;
            baseState = (hasIhdr && hasIend) ? DSDR_VAL_VALID : (hasIhdr ? DSDR_VAL_TRUNCATED_FOOTER : DSDR_VAL_HEADER_ONLY);
        }
    } else if (extLower == "pdf") {
        if (std::memcmp(d, "%PDF-", 5) == 0) {
            const uint8_t eof[5] = {'%', '%', 'E', 'O', 'F'};
            bool hasEof = find_seq_rev(d, n, eof, 5, n > 2048 ? n - 2048 : 5) >= 0 || find_seq(d, n, eof, 5, 5, n - 5) >= 0;
            baseState = hasEof ? DSDR_VAL_VALID : DSDR_VAL_TRUNCATED_FOOTER;
        }
    } else if (extLower == "zip" || extLower == "docx" || extLower == "xlsx" || extLower == "pptx") {
        if (d[0] == 0x50U && d[1] == 0x4BU && d[2] == 0x03U && d[3] == 0x04U) {
            const uint8_t eocd[4] = {0x50U, 0x4BU, 0x05U, 0x06U};
            bool hasEocd = find_seq_rev(d, n, eocd, 4, n > 4096 ? n - 4096 : 4) >= 0 || find_seq(d, n, eocd, 4, 4, n - 4) >= 0;
            baseState = hasEocd ? DSDR_VAL_VALID : DSDR_VAL_TRUNCATED_FOOTER;
        }
    } else if (extLower == "doc" || extLower == "xls" || extLower == "ppt") {
        const uint8_t oleSig[8] = {0xD0U, 0xCFU, 0x11U, 0xE0U, 0xA1U, 0xB1U, 0x1AU, 0xE1U};
        if (n >= 512 && std::memcmp(d, oleSig, 8) == 0) {
            uint16_t byteOrder = u16le(d, 28);
            uint16_t secShift = u16le(d, 30);
            baseState = (byteOrder == 0xFFFEU && (secShift == 9U || secShift == 12U)) ? DSDR_VAL_VALID : DSDR_VAL_HEADER_ONLY;
        }
    } else if (extLower == "mp4" || extLower == "mov") {
        if (n >= 12 && std::memcmp(d + 4, "ftyp", 4) == 0) {
            const uint8_t moov[4] = {'m', 'o', 'o', 'v'};
            const uint8_t mdat[4] = {'m', 'd', 'a', 't'};
            bool hasBody = find_seq(d, n, moov, 4, 8, n - 4) >= 0 || find_seq(d, n, mdat, 4, 8, n - 4) >= 0;
            baseState = hasBody ? DSDR_VAL_VALID : DSDR_VAL_TRUNCATED_FOOTER;
        }
    } else if (extLower == "gif") {
        if (n >= 12 && (std::memcmp(d, "GIF87a", 6) == 0 || std::memcmp(d, "GIF89a", 6) == 0)) {
            bool hasTrail = d[n - 1] == 0x3BU;
            baseState = hasTrail ? DSDR_VAL_VALID : DSDR_VAL_TRUNCATED_FOOTER;
        }
    } else if (extLower == "wav" || extLower == "avi" || extLower == "webp") {
        if (n >= 12 && std::memcmp(d, "RIFF", 4) == 0) {
            uint32_t declared = u32le(d, 4) + 8U;
            baseState = (n >= declared || n + 512 >= declared) ? DSDR_VAL_VALID : DSDR_VAL_TRUNCATED_FOOTER;
        }
    } else if (extLower == "sqlite") {
        if (n >= 16 && std::memcmp(d, "SQLite format 3", 15) == 0) {
            baseState = DSDR_VAL_VALID;
        }
    } else if (extLower == "cr2" || extLower == "nef" || extLower == "arw" || extLower == "dng" || extLower == "tif" || extLower == "tiff") {
        if (n >= 16 && ((d[0] == 'I' && d[1] == 'I' && d[2] == 0x2AU && d[3] == 0x00U) ||
                        (d[0] == 'M' && d[1] == 'M' && d[2] == 0x00U && d[3] == 0x2AU))) {
            baseState = DSDR_VAL_HEADER_ONLY;
        }
    } else if (extLower == "txt" || extLower == "json" || extLower == "xml" || extLower == "csv") {
        bool hasNull = false;
        size_t chk = std::min<size_t>(n, 512);
        for (size_t k = 0; k < chk; ++k) {
            if (d[k] == 0) { hasNull = true; break; }
        }
        baseState = hasNull ? DSDR_VAL_UNVERIFIED : DSDR_VAL_VALID;
    }

    if (zeroPaddedSectors > 0) {
        if (baseState == DSDR_VAL_VALID || baseState == DSDR_VAL_UNVERIFIED || baseState == DSDR_VAL_HEADER_ONLY) {
            return DSDR_VAL_ZERO_PADDED;
        }
    }
    return baseState;
}

static bool read_artifact_payload_with_report(
    MediaSession* sess,
    const DSDRArtifactDescriptor& art,
    uint64_t maxBytes,
    std::vector<uint8_t>& outBytes,
    uint32_t* outZeroPaddedSectors,
    uint32_t* outValidationState
) {
    outBytes.clear();
    if (outZeroPaddedSectors) *outZeroPaddedSectors = 0;
    if (outValidationState) *outValidationState = DSDR_VAL_UNVERIFIED;

    uint64_t targetSize = std::min(art.sizeBytes, maxBytes);
    if (targetSize == 0) return false;
    uint32_t totalPadded = 0;
    bool ok = false;

    if (art.sourceKind == DSDR_SRC_CARVED_SPAN || art.sourceKind == DSDR_SRC_EXFAT_CONTIG) {
        ok = sess->read_range_fault_tolerant(art.offsetBytes, static_cast<uint32_t>(targetSize), outBytes, &totalPadded);
    } else if (art.sourceKind == DSDR_SRC_NTFS_RESIDENT) {
        std::vector<uint8_t> mftRecBuf;
        if (!sess->read_range(art.offsetBytes, 4096U, mftRecBuf) || mftRecBuf.size() < 512U) return false;
        uint32_t allocRecSz = u32le(mftRecBuf.data(), 28);
        if (allocRecSz < 512U || allocRecSz > mftRecBuf.size() || (allocRecSz & (allocRecSz - 1U)) != 0U) {
            allocRecSz = std::min<uint32_t>(static_cast<uint32_t>(mftRecBuf.size()), 1024U);
        }
        ParsedMftRec parsed{};
        if (!parse_ntfs_record(mftRecBuf.data(), allocRecSz, art.mftRecordNumber, parsed)) return false;
        if (parsed.residentBytes.empty()) return false;
        size_t take = static_cast<size_t>(std::min<uint64_t>(parsed.residentBytes.size(), targetSize));
        outBytes.assign(parsed.residentBytes.begin(), parsed.residentBytes.begin() + take);
        ok = !outBytes.empty();
    } else if (art.sourceKind == DSDR_SRC_NTFS_DATARUNS || art.sourceKind == DSDR_SRC_NTFS_I30 ||
               art.sourceKind == DSDR_SRC_EXT4_EXTENT || art.sourceKind == DSDR_SRC_EXT4_DIRECT ||
               art.sourceKind == DSDR_SRC_EXT4_JOURNAL) {
        uint64_t clusBytes = static_cast<uint64_t>(std::max<uint32_t>(1U, art.sectorsPerCluster)) * std::max<uint32_t>(512U, art.bytesPerSector);
        if (clusBytes == 0) return false;
        if (art.runCount == 0 && art.offsetBytes > 0) {
            ok = sess->read_range_fault_tolerant(art.offsetBytes, static_cast<uint32_t>(targetSize), outBytes, &totalPadded);
        } else {
            outBytes.reserve(static_cast<size_t>(targetSize));
            uint32_t runLimit = std::min<uint32_t>(art.runCount, DSDR_MAX_INLINE_RUNS);
            for (uint32_t r = 0; r < runLimit && outBytes.size() < targetSize; ++r) {
                uint64_t runLen = std::min<uint64_t>(static_cast<uint64_t>(art.runs[r].clusterCount) * clusBytes, targetSize - outBytes.size());
                uint64_t off = art.partitionStartLba * sess->sectorSize + static_cast<uint64_t>(art.runs[r].lcnStart) * clusBytes;
                std::vector<uint8_t> chunk;
                uint32_t chunkPadded = 0;
                if (!sess->read_range_fault_tolerant(off, static_cast<uint32_t>(runLen), chunk, &chunkPadded)) {
                    chunk.assign(static_cast<size_t>(runLen), 0x00U);
                    chunkPadded = static_cast<uint32_t>((runLen + sess->sectorSize - 1ULL) / sess->sectorSize);
                }
                totalPadded += chunkPadded;
                outBytes.insert(outBytes.end(), chunk.begin(), chunk.end());
            }
            ok = !outBytes.empty();
        }
    } else if (art.sourceKind == DSDR_SRC_FAT32_CHAIN || art.sourceKind == DSDR_SRC_EXFAT_CHAIN) {
        uint64_t clusBytes = static_cast<uint64_t>(art.sectorsPerCluster) * art.bytesPerSector;
        if (clusBytes == 0) return false;
        uint32_t maxClus = static_cast<uint32_t>((targetSize + clusBytes - 1) / clusBytes);
        std::vector<uint32_t> clusters;
        bool chained = (art.sourceKind == DSDR_SRC_FAT32_CHAIN)
            ? follow_fat32_chain(sess, art.partitionStartLba, art.fatStartSector, art.bytesPerSector, art.firstCluster, maxClus, clusters)
            : follow_exfat_chain(sess, art.partitionStartLba, art.fatStartSector, art.bytesPerSector, art.firstCluster, maxClus, clusters);
        if (!chained) {
            ok = sess->read_range_fault_tolerant(art.offsetBytes, static_cast<uint32_t>(targetSize), outBytes, &totalPadded);
        } else {
            outBytes.reserve(static_cast<size_t>(targetSize));
            for (uint32_t c : clusters) {
                if (outBytes.size() >= targetSize) break;
                uint64_t take = std::min<uint64_t>(clusBytes, targetSize - outBytes.size());
                uint64_t off = art.partitionStartLba * sess->sectorSize + static_cast<uint64_t>(art.clusterHeapSector + static_cast<uint64_t>(c - 2) * art.sectorsPerCluster) * art.bytesPerSector;
                std::vector<uint8_t> chunk;
                uint32_t chunkPadded = 0;
                if (!sess->read_range_fault_tolerant(off, static_cast<uint32_t>(take), chunk, &chunkPadded)) {
                    chunk.assign(static_cast<size_t>(take), 0x00U);
                    chunkPadded = static_cast<uint32_t>((take + sess->sectorSize - 1ULL) / sess->sectorSize);
                }
                totalPadded += chunkPadded;
                outBytes.insert(outBytes.end(), chunk.begin(), chunk.end());
            }
            ok = !outBytes.empty();
        }
    }

    if (outZeroPaddedSectors) *outZeroPaddedSectors = totalPadded;
    if (ok && outValidationState) {
        std::string ext = art.extension[0] ? std::string(art.extension) : extract_ext_lower(art.fileNameUtf8);
        *outValidationState = validate_container_structure(outBytes, ext, totalPadded);
    }
    return ok;
}

static bool read_artifact_payload(
    MediaSession* sess,
    const DSDRArtifactDescriptor& art,
    uint64_t maxBytes,
    std::vector<uint8_t>& outBytes
) {
    uint32_t dummyPad = 0;
    uint32_t dummyVal = 0;
    return read_artifact_payload_with_report(sess, art, maxBytes, outBytes, &dummyPad, &dummyVal);
}

// ---------------------------------------------------------------------------
// NTFS $I30 B-Tree Index Parser & Linux ext4 Superblock / Inode / Extent Helper
// ---------------------------------------------------------------------------

struct NtfsI30RecoveredEntry {
    uint32_t mftRecNum = 0;
    uint32_t parentRecNum = 5;
    uint64_t fileSize = 0;
    uint64_t modTimeUnix = 0;
    std::string fileName;
    bool fromSlack = false;
};

static bool apply_ntfs_indx_usa_fixup(uint8_t* blk, size_t len) {
    if (len < 512 || std::memcmp(blk, "INDX", 4) != 0) return false;
    uint16_t usaOff = u16le(blk, 4);
    uint16_t usaCnt = u16le(blk, 6);
    if (usaOff < 40 || usaCnt < 2 || static_cast<size_t>(usaOff) + usaCnt * 2U > len) return false;
    uint8_t usn0 = blk[usaOff];
    uint8_t usn1 = blk[usaOff + 1];
    for (uint16_t s = 1; s < usaCnt; ++s) {
        size_t secEnd = static_cast<size_t>(s) * 512U - 2U;
        if (secEnd + 1 >= len) break;
        if (blk[secEnd] == usn0 && blk[secEnd + 1] == usn1) {
            blk[secEnd] = blk[usaOff + s * 2U];
            blk[secEnd + 1] = blk[usaOff + s * 2U + 1U];
        }
    }
    return true;
}

static void parse_i30_index_node(
    const uint8_t* buf,
    size_t bufLen,
    size_t nodeHeaderOff,
    bool scanSlack,
    std::vector<NtfsI30RecoveredEntry>& outEntries
) {
    if (nodeHeaderOff + 16 > bufLen) return;
    uint32_t firstRel = u32le(buf, nodeHeaderOff);
    uint32_t endUsedRel = u32le(buf, nodeHeaderOff + 4);
    uint32_t allocRel = u32le(buf, nodeHeaderOff + 8);
    size_t cur = nodeHeaderOff + firstRel;
    size_t usedEnd = std::min(bufLen, nodeHeaderOff + endUsedRel);
    size_t allocEnd = std::min(bufLen, nodeHeaderOff + allocRel);

    auto tryDecodeEntry = [&](size_t off, size_t maxLim, bool isSlack, uint16_t& outStep) -> bool {
        if (off + 16 > maxLim) return false;
        uint32_t mftRef = u32le(buf, off);
        uint16_t eLen = u16le(buf, off + 8);
        uint16_t fnLen = u16le(buf, off + 10);
        uint32_t eFlags = u32le(buf, off + 12);
        if (eLen < 16 || eLen > 600 || (eLen % 8U) != 0U || off + eLen > maxLim) return false;
        outStep = eLen;
        if ((eFlags & 0x02U) != 0U) return true; // Last dummy node
        if (mftRef < 24 || fnLen < 66 || 16U + fnLen > eLen) return true;
        size_t fnOff = off + 16U;
        uint32_t pRec = u32le(buf, fnOff);
        uint64_t realSz = u64le(buf, fnOff + 48);
        uint8_t nameLen = buf[fnOff + 64];
        if (nameLen == 0 || 66U + static_cast<size_t>(nameLen) * 2U > fnLen) return true;
        std::string nm = utf16le_to_utf8(buf, fnOff + 66U, nameLen, fnOff + fnLen);
        if (!nm.empty() && nm != "." && nm != ".." && nm[0] != '$' && realSz > 0) {
            uint64_t ts = filetime_to_unix(u64le(buf, fnOff + 24));
            outEntries.push_back(NtfsI30RecoveredEntry{mftRef, pRec, realSz, ts, nm, isSlack});
        }
        return true;
    };

    while (cur + 16 <= usedEnd) {
        uint16_t step = 0;
        if (!tryDecodeEntry(cur, usedEnd, false, step)) break;
        uint32_t eFlags = u32le(buf, cur + 12);
        cur += step;
        if ((eFlags & 0x02U) != 0U) break;
    }

    if (scanSlack && allocEnd > cur + 84) {
        size_t sOff = (cur + 7U) & ~size_t(7U);
        while (sOff + 84 <= allocEnd) {
            uint32_t mftRef = u32le(buf, sOff);
            uint16_t eLen = u16le(buf, sOff + 8);
            uint16_t fnLen = u16le(buf, sOff + 10);
            if (mftRef >= 24 && eLen >= 82 && eLen <= 512 && (eLen % 8U) == 0U && fnLen >= 66 && 16U + fnLen <= eLen && sOff + eLen <= allocEnd) {
                uint8_t nameLen = buf[sOff + 16 + 64];
                if (nameLen >= 1 && 66U + static_cast<size_t>(nameLen) * 2U <= fnLen) {
                    uint16_t step = 0;
                    if (tryDecodeEntry(sOff, allocEnd, true, step)) {
                        sOff += step;
                        continue;
                    }
                }
            }
            sOff += 8;
        }
    }
}

struct Ext4SuperInfo {
    bool valid = false;
    uint32_t blockSize = 4096;
    uint64_t blocksCount = 0;
    uint32_t inodesCount = 0;
    uint32_t blocksPerGroup = 8192;
    uint32_t inodesPerGroup = 2048;
    uint16_t inodeSize = 256;
    uint16_t descSize = 32;
    uint32_t firstDataBlock = 0;
    uint32_t groupCount = 0;
};

static bool detect_ext4_at_partition(MediaSession* sess, uint64_t partStartLba, Ext4SuperInfo& out) {
    out = Ext4SuperInfo{};
    if (!sess) return false;
    uint64_t sbOff = partStartLba * sess->sectorSize + 1024ULL;
    std::vector<uint8_t> sb;
    if (!sess->read_range(sbOff, 1024U, sb) || sb.size() < 256) return false;
    uint16_t magic = u16le(sb.data(), 0x38);
    if (magic != 0xEF53U) return false;
    uint32_t logBlk = u32le(sb.data(), 0x18);
    if (logBlk > 6U) return false;
    out.blockSize = 1024U << logBlk;
    out.inodesCount = u32le(sb.data(), 0x00);
    uint32_t loBlocks = u32le(sb.data(), 0x04);
    uint32_t hiBlocks = (u32le(sb.data(), 0x60) & 0x80U) ? u32le(sb.data(), 0x150) : 0U;
    out.blocksCount = static_cast<uint64_t>(loBlocks) | (static_cast<uint64_t>(hiBlocks) << 32);
    out.firstDataBlock = u32le(sb.data(), 0x14);
    out.blocksPerGroup = u32le(sb.data(), 0x20);
    out.inodesPerGroup = u32le(sb.data(), 0x28);
    out.inodeSize = u16le(sb.data(), 0x58);
    if (out.inodeSize < 128U) out.inodeSize = 128U;
    bool is64Bit = (u32le(sb.data(), 0x60) & 0x80U) != 0U;
    uint16_t rawDescSz = u16le(sb.data(), 0xFE);
    out.descSize = (is64Bit && rawDescSz >= 64U) ? rawDescSz : 32U;
    if (out.blocksPerGroup == 0 || out.inodesPerGroup == 0 || out.blocksCount == 0) return false;
    out.groupCount = static_cast<uint32_t>((out.blocksCount + out.blocksPerGroup - 1ULL) / out.blocksPerGroup);
    out.valid = true;
    return true;
}

static bool extract_ext4_inode_runs(
    MediaSession* sess,
    uint64_t partStartLba,
    const Ext4SuperInfo& sb,
    const uint8_t* inodeData,
    std::vector<DSDRClusterRunCompact>& outRuns,
    bool& outIsExtent
) {
    outRuns.clear();
    outIsExtent = ((u32le(inodeData, 0x20) & 0x80000U) != 0U) || (u16le(inodeData + 0x28, 0) == 0xF30AU);
    const uint8_t* iblk = inodeData + 0x28;
    if (outIsExtent) {
        uint16_t magic = u16le(iblk, 0);
        uint16_t entries = u16le(iblk, 2);
        uint16_t depth = u16le(iblk, 6);
        if (magic != 0xF30AU || entries == 0) return false;
        if (depth == 0) {
            uint16_t take = std::min<uint16_t>(entries, 4U);
            for (uint16_t i = 0; i < take; ++i) {
                size_t eOff = 12U + static_cast<size_t>(i) * 12U;
                uint16_t eeLen = u16le(iblk, eOff + 4) & 0x7FFFU;
                uint32_t eeLo = u32le(iblk, eOff + 8);
                if (eeLen > 0 && eeLo > 0) {
                    outRuns.push_back({eeLo, static_cast<uint32_t>(eeLen)});
                }
            }
        } else if (depth == 1 && entries > 0) {
            uint32_t leafBlk = u32le(iblk, 12U + 4U);
            if (leafBlk > 0) {
                std::vector<uint8_t> blkBuf;
                if (sess->read_range(partStartLba * sess->sectorSize + static_cast<uint64_t>(leafBlk) * sb.blockSize, sb.blockSize, blkBuf) && blkBuf.size() >= 24) {
                    if (u16le(blkBuf.data(), 0) == 0xF30AU && u16le(blkBuf.data(), 6) == 0) {
                        uint16_t lEntries = u16le(blkBuf.data(), 2);
                        for (uint16_t i = 0; i < lEntries && (12U + (i + 1) * 12U) <= blkBuf.size() && outRuns.size() < DSDR_MAX_INLINE_RUNS; ++i) {
                            size_t eOff = 12U + static_cast<size_t>(i) * 12U;
                            uint16_t eeLen = u16le(blkBuf.data(), eOff + 4) & 0x7FFFU;
                            uint32_t eeLo = u32le(blkBuf.data(), eOff + 8);
                            if (eeLen > 0 && eeLo > 0) {
                                outRuns.push_back({eeLo, static_cast<uint32_t>(eeLen)});
                            }
                        }
                    }
                }
            }
        }
        return !outRuns.empty();
    } else {
        for (int i = 0; i < 12; ++i) {
            uint32_t blk = u32le(iblk, static_cast<size_t>(i) * 4U);
            if (blk == 0) continue;
            if (!outRuns.empty() && outRuns.back().lcnStart + outRuns.back().clusterCount == blk) {
                outRuns.back().clusterCount++;
            } else if (outRuns.size() < DSDR_MAX_INLINE_RUNS) {
                outRuns.push_back({blk, 1U});
            }
        }
        return !outRuns.empty();
    }
}

} // namespace

DSDR_API bool DSDR_CALL DSDR_GetEngineInfo(DSDREngineInfo* outInfo) {
    if (!outInfo) return false;
    std::memset(outInfo, 0, sizeof(*outInfo));
    dsdr_strcpy(outInfo->version, "5.1.0-deep-recover", sizeof(outInfo->version));
    outInfo->capabilityMask =
        DSDR_CAP_DIRECT_MEDIA_IO |
        DSDR_CAP_NTFS_DEEP |
        DSDR_CAP_FAT32_EXFAT |
        DSDR_CAP_STREAM_CARVE |
        DSDR_CAP_DIRECT_EXPORT |
        DSDR_CAP_PATCH_REBUILD;
    outInfo->supportedSignatureCount = 24;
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

DSDR_API bool DSDR_CALL DSDR_SetSessionLbaBounds(
    DSDRSessionHandle handle,
    uint64_t startLba,
    uint64_t endLba
) {
    if (!handle) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    sess->lbaBoundStart = std::min<uint64_t>(startLba, sess->totalSectors);
    if (endLba == 0 || endLba >= sess->totalSectors) {
        sess->lbaBoundEnd = 0;
    } else if (endLba >= sess->lbaBoundStart) {
        sess->lbaBoundEnd = endLba;
    } else {
        sess->lbaBoundEnd = sess->lbaBoundStart;
    }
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
            Ext4SuperInfo ext4Sb{};
            if (sess->read_range(fLba * sess->sectorSize, sess->sectorSize, vbrSec) && detect_vbr(vbrSec.data(), vbrSec.size(), vbr)) {
                pe.fsKind = vbr.fs;
                pe.vbrValid = 1U;
                const char* fn = vbr.fs == DSDR_FS_NTFS ? "NTFS" : (vbr.fs == DSDR_FS_EXFAT ? "exFAT" : "FAT32");
                dsdr_strcpy(pe.filesystemName, fn, sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "GPT + VBR Intact", sizeof(pe.statusLabel));
            } else if (detect_ext4_at_partition(sess, fLba, ext4Sb)) {
                pe.fsKind = DSDR_FS_EXT4;
                pe.vbrValid = 1U;
                dsdr_strcpy(pe.filesystemName, "ext4", sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "GPT + ext4 Superblock", sizeof(pe.statusLabel));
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
            Ext4SuperInfo ext4Sb{};
            if (sess->read_range(static_cast<uint64_t>(sLba) * sess->sectorSize, sess->sectorSize, vbrSec) && detect_vbr(vbrSec.data(), vbrSec.size(), vbr)) {
                pe.fsKind = vbr.fs;
                pe.vbrValid = 1U;
                const char* fn = vbr.fs == DSDR_FS_NTFS ? "NTFS" : (vbr.fs == DSDR_FS_EXFAT ? "exFAT" : "FAT32");
                dsdr_strcpy(pe.filesystemName, fn, sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "MBR + VBR Intact", sizeof(pe.statusLabel));
            } else if (detect_ext4_at_partition(sess, sLba, ext4Sb)) {
                pe.fsKind = DSDR_FS_EXT4;
                pe.vbrValid = 1U;
                dsdr_strcpy(pe.filesystemName, "ext4", sizeof(pe.filesystemName));
                dsdr_strcpy(pe.statusLabel, "MBR + ext4 Superblock", sizeof(pe.statusLabel));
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
            uint64_t estPhys = 0ULL;
            if (vbr.totalSectors > 0 && vbr.bytesPerSector > 0 && vbr.totalSectors <= (UINT64_MAX - sess->sectorSize) / static_cast<uint64_t>(vbr.bytesPerSector)) {
                estPhys = (vbr.totalSectors * static_cast<uint64_t>(vbr.bytesPerSector) + sess->sectorSize - 1ULL) / sess->sectorSize;
            }
            uint64_t est = estPhys > 0 && cLba + estPhys <= sess->totalSectors
                ? estPhys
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
    bool enableCarve = (depthMode & DSDR_DEPTH_FLAG_NO_CARVE) == 0U;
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

    uint32_t maxNtfsRecs = rawDepth == DSDR_DEPTH_FULL ? 2097152U : (rawDepth == DSDR_DEPTH_DEEP ? 131072U : 16384U);
    uint32_t maxFatDirs = rawDepth == DSDR_DEPTH_FULL ? 16384U : (rawDepth == DSDR_DEPTH_DEEP ? 1024U : 128U);
    uint32_t maxActivePerFs = rawDepth == DSDR_DEPTH_FULL ? 2048U : (rawDepth == DSDR_DEPTH_DEEP ? 512U : 256U);

    uint32_t written = 0;
    uint64_t totalEntries = 0;
    std::set<uint64_t> discoveredOffsets;
    std::vector<LcnInterval> activeByteSpans;

    for (uint32_t pi = 0; pi < partCount && written < maxArtifacts; ++pi) {
        if (sess->aborted.load(std::memory_order_relaxed)) break;
        const auto& part = parts[pi];
        if (sess->lbaBoundEnd > 0 && part.endLba > 0 && (part.endLba < sess->lbaBoundStart || part.startLba > sess->lbaBoundEnd)) {
            continue;
        }

        Ext4SuperInfo ext4Sb{};
        std::vector<uint8_t> vbrSec;
        VbrSummary vbr{};
        bool isVbr = sess->read_range(part.startLba * sess->sectorSize, sess->sectorSize, vbrSec) && detect_vbr(vbrSec.data(), vbrSec.size(), vbr);
        bool isExt4 = !isVbr && detect_ext4_at_partition(sess, part.startLba, ext4Sb);
        if (!isVbr && !isExt4) {
            continue;
        }

        uint32_t bps = isVbr ? vbr.bytesPerSector : sess->sectorSize;
        uint32_t spc = isVbr ? vbr.sectorsPerCluster : std::max<uint32_t>(1U, ext4Sb.blockSize / std::max<uint32_t>(512U, sess->sectorSize));
        uint64_t clusBytes = static_cast<uint64_t>(bps) * spc;

        if (vbr.fs == DSDR_FS_NTFS) {
            uint64_t mftLcn = u64le(vbrSec.data(), 0x30);
            uint64_t mftMirrLcn = u64le(vbrSec.data(), 0x38);
            int8_t recByte = static_cast<int8_t>(vbrSec[0x40]);
            int recShift = recByte < 0 ? -static_cast<int>(recByte) : 0;
            uint32_t recSize = recByte < 0
                ? ((recShift >= 9 && recShift <= 16) ? (1U << recShift) : 1024U)
                : static_cast<uint32_t>(recByte) * bps * spc;
            if (recSize < 512 || recSize > 16384) recSize = 1024;

            std::vector<uint8_t> rec0;
            std::vector<DSDRClusterRunCompact> mftRuns;
            if (sess->read_range(part.startLba * sess->sectorSize + mftLcn * clusBytes, recSize, rec0)) {
                ParsedMftRec p0;
                if (parse_ntfs_record(rec0.data(), rec0.size(), 0, p0) && !p0.runs.empty()) {
                    mftRuns = p0.runs;
                }
            }
            if (mftRuns.empty() && mftMirrLcn > 0) {
                std::vector<uint8_t> mirr0;
                if (sess->read_range(part.startLba * sess->sectorSize + mftMirrLcn * clusBytes, recSize, mirr0)) {
                    ParsedMftRec pm0;
                    if (parse_ntfs_record(mirr0.data(), mirr0.size(), 0, pm0) && !pm0.runs.empty()) {
                        mftRuns = pm0.runs;
                    }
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
            std::unordered_map<uint32_t, ParsedMftRec> mftByRecNum;
            std::vector<ParsedMftRec> dirRecsWithI30;
            std::vector<ParsedMftRec> deletedList;
            std::vector<ParsedMftRec> activeList;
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
                                auto ncIt = nameCache.find(rec.recNum);
                                if (ncIt == nameCache.end() || is_better_filename_cpp(rec.fileName, ncIt->second.name)) {
                                    nameCache[rec.recNum] = NameNode{rec.fileName, rec.parentRecNum, rec.inUse};
                                }
                            }
                            if (rec.recNum == 2 && !rec.runs.empty()) {
                                logFileRuns = rec.runs;
                            } else if (rec.recNum == 6 && !rec.runs.empty()) {
                                bitmapRuns = rec.runs;
                            } else if (rec.fileName == "$UsnJrnl" && !rec.usnJRuns.empty()) {
                                usnJRuns = rec.usnJRuns;
                            }
                            if (rec.isDir && (!rec.indexRootBytes.empty() || !rec.indexAllocRuns.empty()) && dirRecsWithI30.size() < maxFatDirs) {
                                dirRecsWithI30.push_back(rec);
                            }
                            bool isRbEntry = is_recycle_bin_entry_name(rec.fileName);
                            if (rec.inUse && !rec.isDir && rec.recNum >= 24) {
                                for (const auto& ar : rec.runs) {
                                    if (ar.clusterCount > 0) {
                                        activeLcnExtents.push_back({ar.lcnStart, static_cast<uint64_t>(ar.lcnStart) + ar.clusterCount});
                                        uint64_t byteStart = part.startLba * sess->sectorSize + static_cast<uint64_t>(ar.lcnStart) * clusBytes;
                                        activeByteSpans.push_back({byteStart, byteStart + static_cast<uint64_t>(ar.clusterCount) * clusBytes});
                                    }
                                }
                                if (isRbEntry && rec.fileSize > 0) {
                                    // Preserve active $Recycle.Bin $I/$R records so client correlator can restore original filenames
                                    deletedList.push_back(rec);
                                } else if (!rec.fileName.empty() && rec.fileName[0] != '$' && rec.fileSize > 0 && activeList.size() < maxActivePerFs) {
                                    activeList.push_back(rec);
                                }
                            }
                            if (!rec.inUse && !rec.isDir && (!rec.fileName.empty() || !rec.runs.empty() || rec.isResident) &&
                                (rec.fileName.empty() || rec.fileName[0] != '$' || isRbEntry) && rec.fileSize > 0) {
                                deletedList.push_back(rec);
                            }
                            mftByRecNum[rec.recNum] = std::move(rec);
                        }
                        scanned++;
                        totalEntries++;
                    }
                    cur += slice;
                    uint32_t pct = static_cast<uint32_t>(10 + (scanned * 65ULL) / std::max<uint32_t>(1, maxNtfsRecs));
                    sess->set_progress(pct, scanned, maxNtfsRecs, static_cast<uint32_t>(deletedList.size()), 2, "Scanning NTFS $MFT & metadata");
                }
            }

            // NTFS $I30 Directory Index ($INDEX_ROOT + $INDEX_ALLOCATION INDX blocks + slack)
            std::unordered_map<uint32_t, NtfsI30RecoveredEntry> i30ByMft;
            std::vector<NtfsI30RecoveredEntry> i30Orphans;
            for (const auto& dirRec : dirRecsWithI30) {
                if (sess->aborted.load(std::memory_order_relaxed)) break;
                std::vector<NtfsI30RecoveredEntry> localHits;
                if (dirRec.indexRootBytes.size() >= 32) {
                    parse_i30_index_node(dirRec.indexRootBytes.data(), dirRec.indexRootBytes.size(), 16, false, localHits);
                }
                uint32_t indxLimit = rawDepth == DSDR_DEPTH_FULL ? 256U : 64U;
                uint32_t indxRead = 0;
                for (const auto& ir : dirRec.indexAllocRuns) {
                    if (indxRead >= indxLimit) break;
                    uint64_t allocBytes = static_cast<uint64_t>(ir.clusterCount) * clusBytes;
                    for (uint64_t offInRun = 0; offInRun + 4096ULL <= allocBytes && indxRead < indxLimit; offInRun += 4096ULL) {
                        uint64_t diskOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(ir.lcnStart) * clusBytes + offInRun;
                        std::vector<uint8_t> blk;
                        if (!sess->read_range(diskOff, 4096U, blk) || blk.size() < 4096U) break;
                        if (apply_ntfs_indx_usa_fixup(blk.data(), blk.size())) {
                            parse_i30_index_node(blk.data(), blk.size(), 24, true, localHits);
                        }
                        indxRead++;
                    }
                }
                for (auto& h : localHits) {
                    if (h.parentRecNum == 5 && dirRec.recNum != 5) h.parentRecNum = dirRec.recNum;
                    auto iIt = i30ByMft.find(h.mftRecNum);
                    if (iIt == i30ByMft.end() || is_better_filename_cpp(h.fileName, iIt->second.fileName)) {
                        i30ByMft[h.mftRecNum] = h;
                    }
                    auto ncIt = nameCache.find(h.mftRecNum);
                    if (ncIt == nameCache.end() || is_better_filename_cpp(h.fileName, ncIt->second.name)) {
                        nameCache[h.mftRecNum] = NameNode{h.fileName, h.parentRecNum, !h.fromSlack};
                    }
                    auto mIt = mftByRecNum.find(h.mftRecNum);
                    bool missingOrReused = (mIt == mftByRecNum.end()) || (mIt->second.inUse && mIt->second.fileName != h.fileName);
                    if (h.fromSlack && missingOrReused) {
                        i30Orphans.push_back(h);
                    }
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
                if (!usnMap.empty()) {
                    for (const auto& kv : usnMap) {
                        auto ncIt = nameCache.find(kv.first);
                        if (ncIt == nameCache.end() || is_better_filename_cpp(kv.second.fileName, ncIt->second.name)) {
                            nameCache[kv.first] = NameNode{kv.second.fileName, kv.second.parentRecNum, (kv.second.reason & 0x00009000U) == 0U};
                        }
                    }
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
                auto i30It = i30ByMft.find(rec.recNum);
                std::string effName = !rec.fileName.empty()
                    ? rec.fileName
                    : (i30It != i30ByMft.end() ? i30It->second.fileName
                    : (usnIt != usnMap.end() ? usnIt->second.fileName : ("MFT_" + std::to_string(rec.recNum) + ".bin")));
                uint32_t effParent = !rec.fileName.empty()
                    ? rec.parentRecNum
                    : (i30It != i30ByMft.end() ? i30It->second.parentRecNum
                    : (usnIt != usnMap.end() ? usnIt->second.parentRecNum : rec.parentRecNum));
                if (rec.fileName.empty() || rec.bestNamespace == 2 || is_dos_short_alias_name(rec.fileName)) {
                    if (i30It != i30ByMft.end() && is_better_filename_cpp(i30It->second.fileName, effName)) {
                        effName = i30It->second.fileName;
                        if (i30It->second.parentRecNum > 0) effParent = i30It->second.parentRecNum;
                    } else if (usnIt != usnMap.end() && is_better_filename_cpp(usnIt->second.fileName, effName)) {
                        effName = usnIt->second.fileName;
                        if (usnIt->second.parentRecNum > 0) effParent = usnIt->second.parentRecNum;
                    }
                }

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
                if (usnIt != usnMap.end()) art.journalFlags |= DSDR_JFLAG_USNJRNL;
                if (i30It != i30ByMft.end()) art.journalFlags |= DSDR_JFLAG_NTFS_I30;
                if (hasLogRcrd && logfile_contains_utf16_name(logBuf, effName)) art.journalFlags |= DSDR_JFLAG_LOGFILE;

                PathResult pr = buildPath(rec.recNum, effParent, effName);
                if (pr.isOrphan) art.journalFlags |= DSDR_JFLAG_ORPHAN_DIR;
                std::string ext = extract_ext_lower(effName);
                dsdr_strcpy(art.fileNameUtf8, effName.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, pr.fullPath.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));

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
                    art.validationState = validate_container_structure(rec.residentBytes, extract_ext_lower(effName), 0);
                } else {
                    art.sourceKind = DSDR_SRC_NTFS_DATARUNS;
                    art.runCount = static_cast<uint32_t>(std::min<size_t>(rec.runs.size(), DSDR_MAX_INLINE_RUNS));
                    for (uint32_t r = 0; r < art.runCount; ++r) art.runs[r] = rec.runs[r];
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
                                if (bitmapProbe.is_valid()) bitmapProbe.is_cluster_allocated(lcn, bitAlloc);
                                if (inActive) activeOverlapClus++;
                                if (inActive || bitAlloc) conflictClus++;
                            }
                        }

                        std::vector<uint8_t> probe;
                        uint32_t padProbe = 0;
                        bool readOk = sess->read_range_fault_tolerant(art.offsetBytes, static_cast<uint32_t>(std::min<uint64_t>(4096, art.sizeBytes)), probe, &padProbe);
                        bool nonZero = readOk && std::any_of(probe.begin(), probe.end(), [](uint8_t b) { return b != 0; });
                        art.zeroPaddedSectors = padProbe;
                        if (readOk && art.sizeBytes <= 65536ULL) {
                            std::vector<uint8_t> fullBuf;
                            uint32_t padFull = 0;
                            uint32_t valSt = 0;
                            if (read_artifact_payload_with_report(sess, art, 65536ULL, fullBuf, &padFull, &valSt)) {
                                art.validationState = valSt;
                                art.zeroPaddedSectors = padFull;
                                art.footerVerified = (valSt == DSDR_VAL_VALID || valSt == DSDR_VAL_ZERO_PADDED) ? 1U : 0U;
                            }
                        } else if (padProbe > 0) {
                            art.validationState = DSDR_VAL_ZERO_PADDED;
                        }

                        uint32_t cPct = checkedCap > 0 ? static_cast<uint32_t>((conflictClus * 100ULL) / checkedCap) : 0U;
                        art.conflictPct = cPct;

                        if (!nonZero && (cPct > 0 || totalRunClus > 0)) {
                            art.collisionState = padProbe > 0 ? DSDR_COLLISION_BAD_SECTOR_OVERLAP : DSDR_COLLISION_OVERWRITTEN;
                            art.confidencePct = cPct >= 80U ? 15U : 30U;
                            dsdr_strcpy(art.conflictHintUtf8, padProbe > 0 ? "Unreadable sector(s) zero-padded (0x00)" : "Zeroed/TRIM or overwritten initial cluster", sizeof(art.conflictHintUtf8));
                        } else if (cPct >= 80U) {
                            art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                            art.confidencePct = std::max<uint32_t>(18U, 100U - cPct);
                            std::string hint = activeOverlapClus > 0
                                ? ("Reallocated to active file (" + std::to_string(cPct) + "% overlap)")
                                : ("$Bitmap allocated (" + std::to_string(cPct) + "% clusters)");
                            dsdr_strcpy(art.conflictHintUtf8, hint.c_str(), sizeof(art.conflictHintUtf8));
                        } else if (cPct > 0U || padProbe > 0U) {
                            art.collisionState = padProbe > 0U ? DSDR_COLLISION_BAD_SECTOR_OVERLAP : DSDR_COLLISION_PARTIAL;
                            art.confidencePct = std::max<uint32_t>(25U, 95U - cPct);
                            std::string hint = padProbe > 0U
                                ? ("Zero-padded " + std::to_string(padProbe) + " unreadable sector(s)")
                                : ("Partial cluster collision (" + std::to_string(cPct) + "%)");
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
                std::string sm = "NTFS $MFT";
                if (art.journalFlags & DSDR_JFLAG_NTFS_I30) sm += "+$I30";
                if (art.journalFlags & DSDR_JFLAG_USNJRNL) sm += "+$UsnJrnl";
                if (art.journalFlags & DSDR_JFLAG_LOGFILE) sm += "+$LogFile";
                dsdr_strcpy(art.sourceMethod, sm.c_str(), sizeof(art.sourceMethod));
                outArtifacts[written++] = art;
            }

            // Emit additional $I30 B-tree slack hits whose MFT records were overwritten/unreferenced
            for (const auto& i30 : i30Orphans) {
                if (written >= maxArtifacts) break;
                DSDRArtifactDescriptor art{};
                art.artifactIndex = written + 1;
                art.fsKind = DSDR_FS_NTFS;
                art.sourceKind = DSDR_SRC_NTFS_I30;
                art.isDeleted = 1U;
                art.sizeBytes = i30.fileSize;
                art.partitionStartLba = part.startLba;
                art.bytesPerSector = bps;
                art.sectorsPerCluster = spc;
                art.mftRecordNumber = i30.mftRecNum;
                art.journalFlags = DSDR_JFLAG_NTFS_I30 | DSDR_JFLAG_ORPHAN_DIR;
                art.deletedTimestampUnix = i30.modTimeUnix;
                art.confidencePct = 52U;
                art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                art.conflictPct = 100U;
                art.validationState = DSDR_VAL_UNVERIFIED;
                dsdr_strcpy(art.conflictHintUtf8, "Recovered from $I30 INDX slack ($MFT record overwritten)", sizeof(art.conflictHintUtf8));
                PathResult pr = buildPath(i30.parentRecNum, 5, i30.fileName);
                std::string fp = pr.fullPath + "\\" + i30.fileName;
                std::string ext = extract_ext_lower(i30.fileName);
                dsdr_strcpy(art.fileNameUtf8, i30.fileName.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, fp.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                dsdr_strcpy(art.sourceMethod, "NTFS $I30 INDX Slack", sizeof(art.sourceMethod));
                outArtifacts[written++] = art;
            }

            // Append active/existing folder files (isDeleted = 0) up to remaining capacity
            uint32_t ntfsActiveCap = written + maxActivePerFs;
            for (const auto& rec : activeList) {
                if (written >= maxArtifacts || written >= ntfsActiveCap) break;
                PathResult pr = buildPath(rec.recNum, rec.parentRecNum, rec.fileName);
                if (pr.isOrphan) continue;
                DSDRArtifactDescriptor art{};
                art.artifactIndex = written + 1;
                art.fsKind = DSDR_FS_NTFS;
                art.isDeleted = 0U;
                art.sizeBytes = rec.fileSize;
                art.partitionStartLba = part.startLba;
                art.bytesPerSector = bps;
                art.sectorsPerCluster = spc;
                art.mftRecordNumber = rec.recNum;
                art.journalFlags = DSDR_JFLAG_MFT_RECORD;
                art.deletedTimestampUnix = rec.stdModTimeUnix;
                art.collisionState = DSDR_COLLISION_INTACT;
                art.confidencePct = 100U;
                std::string ext = extract_ext_lower(rec.fileName);
                dsdr_strcpy(art.fileNameUtf8, rec.fileName.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, pr.fullPath.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                dsdr_strcpy(art.sourceMethod, "NTFS Active File ($MFT InUse)", sizeof(art.sourceMethod));
                dsdr_strcpy(art.conflictHintUtf8, "Live file currently present in folder", sizeof(art.conflictHintUtf8));
                if (rec.isResident) {
                    art.sourceKind = DSDR_SRC_NTFS_RESIDENT;
                    art.offsetBytes = rec.mftRecordByteOffset > 0
                        ? rec.mftRecordByteOffset
                        : (part.startLba * sess->sectorSize + mftLcn * clusBytes + static_cast<uint64_t>(rec.recNum) * recSize);
                    art.startLba = art.offsetBytes / sess->sectorSize;
                } else {
                    art.sourceKind = DSDR_SRC_NTFS_DATARUNS;
                    art.runCount = static_cast<uint32_t>(std::min<size_t>(rec.runs.size(), DSDR_MAX_INLINE_RUNS));
                    for (uint32_t r = 0; r < art.runCount; ++r) art.runs[r] = rec.runs[r];
                    if (art.runCount > 0) {
                        art.offsetBytes = part.startLba * sess->sectorSize + static_cast<uint64_t>(art.runs[0].lcnStart) * clusBytes;
                        art.startLba = art.offsetBytes / sess->sectorSize;
                    }
                }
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
                    uint64_t fatSecOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(resSec + secIdx) * bps;
                    if (!sess->read_range(fatSecOff, bps, secBuf)) return 0x0FFFFFFFU;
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
            std::vector<DSDRArtifactDescriptor> pendingActiveFat;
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
                int lfnChk = -1;
                for (uint32_t dClus : dirChain) {
                    uint64_t dirOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapStart + static_cast<uint64_t>(dClus - 2) * spc) * bps;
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
                            uint8_t lfnType = dirBytes[e + 12];
                            int chk = dirBytes[e + 13];
                            if (lfnType != 0U) {
                                lfnParts.clear();
                                lfnChk = -1;
                                continue;
                            }
                            if (lfnChk >= 0 && lfnChk != chk) {
                                lfnParts.clear();
                            }
                            lfnChk = chk;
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
                            lfnChk = -1;
                            continue;
                        }
                        uint32_t fClus = (static_cast<uint32_t>(u16le(dirBytes.data(), e + 20)) << 16) | u16le(dirBytes.data(), e + 26);
                        bool isDir = (attr & 0x10U) != 0U;

                        auto trim83 = [&](size_t start, size_t len, bool replaceDel, bool lowerCase) {
                            std::string s;
                            for (size_t k = 0; k < len; ++k) {
                                uint8_t ch = dirBytes[e + start + k];
                                if (k == 0 && replaceDel) ch = '_';
                                else if (k == 0 && !replaceDel && ch == 0x05U) ch = 0xE5U;
                                if (ch != ' ') {
                                    if (lowerCase && ch >= 'A' && ch <= 'Z') ch = static_cast<uint8_t>(ch + 32);
                                    s.push_back(static_cast<char>(ch));
                                }
                            }
                            return s;
                        };
                        uint8_t ntRes = dirBytes[e + 12];

                        if (fb != 0xE5U) {
                            std::string actNm = trim83(0, 8, false, (ntRes & 0x08U) != 0U);
                            std::string actExt3 = trim83(8, 3, false, (ntRes & 0x10U) != 0U);
                            std::string actShort = actExt3.empty() ? actNm : (actNm + "." + actExt3);
                            std::string actFull = !lfnParts.empty() ? [&]() {
                                std::string out;
                                for (const auto& lp : lfnParts) out += lp;
                                return out;
                            }() : actShort;
                            lfnParts.clear();
                            if (isDir && fClus >= 2 && actNm != "." && actNm != "..") {
                                q.push({fClus, job.prefix + "\\" + actFull, job.fromDeletedDir});
                            } else if (!isDir && fClus >= 2) {
                                std::vector<uint32_t> actChain;
                                follow_fat32_chain(sess, part.startLba, resSec, bps, fClus, 256, actChain);
                                for (uint32_t ac : actChain) {
                                    activeClusters.insert(ac);
                                    uint64_t bOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapStart + static_cast<uint64_t>(ac - 2) * spc) * bps;
                                    activeByteSpans.push_back({bOff, bOff + clusBytes});
                                }
                                uint32_t actSz = u32le(dirBytes.data(), e + 28);
                                if (actSz > 0 && actNm != "." && actNm != ".." && pendingActiveFat.size() < maxActivePerFs) {
                                    DSDRArtifactDescriptor actArt{};
                                    actArt.fsKind = DSDR_FS_FAT32;
                                    actArt.sourceKind = DSDR_SRC_FAT32_CHAIN;
                                    actArt.isDeleted = 0U;
                                    actArt.sizeBytes = actSz;
                                    actArt.partitionStartLba = part.startLba;
                                    actArt.bytesPerSector = bps;
                                    actArt.sectorsPerCluster = spc;
                                    actArt.fatStartSector = resSec;
                                    actArt.clusterHeapSector = heapStart;
                                    actArt.firstCluster = fClus;
                                    actArt.offsetBytes = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapStart + static_cast<uint64_t>(fClus - 2) * spc) * bps;
                                    actArt.startLba = actArt.offsetBytes / sess->sectorSize;
                                    actArt.collisionState = DSDR_COLLISION_INTACT;
                                    actArt.confidencePct = 100U;
                                    std::string fp = job.prefix + "\\" + actFull;
                                    std::string ext = extract_ext_lower(actFull);
                                    dsdr_strcpy(actArt.fileNameUtf8, actFull.c_str(), sizeof(actArt.fileNameUtf8));
                                    dsdr_strcpy(actArt.fullPathUtf8, fp.c_str(), sizeof(actArt.fullPathUtf8));
                                    dsdr_strcpy(actArt.extension, ext.c_str(), sizeof(actArt.extension));
                                    dsdr_strcpy(actArt.sourceMethod, "FAT32 Active Entry", sizeof(actArt.sourceMethod));
                                    dsdr_strcpy(actArt.conflictHintUtf8, "Live file currently present in folder", sizeof(actArt.conflictHintUtf8));
                                    pendingActiveFat.push_back(actArt);
                                }
                            }
                            continue;
                        }

                        std::string sName = trim83(0, 8, true, (ntRes & 0x08U) != 0U);
                        std::string sExt = trim83(8, 3, false, (ntRes & 0x10U) != 0U);
                        bool hasLfnMatch = !lfnParts.empty();
                        std::string name;
                        if (hasLfnMatch) {
                            for (const auto& lp : lfnParts) name += lp;
                        } else {
                            name = sExt.empty() ? sName : (sName + "." + sExt);
                        }
                        lfnParts.clear();

                        if (isDir) {
                            if (fClus >= 2 && sName != "." && sName != ".." && !visited.count(fClus)) {
                                uint64_t probeOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapStart + static_cast<uint64_t>(fClus - 2) * spc) * bps;
                                std::vector<uint8_t> dProbe;
                                if (sess->read_range(probeOff, bps, dProbe) && looks_like_fat32_dir_cluster(dProbe)) {
                                    std::string dirLabel = (hasLfnMatch || is_recycle_bin_entry_name(name)) ? name : ("__Deleted_" + name);
                                    q.push({fClus, job.prefix + "\\" + dirLabel, true});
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
                        art.offsetBytes = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapStart + static_cast<uint64_t>(fClus - 2) * spc) * bps;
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
            for (auto& pa : pendingActiveFat) {
                if (written >= maxArtifacts) break;
                pa.artifactIndex = written + 1;
                outArtifacts[written++] = pa;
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
                    uint64_t exFatSecOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(fatOffSec + secIdx) * bps;
                    if (!sess->read_range(exFatSecOff, bps, secBuf)) return 0xFFFFFFFFU;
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
            std::vector<DSDRArtifactDescriptor> pendingActiveEx;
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
                    uint64_t dirOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapOffSec + static_cast<uint64_t>(dClus - 2) * spc) * bps;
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
                                    uint64_t probeOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapOffSec + static_cast<uint64_t>(firstClus - 2) * spc) * bps;
                                    std::vector<uint8_t> dProbe;
                                    if (sess->read_range(probeOff, bps, dProbe) && looks_like_exfat_dir_cluster(dProbe)) {
                                        q.push({firstClus, job.prefix + "\\" + fullName, noFatChain, true});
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
                                    uint64_t bOff = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapOffSec + static_cast<uint64_t>(firstClus + k - 2) * spc) * bps;
                                    activeByteSpans.push_back({bOff, bOff + clusBytes});
                                }
                                if (pendingActiveEx.size() < maxActivePerFs) {
                                    DSDRArtifactDescriptor actArt{};
                                    actArt.fsKind = DSDR_FS_EXFAT;
                                    actArt.sourceKind = noFatChain ? DSDR_SRC_EXFAT_CONTIG : DSDR_SRC_EXFAT_CHAIN;
                                    actArt.isDeleted = 0U;
                                    actArt.sizeBytes = fSize;
                                    actArt.partitionStartLba = part.startLba;
                                    actArt.bytesPerSector = bps;
                                    actArt.sectorsPerCluster = spc;
                                    actArt.fatStartSector = fatOffSec;
                                    actArt.clusterHeapSector = heapOffSec;
                                    actArt.firstCluster = firstClus;
                                    actArt.offsetBytes = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapOffSec + static_cast<uint64_t>(firstClus - 2) * spc) * bps;
                                    actArt.startLba = actArt.offsetBytes / sess->sectorSize;
                                    actArt.collisionState = DSDR_COLLISION_INTACT;
                                    actArt.confidencePct = 100U;
                                    std::string fp = job.prefix + "\\" + fullName;
                                    std::string ext = extract_ext_lower(fullName);
                                    dsdr_strcpy(actArt.fileNameUtf8, fullName.c_str(), sizeof(actArt.fileNameUtf8));
                                    dsdr_strcpy(actArt.fullPathUtf8, fp.c_str(), sizeof(actArt.fullPathUtf8));
                                    dsdr_strcpy(actArt.extension, ext.c_str(), sizeof(actArt.extension));
                                    dsdr_strcpy(actArt.sourceMethod, "exFAT 0x85 Active Entry", sizeof(actArt.sourceMethod));
                                    dsdr_strcpy(actArt.conflictHintUtf8, "Live file currently present in folder", sizeof(actArt.conflictHintUtf8));
                                    pendingActiveEx.push_back(actArt);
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
                        art.offsetBytes = part.startLba * sess->sectorSize + static_cast<uint64_t>(heapOffSec + static_cast<uint64_t>(firstClus - 2) * spc) * bps;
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
            for (auto& pa : pendingActiveEx) {
                if (written >= maxArtifacts) break;
                pa.artifactIndex = written + 1;
                outArtifacts[written++] = pa;
            }
        } else if (isExt4 && ext4Sb.valid) {
            uint64_t partBaseOff = part.startLba * sess->sectorSize;
            uint32_t blkSz = ext4Sb.blockSize;
            uint64_t gdtBlock = (blkSz == 1024U) ? 2ULL : 1ULL;
            uint32_t maxGroups = std::min<uint32_t>(ext4Sb.groupCount, rawDepth == DSDR_DEPTH_FULL ? 4096U : (rawDepth == DSDR_DEPTH_DEEP ? 256U : 32U));

            struct Ext4GroupMeta { uint64_t blockBmp = 0; uint64_t inodeTbl = 0; };
            std::vector<Ext4GroupMeta> groups(maxGroups);
            std::vector<uint8_t> gdtBuf;
            if (sess->read_range(partBaseOff + gdtBlock * blkSz, maxGroups * ext4Sb.descSize, gdtBuf)) {
                for (uint32_t g = 0; g < maxGroups && (g + 1) * ext4Sb.descSize <= gdtBuf.size(); ++g) {
                    const uint8_t* gd = gdtBuf.data() + static_cast<size_t>(g) * ext4Sb.descSize;
                    uint64_t bBmp = u32le(gd, 0);
                    uint64_t iTbl = u32le(gd, 8);
                    if (ext4Sb.descSize >= 64U) {
                        bBmp |= static_cast<uint64_t>(u32le(gd, 32)) << 32;
                        iTbl |= static_cast<uint64_t>(u32le(gd, 40)) << 32;
                    }
                    groups[g].blockBmp = bBmp;
                    groups[g].inodeTbl = iTbl;
                }
            }

            auto isExt4BlockAllocated = [&](uint64_t blkNum) -> bool {
                if (blkNum < ext4Sb.firstDataBlock || ext4Sb.blocksPerGroup == 0) return false;
                uint32_t gIdx = static_cast<uint32_t>((blkNum - ext4Sb.firstDataBlock) / ext4Sb.blocksPerGroup);
                if (gIdx >= groups.size() || groups[gIdx].blockBmp == 0) return false;
                uint32_t rel = static_cast<uint32_t>((blkNum - ext4Sb.firstDataBlock) % ext4Sb.blocksPerGroup);
                uint32_t byteIdx = rel >> 3;
                uint8_t bitMask = static_cast<uint8_t>(1U << (rel & 7U));
                std::vector<uint8_t> bmpPage;
                if (!sess->read_range(partBaseOff + groups[gIdx].blockBmp * blkSz, std::min<uint32_t>(blkSz, byteIdx + 64U), bmpPage)) return false;
                return byteIdx < bmpPage.size() && (bmpPage[byteIdx] & bitMask) != 0U;
            };

            std::unordered_map<uint32_t, std::string> ext4PathMap;
            std::unordered_map<uint32_t, std::string> ext4DeletedDirNames;
            std::unordered_map<uint32_t, std::vector<DSDRClusterRunCompact>> inodeDirBlocks;
            std::set<std::string> jbd2MentionedNames;

            uint32_t maxInodesToRead = rawDepth == DSDR_DEPTH_FULL ? 1048576U : (rawDepth == DSDR_DEPTH_DEEP ? 65536U : 8192U);
            uint32_t scannedInodes = 0;

            struct Ext4DeletedInode {
                uint32_t ino = 0;
                uint64_t sizeBytes = 0;
                uint32_t dtime = 0;
                bool isExtent = false;
                std::vector<DSDRClusterRunCompact> runs;
            };
            std::vector<Ext4DeletedInode> ext4Deleted;

            for (uint32_t g = 0; g < maxGroups && scannedInodes < maxInodesToRead; ++g) {
                if (sess->aborted.load(std::memory_order_relaxed) || groups[g].inodeTbl == 0) continue;
                uint64_t tblBase = partBaseOff + groups[g].inodeTbl * blkSz;
                uint32_t inodesHere = std::min<uint32_t>(ext4Sb.inodesPerGroup, maxInodesToRead - scannedInodes);
                uint32_t tblBytes = inodesHere * ext4Sb.inodeSize;
                uint32_t curOff = 0;
                while (curOff < tblBytes) {
                    uint32_t chunk = std::min<uint32_t>(262144U, tblBytes - curOff);
                    std::vector<uint8_t> ibuf;
                    if (!sess->read_range(tblBase + curOff, chunk, ibuf) || ibuf.size() < ext4Sb.inodeSize) break;
                    uint32_t cnt = static_cast<uint32_t>(ibuf.size() / ext4Sb.inodeSize);
                    for (uint32_t ii = 0; ii < cnt; ++ii) {
                        uint32_t ino = g * ext4Sb.inodesPerGroup + (curOff / ext4Sb.inodeSize) + ii + 1U;
                        const uint8_t* rawIno = ibuf.data() + static_cast<size_t>(ii) * ext4Sb.inodeSize;
                        scannedInodes++;
                        totalEntries++;

                        uint16_t mode = u16le(rawIno, 0x00);
                        uint16_t links = u16le(rawIno, 0x1A);
                        uint32_t dtime = u32le(rawIno, 0x14);
                        uint64_t szLo = u32le(rawIno, 0x04);
                        uint64_t szHi = u32le(rawIno, 0x6C);
                        uint64_t fSize = szLo | ((szHi & 0xFFFFFFFFULL) << 32);
                        bool isDirIno = (mode & 0xF000U) == 0x4000U;
                        bool isRegIno = (mode & 0xF000U) == 0x8000U;

                        std::vector<DSDRClusterRunCompact> runs;
                        bool isExtFlag = false;
                        extract_ext4_inode_runs(sess, part.startLba, ext4Sb, rawIno, runs, isExtFlag);

                        if (ino == 8U && enableJournal && !runs.empty()) {
                            for (const auto& jr : runs) {
                                std::vector<uint8_t> jbuf;
                                uint32_t jtake = static_cast<uint32_t>(std::min<uint64_t>(static_cast<uint64_t>(jr.clusterCount) * blkSz, 262144ULL));
                                if (sess->read_range(partBaseOff + static_cast<uint64_t>(jr.lcnStart) * blkSz, jtake, jbuf) && jbuf.size() >= blkSz) {
                                    if (u32be(jbuf.data(), 0) == 0xC03B3998U) {
                                        for (size_t jb = 0; jb + blkSz <= jbuf.size(); jb += blkSz) {
                                            if (u32be(jbuf.data(), jb) == 0xC03B3998U) continue;
                                            size_t dp = jb;
                                            while (dp + 12 <= jb + blkSz) {
                                                uint32_t dIno = u32le(jbuf.data(), dp);
                                                uint16_t rLen = u16le(jbuf.data(), dp + 4);
                                                uint8_t nLen = jbuf[dp + 6];
                                                uint8_t fType = jbuf[dp + 7];
                                                if (dIno > 0 && rLen >= 8 && dp + rLen <= jb + blkSz && nLen > 0 && nLen <= rLen - 8 && (fType == 1 || fType == 2)) {
                                                    std::string jn(reinterpret_cast<const char*>(jbuf.data() + dp + 8), nLen);
                                                    if (jn != "." && jn != "..") jbd2MentionedNames.insert(jn);
                                                    dp += rLen;
                                                } else {
                                                    dp += 4;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        } else if (isDirIno && !runs.empty() && inodeDirBlocks.size() < maxFatDirs) {
                            inodeDirBlocks[ino] = runs;
                        } else if (isRegIno && (links == 0 || dtime != 0) && ino >= 11U && fSize > 0 && !runs.empty()) {
                            ext4Deleted.push_back(Ext4DeletedInode{ino, fSize, dtime, isExtFlag, std::move(runs)});
                        }
                    }
                    curOff += chunk;
                }
            }

            // Traverse ext4 directories starting from inode 2 to map names & unlinked dir entries
            std::queue<std::pair<uint32_t, std::string>> dq;
            std::set<uint32_t> visitedDirs;
            if (inodeDirBlocks.count(2U)) dq.push({2U, ""});
            while (!dq.empty() && visitedDirs.size() < maxFatDirs) {
                auto [dIno, prefix] = dq.front();
                dq.pop();
                if (!visitedDirs.insert(dIno).second) continue;
                auto it = inodeDirBlocks.find(dIno);
                if (it == inodeDirBlocks.end()) continue;
                for (const auto& dr : it->second) {
                    uint32_t take = static_cast<uint32_t>(std::min<uint64_t>(static_cast<uint64_t>(dr.clusterCount) * blkSz, 65536ULL));
                    std::vector<uint8_t> dbuf;
                    if (!sess->read_range(partBaseOff + static_cast<uint64_t>(dr.lcnStart) * blkSz, take, dbuf)) continue;
                    size_t pos = 0;
                    while (pos + 8 <= dbuf.size()) {
                        uint32_t eIno = u32le(dbuf.data(), pos);
                        uint16_t recLen = u16le(dbuf.data(), pos + 4);
                        uint8_t nLen = dbuf[pos + 6];
                        uint8_t fType = dbuf[pos + 7];
                        if (recLen < 8 || pos + recLen > dbuf.size()) break;
                        if (eIno > 0 && nLen > 0 && 8U + nLen <= recLen) {
                            std::string nm(reinterpret_cast<const char*>(dbuf.data() + pos + 8), nLen);
                            if (nm != "." && nm != "..") {
                                std::string full = prefix + "\\" + nm;
                                ext4PathMap[eIno] = full;
                                if (fType == 2U) dq.push({eIno, full});
                            }
                        }
                        // Check slack inside rec_len for unlinked directory entry ghost
                        size_t ideal = ((8U + nLen + 3U) & ~size_t(3U));
                        if (ideal + 12 <= recLen) {
                            size_t sl = pos + ideal;
                            while (sl + 12 <= pos + recLen) {
                                uint32_t sIno = u32le(dbuf.data(), sl);
                                uint16_t sRec = u16le(dbuf.data(), sl + 4);
                                uint8_t sNlen = dbuf[sl + 6];
                                uint8_t sType = dbuf[sl + 7];
                                if (sIno >= 11 && sIno <= ext4Sb.inodesCount && sNlen > 0 && sNlen <= 128 &&
                                    sl + 8U + sNlen <= pos + recLen && sType <= 7U) {
                                    std::string snm(reinterpret_cast<const char*>(dbuf.data() + sl + 8), sNlen);
                                    bool printable = std::all_of(snm.begin(), snm.end(), [](unsigned char c) { return c >= 0x20 && c != 0x7F; });
                                    if (printable && snm != "." && snm != "..") {
                                        ext4DeletedDirNames[sIno] = prefix + "\\" + snm;
                                        size_t advSlack = (sRec >= 12U && sl + sRec <= pos + recLen)
                                            ? static_cast<size_t>(sRec)
                                            : ((8U + sNlen + 3U) & ~size_t(3U));
                                        sl += std::max<size_t>(12U, advSlack);
                                        continue;
                                    }
                                }
                                sl += 4;
                            }
                        }
                        pos += recLen;
                    }
                }
            }

            for (const auto& di : ext4Deleted) {
                if (written >= maxArtifacts) break;
                std::string fullPath;
                auto pIt = ext4DeletedDirNames.find(di.ino);
                if (pIt != ext4DeletedDirNames.end()) fullPath = pIt->second;
                else if (ext4PathMap.count(di.ino)) fullPath = ext4PathMap[di.ino];
                else fullPath = "\\__Orphaned_Dirs\\ext4_inode_" + std::to_string(di.ino) + ".bin";

                size_t slash = fullPath.find_last_of('\\');
                std::string fileName = (slash != std::string::npos) ? fullPath.substr(slash + 1) : fullPath;
                std::string ext = extract_ext_lower(fileName);

                DSDRArtifactDescriptor art{};
                art.artifactIndex = written + 1;
                art.fsKind = DSDR_FS_EXT4;
                art.sourceKind = di.isExtent ? DSDR_SRC_EXT4_EXTENT : DSDR_SRC_EXT4_DIRECT;
                art.isDeleted = 1U;
                art.sizeBytes = di.sizeBytes;
                art.partitionStartLba = part.startLba;
                art.bytesPerSector = blkSz;
                art.sectorsPerCluster = 1U;
                art.mftRecordNumber = di.ino;
                art.deletedTimestampUnix = di.dtime;
                dsdr_strcpy(art.fileNameUtf8, fileName.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, fullPath.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                art.runCount = static_cast<uint32_t>(std::min<size_t>(di.runs.size(), DSDR_MAX_INLINE_RUNS));
                for (uint32_t r = 0; r < art.runCount; ++r) art.runs[r] = di.runs[r];
                art.offsetBytes = partBaseOff + static_cast<uint64_t>(art.runs[0].lcnStart) * blkSz;
                art.startLba = art.offsetBytes / sess->sectorSize;

                uint64_t totBlks = 0;
                uint64_t allocConflict = 0;
                for (const auto& r : di.runs) {
                    for (uint32_t k = 0; k < r.clusterCount && totBlks < 1024ULL; ++k, ++totBlks) {
                        if (isExt4BlockAllocated(static_cast<uint64_t>(r.lcnStart) + k)) allocConflict++;
                    }
                }
                uint32_t cPct = totBlks > 0 ? static_cast<uint32_t>((allocConflict * 100ULL) / totBlks) : 0U;
                art.conflictPct = cPct;

                std::vector<uint8_t> probe;
                uint32_t padProbe = 0;
                bool readOk = sess->read_range_fault_tolerant(art.offsetBytes, static_cast<uint32_t>(std::min<uint64_t>(4096ULL, art.sizeBytes)), probe, &padProbe);
                bool nonZero = readOk && std::any_of(probe.begin(), probe.end(), [](uint8_t b) { return b != 0; });
                art.zeroPaddedSectors = padProbe;
                if (readOk && art.sizeBytes <= 65536ULL) {
                    std::vector<uint8_t> fullBuf;
                    uint32_t padFull = 0, valSt = 0;
                    if (read_artifact_payload_with_report(sess, art, 65536ULL, fullBuf, &padFull, &valSt)) {
                        art.validationState = valSt;
                        art.zeroPaddedSectors = padFull;
                        art.footerVerified = (valSt == DSDR_VAL_VALID || valSt == DSDR_VAL_ZERO_PADDED) ? 1U : 0U;
                    }
                } else if (padProbe > 0) {
                    art.validationState = DSDR_VAL_ZERO_PADDED;
                }

                if (padProbe > 0) {
                    art.collisionState = DSDR_COLLISION_BAD_SECTOR_OVERLAP;
                    art.confidencePct = 45U;
                    dsdr_strcpy(art.conflictHintUtf8, "ext4 unreadable block sector zero-padded", sizeof(art.conflictHintUtf8));
                } else if (!nonZero || cPct >= 80U) {
                    art.collisionState = DSDR_COLLISION_OVERWRITTEN;
                    art.confidencePct = std::max<uint32_t>(20U, 95U - cPct);
                    dsdr_strcpy(art.conflictHintUtf8, "ext4 block bitmap reallocated", sizeof(art.conflictHintUtf8));
                } else if (cPct > 0U) {
                    art.collisionState = DSDR_COLLISION_PARTIAL;
                    art.confidencePct = std::max<uint32_t>(30U, 92U - cPct);
                    dsdr_strcpy(art.conflictHintUtf8, "ext4 partial block bitmap overlap", sizeof(art.conflictHintUtf8));
                } else {
                    art.collisionState = DSDR_COLLISION_INTACT;
                    art.confidencePct = 95U;
                    dsdr_strcpy(art.conflictHintUtf8, "ext4 blocks unallocated in bitmap", sizeof(art.conflictHintUtf8));
                }

                if (jbd2MentionedNames.count(fileName)) art.journalFlags |= DSDR_JFLAG_EXT4_JOURNAL;
                if (fullPath.rfind("\\__Orphaned", 0) == 0) art.journalFlags |= DSDR_JFLAG_ORPHAN_DIR;

                std::string sm = di.isExtent ? "ext4 Extent Tree (0xF30A)" : "ext4 Direct Block";
                if (art.journalFlags & DSDR_JFLAG_EXT4_JOURNAL) sm += "+JBD2";
                dsdr_strcpy(art.sourceMethod, sm.c_str(), sizeof(art.sourceMethod));
                if (art.offsetBytes > 0) discoveredOffsets.insert(art.offsetBytes);
                outArtifacts[written++] = art;
            }
        }
    }

    // Combined Unallocated Signature Carving across depth tiers (deduplicated)
    if (enableCarve && written < maxArtifacts && !sess->aborted.load(std::memory_order_relaxed)) {
        merge_lcn_intervals(activeByteSpans);
        uint64_t carveCap = rawDepth == DSDR_DEPTH_FULL ? sess->totalBytes : (rawDepth == DSDR_DEPTH_DEEP ? (32ULL * 1024ULL * 1024ULL) : (4ULL * 1024ULL * 1024ULL));
        carveCap = std::min<uint64_t>(carveCap, sess->totalBytes);
        uint32_t maxCarveSlots = rawDepth == DSDR_DEPTH_FULL ? 512U : (rawDepth == DSDR_DEPTH_DEEP ? 192U : 64U);
        uint32_t carveSlots = std::min<uint32_t>(maxCarveSlots, maxArtifacts - written);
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

    uint64_t boundStartByte = sess->lbaBoundStart * sess->sectorSize;
    uint64_t boundEndByte = (sess->lbaBoundEnd > 0 && (sess->lbaBoundEnd + 1ULL) * sess->sectorSize <= sess->totalBytes)
        ? (sess->lbaBoundEnd + 1ULL) * sess->sectorSize
        : sess->totalBytes;
    if (boundStartByte >= boundEndByte) {
        boundStartByte = 0;
        boundEndByte = sess->totalBytes;
    }

    uint64_t spanTotal = boundEndByte - boundStartByte;
    uint64_t scanLimitTotal = (maxScanBytes == 0 || maxScanBytes > spanTotal) ? spanTotal : maxScanBytes;
    const uint64_t chunkSize = 1024ULL * 1024ULL;
    const uint64_t lookahead = 8ULL * 1024ULL * 1024ULL;
    uint64_t cursor = boundStartByte;
    uint64_t endStop = boundStartByte + scanLimitTotal;
    uint32_t written = 0;

    const uint8_t jpegEoi[2] = {0xFFU, 0xD9U};
    const uint8_t pngIend[8] = {0x49U, 0x45U, 0x4EU, 0x44U, 0xAEU, 0x42U, 0x60U, 0x82U};
    const uint8_t pdfEof[5]  = {0x25U, 0x25U, 0x45U, 0x4FU, 0x46U};
    const uint8_t zipEocd[4] = {0x50U, 0x4BU, 0x05U, 0x06U};
    const uint8_t gifEnd[2]  = {0x00U, 0x3BU};
    const uint8_t oleSig[8]  = {0xD0U, 0xCFU, 0x11U, 0xE0U, 0xA1U, 0xB1U, 0x1AU, 0xE1U};

    while (cursor < endStop && written < maxArtifacts) {
        if (sess->aborted.load(std::memory_order_relaxed)) break;
        uint32_t readLen = static_cast<uint32_t>(std::min<uint64_t>(chunkSize + 65536ULL, boundEndByte - cursor));
        if (readLen < 16) break;

        std::vector<uint8_t> buf;
        uint32_t padSectors = 0;
        if (!sess->read_range_fault_tolerant(cursor, readLen, buf, &padSectors) || buf.size() < 16) break;
        size_t innerLimit = std::min<size_t>(buf.size() - 12, static_cast<size_t>(std::min<uint64_t>(chunkSize, endStop - cursor)));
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
                size_t probeSpan = std::min<size_t>(buf.size() - i, 8192U);
                if (find_seq(p, probeSpan, reinterpret_cast<const uint8_t*>("word/"), 5, 26, probeSpan) >= 0) {
                    ext = "docx";
                    sigName = "Word OOXML Document";
                } else if (find_seq(p, probeSpan, reinterpret_cast<const uint8_t*>("xl/"), 3, 26, probeSpan) >= 0) {
                    ext = "xlsx";
                    sigName = "Excel OOXML Workbook";
                } else if (find_seq(p, probeSpan, reinterpret_cast<const uint8_t*>("ppt/"), 4, 26, probeSpan) >= 0) {
                    ext = "pptx";
                    sigName = "PowerPoint OOXML";
                } else {
                    ext = "zip";
                    sigName = "ZIP / Office Archive";
                }
            } else if (i + 512 <= buf.size() && std::memcmp(p, oleSig, 8) == 0) {
                size_t probeSpan = std::min<size_t>(buf.size() - i, 131072U);
                // Search UTF-16LE OLE2 root directory stream signatures
                const uint8_t wd[16] = {'W',0,'o',0,'r',0,'d',0,'D',0,'o',0,'c',0,'u',0};
                const uint8_t xl[16] = {'W',0,'o',0,'r',0,'k',0,'b',0,'o',0,'o',0,'k',0};
                const uint8_t pp[16] = {'P',0,'o',0,'w',0,'e',0,'r',0,'P',0,'o',0,'i',0};
                if (find_seq(p, probeSpan, wd, 16, 512, probeSpan) >= 0) {
                    ext = "doc";
                    sigName = "Legacy Word (.doc)";
                } else if (find_seq(p, probeSpan, xl, 16, 512, probeSpan) >= 0) {
                    ext = "xls";
                    sigName = "Legacy Excel (.xls)";
                } else if (find_seq(p, probeSpan, pp, 16, 512, probeSpan) >= 0) {
                    ext = "ppt";
                    sigName = "Legacy PowerPoint (.ppt)";
                } else {
                    ext = "doc";
                    sigName = "OLE2 Compound Document";
                }
                payLen = std::min<uint64_t>(262144ULL, buf.size() - i);
                eofOk = true;
            } else if (i + 16 <= buf.size() && ((p[0] == 'I' && p[1] == 'I' && p[2] == 0x2AU && p[3] == 0x00U) ||
                                                (p[0] == 'M' && p[1] == 'M' && p[2] == 0x00U && p[3] == 0x2AU))) {
                size_t probeSpan = std::min<size_t>(buf.size() - i, 4096U);
                if (p[0] == 'I' && p[8] == 'C' && p[9] == 'R' && p[10] == 0x02U && p[11] == 0x00U) {
                    ext = "cr2";
                    sigName = "Canon CR2 Camera RAW";
                } else if (find_seq(p, probeSpan, reinterpret_cast<const uint8_t*>("NIKON"), 5, 8, probeSpan) >= 0) {
                    ext = "nef";
                    sigName = "Nikon NEF Camera RAW";
                } else if (find_seq(p, probeSpan, reinterpret_cast<const uint8_t*>("SONY"), 4, 8, probeSpan) >= 0) {
                    ext = "arw";
                    sigName = "Sony ARW Camera RAW";
                } else if (find_seq(p, probeSpan, reinterpret_cast<const uint8_t*>("Adobe"), 5, 8, probeSpan) >= 0) {
                    ext = "dng";
                    sigName = "Adobe DNG Camera RAW";
                }
                if (!ext.empty()) {
                    payLen = std::min<uint64_t>(1048576ULL, buf.size() - i);
                    eofOk = false;
                }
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
                eofOk = true;
                ext = "sqlite";
                sigName = "SQLite 3 Database";
            }

            if (!ext.empty() && payLen > 0) {
                uint64_t absOff = cursor + i;
                uint64_t lba = absOff / sess->sectorSize;
                uint32_t headChk = static_cast<uint32_t>(std::min<uint64_t>(4096ULL, std::min<uint64_t>(payLen, buf.size() - i)));
                size_t valSpan = static_cast<size_t>(std::min<uint64_t>(payLen, buf.size() - i));
                std::vector<uint8_t> valSlice(p, p + valSpan);
                uint32_t valState = validate_container_structure(valSlice, ext, padSectors);

                DSDRArtifactDescriptor art{};
                art.artifactIndex = written + 1;
                art.fsKind = DSDR_FS_CARVED;
                art.sourceKind = DSDR_SRC_CARVED_SPAN;
                art.footerVerified = eofOk ? 1U : 0U;
                art.confidencePct = (valState == DSDR_VAL_VALID) ? 96U : (eofOk ? 90U : 74U);
                art.sizeBytes = payLen;
                art.offsetBytes = absOff;
                art.startLba = lba;
                art.bytesPerSector = sess->sectorSize;
                art.crc32 = dsdr_crc32_ieee(p, headChk);
                art.shannonEntropy = compute_entropy(p, headChk);
                art.validationState = valState;
                art.zeroPaddedSectors = padSectors;

                std::string embName = extract_embedded_name_cpp(valSlice.data(), valSlice.size(), ext);
                std::string fname = !embName.empty()
                    ? embName
                    : ("Carved_" + std::to_string(written + 1) + "_LBA" + std::to_string(lba) + "." + ext);
                std::string fpath = !embName.empty()
                    ? ("\\__Unallocated_Carved\\" + fname)
                    : ("Offset 0x" + std::to_string(absOff) + " (LBA #" + std::to_string(lba) + ")");
                std::string sm = sigName + " (DSDR Native Carver)";
                dsdr_strcpy(art.fileNameUtf8, fname.c_str(), sizeof(art.fileNameUtf8));
                dsdr_strcpy(art.fullPathUtf8, fpath.c_str(), sizeof(art.fullPathUtf8));
                dsdr_strcpy(art.extension, ext.c_str(), sizeof(art.extension));
                dsdr_strcpy(art.sourceMethod, sm.c_str(), sizeof(art.sourceMethod));
                outArtifacts[written++] = art;

                size_t rawStep = std::max<size_t>(512, static_cast<size_t>(std::min<uint64_t>(payLen, 4096ULL)));
                if ((i % 512U) == 0U || i + rawStep >= 4096U) {
                    i = (i + rawStep + 511U) & ~size_t(511U);
                } else {
                    i += rawStep;
                }
                continue;
            }
            i += (i < 4096) ? 1 : 512;
        }

        cursor = std::min<uint64_t>(endStop, cursor + chunkSize);
        uint64_t doneBytes = cursor - boundStartByte;
        uint32_t pct = scanLimitTotal > 0 ? static_cast<uint32_t>((doneBytes * 100ULL) / scanLimitTotal) : 100U;
        sess->set_progress(pct, doneBytes / sess->sectorSize, scanLimitTotal / sess->sectorSize, written, 3, "Streaming multi-signature carver");
    }

    sess->set_progress(100, (cursor - boundStartByte) / sess->sectorSize, scanLimitTotal / sess->sectorSize, written, 3, "Signature carving completed");
    *outCount = written;
    if (outBytesScanned) *outBytesScanned = cursor - boundStartByte;
    return true;
}

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToBuffer(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    uint8_t* outBuffer,
    uint32_t maxBufferBytes,
    uint32_t* outBytesWritten
) {
    uint32_t dummyPad = 0;
    uint32_t dummyVal = 0;
    return DSDR_ExtractArtifactToBufferWithReport(
        handle,
        artifact,
        outBuffer,
        maxBufferBytes,
        outBytesWritten,
        &dummyPad,
        &dummyVal
    );
}

DSDR_API bool DSDR_CALL DSDR_ExtractArtifactToBufferWithReport(
    DSDRSessionHandle handle,
    const DSDRArtifactDescriptor* artifact,
    uint8_t* outBuffer,
    uint32_t maxBufferBytes,
    uint32_t* outBytesWritten,
    uint32_t* outZeroPaddedSectors,
    uint32_t* outValidationState
) {
    if (!handle || !artifact || !outBuffer || !outBytesWritten || maxBufferBytes == 0) return false;
    auto* sess = static_cast<MediaSession*>(handle);
    std::vector<uint8_t> payload;
    if (!read_artifact_payload_with_report(sess, *artifact, maxBufferBytes, payload, outZeroPaddedSectors, outValidationState)) {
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
