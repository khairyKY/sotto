//! Wave-mark tray icon rasterization for the Tauri tray. The theme's tile +
//! triple-wave logo are drawn into an RGBA buffer and handed to Tauri as an
//! `Image`.

use tauri::image::Image;

type Rgb = (u8, u8, u8);

/// Tray colours per theme family, light then dark: (tile, tile while
/// listening, idle mark, listening mark). Taken from `ui/theme.css`
/// (--mm-surface, --mm-tint, --mm-muted-3, --mm-accent-ink / --mm-accent);
/// Marshmallow keeps its original, softer tile.
const PALETTES: [(&str, [Rgb; 4], [Rgb; 4]); 4] = [
    ("marshmallow",
        [(0xF0, 0xE9, 0xDF), (0xEB, 0xE3, 0xF5), (0xB5, 0xAD, 0xA0), (0x6E, 0x58, 0xA8)],
        [(0x2C, 0x26, 0x34), (0x2C, 0x26, 0x34), (0x8F, 0x85, 0x9A), (0xC9, 0xB8, 0xEE)]),
    ("norse",
        [(0xE7, 0xED, 0xEB), (0xD8, 0xE7, 0xE1), (0x63, 0x6E, 0x68), (0x23, 0x59, 0x4B)],
        [(0x19, 0x22, 0x33), (0x22, 0x30, 0x47), (0x87, 0x98, 0xB0), (0x5C, 0xC8, 0xFF)]),
    ("bestiary",
        [(0xF3, 0xEA, 0xD9), (0xEF, 0xE0, 0xD8), (0x70, 0x5E, 0x4A), (0x73, 0x20, 0x1F)],
        [(0x28, 0x1F, 0x17), (0x35, 0x2A, 0x1E), (0x99, 0x89, 0x73), (0xE5, 0xB8, 0x5C)]),
    ("forge",
        [(0xEC, 0xE8, 0xE3), (0xEF, 0xE1, 0xD6), (0x6B, 0x64, 0x5C), (0x9E, 0x3E, 0x10)],
        [(0x28, 0x22, 0x1E), (0x37, 0x2B, 0x24), (0x9A, 0x8A, 0x7E), (0xF0, 0x83, 0x3A)]),
];

const SIZE: u32 = 32;

/// The tray tile in the theme `family`'s colours: accent while listening,
/// muted otherwise; the night palette when `dark`. Unknown family → Marshmallow.
pub fn icon(active: bool, dark: bool, family: &str) -> Image<'static> {
    let (_, light, night) = PALETTES.iter().find(|p| p.0 == family).unwrap_or(&PALETTES[0]);
    let p = if dark { night } else { light };
    let (tile, mark) = if active { (p[1], p[3]) } else { (p[0], p[2]) };
    let tile = (tile.0 as f32, tile.1 as f32, tile.2 as f32);
    Image::new_owned(render_tile(SIZE, mark, tile), SIZE, SIZE)
}

/// Whether the tray tile should be the dark one for the app's `theme`
/// setting. "system" follows the taskbar the icon actually sits on (#60).
pub fn dark_for(theme: &str) -> bool {
    match theme {
        "dark" => true,
        "light" => false,
        _ => taskbar_dark(),
    }
}

/// Windows' "default Windows mode" (taskbar, Start), which can differ from
/// the apps' mode: Windows 10's default is a dark taskbar with light apps.
/// A missing value (older builds) reads as light.
fn taskbar_dark() -> bool {
    // ponytail: advapi32 is already linked by std; saves enabling the windows
    // crate's Win32_System_Registry feature (a rebuild) for one DWORD.
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(
            hkey: isize,
            subkey: *const u16,
            value: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut u32,
            len: *mut u32,
        ) -> i32;
    }
    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    const RRF_RT_REG_DWORD: u32 = 0x10;
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let value = wide("SystemUsesLightTheme");
    let (mut light, mut len) = (1u32, 4u32);
    // SAFETY: both strings are NUL-terminated and outlive the call; `light`
    // is a 4-byte buffer and `len` says so.
    let rc = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), &mut light, &mut len)
    };
    rc == 0 && light == 0
}

/// Rasterize the tile + wave mark into a straight-alpha RGBA buffer.
fn render_tile(size: u32, mark: (u8, u8, u8), tile_color: (f32, f32, f32)) -> Vec<u8> {
    let s = size as f32;
    let inset = 0.75;
    let (x0, y0, x1, y1) = (inset, inset, s - inset, s - inset);
    let tile_r = 0.22 * s;
    let brush_r = (0.08 * s).max(0.9);
    let pts = wave_points(s / 2.0, s / 2.0, 60);

    let mut out = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let fx = x as f32 + 0.5;
            let fy = y as f32 + 0.5;
            let tile = rrect_cov(fx, fy, x0, y0, x1, y1, tile_r);
            if tile <= 0.001 {
                continue;
            }
            let mut m = 0.0f32;
            for &(px, py) in &pts {
                let d = ((fx - px) * (fx - px) + (fy - py) * (fy - py)).sqrt();
                let c = (brush_r - d + 0.5).clamp(0.0, 1.0);
                if c > m {
                    m = c;
                    if m >= 1.0 {
                        break;
                    }
                }
            }
            let m = m.min(tile);
            let r = tile_color.0 * (1.0 - m) + mark.0 as f32 * m;
            let g = tile_color.1 * (1.0 - m) + mark.1 as f32 * m;
            let b = tile_color.2 * (1.0 - m) + mark.2 as f32 * m;
            let i = ((y * size + x) * 4) as usize;
            out[i] = r as u8;
            out[i + 1] = g as u8;
            out[i + 2] = b as u8;
            out[i + 3] = (tile * 255.0) as u8;
        }
    }
    out
}

fn rrect_cov(px: f32, py: f32, x0: f32, y0: f32, x1: f32, y1: f32, r: f32) -> f32 {
    let hw = (x1 - x0) / 2.0;
    let hh = (y1 - y0) / 2.0;
    let cx = (x0 + x1) / 2.0;
    let cy = (y0 + y1) / 2.0;
    let dx = (px - cx).abs() - (hw - r);
    let dy = (py - cy).abs() - (hh - r);
    let outside = dx.max(0.0).hypot(dy.max(0.0));
    let inside = dx.max(dy).min(0.0);
    let sd = outside + inside - r;
    (0.5 - sd).clamp(0.0, 1.0)
}

/// Sample points along the triple-wave logo path:
///   M 4 12 Q 10 3 16 12 T 28 12 T 40 12 T 52 12
/// scaled to fit (w, h) pixels and centered at (ox, oy).
fn wave_points(ox: f32, oy: f32, n: usize) -> Vec<(f32, f32)> {
    // Wave in 56×24 viewBox: segments
    let pts = [(4.0, 12.0), (16.0, 12.0), (28.0, 12.0), (40.0, 12.0), (52.0, 12.0)];
    let cps = [(10.0, 3.0), (22.0, 21.0), (34.0, 3.0), (46.0, 21.0)];
    // Desired rendered size: 24px wide, 10px tall
    let (w, h) = (24.0, 10.0);
    let sx = w / 56.0;
    let sy = h / 24.0;
    let mut v = Vec::with_capacity(4 * (n + 1));
    for seg in 0..4 {
        let p0 = pts[seg];
        let p1 = cps[seg];
        let p2 = pts[seg + 1];
        for i in 0..=n {
            let t = i as f32 / n as f32;
            let u = 1.0 - t;
            let x = u * u * p0.0 + 2.0 * u * t * p1.0 + t * t * p2.0;
            let y = u * u * p0.1 + 2.0 * u * t * p1.1 + t * t * p2.1;
            v.push((ox + (x - 28.0) * sx, oy + (y - 12.0) * sy));
        }
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_has_transparent_corner_opaque_body_and_visible_mark() {
        let px = render_tile(32, (0x6E, 0x58, 0xA8), (240.0, 233.0, 223.0));
        let at = |x: u32, y: u32| {
            let i = ((y * 32 + x) * 4) as usize;
            (px[i], px[i + 1], px[i + 2], px[i + 3])
        };
        assert_eq!(at(0, 0).3, 0, "corner should be transparent");
        assert_eq!(at(16, 16).3, 255, "tile body should be opaque");
        assert!(px.chunks(4).any(|p| p[3] == 255 && (p[0] > 180 || p[2] > 180)), "wave mark should be visible");
    }

    #[test]
    fn every_family_has_a_tray_palette_and_they_differ() {
        for f in crate::config::THEME_FAMILIES {
            assert!(PALETTES.iter().any(|p| p.0 == f), "no tray palette for {f}");
        }
        let center = |f: &str| {
            let img = icon(false, false, f);
            img.rgba()[(16 * 32 + 2) * 4..][..3].to_vec()
        };
        assert_ne!(center("marshmallow"), center("forge"));
        assert_eq!(center("nope"), center("marshmallow"));
    }

    #[test]
    fn theme_picks_tile_and_system_reads_the_taskbar() {
        assert!(dark_for("dark"));
        assert!(!dark_for("light"));
        // `reg query` is the ground truth for the hand-rolled RegGetValueW call.
        let out = std::process::Command::new("reg")
            .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "/v", "SystemUsesLightTheme"])
            .output()
            .unwrap();
        let dark = out.status.success() && String::from_utf8_lossy(&out.stdout).contains("0x0");
        assert_eq!(dark_for("system"), dark);
    }
}
