//! Verisium Remnant reward prices.
//!
//! `remnant_scan` takes one picture of the Path of Exile 2 window and reads its
//! text with the OCR engine built into Windows (Windows.Media.Ocr). It returns
//! every text line with its position; the frontend matches the lines against
//! poe.ninja item names and draws a price beside each reward. Nothing is sent to
//! the game: no key presses, no memory reading. One hotkey press = one picture.
//!
//! `remnant_watch_set` turns on a background watcher: while the game is the
//! foreground window it reads the screen about once a second, and when a
//! Remnant's reward list ("Runeshape Combinations") is open it emits
//! `remnant-panel` with the text lines, then `{open: false}` once it closes.
//!
//! `remnant_overlay_show` / `remnant_overlay_hide` manage a transparent,
//! click-through window laid exactly over the game's client area that shows
//! the prices.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const OVERLAY_LABEL: &str = "widget-remnant-prices";

#[derive(Debug, Clone, Serialize)]
pub struct OcrLine {
    pub text: String,
    /// Position and size in physical pixels, relative to the game's client area.
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemnantScan {
    /// Game client area on screen, physical pixels.
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub lines: Vec<OcrLine>,
    /// How the picture was taken ("window" or "screen") and how long it all took.
    pub capture: String,
    pub ms: u64,
}

#[tauri::command(async)]
pub fn remnant_scan(app: AppHandle) -> Result<RemnantScan, String> {
    // Our own price chips must not end up in the picture (screen fallback).
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = w.hide();
    }
    #[cfg(windows)]
    {
        win::scan()
    }
    #[cfg(not(windows))]
    {
        Err("Remnant prices need Windows (they use its built-in text recognition).".into())
    }
}

static WATCH_ON: AtomicBool = AtomicBool::new(false);
static WATCH_STARTED: AtomicBool = AtomicBool::new(false);
const WATCH_TICK: Duration = Duration::from_millis(1200);

#[derive(Clone, Serialize)]
struct PanelEvent {
    open: bool,
    scan: Option<RemnantScan>,
}

/// Turn the automatic Remnant watcher on or off.
#[tauri::command]
pub fn remnant_watch_set(app: AppHandle, enabled: bool) {
    WATCH_ON.store(enabled, Ordering::SeqCst);
    if enabled && !WATCH_STARTED.swap(true, Ordering::SeqCst) {
        std::thread::Builder::new()
            .name("remnant-watch".into())
            .spawn(move || watch_loop(app))
            .ok();
    }
}

fn watch_loop(app: AppHandle) {
    let mut open = false;
    let mut misses = 0u32;
    let mut tick = 0u32;
    loop {
        std::thread::sleep(WATCH_TICK);
        if !WATCH_ON.load(Ordering::SeqCst) {
            if open {
                open = false;
                let _ = app.emit("remnant-panel", PanelEvent { open: false, scan: None });
            }
            continue;
        }
        // Full-detail read when the list first opens, then every other tick
        // so scrolling the list is picked up.
        tick = tick.wrapping_add(1);
        let full = !open || tick % 2 == 0;
        #[cfg(windows)]
        let found = win::poll(full).unwrap_or(None);
        #[cfg(not(windows))]
        let found: Option<RemnantScan> = {
            let _ = full;
            None
        };
        match found {
            Some(scan) => {
                misses = 0;
                let first = !open;
                open = true;
                if first || full {
                    let _ = app.emit("remnant-panel", PanelEvent { open: true, scan: Some(scan) });
                }
            }
            None => {
                misses += 1;
                if open && misses >= 2 {
                    open = false;
                    let _ = app.emit("remnant-panel", PanelEvent { open: false, scan: None });
                }
            }
        }
    }
}

#[tauri::command]
pub async fn remnant_overlay_show(
    app: AppHandle,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let window = match app.get_webview_window(OVERLAY_LABEL) {
        Some(w) => w,
        None => {
            let url = tauri::WebviewUrl::App("widget?widget=remnant-prices".into());
            let w = tauri::WebviewWindowBuilder::new(&app, OVERLAY_LABEL, url)
                .title("Remnant prices")
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .resizable(false)
                .shadow(false)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .build()
                .map_err(|e| e.to_string())?;
            #[cfg(windows)]
            if let Ok(hwnd) = w.hwnd() {
                overlay_core::apply_overlay_styles(hwnd.0 as isize);
            }
            w
        }
    };
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    window
        .set_size(tauri::PhysicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_always_on_top(true);
    window.show().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn remnant_overlay_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = w.hide();
    }
}

#[tauri::command]
pub fn remnant_overlay_visible(app: AppHandle) -> bool {
    app.get_webview_window(OVERLAY_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(windows)]
mod win {
    use super::{OcrLine, RemnantScan};
    use std::time::Instant;
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
        GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        CAPTUREBLT, DIB_RGB_COLORS, HDC, SRCCOPY,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetForegroundWindow};

    /// PW_CLIENTONLY | PW_RENDERFULLCONTENT (the latter captures DirectX content).
    const PW_FLAGS: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(0x1 | 0x2);

    struct Frame {
        width: i32,
        height: i32,
        /// Top-down BGRA.
        pixels: Vec<u8>,
    }

    pub fn scan() -> Result<RemnantScan, String> {
        let started = Instant::now();
        let info = overlay_core::find_poe2_window()
            .ok_or_else(|| "Path of Exile 2 window not found.".to_string())?;
        let hwnd = HWND(info.hwnd as *mut core::ffi::c_void);
        let (origin, frame, capture) = take(hwnd)?;
        let lines = recognize(&frame, auto_scale(&frame))?;
        Ok(finish(origin, &frame, lines, capture, started))
    }

    /// Watcher tick: `None` unless the game is in front and a Remnant's
    /// reward list is on screen. `full` re-reads at the sharper scale.
    pub fn poll(full: bool) -> Result<Option<RemnantScan>, String> {
        let started = Instant::now();
        let Some(info) = overlay_core::find_poe2_window() else { return Ok(None) };
        let hwnd = HWND(info.hwnd as *mut core::ffi::c_void);
        if unsafe { GetForegroundWindow() } != hwnd {
            return Ok(None);
        }
        let (origin, frame, capture) = take(hwnd)?;
        let quick = recognize(&frame, 1)?;
        if !quick.iter().any(|l| is_panel_marker(&l.text)) {
            return Ok(None);
        }
        let scale = auto_scale(&frame);
        let lines = if full && scale > 1 { recognize(&frame, scale)? } else { quick };
        Ok(Some(finish(origin, &frame, lines, capture, started)))
    }

    /// Text that only shows while a Remnant's reward list is open.
    fn is_panel_marker(text: &str) -> bool {
        let t = text.to_ascii_lowercase();
        t.contains("runeshape") || t.contains("rune shape") || t.contains("shatter remnant")
            || t.contains("activate remnant")
    }

    fn take(hwnd: HWND) -> Result<(POINT, Frame, &'static str), String> {
        let (origin, width, height) = client_area(hwnd)?;
        if width < 200 || height < 200 {
            return Err("The game window is minimised or too small.".into());
        }
        // PrintWindow sees only the game, so other overlays never get in the
        // way. If the game hands back a black frame, read the screen instead.
        let (frame, capture) = match capture_window(hwnd, width, height) {
            Some(f) if !mostly_black(&f) => (f, "window"),
            _ => (capture_screen(origin, width, height)?, "screen"),
        };
        Ok((origin, frame, capture))
    }

    fn finish(origin: POINT, frame: &Frame, lines: Vec<OcrLine>, capture: &str, started: Instant) -> RemnantScan {
        RemnantScan {
            x: origin.x,
            y: origin.y,
            width: frame.width,
            height: frame.height,
            lines,
            capture: capture.into(),
            ms: started.elapsed().as_millis() as u64,
        }
    }

    fn auto_scale(frame: &Frame) -> i32 {
        let max = OcrEngine::MaxImageDimension().unwrap_or(4096) as i32;
        if frame.height <= 1440 && frame.width * 2 <= max && frame.height * 2 <= max { 2 } else { 1 }
    }

    fn client_area(hwnd: HWND) -> Result<(POINT, i32, i32), String> {
        let mut rect = RECT::default();
        unsafe { GetClientRect(hwnd, &mut rect) }.map_err(|e| e.to_string())?;
        let mut origin = POINT { x: 0, y: 0 };
        let _ = unsafe { ClientToScreen(hwnd, &mut origin) };
        Ok((origin, rect.right - rect.left, rect.bottom - rect.top))
    }

    fn bitmap_info(width: i32, height: i32) -> BITMAPINFO {
        BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// Copy `width`×`height` pixels into a frame: `draw` paints into a memory DC.
    fn grab(
        source: HDC,
        width: i32,
        height: i32,
        draw: impl FnOnce(HDC) -> bool,
    ) -> Option<Frame> {
        unsafe {
            let mem = CreateCompatibleDC(Some(source));
            if mem.is_invalid() {
                return None;
            }
            let bmp = CreateCompatibleBitmap(source, width, height);
            if bmp.is_invalid() {
                let _ = DeleteDC(mem);
                return None;
            }
            let old = SelectObject(mem, bmp.into());
            let ok = draw(mem);
            SelectObject(mem, old);

            let mut pixels = vec![0u8; (width * height * 4) as usize];
            let mut bi = bitmap_info(width, height);
            let rows = if ok {
                GetDIBits(
                    mem,
                    bmp,
                    0,
                    height as u32,
                    Some(pixels.as_mut_ptr().cast()),
                    &mut bi,
                    DIB_RGB_COLORS,
                )
            } else {
                0
            };
            let _ = DeleteObject(bmp.into());
            let _ = DeleteDC(mem);
            if rows == 0 {
                return None;
            }
            // GDI leaves alpha at 0; the OCR bitmap wants it opaque.
            for px in pixels.chunks_exact_mut(4) {
                px[3] = 255;
            }
            Some(Frame { width, height, pixels })
        }
    }

    fn capture_window(hwnd: HWND, width: i32, height: i32) -> Option<Frame> {
        unsafe {
            let wdc = GetDC(Some(hwnd));
            if wdc.is_invalid() {
                return None;
            }
            let frame = grab(wdc, width, height, |mem| PrintWindow(hwnd, mem, PW_FLAGS).as_bool());
            ReleaseDC(Some(hwnd), wdc);
            frame
        }
    }

    fn capture_screen(origin: POINT, width: i32, height: i32) -> Result<Frame, String> {
        unsafe {
            let sdc = GetDC(None);
            if sdc.is_invalid() {
                return Err("Couldn't read the screen.".into());
            }
            let frame = grab(sdc, width, height, |mem| {
                BitBlt(mem, 0, 0, width, height, Some(sdc), origin.x, origin.y, SRCCOPY | CAPTUREBLT)
                    .is_ok()
            });
            ReleaseDC(None, sdc);
            frame.ok_or_else(|| "Couldn't read the screen.".to_string())
        }
    }

    fn mostly_black(f: &Frame) -> bool {
        let mut dark = 0usize;
        let mut total = 0usize;
        for px in f.pixels.chunks_exact(4).step_by(97) {
            total += 1;
            if px[0] < 8 && px[1] < 8 && px[2] < 8 {
                dark += 1;
            }
        }
        total == 0 || dark * 100 >= total * 98
    }

    /// Nearest-neighbour upscale; Windows OCR reads small game text far better
    /// at twice the size.
    fn upscale(f: &Frame, s: i32) -> Frame {
        let (w, h) = (f.width * s, f.height * s);
        let mut out = vec![0u8; (w * h * 4) as usize];
        let src_stride = (f.width * 4) as usize;
        let dst_stride = (w * 4) as usize;
        for y in 0..f.height as usize {
            let src = &f.pixels[y * src_stride..(y + 1) * src_stride];
            let row_start = y * s as usize * dst_stride;
            {
                let dst = &mut out[row_start..row_start + dst_stride];
                for (x, px) in src.chunks_exact(4).enumerate() {
                    for k in 0..s as usize {
                        let o = (x * s as usize + k) * 4;
                        dst[o..o + 4].copy_from_slice(px);
                    }
                }
            }
            for k in 1..s as usize {
                out.copy_within(row_start..row_start + dst_stride, row_start + k * dst_stride);
            }
        }
        Frame { width: w, height: h, pixels: out }
    }

    fn engine() -> Result<OcrEngine, String> {
        // Item names are English, so prefer the English recogniser.
        if let Ok(lang) = Language::CreateLanguage(&HSTRING::from("en-US")) {
            if OcrEngine::IsLanguageSupported(&lang).unwrap_or(false) {
                if let Ok(e) = OcrEngine::TryCreateFromLanguage(&lang) {
                    return Ok(e);
                }
            }
        }
        OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| {
            "Windows text recognition isn't installed. Add the English (United States) language \
             with its 'Optical character recognition' feature in Windows Settings."
                .to_string()
        })
    }

    fn recognize(frame: &Frame, scale: i32) -> Result<Vec<OcrLine>, String> {
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        let engine = engine()?;
        let max = OcrEngine::MaxImageDimension().unwrap_or(4096) as i32;
        let scaled;
        let img = if scale > 1 {
            scaled = upscale(frame, scale);
            &scaled
        } else {
            frame
        };
        if img.width > max || img.height > max {
            return Err(format!(
                "The game window ({}×{}) is larger than Windows text recognition can read.",
                frame.width, frame.height
            ));
        }

        let err = |e: windows::core::Error| e.message().to_string();
        let writer = DataWriter::new().map_err(err)?;
        writer.WriteBytes(&img.pixels).map_err(err)?;
        let buffer = writer.DetachBuffer().map_err(err)?;
        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &buffer,
            BitmapPixelFormat::Bgra8,
            img.width,
            img.height,
            BitmapAlphaMode::Premultiplied,
        )
        .map_err(err)?;
        let result = engine.RecognizeAsync(&bitmap).map_err(err)?.join().map_err(err)?;

        let s = scale as f32;
        let mut lines = Vec::new();
        for line in result.Lines().map_err(err)? {
            let text = line.Text().map(|t| t.to_string()).unwrap_or_default();
            let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
            for word in line.Words().map_err(err)? {
                if let Ok(r) = word.BoundingRect() {
                    x0 = x0.min(r.X);
                    y0 = y0.min(r.Y);
                    x1 = x1.max(r.X + r.Width);
                    y1 = y1.max(r.Y + r.Height);
                }
            }
            if text.trim().is_empty() || x0 > x1 {
                continue;
            }
            lines.push(OcrLine {
                text,
                x: x0 / s,
                y: y0 / s,
                w: (x1 - x0) / s,
                h: (y1 - y0) / s,
            });
        }
        Ok(lines)
    }
}
