//! 订阅 / AI 生图 / 收藏 / 云盘 / LIFE 的存档目录。
//! 已写入 `~/InspireX/archive-roots.json` 的路径优先；缺项才用分类根或环境变量。

use crate::classify::{bucket_name, ClassifyFolder};
use crate::cloud::DEFAULT_CLOUD_ROOT;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchivePaths {
    pub subscribe: PathBuf,
    pub ai: PathBuf,
    pub collect: PathBuf,
    pub cloud: PathBuf,
    pub life: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivePathsView {
    pub thumb: String,
    pub subscribe: String,
    pub ai: String,
    pub collect: String,
    pub cloud: String,
    pub life: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivePathsPatch {
    pub thumb: String,
    pub subscribe: String,
    pub ai: String,
    pub collect: String,
    pub cloud: String,
    pub life: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ArchiveFile {
    #[serde(default)]
    subscribe: String,
    #[serde(default)]
    ai: String,
    #[serde(default)]
    collect: String,
    #[serde(default)]
    cloud: String,
    #[serde(default)]
    life: String,
}

pub fn config_file() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("InspireX")
        .join("archive-roots.json")
}

pub fn defaults(classify_root: &Path) -> ArchivePaths {
    ArchivePaths {
        subscribe: classify_root.join("订阅"),
        ai: classify_root.join("AI创作"),
        collect: classify_root.join("收藏"),
        cloud: env_cloud_or_default(),
        life: classify_root.join("LIFE"),
    }
}

pub fn load(classify_root: &Path) -> ArchivePaths {
    load_at(&config_file(), classify_root)
}

pub fn load_at(file: &Path, classify_root: &Path) -> ArchivePaths {
    let mut paths = defaults(classify_root);
    let Some(saved) = read_file(file) else {
        return paths;
    };
    if let Some(p) = nonempty(&saved.subscribe) {
        paths.subscribe = PathBuf::from(p);
    }
    if let Some(p) = nonempty(&saved.ai) {
        paths.ai = PathBuf::from(p);
    }
    if let Some(p) = nonempty(&saved.collect) {
        paths.collect = PathBuf::from(p);
    }
    if let Some(p) = nonempty(&saved.cloud) {
        paths.cloud = PathBuf::from(p);
    }
    if let Some(p) = nonempty(&saved.life) {
        paths.life = PathBuf::from(p);
    }
    paths
}

pub fn save(paths: &ArchivePaths) -> Result<(), String> {
    save_to(&config_file(), paths)
}

pub fn save_to(file: &Path, paths: &ArchivePaths) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let stored = ArchiveFile {
        subscribe: paths.subscribe.display().to_string(),
        ai: paths.ai.display().to_string(),
        collect: paths.collect.display().to_string(),
        cloud: paths.cloud.display().to_string(),
        life: paths.life.display().to_string(),
    };
    let json = serde_json::to_string_pretty(&stored).map_err(|e| e.to_string())?;
    std::fs::write(file, json).map_err(|e| e.to_string())
}

pub fn saved_cloud() -> Option<PathBuf> {
    let saved = read_file(&config_file())?;
    nonempty(&saved.cloud).map(PathBuf::from)
}

pub fn saved_life() -> Option<PathBuf> {
    let saved = read_file(&config_file())?;
    nonempty(&saved.life).map(PathBuf::from)
}

pub fn default_life_root() -> PathBuf {
    let library_path = std::env::var("INSPIREX_LIBRARY_PATH")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join("InspireX")
                .join("Library")
        });
    crate::classify::resolve_classify_root(&library_path).join("LIFE")
}

pub fn life_root() -> PathBuf {
    saved_life().unwrap_or_else(default_life_root)
}

pub fn dir_for(paths: &ArchivePaths, source_kind: &str) -> Option<PathBuf> {
    match bucket_name(source_kind)? {
        "订阅" => Some(paths.subscribe.clone()),
        "AI创作" => Some(paths.ai.clone()),
        "收藏" => Some(paths.collect.clone()),
        _ => None,
    }
}

pub fn list_folders(paths: &ArchivePaths) -> Vec<ClassifyFolder> {
    vec![
        folder("订阅", &paths.subscribe),
        folder("AI创作", &paths.ai),
        folder("收藏", &paths.collect),
    ]
}

pub fn is_saved_bucket(path: &Path) -> bool {
    let Some(saved) = read_file(&config_file()) else {
        return false;
    };
    let want = normalize(path);
    [saved.subscribe, saved.ai, saved.collect]
        .into_iter()
        .any(|raw| nonempty(&raw).is_some_and(|p| normalize(Path::new(&p)) == want))
}

pub fn view_of(thumb: &Path, paths: &ArchivePaths) -> ArchivePathsView {
    ArchivePathsView {
        thumb: thumb.display().to_string(),
        subscribe: paths.subscribe.display().to_string(),
        ai: paths.ai.display().to_string(),
        collect: paths.collect.display().to_string(),
        cloud: paths.cloud.display().to_string(),
        life: paths.life.display().to_string(),
    }
}

fn folder(name: &str, path: &Path) -> ClassifyFolder {
    ClassifyFolder {
        name: name.to_string(),
        path: path.display().to_string(),
    }
}

fn env_cloud_or_default() -> PathBuf {
    std::env::var("INSPIREX_CLOUD_ROOT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CLOUD_ROOT))
}

fn read_file(path: &Path) -> Option<ArchiveFile> {
    let raw = std::fs::read_to_string(path).ok()?;
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    serde_json::from_str(t).ok()
}

fn nonempty(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn normalize(path: &Path) -> String {
    path.to_string_lossy().trim_end_matches('/').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn saved_paths_override_defaults_and_blank_keeps_default() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("archive-roots.json");
        let classify = dir.path().join("Inspirex");
        save_to(
            &file,
            &ArchivePaths {
                subscribe: dir.path().join("subs"),
                ai: PathBuf::new(),
                collect: dir.path().join("favs"),
                cloud: dir.path().join("pan"),
                life: dir.path().join("life-keep"),
            },
        )
        .unwrap();
        let loaded = load_at(&file, &classify);
        assert_eq!(loaded.subscribe, dir.path().join("subs"));
        assert_eq!(loaded.ai, classify.join("AI创作"));
        assert_eq!(loaded.collect, dir.path().join("favs"));
        assert_eq!(loaded.cloud, dir.path().join("pan"));
        assert_eq!(loaded.life, dir.path().join("life-keep"));
        assert_eq!(
            dir_for(&loaded, "web").unwrap(),
            dir.path().join("subs")
        );
        assert_eq!(dir_for(&loaded, "ai").unwrap(), classify.join("AI创作"));
        assert!(dir_for(&loaded, "local").is_none());
    }

    #[test]
    fn blank_life_keeps_classify_default() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("archive-roots.json");
        let classify = dir.path().join("Inspirex");
        save_to(
            &file,
            &ArchivePaths {
                subscribe: dir.path().join("subs"),
                ai: dir.path().join("ai"),
                collect: dir.path().join("favs"),
                cloud: dir.path().join("pan"),
                life: PathBuf::new(),
            },
        )
        .unwrap();
        let loaded = load_at(&file, &classify);
        assert_eq!(loaded.life, classify.join("LIFE"));
    }
}
