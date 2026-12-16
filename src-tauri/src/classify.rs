//! 收藏 / AI创作 / 订阅各自一个目录。默认挂在 `/Volumes/Lexar/Inspirex`。

use serde::Serialize;
use std::path::{Path, PathBuf};

pub const DEFAULT_CLASSIFY_ROOT: &str = "/Volumes/Lexar/Inspirex";

pub const BUCKETS: &[(&str, &str)] = &[
    ("collect", "收藏"),
    ("ai", "AI创作"),
    ("subscribe", "订阅"),
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyFolder {
    pub name: String,
    pub path: String,
}

pub fn resolve_classify_root(library_path: &Path) -> PathBuf {
    if let Ok(raw) = std::env::var("INSPIREX_CLASSIFY_ROOT") {
        let raw = raw.trim();
        if !raw.is_empty() {
            return PathBuf::from(raw);
        }
    }
    // 单测不写用户的 Lexar 盘，分类目录跟在临时库旁边。
    #[cfg(test)]
    {
        return library_path.join("classify");
    }
    #[cfg(not(test))]
    {
        if Path::new("/Volumes/Lexar").exists() {
            return PathBuf::from(DEFAULT_CLASSIFY_ROOT);
        }
        library_path.join("classify")
    }
}

pub fn bucket_name(source_kind: &str) -> Option<&'static str> {
    match source_kind {
        "collect" => Some("收藏"),
        "ai" => Some("AI创作"),
        "web" | "plugin" | "plugin_watch" | "rss" | "html_page" | "url_list" => Some("订阅"),
        _ => None,
    }
}

pub fn bucket_dir(root: &Path, source_kind: &str) -> Option<PathBuf> {
    bucket_name(source_kind).map(|name| root.join(name))
}

pub fn ensure_buckets(root: &Path) -> Result<(), String> {
    for (_, name) in BUCKETS {
        std::fs::create_dir_all(root.join(name)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn list_folders(root: &Path) -> Vec<ClassifyFolder> {
    BUCKETS
        .iter()
        .map(|(_, name)| ClassifyFolder {
            name: (*name).to_string(),
            path: root.join(name).display().to_string(),
        })
        .collect()
}

pub fn is_classify_bucket(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    if !BUCKETS.iter().any(|(_, n)| *n == name) {
        return false;
    }
    let Some(parent) = path.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()) else {
        return false;
    };
    parent == "Inspirex" || parent == "classify" || parent == "classify-test"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_map_to_separate_folders() {
        assert_eq!(bucket_name("collect"), Some("收藏"));
        assert_eq!(bucket_name("ai"), Some("AI创作"));
        assert_eq!(bucket_name("web"), Some("订阅"));
        assert_eq!(bucket_name("plugin"), Some("订阅"));
        assert_eq!(bucket_name("local"), None);
        let root = Path::new("/Volumes/Lexar/Inspirex");
        assert_eq!(
            bucket_dir(root, "ai").unwrap(),
            PathBuf::from("/Volumes/Lexar/Inspirex/AI创作")
        );
        assert!(is_classify_bucket(Path::new("/Volumes/Lexar/Inspirex/收藏")));
        assert!(!is_classify_bucket(Path::new("/Volumes/Lexar/Inspirex/其他")));
    }
}
