import { ProviderDriverKind, type ServerProviderUsageLimits } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerAntigravityQuota } from "./ComposerAntigravityQuota";

const limits: ServerProviderUsageLimits = {
  checkedAt: "2026-12-05T00:00:00Z",
  windows: [
    {
      id: "gemini-weekly",
      label: "Gemini · Weekly",
      kind: "weekly",
      modelIds: ["gemini-x"],
      usedPercent: 22.77,
      resetsAt: "2026-12-10T00:00:00Z",
    },
    {
      id: "gemini-5h",
      label: "Gemini · 5-hour",
      kind: "session",
      modelIds: ["gemini-x"],
      usedPercent: 1,
      resetsAt: "2026-12-06T00:00:00Z",
    },
    {
      id: "3p-weekly",
      label: "Claude / GPT · Weekly",
      kind: "weekly",
      modelIds: ["claude-x"],
      usedPercent: 96,
    },
  ],
};
function quota(model = "gemini-x", driver = "antigravity", multiple = false, usageLimits = limits) {
  return (
    <ComposerAntigravityQuota
      provider={{ driver: ProviderDriverKind.make(driver), usageLimits }}
      model={model}
      multiple={multiple}
      size="sm"
    />
  );
}
it("switches quota with the selected model and shows reset times on focus", async () => {
  await using screen = await render(quota());
  await expect.element(screen.getByRole("button", { name: "7d 77% left" })).toBeVisible();
  await userEvent.tab();
  const tooltip = page.getByRole("tooltip");
  for (const text of ["Gemini Models", "5h 99% left", "7d 77% left"])
    await expect.element(tooltip.getByText(text)).toBeVisible();
  for (const [prefix, iso] of [
    ["Resets", limits.windows[0]!.resetsAt!],
    ["Resets", limits.windows[1]!.resetsAt!],
    ["Last checked", limits.checkedAt],
  ]) {
    const time = new Date(iso!).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
    await expect.element(tooltip.getByText(prefix + " " + time)).toBeVisible();
  }
  await screen.rerender(quota("claude-x"));
  await expect.element(screen.getByRole("button", { name: "7d 4% left" })).toBeVisible();
  for (const hidden of [
    quota("unknown"),
    quota("gemini-x", "codex"),
    quota("gemini-x", "antigravity", true),
    quota("gemini-x", "antigravity", false, { ...limits, unavailable: { reason: "probeFailed" } }),
  ]) {
    await screen.rerender(hidden);
    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  }
});

it("shows the Chinese quota label and opens the details on hover", async () => {
  await using screen = await render(quota(), { locale: "zh" });
  await userEvent.hover(screen.getByRole("button", { name: "7天剩余 77%" }));
  await expect.element(page.getByRole("tooltip").getByText("5小时剩余 99%")).toBeVisible();
});
