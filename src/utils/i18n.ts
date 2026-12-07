import { AppLocale } from '../types';
import { safeStorage } from './safeStorage';

const LOCALE_STORAGE_KEY = 'disksentinel_locale_v1';

export function loadSavedLocale(): AppLocale {
  const saved = safeStorage.getItem(LOCALE_STORAGE_KEY);
  return saved === 'en' ? 'en' : 'ko';
}

export function saveLocale(locale: AppLocale): void {
  safeStorage.setItem(LOCALE_STORAGE_KEY, locale);
}

const MESSAGES = {
  ko: {
    'tab.fleet': '전체 디스크 요약',
    'tab.scan': '디스크 표면 검사',
    'tab.logs': '오류 · 이상 기록',
    'tab.integrity': '보관 폴더 손상 점검',
    'tab.health': '건강 · 온도 변화',
    'tab.smart': '자가진단 건강표 (SMART)',
    'tab.history': '검사 기록 · 비교',
    'tab.recovery': '삭제 파일 · 파티션 복구',
    'tab.tools': '속도 측정 · 자동 감시',
    'tab.settings': '설정 · 도움말 · 용어사전',
    'sidebar.group.workspace': '디스크 검사',
    'sidebar.group.telemetry': '상태 · 기록 보기',
    'sidebar.group.workbenches': '복구 · 관리 도구',
    'sidebar.group.system': '시스템 · 도움말',
    'sidebar.collapse': '메뉴 접기',
    'sidebar.expand': '메뉴 펼치기',
    'sidebar.ipcReady': 'PC 직접 검사 연결됨',
    'sidebar.ipcStandby': 'PC 앱 연결 대기 중',
    'sidebar.watchdog': '자동 감시',
    'sidebar.updateAvailable': '새 버전 있음',
    'nav.file': '파일',
    'nav.view': '보기',
    'nav.tools': '도구',
    'nav.options': '설정',
    'nav.help': '도움말',
    'nav.commandPalette': '기능 빠른 검색',
    'nav.rescan': '장치 새로고침',
    'nav.selectDrive': '검사할 디스크 선택',
    'nav.noDrive': '연결된 디스크 없음',
    'nav.report': '진단서 보기',
    'nav.export': '파일 저장',
    'workbench.needDriveTitle': '검사하거나 복구할 디스크를 먼저 선택하세요',
    'workbench.needDriveDesc': '상단 드롭다운에서 연결된 디스크를 고르거나, 데스크톱 앱(관리자 권한)에서 장치 새로고침을 눌러 주세요.',
    'fleet.title': '연결된 모든 디스크 한눈에 비교',
    'fleet.subtitle': 'PC에 연결된 내장·외장 디스크의 건강 점수, 온도, 연결 속도, 이상 징후를 한 화면에서 쉽게 비교합니다.',
    'fleet.totalDrives': '연결된 디스크',
    'fleet.externalDrives': '외장 / USB',
    'fleet.alertDrives': '주의·위험 디스크',
    'fleet.downgradedLinks': '연결 속도 저하',
    'fleet.batchAudit': '모든 디스크 빠른 점검',
    'fleet.exportCsv': '엑셀(CSV) 저장',
    'fleet.exportJson': 'JSON 저장',
    'fleet.print': '인쇄',
    'fleet.empty': '감지된 디스크가 없습니다. 데스크톱 앱(관리자 권한)을 실행한 뒤 장치를 새로고침하세요.',
    'integrity.title': '보관 폴더 손상(Bit-Rot) · 물리 위치 점검',
    'integrity.subtitle': '수정이 거의 없는 사진·백업 등 보관용 폴더를 등록해 두면, 파일 지문(SHA-256) 변화(Bit-Rot)와 불량 구역(배드섹터) 침범 여부를 함께 점검합니다.',
    'integrity.addFolder': '폴더 추가',
    'integrity.addFiles': '파일 추가',
    'integrity.verifyNow': '손상 여부 지금 점검',
    'integrity.refreshBaseline': '현재 상태를 기준으로 저장',
    'integrity.empty': '아직 등록된 보관 폴더가 없습니다. 수정이 잦은 작업 폴더 대신 사진 원본·백업 등 보관용 폴더를 등록해 보세요.',
    'cmd.placeholder': '원하는 기능이나 도구 검색... (예: 삭제 복구, 파티션, 온도, 속도)',
    'cmd.empty': '일치하는 기능이나 도구가 없습니다.',
    'checkpoint.found': '이전에 멈춘 검사를 이어서 진행할 수 있습니다.',
    'checkpoint.resume': '이어서 검사',
    'checkpoint.discard': '기록 지우기'
  },
  en: {
    'tab.fleet': 'Disk Fleet',
    'tab.scan': 'Live Surface Scan',
    'tab.logs': 'Error & Event Logs',
    'tab.integrity': 'Archive Bit-Rot Check',
    'tab.health': 'Health & Thermal',
    'tab.smart': 'S.M.A.R.T. Telemetry',
    'tab.history': 'History & Diff',
    'tab.recovery': 'File & Partition Recovery',
    'tab.tools': 'Hardware & Watchdog',
    'tab.settings': 'Settings & Docs',
    'sidebar.group.workspace': 'Diagnostics',
    'sidebar.group.telemetry': 'Telemetry & Logs',
    'sidebar.group.workbenches': 'Workbenches',
    'sidebar.group.system': 'System',
    'sidebar.collapse': 'Collapse Sidebar',
    'sidebar.expand': 'Expand Sidebar',
    'sidebar.ipcReady': 'Native IPC Active',
    'sidebar.ipcStandby': 'Tauri IPC Standby',
    'sidebar.watchdog': 'Watchdog',
    'sidebar.updateAvailable': 'Update Ready',
    'nav.file': 'File',
    'nav.view': 'View',
    'nav.tools': 'Tools',
    'nav.options': 'Options',
    'nav.help': 'Help',
    'nav.commandPalette': 'Command Palette',
    'nav.rescan': 'Rescan',
    'nav.selectDrive': 'Target Physical Drive',
    'nav.noDrive': 'No Drive Attached',
    'nav.report': 'Report',
    'nav.export': 'Export',
    'workbench.needDriveTitle': 'Select a physical drive first',
    'workbench.needDriveDesc': 'This utility issues direct I/O against a physical disk handle. Choose a drive in the top selector or rescan devices inside Tauri Desktop (Administrator).',
    'fleet.title': 'Multi-Drive Fleet Overview Dashboard',
    'fleet.subtitle': 'Compare negotiated PCIe/SATA/USB link speeds, health scores, temperatures, and S.M.A.R.T. counters across all drives.',
    'fleet.totalDrives': 'Connected Drives',
    'fleet.externalDrives': 'External / USB',
    'fleet.alertDrives': 'Alert / Critical',
    'fleet.downgradedLinks': 'Link Downgraded',
    'fleet.batchAudit': 'Batch Quick Audit',
    'fleet.exportCsv': 'Export CSV',
    'fleet.exportJson': 'Export JSON',
    'fleet.print': 'Print',
    'fleet.empty': 'No physical drives detected. Launch in Tauri Desktop (Administrator) and rescan attached storage.',
    'integrity.title': 'Archive Folder Bit-Rot & Physical LBA Check',
    'integrity.subtitle': 'Monitors static archival folders (photos, cold backups) by mapping physical LBA extents and detecting silent SHA-256 bit-rot or bad-sector overlap.',
    'integrity.addFolder': 'Add Folder',
    'integrity.addFiles': 'Add Files',
    'integrity.verifyNow': 'Check Integrity Now',
    'integrity.refreshBaseline': 'Save Current Baseline',
    'integrity.empty': 'No archival folders registered yet. Add static folders (photos, cold backups) rather than actively edited work folders.',
    'cmd.placeholder': 'Search tools, tabs, drives, or actions... (e.g. hex, ddrescue, fleet, lba)',
    'cmd.empty': 'No matching commands found.',
    'checkpoint.found': 'Interrupted surface scan checkpoint detected.',
    'checkpoint.resume': 'Resume Scan',
    'checkpoint.discard': 'Discard'
  }
} as const;

export type I18nKey = keyof typeof MESSAGES.ko;

export function t(locale: AppLocale, key: I18nKey): string {
  return MESSAGES[locale]?.[key] ?? MESSAGES.ko[key] ?? key;
}
