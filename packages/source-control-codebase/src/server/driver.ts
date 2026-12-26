import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { SourceControlProviderError } from "@t3tools/contracts/sourceControl";
import { defineSourceControlDriver } from "@t3tools/source-control-core/server/driver";
import {
  SourceControlProvider,
  sourceBranch,
  repositoryPathFromRemoteUrl,
  type SourceControlProviderContext,
} from "@t3tools/source-control-core/server/SourceControlProvider";
import { definition, parseChangeRequestUrl } from "../shared/definition.ts";
import { makeCli, discovery, failure } from "./cli.ts";
import { MR, Page, Repo, summary } from "./model.ts";
import { makePulls } from "./pulls.ts";

function changeRequest(mr: typeof MR.Type) {
  const item = summary(mr);
  return {
    provider: definition.kind,
    number: item.number,
    title: item.title,
    url: item.url,
    baseRefName: item.baseBranch,
    headRefName: item.headBranch,
    headRepositoryNameWithOwner: item.headRepositoryNameWithOwner,
    ...(item.headSha ? { headSha: item.headSha } : {}),
    state: item.state,
    isDraft: item.isDraft,
    closedAt: item.closedAt,
    mergedAt: item.mergedAt,
    updatedAt: Option.map(DateTime.make(item.updatedAt), DateTime.toUtc),
  };
}
function repoArgs(context?: SourceControlProviderContext, override?: string) {
  const repository = override ?? (context ? repositoryPathFromRemoteUrl(context.remoteUrl) : null);
  return repository ? ["-R", repository] : [];
}
export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: Effect.gen(function* () {
    const read = yield* makeCli;
    const sourceError = (cwd: string, operation: string, detail: string) =>
      new SourceControlProviderError({
        provider: definition.kind,
        cwd,
        operation,
        command: "codebase",
        detail,
      });
    const unsupported =
      (operation: string) =>
      ({ cwd }: { cwd: string }) =>
        Effect.fail(
          sourceError(
            cwd,
            operation,
            "This operation is not available through the Codebase integration.",
          ),
        );
    return {
      discovery,
      pullRequests: makePulls(read),
      sourceControl: SourceControlProvider.of({
        kind: definition.kind,
        listChangeRequests: Effect.fn(
          function* (input) {
            const states = input.state === "all" ? ["open", "closed", "merged"] : [input.state];
            const limit = Math.min(100, Math.max(input.limit ?? 20, 1));
            const rows = yield* Effect.forEach(
              states,
              (state) =>
                read(
                  input.cwd,
                  [
                    "mr",
                    "list",
                    "--verbose",
                    "--source-branch",
                    sourceBranch(input),
                    "--status",
                    state,
                    "--page-size",
                    String(limit),
                    ...repoArgs(input.context, input.repository),
                  ],
                  Page,
                ),
              { concurrency: 3 },
            );
            return rows
              .flatMap((r) => r.MergeRequests)
              .sort((a, b) => Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt))
              .slice(0, limit)
              .map(changeRequest);
          },
          (effect, input) =>
            effect.pipe(
              Effect.mapError((e) => sourceError(input.cwd, "listChangeRequests", e.detail)),
            ),
        ),
        getChangeRequest: Effect.fn(
          function* (input) {
            const url = URL.parse(input.reference);
            const link = url ? parseChangeRequestUrl(url) : null;
            const number =
              link?.number ??
              (/^#?\d+$/u.test(input.reference) ? Number(input.reference.replace("#", "")) : 0);
            if (!Number.isSafeInteger(number) || number < 1)
              return yield* failure("mr view", "Invalid Codebase MR reference.");
            return changeRequest(
              yield* read(
                input.cwd,
                [
                  "mr",
                  "view",
                  "--verbose",
                  "-N",
                  String(number),
                  ...repoArgs(input.context, link?.repository),
                ],
                MR,
              ),
            );
          },
          (effect, input) =>
            effect.pipe(
              Effect.mapError((e) => sourceError(input.cwd, "getChangeRequest", e.detail)),
            ),
        ),
        getRepositoryCloneUrls: Effect.fn("Codebase.getRepositoryCloneUrls")((input) =>
          read(input.cwd, ["repo", "view", "-R", input.repository], Repo).pipe(
            Effect.map((repo) => ({
              nameWithOwner: repo.Path,
              url: repo.CloneURL,
              sshUrl: repo.SSHURL,
            })),
            Effect.mapError((e) => sourceError(input.cwd, "getRepositoryCloneUrls", e.detail)),
          ),
        ),
        getDefaultBranch: Effect.fn("Codebase.getDefaultBranch")((input) =>
          read(input.cwd, ["repo", "view", ...repoArgs(input.context)], Repo).pipe(
            Effect.map((repo) => repo.DefaultBranch),
            Effect.mapError((e) => sourceError(input.cwd, "getDefaultBranch", e.detail)),
          ),
        ),
        createChangeRequest: unsupported("createChangeRequest"),
        checkoutChangeRequest: unsupported("checkoutChangeRequest"),
        createRepository: unsupported("createRepository"),
      }),
    };
  }),
});
