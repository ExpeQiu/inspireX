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
const MAX_IMAGES_PER_PAGE: usize = 30;
const MAX_PAGE_BYTES: u64 = 2_000_000;
const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 200 * 1024 * 1024;
/// 分享页对普通手机浏览器返回笔记数据。非浏览器标识会被转到登录页。不带登录态。
const SHARE_BROWSER_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

pub fn list_collects(state: &AppState, limit: Option<i64>) -> Result<Vec<CollectArchive>, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    db::list_collects(&conn, limit.unwrap_or(100)).map_err(|e| e.to_string())
}

/// 收藏一条 http(s) 链接，或从分享文案里抽出第一条链接。
/// 登录墙与 robots 禁止不下载，但仍写入存档行。
/// 小红书短链是用户点名的单条笔记：只读分享页里已经带出的图片或一条视频，不登录、不翻页。
pub fn collect_url(state: &AppState, raw_url: &str) -> Result<CollectArchive, String> {
    let url = extract_pasted_url(raw_url)?;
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
        match save_one(
            state,
            &url,
            &url,
            &id,
            &kind,
            &caption_notes(&url, &url, None),
        ) {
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
    } else if is_xhs_share_url(&url) {
        match pull_xhs_share(state, &url, &id) {
            Ok(outcome) => outcome,
            Err(e) => CollectOutcome {
                kind: "page".into(),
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

struct XhsMedia {
    images: Vec<String>,
    videos: Vec<String>,
    caption: XhsCaption,
}

#[derive(Default)]
struct XhsCaption {
    title: String,
    tags: Vec<String>,
    duration_sec: Option<u32>,
}

/// 从整段分享文案里取第一条 http(s) 链接。纯链接原样返回。
pub fn extract_pasted_url(text: &str) -> Result<String, String> {
    let text = text.trim();
    let lower = text.to_ascii_lowercase();
    let start = ["https://", "http://"]
        .iter()
        .filter_map(|p| lower.find(p))
        .min()
        .ok_or_else(|| "这段文字里没有 http 或 https 链接".to_string())?;
    let rest = &text[start..];
    let end = rest
        .find(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '<' | '>'
                        | '"'
                        | '\''
                        | '，'
                        | '。'
                        | '！'
                        | '？'
                        | '、'
                        | '）'
                        | '】'
                        | '》'
                        | '」'
                )
        })
        .unwrap_or(rest.len());
    let url =
        rest[..end].trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ')' | '，' | '。'));
    if !(url.starts_with("http://") || url.starts_with("https://")) || url.len() < 12 {
        return Err("这段文字里没有 http 或 https 链接".into());
    }
    Ok(url.to_string())
}

fn url_host(url: &str) -> String {
    let l = url.to_ascii_lowercase();
    let host = l
        .strip_prefix("https://")
        .or_else(|| l.strip_prefix("http://"))
        .unwrap_or(&l);
    let host = host.split('/').next().unwrap_or(host);
    let host = host.split('@').next_back().unwrap_or(host);
    let host = host.split(':').next().unwrap_or(host);
    host.trim_start_matches("www.").to_string()
}

fn is_xhs_share_url(url: &str) -> bool {
    let host = url_host(url);
    host == "xhslink.com"
        || host.ends_with(".xhslink.com")
        || host == "xiaohongshu.com"
        || host.ends_with(".xiaohongshu.com")
}

fn pull_xhs_share(state: &AppState, url: &str, collect_id: &str) -> Result<CollectOutcome, String> {
    log::info!(
        target: "inspirex",
        "collect_xhs_share url={} scope=single_note",
        url
    );
    let html = fetch_share_html(url)?;
    let media = parse_xhs_note_media(&html);
    if media.images.is_empty() && media.videos.is_empty() {
        return Ok(CollectOutcome {
            kind: "page".into(),
            imported: 0,
            skipped: 0,
            error: Some("这条小红书分享没有公开的图片或视频".into()),
        });
    }
    let kind = if !media.videos.is_empty() {
        "video"
    } else if media.images.len() == 1 {
        "image"
    } else {
        "page"
    };
    let outcome = import_found(
        state,
        url,
        collect_id,
        kind,
        &media.images,
        &media.videos,
        Some(&media.caption),
    );
    let notes = caption_notes(url, url, Some(&media.caption));
    if notes != "收藏" {
        if let Err(e) = write_collect_notes(state, url, &notes) {
            log::warn!(target: "inspirex", "collect_notes_fail url={} err={}", url, e);
        }
    }
    Ok(outcome)
}

fn fetch_share_html(url: &str) -> Result<String, String> {
    let resp = ureq::get(url)
        .set("User-Agent", SHARE_BROWSER_UA)
        .set("Accept", "text/html")
        .timeout(Duration::from_secs(30))
        .call()
        .map_err(|e| format!("打开链接失败: {e}"))?;
    read_text_capped(resp, MAX_PAGE_BYTES)
}

fn parse_xhs_note_media(html: &str) -> XhsMedia {
    let Some(root) = extract_initial_state(html) else {
        return XhsMedia {
            images: Vec::new(),
            videos: Vec::new(),
            caption: XhsCaption::default(),
        };
    };
    let caption = xhs_caption(&root);
    let note = root.pointer("/noteData/data/noteData");
    let mut images = note
        .and_then(|n| n.get("imageList"))
        .map(xhs_image_urls)
        .unwrap_or_default();
    if images.is_empty() {
        if let Some(list) = root.pointer("/noteData/normalNotePreloadData/imagesList") {
            images = xhs_image_urls(list);
        }
    }
    if let Some(video) = note.and_then(xhs_video_url) {
        return XhsMedia {
            images: Vec::new(),
            videos: vec![video],
            caption,
        };
    }
    XhsMedia {
        images,
        videos: Vec::new(),
        caption,
    }
}

fn xhs_caption(root: &serde_json::Value) -> XhsCaption {
    let note = root.pointer("/noteData/data/noteData");
    let title_field = note
        .and_then(|n| n.get("title"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let desc = note
        .and_then(|n| n.get("desc"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let (from_desc, tags) = split_xhs_desc(desc);
    let title = if title_field.is_empty() {
        from_desc
    } else {
        title_field.to_string()
    };
    let raw_secs = note
        .and_then(|n| n.pointer("/video/media/video/duration"))
        .and_then(json_u32)
        .or_else(|| {
            note.and_then(|n| n.pointer("/video/capa/duration"))
                .and_then(json_u32)
        });
    let duration_sec = raw_secs.map(|n| if n > 1000 { n / 1000 } else { n });
    XhsCaption {
        title,
        tags,
        duration_sec,
    }
}

fn json_u32(v: &serde_json::Value) -> Option<u32> {
    v.as_u64()
        .or_else(|| v.as_f64().map(|n| n as u64))
        .and_then(|n| u32::try_from(n).ok())
}

/// 小红书正文：`#话题[话题]#` 前是标题，后面是话题。
fn split_xhs_desc(desc: &str) -> (String, Vec<String>) {
    let desc = desc.trim();
    if desc.is_empty() {
        return (String::new(), Vec::new());
    }
    let (title, rest) = match desc.find('#') {
        Some(i) => (desc[..i].trim().to_string(), &desc[i..]),
        None => (desc.to_string(), ""),
    };
    let chars: Vec<char> = rest.chars().collect();
    let mut tags = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '#' {
            i += 1;
            continue;
        }
        i += 1;
        let start = i;
        while i < chars.len() && chars[i] != '#' && chars[i] != '[' {
            i += 1;
        }
        let name: String = chars[start..i].iter().collect();
        let name = name.trim();
        if !name.is_empty() && !tags.iter().any(|t: &String| t == name) && tags.len() < 6 {
            tags.push(name.to_string());
        }
        if i < chars.len() && chars[i] == '[' {
            while i < chars.len() && chars[i] != ']' {
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
        }
    }
    (title, tags)
}

fn caption_notes(media_url: &str, page_url: &str, caption: Option<&XhsCaption>) -> String {
    if let Some(c) = caption {
        let mut lines = Vec::new();
        if !c.title.is_empty() {
            lines.push(c.title.clone());
        }
        if !c.tags.is_empty() {
            lines.push(
                c.tags
                    .iter()
                    .map(|t| format!("#{t}"))
                    .collect::<Vec<_>>()
                    .join(" "),
            );
        }
        if let Some(sec) = c.duration_sec {
            if sec > 0 {
                lines.push(format!("时长 {sec}s"));
            }
        }
        if !lines.is_empty() {
            return lines.join("\n");
        }
    }
    if media_url == page_url {
        "收藏".to_string()
    } else {
        format!("收藏\n{media_url}")
    }
}

fn write_collect_notes(state: &AppState, page_url: &str, notes: &str) -> Result<(), String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    db::update_collect_notes(&conn, page_url, notes).map_err(|e| e.to_string())?;
    Ok(())
}

fn extract_initial_state(html: &str) -> Option<serde_json::Value> {
    let key = "window.__INITIAL_STATE__";
    let idx = html.find(key)?;
    let after = html.get(idx + key.len()..)?;
    let eq = after.find('=')?;
    let mut body = after[eq + 1..].trim_start();
    if let Some(end) = body.find("</script>") {
        body = body.get(..end).unwrap_or(body);
    }
    let body = body.trim().trim_end_matches(';').trim();
    let relaxed = relax_js_object(body);
    serde_json::from_str(&relaxed).ok()
}

fn relax_js_object(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let mut in_str = false;
    let mut esc = false;
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }
        if chars.get(i..i + 9) == Some(&['u', 'n', 'd', 'e', 'f', 'i', 'n', 'e', 'd']) {
            let prev_ok = i == 0 || !chars[i - 1].is_ascii_alphanumeric();
            let next_ok = i + 9 == chars.len() || !chars[i + 9].is_ascii_alphanumeric();
            if prev_ok && next_ok {
                out.push_str("null");
                i += 9;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

fn xhs_image_urls(list: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(arr) = list.as_array() else {
        return out;
    };
    for img in arr {
        let direct = img
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"));
        let nested = img
            .get("infoList")
            .and_then(|v| v.as_array())
            .and_then(|infos| {
                infos.iter().find_map(|item| {
                    item.get("url")
                        .and_then(|u| u.as_str())
                        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                })
            });
        let Some(url) = direct.or(nested) else {
            continue;
        };
        if url.contains("avatar") || out.iter().any(|e| e == url) {
            continue;
        }
        if out.len() >= MAX_IMAGES_PER_PAGE {
            break;
        }
        out.push(url.to_string());
    }
    out
}

fn xhs_video_url(note: &serde_json::Value) -> Option<String> {
    let stream = note.pointer("/video/media/stream")?;
    for codec in ["h264", "h265", "av1", "h266"] {
        let Some(arr) = stream.get(codec).and_then(|v| v.as_array()) else {
            continue;
        };
        for item in arr {
            if let Some(url) = item.get("masterUrl").and_then(|v| v.as_str()) {
                if url.starts_with("http://") || url.starts_with("https://") {
                    return Some(url.to_string());
                }
            }
        }
    }
    None
}

fn pull_unknown(state: &AppState, url: &str, collect_id: &str) -> Result<CollectOutcome, String> {
    let resp = ureq::get(url)
        .set("User-Agent", "InspireX/0.1")
        .timeout(Duration::from_secs(30))
        .call()
        .map_err(|e| format!("打开链接失败: {e}"))?;
    let ctype = resp.content_type().to_ascii_lowercase();
    if ctype.starts_with("video/") {
        return Ok(save_response(
            state,
            resp,
            url,
            url,
            collect_id,
            "video",
            MAX_VIDEO_BYTES,
        ));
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
    let notes = caption_notes(media_url, page_url, None);
    let saved = import_local_file(state, &tmp, page_url, collect_id, &notes);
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
    let images: Vec<String> = parse_html_images(html, page_url)
        .into_iter()
        .map(|img| img.image_url)
        .collect();
    let videos = parse_html_videos(html, page_url);
    if images.is_empty() && videos.is_empty() {
        return CollectOutcome {
            kind: "page".into(),
            imported: 0,
            skipped: 0,
            error: Some("页面中没有可入库的公开图片或视频".into()),
        };
    }
    import_found(state, page_url, collect_id, "page", &images, &videos, None)
}

fn import_found(
    state: &AppState,
    page_url: &str,
    collect_id: &str,
    kind: &str,
    images: &[String],
    videos: &[String],
    caption: Option<&XhsCaption>,
) -> CollectOutcome {
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    for image_url in images {
        let notes = caption_notes(image_url, page_url, caption);
        match save_one(state, image_url, page_url, collect_id, "image", &notes) {
            Ok(true) => imported += 1,
            Ok(false) => skipped += 1,
            Err(e) => errors.push(format!("{image_url}: {e}")),
        }
    }
    for video_url in videos {
        let notes = caption_notes(video_url, page_url, caption);
        match save_one(state, video_url, page_url, collect_id, "video", &notes) {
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
        kind: kind.into(),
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
    notes: &str,
) -> Result<bool, String> {
    if kind == "video" {
        state.ensure_dirs().map_err(|e| e.to_string())?;
        let ext = ext_of(media_url).unwrap_or_else(|| "mp4".into());
        let tmp = state
            .library_path
            .join("inbox")
            .join(format!("{}.{ext}", Uuid::new_v4()));
        download_limited(media_url, &tmp, MAX_VIDEO_BYTES, "video")?;
        let saved = import_local_file(state, &tmp, page_url, collect_id, notes);
        let _ = std::fs::remove_file(&tmp);
        return saved;
    }
    let opts = ImportOpts {
        folder_id: None,
        source_url: Some(page_url.to_string()),
        notes: Some(notes.to_string()),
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
    page_url: &str,
    collect_id: &str,
    notes: &str,
) -> Result<bool, String> {
    let opts = ImportOpts {
        folder_id: None,
        source_url: Some(page_url.to_string()),
        notes: Some(notes.to_string()),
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
    let mime = ctype
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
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
        assert!(!urls
            .iter()
            .any(|u| u.contains("hero") || u.ends_with(".jpg")));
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
                    let mut resp =
                        Response::new(StatusCode(200), vec![], cursor, Some(png_bytes.len()), None);
                    let _ = resp.add_header(
                        Header::from_bytes(&b"Content-Type"[..], &b"image/png"[..]).unwrap(),
                    );
                    let _ = request.respond(resp);
                } else if path.contains("robots.txt") {
                    let cursor = Cursor::new(robots.clone());
                    let resp =
                        Response::new(StatusCode(200), vec![], cursor, Some(robots.len()), None);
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
        assert!(assets[0]
            .mime
            .as_deref()
            .unwrap_or("")
            .starts_with("video/"));
    }

    #[test]
    fn split_xhs_desc_keeps_title_and_topics() {
        let (title, tags) = split_xhs_desc(
            "第40集小学生必须学会的9个笔顺规律基础笔顺规律，大家一起学起来吧!#正确握笔姿势[话题]##硬笔书法[话题]##练字[话题]#",
        );
        assert!(title.starts_with("第40集"), "{title}");
        assert!(title.ends_with('!'), "{title}");
        assert_eq!(
            tags,
            vec![
                "正确握笔姿势".to_string(),
                "硬笔书法".to_string(),
                "练字".to_string()
            ]
        );
    }

    #[test]
    fn extract_url_from_xhs_share_text() {
        let raw = "第40集小学生必须学会的9个笔顺规律基础笔顺规律，大... https://xhslink.com/o/9JGxkqulRVh 把这段复制好，然后去【小红书】就能看笔记。";
        let url = extract_pasted_url(raw).unwrap();
        assert_eq!(url, "https://xhslink.com/o/9JGxkqulRVh");
        assert!(extract_pasted_url("没有链接").is_err());
        assert!(is_xhs_share_url(&url));
        assert!(is_xhs_share_url(
            "https://www.xiaohongshu.com/discovery/item/abc"
        ));
        assert!(!is_xhs_share_url("https://example.com/a"));
    }

    #[test]
    fn parse_xhs_video_note_keeps_one_h264() {
        let html = r#"<html><script>window.__INITIAL_STATE__={"noteData":{"data":{"noteData":{"type":"video","imageList":[{"url":"https://cdn.example/cover.jpg"}],"video":{"media":{"stream":{"h265":[{"masterUrl":"https://cdn.example/h265.mp4"}],"h264":[{"masterUrl":"https://cdn.example/h264.mp4"}]}}}}}}};</script></html>"#;
        let media = parse_xhs_note_media(html);
        assert!(media.images.is_empty(), "{:?}", media.images);
        assert_eq!(
            media.videos,
            vec!["https://cdn.example/h264.mp4".to_string()]
        );
    }

    #[test]
    fn parse_xhs_image_set_and_undefined() {
        let html = r#"<html><script>window.__INITIAL_STATE__={"noteData":{"data":{"noteData":{"type":"normal","title":undefined,"imageList":[{"url":"https://cdn.example/a.jpg"},{"url":"https://cdn.example/a.jpg"},{"url":"https://sns-avatar.example/avatar/x.jpg"},{"url":"https://cdn.example/b.jpg"}]}}}};</script></html>"#;
        let media = parse_xhs_note_media(html);
        assert!(media.videos.is_empty());
        assert_eq!(
            media.images,
            vec![
                "https://cdn.example/a.jpg".to_string(),
                "https://cdn.example/b.jpg".to_string()
            ]
        );
    }

    #[test]
    fn collect_url_finds_link_inside_share_text() {
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();
        let port = PORT.fetch_add(1, Ordering::SeqCst);
        let addr = format!("127.0.0.1:{port}");
        let server = Server::http(&addr).expect("bind share-text fixture");
        let mut img = RgbImage::new(4, 4);
        for p in img.pixels_mut() {
            *p = Rgb([20, 40, 60]);
        }
        let png_path = dir.path().join("shot.png");
        img.save(&png_path).unwrap();
        let png_bytes = std::fs::read(&png_path).unwrap();
        std::thread::spawn(move || {
            for request in server.incoming_requests() {
                let cursor = Cursor::new(png_bytes.clone());
                let mut resp =
                    Response::new(StatusCode(200), vec![], cursor, Some(png_bytes.len()), None);
                let _ = resp.add_header(
                    Header::from_bytes(&b"Content-Type"[..], &b"image/png"[..]).unwrap(),
                );
                let _ = request.respond(resp);
            }
        });
        std::thread::sleep(std::time::Duration::from_millis(80));
        let url = format!("http://{addr}/shot.png");
        let paste = format!("笔记配图 {url} 复制这段就能看");
        let row = collect_url(&state, &paste).unwrap();
        assert_eq!(row.url, url);
        assert_eq!(row.imported, 1, "{row:?}");
    }

    /// 手动验收：`cargo test collect_live_xhs_share_text -- --ignored --exact`
    #[test]
    #[ignore]
    fn collect_live_xhs_share_text() {
        let raw = "第40集小学生必须学会的9个笔顺规律基础笔顺规律，大... https://xhslink.com/o/9JGxkqulRVh 把这段复制好，然后去【小红书】就能看笔记。";
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();
        let row = collect_url(&state, raw).unwrap();
        assert_eq!(row.url, "https://xhslink.com/o/9JGxkqulRVh");
        assert!(row.error.is_none(), "{row:?}");
        assert_eq!(row.kind, "video", "{row:?}");
        assert_eq!(row.imported, 1, "{row:?}");
        let conn = state.open_db().unwrap();
        let assets = db::list_assets_ex(&conn, None, Some("collect"), None, 10).unwrap();
        assert_eq!(assets.len(), 1, "{assets:?}");
        assert!(assets[0]
            .mime
            .as_deref()
            .unwrap_or("")
            .starts_with("video/"));
        assert_eq!(assets[0].source_url.as_deref(), Some(row.url.as_str()));
        assert!(assets[0].file_size.unwrap_or(0) > 100_000, "{assets:?}");
    }
}
