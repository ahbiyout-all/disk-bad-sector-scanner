use std::path::PathBuf;

fn main() {
    let manifest_rel = "../../../src-tauri/app.manifest";
    println!("cargo:rerun-if-changed={manifest_rel}");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let base = std::env::var_os("CARGO_MANIFEST_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let raw_manifest = base.join(manifest_rel);
        let resolved = std::fs::canonicalize(&raw_manifest).unwrap_or(raw_manifest);
        let resolved_str = resolved.to_string_lossy();
        let clean_path = resolved_str.strip_prefix(r"\\?\").unwrap_or(&resolved_str);
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{clean_path}");
    }
}
