import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Path from "effect/Path";
import {
  antigravityUsageJsonToLimits,
  checkAntigravityUsageLimits,
} from "./antigravityUsageLimits.ts";

const checkedAt = "2026-12-05T00:00:00.000Z";
const bucket = (id: string, fraction: unknown, reset_time?: string) => ({
  id,
  remaining_fraction: fraction,
  reset_time,
});
const response = (...groups: unknown[]) => ({
  status: "SUCCESS",
  command: { name: "usage", data: { groups } },
});
const sample = response(
  {
    description: "Models within this group: Gemini 4 Neon",
    buckets: [bucket("gemini-weekly", 0.7723, "2026-12-10T11:10:16Z"), bucket("gemini-5h", 0)],
  },
  { buckets: [bucket("3p-weekly", 0.9666, "invalid"), bucket("3p-5h", 1, "1970-01-01T00:00:00Z")] },
);
it("scopes all four windows to exact catalog slugs and skips invalid resets", () => {
  const models = [
    "gemini-pro",
    "orchestrator-fast",
    "alias",
    "claude-opus",
    "gpt-6",
    "third-party",
  ].map((slug) => ({ slug, name: slug === "alias" ? "Gemini 4 Neon" : slug }));
  const limits = antigravityUsageJsonToLimits(sample, models, checkedAt);
  expect(limits.windows).toHaveLength(4);
  for (const window of limits.windows) {
    expect(window.modelIds).toEqual(
      window.id.startsWith("gemini")
        ? models.slice(0, 3).map((m) => m.slug)
        : models.slice(3).map((m) => m.slug),
    );
    expect(window.windowDurationMins).toBe(window.kind === "weekly" ? 10080 : 300);
    if (window.id === "gemini-weekly") {
      expect(window.usedPercent).toBeCloseTo(22.77);
      expect(window.resetsAt).toBe("2026-12-10T11:10:16.000Z");
    } else expect(window.resetsAt).toBeUndefined();
    if (window.id === "gemini-5h") expect(window.usedPercent).toBe(100);
    if (window.id === "3p-5h") expect(window.usedPercent).toBe(0);
  }
});
it("skips malformed fractions, failing only when no valid windows remain", () => {
  const invalid = [null, undefined, NaN, Infinity, -0.01, 1.01, "1"].map((f) =>
    bucket("gemini-weekly", f),
  );
  expect(
    antigravityUsageJsonToLimits(response({ buckets: invalid }), [], checkedAt).unavailable?.reason,
  ).toBe("probeFailed");
  expect(
    antigravityUsageJsonToLimits(
      response({ buckets: [...invalid, bucket("3p-5h", 0)] }),
      [],
      checkedAt,
    ).windows,
  ).toMatchObject([{ id: "3p-5h", modelIds: [] }]);
});

it.layer(NodeServices.layer)("official usage command", (it) => {
  it.effect("uses the keyring or a private temporary profile and classifies CLI failures", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const binaryPath = path.join(dir, "agy");
      const observed = path.join(dir, "observed");
      const userHome = path.join(dir, "user");
      let leases = 0;
      const probe = (authMethod = "oauth-personal") =>
        checkAntigravityUsageLimits({
          installation: {
            acquire: (binary, env) =>
              Effect.sync(() => {
                leases++;
                expect(binary).toBe(binaryPath);
                expect(env?.SSH_CONNECTION).toBe("inherited");
                return {
                  executablePath: binaryPath,
                  source: "override",
                  version: null,
                  managedVersionDirectory: null,
                };
              }),
          },
          authMethod,
          userHome,
          profileDirectory: dir,
          binaryPath,
          models: [],
          checkedAt,
          processEnvironment: {
            OBSERVED: observed,
            SSH_CONNECTION: "inherited",
            AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "inherited",
          },
        });
      for (const method of ["oauth-business", "agent-platform", "gemini-api-key"])
        expect((yield* probe(method)).unavailable?.reason).toBe("unsupported");
      expect(leases).toBe(0);
      const install = (source: string) =>
        fs.writeFileString(binaryPath, "#!/bin/sh\n" + source, { mode: 0o700 });
      yield* install(`[ "$*" = "usage --json" ] && [ "$AGY_CLI_DISABLE_AUTO_UPDATE" = true ] && [ -z "$SSH_CONNECTION" ] || exit 1
echo "$HOME" > "$OBSERVED"
if [ -n "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" ]; then
  [ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = true ] && [ -f "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" ] || exit 1
fi
echo '${JSON.stringify(sample)}'`);
      expect((yield* probe()).windows).toHaveLength(4);
      expect((yield* fs.readFileString(observed)).trim()).toBe(userHome);
      yield* fs.makeDirectory(path.join(dir, "antigravity-acp"));
      yield* fs.writeFileString(
        path.join(dir, "antigravity-acp", "antigravity-oauth-token"),
        "fixture",
      );
      expect((yield* probe()).windows).toHaveLength(4);
      const staged = (yield* fs.readFileString(observed)).trim();
      expect(staged).not.toBe(userHome);
      expect(yield* fs.exists(staged)).toBe(false);
      for (const [source, reason] of [
        ["exit 2", "unsupported"],
        ["echo 'unknown command usage' >&2; exit 1", "unsupported"],
        ["exit 1", "probeFailed"],
        ["echo malformed", "probeFailed"],
      ] as const) {
        yield* install(source);
        expect((yield* probe()).unavailable?.reason).toBe(reason);
      }
      for (const [source, message] of [
        [
          "echo ignored; echo 'Error: service' >&2; echo '   unavailable Bearer topsecret' >&2; exit 1",
          "service unavailable Bearer [REDACTED]",
        ],
        ["echo 'Error: only stdout'; exit 1", "only stdout"],
        ["exit 17", "Antigravity usage check failed (exit code 17)."],
        ["echo malformed", "Antigravity returned an unreadable usage response."],
        ["echo '{}'", "Antigravity returned an unreadable usage response."],
      ] as const) {
        yield* install(source);
        expect((yield* probe()).unavailable).toEqual({ reason: "probeFailed", message });
      }
      yield* install("echo " + "x".repeat(300) + " >&2; exit 1");
      expect((yield* probe()).unavailable?.message?.length).toBe(240);
      yield* install("exec sleep 60");
      const waiting = yield* probe().pipe(Effect.forkChild);
      yield* TestClock.adjust("15 seconds");
      expect((yield* Fiber.join(waiting)).unavailable?.message).toBe(
        "Antigravity usage check timed out.",
      );
      yield* fs.remove(binaryPath);
      expect((yield* probe()).unavailable?.message).toBe("Could not run Antigravity usage check.");
    }),
  );
});
