//! 本机 MCP：其他智能体通过 `POST /mcp` 查找相片、下载和收藏链接。
//! 配置只认 `mcp.json`。环境变量不能盖回已保存的开关和 Token。

use crate::db;
use crate::ingest::allow_read_path;
use crate::library::AppState;
use crate::pipeline::{guess_mime, is_image};
use crate::rpc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tiny_http::{Header, Method, Request, Response, StatusCode};
use uuid::Uuid;

const TICKET_TTL_SECS: i64 = 600;
const PROTOCOL: &str = "2025-03-26";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpFile {
    enabled: bool,
    token: String,
}

#[derive(Debug, Clone)]
struct Ticket {
    path: PathBuf,
    mime: String,
    exp: i64,
}

pub struct McpState {
    pub enabled: bool,
    pub token: String,
    pub config_path: PathBuf,
    tickets: HashMap<String, Ticket>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpView {
    pub enabled: bool,
    pub token: String,
    pub endpoint: String,
    pub config_path: String,
    pub snippet: String,
    pub tools: Vec<McpToolInfo>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct McpPatch {
    pub enabled: Option<bool>,
    pub rotate_token: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct SearchArgs {
    text: Option<String>,
    tag: Option<String>,
    color_hex: Option<String>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DownloadArgs {
    asset_id: Option<String>,
    path: Option<String>,
    dest: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct CollectArgs {
    url: Option<String>,
}

impl McpState {
    pub fn open_default() -> Self {
        let path = config_file();
        match load_or_create(&path) {
            Ok(file) => Self::from_file(path, file),
            Err(e) => {
                log::error!(target: "inspirex", "mcp_config_open err={}", e);
                Self {
                    enabled: false,
                    token: new_token(),
                    config_path: path,
                    tickets: HashMap::new(),
                }
            }
        }
    }

    pub fn for_test(config_path: PathBuf) -> Self {
        Self {
            enabled: true,
            token: "test-mcp-token".into(),
            config_path,
            tickets: HashMap::new(),
        }
    }

    fn from_file(path: PathBuf, file: McpFile) -> Self {
        Self {
            enabled: file.enabled,
            token: file.token,
            config_path: path,
            tickets: HashMap::new(),
        }
    }
}

pub fn config_file() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("InspireX")
        .join("mcp.json")
}

pub(crate) fn load_or_create(path: &Path) -> Result<McpFile, String> {
    if path.exists() {
        let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let mut file: McpFile = serde_json::from_str(&text).map_err(|e| format!("mcp.json: {e}"))?;
        if file.token.trim().is_empty() {
            file.token = new_token();
            save_file(path, &file)?;
        }
        return Ok(file);
    }
    let file = McpFile {
        enabled: false,
        token: new_token(),
    };
    save_file(path, &file)?;
    log::info!(
        target: "inspirex",
        "mcp_config_create path={} enabled=false",
        path.display()
    );
    Ok(file)
}

pub fn view(state: &AppState) -> McpView {
    let guard = state.mcp.read();
    view_of(state.ingest_port, &guard)
}

pub fn apply(state: &AppState, patch: McpPatch) -> Result<McpView, String> {
    let (enabled, token, path) = {
        let guard = state.mcp.read();
        (
            guard.enabled,
            guard.token.clone(),
            guard.config_path.clone(),
        )
    };
    let enabled = patch.enabled.unwrap_or(enabled);
    let rotated = patch.rotate_token.unwrap_or(false);
    let token = if rotated { new_token() } else { token };
    save_file(&path, &McpFile { enabled, token: token.clone() })?;
    let shown = {
        let mut guard = state.mcp.write();
        guard.enabled = enabled;
        guard.token = token;
        if rotated {
            guard.tickets.clear();
        }
        view_of(state.ingest_port, &guard)
    };
    log::info!(
        target: "inspirex",
        "mcp_settings_save enabled={} rotated={} path={}",
        shown.enabled,
        rotated,
        path.display()
    );
    Ok(shown)
}

pub fn handle_http(state: &AppState, mut request: Request) {
    let method = request.method().clone();
    let url = request.url().to_string();
    let path = url.split('?').next().unwrap_or(&url).to_string();
    let bearer = bearer_of(&request);

    if path == "/mcp/file" {
        let response = if method != Method::Get {
            json_response(405, r#"{"ok":false,"error":"下载只接受 GET"}"#)
        } else {
            match file_download(state, &url, bearer.as_deref()) {
                Ok(resp) => resp,
                Err((status, msg)) => json_response(status, &json_err(&msg)),
            }
        };
        let _ = request.respond(response);
        return;
    }

    if path != "/mcp" {
        let _ = request.respond(json_response(404, &err_body(None, -32601, "未知路径")));
        return;
    }

    match method {
        Method::Post => {
            let mut body = String::new();
            if let Err(e) = request.as_reader().read_to_string(&mut body) {
                let _ = request.respond(json_response(400, &err_body(None, -32700, &e.to_string())));
                return;
            }
            let (status, payload) = dispatch_body(state, &body, bearer.as_deref());
            if status == 202 {
                let _ = request.respond(empty_response(202));
            } else {
                let _ = request.respond(json_response(status, &payload));
            }
        }
        Method::Get => {
            let _ = request.respond(json_response(
                405,
                &err_body(None, -32000, "本服务只接受 POST，没有 SSE 会话"),
            ));
        }
        Method::Delete => {
            log::info!(target: "inspirex", "mcp_session_delete stateless=true");
            let _ = request.respond(empty_response(204));
        }
        _ => {
            let _ = request.respond(json_response(405, &err_body(None, -32000, "不支持的方法")));
        }
    }
}

pub fn dispatch_body(state: &AppState, body: &str, bearer: Option<&str>) -> (u16, String) {
    let value: Value = match serde_json::from_str::<Value>(body) {
        Ok(v) if v.is_object() => v,
        Ok(_) => return (400, err_body(None, -32600, "需要一条 JSON-RPC 请求")),
        Err(_) => return (400, err_body(None, -32700, "JSON 无法解析")),
    };
    let id = value.get("id").cloned().filter(|v| !v.is_null());
    if let Some((status, payload)) = reject(state, bearer, id.as_ref()) {
        return (status, payload);
    }
    let Some(id) = id else {
        return (202, String::new());
    };
    let method = value.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    log::info!(target: "inspirex", "mcp_rpc method={}", method);
    let result = match method {
        "initialize" => Ok(initialize_result(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_schemas() })),
        "tools/call" => Ok(call_tool(state, &params)),
        _ => Err(err_body(Some(&id), -32601, "未知方法")),
    };
    match result {
        Ok(result) => (200, ok_body(&id, result)),
        Err(payload) => (200, payload),
    }
}

pub fn resolve_ticket(state: &AppState, ticket: &str) -> Result<PathBuf, String> {
    open_ticket(state, ticket).map(|item| item.path)
}

fn open_ticket(state: &AppState, ticket: &str) -> Result<Ticket, String> {
    let now = unix_now();
    let mut guard = state.mcp.write();
    guard.tickets.retain(|_, item| item.exp > now);
    guard
        .tickets
        .get(ticket)
        .cloned()
        .ok_or_else(|| "下载地址已失效".into())
}

fn file_download(
    state: &AppState,
    url: &str,
    bearer: Option<&str>,
) -> Result<Response<Cursor<Vec<u8>>>, (u16, String)> {
    if let Some((status, payload)) = reject(state, bearer, None) {
        let msg = serde_json::from_str::<Value>(&payload)
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
            .unwrap_or_else(|| "MCP 拒绝访问".into());
        return Err((status, msg));
    }
    let ticket = query_param(url, "ticket").unwrap_or_default();
    let ticket = open_ticket(state, &ticket).map_err(|e| (404, e))?;
    let path = ticket.path;
    let bytes = std::fs::read(&path).map_err(|e| (404, format!("读文件失败: {e}")))?;
    let mime = if ticket.mime.is_empty() {
        guess_mime(&path).unwrap_or("application/octet-stream")
    } else {
        ticket.mime.as_str()
    };
    log::info!(
        target: "inspirex",
        "mcp_file bytes={} mime={}",
        bytes.len(),
        mime
    );
    let len = bytes.len();
    let mut headers = cors_headers();
    headers.retain(|h| !h.field.as_str().as_str().eq_ignore_ascii_case("Content-Type"));
    headers.push(Header::from_bytes(b"Content-Type", mime.as_bytes()).unwrap());
    headers.push(
        Header::from_bytes(b"Content-Disposition", b"attachment").unwrap(),
    );
    Ok(Response::new(
        StatusCode(200),
        headers,
        Cursor::new(bytes),
        Some(len),
        None,
    ))
}

fn call_tool(state: &AppState, params: &Value) -> Value {
    let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
    log::info!(target: "inspirex", "mcp_tool name={}", name);
    let outcome = match name {
        "search_photos" => search_photos(state, &args).map(|v| tool_ok(v)),
        "download_photo" => download_photo(state, &args).map(|v| tool_ok(v)),
        "collect_link" => collect_link(state, &args).map(|v| tool_ok(v)),
        _ => Ok(tool_err(format!("未知工具: {name}"))),
    };
    match outcome {
        Ok(v) => v,
        Err(e) => tool_err(e),
    }
}

fn search_photos(state: &AppState, args: &Value) -> Result<Value, String> {
    let args: SearchArgs = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
    let limit = args.limit.unwrap_or(20).clamp(1, 100);
    let text = args.text.unwrap_or_default();
    let tag = args.tag.unwrap_or_default();
    let color = args.color_hex.unwrap_or_default();
    let found = rpc::search_assets(
        state,
        crate::models::SearchQuery {
            text: Some(text.clone()),
            folder_id: None,
            tag: Some(tag.clone()),
            color_hex: Some(color.clone()),
            use_clip: false,
            limit: Some(limit),
        },
    )?;
    let mut assets = Vec::new();
    for asset in found {
        let path = abs_stored(state, &asset.stored_path);
        let mime = asset.mime.clone().unwrap_or_default();
        if !mime.starts_with("image/") && !is_image(&path) {
            continue;
        }
        assets.push(json!({
            "assetId": asset.id,
            "filename": asset.filename,
            "path": path.display().to_string(),
            "mime": asset.mime,
            "width": asset.width,
            "height": asset.height,
            "tags": asset.tags,
            "sourceKind": asset.source_kind,
            "sourceUrl": asset.source_url,
        }));
    }
    let life = matching_life(state, text.trim(), tag.trim(), color.trim(), limit as usize)?;
    log::info!(
        target: "inspirex",
        "mcp_search_photos assets={} life={}",
        assets.len(),
        life.len()
    );
    Ok(json!({ "assets": assets, "life": life }))
}

fn matching_life(
    state: &AppState,
    text: &str,
    tag: &str,
    color: &str,
    limit: usize,
) -> Result<Vec<Value>, String> {
    if text.is_empty() && (!tag.is_empty() || !color.is_empty()) {
        return Ok(Vec::new());
    }
    let snap = crate::life::snapshot(state)?;
    let needle = text.to_lowercase();
    let mut life = Vec::new();
    for item in snap.items {
        if !needle.is_empty() {
            let name = item.name.to_lowercase();
            let path = item.path.to_lowercase();
            if !name.contains(&needle) && !path.contains(&needle) {
                continue;
            }
        }
        life.push(json!({
            "path": item.path,
            "name": item.name,
            "collectionIds": item.collection_ids,
        }));
        if life.len() >= limit {
            break;
        }
    }
    Ok(life)
}

fn download_photo(state: &AppState, args: &Value) -> Result<Value, String> {
    let args: DownloadArgs = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
    let path = resolve_indexed_image(
        state,
        args.asset_id.as_deref(),
        args.path.as_deref(),
    )?;
    let meta = std::fs::metadata(&path).map_err(|e| format!("读文件失败: {e}"))?;
    let copied_to = match args.dest.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(dest) => Some(copy_into(&path, Path::new(dest))?),
        None => None,
    };
    let mime = guess_mime(&path).unwrap_or("application/octet-stream").to_string();
    let exp = unix_now() + TICKET_TTL_SECS;
    let ticket = Uuid::new_v4().simple().to_string();
    {
        let mut guard = state.mcp.write();
        let now = unix_now();
        guard.tickets.retain(|_, item| item.exp > now);
        guard.tickets.insert(
            ticket.clone(),
            Ticket {
                path: path.clone(),
                mime: mime.clone(),
                exp,
            },
        );
    }
    let download_url = format!(
        "http://127.0.0.1:{}/mcp/file?ticket={ticket}",
        state.ingest_port
    );
    log::info!(
        target: "inspirex",
        "mcp_download bytes={} copied={}",
        meta.len(),
        copied_to.is_some()
    );
    Ok(json!({
        "path": path.display().to_string(),
        "mime": mime,
        "bytes": meta.len(),
        "downloadUrl": download_url,
        "expiresAt": chrono::DateTime::<chrono::Utc>::from_timestamp(exp, 0)
            .map(|t| t.to_rfc3339())
            .unwrap_or_default(),
        "copiedTo": copied_to.map(|p| p.display().to_string()),
    }))
}

fn collect_link(state: &AppState, args: &Value) -> Result<Value, String> {
    let args: CollectArgs = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
    let url = args.url.unwrap_or_default();
    if url.trim().is_empty() {
        return Err("需要 url：一条链接或含链接的分享文案".into());
    }
    let row = crate::collect::collect_url(state, &url)?;
    log::info!(
        target: "inspirex",
        "mcp_collect run_id={} imported={} skipped={}",
        row.run_id.as_deref().unwrap_or(""),
        row.imported,
        row.skipped
    );
    Ok(serde_json::to_value(row).map_err(|e| e.to_string())?)
}

fn resolve_indexed_image(
    state: &AppState,
    asset_id: Option<&str>,
    raw_path: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(id) = asset_id.map(str::trim).filter(|s| !s.is_empty()) {
        let conn = state.open_db().map_err(|e| e.to_string())?;
        let asset = db::get_asset(&conn, id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "找不到这张相片".to_string())?;
        let path = abs_stored(state, &asset.stored_path);
        if !is_image(&path) {
            return Err("不是图片".into());
        }
        return allow_read_path(state, &path);
    }
    let raw = raw_path.unwrap_or("").trim();
    if raw.is_empty() {
        return Err("需要 assetId 或 path".into());
    }
    let path = PathBuf::from(raw);
    if !is_image(&path) {
        return Err("不是图片".into());
    }
    if !asset_path_known(state, &path)? && !life_path_known(state, &path)? {
        return Err("只允许下载素材库或 LIFE 里的相片".into());
    }
    allow_read_path(state, &path)
}

fn asset_path_known(state: &AppState, raw: &Path) -> Result<bool, String> {
    let conn = state.open_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT stored_path FROM assets")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let stored = row.map_err(|e| e.to_string())?;
        if same_file(&abs_stored(state, &stored), raw) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn life_path_known(state: &AppState, raw: &Path) -> Result<bool, String> {
    let snap = crate::life::snapshot(state)?;
    Ok(snap.items.iter().any(|item| same_file(Path::new(&item.path), raw)))
}

fn copy_into(src: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    let dest_dir = dest_dir
        .canonicalize()
        .map_err(|e| format!("目标目录不可用: {e}"))?;
    if !dest_dir.is_dir() {
        return Err("dest 必须是已存在的目录".into());
    }
    let name = src
        .file_name()
        .ok_or_else(|| "无法取得文件名".to_string())?;
    let dest = dest_dir.join(name);
    if dest.exists() {
        return Err("目标已有同名文件".into());
    }
    std::fs::copy(src, &dest).map_err(|e| format!("复制失败: {e}"))?;
    Ok(dest)
}

fn abs_stored(state: &AppState, stored: &str) -> PathBuf {
    let path = PathBuf::from(stored);
    if path.is_absolute() {
        path
    } else {
        state.library_path.join(path)
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn initialize_result(params: &Value) -> Value {
    let client = params
        .get("protocolVersion")
        .and_then(|v| v.as_str())
        .unwrap_or(PROTOCOL);
    let protocol = match client {
        "2024-11-05" | "2025-03-26" | "2025-06-18" => client,
        _ => PROTOCOL,
    };
    json!({
        "protocolVersion": protocol,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "inspirex", "version": env!("CARGO_PKG_VERSION") },
        "instructions": "查找相片用 search_photos，下载用 download_photo，收藏链接用 collect_link。需先在设置里启用 MCP。"
    })
}

fn tool_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": "search_photos",
            "description": "按词、标签或颜色查找素材库里的图片，并按词匹配 LIFE 里记下的相片路径。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "检索词。也用来匹配 LIFE 的文件名和路径。" },
                    "tag": { "type": "string", "description": "标签名" },
                    "colorHex": { "type": "string", "description": "主色，如 #C8643C" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "download_photo",
            "description": "下载素材库或 LIFE 里的一张图片。返回本机路径和 10 分钟内有效的下载地址。下载地址仍要带同一个 Bearer Token。给出 dest 时复制到该目录。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "assetId": { "type": "string" },
                    "path": { "type": "string", "description": "素材库或 LIFE 中的图片路径" },
                    "dest": { "type": "string", "description": "已存在的目标目录" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "collect_link",
            "description": "收藏一条链接或分享文案：下载其中的图片或视频并写入素材库。一次一条，不翻页。",
            "inputSchema": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "url": { "type": "string", "description": "链接，或含有链接的分享文案" }
                },
                "additionalProperties": false
            }
        }),
    ]
}

fn tool_catalog() -> Vec<McpToolInfo> {
    vec![
        McpToolInfo {
            name: "search_photos".into(),
            description: "按词、标签或颜色查找图片，并列出 LIFE 里匹配的相片。".into(),
        },
        McpToolInfo {
            name: "download_photo".into(),
            description: "下载素材库或 LIFE 里的一张图片，得到本机路径和短时下载地址。".into(),
        },
        McpToolInfo {
            name: "collect_link".into(),
            description: "派发一条链接或分享文案，收藏其中的图片或视频。".into(),
        },
    ]
}

fn view_of(port: u16, state: &McpState) -> McpView {
    let endpoint = format!("http://127.0.0.1:{port}/mcp");
    let snippet = format!(
        "{{\n  \"mcpServers\": {{\n    \"inspirex\": {{\n      \"url\": \"{endpoint}\",\n      \"headers\": {{\n        \"Authorization\": \"Bearer {}\"\n      }}\n    }}\n  }}\n}}",
        state.token
    );
    McpView {
        enabled: state.enabled,
        token: state.token.clone(),
        endpoint,
        config_path: state.config_path.display().to_string(),
        snippet,
        tools: tool_catalog(),
    }
}

fn save_file(path: &Path, file: &McpFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(file).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

fn new_token() -> String {
    let mut hasher = Sha256::new();
    hasher.update(Uuid::new_v4().as_bytes());
    hasher.update(Uuid::new_v4().as_bytes());
    hex::encode(hasher.finalize())
}

fn reject(state: &AppState, bearer: Option<&str>, id: Option<&Value>) -> Option<(u16, String)> {
    let guard = state.mcp.read();
    if !guard.enabled {
        return Some((403, err_body(id, -32001, "MCP 未开启")));
    }
    let presented = bearer.unwrap_or("").trim();
    if guard.token.is_empty() || presented != guard.token {
        return Some((401, err_body(id, -32001, "MCP Token 无效")));
    }
    None
}

fn tool_ok(value: Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string()) }],
        "isError": false
    })
}

fn tool_err(message: String) -> Value {
    json!({
        "content": [{ "type": "text", "text": message }],
        "isError": true
    })
}

fn ok_body(id: &Value, result: Value) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()
}

fn err_body(id: Option<&Value>, code: i64, message: &str) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id.cloned().unwrap_or(Value::Null),
        "error": { "code": code, "message": message }
    })
    .to_string()
}

fn json_err(message: &str) -> String {
    json!({ "ok": false, "error": message }).to_string()
}

fn bearer_of(request: &Request) -> Option<String> {
    for header in request.headers() {
        if header.field.as_str().as_str().eq_ignore_ascii_case("Authorization") {
            let value = header.value.as_str();
            if let Some(rest) = value.strip_prefix("Bearer ") {
                return Some(rest.trim().to_string());
            }
        }
    }
    None
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((name, value)) = pair.split_once('=') {
            if name == key {
                return Some(percent_decode(value));
            }
        }
    }
    None
}

fn percent_decode(raw: &str) -> String {
    let raw = raw.replace('+', " ");
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&raw[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn cors_headers() -> Vec<Header> {
    vec![
        Header::from_bytes(b"Access-Control-Allow-Origin", b"*").unwrap(),
        Header::from_bytes(b"Access-Control-Allow-Headers", b"Content-Type, Authorization, Accept").unwrap(),
        Header::from_bytes(b"Access-Control-Allow-Methods", b"GET, POST, DELETE, OPTIONS").unwrap(),
        Header::from_bytes(b"Content-Type", b"application/json; charset=utf-8").unwrap(),
    ]
}

fn json_response(status: u16, body: &str) -> Response<Cursor<Vec<u8>>> {
    let data = body.as_bytes().to_vec();
    let len = data.len();
    Response::new(StatusCode(status), cors_headers(), Cursor::new(data), Some(len), None)
}

fn empty_response(status: u16) -> Response<Cursor<Vec<u8>>> {
    let mut headers = cors_headers();
    headers.retain(|h| !h.field.as_str().as_str().eq_ignore_ascii_case("Content-Type"));
    Response::new(StatusCode(status), headers, Cursor::new(Vec::new()), Some(0), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{import_paths, AppState};
    use image::{Rgb, RgbImage};
    use serde_json::json;

    fn call(state: &AppState, name: &str, args: Value) -> Value {
        let body = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        })
        .to_string();
        let (status, text) = dispatch_body(state, &body, Some("test-mcp-token"));
        assert_eq!(status, 200, "{text}");
        let envelope: Value = serde_json::from_str(&text).unwrap();
        let payload = envelope["result"]["content"][0]["text"].as_str().unwrap();
        if envelope["result"]["isError"].as_bool().unwrap() {
            json!({ "isError": true, "message": payload })
        } else {
            serde_json::from_str(payload).unwrap()
        }
    }

    #[test]
    fn config_file_ignores_env_and_keeps_saved_token() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        let prev_token = std::env::var("INSPIREX_MCP_TOKEN").ok();
        let prev_enabled = std::env::var("INSPIREX_MCP_ENABLED").ok();
        std::env::set_var("INSPIREX_MCP_TOKEN", "from-env");
        std::env::set_var("INSPIREX_MCP_ENABLED", "true");
        let first = load_or_create(&path).unwrap();
        assert!(!first.enabled);
        assert_ne!(first.token, "from-env");
        let second = load_or_create(&path).unwrap();
        assert_eq!(second.token, first.token);
        assert!(!second.enabled);
        match prev_token {
            Some(v) => std::env::set_var("INSPIREX_MCP_TOKEN", v),
            None => std::env::remove_var("INSPIREX_MCP_TOKEN"),
        }
        match prev_enabled {
            Some(v) => std::env::set_var("INSPIREX_MCP_ENABLED", v),
            None => std::env::remove_var("INSPIREX_MCP_ENABLED"),
        }
    }

    #[test]
    fn save_roundtrip_keeps_switch_until_rotate() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        let saved = apply(
            &state,
            McpPatch {
                enabled: Some(false),
                rotate_token: None,
            },
        )
        .unwrap();
        assert!(!saved.enabled);
        let loaded = load_or_create(&state.mcp.read().config_path).unwrap();
        assert!(!loaded.enabled);
        assert_eq!(loaded.token, saved.token);
        let rotated = apply(
            &state,
            McpPatch {
                enabled: Some(true),
                rotate_token: Some(true),
            },
        )
        .unwrap();
        assert!(rotated.enabled);
        assert_ne!(rotated.token, saved.token);
        let again = load_or_create(&state.mcp.read().config_path).unwrap();
        assert_eq!(again.token, rotated.token);
        assert!(again.enabled);
    }

    #[test]
    fn disabled_or_bad_token_rejects_and_list_exposes_three_tools() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        apply(
            &state,
            McpPatch {
                enabled: Some(false),
                rotate_token: None,
            },
        )
        .unwrap();
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let (status, text) = dispatch_body(&state, body, Some("test-mcp-token"));
        assert_eq!(status, 403, "{text}");
        assert!(text.contains("未开启"));

        apply(
            &state,
            McpPatch {
                enabled: Some(true),
                rotate_token: None,
            },
        )
        .unwrap();
        let (status, text) = dispatch_body(&state, body, Some("nope"));
        assert_eq!(status, 401, "{text}");

        let (status, text) = dispatch_body(&state, body, Some("test-mcp-token"));
        assert_eq!(status, 200, "{text}");
        let listed: Value = serde_json::from_str(&text).unwrap();
        let names: Vec<&str> = listed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["search_photos", "download_photo", "collect_link"]);

        let view = rpc::dispatch(&state, "get_mcp_settings", json!({})).unwrap();
        assert_eq!(view["tools"].as_array().unwrap().len(), 3);
        assert!(view["endpoint"].as_str().unwrap().ends_with("/mcp"));
    }

    #[test]
    fn search_and_download_indexed_photo_and_reject_outsider() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();
        let mut img = RgbImage::new(8, 8);
        for pixel in img.pixels_mut() {
            *pixel = Rgb([180, 60, 40]);
        }
        let png = dir.path().join("lamp.png");
        img.save(&png).unwrap();
        let imported = import_paths(&state, vec![png.display().to_string()], None).unwrap();
        assert_eq!(imported.imported, 1, "{:?}", imported.errors);

        let life_photo = state.library_path.join("shore.jpg");
        std::fs::write(&life_photo, b"jpeg").unwrap();
        crate::life::add_paths(&state, &[life_photo.display().to_string()]).unwrap();
        let life_stored = crate::life::snapshot(&state)
            .unwrap()
            .items
            .into_iter()
            .find(|item| item.name == "shore.jpg")
            .unwrap()
            .path;

        let found = call(&state, "search_photos", json!({ "text": "shore", "limit": 10 }));
        assert!(found["life"].as_array().unwrap().iter().any(|item| {
            item["path"].as_str().unwrap().contains("shore.jpg")
        }));

        let assets = call(&state, "search_photos", json!({ "limit": 10 }));
        let lamp = assets["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["filename"].as_str() == Some("lamp.png"))
            .unwrap();
        let asset_id = lamp["assetId"].as_str().unwrap().to_string();
        let lamp_path = lamp["path"].as_str().unwrap().to_string();

        let outsider = dir.path().join("outside.jpg");
        std::fs::write(&outsider, b"jpeg").unwrap();
        let denied = call(&state, "download_photo", json!({ "path": outsider.display().to_string() }));
        assert_eq!(denied["isError"], true);
        assert!(denied["message"].as_str().unwrap().contains("LIFE"));

        let dest = state.library_path.join("outbox");
        std::fs::create_dir_all(&dest).unwrap();
        let got = call(&state, "download_photo", json!({ "assetId": asset_id, "dest": dest.display().to_string() }));
        assert_eq!(
            std::fs::canonicalize(got["path"].as_str().unwrap()).unwrap(),
            std::fs::canonicalize(&lamp_path).unwrap()
        );
        assert!(got["bytes"].as_u64().unwrap() > 0);
        assert!(std::path::Path::new(got["copiedTo"].as_str().unwrap()).exists());
        let ticket = got["downloadUrl"]
            .as_str()
            .unwrap()
            .split("ticket=")
            .nth(1)
            .unwrap();
        assert_eq!(
            resolve_ticket(&state, ticket).unwrap(),
            std::fs::canonicalize(got["path"].as_str().unwrap()).unwrap()
        );

        let life_got = call(
            &state,
            "download_photo",
            json!({ "path": life_stored }),
        );
        assert!(life_got["path"].as_str().unwrap().ends_with("shore.jpg"));
    }

    #[test]
    fn collect_link_archives_share_text() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_test(dir.path().join("Library"));
        state.ensure_dirs().unwrap();
        let got = call(
            &state,
            "collect_link",
            json!({ "url": "看看 https://www.pinterest.com/pin/abc/ 谢谢" }),
        );
        assert_eq!(got["imported"], 0);
        assert!(got["error"].as_str().unwrap().contains("登录墙"));
        assert!(got["runId"].as_str().unwrap().len() > 8);
        let rows = crate::collect::list_collects(&state, Some(10)).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].url.contains("pinterest.com"));
    }
}
