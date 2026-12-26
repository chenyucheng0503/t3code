import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerWeeklyQuota } from "./ComposerWeeklyQuota";

vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => "2026-12-05T03:00" }));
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
    },
    {
      id: "3p-weekly",
      label: "Claude / GPT · Weekly",
      kind: "weekly",
      modelIds: ["claude-x"],
      usedPercent: 96,
    },
    {
      id: "3p-5h",
      label: "Claude / GPT · 5-hour",
      kind: "session",
      usedPercent: 100,
      resetsAt: "2026-12-05T02:00:00Z",
    },
  ],
};
function quota(
  model = "gemini-x",
  driver = "antigravity",
  multiple = false,
  usageLimits = limits,
  showCredits = false,
) {
  return (
    <ComposerWeeklyQuota
      provider={{ driver: ProviderDriverKind.make(driver), usageLimits }}
      model={model}
      multiple={multiple}
      showCredits={showCredits}
      size="sm"
    />
  );
}
it("switches quota with the selected model and shows reset times on focus", async () => {
  await using screen = await render(quota());
  const trigger = screen.getByRole("button", { name: "Weekly limit: 77% left" });
  expect(trigger.element().textContent).toBe("77%");
  await userEvent.tab();
  for (const label of [
    "Gemini Models",
    "Claude and GPT models",
    "Resets in 4d 21h",
    "99% left",
    "0% left",
  ]) {
    await expect.element(page.getByText(label, { exact: true })).toBeVisible();
  }
  const popup = document.querySelector('[data-slot="preview-card-popup"]')!;
  expect(popup.querySelectorAll("section svg")).toHaveLength(4);
  expect(popup.querySelectorAll("circle[stroke-linecap]")).toHaveLength(3);
  expect(popup.textContent?.match(/Resets in/g)).toHaveLength(1);
  const checked = new Date(limits.checkedAt).toLocaleString("en", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  await expect.element(page.getByText("Last checked " + checked)).toBeVisible();
  await screen.rerender(quota("claude-x"));
  expect(screen.getByRole("button", { name: "Weekly limit: 4% left" }).element().textContent).toBe(
    "4%",
  );
  for (const hidden of [
    quota("unknown"),
    quota("gemini-x", "cursor"),
    quota("gemini-x", "antigravity", true),
    quota("gemini-x", "antigravity", false, { ...limits, unavailable: { reason: "probeFailed" } }),
  ]) {
    await screen.rerender(hidden);
    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  }
});

it("shows the Chinese quota label and opens the details on hover", async () => {
  await using screen = await render(quota(), { locale: "zh" });
  await userEvent.hover(screen.getByRole("button", { name: "每周额度剩余 77%" }));
  await expect.element(page.getByText("剩余 99%", { exact: true })).toBeVisible();
});

it("shows Codex windows and switches to credits without losing the details", async () => {
  const session = { id: "primary", kind: "session", label: "Session", usedPercent: 12 } as const;
  const weekly = {
    id: "secondary",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 100,
    resetsAt: "2026-12-10T00:00:00Z",
  } as const;
  const account = {
    checkedAt: limits.checkedAt,
    windows: [session, weekly],
    creditBalance: 57961.278426,
  };
  await using screen = await render(quota("gpt-x", "codex", false, account));
  const button = screen.getByRole("button", { name: "5h 88% · 7d 0%" });
  await userEvent.hover(button);
  await expect.element(page.getByText("Codex", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Resets in 4d 21h")).toBeVisible();
  await screen.rerender(quota("gpt-y", "codex", false, account));
  expect(button.element().textContent).toBe("5h 88% · 7d 0%");
  await expect.element(page.getByText("57,961.28")).toBeVisible();
  await screen.rerender(quota("gpt-y", "codex", false, account, true));
  await expect.element(screen.getByRole("button", { name: "Credits 57,961.28" })).toBeVisible();
  await expect.element(page.getByText("88% left")).toBeVisible();
  await screen.rerender(quota("gpt-y", "codex", false, { ...account, windows: [session] }));
  await expect.element(screen.getByRole("button", { name: "5h 88%" })).toBeVisible();
  for (const [creditBalance, label] of [
    [0, "0.00"],
    [null, "–"],
    ["unlimited", "∞"],
  ] as const) {
    await screen.rerender(
      quota("gpt-y", "codex", false, { ...account, windows: [], creditBalance }, true),
    );
    await expect.element(screen.getByRole("button", { name: "Credits " + label })).toBeVisible();
  }
});

it.each([
  {
    locale: "en",
    checked: "02:45",
    failures: 1,
    label: "Weekly limit: 77% left (outdated)",
    heading: "Usage data is outdated",
  },
  {
    locale: "en",
    checked: "02:46",
    failures: 1,
    label: "Weekly limit: 77% left",
    heading: "Last refresh failed",
  },
  {
    locale: "zh",
    checked: "02:59",
    failures: 2,
    label: "每周额度剩余 77%（数据已过期）",
    heading: "额度数据已过期",
  },
] as const)(
  "shows $heading after $failures failed refreshes at $checked",
  async ({ locale, checked, failures, label, heading }) => {
    const failedAt = "2026-12-05T03:00:00Z";
    await using screen = await render(
      quota("gemini-x", "antigravity", false, {
        ...limits,
        checkedAt: `2026-12-05T${checked}:00Z`,
        refreshFailure: { failedAt, message: "Service offline", consecutiveFailures: failures },
      }),
      { locale },
    );
    const button = screen.getByRole("button", { name: label, exact: true });
    expect(button.element().querySelector("[aria-hidden=true]") !== null).toBe(checked !== "02:46");
    await userEvent.hover(button);
    await expect.element(page.getByText(heading)).toBeVisible();
    await expect.element(page.getByText("Service offline")).toBeVisible();
    const time = new Date(failedAt).toLocaleString(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    await expect
      .element(page.getByText((locale === "zh" ? "上次尝试时间：" : "Last attempt ") + time))
      .toBeVisible();
    if (failures === 2) await expect.element(page.getByText("连续失败 2 次")).toBeVisible();
  },
);

it("shows the monthly Agent Plan balance even at zero", async () => {
  await using screen = await render(
    quota("deepseek", "claudeAgent", false, {
      checkedAt: limits.checkedAt,
      creditBalance: 0,
      windows: [{ id: "agent-plan", label: "Monthly", kind: "monthly", usedPercent: 100 }],
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Agent Plan $0.00" })).toBeVisible();
});

it("opens a monthly receipt on click and dismisses it with Escape", async () => {
  await using screen = await render(
    quota("deepseek", "claudeAgent", false, {
      checkedAt: limits.checkedAt,
      creditBalance: 60,
      windows: [
        {
          id: "agent-plan",
          label: "Agent Plan · $100.00",
          kind: "monthly",
          usedPercent: 40,
          resetsAt: "2026-12-08T00:00:00Z",
        },
      ],
    }),
    { locale: "zh" },
  );
  const trigger = screen.getByRole("button", { name: "Agent Plan $60.00" });
  await userEvent.hover(trigger);
  await userEvent.click(trigger);
  for (const label of ["本月已用", "$40.00", "$100.00", "日均可用", "$20.00", "剩余 60%"]) {
    await expect.element(page.getByText(label, { exact: true })).toBeVisible();
  }
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("本月已用")).not.toBeInTheDocument();
});
