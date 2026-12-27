/**
 * @file usbWriteLockManager.ts
 * @brief Sudden USB flash drive write-protection / read-only lock diagnostics,
 *        software remediation IPC bridge, and safe offline recovery command builder.
 * @license Apache-2.0
 */

import {
  DiskDrive,
  UsbWriteLockCause,
  UsbWriteLockDiagnosisReport,
  UsbWriteLockLayerStatus,
  UsbWriteLockRecoveryCommand,
  UsbWriteLockRemediationAction,
  UsbWriteLockRemediationResult
} from '../types';
import {
  getDriveIndexFromId,
  isSystemOrBootDrive,
  isTauriDesktopRuntime
} from './nativeDriveEngine';

export interface RawWriteLockProbeInput {
  isSupportedRuntime: boolean;
  isDiskOffline: boolean;
  isDiskReadOnly: boolean;
  registryWriteProtectValue: number | null;
  kernelIsWritable: boolean | null;
  kernelWin32ErrorCode: number | null;
  dirtyVolumes: string[];
}

export interface WriteLockClassificationResult {
  cause: UsbWriteLockCause;
  canAutoRemediate: boolean;
  summary: string;
  recommendation: string;
  layers: UsbWriteLockLayerStatus[];
}

function normalizeVolumeLetter(raw: string): string | null {
  const match = raw.trim().toUpperCase().match(/^([A-Z]):?/);
  if (!match) return null;
  return `${match[1]}:`;
}

export function extractNormalizedVolumeLetters(drive: DiskDrive): string[] {
  const set = new Set<string>();
  const rawList: string[] = [];
  if (drive.mountPoint) {
    for (const part of drive.mountPoint.split(',')) {
      rawList.push(part);
    }
  }
  if (Array.isArray(drive.hardwareSpecs?.partitions)) {
    for (const part of drive.hardwareSpecs.partitions) {
      if (part.letterOrMount) rawList.push(part.letterOrMount);
    }
  }
  for (const raw of rawList) {
    const normalized = normalizeVolumeLetter(raw);
    if (normalized) set.add(normalized);
  }
  return Array.from(set);
}

/**
 * Pure diagnostic classifier separating remediable OS/registry/filesystem locks
 * from permanent USB controller / NAND EOL hardware read-only locks.
 */
export function classifyUsbWriteLockCause(
  input: RawWriteLockProbeInput
): WriteLockClassificationResult {
  if (!input.isSupportedRuntime) {
    const layers: UsbWriteLockLayerStatus[] = [
      {
        id: 'disk_attribute_readonly',
        label: 'OS 디스크 읽기 전용 속성 (DISK_ATTRIBUTE_READ_ONLY)',
        status: 'UNKNOWN',
        detail: '웹 미리보기 환경에서는 커널 디스크 속성을 조회할 수 없습니다.',
        autoFixable: true
      },
      {
        id: 'windows_registry_policy',
        label: 'Windows 레지스트리 정책 (StorageDevicePolicies)',
        status: 'UNKNOWN',
        detail: 'Tauri 데스크톱 관리자 권한 실행 시 WriteProtect 값을 직접 확인·해제합니다.',
        autoFixable: true
      },
      {
        id: 'kernel_ioctl_writable',
        label: '커널 쓰기 가능 검사 (IOCTL_DISK_IS_WRITABLE)',
        status: 'UNKNOWN',
        detail: '비파괴 커널 쓰기 검사로 Win32 Error 19(ERROR_WRITE_PROTECT) 여부를 판별합니다.',
        autoFixable: false
      },
      {
        id: 'filesystem_dirty_bit',
        label: '파일시스템 Dirty Bit (갑작스러운 분리 흔적)',
        status: 'UNKNOWN',
        detail: '마운트된 볼륨의 Dirty Bit(FSCTL_IS_VOLUME_DIRTY) 상태를 확인하여 chkdsk 복구 필요 여부를 판단합니다.',
        autoFixable: false
      },
      {
        id: 'controller_nand_eol',
        label: 'USB 컨트롤러 / NAND 수명 만료(EOL) 잠금',
        status: 'UNKNOWN',
        detail: '데스크톱 환경에서 소프트웨어 잠금을 모두 확인한 후 하드웨어 잠금 여부를 판별합니다.',
        autoFixable: false
      }
    ];
    return {
      cause: 'SIMULATION_UNAVAILABLE',
      canAutoRemediate: false,
      summary: '웹 미리보기(샌드박스)에서는 실제 USB 커널/레지스트리 잠금 상태를 조회할 수 없습니다.',
      recommendation:
        'Windows Tauri 데스크톱(관리자 권한)에서 실행하면 원클릭 진단·해제가 가능하며, 지금 즉시 아래 오프라인 복구 명령어를 복사해 관리자 터미널에서 실행할 수 있습니다.',
      layers
    };
  }

  const hasDiskRo = input.isDiskReadOnly;
  const hasRegRo =
    input.registryWriteProtectValue !== null && input.registryWriteProtectValue !== 0;
  const hasDirty = input.dirtyVolumes.length > 0;
  const isKernelWriteProtected =
    input.kernelIsWritable === false && input.kernelWin32ErrorCode === 19;

  const layers: UsbWriteLockLayerStatus[] = [
    {
      id: 'disk_attribute_readonly',
      label: 'OS 디스크 읽기 전용 속성 (DISK_ATTRIBUTE_READ_ONLY)',
      status: hasDiskRo ? 'LOCKED' : input.isDiskOffline ? 'WARN' : 'OK',
      detail: hasDiskRo
        ? '디스크에 소프트웨어 읽기 전용(Read-Only) 플래그가 설정되어 있습니다.'
        : input.isDiskOffline
        ? '디스크가 현재 오프라인(Offline) 상태입니다.'
        : '정상 (읽기 전용 속성 없음)',
      autoFixable: hasDiskRo
    },
    {
      id: 'windows_registry_policy',
      label: 'Windows 레지스트리 정책 (StorageDevicePolicies)',
      status: hasRegRo
        ? 'LOCKED'
        : input.registryWriteProtectValue === null
        ? 'OK'
        : 'OK',
      detail: hasRegRo
        ? `WriteProtect = ${input.registryWriteProtectValue} (USB 저장장치 전체 쓰기 금지 정책 활성화됨)`
        : input.registryWriteProtectValue === 0
        ? 'WriteProtect = 0 (쓰기 허용)'
        : '정책 키 없음 (기본 쓰기 허용)',
      autoFixable: hasRegRo
    },
    {
      id: 'kernel_ioctl_writable',
      label: '커널 쓰기 가능 검사 (IOCTL_DISK_IS_WRITABLE)',
      status:
        input.kernelIsWritable === true
          ? 'OK'
          : input.kernelIsWritable === false
          ? 'LOCKED'
          : 'UNKNOWN',
      detail:
        input.kernelIsWritable === true
          ? '커널 수준에서 쓰기 가능 상태입니다.'
          : input.kernelIsWritable === false
          ? input.kernelWin32ErrorCode === 19
            ? '쓰기 금지됨 (Win32 Error 19: ERROR_WRITE_PROTECT)'
            : `쓰기 불가 응답 (Win32 Error ${input.kernelWin32ErrorCode ?? 'N/A'})`
          : '커널 쓰기 가능 여부를 확인하지 못했습니다 (관리자 권한 확인 필요).',
      autoFixable: false
    },
    {
      id: 'filesystem_dirty_bit',
      label: '파일시스템 Dirty Bit (갑작스러운 분리 흔적)',
      status: hasDirty ? 'WARN' : 'OK',
      detail: hasDirty
        ? `손상/비정상 분리 플래그 감지됨 (${input.dirtyVolumes.join(', ')}) — chkdsk 점검 권장`
        : '감지된 Dirty 볼륨 없음',
      autoFixable: false
    }
  ];

  // Determine controller/NAND EOL hardware lock:
  // Both OS disk attribute and Windows registry policy are clear, yet kernel returns ERROR_WRITE_PROTECT (19).
  const isHardwareEol = !hasDiskRo && !hasRegRo && isKernelWriteProtected;

  layers.push({
    id: 'controller_nand_eol',
    label: 'USB 컨트롤러 / NAND 수명 만료(EOL) 잠금',
    status: isHardwareEol ? 'LOCKED' : input.kernelIsWritable === true ? 'OK' : 'WARN',
    detail: isHardwareEol
      ? 'OS·레지스트리 잠금이 모두 해제되어 있음에도 ERROR_WRITE_PROTECT(19)가 발생했습니다. 컨트롤러 자체 보호 잠금(NAND 수명 만료/FTL 오류) 또는 물리 쓰기금지 스위치 가능성이 매우 높습니다.'
      : input.kernelIsWritable === true
      ? '하드웨어 쓰기 잠금 징후 없음'
      : '소프트웨어 잠금 해제 후 커널 재검증으로 하드웨어 잠금 여부를 최종 확인합니다.',
    autoFixable: false
  });

  if (hasDiskRo && hasRegRo) {
    return {
      cause: 'MIXED_SOFTWARE_LOCKS',
      canAutoRemediate: true,
      summary: 'OS 디스크 읽기 전용 속성과 Windows 레지스트리 WriteProtect 정책이 동시에 활성화되어 있습니다.',
      recommendation:
        '아래 [소프트웨어 잠금 일괄 해제 + 재검증] 버튼을 실행해 두 잠금을 한 번에 해제하세요. 해제 후에도 Error 19가 남으면 컨트롤러 하드웨어 잠금입니다.',
      layers
    };
  }

  if (hasDiskRo) {
    return {
      cause: 'SOFTWARE_DISK_READONLY',
      canAutoRemediate: true,
      summary: 'OS 디스크 속성(DISK_ATTRIBUTE_READ_ONLY)으로 인해 쓰기가 차단되어 있습니다.',
      recommendation:
        '[OS 읽기 전용 해제] 또는 [일괄 해제 + 재검증]을 실행하면 데이터를 지우지 않고 쓰기 권한을 복구할 수 있습니다.',
      layers
    };
  }

  if (hasRegRo) {
    return {
      cause: 'WINDOWS_REGISTRY_POLICY',
      canAutoRemediate: true,
      summary: `Windows 레지스트리 정책(WriteProtect=${input.registryWriteProtectValue})으로 인해 USB 쓰기가 차단되어 있습니다.`,
      recommendation:
        '[레지스트리 WriteProtect 해제] 후 USB를 다시 연결하거나 [디스크 속성 재동기화]를 실행하세요.',
      layers
    };
  }

  if (isHardwareEol) {
    return {
      cause: 'HARDWARE_CONTROLLER_EOL_LOCK',
      canAutoRemediate: false,
      summary: 'USB 컨트롤러/NAND 펌웨어의 하드웨어 쓰기 보호 잠금(또는 물리 스위치)이 의심됩니다.',
      recommendation:
        '소프트웨어 명령으로는 해제할 수 없습니다. 포맷을 반복하지 말고, 먼저 물리 쓰기 금지 스위치 유무를 확인한 뒤 즉시 읽기 전용 복제·데이터 백업(복구 마법사/LBA 클로너)을 진행하고 저장장치를 교체하세요.',
      layers
    };
  }

  if (hasDirty) {
    return {
      cause: 'FILESYSTEM_DIRTY_OR_VOLUME_LOCK',
      canAutoRemediate: false,
      summary: `비정상 분리 등으로 파일시스템 Dirty Bit가 감지되었습니다 (${input.dirtyVolumes.join(', ')}).`,
      recommendation:
        '중요 데이터를 먼저 백업한 뒤, 아래 오프라인 복구 명령어의 chkdsk /f /x 명령으로 파일시스템 메타데이터 오류를 정리하세요.',
      layers
    };
  }

  return {
    cause: 'NORMAL_WRITABLE',
    canAutoRemediate: false,
    summary: 'OS 속성, 레지스트리 정책, 커널 쓰기 검사에서 쓰기 잠금이 감지되지 않았습니다.',
    recommendation:
      '특정 파일/폴더만 쓰기가 안 된다면 NTFS 권한, 파일시스템 오류(chkdsk), 또는 일시적 USB 포트 접촉 불량을 점검해 보세요.',
    layers
  };
}

/**
 * Generates exact, safe, copyable offline CLI remediation commands for Windows & Linux.
 */
export function buildUsbWriteLockRecoveryCommands(
  drive: DiskDrive,
  driveIndex: number | null
): UsbWriteLockRecoveryCommand[] {
  const isProtected = isSystemOrBootDrive(drive);
  const idxLabel = driveIndex !== null && driveIndex >= 0 ? String(driveIndex) : '<번호>';
  const volumes = extractNormalizedVolumeLetters(drive);
  const primaryVol = volumes[0] || 'E:';

  const commands: UsbWriteLockRecoveryCommand[] = [
    {
      id: 'win_reg_clear',
      platform: 'Windows',
      title: 'Windows 레지스트리 USB 쓰기 금지 해제',
      description:
        'StorageDevicePolicies\\WriteProtect 값을 0으로 변경해 보안 프로그램/정책으로 걸린 USB 쓰기 잠금을 해제합니다.',
      command:
        'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies" /v WriteProtect /t REG_DWORD /d 0 /f',
      requiresAdmin: true
    },
    {
      id: 'win_diskpart_clear',
      platform: 'Windows',
      title: `DiskPart 읽기 전용 속성 해제 (PhysicalDrive${idxLabel})`,
      description: isProtected
        ? 'OS 시스템/부트 드라이브는 안전상 diskpart 속성 변경을 권장하지 않습니다.'
        : '데이터를 삭제하지 않고 OS 디스크 읽기 전용 플래그만 해제한 뒤 USB를 재인식합니다.',
      command: isProtected
        ? '# 안전 차단: OS 시스템/부트 드라이브에는 diskpart 속성 변경 명령을 생성하지 않습니다.'
        : `diskpart\nlist disk\nselect disk ${idxLabel}\nattributes disk clear readonly\nrescan\nexit`,
      requiresAdmin: true,
      blockedForSystemDrive: isProtected
    },
    {
      id: 'win_chkdsk',
      platform: 'Windows',
      title: `볼륨 파일시스템 오류 및 Dirty Bit 복구 (${primaryVol})`,
      description:
        '갑작스러운 USB 분리로 마운트가 읽기 전용으로 잠긴 경우 볼륨 메타데이터를 점검·복구합니다. (중요 데이터는 먼저 백업 권장)',
      command: `fsutil dirty query ${primaryVol}\nchkdsk ${primaryVol} /f /x`,
      requiresAdmin: true
    },
    {
      id: 'linux_readonly_clear',
      platform: 'Linux',
      title: 'Linux 블록 장치 읽기 전용 해제 및 재마운트',
      description:
        '장치 경로(/dev/sdX)를 lsblk로 정확히 확인한 뒤 읽기 전용 플래그 해제 및 재마운트를 수행합니다.',
      command:
        'lsblk -o NAME,MODEL,RO,TRAN,MOUNTPOINT\nsudo hdparm -r0 /dev/sdX\nsudo mount -o remount,rw /dev/sdX1',
      requiresAdmin: true
    }
  ];

  return commands;
}

/**
 * Runs real non-destructive USB write-lock diagnosis via Tauri IPC when available,
 * or returns an honest browser-sandbox report without fabricating hardware lock states.
 */
export async function diagnoseUsbWriteLock(
  drive: DiskDrive
): Promise<UsbWriteLockDiagnosisReport> {
  const driveIndex = getDriveIndexFromId(drive);
  const volumeLetters = extractNormalizedVolumeLetters(drive);
  const isSystemDrive = isSystemOrBootDrive(drive);

  if (isTauriDesktopRuntime() && driveIndex !== null) {
    const invoke = (window as unknown as {
      __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any> } };
    }).__TAURI__.core.invoke;

    const raw = await invoke('diagnose_usb_write_lock', { driveIndex });
    const isDiskOffline = Boolean(raw?.isDiskOffline);
    const isDiskReadOnly = Boolean(raw?.isDiskReadOnly);
    const registryWriteProtectValue =
      typeof raw?.registryWriteProtectValue === 'number' ? raw.registryWriteProtectValue : null;
    const kernelIsWritable =
      typeof raw?.kernelIsWritable === 'boolean' ? raw.kernelIsWritable : null;
    const kernelWin32ErrorCode =
      typeof raw?.kernelWin32ErrorCode === 'number' ? raw.kernelWin32ErrorCode : null;
    const dirtyVolumes: string[] = Array.isArray(raw?.dirtyVolumes)
      ? raw.dirtyVolumes.filter((v: unknown): v is string => typeof v === 'string')
      : [];
    const resolvedVolumes: string[] =
      Array.isArray(raw?.volumeLetters) && raw.volumeLetters.length > 0
        ? raw.volumeLetters.filter((v: unknown): v is string => typeof v === 'string')
        : volumeLetters;

    const classified = classifyUsbWriteLockCause({
      isSupportedRuntime: true,
      isDiskOffline,
      isDiskReadOnly,
      registryWriteProtectValue,
      kernelIsWritable,
      kernelWin32ErrorCode,
      dirtyVolumes
    });

    return {
      driveId: drive.id,
      driveIndex,
      driveModel: drive.model,
      volumeLetters: resolvedVolumes,
      isSystemDrive: Boolean(raw?.isSystemDrive ?? isSystemDrive),
      isDiskOffline,
      isDiskReadOnly,
      registryWriteProtectValue,
      kernelIsWritable,
      kernelWin32ErrorCode,
      dirtyVolumes,
      cause: classified.cause,
      canAutoRemediate: !Boolean(raw?.isSystemDrive ?? isSystemDrive) && classified.canAutoRemediate,
      summary: classified.summary,
      recommendation: classified.recommendation,
      layers: classified.layers,
      executedAt: Date.now()
    };
  }

  const fallback = classifyUsbWriteLockCause({
    isSupportedRuntime: false,
    isDiskOffline: false,
    isDiskReadOnly: false,
    registryWriteProtectValue: null,
    kernelIsWritable: null,
    kernelWin32ErrorCode: null,
    dirtyVolumes: []
  });

  return {
    driveId: drive.id,
    driveIndex,
    driveModel: drive.model,
    volumeLetters,
    isSystemDrive,
    isDiskOffline: false,
    isDiskReadOnly: false,
    registryWriteProtectValue: null,
    kernelIsWritable: null,
    kernelWin32ErrorCode: null,
    dirtyVolumes: [],
    cause: fallback.cause,
    canAutoRemediate: false,
    summary: fallback.summary,
    recommendation: fallback.recommendation,
    layers: fallback.layers,
    executedAt: Date.now()
  };
}

/**
 * Applies a targeted software remediation action to clear sudden USB write-locks.
 * Unconditionally blocks modifications on OS system/boot drives.
 */
export async function remediateUsbWriteLock(
  drive: DiskDrive,
  action: UsbWriteLockRemediationAction
): Promise<UsbWriteLockRemediationResult> {
  if (isSystemOrBootDrive(drive) && action !== 'clear_registry_policy') {
    return {
      success: false,
      action,
      message: '안전 차단: OS 시스템/부트 드라이브의 디스크 속성은 변경할 수 없습니다.',
      stillWriteProtected: null
    };
  }

  const driveIndex = getDriveIndexFromId(drive);
  if (!isTauriDesktopRuntime() || driveIndex === null) {
    return {
      success: false,
      action,
      message:
        '현재 웹 미리보기 환경에서는 OS 디스크 속성/레지스트리 변경을 실행할 수 없습니다. 아래 오프라인 복구 명령어를 복사해 관리자 터미널에서 실행하세요.',
      stillWriteProtected: null
    };
  }

  const invoke = (window as unknown as {
    __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any> } };
  }).__TAURI__.core.invoke;

  const res = await invoke('remediate_usb_write_lock', {
    driveIndex,
    action
  });

  const updatedDiagnosis = await diagnoseUsbWriteLock(drive).catch(() => null);
  const stillWriteProtected =
    updatedDiagnosis?.kernelIsWritable === false
      ? true
      : updatedDiagnosis?.kernelIsWritable === true
      ? false
      : typeof res?.stillWriteProtected === 'boolean'
      ? res.stillWriteProtected
      : null;

  return {
    success: Boolean(res?.success),
    action,
    message: String(res?.message || '조치 응답 없음'),
    stillWriteProtected,
    updatedDiagnosis
  };
}
