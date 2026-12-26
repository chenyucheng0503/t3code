import * as S from "effect/Schema";
import { toIsoUtc } from "@t3tools/source-control-core/server/pullRequestUtils";
import type { PullRequestActor, PullRequestCheckStatus } from "@t3tools/contracts/pullRequest";
import type { ProviderChangeRequest } from "@t3tools/source-control-core/server/PullRequestProvider";

const string = S.optional(S.NullOr(S.String));
const person = S.Struct({
  Username: S.String,
  DisplayName: S.optional(S.NullOr(S.Union([S.String, S.Struct({ Content: S.String })]))),
  AvatarURL: string,
});
export const Auth = S.Struct({
  Authenticated: S.Boolean,
  Valid: S.Boolean,
  User: S.optional(person),
});
export const Repo = S.Struct({
  Path: S.String,
  DefaultBranch: S.String,
  CloneURL: S.String,
  SSHURL: S.String,
});
export const MR = S.Struct({
  Number: S.Number,
  Title: S.String,
  URL: S.String,
  Status: S.Literals(["open", "merged", "closed"]),
  SourceBranchName: S.String,
  TargetBranchName: S.String,
  CreatedAt: S.String,
  UpdatedAt: S.String,
  Description: string,
  Draft: S.optional(S.Boolean),
  CreatedBy: S.optional(person),
  MergedAt: string,
  ClosedAt: string,
  MergeCommitId: string,
  ChangesCount: S.optional(S.Number),
  Versions: S.optional(S.Array(S.Struct({ Number: S.Number, SourceCommitId: S.String }))),
  Reviewers: S.optional(
    S.Array(
      S.Struct({
        ...person.fields,
        User: S.optional(person),
      }),
    ),
  ),
  ReviewStatus: S.optional(
    S.Struct({
      Status: S.String,
      ApprovedBy: S.optional(S.Array(person)),
      EffectiveReviews: S.optional(
        S.Array(
          S.Struct({
            Id: S.String,
            Status: S.String,
            Content: string,
            CreatedAt: S.String,
            CreatedBy: S.optional(person),
          }),
        ),
      ),
    }),
  ),
  SourceRepository: S.optional(S.Struct({ Path: S.String })),
  Labels: S.optional(S.Array(S.Struct({ Name: S.String, Color: string, Description: string }))),
  CheckRunSummaryStatus: string,
});
export const Page = S.Struct({ MergeRequests: S.Array(MR), TotalCount: S.Number });
export const Checks = S.Struct({
  TotalCount: S.Number,
  CheckRuns: S.Array(
    S.Struct({
      Name: S.String,
      Status: S.String,
      Conclusion: string,
      Description: string,
      DetailsURL: string,
    }),
  ),
});
export const Threads = S.Struct({
  Threads: S.Array(
    S.Struct({
      Id: S.Union([S.String, S.Number]),
      Status: S.String,
      Outdated: S.optional(S.Boolean),
      Positions: S.optional(
        S.Array(S.Struct({ Path: string, Side: string, EndLine: S.optional(S.Number) })),
      ),
      Comments: S.optional(
        S.Array(
          S.Struct({
            Id: S.Union([S.String, S.Number]),
            Content: S.String,
            CreatedAt: S.String,
            CreatedBy: string,
            UpdatedAt: string,
          }),
        ),
      ),
    }),
  ),
});
export const Stats = S.Struct({
  Files: S.Array(
    S.Struct({
      Path: S.String,
      ChangeType: string,
      LinesInserted: S.optional(S.Number),
      LinesDeleted: S.optional(S.Number),
    }),
  ),
});
export const Diff = S.Struct({
  Files: S.Array(
    S.Struct({
      Path: S.String,
      FromPath: string,
      ChangeType: S.String,
      RawPatch: string,
      TooLarge: S.optional(S.Boolean),
      IsBinary: S.optional(S.Boolean),
      FromMode: S.optional(S.Number),
      ToMode: S.optional(S.Number),
    }),
  ),
});

export const actor = (user: typeof person.Type): PullRequestActor => ({
  login: user.Username,
  name:
    typeof user.DisplayName === "string" ? user.DisplayName : (user.DisplayName?.Content ?? null),
  avatarUrl: user.AvatarURL ?? null,
});
export function summary(mr: typeof MR.Type) {
  const review = mr.ReviewStatus?.Status;
  const ci = mr.CheckRunSummaryStatus;
  return {
    number: mr.Number,
    title: mr.Title,
    url: mr.URL,
    headBranch: mr.SourceBranchName,
    headSha: mr.Versions?.length
      ? mr.Versions.reduce((latest, version) => (version.Number > latest.Number ? version : latest))
          .SourceCommitId
      : undefined,
    baseBranch: mr.TargetBranchName,
    state: mr.Status,
    isDraft: mr.Draft ?? false,
    createdAt: toIsoUtc(mr.CreatedAt),
    updatedAt: toIsoUtc(mr.UpdatedAt),
    mergedAt: mr.MergedAt ?? null,
    closedAt: mr.ClosedAt ?? null,
    author: mr.CreatedBy ? actor(mr.CreatedBy) : null,
    mergeability: "unknown",
    additions: 0,
    deletions: 0,
    labels: (mr.Labels ?? []).map((l) => ({
      name: l.Name,
      color: l.Color?.replace(/^#/u, "") ?? null,
      description: l.Description ?? null,
    })),
    headRepositoryNameWithOwner: mr.SourceRepository?.Path ?? null,
    reviewRequestLogins: (mr.Reviewers ?? []).map((r) => r.User?.Username ?? r.Username),
    reviewDecision:
      review === "passed" && mr.ReviewStatus?.ApprovedBy?.length
        ? "approved"
        : review === "disapproved"
          ? "changes-requested"
          : review === "pending"
            ? "review-required"
            : null,
    checksState:
      ci === "passed"
        ? "passing"
        : ci === "failed"
          ? "failing"
          : ci === "pending"
            ? "pending"
            : null,
  } as const satisfies ProviderChangeRequest & { headSha: string | undefined };
}
export function checkStatus(run: (typeof Checks.Type.CheckRuns)[number]): PullRequestCheckStatus {
  if (run.Status !== "completed") return "pending";
  switch (run.Conclusion) {
    case "succeeded":
    case "success":
      return "success";
    case "failed":
    case "failure":
    case "timed_out":
      return "failure";
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "skipped":
      return "skipped";
    case "warning":
    case "neutral":
      return "neutral";
    case "operation_required":
    case "action_required":
      return "action-required";
    default:
      return "pending";
  }
}
function pathToken(path: string) {
  return /[\s"\\]/u.test(path) ? JSON.stringify(path) : path;
}
export function filePatch(file: (typeof Diff.Type.Files)[number]) {
  const old = file.FromPath ?? file.Path;
  const a = pathToken("a/" + old),
    b = pathToken("b/" + file.Path);
  const header = [`diff --git ${a} ${b}`];
  if (file.ChangeType === "added")
    header.push("new file mode " + (file.ToMode || 0o100644).toString(8));
  else if (file.ChangeType === "deleted")
    header.push("deleted file mode " + (file.FromMode || 0o100644).toString(8));
  else if (file.FromMode && file.ToMode && file.FromMode !== file.ToMode) {
    header.push("old mode " + file.FromMode.toString(8), "new mode " + file.ToMode.toString(8));
  }
  if (old !== file.Path)
    header.push("rename from " + pathToken(old), "rename to " + pathToken(file.Path));
  if (file.IsBinary) header.push(`Binary files ${a} and ${b} differ`);
  else if (file.RawPatch)
    header.push(
      "--- " + (file.ChangeType === "added" ? "/dev/null" : a),
      "+++ " + (file.ChangeType === "deleted" ? "/dev/null" : b),
      file.RawPatch.replace(/\n$/u, ""),
    );
  return header.join("\n") + "\n";
}
