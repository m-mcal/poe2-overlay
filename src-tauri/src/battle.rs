#![cfg_attr(not(windows), allow(dead_code))]
//! Conquerors of Wraeclast: reads the "Battlefield" placement screen.
//!
//! Three things are picked out of one picture of the game, by pixels alone:
//! - the eight portraits of your own army panel (bottom left) and their counts,
//! - the round troop badges standing on the field (position, side, count),
//! - a small picture ("signature") of every portrait, so the frontend can
//!   recognise troops whose name it has read from a tooltip once.
//!
//! Sizes were measured on Mark's 3440x1440 screenshots (25 Dec) and scale with
//! the height of the game window; the army panel hangs on the bottom-left corner.

use serde::Serialize;

/// Signature grid (SIG x SIG cells, RGB each).
const SIG: usize = 12;
/// Digit template grid.
const GW: usize = 8;
const GH: usize = 12;

#[derive(Debug, Clone, Serialize)]
pub struct ArmySlot {
    /// 0-3 = top row, 4-7 = bottom row of the panel.
    pub index: usize,
    /// Portrait rectangle, physical pixels in the game's client area.
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub count: Option<u32>,
    pub sig: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FieldBadge {
    /// Centre and radius of the round portrait.
    pub x: f32,
    pub y: f32,
    pub r: f32,
    /// By where it stands. The colour behind a portrait is the troop's faction,
    /// which both sides can share.
    pub enemy: bool,
    pub count: Option<u32>,
    pub sig: Vec<u8>,
    /// Rows at the top of `sig` that lie behind the title bar.
    pub hidden: usize,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct BattleView {
    pub army: Vec<ArmySlot>,
    pub field: Vec<FieldBadge>,
    /// The siege weapon tile stands above the army panel: this battle needs one.
    pub siege: bool,
}

/// One top-down BGRA picture.
pub struct Pic<'a> {
    pub pixels: &'a [u8],
    pub width: i32,
    pub height: i32,
}

impl Pic<'_> {
    /// (r, g, b); black outside the picture.
    fn at(&self, x: i32, y: i32) -> (i32, i32, i32) {
        if x < 0 || y < 0 || x >= self.width || y >= self.height {
            return (0, 0, 0);
        }
        let i = ((y * self.width + x) * 4) as usize;
        (self.pixels[i + 2] as i32, self.pixels[i + 1] as i32, self.pixels[i] as i32)
    }

    fn light(&self, x: i32, y: i32) -> i32 {
        let (r, g, b) = self.at(x, y);
        r.max(g).max(b)
    }

    /// Brightness of the white count text; the box's tan border counts as dark.
    fn ink(&self, x: i32, y: i32) -> i32 {
        let (r, g, b) = self.at(x, y);
        let hi = r.max(g).max(b);
        if hi - r.min(g).min(b) > 25 { 0 } else { hi }
    }

    /// The flat near-black fill of a count box.
    fn box_fill(&self, x: i32, y: i32) -> bool {
        let (r, g, b) = self.at(x, y);
        let hi = r.max(g).max(b);
        hi <= 30 && hi - r.min(g).min(b) <= 6
    }

    /// Average colours of a SIG x SIG grid over a rectangle.
    fn signature(&self, x: f32, y: f32, w: f32, h: f32) -> Vec<u8> {
        let mut out = Vec::with_capacity(SIG * SIG * 3);
        let (cw, ch) = (w / SIG as f32, h / SIG as f32);
        for gy in 0..SIG {
            for gx in 0..SIG {
                let (x0, y0) = ((x + gx as f32 * cw) as i32, (y + gy as f32 * ch) as i32);
                let (nx, ny) = ((cw.ceil() as i32).max(1), (ch.ceil() as i32).max(1));
                let (mut r, mut g, mut b) = (0, 0, 0);
                for py in y0..y0 + ny {
                    for px in x0..x0 + nx {
                        let c = self.at(px, py);
                        r += c.0;
                        g += c.1;
                        b += c.2;
                    }
                }
                let n = nx * ny;
                out.extend_from_slice(&[(r / n) as u8, (g / n) as u8, (b / n) as u8]);
            }
        }
        out
    }
}

/// Everything on the placement screen, or an empty view elsewhere.
pub fn read(pic: &Pic) -> BattleView {
    let army = army_slots(pic);
    // No army panel, no battlefield: skip the full-picture search.
    if army.is_empty() {
        return BattleView::default();
    }
    BattleView { field: field_badges(pic), siege: siege_tile(pic), army }
}

/// The siege weapon's picture: 12x12 cells of brightness, 0-f.
const SIEGE_TILE: &str = "8999999abbba8abbba89acda8aaaa4659cca8a9ab766abba799997849bba79997653aaba6886445579a9676655858898566655668887546444656776445434656656232223332332";

/// Whether the siege weapon tile is shown above the army panel.
fn siege_tile(pic: &Pic) -> bool {
    let s = pic.height as f32 / 1440.0;
    let sig = pic.signature(6.0 * s, pic.height as f32 - 360.0 * s, 122.0 * s, 108.0 * s);
    // Leave out the top right corner, where a check mark shows once it's placed.
    let keep = |i: &usize| i % SIG < 8 || i / SIG > 3;
    let seen: Vec<f32> = (0..SIG * SIG).filter(keep).map(|i| &sig[i * 3..i * 3 + 3]).map(|c| (c[0] as f32 + c[1] as f32 + c[2] as f32) / 3.0).collect();
    let known: Vec<f32> = SIEGE_TILE
        .chars()
        .enumerate()
        .filter(|(i, _)| keep(i))
        .map(|(_, c)| c.to_digit(16).unwrap_or(0) as f32)
        .collect();
    // Correlation, so overall brightness doesn't matter.
    let mean = |v: &[f32]| v.iter().sum::<f32>() / v.len() as f32;
    let (a, b) = (mean(&seen), mean(&known));
    let (mut top, mut da, mut db) = (0.0, 0.0, 0.0);
    for (x, y) in seen.iter().zip(&known) {
        top += (x - a) * (y - b);
        da += (x - a) * (x - a);
        db += (y - b) * (y - b);
    }
    da > 0.0 && top / (da * db).sqrt() > 0.75
}

fn army_slots(pic: &Pic) -> Vec<ArmySlot> {
    let s = pic.height as f32 / 1440.0;
    let mut out = Vec::new();
    for index in 0..8 {
        let x = (86.0 + 135.0 * (index % 4) as f32) * s;
        let y = pic.height as f32 - (229.0 - 117.0 * (index / 4) as f32) * s;
        // The count box: dark fill between two lighter borders.
        let (bx0, bx1) = ((x + 41.0 * s).round() as i32, (x + 85.0 * s).round() as i32);
        // Tall digits reach almost to the top border, so take the cleaner of two rows.
        let dark = [78.4f32, 79.4]
            .iter()
            .map(|dy| (y + dy * s).round() as i32)
            .map(|fill| (bx0..bx1).filter(|&px| pic.box_fill(px, fill)).count() as i32)
            .max()
            .unwrap_or(0);
        let above = (y + 76.8 * s).round() as i32;
        let lit = (bx0..bx1).filter(|&px| (above - 1..=above + 1).any(|py| pic.light(px, py) > 70)).count() as i32;
        if dark * 10 < (bx1 - bx0) * 9 || lit * 10 < (bx1 - bx0) * 7 {
            continue;
        }
        let count = read_number(
            pic,
            (x + 41.0 * s).round() as i32,
            (y + 80.0 * s).round() as i32,
            (x + 85.0 * s).round() as i32,
            (y + 97.0 * s).round() as i32,
        );
        out.push(ArmySlot {
            index,
            x,
            y,
            w: 126.0 * s,
            h: 107.0 * s,
            count,
            sig: pic.signature(x + 34.0 * s, y + 5.0 * s, 82.0 * s, 70.0 * s),
        });
    }
    out
}

/// Height of the "Battlefield" title bar at 1440 px.
const TITLE: f32 = 74.0;

fn field_badges(pic: &Pic) -> Vec<FieldBadge> {
    let s = pic.height as f32 / 1440.0;
    let want = 51.0 * s;
    let (min, max) = ((want * 0.9 - 1.0) as i32, (want * 1.1 + 2.0) as i32);
    let mut out: Vec<FieldBadge> = Vec::new();
    for y in 2..pic.height - (26.0 * s) as i32 {
        let mut x = 0;
        while x < pic.width {
            if !pic.box_fill(x, y) {
                x += 1;
                continue;
            }
            let x0 = x;
            while x < pic.width && pic.box_fill(x, y) {
                x += 1;
            }
            let len = x - x0;
            if len < min || len > max {
                continue;
            }
            // Top edge of a box: a light border just above, dark below.
            let step = (len / 12).max(1) as usize;
            let probes: Vec<i32> = (x0 + 2..x - 2).step_by(step).collect();
            let lit = probes.iter().filter(|&&px| pic.light(px, y - 1).max(pic.light(px, y - 2)) > 70).count();
            if lit * 10 < probes.len() * 8 {
                continue;
            }
            // Below: nothing but fill and white digits. Four digits reach over
            // the side borders, so the edges can't be checked on their own.
            let (mut fill, mut text, mut all) = (0, 0, 0);
            for py in y..y + (21.0 * s) as i32 {
                for px in x0..x {
                    all += 1;
                    if pic.box_fill(px, py) {
                        fill += 1;
                    } else if pic.ink(px, py) > 0 {
                        text += 1;
                    }
                }
            }
            if fill * 10 < all * 4 || (fill + text) * 100 < all * 95 {
                continue;
            }
            let cx = x0 as f32 + len as f32 / 2.0;
            let cy = y as f32 - 33.5 * s;
            if out.iter().any(|b| (b.x - cx).abs() < 20.0 * s && (b.y - cy).abs() < 20.0 * s) {
                continue;
            }
            // The army panel's own count boxes look much the same.
            let in_panel = cx < 640.0 * s && cy > pic.height as f32 - 235.0 * s;
            if in_panel || !has_ring(pic, cx, cy, s) {
                continue;
            }
            let count = read_number(
                pic,
                x0,
                y + (1.0 * s).round() as i32,
                x,
                y + (22.0 * s).round() as i32,
            );
            let half = 21.0 * s;
            out.push(FieldBadge {
                x: cx,
                y: cy,
                r: 30.0 * s,
                enemy: across_field(pic, cx, cy, s),
                count,
                sig: pic.signature(cx - half, cy - half, half * 2.0, half * 2.0),
                hidden: if (cx - pic.width as f32 / 2.0).abs() < 400.0 * s {
                    let row = half * 2.0 / SIG as f32;
                    ((TITLE * s - (cy - half)) / row).ceil().clamp(0.0, SIG as f32) as usize
                } else {
                    0
                },
            });
        }
    }
    out
}

/// The two armies face each other across a line that falls 3 px for every 4 px
/// to the right. Height above it, measured on the screenshots: enemy lines at
/// about 225 (back) and 445 (front), your front line at about 813.
fn across_field(pic: &Pic, cx: f32, cy: f32, s: f32) -> bool {
    (cy - 0.75 * (cx - pic.width as f32 / 2.0)) / s < 630.0
}

/// The bronze ring around every troop badge.
fn has_ring(pic: &Pic, cx: f32, cy: f32, s: f32) -> bool {
    let (mut ring, mut seen) = (0, 0);
    for k in 0..48 {
        // Leave out the bottom, which the count box covers.
        let a = (150.0 + 240.0 * k as f32 / 47.0).to_radians();
        // The title bar covers the top edge of the picture.
        if cy + a.sin() * 33.5 * s < TITLE * s {
            continue;
        }
        seen += 1;
        let p = |r: f32| pic.at((cx + a.cos() * r * s).round() as i32, (cy + a.sin() * r * s).round() as i32);
        if [31.5, 32.5, 33.5].iter().any(|&r| {
            let (r, g, b) = p(r);
            r > g && g >= b && r - b >= 18 && r > 50
        }) {
            ring += 1;
        }
    }
    seen >= 4 && ring * 3 >= seen * 2
}

// ------------------------------------------------------------------- numbers

/// Digits in the game's font: (digit, width / height, 8x12 grid of ink 0-f).
const DIGITS: &[(u8, f32, &str)] = &[
    (b'0', 0.769, "017cd7102ac9ce915d402ce3ca1006f5e80005e9f80004d9f80004d9eb2005e5cd4006d35ea22b712aecca3001585100"),
    (b'0', 0.706, "01aefe3119d78ed35e7009faaf2003fdde0000efee0000dfee0000cfef1000dedf5000ec9f9005f63dd63bb217fedd20"),
    (b'1', 0.417, "00068c988aefffcb68aabfcb00069fcb00069fcb00069fcb00069fcb00069fcb00069fcb00069fcb00069fcb00069fed"),
    (b'1', 0.471, "00349dfb68defffdaca72efd00000dfd00000dfd00000dfd00000dfd00000dfd00000dfd00000dfd00000dfd00000dff"),
    (b'2', 0.750, "17cdc7102ec9ce712d506ec100006ed100006eb100008e300003cb200006d400004d600003c700001cc888968fffffe6"),
    (b'3', 0.571, "17ccdb205ec57ee238400cf700004dd30005cc300009deb000000dfc000009fd000009fc00004de54579dd406cba7200"),
    (b'4', 0.714, "00008c400003ed40002bcd40006b9d4003b59d4005a29d402c619d515ebaceb86999cea600009d4000009d4000008c40"),
    (b'4', 0.750, "0000072000008f300005ce300029ce30004b9e3002976e3003b46e3089edefdb17bbceb600006e3000006e3000003720"),
    (b'5', 0.500, "6abbbbb9beb99995bc300000bb642000bcccb9502227cfd500005dfc00005cfd00005deb00039ed4568bdb30acb95100"),
    (b'5', 0.526, "3deeeeec3ea999848d4000009e6210009eddc8201116dfd400004efc00002bfd00002bfd00002df90013cea289cec710"),
    (b'5', 0.500, "57888850defffd80d4000000e5000000eedd9300003afd800000dea00000bed80000cea00027fc708aceb40088500000"),
    (b'6', 0.600, "0025894102bda8a819d710232ea10000ae958830bea88dd5be6007ecbe7005dd9e8005dc4eb207d717eb8b7101488410"),
    (b'6', 0.583, "005acc9008dd98ab0cc50000ae400000dd99ba70dea89de8fd4004eddd4004ddcf4004dc8eb404d80aeddc8000044000"),
    (b'7', 0.765, "beeeeee96dffeef701222bd300001ea000006f400001bc100003e8000009e300000dc000004e5000019d300002da0000"),
    (b'8', 0.600, "025995101cc8ad606e701ab18f900aa11cebaa2003dfe71019a8ee818c217de5da0008e8cc302ae55dc8ad7103596310"),
    (b'8', 0.583, "06bdc7008da78db0dd4039c0cf934aa05dedb80006dfe9007d89dfc0da305de9f92004ebeb304be57deddc7000574000"),
    (b'9', 0.667, "03ceed302cb46ec37f5008facf1006fddf1000fedf6000fe9fb334fe3cfdcafd005506fb000008f710003dc29703bf60"),
];

struct Ink {
    w: usize,
    h: usize,
    /// 0..1 per pixel.
    v: Vec<f32>,
}

impl Ink {
    fn on(&self, x: usize, y: usize) -> bool {
        self.v[y * self.w + x] > 0.35
    }

    /// Tight box around the ink between two columns: (x0, x1, y0, y1).
    fn tight(&self, x0: usize, x1: usize) -> Option<(usize, usize, usize, usize)> {
        let (mut a, mut b, mut c, mut d) = (usize::MAX, 0, usize::MAX, 0);
        for y in 0..self.h {
            for x in x0..x1 {
                if self.on(x, y) {
                    a = a.min(x);
                    b = b.max(x + 1);
                    c = c.min(y);
                    d = d.max(y + 1);
                }
            }
        }
        (a < b).then_some((a, b, c, d))
    }

    /// The box squeezed into the template grid.
    fn grid(&self, (x0, x1, y0, y1): (usize, usize, usize, usize)) -> [f32; GW * GH] {
        let mut out = [0.0; GW * GH];
        let (w, h) = ((x1 - x0) as f32, (y1 - y0) as f32);
        for r in 0..GH {
            for c in 0..GW {
                let (ya, yb) = (r as f32 * h / GH as f32, (r + 1) as f32 * h / GH as f32);
                let (xa, xb) = (c as f32 * w / GW as f32, (c + 1) as f32 * w / GW as f32);
                let (mut sum, mut area) = (0.0, 0.0);
                for y in ya as usize..(yb.ceil() as usize).min(y1 - y0) {
                    let wy = yb.min(y as f32 + 1.0) - ya.max(y as f32);
                    for x in xa as usize..(xb.ceil() as usize).min(x1 - x0) {
                        let wx = xb.min(x as f32 + 1.0) - xa.max(x as f32);
                        sum += self.v[(y + y0) * self.w + x + x0] * wx * wy;
                        area += wx * wy;
                    }
                }
                out[r * GW + c] = if area > 0.0 { sum / area } else { 0.0 };
            }
        }
        out
    }
}

/// Best digit for a glyph and how far off it is (0 = perfect).
fn digit(ink: &Ink, b: (usize, usize, usize, usize)) -> (u8, f32) {
    let g = ink.grid(b);
    let aspect = (b.1 - b.0) as f32 / (b.3 - b.2) as f32;
    let mut best = (b'?', f32::MAX);
    for (ch, a, t) in DIGITS {
        let off: f32 = t
            .bytes()
            .zip(g.iter())
            .map(|(c, v)| ((c as char).to_digit(16).unwrap_or(0) as f32 / 15.0 - v).abs())
            .sum::<f32>()
            / (GW * GH) as f32;
        let d = off + 0.3 * (aspect - a).abs();
        if d < best.1 {
            best = (*ch, d);
        }
    }
    best
}

/// Reads the white number inside a count box. Neighbouring digits often touch,
/// so every possible cut is tried and the best-matching split wins.
fn read_number(pic: &Pic, x0: i32, y0: i32, x1: i32, y1: i32) -> Option<u32> {
    let (w, h) = ((x1 - x0).max(0) as usize, (y1 - y0).max(0) as usize);
    let light: Vec<i32> = (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))).map(|(x, y)| pic.ink(x, y)).collect();
    let top = *light.iter().max()?;
    if top < 120 {
        return None;
    }
    let ink = Ink {
        w,
        h,
        v: light.iter().map(|&l| ((l - 20) as f32 / (top - 20) as f32).clamp(0.0, 1.0)).collect(),
    };
    let whole = ink.tight(0, w)?;
    let tall = (whole.3 - whole.2) as f32;
    let used: Vec<bool> = (0..w).map(|x| (0..h).any(|y| ink.on(x, y))).collect();
    let mut text = String::new();
    let mut x = 0;
    while x < w {
        if !used[x] {
            x += 1;
            continue;
        }
        let start = x;
        while x < w && used[x] {
            x += 1;
        }
        let n = x - start;
        let mut best: Vec<Option<(f32, String)>> = vec![None; n + 1];
        best[0] = Some((0.0, String::new()));
        for j in 1..=n {
            for i in 0..j {
                let wide = (j - i) as f32;
                if wide > tall * 0.95 {
                    continue;
                }
                let Some((cost, before)) = best[i].clone() else { continue };
                let Some(b) = ink.tight(start + i, start + j) else { continue };
                // The army panel writes 1,055 with a comma: short and low.
                if wide <= tall * 0.4 && (b.2 - whole.2) as f32 >= tall * 0.5 && (b.3 - b.2) as f32 >= tall * 0.12 {
                    let total = cost + 0.08 * tall;
                    if best[j].as_ref().is_none_or(|(c, _)| total < *c) {
                        best[j] = Some((total, format!("{before},")));
                    }
                    continue;
                }
                if wide < tall * 0.22 {
                    continue;
                }
                if ((b.3 - b.2) as f32) < tall * 0.6 {
                    continue;
                }
                let (ch, d) = digit(&ink, b);
                let total = cost + d * wide + 0.04 * tall;
                if best[j].as_ref().is_none_or(|(c, _)| total < *c) {
                    best[j] = Some((total, format!("{before}{}", ch as char)));
                }
            }
        }
        let (cost, part) = best[n].take()?;
        if cost / n as f32 > 0.45 {
            return None;
        }
        text.push_str(&part);
    }
    // A comma only stands before each group of three digits.
    let mut groups = text.split(',');
    let first = groups.next().unwrap_or("");
    if first.is_empty() || groups.any(|g| g.len() != 3) {
        return None;
    }
    text.replace(',', "").parse().ok().filter(|&n| n > 0)
}
