//! Price check backend, ported from Qutm (github.com/Vyary/qutm, Apache-2.0).
//!
//! * `price_copy_item` sends ONE Ctrl+Alt+C (advanced copy) to the focused window (the game) and
//!   returns the copied item text, restoring the previous clipboard. One key
//!   press from the user = one copy, which is what GGG's tool rules allow.
//! * `price_http` makes GET/POST requests for the price widget, limited to the
//!   official trade API, poe.ninja and poe2scout, so the webview avoids CORS.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PRE_DELAY: Duration = Duration::from_millis(20);
const MID_DELAY: Duration = Duration::from_millis(20);
const COPY_TIMEOUT: Duration = Duration::from_millis(500);

#[cfg(target_os = "macos")]
const MODIFIER: Key = Key::Meta;
#[cfg(not(target_os = "macos"))]
const MODIFIER: Key = Key::Control;

#[cfg(target_os = "windows")]
const C_KEY: Key = Key::Other(0x43); // VK_C, layout-independent
#[cfg(not(target_os = "windows"))]
const C_KEY: Key = Key::Unicode('c');

static COPY_LOCK: Mutex<()> = Mutex::new(());

fn send_copy(enigo: &mut Enigo) -> Result<(), String> {
    // Ctrl+Alt+C = PoE2's "advanced" item copy, which includes the
    // { Prefix / Suffix Modifier } headers the parser reads mods from.
    let _ = enigo.key(Key::Shift, Direction::Release);
    let _ = enigo.key(Key::Alt, Direction::Release);

    enigo.key(MODIFIER, Direction::Press).map_err(|e| e.to_string())?;
    let alt = enigo.key(Key::Alt, Direction::Press);
    thread::sleep(PRE_DELAY);
    let pressed_c = alt.and_then(|_| {
        enigo.key(C_KEY, Direction::Press)?;
        thread::sleep(MID_DELAY);
        enigo.key(C_KEY, Direction::Release)
    });
    let released_alt = enigo.key(Key::Alt, Direction::Release);
    let released = enigo.key(MODIFIER, Direction::Release);
    pressed_c.map_err(|e| e.to_string())?;
    released_alt.map_err(|e| e.to_string())?;
    released.map_err(|e| e.to_string())
}

fn wait_for_copy(cb: &mut arboard::Clipboard, sentinel: &str) -> Option<String> {
    let start = Instant::now();
    let mut poll = Duration::from_millis(5);
    while start.elapsed() < COPY_TIMEOUT {
        if let Ok(text) = cb.get_text() {
            if !text.is_empty() && text != sentinel {
                return Some(text);
            }
        }
        thread::sleep(poll);
        poll = (poll * 2).min(Duration::from_millis(40));
    }
    None
}

#[tauri::command(async)]
pub fn price_copy_item() -> Result<String, String> {
    let _guard = match COPY_LOCK.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return Err("Copy already in progress".into()),
    };

    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;

    let original = cb.get_text().ok();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let sentinel = format!("__poe2overlay_copy_{nanos}__");
    cb.set_text(sentinel.clone()).map_err(|e| e.to_string())?;

    let result = send_copy(&mut enigo).and_then(|_| {
        wait_for_copy(&mut cb, &sentinel)
            .ok_or_else(|| "Nothing was copied (hover an item in game first)".to_string())
    });

    let _ = match original {
        Some(orig) => cb.set_text(orig),
        None => cb.clear(),
    };

    result
}

#[derive(serde::Serialize)]
pub struct PriceHttpResponse {
    status: u16,
    retry_after: Option<String>,
    rate_limit_ip_state: Option<String>,
    body: String,
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent(concat!(
                    "PoE2Overlay/",
                    env!("CARGO_PKG_VERSION"),
                    " (personal price check, based on Qutm and Exile Compass)"
                ))
                .timeout(Duration::from_secs(20))
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

const ALLOWED_PREFIXES: &[&str] = &[
    "https://www.pathofexile.com/api/trade2/",
    "https://poe.ninja/poe2/api/",
    "https://api.poe2scout.com/poe2/",
];

#[tauri::command]
pub async fn price_http(
    method: String,
    url: String,
    body: Option<String>,
) -> Result<PriceHttpResponse, String> {
    if !ALLOWED_PREFIXES.iter().any(|p| url.starts_with(p)) {
        return Err(format!("URL not allowed: {url}"));
    }
    let c = client()?;
    let req = match method.as_str() {
        "GET" => c.get(&url),
        "POST" => c
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body.unwrap_or_default()),
        m => return Err(format!("method not allowed: {m}")),
    }
    .header("Accept", "application/json");

    let resp = req.send().await.map_err(|e| e.to_string())?;
    let header = |name: &str| {
        resp.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let retry_after = header("retry-after");
    let rate_limit_ip_state = header("x-rate-limit-ip-state");
    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    Ok(PriceHttpResponse { status, retry_after, rate_limit_ip_state, body })
}
