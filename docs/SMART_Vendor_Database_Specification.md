# S.M.A.R.T. 표준·제조사별 속성 데이터베이스 & 모델 정규식 매칭 명세서

- **문서 버전**: v4.7.0
- **관련 코드 모듈**:
  - `src/utils/smartDriveDatabase.ts` (모델/펌웨어 정규식 규칙 및 컨트롤러 계열 매핑)
  - `src/utils/smartAttributeCatalog.ts` (표준·벤더 속성 사전, 48비트 Raw 디코더, 사용자 별칭, 진단 JSON 번들 생성기)
  - `src/utils/vendorDiagnostics.ts` (`detectVendor` 제조사·SKU 휴리스틱 판별기)
  - `src/utils/smartThresholds.ts` (S.M.A.R.T. 임계치 카탈로그 및 온도 하위 바이트 추출 파서)
  - `src/native/DiskSentinelEngine.cpp`, `src/native/rust/src/lib.rs` (네이티브 커널 75+ ID 기본 룩업 테이블)

---

## 1. 개요 및 참고 공개 데이터베이스

동일한 ATA S.M.A.R.T. 속성 ID(예: `0xB1`, `0xE7`, `0xE9`, `0xF1`)라도 **제조사·컨트롤러·제품군(소비자용 vs 데이터센터용)** 에 따라 의미, 단위(`512B LBA` vs `GiB` vs `32MiB`), 48비트 패킹 구조, 그리고 평가 기준(`VALUE` 정규화 점수 vs `RAW_VALUE` 원시 카운터)이 크게 다릅니다.

Disk Bad Sector Scanner는 기존의 단일 벤더 매핑(`Vendor Specific Attribute` 해소)에서 한 단계 더 나아가, 아래 공개 S.M.A.R.T. 데이터베이스 및 벤더 기술 문서의 규칙 패턴을 통합·구조화했습니다.

| 참고 공개 자료 | 반영된 핵심 설계 요소 |
| :--- | :--- |
| **`smartmontools/drivedb.h`** (`builtin_knowndrives`) | 모델명/펌웨어 정규식(`modelRegex`, `firmwareRegex`), 컨트롤러 계열 분기(SandForce / Phison / SMI / Samsung DC / Toshiba HK4R 등), `-v` 단위·이름 재정의 |
| **Thomas-Krenn `check_smartdb.json`** | 속성별 평가 기준 메타데이터(`evaluateBy`: `VALUE` vs `RAW_VALUE`), 주의/위험 기본 임계치 힌트 |
| **CrystalDiskInfo (`AtaSmart.cpp`)** | Seagate 48비트 복합 카운터 해석, 모델 프리픽스 기반 제조사/SSD/HDD 구분 |
| **제조사 공식 문서** | Samsung SSD App Note, Micron `TN-FD-05`, Kingston Phison/SMI/SandForce 가이드, Intel/Solidigm·SK hynix·Toshiba/Kioxia 명세 |

---

## 2. 속성 해석 우선순위 (Resolution Precedence)

`resolveSmartAttributeInfo(attr, drive, userAliases)`는 다음 우선순위로 각 S.M.A.R.T. 속성을 해석합니다.

1. **사용자 지정 별칭 (`user_custom`)**: 사용자가 대시보드에서 직접 지정한 속성명·메모 (`vendor` 전용 범위 → `global` 전체 범위 순으로 우선).
2. **모델/펌웨어 정규식 규칙 (`model_rule` → `vendor_specific`)**: `matchSmartDriveRule(drive)`가 `SMART_DRIVE_FAMILY_RULES` 중 최고 우선순위(`priority`) 규칙에 매칭되면 해당 규칙의 `attributeOverrides[id]` 및 `checkSmartDbRules[id]` 적용.
3. **제조사 기본 오버라이드 (`vendor_specific`)**: `EXTENDED_SMART_DEFINITIONS` 내 `vendorOverrides[vendorKey]` 적용 (`detectVendor(drive)` 기반).
4. **확장 표준 ATA/SSD DB (`standard_ata`)**: 75종 이상의 표준 및 범용 SSD/HDD 속성 정의 적용.
5. **커널 보고 명칭 (`standard_ata` / Kernel Reported)**: C++/Rust/OS 커널이 의미 있는 문자열을 이미 반환한 경우 보존.
6. **미확인 제조사 특화 속성 (`unknown_vendor`)**: 위 모든 계층에 해당하지 않으면 `Vendor Specific Attribute (0xXX)`로 표시하고, 48비트 바이트 패턴 추정 힌트(`unknownHints`)와 진단 JSON 내보내기 대상으로 분류.

---

## 3. 모델 정규식 규칙 카탈로그 (`SMART_DRIVE_FAMILY_RULES`)

모든 정규식은 중첩 수량자(nested quantifier)를 배제하여 **ReDoS-Safe** 형태로 작성되었습니다.

| 규칙 ID | 대상 제품군 / 컨트롤러 | 모델 정규식 패턴 요약 (`modelRegex`) | 주요 재정의 ID 및 단위/특성 |
| :--- | :--- | :--- | :--- |
| `samsung-datacenter-pm-sm` | Samsung Datacenter (`PM863/PM883/PM893/SM863`, `MZ7LM/MZ7LH`) | `\b(pm8[689]3...\|sm8[68]3...\|mz7(lm\|lh\|kh\|km\|wd)...)\b` | `177` Wear(`VALUE`), `202` Exception Mode Status, `241` LBA(`512B`), `243` ECC Rate, `251` NAND Read Count |
| `samsung-consumer-sata-ssd` | Samsung Consumer (`830/840/850/860/870 EVO/PRO/QVO`, `MZ-7...`) | `\b(samsung\s+ssd\s+8[34567]0\|mz-?7[567t][epq]...)\b` | `177` Wear(`VALUE`), `190` 온도(`temp_minmax`), `195` ECC Error Rate, `235` POR Recovery, `241` LBA(`512B`) |
| `samsung-spinpoint-hdd` | Samsung SpinPoint HDD (`HD502/HD103/HD204`) | `\b(spinpoint\|samsung\s+hd[12357]\d{2}[a-z]{2})\b` | `11` Calibration Retry, `200` Multi-Zone Error Rate |
| `sandforce-sf2281-sata-ssd` | LSI/SandForce SF-2281 (Kingston `SV300/KC300`, Intel `520/330`) | `\b(sv300s...\|sh103s...\|skc300...\|sedc...\|ssdsc2(bw\|cw\|ct\|mh)...)\b` | `9` POH(`hours_and_ms`), `100` GiB Erased, `170` Reserve(`VALUE`), `177` Wear Delta, `233/234/241/242` (`gib_units`) |
| `kingston-phison-sata-ssd` | Kingston / Phison S10·S11·S12 (`A400/SA400/UV400/KC400/DC500`) | `\b(sa400...\|suv400...\|skc400...\|dc[45]00...\|phison)\b` | `168` SATA PHY Error, `170` Bad Block(`u16_words`), `173` Erase(`u16_words`), `218` CRC, `231` Life Left(`VALUE`), `241` Host Writes(`gib_units`) |
| `smi-silicon-motion-sata-ssd` | Silicon Motion SM2258/SM2259 (Crucial `BX500`, Kingston `KC600/UV500`, ADATA `SU800`) | `\b(ct\d+bx500ssd1\|skc600...\|suv500...\|su[68]00\|sm225[89]...)\b` | `148~151` SLC Erase, `159` DRAM 1-Bit ECC, `160` Uncorrectable, `161` Valid Spare, `163` Initial Invalid, `164~167` TLC Erase, `169` Remaining Life(`%`), `241/242` LBA(`512B`) |
| `crucial-micron-mx-enterprise` | Crucial MX / Micron Enterprise (`MX500/M500/5100/5300/5400/MTFD`) | `\b(ct\d+(mx\|m5)\d+...\|mtfd...\|micron...(5[1234]00\|p400))\b` | `173` Avg Erase, `180` Reserve Blocks, `183` SATA Downshift, `202` Lifetime(`VALUE`), `206` Write Error Rate, `210` RAIN Recovery, `246` Host Sectors(`512B`) |
| `intel-solidigm-sata-ssd` | Intel / Solidigm (`DC S3500/S3700/S4510/S4610`, `530/545s`, `D3-S4510`) | `\b(intel\s+ssd\|ssdsc2(bb\|bx\|kb\|kg\|kw)...\|ssdsa2...\|d3-s4[56]10)\b` | `170/232` Reserved(`VALUE`), `175` PLP Failure, `225/241/242/243` (`units_32mib`), `233` Wearout(`VALUE`), `234` Thermal Throttle(`bitfield_hex`) |
| `toshiba-kioxia-enterprise-hk-ssd` | Toshiba / Kioxia Enterprise (`HK4R/HK4E/HK6R/PX04/THNSN`) | `\b(toshiba\s+(hk[46][re]\|px0[45])\|thnsn...\|hk[46][re]...)\b` | **`drivedb.h` 패치 반영**: `167` Protect Mode, `168` PHY Error, `169` Bad Block, `173` Erase, `241/242` **`Total 32MiBs Written/Read`** (`units_32mib`) |
| `sk-hynix-sata-ssd` | SK hynix SATA SSD (`SC300/SC308/SC311/SL308/Gold S31/HFS`) | `\b(hfs\d+...\|sc[234]\d{2}...\|sh9\d{2}...\|sl3\d{2}...\|gold\s*s31)\b` | `100` Total Erase, `168/169` Min/Max Erase, `175/176` Worst Die Fail, `212` PHY Error, `231` Life Left(`VALUE`), `234/241/242` (`gib_units`), `250` Read Retry |
| `seagate-mechanical-hdd` | Seagate Enterprise / NAS / Desktop HDD (`ST...`, `Exos`, `IronWolf`, `Barracuda`, `SkyHawk`) | `\b(st\d{3,5}...\|barracuda(?!\s*(ssd\|120))\|ironwolf(?!\s*(110\|125))\|exos\|skyhawk)\b` | `1/7/195` (`seagate_48bit`, `VALUE`), `18` Head Health, `22` Helium, `188` Cmd Timeout(`u16_words`), `240` Head Flying Hours(`hours_and_ms`) |
| `seagate-sata-ssd` | Seagate SATA SSD (`ZA...`, `IronWolf 110/125`, `FireCuda 120`) | `\b(za\d+...\|ironwolf\s+1[12]5\|barracuda\s*(120\|ssd)\|firecuda\s*120)\b` | `100` Flash Erased(`gib_units`), `231` Life Left(`VALUE`), `241/242` (`gib_units`) |
| `wd-sandisk-sata-ssd` | WD / SanDisk SATA SSD (`WDS...`, `WD Blue 3D/SA510`, `WD Red SA500`, `SDSS...`) | `\b(wds\d+...\|wd\s+(blue\|red\|green)\s*(3d\|sa5[01]0\|ssd)\|sdss...)\b` | `166/168` Min/Max P/E, `170` Grown Bad Block, `230` Wearout(`VALUE`), `232` Reserve(`VALUE`), `233/241/242` (`gib_units`), `244` Thermal Throttle(`bitfield_hex`) |

---

## 4. `check_smartdb.json` 평가 기준 (`VALUE` vs `RAW_VALUE`) 및 오탐 방지

* **`VALUE` 기준 (`evaluateBy: 'VALUE'`)**:
  * Seagate HDD의 `0x01`(Raw Read Error Rate), `0x07`(Seek Error Rate), `0xC3`(Hardware ECC)은 Raw 값이 48비트로 매우 크게 표시되므로 `Current`(정규화 점수) 하락으로만 평가합니다.
  * SSD의 잔여 수명 지표(`0xB1`/`0xCA`/`0xE7`/`0xE8`/`0xE9`) 역시 `100 → 0`으로 감소하는 `Current` 기준으로 평가하며, 임계치 경보 추천(`normalized_below`)에 연동됩니다.
* **`RAW_VALUE` 기준 (`evaluateBy: 'RAW_VALUE'`)**:
  * `0x05`(Reallocated Sectors), `0xBB`(Reported Uncorrectable), `0xC5`(Current Pending), `0xC6`(Offline Uncorrectable), `0xC7`(UDMA CRC Error), `0xAF`(PLP Failure) 등은 원시 카운터 `1` 이상의 누적 증가를 즉시 감시합니다.
  * `0xBE`/`0xC2` 온도 속성은 48비트 Raw 값에 현재·최저·최고 온도가 패킹되더라도 `parseSmartAttributeNumericRaw()`가 하위 1바이트(`& 0xFF`) 현재 온도만 추출해 과열 오경보를 방지합니다.

---

## 5. 48비트 Raw 페이로드 디코딩 유형 (`SmartRawDecodeKind`)

| 디코더 키 | 바이트 / 비트 해석 방식 | 표시 단위 예시 |
| :--- | :--- | :--- |
| `temp_minmax` | `B0`=현재 온도, `B2`/`B4`=역대 최저·최고 온도 추출 | `34°C (최저 21°C / 최고 49°C)` |
| `seagate_48bit` | `u16Hi (B4..B5)`=오류 건수, `u32Lo (B0..B3)`=총 연산/섹터 | `오류 2건 · 연산 100,000회` |
| `hours_and_ms` | `u32Lo`=누적 시간(h), `u16Hi`=하위 틱/밀리초 | `1,200시간 (약 50.0일)` |
| `lba_512b` | `u48 × 512 bytes` 변환 | `2,097,152 섹터 (1.07 GB)` |
| `gib_units` | `u48` GiB 직접 표기 + TiB 환산 | `4,200 GiB (4.10 TiB)` |
| `units_32mib` | `u48 × 32 MiB` 변환 (Intel/Solidigm, Toshiba HK4R) | `1,024 × 32MiB (34.36 GB)` |
| `u16_words` | `W0(B0..1) · W1(B2..3) · W2(B4..5)` 3개 워드 분리 | `W0=2 · W1=5 · W2=0` |
| `bitfield_hex` | 하위 16비트 플래그/카운터 + 16진 비트마스크 | `하위16=3 (0x0003)` |
| `percent_left` | `B0 <= 100 ? B0 : Current` 백분율 표시 | `98% 잔여` |

---

## 6. 진단 기여 JSON 스키마 및 신규 규칙 추가 가이드

미확인 속성이 남아 있는 드라이브는 대시보드의 **스마트 DB 기여용 진단 정보 복사** 버튼(기본 시리얼 마스킹 활성화)을 통해 `disksentinel-smart-db-contribution-v1` JSON 스냅샷을 내보낼 수 있습니다.

신규 제조사/컨트롤러 규칙을 코드에 반영하려면:
1. `src/utils/vendorDiagnostics.ts`의 `detectVendor()`에 OEM 모델 프리픽스 정규식을 추가합니다.
2. `src/utils/smartDriveDatabase.ts`의 `SMART_DRIVE_FAMILY_RULES` 배열에 `SmartDriveRuleDefinition` 엔트리를 추가합니다(동일 제조사 내 일반 규칙 `priority: 90`, 특정 컨트롤러/엔터프라이즈 예외 규칙 `priority: 100~105`).
3. `tests/smartAttributeCatalog.test.ts`에 모델 매칭, 48비트 디코딩, `evaluateBy` 검증 테스트를 추가한 뒤 `npm test` 및 TypeScript 타입 검사를 실행합니다.
