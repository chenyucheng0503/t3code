import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { ProcessRunInput } from "../processRunner.ts";
import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("KeepAwake.holdAmphetamine", () => {
  it.effect.each(["absent", "existing", "started", "error", "timeout"] as const)(
    "handles a %s start result",
    (scenario) =>
      Effect.gen(function* () {
        const wanted = yield* Queue.unbounded<boolean>();
        const executed = yield* Queue.unbounded<string>();
        const calls: ProcessRunInput[] = [];
        const warnings: string[] = [];
        const run = (input: ProcessRunInput) =>
          Effect.suspend(() => {
            calls.push(input);
            Queue.offerUnsafe(executed, input.command);
            if (input.command === "pgrep") {
              expect(input.args).toEqual(["-x", "Amphetamine"]);
              return Effect.succeed({
                code: scenario === "absent" ? 1 : 0,
                stdout: "",
                stderr: "",
              });
            }
            if (scenario === "timeout") return Effect.fail("timed out");
            return Effect.succeed({
              code: scenario === "error" ? 1 : 0,
              stdout: scenario,
              stderr: "",
            });
          });
        yield* KeepAwake.holdWhileWanted(
          Stream.fromQueue(wanted),
          KeepAwake.holdAmphetamine(run),
        ).pipe(
          Effect.provide(Logger.layer([Logger.make(({ logLevel }) => warnings.push(logLevel))])),
          Effect.forkScoped,
        );
        yield* Queue.offer(wanted, true);
        expect(yield* Queue.take(executed)).toBe("pgrep");
        if (scenario !== "absent") expect(yield* Queue.take(executed)).toBe("osascript");
        const acquisition = scenario === "absent" ? ["pgrep"] : ["pgrep", "osascript"];
        expect(calls.map((call) => call.command)).toEqual(acquisition);
        if (scenario !== "absent") {
          expect(calls[1]?.timeout).toBe("15 seconds");
          expect(calls[1]?.args[1]).toContain('if session is active then return "existing"');
        }
        yield* Queue.offer(wanted, false);
        yield* TestClock.adjust("30 seconds");
        yield* Queue.offer(wanted, true);
        yield* TestClock.adjust("120 seconds");
        expect(calls.map((call) => call.command)).toEqual(acquisition);
        yield* Queue.offer(wanted, false);
        yield* TestClock.adjust("59 seconds");
        expect(calls.map((call) => call.command)).toEqual(acquisition);
        yield* TestClock.adjust("1 second");
        if (scenario === "started") {
          expect(yield* Queue.take(executed)).toBe("pgrep");
          expect(yield* Queue.take(executed)).toBe("osascript");
          expect(calls.map((call) => call.command)).toEqual([...acquisition, "pgrep", "osascript"]);
          expect(calls[3]?.timeout).toBe("5 seconds");
          expect(calls[3]?.args[1]).toContain(
            "if (session is active) and (session time remaining is 0) then end session",
          );
        } else {
          expect(calls.map((call) => call.command)).toEqual(acquisition);
        }
        expect(warnings.filter((level) => level === "Warn")).toHaveLength(
          scenario === "error" || scenario === "timeout" ? 1 : 0,
        );
      }),
  );
});
