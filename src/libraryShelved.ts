/** 已进入 LIFE 或云盘、素材库不再列出的源文件。 */

export type ShelvedLibrary = {
  paths: string[];
  hashes: string[];
};

export function emptyShelved(): ShelvedLibrary {
  return { paths: [], hashes: [] };
}

export function parseShelved(raw: unknown): ShelvedLibrary {
  if (!raw || typeof raw !== "object") return emptyShelved();
  const rec = raw as { paths?: unknown; hashes?: unknown };
  return {
    paths: Array.isArray(rec.paths) ? rec.paths.filter((p): p is string => typeof p === "string" && p.trim() !== "") : [],
    hashes: Array.isArray(rec.hashes)
      ? rec.hashes.filter((h): h is string => typeof h === "string" && h.trim() !== "")
      : [],
  };
}

export function omitShelvedPaths<T extends { path: string }>(
  items: readonly T[],
  shelved: ShelvedLibrary,
): T[] {
  if (shelved.paths.length === 0) return [...items];
  const drop = new Set(shelved.paths);
  return items.filter((item) => !drop.has(item.path));
}

export function omitShelvedAssets<
  T extends { storedPath: string; contentHash?: string | null },
>(items: readonly T[], shelved: ShelvedLibrary, libraryRoot: string): T[] {
  if (shelved.paths.length === 0 && shelved.hashes.length === 0) return [...items];
  const dropPaths = new Set(shelved.paths);
  const dropHashes = new Set(shelved.hashes);
  return items.filter((item) => {
    if (item.contentHash && dropHashes.has(item.contentHash)) return false;
    const abs = item.storedPath.startsWith("/")
      ? item.storedPath
      : `${libraryRoot.replace(/\/$/, "")}/${item.storedPath}`;
    return !dropPaths.has(abs) && !dropPaths.has(item.storedPath);
  });
}
