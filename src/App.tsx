import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { convertFileSrc, hasTauriIpc, invoke, thumbSrc } from "./bridge";
import { pickDirectory, pickFiles, splitPathList } from "./desktop";
import { catalogTagsToCreate, mergeTagNames } from "./batchTags";
import {
  clientBox,
  coveredPicks,
  marqueeShouldArm,
  selectionAfterMarquee,
  type ClientBox,
  type PickRect,
} from "./marquee";
import {
  concealAction,
  concealTargets,
  hideItems,
  isHiddenAsset,
  isHiddenPath,
  omitHiddenAssets,
  omitHiddenPaths,
  parseHidden,
  showItems,
  type HiddenLibrary,
} from "./libraryHidden";
import {
  emptyShelved,
  omitShelvedAssets,
  omitShelvedPaths,
  parseShelved,
  type ShelvedLibrary,
} from "./libraryShelved";
import { BatchTagDialog } from "./BatchTagDialog";
import { FolderPicker, type FolderPickerKind } from "./FolderPicker";
import {
  LinkedFolderFilterDialog,
  SourceFoldersDialog,
  type SourceFolderDraft,
  type SourceFolderKind,
} from "./SourceFoldersDialog";
import { SettingsPanel } from "./Settings";
import {
  appModule,
  defaultBrowsePath,
  folderPath,
  ORGANIZE_DIMS,
  parseAppUrl,
  parseOrganizeDim,
  PATHS,
  sameRoute,
  toHref,
  type BrowseKind,
  type GenerateView,
  type Mode,
  type OrganizeDim,
} from "./routes";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { CloudView, type CloudCollection, type CloudItem } from "./views/CloudView";
import { LifeView, type LifeCollection, type LifeItem } from "./views/LifeView";
import {
  CollectView,
  collectCardCopy,
  collectIsVideo,
  collectSourceGroups,
  collectSourceOf,
} from "./views/CollectView";
import {
  SubscribeView,
  isPinterestUrl,
  sourceKindLabel,
  type SubscribeKind,
} from "./views/SubscribeView";
import { GenerateView as GenerateScreen } from "./views/GenerateView";
import {
  ExternalThumb,
  GRID_CELL_BASE,
  GridScaleContext,
  RatioThumb,
  thumbSideForScale,
  type ExternalItem,
  type ExternalListing,
} from "./views/ExternalThumb";
import "./App.css";

type FolderPickerState = {
  purpose: "index" | "hub" | "prompt-image" | "vprompt" | "source-add";
  kind: FolderPickerKind;
};

type Asset = {
  id: string;
  filename: string;
  storedPath: string;
  thumbPath?: string | null;
  dominantColor?: string | null;
  clipStatus: string;
  createdAt: string;
  tags: string[];
  width?: number | null;
  height?: number | null;
  sourceUrl?: string | null;
  notes?: string | null;
  folderId?: string | null;
  sourceKind?: string | null;
  sourceRef?: string | null;
  fileSize?: number | null;
  contentHash?: string | null;
};

type LibraryInfo = {
  libraryPath: string;
  thumbRoot?: string;
  aiMockMode: boolean;
  assetCount: number;
  ingestPort?: number;
  clipModel?: string;
  imageGenProvider?: string;
};

type Folder = {
  id: string;
  name: string;
  parentId?: string | null;
  itemCount?: number;
};

type Tag = {
  id: string;
  name: string;
  color?: string | null;
};

type ImportResult = {
  imported: number;
  skipped: number;
  errors: string[];
  runId: string;
};

type CollectArchive = {
  id: string;
  url: string;
  kind: string;
  imported: number;
  skipped: number;
  error?: string | null;
  runId?: string | null;
  createdAt: string;
};

type Source = {
  id: string;
  name: string;
  kind: string;
  url: string;
  intervalMin: number;
  folderId?: string | null;
  enabled: boolean;
  lastRunAt?: string | null;
  lastError?: string | null;
  createdAt: string;
};

type GenJob = {
  id: string;
  prompt: string;
  n: number;
  size: string;
  provider: string;
  model: string;
  status: string;
  folderId?: string | null;
  error?: string | null;
  runId?: string | null;
  imported: number;
  createdAt: string;
  finishedAt?: string | null;
  outputPaths?: string[];
};

type PickedGen = {
  path: string;
  jobId: string;
};

type PromptPreset = {
  id: string;
  name: string;
  body: string;
  imagePath?: string | null;
  categoryId?: string | null;
  createdAt: string;
  updatedAt: string;
  sourceKind?: string;
  sourceUid?: string | null;
};

type PromptCategory = {
  id: string;
  name: string;
  createdAt: string;
  itemCount?: number;
  sourceKey?: string | null;
};

type VpromptStatus = {
  root: string;
  ready: boolean;
  lastSyncAt?: string | null;
  lastRunId?: string | null;
  lastInserted?: number;
  lastUpdated?: number;
  lastPruned?: number;
  lastTotal?: number;
};

type VpromptSyncResult = {
  runId: string;
  root: string;
  categories: number;
  inserted: number;
  updated: number;
  pruned: number;
  total: number;
  skipped: number;
};

type MinedPrompt = {
  name: string;
  body: string;
  provider: string;
};

type PhotosTaxonomyItem = { name: string; count: number };
type PhotosTaxonomy = {
  libraryPath: string;
  people: PhotosTaxonomyItem[];
  places: PhotosTaxonomyItem[];
  keywords: PhotosTaxonomyItem[];
  available: boolean;
  detail?: string | null;
};

type FolderContents = {
  folder: Folder;
  assets: Asset[];
  media: ExternalItem[];
};

type FinderTag = {
  name: string;
  color: number;
  hex: string;
};

type FinderTagValue = {
  name: string;
  color: number;
};

type PinnedFolder = { name: string; path: string; primary?: boolean };

type HubSuggestion = { name: string; path: string };
type HubStatus = {
  bound: boolean;
  path: string;
  suggestions: HubSuggestion[];
};
type HubCopyResult = {
  copied: number;
  skipped: number;
  dest: string;
  errors: string[];
};
type CloudStatus = { path: string; ready: boolean };
type CloudArchiveResult = {
  copied: number;
  skipped: number;
  dest: string;
  errors: string[];
  runId: string;
};
type LifeSnapshot = { collections: LifeCollection[]; items: LifeItem[] };
type LifeAddResult = { added: number; already: number; skipped: number };
type CloudSnapshot = { root: string; collections: CloudCollection[]; items: CloudItem[] };
type CloudAssignResult = { added: number; already: number; skipped: number };

type OrganizeResult = {
  runId: string;
  scanned: number;
  tagged: number;
  aiUsed?: number;
  categories?: string[];
};

type AiTagState = "wait" | "run" | "ok" | "empty" | "fail";

type AiTagItem = {
  key: string;
  name: string;
  kind: "入库" | "链接";
  assetId?: string;
  path?: string;
  preview: string;
  state: AiTagState;
  tags: string[];
  dropped: string[];
  error?: string;
};

type AiTagSession = {
  phase: "confirm" | "run" | "done";
  scope: "picked" | "inbox";
  items: AiTagItem[];
  stopped: boolean;
};

function fileBase(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(cut + 1) : path;
}

function AiTagDialog({
  session,
  saving,
  onCancel,
  onStart,
  onStop,
  onClose,
  onToggleTag,
  onConfirm,
}: {
  session: AiTagSession;
  saving: boolean;
  onCancel: () => void;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
  onToggleTag: (key: string, tag: string) => void;
  onConfirm: () => void;
}) {
  const finished = session.items.filter((item) => item.state !== "wait" && item.state !== "run").length;
  const tagged = session.items.filter((item) => item.state === "ok").length;
  const failed = session.items.filter((item) => item.state === "fail").length;
  const running = session.items.find((item) => item.state === "run");
  useEffect(() => {
    if (!running) return;
    document.querySelector(".ai-tag-row[data-state='run']")?.scrollIntoView({ block: "nearest" });
  }, [running]);
  const droppedCount = session.items.reduce((sum, item) => sum + (item.dropped?.length ?? 0), 0);
  const lead =
    session.phase === "confirm"
      ? session.scope === "picked"
        ? `已勾选 ${session.items.length} 张。确认后才会看图。能对上的现有分类会优先使用，对不上才新建，不移动原文件。`
        : `当前没有勾选。确认后会打标未分类的全部 ${session.items.length} 张。`
      : session.phase === "run"
        ? `正在打标 ${finished}/${session.items.length}${running ? ` · ${running.name}` : ""}`
        : `${session.stopped ? "已停止" : "打标结束"}。完成 ${finished}/${session.items.length}，写出标签 ${tagged} 张，失败 ${failed} 张。点标签可取消，确认后才会从分类里去掉。${droppedCount ? `已取消 ${droppedCount} 个。` : ""}`;
  const dismiss = session.phase === "done" ? onClose : session.phase === "confirm" ? onCancel : undefined;
  return (
    <div className="source-folders-backdrop" role="presentation" onClick={dismiss}>
      <div
        className="source-folders ai-tag-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-tag-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="source-folders-head">
          <h2 id="ai-tag-title">AI 打标</h2>
          {session.phase === "run" ? null : (
            <button type="button" className="source-folders-close" onClick={dismiss} aria-label="关闭">
              ×
            </button>
          )}
        </header>
        <p className="source-folders-lead">{lead}</p>
        <ul className="source-folders-list ai-tag-list">
          {session.items.map((item) => {
            const src = item.preview ? thumbSrc(item.preview, 160) : "";
            const pending =
              item.state === "wait"
                ? "等待"
                : item.state === "run"
                  ? "看图中"
                  : item.state === "empty"
                    ? "没有主体标签"
                    : item.state === "fail"
                      ? item.error || "失败"
                      : "";
            return (
              <li key={item.key} className="ai-tag-row" data-state={item.state}>
                {src ? (
                  <img className="ai-tag-thumb" src={src} alt="" />
                ) : (
                  <span className="ai-tag-thumb ai-tag-thumb-empty" />
                )}
                <div className="ai-tag-body">
                  <span className="ai-tag-name" title={item.path || item.name}>
                    {item.name}
                  </span>
                  {item.state === "ok" ? (
                    <span className="ai-tag-tags">
                      {item.tags.map((tag) => {
                        const off = (item.dropped ?? []).includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            className={`ai-tag-chip${off ? " ai-tag-chip-off" : ""}`}
                            aria-pressed={!off}
                            disabled={saving || session.phase !== "done"}
                            onClick={() => onToggleTag(item.key, tag)}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </span>
                  ) : (
                    <span className={`ai-tag-result ai-tag-result-${item.state}`}>{pending}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <footer className="source-folders-foot">
          {session.phase === "confirm" ? (
            <>
              <button type="button" onClick={onCancel}>
                取消
              </button>
              <button type="button" className="source-folders-save" onClick={onStart}>
                开始打标
              </button>
            </>
          ) : null}
          {session.phase === "run" ? (
            <button type="button" onClick={onStop}>
              停止
            </button>
          ) : null}
          {session.phase === "done" ? (
            <>
              <button type="button" onClick={onClose} disabled={saving}>
                关闭
              </button>
              <button type="button" className="source-folders-save" onClick={onConfirm} disabled={saving}>
                {saving ? "确认中…" : "确认"}
              </button>
            </>
          ) : null}
        </footer>
      </div>
    </div>
  );
}

function isVideoFile(name: string): boolean {
  return /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(name);
}

const ORGANIZE_PREFIX = "整理/";

const AI_TAG_PREFIX = "整理/AI标/";

function aiTagLabels(tags: string[]): string[] {
  return tags
    .filter((tag) => tag.startsWith(AI_TAG_PREFIX))
    .map((tag) => tag.slice(AI_TAG_PREFIX.length))
    .filter((label) => label.length > 0 && !label.includes("/"));
}

type AiSubjectGroup = {
  label: string;
  assetIds: string[];
  paths: string[];
};

type FolderLayoutEntry = {
  parentId: string | null;
  showInLibrary: boolean;
};

const FOLDER_LAYOUT_KEY = "inspirex.folderLayout";

function readFolderLayout(): Record<string, FolderLayoutEntry> {
  try {
    const raw = localStorage.getItem(FOLDER_LAYOUT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<FolderLayoutEntry>>;
    const next: Record<string, FolderLayoutEntry> = {};
    for (const [id, entry] of Object.entries(parsed ?? {})) {
      if (!entry || typeof entry !== "object") continue;
      next[id] = {
        parentId: typeof entry.parentId === "string" && entry.parentId ? entry.parentId : null,
        showInLibrary: entry.showInLibrary !== false,
      };
    }
    return next;
  } catch {
    return {};
  }
}

function writeFolderLayout(layout: Record<string, FolderLayoutEntry>) {
  localStorage.setItem(FOLDER_LAYOUT_KEY, JSON.stringify(layout));
}

function withFolderSidebarVisible(
  layout: Record<string, FolderLayoutEntry>,
  id: string,
  visible: boolean,
): Record<string, FolderLayoutEntry> {
  const parentId = layout[id]?.parentId ?? null;
  const next = { ...layout };
  if (visible && !parentId) {
    delete next[id];
    return next;
  }
  next[id] = { parentId, showInLibrary: visible };
  return next;
}

function layoutParent(layout: Record<string, FolderLayoutEntry>, id: string): string | null {
  const parent = layout[id]?.parentId;
  return parent || null;
}

function layoutLevel(
  layout: Record<string, FolderLayoutEntry>,
  id: string,
  guard: Set<string> = new Set(),
): 1 | 2 | 3 {
  if (guard.has(id)) return 1;
  guard.add(id);
  const parent = layoutParent(layout, id);
  if (!parent || parent === id) return 1;
  const parentLevel = layoutLevel(layout, parent, guard);
  return parentLevel >= 2 ? 3 : ((parentLevel + 1) as 2 | 3);
}

type SubjectNode = { label: string; count: number; id: string | null; children: SubjectNode[] };

function subjectTree(
  buckets: [string, number][],
  folders: Folder[],
  layout: Record<string, FolderLayoutEntry>,
): SubjectNode[] {
  const idOf = (label: string) =>
    folders.find((folder) => folder.name === label && !folder.parentId)?.id ??
    folders.find((folder) => folder.name === label)?.id ??
    null;
  const nodes: SubjectNode[] = buckets.map(([label, count]) => ({
    label,
    count,
    id: idOf(label),
    children: [],
  }));
  const byId = new Map(nodes.filter((node) => node.id).map((node) => [node.id as string, node]));
  const roots: SubjectNode[] = [];
  for (const node of nodes) {
    const parent = node.id ? layoutParent(layout, node.id) : null;
    const parentNode = parent ? byId.get(parent) : undefined;
    if (parentNode && parentNode !== node) parentNode.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function subjectNavRows(
  buckets: [string, number][],
  folders: Folder[],
  layout: Record<string, FolderLayoutEntry>,
  folded: Record<string, boolean>,
) {
  const rows: { label: string; count: number; depth: number; hasChildren: boolean }[] = [];
  const walk = (list: SubjectNode[], depth: number) => {
    list.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh"));
    for (const node of list) {
      const hasChildren = node.children.length > 0;
      rows.push({ label: node.label, count: node.count, depth, hasChildren });
      if (!folded[node.label]) walk(node.children, Math.min(depth + 1, 2));
    }
  };
  walk(subjectTree(buckets, folders, layout), 0);
  return rows;
}

/** 点某一级时，网格包含它自己和下面每一级里的图片。 */
function subjectBranchLabels(
  label: string,
  buckets: [string, number][],
  folders: Folder[],
  layout: Record<string, FolderLayoutEntry>,
): Set<string> {
  const scope = new Set<string>([label]);
  const walk = (list: SubjectNode[]): boolean => {
    for (const node of list) {
      if (node.label === label) {
        const collect = (item: SubjectNode) => {
          scope.add(item.label);
          item.children.forEach(collect);
        };
        collect(node);
        return true;
      }
      if (walk(node.children)) return true;
    }
    return false;
  };
  walk(subjectTree(buckets, folders, layout));
  return scope;
}

function libraryFolderRows(folders: Folder[], layout: Record<string, FolderLayoutEntry>) {
  const visible = new Set(
    folders.filter((folder) => layout[folder.id]?.showInLibrary !== false).map((folder) => folder.id),
  );
  const byParent = new Map<string | null, Folder[]>();
  for (const folder of folders) {
    if (!visible.has(folder.id)) continue;
    let parent = layoutParent(layout, folder.id);
    if (!parent || !visible.has(parent) || layoutLevel(layout, folder.id) === 1) parent = null;
    const list = byParent.get(parent) ?? [];
    list.push(folder);
    byParent.set(parent, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "zh"));
  }
  const rows: { folder: Folder; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    if (depth > 2) return;
    for (const folder of byParent.get(parent) ?? []) {
      rows.push({ folder, depth });
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

function layoutTreeRows(folders: Folder[], draft: Record<string, FolderLayoutEntry>) {
  const ids = new Set(folders.map((folder) => folder.id));
  const byParent = new Map<string | null, Folder[]>();
  for (const folder of folders) {
    let parent = draft[folder.id]?.parentId ?? null;
    if (!parent || parent === folder.id || !ids.has(parent)) parent = null;
    const list = byParent.get(parent) ?? [];
    list.push(folder);
    byParent.set(parent, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "zh"));
  }
  const rows: { folder: Folder; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    if (depth > 2) return;
    for (const folder of byParent.get(parent) ?? []) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      rows.push({ folder, depth });
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const folder of folders) {
    if (!seen.has(folder.id)) rows.push({ folder, depth: 0 });
  }
  return rows;
}

function layoutDescendants(draft: Record<string, FolderLayoutEntry>, id: string) {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const [other, row] of Object.entries(draft)) {
      if (row.parentId !== current || out.has(other)) continue;
      out.add(other);
      stack.push(other);
    }
  }
  return out;
}

function layoutSubtreeExtra(draft: Record<string, FolderLayoutEntry>, id: string, guard: Set<string> = new Set()) {
  if (guard.has(id)) return 0;
  guard.add(id);
  let extra = 0;
  for (const [other, row] of Object.entries(draft)) {
    if (row.parentId !== id) continue;
    extra = Math.max(extra, 1 + layoutSubtreeExtra(draft, other, guard));
  }
  return extra;
}

function layoutDraftDepth(draft: Record<string, FolderLayoutEntry>, id: string, guard: Set<string> = new Set()): number {
  if (guard.has(id)) return 0;
  guard.add(id);
  const parent = draft[id]?.parentId;
  if (!parent || parent === id || !draft[parent]) return 0;
  return Math.min(2, layoutDraftDepth(draft, parent, guard) + 1);
}

function layoutChainDepth(draft: Record<string, FolderLayoutEntry>, id: string, guard: Set<string> = new Set()): number {
  if (guard.has(id)) return 0;
  guard.add(id);
  const parent = draft[id]?.parentId;
  if (!parent || parent === id || !draft[parent]) return 0;
  return layoutChainDepth(draft, parent, guard) + 1;
}

function forgetFolder(draft: Record<string, FolderLayoutEntry>, id: string, adoptParent: string | null) {
  const next: Record<string, FolderLayoutEntry> = {};
  for (const [key, row] of Object.entries(draft)) {
    if (key === id) continue;
    next[key] = row.parentId === id ? { ...row, parentId: adoptParent } : row;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of Object.keys(next)) {
      if (layoutChainDepth(next, key) > 2) {
        next[key] = { ...next[key], parentId: null };
        changed = true;
      }
    }
  }
  return next;
}

function retargetFolder(draft: Record<string, FolderLayoutEntry>, from: string, to: string) {
  const row = draft[from] ?? { parentId: null, showInLibrary: true };
  const next: Record<string, FolderLayoutEntry> = { ...draft, [to]: { ...row, parentId: row.parentId === from ? null : row.parentId } };
  delete next[from];
  for (const [key, entry] of Object.entries(next)) {
    if (entry.parentId === from) next[key] = { ...entry, parentId: to };
  }
  return next;
}

async function transferFolderMembers(from: Folder, to: Folder) {
  const contents = await invoke<FolderContents>("list_folder_contents", { folderId: from.id });
  const assetIds = contents.assets.map((asset) => asset.id);
  const paths = contents.media.map((item) => item.path);
  if (assetIds.length > 0 || paths.length > 0) {
    await invoke("add_to_folder", { folderId: to.id, assetIds, paths });
  }
  for (const asset of contents.assets) {
    const tags = [...new Set(asset.tags.map((tag) => (tag === from.name ? to.name : tag === `${AI_TAG_PREFIX}${from.name}` ? `${AI_TAG_PREFIX}${to.name}` : tag)))];
    if (tags.join("\0") !== asset.tags.join("\0")) {
      await invoke("set_asset_tags", { assetId: asset.id, tags });
    }
  }
}

async function eraseFolder(folder: Folder) {
  await invoke("delete_folder", { folderId: folder.id });
  writeHiddenSubjectFolders([...new Set([...readHiddenSubjectFolders(), folder.name])]);
}

function FolderLayoutDialog({
  folders,
  layout,
  onClose,
  onSave,
  onChanged,
}: {
  folders: Folder[];
  layout: Record<string, FolderLayoutEntry>;
  onClose: () => void;
  onSave: (next: Record<string, FolderLayoutEntry>) => void;
  onChanged: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, FolderLayoutEntry>>(() => {
    const next: Record<string, FolderLayoutEntry> = {};
    for (const folder of folders) {
      const parentId = layout[folder.id]?.parentId ?? null;
      next[folder.id] = {
        parentId: parentId && parentId !== folder.id ? parentId : null,
        showInLibrary: layout[folder.id]?.showInLibrary !== false,
      };
    }
    return next;
  });
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState(folders);
  const [busyId, setBusyId] = useState("");
  const [editingId, setEditingId] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTarget, setMergeTarget] = useState("");
  const [adding, setAdding] = useState(false);
  const [addName, setAddName] = useState("");
  const [addParent, setAddParent] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const anchorRef = useRef("");
  const [swipeId, setSwipeId] = useState("");
  const [swipeX, setSwipeX] = useState(0);
  const swipeRef = useRef<{ id: string; startX: number; pointerId: number } | null>(null);
  useEffect(() => {
    setCatalog(folders);
  }, [folders]);
  const ordered = [...catalog].sort((a, b) => a.name.localeCompare(b.name, "zh"));
  const setRow = (id: string, patch: Partial<FolderLayoutEntry>) => {
    setDraft((current) => ({
      ...current,
      [id]: { ...(current[id] ?? { parentId: null, showInLibrary: true }), ...patch },
    }));
    setError("");
  };
  const resetSwipe = () => {
    swipeRef.current = null;
    setSwipeId("");
    setSwipeX(0);
  };
  const removeOne = async (folder: Folder) => {
    if (busyId) return;
    const ok = window.confirm(`删除分类「${folder.name}」？\n只去掉这个分类，不删除图片。它的下级会升到上一级。`);
    if (!ok) {
      resetSwipe();
      return;
    }
    setBusyId(folder.id);
    setError("");
    try {
      const adopt = draft[folder.id]?.parentId ?? null;
      await eraseFolder(folder);
      setDraft((current) => forgetFolder(current, folder.id, adopt));
      setCatalog((current) => current.filter((item) => item.id !== folder.id));
      setEditingId("");
      setMergeOpen(false);
      setPicked((current) => current.filter((id) => id !== folder.id));
      resetSwipe();
      await onChanged();
    } catch (err) {
      setError(`删除「${folder.name}」失败：${err}`);
      resetSwipe();
    } finally {
      setBusyId("");
    }
  };
  const commitRename = async (folder: Folder) => {
    const name = nameDraft.trim();
    if (!name || name === folder.name) {
      setEditingId("");
      return;
    }
    if (ordered.some((item) => item.id !== folder.id && item.name === name)) {
      setError(`已有分类「${name}」。`);
      return;
    }
    setBusyId(folder.id);
    setError("");
    try {
      const created = await invoke<Folder>("create_folder", { name });
      await transferFolderMembers(folder, created);
      await eraseFolder(folder);
      setDraft((current) => retargetFolder(current, folder.id, created.id));
      setCatalog((current) => current.map((item) => (item.id === folder.id ? { ...created, itemCount: folder.itemCount } : item)));
      setEditingId("");
      await onChanged();
    } catch (err) {
      setError(`修改「${folder.name}」失败：${err}`);
    } finally {
      setBusyId("");
    }
  };
  const addParents = ordered.filter((candidate) => layoutDraftDepth(draft, candidate.id) + 1 <= 2);
  const openAdd = () => {
    const only = picked.length === 1 ? ordered.find((item) => item.id === picked[0]) : undefined;
    const parentOk = !!only && layoutDraftDepth(draft, only.id) + 1 <= 2;
    setAddParent(parentOk && only ? only.id : "");
    setAddName("");
    setAdding(true);
    setEditingId("");
    setMergeOpen(false);
    setError("");
  };
  const commitAdd = async () => {
    const name = addName.trim();
    if (!name) {
      setError("先填写分类名称。");
      return;
    }
    if (ordered.some((item) => item.name === name)) {
      setError(`已有分类「${name}」。`);
      return;
    }
    const parentId = addParent || null;
    if (parentId && (layoutDraftDepth(draft, parentId) + 1 > 2 || !draft[parentId])) {
      setError("这个上级不能再往下挂，最多三级。");
      return;
    }
    setBusyId("add");
    setError("");
    try {
      const created = await invoke<Folder>("create_folder", { name });
      writeHiddenSubjectFolders(readHiddenSubjectFolders().filter((item) => item !== created.name));
      setCatalog((current) => [...current, created]);
      setDraft((current) => ({
        ...current,
        [created.id]: { parentId, showInLibrary: true },
      }));
      setAdding(false);
      setAddName("");
      setAddParent("");
      setPicked([created.id]);
      anchorRef.current = created.id;
      await onChanged();
    } catch (err) {
      setError(`新增「${name}」失败：${err}`);
    } finally {
      setBusyId("");
    }
  };
  const pickedFolders = () => ordered.filter((folder) => picked.includes(folder.id));
  const removePicked = async () => {
    const folders = pickedFolders();
    if (!folders.length || busyId) return;
    const label = folders.length === 1 ? `「${folders[0].name}」` : `这 ${folders.length} 个分类`;
    const ok = window.confirm(`删除${label}？\n只去掉分类，不删除图片。下级会升到上一级。`);
    if (!ok) return;
    setBusyId(folders[0].id);
    setError("");
    const gone = new Set<string>();
    try {
      let next = draft;
      const ranked = [...folders].sort((a, b) => layoutChainDepth(next, b.id) - layoutChainDepth(next, a.id));
      for (const folder of ranked) {
        const adopt = next[folder.id]?.parentId ?? null;
        await eraseFolder(folder);
        next = forgetFolder(next, folder.id, adopt);
        gone.add(folder.id);
      }
      setDraft(next);
      setCatalog((current) => current.filter((item) => !gone.has(item.id)));
      setPicked([]);
      setEditingId("");
      setMergeOpen(false);
      await onChanged();
    } catch (err) {
      setCatalog((current) => current.filter((item) => !gone.has(item.id)));
      setPicked((current) => current.filter((id) => !gone.has(id)));
      setError(`删除失败：${err}`);
    } finally {
      setBusyId("");
    }
  };
  const commitMerge = async () => {
    const target = ordered.find((item) => item.id === mergeTarget);
    const folders = pickedFolders().filter((folder) => folder.id !== target?.id);
    if (!target || folders.length === 0) {
      setError("先选择要合并进去的分类。");
      return;
    }
    const names = folders.map((folder) => `「${folder.name}」`).join("、");
    const ok = window.confirm(`把${names}合并进「${target.name}」？\n图片改挂到「${target.name}」，这些分类会去掉。`);
    if (!ok) return;
    setBusyId(folders[0].id);
    setError("");
    const gone = new Set<string>();
    try {
      let next = draft;
      const ranked = [...folders].sort((a, b) => layoutChainDepth(next, b.id) - layoutChainDepth(next, a.id));
      for (const folder of ranked) {
        await transferFolderMembers(folder, target);
        await eraseFolder(folder);
        next = forgetFolder(next, folder.id, target.id);
        gone.add(folder.id);
      }
      setDraft(next);
      setCatalog((current) => current.filter((item) => !gone.has(item.id)));
      setPicked([]);
      setMergeOpen(false);
      setMergeTarget("");
      await onChanged();
    } catch (err) {
      setCatalog((current) => current.filter((item) => !gone.has(item.id)));
      setPicked((current) => current.filter((id) => !gone.has(id)));
      setError(`合并失败：${err}`);
    } finally {
      setBusyId("");
    }
  };
  const pickFolder = (id: string, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    const ids = layoutTreeRows(ordered, draft).map((row) => row.folder.id);
    setPicked((current) => {
      if (event.shiftKey && anchorRef.current) {
        const start = ids.indexOf(anchorRef.current);
        const end = ids.indexOf(id);
        if (start < 0 || end < 0) return [id];
        const [from, to] = start < end ? [start, end] : [end, start];
        return ids.slice(from, to + 1);
      }
      if (event.metaKey || event.ctrlKey) {
        return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      }
      return current.length === 1 && current[0] === id ? [] : [id];
    });
    if (!event.shiftKey) anchorRef.current = id;
    setEditingId("");
    setMergeOpen(false);
  };
  const onSwipeDown = (folderId: string, event: ReactPointerEvent<HTMLDivElement>) => {
    if (busyId) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, select, input, label, a")) return;
    swipeRef.current = { id: folderId, startX: event.clientX, pointerId: event.pointerId };
    setSwipeId(folderId);
    setSwipeX(0);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onSwipeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = swipeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setSwipeX(Math.max(0, Math.min(88, event.clientX - drag.startX)));
  };
  const onSwipeUp = (folder: Folder, event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = swipeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = Math.max(0, event.clientX - drag.startX);
    if (dx > 72) {
      void removeOne(folder);
      return;
    }
    resetSwipe();
    if (dx < 8) pickFolder(folder.id, event);
  };
  const save = () => {
    for (const folder of ordered) {
      const row = draft[folder.id];
      if (!row?.parentId) continue;
      const seen = new Set<string>();
      let cursor: string | null = folder.id;
      let depth = 0;
      while (cursor) {
        if (seen.has(cursor)) {
          setError(`「${folder.name}」的上级形成了循环。`);
          return;
        }
        seen.add(cursor);
        const parentId: string | null = draft[cursor]?.parentId ?? null;
        if (!parentId) break;
        if (!draft[parentId]) {
          setError(`「${folder.name}」的上级不存在。`);
          return;
        }
        depth += 1;
        if (depth > 2) {
          setError(`「${folder.name}」超过三级。`);
          return;
        }
        cursor = parentId;
      }
    }
    const next: Record<string, FolderLayoutEntry> = {};
    for (const folder of ordered) {
      const row = draft[folder.id];
      if (!row) continue;
      const parentId = row.parentId && row.parentId !== folder.id ? row.parentId : null;
      if (!parentId && row.showInLibrary) continue;
      next[folder.id] = {
        parentId,
        showInLibrary: row.showInLibrary,
      };
    }
    onSave(next);
  };
  return (
    <div className="source-folders-backdrop" role="presentation" onClick={onClose}>
      <div
        className="source-folders folder-layout-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-layout-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="source-folders-head">
          <h2 id="folder-layout-title">分类分级</h2>
          <button type="button" className="source-folders-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>
        <p className="source-folders-lead">
          点底部「新增」加一条。选上级后挂到对应分类下面，不选就是一级。最多三级。点一行单选，按住 Shift 或 ⌘ 可多选，再用底部的修改、删除、合并。向右滑动可删除这一条。勾选「素材库」的才会出现在素材库侧栏。图片仍留在原分类里。
        </p>
        <ul className="source-folders-list folder-layout-list">
          {ordered.length === 0 ? <li className="source-folders-empty">还没有分类。</li> : null}
          {layoutTreeRows(ordered, draft).map(({ folder, depth }) => {
            const row = draft[folder.id] ?? { parentId: null, showInLibrary: true };
            const blocked = layoutDescendants(draft, folder.id);
            blocked.add(folder.id);
            const extra = layoutSubtreeExtra(draft, folder.id);
            const parents = ordered.filter((candidate) => {
              if (blocked.has(candidate.id)) return false;
              return layoutDraftDepth(draft, candidate.id) + 1 + extra <= 2;
            });
            const offset = swipeId === folder.id ? swipeX : 0;
            const selected = picked.includes(folder.id);
            return (
              <li key={folder.id} className="folder-layout-swipe" data-depth={depth} style={{ marginLeft: depth * 20 }}>
                <button type="button" className="folder-layout-reveal" onClick={() => void removeOne(folder)}>
                  删除
                </button>
                <div
                  className={`folder-layout-face${selected ? " is-picked" : ""}`}
                  aria-selected={selected}
                  style={{ transform: `translateX(${offset}px)` }}
                  onPointerDown={(event) => onSwipeDown(folder.id, event)}
                  onPointerMove={onSwipeMove}
                  onPointerUp={(event) => onSwipeUp(folder, event)}
                  onPointerCancel={resetSwipe}
                >
                  {editingId === folder.id ? (
                    <input
                      className="folder-layout-rename"
                      aria-label={`${folder.name}的新名称`}
                      value={nameDraft}
                      autoFocus
                      onChange={(event) => setNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void commitRename(folder);
                        if (event.key === "Escape") setEditingId("");
                      }}
                    />
                  ) : (
                    <span className="folder-layout-name" title={folder.name}>
                      {depth > 0 ? <span className="folder-layout-branch" aria-hidden="true" /> : null}
                      {folder.name}
                      {folder.itemCount ? <span className="nav-count">{folder.itemCount}</span> : null}
                    </span>
                  )}
                  <select
                    aria-label={`${folder.name}的上级`}
                    value={row.parentId ?? ""}
                    onChange={(event) => setRow(folder.id, { parentId: event.target.value || null })}
                  >
                    <option value="">无上级</option>
                    {parents.map((parent) => (
                      <option key={parent.id} value={parent.id}>
                        {parent.name}
                      </option>
                    ))}
                  </select>
                  <label className="folder-layout-show">
                    <input
                      type="checkbox"
                      checked={row.showInLibrary}
                      onChange={(event) => setRow(folder.id, { showInLibrary: event.target.checked })}
                    />
                    素材库
                  </label>
                </div>
              </li>
            );
          })}
        </ul>
        {error ? <p className="folder-layout-error">{error}</p> : null}
        <footer className="source-folders-foot">
          <div className="folder-layout-foot-actions">
            {adding ? (
              <>
                <input
                  className="folder-layout-add-name"
                  aria-label="新分类名称"
                  placeholder="分类名称"
                  value={addName}
                  autoFocus
                  onChange={(event) => setAddName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void commitAdd();
                    if (event.key === "Escape") setAdding(false);
                  }}
                />
                <select aria-label="新分类的上级" value={addParent} onChange={(event) => setAddParent(event.target.value)}>
                  <option value="">无上级</option>
                  {addParents.map((parent) => (
                    <option key={parent.id} value={parent.id}>
                      {parent.name}
                    </option>
                  ))}
                </select>
                <button type="button" disabled={!!busyId || !addName.trim()} onClick={() => void commitAdd()}>
                  创建
                </button>
                <button type="button" onClick={() => setAdding(false)}>
                  取消新增
                </button>
              </>
            ) : editingId ? (
              <>
                <button
                  type="button"
                  disabled={!!busyId}
                  onClick={() => {
                    const folder = ordered.find((item) => item.id === editingId);
                    if (folder) void commitRename(folder);
                  }}
                >
                  完成
                </button>
                <button type="button" onClick={() => setEditingId("")}>
                  取消修改
                </button>
              </>
            ) : mergeOpen ? (
              <>
                <select aria-label="合并到" value={mergeTarget} onChange={(event) => setMergeTarget(event.target.value)}>
                  <option value="">合并到…</option>
                  {ordered
                    .filter((candidate) => {
                      if (picked.includes(candidate.id)) return false;
                      return !picked.some((id) => layoutDescendants(draft, id).has(candidate.id));
                    })
                    .map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.name}
                      </option>
                    ))}
                </select>
                <button type="button" disabled={!!busyId} onClick={() => void commitMerge()}>
                  合并
                </button>
                <button type="button" onClick={() => setMergeOpen(false)}>
                  取消合并
                </button>
              </>
            ) : (
              <>
                <button type="button" disabled={!!busyId} onClick={openAdd}>
                  新增
                </button>
                <button
                  type="button"
                  disabled={picked.length !== 1 || !!busyId}
                  onClick={() => {
                    const folder = ordered.find((item) => item.id === picked[0]);
                    if (!folder) return;
                    setEditingId(folder.id);
                    setNameDraft(folder.name);
                  }}
                >
                  修改
                </button>
                <button type="button" className="danger" disabled={picked.length === 0 || !!busyId} onClick={() => void removePicked()}>
                  删除
                </button>
                <button
                  type="button"
                  disabled={picked.length === 0 || !!busyId}
                  onClick={() => {
                    setMergeOpen(true);
                    setMergeTarget("");
                    setEditingId("");
                  }}
                >
                  合并
                </button>
              </>
            )}
          </div>
          <div className="folder-layout-foot-save">
            <button type="button" onClick={onClose}>
              取消
            </button>
            <button type="button" className="source-folders-save" onClick={save}>
              保存
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

/** 主体侧栏只收 AI 打标：入库图看「整理/AI标/」，链接图看同名分类里的路径。规则归类不计入。 */
function buildAiSubjects(list: Asset[], contents: FolderContents[]): AiSubjectGroup[] {
  const byLabel = new Map<string, { assetIds: Set<string>; paths: Set<string> }>();
  const touch = (label: string) => {
    let row = byLabel.get(label);
    if (!row) {
      row = { assetIds: new Set(), paths: new Set() };
      byLabel.set(label, row);
    }
    return row;
  };
  for (const asset of list) {
    if (isVideoFile(asset.filename)) continue;
    for (const label of aiTagLabels(asset.tags)) touch(label).assetIds.add(asset.id);
  }
  for (const block of contents) {
    if (block.folder.parentId) continue;
    const label = block.folder.name.trim();
    if (!label) continue;
    for (const asset of block.assets) {
      if (aiTagLabels(asset.tags).includes(label)) touch(label).assetIds.add(asset.id);
    }
    for (const item of block.media) {
      if (item.kind === "video" || isVideoFile(item.name || item.path)) continue;
      touch(label).paths.add(item.path);
    }
  }
  return [...byLabel.entries()]
    .map(([label, row]) => ({
      label,
      assetIds: [...row.assetIds],
      paths: [...row.paths],
    }))
    .filter((row) => row.assetIds.length + row.paths.length > 0)
    .sort(
      (a, b) =>
        b.assetIds.length + b.paths.length - (a.assetIds.length + a.paths.length) ||
        a.label.localeCompare(b.label, "zh"),
    );
}

type PathRuleTags = { path: string; tags: string[] };

type OrganizeCard = {
  key: string;
  asset?: Asset;
  link?: ExternalItem;
};

function ruleLabels(tags: string[], dim: string): string[] {
  const prefix = `${ORGANIZE_PREFIX}${dim}/`;
  const labels: string[] = [];
  for (const tag of tags) {
    if (!tag.startsWith(prefix)) continue;
    const label = tag.slice(prefix.length);
    if (!label || label.includes("/") || labels.includes(label)) continue;
    labels.push(label);
  }
  return labels;
}

function organizeHits(
  assets: Asset[],
  links: ExternalItem[],
  pathTags: Record<string, string[]>,
  libraryRoot: string,
  dim: string,
): { key: string; labels: string[]; card: OrganizeCard }[] {
  const taken = new Set(
    assets.map((asset) => (libraryRoot ? assetFile(libraryRoot, asset.storedPath) : asset.storedPath)),
  );
  const hits: { key: string; labels: string[]; card: OrganizeCard }[] = [];
  for (const asset of assets) {
    const labels = ruleLabels(asset.tags, dim);
    if (labels.length === 0) continue;
    hits.push({ key: asset.id, labels, card: { key: asset.id, asset } });
  }
  for (const [path, tags] of Object.entries(pathTags)) {
    if (taken.has(path)) continue;
    const labels = ruleLabels(tags, dim);
    if (labels.length === 0) continue;
    const link =
      links.find((item) => item.path === path) ?? {
        path,
        name: fileBase(path),
        kind: "image" as const,
      };
    hits.push({ key: `path:${path}`, labels, card: { key: `path:${path}`, link } });
  }
  return hits;
}

function organizeBoards(
  hits: { key: string; labels: string[]; card: OrganizeCard }[],
  bucket: string | null,
) {
  const groups = new Map<string, OrganizeCard[]>();
  const seen = new Set<string>();
  for (const hit of hits) {
    const labels = bucket ? hit.labels.filter((label) => label === bucket) : hit.labels;
    if (labels.length === 0) continue;
    seen.add(hit.key);
    for (const label of labels) {
      const items = groups.get(label) ?? [];
      items.push(hit.card);
      groups.set(label, items);
    }
  }
  return {
    total: seen.size,
    boards: [...groups.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "zh"))
      .map(([label, cards]) => ({ label, cards })),
  };
}

function contentTagText(tags: string[]): string {
  return tags.filter((tag) => !tag.startsWith(ORGANIZE_PREFIX)).join(" · ");
}

const HIDDEN_SUBJECT_FOLDERS_KEY = "inspirex.hiddenSubjectFolders";

function readHiddenSubjectFolders(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_SUBJECT_FOLDERS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
}

function writeHiddenSubjectFolders(names: string[]) {
  localStorage.setItem(HIDDEN_SUBJECT_FOLDERS_KEY, JSON.stringify([...new Set(names)]));
}

function aiTagTaxonomy(folders: Folder[], layout: Record<string, FolderLayoutEntry>) {
  const hidden = new Set(readHiddenSubjectFolders());
  return folders
    .filter((folder) => folder.name && folder.name !== "未识别" && !hidden.has(folder.name))
    .map((folder) => {
      const parentId = layout[folder.id]?.parentId ?? null;
      const parent = parentId ? folders.find((item) => item.id === parentId) : undefined;
      const parentName =
        parent && parent.name !== folder.name && parent.name !== "未识别" && !hidden.has(parent.name)
          ? parent.name
          : null;
      return { name: folder.name, parent: parentName };
    });
}

function organizeTagText(tags: string[]): string {
  return tags
    .filter((tag) => tag.startsWith(ORGANIZE_PREFIX))
    .map((tag) => tag.slice(ORGANIZE_PREFIX.length).replace("/", " · "))
    .join("  ");
}

function sourceLabelOf(kind: BrowseKind): string {
  if (kind === "local") return "本地库";
  if (kind === "hub") return "中转站";
  return "外置卷";
}

function browseRootOf(
  kind: BrowseKind,
  volumesRoot: string,
  localRoot: string,
  hubRoot: string,
): string {
  if (kind === "local") return localRoot;
  if (kind === "hub") return hubRoot;
  return volumesRoot;
}

const LOCAL_VIRTUAL = "inspirex://local";
const VOLUMES_VIRTUAL = "inspirex://volumes";

function virtualRootOf(kind: BrowseKind): string {
  if (kind === "local") return LOCAL_VIRTUAL;
  if (kind === "volumes") return VOLUMES_VIRTUAL;
  return "";
}

function isKindVirtualPath(path: string | null | undefined, virtual: string): boolean {
  if (!path) return true;
  return path === virtual;
}

function spaNav(e: MouseEvent<HTMLAnchorElement>, apply: () => void) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  apply();
}

function boundRootOf(
  browsePath: string | null,
  roots: PinnedFolder[],
  virtual: string,
): string | null {
  if (!browsePath || isKindVirtualPath(browsePath, virtual)) return null;
  const hit = roots.find((r) => {
    const root = r.path.replace(/\/$/, "");
    return browsePath === root || browsePath.startsWith(`${root}/`);
  });
  return hit?.path ?? null;
}

const SIDEBAR_HIDDEN_KEY = "inspirex.sidebarHiddenPaths";
const SIDEBAR_WIDTH_KEY = "inspirex.sidebarWidth";
const SIDEBAR_WIDTH_MIN = 180;
const SIDEBAR_WIDTH_MAX = 480;
const SIDEBAR_WIDTH_DEFAULT = 220;
const GRID_SCALE_KEY = "inspirex.gridScale";
const GRID_SCALE_MIN = 50;
const GRID_SCALE_MAX = 200;

function clampGridScale(n: number): number {
  if (!Number.isFinite(n)) return 100;
  const stepped = Math.round(n / 10) * 10;
  return Math.min(GRID_SCALE_MAX, Math.max(GRID_SCALE_MIN, stepped));
}

function clampSidebarWidth(n: number): number {
  if (!Number.isFinite(n)) return SIDEBAR_WIDTH_DEFAULT;
  const room =
    typeof window === "undefined" ? SIDEBAR_WIDTH_MAX : Math.max(SIDEBAR_WIDTH_MIN, window.innerWidth - 360);
  const max = Math.min(SIDEBAR_WIDTH_MAX, room);
  return Math.min(max, Math.max(SIDEBAR_WIDTH_MIN, Math.round(n)));
}

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw == null || raw.trim() === "") return SIDEBAR_WIDTH_DEFAULT;
    return clampSidebarWidth(Number(raw));
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

function loadGridScale(): number {
  try {
    const raw = localStorage.getItem(GRID_SCALE_KEY);
    if (raw == null || raw.trim() === "") return 100;
    return clampGridScale(Number(raw));
  } catch {
    return 100;
  }
}

const FINDER_CUSTOM_KEY = "inspirex.finderCustomTags";
const FINDER_HIDDEN_KEY = "inspirex.finderHiddenTags";
const PINNED_FOLDERS_KEY = "inspirex.pinnedFolders";
const BROWSE_PAGE_SIZE = 72;
const FINDER_PALETTE: FinderTag[] = [
  { name: "红色", color: 6, hex: "#FF5F57" },
  { name: "橙色", color: 7, hex: "#FEBC2E" },
  { name: "黄色", color: 5, hex: "#F5C518" },
  { name: "绿色", color: 2, hex: "#28C840" },
  { name: "蓝色", color: 4, hex: "#2A9DF4" },
  { name: "紫色", color: 3, hex: "#AF52DE" },
  { name: "灰色", color: 1, hex: "#A3A3A3" },
];

function hexForFinderColor(color: number): string {
  return FINDER_PALETTE.find((t) => t.color === color)?.hex ?? "#C7C1B6";
}

function libraryTagHex(t: Tag): string {
  if (t.color && t.color.startsWith("#")) return t.color;
  const pal = FINDER_PALETTE.find((p) => p.name === t.name);
  if (pal) return pal.hex;
  let h = 0;
  for (const c of t.name) h = (h + c.charCodeAt(0)) % FINDER_PALETTE.length;
  return FINDER_PALETTE[h].hex;
}

function displayFolderName(name: string): string {
  if (/^Photos Library\.photoslibrary$/i.test(name)) return "照片";
  if (name.toLowerCase().endsWith(".photoslibrary")) {
    return name.replace(/\.photoslibrary$/i, "");
  }
  return name;
}

function isPhotosLibraryPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return /\.photoslibrary$/i.test(path.replace(/\/+$/, ""));
}

function loadSidebarHidden(): Set<string> {
  try {
    const raw = localStorage.getItem(SIDEBAR_HIDDEN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

function saveSidebarHidden(paths: Set<string>) {
  localStorage.setItem(SIDEBAR_HIDDEN_KEY, JSON.stringify([...paths]));
}

function loadFinderCustom(): FinderTag[] {
  try {
    const raw = localStorage.getItem(FINDER_CUSTOM_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (x): x is FinderTag =>
        !!x &&
        typeof x === "object" &&
        typeof (x as FinderTag).name === "string" &&
        typeof (x as FinderTag).color === "number",
    ).map((t) => ({ ...t, hex: t.hex || hexForFinderColor(t.color) }));
  } catch {
    return [];
  }
}

function saveFinderCustom(tags: FinderTag[]) {
  localStorage.setItem(FINDER_CUSTOM_KEY, JSON.stringify(tags));
}

function loadFinderHidden(): Set<string> {
  try {
    const raw = localStorage.getItem(FINDER_HIDDEN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

function saveFinderHidden(names: Set<string>) {
  localStorage.setItem(FINDER_HIDDEN_KEY, JSON.stringify([...names]));
}

const LIBRARY_HIDDEN_KEY = "inspirex.libraryHidden";

function loadLibraryHidden(): HiddenLibrary {
  try {
    const raw = localStorage.getItem(LIBRARY_HIDDEN_KEY);
    return parseHidden(raw ? JSON.parse(raw) : null);
  } catch {
    return { assets: [], paths: [] };
  }
}

function saveLibraryHidden(hidden: HiddenLibrary) {
  localStorage.setItem(LIBRARY_HIDDEN_KEY, JSON.stringify(hidden));
}

function loadPinnedFolders(): PinnedFolder[] {
  try {
    const raw = localStorage.getItem(PINNED_FOLDERS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (x): x is PinnedFolder =>
        !!x &&
        typeof x === "object" &&
        typeof (x as PinnedFolder).name === "string" &&
        typeof (x as PinnedFolder).path === "string",
    );
  } catch {
    return [];
  }
}

function savePinnedFolders(items: PinnedFolder[]) {
  localStorage.setItem(PINNED_FOLDERS_KEY, JSON.stringify(items));
}

function folderNameFromPath(path: string): string {
  const parts = path.replace(/\/$/, "").split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

function sameFolderPath(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

function indexKindForPath(path: string): "local" | "volumes" {
  const p = path.replace(/\/+$/, "");
  if (p === "/Volumes" || p.startsWith("/Volumes/")) return "volumes";
  return "local";
}

function absInLibrary(libraryRoot: string, rel: string): string {
  return `${libraryRoot.replace(/\/$/, "")}/${rel}`;
}

function assetFile(libraryRoot: string, rel: string): string {
  return rel.startsWith("/") ? rel : absInLibrary(libraryRoot, rel);
}

/** 网格用小图：优先库内 thumb，否则走 browse/thumb 缩放。 */
function assetThumbSrc(libraryRoot: string, asset: Asset, maxSide = 240): string {
  if (asset.thumbPath) {
    return convertFileSrc(assetFile(libraryRoot, asset.thumbPath));
  }
  return thumbSrc(assetFile(libraryRoot, asset.storedPath), maxSide);
}

/** 详情原图：始终用 storedPath。 */
function assetOriginalSrc(libraryRoot: string, asset: Asset): string {
  return convertFileSrc(assetFile(libraryRoot, asset.storedPath));
}

function fmtSize(n?: number | null): string {
  if (!n || n <= 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function classifyFolderName(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  for (let i = 0; i < parts.length - 1; i += 1) {
    const parent = parts[i];
    const name = parts[i + 1];
    if (
      (parent === "Inspirex" || parent === "classify") &&
      (name === "收藏" || name === "AI创作" || name === "订阅")
    ) {
      return name;
    }
  }
  return null;
}

function linkedSourceLabel(
  path: string,
  volumeRoots: PinnedFolder[],
  localRoots: PinnedFolder[],
  hubRoot: string,
  classifyRoots: { name: string; path: string }[] = [],
): string {
  const p = path.replace(/\/$/, "");
  const archived = classifyRoots.find((row) => {
    const root = row.path.replace(/\/$/, "");
    return root !== "" && (p === root || p.startsWith(`${root}/`));
  });
  if (archived) return archived.name;
  const classified = classifyFolderName(p);
  if (classified) return classified;
  const under = (root: string) => {
    const r = root.replace(/\/$/, "");
    return r !== "" && (p === r || p.startsWith(`${r}/`));
  };
  if (under(hubRoot)) return "中转站";
  if (volumeRoots.some((r) => under(r.path))) return "外置卷";
  if (localRoots.some((r) => under(r.path))) return "本地库";
  return "链接";
}

/** 入库来源分架：订阅轮询与链接收藏不要出现在同一堆里。 */
function libraryAssetShelves(list: Asset[]): { key: string; title: string; items: Asset[] }[] {
  const order: { key: ReturnType<typeof inboundShelf>; title: string }[] = [
    { key: "subscribe", title: "订阅" },
    { key: "collect", title: "收藏" },
    { key: "ai", title: "AI创作" },
    { key: "other", title: "其他" },
  ];
  return order
    .map((row) => ({
      ...row,
      items: list.filter((asset) => inboundShelf(asset.sourceKind) === row.key),
    }))
    .filter((row) => row.items.length > 0);
}

function inboundShelf(kind?: string | null): "subscribe" | "collect" | "ai" | "other" {
  switch (kind) {
    case "web":
    case "plugin":
    case "plugin_watch":
    case "rss":
    case "html_page":
    case "url_list":
      return "subscribe";
    case "collect":
      return "collect";
    case "ai":
      return "ai";
    default:
      return "other";
  }
}

function fileBaseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || path;
}

function MediaSearch({
  query,
  onQuery,
  onSubmit,
  busy,
  placeholder,
  useClip,
  onUseClip,
  submitLabel,
}: {
  query: string;
  onQuery: (value: string) => void;
  onSubmit: () => void;
  busy: boolean;
  placeholder: string;
  useClip: boolean;
  onUseClip: (value: boolean) => void;
  submitLabel: string;
}) {
  return (
    <div className="media-search">
      <input
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onSubmit()}
        placeholder={placeholder}
      />
      <label className="clip-toggle">
        <input
          type="checkbox"
          checked={useClip}
          onChange={(e) => onUseClip(e.target.checked)}
        />
        CLIP
      </label>
      <button type="button" onClick={onSubmit} disabled={busy}>
        {submitLabel}
      </button>
    </div>
  );
}

function NavSection({
  title,
  open,
  onToggle,
  actions,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="nav-group">
      <div className="nav-label">
        <button
          type="button"
          className="nav-label-toggle"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className={`nav-chevron${open ? " open" : ""}`} aria-hidden />
          {title}
        </button>
        {actions ? <span className="nav-label-actions">{actions}</span> : null}
      </div>
      {open ? <div className="nav-group-body">{children}</div> : null}
    </section>
  );
}

/** 入库素材详情：先小图占位，再拉原图。 */
function DetailAssetPreview({
  libraryRoot,
  asset,
}: {
  libraryRoot: string;
  asset: Asset;
}) {
  const thumb = assetThumbSrc(libraryRoot, asset);
  const original = assetOriginalSrc(libraryRoot, asset);
  const [origReady, setOrigReady] = useState(false);

  useEffect(() => {
    setOrigReady(false);
  }, [asset.id]);

  return (
    <div className="detail-progressive">
      {!origReady ? (
        <img src={thumb} alt="" decoding="async" className="detail-thumb-placeholder" />
      ) : null}
      <img
        src={original}
        alt={asset.filename}
        decoding="async"
        className={origReady ? "detail-orig-ready" : "detail-orig-loading"}
        onLoad={() => setOrigReady(true)}
      />
    </div>
  );
}

/** 滚近底部提前加载下一页（约 400px 预取）。 */
function LoadMoreTrigger({
  active,
  busy,
  onLoadMore,
  label,
}: {
  active: boolean;
  busy: boolean;
  onLoadMore: () => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  const busyRef = useRef(busy);
  onLoadMoreRef.current = onLoadMore;
  busyRef.current = busy;

  useEffect(() => {
    if (!active || busy) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (busyRef.current) return;
        console.info("[inspirex]", { event: "load_more_scroll", label });
        onLoadMoreRef.current();
      },
      { root: null, rootMargin: "400px 0px", threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [active, busy, label]);

  if (!active) return null;
  return (
    <div ref={ref} className="load-more" role="status">
      <span className="load-more-status">{busy ? "加载中…" : label}</span>
    </div>
  );
}

function ZoomDock({
  scale,
  onScale,
}: {
  scale: number;
  onScale: (n: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const nearPx = 72;
    const onMove = (e: globalThis.MouseEvent) => {
      const el = ref.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      const dx = Math.max(box.left - e.clientX, 0, e.clientX - box.right);
      const dy = Math.max(box.top - e.clientY, 0, e.clientY - box.bottom);
      const next = Math.hypot(dx, dy) <= nearPx;
      setNear((cur) => (cur === next ? cur : next));
    };
    const onLeave = () => setNear(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("blur", onLeave);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("blur", onLeave);
    };
  }, []);

  return (
    <div
      ref={ref}
      className={`zoom-dock${near ? " is-near" : ""}`}
      role="group"
      aria-label="图片显示比例"
    >
      <button type="button" aria-label="缩小" onClick={() => onScale(scale - 10)}>
        −
      </button>
      <input
        type="range"
        min={GRID_SCALE_MIN}
        max={GRID_SCALE_MAX}
        step={10}
        value={scale}
        aria-valuemin={GRID_SCALE_MIN}
        aria-valuemax={GRID_SCALE_MAX}
        aria-valuenow={scale}
        aria-valuetext={`${scale}%`}
        onChange={(e) => onScale(Number(e.target.value))}
      />
      <span
        className="zoom-dock-label"
        title="双击恢复 100%"
        onDoubleClick={() => onScale(100)}
      >
        {scale}%
      </span>
      <button type="button" aria-label="放大" onClick={() => onScale(scale + 10)}>
        +
      </button>
    </div>
  );
}

export default function App() {
  const bootRef = useRef(parseAppUrl(window.location.pathname, window.location.search));
  const boot = bootRef.current;
  const skipUrlSync = useRef(false);
  const [mode, setMode] = useState<Mode>(boot.mode);
  const [navOpen, setNavOpen] = useState<Record<string, boolean>>({
    folder: true,
    source: true,
    "org-主体": true,
    "org-来源": false,
    "org-媒体类型": false,
  });
  const toggleNav = (key: string) =>
    setNavOpen((cur) => ({ ...cur, [key]: !cur[key] }));
  const [subjectFolded, setSubjectFolded] = useState<Record<string, boolean>>({});
  const toggleSubjectFold = (label: string) =>
    setSubjectFolded((current) => ({ ...current, [label]: !current[label] }));
  const [lastNavModule, setLastNavModule] = useState<
    "library" | "generate" | "collect" | "cloud" | "life" | "subscribe"
  >(
    appModule(boot.mode) === "generate"
      ? "generate"
      : appModule(boot.mode) === "cloud"
        ? "cloud"
        : appModule(boot.mode) === "life"
          ? "life"
        : appModule(boot.mode) === "collect"
          ? "collect"
          : appModule(boot.mode) === "subscribe"
            ? "subscribe"
            : "library",
  );
  const [generateView, setGenerateView] = useState<GenerateView>(
    boot.mode === "generate" ? boot.generateView ?? "generate" : "generate",
  );
  const [info, setInfo] = useState<LibraryInfo | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [viewFolderId, setViewFolderId] = useState<string | null>(boot.viewFolderId);
  const viewFolderIdRef = useRef(viewFolderId);
  viewFolderIdRef.current = viewFolderId;
  const [folderAssets, setFolderAssets] = useState<Asset[]>([]);
  const [folderMedia, setFolderMedia] = useState<ExternalItem[]>([]);
  const [libSelected, setLibSelected] = useState<Set<string>>(() => new Set());
  const [tagFilter, setTagFilter] = useState<string | null>(boot.tagFilter);
  const [colorFilter, setColorFilter] = useState<string | null>(boot.colorFilter);
  const [organizeDim, setOrganizeDim] = useState<OrganizeDim>(
    boot.mode === "organize" ? parseOrganizeDim(boot.organizeDim) : "格式",
  );
  const [organizeBucket, setOrganizeBucket] = useState<string | null>(
    boot.mode === "organize" ? boot.organizeBucket ?? null : null,
  );
  const [subjectDrop, setSubjectDrop] = useState("");
  const [organizeInbox, setOrganizeInbox] = useState(
    boot.mode !== "organize" || boot.organizeInbox !== false,
  );
  const [categorizedIds, setCategorizedIds] = useState<Set<string>>(() => new Set());
  const [categorizedPaths, setCategorizedPaths] = useState<Set<string>>(() => new Set());
  const [organizeLinked, setOrganizeLinked] = useState<ExternalItem[]>([]);
  const [pathRuleTags, setPathRuleTags] = useState<Record<string, string[]>>({});
  const [aiSubjects, setAiSubjects] = useState<AiSubjectGroup[]>([]);
  const [folderLayout, setFolderLayout] = useState<Record<string, FolderLayoutEntry>>(readFolderLayout);
  const [folderLayoutOpen, setFolderLayoutOpen] = useState(false);
  const libAnchorRef = useRef<string | null>(null);
  const skipSubjectNavClick = useRef(false);
  const [photosPerson, setPhotosPerson] = useState<string | null>(null);
  const [photosPlace, setPhotosPlace] = useState<string | null>(null);
  const [photosTaxonomy, setPhotosTaxonomy] = useState<PhotosTaxonomy | null>(null);
  const [query, setQuery] = useState("");
  const [useClip, setUseClip] = useState(true);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Asset | null>(null);
  const [tagDraft, setTagDraft] = useState("");
  const [notesDraft, setNotesDraft] = useState("");
  const [sourceDraft, setSourceDraft] = useState("");
  const [browseSelected, setBrowseSelected] = useState<Set<string>>(() => new Set());

  const [sources, setSources] = useState<Source[]>([]);
  const [sourceFormOpen, setSourceFormOpen] = useState(false);
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceKind, setSourceKind] = useState<"rss" | "url_list" | "html_page">("rss");
  const [sourceInterval, setSourceInterval] = useState(360);
  const [sourceFilterId, setSourceFilterId] = useState<string | null>(null);
  const [collectUrl, setCollectUrl] = useState("");
  const [collects, setCollects] = useState<CollectArchive[]>([]);
  const [collectSource, setCollectSource] = useState<string | null>(null);

  const [genJobs, setGenJobs] = useState<GenJob[]>([]);
  const [genPrompt, setGenPrompt] = useState("");
  const [genN, setGenN] = useState(1);
  const [genSize, setGenSize] = useState("1024x1024");
  const [genFilterId, setGenFilterId] = useState<string | null>(null);
  const [pickedGen, setPickedGen] = useState<PickedGen | null>(null);
  const [promptPresets, setPromptPresets] = useState<PromptPreset[]>([]);
  const [promptCategories, setPromptCategories] = useState<PromptCategory[]>([]);
  const [promptCategoryId, setPromptCategoryId] = useState<string | null>(
    boot.mode === "generate" ? boot.promptCategoryId ?? null : null,
  );
  const [promptName, setPromptName] = useState("");
  const [promptBody, setPromptBody] = useState("");
  const [promptImagePath, setPromptImagePath] = useState<string | null>(null);
  const [promptFormCategoryId, setPromptFormCategoryId] = useState<string | null>(
    boot.mode === "generate" ? boot.promptCategoryId ?? null : null,
  );
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null);
  const [promptFormOpen, setPromptFormOpen] = useState(false);
  const [appliedPromptId, setAppliedPromptId] = useState<string | null>(null);
  const [vpromptStatus, setVpromptStatus] = useState<VpromptStatus | null>(null);
  const vpromptAutoTried = useRef(false);

  const [browseKind, setBrowseKind] = useState<BrowseKind>(boot.browseKind);
  const [volumesRoot, setVolumesRoot] = useState(VOLUMES_VIRTUAL);
  const [volumeRoots, setVolumeRoots] = useState<PinnedFolder[]>([]);
  const [localRoot, setLocalRoot] = useState(LOCAL_VIRTUAL);
  const [localRoots, setLocalRoots] = useState<PinnedFolder[]>([]);
  const [hubRoot, setHubRoot] = useState("");
  const [cloudPath, setCloudPath] = useState("");
  const [lifeCollections, setLifeCollections] = useState<LifeCollection[]>([]);
  const [lifeItems, setLifeItems] = useState<LifeItem[]>([]);
  const [lifeAlbum, setLifeAlbum] = useState("all");
  const [lifeReady, setLifeReady] = useState(false);
  const [lifeDropId, setLifeDropId] = useState("");
  const [lifeQuery, setLifeQuery] = useState("");
  const [cloudCollections, setCloudCollections] = useState<CloudCollection[]>([]);
  const [cloudItems, setCloudItems] = useState<CloudItem[]>([]);
  const [cloudAlbum, setCloudAlbum] = useState("all");
  const [cloudReady, setCloudReady] = useState(false);
  const [cloudDropId, setCloudDropId] = useState("");
  const [cloudQuery, setCloudQuery] = useState("");
  const [hubSuggestions, setHubSuggestions] = useState<HubSuggestion[]>([]);
  const [browsePath, setBrowsePath] = useState<string | null>(boot.browsePath);
  const [listing, setListing] = useState<ExternalListing | null>(null);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ExternalItem | null>(null);
  const [pickedTags, setPickedTags] = useState<FinderTagValue[]>([]);
  const [pickedTagDraft, setPickedTagDraft] = useState("");
  const [customFinderTags, setCustomFinderTags] = useState<FinderTag[]>(() => loadFinderCustom());
  const [hiddenFinderTags, setHiddenFinderTags] = useState<Set<string>>(() => loadFinderHidden());
  const [libraryHidden, setLibraryHidden] = useState<HiddenLibrary>(() => loadLibraryHidden());
  const [libraryShelved, setLibraryShelved] = useState<ShelvedLibrary>(() => emptyShelved());
  const [pinnedFolders, setPinnedFolders] = useState<PinnedFolder[]>(() => loadPinnedFolders());
  const [pathAsk, setPathAsk] = useState<null | "files" | "hub-files" | "prompt-image">(null);
  const [pathDraft, setPathDraft] = useState("");
  const [folderPicker, setFolderPicker] = useState<FolderPickerState | null>(null);
  const [sourceEditor, setSourceEditor] = useState<SourceFolderDraft[] | null>(null);
  const [linkedFolderFilter, setLinkedFolderFilter] = useState<string[] | null>(null);
  const [showLinkedFolders, setShowLinkedFolders] = useState(false);
  const [folderFilterDraft, setFolderFilterDraft] = useState<string[] | null>(null);
  const [folderFilterRows, setFolderFilterRows] = useState<SourceFolderDraft[]>([]);
  const [classifyFolders, setClassifyFolders] = useState<SourceFolderDraft[]>([]);
  const [sidebarHidden, setSidebarHidden] = useState<Set<string>>(() => loadSidebarHidden());
  const listingRef = useRef<ExternalListing | null>(null);
  listingRef.current = listing;
  const [libraryMedia, setLibraryMedia] = useState<ExternalItem[]>([]);
  const [libraryMediaTruncated, setLibraryMediaTruncated] = useState(false);
  const [libraryMediaTotal, setLibraryMediaTotal] = useState(0);
  const [libraryLoadingMore, setLibraryLoadingMore] = useState(false);
  const libraryMediaRef = useRef<ExternalItem[]>([]);
  const libraryLoadLockRef = useRef(false);
  libraryMediaRef.current = libraryMedia;
  const mainRef = useRef<HTMLElement | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  const sidebarWidthRef = useRef(sidebarWidth);
  const sidebarDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const commitSidebarWidth = useCallback((n: number) => {
    const next = clampSidebarWidth(n);
    sidebarWidthRef.current = next;
    setSidebarWidth(next);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
    } catch {
      /* 宽度只影响当前会话 */
    }
  }, []);
  const onSidebarResizeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    sidebarDragRef.current = { startX: e.clientX, startW: sidebarWidthRef.current };
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = "col-resize";
  };
  const onSidebarResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = sidebarDragRef.current;
    if (!drag) return;
    const next = clampSidebarWidth(drag.startW + (e.clientX - drag.startX));
    sidebarWidthRef.current = next;
    setSidebarWidth(next);
  };
  const onSidebarResizeUp = () => {
    if (!sidebarDragRef.current) return;
    sidebarDragRef.current = null;
    document.body.style.cursor = "";
    commitSidebarWidth(sidebarWidthRef.current);
  };
  const [gridScale, setGridScale] = useState(loadGridScale);
  const setGridScalePersist = useCallback((n: number) => {
    const next = clampGridScale(n);
    setGridScale(next);
    try {
      localStorage.setItem(GRID_SCALE_KEY, String(next));
    } catch {
      /* 比例只影响当前会话 */
    }
  }, []);
  const browseAnchorRef = useRef<string | null>(null);
  const tagFilterRef = useRef<string | null>(null);
  tagFilterRef.current = tagFilter;
  const photosPersonRef = useRef<string | null>(null);
  photosPersonRef.current = photosPerson;
  const photosPlaceRef = useRef<string | null>(null);
  photosPlaceRef.current = photosPlace;
  const libDragRef = useRef<{ asset: Asset; x: number; y: number } | null>(null);
  const libDragStarted = useRef(false);
  const marqueeGuard = useRef(false);
  const [marqueeBox, setMarqueeBox] = useState<ClientBox | null>(null);
  const libSelectedRef = useRef(libSelected);
  const browseSelectedRef = useRef(browseSelected);
  libSelectedRef.current = libSelected;
  browseSelectedRef.current = browseSelected;

  useEffect(() => {
    let pending: {
      pointerId: number;
      x: number;
      y: number;
      onCard: boolean;
      additive: boolean;
      baseAssets: string[];
      basePaths: string[];
      moved: number;
    } | null = null;
    let active = false;
    let armedAt = 0;

    const picksInMain = (): PickRect[] => {
      const main = document.querySelector(".main");
      if (!main) return [];
      const items: PickRect[] = [];
      main.querySelectorAll<HTMLElement>("[data-pick-kind][data-pick-id]").forEach((node) => {
        const kind = node.dataset.pickKind;
        const id = node.dataset.pickId;
        if ((kind !== "asset" && kind !== "path") || !id) return;
        const rect = node.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        items.push({
          kind,
          id,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
        });
      });
      return items;
    };

    const publish = (x: number, y: number) => {
      if (!pending) return;
      const moved = Math.hypot(x - pending.x, y - pending.y);
      pending.moved = moved;
      const box = clientBox(pending.x, pending.y, x, y);
      setMarqueeBox(box.w > 0 || box.h > 0 ? box : null);
      const hit = coveredPicks(box, picksInMain());
      const next = selectionAfterMarquee({
        baseAssets: pending.baseAssets,
        basePaths: pending.basePaths,
        hitAssets: hit.assets,
        hitPaths: hit.paths,
        additive: pending.additive,
        movedPx: moved,
      });
      setLibSelected(new Set(next.assets));
      setBrowseSelected(new Set(next.paths));
    };

    const arm = (event: PointerEvent) => {
      if (!pending || active) return;
      active = true;
      armedAt = performance.now();
      marqueeGuard.current = true;
      libDragRef.current = null;
      libDragStarted.current = false;
      document.documentElement.classList.add("is-marquee");
      publish(event.clientX, event.clientY);
    };

    const finish = () => {
      const wasActive = active;
      pending = null;
      active = false;
      setMarqueeBox(null);
      document.documentElement.classList.remove("is-marquee");
      if (!wasActive) return;
      const swallow = (ev: globalThis.MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        window.removeEventListener("click", swallow, true);
      };
      window.addEventListener("click", swallow, true);
      window.setTimeout(() => {
        marqueeGuard.current = false;
      }, 0);
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || pending) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".main")) return;
      if (
        target.closest(
          "input, textarea, select, a, label, .toolbar, .selection-bar, .zoom-dock, .card-check, .card-remove, .folder-card, .empty, .form-card, .prompt-tile, .sidebar",
        )
      ) {
        return;
      }
      if (!target.closest(".grid, .organize-board")) return;
      pending = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        onCard: Boolean(target.closest("[data-pick-kind]")),
        additive: event.shiftKey || event.metaKey || event.ctrlKey,
        baseAssets: [...libSelectedRef.current],
        basePaths: [...browseSelectedRef.current],
        moved: 0,
      };
      armedAt = performance.now();
    };

    const onMove = (event: PointerEvent) => {
      if (!pending || event.pointerId !== pending.pointerId) return;
      const moved = Math.hypot(event.clientX - pending.x, event.clientY - pending.y);
      const decision = marqueeShouldArm({
        onCard: pending.onCard,
        heldMs: performance.now() - armedAt,
        movedPx: moved,
      });
      if (!active && decision === "cancel") {
        pending = null;
        return;
      }
      if (!active && decision !== "arm") return;
      if (!active) arm(event);
      else publish(event.clientX, event.clientY);
    };

    const onUp = (event: PointerEvent) => {
      if (!pending || event.pointerId !== pending.pointerId) return;
      finish();
    };

    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      document.documentElement.classList.remove("is-marquee");
    };
  }, []);

  const libraryRoot = info?.libraryPath ?? "";
  const browseRoot = browseRootOf(browseKind, volumesRoot, localRoot, hubRoot);
  const sourceLabel = sourceLabelOf(browseKind);
  const hubBound = Boolean(hubRoot);
  const linkedSourceFolders = useMemo(() => {
    const rows: { name: string; path: string; kind: BrowseKind; label: string }[] = [
      ...localRoots.map((r) => ({
        name: r.name,
        path: r.path,
        kind: "local" as const,
        label: "本地库",
      })),
      ...volumeRoots.map((r) => ({
        name: r.name,
        path: r.path,
        kind: "volumes" as const,
        label: "外置卷",
      })),
    ];
    if (hubRoot) {
      rows.push({
        name: folderNameFromPath(hubRoot),
        path: hubRoot,
        kind: "hub",
        label: "中转站",
      });
    }
    return rows;
  }, [localRoots, volumeRoots, hubRoot]);
  const linkedFoldersView =
    showLinkedFolders &&
    mode === "library" &&
    !viewFolderId &&
    folderId === null &&
    !tagFilter &&
    !colorFilter;
  const detailOpen = Boolean(picked || selected);
  const routeHref = toHref({
    mode,
    browseKind,
    viewFolderId,
    browsePath,
    tagFilter,
    colorFilter,
    generateView,
    promptCategoryId,
    organizeDim,
    organizeBucket,
    organizeInbox,
  });
  const inCreated =
    mode === "created" || (mode === "generate" && generateView === "created");
  const inSubscribed = mode === "subscribed";
  const inCollected = mode === "collected";

  useEffect(() => {
    if (skipUrlSync.current) {
      skipUrlSync.current = false;
      return;
    }
    const cur = `${window.location.pathname}${window.location.search}`;
    if (cur === routeHref) return;
    const curRoute = parseAppUrl(window.location.pathname, window.location.search);
    const nextRoute = parseAppUrl(
      routeHref.split("?")[0],
      routeHref.includes("?") ? routeHref.slice(routeHref.indexOf("?")) : "",
    );
    if (sameRoute(curRoute, nextRoute)) {
      history.replaceState(null, "", routeHref);
    } else {
      history.pushState(null, "", routeHref);
    }
    console.info("[inspirex]", { event: "route", href: routeHref });
  }, [routeHref]);

  useEffect(() => {
    if (
      mode === "library" ||
      mode === "browse" ||
      mode === "subscribed" ||
      mode === "created" ||
      mode === "collected" ||
      mode === "organize"
    ) {
      setLastNavModule("library");
    } else if (mode === "generate") {
      setLastNavModule("generate");
    } else if (mode === "collect") {
      setLastNavModule("collect");
    } else if (mode === "cloud") {
      setLastNavModule("cloud");
    } else if (mode === "life") {
      setLastNavModule("life");
    } else if (mode === "subscribe") {
      setLastNavModule("subscribe");
    }
  }, [mode, routeHref]);

  useEffect(() => {
    if (mode !== "generate") setPickedGen(null);
  }, [mode]);

  useEffect(() => {
    const onPop = () => {
      const next = parseAppUrl(window.location.pathname, window.location.search);
      skipUrlSync.current = true;
      setMode(next.mode);
      setGenerateView(next.generateView ?? "generate");
      setPromptCategoryId(next.promptCategoryId ?? null);
      setBrowseKind(next.browseKind);
      setViewFolderId(next.viewFolderId);
      setTagFilter(next.tagFilter);
      setColorFilter(next.colorFilter);
      setOrganizeDim(parseOrganizeDim(next.organizeDim));
      setOrganizeBucket(next.mode === "organize" ? next.organizeBucket ?? null : null);
      setOrganizeInbox(next.mode !== "organize" || next.organizeInbox !== false);
      setPicked(null);
      setSelected(null);
      if (next.browsePath) {
        setBrowsePath(next.browsePath);
        return;
      }
      setBrowsePath(
        defaultBrowsePath(next.browseKind, {
          volumes: volumesRoot,
          local: localRoot,
          hub: hubRoot,
        }),
      );
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [volumesRoot, localRoot, hubRoot]);

  const hideFromSidebar = useCallback((path: string, name: string) => {
    setSidebarHidden((prev) => {
      const next = new Set(prev);
      next.add(path);
      saveSidebarHidden(next);
      return next;
    });
    setStatus(`已从侧栏隐藏「${name}」（未删除原文件）`);
  }, []);

  const restoreSidebarHidden = useCallback(() => {
    setSidebarHidden(() => {
      const next = new Set<string>();
      saveSidebarHidden(next);
      return next;
    });
    setHiddenFinderTags(() => {
      const next = new Set<string>();
      saveFinderHidden(next);
      return next;
    });
    setStatus("已恢复侧栏隐藏的目录和标签");
  }, []);

  const hideFinderTag = useCallback((name: string) => {
    setHiddenFinderTags((prev) => {
      const next = new Set(prev);
      next.add(name);
      saveFinderHidden(next);
      return next;
    });
    setTagFilter((cur) => (cur === name ? null : cur));
    setStatus(`已从侧栏移除标签「${name}」（文件上的标签仍保留）`);
  }, []);

  const onCreateTag = useCallback(async () => {
    const name = window.prompt("新标签名称")?.trim();
    if (!name) return;
    if (
      FINDER_PALETTE.some((t) => t.name === name) ||
      customFinderTags.some((t) => t.name === name) ||
      tags.some((t) => t.name === name)
    ) {
      setTagFilter(name);
      return;
    }
    const used = new Set(tags.map((t) => t.color).filter(Boolean));
    const pal = FINDER_PALETTE.find((p) => !used.has(p.hex)) ?? FINDER_PALETTE[6];
    const next: FinderTag = { name, color: pal.color, hex: pal.hex };
    setCustomFinderTags((prev) => {
      const list = [...prev, next];
      saveFinderCustom(list);
      return list;
    });
    try {
      await invoke("create_tag", { name, color: pal.hex });
      const tagList = await invoke<Tag[]>("list_tags");
      setTags(tagList);
      setTagFilter(name);
      setStatus(`已添加标签「${name}」，各来源都可筛选和贴上`);
    } catch (e) {
      setTagFilter(name);
      setStatus(`已添加侧栏标签「${name}」· 入库标签: ${e}`);
    }
  }, [customFinderTags, tags]);

  const cycleFinderTagColor = useCallback((name: string) => {
    const order = [6, 7, 5, 2, 4, 3, 1, 0];
    setCustomFinderTags((prev) => {
      const list = prev.map((t) => {
        if (t.name !== name) return t;
        const i = order.indexOf(t.color);
        const color = order[(i + 1) % order.length];
        return { ...t, color, hex: hexForFinderColor(color) };
      });
      saveFinderCustom(list);
      return list;
    });
  }, []);

  const visibleBrowseFolders = useMemo(
    () => (listing?.folders ?? []).filter((f) => !sidebarHidden.has(f.path)),
    [listing, sidebarHidden],
  );
  const visibleBrowseMedia = useMemo(
    () => omitHiddenPaths(listing?.media ?? [], libraryHidden),
    [listing, libraryHidden],
  );

  const volumeRoot = useMemo(
    () => boundRootOf(browsePath, volumeRoots, volumesRoot || VOLUMES_VIRTUAL),
    [browsePath, volumeRoots, volumesRoot],
  );

  const localBoundRoot = useMemo(
    () => (browseKind === "local" ? boundRootOf(browsePath, localRoots, localRoot || LOCAL_VIRTUAL) : null),
    [browseKind, browsePath, localRoots, localRoot],
  );

  const sourceNavRoot =
    browseKind === "local" ? localBoundRoot : browseKind === "volumes" ? volumeRoot : null;

  const suggestedVisible = useMemo(() => {
    const items: PinnedFolder[] = [];
    if (browseKind === "volumes") {
      for (const r of volumeRoots) {
        if (!sidebarHidden.has(r.path)) items.push(r);
      }
    }
    if (browseKind === "local") {
      for (const r of localRoots) {
        if (!sidebarHidden.has(r.path)) items.push(r);
      }
    }
    for (const p of pinnedFolders) {
      if (sidebarHidden.has(p.path)) continue;
      if (items.some((x) => x.path === p.path)) continue;
      items.push(p);
    }
    return items;
  }, [browseKind, volumeRoots, localRoots, sidebarHidden, pinnedFolders]);

  const visibleFinderTags = useMemo(() => {
    const seen = new Set<string>();
    const list: FinderTag[] = [];
    const fromLib: FinderTag[] = tags.map((t) => ({
      name: t.name,
      color: FINDER_PALETTE.find((p) => p.hex === t.color)?.color ?? 0,
      hex: libraryTagHex(t),
    }));
    for (const t of [...FINDER_PALETTE, ...customFinderTags, ...fromLib]) {
      if (seen.has(t.name) || hiddenFinderTags.has(t.name) || t.name.startsWith(ORGANIZE_PREFIX)) {
        continue;
      }
      seen.add(t.name);
      list.push({ ...t, hex: t.hex || hexForFinderColor(t.color) });
    }
    return list;
  }, [customFinderTags, hiddenFinderTags, tags]);

  const refreshShelved = useCallback(async () => {
    try {
      const snap = await invoke<ShelvedLibrary>("library_shelved");
      setLibraryShelved(parseShelved(snap));
    } catch (e) {
      console.warn("[inspirex]", { event: "library_shelved_fail", err: String(e) });
    }
  }, []);

  const refreshLibrary = useCallback(async (append = false) => {
    let assetN = 0;
    if (!append) {
      await refreshShelved();
      const [lib, folds, tagList] = await Promise.all([
        invoke<LibraryInfo>("get_library_info"),
        invoke<Folder[]>("list_folders"),
        invoke<Tag[]>("list_tags"),
      ]);
      setInfo(lib);
      setFolders(folds);
      setTags(tagList);

      if (colorFilter) {
        const list = await invoke<Asset[]>("search_assets", {
          query: { colorHex: colorFilter, useClip: false, limit: 200 },
        });
        setAssets(list);
        setLibraryMedia([]);
        setLibraryMediaTruncated(false);
        setLibraryMediaTotal(0);
        return;
      }
      if (tagFilter) {
        const list = await invoke<Asset[]>("search_assets", {
          query: { tag: tagFilter, useClip: false, limit: 200 },
        });
        setAssets(list);
        assetN = list.length;
      } else {
      const list = await invoke<Asset[]>("list_assets", { folderId, limit: 400 });
        setAssets(list);
        assetN = list.length;
      }
    }

    if (colorFilter) return;
    const offset = append ? libraryMediaRef.current.length : 0;
    try {
      const linked = await invoke<ExternalListing>("list_all_linked_media", {
        tag: tagFilter,
        limit: BROWSE_PAGE_SIZE,
        offset,
        roots: linkedFolderFilter ?? undefined,
      });
      const mediaShown = append
        ? libraryMediaRef.current.length + linked.media.length
        : linked.media.length;
      const more = linked.truncated && !(append && linked.media.length === 0);
      setLibraryMedia((cur) => (append ? [...cur, ...linked.media] : linked.media));
      setLibraryMediaTruncated(more);
      setLibraryMediaTotal(linked.totalMedia);
      console.info("[inspirex]", {
        event: "library_all_sources",
        asset_count: append ? undefined : assetN,
        media: mediaShown,
        total_media: linked.totalMedia,
        tag: tagFilter,
        roots: linkedFolderFilter?.length ?? 0,
        append,
      });
      if (!append) {
        const scope = linkedFolderFilter?.length
          ? `筛选 ${linkedFolderFilter.length} 个文件夹 · `
          : tagFilter
            ? `标签 · ${tagFilter} · `
            : "全部素材 · ";
        setStatus(
          scope +
            (linkedFolderFilter?.length ? "" : `入库 ${assetN} · `) +
            `链接 ${linked.totalMedia}` +
            (linked.truncated ? `（已显示 ${linked.media.length}）` : "") +
            "（外置卷/本地库/中转站不另存副本）",
        );
      }
    } catch (e) {
      if (!append) {
        setLibraryMedia([]);
        setLibraryMediaTruncated(false);
        setLibraryMediaTotal(0);
      }
      console.warn("[inspirex]", { event: "library_linked_fail", err: String(e) });
    }
  }, [folderId, tagFilter, colorFilter, linkedFolderFilter, refreshShelved]);

  const refreshFolders = useCallback(async () => {
    const folds = await invoke<Folder[]>("list_folders");
    setFolders(folds);
  }, []);

  const refreshFolderView = useCallback(async (id: string) => {
    await refreshShelved();
    const contents = await invoke<FolderContents>("list_folder_contents", {
      folderId: id,
    });
    setFolderAssets(contents.assets);
    setFolderMedia(contents.media);
    setFolders((prev) =>
      prev.map((f) =>
        f.id === id
          ? {
              ...f,
              itemCount: contents.assets.length + contents.media.length,
            }
          : f,
      ),
    );
    setStatus(
      `分类 · ${contents.folder.name} · ${contents.assets.length + contents.media.length} 项（虚拟索引，不复制文件）`,
    );
  }, [refreshShelved]);

  const pullSubjectFolders = useCallback(async () => {
    const linked = await invoke<number>("sync_subject_folders", {
      skip: readHiddenSubjectFolders(),
    });
    const folds = await invoke<Folder[]>("list_folders");
    setFolders(folds);
    const openId = viewFolderIdRef.current;
    if (openId) {
      try {
        const contents = await invoke<FolderContents>("list_folder_contents", {
          folderId: openId,
        });
        setFolderAssets(contents.assets);
        setFolderMedia(contents.media);
      } catch (e) {
        console.warn("[inspirex]", {
          event: "subject_folders_view_fail",
          err: String(e),
        });
      }
    }
    if (linked > 0) {
      console.info("[inspirex]", { event: "subject_folders_sync", linked });
    }
    return linked;
  }, []);

  const refreshSources = useCallback(async () => {
    const list = await invoke<Source[]>("list_sources");
    setSources(list);
  }, []);

  const refreshPromptPresets = useCallback(async () => {
    const list = await invoke<PromptPreset[]>("list_prompt_presets");
    setPromptPresets(list);
  }, []);

  const refreshPromptCategories = useCallback(async () => {
    const list = await invoke<PromptCategory[]>("list_prompt_categories");
    setPromptCategories(list);
  }, []);

  const refreshSubscribeResults = useCallback(async (ref?: string | null) => {
    const [lib, folds, tagList] = await Promise.all([
      invoke<LibraryInfo>("get_library_info"),
      invoke<Folder[]>("list_folders"),
      invoke<Tag[]>("list_tags"),
    ]);
    setInfo(lib);
    setFolders(folds);
    setTags(tagList);
    setLibraryMedia([]);
    setLibraryMediaTruncated(false);
    setLibraryMediaTotal(0);
    const isFeed = (a: Asset) => a.sourceKind === "web" || a.sourceKind === "plugin";
    let list: Asset[];
    if (tagFilter) {
      const tagged = await invoke<Asset[]>("search_assets", {
        query: { tag: tagFilter, useClip: false, limit: 400 },
      });
      list = tagged.filter((a) => isFeed(a) && (!ref || a.sourceRef === ref));
    } else {
      const [web, plugin] = await Promise.all([
        invoke<Asset[]>("list_assets", {
          sourceKind: "web",
          sourceRef: ref ?? null,
          limit: 400,
        }),
        invoke<Asset[]>("list_assets", {
          sourceKind: "plugin",
          sourceRef: ref ?? null,
          limit: 400,
        }),
      ]);
      list = [...web, ...plugin].sort((a, b) =>
        (b.createdAt || "").localeCompare(a.createdAt || ""),
      );
    }
    setAssets(list);
  }, [tagFilter]);

  const refreshCollect = useCallback(async () => {
    const [lib, rows, list] = await Promise.all([
      invoke<LibraryInfo>("get_library_info"),
      invoke<CollectArchive[]>("list_collects", { limit: 100 }),
      invoke<Asset[]>("list_assets", {
        sourceKind: "collect",
        sourceRef: null,
        limit: 400,
      }),
    ]);
    setInfo(lib);
    setCollects(rows);
    setAssets(list);
  }, []);

  const collectSourceIds = useMemo(() => {
    if (!collectSource) return null;
    return new Set(
      collects.filter((c) => collectSourceOf(c.url).key === collectSource).map((c) => c.id),
    );
  }, [collects, collectSource]);

  const collectAssets = useMemo(() => {
    if (!collectSourceIds) return assets;
    return assets.filter((a) => a.sourceRef != null && collectSourceIds.has(a.sourceRef));
  }, [assets, collectSourceIds]);

  const collectGroups = useMemo(() => collectSourceGroups(collects), [collects]);

  const refreshGenerateResults = useCallback(async (ref?: string | null) => {
    const [lib, folds, jobs, tagList] = await Promise.all([
      invoke<LibraryInfo>("get_library_info"),
      invoke<Folder[]>("list_folders"),
      invoke<GenJob[]>("list_gen_jobs", { limit: 50 }),
      invoke<Tag[]>("list_tags"),
    ]);
    setInfo(lib);
    setFolders(folds);
    setGenJobs(jobs);
    setTags(tagList);
    let list: Asset[];
    if (tagFilter) {
      const tagged = await invoke<Asset[]>("search_assets", {
        query: { tag: tagFilter, useClip: false, limit: 400 },
      });
      list = tagged.filter(
        (a) => a.sourceKind === "ai" && (!ref || a.sourceRef === ref),
      );
    } else {
      list = await invoke<Asset[]>("list_assets", {
        sourceKind: "ai",
        sourceRef: ref ?? null,
        limit: 400,
      });
    }
    setAssets(list);
  }, [tagFilter]);

  const refreshCreatedResults = useCallback(async () => {
    const [lib, folds, tagList] = await Promise.all([
      invoke<LibraryInfo>("get_library_info"),
      invoke<Folder[]>("list_folders"),
      invoke<Tag[]>("list_tags"),
    ]);
    setInfo(lib);
    setFolders(folds);
    setTags(tagList);
    setLibraryMedia([]);
    setLibraryMediaTruncated(false);
    setLibraryMediaTotal(0);
    let list: Asset[];
    if (tagFilter) {
      const tagged = await invoke<Asset[]>("search_assets", {
        query: { tag: tagFilter, useClip: false, limit: 400 },
      });
      list = tagged.filter((a) => a.sourceKind === "ai");
    } else {
      list = await invoke<Asset[]>("list_assets", {
        sourceKind: "ai",
        sourceRef: null,
        limit: 400,
      });
    }
    setAssets(list);
    console.info("[inspirex]", {
      event: "created_source_list",
      count: list.length,
      tag: tagFilter,
    });
  }, [tagFilter]);

  const refreshCollectedShelf = useCallback(async () => {
    const [lib, folds, tagList] = await Promise.all([
      invoke<LibraryInfo>("get_library_info"),
      invoke<Folder[]>("list_folders"),
      invoke<Tag[]>("list_tags"),
    ]);
    setInfo(lib);
    setFolders(folds);
    setTags(tagList);
    setLibraryMedia([]);
    setLibraryMediaTruncated(false);
    setLibraryMediaTotal(0);
    let list: Asset[];
    if (tagFilter) {
      const tagged = await invoke<Asset[]>("search_assets", {
        query: { tag: tagFilter, useClip: false, limit: 400 },
      });
      list = tagged.filter((a) => a.sourceKind === "collect");
    } else {
      list = await invoke<Asset[]>("list_assets", {
        sourceKind: "collect",
        sourceRef: null,
        limit: 400,
      });
    }
    setAssets(list);
    console.info("[inspirex]", {
      event: "collected_shelf",
      count: list.length,
      tag: tagFilter,
    });
  }, [tagFilter]);

  const browseReqId = useRef(0);

  const loadHubStatus = useCallback(async () => {
    const status = await invoke<HubStatus>("get_hub_status");
    setHubRoot(status.path);
    setHubSuggestions(status.suggestions);
    return status;
  }, []);

  const refreshBrowse = useCallback(async (path?: string | null, append = false) => {
    const req = ++browseReqId.current;
    setBusy(true);
    if (!append) setBrowseError(null);
    try {
      if (browseKind === "hub") {
        const status = await loadHubStatus();
        if (req !== browseReqId.current) return;
        if (!status.bound) {
          setListing(null);
          setBrowseError(null);
          setStatus("中转站尚未绑定云同步文件夹");
          return;
        }
      }
      const root = await invoke<string>("get_browse_root", { kind: browseKind });
      if (req !== browseReqId.current) return;
      if (browseKind === "local") setLocalRoot(root);
      else if (browseKind === "hub") setHubRoot(root);
      else setVolumesRoot(root);
      const target = path ?? root;
      if (browseKind === "hub" && !target) {
        setListing(null);
        setStatus("中转站尚未绑定云同步文件夹");
        return;
      }
      const prev = listingRef.current;
      const offset = append && prev && prev.path === target ? prev.media.length : 0;
      if (!append) {
        setPicked(null);
        setBrowseSelected(new Set());
      }
      const tag = tagFilterRef.current;
      const person = photosPersonRef.current;
      const place = photosPlaceRef.current;
      if (isPhotosLibraryPath(target) && !append) {
        try {
          const tax = await invoke<PhotosTaxonomy>("get_photos_taxonomy", { path: target });
          if (req === browseReqId.current) setPhotosTaxonomy(tax);
          console.info("[inspirex]", {
            event: "photos_taxonomy",
            available: tax.available,
            people: tax.people?.length ?? 0,
            places: tax.places?.length ?? 0,
            detail: tax.detail,
          });
        } catch (e) {
          if (req === browseReqId.current) setPhotosTaxonomy(null);
          console.warn("[inspirex]", { event: "photos_taxonomy_fail", err: String(e) });
        }
      } else if (!isPhotosLibraryPath(target) && !append) {
        setPhotosTaxonomy(null);
        if (photosPersonRef.current || photosPlaceRef.current) {
          setPhotosPerson(null);
          setPhotosPlace(null);
        }
      }
      const data = tag
        ? await invoke<ExternalListing>("list_browse_by_tag", {
            path: target,
            tag,
            kind: browseKind,
            limit: BROWSE_PAGE_SIZE,
            offset,
          })
        : await invoke<ExternalListing>("list_browse_dir", {
            path: target,
            kind: browseKind,
            limit: BROWSE_PAGE_SIZE,
            offset,
            person: person || undefined,
            place: place || undefined,
          });
      if (req !== browseReqId.current) return;
      // 不回写 browsePath（canonicalize 路径与请求不一致会触发刷新死循环）
      let shown = data.media.length;
      setListing((cur) => {
        if (append && cur && (cur.path === data.path || cur.path === target)) {
          shown = cur.media.length + data.media.length;
          return {
            ...data,
            path: target,
            folders: cur.folders,
            media: [...cur.media, ...data.media],
            truncated: data.truncated,
          };
        }
        return { ...data, path: target };
      });
      setBrowseError(null);
      console.info("[inspirex]", {
        event: "browse_grid",
        layout: "masonry",
        path: target,
        media: shown,
        folders: data.folders.length,
        append,
      });
      const atIndexVirtual =
        (browseKind === "local" && isKindVirtualPath(target, root || LOCAL_VIRTUAL)) ||
        (browseKind === "volumes" && isKindVirtualPath(target, root || VOLUMES_VIRTUAL));
      const photosHint = [
        person ? `人物 · ${person}` : "",
        place ? `地点 · ${place}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      setStatus(
        (tag ? `标签 · ${tag} · ` : photosHint ? `${photosHint} · ` : atIndexVirtual
          ? `${sourceLabel} · ${data.folders.length} 个索引目录`
          : `${sourceLabel} · ${target} · `) +
          (atIndexVirtual && !tag && !photosHint
            ? ""
            : `${data.folders.length} 文件夹 · ${data.totalMedia} 媒体`) +
          (data.truncated || shown < data.totalMedia
            ? `（已显示 ${shown}/${data.totalMedia}）`
            : ""),
      );
    } catch (e) {
      if (req !== browseReqId.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      setStatus(`浏览失败: ${msg}`);
      if (!append) {
        setListing(null);
        setBrowseError(msg);
      }
    } finally {
      if (req === browseReqId.current) setBusy(false);
    }
  }, [browseKind, sourceLabel, loadHubStatus]);

  const refreshCloud = useCallback(async () => {
    setBusy(true);
    try {
      const status = await invoke<CloudStatus>("get_cloud_status");
      setCloudPath(status.path);
      const snap = await invoke<CloudSnapshot>("cloud_snapshot");
      setCloudCollections(snap.collections);
      setCloudItems(snap.items);
      setCloudPath(snap.root || status.path);
      setCloudReady(true);
      setBrowseError(null);
      setBrowseSelected((prev) => {
        if (prev.size === 0) return prev;
        const live = new Set(snap.items.map((item) => item.path));
        const names = new Set(
          [...prev]
            .filter((path) => !live.has(path))
            .map((path) => path.split("/").pop() || path),
        );
        const next = new Set<string>();
        for (const path of prev) {
          if (live.has(path)) next.add(path);
        }
        for (const item of snap.items) {
          if (names.has(item.name)) next.add(item.path);
        }
        return next;
      });
    } catch (e) {
      setCloudReady(true);
      setBrowseError(e instanceof Error ? e.message : String(e));
      setStatus(`云盘不可用: ${e}`);
    } finally {
      setBusy(false);
    }
  }, []);

  const archiveToCloud = useCallback(
    async (paths: string[]) => {
      const unique = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
      if (unique.length === 0) {
        setStatus("请先勾选素材");
        return;
      }
      setBusy(true);
      setStatus("正在克隆原文件到云盘…");
      try {
        const result = await invoke<CloudArchiveResult>("archive_to_cloud", { paths: unique });
        const err = result.errors[0] ? ` · ${result.errors[0]}` : "";
        console.info("[inspirex]", {
          event: "cloud_archive",
          run_id: result.runId,
          copied: result.copied,
          skipped: result.skipped,
          dest: result.dest,
        });
        setStatus(`云盘已克隆 ${result.copied}，跳过 ${result.skipped}${err}`);
        if (mode === "cloud") await refreshCloud();
        await refreshShelved();
        if (mode === "library") await refreshLibrary();
      } catch (e) {
        setStatus(`存档到云盘失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [mode, refreshCloud, refreshLibrary, refreshShelved],
  );

  const refreshLife = useCallback(async () => {
    const snap = await invoke<LifeSnapshot>("life_snapshot");
    setLifeCollections(snap.collections);
    setLifeItems(snap.items);
    setLifeReady(true);
  }, []);

  const selectedMediaPaths = useCallback(async () => {
    const paths = [...browseSelected];
    for (const id of libSelected) {
      paths.push(await invoke<string>("get_asset_abs_path", { assetId: id }));
    }
    return [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
  }, [browseSelected, libSelected]);

  const openLife = useCallback(() => {
    setMode("life");
    setLifeAlbum("all");
    setViewFolderId(null);
    setSelected(null);
    setPicked(null);
    setPickedGen(null);
    setTagFilter(null);
    setColorFilter(null);
    setBrowsePath(null);
  }, []);

  const addToLife = useCallback(async () => {
    setBusy(true);
    try {
      const paths = await selectedMediaPaths();
      if (paths.length === 0) {
        setStatus("请先勾选图片或视频");
        return;
      }
      const result = await invoke<LifeAddResult>("life_add", { paths });
      console.info("[inspirex]", { event: "life_add", ...result });
      await refreshLife();
      await refreshShelved();
      const parts = [`加入 LIFE ${result.added} 项`];
      if (result.already) parts.push(`已在 LIFE ${result.already}`);
      if (result.skipped) parts.push(`跳过 ${result.skipped}`);
      setStatus(parts.join("，"));
      if (result.added + result.already > 0 && mode !== "life") openLife();
    } catch (e) {
      setStatus(`加入 LIFE 失败: ${e}`);
    } finally {
      setBusy(false);
    }
  }, [mode, openLife, refreshLife, refreshShelved, selectedMediaPaths]);

  const createLifeCollection = useCallback(
    async (name: string) => {
      setBusy(true);
      try {
        const created = await invoke<LifeCollection>("life_create_collection", { name });
        console.info("[inspirex]", { event: "life_create_collection", id: created.id, name: created.name });
        await refreshLife();
        setLifeAlbum(created.id);
        setStatus(`已创建合集「${created.name}」`);
      } catch (e) {
        setStatus(`创建合集失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [refreshLife],
  );

  const renameLifeCollection = useCallback(
    async (id: string, name: string) => {
      setBusy(true);
      try {
        const renamed = await invoke<LifeCollection>("life_rename_collection", {
          collectionId: id,
          name,
        });
        await refreshLife();
        setStatus(`合集已改名为「${renamed.name}」`);
      } catch (e) {
        setStatus(`改名失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [refreshLife],
  );

  const deleteLifeCollection = useCallback(
    async (id: string) => {
      const name = lifeCollections.find((collection) => collection.id === id)?.name ?? "合集";
      setBusy(true);
      try {
        await invoke("life_delete_collection", { collectionId: id });
        console.info("[inspirex]", { event: "life_delete_collection", id });
        if (lifeAlbum === id) setLifeAlbum("all");
        await refreshLife();
        setStatus(`已删除合集「${name}」，相片仍在 LIFE`);
      } catch (e) {
        setStatus(`删除合集失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [lifeAlbum, lifeCollections, refreshLife],
  );

  const assignLife = useCallback(
    async (collectionId: string, explicitPaths?: string[]) => {
      const name = lifeCollections.find((collection) => collection.id === collectionId)?.name ?? "合集";
      setBusy(true);
      try {
        const paths = explicitPaths
          ? [...new Set(explicitPaths.map((path) => path.trim()).filter(Boolean))]
          : await selectedMediaPaths();
        if (paths.length === 0) {
          setStatus("请先勾选图片或视频");
          return;
        }
        const result = await invoke<LifeAddResult>("life_assign", { collectionId, paths });
        console.info("[inspirex]", { event: "life_assign", collectionId, ...result });
        await refreshLife();
        setLifeAlbum(collectionId);
        if (explicitPaths) {
          setBrowseSelected(new Set());
          setLibSelected(new Set());
        }
        const parts = [`已归入「${name}」 ${result.added} 张`];
        if (result.already) parts.push(`已在其中 ${result.already}`);
        if (result.skipped) parts.push(`跳过 ${result.skipped}`);
        setStatus(parts.join("，"));
      } catch (e) {
        setStatus(`归入合集失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [lifeCollections, refreshLife, selectedMediaPaths],
  );

  const beginLifeDrag = (event: ReactDragEvent, path: string) => {
    const paths = browseSelected.has(path) ? [...browseSelected] : [path];
    event.dataTransfer.setData("text/plain", `inspirex-life:${JSON.stringify({ paths })}`);
    event.dataTransfer.effectAllowed = "copy";
    console.info("[inspirex]", { event: "life_drag_start", paths: paths.length });
  };

  const dropOnLifeCollection = (id: string, raw: string) => {
    setLifeDropId("");
    if (!raw.startsWith("inspirex-life:")) return;
    let paths: string[] = [];
    try {
      const parsed = JSON.parse(raw.slice("inspirex-life:".length)) as { paths?: unknown };
      paths = Array.isArray(parsed.paths)
        ? parsed.paths.filter((path): path is string => typeof path === "string" && path.length > 0)
        : [];
    } catch {
      paths = [];
    }
    void assignLife(id, paths);
  };

  const unassignLife = useCallback(async () => {
    if (lifeAlbum === "all" || lifeAlbum === "inbox") return;
    const name = lifeCollections.find((collection) => collection.id === lifeAlbum)?.name ?? "合集";
    setBusy(true);
    try {
      const paths = await selectedMediaPaths();
      const removed = await invoke<number>("life_unassign", { collectionId: lifeAlbum, paths });
      await refreshLife();
      setBrowseSelected(new Set());
      setLibSelected(new Set());
      setStatus(`已从「${name}」移出 ${removed} 张`);
    } catch (e) {
      setStatus(`移出合集失败: ${e}`);
    } finally {
      setBusy(false);
    }
  }, [lifeAlbum, lifeCollections, refreshLife, selectedMediaPaths]);

  const removeFromLife = useCallback(async () => {
    setBusy(true);
    try {
      const paths = await selectedMediaPaths();
      const removed = await invoke<number>("life_remove", { paths });
      console.info("[inspirex]", { event: "life_remove", removed });
      await refreshLife();
      await refreshShelved();
      setBrowseSelected(new Set());
      setLibSelected(new Set());
      setStatus(`已移出 LIFE ${removed} 项，对应文件已删除`);
    } catch (e) {
      setStatus(`移出 LIFE 失败: ${e}`);
    } finally {
      setBusy(false);
    }
  }, [refreshLife, refreshShelved, selectedMediaPaths]);

  const createCloudCollection = useCallback(
    async (name: string) => {
      setBusy(true);
      try {
        const created = await invoke<CloudCollection>("cloud_create_collection", { name });
        console.info("[inspirex]", { event: "cloud_create_collection", id: created.id, name: created.name });
        await refreshCloud();
        setCloudAlbum(created.id);
        setStatus(`已创建分类「${created.name}」`);
      } catch (e) {
        setStatus(`创建分类失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [refreshCloud],
  );

  const renameCloudCollection = useCallback(
    async (id: string, name: string) => {
      setBusy(true);
      try {
        const renamed = await invoke<CloudCollection>("cloud_rename_collection", {
          collectionId: id,
          name,
        });
        await refreshCloud();
        setStatus(`分类已改名为「${renamed.name}」`);
      } catch (e) {
        setStatus(`改名失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [refreshCloud],
  );

  const deleteCloudCollection = useCallback(
    async (id: string) => {
      const name = cloudCollections.find((collection) => collection.id === id)?.name ?? "分类";
      setBusy(true);
      try {
        await invoke("cloud_delete_collection", { collectionId: id });
        console.info("[inspirex]", { event: "cloud_delete_collection", id });
        if (cloudAlbum === id) setCloudAlbum("all");
        await refreshCloud();
        setStatus(`已删除分类「${name}」，文件仍在云盘`);
      } catch (e) {
        setStatus(`删除分类失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [cloudAlbum, cloudCollections, refreshCloud],
  );

  const assignCloud = useCallback(
    async (collectionId: string, explicitPaths?: string[]) => {
      const name = cloudCollections.find((collection) => collection.id === collectionId)?.name ?? "分类";
      setBusy(true);
      try {
        const paths = explicitPaths
          ? [...new Set(explicitPaths.map((path) => path.trim()).filter(Boolean))]
          : [...browseSelected];
        if (paths.length === 0) {
          setStatus("请先勾选云盘里的文件");
          return;
        }
        const result = await invoke<CloudAssignResult>("cloud_assign", { collectionId, paths });
        console.info("[inspirex]", { event: "cloud_assign", collectionId, ...result });
        await refreshCloud();
        setCloudAlbum(collectionId);
        if (explicitPaths) {
          setBrowseSelected(new Set());
        }
        const parts = [`已归入「${name}」 ${result.added} 项`];
        if (result.already) parts.push(`已在其中 ${result.already}`);
        if (result.skipped) parts.push(`跳过 ${result.skipped}`);
        setStatus(parts.join("，"));
      } catch (e) {
        setStatus(`归入分类失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [browseSelected, cloudCollections, refreshCloud],
  );

  const beginCloudDrag = (event: ReactDragEvent, path: string) => {
    const paths = browseSelected.has(path) ? [...browseSelected] : [path];
    event.dataTransfer.setData("text/plain", `inspirex-cloud:${JSON.stringify({ paths })}`);
    event.dataTransfer.effectAllowed = "copy";
    console.info("[inspirex]", { event: "cloud_drag_start", paths: paths.length });
  };

  const dropOnCloudCollection = (id: string, raw: string) => {
    setCloudDropId("");
    if (!raw.startsWith("inspirex-cloud:")) return;
    let paths: string[] = [];
    try {
      const parsed = JSON.parse(raw.slice("inspirex-cloud:".length)) as { paths?: unknown };
      paths = Array.isArray(parsed.paths)
        ? parsed.paths.filter((path): path is string => typeof path === "string" && path.length > 0)
        : [];
    } catch {
      paths = [];
    }
    void assignCloud(id, paths);
  };

  const unassignCloud = useCallback(async () => {
    if (cloudAlbum === "all" || cloudAlbum === "inbox") return;
    const name = cloudCollections.find((collection) => collection.id === cloudAlbum)?.name ?? "分类";
    setBusy(true);
    try {
      const paths = [...browseSelected];
      const removed = await invoke<number>("cloud_unassign", { collectionId: cloudAlbum, paths });
      await refreshCloud();
      setBrowseSelected(new Set());
      setStatus(`已从「${name}」移出 ${removed} 项`);
    } catch (e) {
      setStatus(`移出分类失败: ${e}`);
    } finally {
      setBusy(false);
    }
  }, [browseSelected, cloudAlbum, cloudCollections, refreshCloud]);

  const applyFinderTagToSelection = useCallback(
    async (tag: FinderTag, remove = false) => {
      if (mode === "browse" || (mode === "library" && (browseSelected.size > 0 || picked))) {
        const paths =
          browseSelected.size > 0
            ? [...browseSelected]
            : picked
              ? [picked.path]
              : [];
        if (paths.length > 0) {
          try {
            const n = await invoke<number>("apply_finder_tag", {
              paths,
              tag: tag.name,
              color: tag.color,
              remove,
            });
            setStatus(
              remove
                ? `已去掉「${tag.name}」· ${n} 个文件`
                : `已贴上「${tag.name}」· ${n} 个文件`,
            );
            if (picked && paths.includes(picked.path)) {
              const next = await invoke<FinderTagValue[]>("get_finder_tags", {
                path: picked.path,
              });
              setPickedTags(next);
            }
            if (tagFilterRef.current) {
              if (mode === "browse") await refreshBrowse(browsePath);
              else await refreshLibrary();
            }
          } catch (e) {
            setStatus(`标签失败: ${e}`);
          }
          if (mode === "browse" || !selected) return;
        }
      }
      if (mode === "browse") {
        setStatus("请先勾选素材，再贴标签（与 Finder 把文件拖到标签上相同）");
        return;
      }
      if (!selected) {
        setStatus("请先点开一张素材，再点标签旁 + 贴上");
        return;
      }
      const has = selected.tags.includes(tag.name);
      if (!remove && has) {
        setStatus(`「${selected.filename}」已有标签 ${tag.name}`);
        return;
      }
      const nextTags = remove
        ? selected.tags.filter((n) => n !== tag.name)
        : [...selected.tags, tag.name];
      try {
        await invoke("set_asset_tags", { assetId: selected.id, tags: nextTags });
        setSelected({ ...selected, tags: nextTags });
        setTagDraft(nextTags.join(", "));
        setStatus(remove ? `已去掉「${tag.name}」` : `已贴上「${tag.name}」`);
        if (mode === "library") await refreshLibrary();
        else if (inCreated) await refreshCreatedResults();
        else if (mode === "subscribed") await refreshSubscribeResults(sourceFilterId);
        else if (mode === "collected") await refreshCollectedShelf();
        else if (mode === "generate") await refreshGenerateResults(genFilterId);
      } catch (e) {
        setStatus(`标签失败: ${e}`);
      }
    },
    [
      mode,
      browseSelected,
      picked,
      browsePath,
      refreshBrowse,
      selected,
      refreshLibrary,
      refreshCreatedResults,
      refreshSubscribeResults,
      refreshCollectedShelf,
      refreshGenerateResults,
      sourceFilterId,
      genFilterId,
    ],
  );

  const togglePickedTag = useCallback(
    async (tag: FinderTag, remove: boolean) => {
      if (!picked) return;
      try {
        await invoke<number>("apply_finder_tag", {
          paths: [picked.path],
          tag: tag.name,
          color: tag.color,
          remove,
        });
        const next = await invoke<FinderTagValue[]>("get_finder_tags", {
          path: picked.path,
        });
        setPickedTags(next);
        setStatus(remove ? `已去掉「${tag.name}」` : `已贴上「${tag.name}」`);
        console.info("[inspirex]", {
          event: "detail_tag",
          path: picked.path,
          tag: tag.name,
          remove,
        });
        if (tagFilterRef.current) {
          if (mode === "library") await refreshLibrary();
          else if (inCreated) await refreshCreatedResults();
          else await refreshBrowse(browsePath);
        }
      } catch (e) {
        setStatus(`标签失败: ${e}`);
      }
    },
    [picked, browsePath, refreshBrowse, refreshLibrary, refreshCreatedResults, mode],
  );

  const addPickedTagByName = useCallback(async () => {
    const name = pickedTagDraft.trim();
    if (!name || !picked) return;
    const existing =
      visibleFinderTags.find((t) => t.name === name) ??
      FINDER_PALETTE.find((t) => t.name === name) ??
      customFinderTags.find((t) => t.name === name);
    let tag = existing;
    if (!tag) {
      const used = new Set(tags.map((t) => t.color).filter(Boolean));
      const pal = FINDER_PALETTE.find((p) => !used.has(p.hex)) ?? FINDER_PALETTE[6];
      tag = { name, color: pal.color, hex: pal.hex };
      setCustomFinderTags((prev) => {
        const list = [...prev, tag!];
        saveFinderCustom(list);
        return list;
      });
      try {
        await invoke("create_tag", { name, color: pal.hex });
        setTags(await invoke<Tag[]>("list_tags"));
      } catch {
        /* 侧栏标签仍可用 */
      }
    }
    setPickedTagDraft("");
    await togglePickedTag(tag, false);
  }, [
    pickedTagDraft,
    picked,
    visibleFinderTags,
    customFinderTags,
    tags,
    togglePickedTag,
  ]);

  const loadMoreBrowse = useCallback(() => {
    const cur = listingRef.current;
    if (!browsePath || !cur?.truncated || busy) return;
    console.info("[inspirex]", {
      event: "load_more_browse",
      shown: cur.media.length,
      total: cur.totalMedia,
    });
    refreshBrowse(browsePath, true).catch((e) => setStatus(String(e)));
  }, [browsePath, busy, refreshBrowse]);

  const loadMoreLibrary = useCallback(() => {
    if (!libraryMediaTruncated || libraryLoadLockRef.current) return;
    libraryLoadLockRef.current = true;
    setLibraryLoadingMore(true);
    console.info("[inspirex]", {
      event: "load_more_library",
      shown: libraryMediaRef.current.length,
      total: libraryMediaTotal,
    });
    refreshLibrary(true)
      .catch((e) => setStatus(String(e)))
      .finally(() => {
        libraryLoadLockRef.current = false;
        setLibraryLoadingMore(false);
      });
  }, [libraryMediaTruncated, libraryMediaTotal, refreshLibrary]);

  useEffect(() => {
    invoke<Tag[]>("list_tags")
      .then(setTags)
      .catch(() => undefined);
    invoke<Folder[]>("list_folders")
      .then(setFolders)
      .catch(() => undefined);
    invoke<LibraryInfo>("get_library_info")
      .then(setInfo)
      .catch((e) => setStatus(String(e)));
    invoke<string>("get_browse_root", { kind: "volumes" })
      .then((r) => {
        const root = r || VOLUMES_VIRTUAL;
        setVolumesRoot(root);
        setBrowsePath((cur) => {
          if (cur) return cur;
          const landed = bootRef.current;
          if (landed.mode === "browse" && landed.browseKind === "volumes") return root;
          return cur;
        });
      })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        setBrowsePath((cur) => {
          if (cur) return cur;
          const landed = bootRef.current;
          if (landed.mode === "browse" && landed.browseKind === "volumes") return VOLUMES_VIRTUAL;
          return cur;
        });
        setBrowseError(msg);
        setStatus(`浏览根目录失败: ${msg}`);
      });
    invoke<PinnedFolder[]>("list_index_roots", { kind: "volumes" })
      .then(setVolumeRoots)
      .catch(() => undefined);
    invoke<string>("get_browse_root", { kind: "local" })
      .then((r) => {
        const root = r || LOCAL_VIRTUAL;
        setLocalRoot(root);
        setBrowsePath((cur) => {
          if (cur) return cur;
          const landed = bootRef.current;
          if (landed.mode === "browse" && landed.browseKind === "local") return root;
          return cur;
        });
      })
      .catch(() => setLocalRoot(LOCAL_VIRTUAL));
    invoke<PinnedFolder[]>("list_index_roots", { kind: "local" })
      .then(setLocalRoots)
      .catch(() => undefined);
    invoke<HubStatus>("get_hub_status")
      .then((s) => {
        setHubRoot(s.path);
        setHubSuggestions(s.suggestions);
        setBrowsePath((cur) => {
          if (cur) return cur;
          const landed = bootRef.current;
          if (landed.mode === "browse" && landed.browseKind === "hub") return s.path || null;
          return cur;
        });
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setPickedTagDraft("");
    if (!picked) {
      setPickedTags([]);
      return;
    }
    invoke<FinderTagValue[]>("get_finder_tags", { path: picked.path })
      .then(setPickedTags)
      .catch(() => setPickedTags([]));
  }, [picked]);

  const [organizeAction, setOrganizeAction] = useState<"" | "rules" | "ai">("");
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [aiTag, setAiTag] = useState<AiTagSession | null>(null);
  const aiTagStopRef = useRef(false);

  const applyOrganizeList = async () => {
    const [lib, list, tagList, folds] = await Promise.all([
      invoke<LibraryInfo>("get_library_info"),
      invoke<Asset[]>("list_assets", { limit: 2000 }),
      invoke<Tag[]>("list_tags"),
      invoke<Folder[]>("list_folders"),
    ]);
    let memberIds: string[] = [];
    try {
      memberIds = await invoke<string[]>("list_categorized_asset_ids");
    } catch (e) {
      console.warn("[inspirex]", { event: "categorized_ids_fail", err: String(e) });
    }
    let pathIds: string[] = [];
    try {
      pathIds = await invoke<string[]>("list_categorized_paths");
    } catch (e) {
      console.warn("[inspirex]", { event: "categorized_paths_fail", err: String(e) });
    }
    const linkedMedia: ExternalItem[] = [];
    try {
      let offset = 0;
      for (let page = 0; page < 30; page += 1) {
        const linked = await invoke<ExternalListing>("list_all_linked_media", {
          limit: 200,
          offset,
          includeShelved: true,
        });
        linkedMedia.push(...linked.media.filter((item) => item.kind === "image"));
        if (!linked.truncated || linked.media.length === 0) break;
        offset += linked.media.length;
      }
    } catch (e) {
      console.warn("[inspirex]", { event: "organize_linked_fail", err: String(e) });
    }
    setInfo(lib);
    setAssets(list);
    setTags(tagList);
    setCategorizedIds(new Set(memberIds));
    setCategorizedPaths(new Set(pathIds));
    setOrganizeLinked(linkedMedia);
    try {
      const marks = await invoke<PathRuleTags[]>("list_rule_path_tags");
      setPathRuleTags(Object.fromEntries(marks.map((row) => [row.path, row.tags])));
    } catch (e) {
      console.warn("[inspirex]", { event: "rule_path_tags_fail", err: String(e) });
      setPathRuleTags({});
    }
    setFolders(folds);
    const roots = folds.filter((folder) => !folder.parentId);
    try {
      const contents = await Promise.all(
        roots.map((folder) => invoke<FolderContents>("list_folder_contents", { folderId: folder.id })),
      );
      setAiSubjects(buildAiSubjects(list, contents));
    } catch (e) {
      console.warn("[inspirex]", { event: "ai_subject_index_fail", err: String(e) });
      setAiSubjects(buildAiSubjects(list, []));
    }
    setLibraryMedia([]);
    setLibraryMediaTruncated(false);
    setLibraryMediaTotal(0);
    setSelected((cur) => (cur ? list.find((asset) => asset.id === cur.id) ?? null : null));
  };

  const refreshOrganize = useCallback(async () => {
    setBusy(true);
    setOrganizeAction("rules");
    const root = info?.libraryPath ?? "";
    const stored = new Set(
      assets
        .filter((asset) => !isVideoFile(asset.filename))
        .map((asset) => (root ? assetFile(root, asset.storedPath) : asset.storedPath)),
    );
    const paths = organizeLinked
      .filter(
        (item) =>
          item.kind === "image" && !categorizedPaths.has(item.path) && !stored.has(item.path),
      )
      .map((item) => item.path);
    setStatus(paths.length > 0 ? `正在按规则归类，链接图 ${paths.length} 张…` : "正在按规则归类…");
    try {
      const result = await invoke<OrganizeResult>("organize_library", { paths });
      await applyOrganizeList();
      console.info("[inspirex]", {
        event: "organize_done",
        run_id: result.runId,
        scanned: result.scanned,
        tagged: result.tagged,
      });
      setStatus(`已归类 ${result.tagged} 张 · run_id=${result.runId}`);
    } catch (e) {
      setStatus(`归类失败: ${e}`);
    } finally {
      setOrganizeAction("");
      setBusy(false);
    }
  }, [assets, categorizedPaths, info?.libraryPath, organizeLinked]);

  const openBatchTag = () => {
    const n = libSelected.size + browseSelected.size;
    if (n === 0) {
      setStatus("请先勾选图片或视频，再批量贴标签");
      return;
    }
    setBatchTagOpen(true);
  };

  const applyBatchTags = useCallback(
    async (names: string[]) => {
      const adding = names.map((name) => name.trim()).filter(Boolean);
      const assetIds = [...libSelected];
      const paths = [...browseSelected];
      if (adding.length === 0 || assetIds.length + paths.length === 0) {
        setStatus(
          assetIds.length + paths.length === 0
            ? "请先勾选图片或视频，再批量贴标签"
            : "请选择要贴上的标签",
        );
        return;
      }
      const byName = new Map(visibleFinderTags.map((tag) => [tag.name, tag]));
      setBusy(true);
      setStatus("正在批量贴标签…");
      try {
        let assetN = 0;
        for (const id of assetIds) {
          const asset = assets.find((item) => item.id === id);
          if (!asset) continue;
          const next = mergeTagNames(asset.tags, adding);
          const changed = next.length !== asset.tags.length || next.some((name, i) => name !== asset.tags[i]);
          if (changed) {
            await invoke("set_asset_tags", { assetId: id, tags: next });
          }
          assetN += 1;
        }
        if (paths.length > 0) {
          for (const name of adding) {
            await invoke<number>("apply_finder_tag", {
              paths,
              tag: name,
              color: byName.get(name)?.color,
              remove: false,
            });
          }
        }
        setSelected((cur) => {
          if (!cur || !assetIds.includes(cur.id)) return cur;
          return { ...cur, tags: mergeTagNames(cur.tags, adding) };
        });
        console.info("[inspirex]", {
          event: "batch_tag",
          assets: assetN,
          paths: paths.length,
          tags: adding,
        });
        setStatus(`已给 ${assetN + paths.length} 个文件贴上 ${adding.join("、")}`);
        setBatchTagOpen(false);
        await applyOrganizeList();
      } catch (e) {
        setStatus(`批量标签失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [assets, browseSelected, libSelected, visibleFinderTags],
  );

  const aiTagTargets = useCallback(() => {
    const root = info?.libraryPath ?? "";
    const taken = new Set(
      assets
        .filter((asset) => !isVideoFile(asset.filename))
        .map((asset) => (root ? assetFile(root, asset.storedPath) : asset.storedPath)),
    );
    const poolAssets = assets.filter(
      (asset) => !categorizedIds.has(asset.id) && !isVideoFile(asset.filename),
    );
    const poolPaths = organizeLinked
      .filter(
        (item) =>
          item.kind === "image" && !categorizedPaths.has(item.path) && !taken.has(item.path),
      )
      .map((item) => item.path);
    const pickedAssets = libSelected.size > 0 ? [...libSelected] : [];
    const pickedPaths = [...browseSelected].filter((path) => poolPaths.includes(path));
    let assetIds = pickedAssets;
    let paths = pickedPaths;
    let scope: AiTagSession["scope"] = "picked";
    if (assetIds.length + paths.length === 0 && selected && poolAssets.some((asset) => asset.id === selected.id)) {
      assetIds = [selected.id];
    }
    if (assetIds.length + paths.length === 0) {
      assetIds = poolAssets.map((asset) => asset.id);
      paths = poolPaths;
      scope = "inbox";
    }
    const items: AiTagItem[] = [
      ...assetIds.map((id) => {
        const asset = assets.find((item) => item.id === id);
        return {
          key: `asset:${id}`,
          name: asset?.filename || id,
          kind: "入库" as const,
          assetId: id,
          preview: asset ? assetFile(root, asset.storedPath) : "",
          state: "wait" as const,
          tags: [],
          dropped: [],
        };
      }),
      ...paths.map((path) => ({
        key: `path:${path}`,
        name: organizeLinked.find((item) => item.path === path)?.name || fileBase(path),
        kind: "链接" as const,
        path,
        preview: path,
        state: "wait" as const,
        tags: [] as string[],
        dropped: [] as string[],
      })),
    ];
    return { scope, items };
  }, [
    assets,
    browseSelected,
    categorizedIds,
    categorizedPaths,
    info?.libraryPath,
    libSelected,
    organizeLinked,
    selected,
  ]);

  const toggleLibraryConceal = () => {
    const targets = concealTargets(
      [...libSelected],
      [...browseSelected],
      selected?.id ?? null,
      picked?.path ?? null,
    );
    if (!targets) {
      setStatus("请先勾选要隐藏的图片");
      return;
    }
    const action = concealAction(libraryHidden, targets.assetIds, targets.paths);
    const next =
      action === "show"
        ? showItems(libraryHidden, targets.assetIds, targets.paths)
        : hideItems(libraryHidden, targets.assetIds, targets.paths);
    saveLibraryHidden(next);
    setLibraryHidden(next);
    const count = targets.assetIds.length + targets.paths.length;
    console.info("[inspirex]", {
      event: action === "show" ? "library_unhide" : "library_hide",
      assets: targets.assetIds.length,
      paths: targets.paths.length,
    });
    setStatus(
      action === "show"
        ? `已在素材库恢复 ${count} 项`
        : `已从素材库隐藏 ${count} 项（整理里仍可见）`,
    );
  };

  const openAiTag = useCallback(() => {
    if (aiTag?.phase === "run") return;
    const { scope, items } = aiTagTargets();
    if (items.length === 0) {
      setStatus("没有可打标的图片");
      return;
    }
    aiTagStopRef.current = false;
    setAiTag({ phase: "confirm", scope, items, stopped: false });
    console.info("[inspirex]", { event: "ai_tag_confirm", scope, count: items.length });
  }, [aiTag?.phase, aiTagTargets]);

  const patchAiTag = (key: string, patch: Partial<AiTagItem>) => {
    setAiTag((current) =>
      current
        ? {
            ...current,
            items: current.items.map((item) => (item.key === key ? { ...item, ...patch } : item)),
          }
        : current,
    );
  };

  const runAiTag = useCallback(async () => {
    const current = aiTag;
    if (!current || current.phase !== "confirm") return;
    aiTagStopRef.current = false;
    setAiTag({ ...current, phase: "run", stopped: false });
    setBusy(true);
    setOrganizeAction("ai");
    const skip = readHiddenSubjectFolders();
    let stopped = false;
    for (const item of current.items) {
      if (aiTagStopRef.current) {
        stopped = true;
        break;
      }
      patchAiTag(item.key, { state: "run", error: undefined });
      try {
        const result = await invoke<OrganizeResult>("organize_subjects_ai", {
          assetIds: item.assetId ? [item.assetId] : [],
          paths: item.path ? [item.path] : [],
          skip,
          taxonomy: aiTagTaxonomy(folders, folderLayout),
        });
        const tags = result.categories ?? [];
        patchAiTag(item.key, {
          state: tags.length ? "ok" : "empty",
          tags,
        });
        console.info("[inspirex]", {
          event: "ai_tag_item",
          key: item.key,
          run_id: result.runId,
          tags,
        });
      } catch (error) {
        patchAiTag(item.key, { state: "fail", error: String(error) });
        console.warn("[inspirex]", { event: "ai_tag_item_fail", key: item.key, err: String(error) });
      }
    }
    try {
      await applyOrganizeList();
    } catch (error) {
      console.warn("[inspirex]", { event: "ai_tag_refresh_fail", err: String(error) });
    }
    setAiTag((session) => (session ? { ...session, phase: "done", stopped } : session));
    setLibSelected(new Set());
    setBrowseSelected(new Set());
    setOrganizeAction("");
    setBusy(false);
  }, [aiTag, folders, folderLayout]);

  const toggleAiTag = (key: string, tag: string) => {
    setAiTag((current) => {
      if (!current || current.phase !== "done") return current;
      return {
        ...current,
        items: current.items.map((item) => {
          if (item.key !== key) return item;
          const dropped = item.dropped ?? [];
          return {
            ...item,
            dropped: dropped.includes(tag) ? dropped.filter((name) => name !== tag) : [...dropped, tag],
          };
        }),
      };
    });
  };

  const confirmAiTag = async () => {
    const session = aiTag;
    if (!session || session.phase !== "done") return;
    const changes = session.items.filter((item) => item.state === "ok" && (item.dropped?.length ?? 0) > 0);
    if (changes.length === 0) {
      setAiTag(null);
      return;
    }
    setBusy(true);
    try {
      const folds = await invoke<Folder[]>("list_folders");
      const roots = folds.filter((folder) => !folder.parentId);
      let removed = 0;
      for (const item of changes) {
        for (const tag of item.dropped) {
          const folder = roots.find((entry) => entry.name === tag);
          if (!folder) continue;
          await invoke("remove_from_folder", {
            folderId: folder.id,
            assetIds: item.assetId ? [item.assetId] : [],
            paths: item.path ? [item.path] : [],
          });
          removed += 1;
        }
        if (item.assetId) {
          const asset = assets.find((entry) => entry.id === item.assetId);
          if (asset) {
            const next = asset.tags.filter(
              (name) =>
                !item.dropped.includes(name) &&
                !item.dropped.some((tag) => name === `整理/AI标/${tag}`),
            );
            await invoke("set_asset_tags", { assetId: item.assetId, tags: next });
          }
        }
      }
      const after = await invoke<Folder[]>("list_folders");
      const emptied = after.filter(
        (folder) =>
          !folder.parentId &&
          (folder.itemCount ?? 0) === 0 &&
          changes.some((item) => item.dropped.includes(folder.name)),
      );
      if (emptied.length > 0) {
        setFolderLayout((prev) => {
          let next = prev;
          for (const folder of emptied) next = withFolderSidebarVisible(next, folder.id, false);
          writeFolderLayout(next);
          return next;
        });
      }
      await applyOrganizeList();
      setAiTag(null);
      setStatus(removed > 0 ? `已去掉 ${removed} 个标签` : "标签已保留");
    } catch (error) {
      setStatus(`确认标签失败: ${error}`);
    } finally {
      setBusy(false);
    }
  };

  const loadOrganize = useCallback(async () => {
    setBusy(true);
    try {
      await applyOrganizeList();
    } catch (e) {
      setStatus(`整理列表失败: ${e}`);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== "organize") return;
    loadOrganize().catch((e) => setStatus(String(e)));
  }, [mode, loadOrganize]);

  useEffect(() => {
    if (viewFolderId) {
      refreshFolderView(viewFolderId).catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "library") {
      refreshLibrary().catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "subscribe") {
      refreshSources().catch((e) => setStatus(String(e)));
      refreshSubscribeResults(sourceFilterId).catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "subscribed") {
      refreshShelved().catch(() => {});
      refreshSources().catch((e) => setStatus(String(e)));
      refreshSubscribeResults(sourceFilterId).catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "collect") {
      refreshCollect().catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "collected") {
      refreshShelved().catch(() => {});
      refreshCollectedShelf().catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "cloud") {
      refreshCloud().catch((e) => {
        setCloudReady(true);
        setStatus(String(e));
      });
      return;
    }
    if (mode === "life") {
      refreshLife().catch((e) => {
        setLifeReady(true);
        setStatus(String(e));
      });
      return;
    }
    if (mode === "settings" || mode === "organize") return;
    if (mode === "created" || (mode === "generate" && generateView === "created")) {
      if (mode === "created") refreshShelved().catch(() => {});
      refreshCreatedResults().catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "generate" && generateView === "prompt") {
      refreshPromptCategories().catch((e) => setStatus(String(e)));
      refreshPromptPresets().catch((e) => setStatus(String(e)));
      return;
    }
    if (mode === "generate") {
      refreshPromptCategories().catch(() => {});
      refreshPromptPresets().catch(() => {});
      refreshGenerateResults(genFilterId).catch((e) => setStatus(String(e)));
      return;
    }
    refreshBrowse(browsePath).catch((e) => setStatus(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅随导航/筛选变化加载，避免死循环
  }, [mode, generateView, folderId, tagFilter, colorFilter, photosPerson, photosPlace, browsePath, browseKind, sourceFilterId, genFilterId, viewFolderId, refreshCollect, refreshCollectedShelf, refreshCloud, refreshLife, linkedFolderFilter]);

  useEffect(() => {
    if (mode !== "subscribe" && mode !== "subscribed") return;
    const tick = window.setInterval(() => {
      refreshSources().catch(() => {});
      refreshSubscribeResults(sourceFilterId).catch(() => {});
    }, 15000);
    return () => window.clearInterval(tick);
  }, [mode, sourceFilterId, refreshSources, refreshSubscribeResults]);

  const importPathsToLibrary = async (
    paths: string[],
    intoFolderId?: string | null,
  ) => {
    if (paths.length === 0) return;
    setBusy(true);
    setStatus(`入库中 ${paths.length} 项…`);
    try {
      const result = await invoke<ImportResult>("import_files", {
        paths,
        folderId:
          intoFolderId !== undefined
            ? intoFolderId
            : mode === "library"
              ? folderId
              : null,
      });
      setStatus(
        `入库完成 run_id=${result.runId} · 成功 ${result.imported} · 跳过 ${result.skipped}` +
          (result.errors.length ? ` · 错误 ${result.errors.length}` : ""),
      );
      setBrowseSelected(new Set());
      if (mode === "library" || intoFolderId) await refreshLibrary();
      else {
        const lib = await invoke<LibraryInfo>("get_library_info");
        setInfo(lib);
      }
    } catch (e) {
      setStatus(`入库失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const bindIndexFromPath = async (kind: "local" | "volumes", rawPath: string) => {
    const path = rawPath.trim();
    if (!path) {
      setStatus("请填写要绑定的文件夹绝对路径");
      return;
    }
    setBusy(true);
    try {
      const roots = await invoke<PinnedFolder[]>("add_index_root", { kind, path });
      if (kind === "local") setLocalRoots(roots);
      else setVolumeRoots(roots);
      setPathAsk(null);
      setMode("browse");
      setBrowseKind(kind);
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setTagFilter(null);
      const virtual = virtualRootOf(kind);
      if (kind === "local") setLocalRoot(virtual);
      else setVolumesRoot(virtual);
      setBrowsePath(virtual);
      const name = folderNameFromPath(path);
      console.info("[inspirex]", { event: "index_root_add", kind, path, count: roots.length });
      setStatus(`已绑定${kind === "local" ? "本地库" : "外置卷"}索引「${name}」· 共 ${roots.length} 个（不复制原文件）`);
      await refreshBrowse(virtual);
    } catch (e) {
      setStatus(`绑定索引失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const unbindIndex = async (kind: "local" | "volumes", path: string, name: string) => {
    try {
      const roots = await invoke<PinnedFolder[]>("remove_index_root", { kind, path });
      if (kind === "local") setLocalRoots(roots);
      else setVolumeRoots(roots);
      const virtual = virtualRootOf(kind);
      if (browsePath === path || browsePath?.startsWith(`${path.replace(/\/$/, "")}/`)) {
        setBrowsePath(virtual);
      }
      console.info("[inspirex]", { event: "index_root_remove", kind, path, count: roots.length });
      setStatus(`已解除索引「${name}」（原文件未删）`);
      if (browseKind === kind) {
        await refreshBrowse(virtual);
      }
    } catch (e) {
      setStatus(`解除索引失败: ${e}`);
    }
  };

  const addDisplayFolderFromPath = async (rawPath: string) => {
    const path = rawPath.trim();
    if (!path) {
      setStatus("请填写文件夹绝对路径");
      return;
    }
    const name = folderNameFromPath(path);
    console.info("[inspirex]", { event: "add_folder", mode, browseKind, path });

    if (mode === "browse" && (browseKind === "local" || browseKind === "volumes")) {
      await bindIndexFromPath(browseKind, path);
      return;
    }

    if (mode === "browse") {
      setPinnedFolders((prev) => {
        if (prev.some((p) => p.path === path)) return prev;
        const next = [...prev, { name, path }];
        savePinnedFolders(next);
        return next;
      });
      const vol = volumesRoot.replace(/\/$/, "");
      const hub = hubRoot.replace(/\/$/, "");
      if (path === vol || path.startsWith(`${vol}/`)) {
        setBrowseKind("volumes");
      } else if (hub && (path === hub || path.startsWith(`${hub}/`))) {
        setBrowseKind("hub");
      } else {
        setBrowseKind("local");
      }
      setTagFilter(null);
      setBrowsePath(path);
      setPathAsk(null);
      setStatus(`已追加常用「${name}」（只展示，不复制）`);
      return;
    }

    const folder = await invoke<Folder>("create_folder", {
      name,
      parentId: folderId,
    });
    setMode("library");
    setFolderId(folder.id);
    setTagFilter(null);
    setColorFilter(null);
    setPathAsk(null);
    setStatus(`正在导入文件夹「${name}」…`);
    await importPathsToLibrary([path], folder.id);
  };

  const bindHubFromPath = async (rawPath: string) => {
    const path = rawPath.trim();
    if (!path) {
      setStatus("请填写云同步文件夹的绝对路径");
      return;
    }
    setBusy(true);
    try {
      const bound = await invoke<string>("set_hub_folder", { path });
      setHubRoot(bound);
      setPathAsk(null);
      setMode("browse");
      setBrowseKind("hub");
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setTagFilter(null);
      setBrowsePath(bound);
      console.info("[inspirex]", { event: "hub_bind", path: bound });
      setStatus(`已绑定中转站 · ${bound}（同步由云盘完成）`);
      await refreshBrowse(bound);
    } catch (e) {
      setStatus(`绑定中转站失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const copyIntoHubFromPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    setBusy(true);
    setStatus(`正在存入中转站 ${paths.length} 项…`);
    try {
      const dest = browseKind === "hub" ? browsePath ?? hubRoot : hubRoot;
      const result = await invoke<HubCopyResult>("copy_to_hub", {
        paths,
        destDir: dest || null,
      });
      console.info("[inspirex]", {
        event: "hub_copy",
        copied: result.copied,
        skipped: result.skipped,
        dest: result.dest,
      });
      setStatus(
        `已存入中转站 ${result.copied} 张` +
          (result.skipped ? ` · 跳过 ${result.skipped}` : "") +
          (result.errors.length ? ` · 错误 ${result.errors.length}` : "") +
          "（云盘会同步到其他设备）",
      );
      if (browseKind === "hub") {
        await refreshBrowse(browsePath ?? result.dest);
      }
    } catch (e) {
      setStatus(`存入中转站失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onBindHub = () => {
    console.info("[inspirex]", { event: "folder_picker_open", purpose: "hub", kind: "local" });
    setFolderPicker({ purpose: "hub", kind: "local" });
    setStatus("在弹窗里选择 iCloud / Dropbox 等已同步文件夹");
  };

  const onCopyIntoHub = async () => {
    if (!hubBound) {
      setStatus("请先绑定云同步文件夹");
      await onBindHub();
      return;
    }
    try {
      const pickedFiles = await pickFiles([
        "png", "jpg", "jpeg", "webp", "gif", "mp4", "mov", "m4v", "webm", "mkv",
      ]);
      if (!pickedFiles.ok) {
        if (pickedFiles.reason === "need-path") {
          setPathAsk("hub-files");
          setPathDraft("");
          setStatus("请粘贴要存入中转站的文件绝对路径");
        }
        return;
      }
      await copyIntoHubFromPaths(pickedFiles.paths);
    } catch (e) {
      setStatus(`存入中转站失败: ${e}`);
    }
  };

  const onHubDrop = async (e: ReactDragEvent) => {
    if (browseKind !== "hub" || !hubBound) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    const paths = files
      .map((f) => (f as File & { path?: string }).path)
      .filter((p): p is string => Boolean(p));
    if (paths.length === 0) {
      setStatus("拖入失败：拿不到文件路径，请改用「存入」");
      return;
    }
    await copyIntoHubFromPaths(paths);
  };

  const onAddDisplayFolder = () => {
    if (mode === "library") {
      void openSourceEditor();
      return;
    }
    const kind: FolderPickerKind =
      mode === "browse" && browseKind === "volumes" ? "volumes" : "local";
    console.info("[inspirex]", {
      event: "folder_picker_open",
      purpose: "index",
      kind,
      mode,
      browseKind,
    });
    setFolderPicker({ purpose: "index", kind });
    setStatus(
      kind === "volumes" ? "在弹窗里选择外置卷上的文件夹" : "在弹窗里选择要绑定的文件夹",
    );
  };

  const buildSourceDraft = (primaryPath: string): SourceFolderDraft[] => {
    const rows: SourceFolderDraft[] = [
      ...localRoots.map((r) => ({
        name: r.name,
        path: r.path,
        kind: "local" as SourceFolderKind,
        primary: false,
      })),
      ...volumeRoots.map((r) => ({
        name: r.name,
        path: r.path,
        kind: "volumes" as SourceFolderKind,
        primary: false,
      })),
    ];
    if (hubRoot) {
      rows.push({
        name: folderNameFromPath(hubRoot),
        path: hubRoot,
        kind: "hub",
        primary: false,
      });
    }
    const marked = rows.map((r) => ({
      ...r,
      primary: primaryPath !== "" && sameFolderPath(r.path, primaryPath),
    }));
    marked.sort((a, b) => Number(b.primary) - Number(a.primary));
    if (marked.length > 0 && !marked.some((r) => r.primary)) {
      marked[0] = { ...marked[0], primary: true };
    }
    return marked;
  };

  const openSourceEditor = async () => {
    let primaryPath = "";
    try {
      primaryPath = await invoke<string>("get_primary_source");
    } catch (e) {
      console.warn("[inspirex]", { event: "primary_source_read_fail", err: String(e) });
    }
    const rows = buildSourceDraft(primaryPath);
    console.info("[inspirex]", {
      event: "source_folders_open",
      count: rows.length,
      primary: primaryPath,
    });
    setSourceEditor(rows);
    setStatus("");
  };

  const loadClassifyFolders = useCallback(async () => {
    const listed = await invoke<{ name: string; path: string }[]>("list_classify_folders");
    const rows: SourceFolderDraft[] = listed.map((row) => ({
      name: row.name,
      path: row.path,
      kind: "classify",
      primary: false,
    }));
    setClassifyFolders(rows);
    console.info("[inspirex]", {
      event: "classify_folders",
      root: rows[0]?.path.replace(/\/[^/]+$/, "") ?? "",
      folders: rows.map((row) => row.path),
    });
    return rows;
  }, []);

  const filterRowsFrom = (classify: SourceFolderDraft[]) => {
    const linked = buildSourceDraft("").filter(
      (row) => !classify.some((item) => sameFolderPath(item.path, row.path)),
    );
    return [...classify, ...linked];
  };

  const openLinkedFolderFilter = () => {
    const open = (classify: SourceFolderDraft[]) => {
      const rows = filterRowsFrom(classify);
      const defaults = classify.map((row) => row.path);
      const current = linkedFolderFilter ?? (defaults.length > 0 ? defaults : rows.map((row) => row.path));
      console.info("[inspirex]", {
        event: "library_folder_filter_open",
        folders: rows.length,
        selected: current.length,
        classify: defaults,
      });
      setFolderFilterRows(rows);
      setFolderFilterDraft(current);
    };
    if (classifyFolders.length > 0) {
      open(classifyFolders);
      return;
    }
    loadClassifyFolders()
      .then(open)
      .catch((err) => setStatus(String(err)));
  };

  const applyLinkedFolderFilter = () => {
    const rows = folderFilterRows.length > 0 ? folderFilterRows : filterRowsFrom(classifyFolders);
    const picked = (folderFilterDraft ?? []).filter((p) =>
      rows.some((r) => sameFolderPath(r.path, p)),
    );
    if (picked.length === 0) {
      setStatus("请至少勾选一个文件夹");
      return;
    }
    const narrowed = picked.length < rows.length;
    setLinkedFolderFilter(narrowed ? picked : null);
    setFolderFilterDraft(null);
    console.info("[inspirex]", {
      event: "library_folder_filter",
      selected: picked.length,
      folders: rows.length,
      narrowed,
    });
  };

  const clearLinkedFolderFilter = () => {
    setLinkedFolderFilter(null);
    setFolderFilterDraft(null);
    console.info("[inspirex]", { event: "library_folder_filter_clear" });
  };

  const appendSourceFolder = (rawPath: string) => {
    const path = rawPath.trim();
    if (!path || path.replace(/\/+$/, "") === "/Volumes") {
      setStatus("请选择具体文件夹，不要选整个外置卷根目录");
      return;
    }
    if (sourceEditor?.some((r) => sameFolderPath(r.path, path))) {
      setStatus("这个文件夹已经在列表里");
      return;
    }
    const kind = indexKindForPath(path);
    const row: SourceFolderDraft = {
      name: folderNameFromPath(path),
      path,
      kind,
      primary: (sourceEditor?.length ?? 0) === 0,
    };
    console.info("[inspirex]", { event: "source_folder_draft_add", kind, path });
    setSourceEditor((prev) => (prev ? [...prev, row] : prev));
    setStatus("");
  };

  const saveSourceEditor = async () => {
    if (!sourceEditor) return;
    const draft = sourceEditor;
    setBusy(true);
    try {
      for (const r of localRoots) {
        if (!draft.some((d) => d.kind === "local" && sameFolderPath(d.path, r.path))) {
          await invoke<PinnedFolder[]>("remove_index_root", { kind: "local", path: r.path });
        }
      }
      for (const r of volumeRoots) {
        if (!draft.some((d) => d.kind === "volumes" && sameFolderPath(d.path, r.path))) {
          await invoke<PinnedFolder[]>("remove_index_root", { kind: "volumes", path: r.path });
        }
      }
      if (hubRoot && !draft.some((d) => d.kind === "hub" && sameFolderPath(d.path, hubRoot))) {
        await invoke("clear_hub_folder");
      }
      for (const d of draft) {
        if (d.kind === "hub") continue;
        const existing = d.kind === "local" ? localRoots : volumeRoots;
        if (!existing.some((r) => sameFolderPath(r.path, d.path))) {
          await invoke<PinnedFolder[]>("add_index_root", { kind: d.kind, path: d.path });
        }
      }
      const primary = draft.find((d) => d.primary);
      await invoke<string>("set_primary_source", { path: primary?.path ?? "" });
      const [locals, vols] = await Promise.all([
        invoke<PinnedFolder[]>("list_index_roots", { kind: "local" }),
        invoke<PinnedFolder[]>("list_index_roots", { kind: "volumes" }),
        loadHubStatus(),
      ]);
      setLocalRoots(locals);
      setVolumeRoots(vols);
      console.info("[inspirex]", {
        event: "source_folders_save",
        count: draft.length,
        primary: primary?.path ?? "",
      });
      setSourceEditor(null);
      setStatus(`源文件夹已更新 · ${draft.length} 个（只索引，不复制）`);
      if (mode === "library") await refreshLibrary();
    } catch (e) {
      setStatus(`保存源文件夹失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onPickFolder = async (path: string) => {
    const purpose = folderPicker?.purpose;
    setFolderPicker(null);
    if (purpose === "prompt-image") {
      bindPromptImage(path);
      return;
    }
    if (purpose === "vprompt") {
      bindVpromptRoot(path).catch((e) => setStatus(`绑定片库失败: ${e}`));
      return;
    }
    try {
      if (purpose === "hub") {
        await bindHubFromPath(path);
        return;
      }
      if (purpose === "source-add") {
        appendSourceFolder(path);
        return;
      }
      await addDisplayFolderFromPath(path);
    } catch (e) {
      setStatus(purpose === "hub" ? `绑定中转站失败: ${e}` : `追加文件夹失败: ${e}`);
    }
  };

  const folderPickerCopy = folderPicker
    ? folderPicker.purpose === "prompt-image"
      ? { title: "选择参考图", confirmLabel: "选择" }
      : folderPicker.purpose === "vprompt"
      ? { title: "选择 VPromptStore 根目录", confirmLabel: "绑定" }
      : folderPicker.purpose === "hub"
      ? { title: "选择中转站文件夹", confirmLabel: "绑定" }
      : folderPicker.purpose === "source-add"
        ? { title: "添加文件夹", confirmLabel: "添加" }
      : mode === "library"
        ? { title: "选择要导入的文件夹", confirmLabel: "导入" }
        : folderPicker.kind === "volumes"
          ? { title: "选择外置卷文件夹", confirmLabel: "绑定" }
          : { title: "选择本地文件夹", confirmLabel: "绑定" }
    : null;

  const onConfirmPathAsk = async () => {
    try {
      if (pathAsk === "hub-files") {
        const paths = splitPathList(pathDraft);
        if (paths.length === 0) {
          setStatus("请填写至少一个文件路径");
          return;
        }
        setPathAsk(null);
        await copyIntoHubFromPaths(paths);
        return;
      }
      if (pathAsk === "files") {
        const paths = splitPathList(pathDraft);
        if (paths.length === 0) {
          setStatus("请填写至少一个文件路径");
          return;
        }
        setPathAsk(null);
        setBusy(true);
        await importPathsToLibrary(paths);
        return;
      }
      if (pathAsk === "prompt-image") {
        const paths = splitPathList(pathDraft);
        if (paths.length === 0) {
          setStatus("请填写图片绝对路径");
          return;
        }
        setPathAsk(null);
        setPromptImagePath(paths[0]);
        console.info("[inspirex]", { event: "prompt_image_bind", via: "path" });
        setStatus(`已关联图片 ${fileBaseName(paths[0])}`);
      }
    } catch (e) {
      setStatus(pathAsk === "hub-files" ? `存入中转站失败: ${e}` : `导入失败: ${e}`);
    }
  };

  const onSearch = async () => {
    if (mode === "life") {
      const q = query.trim().toLowerCase();
      setLifeQuery(q);
      const n = lifeItems.filter((item) => !q || item.name.toLowerCase().includes(q)).length;
      setStatus(q ? `LIFE 筛选「${query.trim()}」· ${n} 张` : `LIFE · ${lifeItems.length} 张`);
      return;
    }
    if (mode === "cloud") {
      const q = query.trim().toLowerCase();
      setCloudQuery(q);
      const n = cloudItems.filter((item) => !q || item.name.toLowerCase().includes(q)).length;
      setStatus(q ? `云盘筛选「${query.trim()}」· ${n} 项` : `云盘 · ${cloudItems.length} 项`);
      return;
    }
    if (mode === "browse") {
      const q = query.trim().toLowerCase();
      if (!q) {
        await refreshBrowse(browsePath);
        return;
      }
      if (!listing) return;
      const media = listing.media.filter((m) => m.name.toLowerCase().includes(q));
      const foldersFiltered = listing.folders.filter(
        (f) => !sidebarHidden.has(f.path) && f.name.toLowerCase().includes(q),
      );
      setListing({ ...listing, media, folders: foldersFiltered, totalMedia: media.length });
      setStatus(`当前目录筛选「${query}」· ${media.length} 媒体`);
      return;
    }
    if (mode === "generate" && generateView === "prompt") {
      const q = query.trim();
      setStatus(
        q
          ? `搜索「${q}」· ${visiblePromptPresets.length} 条提示词`
          : `常用 prompt · ${visiblePromptPresets.length} 条`,
      );
      return;
    }
    setBusy(true);
    setColorFilter(null);
    setTagFilter(null);
    try {
      if (!query.trim()) {
        if (mode === "organize") {
          await applyOrganizeList();
          setStatus("已显示全部入库图片");
          return;
        }
        if (mode === "collect") {
          await refreshCollect();
          return;
        }
        if (mode === "collected") {
          await refreshCollectedShelf();
          return;
        }
        if (mode === "subscribe" || inSubscribed) {
          await refreshSubscribeResults(sourceFilterId);
          return;
        }
        if (mode === "generate" || inCreated) {
          if (inCreated || generateView === "created") await refreshCreatedResults();
          else await refreshGenerateResults(genFilterId);
          return;
        }
      }
      const list = await invoke<Asset[]>("search_assets", {
        query: {
          text: query || null,
          folderId: inCreated || inSubscribed || inCollected || mode !== "library" ? null : folderId,
          useClip,
          limit: 100,
        },
      });
      const shown = inCreated || (mode === "generate" && generateView !== "prompt")
        ? list.filter((a) => a.sourceKind === "ai" && (generateView === "created" || inCreated || !genFilterId || a.sourceRef === genFilterId))
        : mode === "subscribe" || inSubscribed
          ? list.filter(
              (a) =>
                (a.sourceKind === "web" || a.sourceKind === "plugin") &&
                (!sourceFilterId || a.sourceRef === sourceFilterId),
            )
          : mode === "collect" || inCollected
            ? list.filter((a) => {
                if (a.sourceKind !== "collect") return false;
                if (inCollected || !collectSource) return true;
                return Boolean(a.sourceRef && collectSourceIds?.has(a.sourceRef));
              })
          : list;
      if (inCreated || inSubscribed || inCollected) {
        setLibraryMedia([]);
        setLibraryMediaTruncated(false);
        setLibraryMediaTotal(0);
      }
      setAssets(shown);
      const counted =
        appModule(mode) === "library" ? omitHiddenAssets(shown, libraryHidden).length : shown.length;
      setStatus(
        query
          ? `搜索「${query}」· ${useClip ? "CLIP" : "FTS"} · ${counted} 条`
          : `全部 · ${counted} 条`,
      );
    } catch (e) {
      setStatus(`搜索失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onColorSearch = async (hex: string) => {
    setMode("library");
    setTagFilter(null);
    setFolderId(null);
    setColorFilter(hex);
    setQuery("");
    setBusy(true);
    try {
      const list = await invoke<Asset[]>("search_assets", {
        query: { colorHex: hex, useClip: false, limit: 200 },
      });
      setAssets(list);
      setStatus(`颜色相近「${hex}」· ${omitHiddenAssets(list, libraryHidden).length} 条`);
    } catch (e) {
      setStatus(`颜色搜索失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onCreateFolder = async () => {
    const name = window.prompt(
      "分类名称\n将记在灵犀项目中，不会在外置卷或本地库新建目录",
    )?.trim();
    if (!name) return;
    try {
      const folder = await invoke<Folder>("create_folder", { name });
      writeHiddenSubjectFolders(
        readHiddenSubjectFolders().filter((n) => n !== folder.name),
      );
      await pullSubjectFolders();
      setStatus(`已在灵犀创建「${folder.name}」（未改动来源目录）。勾选图片后点旁 + 放入`);
    } catch (e) {
      setStatus(`创建分类失败: ${e}`);
    }
  };

  const hideLibraryFolder = (f: Folder, e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setFolderLayout((prev) => {
      const next = withFolderSidebarVisible(prev, f.id, false);
      writeFolderLayout(next);
      return next;
    });
    if (folderId === f.id) setFolderId(null);
    if (viewFolderId === f.id) {
      setViewFolderId(null);
      setFolderAssets([]);
      setFolderMedia([]);
    }
    console.info("[inspirex]", { event: "folder_hide", folder_id: f.id, name: f.name });
    setStatus(`已从侧栏隐藏「${f.name}」（分类仍在，来源文件未动）`);
  };

  const restoreHiddenLibraryFolders = () => {
    const hidden = folders.filter((folder) => folderLayout[folder.id]?.showInLibrary === false);
    if (hidden.length === 0) return;
    setFolderLayout((prev) => {
      let next = prev;
      for (const folder of hidden) next = withFolderSidebarVisible(next, folder.id, true);
      writeFolderLayout(next);
      return next;
    });
    console.info("[inspirex]", {
      event: "folder_unhide",
      count: hidden.length,
    });
    setStatus(`已恢复 ${hidden.length} 个隐藏分类`);
  };

  const openVirtualFolder = (id: string) => {
    if (mode === "generate") {
      console.info("[inspirex]", { event: "module_switch", module: "library", via: "folder" });
      setStatus("");
    }
    setMode("library");
    setViewFolderId(id);
    setTagFilter(null);
    setColorFilter(null);
    setPicked(null);
    setSelected(null);
  };

  const applyToFolder = async (f: Folder) => {
    const paths =
      browseSelected.size > 0
        ? [...browseSelected]
        : mode === "browse" && picked && !viewFolderId
          ? [picked.path]
          : [];
    const assetIds =
      libSelected.size > 0 ? [...libSelected] : selected ? [selected.id] : [];
    if (paths.length === 0 && assetIds.length === 0) {
      setStatus("请先勾选图片，再点分类旁 +（虚拟放入，不复制文件）");
      return;
    }
    try {
      const n = await invoke<number>("add_to_folder", {
        folderId: f.id,
        paths: paths.length ? paths : undefined,
        assetIds: assetIds.length ? assetIds : undefined,
      });
      await refreshFolders();
      if (viewFolderId === f.id) await refreshFolderView(f.id);
      setBrowseSelected(new Set());
      setLibSelected(new Set());
      setStatus(
        n > 0
          ? `已虚拟放入「${f.name}」· ${n} 项（不复制文件）`
          : `「${f.name}」里已有这些项`,
      );
    } catch (e) {
      setStatus(`放入分类失败: ${e}`);
    }
  };

  const removeFromFolder = async (opts: { assetId?: string; path?: string }) => {
    if (!viewFolderId) return;
    try {
      await invoke("remove_from_folder", {
        folderId: viewFolderId,
        assetIds: opts.assetId ? [opts.assetId] : undefined,
        paths: opts.path ? [opts.path] : undefined,
      });
      await refreshFolderView(viewFolderId);
      await refreshFolders();
      setStatus("已从分类移出（原文件未删）");
    } catch (e) {
      setStatus(`移出失败: ${e}`);
    }
  };

  const toggleLibSelect = (id: string) => {
    libAnchorRef.current = id;
    setLibSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectOrganizeRange = (toId: string, ids: string[]) => {
    const anchor = libAnchorRef.current ?? toId;
    const i1 = ids.indexOf(anchor);
    const i2 = ids.indexOf(toId);
    const slice =
      i1 < 0 || i2 < 0 ? [toId] : ids.slice(Math.min(i1, i2), Math.max(i1, i2) + 1);
    setLibSelected(
      new Set(slice.filter((id) => !id.startsWith("path:")).map((id) => id.replace(/^asset:/, ""))),
    );
    setBrowseSelected(
      new Set(slice.filter((id) => id.startsWith("path:")).map((id) => id.slice("path:".length))),
    );
    libAnchorRef.current = toId;
  };

  const openAssetDetail = (a: Asset) => {
    setPickedGen(null);
    setPicked(null);
    setSelected(a);
    setTagDraft(a.tags.join(", "));
    setNotesDraft(a.notes || "");
    setSourceDraft(a.sourceUrl || "");
  };

  const openGenDetail = (path: string, jobId: string) => {
    setSelected(null);
    setPicked(null);
    setPickedGen({ path, jobId });
    console.info("[inspirex]", {
      event: "gen_preview",
      job_id: jobId,
      file: fileBaseName(path),
    });
  };

  const onSaveTags = async () => {
    if (!selected) return;
    const nextTags = tagDraft
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const fresh = catalogTagsToCreate(
      tags.map((t) => t.name),
      nextTags,
    );
    const created: string[] = [];
    try {
      if (fresh.length > 0) {
        const used = new Set(tags.map((t) => t.color).filter(Boolean));
        const added: FinderTag[] = [];
        for (const name of fresh) {
          const pal = FINDER_PALETTE.find((p) => !used.has(p.hex)) ?? FINDER_PALETTE[6];
          used.add(pal.hex);
          try {
            await invoke("create_tag", { name, color: pal.hex });
            added.push({ name, color: pal.color, hex: pal.hex });
            created.push(name);
          } catch (error) {
            console.warn("[inspirex]", { event: "tag_create_fail", name, err: String(error) });
          }
        }
        if (added.length > 0) {
          setCustomFinderTags((prev) => {
            const list = [...prev];
            for (const tag of added) {
              if (!list.some((item) => item.name === tag.name)) list.push(tag);
            }
            saveFinderCustom(list);
            return list;
          });
        }
      }
      await invoke("set_asset_tags", { assetId: selected.id, tags: nextTags });
      setSelected({ ...selected, tags: nextTags });
      setTagDraft(nextTags.join(", "));
      if (fresh.length > 0) {
        setTags(await invoke<Tag[]>("list_tags"));
      }
      if (inCreated) await refreshCreatedResults();
      else if (inSubscribed) await refreshSubscribeResults(sourceFilterId);
      else if (inCollected) await refreshCollectedShelf();
      else await refreshLibrary();
      const createdNote = fresh.length ? `，并新建「${fresh.join("、")}」` : "";
      console.info("[inspirex]", {
        event: "asset_tags_save",
        asset_id: selected.id,
        tags: nextTags,
        created,
      });
      setStatus(`已更新标签: ${nextTags.join(", ") || "(空)"}${createdNote}`);
    } catch (error) {
      setStatus(`保存标签失败: ${error}`);
    }
  };

  const onSaveMeta = async () => {
    if (!selected) return;
    await invoke("update_asset_meta", {
      meta: {
        assetId: selected.id,
        sourceUrl: sourceDraft.trim(),
        notes: notesDraft.trim(),
      },
    });
    setSelected({
      ...selected,
      sourceUrl: sourceDraft.trim(),
      notes: notesDraft.trim(),
    });
    if (inCreated) await refreshCreatedResults();
    else if (inSubscribed) await refreshSubscribeResults(sourceFilterId);
    else if (inCollected) await refreshCollectedShelf();
    else await refreshLibrary();
    setStatus("已保存出处 / 笔记");
  };

  const onMoveFolder = async (nextFolderId: string | null) => {
    if (!selected) return;
    await invoke("update_asset_meta", {
      meta: {
        assetId: selected.id,
        folderId: nextFolderId,
      },
    });
    setSelected({ ...selected, folderId: nextFolderId });
    if (inCreated) await refreshCreatedResults();
    else if (inSubscribed) await refreshSubscribeResults(sourceFilterId);
    else if (inCollected) await refreshCollectedShelf();
    else await refreshLibrary();
    setStatus(nextFolderId ? "已移入分类" : "已移出分类");
  };

  const onDeleteAsset = useCallback(async () => {
    if (!selected) return;
    const ok = window.confirm(
      `删除素材「${selected.filename}」？\n将删除库记录与本地副本（原导入源文件不受影响）。`,
    );
    if (!ok) return;
    try {
      const result = await invoke<{ deleted: boolean; filesRemoved: number }>("delete_asset_cmd", {
        assetId: selected.id,
        deleteFiles: true,
      });
      setSelected(null);
      if (inCreated) await refreshCreatedResults();
      else if (mode === "subscribed") await refreshSubscribeResults(sourceFilterId);
      else if (mode === "collected") await refreshCollectedShelf();
      else await refreshLibrary();
      setStatus(
        result.deleted
          ? `已删除 · 清理文件 ${result.filesRemoved}`
          : "素材不存在或已删除",
      );
    } catch (e) {
      setStatus(`删除失败: ${e}`);
    }
  }, [selected, refreshLibrary, refreshCreatedResults, refreshSubscribeResults, refreshCollectedShelf, sourceFilterId, mode]);

  const onDragAsset = async (asset: Asset, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!libraryRoot) return;
    if (!hasTauriIpc()) {
      setStatus("拖出需要灵犀窗口");
      return;
    }
    try {
      const abs = await invoke<string>("get_asset_abs_path", { assetId: asset.id });
      const icon = asset.thumbPath
        ? absInLibrary(libraryRoot, asset.thumbPath)
        : abs;
      setStatus(`拖出中: ${asset.filename}`);
      await startDrag(
        { item: [abs], icon, mode: "copy" },
        (payload) => {
          setStatus(
            payload.result === "Dropped"
              ? `已拖出: ${asset.filename}`
              : `拖出取消: ${asset.filename}`,
          );
        },
      );
    } catch (err) {
      setStatus(`拖出失败: ${err}`);
    }
  };

  const onRevealAsset = async () => {
    if (!selected || !libraryRoot) return;
    try {
      const abs = await invoke<string>("get_asset_abs_path", { assetId: selected.id });
      if (!hasTauriIpc()) {
        setStatus("在 Finder 显示需要灵犀窗口");
        return;
      }
      await revealItemInDir(abs);
      setStatus(`已在 Finder 显示: ${selected.filename}`);
    } catch (e) {
      setStatus(`显示失败: ${e}`);
    }
  };

  const onRevealGen = async (path: string) => {
    try {
      if (!hasTauriIpc()) {
        setStatus("在 Finder 显示需要灵犀窗口");
        return;
      }
      await revealItemInDir(path);
      setStatus(`已在 Finder 显示: ${fileBaseName(path)}`);
    } catch (e) {
      setStatus(`显示失败: ${e}`);
    }
  };

  const onCreateSource = async () => {
    const url = sourceUrl.trim();
    if (!url) {
      setStatus("请填写 RSS、网页地址、Pinterest 看板或图片 URL 列表");
      return;
    }
    const pinterest = isPinterestUrl(url);
    const kind = pinterest ? "plugin_watch" : sourceKind;
    const intervalMin = pinterest
      ? sourceInterval >= 360
        ? 15
        : Math.max(sourceInterval, 5)
      : sourceInterval;
    setBusy(true);
    try {
      const src = await invoke<Source>("create_source", {
        req: {
          name: sourceName.trim() || url,
          kind,
          url,
          intervalMin,
          folderId,
        },
      });
      setSourceName("");
      setSourceUrl("");
      setSourceFilterId(src.id);
      await refreshSources();
      if (src.kind === "plugin_watch") {
        setStatus(
          `已添加盯梢「${src.name}」。请加载 Chrome 插件并登录 Pinterest，插件会自动打开看板、按间隔入库新图。`,
        );
        return;
      }
      setStatus(`已添加订阅「${src.name}」，正在拉取…`);
      const result = await invoke<ImportResult>("pull_source", { sourceId: src.id });
      await refreshSubscribeResults(src.id);
      setStatus(
        `订阅拉取完成 run_id=${result.runId} · 成功 ${result.imported} · 跳过 ${result.skipped}` +
          (result.errors.length ? ` · 错误 ${result.errors.length}` : ""),
      );
    } catch (e) {
      setStatus(`添加订阅失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onPullSource = async (id: string) => {
    setBusy(true);
    try {
      const result = await invoke<ImportResult>("pull_source", { sourceId: id });
      setSourceFilterId(id);
      await refreshSources();
      await refreshSubscribeResults(id);
      setStatus(
        `拉取完成 run_id=${result.runId} · 成功 ${result.imported} · 跳过 ${result.skipped}` +
          (result.errors.length ? ` · 错误 ${result.errors.length}` : ""),
      );
    } catch (e) {
      setStatus(`拉取失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onDeleteSource = async (src: Source) => {
    if (!window.confirm(`删除订阅「${src.name}」？已入库素材保留。`)) return;
    await invoke("delete_source", { sourceId: src.id });
    if (sourceFilterId === src.id) setSourceFilterId(null);
    await refreshSources();
    await refreshSubscribeResults(sourceFilterId === src.id ? null : sourceFilterId);
    setStatus(`已删除订阅「${src.name}」`);
  };

  const onToggleSource = async (src: Source) => {
    await invoke("set_source_enabled", { sourceId: src.id, enabled: !src.enabled });
    await refreshSources();
  };
  const selectSubscribeSource = (id: string | null) => {
    setSourceFormOpen(false);
    setSourceFilterId(id);
    setSelected(null);
    setPicked(null);
  };
  const subscribeSourceById = (id: string) => sources.find((source) => source.id === id);

  const onGenerate = async () => {
    const prompt = genPrompt.trim();
    if (!prompt) {
      setStatus("请填写生图描述");
      return;
    }
    setBusy(true);
    setStatus(`生成中 n=${genN}…`);
    try {
      const job = await invoke<GenJob>("generate_images", {
        req: {
          prompt,
          n: genN,
          size: genSize,
          folderId,
        },
      });
      setGenFilterId(job.id);
      setGenerateView("generate");
      await refreshGenerateResults(job.id);
      setStatus(
        `已生成 job=${job.id} · ${job.provider} · ${job.outputPaths?.length ?? 0} 张，尚未入库` +
          (job.error ? ` · ${job.error}` : ""),
      );
    } catch (e) {
      await refreshGenerateResults(genFilterId);
      setStatus(`生成失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const applyPromptPreset = (preset: PromptPreset) => {
    setGenPrompt(preset.body);
    setAppliedPromptId(preset.id);
    setGenerateView("generate");
    setPickedGen(null);
    console.info("[inspirex]", { event: "prompt_preset_use", id: preset.id });
    setStatus(`已填入「${preset.name}」，可生成`);
  };

  const resetPromptForm = () => {
    setEditingPromptId(null);
    setPromptName("");
    setPromptBody("");
    setPromptImagePath(null);
    setPromptFormCategoryId(promptCategoryId);
    setPromptFormOpen(false);
  };

  const openAddPromptForm = () => {
    setEditingPromptId(null);
    setPromptName("");
    setPromptBody("");
    setPromptImagePath(null);
    setPromptFormCategoryId(promptCategoryId);
    setPromptFormOpen(true);
    console.info("[inspirex]", { event: "prompt_form_open", mode: "create" });
  };

  const bindPromptImage = (path: string) => {
    setPromptImagePath(path);
    console.info("[inspirex]", { event: "prompt_image_bind", path });
    setStatus(`已关联图片 ${fileBaseName(path)}`);
  };

  const onPickPromptImage = async () => {
    try {
      const pickedFiles = await pickFiles(["png", "jpg", "jpeg", "webp", "gif"]);
      if (pickedFiles.ok) {
        if (pickedFiles.paths[0]) bindPromptImage(pickedFiles.paths[0]);
        return;
      }
      if (pickedFiles.reason === "cancel") return;
      console.info("[inspirex]", {
        event: "folder_picker_open",
        purpose: "prompt-image",
        kind: "local",
      });
      setFolderPicker({ purpose: "prompt-image", kind: "local" });
      setStatus("在弹窗里选择参考图");
    } catch (e) {
      setStatus(`选择图片失败: ${e}`);
    }
  };

  const onMinePromptFromImage = async () => {
    if (!promptImagePath) {
      setStatus("请先选择参考图");
      return;
    }
    setBusy(true);
    setStatus("正在根据参考图挖掘提示词…");
    console.info("[inspirex]", { event: "prompt_mine_start", path: promptImagePath });
    try {
      const mined = await invoke<MinedPrompt>("mine_prompt_from_image", {
        path: promptImagePath,
      });
      if (mined.name.trim()) setPromptName(mined.name.trim());
      if (mined.body.trim()) setPromptBody(mined.body.trim());
      console.info("[inspirex]", {
        event: "prompt_mine_ok",
        provider: mined.provider,
        nameLen: mined.name.length,
        bodyLen: mined.body.length,
      });
      setStatus(`已挖掘「${mined.name || "提示词"}」（${mined.provider}）`);
    } catch (e) {
      console.warn("[inspirex]", { event: "prompt_mine_fail", err: String(e) });
      setStatus(`挖掘失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onSavePromptPreset = async () => {
    const body = promptBody.trim();
    if (!body) {
      setStatus("请填写提示词");
      return;
    }
    setBusy(true);
    try {
      if (editingPromptId) {
        const updated = await invoke<PromptPreset>("update_prompt_preset", {
          req: {
            id: editingPromptId,
            name: promptName.trim(),
            body,
            imagePath: promptImagePath,
            categoryId: promptFormCategoryId,
          },
        });
        setStatus(`已更新「${updated.name}」`);
      } else {
        const created = await invoke<PromptPreset>("create_prompt_preset", {
          req: {
            name: promptName.trim(),
            body,
            imagePath: promptImagePath,
            categoryId: promptFormCategoryId,
          },
        });
        setStatus(`已保存「${created.name}」`);
      }
      setPromptName("");
      setPromptBody("");
      setPromptImagePath(null);
      setEditingPromptId(null);
      setPromptFormCategoryId(promptCategoryId);
      setPromptFormOpen(false);
      await refreshPromptPresets();
      await refreshPromptCategories();
    } catch (e) {
      setStatus(`保存失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onSaveCurrentAsPreset = async () => {
    const body = genPrompt.trim();
    if (!body) {
      setStatus("请先填写描述");
      return;
    }
    const name = window.prompt("常用 prompt 名称", body.slice(0, 24))?.trim();
    if (!name) return;
    setBusy(true);
    try {
      const created = await invoke<PromptPreset>("create_prompt_preset", {
        req: { name, body },
      });
      await refreshPromptPresets();
      setAppliedPromptId(created.id);
      console.info("[inspirex]", { event: "prompt_preset_create", id: created.id, from: "generate" });
      setStatus(`已保存常用 prompt「${created.name}」`);
    } catch (e) {
      setStatus(`保存失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const onDeletePromptPreset = async (preset: PromptPreset) => {
    if (!window.confirm(`删除常用 prompt「${preset.name}」？`)) return;
    await invoke("delete_prompt_preset", { presetId: preset.id });
    if (editingPromptId === preset.id) {
      setEditingPromptId(null);
      setPromptName("");
      setPromptBody("");
      setPromptImagePath(null);
      setPromptFormCategoryId(promptCategoryId);
      setPromptFormOpen(false);
    }
    if (appliedPromptId === preset.id) setAppliedPromptId(null);
    await refreshPromptPresets();
    await refreshPromptCategories();
    setStatus(`已删除「${preset.name}」`);
  };

  const onCreatePromptCategory = async () => {
    const name = window.prompt("prompt 分类名称")?.trim();
    if (!name) return;
    try {
      const cat = await invoke<PromptCategory>("create_prompt_category", { name });
      await refreshPromptCategories();
      setGenerateView("prompt");
      setPromptCategoryId(cat.id);
      setPromptFormCategoryId(cat.id);
      console.info("[inspirex]", { event: "prompt_category_create", id: cat.id });
      setStatus(`已创建分类「${cat.name}」`);
    } catch (e) {
      setStatus(`创建分类失败: ${e}`);
    }
  };

  const onDeletePromptCategory = async (cat: PromptCategory, e: MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`删除分类「${cat.name}」？其中的 prompt 会回到未分类，不会删除。`)) return;
    await invoke("delete_prompt_category", { categoryId: cat.id });
    if (promptCategoryId === cat.id) setPromptCategoryId(null);
    if (promptFormCategoryId === cat.id) setPromptFormCategoryId(null);
    await refreshPromptCategories();
    await refreshPromptPresets();
    setStatus(`已删除分类「${cat.name}」`);
  };

  const refreshVpromptStatus = useCallback(async () => {
    const st = await invoke<VpromptStatus>("get_vprompt_status");
    setVpromptStatus(st);
    return st;
  }, []);

  const onSyncVprompt = useCallback(
    async (silent = false) => {
      setBusy(true);
      if (!silent) setStatus("正在同步片库提示词…");
      console.info("[inspirex]", { event: "vprompt_sync_start" });
      try {
        const result = await invoke<VpromptSyncResult>("sync_vprompt_prompts", {});
        await refreshPromptPresets();
        await refreshPromptCategories();
        await refreshVpromptStatus();
        console.info("[inspirex]", {
          event: "vprompt_sync_ok",
          runId: result.runId,
          inserted: result.inserted,
          updated: result.updated,
          pruned: result.pruned,
          total: result.total,
        });
        setStatus(
          `片库已同步 ${result.total} 条（新增 ${result.inserted} · 更新 ${result.updated} · 移除 ${result.pruned}）`,
        );
      } catch (e) {
        console.warn("[inspirex]", { event: "vprompt_sync_fail", err: String(e) });
        setStatus(`同步片库失败: ${e}`);
      } finally {
        setBusy(false);
      }
    },
    [refreshPromptCategories, refreshPromptPresets, refreshVpromptStatus],
  );

  const bindVpromptRoot = useCallback(
    async (path: string) => {
      setBusy(true);
      try {
        const st = await invoke<VpromptStatus>("set_vprompt_store_root", { path });
        setVpromptStatus(st);
        console.info("[inspirex]", { event: "vprompt_root_bind", root: st.root });
        setStatus(`已绑定片库 ${st.root}`);
        setBusy(false);
        await onSyncVprompt(true);
      } catch (e) {
        setStatus(`绑定片库失败: ${e}`);
        setBusy(false);
      }
    },
    [onSyncVprompt],
  );

  const onBindVprompt = async () => {
    try {
      const picked = await pickDirectory();
      if (picked.ok) {
        if (picked.paths[0]) await bindVpromptRoot(picked.paths[0]);
        return;
      }
      if (picked.reason === "cancel") return;
    } catch (e) {
      console.warn("[inspirex]", { event: "vprompt_pick_dir_fail", err: String(e) });
    }
    setFolderPicker({ purpose: "vprompt", kind: "local" });
    setStatus("在弹窗里选择 VPromptStore 根目录（需含「图片提示词」）");
  };

  useEffect(() => {
    if (mode !== "generate" || generateView !== "prompt") return;
    let cancelled = false;
    (async () => {
      try {
        const st = await refreshVpromptStatus();
        if (cancelled) return;
        if (!vpromptAutoTried.current && st.ready && !st.lastSyncAt) {
          vpromptAutoTried.current = true;
          await onSyncVprompt(true);
        }
      } catch {
        /* 未绑定片库时忽略 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, generateView, refreshVpromptStatus, onSyncVprompt]);

  const visiblePromptPresets = useMemo(() => {
    const base = !promptCategoryId
      ? promptPresets
      : promptPresets.filter((p) => p.categoryId === promptCategoryId);
    const q = query.trim().toLowerCase();
    if (!q || mode !== "generate" || generateView !== "prompt") return base;
    return base.filter((p) => `${p.name}\n${p.body}`.toLowerCase().includes(q));
  }, [promptPresets, promptCategoryId, query, mode, generateView]);

  const importableJob = useMemo(() => {
    const selected = genJobs.find((j) => j.id === genFilterId);
    if (selected?.status === "generated" && (selected.outputPaths?.length ?? 0) > 0) {
      return selected;
    }
    return genJobs.find((j) => j.status === "generated" && (j.outputPaths?.length ?? 0) > 0) ?? null;
  }, [genJobs, genFilterId]);

  const genJob = genJobs.find((j) => j.id === genFilterId) ?? null;
  const genStaging = genJob?.status === "generated" ? genJob.outputPaths ?? [] : [];
  const pickedGenJob = pickedGen
    ? genJobs.find((j) => j.id === pickedGen.jobId) ?? null
    : null;

  const onImportGen = async (jobId?: string) => {
    const id = jobId || importableJob?.id;
    if (!id) {
      setStatus("请先生成，或选中一条「已生成」任务再入库");
      return;
    }
    setBusy(true);
    setStatus("入库中…");
    try {
      const job = await invoke<GenJob>("import_gen_job", {
        jobId: id,
        folderId,
      });
      setGenFilterId(job.id);
      setPickedGen(null);
      setGenerateView("created");
      await refreshCreatedResults();
      console.info("[inspirex]", {
        event: "gen_imported_to_library",
        job_id: job.id,
        imported: job.imported,
      });
      setStatus(
        `入库完成 job=${job.id} · ${job.imported} 张，已出现在 AI作品集 与全部素材` +
          (job.error ? ` · ${job.error}` : ""),
      );
    } catch (e) {
      await refreshGenerateResults(genFilterId);
      setStatus(`入库失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const toggleBrowseSelect = (path: string) => {
    setBrowseSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    browseAnchorRef.current = path;
  };

  const selectBrowseRange = (toPath: string) => {
    const visible =
      mode === "library"
        ? omitShelvedPaths(omitHiddenPaths(libraryMedia, libraryHidden), libraryShelved)
        : omitHiddenPaths(listing?.media ?? [], libraryHidden);
    const paths = visible.map((item) => item.path);
    const anchor = browseAnchorRef.current ?? toPath;
    const i1 = paths.indexOf(anchor);
    const i2 = paths.indexOf(toPath);
    if (i1 < 0 || i2 < 0) {
      setBrowseSelected(new Set([toPath]));
      browseAnchorRef.current = toPath;
      return;
    }
    const lo = Math.min(i1, i2);
    const hi = Math.max(i1, i2);
    setBrowseSelected(new Set(paths.slice(lo, hi + 1)));
  };

  const onBrowseMediaClick = (m: ExternalItem, e: MouseEvent) => {
    e.preventDefault();
    if (e.shiftKey) {
      selectBrowseRange(m.path);
      setPicked(m);
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      toggleBrowseSelect(m.path);
      setPicked(m);
      return;
    }
    setBrowseSelected(new Set([m.path]));
    browseAnchorRef.current = m.path;
    setSelected(null);
    setPicked(m);
  };

  const closeDetail = useCallback(() => {
    setPicked(null);
    setSelected(null);
    setPickedGen(null);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        if (picked || selected || pickedGen) {
          closeDetail();
          return;
        }
        if (browseSelected.size > 0 || libSelected.size > 0) {
          setBrowseSelected(new Set());
          setLibSelected(new Set());
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && mode === "browse") {
        e.preventDefault();
        const all = omitHiddenPaths(listing?.media ?? [], libraryHidden).map((m) => m.path);
        setBrowseSelected(new Set(all));
        setStatus(`已全选 ${all.length} 项`);
        return;
      }
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        mode === "library" &&
        selected
      ) {
        e.preventDefault();
        onDeleteAsset().catch(() => undefined);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    closeDetail,
    mode,
    browseSelected.size,
    libSelected.size,
    listing,
    libraryHidden,
    selected,
    picked,
    pickedGen,
    onDeleteAsset,
  ]);

  const onLibCardPointerDown = (asset: Asset, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    libDragRef.current = { asset, x: e.clientX, y: e.clientY };
    libDragStarted.current = false;
  };

  const onLibCardPointerMove = (e: ReactPointerEvent) => {
    if (marqueeGuard.current) return;
    const s = libDragRef.current;
    if (!s || libDragStarted.current) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (dx * dx + dy * dy < 36) return;
    libDragStarted.current = true;
    libDragRef.current = null;
    onDragAsset(s.asset, e as unknown as MouseEvent).catch(() => undefined);
  };

  const onLibCardPointerUp = (asset: Asset) => {
    if (marqueeGuard.current) {
      libDragRef.current = null;
      libDragStarted.current = false;
      return;
    }
    if (libDragRef.current && !libDragStarted.current) {
      openAssetDetail(asset);
    }
    libDragRef.current = null;
    libDragStarted.current = false;
  };

  const onLibCardPointerCancel = () => {
    libDragRef.current = null;
    libDragStarted.current = false;
  };
  const onCollectCardPointerDown = (id: string, e: ReactPointerEvent<HTMLButtonElement>) => {
    const asset = collectAssets.find((item) => item.id === id);
    if (asset) onLibCardPointerDown(asset, e);
  };
  const onCollectCardPointerUp = (id: string) => {
    const asset = collectAssets.find((item) => item.id === id);
    if (asset) onLibCardPointerUp(asset);
  };

  const crumb = useMemo(() => {
    if (!browsePath) return [];
    if (browseKind === "local" || browseKind === "volumes") {
      const virtual = browseKind === "local" ? localRoot || LOCAL_VIRTUAL : volumesRoot || VOLUMES_VIRTUAL;
      const roots = browseKind === "local" ? localRoots : volumeRoots;
      const items = [{ name: sourceLabel, path: virtual }];
      if (isKindVirtualPath(browsePath, virtual)) return items;
      const bound = roots.find((r) => {
        const root = r.path.replace(/\/$/, "");
        return browsePath === root || browsePath.startsWith(`${root}/`);
      });
      if (bound) {
        items.push({ name: bound.name, path: bound.path });
        const rest = browsePath.slice(bound.path.replace(/\/$/, "").length).replace(/^\//, "");
        let acc = bound.path.replace(/\/$/, "");
        for (const p of rest ? rest.split("/") : []) {
          acc = `${acc}/${p}`;
          items.push({ name: displayFolderName(p), path: acc });
        }
        return items;
      }
      return [{ name: browsePath, path: browsePath }];
    }
    const root = browseRoot.replace(/\/$/, "");
    if (!root || !browsePath.startsWith(root)) return [{ name: browsePath, path: browsePath }];
    const rest = browsePath.slice(root.length).replace(/^\//, "");
    const parts = rest ? rest.split("/") : [];
    const items = [{ name: sourceLabel, path: root }];
    let acc = root;
    for (const p of parts) {
      acc = `${acc}/${p}`;
      items.push({ name: displayFolderName(p), path: acc });
    }
    return items;
  }, [browsePath, browseRoot, browseKind, sourceLabel, localRoot, localRoots, volumesRoot, volumeRoots]);

  const headerMeta = useMemo(() => {
    if (viewFolderId) {
      const f = folders.find((x) => x.id === viewFolderId);
      const n =
        omitHiddenAssets(folderAssets, libraryHidden).length +
        omitHiddenPaths(folderMedia, libraryHidden).length;
      return `分类 · ${f?.name ?? ""} · ${n} 项（不复制原文件）`;
    }
    if (mode === "subscribe") {
      if (sourceFormOpen) return `订阅配置 · ${sources.length} 条`;
      const src = sourceFilterId ? sources.find((s) => s.id === sourceFilterId) : null;
      return `订阅${src ? ` · ${src.name}` : ""} · 入库 ${assets.length}${tagFilter ? ` · 标签 ${tagFilter}` : ""}`;
    }
    if (mode === "subscribed") {
      const src = sourceFilterId ? sources.find((s) => s.id === sourceFilterId) : null;
      return `订阅源${src ? ` · ${src.name}` : ""} · 入库 ${omitHiddenAssets(assets, libraryHidden).length}${tagFilter ? ` · 标签 ${tagFilter}` : ""}（亦在全部素材中）`;
    }
    if (mode === "collected") {
      return `收藏 · 入库 ${omitHiddenAssets(assets, libraryHidden).length}${tagFilter ? ` · 标签 ${tagFilter}` : ""}（亦在全部素材中）`;
    }
    if (mode === "cloud") {
      const album =
        cloudAlbum === "inbox"
          ? "未归类"
          : cloudCollections.find((collection) => collection.id === cloudAlbum)?.name;
      const n =
        cloudAlbum === "all"
          ? cloudItems.length
          : cloudAlbum === "inbox"
            ? cloudItems.filter((item) => item.collectionIds.length === 0).length
            : cloudItems.filter((item) => item.collectionIds.includes(cloudAlbum)).length;
      return `云盘${album ? ` · ${album}` : ""} · ${n} 项 · ${cloudCollections.length} 个分类 · ${cloudPath || "…"} · 同步在百度网盘客户端配置`;
    }
    if (mode === "life") {
      const album =
        lifeAlbum === "inbox"
          ? "未归类"
          : lifeCollections.find((collection) => collection.id === lifeAlbum)?.name;
      const n =
        lifeAlbum === "all"
          ? lifeItems.length
          : lifeAlbum === "inbox"
            ? lifeItems.filter((item) => item.collectionIds.length === 0).length
            : lifeItems.filter((item) => item.collectionIds.includes(lifeAlbum)).length;
      return `LIFE${album ? ` · ${album}` : ""} · ${n} 张 · ${lifeCollections.length} 个合集`;
    }
    if (mode === "collect") {
      const src = collectGroups.find((g) => g.key === collectSource);
      const scope = src ? ` · ${src.label}` : "";
      return `收藏${scope} · 存档 ${src ? src.count : collects.length} 次 · 素材 ${collectAssets.length}`;
    }
    if (mode === "settings") {
      return "AI 服务 · 文本 / 图片 / 视频";
    }
    if (mode === "organize") {
      if (organizeInbox) {
        const stored = new Set(
          assets
            .filter((a) => !isVideoFile(a.filename))
            .map((a) => (libraryRoot ? assetFile(libraryRoot, a.storedPath) : a.storedPath)),
        );
        const n =
          assets.filter((a) => !categorizedIds.has(a.id) && !isVideoFile(a.filename)).length +
          organizeLinked.filter(
            (item) =>
              item.kind === "image" && !categorizedPaths.has(item.path) && !stored.has(item.path),
          ).length;
        return `整理 · 未分类 · ${n} 张（全部素材；未勾选时 AI 打标处理这一整批）`;
      }
      if (organizeDim === "主体") {
        const scope = organizeBucket
          ? subjectBranchLabels(
              organizeBucket,
              aiSubjects.map((group) => [group.label, group.assetIds.length + group.paths.length]),
              folders,
              folderLayout,
            )
          : null;
        const groups = scope ? aiSubjects.filter((group) => scope.has(group.label)) : aiSubjects;
        const seen = new Set<string>();
        for (const group of groups) {
          for (const id of group.assetIds) seen.add(`asset:${id}`);
          for (const path of group.paths) seen.add(`path:${path}`);
        }
        const focus = organizeBucket ? `主体 · ${organizeBucket}` : "主体";
        return `整理 · ${focus} · ${seen.size} 张（AI 打标，不移动原文件）`;
      }
      const focus = organizeBucket ? `${organizeDim} · ${organizeBucket}` : organizeDim;
      const matched = organizeBoards(
        organizeHits(assets, organizeLinked, pathRuleTags, libraryRoot, organizeDim),
        organizeBucket,
      ).total;
      return `整理 · ${focus} · ${matched} 张（同一张可同时属于来源、媒体类型、格式、画幅、形态、色系；不移动原文件）`;
    }
    if (mode === "generate" && generateView === "created") {
      return `AI作品集 · 入库 ${assets.length}${tagFilter ? ` · 标签 ${tagFilter}` : ""}（亦在全部素材中）`;
    }
    if (mode === "created") {
      return `AI创作 · 入库 ${omitHiddenAssets(assets, libraryHidden).length}${tagFilter ? ` · 标签 ${tagFilter}` : ""}（亦在全部素材中）`;
    }
    if (mode === "generate") {
      if (generateView === "prompt") {
        const cat = promptCategoryId
          ? promptCategories.find((c) => c.id === promptCategoryId)
          : null;
        const n = promptCategoryId
          ? promptPresets.filter((p) => p.categoryId === promptCategoryId).length
          : promptPresets.length;
        return cat ? `常用 prompt · ${cat.name} · ${n} 条` : `常用 prompt · ${n} 条`;
      }
      return `AI生图 · provider=${info?.imageGenProvider ?? "mock"}`;
    }
    if (mode === "browse") {
      const n = browseSelected.size;
      const tagHint = tagFilter ? ` · 标签 ${tagFilter}` : "";
      return `链接浏览${tagHint}${n ? ` · 已选 ${n}` : ""}（不另存原文件${
        browseKind === "hub"
          ? " · 中转站由云盘多端同步"
          : browsePath?.toLowerCase().includes(".photoslibrary")
            ? " · 本机相册"
            : ""
      }）`;
    }
    if (!info) return "加载中…";
    const filterHint = colorFilter
      ? ` · 色 ${colorFilter}`
      : tagFilter
        ? ` · 标签 ${tagFilter}`
        : "";
    const linkedTotal =
      mode === "library" ? Math.max(0, libraryMediaTotal - libraryHidden.paths.length) : libraryMediaTotal;
    const storedTotal =
      mode === "library" ? Math.max(0, info.assetCount - libraryHidden.assets.length) : info.assetCount;
    const linkedHint = libraryMediaTotal ? ` · 链接 ${linkedTotal}` : "";
    return `${storedTotal} 入库${linkedHint} · ${info.aiMockMode ? "AI Mock" : "本地 CLIP"} · ${info.clipModel ?? ""} · 采集 :${info.ingestPort ?? 18765}${filterHint}`;
  }, [
    viewFolderId,
    folders,
    folderAssets.length,
    folderMedia.length,
    mode,
    browseKind,
    browseSelected.size,
    browsePath,
    tagFilter,
    info,
    colorFilter,
    sources.length,
    sourceFilterId,
    sourceFormOpen,
    libraryMediaTotal,
    assets.length,
    collects.length,
    collectSource,
    collectAssets.length,
    generateView,
    promptPresets.length,
    promptCategories,
    promptCategoryId,
    organizeDim,
    organizeBucket,
    organizeInbox,
    aiSubjects,
    folderLayout,
    categorizedIds,
    categorizedPaths,
    organizeLinked,
    pathRuleTags,
    libraryRoot,
    cloudPath,
    lifeAlbum,
    lifeCollections,
    lifeItems,
    cloudAlbum,
    cloudCollections,
    cloudItems,
    listing?.media.length,
    listing?.folders.length,
    libraryHidden,
    libraryShelved,
  ]);

  const currentModule = appModule(mode);
  const shownFolderAssets = omitShelvedAssets(
    omitHiddenAssets(folderAssets, libraryHidden),
    libraryShelved,
    libraryRoot,
  );
  const shownFolderMedia = omitShelvedPaths(omitHiddenPaths(folderMedia, libraryHidden), libraryShelved);
  const libraryShelfAssets =
    currentModule === "library"
      ? omitShelvedAssets(omitHiddenAssets(assets, libraryHidden), libraryShelved, libraryRoot)
      : assets;
  const libraryShelfMedia =
    currentModule === "library"
      ? omitShelvedPaths(omitHiddenPaths(libraryMedia, libraryHidden), libraryShelved)
      : libraryMedia;
  const concealPick = concealTargets(
    [...libSelected],
    [...browseSelected],
    selected?.id ?? null,
    picked?.path ?? null,
  );
  const concealLabel =
    concealPick && concealAction(libraryHidden, concealPick.assetIds, concealPick.paths) === "show"
      ? "显示"
      : "隐藏";
  const sidebarModule =
    currentModule === "settings"
      ? lastNavModule
      : currentModule === "generate"
        ? "generate"
        : currentModule === "collect"
          ? "collect"
          : currentModule === "cloud"
            ? "cloud"
            : currentModule === "life"
              ? "life"
            : currentModule === "subscribe"
            ? "subscribe"
            : currentModule === "organize"
              ? "organize"
              : "library";
  useEffect(() => {
    if (sidebarModule !== "library") return;
    pullSubjectFolders().catch((e) => {
      console.warn("[inspirex]", { event: "subject_folders_sync_fail", err: String(e) });
    });
  }, [sidebarModule, pullSubjectFolders]);
  const organizeSidebar = useMemo(() => {
    return ORGANIZE_DIMS.map((dim) => {
      if (dim === "主体") {
        const seen = new Set<string>();
        const buckets = aiSubjects.map((group) => {
          for (const id of group.assetIds) seen.add(`asset:${id}`);
          for (const path of group.paths) seen.add(`path:${path}`);
          return [group.label, group.assetIds.length + group.paths.length] as [string, number];
        });
        return { dim, buckets, total: seen.size };
      }
      const counts = new Map<string, number>();
      const seen = new Set<string>();
      for (const hit of organizeHits(assets, organizeLinked, pathRuleTags, libraryRoot, dim)) {
        seen.add(hit.key);
        for (const label of hit.labels) counts.set(label, (counts.get(label) ?? 0) + 1);
      }
      const buckets = [...counts.entries()].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"),
      );
      return { dim, buckets, total: seen.size };
    });
  }, [aiSubjects, assets, libraryRoot, organizeLinked, pathRuleTags]);
  const libraryModuleHref = PATHS.library;
  const generateModuleHref = toHref({
    mode: "generate",
    browseKind,
    viewFolderId: null,
    browsePath: null,
    tagFilter: null,
    colorFilter: null,
    generateView,
    promptCategoryId,
  });

  const goLibraryModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      console.info("[inspirex]", { event: "module_switch", module: "library", href: libraryModuleHref });
      setShowLinkedFolders(false);
      setMode("library");
      setViewFolderId(null);
      setFolderId(null);
      setTagFilter(null);
      setColorFilter(null);
      setQuery("");
      setPicked(null);
      setSelected(null);
      setStatus("");
      setBrowsePath(null);
    });
  };

  const goSubscribeModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      if (mode === "subscribe") return;
      console.info("[inspirex]", { event: "module_switch", module: "subscribe" });
      setMode("subscribe");
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setPickedGen(null);
      setTagFilter(null);
      setColorFilter(null);
      setStatus("");
    });
  };

  const goGenerateModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      if (mode === "generate") return;
      console.info("[inspirex]", { event: "module_switch", module: "generate", view: generateView });
      setMode("generate");
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setPickedGen(null);
      setTagFilter(null);
      setColorFilter(null);
      setStatus("");
    });
  };

  const onCollect = async () => {
    const url = collectUrl.trim();
    if (!url) return;
    setBusy(true);
    setStatus("收藏中…");
    try {
      const row = await invoke<CollectArchive>("collect_url", { url });
      setCollectSource(collectSourceOf(row.url).key);
      const err = row.error ? ` · ${row.error}` : "";
      setStatus(`入库 ${row.imported}，跳过重复 ${row.skipped}${err}`);
      await refreshCollect();
    } catch (e) {
      setStatus(`收藏失败: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const goOrganizeModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      if (mode === "organize") return;
      console.info("[inspirex]", { event: "module_switch", module: "organize" });
      setMode("organize");
      setOrganizeInbox(true);
      setOrganizeBucket(null);
      setViewFolderId(null);
      setFolderId(null);
      setTagFilter(null);
      setColorFilter(null);
      setSelected(null);
      setPicked(null);
      setPickedGen(null);
      setStatus("");
    });
  };

  const organizeHref = toHref({
    mode: "organize",
    browseKind,
    viewFolderId: null,
    browsePath: null,
    tagFilter: null,
    colorFilter: null,
    organizeDim,
    organizeBucket,
    organizeInbox,
  });

  const goCloudModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      if (mode === "cloud") return;
      console.info("[inspirex]", { event: "module_switch", module: "cloud" });
      setMode("cloud");
      setCloudAlbum("all");
      setCloudQuery("");
      setQuery("");
      setBrowsePath(null);
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setPickedGen(null);
      setTagFilter(null);
      setColorFilter(null);
      setBrowseSelected(new Set());
      setLibSelected(new Set());
      setStatus("");
    });
  };

  const goLifeModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      if (mode === "life") return;
      console.info("[inspirex]", { event: "module_switch", module: "life" });
      setMode("life");
      setLifeAlbum("all");
      setLifeQuery("");
      setQuery("");
      setBrowsePath(null);
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setPickedGen(null);
      setTagFilter(null);
      setColorFilter(null);
      setBrowseSelected(new Set());
      setLibSelected(new Set());
      setStatus("");
    });
  };

  const goCollectModule = (e: MouseEvent<HTMLAnchorElement>) => {
    spaNav(e, () => {
      if (mode === "collect") return;
      console.info("[inspirex]", { event: "module_switch", module: "collect" });
      setMode("collect");
      setViewFolderId(null);
      setSelected(null);
      setPicked(null);
      setPickedGen(null);
      setTagFilter(null);
      setColorFilter(null);
      setStatus("");
    });
  };

  const inboxAssets = assets.filter((a) => !categorizedIds.has(a.id) && !isVideoFile(a.filename));
  const inboxAssetPaths = new Set(
    inboxAssets.map((a) => (libraryRoot ? assetFile(libraryRoot, a.storedPath) : a.storedPath)),
  );
  const inboxLinked = organizeLinked.filter(
    (item) =>
      item.kind === "image" && !categorizedPaths.has(item.path) && !inboxAssetPaths.has(item.path),
  );
  const showingAiSubject = !organizeInbox && organizeDim === "主体";
  const subjectScope = organizeBucket
    ? subjectBranchLabels(
        organizeBucket,
        aiSubjects.map((group) => [group.label, group.assetIds.length + group.paths.length]),
        folders,
        folderLayout,
      )
    : null;
  const subjectGroups = subjectScope
    ? aiSubjects.filter((group) => subjectScope.has(group.label))
    : aiSubjects;
  const subjectAssetIds = new Set(subjectGroups.flatMap((group) => group.assetIds));
  const subjectPaths = new Set(subjectGroups.flatMap((group) => group.paths));
  const subjectAssets = assets.filter((asset) => subjectAssetIds.has(asset.id));
  const linkedByPath = new Map(organizeLinked.map((item) => [item.path, item]));
  const subjectLinked = [...subjectPaths].map(
    (path) =>
      linkedByPath.get(path) ?? {
        path,
        name: fileBase(path),
        kind: "image" as const,
      },
  );
  const boardAssets = showingAiSubject ? subjectAssets : inboxAssets;
  const boardLinked = showingAiSubject ? subjectLinked : inboxLinked;
  const ruleBoard =
    organizeInbox || showingAiSubject
      ? { total: 0, boards: [] as { label: string; cards: OrganizeCard[] }[] }
      : organizeBoards(
          organizeHits(assets, organizeLinked, pathRuleTags, libraryRoot, organizeDim),
          organizeBucket,
        );
  const organizeVisibleIds =
    organizeInbox || showingAiSubject
      ? [...boardAssets.map((a) => a.id), ...boardLinked.map((item) => `path:${item.path}`)]
      : [...new Set(ruleBoard.boards.flatMap((group) => group.cards.map((card) => card.key)))];
  const beginSubjectDrag = (event: React.DragEvent, kind: "asset" | "path", id: string) => {
    const inSelection = kind === "asset" ? libSelected.has(id) : browseSelected.has(id);
    const assetIds = inSelection ? [...libSelected] : kind === "asset" ? [id] : [];
    const paths = inSelection ? [...browseSelected] : kind === "path" ? [id] : [];
    const payload = JSON.stringify({ assetIds, paths });
    event.dataTransfer.setData("text/plain", `inspirex-mark:${payload}`);
    event.dataTransfer.effectAllowed = "copy";
    console.info("[inspirex]", {
      event: "subject_drag_start",
      kind,
      assets: assetIds.length,
      paths: paths.length,
    });
  };
  const markDroppedOnSubject = async (label: string, raw: string) => {
    const body = raw.startsWith("inspirex-mark:") ? raw.slice("inspirex-mark:".length) : "";
    let assetIds: string[] = [];
    let paths: string[] = [];
    try {
      const parsed = JSON.parse(body) as { assetIds?: unknown; paths?: unknown };
      assetIds = Array.isArray(parsed.assetIds) ? parsed.assetIds.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
      paths = Array.isArray(parsed.paths) ? parsed.paths.filter((path): path is string => typeof path === "string" && path.length > 0) : [];
    } catch {
      assetIds = [];
      paths = [];
    }
    if (assetIds.length + paths.length === 0) {
      setStatus("请先勾选图片，再拖到主体分类上");
      return;
    }
    setBusy(true);
    setStatus(`正在标记到「${label}」…`);
    try {
      let folder =
        folders.find((item) => item.name === label && !item.parentId) ?? folders.find((item) => item.name === label);
      if (!folder) {
        folder = await invoke<Folder>("create_folder", { name: label });
        writeHiddenSubjectFolders(readHiddenSubjectFolders().filter((name) => name !== folder!.name));
      }
      await invoke<number>("add_to_folder", {
        folderId: folder.id,
        assetIds: assetIds.length ? assetIds : undefined,
        paths: paths.length ? paths : undefined,
      });
      const tag = `${AI_TAG_PREFIX}${label}`;
      for (const id of assetIds) {
        const asset = assets.find((item) => item.id === id);
        if (!asset || asset.tags.includes(tag)) continue;
        await invoke("set_asset_tags", { assetId: id, tags: [...asset.tags, tag] });
      }
      console.info("[inspirex]", {
        event: "subject_mark",
        label,
        folder_id: folder.id,
        assets: assetIds.length,
        paths: paths.length,
      });
      setLibSelected(new Set());
      setBrowseSelected(new Set());
      setStatus(`已把 ${assetIds.length + paths.length} 张标记为「${label}」（不移动原文件）`);
      await applyOrganizeList();
    } catch (err) {
      setStatus(`标记到「${label}」失败：${err}`);
    } finally {
      setBusy(false);
    }
  };
  const selectOrganizeBucket = (dim: OrganizeDim, bucket: string | null) => {
    if (dim === "主体") {
      const groups = bucket ? aiSubjects.filter((group) => group.label === bucket) : aiSubjects;
      setLibSelected(new Set(groups.flatMap((group) => group.assetIds)));
      setBrowseSelected(new Set(groups.flatMap((group) => group.paths)));
      return;
    }
    const board = organizeBoards(
      organizeHits(assets, organizeLinked, pathRuleTags, libraryRoot, dim),
      bucket,
    );
    const assetIds = new Set<string>();
    const paths = new Set<string>();
    for (const group of board.boards) {
      for (const card of group.cards) {
        if (card.asset) assetIds.add(card.asset.id);
        if (card.link) paths.add(card.link.path);
      }
    }
    setLibSelected(assetIds);
    setBrowseSelected(paths);
  };
  const gridThumbSide = thumbSideForScale(gridScale);
  const subscribeCards = assets.map((asset) => ({
    id: asset.id,
    filename: asset.filename,
    thumbSrc: libraryRoot ? assetThumbSrc(libraryRoot, asset, gridThumbSide) : null,
    width: asset.width,
    height: asset.height,
    background: asset.dominantColor || undefined,
    badge: sourceKindLabel(asset.sourceKind),
    borderColor: asset.dominantColor || "transparent",
  }));
  const subscribeProps = {
    sources,
    configOpen: sourceFormOpen,
    sourceFilterId,
    onSelectSource: selectSubscribeSource,
    sourceName,
    onSourceName: setSourceName,
    sourceKind,
    onSourceKind: (kind: SubscribeKind) => setSourceKind(kind),
    sourceUrl,
    onSourceUrl: setSourceUrl,
    onPinterestInterval: () => setSourceInterval((n) => (n >= 360 ? 15 : n)),
    sourceInterval,
    onSourceInterval: setSourceInterval,
    folderId,
    folders,
    onFolderId: setFolderId,
    busy,
    onCreate: () => void onCreateSource(),
    onPull: (id: string) => void onPullSource(id),
    onToggle: (id: string) => {
      const source = subscribeSourceById(id);
      if (source) void onToggleSource(source);
    },
    onDelete: (id: string) => {
      const source = subscribeSourceById(id);
      if (source) void onDeleteSource(source);
    },
    cards: subscribeCards,
    selectedId: selected?.id ?? null,
    onCardPointerDown: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => {
      const asset = assets.find((item) => item.id === id);
      if (asset) onLibCardPointerDown(asset, event);
    },
    onCardPointerMove: onLibCardPointerMove,
    onCardPointerUp: (id: string) => {
      const asset = assets.find((item) => item.id === id);
      if (asset) onLibCardPointerUp(asset);
    },
    onCardPointerCancel: onLibCardPointerCancel,
    selectedIds: libSelected,
  };
  const genResultCards = assets.map((asset) => ({
    id: asset.id,
    filename: asset.filename,
    thumbSrc: libraryRoot ? assetThumbSrc(libraryRoot, asset, gridThumbSide) : null,
    width: asset.width,
    height: asset.height,
    background: asset.dominantColor || undefined,
    badge: sourceKindLabel(asset.sourceKind),
    borderColor: asset.dominantColor || "transparent",
  }));
  const generateProps = {
    view: generateView,
    categories: promptCategories,
    categoryId: promptCategoryId,
    editingId: editingPromptId,
    onOpenPrompts: (event: MouseEvent<HTMLAnchorElement>) =>
      spaNav(event, () => {
        setGenerateView("prompt");
        setPromptCategoryId(null);
        setPromptFormCategoryId(null);
        setPromptFormOpen(false);
        setEditingPromptId(null);
        setPickedGen(null);
        setSelected(null);
        setPicked(null);
      }),
    onOpenCategory: (id: string, event: MouseEvent<HTMLAnchorElement>) =>
      spaNav(event, () => {
        setGenerateView("prompt");
        setPromptCategoryId(id);
        if (!editingPromptId) setPromptFormCategoryId(id);
        setPromptFormOpen(false);
        setPickedGen(null);
        setSelected(null);
        setPicked(null);
      }),
    onCreateCategory: () => void onCreatePromptCategory(),
    onDeleteCategory: (id: string, event: MouseEvent<HTMLButtonElement>) => {
      const category = promptCategories.find((item) => item.id === id);
      if (category) void onDeletePromptCategory(category, event);
    },
    onOpenGenerate: (event: MouseEvent<HTMLAnchorElement>) =>
      spaNav(event, () => {
        setGenerateView("generate");
        setSelected(null);
        setPicked(null);
      }),
    onOpenCreated: (event: MouseEvent<HTMLAnchorElement>) =>
      spaNav(event, () => {
        setGenerateView("created");
        setPickedGen(null);
        setSelected(null);
        setPicked(null);
        setStatus("");
      }),
    formOpen: promptFormOpen,
    promptName,
    onPromptName: setPromptName,
    formCategoryId: promptFormCategoryId,
    onFormCategoryId: setPromptFormCategoryId,
    promptBody,
    onPromptBody: setPromptBody,
    imagePath: promptImagePath,
    onBindImage: bindPromptImage,
    onImageDropFailed: () => setStatus("拖入失败：拿不到文件路径，请点「选择图片」"),
    onImagePreviewFailed: () => {
      console.warn("[inspirex]", { event: "prompt_image_preview_fail", path: promptImagePath });
      setStatus("参考图无法显示，请确认文件仍在原位置");
    },
    onClearImage: () => setPromptImagePath(null),
    onSavePreset: () => void onSavePromptPreset(),
    onCancelForm: resetPromptForm,
    onPickImage: () => void onPickPromptImage(),
    onMineImage: () => void onMinePromptFromImage(),
    busy,
    presets: promptPresets,
    visiblePresets: visiblePromptPresets,
    onApplyPreset: (id: string) => {
      const preset = promptPresets.find((item) => item.id === id);
      if (preset) applyPromptPreset(preset);
    },
    onEditPreset: (preset: {
      id: string;
      name: string;
      body: string;
      imagePath?: string | null;
      categoryId?: string | null;
    }) => {
      setEditingPromptId(preset.id);
      setPromptName(preset.name);
      setPromptBody(preset.body);
      setPromptImagePath(preset.imagePath || null);
      setPromptFormCategoryId(preset.categoryId || null);
      setPromptFormOpen(true);
    },
    onDeletePreset: (id: string) => {
      const preset = promptPresets.find((item) => item.id === id);
      if (preset) void onDeletePromptPreset(preset);
    },
    appliedId: appliedPromptId,
    onClearApplied: () => setAppliedPromptId(null),
    genPrompt,
    onGenPrompt: (value: string) => {
      setGenPrompt(value);
      setAppliedPromptId(null);
    },
    genN,
    onGenN: setGenN,
    genSize,
    onGenSize: setGenSize,
    folderId,
    folders,
    onFolderId: setFolderId,
    imageGenProvider: info?.imageGenProvider,
    onGenerate: () => void onGenerate(),
    canImport: Boolean(importableJob),
    onImport: (jobId?: string) => void onImportGen(jobId),
    onSaveCurrent: () => void onSaveCurrentAsPreset(),
    activeJob: genJob,
    filterId: genFilterId,
    onClearFilter: () => setGenFilterId(null),
    staging: genStaging,
    onOpenStaging: openGenDetail,
    picked: pickedGen,
    pickedJob: pickedGenJob,
    onClosePicked: () => setPickedGen(null),
    onRevealPicked: (path: string) => void onRevealGen(path),
    tagFilter,
    resultCards: genResultCards,
    selectedId: selected?.id ?? null,
    onCardPointerDown: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => {
      const asset = assets.find((item) => item.id === id);
      if (asset) onLibCardPointerDown(asset, event);
    },
    onCardPointerMove: onLibCardPointerMove,
    onCardPointerUp: (id: string) => {
      const asset = assets.find((item) => item.id === id);
      if (asset) onLibCardPointerUp(asset);
    },
    onCardPointerCancel: onLibCardPointerCancel,
  };
  const collectCards = collectAssets.map((asset) => {
    const copy = collectCardCopy(asset);
    return {
      id: asset.id,
      title: copy.title,
      tags: copy.tags,
      duration: copy.duration,
      video: collectIsVideo(asset.filename),
      thumbSrc: libraryRoot ? assetThumbSrc(libraryRoot, asset, gridThumbSide) : null,
      width: asset.width,
      height: asset.height,
      background: asset.dominantColor || undefined,
    };
  });
  const selecting =
    currentModule !== "settings" && (browseSelected.size > 0 || libSelected.size > 0);
  const mainStyle = {
    "--grid-min": `${Math.round((GRID_CELL_BASE * gridScale) / 100)}px`,
  } as CSSProperties;

  return (
    <GridScaleContext.Provider value={gridScale}>
    <div
      className={`app ${detailOpen ? "app-detail-open" : ""} ${selecting ? "app-selecting" : ""}`}
      style={{ "--sidebar-w": `${sidebarWidth}px` } as CSSProperties}
    >
      {marqueeBox ? (
        <div
          className="marquee-rect"
          style={{ left: marqueeBox.x, top: marqueeBox.y, width: marqueeBox.w, height: marqueeBox.h }}
        />
      ) : null}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-name">灵犀</div>
          <div className="brand-sub">InspireX</div>
        </div>

        <div className="sidebar-nav">
        {sidebarModule === "organize" ? (
        <>
          <button
            type="button"
            className={`nav-item ${organizeInbox ? "active" : ""}`}
            onClick={() => {
              setOrganizeInbox(true);
              setOrganizeBucket(null);
            }}
          >
            未分类
            <span className="nav-count">{inboxAssets.length + inboxLinked.length}</span>
          </button>
          {organizeSidebar.map((group) => (
            <NavSection
              key={group.dim}
              title={group.dim}
              open={!!navOpen[`org-${group.dim}`] || (!organizeInbox && organizeDim === group.dim)}
              onToggle={() => {
                setOrganizeInbox(false);
                setOrganizeDim(group.dim);
                setOrganizeBucket(null);
                toggleNav(`org-${group.dim}`);
              }}
              actions={
                group.dim === "主体" ? (
                  <button
                    type="button"
                    className="linkish"
                    title="用上级关系整理分类树，并选择是否出现在素材库"
                    onClick={() => setFolderLayoutOpen(true)}
                  >
                    管理
                  </button>
                ) : undefined
              }
            >
              <button
                type="button"
                className={`nav-item ${!organizeInbox && organizeDim === group.dim && !organizeBucket ? "active" : ""}`}
                onClick={() => {
                  setOrganizeInbox(false);
                  setOrganizeDim(group.dim);
                  setOrganizeBucket(null);
                  selectOrganizeBucket(group.dim, null);
                }}
              >
                全部
                <span className="nav-count">{group.total}</span>
              </button>
              {(group.dim === "主体"
                ? subjectNavRows(group.buckets, folders, folderLayout, subjectFolded)
                : group.buckets.map(([label, count]) => ({ label, count, depth: 0, hasChildren: false }))
              ).map((row) => (
                <button
                  key={row.label}
                  type="button"
                  className={`nav-item${row.depth || row.hasChildren ? " nav-item-tree" : ""} ${
                    !organizeInbox && organizeDim === group.dim && organizeBucket === row.label ? "active" : ""
                  }${group.dim === "主体" && subjectDrop === row.label ? " is-drop" : ""}`}
                  style={row.depth ? { paddingLeft: 12 + row.depth * 14 } : undefined}
                  title={group.dim === "主体" ? `把已勾选的图片拖到这里，标记为「${row.label}」` : undefined}
                  onClick={() => {
                    if (group.dim === "主体" && skipSubjectNavClick.current) {
                      skipSubjectNavClick.current = false;
                      return;
                    }
                    setOrganizeInbox(false);
                    setOrganizeDim(group.dim);
                    setOrganizeBucket(row.label);
                    selectOrganizeBucket(group.dim, row.label);
                  }}
                  onDragOver={
                    group.dim === "主体"
                      ? (event) => {
                          if (![...event.dataTransfer.types].includes("text/plain")) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "copy";
                          setSubjectDrop(row.label);
                        }
                      : undefined
                  }
                  onDragLeave={
                    group.dim === "主体"
                      ? (event) => {
                          const next = event.relatedTarget;
                          if (next instanceof Node && event.currentTarget.contains(next)) return;
                          setSubjectDrop((current) => (current === row.label ? "" : current));
                        }
                      : undefined
                  }
                  onDrop={
                    group.dim === "主体"
                      ? (event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          setSubjectDrop("");
                          const raw = event.dataTransfer.getData("text/plain");
                          if (!raw.startsWith("inspirex-mark:")) return;
                          skipSubjectNavClick.current = true;
                          void markDroppedOnSubject(row.label, raw);
                        }
                      : undefined
                  }
                >
                  {row.hasChildren ? (
                    <span
                      className={`nav-chevron nav-chevron-hit${subjectFolded[row.label] ? "" : " open"}`}
                      role="button"
                      aria-label={subjectFolded[row.label] ? `展开${row.label}` : `折叠${row.label}`}
                      aria-expanded={!subjectFolded[row.label]}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleSubjectFold(row.label);
                      }}
                    />
                  ) : row.depth ? (
                    <span className="nav-chevron-hit" aria-hidden />
                  ) : null}
                  <span className="nav-item-label">{row.label}</span>
                  <span className="nav-count">{row.count}</span>
                </button>
              ))}
            </NavSection>
          ))}
        </>
        ) : sidebarModule === "library" ? (
        <>
        <button
          type="button"
          className={`nav-item ${linkedFoldersView ? "active" : ""}`}
          onClick={() => {
            setShowLinkedFolders(true);
            setMode("library");
            setViewFolderId(null);
            setPicked(null);
            setSelected(null);
            setFolderId(null);
            setTagFilter(null);
            setColorFilter(null);
            setQuery("");
            setStatus(
              linkedSourceFolders.length
                ? `文件夹 · ${linkedSourceFolders.length} 个已关联目录`
                : "还没有关联文件夹",
            );
            console.info("[inspirex]", {
              event: "library_folders",
              count: linkedSourceFolders.length,
            });
          }}
        >
          文件夹
          {linkedSourceFolders.length > 0 ? (
            <span className="nav-count">{linkedSourceFolders.length}</span>
          ) : null}
        </button>
        <a
          className={`nav-item ${
            mode === "library" &&
            !linkedFoldersView &&
            !viewFolderId &&
            folderId === null &&
            !tagFilter &&
            !colorFilter
              ? "active"
              : ""
          }`}
          href={PATHS.library}
          onClick={(e) =>
            spaNav(e, () => {
              setShowLinkedFolders(false);
              setMode("library");
              setViewFolderId(null);
              setPicked(null);
              setFolderId(null);
              setTagFilter(null);
              setColorFilter(null);
              setQuery("");
            })
          }
        >
          全部素材
        </a>
        <NavSection
          title="分类"
          open={!!navOpen.folder}
          onToggle={() => toggleNav("folder")}
          actions={
            <>
              {folders.some((folder) => folderLayout[folder.id]?.showInLibrary === false) ? (
                <button
                  type="button"
                  className="linkish linkish-sm"
                  title="恢复已从侧栏隐藏的分类"
                  onClick={restoreHiddenLibraryFolders}
                >
                  恢复
                  {folders.filter((folder) => folderLayout[folder.id]?.showInLibrary === false).length}
                </button>
              ) : null}
              <button
                type="button"
                className="linkish"
                title="在灵犀中新建分类（不在来源磁盘上建目录）"
                onClick={onCreateFolder}
              >
                +
              </button>
            </>
          }
        >
        {folders.length === 0 ? (
          <div className="nav-hint">记在灵犀里，不会改动外置卷 / 本地库 / 中转站</div>
        ) : libraryFolderRows(folders, folderLayout).length === 0 ? (
          <div className="nav-hint">分类都已隐藏，点「恢复」可重新显示</div>
        ) : null}
        {libraryFolderRows(folders, folderLayout).map(({ folder: f, depth }) => (
          <div
            key={f.id}
            className={`nav-row ${viewFolderId === f.id ? "active" : ""}`}
          >
            <a
              className="nav-item"
              href={folderPath(f.id)}
              style={depth ? { paddingLeft: 12 + depth * 14 } : undefined}
              onClick={(e) => spaNav(e, () => openVirtualFolder(f.id))}
            >
              {f.name}
              {f.itemCount ? (
                <span className="nav-count">{f.itemCount}</span>
              ) : null}
            </a>
            <button
              type="button"
              className="nav-tag-apply"
              title="把已选图片虚拟放入灵犀分类（不复制文件）"
              aria-label={`放入 ${f.name}`}
              onClick={() => applyToFolder(f)}
            >
              +
            </button>
            <button
              type="button"
              className="nav-del"
              title="从侧栏隐藏分类（不删除分类，也不删来源文件）"
              aria-label={`隐藏 ${f.name}`}
              onClick={(e) => hideLibraryFolder(f, e)}
            >
              ×
            </button>
          </div>
        ))}
        </NavSection>
        <NavSection
          title="来源"
          open={!!navOpen.source}
          onToggle={() => toggleNav("source")}
        >
        <a
          className={`nav-item ${mode === "browse" && browseKind === "volumes" && !viewFolderId ? "active" : ""}`}
          href={PATHS.volumes}
          onClick={(e) =>
            spaNav(e, () => {
              setMode("browse");
              setBrowseKind("volumes");
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              if (browseKind === "volumes" && browsePath === volumesRoot) {
                refreshBrowse(volumesRoot || VOLUMES_VIRTUAL).catch((err) => setStatus(String(err)));
              } else {
                setBrowsePath(volumesRoot || VOLUMES_VIRTUAL);
              }
            })
          }
        >
          外置卷
        </a>
        <a
          className={`nav-item ${mode === "browse" && browseKind === "local" && !viewFolderId ? "active" : ""}`}
          href={PATHS.local}
          onClick={(e) =>
            spaNav(e, () => {
              setMode("browse");
              setBrowseKind("local");
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              if (browseKind === "local" && browsePath === localRoot) {
                refreshBrowse(localRoot || LOCAL_VIRTUAL).catch((err) => setStatus(String(err)));
              } else {
                setBrowsePath(localRoot || LOCAL_VIRTUAL);
              }
            })
          }
        >
          本地库
        </a>
        <a
          className={`nav-item ${mode === "browse" && browseKind === "hub" && !viewFolderId ? "active" : ""}`}
          href={PATHS.hub}
          onClick={(e) =>
            spaNav(e, () => {
              setMode("browse");
              setBrowseKind("hub");
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              if (browseKind === "hub" && (browsePath === hubRoot || (!hubRoot && !browsePath))) {
                refreshBrowse(hubRoot || null).catch((err) => setStatus(String(err)));
              } else {
                setBrowsePath(hubRoot || null);
              }
            })
          }
        >
          中转站
        </a>
        <a
          className={`nav-item ${mode === "subscribed" && !viewFolderId ? "active" : ""}`}
          href={PATHS.subscribed}
          onClick={(e) =>
            spaNav(e, () => {
              setMode("subscribed");
              setSourceFilterId(null);
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              setColorFilter(null);
              setStatus("");
            })
          }
        >
          订阅源
        </a>
        <a
          className={`nav-item ${mode === "collected" && !viewFolderId ? "active" : ""}`}
          href={PATHS.collected}
          onClick={(e) =>
            spaNav(e, () => {
              setShowLinkedFolders(false);
              setMode("collected");
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              setPickedGen(null);
              setFolderId(null);
              setTagFilter(null);
              setColorFilter(null);
              setQuery("");
              setStatus("");
              console.info("[inspirex]", { event: "library_source", source: "collect" });
            })
          }
        >
          收藏
        </a>
        <a
          className={`nav-item ${mode === "created" && !viewFolderId ? "active" : ""}`}
          href={PATHS.created}
          onClick={(e) =>
            spaNav(e, () => {
              setMode("created");
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              setFolderId(null);
              setColorFilter(null);
              setStatus("");
            })
          }
        >
          AI作品
        </a>
        </NavSection>

        {mode === "browse" ? (
          <>
            <NavSection
              title={browseKind === "local" || browseKind === "volumes" ? "索引目录" : "常用"}
              open={!!navOpen.index}
              onToggle={() => toggleNav("index")}
              actions={
                <button
                  type="button"
                  className="linkish"
                  title={
                    browseKind === "local" || browseKind === "volumes"
                      ? "绑定要索引的文件夹"
                      : "追加要展示的文件夹"
                  }
                  onClick={onAddDisplayFolder}
                >
                  +
                </button>
              }
            >
            {suggestedVisible.map((p) => {
              const indexed =
                (browseKind === "local" && localRoots.some((r) => r.path === p.path)) ||
                (browseKind === "volumes" && volumeRoots.some((r) => r.path === p.path));
              return (
              <div
                key={p.path}
                className={`nav-row ${browsePath === p.path ? "active" : ""}`}
              >
                <a
                  className="nav-item"
                  href={toHref({
                    mode: "browse",
                    browseKind: volumeRoots.some(
                      (r) =>
                        p.path === r.path ||
                        p.path.startsWith(`${r.path.replace(/\/$/, "")}/`),
                    )
                      ? "volumes"
                      : hubRoot &&
                          (p.path === hubRoot ||
                            p.path.startsWith(`${hubRoot.replace(/\/$/, "")}/`))
                        ? "hub"
                        : "local",
                    viewFolderId: null,
                    browsePath: p.path,
                    tagFilter: null,
                    colorFilter: null,
                  })}
                  onClick={(e) => {
                    spaNav(e, () => {
                      setViewFolderId(null);
                      setTagFilter(null);
                      if (volumeRoots.some((r) => p.path === r.path || p.path.startsWith(r.path.replace(/\/$/, "") + "/"))) {
                        setBrowseKind("volumes");
                      } else if (hubRoot && (p.path === hubRoot || p.path.startsWith(hubRoot.replace(/\/$/, "") + "/"))) {
                        setBrowseKind("hub");
                      } else {
                        setBrowseKind("local");
                      }
                      setBrowsePath(p.path);
                    });
                  }}
                >
                  {p.name}
                </a>
                <button
                  type="button"
                  className="nav-del"
                  title={indexed ? "解除索引（不删原文件）" : "从侧栏隐藏（不删原文件）"}
                  aria-label={`隐藏 ${p.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (browseKind === "local" && localRoots.some((r) => r.path === p.path)) {
                      unbindIndex("local", p.path, p.name).catch(() => undefined);
                      return;
                    }
                    if (browseKind === "volumes" && volumeRoots.some((r) => r.path === p.path)) {
                      unbindIndex("volumes", p.path, p.name).catch(() => undefined);
                      return;
                    }
                    hideFromSidebar(p.path, p.name);
                  }}
                >
                  ×
                </button>
              </div>
              );
            })}
            </NavSection>
          </>
        ) : null}

        {mode === "browse" ? (
          <>
            {!sourceNavRoot && !tagFilter && browseKind !== "local" && browseKind !== "volumes" ? (
              <>
                <NavSection
                  title={browseKind === "hub" ? "中转站目录" : "已挂载"}
                  open={!!navOpen.mount}
                  onToggle={() => toggleNav("mount")}
                  actions={
                    sidebarHidden.size > 0 ? (
                      <button
                        type="button"
                        className="linkish linkish-sm"
                        title="恢复侧栏已隐藏项"
                        onClick={restoreSidebarHidden}
                      >
                        恢复{sidebarHidden.size}
                      </button>
                    ) : null
                  }
                >
                {visibleBrowseFolders.map((f) => (
                  <div
                    key={f.path}
                    className={`nav-row ${browsePath === f.path ? "active" : ""}`}
                  >
                    <a
                      className="nav-item"
                      href={toHref({
                        mode: "browse",
                        browseKind,
                        viewFolderId: null,
                        browsePath: f.path,
                        tagFilter: null,
                        colorFilter: null,
                      })}
                      onClick={(e) =>
                        spaNav(e, () => {
                          setViewFolderId(null);
                          setTagFilter(null);
                          setBrowsePath(f.path);
                        })
                      }
                    >
                      {f.name}
                    </a>
                    <button
                      type="button"
                      className="nav-del"
                      title="从侧栏隐藏（不删原文件）"
                      aria-label={`隐藏 ${f.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        hideFromSidebar(f.path, f.name);
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
                </NavSection>
              </>
            ) : null}
            {sourceNavRoot && listing?.parent && !tagFilter ? (
              <a
                className="nav-item"
                href={toHref({
                  mode: "browse",
                  browseKind,
                  viewFolderId: null,
                  browsePath: listing.parent,
                  tagFilter: null,
                  colorFilter: null,
                })}
                onClick={(e) =>
                  spaNav(e, () => {
                    setViewFolderId(null);
                    setTagFilter(null);
                    setPhotosPerson(null);
                    setPhotosPlace(null);
                    setBrowsePath(listing.parent!);
                  })
                }
              >
                ↑ 上级
              </a>
            ) : null}
            {isPhotosLibraryPath(browsePath) ? (
              <>
                <div className="nav-label">
                  人物
                  {photosPerson ? (
                    <button
                      type="button"
                      className="linkish linkish-sm"
                      title="清除人物筛选"
                      onClick={() => setPhotosPerson(null)}
                    >
                      清除
                    </button>
                  ) : null}
                </div>
                {!photosTaxonomy?.available ? (
                  <div className="nav-hint">
                    {photosTaxonomy?.detail
                      ? "无法读取系统相册归类（需完全磁盘访问）"
                      : "读取系统相册人物…"}
                  </div>
                ) : photosTaxonomy.people.length === 0 ? (
                  <div className="nav-hint">暂无已命名人物</div>
                ) : (
                  photosTaxonomy.people.slice(0, 40).map((p) => (
                    <button
                      key={`person-${p.name}`}
                      type="button"
                      className={`nav-item ${photosPerson === p.name ? "active" : ""}`}
                      onClick={() => {
                        setTagFilter(null);
                        setPhotosPlace(null);
                        setPhotosPerson((cur) => (cur === p.name ? null : p.name));
                      }}
                    >
                      {p.name}
                      <span className="nav-count">{p.count}</span>
                    </button>
                  ))
                )}
                <div className="nav-label">
                  地点
                  {photosPlace ? (
                    <button
                      type="button"
                      className="linkish linkish-sm"
                      title="清除地点筛选"
                      onClick={() => setPhotosPlace(null)}
                    >
                      清除
                    </button>
                  ) : null}
                </div>
                {!photosTaxonomy?.available ? (
                  <div className="nav-hint">地点依赖相册 GPS</div>
                ) : photosTaxonomy.places.length === 0 ? (
                  <div className="nav-hint">暂无地点</div>
                ) : (
                  photosTaxonomy.places.slice(0, 40).map((p) => (
                    <button
                      key={`place-${p.name}`}
                      type="button"
                      className={`nav-item ${photosPlace === p.name ? "active" : ""}`}
                      onClick={() => {
                        setTagFilter(null);
                        setPhotosPerson(null);
                        setPhotosPlace((cur) => (cur === p.name ? null : p.name));
                      }}
                    >
                      {p.name}
                      <span className="nav-count">{p.count}</span>
                    </button>
                  ))
                )}
              </>
            ) : null}
          </>
        ) : null}
            <NavSection
              title="标签"
              open={!!navOpen.tag}
              onToggle={() => toggleNav("tag")}
              actions={
                <>
                  {hiddenFinderTags.size > 0 ? (
                    <button
                      type="button"
                      className="linkish linkish-sm"
                      title="恢复已从边栏移除的标签"
                      onClick={restoreSidebarHidden}
                    >
                      恢复{hiddenFinderTags.size}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="linkish"
                    title="新建标签"
                    onClick={onCreateTag}
                  >
                    +
                  </button>
                </>
              }
            >
            {visibleFinderTags.map((t) => {
              const isCustom = customFinderTags.some((c) => c.name === t.name);
              return (
                <div
                  key={t.name}
                  className={`nav-row ${tagFilter === t.name ? "active" : ""}`}
                >
                  <button
                    type="button"
                    className="nav-item nav-tag"
                    onClick={() => {
                      setViewFolderId(null);
                      setTagFilter((cur) => (cur === t.name ? null : t.name));
                      setFolderId(null);
                      setColorFilter(null);
                    }}
                  >
                    <span
                      className="tag-dot"
                      style={{ background: t.hex }}
                      title={isCustom ? "点击切换颜色（与 Finder 色板相同）" : t.name}
                      onClick={
                        isCustom
                          ? (e) => {
                              e.stopPropagation();
                              cycleFinderTagColor(t.name);
                            }
                          : undefined
                      }
                    />
                    {t.name}
                  </button>
                  <button
                    type="button"
                    className="nav-tag-apply"
                    title="贴到已选 / 当前素材"
                    aria-label={`给已选文件加上 ${t.name}`}
                    onClick={() => applyFinderTagToSelection(t)}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className="nav-del"
                    title="从边栏移除（不删文件上的标签）"
                    aria-label={`从边栏移除 ${t.name}`}
                    onClick={() => hideFinderTag(t.name)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
            </NavSection>
        </>
        ) : sidebarModule === "subscribe" ? (
          <SubscribeView slot="sidebar" {...subscribeProps} />
        ) : sidebarModule === "cloud" ? (
          <CloudView
            slot="sidebar"
            cloudPath={cloudPath}
            collections={cloudCollections}
            items={cloudItems}
            album={cloudAlbum}
            ready={cloudReady}
            busy={busy}
            pickedPath={picked?.path ?? null}
            selectedPaths={browseSelected}
            onAlbum={setCloudAlbum}
            onCreate={(name) => void createCloudCollection(name)}
            onRename={(id, name) => void renameCloudCollection(id, name)}
            onDelete={(id) => void deleteCloudCollection(id)}
            onAssign={(id) => void assignCloud(id)}
            onPick={(item) => {
              setSelected(null);
              setPicked(item);
            }}
            onToggle={(path) => {
              setBrowseSelected((prev) => {
                const next = new Set(prev);
                if (next.has(path)) next.delete(path);
                else next.add(path);
                return next;
              });
            }}
            dropCollectionId={cloudDropId}
            onCollectionDragOver={setCloudDropId}
            onCollectionDragLeave={(id) => setCloudDropId((current) => (current === id ? "" : current))}
            onCollectionDrop={dropOnCloudCollection}
          />
        ) : sidebarModule === "life" ? (
          <LifeView
            slot="sidebar"
            collections={lifeCollections}
            items={lifeItems}
            album={lifeAlbum}
            ready={lifeReady}
            busy={busy}
            pickedPath={picked?.path ?? null}
            selectedPaths={browseSelected}
            onAlbum={setLifeAlbum}
            onCreate={(name) => void createLifeCollection(name)}
            onRename={(id, name) => void renameLifeCollection(id, name)}
            onDelete={(id) => void deleteLifeCollection(id)}
            onAssign={(id) => void assignLife(id)}
            onPick={(item) => {
              setSelected(null);
              setPicked(item);
            }}
            onToggle={(path) => {
              setBrowseSelected((prev) => {
                const next = new Set(prev);
                if (next.has(path)) next.delete(path);
                else next.add(path);
                return next;
              });
            }}
            dropCollectionId={lifeDropId}
            onCollectionDragOver={setLifeDropId}
            onCollectionDragLeave={(id) => setLifeDropId((current) => (current === id ? "" : current))}
            onCollectionDrop={dropOnLifeCollection}
          />
        ) : sidebarModule === "collect" ? (
          <CollectView
            slot="sidebar"
            archiveCount={collects.length}
            groups={collectGroups}
            sourceKey={collectSource}
            onSelectSource={setCollectSource}
            url={collectUrl}
            onUrl={setCollectUrl}
            busy={busy}
            onSubmit={() => void onCollect()}
            cards={collectCards}
            selectedId={selected?.id ?? null}
            selectedIds={libSelected}
            onCardPointerDown={onCollectCardPointerDown}
            onCardPointerMove={onLibCardPointerMove}
            onCardPointerUp={onCollectCardPointerUp}
            onCardPointerCancel={onLibCardPointerCancel}
          />
        ) : (
          <GenerateScreen slot="sidebar" {...generateProps} />
        )}
        </div>
        <a
          className={`nav-item sidebar-settings ${mode === "settings" ? "active" : ""}`}
          href={PATHS.settings}
          onClick={(e) =>
            spaNav(e, () => {
              setMode("settings");
              setViewFolderId(null);
              setSelected(null);
              setPicked(null);
              setPickedGen(null);
              setStatus("");
            })
          }
        >
          设置
        </a>
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="侧栏宽度"
          aria-valuemin={SIDEBAR_WIDTH_MIN}
          aria-valuemax={SIDEBAR_WIDTH_MAX}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          title="拖动调整宽度，双击恢复"
          onPointerDown={onSidebarResizeDown}
          onPointerMove={onSidebarResizeMove}
          onPointerUp={onSidebarResizeUp}
          onPointerCancel={onSidebarResizeUp}
          onDoubleClick={() => commitSidebarWidth(SIDEBAR_WIDTH_DEFAULT)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") commitSidebarWidth(sidebarWidthRef.current + 16);
            else if (e.key === "ArrowLeft") commitSidebarWidth(sidebarWidthRef.current - 16);
            else if (e.key === "Home") commitSidebarWidth(SIDEBAR_WIDTH_MIN);
            else if (e.key === "End") commitSidebarWidth(SIDEBAR_WIDTH_MAX);
            else return;
            e.preventDefault();
          }}
        />
      </aside>

      <main className="main" ref={mainRef} style={mainStyle}>
        <header className="toolbar">
          <nav className="module-tabs" aria-label="一级模块">
            <a
              className={`module-tab ${currentModule === "library" ? "active" : ""}`}
              href={libraryModuleHref}
              onClick={goLibraryModule}
            >
              素材库
            </a>
            <a
              className={`module-tab ${currentModule === "organize" ? "active" : ""}`}
              href={organizeHref}
              onClick={goOrganizeModule}
            >
              整理
            </a>
            <a
              className={`module-tab ${currentModule === "subscribe" ? "active" : ""}`}
              href={PATHS.subscribe}
              onClick={goSubscribeModule}
            >
              订阅
            </a>
            <a
              className={`module-tab ${currentModule === "generate" ? "active" : ""}`}
              href={generateModuleHref}
              onClick={goGenerateModule}
            >
              AI 生图
            </a>
            <a
              className={`module-tab ${currentModule === "collect" ? "active" : ""}`}
              href={PATHS.collect}
              onClick={goCollectModule}
            >
              收藏
            </a>
            <a
              className={`module-tab ${currentModule === "cloud" ? "active" : ""}`}
              href={PATHS.cloud}
              onClick={goCloudModule}
            >
              云盘
            </a>
            <a
              className={`module-tab ${currentModule === "life" ? "active" : ""}`}
              href={PATHS.life}
              onClick={goLifeModule}
            >
              LIFE
            </a>
          </nav>
          {viewFolderId ? (
            <div className="crumbs">
              <a
                className="crumb"
                href={toHref({
                  mode,
                  browseKind,
                  viewFolderId: null,
                  browsePath,
                  tagFilter: null,
                  colorFilter: null,
                })}
                onClick={(e) => spaNav(e, () => setViewFolderId(null))}
              >
                返回
              </a>
              <span className="crumb-sep">/</span>
              <span className="crumb">
                {folders.find((f) => f.id === viewFolderId)?.name ?? "分类"}
              </span>
            </div>
          ) : mode === "browse" ? (
            <div className="crumbs">
              {crumb.map((c, i) => (
                <span key={c.path}>
                  {i > 0 ? <span className="crumb-sep">/</span> : null}
                  <a
                    className="crumb"
                    href={toHref({
                      mode: "browse",
                      browseKind,
                      viewFolderId: null,
                      browsePath: c.path,
                      tagFilter: null,
                      colorFilter: null,
                    })}
                    onClick={(e) =>
                      spaNav(e, () => {
                        setTagFilter(null);
                        setViewFolderId(null);
                        setBrowsePath(c.path);
                      })
                    }
                  >
                    {c.name}
                  </a>
                </span>
              ))}
            </div>
          ) : null}
          <div className="toolbar-bar">
          {viewFolderId ? null : mode === "settings" ? (
            <div className="search-row">
              <div className="panel-title">设置</div>
            </div>
          ) : mode === "organize" ? (
            <div className="search-row search-row-actions">
              <MediaSearch
                query={query}
                onQuery={setQuery}
                onSubmit={() => void onSearch()}
                busy={busy}
                placeholder={
                  useClip
                    ? `以文搜图（${info?.aiMockMode === false ? "本地 CLIP" : "Mock CLIP"}）…`
                    : "文件名 / 标签全文搜索…"
                }
                useClip={useClip}
                onUseClip={setUseClip}
                submitLabel="搜索"
              />
              <button
                type="button"
                onClick={openBatchTag}
                disabled={busy}
                title="给已勾选的图片和视频贴上素材库侧栏里的标签"
              >
                批量标签
              </button>
              <button type="button" className="primary" onClick={() => void refreshOrganize()} disabled={busy}>
                {organizeAction === "rules" ? "整理中…" : "批量整理"}
              </button>
              <button type="button" onClick={openAiTag} disabled={busy || aiTag?.phase === "run"}>
                {organizeAction === "ai" ? "打标中…" : "AI打标"}
              </button>
              <button
                type="button"
                onClick={toggleLibraryConceal}
                disabled={busy}
                title={
                  concealLabel === "显示"
                    ? "让已勾选的图片重新出现在素材库"
                    : "从素材库隐藏已勾选的图片，整理里仍保留"
                }
              >
                {concealLabel}
              </button>
            </div>
          ) : mode === "cloud" ? (
            <div className="search-row search-row-actions">
              <MediaSearch
                query={query}
                onQuery={setQuery}
                onSubmit={() => void onSearch()}
                busy={busy}
                placeholder="按文件名筛选云盘…"
                useClip={false}
                onUseClip={setUseClip}
                submitLabel="筛选"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  refreshCloud().catch((e) => setStatus(String(e)));
                }}
              >
                刷新
              </button>
            </div>
          ) : mode === "life" ? (
            <div className="search-row search-row-actions">
              <MediaSearch
                query={query}
                onQuery={setQuery}
                onSubmit={() => void onSearch()}
                busy={busy}
                placeholder={
                  useClip
                    ? `以文搜图（${info?.aiMockMode === false ? "本地 CLIP" : "Mock CLIP"}）…`
                    : "文件名 / 标签全文搜索…"
                }
                useClip={useClip}
                onUseClip={setUseClip}
                submitLabel="搜索"
              />
            </div>
          ) : mode === "collect" ? (
            <div className="search-row search-row-actions">
              <MediaSearch
                query={query}
                onQuery={setQuery}
                onSubmit={() => void onSearch()}
                busy={busy}
                placeholder={
                  useClip
                    ? `以文搜图（${info?.aiMockMode === false ? "本地 CLIP" : "Mock CLIP"}）…`
                    : "文件名 / 标签全文搜索…"
                }
                useClip={useClip}
                onUseClip={setUseClip}
                submitLabel="搜索"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  refreshCollect().catch((e) => setStatus(String(e)));
                }}
              >
                刷新
              </button>
            </div>
          ) : mode === "subscribe" || (mode === "generate" && generateView !== "created") ? (
            <div className={`search-row${generateView === "prompt" && mode === "generate" ? "" : " search-row-actions"}`}>
              <MediaSearch
                query={query}
                onQuery={setQuery}
                onSubmit={() => void onSearch()}
                busy={busy}
                placeholder={
                  mode === "generate" && generateView === "prompt"
                    ? "搜索提示词…"
                    : useClip
                      ? `以文搜图（${info?.aiMockMode === false ? "本地 CLIP" : "Mock CLIP"}）…`
                      : "文件名 / 标签全文搜索…"
                }
                useClip={useClip}
                onUseClip={setUseClip}
                submitLabel="搜索"
              />
              {mode === "generate" && generateView === "prompt" ? (
                <div className="panel-title">
                  {promptCategoryId
                    ? promptCategories.find((c) => c.id === promptCategoryId)?.name ?? "常用 prompt"
                    : "常用 prompt"}
                </div>
              ) : null}
              {mode === "subscribe" ? (
                <>
                  <button
                    type="button"
                    aria-pressed={sourceFormOpen}
                    onClick={() => setSourceFormOpen((open) => !open)}
                  >
                    配置
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      refreshSources().catch((e) => setStatus(String(e)));
                      refreshSubscribeResults(sourceFilterId).catch((e) => setStatus(String(e)));
                    }}
                    disabled={busy}
                  >
                    刷新
                  </button>
                </>
              ) : generateView === "prompt" ? (
                <>
                  {promptFormOpen ? (
                    <button type="button" onClick={resetPromptForm}>
                      取消
                    </button>
                  ) : null}
                  <button type="button" onClick={() => void onSyncVprompt(false)} disabled={busy}>
                    同步片库
                  </button>
                  {vpromptStatus?.ready ? null : (
                    <button type="button" onClick={() => void onBindVprompt()} disabled={busy}>
                      绑定片库
                    </button>
                  )}
                  <button type="button" className="primary" onClick={openAddPromptForm}>
                    添加
                  </button>
                </>
              ) : generateView === "generate" ? (
                <>
                  <button
                    type="button"
                    onClick={() => refreshGenerateResults(genFilterId)}
                    disabled={busy}
                  >
                    刷新结果
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !importableJob}
                    onClick={() => onImportGen()}
                  >
                    入库
                  </button>
                </>
              ) : null}
            </div>
          ) : (
            <div className="search-row">
              {mode === "browse" ? (
                <>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && onSearch()}
                    placeholder="筛选当前目录文件名…"
                  />
                  <button type="button" onClick={onSearch} disabled={busy}>
                    筛选
                  </button>
                </>
              ) : (
                <MediaSearch
                  query={query}
                  onQuery={setQuery}
                  onSubmit={() => void onSearch()}
                  busy={busy}
                  placeholder={
                    useClip
                      ? `以文搜图（${info?.aiMockMode === false ? "本地 CLIP" : "Mock CLIP"}）…`
                      : "文件名 / 标签全文搜索…"
                  }
                  useClip={useClip}
                  onUseClip={setUseClip}
                  submitLabel="搜索"
                />
              )}
              {mode === "library" ? (
                <div className="search-row-end">
                  <button
                    type="button"
                    className="primary"
                    onClick={openLinkedFolderFilter}
                    disabled={busy}
                    title="按已经关联的文件夹筛选"
                  >
                    {linkedFolderFilter ? `筛选 ${linkedFolderFilter.length}` : "筛选"}
                  </button>
                  <button type="button" onClick={onAddDisplayFolder} disabled={busy} title="查看已关联文件夹，并可继续追加">
                    追加文件夹
                  </button>
                </div>
              ) : inCreated ? (
                <button
                  type="button"
                  onClick={() => refreshCreatedResults().catch((e) => setStatus(String(e)))}
                  disabled={busy}
                >
                  刷新
                </button>
              ) : inSubscribed ? (
                <>
                  {sourceFilterId ? (
                    <button type="button" onClick={() => setSourceFilterId(null)} disabled={busy}>
                      全部
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => refreshSubscribeResults(sourceFilterId).catch((e) => setStatus(String(e)))}
                    disabled={busy}
                  >
                    刷新
                  </button>
                </>
              ) : inCollected ? (
                <button
                  type="button"
                  onClick={() => refreshCollectedShelf().catch((e) => setStatus(String(e)))}
                  disabled={busy}
                >
                  刷新
                </button>
              ) : (
                <>
                  {browseKind === "hub" ? (
                    <>
                      <button
                        type="button"
                        className="primary"
                        onClick={onCopyIntoHub}
                        disabled={busy || !hubBound}
                        title="复制图片到云同步文件夹，其他设备可见"
                      >
                        存入
                      </button>
                      <button
                        type="button"
                        onClick={onBindHub}
                        disabled={busy}
                        title="绑定 iCloud / Dropbox 等已同步的文件夹"
                      >
                        {hubBound ? "更换绑定" : "绑定文件夹"}
                      </button>
                    </>
                  ) : hubBound && browseSelected.size > 0 ? (
                    <button
                      type="button"
                      onClick={() => copyIntoHubFromPaths([...browseSelected])}
                      disabled={busy}
                      title="把已选图片复制到中转站，云盘会同步到其他设备"
                    >
                      复制到中转站
                    </button>
                  ) : null}
                  <button type="button" onClick={onAddDisplayFolder} disabled={busy} title={browseKind === "local" || browseKind === "volumes" ? "绑定文件夹到当前来源（可多个，只索引不复制）" : "把文件夹加到侧栏常用"}>
                    追加文件夹
                  </button>
                  <button
                    type="button"
                    onClick={() => refreshBrowse(browsePath)}
                    disabled={busy}
                  >
                    刷新
                  </button>
                </>
              )}
            </div>
          )}
            <div className="toolbar-note">
              <div className="meta">{headerMeta}</div>
              {status && status !== headerMeta ? <div className="status">{status}</div> : null}
            </div>
          </div>
          {pathAsk ? (
            <div className="path-ask">
              <input
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && onConfirmPathAsk()}
                placeholder={
                  pathAsk === "prompt-image"
                    ? "参考图绝对路径"
                    : "文件绝对路径，逗号或换行分隔"
                }
                autoFocus
              />
              <button type="button" className="primary" onClick={onConfirmPathAsk} disabled={busy}>
                确定
              </button>
              <button
                type="button"
                onClick={() => {
                  setPathAsk(null);
                  setStatus("");
                }}
              >
                取消
              </button>
            </div>
          ) : null}
        </header>

        {viewFolderId ? (
          <section className="grid">
            {shownFolderMedia.length === 0 && shownFolderAssets.length === 0 ? (
              <div className="empty">
                <p>这个分类还是空的。</p>
                <p className="hint">
                  勾选图片后点侧栏分类旁的 +，即可虚拟放入（不复制、不移动原文件）。
                </p>
              </div>
            ) : (
              <>
                {shownFolderMedia.map((m) => (
                  <div
                    key={m.path}
                    data-pick-kind="path"
                    data-pick-id={m.path}
                    className={`card ${picked?.path === m.path ? "card-active" : ""} ${browseSelected.has(m.path) ? "card-selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="card-remove"
                      title="从分类移出（不删原文件）"
                      aria-label={`移出 ${m.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFromFolder({ path: m.path });
                      }}
                    >
                      ×
                    </button>
                    <button
                      type="button"
                      className="card-body"
                      onClick={() => setPicked(m)}
                    >
                      <ExternalThumb item={m} />
                      <div className="card-meta">
                        <span className="name">{m.name}</span>
                        <span className="badge">链接</span>
                      </div>
                    </button>
                  </div>
                ))}
                {shownFolderAssets.map((a) => (
                  <div
                    key={a.id}
                    data-pick-kind="asset"
                    data-pick-id={a.id}
                    className={`card ${selected?.id === a.id ? "card-active" : ""} ${libSelected.has(a.id) ? "card-selected" : ""}`}
                    style={{ borderColor: a.dominantColor || "transparent" }}
                  >
                    <button
                      type="button"
                      className="card-remove"
                      title="从分类移出（不删原文件）"
                      aria-label={`移出 ${a.filename}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFromFolder({ assetId: a.id });
                      }}
                    >
                      ×
                    </button>
                    <button
                      type="button"
                      className="card-body"
                      onPointerDown={(e) => onLibCardPointerDown(a, e)}
                      onPointerMove={onLibCardPointerMove}
                      onPointerUp={() => onLibCardPointerUp(a)}
                      onPointerCancel={onLibCardPointerCancel}
                      title="单击详情 · 拖动可拖出"
                    >
                      <RatioThumb
                        src={libraryRoot ? assetThumbSrc(libraryRoot, a, gridThumbSide) : null}
                        alt={a.filename}
                        cacheKey={a.id}
                        width={a.width}
                        height={a.height}
                        background={a.dominantColor || undefined}
                      />
                      <div className="card-meta">
                        <span className="name">{a.filename}</span>
                        <span className="badge">库</span>
                      </div>
                    </button>
                  </div>
                ))}
              </>
            )}
          </section>
        ) : mode === "browse" ? (
          <section
            className={`grid ${browseKind === "hub" ? "hub-drop" : ""}`}
            onDragOver={
              browseKind === "hub" && hubBound
                ? (e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "copy";
                  }
                : undefined
            }
            onDrop={browseKind === "hub" && hubBound ? onHubDrop : undefined}
          >
            {browseKind === "hub" && !hubBound ? (
              <div className="empty">
                <p>绑定一个云同步文件夹作为中转站</p>
                <p className="hint">
                  用 iCloud、Dropbox、OneDrive 等已在多台电脑同步的目录。图片存入后由云盘同步，灵犀不另建云服务。
                </p>
                <button type="button" className="primary" onClick={onBindHub} disabled={busy}>
                  选择文件夹
                </button>
                {hubSuggestions.length > 0 ? (
                  <div className="hub-suggest">
                    {hubSuggestions.map((s) => (
                      <button
                        key={s.path}
                        type="button"
                        onClick={() => bindHubFromPath(s.path)}
                        disabled={busy}
                        title={s.path}
                      >
                        使用 {s.name}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : browseError && !listing ? (
              <div className="empty">
                <p>无法连接{sourceLabel}</p>
                <p className="hint">{browseError}</p>
                <p className="hint">{browsePath ?? browseRoot}</p>
                <button
                  type="button"
                  className="primary"
                  onClick={() => refreshBrowse(browsePath ?? browseRoot)}
                  disabled={busy}
                >
                  重试
                </button>
                {browseKind === "hub" ? (
                  <button type="button" onClick={onBindHub} disabled={busy}>
                    更换绑定
                  </button>
                ) : null}
              </div>
            ) : !listing ? (
              <div className="empty">
                <p>正在连接{sourceLabel}…</p>
                <p className="hint">{browsePath ?? browseRoot}</p>
              </div>
            ) : visibleBrowseFolders.length === 0 && visibleBrowseMedia.length === 0 ? (
              <div className="empty">
                <p>
                  {tagFilter
                    ? `没有带「${tagFilter}」标签的图片/视频。`
                    : sourceNavRoot
                      ? "此目录下没有图片/视频（可能是空文件夹）。"
                      : browseKind === "local"
                        ? localRoots.length === 0
                          ? "还没有绑定索引目录。"
                          : "本机索引目录下没有可显示的内容。"
                        : browseKind === "volumes"
                          ? volumeRoots.length === 0
                            ? "还没有绑定外置卷索引。"
                            : "外置卷索引目录下没有可显示的内容。"
                        : browseKind === "hub"
                          ? "中转站还是空的。"
                          : "未检测到外接存储。"}
                </p>
                <p className="hint">
                  {tagFilter
                    ? "勾选文件后点侧栏标签旁的 +，即可像 Finder 一样贴上标签。"
                    : sourceNavRoot
                      ? "只展示来源文件，不另存副本。标签在左侧，与 Finder 相同。"
                      : browseKind === "local"
                        ? "点右上角「追加文件夹」，绑定照片、图片、影片等本机目录。只做索引，不复制原文件。"
                        : browseKind === "volumes"
                          ? "点右上角「追加文件夹」，绑定移动硬盘或 U 盘上的素材目录。只做索引，不复制原文件。"
                        : browseKind === "hub"
                          ? "点「存入」或把图片拖进这里，云盘会同步到其他设备。"
                          : "插入 U 盘、移动硬盘或挂载网络卷后点刷新。"}
                </p>
                {browseKind === "hub" && !tagFilter ? (
                  <button type="button" className="primary" onClick={onCopyIntoHub} disabled={busy}>
                    存入图片
                  </button>
                ) : null}
                {(browseKind === "local" || browseKind === "volumes") && !tagFilter ? (
                  <button type="button" className="primary" onClick={onAddDisplayFolder} disabled={busy}>
                    追加文件夹
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {visibleBrowseFolders.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    className="card folder-card"
                    onClick={() => {
                      setTagFilter(null);
                      setBrowsePath(f.path);
                    }}
                  >
                    <div className="thumb folder-thumb">文件夹</div>
                    <div className="card-meta">
                      <span className="name">{f.name}</span>
                      <span className="badge">DIR</span>
                    </div>
                  </button>
                ))}
                {visibleBrowseMedia.map((m) => (
                  <div
                    key={m.path}
                    data-pick-kind="path"
                    data-pick-id={m.path}
                    className={`card ${picked?.path === m.path ? "card-active" : ""} ${browseSelected.has(m.path) ? "card-selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="card-check"
                      title="勾选 / 取消"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (e.shiftKey) {
                          selectBrowseRange(m.path);
                          return;
                        }
                        toggleBrowseSelect(m.path);
                      }}
                    >
                      {browseSelected.has(m.path) ? "✓" : ""}
                    </button>
                    <button
                      type="button"
                      className="card-body"
                      onClick={(e) => onBrowseMediaClick(m, e)}
                    >
                      <ExternalThumb item={m} />
                      <div className="card-meta">
                        <span className="name">{m.name}</span>
                        <span className="badge">{m.kind === "video" ? "VIDEO" : "IMG"}</span>
                      </div>
                    </button>
                  </div>
                ))}
                <LoadMoreTrigger
                  active={Boolean(listing.truncated)}
                  busy={busy}
                  onLoadMore={loadMoreBrowse}
                  label={`滚动加载更多（已 ${listing.media.length}/${listing.totalMedia}）`}
                />
              </>
            )}
          </section>
        ) : mode === "organize" ? (
          <section className="organize-board">
            {organizeInbox || showingAiSubject ? (
              boardAssets.length + boardLinked.length === 0 ? (
                <div className="empty">
                  {organizeInbox ? (
                    <>
                      <p>{assets.length === 0 && organizeLinked.length === 0 ? "还没有可打标的图片。" : "未分类的图片都已写入分类。"}</p>
                      <p className="hint">这里包含入库图片和各来源链接图。未勾选时，AI 打标会处理这一整批，而不是只看当前分组。</p>
                    </>
                  ) : (
                    <>
                      <p>{organizeBucket ? `「${organizeBucket}」里还没有图片。` : "还没有 AI 打标结果。"}</p>
                      <p className="hint">勾选图片后点 AI 打标，确认写入的标签会列在「主体」下。</p>
                    </>
                  )}
                </div>
              ) : (
                <div className="grid">
                  {boardAssets.map((a) => (
                    <div
                      key={a.id}
                      data-pick-kind="asset"
                      data-pick-id={a.id}
                      className={`card ${selected?.id === a.id ? "card-active" : ""} ${libSelected.has(a.id) ? "card-selected" : ""}`}
                      style={{ borderColor: a.dominantColor || "transparent" }}
                    >
                      <button
                        type="button"
                        className="card-check"
                        title="勾选 / 取消（Shift 连选）"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (e.shiftKey) {
                            selectOrganizeRange(a.id, organizeVisibleIds);
                            return;
                          }
                          toggleLibSelect(a.id);
                        }}
                      >
                        {libSelected.has(a.id) ? "✓" : ""}
                      </button>
                      <button
                        type="button"
                        className="card-body"
                        draggable
                        title={`${organizeTagText(a.tags) || a.filename} · 拖到左侧主体分类可标记`}
                        onDragStart={(event) => beginSubjectDrag(event, "asset", a.id)}
                        onDragEnd={() => setSubjectDrop("")}
                        onClick={(e) => {
                          if (e.shiftKey) {
                            selectOrganizeRange(a.id, organizeVisibleIds);
                            return;
                          }
                          openAssetDetail(a);
                        }}
                      >
                        <RatioThumb
                          src={libraryRoot ? assetThumbSrc(libraryRoot, a, gridThumbSide) : null}
                          alt={a.filename}
                          cacheKey={a.id}
                          width={a.width}
                          height={a.height}
                          background={a.dominantColor || undefined}
                          concealed={isHiddenAsset(libraryHidden, a.id)}
                        />
                        <div className="card-meta">
                          <span className="name">{a.filename}</span>
                          <span className="badge">入库</span>
                        </div>
                      </button>
                    </div>
                  ))}
                  {boardLinked.map((item) => (
                    <div
                      key={item.path}
                      data-pick-kind="path"
                      data-pick-id={item.path}
                      className={`card ${picked?.path === item.path ? "card-active" : ""} ${browseSelected.has(item.path) ? "card-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="card-check"
                        title="勾选 / 取消（Shift 连选）"
                        onClick={(e) => {
                          e.stopPropagation();
                          const key = `path:${item.path}`;
                          if (e.shiftKey) {
                            selectOrganizeRange(key, organizeVisibleIds);
                            return;
                          }
                          libAnchorRef.current = key;
                          setBrowseSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.path)) next.delete(item.path);
                            else next.add(item.path);
                            return next;
                          });
                        }}
                      >
                        {browseSelected.has(item.path) ? "✓" : ""}
                      </button>
                      <button
                        type="button"
                        className="card-body"
                        draggable
                        title={`${item.path} · 拖到左侧主体分类可标记`}
                        onDragStart={(event) => beginSubjectDrag(event, "path", item.path)}
                        onDragEnd={() => setSubjectDrop("")}
                        onClick={(e) => {
                          if (e.shiftKey) {
                            selectOrganizeRange(`path:${item.path}`, organizeVisibleIds);
                            return;
                          }
                          setSelected(null);
                          setPicked(item);
                        }}
                      >
                        <ExternalThumb item={item} concealed={isHiddenPath(libraryHidden, item.path)} />
                        <div className="card-meta">
                          <span className="name">{item.name}</span>
                          <span className="badge">链接</span>
                        </div>
                      </button>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <>
                {ruleBoard.boards.map((group) => (
                  <section key={group.label} className="organize-group">
                    <h2>
                      {organizeDim} · {group.label}
                      <span className="nav-count">{group.cards.length}</span>
                    </h2>
                    <div className="grid">
                      {group.cards.map((card) => {
                        const asset = card.asset;
                        if (asset) {
                          return (
                        <div
                          key={asset.id}
                          data-pick-kind="asset"
                          data-pick-id={asset.id}
                          className={`card ${selected?.id === asset.id ? "card-active" : ""} ${libSelected.has(asset.id) ? "card-selected" : ""}`}
                          style={{ borderColor: asset.dominantColor || "transparent" }}
                        >
                          <button
                            type="button"
                            className="card-check"
                            title="勾选 / 取消（Shift 连选）"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (e.shiftKey) {
                                selectOrganizeRange(asset.id, organizeVisibleIds);
                                return;
                              }
                              toggleLibSelect(asset.id);
                            }}
                          >
                            {libSelected.has(asset.id) ? "✓" : ""}
                          </button>
                          <button
                            type="button"
                            className="card-body"
                            draggable
                            title={`${organizeTagText(asset.tags) || asset.filename} · 拖到左侧主体分类可标记`}
                            onDragStart={(event) => beginSubjectDrag(event, "asset", asset.id)}
                            onDragEnd={() => setSubjectDrop("")}
                            onClick={() => openAssetDetail(asset)}
                          >
                            <RatioThumb
                              src={libraryRoot ? assetThumbSrc(libraryRoot, asset, gridThumbSide) : null}
                              alt={asset.filename}
                              cacheKey={asset.id}
                              width={asset.width}
                              height={asset.height}
                              background={asset.dominantColor || undefined}
                              concealed={isHiddenAsset(libraryHidden, asset.id)}
                            />
                            <div className="card-meta">
                              <span className="name">{asset.filename}</span>
                              <span className="badge">
                                {contentTagText(asset.tags)
                                  ? `${group.label} · ${contentTagText(asset.tags)}`
                                  : group.label}
                              </span>
                            </div>
                          </button>
                        </div>
                          );
                        }
                        const item = card.link;
                        if (!item) return null;
                        return (
                          <div
                            key={item.path}
                            data-pick-kind="path"
                            data-pick-id={item.path}
                            className={`card ${picked?.path === item.path ? "card-active" : ""} ${browseSelected.has(item.path) ? "card-selected" : ""}`}
                          >
                            <button
                              type="button"
                              className="card-check"
                              title="勾选 / 取消（Shift 连选）"
                              onClick={(e) => {
                                e.stopPropagation();
                                const key = `path:${item.path}`;
                                if (e.shiftKey) {
                                  selectOrganizeRange(key, organizeVisibleIds);
                                  return;
                                }
                                libAnchorRef.current = key;
                                setBrowseSelected((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.path)) next.delete(item.path);
                                  else next.add(item.path);
                                  return next;
                                });
                              }}
                            >
                              {browseSelected.has(item.path) ? "✓" : ""}
                            </button>
                            <button
                              type="button"
                              className="card-body"
                              draggable
                              title={`${item.path} · 拖到左侧主体分类可标记`}
                              onDragStart={(event) => beginSubjectDrag(event, "path", item.path)}
                              onDragEnd={() => setSubjectDrop("")}
                              onClick={(e) => {
                                if (e.shiftKey) {
                                  selectOrganizeRange(`path:${item.path}`, organizeVisibleIds);
                                  return;
                                }
                                setSelected(null);
                                setPicked(item);
                              }}
                            >
                              <ExternalThumb item={item} concealed={isHiddenPath(libraryHidden, item.path)} />
                              <div className="card-meta">
                                <span className="name">{item.name}</span>
                                <span className="badge">链接 · {group.label}</span>
                              </div>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
                {ruleBoard.boards.length === 0 ? (
                  <div className="empty">
                    <p>这一维还没有可归类的图片。</p>
                  </div>
                ) : null}
              </>
            )}
          </section>
        ) : mode === "cloud" ? (
          <CloudView
            slot="grid"
            cloudPath={cloudPath}
            collections={cloudCollections}
            items={cloudItems}
            album={cloudAlbum}
            ready={cloudReady}
            busy={busy}
            pickedPath={picked?.path ?? null}
            selectedPaths={browseSelected}
            onAlbum={setCloudAlbum}
            onCreate={(name) => void createCloudCollection(name)}
            onRename={(id, name) => void renameCloudCollection(id, name)}
            onDelete={(id) => void deleteCloudCollection(id)}
            onAssign={(id) => void assignCloud(id)}
            onPick={(item) => {
              setSelected(null);
              setPicked(item);
            }}
            onToggle={(path) => {
              setBrowseSelected((prev) => {
                const next = new Set(prev);
                if (next.has(path)) next.delete(path);
                else next.add(path);
                return next;
              });
            }}
            onItemDragStart={beginCloudDrag}
            onItemDragEnd={() => setCloudDropId("")}
            filter={cloudQuery}
          />
        ) : mode === "life" ? (
          <LifeView
            slot="grid"
            collections={lifeCollections}
            items={lifeItems}
            album={lifeAlbum}
            ready={lifeReady}
            busy={busy}
            pickedPath={picked?.path ?? null}
            selectedPaths={browseSelected}
            onAlbum={setLifeAlbum}
            onCreate={(name) => void createLifeCollection(name)}
            onRename={(id, name) => void renameLifeCollection(id, name)}
            onDelete={(id) => void deleteLifeCollection(id)}
            onAssign={(id) => void assignLife(id)}
            onPick={(item) => {
              setSelected(null);
              setPicked(item);
            }}
            onToggle={(path) => {
              setBrowseSelected((prev) => {
                const next = new Set(prev);
                if (next.has(path)) next.delete(path);
                else next.add(path);
                return next;
              });
            }}
            onItemDragStart={beginLifeDrag}
            onItemDragEnd={() => setLifeDropId("")}
            filter={lifeQuery}
          />
        ) : mode === "collect" ? (
          <CollectView
            slot="panel"
            archiveCount={collects.length}
            groups={collectGroups}
            sourceKey={collectSource}
            onSelectSource={setCollectSource}
            url={collectUrl}
            onUrl={setCollectUrl}
            busy={busy}
            onSubmit={() => void onCollect()}
            cards={collectCards}
            selectedId={selected?.id ?? null}
            selectedIds={libSelected}
            onCardPointerDown={onCollectCardPointerDown}
            onCardPointerMove={onLibCardPointerMove}
            onCardPointerUp={onCollectCardPointerUp}
            onCardPointerCancel={onLibCardPointerCancel}
          />
        ) : mode === "settings" ? (
          <SettingsPanel
            onSaved={() => {
              invoke<LibraryInfo>("get_library_info")
                .then(setInfo)
                .catch(() => undefined);
              setStatus("已保存 AI 服务配置");
            }}
          />
        ) : mode === "subscribe" ? (
          <SubscribeView slot="main" {...subscribeProps} />
        ) : mode === "generate" && generateView !== "created" ? (
          <GenerateScreen slot="main" {...generateProps} />
        ) : linkedFoldersView ? (
          <section className="grid">
            {linkedSourceFolders.length === 0 ? (
              <div className="empty">
                <p>还没有关联文件夹。</p>
                <p className="hint">外置卷、本地库、中转站追加的目录会显示在这里。只做索引，不复制原文件。</p>
                <button type="button" className="primary" onClick={onAddDisplayFolder} disabled={busy}>
                  追加文件夹
                </button>
              </div>
            ) : (
              linkedSourceFolders.map((folder) => (
                <button
                  key={`${folder.kind}:${folder.path}`}
                  type="button"
                  className="card folder-card"
                  title={folder.path}
                  onClick={() => {
                    setShowLinkedFolders(false);
                    setMode("browse");
                    setBrowseKind(folder.kind);
                    setViewFolderId(null);
                    setPicked(null);
                    setSelected(null);
                    setTagFilter(null);
                    setQuery("");
                    setBrowsePath(folder.path);
                    console.info("[inspirex]", {
                      event: "library_folder_open",
                      kind: folder.kind,
                      path: folder.path,
                    });
                  }}
                >
                  <div className="thumb folder-thumb">文件夹</div>
                  <div className="card-meta">
                    <span className="name">{folder.name}</span>
                    <span className="badge">{folder.label}</span>
                  </div>
                </button>
              ))
            )}
          </section>
        ) : (
          <section className="grid">
            {(linkedFolderFilter ? libraryShelfMedia.length === 0 : libraryShelfAssets.length === 0 && libraryShelfMedia.length === 0) ? (
              <div className="empty">
                <p>
                  {linkedFolderFilter
                    ? "所选文件夹里没有可显示的图片或视频。"
                    : tagFilter
                    ? `没有带「${tagFilter}」标签的${mode === "generate" && generateView === "created" ? "AI作品" : inCreated ? "AI创作" : inSubscribed ? "订阅图片" : inCollected ? "收藏" : "素材"}。点开一张图，再点标签旁 + 即可贴上。`
                    : inSubscribed
                      ? sourceFilterId
                        ? "这个订阅源还没有入库图片。回到「订阅」拉取，或看全部订阅源。"
                        : "还没有订阅入库的图片。到顶部「订阅」添加 RSS、公开网页或 Pinterest 看板。"
                      : inCollected
                      ? "还没有收藏入库的图片。到顶部「收藏」粘贴一条链接后，会出现在这里和全部素材。"
                      : inCreated
                      ? mode === "generate" && generateView === "created"
                        ? "还没有入库的 AI 作品。在 AI生图 生成并入库后，会出现在这里和全部素材。"
                        : "还没有入库的 AI 创作。在 AI生图 生成并入库后，会出现在这里和全部素材。"
                      : "还没有可展示的图片。外置卷 / 本地库 / 中转站用「追加文件夹」绑定后会显示在这里；订阅和收藏会分成两组出现。"}
                </p>
                {inCreated || inSubscribed || inCollected ? null : (
                <p className="hint">外置卷 / 本地库 / 中转站只链接原文件，不另存副本</p>
                )}
              </div>
            ) : (
              <>
                {libraryShelfMedia.map((m) => (
                  <div
                    key={m.path}
                    data-pick-kind="path"
                    data-pick-id={m.path}
                    className={`card ${picked?.path === m.path ? "card-active" : ""} ${browseSelected.has(m.path) ? "card-selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="card-check"
                      title="勾选 / 取消"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (e.shiftKey) {
                          selectBrowseRange(m.path);
                          return;
                        }
                        toggleBrowseSelect(m.path);
                      }}
                    >
                      {browseSelected.has(m.path) ? "✓" : ""}
                    </button>
                    <button
                      type="button"
                      className="card-body"
                      onClick={(e) => onBrowseMediaClick(m, e)}
                    >
                      <ExternalThumb item={m} />
                      <div className="card-meta">
                        <span className="name">{m.name}</span>
                        <span className="badge">
                          {linkedSourceLabel(m.path, volumeRoots, localRoots, hubRoot, classifyFolders)}
                        </span>
                      </div>
                    </button>
                  </div>
                ))}
                {(mode === "library"
                  ? libraryAssetShelves(linkedFolderFilter ? [] : libraryShelfAssets)
                  : [{ key: "flat", title: "", items: linkedFolderFilter ? [] : libraryShelfAssets }]
                ).map((shelf) => (
                  <div className="grid-shelf-block" key={shelf.key}>
                    {shelf.title ? (
                      <h2 className={`grid-shelf grid-shelf-${shelf.key}`}>
                        {shelf.title}
                        <span className="nav-count">{shelf.items.length}</span>
                      </h2>
                    ) : null}
                    {shelf.items.map((a) => (
                <div
                  key={a.id}
                  data-pick-kind="asset"
                  data-pick-id={a.id}
                  className={`card card-shelf-${inboundShelf(a.sourceKind)} ${selected?.id === a.id ? "card-active" : ""} ${libSelected.has(a.id) ? "card-selected" : ""}`}
                  style={{ borderColor: a.dominantColor || "transparent" }}
                >
                  <button
                    type="button"
                    className="card-check"
                    title="勾选 / 取消"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLibSelect(a.id);
                    }}
                  >
                    {libSelected.has(a.id) ? "✓" : ""}
                  </button>
                  <button
                    type="button"
                    className="card-body"
                    onPointerDown={(e) => onLibCardPointerDown(a, e)}
                    onPointerMove={onLibCardPointerMove}
                    onPointerUp={() => onLibCardPointerUp(a)}
                    onPointerCancel={onLibCardPointerCancel}
                    title="单击详情 · 拖动可拖出到其他应用"
                  >
                    <RatioThumb
                      src={libraryRoot ? assetThumbSrc(libraryRoot, a, gridThumbSide) : null}
                      alt={a.filename}
                      cacheKey={a.id}
                      width={a.width}
                      height={a.height}
                      background={a.dominantColor || undefined}
                    />
                    <div className="card-meta">
                      <span className="name">{a.filename}</span>
                      <span className="badge">
                        {a.sourceKind && a.sourceKind !== "local"
                          ? sourceKindLabel(a.sourceKind)
                          : a.clipStatus}
                      </span>
                    </div>
                  </button>
                </div>
                    ))}
                  </div>
                ))}
                <LoadMoreTrigger
                  active={libraryMediaTruncated}
                  busy={libraryLoadingMore}
                  onLoadMore={loadMoreLibrary}
                  label={`滚动加载更多链接图（已 ${libraryMedia.length}/${libraryMediaTotal}）`}
                />
              </>
            )}
          </section>
        )}

        {selecting ? (
          <div className="selection-bar" role="status">
            <span className="selection-count">
              已选 {browseSelected.size + libSelected.size}
            </span>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  const paths = [...browseSelected];
                  for (const id of libSelected) {
                    paths.push(await invoke<string>("get_asset_abs_path", { assetId: id }));
                  }
                  await archiveToCloud(paths);
                })();
              }}
            >
              存档到云盘
            </button>
            <button type="button" disabled={busy} onClick={() => void addToLife()}>
              加入 LIFE
            </button>
            {mode === "life" && lifeAlbum !== "all" && lifeAlbum !== "inbox" ? (
              <button type="button" disabled={busy} onClick={() => void unassignLife()}>
                移出此合集
              </button>
            ) : null}
            {mode === "cloud" && cloudAlbum !== "all" && cloudAlbum !== "inbox" ? (
              <button type="button" disabled={busy} onClick={() => void unassignCloud()}>
                移出此分类
              </button>
            ) : null}
            {mode === "life" ? (
              <button type="button" disabled={busy} onClick={() => void removeFromLife()}>
                移出 LIFE
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setBrowseSelected(new Set());
                setLibSelected(new Set());
              }}
            >
              取消选择
            </button>
            <span className="selection-hint">
              按住左键拖出选框 · 在图片上先停一下再拖 · Shift 追加 · Esc 取消
            </span>
          </div>
        ) : null}
        {mode === "settings" ? null : (
          <ZoomDock scale={gridScale} onScale={setGridScalePersist} />
        )}
      </main>

      {detailOpen ? (
        <button
          type="button"
          className="detail-backdrop"
          aria-label="关闭详情"
          onClick={closeDetail}
        />
      ) : null}

      {picked ? (
        <aside className="detail">
          <button type="button" className="close" onClick={() => setPicked(null)}>
            关闭
          </button>
          <div className="detail-preview">
            <ExternalThumb item={picked} large />
          </div>
          <h2>{picked.name}</h2>
          <dl>
            <div>
              <dt>类型</dt>
              <dd>{picked.kind}</dd>
            </div>
            <div>
              <dt>大小</dt>
              <dd>{fmtSize(picked.fileSize)}</dd>
            </div>
            <div>
              <dt>路径</dt>
              <dd className="path-dd">{picked.path}</dd>
            </div>
          </dl>
          <div className="finder-tag-block">
            <div className="finder-tag-label">标签</div>
            <div className="finder-tag-row">
              {visibleFinderTags.map((t) => {
                const on = pickedTags.some((p) => p.name === t.name);
                return (
                  <button
                    key={t.name}
                    type="button"
                    className={`finder-tag-chip${on ? " on" : ""}`}
                    title={on ? `去掉「${t.name}」` : `贴上「${t.name}」`}
                    onClick={() => togglePickedTag(t, on)}
                  >
                    <span className="tag-dot" style={{ background: t.hex }} />
                    {t.name}
                  </button>
                );
              })}
              {pickedTags
                .filter((p) => !visibleFinderTags.some((t) => t.name === p.name))
                .map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    className="finder-tag-chip on"
                    title={`去掉「${p.name}」`}
                    onClick={() =>
                      togglePickedTag(
                        {
                          name: p.name,
                          color: p.color,
                          hex: hexForFinderColor(p.color),
                        },
                        true,
                      )
                    }
                  >
                    <span
                      className="tag-dot"
                      style={{ background: hexForFinderColor(p.color) }}
                    />
                    {p.name}
                  </button>
                ))}
            </div>
            <div className="finder-tag-add">
              <input
                value={pickedTagDraft}
                onChange={(e) => setPickedTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addPickedTagByName();
                  }
                }}
                placeholder="新标签，回车贴上"
              />
              <button
                type="button"
                className="primary"
                disabled={!pickedTagDraft.trim()}
                onClick={() => addPickedTagByName()}
              >
                贴上
              </button>
            </div>
            <p className="hint">点色块切换；与 Finder 标签相同，不另存副本。</p>
          </div>
          <div className="detail-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => void archiveToCloud([picked.path])}
            >
              存档到云盘
            </button>
          </div>
        </aside>
      ) : null}

      {selected ? (
        <aside className="detail">
          <button type="button" className="close" onClick={() => setSelected(null)}>
            关闭
          </button>
          <div className="detail-preview" style={{ background: selected.dominantColor || "#ddd" }}>
            {libraryRoot ? (
              <DetailAssetPreview libraryRoot={libraryRoot} asset={selected} />
            ) : null}
          </div>
          <h2 title={collectCardCopy(selected).title}>{collectCardCopy(selected).title}</h2>
          <dl>
            <div>
              <dt>尺寸</dt>
              <dd>
                {selected.width && selected.height
                  ? `${selected.width}×${selected.height}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>主色</dt>
              <dd>
                {selected.dominantColor ? (
                  <button
                    type="button"
                    className="color-chip"
                    style={{ background: selected.dominantColor }}
                    title="按此色搜图"
                    onClick={() => onColorSearch(selected.dominantColor!)}
                  >
                    {selected.dominantColor}
                  </button>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt>来源</dt>
              <dd>{sourceKindLabel(selected.sourceKind)}</dd>
            </div>
            {organizeTagText(selected.tags) ? (
              <div>
                <dt>归类</dt>
                <dd>{organizeTagText(selected.tags)}</dd>
              </div>
            ) : null}
            <div>
              <dt>CLIP</dt>
              <dd>{selected.clipStatus}</dd>
            </div>
            <div>
              <dt>入库</dt>
              <dd>{new Date(selected.createdAt).toLocaleString()}</dd>
            </div>
          </dl>

          <label className="tag-label">
            分类
            <select
              value={selected.folderId || ""}
              onChange={(e) => onMoveFolder(e.target.value || null)}
            >
              <option value="">（未分类）</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>

          <label className="tag-label">
            标签（逗号分隔）
            <input value={tagDraft} onChange={(e) => setTagDraft(e.target.value)} />
          </label>
          <button type="button" className="primary" onClick={onSaveTags}>
            保存标签
          </button>

          <label className="tag-label">
            出处 URL
            <input value={sourceDraft} onChange={(e) => setSourceDraft(e.target.value)} />
          </label>
          <label className="tag-label">
            笔记
            <textarea
              rows={3}
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
            />
          </label>
          <button type="button" onClick={onSaveMeta}>
            保存出处 / 笔记
          </button>

          <div className="detail-actions">
            <button
              type="button"
              className="primary"
              onClick={(e) => onDragAsset(selected, e)}
            >
              拖出到其他 App
            </button>
            <button type="button" onClick={onRevealAsset}>
              Finder 显示
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  const abs = await invoke<string>("get_asset_abs_path", { assetId: selected.id });
                  await archiveToCloud([abs]);
                })();
              }}
            >
              存档到云盘
            </button>
            <button type="button" className="danger" onClick={onDeleteAsset}>
              删除素材
            </button>
          </div>
        </aside>
      ) : null}
      {folderLayoutOpen ? (
        <FolderLayoutDialog
          folders={folders}
          layout={folderLayout}
          onClose={() => setFolderLayoutOpen(false)}
          onSave={(next) => {
            writeFolderLayout(next);
            setFolderLayout(next);
            setFolderLayoutOpen(false);
            setStatus("已保存分类分级");
          }}
          onChanged={async () => {
            await applyOrganizeList();
          }}
        />
      ) : null}
      {batchTagOpen ? (
        <BatchTagDialog
          tags={visibleFinderTags}
          selectedCount={libSelected.size + browseSelected.size}
          busy={busy}
          onCancel={() => setBatchTagOpen(false)}
          onApply={(names) => void applyBatchTags(names)}
        />
      ) : null}
      {aiTag ? (
        <AiTagDialog
          session={aiTag}
          saving={busy && aiTag.phase === "done"}
          onCancel={() => setAiTag(null)}
          onStart={() => void runAiTag()}
          onStop={() => {
            aiTagStopRef.current = true;
          }}
          onClose={() => setAiTag(null)}
          onToggleTag={toggleAiTag}
          onConfirm={() => void confirmAiTag()}
        />
      ) : null}
      {folderFilterDraft ? (
        <LinkedFolderFilterDialog
          rows={folderFilterRows}
          selected={folderFilterDraft}
          busy={busy}
          onChange={setFolderFilterDraft}
          onCancel={() => setFolderFilterDraft(null)}
          onClear={clearLinkedFolderFilter}
          onApply={applyLinkedFolderFilter}
        />
      ) : null}
      {sourceEditor ? (
        <SourceFoldersDialog
          rows={sourceEditor}
          busy={busy}
          onAdd={() => {
            console.info("[inspirex]", { event: "folder_picker_open", purpose: "source-add" });
            setFolderPicker({ purpose: "source-add", kind: "local" });
          }}
          onRemove={(path) => {
            setSourceEditor((prev) => {
              if (!prev) return prev;
              const next = prev.filter((r) => !sameFolderPath(r.path, path));
              if (next.length > 0 && !next.some((r) => r.primary)) {
                next[0] = { ...next[0], primary: true };
              }
              return next;
            });
          }}
          onPrimary={(path) => {
            setSourceEditor((prev) => {
              if (!prev) return prev;
              const next = prev.map((r) => ({
                ...r,
                primary: sameFolderPath(r.path, path),
              }));
              next.sort((a, b) => Number(b.primary) - Number(a.primary));
              return next;
            });
          }}
          onCancel={() => {
            setSourceEditor(null);
            setStatus("");
          }}
          onSave={() => void saveSourceEditor()}
        />
      ) : null}
      {folderPicker && folderPickerCopy ? (
        <FolderPicker
          kind={folderPicker.kind}
          title={folderPickerCopy.title}
          confirmLabel={folderPickerCopy.confirmLabel}
          pickFiles={folderPicker.purpose === "prompt-image"}
          onPick={onPickFolder}
          onCancel={() => {
            setFolderPicker(null);
            setStatus("");
          }}
        />
      ) : null}
    </div>
    </GridScaleContext.Provider>
  );
}
