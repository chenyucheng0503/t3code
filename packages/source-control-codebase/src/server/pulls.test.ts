import * as Fiber from "effect/Fiber";
import { VcsProcessOutputLimitError, VcsProcessSpawnError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as S from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { makePulls } from "./pulls.ts";
import { filePatch, summary, MR, checkStatus } from "./model.ts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { makeCli, type Cli } from "./cli.ts";

const decodeMR = S.decodeSync(MR);

const cliWithProcess = (run: SourceControlHost.SourceControlHost["Service"]["process"]["run"]) =>
  makeCli.pipe(
    Effect.provideService(SourceControlHost.SourceControlHost, {
      get settings(): never {
        throw new Error("Unexpected settings read");
      },
      get git(): never {
        throw new Error("Unexpected checkout access");
      },
      process: { run },
    }),
  );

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
  const mr = decodeMR({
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
        : args.includes("--file=large")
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
    expect(calls).toEqual([[...command, "--stat"], command]);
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
    expect(calls.slice(2)).toEqual([[...command, "--file=large"]]);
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
    const read = yield* cliWithProcess(({ args, timeoutMs }) => {
      expect(timeoutMs).toBe(args[0] === "auth" ? 30_000 : 90_000);
      if (args[0] === "repo" && !args.includes("--stat"))
        throw new Error("Empty comparison should stop after stats");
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
    });
    yield* read(".", ["auth", "status"], S.Unknown);
    const api = makePulls(read);
    yield* api.getDiff({ ...ref, number: 1 });
    const compare = api.getCompareDiff!;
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

it.effect("bounds compare batches, caches follow-up stats and refreshes the first page", () =>
  Effect.gen(function* () {
    const files = Array.from({ length: 23 }, (_, i) => ({
      Path: i === 0 ? "-a [1]" : "file" + i,
      ChangeType: "added",
      LinesInserted: i === 20 ? 9000 : 1,
      LinesDeleted: 0,
    }));
    const calls: string[][] = [];
    const compare = makePulls((_cwd, args, schema, options) => {
      expect(options?.timeoutMs).toBe(90_000);
      calls.push([...args]);
      return Effect.succeed(
        S.decodeSync(schema)({
          Files: args.includes("--stat")
            ? files
            : files.filter((file) => args.includes("--file=" + file.Path)),
        }),
      );
    }).getCompareDiff!;
    const input = { ...ref, baseRef: "main", headRef: "topic" };
    const first = yield* compare(input);
    expect(first.fileStats).toHaveLength(23);
    expect(first.fileStats?.[20]).toEqual({
      path: "file20",
      changeType: "added",
      additions: 9000,
      deletions: 0,
    });
    expect(first.nextCursor).toBe("20");
    expect(calls[1]?.filter((arg) => arg.startsWith("--file="))).toEqual(
      files.slice(0, 20).map((f) => "--file=" + f.Path),
    );
    const second = yield* compare({ ...input, cursor: "20" });
    expect(second).toMatchObject({ changedFiles: 23, additions: 9022, nextCursor: "21" });
    expect(second.fileStats).toBeUndefined();
    expect(calls[2]?.slice(6)).toEqual(["--file=file20"]);
    expect((yield* compare({ ...input, cursor: "21" })).nextCursor).toBeNull();
    expect((yield* compare({ ...input, cursor: "23" })).patch).toBe("");
    expect(calls).toHaveLength(4);
    for (const cursor of ["-1", "1.5", "NaN", "9007199254740992", ""]) {
      expect((yield* Effect.flip(compare({ ...input, cursor }))).detail).toBe(
        "Invalid compare cursor.",
      );
    }
    yield* compare(input);
    expect(calls.filter((args) => args.includes("--stat"))).toHaveLength(2);
    yield* TestClock.adjust("5 minutes");
    yield* compare({ ...input, cursor: "20" });
    expect(calls.filter((args) => args.includes("--stat"))).toHaveLength(3);
  }),
);

const reply = S.Struct({ value: S.String });

it.effect.each([false, true])(
  "interrupts a stalled response after the post-JSON grace period (error=%s)",
  (error) =>
    Effect.gen(function* () {
      let interrupts = 0;
      const read = yield* cliWithProcess(({ onStdoutChunk }) =>
        Effect.gen(function* () {
          yield* Effect.sleep("1 second");
          onStdoutChunk?.(Buffer.from("{\n"));
          onStdoutChunk?.(
            Buffer.from(
              error ? '"Code":"NotFound.Commit","Message":"missing"}\n' : '"value":"ok"}\n',
            ),
          );
          return yield* Effect.never;
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupts++;
            }),
          ),
        ),
      );
      const fiber = yield* read(".", ["repo", "compare"], reply).pipe(
        Effect.result,
        Effect.forkChild,
      );
      yield* TestClock.adjust("1249 millis");
      expect(fiber.pollUnsafe()).toBeUndefined();
      expect(interrupts).toBe(0);
      yield* TestClock.adjust("1 milli");
      const result = yield* Fiber.join(fiber);
      expect(result).toMatchObject(
        error ? { failure: { reason: "not-found" } } : { success: { value: "ok" } },
      );
      expect(interrupts).toBe(1);
    }),
);

it.effect("uses the process result when it exits during grace", () =>
  Effect.gen(function* () {
    const read = yield* cliWithProcess(({ onStdoutChunk }) =>
      Effect.gen(function* () {
        onStdoutChunk?.(Buffer.from('{"value":"streamed"}\n'));
        yield* Effect.sleep("10 millis");
        return {
          stdout: '{"value":"exited"}',
          stderr: "",
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }),
    );
    const fiber = yield* read(".", ["auth", "status"], reply).pipe(Effect.forkChild);
    yield* TestClock.adjust("10 millis");
    expect(yield* Fiber.join(fiber)).toEqual({ value: "exited" });
  }),
);

it.effect("propagates immediate process failure with no stdout", () =>
  Effect.gen(function* () {
    const read = yield* cliWithProcess((input) =>
      Effect.fail(new VcsProcessSpawnError({ ...input, cause: "spawn failed" })),
    );
    expect(yield* Effect.flip(read(".", ["auth", "status"], reply))).toMatchObject({
      operation: "auth status",
      detail: expect.stringContaining("failed to spawn"),
    });
  }),
);

it.effect("leaves oversized valid JSON to the process output limit", () =>
  Effect.gen(function* () {
    const read = yield* cliWithProcess((input) =>
      Effect.gen(function* () {
        const maxBytes = input.maxOutputBytes!;
        const padding = Buffer.alloc(maxBytes, 32);
        input.onStdoutChunk?.(padding);
        const suffix = Buffer.from('{"value":"ok"}\n');
        input.onStdoutChunk?.(suffix);
        yield* Effect.sleep("500 millis");
        return yield* new VcsProcessOutputLimitError({
          ...input,
          stream: "stdout",
          maxBytes,
          observedBytes: padding.length + suffix.length,
        });
      }),
    );
    const fiber = yield* read(".", ["repo", "compare"], reply).pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("500 millis");
    expect(yield* Fiber.join(fiber)).toMatchObject({
      detail: expect.stringContaining("exceeding"),
    });
  }),
);
