import type { NextTurnSuggestionGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import {
  nextTurnSuggestionContext,
  resolveNextTurnSuggestionInstructions,
} from "@t3tools/provider-core/server/textGenerationPrompts";
import { sanitizeNextTurnSuggestion } from "@t3tools/provider-core/server/textGenerationUtils";
import { TextGenerationError } from "@t3tools/contracts/git";
import * as Client from "effect-codex-app-server/client";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { buildCodexInitializeParams } from "../provider/CodexProvider.ts";

const WarmLaunch = Schema.Struct({
  binary: Schema.String,
  env: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.String)),
  launchArgs: Schema.Array(Schema.String),
  revision: Schema.optional(Schema.String),
});
export type WarmLaunch = typeof WarmLaunch.Type;
const decodeLaunch = Schema.decodeEffect(Schema.fromJsonString(WarmLaunch));
const launchKey = ({ binary, env, launchArgs, revision }: WarmLaunch) =>
  JSON.stringify({
    binary,
    env: Object.fromEntries(
      Object.keys(env)
        .sort()
        .map((name) => [name, env[name]]),
    ),
    launchArgs,
    revision,
  });

const MAX_WARM_THREADS = 8;
const MAX_REUSED_TURNS = 12;
const REUSED_SNAPSHOT_NOTE =
  "Predict only from the latest conversation snapshot above; ignore earlier snapshots in this thread and do not repeat an earlier suggestion.";

interface WarmThreadEntry {
  readonly nativeThreadId: string;
  readonly model: string;
  readonly baseInstructions: string;
  turnsUsed: number;
}

interface WarmServerEntry {
  readonly client: Client.CodexAppServerClient["Service"];
  readonly cwd: string;
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly permit: Semaphore.Semaphore;
  readonly threads: Map<string, WarmThreadEntry>;
}

const failure = (detail: string, cause?: unknown) =>
  new TextGenerationError({ operation: "generateNextTurnSuggestion", detail, cause });
const ThreadStarted = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) });
const TurnStarted = Schema.Struct({ turn: Schema.Struct({ id: Schema.String }) });

const unsubscribeThread = (client: Client.CodexAppServerClient["Service"], threadId: string) =>
  client.raw
    .request("thread/unsubscribe", { threadId })
    .pipe(Effect.timeout("500 millis"), Effect.ignore);

const touchThread = (
  threads: Map<string, WarmThreadEntry>,
  sourceThreadId: string,
  entry: WarmThreadEntry,
) => {
  threads.delete(sourceThreadId);
  threads.set(sourceThreadId, entry);
};

export const makeWarmPromptSuggestionRunner = Effect.fn("CodexWarmPromptSuggestionRunner.make")(
  function* <E, R>(
    spawn: (
      launch: WarmLaunch,
    ) => Effect.Effect<
      { child: ChildProcessSpawner.ChildProcessHandle; cwd: string },
      E,
      R | Scope.Scope
    >,
  ) {
    const activeServers = new Set<WarmServerEntry>();
    const servers = yield* RcMap.make({
      idleTimeToLive: "10 minutes",
      lookup: Effect.fn("CodexWarmPromptSuggestionRunner.open")(function* (key: string) {
        const { child, cwd } = yield* spawn(yield* decodeLaunch(key));
        const context = yield* Layer.build(Client.layerChildProcess(child));
        const client = yield* Client.CodexAppServerClient.pipe(Effect.provide(context));
        yield* client.request("initialize", buildCodexInitializeParams());
        yield* client.notify("initialized", undefined);
        const permit = yield* Semaphore.make(1);
        const entry: WarmServerEntry = {
          client,
          cwd,
          child,
          permit,
          threads: new Map(),
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            activeServers.add(entry);
          }),
          () =>
            Effect.sync(() => {
              activeServers.delete(entry);
              entry.threads.clear();
            }),
        );
        return entry;
      }),
    });

    const acquireServer = Effect.fn("CodexWarmPromptSuggestionRunner.acquire")(function* (
      launch: WarmLaunch,
    ) {
      const key = launchKey(launch);
      for (const previous of yield* RcMap.keys(servers)) {
        if (previous !== key) yield* RcMap.invalidate(servers, previous);
      }
      const acquire = RcMap.get(servers, key).pipe(
        Effect.onError(() => RcMap.invalidate(servers, key)),
      );
      let server = yield* acquire;
      if (!(yield* server.child.isRunning)) {
        yield* RcMap.invalidate(servers, key);
        server = yield* acquire;
      }
      return { key, server };
    });

    const startNativeThread = (server: WarmServerEntry, model: string, baseInstructions: string) =>
      server.client.raw
        .request("thread/start", {
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          cwd: server.cwd,
          model,
          baseInstructions,
        })
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(ThreadStarted)));

    const ensureThread = Effect.fn("CodexWarmPromptSuggestionRunner.ensureThread")(function* (
      server: WarmServerEntry,
      options: {
        readonly sourceThreadId?: string | undefined;
        readonly model: string;
        readonly baseInstructions: string;
      },
    ) {
      const { sourceThreadId, model, baseInstructions } = options;
      if (sourceThreadId === undefined) {
        const {
          thread: { id: nativeThreadId },
        } = yield* startNativeThread(server, model, baseInstructions);
        return { nativeThreadId, reused: false, cached: undefined as WarmThreadEntry | undefined };
      }

      const existing = server.threads.get(sourceThreadId);
      if (
        existing !== undefined &&
        existing.model === model &&
        existing.baseInstructions === baseInstructions &&
        existing.turnsUsed < MAX_REUSED_TURNS
      ) {
        touchThread(server.threads, sourceThreadId, existing);
        return {
          nativeThreadId: existing.nativeThreadId,
          reused: existing.turnsUsed > 0,
          cached: existing,
        };
      }

      if (existing !== undefined) {
        server.threads.delete(sourceThreadId);
        yield* unsubscribeThread(server.client, existing.nativeThreadId);
      }

      const {
        thread: { id: nativeThreadId },
      } = yield* startNativeThread(server, model, baseInstructions);
      const entry: WarmThreadEntry = {
        nativeThreadId,
        model,
        baseInstructions,
        turnsUsed: 0,
      };
      touchThread(server.threads, sourceThreadId, entry);
      while (server.threads.size > MAX_WARM_THREADS) {
        const oldestKey = server.threads.keys().next().value;
        if (oldestKey === undefined || oldestKey === sourceThreadId) break;
        const evicted = server.threads.get(oldestKey);
        server.threads.delete(oldestKey);
        if (evicted !== undefined) {
          yield* unsubscribeThread(server.client, evicted.nativeThreadId);
        }
      }
      return { nativeThreadId, reused: false, cached: entry };
    });

    const prewarm = Effect.fn("CodexWarmPromptSuggestionRunner.prewarm")(
      function* (
        launch: WarmLaunch,
        options: {
          readonly threadId: string;
          readonly model: string;
          readonly instructions?: string | undefined;
        },
      ) {
        const { key, server } = yield* acquireServer(launch);
        const baseInstructions = resolveNextTurnSuggestionInstructions(options.instructions);
        return yield* server.permit.withPermit(
          ensureThread(server, {
            sourceThreadId: options.threadId,
            model: options.model,
            baseInstructions,
          }).pipe(
            Effect.asVoid,
            Effect.scoped,
            Effect.onExit((exit) =>
              Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                ? RcMap.invalidate(servers, key)
                : Effect.void,
            ),
          ),
        );
      },
      Effect.mapError((cause) => failure("Codex prompt suggestion prewarm failed.", cause)),
    );

    const predict = Effect.fn("CodexWarmPromptSuggestionRunner.predict")(
      function* (
        launch: WarmLaunch,
        options: {
          readonly input: NextTurnSuggestionGenerationInput;
          readonly model: string;
          readonly reasoningEffort: string;
          readonly serviceTier: string | undefined;
        },
      ) {
        const { key, server } = yield* acquireServer(launch);
        const { client, permit } = server;
        const sourceThreadId = options.input.threadId;
        const baseInstructions = resolveNextTurnSuggestionInstructions(options.input.instructions);
        return yield* permit.withPermit(
          Effect.gen(function* () {
            const {
              nativeThreadId: threadId,
              reused,
              cached,
            } = yield* ensureThread(server, {
              sourceThreadId,
              model: options.model,
              baseInstructions,
            });
            let turnId: string | undefined;
            let text = "";
            const collect = yield* client.raw.notifications.pipe(
              Stream.map((message) => {
                const p = message.params;
                if (!Predicate.isObject(p) || p.threadId !== threadId) return undefined;
                if (typeof p.turnId === "string") turnId = p.turnId;
                if (
                  message.method === "turn/started" &&
                  Predicate.isObject(p.turn) &&
                  typeof p.turn.id === "string"
                )
                  turnId = p.turn.id;
                if (message.method === "item/agentMessage/delta" && typeof p.delta === "string")
                  text += p.delta;
                if (
                  message.method === "item/started" &&
                  Predicate.isObject(p.item) &&
                  !["userMessage", "agentMessage", "reasoning"].includes(String(p.item.type))
                )
                  return Effect.fail(failure("Codex attempted a tool during prediction."));
                if (message.method !== "turn/completed" || !Predicate.isObject(p.turn))
                  return undefined;
                return p.turn.status === "completed"
                  ? Effect.succeed({ suggestion: sanitizeNextTurnSuggestion(text) })
                  : Effect.fail(failure("Codex did not complete prediction."));
              }),
              Stream.filter((value) => value !== undefined),
              Stream.runHead,
              Effect.flatMap((option) =>
                option._tag === "Some"
                  ? option.value
                  : Effect.fail(failure("Codex stopped before prediction completed.")),
              ),
              Effect.forkScoped({ startImmediately: true }),
            );
            // The protocol client already responds with an RPC error for unregistered request handlers.
            const rejectRequest = yield* client.raw.requests.pipe(
              Stream.filter(
                (request) =>
                  !Predicate.isObject(request.params) ||
                  request.params.threadId === undefined ||
                  request.params.threadId === threadId,
              ),
              Stream.runForEach((request) => {
                if (Predicate.isObject(request.params) && typeof request.params.turnId === "string")
                  turnId = request.params.turnId;
                return Effect.fail(
                  failure("Codex requested a tool or approval during prediction."),
                );
              }),
              Effect.forkScoped({ startImmediately: true }),
            );
            const runTurn = client.raw
              .request("turn/start", {
                threadId,
                model: options.model,
                effort: options.reasoningEffort,
                ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
                input: [
                  {
                    type: "text",
                    text: nextTurnSuggestionContext(options.input),
                    text_elements: [],
                  },
                  ...(reused
                    ? [
                        {
                          type: "text",
                          text: REUSED_SNAPSHOT_NOTE,
                          text_elements: [],
                        },
                      ]
                    : []),
                ],
              })
              .pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(TurnStarted)),
                Effect.tap(({ turn }) =>
                  Effect.sync(() => {
                    turnId = turn.id;
                  }),
                ),
                Effect.andThen(Fiber.join(collect)),
              );
            return yield* Effect.raceAllFirst([
              runTurn,
              Fiber.join(rejectRequest).pipe(Effect.andThen(Effect.never)),
              client.awaitTermination,
            ]).pipe(
              Effect.onExit((exit) =>
                Effect.gen(function* () {
                  if (Exit.isFailure(exit)) {
                    if (turnId) {
                      yield* client.raw
                        .request("turn/interrupt", { threadId, turnId })
                        .pipe(Effect.timeout("500 millis"), Effect.ignore);
                    }
                    if (
                      cached !== undefined &&
                      sourceThreadId !== undefined &&
                      server.threads.get(sourceThreadId) === cached
                    ) {
                      server.threads.delete(sourceThreadId);
                    }
                    yield* unsubscribeThread(client, threadId);
                    return;
                  }
                  if (cached !== undefined && sourceThreadId !== undefined) {
                    cached.turnsUsed += 1;
                    if (cached.turnsUsed >= MAX_REUSED_TURNS) {
                      if (server.threads.get(sourceThreadId) === cached) {
                        server.threads.delete(sourceThreadId);
                      }
                      yield* unsubscribeThread(client, threadId);
                    }
                    return;
                  }
                  yield* unsubscribeThread(client, threadId);
                }),
              ),
            );
          }).pipe(
            Effect.scoped,
            Effect.onExit((exit) =>
              Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                ? RcMap.invalidate(servers, key)
                : Effect.void,
            ),
          ),
        );
      },
      Effect.mapError((cause) => failure("Codex prompt prediction failed.", cause)),
    );

    const releaseThread = Effect.fn("CodexWarmPromptSuggestionRunner.releaseThread")(function* (
      sourceThreadId: string,
    ) {
      for (const server of Array.from(activeServers)) {
        if (!server.threads.has(sourceThreadId)) continue;
        yield* server.permit
          .withPermit(
            Effect.gen(function* () {
              const entry = server.threads.get(sourceThreadId);
              if (entry === undefined) return;
              server.threads.delete(sourceThreadId);
              yield* unsubscribeThread(server.client, entry.nativeThreadId);
            }),
          )
          .pipe(Effect.timeout("1 second"), Effect.ignore);
      }
    });

    return { predict, prewarm, releaseThread };
  },
);
