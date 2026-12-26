import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  seedGeneration,
  nativeGeneration,
} from "../provider/acp/AntigravityContextBreakdown.testkit.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as ThreadContextBreakdownQuery from "./ThreadContextBreakdownQuery.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const infrastructure = Layer.merge(NodeServices.layer, NodeCrypto.layer);
it.layer(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "context-query-" }),
    infrastructure,
  ),
)("ThreadContextBreakdownQuery", (it) => {
  it.effect(
    "reads the active provider instance and attempt, retaining usage for unsupported or missing sessions",
    () =>
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const codexHome = path.join(stateDir, "custom-codex");
        const codexDir = path.join(codexHome, "sessions");
        yield* fs.makeDirectory(codexDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(codexDir, "rollout-native.jsonl"),
          JSON.stringify({
            type: "response_item",
            payload: { type: "message", role: "user", content: [{ text: "hello" }] },
          }),
        );
        const instanceId = ProviderInstanceId.make("my-instance");
        const { profile } = yield* resolveAntigravityInstanceDirectories(stateDir, instanceId);
        seedGeneration(
          path.join(profile, "antigravity-acp", "conversations"),
          "native",
          nativeGeneration,
        );
        for (const [driver, sessionId, status] of [
          ["antigravity", "native", "available"],
          ["codex", "native", "available"],
          ["testing", "native", "unsupported"],
          ["antigravity", "missing", "unavailable"],
          ["codex", "missing", "unavailable"],
        ] as const) {
          const records = {
            thread: { activeProviderThreadId: "current" },
            providerThreads: [
              { id: "old", driver: "testing" },
              {
                id: "current",
                driver,
                providerInstanceId: instanceId,
                nativeThreadRef: { nativeId: "old-session" },
                contextUsage: { maxTokens: 1000000 },
              },
            ],
            providerTurns: [
              {
                providerThreadId: "current",
                tokenUsage: {
                  usedTokens: 37,
                  updatedAt: "2026-12-01T00:00:00Z",
                  autoCompactThreshold: 800,
                },
              },
            ],
            attempts: [{ providerThreadId: "current", nativeThreadId: sessionId }],
          };
          const result = yield* ThreadContextBreakdownQuery.ThreadContextBreakdownQuery.use(
            (service) =>
              service.getThreadContextBreakdown({ threadId: ThreadId.make("app-thread") }),
          ).pipe(
            Effect.provide(
              ThreadContextBreakdownQuery.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    Layer.mock(ThreadManagement.ThreadManagementService)({
                      getThreadRecords: () => Effect.succeed(records as never),
                    }),
                    Layer.mock(ServerSettings.ServerSettingsService)({
                      getSettings: Effect.succeed({
                        providerInstances: {
                          [instanceId]: {
                            driver,
                            config:
                              driver === "antigravity"
                                ? { contextWindow: "512000" }
                                : { homePath: codexHome },
                          },
                        },
                      } as never),
                    }),
                    Layer.succeed(HostProcess.HomeDirectory, stateDir),
                  ),
                ),
              ),
            ),
          );
          expect(result).toMatchObject({
            provider: driver,
            status,
            usedTokens: 37,
            maxTokens: driver === "antigravity" ? 512000 : 1000000,
            autoCompactThreshold: driver === "antigravity" ? 460800 : 800,
            totalCategoryTokens: status === "available" ? 37 : 0,
          });
        }
      }),
  );
});
