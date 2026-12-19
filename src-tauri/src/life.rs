//! LIFE：只记录相片路径和合集，不复制原文件。

use crate::library::AppState;
use crate::pipeline::is_image;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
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
    let conn = state.open_db().map_err(|e| e.to_string())?;
    load_snapshot(&conn)
}

pub fn add_paths(state: &AppState, paths: &[String]) -> Result<LifeAddResult, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let mut result = LifeAddResult {
        added: 0,
        already: 0,
        skipped: 0,
    };
    let now = chrono::Utc::now().to_rfc3339();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for raw in paths {
        match image_key(raw) {
            Some(key) => {
                if insert_item(&tx, &key, &now)? {
                    result.added += 1;
                } else {
                    result.already += 1;
                }
            }
            None => {
                if !raw.trim().is_empty() {
                    result.skipped += 1;
                }
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    log::info!(
        target: "inspirex",
        "life_add added={} already={} skipped={}",
        result.added,
        result.already,
        result.skipped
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
    conn.execute(
        "UPDATE life_collections SET name = ?1 WHERE id = ?2",
        params![name, id],
    )
    .map_err(|e| e.to_string())?;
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
    let n = conn
        .execute("DELETE FROM life_collections WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("合集不存在".into());
    }
    log::info!(target: "inspirex", "life_delete_collection id={}", id);
    Ok(())
}

pub fn assign(state: &AppState, collection_id: &str, paths: &[String]) -> Result<LifeAddResult, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    ensure_collection(&conn, collection_id)?;
    let mut result = LifeAddResult {
        added: 0,
        already: 0,
        skipped: 0,
    };
    let now = chrono::Utc::now().to_rfc3339();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for raw in paths {
        match image_key(raw) {
            Some(key) => {
                insert_item(&tx, &key, &now)?;
                let n = tx
                    .execute(
                        "INSERT OR IGNORE INTO life_memberships (collection_id, path, added_at) VALUES (?1, ?2, ?3)",
                        params![collection_id, key, now],
                    )
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    result.already += 1;
                } else {
                    result.added += 1;
                }
            }
            None => {
                if !raw.trim().is_empty() {
                    result.skipped += 1;
                }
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
    let mut removed = 0usize;
    for raw in paths {
        for key in path_keys(raw) {
            removed += conn
                .execute(
                    "DELETE FROM life_memberships WHERE collection_id = ?1 AND path = ?2",
                    params![collection_id, key],
                )
                .map_err(|e| e.to_string())?;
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
    let mut removed = 0usize;
    for raw in paths {
        for key in path_keys(raw) {
            removed += conn
                .execute("DELETE FROM life_items WHERE path = ?1", params![key])
                .map_err(|e| e.to_string())?;
        }
    }
    log::info!(target: "inspirex", "life_remove removed={}", removed);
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

fn insert_item(conn: &Connection, path: &str, now: &str) -> Result<bool, String> {
    let name = PathBuf::from(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());
    let n = conn
        .execute(
            "INSERT OR IGNORE INTO life_items (path, name, added_at) VALUES (?1, ?2, ?3)",
            params![path, name, now],
        )
        .map_err(|e| e.to_string())?;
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
    Ok(name.to_string())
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

fn image_key(raw: &str) -> Option<String> {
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
    if !is_image(&path) {
        return None;
    }
    Some(path.display().to_string())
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
    fn add_skips_non_images_and_groups_into_collections() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("shore.jpg");
        let clip = dir.path().join("clip.mp4");
        std::fs::write(&photo, b"jpeg").unwrap();
        std::fs::write(&clip, b"mp4").unwrap();
        let state = state_in(dir.path());

        let added = add_paths(
            &state,
            &[
                photo.display().to_string(),
                photo.display().to_string(),
                clip.display().to_string(),
                "missing.jpg".into(),
            ],
        )
        .unwrap();
        assert_eq!(added.added, 1);
        assert_eq!(added.already, 1);
        assert_eq!(added.skipped, 2);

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
        assert_eq!(snap.items.len(), 1);
        assert_eq!(snap.items[0].collection_ids, vec![trip.id.clone()]);

        delete_collection(&state, &trip.id).unwrap();
        let after = snapshot(&state).unwrap();
        assert!(after.collections.is_empty());
        assert_eq!(after.items.len(), 1);
        assert!(after.items[0].collection_ids.is_empty());

        assert_eq!(remove_paths(&state, &[photo.display().to_string()]).unwrap(), 1);
        assert!(snapshot(&state).unwrap().items.is_empty());
    }
}
