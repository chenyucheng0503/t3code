import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { TextGenerationError } from "@t3tools/contracts/git";
import { DEFAULT_TEXT_GENERATION_REASONING_EFFORT } from "@t3tools/contracts/model";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { CodexSettings } from "@t3tools/contracts/settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

import {
  makeWarmPromptSuggestionRunner,
  type WarmLaunch,
} from "./CodexWarmPromptSuggestionRunner.ts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  codexExecLaunchArgs,
  codexMcpListLaunchArgs,
  codexSuggestionLaunchArgs,
  resolveCodexLaunchArgs,
} from "../provider/codexLaunchArgs.ts";
import { codexAppServerEnvironment, probeCodexCliVersion } from "../provider/CodexProvider.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import {
  normalizeCliError,
  toJsonSchemaObject,
} from "@t3tools/provider-core/server/textGenerationUtils";
import {
  codexModelFamily,
  getModelSelectionStringOptionValue,
  readCustomModelEntries,
} from "@t3tools/shared/model";
import { getCodexServiceTierOptionValue } from "../codexModelOptions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

const CODEX_TIMEOUT_MS = 180_000;
const CODEX_MCP_LIST_TIMEOUT_MS = 10_000;
// Plugins/apps add MCP servers; use trailing config overrides because --disable loses to user -c flags.
// Codex also reads the legacy connectors key for apps.
const CODEX_NO_PLUGIN_ARGS = [
  "--config",
  "features.connectors=false",
  "--config",
  "features.plugins=false",
  "--config",
  "features.apps=false",
] as const;
const CodexMcpServers = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ name: Schema.String, enabled: Schema.Boolean })),
);
const decodeCodexMcpServers = Schema.decodeEffect(CodexMcpServers);

// mcp_servers={} merges instead of replacing; disable named entries and quote dotted names.
const codexMcpServersOff = (names: ReadonlyArray<string>): string | null =>
  names.length === 0
    ? null
    : `mcp_servers={${names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`;
// Codex splits -c keys at the first "=" and on every dot, so only those names take a dotted flag.
const codexMcpServerOffFlags = (names: ReadonlyArray<string>) =>
  names.flatMap((name) =>
    name.includes(".") || name.includes("=")
      ? []
      : ["--config", `mcp_servers.${name}.enabled=false`],
  );
const CODEX_NO_HOOK_ARGS = [
  "--config",
  "features.codex_hooks=false",
  "--config",
  "features.hooks=false",
] as const;
const CODEX_SUGGESTION_LIGHTWEIGHT_ARGS = [
  "--config",
  "features.memories=false",
  "--config",
  "memories.use_memories=false",
  "--config",
  "memories.generate_memories=false",
  "--config",
  "agents.enabled=false",
  "--config",
  "project_doc_max_bytes=0",
] as const;
const CODEX_SUGGESTION_SHADOW_CONFIG = [
  "project_doc_max_bytes = 0",
  "",
  "[features]",
  "apps = false",
  "plugins = false",
  "hooks = false",
  "memories = false",
  "",
  "[memories]",
  "generate_memories = false",
  "use_memories = false",
  "",
  "[agents]",
  "enabled = false",
  "",
].join("\n");
const CODEX_CUSTOM_PROVIDER_CONFIG_RE =
  /^\s*(?:\[model_providers\b|model_provider\s*=|chatgpt_base_url\s*=|openai_base_url\s*=|cli_auth_credentials_store\s*=)/m;

function isolatedLaunchArgs(args: ReadonlyArray<string>, servers: ReadonlyArray<string>) {
  const off = codexMcpServersOff(servers);
  // A user table can replace ours, while individual server settings need a trailing override.
  const overridesTable = args.some((arg) => /\bmcp_servers\s*=/.test(arg));
  return [
    ...(off ? ["--config", off] : []),
    ...args,
    ...CODEX_NO_PLUGIN_ARGS,
    ...(off && overridesTable ? ["--config", off] : []),
    ...codexMcpServerOffFlags(servers),
  ];
}

const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
type CodexTextGenerationSnapshot = Pick<ServerProvider, "models" | "version" | "installedVersion">;
// Codex's own snake_case feature names; Codex special-cases an ephemeral "thread_title".
const CODEX_THREAD_SOURCE = {
  generateThreadTitle: "thread_title",
  generateCommitMessage: "commit_message",
  generatePrContent: "pr_content",
  generateBranchName: "branch_name",
  generateReviewGuide: "review_guide",
  generateNextTurnSuggestion: "prompt_suggestion",
  generateTranscriptionPostProcessing: "transcription_post_processing",
} as const satisfies Record<TextGenerationOperations.Operation, string>;
// Without it `codex exec` tags these threads "user", like a user's own chat. Codex 0.150 added it.
const codexThreadSourceArgs = (
  snapshot: CodexTextGenerationSnapshot,
  operation: TextGenerationOperations.Operation,
) => {
  const version =
    snapshot.installedVersion !== undefined ? snapshot.installedVersion : snapshot.version;
  return version != null &&
    parseSemver(version) !== null &&
    compareSemverVersions(version, "0.150.0") >= 0
    ? ["--thread-source", CODEX_THREAD_SOURCE[operation]]
    : [];
};
export const makeCodexTextGeneration = Effect.fn("makeCodexTextGeneration")(function* (
  codexConfig: CodexSettings,
  environment?: NodeJS.ProcessEnv,
  getSnapshot: Effect.Effect<CodexTextGenerationSnapshot> = Effect.succeed({
    models: [],
    version: null,
  }),
  resolveRuntime?: Effect.Effect<
    import("../provider/CodexManagedRuntime.ts").CodexEffectiveRuntime,
    import("@t3tools/contracts/providerSetup").ProviderSetupError,
    Scope.Scope
  >,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serverConfig = yield* Effect.service(ServerConfig.ServerConfig);
  const resolvedEnvironment = environment ?? process.env;

  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
  ): Effect.Effect<string, TextGenerationError> =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError((cause) =>
        normalizeCliError("codex", operation, cause, "Failed to collect process output"),
      ),
    );

  const removeTempFileDir = (filePath: string): Effect.Effect<void, never> =>
    fileSystem.remove(path.dirname(filePath), { recursive: true }).pipe(Effect.ignore);

  // Background fibers may inherit closed scopes that immediately reap temp files; write unscoped.
  const writeTempFile = (
    operation: string,
    prefix: string,
    content: string,
  ): Effect.Effect<string, TextGenerationError> =>
    fileSystem
      .makeTempFile({
        prefix: `t3code-${prefix}-${process.pid}-`,
      })
      .pipe(
        // Codex cannot open a path that runs through a symlinked temp directory (Arch's /tmp),
        // so hand it the resolved path.
        Effect.flatMap((filePath) =>
          fileSystem.realPath(filePath).pipe(Effect.orElseSucceed(() => filePath)),
        ),
        Effect.tap((filePath) =>
          fileSystem
            .writeFileString(filePath, content)
            .pipe(Effect.onError(() => removeTempFileDir(filePath))),
        ),
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: `Failed to write temp file`,
              cause,
            }),
        ),
      );

  const encodeJsonForOperation = (
    operation: TextGenerationOperations.Operation,
    value: unknown,
  ): Effect.Effect<string, TextGenerationError> =>
    encodeJsonString(value).pipe(
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation,
            detail: "Failed to encode structured output schema.",
            cause,
          }),
      ),
    );

  const materializeImageAttachments = Effect.fn("materializeImageAttachments")(function* (
    attachments: TextGenerationOperations.Request<Schema.Top>["attachments"],
  ) {
    if (!attachments || attachments.length === 0) {
      return [];
    }

    const imagePaths: string[] = [];
    for (const attachment of attachments) {
      if (attachment.type !== "image") {
        continue;
      }

      const resolvedPath = resolveAttachmentPath({
        attachmentsDir: serverConfig.attachmentsDir,
        attachment,
      });
      if (!resolvedPath || !path.isAbsolute(resolvedPath)) {
        continue;
      }
      const fileInfo = yield* fileSystem.stat(resolvedPath).pipe(Effect.orElseSucceed(() => null));
      if (!fileInfo || fileInfo.type !== "File") {
        continue;
      }
      imagePaths.push(resolvedPath);
    }
    return imagePaths;
  });

  // No override turns every MCP server off, so a run whose servers cannot be listed would leave
  // them able to act on the prompt; it fails instead.
  const listEnabledMcpServers = Effect.fn("listEnabledMcpServers")(function* (input: {
    readonly operation: TextGenerationOperations.Operation;
    readonly binary: string;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly launchArgs: ReadonlyArray<string>;
  }) {
    const failed = (reason: string, cause?: unknown) =>
      Effect.logWarning("codex mcp list failed; text generation stops", { reason }).pipe(
        Effect.andThen(
          Effect.fail(
            new TextGenerationError({
              operation: input.operation,
              detail: "Codex could not list its MCP servers to turn them off for this request.",
              ...(cause === undefined ? {} : { cause }),
            }),
          ),
        ),
      );
    const listed = yield* Effect.gen(function* () {
      const spawnCommand = yield* resolveSpawnCommand(
        input.binary,
        [...input.launchArgs, ...CODEX_NO_PLUGIN_ARGS, "mcp", "list", "--json"],
        { env: input.env },
      );
      const child = yield* commandSpawner.spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          env: input.env,
          cwd: input.cwd,
          shell: spawnCommand.shell,
          forceKillAfter: "1 second",
        }),
      );
      const [stdout, , exitCode] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.runDrain),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, exitCode };
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(CODEX_MCP_LIST_TIMEOUT_MS),
      Effect.catch((cause) => failed("spawn", cause)),
    );
    if (Option.isNone(listed)) return yield* failed("timeout");
    if (listed.value.exitCode !== 0) return yield* failed("exit");
    const servers = yield* decodeCodexMcpServers(listed.value.stdout).pipe(
      Effect.catch((cause) => failed("decode", cause)),
    );
    return servers.filter((server) => server.enabled).map((server) => server.name);
  });

  const resolveLaunch = Effect.fn("CodexTextGeneration.resolveLaunch")(function* (
    operation: TextGenerationOperations.Operation,
    modelSelection: ModelSelection,
  ) {
    const resolved = resolveRuntime
      ? yield* resolveRuntime.pipe(
          Effect.mapError((cause) => new TextGenerationError({ operation, detail: cause.detail })),
        )
      : undefined;
    const effectiveConfig = resolved?.config ?? codexConfig;
    const effectiveEnvironment = resolved?.environment ?? resolvedEnvironment;
    const snapshot = yield* getSnapshot;
    const models = snapshot.models;
    const requestedModel = modelSelection.model;
    const listed = models.filter((candidate) => !candidate.isCustom);
    // An unlisted slug is one this account can't run, e.g. gpt-6-luna on a ChatGPT login.
    const requestedFamily = codexModelFamily(requestedModel);
    const matchedModel =
      models.find((candidate) => candidate.slug === requestedModel)?.slug ??
      // Managed snapshots omit configured custom models; send those as requested.
      readCustomModelEntries(codexConfig.customModels).find(
        (entry) => entry.slug === requestedModel,
      )?.slug ??
      listed.find((candidate) => codexModelFamily(candidate.slug) === requestedFamily)?.slug;
    const model =
      matchedModel ??
      listed.find((candidate) => candidate.isDefault)?.slug ??
      listed.find((candidate) => !candidate.isLegacy)?.slug ??
      listed[0]?.slug ??
      requestedModel;
    // The selection's options were chosen for the requested model and may not fit a fallback.
    const fellBack = matchedModel === undefined && model !== requestedModel;
    const launchArgs = resolveCodexLaunchArgs(effectiveConfig.launchArgs, effectiveEnvironment);
    const reasoningEffort =
      (fellBack
        ? undefined
        : getModelSelectionStringOptionValue(modelSelection, "reasoningEffort")) ??
      DEFAULT_TEXT_GENERATION_REASONING_EFFORT;
    const serviceTier =
      resolved || fellBack ? undefined : getCodexServiceTierOptionValue(modelSelection);
    const binary = effectiveConfig.binaryPath || "codex";
    const env = {
      ...codexAppServerEnvironment(effectiveEnvironment),
      ...(effectiveConfig.homePath
        ? {
            CODEX_HOME: expandHomePath(effectiveConfig.homePath, yield* HostProcess.HomeDirectory),
          }
        : {}),
    };
    return {
      snapshot,
      model,
      reasoningEffort,
      serviceTier,
      binary,
      env,
      launchArgs,
      revision: resolved?.revision,
    };
  });

  const prepareIsolatedSuggestionEnv = Effect.fn(
    "CodexTextGeneration.prepareIsolatedSuggestionEnv",
  )(function* (launch: WarmLaunch) {
    if (launch.launchArgs.some((arg) => /\bmcp_servers\b/.test(arg))) {
      return undefined;
    }
    const sourceCodexHome =
      launch.env.CODEX_HOME?.trim() ||
      (launch.env.HOME ? path.join(launch.env.HOME, ".codex") : undefined);
    if (!sourceCodexHome) return undefined;
    const authPath = path.join(sourceCodexHome, "auth.json");
    const hasAuthFile = yield* fileSystem.exists(authPath).pipe(Effect.orElseSucceed(() => false));
    if (!hasAuthFile) return undefined;
    const sourceConfig = yield* fileSystem
      .readFileString(path.join(sourceCodexHome, "config.toml"))
      .pipe(Effect.orElseSucceed(() => ""));
    if (CODEX_CUSTOM_PROVIDER_CONFIG_RE.test(sourceConfig)) return undefined;

    const shadowHome = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-codex-suggestion-home-",
    });
    const shadowAuthPath = path.join(shadowHome, "auth.json");
    yield* fileSystem
      .symlink(authPath, shadowAuthPath)
      .pipe(Effect.catch(() => fileSystem.copyFile(authPath, shadowAuthPath)));
    yield* fileSystem.writeFileString(
      path.join(shadowHome, "config.toml"),
      CODEX_SUGGESTION_SHADOW_CONFIG,
    );
    return {
      ...launch.env,
      CODEX_HOME: shadowHome,
      HOME: shadowHome,
    };
  });

  const warmRunner = yield* makeWarmPromptSuggestionRunner(
    Effect.fn("CodexTextGeneration.openSuggestionServer")(function* (launch: WarmLaunch) {
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-suggestion-" });
      const isolatedEnv = yield* prepareIsolatedSuggestionEnv(launch);
      const servers = isolatedEnv
        ? []
        : yield* listEnabledMcpServers({
            ...launch,
            operation: "generateNextTurnSuggestion",
            cwd,
            launchArgs: codexMcpListLaunchArgs(launch.launchArgs),
          });
      const spawnEnv = isolatedEnv ?? launch.env;
      const args = [
        "app-server",
        ...isolatedLaunchArgs(launch.launchArgs, servers),
        ...CODEX_NO_HOOK_ARGS,
        ...CODEX_SUGGESTION_LIGHTWEIGHT_ARGS,
      ];
      const command = yield* resolveSpawnCommand(launch.binary, args, { env: spawnEnv });
      const child = yield* commandSpawner.spawn(
        ChildProcess.make(command.command, command.args, {
          cwd,
          env: spawnEnv,
          shell: command.shell,
          forceKillAfter: "1 second",
        }),
      );
      return { child, cwd };
    }),
  );

  const runCodexJson = Effect.fn("runCodexJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchema: outputSchemaJson,
    modelSelection,
    attachments,
    investigate,
  }: TextGenerationOperations.Request<S>): Effect.fn.Return<
    S["Type"],
    TextGenerationError,
    S["DecodingServices"]
  > {
    const imagePaths = yield* materializeImageAttachments(attachments);
    const schemaJson = yield* encodeJsonForOperation(
      operation,
      toJsonSchemaObject(outputSchemaJson),
    );
    const schemaPath = yield* writeTempFile(operation, "codex-schema", schemaJson);
    const outputPath = yield* writeTempFile(operation, "codex-output", "").pipe(
      Effect.onError(() => removeTempFileDir(schemaPath)),
    );

    const runCodexCommand = Effect.fn("runCodexJson.runCodexCommand")(function* () {
      const { snapshot, model, reasoningEffort, serviceTier, binary, env, launchArgs } =
        yield* resolveLaunch(operation, modelSelection);
      const enabledMcpServers = yield* listEnabledMcpServers({
        operation,
        binary,
        cwd,
        env,
        launchArgs: codexMcpListLaunchArgs(launchArgs),
      });
      const execLaunchArgs = codexExecLaunchArgs(launchArgs);
      // A user's daybreak=true fails models without Daybreak. Strict config rejects the key
      // before Codex 0.161. Probe the executable because discovery may predate a CLI replacement.
      // Unknown versions leave the key unset.
      const strictConfig = execLaunchArgs.includes("--strict-config");
      const strictConfigVersion = strictConfig
        ? yield* probeCodexCliVersion({ binaryPath: binary, cwd, environment: env })
        : null;
      const disableDaybreak =
        !strictConfig ||
        (strictConfigVersion != null &&
          parseSemver(strictConfigVersion) !== null &&
          compareSemverVersions(strictConfigVersion, "0.161.0") >= 0);
      const spawnCommand = yield* resolveSpawnCommand(
        binary,
        [
          "exec",
          ...isolatedLaunchArgs(execLaunchArgs, enabledMcpServers),
          "--ephemeral",
          ...codexThreadSourceArgs(snapshot, operation),
          "--skip-git-repo-check",
          "-s",
          "read-only",
          "--model",
          model,
          "--config",
          `model_reasoning_effort="${reasoningEffort}"`,
          ...CODEX_NO_HOOK_ARGS,
          ...(disableDaybreak ? ["--config", "daybreak=false"] : []),
          ...(serviceTier ? ["--config", `service_tier="${serviceTier}"`] : []),
          "--output-schema",
          schemaPath,
          "--output-last-message",
          outputPath,
          ...imagePaths.flatMap((imagePath) => ["--image", imagePath]),
          "-",
        ],
        { env },
      );
      const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env,
        cwd,
        shell: spawnCommand.shell,
        stdin: {
          stream: Stream.encodeText(Stream.make(prompt)),
        },
        forceKillAfter: "1 second",
      });

      const child = yield* commandSpawner
        .spawn(command)
        .pipe(
          Effect.mapError((cause) =>
            normalizeCliError("codex", operation, cause, "Failed to spawn Codex CLI process"),
          ),
        );

      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          readStreamAsString(operation, child.stdout),
          readStreamAsString(operation, child.stderr),
          child.exitCode.pipe(
            Effect.mapError((cause) =>
              normalizeCliError("codex", operation, cause, "Failed to read Codex CLI exit code"),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );

      if (exitCode !== 0) {
        const stderrDetail = stderr.trim();
        const stdoutDetail = stdout.trim();
        const detail = stderrDetail.length > 0 ? stderrDetail : stdoutDetail;
        return yield* new TextGenerationError({
          operation,
          detail:
            detail.length > 0
              ? `Codex CLI command failed: ${detail}`
              : `Codex CLI command failed with code ${exitCode}.`,
        });
      }
    });

    const cleanup = Effect.all([removeTempFileDir(schemaPath), removeTempFileDir(outputPath)], {
      concurrency: "unbounded",
    }).pipe(Effect.asVoid);

    return yield* Effect.gen(function* () {
      yield* runCodexCommand().pipe(
        Effect.scoped,
        Effect.timeoutOption(investigate?.timeoutMs ?? CODEX_TIMEOUT_MS),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new TextGenerationError({ operation, detail: "Codex CLI request timed out." }),
              ),
            onSome: () => Effect.void,
          }),
        ),
      );

      const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson));

      return yield* fileSystem.readFileString(outputPath).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to read Codex output file.",
              cause,
            }),
        ),
        Effect.flatMap(decodeOutput),
        Effect.catchTags({
          SchemaError: (cause) =>
            Effect.fail(
              new TextGenerationError({
                operation,
                detail: "Codex returned invalid structured output.",
                cause,
              }),
            ),
        }),
      );
    }).pipe(Effect.ensuring(cleanup));
  });

  return {
    ...TextGenerationOperations.fromRunner("CodexTextGeneration", runCodexJson, {
      enforcesOutputSchema: true,
    }),
    generateNextTurnSuggestion: Effect.fn("CodexTextGeneration.generateNextTurnSuggestion")(
      function* (input) {
        const { binary, env, launchArgs, revision, model, reasoningEffort, serviceTier, snapshot } =
          yield* resolveLaunch("generateNextTurnSuggestion", input.modelSelection);
        return yield* warmRunner.predict(
          {
            binary,
            env,
            launchArgs: codexSuggestionLaunchArgs(
              launchArgs,
              snapshot.installedVersion ?? snapshot.version,
            ),
            revision,
          },
          { input, model, reasoningEffort, serviceTier },
        );
      },
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "25 seconds",
        orElse: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateNextTurnSuggestion",
              detail: "Codex suggestion timed out.",
            }),
          ),
      }),
    ),
    prewarmNextTurnSuggestion: Effect.fn("CodexTextGeneration.prewarmNextTurnSuggestion")(
      function* (input) {
        const { binary, env, launchArgs, revision, model, snapshot } = yield* resolveLaunch(
          "generateNextTurnSuggestion",
          input.modelSelection,
        );
        return yield* warmRunner.prewarm(
          {
            binary,
            env,
            launchArgs: codexSuggestionLaunchArgs(
              launchArgs,
              snapshot.installedVersion ?? snapshot.version,
            ),
            revision,
          },
          { threadId: input.threadId, model, instructions: input.instructions },
        );
      },
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateNextTurnSuggestion",
              detail: "Codex suggestion prewarm timed out.",
            }),
          ),
      }),
    ),
    releaseNextTurnSuggestionThread: (threadId) => warmRunner.releaseThread(threadId),
  } satisfies ProviderTextGeneration;
});
