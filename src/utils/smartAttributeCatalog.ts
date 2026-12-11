import {
  DiskDrive,
  DriveSmartAttribute,
  SmartThresholdComparison
} from '../types';
import { safeStorage } from './safeStorage';
import { detectVendor, getVendorProfile, StorageVendor } from './vendorDiagnostics';
import {
  MatchedSmartDriveRuleInfo,
  matchSmartDriveRule,
  SMART_DRIVE_FAMILY_RULES,
  SmartCheckEvaluateBy,
  SmartDriveRuleDefinition,
  SmartRawDecodeKind,
  SmartVendorOverrideDef
} from './smartDriveDatabase';

export type {
  MatchedSmartDriveRuleInfo,
  SmartCheckEvaluateBy,
  SmartDriveRuleDefinition,
  SmartRawDecodeKind,
  SmartVendorOverrideDef
};
export { matchSmartDriveRule, SMART_DRIVE_FAMILY_RULES };

export type SmartAttributeSourceKind =
  | 'user_custom'
  | 'vendor_specific'
  | 'standard_ata'
  | 'unknown_vendor';

export interface SmartAttributeDefinition {
  id: number;
  name: string;
  nameKo: string;
  descriptionKo: string;
  decoder: SmartRawDecodeKind;
  defaultMode: SmartThresholdComparison;
  defaultWarning: number | null;
  defaultCritical: number | null;
  evaluateBy?: SmartCheckEvaluateBy;
  vendorOverrides?: Partial<Record<StorageVendor, SmartVendorOverrideDef>>;
}

export interface SmartRaw48DecodeResult {
  bytesLe: [number, number, number, number, number, number];
  hexBytesLe: string;
  hexBytesBe: string;
  rawHexNormalized: string;
  u48: number;
  u32Lo: number;
  u16Hi: number;
  words: [number, number, number];
  primaryNumericValue: number | null;
  unitSummary: string;
  decoderKind: SmartRawDecodeKind;
  unknownHints: string[];
}

export interface UserSmartAliasRecord {
  key: string;
  scope: 'vendor' | 'global';
  vendor?: StorageVendor;
  attributeId: number;
  customName: string;
  memo: string;
  updatedAt: number;
}

export interface ResolvedSmartAttributeInfo {
  attributeId: number;
  hexId: string;
  resolvedName: string;
  resolvedNameKo: string;
  descriptionKo: string;
  originalNativeName: string;
  sourceKind: SmartAttributeSourceKind;
  sourceLabel: string;
  vendorKey: StorageVendor;
  vendorDisplayName: string;
  isUnknown: boolean;
  isVendorSpecificMatch: boolean;
  evaluateBy: SmartCheckEvaluateBy;
  matchedDriveRule?: MatchedSmartDriveRuleInfo;
  decodedRaw: SmartRaw48DecodeResult;
  userAlias?: UserSmartAliasRecord;
  recommendedMode: SmartThresholdComparison;
  recommendedWarning: number | null;
  recommendedCritical: number | null;
}

const CUSTOM_SMART_ALIASES_STORAGE_KEY = 'disk_smart_custom_aliases_v1';

export const EXTENDED_SMART_DEFINITIONS: SmartAttributeDefinition[] = [
  {
    id: 1,
    name: 'Raw Read Error Rate',
    nameKo: '원시 읽기 오류율',
    descriptionKo: '디스크 표면 또는 NAND 페이지에서 데이터를 읽는 동안 발생한 하드웨어 읽기 오류 빈도입니다. (일부 제조사는 정규화 점수 기준 평가)',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 55,
    defaultCritical: 35,
    vendorOverrides: {
      seagate: {
        name: 'Raw Read Error Rate (Seagate 48-bit)',
        nameKo: '원시 읽기 오류율 (씨게이트 48비트 패킹)',
        descriptionKo: '상위 16비트는 읽기 오류 횟수, 하위 32비트는 총 읽기 섹터/연산 횟수를 의미합니다. 정규화 점수(Current) 하락 여부로 판단하십시오.',
        decoder: 'seagate_48bit',
        defaultMode: 'normalized_below',
        defaultWarning: 55,
        defaultCritical: 35
      }
    }
  },
  {
    id: 2,
    name: 'Throughput Performance',
    nameKo: '전송 처리 성능',
    descriptionKo: '디스크의 전반적인 순차 처리 성능 지표입니다. 감소 시 헤드 또는 미디어 속도 저하를 의심할 수 있습니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 50,
    defaultCritical: 30
  },
  {
    id: 3,
    name: 'Spin-Up Time',
    nameKo: '스핀업 소요 시간',
    descriptionKo: '정지 상태에서 스핀들 모터가 정상 RPM까지 가속하는 데 걸린 평균 시간(ms)입니다.',
    decoder: 'milliseconds',
    defaultMode: 'normalized_below',
    defaultWarning: 40,
    defaultCritical: 20
  },
  {
    id: 4,
    name: 'Start/Stop Count',
    nameKo: '스핀들 기동/정지 횟수',
    descriptionKo: 'HDD 스핀들 모터가 회전 시작 및 정지를 반복한 누적 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 5,
    name: 'Reallocated Sectors Count',
    nameKo: '치환 섹터 수',
    descriptionKo: '불량 섹터가 감지되어 예비 영역(Spare Area)으로 재할당된 섹터의 누적 수입니다. 1 이상 증가 추세 시 교체를 권장합니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 16,
    vendorOverrides: {
      samsung: {
        name: 'Reallocated Sector Count',
        nameKo: '재할당 블록 수 (SSD 예비 블록)',
        descriptionKo: '불량 NAND 블록이 예비 풀 블록으로 교체된 누적 수입니다.',
        decoder: 'integer'
      }
    }
  },
  {
    id: 6,
    name: 'Read Channel Margin',
    nameKo: '읽기 채널 신호 여유도',
    descriptionKo: '데이터 읽기 중 아날로그/디지털 채널 마진 상태입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 40,
    defaultCritical: 20
  },
  {
    id: 7,
    name: 'Seek Error Rate',
    nameKo: '헤드 탐색 오류율',
    descriptionKo: '자기 헤드가 목표 트랙을 찾는 과정에서 발생한 위치 결정 오류율입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 55,
    defaultCritical: 35,
    vendorOverrides: {
      seagate: {
        name: 'Seek Error Rate (Seagate 48-bit)',
        nameKo: '헤드 탐색 오류율 (씨게이트 48비트 패킹)',
        descriptionKo: '상위 16비트 탐색 오류 횟수와 하위 32비트 총 탐색 시도 횟수가 패킹되어 있습니다. 큰 숫자는 정상 동작입니다.',
        decoder: 'seagate_48bit'
      }
    }
  },
  {
    id: 8,
    name: 'Seek Time Performance',
    nameKo: '헤드 탐색 평균 성능',
    descriptionKo: '자기 헤드의 평균 탐색 속도 성능 지수입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 50,
    defaultCritical: 30
  },
  {
    id: 9,
    name: 'Power-On Hours',
    nameKo: '총 사용 시간',
    descriptionKo: '드라이브에 전원이 인가되어 동작한 누적 시간입니다.',
    decoder: 'hours_and_ms',
    defaultMode: 'raw_above',
    defaultWarning: 40000,
    defaultCritical: 60000
  },
  {
    id: 10,
    name: 'Spin Retry Count',
    nameKo: '스핀 재시도 횟수',
    descriptionKo: '스핀들 모터가 목표 회전 속도에 한 번에 도달하지 못해 재시도한 횟수입니다. 전원부 또는 베어링 이상 징후입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 5
  },
  {
    id: 11,
    name: 'Calibration Retry Count',
    nameKo: '서보 재교정 시도 횟수',
    descriptionKo: '헤드 위치 서보 재교정(Recalibration)을 재시도한 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 5,
    defaultCritical: 20
  },
  {
    id: 12,
    name: 'Power Cycle Count',
    nameKo: '전원 ON/OFF 횟수',
    descriptionKo: '드라이브 전원이 완전히 켜지고 꺼진 총 사이클 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 13,
    name: 'Soft Read Error Rate',
    nameKo: '소프트 읽기 오류율',
    descriptionKo: 'OS/호스트 재시도 전에 드라이브 내부 ECC로 보정되지 못한 소프트웨어 읽기 오류 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 18,
    name: 'Head Health (Bottom Side)',
    nameKo: '자기 헤드 건강 상태',
    descriptionKo: 'HDD 헤드 비행 높이 및 신호 판독 안정성 지표입니다 (Seagate IronWolf/Exos 등 지원).',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 50,
    defaultCritical: 30
  },
  {
    id: 22,
    name: 'Current Helium Level',
    nameKo: '헬륨 봉입 잔량',
    descriptionKo: '대용량 헬륨 충전 HDD 내부의 밀봉 헬륨 잔존 비율(%)입니다. 하락 시 밀봉 손상 위험이 높습니다.',
    decoder: 'percent_left',
    defaultMode: 'normalized_below',
    defaultWarning: 50,
    defaultCritical: 25
  },
  {
    id: 100,
    name: 'Total Erase Count',
    nameKo: '총 소거 횟수',
    descriptionKo: '플래시 메모리 전체 블록의 누적 소거 사이클 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      sk_hynix: {
        name: 'Total Erase Count (SK hynix)',
        nameKo: '총 블록 소거 횟수 (SK하이닉스)',
        descriptionKo: 'SK하이닉스 SSD NAND 블록의 누적 소거 횟수입니다.'
      }
    }
  },
  {
    id: 148,
    name: 'Total SLC Erase Count',
    nameKo: '총 SLC 캐시 소거 횟수',
    descriptionKo: 'SSD SLC 캐시 풀 영역의 전체 누적 소거 사이클 수입니다 (SMI 컨트롤러 계열).',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 149,
    name: 'Max SLC Erase Count',
    nameKo: '최대 SLC 블록 소거 횟수',
    descriptionKo: 'SLC 캐시 영역 중 가장 많이 소거된 블록의 사이클 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 150,
    name: 'Min SLC Erase Count',
    nameKo: '최소 SLC 블록 소거 횟수',
    descriptionKo: 'SLC 캐시 영역 중 가장 적게 소거된 블록의 사이클 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 151,
    name: 'Average SLC Erase Count',
    nameKo: '평균 SLC 블록 소거 횟수',
    descriptionKo: 'SLC 캐시 풀의 평균 P/E 소거 사이클 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 159,
    name: 'DRAM 1-Bit Error Count',
    nameKo: 'DRAM 1비트 ECC 정정 횟수',
    descriptionKo: '컨트롤러 DRAM 버퍼에서 ECC로 정정된 1비트 오류 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 160,
    name: 'Uncorrectable Sectors Count',
    nameKo: '복구 불가 섹터 수 (SMI)',
    descriptionKo: '읽기/쓰기 동작 중 컨트롤러 ECC로 복구하지 못한 섹터 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 8
  },
  {
    id: 161,
    name: 'Valid Spare Block Count',
    nameKo: '유효 예비 블록 잔량',
    descriptionKo: '불량 블록 교체용으로 사용 가능한 정상 예비 NAND 블록 수입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10
  },
  {
    id: 163,
    name: 'Initial Invalid Block Count',
    nameKo: '초기 공장 불량 블록 수',
    descriptionKo: 'NAND 플래시 출하 당시 마킹된 공장 초기 배드 블록 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 164,
    name: 'Total TLC Erase Count',
    nameKo: '총 TLC 블록 소거 횟수',
    descriptionKo: '메인 TLC/QLC NAND 블록의 누적 소거 사이클 총합입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 165,
    name: 'Total Write/Erase Count',
    nameKo: '누적 쓰기/소거 횟수',
    descriptionKo: 'SSD 컨트롤러가 기록한 전체 NAND 블록 소거 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 166,
    name: 'Minimum P/E Cycles',
    nameKo: '최소 P/E 사이클',
    descriptionKo: '전체 NAND 블록 중 가장 적게 소거·기록된 블록의 P/E 사이클 값입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      wd: {
        name: 'Minimum P/E Cycles (WD/SanDisk)',
        nameKo: '최소 P/E 사이클 (WD/샌디스크)',
        descriptionKo: 'WD/SanDisk SSD 내 최소 마모 블록의 P/E 사이클 수치입니다.'
      }
    }
  },
  {
    id: 167,
    name: 'Maximum Bad Blocks per Die',
    nameKo: '다이당 최대 불량 블록 / 쓰기 보호 상태',
    descriptionKo: '제조사에 따라 다이별 최대 불량 블록 수 또는 SSD 읽기 전용 보호 모드 플래그를 나타냅니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'SSD Protect Mode',
        nameKo: 'SSD 보호 모드 플래그',
        descriptionKo: '예비 블록 고갈 등으로 드라이브가 읽기 전용 보호 모드에 진입했는지 표시합니다.'
      },
      toshiba: {
        name: 'SSD Protect Mode',
        nameKo: 'SSD 보호 모드 상태',
        descriptionKo: '키옥시아/도시바 SSD의 쓰기 보호 및 이상 감지 상태입니다.'
      }
    }
  },
  {
    id: 168,
    name: 'Maximum P/E Cycles / PHY Errors',
    nameKo: '최대 P/E 사이클 / SATA PHY 오류',
    descriptionKo: 'SSD의 최대 블록 소거 사이클 또는 컨트롤러에 따른 SATA PHY 물리계층 오류 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'SATA PHY Error Count',
        nameKo: 'SATA PHY 오류 횟수 (킹스톤/파이슨)',
        descriptionKo: 'SATA 물리 계층 링크 통신 오류 누적 횟수입니다.',
        defaultWarning: 10,
        defaultCritical: 100
      },
      toshiba: {
        name: 'SATA PHY Error Count',
        nameKo: 'SATA PHY 오류 횟수 (도시바/키옥시아)',
        descriptionKo: 'SATA PHY 링크 CRC/전송 오류 누적입니다.',
        defaultWarning: 10,
        defaultCritical: 100
      },
      sk_hynix: {
        name: 'Minimum Erase Count',
        nameKo: '최소 소거 횟수 (SK하이닉스)',
        descriptionKo: 'SK하이닉스 NAND 블록 중 최소 P/E 소거 횟수입니다.'
      }
    }
  },
  {
    id: 169,
    name: 'Total Bad Blocks',
    nameKo: '전체 불량 블록 수',
    descriptionKo: '공장 출하 초기 불량 및 사용 중 발생한 전체 배드 블록 누적 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      sk_hynix: {
        name: 'Maximum Erase Count',
        nameKo: '최대 소거 횟수 (SK하이닉스)',
        descriptionKo: 'SK하이닉스 NAND 블록 중 최대 P/E 소거 횟수입니다.'
      }
    }
  },
  {
    id: 170,
    name: 'Available Reserved Space / Grown Bad Block',
    nameKo: '가용 예비 블록 / 후천적 불량 블록',
    descriptionKo: 'SSD 예비 블록 잔량(%) 또는 사용 중 새로 추가된 불량 블록 수입니다.',
    decoder: 'u16_words',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10,
    vendorOverrides: {
      samsung: {
        name: 'Unused Reserved Block Count',
        nameKo: '미사용 예비 블록 비율 (삼성)',
        descriptionKo: '삼성 SSD의 잔여 예비 블록 가용 상태입니다.',
        decoder: 'integer'
      },
      kingston: {
        name: 'Bad Block Count (Early / Later)',
        nameKo: '초기/후기 불량 블록 수 (킹스톤/파이슨)',
        descriptionKo: '하위 16비트는 초기 불량 블록, 중간/상위 워드는 사용 중 발생한 불량 블록을 의미합니다.',
        decoder: 'u16_words'
      },
      wd: {
        name: 'Grown Bad Block Count',
        nameKo: '후천적 불량 블록 수 (WD/샌디스크)',
        descriptionKo: '운용 중 추가로 마킹된 불량 NAND 블록 수입니다.',
        decoder: 'integer',
        defaultMode: 'raw_above',
        defaultWarning: 5,
        defaultCritical: 32
      }
    }
  },
  {
    id: 171,
    name: 'Program Fail Count',
    nameKo: 'NAND 프로그램 실패 횟수',
    descriptionKo: '플래시 메모리 쓰기(Program) 동작 중 실패한 누적 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 172,
    name: 'Erase Fail Count',
    nameKo: 'NAND 소거 실패 횟수',
    descriptionKo: '플래시 메모리 블록 소거(Erase) 동작 중 실패한 누적 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 173,
    name: 'Wear Leveling Count / Average Erase Count',
    nameKo: '평균 블록 소거 / 웨어 레벨링 횟수',
    descriptionKo: 'SSD 블록별 마모 균등화(Wear Leveling) 평균 소거 사이클 수입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10,
    vendorOverrides: {
      kingston: {
        name: 'Max / Average Erase Count',
        nameKo: '최대·평균 소거 횟수 (킹스톤/SMI)',
        descriptionKo: '16비트 워드로 최대 소거 횟수와 평균 소거 횟수를 구분해 기록합니다.',
        decoder: 'u16_words'
      },
      crucial: {
        name: 'Average Block-Erase Count',
        nameKo: '평균 블록 소거 횟수 (크루셜/마이크론)',
        descriptionKo: '마이크론 NAND 전체 블록의 평균 P/E 사이클 횟수입니다.',
        decoder: 'integer'
      }
    }
  },
  {
    id: 174,
    name: 'Unexpected Power Loss Count',
    nameKo: '비정상 전원 차단 횟수',
    descriptionKo: '정상 종료 시퀀스 없이 갑작스럽게 전원이 차단된 누적 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 50,
    defaultCritical: 250
  },
  {
    id: 175,
    name: 'Power Loss Protection Failure',
    nameKo: '전원 손실 보호(PLP) 상태',
    descriptionKo: '전원 차단 보호 커패시터 자가 진단 실패 횟수 또는 불량 클러스터 테이블 지표입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 5,
    vendorOverrides: {
      samsung: {
        name: 'Program Fail Count (Chip)',
        nameKo: '칩 단위 프로그램 실패 횟수 (삼성)',
        descriptionKo: '개별 NAND 다이에서 발생한 쓰기 실패 횟수입니다.'
      },
      kingston: {
        name: 'Bad Cluster Table Count',
        nameKo: '불량 클러스터 테이블 수',
        descriptionKo: '매핑 테이블 내 등록된 불량 클러스터 수입니다.'
      }
    }
  },
  {
    id: 176,
    name: 'Erase Fail Count (Chip)',
    nameKo: '칩 단위 소거 실패 횟수',
    descriptionKo: '개별 플래시 칩 수준에서 발생한 소거 실패 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 177,
    name: 'Wear Range Delta / Wear Leveling Count',
    nameKo: '마모 편차 델타 / 웨어 레벨링',
    descriptionKo: '가장 많이 쓴 블록과 적게 쓴 블록 간 소거 횟수 편차(또는 삼성 SSD의 Wear Leveling 잔여치)입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 25,
    defaultCritical: 10,
    vendorOverrides: {
      samsung: {
        name: 'Wear Leveling Count (Samsung)',
        nameKo: '웨어 레벨링 잔여 수명 (삼성)',
        descriptionKo: '삼성 SSD의 NAND P/E 사이클 기반 웨어 레벨링 횟수 및 정규화 잔여 수명 점수입니다.'
      },
      crucial: {
        name: 'Wear Range Delta (Crucial)',
        nameKo: '블록 마모 편차 (%)',
        descriptionKo: '최대·최소 소거 블록 간 마모 편차 비율(%)입니다.',
        defaultMode: 'raw_above',
        defaultWarning: 20,
        defaultCritical: 40
      },
      kingston: {
        name: 'Wear Range Delta',
        nameKo: '마모 편차 델타 (킹스톤)',
        descriptionKo: '최소·최대 소거 횟수 차이(%)입니다.'
      }
    }
  },
  {
    id: 178,
    name: 'Used Reserved Block Count (Chip)',
    nameKo: '칩 단위 사용 예비 블록 수',
    descriptionKo: '개별 NAND 칩 내에서 불량 대체용으로 소비된 예비 블록 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 16
  },
  {
    id: 179,
    name: 'Used Reserved Block Count (Total)',
    nameKo: '총 사용 예비 블록 수',
    descriptionKo: '전체 드라이브에서 불량 대체용으로 소모된 예비 블록 총합입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 20
  },
  {
    id: 180,
    name: 'Unused Reserved Block Count (Total)',
    nameKo: '미사용 예비 블록 잔량',
    descriptionKo: '아직 소모되지 않고 남아 있는 예비(Spare) 블록 수입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10
  },
  {
    id: 181,
    name: 'Program Fail Count (Total)',
    nameKo: '총 프로그램 실패 횟수',
    descriptionKo: '컨트롤러 전체에서 발생한 총 NAND 쓰기(Program) 실패 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 182,
    name: 'Erase Fail Count (Total)',
    nameKo: '총 소거 실패 횟수',
    descriptionKo: '컨트롤러 전체에서 발생한 총 NAND 소거(Erase) 실패 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 183,
    name: 'Runtime Bad Block / SATA Downshift Count',
    nameKo: '런타임 불량 블록 / SATA 링크 다운시프트',
    descriptionKo: '운용 중 발생한 불량 블록 수(삼성) 또는 신호 불안정으로 SATA 속도가 강등된 횟수(WD/Crucial/Intel)입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10,
    vendorOverrides: {
      samsung: {
        name: 'Runtime Bad Block (Total)',
        nameKo: '런타임 불량 블록 총수 (삼성)',
        descriptionKo: '삼성 SSD 사용 중 실시간으로 검출된 불량 블록 수입니다.'
      },
      crucial: {
        name: 'SATA Interface Downshift',
        nameKo: 'SATA 인터페이스 속도 저하 횟수',
        descriptionKo: 'SATA 케이블·신호 불량으로 링크 속도(6Gbps→3Gbps 등)가 낮아진 횟수입니다.'
      },
      solidigm: {
        name: 'SATA Downshift Count',
        nameKo: 'SATA 링크 다운시프트 횟수',
        descriptionKo: '신호 오류로 인해 SATA 협상 속도가 하락한 횟수입니다.'
      }
    }
  },
  {
    id: 184,
    name: 'End-to-End Error',
    nameKo: '종단간 데이터 경로 오류 (IOEDC)',
    descriptionKo: '컨트롤러 DRAM 캐시와 호스트 인터페이스 사이 패리티 검증 실패 횟수입니다. 1 이상 시 즉각 점검이 필요합니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 3
  },
  {
    id: 185,
    name: 'Head Stability',
    nameKo: '헤드 비행 안정성',
    descriptionKo: 'WD/HGST 디스크에서 읽기/쓰기 헤드의 트랙 추종 안정성 지수입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 50,
    defaultCritical: 30
  },
  {
    id: 186,
    name: 'Induced Op-Vibration Detection',
    nameKo: '작동 중 진동 감지',
    descriptionKo: '외부 또는 인접 드라이브 진동으로 인한 헤드 흔들림 감지 지표입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 187,
    name: 'Reported Uncorrectable Errors',
    nameKo: '보고된 복구 불가 오류',
    descriptionKo: '하드웨어 ECC 정정으로 복구할 수 없어 호스트에 I/O 오류로 보고된 총 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 188,
    name: 'Command Timeout',
    nameKo: '명령 응답 시간 초과',
    descriptionKo: '호스트가 보낸 ATA 명령이 제한 시간 내에 완료되지 못해 중단된 횟수입니다. 케이블·전원 점검이 필요합니다.',
    decoder: 'u16_words',
    defaultMode: 'raw_above',
    defaultWarning: 3,
    defaultCritical: 15
  },
  {
    id: 189,
    name: 'High Fly Writes',
    nameKo: '헤드 고도 이상 기록',
    descriptionKo: '헤드 부상 높이가 정상 허용치를 벗어난 상태에서 쓰기가 감지된 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 190,
    name: 'Airflow Temperature',
    nameKo: '내부 에어플로우 온도',
    descriptionKo: '드라이브 하우징 내부 공기 흐름 센서 온도입니다. 48비트 값에 현재·최저·최고 온도가 함께 기록되기도 합니다.',
    decoder: 'temp_minmax',
    defaultMode: 'raw_above',
    defaultWarning: 50,
    defaultCritical: 60
  },
  {
    id: 191,
    name: 'G-Sense Error Rate',
    nameKo: '충격 센서 오류 횟수',
    descriptionKo: '내장 가속도계(충격 센서)가 허용 한계 이상의 물리적 충격을 감지한 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 192,
    name: 'Unsafe Shutdown Count',
    nameKo: '비정상 전원 차단 / 헤드 긴급 파킹 횟수',
    descriptionKo: 'HDD에서는 전원 차단 시 긴급 헤드 복귀 횟수, SSD에서는 비정상 전원 상실 횟수를 나타냅니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 100,
    defaultCritical: 500
  },
  {
    id: 193,
    name: 'Load/Unload Cycle Count',
    nameKo: '헤드 로드/언로드 사이클',
    descriptionKo: '자기 헤드가 램프(안전 영역)와 플래터 사이를 왕복한 총 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 300000,
    defaultCritical: 600000
  },
  {
    id: 194,
    name: 'Temperature Celsius',
    nameKo: '디스크 작동 온도',
    descriptionKo: '드라이브 내부 온도 센서 섭씨(°C) 측정치입니다. 상위 바이트에 최저/최고 기록 온도가 패킹될 수 있습니다.',
    decoder: 'temp_minmax',
    defaultMode: 'raw_above',
    defaultWarning: 50,
    defaultCritical: 60
  },
  {
    id: 195,
    name: 'Hardware ECC Recovered',
    nameKo: '하드웨어 ECC 복구 횟수',
    descriptionKo: '하드웨어 오류 정정 코드(ECC)로 실시간 정정된 비트 오류 수입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 40,
    defaultCritical: 20,
    vendorOverrides: {
      seagate: {
        name: 'Hardware ECC Recovered (Seagate 48-bit)',
        nameKo: '하드웨어 ECC 복구율 (씨게이트 48비트)',
        descriptionKo: '상위/하위 비트가 ECC 보정 횟수 및 총 읽기 섹터에 연동되어 매우 큰 수치로 표시될 수 있습니다.',
        decoder: 'seagate_48bit'
      }
    }
  },
  {
    id: 196,
    name: 'Reallocation Event Count',
    nameKo: '재할당 이벤트 횟수',
    descriptionKo: '불량 섹터 재할당(성공/실패 포함)을 시도한 총 이벤트 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 16
  },
  {
    id: 197,
    name: 'Current Pending Sector Count',
    nameKo: '대기 중인 불안정 섹터 수',
    descriptionKo: '읽기 불안정으로 인해 재매핑 대기 중인 섹터 수입니다. 다음 쓰기 시 정상 복구되거나 치환(0x05)으로 이동합니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 8
  },
  {
    id: 198,
    name: 'Offline Uncorrectable Sector Count',
    nameKo: '오프라인 복구 불가 섹터 수',
    descriptionKo: '오프라인 자가 테스트 중 읽기와 쓰기 모두 실패한 영구 손상 섹터 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 5
  },
  {
    id: 199,
    name: 'UltraDMA CRC Error Count',
    nameKo: 'UDMA CRC 전송 오류',
    descriptionKo: 'SATA/USB 데이터 케이블·백플레인 접촉 불량 또는 신호 노이즈로 발생한 인터페이스 CRC 전송 오류 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 5,
    defaultCritical: 50
  },
  {
    id: 200,
    name: 'Multi-Zone Error Rate',
    nameKo: '다중 영역 쓰기 오류율',
    descriptionKo: '섹터 데이터 기록 중 발생한 쓰기 오류율입니다. 상승 시 미디어 또는 헤드 이상을 시사합니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 201,
    name: 'Soft Read Error Rate / Uncorrectable Soft Read',
    nameKo: '소프트 읽기 오류율 (Off-Track)',
    descriptionKo: '트랙 이탈이나 미세 신호 왜곡으로 인한 소프트웨어 읽기 오류입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 5,
    defaultCritical: 50
  },
  {
    id: 202,
    name: 'Data Address Mark Errors / Lifetime Used',
    nameKo: '데이터 주소 마크 오류 / 잔여 수명 지표',
    descriptionKo: 'HDD에서는 주소 마크 오류 횟수, Crucial/Micron SSD에서는 수명 사용 백분율(%)을 의미합니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      crucial: {
        name: 'Percent Lifetime Remaining',
        nameKo: 'SSD 수명 사용률 / 잔여 수명 (%)',
        descriptionKo: 'Crucial/Micron SSD의 설계 P/E 수명 대비 소모율(또는 정규화 잔여 수명)입니다.',
        decoder: 'percent_left',
        defaultMode: 'normalized_below',
        defaultWarning: 20,
        defaultCritical: 10
      }
    }
  },
  {
    id: 203,
    name: 'Run Out Cancel',
    nameKo: 'ECC 오류 초과 중단 횟수',
    descriptionKo: 'ECC 알고리즘으로 수정 불가능해 중단된 프레임 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 204,
    name: 'Soft ECC Correction',
    nameKo: '소프트웨어 ECC 정정 횟수',
    descriptionKo: '소프트웨어/펌웨어 수준 ECC로 정정된 오류 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 205,
    name: 'Thermal Asperity Rate',
    nameKo: '열 돌기(TAR) 감지율',
    descriptionKo: '헤드와 플래터 미세 접촉으로 인한 국부 발열 스파이크 빈도입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 206,
    name: 'Flying Height / Write Error Rate',
    nameKo: '헤드 비행 높이 / 쓰기 오류율',
    descriptionKo: 'HDD에서는 헤드와 디스크 표면 사이 간격, Crucial SSD에서는 쓰기 오류율을 나타냅니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      crucial: {
        name: 'Write Error Rate',
        nameKo: 'NAND 쓰기 오류율 (크루셜)',
        descriptionKo: '100만 바이트 쓰기당 발생한 오류율 지표입니다.'
      }
    }
  },
  {
    id: 207,
    name: 'Spin High Current',
    nameKo: '스핀업 고전류 유입 횟수',
    descriptionKo: '디스크 회전 시작 시 과전류가 흐른 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 5
  },
  {
    id: 208,
    name: 'Spin Buzz',
    nameKo: '스핀업 재시도 버즈 횟수',
    descriptionKo: '모터 기동 보조 동작(Buzz) 수행 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 209,
    name: 'Offline Seek Performance',
    nameKo: '오프라인 탐색 성능',
    descriptionKo: '내부 오프라인 자가 점검 중 측정된 트랙 탐색 성능입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 40,
    defaultCritical: 20
  },
  {
    id: 210,
    name: 'Vibration During Write / RAIN Recovery',
    nameKo: '쓰기 중 진동 / RAIN 복구 성공',
    descriptionKo: '쓰기 중 진동 감지 또는 Micron/Crucial RAIN 패리티 복구 성공 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      crucial: {
        name: 'Successful RAIN Recovery Count',
        nameKo: 'RAIN 패리티 복구 성공 횟수 (크루셜)',
        descriptionKo: '내부 RAID-like 패리티(RAIN)로 불량 페이지를 복구한 횟수입니다.'
      }
    }
  },
  {
    id: 212,
    name: 'SATA PHY Error Count',
    nameKo: 'SATA PHY 물리계층 오류 횟수',
    descriptionKo: 'SK하이닉스 등 SSD에서 보고하는 SATA 물리 계층 통신 오류 누적 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 218,
    name: 'CRC Error Count',
    nameKo: 'CRC 전송 오류 횟수',
    descriptionKo: '일부 SSD 컨트롤러에서 인터페이스 CRC 오류를 기록하는 속성입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 5,
    defaultCritical: 50
  },
  {
    id: 220,
    name: 'Disk Shift',
    nameKo: '디스크 플래터 편심 이동량',
    descriptionKo: '충격이나 열팽창으로 인해 플래터가 중심축에서 미세 이동한 거리 지표입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 221,
    name: 'G-Sense Error Rate',
    nameKo: '가속도 센서 충격 횟수',
    descriptionKo: '외부 물리적 충격으로 발생한 쓰기 보호·오류 이벤트 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 222,
    name: 'Loaded Hours',
    nameKo: '헤드 로드 누적 시간',
    descriptionKo: '자기 헤드가 파킹 램프를 벗어나 디스크 표면 위에 머문 누적 시간입니다.',
    decoder: 'hours_and_ms',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 223,
    name: 'Load/Unload Retry Count',
    nameKo: '헤드 로드/언로드 재시도 횟수',
    descriptionKo: '헤드가 파킹 램프로 진입하거나 벗어날 때 재시도한 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 5,
    defaultCritical: 50
  },
  {
    id: 224,
    name: 'Load Friction',
    nameKo: '헤드 로드 마찰 저항',
    descriptionKo: '기계적 부품 마모로 인해 헤드 언로드 시 증가한 마찰 저항치입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 50,
    defaultCritical: 30
  },
  {
    id: 225,
    name: 'Host Writes (Total)',
    nameKo: '총 호스트 쓰기량 / 로드 사이클',
    descriptionKo: 'SSD에서는 총 호스트 쓰기량(일부 Intel 모델은 32MiB 단위), 일부 HDD에서는 로드 사이클 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      solidigm: {
        name: 'Host Writes (32MiB Units)',
        nameKo: '총 호스트 쓰기량 (32MiB 단위)',
        descriptionKo: '호스트에서 기록한 누적 데이터량을 32MiB 블록 단위로 기록합니다.',
        decoder: 'units_32mib'
      }
    }
  },
  {
    id: 226,
    name: 'Timed Workload Media Wear',
    nameKo: '워크로드 기준 미디어 마모율',
    descriptionKo: 'Intel/Solidigm 기준 65,535분 워크로드 동안 발생한 정격 수명 대비 마모 비율입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 227,
    name: 'Timed Workload Host Read/Write Ratio',
    nameKo: '워크로드 읽기/쓰기 비율',
    descriptionKo: '측정 구간 동안 전체 I/O 중 읽기 명령이 차지한 백분율입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 228,
    name: 'Timed Workload Timer',
    nameKo: '워크로드 측정 경과 시간',
    descriptionKo: '워크로드 마모율 측정을 시작한 이후 경과 시간(분)입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 230,
    name: 'Drive Life Protection Status / Media Wearout',
    nameKo: '드라이브 수명 보호 상태 / 마모 지표',
    descriptionKo: '헤드 부상 상태(HDD) 또는 WD/SanDisk SSD의 NAND 마모 지표(%)입니다.',
    decoder: 'integer',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10,
    vendorOverrides: {
      wd: {
        name: 'Media Wearout Indicator (WD/SanDisk)',
        nameKo: '미디어 마모 지표 (WD/샌디스크)',
        descriptionKo: 'WD/SanDisk SSD의 정격 쓰기 수명 소모율/잔여 상태 지표입니다.'
      },
      sandisk: {
        name: 'Media Wearout Indicator (SanDisk)',
        nameKo: '미디어 마모 지표 (샌디스크)',
        descriptionKo: 'SanDisk SSD의 플래시 수명 마모 진행률입니다.'
      }
    }
  },
  {
    id: 231,
    name: 'SSD Life Left',
    nameKo: 'SSD 잔여 수명',
    descriptionKo: 'P/E 사이클 및 예비 블록 소진율을 반영한 SSD 잔여 예상 수명 백분율(%)입니다.',
    decoder: 'percent_left',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10
  },
  {
    id: 232,
    name: 'Endurance Remaining / Available Reserved Space',
    nameKo: '잔여 내구도 / 가용 예비 공간',
    descriptionKo: '예비 블록 잔여 비율(%) 또는 정격 쓰기 수명 잔량(%)을 나타냅니다.',
    decoder: 'percent_left',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10
  },
  {
    id: 233,
    name: 'Media Wearout Indicator',
    nameKo: '미디어 마모 지표 / NAND 쓰기량',
    descriptionKo: 'NAND 플래시 수명 잔여 지표(100→0 감소형) 또는 일부 컨트롤러의 플래시 누적 쓰기(GiB)입니다.',
    decoder: 'percent_left',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10,
    vendorOverrides: {
      kingston: {
        name: 'Lifetime Writes to Flash (GiB)',
        nameKo: '플래시 누적 기록량 (GiB)',
        descriptionKo: 'GC·웨어 레벨링 쓰기 증폭을 포함해 실제 NAND에 기록된 총 GiB입니다.',
        decoder: 'gib_units',
        defaultMode: 'raw_above',
        defaultWarning: null,
        defaultCritical: null
      },
      wd: {
        name: 'NAND Host Writes / Wear Indicator',
        nameKo: 'NAND 누적 기록 / 마모 지표 (WD)',
        descriptionKo: 'WD SSD 컨트롤러가 기록한 NAND 누적 쓰기 또는 수명 지표입니다.'
      }
    }
  },
  {
    id: 234,
    name: 'Thermal Throttle Status / Erase Stats',
    nameKo: '열 스로틀링 상태 / 평균·최대 소거',
    descriptionKo: '과열 보호를 위한 스로틀링 발동 상태(Intel/SK hynix) 또는 플래시 누적 읽기량(Phison/Kingston)입니다.',
    decoder: 'bitfield_hex',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'Lifetime Reads from Flash (GiB)',
        nameKo: '플래시 누적 읽기량 (GiB)',
        descriptionKo: 'NAND 플래시에서 읽어들인 총 데이터량(GiB)입니다.',
        decoder: 'gib_units'
      },
      samsung: {
        name: 'Average / Max Erase Count',
        nameKo: '평균/최대 블록 소거 횟수 (삼성)',
        descriptionKo: '컨트롤러의 블록 소거 통계입니다.',
        decoder: 'u16_words'
      }
    }
  },
  {
    id: 235,
    name: 'POR Recovery Count',
    nameKo: '전원 상실 복구(POR) 횟수',
    descriptionKo: '비정상 전원 차단 이후 매핑 테이블을 복구(Power-Off Recovery)한 누적 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 50,
    defaultCritical: 300
  },
  {
    id: 240,
    name: 'Head Flying Hours',
    nameKo: '헤드 비행 시간 / LBA 전송 오류율',
    descriptionKo: '자기 헤드가 플래터 위에서 부상 동작한 총 시간입니다 (일부 제조사는 전송 오류율).',
    decoder: 'hours_and_ms',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 241,
    name: 'Total LBA Written',
    nameKo: '총 호스트 기록량 (LBA / GiB)',
    descriptionKo: '드라이브에 기록된 누적 호스트 데이터량입니다 (대부분 512B 섹터 수 또는 일부 SSD의 GiB/32MiB 단위).',
    decoder: 'lba_512b',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'Lifetime Writes from Host (GiB)',
        nameKo: '총 호스트 쓰기량 (GiB · 킹스톤)',
        descriptionKo: '호스트가 드라이브에 기록한 총 데이터량(GiB 단위)입니다.',
        decoder: 'gib_units'
      },
      toshiba: {
        name: 'Total Host Writes (GiB)',
        nameKo: '총 호스트 쓰기량 (도시바/키옥시아)',
        descriptionKo: '호스트 쓰기 누적량입니다.',
        decoder: 'gib_units'
      },
      solidigm: {
        name: 'Total LBAs Written (32MiB Units)',
        nameKo: '총 호스트 쓰기량 (32MiB 단위)',
        descriptionKo: '32MiB 블록 단위로 누적 기록된 호스트 쓰기량입니다.',
        decoder: 'units_32mib'
      }
    }
  },
  {
    id: 242,
    name: 'Total LBA Read',
    nameKo: '총 호스트 읽기량 (LBA / GiB)',
    descriptionKo: '드라이브에서 읽어낸 누적 호스트 데이터량입니다 (대부분 512B 섹터 수 또는 일부 SSD의 GiB/32MiB 단위).',
    decoder: 'lba_512b',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'Lifetime Reads from Host (GiB)',
        nameKo: '총 호스트 읽기량 (GiB · 킹스톤)',
        descriptionKo: '호스트가 드라이브에서 읽은 총 데이터량(GiB 단위)입니다.',
        decoder: 'gib_units'
      },
      toshiba: {
        name: 'Total Host Reads (GiB)',
        nameKo: '총 호스트 읽기량 (도시바/키옥시아)',
        descriptionKo: '호스트 읽기 누적량입니다.',
        decoder: 'gib_units'
      },
      solidigm: {
        name: 'Total LBAs Read (32MiB Units)',
        nameKo: '총 호스트 읽기량 (32MiB 단위)',
        descriptionKo: '32MiB 블록 단위로 누적 읽기된 호스트 데이터량입니다.',
        decoder: 'units_32mib'
      }
    }
  },
  {
    id: 243,
    name: 'Total LBAs Written (Expanded) / NAND Writes',
    nameKo: '확장 누적 기록량 / NAND 쓰기량',
    descriptionKo: '확장 호스트 기록 LBA(WD/Seagate) 또는 실제 NAND 플래시 쓰기량(Intel 32MiB 단위)입니다.',
    decoder: 'lba_512b',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      solidigm: {
        name: 'NAND Writes (32MiB Units)',
        nameKo: 'NAND 실제 기록량 (32MiB 단위)',
        descriptionKo: '가비지 컬렉션 등을 포함해 실제 NAND 셀에 기록된 32MiB 단위 데이터량입니다.',
        decoder: 'units_32mib'
      }
    }
  },
  {
    id: 244,
    name: 'Total LBAs Read (Expanded) / Avg Erase',
    nameKo: '확장 누적 읽기량 / 평균 소거 / 열 스로틀링',
    descriptionKo: '확장 호스트 읽기량(HDD) 또는 컨트롤러 평균 소거 횟수·열 스로틀링 상태(SSD)입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'Average Erase Count',
        nameKo: '평균 블록 소거 횟수 (킹스톤/SMI)',
        descriptionKo: '전체 NAND 블록의 평균 소거 사이클 횟수입니다.',
        decoder: 'integer'
      },
      wd: {
        name: 'Thermal Throttle Status',
        nameKo: '열 스로틀링 상태 (WD/샌디스크)',
        descriptionKo: '과열 방지를 위한 성능 스로틀링 횟수 또는 현재 활성 비트플래그입니다.',
        decoder: 'bitfield_hex'
      }
    }
  },
  {
    id: 245,
    name: 'Remaining Rated Write Endurance / Max Erase',
    nameKo: '잔여 정격 쓰기 내구도 / 최대 소거',
    descriptionKo: '제조사 보증 쓰기 내구도 잔여 백분율(%) 또는 최대 소거 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null,
    vendorOverrides: {
      kingston: {
        name: 'Max Erase Count',
        nameKo: '최대 블록 소거 횟수 (킹스톤/SMI)',
        descriptionKo: '가장 많이 소거된 NAND 블록의 최대 사이클 횟수입니다.'
      }
    }
  },
  {
    id: 246,
    name: 'Cumulative Host Sectors Written',
    nameKo: '누적 호스트 쓰기 섹터 수',
    descriptionKo: '출하 이후 호스트가 기록한 누적 섹터(512B) 수입니다.',
    decoder: 'lba_512b',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 247,
    name: 'Host Program Page Count',
    nameKo: '호스트 프로그램 페이지 수',
    descriptionKo: '호스트 쓰기 요청으로 NAND에 기록된 총 플래시 페이지 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 248,
    name: 'Background Program Page Count',
    nameKo: '백그라운드 프로그램 페이지 수',
    descriptionKo: '웨어 레벨링과 가비지 컬렉션 등 FTL 백그라운드 작업으로 기록된 NAND 페이지 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 249,
    name: 'NAND Writes (1GiB)',
    nameKo: 'NAND 실제 기록량 (GiB)',
    descriptionKo: '실제 플래시 메모리에 기록된 총 데이터량(1GiB 단위)입니다.',
    decoder: 'gib_units',
    defaultMode: 'raw_above',
    defaultWarning: null,
    defaultCritical: null
  },
  {
    id: 250,
    name: 'Read Error Retry Rate',
    nameKo: '읽기 오류 재시도 횟수',
    descriptionKo: '읽기 동작 중 최초 실패 후 재시도를 수행한 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 10,
    defaultCritical: 100
  },
  {
    id: 251,
    name: 'Minimum Spares Remaining',
    nameKo: '최소 잔여 예비 블록 (%)',
    descriptionKo: '가장 예비 블록 여유가 적은 다이/채널의 잔여 예비율입니다.',
    decoder: 'percent_left',
    defaultMode: 'normalized_below',
    defaultWarning: 20,
    defaultCritical: 10
  },
  {
    id: 252,
    name: 'Newly Added Bad Flash Block',
    nameKo: '신규 추가 불량 플래시 블록',
    descriptionKo: '출하 후 사용 중에 새로 불량 판정된 NAND 블록 수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  },
  {
    id: 254,
    name: 'Free Fall Protection',
    nameKo: '자유 낙하 보호 감지 횟수',
    descriptionKo: '노트북/외장 드라이브의 낙하 센서 작동으로 헤드를 긴급 파킹한 횟수입니다.',
    decoder: 'integer',
    defaultMode: 'raw_above',
    defaultWarning: 1,
    defaultCritical: 10
  }
];

const DEFINITIONS_BY_ID = new Map<number, SmartAttributeDefinition>(
  EXTENDED_SMART_DEFINITIONS.map(def => [def.id, def])
);

export function getSmartDefinitionById(id: number): SmartAttributeDefinition | undefined {
  return DEFINITIONS_BY_ID.get(id);
}

export function extract48BitRawBytesLe(
  attr?: Pick<DriveSmartAttribute, 'raw' | 'rawHex'>
): [number, number, number, number, number, number] {
  if (!attr) return [0, 0, 0, 0, 0, 0];

  const hexStr = (attr.rawHex || '').trim();
  const cleanHex = hexStr.replace(/^0x/i, '').replace(/[^0-9a-fA-F]/g, '');
  if (cleanHex.length > 0 && cleanHex.length <= 16) {
    const padded = cleanHex.padStart(12, '0').slice(-12);
    // rawHex represents 48-bit integer in big-endian hex string: B5 B4 B3 B2 B1 B0
    const b5 = parseInt(padded.slice(0, 2), 16) || 0;
    const b4 = parseInt(padded.slice(2, 4), 16) || 0;
    const b3 = parseInt(padded.slice(4, 6), 16) || 0;
    const b2 = parseInt(padded.slice(6, 8), 16) || 0;
    const b1 = parseInt(padded.slice(8, 10), 16) || 0;
    const b0 = parseInt(padded.slice(10, 12), 16) || 0;
    return [b0, b1, b2, b3, b4, b5];
  }

  const rawStr = String(attr.raw ?? '').trim();
  if (rawStr) {
    const hexMatch = rawStr.match(/^0x([0-9a-fA-F]+)/);
    if (hexMatch) {
      const padded = hexMatch[1].padStart(12, '0').slice(-12);
      const b5 = parseInt(padded.slice(0, 2), 16) || 0;
      const b4 = parseInt(padded.slice(2, 4), 16) || 0;
      const b3 = parseInt(padded.slice(4, 6), 16) || 0;
      const b2 = parseInt(padded.slice(6, 8), 16) || 0;
      const b1 = parseInt(padded.slice(8, 10), 16) || 0;
      const b0 = parseInt(padded.slice(10, 12), 16) || 0;
      return [b0, b1, b2, b3, b4, b5];
    }

    const headToken = rawStr.split(/[(/:\s°℃]+/)[0]?.replace(/,/g, '') ?? '';
    if (/^\d+$/.test(headToken)) {
      try {
        let val = BigInt(headToken);
        if (val < 0n) val = 0n;
        const out: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
        for (let i = 0; i < 6; i++) {
          out[i] = Number((val >> BigInt(i * 8)) & 0xFFn);
        }
        return out;
      } catch {
        const num = Math.max(0, Math.floor(Number(headToken)));
        if (Number.isFinite(num)) {
          return [
            num & 0xFF,
            (num >>> 8) & 0xFF,
            (num >>> 16) & 0xFF,
            (num >>> 24) & 0xFF,
            Math.floor(num / 0x100000000) & 0xFF,
            Math.floor(num / 0x10000000000) & 0xFF
          ];
        }
      }
    }
  }

  return [0, 0, 0, 0, 0, 0];
}

function formatByteSizeFromBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${bytes.toLocaleString()} B`;
}

export function decodeSmartRaw48Bit(
  attr: Pick<DriveSmartAttribute, 'id' | 'raw' | 'rawHex' | 'current'>,
  decoderKind: SmartRawDecodeKind = 'integer',
  isUnknown = false
): SmartRaw48DecodeResult {
  const bytesLe = extract48BitRawBytesLe(attr);
  const [b0, b1, b2, b3, b4, b5] = bytesLe;

  const u48 =
    b0 +
    b1 * 256 +
    b2 * 65536 +
    b3 * 16777216 +
    b4 * 4294967296 +
    b5 * 1099511627776;
  const u32Lo = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  const u16Hi = b4 | (b5 << 8);
  const words: [number, number, number] = [
    b0 | (b1 << 8),
    b2 | (b3 << 8),
    b4 | (b5 << 8)
  ];

  const hexPair = (v: number) => v.toString(16).padStart(2, '0').toUpperCase();
  const hexBytesLe = bytesLe.map(hexPair).join(' ');
  const hexBytesBe = [...bytesLe].reverse().map(hexPair).join(' ');
  const rawHexNormalized = `0x${[...bytesLe].reverse().map(hexPair).join('')}`;

  let unitSummary = '';
  let primaryNumericValue: number | null = u48;

  switch (decoderKind) {
    case 'temp_minmax': {
      const currC = b0;
      primaryNumericValue = currC;
      // Common ATA/Seagate/WD packing: B2=Min (or B4=Max, B2=Min)
      const candidates: number[] = [];
      if (b2 > 5 && b2 < 100 && b1 === 0) candidates.push(b2);
      if (b4 > 5 && b4 < 100 && b3 === 0) candidates.push(b4);
      if (candidates.length === 2) {
        const minT = Math.min(candidates[0], candidates[1]);
        const maxT = Math.max(candidates[0], candidates[1]);
        unitSummary = `${currC}°C (최저 ${minT}°C / 최고 ${maxT}°C)`;
      } else if (candidates.length === 1) {
        const bound = candidates[0];
        unitSummary =
          bound >= currC
            ? `${currC}°C (최고 ${bound}°C)`
            : `${currC}°C (최저 ${bound}°C)`;
      } else {
        unitSummary = `${currC}°C`;
      }
      break;
    }
    case 'seagate_48bit': {
      unitSummary = `오류 ${u16Hi.toLocaleString()}건 · 연산 ${u32Lo.toLocaleString()}회`;
      break;
    }
    case 'hours_and_ms': {
      const hours = u32Lo;
      primaryNumericValue = hours;
      const days = (hours / 24).toFixed(1);
      unitSummary =
        u16Hi > 0
          ? `${hours.toLocaleString()}시간 (${days}일) · 하위틱 ${u16Hi.toLocaleString()}`
          : `${hours.toLocaleString()}시간 (약 ${days}일)`;
      break;
    }
    case 'milliseconds': {
      const sec = (u48 / 1000).toFixed(2);
      unitSummary = u48 >= 1000 ? `${u48.toLocaleString()} ms (${sec}초)` : `${u48} ms`;
      break;
    }
    case 'percent_left': {
      const pct = b0 <= 100 ? b0 : attr.current;
      unitSummary = `${pct}% 잔여`;
      break;
    }
    case 'lba_512b': {
      const totalBytes = u48 * 512;
      unitSummary = `${u48.toLocaleString()} 섹터 (${formatByteSizeFromBytes(totalBytes)})`;
      break;
    }
    case 'gib_units': {
      const tb = (u48 / 1024).toFixed(2);
      unitSummary =
        u48 >= 1024 ? `${u48.toLocaleString()} GiB (${tb} TiB)` : `${u48.toLocaleString()} GiB`;
      break;
    }
    case 'mib_units': {
      const gb = (u48 / 1024).toFixed(2);
      unitSummary =
        u48 >= 1024 ? `${u48.toLocaleString()} MiB (${gb} GiB)` : `${u48.toLocaleString()} MiB`;
      break;
    }
    case 'units_32mib': {
      const bytes = u48 * 32 * 1024 * 1024;
      unitSummary = `${u48.toLocaleString()} × 32MiB (${formatByteSizeFromBytes(bytes)})`;
      break;
    }
    case 'u16_words': {
      unitSummary = `W0=${words[0].toLocaleString()} · W1=${words[1].toLocaleString()} · W2=${words[2].toLocaleString()}`;
      break;
    }
    case 'bitfield_hex': {
      unitSummary = `하위16=${words[0].toLocaleString()} (0x${words[0].toString(16).toUpperCase().padStart(4, '0')})`;
      break;
    }
    default: {
      unitSummary = u48.toLocaleString();
      break;
    }
  }

  const unknownHints: string[] = [];
  if (isUnknown) {
    if (u48 === 0) {
      unknownHints.push('카운터 0 (누적 이벤트 미발생 또는 비활성 지표)');
    } else {
      if (words[1] > 0 || words[2] > 0) {
        unknownHints.push(
          `16비트 분할 카운터 가능성 (W0=${words[0]}, W1=${words[1]}, W2=${words[2]})`
        );
      }
      if (u16Hi > 0 && u32Lo > 0) {
        unknownHints.push(
          `상위16비트(${u16Hi}) + 하위32비트(${u32Lo.toLocaleString()}) 복합 지표 가능성`
        );
      }
      if (b0 >= 15 && b0 <= 85 && b1 === 0 && (b2 >= 10 && b2 <= 95) && b3 === 0) {
        unknownHints.push(`바이트별 온도/백분율 패킹 추정 (B0=${b0}, B2=${b2})`);
      }
      if (u48 <= 0xffffffff && unknownHints.length === 0) {
        unknownHints.push(`단일 32비트 누적 카운터 추정 (${u32Lo.toLocaleString()})`);
      }
    }
  }

  return {
    bytesLe,
    hexBytesLe,
    hexBytesBe,
    rawHexNormalized,
    u48,
    u32Lo,
    u16Hi,
    words,
    primaryNumericValue,
    unitSummary,
    decoderKind,
    unknownHints
  };
}

export function buildAliasKey(
  attributeId: number,
  scope: 'vendor' | 'global',
  vendor?: StorageVendor
): string {
  return scope === 'vendor' && vendor ? `${vendor}:${attributeId}` : `global:${attributeId}`;
}

export function loadUserSmartAliases(): UserSmartAliasRecord[] {
  const raw = safeStorage.getItem(CUSTOM_SMART_ALIASES_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return normalizeUserSmartAliases(parsed);
  } catch {
    return [];
  }
}

export function normalizeUserSmartAliases(raw: unknown): UserSmartAliasRecord[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, UserSmartAliasRecord>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const attributeId = Number(r.attributeId);
    if (!Number.isInteger(attributeId) || attributeId < 1 || attributeId > 255) continue;
    const customName = typeof r.customName === 'string' ? r.customName.trim() : '';
    const memo = typeof r.memo === 'string' ? r.memo.trim() : '';
    if (!customName && !memo) continue;

    const scope: 'vendor' | 'global' =
      r.scope === 'vendor' && typeof r.vendor === 'string' ? 'vendor' : 'global';
    const vendor = scope === 'vendor' ? (r.vendor as StorageVendor) : undefined;
    const key = buildAliasKey(attributeId, scope, vendor);

    byKey.set(key, {
      key,
      scope,
      ...(vendor ? { vendor } : {}),
      attributeId,
      customName,
      memo,
      updatedAt:
        typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)
          ? r.updatedAt
          : Date.now()
    });
  }
  return Array.from(byKey.values()).sort((a, b) => a.attributeId - b.attributeId);
}

export function saveUserSmartAliases(records: UserSmartAliasRecord[]): void {
  const normalized = normalizeUserSmartAliases(records);
  safeStorage.setItem(CUSTOM_SMART_ALIASES_STORAGE_KEY, JSON.stringify(normalized));
}

export function upsertUserSmartAlias(
  records: UserSmartAliasRecord[],
  entry: Omit<UserSmartAliasRecord, 'key' | 'updatedAt'>
): UserSmartAliasRecord[] {
  const key = buildAliasKey(entry.attributeId, entry.scope, entry.vendor);
  const filtered = records.filter(r => r.key !== key);
  if (!entry.customName.trim() && !entry.memo.trim()) {
    saveUserSmartAliases(filtered);
    return filtered;
  }
  const next: UserSmartAliasRecord[] = [
    ...filtered,
    {
      key,
      scope: entry.scope,
      ...(entry.scope === 'vendor' && entry.vendor ? { vendor: entry.vendor } : {}),
      attributeId: entry.attributeId,
      customName: entry.customName.trim(),
      memo: entry.memo.trim(),
      updatedAt: Date.now()
    }
  ];
  saveUserSmartAliases(next);
  return normalizeUserSmartAliases(next);
}

export function deleteUserSmartAlias(
  records: UserSmartAliasRecord[],
  key: string
): UserSmartAliasRecord[] {
  const next = records.filter(r => r.key !== key);
  saveUserSmartAliases(next);
  return next;
}

export function findMatchingUserAlias(
  attributeId: number,
  vendorKey: StorageVendor,
  aliases: UserSmartAliasRecord[]
): UserSmartAliasRecord | undefined {
  return (
    aliases.find(a => a.scope === 'vendor' && a.vendor === vendorKey && a.attributeId === attributeId) ||
    aliases.find(a => a.scope === 'global' && a.attributeId === attributeId)
  );
}

function isPlaceholderVendorSpecificName(rawName: string): boolean {
  const trimmed = rawName.trim().toLowerCase();
  return (
    !trimmed ||
    trimmed === 'vendor specific attribute' ||
    trimmed === 'vendor specific' ||
    /^attribute\s+0x[0-9a-f]+$/i.test(trimmed) ||
    /^attribute\s+[0-9a-f]+h$/i.test(trimmed)
  );
}

export function resolveSmartAttributeInfo(
  attr: DriveSmartAttribute,
  drive?: DiskDrive | null,
  userAliases: UserSmartAliasRecord[] = []
): ResolvedSmartAttributeInfo {
  const matchedRule = matchSmartDriveRule(drive);
  const vendorKey: StorageVendor = drive
    ? detectVendor(drive) !== 'generic'
      ? detectVendor(drive)
      : matchedRule?.vendor || 'generic'
    : 'generic';
  const vendorProfile = getVendorProfile(vendorKey);
  const hexId = `0x${Math.max(0, Math.min(255, Math.round(attr.id)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()}`;

  const def = DEFINITIONS_BY_ID.get(attr.id);
  const modelOverride = matchedRule?.attributeOverrides?.[attr.id];
  const vendorOverride = modelOverride || def?.vendorOverrides?.[vendorKey];
  const checkDbRule = matchedRule?.checkSmartDbRules?.[attr.id];
  const userAlias = findMatchingUserAlias(attr.id, vendorKey, userAliases);

  const originalNativeName = attr.name || 'Vendor Specific Attribute';
  const hasUsefulNativeName = !isPlaceholderVendorSpecificName(originalNativeName);

  const baseDecoder: SmartRawDecodeKind =
    vendorOverride?.decoder || def?.decoder || 'integer';

  const isUnknownCatalog = !def && !modelOverride && !hasUsefulNativeName && !userAlias?.customName;
  const decodedRaw = decodeSmartRaw48Bit(attr, baseDecoder, isUnknownCatalog);

  const recommendedMode = vendorOverride?.defaultMode || def?.defaultMode || 'raw_above';
  const evaluateBy: SmartCheckEvaluateBy =
    checkDbRule?.evaluateBy ||
    vendorOverride?.evaluateBy ||
    def?.evaluateBy ||
    (recommendedMode === 'normalized_below' ? 'VALUE' : 'RAW_VALUE');

  const matchedDriveRuleInfo: MatchedSmartDriveRuleInfo | undefined = matchedRule
    ? {
        id: matchedRule.id,
        familyName: matchedRule.familyName,
        vendor: matchedRule.vendor,
        controllerOrArch: matchedRule.controllerOrArch,
        referenceSource: matchedRule.referenceSource
      }
    : undefined;

  let resolvedName: string;
  let resolvedNameKo: string;
  let descriptionKo: string;
  let sourceKind: SmartAttributeSourceKind;
  let sourceLabel: string;

  if (userAlias && userAlias.customName) {
    resolvedName = userAlias.customName;
    resolvedNameKo = userAlias.customName;
    descriptionKo =
      userAlias.memo ||
      vendorOverride?.descriptionKo ||
      def?.descriptionKo ||
      attr.description ||
      `사용자가 직접 지정한 속성 (${hexId})`;
    sourceKind = 'user_custom';
    sourceLabel =
      userAlias.scope === 'vendor'
        ? `사용자 지정 (${vendorProfile.nameKo})`
        : '사용자 지정 (전체)';
  } else if (modelOverride) {
    resolvedName = modelOverride.name;
    resolvedNameKo = modelOverride.nameKo;
    descriptionKo = userAlias?.memo ? `${userAlias.memo} · ${modelOverride.descriptionKo}` : modelOverride.descriptionKo;
    sourceKind = 'vendor_specific';
    sourceLabel = `${matchedRule!.referenceSource} (${matchedRule!.familyName.split('(')[0].trim()})`;
  } else if (vendorOverride) {
    resolvedName = vendorOverride.name;
    resolvedNameKo = vendorOverride.nameKo;
    descriptionKo = userAlias?.memo ? `${userAlias.memo} · ${vendorOverride.descriptionKo}` : vendorOverride.descriptionKo;
    sourceKind = 'vendor_specific';
    sourceLabel = `${vendorProfile.nameKo} 특화`;
  } else if (def) {
    resolvedName = def.name;
    resolvedNameKo = def.nameKo;
    descriptionKo = userAlias?.memo ? `${userAlias.memo} · ${def.descriptionKo}` : def.descriptionKo;
    sourceKind = 'standard_ata';
    sourceLabel = '표준 ATA DB';
  } else if (hasUsefulNativeName) {
    resolvedName = originalNativeName;
    resolvedNameKo = originalNativeName;
    descriptionKo = userAlias?.memo || attr.description || '하드웨어 커널 보고 속성';
    sourceKind = 'standard_ata';
    sourceLabel = '커널 보고';
  } else {
    resolvedName = `Vendor Specific Attribute (${hexId})`;
    resolvedNameKo = `제조사 미확인 특화 속성 (${hexId})`;
    descriptionKo =
      userAlias?.memo ||
      (decodedRaw.unknownHints.length > 0
        ? `미확인 제조사 고유 지표 · ${decodedRaw.unknownHints[0]}`
        : `표준 및 ${vendorProfile.nameKo} DB에 등록되지 않은 제조사 고유 속성입니다. Hex 바이트 분해를 참고하거나 직접 이름을 편집할 수 있습니다.`);
    sourceKind = 'unknown_vendor';
    sourceLabel = '미확인 특화';
  }

  return {
    attributeId: attr.id,
    hexId,
    resolvedName,
    resolvedNameKo,
    descriptionKo,
    originalNativeName,
    sourceKind,
    sourceLabel,
    vendorKey,
    vendorDisplayName: vendorProfile.nameKo,
    isUnknown: sourceKind === 'unknown_vendor',
    isVendorSpecificMatch: Boolean(vendorOverride),
    evaluateBy,
    matchedDriveRule: matchedDriveRuleInfo,
    decodedRaw,
    userAlias,
    recommendedMode,
    recommendedWarning:
      checkDbRule?.warning !== undefined
        ? checkDbRule.warning
        : vendorOverride?.defaultWarning !== undefined
        ? vendorOverride.defaultWarning
        : def?.defaultWarning ?? null,
    recommendedCritical:
      checkDbRule?.critical !== undefined
        ? checkDbRule.critical
        : vendorOverride?.defaultCritical !== undefined
        ? vendorOverride.defaultCritical
        : def?.defaultCritical ?? null
  };
}

export function buildUnknownSmartDiagnosticBundle(
  drive: DiskDrive,
  resolvedList: ResolvedSmartAttributeInfo[],
  options?: { includeSerial?: boolean }
): string {
  const unknownItems = resolvedList.filter(r => r.isUnknown);
  const targetItems = unknownItems.length > 0 ? unknownItems : resolvedList;
  const vendorKey = detectVendor(drive);
  const vendorProfile = getVendorProfile(vendorKey);
  const matchedRule = matchSmartDriveRule(drive);

  const serialMasked = options?.includeSerial
    ? drive.serialNumber
    : drive.serialNumber && drive.serialNumber !== 'N/A'
    ? `${drive.serialNumber.slice(0, 3)}***${drive.serialNumber.slice(-2)}`
    : 'REDACTED';

  const payload = {
    schema: 'disksentinel-smart-db-contribution-v1',
    capturedAt: new Date().toISOString(),
    drive: {
      detectedVendor: vendorKey,
      vendorDisplay: vendorProfile.nameEn,
      matchedDriveRule: matchedRule
        ? {
            id: matchedRule.id,
            familyName: matchedRule.familyName,
            controllerOrArch: matchedRule.controllerOrArch,
            referenceSource: matchedRule.referenceSource
          }
        : null,
      model: drive.model,
      firmware: drive.firmware,
      interface: drive.interface,
      type: drive.type,
      capacityGb: drive.capacityGb,
      serialNumber: serialMasked
    },
    unknownAttributesCount: unknownItems.length,
    attributes: targetItems.map(item => {
      const rawAttr = drive.smartAttributes.find(a => a.id === item.attributeId);
      return {
        idDec: item.attributeId,
        idHex: item.hexId,
        current: rawAttr?.current ?? null,
        worst: rawAttr?.worst ?? null,
        threshold: rawAttr?.threshold ?? null,
        evaluateBy: item.evaluateBy,
        rawDecimal: rawAttr?.raw ?? '0',
        rawHex48Be: item.decodedRaw.rawHexNormalized,
        bytesLe: item.decodedRaw.hexBytesLe,
        wordsU16: item.decodedRaw.words,
        u32Lo: item.decodedRaw.u32Lo,
        u16Hi: item.decodedRaw.u16Hi,
        inferredHints: item.decodedRaw.unknownHints,
        userCustomName: item.userAlias?.customName || null,
        userMemo: item.userAlias?.memo || null
      };
    })
  };

  return JSON.stringify(payload, null, 2);
}
