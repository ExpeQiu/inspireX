import assert from "node:assert/strict";
import { omitShelvedAssets, omitShelvedPaths, parseShelved } from "../src/libraryShelved.ts";

const shelved = parseShelved({
  paths: ["/vol/a.jpg"],
  hashes: ["abc"],
});

assert.deepEqual(
  omitShelvedPaths(
    [
      { path: "/vol/a.jpg" },
      { path: "/vol/b.jpg" },
    ],
    shelved,
  ).map((item) => item.path),
  ["/vol/b.jpg"],
);

assert.deepEqual(
  omitShelvedAssets(
    [
      { storedPath: "files/keep.jpg", contentHash: "zzz" },
      { storedPath: "files/gone.jpg", contentHash: "abc" },
      { storedPath: "/vol/a.jpg", contentHash: "other" },
    ],
    shelved,
    "/lib",
  ).map((item) => item.storedPath),
  ["files/keep.jpg"],
);

console.log("library-shelved ok");
