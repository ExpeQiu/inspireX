import { useEffect, useMemo, useState } from "react";
import { invoke } from "./bridge";

type ExternalItem = {
  path: string;
  name: string;
  kind: string;
};

type ExternalListing = {
  root: string;
  path: string;
  parent?: string | null;
  folders: ExternalItem[];
  media?: ExternalItem[];
  truncated?: boolean;
};

export type FolderPickerKind = "local" | "volumes";

type Props = {
  kind: FolderPickerKind;
  title: string;
  confirmLabel: string;
  pickFiles?: boolean;
  onPick: (path: string) => void;
  onCancel: () => void;
};

function isPhotosLibrary(path: string): boolean {
  return /\.photoslibrary$/i.test(path.replace(/\/$/, ""));
}

function shortcutsFor(home: string): { name: string; path: string; kind: FolderPickerKind }[] {
  const root = home.replace(/\/$/, "");
  const local = root
    ? [
        { name: "家目录", path: root, kind: "local" as const },
        { name: "桌面", path: `${root}/Desktop`, kind: "local" as const },
        { name: "图片", path: `${root}/Pictures`, kind: "local" as const },
        { name: "影片", path: `${root}/Movies`, kind: "local" as const },
        { name: "下载", path: `${root}/Downloads`, kind: "local" as const },
      ]
    : [];
  return [...local, { name: "外置盘", path: "/Volumes", kind: "volumes" }];
}

function folderLabel(path: string, fallback: string): string {
  if (isPhotosLibrary(path)) {
    const name = path.replace(/\/$/, "").split("/").pop() || fallback;
    if (/^Photos Library\.photoslibrary$/i.test(name)) return "照片";
    return name.replace(/\.photoslibrary$/i, "");
  }
  const parts = path.replace(/\/$/, "").split("/").filter(Boolean);
  return parts[parts.length - 1] || fallback;
}

function pathCrumbs(path: string, root: string): { name: string; path: string }[] {
  const full = path.replace(/\/$/, "");
  const rootNorm = root.replace(/\/$/, "");
  const base = full === rootNorm || full.startsWith(`${rootNorm}/`) ? rootNorm : full;
  const rest =
    full === base ? [] : full.slice(base.length).split("/").filter(Boolean);
  const crumbs = [{ name: folderLabel(base, "此文件夹"), path: base }];
  let acc = base;
  for (const part of rest) {
    acc = `${acc}/${part}`;
    crumbs.push({ name: folderLabel(acc, part), path: acc });
  }
  return crumbs;
}

export function FolderPicker({
  kind,
  title,
  confirmLabel,
  pickFiles = false,
  onPick,
  onCancel,
}: Props) {
  const [activeKind, setActiveKind] = useState<FolderPickerKind>(kind);
  const [homeRoot, setHomeRoot] = useState("");
  const [navPath, setNavPath] = useState<string | null>(null);
  const [listing, setListing] = useState<ExternalListing | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    setActiveKind(kind);
    setNavPath(null);
  }, [kind]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setBusy(true);
      setError(null);
      try {
        const next = await invoke<ExternalListing>("list_picker_dir", {
          path: navPath,
          kind: activeKind,
          includeMedia: pickFiles,
        });
        if (cancelled) return;
        setSelectedPath(null);
        setListing(next);
        console.info("[inspirex]", {
          event: pickFiles ? "file_picker_list" : "folder_picker_list",
          kind: activeKind,
          path: next.path,
          folders: next.folders.length,
          media: next.media?.length ?? 0,
        });
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeKind, navPath, pickFiles]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  useEffect(() => {
    if (activeKind === "local" && listing?.root) setHomeRoot(listing.root);
  }, [activeKind, listing?.root]);

  const shortcuts = useMemo(
    () => shortcutsFor(homeRoot || (activeKind === "local" ? listing?.root || "" : "")),
    [homeRoot, activeKind, listing?.root],
  );

  const images = useMemo(
    () => (listing?.media ?? []).filter((m) => m.kind === "image"),
    [listing],
  );

  const choosePath = !pickFiles ? selectedPath || listing?.path || "" : "";
  const atVolumesRoot =
    activeKind === "volumes" &&
    (choosePath === listing?.root || choosePath === "/Volumes" || choosePath === "");
  const canConfirm = !pickFiles && Boolean(choosePath) && !atVolumesRoot && !busy;
  const currentName = choosePath ? folderLabel(choosePath, "此文件夹") : "";
  const crumbs = listing ? pathCrumbs(listing.path, listing.root) : [];

  const enterDir = (path: string, nextKind?: FolderPickerKind) => {
    setSelectedPath(null);
    if (nextKind && nextKind !== activeKind) {
      setListing(null);
      setActiveKind(nextKind);
    }
    setNavPath(nextKind === "volumes" ? null : path);
  };

  const switchKind = (next: FolderPickerKind) => {
    setListing(null);
    setNavPath(null);
    setActiveKind(next);
  };

  return (
    <div className="folder-picker-backdrop" onClick={onCancel} role="presentation">
      <div
        className="folder-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-picker-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="folder-picker-head">
          <h2 id="folder-picker-title">{title}</h2>
          {crumbs.length > 0 ? (
            <nav className="folder-picker-crumbs" aria-label="当前路径">
              {crumbs.map((c, i) => (
                <span key={c.path} className="folder-picker-crumb">
                  {i > 0 ? <span className="folder-picker-crumb-sep">/</span> : null}
                  <button
                    type="button"
                    className={c.path === listing?.path ? "current" : ""}
                    title={c.path}
                    onClick={() => enterDir(c.path)}
                  >
                    {c.name}
                  </button>
                </span>
              ))}
            </nav>
          ) : (
            <p className="folder-picker-path">正在打开…</p>
          )}
        </header>
        {(pickFiles || shortcuts.length > 0) ? (
        <div className="folder-picker-shortcuts">
          {pickFiles ? (
            <>
              <button
                type="button"
                className={activeKind === "local" ? "active" : ""}
                onClick={() => switchKind("local")}
              >
                本机
              </button>
              <button
                type="button"
                className={activeKind === "volumes" ? "active" : ""}
                onClick={() => switchKind("volumes")}
              >
                外置卷
              </button>
            </>
          ) : null}
          {shortcuts.map((s) => {
            const here =
              s.kind === "volumes"
                ? activeKind === "volumes" &&
                  (listing?.path === "/Volumes" || listing?.path === listing?.root)
                : activeKind === "local" && listing?.path === s.path;
            return (
            <button
              key={s.path}
              type="button"
              className={here ? "active" : ""}
              onClick={() => enterDir(s.path, s.kind)}
            >
              {s.name}
            </button>
            );
          })}
        </div>
        ) : null}
        <div className="folder-picker-list">
          {listing?.parent ? (
            <button
              type="button"
              className="folder-picker-item folder-picker-up"
              onClick={() => enterDir(listing.parent || listing.root)}
            >
              <span className="folder-picker-icon">↑</span>
              <span>上一级</span>
            </button>
          ) : null}
          {busy && !listing ? (
            <p className="folder-picker-hint">{pickFiles ? "正在列出文件…" : "正在列出文件夹…"}</p>
          ) : null}
          {error ? <p className="folder-picker-error">{error}</p> : null}
          {!busy && listing && listing.folders.length === 0 && images.length === 0 && !error ? (
            <p className="folder-picker-hint">
              {isPhotosLibrary(listing.path)
                ? "这是照片图库，点下方按钮即可绑定。"
                : pickFiles
                  ? "此目录下没有图片，可进入子文件夹。"
                  : "此目录下没有子文件夹，可直接选择当前目录。"}
            </p>
          ) : null}
          {listing?.folders.map((f) => (
            <div
              key={f.path}
              className={`folder-picker-row ${!pickFiles && selectedPath === f.path ? "selected" : ""}`}
            >
              <button
                type="button"
                className="folder-picker-item"
                aria-pressed={!pickFiles && selectedPath === f.path}
                title={f.path}
                onClick={() => {
                  if (pickFiles) {
                    enterDir(f.path);
                    return;
                  }
                  setSelectedPath(f.path);
                }}
                onDoubleClick={() => enterDir(f.path)}
              >
                <span className="folder-picker-icon">📁</span>
                <span className="folder-picker-text">
                  <span className="folder-picker-name">{f.name}</span>
                  <span className="folder-picker-sub">{f.path}</span>
                </span>
              </button>
              <button
                type="button"
                className="folder-picker-open"
                title={`进入 ${f.name}`}
                aria-label={`进入 ${f.name}`}
                onClick={() => enterDir(f.path)}
              >
                ›
              </button>
            </div>
          ))}
          {pickFiles
            ? images.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  className="folder-picker-item folder-picker-file"
                  onClick={() => {
                    console.info("[inspirex]", {
                      event: "file_picker_confirm",
                      kind: activeKind,
                      path: f.path,
                    });
                    onPick(f.path);
                  }}
                >
                  <span className="folder-picker-icon">🖼</span>
                  <span className="folder-picker-name">{f.name}</span>
                </button>
              ))
            : null}
          {pickFiles && listing?.truncated ? (
            <p className="folder-picker-hint">图片较多，只显示了前一部分。请再进一层目录。</p>
          ) : null}
        </div>
        <footer className="folder-picker-foot">
          {!pickFiles && choosePath ? (
            <p className="folder-picker-choose" title={choosePath}>
              {choosePath}
            </p>
          ) : (
            <span />
          )}
          <div className="folder-picker-actions">
          <button type="button" onClick={onCancel}>
            取消
          </button>
          {pickFiles ? (
            <p className="folder-picker-hint">点图片即可选用</p>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={!canConfirm}
              title={choosePath}
              onClick={() => {
                if (!choosePath || !canConfirm) return;
                console.info("[inspirex]", {
                  event: "folder_picker_confirm",
                  kind: activeKind,
                  path: choosePath,
                  entered: choosePath === listing?.path,
                });
                onPick(choosePath);
              }}
            >
              {confirmLabel}
              {currentName ? `「${currentName}」` : ""}
            </button>
          )}
          </div>
        </footer>
      </div>
    </div>
  );
}
