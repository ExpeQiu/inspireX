export type SourceFolderKind = "local" | "volumes" | "hub";

export type SourceFolderDraft = {
  name: string;
  path: string;
  kind: SourceFolderKind;
  primary: boolean;
};

const KIND_LABEL: Record<SourceFolderKind, string> = {
  local: "本地库",
  volumes: "外置卷",
  hub: "中转站",
};

type Props = {
  rows: SourceFolderDraft[];
  busy?: boolean;
  onAdd: () => void;
  onRemove: (path: string) => void;
  onPrimary: (path: string) => void;
  onCancel: () => void;
  onSave: () => void;
};

export function SourceFoldersDialog({
  rows,
  busy,
  onAdd,
  onRemove,
  onPrimary,
  onCancel,
  onSave,
}: Props) {
  return (
    <div className="source-folders-backdrop" onClick={onCancel} role="presentation">
      <div
        className="source-folders"
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-folders-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="source-folders-head">
          <h2 id="source-folders-title">源文件夹</h2>
          <button type="button" className="source-folders-close" onClick={onCancel} aria-label="关闭">
            ×
          </button>
        </header>
        <p className="source-folders-lead">
          上面是已经关联的目录，「全部素材」会链接展示里面的图片。下面可以继续追加。只做索引，不复制原文件。
        </p>
        <ul className="source-folders-list">
          {rows.length === 0 ? (
            <li className="source-folders-empty">还没有关联文件夹</li>
          ) : (
            rows.map((row) => (
              <li key={`${row.kind}:${row.path}`} className={row.primary ? "is-primary" : ""}>
                <span className="source-folders-icon" aria-hidden>
                  <FolderIcon />
                </span>
                <span className="source-folders-name" title={row.path}>
                  {row.name}
                </span>
                <span className="source-folders-kind">{KIND_LABEL[row.kind]}</span>
                {row.primary ? (
                  <span className="source-folders-primary">主要</span>
                ) : (
                  <button
                    type="button"
                    className="source-folders-set"
                    onClick={() => onPrimary(row.path)}
                    disabled={busy}
                  >
                    设为主要
                  </button>
                )}
                <button
                  type="button"
                  className="source-folders-remove"
                  aria-label={`移除 ${row.name}`}
                  title="从关联中移除（不删原文件）"
                  onClick={() => onRemove(row.path)}
                  disabled={busy}
                >
                  ×
                </button>
              </li>
            ))
          )}
        </ul>
        <button type="button" className="source-folders-add" onClick={onAdd} disabled={busy}>
          <span aria-hidden>＋</span>
          添加文件夹
        </button>
        <footer className="source-folders-foot">
          <button type="button" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="source-folders-save" onClick={onSave} disabled={busy}>
            保存
          </button>
        </footer>
      </div>
    </div>
  );
}

function FolderIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path
        d="M2 4.2c0-.7.5-1.2 1.2-1.2h3l1.2 1.3H12.8c.7 0 1.2.5 1.2 1.2v6.3c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2V4.2Z"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}
