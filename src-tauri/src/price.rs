//! Price check backend, ported from Qutm (github.com/Vyary/qutm, Apache-2.0).
//!
//! * `price_copy_item` sends ONE Ctrl+Alt+C (advanced copy) to the focused window (the game) and
//!   returns the copied item text, restoring the previous clipboard. One key
//!   press from the user = one copy, which is what GGG's tool rules allow.
//! * `price_http` makes GET/POST requests for the price widget, limited to the
//!   official trade API, poe.ninja and poe2scout, so the webview avoids CORS.
//!   Trade calls from every window share one rate limiter (trade_limit.rs).

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::sync::{Mutex, OnceLock};
use std::thread;

use crate::trade_limit::{Kind, Limiter};
use std::io::Write;
use std::path::PathBuf;
use tauri::Manager;

// ── price-check log ─────────────────────────────────────────────────────────
// price-check.log next to settings.json: every price request (time, waits,
// status) and the widget's steps, so a slow or failed check can be traced on
// the player's PC. Capped at ~1 MB (older half moved to price-check.old.log).

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());
const LOG_MAX: u64 = 1024 * 1024;

pub fn init_log(app: &tauri::AppHandle) {
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = LOG_PATH.set(dir.join("price-check.log"));
        plog(&format!("--- app start v{} ---", app.package_info().version));
    }
}

pub fn plog(line: &str) {
    let Some(path) = LOG_PATH.get() else { return };
    let _g = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if std::fs::metadata(path).map(|m| m.len() > LOG_MAX).unwrap_or(false) {
        let _ = std::fs::rename(path, path.with_file_name("price-check.old.log"));
    }
    let ts = chrono_like_now();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{ts} {line}");
    }
}

/// "HH:MM:SS.mmm" UTC, without pulling in a date crate.
fn chrono_like_now() -> String {
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let s = d.as_secs() % 86_400;
    format!("{:02}:{:02}:{:02}.{:03}Z", s / 3600, (s / 60) % 60, s % 60, d.subsec_millis())
}

/// Widget-side steps ("[w] got item", "[w] poe.ninja ready 120ms", …).
#[tauri::command(async)]
pub fn price_log(line: String) {
    plog(&format!("[w] {}", line.chars().take(400).collect::<String>()));
}

fn short_url(url: &str) -> &str {
    let u = url.strip_prefix("https://").unwrap_or(url);
    &u[..u.len().min(110)]
}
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
                .connect_timeout(Duration::from_secs(5))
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

fn limiter() -> &'static Limiter {
    static LIMITER: OnceLock<Limiter> = OnceLock::new();
    LIMITER.get_or_init(Limiter::default)
}

/// Longest a request waits here for the trade rate limit before answering
/// "429, retry after N s" without going out. A price check the player is
/// looking at gives up quickly (the widget shows a countdown and retries);
/// background syncs just wait their turn.
const INTERACTIVE_MAX_WAIT: Duration = Duration::from_secs(4);
const BACKGROUND_MAX_WAIT: Duration = Duration::from_secs(30);
const INTERACTIVE_TIMEOUT: Duration = Duration::from_secs(8);

async fn sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || thread::sleep(d)).await;
}

/// Wait for a trade-API slot. Err(seconds) = too long, tell the caller to retry then.
async fn acquire(kind: Kind, interactive: bool) -> Result<(), u64> {
    let max_wait = if interactive { INTERACTIVE_MAX_WAIT } else { BACKGROUND_MAX_WAIT };
    let start = Instant::now();
    loop {
        let wait = limiter().try_acquire(kind, !interactive, Instant::now());
        if wait.is_zero() {
            return Ok(());
        }
        if start.elapsed() + wait > max_wait {
            return Err(wait.as_secs_f64().ceil().max(1.0) as u64);
        }
        sleep(wait).await;
    }
}

#[tauri::command]
pub async fn price_http(
    app: tauri::AppHandle,
    method: String,
    url: String,
    body: Option<String>,
    interactive: Option<bool>,
    signed_in: Option<bool>,
) -> Result<PriceHttpResponse, String> {
    if !ALLOWED_PREFIXES.iter().any(|p| url.starts_with(p)) {
        return Err(format!("URL not allowed: {url}"));
    }
    let kind = Kind::of(&url);
    let t0 = Instant::now();
    if let Some(kind) = kind {
        if let Err(secs) = acquire(kind, interactive.unwrap_or(false)).await {
            plog(&format!("{method} {} -> local 429, retry in {secs}s", short_url(&url)));
            // Answer like the trade site would, without spending a request.
            return Ok(PriceHttpResponse {
                status: 429,
                retry_after: Some(secs.to_string()),
                rate_limit_ip_state: None,
                body: format!(r#"{{"error":{{"code":3,"message":"Waiting for the trade site's rate limit ({secs}s)"}}}}"#),
            });
        }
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
    let session = if signed_in.unwrap_or(false) { crate::trade_login::session_header(&app, &url) } else { None };
    let signed = session.is_some();
    let req = match session {
        Some(v) => req.header("Cookie", v),
        None => req,
    };
    // A trade call the player is waiting on gives up on a stuck connection
    // sooner (the widget retries it once) instead of sitting there for 20s.
    let req = if interactive.unwrap_or(false) && kind.is_some() {
        req.timeout(INTERACTIVE_TIMEOUT)
    } else {
        req
    };

    let waited = t0.elapsed();
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            plog(&format!("{method} {} -> FAILED after {}ms: {e}", short_url(&url), t0.elapsed().as_millis()));
            return Err(e.to_string());
        }
    };
    let header = |name: &str| {
        resp.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let status = resp.status().as_u16();
    if let Some(kind) = kind {
        limiter().update(kind, Instant::now(), &header, status);
        if let (Some(l), Some(st)) = (header("x-rate-limit-ip"), header("x-rate-limit-ip-state")) {
            plog(&format!("  limits {l} state {st}"));
        }
    }
    let retry_after = header("retry-after");
    let rate_limit_ip_state = header("x-rate-limit-ip-state");
    let body = match resp.text().await {
        Ok(b) => b,
        Err(e) => {
            plog(&format!("{method} {} -> {status}, body FAILED after {}ms: {e}", short_url(&url), t0.elapsed().as_millis()));
            return Err(e.to_string());
        }
    };
    plog(&format!(
        "{method} {} -> {status} {}B in {}ms{}{}{}",
        short_url(&url),
        body.len(),
        t0.elapsed().as_millis(),
        if waited.as_millis() > 50 { format!(" (waited {}ms for rate limit)", waited.as_millis()) } else { String::new() },
        if interactive.unwrap_or(false) { " [alt+d]" } else { "" },
        if signed { " [signed in]" } else { "" },
    ));
    Ok(PriceHttpResponse { status, retry_after, rate_limit_ip_state, body })
}
