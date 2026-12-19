import { useEffect, useState } from "react";
import { invoke } from "./bridge";
import { FolderPicker } from "./FolderPicker";

export type AiEndpointView = {
  provider: string;
  baseUrl: string;
  model: string;
  apiKeySet: boolean;
  effective: string;
};

export type AiServicesView = {
  text: AiEndpointView;
  image: AiEndpointView;
  vision: AiEndpointView;
  video: AiEndpointView;
  configPath: string;
};

type ArchiveView = {
  thumb: string;
  subscribe: string;
  ai: string;
  collect: string;
  cloud: string;
  life: string;
};

type Kind = "text" | "image" | "vision" | "video";
type SettingsTab = "folders" | "models" | "mcp";
type ArchiveKey = keyof ArchiveView;

type Draft = {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
};

const KINDS: { id: Kind; title: string; hint: string; modelHint: string }[] = [
  {
    id: "text",
    title: "文字对话",
    hint: "对话和文案。MiniMax 用 MiniMax-M3。无 Key 时走 mock。",
    modelHint: "MiniMax-M3",
  },
  {
    id: "image",
    title: "图片生成",
    hint: "文生图。MiniMax 用 image-01（M3 是语言模型，不能出图）。无 Key 时生成占位图。",
    modelHint: "image-01",
  },
  {
    id: "vision",
    title: "图片识别",
    hint: "看图打标、提示词挖掘。MiniMax 用 MiniMax-M3。无 Key 时走 mock。",
    modelHint: "MiniMax-M3",
  },
  {
    id: "video",
    title: "视频生成",
    hint: "绑定视频生成服务。接入生成后使用这里的模型。",
    modelHint: "MiniMax-Hailuo-02",
  },
];

const ARCHIVES: { id: ArchiveKey; title: string; hint: string }[] = [
  {
    id: "thumb",
    title: "缩略图",
    hint: "网格预加载、色系和标签使用的缩放图。不修改原素材。",
  },
  {
    id: "subscribe",
    title: "订阅",
    hint: "订阅拉取后入库的图片。",
  },
  {
    id: "ai",
    title: "AI 生图",
    hint: "生成结果入库的目录。",
  },
  {
    id: "collect",
    title: "收藏",
    hint: "链接收藏下载后入库的目录。",
  },
  {
    id: "cloud",
    title: "云盘",
    hint: "「存档到云盘」拷贝原文件的目录。同步由网盘客户端自己完成。",
  },
  {
    id: "life",
    title: "LIFE",
    hint: "「加入 LIFE」拷贝原图片和视频的目录。源文件留在原地。",
  },
];

function emptyDraft(): Draft {
  return { provider: "mock", baseUrl: "", model: "", apiKey: "" };
}

function fromView(v: AiEndpointView | undefined): Draft {
  return {
    provider: v?.provider || "mock",
    baseUrl: v?.baseUrl || "",
    model: v?.model || "",
    apiKey: "",
  };
}

function effectiveLabel(v: AiEndpointView | undefined, draft: Draft): string {
  const provider = draft.provider || v?.provider || "mock";
  const hasKey = Boolean(draft.apiKey.trim()) || Boolean(v?.apiKeySet);
  if (provider === "mock" || !hasKey) return "mock";
  return provider;
}

function emptyArchives(): ArchiveView {
  return { thumb: "", subscribe: "", ai: "", collect: "", cloud: "", life: "" };
}

type McpToolInfo = { name: string; description: string };

type McpView = {
  enabled: boolean;
  token: string;
  endpoint: string;
  configPath: string;
  snippet: string;
  tools: McpToolInfo[];
};

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return;
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("复制失败");
  }
}

export function SettingsPanel({ onSaved }: { onSaved?: () => void }) {
  const [tab, setTab] = useState<SettingsTab>("folders");
  const [view, setView] = useState<AiServicesView | null>(null);
  const [text, setText] = useState<Draft>(emptyDraft);
  const [image, setImage] = useState<Draft>(emptyDraft);
  const [vision, setVision] = useState<Draft>(emptyDraft);
  const [video, setVideo] = useState<Draft>(emptyDraft);
  const [archives, setArchives] = useState<ArchiveView>(emptyArchives);
  const [picking, setPicking] = useState<ArchiveKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [folderStatus, setFolderStatus] = useState("");
  const [mcp, setMcp] = useState<McpView | null>(null);
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [mcpStatus, setMcpStatus] = useState("");

  const drafts: Record<Kind, Draft> = { text, image, vision, video };
  const setters: Record<Kind, (d: Draft) => void> = {
    text: setText,
    image: setImage,
    vision: setVision,
    video: setVideo,
  };

  useEffect(() => {
    let cancelled = false;
    invoke<ArchiveView>("get_archive_paths")
      .then((got) => {
        if (!cancelled) setArchives(got);
      })
      .catch((e) => {
        if (!cancelled) setFolderStatus(String(e));
      });
    invoke<McpView>("get_mcp_settings")
      .then((got) => {
        if (cancelled) return;
        setMcp(got);
        setMcpEnabled(got.enabled);
        console.info("[inspirex]", { event: "mcp_settings_load", enabled: got.enabled });
      })
      .catch((e) => {
        if (!cancelled) setMcpStatus(String(e));
      });
    invoke<AiServicesView>("get_ai_settings")
      .then((got) => {
        if (cancelled) return;
        setView(got);
        setText(fromView(got.text));
        setImage(fromView(got.image));
        setVision(fromView(got.vision));
        setVideo(fromView(got.video));
        console.info("[inspirex]", {
          event: "ai_settings_load",
          text: got.text.effective,
          image: got.image.effective,
          vision: got.vision?.effective,
          video: got.video.effective,
        });
      })
      .catch((e) => {
        if (!cancelled) setStatus(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveModels = async () => {
    setBusy(true);
    setStatus("保存中…");
    try {
      const patchOf = (kind: Kind) => {
        const d = drafts[kind];
        return {
          provider: d.provider,
          baseUrl: d.baseUrl,
          model: d.model,
          apiKey: d.apiKey,
        };
      };
      const got = await invoke<AiServicesView>("set_ai_settings", {
        text: patchOf("text"),
        image: patchOf("image"),
        vision: patchOf("vision"),
        video: patchOf("video"),
      });
      setView(got);
      setText(fromView(got.text));
      setImage(fromView(got.image));
      setVision(fromView(got.vision));
      setVideo(fromView(got.video));
      setStatus("已保存");
      console.info("[inspirex]", {
        event: "ai_settings_save",
        text: got.text.effective,
        image: got.image.effective,
        vision: got.vision?.effective,
        video: got.video.effective,
      });
      onSaved?.();
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveMcp = async () => {
    setBusy(true);
    setMcpStatus("保存中…");
    try {
      const got = await invoke<McpView>("set_mcp_settings", { enabled: mcpEnabled });
      setMcp(got);
      setMcpEnabled(got.enabled);
      setMcpStatus(got.enabled ? "已开启。其他智能体现在可以连接。" : "已关闭。");
      console.info("[inspirex]", { event: "mcp_settings_save", enabled: got.enabled });
      onSaved?.();
    } catch (e) {
      setMcpStatus(String(e));
    } finally {
      setBusy(false);
    }
  };

  const rotateMcp = async () => {
    setBusy(true);
    setMcpStatus("轮换中…");
    try {
      const got = await invoke<McpView>("set_mcp_settings", { rotateToken: true });
      setMcp(got);
      setMcpEnabled(got.enabled);
      setMcpStatus("已轮换。旧 Token 立即失效，请把新接入配置贴回智能体。");
      console.info("[inspirex]", { event: "mcp_token_rotate", enabled: got.enabled });
    } catch (e) {
      setMcpStatus(String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyMcp = async (label: string, value: string) => {
    try {
      await copyText(value);
      setMcpStatus(`已复制${label}`);
    } catch (e) {
      setMcpStatus(String(e));
    }
  };

  const saveFolders = async () => {
    setBusy(true);
    setFolderStatus("保存中…");
    try {
      const saved = await invoke<ArchiveView>("set_archive_paths", {
        thumb: archives.thumb.trim(),
        subscribe: archives.subscribe.trim(),
        ai: archives.ai.trim(),
        collect: archives.collect.trim(),
        cloud: archives.cloud.trim(),
        life: archives.life.trim(),
      });
      setArchives(saved);
      setFolderStatus("已保存。之后新写入的文件使用这些目录，已有文件留在原处。");
      console.info("[inspirex]", { event: "archive_paths_save", ...saved });
      onSaved?.();
    } catch (e) {
      setFolderStatus(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <div className="settings-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "folders"}
          className={tab === "folders" ? "settings-tab active" : "settings-tab"}
          onClick={() => setTab("folders")}
        >
          文件夹管理
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "models"}
          className={tab === "models" ? "settings-tab active" : "settings-tab"}
          onClick={() => setTab("models")}
        >
          模型配置
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "mcp"}
          className={tab === "mcp" ? "settings-tab active" : "settings-tab"}
          onClick={() => setTab("mcp")}
        >
          对外接口
        </button>
      </div>

      {tab === "folders" ? (
        <div className="settings-grid">
          <p className="hint">
            管理缩放图，以及订阅、AI 生图、收藏、云盘、LIFE 的存档位置。改目录后只影响新文件。
          </p>
          {ARCHIVES.map((row) => (
            <div key={row.id} className="form-card settings-card">
              <h3>{row.title}</h3>
              <p className="hint">{row.hint}</p>
              <label className="tag-label">
                存放目录
                <span className="archive-path">
                  <input
                    value={archives[row.id]}
                    onChange={(e) =>
                      setArchives((cur) => ({ ...cur, [row.id]: e.target.value }))
                    }
                  />
                  <button type="button" onClick={() => setPicking(row.id)}>
                    选择
                  </button>
                </span>
              </label>
            </div>
          ))}
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void saveFolders()}>
              {busy ? "保存中…" : "保存目录"}
            </button>
            {folderStatus ? <span className="settings-status">{folderStatus}</span> : null}
          </div>
        </div>
      ) : tab === "models" ? (
        <div className="settings-grid">
          <p className="hint">每个能力单独绑定服务商和模型。MiniMax、OpenAI 兼容或本地 mock 都可以。</p>
          {KINDS.map((k) => {
            const d = drafts[k.id];
            const v = view?.[k.id];
            return (
              <div key={k.id} className="form-card settings-card">
                <h3>{k.title}</h3>
                <p className="hint">{k.hint}</p>
                <label className="tag-label">
                  服务商
                  <select
                    value={d.provider}
                    onChange={(e) => setters[k.id]({ ...d, provider: e.target.value })}
                  >
                    <option value="mock">mock（本地占位）</option>
                    <option value="minimax">MiniMax</option>
                    <option value="openai_compat">OpenAI 兼容</option>
                  </select>
                </label>
                <label className="tag-label">
                  Base URL
                  <input
                    value={d.baseUrl}
                    onChange={(e) => setters[k.id]({ ...d, baseUrl: e.target.value })}
                    placeholder={d.provider === "minimax" ? "https://api.minimaxi.com" : "https://api.openai.com/v1"}
                    disabled={d.provider === "mock"}
                  />
                </label>
                <label className="tag-label">
                  模型
                  <input
                    value={d.model}
                    onChange={(e) => setters[k.id]({ ...d, model: e.target.value })}
                    placeholder={k.modelHint}
                    disabled={d.provider === "mock"}
                  />
                </label>
                <label className="tag-label">
                  API Key
                  <input
                    type="password"
                    autoComplete="off"
                    value={d.apiKey}
                    onChange={(e) => setters[k.id]({ ...d, apiKey: e.target.value })}
                    placeholder={v?.apiKeySet ? "已保存，留空则保持" : "sk-…"}
                    disabled={d.provider === "mock"}
                  />
                </label>
                <p className="settings-effective">
                  实际生效：{effectiveLabel(v, d)}
                  {d.provider !== "mock" && !d.apiKey.trim() && !v?.apiKeySet ? "（未填 Key，回退 mock）" : ""}
                </p>
              </div>
            );
          })}
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void saveModels()}>
              {busy ? "保存中…" : "保存"}
            </button>
            {status ? <span className="settings-status">{status}</span> : null}
          </div>
          {view?.configPath ? <p className="hint">配置文件：{view.configPath}</p> : null}
        </div>
      ) : (
        <div className="settings-grid">
          <p className="hint">
            其他智能体通过本机 MCP 查找相片、下载，以及收藏一条链接。只监听 127.0.0.1，应用需保持运行。
          </p>
          <div className="form-card settings-card">
            <h3>连接</h3>
            <label className="tag-label mcp-enable">
              <input
                type="checkbox"
                checked={mcpEnabled}
                onChange={(e) => setMcpEnabled(e.target.checked)}
              />
              启用 MCP
            </label>
            <label className="tag-label">
              地址
              <span className="archive-path">
                <input readOnly value={mcp?.endpoint ?? ""} />
                <button
                  type="button"
                  disabled={!mcp?.endpoint}
                  onClick={() => void copyMcp("地址", mcp?.endpoint ?? "")}
                >
                  复制
                </button>
              </span>
            </label>
            <label className="tag-label">
              Token
              <span className="archive-path">
                <input readOnly value={mcp?.token ?? ""} />
                <button
                  type="button"
                  disabled={!mcp?.token}
                  onClick={() => void copyMcp("Token", mcp?.token ?? "")}
                >
                  复制
                </button>
                <button type="button" disabled={busy || !mcp} onClick={() => void rotateMcp()}>
                  轮换
                </button>
              </span>
            </label>
            <p className="hint">轮换后旧 Token 立即失效。未启用时，即使 Token 正确也会被拒绝。</p>
          </div>
          <div className="form-card settings-card">
            <h3>接入配置</h3>
            <p className="hint">贴到 Cursor 的 MCP 配置。请求头里的 Token 与上面一致。</p>
            <textarea className="mcp-snippet" readOnly value={mcp?.snippet ?? ""} />
            <div className="form-actions">
              <button
                type="button"
                disabled={!mcp?.snippet}
                onClick={() => void copyMcp("接入配置", mcp?.snippet ?? "")}
              >
                复制接入配置
              </button>
            </div>
          </div>
          <div className="form-card settings-card">
            <h3>开放工具</h3>
            <ul className="mcp-tools">
              {(mcp?.tools ?? []).map((tool) => (
                <li key={tool.name}>
                  <code>{tool.name}</code>
                  <span>{tool.description}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy || !mcp} onClick={() => void saveMcp()}>
              {busy ? "保存中…" : "保存"}
            </button>
            {mcpStatus ? <span className="settings-status">{mcpStatus}</span> : null}
          </div>
          {mcp?.configPath ? <p className="hint">配置文件：{mcp.configPath}</p> : null}
        </div>
      )}

      {picking ? (
        <FolderPicker
          kind="local"
          title={`选择${ARCHIVES.find((row) => row.id === picking)?.title ?? ""}目录`}
          confirmLabel="使用此目录"
          onPick={(path) => {
            setArchives((cur) => ({ ...cur, [picking]: path }));
            setPicking(null);
          }}
          onCancel={() => setPicking(null)}
        />
      ) : null}
    </section>
  );
}
