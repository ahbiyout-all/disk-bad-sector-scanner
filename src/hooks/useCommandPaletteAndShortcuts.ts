import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppLocale,
  CommandPaletteAction,
  DiskDrive,
  HardwareToolTab,
  MainAppTab,
  RecoveryToolTab,
  ScanTelemetry,
  SectorBlock,
  SettingsPanelTab
} from '../types';
import { t } from '../utils/i18n';
import type { OptionsModalSubTab } from '../components/OptionsModal';
import type { ExternalDeviceModalTab } from '../components/ExternalDeviceModal';
import type { RecoveryWizardLaunchOptions } from '../utils/recoveryUiMode';

export interface UseCommandPaletteAndShortcutsOptions {
  locale: AppLocale;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  onChangeLocale: (next: AppLocale) => void;
  activeDrive: DiskDrive | undefined;
  activeDriveRef: React.MutableRefObject<DiskDrive | undefined>;
  drives: DiskDrive[];
  selectedBlock: SectorBlock | null;
  latestBadLba: number | null;
  scanStatus: ScanTelemetry['status'];
  handleStartScan: () => void;
  handlePauseScan: () => void;
  handleResumeScan: () => void;
  handleResetScan: () => void;
  onRescanDrives: () => Promise<void>;
  onSelectDrive: (driveId: string) => void;
  setActiveTab: React.Dispatch<React.SetStateAction<MainAppTab>>;
  openRecoveryTool: (
    tool: RecoveryToolTab,
    opts?: { targetLba?: number; range?: { startLba: number; endLba: number } | null }
  ) => void;
  openHardwareTool: (tool: HardwareToolTab) => void;
  openSettingsPanel: (panel: SettingsPanelTab, optionsSubTab?: OptionsModalSubTab) => void;
  openExternalDeviceModal: (tab?: ExternalDeviceModalTab) => void;
  handleOpenRecoveryWizard: (options?: RecoveryWizardLaunchOptions) => void;
  handleOpenCurrentReport: () => void;
  handleOpenExportModal: () => void;
  isRecoveryWizardOpen: boolean;
  isRecoveryWizardStandalone: boolean;
}

export function useCommandPaletteAndShortcuts({
  locale,
  isDarkMode,
  onToggleDarkMode,
  onChangeLocale,
  activeDrive,
  activeDriveRef,
  drives,
  selectedBlock,
  latestBadLba,
  scanStatus,
  handleStartScan,
  handlePauseScan,
  handleResumeScan,
  handleResetScan,
  onRescanDrives,
  onSelectDrive,
  setActiveTab,
  openRecoveryTool,
  openHardwareTool,
  openSettingsPanel,
  openExternalDeviceModal,
  handleOpenRecoveryWizard,
  handleOpenCurrentReport,
  handleOpenExportModal,
  isRecoveryWizardOpen,
  isRecoveryWizardStandalone
}: UseCommandPaletteAndShortcutsOptions) {
  const en = locale === 'en';
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);

  const shortcutHandlersRef = useRef({
    handleStartScan,
    handlePauseScan,
    handleResumeScan,
    handleResetScan
  });
  shortcutHandlersRef.current = {
    handleStartScan,
    handlePauseScan,
    handleResumeScan,
    handleResetScan
  };

  useEffect(() => {
    const handleDesktopKeyDown = (e: KeyboardEvent) => {
      if (isRecoveryWizardOpen || isRecoveryWizardStandalone) return;
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        openSettingsPanel('guide');
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        void onRescanDrives();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen(prev => !prev);
        return;
      }
      if (e.key === 'Escape' && isCommandPaletteOpen) {
        e.preventDefault();
        setIsCommandPaletteOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        openSettingsPanel('options', 'general');
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!activeDriveRef.current) return;
        if (scanStatus === 'scanning') shortcutHandlersRef.current.handlePauseScan();
        else if (scanStatus === 'paused') shortcutHandlersRef.current.handleResumeScan();
        else shortcutHandlersRef.current.handleStartScan();
        return;
      }
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (!activeDriveRef.current) return;
        shortcutHandlersRef.current.handleResetScan();
        return;
      }
      if (e.key === '1') setActiveTab('fleet');
      if (e.key === '2') setActiveTab('scan');
      if (e.key === '3') setActiveTab('logs');
      if (e.key === '4') setActiveTab('health');
      if (e.key === '5') setActiveTab('smart');
      if (e.key === '6') setActiveTab('history');
      if (e.key === '7') setActiveTab('recovery');
      if (e.key === '8') setActiveTab('tools');
      if (e.key === '0') setActiveTab('settings');
    };

    window.addEventListener('keydown', handleDesktopKeyDown);
    return () => window.removeEventListener('keydown', handleDesktopKeyDown);
  }, [
    scanStatus,
    activeDriveRef,
    onRescanDrives,
    isCommandPaletteOpen,
    openSettingsPanel,
    setActiveTab,
    isRecoveryWizardOpen,
    isRecoveryWizardStandalone
  ]);

  const commandPaletteActions = useMemo<CommandPaletteAction[]>(() => {
    const actions: CommandPaletteAction[] = [
      { id: 'tab-fleet', label: t(locale, 'tab.fleet'), description: en ? 'Multi-drive fleet dashboard & audit' : '전체 디스크 플릿 비교 대시보드', category: 'navigation', shortcut: '1', keywords: ['fleet', 'all', 'disks'], execute: () => setActiveTab('fleet') },
      { id: 'tab-scan', label: t(locale, 'tab.scan'), description: en ? 'Surface scan & LBA map' : '실시간 표면 검사 및 LBA 맵', category: 'navigation', shortcut: '2', keywords: ['surface', 'lba', 'verify', 'read'], execute: () => setActiveTab('scan') },
      { id: 'tab-logs', label: t(locale, 'tab.logs'), description: en ? 'Real-time error & delay stream' : '결함 및 지연 이벤트 로그', category: 'navigation', shortcut: '3', keywords: ['log', 'error', 'unc'], execute: () => setActiveTab('logs') },
      { id: 'tab-health', label: t(locale, 'tab.health'), description: en ? 'Health score & thermal chart' : '종합 건강도 및 발열 추이', category: 'navigation', shortcut: '4', keywords: ['temp', 'thermal', 'health'], execute: () => setActiveTab('health') },
      { id: 'tab-smart', label: t(locale, 'tab.smart'), description: en ? 'S.M.A.R.T. attributes & self-test' : 'S.M.A.R.T. 속성 및 자가진단', category: 'navigation', shortcut: '5', keywords: ['smart', 'attribute', 'nvme'], execute: () => setActiveTab('smart') },
      { id: 'tab-history', label: t(locale, 'tab.history'), description: en ? 'Scan history & SMART attribute diff' : '검사 기록 및 SMART 변화 대조', category: 'navigation', shortcut: '6', keywords: ['history', 'diff', 'compare'], execute: () => setActiveTab('history') },
      { id: 'tab-recovery', label: t(locale, 'tab.recovery'), description: en ? 'Everyday file/partition recovery & Expert forensic tools' : '일반 삭제·포맷·파티션 복구 및 전문가 도구', category: 'navigation', shortcut: '7', keywords: ['recovery', 'deleted', 'partition', 'forensics', 'repair', 'integrity'], execute: () => setActiveTab('recovery') },
      { id: 'tab-tools', label: t(locale, 'tab.tools'), description: en ? 'Hardware specs, benchmark, USB matrix & watchdog' : '하드웨어 스펙, 벤치마크, USB 매트릭스, 워치독', category: 'navigation', shortcut: '8', keywords: ['hardware', 'tools', 'watchdog'], execute: () => setActiveTab('tools') },
      { id: 'tab-settings', label: t(locale, 'tab.settings'), description: en ? 'Preferences, SMART thresholds, DLL docs & help' : '환경설정, SMART 임계치, DLL 명세 및 도움말', category: 'navigation', shortcut: '0', keywords: ['settings', 'options', 'docs', 'help'], execute: () => setActiveTab('settings') },
      { id: 'tool-recover-deleted', label: en ? 'Recover Deleted Files (Easy Mode)' : '삭제된 파일 되살리기 (일반 복구)', description: en ? 'Recycle Bin, $MFT, FAT32 & ext4 file recovery' : '휴지통 · MFT · FAT32 삭제 파일 원본명 복구', category: 'tools', keywords: ['delete', 'undelete', 'mft', 'fat32', '삭제', '복구'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'deleted_files', uiMode: 'easy' }) },
      { id: 'tool-recover-formatted', label: en ? 'Recover Formatted Drive (Easy Mode)' : '포맷·초기화된 드라이브 복구 (일반 복구)', description: en ? 'Signature recovery for formatted drives & USB' : '포맷된 드라이브 사진·문서·영상 시그니처 복구', category: 'tools', keywords: ['format', 'formatted', 'signature', '포맷', '초기화'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'formatted_drive', uiMode: 'easy' }) },
      { id: 'tool-recover-partition', label: en ? 'Recover Lost / RAW Partition (Easy Mode)' : '사라진 드라이브 · 파티션 복구 (일반 복구)', description: en ? 'GPT/MBR & VBR search and partition repair' : '사라진 드라이브 · RAW 오류 · 파티션 테이블 복구', category: 'tools', keywords: ['partition', 'raw', 'gpt', 'mbr', '파티션'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'lost_partition', uiMode: 'easy' }) },
      { id: 'tool-unlock-encrypted', label: en ? 'Unlock BitLocker / LUKS Encrypted Volume' : 'BitLocker · LUKS 암호화 볼륨 복호화 잠금 해제', description: en ? '48-digit recovery key, passphrase & keyfile in-memory decryption' : '48자리 복구 키 · 암호 · 키파일 메모리 전용 실시간 복호화', category: 'tools', keywords: ['bitlocker', 'luks', 'decrypt', 'unlock', '암호화', '복호화', '잠금해제'], execute: () => handleOpenRecoveryWizard({ presetScenario: 'deleted_files', uiMode: 'easy', openVolumeUnlock: true }) },
      { id: 'tool-integrity', label: t(locale, 'tab.integrity'), description: en ? 'Static archive SHA-256 bit-rot & bad LBA overlap check' : '사진·백업 등 보관용 폴더 손상(Bit-Rot) 및 배드섹터 중첩 점검', category: 'tools', keywords: ['integrity', 'sha256', 'bitrot', 'folder', 'archive', '보관', '손상'], execute: () => openHardwareTool('integrity') },
      { id: 'tool-hw', label: en ? 'Hardware Architecture & Link Speed' : '하드웨어 상세 스펙 및 링크 속도', category: 'tools', keywords: ['pcie', 'sata', 'controller', 'identify'], disabled: !activeDrive, execute: () => openHardwareTool('specs') },
      { id: 'tool-features', label: en ? 'ATA/NVMe Hardware Features (AAM/APM)' : 'ATA/NVMe 기능 제어 (AAM/APM)', category: 'tools', keywords: ['aam', 'apm', 'cache'], disabled: !activeDrive, execute: () => openHardwareTool('features') },
      { id: 'tool-hex', label: en ? 'Raw LBA Hex & MBR/GPT Inspector' : 'LBA 헥스 뷰어 & MBR/GPT 파티션', category: 'tools', keywords: ['hex', 'mbr', 'gpt', 'sector'], disabled: !activeDrive, execute: () => openRecoveryTool('hex', { targetLba: selectedBlock?.lba ?? 0 }) },
      { id: 'tool-bench', label: en ? 'LBA Zone I/O Benchmark Profiler' : '실측 스토리지 I/O 벤치마크 프로파일러', category: 'tools', keywords: ['benchmark', 'iops', 'throughput'], disabled: !activeDrive, execute: () => openHardwareTool('benchmark') },
      { id: 'tool-cloner', label: en ? 'ddrescue LBA Image Cloner' : 'ddrescue LBA 구간 안전 이미지 백업', category: 'tools', keywords: ['clone', 'ddrescue', 'backup'], disabled: !activeDrive, execute: () => openRecoveryTool('cloner', { range: selectedBlock ? { startLba: selectedBlock.lba, endLba: selectedBlock.endLba } : null }) },
      { id: 'tool-tracer', label: en ? 'Affected File Tracer (MFT/FAT)' : '손상 LBA 영향 파일 추적기', category: 'tools', keywords: ['file', 'mft', 'ntfs', 'tracer'], disabled: !activeDrive, execute: () => openRecoveryTool('tracer', { targetLba: selectedBlock?.lba ?? latestBadLba ?? 0 }) },
      { id: 'tool-carving', label: en ? 'Bit Carving & ECC Recovery' : '비트 카빙 & ECC 패리티 수복', category: 'tools', keywords: ['carving', 'recovery', 'ecc'], disabled: !activeDrive, execute: () => openRecoveryTool('carving', { targetLba: latestBadLba ?? selectedBlock?.lba ?? 0 }) },
      { id: 'tool-repair', label: en ? 'Bad Sector Repair & Sector Zero-Fill' : '배드섹터 수복 & 섹터 제로필', description: en ? 'Queue unreadable LBA ranges for read-verify or 0x00/0xFF zero-fill' : '읽기 불가 LBA 구간 검증 및 0x00/0xFF 제로필 수복', category: 'tools', keywords: ['repair', 'zerofill', 'bad', 'sector', 'lba', '배드섹터', '제로필', '수복'], disabled: !activeDrive, execute: () => openRecoveryTool('repair', { range: selectedBlock ? { startLba: selectedBlock.lba, endLba: selectedBlock.endLba } : null }) },
      { id: 'tool-remap', label: en ? 'S.M.A.R.T. Remap & Zero-Fill Repair' : 'S.M.A.R.T. 섹터 재매핑 & 제로필 수복', category: 'tools', keywords: ['remap', 'zerofill', 'repair'], disabled: !activeDrive, execute: () => openHardwareTool('remap') },
      { id: 'tool-sanitize', label: en ? 'NVMe/ATA Sanitize & TRIM' : 'NVMe/ATA 보안 삭제 & SSD TRIM', category: 'tools', keywords: ['trim', 'sanitize', 'erase'], disabled: !activeDrive, execute: () => openHardwareTool('sanitize') },
      { id: 'tool-usb', label: en ? 'External Storage & USB Scan Matrix' : '외장 장치 및 USB 표면검사 매트릭스', category: 'tools', keywords: ['usb', 'uasp', 'bot', 'external'], execute: () => openExternalDeviceModal('matrix') },
      { id: 'tool-recovery-wizard', label: en ? 'Data Recovery & Expert Forensics Wizard' : '통합 데이터 복구 및 전문가 마법사', category: 'tools', keywords: ['wizard', 'recovery', 'forensics', 'carving', 'sanitize'], execute: () => handleOpenRecoveryWizard() },
      { id: 'tool-parallel', label: en ? 'Parallel Multi-Drive Scanner' : '병렬 다중 드라이브 스캐너', category: 'tools', keywords: ['parallel', 'rayon', 'multi'], execute: () => openHardwareTool('parallel') },
      { id: 'tool-tray', label: en ? 'Background Watchdog & Tray Guardian' : '백그라운드 워치독 & 트레이 가디언', category: 'tools', keywords: ['watchdog', 'tray', 'alert'], execute: () => openHardwareTool('watchdog') },
      { id: 'tool-vendor', label: en ? 'Vendor Specific Diagnostics' : '제조사 특화 펌웨어 진단', category: 'tools', keywords: ['vendor', 'samsung', 'wd'], disabled: !activeDrive, execute: () => openHardwareTool('vendor') },
      { id: 'tool-catalog', label: en ? 'Supported Hardware Catalog' : '지원 하드웨어 카탈로그', category: 'tools', keywords: ['catalog', 'hardware'], execute: () => openHardwareTool('catalog') },
      { id: 'tool-dlldoc', label: en ? 'Native Core & DLL Technical Docs' : '네이티브 코어 & DLL 기술 명세', category: 'tools', keywords: ['dll', 'api', 'docs'], execute: () => openSettingsPanel('dlldocs') },
      { id: 'act-rescan', label: en ? 'Rescan Physical Drives' : '물리 드라이브 전체 재검색', category: 'actions', shortcut: 'F5', keywords: ['rescan', 'refresh'], execute: () => { void onRescanDrives(); } },
      { id: 'act-report', label: en ? 'Open Diagnostic Report' : '현재 세션 진단 보고서 열기', category: 'actions', keywords: ['report', 'pdf', 'print'], disabled: !activeDrive, execute: handleOpenCurrentReport },
      { id: 'act-export', label: en ? 'Export Results (CSV/JSON/PDF)' : '진단 결과 내보내기 (CSV/JSON/PDF)', category: 'actions', keywords: ['export', 'csv'], disabled: !activeDrive, execute: handleOpenExportModal },
      { id: 'act-options', label: en ? 'Preferences & Thresholds' : '환경설정 및 SMART 임계치', category: 'actions', shortcut: 'Ctrl+,', keywords: ['options', 'settings', 'threshold'], execute: () => openSettingsPanel('options', 'general') },
      { id: 'act-guide', label: en ? 'Diagnostic & Recovery Guide' : '도움말 및 단축키 가이드', category: 'actions', shortcut: 'F1', keywords: ['help', 'guide', 'manual'], execute: () => openSettingsPanel('guide') },
      { id: 'act-theme', label: isDarkMode ? (en ? 'Switch to Light Mode' : '라이트 모드로 전환') : (en ? 'Switch to Dark Mode' : '다크 모드로 전환'), category: 'actions', keywords: ['theme', 'dark', 'light'], execute: onToggleDarkMode },
      { id: 'act-locale', label: locale === 'ko' ? 'Switch UI Language to English (EN)' : '인터페이스 언어를 한국어(KO)로 전환', category: 'actions', keywords: ['language', 'english', 'korean'], execute: () => onChangeLocale(locale === 'ko' ? 'en' : 'ko') }
    ];

    drives.forEach(d => {
      actions.push({
        id: `drive-${d.id}`,
        label: `${d.model} (${d.mountPoint || d.hardwareSpecs?.busType || d.type})`,
        description: `${d.capacityGb !== null ? `${d.capacityGb} GB` : 'N/A'} · ${d.healthScore !== null ? `${d.healthScore}%` : 'N/A'}`,
        category: 'drive',
        keywords: [d.model, d.serialNumber, d.type, d.mountPoint || ''],
        execute: () => onSelectDrive(d.id)
      });
    });

    return actions;
  }, [
    locale,
    en,
    activeDrive,
    drives,
    onRescanDrives,
    selectedBlock,
    latestBadLba,
    isDarkMode,
    onToggleDarkMode,
    onChangeLocale,
    setActiveTab,
    openRecoveryTool,
    openHardwareTool,
    openSettingsPanel,
    openExternalDeviceModal,
    handleOpenRecoveryWizard,
    handleOpenCurrentReport,
    handleOpenExportModal,
    onSelectDrive
  ]);

  return {
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    commandPaletteActions
  };
}
