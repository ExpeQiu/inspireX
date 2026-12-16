import assert from "node:assert/strict";
import { catalogTagsToCreate, mergeTagNames } from "../src/batchTags.ts";

const merged = mergeTagNames(["红色", "整理/主体/猫"], ["红色", "旅行", "  ", "旅行"]);
assert.deepEqual(merged, ["红色", "整理/主体/猫", "旅行"]);

const unchanged = mergeTagNames(["蓝色"], ["蓝色"]);
assert.deepEqual(unchanged, ["蓝色"]);
assert.notStrictEqual(unchanged, ["蓝色"]);

const emptyAdd = mergeTagNames(["绿色"], []);
assert.deepEqual(emptyAdd, ["绿色"]);

const fresh = catalogTagsToCreate(
  ["红色", "整理/主体/猫"],
  [" 新品 ", "红色", "新品", "", "整理/主体/狗", "旅行"],
);
assert.deepEqual(fresh, ["新品", "旅行"]);

const none = catalogTagsToCreate(["蓝色"], ["蓝色", "  "]);
assert.deepEqual(none, []);

console.log("OK batch-tags");
