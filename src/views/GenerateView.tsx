import type { DragEvent as ReactDragEvent, MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { convertFileSrc } from "../bridge";
import { PATHS, promptCategoryPath } from "../routes";
import { RatioThumb } from "./ExternalThumb";

export type GeneratePage = "prompt" | "generate" | "created";

export type GenerateCategory = {
  id: string;
  name: string;
  itemCount?: number;
  sourceKey?: string | null;
};

export type GeneratePreset = {
  id: string;
  name: string;
  body: string;
  imagePath?: string | null;
  categoryId?: string | null;
  sourceKind?: string;
};

export type GenerateFolderOption = { id: string; name: string };

export type GenerateResultCard = {
  id: string;
  filename: string;
  thumbSrc: string | null;
  width?: number | null;
  height?: number | null;
  background?: string;
  badge: string;
  borderColor: string;
};

export type GenerateJobBrief = {
  id: string;
  status: string;
  prompt?: string;
  size?: string;
  provider?: string;
  model?: string;
  outputPaths?: string[];
};

type GenerateViewProps = {
  slot: "sidebar" | "main";
  view: GeneratePage;
  categories: GenerateCategory[];
  categoryId: string | null;
  editingId: string | null;
  onOpenPrompts: (event: MouseEvent<HTMLAnchorElement>) => void;
  onOpenCategory: (id: string, event: MouseEvent<HTMLAnchorElement>) => void;
  onCreateCategory: () => void;
  onDeleteCategory: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
  onOpenGenerate: (event: MouseEvent<HTMLAnchorElement>) => void;
  onOpenCreated: (event: MouseEvent<HTMLAnchorElement>) => void;
  formOpen: boolean;
  promptName: string;
  onPromptName: (value: string) => void;
  formCategoryId: string | null;
  onFormCategoryId: (id: string | null) => void;
  promptBody: string;
  onPromptBody: (value: string) => void;
  imagePath: string | null;
  onBindImage: (path: string) => void;
  onImageDropFailed: () => void;
  onImagePreviewFailed: () => void;
  onClearImage: () => void;
  onSavePreset: () => void;
  onCancelForm: () => void;
  onPickImage: () => void;
  onMineImage: () => void;
  busy: boolean;
  presets: GeneratePreset[];
  visiblePresets: GeneratePreset[];
  onApplyPreset: (id: string) => void;
  onEditPreset: (preset: GeneratePreset) => void;
  onDeletePreset: (id: string) => void;
  appliedId: string | null;
  onClearApplied: () => void;
  genPrompt: string;
  onGenPrompt: (value: string) => void;
  genN: number;
  onGenN: (value: number) => void;
  genSize: string;
  onGenSize: (value: string) => void;
  folderId: string | null;
  folders: GenerateFolderOption[];
  onFolderId: (id: string | null) => void;
  imageGenProvider?: string | null;
  onGenerate: () => void;
  canImport: boolean;
  onImport: (jobId?: string) => void;
  onSaveCurrent: () => void;
  activeJob: GenerateJobBrief | null;
  filterId: string | null;
  onClearFilter: () => void;
  staging: string[];
  onOpenStaging: (path: string, jobId: string) => void;
  picked: { path: string; jobId: string } | null;
  pickedJob: GenerateJobBrief | null;
  onClosePicked: () => void;
  onRevealPicked: (path: string) => void;
  tagFilter: string | null;
  resultCards: GenerateResultCard[];
  selectedId: string | null;
  onCardPointerDown: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onCardPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onCardPointerUp: (id: string) => void;
  onCardPointerCancel: () => void;
};

function fileBaseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || path;
}

function jobStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return "生成中";
    case "generated":
      return "已生成";
    case "done":
      return "已入库";
    case "error":
      return "失败";
    default:
      return status;
  }
}

function providerHint(provider?: string | null): string {
  if (provider === "minimax") {
    return "当前 MiniMax。先生成预览，确认后再入库。服务商可在侧栏「设置」更改。";
  }
  if (provider === "openai_compat") {
    return "当前 OpenAI 兼容 Images API。先生成，再入库。服务商可在侧栏「设置」更改。";
  }
  return "当前 mock。先生成占位图，再入库。侧栏「设置」可配置真实生图服务。";
}

export function GenerateView(props: GenerateViewProps) {
  if (props.slot === "sidebar") return <GenerateSidebar {...props} />;
  if (props.view === "prompt") return <PromptLibrary {...props} />;
  if (props.view === "generate") return <GenerateStudio {...props} />;
  return null;
}

function GenerateSidebar(props: GenerateViewProps) {
  return (
    <>
      <div className={`nav-row ${props.view === "prompt" && !props.categoryId ? "active" : ""}`}>
        <a
          className={`nav-item ${props.view === "prompt" && !props.categoryId ? "active" : ""}`}
          href={PATHS.generatePrompt}
          onClick={props.onOpenPrompts}
        >
          prompt
        </a>
        <button
          type="button"
          className="nav-tag-apply nav-add-always"
          title="新建 prompt 分类"
          aria-label="新建 prompt 分类"
          onClick={props.onCreateCategory}
        >
          +
        </button>
      </div>
      {props.categories.map((category) => (
        <div
          key={category.id}
          className={`nav-row nav-sub ${props.view === "prompt" && props.categoryId === category.id ? "active" : ""}`}
        >
          <a
            className="nav-item"
            href={promptCategoryPath(category.id)}
            onClick={(event) => props.onOpenCategory(category.id, event)}
          >
            {category.name}
            {category.sourceKey ? <span className="nav-badge">片库</span> : null}
            {category.itemCount ? <span className="nav-count">{category.itemCount}</span> : null}
          </a>
          {category.sourceKey ? null : (
            <button
              type="button"
              className="nav-del"
              title="删除分类（不删 prompt）"
              aria-label={`删除分类 ${category.name}`}
              onClick={(event) => props.onDeleteCategory(category.id, event)}
            >
              ×
            </button>
          )}
        </div>
      ))}
      <a
        className={`nav-item ${props.view === "generate" ? "active" : ""}`}
        href={PATHS.generate}
        onClick={props.onOpenGenerate}
      >
        AI生图
      </a>
      <a
        className={`nav-item ${props.view === "created" ? "active" : ""}`}
        href={PATHS.generateCreated}
        onClick={props.onOpenCreated}
      >
        AI作品集
      </a>
    </>
  );
}

function PromptLibrary(props: GenerateViewProps) {
  return (
    <section className="panel">
      {props.formOpen ? (
        <div className="form-card">
          <div className="prompt-form-layout">
            <div className="prompt-form-fields">
              <label className="tag-label">
                名称
                <input
                  value={props.promptName}
                  onChange={(e) => props.onPromptName(e.target.value)}
                  placeholder="例如 暖色静物"
                />
              </label>
              <label className="tag-label">
                分类
                <select
                  value={props.formCategoryId || ""}
                  onChange={(e) => props.onFormCategoryId(e.target.value || null)}
                >
                  <option value="">（未分类）</option>
                  {props.categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tag-label">
                提示词
                <textarea
                  rows={5}
                  value={props.promptBody}
                  onChange={(e) => props.onPromptBody(e.target.value)}
                  placeholder="例如：暖色陶罐静物，侧光，胶片质感"
                />
              </label>
            </div>
            <div className="prompt-image-pane">
              <div className="prompt-image-label">图片</div>
              <div
                className={`prompt-image-frame${props.imagePath ? "" : " prompt-image-empty"}`}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(event: ReactDragEvent<HTMLDivElement>) => {
                  event.preventDefault();
                  const files = Array.from(event.dataTransfer.files);
                  const path = files
                    .map((file) => (file as File & { path?: string }).path)
                    .find((item): item is string => Boolean(item));
                  if (path) props.onBindImage(path);
                  else props.onImageDropFailed();
                }}
              >
                {props.imagePath ? (
                  <img
                    src={convertFileSrc(props.imagePath)}
                    alt={fileBaseName(props.imagePath)}
                    onError={props.onImagePreviewFailed}
                  />
                ) : (
                  <span>选择或拖入参考图，与这条提示词关联</span>
                )}
              </div>
            </div>
          </div>
          <p className="hint">集中管理常用生图提示词。保存后可在「AI生图」一键填入。图片只链接原文件，不另存副本。</p>
          <div className="prompt-form-footer">
            <div className="form-actions">
              <button type="button" className="primary" disabled={props.busy} onClick={props.onSavePreset}>
                {props.editingId ? "保存修改" : "保存"}
              </button>
              <button type="button" onClick={props.onCancelForm}>
                取消
              </button>
            </div>
            <div className="form-actions">
              <button type="button" onClick={props.onPickImage} disabled={props.busy}>
                选择图片
              </button>
              <button
                type="button"
                onClick={props.onMineImage}
                disabled={props.busy || !props.imagePath}
                title="根据参考图逆向生成名称和提示词"
              >
                挖掘
              </button>
              {props.imagePath ? (
                <button type="button" onClick={props.onClearImage}>
                  清除
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : props.visiblePresets.length === 0 ? (
        <div className="empty">
          <p>
            {props.presets.length === 0
              ? "还没有常用 prompt。可点右上角「同步片库」接入 VPromptStore，或「添加」自己写一条。"
              : "这个分类还没有 prompt。点「添加」写入，或先看全部。"}
          </p>
        </div>
      ) : (
        <section className="grid result-grid">
          {props.visiblePresets.map((preset) => (
            <div
              key={preset.id}
              className={`card prompt-tile ${props.editingId === preset.id ? "card-active" : ""}`}
            >
              <button
                type="button"
                className="card-body"
                onClick={() => props.onApplyPreset(preset.id)}
                title="用于生图"
              >
                <div className="prompt-tile-image">
                  {preset.imagePath ? (
                    <img src={convertFileSrc(preset.imagePath)} alt={preset.name} />
                  ) : (
                    <span className="prompt-tile-ph">{preset.name.slice(0, 2) || "P"}</span>
                  )}
                </div>
                <div className="card-meta prompt-tile-caption">
                  <span className="name">
                    {preset.name}
                    {preset.sourceKind === "vprompt" ? <span className="nav-badge">片库</span> : null}
                  </span>
                  <span className="prompt-tile-text">{preset.body}</span>
                </div>
              </button>
              <div className="prompt-tile-actions">
                <button type="button" title="编辑" onClick={() => props.onEditPreset(preset)}>
                  编辑
                </button>
                <button
                  type="button"
                  className="danger"
                  title="删除"
                  onClick={() => props.onDeletePreset(preset.id)}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
    </section>
  );
}

function GenerateStudio(props: GenerateViewProps) {
  const uncategorized = props.presets.filter((preset) => !preset.categoryId);
  return (
    <section className="panel panel-split">
      <div className="panel-left">
        <div className="form-card">
          {props.presets.length > 0 ? (
            <label className="tag-label">
              常用 prompt
              <select
                value={props.appliedId || ""}
                onChange={(e) => {
                  const id = e.target.value;
                  if (!id) {
                    props.onClearApplied();
                    return;
                  }
                  props.onApplyPreset(id);
                }}
              >
                <option value="">（直接填写）</option>
                {props.categories.map((category) => {
                  const items = props.presets.filter((preset) => preset.categoryId === category.id);
                  if (items.length === 0) return null;
                  return (
                    <optgroup key={category.id} label={category.name}>
                      {items.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.name}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
                {uncategorized.length > 0 ? (
                  <optgroup label={props.categories.length ? "未分类" : "常用 prompt"}>
                    {uncategorized.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
          ) : null}
          <label className="tag-label">
            描述
            <textarea
              rows={4}
              value={props.genPrompt}
              onChange={(e) => props.onGenPrompt(e.target.value)}
              placeholder="例如：暖色陶罐静物，侧光，胶片质感"
            />
          </label>
          <div className="form-row">
            <label className="tag-label">
              张数
              <input
                type="number"
                min={1}
                max={8}
                value={props.genN}
                onChange={(e) => props.onGenN(Math.min(8, Math.max(1, Number(e.target.value) || 1)))}
              />
            </label>
            <label className="tag-label">
              尺寸
              <select value={props.genSize} onChange={(e) => props.onGenSize(e.target.value)}>
                <option value="512x512">512×512</option>
                <option value="768x768">768×768</option>
                <option value="1024x1024">1024×1024</option>
                <option value="1280x720">1280×720（16:9）</option>
              </select>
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
          <p className="hint">{providerHint(props.imageGenProvider)}</p>
          <div className="form-actions">
            <button type="button" className="primary" disabled={props.busy} onClick={props.onGenerate}>
              {props.busy ? "处理中…" : "生成"}
            </button>
            <button type="button" disabled={props.busy || !props.canImport} onClick={() => props.onImport()}>
              入库
            </button>
            <button type="button" disabled={props.busy || !props.genPrompt.trim()} onClick={props.onSaveCurrent}>
              保存为常用
            </button>
          </div>
        </div>
      </div>
      <div className="panel-right">
        <div className="result-head">
          <span>
            {props.picked ? "详情" : "结果"}
            {props.picked
              ? ` · ${fileBaseName(props.picked.path)}`
              : props.filterId
                ? ` · 本次任务${props.activeJob ? ` · ${jobStatusLabel(props.activeJob.status)}` : ""}`
                : " · 全部"}
            {props.picked
              ? ""
              : ` ${props.activeJob?.status === "generated" ? `${props.staging.length} 张待入库` : `${props.resultCards.length} 张`}`}
          </span>
          {props.picked ? (
            <button type="button" className="linkish linkish-sm" onClick={props.onClosePicked}>
              返回结果
            </button>
          ) : props.filterId ? (
            <button type="button" className="linkish linkish-sm" onClick={props.onClearFilter}>
              看全部
            </button>
          ) : null}
        </div>
        {props.picked ? (
          <div className="gen-detail">
            {(props.pickedJob?.outputPaths?.length ?? 0) > 1 ? (
              <div className="gen-strip">
                {(props.pickedJob?.outputPaths ?? []).map((path) => (
                  <button
                    key={path}
                    type="button"
                    className={`card gen-strip-card ${props.picked?.path === path ? "card-active" : ""}`}
                    onClick={() => props.onOpenStaging(path, props.picked?.jobId ?? "")}
                    title={fileBaseName(path)}
                  >
                    <RatioThumb src={convertFileSrc(path)} alt={fileBaseName(path)} cacheKey={`strip-${path}`} />
                  </button>
                ))}
              </div>
            ) : null}
            <div className="gen-detail-preview">
              <img src={convertFileSrc(props.picked.path)} alt={fileBaseName(props.picked.path)} />
            </div>
            <h2>{fileBaseName(props.picked.path)}</h2>
            <dl>
              <div>
                <dt>描述</dt>
                <dd>{props.pickedJob?.prompt || "—"}</dd>
              </div>
              <div>
                <dt>尺寸</dt>
                <dd>{props.pickedJob?.size || "—"}</dd>
              </div>
              <div>
                <dt>模型</dt>
                <dd>
                  {props.pickedJob?.provider
                    ? `${props.pickedJob.provider}/${props.pickedJob.model}`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>待入库</dd>
              </div>
              <div>
                <dt>路径</dt>
                <dd className="path-dd">{props.picked.path}</dd>
              </div>
            </dl>
            <p className="hint">确认后再入库，写入素材库。同一任务会一并入库。</p>
            <div className="detail-actions">
              <button
                type="button"
                className="primary"
                disabled={props.busy || !props.pickedJob}
                onClick={() => props.onImport(props.picked?.jobId)}
              >
                {props.busy ? "处理中…" : "入库"}
              </button>
              <button type="button" onClick={() => props.onRevealPicked(props.picked?.path ?? "")}>
                Finder 显示
              </button>
            </div>
          </div>
        ) : (
          <section className="grid result-grid">
            {props.staging.length > 0 ? (
              props.staging.map((path) => (
                <button
                  key={path}
                  type="button"
                  className="card"
                  onClick={() => {
                    if (!props.activeJob) return;
                    props.onOpenStaging(path, props.activeJob.id);
                  }}
                  title="单击查看详情"
                >
                  <RatioThumb src={convertFileSrc(path)} alt={fileBaseName(path)} cacheKey={path} />
                  <div className="card-meta">
                    <span className="name">{fileBaseName(path)}</span>
                    <span className="badge">待入库</span>
                  </div>
                </button>
              ))
            ) : props.resultCards.length === 0 ? (
              <div className="empty">
                <p>
                  {props.tagFilter
                    ? `没有带「${props.tagFilter}」标签的生成图。`
                    : props.activeJob?.status === "generated"
                      ? "生成文件丢失，请重新生成。"
                      : "填写左侧描述并生成，再在这里预览、入库。"}
                </p>
              </div>
            ) : (
              props.resultCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className={`card ${props.selectedId === card.id ? "card-active" : ""}`}
                  onPointerDown={(event) => props.onCardPointerDown(card.id, event)}
                  onPointerMove={props.onCardPointerMove}
                  onPointerUp={() => props.onCardPointerUp(card.id)}
                  onPointerCancel={props.onCardPointerCancel}
                  title="单击详情 · 拖动可拖出"
                  style={{ borderColor: card.borderColor }}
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
              ))
            )}
          </section>
        )}
      </div>
    </section>
  );
}
