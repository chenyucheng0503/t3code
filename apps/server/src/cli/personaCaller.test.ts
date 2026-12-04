import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ProcessTimeoutError } from "../processRunner.ts";
import { detectPersonaDirectCaller } from "./personaCaller.ts";

const home = "/Users/bytedance";
const daemon = (name = "jarvisd", directory = home) => ({
  line: `    1 ${directory}/.persona/bin/${name} node --attach\n`,
  executable: `${directory}/.persona/bin/personad`,
});
const shell = (name: string) => ({
  line: `  25 ${name.startsWith("-") ? name : "/bin/" + name} -c command`,
  executable: "/bin/" + name.replace(/^-/, ""),
});
const processRow = (name: string) => ({
  line: `  32 /usr/bin/${name} worker`,
  executable: `/usr/bin/${name}`,
});

const classify = (
  rows: ReadonlyArray<ReturnType<typeof daemon>>,
  {
    env = {},
    platform = "darwin",
    ppid = 100,
    directory = home,
  }: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    ppid?: number;
    directory?: string;
  } = {},
) => {
  const pids: number[] = [];
  return detectPersonaDirectCaller({
    ppid,
    home: directory,
    lookupProcess: (pid) =>
      Effect.sync(() => {
        pids.push(pid);
        return rows[[100, 25, 32].indexOf(pid)];
      }),
  }).pipe(
    Effect.map((native) => ({ native, pids })),
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Environment, env),
    Effect.provide(
      Layer.merge(
        NodeServices.layer,
        FileSystem.layerNoop({
          realPath: (path) => Effect.succeed(path.replace(/\/jarvisd$/, "/personad")),
        }),
      ),
    ),
  );
};

it.effect.each(["jarvisd", "personad"])("accepts the installed %s daemon directly", (name) =>
  classify([daemon(name)]).pipe(
    Effect.map((result) => expect(result).toEqual({ native: true, pids: [100] })),
  ),
);

it.effect.each(["sh", "bash", "zsh", "dash", "-zsh"])(
  "accepts one %s shell under Persona",
  (name) =>
    classify([shell(name), daemon()]).pipe(
      Effect.map((result) => expect(result).toEqual({ native: true, pids: [100, 25] })),
    ),
);

it.effect.each(["claude", "node", "ats-darwin-arm64", "login"])(
  "stops at %s even if Persona is further up",
  (name) =>
    Effect.gen(function* () {
      expect(yield* classify([processRow(name), daemon()])).toEqual({ native: false, pids: [100] });
      expect(yield* classify([shell("-zsh"), processRow(name), daemon()])).toEqual({
        native: false,
        pids: [100, 25],
      });
    }),
);

it.effect.each([
  "T3_MCP_TOKEN",
  "T3CODE_THREAD_ID",
  "T3_ACP_MCP_AUTHORIZATION",
  "T3_THREAD_ID",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CODEX_THREAD_ID",
  "CODEX_CI",
  "ANTIGRAVITY_AGENT",
])("skips process lookup with %s set", (key) =>
  classify([daemon()], { env: { [key]: "1" } }).pipe(
    Effect.map((result) => expect(result).toEqual({ native: false, pids: [] })),
  ),
);

it.effect("fails closed on unavailable or malformed process data", () =>
  Effect.gen(function* () {
    for (const ppid of [0, 1, -1, NaN, 1.5])
      expect(yield* classify([daemon()], { ppid })).toEqual({ native: false, pids: [] });
    expect(yield* classify([daemon()], { platform: "win32" })).toEqual({ native: false, pids: [] });
    expect((yield* classify([])).native).toBe(false);
    for (const line of [
      "",
      "?? jarvisd",
      "1",
      "1 /usr/bin/node /opt/jarvisd",
      "1 'jarvisd",
      "0 jarvisd",
      "1 jarvisd\n2 sh",
    ]) {
      expect((yield* classify([{ ...daemon(), line }])).native).toBe(false);
    }
    expect((yield* classify([{ ...daemon(), executable: "/tmp/personad" }])).native).toBe(false);
    expect((yield* classify([{ ...shell("sh"), executable: "/tmp/sh" }, daemon()])).native).toBe(
      false,
    );
  }),
);

it.effect("accepts complete executable paths with spaces, quoted or unquoted", () =>
  Effect.gen(function* () {
    const directory = "/Users/Persona User";
    for (const quote of ["", "'", '"']) {
      const row = {
        ...daemon("jarvisd", directory),
        line: `  1 ${quote}${directory}/.persona/bin/jarvisd${quote} node --attach`,
      };
      expect((yield* classify([row], { directory, env: { T3_THREAD_ID: "" } })).native).toBe(true);
    }
  }),
);

it.effect("falls back to ordinary CLI provenance on a lookup failure", () =>
  detectPersonaDirectCaller({
    ppid: 100,
    lookupProcess: () =>
      Effect.fail(
        new ProcessTimeoutError({ command: "/bin/ps", argumentCount: 5, timeoutMs: 500 }),
      ),
  }).pipe(
    Effect.map((native) => expect(native).toBe(false)),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide(NodeServices.layer),
  ),
);
