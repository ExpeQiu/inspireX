use crate::models::{
    Asset, CollectArchive, Folder, GenJob, PromptCategory, PromptPreset, Source, Tag,
};
use rusqlite::{params, types::ToSql, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use thiserror::Error;

/// 以文搜图最多比较这么多条向量，不再扫全库。
pub(crate) const CLIP_CANDIDATE_CAP: usize = 400;

#[derive(Error, Debug)]
pub enum DbError {
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("{0}")]
    Msg(String),
}

pub type DbResult<T> = Result<T, DbError>;

pub fn open_db(db_path: &Path) -> DbResult<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| DbError::Msg(e.to_string()))?;
    }
    let conn = Connection::open(db_path)?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> DbResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            parent_id TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tags (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            color TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assets (
            id TEXT PRIMARY KEY,
            filename TEXT NOT NULL,
            original_path TEXT,
            stored_path TEXT NOT NULL UNIQUE,
            thumb_path TEXT,
            mime TEXT,
            width INTEGER,
            height INTEGER,
            file_size INTEGER,
            source_url TEXT,
            notes TEXT,
            folder_id TEXT,
            dominant_color TEXT,
            colors_json TEXT,
            content_hash TEXT,
            clip_status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS asset_tags (
            asset_id TEXT NOT NULL,
            tag_id TEXT NOT NULL,
            PRIMARY KEY (asset_id, tag_id)
        );

        CREATE TABLE IF NOT EXISTS embeddings (
            asset_id TEXT PRIMARY KEY,
            dim INTEGER NOT NULL,
            vector_json TEXT NOT NULL,
            vector BLOB,
            model TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pipeline_runs (
            run_id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            status TEXT NOT NULL,
            detail TEXT,
            created_at TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
            asset_id UNINDEXED,
            filename,
            notes,
            source_url,
            tags
        );

        CREATE TABLE IF NOT EXISTS sources (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            url TEXT NOT NULL,
            interval_min INTEGER NOT NULL DEFAULT 360,
            folder_id TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            last_run_at TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gen_jobs (
            id TEXT PRIMARY KEY,
            prompt TEXT NOT NULL,
            n INTEGER NOT NULL,
            size TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            status TEXT NOT NULL,
            folder_id TEXT,
            error TEXT,
            run_id TEXT,
            imported INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            finished_at TEXT,
            output_paths TEXT NOT NULL DEFAULT '[]'
        );

        CREATE TABLE IF NOT EXISTS folder_items (
            folder_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            item_ref TEXT NOT NULL,
            added_at TEXT NOT NULL,
            PRIMARY KEY (folder_id, kind, item_ref)
        );

        CREATE TABLE IF NOT EXISTS prompt_categories (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS prompt_presets (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            body TEXT NOT NULL,
            image_path TEXT,
            category_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        "#,
    )?;
    add_column_if_missing(
        conn,
        "assets",
        "source_kind",
        "TEXT NOT NULL DEFAULT 'local'",
    )?;
    add_column_if_missing(conn, "assets", "source_ref", "TEXT")?;
    add_column_if_missing(
        conn,
        "gen_jobs",
        "output_paths",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(conn, "prompt_presets", "image_path", "TEXT")?;
    add_column_if_missing(conn, "prompt_presets", "category_id", "TEXT")?;
    add_column_if_missing(
        conn,
        "prompt_presets",
        "source_kind",
        "TEXT NOT NULL DEFAULT 'local'",
    )?;
    add_column_if_missing(conn, "prompt_presets", "source_uid", "TEXT")?;
    add_column_if_missing(conn, "prompt_categories", "source_key", "TEXT")?;
    conn.execute_batch(
        r#"
        CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_presets_source_uid
            ON prompt_presets(source_uid) WHERE source_uid IS NOT NULL AND source_uid != '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_categories_source_key
            ON prompt_categories(source_key) WHERE source_key IS NOT NULL AND source_key != '';

        CREATE TABLE IF NOT EXISTS path_marks (
            source_key TEXT NOT NULL,
            tag_name TEXT NOT NULL,
            color INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (source_key, tag_name)
        );
        CREATE INDEX IF NOT EXISTS idx_path_marks_tag ON path_marks(tag_name);

        CREATE TABLE IF NOT EXISTS collects (
            id TEXT PRIMARY KEY,
            url TEXT NOT NULL,
            kind TEXT NOT NULL,
            imported INTEGER NOT NULL DEFAULT 0,
            skipped INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            run_id TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS life_collections (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS life_items (
            path TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            added_at TEXT NOT NULL,
            source_path TEXT
        );
        CREATE TABLE IF NOT EXISTS cloud_archives (
            source_path TEXT PRIMARY KEY,
            dest_path TEXT NOT NULL,
            content_hash TEXT,
            archived_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS life_memberships (
            collection_id TEXT NOT NULL,
            path TEXT NOT NULL,
            added_at TEXT NOT NULL,
            PRIMARY KEY (collection_id, path),
            FOREIGN KEY (collection_id) REFERENCES life_collections(id) ON DELETE CASCADE,
            FOREIGN KEY (path) REFERENCES life_items(path) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS cloud_collections (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cloud_items (
            path TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            added_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cloud_memberships (
            collection_id TEXT NOT NULL,
            path TEXT NOT NULL,
            added_at TEXT NOT NULL,
            PRIMARY KEY (collection_id, path),
            FOREIGN KEY (collection_id) REFERENCES cloud_collections(id) ON DELETE CASCADE,
            FOREIGN KEY (path) REFERENCES cloud_items(path) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_assets_content_hash
            ON assets(content_hash) WHERE content_hash IS NOT NULL AND content_hash != '';
        CREATE INDEX IF NOT EXISTS idx_assets_created ON assets(created_at);
        CREATE INDEX IF NOT EXISTS idx_assets_source_created ON assets(source_kind, created_at);
        CREATE INDEX IF NOT EXISTS idx_assets_folder_created ON assets(folder_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags(tag_id);
        CREATE INDEX IF NOT EXISTS idx_embeddings_created ON embeddings(created_at);
        "#,
    )?;
    add_column_if_missing(conn, "embeddings", "vector", "BLOB")?;
    add_column_if_missing(conn, "life_items", "source_path", "TEXT")?;
    backfill_embedding_blobs(conn)?;
    Ok(())
}

fn add_column_if_missing(conn: &Connection, table: &str, col: &str, decl: &str) -> DbResult<()> {
    let sql = format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = '{col}'");
    let n: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
    if n == 0 {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {decl}"))?;
        log::info!(target: "inspirex", "migrate_add_column table={} col={}", table, col);
    }
    Ok(())
}

fn vector_to_blob(vector: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vector.len() * 4);
    for value in vector {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

fn blob_to_vector(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
        .collect()
}

fn decode_embedding(blob: Option<Vec<u8>>, json: &str) -> Vec<f32> {
    if let Some(bytes) = blob.as_deref() {
        if !bytes.is_empty() && bytes.len() % 4 == 0 {
            return blob_to_vector(bytes);
        }
    }
    serde_json::from_str(json).unwrap_or_default()
}

fn backfill_embedding_blobs(conn: &Connection) -> DbResult<()> {
    let mut stmt = conn.prepare(
        "SELECT asset_id, vector_json FROM embeddings
         WHERE vector IS NULL AND vector_json IS NOT NULL AND vector_json != '' AND vector_json != '[]'",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let pending = rows.collect::<Result<Vec<_>, _>>()?;
    let mut converted = 0i64;
    for (id, json) in pending {
        match serde_json::from_str::<Vec<f32>>(&json) {
            Ok(vector) if !vector.is_empty() => {
                conn.execute(
                    "UPDATE embeddings SET vector = ?2, dim = ?3, vector_json = '[]' WHERE asset_id = ?1",
                    params![id, vector_to_blob(&vector), vector.len() as i64],
                )?;
                converted += 1;
            }
            _ => {
                log::warn!(target: "inspirex", "embedding_backfill_skip asset_id={}", id);
                conn.execute(
                    "UPDATE embeddings SET vector = ?2 WHERE asset_id = ?1",
                    params![id, Vec::<u8>::new()],
                )?;
            }
        }
    }
    if converted > 0 {
        log::info!(target: "inspirex", "embedding_backfill converted={}", converted);
    }
    Ok(())
}

pub fn upsert_path_mark(
    conn: &Connection,
    source_key: &str,
    tag_name: &str,
    color: i64,
    updated_at: &str,
) -> DbResult<()> {
    conn.execute(
        r#"INSERT INTO path_marks (source_key, tag_name, color, updated_at)
           VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(source_key, tag_name) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at"#,
        params![source_key, tag_name, color, updated_at],
    )?;
    Ok(())
}

pub fn delete_path_mark(conn: &Connection, source_key: &str, tag_name: &str) -> DbResult<()> {
    conn.execute(
        "DELETE FROM path_marks WHERE source_key = ?1 AND tag_name = ?2",
        params![source_key, tag_name],
    )?;
    Ok(())
}

pub fn list_path_mark_keys(conn: &Connection, tag_name: &str) -> DbResult<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT source_key FROM path_marks WHERE tag_name = ?1 ORDER BY source_key")?;
    let rows = stmt.query_map(params![tag_name], |row| row.get(0))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn list_path_marks_for_key(
    conn: &Connection,
    source_key: &str,
) -> DbResult<Vec<(String, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT tag_name, color FROM path_marks WHERE source_key = ?1 ORDER BY tag_name",
    )?;
    let rows = stmt.query_map(params![source_key], |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn asset_count(conn: &Connection) -> DbResult<i64> {
    let n: i64 = conn.query_row("SELECT COUNT(*) FROM assets", [], |r| r.get(0))?;
    Ok(n)
}

pub fn insert_folder(conn: &Connection, folder: &Folder) -> DbResult<()> {
    conn.execute(
        "INSERT INTO folders (id, name, parent_id, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![folder.id, folder.name, folder.parent_id, folder.created_at],
    )?;
    Ok(())
}

pub fn list_folders(conn: &Connection) -> DbResult<Vec<Folder>> {
    let mut stmt = conn.prepare(
        r#"SELECT id, name, parent_id, created_at,
              (SELECT COUNT(*) FROM folder_items WHERE folder_id = folders.id) AS item_count
           FROM folders ORDER BY name COLLATE NOCASE"#,
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Folder {
            id: r.get(0)?,
            name: r.get(1)?,
            parent_id: r.get(2)?,
            created_at: r.get(3)?,
            item_count: r.get(4)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn get_folder(conn: &Connection, folder_id: &str) -> DbResult<Option<Folder>> {
    conn.query_row(
        r#"SELECT id, name, parent_id, created_at,
              (SELECT COUNT(*) FROM folder_items WHERE folder_id = ?1) AS item_count
           FROM folders WHERE id = ?1"#,
        params![folder_id],
        |r| {
            Ok(Folder {
                id: r.get(0)?,
                name: r.get(1)?,
                parent_id: r.get(2)?,
                created_at: r.get(3)?,
                item_count: r.get(4)?,
            })
        },
    )
    .optional()
    .map_err(Into::into)
}

#[derive(Debug, Clone)]
pub struct FolderItemRow {
    pub kind: String,
    pub item_ref: String,
    #[allow(dead_code)]
    pub added_at: String,
}

/// 已经放进有效虚拟分类的入库图片。「未识别」不算分类，仍留在整理收件箱。
pub fn categorized_asset_ids(conn: &Connection) -> DbResult<Vec<String>> {
    categorized_refs(conn, "asset")
}

/// 已经放进有效虚拟分类的链接图路径。「未识别」不算分类。
pub fn categorized_paths(conn: &Connection) -> DbResult<Vec<String>> {
    categorized_refs(conn, "path")
}

fn categorized_refs(conn: &Connection, kind: &str) -> DbResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT fi.item_ref FROM folder_items fi
         JOIN folders f ON f.id = fi.folder_id
         WHERE fi.kind = ?1 AND f.name != '未识别'
         ORDER BY fi.item_ref",
    )?;
    let rows = stmt.query_map(params![kind], |r| r.get::<_, String>(0))?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn list_folder_items(conn: &Connection, folder_id: &str) -> DbResult<Vec<FolderItemRow>> {
    let mut stmt = conn.prepare(
        "SELECT kind, item_ref, added_at FROM folder_items WHERE folder_id = ?1 ORDER BY added_at DESC",
    )?;
    let rows = stmt.query_map(params![folder_id], |r| {
        Ok(FolderItemRow {
            kind: r.get(0)?,
            item_ref: r.get(1)?,
            added_at: r.get(2)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

/// 虚拟存入：只写索引，不复制文件。kind = asset | path
pub fn add_folder_items(
    conn: &Connection,
    folder_id: &str,
    items: &[(String, String)],
) -> DbResult<usize> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut n = 0usize;
    for (kind, item_ref) in items {
        n += conn.execute(
            "INSERT OR IGNORE INTO folder_items (folder_id, kind, item_ref, added_at) VALUES (?1, ?2, ?3, ?4)",
            params![folder_id, kind, item_ref, now],
        )?;
    }
    Ok(n)
}

pub fn remove_folder_items(
    conn: &Connection,
    folder_id: &str,
    items: &[(String, String)],
) -> DbResult<usize> {
    let mut n = 0usize;
    for (kind, item_ref) in items {
        n += conn.execute(
            "DELETE FROM folder_items WHERE folder_id = ?1 AND kind = ?2 AND item_ref = ?3",
            params![folder_id, kind, item_ref],
        )?;
    }
    Ok(n)
}

/// 收集文件夹自身及全部子文件夹 id（广度优先）。
fn collect_folder_subtree(conn: &Connection, root_id: &str) -> DbResult<Vec<String>> {
    let mut ids = vec![root_id.to_string()];
    let mut i = 0;
    while i < ids.len() {
        let parent = ids[i].clone();
        let mut stmt = conn.prepare("SELECT id FROM folders WHERE parent_id = ?1")?;
        let children = stmt.query_map(params![parent], |r| r.get::<_, String>(0))?;
        for child in children {
            ids.push(child?);
        }
        i += 1;
    }
    Ok(ids)
}

/// 删除文件夹：解除素材上的 folder_id 索引，并删掉文件夹记录（含子孙）。
/// 不删除素材文件 / embeddings / FTS。
pub fn delete_folder(conn: &Connection, folder_id: &str) -> DbResult<(usize, usize)> {
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM folders WHERE id = ?1",
            params![folder_id],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if !exists {
        return Err(DbError::Msg(format!("文件夹不存在: {folder_id}")));
    }

    let ids = collect_folder_subtree(conn, folder_id)?;
    let now = chrono::Utc::now().to_rfc3339();
    let tx = conn.unchecked_transaction()?;
    let mut unlinked = 0usize;
    let mut deleted = 0usize;

    for id in &ids {
        tx.execute("DELETE FROM folder_items WHERE folder_id = ?1", params![id])?;
        unlinked += tx.execute(
            "UPDATE assets SET folder_id = NULL, updated_at = ?1 WHERE folder_id = ?2",
            params![now, id],
        )?;
    }
    // 先删子孙，再删根
    for id in ids.iter().rev() {
        deleted += tx.execute("DELETE FROM folders WHERE id = ?1", params![id])?;
    }
    tx.commit()?;

    log::info!(
        target: "inspirex",
        "delete_folder root={} subtree={} unlinked_assets={} deleted_folders={}",
        folder_id,
        ids.len(),
        unlinked,
        deleted
    );
    Ok((unlinked, deleted))
}

pub fn insert_tag(conn: &Connection, tag: &Tag) -> DbResult<()> {
    conn.execute(
        "INSERT INTO tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(name) DO NOTHING",
        params![tag.id, tag.name, tag.color, tag.created_at],
    )?;
    Ok(())
}

pub fn list_tags(conn: &Connection) -> DbResult<Vec<Tag>> {
    let mut stmt =
        conn.prepare("SELECT id, name, color, created_at FROM tags ORDER BY name COLLATE NOCASE")?;
    let rows = stmt.query_map([], |r| {
        Ok(Tag {
            id: r.get(0)?,
            name: r.get(1)?,
            color: r.get(2)?,
            created_at: r.get(3)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn find_tag_by_name(conn: &Connection, name: &str) -> DbResult<Option<Tag>> {
    conn.query_row(
        "SELECT id, name, color, created_at FROM tags WHERE name = ?1",
        params![name],
        |r| {
            Ok(Tag {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                created_at: r.get(3)?,
            })
        },
    )
    .optional()
    .map_err(Into::into)
}

pub fn content_hash_exists(conn: &Connection, hash: &str) -> DbResult<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE content_hash = ?1",
        params![hash],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

pub fn insert_asset(
    conn: &Connection,
    id: &str,
    filename: &str,
    original_path: Option<&str>,
    stored_path: &str,
    mime: Option<&str>,
    file_size: Option<i64>,
    content_hash: &str,
    folder_id: Option<&str>,
    source_url: Option<&str>,
    notes: Option<&str>,
    source_kind: &str,
    source_ref: Option<&str>,
    now: &str,
) -> DbResult<()> {
    conn.execute(
        r#"INSERT INTO assets (
            id, filename, original_path, stored_path, mime, file_size, content_hash,
            folder_id, source_url, notes, source_kind, source_ref,
            clip_status, created_at, updated_at
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'pending',?13,?13)"#,
        params![
            id,
            filename,
            original_path,
            stored_path,
            mime,
            file_size,
            content_hash,
            folder_id,
            source_url,
            notes,
            source_kind,
            source_ref,
            now
        ],
    )?;
    conn.execute(
        "INSERT INTO assets_fts (asset_id, filename, notes, source_url, tags) VALUES (?1,?2,?3,?4,'')",
        params![
            id,
            filename,
            notes.unwrap_or(""),
            source_url.unwrap_or("")
        ],
    )?;
    if let Some(fid) = folder_id {
        add_folder_items(conn, fid, &[("asset".to_string(), id.to_string())])?;
    }
    Ok(())
}

pub fn update_asset_pipeline(
    conn: &Connection,
    id: &str,
    thumb_path: Option<&str>,
    width: Option<i64>,
    height: Option<i64>,
    dominant_color: Option<&str>,
    colors_json: Option<&str>,
    clip_status: &str,
    now: &str,
) -> DbResult<()> {
    conn.execute(
        r#"UPDATE assets SET
            thumb_path = COALESCE(?2, thumb_path),
            width = COALESCE(?3, width),
            height = COALESCE(?4, height),
            dominant_color = COALESCE(?5, dominant_color),
            colors_json = COALESCE(?6, colors_json),
            clip_status = ?7,
            updated_at = ?8
         WHERE id = ?1"#,
        params![
            id,
            thumb_path,
            width,
            height,
            dominant_color,
            colors_json,
            clip_status,
            now
        ],
    )?;
    Ok(())
}

pub fn upsert_embedding(
    conn: &Connection,
    asset_id: &str,
    vector: &[f32],
    model: &str,
    now: &str,
) -> DbResult<()> {
    conn.execute(
        r#"INSERT INTO embeddings (asset_id, dim, vector_json, vector, model, created_at)
           VALUES (?1, ?2, '[]', ?3, ?4, ?5)
           ON CONFLICT(asset_id) DO UPDATE SET
             dim=excluded.dim, vector_json='[]', vector=excluded.vector,
             model=excluded.model, created_at=excluded.created_at"#,
        params![
            asset_id,
            vector.len() as i64,
            vector_to_blob(vector),
            model,
            now
        ],
    )?;
    Ok(())
}

pub fn set_asset_tags(conn: &Connection, asset_id: &str, tag_names: &[String]) -> DbResult<()> {
    conn.execute(
        "DELETE FROM asset_tags WHERE asset_id = ?1",
        params![asset_id],
    )?;
    for name in tag_names {
        let tag = if let Some(t) = find_tag_by_name(conn, name)? {
            t
        } else {
            let t = Tag {
                id: uuid::Uuid::new_v4().to_string(),
                name: name.clone(),
                color: None,
                created_at: chrono::Utc::now().to_rfc3339(),
            };
            insert_tag(conn, &t)?;
            t
        };
        conn.execute(
            "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
            params![asset_id, tag.id],
        )?;
    }
    let tags_joined = tag_names.join(" ");
    let (filename, notes, source_url): (String, Option<String>, Option<String>) = conn.query_row(
        "SELECT filename, notes, source_url FROM assets WHERE id = ?1",
        params![asset_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    conn.execute(
        "DELETE FROM assets_fts WHERE asset_id = ?1",
        params![asset_id],
    )?;
    conn.execute(
        "INSERT INTO assets_fts (asset_id, filename, notes, source_url, tags) VALUES (?1,?2,?3,?4,?5)",
        params![
            asset_id,
            filename,
            notes.unwrap_or_default(),
            source_url.unwrap_or_default(),
            tags_joined
        ],
    )?;
    Ok(())
}

/// AI 打标的账本。侧栏隐藏 `整理/`，重跑时用它撤掉上一轮内容标签，不碰手工标签。
pub const AI_TAG_LEDGER: &str = "整理/AI标/";

/// 换掉上一轮 AI 内容标签，写入新标签。`整理/` 归类和手工标签保留。
pub fn apply_ai_content_tags(conn: &Connection, asset_id: &str, labels: &[String]) -> DbResult<()> {
    let existing = load_tags_for(conn, asset_id)?;
    let previous: Vec<String> = existing
        .iter()
        .filter_map(|name| name.strip_prefix(AI_TAG_LEDGER).map(|s| s.to_string()))
        .collect();
    let mut next: Vec<String> = existing
        .into_iter()
        .filter(|name| {
            if name.starts_with(AI_TAG_LEDGER) {
                return false;
            }
            !previous.iter().any(|old| old == name)
        })
        .collect();
    for label in labels {
        let label = label.trim();
        if label.is_empty() || label.contains('/') {
            continue;
        }
        if !next.iter().any(|name| name == label) {
            next.push(label.to_string());
        }
        let ledger = format!("{AI_TAG_LEDGER}{label}");
        if !next.iter().any(|name| name == &ledger) {
            next.push(ledger);
        }
    }
    set_asset_tags(conn, asset_id, &next)
}

/// 重跑规则归类时只替换维度标签，保留 AI 打标账本和手工标签。
pub fn replace_organize_dims(
    conn: &Connection,
    asset_id: &str,
    auto_names: &[String],
) -> DbResult<()> {
    const DIMS: [&str; 7] = ["主体", "来源", "媒体类型", "格式", "画幅", "形态", "色系"];
    let existing = load_tags_for(conn, asset_id)?;
    let mut next: Vec<String> = existing
        .into_iter()
        .filter(|name| {
            let Some(rest) = name.strip_prefix("整理/") else {
                return true;
            };
            let dim = rest.split('/').next().unwrap_or("");
            !DIMS.contains(&dim)
        })
        .collect();
    for name in auto_names {
        if !next.iter().any(|n| n == name) {
            next.push(name.clone());
        }
    }
    set_asset_tags(conn, asset_id, &next)
}

const PATH_RULE_DIMS: [&str; 6] = ["来源", "媒体类型", "格式", "画幅", "形态", "色系"];

fn is_path_rule_tag(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("整理/") else {
        return false;
    };
    let Some((dim, label)) = rest.split_once('/') else {
        return false;
    };
    !label.is_empty() && PATH_RULE_DIMS.contains(&dim)
}

/// 重跑链接图的六维规则标签。不改主体、AI 标和手工标记。
pub fn replace_path_rule_tags(
    conn: &Connection,
    source_key: &str,
    names: &[String],
) -> DbResult<()> {
    let existing = list_path_marks_for_key(conn, source_key)?;
    for (name, _) in existing {
        if is_path_rule_tag(&name) {
            delete_path_mark(conn, source_key, &name)?;
        }
    }
    let now = chrono::Utc::now().to_rfc3339();
    for name in names {
        if is_path_rule_tag(name) {
            upsert_path_mark(conn, source_key, name, 0, &now)?;
        }
    }
    Ok(())
}

pub fn list_rule_path_tags(conn: &Connection) -> DbResult<Vec<(String, Vec<String>)>> {
    let mut stmt = conn.prepare(
        "SELECT source_key, tag_name FROM path_marks WHERE tag_name LIKE '整理/%' ORDER BY source_key, tag_name",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut grouped: Vec<(String, Vec<String>)> = Vec::new();
    for row in rows {
        let (key, tag) = row?;
        if !is_path_rule_tag(&tag) {
            continue;
        }
        if let Some((_, tags)) = grouped.iter_mut().find(|(path, _)| path == &key) {
            tags.push(tag);
        } else {
            grouped.push((key, vec![tag]));
        }
    }
    Ok(grouped)
}

/// 去掉指定前缀的自动标签，再写入新的一组。其余标签原样保留。
pub fn replace_prefixed_tags(
    conn: &Connection,
    asset_id: &str,
    prefix: &str,
    auto_names: &[String],
) -> DbResult<()> {
    let existing = load_tags_for(conn, asset_id)?;
    let mut next: Vec<String> = existing
        .into_iter()
        .filter(|name| !name.starts_with(prefix))
        .collect();
    for name in auto_names {
        if !next.iter().any(|n| n == name) {
            next.push(name.clone());
        }
    }
    set_asset_tags(conn, asset_id, &next)
}

fn load_tags_for(conn: &Connection, asset_id: &str) -> DbResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT t.name FROM tags t
         JOIN asset_tags at ON at.tag_id = t.id
         WHERE at.asset_id = ?1 ORDER BY t.name",
    )?;
    let rows = stmt.query_map(params![asset_id], |r| r.get::<_, String>(0))?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

fn map_asset_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Asset> {
    Ok(Asset {
        id: row.get(0)?,
        filename: row.get(1)?,
        stored_path: row.get(2)?,
        thumb_path: row.get(3)?,
        mime: row.get(4)?,
        width: row.get(5)?,
        height: row.get(6)?,
        file_size: row.get(7)?,
        source_url: row.get(8)?,
        notes: row.get(9)?,
        folder_id: row.get(10)?,
        dominant_color: row.get(11)?,
        clip_status: row.get(12)?,
        created_at: row.get(13)?,
        tags: Vec::new(),
        source_kind: row
            .get::<_, Option<String>>(14)?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "local".to_string()),
        source_ref: row.get(15)?,
        content_hash: row
            .get::<_, Option<String>>(16)?
            .filter(|s| !s.is_empty()),
    })
}

fn attach_tags(conn: &Connection, assets: &mut [Asset]) -> DbResult<()> {
    if assets.is_empty() {
        return Ok(());
    }
    let mut tags_by_asset: HashMap<String, Vec<String>> = HashMap::new();
    for chunk in assets.chunks(400) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT at.asset_id, t.name FROM asset_tags at
             JOIN tags t ON t.id = at.tag_id
             WHERE at.asset_id IN ({placeholders})
             ORDER BY at.asset_id, t.name"
        );
        let mut stmt = conn.prepare(&sql)?;
        let params = chunk
            .iter()
            .map(|asset| &asset.id as &dyn ToSql)
            .collect::<Vec<_>>();
        let rows = stmt.query_map(rusqlite::params_from_iter(params), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (asset_id, name) = row?;
            tags_by_asset.entry(asset_id).or_default().push(name);
        }
    }
    for asset in assets.iter_mut() {
        if let Some(tags) = tags_by_asset.remove(&asset.id) {
            asset.tags = tags;
        }
    }
    Ok(())
}

const ASSET_SELECT: &str = r#"
    SELECT id, filename, stored_path, thumb_path, mime, width, height, file_size,
           source_url, notes, folder_id, dominant_color, clip_status, created_at,
           source_kind, source_ref, content_hash
    FROM assets
"#;

pub fn list_assets(conn: &Connection, folder_id: Option<&str>, limit: i64) -> DbResult<Vec<Asset>> {
    list_assets_ex(conn, folder_id, None, None, limit)
}

pub fn list_assets_ex(
    conn: &Connection,
    folder_id: Option<&str>,
    source_kind: Option<&str>,
    source_ref: Option<&str>,
    limit: i64,
) -> DbResult<Vec<Asset>> {
    let mut sql = String::from(ASSET_SELECT);
    let mut filters = Vec::new();
    let mut args: Vec<Box<dyn ToSql>> = Vec::new();
    if let Some(id) = folder_id.map(str::trim).filter(|s| !s.is_empty()) {
        filters.push("folder_id = ?");
        args.push(Box::new(id.to_string()));
    }
    if let Some(kind) = source_kind.map(str::trim).filter(|s| !s.is_empty()) {
        filters.push("source_kind = ?");
        args.push(Box::new(kind.to_string()));
    }
    if let Some(source) = source_ref.map(str::trim).filter(|s| !s.is_empty()) {
        filters.push("source_ref = ?");
        args.push(Box::new(source.to_string()));
    }
    if !filters.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&filters.join(" AND "));
    }
    sql.push_str(" ORDER BY created_at DESC LIMIT ?");
    args.push(Box::new(limit));
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        rusqlite::params_from_iter(args.iter().map(|arg| arg.as_ref())),
        map_asset_row,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    attach_tags(conn, &mut out)?;
    Ok(out)
}

fn fts_match_query(query: &str) -> String {
    query
        .split_whitespace()
        .map(|token| format!("\"{}\"", token.replace('"', "")))
        .filter(|token| token != "\"\"")
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn fts_search(conn: &Connection, query: &str, limit: i64) -> DbResult<Vec<Asset>> {
    let q = fts_match_query(query);
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(&format!(
        r#"{ASSET_SELECT}
           WHERE id IN (
             SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ?1 LIMIT ?2
           )
           ORDER BY created_at DESC"#
    ))?;
    let rows = stmt.query_map(params![q, limit], map_asset_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    attach_tags(conn, &mut out)?;
    Ok(out)
}

fn push_unique(ids: &mut Vec<String>, seen: &mut HashSet<String>, id: String) {
    if seen.insert(id.clone()) {
        ids.push(id);
    }
}

fn fts_asset_ids(conn: &Connection, query: &str, limit: i64) -> DbResult<Vec<String>> {
    let q = fts_match_query(query);
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt =
        conn.prepare("SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ?1 LIMIT ?2")?;
    let rows = stmt.query_map(params![q, limit], |row| row.get::<_, String>(0))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

fn tag_asset_ids(conn: &Connection, query: &str, limit: i64) -> DbResult<Vec<String>> {
    let mut names = Vec::new();
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    names.push(trimmed.to_string());
    for token in trimmed.split_whitespace() {
        if token != trimmed {
            names.push(token.to_string());
        }
    }
    names.sort();
    names.dedup();
    let placeholders = std::iter::repeat("?")
        .take(names.len())
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT DISTINCT at.asset_id FROM tags t
         JOIN asset_tags at ON at.tag_id = t.id
         WHERE t.name IN ({placeholders})
         LIMIT ?"
    );
    let mut args: Vec<&dyn ToSql> = names.iter().map(|name| name as &dyn ToSql).collect();
    let limit_box = limit;
    args.push(&limit_box);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args), |row| {
        row.get::<_, String>(0)
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

/// 以文搜图候选：全文和标签命中优先，不够再补最近写入的向量，总数不超过上限。
pub fn clip_candidate_embeddings(
    conn: &Connection,
    query: &str,
    cap: usize,
) -> DbResult<Vec<(String, Vec<f32>)>> {
    let cap = cap.max(1);
    let limit = cap as i64;
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    match fts_asset_ids(conn, query, limit) {
        Ok(found) => {
            for id in found {
                push_unique(&mut ids, &mut seen, id);
                if ids.len() >= cap {
                    break;
                }
            }
        }
        Err(err) => {
            log::warn!(target: "inspirex", "clip_fts_skip err={}", err);
        }
    }
    if ids.len() < cap {
        for id in tag_asset_ids(conn, query, limit)? {
            push_unique(&mut ids, &mut seen, id);
            if ids.len() >= cap {
                break;
            }
        }
    }
    if ids.len() < cap {
        let mut stmt =
            conn.prepare("SELECT asset_id FROM embeddings ORDER BY created_at DESC LIMIT ?1")?;
        let rows = stmt.query_map(params![limit], |row| row.get::<_, String>(0))?;
        for row in rows {
            push_unique(&mut ids, &mut seen, row?);
            if ids.len() >= cap {
                break;
            }
        }
    }
    ids.truncate(cap);
    load_embeddings_for(conn, &ids)
}

fn load_embeddings_for(conn: &Connection, ids: &[String]) -> DbResult<Vec<(String, Vec<f32>)>> {
    let mut out = Vec::new();
    for chunk in ids.chunks(400) {
        if chunk.is_empty() {
            continue;
        }
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT asset_id, vector, vector_json FROM embeddings WHERE asset_id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let params = chunk.iter().map(|id| id as &dyn ToSql).collect::<Vec<_>>();
        let rows = stmt.query_map(rusqlite::params_from_iter(params), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<Vec<u8>>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (id, blob, json) = row?;
            let vector = decode_embedding(blob, &json);
            if !vector.is_empty() {
                out.push((id, vector));
            }
        }
    }
    Ok(out)
}

pub fn get_embedding(conn: &Connection, asset_id: &str) -> DbResult<Option<(String, Vec<f32>)>> {
    let row = conn
        .query_row(
            "SELECT model, vector, vector_json FROM embeddings WHERE asset_id = ?1",
            params![asset_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<Vec<u8>>>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((model, blob, json)) = row else {
        return Ok(None);
    };
    Ok(Some((model, decode_embedding(blob, &json))))
}

pub fn list_embeddings(conn: &Connection) -> DbResult<Vec<(String, Vec<f32>)>> {
    let mut stmt = conn.prepare("SELECT asset_id, vector, vector_json FROM embeddings")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<Vec<u8>>>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, blob, json) = row?;
        out.push((id, decode_embedding(blob, &json)));
    }
    Ok(out)
}

pub fn get_assets_by_ids(conn: &Connection, ids: &[String]) -> DbResult<Vec<Asset>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut found = HashMap::new();
    for chunk in ids.chunks(400) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("{ASSET_SELECT} WHERE id IN ({placeholders})");
        let mut stmt = conn.prepare(&sql)?;
        let params = chunk.iter().map(|id| id as &dyn ToSql).collect::<Vec<_>>();
        let rows = stmt.query_map(rusqlite::params_from_iter(params), map_asset_row)?;
        for row in rows {
            let asset = row?;
            found.insert(asset.id.clone(), asset);
        }
    }
    let mut out = ids
        .iter()
        .filter_map(|id| found.remove(id))
        .collect::<Vec<_>>();
    attach_tags(conn, &mut out)?;
    Ok(out)
}

pub fn get_asset(conn: &Connection, id: &str) -> DbResult<Option<Asset>> {
    let asset = conn
        .query_row(
            &format!("{ASSET_SELECT} WHERE id = ?1"),
            params![id],
            map_asset_row,
        )
        .optional()?;
    let Some(mut asset) = asset else {
        return Ok(None);
    };
    attach_tags(conn, std::slice::from_mut(&mut asset))?;
    Ok(Some(asset))
}

/// 返回 (stored_path, thumb_path) 便于删文件。
pub fn delete_asset(
    conn: &Connection,
    asset_id: &str,
) -> DbResult<Option<(String, Option<String>)>> {
    let paths: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT stored_path, thumb_path FROM assets WHERE id = ?1",
            params![asset_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some(paths) = paths else {
        return Ok(None);
    };

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM folder_items WHERE kind = 'asset' AND item_ref = ?1",
        params![asset_id],
    )?;
    tx.execute(
        "DELETE FROM asset_tags WHERE asset_id = ?1",
        params![asset_id],
    )?;
    tx.execute(
        "DELETE FROM embeddings WHERE asset_id = ?1",
        params![asset_id],
    )?;
    tx.execute(
        "DELETE FROM assets_fts WHERE asset_id = ?1",
        params![asset_id],
    )?;
    tx.execute("DELETE FROM assets WHERE id = ?1", params![asset_id])?;
    tx.commit()?;
    log::info!(target: "inspirex", "delete_asset id={} stored={}", asset_id, paths.0);
    Ok(Some(paths))
}

pub fn list_asset_stores(conn: &Connection) -> DbResult<Vec<(String, String, String)>> {
    let mut stmt =
        conn.prepare("SELECT id, COALESCE(source_kind, 'local'), stored_path FROM assets")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn set_stored_path(conn: &Connection, asset_id: &str, stored_path: &str) -> DbResult<()> {
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE assets SET stored_path = ?2, updated_at = ?3 WHERE id = ?1",
        params![asset_id, stored_path, now],
    )?;
    Ok(())
}

pub fn update_collect_notes(conn: &Connection, source_url: &str, notes: &str) -> DbResult<usize> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut stmt = conn.prepare(
        "SELECT id, filename, COALESCE(source_url, '') FROM assets WHERE source_kind = 'collect' AND source_url = ?1",
    )?;
    let rows = stmt
        .query_map(params![source_url], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (id, filename, url) in &rows {
        conn.execute(
            "UPDATE assets SET notes = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, notes, now],
        )?;
        conn.execute("DELETE FROM assets_fts WHERE asset_id = ?1", params![id])?;
        conn.execute(
            "INSERT INTO assets_fts (asset_id, filename, notes, source_url, tags) VALUES (?1,?2,?3,?4,'')",
            params![id, filename, notes, url],
        )?;
    }
    Ok(rows.len())
}

pub fn update_asset_meta(
    conn: &Connection,
    asset_id: &str,
    folder_id: Option<Option<String>>,
    source_url: Option<String>,
    notes: Option<String>,
) -> DbResult<()> {
    let now = chrono::Utc::now().to_rfc3339();
    if let Some(fid) = folder_id {
        conn.execute(
            "UPDATE assets SET folder_id = ?2, updated_at = ?3 WHERE id = ?1",
            params![asset_id, fid, now],
        )?;
        if let Some(ref folder) = fid {
            add_folder_items(conn, folder, &[("asset".to_string(), asset_id.to_string())])?;
        }
    }
    if let Some(url) = source_url {
        conn.execute(
            "UPDATE assets SET source_url = ?2, updated_at = ?3 WHERE id = ?1",
            params![asset_id, url, now],
        )?;
    }
    if let Some(n) = notes {
        conn.execute(
            "UPDATE assets SET notes = ?2, updated_at = ?3 WHERE id = ?1",
            params![asset_id, n, now],
        )?;
    }
    refresh_fts(conn, asset_id)?;
    Ok(())
}

fn refresh_fts(conn: &Connection, asset_id: &str) -> DbResult<()> {
    let (filename, notes, source_url): (String, Option<String>, Option<String>) = conn.query_row(
        "SELECT filename, notes, source_url FROM assets WHERE id = ?1",
        params![asset_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let tags = load_tags_for(conn, asset_id)?.join(" ");
    conn.execute(
        "DELETE FROM assets_fts WHERE asset_id = ?1",
        params![asset_id],
    )?;
    conn.execute(
        "INSERT INTO assets_fts (asset_id, filename, notes, source_url, tags) VALUES (?1,?2,?3,?4,?5)",
        params![
            asset_id,
            filename,
            notes.unwrap_or_default(),
            source_url.unwrap_or_default(),
            tags
        ],
    )?;
    Ok(())
}

pub fn list_assets_by_tag(conn: &Connection, tag: &str, limit: i64) -> DbResult<Vec<Asset>> {
    let mut stmt = conn.prepare(&format!(
        r#"{ASSET_SELECT}
           WHERE id IN (
             SELECT at.asset_id FROM asset_tags at
             JOIN tags t ON t.id = at.tag_id
             WHERE t.name = ?1
           )
           ORDER BY created_at DESC LIMIT ?2"#
    ))?;
    let rows = stmt.query_map(params![tag, limit], map_asset_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    attach_tags(conn, &mut out)?;
    Ok(out)
}

/// 列出带主色的素材，供颜色距离排序。
pub fn list_assets_with_color(conn: &Connection, limit: i64) -> DbResult<Vec<(Asset, String)>> {
    let mut stmt = conn.prepare(&format!(
        r#"{ASSET_SELECT}
           WHERE dominant_color IS NOT NULL AND dominant_color != ''
           ORDER BY created_at DESC LIMIT ?1"#
    ))?;
    let rows = stmt.query_map(params![limit], map_asset_row)?;
    let mut assets = Vec::new();
    for row in rows {
        assets.push(row?);
    }
    attach_tags(conn, &mut assets)?;
    Ok(assets
        .into_iter()
        .map(|asset| {
            let color = asset.dominant_color.clone().unwrap_or_default();
            (asset, color)
        })
        .collect())
}

pub fn insert_pipeline_run(
    conn: &Connection,
    run_id: &str,
    kind: &str,
    status: &str,
    detail: &str,
    now: &str,
) -> DbResult<()> {
    conn.execute(
        "INSERT INTO pipeline_runs (run_id, kind, status, detail, created_at) VALUES (?1,?2,?3,?4,?5)",
        params![run_id, kind, status, detail, now],
    )?;
    Ok(())
}

fn map_source(row: &rusqlite::Row<'_>) -> rusqlite::Result<Source> {
    Ok(Source {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        url: row.get(3)?,
        interval_min: row.get(4)?,
        folder_id: row.get(5)?,
        enabled: row.get::<_, i64>(6)? != 0,
        last_run_at: row.get(7)?,
        last_error: row.get(8)?,
        created_at: row.get(9)?,
    })
}

const SOURCE_SELECT: &str = r#"
    SELECT id, name, kind, url, interval_min, folder_id, enabled, last_run_at, last_error, created_at
    FROM sources
"#;

pub fn insert_source(conn: &Connection, source: &Source) -> DbResult<()> {
    conn.execute(
        r#"INSERT INTO sources (
            id, name, kind, url, interval_min, folder_id, enabled,
            last_run_at, last_error, created_at
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"#,
        params![
            source.id,
            source.name,
            source.kind,
            source.url,
            source.interval_min,
            source.folder_id,
            source.enabled as i64,
            source.last_run_at,
            source.last_error,
            source.created_at
        ],
    )?;
    Ok(())
}

pub fn insert_collect(conn: &Connection, row: &CollectArchive) -> DbResult<()> {
    conn.execute(
        r#"INSERT INTO collects (id, url, kind, imported, skipped, error, run_id, created_at)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8)"#,
        params![
            row.id,
            row.url,
            row.kind,
            row.imported,
            row.skipped,
            row.error,
            row.run_id,
            row.created_at
        ],
    )?;
    Ok(())
}

pub fn list_collects(conn: &Connection, limit: i64) -> DbResult<Vec<CollectArchive>> {
    let mut stmt = conn.prepare(
        r#"SELECT id, url, kind, imported, skipped, error, run_id, created_at
           FROM collects ORDER BY created_at DESC LIMIT ?1"#,
    )?;
    let rows = stmt.query_map(params![limit], |row| {
        Ok(CollectArchive {
            id: row.get(0)?,
            url: row.get(1)?,
            kind: row.get(2)?,
            imported: row.get(3)?,
            skipped: row.get(4)?,
            error: row.get(5)?,
            run_id: row.get(6)?,
            created_at: row.get(7)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn list_sources(conn: &Connection) -> DbResult<Vec<Source>> {
    let mut stmt = conn.prepare(&format!("{SOURCE_SELECT} ORDER BY created_at DESC"))?;
    let rows = stmt.query_map([], map_source)?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn get_source(conn: &Connection, id: &str) -> DbResult<Option<Source>> {
    conn.query_row(
        &format!("{SOURCE_SELECT} WHERE id = ?1"),
        params![id],
        map_source,
    )
    .optional()
    .map_err(Into::into)
}

pub fn delete_source(conn: &Connection, id: &str) -> DbResult<bool> {
    let n = conn.execute("DELETE FROM sources WHERE id = ?1", params![id])?;
    Ok(n > 0)
}

pub fn set_source_enabled(conn: &Connection, id: &str, enabled: bool) -> DbResult<()> {
    conn.execute(
        "UPDATE sources SET enabled = ?2 WHERE id = ?1",
        params![id, enabled as i64],
    )?;
    Ok(())
}

pub fn update_source_run(
    conn: &Connection,
    id: &str,
    last_run_at: &str,
    last_error: Option<&str>,
) -> DbResult<()> {
    conn.execute(
        "UPDATE sources SET last_run_at = ?2, last_error = ?3 WHERE id = ?1",
        params![id, last_run_at, last_error],
    )?;
    Ok(())
}

fn parse_output_paths(raw: Option<String>) -> Vec<String> {
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn output_paths_json(paths: &[String]) -> String {
    serde_json::to_string(paths).unwrap_or_else(|_| "[]".into())
}

fn map_gen_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<GenJob> {
    let output_raw: Option<String> = row.get(13)?;
    Ok(GenJob {
        id: row.get(0)?,
        prompt: row.get(1)?,
        n: row.get(2)?,
        size: row.get(3)?,
        provider: row.get(4)?,
        model: row.get(5)?,
        status: row.get(6)?,
        folder_id: row.get(7)?,
        error: row.get(8)?,
        run_id: row.get(9)?,
        imported: row.get(10)?,
        created_at: row.get(11)?,
        finished_at: row.get(12)?,
        output_paths: parse_output_paths(output_raw),
    })
}

const GEN_JOB_SELECT: &str = r#"
    SELECT id, prompt, n, size, provider, model, status, folder_id, error, run_id,
           imported, created_at, finished_at, output_paths
    FROM gen_jobs
"#;

pub fn insert_gen_job(conn: &Connection, job: &GenJob) -> DbResult<()> {
    conn.execute(
        r#"INSERT INTO gen_jobs (
            id, prompt, n, size, provider, model, status, folder_id, error, run_id,
            imported, created_at, finished_at, output_paths
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)"#,
        params![
            job.id,
            job.prompt,
            job.n,
            job.size,
            job.provider,
            job.model,
            job.status,
            job.folder_id,
            job.error,
            job.run_id,
            job.imported,
            job.created_at,
            job.finished_at,
            output_paths_json(&job.output_paths)
        ],
    )?;
    Ok(())
}

pub fn update_gen_job(conn: &Connection, job: &GenJob) -> DbResult<()> {
    conn.execute(
        r#"UPDATE gen_jobs SET
            status = ?2, error = ?3, run_id = ?4, imported = ?5, finished_at = ?6,
            output_paths = ?7, folder_id = ?8
         WHERE id = ?1"#,
        params![
            job.id,
            job.status,
            job.error,
            job.run_id,
            job.imported,
            job.finished_at,
            output_paths_json(&job.output_paths),
            job.folder_id
        ],
    )?;
    Ok(())
}

pub fn list_gen_jobs(conn: &Connection, limit: i64) -> DbResult<Vec<GenJob>> {
    let mut stmt = conn.prepare(&format!(
        "{GEN_JOB_SELECT} ORDER BY created_at DESC LIMIT ?1"
    ))?;
    let rows = stmt.query_map(params![limit], map_gen_job)?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn get_gen_job(conn: &Connection, id: &str) -> DbResult<Option<GenJob>> {
    conn.query_row(
        &format!("{GEN_JOB_SELECT} WHERE id = ?1"),
        params![id],
        map_gen_job,
    )
    .optional()
    .map_err(Into::into)
}

const PROMPT_PRESET_SELECT: &str = r#"
    SELECT id, name, body, image_path, category_id, created_at, updated_at, source_kind, source_uid
    FROM prompt_presets
"#;

fn map_prompt_preset(row: &rusqlite::Row<'_>) -> rusqlite::Result<PromptPreset> {
    let source_kind: String = row.get(7)?;
    Ok(PromptPreset {
        id: row.get(0)?,
        name: row.get(1)?,
        body: row.get(2)?,
        image_path: row.get(3)?,
        category_id: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        source_kind: if source_kind.trim().is_empty() {
            "local".into()
        } else {
            source_kind
        },
        source_uid: row.get(8)?,
    })
}

pub fn insert_prompt_preset(conn: &Connection, preset: &PromptPreset) -> DbResult<()> {
    let kind = if preset.source_kind.trim().is_empty() {
        "local"
    } else {
        preset.source_kind.trim()
    };
    conn.execute(
        r#"INSERT INTO prompt_presets (id, name, body, image_path, category_id, created_at, updated_at, source_kind, source_uid)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)"#,
        params![
            preset.id,
            preset.name,
            preset.body,
            preset.image_path,
            preset.category_id,
            preset.created_at,
            preset.updated_at,
            kind,
            preset.source_uid
        ],
    )?;
    Ok(())
}

pub fn list_prompt_presets(conn: &Connection) -> DbResult<Vec<PromptPreset>> {
    let mut stmt = conn.prepare(&format!("{PROMPT_PRESET_SELECT} ORDER BY updated_at DESC"))?;
    let rows = stmt.query_map([], map_prompt_preset)?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn get_prompt_preset(conn: &Connection, id: &str) -> DbResult<Option<PromptPreset>> {
    conn.query_row(
        &format!("{PROMPT_PRESET_SELECT} WHERE id = ?1"),
        params![id],
        map_prompt_preset,
    )
    .optional()
    .map_err(Into::into)
}

pub fn update_prompt_preset(conn: &Connection, preset: &PromptPreset) -> DbResult<bool> {
    let n = conn.execute(
        "UPDATE prompt_presets SET name = ?2, body = ?3, image_path = ?4, category_id = ?5, updated_at = ?6, source_kind = ?7, source_uid = ?8 WHERE id = ?1",
        params![
            preset.id,
            preset.name,
            preset.body,
            preset.image_path,
            preset.category_id,
            preset.updated_at,
            if preset.source_kind.trim().is_empty() {
                "local"
            } else {
                preset.source_kind.trim()
            },
            preset.source_uid
        ],
    )?;
    Ok(n > 0)
}

pub fn delete_prompt_preset(conn: &Connection, id: &str) -> DbResult<bool> {
    let n = conn.execute("DELETE FROM prompt_presets WHERE id = ?1", params![id])?;
    Ok(n > 0)
}

const PROMPT_CATEGORY_SELECT: &str = r#"
    SELECT id, name, created_at,
           (SELECT COUNT(*) FROM prompt_presets p WHERE p.category_id = prompt_categories.id),
           source_key
    FROM prompt_categories
"#;

fn map_prompt_category(row: &rusqlite::Row<'_>) -> rusqlite::Result<PromptCategory> {
    Ok(PromptCategory {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        item_count: row.get(3)?,
        source_key: row.get(4)?,
    })
}

pub fn insert_prompt_category(conn: &Connection, cat: &PromptCategory) -> DbResult<()> {
    conn.execute(
        "INSERT INTO prompt_categories (id, name, created_at, source_key) VALUES (?1,?2,?3,?4)",
        params![cat.id, cat.name, cat.created_at, cat.source_key],
    )?;
    Ok(())
}

pub fn list_prompt_categories(conn: &Connection) -> DbResult<Vec<PromptCategory>> {
    let mut stmt = conn.prepare(&format!("{PROMPT_CATEGORY_SELECT} ORDER BY created_at ASC"))?;
    let rows = stmt.query_map([], map_prompt_category)?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn get_prompt_category(conn: &Connection, id: &str) -> DbResult<Option<PromptCategory>> {
    conn.query_row(
        &format!("{PROMPT_CATEGORY_SELECT} WHERE id = ?1"),
        params![id],
        map_prompt_category,
    )
    .optional()
    .map_err(Into::into)
}

pub fn delete_prompt_category(conn: &Connection, id: &str) -> DbResult<bool> {
    conn.execute(
        "UPDATE prompt_presets SET category_id = NULL WHERE category_id = ?1",
        params![id],
    )?;
    let n = conn.execute("DELETE FROM prompt_categories WHERE id = ?1", params![id])?;
    Ok(n > 0)
}

pub fn get_prompt_category_by_source_key(
    conn: &Connection,
    source_key: &str,
) -> DbResult<Option<PromptCategory>> {
    conn.query_row(
        &format!("{PROMPT_CATEGORY_SELECT} WHERE source_key = ?1"),
        params![source_key],
        map_prompt_category,
    )
    .optional()
    .map_err(Into::into)
}

pub fn update_prompt_category_name(conn: &Connection, id: &str, name: &str) -> DbResult<bool> {
    let n = conn.execute(
        "UPDATE prompt_categories SET name = ?2 WHERE id = ?1",
        params![id, name],
    )?;
    Ok(n > 0)
}

pub fn get_prompt_preset_by_source_uid(
    conn: &Connection,
    source_uid: &str,
) -> DbResult<Option<PromptPreset>> {
    conn.query_row(
        &format!("{PROMPT_PRESET_SELECT} WHERE source_uid = ?1"),
        params![source_uid],
        map_prompt_preset,
    )
    .optional()
    .map_err(Into::into)
}

pub fn list_prompt_source_uids(conn: &Connection, source_kind: &str) -> DbResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT source_uid FROM prompt_presets WHERE source_kind = ?1 AND source_uid IS NOT NULL AND source_uid != ''",
    )?;
    let rows = stmt.query_map(params![source_kind], |row| row.get::<_, String>(0))?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

pub fn delete_prompt_preset_by_source_uid(conn: &Connection, source_uid: &str) -> DbResult<bool> {
    let n = conn.execute(
        "DELETE FROM prompt_presets WHERE source_uid = ?1",
        params![source_uid],
    )?;
    Ok(n > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn migrate_and_count() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("t.db");
        let conn = open_db(&db).unwrap();
        assert_eq!(asset_count(&conn).unwrap(), 0);
        assert!(list_sources(&conn).unwrap().is_empty());
        assert!(list_gen_jobs(&conn, 10).unwrap().is_empty());
        assert!(list_prompt_presets(&conn).unwrap().is_empty());
    }

    #[test]
    fn prompt_preset_crud() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("t.db");
        let conn = open_db(&db).unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let preset = PromptPreset {
            id: "p1".into(),
            name: "暖色静物".into(),
            body: "暖色陶罐静物，侧光，胶片质感".into(),
            image_path: Some("/tmp/ref.jpg".into()),
            category_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            source_kind: "local".into(),
            source_uid: None,
        };
        insert_prompt_preset(&conn, &preset).unwrap();
        let listed = list_prompt_presets(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "暖色静物");
        assert_eq!(listed[0].image_path.as_deref(), Some("/tmp/ref.jpg"));
        let updated = PromptPreset {
            body: "暖色陶罐静物，侧光".into(),
            image_path: Some("/tmp/ref2.jpg".into()),
            updated_at: chrono::Utc::now().to_rfc3339(),
            ..preset.clone()
        };
        update_prompt_preset(&conn, &updated).unwrap();
        let got = get_prompt_preset(&conn, "p1").unwrap().unwrap();
        assert_eq!(got.body, "暖色陶罐静物，侧光");
        assert_eq!(got.image_path.as_deref(), Some("/tmp/ref2.jpg"));
        assert!(delete_prompt_preset(&conn, "p1").unwrap());
        assert!(list_prompt_presets(&conn).unwrap().is_empty());
    }

    #[test]
    fn prompt_category_crud_and_bind() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("t.db");
        let conn = open_db(&db).unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let cat = PromptCategory {
            id: "c1".into(),
            name: "静物".into(),
            created_at: now.clone(),
            item_count: 0,
            source_key: None,
        };
        insert_prompt_category(&conn, &cat).unwrap();
        let preset = PromptPreset {
            id: "p1".into(),
            name: "暖色".into(),
            body: "暖色陶罐".into(),
            image_path: None,
            category_id: Some("c1".into()),
            created_at: now.clone(),
            updated_at: now,
            source_kind: "local".into(),
            source_uid: None,
        };
        insert_prompt_preset(&conn, &preset).unwrap();
        let listed = list_prompt_categories(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "静物");
        assert_eq!(listed[0].item_count, 1);
        assert!(delete_prompt_category(&conn, "c1").unwrap());
        let unbound = get_prompt_preset(&conn, "p1").unwrap().unwrap();
        assert!(unbound.category_id.is_none());
        assert!(list_prompt_categories(&conn).unwrap().is_empty());
    }

    #[test]
    fn virtual_folder_items_no_copy() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("t.db");
        let conn = open_db(&db).unwrap();
        let folder = Folder {
            id: "f1".into(),
            name: "灵感".into(),
            parent_id: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            item_count: 0,
        };
        insert_folder(&conn, &folder).unwrap();
        let n = add_folder_items(
            &conn,
            "f1",
            &[("path".into(), "/Volumes/Disk/a.jpg".into())],
        )
        .unwrap();
        assert_eq!(n, 1);
        let dup = add_folder_items(
            &conn,
            "f1",
            &[("path".into(), "/Volumes/Disk/a.jpg".into())],
        )
        .unwrap();
        assert_eq!(dup, 0);
        let listed = list_folders(&conn).unwrap();
        assert_eq!(listed[0].item_count, 1);
        let items = list_folder_items(&conn, "f1").unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "path");
        let removed = remove_folder_items(
            &conn,
            "f1",
            &[("path".into(), "/Volumes/Disk/a.jpg".into())],
        )
        .unwrap();
        assert_eq!(removed, 1);
        add_folder_items(&conn, "f1", &[("path".into(), "/tmp/b.png".into())]).unwrap();
        let (unlinked, deleted) = delete_folder(&conn, "f1").unwrap();
        assert_eq!(unlinked, 0);
        assert_eq!(deleted, 1);
        assert!(list_folder_items(&conn, "f1").unwrap().is_empty());
        assert!(list_folders(&conn).unwrap().is_empty());
    }

    fn insert_sample(conn: &Connection, id: &str, filename: &str, source_kind: &str, now: &str) {
        insert_asset(
            conn,
            id,
            filename,
            None,
            &format!("files/{id}.jpg"),
            Some("image/jpeg"),
            Some(10),
            id,
            None,
            None,
            None,
            source_kind,
            None,
            now,
        )
        .unwrap();
    }

    #[test]
    fn list_filters_use_columns_and_tags_load_together() {
        let dir = tempdir().unwrap();
        let conn = open_db(&dir.path().join("t.db")).unwrap();
        let now = "2026-12-17T00:00:00Z";
        insert_sample(&conn, "a", "chair.jpg", "local", now);
        insert_sample(&conn, "b", "lamp.jpg", "collect", now);
        set_asset_tags(&conn, "a", &["椅子".into(), "红".into()]).unwrap();
        set_asset_tags(&conn, "b", &["灯".into()]).unwrap();

        let local = list_assets_ex(&conn, None, Some("local"), None, 10).unwrap();
        assert_eq!(local.len(), 1);
        assert_eq!(local[0].id, "a");
        assert_eq!(local[0].tags, vec!["椅子".to_string(), "红".to_string()]);

        let one = get_asset(&conn, "b").unwrap().unwrap();
        assert_eq!(one.tags, vec!["灯".to_string()]);

        let indexes: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'",
                )
                .unwrap();
            let rows = stmt.query_map([], |row| row.get(0)).unwrap();
            rows.filter_map(|row| row.ok()).collect()
        };
        for name in [
            "idx_assets_content_hash",
            "idx_assets_created",
            "idx_assets_source_created",
            "idx_assets_folder_created",
            "idx_asset_tags_tag",
            "idx_embeddings_created",
        ] {
            assert!(indexes.iter().any(|index| index == name), "{name}");
        }
    }

    #[test]
    fn embedding_blob_roundtrip_and_json_backfill() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("t.db");
        let conn = open_db(&path).unwrap();
        let now = "2026-12-17T00:00:00Z";
        upsert_embedding(&conn, "new", &[0.5, -1.0, 2.0], "mock", now).unwrap();
        let (_, vector) = get_embedding(&conn, "new").unwrap().unwrap();
        assert_eq!(vector, vec![0.5, -1.0, 2.0]);
        let stored_json: String = conn
            .query_row(
                "SELECT vector_json FROM embeddings WHERE asset_id = 'new'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_json, "[]");
        drop(conn);

        let legacy = Connection::open(&path).unwrap();
        legacy
            .execute(
                "INSERT INTO embeddings (asset_id, dim, vector_json, model, created_at)
                 VALUES ('old', 2, '[1.0, 0.25]', 'legacy', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        drop(legacy);

        let conn = open_db(&path).unwrap();
        let (model, vector) = get_embedding(&conn, "old").unwrap().unwrap();
        assert_eq!(model, "legacy");
        assert_eq!(vector, vec![1.0, 0.25]);
        let stored_json: String = conn
            .query_row(
                "SELECT vector_json FROM embeddings WHERE asset_id = 'old'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_json, "[]");
    }

    #[test]
    fn clip_candidates_prefer_text_match_and_stay_capped() {
        let dir = tempdir().unwrap();
        let conn = open_db(&dir.path().join("t.db")).unwrap();
        insert_sample(
            &conn,
            "hit",
            "red-chair.jpg",
            "local",
            "2026-01-01T00:00:00Z",
        );
        insert_sample(&conn, "new", "other.jpg", "local", "2026-12-01T00:00:00Z");
        insert_sample(&conn, "old", "plain.jpg", "local", "2020-01-01T00:00:00Z");
        upsert_embedding(&conn, "hit", &[1.0, 0.0], "mock", "2026-01-01T00:00:00Z").unwrap();
        upsert_embedding(&conn, "new", &[0.0, 1.0], "mock", "2026-12-01T00:00:00Z").unwrap();
        upsert_embedding(&conn, "old", &[0.0, 0.0], "mock", "2020-01-01T00:00:00Z").unwrap();

        let capped = clip_candidate_embeddings(&conn, "red chair", 1).unwrap();
        assert_eq!(capped.len(), 1);
        assert_eq!(capped[0].0, "hit");

        let filled = clip_candidate_embeddings(&conn, "nomatch", 2).unwrap();
        let mut ids = filled.into_iter().map(|(id, _)| id).collect::<Vec<_>>();
        ids.sort();
        assert_eq!(ids, vec!["hit".to_string(), "new".to_string()]);
    }
}
