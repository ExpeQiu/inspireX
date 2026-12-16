import type { PointerEvent as ReactPointerEvent } from "react";
import { RatioThumb } from "./ExternalThumb";

export type SubscribeKind = "rss" | "url_list" | "html_page";

export type SubscribeSourceRow = {
  id: string;
  name: string;
  kind: string;
  url: string;
  enabled: boolean;
  lastRunAt?: string | null;
  lastError?: string | null;
};

export type SubscribeCard = {
  id: string;
  filename: string;
  thumbSrc: string | null;
  width?: number | null;
  height?: number | null;
  background?: string;
  badge: string;
  borderColor: string;
};

export type SubscribeFolderOption = { id: string; name: string };

export type SubscribeViewProps = {
  slot: "sidebar" | "main";
  sources: SubscribeSourceRow[];
  configOpen: boolean;
  sourceFilterId: string | null;
  onSelectSource: (id: string | null) => void;
  sourceName: string;
  onSourceName: (value: string) => void;
  sourceKind: SubscribeKind;
  onSourceKind: (kind: SubscribeKind) => void;
  sourceUrl: string;
  onSourceUrl: (value: string) => void;
  onPinterestInterval: () => void;
  sourceInterval: number;
  onSourceInterval: (value: number) => void;
  folderId: string | null;
  folders: SubscribeFolderOption[];
  onFolderId: (id: string | null) => void;
  busy: boolean;
  onCreate: () => void;
  onPull: (id: string) => void;
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
  cards: SubscribeCard[];
  selectedId: string | null;
  selectedIds?: ReadonlySet<string>;
  onCardPointerDown: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onCardPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onCardPointerUp: (id: string) => void;
  onCardPointerCancel: () => void;
};

export function sourceKindLabel(kind?: string | null): string {
  switch (kind) {
    case "web":
      return "订阅";
    case "plugin":
      return "订阅";
    case "plugin_watch":
      return "盯梢";
    case "rss":
      return "RSS";
    case "html_page":
      return "网页";
    case "url_list":
      return "URL 列表";
    case "ai":
      return "AI创作";
    case "collect":
      return "收藏";
    default:
      return kind || "本地";
  }
}

export function isPinterestUrl(url: string): boolean {
  const raw = url.trim();
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname.replace(/^www\./i, "").toLowerCase();
    return host === "pinterest.com" || host.endsWith(".pinterest.com") || host === "pin.it";
  } catch {
    const lowered = raw.toLowerCase();
    return lowered.includes("pinterest.com") || lowered.includes("pin.it");
  }
}

export function SubscribeView(props: SubscribeViewProps) {
  if (props.slot === "sidebar") {
    return (
      <>
        <button
          type="button"
          className={`nav-item ${!props.configOpen && !props.sourceFilterId ? "active" : ""}`}
          onClick={() => props.onSelectSource(null)}
        >
          全部
        </button>
        {props.sources.map((source) => (
          <button
            key={source.id}
            type="button"
            className={`nav-item ${!props.configOpen && props.sourceFilterId === source.id ? "active" : ""}`}
            title={source.url}
            onClick={() => props.onSelectSource(source.id)}
          >
            {source.name}
          </button>
        ))}
        {props.sources.length === 0 ? (
          <p className="hint">还没有订阅源。点右上角「配置」添加。</p>
        ) : null}
      </>
    );
  }

  if (props.configOpen) {
    const pinterestWatch = isPinterestUrl(props.sourceUrl);
    return (
      <section className="panel subscribe-config">
        <div className="subscribe-config-layout">
          <div className="form-card">
            <label className="tag-label">
              名称
              <input
                value={props.sourceName}
                onChange={(e) => props.onSourceName(e.target.value)}
                placeholder="例如 Unsplash 建筑"
              />
            </label>
            <label className="tag-label">
              类型
              <select
                value={props.sourceKind}
                onChange={(e) => props.onSourceKind(e.target.value as SubscribeKind)}
              >
                <option value="rss">RSS / Atom</option>
                <option value="html_page">公开网页（抽图片）</option>
                <option value="url_list">图片 URL 列表</option>
              </select>
            </label>
            <label className="tag-label">
              {pinterestWatch ? "Pinterest 看板 URL" : props.sourceKind === "rss"
                ? "Feed URL"
                : props.sourceKind === "html_page"
                  ? "网页 URL"
                  : "图片 URL（空格或换行分隔）"}
              <textarea
                rows={3}
                value={props.sourceUrl}
                onChange={(e) => {
                  const value = e.target.value;
                  props.onSourceUrl(value);
                  if (isPinterestUrl(value)) props.onPinterestInterval();
                }}
                placeholder={
                  props.sourceKind === "rss"
                    ? "https://example.com/feed.xml 或 Pinterest 看板 URL"
                    : props.sourceKind === "html_page"
                      ? "https://example.com/gallery 或 Pinterest 看板 URL"
                      : "https://…/a.jpg\nhttps://…/b.png"
                }
              />
            </label>
            <div className="form-row">
              <label className="tag-label">
                间隔（分钟）
                <input
                  type="number"
                  min={5}
                  value={props.sourceInterval}
                  onChange={(e) => props.onSourceInterval(Number(e.target.value) || 360)}
                />
              </label>
              <label className="tag-label">
                入库分类
                <select
                  value={props.folderId || ""}
                  onChange={(e) => props.onFolderId(e.target.value || null)}
                >
                  <option value="">（未分类）</option>
                  {props.folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="hint">
              {pinterestWatch
                ? "检测到 Pinterest：将登记为插件盯梢（默认 15 分钟）。请加载 Chrome 插件并登录，插件会自动打开看板、滚动收集新 Pin 入库。后端不直连 Pinterest。"
                : "公开 RSS 或静态网页即可（遵守 robots.txt，每次最多 30 张）。Pinterest 看板直接粘贴 URL 即可自动盯梢。"}
            </p>
            <button type="button" className="primary" disabled={props.busy} onClick={props.onCreate}>
              {pinterestWatch ? "添加盯梢" : "添加并拉取"}
            </button>
          </div>
          <div className="subscribe-sources">
            {props.sources.length === 0 ? (
              <div className="empty">
                <p>还没有订阅源。左侧填写后添加，可粘贴 Pinterest 看板 URL，由插件自动盯梢入库。</p>
              </div>
            ) : (
              props.sources.map((source) => (
                <div key={source.id} className={`source-card ${source.enabled ? "" : "dim"}`}>
                  <div>
                    <div className="name">{source.name}</div>
                    <div className="hint">
                      {sourceKindLabel(source.kind)}
                      {source.kind === "plugin_watch"
                        ? source.enabled
                          ? isPinterestUrl(source.url)
                            ? " · 自动盯梢中（插件可后台打开看板）"
                            : " · 盯梢中（需保持页面打开）"
                          : " · 已暂停"
                        : ""}
                      {" · "}
                      {source.url}
                    </div>
                    <div className="hint">
                      {source.lastRunAt
                        ? `上次 ${new Date(source.lastRunAt).toLocaleString()}`
                        : source.kind === "plugin_watch"
                          ? "尚未扫描"
                          : "尚未拉取"}
                      {source.lastError ? ` · ${source.lastError}` : ""}
                    </div>
                  </div>
                  <div className="source-actions">
                    {source.kind === "plugin_watch" ? null : (
                      <button
                        type="button"
                        className="primary"
                        disabled={props.busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onPull(source.id);
                        }}
                      >
                        立即拉取
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onToggle(source.id);
                      }}
                    >
                      {source.enabled ? "暂停" : "启用"}
                    </button>
                    <button type="button" onClick={() => props.onSelectSource(source.id)}>
                      查看素材
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onDelete(source.id);
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="grid">
      {props.cards.length === 0 ? (
        <div className="empty">
          <p>
            {props.sourceFilterId
              ? "这个订阅源还没有入库图片。点「配置」拉取，或在左侧看全部。"
              : "还没有订阅入库的图片。点右上角「配置」添加 RSS、公开网页或 Pinterest 看板。"}
          </p>
        </div>
      ) : (
        props.cards.map((card) => (
          <div
            key={card.id}
            data-pick-kind="asset"
            data-pick-id={card.id}
            className={`card ${props.selectedId === card.id ? "card-active" : ""} ${props.selectedIds?.has(card.id) ? "card-selected" : ""}`}
            style={{ borderColor: card.borderColor }}
          >
            <button
              type="button"
              className="card-body"
              onPointerDown={(e) => props.onCardPointerDown(card.id, e)}
              onPointerMove={props.onCardPointerMove}
              onPointerUp={() => props.onCardPointerUp(card.id)}
              onPointerCancel={props.onCardPointerCancel}
              title="单击详情 · 拖动可拖出"
            >
              <RatioThumb
                src={card.thumbSrc}
                alt={card.filename}
                cacheKey={card.id}
                width={card.width}
                height={card.height}
                background={card.background}
              />
              <div className="card-meta">
                <span className="name">{card.filename}</span>
                <span className="badge">{card.badge}</span>
              </div>
            </button>
          </div>
        ))
      )}
    </section>
  );
}
