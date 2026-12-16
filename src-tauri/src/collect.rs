//! 收藏：用户给一条链接，下载图片 / 图集 / 视频，记出处后走同一入库管道。

use crate::db;
use crate::library::{import_paths_with, import_remote_image, AppState, ImportOpts};
use crate::models::CollectArchive;
use crate::subscribe::{
    attr_generic, find_tags, login_wall_reason, parse_html_images, resolve_url, robots_allows,
};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;
use uuid::Uuid;

const MAX_VIDEOS_PER_PAGE: usize = 8;
const MAX_PAGE_BYTES: u64 = 2_000_000;
const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 200 * 1024 * 1024;

pub fn list_collects(state: &AppState, limit: Option<i64>) -> Result<Vec<CollectArchive>, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    db::list_collects(&conn, limit.unwrap_or(100)).map_err(|e| e.to_string())
}

/// 收藏一条 http(s) 链接。登录墙与 robots 禁止不下载，但仍写入存档行。
pub fn collect_url(state: &AppState, raw_url: &str) -> Result<CollectArchive, String> {
    let url = raw_url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("请粘贴 http 或 https 链接".into());
    }
    let id = Uuid::new_v4().to_string();
    let run_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    log::info!(
        target: "inspirex",
        "collect_start run_id={} id={} url={}",
        run_id,
        id,
        url
    );

    let outcome = if let Some(reason) = login_wall_reason(&url) {
        CollectOutcome {
            kind: "page".into(),
            imported: 0,
            skipped: 0,
            error: Some(reason.to_string()),
        }
    } else if let Some(kind) = direct_media_kind(&url) {
        match save_one(state, &url, &url, &id, &kind) {
            Ok(saved) => CollectOutcome {
                kind,
                imported: usize::from(saved),
                skipped: usize::from(!saved),
                error: None,
            },
            Err(e) => CollectOutcome {
                kind,
                imported: 0,
                skipped: 0,
                error: Some(e),
            },
        }
    } else if !robots_allows(&url) {
        CollectOutcome {
            kind: "page".into(),
            imported: 0,
            skipped: 0,
            error: Some("robots.txt 禁止抓取该路径".into()),
        }
    } else {
        match pull_unknown(state, &url, &id) {
            Ok(outcome) => outcome,
            Err(e) => CollectOutcome {
                kind: "page".into(),
                imported: 0,
                skipped: 0,
                error: Some(e),
            },
        }
    };

    let row = CollectArchive {
        id,
        url,
        kind: outcome.kind,
        imported: outcome.imported as i64,
        skipped: outcome.skipped as i64,
        error: outcome.error,
        run_id: Some(run_id.clone()),
        created_at: now,
    };
    let conn = state.open_db().map_err(|e| e.to_string())?;
    db::insert_collect(&conn, &row).map_err(|e| e.to_string())?;
    log::info!(
        target: "inspirex",
        "collect_done run_id={} id={} kind={} imported={} skipped={} err={}",
        run_id,
        row.id,
        row.kind,
        row.imported,
        row.skipped,
        row.error.as_deref().unwrap_or("")
    );
    Ok(row)
}

struct CollectOutcome {
    kind: String,
    imported: usize,
    skipped: usize,
    error: Option<String>,
}

fn pull_unknown(state: &AppState, url: &str, collect_id: &str) -> Result<CollectOutcome, String> {
    let resp = ureq::get(url)
        .set("User-Agent", "InspireX/0.1")
        .timeout(Duration::from_secs(30))
        .call()
        .map_err(|e| format!("打开链接失败: {e}"))?;
    let ctype = resp.content_type().to_ascii_lowercase();
    if ctype.starts_with("video/") {
        return Ok(save_response(state, resp, url, url, collect_id, "video", MAX_VIDEO_BYTES));
    }
    if ctype.starts_with("image/") {
        return Ok(save_response(
            state,
            resp,
            url,
            url,
            collect_id,
            "image",
            MAX_IMAGE_BYTES,
        ));
    }
    let html = read_text_capped(resp, MAX_PAGE_BYTES)?;
    if html.len() > MAX_PAGE_BYTES as usize {
        return Ok(CollectOutcome {
            kind: "page".into(),
            imported: 0,
            skipped: 0,
            error: Some("页面过大，未解析".into()),
        });
    }
    let trimmed = html.trim_start();
    if ctype.contains("html")
        || ctype.starts_with("text/")
        || ctype.contains("xml")
        || trimmed.starts_with('<')
    {
        return Ok(import_page(state, url, &html, collect_id));
    }
    Err(format!("无法识别为图片、视频或网页（{ctype}）"))
}

fn save_response(
    state: &AppState,
    resp: ureq::Response,
    media_url: &str,
    page_url: &str,
    collect_id: &str,
    kind: &str,
    max_bytes: u64,
) -> CollectOutcome {
    let _ = state.ensure_dirs();
    let ext = ext_from_ctype(resp.content_type()).unwrap_or_else(|| {
        if kind == "video" {
            "mp4".to_string()
        } else {
            "jpg".to_string()
        }
    });
    let tmp = state
        .library_path
        .join("inbox")
        .join(format!("{}.{ext}", Uuid::new_v4()));
    if let Err(e) = write_response(resp, &tmp, max_bytes) {
        return CollectOutcome {
            kind: kind.into(),
            imported: 0,
            skipped: 0,
            error: Some(e),
        };
    }
    let saved = import_local_file(state, &tmp, media_url, page_url, collect_id);
    let _ = std::fs::remove_file(&tmp);
    match saved {
        Ok(true) => CollectOutcome {
            kind: kind.into(),
            imported: 1,
            skipped: 0,
            error: None,
        },
        Ok(false) => CollectOutcome {
            kind: kind.into(),
            imported: 0,
            skipped: 1,
            error: None,
        },
        Err(e) => CollectOutcome {
            kind: kind.into(),
            imported: 0,
            skipped: 0,
            error: Some(e),
        },
    }
}

fn import_page(state: &AppState, page_url: &str, html: &str, collect_id: &str) -> CollectOutcome {
    let images = parse_html_images(html, page_url);
    let videos = parse_html_videos(html, page_url);
    if images.is_empty() && videos.is_empty() {
        return CollectOutcome {
            kind: "page".into(),
            imported: 0,
            skipped: 0,
            error: Some("页面中没有可入库的公开图片或视频".into()),
        };
    }
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    for img in images {
        match save_one(state, &img.image_url, page_url, collect_id, "image") {
            Ok(true) => imported += 1,
            Ok(false) => skipped += 1,
            Err(e) => errors.push(format!("{}: {e}", img.image_url)),
        }
    }
    for video_url in videos {
        match save_one(state, &video_url, page_url, collect_id, "video") {
            Ok(true) => imported += 1,
            Ok(false) => skipped += 1,
            Err(e) => errors.push(format!("{video_url}: {e}")),
        }
    }
    let error = if imported == 0 && skipped == 0 {
        Some(if errors.is_empty() {
            "没有下载到媒体".into()
        } else {
            errors.join("；")
        })
    } else if !errors.is_empty() {
        Some(errors.join("；"))
    } else {
        None
    };
    CollectOutcome {
        kind: "page".into(),
        imported,
        skipped,
        error,
    }
}

/// `true` = 新入库，`false` = 内容重复已跳过。
fn save_one(
    state: &AppState,
    media_url: &str,
    page_url: &str,
    collect_id: &str,
    kind: &str,
) -> Result<bool, String> {
    if kind == "video" {
        state.ensure_dirs().map_err(|e| e.to_string())?;
        let ext = ext_of(media_url).unwrap_or_else(|| "mp4".into());
        let tmp = state
            .library_path
            .join("inbox")
            .join(format!("{}.{ext}", Uuid::new_v4()));
        download_limited(media_url, &tmp, MAX_VIDEO_BYTES, "video")?;
        let saved = import_local_file(state, &tmp, media_url, page_url, collect_id);
        let _ = std::fs::remove_file(&tmp);
        return saved;
    }
    let notes = if media_url == page_url {
        "收藏".to_string()
    } else {
        format!("收藏\n{media_url}")
    };
    let opts = ImportOpts {
        folder_id: None,
        source_url: Some(page_url.to_string()),
        notes: Some(notes),
        source_kind: "collect".into(),
        source_ref: Some(collect_id.to_string()),
    };
    let result = import_remote_image(state, media_url, opts)?;
    if !result.errors.is_empty() && result.imported == 0 && result.skipped == 0 {
        return Err(result.errors.join("；"));
    }
    Ok(result.imported > 0)
}

fn import_local_file(
    state: &AppState,
    path: &Path,
    media_url: &str,
    page_url: &str,
    collect_id: &str,
) -> Result<bool, String> {
    let notes = if media_url == page_url {
        "收藏".to_string()
    } else {
        format!("收藏\n{media_url}")
    };
    let opts = ImportOpts {
        folder_id: None,
        source_url: Some(page_url.to_string()),
        notes: Some(notes),
        source_kind: "collect".into(),
        source_ref: Some(collect_id.to_string()),
    };
    let result = import_paths_with(state, vec![path.display().to_string()], opts)?;
    if !result.errors.is_empty() && result.imported == 0 && result.skipped == 0 {
        return Err(result.errors.join("；"));
    }
    Ok(result.imported > 0)
}

pub fn parse_html_videos(html: &str, base_url: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |raw: String, require_video_ext: bool| {
        let Some(url) = resolve_url(base_url, &raw) else {
            return;
        };
        if require_video_ext && direct_media_kind(&url) != Some("video".into()) {
            return;
        }
        if direct_media_kind(&url) == Some("image".into()) || !seen.insert(url.clone()) {
            return;
        }
        if out.len() >= MAX_VIDEOS_PER_PAGE {
            return;
        }
        out.push(url);
    };

    for meta in find_tags(html, "meta") {
        let prop = attr_generic(&meta, "property")
            .or_else(|| attr_generic(&meta, "name"))
            .unwrap_or_default()
            .to_ascii_lowercase();
        if prop == "og:video" || prop == "og:video:url" || prop == "og:video:secure_url" {
            if let Some(c) = attr_generic(&meta, "content") {
                push(c, true);
            }
        }
    }
    for tag in find_tags(html, "video") {
        if let Some(src) = attr_generic(&tag, "src") {
            push(src, false);
        }
    }
    for tag in find_tags(html, "source") {
        let typ = attr_generic(&tag, "type")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if let Some(src) = attr_generic(&tag, "src") {
            if typ.starts_with("video/") || direct_media_kind(&src) == Some("video".into()) {
                push(src, false);
            }
        }
    }
    out
}

fn direct_media_kind(url: &str) -> Option<String> {
    match ext_of(url).as_deref() {
        Some("jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp") => Some("image".into()),
        Some("mp4" | "mov" | "m4v" | "webm" | "mkv" | "avi") => Some("video".into()),
        _ => None,
    }
}

fn ext_of(url: &str) -> Option<String> {
    let path = url.split('?').next().unwrap_or(url);
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    Some(ext)
}

fn download_limited(url: &str, dest: &Path, max_bytes: u64, expect: &str) -> Result<(), String> {
    let resp = ureq::get(url)
        .set("User-Agent", "InspireX/0.1")
        .timeout(Duration::from_secs(120))
        .call()
        .map_err(|e| format!("下载失败: {e}"))?;
    let ctype = resp.content_type().to_ascii_lowercase();
    if expect == "video"
        && (ctype.starts_with("text/") || ctype.contains("html") || ctype.contains("json"))
    {
        return Err(format!("不是视频文件（{ctype}）"));
    }
    if let Some(len) = resp
        .header("Content-Length")
        .and_then(|s| s.parse::<u64>().ok())
    {
        if len > max_bytes {
            return Err(format!("文件超过 {}MB，已跳过", max_bytes / (1024 * 1024)));
        }
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut reader = resp.into_reader().take(max_bytes + 1);
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > max_bytes {
            drop(file);
            let _ = std::fs::remove_file(dest);
            return Err(format!("文件超过 {}MB，已跳过", max_bytes / (1024 * 1024)));
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn write_response(resp: ureq::Response, dest: &Path, max_bytes: u64) -> Result<(), String> {
    if let Some(len) = resp
        .header("Content-Length")
        .and_then(|s| s.parse::<u64>().ok())
    {
        if len > max_bytes {
            return Err(format!("文件超过 {}MB，已跳过", max_bytes / (1024 * 1024)));
        }
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut reader = resp.into_reader().take(max_bytes + 1);
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > max_bytes {
            drop(file);
            let _ = std::fs::remove_file(dest);
            return Err(format!("文件超过 {}MB，已跳过", max_bytes / (1024 * 1024)));
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn read_text_capped(resp: ureq::Response, max_bytes: u64) -> Result<String, String> {
    let mut reader = resp.into_reader().take(max_bytes + 1);
    let mut buf = Vec::new();
    reader.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() as u64 > max_bytes {
        return Err("页面过大，未解析".into());
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn ext_from_ctype(ctype: &str) -> Option<String> {
    let mime = ctype.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match mime.as_str() {
        "image/jpeg" | "image/jpg" => Some("jpg".into()),
        "image/png" => Some("png".into()),
        "image/webp" => Some("webp".into()),
        "image/gif" => Some("gif".into()),
        "video/mp4" => Some("mp4".into()),
        "video/webm" => Some("webm".into()),
        "video/quicktime" => Some("mov".into()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::AppState;
    use image::{Rgb, RgbImage};
    use std::io::Cursor;
    use std::sync::atomic::{AtomicU16, Ordering};
    use tempfile::tempdir;
    use tiny_http::{Header, Response, Server, StatusCode};

    static PORT: AtomicU16 = AtomicU16::new(20140);

    #[test]
    fn parse_html_videos_og_and_source() {
        let html = r#"<html><head>
          <meta property="og:video" content="/clip.mp4">
          <meta property="og:image" content="/hero.png">
        </head><body>
          <video src="talk.webm"></video>
          <video><source type="video/mp4" src="nested.mp4"></video>
          <img src="a.jpg">
        </body></html>"#;
        let urls = parse_html_videos(html, "https://example.com/post/");
        assert!(urls.iter().any(|u| u.ends_with("/clip.mp4")), "{urls:?}");
        assert!(urls.iter().any(|u| u.ends_with("/talk.webm")), "{urls:?}");
        assert!(urls.iter().any(|u| u.ends_with("/nested.mp4")), "{urls:?}");
        assert!(!urls.iter().any(|u| u.contains("hero") || u.ends_with(".jpg")));
    }

    #[test]
    fn collect_page_then_skip_duplicate() {
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();

        let mut img = RgbImage::new(8, 8);
        for p in img.pixels_mut() {
            *p = Rgb([12, 80, 160]);
        }
        let png_path = dir.path().join("photo.png");
        img.save(&png_path).unwrap();
        let png_bytes = std::fs::read(&png_path).unwrap();

        let port = PORT.fetch_add(1, Ordering::SeqCst);
        let addr = format!("127.0.0.1:{port}");
        let server = Server::http(&addr).expect("bind collect fixture");
        let page = format!(
            r#"<html><body><img src="http://{addr}/photo.png" alt="fixture"></body></html>"#
        );
        let robots = b"User-agent: *\nAllow: /\n".to_vec();
        let page_bytes = page.into_bytes();
        std::thread::spawn(move || {
            for request in server.incoming_requests() {
                let path = request.url().split('?').next().unwrap_or("/").to_string();
                if path.contains("photo.png") {
                    let cursor = Cursor::new(png_bytes.clone());
                    let mut resp = Response::new(
                        StatusCode(200),
                        vec![],
                        cursor,
                        Some(png_bytes.len()),
                        None,
                    );
                    let _ = resp.add_header(
                        Header::from_bytes(&b"Content-Type"[..], &b"image/png"[..]).unwrap(),
                    );
                    let _ = request.respond(resp);
                } else if path.contains("robots.txt") {
                    let cursor = Cursor::new(robots.clone());
                    let resp = Response::new(
                        StatusCode(200),
                        vec![],
                        cursor,
                        Some(robots.len()),
                        None,
                    );
                    let _ = request.respond(resp);
                } else {
                    let cursor = Cursor::new(page_bytes.clone());
                    let mut resp = Response::new(
                        StatusCode(200),
                        vec![],
                        cursor,
                        Some(page_bytes.len()),
                        None,
                    );
                    let _ = resp.add_header(
                        Header::from_bytes(&b"Content-Type"[..], &b"text/html"[..]).unwrap(),
                    );
                    let _ = request.respond(resp);
                }
            }
        });
        std::thread::sleep(std::time::Duration::from_millis(80));

        let page_url = format!("http://{addr}/gallery");
        let first = collect_url(&state, &page_url).unwrap();
        assert_eq!(first.imported, 1, "{first:?}");
        assert_eq!(first.kind, "page");
        let second = collect_url(&state, &page_url).unwrap();
        assert_eq!(second.imported, 0, "{second:?}");
        assert!(second.skipped >= 1, "{second:?}");

        let conn = state.open_db().unwrap();
        let assets = db::list_assets_ex(&conn, None, Some("collect"), None, 10).unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].source_url.as_deref(), Some(page_url.as_str()));
        assert_eq!(assets[0].source_ref.as_deref(), Some(first.id.as_str()));
        let rows = db::list_collects(&conn, 10).unwrap();
        assert_eq!(rows.len(), 2);
    }

    #[test]
    fn collect_respects_robots_disallow() {
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();
        let port = PORT.fetch_add(1, Ordering::SeqCst);
        let addr = format!("127.0.0.1:{port}");
        let server = Server::http(&addr).expect("bind robots fixture");
        let robots = b"User-agent: *\nDisallow: /secret\n".to_vec();
        std::thread::spawn(move || {
            for request in server.incoming_requests() {
                let cursor = Cursor::new(robots.clone());
                let resp = Response::new(StatusCode(200), vec![], cursor, Some(robots.len()), None);
                let _ = request.respond(resp);
            }
        });
        std::thread::sleep(std::time::Duration::from_millis(80));
        let row = collect_url(&state, &format!("http://{addr}/secret/album")).unwrap();
        assert_eq!(row.imported, 0);
        assert!(row.error.unwrap_or_default().contains("robots"));
        let conn = state.open_db().unwrap();
        assert_eq!(db::list_assets(&conn, None, 10).unwrap().len(), 0);
    }

    #[test]
    fn collect_direct_video_url() {
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();
        let port = PORT.fetch_add(1, Ordering::SeqCst);
        let addr = format!("127.0.0.1:{port}");
        let server = Server::http(&addr).expect("bind video fixture");
        let body = b"fake-mp4-body-for-archive".to_vec();
        std::thread::spawn(move || {
            for request in server.incoming_requests() {
                let cursor = Cursor::new(body.clone());
                let mut resp =
                    Response::new(StatusCode(200), vec![], cursor, Some(body.len()), None);
                let _ = resp.add_header(
                    Header::from_bytes(&b"Content-Type"[..], &b"video/mp4"[..]).unwrap(),
                );
                let _ = request.respond(resp);
            }
        });
        std::thread::sleep(std::time::Duration::from_millis(80));
        let url = format!("http://{addr}/clip.mp4");
        let row = collect_url(&state, &url).unwrap();
        assert_eq!(row.kind, "video", "{row:?}");
        assert_eq!(row.imported, 1, "{row:?}");
        let conn = state.open_db().unwrap();
        let assets = db::list_assets_ex(&conn, None, Some("collect"), None, 10).unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].source_url.as_deref(), Some(url.as_str()));
        assert!(assets[0].mime.as_deref().unwrap_or("").starts_with("video/"));
    }
}
