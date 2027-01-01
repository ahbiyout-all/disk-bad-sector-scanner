/**
 * @file ClonerPipelineDashboard.tsx
 * @brief Multi-pass ddrescue pipeline progress cards, domain interval map,
 *        6-card telemetry strip, and live retry/escalation log extracted from LbaImageClonerModal.
 * @license Apache-2.0
 */

import React from 'react';
import { Activity, HardDrive, RefreshCw } from 'lucide-react';
import type {
  DdrescueBackendStatus,
  DdrescueRetryEvent,
  LbaCloneSessionState
} from '../../types';
import type { RecoveryDdrescuePlanResult } from '../../utils/recoveryDllBridge';
import { formatScanDuration } from '../../utils/scanSpeedAndEta';

export interface ClonerStatsSummary {
  totalSectors: number;
  finishedSectors: number;
  nonTriedSectors: number;
  nonTrimmedSectors: number;
  nonScrapedSectors: number;
  badSectors: number;
  rescuedPct: number | string;
}

export interface ClonerMultiPassMetrics {
  pass1Pct: number;
  pass1Rescued: number;
  pass2Pct: number;
  pass2Rescued: number;
  pass2Queued: number;
  pass3Pct: number;
  rescuedOnRetry: number;
  totalRetries: number;
  retryEvents: DdrescueRetryEvent[];
}

export interface ClonerPipelineDashboardProps {
  currentPhase: string;
  phaseBadgeText: string;
  backendStatus: DdrescueBackendStatus | null;
  writtenMb: string;
  elapsedSec: string;
  stats: ClonerStatsSummary | null;
  chunkSectors: number;
  rangeSectorCount: number;
  session: LbaCloneSessionState | null;
  multiPassMetrics: ClonerMultiPassMetrics;
  recoveryPlan: RecoveryDdrescuePlanResult | null;
}

export const ClonerPipelineDashboard: React.FC<ClonerPipelineDashboardProps> = ({
  currentPhase,
  phaseBadgeText,
  backendStatus,
  writtenMb,
  elapsedSec,
  stats,
  chunkSectors,
  rangeSectorCount,
  session,
  multiPassMetrics,
  recoveryPlan
}) => (
  <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-3.5">
    <div className="flex items-center justify-between flex-wrap gap-2">
      <div className="flex items-center gap-2">
        <HardDrive className="w-4 h-4 text-blue-500" />
        <span className="font-bold text-slate-900 dark:text-white">{phaseBadgeText}</span>
        {backendStatus && (
          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px] text-slate-600 dark:text-slate-300">
            LBA #{backendStatus.currentLba.toLocaleString()}
          </span>
        )}
      </div>
      <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
        <span className="text-slate-500 dark:text-slate-400">{writtenMb} MB</span>
        <span className="text-slate-500 dark:text-slate-400">{elapsedSec}s</span>
        {backendStatus && (backendStatus.isRunning || backendStatus.phase === 'paused') && (
          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
            {backendStatus.etaSeconds === 0
              ? '남은 0초'
              : typeof backendStatus.etaSeconds === 'number' && backendStatus.etaSeconds > 0
              ? `~${formatScanDuration(backendStatus.etaSeconds)}`
              : '계산 중'}
          </span>
        )}
        <span className="text-blue-600 dark:text-blue-400 font-bold">
          {backendStatus ? `${backendStatus.throughputMbSec.toFixed(1)} MB/s` : '0.0 MB/s'}
        </span>
        <span className="text-slate-900 dark:text-white font-bold">
          {stats ? `${typeof stats.rescuedPct === 'number' ? stats.rescuedPct.toFixed(2) : stats.rescuedPct}%` : '0.00%'}
        </span>
      </div>
    </div>

    {/* 3-Pass Dedicated Pipeline Progress Cards */}
    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
      <div
        className={`p-3 rounded-lg border transition-colors ${
          currentPhase === 'copying'
            ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
        }`}
      >
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
            Pass 1 · 고속 복사 (Copying)
          </span>
          <span className="text-[11px] font-mono font-bold text-blue-600 dark:text-blue-400">
            {multiPassMetrics.pass1Pct}%
          </span>
        </div>
        <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden mb-1.5">
          <div
            className="h-full bg-blue-500 transition-all duration-200"
            style={{ width: `${multiPassMetrics.pass1Pct}%` }}
          />
        </div>
        <div className="flex justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span>성공: {multiPassMetrics.pass1Rescued.toLocaleString()} sec</span>
          <span>청크: {chunkSectors}</span>
        </div>
      </div>

      <div
        className={`p-3 rounded-lg border transition-colors ${
          currentPhase === 'trimming'
            ? 'border-amber-500 bg-amber-50/70 dark:bg-amber-950/30'
            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
        }`}
      >
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
            Pass 2 · 경계 분할 (Trimming)
          </span>
          <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
            {multiPassMetrics.pass2Pct}%
          </span>
        </div>
        <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden mb-1.5">
          <div
            className="h-full bg-amber-500 transition-all duration-200"
            style={{ width: `${multiPassMetrics.pass2Pct}%` }}
          />
        </div>
        <div className="flex justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span>분할 구출: {multiPassMetrics.pass2Rescued.toLocaleString()} sec</span>
          <span>대기: {multiPassMetrics.pass2Queued.toLocaleString()}</span>
        </div>
      </div>

      <div
        className={`p-3 rounded-lg border transition-colors ${
          currentPhase === 'retrying'
            ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/30'
            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
        }`}
      >
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
            Pass 3 · 스크래핑 (Retrying)
          </span>
          <span className="text-[11px] font-mono font-bold text-orange-600 dark:text-orange-400">
            {multiPassMetrics.pass3Pct}%
          </span>
        </div>
        <div className="w-full h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden mb-1.5">
          <div
            className="h-full bg-orange-500 transition-all duration-200"
            style={{ width: `${multiPassMetrics.pass3Pct}%` }}
          />
        </div>
        <div className="flex justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span>재시도 구출: {multiPassMetrics.rescuedOnRetry.toLocaleString()}</span>
          <span>총 재시도: {multiPassMetrics.totalRetries.toLocaleString()}회</span>
        </div>
      </div>
    </div>

    {/* Domain Interval Bar */}
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
        <span>도메인 섹터 맵 (복구 완료 / 분할 대기 / 스크래핑 / 영구 불량)</span>
        <span className="font-mono">
          {session ? `Intervals: ${session.intervals.length.toLocaleString()}` : 'Ready'}
        </span>
      </div>
      <div className="w-full h-4 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden flex border border-slate-300/60 dark:border-slate-700/60">
        {session && stats && stats.totalSectors > 0 ? (
          session.intervals.slice(0, 240).map((iv, idx) => {
            const pct = (iv.sectorCount / stats.totalSectors) * 100;
            const bg =
              iv.status === 'finished'
                ? iv.attempts > 1
                  ? 'bg-teal-500'
                  : 'bg-emerald-500'
                : iv.status === 'bad_sector'
                ? 'bg-red-500'
                : iv.status === 'non_scraped'
                ? 'bg-orange-500'
                : iv.status === 'non_trimmed'
                ? 'bg-amber-400'
                : 'bg-slate-400/30';
            return (
              <div
                key={`${iv.startLba}-${idx}`}
                className={`h-full ${bg}`}
                style={{ width: `${Math.max(0.25, pct)}%` }}
                title={`LBA #${iv.startLba.toLocaleString()} (${iv.sectorCount.toLocaleString()} sectors) · 상태: ${iv.status} · 시도/재시도: ${iv.attempts}회${iv.lastErrorCode ? ` · Win32 Error ${iv.lastErrorCode}` : ''}`}
              />
            );
          })
        ) : (
          <div className="h-full w-full bg-slate-300/40 dark:bg-slate-700/30" />
        )}
      </div>
      <div className="flex items-center gap-3 flex-wrap text-[10px] text-slate-500 dark:text-slate-400 pt-0.5">
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-emerald-500" />1차 복사 완료</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-teal-500" />재시도 구출</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-amber-400" />Trimming 대기</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-orange-500" />Scraping 대기</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-red-500" />영구 불량 (BAD)</span>
      </div>
      {recoveryPlan && (
        <div className="pt-1.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
          <span>
            {recoveryPlan.engineSource === 'native-cpp-dll'
              ? 'DiskSentinelRecovery.dll'
              : recoveryPlan.engineSource === 'rust-parity-fallback'
              ? 'Recovery Rust Parity'
              : 'TS Parity'}{' '}
            · 병합 구간 {recoveryPlan.coalescedIntervalCount.toLocaleString()}개
          </span>
          <span>
            권고 다음 패스: <strong className="text-blue-600 dark:text-blue-400 uppercase">{recoveryPlan.suggestedPhase}</strong>
            {recoveryPlan.hasNextWork
              ? ` (LBA #${recoveryPlan.nextWorkStartLba.toLocaleString()} · ${recoveryPlan.nextWorkSectorCount} sec)`
              : ' (전 구간 처리 완료)'}
          </span>
        </div>
      )}
    </div>

    {/* 6-Card Telemetry Strip */}
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono tabular-nums">
      <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
        <div className="text-[10px] text-slate-500 font-sans">복구 완료 (Finished)</div>
        <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
          {stats ? stats.finishedSectors.toLocaleString() : 0}
        </div>
      </div>
      <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
        <div className="text-[10px] text-slate-500 font-sans">미시도 (Non-Tried)</div>
        <div className="text-sm font-bold text-slate-700 dark:text-slate-300">
          {stats ? stats.nonTriedSectors.toLocaleString() : rangeSectorCount.toLocaleString()}
        </div>
      </div>
      <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
        <div className="text-[10px] text-slate-500 font-sans">경계/스크래핑 대기</div>
        <div className="text-sm font-bold text-amber-600 dark:text-amber-400">
          {stats ? (stats.nonTrimmedSectors + stats.nonScrapedSectors).toLocaleString() : 0}
        </div>
      </div>
      <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
        <div className="text-[10px] text-slate-500 font-sans">총 재시도 횟수</div>
        <div className="text-sm font-bold text-blue-600 dark:text-blue-400">
          {multiPassMetrics.totalRetries.toLocaleString()}회
        </div>
      </div>
      <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
        <div className="text-[10px] text-slate-500 font-sans">재시도 구출 성공</div>
        <div className="text-sm font-bold text-teal-600 dark:text-teal-400">
          {multiPassMetrics.rescuedOnRetry.toLocaleString()}
        </div>
      </div>
      <div className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
        <div className="text-[10px] text-slate-500 font-sans">영구 불량 (BAD)</div>
        <div className="text-sm font-bold text-red-600 dark:text-red-400">
          {stats ? stats.badSectors.toLocaleString() : 0}
        </div>
      </div>
    </div>

    {/* Live Pass 2/3 Retry & Escalation Log */}
    {multiPassMetrics.retryEvents.length > 0 && (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-200 overflow-hidden">
        <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-sans font-bold text-slate-200">
            <Activity className="w-3 h-3 text-orange-400" />
            최근 멀티패스 재시도 및 결함 격리 로그
          </span>
          <span>최근 {multiPassMetrics.retryEvents.length}건</span>
        </div>
        <div className="max-h-32 overflow-y-auto divide-y divide-slate-800/80 font-mono text-[10px] tabular-nums">
          {multiPassMetrics.retryEvents.map((ev, i) => (
            <div key={`${ev.timestampMs}-${ev.lba}-${i}`} className="px-3 py-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 uppercase">
                  {ev.phase}
                </span>
                <span className="text-slate-200 font-semibold">
                  LBA #{ev.lba.toLocaleString()} ({ev.sectorCount} sec)
                </span>
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <RefreshCw className="w-2.5 h-2.5" />
                  시도 {ev.attempt}/{ev.maxRetries}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {ev.win32ErrorCode > 0 && (
                  <span className="text-slate-400">Err #{ev.win32ErrorCode}</span>
                )}
                <span
                  className={`px-1.5 py-0.2 rounded font-bold ${
                    ev.outcome === 'recovered'
                      ? 'bg-emerald-950 text-emerald-400 border border-emerald-700/40'
                      : ev.outcome === 'permanent_bad'
                      ? 'bg-red-950 text-red-400 border border-red-700/40'
                      : 'bg-amber-950 text-amber-300 border border-amber-700/40'
                  }`}
                >
                  {ev.outcome === 'recovered'
                    ? '재시도 복구'
                    : ev.outcome === 'permanent_bad'
                    ? '영구 BAD'
                    : '하위 패스 이관'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    )}
  </div>
);
