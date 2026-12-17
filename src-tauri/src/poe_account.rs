//! Reads your equipped gear from your own pathofexile2.com account page, so the
//! Gear tab fills itself in.
//!
//! GGG has no public API for PoE2 characters, and the site's character JSON
//! needs the page's own sign-in. So the overlay opens the account page in its
//! own window (hidden once you're signed in) and a small script on that page
//! passes along the character data the page itself loads. You sign in once in
//! that window; the overlay never sees or stores your password, and the
//! session cookie stays in the overlay's own browser profile.
//!
//! The script talks back with Tauri events (`poe-account-page`,
//! `poe-account-character`), which capabilities/poe-account.json allows for
//! this window on pathofexile2.com only.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "poe-account";
const BASE: &str = "https://pathofexile2.com";

/// Runs at the start of every page load in the account window, before the
/// site's scripts, so it sees the page's own requests.
const CAPTURE_JS: &str = r#"
(function () {
  if (!/(^|\.)pathofexile2\.com$/.test(location.hostname)) return;
  var emit = function (event, payload) {
    try { window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: event, payload: payload }); } catch (e) {}
  };
  var want = /\/internal-api\/my-account\/character\/([0-9a-z]+)/i;
  var send = function (url, text) {
    var m = String(url).match(want);
    if (!m) return;
    try {
      var data = JSON.parse(text);
      if (data && !data.error) emit('poe-account-character', { id: m[1], data: data });
    } catch (e) {}
  };
  var origFetch = window.fetch;
  window.fetch = function (input, init) {
    return origFetch.apply(this, arguments).then(function (res) {
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        if (want.test(url) && res.ok) res.clone().text().then(function (t) { send(url, t); });
      } catch (e) {}
      return res;
    });
  };
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__poeUrl = url;
    return origOpen.apply(this, arguments);
  };
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    var xhr = this;
    xhr.addEventListener('load', function () {
      if (xhr.status === 200 && want.test(xhr.__poeUrl || '')) send(xhr.__poeUrl, xhr.responseText);
    });
    return origSend.apply(this, arguments);
  };
  var report = function () {
    var list = null;
    try {
      var c = JSON.parse(localStorage.getItem('common.characters-pcache') || 'null');
      list = c && c.currentCharacters && c.currentCharacters.value;
    } catch (e) {}
    emit('poe-account-page', {
      path: location.pathname,
      signedIn: !!localStorage.getItem('__POESESSION'),
      characters: list || null,
    });
  };
  window.addEventListener('load', function () { setTimeout(report, 1500); setTimeout(report, 5000); });
})();
"#;

fn url_for(path: &str) -> Result<tauri::Url, String> {
    // Only ever open the account pages, whatever the caller passes.
    if !path.starts_with("/my-account") && !path.starts_with("/login") {
        return Err("not an account page".into());
    }
    format!("{BASE}{path}").parse().map_err(|e| format!("{e}"))
}

/// Open (or reuse) the account window at `path`. Hidden unless `show`.
#[tauri::command]
pub async fn poe_account_open(app: AppHandle, path: String, show: bool) -> Result<(), String> {
    let url = url_for(&path)?;
    if let Some(w) = app.get_webview_window(LABEL) {
        w.navigate(url).map_err(|e| e.to_string())?;
        if show {
            let _ = w.show();
            let _ = w.set_focus();
        }
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::External(url))
        .title("Path of Exile account (for the Gear tab)")
        .inner_size(1100.0, 780.0)
        .center()
        .visible(show)
        .initialization_script(CAPTURE_JS)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Show the account window so you can sign in.
#[tauri::command]
pub fn poe_account_show(app: AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Close the account window (the sign-in cookie is kept).
#[tauri::command]
pub fn poe_account_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.close();
    }
}
