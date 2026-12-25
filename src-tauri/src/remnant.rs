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
    /// Trial of Chaos round panel only: the offered modifier icons.
    pub icons: Vec<crate::trial_icons::IconSlot>,
    /// Battlefield placement screen only: your army and the troops on the field.
    pub battle: Option<crate::battle::BattleView>,
    /// Mouse position relative to the client area, physical pixels.
    pub cursor: Option<(i32, i32)>,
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

static REMNANT_ON: AtomicBool = AtomicBool::new(false);
static TRIAL_ON: AtomicBool = AtomicBool::new(false);
static BATTLE_ON: AtomicBool = AtomicBool::new(false);
static WATCH_STARTED: AtomicBool = AtomicBool::new(false);
const WATCH_TICK: Duration = Duration::from_millis(1200);

/// Which game panel the watcher found.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Panel {
    /// A Verisium Remnant's reward list.
    Remnant,
    /// The Trial of Chaos round panel, or two or more modifier names on screen.
    Trial,
    /// The Conquerors of Wraeclast troop placement screen.
    Battle,
}

/// Which panels the watcher should look for.
#[derive(Debug, Clone, Copy)]
pub struct Wanted {
    pub remnant: bool,
    pub trial: bool,
    pub battle: bool,
}

impl Panel {
    fn event(self) -> &'static str {
        match self {
            Panel::Remnant => "remnant-panel",
            Panel::Trial => "trial-panel",
            Panel::Battle => "battle-panel",
        }
    }
}

#[derive(Clone, Serialize)]
struct PanelEvent {
    open: bool,
    scan: Option<RemnantScan>,
}

fn ensure_watcher(app: AppHandle) {
    if !WATCH_STARTED.swap(true, Ordering::SeqCst) {
        std::thread::Builder::new()
            .name("remnant-watch".into())
            .spawn(move || watch_loop(app))
            .ok();
    }
}

/// Turn the automatic Remnant watcher on or off.
#[tauri::command]
pub fn remnant_watch_set(app: AppHandle, enabled: bool) {
    REMNANT_ON.store(enabled, Ordering::SeqCst);
    if enabled {
        ensure_watcher(app);
    }
}

/// Turn the Trial of Chaos modifier advice on or off (same screen reader).
#[tauri::command]
pub fn trial_watch_set(app: AppHandle, enabled: bool) {
    TRIAL_ON.store(enabled, Ordering::SeqCst);
    if enabled {
        ensure_watcher(app);
    }
}

/// Turn the troop position advice on or off (same screen reader).
#[tauri::command]
pub fn battle_watch_set(app: AppHandle, enabled: bool) {
    BATTLE_ON.store(enabled, Ordering::SeqCst);
    if enabled {
        ensure_watcher(app);
    }
}

fn watch_loop(app: AppHandle) {
    let mut open: Option<Panel> = None;
    let mut misses = 0u32;
    let mut tick = 0u32;
    loop {
        std::thread::sleep(WATCH_TICK);
        let on = Wanted {
            remnant: REMNANT_ON.load(Ordering::SeqCst),
            trial: TRIAL_ON.load(Ordering::SeqCst),
            battle: BATTLE_ON.load(Ordering::SeqCst),
        };
        if let Some(p) = open {
            let still_on = match p {
                Panel::Remnant => on.remnant,
                Panel::Trial => on.trial,
                Panel::Battle => on.battle,
            };
            if !still_on {
                open = None;
                let _ = app.emit(p.event(), PanelEvent { open: false, scan: None });
            }
        }
        if !on.remnant && !on.trial && !on.battle {
            continue;
        }
        // Full-detail read when a panel first opens, then every other tick
        // so scrolling the list is picked up.
        tick = tick.wrapping_add(1);
        let full = open.is_none() || tick % 2 == 0;
        #[cfg(windows)]
        let found = win::poll(full, on).unwrap_or(None);
        #[cfg(not(windows))]
        let found: Option<(Panel, RemnantScan)> = {
            let _ = full;
            None
        };
        match found {
            Some((panel, scan)) => {
                misses = 0;
                if let Some(prev) = open.filter(|p| *p != panel) {
                    let _ = app.emit(prev.event(), PanelEvent { open: false, scan: None });
                }
                let first = open != Some(panel);
                open = Some(panel);
                // Hovering a troop only lasts a moment, so battles use every read.
                if first || full || panel == Panel::Battle {
                    let _ = app.emit(panel.event(), PanelEvent { open: true, scan: Some(scan) });
                }
            }
            None => {
                misses += 1;
                if let Some(p) = open {
                    if misses >= 2 {
                        open = None;
                        let _ = app.emit(p.event(), PanelEvent { open: false, scan: None });
                    }
                }
            }
        }
    }
}

/// A transparent, click-through window laid exactly over the game.
async fn show_layer(
    app: &AppHandle,
    label: &str,
    url: &str,
    title: &str,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let window = match app.get_webview_window(label) {
        Some(w) => w,
        None => {
            let w = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
                .title(title)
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

pub const TRIAL_LABEL: &str = "widget-trial-picks";

#[tauri::command]
pub async fn trial_overlay_show(app: AppHandle, x: i32, y: i32, width: u32, height: u32) -> Result<(), String> {
    show_layer(&app, TRIAL_LABEL, "widget?widget=trial-picks", "Trial of Chaos picks", x, y, width, height).await
}

#[tauri::command]
pub fn trial_overlay_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(TRIAL_LABEL) {
        let _ = w.hide();
    }
}

pub const BATTLE_LABEL: &str = "widget-battle-advice";

#[tauri::command]
pub async fn battle_overlay_show(app: AppHandle, x: i32, y: i32, width: u32, height: u32) -> Result<(), String> {
    show_layer(&app, BATTLE_LABEL, "widget?widget=battle-advice", "Troop positions", x, y, width, height).await
}

#[tauri::command]
pub fn battle_overlay_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(BATTLE_LABEL) {
        let _ = w.hide();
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
    show_layer(&app, OVERLAY_LABEL, "widget?widget=remnant-prices", "Remnant prices", x, y, width, height).await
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
    use super::{OcrLine, Panel, RemnantScan, Wanted};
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
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetCursorPos, GetForegroundWindow};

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
    /// reward list (or the Trial of Chaos choice, or a battle's placement
    /// screen) is on screen. `full`
    /// re-reads at the sharper scale.
    pub fn poll(full: bool, on: Wanted) -> Result<Option<(Panel, RemnantScan)>, String> {
        let started = Instant::now();
        let Some(info) = overlay_core::find_poe2_window() else { return Ok(None) };
        let hwnd = HWND(info.hwnd as *mut core::ffi::c_void);
        if unsafe { GetForegroundWindow() } != hwnd {
            return Ok(None);
        }
        // Read the mouse with the picture: text recognition takes a moment, and
        // by then it may already be over something else.
        let mut mouse = POINT::default();
        let mouse = unsafe { GetCursorPos(&mut mouse) }.is_ok().then_some(mouse);
        let (origin, frame, capture) = take(hwnd)?;
        let quick = recognize(&frame, 1)?;
        // Found by its pictures, not by text: your army panel plus enemy badges.
        let battle = on
            .battle
            .then(|| crate::battle::read(&crate::battle::Pic { pixels: &frame.pixels, width: frame.width, height: frame.height }))
            .filter(|b| b.field.iter().any(|f| f.enemy));
        let panel = if battle.is_some() {
            Panel::Battle
        } else if on.remnant && quick.iter().any(|l| is_panel_marker(&l.text)) {
            Panel::Remnant
        } else if on.trial && (trial_hits(&quick) >= 2 || quick.iter().any(|l| is_trial_marker(&l.text))) {
            Panel::Trial
        } else {
            return Ok(None);
        };
        let scale = auto_scale(&frame);
        let lines = if full && scale > 1 { recognize(&frame, scale)? } else { quick };
        let mut scan = finish(origin, &frame, lines, capture, started);
        if panel == Panel::Trial {
            scan.icons = crate::trial_icons::icon_slots(&scan.lines, &frame.pixels, frame.width, frame.height);
        }
        scan.battle = battle;
        if panel != Panel::Remnant {
            scan.cursor = mouse.map(|p| (p.x - origin.x, p.y - origin.y));
        }
        Ok(Some((panel, scan)))
    }

    /// Text that only shows while a Remnant's reward list is open.
    fn is_panel_marker(text: &str) -> bool {
        let t = text.to_ascii_lowercase();
        t.contains("runeshape") || t.contains("rune shape") || t.contains("shatter remnant")
            || t.contains("activate remnant")
    }

    /// Text on the Trial of Chaos round panel ("Round 1/10", the Trialmaster).
    /// The offered modifiers there are icons; their names only show in the
    /// tooltip while one is hovered.
    fn is_trial_marker(text: &str) -> bool {
        let t: String = text.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_ascii_lowercase();
        if t.contains("trialmaster") {
            return true;
        }
        // "Round 1/10": "round" then digits, a slash and digits.
        if let Some(i) = t.find("round") {
            let rest = &t[i + 5..];
            let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
            if digits > 0 && rest[digits..].starts_with('/') {
                return rest[digits + 1..].starts_with(|c: char| c.is_ascii_digit());
            }
        }
        false
    }

    /// How many different Trial of Chaos modifier names are on screen.
    fn trial_hits(lines: &[OcrLine]) -> usize {
        let mut seen = [false; TRIAL_NAMES.len()];
        for l in lines {
            let t: String = l.text.chars().filter(|c| c.is_ascii_alphabetic()).collect::<String>().to_ascii_lowercase();
            for (i, n) in TRIAL_NAMES.iter().enumerate() {
                if t.contains(n) {
                    seen[i] = true;
                }
            }
        }
        seen.iter().filter(|s| **s).count()
    }

    /// Modifier names, letters only (kept in step with src/lib/trial/trialMods.ts).
    const TRIAL_NAMES: [&str; 34] = [
        "lethalraremonsters", "shieldingmonsters", "prismaticmonsters", "unstoppablemonsters",
        "bloodglobules", "pyramidbeams", "templetraps", "resistantmonsters", "lessenedreach",
        "drought", "burningturrets", "shockingturrets", "stormcallerrunes", "hearttethers",
        "entanglingmonsters", "chaoticmonsters", "toxicmonsters", "randomprojectiles",
        "deadlymonsters", "timeparadox", "monsterspeed", "stalkingshade", "vaalomnitect",
        "damageddefences", "reducedresistances", "escalatingdamagetaken", "enragedbosses",
        "impendingdoom", "reducedrecovery", "volatilefiends", "petrificationstatues",
        "occasionalimpotence", "bloodmist", "wagerofmystery",
    ];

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
            icons: Vec::new(),
            battle: None,
            cursor: None,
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
