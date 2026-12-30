/**
 * @file wizardExportHelpers.ts
 * @brief Pure helper utilities for export path sanitization, collision-safe filename numbering,
 *        folder-tree aggregation, and recoverability grade badge styling in UserRecoveryWizardModal.
 * @license Apache-2.0
 */

import type { RecoverabilityGrade, RecoveredFileArtifact } from "./realRecoveryEngine";
import { isExistingFolderFile } from "./recoveryEnhancements";

export interface FolderTreeNode {
  path: string;
  name: string;
  depth: number;
  directCount: number;
  directRecoveryCount: number;
  directExistingCount: number;
  totalCount: number;
  conflictCount: number;
  existingCount: number;
  recoveryTargetCount: number;
  isSpecial: boolean;
  children: FolderTreeNode[];
}

export function sanitizeExportSegment(seg: string): string {
  return seg
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .trim();
}

export function extractArtifactParentFolder(artifact: RecoveredFileArtifact): string {
  let raw = (artifact.path || '').replace(/\//g, '\\').replace(/\\+/g, '\\').trim();
  if (
    !raw ||
    raw.startsWith('LBA ') ||
    raw.startsWith('LBA #') ||
    raw.startsWith('Residual ') ||
    /^\d+\s+domain/.test(raw)
  ) {
    return '\\';
  }
  if (
    raw.startsWith('Offset 0x') ||
    (artifact.collisionState === 'carved_unallocated' && !raw.startsWith('\\__'))
  ) {
    return '\\__Unallocated_Carved';
  }
  // Strip Windows drive letter prefix like C:\ or \C:\ so root files do not form a fake drive folder
  raw = raw.replace(/^\\?[A-Za-z]:(?=\\|$)/, '');
  let normalized = (raw.startsWith('\\') ? raw : `\\${raw}`).replace(/\\+$/, '') || '\\';
  const lowerPath = normalized.toLowerCase();
  const lowerName = (artifact.name || '').trim().toLowerCase();
  if (lowerName && lowerPath.endsWith(`\\${lowerName}`)) {
    normalized = normalized.slice(0, normalized.length - lowerName.length - 1);
  }
  if (!normalized) return '\\';
  return normalized.startsWith('\\') ? normalized : `\\${normalized}`;
}

export function formatPartitionExportFolderName(artifact: RecoveredFileArtifact): string | null {
  if (artifact.partitionStartLba === undefined || artifact.partitionIndex === undefined) {
    return null;
  }
  const rawLabel = (artifact.partitionLabel || `P${artifact.partitionIndex}`)
    .replace(/^P\d+\s*/i, '')
    .trim();
  const fsPart = sanitizeExportSegment(rawLabel.replace(/\s+/g, '_') || 'Volume') || 'Volume';
  return sanitizeExportSegment(`P${artifact.partitionIndex}_${fsPart}_LBA${artifact.partitionStartLba}`);
}

export function buildRelativeExportSegments(
  artifact: RecoveredFileArtifact,
  preserveFolders: boolean,
  options?: { separatePartitions?: boolean }
): { subSegments: string[]; relFolder: string } {
  if (!preserveFolders) {
    return { subSegments: [], relFolder: '' };
  }
  const parent = extractArtifactParentFolder(artifact);
  const parts = parent
    .split(/[\\/]+/)
    .map(p => p.trim())
    .filter(p => p.length > 0 && p !== '.' && p !== '..' && !/^[A-Za-z]:$/.test(p))
    .map(sanitizeExportSegment)
    .filter(Boolean);
  if (options?.separatePartitions) {
    const partFolder = formatPartitionExportFolderName(artifact);
    if (partFolder) {
      parts.unshift(partFolder);
    }
  }
  return {
    subSegments: parts,
    relFolder: parts.join('/')
  };
}

export function getGradeBadgeClasses(grade: RecoverabilityGrade | undefined): string {
  switch (grade) {
    case 'A':
      return 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'B':
      return 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300';
    case 'C':
      return 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'D':
      return 'border-orange-500/50 bg-orange-500/10 text-orange-700 dark:text-orange-300';
    default:
      return 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300';
  }
}

export function resolveUniqueExportPath(
  artifact: RecoveredFileArtifact,
  preserveFolders: boolean,
  usedRelPaths: Set<string>,
  options?: { separatePartitions?: boolean }
): { subSegments: string[]; relFolder: string; safeName: string; exportRelPath: string } {
  const { subSegments, relFolder } = buildRelativeExportSegments(artifact, preserveFolders, options);
  const baseName = sanitizeExportSegment(artifact.name || 'recovered.bin') || 'recovered.bin';
  let safeName = baseName;
  let exportRelPath = relFolder ? `${relFolder}/${safeName}` : baseName;
  let relKey = exportRelPath.toLowerCase();

  if (usedRelPaths.has(relKey)) {
    const dot = baseName.lastIndexOf('.');
    const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
    const ext = dot > 0 ? baseName.slice(dot) : '';
    let counter = 2;
    while (usedRelPaths.has(relKey)) {
      safeName = sanitizeExportSegment(`${stem}_${counter++}${ext}`) || `recovered_${counter}.bin`;
      exportRelPath = relFolder ? `${relFolder}/${safeName}` : safeName;
      relKey = exportRelPath.toLowerCase();
    }
  }
  usedRelPaths.add(relKey);
  return { subSegments, relFolder, safeName, exportRelPath };
}

export function buildRecoveryFolderTree(artifacts: RecoveredFileArtifact[]): FolderTreeNode {
  const nodeMap = new Map<string, FolderTreeNode>();
  const getOrCreate = (folderPath: string): FolderTreeNode => {
    const mapKey = folderPath.toLowerCase();
    const existing = nodeMap.get(mapKey);
    if (existing) return existing;
    const parts = folderPath.split('\\').filter(Boolean);
    const name = folderPath === '\\' ? '\\' : parts[parts.length - 1] || '\\';
    const isSpecial =
      name.startsWith('__Orphaned') ||
      name.startsWith('__Unallocated') ||
      name.startsWith('__Deleted');
    const created: FolderTreeNode = {
      path: folderPath,
      name,
      depth: parts.length,
      directCount: 0,
      directRecoveryCount: 0,
      directExistingCount: 0,
      totalCount: 0,
      conflictCount: 0,
      existingCount: 0,
      recoveryTargetCount: 0,
      isSpecial,
      children: []
    };
    nodeMap.set(mapKey, created);
    if (folderPath !== '\\') {
      const parentPath = parts.length <= 1 ? '\\' : `\\${parts.slice(0, -1).join('\\')}`;
      const parentNode = getOrCreate(parentPath);
      if (!parentNode.children.some(c => c.path.toLowerCase() === mapKey)) {
        parentNode.children.push(created);
      }
    }
    return created;
  };

  const rootNode = getOrCreate('\\');
  for (const a of artifacts) {
    const parent = extractArtifactParentFolder(a);
    const leaf = getOrCreate(parent);
    const isExisting = isExistingFolderFile(a);
    leaf.directCount++;
    if (isExisting) leaf.directExistingCount++;
    else leaf.directRecoveryCount++;
    const hasConflict =
      a.collisionState === 'partial_collision' ||
      a.collisionState === 'overwritten' ||
      a.collisionState === 'bad_sector_overlap';

    const parts = parent.split('\\').filter(Boolean);
    rootNode.totalCount++;
    if (hasConflict) rootNode.conflictCount++;
    if (isExisting) rootNode.existingCount++;
    else rootNode.recoveryTargetCount++;
    let accum = '';
    for (const seg of parts) {
      accum += `\\${seg}`;
      const ancestor = nodeMap.get(accum.toLowerCase());
      if (ancestor) {
        ancestor.totalCount++;
        if (hasConflict) ancestor.conflictCount++;
        if (isExisting) ancestor.existingCount++;
        else ancestor.recoveryTargetCount++;
      }
    }
  }

  const sortChildren = (node: FolderTreeNode) => {
    node.children.sort((a, b) => {
      if (a.isSpecial !== b.isSpecial) return a.isSpecial ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
    for (const ch of node.children) sortChildren(ch);
  };
  sortChildren(rootNode);
  return rootNode;
}
