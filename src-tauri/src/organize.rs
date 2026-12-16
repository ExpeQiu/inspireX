//! 入库图片的多维自动归类。标签前缀 `整理/`，重跑只替换这一组，保留手工标签。
//! 不移动、不复制原文件。

use crate::db;
use crate::library::AppState;
use crate::models::{Asset, Folder};
use crate::pipeline::{cosine_similarity, parse_hex_color, MOCK_MODEL};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::PathBuf;

pub const TAG_PREFIX: &str = "整理/";
pub const DIM_SUBJECT: &str = "主体";
pub const DIM_SOURCE: &str = "来源";
pub const DIM_MEDIA: &str = "媒体类型";
pub const DIM_FORMAT: &str = "格式";
pub const DIM_ASPECT: &str = "画幅";
pub const DIM_FORM: &str = "形态";
pub const DIM_PALETTE: &str = "色系";

const SUBJECT_MIN_SCORE: f32 = 0.22;

/// (中文标签, CLIP 英文提示, 文件名/笔记关键词)
const SUBJECTS: &[(&str, &str, &[&str])] = &[
    (
        "人",
        "a photo of a person",
        &[
            "人像", "自拍", "人物", "人脸", "person", "people", "portrait", "selfie", "face",
        ],
    ),
    (
        "汽车",
        "a photo of a car",
        &[
            "汽车",
            "跑车",
            "跑車",
            "概念车",
            "车辆",
            "轿车",
            "赛车",
            "法拉利",
            "car",
            "cars",
            "vehicle",
            "automobile",
            "f1",
        ],
    ),
    (
        "动物",
        "a photo of an animal",
        &["动物", "猫", "狗", "鸟", "animal", "cat", "dog", "bird"],
    ),
    (
        "建筑",
        "a photo of a building",
        &["建筑", "大楼", "房子", "building", "architecture"],
    ),
    (
        "风景",
        "a photo of a landscape",
        &["风景", "山水", "landscape", "scenery"],
    ),
    ("食物", "a photo of food", &["食物", "美食", "food", "meal"]),
    (
        "植物",
        "a photo of a plant",
        &["植物", "花朵", "树木", "plant", "flower", "tree"],
    ),
    (
        "文字",
        "a photo of text or a document",
        &["文字", "文档", "document", "typography"],
    ),
    (
        "物品",
        "a photo of an object",
        &["静物", "物品", "object", "product"],
    ),
];

const SCREEN_PX: &[(i64, i64)] = &[
    (1920, 1080),
    (2560, 1440),
    (3840, 2160),
    (1280, 720),
    (1366, 768),
    (1440, 900),
    (1280, 800),
    (2560, 1600),
    (2880, 1800),
    (1512, 982),
    (1728, 1117),
    (3024, 1964),
    (1170, 2532),
    (1290, 2796),
    (1080, 1920),
    (1179, 2556),
    (1125, 2436),
    (828, 1792),
    (750, 1334),
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeBucket {
    pub dimension: String,
    pub label: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeResult {
    pub run_id: String,
    pub scanned: i64,
    pub tagged: i64,
    pub buckets: Vec<OrganizeBucket>,
    /// 关键词和 CLIP 都无法判断时，实际看图的张数。
    pub ai_used: i64,
    /// AI 打标后写成的虚拟分类名。规则归类为空。
    #[serde(default)]
    pub categories: Vec<String>,
}

/// 返回 (维度, 标签)。主体先按文件名/笔记；画面识别在 `organize_library` 里补。
pub fn classify(
    filename: &str,
    mime: Option<&str>,
    width: Option<i64>,
    height: Option<i64>,
    dominant_color: Option<&str>,
    source_kind: &str,
    notes: Option<&str>,
) -> Vec<(&'static str, &'static str)> {
    let format = format_label(filename, mime);
    let mut out = vec![
        (DIM_SUBJECT, subject_from_text(filename, notes)),
        (DIM_SOURCE, source_label(source_kind)),
        (DIM_MEDIA, media_type_label(filename, format, width, height)),
        (DIM_FORMAT, format),
    ];
    if let (Some(w), Some(h)) = (width, height) {
        if let Some(aspect) = aspect_label(w, h) {
            out.push((DIM_ASPECT, aspect));
        }
    }
    out.push((DIM_FORM, form_label(filename, format, width, height)));
    if let Some(hex) = dominant_color {
        if let Some(palette) = palette_label(hex) {
            out.push((DIM_PALETTE, palette));
        }
    }
    out
}

pub fn organize_library(
    state: &AppState,
    asset_ids: Option<&[String]>,
) -> Result<OrganizeResult, String> {
    let run_id = uuid::Uuid::new_v4().to_string();
    let mut conn = state.open_db().map_err(|e| e.to_string())?;
    let mut assets = db::list_assets(&conn, None, 8000).map_err(|e| e.to_string())?;
    if let Some(ids) = asset_ids {
        if ids.is_empty() {
            return Err("没有可整理的入库图片。".into());
        }
        let keep: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
        assets.retain(|asset| keep.contains(asset.id.as_str()));
        if assets.is_empty() {
            return Err("没有可整理的入库图片。".into());
        }
    }
    let scanned = assets.len() as i64;
    log::info!(
        target: "inspirex",
        "organize_start run_id={} scanned={}",
        run_id,
        scanned
    );
    let probes = subject_probes(state);
    let mut planned: Vec<(String, Vec<(String, String)>)> = Vec::with_capacity(assets.len());
    let mut via_clip = 0i64;
    let via_ai = 0i64;
    for asset in &assets {
        let mut labels: Vec<(String, String)> = classify(
            &asset.filename,
            asset.mime.as_deref(),
            asset.width,
            asset.height,
            asset.dominant_color.as_deref(),
            &asset.source_kind,
            asset.notes.as_deref(),
        )
        .into_iter()
        .map(|(dim, label)| (dim.to_string(), label.to_string()))
        .collect();
        let unknown = labels
            .iter()
            .any(|(dim, label)| dim == DIM_SUBJECT && label == "未识别");
        if unknown {
            if let Some(hit) = clip_subject(state, &conn, asset, &probes) {
                labels.retain(|(dim, _)| dim != DIM_SUBJECT);
                labels.push((DIM_SUBJECT.to_string(), hit.to_string()));
                via_clip += 1;
            }
        }
        planned.push((asset.id.clone(), labels));
    }
    let mut counts: BTreeMap<(String, String), i64> = BTreeMap::new();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for (asset_id, labels) in &planned {
        let names: Vec<String> = labels
            .iter()
            .map(|(dim, label)| format!("{TAG_PREFIX}{dim}/{label}"))
            .collect();
        db::replace_organize_dims(&tx, asset_id, &names).map_err(|e| e.to_string())?;
        for (dim, label) in labels {
            *counts.entry((dim.clone(), label.clone())).or_insert(0) += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    let buckets = bucket_list(counts);
    log::info!(
        target: "inspirex",
        "organize_done run_id={} scanned={} tagged={} buckets={} subject_clip={} subject_ai={}",
        run_id,
        scanned,
        scanned,
        buckets.len(),
        via_clip,
        via_ai
    );
    Ok(OrganizeResult {
        run_id,
        scanned,
        tagged: scanned,
        buckets,
        ai_used: via_ai,
        categories: Vec::new(),
    })
}

fn subject_bucket_label(tag: &str) -> Option<&str> {
    let rest = tag
        .strip_prefix(TAG_PREFIX)?
        .strip_prefix(DIM_SUBJECT)?
        .strip_prefix('/')?;
    if rest.is_empty() {
        None
    } else {
        Some(rest)
    }
}

/// 把「整理/主体/…」记成同名虚拟分类，并放入对应入库图片。不复制原文件。
/// `skip` 中的名称不再自动新建（用户从分类里删掉过）。
pub fn sync_subject_folders(state: &AppState, skip: &[String]) -> Result<i64, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let assets = db::list_assets(&conn, None, 8000).map_err(|e| e.to_string())?;
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for asset in assets {
        let Some(label) = asset.tags.iter().find_map(|tag| subject_bucket_label(tag)) else {
            continue;
        };
        if skip.iter().any(|name| name == label) {
            continue;
        }
        groups.entry(label.to_string()).or_default().push(asset.id);
    }
    let label_count = groups.len();
    let mut folders = db::list_folders(&conn).map_err(|e| e.to_string())?;
    let mut linked = 0i64;
    for (label, ids) in groups {
        let folder_id = ensure_root_folder(&conn, &mut folders, &label)?;
        let items: Vec<(String, String)> = ids
            .into_iter()
            .map(|id| ("asset".to_string(), id))
            .collect();
        linked +=
            db::add_folder_items(&conn, &folder_id, &items).map_err(|e| e.to_string())? as i64;
    }
    log::info!(
        target: "inspirex",
        "subject_folders_sync labels={} linked={}",
        label_count,
        linked
    );
    Ok(linked)
}

fn ensure_root_folder(
    conn: &rusqlite::Connection,
    folders: &mut Vec<Folder>,
    label: &str,
) -> Result<String, String> {
    if let Some(existing) = folders
        .iter()
        .find(|folder| folder.parent_id.is_none() && folder.name == label)
    {
        return Ok(existing.id.clone());
    }
    let folder = Folder {
        id: uuid::Uuid::new_v4().to_string(),
        name: label.to_string(),
        parent_id: None,
        created_at: chrono::Utc::now().to_rfc3339(),
        item_count: 0,
    };
    db::insert_folder(conn, &folder).map_err(|e| e.to_string())?;
    let id = folder.id.clone();
    folders.push(folder);
    Ok(id)
}

/// 把内容标签写成同名虚拟分类，并放入对应图片。`skip` 中的名称不再自动新建。
fn link_label_folders(
    conn: &rusqlite::Connection,
    groups: BTreeMap<String, Vec<String>>,
    skip: &[String],
    kind: &str,
) -> Result<Vec<String>, String> {
    let mut folders = db::list_folders(conn).map_err(|e| e.to_string())?;
    let mut names = Vec::new();
    for (label, ids) in groups {
        let label = label.trim();
        if label.is_empty() || skip.iter().any(|name| name == label) {
            continue;
        }
        let folder_id = ensure_root_folder(conn, &mut folders, label)?;
        let items: Vec<(String, String)> = ids
            .into_iter()
            .map(|id| (kind.to_string(), id))
            .collect();
        db::add_folder_items(conn, &folder_id, &items).map_err(|e| e.to_string())?;
        names.push(label.to_string());
    }
    names.sort();
    Ok(names)
}

/// 看图识别主体内容，写成图片标签，并记成同名虚拟分类。
/// `asset_ids` / `paths` 给出本批范围：入库图和链接原文件。两者都空则拒绝。
/// 不改规则归类，不复制、不移动原文件。
pub fn organize_subjects_ai(
    state: &AppState,
    asset_ids: Option<&[String]>,
    paths: Option<&[String]>,
    skip_folders: &[String],
    catalog: &[crate::promptmine::TagNode],
) -> Result<OrganizeResult, String> {
    let assets_empty = asset_ids.map(|ids| ids.is_empty()).unwrap_or(false);
    let paths_empty = paths.map(|ids| ids.is_empty()).unwrap_or(true);
    if asset_ids.is_some() && assets_empty && paths_empty {
        return Err("没有可打标的图片。".into());
    }
    let run_id = uuid::Uuid::new_v4().to_string();
    let ep = state.ai_vision();
    let provider = crate::aisettings::effective_of(&ep.provider, &ep.api_key);
    if provider == "mock" {
        return Err("图片识别模型未配置或没有 Key。请先在设置的模型配置里绑定图片识别，再做 AI 打标。".into());
    }
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let assets = db::list_assets(&conn, None, 8000).map_err(|e| e.to_string())?;
    let images: Vec<_> = assets
        .iter()
        .filter(|asset| {
            if let Some(ids) = asset_ids {
                if !ids.iter().any(|id| id == &asset.id) {
                    return false;
                }
            }
            let format = format_label(&asset.filename, asset.mime.as_deref());
            format != "视频"
        })
        .collect();
    let path_list_len = paths.map(|ids| ids.len()).unwrap_or(0);
    log::info!(
        target: "inspirex",
        "ai_tag_start run_id={} images={} paths={} provider={}",
        run_id,
        images.len(),
        path_list_len,
        provider
    );
    let mut ai_used = 0i64;
    let mut recognized = 0i64;
    let mut counts: BTreeMap<String, i64> = BTreeMap::new();
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for asset in &images {
        let abs = state.library_path.join(&asset.stored_path);
        match crate::promptmine::tag_image_subjects(state, &abs, catalog) {
            Ok(Some(labels)) => {
                ai_used += 1;
                db::apply_ai_content_tags(&conn, &asset.id, &labels).map_err(|e| e.to_string())?;
                if !labels.is_empty() {
                    recognized += 1;
                }
                for label in &labels {
                    *counts.entry(label.clone()).or_insert(0) += 1;
                    groups
                        .entry(label.clone())
                        .or_default()
                        .push(asset.id.clone());
                }
                log::info!(
                    target: "inspirex",
                    "ai_tag_ok run_id={} asset_id={} tags={}",
                    run_id,
                    asset.id,
                    labels.join(",")
                );
            }
            Ok(None) => {}
            Err(err) => log::warn!(
                target: "inspirex",
                "ai_tag_fail run_id={} asset_id={} err={}",
                run_id,
                asset.id,
                err
            ),
        }
    }
    let mut path_groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let path_list = paths.unwrap_or(&[]);
    for path in path_list {
        let abs = std::path::PathBuf::from(path);
        match crate::promptmine::tag_image_subjects(state, &abs, catalog) {
            Ok(Some(labels)) => {
                ai_used += 1;
                if !labels.is_empty() {
                    recognized += 1;
                }
                for label in &labels {
                    *counts.entry(label.clone()).or_insert(0) += 1;
                    path_groups
                        .entry(label.clone())
                        .or_default()
                        .push(path.clone());
                }
                log::info!(
                    target: "inspirex",
                    "ai_tag_ok run_id={} path={} tags={}",
                    run_id,
                    path,
                    labels.join(",")
                );
            }
            Ok(None) => {}
            Err(err) => log::warn!(
                target: "inspirex",
                "ai_tag_fail run_id={} path={} err={}",
                run_id,
                path,
                err
            ),
        }
    }
    let mut categories = link_label_folders(&conn, groups, skip_folders, "asset")?;
    for name in link_label_folders(&conn, path_groups, skip_folders, "path")? {
        if !categories.iter().any(|existing| existing == &name) {
            categories.push(name);
        }
    }
    categories.sort();
    let scanned = images.len() as i64 + path_list.len() as i64;
    let buckets = counts
        .into_iter()
        .map(|(label, count)| OrganizeBucket {
            dimension: DIM_SUBJECT.to_string(),
            label,
            count,
        })
        .collect();
    log::info!(
        target: "inspirex",
        "ai_tag_done run_id={} scanned={} recognized={} ai_used={} categories={}",
        run_id,
        scanned,
        recognized,
        ai_used,
        categories.join(",")
    );
    if ai_used == 0 {
        return Err("没有看成图。请确认素材是图片，且图片识别模型可以看图。".into());
    }
    Ok(OrganizeResult {
        run_id,
        scanned,
        tagged: recognized,
        buckets,
        ai_used,
        categories,
    })
}

fn bucket_list(counts: BTreeMap<(String, String), i64>) -> Vec<OrganizeBucket> {
    let order = [
        DIM_SUBJECT,
        DIM_SOURCE,
        DIM_MEDIA,
        DIM_FORMAT,
        DIM_ASPECT,
        DIM_FORM,
        DIM_PALETTE,
    ];
    let mut buckets: Vec<OrganizeBucket> = counts
        .into_iter()
        .map(|((dimension, label), count)| OrganizeBucket {
            dimension,
            label,
            count,
        })
        .collect();
    buckets.sort_by(|a, b| {
        let ia = order.iter().position(|d| *d == a.dimension).unwrap_or(9);
        let ib = order.iter().position(|d| *d == b.dimension).unwrap_or(9);
        ia.cmp(&ib)
            .then(b.count.cmp(&a.count))
            .then(a.label.cmp(&b.label))
    });
    buckets
}

fn subject_probes(state: &AppState) -> Vec<(&'static str, Vec<f32>)> {
    if state.clip.model_name() == MOCK_MODEL {
        return Vec::new();
    }
    let mut out = Vec::new();
    for (label, prompt, _) in SUBJECTS {
        match state.clip.embed_text(prompt) {
            Ok(emb) => out.push((*label, emb.vector)),
            Err(err) => {
                log::warn!(
                    target: "inspirex",
                    "organize_subject_prompt_fail label={} err={}",
                    label,
                    err
                );
            }
        }
    }
    out
}

fn clip_subject(
    state: &AppState,
    conn: &rusqlite::Connection,
    asset: &Asset,
    probes: &[(&'static str, Vec<f32>)],
) -> Option<&'static str> {
    if probes.is_empty() || state.clip.model_name() == MOCK_MODEL {
        return None;
    }
    let vector = match db::get_embedding(conn, &asset.id).ok().flatten() {
        Some((model, vector)) if model != MOCK_MODEL && !vector.is_empty() => vector,
        _ => {
            let abs = match asset.thumb_path.as_deref().filter(|s| !s.is_empty()) {
                Some(tp) if tp.starts_with('/') => PathBuf::from(tp),
                Some(tp) if state.library_path.join(tp).exists() => state.library_path.join(tp),
                _ => {
                    let stored = state.library_path.join(&asset.stored_path);
                    match crate::thumb::ensure_image_thumb(&stored, &state.thumb_root(), 240) {
                        Ok(thumb) => thumb,
                        Err(err) => {
                            log::info!(
                                target: "inspirex",
                                "organize_subject_skip asset_id={} err={}",
                                asset.id,
                                err
                            );
                            return None;
                        }
                    }
                }
            };
            match state.clip.embed_image(&abs) {
                Ok(emb) => emb.vector,
                Err(err) => {
                    log::info!(
                        target: "inspirex",
                        "organize_subject_skip asset_id={} err={}",
                        asset.id,
                        err
                    );
                    return None;
                }
            }
        }
    };
    let mut best: Option<(&'static str, f32)> = None;
    for (label, probe) in probes {
        let score = cosine_similarity(&vector, probe);
        if best.map(|(_, s)| score > s).unwrap_or(true) {
            best = Some((*label, score));
        }
    }
    best.filter(|(_, score)| *score >= SUBJECT_MIN_SCORE)
        .map(|(label, _)| label)
}

fn subject_from_text(filename: &str, notes: Option<&str>) -> &'static str {
    let raw = match notes {
        Some(notes) if !notes.trim().is_empty() => format!("{filename} {notes}"),
        _ => filename.to_string(),
    };
    let blob = decode_percent(&raw);
    for (label, _, words) in SUBJECTS {
        if words.iter().any(|word| contains_keyword(&blob, word)) {
            return label;
        }
    }
    "未识别"
}

fn decode_percent(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn contains_keyword(text: &str, word: &str) -> bool {
    let text = text.to_lowercase();
    let word = word.to_lowercase();
    if word.chars().any(|c| !c.is_ascii_alphanumeric()) {
        return text.contains(&word);
    }
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|token| token == word)
}

fn source_label(kind: &str) -> &'static str {
    match kind {
        "ai" => "AI创作",
        "collect" => "收藏",
        "plugin" | "plugin_watch" | "web" | "rss" | "html_page" | "url_list" => "订阅",
        _ => "本地",
    }
}

fn media_type_label(
    filename: &str,
    format: &'static str,
    width: Option<i64>,
    height: Option<i64>,
) -> &'static str {
    let name = filename.to_lowercase();
    let video = format == "视频";
    if video
        && name_has_any(
            &name,
            &["录屏", "screen recording", "screencast", "screen-recording"],
        )
    {
        return "录屏";
    }
    if video
        && name_has_any(
            &name,
            &["慢动作", "slowmo", "slo-mo", "slomo", "slow-motion"],
        )
    {
        return "慢动作";
    }
    if video {
        return "视频";
    }
    if format == "GIF" {
        return "动图";
    }
    if ext_of(filename) == "livp" || name_has_any(&name, &["实况", "live photo", "livephoto"]) {
        return "实况照片";
    }
    if name_has_any(
        &name,
        &[
            "screenshot",
            "screen shot",
            "screen-shot",
            "截屏",
            "截图",
            "snip",
        ],
    ) || (matches!(format, "PNG" | "WebP") && is_screen_px(width, height))
    {
        return "截屏";
    }
    if name_has_any(&name, &["自拍", "selfie"]) {
        return "自拍";
    }
    if name_has_any(&name, &["人像", "portrait"]) {
        return "人像";
    }
    if name_has_any(&name, &["长曝光", "long exposure", "longexposure"]) {
        return "长曝光";
    }
    if name_has_any(&name, &["全景", "pano", "panorama"])
        || matches!((width, height), (Some(w), Some(h)) if aspect_label(w, h) == Some("超宽"))
    {
        return "全景照片";
    }
    if name_has_any(&name, &["连拍", "burst"]) {
        return "连拍快照";
    }
    "照片"
}

fn ext_of(filename: &str) -> String {
    std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn format_label(filename: &str, mime: Option<&str>) -> &'static str {
    let mime = mime.unwrap_or("").to_ascii_lowercase();
    let ext = ext_of(filename);
    if mime.starts_with("video/")
        || matches!(ext.as_str(), "mp4" | "mov" | "m4v" | "webm" | "mkv" | "avi")
    {
        return "视频";
    }
    if mime.contains("jpeg") || ext == "jpg" || ext == "jpeg" {
        return "JPEG";
    }
    if mime.contains("png") || ext == "png" {
        return "PNG";
    }
    if mime.contains("webp") || ext == "webp" {
        return "WebP";
    }
    if mime.contains("gif") || ext == "gif" {
        return "GIF";
    }
    if mime.contains("svg") || ext == "svg" {
        return "SVG";
    }
    if mime.contains("heic") || mime.contains("heif") || ext == "heic" || ext == "heif" {
        return "HEIC";
    }
    if mime.contains("avif") || ext == "avif" {
        return "AVIF";
    }
    if mime.contains("bmp") || ext == "bmp" {
        return "BMP";
    }
    if mime.contains("tiff") || ext == "tif" || ext == "tiff" {
        return "TIFF";
    }
    "其他"
}

fn aspect_label(w: i64, h: i64) -> Option<&'static str> {
    if w <= 0 || h <= 0 {
        return None;
    }
    let ratio = w as f64 / h as f64;
    if (ratio - 1.0).abs() <= 0.08 {
        return Some("方图");
    }
    if ratio >= 2.2 {
        return Some("超宽");
    }
    if ratio <= 1.0 / 2.2 {
        return Some("长图");
    }
    if ratio > 1.0 {
        return Some("横图");
    }
    Some("竖图")
}

fn form_label(
    filename: &str,
    format: &'static str,
    width: Option<i64>,
    height: Option<i64>,
) -> &'static str {
    if format == "视频" {
        return "视频";
    }
    if format == "GIF" {
        return "动图";
    }
    if format == "SVG" {
        return "矢量";
    }
    let name = filename.to_lowercase();
    if name_has_any(
        &name,
        &[
            "screenshot",
            "screen shot",
            "screen-shot",
            "截屏",
            "截图",
            "snip",
        ],
    ) {
        return "截图";
    }
    let square = match (width, height) {
        (Some(w), Some(h)) => aspect_label(w, h) == Some("方图"),
        _ => false,
    };
    let max_side = match (width, height) {
        (Some(w), Some(h)) => w.max(h),
        _ => 0,
    };
    if name_has_any(&name, &["icon", "logo", "favicon", "图标"])
        || (square && max_side > 0 && max_side <= 256)
    {
        return "图标";
    }
    if matches!(format, "PNG" | "WebP") && is_screen_px(width, height) {
        return "截图";
    }
    if matches!(format, "JPEG" | "HEIC") {
        return "照片";
    }
    if matches!(format, "PNG" | "WebP") {
        return "设计图";
    }
    "其他"
}

fn name_has_any(name: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| name.contains(n))
}

fn is_screen_px(width: Option<i64>, height: Option<i64>) -> bool {
    let (Some(w), Some(h)) = (width, height) else {
        return false;
    };
    SCREEN_PX
        .iter()
        .any(|(a, b)| (w == *a && h == *b) || (w == *b && h == *a))
}

fn palette_label(hex: &str) -> Option<&'static str> {
    let (r, g, b) = parse_hex_color(hex)?;
    let rf = r as f32 / 255.0;
    let gf = g as f32 / 255.0;
    let bf = b as f32 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) / 2.0;
    let d = max - min;
    if d < 1e-4 || l < 0.08 || l > 0.94 {
        return Some("中性");
    }
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    if s < 0.15 {
        return Some("中性");
    }
    let mut h = if (max - rf).abs() < f32::EPSILON {
        (gf - bf) / d
    } else if (max - gf).abs() < f32::EPSILON {
        (bf - rf) / d + 2.0
    } else {
        (rf - gf) / d + 4.0
    };
    if h < 0.0 {
        h += 6.0;
    }
    let hue = h * 60.0;
    Some(if hue < 80.0 || hue >= 330.0 {
        "暖色"
    } else if hue < 165.0 {
        "绿色"
    } else {
        "冷色"
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::library::AppState;

    fn labels(
        filename: &str,
        mime: Option<&str>,
        w: Option<i64>,
        h: Option<i64>,
        color: Option<&str>,
    ) -> Vec<String> {
        classify(filename, mime, w, h, color, "local", None)
            .into_iter()
            .map(|(d, l)| format!("{d}/{l}"))
            .collect()
    }

    #[test]
    fn jpeg_landscape_is_photo_warm() {
        let got = labels(
            "trip.jpg",
            Some("image/jpeg"),
            Some(1600),
            Some(900),
            Some("#C85028"),
        );
        assert!(got.iter().any(|t| t == "格式/JPEG"));
        assert!(got.iter().any(|t| t == "画幅/横图"));
        assert!(got.iter().any(|t| t == "形态/照片"));
        assert!(got.iter().any(|t| t == "色系/暖色"));
        assert!(got.iter().any(|t| t == "来源/本地"));
        assert!(got.iter().any(|t| t == "媒体类型/照片"));
        assert!(got.iter().any(|t| t == "主体/未识别"));
    }

    #[test]
    fn subject_source_and_media_type() {
        let car = classify(
            "front.jpg",
            Some("image/jpeg"),
            Some(1600),
            Some(900),
            None,
            "ai",
            Some("a red sports car"),
        );
        let car: Vec<_> = car.into_iter().map(|(d, l)| format!("{d}/{l}")).collect();
        assert!(car.iter().any(|t| t == "主体/汽车"));
        let board = classify(
            "pin.jpg",
            Some("image/jpeg"),
            Some(800),
            Some(1200),
            None,
            "plugin",
            Some("https://www.pinterest.com/board/%E8%B7%91%E8%BB%8A/ 概念车"),
        );
        assert!(board.iter().any(|(_, l)| *l == "汽车"));
        assert!(board.iter().any(|(_, l)| *l == "订阅"));
        assert!(car.iter().any(|t| t == "来源/AI创作"));
        let wide = labels("pano.jpg", Some("image/jpeg"), Some(4000), Some(1000), None);
        assert!(wide.iter().any(|t| t == "媒体类型/全景照片"));
        let rec = labels("录屏.mp4", Some("video/mp4"), None, None, None);
        assert!(rec.iter().any(|t| t == "媒体类型/录屏"));
        let gif = labels("loop.gif", Some("image/gif"), Some(200), Some(200), None);
        assert!(gif.iter().any(|t| t == "媒体类型/动图"));
        let collect = classify(
            "clip.mov",
            Some("video/quicktime"),
            None,
            None,
            None,
            "collect",
            None,
        );
        assert!(collect.iter().any(|(_, l)| *l == "收藏"));
        assert!(collect.iter().any(|(_, l)| *l == "视频"));
    }

    #[test]
    fn screenshot_name_and_square_icon() {
        let shot = labels(
            "Screenshot 2024.png",
            Some("image/png"),
            Some(800),
            Some(600),
            None,
        );
        assert!(shot.iter().any(|t| t == "形态/截图"));
        let icon = labels("app.png", Some("image/png"), Some(128), Some(128), None);
        assert!(icon.iter().any(|t| t == "形态/图标"));
        assert!(icon.iter().any(|t| t == "画幅/方图"));
    }

    #[test]
    fn gif_svg_portrait_and_neutral() {
        let gif = labels(
            "loop.gif",
            Some("image/gif"),
            Some(400),
            Some(400),
            Some("#888888"),
        );
        assert!(gif.iter().any(|t| t == "格式/GIF"));
        assert!(gif.iter().any(|t| t == "形态/动图"));
        assert!(gif.iter().any(|t| t == "色系/中性"));
        let svg = labels("mark.svg", Some("image/svg+xml"), None, None, None);
        assert!(svg.iter().any(|t| t == "形态/矢量"));
        let tall = labels(
            "poster.heic",
            Some("image/heic"),
            Some(1080),
            Some(1920),
            Some("#2244AA"),
        );
        assert!(tall.iter().any(|t| t == "画幅/竖图"));
        assert!(tall.iter().any(|t| t == "形态/照片"));
        assert!(tall.iter().any(|t| t == "色系/冷色"));
    }

    #[test]
    fn png_screen_pixels_are_screenshot_not_icon() {
        let got = labels(
            "frame.png",
            Some("image/png"),
            Some(1920),
            Some(1080),
            Some("#3CB44B"),
        );
        assert!(got.iter().any(|t| t == "形态/截图"));
        assert!(got.iter().any(|t| t == "色系/绿色"));
    }

    #[test]
    fn organize_keeps_manual_tags_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let conn = state.open_db().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        db::insert_asset(
            &conn,
            "a1",
            "截图 2024.png",
            None,
            "files/a1.png",
            Some("image/png"),
            Some(10),
            "hash1",
            None,
            None,
            None,
            "local",
            None,
            &now,
        )
        .unwrap();
        db::update_asset_pipeline(
            &conn,
            "a1",
            None,
            Some(1920),
            Some(1080),
            Some("#3366CC"),
            None,
            "ready",
            &now,
        )
        .unwrap();
        db::set_asset_tags(&conn, "a1", &["手工".into()]).unwrap();
        drop(conn);

        let first = organize_library(&state, None).unwrap();
        assert_eq!(first.scanned, 1);
        assert_eq!(first.tagged, 1);
        let conn = state.open_db().unwrap();
        let tags = db::list_assets(&conn, None, 10).unwrap()[0].tags.clone();
        assert!(tags.iter().any(|t| t == "手工"));
        assert!(tags.iter().any(|t| t == "整理/格式/PNG"));
        assert!(tags.iter().any(|t| t == "整理/画幅/横图"));
        assert!(tags.iter().any(|t| t == "整理/形态/截图"));
        assert!(tags.iter().any(|t| t == "整理/色系/冷色"));
        assert!(tags.iter().any(|t| t == "整理/来源/本地"));
        assert!(tags.iter().any(|t| t == "整理/媒体类型/截屏"));
        assert!(tags.iter().any(|t| t == "整理/主体/未识别"));
        drop(conn);

        organize_library(&state, None).unwrap();
        let tags = db::list_assets(&state.open_db().unwrap(), None, 10).unwrap()[0]
            .tags
            .clone();
        assert_eq!(tags.iter().filter(|t| *t == "手工").count(), 1);
        assert_eq!(tags.iter().filter(|t| t.starts_with("整理/")).count(), 7);
    }

    #[test]
    fn organize_library_limits_to_given_ids() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let conn = state.open_db().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        for (id, name) in [("a1", "one.png"), ("a2", "two.png")] {
            db::insert_asset(
                &conn,
                id,
                name,
                None,
                &format!("files/{id}.png"),
                Some("image/png"),
                Some(10),
                &format!("hash-{id}"),
                None,
                None,
                None,
                "local",
                None,
                &now,
            )
            .unwrap();
        }
        drop(conn);

        let result = organize_library(&state, Some(&["a1".into()])).unwrap();
        assert_eq!(result.scanned, 1);
        let assets = db::list_assets(&state.open_db().unwrap(), None, 10).unwrap();
        let a1 = assets.iter().find(|asset| asset.id == "a1").unwrap();
        let a2 = assets.iter().find(|asset| asset.id == "a2").unwrap();
        assert!(a1.tags.iter().any(|tag| tag.starts_with("整理/")));
        assert!(!a2.tags.iter().any(|tag| tag.starts_with("整理/")));
        let err = organize_library(&state, Some(&[])).unwrap_err();
        assert!(err.contains("没有可整理"), "{err}");
    }

    #[test]
    fn ai_content_tags_replace_previous_round_and_survive_rules() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let conn = state.open_db().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        db::insert_asset(
            &conn,
            "a1",
            "car.jpg",
            None,
            "files/a1.jpg",
            Some("image/jpeg"),
            Some(10),
            "hash1",
            None,
            None,
            None,
            "local",
            None,
            &now,
        )
        .unwrap();
        db::set_asset_tags(&conn, "a1", &["手工".into(), "整理/主体/未识别".into()]).unwrap();
        db::apply_ai_content_tags(&conn, "a1", &["跑车".into(), "汽车".into()]).unwrap();
        db::apply_ai_content_tags(&conn, "a1", &["汽车".into()]).unwrap();
        let tags = db::list_assets(&conn, None, 10).unwrap()[0].tags.clone();
        assert!(tags.iter().any(|t| t == "手工"));
        assert!(tags.iter().any(|t| t == "汽车"));
        assert!(tags.iter().any(|t| t == "整理/AI标/汽车"));
        assert!(!tags.iter().any(|t| t == "跑车"));
        assert!(tags.iter().any(|t| t == "整理/主体/未识别"));
        drop(conn);

        organize_library(&state, None).unwrap();
        let tags = db::list_assets(&state.open_db().unwrap(), None, 10).unwrap()[0]
            .tags
            .clone();
        assert!(tags.iter().any(|t| t == "手工"));
        assert!(tags.iter().any(|t| t == "汽车"));
        assert!(tags.iter().any(|t| t == "整理/AI标/汽车"));
        assert_eq!(tags.iter().filter(|t| *t == "汽车").count(), 1);
    }

    #[test]
    fn subject_labels_land_in_folders() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let conn = state.open_db().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let car = Folder {
            id: "f-car".into(),
            name: "汽车".into(),
            parent_id: None,
            created_at: now.clone(),
            item_count: 0,
        };
        db::insert_folder(&conn, &car).unwrap();
        for (id, name, tag) in [
            ("a1", "car-a.jpg", "整理/主体/汽车"),
            ("a2", "car-b.jpg", "整理/主体/汽车"),
            ("a3", "unknown.jpg", "整理/主体/未识别"),
        ] {
            db::insert_asset(
                &conn,
                id,
                name,
                None,
                &format!("files/{id}.jpg"),
                Some("image/jpeg"),
                Some(10),
                &format!("hash-{id}"),
                None,
                None,
                None,
                "local",
                None,
                &now,
            )
            .unwrap();
            db::set_asset_tags(&conn, id, &[tag.into()]).unwrap();
        }
        drop(conn);

        let linked = sync_subject_folders(&state, &[]).unwrap();
        assert_eq!(linked, 3);
        let folders = db::list_folders(&state.open_db().unwrap()).unwrap();
        let car = folders.iter().find(|f| f.name == "汽车").unwrap();
        let unknown = folders.iter().find(|f| f.name == "未识别").unwrap();
        assert_eq!(car.item_count, 2);
        assert_eq!(unknown.item_count, 1);
        let categorized = db::categorized_asset_ids(&state.open_db().unwrap()).unwrap();
        assert!(categorized.iter().any(|id| id == "a1"));
        assert!(!categorized.iter().any(|id| id == "a3"));
        assert_eq!(sync_subject_folders(&state, &[]).unwrap(), 0);

        db::delete_folder(&state.open_db().unwrap(), &unknown.id).unwrap();
        assert_eq!(sync_subject_folders(&state, &["未识别".into()]).unwrap(), 0);
        let names: Vec<_> = db::list_folders(&state.open_db().unwrap())
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect();
        assert!(!names.iter().any(|name| name == "未识别"));
        assert!(names.iter().any(|name| name == "汽车"));
    }

    #[test]
    fn organize_subjects_ai_needs_text_model() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let err = organize_subjects_ai(&state, None, None, &[], &[]).unwrap_err();
        assert!(err.contains("图片识别"), "{err}");
    }

    #[test]
    fn organize_subjects_ai_rejects_empty_selection() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let err = organize_subjects_ai(&state, Some(&[]), None, &[], &[]).unwrap_err();
        assert!(err.contains("没有可打标"), "{err}");
    }

    #[test]
    fn content_labels_become_folders() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let conn = state.open_db().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        db::insert_asset(
            &conn,
            "a1",
            "car.jpg",
            None,
            "files/a1.jpg",
            Some("image/jpeg"),
            Some(10),
            "hash-a1",
            None,
            None,
            None,
            "local",
            None,
            &now,
        )
        .unwrap();
        db::apply_ai_content_tags(&conn, "a1", &["跑车".into(), "汽车".into()]).unwrap();
        let mut groups = BTreeMap::new();
        groups.insert("跑车".into(), vec!["a1".into()]);
        groups.insert("汽车".into(), vec!["a1".into()]);
        groups.insert("隐藏".into(), vec!["a1".into()]);
        let names = link_label_folders(&conn, groups, &["隐藏".into()], "asset").unwrap();
        assert_eq!(names, vec!["汽车".to_string(), "跑车".to_string()]);
        let members = db::categorized_asset_ids(&conn).unwrap();
        assert_eq!(members, vec!["a1".to_string()]);
        let again = link_label_folders(
            &conn,
            BTreeMap::from([("跑车".into(), vec!["a1".into()])]),
            &[],
            "asset",
        )
        .unwrap();
        let mut linked = BTreeMap::new();
        linked.insert("风景".into(), vec!["/tmp/view.jpg".into()]);
        link_label_folders(&conn, linked, &[], "path").unwrap();
        let folders = db::list_folders(&conn).unwrap();
        let scene = folders.iter().find(|f| f.name == "风景").unwrap();
        let items = db::list_folder_items(&conn, &scene.id).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "path");
        assert!(db::categorized_paths(&conn).unwrap().iter().any(|p| p == "/tmp/view.jpg"));
        assert_eq!(again, vec!["跑车".to_string()]);
        assert_eq!(db::list_folders(&conn).unwrap().len(), 3);
    }
}
