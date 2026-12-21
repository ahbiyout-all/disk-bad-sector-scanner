#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Disk Bad Sector Scanner - Ultra-Lightweight WinPE Lite Native Executable
//! Zero WebView2 / GPU Driver Dependencies. Supports Mode 1 (Single Static EXE) & Mode 2 (6-DLL Accelerated).

mod sw_rasterizer;
mod ui;
mod win32_host;

use std::env;

use disksentinel_core::recovery_core::run_headless_batch_verify_json;

const APP_VERSION: &str = "4.7.8";

fn attach_parent_console_if_cli() {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn AttachConsole(dw_process_id: u32) -> i32;
        }
        unsafe {
            // ATTACH_PARENT_PROCESS = 0xFFFFFFFF
            let _ = AttachConsole(0xFFFF_FFFF);
        }
    }
}

fn print_help() {
    println!("===================================================================");
    println!(
        "  Disk Bad Sector Scanner WinPE Lite v{} (Pure-Rust Native GUI)",
        APP_VERSION
    );
    println!("  Zero WebView2 / Zero GPU Driver Requirements");
    println!("===================================================================");
    println!("Usage:");
    println!("  DiskBadSectorScanner_WinPE_Lite.exe [OPTIONS]");
    println!();
    println!("Options:");
    println!("  --gui                             Launch Ultra-Lightweight WinPE GUI (Default)");
    println!("  --batch --action quick-verify     Run headless physical drive health verification");
    println!("          [--drive N] [--format json] [--out <report.json>]");
    println!("  --scan [N]                        Run quick verification on drive N and print JSON");
    println!("  -v, --version                     Print version and exit");
    println!("  -h, --help                        Show help and exit");
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();

    if args.iter().any(|a| a == "-v" || a == "--version") {
        attach_parent_console_if_cli();
        println!(
            "Disk Bad Sector Scanner WinPE Lite v{} (Pure-Rust Native GUI + Optional 6-DLL Accelerator)",
            APP_VERSION
        );
        return;
    }

    if args.iter().any(|a| a == "-h" || a == "--help") {
        attach_parent_console_if_cli();
        print_help();
        return;
    }

    if args.iter().any(|a| a == "--batch") {
        attach_parent_console_if_cli();
        let mut drive_filter: Option<u32> = None;
        let mut out_path: Option<String> = None;
        let mut i = 0usize;
        while i < args.len() {
            if args[i] == "--drive" && i + 1 < args.len() {
                drive_filter = args[i + 1].parse::<u32>().ok();
                i += 1;
            } else if args[i] == "--out" && i + 1 < args.len() {
                out_path = Some(args[i + 1].clone());
                i += 1;
            }
            i += 1;
        }
        let json = run_headless_batch_verify_json(drive_filter);
        if let Some(ref p) = out_path {
            if let Err(e) = std::fs::write(p, json.as_bytes()) {
                eprintln!("[ERROR] Failed to write batch JSON to {}: {}", p, e);
            }
        }
        println!("{}", json);
        return;
    }

    if let Some(pos) = args.iter().position(|a| a == "--scan") {
        attach_parent_console_if_cli();
        let drive_idx = args.get(pos + 1).and_then(|s| s.parse::<u32>().ok());
        let json = run_headless_batch_verify_json(drive_idx);
        println!("{}", json);
        return;
    }

    let app = ui::WinpeLiteApp::new();
    win32_host::run_native_window(
        &format!("Disk Bad Sector Scanner v{} — WinPE Lite", APP_VERSION),
        1280,
        820,
        app,
    );
}
