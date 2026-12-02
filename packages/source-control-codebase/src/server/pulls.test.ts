import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { makePulls } from "./pulls.ts";
import { filePatch, summary, MR, checkStatus } from "./model.ts";
import type { Cli } from "./cli.ts";

const repository = "example/project";
const ref = { repository, host: "code.byted.org", cwd: "." };
function fixture(Number: number, Status: "open" | "merged" | "closed") {
  return {
    Number,
    Status,
    Title: "Example",
    URL: `https://code.byted.org/${repository}/merge_requests/${Number}`,
    SourceBranchName: "feature",
    TargetBranchName: "main",
    CreatedAt: "2026-01-01T00:00:00Z",
    UpdatedAt: `2026-01-${String(Number).padStart(2, "0")}T00:00:00Z`,
  };
}

it.effect("merges independently paged states in update order without dropping surplus rows", () =>
  Effect.gen(function* () {
    const rows = [
      fixture(9, "open"),
      fixture(8, "merged"),
      fixture(7, "merged"),
      fixture(6, "closed"),
      fixture(5, "open"),
      fixture(4, "merged"),
    ];
    const read: Cli = (_cwd, args, schema) => {
      const value = (flag: string) => args[args.indexOf(flag) + 1];
      const filtered = rows.filter((r) => r.Status === value("--status"));
      const limit = Number(value("--page-size")),
        start = (Number(value("--page")) - 1) * limit;
      return Effect.succeed(
        S.decodeSync(schema)({
          MergeRequests: filtered.slice(start, start + limit),
          TotalCount: filtered.length,
        }),
      );
    };
    const api = makePulls(read);
    const query = { ...ref, state: "all", involvement: "all", viewer: "user", limit: 2 } as const;
    const numbers: number[] = [];
    let token: string | undefined;
    do {
      const page = yield* api.listChangeRequests({
        ...query,
        ...(token
          ? { cursor: { updatedBefore: "", delivered: numbers.length, resumeAfter: token } }
          : {}),
      });
      numbers.push(...page.items.map((r) => r.number));
      token = page.resumeAfter;
    } while (token && numbers.length <= rows.length);
    expect(numbers).toEqual([9, 8, 7, 6, 5, 4]);
  }),
);

it("reads localized names and picks the highest MR version after a push", () => {
  const mr = S.decodeSync(MR)({
    ...fixture(1, "open"),
    CreatedBy: { Username: "user", DisplayName: { Content: "Example" } },
    Versions: [
      { Number: 2, SourceCommitId: "new" },
      { Number: 1, SourceCommitId: "old" },
    ],
    ReviewStatus: { Status: "passed", ApprovedBy: [] },
  });
  expect(summary(mr)).toMatchObject({
    author: { name: "Example" },
    headSha: "new",
    reviewDecision: null,
  });
});

it("keeps rename paths, executable mode and raw hunks in the native diff", () => {
  const patch = filePatch({
    Path: "new name",
    FromPath: "old name",
    ChangeType: "renamed",
    FromMode: 0o100644,
    ToMode: 0o100755,
    RawPatch: "@@ -1 +1 @@\n-old\n+new\n",
  });
  expect(patch).toContain('rename from "old name"\nrename to "new name"');
  expect(patch).toContain("new mode 100755");
  expect(patch).toContain("@@ -1 +1 @@\n-old\n+new\n");
});
it("preserves in-progress, failed and action-required CI results", () => {
  for (const [status, conclusion, expected] of [
    ["in_progress", null, "pending"],
    ["completed", "failed", "failure"],
    ["completed", "operation_required", "action-required"],
  ] as const) {
    expect(checkStatus({ Name: "build", Status: status, Conclusion: conclusion })).toBe(expected);
  }
});
