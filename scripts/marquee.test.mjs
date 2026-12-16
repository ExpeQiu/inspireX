import assert from "node:assert/strict";
import {
  MARQUEE_HOLD_MS,
  MARQUEE_MOVE_PX,
  coveredPicks,
  marqueeShouldArm,
  selectionAfterMarquee,
} from "../src/marquee.ts";

assert.equal(
  marqueeShouldArm({ onCard: true, heldMs: MARQUEE_HOLD_MS - 1, movedPx: MARQUEE_MOVE_PX }),
  "cancel",
);
assert.equal(
  marqueeShouldArm({ onCard: true, heldMs: MARQUEE_HOLD_MS, movedPx: MARQUEE_MOVE_PX }),
  "arm",
);
assert.equal(marqueeShouldArm({ onCard: true, heldMs: 0, movedPx: 1 }), "wait");
assert.equal(marqueeShouldArm({ onCard: false, heldMs: 0, movedPx: MARQUEE_MOVE_PX }), "arm");
assert.equal(marqueeShouldArm({ onCard: false, heldMs: 0, movedPx: MARQUEE_MOVE_PX - 1 }), "wait");

const items = [
  { kind: "asset", id: "a", left: 0, top: 0, right: 100, bottom: 100 },
  { kind: "asset", id: "b", left: 110, top: 100, right: 200, bottom: 180 },
  { kind: "path", id: "/tmp/v.mp4", left: 80, top: 110, right: 150, bottom: 200 },
  { kind: "path", id: "/tmp/far.png", left: 400, top: 400, right: 480, bottom: 460 },
];

const hit = coveredPicks({ x: 90, y: 90, w: 40, h: 40 }, items);
assert.deepEqual(hit.assets, ["a", "b"]);
assert.deepEqual(hit.paths, ["/tmp/v.mp4"]);

const miss = coveredPicks({ x: 300, y: 300, w: 20, h: 20 }, items);
assert.deepEqual(miss, { assets: [], paths: [] });

const replaced = selectionAfterMarquee({
  baseAssets: ["keep"],
  basePaths: ["/old"],
  hitAssets: hit.assets,
  hitPaths: hit.paths,
  additive: false,
  movedPx: 40,
});
assert.deepEqual(replaced, { assets: ["a", "b"], paths: ["/tmp/v.mp4"] });

const added = selectionAfterMarquee({
  baseAssets: ["keep"],
  basePaths: ["/old"],
  hitAssets: ["a"],
  hitPaths: ["/tmp/v.mp4"],
  additive: true,
  movedPx: 40,
});
assert.deepEqual(added, { assets: ["keep", "a"], paths: ["/old", "/tmp/v.mp4"] });

const untouched = selectionAfterMarquee({
  baseAssets: ["keep"],
  basePaths: ["/old"],
  hitAssets: [],
  hitPaths: [],
  additive: false,
  movedPx: 2,
});
assert.deepEqual(untouched, { assets: ["keep"], paths: ["/old"] });

const cleared = selectionAfterMarquee({
  baseAssets: ["keep"],
  basePaths: [],
  hitAssets: [],
  hitPaths: [],
  additive: false,
  movedPx: 30,
});
assert.deepEqual(cleared, { assets: [], paths: [] });

console.log("OK marquee");
