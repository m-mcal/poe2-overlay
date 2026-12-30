use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

fn http_client_redirects() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent(concat!(
                    "PoE2Overlay/",
                    env!("CARGO_PKG_VERSION"),
                    " (personal build, based on github.com/juddisjudd/exilecompass)"
                ))
                .timeout(std::time::Duration::from_secs(60))
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

use overlay_core::{
    find_poe1_window, find_poe2_window, focus_window, is_window_alive, KeyChord, WindowInfo,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

/// Native window titles and the crash-log folder. The user-facing name in the
/// title bar comes from tauri.conf.json's productName (overridable per run via
/// `bun run dev:app`); this constant stays the release name so a dev run never
/// writes logs to a different folder than the README documents.
const APP_NAME: &str = "ExileCompass";

mod account;
use account::{
    account_begin_link, account_poe_token, account_poll_link, account_status, account_unlink,
};

pub mod audio;
pub mod voice;
use voice::{
    voice_is_listening, voice_list_input_devices, voice_list_phrases, voice_start_listening,
    voice_stop_listening, VoiceState,
};

mod chat;
mod hideout_button;
mod price;
mod trade_limit;
mod remnant;
mod battle;
mod trial_icons;
mod poe_account;
mod trade_login;
mod pob_builds;
mod tts_offline;
use tts_offline::{
    tts_offline_download, tts_offline_remove, tts_offline_speak, tts_offline_voices, TtsOfflineState,
};

mod tts;
use tts::{
    tts_delete_elevenlabs_key_keychain, tts_get_elevenlabs_key_keychain,
    tts_list_elevenlabs_voices, tts_list_output_devices, tts_play_audio, tts_speak_elevenlabs,
    tts_sapi_warm, tts_set_elevenlabs_key_keychain, tts_speak_sapi, tts_stop,
};

/// Resolve the game-specific window finder for a `game` id ("poe1" | "poe2").
/// Unrecognized ids fall back to PoE2 (the app's original/default game).
fn find_window_for_game(game: &str) -> Option<WindowInfo> {
    match game {
        "poe1" => find_poe1_window(),
        _ => find_poe2_window(),
    }
}

fn game_display_name(game: &str) -> &'static str {
    match game {
        "poe1" => "Path of Exile",
        _ => "Path of Exile 2",
    }
}

struct OverlayState {
    game_hwnd: Mutex<Option<isize>>,
    click_through: Mutex<bool>,
    /// Which game the overlay currently targets: "poe1" or "poe2".
    active_game: Mutex<String>,
}

impl OverlayState {
    fn new() -> Self {
        Self {
            game_hwnd: Mutex::new(None),
            click_through: Mutex::new(false),
            active_game: Mutex::new("poe2".to_string()),
        }
    }
}

// ── Persistent settings store (disk-backed) ──────────────────────────────────
//
// WebView2's localStorage is not reliably persisted across dev restarts, so
// config values that must survive restarts (e.g. the chosen log file path) are
// stored in a real JSON file under the OS app-config directory instead.
//
// The file is read once and kept in memory; every change rewrites it through a
// temp file + rename, so a crash mid-write leaves the previous copy intact
// instead of a truncated file that would load as empty and wipe every setting.

#[derive(Default)]
struct SettingsStore(Mutex<Option<HashMap<String, String>>>);

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> HashMap<String, String> {
    settings_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, map: &HashMap<String, String>) -> Result<(), String> {
    let path = settings_path(app)?;
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Run `f` on the in-memory settings map, loading it from disk on first use.
/// The lock is held across any save `f` does, so the file on disk always
/// matches the order changes were made in.
fn with_settings<R>(app: &AppHandle, f: impl FnOnce(&mut HashMap<String, String>) -> R) -> R {
    let store = app.state::<SettingsStore>();
    let mut guard = store.0.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(|| load_settings(app)))
}

fn read_setting(app: &AppHandle, key: &str) -> Option<String> {
    with_settings(app, |map| map.get(key).cloned())
}

/// Whether the in-app updater can self-update this install. Tauri's Linux
/// updater only supports AppImage (it replaces the running AppImage file in
/// place, located via the `APPIMAGE` env var). `.deb` / AUR / other system
/// installs must update through their package manager, so we surface manual
/// update guidance for those instead of an Install button that would fail.
#[tauri::command]
fn update_supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("APPIMAGE").is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

// The store commands stay sync on purpose: they then run in call order on the
// main thread, so two un-awaited sets of the same key can't land reversed.
#[tauri::command]
fn store_get(app: AppHandle, key: String) -> Option<String> {
    read_setting(&app, &key)
}

#[tauri::command]
fn store_set(app: AppHandle, key: String, value: String) -> Result<(), String> {
    with_settings(&app, |map| {
        if map.get(&key) == Some(&value) {
            return Ok(());
        }
        let prev = map.insert(key.clone(), value);
        if let Err(e) = save_settings(&app, map) {
            match prev {
                Some(old) => {
                    map.insert(key, old);
                }
                None => {
                    map.remove(&key);
                }
            }
            return Err(e);
        }
        Ok(())
    })
}

#[tauri::command]
fn store_remove(app: AppHandle, key: String) -> Result<(), String> {
    with_settings(&app, |map| {
        let Some(prev) = map.remove(&key) else {
            return Ok(());
        };
        if let Err(e) = save_settings(&app, map) {
            map.insert(key, prev);
            return Err(e);
        }
        Ok(())
    })
}

// ── Window bounds restore ─────────────────────────────────────────────────────
//
// The overlay window position/size is saved by the frontend (debounced) under
// this key in settings.json. We restore it here in Rust, before the window is
// shown, so there's no visible jump from the centered default to the saved spot.

const WINDOW_BOUNDS_KEY: &str = "EXILECOMPASS_WINDOW_BOUNDS_V1";

#[derive(serde::Serialize, serde::Deserialize)]
struct WindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// Apply the last saved window bounds, if any look sane and land on a monitor.
/// Silently leaves the window centered (its build default) when there's nothing
/// valid to restore — e.g. first run, or a saved spot that's now fully off-screen
/// because a monitor was unplugged.
fn restore_window_bounds(app: &AppHandle, window: &WebviewWindow) {
    let Some(raw) = read_setting(app, WINDOW_BOUNDS_KEY) else {
        return;
    };
    let Ok(b) = serde_json::from_str::<WindowBounds>(&raw) else {
        return;
    };
    // Reject degenerate sizes (a collapsed/zeroed save would lose the window).
    if b.width < 200 || b.height < 200 {
        return;
    }

    // Only restore the position if the window would be at least partially visible
    // on some connected monitor; otherwise keep the centered default.
    let on_monitor = window
        .available_monitors()
        .map(|monitors| {
            monitors.iter().any(|m| {
                let pos = m.position();
                let size = m.size();
                let (mx, my) = (pos.x, pos.y);
                let (mw, mh) = (size.width as i32, size.height as i32);
                let (bw, bh) = (b.width as i32, b.height as i32);
                // Axis-aligned overlap between the saved rect and this monitor.
                b.x < mx + mw && b.x + bw > mx && b.y < my + mh && b.y + bh > my
            })
        })
        .unwrap_or(false);

    apply_window_bounds(window, &b, on_monitor);
    log_window_bounds("restored", window, &b);

    // Windows can still rescale the window once it settles on a monitor with
    // another display scale, so look again shortly after and correct it.
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let size_ok = window
            .outer_size()
            .map(|s| s.width == b.width && s.height == b.height)
            .unwrap_or(true);
        if !size_ok && !window.is_minimized().unwrap_or(false) {
            log_window_bounds("size drifted", &window, &b);
            apply_window_bounds(&window, &b, on_monitor);
        }
    });
}

/// Move first, then size: crossing to a monitor with a different display scale
/// makes Windows rescale the window, which would undo a size set beforehand.
/// The rescale can nudge the position too, so that is set once more at the end.
fn apply_window_bounds(window: &WebviewWindow, b: &WindowBounds, move_window: bool) {
    let position = tauri::PhysicalPosition::new(b.x, b.y);
    if move_window {
        let _ = window.set_position(position);
    }
    let _ = window.set_size(tauri::PhysicalSize::new(b.width, b.height));
    if move_window {
        let _ = window.set_position(position);
    }
}

fn log_window_bounds(what: &str, window: &WebviewWindow, saved: &WindowBounds) {
    let size = window.outer_size().unwrap_or_default();
    let pos = window.outer_position().unwrap_or_default();
    price::plog(&format!(
        "[window] {what}: saved {}x{} at {},{}; now {}x{} at {},{} scale {}",
        saved.width, saved.height, saved.x, saved.y,
        size.width, size.height, pos.x, pos.y,
        window.scale_factor().unwrap_or(1.0),
    ));
}

/// Save the bounds as the window closes, so a resize just before closing isn't
/// lost to the frontend's debounce. A minimized window reports a tiny size far
/// off-screen, which must not replace the real one.
fn save_window_bounds(window: &tauri::Window) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    let bounds = WindowBounds { x: pos.x, y: pos.y, width: size.width, height: size.height };
    if let Ok(raw) = serde_json::to_string(&bounds) {
        let _ = store_set(window.app_handle().clone(), WINDOW_BOUNDS_KEY.to_string(), raw);
    }
}

// ── Log file detection ────────────────────────────────────────────────────────

/// Locate Client.txt for "poe1" | "poe2", cheapest/most-precise first. Never
/// brute-forces drives — every tier asks something that already knows.
#[tauri::command]
async fn detect_log_file(game: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || find_log_file(game))
        .await
        .ok()
        .flatten()
}

fn find_log_file(game: String) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(path) = detect_log_from_game_window(&game) {
            return Some(path);
        }
        if let Some(path) = detect_log_from_ggg_registry_windows(&game) {
            return Some(path);
        }
    }

    for path in steam_library_log_paths(&game) {
        if std::path::Path::new(&path).exists() {
            return Some(path);
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(path) = detect_log_from_uninstall_registry_windows(&game) {
            return Some(path);
        }
        if let Some(path) = detect_log_from_shortcuts_windows(&game) {
            return Some(path);
        }
    }

    for path in candidate_log_paths(&game) {
        if std::path::Path::new(&path).exists() {
            return Some(path);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn client_log_in(dir: &std::path::Path) -> Option<String> {
    let candidate = dir.join("logs").join("Client.txt");
    candidate.exists().then(|| candidate.to_string_lossy().into_owned())
}

/// Runs a PowerShell command hidden (`-WindowStyle Hidden` + CREATE_NO_WINDOW,
/// so no console flash) and returns its trimmed stdout, or None.
#[cfg(target_os = "windows")]
fn run_powershell_hidden(script: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

/// The running game's own exe: window title → PID → image path. A process-name
/// prefix can't tell PoE1 from PoE2 (both ship as PathOfExile*.exe); the title can.
#[cfg(target_os = "windows")]
fn detect_log_from_game_window(game: &str) -> Option<String> {
    let window = find_window_for_game(game)?;
    let exe = overlay_core::window_exe_path(window.hwnd)?;
    client_log_in(std::path::Path::new(&exe).parent()?)
}

#[cfg(target_os = "windows")]
fn read_hkcu_string(subkey: &str, value: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (subkey, value) = (wide(subkey), wide(value));
    let mut len: u32 = 0;
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut len,
        )
    };
    if rc != 0 || len < 2 {
        return None;
    }
    let mut buf = vec![0u16; (len as usize).div_ceil(2)];
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut len,
        )
    };
    if rc != 0 {
        return None;
    }
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let text = String::from_utf16_lossy(&buf[..end]).trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// GGG's standalone launcher records its directory only here; its uninstall
/// entries (Burn bundle + MSI) leave InstallLocation empty.
#[cfg(target_os = "windows")]
fn detect_log_from_ggg_registry_windows(game: &str) -> Option<String> {
    let subkey = format!(r"Software\GrindingGearGames\{}", game_display_name(game));
    let dir = read_hkcu_string(&subkey, "InstallLocation")?;
    client_log_in(std::path::Path::new(&dir))
}

/// Uninstall-hive InstallLocation, for installers that fill it in.
#[cfg(target_os = "windows")]
fn detect_log_from_uninstall_registry_windows(game: &str) -> Option<String> {
    let filter = if game == "poe1" {
        "$_.DisplayName -like 'Path of Exile*' -and $_.DisplayName -notlike 'Path of Exile 2*' -and $_.InstallLocation"
    } else {
        "$_.DisplayName -like 'Path of Exile 2*' -and $_.InstallLocation"
    };
    let script = format!(
        "$keys = @(\
           'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',\
           'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',\
           'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'\
         ); \
         (Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object {{ {filter} }} | Select-Object -First 1).InstallLocation"
    );
    let install_dir = run_powershell_hidden(&script)?;
    client_log_in(std::path::Path::new(&install_dir))
}

/// Start Menu / desktop shortcuts are machine-wide, so they also cover an
/// install made under a different Windows user account.
#[cfg(target_os = "windows")]
fn detect_log_from_shortcuts_windows(game: &str) -> Option<String> {
    let script = "$sh = New-Object -ComObject WScript.Shell; \
        Get-ChildItem \"$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\", \
          \"$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\", \
          \"$env:PUBLIC\\Desktop\", \"$env:USERPROFILE\\Desktop\" \
          -Recurse -Filter 'Path of Exile*.lnk' -ErrorAction SilentlyContinue | \
        ForEach-Object { $_.BaseName + '|' + $sh.CreateShortcut($_.FullName).TargetPath }";
    let output = run_powershell_hidden(script)?;
    output.lines().find_map(|line| {
        let (name, target) = line.split_once('|')?;
        let is_poe2 = name.trim().starts_with("Path of Exile 2");
        if is_poe2 != (game != "poe1") {
            return None;
        }
        client_log_in(std::path::Path::new(target.trim()).parent()?)
    })
}

/// Every Client.txt path implied by the user's *actual* configured Steam
/// library folders (parsed from Steam's own `libraryfolders.vdf`), covering
/// any drive/mount without guessing. A second library on a bigger/faster
/// drive is an extremely common real-world Steam setup that a hardcoded
/// candidate list can never reach.
fn steam_library_log_paths(game: &str) -> Vec<String> {
    let steam_dir = if game == "poe1" { "Path of Exile" } else { "Path of Exile 2" };
    let mut out = Vec::new();
    for steam_root in steam_install_roots() {
        let vdf = steam_root.join("steamapps").join("libraryfolders.vdf");
        for lib in parse_steam_library_paths(&vdf) {
            out.push(
                std::path::Path::new(&lib)
                    .join("steamapps")
                    .join("common")
                    .join(steam_dir)
                    .join("logs")
                    .join("Client.txt")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    out
}

/// Candidate Steam install directories to look for `libraryfolders.vdf` in.
/// Steam's own install dir always counts as one of its library folders, so
/// finding it via the registry (Windows) or its well-known config paths
/// (Linux, including the Flatpak sandbox location) is enough to then read
/// every *other* library folder the user has added, on any drive/mount.
fn steam_install_roots() -> Vec<std::path::PathBuf> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Some(path) = steam_path_from_registry_windows() {
            roots.push(std::path::PathBuf::from(path));
        }
        roots.push(std::path::PathBuf::from(r"C:\Program Files (x86)\Steam"));
        roots.push(std::path::PathBuf::from(r"C:\Program Files\Steam"));
    }

    #[cfg(target_os = "linux")]
    {
        let home = std::env::var("HOME").unwrap_or_default();
        let data_home = std::env::var("XDG_DATA_HOME").unwrap_or_else(|_| format!("{home}/.local/share"));
        roots.push(std::path::PathBuf::from(format!("{data_home}/Steam")));
        roots.push(std::path::PathBuf::from(format!("{home}/.steam/steam")));
        roots.push(std::path::PathBuf::from(format!(
            "{home}/.var/app/com.valvesoftware.Steam/data/Steam"
        )));
    }

    roots.retain(|p| p.join("steamapps").join("libraryfolders.vdf").is_file());
    roots
}

#[cfg(target_os = "windows")]
fn steam_path_from_registry_windows() -> Option<String> {
    read_hkcu_string(r"Software\Valve\Steam", "SteamPath")
}

/// Minimal VDF (Valve Data Format) extractor — just pulls `"path"  "<value>"`
/// lines out of `libraryfolders.vdf` rather than implementing a full VDF
/// parser, which is all this needs. VDF escapes backslashes as `\\`.
fn parse_steam_library_paths(vdf_path: &std::path::Path) -> Vec<String> {
    let Ok(content) = std::fs::read_to_string(vdf_path) else {
        return Vec::new();
    };
    content
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if !trimmed.starts_with("\"path\"") {
                return None;
            }
            let rest = &trimmed["\"path\"".len()..];
            let mut parts = rest.splitn(3, '"');
            parts.next(); // whitespace before the opening quote
            let value = parts.next()?;
            Some(value.replace("\\\\", "\\"))
        })
        .collect()
}

fn candidate_log_paths(game: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let name = game_display_name(game); // "Path of Exile" | "Path of Exile 2"
    let steam_dir = if game == "poe1" {
        "Path of Exile"
    } else {
        "Path of Exile 2"
    };

    #[cfg(target_os = "windows")]
    {
        for var in &["PROGRAMFILES(X86)", "PROGRAMFILES"] {
            if let Ok(root) = std::env::var(var) {
                paths.push(format!(
                    r"{root}\Grinding Gear Games\{name}\logs\Client.txt"
                ));
                paths.push(format!(
                    r"{root}\Steam\steamapps\common\{steam_dir}\logs\Client.txt"
                ));
            }
        }
        // Hard-coded fallbacks in case env vars are absent
        for base in [
            r"C:\Program Files (x86)",
            r"C:\Program Files",
        ] {
            paths.push(format!(r"{base}\Grinding Gear Games\{name}\logs\Client.txt"));
            paths.push(format!(
                r"{base}\Steam\steamapps\common\{steam_dir}\logs\Client.txt"
            ));
        }
    }

    #[cfg(target_os = "linux")]
    {
        let home = std::env::var("HOME").unwrap_or_default();
        let data_home = std::env::var("XDG_DATA_HOME")
            .unwrap_or_else(|_| format!("{home}/.local/share"));
        let wine_dir = if game == "poe1" {
            "path-of-exile"
        } else {
            "path-of-exile-2"
        };

        paths.extend([
            format!("{data_home}/Steam/steamapps/common/{steam_dir}/logs/Client.txt"),
            format!("{home}/.steam/steam/steamapps/common/{steam_dir}/logs/Client.txt"),
            format!("{home}/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/{steam_dir}/logs/Client.txt"),
            format!("{home}/Games/{wine_dir}/drive_c/Program Files/Grinding Gear Games/{name}/logs/Client.txt"),
            format!("{home}/.wine/drive_c/Program Files/Grinding Gear Games/{name}/logs/Client.txt"),
        ]);
    }

    paths
}

// ── Log file tail-reading ─────────────────────────────────────────────────────

#[derive(serde::Serialize)]
struct LogTailResult {
    lines: Vec<String>,
    file_size: u64,
    /// Where the next read should start: just past the last complete line.
    next_offset: u64,
}

/// Most of a backlog to replay after the overlay was closed while the game
/// wrote to the log; anything older is skipped. Client.txt never rotates, so
/// an uncapped gap can reach hundreds of MB.
const MAX_LOG_CATCHUP_BYTES: u64 = 2 * 1024 * 1024;

/// Read the complete lines added to a log file since `from_byte`.
/// If the file is smaller than `from_byte` (truncated/rotated), `file_size`
/// will be less than `from_byte` and the caller should reset its offset.
#[tauri::command]
async fn read_log_tail(path: String, from_byte: u64) -> Result<LogTailResult, String> {
    tauri::async_runtime::spawn_blocking(move || read_log_tail_blocking(&path, from_byte))
        .await
        .map_err(|e| e.to_string())?
}

fn read_log_tail_blocking(path: &str, from_byte: u64) -> Result<LogTailResult, String> {
    use std::fs::File;
    use std::io::{Read, Seek, SeekFrom};

    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let file_size = file.metadata().map_err(|e| e.to_string())?.len();

    if from_byte >= file_size {
        return Ok(LogTailResult { lines: vec![], file_size, next_offset: file_size });
    }

    let capped = file_size - from_byte > MAX_LOG_CATCHUP_BYTES;
    let start = if capped { file_size - MAX_LOG_CATCHUP_BYTES } else { from_byte };
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity((file_size - start) as usize);
    file.take(file_size - start).read_to_end(&mut buf).map_err(|e| e.to_string())?;

    let skip = if capped { buf.iter().position(|&b| b == b'\n').map_or(buf.len(), |i| i + 1) } else { 0 };
    let end = buf.iter().rposition(|&b| b == b'\n').map_or(skip, |i| (i + 1).max(skip));

    let lines = buf[skip..end]
        .split(|&b| b == b'\n')
        .filter(|l| !l.is_empty())
        .map(|l| String::from_utf8_lossy(l.strip_suffix(b"\r").unwrap_or(l)).into_owned())
        .collect();

    Ok(LogTailResult { lines, file_size, next_offset: start + end as u64 })
}

#[derive(serde::Serialize)]
struct LogGrepResult {
    lines: Vec<String>,
    /// Where the next scan should start: just past the last complete line.
    next_offset: u64,
    /// Timestamp ("YYYY/MM/DD hh:mm:ss") of the last complete line in the file.
    last_ts: Option<String>,
}

const LOG_OPENING: &[u8] = b"***** LOG FILE OPENING *****";

/// The "YYYY/MM/DD hh:mm:ss" a Client.txt line starts with.
fn log_ts(line: &[u8]) -> Option<&[u8]> {
    let ts = line.get(..19)?;
    (ts[4] == b'/' && ts[10] == b' ' && ts[13] == b':' && ts[0].is_ascii_digit()).then_some(ts)
}

/// Every complete line from `from_byte` on that contains `needle`. Streams the
/// file, so a first scan of a years-old Client.txt (hundreds of MB) is fine;
/// only the matching lines cross to the webview. Each game launch also yields
/// "<time of the last line before it> [SESSION END]", so the Maps tab knows when
/// the game was closed. Used by the Maps tab to count and time every map
/// instance since the league started.
#[tauri::command]
async fn grep_log(path: String, from_byte: u64, needle: String) -> Result<LogGrepResult, String> {
    tauri::async_runtime::spawn_blocking(move || grep_log_blocking(&path, from_byte, &needle))
        .await
        .map_err(|e| e.to_string())?
}

fn grep_log_blocking(path: &str, from_byte: u64, needle: &str) -> Result<LogGrepResult, String> {
    use std::fs::File;
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    // A file smaller than the saved offset was replaced: start over.
    let start = if from_byte > size { 0 } else { from_byte };
    // Timestamp of the line just before `start`, in case the first new line
    // is a game launch.
    let mut prev_ts: Option<Vec<u8>> = None;
    if start > 0 {
        let back = start.min(4096);
        file.seek(SeekFrom::Start(start - back)).map_err(|e| e.to_string())?;
        let mut chunk = vec![0u8; back as usize];
        file.read_exact(&mut chunk).map_err(|e| e.to_string())?;
        let body = chunk.strip_suffix(b"\n").unwrap_or(&chunk);
        let line = body.rsplit(|&b| b == b'\n').next().unwrap_or(body);
        prev_ts = log_ts(line).map(|t| t.to_vec());
    }
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let needle = needle.as_bytes();
    let mut lines = Vec::new();
    let mut offset = start;
    let mut buf = Vec::with_capacity(512);
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).map_err(|e| e.to_string())?;
        // Stop before a half-written last line; the next scan picks it up.
        if n == 0 || buf.last() != Some(&b'\n') {
            break;
        }
        offset += n as u64;
        if buf.windows(LOG_OPENING.len()).any(|w| w == LOG_OPENING) {
            if let Some(ts) = &prev_ts {
                lines.push(format!("{} [SESSION END]", String::from_utf8_lossy(ts)));
            }
        } else if !needle.is_empty() && buf.windows(needle.len()).any(|w| w == needle) {
            let line = buf.strip_suffix(b"\n").unwrap_or(&buf);
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            lines.push(String::from_utf8_lossy(line).into_owned());
        }
        if let Some(ts) = log_ts(&buf) {
            prev_ts = Some(ts.to_vec());
        }
    }
    Ok(LogGrepResult {
        lines,
        next_offset: offset,
        last_ts: prev_ts.map(|t| String::from_utf8_lossy(&t).into_owned()),
    })
}

/// Read an entire UTF-8 text file (used for importing GGG `.build` files).
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Kept alive for the session: on Linux the copied text is served by this
/// handle and disappears when it is dropped.
static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

/// Put `text` on the system clipboard. The webview's `navigator.clipboard`
/// refuses unless the overlay has focus, and for a voice command the game has it.
#[tauri::command]
fn copy_text(text: String) -> Result<(), String> {
    let mut slot = CLIPBOARD.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_none() {
        *slot = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
    }
    slot.as_mut().unwrap().set_text(text).map_err(|e| e.to_string())
}

// ── Build folder library ──────────────────────────────────────────────────────

#[derive(serde::Serialize)]
struct BuildFileEntry {
    name: String,
    path: String,
    /// Last-modified time in milliseconds since the Unix epoch (for sorting).
    modified: u64,
    author: Option<String>,
    /// Raw GGG ascendancy id, e.g. "Mercenary2" (class name + ascendancy index).
    ascendancy: Option<String>,
}

/// A real `.build` file is a few KB of JSON; skip anything far bigger.
const MAX_BUILD_META_BYTES: u64 = 4 * 1024 * 1024;

/// The `author`/`ascendancy` fields of a `.build` file, for grouping the picker.
/// Unreadable or malformed files simply group as unknown.
fn read_build_meta(path: &std::path::Path) -> (Option<String>, Option<String>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return (None, None);
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
        return (None, None);
    };
    let field = |key: &str| {
        json.get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    (field("author"), field("ascendancy"))
}

/// List the `.build` files in a folder (e.g. the GGG BuildPlanner directory),
/// newest first. Used by the Build tab's build-library picker.
#[tauri::command]
async fn list_build_files(dir: String) -> Result<Vec<BuildFileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || read_build_files(&dir))
        .await
        .map_err(|e| e.to_string())?
}

fn read_build_files(dir: &str) -> Result<Vec<BuildFileEntry>, String> {
    use std::time::UNIX_EPOCH;

    let entries = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    let mut builds = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        // `.build` only, case-insensitive.
        let is_build = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("build"))
            .unwrap_or(false);
        if !is_build {
            continue;
        }

        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();

        let meta = entry.metadata().ok();

        let modified = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let (author, ascendancy) = match meta.as_ref().map(|m| m.len()) {
            Some(len) if len <= MAX_BUILD_META_BYTES => read_build_meta(&path),
            _ => (None, None),
        };

        builds.push(BuildFileEntry {
            name,
            path: path.to_string_lossy().into_owned(),
            modified,
            author,
            ascendancy,
        });
    }

    builds.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(builds)
}

/// Return the default GGG BuildPlanner folder
/// (`<Documents>/My Games/<game>/BuildPlanner`) if it exists.
#[tauri::command]
fn detect_build_folder(app: AppHandle, game: String) -> Option<String> {
    let docs = app.path().document_dir().ok()?;
    let folder = docs
        .join("My Games")
        .join(game_display_name(&game))
        .join("BuildPlanner");
    if folder.is_dir() {
        Some(folder.to_string_lossy().into_owned())
    } else {
        None
    }
}

// ── pobb.in fetch (bypasses browser CORS) ────────────────────────────────────

/// Fetch the raw PoB export code for a given pobb.in build ID.
/// Done from Rust so browser CORS restrictions don't apply.
#[tauri::command]
async fn fetch_pobb_code(build_id: String) -> Result<String, String> {
    let url = format!("https://pobb.in/{}/raw", build_id);
    let client = http_client_redirects()?;

    let response = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("Network error fetching pobb.in: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "pobb.in returned HTTP {} — paste the export code directly instead",
            response.status()
        ));
    }

    response.text().await.map_err(|e| e.to_string())
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Return the current game window info (for whichever game is active) without attaching.
#[tauri::command]
fn find_game_window(state: State<'_, OverlayState>) -> Option<WindowInfo> {
    find_window_for_game(&state.active_game.lock().unwrap())
}

/// Switch which game the overlay targets ("poe1" | "poe2"). Takes effect on the
/// next attach/status check — does not itself move or detach anything.
#[tauri::command]
fn set_active_game(state: State<'_, OverlayState>, game: String) {
    *state.active_game.lock().unwrap() = game;
}

/// Find and remember the active game's window handle. Does not move or resize the overlay.
#[tauri::command]
fn attach_to_game(state: State<'_, OverlayState>) -> Result<WindowInfo, String> {
    let game = state.active_game.lock().unwrap().clone();
    let info = find_window_for_game(&game)
        .ok_or_else(|| format!("{} window not found", game_display_name(&game)))?;
    *state.game_hwnd.lock().unwrap() = Some(info.hwnd);
    // Auto-hide triggers only fire while this window is foreground.
    overlay_core::set_hook_foreground_target(info.hwnd);
    Ok(info)
}

/// Detach the overlay from the game window (stop tracking it).
#[tauri::command]
fn detach_from_game(state: State<'_, OverlayState>) {
    *state.game_hwnd.lock().unwrap() = None;
    // No game tracked → disable triggers so stray keypresses can't hide the overlay.
    overlay_core::set_hook_foreground_target(0);
}

// ── Auto-hide triggers ────────────────────────────────────────────────────────

/// A trigger chord sent from the frontend (key already resolved to a Windows VK).
#[derive(serde::Deserialize)]
struct TriggerChord {
    vk: u32,
    ctrl: bool,
    shift: bool,
    alt: bool,
}

/// Replace the set of game keybinds that auto-hide the overlay. The low-level
/// keyboard hook observes these without consuming the keystroke.
#[tauri::command]
fn set_overlay_triggers(chords: Vec<TriggerChord>) {
    let chords = chords
        .into_iter()
        .map(|c| KeyChord {
            vk: c.vk,
            ctrl: c.ctrl,
            shift: c.shift,
            alt: c.alt,
        })
        .collect();
    overlay_core::set_trigger_chords(chords);
}

/// Toggle click-through / interactive mode for the overlay.
/// In click-through mode the overlay is visible but all mouse events pass to the game.
#[tauri::command]
fn set_click_through(
    window: WebviewWindow,
    state: State<'_, OverlayState>,
    enabled: bool,
) -> Result<(), String> {
    window
        .set_ignore_cursor_events(enabled)
        .map_err(|e| e.to_string())?;
    *state.click_through.lock().unwrap() = enabled;
    Ok(())
}

// ── Secondary overlay widget windows ─────────────────────────────────────────
//
// Glanceable HUDs (Act-Decoder, PoB tree overlay, macro wheel, etc.) need to
// float over the game independently of whichever tab is active in the main
// window, and need their own independent click-through state — Tauri's
// `set_ignore_cursor_events` is all-or-nothing per window, so one shared
// overlay window can't do this. Each widget gets its own always-on-top,
// borderless, transparent `WebviewWindow` pointed at the `/widget` route
// (`?widget=<id>` tells the frontend which widget to render); labels must be
// prefixed `widget-` to match the `widget-*` capability.

/// Create (or no-op if already open) a secondary overlay widget window.
/// `label` must be unique per widget instance (prefix `widget-`); `widget` is
/// the id the frontend's `/widget` route reads to pick what to render.
// `async fn` here is load-bearing, not cosmetic: this command is invoked from
// the WebView2 IPC callback, which runs on the main UI thread. A plain `fn`
// command executes inline on that same thread, and `WebviewWindowBuilder::build()`
// needs the main thread's message loop free to pump WebView2's async
// environment setup — calling it while already inside that thread's IPC
// callback deadlocks (window frame appears, content never loads, no
// panic/error). Marking this `async` dispatches it onto Tauri's async runtime
// instead, off the UI thread, so `build()` can complete normally.
#[tauri::command]
async fn create_widget_window(
    app: AppHandle,
    state: State<'_, OverlayState>,
    label: String,
    widget: String,
    x: Option<i32>,
    y: Option<i32>,
    width: Option<f64>,
    height: Option<f64>,
    visible: Option<bool>,
) -> Result<(), String> {
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }

    let url = tauri::WebviewUrl::App(format!("widget?widget={widget}").into());
    // The zone layout widget also lists the zone's campaign notes under the map.
    // The price check lists trade results under the item, so it needs room.
    let (dw, dh) = match widget.as_str() {
        "zone-layout" => (340.0, 600.0),
        "price-check" => (460.0, 680.0),
        _ => (320.0, 260.0),
    };
    // A size the user dragged the widget to last time wins, unless it is
    // too small to be usable.
    let w = width.filter(|v| *v >= 240.0).unwrap_or(dw);
    let h = height.filter(|v| *v >= 200.0).unwrap_or(dh);
    let window = tauri::WebviewWindowBuilder::new(&app, &label, url)
        .title(APP_NAME)
        .inner_size(w, h)
        .decorations(false)
        .transparent(want_transparent())
        .always_on_top(true)
        .resizable(true)
        .shadow(false)
        .skip_taskbar(true)
        .center()
        // Hidden = preloaded (the price check), so the first hotkey press
        // doesn't wait for a webview to start.
        .visible(visible.unwrap_or(true))
        .build()
        .map_err(|e| e.to_string())?;

    if let (Some(px), Some(py)) = (x, y) {
        let on_monitor = window
            .available_monitors()
            .map(|monitors| {
                monitors.iter().any(|m| {
                    let pos = m.position();
                    let size = m.size();
                    px < pos.x + size.width as i32
                        && px + 320 > pos.x
                        && py < pos.y + size.height as i32
                        && py + 260 > pos.y
                })
            })
            .unwrap_or(false);
        if on_monitor {
            let _ = window.set_position(tauri::PhysicalPosition::new(px, py));
        }
    }

    let click_through = *state.click_through.lock().unwrap_or_else(|e| e.into_inner());
    if click_through {
        let _ = window.set_ignore_cursor_events(true);
    }
    Ok(())
}

/// Bring the attached game window to the foreground.
#[tauri::command]
fn focus_game(state: State<'_, OverlayState>) -> bool {
    let hwnd = *state.game_hwnd.lock().unwrap();
    match hwnd {
        Some(h) if is_window_alive(h) => focus_window(h),
        _ => false,
    }
}

/// Dev/testing bypass for PoE2 process/window detection.
///
/// Enabled when either:
/// - `EXILECOMPASS_NO_DETECT` environment variable is set (non-empty), or
/// - `--no-detect` appears in app arguments (for `tauri dev -- --no-detect`).
fn no_detect_mode() -> bool {
    std::env::var_os("EXILECOMPASS_NO_DETECT").is_some()
        || std::env::args().any(|arg| arg == "--no-detect")
}

/// Return current overlay status for the frontend.
#[tauri::command]
fn get_overlay_status(state: State<'_, OverlayState>) -> serde_json::Value {
    let hwnd = *state.game_hwnd.lock().unwrap();
    let click_through = *state.click_through.lock().unwrap();
    let game_alive = hwnd.map(is_window_alive).unwrap_or(false);
    let no_detect = no_detect_mode();

    serde_json::json!({
        "attached": hwnd.is_some() && game_alive,
        "clickThrough": click_through,
        // In no-detect mode we force the frontend out of the "waiting for game"
        // gate and skip auto-attach polling, so UI tools can be tested standalone.
        // While attached to a live window there's nothing to search for —
        // skip the once-a-second EnumWindows walk.
        "gameRunning": no_detect || game_alive || find_window_for_game(&state.active_game.lock().unwrap()).is_some(),
        // Only Windows can enumerate and attach to the PoE2 window. Elsewhere the
        // overlay runs standalone: the frontend skips the "waiting for game" gate
        // and the auto-attach polling, showing the tools immediately.
        "standalone": no_detect || cfg!(not(target_os = "windows")),
        // Whether the window was created transparent. When false (Linux default),
        // the frontend fills the backdrop opaque + squares the corners so the area
        // outside the rounded shell doesn't show the webview's white surface.
        "transparent": want_transparent(),
    })
}

/// Show and focus the main window once the frontend has painted its first frame.
#[tauri::command]
fn window_show_main(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// ── Crash logging ─────────────────────────────────────────────────────────────
//
// On Linux the app is usually launched without an attached console, so a panic
// or a failed `Builder::run` leaves the user with nothing to report. Persist the
// error to a file under the OS data dir (no AppHandle required) so it can be
// retrieved after the fact.

fn crash_log_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA")
            .map(|d| std::path::PathBuf::from(d).join(APP_NAME).join("logs"))
    }
    #[cfg(target_os = "linux")]
    {
        let data = std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .map(|h| std::path::PathBuf::from(h).join(".local").join("share"))
            });
        data.map(|d| d.join("exilecompass").join("logs"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

fn write_crash_log(contents: &str) {
    if let Some(dir) = crash_log_dir() {
        if std::fs::create_dir_all(&dir).is_ok() {
            let _ = std::fs::write(dir.join("crash.txt"), contents);
        }
    }
    eprintln!("ExileCompass crashed: {contents}");
}

/// Decide whether the overlay window should be transparent.
/// Transparency relies on WebKitGTK's GPU compositing, which fails to initialize
/// on many Linux GPU/driver/Wayland combinations and is the most common reason
/// the app "won't open". Default it off on Linux; let users opt back in with
/// `EXILECOMPASS_TRANSPARENT=1` if their compositor handles it.
fn want_transparent() -> bool {
    if cfg!(target_os = "linux") {
        // Software rendering disables compositing, so transparency would paint
        // black — never request it in that mode.
        std::env::var_os("EXILECOMPASS_TRANSPARENT").is_some()
            && std::env::var_os("EXILECOMPASS_SOFTWARE_RENDER").is_none()
    } else {
        true
    }
}

/// Whether to force Mesa software rendering (`LIBGL_ALWAYS_SOFTWARE=1`).
///
/// This is OFF by default. Forcing llvmpipe was found to *cause* blank/white
/// windows on some stacks (notably when combined with disabled compositing),
/// and our known-good sibling project never forces it. Leave the GL stack alone
/// and only opt in when a user explicitly sets `EXILECOMPASS_SOFTWARE_RENDER=1`.
#[cfg(target_os = "linux")]
fn want_software_render() -> bool {
    std::env::var_os("EXILECOMPASS_SOFTWARE_RENDER").is_some()
}

// ── Entry point ───────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    {
        // NOTE: This mirrors the minimal WebKitGTK recipe used by our known-good
        // sibling Tauri app. Earlier, heavier workarounds here (forcing
        // GDK_BACKEND=x11,wayland and LIBGL_ALWAYS_SOFTWARE=1) were themselves a
        // cause of blank/white windows — especially inside VMs — so they are gone.
        // Each remaining flag respects an explicit user override.

        // WebKitGTK ≥2.40 defaults to a DMA-BUF EGL renderer that aborts with
        // "Could not create default EGL display: EGL_BAD_PARAMETER" on many Linux
        // GPU/driver/compositor combos. Disable it before GTK initializes.
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        // Disabling GPU compositing covers the remaining blank-window reports the
        // DMA-BUF flag alone doesn't. Skip it only when the user is opting into a
        // transparent overlay (which needs compositing) without software render.
        if (!want_transparent() || want_software_render())
            && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none()
        {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }

        // Software rendering is OFF unless explicitly requested. See
        // want_software_render() for why forcing it by default was harmful.
        if want_software_render() {
            std::env::set_var("LIBGL_ALWAYS_SOFTWARE", "1");
        }
    }

    // Persist panic info so headless Linux launches leave something to report.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write_crash_log(&info.to_string());
        default_hook(info);
    }));

    // reqwest shares the updater plugin's `rustls-no-provider` build, which panics on any client built before a provider is installed.
    let _ = rustls::crypto::ring::default_provider().install_default();

    let result = tauri::Builder::default()
        // Must be registered before any other plugin: it needs to intercept a
        // second launch before anything else (tray, global shortcuts, etc.)
        // sets up and potentially collides with the first instance's state —
        // e.g. the click-through global hotkey, which a second instance would
        // otherwise fail to register since the first instance still holds it.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(OverlayState::new())
        .manage(VoiceState::new())
        .manage(SettingsStore::default())
        .manage(TtsOfflineState::new())
        .plugin(tauri_plugin_opener::init())
        // Closing the main window quits the app. Hidden widgets (the preloaded
        // price check, the hideout button) would otherwise keep it running with
        // no window, and single-instance then swallows every new launch.
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { .. } => save_window_bounds(window),
                tauri::WindowEvent::Destroyed => window.app_handle().exit(0),
                _ => {}
            }
        })
        .setup(|app| {
            price::init_log(app.handle());
            // Window is built here (not in tauri.conf.json) so transparency can be
            // decided per-platform. Keep these props in sync with the config notes.
            let window = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title(APP_NAME)
                .inner_size(553.0, 680.0)
                .min_inner_size(328.0, 420.0)
                // Start hidden on Linux so we can reveal after the first frontend
                // paint (avoids white/blank first frame on some WebKitGTK stacks).
                .visible(!cfg!(target_os = "linux"))
                .decorations(false)
                .transparent(want_transparent())
                .always_on_top(true)
                .resizable(true)
                .shadow(false)
                .center()
                .build()?;

            // Restore the last saved position/size over the centered default,
            // before the window paints, so there's no visible jump.
            restore_window_bounds(&app.handle(), &window);

            #[cfg(target_os = "linux")]
            {
                // Show immediately rather than waiting for the frontend's
                // window_show_main signal. A WebKitGTK webview built in a hidden
                // window can have its render loop throttled so requestAnimationFrame
                // never fires (see tauri-apps/tauri#11856) — the reveal signal then
                // never arrives and the window is stuck blank. Our known-good
                // sibling app shows immediately on Linux for exactly this reason and
                // accepts a brief startup flash. The frontend's later
                // window_show_main call is harmless (show() is idempotent).
                let _ = window.show();
                let _ = window.set_focus();
            }

            // Install the global keyboard hook for auto-hide triggers. It emits
            // an event the frontend listens for; it never consumes the keystroke.
            let handle = app.handle().clone();
            overlay_core::start_keyboard_hook(move || {
                let _ = handle.emit("overlay-trigger", ());
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chat::chat_send,
            hideout_button::hideout_button_config,
            hideout_button::hideout_button_drag_start,
            hideout_button::hideout_button_press,
            hideout_button::hideout_button_size,
            price::price_copy_item,
            price::price_http,
            price::price_log,
            remnant::remnant_scan,
            remnant::remnant_watch_set,
            remnant::remnant_overlay_show,
            remnant::remnant_overlay_hide,
            remnant::remnant_overlay_visible,
            remnant::trial_watch_set,
            remnant::trial_overlay_show,
            remnant::trial_overlay_hide,
            remnant::battle_watch_set,
            remnant::battle_overlay_show,
            remnant::battle_overlay_hide,
            trade_login::trade_login_open,
            poe_account::poe_account_open,
            poe_account::poe_account_show,
            poe_account::poe_account_close,
            pob_builds::pob_builds_folder,
            pob_builds::list_pob_builds,
            find_game_window,
            set_active_game,
            attach_to_game,
            detach_from_game,
            set_click_through,
            set_overlay_triggers,
            create_widget_window,
            focus_game,
            get_overlay_status,
            detect_log_file,
            read_log_tail,
            grep_log,
            read_text_file,
            copy_text,
            list_build_files,
            detect_build_folder,
            fetch_pobb_code,
            window_show_main,
            update_supported,
            store_get,
            store_set,
            store_remove,
            voice_list_phrases,
            voice_list_input_devices,
            voice_is_listening,
            voice_start_listening,
            voice_stop_listening,
            tts_speak_sapi,
            tts_sapi_warm,
            tts_speak_elevenlabs,
            tts_list_elevenlabs_voices,
            tts_list_output_devices,
            tts_play_audio,
            tts_stop,
            tts_offline_voices,
            tts_offline_download,
            tts_offline_remove,
            tts_offline_speak,
            tts_set_elevenlabs_key_keychain,
            tts_get_elevenlabs_key_keychain,
            tts_delete_elevenlabs_key_keychain,
            account_begin_link,
            account_poll_link,
            account_status,
            account_unlink,
            account_poe_token,
        ])
        .run(tauri::generate_context!());

    if let Err(e) = result {
        write_crash_log(&format!("error while running tauri application: {e}"));
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tail(path: &std::path::Path, from: u64) -> LogTailResult {
        tauri::async_runtime::block_on(read_log_tail(path.to_string_lossy().into_owned(), from)).unwrap()
    }

    fn temp_log(name: &str, content: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("exilecompass-test-{}-{name}.txt", std::process::id()));
        std::fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn log_tail_leaves_a_partial_line_for_the_next_poll() {
        let path = temp_log("partial", b"one\r\ntwo\r\nthr");
        let r = tail(&path, 0);
        assert_eq!(r.lines, ["one", "two"]);
        assert_eq!(r.next_offset, 10);

        std::fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(b"ee\r\n").unwrap();
        let r = tail(&path, r.next_offset);
        assert_eq!(r.lines, ["three"]);
        assert_eq!(r.next_offset, r.file_size);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn log_tail_at_or_past_the_end_reads_nothing() {
        let path = temp_log("end", b"one\r\n");
        let r = tail(&path, 5);
        assert!(r.lines.is_empty());
        assert_eq!(r.next_offset, 5);
        let r = tail(&path, u64::MAX);
        assert!(r.lines.is_empty());
        assert_eq!(r.file_size, 5);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn log_tail_caps_a_long_backlog_at_a_line_boundary() {
        let line = b"2026/09/27 12:00:00 filler line\r\n";
        let count = (MAX_LOG_CATCHUP_BYTES as usize / line.len()) * 2;
        let mut content = line.repeat(count);
        content.extend_from_slice(b"last\r\n");
        let path = temp_log("cap", &content);
        let r = tail(&path, 0);
        assert_eq!(r.next_offset, content.len() as u64);
        assert_eq!(r.lines.last().map(String::as_str), Some("last"));
        assert!(r.lines[..r.lines.len() - 1].iter().all(|l| l == "2026/09/27 12:00:00 filler line"));
        assert!(r.lines.len() < count / 2 + 2);
        std::fs::remove_file(path).unwrap();
    }
}
