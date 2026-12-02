import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import { SourceControlHost } from "@t3tools/source-control-core/server/SourceControlHost";
import {
  isMissingExecutable,
  providerAuth,
  type SourceControlCliDiscoverySpec,
} from "@t3tools/source-control-core/server/discovery";
import { definition, HOST } from "../shared/definition.ts";
import { Auth } from "./model.ts";

export const discovery: SourceControlCliDiscoverySpec = {
  type: "cli",
  kind: definition.kind,
  label: definition.label,
  executable: "codebase",
  versionArgs: ["--version"],
  authArgs: ["auth", "status"],
  installHint: "Install Codebase CLI and run codebase auth login on the T3 server.",
  parseAuth: ({ stdout }) => {
    try {
      const auth = S.decodeSync(S.fromJsonString(Auth))(stdout);
      if (auth.Authenticated && auth.Valid)
        return providerAuth({ status: "authenticated", host: HOST, account: auth.User?.Username });
      return providerAuth({ status: "unauthenticated", detail: "Run codebase auth login." });
    } catch {
      return providerAuth({ status: "unknown" });
    }
  },
};

export const failure = (
  operation: string,
  detail: string,
  reason: PullRequestProviderError["reason"] = "failed",
) => new PullRequestProviderError({ provider: definition.kind, operation, detail, reason });

export const makeCli = Effect.gen(function* () {
  const { process } = yield* SourceControlHost;
  return function read<A>(cwd: string, args: readonly string[], schema: S.Codec<A, unknown>) {
    const operation = args.slice(0, 2).join(" ");
    return Effect.gen(function* () {
      const result = yield* process
        .run({
          cwd,
          operation,
          command: "codebase",
          args,
          timeoutMs: 30000,
          maxOutputBytes: 16 * 1024 * 1024,
          outputMode: "error",
          concurrency: { key: "codebase", limit: 4 },
        })
        .pipe(
          Effect.mapError((e) =>
            failure(operation, e.message, isMissingExecutable(e) ? "missing-tool" : "failed"),
          ),
        );
      const json = yield* S.decodeEffect(S.fromJsonString(S.Unknown))(result.stdout).pipe(
        Effect.mapError(() => failure(operation, "Invalid JSON from Codebase CLI.")),
      );
      if (typeof json === "object" && json && ("Error" in json || "Code" in json)) {
        const code = String("Code" in json ? json.Code : json.Error);
        const reason = /not.?found/i.test(code)
          ? "not-found"
          : /forbidden|denied/i.test(code)
            ? "forbidden"
            : /unauth/i.test(code)
              ? "unauthenticated"
              : "failed";
        return yield* failure(operation, code, reason);
      }
      return yield* S.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(() => failure(operation, "Unexpected response shape from Codebase CLI.")),
      );
    });
  };
});
export type Cli = Effect.Success<typeof makeCli>;
