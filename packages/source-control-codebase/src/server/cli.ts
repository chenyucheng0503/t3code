import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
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

const decodeAuthJson = S.decodeSync(S.fromJsonString(Auth));
const decodeUnknownJson = S.decodeEffect(S.fromJsonString(S.Unknown));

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
      const auth = decodeAuthJson(stdout);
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

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export function makeCliFromProcess(process: SourceControlHost["Service"]["process"]) {
  return function read<A>(
    cwd: string,
    args: readonly string[],
    schema: S.Codec<A, unknown>,
    options?: { readonly timeoutMs?: number },
  ) {
    const operation = args.slice(0, 2).join(" ");
    return Effect.gen(function* () {
      const earlyJson = yield* Deferred.make<object>();
      let chunks: Uint8Array[] | undefined = [];
      let bytes = 0;
      const runProcess = process
        .run({
          cwd,
          operation,
          command: "codebase",
          args,
          timeoutMs: options?.timeoutMs ?? 30_000,
          maxOutputBytes: MAX_OUTPUT_BYTES,
          onStdoutChunk(chunk) {
            if (!chunks) return;
            bytes += chunk.byteLength;
            if (bytes > MAX_OUTPUT_BYTES) {
              chunks = undefined;
              return;
            }
            chunks.push(chunk);
            if (!chunk.includes(0x0a)) return;
            try {
              const parsed: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
              if (typeof parsed !== "object" || parsed === null) return;
              if (!("Error" in parsed || "Code" in parsed)) S.decodeSync(schema)(parsed);
              chunks = undefined;
              Deferred.doneUnsafe(earlyJson, Effect.succeed(parsed));
            } catch {
              // A multiline response may still be incomplete.
            }
          },
          outputMode: "error",
          concurrency: { key: "codebase", limit: 4 },
        })
        .pipe(
          Effect.mapError((e) =>
            failure(operation, e.message, isMissingExecutable(e) ? "missing-tool" : "failed"),
          ),
          Effect.flatMap((result) =>
            decodeUnknownJson(result.stdout).pipe(
              Effect.mapError(() => failure(operation, "Invalid JSON from Codebase CLI.")),
            ),
          ),
        );
      // Codebase CLI's prerun telemetry can stall Node exit for ~30s after emitting complete JSON.
      // Give normal exits a grace period before interrupting the process and using its response.
      const json = yield* Effect.raceFirst(
        runProcess,
        Deferred.await(earlyJson).pipe(Effect.tap(() => Effect.sleep(Duration.millis(250)))),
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
}

export const makeCli = Effect.map(SourceControlHost, ({ process }) => makeCliFromProcess(process));
export type Cli = ReturnType<typeof makeCliFromProcess>;
