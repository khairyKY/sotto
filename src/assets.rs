//! First-run provisioning of the heavy, rarely-changing assets — the ASR + LLM
//! models and the llama.cpp/CUDA runtime — that are deliberately **not** bundled
//! in the installer, so app updates stay tiny (a few MB instead of ~1.8 GB).
//!
//! On first launch anything missing is downloaded once into `assets_dir()` from
//! the project's stable GitHub "assets" release; thereafter `config::*` finds
//! the files locally and nothing is re-downloaded. These assets are versioned
//! independently of the app (see `ASSET_BASE`), so shipping a new app version
//! never touches them.
//!
//! Correctness note: each file streams to a `<dest>.<url hash>.part` and is
//! atomically renamed only after a complete download, so an interrupted run
//! never leaves a half-written model that would later be mistaken for "installed".

use crate::config;
use anyhow::{Context, Result};
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter};

/// GitHub release base; each asset appends its own `tag` (see `Asset::tag`)
/// and file name. Tags are decoupled from the app version — bump an asset's
/// tag only when that asset itself changes, not on every app release.
const RELEASE_BASE: &str = "https://github.com/khairyKY/sotto/releases/download";

/// Prevents the startup auto-provision and a manual `download_assets` click from
/// running at the same time. ponytail: a single global flag — fine, there is
/// only ever one provisioning run for the whole app.
static IN_PROGRESS: AtomicBool = AtomicBool::new(false);
/// Why the last provisioning run stopped, until the next one starts. A window
/// built after the `asset-error` event (#13) would otherwise say "Downloading"
/// forever.
static STOPPED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

enum Kind {
    /// A plain file downloaded straight to `dest` (which is also its marker).
    File { dest: fn() -> PathBuf },
    /// A zip extracted into `dir`; `marker` proves the extraction completed.
    Zip { dir: fn() -> PathBuf, marker: fn() -> PathBuf },
}

struct Asset {
    /// Human label shown in the UI and used to key progress events.
    name: &'static str,
    /// File name of the asset within the GitHub release.
    file: &'static str,
    /// Release tag this file lives under, e.g. "assets-v1".
    tag: &'static str,
    kind: Kind,
}

fn runtime_dir() -> PathBuf {
    // assets_dir(), not data_dir() — this is ~1.1 GB and must land wherever the
    // user pointed their assets, matching config::llama_server_exe().
    config::assets_dir().join("runtime").join("llama")
}

/// The ASR model asset for the given `config::AsrConfig::model` value — a
/// Parakeet user must not fetch Whisper's ~547 MiB .bin and a Whisper user
/// must not fetch Parakeet's ~446 MiB zip, so exactly one is ever manifested.
/// Split out from `manifest()` so tests can check both branches directly
/// without faking `config::asr_model()`'s on-disk config read.
fn asr_asset(model: &str) -> Asset {
    if model == "egyptian-small" {
        Asset {
            name: "Egyptian Arabic (speech-to-text)",
            file: "ggml-egyptian-codeswitch-small.bin",
            tag: "assets-v2",
            // Non-capturing closure → coerces to the `fn() -> PathBuf` field.
            kind: Kind::File { dest: || config::whisper_model_path("egyptian-small") },
        }
    } else if model == "egyptalk" {
        Asset {
            name: "EgypTalk (Egyptian Arabic speech-to-text)",
            file: "egyptalk-v2-int8.zip",
            tag: "assets-v3",
            kind: Kind::Zip {
                dir: || config::onnx_model_dir("egyptalk"),
                marker: || config::onnx_model_dir("egyptalk").join("encoder-model.int8.onnx"),
            },
        }
    } else if model == "whisper-turbo" {
        Asset {
            name: "Whisper large-v3-turbo (speech-to-text)",
            file: "ggml-large-v3-turbo-q5_0.bin",
            // Own tag: this file ships independently of the assets-v1 set.
            tag: "assets-v2",
            kind: Kind::File { dest: || config::whisper_model_path("whisper-turbo") },
        }
    } else {
        Asset {
            name: "Parakeet v3 (speech-to-text)",
            file: "parakeet-tdt-0.6b-v3-int8.zip",
            tag: "assets-v1",
            kind: Kind::Zip {
                dir: config::model_dir,
                marker: || config::model_dir().join("encoder-model.int8.onnx"),
            },
        }
    }
}

/// The assets the app needs to function, and where each lands. Markers are the
/// exact paths `config::*` reads, so "provisioned" here means "found" there.
fn manifest() -> Vec<Asset> {
    vec![
        Asset {
            name: "ONNX Runtime",
            file: "onnxruntime.dll",
            tag: "assets-v1",
            kind: Kind::File { dest: config::onnxruntime_dll },
        },
        asr_asset(&config::asr_model()),
        Asset {
            name: "Qwen2.5 1.5B (AI polish)",
            file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
            tag: "assets-v1",
            kind: Kind::File { dest: config::llm_model_path },
        },
        Asset {
            name: "llama.cpp runtime",
            file: "llama-runtime.zip",
            tag: "assets-v1",
            kind: Kind::Zip { dir: runtime_dir, marker: config::llama_server_exe },
        },
    ]
}

fn is_present(a: &Asset) -> bool {
    match &a.kind {
        Kind::File { dest } => dest().exists(),
        Kind::Zip { marker, .. } => marker().exists(),
    }
}

#[derive(Serialize, Clone)]
pub struct AssetsStatus {
    /// True when every asset is present and dictation is fully functional.
    pub ready: bool,
    /// Names of assets still missing (for the settings "Models" section).
    pub missing: Vec<String>,
    /// The `asset-error` message, if the download has stopped on one.
    pub error: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    name: String,
    received: u64,
    total: u64,
}

/// Whether all assets are already on disk (so the settings UI can show a
/// download prompt / progress vs. "installed").
#[tauri::command]
pub fn assets_status() -> AssetsStatus {
    let missing: Vec<String> = manifest()
        .iter()
        .filter(|a| !is_present(a))
        .map(|a| a.name.to_string())
        .collect();
    AssetsStatus { ready: missing.is_empty(), missing, error: STOPPED.lock().unwrap().clone() }
}

/// Manual trigger from the settings "Download" button. Same path as the
/// first-run auto-provision; the in-progress guard keeps them from overlapping.
#[tauri::command]
pub fn download_assets(app: AppHandle) {
    spawn_provision_if_missing(app);
}

/// On launch, download anything missing in the background. No-op (emits
/// `assets-ready`) when everything is already present, e.g. an existing
/// `D:\sotto` install or after the first run.
pub fn spawn_provision_if_missing(app: AppHandle) {
    std::thread::spawn(move || {
        let all = manifest();
        // Log every marker path + presence — makes "why is it still
        // downloading?" debuggable from the log without a debugger attached.
        for a in &all {
            let (marker, ok) = match &a.kind {
                Kind::File { dest }      => { let p = dest();   let ok = p.exists(); (p, ok) }
                Kind::Zip  { marker, .. }=> { let p = marker(); let ok = p.exists(); (p, ok) }
            };
            tracing::info!(asset = a.name, marker = %marker.display(), present = ok, "asset check");
        }
        let missing: Vec<Asset> = all.into_iter().filter(|a| !is_present(a)).collect();
        if missing.is_empty() {
            tracing::info!("all assets present — no download needed");
            let _ = app.emit("assets-ready", true);
            return;
        }
        if IN_PROGRESS.swap(true, Ordering::SeqCst) {
            tracing::info!("asset provisioning already running");
            return;
        }
        let names: Vec<&str> = missing.iter().map(|a| a.name).collect();
        tracing::info!(?names, "provisioning missing assets from GitHub");
        *STOPPED.lock().unwrap() = None;
        // Leftover `.part` files from an interrupted run are kept on purpose:
        // `download_to` resumes them with a Range request (#52).
        let result = provision(&app, &missing);
        IN_PROGRESS.store(false, Ordering::SeqCst);
        match result {
            Ok(()) => {
                tracing::info!("all assets provisioned");
                let _ = app.emit("assets-ready", true);
            }
            Err(err) => {
                tracing::error!(?err, "asset provisioning failed");
                // `{:#}` keeps the cause chain ("downloading X: got N of M bytes …"),
                // not just the outermost context.
                let msg = format!("{err:#}");
                *STOPPED.lock().unwrap() = Some(msg.clone());
                let _ = app.emit("asset-error", msg);
            }
        }
    });
}

fn provision(app: &AppHandle, assets: &[Asset]) -> Result<()> {
    for a in assets {
        let url = format!("{RELEASE_BASE}/{}/{}", a.tag, a.file);
        let progress = |received, total| {
            let _ = app.emit("asset-progress", Progress { name: a.name.into(), received, total });
        };
        match &a.kind {
            Kind::File { dest } => download_to(&url, &dest(), &progress),
            Kind::Zip { dir, .. } => download_and_extract(&url, &dir(), &progress),
        }
        .with_context(|| format!("downloading {}", a.name))?;
    }
    Ok(())
}

/// What to do with a `.part` of `part_len` bytes given the status/Content-Range
/// of a `Range: bytes=<part_len>-` request. Pure so the branch that must never
/// get it wrong (append vs. truncate-and-restart) is unit-testable without a
/// real HTTP round trip — a wrong answer here means a silently corrupt model.
#[derive(Debug, PartialEq, Eq)]
enum Resume {
    /// Truncate (or create fresh) and write from byte 0.
    Restart,
    /// Append starting at `part_len` — the response is confirmed to be the tail.
    Append,
}

fn resume_decision(part_len: u64, status: u16, content_range: Option<&str>) -> Resume {
    if part_len == 0 {
        return Resume::Restart; // nothing to resume
    }
    if status == 206 {
        // Content-Range is "bytes start-end/total" (RFC 9110 §14.4). `start`
        // must be exactly what we asked to resume from, and `total` can't be
        // smaller than what we already have — either mismatch means this
        // isn't a tail of our `.part` and appending would silently corrupt it.
        if let Some((start, _end, total)) = content_range.and_then(parse_content_range) {
            if start == part_len && total >= part_len {
                return Resume::Append;
            }
        }
    }
    Resume::Restart
}

fn parse_content_range(s: &str) -> Option<(u64, u64, u64)> {
    let (range, total) = s.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    Some((start.parse().ok()?, end.parse().ok()?, total.parse().ok()?))
}

/// `<dest>.<url hash>.part`. A partial download only ever resumes against
/// the URL it came from (#76): a new asset tag changes the URL, and resuming
/// the old tag's bytes against the new file would splice old prefix + new
/// tail into a corrupt model of exactly the right length.
fn part_path(dest: &Path, url: &str) -> PathBuf {
    // FNV-1a, not std's DefaultHasher: its output may change between Rust
    // releases, which would orphan every `.part` on an app update.
    let h = url.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3));
    PathBuf::from(format!("{}.{h:016x}.part", dest.display()))
}

/// Delete `dest`'s partial downloads other than `keep`: other URLs' keyed
/// `.part`s and the unkeyed `<dest>.part` from before #76, whose URL is unknown.
fn remove_stale_parts(dest: &Path, keep: &Path) {
    let (Some(dir), Some(name)) = (dest.parent(), dest.file_name().and_then(|n| n.to_str())) else { return };
    let Ok(entries) = fs::read_dir(dir) else { return };
    for p in entries.flatten().map(|e| e.path()).filter(|p| p.file_name() != keep.file_name()) {
        let key = p.file_name().and_then(|n| n.to_str()?.strip_prefix(name)?.strip_suffix(".part"));
        let ours = key.is_some_and(|k| {
            k.is_empty() || k.strip_prefix('.').is_some_and(|h| h.len() == 16 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        });
        if ours {
            tracing::info!(part = %p.display(), "deleting a partial download from another URL");
            let _ = fs::remove_file(&p);
        }
    }
}

/// Stream `url` to `dest` via a `.part` sibling, renaming only on success. If
/// `.part` already has bytes from an interrupted run, resumes with an HTTP
/// `Range` request instead of restarting the file from zero — the difference
/// between losing a second and losing 90% of a 1 GB model on a flaky link.
fn download_to(url: &str, dest: &Path, progress: &dyn Fn(u64, u64)) -> Result<()> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    let part = part_path(dest, url);
    remove_stale_parts(dest, &part);
    let part_len = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);

    let ranged_resp = if part_len > 0 {
        match ureq::get(url).header("Range", format!("bytes={part_len}-")).call() {
            Ok(resp) => Some(resp),
            // .part is already >= the remote size — most likely a completed
            // download that crashed right before the final rename. No
            // checksum to trust that blindly, so redo it clean.
            Err(ureq::Error::StatusCode(416)) => None,
            Err(e) => return Err(e).with_context(|| format!("GET {url}")),
        }
    } else {
        None
    };

    let (resp, append) = match ranged_resp {
        Some(resp) => {
            let status = resp.status().as_u16();
            let content_range = resp.headers().get("content-range").and_then(|v| v.to_str().ok());
            match resume_decision(part_len, status, content_range) {
                Resume::Append => (resp, true),
                // A 200 to our Range request means the server ignored it and
                // is sending the whole file from byte 0 — reuse this response.
                Resume::Restart if status == 200 => (resp, false),
                // Mismatched/unparseable Content-Range: this response's body
                // is a tail we can't place, not the whole file — don't read
                // it, fetch a clean one instead.
                Resume::Restart => (ureq::get(url).call().with_context(|| format!("GET {url}"))?, false),
            }
        }
        None => (ureq::get(url).call().with_context(|| format!("GET {url}"))?, false),
    };

    let total: u64 = if append {
        // This response's own Content-Length is just the remaining bytes;
        // the full size lives in Content-Range, already validated above.
        resp.headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range)
            .map(|(_, _, total)| total)
            .unwrap_or(0)
    } else {
        resp.headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0)
    };

    let mut reader = resp.into_body().into_reader();
    let mut file = if append {
        fs::OpenOptions::new()
            .append(true)
            .open(&part)
            .with_context(|| format!("opening {}", part.display()))?
    } else {
        fs::File::create(&part).with_context(|| format!("creating {}", part.display()))?
    };
    let mut buf = vec![0u8; 1 << 16];
    let mut received: u64 = if append { part_len } else { 0 };
    let mut last_emit = std::time::Instant::now();

    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])?;
        received += n as u64;
        if last_emit.elapsed().as_millis() >= 200 {
            progress(received, total);
            last_emit = std::time::Instant::now();
        }
    }
    file.flush()?;
    drop(file);
    // A stream that just ends short of `total` is a silent truncation, not a
    // success — renaming it would park a half-written model at its final name,
    // where it reads as "installed" forever and only ever fails to load. Bail
    // instead and leave the `.part`: the next run resumes it from here.
    if total > 0 && received != total {
        anyhow::bail!("got {received} of {total} bytes — connection dropped");
    }
    fs::rename(&part, dest)
        .with_context(|| format!("finalizing {}", dest.display()))?;
    progress(received, total);
    Ok(())
}

fn download_and_extract(url: &str, dir: &Path, progress: &dyn Fn(u64, u64)) -> Result<()> {
    fs::create_dir_all(dir)?;
    // A `_download.zip` left complete by a crash mid-extract is simply
    // re-fetched and renamed over; its `.part` resumes like any other.
    let tmp = dir.join("_download.zip");
    download_to(url, &tmp, progress)?;

    let f = fs::File::open(&tmp)?;
    let mut zip = zip::ZipArchive::new(f).context("opening downloaded zip")?;
    zip.extract(dir).context("extracting zip")?;
    let _ = fs::remove_file(&tmp);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_is_well_formed() {
        let m = manifest();
        // Every asset URL resolves under the pinned release base.
        for a in &m {
            let url = format!("{RELEASE_BASE}/{}/{}", a.tag, a.file);
            assert!(url.starts_with("https://github.com/"), "bad url: {url}");
        }
        // Names are unique (they key progress events in the UI).
        let mut names: Vec<_> = m.iter().map(|a| a.name).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), m.len(), "asset names must be unique");
    }

    #[test]
    fn markers_match_config_consumers() {
        // The downloader's "present" markers must be the very paths the rest of
        // the app reads, or a completed download would still look missing.
        let m = manifest();
        let onnx = m.iter().find(|a| a.name.starts_with("ONNX")).unwrap();
        match &onnx.kind {
            Kind::File { dest } => assert_eq!(dest(), config::onnxruntime_dll()),
            _ => panic!("onnx should be a File asset"),
        }
        let qwen = m.iter().find(|a| a.name.starts_with("Qwen")).unwrap();
        match &qwen.kind {
            Kind::File { dest } => assert_eq!(dest(), config::llm_model_path()),
            _ => panic!("qwen should be a File asset"),
        }
        let llama = m.iter().find(|a| a.name.starts_with("llama")).unwrap();
        match &llama.kind {
            Kind::Zip { marker, .. } => assert_eq!(marker(), config::llama_server_exe()),
            _ => panic!("llama should be a Zip asset"),
        }

        // `manifest()` only ever includes the currently-configured ASR engine
        // (checked above via whatever `config::asr_model()` returns on this
        // machine); check both branches directly here so neither marker ever
        // drifts from what `config::*` actually reads.
        match &asr_asset("parakeet-v3").kind {
            Kind::Zip { marker, .. } => {
                assert_eq!(marker(), config::model_dir().join("encoder-model.int8.onnx"))
            }
            _ => panic!("parakeet should be a Zip asset"),
        }
        match &asr_asset("egyptalk").kind {
            Kind::Zip { marker, .. } => {
                let m = marker();
                assert_eq!(m, config::onnx_model_dir("egyptalk").join("encoder-model.int8.onnx"));
                assert_ne!(m, config::model_dir().join("encoder-model.int8.onnx"), "own folder, not Parakeet's");
            }
            _ => panic!("egyptalk should be a Zip asset"),
        }
        match &asr_asset("whisper-turbo").kind {
            Kind::File { dest } => assert_eq!(dest(), config::whisper_model_path("whisper-turbo")),
            _ => panic!("whisper should be a File asset"),
        }
        match &asr_asset("egyptian-small").kind {
            Kind::File { dest } => assert_eq!(dest(), config::whisper_model_path("egyptian-small")),
            _ => panic!("egyptian should be a File asset"),
        }
    }

    #[test]
    fn resume_appends_on_matching_206() {
        let d = resume_decision(1000, 206, Some("bytes 1000-1999/2000"));
        assert_eq!(d, Resume::Append);
    }

    #[test]
    fn resume_restarts_on_200() {
        // Server ignored our Range header and is sending the whole file —
        // must truncate, not append, or the old bytes stay prepended.
        let d = resume_decision(1000, 200, None);
        assert_eq!(d, Resume::Restart);
    }

    #[test]
    fn resume_restarts_on_content_range_start_mismatch() {
        // Server claims to be sending from byte 500, not the 1000 we asked
        // to resume from — trusting this would splice the wrong bytes in.
        let d = resume_decision(1000, 206, Some("bytes 500-1999/2000"));
        assert_eq!(d, Resume::Restart);
    }

    #[test]
    fn resume_restarts_when_total_shrank_below_part_len() {
        // Remote total is smaller than what we already have on disk — the
        // remote file isn't a superset of our `.part` anymore.
        let d = resume_decision(2000, 206, Some("bytes 2000-2999/1500"));
        assert_eq!(d, Resume::Restart);
    }

    #[test]
    fn resume_restarts_on_unparseable_content_range() {
        let d = resume_decision(1000, 206, Some("garbage"));
        assert_eq!(d, Resume::Restart);
    }

    #[test]
    fn resume_restarts_on_missing_content_range_for_206() {
        let d = resume_decision(1000, 206, None);
        assert_eq!(d, Resume::Restart);
    }

    #[test]
    fn fresh_download_when_no_part_exists() {
        // part_len == 0: always a plain restart, regardless of what a
        // (hypothetical) response would say.
        let d = resume_decision(0, 200, None);
        assert_eq!(d, Resume::Restart);
    }

    /// Minimal HTTP/1.1 server for one fake file with `Range` support — the
    /// download tests run against this on 127.0.0.1, never the real release.
    /// `cut` drops the first connection once the file offset reaches that
    /// byte; later ones (the resume, at the same URL) get the rest.
    /// Each request's `Range` start (None = no header) is sent on the channel.
    fn serve(body: Vec<u8>, mut cut: Option<usize>) -> (String, std::sync::mpsc::Receiver<Option<usize>>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/asset.bin", l.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let mut s = s.unwrap();
                let mut req = Vec::new();
                let mut b = [0u8; 1];
                while !req.ends_with(b"\r\n\r\n") && s.read(&mut b).unwrap_or(0) == 1 {
                    req.push(b[0]);
                }
                let req = String::from_utf8_lossy(&req).to_lowercase();
                let start: Option<usize> = req.lines().find_map(|l| {
                    l.trim().strip_prefix("range: bytes=")?.strip_suffix('-')?.parse().ok()
                });
                let _ = tx.send(start);
                let len = body.len();
                let (head, from) = match start {
                    Some(n) if n >= len => (format!("416 Range Not Satisfiable\r\nContent-Range: bytes */{len}\r\nContent-Length: 0"), len),
                    Some(n) => (format!("206 Partial Content\r\nContent-Range: bytes {n}-{}/{len}\r\nContent-Length: {}", len - 1, len - n), n),
                    None => (format!("200 OK\r\nContent-Length: {len}"), 0),
                };
                let end = cut.take().map_or(len, |c| c.min(len)).max(from);
                let _ = s.write_all(format!("HTTP/1.1 {head}\r\nConnection: close\r\n\r\n").as_bytes());
                let _ = s.write_all(&body[from..end]);
            }
        });
        (url, rx)
    }

    fn fake_body() -> Vec<u8> {
        (0..50_000u32).map(|i| (i % 251) as u8).collect()
    }

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sotto-dl-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d.join("model.bin")
    }

    #[test]
    fn dropped_stream_keeps_part_then_next_run_resumes() {
        let body = fake_body();
        let dest = scratch("resume");

        // Connection drops at byte 20 000: error, nothing renamed into place.
        let (url, rx) = serve(body.clone(), Some(20_000));
        assert!(download_to(&url, &dest, &|_, _| {}).is_err());
        assert!(!dest.exists(), "a short stream must never be renamed into place");
        let kept = fs::metadata(part_path(&dest, &url)).unwrap().len();
        assert!(kept > 0 && kept <= 20_000, "kept {kept}");
        assert_eq!(rx.recv().unwrap(), None);

        // The next run asks for the tail only and ends with the exact file (#52).
        let last = std::cell::Cell::new(0);
        download_to(&url, &dest, &|r, t| {
            assert_eq!(t, body.len() as u64);
            last.set(r);
        })
        .unwrap();
        assert_eq!(rx.recv().unwrap(), Some(kept as usize));
        assert_eq!(last.get(), body.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), body);
        assert!(!part_path(&dest, &url).exists());
    }

    #[test]
    fn a_part_from_another_url_is_never_resumed() {
        // Same file name, new tag, new bytes of the same length (#76).
        let old = fake_body();
        let new: Vec<u8> = old.iter().map(|b| !b).collect();
        let dest = scratch("newtag");
        let (old_url, _) = serve(old, Some(20_000));
        assert!(download_to(&old_url, &dest, &|_, _| {}).is_err());
        assert!(part_path(&dest, &old_url).exists());
        // An unkeyed `.part` from before #76: its URL is unknown, so it goes too.
        fs::write(format!("{}.part", dest.display()), b"legacy").unwrap();
        // Not a download leftover of ours (assets_dir may be a shared folder).
        fs::write(format!("{}.notes.part", dest.display()), b"keep").unwrap();

        let (new_url, rx) = serve(new.clone(), None);
        download_to(&new_url, &dest, &|_, _| {}).unwrap();
        assert_eq!(rx.recv().unwrap(), None, "a plain GET, no Range");
        assert_eq!(fs::read(&dest).unwrap(), new, "no old prefix spliced in");
        let mut left: Vec<_> = fs::read_dir(dest.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        left.sort();
        assert_eq!(left, ["model.bin", "model.bin.notes.part"], "stale .part files deleted");
    }

    #[test]
    fn oversized_part_restarts_clean_after_416() {
        let body = fake_body();
        let dest = scratch("oversized");
        let (url, rx) = serve(body.clone(), None);
        fs::write(part_path(&dest, &url), vec![7u8; 60_000]).unwrap();
        download_to(&url, &dest, &|_, _| {}).unwrap();
        assert_eq!(rx.recv().unwrap(), Some(60_000));
        assert_eq!(rx.recv().unwrap(), None, "the retry is a plain full GET");
        assert_eq!(fs::read(&dest).unwrap(), body);
    }

    #[test]
    fn empty_part_is_a_plain_download() {
        let body = fake_body();
        let dest = scratch("empty");
        let (url, rx) = serve(body.clone(), None);
        fs::write(part_path(&dest, &url), b"").unwrap();
        download_to(&url, &dest, &|_, _| {}).unwrap();
        assert_eq!(rx.recv().unwrap(), None);
        assert_eq!(fs::read(&dest).unwrap(), body);
    }

    #[test]
    fn parses_content_range() {
        assert_eq!(parse_content_range("bytes 1000-1999/2000"), Some((1000, 1999, 2000)));
        assert_eq!(parse_content_range("bytes */2000"), None);
        assert_eq!(parse_content_range("not a content-range"), None);
    }
}
