//! One rate limiter for every call to GGG's trade API, shared by all windows.
//!
//! The main window (Wealth sync, Selling checks, Gear upgrade scans) and the
//! price-check widget are separate webviews, so a limiter in JS can't see what
//! the other window has spent. When the background syncs had used up the
//! trade site's allowance, an Alt+D search ran straight into HTTP 429 and a
//! GGG lockout, which is where "the price check takes ages or fails" came from.
//!
//! Modelled on Exiled Exchange 2's RateLimiter: learn the real limits from the
//! `X-Rate-Limit-*` headers of each answer, keep our own count of requests in
//! each window, and wait *before* sending instead of ever hitting a 429.
//! On top of that, background requests leave a quarter of every window
//! unused, so an interactive price check always has room to go out at once.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Extra margin on every window: the server's clock and ours disagree a bit.
const LATENCY: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Search,
    Fetch,
    Exchange,
}

impl Kind {
    /// Which limited endpoint a URL is, or None for unlimited ones (data/…).
    pub fn of(url: &str) -> Option<Kind> {
        let rest = url.strip_prefix("https://www.pathofexile.com/api/trade2/")?;
        if rest.starts_with("search/") {
            Some(Kind::Search)
        } else if rest.starts_with("fetch/") {
            Some(Kind::Fetch)
        } else if rest.starts_with("exchange/") {
            Some(Kind::Exchange)
        } else {
            None
        }
    }

    /// Limits used until the first answer tells us the real ones.
    fn defaults(self) -> Vec<Rule> {
        let r = |max, secs| Rule { max, window: Duration::from_secs(secs) };
        match self {
            Kind::Search => vec![r(5, 10), r(15, 60), r(30, 300)],
            Kind::Fetch => vec![r(12, 4), r(16, 12)],
            Kind::Exchange => vec![r(5, 10), r(15, 60), r(30, 300)],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rule {
    pub max: u32,
    pub window: Duration,
}

#[derive(Debug)]
struct Policy {
    rules: Vec<Rule>,
    /// When each request we sent went out, oldest first.
    hits: VecDeque<Instant>,
    /// GGG locked us out (429 / restricted state) until then.
    blocked_until: Option<Instant>,
}

impl Policy {
    fn new(kind: Kind) -> Self {
        Policy { rules: kind.defaults(), hits: VecDeque::new(), blocked_until: None }
    }

    fn prune(&mut self, now: Instant) {
        let longest = self.rules.iter().map(|r| r.window).max().unwrap_or_default() + LATENCY;
        while self.hits.front().is_some_and(|t| now.duration_since(*t) >= longest) {
            self.hits.pop_front();
        }
    }

    /// How long until one more request fits every rule (zero = send now).
    fn wait(&self, now: Instant, background: bool) -> Duration {
        let mut wait = self
            .blocked_until
            .map(|t| t.saturating_duration_since(now))
            .unwrap_or_default();
        for rule in &self.rules {
            let allowed = allowed(rule.max, background) as usize;
            let window = rule.window + LATENCY;
            let inside: Vec<&Instant> =
                self.hits.iter().filter(|t| now.duration_since(**t) < window).collect();
            if inside.len() >= allowed {
                // The request that has to drop out of the window first.
                let oldest = inside[inside.len() - allowed];
                wait = wait.max((*oldest + window).saturating_duration_since(now));
            }
        }
        wait
    }
}

/// Requests a caller may have in one window. Background work keeps a quarter
/// (at least one) free for price checks the player is waiting on.
pub fn allowed(max: u32, background: bool) -> u32 {
    if !background {
        return max.max(1);
    }
    let reserve = (max / 4).max(1);
    max.saturating_sub(reserve).max(1)
}

#[derive(Default)]
pub struct Limiter {
    policies: Mutex<HashMap<Kind, Policy>>,
}

impl Limiter {
    /// Take a slot now (returns zero), or say how long until one is free.
    pub fn try_acquire(&self, kind: Kind, background: bool, now: Instant) -> Duration {
        let mut map = self.policies.lock().unwrap_or_else(|e| e.into_inner());
        let p = map.entry(kind).or_insert_with(|| Policy::new(kind));
        p.prune(now);
        let wait = p.wait(now, background);
        if wait.is_zero() {
            p.hits.push_back(now);
        }
        wait
    }

    /// Learn from an answer's headers: the real rules, how many requests the
    /// server has counted (other tools on the same IP count too), and any lockout.
    pub fn update(&self, kind: Kind, now: Instant, header: impl Fn(&str) -> Option<String>, status: u16) {
        let mut map = self.policies.lock().unwrap_or_else(|e| e.into_inner());
        let p = map.entry(kind).or_insert_with(|| Policy::new(kind));

        if let Some(names) = header("x-rate-limit-rules") {
            let mut rules = Vec::new();
            for name in names.split(',').map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()) {
                let (Some(limits), state) =
                    (header(&format!("x-rate-limit-{name}")), header(&format!("x-rate-limit-{name}-state")))
                else {
                    continue;
                };
                let limits = parse_triples(&limits);
                let state = state.map(|s| parse_triples(&s)).unwrap_or_default();
                for (i, (max, window, _)) in limits.iter().enumerate() {
                    if *max == 0 || *window == 0 {
                        continue;
                    }
                    let rule = Rule { max: *max as u32, window: Duration::from_secs(*window) };
                    rules.push(rule);
                    if let Some((count, _, restricted)) = state.get(i) {
                        // Server counted more than we did: pad our count.
                        let w = rule.window + LATENCY;
                        let ours = p.hits.iter().filter(|t| now.duration_since(**t) < w).count() as u64;
                        for _ in ours..*count {
                            p.hits.push_back(now);
                        }
                        if *restricted > 0 {
                            block(p, now + Duration::from_secs(*restricted));
                        }
                    }
                }
            }
            if !rules.is_empty() {
                p.rules = rules;
            }
            let mut sorted: Vec<Instant> = p.hits.drain(..).collect();
            sorted.sort();
            p.hits = sorted.into();
        }

        if status == 429 {
            let secs = header("retry-after").and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(60);
            block(p, now + Duration::from_secs(secs));
        }
    }
}

fn block(p: &mut Policy, until: Instant) {
    if p.blocked_until.is_none_or(|t| t < until) {
        p.blocked_until = Some(until);
    }
}

/// "8:10:60,15:60:300" -> [(8,10,60),(15,60,300)]
fn parse_triples(s: &str) -> Vec<(u64, u64, u64)> {
    s.split(',')
        .filter_map(|part| {
            let mut it = part.trim().split(':').map(|n| n.trim().parse::<u64>().ok());
            Some((it.next()??, it.next()??, it.next().flatten().unwrap_or(0)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |k: &str| pairs.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).map(|(_, v)| v.to_string())
    }

    #[test]
    fn kinds() {
        assert_eq!(Kind::of("https://www.pathofexile.com/api/trade2/search/poe2/X"), Some(Kind::Search));
        assert_eq!(Kind::of("https://www.pathofexile.com/api/trade2/fetch/a,b?query=q"), Some(Kind::Fetch));
        assert_eq!(Kind::of("https://www.pathofexile.com/api/trade2/data/stats"), None);
        assert_eq!(Kind::of("https://poe.ninja/poe2/api/x"), None);
    }

    #[test]
    fn background_leaves_room_for_price_checks() {
        assert_eq!(allowed(8, true), 6);
        assert_eq!(allowed(5, true), 4);
        assert_eq!(allowed(2, true), 1);
        assert_eq!(allowed(1, true), 1);
        assert_eq!(allowed(8, false), 8);

        let l = Limiter::default();
        let t = Instant::now();
        for _ in 0..4 {
            assert!(l.try_acquire(Kind::Search, true, t).is_zero());
        }
        // Background is now held back, the player's check still goes.
        assert!(!l.try_acquire(Kind::Search, true, t).is_zero());
        assert!(l.try_acquire(Kind::Search, false, t).is_zero());
        assert!(!l.try_acquire(Kind::Search, false, t).is_zero());
        // After the 10s window (+ margin) it frees up.
        let later = t + Duration::from_millis(10_600);
        assert!(l.try_acquire(Kind::Search, true, later).is_zero());
    }

    #[test]
    fn learns_rules_and_server_state() {
        let l = Limiter::default();
        let t = Instant::now();
        assert!(l.try_acquire(Kind::Search, false, t).is_zero());
        l.update(
            Kind::Search,
            t,
            headers(&[
                ("x-rate-limit-rules", "Ip"),
                ("x-rate-limit-ip", "8:10:60,15:60:300"),
                ("x-rate-limit-ip-state", "7:10:0,7:60:0"),
            ]),
            200,
        );
        // Server says 7 of 8 used: one more for the player, none for background.
        assert!(!l.try_acquire(Kind::Search, true, t).is_zero());
        assert!(l.try_acquire(Kind::Search, false, t).is_zero());
        let w = l.try_acquire(Kind::Search, false, t);
        assert!(w > Duration::from_secs(9) && w <= Duration::from_millis(10_500), "{w:?}");
    }

    #[test]
    fn lockout_from_429_and_restricted_state() {
        let l = Limiter::default();
        let t = Instant::now();
        l.update(Kind::Fetch, t, headers(&[("retry-after", "30")]), 429);
        let w = l.try_acquire(Kind::Fetch, false, t);
        assert_eq!(w, Duration::from_secs(30));

        l.update(
            Kind::Search,
            t,
            headers(&[
                ("x-rate-limit-rules", "Account,Ip"),
                ("x-rate-limit-account", "3:5:60"),
                ("x-rate-limit-account-state", "1:5:0"),
                ("x-rate-limit-ip", "8:10:60"),
                ("x-rate-limit-ip-state", "9:10:60"),
            ]),
            200,
        );
        assert_eq!(l.try_acquire(Kind::Search, false, t), Duration::from_secs(60));
    }
}
