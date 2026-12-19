//! 素材库去重：LIFE / 云盘里还有副本时，源文件不出现在素材库列表。

use crate::library::AppState;
use crate::pipeline::{content_hash_file, is_media};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LibraryShelved {
    pub paths: Vec<String>,
    pub hashes: Vec<String>,
}

pub fn remember_cloud_archive(
    state: &AppState,
    source: &Path,
    dest: &Path,
) -> Result<(), String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let source_key = canon_key(source);
    let dest_key = canon_key(dest);
    let hash = content_hash_file(dest).ok();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO cloud_archives (source_path, dest_path, content_hash, archived_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(source_path) DO UPDATE SET dest_path = excluded.dest_path, content_hash = excluded.content_hash, archived_at = excluded.archived_at",
        params![source_key, dest_key, hash, now],
    )
    .map_err(|e| e.to_string())?;
    log::info!(
        target: "inspirex",
        "cloud_archive_remember src={} dest={}",
        source_key,
        dest_key
    );
    Ok(())
}

pub fn snapshot(state: &AppState) -> Result<LibraryShelved, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let mut paths = HashSet::new();
    let mut hashes = HashSet::new();
    let mut sizes = HashSet::new();

    collect_life(&conn, state, &mut paths, &mut hashes, &mut sizes)?;
    collect_cloud(&conn, state, &mut paths, &mut hashes, &mut sizes)?;

    let mut path_list: Vec<String> = paths.into_iter().collect();
    path_list.sort();
    let mut hash_list: Vec<String> = hashes.into_iter().collect();
    hash_list.sort();
    log::info!(
        target: "inspirex",
        "library_shelved paths={} hashes={}",
        path_list.len(),
        hash_list.len()
    );
    Ok(LibraryShelved {
        paths: path_list,
        hashes: hash_list,
    })
}

pub fn omit_media_unless<T>(
    state: &AppState,
    items: Vec<T>,
    path_of: impl Fn(&T) -> &str,
    keep_shelved: bool,
) -> Result<Vec<T>, String> {
    if keep_shelved {
        Ok(items)
    } else {
        omit_media(state, items, path_of)
    }
}

pub fn omit_media<T>(state: &AppState, items: Vec<T>, path_of: impl Fn(&T) -> &str) -> Result<Vec<T>, String> {
    let shelved = snapshot(state)?;
    if shelved.paths.is_empty() && shelved.hashes.is_empty() {
        return Ok(items);
    }
    let path_set: HashSet<String> = shelved.paths.into_iter().collect();
    let hash_set: HashSet<String> = shelved.hashes.into_iter().collect();
    let sizes = copy_sizes(state);
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if is_shelved_path(path_of(&item), &path_set, &hash_set, &sizes) {
            continue;
        }
        out.push(item);
    }
    Ok(out)
}

fn collect_life(
    conn: &Connection,
    state: &AppState,
    paths: &mut HashSet<String>,
    hashes: &mut HashSet<String>,
    sizes: &mut HashSet<u64>,
) -> Result<(), String> {
    let root = crate::life::life_root(state);
    let mut stmt = conn
        .prepare("SELECT path, source_path FROM life_items")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (path, source) = row.map_err(|e| e.to_string())?;
        let copy = PathBuf::from(&path);
        if copy.is_file() {
            remember_copy(&copy, hashes, sizes);
            if let Some(src) = source.filter(|s| !s.trim().is_empty()) {
                paths.insert(src);
            } else if !path_under(&copy, &root) {
                paths.insert(path);
            }
        }
    }
    scan_dir_copies(&root, hashes, sizes);
    Ok(())
}

fn collect_cloud(
    conn: &Connection,
    state: &AppState,
    paths: &mut HashSet<String>,
    hashes: &mut HashSet<String>,
    sizes: &mut HashSet<u64>,
) -> Result<(), String> {
    let root = state.archives.read().cloud.clone();
    let mut stmt = conn
        .prepare("SELECT source_path, dest_path FROM cloud_archives")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut stale = Vec::new();
    for row in rows {
        let (source, dest) = row.map_err(|e| e.to_string())?;
        let dest_path = PathBuf::from(&dest);
        if dest_path.is_file() {
            paths.insert(source);
            remember_copy(&dest_path, hashes, sizes);
        } else {
            stale.push(source);
        }
    }
    drop(stmt);
    for source in stale {
        let _ = conn.execute(
            "DELETE FROM cloud_archives WHERE source_path = ?1",
            params![source],
        );
    }
    scan_dir_copies(&root, hashes, sizes);
    Ok(())
}

fn scan_dir_copies(root: &Path, hashes: &mut HashSet<String>, sizes: &mut HashSet<u64>) {
    if !root.is_dir() {
        return;
    }
    for entry in WalkDir::new(root).follow_links(false).into_iter().filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name.starts_with('.') || name.starts_with("._") {
            continue;
        }
        if is_media(path) {
            remember_copy(path, hashes, sizes);
        }
    }
}

fn remember_copy(path: &Path, hashes: &mut HashSet<String>, sizes: &mut HashSet<u64>) {
    if let Ok(meta) = path.metadata() {
        sizes.insert(meta.len());
    }
    if let Ok(hash) = content_hash_file(path) {
        hashes.insert(hash);
    }
}

fn copy_sizes(state: &AppState) -> HashSet<u64> {
    let mut sizes = HashSet::new();
    let mut hashes = HashSet::new();
    scan_dir_copies(&crate::life::life_root(state), &mut hashes, &mut sizes);
    scan_dir_copies(&state.archives.read().cloud.clone(), &mut hashes, &mut sizes);
    sizes
}

fn is_shelved_path(
    raw: &str,
    paths: &HashSet<String>,
    hashes: &HashSet<String>,
    sizes: &HashSet<u64>,
) -> bool {
    if paths.contains(raw) {
        return true;
    }
    let path = PathBuf::from(raw);
    if let Ok(canon) = path.canonicalize() {
        if paths.contains(&canon.display().to_string()) {
            return true;
        }
    }
    if hashes.is_empty() {
        return false;
    }
    let Ok(meta) = path.metadata() else {
        return false;
    };
    if !sizes.is_empty() && !sizes.contains(&meta.len()) {
        return false;
    }
    content_hash_file(&path)
        .ok()
        .is_some_and(|hash| hashes.contains(&hash))
}

fn path_under(path: &Path, root: &Path) -> bool {
    match (path.canonicalize(), root.canonicalize()) {
        (Ok(p), Ok(r)) => p.starts_with(&r),
        _ => false,
    }
}

fn canon_key(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .display()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::AppState;

    fn state_in(dir: &Path) -> AppState {
        let state = AppState::for_test(dir.join("lib"));
        state.ensure_dirs().unwrap();
        state
    }

    #[test]
    fn life_add_hides_source_until_removed() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("shore.jpg");
        std::fs::write(&photo, b"jpeg-bytes").unwrap();
        let state = state_in(dir.path());
        crate::life::add_paths(&state, &[photo.display().to_string()]).unwrap();

        let shelved = snapshot(&state).unwrap();
        let source = photo.canonicalize().unwrap().display().to_string();
        assert!(shelved.paths.iter().any(|p| p == &source));

        let kept = omit_media(&state, vec![source.clone(), "/other.jpg".into()], |p| p.as_str()).unwrap();
        assert_eq!(kept, vec!["/other.jpg".to_string()]);

        let snap = crate::life::snapshot(&state).unwrap();
        crate::life::remove_paths(&state, &[snap.items[0].path.clone()]).unwrap();
        let after = snapshot(&state).unwrap();
        assert!(!after.paths.iter().any(|p| p == &source));
        let restored = omit_media(&state, vec![source.clone()], |p| p.as_str()).unwrap();
        assert_eq!(restored, vec![source]);
    }

    #[test]
    fn cloud_legacy_copy_matches_same_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("keep.jpg");
        std::fs::write(&photo, b"same-bytes").unwrap();
        let state = state_in(dir.path());
        let cloud = state.archives.read().cloud.clone();
        std::fs::create_dir_all(&cloud).unwrap();
        std::fs::write(cloud.join("keep.jpg"), b"same-bytes").unwrap();

        let source = photo.canonicalize().unwrap().display().to_string();
        let kept = omit_media(&state, vec![source.clone()], |p| p.as_str()).unwrap();
        assert!(kept.is_empty());

        std::fs::remove_file(cloud.join("keep.jpg")).unwrap();
        let restored = omit_media(&state, vec![source.clone()], |p| p.as_str()).unwrap();
        assert_eq!(restored, vec![source]);
    }

    #[test]
    fn organize_listing_can_keep_shelved_sources() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("shore.jpg");
        std::fs::write(&photo, b"jpeg-bytes").unwrap();
        let state = state_in(dir.path());
        crate::life::add_paths(&state, &[photo.display().to_string()]).unwrap();
        let source = photo.canonicalize().unwrap().display().to_string();

        let kept = omit_media_unless(&state, vec![source.clone()], |p| p.as_str(), true).unwrap();
        assert_eq!(kept, vec![source.clone()]);
        let hidden = omit_media_unless(&state, vec![source], |p| p.as_str(), false).unwrap();
        assert!(hidden.is_empty());
    }
}
