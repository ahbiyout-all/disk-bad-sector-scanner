import React from 'react';
import { BookOpen, Building2, Sparkles } from 'lucide-react';
import { AppLocale } from '../types';
import { PROJECT_INFO } from '../config/projectInfo';

export interface AppFooterProps {
  locale: AppLocale;
  isBrowserSimulatorMode: boolean;
  onCheckUpdates: () => void;
  onOpenAbout: () => void;
}

export function AppFooter({
  locale,
  isBrowserSimulatorMode,
  onCheckUpdates,
  onOpenAbout
}: AppFooterProps) {
  const en = locale === 'en';
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800/80 py-2 bg-white/70 dark:bg-[#0F172A]/70 text-xs text-slate-500 dark:text-slate-400">
      <div className="max-w-[1440px] mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
          {PROJECT_INFO.appName} {PROJECT_INFO.version} ·{' '}
          {isBrowserSimulatorMode ? (en ? 'Visual Simulator' : '웹 시뮬레이터') : 'Win32/Tauri'}
        </span>

        <div className="flex flex-wrap items-center justify-center gap-3 text-[11px]">
          <a
            href={PROJECT_INFO.developer.blogUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-amber-500 dark:hover:text-amber-400 font-mono transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5 text-amber-500" />
            <span>Blog</span>
          </a>
          <a
            href={PROJECT_INFO.developer.affiliation.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-blue-500 dark:hover:text-blue-400 font-mono transition-colors"
          >
            <Building2 className="w-3.5 h-3.5 text-blue-500" />
            <span>CISNet</span>
          </a>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCheckUpdates}
            className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:border-blue-500 text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-blue-500" />
            <span>{en ? 'Check Updates' : '업데이트 확인'}</span>
          </button>
          <button
            type="button"
            onClick={onOpenAbout}
            className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            {en ? 'About' : '정보'}
          </button>
        </div>
      </div>
    </footer>
  );
}
