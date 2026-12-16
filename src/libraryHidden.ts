/** 从素材库隐藏的名单。整理仍使用完整列表，只在素材库渲染时滤掉。 */
export type HiddenLibrary = {
  assets: string[];
  paths: string[];
};

function uniq(ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function emptyHidden(): HiddenLibrary {
  return { assets: [], paths: [] };
}

export function parseHidden(raw: unknown): HiddenLibrary {
  if (!raw || typeof raw !== "object") return emptyHidden();
  const rec = raw as { assets?: unknown; paths?: unknown };
  return {
    assets: Array.isArray(rec.assets) ? uniq(rec.assets.filter((id): id is string => typeof id === "string")) : [],
    paths: Array.isArray(rec.paths) ? uniq(rec.paths.filter((path): path is string => typeof path === "string")) : [],
  };
}

export function hideItems(
  current: HiddenLibrary,
  assetIds: readonly string[],
  paths: readonly string[],
): HiddenLibrary {
  return {
    assets: uniq([...current.assets, ...assetIds]),
    paths: uniq([...current.paths, ...paths]),
  };
}

export function showItems(
  current: HiddenLibrary,
  assetIds: readonly string[],
  paths: readonly string[],
): HiddenLibrary {
  const dropAssets = new Set(uniq(assetIds));
  const dropPaths = new Set(uniq(paths));
  return {
    assets: current.assets.filter((id) => !dropAssets.has(id)),
    paths: current.paths.filter((path) => !dropPaths.has(path)),
  };
}

export function isHiddenAsset(hidden: HiddenLibrary, id: string): boolean {
  return hidden.assets.includes(id);
}

export function isHiddenPath(hidden: HiddenLibrary, path: string): boolean {
  return hidden.paths.includes(path);
}

/** 素材库用。不改入参，整理可以继续拿原列表。 */
export function omitHiddenAssets<T extends { id: string }>(items: readonly T[], hidden: HiddenLibrary): T[] {
  if (hidden.assets.length === 0) return [...items];
  const drop = new Set(hidden.assets);
  return items.filter((item) => !drop.has(item.id));
}

export function omitHiddenPaths<T extends { path: string }>(items: readonly T[], hidden: HiddenLibrary): T[] {
  if (hidden.paths.length === 0) return [...items];
  const drop = new Set(hidden.paths);
  return items.filter((item) => !drop.has(item.path));
}

/**
 * 勾选优先。没有勾选时用当前打开的一张。
 * 都没有则返回 null，调用方提示先勾选。
 */
export function concealTargets(
  checkedAssetIds: readonly string[],
  checkedPaths: readonly string[],
  openAssetId: string | null,
  openPath: string | null,
): { assetIds: string[]; paths: string[] } | null {
  const assetIds = uniq(checkedAssetIds);
  const paths = uniq(checkedPaths);
  if (assetIds.length + paths.length > 0) return { assetIds, paths };
  const oneAsset = openAssetId?.trim() ? [openAssetId.trim()] : [];
  const onePath = openPath?.trim() ? [openPath.trim()] : [];
  if (oneAsset.length + onePath.length === 0) return null;
  return { assetIds: oneAsset, paths: onePath };
}

/** 所选全部已隐藏时改为恢复，否则隐藏。 */
export function concealAction(
  hidden: HiddenLibrary,
  assetIds: readonly string[],
  paths: readonly string[],
): "hide" | "show" {
  if (assetIds.length + paths.length === 0) return "hide";
  const allHidden =
    assetIds.every((id) => isHiddenAsset(hidden, id)) && paths.every((path) => isHiddenPath(hidden, path));
  return allHidden ? "show" : "hide";
}
