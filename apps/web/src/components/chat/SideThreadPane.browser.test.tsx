import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import SideThreadPane from "./SideThreadPane";

const state = vi.hoisted(() => ({
  active: true,
  supported: true,
  status: "running",
  messages: 0,
  transfer: false,
  handoff: "none" as "none" | "pending" | "delivered",
  promote: vi.fn(async () => true),
  open: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../../hooks/usePromoteSideChat", () => ({
  usePromoteSideChat: () => ({ supported: state.supported, promote: state.promote }),
}));
vi.mock("../../hooks/useOpenSurfaceInMainView", () => ({
  useOpenSurfaceInMainView: () => state.open,
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => {
    const lineage = {
      parentThreadId: "parent",
      relationshipToParent: "fork",
      sideChat: state.active,
    };
    return {
      title: "Question",
      id: "child",
      archivedAt: null,
      deletedAt: null,
      latestUserMessageAt: state.messages ? "today" : null,
      modelSelection: { instanceId: "codex", model: "gpt-5" },
      lineage,
      source: { lineage },
    };
  },
  useQuietThreadProjection: () => ({
    projection: {
      messages: [],
      runs: state.status ? [{ status: state.status }] : [],
      contextTransfers: state.transfer
        ? [{ type: "fork", targetThreadId: "child", status: "pending" }]
        : [],
      contextHandoffs:
        state.handoff === "none"
          ? []
          : [
              {
                strategy: "manual_context",
                transferId: "transfer:fork",
                status: "ready",
                ...(state.handoff === "delivered" ? { delivered: true } : {}),
              },
            ],
    },
  }),
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/shell", async (original) => ({
  ...(await original<typeof import("../../state/shell")>()),
  useEnvironmentShellStatus: () => "live",
}));
vi.mock("../../state/threads", async (original) => ({
  ...(await original<typeof import("../../state/threads")>()),
  useEnvironmentThread: () => ({ status: "ready" }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../hooks/useSettings", () => ({ useClientSettings: () => false }));
vi.mock("../ThreadRouteView", () => ({
  useOpenThreadFamily: () => {},
  useThreadLoadFailure: () => null,
}));
vi.mock("../ChatView", () => ({ default: () => null }));

it("promotes an idle side chat and offers the main view after a remote promotion", async () => {
  const parentRef = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("parent"),
  };
  const surface = { kind: "thread", id: "thread:child", threadId: ThreadId.make("child") } as const;
  const pane = () => (
    <SideThreadPane
      parentRef={parentRef}
      parentPanel={{ hostRef: parentRef, openToolDiff: vi.fn(), runShellCommand: vi.fn() }}
      surface={surface}
      onClose={state.close}
    />
  );
  state.status = "";
  state.supported = false;
  await using screen = await render(pane());
  const button = screen.getByRole("button", { name: "Promote to thread" });
  await expect.element(button).not.toBeInTheDocument();
  state.supported = true;
  await screen.rerender(pane());
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  state.messages = 1;
  state.status = "waiting";
  await screen.rerender(pane());
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  state.status = "completed";
  state.transfer = true;
  await screen.rerender(pane());
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  state.transfer = false;
  state.handoff = "pending";
  await screen.rerender(pane());
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  state.handoff = "delivered";
  await screen.rerender(pane());
  await expect.element(button).not.toHaveAttribute("aria-disabled");
  state.promote.mockResolvedValueOnce(false);
  await button.click();
  expect(state.open).not.toHaveBeenCalled();
  await button.click();
  expect(state.open).toHaveBeenCalledExactlyOnceWith(surface);
  expect(state.close).not.toHaveBeenCalled();
  state.active = false;
  await screen.rerender(pane());
  await expect.element(button).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Open in main view" }).click();
  expect(state.open).toHaveBeenCalledTimes(2);
});
