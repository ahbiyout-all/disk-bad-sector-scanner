//! Native Win32 Window Host + Dynamic WinPE Korean/Monospace Font Loader + Win32 File/Folder/Clipboard APIs
//! Zero winit/glow/wgpu/WebView2 dependencies — uses CreateWindowExW + StretchDIBits.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::sw_rasterizer::SoftwareRasterizer;

static DEVICE_CHANGE_EPOCH: AtomicU64 = AtomicU64::new(0);
static CJK_FONT_LOADED: AtomicBool = AtomicBool::new(false);

pub trait Win32EguiApp {
    fn init(&mut self, ctx: &egui::Context);
    fn update(&mut self, ctx: &egui::Context, host: &Win32HostServices);
}

#[derive(Clone, Copy)]
pub struct Win32HostServices {
    #[cfg(windows)]
    hwnd: windows_sys::Win32::Foundation::HWND,
    #[cfg(not(windows))]
    _dummy: (),
}

impl Win32HostServices {
    pub fn device_change_epoch(&self) -> u64 {
        DEVICE_CHANGE_EPOCH.load(Ordering::Relaxed)
    }

    pub fn has_cjk_font(&self) -> bool {
        CJK_FONT_LOADED.load(Ordering::Relaxed)
    }

    pub fn pick_open_file(&self, title: &str, filter_pairs: &[(&str, &str)]) -> Option<PathBuf> {
        #[cfg(windows)]
        {
            pick_file_dialog_win32(self.hwnd, title, filter_pairs, false)
        }
        #[cfg(not(windows))]
        {
            let _ = (title, filter_pairs);
            None
        }
    }

    pub fn pick_save_file(
        &self,
        title: &str,
        default_name: &str,
        filter_pairs: &[(&str, &str)],
    ) -> Option<PathBuf> {
        #[cfg(windows)]
        {
            pick_save_dialog_win32(self.hwnd, title, default_name, filter_pairs)
        }
        #[cfg(not(windows))]
        {
            let _ = (title, default_name, filter_pairs);
            None
        }
    }

    pub fn pick_folder(&self, title: &str) -> Option<PathBuf> {
        #[cfg(windows)]
        {
            pick_folder_dialog_win32(self.hwnd, title)
        }
        #[cfg(not(windows))]
        {
            let _ = title;
            None
        }
    }

    #[allow(dead_code)]
    pub fn set_clipboard_text(&self, text: &str) {
        #[cfg(windows)]
        clipboard_set_win32(self.hwnd, text);
        #[cfg(not(windows))]
        let _ = text;
    }

    #[allow(dead_code)]
    pub fn get_clipboard_text(&self) -> Option<String> {
        #[cfg(windows)]
        {
            clipboard_get_win32(self.hwnd)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }
}

pub fn load_system_fonts(ctx: &egui::Context) -> bool {
    let mut fonts = egui::FontDefinitions::default();
    let mut loaded_names: Vec<String> = Vec::new();
    let mut mono_names: Vec<String> = Vec::new();

    let mut dirs = Vec::new();
    if let Ok(exe_p) = std::env::current_exe() {
        if let Some(exe_dir) = exe_p.parent() {
            dirs.push(exe_dir.join("Fonts"));
            dirs.push(exe_dir.to_path_buf());
        }
    }
    if let Ok(sr) = std::env::var("SystemRoot") {
        dirs.push(PathBuf::from(sr).join("Fonts"));
    }
    dirs.push(PathBuf::from(r"X:\Windows\Fonts"));
    dirs.push(PathBuf::from(r"C:\Windows\Fonts"));
    // In WinPE, offline Windows OS partition is often shifted to D:\, E:\, F:\ ... Z:\
    for letter in b'D'..=b'Z' {
        if letter == b'X' {
            continue;
        }
        let cand = PathBuf::from(format!("{}:\\Windows\\Fonts", letter as char));
        if cand.is_dir() {
            dirs.push(cand);
        }
    }

    let candidates = [
        ("malgun", "malgun.ttf", false, true),
        ("malgunbd", "malgunbd.ttf", false, true),
        ("gulim", "gulim.ttc", false, true),
        ("batang", "batang.ttc", false, true),
        ("nanum", "NanumGothic.ttf", false, true),
        ("notokr_ttf", "NotoSansKR-Regular.ttf", false, true),
        ("notokr_otf", "NotoSansKR-Regular.otf", false, true),
        ("segoeui", "segoeui.ttf", false, false),
        ("consola", "consola.ttf", true, false),
    ];

    let mut has_cjk = false;
    for (id, file, is_mono, is_cjk) in candidates {
        if fonts.font_data.contains_key(id) {
            continue;
        }
        for d in &dirs {
            let path = d.join(file);
            if path.is_file() {
                if let Ok(bytes) = std::fs::read(&path) {
                    if !bytes.is_empty() {
                        fonts
                            .font_data
                            .insert(id.to_string(), egui::FontData::from_owned(bytes));
                        if is_mono {
                            mono_names.push(id.to_string());
                        } else {
                            loaded_names.push(id.to_string());
                        }
                        if is_cjk {
                            has_cjk = true;
                        }
                        break;
                    }
                }
            }
        }
    }

    if !loaded_names.is_empty() {
        if let Some(prop) = fonts.families.get_mut(&egui::FontFamily::Proportional) {
            let mut new_list = loaded_names.clone();
            new_list.append(prop);
            *prop = new_list;
        }
    }
    if !mono_names.is_empty() || !loaded_names.is_empty() {
        if let Some(mono) = fonts.families.get_mut(&egui::FontFamily::Monospace) {
            let mut new_list = mono_names;
            // Ensure Korean glyphs render in Monospace hex/log views too
            for kn in &loaded_names {
                if !new_list.contains(kn) {
                    new_list.push(kn.clone());
                }
            }
            new_list.append(mono);
            *mono = new_list;
        }
    }

    CJK_FONT_LOADED.store(has_cjk, Ordering::Relaxed);
    ctx.set_fonts(fonts);
    has_cjk
}

#[cfg(not(windows))]
pub fn run_native_window<A: Win32EguiApp>(title: &str, _w: i32, _h: i32, mut app: A) {
    let ctx = egui::Context::default();
    let _ = load_system_fonts(&ctx);
    app.init(&ctx);
    let host = Win32HostServices { _dummy: () };
    let _ = ctx.run(egui::RawInput::default(), |c| app.update(c, &host));
    println!(
        "[WinPE Lite] '{}' GUI requires Windows Win32 host (non-Windows build verified).",
        title
    );
}

#[cfg(windows)]
pub fn run_native_window<A: Win32EguiApp>(
    title: &str,
    initial_w: i32,
    initial_h: i32,
    mut app: A,
) {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::time::Instant;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, EndPaint, GetDC, InvalidateRect, ReleaseDC, StretchDIBits, UpdateWindow,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, PAINTSTRUCT, SRCCOPY,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryA};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_BACK, VK_CONTROL, VK_DELETE,
        VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_LEFT, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN,
        VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClientRect, LoadCursorW,
        PeekMessageW, PostQuitMessage, RegisterClassExW, SetCursor, ShowWindow, TranslateMessage,
        CS_HREDRAW, CS_VREDRAW, CW_USEDEFAULT, IDC_ARROW, IDC_HAND, IDC_IBEAM,
        IDC_SIZENS, IDC_SIZEWE, MSG, PM_REMOVE, SW_SHOW, WM_CHAR, WM_CLOSE, WM_DESTROY,
        WM_ERASEBKGND, WM_KEYDOWN, WM_KEYUP, WM_KILLFOCUS, WM_LBUTTONDOWN, WM_LBUTTONUP,
        WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_PAINT, WM_RBUTTONDOWN,
        WM_RBUTTONUP, WM_SIZE, WM_SYSKEYDOWN, WM_SYSKEYUP, WNDCLASSEXW, WS_OVERLAPPEDWINDOW,
    };

    #[link(name = "kernel32")]
    extern "system" {
        fn FreeLibrary(h_lib_module: isize) -> i32;
    }

    // Enable Per-Monitor DPI awareness dynamically so Windows 7 / early WinPE never fail linking
    unsafe {
        let h_u32 = LoadLibraryA(b"user32.dll\0".as_ptr());
        if h_u32 != 0 {
            if let Some(p) = GetProcAddress(h_u32, b"SetProcessDpiAwarenessContext\0".as_ptr()) {
                type Pfn = unsafe extern "system" fn(isize) -> i32;
                let f: Pfn = std::mem::transmute(p);
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                let _ = f(-4isize);
            }
            FreeLibrary(h_u32);
        }
    }

    struct HostState {
        ctx: egui::Context,
        raster: SoftwareRasterizer,
        events: Vec<egui::Event>,
        modifiers: egui::Modifiers,
        surrogate_hi: Option<u16>,
        ppp: f32,
        width_px: usize,
        height_px: usize,
        running: bool,
        dirty: bool,
        mouse_tracked: bool,
        start_time: Instant,
    }

    thread_local! {
        static HOST_TLS: RefCell<Option<HostState>> = const { RefCell::new(None) };
    }

    fn query_dpi_scale(hwnd: HWND) -> f32 {
        unsafe {
            let h_u32 = LoadLibraryA(b"user32.dll\0".as_ptr());
            if h_u32 != 0 {
                if let Some(p) = GetProcAddress(h_u32, b"GetDpiForWindow\0".as_ptr()) {
                    type Pfn = unsafe extern "system" fn(HWND) -> u32;
                    let f: Pfn = std::mem::transmute(p);
                    let dpi = f(hwnd);
                    FreeLibrary(h_u32);
                    if dpi >= 96 {
                        return (dpi as f32 / 96.0).clamp(1.0, 3.0);
                    }
                    return 1.0;
                }
                FreeLibrary(h_u32);
            }
        }
        1.0
    }

    fn current_modifiers() -> egui::Modifiers {
        unsafe {
            let ctrl = (GetKeyState(VK_CONTROL as i32) as u16 & 0x8000) != 0;
            let shift = (GetKeyState(VK_SHIFT as i32) as u16 & 0x8000) != 0;
            let alt = (GetKeyState(VK_MENU as i32) as u16 & 0x8000) != 0;
            egui::Modifiers {
                alt,
                ctrl,
                shift,
                mac_cmd: false,
                command: ctrl,
            }
        }
    }

    fn map_vk_to_egui(vk: u16) -> Option<egui::Key> {
        Some(match vk {
            x if x == VK_DOWN => egui::Key::ArrowDown,
            x if x == VK_LEFT => egui::Key::ArrowLeft,
            x if x == VK_RIGHT => egui::Key::ArrowRight,
            x if x == VK_UP => egui::Key::ArrowUp,
            x if x == VK_ESCAPE => egui::Key::Escape,
            x if x == VK_TAB => egui::Key::Tab,
            x if x == VK_BACK => egui::Key::Backspace,
            x if x == VK_RETURN => egui::Key::Enter,
            x if x == VK_SPACE => egui::Key::Space,
            x if x == VK_HOME => egui::Key::Home,
            x if x == VK_END => egui::Key::End,
            x if x == VK_DELETE => egui::Key::Delete,
            x if x == VK_PRIOR => egui::Key::PageUp,
            x if x == VK_NEXT => egui::Key::PageDown,
            0x74 => egui::Key::F5, // VK_F5
            0x30..=0x39 => match vk {
                0x30 => egui::Key::Num0,
                0x31 => egui::Key::Num1,
                0x32 => egui::Key::Num2,
                0x33 => egui::Key::Num3,
                0x34 => egui::Key::Num4,
                0x35 => egui::Key::Num5,
                0x36 => egui::Key::Num6,
                0x37 => egui::Key::Num7,
                0x38 => egui::Key::Num8,
                _ => egui::Key::Num9,
            },
            0x41..=0x5A => match vk {
                0x41 => egui::Key::A,
                0x43 => egui::Key::C,
                0x56 => egui::Key::V,
                0x58 => egui::Key::X,
                0x5A => egui::Key::Z,
                _ => return None,
            },
            _ => return None,
        })
    }

    fn present_framebuffer(hdc: windows_sys::Win32::Graphics::Gdi::HDC, raster: &SoftwareRasterizer) {
        if raster.width == 0 || raster.height == 0 || raster.framebuffer.is_empty() {
            return;
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: raster.width as i32,
                biHeight: -(raster.height as i32), // Top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [unsafe { std::mem::zeroed() }],
        };
        unsafe {
            StretchDIBits(
                hdc,
                0,
                0,
                raster.width as i32,
                raster.height as i32,
                0,
                0,
                raster.width as i32,
                raster.height as i32,
                raster.framebuffer.as_ptr() as *const c_void,
                &bmi,
                DIB_RGB_COLORS,
                SRCCOPY,
            );
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let lp_x = (lparam & 0xFFFF) as i16 as f32;
        let lp_y = ((lparam >> 16) & 0xFFFF) as i16 as f32;

        match msg {
            WM_ERASEBKGND => 1,
            WM_CLOSE | WM_DESTROY => {
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        st.running = false;
                    }
                });
                PostQuitMessage(0);
                0
            }
            WM_SIZE => {
                let mut rc: RECT = std::mem::zeroed();
                GetClientRect(hwnd, &mut rc);
                let w = (rc.right - rc.left).max(1) as usize;
                let h = (rc.bottom - rc.top).max(1) as usize;
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        st.width_px = w;
                        st.height_px = h;
                        st.ppp = query_dpi_scale(hwnd);
                        st.dirty = true;
                    }
                });
                InvalidateRect(hwnd, std::ptr::null(), 0);
                0
            }
            WM_PAINT => {
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                let hdc = BeginPaint(hwnd, &mut ps);
                HOST_TLS.with(|cell| {
                    if let Some(ref st) = *cell.borrow() {
                        present_framebuffer(hdc, &st.raster);
                    }
                });
                EndPaint(hwnd, &ps);
                0
            }
            WM_MOUSEMOVE => {
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        if !st.mouse_tracked {
                            let mut tme = TRACKMOUSEEVENT {
                                cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                                dwFlags: TME_LEAVE,
                                hwndTrack: hwnd,
                                dwHoverTime: 0,
                            };
                            TrackMouseEvent(&mut tme);
                            st.mouse_tracked = true;
                        }
                        let pos = egui::pos2(lp_x / st.ppp, lp_y / st.ppp);
                        st.events.push(egui::Event::PointerMoved(pos));
                        st.dirty = true;
                    }
                });
                0
            }
            // WM_MOUSELEAVE = 0x02A3
            0x02A3 => {
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        st.mouse_tracked = false;
                        st.events.push(egui::Event::PointerGone);
                        st.dirty = true;
                    }
                });
                0
            }
            WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP | WM_MBUTTONDOWN
            | WM_MBUTTONUP => {
                let (btn, pressed) = match msg {
                    WM_LBUTTONDOWN => (egui::PointerButton::Primary, true),
                    WM_LBUTTONUP => (egui::PointerButton::Primary, false),
                    WM_RBUTTONDOWN => (egui::PointerButton::Secondary, true),
                    WM_RBUTTONUP => (egui::PointerButton::Secondary, false),
                    WM_MBUTTONDOWN => (egui::PointerButton::Middle, true),
                    _ => (egui::PointerButton::Middle, false),
                };
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        let mods = current_modifiers();
                        st.modifiers = mods;
                        let pos = egui::pos2(lp_x / st.ppp, lp_y / st.ppp);
                        st.events.push(egui::Event::PointerButton {
                            pos,
                            button: btn,
                            pressed,
                            modifiers: mods,
                        });
                        st.dirty = true;
                    }
                });
                0
            }
            WM_MOUSEWHEEL => {
                let delta_y = ((wparam >> 16) as i16 as f32 / 120.0) * 36.0;
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        let mods = current_modifiers();
                        st.modifiers = mods;
                        st.events.push(egui::Event::MouseWheel {
                            unit: egui::MouseWheelUnit::Point,
                            delta: egui::vec2(0.0, delta_y),
                            modifiers: mods,
                        });
                        st.dirty = true;
                    }
                });
                0
            }
            WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP => {
                let pressed = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN);
                let vk = (wparam & 0xFFFF) as u16;
                let mods = current_modifiers();
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        st.modifiers = mods;
                        if pressed && mods.ctrl {
                            if vk == 0x43 {
                                st.events.push(egui::Event::Copy);
                            } else if vk == 0x58 {
                                st.events.push(egui::Event::Cut);
                            } else if vk == 0x56 {
                                if let Some(txt) = clipboard_get_win32(hwnd) {
                                    st.events.push(egui::Event::Paste(txt));
                                }
                            }
                        }
                        if let Some(key) = map_vk_to_egui(vk) {
                            st.events.push(egui::Event::Key {
                                key,
                                physical_key: Some(key),
                                pressed,
                                repeat: false,
                                modifiers: mods,
                            });
                            st.dirty = true;
                        }
                    }
                });
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_CHAR => {
                let code = (wparam & 0xFFFF) as u16;
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        if (0xD800..=0xDBFF).contains(&code) {
                            st.surrogate_hi = Some(code);
                        } else if (0xDC00..=0xDFFF).contains(&code) {
                            if let Some(hi) = st.surrogate_hi.take() {
                                if let Some(ch) = String::from_utf16(&[hi, code])
                                    .ok()
                                    .and_then(|s| s.chars().next())
                                {
                                    st.events.push(egui::Event::Text(ch.to_string()));
                                    st.dirty = true;
                                }
                            }
                        } else {
                            st.surrogate_hi = None;
                            if code >= 0x20 && code != 0x7F {
                                if let Some(ch) = char::from_u32(code as u32) {
                                    st.events.push(egui::Event::Text(ch.to_string()));
                                    st.dirty = true;
                                }
                            }
                        }
                    }
                });
                0
            }
            WM_KILLFOCUS => {
                HOST_TLS.with(|cell| {
                    if let Some(ref mut st) = *cell.borrow_mut() {
                        st.events.push(egui::Event::WindowFocused(false));
                    }
                });
                0
            }
            // WM_DEVICECHANGE = 0x0219 (DBT_DEVICEARRIVAL=0x8000, DBT_DEVICEREMOVECOMPLETE=0x8004, DBT_DEVNODES_CHANGED=0x0007)
            0x0219 => {
                let ev = (wparam & 0xFFFF) as u32;
                if matches!(ev, 0x8000 | 0x8004 | 0x0007) {
                    DEVICE_CHANGE_EPOCH.fetch_add(1, Ordering::Relaxed);
                    HOST_TLS.with(|cell| {
                        if let Some(ref mut st) = *cell.borrow_mut() {
                            st.dirty = true;
                        }
                    });
                }
                1
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    let hinst = unsafe { GetModuleHandleW(std::ptr::null()) };
    let class_w: Vec<u16> = "DiskSentinelWinPELiteWnd\0".encode_utf16().collect();
    let title_w: Vec<u16> = format!("{}\0", title).encode_utf16().collect();

    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: CS_HREDRAW | CS_VREDRAW,
        lpfnWndProc: Some(wnd_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinst,
        hIcon: 0,
        hCursor: unsafe { LoadCursorW(0, IDC_ARROW) },
        hbrBackground: 0,
        lpszMenuName: std::ptr::null(),
        lpszClassName: class_w.as_ptr(),
        hIconSm: 0,
    };
    unsafe { RegisterClassExW(&wc) };

    // Query monitor work area dynamically via SPI_GETWORKAREA (0x0030) so WinPE 800x600 / 1024x768 VGA displays never clip
    let mut work_rc = RECT {
        left: 0,
        top: 0,
        right: initial_w,
        bottom: initial_h,
    };
    unsafe {
        let h_u32 = LoadLibraryA(b"user32.dll\0".as_ptr());
        if h_u32 != 0 {
            if let Some(p) = GetProcAddress(h_u32, b"SystemParametersInfoW\0".as_ptr()) {
                type PfnSpi = unsafe extern "system" fn(u32, u32, *mut RECT, u32) -> i32;
                let spi: PfnSpi = std::mem::transmute(p);
                let mut queried = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if spi(0x0030, 0, &mut queried, 0) != 0
                    && queried.right > queried.left
                    && queried.bottom > queried.top
                {
                    work_rc = queried;
                }
            }
            FreeLibrary(h_u32);
        }
    }
    let work_w = (work_rc.right - work_rc.left).max(640);
    let work_h = (work_rc.bottom - work_rc.top).max(480);
    let clamped_w = initial_w.min((work_w - 8).max(640));
    let clamped_h = initial_h.min((work_h - 8).max(480));
    let win_x = work_rc.left + ((work_w - clamped_w) / 2).max(0);
    let win_y = work_rc.top + ((work_h - clamped_h) / 2).max(0);

    let hwnd = unsafe {
        CreateWindowExW(
            0,
            class_w.as_ptr(),
            title_w.as_ptr(),
            WS_OVERLAPPEDWINDOW,
            win_x,
            win_y,
            clamped_w,
            clamped_h,
            0,
            0,
            hinst,
            std::ptr::null(),
        )
    };
    if hwnd == 0 {
        return;
    }

    let ctx = egui::Context::default();
    let _ = load_system_fonts(&ctx);
    app.init(&ctx);

    let mut rc: RECT = unsafe { std::mem::zeroed() };
    unsafe { GetClientRect(hwnd, &mut rc) };
    let init_w = (rc.right - rc.left).max(1) as usize;
    let init_h = (rc.bottom - rc.top).max(1) as usize;

    HOST_TLS.with(|cell| {
        *cell.borrow_mut() = Some(HostState {
            ctx: ctx.clone(),
            raster: SoftwareRasterizer::new(),
            events: Vec::new(),
            modifiers: egui::Modifiers::NONE,
            surrogate_hi: None,
            ppp: query_dpi_scale(hwnd),
            width_px: init_w,
            height_px: init_h,
            running: true,
            dirty: true,
            mouse_tracked: false,
            start_time: Instant::now(),
        });
    });

    unsafe {
        // SW_MAXIMIZE = 3 for small WinPE basic VGA displays (<= 1040x760)
        let show_cmd = if work_w <= 1040 || work_h <= 760 { 3 } else { SW_SHOW };
        ShowWindow(hwnd, show_cmd);
        UpdateWindow(hwnd);
    }

    let host_svc = Win32HostServices { hwnd };
    let mut msg: MSG = unsafe { std::mem::zeroed() };
    let mut last_tick = Instant::now();

    loop {
        while unsafe { PeekMessageW(&mut msg, 0, 0, 0, PM_REMOVE) } != 0 {
            if msg.message == 0x0012 {
                // WM_QUIT
                return;
            }
            unsafe {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }

        let still_running = HOST_TLS.with(|cell| cell.borrow().as_ref().map(|s| s.running).unwrap_or(false));
        if !still_running {
            break;
        }

        let periodic_tick = last_tick.elapsed().as_millis() >= 33;
        let should_render = HOST_TLS.with(|cell| {
            cell.borrow()
                .as_ref()
                .map(|s| s.dirty || periodic_tick)
                .unwrap_or(false)
        });

        if should_render {
            last_tick = Instant::now();
            let mut cursor_icon = egui::CursorIcon::Default;
            let mut copy_text: Option<String> = None;

            HOST_TLS.with(|cell| {
                let mut borrow = cell.borrow_mut();
                let Some(ref mut st) = *borrow else { return };

                let raw = egui::RawInput {
                    screen_rect: Some(egui::Rect::from_min_size(
                        egui::Pos2::ZERO,
                        egui::vec2(st.width_px as f32 / st.ppp, st.height_px as f32 / st.ppp),
                    )),
                    time: Some(st.start_time.elapsed().as_secs_f64()),
                    modifiers: st.modifiers,
                    events: std::mem::take(&mut st.events),
                    ..Default::default()
                };

                let full_out = st.ctx.run(raw, |c| {
                    app.update(c, &host_svc);
                });

                st.raster.update_textures(&full_out.textures_delta);
                let clipped = st
                    .ctx
                    .tessellate(full_out.shapes, st.ppp);
                st.raster
                    .render(st.width_px, st.height_px, st.ppp, 0x0009_0D16, &clipped);

                cursor_icon = full_out.platform_output.cursor_icon;
                if !full_out.platform_output.copied_text.is_empty() {
                    copy_text = Some(full_out.platform_output.copied_text.clone());
                }

                let repaint_now = full_out
                    .viewport_output
                    .get(&egui::ViewportId::ROOT)
                    .map(|v| v.repaint_delay.is_zero())
                    .unwrap_or(false);
                st.dirty = repaint_now;

                unsafe {
                    let hdc = GetDC(hwnd);
                    if hdc != 0 {
                        present_framebuffer(hdc, &st.raster);
                        ReleaseDC(hwnd, hdc);
                    }
                }
            });

            if let Some(txt) = copy_text {
                clipboard_set_win32(hwnd, &txt);
            }
            unsafe {
                let win_cur = match cursor_icon {
                    egui::CursorIcon::Text => IDC_IBEAM,
                    egui::CursorIcon::PointingHand => IDC_HAND,
                    egui::CursorIcon::ResizeHorizontal => IDC_SIZEWE,
                    egui::CursorIcon::ResizeVertical => IDC_SIZENS,
                    _ => IDC_ARROW,
                };
                SetCursor(LoadCursorW(0, win_cur));
            }
        } else {
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
    }
}

#[cfg(windows)]
fn build_filter_wide(filter_pairs: &[(&str, &str)]) -> Vec<u16> {
    let mut s = String::new();
    for (desc, pat) in filter_pairs {
        s.push_str(desc);
        s.push('\0');
        s.push_str(pat);
        s.push('\0');
    }
    s.push('\0');
    s.encode_utf16().collect()
}

#[cfg(windows)]
fn pick_file_dialog_win32(
    hwnd: windows_sys::Win32::Foundation::HWND,
    title: &str,
    filter_pairs: &[(&str, &str)],
    _save: bool,
) -> Option<PathBuf> {
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    #[link(name = "kernel32")]
    extern "system" {
        fn FreeLibrary(h_lib_module: isize) -> i32;
    }
    #[repr(C)]
    #[allow(non_snake_case)]
    struct OpenFileNameW {
        lStructSize: u32,
        hwndOwner: isize,
        hInstance: isize,
        lpstrFilter: *const u16,
        lpstrCustomFilter: *mut u16,
        nMaxCustFilter: u32,
        nFilterIndex: u32,
        lpstrFile: *mut u16,
        nMaxFile: u32,
        lpstrFileTitle: *mut u16,
        nMaxFileTitle: u32,
        lpstrInitialDir: *const u16,
        lpstrTitle: *const u16,
        Flags: u32,
        nFileOffset: u16,
        nFileExtension: u16,
        lpstrDefExt: *const u16,
        lCustData: usize,
        lpfnHook: isize,
        lpTemplateName: *const u16,
        pvReserved: *mut std::ffi::c_void,
        dwReserved: u32,
        FlagsEx: u32,
    }

    let comdlg_w: Vec<u16> = "comdlg32.dll\0".encode_utf16().collect();
    let h_com = unsafe { LoadLibraryW(comdlg_w.as_ptr()) };
    if h_com == 0 {
        return None;
    }
    let mut picked = None;
    if let Some(f_open) = unsafe { GetProcAddress(h_com, b"GetOpenFileNameW\0".as_ptr()) } {
        type FnGetOpen = unsafe extern "system" fn(*mut OpenFileNameW) -> i32;
        let get_open: FnGetOpen = unsafe { std::mem::transmute(f_open) };
        let filter_w = build_filter_wide(filter_pairs);
        let title_w: Vec<u16> = format!("{}\0", title).encode_utf16().collect();
        let mut file_buf = [0u16; 1024];
        let mut ofn = OpenFileNameW {
            lStructSize: std::mem::size_of::<OpenFileNameW>() as u32,
            hwndOwner: hwnd,
            hInstance: 0,
            lpstrFilter: filter_w.as_ptr(),
            lpstrCustomFilter: std::ptr::null_mut(),
            nMaxCustFilter: 0,
            nFilterIndex: 1,
            lpstrFile: file_buf.as_mut_ptr(),
            nMaxFile: file_buf.len() as u32,
            lpstrFileTitle: std::ptr::null_mut(),
            nMaxFileTitle: 0,
            lpstrInitialDir: std::ptr::null(),
            lpstrTitle: title_w.as_ptr(),
            Flags: 0x0008_1808, // OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR
            nFileOffset: 0,
            nFileExtension: 0,
            lpstrDefExt: std::ptr::null(),
            lCustData: 0,
            lpfnHook: 0,
            lpTemplateName: std::ptr::null(),
            pvReserved: std::ptr::null_mut(),
            dwReserved: 0,
            FlagsEx: 0,
        };
        if unsafe { get_open(&mut ofn) } != 0 {
            let nul = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
            picked = Some(PathBuf::from(String::from_utf16_lossy(&file_buf[..nul])));
        }
    }
    unsafe { FreeLibrary(h_com) };
    picked
}

#[cfg(windows)]
fn pick_save_dialog_win32(
    hwnd: windows_sys::Win32::Foundation::HWND,
    title: &str,
    default_name: &str,
    filter_pairs: &[(&str, &str)],
) -> Option<PathBuf> {
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    #[link(name = "kernel32")]
    extern "system" {
        fn FreeLibrary(h_lib_module: isize) -> i32;
    }
    #[repr(C)]
    #[allow(non_snake_case)]
    struct OpenFileNameW {
        lStructSize: u32,
        hwndOwner: isize,
        hInstance: isize,
        lpstrFilter: *const u16,
        lpstrCustomFilter: *mut u16,
        nMaxCustFilter: u32,
        nFilterIndex: u32,
        lpstrFile: *mut u16,
        nMaxFile: u32,
        lpstrFileTitle: *mut u16,
        nMaxFileTitle: u32,
        lpstrInitialDir: *const u16,
        lpstrTitle: *const u16,
        Flags: u32,
        nFileOffset: u16,
        nFileExtension: u16,
        lpstrDefExt: *const u16,
        lCustData: usize,
        lpfnHook: isize,
        lpTemplateName: *const u16,
        pvReserved: *mut std::ffi::c_void,
        dwReserved: u32,
        FlagsEx: u32,
    }

    let comdlg_w: Vec<u16> = "comdlg32.dll\0".encode_utf16().collect();
    let h_com = unsafe { LoadLibraryW(comdlg_w.as_ptr()) };
    if h_com == 0 {
        return None;
    }
    let mut picked = None;
    if let Some(f_save) = unsafe { GetProcAddress(h_com, b"GetSaveFileNameW\0".as_ptr()) } {
        type FnGetSave = unsafe extern "system" fn(*mut OpenFileNameW) -> i32;
        let get_save: FnGetSave = unsafe { std::mem::transmute(f_save) };
        let filter_w = build_filter_wide(filter_pairs);
        let title_w: Vec<u16> = format!("{}\0", title).encode_utf16().collect();
        let mut file_buf = [0u16; 1024];
        let def_w: Vec<u16> = default_name.encode_utf16().collect();
        let copy_n = def_w.len().min(file_buf.len() - 1);
        file_buf[..copy_n].copy_from_slice(&def_w[..copy_n]);

        let mut ofn = OpenFileNameW {
            lStructSize: std::mem::size_of::<OpenFileNameW>() as u32,
            hwndOwner: hwnd,
            hInstance: 0,
            lpstrFilter: filter_w.as_ptr(),
            lpstrCustomFilter: std::ptr::null_mut(),
            nMaxCustFilter: 0,
            nFilterIndex: 1,
            lpstrFile: file_buf.as_mut_ptr(),
            nMaxFile: file_buf.len() as u32,
            lpstrFileTitle: std::ptr::null_mut(),
            nMaxFileTitle: 0,
            lpstrInitialDir: std::ptr::null(),
            lpstrTitle: title_w.as_ptr(),
            Flags: 0x0008_080A, // OFN_EXPLORER | OFN_PATHMUSTEXIST | OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR
            nFileOffset: 0,
            nFileExtension: 0,
            lpstrDefExt: std::ptr::null(),
            lCustData: 0,
            lpfnHook: 0,
            lpTemplateName: std::ptr::null(),
            pvReserved: std::ptr::null_mut(),
            dwReserved: 0,
            FlagsEx: 0,
        };
        if unsafe { get_save(&mut ofn) } != 0 {
            let nul = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
            picked = Some(PathBuf::from(String::from_utf16_lossy(&file_buf[..nul])));
        }
    }
    unsafe { FreeLibrary(h_com) };
    picked
}

#[cfg(windows)]
fn pick_folder_dialog_win32(hwnd: windows_sys::Win32::Foundation::HWND, title: &str) -> Option<PathBuf> {
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    #[link(name = "kernel32")]
    extern "system" {
        fn FreeLibrary(h_lib_module: isize) -> i32;
    }
    #[repr(C)]
    #[allow(non_snake_case)]
    struct BrowseInfoW {
        hwndOwner: isize,
        pidlRoot: isize,
        pszDisplayName: *mut u16,
        lpszTitle: *const u16,
        ulFlags: u32,
        lpfn: isize,
        lParam: isize,
        iImage: i32,
    }

    let shell_w: Vec<u16> = "shell32.dll\0".encode_utf16().collect();
    let ole_w: Vec<u16> = "ole32.dll\0".encode_utf16().collect();
    let h_shell = unsafe { LoadLibraryW(shell_w.as_ptr()) };
    if h_shell == 0 {
        return None;
    }
    let h_ole = unsafe { LoadLibraryW(ole_w.as_ptr()) };
    let mut picked = None;

    let p_browse = unsafe { GetProcAddress(h_shell, b"SHBrowseForFolderW\0".as_ptr()) };
    let p_get_path = unsafe { GetProcAddress(h_shell, b"SHGetPathFromIDListW\0".as_ptr()) };
    let mut com_init = false;
    if h_ole != 0 {
        if let Some(f_init) = unsafe { GetProcAddress(h_ole, b"CoInitializeEx\0".as_ptr()) } {
            type FnCoInit = unsafe extern "system" fn(isize, u32) -> i32;
            let co_init: FnCoInit = unsafe { std::mem::transmute(f_init) };
            let hr = unsafe { co_init(0, 0x2) };
            if hr == 0 || hr == 1 {
                com_init = true;
            }
        }
    }

    if let (Some(fb), Some(fg)) = (p_browse, p_get_path) {
        type FnBrowse = unsafe extern "system" fn(*mut BrowseInfoW) -> isize;
        type FnGetPath = unsafe extern "system" fn(isize, *mut u16) -> i32;
        let sh_browse: FnBrowse = unsafe { std::mem::transmute(fb) };
        let sh_get_path: FnGetPath = unsafe { std::mem::transmute(fg) };
        let mut disp = [0u16; 260];
        let title_w: Vec<u16> = format!("{}\0", title).encode_utf16().collect();
        let flags = if disksentinel_core::recovery_core::is_winpe_environment() {
            0x0001
        } else {
            0x0001 | 0x0040
        };
        let mut bi = BrowseInfoW {
            hwndOwner: hwnd,
            pidlRoot: 0,
            pszDisplayName: disp.as_mut_ptr(),
            lpszTitle: title_w.as_ptr(),
            ulFlags: flags,
            lpfn: 0,
            lParam: 0,
            iImage: 0,
        };
        let pidl = unsafe { sh_browse(&mut bi) };
        if pidl != 0 {
            let mut path_buf = [0u16; 1024];
            if unsafe { sh_get_path(pidl, path_buf.as_mut_ptr()) } != 0 {
                let nul = path_buf.iter().position(|&c| c == 0).unwrap_or(path_buf.len());
                picked = Some(PathBuf::from(String::from_utf16_lossy(&path_buf[..nul])));
            }
            if h_ole != 0 {
                if let Some(f_free) = unsafe { GetProcAddress(h_ole, b"CoTaskMemFree\0".as_ptr()) } {
                    type FnFree = unsafe extern "system" fn(isize);
                    let co_free: FnFree = unsafe { std::mem::transmute(f_free) };
                    unsafe { co_free(pidl) };
                }
            }
        }
    }

    if com_init && h_ole != 0 {
        if let Some(f_uninit) = unsafe { GetProcAddress(h_ole, b"CoUninitialize\0".as_ptr()) } {
            type FnUninit = unsafe extern "system" fn();
            let co_uninit: FnUninit = unsafe { std::mem::transmute(f_uninit) };
            unsafe { co_uninit() };
        }
    }
    if h_ole != 0 {
        unsafe { FreeLibrary(h_ole) };
    }
    unsafe { FreeLibrary(h_shell) };
    picked
}

#[cfg(windows)]
fn clipboard_set_win32(hwnd: windows_sys::Win32::Foundation::HWND, text: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(h_wnd_new_owner: isize) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(u_format: u32, h_mem: isize) -> isize;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> isize;
        fn GlobalLock(h_mem: isize) -> *mut u16;
        fn GlobalUnlock(h_mem: isize) -> i32;
    }
    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return;
        }
        EmptyClipboard();
        let utf16: Vec<u16> = format!("{}\0", text).encode_utf16().collect();
        let h_mem = GlobalAlloc(GMEM_MOVEABLE, utf16.len() * 2);
        if h_mem != 0 {
            let ptr = GlobalLock(h_mem);
            if !ptr.is_null() {
                std::ptr::copy_nonoverlapping(utf16.as_ptr(), ptr, utf16.len());
                GlobalUnlock(h_mem);
                SetClipboardData(CF_UNICODETEXT, h_mem);
            }
        }
        CloseClipboard();
    }
}

#[cfg(windows)]
fn clipboard_get_win32(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<String> {
    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(h_wnd_new_owner: isize) -> i32;
        fn GetClipboardData(u_format: u32) -> isize;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(h_mem: isize) -> *mut u16;
        fn GlobalUnlock(h_mem: isize) -> i32;
    }
    const CF_UNICODETEXT: u32 = 13;
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return None;
        }
        let h_mem = GetClipboardData(CF_UNICODETEXT);
        let res = if h_mem != 0 {
            let ptr = GlobalLock(h_mem);
            if !ptr.is_null() {
                let mut len = 0usize;
                while len < 65536 && *ptr.add(len) != 0 {
                    len += 1;
                }
                let s = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
                GlobalUnlock(h_mem);
                Some(s)
            } else {
                None
            }
        } else {
            None
        };
        CloseClipboard();
        res
    }
}
