import React, { useState } from 'react';
import { 
  X, 
  HelpCircle, 
  BookOpen, 
  Layers, 
  AlertTriangle, 
  ShieldCheck, 
  Binary, 
  Keyboard, 
  ExternalLink, 
  Cpu, 
  Sparkles, 
  Terminal, 
  Info,
  CheckCircle2,
  HardDrive,
  Search
} from 'lucide-react';
import { PROJECT_INFO } from '../config/projectInfo';

interface GlossaryItem {
  term: string;
  plainTitle: string;
  category: 'scan' | 'smart' | 'recovery';
  categoryLabel: string;
  summary: string;
  whenToCare: string;
}

const PLAIN_GLOSSARY_ITEMS: GlossaryItem[] = [
  {
    term: 'LBA (논리 블록 주소)',
    plainTitle: '디스크 속 데이터 칸 번호',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '디스크 전체 저장 공간을 아주 작은 칸(보통 512B~4KB)으로 나누고 0번부터 차례로 붙인 주소입니다.',
    whenToCare: '보고서나 경고 창에 뜬 손상 위치 번호(#123,456)를 확인하거나 해당 위치의 파일을 찾을 때 사용합니다.'
  },
  {
    term: '섹터 (Sector) & 블록 (Block)',
    plainTitle: '가장 작은 읽기 칸과 지도 한 칸',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '섹터는 디스크가 데이터를 읽고 쓰는 최소 단위이고, 화면의 색깔 사각형(블록)은 수천 개의 섹터를 한눈에 보기 좋게 묶어 보여 주는 구역입니다.',
    whenToCare: '지도에서 주황·빨강 블록을 클릭하면 그 구역 안의 정확한 섹터 위치를 바로 확대해서 확인할 수 있습니다.'
  },
  {
    term: '배드섹터 (Bad Sector / UNC)',
    plainTitle: '읽지 못하는 고장 난 칸',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '저장된 내용을 끝내 읽어 내지 못하거나 데이터 오류가 복구되지 않는 손상 구역입니다.',
    whenToCare: '1개라도 발견되면 즉시 중요 파일부터 다른 정상 드라이브에 백업한 뒤 교체 또는 복구를 진행해야 합니다.'
  },
  {
    term: '응답 지연(ms) & 속도 흔들림(지터)',
    plainTitle: '읽는 데 걸리는 시간과 들쭉날쭉함',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '데이터를 읽어 들이는 데 걸린 시간(1/1000초 단위)입니다. 같은 구역을 여러 번 읽었을 때 응답 시간이 들쭉날쭉 크게 튀면 노후나 간섭 신호일 수 있습니다.',
    whenToCare: '아직 빨간 불량은 아니어도 노란·주황색(느림) 구역이 많이 보이면 곧 고장 날 징조이므로 미리 백업하는 것이 좋습니다.'
  },
  {
    term: '실제 검사 비율 (커버리지 %)',
    plainTitle: '전체 용량 중 실제로 읽어 본 비율',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '전체 디스크 용량 중 검사가 실제로 확인한 비중입니다. 빠른 표본 검사는 구역 일부만 뽑아 빠르게 훑고, 전체 100% 정밀 검사는 모든 칸을 빠짐없이 읽습니다.',
    whenToCare: '1TB HDD 기준으로 100% 정밀 검사는 1시간 이상 걸리는 것이 정상입니다. 빠르게 끝내려면 1점·3점 표본 검사를 사용하세요.'
  },
  {
    term: '불량 위치 자동 좁히기 (이진 탐색)',
    plainTitle: '고장 칸을 반씩 좁혀 정확히 찾는 기능',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '큰 구역에서 지연이나 오류가 잡히면 범위를 반씩 쪼개어 다시 읽어, 실제 어느 칸(LBA)이 문제인지 정확히 짚어 내는 기능입니다.',
    whenToCare: '느린 구역이 진짜 고장인지, 잠시 느려진 것인지 구분하고 정확한 손상 주소를 알고 싶을 때 켜 두세요.'
  },
  {
    term: '일시 지연 제외 (스파이크 완화)',
    plainTitle: '윈도우 작업 때문에 잠깐 느려진 것 걸러내기',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '백신 검사나 윈도우 업데이트 때문에 한순간 느려진 구역을 즉시 다시 읽어, 2회 이상 계속 느릴 때만 진짜 이상으로 판정합니다.',
    whenToCare: '컴퓨터를 쓰면서 검사를 돌릴 때 잘못된 경고를 줄여 정확한 상태만 보고 싶다면 켜 두는 것이 좋습니다.'
  },
  {
    term: '데이터 변조 확인 (CRC32 / 비트 부패)',
    plainTitle: '같은 내용을 두 번 읽어 값이 달라지는지 검사',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: '같은 위치를 두 번 연속 읽어 고유 숫자 지문(체크섬)이 서로 다르면, 겉으로 읽히더라도 데이터가 손상되거나 흔들리고 있음을 찾아냅니다.',
    whenToCare: '오래 보관한 사진·문서 디스크가 멀쩡해 보이는데 파일이 깨질까 걱정될 때 활용하세요.'
  },
  {
    term: 'Verify · Read · Butterfly · Erase',
    plainTitle: '4가지 디스크 점검 방식',
    category: 'scan',
    categoryLabel: '표면 검사',
    summary: 'Verify는 디스크 자체 검증, Read는 실제 데이터 읽기 속도 측정, Butterfly는 디스크 안쪽·바깥쪽을 오가는 기계적 움직임 점검, Erase는 빈 디스크를 안전하게 초기화·확인하는 모드입니다.',
    whenToCare: '평소에는 읽기(Read)나 자체 검증(Verify)을 쓰고, 쓰기(Erase)는 데이터가 지워져도 되는 보조 디스크에서만 사용하세요.'
  },
  {
    term: 'S.M.A.R.T. 자가진단 건강표',
    plainTitle: '디스크가 스스로 기록하는 건강검진표',
    category: 'smart',
    categoryLabel: '디스크 건강',
    summary: '디스크 내부 칩이 온도, 사용 시간, 재할당된 불량 칸 수, 읽기 오류 횟수 등을 평생 기록해 두는 표준 건강 지표입니다.',
    whenToCare: '경고 또는 위험 표시가 뜨거나 "치환된 섹터(Reallocated)" 숫자가 계속 늘어나면 교체 시기가 다가온 것입니다.'
  },
  {
    term: 'S.M.A.R.T. 주의 · 위험 · 제조사 한계 차이',
    plainTitle: '"위험"이 떠도 저장장치를 바로 못 쓰는 건가요?',
    category: 'smart',
    categoryLabel: '디스크 건강',
    summary: '아닙니다. "주의"는 변화가 시작되어 지켜보는 단계, 사용자 지정 "위험"은 데이터 손실 전에 미리 백업하도록 알려 주는 조기 경보이며, 프로그램이 디스크 사용을 막지 않습니다. 제조사 안전 한계(Threshold) 초과는 공식 수명 기준을 넘은 상태로, 여전히 읽기·백업은 가능하지만 백업 후 교체를 권장합니다.',
    whenToCare: '위험 표시가 떠도 당황해 전원을 끄기보다, 먼저 중요한 사진·문서를 다른 정상 드라이브에 안전하게 백업한 뒤 수치가 계속 악화되는지 확인하세요.'
  },
  {
    term: '원시값(Raw) 기준 vs 점수(Current) 기준 임계치',
    plainTitle: '임계치 숫자는 어떻게 읽고 정하나요?',
    category: 'smart',
    categoryLabel: '디스크 건강',
    summary: '불량 섹터 수·온도·오류 횟수처럼 숫자가 커질수록 나쁜 항목은 "원시값 ≥" 기준으로 정하고(0이 가장 안전), SSD 잔여 수명처럼 100점에서 시작해 깎여 내려가는 항목은 "점수 ≤" 기준으로 정합니다.',
    whenToCare: '환경설정 > S.M.A.R.T. 임계치 탭에서 직접 숫자를 정하기 어렵다면 "엄격 / 표준 / 느슨함" 감도 프리셋 중 하나를 고르시면 됩니다.'
  },
  {
    term: '치환 섹터 / 예비 공간 (Spare Area)',
    plainTitle: '고장 난 칸 대신 쓰는 여분의 예비 칸',
    category: 'smart',
    categoryLabel: '디스크 건강',
    summary: '디스크 내부에는 수리용 예비 칸이 숨겨져 있습니다. 물리적 불량이 생기면 펌웨어가 자동으로 예비 칸으로 연결을 바꿔 데이터를 보호합니다.',
    whenToCare: '예비 칸이 바닥나기 시작하면 디스크 속도가 급격히 떨어지고 데이터 손실 위험이 매우 커집니다.'
  },
  {
    term: '제로필 복구 (Zero-Fill · 0으로 덮어쓰기)',
    plainTitle: '꼬인 오류를 0으로 밀어 정상 칸으로 되돌리기',
    category: 'smart',
    categoryLabel: '디스크 건강',
    summary: '갑작스러운 정전 등으로 내용과 오류 검사값이 어긋난 "논리적 불량 칸"에 숫자 0을 새로 써서 정상 상태로 되살리거나 예비 칸으로 격리합니다.',
    whenToCare: '복구할 중요한 파일을 모두 먼저 꺼낸 뒤에 실행하세요. 해당 위치의 기존 데이터는 지워집니다.'
  },
  {
    term: '파티션 테이블 (MBR / GPT) · VBR · 슈퍼블록',
    plainTitle: '드라이브 구역과 폴더 위치를 적어 둔 목차',
    category: 'recovery',
    categoryLabel: '복구 · 파티션',
    summary: 'C:·D: 드라이브가 어디서 시작하고 끝나는지(MBR/GPT), 어떤 방식(NTFS·exFAT·ext4 등)으로 파일이 저장되었는지 기록한 핵심 목차 정보입니다.',
    whenToCare: '갑자기 드라이브가 사라지거나 "포맷해야 사용할 수 있습니다(RAW)" 오류가 뜰 때 이 목차를 찾아 복구합니다.'
  },
  {
    term: '$MFT & 휴지통 ($Recycle.Bin)',
    plainTitle: '윈도우 파일 이름표와 삭제 대기 기록',
    category: 'recovery',
    categoryLabel: '복구 · 파티션',
    summary: '$MFT는 Windows(NTFS)가 모든 파일의 이름·크기·저장 위치를 적어 둔 거대한 출석부이며, 휴지통 정보에는 삭제 전 원래 폴더 경로가 남습니다.',
    whenToCare: '파일을 실수로 지웠거나 휴지통을 비운 뒤 원래 이름과 폴더 그대로 살리고 싶을 때 핵심 단서가 됩니다.'
  },
  {
    term: '시그니처 딥 카빙 (Bit Carving)',
    plainTitle: '이름표가 사라져도 파일 머리말로 직접 건져 내기',
    category: 'recovery',
    categoryLabel: '복구 · 파티션',
    summary: '포맷 등으로 파일 이름표가 완전히 지워졌을 때도 사진(JPG/PNG)·PDF·영상(MP4) 고유의 시작 패턴을 찾아 파일 조각을 직접 추출합니다.',
    whenToCare: '빠른 포맷 이후 일반 삭제 복구에서 파일이 보이지 않을 때 마지막 정밀 구조 수단으로 사용합니다.'
  },
  {
    term: '동일 드라이브 덮어쓰기 차단 (안전 가드)',
    plainTitle: '복구 중인 원본 디스크가 망가지지 않게 막는 보호막',
    category: 'recovery',
    categoryLabel: '복구 · 파티션',
    summary: '지워진 파일을 같은 디스크에 곧바로 저장하면 아직 남은 다른 삭제 파일 위를 덮어써 영영 못 찾게 되므로, 반드시 다른 드라이브에 저장하도록 보호합니다.',
    whenToCare: '복구 저장 위치는 항상 문제 디스크가 아닌 별도의 외장 하드나 다른 정상 드라이브로 지정하세요.'
  }
];

export interface HelpGuideModalProps {
  isOpen: boolean;
  isInline?: boolean;
  onClose: () => void;
  onOpenVendorDiagnostics?: () => void;
  onOpenSupportedCatalog?: () => void;
  onOpenDllDocs?: () => void;
  onOpenUpdateModal?: () => void;
  onOpenAboutModal?: () => void;
}

export const HelpGuideModal: React.FC<HelpGuideModalProps> = ({
  isOpen,
  isInline = false,
  onClose,
  onOpenVendorDiagnostics,
  onOpenSupportedCatalog,
  onOpenDllDocs,
  onOpenUpdateModal,
  onOpenAboutModal
}) => {
  const [activeGuideTab, setActiveGuideTab] = useState<'methods' | 'sectors' | 'repair' | 'glossary' | 'shortcuts'>('glossary');
  const [glossarySearch, setGlossarySearch] = useState('');
  const [glossaryCategory, setGlossaryCategory] = useState<'all' | 'scan' | 'smart' | 'recovery'>('all');

  if (!isOpen) return null;

  const normalizedGlossaryQuery = glossarySearch.trim().toLowerCase();
  const filteredGlossary = PLAIN_GLOSSARY_ITEMS.filter(item => {
    const matchesCat = glossaryCategory === 'all' || item.category === glossaryCategory;
    if (!matchesCat) return false;
    if (!normalizedGlossaryQuery) return true;
    return (
      item.term.toLowerCase().includes(normalizedGlossaryQuery) ||
      item.plainTitle.toLowerCase().includes(normalizedGlossaryQuery) ||
      item.summary.toLowerCase().includes(normalizedGlossaryQuery) ||
      item.whenToCare.toLowerCase().includes(normalizedGlossaryQuery)
    );
  });

  return (
    <div className={isInline ? 'w-full font-sans' : 'fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs animate-in fade-in duration-200'}>
      <div className={isInline
        ? 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md w-full flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 font-sans'
        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 font-sans'
      }>
        
        {/* Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-blue-600/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 flex items-center justify-center">
              <HelpCircle className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <span>디스크 진단 및 복구 도움말</span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 font-bold">
                  USER GUIDE
                </span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                어려운 용어 풀이, 검사 방식 비교, 섹터 색상 의미 및 단축키 안내
              </p>
            </div>
          </div>

          {!isInline && (
            <button
              onClick={onClose}
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              aria-label="닫기"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Sub-tab Navigation */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 px-5 bg-slate-50/50 dark:bg-slate-950/30 gap-4 text-xs font-bold overflow-x-auto no-scrollbar">
          <button
            onClick={() => setActiveGuideTab('glossary')}
            className={`py-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 ${
              activeGuideTab === 'glossary'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>쉬운 용어 사전</span>
          </button>
          <button
            onClick={() => setActiveGuideTab('methods')}
            className={`py-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 ${
              activeGuideTab === 'methods'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>검사 방식 비교</span>
          </button>
          <button
            onClick={() => setActiveGuideTab('sectors')}
            className={`py-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 ${
              activeGuideTab === 'sectors'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>섹터 색상 & 느림 기준</span>
          </button>
          <button
            onClick={() => setActiveGuideTab('repair')}
            className={`py-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 ${
              activeGuideTab === 'repair'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Binary className="w-3.5 h-3.5" />
            <span>고장 원리 & 복구 방법</span>
          </button>
          <button
            onClick={() => setActiveGuideTab('shortcuts')}
            className={`py-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 ${
              activeGuideTab === 'shortcuts'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>단축키 & 제어 팁</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className={isInline ? 'p-4 sm:p-5 space-y-4 text-xs' : 'flex-1 overflow-y-auto p-5 space-y-4 text-xs'}>

          {/* TAB 0: Plain-Language Glossary */}
          {activeGuideTab === 'glossary' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl border border-blue-500/20 bg-blue-50/50 dark:bg-blue-950/20 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-bold text-sm text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                    <BookOpen className="w-4 h-4" />
                    <span>처음 쓰시는 분을 위한 쉬운 용어 사전</span>
                  </h3>
                  <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                    총 {filteredGlossary.length}개 용어
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  화면이나 진단서에서 낯선 단어가 보이면 아래에서 검색해 보세요. 전문 용어가 실제로 무엇을 뜻하고 언제 확인해야 하는지 쉽게 풀어 썼습니다.
                </p>

                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={glossarySearch}
                      onChange={e => setGlossarySearch(e.target.value)}
                      placeholder="궁금한 단어 검색 (예: LBA, 배드섹터, 커버리지, 파티션, SMART...)"
                      className="w-full pl-8 pr-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="flex items-center gap-1 flex-wrap">
                    {([
                      { id: 'all', label: '전체' },
                      { id: 'scan', label: '표면 검사' },
                      { id: 'smart', label: '디스크 건강' },
                      { id: 'recovery', label: '복구 · 파티션' }
                    ] as const).map(cat => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setGlossaryCategory(cat.id)}
                        className={`px-2.5 py-1.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                          glossaryCategory === cat.id
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredGlossary.length === 0 ? (
                <div className="p-6 text-center rounded-lg border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  검색어와 일치하는 용어가 없습니다. 다른 단어로 검색하거나 &lsquo;전체&rsquo;를 눌러 보세요.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {filteredGlossary.map(item => (
                    <div
                      key={item.term}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-slate-100 text-xs">
                            {item.plainTitle}
                          </div>
                          <div className="text-[10px] font-mono text-blue-600 dark:text-blue-400 mt-0.5">
                            {item.term}
                          </div>
                        </div>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 text-[10px] font-semibold shrink-0">
                          {item.categoryLabel}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                        {item.summary}
                      </p>
                      <div className="text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900/50 rounded px-2 py-1 leading-relaxed">
                        <span className="font-bold">언제 확인하나요? </span>
                        {item.whenToCare}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 1: Inspection Methods Guide */}
          {activeGuideTab === 'methods' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl border border-blue-500/20 bg-blue-50/50 dark:bg-blue-950/20 space-y-1.5">
                <h3 className="font-bold text-sm text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                  <Layers className="w-4 h-4" />
                  <span>디스크 종류에 맞는 검사 방식 고르기</span>
                </h3>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  회전하는 일반 하드디스크(HDD)와 반도체 디스크(SSD)는 작동 원리가 다르므로, 목적에 맞는 검사 깊이와 방식을 선택하면 빠르고 정확하게 이상을 찾아낼 수 있습니다.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                    <span>1. 순차 검사 (표본 vs 전체 100% 정밀)</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-400">HDD / SSD 권장</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    <strong>빠른·꼼꼼·초정밀 표본</strong>은 구역마다 1~5지점을 뽑아 신속하게 이상 징후를 찾고, <strong>전체 100% 빠짐없이 검사</strong>는 처음부터 끝까지 2MB 단위로 한 칸도 건너뛰지 않고 모두 읽습니다(1TB HDD 기준 1시간 이상 소요).
                  </p>
                </div>

                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                    <span>2. 빠른 간이 점검 (Quick Sample)</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-600">초고속 (수초~수분)</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    전체 디스크를 일정한 간격으로 띄엄띄엄 읽어 큰 고장이 없는지 빠르게 확인합니다. 중고 디스크 간단 테스트나 대용량 드라이브 1차 점검에 좋습니다.
                  </p>
                </div>

                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                    <span>3. 왕복 움직임 점검 (Butterfly)</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-sky-100 dark:bg-sky-950 text-sky-600 dark:text-sky-400">HDD 기계장치</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    디스크의 앞부분과 끝부분을 번갈아 오가며 읽기 부품의 이동 시간(시크 타임)과 속도가 심하게 흔들리지 않는지 집중적으로 확인합니다.
                  </p>
                </div>

                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                    <span>4. 자체 검증(Verify) & 안전 초기화(Erase)</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-600">PC 직접 모드</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    관리자 권한의 PC 직접 검사 모드에서 디스크 내부 오류 검사 기능(<code className="font-mono">Verify</code>)으로 표면을 점검하며, 보조·외장 디스크에 한해 안전 보호막 아래 초기화 쓰기를 지원합니다.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: Sector Status & Latency Thresholds */}
          {activeGuideTab === 'sectors' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 space-y-2">
                <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                  <span>섹터 지도 색상 및 읽는 속도(응답시간) 기준</span>
                </h3>
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  데이터를 요청했을 때 응답이 돌아오기까지 걸린 시간(ms = 1/1000초)을 기준으로 각 구역의 건강 상태를 5단계 색으로 표시합니다.
                </p>
              </div>

              <div className="space-y-2">
                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-3">
                  <div className="w-4 h-4 rounded bg-emerald-500 shrink-0 shadow-xs" />
                  <div className="flex-1">
                    <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                      <span>매우 빠름 (최상)</span>
                      <span className="font-mono text-emerald-600 font-bold">&lt; 3.0ms</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      막힘 없이 아주 빠르게 읽히는 건강한 구역입니다.
                    </p>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-3">
                  <div className="w-4 h-4 rounded bg-lime-500 shrink-0 shadow-xs" />
                  <div className="flex-1">
                    <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                      <span>정상 (양호)</span>
                      <span className="font-mono text-lime-600 font-bold">3.0ms ~ 15.0ms</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      일반적인 디스크 읽기 속도 범위이며 문제없이 정상 작동 중입니다.
                    </p>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-3">
                  <div className="w-4 h-4 rounded bg-amber-500 shrink-0 shadow-xs" />
                  <div className="flex-1">
                    <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                      <span>느림 · 주의 (지연 시작)</span>
                      <span className="font-mono text-amber-600 font-bold">15.0ms ~ 50.0ms</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      디스크가 데이터를 읽기 위해 내부에서 여러 번 다시 시도하는 구간입니다. 방치하면 앞으로 고장 칸(배드섹터)으로 바뀔 수 있습니다.
                    </p>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-3">
                  <div className="w-4 h-4 rounded bg-orange-500 shrink-0 shadow-xs" />
                  <div className="flex-1">
                    <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                      <span>매우 느림 · 위험 (심각 지연)</span>
                      <span className="font-mono text-orange-600 font-bold">50.0ms ~ 250.0ms</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      읽기 지연이 심각해 컴퓨터가 잠깐씩 멈추거나 버벅거리는(프리징) 원인이 됩니다. 빠른 백업을 권장합니다.
                    </p>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg border border-red-500/40 bg-red-50/40 dark:bg-red-950/20 flex items-center gap-3">
                  <div className="w-4 h-4 rounded bg-red-600 shrink-0 animate-pulse shadow-xs" />
                  <div className="flex-1">
                    <div className="font-bold text-red-600 dark:text-red-400 flex items-center justify-between">
                      <span>불량 구역 (배드섹터)</span>
                      <span className="font-mono text-red-600 font-bold">읽기 실패 / 오류(UNC)</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      데이터를 끝내 읽어 내지 못하거나 손상된 칸입니다. 즉시 중요 파일을 다른 디스크에 옮긴 뒤 복구·교체를 진행하세요.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Bad Sector Repair Principles */}
          {activeGuideTab === 'repair' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl border border-blue-500/20 bg-blue-50/50 dark:bg-blue-950/20 space-y-1.5">
                <h3 className="font-bold text-sm text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                  <Binary className="w-4 h-4" />
                  <span>일시 오류(논리 불량) vs 실제 손상(물리 불량)</span>
                </h3>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  고장 칸(배드섹터)은 단순 기록 꼬임(논리적 오류)인지, 부품 자체가 닳거나 긁힌 것(물리적 손상)인지에 따라 대처 방법이 다릅니다.
                </p>
              </div>

              <div className="space-y-3">
                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5">
                  <div className="font-bold text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>1. 기록 꼬임(논리 배드섹터) & 0으로 덮어쓰기(Zero-Fill)</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    갑작스러운 정전이나 강제 종료 때문에 저장 내용과 오류 검사 코드(ECC)가 서로 맞지 않을 때 생깁니다. 부품 자체는 멀쩡하므로, 해당 칸을 <strong>0으로 깔끔하게 덮어쓰기(Zero-Fill)</strong> 하면 정상 칸으로 되돌릴 수 있습니다. (단, 그 칸의 기존 데이터는 지워집니다.)
                  </p>
                </div>

                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5">
                  <div className="font-bold text-red-600 dark:text-red-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    <span>2. 실제 손상(물리 배드섹터) & 예비 공간 자동 교체</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    충격·노후로 저장 표면이 실제 손상된 경우입니다. 디스크 내부 프로그램이 고장 난 칸을 숨겨진 <strong>예비 공간(Spare Area)</strong>으로 바꿔 연결해 보호합니다. 자가진단 건강표(SMART)에서 예비 공간이 바닥나면 반드시 새 디스크로 교체하세요.
                  </p>
                </div>

                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5">
                  <div className="font-bold text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                    <Binary className="w-4 h-4" />
                    <span>3. 파일 조각 정밀 추출 (비트 카빙)</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    폴더 목록이 망가졌더라도 사진(JPG·PNG), 문서(PDF), 압축(ZIP) 등 파일 고유의 시작 표시(시그니처)를 직접 찾아내 안전한 다른 드라이브로 꺼내는 기능입니다.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: Keyboard Shortcuts & Tips */}
          {activeGuideTab === 'shortcuts' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 space-y-1">
                <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Keyboard className="w-4 h-4 text-blue-500" />
                  <span>효율적인 진단을 위한 조작 팁 & 단축키</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  키보드 조작을 통해 신속하게 검사를 제어하고 모달을 닫을 수 있습니다.
                </p>
              </div>

              <div className="space-y-2">
                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300 font-medium">검사 시작 / 일시정지 (Start / Pause)</span>
                  <kbd className="px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-mono text-xs font-bold text-slate-800 dark:text-slate-200 shadow-2xs">
                    Space
                  </kbd>
                </div>

                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300 font-medium">진단 세션 초기화 (Reset)</span>
                  <kbd className="px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-mono text-xs font-bold text-slate-800 dark:text-slate-200 shadow-2xs">
                    R
                  </kbd>
                </div>

                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300 font-medium">열려 있는 모든 모달 창 닫기</span>
                  <kbd className="px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-mono text-xs font-bold text-slate-800 dark:text-slate-200 shadow-2xs">
                    Esc
                  </kbd>
                </div>

                <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300 font-medium">블록 선택 시 LBA 세부정보 표시</span>
                  <span className="text-slate-500 font-mono text-xs">그리드 셀 마우스 클릭</span>
                </div>
              </div>
            </div>
          )}

          {/* Quick Jump Action Links Section */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-2">
              전문가 도구 및 공식 정보 바로가기
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {onOpenSupportedCatalog && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenSupportedCatalog();
                  }}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors cursor-pointer group"
                >
                  <div className="font-bold text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1 group-hover:text-blue-600">
                    <HardDrive className="w-3.5 h-3.5 text-blue-500" />
                    <span>하드웨어 카탈로그</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">제조사 공식 툴 안내</div>
                </button>
              )}

              {onOpenDllDocs && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenDllDocs();
                  }}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors cursor-pointer group"
                >
                  <div className="font-bold text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1 group-hover:text-blue-600">
                    <Terminal className="w-3.5 h-3.5 text-blue-500" />
                    <span>Penta-DLL 명세서</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">5대 네이티브 엔진</div>
                </button>
              )}

              {onOpenUpdateModal && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenUpdateModal();
                  }}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors cursor-pointer group"
                >
                  <div className="font-bold text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1 group-hover:text-amber-500">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    <span>업데이트 확인</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">GitHub 최신 버전</div>
                </button>
              )}

              {onOpenAboutModal && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenAboutModal();
                  }}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors cursor-pointer group"
                >
                  <div className="font-bold text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1 group-hover:text-slate-900 dark:group-hover:text-white">
                    <Info className="w-3.5 h-3.5 text-slate-400" />
                    <span>제작자 & 채널</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">CISNet / AhBiYout</div>
                </button>
              )}
            </div>
          </div>

        </div>

        {/* Modal Footer */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex items-center justify-between">
          <span className="text-[11px] text-slate-400 font-mono">
            {PROJECT_INFO.appName} {PROJECT_INFO.version} · Professional Storage Diagnostic Guide
          </span>
          {!isInline && (
            <button
              onClick={onClose}
              className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition-colors cursor-pointer shadow-xs"
            >
              가이드 닫기
            </button>
          )}
        </div>

      </div>
    </div>
  );
};
