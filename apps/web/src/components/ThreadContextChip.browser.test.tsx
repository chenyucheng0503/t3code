import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { it, expect, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { ThreadContextChip } from "./ThreadContextChip";
import { useRightPanelStore, selectThreadRightPanelState } from "../rightPanelStore";

const state = vi.hoisted(() => ({ sideChat: true }));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProject: () => null,
  readThreadShell: () => ({
    title: "Question",
    lineage: { sideChat: state.sideChat, sideChatOrigin: true, parentThreadId: "parent" },
  }),
}));
vi.mock("./ThreadChipHoverCard", () => ({ ThreadChipHoverCard: () => null }));
it("follows a promoted reference to its own thread without reopening the parent tab", async () => {
  const environmentId = EnvironmentId.make("env");
  const child = { environmentId, threadId: ThreadId.make("child"), title: "Question" };
  const parent = { environmentId, threadId: ThreadId.make("parent") };
  const chip = () => <ThreadContextChip record={child} />;
  await using screen = await render(chip());
  const link = screen.getByRole("link", { name: "Thread, Question" });
  await link.click();
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, parent).surfaces,
  ).toHaveLength(1);
  useRightPanelStore.getState().closeSurface(parent, "thread:child");
  state.sideChat = false;
  await screen.rerender(chip());
  await link.click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env/child"));
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, parent).surfaces,
  ).toHaveLength(0);
});
