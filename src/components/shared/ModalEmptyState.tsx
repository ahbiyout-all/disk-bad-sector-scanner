/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Shared Modal Empty State
 * Provides uniform empty/no-results presentation across everyday and expert views.
 */

import React from 'react';
import { FolderSearch } from 'lucide-react';

export interface ModalEmptyStateProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export const ModalEmptyState: React.FC<ModalEmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className = ''
}) => {
  return (
    <div
      className={`rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 px-4 py-8 text-center flex flex-col items-center justify-center gap-2 ${className}`}
    >
      <div className="text-slate-400 dark:text-slate-500">
        {icon ?? <FolderSearch className="w-7 h-7" />}
      </div>
      <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">{title}</div>
      {description && (
        <div className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 max-w-md">
          {description}
        </div>
      )}
      {action && <div className="pt-1.5 flex items-center gap-2">{action}</div>}
    </div>
  );
};
