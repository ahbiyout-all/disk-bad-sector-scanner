use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=../../src-tauri/app.manifest");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest = std::fs::canonicalize("../../src-tauri/app.manifest")
            .unwrap_or_else(|_| PathBuf::from("../../src-tauri/app.manifest"));
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
            manifest.to_string_lossy()
        );
    }
}
