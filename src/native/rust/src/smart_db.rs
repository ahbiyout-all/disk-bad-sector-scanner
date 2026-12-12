//! Curated S.M.A.R.T. Vendor Database (`drivedb.h` + `check_smartdb.json` rules)
//! & 48-bit Hex Raw Value Decoder for Disk Bad Sector Scanner WinPE Lite & Core.
//! Zero external dependencies (no `regex` crate) to keep WinPE binaries small (< 8 MB).

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StorageVendor {
    Samsung,
    Seagate,
    Wd,
    Sandisk,
    SkHynix,
    Solidigm,
    Crucial,
    Toshiba,
    Apple,
    Kingston,
    Lexar,
    Corsair,
    Sabrent,
    Adata,
    Pny,
    Teamgroup,
    Biwin,
    Ymtc,
    Nextorage,
    Msi,
    Asus,
    Generic,
}

impl StorageVendor {
    pub fn display_name_ko(self) -> &'static str {
        match self {
            Self::Samsung => "삼성전자",
            Self::Seagate => "씨게이트",
            Self::Wd => "웨스턴 디지털 / HGST",
            Self::Sandisk => "샌디스크",
            Self::SkHynix => "SK하이닉스",
            Self::Solidigm => "솔리다임 / 인텔",
            Self::Crucial => "크루셜 / 마이크론",
            Self::Toshiba => "도시바 / 키옥시아",
            Self::Apple => "Apple Storage",
            Self::Kingston => "킹스톤",
            Self::Lexar => "렉사",
            Self::Corsair => "커세어",
            Self::Sabrent => "사브렌트",
            Self::Adata => "ADATA",
            Self::Pny => "PNY",
            Self::Teamgroup => "팀그룹",
            Self::Biwin => "BIWIN",
            Self::Ymtc => "YMTC",
            Self::Nextorage => "Nextorage",
            Self::Msi => "MSI",
            Self::Asus => "ASUS",
            Self::Generic => "표준 스토리지",
        }
    }

    pub fn display_name_en(self) -> &'static str {
        match self {
            Self::Samsung => "Samsung",
            Self::Seagate => "Seagate",
            Self::Wd => "Western Digital / HGST",
            Self::Sandisk => "SanDisk",
            Self::SkHynix => "SK hynix",
            Self::Solidigm => "Solidigm / Intel",
            Self::Crucial => "Crucial / Micron",
            Self::Toshiba => "Toshiba / Kioxia",
            Self::Apple => "Apple",
            Self::Kingston => "Kingston",
            Self::Lexar => "Lexar",
            Self::Corsair => "Corsair",
            Self::Sabrent => "Sabrent",
            Self::Adata => "ADATA",
            Self::Pny => "PNY",
            Self::Teamgroup => "TeamGroup",
            Self::Biwin => "BIWIN",
            Self::Ymtc => "YMTC",
            Self::Nextorage => "Nextorage",
            Self::Msi => "MSI",
            Self::Asus => "ASUS",
            Self::Generic => "Standard Storage",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmartRawDecodeKind {
    Integer,
    TempMinMax,
    Seagate48Bit,
    HoursAndMs,
    Milliseconds,
    PercentLeft,
    Lba512B,
    MiBUnits,
    GiBUnits,
    Units32MiB,
    U16Words,
    BitfieldHex,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmartCheckEvaluateBy {
    Value,
    RawValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmartThresholdComparison {
    NormalizedBelow,
    RawAbove,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmartAttributeSourceKind {
    VendorSpecific,
    StandardAta,
    UnknownVendor,
}

#[derive(Debug, Clone)]
pub struct SmartVendorOverrideDef {
    pub name: &'static str,
    pub name_ko: &'static str,
    pub description_ko: &'static str,
    pub decoder: Option<SmartRawDecodeKind>,
    pub default_mode: Option<SmartThresholdComparison>,
    pub default_warning: Option<u64>,
    pub default_critical: Option<u64>,
    pub evaluate_by: Option<SmartCheckEvaluateBy>,
}

#[derive(Debug, Clone, Copy)]
pub struct SmartCheckDbRule {
    pub attr_id: u32,
    pub evaluate_by: SmartCheckEvaluateBy,
    pub warning: Option<u64>,
    pub critical: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct SmartDriveRuleMatch {
    pub id: &'static str,
    pub family_name: &'static str,
    pub vendor: StorageVendor,
    pub controller_or_arch: &'static str,
    pub reference_source: &'static str,
    pub priority: u32,
    pub attr_overrides: Vec<(u32, SmartVendorOverrideDef)>,
    pub check_rules: Vec<SmartCheckDbRule>,
}

#[derive(Debug, Clone)]
pub struct SmartRaw48DecodeResult {
    pub bytes_le: [u8; 6],
    pub hex_bytes_le: String,
    pub hex_bytes_be: String,
    pub raw_hex_normalized: String,
    pub u48: u64,
    pub u32_lo: u32,
    pub u16_hi: u16,
    pub words: [u16; 3],
    pub unit_summary: String,
    pub decoder_kind: SmartRawDecodeKind,
    pub unknown_hints: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedSmartAttributeInfo {
    pub attribute_id: u32,
    pub hex_id: String,
    pub resolved_name: String,
    pub resolved_name_ko: String,
    pub description_ko: String,
    pub source_kind: SmartAttributeSourceKind,
    pub source_label: String,
    pub vendor_key: StorageVendor,
    pub vendor_display_name: &'static str,
    pub is_unknown: bool,
    pub is_vendor_specific_match: bool,
    pub evaluate_by: SmartCheckEvaluateBy,
    pub matched_family: Option<String>,
    pub matched_controller: Option<String>,
    pub matched_source: Option<String>,
    pub decoded_raw: SmartRaw48DecodeResult,
    pub recommended_mode: SmartThresholdComparison,
    pub recommended_warning: Option<u64>,
    pub recommended_critical: Option<u64>,
    pub evaluated_status: u32, // 0: Good, 1: Warning, 2: Critical
}

fn split_alnum_tokens(s: &str) -> Vec<String> {
    let lower = s.to_ascii_lowercase();
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in lower.chars() {
        if ch.is_ascii_alphanumeric() {
            cur.push(ch);
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn token_has_digits(t: &str) -> bool {
    t.bytes().any(|b| b.is_ascii_digit())
}

pub fn detect_vendor(model: &str, name: &str, _firmware: &str) -> StorageVendor {
    let merged = format!("{} {}", name, model).to_ascii_lowercase();
    let tokens = split_alnum_tokens(&merged);
    let has_prefix = |pfx: &str| tokens.iter().any(|t| t.starts_with(pfx));
    let has_exact = |ex: &str| tokens.iter().any(|t| t == ex);

    if merged.contains("samsung")
        || has_prefix("mz")
        || has_prefix("pm9")
        || has_prefix("pm8")
        || has_prefix("sm8")
        || has_prefix("bm9")
        || merged.contains("spinpoint")
        || ((has_exact("850") || has_exact("860") || has_exact("870") || has_exact("970") || has_exact("980") || has_exact("990"))
            && (has_exact("evo") || has_exact("pro") || has_exact("qvo")))
    {
        return StorageVendor::Samsung;
    }

    if merged.contains("seagate")
        || merged.contains("barracuda")
        || merged.contains("firecuda")
        || merged.contains("ironwolf")
        || merged.contains("skyhawk")
        || merged.contains("exos")
        || tokens.iter().any(|t| (t.starts_with("st") || t.starts_with("za") || t.starts_with("zp")) && t.len() >= 5 && t.as_bytes()[2].is_ascii_digit())
    {
        return StorageVendor::Seagate;
    }

    if merged.contains("sandisk")
        || has_prefix("sdss")
        || merged.contains("cruzer")
        || merged.contains("extreme pro")
    {
        return StorageVendor::Sandisk;
    }

    if merged.contains("western digital")
        || has_exact("wd")
        || has_exact("wdc")
        || merged.contains("wd_black")
        || has_prefix("wds")
        || has_prefix("wd")
        || tokens.iter().any(|t| (t.starts_with("sn3") || t.starts_with("sn5") || t.starts_with("sn7") || t.starts_with("sn8")) && token_has_digits(t))
        || merged.contains("hgst")
        || merged.contains("ultrastar")
        || has_prefix("huh")
        || has_prefix("hus")
    {
        return StorageVendor::Wd;
    }

    if merged.contains("solidigm")
        || merged.contains("intel")
        || has_prefix("ssdpf")
        || has_prefix("ssdsa")
        || has_prefix("ssdsc")
        || has_prefix("ssdpe")
        || has_prefix("ssdsck")
        || merged.contains("p41 plus")
        || merged.contains("p44 pro")
    {
        return StorageVendor::Solidigm;
    }

    if merged.contains("hynix")
        || has_prefix("shgp")
        || has_prefix("shpp")
        || has_prefix("hfs")
        || has_prefix("hfm")
        || has_prefix("sc3")
        || has_prefix("sl3")
        || has_prefix("bc7")
        || has_prefix("bc9")
        || has_prefix("pc7")
        || has_prefix("pc8")
        || merged.contains("gold s31")
        || merged.contains("gold p31")
        || merged.contains("platinum p41")
    {
        return StorageVendor::SkHynix;
    }

    if merged.contains("crucial")
        || merged.contains("micron")
        || tokens.iter().any(|t| t.starts_with("ct") && t.len() >= 5 && t.as_bytes()[2].is_ascii_digit())
        || has_prefix("mtfd")
        || has_prefix("mx500")
        || has_prefix("bx500")
        || has_exact("t500")
        || has_exact("t700")
        || has_exact("t705")
    {
        return StorageVendor::Crucial;
    }

    if merged.contains("toshiba")
        || merged.contains("kioxia")
        || has_prefix("kbg")
        || has_prefix("kxg")
        || has_prefix("kcd")
        || has_prefix("kcm")
        || has_prefix("thnsn")
        || has_prefix("hk4")
        || has_prefix("hk6")
        || has_prefix("px04")
        || has_prefix("px05")
        || has_prefix("dt01")
        || has_prefix("mq0")
        || merged.contains("exceria")
        || merged.contains("canvio")
    {
        return StorageVendor::Toshiba;
    }

    if merged.contains("kingston")
        || has_prefix("sa400")
        || has_prefix("sv300")
        || has_prefix("suv400")
        || has_prefix("suv500")
        || has_prefix("skc")
        || has_prefix("sh103")
        || has_prefix("sedc")
        || has_prefix("snv")
        || merged.contains("kc3000")
        || merged.contains("fury renegade")
    {
        return StorageVendor::Kingston;
    }

    if merged.contains("lexar") || has_prefix("lnm") || has_prefix("nm7") || has_prefix("nm8") {
        return StorageVendor::Lexar;
    }
    if merged.contains("corsair") || has_prefix("cssd") {
        return StorageVendor::Corsair;
    }
    if merged.contains("sabrent") || has_prefix("sbrkt") {
        return StorageVendor::Sabrent;
    }
    if merged.contains("adata") || merged.contains("xpg") || has_prefix("asx") || has_prefix("su6") || has_prefix("su8") {
        return StorageVendor::Adata;
    }
    if merged.contains("pny") || has_prefix("cs9") || has_prefix("cs2") || has_prefix("cs3") {
        return StorageVendor::Pny;
    }
    if merged.contains("teamgroup") || merged.contains("t-force") || merged.contains("mp33") || merged.contains("mp44") {
        return StorageVendor::Teamgroup;
    }
    if merged.contains("biwin") {
        return StorageVendor::Biwin;
    }
    if merged.contains("ymtc") || merged.contains("zhitai") {
        return StorageVendor::Ymtc;
    }
    if merged.contains("nextorage") {
        return StorageVendor::Nextorage;
    }
    if merged.contains("spatium") || has_exact("msi") {
        return StorageVendor::Msi;
    }
    if merged.contains("rog strix") || merged.contains("tuf gaming") {
        return StorageVendor::Asus;
    }
    if merged.contains("apple ssd") || has_prefix("apple") {
        return StorageVendor::Apple;
    }

    StorageVendor::Generic
}

fn ov(
    name: &'static str,
    name_ko: &'static str,
    description_ko: &'static str,
    decoder: Option<SmartRawDecodeKind>,
    default_mode: Option<SmartThresholdComparison>,
    default_warning: Option<u64>,
    default_critical: Option<u64>,
    evaluate_by: Option<SmartCheckEvaluateBy>,
) -> SmartVendorOverrideDef {
    SmartVendorOverrideDef {
        name,
        name_ko,
        description_ko,
        decoder,
        default_mode,
        default_warning,
        default_critical,
        evaluate_by,
    }
}

pub fn match_smart_drive_rule(model: &str, name: &str, _firmware: &str) -> Option<SmartDriveRuleMatch> {
    let surface = format!("{} {}", model, name).to_ascii_lowercase();
    if surface.trim().is_empty() {
        return None;
    }
    let tokens = split_alnum_tokens(&surface);
    let any_tok_starts = |pfxs: &[&str]| tokens.iter().any(|t| pfxs.iter().any(|p| t.starts_with(p)));

    // Priority 105: SandForce SF-2xxx
    if any_tok_starts(&["sv300s", "sh103s", "skc300", "sedc", "ssdsc2bw", "ssdsc2cw", "ssdsc2ct", "ssdsc2mh", "sf2"])
        || surface.contains("sandforce")
        || surface.contains("sf-2")
    {
        return Some(SmartDriveRuleMatch {
            id: "sandforce-sf2281-sata-ssd",
            family_name: "SandForce SF-2xxx SATA SSD (Kingston SV300/KC300 · Intel 520/330)",
            vendor: StorageVendor::Kingston,
            controller_or_arch: "LSI / SandForce SF-2281 Controller",
            reference_source: "smartmontools/drivedb.h",
            priority: 105,
            attr_overrides: vec![
                (9, ov("Power-On Hours (SandForce Packed)", "총 사용 시간 (SandForce 48비트 패킹)", "하위 32비트는 시간(Hours), 상위 16비트는 1시간 미만 틱입니다.", Some(SmartRawDecodeKind::HoursAndMs), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (100, ov("Gigabytes Erased", "총 소거된 플래시 용량 (GiB)", "SandForce 컨트롤러 누적 소거 용량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (170, ov("Reserve Block Count", "예비 블록 잔량 (%)", "SandForce RAISE/예비 풀 잔여 비율입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (231, ov("SSD Life Left", "SSD 잔여 수명 (%)", "SandForce 기준 잔여 내구도 백분율입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (233, ov("Lifetime Writes to Flash (GiB)", "플래시 누적 기록량 (GiB · SandForce)", "DuraWrite 적용 후 NAND 누적 기록 GiB입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Lifetime Writes from Host (GiB)", "호스트 누적 쓰기량 (GiB · SandForce)", "호스트 OS 전송 쓰기 총량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Lifetime Reads from Host (GiB)", "호스트 누적 읽기량 (GiB · SandForce)", "호스트 OS 요청 읽기 총량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 105: Toshiba / Kioxia HK4/PX04
    if any_tok_starts(&["thnsn", "hk4r", "hk4e", "hk6r", "hk6e", "px04", "px05"])
        || (surface.contains("toshiba") && (surface.contains("hk4") || surface.contains("px0")))
    {
        return Some(SmartDriveRuleMatch {
            id: "toshiba-kioxia-enterprise-hk-ssd",
            family_name: "Toshiba / Kioxia Enterprise & Client SATA SSD (HK4R/HK4E/PX04/THNSN)",
            vendor: StorageVendor::Toshiba,
            controller_or_arch: "Toshiba / Kioxia Enterprise SATA FTL",
            reference_source: "smartmontools/drivedb.h",
            priority: 105,
            attr_overrides: vec![
                (167, ov("SSD Protect Mode", "SSD 보호 모드 플래그 (도시바 HK4)", "예비 블록 소진으로 읽기 전용 보호 모드 진입 여부를 표시합니다.", Some(SmartRawDecodeKind::Integer), Some(SmartThresholdComparison::RawAbove), Some(1), Some(1), Some(SmartCheckEvaluateBy::RawValue))),
                (168, ov("SATA PHY Error Count", "SATA PHY 오류 횟수 (도시바 HK4)", "물리 계층 링크 전송 오류 누적 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, Some(10), Some(100), Some(SmartCheckEvaluateBy::RawValue))),
                (169, ov("Bad Block Count", "전체 불량 블록 수 (도시바 HK4)", "초기 및 운용 중 불량 NAND 블록 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (173, ov("Erase Count", "블록 소거 횟수 (도시바 HK4)", "플래시 블록 소거 통계입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Total 32MiBs Written", "총 호스트 쓰기량 (32MiB 단위 · HK4)", "drivedb.h 패치 반영: 도시바 HK4 모델은 241번을 32MiB 단위로 기록합니다.", Some(SmartRawDecodeKind::Units32MiB), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Total 32MiBs Read", "총 호스트 읽기량 (32MiB 단위 · HK4)", "drivedb.h 패치 반영: 도시바 HK4 모델은 242번을 32MiB 단위로 기록합니다.", Some(SmartRawDecodeKind::Units32MiB), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 100: Samsung Datacenter PM/SM
    if any_tok_starts(&["pm863", "pm883", "pm893", "sm863", "sm883", "mz7lm", "mz7lh", "mz7kh", "mz7km", "mz7wd"]) {
        return Some(SmartDriveRuleMatch {
            id: "samsung-datacenter-pm-sm",
            family_name: "Samsung Datacenter PM863/PM883/PM893/SM863",
            vendor: StorageVendor::Samsung,
            controller_or_arch: "Samsung Datacenter SATA Controller (MZ7LM/MZ7LH/PM8x3)",
            reference_source: "smartmontools/drivedb.h",
            priority: 100,
            attr_overrides: vec![
                (177, ov("Wear Leveling Count", "웨어 레벨링 횟수 (삼성 DC)", "엔터프라이즈 V-NAND 블록 P/E 사이클 및 정규화 잔여 수명입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (179, ov("Used Reserved Block Count (Total)", "총 사용 예비 블록 수 (삼성 DC)", "불량 블록 대체를 위해 소비된 예비 블록 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (180, ov("Unused Reserved Block Count (Total)", "미사용 예비 블록 잔량 (삼성 DC)", "여유 풀에 남아 있는 정상 예비 블록 총수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (183, ov("Runtime Bad Block (Total)", "런타임 불량 블록 총수 (삼성 DC)", "가동 중 새로 판정된 불량 NAND 블록 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (202, ov("Exception Mode Status", "예외 보호 모드 상태 (삼성 PM/SM)", "삼성 엔터프라이즈 SSD 비정상 보호 모드 플래그(0이 정상)입니다.", Some(SmartRawDecodeKind::BitfieldHex), Some(SmartThresholdComparison::RawAbove), Some(1), Some(1), Some(SmartCheckEvaluateBy::RawValue))),
                (235, ov("POR Recovery Count", "전원 상실 복구(POR) 횟수", "PLP 커패시터 기반 정전 복구 수행 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Total LBAs Written", "총 호스트 기록 섹터 (512B LBA)", "512B LBA 섹터 단위 누적 기록량입니다.", Some(SmartRawDecodeKind::Lba512B), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (243, ov("ECC Rate (Samsung Datacenter)", "NAND ECC 정정률 (삼성 DC)", "실시간 LDPC/BCH 오류 정정 빈도입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (251, ov("NAND Read Count (Samsung DC)", "NAND 물리 읽기 섹터 수 (삼성 DC)", "실제 NAND에서 읽힌 누적 섹터 수입니다.", Some(SmartRawDecodeKind::Lba512B), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![
                SmartCheckDbRule { attr_id: 5, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(10) },
                SmartCheckDbRule { attr_id: 177, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(25), critical: Some(10) },
                SmartCheckDbRule { attr_id: 187, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(5) },
                SmartCheckDbRule { attr_id: 202, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(1) },
            ],
        });
    }

    // Priority 100: Kingston / Phison
    if any_tok_starts(&["sa400", "suv400", "skc400", "dc400", "dc500"]) || surface.contains("phison") {
        return Some(SmartDriveRuleMatch {
            id: "kingston-phison-sata-ssd",
            family_name: "Kingston / Phison SATA SSD (A400/UV400/KC400/DC500)",
            vendor: StorageVendor::Kingston,
            controller_or_arch: "Phison PS3110-S10 / PS3111-S11 / PS3112-S12",
            reference_source: "smartmontools/drivedb.h",
            priority: 100,
            attr_overrides: vec![
                (168, ov("SATA PHY Error Count", "SATA PHY 물리계층 오류 (Phison)", "SATA 링크 신호 불안정 오류 누적 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, Some(10), Some(100), Some(SmartCheckEvaluateBy::RawValue))),
                (170, ov("Bad Block Count (Early / Later)", "초기·후기 불량 블록 수 (Phison)", "W0(초기 공장 불량), W1(사용 중 발생 불량) 16비트 워드 패킹입니다.", Some(SmartRawDecodeKind::U16Words), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (173, ov("Erase Count (Max / Avg)", "최대·평균 블록 소거 횟수 (Phison)", "16비트 워드별 최대/평균 소거 사이클입니다.", Some(SmartRawDecodeKind::U16Words), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (218, ov("CRC Error Count", "SATA CRC 전송 오류 (Phison)", "호스트 인터페이스 CRC 오류 누적입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (231, ov("SSD Life Left", "SSD 잔여 수명 (%)", "현재 남은 플래시 수명 백분율(100→0)입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (241, ov("Lifetime Writes from Host (GiB)", "총 호스트 쓰기량 (GiB · Phison)", "호스트 쓰기 누적량(GiB 단위)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 100: Silicon Motion SMI
    if any_tok_starts(&["skc600", "suv500", "su600", "su800", "sm2258", "sm2259"])
        || surface.contains("bx500ssd")
        || surface.contains("silicon motion")
    {
        return Some(SmartDriveRuleMatch {
            id: "smi-silicon-motion-sata-ssd",
            family_name: "Silicon Motion SMI SATA SSD (Crucial BX500 / Kingston KC600·UV500 / ADATA SU800)",
            vendor: StorageVendor::Generic,
            controller_or_arch: "Silicon Motion SM2258 / SM2259 / SM2246",
            reference_source: "smartmontools/drivedb.h",
            priority: 100,
            attr_overrides: vec![
                (148, ov("Total SLC Erase Count", "총 SLC 캐시 소거 횟수 (SMI)", "동적 SLC 캐시 풀 누적 소거 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (159, ov("DRAM 1-Bit Error Count", "DRAM 1비트 ECC 정정 횟수 (SMI)", "DRAM 캐시 ECC 정정 오류 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (160, ov("Uncorrectable Sectors Count", "복구 불가 섹터 수 (SMI)", "LDPC/ECC로 복구 실패한 누적 섹터 수입니다.", Some(SmartRawDecodeKind::Integer), Some(SmartThresholdComparison::RawAbove), Some(1), Some(8), Some(SmartCheckEvaluateBy::RawValue))),
                (161, ov("Valid Spare Block Count", "유효 예비 블록 수 (SMI)", "잔여 예비 NAND 블록 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (164, ov("Total TLC Erase Count", "총 TLC 블록 소거 횟수 (SMI)", "메인 TLC/QLC 풀 누적 소거 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (169, ov("Remaining Lifetime Percentage", "잔여 수명 비율 (%) (SMI)", "SMI 컨트롤러 정격 수명 잔여 백분율입니다.", Some(SmartRawDecodeKind::PercentLeft), Some(SmartThresholdComparison::NormalizedBelow), Some(20), Some(10), Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Total LBAs Written", "총 호스트 기록 섹터 (512B LBA)", "512바이트 섹터 누적 쓰기량입니다.", Some(SmartRawDecodeKind::Lba512B), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Total LBAs Read", "총 호스트 읽기 섹터 (512B LBA)", "512바이트 섹터 누적 읽기량입니다.", Some(SmartRawDecodeKind::Lba512B), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 96: Seagate SATA SSD
    if any_tok_starts(&["za240", "za250", "za480", "za500", "za960", "za1000", "za1920", "za2000", "za3840"])
        || surface.contains("ironwolf 110")
        || surface.contains("ironwolf 125")
        || surface.contains("barracuda 120")
        || surface.contains("barracuda ssd")
        || surface.contains("firecuda 120")
    {
        return Some(SmartDriveRuleMatch {
            id: "seagate-sata-ssd",
            family_name: "Seagate SATA SSD (BarraCuda ZA / IronWolf 110·125 / FireCuda 120)",
            vendor: StorageVendor::Seagate,
            controller_or_arch: "Seagate / Phison SATA SSD Controller",
            reference_source: "smartmontools/drivedb.h",
            priority: 96,
            attr_overrides: vec![
                (100, ov("Flash Gigabytes Erased", "소거된 플래시 용량 (GiB · 씨게이트 SSD)", "플래시 누적 소거량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (231, ov("SSD Life Left", "SSD 잔여 수명 (%)", "정격 쓰기 수명 대비 잔여율입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (241, ov("Lifetime Writes from Host (GiB)", "호스트 누적 쓰기량 (GiB · 씨게이트 SSD)", "호스트 기록 누적 GiB입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Lifetime Reads from Host (GiB)", "호스트 누적 읽기량 (GiB · 씨게이트 SSD)", "호스트 읽기 누적 GiB입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 95: Crucial MX / Micron Enterprise
    if surface.contains("mx500")
        || surface.contains("mx300")
        || surface.contains("m500")
        || surface.contains("m550")
        || surface.contains("m600")
        || any_tok_starts(&["mtfd"])
        || (surface.contains("micron") && (surface.contains("5100") || surface.contains("5200") || surface.contains("5300") || surface.contains("5400")))
    {
        return Some(SmartDriveRuleMatch {
            id: "crucial-micron-mx-enterprise",
            family_name: "Crucial MX / Micron Enterprise SATA SSD (MX500/M500/5100/5300/5400)",
            vendor: StorageVendor::Crucial,
            controller_or_arch: "Marvell / Micron Custom Firmware (MX / M5xx / 5x00)",
            reference_source: "smartmontools/drivedb.h",
            priority: 95,
            attr_overrides: vec![
                (173, ov("Average Block-Erase Count", "평균 블록 소거 횟수 (Crucial/Micron)", "NAND 전체 블록 평균 P/E 사이클 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (180, ov("Unused Reserve NAND Blocks", "미사용 예비 NAND 블록 수", "잔여 예비 NAND 블록 개수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (183, ov("SATA Interface Downshift", "SATA 인터페이스 링크 강등 횟수", "신호 이상으로 링크 속도가 강등된 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (202, ov("Percent Lifetime Remaining", "SSD 잔여 수명 비율 (%) (Crucial/Micron)", "Micron TN-FD-05 규격 기준 정격 수명 소모/잔여치입니다.", Some(SmartRawDecodeKind::PercentLeft), Some(SmartThresholdComparison::NormalizedBelow), Some(20), Some(10), Some(SmartCheckEvaluateBy::Value))),
                (206, ov("Write Error Rate", "NAND 쓰기 오류율 (Micron)", "스케일링된 쓰기 오류율 지표입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (210, ov("Successful RAIN Recovery Count", "RAIN 패리티 복구 성공 횟수", "내부 RAIN 패리티 복구 성공 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (246, ov("Cumulative Host Sectors Written", "누적 호스트 기록 섹터 (512B LBA)", "총 호스트 기록 512B 섹터 수입니다.", Some(SmartRawDecodeKind::Lba512B), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![
                SmartCheckDbRule { attr_id: 5, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(16) },
                SmartCheckDbRule { attr_id: 202, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(20), critical: Some(10) },
                SmartCheckDbRule { attr_id: 197, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(5) },
            ],
        });
    }

    // Priority 95: Intel / Solidigm SATA SSD
    if any_tok_starts(&["ssdsc2bb", "ssdsc2bx", "ssdsc2kb", "ssdsc2kg", "ssdsc2kw", "ssdsc2ba", "ssdsc2bg", "ssdsa2", "d3s4510", "d3s4610"])
        || surface.contains("intel ssd")
    {
        return Some(SmartDriveRuleMatch {
            id: "intel-solidigm-sata-ssd",
            family_name: "Intel / Solidigm SATA SSD (S3500/S3700/S4510/S4610/530/545s/D3)",
            vendor: StorageVendor::Solidigm,
            controller_or_arch: "Intel / Solidigm PC29AS / Silicon Motion SATA",
            reference_source: "check_smartdb.json",
            priority: 95,
            attr_overrides: vec![
                (170, ov("Available Reserved Space", "가용 예비 공간 (%) (Intel/Solidigm)", "예비 블록 잔여 백분율입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (175, ov("Power Loss Protection Failure", "전원 손실 보호(PLI) 커패시터 자가진단", "0=정상, 1 이상=PLI 커패시터 고장입니다.", Some(SmartRawDecodeKind::Integer), Some(SmartThresholdComparison::RawAbove), Some(1), Some(1), Some(SmartCheckEvaluateBy::RawValue))),
                (225, ov("Host Writes (32MiB Units)", "총 호스트 쓰기량 (32MiB 단위)", "32MiB 블록 단위 호스트 쓰기량입니다.", Some(SmartRawDecodeKind::Units32MiB), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (232, ov("Available Reserved Space", "가용 예비 공간 (%)", "잔여 예비 풀 백분율입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (233, ov("Media Wearout Indicator", "미디어 마모 지표 (%) (Intel/Solidigm)", "NAND 정격 P/E 잔여율(100→1)입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (234, ov("Thermal Throttle Status", "열 스로틀링 상태 비트필드 (Intel)", "하위 바이트=누적 횟수, 상위=활성 상태입니다.", Some(SmartRawDecodeKind::BitfieldHex), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Total LBAs Written (32MiB Units)", "총 호스트 쓰기량 (32MiB 단위)", "32MiB 블록 단위 호스트 쓰기량입니다.", Some(SmartRawDecodeKind::Units32MiB), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Total LBAs Read (32MiB Units)", "총 호스트 읽기량 (32MiB 단위)", "32MiB 블록 단위 호스트 읽기량입니다.", Some(SmartRawDecodeKind::Units32MiB), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (243, ov("NAND Writes (32MiB Units)", "NAND 실제 기록량 (32MiB 단위)", "WAF 반영 실제 NAND 쓰기 총량(32MiB 단위)입니다.", Some(SmartRawDecodeKind::Units32MiB), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![
                SmartCheckDbRule { attr_id: 232, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(20), critical: Some(10) },
                SmartCheckDbRule { attr_id: 233, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(20), critical: Some(10) },
                SmartCheckDbRule { attr_id: 175, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(1) },
            ],
        });
    }

    // Priority 95: SK hynix SATA SSD
    if any_tok_starts(&["hfs", "sc2", "sc3", "sc4", "sh9", "sl3"]) || surface.contains("gold s31") {
        return Some(SmartDriveRuleMatch {
            id: "sk-hynix-sata-ssd",
            family_name: "SK hynix SATA SSD (SC300/SC308/SC311/SL308/Gold S31/HFS)",
            vendor: StorageVendor::SkHynix,
            controller_or_arch: "SK hynix / LAMD SATA SSD Controller",
            reference_source: "smartmontools/drivedb.h",
            priority: 95,
            attr_overrides: vec![
                (100, ov("Total Erase Count", "총 블록 소거 횟수 (SK하이닉스)", "전체 NAND 블록 누적 소거 사이클 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (168, ov("Minimum Erase Count", "최소 블록 소거 횟수 (SK하이닉스)", "최소 소거 블록 P/E 사이클 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (169, ov("Maximum Erase Count", "최대 블록 소거 횟수 (SK하이닉스)", "최대 소거 블록 P/E 사이클 수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (212, ov("PHY Error Count", "SATA PHY 오류 횟수 (SK하이닉스)", "물리계층 링크 오류 누적입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (231, ov("SSD Life Left", "SSD 잔여 수명 (%) (SK하이닉스)", "설계 내구도 대비 잔여 수명 백분율입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (234, ov("Lifetime NAND Program (GiB)", "NAND 누적 기록량 (GiB · SK하이닉스)", "실제 플래시 기록 총량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Lifetime Writes from Host (GiB)", "호스트 누적 쓰기량 (GiB · SK하이닉스)", "호스트 기록 누적 용량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Lifetime Reads from Host (GiB)", "호스트 누적 읽기량 (GiB · SK하이닉스)", "호스트 읽기 누적 용량(GiB)입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (250, ov("Read Retry Count", "읽기 오류 재시도 횟수 (SK하이닉스)", "소프트 읽기 재시도 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 95: WD / SanDisk SATA SSD
    if any_tok_starts(&["wds", "sdssda", "sdssdh3", "sdssdxps", "sdssd3n", "sdssd2p"])
        || surface.contains("wd blue sa510")
        || surface.contains("wd blue 3d")
        || surface.contains("wd red sa500")
        || surface.contains("wd green")
    {
        return Some(SmartDriveRuleMatch {
            id: "wd-sandisk-sata-ssd",
            family_name: "WD / SanDisk SATA SSD (WD Blue 3D/SA510 · WD Red SA500 · SanDisk Ultra/Plus)",
            vendor: StorageVendor::Wd,
            controller_or_arch: "WD / SanDisk In-House & Marvell SATA FTL",
            reference_source: "smartmontools/drivedb.h",
            priority: 95,
            attr_overrides: vec![
                (166, ov("Minimum P/E Cycles", "최소 P/E 사이클 (WD/샌디스크)", "최소 소거 블록 P/E 사이클입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (168, ov("Maximum P/E Cycles", "최대 P/E 사이클 (WD/샌디스크)", "최대 소거 블록 P/E 사이클입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (170, ov("Grown Bad Block Count", "후천적 불량 블록 수 (WD/샌디스크)", "운용 중 추가 발생 배드 블록 수입니다.", Some(SmartRawDecodeKind::Integer), None, Some(5), Some(32), Some(SmartCheckEvaluateBy::RawValue))),
                (230, ov("Media Wearout Indicator", "미디어 마모 지표 (%) (WD/샌디스크)", "SSD 정격 수명 소모 상태입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (232, ov("Available Reserve Space", "가용 예비 블록 비율 (%)", "예비 공간 잔여 비율(%)입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (233, ov("NAND GB Written", "NAND 실제 기록량 (GiB · WD/샌디스크)", "실제 NAND 기록 GiB입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Total Host GB Written", "호스트 누적 쓰기량 (GiB · WD/샌디스크)", "호스트 누적 기록 GiB입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (242, ov("Total Host GB Read", "호스트 누적 읽기량 (GiB · WD/샌디스크)", "호스트 누적 읽기 GiB입니다.", Some(SmartRawDecodeKind::GiBUnits), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (244, ov("Thermal Throttle Status", "열 스로틀링 상태 비트플래그 (WD)", "과열 스로틀링 발동 상태입니다.", Some(SmartRawDecodeKind::BitfieldHex), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    // Priority 90: Samsung Consumer SATA SSD
    if any_tok_starts(&["mz75", "mz76", "mz77", "mz7t"]) || surface.contains("samsung ssd 8") {
        return Some(SmartDriveRuleMatch {
            id: "samsung-consumer-sata-ssd",
            family_name: "Samsung Consumer SATA SSD (830/840/850/860/870)",
            vendor: StorageVendor::Samsung,
            controller_or_arch: "Samsung MCX/MEX/MGX/MJX/MKX SATA Controller",
            reference_source: "smartmontools/drivedb.h",
            priority: 90,
            attr_overrides: vec![
                (177, ov("Wear Leveling Count", "웨어 레벨링 횟수 (삼성 EVO/PRO)", "Raw는 평균 블록 소거 횟수, Current는 100→1 잔여 수명입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (190, ov("Airflow Temperature", "드라이브 내부 온도 (삼성 SSD)", "컨트롤러/NAND 주변 온도(°C)입니다.", Some(SmartRawDecodeKind::TempMinMax), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (195, ov("ECC Error Rate", "ECC 정정 오류율 (삼성 SSD)", "ECC 보정 오류 발생률입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (235, ov("POR Recovery Count", "비정상 전원 상실 복구 횟수", "매핑 테이블 POR 복구 누적 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (241, ov("Total LBAs Written", "총 호스트 기록량 (512B LBA)", "512B LBA 총 기록 섹터 수입니다.", Some(SmartRawDecodeKind::Lba512B), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![
                SmartCheckDbRule { attr_id: 5, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(16) },
                SmartCheckDbRule { attr_id: 177, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(25), critical: Some(10) },
                SmartCheckDbRule { attr_id: 187, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(10) },
                SmartCheckDbRule { attr_id: 190, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(55), critical: Some(65) },
            ],
        });
    }

    // Priority 90: Seagate Mechanical HDD
    if tokens.iter().any(|t| t.starts_with("st") && t.len() >= 5 && t.as_bytes()[2].is_ascii_digit())
        || surface.contains("barracuda")
        || surface.contains("ironwolf")
        || surface.contains("exos")
        || surface.contains("skyhawk")
    {
        return Some(SmartDriveRuleMatch {
            id: "seagate-mechanical-hdd",
            family_name: "Seagate Enterprise / NAS / Desktop HDD (Barracuda/IronWolf/Exos/SkyHawk)",
            vendor: StorageVendor::Seagate,
            controller_or_arch: "Seagate Mechanical / Helium Platter Firmware",
            reference_source: "smartmontools/drivedb.h",
            priority: 90,
            attr_overrides: vec![
                (1, ov("Raw Read Error Rate (Seagate 48-bit)", "원시 읽기 오류율 (씨게이트 48비트)", "상위 16비트 오류 + 하위 32비트 읽기 섹터 48비트 패킹입니다. 정규화 점수(Current)로 판단하세요.", Some(SmartRawDecodeKind::Seagate48Bit), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (7, ov("Seek Error Rate (Seagate 48-bit)", "헤드 탐색 오류율 (씨게이트 48비트)", "상위 16비트 탐색 오류 + 하위 32비트 총 탐색 48비트 패킹입니다.", Some(SmartRawDecodeKind::Seagate48Bit), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (18, ov("Head Health (Seagate IronWolf/Exos)", "자기 헤드 건강도 (씨게이트 IHM)", "IronWolf/Exos 헤드 비행 마진 건강 지표입니다.", Some(SmartRawDecodeKind::Integer), Some(SmartThresholdComparison::NormalizedBelow), Some(50), Some(30), Some(SmartCheckEvaluateBy::Value))),
                (22, ov("Current Helium Level", "헬륨 밀봉 잔량 (%) (씨게이트 Exos/IronWolf)", "헬륨 충전 드라이브 내부 밀봉 잔존 비율(%)입니다.", Some(SmartRawDecodeKind::PercentLeft), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (188, ov("Command Timeout", "명령 응답 시간 초과 (16비트 분할)", "W0(총 타임아웃), W1(>5초), W2(>7.5초) 분할 카운터입니다.", Some(SmartRawDecodeKind::U16Words), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (195, ov("Hardware ECC Recovered (Seagate 48-bit)", "하드웨어 ECC 복구율 (씨게이트 48비트)", "48비트 복합 ECC 카운터입니다. 큰 수치는 정상이며 정규화 점수만 확인하세요.", Some(SmartRawDecodeKind::Seagate48Bit), None, None, None, Some(SmartCheckEvaluateBy::Value))),
                (240, ov("Head Flying Hours", "헤드 비행 누적 시간", "하위 32비트는 시간, 상위 16비트는 1시간 미만 틱입니다.", Some(SmartRawDecodeKind::HoursAndMs), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![
                SmartCheckDbRule { attr_id: 1, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(55), critical: Some(35) },
                SmartCheckDbRule { attr_id: 5, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(16) },
                SmartCheckDbRule { attr_id: 7, evaluate_by: SmartCheckEvaluateBy::Value, warning: Some(55), critical: Some(35) },
                SmartCheckDbRule { attr_id: 187, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(10) },
                SmartCheckDbRule { attr_id: 197, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(8) },
                SmartCheckDbRule { attr_id: 198, evaluate_by: SmartCheckEvaluateBy::RawValue, warning: Some(1), critical: Some(5) },
            ],
        });
    }

    // Priority 85: Samsung SpinPoint HDD
    if surface.contains("spinpoint") || surface.contains("samsung hd") {
        return Some(SmartDriveRuleMatch {
            id: "samsung-spinpoint-hdd",
            family_name: "Samsung SpinPoint HDD (F3/F4/M8)",
            vendor: StorageVendor::Samsung,
            controller_or_arch: "Samsung SpinPoint Mechanical HDD",
            reference_source: "smartmontools/drivedb.h",
            priority: 85,
            attr_overrides: vec![
                (11, ov("Calibration Retry Count", "트랙 캘리브레이션 재시도 횟수", "헤드 위치 재보정 재시도 횟수입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
                (200, ov("Multi-Zone Error Rate (Write Error Rate)", "다중 영역 쓰기 오류율 (SpinPoint)", "플래터 쓰기 동작 중 발생한 섹터 오류 누적입니다.", Some(SmartRawDecodeKind::Integer), None, None, None, Some(SmartCheckEvaluateBy::RawValue))),
            ],
            check_rules: vec![],
        });
    }

    None
}

struct StandardSmartDef {
    id: u32,
    name: &'static str,
    name_ko: &'static str,
    desc_ko: &'static str,
    decoder: SmartRawDecodeKind,
    mode: SmartThresholdComparison,
    warn: Option<u64>,
    crit: Option<u64>,
    eval_by: SmartCheckEvaluateBy,
}

const STANDARD_SMART_DEFS: &[StandardSmartDef] = &[
    StandardSmartDef { id: 1, name: "Raw Read Error Rate", name_ko: "원시 읽기 오류율", desc_ko: "디스크 표면/NAND 읽기 중 발생한 하드웨어 오류 빈도입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(55), crit: Some(35), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 2, name: "Throughput Performance", name_ko: "전송 처리 성능", desc_ko: "드라이브의 전반적인 순차 처리 성능 지표입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(50), crit: Some(30), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 3, name: "Spin-Up Time", name_ko: "스핀업 소요 시간", desc_ko: "스핀들 모터 정상 RPM 도달 평균 시간(ms)입니다.", decoder: SmartRawDecodeKind::Milliseconds, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(40), crit: Some(20), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 4, name: "Start/Stop Count", name_ko: "스핀들 기동/정지 횟수", desc_ko: "스핀들 모터 회전 시작/정지 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 5, name: "Reallocated Sectors Count", name_ko: "치환 섹터 수", desc_ko: "불량 섹터가 예비 영역(Spare)으로 재할당된 누적 수입니다. 1 이상 시 주의가 필요합니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(16), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 6, name: "Read Channel Margin", name_ko: "읽기 채널 신호 여유도", desc_ko: "아날로그/디지털 읽기 채널 마진 상태입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(40), crit: Some(20), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 7, name: "Seek Error Rate", name_ko: "헤드 탐색 오류율", desc_ko: "자기 헤드의 트랙 위치 탐색 오류율입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(55), crit: Some(35), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 8, name: "Seek Time Performance", name_ko: "헤드 탐색 평균 성능", desc_ko: "자기 헤드의 평균 탐색 속도 지수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(50), crit: Some(30), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 9, name: "Power-On Hours", name_ko: "총 사용 시간", desc_ko: "드라이브 전원 인가 누적 가동 시간입니다.", decoder: SmartRawDecodeKind::HoursAndMs, mode: SmartThresholdComparison::RawAbove, warn: Some(40000), crit: Some(60000), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 10, name: "Spin Retry Count", name_ko: "스핀 재시도 횟수", desc_ko: "모터 목표 RPM 도달 재시도 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(5), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 11, name: "Calibration Retry Count", name_ko: "서보 재교정 시도 횟수", desc_ko: "헤드 위치 서보 재교정 시도 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(5), crit: Some(20), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 12, name: "Power Cycle Count", name_ko: "전원 ON/OFF 횟수", desc_ko: "드라이브 전원 사이클 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 13, name: "Soft Read Error Rate", name_ko: "소프트 읽기 오류율", desc_ko: "OS 재시도 전 복구되지 못한 소프트웨어 읽기 오류 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(10), crit: Some(100), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 18, name: "Head Health", name_ko: "자기 헤드 건강 상태", desc_ko: "HDD 헤드 비행/판독 안정성 지표입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(50), crit: Some(30), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 22, name: "Current Helium Level", name_ko: "헬륨 봉입 잔량", desc_ko: "헬륨 충전 HDD 내부 잔여 헬륨 비율(%)입니다.", decoder: SmartRawDecodeKind::PercentLeft, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(50), crit: Some(25), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 100, name: "Total Erase Count", name_ko: "총 소거 횟수", desc_ko: "플래시 전체 블록 누적 소거 사이클 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 160, name: "Uncorrectable Sectors Count", name_ko: "복구 불가 섹터 수", desc_ko: "ECC 복구 실패 누적 섹터 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(8), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 161, name: "Valid Spare Block Count", name_ko: "유효 예비 블록 잔량", desc_ko: "가용한 정상 예비 NAND 블록 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 163, name: "Initial Invalid Block Count", name_ko: "초기 공장 불량 블록 수", desc_ko: "출하 당시 마킹된 공장 초기 배드 블록 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 168, name: "SATA PHY Error Count", name_ko: "SATA PHY 오류 / 최대 P/E", desc_ko: "SATA 물리계층 링크 오류 또는 최대 블록 소거 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(10), crit: Some(100), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 169, name: "Total Bad Blocks / Life %", name_ko: "전체 불량 블록 / 잔여 수명", desc_ko: "누적 배드 블록 수 또는 잔여 수명 비율입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 170, name: "Available Reserved Space", name_ko: "가용 예비 블록 / 후천 불량", desc_ko: "SSD 예비 풀 잔여율 또는 추가 불량 블록 수입니다.", decoder: SmartRawDecodeKind::U16Words, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 171, name: "Program Fail Count", name_ko: "NAND 프로그램 실패 횟수", desc_ko: "플래시 쓰기(Program) 실패 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 172, name: "Erase Fail Count", name_ko: "NAND 소거 실패 횟수", desc_ko: "플래시 블록 소거(Erase) 실패 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 173, name: "Wear Leveling / Avg Erase", name_ko: "평균 블록 소거 / 웨어 레벨링", desc_ko: "SSD 블록별 마모 균등화 평균 소거 사이클입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 174, name: "Unexpected Power Loss Count", name_ko: "비정상 전원 차단 횟수", desc_ko: "정상 종료 없는 전원 차단 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(50), crit: Some(250), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 175, name: "Power Loss Protection", name_ko: "전원 손실 보호(PLP) 상태", desc_ko: "PLP 커패시터 자가진단 실패 또는 칩 쓰기 실패 지표입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(5), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 177, name: "Wear Range Delta / Wear Leveling", name_ko: "웨어 레벨링 / 마모 편차", desc_ko: "NAND 마모 균등화 지수 또는 편차(%)입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(25), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 179, name: "Used Reserved Block Count", name_ko: "총 사용 예비 블록 수", desc_ko: "불량 대체용으로 소모된 예비 블록 총합입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(20), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 180, name: "Unused Reserved Block Count", name_ko: "미사용 예비 블록 잔량", desc_ko: "남아 있는 예비(Spare) 블록 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 181, name: "Program Fail Count (Total)", name_ko: "총 프로그램 실패 횟수", desc_ko: "컨트롤러 전체 NAND 쓰기 실패 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 182, name: "Erase Fail Count (Total)", name_ko: "총 소거 실패 횟수", desc_ko: "컨트롤러 전체 NAND 소거 실패 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 183, name: "Runtime Bad Block / Downshift", name_ko: "런타임 불량 / SATA 다운시프트", desc_ko: "운용 중 불량 블록 또는 SATA 링크 속도 강등 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 184, name: "End-to-End Error", name_ko: "종단간 데이터 경로 오류 (IOEDC)", desc_ko: "DRAM 캐시와 호스트 간 패리티 검증 실패 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(3), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 187, name: "Reported Uncorrectable Errors", name_ko: "보고된 복구 불가 오류", desc_ko: "하드웨어 ECC 복구 불가로 보고된 I/O 오류 총횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 188, name: "Command Timeout", name_ko: "명령 응답 시간 초과", desc_ko: "ATA 명령 제한 시간 초과 중단 횟수입니다.", decoder: SmartRawDecodeKind::U16Words, mode: SmartThresholdComparison::RawAbove, warn: Some(3), crit: Some(15), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 189, name: "High Fly Writes", name_ko: "헤드 고도 이상 기록", desc_ko: "헤드 부상 높이 이상 상태에서 쓰기가 감지된 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 190, name: "Airflow Temperature", name_ko: "내부 에어플로우 온도", desc_ko: "드라이브 내부 공기 흐름 센서 온도(°C)입니다.", decoder: SmartRawDecodeKind::TempMinMax, mode: SmartThresholdComparison::RawAbove, warn: Some(50), crit: Some(60), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 191, name: "G-Sense Error Rate", name_ko: "충격 센서 오류 횟수", desc_ko: "가속도계 충격 감지 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(10), crit: Some(100), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 192, name: "Unsafe Shutdown Count", name_ko: "비정상 전원 차단 / 긴급 파킹", desc_ko: "긴급 헤드 복귀 또는 비정상 전원 차단 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(100), crit: Some(500), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 193, name: "Load/Unload Cycle Count", name_ko: "헤드 로드/언로드 사이클", desc_ko: "헤드 램프-플래터 왕복 총 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(300000), crit: Some(600000), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 194, name: "Temperature Celsius", name_ko: "디스크 작동 온도", desc_ko: "내부 온도 센서 섭씨(°C) 측정치입니다.", decoder: SmartRawDecodeKind::TempMinMax, mode: SmartThresholdComparison::RawAbove, warn: Some(50), crit: Some(60), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 195, name: "Hardware ECC Recovered", name_ko: "하드웨어 ECC 복구 횟수", desc_ko: "하드웨어 ECC로 정정된 오류 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(40), crit: Some(20), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 196, name: "Reallocation Event Count", name_ko: "재할당 이벤트 횟수", desc_ko: "섹터 재할당 시도 총 이벤트 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(16), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 197, name: "Current Pending Sector Count", name_ko: "대기 중인 불안정 섹터 수", desc_ko: "읽기 불안정으로 재매핑 대기 중인 섹터 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(8), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 198, name: "Offline Uncorrectable Sector Count", name_ko: "오프라인 복구 불가 섹터 수", desc_ko: "읽기/쓰기 모두 실패한 영구 손상 섹터 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(5), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 199, name: "UltraDMA CRC Error Count", name_ko: "UDMA CRC 전송 오류", desc_ko: "SATA/USB 케이블·접촉 불량으로 인한 인터페이스 CRC 오류 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(5), crit: Some(50), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 200, name: "Multi-Zone Error Rate", name_ko: "다중 영역 쓰기 오류율", desc_ko: "섹터 쓰기 중 발생한 오류율입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 201, name: "Soft Read Error Rate", name_ko: "소프트 읽기 오류율", desc_ko: "트랙 이탈 등으로 인한 소프트웨어 읽기 오류입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(5), crit: Some(50), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 202, name: "Data Address Mark Errors / Lifetime Used", name_ko: "주소 마크 오류 / 잔여 수명", desc_ko: "주소 마크 오류 또는 Crucial 수명 사용률입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 210, name: "Vibration During Write / RAIN", name_ko: "쓰기 중 진동 / RAIN 복구", desc_ko: "진동 감지 또는 RAIN 패리티 복구 성공 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 212, name: "SATA PHY Error Count", name_ko: "SATA PHY 물리계층 오류", desc_ko: "물리 계층 통신 오류 누적 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(10), crit: Some(100), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 218, name: "CRC Error Count", name_ko: "CRC 전송 오류 횟수", desc_ko: "인터페이스 CRC 전송 오류 카운터입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(5), crit: Some(50), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 230, name: "Drive Life Protection / Wearout", name_ko: "수명 보호 상태 / 마모 지표", desc_ko: "드라이브 보호 상태 또는 SSD 마모 지표(%)입니다.", decoder: SmartRawDecodeKind::PercentLeft, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 231, name: "SSD Life Left", name_ko: "SSD 잔여 수명 (%)", desc_ko: "P/E 사이클·예비 블록 기반 잔여 수명 백분율(%)입니다.", decoder: SmartRawDecodeKind::PercentLeft, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 232, name: "Available Reserved Space", name_ko: "가용 예비 공간 (%)", desc_ko: "예비 블록 잔여 비율(%)입니다.", decoder: SmartRawDecodeKind::PercentLeft, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 233, name: "Media Wearout Indicator", name_ko: "미디어 마모 지표", desc_ko: "NAND 수명 잔여(100→0) 또는 플래시 기록량입니다.", decoder: SmartRawDecodeKind::PercentLeft, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 234, name: "Thermal Throttle / Erase Stats", name_ko: "열 스로틀링 / 소거 통계", desc_ko: "과열 스로틀링 상태 또는 플래시 통계입니다.", decoder: SmartRawDecodeKind::BitfieldHex, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 235, name: "POR Recovery Count", name_ko: "전원 상실 복구(POR) 횟수", desc_ko: "비정상 전원 차단 후 매핑 복구 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(50), crit: Some(300), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 240, name: "Head Flying Hours", name_ko: "헤드 비행 시간", desc_ko: "헤드가 플래터 위에서 부상 동작한 총 시간입니다.", decoder: SmartRawDecodeKind::HoursAndMs, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 241, name: "Total LBA Written", name_ko: "총 호스트 기록량", desc_ko: "드라이브에 기록된 누적 호스트 데이터량입니다.", decoder: SmartRawDecodeKind::Lba512B, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 242, name: "Total LBA Read", name_ko: "총 호스트 읽기량", desc_ko: "드라이브에서 읽힌 누적 호스트 데이터량입니다.", decoder: SmartRawDecodeKind::Lba512B, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 243, name: "Total LBAs Written Exp / NAND", name_ko: "확장 기록량 / NAND 쓰기량", desc_ko: "확장 호스트 기록 또는 실제 NAND 쓰기량입니다.", decoder: SmartRawDecodeKind::Lba512B, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 244, name: "Thermal Throttle / Avg Erase", name_ko: "확장 읽기 / 평균 소거 / 스로틀", desc_ko: "평균 소거 사이클 또는 열 스로틀링 상태입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 245, name: "Remaining Write Endurance", name_ko: "잔여 쓰기 내구도 / 최대 소거", desc_ko: "보증 쓰기 내구도 잔여율(%) 또는 최대 소거 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 246, name: "Cumulative Host Sectors Written", name_ko: "누적 호스트 쓰기 섹터", desc_ko: "호스트 기록 누적 512B 섹터 수입니다.", decoder: SmartRawDecodeKind::Lba512B, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 249, name: "NAND Writes (1GiB)", name_ko: "NAND 실제 기록량 (GiB)", desc_ko: "실제 NAND에 기록된 데이터량(GiB)입니다.", decoder: SmartRawDecodeKind::GiBUnits, mode: SmartThresholdComparison::RawAbove, warn: None, crit: None, eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 250, name: "Read Error Retry Rate", name_ko: "읽기 오류 재시도 횟수", desc_ko: "읽기 실패 후 재시도 누적 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(10), crit: Some(100), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 251, name: "Minimum Spares Remaining", name_ko: "최소 잔여 예비 블록 (%)", desc_ko: "최소 여유 채널 예비율입니다.", decoder: SmartRawDecodeKind::PercentLeft, mode: SmartThresholdComparison::NormalizedBelow, warn: Some(20), crit: Some(10), eval_by: SmartCheckEvaluateBy::Value },
    StandardSmartDef { id: 252, name: "Newly Added Bad Flash Block", name_ko: "신규 추가 불량 플래시 블록", desc_ko: "사용 중 새로 불량 판정된 NAND 블록 수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
    StandardSmartDef { id: 254, name: "Free Fall Protection", name_ko: "자유 낙하 보호 감지 횟수", desc_ko: "낙하 센서 작동 긴급 헤드 파킹 횟수입니다.", decoder: SmartRawDecodeKind::Integer, mode: SmartThresholdComparison::RawAbove, warn: Some(1), crit: Some(10), eval_by: SmartCheckEvaluateBy::RawValue },
];

pub fn format_human_bytes(bytes: u64) -> String {
    if bytes >= 1_000_000_000_000 {
        format!("{:.2} TB", bytes as f64 / 1_000_000_000_000.0)
    } else if bytes >= 1_000_000_000 {
        format!("{:.2} GB", bytes as f64 / 1_000_000_000.0)
    } else if bytes >= 1_000_000 {
        format!("{:.1} MB", bytes as f64 / 1_000_000.0)
    } else {
        format!("{} B", bytes)
    }
}

pub fn decode_smart_raw_48bit(
    raw_u64: u64,
    current_val: u8,
    decoder_kind: SmartRawDecodeKind,
    is_unknown: bool,
) -> SmartRaw48DecodeResult {
    let masked = raw_u64 & 0xFFFF_FFFF_FFFF;
    let bytes_le = [
        (masked & 0xFF) as u8,
        ((masked >> 8) & 0xFF) as u8,
        ((masked >> 16) & 0xFF) as u8,
        ((masked >> 24) & 0xFF) as u8,
        ((masked >> 32) & 0xFF) as u8,
        ((masked >> 40) & 0xFF) as u8,
    ];
    let [b0, b1, b2, b3, b4, b5] = bytes_le;
    let u32_lo = u32::from_le_bytes([b0, b1, b2, b3]);
    let u16_hi = u16::from_le_bytes([b4, b5]);
    let words = [
        u16::from_le_bytes([b0, b1]),
        u16::from_le_bytes([b2, b3]),
        u16::from_le_bytes([b4, b5]),
    ];

    let hex_bytes_le = format!("{:02X} {:02X} {:02X} {:02X} {:02X} {:02X}", b0, b1, b2, b3, b4, b5);
    let hex_bytes_be = format!("{:02X} {:02X} {:02X} {:02X} {:02X} {:02X}", b5, b4, b3, b2, b1, b0);
    let raw_hex_normalized = format!("0x{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}", b5, b4, b3, b2, b1, b0);

    let unit_summary = match decoder_kind {
        SmartRawDecodeKind::TempMinMax => {
            let curr = b0;
            let mut bounds = Vec::new();
            if b2 > 5 && b2 < 100 && b1 == 0 {
                bounds.push(b2);
            }
            if b4 > 5 && b4 < 100 && b3 == 0 {
                bounds.push(b4);
            }
            if bounds.len() == 2 {
                let min_t = bounds[0].min(bounds[1]);
                let max_t = bounds[0].max(bounds[1]);
                format!("{}°C (최저 {}°C / 최고 {}°C)", curr, min_t, max_t)
            } else if bounds.len() == 1 {
                if bounds[0] >= curr {
                    format!("{}°C (최고 {}°C)", curr, bounds[0])
                } else {
                    format!("{}°C (최저 {}°C)", curr, bounds[0])
                }
            } else {
                format!("{}°C", curr)
            }
        }
        SmartRawDecodeKind::Seagate48Bit => {
            format!("오류 {}건 · 연산 {}회", u16_hi, u32_lo)
        }
        SmartRawDecodeKind::HoursAndMs => {
            let hours = u32_lo;
            let days = hours as f64 / 24.0;
            if u16_hi > 0 {
                format!("{}시간 ({:.1}일) · 하위틱 {}", hours, days, u16_hi)
            } else {
                format!("{}시간 (약 {:.1}일)", hours, days)
            }
        }
        SmartRawDecodeKind::Milliseconds => {
            if masked >= 1000 {
                format!("{} ms ({:.2}초)", masked, masked as f64 / 1000.0)
            } else {
                format!("{} ms", masked)
            }
        }
        SmartRawDecodeKind::PercentLeft => {
            let pct = if b0 <= 100 { b0 } else { current_val };
            format!("{}% 잔여", pct)
        }
        SmartRawDecodeKind::Lba512B => {
            let total_bytes = masked.saturating_mul(512);
            format!("{} 섹터 ({})", masked, format_human_bytes(total_bytes))
        }
        SmartRawDecodeKind::GiBUnits => {
            if masked >= 1024 {
                format!("{} GiB ({:.2} TiB)", masked, masked as f64 / 1024.0)
            } else {
                format!("{} GiB", masked)
            }
        }
        SmartRawDecodeKind::MiBUnits => {
            if masked >= 1024 {
                format!("{} MiB ({:.2} GiB)", masked, masked as f64 / 1024.0)
            } else {
                format!("{} MiB", masked)
            }
        }
        SmartRawDecodeKind::Units32MiB => {
            let bytes = masked.saturating_mul(32 * 1024 * 1024);
            format!("{} × 32MiB ({})", masked, format_human_bytes(bytes))
        }
        SmartRawDecodeKind::U16Words => {
            format!("W0={} · W1={} · W2={}", words[0], words[1], words[2])
        }
        SmartRawDecodeKind::BitfieldHex => {
            format!("하위16={} (0x{:04X})", words[0], words[0])
        }
        SmartRawDecodeKind::Integer => format!("{}", masked),
    };

    let mut unknown_hints = Vec::new();
    if is_unknown {
        if masked == 0 {
            unknown_hints.push("카운터 0 (누적 이벤트 미발생 또는 비활성 지표)".to_string());
        } else {
            if words[1] > 0 || words[2] > 0 {
                unknown_hints.push(format!("16비트 분할 카운터 가능성 (W0={}, W1={}, W2={})", words[0], words[1], words[2]));
            }
            if u16_hi > 0 && u32_lo > 0 {
                unknown_hints.push(format!("상위16비트({}) + 하위32비트({}) 복합 지표 가능성", u16_hi, u32_lo));
            }
            if (15..=85).contains(&b0) && b1 == 0 && (10..=95).contains(&b2) && b3 == 0 {
                unknown_hints.push(format!("바이트별 온도/백분율 패킹 추정 (B0={}, B2={})", b0, b2));
            }
            if masked <= 0xFFFF_FFFF && unknown_hints.is_empty() {
                unknown_hints.push(format!("단일 32비트 누적 카운터 추정 ({})", u32_lo));
            }
        }
    }

    SmartRaw48DecodeResult {
        bytes_le,
        hex_bytes_le,
        hex_bytes_be,
        raw_hex_normalized,
        u48: masked,
        u32_lo,
        u16_hi,
        words,
        unit_summary,
        decoder_kind,
        unknown_hints,
    }
}

fn is_placeholder_native_name(raw_name: &str) -> bool {
    let lower = raw_name.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower == "vendor specific attribute"
        || lower == "vendor specific"
        || lower.starts_with("attribute 0x")
        || (lower.starts_with("attribute ") && lower.ends_with('h'))
}

pub fn resolve_smart_attribute_info(
    attr_id: u32,
    native_name: &str,
    current: u8,
    _worst: u8,
    _threshold: u8,
    raw_u64: u64,
    model: &str,
    firmware: &str,
    native_health_status: u32,
) -> ResolvedSmartAttributeInfo {
    let matched_rule = match_smart_drive_rule(model, model, firmware);
    let detected = detect_vendor(model, model, firmware);
    let vendor_key = if detected != StorageVendor::Generic {
        detected
    } else {
        matched_rule.as_ref().map(|r| r.vendor).unwrap_or(StorageVendor::Generic)
    };
    let hex_id = format!("0x{:02X}", attr_id.min(255));

    let def = STANDARD_SMART_DEFS.iter().find(|d| d.id == attr_id);
    let model_override = matched_rule
        .as_ref()
        .and_then(|r| r.attr_overrides.iter().find(|(id, _)| *id == attr_id).map(|(_, o)| o));
    let check_rule = matched_rule
        .as_ref()
        .and_then(|r| r.check_rules.iter().find(|cr| cr.attr_id == attr_id));

    let has_useful_native = !is_placeholder_native_name(native_name);

    let decoder_kind = model_override
        .and_then(|o| o.decoder)
        .or_else(|| def.map(|d| d.decoder))
        .unwrap_or(SmartRawDecodeKind::Integer);

    let is_unknown_catalog = def.is_none() && model_override.is_none() && !has_useful_native;
    let decoded_raw = decode_smart_raw_48bit(raw_u64, current, decoder_kind, is_unknown_catalog);

    let recommended_mode = model_override
        .and_then(|o| o.default_mode)
        .or_else(|| def.map(|d| d.mode))
        .unwrap_or(SmartThresholdComparison::RawAbove);
    let evaluate_by = check_rule
        .map(|cr| cr.evaluate_by)
        .or_else(|| model_override.and_then(|o| o.evaluate_by))
        .or_else(|| def.map(|d| d.eval_by))
        .unwrap_or(if recommended_mode == SmartThresholdComparison::NormalizedBelow {
            SmartCheckEvaluateBy::Value
        } else {
            SmartCheckEvaluateBy::RawValue
        });

    let recommended_warning = check_rule
        .and_then(|c| c.warning)
        .or_else(|| model_override.and_then(|o| o.default_warning))
        .or_else(|| def.and_then(|d| d.warn));
    let recommended_critical = check_rule
        .and_then(|c| c.critical)
        .or_else(|| model_override.and_then(|o| o.default_critical))
        .or_else(|| def.and_then(|d| d.crit));

    let (resolved_name, resolved_name_ko, description_ko, source_kind, source_label) =
        if let Some(ov) = model_override {
            let r = matched_rule.as_ref().unwrap();
            let fam_short = r.family_name.split('(').next().unwrap_or(r.family_name).trim();
            (
                ov.name.to_string(),
                ov.name_ko.to_string(),
                ov.description_ko.to_string(),
                SmartAttributeSourceKind::VendorSpecific,
                format!("{} ({})", r.reference_source, fam_short),
            )
        } else if let Some(d) = def {
            (
                d.name.to_string(),
                d.name_ko.to_string(),
                d.desc_ko.to_string(),
                SmartAttributeSourceKind::StandardAta,
                "표준 ATA DB".to_string(),
            )
        } else if has_useful_native {
            (
                native_name.to_string(),
                native_name.to_string(),
                "하드웨어 커널 보고 속성".to_string(),
                SmartAttributeSourceKind::StandardAta,
                "커널 보고".to_string(),
            )
        } else {
            let desc = if let Some(hint) = decoded_raw.unknown_hints.first() {
                format!("미확인 제조사 고유 지표 · {}", hint)
            } else {
                format!(
                    "표준 및 {} DB에 등록되지 않은 제조사 고유 속성입니다. 48비트 Hex 바이트 분해를 참고하세요.",
                    vendor_key.display_name_ko()
                )
            };
            (
                format!("Vendor Specific Attribute ({})", hex_id),
                format!("제조사 미확인 특화 속성 ({})", hex_id),
                desc,
                SmartAttributeSourceKind::UnknownVendor,
                "미확인 특화".to_string(),
            )
        };

    // Apply check_smartdb evaluation semantics
    let mut evaluated_status = native_health_status;
    let check_val = match evaluate_by {
        SmartCheckEvaluateBy::Value => current as u64,
        SmartCheckEvaluateBy::RawValue => decoded_raw.u48,
    };
    if let Some(crit) = recommended_critical {
        let is_crit = match recommended_mode {
            SmartThresholdComparison::NormalizedBelow => current > 0 && check_val <= crit,
            SmartThresholdComparison::RawAbove => check_val >= crit,
        };
        if is_crit {
            evaluated_status = 2;
        } else if let Some(warn) = recommended_warning {
            let is_warn = match recommended_mode {
                SmartThresholdComparison::NormalizedBelow => current > 0 && check_val <= warn,
                SmartThresholdComparison::RawAbove => check_val >= warn,
            };
            if is_warn && evaluated_status < 1 {
                evaluated_status = 1;
            }
        }
    } else if let Some(warn) = recommended_warning {
        let is_warn = match recommended_mode {
            SmartThresholdComparison::NormalizedBelow => current > 0 && check_val <= warn,
            SmartThresholdComparison::RawAbove => check_val >= warn,
        };
        if is_warn && evaluated_status < 1 {
            evaluated_status = 1;
        }
    }

    ResolvedSmartAttributeInfo {
        attribute_id: attr_id,
        hex_id,
        resolved_name,
        resolved_name_ko,
        description_ko,
        source_kind,
        source_label,
        vendor_key,
        vendor_display_name: vendor_key.display_name_ko(),
        is_unknown: source_kind == SmartAttributeSourceKind::UnknownVendor,
        is_vendor_specific_match: model_override.is_some(),
        evaluate_by,
        matched_family: matched_rule.as_ref().map(|r| r.family_name.to_string()),
        matched_controller: matched_rule.as_ref().map(|r| r.controller_or_arch.to_string()),
        matched_source: matched_rule.as_ref().map(|r| r.reference_source.to_string()),
        decoded_raw,
        recommended_mode,
        recommended_warning,
        recommended_critical,
        evaluated_status,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_all_major_families() {
        assert_eq!(
            match_smart_drive_rule("ST4000VN008-2DR166", "ST4000VN008", "").map(|m| m.id),
            Some("seagate-mechanical-hdd")
        );
        assert_eq!(
            match_smart_drive_rule("Samsung SSD 870 EVO 1TB", "Samsung SSD 870 EVO", "").map(|m| m.id),
            Some("samsung-consumer-sata-ssd")
        );
        assert_eq!(
            match_smart_drive_rule("SAMSUNG MZ7LH960HAJR-00005", "MZ7LH960", "").map(|m| m.id),
            Some("samsung-datacenter-pm-sm")
        );
        assert_eq!(
            match_smart_drive_rule("CT500MX500SSD1", "Crucial MX500", "").map(|m| m.id),
            Some("crucial-micron-mx-enterprise")
        );
        assert_eq!(
            match_smart_drive_rule("KINGSTON SA400S37480G", "SA400", "").map(|m| m.id),
            Some("kingston-phison-sata-ssd")
        );
        assert_eq!(
            match_smart_drive_rule("TOSHIBA HK4R-1920", "HK4R", "").map(|m| m.id),
            Some("toshiba-kioxia-enterprise-hk-ssd")
        );
        assert_eq!(
            match_smart_drive_rule("INTEL SSDSC2BB480G7", "SSDSC2BB480G7", "").map(|m| m.id),
            Some("intel-solidigm-sata-ssd")
        );
        assert_eq!(
            match_smart_drive_rule("SK hynix SC311 SATA 256GB", "SC311", "").map(|m| m.id),
            Some("sk-hynix-sata-ssd")
        );
        assert_eq!(
            match_smart_drive_rule("WDS500G2B0A-00SM50", "WDS500G2B0A", "").map(|m| m.id),
            Some("wd-sandisk-sata-ssd")
        );
    }

    #[test]
    fn decodes_48bit_raw_modes_accurately() {
        // Seagate 48-bit: upper 16 = 0x0002 (errors=2), lower 32 = 1_000_000 (0x000F4240)
        let raw = (2u64 << 32) | 1_000_000u64;
        let dec = decode_smart_raw_48bit(raw, 80, SmartRawDecodeKind::Seagate48Bit, false);
        assert_eq!(dec.u16_hi, 2);
        assert_eq!(dec.u32_lo, 1_000_000);
        assert!(dec.unit_summary.contains("오류 2건"));
        assert!(dec.unit_summary.contains("연산 1000000회"));

        // Temp min/max: curr=37 (0x25), b2=24 (0x18), b4=52 (0x34)
        let temp_raw = 37u64 | (24u64 << 16) | (52u64 << 32);
        let tdec = decode_smart_raw_48bit(temp_raw, 63, SmartRawDecodeKind::TempMinMax, false);
        assert!(tdec.unit_summary.contains("37°C"));
        assert!(tdec.unit_summary.contains("최저 24°C"));
        assert!(tdec.unit_summary.contains("최고 52°C"));

        // Unknown hints check
        let unk = decode_smart_raw_48bit(0x0001_0002_0003, 100, SmartRawDecodeKind::Integer, true);
        assert!(!unk.unknown_hints.is_empty());
    }

    #[test]
    fn resolves_seagate_raw_read_error_rate_by_value() {
        let info = resolve_smart_attribute_info(
            1,
            "Raw Read Error Rate",
            82,
            79,
            6,
            (0x0000u64 << 32) | 184_500_000u64,
            "ST4000VN008-2DR166",
            "SC60",
            0,
        );
        assert_eq!(info.evaluate_by, SmartCheckEvaluateBy::Value);
        assert_eq!(info.evaluated_status, 0); // Current=82 > warn=55 => Healthy despite huge raw counter
        assert_eq!(info.vendor_key, StorageVendor::Seagate);
    }
}
