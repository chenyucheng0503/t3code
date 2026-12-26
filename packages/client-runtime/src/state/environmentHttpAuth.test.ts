import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as TestClock from "effect/testing/TestClock";
import { RelayConnectionTarget } from "../connection/model.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import * as Story from "../../testkit/story/Story.ts";
import { doStep } from "../../testkit/story/Actors.ts";

const DIFF_RESULT = { patch: "diff --git a/file.ts b/file.ts", truncated: false, nextCursor: null };
const COMPARE = {
  cursor: "20",
  projectId: ProjectId.make("project-1"),
  host: "code.byted.org",
  repository: "ad/nora",
  baseRef: "main",
  headRef: "topic",
};
const COMPARE_RESULT = {
  ...DIFF_RESULT,
  changedFiles: 1,
  additions: 1,
  deletions: 1,
  baseRef: "main",
  headRef: "topic",
  straight: false,
  url: "https://code.byted.org/ad/nora/compare/main...topic",
};

const path = "/api/pull-requests/compare-diff";
const { CURRENT_ORIGIN, PREVIOUS_ORIGIN } = Story.HttpAuth;
it.effect.each(["success", "timeout"] as const)(
  "Codebase compare diff via relay: %s",
  (scenario) => {
    const host = Story.HttpAuth.host("env-codebase", {
      httpBaseUrl: CURRENT_ORIGIN,
      aliasOrigins: [PREVIOUS_ORIGIN],
      dpopEnabled: true,
    });
    return Story.make({
      name: "codebase-compare-" + scenario,
      initialCloudAccount: { accountId: "account-1" },
      hosts: [host],
    })(
      Story.Relay.linkHost(host, { httpBaseUrl: CURRENT_ORIGIN }),
      doStep("load compare diff", (state) =>
        Effect.gen(function* () {
          const sent = yield* Deferred.make<void>();
          const server = state.host(host);
          server.setHttpHandler(path, () =>
            scenario === "timeout"
              ? Effect.andThen(Deferred.succeed(sent, undefined), Effect.never)
              : Effect.succeed(Response.json(COMPARE_RESULT)),
          );
          const target = new RelayConnectionTarget({
            environmentId: host.environmentId,
            label: "Codebase",
          });
          const load = Effect.flatMap(PullRequestDiffLoader.PullRequestDiffLoader, (loader) =>
            loader.loadCompareDiff(
              {
                target,
                environmentId: host.environmentId,
                label: target.label,
                httpBaseUrl: PREVIOUS_ORIGIN,
                socketUrl: "wss://previous.example.test/ws",
                httpAuthorization: {
                  _tag: "Dpop",
                  accessToken: "expired-token",
                  expiresAtEpochMs: 0,
                },
              },
              COMPARE,
            ),
          ).pipe(
            Effect.provide(PullRequestDiffLoader.layer),
            Effect.provide(state.runtimeContext()),
          );
          if (scenario === "timeout") {
            const fiber = yield* load.pipe(
              Effect.flip,
              Effect.forkChild({ startImmediately: true }),
            );
            yield* Deferred.await(sent);
            yield* TestClock.adjust("119 seconds");
            expect(fiber.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("1 second");
            expect(yield* Fiber.join(fiber)).toMatchObject({ timeoutMs: 120_000 });
            return;
          }
          expect(yield* load).toEqual(COMPARE_RESULT);
          const requests = server.httpRequests.filter((req) => req.pathname === path);
          expect(requests).toHaveLength(1);
          const request = requests[0]!;
          expect(request.method).toBe("POST");
          expect(new URL(request.url).origin).toBe(CURRENT_ORIGIN);
          expect(request.headers.authorization).toMatch(/^DPoP .+/);
          expect(request.headers.authorization).not.toBe("DPoP expired-token");
          expect(request.headers.dpop).toBeDefined();
          expect(JSON.parse(request.body!)).toEqual(COMPARE);
        }),
      ),
    );
  },
);
