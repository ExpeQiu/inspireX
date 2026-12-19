import { useState, type DragEvent as ReactDragEvent } from "react";
import { ExternalThumb, type ExternalItem } from "./ExternalThumb";

export type CloudCollection = {
  id: string;
  name: string;
  count: number;
};

export type CloudItem = {
  path: string;
  name: string;
  addedAt: string;
  collectionIds: string[];
};

export type CloudViewProps = {
  slot: "sidebar" | "grid";
  cloudPath: string;
  collections: CloudCollection[];
  items: CloudItem[];
  album: string;
  ready: boolean;
  busy: boolean;
  pickedPath: string | null;
  selectedPaths: ReadonlySet<string>;
  onAlbum: (album: string) => void;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onAssign: (id: string) => void;
  onPick: (item: ExternalItem) => void;
  onToggle: (path: string) => void;
  dropCollectionId?: string;
  onItemDragStart?: (event: ReactDragEvent, path: string) => void;
  onItemDragEnd?: () => void;
  onCollectionDragOver?: (id: string) => void;
  onCollectionDragLeave?: (id: string) => void;
  onCollectionDrop?: (id: string, raw: string) => void;
  filter?: string;
};

function mediaKind(name: string): ExternalItem["kind"] {
  return /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(name) ? "video" : "image";
}

function visibleItems(items: CloudItem[], album: string, filter = ""): CloudItem[] {
  const scoped =
    album === "inbox"
      ? items.filter((item) => item.collectionIds.length === 0)
      : album === "all"
        ? items
        : items.filter((item) => item.collectionIds.includes(album));
  const q = filter.trim().toLowerCase();
  if (!q) return scoped;
  return scoped.filter((item) => item.name.toLowerCase().includes(q));
}

export function CloudView(props: CloudViewProps) {
  if (props.slot === "sidebar") return <CloudSidebar {...props} />;
  return <CloudGrid {...props} />;
}

function CloudSidebar(props: CloudViewProps) {
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const inbox = props.items.filter((item) => item.collectionIds.length === 0).length;
  const submit = () => {
    const next = name.trim();
    if (!next || props.busy) return;
    props.onCreate(next);
    setName("");
  };
  return (
    <>
      <p className="nav-hint">
        克隆原文件到此目录。分类对应本地子文件夹。框选或勾选后，拖到左侧分类即可归类。与百度云盘的同步请在百度网盘客户端里把该文件夹配成同步目录。
      </p>
      <form
        className="life-create"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="新分类名称"
          aria-label="新分类名称"
        />
        <button type="submit" disabled={props.busy || !name.trim()}>
          创建
        </button>
      </form>
      <button
        type="button"
        className={`nav-item ${props.album === "all" ? "active" : ""}`}
        onClick={() => props.onAlbum("all")}
      >
        全部
        <span className="nav-count">{props.items.length}</span>
      </button>
      <button
        type="button"
        className={`nav-item ${props.album === "inbox" ? "active" : ""}`}
        onClick={() => props.onAlbum("inbox")}
      >
        未归类
        <span className="nav-count">{inbox}</span>
      </button>
      {props.collections.map((collection) => (
        <div
          key={collection.id}
          className={`nav-row ${props.album === collection.id ? "active" : ""}`}
          onDragOver={(event) => {
            if (![...event.dataTransfer.types].includes("text/plain")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            props.onCollectionDragOver?.(collection.id);
          }}
          onDragLeave={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            props.onCollectionDragLeave?.(collection.id);
          }}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            props.onCollectionDrop?.(collection.id, event.dataTransfer.getData("text/plain"));
          }}
        >
          {editing === collection.id ? (
            <input
              className="life-rename"
              value={draft}
              autoFocus
              aria-label={`重命名 ${collection.name}`}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  setDraft(collection.name);
                  setEditing(null);
                }
              }}
              onBlur={() => {
                const next = draft.trim();
                if (next && next !== collection.name) props.onRename(collection.id, next);
                setEditing(null);
              }}
            />
          ) : (
            <button
              type="button"
              className={`nav-item${props.dropCollectionId === collection.id ? " is-drop" : ""}`}
              title="双击改名 · 把已选文件拖到这里归入此分类"
              onClick={() => props.onAlbum(collection.id)}
              onDoubleClick={() => {
                setEditing(collection.id);
                setDraft(collection.name);
              }}
            >
              {collection.name}
              <span className="nav-count">{collection.count}</span>
            </button>
          )}
          {props.selectedPaths.size > 0 ? (
            <button
              type="button"
              className="nav-tag-apply nav-add-always"
              title={`把已选文件归入「${collection.name}」`}
              aria-label={`把已选文件归入 ${collection.name}`}
              disabled={props.busy}
              onClick={() => props.onAssign(collection.id)}
            >
              +
            </button>
          ) : null}
          <button
            type="button"
            className="nav-del"
            title="删除分类，文件仍留在云盘"
            aria-label={`删除分类 ${collection.name}`}
            onClick={() => {
              if (window.confirm(`删除分类「${collection.name}」？文件仍留在云盘。`)) {
                props.onDelete(collection.id);
              }
            }}
          >
            ×
          </button>
        </div>
      ))}
    </>
  );
}

function CloudFolderCover({ items }: { items: CloudItem[] }) {
  const cover = items.slice(0, 4);
  const layout = cover.length <= 1 ? "is-1" : cover.length === 2 ? "is-2" : "is-many";
  return (
    <div className={`life-folder-cover ${layout}`}>
      {cover.map((item) => (
        <ExternalThumb
          key={item.path}
          item={{ path: item.path, name: item.name, kind: mediaKind(item.name) }}
        />
      ))}
    </div>
  );
}

function CloudGrid(props: CloudViewProps) {
  const filter = props.filter ?? "";
  const items = visibleItems(props.items, props.album, filter);
  const folders =
    props.album === "all"
      ? props.collections
          .map((collection) => ({
            ...collection,
            items: props.items.filter(
              (item) =>
                item.collectionIds.includes(collection.id) &&
                (!filter.trim() || item.name.toLowerCase().includes(filter.trim().toLowerCase())),
            ),
          }))
          .filter((collection) => collection.items.length > 0)
      : [];
  const loose = props.album === "all" ? items.filter((item) => item.collectionIds.length === 0) : items;
  const albumName =
    props.album === "all"
      ? "全部"
      : props.album === "inbox"
        ? "未归类"
        : props.collections.find((collection) => collection.id === props.album)?.name || "分类";
  if (!props.ready) {
    return (
      <section className="grid">
        <div className="empty">
          <p>正在打开云盘…</p>
        </div>
      </section>
    );
  }
  if (folders.length === 0 && loose.length === 0) {
    if (props.filter?.trim()) {
      return (
        <section className="grid">
          <div className="empty">
            <p>没有符合「{props.filter.trim()}」的文件。</p>
          </div>
        </section>
      );
    }
    const hint =
      props.album === "all"
        ? `在其他页面勾选素材，点「存档到云盘」。原文件会克隆到 ${props.cloudPath || "云盘目录"}，源文件留在原地。`
        : props.album === "inbox"
          ? "未归类的文件会在这里。框选后拖到左侧分类，或点分类旁的 +。"
          : `「${albumName}」还没有文件。框选后拖到左侧该分类，或点分类旁的 +。`;
    return (
      <section className="grid">
        <div className="empty">
          <p>{props.album === "all" ? "云盘还是空的。" : "这里还没有内容。"}</p>
          <p className="hint">{hint}</p>
        </div>
      </section>
    );
  }
  return (
    <section className="grid">
      {folders.map((collection) => (
        <button
          key={collection.id}
          type="button"
          className="card folder-card"
          title={`打开分类「${collection.name}」`}
          onClick={() => props.onAlbum(collection.id)}
        >
          <CloudFolderCover items={collection.items} />
          <div className="card-meta">
            <span className="name">{collection.name}</span>
            <span className="badge">{collection.items.length} 项</span>
          </div>
        </button>
      ))}
      {loose.map((item) => {
        const media: ExternalItem = { path: item.path, name: item.name, kind: mediaKind(item.name) };
        return (
          <div
            key={item.path}
            data-pick-kind="path"
            data-pick-id={item.path}
            className={`card ${props.pickedPath === item.path ? "card-active" : ""} ${props.selectedPaths.has(item.path) ? "card-selected" : ""}`}
          >
            <button
              type="button"
              className="card-check"
              title="勾选 / 取消"
              onClick={(e) => {
                e.stopPropagation();
                props.onToggle(item.path);
              }}
            >
              {props.selectedPaths.has(item.path) ? "✓" : ""}
            </button>
            <button
              type="button"
              className="card-body"
              draggable
              title="单击详情 · 拖到左侧分类归类 · 按住再拖可框选"
              onDragStart={(event) => props.onItemDragStart?.(event, item.path)}
              onDragEnd={() => props.onItemDragEnd?.()}
              onClick={() => props.onPick(media)}
            >
              <ExternalThumb item={media} />
              <div className="card-meta">
                <span className="name">{item.name}</span>
                <span className="badge">{item.collectionIds.length === 0 ? "未归类" : "分类"}</span>
              </div>
            </button>
          </div>
        );
      })}
    </section>
  );
}
