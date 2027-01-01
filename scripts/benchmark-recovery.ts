/**
 * @file benchmark-recovery.ts
 * @brief Deterministic disk-image stress & performance benchmark suite for
 *        Disk Bad Sector Scanner v5.1.0.
 *
 * Benchmarks real-world IT-repair workloads with repeatable synthetic images:
 *   - Fixed VHD container virtual reads (MB/s + p95 latency + checksum)
 *   - Degraded 4-disk RAID 5 single-missing XOR reconstruction
 *   - Sector-aligned multi-format signature carving (16 MiB)
 *   - RFC 9106 Argon2id KDF + AbortController cancellation latency
 *   - Batch SHA-256 artifact deduplication (16 × 256 KiB)
 *   - Forensic JPEG EOI & MP4 Fast-Start structural repair + validation
 *
 * Usage:
 *   npm run benchmark
 *   npm run benchmark -- --json
 *
 * @license Apache-2.0
 */

import { performance } from 'node:perf_hooks';
import { createMemoryByteSource, openVirtualDiskContainer } from '../src/utils/imageContainers';
import {
  carveChunkInWorker,
  computeSha256BatchInWorker,
  reconstructRaid5XorInWorker,
  repairMediaInWorker,
  runArgon2InWorker,
  validateContainerInWorker
} from '../src/utils/workerPool';

interface BenchmarkEntry {
  name: string;
  bytesProcessed: number;
  elapsedMs: number;
  throughputMBs: number;
  p95Ms: number;
  ok: boolean;
  detail: string;
}

function percentile95(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}

function fnv1a32(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function buildSyntheticFixedVhd(payloadBytes: number): { raw: Uint8Array; expectedChecksum: number } {
  const raw = new Uint8Array(payloadBytes + 512);
  let seed = 0x12345678;
  for (let i = 0; i < payloadBytes; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    raw[i] = (seed >>> 24) & 0xff;
  }
  const footer = payloadBytes;
  const magic = new TextEncoder().encode('conectix');
  raw.set(magic, footer);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  view.setUint32(footer + 8, 0x00010000, false); // file format version
  view.setBigUint64(footer + 16, 0xffffffffffffffffn, false); // data offset (fixed)
  view.setBigUint64(footer + 40, BigInt(payloadBytes), false); // original size
  view.setBigUint64(footer + 48, BigInt(payloadBytes), false); // current size
  view.setUint32(footer + 60, 2, false); // disk type = fixed
  return { raw, expectedChecksum: fnv1a32(raw.subarray(0, payloadBytes)) };
}

function buildCarveImage(totalBytes: number): { img: Uint8Array; expectedHits: number } {
  const img = new Uint8Array(totalBytes);
  const patterns: Array<{ bytes: number[]; off?: number }> = [
    { bytes: [0xff, 0xd8, 0xff, 0xe0] }, // jpg
    { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }, // png
    { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37] }, // pdf
    { bytes: [0x50, 0x4b, 0x03, 0x04] }, // zip
    { bytes: [0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], off: 4 } // mp4
  ];
  const stride = 256 * 1024;
  let hits = 0;
  for (let off = 0; off + 512 <= totalBytes; off += stride) {
    const p = patterns[hits % patterns.length];
    img.set(p.bytes, off + (p.off ?? 0));
    hits++;
  }
  return { img, expectedHits: hits };
}

function buildNonFastStartMp4(): Uint8Array {
  const box = (tag: string, payloadLen: number, fill = 0): Uint8Array => {
    const b = new Uint8Array(8 + payloadLen);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, b.length, false);
    for (let i = 0; i < 4; i++) b[4 + i] = tag.charCodeAt(i);
    if (fill) b.fill(fill, 8);
    return b;
  };
  const ftyp = box('ftyp', 12);
  ftyp.set([0x69, 0x73, 0x6f, 0x6d], 8);
  const mdat = box('mdat', 64 * 1024, 0xaa);
  const stco = new Uint8Array(20);
  const sdv = new DataView(stco.buffer);
  sdv.setUint32(0, 20, false);
  stco.set([0x73, 0x74, 0x63, 0x6f], 4);
  sdv.setUint32(12, 1, false); // entry count = 1
  sdv.setUint32(16, ftyp.length + 8, false); // points to mdat payload
  const moov = new Uint8Array(8 + stco.length);
  const mdv = new DataView(moov.buffer);
  mdv.setUint32(0, moov.length, false);
  moov.set([0x6d, 0x6f, 0x6f, 0x76], 4);
  moov.set(stco, 8);

  const out = new Uint8Array(ftyp.length + mdat.length + moov.length);
  out.set(ftyp, 0);
  out.set(mdat, ftyp.length);
  out.set(moov, ftyp.length + mdat.length);
  return out;
}

async function runBenchmarks(): Promise<void> {
  const jsonMode = process.argv.includes('--json');
  const results: BenchmarkEntry[] = [];
  let peakRss = process.memoryUsage().rss;
  const trackRss = () => {
    const cur = process.memoryUsage().rss;
    if (cur > peakRss) peakRss = cur;
  };

  // 1. Fixed VHD Container sequential read (8 MiB in 64 KiB chunks)
  {
    const size = 8 * 1024 * 1024;
    const chunk = 64 * 1024;
    const { raw, expectedChecksum } = buildSyntheticFixedVhd(size);
    const t0 = performance.now();
    const container = await openVirtualDiskContainer(createMemoryByteSource(raw));
    const reassembled = new Uint8Array(size);
    const chunkTimes: number[] = [];
    for (let off = 0; off < size; off += chunk) {
      const cs = performance.now();
      const slice = await container.readRange(off, chunk);
      reassembled.set(slice, off);
      chunkTimes.push(performance.now() - cs);
    }
    const elapsed = performance.now() - t0;
    const checksumOk = fnv1a32(reassembled) === expectedChecksum && container.format === 'vhd-fixed';
    trackRss();
    results.push({
      name: 'VHD Fixed Container Read',
      bytesProcessed: size,
      elapsedMs: elapsed,
      throughputMBs: size / (1024 * 1024) / Math.max(elapsed / 1000, 0.0001),
      p95Ms: percentile95(chunkTimes),
      ok: checksumOk,
      detail: `format=${container.format} checksum=${checksumOk ? 'PASS' : 'FAIL'}`
    });
  }

  // 2. Degraded RAID 5 single-missing XOR reconstruction (4 MiB stripe × 3 surviving disks)
  {
    const stripeLen = 4 * 1024 * 1024;
    const d0 = new Uint8Array(stripeLen).map((_, i) => (i * 31) & 0xff);
    const d1 = new Uint8Array(stripeLen).map((_, i) => (i * 17 + 7) & 0xff);
    const parity = new Uint8Array(stripeLen);
    const expectedMissing = new Uint8Array(stripeLen).map((_, i) => (i * 13 + 99) & 0xff);
    for (let i = 0; i < stripeLen; i++) {
      parity[i] = d0[i] ^ d1[i] ^ expectedMissing[i];
    }
    const t0 = performance.now();
    const recovered = await reconstructRaid5XorInWorker([d0, d1, parity], stripeLen);
    const elapsed = performance.now() - t0;
    let exact = recovered.length === stripeLen;
    if (exact) {
      for (let i = 0; i < stripeLen; i += 4099) {
        if (recovered[i] !== expectedMissing[i]) {
          exact = false;
          break;
        }
      }
    }
    trackRss();
    results.push({
      name: 'RAID 5 Degraded XOR Rebuild',
      bytesProcessed: stripeLen * 3,
      elapsedMs: elapsed,
      throughputMBs: (stripeLen * 3) / (1024 * 1024) / Math.max(elapsed / 1000, 0.0001),
      p95Ms: elapsed,
      ok: exact,
      detail: `exactMatch=${exact ? 'PASS' : 'FAIL'}`
    });
  }

  // 3. Sector-aligned carving scan (16 MiB image)
  {
    const total = 16 * 1024 * 1024;
    const { img, expectedHits } = buildCarveImage(total);
    const t0 = performance.now();
    const hits = await carveChunkInWorker(img, 512, 4096);
    const elapsed = performance.now() - t0;
    const ok = hits.length === expectedHits;
    trackRss();
    results.push({
      name: 'Signature Carve (16 MiB)',
      bytesProcessed: total,
      elapsedMs: elapsed,
      throughputMBs: total / (1024 * 1024) / Math.max(elapsed / 1000, 0.0001),
      p95Ms: elapsed,
      ok,
      detail: `hits=${hits.length}/${expectedHits}`
    });
  }

  // 4. Argon2id KDF + AbortController latency
  {
    const pwd = new TextEncoder().encode('recovery-bench-password');
    const salt = new TextEncoder().encode('bench-salt-16b!!');
    const t0 = performance.now();
    const tag = await runArgon2InWorker({
      password: pwd,
      salt,
      timeCost: 2,
      memoryKiB: 8192,
      parallelism: 1,
      hashLength: 32,
      type: 2
    });
    const elapsed = performance.now() - t0;
    const ac = new AbortController();
    ac.abort();
    const ta0 = performance.now();
    let abortedProperly = false;
    try {
      await runArgon2InWorker(
        { password: pwd, salt, timeCost: 2, memoryKiB: 4096, parallelism: 1, hashLength: 32, type: 2 },
        { signal: ac.signal }
      );
    } catch (err) {
      abortedProperly = err instanceof Error && err.name === 'AbortError';
    }
    const abortMs = performance.now() - ta0;
    trackRss();
    results.push({
      name: 'Argon2id (t=2, m=8MiB, p=1)',
      bytesProcessed: 8 * 1024 * 1024,
      elapsedMs: elapsed,
      throughputMBs: 8 / Math.max(elapsed / 1000, 0.0001),
      p95Ms: abortMs,
      ok: tag.length === 32 && abortedProperly,
      detail: `tagLen=${tag.length} abort=${abortedProperly ? `${abortMs.toFixed(2)}ms` : 'FAIL'}`
    });
  }

  // 5. Batch SHA-256 deduplication (16 × 256 KiB = 4 MiB)
  {
    const items = Array.from({ length: 16 }, (_, i) => {
      const buf = new Uint8Array(256 * 1024);
      buf.fill(i === 15 ? 0 : i & 0xff); // item 15 duplicates item 0
      return { id: `f${i}`, bytes: buf };
    });
    const total = items.reduce((s, it) => s + it.bytes.byteLength, 0);
    const t0 = performance.now();
    const map = await computeSha256BatchInWorker(items);
    const elapsed = performance.now() - t0;
    const dedupOk = map.f0 === map.f15 && map.f0 !== map.f1 && map.f0.length === 64;
    trackRss();
    results.push({
      name: 'SHA-256 Batch Dedup (4 MiB)',
      bytesProcessed: total,
      elapsedMs: elapsed,
      throughputMBs: total / (1024 * 1024) / Math.max(elapsed / 1000, 0.0001),
      p95Ms: elapsed / items.length,
      ok: dedupOk,
      detail: `dupMatch=${dedupOk ? 'PASS' : 'FAIL'}`
    });
  }

  // 6. Forensic JPEG EOI & MP4 Fast-Start repair
  {
    const badJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
    const mp4 = buildNonFastStartMp4();
    const t0 = performance.now();
    const jpgFix = await repairMediaInWorker(badJpeg, 'jpg');
    const mp4Fix = await repairMediaInWorker(mp4, 'mp4');
    const mp4Audit = await validateContainerInWorker(mp4Fix.repaired, 'mp4');
    const elapsed = performance.now() - t0;
    const jpgOk =
      jpgFix.repaired[jpgFix.repaired.length - 2] === 0xff &&
      jpgFix.repaired[jpgFix.repaired.length - 1] === 0xd9;
    const mp4Ok = mp4Fix.actions.length > 0 && mp4Audit.valid && mp4Audit.warnings.length === 0;
    trackRss();
    results.push({
      name: 'Forensic Media Repair (JPG+MP4)',
      bytesProcessed: badJpeg.length + mp4.length,
      elapsedMs: elapsed,
      throughputMBs: (badJpeg.length + mp4.length) / (1024 * 1024) / Math.max(elapsed / 1000, 0.0001),
      p95Ms: elapsed,
      ok: jpgOk && mp4Ok,
      detail: `jpg=${jpgOk ? 'PASS' : 'FAIL'} mp4FastStart=${mp4Ok ? 'PASS' : 'FAIL'}`
    });
  }

  const allOk = results.every(r => r.ok);
  const peakRssMiB = Number((peakRss / (1024 * 1024)).toFixed(2));

  if (jsonMode) {
    console.log(JSON.stringify({ version: '5.1.0', peakRssMiB, allOk, benchmarks: results }, null, 2));
  } else {
    console.log('Disk Bad Sector Scanner v5.1.0 — Recovery Stress Benchmark');
    console.log('--------------------------------------------------------------------------------------------');
    console.log(
      `${'Benchmark'.padEnd(33)} ${'Time (ms)'.padStart(10)} ${'MB/s'.padStart(10)} ${'p95/Lat'.padStart(10)} ${'Status'.padStart(8)}  Detail`
    );
    console.log('--------------------------------------------------------------------------------------------');
    for (const r of results) {
      console.log(
        `${r.name.padEnd(33)} ${r.elapsedMs.toFixed(2).padStart(10)} ${r.throughputMBs.toFixed(1).padStart(10)} ${r.p95Ms.toFixed(2).padStart(10)} ${(r.ok ? 'PASS' : 'FAIL').padStart(8)}  ${r.detail}`
      );
    }
    console.log('--------------------------------------------------------------------------------------------');
    console.log(`Peak RSS: ${peakRssMiB} MiB | Overall: ${allOk ? 'PASS' : 'FAIL'}`);
  }

  if (!allOk) process.exit(1);
}

runBenchmarks().catch(err => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
