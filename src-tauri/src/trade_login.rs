//! Your sign-in on the official trade site, for the Wealth and Selling sync.
//!
//! The trade site refuses to search by account for signed-out visitors ("Query
//! is too complex ... Logging in will increase this limit"). So you sign in
//! once on pathofexile.com in a window of the overlay, and the sync sends that
//! session along, to www.pathofexile.com only. The overlay never sees your
//! password, and the session is read from the overlay's browser profile when
//! needed: it is never logged, saved elsewhere or passed to the frontend.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const LABEL: &str = "trade-login";
const LOGIN_URL: &str = "https://www.pathofexile.com/login";
const TRADE_API: &str = "https://www.pathofexile.com/api/trade2/";
const SESSION_COOKIE: &str = "POESESSID";

/// The Cookie header for a signed-in trade call, or None when there is no
/// session. Call from async commands only: reading cookies in a sync command
/// deadlocks WebView2.
pub fn session_header(app: &AppHandle, url: &str) -> Option<reqwest::header::HeaderValue> {
    if !url.starts_with(TRADE_API) {
        return None;
    }
    // All overlay windows share one browser profile, so any window will do.
    let cookies = app.get_webview_window("main")?.cookies_for_url(TRADE_API.parse().ok()?).ok()?;
    let session = cookies.iter().find(|c| c.name() == SESSION_COOKIE && !c.value().is_empty())?;
    let mut v = reqwest::header::HeaderValue::from_str(&format!("{SESSION_COOKIE}={}", session.value())).ok()?;
    v.set_sensitive(true);
    Some(v)
}

/// Open the pathofexile.com sign-in page. Emits `trade-login-closed` when the
/// window closes, so the sync can try again.
#[tauri::command]
pub async fn trade_login_open(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let url = LOGIN_URL.parse().map_err(|e| format!("{e}"))?;
    let w = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::External(url))
        .title("Sign in to Path of Exile, then close this window")
        .inner_size(1100.0, 780.0)
        .center()
        // The main window is always on top while the game runs.
        .always_on_top(true)
        .build()
        .map_err(|e| e.to_string())?;
    w.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = app.emit("trade-login-closed", ());
        }
    });
    Ok(())
}
