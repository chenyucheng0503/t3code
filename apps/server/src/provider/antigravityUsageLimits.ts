import type { ServerProviderModel, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  clampPercent,
  usageProbeFailureMessage,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { AntigravityInstallation } from "./AntigravityInstallation.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

type Models = ReadonlyArray<Pick<ServerProviderModel, "slug" | "name">>;
const buckets = new Map([
  ["gemini-weekly", { gemini: true, weekly: true }],
  ["gemini-5h", { gemini: true, weekly: false }],
  ["3p-weekly", { gemini: false, weekly: true }],
  ["3p-5h", { gemini: false, weekly: false }],
]);
// Personal OAuth owns the CLI home and credential source. Keep instance PATH, proxies and keyring environment.
const overriddenEnvironmentKeys = new Set([
  "HOME",
  "SSH_CONNECTION",
  "GEMINI_HOME",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "BROWSER",
]);
const unreadable = "Antigravity returned an unreadable usage response.";
const failed = (checkedAt: string, message: string) =>
  makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message });

export function antigravityUsageJsonToLimits(payload: unknown, models: Models, checkedAt: string) {
  const command = Predicate.isObject(payload) && payload.status === "SUCCESS" && payload.command;
  const data = Predicate.isObject(command) && command.name === "usage" && command.data;
  const groups: unknown[] =
    Predicate.isObject(data) && Array.isArray(data.groups) ? data.groups : [];
  const windows: ServerProviderUsageWindow[] = [];
  const geminiNames = new Set<string>();
  for (const group of groups) {
    if (
      !Predicate.isObject(group) ||
      !Array.isArray(group.buckets) ||
      typeof group.description !== "string"
    )
      continue;
    if (
      group.buckets.some(
        (bucket: unknown) =>
          Predicate.isObject(bucket) &&
          typeof bucket.id === "string" &&
          buckets.get(bucket.id)?.gemini,
      )
    ) {
      for (const name of group.description.replace(/^models within this group:\s*/i, "").split(","))
        geminiNames.add(name.trim().toLowerCase());
    }
  }
  for (const group of groups) {
    if (!Predicate.isObject(group) || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets as unknown[]) {
      if (!Predicate.isObject(bucket) || typeof bucket.id !== "string") continue;
      const spec = buckets.get(bucket.id);
      const fraction = bucket.remaining_fraction;
      if (
        !spec ||
        typeof fraction !== "number" ||
        !Number.isFinite(fraction) ||
        fraction < 0 ||
        fraction > 1
      )
        continue;
      const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      windows.push({
        id: bucket.id,
        label: `${spec.gemini ? "Gemini" : "Claude / GPT"} · ${spec.weekly ? "Weekly" : "5-hour"}`,
        kind: spec.weekly ? "weekly" : "session",
        windowDurationMins: spec.weekly ? 10_080 : 300,
        usedPercent: clampPercent((1 - fraction) * 100),
        modelIds: models
          .filter(
            ({ slug, name }) =>
              (/^(gemini-|orchestrator)/i.test(slug) || geminiNames.has(name.toLowerCase())) ===
              spec.gemini,
          )
          .map(({ slug }) => slug),
        ...(reset > 0 ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(reset)) } : {}),
      });
    }
  }
  return windows.length ? makeUsageLimits({ checkedAt, windows }) : failed(checkedAt, unreadable);
}

export const checkAntigravityUsageLimits = Effect.fn("checkAntigravityUsageLimits")(
  function* (input: {
    installation: Pick<AntigravityInstallation["Service"], "acquire">;
    binaryPath: string;
    processEnvironment: NodeJS.ProcessEnv;
    profileDirectory: string;
    userHome: string;
    authMethod: string;
    models: Models;
    checkedAt: string;
  }) {
    const { checkedAt } = input;
    const unsupported = makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    if (input.authMethod !== "oauth-personal") return unsupported;
    return yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const executable = yield* input.installation.acquire(
        input.binaryPath,
        input.processEnvironment,
      );
      const env: NodeJS.ProcessEnv = { HOME: input.userHome, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
      for (const [key, value] of Object.entries(input.processEnvironment)) {
        const normalized = key.toUpperCase();
        if (!overriddenEnvironmentKeys.has(normalized) && !normalized.startsWith("AGY_ACP_")) {
          env[key] = value;
        }
      }
      const filename = "antigravity-oauth-token";
      const source = path.join(input.profileDirectory, "antigravity-acp", filename);
      if (yield* fs.exists(source)) {
        env.HOME = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
        const directory = path.join(env.HOME, ".gemini", "antigravity-cli");
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
        const dest = path.join(directory, filename);
        yield* fs.copyFile(source, dest);
        yield* fs.chmod(dest, 0o600);
        env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "true";
      }
      const child = yield* spawner.spawn(
        ChildProcess.make(executable.executablePath, ["usage", "--json"], {
          env,
          extendEnv: false,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [code, stdout, stderr] = yield* Effect.all(
        [
          child.exitCode,
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        ],
        { concurrency: "unbounded" },
      );
      if (Number(code) === 2 || /unknown (?:sub)?command[:\s]+['"`]?usage\b/i.test(stderr))
        return unsupported;
      if (Number(code) !== 0) {
        const reason = usageProbeFailureMessage(stderr.trim() || stdout);
        return failed(checkedAt, reason || `Antigravity usage check failed (exit code ${code}).`);
      }
      const json = yield* decodeJson(stdout).pipe(Effect.orElseSucceed(() => null));
      return antigravityUsageJsonToLimits(json, input.models, checkedAt);
    }).pipe(
      Effect.scoped,
      Effect.orElseSucceed(() => failed(checkedAt, "Could not run Antigravity usage check.")),
      Effect.timeoutOrElse({
        duration: 15_000,
        orElse: () => Effect.succeed(failed(checkedAt, "Antigravity usage check timed out.")),
      }),
    );
  },
);
