// oxlint-disable effecttsgo/node-builtin-import -- Exercise the system helper in a private temporary home.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as NodeCrypto from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Local from "./LocalStagedUpdate.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness, flushCallbacks } from "./updatesTestHarness.ts";

const candidate = { transactionId: "test-transaction", version: "0.1.13-custom.14" };
const appPath = "/Applications/T3 Code (Custom).app/Contents/Resources/app.asar";

describe("local staged update", () => {
  it("commits a restart only on the confirmed quit for the requested transaction", async () => {
    const finish = vi.fn();
    const quit = vi.fn();
    let found: typeof candidate | null = candidate;
    const session = Local.createStagedUpdateSession(
      async () => found,
      finish,
      () => {},
    );
    await session.refresh();
    assert.isTrue(await session.requestRestart(quit));
    assert.equal(quit.mock.calls.length, 1);
    assert.equal(finish.mock.calls.length, 0);
    session.cancel();
    session.finish();
    assert.deepEqual(finish.mock.calls, [[candidate.transactionId, false]]);
    await session.refresh();
    assert.isTrue(await session.requestRestart(quit));
    session.finish();
    session.finish();
    assert.deepEqual(finish.mock.calls[1], [candidate.transactionId, true]);
    assert.equal(finish.mock.calls.length, 2);
    await session.refresh();
    found = { ...candidate, transactionId: "replacement" };
    assert.isFalse(await session.requestRestart(quit));
    session.finish();
    assert.deepEqual(finish.mock.calls[2], ["replacement", false]);
    found = null;
    await session.refresh();
    assert.isFalse(await session.requestRestart(quit));
  });

  it.effect(
    "publishes a local download with a disabled feed and retains it across remote events",
    () =>
      Effect.gen(function* () {
        for (const disabled of [true, false]) {
          const harness = makeHarness({
            appPath,
            env: { T3CODE_DISABLE_AUTO_UPDATE: String(disabled) },
          });
          const quit = vi.fn();
          const hooks = { quit, onFocus: () => () => {}, onQuit: () => {} };
          using monitor = vi
            .spyOn(Local, "monitorLocalUpdates")
            .mockImplementation((_env, _hooks, changed) => {
              const session = Local.createStagedUpdateSession(
                async () => candidate,
                () => {},
                changed,
              );
              return { session, refresh: session.refresh, close: () => {} };
            });
          yield* Effect.scoped(
            Effect.gen(function* () {
              const updates = yield* DesktopUpdates.DesktopUpdates;
              yield* updates.configure.pipe(
                Effect.provideService(DesktopUpdates.LocalUpdatePlatform, hooks),
              );
              harness.emit("update-not-available");
              yield* flushCallbacks;
              const state = yield* updates.getState;
              assert.equal(state.status, "downloaded");
              assert.equal(state.downloadedVersion, candidate.version);
              assert.equal(harness.sentStates.at(-1)?.availableVersion, candidate.version);
              assert.isFalse((yield* updates.installPrepared(candidate.version)).accepted);
              assert.isTrue(
                (yield* updates.installPrepared(candidate.version, "local-ui")).accepted,
              );
              assert.equal(quit.mock.calls.length, 1);
              assert.equal(monitor.mock.calls.length, 1);
            }),
          ).pipe(Effect.provide(harness.layer));
        }
      }),
  );

  it.effect("honors the administrator's disabled install policy on a packaged custom build", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        appPath,
        policy: { mode: "off", feedUrl: undefined, message: "Managed", allowNightly: false },
      });
      const quit = vi.fn();
      const hooks = { quit, onFocus: () => () => {}, onQuit: () => {} };
      using monitor = vi.spyOn(Local, "monitorLocalUpdates").mockImplementation(() => {
        throw new Error("Unexpected local update monitor");
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure.pipe(
            Effect.provideService(DesktopUpdates.LocalUpdatePlatform, hooks),
          );
          assert.equal((yield* updates.getState).status, "disabled");
          assert.equal(monitor.mock.calls.length, 0);
          assert.equal(quit.mock.calls.length, 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    }),
  );

  it.runIf(NodeProcess.platform === "darwin")(
    "recovers an interrupted exchange, rejects invalid policies, and numbers first installs",
    async () => {
      const home = await NodeFSP.realpath(
        await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-exchange-")),
      );
      try {
        const target = NodePath.join(home, "installed.app");
        const source = NodePath.join(home, "source.app");
        const policy = NodePath.join(home, "policy.json");
        const helper = NodePath.join(home, "helper.sh");
        const failSwap = NodePath.join(home, "fail-swap");
        const root = NodePath.join(
          home,
          "Library/Application Support/T3 Code (Custom)/staged-update",
        );
        const template = await NodeFSP.readFile(
          new URL("./staged-update-helper.sh", import.meta.url),
          "utf8",
        );
        // Exercise the real journal and rename syscall with unsigned fixture bundles.
        await NodeFSP.writeFile(
          helper,
          template
            .replace("/Applications/T3 Code (Custom).app", target)
            .replace("/Library/Application Support/T3Code/policy.json", policy)
            .replace(
              "/Library/Managed Preferences/com.t3tools.t3code.plist",
              NodePath.join(home, "policy.plist"),
            )
            .replace(
              "def verify(path):",
              'def verify(path):\n    return bundle_version(path), "0" * 40',
            )
            .replace(
              "def swap(a, b):",
              `def swap(a, b):\n    if Path(${JSON.stringify(failSwap)}).exists(): raise OSError("swap failed")`,
            ),
        );
        const run = (...args: string[]) =>
          NodeUtil.promisify(NodeChildProcess.execFile)("/bin/sh", [helper, ...args], {
            env: { HOME: home },
          });
        const bundle = async (path: string, build: number) => {
          await NodeFSP.mkdir(NodePath.join(path, "Contents"), { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(path, "Contents/Info.plist"),
            `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.t3tools.t3code</string><key>CFBundleShortVersionString</key><string>2.0.0-custom.${build}</string></dict></plist>`,
          );
        };
        expect((await run("next")).stdout.trim()).toBe("0.1.0-custom.1");
        expect((await run("next", "--base-version", "2.0.0")).stdout.trim()).toBe("2.0.0-custom.1");
        await bundle(target, 1);
        await bundle(source, 2);
        for (const invalid of [
          { schemaVersion: 2, organization: "Example" },
          { schemaVersion: 1, organization: "Example", limits: { updates: {} } },
        ]) {
          await NodeFSP.writeFile(policy, JSON.stringify(invalid));
          await expect(run("stage", source, "/usr/bin/true")).rejects.toThrow(
            /Invalid managed update policy/,
          );
        }
        await NodeFSP.writeFile(
          policy,
          JSON.stringify({ schemaVersion: 1, organization: "Example" }),
        );
        const first = (await run("stage", source, "/usr/bin/true")).stdout.trim();
        const marker = NodePath.join(root, "transactions", first, "exchange.json");
        await NodeFSP.writeFile(failSwap, "");
        await expect(run("apply", first)).rejects.toThrow(/swap failed/);
        const id = async (path: string) => {
          const stat = await NodeFSP.lstat(path);
          return [stat.dev, stat.ino];
        };
        const staged = NodePath.join(root, "transactions", first, "installed.app");
        expect(JSON.parse(await NodeFSP.readFile(marker, "utf8"))).toEqual({
          target: await id(target),
          staged: await id(staged),
        });
        expect(JSON.parse((await run("inspect")).stdout).transactionId).toBe(first);
        await expect(NodeFSP.access(marker)).rejects.toThrow(/ENOENT/);
        await expect(run("apply", first)).rejects.toThrow(/swap failed/);
        await bundle(source, 3);
        const next = (await run("stage", source, "/usr/bin/true")).stdout.trim();
        await NodeFSP.unlink(failSwap);
        // Simulate a process exiting after renamex_np and before installation verification.
        await NodeFSP.writeFile(
          helper,
          (await NodeFSP.readFile(helper, "utf8")).replace(
            "    finish_exchange(m, replacement, target_id is not None, relaunch)",
            "    sys.exit(42)",
          ),
        );
        await expect(run("apply", next)).rejects.toMatchObject({ code: 42 });
        expect((await run("inspect")).stdout.trim()).toBe("");
        await expect(NodeFSP.access(NodePath.join(root, "ready.json"))).rejects.toThrow(/ENOENT/);
        expect((await run("next")).stdout.trim()).toBe("2.0.0-custom.4");
      } finally {
        await NodeFSP.rm(home, { recursive: true, force: true });
      }
    },
  );

  it.runIf(NodeProcess.platform === "darwin")(
    "rejects traversal and serializes concurrent stale cleanup using numeric custom versions",
    async () => {
      const home = await NodeFSP.realpath(
        await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-staged-test-")),
      );
      try {
        const root = NodePath.join(
          home,
          "Library/Application Support/T3 Code (Custom)/staged-update",
        );
        const target = NodePath.join(home, "T3 Code (Custom).app");
        const helper = NodePath.join(home, "helper.sh");
        const template = await NodeFSP.readFile(
          new URL("./staged-update-helper.sh", import.meta.url),
          "utf8",
        );
        await NodeFSP.writeFile(
          helper,
          template.replace(
            'Path("/Applications/T3 Code (Custom).app")',
            "Path(" + JSON.stringify(target) + ")",
          ),
        );
        const run = (...args: string[]) =>
          NodeUtil.promisify(NodeChildProcess.execFile)("/bin/sh", [helper, ...args], {
            env: { ...process.env, HOME: home },
          });
        await run("inspect");
        const transactionId = NodeCrypto.randomUUID();
        const dir = NodePath.join(root, "transactions", transactionId);
        await NodeFSP.mkdir(dir);
        const ready = NodePath.join(root, "ready.json");
        const m = {
          ...candidate,
          transactionId,
          schemaVersion: 1,
          teamId: "34D44P7XMM",
          bundleId: "com.t3tools.t3code",
          cdhash: "0".repeat(40),
          targetAppPath: target,
          stagedAppPath: NodePath.join(dir, "T3 Code (Custom).app"),
          version: "0.1.13-custom.9",
          sourceVersion: null,
          createdAt: "2026-12-01T00:00:00+00:00",
        };
        await NodeFSP.writeFile(ready, JSON.stringify({ ...m, stagedAppPath: home }));
        await expect(run("inspect", "0.1.13-custom.10")).rejects.toThrow(/Invalid staged manifest/);
        await NodeFSP.writeFile(ready, JSON.stringify(m));
        await expect(run("inspect", "0.1.13-custom.8")).rejects.toThrow(/Info.plist/);
        await Promise.all([run("inspect", "0.1.13-custom.10"), run("inspect", "0.1.13-custom.10")]);
        await expect(NodeFSP.access(dir)).rejects.toThrow(/ENOENT/);
        await expect(NodeFSP.access(ready)).rejects.toThrow(/ENOENT/);
      } finally {
        await NodeFSP.rm(home, { recursive: true, force: true });
      }
    },
  );
});
