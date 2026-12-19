//! LIFE：把图片/视频原文件拷到存放目录，并记录副本路径和合集。

use crate::library::AppState;
use crate::pipeline::is_media;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LifeCollection {
    pub id: String,
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LifeItem {
    pub path: String,
    pub name: String,
    pub added_at: String,
    pub collection_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LifeSnapshot {
    pub collections: Vec<LifeCollection>,
    pub items: Vec<LifeItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LifeAddResult {
    pub added: usize,
    pub already: usize,
    pub skipped: usize,
}

pub fn snapshot(state: &AppState) -> Result<LifeSnapshot, String> {
    reconcile_layout(state)?;
    let conn = state.open_db().map_err(|e| e.to_string())?;
    load_snapshot(&conn)
}

pub fn life_root(state: &AppState) -> PathBuf {
    state.archives.read().life.clone()
}

pub fn ensure_life_root(state: &AppState) -> Result<PathBuf, String> {
    let root = life_root(state);
    std::fs::create_dir_all(&root)
        .map_err(|e| format!("无法创建 LIFE 目录 {}: {e}", root.display()))?;
    if !root.is_dir() {
        return Err(format!("不是目录: {}", root.display()));
    }
    Ok(root.canonicalize().unwrap_or(root))
}

pub fn add_paths(state: &AppState, paths: &[String]) -> Result<LifeAddResult, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = ensure_life_root(state)?;
    let mut result = LifeAddResult {
        added: 0,
        already: 0,
        skipped: 0,
    };
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for raw in paths {
        match materialize(&tx, &root, raw)? {
            (Keep::Added, _) => result.added += 1,
            (Keep::Already, _) => result.already += 1,
            (Keep::Skipped, _) => {
                if !raw.trim().is_empty() {
                    result.skipped += 1;
                }
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    log::info!(
        target: "inspirex",
        "life_add added={} already={} skipped={} dest={}",
        result.added,
        result.already,
        result.skipped,
        root.display()
    );
    Ok(result)
}

pub fn create_collection(state: &AppState, name: &str) -> Result<LifeCollection, String> {
    let name = clean_name(name)?;
    let conn = state.open_db().map_err(|e| e.to_string())?;
    if name_taken(&conn, &name, None)? {
        return Err("已有同名合集".into());
    }
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO life_collections (id, name, created_at) VALUES (?1, ?2, ?3)",
        params![id, name, now],
    )
    .map_err(|e| e.to_string())?;
    if let Err(e) = ensure_collection_dir(state, &name) {
        let _ = conn.execute("DELETE FROM life_collections WHERE id = ?1", params![id]);
        return Err(e);
    }
    log::info!(target: "inspirex", "life_create_collection id={} name={}", id, name);
    Ok(LifeCollection {
        id,
        name,
        count: 0,
    })
}

pub fn rename_collection(state: &AppState, id: &str, name: &str) -> Result<LifeCollection, String> {
    let name = clean_name(name)?;
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, id)?;
    if name_taken(&conn, &name, Some(id))? {
        return Err("已有同名合集".into());
    }
    let old_name = collection_name(&conn, id)?;
    conn.execute(
        "UPDATE life_collections SET name = ?1 WHERE id = ?2",
        params![name, id],
    )
    .map_err(|e| e.to_string())?;
    if let Err(e) = rename_collection_dir(state, &conn, &old_name, &name) {
        let _ = conn.execute(
            "UPDATE life_collections SET name = ?1 WHERE id = ?2",
            params![old_name, id],
        );
        return Err(e);
    }
    let count = membership_count(&conn, id)?;
    log::info!(target: "inspirex", "life_rename_collection id={} name={}", id, name);
    Ok(LifeCollection {
        id: id.to_string(),
        name,
        count,
    })
}

pub fn delete_collection(state: &AppState, id: &str) -> Result<(), String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, id)?;
    let name = collection_name(&conn, id)?;
    let root = ensure_life_root(state)?;
    let paths = membership_paths(&conn, id)?;
    for path in paths {
        place_item(&conn, &root, &path, None)?;
    }
    let n = conn
        .execute("DELETE FROM life_collections WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("合集不存在".into());
    }
    let dir = root.join(&name);
    if dir.is_dir() {
        let _ = std::fs::remove_dir(&dir);
    }
    log::info!(target: "inspirex", "life_delete_collection id={}", id);
    Ok(())
}

pub fn assign(state: &AppState, collection_id: &str, paths: &[String]) -> Result<LifeAddResult, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, collection_id)?;
    let root = ensure_life_root(state)?;
    let mut result = LifeAddResult {
        added: 0,
        already: 0,
        skipped: 0,
    };
    let now = chrono::Utc::now().to_rfc3339();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for raw in paths {
        match materialize(&tx, &root, raw)? {
            (Keep::Skipped, _) => {
                if !raw.trim().is_empty() {
                    result.skipped += 1;
                }
            }
            (Keep::Added | Keep::Already, Some(key)) => {
                let already_here = membership_exists(&tx, collection_id, &key)?;
                tx.execute(
                    "DELETE FROM life_memberships WHERE path = ?1 AND collection_id != ?2",
                    params![key, collection_id],
                )
                .map_err(|e| e.to_string())?;
                let n = tx
                    .execute(
                        "INSERT OR IGNORE INTO life_memberships (collection_id, path, added_at) VALUES (?1, ?2, ?3)",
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
            (Keep::Added | Keep::Already, None) => {
                return Err(format!("LIFE 未记下 {}", raw));
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    log::info!(
        target: "inspirex",
        "life_assign collection_id={} added={} already={} skipped={}",
        collection_id,
        result.added,
        result.already,
        result.skipped
    );
    Ok(result)
}

pub fn unassign(state: &AppState, collection_id: &str, paths: &[String]) -> Result<usize, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = ensure_life_root(state)?;
    let mut removed = 0usize;
    for raw in paths {
        let Some(key) = recorded_key(&conn, raw)? else {
            continue;
        };
        let n = conn
            .execute(
                "DELETE FROM life_memberships WHERE collection_id = ?1 AND path = ?2",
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
        "life_unassign collection_id={} removed={}",
        collection_id,
        removed
    );
    Ok(removed)
}

pub fn remove_paths(state: &AppState, paths: &[String]) -> Result<usize, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = life_root(state);
    let mut removed = 0usize;
    let mut deleted_files = 0usize;
    for raw in paths {
        for key in path_keys(raw) {
            if !item_exists(&conn, &key)? {
                continue;
            }
            if delete_life_copy(&root, &key)? {
                deleted_files += 1;
            }
            removed += conn
                .execute("DELETE FROM life_items WHERE path = ?1", params![key])
                .map_err(|e| e.to_string())?;
        }
    }
    log::info!(
        target: "inspirex",
        "life_remove removed={} deleted_files={}",
        removed,
        deleted_files
    );
    Ok(removed)
}

fn load_snapshot(conn: &Connection) -> Result<LifeSnapshot, String> {
    let mut collections = Vec::new();
    let mut stmt = conn
        .prepare(
            r#"SELECT id, name,
                      (SELECT COUNT(*) FROM life_memberships m WHERE m.collection_id = c.id)
               FROM life_collections c
               ORDER BY created_at"#,
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LifeCollection {
                id: row.get(0)?,
                name: row.get(1)?,
                count: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        collections.push(row.map_err(|e| e.to_string())?);
    }

    let mut memberships: Vec<(String, String)> = Vec::new();
    let mut mem = conn
        .prepare("SELECT path, collection_id FROM life_memberships")
        .map_err(|e| e.to_string())?;
    let mem_rows = mem
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in mem_rows {
        memberships.push(row.map_err(|e| e.to_string())?);
    }

    let mut items = Vec::new();
    let mut item_stmt = conn
        .prepare("SELECT path, name, added_at FROM life_items ORDER BY added_at DESC")
        .map_err(|e| e.to_string())?;
    let item_rows = item_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in item_rows {
        let (path, name, added_at) = row.map_err(|e| e.to_string())?;
        let collection_ids = memberships
            .iter()
            .filter(|(item_path, _)| item_path == &path)
            .map(|(_, id)| id.clone())
            .collect();
        items.push(LifeItem {
            path,
            name,
            added_at,
            collection_ids,
        });
    }
    Ok(LifeSnapshot { collections, items })
}

fn insert_item(conn: &Connection, path: &str, source: &str, now: &str) -> Result<bool, String> {
    let name = PathBuf::from(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());
    let n = conn
        .execute(
            "INSERT OR IGNORE INTO life_items (path, name, added_at, source_path) VALUES (?1, ?2, ?3, ?4)",
            params![path, name, now, source],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 && !source.trim().is_empty() {
        conn.execute(
            "UPDATE life_items SET source_path = ?1 WHERE path = ?2 AND (source_path IS NULL OR source_path = '')",
            params![source, path],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(n > 0)
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("合集名称不能为空".into());
    }
    if name.chars().count() > 80 {
        return Err("合集名称过长".into());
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
        return Err("合集名称不能用作文件夹".into());
    }
    Ok(safe)
}

fn name_taken(conn: &Connection, name: &str, except_id: Option<&str>) -> Result<bool, String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM life_collections WHERE name = ?1 COLLATE NOCASE AND id != ?2",
            params![name, except_id.unwrap_or("")],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

fn ensure_collection(conn: &Connection, id: &str) -> Result<(), String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM life_collections WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        Err("合集不存在".into())
    } else {
        Ok(())
    }
}

fn membership_count(conn: &Connection, id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM life_memberships WHERE collection_id = ?1",
        params![id],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

enum Keep {
    Added,
    Already,
    Skipped,
}

fn media_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    if !path.is_file() {
        return None;
    }
    let name = path.file_name()?.to_str().unwrap_or("");
    if name.starts_with('.') {
        return None;
    }
    let path = path.canonicalize().unwrap_or(path);
    if !is_media(&path) {
        return None;
    }
    Some(path.display().to_string())
}

fn delete_life_copy(root: &Path, raw: &str) -> Result<bool, String> {
    let path = PathBuf::from(raw);
    if !path.is_file() {
        return Ok(false);
    }
    let path_c = path.canonicalize().unwrap_or(path);
    let Ok(root_c) = root.canonicalize() else {
        return Ok(false);
    };
    if !path_c.starts_with(&root_c) {
        log::info!(
            target: "inspirex",
            "life_remove_keep_original path={}",
            path_c.display()
        );
        return Ok(false);
    }
    std::fs::remove_file(&path_c)
        .map_err(|e| format!("无法删除 LIFE 文件 {}: {e}", path_c.display()))?;
    log::info!(
        target: "inspirex",
        "life_remove_delete path={}",
        path_c.display()
    );
    Ok(true)
}

fn item_exists(conn: &Connection, path: &str) -> Result<bool, String> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM life_items WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

fn recorded_key(conn: &Connection, raw: &str) -> Result<Option<String>, String> {
    for key in path_keys(raw) {
        if item_exists(conn, &key)? {
            return Ok(Some(key));
        }
        if let Some(dest) = dest_for_source(conn, &key)? {
            return Ok(Some(dest));
        }
    }
    if let Some(src) = media_key(raw) {
        if item_exists(conn, &src)? {
            return Ok(Some(src));
        }
        if let Some(dest) = dest_for_source(conn, &src)? {
            return Ok(Some(dest));
        }
    }
    Ok(None)
}

fn dest_for_source(conn: &Connection, source: &str) -> Result<Option<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM life_items WHERE source_path = ?1 LIMIT 1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![source]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        return Ok(Some(row.get(0).map_err(|e| e.to_string())?));
    }
    Ok(None)
}

fn materialize(conn: &Connection, root: &Path, raw: &str) -> Result<(Keep, Option<String>), String> {
    let Some(src) = media_key(raw) else {
        return Ok((Keep::Skipped, None));
    };
    if let Some(existing) = recorded_key(conn, &src)? {
        return Ok((Keep::Already, Some(existing)));
    }
    let (dest, copied) = crate::cloud::clone_media_file(root, Path::new(&src))?;
    let dest_key = dest
        .canonicalize()
        .unwrap_or(dest)
        .display()
        .to_string();
    if item_exists(conn, &dest_key)? {
        insert_item(conn, &dest_key, &src, &chrono::Utc::now().to_rfc3339())?;
        return Ok((Keep::Already, Some(dest_key)));
    }
    let now = chrono::Utc::now().to_rfc3339();
    insert_item(conn, &dest_key, &src, &now)?;
    log::info!(
        target: "inspirex",
        "life_copy src={} dest={} copied={}",
        src,
        dest_key,
        copied
    );
    Ok((Keep::Added, Some(dest_key)))
}

fn reconcile_layout(state: &AppState) -> Result<(), String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let root = ensure_life_root(state)?;
    let collections = list_collections(&conn)?;
    for (_, name) in &collections {
        ensure_collection_dir(state, name)?;
    }
    let items = list_item_paths(&conn)?;
    for path in items {
        let path = recover_missing_copy(&conn, &root, &path)?;
        let ids = memberships_for_path(&conn, &path)?;
        if ids.len() > 1 {
            let keep = ids[0].clone();
            conn.execute(
                "DELETE FROM life_memberships WHERE path = ?1 AND collection_id != ?2",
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
        "life_reconcile collections={} root={}",
        collections.len(),
        root.display()
    );
    Ok(())
}

fn list_collections(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name FROM life_collections ORDER BY created_at")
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
        .prepare("SELECT path FROM life_items")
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
        "SELECT name FROM life_collections WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .map_err(|_| "合集不存在".into())
}

fn membership_paths(conn: &Connection, collection_id: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM life_memberships WHERE collection_id = ?1")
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
            "SELECT m.collection_id FROM life_memberships m
             JOIN life_collections c ON c.id = m.collection_id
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
            "SELECT COUNT(*) FROM life_memberships WHERE collection_id = ?1 AND path = ?2",
            params![collection_id, path],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

fn ensure_collection_dir(state: &AppState, name: &str) -> Result<PathBuf, String> {
    let root = ensure_life_root(state)?;
    let dir = root.join(name);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("无法创建合集目录 {}: {e}", dir.display()))?;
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
    let root = ensure_life_root(state)?;
    let old_dir = root.join(old_name);
    let new_dir = root.join(new_name);
    if new_dir.exists() {
        return Err(format!("目标合集目录已存在: {}", new_dir.display()));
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
            .map_err(|e| format!("无法重命名合集目录 {}: {e}", old_dir.display()))?;
    } else {
        std::fs::create_dir_all(&new_dir)
            .map_err(|e| format!("无法创建合集目录 {}: {e}", new_dir.display()))?;
    }
    for (path, file_name) in pending {
        let next = new_dir.join(file_name);
        let next_key = next
            .canonicalize()
            .unwrap_or(next)
            .display()
            .to_string();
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
            "SELECT name FROM life_items WHERE path = ?1",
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
            let next = candidate
                .canonicalize()
                .unwrap_or(candidate)
                .display()
                .to_string();
            rewrite_item_path(conn, path, &next)?;
            log::info!(
                target: "inspirex",
                "life_recover from={} to={}",
                path,
                next
            );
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
                .map_err(|e| format!("无法创建合集目录 {}: {e}", dir.display()))?;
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
    let dest_key = dest
        .canonicalize()
        .unwrap_or(dest)
        .display()
        .to_string();
    rewrite_item_path(conn, path, &dest_key)?;
    log::info!(
        target: "inspirex",
        "life_place from={} to={}",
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
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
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
            std::fs::copy(from, to)
                .map_err(|e| format!("无法移动 LIFE 文件 {} -> {}: {e}", from.display(), to.display()))?;
            std::fs::remove_file(from)
                .map_err(|e| format!("无法删除已搬走的 LIFE 文件 {}: {e}", from.display()))?;
            Ok(())
        }
    }
}

fn rewrite_item_path(conn: &Connection, old: &str, new: &str) -> Result<(), String> {
    if old == new {
        return Ok(());
    }
    if item_exists(conn, new)? {
        return Err(format!("LIFE 路径已存在: {new}"));
    }
    let name = PathBuf::from(new)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| new.to_string());
    conn.execute(
        "INSERT INTO life_items (path, name, added_at, source_path)
         SELECT ?1, ?2, added_at, source_path FROM life_items WHERE path = ?3",
        params![new, name, old],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE life_memberships SET path = ?1 WHERE path = ?2",
        params![new, old],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM life_items WHERE path = ?1", params![old])
        .map_err(|e| e.to_string())?;
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::AppState;

    fn state_in(dir: &std::path::Path) -> AppState {
        let state = AppState::for_test(dir.join("lib"));
        state.ensure_dirs().unwrap();
        state
    }

    #[test]
    fn add_copies_media_into_life_dir_and_groups_into_collections() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("shore.jpg");
        let clip = dir.path().join("clip.mp4");
        let note = dir.path().join("note.txt");
        std::fs::write(&photo, b"jpeg").unwrap();
        std::fs::write(&clip, b"mp4").unwrap();
        std::fs::write(&note, b"no").unwrap();
        let state = state_in(dir.path());
        let life_dir = state.archives.read().life.clone();

        let added = add_paths(
            &state,
            &[
                photo.display().to_string(),
                photo.display().to_string(),
                clip.display().to_string(),
                note.display().to_string(),
                "missing.jpg".into(),
            ],
        )
        .unwrap();
        assert_eq!(added.added, 2);
        assert_eq!(added.already, 1);
        assert_eq!(added.skipped, 2);
        assert_eq!(std::fs::read(&photo).unwrap(), b"jpeg");
        assert_eq!(std::fs::read(life_dir.join("shore.jpg")).unwrap(), b"jpeg");
        assert_eq!(std::fs::read(life_dir.join("clip.mp4")).unwrap(), b"mp4");

        let trip = create_collection(&state, " 旅行 ").unwrap();
        assert_eq!(trip.name, "旅行");
        assert!(create_collection(&state, "旅行").is_err());

        let grouped = assign(&state, &trip.id, &[photo.display().to_string()]).unwrap();
        assert_eq!(grouped.added, 1);
        let again = assign(&state, &trip.id, &[photo.display().to_string()]).unwrap();
        assert_eq!(again.already, 1);

        let snap = snapshot(&state).unwrap();
        assert_eq!(snap.collections.len(), 1);
        assert_eq!(snap.collections[0].count, 1);
        assert_eq!(snap.items.len(), 2);
        let photo_item = snap
            .items
            .iter()
            .find(|item| item.name == "shore.jpg")
            .unwrap();
        let life_canon = life_dir.canonicalize().unwrap();
        assert!(
            Path::new(&photo_item.path).starts_with(&life_canon),
            "LIFE 应记下副本路径，实际 {}",
            photo_item.path
        );
        assert_eq!(photo_item.collection_ids, vec![trip.id.clone()]);
        assert!(life_dir.join("旅行").join("shore.jpg").is_file());
        assert!(!life_dir.join("shore.jpg").is_file());

        delete_collection(&state, &trip.id).unwrap();
        let after = snapshot(&state).unwrap();
        assert!(after.collections.is_empty());
        assert_eq!(after.items.len(), 2);
        let restored = after
            .items
            .iter()
            .find(|item| item.name == "shore.jpg")
            .unwrap();
        assert!(restored.collection_ids.is_empty());
        assert!(life_dir.join("shore.jpg").is_file());

        assert_eq!(
            remove_paths(&state, &[restored.path.clone()]).unwrap(),
            1
        );
        assert_eq!(snapshot(&state).unwrap().items.len(), 1);
        assert!(!life_dir.join("shore.jpg").is_file());
        assert!(photo.is_file());
        assert_eq!(std::fs::read(&photo).unwrap(), b"jpeg");
        assert!(life_dir.join("clip.mp4").is_file());
    }

    #[test]
    fn collection_folder_moves_renames_and_returns_copy() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("shore.jpg");
        std::fs::write(&photo, b"jpeg").unwrap();
        let state = state_in(dir.path());
        let life_dir = state.archives.read().life.clone();
        add_paths(&state, &[photo.display().to_string()]).unwrap();
        assert!(life_dir.join("shore.jpg").is_file());

        let jelly = create_collection(&state, "果冻").unwrap();
        assert!(life_dir.join("果冻").is_dir());
        assign(&state, &jelly.id, &[photo.display().to_string()]).unwrap();
        assert!(life_dir.join("果冻").join("shore.jpg").is_file());
        assert!(!life_dir.join("shore.jpg").is_file());

        let trip = create_collection(&state, "旅行").unwrap();
        assign(&state, &trip.id, &[photo.display().to_string()]).unwrap();
        assert!(life_dir.join("旅行").join("shore.jpg").is_file());
        assert!(!life_dir.join("果冻").join("shore.jpg").is_file());
        let snap = snapshot(&state).unwrap();
        let item = snap
            .items
            .iter()
            .find(|entry| entry.name == "shore.jpg")
            .unwrap();
        assert_eq!(item.collection_ids, vec![trip.id.clone()]);

        rename_collection(&state, &trip.id, "出行").unwrap();
        assert!(life_dir.join("出行").join("shore.jpg").is_file());
        assert!(!life_dir.join("旅行").exists());
        let renamed = snapshot(&state).unwrap();
        let renamed_item = renamed
            .items
            .iter()
            .find(|entry| entry.name == "shore.jpg")
            .unwrap();

        unassign(&state, &trip.id, &[renamed_item.path.clone()]).unwrap();
        let after = snapshot(&state).unwrap();
        let loose = after.items.iter().find(|item| item.name == "shore.jpg").unwrap();
        assert!(loose.collection_ids.is_empty());
        assert!(life_dir.join("shore.jpg").is_file());
        assert!(photo.is_file());
    }

    #[test]
    fn snapshot_moves_existing_collection_copies_into_folder() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("shore.jpg");
        std::fs::write(&photo, b"jpeg").unwrap();
        let state = state_in(dir.path());
        let life_dir = state.archives.read().life.clone();
        add_paths(&state, &[photo.display().to_string()]).unwrap();
        let jelly = create_collection(&state, "果冻").unwrap();
        let conn = state.open_db().unwrap();
        let key = life_dir
            .join("shore.jpg")
            .canonicalize()
            .unwrap()
            .display()
            .to_string();
        conn.execute(
            "INSERT INTO life_memberships (collection_id, path, added_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![jelly.id, key, "2026-12-19T00:00:00Z"],
        )
        .unwrap();
        drop(conn);

        let snap = snapshot(&state).unwrap();
        assert!(life_dir.join("果冻").join("shore.jpg").is_file());
        assert!(!life_dir.join("shore.jpg").is_file());
        assert_eq!(snap.items[0].collection_ids, vec![jelly.id]);
        assert!(photo.is_file());
    }

    #[test]
    fn remove_keeps_legacy_original_outside_life_dir() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("legacy.jpg");
        std::fs::write(&photo, b"legacy").unwrap();
        let state = state_in(dir.path());
        state.ensure_dirs().unwrap();
        let conn = state.open_db().unwrap();
        let key = photo.canonicalize().unwrap().display().to_string();
        conn.execute(
            "INSERT INTO life_items (path, name, added_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![key, "legacy.jpg", "2026-12-19T00:00:00Z"],
        )
        .unwrap();

        assert_eq!(remove_paths(&state, &[key.clone()]).unwrap(), 1);
        assert!(snapshot(&state).unwrap().items.is_empty());
        assert!(photo.is_file());
        assert_eq!(std::fs::read(&photo).unwrap(), b"legacy");
    }
}
