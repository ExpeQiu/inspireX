import { ExternalThumb, type ExternalItem, type ExternalListing } from "./ExternalThumb";

export type CloudViewProps = {
  slot: "sidebar" | "grid";
  cloudPath: string;
  listing: ExternalListing | null;
  browseError: string | null;
  pickedPath: string | null;
  selectedPaths?: ReadonlySet<string>;
  onOpenFolder: (path: string) => void;
  onPickMedia: (item: ExternalItem) => void;
};

export function CloudView(props: CloudViewProps) {
  if (props.slot === "sidebar") {
    return (
      <>
        <p className="nav-hint">
          克隆原文件到此目录。与百度云盘的同步请在百度网盘客户端里把该文件夹配成同步目录。
        </p>
        <div className="nav-item active" title={props.cloudPath || undefined}>
          云盘
        </div>
      </>
    );
  }

  const { cloudPath, listing, browseError, pickedPath, selectedPaths, onOpenFolder, onPickMedia } = props;
  return (
    <section className="grid">
      {!listing ? (
        <div className="empty">
          <p>{browseError ? "云盘目录不可用" : "正在打开云盘…"}</p>
          <p className="hint">{browseError || cloudPath}</p>
        </div>
      ) : listing.folders.length === 0 && listing.media.length === 0 ? (
        <div className="empty">
          <p>云盘还是空的。</p>
          <p className="hint">
            在其他页面勾选素材，点「存档到云盘」。原文件会克隆到 {cloudPath || "云盘目录"}，源文件留在原地。
          </p>
        </div>
      ) : (
        <>
          {listing.folders.map((f) => (
            <button
              key={f.path}
              type="button"
              className="card folder-card"
              onClick={() => onOpenFolder(f.path)}
            >
              <div className="thumb folder-thumb">文件夹</div>
              <div className="card-meta">
                <span className="name">{f.name}</span>
                <span className="badge">DIR</span>
              </div>
            </button>
          ))}
          {listing.media.map((m) => (
            <div
              key={m.path}
              data-pick-kind="path"
              data-pick-id={m.path}
              className={`card ${pickedPath === m.path ? "card-active" : ""} ${selectedPaths?.has(m.path) ? "card-selected" : ""}`}
            >
              <button type="button" className="card-body" onClick={() => onPickMedia(m)}>
                <ExternalThumb item={m} />
                <div className="card-meta">
                  <span className="name">{m.name}</span>
                  <span className="badge">克隆</span>
                </div>
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
