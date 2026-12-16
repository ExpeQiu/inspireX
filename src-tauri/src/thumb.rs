//! 外置媒体缩略图：生成到本地库缓存，返回文件路径供前端 asset 协议加载。

use crate::pipeline::{guess_mime, is_video, write_thumbnail};
use crate::video::{extract_scaled_frame, has_ffmpeg};
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

/// 本机选定的缩略图根目录。配置文件不存在时才用环境变量或这个默认值。
pub const DEFAULT_THUMB_ROOT: &str = "/Volumes/Lexar/Inspirex";

/// 网格可直接显示原图的上限。超过则只显示缩略图。前端使用同一阈值。
#[allow(dead_code)]
pub const DIRECT_MAX_BYTES: u64 = 512 * 1024;

#[allow(dead_code)]
pub fn within_direct_preview(size: u64) -> bool {
    size > 0 && size <= DIRECT_MAX_BYTES
}

pub fn thumb_root_file() -> PathBuf {
    std::env::var("INSPIREX_THUMB_ROOT_FILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join("InspireX")
                .join("thumb-root")
        })
}

/// 已保存的路径优先。文件不存在时才读 `INSPIREX_THUMB_ROOT`，再落到 Lexar 默认目录。
pub fn resolve_thumb_root(library_path: &Path) -> PathBuf {
    let file = thumb_root_file();
    if file.exists() {
        if let Ok(text) = std::fs::read_to_string(&file) {
            let saved = text.trim();
            if !saved.is_empty() {
                return PathBuf::from(saved);
            }
        }
        return library_path.join("thumb-cache");
    }
    if let Ok(from_env) = std::env::var("INSPIREX_THUMB_ROOT") {
        let from_env = from_env.trim();
        if !from_env.is_empty() {
            return PathBuf::from(from_env);
        }
    }
    let preferred = PathBuf::from(DEFAULT_THUMB_ROOT);
    if Path::new("/Volumes/Lexar").exists() {
        return preferred;
    }
    library_path.join("thumb-cache")
}

/// 单测把缩略图根指到临时目录，避免写成用户已保存的 Lexar 路径。
#[cfg(test)]
pub fn isolate_thumb_root(dir: &Path) {
    let file = dir.join("thumb-root-unset");
    let _ = std::fs::remove_file(&file);
    std::env::set_var("INSPIREX_THUMB_ROOT_FILE", &file);
    std::env::set_var("INSPIREX_THUMB_ROOT", dir.join("thumb-cache"));
}

pub fn write_thumb_root_file(path: &Path) -> Result<(), String> {
    let file = thumb_root_file();
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&file, format!("{}\n", path.display())).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn cache_dir(thumb_root: &Path) -> PathBuf {
    thumb_root.join("img")
}

fn cache_key(path: &Path, max_side: u32) -> String {
    let meta = std::fs::metadata(path).ok();
    let mtime = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let raw = format!("{}|{}|{}|{}", path.display(), mtime, size, max_side);
    hex::encode(Sha256::digest(raw.as_bytes()))
}

fn cached_jpg(thumb_root: &Path, path: &Path, max_side: u32) -> Result<PathBuf, String> {
    let key = cache_key(path, max_side);
    let shard = key.get(..2).unwrap_or("00");
    let dir = cache_dir(thumb_root).join(shard);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{key}.jpg")))
}

fn inflight() -> &'static Mutex<HashMap<String, Arc<Mutex<()>>>> {
    static MAP: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_inflight<T>(key: &str, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let lock = {
        let mut map = inflight().lock();
        map.entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock();
    f()
}

fn ensure_video_thumb(path: &Path, thumb_root: &Path, max_side: u32) -> Result<PathBuf, String> {
    if !has_ffmpeg() {
        return Err("需要 ffmpeg 才能生成视频预览".into());
    }
    let thumb = cached_jpg(thumb_root, path, max_side)?;
    if thumb.exists() {
        return Ok(thumb);
    }
    with_inflight(&thumb.display().to_string(), || {
        if thumb.exists() {
            return Ok(thumb.clone());
        }
        let t0 = Instant::now();
        extract_scaled_frame(path, &thumb, Some(max_side))?;
        log::info!(
            target: "inspirex",
            "video_thumb_built src={} out={} ms={}",
            path.display(),
            thumb.display(),
            t0.elapsed().as_millis()
        );
        Ok(thumb.clone())
    })
}

/// 确保缩略图落盘，返回本地绝对路径（勿再 base64，避免 IPC 卡顿）。
/// 图片走缩放 JPEG；视频抽关键帧时直接缩到 max_side。
pub fn ensure_image_thumb(
    path: &Path,
    thumb_root: &Path,
    max_side: u32,
) -> Result<PathBuf, String> {
    let mime = guess_mime(path).unwrap_or("");
    if mime.starts_with("video/") || is_video(path) {
        return ensure_video_thumb(path, thumb_root, max_side);
    }
    if !mime.starts_with("image/") {
        return Err("不是图片或视频".into());
    }

    let thumb = cached_jpg(thumb_root, path, max_side)?;
    if thumb.exists() {
        return Ok(thumb);
    }
    with_inflight(&thumb.display().to_string(), || {
        if thumb.exists() {
            return Ok(thumb.clone());
        }
        let t0 = Instant::now();
        write_thumbnail(path, &thumb, max_side)?;
        let ms = t0.elapsed().as_millis();
        if ms >= 80 {
            log::info!(
                target: "inspirex",
                "thumb_built src={} out={} ms={}",
                path.display(),
                thumb.display(),
                ms
            );
        } else {
            log::debug!(
                target: "inspirex",
                "thumb_built src={} out={} ms={}",
                path.display(),
                thumb.display(),
                ms
            );
        }
        Ok(thumb.clone())
    })
}

/// 后台预热当前页缩略图，不阻塞列表响应。新的一次预热会取消上一轮。
pub fn spawn_warmup(thumb_root: PathBuf, paths: Vec<String>, max_side: u32) {
    if paths.is_empty() {
        return;
    }
    static GEN: AtomicU64 = AtomicU64::new(0);
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let n = paths.len();
    let _ = std::thread::Builder::new()
        .name("inspirex-thumb-warm".into())
        .spawn(move || {
            let t0 = Instant::now();
            let mut ok = 0usize;
            for p in &paths {
                if GEN.load(Ordering::SeqCst) != gen {
                    log::debug!(target: "inspirex", "thumb_warm_cancel gen={}", gen);
                    return;
                }
                if ensure_image_thumb(Path::new(p), &thumb_root, max_side).is_ok() {
                    ok += 1;
                }
            }
            log::info!(
                target: "inspirex",
                "thumb_warm root={} n={} ok={} ms={}",
                thumb_root.display(),
                n,
                ok,
                t0.elapsed().as_millis()
            );
        });
}

#[cfg(test)]
mod thumb_tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn builds_cached_thumb_file() {
        let dir = tempdir().unwrap();
        let img_path = dir.path().join("a.png");
        let mut img = image::RgbImage::new(16, 16);
        for p in img.pixels_mut() {
            *p = image::Rgb([10, 20, 30]);
        }
        img.save(&img_path).unwrap();
        let lib = dir.path().join("lib");
        std::fs::create_dir_all(&lib).unwrap();
        let thumb = ensure_image_thumb(&img_path, &lib, 64).unwrap();
        assert!(thumb.exists());
        assert!(thumb.extension().and_then(|e| e.to_str()) == Some("jpg"));
        let again = ensure_image_thumb(&img_path, &lib, 64).unwrap();
        assert_eq!(thumb, again);
    }

    #[test]
    fn builds_cached_video_keyframe_if_ffmpeg() {
        if !has_ffmpeg() {
            eprintln!("skip: no ffmpeg");
            return;
        }
        let dir = tempdir().unwrap();
        let video = dir.path().join("sample.mp4");
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=64x48:d=1",
                "-pix_fmt",
                "yuv420p",
                &video.display().to_string(),
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("ffmpeg");
        assert!(status.success());
        let lib = dir.path().join("lib");
        std::fs::create_dir_all(&lib).unwrap();
        let thumb = ensure_image_thumb(&video, &lib, 64).unwrap();
        assert!(thumb.exists());
        assert!(thumb.extension().and_then(|e| e.to_str()) == Some("jpg"));
        let again = ensure_image_thumb(&video, &lib, 64).unwrap();
        assert_eq!(thumb, again);
    }

    #[test]
    fn saved_thumb_root_beats_env() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("thumb-root");
        std::fs::write(&file, "/tmp/inspirex-from-file\n").unwrap();
        std::env::set_var("INSPIREX_THUMB_ROOT_FILE", &file);
        std::env::set_var("INSPIREX_THUMB_ROOT", "/tmp/inspirex-from-env");
        let got = resolve_thumb_root(dir.path());
        assert_eq!(got, PathBuf::from("/tmp/inspirex-from-file"));
        assert!(within_direct_preview(DIRECT_MAX_BYTES));
        assert!(!within_direct_preview(DIRECT_MAX_BYTES + 1));
        std::env::remove_var("INSPIREX_THUMB_ROOT_FILE");
        std::env::remove_var("INSPIREX_THUMB_ROOT");
    }
}
