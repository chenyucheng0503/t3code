import { ModelTokenPrice } from "@t3tools/contracts/usage";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ChildProcess from "effect/process/ChildProcess";

const decodePrices = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, ModelTokenPrice)),
);

export const makeAgentPlanPrices = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const helper = path.join(
    yield* HostProcess.HomeDirectory,
    ".local",
    "bin",
    "t3-agent-plan-prices",
  );
  // The host helper owns the seat-specific tariff and Ark CLI authentication.
  return yield* Effect.cachedWithTTL(
    Effect.gen(function* () {
      if (!(yield* fs.exists(helper))) return new Map<string, ModelTokenPrice>();
      const result = yield* spawnAndCollect(helper, ChildProcess.make(helper));
      if (result.code !== 0) return new Map<string, ModelTokenPrice>();
      const prices = yield* decodePrices(result.stdout);
      return new Map(Object.entries(prices));
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.timeout("12 seconds"),
      Effect.orElseSucceed(() => new Map<string, ModelTokenPrice>()),
    ),
    "15 minutes",
  );
});
