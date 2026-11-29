import { expect, test } from "bun:test";
import { REQUIRED_ENTRIES, tarballProblems } from "../scripts/package-smoke.ts";

// The smoke install is proved by running it; this pins the rule it refuses on, so a required entry cannot be dropped
// from the list without a test naming it.
test("a tarball is refused by name for every entry it is missing", () => {
  expect(tarballProblems(REQUIRED_ENTRIES)).toEqual([]);
  for (const missing of REQUIRED_ENTRIES) {
    expect(tarballProblems(REQUIRED_ENTRIES.filter((entry) => entry !== missing))).toEqual([`the tarball is missing ${missing}`]);
  }
  expect(tarballProblems([...REQUIRED_ENTRIES, "package/dist/metafile.json"])).toEqual([]);
});

// The cases above are built from REQUIRED_ENTRIES, so deleting an entry would shrink them and still pass. The list is
// pinned here instead: dropping one of these six files from it fails, and so does adding another.
test("the required entries are exactly these six files", () => {
  expect(REQUIRED_ENTRIES).toEqual([
    "package/package.json",
    "package/src/plugin/index.ts",
    "package/src/graph/client-entry.ts",
    "package/dist/panel.js",
    "package/dist/panel.css",
    "package/bin/vmem-ui.ts",
  ]);
});
