import { DiskDrive, SmartThresholdComparison } from '../types';
import { StorageVendor } from './vendorDiagnostics';

export type SmartRawDecodeKind =
  | 'integer'
  | 'temp_minmax'
  | 'seagate_48bit'
  | 'hours_and_ms'
  | 'milliseconds'
  | 'percent_left'
  | 'lba_512b'
  | 'mib_units'
  | 'gib_units'
  | 'units_32mib'
  | 'u16_words'
  | 'bitfield_hex';

export type SmartCheckEvaluateBy = 'VALUE' | 'RAW_VALUE';

export interface SmartVendorOverrideDef {
  name: string;
  nameKo: string;
  descriptionKo: string;
  decoder?: SmartRawDecodeKind;
  defaultMode?: SmartThresholdComparison;
  defaultWarning?: number | null;
  defaultCritical?: number | null;
  evaluateBy?: SmartCheckEvaluateBy;
}

export interface SmartCheckDbEntry {
  evaluateBy: SmartCheckEvaluateBy;
  warning?: number;
  critical?: number;
}

export interface SmartDriveRuleDefinition {
  id: string;
  familyName: string;
  vendor: StorageVendor;
  controllerOrArch: string;
  modelRegex: RegExp;
  firmwareRegex?: RegExp;
  referenceSource: 'smartmontools/drivedb.h' | 'check_smartdb.json' | 'vendor_spec';
  priority: number;
  attributeOverrides: Record<number, SmartVendorOverrideDef>;
  checkSmartDbRules?: Record<number, SmartCheckDbEntry>;
}

export interface MatchedSmartDriveRuleInfo {
  id: string;
  familyName: string;
  vendor: StorageVendor;
  controllerOrArch: string;
  referenceSource: 'smartmontools/drivedb.h' | 'check_smartdb.json' | 'vendor_spec';
}

/**
 * Curated drive-family & controller regular-expression matching rules modeled after
 * smartmontools `drivedb.h` (`-v` presets) and Thomas-Krenn `check_smartdb.json`
 * (`VALUE` vs `RAW_VALUE` evaluation policies).
 *
 * Security note: all regular expressions avoid nested quantifiers to remain ReDoS-safe.
 */
export const SMART_DRIVE_FAMILY_RULES: SmartDriveRuleDefinition[] = [
  {
    id: 'samsung-datacenter-pm-sm',
    familyName: 'Samsung Datacenter PM863/PM883/PM893/SM863',
    vendor: 'samsung',
    controllerOrArch: 'Samsung Datacenter SATA Controller (MZ7LM/MZ7LH/PM8x3)',
    modelRegex: /\b(pm8[689]3[a-z0-9]*|sm8[68]3[a-z0-9]*|mz7(lm|lh|kh|km|wd)[a-z0-9-]*)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 100,
    attributeOverrides: {
      177: {
        name: 'Wear Leveling Count',
        nameKo: '웨어 레벨링 횟수 (삼성 DC)',
        descriptionKo: '엔터프라이즈 V-NAND 블록의 평균 P/E 사이클 및 정규화 수명 잔여 지표입니다.',
        decoder: 'integer',
        evaluateBy: 'VALUE'
      },
      179: {
        name: 'Used Reserved Block Count (Total)',
        nameKo: '총 사용 예비 블록 수 (삼성 DC)',
        descriptionKo: '불량 블록 대체를 위해 소비된 예비 NAND 블록 누적 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      180: {
        name: 'Unused Reserved Block Count (Total)',
        nameKo: '미사용 예비 블록 잔량 (삼성 DC)',
        descriptionKo: '여유 풀에 남아 있는 정상 예비 NAND 블록 총수입니다.',
        decoder: 'integer',
        evaluateBy: 'VALUE'
      },
      183: {
        name: 'Runtime Bad Block (Total)',
        nameKo: '런타임 불량 블록 총수 (삼성 DC)',
        descriptionKo: '드라이브 가동 중 새로 판정된 불량 NAND 블록 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      202: {
        name: 'Exception Mode Status',
        nameKo: '예외 보호 모드 상태 (삼성 PM/SM)',
        descriptionKo: '삼성 엔터프라이즈 SSD의 비정상 보호 모드(읽기 전용 전환 등) 플래그입니다. 0이 정상입니다.',
        decoder: 'bitfield_hex',
        defaultMode: 'raw_above',
        defaultWarning: 1,
        defaultCritical: 1,
        evaluateBy: 'RAW_VALUE'
      },
      235: {
        name: 'POR Recovery Count',
        nameKo: '전원 상실 복구(POR) 횟수',
        descriptionKo: 'PLP(전원 손실 보호) 커패시터 기반 정전 복구 수행 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Total LBAs Written',
        nameKo: '총 호스트 기록 섹터 (512B LBA)',
        descriptionKo: '512바이트 LBA 섹터 단위로 기록된 누적 호스트 데이터량입니다.',
        decoder: 'lba_512b',
        evaluateBy: 'RAW_VALUE'
      },
      243: {
        name: 'ECC Rate (Samsung Datacenter)',
        nameKo: 'NAND ECC 정정률 (삼성 DC)',
        descriptionKo: '삼성 엔터프라이즈 SSD의 실시간 LDPC/BCH 오류 정정 빈도 지표입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      251: {
        name: 'NAND Read Count (Samsung DC)',
        nameKo: 'NAND 물리 읽기 섹터 수 (삼성 DC)',
        descriptionKo: '읽기 재시도·백그라운드 스크럽을 포함해 실제 NAND에서 읽힌 누적 섹터 수입니다.',
        decoder: 'lba_512b',
        evaluateBy: 'RAW_VALUE'
      }
    },
    checkSmartDbRules: {
      5: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 10 },
      177: { evaluateBy: 'VALUE', warning: 25, critical: 10 },
      187: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 5 },
      202: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 1 }
    }
  },
  {
    id: 'samsung-consumer-sata-ssd',
    familyName: 'Samsung Consumer SATA SSD (830/840/850/860/870)',
    vendor: 'samsung',
    controllerOrArch: 'Samsung MCX/MEX/MGX/MJX/MKX SATA Controller',
    modelRegex: /\b(samsung\s+ssd\s+8[34567]0|mz-?7[567t][epq][a-z0-9]*)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 90,
    attributeOverrides: {
      177: {
        name: 'Wear Leveling Count',
        nameKo: '웨어 레벨링 횟수 (삼성 EVO/PRO)',
        descriptionKo: 'Raw 값은 평균 블록 소거 횟수이며, 정규화 점수(Current)가 100에서 1로 감소합니다.',
        decoder: 'integer',
        evaluateBy: 'VALUE'
      },
      190: {
        name: 'Airflow Temperature',
        nameKo: '드라이브 내부 온도 (삼성 SSD)',
        descriptionKo: '컨트롤러/NAND 주변 온도(°C)이며 상위 바이트에 최저/최고 온도가 기록될 수 있습니다.',
        decoder: 'temp_minmax',
        evaluateBy: 'RAW_VALUE'
      },
      195: {
        name: 'ECC Error Rate',
        nameKo: 'ECC 정정 오류율 (삼성 SSD)',
        descriptionKo: '플래시 읽기 중 ECC 엔진이 보정한 오류 발생률입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      235: {
        name: 'POR Recovery Count',
        nameKo: '비정상 전원 상실 복구 횟수',
        descriptionKo: '안전 종료 없이 전원이 꺼진 후 매핑 테이블을 복구한 누적 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Total LBAs Written',
        nameKo: '총 호스트 기록량 (512B LBA)',
        descriptionKo: '호스트에서 기록한 512B LBA 총 섹터 수입니다 (TBW 산출 기준).',
        decoder: 'lba_512b',
        evaluateBy: 'RAW_VALUE'
      }
    },
    checkSmartDbRules: {
      5: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 16 },
      177: { evaluateBy: 'VALUE', warning: 25, critical: 10 },
      187: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 10 },
      190: { evaluateBy: 'RAW_VALUE', warning: 55, critical: 65 }
    }
  },
  {
    id: 'samsung-spinpoint-hdd',
    familyName: 'Samsung SpinPoint HDD (F3/F4/M8)',
    vendor: 'samsung',
    controllerOrArch: 'Samsung SpinPoint Mechanical HDD',
    modelRegex: /\b(spinpoint|samsung\s+hd[12357]\d{2}[a-z]{2})\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 85,
    attributeOverrides: {
      11: {
        name: 'Calibration Retry Count',
        nameKo: '트랙 캘리브레이션 재시도 횟수',
        descriptionKo: '헤드 위치 재보정 시 첫 시도에 실패해 재시도한 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      200: {
        name: 'Multi-Zone Error Rate (Write Error Rate)',
        nameKo: '다중 영역 쓰기 오류율 (SpinPoint)',
        descriptionKo: '플래터 쓰기 동작 중 발생한 섹터 오류 누적입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'sandforce-sf2281-sata-ssd',
    familyName: 'SandForce SF-2xxx SATA SSD (Kingston SV300/KC300 · Intel 520/330)',
    vendor: 'kingston',
    controllerOrArch: 'LSI / SandForce SF-2281 Controller',
    modelRegex: /\b(sv300s[a-z0-9]*|sh103s[a-z0-9]*|skc300[a-z0-9]*|sedc\d+[a-z0-9]*|ssdsc2(bw|cw|ct|mh)[a-z0-9]*|sandforce|sf-?2\d{3}[a-z0-9]*)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 105,
    attributeOverrides: {
      9: {
        name: 'Power-On Hours (SandForce Packed)',
        nameKo: '총 사용 시간 (SandForce 48비트 패킹)',
        descriptionKo: '하위 32비트는 시간(Hours), 상위 16비트는 1시간 미만 밀리초/틱을 저장합니다.',
        decoder: 'hours_and_ms',
        evaluateBy: 'RAW_VALUE'
      },
      100: {
        name: 'Gigabytes Erased',
        nameKo: '총 소거된 플래시 용량 (GiB)',
        descriptionKo: 'SandForce 컨트롤러가 가비지 컬렉션·소거한 누적 용량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      170: {
        name: 'Reserve Block Count',
        nameKo: '예비 블록 잔량 (%)',
        descriptionKo: 'SandForce RAISE/예비 풀 잔여 비율입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      177: {
        name: 'Wear Range Delta',
        nameKo: '최대·최소 블록 마모 편차 (%)',
        descriptionKo: '가장 많이 쓴 블록과 적게 쓴 블록 간 소거 횟수 편차 비율입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      195: {
        name: 'ECC On-the-Fly Count',
        nameKo: '실시간 ECC 정정 횟수 (SandForce)',
        descriptionKo: '읽기/쓰기 파이프라인에서 실시간 정정된 ECC 블록 수입니다.',
        decoder: 'integer',
        evaluateBy: 'VALUE'
      },
      230: {
        name: 'Life Curve Status',
        nameKo: '수명 곡선 상태 지수',
        descriptionKo: '정격 쓰기 곡선 대비 드라이브 현재 소모 상태입니다.',
        decoder: 'integer',
        evaluateBy: 'VALUE'
      },
      231: {
        name: 'SSD Life Left',
        nameKo: 'SSD 잔여 수명 (%)',
        descriptionKo: 'SandForce 기준 잔여 내구도 백분율입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      233: {
        name: 'Lifetime Writes to Flash (GiB)',
        nameKo: '플래시 누적 기록량 (GiB · SandForce)',
        descriptionKo: '압축(DuraWrite) 적용 후 실제 NAND에 기록된 누적 GiB입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      234: {
        name: 'Lifetime Reads from Flash (GiB)',
        nameKo: '플래시 누적 읽기량 (GiB · SandForce)',
        descriptionKo: 'NAND 플래시에서 읽어낸 누적 GiB입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Lifetime Writes from Host (GiB)',
        nameKo: '호스트 누적 쓰기량 (GiB · SandForce)',
        descriptionKo: '호스트 OS가 전송한 쓰기 총량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Lifetime Reads from Host (GiB)',
        nameKo: '호스트 누적 읽기량 (GiB · SandForce)',
        descriptionKo: '호스트 OS가 요청한 읽기 총량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'kingston-phison-sata-ssd',
    familyName: 'Kingston / Phison SATA SSD (A400/UV400/KC400/DC500)',
    vendor: 'kingston',
    controllerOrArch: 'Phison PS3110-S10 / PS3111-S11 / PS3112-S12',
    modelRegex: /\b(sa400[a-z0-9]*|suv400[a-z0-9]*|skc400[a-z0-9]*|dc[45]00[a-z0-9]*|phison)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 100,
    attributeOverrides: {
      168: {
        name: 'SATA PHY Error Count',
        nameKo: 'SATA PHY 물리계층 오류 (Phison)',
        descriptionKo: 'SATA 링크 신호 불안정으로 발생한 물리 계층 오류 누적 횟수입니다.',
        decoder: 'integer',
        defaultWarning: 10,
        defaultCritical: 100,
        evaluateBy: 'RAW_VALUE'
      },
      170: {
        name: 'Bad Block Count (Early / Later)',
        nameKo: '초기·후기 불량 블록 수 (Phison)',
        descriptionKo: 'W0(초기 공장 불량), W1(사용 중 발생 불량) 등이 16비트 워드로 분리 기록됩니다.',
        decoder: 'u16_words',
        evaluateBy: 'RAW_VALUE'
      },
      173: {
        name: 'Erase Count (Max / Avg)',
        nameKo: '최대·평균 블록 소거 횟수 (Phison)',
        descriptionKo: '16비트 워드별로 최대/평균 소거 사이클이 패킹됩니다.',
        decoder: 'u16_words',
        evaluateBy: 'RAW_VALUE'
      },
      218: {
        name: 'CRC Error Count',
        nameKo: 'SATA CRC 전송 오류 (Phison)',
        descriptionKo: '호스트 인터페이스 케이블/포트 CRC 오류 누적입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      231: {
        name: 'SSD Life Left',
        nameKo: 'SSD 잔여 수명 (%)',
        descriptionKo: '현재 남은 플래시 수명 백분율(100→0)입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      241: {
        name: 'Lifetime Writes from Host (GiB)',
        nameKo: '총 호스트 쓰기량 (GiB · Phison)',
        descriptionKo: '호스트 쓰기 누적량(GiB 단위)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'smi-silicon-motion-sata-ssd',
    familyName: 'Silicon Motion SMI SATA SSD (Crucial BX500 / Kingston KC600·UV500 / ADATA SU800)',
    vendor: 'generic',
    controllerOrArch: 'Silicon Motion SM2258 / SM2259 / SM2246',
    modelRegex: /\b(ct\d+bx500ssd1|skc600[a-z0-9]*|suv500[a-z0-9]*|su[68]00[a-z0-9]*|sm225[89][a-z]*|silicon\s*motion)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 100,
    attributeOverrides: {
      148: {
        name: 'Total SLC Erase Count',
        nameKo: '총 SLC 캐시 소거 횟수 (SMI)',
        descriptionKo: '동적 SLC 쓰기 캐시 풀의 누적 소거 사이클 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      149: {
        name: 'Max SLC Erase Count',
        nameKo: '최대 SLC 블록 소거 횟수 (SMI)',
        descriptionKo: 'SLC 캐시 영역 중 가장 많이 소거된 블록의 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      150: {
        name: 'Min SLC Erase Count',
        nameKo: '최소 SLC 블록 소거 횟수 (SMI)',
        descriptionKo: 'SLC 캐시 영역 중 가장 적게 소거된 블록의 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      151: {
        name: 'Average SLC Erase Count',
        nameKo: '평균 SLC 블록 소거 횟수 (SMI)',
        descriptionKo: 'SLC 캐시 풀의 평균 P/E 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      159: {
        name: 'DRAM 1-Bit Error Count',
        nameKo: 'DRAM 1비트 ECC 정정 횟수 (SMI)',
        descriptionKo: '컨트롤러 외부/내부 DRAM 캐시에서 ECC로 정정된 1비트 오류 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      160: {
        name: 'Uncorrectable Sectors Count',
        nameKo: '복구 불가 섹터 수 (SMI)',
        descriptionKo: '읽기/쓰기 시 LDPC/ECC로 복구 실패한 누적 섹터 수입니다.',
        decoder: 'integer',
        defaultMode: 'raw_above',
        defaultWarning: 1,
        defaultCritical: 8,
        evaluateBy: 'RAW_VALUE'
      },
      161: {
        name: 'Valid Spare Block Count',
        nameKo: '유효 예비 블록 수 (SMI)',
        descriptionKo: '불량 대체용으로 사용 가능한 잔여 예비 NAND 블록 수입니다.',
        decoder: 'integer',
        evaluateBy: 'VALUE'
      },
      163: {
        name: 'Initial Invalid Block Count',
        nameKo: '초기 공장 불량 블록 수 (SMI)',
        descriptionKo: 'NAND 출하 당시 마킹되어 있던 초기 배드 블록 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      164: {
        name: 'Total TLC Erase Count',
        nameKo: '총 TLC 블록 소거 횟수 (SMI)',
        descriptionKo: '메인 TLC/QLC NAND 풀의 전체 누적 소거 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      165: {
        name: 'Max TLC Erase Count',
        nameKo: '최대 TLC 블록 소거 횟수 (SMI)',
        descriptionKo: '메인 TLC 블록 중 최대 소거 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      166: {
        name: 'Min TLC Erase Count',
        nameKo: '최소 TLC 블록 소거 횟수 (SMI)',
        descriptionKo: '메인 TLC 블록 중 최소 소거 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      167: {
        name: 'Average TLC Erase Count',
        nameKo: '평균 TLC 블록 소거 횟수 (SMI)',
        descriptionKo: '메인 TLC 블록의 평균 P/E 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      169: {
        name: 'Remaining Lifetime Percentage',
        nameKo: '잔여 수명 비율 (%) (SMI)',
        descriptionKo: 'Silicon Motion 컨트롤러 기준 정격 수명 잔여 백분율입니다.',
        decoder: 'percent_left',
        defaultMode: 'normalized_below',
        defaultWarning: 20,
        defaultCritical: 10,
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Total LBAs Written',
        nameKo: '총 호스트 기록 섹터 (512B LBA)',
        descriptionKo: '512바이트 섹터 단위로 기록된 누적 호스트 데이터량입니다.',
        decoder: 'lba_512b',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Total LBAs Read',
        nameKo: '총 호스트 읽기 섹터 (512B LBA)',
        descriptionKo: '512바이트 섹터 단위로 읽힌 누적 호스트 데이터량입니다.',
        decoder: 'lba_512b',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'crucial-micron-mx-enterprise',
    familyName: 'Crucial MX / Micron Enterprise SATA SSD (MX500/M500/5100/5300/5400)',
    vendor: 'crucial',
    controllerOrArch: 'Marvell / Micron Custom Firmware (MX / M5xx / 5x00)',
    modelRegex: /\b(ct\d+(mx|m5)\d+[a-z0-9]*|crucial[_\s-]m[x456]\d+|mtfd[a-z0-9]+|micron[_\s-]*(5[1234]00|p400|m5\d{2}|m600))\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 95,
    attributeOverrides: {
      173: {
        name: 'Average Block-Erase Count',
        nameKo: '평균 블록 소거 횟수 (Crucial/Micron)',
        descriptionKo: 'NAND 전체 블록의 평균 P/E 사이클 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      180: {
        name: 'Unused Reserve NAND Blocks',
        nameKo: '미사용 예비 NAND 블록 수',
        descriptionKo: '남아 있는 예비 NAND 블록 개수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      183: {
        name: 'SATA Interface Downshift',
        nameKo: 'SATA 인터페이스 링크 강등 횟수',
        descriptionKo: '링크 신호 이상으로 SATA 전송 속도가 6Gbps에서 3Gbps 등으로 강등된 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      202: {
        name: 'Percent Lifetime Remaining',
        nameKo: 'SSD 잔여 수명 비율 (%) (Crucial/Micron)',
        descriptionKo: 'Micron TN-FD-05 규격 기준 정격 수명 소모율(Current는 100→0 잔여치, Raw는 0→100 소모%)입니다.',
        decoder: 'percent_left',
        defaultMode: 'normalized_below',
        defaultWarning: 20,
        defaultCritical: 10,
        evaluateBy: 'VALUE'
      },
      206: {
        name: 'Write Error Rate',
        nameKo: 'NAND 쓰기 오류율 (Micron)',
        descriptionKo: '쓰기 오류를 스케일링 계수로 나눈 값입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      210: {
        name: 'Successful RAIN Recovery Count',
        nameKo: 'RAIN 패리티 복구 성공 횟수',
        descriptionKo: '내부 RAIN(Redundant Array of Independent NAND) 패리티로 손실 페이지를 복구한 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      246: {
        name: 'Cumulative Host Sectors Written',
        nameKo: '누적 호스트 기록 섹터 (512B LBA)',
        descriptionKo: '호스트 명령으로 기록된 총 512B 섹터 수입니다.',
        decoder: 'lba_512b',
        evaluateBy: 'RAW_VALUE'
      }
    },
    checkSmartDbRules: {
      5: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 16 },
      202: { evaluateBy: 'VALUE', warning: 20, critical: 10 },
      197: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 5 }
    }
  },
  {
    id: 'intel-solidigm-sata-ssd',
    familyName: 'Intel / Solidigm SATA SSD (S3500/S3700/S4510/S4610/530/545s/D3)',
    vendor: 'solidigm',
    controllerOrArch: 'Intel / Solidigm PC29AS / Silicon Motion SATA',
    modelRegex: /\b(intel\s+ssd|ssdsc2(bb|bx|kb|kg|kw|ba|bg)[a-z0-9]*|ssdsa2[a-z0-9]*|d3-s4[56]10)\b/i,
    referenceSource: 'check_smartdb.json',
    priority: 95,
    attributeOverrides: {
      170: {
        name: 'Available Reserved Space',
        nameKo: '가용 예비 공간 (%) (Intel/Solidigm)',
        descriptionKo: '대체용 예비 블록의 잔여 백분율입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      175: {
        name: 'Power Loss Protection Failure',
        nameKo: '전원 손실 보호(PLI) 커패시터 자가진단',
        descriptionKo: '0이면 정상이며, 1 이상 시 정전 보호 홀드업 커패시터 고장을 의미합니다.',
        decoder: 'integer',
        defaultMode: 'raw_above',
        defaultWarning: 1,
        defaultCritical: 1,
        evaluateBy: 'RAW_VALUE'
      },
      225: {
        name: 'Host Writes (32MiB Units)',
        nameKo: '총 호스트 쓰기량 (32MiB 단위)',
        descriptionKo: '호스트 기록 누적량을 32MiB 블록 단위로 카운트합니다.',
        decoder: 'units_32mib',
        evaluateBy: 'RAW_VALUE'
      },
      232: {
        name: 'Available Reserved Space',
        nameKo: '가용 예비 공간 (%)',
        descriptionKo: '잔여 예비 풀 백분율(100→0)입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      233: {
        name: 'Media Wearout Indicator',
        nameKo: '미디어 마모 지표 (%) (Intel/Solidigm)',
        descriptionKo: 'NAND 정격 P/E 수명 대비 잔여율(100에서 시작해 1로 감소)입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      234: {
        name: 'Thermal Throttle Status',
        nameKo: '열 스로틀링 상태 비트필드 (Intel)',
        descriptionKo: '하위 바이트는 누적 스로틀링 횟수, 상위 바이트는 현재 활성 상태를 나타냅니다.',
        decoder: 'bitfield_hex',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Total LBAs Written (32MiB Units)',
        nameKo: '총 호스트 쓰기량 (32MiB 단위)',
        descriptionKo: '32MiB 블록 단위로 기록된 호스트 쓰기량입니다.',
        decoder: 'units_32mib',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Total LBAs Read (32MiB Units)',
        nameKo: '총 호스트 읽기량 (32MiB 단위)',
        descriptionKo: '32MiB 블록 단위로 읽힌 호스트 읽기량입니다.',
        decoder: 'units_32mib',
        evaluateBy: 'RAW_VALUE'
      },
      243: {
        name: 'NAND Writes (32MiB Units)',
        nameKo: 'NAND 실제 기록량 (32MiB 단위)',
        descriptionKo: '쓰기 증폭(WAF)이 반영된 실제 NAND 쓰기 총량(32MiB 단위)입니다.',
        decoder: 'units_32mib',
        evaluateBy: 'RAW_VALUE'
      }
    },
    checkSmartDbRules: {
      232: { evaluateBy: 'VALUE', warning: 20, critical: 10 },
      233: { evaluateBy: 'VALUE', warning: 20, critical: 10 },
      175: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 1 }
    }
  },
  {
    id: 'toshiba-kioxia-enterprise-hk-ssd',
    familyName: 'Toshiba / Kioxia Enterprise & Client SATA SSD (HK4R/HK4E/PX04/THNSN)',
    vendor: 'toshiba',
    controllerOrArch: 'Toshiba / Kioxia Enterprise SATA FTL',
    modelRegex: /\b(toshiba\s+(hk[46][re]|px0[45])|thnsn[a-z0-9]*|hk[46][re][a-z0-9]*|px0[45][a-z0-9]*)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 105,
    attributeOverrides: {
      167: {
        name: 'SSD Protect Mode',
        nameKo: 'SSD 보호 모드 플래그 (도시바 HK4)',
        descriptionKo: '예비 블록 소진 또는 치명적 오류로 읽기 전용 보호 모드 진입 여부를 표시합니다.',
        decoder: 'integer',
        defaultMode: 'raw_above',
        defaultWarning: 1,
        defaultCritical: 1,
        evaluateBy: 'RAW_VALUE'
      },
      168: {
        name: 'SATA PHY Error Count',
        nameKo: 'SATA PHY 오류 횟수 (도시바 HK4)',
        descriptionKo: '물리 계층 링크 전송 오류 누적 횟수입니다.',
        decoder: 'integer',
        defaultWarning: 10,
        defaultCritical: 100,
        evaluateBy: 'RAW_VALUE'
      },
      169: {
        name: 'Bad Block Count',
        nameKo: '전체 불량 블록 수 (도시바 HK4)',
        descriptionKo: '초기 및 운용 중 판정된 불량 NAND 블록 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      173: {
        name: 'Erase Count',
        nameKo: '블록 소거 횟수 (도시바 HK4)',
        descriptionKo: '플래시 블록 소거 통계입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Total 32MiBs Written',
        nameKo: '총 호스트 쓰기량 (32MiB 단위 · HK4)',
        descriptionKo: 'drivedb.h 패치 반영: 도시바 HK4/엔터프라이즈 모델은 241번 속성을 32MiB 블록 단위로 기록합니다.',
        decoder: 'units_32mib',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Total 32MiBs Read',
        nameKo: '총 호스트 읽기량 (32MiB 단위 · HK4)',
        descriptionKo: 'drivedb.h 패치 반영: 도시바 HK4/엔터프라이즈 모델은 242번 속성을 32MiB 블록 단위로 기록합니다.',
        decoder: 'units_32mib',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'sk-hynix-sata-ssd',
    familyName: 'SK hynix SATA SSD (SC300/SC308/SC311/SL308/Gold S31/HFS)',
    vendor: 'sk_hynix',
    controllerOrArch: 'SK hynix / LAMD SATA SSD Controller',
    modelRegex: /\b(hfs\d+[a-z0-9]*|sc[234]\d{2}[a-z0-9]*|sh9\d{2}[a-z0-9]*|sl3\d{2}[a-z0-9]*|gold\s*s31)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 95,
    attributeOverrides: {
      100: {
        name: 'Total Erase Count',
        nameKo: '총 블록 소거 횟수 (SK하이닉스)',
        descriptionKo: '전체 NAND 블록의 누적 소거 사이클 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      168: {
        name: 'Minimum Erase Count',
        nameKo: '최소 블록 소거 횟수 (SK하이닉스)',
        descriptionKo: '가장 적게 소거된 블록의 P/E 사이클 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      169: {
        name: 'Maximum Erase Count',
        nameKo: '최대 블록 소거 횟수 (SK하이닉스)',
        descriptionKo: '가장 많이 소거된 블록의 P/E 사이클 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      175: {
        name: 'Program Fail Count (Worst Die)',
        nameKo: '최악 다이 프로그램 실패 횟수 (SK하이닉스)',
        descriptionKo: '개별 NAND 다이 중 최다 쓰기 실패 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      176: {
        name: 'Erase Fail Count (Worst Die)',
        nameKo: '최악 다이 소거 실패 횟수 (SK하이닉스)',
        descriptionKo: '개별 NAND 다이 중 최다 소거 실패 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      212: {
        name: 'PHY Error Count',
        nameKo: 'SATA PHY 오류 횟수 (SK하이닉스)',
        descriptionKo: 'SATA 물리계층 링크 오류 누적 수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      231: {
        name: 'SSD Life Left',
        nameKo: 'SSD 잔여 수명 (%) (SK하이닉스)',
        descriptionKo: '설계 내구도 대비 잔여 수명 백분율입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      234: {
        name: 'Lifetime NAND Program (GiB)',
        nameKo: 'NAND 누적 기록량 (GiB · SK하이닉스)',
        descriptionKo: '실제 플래시 메모리에 기록된 총 용량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Lifetime Writes from Host (GiB)',
        nameKo: '호스트 누적 쓰기량 (GiB · SK하이닉스)',
        descriptionKo: '호스트가 기록한 누적 용량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Lifetime Reads from Host (GiB)',
        nameKo: '호스트 누적 읽기량 (GiB · SK하이닉스)',
        descriptionKo: '호스트가 읽은 누적 용량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      250: {
        name: 'Read Retry Count',
        nameKo: '읽기 오류 재시도 횟수 (SK하이닉스)',
        descriptionKo: '소프트 읽기 재시도 수행 누적 횟수입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'seagate-mechanical-hdd',
    familyName: 'Seagate Enterprise / NAS / Desktop HDD (Barracuda/IronWolf/Exos/SkyHawk)',
    vendor: 'seagate',
    controllerOrArch: 'Seagate Mechanical / Helium Platter Firmware',
    modelRegex: /\b(st\d{3,5}[a-z0-9]*|barracuda(?!\s*(ssd|120))|ironwolf(?!\s*(110|125))|exos|skyhawk)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 90,
    attributeOverrides: {
      1: {
        name: 'Raw Read Error Rate (Seagate 48-bit)',
        nameKo: '원시 읽기 오류율 (씨게이트 48비트)',
        descriptionKo: '상위 16비트 오류 횟수와 하위 32비트 읽기 섹터가 패킹되어 있습니다. 정규화 점수(Current)로 판단하세요.',
        decoder: 'seagate_48bit',
        evaluateBy: 'VALUE'
      },
      7: {
        name: 'Seek Error Rate (Seagate 48-bit)',
        nameKo: '헤드 탐색 오류율 (씨게이트 48비트)',
        descriptionKo: '상위 16비트 탐색 오류와 하위 32비트 총 탐색 횟수가 결합된 48비트 값입니다.',
        decoder: 'seagate_48bit',
        evaluateBy: 'VALUE'
      },
      18: {
        name: 'Head Health (Seagate IronWolf/Exos)',
        nameKo: '자기 헤드 건강도 (씨게이트 IHM)',
        descriptionKo: 'IronWolf/Exos 계열 드라이브의 헤드 비행 및 판독 마진 건강 지표입니다.',
        decoder: 'integer',
        defaultMode: 'normalized_below',
        defaultWarning: 50,
        defaultCritical: 30,
        evaluateBy: 'VALUE'
      },
      22: {
        name: 'Current Helium Level',
        nameKo: '헬륨 밀봉 잔량 (%) (씨게이트 Exos/IronWolf)',
        descriptionKo: '대용량 헬륨 충전 드라이브의 내부 헬륨 잔존 비율(%)입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      188: {
        name: 'Command Timeout',
        nameKo: '명령 응답 시간 초과 (16비트 분할)',
        descriptionKo: 'W0(총 타임아웃), W1(>5초), W2(>7.5초)가 16비트 워드별로 저장됩니다.',
        decoder: 'u16_words',
        evaluateBy: 'RAW_VALUE'
      },
      195: {
        name: 'Hardware ECC Recovered (Seagate 48-bit)',
        nameKo: '하드웨어 ECC 복구율 (씨게이트 48비트)',
        descriptionKo: '48비트 복합 ECC 연산 카운터입니다. 큰 수치는 정상 동작이며 정규화 점수 하락 여부만 확인하세요.',
        decoder: 'seagate_48bit',
        evaluateBy: 'VALUE'
      },
      240: {
        name: 'Head Flying Hours',
        nameKo: '헤드 비행 누적 시간',
        descriptionKo: '하위 32비트는 시간, 상위 16비트는 1시간 미만 틱이 저장됩니다.',
        decoder: 'hours_and_ms',
        evaluateBy: 'RAW_VALUE'
      }
    },
    checkSmartDbRules: {
      1: { evaluateBy: 'VALUE', warning: 55, critical: 35 },
      5: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 16 },
      7: { evaluateBy: 'VALUE', warning: 55, critical: 35 },
      187: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 10 },
      197: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 8 },
      198: { evaluateBy: 'RAW_VALUE', warning: 1, critical: 5 }
    }
  },
  {
    id: 'seagate-sata-ssd',
    familyName: 'Seagate SATA SSD (BarraCuda ZA / IronWolf 110·125 / FireCuda 120)',
    vendor: 'seagate',
    controllerOrArch: 'Seagate / Phison SATA SSD Controller',
    modelRegex: /\b(za\d+[a-z0-9]+|ironwolf\s+1[12]5|barracuda\s*(120|ssd)|firecuda\s*120)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 96,
    attributeOverrides: {
      100: {
        name: 'Flash Gigabytes Erased',
        nameKo: '소거된 플래시 용량 (GiB · 씨게이트 SSD)',
        descriptionKo: '플래시에서 소거된 누적 데이터량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      231: {
        name: 'SSD Life Left',
        nameKo: 'SSD 잔여 수명 (%)',
        descriptionKo: '씨게이트 SSD 정격 쓰기 수명 대비 잔여율입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      241: {
        name: 'Lifetime Writes from Host (GiB)',
        nameKo: '호스트 누적 쓰기량 (GiB · 씨게이트 SSD)',
        descriptionKo: '호스트에서 기록한 누적 데이터량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Lifetime Reads from Host (GiB)',
        nameKo: '호스트 누적 읽기량 (GiB · 씨게이트 SSD)',
        descriptionKo: '호스트에서 읽은 누적 데이터량(GiB)입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      }
    }
  },
  {
    id: 'wd-sandisk-sata-ssd',
    familyName: 'WD / SanDisk SATA SSD (WD Blue 3D/SA510 · WD Red SA500 · SanDisk Ultra/Plus)',
    vendor: 'wd',
    controllerOrArch: 'WD / SanDisk In-House & Marvell SATA FTL',
    modelRegex: /\b(wds\d+[a-z0-9]*|wd\s+(blue|red|green)\s*(3d|sa5[01]0|ssd)|sdss(da|dh3|dxps|d3n|d2p)[a-z0-9]*)\b/i,
    referenceSource: 'smartmontools/drivedb.h',
    priority: 95,
    attributeOverrides: {
      166: {
        name: 'Minimum P/E Cycles',
        nameKo: '최소 P/E 사이클 (WD/샌디스크)',
        descriptionKo: 'NAND 블록 중 가장 적게 소거된 블록의 P/E 사이클입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      168: {
        name: 'Maximum P/E Cycles',
        nameKo: '최대 P/E 사이클 (WD/샌디스크)',
        descriptionKo: 'NAND 블록 중 가장 많이 소거된 블록의 P/E 사이클입니다.',
        decoder: 'integer',
        evaluateBy: 'RAW_VALUE'
      },
      170: {
        name: 'Grown Bad Block Count',
        nameKo: '후천적 불량 블록 수 (WD/샌디스크)',
        descriptionKo: '출하 후 사용 중 추가로 발생한 배드 블록 수입니다.',
        decoder: 'integer',
        defaultWarning: 5,
        defaultCritical: 32,
        evaluateBy: 'RAW_VALUE'
      },
      230: {
        name: 'Media Wearout Indicator',
        nameKo: '미디어 마모 지표 (%) (WD/샌디스크)',
        descriptionKo: 'SSD 정격 수명 소모 상태를 나타냅니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      232: {
        name: 'Available Reserve Space',
        nameKo: '가용 예비 블록 비율 (%)',
        descriptionKo: '남아 있는 예비 공간 비율(%)입니다.',
        decoder: 'percent_left',
        evaluateBy: 'VALUE'
      },
      233: {
        name: 'NAND GB Written',
        nameKo: 'NAND 실제 기록량 (GiB · WD/샌디스크)',
        descriptionKo: '쓰기 증폭을 포함해 실제 NAND 플래시에 기록된 GiB입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      241: {
        name: 'Total Host GB Written',
        nameKo: '호스트 누적 쓰기량 (GiB · WD/샌디스크)',
        descriptionKo: '호스트에서 기록된 누적 GiB입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      242: {
        name: 'Total Host GB Read',
        nameKo: '호스트 누적 읽기량 (GiB · WD/샌디스크)',
        descriptionKo: '호스트에서 읽은 누적 GiB입니다.',
        decoder: 'gib_units',
        evaluateBy: 'RAW_VALUE'
      },
      244: {
        name: 'Thermal Throttle Status',
        nameKo: '열 스로틀링 상태 비트플래그 (WD)',
        descriptionKo: '과열로 인한 속도 제한 발동 여부 및 누적 횟수입니다.',
        decoder: 'bitfield_hex',
        evaluateBy: 'RAW_VALUE'
      }
    }
  }
];

/**
 * Evaluate which `drivedb.h` / `check_smartdb.json` drive-family rule matches the given drive.
 */
export function matchSmartDriveRule(drive?: DiskDrive | null): SmartDriveRuleDefinition | undefined {
  if (!drive) return undefined;
  const modelSurface = `${drive.model || ''} ${drive.name || ''} ${drive.hardwareSpecs?.modelNumber || ''}`.trim();
  const firmwareSurface = `${drive.firmware || ''} ${drive.hardwareSpecs?.firmwareRevision || ''}`.trim();
  if (!modelSurface) return undefined;

  let bestMatch: SmartDriveRuleDefinition | undefined;
  for (const rule of SMART_DRIVE_FAMILY_RULES) {
    if (!rule.modelRegex.test(modelSurface)) continue;
    if (rule.firmwareRegex && !rule.firmwareRegex.test(firmwareSurface)) continue;
    if (!bestMatch || rule.priority > bestMatch.priority) {
      bestMatch = rule;
    }
  }
  return bestMatch;
}
