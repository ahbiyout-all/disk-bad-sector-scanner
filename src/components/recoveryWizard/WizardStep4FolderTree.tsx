import React from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderTree, HardDrive } from 'lucide-react';
import type { FriendlyDiskLabel } from '../../utils/recoveryDisplayLabels';
import type { FolderTreeNode } from '../../utils/wizardExportHelpers';

export interface WizardStep4FolderTreeProps {
  en: boolean;
  workbenchPaneHeightPx: number;
  sourceDiskInfo?: FriendlyDiskLabel | null;
  totalArtifactsCount: number;
  existingCount: number;
  folderTree: FolderTreeNode;
  selectedFolderPath: string;
  onSelectFolderPath: (path: string) => void;
  expandedFolders: Set<string>;
  onToggleExpandFolder: (path: string) => void;
}

export const WizardStep4FolderTree: React.FC<WizardStep4FolderTreeProps> = ({
  en,
  workbenchPaneHeightPx,
  sourceDiskInfo,
  totalArtifactsCount,
  existingCount,
  folderTree,
  selectedFolderPath,
  onSelectFolderPath,
  expandedFolders,
  onToggleExpandFolder
}) => {
  const renderTreeNodes = (node: FolderTreeNode): React.ReactNode => {
    const hasKids = node.children.length > 0;
    const isExpanded = expandedFolders.has(node.path);
    const isSelected = selectedFolderPath === node.path;
    const recCount = node.path === '\\' ? node.directRecoveryCount : node.recoveryTargetCount;
    const existCount = node.path === '\\' ? node.directExistingCount : node.existingCount;
    const totalHere = node.path === '\\' ? node.directCount : node.totalCount;
    const label =
      node.path === '\\'
        ? sourceDiskInfo
          ? `[${sourceDiskInfo.shortBadge}] ${en ? 'Root (\\)' : '루트 (\\)'}`
          : en
          ? 'Root (\\)'
          : '루트 (\\)'
        : node.name;
    const hasDeletedHere = recCount > 0;
    const onlyDeletedHere = hasDeletedHere && existCount === 0;
    const onlyExistingHere = !hasDeletedHere && existCount > 0;

    return (
      <div key={node.path}>
        <div
          className={`flex items-center gap-1 px-1.5 py-1 rounded cursor-pointer transition-colors ${
            isSelected
              ? 'bg-blue-600 text-white font-semibold'
              : node.isSpecial
              ? 'text-amber-700 dark:text-amber-300 hover:bg-amber-500/10'
              : onlyDeletedHere
              ? 'text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 font-medium'
              : onlyExistingHere
              ? 'text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
          }`}
          style={{ paddingLeft: `${Math.min(node.depth, 4) * 10 + 6}px` }}
          onClick={() => onSelectFolderPath(node.path)}
        >
          {hasKids ? (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onToggleExpandFolder(node.path);
              }}
              className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 shrink-0 cursor-pointer"
            >
              {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          {isExpanded && hasKids ? (
            <FolderOpen
              className={`w-3.5 h-3.5 shrink-0 ${
                isSelected
                  ? 'text-white'
                  : node.isSpecial
                  ? 'text-amber-500'
                  : onlyDeletedHere
                  ? 'text-rose-500 dark:text-rose-400'
                  : onlyExistingHere
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-500 dark:text-amber-400'
              }`}
            />
          ) : (
            <Folder
              className={`w-3.5 h-3.5 shrink-0 ${
                isSelected
                  ? 'text-white'
                  : node.isSpecial
                  ? 'text-amber-500'
                  : onlyDeletedHere
                  ? 'text-rose-500 dark:text-rose-400'
                  : onlyExistingHere
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-500 dark:text-amber-400'
              }`}
            />
          )}
          <span className="truncate flex-1 font-mono text-[11px]">{label}</span>
          <span className="tabular-nums text-[10px] shrink-0">
            {existingCount > 0 ? (
              <>
                {recCount > 0 && (
                  <span
                    title={en ? 'Recovery targets' : '복구대상'}
                    className={`font-mono italic font-bold ${
                      isSelected ? 'text-white' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {recCount}
                  </span>
                )}
                {recCount > 0 && existCount > 0 && <span className="opacity-50 mx-0.5">/</span>}
                {existCount > 0 && (
                  <span
                    title={en ? 'Existing files' : '현재 폴더 존재'}
                    className={`font-sans not-italic font-normal ${
                      isSelected ? 'text-emerald-100' : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {existCount}
                  </span>
                )}
              </>
            ) : (
              <span className="font-mono opacity-80">{totalHere}</span>
            )}
            {node.conflictCount > 0 ? (
              <span className="font-mono opacity-80">{` · !${node.conflictCount}`}</span>
            ) : null}
          </span>
        </div>
        {hasKids && isExpanded && <div>{node.children.map(ch => renderTreeNodes(ch))}</div>}
      </div>
    );
  };

  return (
    <div
      style={{ height: `${workbenchPaneHeightPx}px` }}
      className="lg:col-span-3 border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-[#090D16] flex flex-col min-h-[260px] overflow-hidden"
    >
      <div className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800 space-y-1">
        <div className="flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300">
          <span className="truncate">{en ? 'Directory Tree' : '복원 디렉토리 트리'}</span>
          <span className="font-mono tabular-nums text-slate-400">{totalArtifactsCount}</span>
        </div>
        {sourceDiskInfo && (
          <div
            title={sourceDiskInfo.detail}
            className="flex items-center gap-1.5 text-[10px] font-mono text-blue-700 dark:text-blue-300 min-w-0"
          >
            <HardDrive className="w-3 h-3 shrink-0" />
            <span className="truncate">{sourceDiskInfo.displayName}</span>
          </div>
        )}
      </div>
      <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable] p-1.5 space-y-0.5 text-xs">
        <button
          type="button"
          onClick={() => onSelectFolderPath('__ALL__')}
          className={`w-full text-left px-2 py-1 rounded flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${
            selectedFolderPath === '__ALL__'
              ? 'bg-blue-600 text-white font-semibold'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <FolderTree className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{en ? 'All Folders' : '전체 경로 보기'}</span>
          </span>
          <span className="font-mono tabular-nums text-[10px] opacity-80 shrink-0">
            {totalArtifactsCount}
          </span>
        </button>
        {renderTreeNodes(folderTree)}
      </div>
    </div>
  );
};
