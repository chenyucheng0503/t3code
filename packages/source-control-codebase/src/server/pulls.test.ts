import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { makePulls } from "./pulls.ts";
import { filePatch, summary, MR, checkStatus } from "./model.ts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { makeCli, type Cli } from "./cli.ts";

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

it.effect("reads a direct comparison's patch and authoritative stats, then one withheld file", () =>
  Effect.gen(function* () {
    const calls: string[][] = [];
    const raw = "@@ -1 +1 @@\n-old\n+new\n";
    const read: Cli = (_cwd, args, schema) => {
      calls.push([...args]);
      const files = args.includes("--stat")
        ? [
            { Path: "a", LinesInserted: 1, LinesDeleted: 1 },
            { Path: "large", LinesInserted: 7, LinesDeleted: 2 },
            { Path: "absent", LinesInserted: 8 },
          ]
        : args.includes("--file")
          ? [{ Path: "large", ChangeType: "modified", RawPatch: raw }]
          : [
              { Path: "a", ChangeType: "modified", RawPatch: raw },
              { Path: "large", ChangeType: "modified", TooLarge: true },
            ];
      return Effect.succeed(S.decodeSync(schema)({ Files: files }));
    };
    const compare = makePulls(read).getCompareDiff!;
    const input = { ...ref, baseRef: "main", headRef: "release/foo", straight: true };
    const result = yield* compare(input);
    const command = [
      "repo",
      "compare",
      "-R",
      repository,
      "--base=main",
      "--head=release/foo",
      "--straight",
    ];
    expect(calls).toEqual(expect.arrayContaining([command, [...command, "--stat"]]));
    expect(result).toMatchObject({
      changedFiles: 3,
      additions: 16,
      deletions: 3,
      straight: true,
      truncated: true,
      nextCursor: null,
      withheldFilesReadable: true,
      omittedFileStats: [
        { path: "large", additions: 7, deletions: 2 },
        { path: "absent", additions: 8, deletions: 0 },
      ],
    });
    expect(result.patch).toContain(raw);
    expect(result.patch).toContain("diff --git a/absent b/absent");
    const file = yield* compare({ ...input, path: "large" });
    expect(calls.slice(2)).toEqual([[...command, "--file", "large"]]);
    expect(file.patch).toContain(raw);
    expect(file.truncated).toBe(false);
  }),
);

it.effect("does not flag pure renames or empty added files as withheld", () =>
  Effect.gen(function* () {
    const read: Cli = (_cwd, args, schema) => {
      const files = args.includes("--stat")
        ? [
            { Path: "renamed.ts", LinesInserted: 0, LinesDeleted: 0 },
            { Path: "empty.txt", LinesInserted: 0, LinesDeleted: 0 },
          ]
        : [
            { Path: "renamed.ts", FromPath: "old.ts", ChangeType: "renamed" },
            { Path: "empty.txt", ChangeType: "added" },
          ];
      return Effect.succeed(S.decodeSync(schema)({ Files: files }));
    };
    const compare = makePulls(read).getCompareDiff!;
    const result = yield* compare({ ...ref, baseRef: "main", headRef: "feat" });
    expect(result).toMatchObject({
      changedFiles: 2,
      additions: 0,
      deletions: 0,
      truncated: false,
      omittedFileStats: [],
    });
    expect(result.patch).toContain("rename from old.ts\nrename to renamed.ts");
  }),
);

it.effect("returns an empty merge-base comparison and propagates ref lookup failures", () =>
  Effect.gen(function* () {
    const read = yield* makeCli.pipe(
      Effect.provideService(SourceControlHost.SourceControlHost, {
        get settings(): never {
          throw new Error("Unexpected settings read");
        },
        get git(): never {
          throw new Error("Unexpected checkout access");
        },
        process: {
          run: ({ args }) => {
            expect(args).not.toContain("--straight");
            return Effect.succeed({
              exitCode: ChildProcessSpawner.ExitCode(0),
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
              stdout: JSON.stringify(
                args.includes("--head=missing")
                  ? { Code: "NotFound.Commit", Message: "Unknown commit" }
                  : { Files: [] },
              ),
            });
          },
        },
      }),
    );
    const compare = makePulls(read).getCompareDiff!;
    const input = { ...ref, baseRef: "main", headRef: "main" };
    expect(yield* compare(input)).toMatchObject({
      patch: "",
      changedFiles: 0,
      additions: 0,
      deletions: 0,
      truncated: false,
      straight: false,
    });
    expect((yield* Effect.flip(compare({ ...input, headRef: "missing" }))).reason).toBe(
      "not-found",
    );
    for (const baseRef of ["-bad", "a b", "a\u0000b", ""])
      expect((yield* Effect.flip(compare({ ...input, baseRef }))).detail).toBe(
        "Invalid comparison ref.",
      );
  }),
);
