import { useState } from "react";

export type BatchTagOption = {
  name: string;
  hex: string;
};

type Props = {
  tags: BatchTagOption[];
  selectedCount: number;
  busy?: boolean;
  onCancel: () => void;
  onApply: (names: string[]) => void;
};

export function BatchTagDialog({ tags, selectedCount, busy, onCancel, onApply }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = (name: string) => {
    setPicked((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]));
  };
  return (
    <div className="source-folders-backdrop" onClick={onCancel} role="presentation">
      <div
        className="source-folders batch-tag-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-tag-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="source-folders-head">
          <h2 id="batch-tag-title">批量标签</h2>
          <button type="button" className="source-folders-close" onClick={onCancel} aria-label="关闭">
            ×
          </button>
        </header>
        <p className="source-folders-lead">
          已选 {selectedCount} 个图片或视频。勾选要贴上的标签，会追加到原有标签上。列表与素材库侧栏「标签」相同。
        </p>
        <ul className="source-folders-list">
          {tags.length === 0 ? (
            <li className="source-folders-empty">还没有可用标签。到素材库左侧「标签」点 + 新建。</li>
          ) : (
            tags.map((tag) => (
              <li key={tag.name}>
                <label className="source-folders-check">
                  <input
                    type="checkbox"
                    checked={picked.includes(tag.name)}
                    disabled={busy}
                    onChange={() => toggle(tag.name)}
                  />
                  <span className="tag-dot" style={{ background: tag.hex }} aria-hidden />
                  <span className="source-folders-name">{tag.name}</span>
                </label>
              </li>
            ))
          )}
        </ul>
        <footer className="source-folders-foot">
          <button type="button" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => onApply(picked)}
            disabled={busy || picked.length === 0 || selectedCount === 0}
          >
            贴上
          </button>
        </footer>
      </div>
    </div>
  );
}
