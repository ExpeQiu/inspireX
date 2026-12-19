/** 浏览器主界面子页面路径（localhost:1420/…）。 */

export type Mode = "browse" | "library" | "subscribe" | "subscribed" | "created" | "collected" | "generate" | "settings" | "organize" | "collect" | "cloud" | "life";
export type BrowseKind = "volumes" | "local" | "hub";
export type AppModule = "library" | "organize" | "generate" | "collect" | "cloud" | "life" | "subscribe" | "settings";
export const ORGANIZE_DIMS = ["主体", "来源", "媒体类型", "格式", "画幅", "形态", "色系"] as const;
export type OrganizeDim = (typeof ORGANIZE_DIMS)[number];

export function parseOrganizeDim(raw: string | null | undefined): OrganizeDim {
  if (raw && (ORGANIZE_DIMS as readonly string[]).includes(raw)) return raw as OrganizeDim;
  return "格式";
}
export type GenerateView = "prompt" | "generate" | "created";

export type RouteState = {
  mode: Mode;
  browseKind: BrowseKind;
  viewFolderId: string | null;
  browsePath: string | null;
  tagFilter: string | null;
  colorFilter: string | null;
  generateView?: GenerateView;
  promptCategoryId?: string | null;
  organizeDim?: OrganizeDim;
  organizeBucket?: string | null;
  /** 整理页默认：只看还没放进虚拟分类的图片。显式 false 才进入维度分组。 */
  organizeInbox?: boolean;
};

const VIRTUAL_PREFIX = "inspirex://";

export const PATHS = {
  library: "/library",
  volumes: "/volumes",
  local: "/local",
  hub: "/hub",
  subscribe: "/subscribe",
  subscribed: "/subscribed",
  created: "/created",
  collected: "/collected",
  generate: "/generate",
  generatePrompt: "/generate/prompt",
  generateCreated: "/generate/created",
  collect: "/collect",
  cloud: "/cloud",
  life: "/life",
  settings: "/settings",
  organize: "/organize",
} as const;

/** browse / library / subscribed / created / collected / 文件夹都属素材管理。subscribe 是订阅配置；organize 是整理；generate 是 AI 生图；cloud 是云盘；life 是相片合集；collect 是收藏粘贴页；settings 独立。 */
export function appModule(mode: Mode): AppModule {
  if (mode === "generate") return "generate";
  if (mode === "settings") return "settings";
  if (mode === "organize") return "organize";
  if (mode === "cloud") return "cloud";
  if (mode === "life") return "life";
  if (mode === "collect") return "collect";
  if (mode === "subscribe") return "subscribe";
  return "library";
}

export function isVirtualBrowsePath(path: string | null | undefined): boolean {
  return !path || path.startsWith(VIRTUAL_PREFIX);
}

export function parseAppHref(href: string): RouteState {
  const q = href.indexOf("?");
  const pathname = (q < 0 ? href : href.slice(0, q)) || "/";
  const search = q < 0 ? "" : href.slice(q);
  return parseAppUrl(pathname, search);
}

export function folderPath(id: string): string {
  return `/folders/${encodeURIComponent(id)}`;
}

export function promptCategoryPath(id: string): string {
  return `${PATHS.generatePrompt}/${encodeURIComponent(id)}`;
}

function virtualRootOf(kind: BrowseKind): string | null {
  if (kind === "local") return "inspirex://local";
  if (kind === "volumes") return "inspirex://volumes";
  return null;
}

function queryOf(state: RouteState): string {
  const q = new URLSearchParams();
  if (
    (state.mode === "browse" || state.mode === "cloud") &&
    state.browsePath &&
    !isVirtualBrowsePath(state.browsePath)
  ) {
    q.set("path", state.browsePath);
  }
  if (state.tagFilter) q.set("tag", state.tagFilter);
  if (state.mode === "library" && state.colorFilter) q.set("color", state.colorFilter);
  if (state.mode === "organize" && !organizeInboxOf(state)) {
    if (state.organizeDim) q.set("dim", state.organizeDim);
    if (state.organizeBucket) q.set("bucket", state.organizeBucket);
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function toHref(state: RouteState): string {
  if (state.mode === "settings") return PATHS.settings;
  if (state.viewFolderId) {
    return `${folderPath(state.viewFolderId)}${queryOf({ ...state, mode: "library" })}`;
  }
  if (state.mode === "organize") return `${PATHS.organize}${queryOf(state)}`;
  if (state.mode === "library") return `${PATHS.library}${queryOf(state)}`;
  if (state.mode === "subscribe") return `${PATHS.subscribe}${queryOf(state)}`;
  if (state.mode === "subscribed") return `${PATHS.subscribed}${queryOf(state)}`;
  if (state.mode === "created") return `${PATHS.created}${queryOf(state)}`;
  if (state.mode === "collected") return `${PATHS.collected}${queryOf(state)}`;
  if (state.mode === "collect") return `${PATHS.collect}${queryOf(state)}`;
  if (state.mode === "cloud") return `${PATHS.cloud}${queryOf(state)}`;
  if (state.mode === "life") return PATHS.life;
  if (state.mode === "generate") {
    if (state.generateView === "prompt") {
      if (state.promptCategoryId) {
        return `${promptCategoryPath(state.promptCategoryId)}${queryOf(state)}`;
      }
      return `${PATHS.generatePrompt}${queryOf(state)}`;
    }
    if (state.generateView === "created") return `${PATHS.generateCreated}${queryOf(state)}`;
    return `${PATHS.generate}${queryOf(state)}`;
  }
  if (state.browseKind === "local") return `${PATHS.local}${queryOf(state)}`;
  if (state.browseKind === "hub") return `${PATHS.hub}${queryOf(state)}`;
  return `${PATHS.volumes}${queryOf(state)}`;
}

export function parseAppUrl(pathname: string, search: string): RouteState {
  const q = new URLSearchParams(search.startsWith("?") ? search : search ? `?${search}` : "");
  const tagFilter = q.get("tag");
  const colorFilter = q.get("color");
  const browsePath = q.get("path");
  const segs = pathname.replace(/\/+$/, "") || "/";

  const base: RouteState = {
    mode: "browse",
    browseKind: "volumes",
    viewFolderId: null,
    browsePath,
    tagFilter,
    colorFilter,
    generateView: "generate",
    promptCategoryId: null,
    organizeDim: "格式",
    organizeBucket: null,
    organizeInbox: true,
  };

  const folderMatch = segs.match(/^\/folders\/([^/]+)$/);
  if (folderMatch) {
    return {
      ...base,
      mode: "library",
      viewFolderId: decodeURIComponent(folderMatch[1]),
      browsePath: null,
    };
  }

  if (segs === PATHS.organize) {
    const dimRaw = q.get("dim");
    const inbox = !dimRaw;
    return {
      ...base,
      mode: "organize",
      browsePath: null,
      organizeDim: parseOrganizeDim(dimRaw),
      organizeBucket: inbox ? null : q.get("bucket"),
      organizeInbox: inbox,
    };
  }
  if (segs === PATHS.library) {
    return { ...base, mode: "library", browsePath: null };
  }
  if (segs === PATHS.subscribe) {
    return { ...base, mode: "subscribe", browsePath: null };
  }
  if (segs === PATHS.subscribed) {
    return { ...base, mode: "subscribed", browsePath: null };
  }
  if (segs === PATHS.created) {
    return { ...base, mode: "created", browsePath: null };
  }
  if (segs === PATHS.collected) {
    return { ...base, mode: "collected", browsePath: null };
  }
  if (segs === PATHS.collect) {
    return { ...base, mode: "collect", browsePath: null };
  }
  if (segs === PATHS.cloud) {
    return { ...base, mode: "cloud" };
  }
  if (segs === PATHS.life) {
    return { ...base, mode: "life", browsePath: null };
  }
  const promptCatMatch = segs.match(/^\/generate\/prompt\/([^/]+)$/);
  if (promptCatMatch) {
    return {
      ...base,
      mode: "generate",
      generateView: "prompt",
      promptCategoryId: decodeURIComponent(promptCatMatch[1]),
      browsePath: null,
    };
  }
  if (segs === PATHS.generatePrompt) {
    return { ...base, mode: "generate", generateView: "prompt", browsePath: null };
  }
  if (segs === PATHS.generateCreated) {
    return { ...base, mode: "generate", generateView: "created", browsePath: null };
  }
  if (segs === PATHS.generate) {
    return { ...base, mode: "generate", generateView: "generate", browsePath: null };
  }
  if (segs === PATHS.settings) {
    return { ...base, mode: "settings", browsePath: null };
  }
  if (segs === PATHS.local) {
    return { ...base, mode: "browse", browseKind: "local" };
  }
  if (segs === PATHS.hub) {
    return { ...base, mode: "browse", browseKind: "hub" };
  }
  // `/` 与 `/volumes` 都是外置卷，兼容 start.sh 打开的根地址
  return { ...base, mode: "browse", browseKind: "volumes" };
}

/** 未写 organizeInbox 时：没有维度、也没有分桶，就是未分类收件箱。 */
export function organizeInboxOf(state: Pick<RouteState, "organizeInbox" | "organizeDim" | "organizeBucket">): boolean {
  if (state.organizeInbox === true) return true;
  if (state.organizeInbox === false) return false;
  return !state.organizeDim && !state.organizeBucket;
}

export function sameRoute(a: RouteState, b: RouteState): boolean {
  const inboxA = organizeInboxOf(a);
  const inboxB = organizeInboxOf(b);
  return (
    a.mode === b.mode &&
    a.browseKind === b.browseKind &&
    a.viewFolderId === b.viewFolderId &&
    (a.browsePath || "") === (b.browsePath || "") &&
    (a.tagFilter || "") === (b.tagFilter || "") &&
    (a.colorFilter || "") === (b.colorFilter || "") &&
    (a.mode !== "generate" || (a.generateView || "generate") === (b.generateView || "generate")) &&
    (a.promptCategoryId || "") === (b.promptCategoryId || "") &&
    (a.mode !== "organize" ||
      (inboxA === inboxB &&
        (inboxA ||
          ((a.organizeDim || "格式") === (b.organizeDim || "格式") &&
            (a.organizeBucket || "") === (b.organizeBucket || "")))))
  );
}

export function defaultBrowsePath(kind: BrowseKind, roots: { volumes: string; local: string; hub: string }): string | null {
  if (kind === "local") return roots.local || virtualRootOf("local");
  if (kind === "hub") return roots.hub || null;
  return roots.volumes || virtualRootOf("volumes");
}
