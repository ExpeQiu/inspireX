//! 云盘：把素材原文件克隆到本机目录。上传由用户在百度网盘客户端配置的同步文件夹完成。

use crate::pipeline::is_media;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

pub const DEFAULT_CLOUD_ROOT: &str = "/Users/expeqiu/InspireX/baiduyunpan";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub path: String,
    pub ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudArchiveResult {
    pub copied: usize,
    pub skipped: usize,
    pub dest: String,
    pub errors: Vec<String>,
    pub run_id: String,
}

pub fn cloud_root() -> PathBuf {
    if let Some(saved) = crate::archives::saved_cloud() {
        return saved;
    }
    std::env::var("INSPIREX_CLOUD_ROOT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CLOUD_ROOT))
}

pub fn ensure_cloud_root() -> Result<PathBuf, String> {
    let root = cloud_root();
    std::fs::create_dir_all(&root)
        .map_err(|e| format!("无法创建云盘目录 {}: {e}", root.display()))?;
    if !root.is_dir() {
        return Err(format!("不是目录: {}", root.display()));
    }
    Ok(root.canonicalize().unwrap_or(root))
}

pub fn cloud_status() -> CloudStatus {
    let path = cloud_root();
    let ready = path.is_dir();
    CloudStatus {
        path: path.display().to_string(),
        ready,
    }
}

pub fn archive_to_cloud(paths: Vec<String>) -> Result<CloudArchiveResult, String> {
    let root = ensure_cloud_root()?;
    archive_into(&root, &paths)
}

pub fn archive_to_cloud_for(
    state: &crate::library::AppState,
    paths: Vec<String>,
) -> Result<CloudArchiveResult, String> {
    let root = state.archives.read().cloud.clone();
    std::fs::create_dir_all(&root).map_err(|e| format!("无法创建云盘目录 {}: {e}", root.display()))?;
    let (result, pairs) = archive_mapped(&root, &paths)?;
    for (src, dest) in pairs {
        crate::shelf::remember_cloud_archive(state, Path::new(&src), Path::new(&dest))?;
    }
    Ok(result)
}

/// 把单个媒体文件放到 `root`。返回目标路径，以及是否新写入。
pub fn clone_media_file(root: &Path, src: &Path) -> Result<(PathBuf, bool), String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let src = src.canonicalize().unwrap_or_else(|_| src.to_path_buf());
    if path_under(&src, &root) {
        return Ok((src, false));
    }
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    match place_clone(&root, &src, &name)? {
        Place::Copied(dest) => Ok((dest, true)),
        Place::Skipped(dest) => Ok((dest, false)),
    }
}

pub fn archive_into(root: &Path, paths: &[String]) -> Result<CloudArchiveResult, String> {
    archive_mapped(root, paths).map(|(result, _)| result)
}

pub fn archive_mapped(
    root: &Path,
    paths: &[String],
) -> Result<(CloudArchiveResult, Vec<(String, String)>), String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let run_id = Uuid::new_v4().to_string();
    let mut copied = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut pairs = Vec::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let src = PathBuf::from(trimmed);
        let files = match collect_sources(&src) {
            Ok(v) => v,
            Err(e) => {
                errors.push(e);
                continue;
            }
        };
        if files.is_empty() {
            skipped += 1;
            continue;
        }
        for file in files {
            if path_under(&file, &root) {
                skipped += 1;
                continue;
            }
            let name = file
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "file".into());
            match place_clone(&root, &file, &name) {
                Ok(Place::Copied(dest)) => {
                    copied += 1;
                    pairs.push((
                        file.canonicalize().unwrap_or(file.clone()).display().to_string(),
                        dest.display().to_string(),
                    ));
                    log::info!(
                        target: "inspirex",
                        "cloud_archive run_id={} src={} dest={}",
                        run_id,
                        file.display(),
                        dest.display()
                    );
                }
                Ok(Place::Skipped(dest)) => {
                    skipped += 1;
                    pairs.push((
                        file.canonicalize().unwrap_or(file.clone()).display().to_string(),
                        dest.display().to_string(),
                    ));
                }
                Err(e) => errors.push(e),
            }
        }
    }
    log::info!(
        target: "inspirex",
        "cloud_archive_done run_id={} copied={} skipped={} errors={}",
        run_id,
        copied,
        skipped,
        errors.len()
    );
    Ok((
        CloudArchiveResult {
            copied,
            skipped,
            dest: root.display().to_string(),
            errors,
            run_id,
        },
        pairs,
    ))
}

enum Place {
    Copied(PathBuf),
    Skipped(PathBuf),
}

fn place_clone(root: &Path, src: &Path, name: &str) -> Result<Place, String> {
    let direct = root.join(name);
    if direct.exists() {
        if same_bytes(src, &direct)? {
            return Ok(Place::Skipped(direct));
        }
    }
    let dest = if direct.exists() {
        unique_dest(root, name)
    } else {
        direct
    };
    std::fs::copy(src, &dest)
        .map_err(|e| format!("{} → {}: {e}", src.display(), dest.display()))?;
    Ok(Place::Copied(dest))
}

fn collect_sources(path: &Path) -> Result<Vec<PathBuf>, String> {
    if path.is_file() {
        return Ok(if is_media(path) {
            vec![path.to_path_buf()]
        } else {
            Vec::new()
        });
    }
    if !path.is_dir() {
        return Err(format!("路径不可用: {}", path.display()));
    }
    let mut files = Vec::new();
    for entry in WalkDir::new(path)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name.starts_with('.') || name.starts_with("._") {
            continue;
        }
        if !is_media(p) {
            continue;
        }
        files.push(p.to_path_buf());
        if files.len() >= 500 {
            break;
        }
    }
    Ok(files)
}

fn path_under(path: &Path, root: &Path) -> bool {
    match (path.canonicalize(), root.canonicalize()) {
        (Ok(p), Ok(r)) => p.starts_with(&r),
        _ => false,
    }
}

fn same_bytes(a: &Path, b: &Path) -> Result<bool, String> {
    Ok(file_hash(a)? == file_hash(b)?)
}

fn file_hash(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("{}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn unique_dest(dir: &Path, name: &str) -> PathBuf {
    let stem = Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let ext = Path::new(name)
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    for i in 1..1000 {
        let candidate = dir.join(format!("{stem}-{i}{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!(
        "{stem}-{}.{}",
        Uuid::new_v4().simple(),
        ext.trim_start_matches('.')
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn default_root_is_baiduyunpan() {
        assert_eq!(DEFAULT_CLOUD_ROOT, "/Users/expeqiu/InspireX/baiduyunpan");
    }

    #[test]
    fn archive_clones_original_and_skips_same_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("shot.png");
        let cloud = dir.path().join("baiduyunpan");
        fs::write(&src, b"png-bytes").unwrap();
        let first = archive_into(&cloud, &[src.display().to_string()]).unwrap();
        assert_eq!(first.copied, 1);
        assert_eq!(first.skipped, 0);
        assert_eq!(fs::read(cloud.join("shot.png")).unwrap(), b"png-bytes");
        assert_eq!(fs::read(&src).unwrap(), b"png-bytes");

        let second = archive_into(&cloud, &[src.display().to_string()]).unwrap();
        assert_eq!(second.copied, 0);
        assert_eq!(second.skipped, 1);

        fs::write(&src, b"png-bytes-2").unwrap();
        let third = archive_into(&cloud, &[src.display().to_string()]).unwrap();
        assert_eq!(third.copied, 1);
        assert_eq!(fs::read(cloud.join("shot-1.png")).unwrap(), b"png-bytes-2");
    }

    #[test]
    fn archive_skips_non_media_and_files_already_in_cloud() {
        let dir = tempfile::tempdir().unwrap();
        let cloud = dir.path().join("baiduyunpan");
        fs::create_dir_all(&cloud).unwrap();
        let note = dir.path().join("note.txt");
        fs::write(&note, b"no").unwrap();
        let inside = cloud.join("inside.png");
        fs::write(&inside, b"already").unwrap();
        let result = archive_into(
            &cloud,
            &[note.display().to_string(), inside.display().to_string()],
        )
        .unwrap();
        assert_eq!(result.copied, 0);
        assert_eq!(result.skipped, 2);
        assert!(result.errors.is_empty());
    }

    #[test]
    fn archive_for_state_records_source_path() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("shot.png");
        fs::write(&src, b"png-bytes").unwrap();
        let state = crate::library::AppState::for_test(dir.path().join("lib"));
        state.ensure_dirs().unwrap();
        let result = archive_to_cloud_for(&state, vec![src.display().to_string()]).unwrap();
        assert_eq!(result.copied, 1);
        let shelved = crate::shelf::snapshot(&state).unwrap();
        let source = src.canonicalize().unwrap().display().to_string();
        assert!(shelved.paths.iter().any(|p| p == &source));
    }
}
