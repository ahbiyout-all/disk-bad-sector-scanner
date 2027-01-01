import React from 'react';
import { AppLocale } from '../types';
import { ArrowRight, FolderCheck, HardDrive, SearchCheck, ShieldCheck } from 'lucide-react';

export type GuidedGoalId = 'quick_health' | 'full_scan' | 'recover_files' | 'archive_partition';

export interface GuidedGoalCardsProps {
  locale: AppLocale;
  isScanning: boolean;
  onSelectGoal: (goal: GuidedGoalId) => void;
}

export const GuidedGoalCards: React.FC<GuidedGoalCardsProps> = React.memo(({
  locale,
  isScanning,
  onSelectGoal
}) => {
  const en = locale === 'en';

  if (isScanning) {
    return null;
  }

  const goals: Array<{
    id: GuidedGoalId;
    index: string;
    title: string;
    description: string;
    cta: string;
    icon: React.ReactNode;
    primary?: boolean;
  }> = [
    {
      id: 'quick_health',
      index: '01',
      title: en ? 'Check Drive Health & SMART' : '건강 상태 · SMART 빠르게 확인',
      description: en
        ? 'View wear level, temperature, and key SMART warning counters.'
        : '현재 드라이브 마모도, 온도 및 주요 SMART 경고 지표를 즉시 확인합니다.',
      cta: en ? 'Run Quick Check' : '빠른 건강 점검',
      icon: <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />,
      primary: true
    },
    {
      id: 'full_scan',
      index: '02',
      title: en ? 'Full Bad Sector Scan' : '정밀 배드섹터 전체 검사',
      description: en
        ? 'Read across the entire surface to pinpoint slow or damaged sectors.'
        : '디스크 전체 구역을 읽어 지연 및 배드섹터 위치를 찾아냅니다.',
      cta: en ? 'Start Full Scan' : '전체 검사 시작',
      icon: <HardDrive className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
    },
    {
      id: 'recover_files',
      index: '03',
      title: en ? 'Recover Deleted or Formatted Files' : '삭제 · 포맷된 파일 되살리기',
      description: en
        ? 'Follow plain-language steps to rescue photos, documents, and folders.'
        : '휴지통 삭제, 빠른 포맷, RAW 오류 드라이브에서 파일을 복구합니다.',
      cta: en ? 'Open Recovery Wizard' : '복구 마법사 열기',
      icon: <SearchCheck className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
    },
    {
      id: 'archive_partition',
      index: '04',
      title: en ? 'Verify Archives & Lost Partitions' : '중요 폴더 무결성 · 파티션 점검',
      description: en
        ? 'Check backup folders for silent corruption or search missing partitions.'
        : '보관용 폴더 손상 여부와 사라진 파티션 경계를 점검합니다.',
      cta: en ? 'Open Check Tools' : '무결성 점검 열기',
      icon: <FolderCheck className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
    }
  ];

  return (
    <section aria-label={en ? 'What would you like to do?' : '원하는 작업을 선택하세요'}>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
        {goals.map(goal => (
          <button
            key={goal.id}
            type="button"
            onClick={() => onSelectGoal(goal.id)}
            className="group text-left bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 hover:border-blue-500/70 dark:hover:border-blue-500/60 rounded-lg p-3.5 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-semibold tabular-nums text-slate-400 dark:text-slate-500">
                  {goal.index}
                </span>
                {goal.icon}
              </div>
              <h3 className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-slate-100 leading-snug">
                {goal.title}
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                {goal.description}
              </p>
            </div>

            <div className="pt-1 flex items-center justify-between border-t border-slate-100 dark:border-slate-800/80 text-[11px] font-semibold">
              <span
                className={
                  goal.primary
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-700 dark:text-slate-300 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors'
                }
              >
                {goal.cta}
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-transform group-hover:translate-x-0.5" />
            </div>
          </button>
        ))}
      </div>
    </section>
  );
});

GuidedGoalCards.displayName = 'GuidedGoalCards';
