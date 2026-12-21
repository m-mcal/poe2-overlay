//! Hideout button over the game: a small clickable button that sits above the
//! life globe while Path of Exile 2 is the window in front. One click sends
//! one `/hideout` (one chat message per user action, as GGG's rules allow).
//!
//! The button lives in its own tiny always-on-top window. It has
//! WS_EX_NOACTIVATE, so clicking it leaves the game focused and the chat
//! keys go straight to the game. A watcher thread keeps it glued to the game's
//! client area (it follows window moves and resolution changes) and hides it
//! whenever another app is in front or the game is minimised.
//!
//! Position is stored relative to the game's client height, measured from the
//! bottom-left corner, because PoE2 scales its HUD with the window height. The
//! player can drag the button somewhere else; the new spot is sent to the main
//! window (`hideout-button-moved`) to be saved.

use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

pub const LABEL: &str = "widget-hideout-button";
const URL: &str = "widget?widget=hideout-button";
pub const MOVED_EVENT: &str = "hideout-button-moved";

/// Button centre: `fx` client heights from the left edge, `fy` client heights
/// up from the bottom edge. Defaults put it just right of the life globe,
/// sitting on top of the menu / flask panel (Mark's pick).
/// Measured from Mark's screenshot at 3440x1440: where his mouse was.
const DEFAULT_FX: f64 = 0.255;
const DEFAULT_FY: f64 = 0.153;

#[derive(Clone, Copy)]
struct Config {
    enabled: bool,
    fx: f64,
    fy: f64,
}

static CONFIG: Mutex<Config> = Mutex::new(Config { enabled: false, fx: DEFAULT_FX, fy: DEFAULT_FY });
static WATCHING: AtomicBool = AtomicBool::new(false);
static DRAGGING: AtomicBool = AtomicBool::new(false);
/// Button edge in physical pixels, for the page to draw itself at exactly
/// that size in the window's top-left corner (the window or its webview can
/// end up bigger than asked, e.g. Windows' minimum window width).
static SIZE: AtomicI32 = AtomicI32::new(0);
pub const SIZE_EVENT: &str = "hideout-button-size";

fn config() -> Config {
    *CONFIG.lock().unwrap_or_else(|e| e.into_inner())
}

/// Button edge in physical pixels for a client area `height` tall.
fn button_size(height: i32) -> i32 {
    (height as f64 * 0.03).round().clamp(26.0, 64.0) as i32
}

/// Top-left of the button window for a client area at (`ox`, `oy`) sized `w` x `h`.
fn place(cfg: Config, ox: i32, oy: i32, w: i32, h: i32) -> (i32, i32, i32) {
    let s = button_size(h);
    let hf = h as f64;
    let cx = (ox as f64 + cfg.fx * hf).round() as i32;
    let cy = (oy as f64 + hf - cfg.fy * hf).round() as i32;
    let x = (cx - s / 2).clamp(ox, ox + (w - s).max(0));
    let y = (cy - s / 2).clamp(oy, oy + (h - s).max(0));
    (x, y, s)
}

/// Inverse of `place`: where a button whose top-left is at (`x`, `y`) sits.
fn fractions(x: i32, y: i32, s: i32, ox: i32, oy: i32, h: i32) -> (f64, f64) {
    let hf = (h.max(1)) as f64;
    let cx = (x + s / 2 - ox) as f64;
    let cy = (y + s / 2 - oy) as f64;
    let round = |v: f64| (v * 10000.0).round() / 10000.0;
    (round((cx / hf).max(0.0)), round(((hf - cy) / hf).max(0.0)))
}

/// Turn the button on or off and (optionally) set where it sits.
#[tauri::command]
pub fn hideout_button_config(app: AppHandle, enabled: bool, fx: Option<f64>, fy: Option<f64>) {
    {
        let mut cfg = CONFIG.lock().unwrap_or_else(|e| e.into_inner());
        cfg.enabled = enabled;
        cfg.fx = fx.filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(DEFAULT_FX);
        cfg.fy = fy.filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(DEFAULT_FY);
    }
    if !enabled {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.hide();
        }
        return;
    }
    if !WATCHING.swap(true, Ordering::SeqCst) {
        std::thread::spawn(move || watch(app));
    }
}

/// The button is being dragged: stop the watcher snapping it back until the
/// mouse button goes up.
#[tauri::command]
pub fn hideout_button_drag_start() {
    DRAGGING.store(true, Ordering::SeqCst);
}

/// Button edge in physical pixels (0 until the game has been seen).
#[tauri::command]
pub fn hideout_button_size() -> i32 {
    SIZE.load(Ordering::SeqCst)
}

/// Click: send `/hideout` to the game.
#[tauri::command(async)]
pub fn hideout_button_press() -> Result<(), String> {
    let info = overlay_core::find_poe2_window().ok_or_else(|| "Path of Exile 2 window not found".to_string())?;
    if !win::is_foreground(info.hwnd) {
        overlay_core::focus_window(info.hwnd);
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
    crate::chat::chat_send("/hideout".into())
}

fn watch(app: AppHandle) {
    let mut last: Option<(i32, i32, i32)> = None;
    let mut shown = false;
    loop {
        std::thread::sleep(std::time::Duration::from_millis(200));
        let cfg = config();
        let window = app.get_webview_window(LABEL);
        if !cfg.enabled {
            if shown {
                if let Some(w) = &window {
                    let _ = w.hide();
                }
                shown = false;
            }
            continue;
        }

        let game = overlay_core::find_poe2_window().and_then(|info| win::client_area(info.hwnd).map(|a| (info.hwnd, a)));
        let Some((hwnd, (ox, oy, w, h))) = game else {
            if shown {
                if let Some(win) = &window {
                    let _ = win.hide();
                }
                shown = false;
            }
            continue;
        };

        if DRAGGING.load(Ordering::SeqCst) {
            if win::left_button_down() {
                continue;
            }
            DRAGGING.store(false, Ordering::SeqCst);
            if let Some(win) = &window {
                if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
                    let s = match SIZE.load(Ordering::SeqCst) {
                        0 => size.height as i32,
                        v => v,
                    };
                    let (fx, fy) = fractions(pos.x, pos.y, s, ox, oy, h);
                    if let Ok(mut c) = CONFIG.lock() {
                        c.fx = fx;
                        c.fy = fy;
                    }
                    let _ = app.emit(MOVED_EVENT, serde_json::json!({ "fx": fx, "fy": fy }));
                }
            }
            last = None;
            continue;
        }

        #[cfg(windows)]
        let own = window.as_ref().and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize);
        #[cfg(not(windows))]
        let own: Option<isize> = None;
        let fg = win::foreground();
        let want = !win::is_minimised(hwnd) && w > 0 && h > 0 && (fg == hwnd || own == Some(fg));
        if !want {
            if shown {
                if let Some(win) = &window {
                    let _ = win.hide();
                }
                shown = false;
            }
            continue;
        }

        let window = match window {
            Some(w) => w,
            None => match build(&app) {
                Ok(w) => w,
                Err(_) => continue,
            },
        };
        let spot = place(cfg, ox, oy, w, h);
        if last != Some(spot) {
            let _ = window.set_size(tauri::PhysicalSize::new(spot.2 as u32, spot.2 as u32));
            let _ = window.set_position(tauri::PhysicalPosition::new(spot.0, spot.1));
            if SIZE.swap(spot.2, Ordering::SeqCst) != spot.2 {
                let _ = window.emit_to(LABEL, SIZE_EVENT, spot.2);
            }
            last = Some(spot);
        }
        if !shown {
            let _ = window.set_always_on_top(true);
            let _ = window.show();
            shown = true;
        }
    }
}

fn build(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    let w = tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App(URL.into()))
        .title("Hideout")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .resizable(false)
        .shadow(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .inner_size(32.0, 32.0)
        .build()
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        overlay_core::apply_overlay_styles(hwnd.0 as isize);
        win::make_popup(hwnd.0 as isize);
    }
    Ok(w)
}

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetForegroundWindow, GetWindowLongPtrW, IsIconic, SetWindowLongPtrW, SetWindowPos,
        GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_CAPTION,
        WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    /// Plain popup style: Windows won't let a captioned/sizable window be
    /// narrower than ~136 px, which turned the small button into a wide bar.
    pub fn make_popup(raw: isize) {
        let h = hwnd(raw);
        unsafe {
            let style = GetWindowLongPtrW(h, GWL_STYLE);
            let drop = (WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX).0 as isize;
            SetWindowLongPtrW(h, GWL_STYLE, (style & !drop) | WS_POPUP.0 as isize);
            let _ = SetWindowPos(
                h,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    fn hwnd(raw: isize) -> HWND {
        HWND(raw as *mut core::ffi::c_void)
    }

    pub fn foreground() -> isize {
        unsafe { GetForegroundWindow() }.0 as isize
    }

    pub fn is_foreground(raw: isize) -> bool {
        foreground() == raw
    }

    pub fn is_minimised(raw: isize) -> bool {
        unsafe { IsIconic(hwnd(raw)) }.as_bool()
    }

    pub fn left_button_down() -> bool {
        (unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16 & 0x8000) != 0
    }

    /// Game client area on screen (x, y, width, height), physical pixels.
    pub fn client_area(raw: isize) -> Option<(i32, i32, i32, i32)> {
        let h = hwnd(raw);
        let mut rect = RECT::default();
        unsafe { GetClientRect(h, &mut rect) }.ok()?;
        let mut origin = POINT { x: 0, y: 0 };
        let _ = unsafe { ClientToScreen(h, &mut origin) };
        Some((origin.x, origin.y, rect.right - rect.left, rect.bottom - rect.top))
    }
}

#[cfg(not(windows))]
mod win {
    pub fn foreground() -> isize {
        0
    }
    pub fn is_foreground(_raw: isize) -> bool {
        false
    }
    pub fn is_minimised(_raw: isize) -> bool {
        false
    }
    pub fn left_button_down() -> bool {
        false
    }
    pub fn client_area(_raw: isize) -> Option<(i32, i32, i32, i32)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_spot_is_right_of_the_life_globe() {
        let cfg = Config { enabled: true, fx: DEFAULT_FX, fy: DEFAULT_FY };
        // 2560x1440 client at the screen origin.
        let (x, y, s) = place(cfg, 0, 0, 2560, 1440);
        assert_eq!(s, 43);
        assert!((350..=385).contains(&(x + s / 2)));
        assert!((1200..=1240).contains(&(y + s / 2)));
    }

    #[test]
    fn drag_round_trips() {
        let cfg = Config { enabled: true, fx: 0.2, fy: 0.4 };
        let (x, y, s) = place(cfg, 100, 50, 1920, 1080);
        let (fx, fy) = fractions(x, y, s, 100, 50, 1080);
        assert!((fx - 0.2).abs() < 0.002 && (fy - 0.4).abs() < 0.002);
    }

    #[test]
    fn stays_inside_the_game() {
        let cfg = Config { enabled: true, fx: 5.0, fy: 5.0 };
        let (x, y, s) = place(cfg, 0, 0, 1920, 1080);
        assert!(x + s <= 1920 && y >= 0);
    }
}
