import assert from "node:assert/strict";
import {
  concealAction,
  concealTargets,
  hideItems,
  omitHiddenAssets,
  omitHiddenPaths,
  parseHidden,
  showItems,
} from "../src/libraryHidden.ts";

const assets = [
  { id: "a1", name: "猫" },
  { id: "a2", name: "设计图" },
];
const links = [
  { path: "/vol/设计图.png", name: "设计图.png" },
  { path: "/vol/草图.png", name: "草图.png" },
];

const hidden = hideItems(
  parseHidden({ assets: ["a1"], paths: [], extra: true }),
  ["a1", "  ", "a2"],
  ["/vol/设计图.png"],
);
assert.deepEqual(hidden, { assets: ["a1", "a2"], paths: ["/vol/设计图.png"] });

const libraryAssets = omitHiddenAssets(assets, hidden);
const libraryLinks = omitHiddenPaths(links, hidden);
assert.deepEqual(libraryAssets.map((item) => item.id), []);
assert.deepEqual(libraryLinks.map((item) => item.path), ["/vol/草图.png"]);
assert.deepEqual(assets.map((item) => item.id), ["a1", "a2"]);
assert.deepEqual(links.map((item) => item.path), ["/vol/设计图.png", "/vol/草图.png"]);

const restored = showItems(hidden, ["a2"], ["/vol/设计图.png"]);
assert.deepEqual(omitHiddenAssets(assets, restored).map((item) => item.id), ["a2"]);
assert.deepEqual(omitHiddenPaths(links, restored).map((item) => item.path), ["/vol/设计图.png", "/vol/草图.png"]);

assert.equal(concealTargets([], [], null, null), null);
assert.deepEqual(concealTargets([], [], "a9", "/vol/草图.png"), {
  assetIds: ["a9"],
  paths: ["/vol/草图.png"],
});
assert.deepEqual(concealTargets(["a1"], ["/vol/草图.png"], "a9", "/other.png"), {
  assetIds: ["a1"],
  paths: ["/vol/草图.png"],
});

assert.equal(concealAction(hidden, ["a1", "a2"], ["/vol/设计图.png"]), "show");
assert.equal(concealAction(hidden, ["a1"], ["/vol/草图.png"]), "hide");
assert.deepEqual(parseHidden(null), { assets: [], paths: [] });
assert.deepEqual(parseHidden({ assets: [1, "a1", "a1"], paths: "nope" }), {
  assets: ["a1"],
  paths: [],
});

console.log("OK library-hidden");
