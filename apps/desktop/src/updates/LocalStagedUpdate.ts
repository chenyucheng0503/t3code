// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Electron quit commits synchronously after the Effect runtime has drained.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

const target = "/Applications/T3 Code (Custom).app";

export function supportsLocalUpdate(env: {
  platform: string;
  isPackaged: boolean;
  appPath: string;
}) {
  return (
    env.platform === "darwin" &&
    env.isPackaged &&
    env.appPath === target + "/Contents/Resources/app.asar"
  );
}

type Candidate = { transactionId: string; version: string };

export function localUpdateState(
  state: DesktopUpdateState,
  candidate: Candidate,
): DesktopUpdateState {
  return {
    ...state,
    enabled: true,
    status: "downloaded",
    availableVersion: candidate.version,
    downloadedVersion: candidate.version,
    downloadPercent: 100,
    releaseNotes: [],
    omittedReleaseCount: 0,
    message: null,
    errorContext: null,
    canRetry: true,
  };
}

export function createStagedUpdateSession(
  inspect: () => Promise<Candidate | null>,
  handoff: (transactionId: string, relaunch: boolean) => void,
  changed: () => void,
) {
  let current: Candidate | null = null;
  let requested: string | null = null;
  let refreshing: Promise<void> | undefined;
  let dirty = false;
  function refresh() {
    dirty = true;
    refreshing ??= (async () => {
      while (dirty) {
        dirty = false;
        const found = await inspect().catch(() => null);
        if (
          found?.transactionId !== current?.transactionId ||
          found?.version !== current?.version
        ) {
          current = found;
          requested = null;
          changed();
        }
      }
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }
  return {
    refresh,
    get candidate() {
      return current;
    },
    async requestRestart(quit: () => void, version?: string) {
      const expected = current;
      await refresh();
      if (
        !current ||
        requested ||
        expected?.transactionId !== current.transactionId ||
        (version !== undefined && current.version !== version)
      )
        return false;
      requested = current.transactionId;
      try {
        quit();
      } catch (error) {
        requested = null;
        throw error;
      }
      return true;
    },
    cancel() {
      requested = null;
    },
    finish() {
      if (current) handoff(current.transactionId, requested === current.transactionId);
      requested = null;
      current = null;
    },
  };
}

export interface LocalUpdateHooks {
  quit(): void;
  onFocus(refresh: () => void): () => void;
  onQuit(finish: () => void, cancel: () => void): void;
}

export function monitorLocalUpdates(
  env: { appPath: string; appVersion: string; homeDirectory: string },
  hooks: LocalUpdateHooks,
  changed: () => void,
) {
  const root = NodePath.join(
    env.homeDirectory,
    "Library/Application Support/T3 Code (Custom)/staged-update",
  );
  let script: Buffer | undefined;
  const helper = () =>
    (script ??= NodeFS.readFileSync(
      NodePath.join(env.appPath, "apps/desktop/dist-electron/staged-update-helper.sh"),
    ));
  const inspect = () =>
    new Promise<Candidate | null>((resolve, reject) => {
      const input = helper();
      const child = NodeChildProcess.execFile(
        "/bin/sh",
        ["-s", "--", "inspect", env.appVersion],
        (error, stdout) => {
          if (error) return reject(error);
          try {
            resolve(stdout.trim() ? JSON.parse(stdout) : null);
          } catch (cause) {
            reject(cause);
          }
        },
      );
      child.stdin?.on("error", reject);
      child.stdin?.end(input);
    });
  const session = createStagedUpdateSession(
    inspect,
    (transaction, relaunch) => {
      const result = NodeChildProcess.spawnSync(
        "/bin/sh",
        ["-s", "--", "handoff", transaction, ...(relaunch ? ["--relaunch"] : [])],
        { input: helper(), stdio: ["pipe", "ignore", "inherit"] },
      );
      if (result.error)
        process.stderr.write("Local update handoff failed: " + result.error.message + "\n");
    },
    changed,
  );
  // The application scope closes to drain the backend pool before Electron commits the quit.
  hooks.onQuit(session.finish, session.cancel);
  let watcher: ReturnType<typeof NodeFS.watch> | undefined;
  let closed = false;
  const attachWatcher = () => {
    if (closed || watcher) return;
    try {
      const dir = NodeFS.lstatSync(root);
      if (
        !dir.isDirectory() ||
        NodeFS.realpathSync(root) !== root ||
        dir.uid !== process.getuid?.() ||
        (dir.mode & 0o777) !== 0o700
      )
        return;
      watcher = NodeFS.watch(root, (_event, name) => {
        if (!name || name === "ready.json") void session.refresh();
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
      });
    } catch {
      // The first inspection creates the private staging directory.
    }
  };
  const refresh = async () => {
    attachWatcher();
    await session.refresh();
    if (!closed && !watcher) {
      attachWatcher();
      if (watcher) await session.refresh();
    }
  };
  const unfocus = hooks.onFocus(() => {
    void refresh();
  });
  const timer = setInterval(() => {
    void refresh();
  }, 5 * 60_000);
  timer.unref();
  return {
    session,
    refresh,
    close() {
      closed = true;
      watcher?.close();
      clearInterval(timer);
      unfocus();
    },
  };
}
