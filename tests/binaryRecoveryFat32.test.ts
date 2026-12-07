/**
 * @file binaryRecoveryFat32.test.ts
 * @brief End-to-end binary verification against a genuine MBR + FAT32 disk image
 *        (partition parsing, 0xE5 deleted entry recovery, footer-verified carving, LBA tracing).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildDiagnosticFat32DiskImageBytes } from '../src/utils/browserImageMount';
import {
  buildArtifactsFromTraceResult,
  RawMediaTarget,
  scanDeletedFilesReal,
  scanLostPartitionsReal,
  scanSignatureCarvingReal,
  traceLbaWizardReal,
  validateRecoveredContainerBytes
} from '../src/utils/realRecoveryEngine';

function asciiText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

describe('FAT32 Binary Disk Image Recovery', () => {
  const fat32Bytes = buildDiagnosticFat32DiskImageBytes();
  const target: RawMediaTarget = {
    kind: 'hex_buffer',
    bytes: fat32Bytes,
    label: 'Diagnostic FAT32 8MiB Image'
  };

  it('recovers the MBR FAT32 partition with verified boot sector and root directory', async () => {
    const res = await scanLostPartitionsReal(target, undefined, undefined, undefined, undefined, {
      depth: 'deep',
      includeBackupGpt: false,
      includeMultiFsSuperblocks: true,
      includeFullDiskScan: false
    });

    assert.equal(res.mbrSignatureValid, true);
    assert.equal(res.sectorSize, 512);
    assert.ok(res.partitions.length >= 1, 'Expected at least 1 FAT32 partition');

    const fatPart = res.partitions.find(p => p.filesystem.includes('FAT32') && p.startLba === 2048);
    assert.ok(fatPart, 'Expected FAT32 partition starting at LBA 2048');
    assert.equal(fatPart.vbrValid, true);
    assert.equal(fatPart.fsRootVerified, true);
  });

  it('recovers intact and 0xE5 deleted files with exact binary payloads', async () => {
    const res = await scanDeletedFilesReal(target, {
      scanDepth: 'deep',
      includeUnallocatedCarving: false
    });

    assert.equal(res.detectedFilesystem, 'FAT32');
    assert.ok(res.files.length >= 5, `Expected at least 5 files, got ${res.files.length}`);

    const deletedPng = res.files.find(f => f.name.toUpperCase().includes('HOTO_01.PNG'));
    assert.ok(deletedPng, 'Expected deleted PHOTO_01.PNG (0xE5) to be discovered');
    assert.equal(deletedPng.entryStatus, 'deleted');
    const pngBytes = await deletedPng.extractPayload();
    assert.deepEqual(Array.from(pngBytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(validateRecoveredContainerBytes(pngBytes, 'png').state, 'valid');

    const deletedPdf = res.files.find(f => f.name.toUpperCase().includes('EPORT.PDF'));
    assert.ok(deletedPdf, 'Expected deleted REPORT.PDF (0xE5) to be discovered');
    assert.equal(deletedPdf.entryStatus, 'deleted');
    const pdfBytes = await deletedPdf.extractPayload();
    assert.ok(asciiText(pdfBytes).startsWith('%PDF-1.4'));
    assert.ok(asciiText(pdfBytes).includes('%%EOF'));
    assert.equal(validateRecoveredContainerBytes(pdfBytes, 'pdf').state, 'valid');

    const deletedJson = res.files.find(f => f.name.toUpperCase().includes('UDIT.JSN'));
    assert.ok(deletedJson, 'Expected deleted AUDIT.JSN (0xE5) to be discovered');
    const parsedJson = JSON.parse(asciiText(await deletedJson.extractPayload()));
    assert.equal(parsedJson.integrity, 'CRC32_VERIFIED');
    assert.equal(parsedJson.recoveredFrom, 'FAT32 Cluster 7');

    const activeReadme = res.files.find(f => f.name.toUpperCase() === 'README.TXT');
    assert.ok(activeReadme, 'Expected intact README.TXT');
    assert.equal(activeReadme.entryStatus, 'existing');
    assert.ok(asciiText(await activeReadme.extractPayload()).includes('Disk Bad Sector Scanner'));
  });

  it('carves footer-verified PNG and PDF signatures directly from raw sectors', async () => {
    const carveRes = await scanSignatureCarvingReal(target, {
      fileFilterType: 'all',
      maxScanBytes: fat32Bytes.length,
      maxFiles: 50,
      skipPrecheckEncryptedSpans: true
    });

    const pngCarves = carveRes.files.filter(f => f.extension === 'png' && f.footerVerified);
    const pdfCarves = carveRes.files.filter(f => f.extension === 'pdf' && f.footerVerified);
    assert.ok(pngCarves.length >= 1, 'Expected at least 1 footer-verified carved PNG');
    assert.ok(pdfCarves.length >= 1, 'Expected at least 1 footer-verified carved PDF');

    const carvedPdfBytes = await pdfCarves[0].extractPayload();
    assert.equal(validateRecoveredContainerBytes(carvedPdfBytes, 'pdf').state, 'valid');
  });

  it('traces LBA ownership on FAT32 data clusters and extracts matching file bytes', async () => {
    const scanRes = await scanDeletedFilesReal(target, {
      scanDepth: 'standard',
      includeUnallocatedCarving: false
    });
    const pdfArtifact = scanRes.files.find(f => f.name.toUpperCase().includes('EPORT.PDF'));
    assert.ok(pdfArtifact);
    assert.ok(pdfArtifact.startLba > 2048);

    const trace = await traceLbaWizardReal(target, pdfArtifact.startLba);
    assert.equal(trace.supported, true);
    assert.equal(trace.filesystem, 'FAT32');
    assert.ok(trace.affectedFiles.length >= 1, 'Expected affected file at PDF startLba');

    const rebuilt = buildArtifactsFromTraceResult(target, trace);
    assert.ok(rebuilt.length >= 1);
    const tracedBytes = await rebuilt[0].extractPayload();
    assert.ok(asciiText(tracedBytes).startsWith('%PDF-1.4'));
  });
});
