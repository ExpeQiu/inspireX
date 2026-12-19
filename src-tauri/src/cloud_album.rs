//! 云盘分类：分类对应云盘目录下的同名子文件夹。

use crate::library::AppState;
use crate::pipeline::is_media;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCollection {
    pub id: String,
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudItem {
    pub path: String,
    pub name: String,
    pub added_at: String,
    pub collection_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSnapshot {
    pub root: String,
    pub collections: Vec<CloudCollection>,
    pub items: Vec<CloudItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAssignResult {
    pub added: usize,
    pub already: usize,
    pub skipped: usize,
}

pub fn snapshot(state: &AppState) -> Result<CloudSnapshot, String> {
    reconcile(state)?;
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = cloud_root(state)?;
    Ok(CloudSnapshot {
        root: root.display().to_string(),
        collections: load_collections(&conn)?,
        items: load_items(&conn)?,
    })
}

pub fn create_collection(state: &AppState, name: &str) -> Result<CloudCollection, String> {
    let name = clean_name(name)?;
    let conn = state.open_db().map_err(|e| e.to_string())?;
    if name_taken(&conn, &name, None)? {
        return Err("已有同名分类".into());
    }
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO cloud_collections (id, name, created_at) VALUES (?1, ?2, ?3)",
        params![id, name, now],
    )
    .map_err(|e| e.to_string())?;
    if let Err(e) = ensure_collection_dir(state, &name) {
        let _ = conn.execute("DELETE FROM cloud_collections WHERE id = ?1", params![id]);
        return Err(e);
    }
    log::info!(target: "inspirex", "cloud_create_collection id={} name={}", id, name);
    Ok(CloudCollection {
        id,
        name,
        count: 0,
    })
}

pub fn rename_collection(state: &AppState, id: &str, name: &str) -> Result<CloudCollection, String> {
    let name = clean_name(name)?;
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, id)?;
    if name_taken(&conn, &name, Some(id))? {
        return Err("已有同名分类".into());
    }
    let old_name = collection_name(&conn, id)?;
    conn.execute(
        "UPDATE cloud_collections SET name = ?1 WHERE id = ?2",
        params![name, id],
    )
    .map_err(|e| e.to_string())?;
    if let Err(e) = rename_collection_dir(state, &conn, &old_name, &name) {
        let _ = conn.execute(
            "UPDATE cloud_collections SET name = ?1 WHERE id = ?2",
            params![old_name, id],
        );
        return Err(e);
    }
    let count = membership_count(&conn, id)?;
    log::info!(target: "inspirex", "cloud_rename_collection id={} name={}", id, name);
    Ok(CloudCollection {
        id: id.to_string(),
        name,
        count,
    })
}

pub fn delete_collection(state: &AppState, id: &str) -> Result<(), String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, id)?;
    let name = collection_name(&conn, id)?;
    let root = cloud_root(state)?;
    for path in membership_paths(&conn, id)? {
        place_item(&conn, &root, &path, None)?;
    }
    let n = conn
        .execute("DELETE FROM cloud_collections WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("分类不存在".into());
    }
    let dir = root.join(&name);
    if dir.is_dir() {
        let _ = std::fs::remove_dir(&dir);
    }
    log::info!(target: "inspirex", "cloud_delete_collection id={}", id);
    Ok(())
}

pub fn assign(state: &AppState, collection_id: &str, paths: &[String]) -> Result<CloudAssignResult, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, collection_id)?;
    let root = cloud_root(state)?;
    let mut result = CloudAssignResult {
        added: 0,
        already: 0,
        skipped: 0,
    };
    let now = chrono::Utc::now().to_rfc3339();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for raw in paths {
        let Some(key) = recorded_key(&tx, &root, raw)? else {
            if !raw.trim().is_empty() {
                result.skipped += 1;
            }
            continue;
        };
        let already_here = membership_exists(&tx, collection_id, &key)?;
        tx.execute(
            "DELETE FROM cloud_memberships WHERE path = ?1 AND collection_id != ?2",
            params![key, collection_id],
        )
        .map_err(|e| e.to_string())?;
        let n = tx
            .execute(
                "INSERT OR IGNORE INTO cloud_memberships (collection_id, path, added_at) VALUES (?1, ?2, ?3)",
                params![collection_id, key, now],
            )
            .map_err(|e| e.to_string())?;
        let placed = place_item(&tx, &root, &key, Some(collection_id))?;
        if already_here && n == 0 && placed == key {
            result.already += 1;
        } else {
            result.added += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    log::info!(
        target: "inspirex",
        "cloud_assign collection_id={} added={} already={} skipped={}",
        collection_id,
        result.added,
        result.already,
        result.skipped
    );
    Ok(result)
}

pub fn unassign(state: &AppState, collection_id: &str, paths: &[String]) -> Result<usize, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = cloud_root(state)?;
    let mut removed = 0usize;
    for raw in paths {
        let Some(key) = recorded_key(&conn, &root, raw)? else {
            continue;
        };
        let n = conn
            .execute(
                "DELETE FROM cloud_memberships WHERE collection_id = ?1 AND path = ?2",
                params![collection_id, key],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            continue;
        }
        removed += n;
        if memberships_for_path(&conn, &key)?.is_empty() {
            place_item(&conn, &root, &key, None)?;
        }
    }
    log::info!(
        target: "inspirex",
        "cloud_unassign collection_id={} removed={}",
        collection_id,
        removed
    );
    Ok(removed)
}

fn reconcile(state: &AppState) -> Result<(), String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = cloud_root(state)?;
    let collections = list_collections(&conn)?;
    for (_, name) in &collections {
        ensure_collection_dir(state, name)?;
    }
    scan_disk(&conn, &root, &collections)?;
    let items = list_item_paths(&conn)?;
    for path in items {
        let path = recover_missing_copy(&conn, &root, &path)?;
        let ids = memberships_for_path(&conn, &path)?;
        if ids.len() > 1 {
            let keep = ids[0].clone();
            conn.execute(
                "DELETE FROM cloud_memberships WHERE path = ?1 AND collection_id != ?2",
                params![path, keep],
            )
            .map_err(|e| e.to_string())?;
            place_item(&conn, &root, &path, Some(&keep))?;
        } else if let Some(id) = ids.first() {
            place_item(&conn, &root, &path, Some(id))?;
        } else {
            place_item(&conn, &root, &path, None)?;
        }
    }
    log::info!(
        target: "inspirex",
        "cloud_reconcile collections={} root={}",
        collections.len(),
        root.display()
    );
    Ok(())
}

fn scan_disk(
    conn: &Connection,
    root: &Path,
    collections: &[(String, String)],
) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut seen = std::collections::HashSet::new();
    if root.is_dir() {
        for entry in WalkDir::new(root).follow_links(false).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if name.starts_with('.') || name.starts_with("._") || name == "Icon\r" {
                continue;
            }
            if !is_media(path) {
                continue;
            }
            let key = path
                .canonicalize()
                .unwrap_or_else(|_| path.to_path_buf())
                .display()
                .to_string();
            seen.insert(key.clone());
            insert_item(conn, &key, name, &now)?;
            if let Some(parent) = path.parent() {
                let parent_c = parent.canonicalize().unwrap_or_else(|_| parent.to_path_buf());
                if parent_c != *root {
                    if let Some(folder) = parent.file_name().and_then(|s| s.to_str()) {
                        if let Some((id, _)) = collections.iter().find(|(_, n)| n == folder) {
                            conn.execute(
                                "DELETE FROM cloud_memberships WHERE path = ?1 AND collection_id != ?2",
                                params![key, id],
                            )
                            .map_err(|e| e.to_string())?;
                            conn.execute(
                                "INSERT OR IGNORE INTO cloud_memberships (collection_id, path, added_at) VALUES (?1, ?2, ?3)",
                                params![id, key, now],
                            )
                            .map_err(|e| e.to_string())?;
                        }
                    }
                }
            }
        }
    }
    for path in list_item_paths(conn)? {
        if !seen.contains(&path) && !PathBuf::from(&path).is_file() {
            conn.execute("DELETE FROM cloud_items WHERE path = ?1", params![path])
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn cloud_root(state: &AppState) -> Result<PathBuf, String> {
    let root = state.archives.read().cloud.clone();
    std::fs::create_dir_all(&root).map_err(|e| format!("无法创建云盘目录 {}: {e}", root.display()))?;
    Ok(root.canonicalize().unwrap_or(root))
}

fn load_collections(conn: &Connection) -> Result<Vec<CloudCollection>, String> {
    let mut stmt = conn
        .prepare(
            r#"SELECT id, name,
                      (SELECT COUNT(*) FROM cloud_memberships m WHERE m.collection_id = c.id)
               FROM cloud_collections c
               ORDER BY created_at"#,
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CloudCollection {
                id: row.get(0)?,
                name: row.get(1)?,
                count: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn load_items(conn: &Connection) -> Result<Vec<CloudItem>, String> {
    let mut memberships = Vec::new();
    let mut mem = conn
        .prepare("SELECT path, collection_id FROM cloud_memberships")
        .map_err(|e| e.to_string())?;
    let mem_rows = mem
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in mem_rows {
        memberships.push(row.map_err(|e| e.to_string())?);
    }
    let mut stmt = conn
        .prepare("SELECT path, name, added_at FROM cloud_items ORDER BY added_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    for row in rows {
        let (path, name, added_at) = row.map_err(|e| e.to_string())?;
        let collection_ids = memberships
            .iter()
            .filter(|(item_path, _)| item_path == &path)
            .map(|(_, id)| id.clone())
            .collect();
        items.push(CloudItem {
            path,
            name,
            added_at,
            collection_ids,
        });
    }
    Ok(items)
}

fn insert_item(conn: &Connection, path: &str, name: &str, now: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR IGNORE INTO cloud_items (path, name, added_at) VALUES (?1, ?2, ?3)",
        params![path, name, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("分类名称不能为空".into());
    }
    if name.chars().count() > 80 {
        return Err("分类名称过长".into());
    }
    let safe: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '\0' => '_',
            _ => c,
        })
        .collect();
    let safe = safe.trim_matches('.').trim().to_string();
    if safe.is_empty() || safe == "." || safe == ".." {
        return Err("分类名称不能用作文件夹".into());
    }
    Ok(safe)
}

fn name_taken(conn: &Connection, name: &str, except_id: Option<&str>) -> Result<bool, String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM cloud_collections WHERE name = ?1 COLLATE NOCASE AND id != ?2",
            params![name, except_id.unwrap_or("")],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

fn ensure_collection(conn: &Connection, id: &str) -> Result<(), String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM cloud_collections WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        Err("分类不存在".into())
    } else {
        Ok(())
    }
}

fn membership_count(conn: &Connection, id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM cloud_memberships WHERE collection_id = ?1",
        params![id],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn list_collections(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name FROM cloud_collections ORDER BY created_at")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn list_item_paths(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM cloud_items")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn collection_name(conn: &Connection, id: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT name FROM cloud_collections WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .map_err(|_| "分类不存在".into())
}

fn membership_paths(conn: &Connection, collection_id: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM cloud_memberships WHERE collection_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![collection_id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn memberships_for_path(conn: &Connection, path: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT m.collection_id FROM cloud_memberships m
             JOIN cloud_collections c ON c.id = m.collection_id
             WHERE m.path = ?1
             ORDER BY c.created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn membership_exists(conn: &Connection, collection_id: &str, path: &str) -> Result<bool, String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM cloud_memberships WHERE collection_id = ?1 AND path = ?2",
            params![collection_id, path],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

fn item_exists(conn: &Connection, path: &str) -> Result<bool, String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM cloud_items WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

fn recorded_key(conn: &Connection, root: &Path, raw: &str) -> Result<Option<String>, String> {
    for key in path_keys(raw) {
        if item_exists(conn, &key)? {
            return Ok(Some(key));
        }
    }
    let path = PathBuf::from(raw.trim());
    if path.is_file() {
        let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
        if canon.starts_with(root) {
            let key = canon.display().to_string();
            if item_exists(conn, &key)? {
                return Ok(Some(key));
            }
        }
    }
    if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
        if let Some(found) = item_path_by_name(conn, name)? {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

fn item_path_by_name(conn: &Connection, name: &str) -> Result<Option<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM cloud_items WHERE name = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![name], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for row in rows {
        found.push(row.map_err(|e| e.to_string())?);
    }
    if found.len() == 1 {
        return Ok(found.into_iter().next());
    }
    Ok(found.into_iter().find(|path| PathBuf::from(path).is_file()))
}

fn path_keys(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut keys = vec![trimmed.to_string()];
    if let Ok(canon) = PathBuf::from(trimmed).canonicalize() {
        let shown = canon.display().to_string();
        if shown != trimmed {
            keys.push(shown);
        }
    }
    keys
}

fn ensure_collection_dir(state: &AppState, name: &str) -> Result<PathBuf, String> {
    let root = cloud_root(state)?;
    let dir = root.join(name);
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建分类目录 {}: {e}", dir.display()))?;
    Ok(dir)
}

fn rename_collection_dir(
    state: &AppState,
    conn: &Connection,
    old_name: &str,
    new_name: &str,
) -> Result<(), String> {
    if old_name == new_name {
        return Ok(());
    }
    let root = cloud_root(state)?;
    let old_dir = root.join(old_name);
    let new_dir = root.join(new_name);
    if new_dir.exists() {
        return Err(format!("目标分类目录已存在: {}", new_dir.display()));
    }
    let old_prefix = if old_dir.exists() {
        old_dir.canonicalize().unwrap_or(old_dir.clone())
    } else {
        old_dir.clone()
    };
    let pending: Vec<(String, String)> = list_item_paths(conn)?
        .into_iter()
        .filter_map(|path| {
            let item = PathBuf::from(&path);
            let item_c = item.canonicalize().unwrap_or(item);
            if item_c.starts_with(&old_prefix) {
                let file_name = item_c
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.clone());
                Some((path, file_name))
            } else {
                None
            }
        })
        .collect();
    if old_dir.is_dir() {
        std::fs::rename(&old_dir, &new_dir)
            .map_err(|e| format!("无法重命名分类目录 {}: {e}", old_dir.display()))?;
    } else {
        std::fs::create_dir_all(&new_dir)
            .map_err(|e| format!("无法创建分类目录 {}: {e}", new_dir.display()))?;
    }
    for (path, file_name) in pending {
        let next = new_dir.join(file_name);
        let next_key = next.canonicalize().unwrap_or(next).display().to_string();
        rewrite_item_path(conn, &path, &next_key)?;
    }
    Ok(())
}

fn recover_missing_copy(conn: &Connection, root: &Path, path: &str) -> Result<String, String> {
    if PathBuf::from(path).is_file() {
        return Ok(path.to_string());
    }
    let name: String = conn
        .query_row(
            "SELECT name FROM cloud_items WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )
        .unwrap_or_default();
    if name.trim().is_empty() {
        return Ok(path.to_string());
    }
    let ids = memberships_for_path(conn, path)?;
    let mut candidates = Vec::new();
    if let Some(id) = ids.first() {
        if let Ok(folder) = collection_name(conn, id) {
            candidates.push(root.join(folder).join(&name));
        }
    }
    candidates.push(root.join(&name));
    for candidate in candidates {
        if candidate.is_file() {
            let next = candidate.canonicalize().unwrap_or(candidate).display().to_string();
            rewrite_item_path(conn, path, &next)?;
            return Ok(next);
        }
    }
    Ok(path.to_string())
}

fn place_item(
    conn: &Connection,
    root: &Path,
    path: &str,
    collection_id: Option<&str>,
) -> Result<String, String> {
    let src = PathBuf::from(path);
    if !src.is_file() {
        return Ok(path.to_string());
    }
    let src_c = src.canonicalize().unwrap_or(src);
    let Ok(root_c) = root.canonicalize() else {
        return Ok(path.to_string());
    };
    if !src_c.starts_with(&root_c) {
        return Ok(path.to_string());
    }
    let dest_dir = match collection_id {
        Some(id) => {
            let name = collection_name(conn, id)?;
            let dir = root_c.join(name);
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("无法创建分类目录 {}: {e}", dir.display()))?;
            dir.canonicalize().unwrap_or(dir)
        }
        None => root_c.clone(),
    };
    if src_c.parent() == Some(dest_dir.as_path()) {
        let current = src_c.display().to_string();
        if current != path {
            rewrite_item_path(conn, path, &current)?;
        }
        return Ok(current);
    }
    let file_name = src_c
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let dest = unique_in_dir(&dest_dir, &file_name);
    move_file(&src_c, &dest)?;
    let dest_key = dest.canonicalize().unwrap_or(dest).display().to_string();
    rewrite_item_path(conn, path, &dest_key)?;
    log::info!(
        target: "inspirex",
        "cloud_place from={} to={}",
        src_c.display(),
        dest_key
    );
    Ok(dest_key)
}

fn unique_in_dir(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(file_name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path.extension().and_then(|s| s.to_str());
    for i in 1..1000 {
        let name = match ext {
            Some(ext) => format!("{stem}({i}).{ext}"),
            None => format!("{stem}({i})"),
        };
        let candidate = dir.join(&name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}", Uuid::new_v4()))
}

fn move_file(from: &Path, to: &Path) -> Result<(), String> {
    if from == to {
        return Ok(());
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    match std::fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(_) => {
            std::fs::copy(from, to).map_err(|e| {
                format!("无法移动云盘文件 {} -> {}: {e}", from.display(), to.display())
            })?;
            std::fs::remove_file(from)
                .map_err(|e| format!("无法删除已搬走的云盘文件 {}: {e}", from.display()))?;
            Ok(())
        }
    }
}

fn rewrite_item_path(conn: &Connection, old: &str, new: &str) -> Result<(), String> {
    if old == new {
        return Ok(());
    }
    if item_exists(conn, new)? {
        return Err(format!("云盘路径已存在: {new}"));
    }
    let name = PathBuf::from(new)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| new.to_string());
    conn.execute(
        "INSERT INTO cloud_items (path, name, added_at)
         SELECT ?1, ?2, added_at FROM cloud_items WHERE path = ?3",
        params![new, name, old],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE cloud_memberships SET path = ?1 WHERE path = ?2",
        params![new, old],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE cloud_archives SET dest_path = ?1 WHERE dest_path = ?2",
        params![new, old],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM cloud_items WHERE path = ?1", params![old])
        .map_err(|e| e.to_string())?;
    Ok(())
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
    fn cloud_collection_moves_renames_and_returns_copy() {
        let dir = tempfile::tempdir().unwrap();
        let state = state_in(dir.path());
        let cloud = state.archives.read().cloud.clone();
        std::fs::create_dir_all(&cloud).unwrap();
        let photo = cloud.join("shot.jpg");
        std::fs::write(&photo, b"jpeg").unwrap();

        let snap = snapshot(&state).unwrap();
        assert_eq!(snap.items.len(), 1);
        assert!(snap.items[0].collection_ids.is_empty());

        let jelly = create_collection(&state, "果冻").unwrap();
        assert!(cloud.join("果冻").is_dir());
        assign(&state, &jelly.id, &[photo.display().to_string()]).unwrap();
        assert!(cloud.join("果冻").join("shot.jpg").is_file());
        assert!(!cloud.join("shot.jpg").is_file());
        unassign(&state, &jelly.id, &[photo.display().to_string()]).unwrap();
        assert!(cloud.join("shot.jpg").is_file());
        assign(&state, &jelly.id, &[cloud.join("shot.jpg").display().to_string()]).unwrap();

        let trip = create_collection(&state, "旅行").unwrap();
        let moved = snapshot(&state).unwrap();
        assign(
            &state,
            &trip.id,
            &[moved.items[0].path.clone()],
        )
        .unwrap();
        assert!(cloud.join("旅行").join("shot.jpg").is_file());
        assert!(!cloud.join("果冻").join("shot.jpg").is_file());

        rename_collection(&state, &trip.id, "出行").unwrap();
        assert!(cloud.join("出行").join("shot.jpg").is_file());
        let renamed = snapshot(&state).unwrap();
        unassign(&state, &trip.id, &[renamed.items[0].path.clone()]).unwrap();
        assert!(cloud.join("shot.jpg").is_file());

        assign(&state, &jelly.id, &[cloud.join("shot.jpg").display().to_string()]).unwrap();
        delete_collection(&state, &jelly.id).unwrap();
        let after = snapshot(&state).unwrap();
        assert!(after.collections.iter().all(|c| c.id != jelly.id));
        assert!(after.collections.iter().any(|c| c.name == "出行"));
        assert!(cloud.join("shot.jpg").is_file());
        assert!(after.items[0].collection_ids.is_empty());
    }
}
