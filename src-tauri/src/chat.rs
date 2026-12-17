//! Chat command buttons: send ONE chat line (e.g. `/hideout`) to the game.
//!
//! The frontend focuses the game window first (`focus_game`), then calls
//! `chat_send`. One click from the user = one chat message, which is what
//! GGG's tool rules allow (one server action per user action). The line goes
//! in by clipboard paste (Enter, Ctrl+A, Ctrl+V, Enter) so keyboard layout
//! doesn't matter, and the previous clipboard is put back afterwards.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

const STEP: Duration = Duration::from_millis(30);
/// Give the game time to read the clipboard before we restore it.
const RESTORE_DELAY: Duration = Duration::from_millis(150);
const MAX_LEN: usize = 120;

#[cfg(target_os = "macos")]
const MODIFIER: Key = Key::Meta;
#[cfg(not(target_os = "macos"))]
const MODIFIER: Key = Key::Control;

#[cfg(target_os = "windows")]
const A_KEY: Key = Key::Other(0x41); // VK_A, layout-independent
#[cfg(not(target_os = "windows"))]
const A_KEY: Key = Key::Unicode('a');
#[cfg(target_os = "windows")]
const V_KEY: Key = Key::Other(0x56); // VK_V
#[cfg(not(target_os = "windows"))]
const V_KEY: Key = Key::Unicode('v');

static CHAT_LOCK: Mutex<()> = Mutex::new(());

/// Only plain slash commands, one line, short. Keeps a bad setting from
/// typing arbitrary text into the game.
fn validate(text: &str) -> Result<&str, String> {
    let t = text.trim();
    if !t.starts_with('/') || t.len() < 2 {
        return Err("Chat buttons only send /commands".into());
    }
    if t.len() > MAX_LEN || t.chars().any(|c| c.is_control()) {
        return Err("Chat command is too long or has line breaks".into());
    }
    Ok(t)
}

fn tap(enigo: &mut Enigo, key: Key) -> Result<(), String> {
    enigo.key(key, Direction::Click).map_err(|e| e.to_string())?;
    thread::sleep(STEP);
    Ok(())
}

fn chord(enigo: &mut Enigo, key: Key) -> Result<(), String> {
    enigo.key(MODIFIER, Direction::Press).map_err(|e| e.to_string())?;
    let r = enigo.key(key, Direction::Click);
    let released = enigo.key(MODIFIER, Direction::Release);
    r.map_err(|e| e.to_string())?;
    released.map_err(|e| e.to_string())?;
    thread::sleep(STEP);
    Ok(())
}

#[tauri::command(async)]
pub fn chat_send(text: String) -> Result<(), String> {
    let line = validate(&text)?;
    let _guard = match CHAT_LOCK.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return Err("Already sending".into()),
    };

    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    let original = cb.get_text().ok();
    cb.set_text(line.to_string()).map_err(|e| e.to_string())?;

    // Stray modifiers from the click would turn Enter into something else.
    for k in [Key::Shift, Key::Alt, Key::Control] {
        let _ = enigo.key(k, Direction::Release);
    }

    let result = (|| {
        tap(&mut enigo, Key::Return)?; // open chat
        chord(&mut enigo, A_KEY)?; // select anything left in the box
        chord(&mut enigo, V_KEY)?; // paste the command over it
        tap(&mut enigo, Key::Return) // send
    })();

    thread::sleep(RESTORE_DELAY);
    let _ = match original {
        Some(orig) => cb.set_text(orig),
        None => cb.clear(),
    };
    result
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn accepts_slash_commands() {
        assert_eq!(validate(" /hideout ").unwrap(), "/hideout");
    }

    #[test]
    fn rejects_other_text() {
        assert!(validate("hello").is_err());
        assert!(validate("/").is_err());
        assert!(validate("/hideout\n/kick").is_err());
    }
}
