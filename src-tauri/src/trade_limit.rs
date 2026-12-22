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

/// One rule with its own count. Each rule keeps its own list of hits (like
/// EE2's one RateLimiter per rule): the server's count for the 6-hour rule
/// ("102 of 600") must not be counted against the 10-second rule, which is
/// what locked Alt+D out for ~5 minutes in v1.8.70-72.
#[derive(Debug)]
struct RuleState {
    rule: Rule,
    /// When each request in this rule's window went out, oldest first.
    hits: VecDeque<Instant>,
}

impl RuleState {
    fn window(&self) -> Duration {
        self.rule.window + LATENCY
    }

    fn prune(&mut self, now: Instant) {
        let w = self.window();
        while self.hits.front().is_some_and(|t| now.duration_since(*t) >= w) {
            self.hits.pop_front();
        }
    }

    /// Time until one more request fits this rule.
    fn wait(&self, now: Instant, background: bool) -> Duration {
        let allowed = allowed(self.rule.max, background) as usize;
        if self.hits.len() < allowed {
            return Duration::ZERO;
        }
        // The hit that has to drop out of the window first.
        let oldest = self.hits[self.hits.len() - allowed];
        (oldest + self.window()).saturating_duration_since(now)
    }
}

#[derive(Debug)]
struct Policy {
    rules: Vec<RuleState>,
    /// GGG locked us out (429 / restricted state) until then.
    blocked_until: Option<Instant>,
}

impl Policy {
    fn new(kind: Kind) -> Self {
        Policy {
            rules: kind.defaults().into_iter().map(|rule| RuleState { rule, hits: VecDeque::new() }).collect(),
            blocked_until: None,
        }
    }

    fn prune(&mut self, now: Instant) {
        for r in &mut self.rules {
            r.prune(now);
        }
    }

    /// How long until one more request fits every rule (zero = send now).
    fn wait(&self, now: Instant, background: bool) -> Duration {
        let mut wait = self
            .blocked_until
            .map(|t| t.saturating_duration_since(now))
            .unwrap_or_default();
        for r in &self.rules {
            wait = wait.max(r.wait(now, background));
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
            for r in &mut p.rules {
                r.hits.push_back(now);
            }
        }
        wait
    }

    /// Learn from an answer's headers: the real rules, how many requests the
    /// server has counted (other tools on the same IP count too), and any lockout.
    pub fn update(&self, kind: Kind, now: Instant, header: impl Fn(&str) -> Option<String>, status: u16) {
        let mut map = self.policies.lock().unwrap_or_else(|e| e.into_inner());
        let p = map.entry(kind).or_insert_with(|| Policy::new(kind));

        if let Some(names) = header("x-rate-limit-rules") {
            let mut next: Vec<RuleState> = Vec::new();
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
                    // Keep our own hits for a rule we already had.
                    let mut rs = match p.rules.iter().position(|r| r.rule == rule) {
                        Some(j) => p.rules.swap_remove(j),
                        None => RuleState { rule, hits: VecDeque::new() },
                    };
                    rs.prune(now);
                    if let Some((count, _, restricted)) = state.get(i) {
                        // Server counted more in THIS rule's window than we
                        // did (other tools, or before a restart): pad this
                        // rule only.
                        for _ in (rs.hits.len() as u64)..*count {
                            rs.hits.push_back(now);
                        }
                        if *restricted > 0 {
                            block(p, now + Duration::from_secs(*restricted));
                        }
                    }
                    next.push(rs);
                }
            }
            if !next.is_empty() {
                p.rules = next;
            }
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
    fn long_rule_count_does_not_block_short_rules() {
        // Real headers from Mark's PC, 22 Dec: 102 of 600 searches in 6h.
        let l = Limiter::default();
        let t = Instant::now();
        assert!(l.try_acquire(Kind::Search, true, t).is_zero());
        l.update(
            Kind::Search,
            t,
            headers(&[
                ("x-rate-limit-rules", "Ip"),
                ("x-rate-limit-ip", "5:10:60,15:60:300,30:300:1800,600:21600:3600"),
                ("x-rate-limit-ip-state", "1:10:0,1:60:0,2:300:0,102:21600:0"),
            ]),
            200,
        );
        let t2 = t + Duration::from_secs(60);
        assert!(l.try_acquire(Kind::Search, false, t2).is_zero());
        assert!(l.try_acquire(Kind::Search, true, t2).is_zero());

        let f = Limiter::default();
        assert!(f.try_acquire(Kind::Fetch, true, t).is_zero());
        f.update(
            Kind::Fetch,
            t,
            headers(&[
                ("x-rate-limit-rules", "Ip"),
                ("x-rate-limit-ip", "12:4:10,16:12:300,50:300:300,1000:21600:1800"),
                ("x-rate-limit-ip-state", "1:4:0,1:12:0,2:300:0,203:21600:0"),
            ]),
            200,
        );
        assert!(f.try_acquire(Kind::Fetch, true, t + Duration::from_millis(300)).is_zero());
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
