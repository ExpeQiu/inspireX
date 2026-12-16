//! 参考图 → 文生图提示词（Mock First；有 Key 时走 MiniMax / OpenAI 兼容视觉）。

use crate::aisettings::effective_of;
use crate::library::AppState;
use crate::models::MinedPrompt;
use base64::Engine;
use image::GenericImageView;
use sha2::{Digest, Sha256};
use std::io::Cursor;
use std::path::Path;
use std::time::Duration;

const HTTP_TIMEOUT_SECS: u64 = 90;
const MINE_PROMPT: &str = "你是文生图提示词挖掘器。根据图片写出可直接用于文生图的中文结果。\
只输出 JSON，不要解释：{\"name\":\"不超过12字的短名称\",\"body\":\"含主体、构图、光线、风格、色彩的提示词\"}";

/// 已有分类。`parent` 是上一级分类名，没有上级则为空。
#[derive(Clone, Debug)]
pub struct TagNode {
    pub name: String,
    pub parent: Option<String>,
}

const TAG_RULES: &str = "你在给个人素材库做分类。只看画面里的主体内容，不要解释。\
只输出 JSON：{\"tags\":[\"最多6个标签\"]}。\
每个标签 1 到 8 个字，不要空格，不要写斜杠。\
不要写格式、画幅、颜色风格、拍摄手法。看不清主体就返回 {\"tags\":[]}。";

pub fn mine_from_image(state: &AppState, path: String) -> Result<MinedPrompt, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("请先选择参考图".into());
    }
    let p = Path::new(path);
    if !p.is_file() {
        return Err(format!("找不到图片: {path}"));
    }
    let ep = state.ai_vision();
    let provider = effective_of(&ep.provider, &ep.api_key);
    log::info!(
        target: "inspirex",
        "prompt_mine_start provider={} path={}",
        provider,
        p.display()
    );
    let mined = match provider.as_str() {
        "mock" => mock_mine(p)?,
        "minimax" => vision_chat(state, p, true)?,
        _ => vision_chat(state, p, false)?,
    };
    log::info!(
        target: "inspirex",
        "prompt_mine_ok provider={} name_len={} body_len={}",
        mined.provider,
        mined.name.len(),
        mined.body.len()
    );
    Ok(mined)
}

fn mock_mine(path: &Path) -> Result<MinedPrompt, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读图失败: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let digest = hasher.finalize();
    let (tone, light, style) = mock_vocab(&digest, path);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "参考图".into());
    let name: String = if stem.chars().count() <= 12 {
        stem
    } else {
        stem.chars().take(12).collect()
    };
    let body = format!("{tone}，{light}，{style}，主体清晰，适合文生图（mock 挖掘）");
    Ok(MinedPrompt {
        name,
        body,
        provider: "mock".into(),
    })
}

fn mock_vocab(digest: &[u8], path: &Path) -> (&'static str, &'static str, &'static str) {
    let tones = [
        "暖色静物",
        "冷调空间",
        "高饱和产品",
        "低饱和纪实",
        "金色黄昏",
    ];
    let lights = ["侧光", "逆光轮廓", "柔和漫射", "硬光阴影", "窗边自然光"];
    let styles = ["胶片质感", "电影构图", "极简商业", "手作质地", "建筑几何"];
    if let Ok(img) = image::open(path) {
        let (w, h) = img.dimensions();
        let step_x = (w / 8).max(1);
        let step_y = (h / 8).max(1);
        let mut r = 0u64;
        let mut g = 0u64;
        let mut b = 0u64;
        let mut n = 0u64;
        for y in (0..h).step_by(step_y as usize) {
            for x in (0..w).step_by(step_x as usize) {
                let px = img.get_pixel(x, y).0;
                r += px[0] as u64;
                g += px[1] as u64;
                b += px[2] as u64;
                n += 1;
            }
        }
        if n > 0 {
            let avg_r = (r / n) as usize;
            let avg_g = (g / n) as usize;
            let avg_b = (b / n) as usize;
            let tone = if avg_r > avg_b + 20 {
                "暖色静物"
            } else if avg_b > avg_r + 20 {
                "冷调空间"
            } else {
                tones[avg_g % tones.len()]
            };
            let light = lights[(avg_r / 32) % lights.len()];
            let style = styles[(avg_b / 32) % styles.len()];
            return (tone, light, style);
        }
    }
    (
        tones[digest[0] as usize % tones.len()],
        lights[digest[1] as usize % lights.len()],
        styles[digest[2] as usize % styles.len()],
    )
}

/// 看图写出主体分类。优先沿用 `catalog` 里的现有分级，覆盖不了才保留新标签。
pub fn tag_image_subjects(
    state: &AppState,
    path: &Path,
    catalog: &[TagNode],
) -> Result<Option<Vec<String>>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let ep = state.ai_vision();
    let provider = effective_of(&ep.provider, &ep.api_key);
    if provider == "mock" {
        log::info!(
            target: "inspirex",
            "ai_tag_skip reason=mock path={}",
            path.display()
        );
        return Ok(None);
    }
    let text = vision_text(state, path, &tag_prompt(catalog), provider == "minimax", 0.1)?;
    let tags = align_content_tags(&parse_content_tags(&text), catalog);
    log::info!(
        target: "inspirex",
        "ai_tag_vision provider={} tags={} path={}",
        provider,
        tags.join(","),
        path.display()
    );
    Ok(Some(tags))
}

pub fn parse_content_tags(text: &str) -> Vec<String> {
    let json_slice = text.find('{').and_then(|i| {
        text.rfind('}')
            .map(|j| if j >= i { &text[i..=j] } else { text })
    });
    let Some(raw) = json_slice else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let Some(arr) = v.get("tags").and_then(|x| x.as_array()) else {
        return Vec::new();
    };
    let mut tags = Vec::new();
    for item in arr {
        let Some(label) = item.as_str().map(str::trim) else {
            continue;
        };
        if !content_tag_ok(label) || tags.iter().any(|t: &String| t == label) {
            continue;
        }
        tags.push(label.to_string());
        if tags.len() == 6 {
            break;
        }
    }
    tags
}

pub fn tag_prompt(catalog: &[TagNode]) -> String {
    let lines = catalog_lines(catalog);
    if lines.is_empty() {
        return format!(
            "{TAG_RULES}没有现有分类。按画面主体新建 2 到 6 个具体分类，例如人、汽车、跑车、猫、建筑、食物。"
        );
    }
    format!(
        "{TAG_RULES}现有分类分级如下，能对上的必须用原名，不要换说法：\n{}\n\
优先从上面选择能覆盖画面主体的分类，可以多选。选了下级时，把它的上级也写进 tags。\
只有现有分类都覆盖不了的主体，才新写分类。新分类不要和已有分类重复，也不要只是换个说法。",
        lines.join("\n")
    )
}

fn catalog_lines(catalog: &[TagNode]) -> Vec<String> {
    let mut children: std::collections::BTreeMap<&str, Vec<&str>> = std::collections::BTreeMap::new();
    let mut roots = Vec::new();
    for node in catalog {
        let name = node.name.trim();
        if !content_tag_ok(name) {
            continue;
        }
        let parent = node
            .parent
            .as_deref()
            .map(str::trim)
            .filter(|parent| content_tag_ok(parent) && *parent != name);
        if let Some(parent) = parent {
            children.entry(parent).or_default().push(name);
        } else {
            roots.push(name);
        }
    }
    roots.sort_by(|a, b| a.cmp(b));
    roots.dedup();
    let mut lines = Vec::new();
    for root in roots {
        push_catalog_line(root, 0, &mut children, &mut lines);
    }
    lines
}

fn push_catalog_line<'a>(
    name: &'a str,
    depth: usize,
    children: &mut std::collections::BTreeMap<&'a str, Vec<&'a str>>,
    lines: &mut Vec<String>,
) {
    if depth > 2 {
        return;
    }
    let indent = "  ".repeat(depth);
    lines.push(format!("{indent}- {name}"));
    let mut kids = children.remove(name).unwrap_or_default();
    kids.sort_by(|a, b| a.cmp(b));
    kids.dedup();
    for kid in kids {
        push_catalog_line(kid, depth + 1, children, lines);
    }
}

/// 已有分类用原名，并补上上级。现有分级覆盖不了的标签保留为新分类。
pub fn align_content_tags(raw: &[String], catalog: &[TagNode]) -> Vec<String> {
    let mut parents: std::collections::BTreeMap<String, Option<String>> = std::collections::BTreeMap::new();
    for node in catalog {
        let name = node.name.trim();
        if !content_tag_ok(name) {
            continue;
        }
        let parent = node
            .parent
            .as_deref()
            .map(str::trim)
            .filter(|parent| content_tag_ok(parent) && *parent != name)
            .map(str::to_string);
        parents.insert(name.to_string(), parent);
    }
    let mut tags = Vec::new();
    for label in raw {
        let trimmed = label.trim();
        let compact: String = trimmed.chars().filter(|ch| !ch.is_whitespace()).collect();
        let known = parents
            .keys()
            .find(|name| name.as_str() == trimmed || name.as_str() == compact)
            .cloned();
        if let Some(name) = known {
            push_with_ancestors(&name, &parents, &mut tags);
        } else if content_tag_ok(trimmed) {
            push_tag(trimmed, &mut tags);
        } else if content_tag_ok(&compact) {
            push_tag(&compact, &mut tags);
        }
    }
    tags
}

fn push_with_ancestors(
    name: &str,
    parents: &std::collections::BTreeMap<String, Option<String>>,
    tags: &mut Vec<String>,
) {
    let mut chain = Vec::new();
    let mut cursor = Some(name.to_string());
    let mut guard = std::collections::BTreeSet::new();
    while let Some(current) = cursor {
        if !guard.insert(current.clone()) || chain.len() == 3 {
            break;
        }
        chain.push(current.clone());
        cursor = parents.get(&current).and_then(|parent| parent.clone());
    }
    for label in chain.iter().rev() {
        push_tag(label, tags);
    }
}

fn push_tag(label: &str, tags: &mut Vec<String>) {
    if tags.len() == 6 || !content_tag_ok(label) || tags.iter().any(|tag| tag == label) {
        return;
    }
    tags.push(label.to_string());
}

fn content_tag_ok(label: &str) -> bool {
    let n = label.chars().count();
    if !(1..=8).contains(&n) || label.contains('/') || label.contains(' ') {
        return false;
    }
    !matches!(label, "未识别" | "未知" | "没有" | "无" | "其他" | "其它")
}

fn vision_chat(state: &AppState, path: &Path, minimax: bool) -> Result<MinedPrompt, String> {
    let text = vision_text(state, path, MINE_PROMPT, minimax, 0.3)?;
    let mut mined = parse_mined(&text);
    mined.provider = if minimax {
        "minimax".into()
    } else {
        "openai_compat".into()
    };
    Ok(mined)
}

fn vision_text(
    state: &AppState,
    path: &Path,
    prompt: &str,
    minimax: bool,
    temperature: f32,
) -> Result<String, String> {
    let ep = state.ai_vision();
    let data_url = image_data_url(path)?;
    let model = caption_model(&ep.model, minimax);
    let url = chat_endpoint(&ep.base_url, minimax);
    let body = serde_json::json!({
        "model": model,
        "temperature": temperature,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": data_url}},
                {"type": "text", "text": prompt}
            ]
        }]
    });
    log::info!(
        target: "inspirex",
        "prompt_mine_req model={} url={}",
        model,
        url
    );
    let resp = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .build()
        .post(&url)
        .set("Authorization", &format!("Bearer {}", ep.api_key.trim()))
        .set("Content-Type", "application/json")
        .send_json(body)
        .map_err(|e| format!("挖掘请求失败: {e}"))?;
    let json: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("挖掘响应不是 JSON: {e}"))?;
    if let Some(code) = json
        .pointer("/base_resp/status_code")
        .and_then(|v| v.as_i64())
    {
        if code != 0 {
            let msg = json
                .pointer("/base_resp/status_msg")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            return Err(format!("挖掘失败 {code}: {msg}"));
        }
    }
    extract_chat_text(&json).ok_or_else(|| format!("视觉模型未返回文本: {json}"))
}

fn caption_model(configured: &str, minimax: bool) -> String {
    let configured = configured.trim();
    if !configured.is_empty() {
        return configured.to_string();
    }
    let from_env = std::env::var("IMAGE_CAPTION_MODEL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    from_env.unwrap_or_else(|| {
        if minimax {
            "MiniMax-M3".into()
        } else {
            "gpt-4o-mini".into()
        }
    })
}

fn chat_endpoint(base: &str, minimax: bool) -> String {
    let base = base.trim().trim_end_matches('/');
    let base = if base.is_empty() {
        if minimax {
            "https://api.minimaxi.com"
        } else {
            "https://api.openai.com"
        }
    } else {
        base
    };
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

fn image_data_url(path: &Path) -> Result<String, String> {
    let img = image::open(path).map_err(|e| format!("解码图片失败: {e}"))?;
    let img = img.thumbnail(768, 768);
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Jpeg)
        .map_err(|e| format!("压缩参考图失败: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Ok(format!("data:image/jpeg;base64,{b64}"))
}

fn extract_chat_text(json: &serde_json::Value) -> Option<String> {
    if let Some(s) = json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
    {
        return Some(s.trim().to_string());
    }
    if let Some(arr) = json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_array())
    {
        let text = arr
            .iter()
            .filter_map(|p| {
                p.get("text")
                    .and_then(|t| t.as_str())
                    .or_else(|| p.get("content").and_then(|t| t.as_str()))
            })
            .collect::<Vec<_>>()
            .join("");
        if !text.trim().is_empty() {
            return Some(text.trim().to_string());
        }
    }
    json.get("reply")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
}

fn parse_mined(text: &str) -> MinedPrompt {
    let json_slice = text.find('{').and_then(|i| {
        text.rfind('}')
            .map(|j| if j >= i { &text[i..=j] } else { text })
    });
    if let Some(raw) = json_slice {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
            let name = v
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let body = v
                .get("body")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if !body.is_empty() {
                return MinedPrompt {
                    name: if name.is_empty() {
                        body.chars().take(12).collect()
                    } else {
                        name.chars().take(12).collect()
                    },
                    body,
                    provider: String::new(),
                };
            }
        }
    }
    let body = text.trim().to_string();
    MinedPrompt {
        name: body.chars().take(12).collect(),
        body,
        provider: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::AppState;
    use image::{Rgb, RgbImage};
    use tempfile::tempdir;

    fn write_png(dir: &Path, name: &str, color: [u8; 3]) -> std::path::PathBuf {
        let mut img = RgbImage::new(32, 32);
        for p in img.pixels_mut() {
            *p = Rgb(color);
        }
        let path = dir.join(name);
        img.save(&path).unwrap();
        path
    }

    #[test]
    fn mock_mine_fills_name_and_body() {
        let dir = tempdir().unwrap();
        let png = write_png(dir.path(), "暖色陶罐.png", [200, 80, 40]);
        let state = AppState::for_test(dir.path().join("lib"));
        let mined = mine_from_image(&state, png.display().to_string()).unwrap();
        assert_eq!(mined.provider, "mock");
        assert!(!mined.name.is_empty());
        assert!(mined.body.contains("mock"));
        assert!(
            mined.body.contains("暖色") || mined.body.contains("冷调") || mined.body.contains("色")
        );
    }

    #[test]
    fn parse_content_tags_keeps_short_subjects() {
        let tags = parse_content_tags(
            "看图：{\"tags\":[\"跑车\",\"汽车\",\"人\",\"未识别\",\"横图 照片\",\"蓝色的超级跑车海报\",\"人/像\",\"汽车\"]} 完",
        );
        assert_eq!(
            tags,
            vec!["跑车".to_string(), "汽车".to_string(), "人".to_string()]
        );
        assert!(parse_content_tags("没有 json").is_empty());
        assert!(parse_content_tags("{\"tags\":[]}").is_empty());
    }

    #[test]
    fn align_content_tags_keeps_existing_branch_and_new_label() {
        let catalog = vec![
            TagNode {
                name: "汽车".into(),
                parent: None,
            },
            TagNode {
                name: "吉利银河L7".into(),
                parent: Some("汽车".into()),
            },
            TagNode {
                name: "未识别".into(),
                parent: None,
            },
        ];
        let tags = align_content_tags(
            &["吉利银河 L7".into(), "摩托车".into(), "未识别".into()],
            &catalog,
        );
        assert_eq!(tags, vec!["汽车".to_string(), "吉利银河L7".to_string(), "摩托车".to_string()]);
        let prompt = tag_prompt(&catalog);
        assert!(prompt.contains("吉利银河L7"), "{prompt}");
        assert!(prompt.contains("覆盖不了"), "{prompt}");
        assert!(!prompt.contains("未识别"), "{prompt}");
    }

    #[test]
    fn tag_image_skips_when_text_model_is_mock() {
        let dir = tempdir().unwrap();
        let png = write_png(dir.path(), "car.png", [20, 40, 80]);
        let state = AppState::for_test(dir.path().join("lib"));
        assert!(tag_image_subjects(&state, &png, &[]).unwrap().is_none());
    }

    #[test]
    fn mine_rejects_missing_file() {
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("lib"));
        let err =
            mine_from_image(&state, dir.path().join("nope.jpg").display().to_string()).unwrap_err();
        assert!(err.contains("找不到图片"), "{err}");
    }

    #[test]
    fn mine_rejects_empty_path() {
        let dir = tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("lib"));
        let err = mine_from_image(&state, "  ".into()).unwrap_err();
        assert!(err.contains("请先选择参考图"), "{err}");
    }
}
