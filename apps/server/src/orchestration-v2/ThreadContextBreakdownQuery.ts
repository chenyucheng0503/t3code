import {
  OrchestrationV2GetThreadContextBreakdownError,
  type OrchestrationV2GetThreadContextBreakdownInput,
  type OrchestrationV2GetThreadContextBreakdownResult as Result,
} from "@t3tools/contracts/orchestrationV2";
import { hasLatestContextUsage } from "@t3tools/contracts/providerRuntime";
import { AntigravitySettings, CodexSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import { antigravityContextBudget } from "../provider/acp/AntigravityContextBudget.ts";
import { readAntigravityContextBreakdown } from "../provider/acp/AntigravityContextBreakdown.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import { readCodexContextBreakdown } from "../provider/codexContextBreakdown.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export class ThreadContextBreakdownQuery extends Context.Service<
  ThreadContextBreakdownQuery,
  {
    readonly getThreadContextBreakdown: (
      input: OrchestrationV2GetThreadContextBreakdownInput,
    ) => Effect.Effect<Result, OrchestrationV2GetThreadContextBreakdownError>;
  }
>()("t3/orchestration-v2/ThreadContextBreakdownQuery") {}

const decodeAntigravitySettings = Schema.decodeUnknownEffect(AntigravitySettings);
const decodeCodexSettings = Schema.decodeUnknownEffect(CodexSettings);
const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const getThreadContextBreakdown = Effect.fn(
    "ThreadContextBreakdownQuery.getThreadContextBreakdown",
  )(
    function* (input: OrchestrationV2GetThreadContextBreakdownInput) {
      const { thread, providerThreads, providerTurns, attempts } = yield* threads.getThreadRecords(
        input.threadId,
        ["providerThreads", "providerTurns", "attempts"],
      );
      const provider =
        providerThreads.find((p) => p.id === thread.activeProviderThreadId) ??
        providerThreads.toSorted(
          (a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt),
        )[0];
      const turn = providerTurns
        .filter((turn) => (!provider || turn.providerThreadId === provider.id) && turn.tokenUsage)
        .toSorted(
          (a, b) => Date.parse(b.tokenUsage!.updatedAt) - Date.parse(a.tokenUsage!.updatedAt),
        )[0];
      const usage = turn?.tokenUsage;
      const snapshot = provider?.contextUsage;
      const latest = hasLatestContextUsage(snapshot, usage) ? snapshot : usage;
      const used = latest?.usedTokens ?? snapshot?.usedTokens ?? null;
      const reportedMax = latest?.maxTokens || snapshot?.maxTokens || null;
      const config =
        provider?.driver === "antigravity"
          ? yield* decodeAntigravitySettings(
              (yield* settings.getSettings).providerInstances[provider.providerInstanceId]
                ?.config ?? {},
            )
          : undefined;
      const budget = antigravityContextBudget(
        config?.contextWindow,
        config?.autoCompactWindow,
        reportedMax,
      );
      const max = budget.maxTokens;
      const threshold =
        budget.autoCompactThreshold ??
        latest?.autoCompactThreshold ??
        snapshot?.autoCompactThreshold ??
        null;
      const updatedAt =
        (latest === snapshot ? snapshot?.reportedAt : usage?.updatedAt) ??
        (provider?.contextUsage ? DateTime.formatIso(provider.updatedAt) : null);
      const supported = provider?.driver === "antigravity" || provider?.driver === "codex";
      const empty: Result = {
        status: supported ? "unavailable" : "unsupported",
        ...(provider && { provider: provider.driver }),
        model: turn?.model ?? null,
        usedTokens: used,
        maxTokens: max,
        autoCompactThreshold: threshold,
        updatedAt,
        totalCategoryTokens: 0,
        categories: [],
      };
      if (!provider || !supported) return empty;
      const attempt = attempts
        .filter((a) => a.providerThreadId === provider.id)
        .toSorted(
          (a, b) =>
            (b.startedAt ? DateTime.toEpochMillis(b.startedAt) : 0) -
              (a.startedAt ? DateTime.toEpochMillis(a.startedAt) : 0) ||
            b.attemptOrdinal - a.attemptOrdinal,
        )[0];
      const sessionId = attempt?.nativeThreadId ?? provider.nativeThreadRef?.nativeId;
      if (!sessionId) return empty;
      const reported = { sessionId, reportedUsedTokens: used, reportedMaxTokens: max };
      let result: Result | null;
      if (provider.driver === "antigravity") {
        const directories = yield* resolveAntigravityInstanceDirectories(
          stateDir,
          provider.providerInstanceId,
        ).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.provideService(Path.Path, path),
        );
        result = yield* Effect.promise(() =>
          readAntigravityContextBreakdown({
            ...reported,
            profileDirectory: directories.profile,
            fallbackConversationDirs: [path.join(home, ".gemini", "antigravity", "conversations")],
          }),
        );
      } else {
        const instance = (yield* settings.getSettings).providerInstances[
          provider.providerInstanceId
        ];
        const config = yield* decodeCodexSettings(instance?.config ?? {});
        const envHome = instance?.environment?.findLast((v) => v.name === "CODEX_HOME")?.value;
        const layout = yield* resolveCodexHomeLayout(
          typeof envHome === "string" && !config.homePath.trim() && !config.shadowHomePath.trim()
            ? { ...config, homePath: envHome }
            : config,
        ).pipe(
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        result = yield* Effect.promise(() =>
          readCodexContextBreakdown({ ...reported, sharedHomePath: layout.sharedHomePath }),
        );
      }
      return result
        ? {
            ...result,
            model: result.model ?? empty.model,
            autoCompactThreshold: threshold ?? result.autoCompactThreshold ?? null,
            updatedAt,
          }
        : empty;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadContextBreakdownError({ threadId: input.threadId, cause }),
        ),
      ),
  );
  return ThreadContextBreakdownQuery.of({ getThreadContextBreakdown });
});
export const layer = Layer.effect(ThreadContextBreakdownQuery, make);
