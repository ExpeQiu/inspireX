const ORGANIZE_PREFIX = "整理/";

/**
 * 详情保存时，草稿里还没有收入标签库的名称。
 * `整理/` 前缀是系统归类，不新建侧栏标签。
 */
export function catalogTagsToCreate(catalog: readonly string[], draft: readonly string[]): string[] {
  const known = new Set(catalog);
  const fresh: string[] = [];
  const seen = new Set<string>();
  for (const raw of draft) {
    const name = raw.trim();
    if (!name || name.startsWith(ORGANIZE_PREFIX) || known.has(name) || seen.has(name)) continue;
    seen.add(name);
    fresh.push(name);
  }
  return fresh;
}

/** 追加标签名：保留原有顺序，忽略空白和重复。返回新数组，不改入参。 */
export function mergeTagNames(existing: readonly string[], adding: readonly string[]): string[] {
  const next = [...existing];
  const seen = new Set(next);
  for (const raw of adding) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    next.push(name);
  }
  return next;
}
