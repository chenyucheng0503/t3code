import type { FileDiffMetadata } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDiffFileTreeUpdates,
  collectDirectoryPaths,
  diffFileTreeEntries,
  diffFileTreeModel,
} from "./diffFileTree.logic";

function file(type: FileDiffMetadata["type"], name: string, prevName = name): FileDiffMetadata {
  return { type, name, prevName } as FileDiffMetadata;
}

describe("diffFileTreeEntries", () => {
  it("folds a file-to-symlink type change into one modified entry", () => {
    expect(
      diffFileTreeEntries([
        file("change", "CLAUDE.md"),
        file("deleted", "AGENTS.md"),
        file("new", "AGENTS.md"),
        file("new", "docs/new.md"),
      ]),
    ).toEqual([
      { path: "CLAUDE.md", status: "modified" },
      { path: "AGENTS.md", status: "modified" },
      { path: "docs/new.md", status: "added" },
    ]);
  });

  it("collects per-file addition and deletion counts from hunks and fallback stats", () => {
    const withHunks = (
      type: FileDiffMetadata["type"],
      name: string,
      hunks: ReadonlyArray<{ additionLines: number; deletionLines: number }>,
    ) => ({ type, name, prevName: name, hunks }) as unknown as FileDiffMetadata;
    const fallback = new Map([["big.ts", { additions: 120, deletions: 45 }]]);
    expect(
      diffFileTreeEntries(
        [
          withHunks("change", "src/a.ts", [
            { additionLines: 4, deletionLines: 2 },
            { additionLines: 3, deletionLines: 4 },
          ]),
          withHunks("new", "src/b.ts", [{ additionLines: 87, deletionLines: 0 }]),
          withHunks("change", "big.ts", []),
        ],
        fallback,
      ),
    ).toEqual([
      { path: "src/a.ts", status: "modified", additions: 7, deletions: 6 },
      { path: "src/b.ts", status: "added", additions: 87, deletions: 0 },
      { path: "big.ts", status: "modified", additions: 120, deletions: 45 },
    ]);
  });
});

describe("buildDiffFileTreeUpdates", () => {
  it("adds a new file's directories before the file", () => {
    expect(buildDiffFileTreeUpdates(["README.md"], ["README.md", "src/lib/a.ts"])).toEqual([
      { type: "add", path: "src/" },
      { type: "add", path: "src/lib/" },
      { type: "add", path: "src/lib/a.ts" },
    ]);
  });

  it("removes a gone file's directories after the file, deepest first", () => {
    expect(buildDiffFileTreeUpdates(["README.md", "src/lib/a.ts"], ["README.md"])).toEqual([
      { type: "remove", path: "src/lib/a.ts" },
      { type: "remove", path: "src/lib/", recursive: true },
      { type: "remove", path: "src/", recursive: true },
    ]);
  });
});

describe("collectDirectoryPaths", () => {
  it("lists each parent directory once, in first-seen order", () => {
    expect(collectDirectoryPaths(["README.md", "src/lib/a.ts", "src/b.ts", "docs/x.md"])).toEqual([
      "src/",
      "src/lib/",
      "docs/",
    ]);
  });

  it("keeps first-seen order when later files reuse collected parents", () => {
    expect(
      collectDirectoryPaths([
        "src/lib/deep/a.ts",
        "src/b.ts",
        "/root.ts",
        "a//b/c.ts",
        "src/lib/c.ts",
        "src/other/d.ts",
      ]),
    ).toEqual(["src/", "src/lib/", "src/lib/deep/", "/", "a/", "a//", "a//b/", "src/other/"]);
  });
});

describe("diffFileTreeModel", () => {
  it("keeps conflict-free paths as they are", () => {
    const paths = ["src/a.ts", "README.md"];
    expect(diffFileTreeModel(paths).paths).toBe(paths);
  });

  it("aliases a file that shares a directory's path away from names in other directories", () => {
    const model = diffFileTreeModel(["docs", "docs/a.md", "lib/DOCS\u200b"]);
    expect(model.paths[0]).toBe("docs\u200b\u200b");
    expect(model.selectionPath("docs\u200b\u200b")).toBe("docs");
  });
});
