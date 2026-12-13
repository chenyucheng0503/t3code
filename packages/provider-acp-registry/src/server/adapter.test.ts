import { describe, expect, it } from "@effect/vitest";

import { withTraeQueueStatusFlag } from "./adapter.ts";

const spawn = (command: string, args: string[]) => ({ command, args });

describe("withTraeQueueStatusFlag", () => {
  it("enables headless queue status for local TRAE ACP servers", () => {
    expect(
      withTraeQueueStatusFlag(
        spawn("/Users/me/.local/bin/traex", ["acp", "serve", "-c", 'model="gpt-6.2-astra"']),
      ),
    ).toEqual({
      command: "/Users/me/.local/bin/traex",
      args: ["acp", "serve", "--enable", "headless_queue_status", "-c", 'model="gpt-6.2-astra"'],
    });
    expect(withTraeQueueStatusFlag(spawn("trae", ["acp", "serve"])).args).toEqual([
      "acp",
      "serve",
      "--enable",
      "headless_queue_status",
    ]);
    expect(
      withTraeQueueStatusFlag(spawn("C:\\tools\\trae-cli.exe", ["acp", "serve"])).args,
    ).toEqual(["acp", "serve", "--enable", "headless_queue_status"]);
  });

  it("leaves an explicit queue-status flag untouched", () => {
    expect(
      withTraeQueueStatusFlag(spawn("traex", ["acp", "serve", "--enable", "headless_queue_status"]))
        .args,
    ).toEqual(["acp", "serve", "--enable", "headless_queue_status"]);
    expect(
      withTraeQueueStatusFlag(
        spawn("traex", ["acp", "serve", "--disable", "headless_queue_status"]),
      ).args,
    ).toEqual(["acp", "serve", "--disable", "headless_queue_status"]);
  });

  it("ignores other executables and non-serve invocations", () => {
    expect(withTraeQueueStatusFlag(spawn("claude-agent-acp", ["acp", "serve"])).args).toEqual([
      "acp",
      "serve",
    ]);
    expect(withTraeQueueStatusFlag(spawn("traex", ["acp", "probe"])).args).toEqual([
      "acp",
      "probe",
    ]);
    expect(withTraeQueueStatusFlag(spawn("traex", ["serve"])).args).toEqual(["serve"]);
  });
});
