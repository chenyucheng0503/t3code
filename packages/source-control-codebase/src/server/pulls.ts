import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { PullRequestComment, PullRequestReviewThread } from "@t3tools/contracts/pullRequest";
import type {
  PullRequestProviderApi,
  ProviderRepositoryRef,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { definition, HOST, validCompareRef } from "../shared/definition.ts";
import { failure, type Cli } from "./cli.ts";
import {
  Auth,
  Page,
  MR,
  Diff,
  Stats,
  Checks,
  Threads,
  actor,
  summary,
  filePatch,
  checkStatus,
} from "./model.ts";

const permissions = {
  actions: [],
  comment: false,
  resolve: false,
  verdicts: [],
  requestReviewers: false,
} as const;
const states = ["open", "closed", "merged"] as const;
const diffOptions = { timeoutMs: 90_000 };
type CompareFiles = typeof Stats.Type.Files;
const COMPARE_PAGE_MAX_FILES = 20;
const COMPARE_PAGE_MAX_LINES = 8_000;
const COMPARE_PAGE_MAX_PATH_BYTES = 16_384;

function selectCompareBatch(files: CompareFiles, offset: number) {
  let end = offset;
  let lines = 0;
  let bytes = 0;
  for (; end < files.length && end - offset < COMPARE_PAGE_MAX_FILES; end++) {
    const file = files[end]!;
    lines += (file.LinesInserted ?? 0) + (file.LinesDeleted ?? 0);
    bytes += Buffer.byteLength(file.Path);
    if (end > offset && (lines > COMPARE_PAGE_MAX_LINES || bytes > COMPARE_PAGE_MAX_PATH_BYTES))
      break;
  }
  return files.slice(offset, end);
}

export function makePulls(read: Cli): PullRequestProviderApi {
  const compareStats = new Map<string, { files: CompareFiles; expires: number }>();
  const mrArgs = (input: ProviderRepositoryRef & { number: number }) => [
    "-R",
    input.repository,
    "-N",
    String(input.number),
  ];
  const view = (input: ProviderRepositoryRef & { number: number }) =>
    read(input.cwd, ["mr", "view", "--verbose", ...mrArgs(input)], MR);
  const checksFor = Effect.fn(function* (
    input: ProviderRepositoryRef & { number: number },
    headSha?: string,
  ) {
    const checkPage = (page: number) =>
      read(
        input.cwd,
        [
          "mr",
          "checks",
          "list",
          ...mrArgs(input),
          ...(headSha ? ["--commit-id", headSha] : []),
          "--page-size",
          "100",
          "--page",
          String(page),
        ],
        Checks,
      );
    const first = yield* checkPage(1);
    const runs = [...first.CheckRuns];
    for (let page = 2; runs.length < first.TotalCount; page++) {
      const next = yield* checkPage(page);
      if (!next.CheckRuns.length) break;
      runs.push(...next.CheckRuns);
    }
    return runs.map((r) => ({
      name: r.Name,
      status: checkStatus(r),
      description: r.Description ?? null,
      url: r.DetailsURL ?? null,
    }));
  });
  const unavailable = () => Effect.fail(failure("write", "Codebase integration is read-only."));
  return {
    kind: definition.kind,
    readsPublicHostWithoutCheckout: true,
    servesHost: (host) => host === HOST,
    capabilities: {
      diff: true,
      comment: false,
      actions: [],
      mergeMethods: [],
      search: false,
      reactions: false,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    getViewer: ({ cwd }) =>
      read(cwd, ["auth", "status"], Auth).pipe(
        Effect.flatMap((a) =>
          a.Authenticated && a.Valid && a.User?.Username
            ? Effect.succeed(a.User.Username)
            : Effect.fail(failure("auth status", "Run codebase auth login.", "unauthenticated")),
        ),
      ),
    listChangeRequests: Effect.fn(function* (input) {
      // Codebase lists one state per query. Resume each stream at its own consumed offset.
      const offsets = (input.cursor?.resumeAfter ?? "0,0,0").split(",").map(Number);
      if (offsets.length !== 3 || offsets.some((n) => !Number.isSafeInteger(n) || n < 0))
        return yield* failure("mr list", "Invalid list cursor.");
      const limit = Math.max(1, Math.min(input.limit, 100));
      const selected = states.filter((s) => input.state === "all" || input.state === s);
      const streams = yield* Effect.forEach(
        selected,
        (state) =>
          Effect.gen(function* () {
            const offset = offsets[states.indexOf(state)] ?? 0;
            const fetch = (page: number) =>
              read(
                input.cwd,
                [
                  "mr",
                  "list",
                  "--verbose",
                  "-R",
                  input.repository,
                  "--status",
                  state,
                  "--page-size",
                  String(limit),
                  "--page",
                  String(page),
                  ...(input.involvement === "authored"
                    ? ["--author", input.viewer]
                    : input.involvement === "reviewing"
                      ? ["--reviewer", input.viewer]
                      : []),
                ],
                Page,
              );
            const page = Math.floor(offset / limit) + 1;
            const first = yield* fetch(page);
            const rows = first.MergeRequests.slice(offset % limit);
            if (rows.length < limit && page * limit < first.TotalCount)
              rows.push(...(yield* fetch(page + 1)).MergeRequests);
            return { state, rows, total: first.TotalCount };
          }),
        { concurrency: 3 },
      );
      const items = streams
        .flatMap((s) => s.rows)
        .sort((a, b) => Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt) || b.Number - a.Number)
        .slice(0, limit);
      for (const row of items) {
        const index = states.indexOf(row.Status);
        offsets[index] = (offsets[index] ?? 0) + 1;
      }
      const more = streams.some(
        (stream) => (offsets[states.indexOf(stream.state)] ?? 0) < stream.total,
      );
      return {
        items: items.map(summary),
        truncated: more,
        continues: more,
        ...(more ? { resumeAfter: offsets.join(",") } : {}),
      };
    }),
    getChangeRequestSummary: (input) =>
      view(input).pipe(
        Effect.map((mr) => {
          const { headSha, additions: _additions, deletions: _deletions, ...item } = summary(mr);
          return {
            ...item,
            ...(headSha ? { headSha } : {}),
            ...(mr.ChangesCount !== undefined ? { changedFiles: mr.ChangesCount } : {}),
          };
        }),
      ),
    getChangeRequestChecks: Effect.fn(function* (input) {
      const mr = yield* view(input);
      return { state: mr.Status, checks: yield* checksFor(input, summary(mr).headSha) };
    }),
    getChangeRequest: Effect.fn(function* (input) {
      const mr = yield* view(input);
      const item = summary(mr);
      const args = mrArgs(input);
      const [checks, stats] = yield* Effect.all(
        [
          checksFor(input, item.headSha),
          read(input.cwd, ["mr", "diff", "--stat", ...args], Stats, diffOptions),
        ],
        { concurrency: 2 },
      );
      return {
        ...item,
        headSha: item.headSha ?? null,
        body: mr.Description ?? "",
        changedFiles: stats.Files.length,
        additions: stats.Files.reduce((n, f) => n + (f.LinesInserted ?? 0), 0),
        deletions: stats.Files.reduce((n, f) => n + (f.LinesDeleted ?? 0), 0),
        reviewers: (mr.Reviewers ?? []).map((r) => actor(r.User ?? r)),
        mergeCommitSha: mr.MergeCommitId ?? null,
        checks,
        mergeCapabilities: { merge: false, squash: false, rebase: false },
        viewerPermissions: permissions,
      };
    }),
    getChangeRequestActivity: Effect.fn(function* (input) {
      const [result, mr] = yield* Effect.all(
        [read(input.cwd, ["mr", "comment", "list", ...mrArgs(input)], Threads), view(input)],
        { concurrency: 2 },
      );
      const comments: PullRequestComment[] = [];
      const reviewThreads: PullRequestReviewThread[] = [];
      for (const thread of result.Threads) {
        const position = thread.Positions?.at(-1);
        const path = position?.Path ?? null;
        const messages = (thread.Comments ?? []).map((c) => ({
          id: String(c.Id),
          author: c.CreatedBy ? { login: c.CreatedBy, name: null, avatarUrl: null } : null,
          body: c.Content,
          createdAt: c.CreatedAt,
          editedAt: c.UpdatedAt !== c.CreatedAt ? (c.UpdatedAt ?? null) : null,
          url: null,
        }));
        if (!path) {
          for (const message of messages)
            comments.push({ ...message, kind: "issue-comment", path: null, reviewState: null });
          continue;
        }
        const endLine = position?.EndLine;
        reviewThreads.push({
          id: String(thread.Id),
          path,
          line: endLine && endLine > 0 ? endLine : null,
          side: position?.Side === "old" ? "left" : "right",
          isResolved: thread.Status === "resolved",
          isOutdated: thread.Outdated === true,
          comments: messages,
        });
      }
      for (const review of mr.ReviewStatus?.EffectiveReviews ?? []) {
        comments.push({
          id: review.Id,
          kind: "review",
          author: review.CreatedBy ? actor(review.CreatedBy) : null,
          body: review.Content ?? "",
          createdAt: review.CreatedAt,
          url: null,
          path: null,
          reviewState:
            review.Status === "disapproved" ? "CHANGES_REQUESTED" : review.Status.toUpperCase(),
        });
      }
      comments.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      return {
        comments,
        commentCount: comments.length + reviewThreads.reduce((n, t) => n + t.comments.length, 0),
        commentsTruncated: false,
        reviewThreads,
        commits: [],
      };
    }),
    getCompareDiff: Effect.fn("Codebase.getCompareDiff")(function* (input) {
      const { baseRef, headRef, repository, cwd, path, straight = false } = input;
      if (!validCompareRef(baseRef) || !validCompareRef(headRef))
        return yield* failure("repo compare", "Invalid comparison ref.");
      const args = [
        "repo",
        "compare",
        "-R",
        repository,
        "--base=" + baseRef,
        "--head=" + headRef,
        ...(straight ? ["--straight"] : []),
      ];
      const offset = Number(input.cursor ?? 0);
      if (
        path === undefined &&
        input.cursor !== undefined &&
        (!/^\d+$/u.test(input.cursor) || !Number.isSafeInteger(offset))
      )
        return yield* failure("repo compare", "Invalid compare cursor.");
      let stats: CompareFiles = [];
      if (path === undefined) {
        const key = [repository, baseRef, headRef, straight].join("\0");
        const cached = compareStats.get(key);
        if (offset > 0 && cached && cached.expires > (yield* Clock.currentTimeMillis)) {
          stats = cached.files;
        } else {
          stats = (yield* read(cwd, [...args, "--stat"], Stats, diffOptions)).Files;
          compareStats.delete(key);
          if (compareStats.size >= 32) compareStats.delete(compareStats.keys().next().value!);
          compareStats.set(key, {
            files: stats,
            expires: (yield* Clock.currentTimeMillis) + 300_000,
          });
        }
      }
      const batch = selectCompareBatch(stats, offset);
      const nextOffset = offset + batch.length;
      const filters =
        path !== undefined
          ? ["--file=" + path]
          : offset > 0 || nextOffset < stats.length
            ? batch.map((file) => "--file=" + file.Path)
            : [];
      const result =
        path !== undefined || batch.length > 0
          ? yield* read(cwd, [...args, ...filters], Diff, diffOptions)
          : { Files: [] };
      const statsByPath = new Map(batch.map((file) => [file.Path, file]));
      const files = new Map(result.Files.map((file) => [file.Path, file]));
      const fromStatsOnly = new Set<string>();
      // Keep header-only entries for files the host omitted entirely, so they can be opened.
      for (const stat of batch) {
        if (!files.has(stat.Path)) {
          fromStatsOnly.add(stat.Path);
          files.set(stat.Path, { Path: stat.Path, ChangeType: stat.ChangeType ?? "modified" });
        }
      }
      const omittedFileStats = [];
      let additions = 0;
      let deletions = 0;
      const patches: string[] = [];
      for (const file of files.values()) {
        const stat = statsByPath.get(file.Path);
        const inserted = stat?.LinesInserted ?? file.RawPatch?.match(/^\+/gmu)?.length ?? 0;
        const deleted = stat?.LinesDeleted ?? file.RawPatch?.match(/^-/gmu)?.length ?? 0;
        additions += inserted;
        deletions += deleted;
        const withheld =
          file.TooLarge === true ||
          fromStatsOnly.has(file.Path) ||
          (!file.RawPatch && !file.IsBinary && (inserted > 0 || deleted > 0));
        if (withheld)
          omittedFileStats.push({ path: file.Path, additions: inserted, deletions: deleted });
        patches.push(
          filePatch(withheld && path === undefined ? { ...file, RawPatch: undefined } : file),
        );
      }
      return {
        patch: patches.join(""),
        truncated: omittedFileStats.length > 0,
        omittedFileStats,
        nextCursor: nextOffset < stats.length ? String(nextOffset) : null,
        withheldFilesReadable: true,
        changedFiles: path === undefined ? stats.length : files.size,
        additions:
          path === undefined ? stats.reduce((n, f) => n + (f.LinesInserted ?? 0), 0) : additions,
        deletions:
          path === undefined ? stats.reduce((n, f) => n + (f.LinesDeleted ?? 0), 0) : deletions,
        ...(path === undefined &&
          (offset === 0 || stats.length === 0) && {
            fileStats: stats.map((file) => ({
              path: file.Path,
              ...(file.ChangeType && { changeType: file.ChangeType }),
              additions: file.LinesInserted ?? 0,
              deletions: file.LinesDeleted ?? 0,
            })),
          }),
        baseRef,
        headRef,
        straight,
        url: `https://${HOST}/${repository}/compare/${encodeURIComponent(baseRef)}${straight ? ".." : "..."}${encodeURIComponent(headRef)}`,
      };
    }),
    getDiff: Effect.fn(function* (input) {
      if (input.commit || input.cursor)
        return yield* failure("mr diff", "Only the current merge request diff is available.");
      const result = yield* read(
        input.cwd,
        ["mr", "diff", ...mrArgs(input), ...(input.path ? ["--file", input.path] : [])],
        Diff,
        diffOptions,
      );
      return {
        patch: result.Files.map(filePatch).join(""),
        truncated: result.Files.some((f) => f.TooLarge),
        nextCursor: null,
      };
    }),
    getViewerPermissions: () => Effect.succeed(permissions),
    runAction: unavailable,
    comment: unavailable,
    submitReview: unavailable,
    listReviewerCandidates: () => Effect.succeed({ candidates: [], truncated: false }),
    setReviewerRequest: unavailable,
    replyToThread: unavailable,
    setReaction: unavailable,
    setThreadResolution: unavailable,
  };
}
