import { msg } from "gt-i18n";
import { type MarkedText, markedTextEnglish } from "../errors/translatable.ts";
import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import type { PullRequestDiffInput, PullRequestDiffResult } from "@t3tools/contracts/pullRequest";
import type {
  PullRequestCompareDiffInput,
  PullRequestCompareDiffResult,
} from "@t3tools/contracts/pullRequest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { type RemoteEnvironmentRequestError } from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";

const DEFAULT_PULL_REQUEST_DIFF_TIMEOUT_MS = 120_000;

export class PullRequestDiffCredentialRejectedError extends Schema.TaggedError<PullRequestDiffCredentialRejectedError>()(
  "PullRequestDiffCredentialRejectedError",
  {
    repository: Schema.String,
    number: Schema.optional(Schema.Number),
    traceId: Schema.String,
    cause: EnvironmentAuthInvalidError,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    if (this.cause.credentialFailureReason === "session_expired") {
      return [
        msg("This environment session has expired. Refresh the page or pair this device again."),
      ];
    }
    if (this.cause.credentialFailureReason === "session_revoked") {
      return [
        msg("This environment session was revoked. Pair this device again to restore access."),
      ];
    }
    return [
      msg(
        "This environment session is no longer valid (invalid_credential). Refresh the page or quit and reopen T3 Code.",
      ),
    ];
  }
}

export type PullRequestDiffLoadError =
  | RemoteEnvironmentRequestError
  | PullRequestDiffCredentialRejectedError;

export const fetchEnvironmentPullRequestDiff = Effect.fn(
  "clientRuntime.state.fetchEnvironmentPullRequestDiff",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly diff: PullRequestDiffInput;
  readonly signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]
  >;
  readonly timeoutMs?: number;
}) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    group: "pullRequests",
    method: "POST",
    url: (urls) => urls.diff(),
    timeoutMs: input.timeoutMs ?? DEFAULT_PULL_REQUEST_DIFF_TIMEOUT_MS,
    request: ({ client, headers }) => client.diff({ payload: input.diff, headers }),
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "EnvironmentAuthInvalidError" && error.reason === "invalid_credential"
        ? new PullRequestDiffCredentialRejectedError({
            repository: input.diff.repository,
            number: input.diff.number,
            traceId: error.traceId,
            cause: error,
          })
        : error,
    ),
  );
});

export class PullRequestDiffLoader extends Context.Service<
  PullRequestDiffLoader,
  {
    readonly loadCompareDiff: (
      prepared: PreparedConnection,
      input: PullRequestCompareDiffInput,
    ) => Effect.Effect<PullRequestCompareDiffResult, PullRequestDiffLoadError>;
    readonly load: (
      prepared: PreparedConnection,
      input: PullRequestDiffInput,
    ) => Effect.Effect<PullRequestDiffResult, PullRequestDiffLoadError>;
  }
>()("@t3tools/client-runtime/state/pullRequestDiffHttp/PullRequestDiffLoader") {}

export const layer: Layer.Layer<PullRequestDiffLoader, never, HttpClient.HttpClient> = Layer.effect(
  PullRequestDiffLoader,
  Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;
    const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
    const remoteAuthorization = yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    );
    // The HTTP fetch owns the load span.
    return PullRequestDiffLoader.of({
      loadCompareDiff: Effect.fn("PullRequestDiffLoader.loadCompareDiff")(
        function* (prepared, input) {
          return yield* executeAuthenticatedEnvironmentHttpRequest({
            prepared,
            signer,
            remoteAuthorization,
            group: "pullRequests",
            method: "POST",
            url: (urls) => urls.compareDiff(),
            timeoutMs: DEFAULT_PULL_REQUEST_DIFF_TIMEOUT_MS,
            request: ({ client, headers }) => client.compareDiff({ payload: input, headers }),
          }).pipe(
            Effect.mapError((error) =>
              error._tag === "EnvironmentAuthInvalidError" && error.reason === "invalid_credential"
                ? new PullRequestDiffCredentialRejectedError({
                    repository: input.repository,
                    traceId: error.traceId,
                    cause: error,
                  })
                : error,
            ),
          );
        },
        Effect.provideService(HttpClient.HttpClient, httpClient),
      ),
      load: Effect.fnUntraced(
        function* (prepared, input) {
          return yield* fetchEnvironmentPullRequestDiff({
            prepared,
            diff: input,
            signer,
            remoteAuthorization,
          });
        },
        Effect.provideService(HttpClient.HttpClient, httpClient),
      ),
    });
  }),
);
