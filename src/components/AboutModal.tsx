import React from 'react';
import { PROJECT_INFO } from '../config/projectInfo';
import { 
  X, 
  Github, 
  BookOpen, 
  Building2, 
  ArrowUpRight, 
  HardDrive, 
  Cpu, 
  Usb,
  Sparkles, 
  FileCode2,
  ShieldCheck,
  Activity,
  Scale
} from 'lucide-react';

interface AboutModalProps {
  isOpen: boolean;
  isInline?: boolean;
  onClose: () => void;
  onCheckUpdates: () => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({
  isOpen,
  isInline = false,
  onClose,
  onCheckUpdates
}) => {
  if (!isOpen) return null;

  return (
    <div className={isInline ? 'w-full font-sans' : 'fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs animate-in fade-in duration-200'}>
      <div className={isInline
        ? 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md w-full flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 font-sans'
        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 font-sans'
      }>
        
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-blue-600 flex items-center justify-center text-white font-bold text-sm shadow-xs">
              D
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  {PROJECT_INFO.appName}
                </h2>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-blue-100 dark:bg-blue-900/60 text-blue-700 dark:text-blue-300">
                  {PROJECT_INFO.version}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {PROJECT_INFO.appKoreanName} · High Density Diagnostic Engine
              </p>
            </div>
          </div>

          {!isInline && (
            <button
              onClick={onClose}
              className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Content Body */}
        <div className={isInline ? 'p-4 sm:p-5 space-y-4 text-xs' : 'flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 text-xs'}>
          
          {/* Creator & Official Channels Guide */}
          <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <span className="font-bold text-xs uppercase tracking-wider text-blue-600 dark:text-blue-400">
                제작자 및 공식 채널 안내
              </span>
              <span className="text-[10px] font-mono text-slate-400">
                Node.js 22 LTS / 24 Compliant
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {/* GitHub */}
              <a
                href={PROJECT_INFO.developer.githubProfileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-500 hover:shadow-xs transition-all group flex flex-col justify-between"
              >
                <div className="flex items-center justify-between mb-2">
                  <Github className="w-5 h-5 text-slate-900 dark:text-white" />
                  <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-500 transition-colors" />
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 uppercase font-semibold">GitHub 저장소</div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">{PROJECT_INFO.developer.githubUsername}</div>
                  <div className="text-[10px] text-blue-500 truncate font-mono mt-0.5">AhBiYout-all</div>
                </div>
              </a>

              {/* Official Google Blog */}
              <a
                href={PROJECT_INFO.developer.blogUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-500 hover:shadow-xs transition-all group flex flex-col justify-between"
              >
                <div className="flex items-center justify-between mb-2">
                  <BookOpen className="w-5 h-5 text-amber-500" />
                  <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-500 transition-colors" />
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 uppercase font-semibold">공식 구글 블로그</div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">AhBiYout Vibe</div>
                  <div className="text-[10px] text-amber-500 truncate font-mono mt-0.5">ahbiyoutvibe.blogspot.com</div>
                </div>
              </a>

              {/* CISNet Affiliation */}
              <a
                href={PROJECT_INFO.developer.affiliation.url}
                target="_blank"
                rel="noopener noreferrer"
                className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-cyan-500 hover:shadow-xs transition-all group flex flex-col justify-between"
              >
                <div className="flex items-center justify-between mb-2">
                  <Building2 className="w-5 h-5 text-cyan-500" />
                  <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-cyan-500 transition-colors" />
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 uppercase font-semibold">소속 정보</div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">{PROJECT_INFO.developer.affiliation.name}</div>
                  <div className="text-[10px] text-cyan-500 truncate font-mono mt-0.5">www.cisnet.co.kr</div>
                </div>
              </a>
            </div>
          </div>

          {/* 2026 Latest Online Telemetry Insights & Improvements */}
          <div className="bg-slate-50 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-2.5">
            <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-blue-500" />
              2026 최신 디스크 진단 표준 및 매체별 맞춤 검사 고도화
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
              <div className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 text-blue-500">
                  <Cpu className="w-3.5 h-3.5" />
                  NVMe & SATA SSD 낸드 맞춤형 검사
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed text-[10px]">
                  NVMe 병렬 다이렉트 I/O와 SATA SSD 128KB 대블록 순차 읽기로 OS 캐시 간섭을 줄여 실측 지연·오류를 계측합니다. (3D NAND Erase Block은 MB 단위이며 FTL 매핑 특성상 OS 수준에서 물리 경계 정렬이나 GC 완전 우회는 보장할 수 없습니다.)
                </p>
              </div>

              <div className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 text-sky-500">
                  <HardDrive className="w-3.5 h-3.5" />
                  기계식 HDD 플래터 & 헤드 스트레스 분석
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed text-[10px]">
                  플래터 외주/내주 ZBR 감속 곡선 추적, 버터플라이 시크(VCM 헤드 스윙), S.M.A.R.T. 05h/C5h/C6h 물리 매핑을 지원합니다.
                </p>
              </div>

              <div className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 text-cyan-500">
                  <Usb className="w-3.5 h-3.5" />
                  USB 2.0 BOT 지터 보정 & UASP 고속 스트리밍
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed text-[10px]">
                  USB 2.0 480Mbps 대역폭 오버헤드 지연을 정상으로 판정하는 동적 필터와 FAT32/exFAT MBR 선제 검사로 오탐지를 방지합니다.
                </p>
              </div>



              <div className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1 col-span-1 sm:col-span-2">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 text-rose-500">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  S.M.A.R.T. 배드섹터 제로필 수복 & 재검증 엔진
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed text-[10px]">
                  읽기 불가/불안정 구간에 제로필(0x00) 쓰기 및 재판독 검증을 수행하여 논리적 읽기 불량 섹터 복구 또는 CMR HDD의 예비 섹터 재할당을 시도합니다. (SMR·SSD·NVMe·USB 브릿지는 하드웨어 05h 치환을 보장하지 않습니다.)
                </p>
              </div>
            </div>
          </div>

          {/* License, Third-Party Notices & Legal Policy */}
          <div className="bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/40 rounded-lg p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-emerald-500" />
                라이선스 및 법적 고지 ({PROJECT_INFO.license.spdx})
              </h3>
              <a
                href={PROJECT_INFO.license.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] font-mono text-emerald-700 dark:text-emerald-300 hover:underline flex items-center gap-0.5"
              >
                <span>LICENSE 원문 보기</span>
                <ArrowUpRight className="w-3 h-3" />
              </a>
            </div>

            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
              {PROJECT_INFO.license.copyright} · {PROJECT_INFO.license.name}
            </div>

            <ul className="space-y-1.5 text-[11px] text-slate-700 dark:text-slate-300">
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">1.</span>
                <span><strong>오픈소스 라이선스 ({PROJECT_INFO.license.spdx})</strong>: 본 프로젝트의 소스 코드와 네이티브 모듈·스크립트는 Apache License 2.0 조건에 따라 배포되며, 수정·재배포 시 원문 라이선스(<code className="font-mono text-[10px]">LICENSE</code>) 및 저작권 고지를 유지해야 합니다.</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">2.</span>
                <span><strong>서드파티 오픈소스 고지</strong>: React·Vite·Tailwind CSS·jsPDF(MIT), D3·Lucide(ISC), Tauri·egui·serde·rayon·windows-sys(MIT OR Apache-2.0) 등 포함된 오픈소스 라이브러리의 각 라이선스를 준수합니다.</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">3.</span>
                <span><strong>공개 하드웨어 표준 기반 독자 구현 & 상표권</strong>: ATA(SFF-8035i)·NVMe 2.0 공개 산업 표준과 OS 커널 API 기반으로 엔진을 독자 구현했습니다. Apache-2.0 제6조에 따라 원작자의 상표·제품명(Disk Bad Sector Scanner) 사용권은 별도로 허여되지 않습니다.</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">4.</span>
                <span><strong>데이터 프라이버시 & 무보증 고지 (AS IS)</strong>: 사용자 파일 내용이나 개인정보는 외부로 수집·전송하지 않습니다. 본 소프트웨어는 Apache-2.0 제7조·제8조에 따라 어떠한 보증 없이 &ldquo;있는 그대로&rdquo; 제공되므로, 쓰기·수복·소거 작업 전 반드시 중요한 데이터를 별도 드라이브에 백업하세요.</span>
              </li>
            </ul>
          </div>

          {/* GitHub Release & Packaging Specification */}
          <div className="bg-slate-50 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-2">
            <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <FileCode2 className="w-3.5 h-3.5 text-blue-500" />
              GitHub 자동 배포 & 릴리스 정책 준수 사항
            </h3>

            <ul className="space-y-1.5 text-[11px] text-slate-600 dark:text-slate-300">
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">✓</span>
                <span><strong>Node.js 22 LTS / 24 차세대 런타임 적용</strong>: Node.js 20 EOL 대응 완료 (.github/workflows).</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">✓</span>
                <span><strong>필수 4종 자동 패키징</strong>: GitHub Releases에 Setup 인스톨러, 데스크톱 포터블 ZIP, WinPE Full All-in-One ZIP, WinPE Lite ZIP 4종 배포.</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-emerald-500 font-bold">✓</span>
                <span><strong>실시간 자동 업데이트 알림</strong>: 새 릴리스 발행 시 앱 내 실시간 감지 및 알림 팝업.</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 flex items-center justify-between gap-2">
          <button
            onClick={() => {
              onClose();
              onCheckUpdates();
            }}
            className="px-3 py-1.5 rounded-md border border-blue-500/40 hover:bg-blue-50 dark:hover:bg-blue-950/30 text-blue-600 dark:text-blue-400 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>최신 업데이트 확인하기</span>
          </button>

          {!isInline && (
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs rounded-md transition-colors cursor-pointer"
            >
              닫기
            </button>
          )}
        </div>

      </div>
    </div>
  );
};
