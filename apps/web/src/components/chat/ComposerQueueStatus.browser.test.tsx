import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { isActiveProviderQueueStatus, providerQueueStatusBannerItem } from "./ComposerQueueStatus";

it("shows the TRAE backend queue position while the run waits", async () => {
  await using screen = await render(
    <ComposerBannerStack
      items={[
        providerQueueStatusBannerItem({
          state: "waiting",
          position: 193,
          message:
            "Too many current requests. Your queue position is 193. Please wait for a while.",
        }),
      ]}
    />,
  );
  expect(screen.getByText("Queue position 193").element()).toBeTruthy();
  expect(
    screen
      .getByText("Too many current requests. Your queue position is 193. Please wait for a while.")
      .element(),
  ).toBeTruthy();
});

it("falls back to a generic title before a position is known", async () => {
  await using screen = await render(
    <ComposerBannerStack items={[providerQueueStatusBannerItem({ state: "queued" })]} />,
  );
  expect(screen.getByText("Waiting in provider queue").element()).toBeTruthy();
});

it("only treats live queue states as active", () => {
  expect(isActiveProviderQueueStatus({ state: "queued" })).toBe(true);
  expect(isActiveProviderQueueStatus({ state: "waiting", position: 12 })).toBe(true);
  expect(isActiveProviderQueueStatus({ state: "context_compaction" })).toBe(true);
  expect(isActiveProviderQueueStatus({ state: "model_quota_low_priority" })).toBe(true);
  expect(isActiveProviderQueueStatus({ state: "completed" })).toBe(false);
  expect(isActiveProviderQueueStatus(null)).toBe(false);
  expect(isActiveProviderQueueStatus(undefined)).toBe(false);
});
