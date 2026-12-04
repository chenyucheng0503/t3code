import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ProcessRunner from "../processRunner.ts";

const agentEnvironment = [
  "T3_MCP_TOKEN",
  "T3CODE_THREAD_ID",
  "T3_ACP_MCP_AUTHORIZATION",
  "T3_THREAD_ID",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CODEX_THREAD_ID",
  "CODEX_CI",
  "ANTIGRAVITY_AGENT",
] as const;
const shells = new Set(["sh", "bash", "zsh", "dash"]);
const daemons = new Set(["jarvisd", "personad"]);
const accountHome = Option.liftThrowable(() => NodeOS.userInfo().homedir);
const requireForFfi = NodeModule.createRequire(import.meta.url);

const macExecutable = Option.liftThrowable((pid: number) => {
  const { DataType, open, load } = requireForFfi("ffi-rs") as typeof import("ffi-rs");
  const library = "t3-persona-process";
  open({ library, path: "/usr/lib/libSystem.B.dylib" });
  const buffer = Buffer.alloc(4096);
  const length = load({
    library,
    funcName: "proc_pidpath",
    retType: DataType.I32,
    paramsType: [DataType.I32, DataType.U8Array, DataType.U32],
    paramsValue: [pid, buffer, buffer.length],
  });
  return length > 0 && length <= buffer.length
    ? buffer.toString("utf8", 0, length).replace(/\0$/, "")
    : undefined;
});

const lookupProcess = Effect.fn("cli.persona.lookupProcess")(function* (pid: number) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const result = yield* runner.run({
    command: "/bin/ps",
    args: ["-ww", "-o", "ppid=,args=", "-p", String(pid)],
    timeout: "500 millis",
    maxOutputBytes: 64 * 1024,
  });
  if (result.code !== 0 || result.stdoutInvalidUtf8 || result.stdoutTruncated) return;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const executable =
    platform === "darwin"
      ? Option.getOrUndefined(macExecutable(pid))
      : yield* fs.readLink(`/proc/${pid}/exe`);
  if (!executable) return;
  return { line: result.stdout, executable };
}, Effect.provide(ProcessRunner.layer));

const identifyProcess = Effect.fnUntraced(function* (
  process: { readonly line: string; readonly executable: string } | undefined,
  home: string,
) {
  if (!process) return;
  const line = /^\s*(\d+)[ \t]+([^\r\n]+)$/.exec(process.line.trim());
  if (!line) return;
  const parent = Number(line[1]);
  if (!Number.isSafeInteger(parent) || parent < 1) return;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const { executable } = process;
  const name = path.basename(executable);
  const command = line[2]!;
  // ps flattens argv, including unquoted spaces. Match a whole executable spelling against
  // the kernel image so an argument or another program's display name cannot grant provenance.
  const names = daemons.has(name) ? daemons : shells.has(name) ? shells : [];
  for (const alias of names) {
    const installed = daemons.has(name)
      ? path.join(home, ".persona", "bin", alias)
      : path.join("/bin", alias);
    const resolved = yield* fs.realPath(installed).pipe(Effect.orElseSucceed(() => undefined));
    if (resolved !== executable) continue;
    const spellings = [alias, installed, resolved];
    if (shells.has(alias)) spellings.push(`-${alias}`);
    if (
      spellings.some((spelling) =>
        [spelling, `"${spelling}"`, `'${spelling}'`].some(
          (token) =>
            command === token ||
            command.startsWith(token + " ") ||
            command.startsWith(token + "\t"),
        ),
      )
    )
      return { name: alias, parent };
  }
});

export const detectPersonaDirectCaller = Effect.fn("cli.detectPersonaDirectCaller")(function* (
  options: {
    readonly ppid?: number;
    readonly home?: string;
    readonly lookupProcess?: typeof lookupProcess;
  } = {},
) {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const pid = options.ppid ?? process.ppid;
  if (
    (platform !== "darwin" && platform !== "linux") ||
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    agentEnvironment.some((key) => Boolean(env[key]))
  )
    return false;
  const lookup = options.lookupProcess ?? lookupProcess;
  // HOME is inherited from the caller. Only the OS account identifies the trusted installation.
  const home = options.home ?? Option.getOrUndefined(accountHome());
  if (!home) return false;
  const identify = (pid: number) =>
    lookup(pid).pipe(
      Effect.flatMap((row) => identifyProcess(row, home)),
      Effect.orElseSucceed(() => undefined),
    );
  const parent = yield* identify(pid);
  if (!parent) return false;
  if (daemons.has(parent.name)) return true;
  if (!shells.has(parent.name) || parent.parent <= 1 || parent.parent === pid) return false;
  const grandparent = yield* identify(parent.parent);
  return grandparent !== undefined && daemons.has(grandparent.name);
});
