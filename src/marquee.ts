/** 从图片上按下后，要先停住这么久再拖，才进入框选。 */
export const MARQUEE_HOLD_MS = 180;

/** 小于这个位移不算拖出选框。 */
export const MARQUEE_MOVE_PX = 6;

export type MarqueeArm = "wait" | "arm" | "cancel";

/**
 * 空白处一拖就出框。
 * 从图片或视频上按下时，先按住再拖才出框；更早滑动则取消，留给「拖出文件」。
 */
export function marqueeShouldArm(input: {
  onCard: boolean;
  heldMs: number;
  movedPx: number;
}): MarqueeArm {
  if (!input.onCard) {
    return input.movedPx >= MARQUEE_MOVE_PX ? "arm" : "wait";
  }
  if (input.heldMs >= MARQUEE_HOLD_MS) return "arm";
  if (input.movedPx >= MARQUEE_MOVE_PX) return "cancel";
  return "wait";
}

export type ClientBox = { x: number; y: number; w: number; h: number };

export function clientBox(x1: number, y1: number, x2: number, y2: number): ClientBox {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

export type PickRect = {
  kind: "asset" | "path";
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

function intersects(a: PickRect, box: { left: number; top: number; right: number; bottom: number }): boolean {
  return a.left < box.right && a.right > box.left && a.top < box.bottom && a.bottom > box.top;
}

/** 选框与缩略图有重叠就算盖住，不要求整张都在框里。 */
export function coveredPicks(
  box: ClientBox,
  items: readonly PickRect[],
): { assets: string[]; paths: string[] } {
  const rect = {
    left: box.x,
    top: box.y,
    right: box.x + box.w,
    bottom: box.y + box.h,
  };
  const assets: string[] = [];
  const paths: string[] = [];
  const seenAssets = new Set<string>();
  const seenPaths = new Set<string>();
  for (const item of items) {
    if (!intersects(item, rect)) continue;
    if (item.kind === "asset") {
      if (seenAssets.has(item.id)) continue;
      seenAssets.add(item.id);
      assets.push(item.id);
    } else {
      if (seenPaths.has(item.id)) continue;
      seenPaths.add(item.id);
      paths.push(item.id);
    }
  }
  return { assets, paths };
}

function union(base: readonly string[], extra: readonly string[]): string[] {
  const next = [...base];
  const seen = new Set(next);
  for (const id of extra) {
    if (seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return next;
}

/**
 * 没按修饰键时用框内项目替换多选。
 * 按住 Shift 或 Command 时在原多选上追加。
 * 几乎没拖动、又没盖住缩略图时，保持原多选。
 */
export function selectionAfterMarquee(input: {
  baseAssets: readonly string[];
  basePaths: readonly string[];
  hitAssets: readonly string[];
  hitPaths: readonly string[];
  additive: boolean;
  movedPx: number;
}): { assets: string[]; paths: string[] } {
  const hitEmpty = input.hitAssets.length === 0 && input.hitPaths.length === 0;
  if (hitEmpty && input.movedPx < MARQUEE_MOVE_PX) {
    return { assets: [...input.baseAssets], paths: [...input.basePaths] };
  }
  if (!input.additive) {
    return { assets: [...input.hitAssets], paths: [...input.hitPaths] };
  }
  return {
    assets: union(input.baseAssets, input.hitAssets),
    paths: union(input.basePaths, input.hitPaths),
  };
}
