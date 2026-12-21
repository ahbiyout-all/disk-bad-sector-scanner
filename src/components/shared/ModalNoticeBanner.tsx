/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DiskSentinel Pro - Shared Modal Notice Banner
 * Standardizes tone, border contrast, and action alignment across everyday and expert modals.
 */

import React from 'react';
import { AlertTriangle, CheckCircle2, FlaskConical, Info, ShieldAlert } from 'lucide-react';

export type ModalNoticeTone = 'info' | 'warning' | 'danger' | 'demo' | 'success';

export interface ModalNoticeBannerProps {
  tone: ModalNoticeTone;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}

const TONE_STYLES: Record<ModalNoticeTone, { wrapper: string; title: string; body: string; icon: string }> = {
  info: {
    wrapper: 'border-sky-200 dark:border-sky-500/35 bg-sky-50/90 dark:bg-sky-950/35',
    title: 'text-sky-900 dark:text-sky-200',
    body: 'text-sky-800/90 dark:text-sky-300/90',
    icon: 'text-sky-600 dark:text-sky-400'
  },
  warning: {
    wrapper: 'border-amber-200 dark:border-amber-500/35 bg-amber-50/90 dark:bg-amber-950/35',
    title: 'text-amber-900 dark:text-amber-200',
    body: 'text-amber-800/90 dark:text-amber-300/90',
    icon: 'text-amber-600 dark:text-amber-400'
  },
  danger: {
    wrapper: 'border-rose-200 dark:border-rose-500/35 bg-rose-50/90 dark:bg-rose-950/35',
    title: 'text-rose-900 dark:text-rose-200',
    body: 'text-rose-800/90 dark:text-rose-300/90',
    icon: 'text-rose-600 dark:text-rose-400'
  },
  demo: {
    wrapper: 'border-amber-300/80 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/30',
    title: 'text-amber-950 dark:text-amber-200',
    body: 'text-amber-800 dark:text-amber-300/90',
    icon: 'text-amber-600 dark:text-amber-400'
  },
  success: {
    wrapper: 'border-emerald-200 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/35',
    title: 'text-emerald-900 dark:text-emerald-200',
    body: 'text-emerald-800/90 dark:text-emerald-300/90',
    icon: 'text-emerald-600 dark:text-emerald-400'
  }
};

function renderDefaultIcon(tone: ModalNoticeTone, className: string) {
  switch (tone) {
    case 'warning':
      return <AlertTriangle className={className} />;
    case 'danger':
      return <ShieldAlert className={className} />;
    case 'demo':
      return <FlaskConical className={className} />;
    case 'success':
      return <CheckCircle2 className={className} />;
    case 'info':
    default:
      return <Info className={className} />;
  }
}

export const ModalNoticeBanner: React.FC<ModalNoticeBannerProps> = ({
  tone,
  title,
  description,
  action,
  icon,
  className = ''
}) => {
  const styles = TONE_STYLES[tone];
  return (
    <div
      role="status"
      data-notice-tone={tone}
      className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 ${styles.wrapper} ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <span className={`mt-0.5 shrink-0 ${styles.icon}`}>
          {icon ?? renderDefaultIcon(tone, 'w-4 h-4')}
        </span>
        <div className="min-w-0 space-y-0.5">
          <div className={`text-xs font-semibold leading-snug ${styles.title}`}>{title}</div>
          {description && (
            <div className={`text-[11px] leading-relaxed ${styles.body}`}>{description}</div>
          )}
        </div>
      </div>
      {action && <div className="shrink-0 flex items-center gap-2">{action}</div>}
    </div>
  );
};
