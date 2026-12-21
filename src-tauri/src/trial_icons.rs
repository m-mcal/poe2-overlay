#![cfg_attr(not(windows), allow(dead_code))]
//! Trial of Chaos round panel: where the offered modifier icons sit, and a
//! small picture ("signature") of each so the frontend can recognise icons it
//! has learned (the name is read from the tooltip the first time one is
//! hovered).
//!
//! The panel is laid out around two pieces of text the OCR reads: "Round N/10"
//! at the top and the BEGIN button at the bottom. Measured on a 1.0 screenshot
//! (Mark's, 21 Dec): with d = vertical distance between the two, the three
//! icons sit 0.209 d above BEGIN, 0.184 d apart, art radius about 0.054 d.

use crate::remnant::OcrLine;
use serde::Serialize;

/// Grid size of a signature (SIG × SIG cells, RGB each).
pub const SIG: usize = 12;

#[derive(Debug, Clone, Serialize)]
pub struct IconSlot {
    /// Centre and art radius, physical pixels relative to the game's client area.
    pub x: f32,
    pub y: f32,
    pub r: f32,
    /// SIG*SIG*3 averaged RGB values of the icon art.
    pub sig: Vec<u8>,
}

fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '/').collect::<String>().to_ascii_lowercase()
}

/// Icon slots on the round panel, or none if its layout text isn't on screen.
/// `pixels` is top-down BGRA, `width` × `height`.
pub fn icon_slots(lines: &[OcrLine], pixels: &[u8], width: i32, height: i32) -> Vec<IconSlot> {
    let round = lines.iter().find(|l| {
        let t = squash(&l.text);
        t.starts_with("round") && t.contains('/')
    });
    let begin = lines.iter().find(|l| squash(&l.text) == "begin");
    let (Some(round), Some(begin)) = (round, begin) else { return Vec::new() };
    let ry = round.y + round.h / 2.0;
    let by = begin.y + begin.h / 2.0;
    let d = by - ry;
    if d < 100.0 {
        return Vec::new();
    }
    let cx = begin.x + begin.w / 2.0;
    let cy = by - 0.209 * d;
    let step = 0.184 * d;
    let r = 0.054 * d;
    [-1.0f32, 0.0, 1.0]
        .iter()
        .filter_map(|k| {
            let x = cx + k * step;
            signature(pixels, width, height, x, cy, r).map(|sig| IconSlot { x, y: cy, r, sig })
        })
        .collect()
}

/// Average colour of a SIG × SIG grid over the square inside the art circle.
fn signature(pixels: &[u8], width: i32, height: i32, cx: f32, cy: f32, r: f32) -> Option<Vec<u8>> {
    let half = r * 0.7;
    let (x0, y0) = (cx - half, cy - half);
    let side = half * 2.0;
    if x0 < 0.0 || y0 < 0.0 || x0 + side >= width as f32 || y0 + side >= height as f32 || side < SIG as f32 {
        return None;
    }
    let cell = side / SIG as f32;
    let mut out = Vec::with_capacity(SIG * SIG * 3);
    for gy in 0..SIG {
        for gx in 0..SIG {
            let (sx, sy) = ((x0 + gx as f32 * cell) as i32, (y0 + gy as f32 * cell) as i32);
            let n = (cell.ceil() as i32).max(1);
            let (mut rs, mut gs, mut bs, mut c) = (0u32, 0u32, 0u32, 0u32);
            for py in sy..(sy + n).min(height) {
                for px in sx..(sx + n).min(width) {
                    let i = ((py * width + px) * 4) as usize;
                    bs += pixels[i] as u32;
                    gs += pixels[i + 1] as u32;
                    rs += pixels[i + 2] as u32;
                    c += 1;
                }
            }
            let c = c.max(1);
            out.extend_from_slice(&[(rs / c) as u8, (gs / c) as u8, (bs / c) as u8]);
        }
    }
    Some(out)
}
