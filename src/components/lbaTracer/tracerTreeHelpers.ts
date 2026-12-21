/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - LBA File Tracer Tree & Heatmap Severity Helpers
 * Pure helpers extracted from LbaFileTracerModal.tsx for reuse and unit testing.
 */

import { LbaAffectedFileRecord } from '../../types';
import { HeatmapSeverity } from '../../utils/fileLbaHeatmap';

export interface DirTreeNode {
  id: string;
  name: string;
  path: string;
  children: Map<string, DirTreeNode>;
  files: Array<{ file: LbaAffectedFileRecord; originalIndex: number }>;
}

export function getFileNodeKey(file: LbaAffectedFileRecord, idx: number): string {
  return `file-${file.mftRecordNumber ?? idx}-${file.fileName}-${idx}`;
}

export function buildDirectoryHierarchy(files: LbaAffectedFileRecord[]): DirTreeNode {
  const root: DirTreeNode = {
    id: 'dir-root',
    name: '\\ (볼륨 루트)',
    path: '\\',
    children: new Map(),
    files: []
  };

  files.forEach((file, originalIndex) => {
    const cleanPath = (file.fullPath || `\\${file.fileName}`).replace(/^\\+/, '');
    const segments = cleanPath.split('\\').filter(Boolean);
    const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];

    let cursor = root;
    let builtPath = '';
    for (const seg of dirSegments) {
      builtPath += `\\${seg}`;
      let next = cursor.children.get(seg);
      if (!next) {
        next = {
          id: `dir-${builtPath}`,
          name: seg,
          path: builtPath,
          children: new Map(),
          files: []
        };
        cursor.children.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push({ file, originalIndex });
  });

  return root;
}

export function collectExpandableNodeIds(root: DirTreeNode, files: LbaAffectedFileRecord[]): string[] {
  const ids = ['node-disk', 'node-partition', 'node-lcn', root.id];
  const walkDir = (node: DirTreeNode) => {
    ids.push(node.id);
    for (const child of node.children.values()) {
      walkDir(child);
    }
  };
  walkDir(root);
  files.forEach((f, idx) => {
    ids.push(getFileNodeKey(f, idx));
  });
  return ids;
}

export function countDirSubtreeFiles(node: DirTreeNode): number {
  let total = node.files.length;
  for (const child of node.children.values()) {
    total += countDirSubtreeFiles(child);
  }
  return total;
}

export function getSeverityCellClasses(severity: HeatmapSeverity): string {
  switch (severity) {
    case 'gap':
      return 'bg-slate-100/80 dark:bg-slate-900/60 border border-dashed border-slate-300 dark:border-slate-700';
    case 'unscanned':
      return 'bg-slate-200 dark:bg-slate-800 border border-slate-300/80 dark:border-slate-700';
    case 'healthy':
      return 'bg-emerald-500/85 dark:bg-emerald-600/85 border border-emerald-600/40 dark:border-emerald-500/40';
    case 'low':
      return 'bg-amber-400 dark:bg-amber-500 border border-amber-500/60';
    case 'medium':
      return 'bg-orange-500 dark:bg-orange-500 border border-orange-600/60';
    case 'high':
      return 'bg-red-500 dark:bg-red-600 border border-red-600/60';
    case 'critical':
      return 'bg-rose-700 dark:bg-rose-600 border border-rose-400';
  }
}

export function getSeverityTextLabel(severity: HeatmapSeverity): string {
  switch (severity) {
    case 'gap':
      return '비점유 공백';
    case 'unscanned':
      return '미스캔';
    case 'healthy':
      return '정상 (0%)';
    case 'low':
      return '저밀도 / 지연';
    case 'medium':
      return '중밀도 / 주의';
    case 'high':
      return '고밀도 배드';
    case 'critical':
      return '최고밀도 위험';
  }
}

export function getSeverityTextTone(severity: HeatmapSeverity): string {
  switch (severity) {
    case 'gap':
    case 'unscanned':
      return 'text-slate-600 dark:text-slate-400';
    case 'healthy':
      return 'text-emerald-700 dark:text-emerald-300';
    case 'low':
      return 'text-amber-700 dark:text-amber-300';
    case 'medium':
      return 'text-orange-700 dark:text-orange-300';
    case 'high':
      return 'text-red-700 dark:text-red-300';
    case 'critical':
      return 'text-rose-700 dark:text-rose-300';
  }
}
