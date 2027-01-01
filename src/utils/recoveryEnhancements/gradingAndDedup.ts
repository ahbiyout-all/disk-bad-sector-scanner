/**
 * @file gradingAndDedup.ts
 * @brief 4-axis A-F recoverability grading, deduplication, noise filtering, and search compiler.
 * @license Apache-2.0
 */

import type {
  ArtifactCollisionState,
  ArtifactGradeBreakdown,
  ArtifactValidationState,
  RecoverabilityGrade,
  RecoveredFileArtifact
} from "../realRecoveryEngine";
import {
  isBetterFilename,
  isExistingFolderFile,
  isSyntheticOrMangledName
} from "./pauseAndRecycle";

// ---------------------------------------------------------------------------
// 3. 4-Axis Precision Recoverability Grading (A-F)
// ---------------------------------------------------------------------------

export function scoreToGrade(score: number): RecoverabilityGrade {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 55) return 'C';
  if (score >= 30) return 'D';
  return 'F';
}

export function computeRecoverabilityGrading(artifact: RecoveredFileArtifact): {
  grade: RecoverabilityGrade;
  score: number;
  breakdown: ArtifactGradeBreakdown;
} {
  const cState: ArtifactCollisionState = artifact.collisionState || 'intact';
  const conflictPct = Math.max(0, Math.min(100, artifact.conflictPct ?? 0));
  const zeroSectors = artifact.zeroPaddedSectors ?? 0;

  // Axis 1: Cluster allocation integrity (40 pts)
  let clusterIntegrityPts = 40;
  if (cState === 'overwritten') {
    clusterIntegrityPts = Math.max(0, Math.round(((100 - conflictPct) / 100) * 14));
  } else if (cState === 'partial_collision') {
    clusterIntegrityPts = Math.max(8, Math.round(40 * (1 - conflictPct / 100)));
  } else if (cState === 'bad_sector_overlap') {
    clusterIntegrityPts = Math.max(10, 32 - Math.min(20, zeroSectors * 4));
  } else if (cState === 'carved_unallocated') {
    clusterIntegrityPts = artifact.isFragmented ? 30 : 35;
  } else {
    clusterIntegrityPts = 40;
  }

  // Axis 2: Container / Signature structure validation (30 pts)
  const vState: ArtifactValidationState = artifact.validationState || 'unverified';
  let containerValidationPts = 18;
  if (vState === 'valid') containerValidationPts = 30;
  else if (vState === 'truncated_footer') containerValidationPts = 19;
  else if (vState === 'zero_padded') containerValidationPts = Math.max(10, 22 - Math.min(10, zeroSectors * 2));
  else if (vState === 'header_only') containerValidationPts = 15;
  else if (artifact.footerVerified === true) containerValidationPts = 28;

  // Axis 3: Entropy & non-zero payload health (15 pts)
  let entropyHealthPts = 14;
  if (artifact.sizeBytes === 0) {
    entropyHealthPts = 0;
  } else if (cState === 'overwritten' && (artifact.conflictingOwnerHint || '').toLowerCase().includes('zero')) {
    entropyHealthPts = 1;
  } else if (artifact.shannonEntropy !== undefined) {
    if (artifact.shannonEntropy <= 0.15) entropyHealthPts = 2;
    else if (artifact.shannonEntropy >= 1.5) entropyHealthPts = 15;
    else entropyHealthPts = 10;
  } else if (zeroSectors > 0) {
    entropyHealthPts = 9;
  }

  // Axis 4: Metadata / reassembly completeness (15 pts)
  const isExistingLive = isExistingFolderFile(artifact);
  let metadataCompletenessPts = 12;
  const jSrc = (artifact.journalSource || artifact.sourceMethod || '').toLowerCase();
  if (isExistingLive) {
    metadataCompletenessPts = 15;
  } else if (artifact.recycleBinRecovered || jSrc.includes('$mft') || jSrc.includes('ext4') || jSrc.includes('fat')) {
    metadataCompletenessPts = artifact.isOrphanPath ? 12 : 15;
  } else if (jSrc.includes('carv')) {
    metadataCompletenessPts = artifact.footerVerified ? 13 : 9;
  }
  if (!isExistingLive && artifact.isFragmented && !artifact.footerVerified) {
    metadataCompletenessPts = Math.max(6, metadataCompletenessPts - 3);
  }

  // Hard ceiling rules so severely damaged or empty files cannot falsely earn A/B
  let total = Math.max(
    0,
    Math.min(100, clusterIntegrityPts + containerValidationPts + entropyHealthPts + metadataCompletenessPts)
  );
  if (artifact.sizeBytes === 0) total = Math.min(total, 18);
  if (cState === 'overwritten' && conflictPct >= 80) total = Math.min(total, 28);
  if (cState === 'bad_sector_overlap' && zeroSectors > 0) total = Math.min(total, 72);

  const grade = scoreToGrade(total);
  const reasons: string[] = [
    `클러스터 무결성 ${clusterIntegrityPts}/40`,
    `컨테이너 구조 ${containerValidationPts}/30`,
    `엔트로피/실데이터 ${entropyHealthPts}/15`,
    `메타데이터 완결성 ${metadataCompletenessPts}/15`
  ];
  if (isExistingLive) reasons.push('현재 폴더에 존재하는 정상 파일');
  if (artifact.recycleBinRecovered) reasons.push('휴지통($I/$R) 원본 경로·시각 복원됨');
  if (zeroSectors > 0) reasons.push(`배드섹터 ${zeroSectors}섹터 0x00 패딩`);
  if (artifact.isFragmented) reasons.push(`단편화 재조립 (${artifact.fragmentCount || 2}구간)`);

  return {
    grade,
    score: total,
    breakdown: {
      clusterIntegrityPts,
      containerValidationPts,
      entropyHealthPts,
      metadataCompletenessPts,
      reasons
    }
  };
}

export function enrichArtifactWithGrading(artifact: RecoveredFileArtifact): RecoveredFileArtifact {
  const { grade, score, breakdown } = computeRecoverabilityGrading(artifact);
  return {
    ...artifact,
    recoverabilityGrade: grade,
    recoverabilityScore: score,
    gradeBreakdown: breakdown
  };
}

// ---------------------------------------------------------------------------
// 4. Multi-Source Artifact Deduplication & Noise Collapse
// ---------------------------------------------------------------------------

function sourcePriorityScore(a: RecoveredFileArtifact): number {
  let s = 0;
  if (a.recycleBinRecovered) s += 100;
  const js = (a.journalSource || a.sourceMethod || '').toLowerCase();
  if (js.includes('$mft') || js.includes('ext4') || js.includes('fat32') || js.includes('exfat')) s += 60;
  if (js.includes('$usnjrnl') || js.includes('$logfile') || js.includes('jbd2')) s += 20;
  if (js.includes('$i30')) s += 15;
  if (a.collisionState === 'carved_unallocated' || js === 'carved') s += 10;
  if (!a.isOrphanPath) s += 12;
  if (a.footerVerified) s += 8;
  return s + (a.confidencePct || 0) * 0.05;
}

export function deduplicateRecoveredArtifacts(
  artifacts: RecoveredFileArtifact[],
  onLog?: (msg: string) => void
): RecoveredFileArtifact[] {
  if (artifacts.length <= 1) return artifacts.map(enrichArtifactWithGrading);

  const byKey = new Map<string, RecoveredFileArtifact>();
  let collapsed = 0;

  for (const raw of artifacts) {
    const item = enrichArtifactWithGrading(raw);
    const lbaBucket = item.startLba > 0 ? item.startLba : -1;
    const entryBucket = isExistingFolderFile(item) ? 'existing' : 'recovery';
    // Key by entry kind + start LBA + exact size if LBA > 0; resident/metadata-only records keep unique id key
    const dedupKey =
      lbaBucket > 0 && item.sizeBytes > 0
        ? `${entryBucket}:lba:${lbaBucket}:sz:${item.sizeBytes}`
        : `${entryBucket}:id:${item.id}`;

    const existing = byKey.get(dedupKey);
    if (!existing) {
      byKey.set(dedupKey, item);
      continue;
    }
    // Never collapse distinct physical byte offsets if both are explicitly populated
    if (
      item.offsetBytes > 0 &&
      existing.offsetBytes > 0 &&
      item.offsetBytes !== existing.offsetBytes
    ) {
      byKey.set(`${entryBucket}:id:${item.id}`, item);
      continue;
    }

    collapsed++;
    const keepNew = sourcePriorityScore(item) > sourcePriorityScore(existing);
    const winner = keepNew ? item : existing;
    const loser = keepNew ? existing : item;

    const mergedCount = (existing.mergedDuplicateCount || 0) + (item.mergedDuplicateCount || 0) + 1;
    const mergedSource =
      winner.journalSource && loser.journalSource && !winner.journalSource.includes(loser.journalSource)
        ? `${winner.journalSource}+${loser.journalSource}`
        : winner.journalSource || loser.journalSource;

    const winnerBetter = isBetterFilename(loser.name, winner.name);
    const resolvedName = winnerBetter ? loser.name : winner.name;
    const resolvedExt = winnerBetter ? loser.extension : winner.extension;
    const resolvedCategory = winnerBetter ? loser.category : winner.category;
    const resolvedPath = winnerBetter
      ? loser.path
      : winner.path;

    byKey.set(
      dedupKey,
      enrichArtifactWithGrading({
        ...winner,
        name: resolvedName,
        extension: resolvedExt,
        category: resolvedCategory,
        path: resolvedPath,
        mergedDuplicateCount: mergedCount,
        journalSource: mergedSource,
        footerVerified: winner.footerVerified || loser.footerVerified,
        deletedTimestampIso: winner.deletedTimestampIso || loser.deletedTimestampIso,
        originalNameSource: winnerBetter
          ? (loser.originalNameSource || winner.originalNameSource)
          : (winner.originalNameSource || loser.originalNameSource),
        originalNameFallback: winnerBetter
          ? (loser.originalNameFallback || (isSyntheticOrMangledName(winner.name) ? winner.name : undefined) || winner.originalNameFallback)
          : (winner.originalNameFallback || loser.originalNameFallback)
      })
    );
  }

  if (collapsed > 0) {
    onLog?.(`[Deduplicator] Merged ${collapsed} duplicate detection(s) sharing identical start LBA & file size.`);
  }

  return Array.from(byKey.values());
}

export function isLowValueSystemNoise(artifact: RecoveredFileArtifact): boolean {
  if (artifact.sizeBytes <= 0) return true;
  const lowerName = (artifact.name || '').toLowerCase();
  if (
    lowerName === 'desktop.ini' ||
    lowerName === 'thumbs.db' ||
    lowerName === '.ds_store' ||
    lowerName === 'pagefile.sys' ||
    lowerName === 'hiberfil.sys' ||
    lowerName === 'swapfile.sys' ||
    lowerName.startsWith('._') ||
    lowerName.startsWith('$') ||
    lowerName.endsWith('.tmp')
  ) {
    return true;
  }
  const lowerPath = (artifact.path || '').toLowerCase();
  if (
    lowerPath.includes('\\$extend\\') ||
    lowerPath.includes('\\system volume information\\') ||
    lowerPath.includes('\\__macosx\\')
  ) {
    return true;
  }
  return false;
}

const GRADE_RANK: Record<string, number> = { A: 5, B: 4, C: 3, D: 2, F: 1 };

function artifactQualityRank(a: RecoveredFileArtifact): number {
  const gradePts = (GRADE_RANK[a.recoverabilityGrade || 'C'] ?? 3) * 10000;
  const scorePts = (a.recoverabilityScore ?? a.confidencePct ?? 0) * 10;
  const existingBonus = isExistingFolderFile(a) ? 500 : 0;
  const notCarvedBonus =
    a.entryStatus === 'carved' || a.collisionState === 'carved_unallocated' ? 0 : 200;
  const intactBonus = (a.collisionState || 'intact') === 'intact' ? 100 : 0;
  const namedPathBonus = a.isOrphanPath ? 0 : 50;
  return gradePts + scorePts + existingBonus + notCarvedBonus + intactBonus + namedPathBonus;
}

/**
 * Identifies duplicate recovered-file entries (matching CRC32+size, physical startLba+size,
 * or normalized filename+size for non-generic names) and returns the IDs of redundant lower-quality
 * copies so the best recoverable copy always stays visible.
 */
export function identifyDuplicateArtifactIds(artifacts: RecoveredFileArtifact[]): Set<string> {
  const redundantIds = new Set<string>();
  const parent = new Map<string, string>();
  const byId = new Map<string, RecoveredFileArtifact>();

  const crcByRoot = new Map<string, string>();
  const canUnion = (ra: string, rb: string): boolean => {
    const ca = crcByRoot.get(ra);
    const cb = crcByRoot.get(rb);
    return !(ca && cb && ca !== cb);
  };

  const find = (id: string): string => {
    let cur = id;
    while (parent.get(cur) !== cur) {
      const next = parent.get(cur)!;
      parent.set(cur, parent.get(next)!);
      cur = next;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb || !canUnion(ra, rb)) return;
    parent.set(rb, ra);
    const cb = crcByRoot.get(rb);
    if (cb && !crcByRoot.has(ra)) crcByRoot.set(ra, cb);
  };

  const firstByKey = new Map<string, string>();
  const claimKey = (key: string, id: string) => {
    const prev = firstByKey.get(key);
    if (prev) union(prev, id);
    else firstByKey.set(key, id);
  };

  for (const a of artifacts) {
    parent.set(a.id, a.id);
    byId.set(a.id, a);
    const crc = a.crc32Hex && a.crc32Hex.trim().length >= 8 ? a.crc32Hex.trim().toLowerCase() : '';
    if (crc) crcByRoot.set(a.id, crc);
  }

  // Pass 1: exact content match (CRC32 + size)
  for (const a of artifacts) {
    if (a.sizeBytes <= 0) continue;
    const crc = crcByRoot.get(a.id);
    if (crc) claimKey(`crc:${crc}:${a.sizeBytes}`, a.id);
  }
  // Pass 2: same physical startLba + size (skipped if verified CRCs disagree)
  for (const a of artifacts) {
    if (a.sizeBytes <= 0 || a.startLba <= 0) continue;
    claimKey(`lba:${a.startLba}:${a.sizeBytes}`, a.id);
  }
  // Pass 3: non-generic filename + size within same partition (skipped if verified CRCs disagree)
  for (const a of artifacts) {
    if (a.sizeBytes <= 0) continue;
    const cleanName = (a.name || '').trim().toLowerCase();
    if (
      cleanName &&
      !/^(carved|file|recovered|sector|unalloc)[_-]?\d+/i.test(cleanName)
    ) {
      const partScope = a.partitionStartLba !== undefined ? String(a.partitionStartLba) : 'u';
      claimKey(`name:${partScope}:${cleanName}:${a.sizeBytes}`, a.id);
    }
  }

  const groups = new Map<string, RecoveredFileArtifact[]>();
  for (const a of artifacts) {
    const root = find(a.id);
    const list = groups.get(root);
    if (list) list.push(a);
    else groups.set(root, [a]);
  }

  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    let best = list[0];
    let bestRank = artifactQualityRank(best);
    for (let i = 1; i < list.length; i++) {
      const rank = artifactQualityRank(list[i]);
      if (rank > bestRank) {
        best = list[i];
        bestRank = rank;
      }
    }
    for (const item of list) {
      if (item.id !== best.id) redundantIds.add(item.id);
    }
  }

  return redundantIds;
}

// ---------------------------------------------------------------------------
// 5. Search Compiler (Plain / Glob / Regex)
// ---------------------------------------------------------------------------

export function compileArtifactSearchMatcher(
  query: string,
  mode: 'plain' | 'regex'
): { matcher: ((text: string) => boolean) | null; error: string | null } {
  const trimmed = query.trim();
  if (!trimmed) return { matcher: null, error: null };

  if (mode === 'plain') {
    const q = trimmed.toLowerCase();
    return {
      matcher: (text: string) => text.toLowerCase().includes(q),
      error: null
    };
  }

  // Support simple glob shorthand if user enters `*.jpg` without regex escapes
  let pattern = trimmed;
  if (/^\*\.[\w.-]+$/.test(trimmed)) {
    pattern = `^.*\\.${trimmed.slice(2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  }

  if (pattern.length > 160) {
    return {
      matcher: null,
      error: '정규식 패턴은 160자 이하로 입력해 주세요.'
    };
  }

  // Reject nested-quantifier patterns that can cause catastrophic backtracking
  if (/(\([^)]*[+*][^)]*\)|\[[^\]]*\])[+*?{]/.test(pattern) || /\\[1-9][+*?{]/.test(pattern)) {
    return {
      matcher: null,
      error: '성능 저하를 유발할 수 있는 중첩 반복 정규식은 사용할 수 없습니다.'
    };
  }

  try {
    const re = new RegExp(pattern, 'i');
    return {
      matcher: (text: string) => re.test(text),
      error: null
    };
  } catch (err: any) {
    return {
      matcher: null,
      error: err?.message || 'Invalid Regular Expression'
    };
  }
}

