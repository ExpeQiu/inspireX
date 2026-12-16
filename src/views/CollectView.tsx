import type { PointerEvent as ReactPointerEvent } from "react";
import { RatioThumb } from "./ExternalThumb";

export type CollectGroup = { key: string; label: string; count: number };

export type CollectCardView = {
  id: string;
  title: string;
  tags: string[];
  duration?: string;
  video: boolean;
  thumbSrc: string | null;
  width?: number | null;
  height?: number | null;
  background?: string;
};

export type CollectViewProps = {
  slot: "sidebar" | "panel";
  archiveCount: number;
  groups: CollectGroup[];
  sourceKey: string | null;
  onSelectSource: (key: string | null) => void;
  url: string;
  onUrl: (value: string) => void;
  busy: boolean;
  onSubmit: () => void;
  cards: CollectCardView[];
  selectedId: string | null;
  selectedIds?: ReadonlySet<string>;
  onCardPointerDown: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onCardPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onCardPointerUp: (id: string) => void;
  onCardPointerCancel: () => void;
};

const COLLECT_SOURCE_ORDER = ["xiaohongshu", "pinterest", "youtube", "bilibili"];

function collectUrlHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/** 收藏侧栏按链接来源归类。已知站点用固定名称，其余用来源域名。 */
export function collectSourceOf(url: string): { key: string; label: string } {
  const host = collectUrlHost(url);
  const known: { key: string; label: string; hit: boolean }[] = [
    {
      key: "xiaohongshu",
      label: "小红书",
      hit:
        host === "xhslink.com" ||
        host.endsWith(".xhslink.com") ||
        host === "xiaohongshu.com" ||
        host.endsWith(".xiaohongshu.com") ||
        host.endsWith(".xhscdn.com"),
    },
    {
      key: "pinterest",
      label: "Pinterest",
      hit: host === "pinterest.com" || host.endsWith(".pinterest.com") || host === "pin.it",
    },
    {
      key: "youtube",
      label: "YouTube",
      hit:
        host === "youtube.com" ||
        host.endsWith(".youtube.com") ||
        host === "youtu.be" ||
        host === "youtube-nocookie.com",
    },
    {
      key: "bilibili",
      label: "B站",
      hit: host === "bilibili.com" || host.endsWith(".bilibili.com") || host === "b23.tv",
    },
  ];
  const found = known.find((s) => s.hit);
  if (found) return { key: found.key, label: found.label };
  return { key: host || "other", label: host || "其他" };
}

export function collectCardCopy(asset: {
  notes?: string | null;
  tags?: string[];
  filename: string;
}): { title: string; tags: string[]; duration?: string } {
  const tags: string[] = [];
  let title = "";
  let duration: string | undefined;
  for (const raw of (asset.notes || "").split("\n")) {
    const line = raw.trim();
    if (!line || line === "收藏" || /^https?:\/\//i.test(line)) continue;
    const dur = line.match(/^时长\s*(\d+)s$/);
    if (dur) {
      duration = `${dur[1]}s`;
      continue;
    }
    if (line.startsWith("#")) {
      for (const m of line.matchAll(/#([^\s#]+)/g)) {
        if (!tags.includes(m[1])) tags.push(m[1]);
      }
      continue;
    }
    if (!title) title = line;
  }
  for (const tag of asset.tags || []) {
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  if (!title) title = asset.filename.replace(/\.[a-z0-9]+$/i, "");
  return { title, tags: tags.slice(0, 3), duration };
}

export function collectIsVideo(filename: string): boolean {
  return /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(filename);
}

export function collectSourceGroups(rows: { url: string }[]): CollectGroup[] {
  const map = new Map<string, CollectGroup>();
  for (const row of rows) {
    const src = collectSourceOf(row.url);
    const cur = map.get(src.key);
    if (cur) cur.count += 1;
    else map.set(src.key, { key: src.key, label: src.label, count: 1 });
  }
  const rank = (key: string) => {
    const i = COLLECT_SOURCE_ORDER.indexOf(key);
    return i === -1 ? COLLECT_SOURCE_ORDER.length : i;
  };
  return [...map.values()].sort(
    (a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label, "zh"),
  );
}

export function CollectView(props: CollectViewProps) {
  if (props.slot === "sidebar") {
    return (
      <>
        <button
          type="button"
          className={`nav-item ${!props.sourceKey ? "active" : ""}`}
          onClick={() => props.onSelectSource(null)}
        >
          全部存档
          <span className="nav-count">{props.archiveCount}</span>
        </button>
        {props.groups.map((g) => (
          <button
            key={g.key}
            type="button"
            className={`nav-item ${props.sourceKey === g.key ? "active" : ""}`}
            onClick={() => props.onSelectSource(g.key)}
          >
            {g.label}
            <span className="nav-count">{g.count}</span>
          </button>
        ))}
      </>
    );
  }

  const {
    url,
    onUrl,
    busy,
    onSubmit,
    sourceKey,
    cards,
    selectedId,
    selectedIds,
    onCardPointerDown,
    onCardPointerMove,
    onCardPointerUp,
    onCardPointerCancel,
  } = props;
  return (
    <section className="panel">
      <div className="form-card">
        <label className="tag-label">
          链接
          <textarea
            rows={3}
            value={url}
            onChange={(e) => onUrl(e.target.value)}
            placeholder="粘贴链接，或整段分享文案"
          />
        </label>
        <p className="hint">
          会自动识别文案里的第一条链接。直链会下载该文件。公开网页抽取图片和视频（遵守 robots.txt，图片最多 30、视频最多 8，单个视频 200MB），出处记为这条链接。小红书分享只保存这一条笔记里的图片、图集或一条视频，不登录、不翻页。其他登录墙站点请改用订阅盯梢。
        </p>
        <button
          type="button"
          className="primary"
          disabled={busy || !url.trim()}
          onClick={onSubmit}
        >
          收藏
        </button>
      </div>
      <section className="grid collect-grid">
        {cards.length === 0 ? (
          <div className="empty">
            <p>
              {sourceKey
                ? "这个来源还没有收藏。"
                : "还没有收藏。粘贴一条链接，图片、图集或视频会入库并记下出处。"}
            </p>
          </div>
        ) : (
          cards.map((card) => (
            <button
              key={card.id}
              type="button"
              data-pick-kind="asset"
              data-pick-id={card.id}
              className={`card collect-card ${selectedId === card.id ? "card-active" : ""} ${selectedIds?.has(card.id) ? "card-selected" : ""}`}
              onPointerDown={(e) => onCardPointerDown(card.id, e)}
              onPointerMove={onCardPointerMove}
              onPointerUp={() => onCardPointerUp(card.id)}
              onPointerCancel={onCardPointerCancel}
              title={card.title}
            >
              <div className="collect-cover">
                <RatioThumb
                  src={card.thumbSrc}
                  alt={card.title}
                  cacheKey={card.id}
                  width={card.width}
                  height={card.height}
                  background={card.background}
                />
                {card.video ? (
                  <span className="thumb-play" aria-hidden>
                    ▶
                  </span>
                ) : null}
              </div>
              <p className="collect-title">{card.title}</p>
              {card.tags.length > 0 || card.duration ? (
                <p className="collect-chips">
                  {card.tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                  {card.duration ? <span>{card.duration}</span> : null}
                </p>
              ) : null}
            </button>
          ))
        )}
      </section>
    </section>
  );
}
