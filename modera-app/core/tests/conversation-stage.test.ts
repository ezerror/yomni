import { expect, it, vi } from "vitest";
import { stageState } from "../apps/desktop/src/renderer/src/features/chat/stage-state";
import { emptyStream } from "../apps/desktop/src/renderer/src/features/chat/useRunStreams";
import { stageStateSchema } from "../apps/desktop/src/main/plugin-surfaces/policy";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";

it("stops completed tools and preserves cancellation instead of celebrating", () => {
  const call = { id: "t", name: "web_search", input: {} };
  const stream = { ...emptyStream, runId: "r" as never, toolCalls: [call] };
  expect(stageState(stream, false, "", "light").phase).toBe("tools");
  expect(
    stageState(
      { ...stream, toolResults: new Map([["t", {} as never]]) },
      false,
      "",
      "light",
    ),
  ).toMatchObject({ phase: "thinking", tools: [] });
  expect(
    stageState({ ...emptyStream, outcome: "cancelled" }, false, "", "light")
      .phase,
  ).toBe("cancelled");
  expect(
    stageState({ ...emptyStream, outcome: "completed" }, false, "", "light")
      .phase,
  ).toBe("completed");
  expect(stageState(stream, true, "", "light").phase).toBe("waiting");
  expect(stageState(stream, true, "failure", "light").phase).toBe("failed");
});
it("bounds presentation data and never accepts execution or cross-session authority", () => {
  const state = stageState(emptyStream, false, "", "dark");
  expect(stageStateSchema.parse(state)).toEqual(state);
  expect(() =>
    stageStateSchema.parse({ ...state, sessionId: "foreign" }),
  ).toThrow();
  expect(() =>
    stageStateSchema.parse({
      ...state,
      tools: Array(33).fill({ id: "t", name: "x", title: "x" }),
    }),
  ).toThrow();
  expect(() =>
    stageStateSchema.parse({
      ...state,
      tools: [{ id: "t", name: "x", title: "x", input: "secret" }],
    }),
  ).toThrow();
});
it("only the owning host may update its own stage and other slots reject updates", () => {
  const service = Object.create(SurfaceService.prototype);
  const parent = { id: 1 },
    send = vi.fn();
  const entry = {
    parent,
    slot: "pal.conversation.stage",
    view: { webContents: { isDestroyed: () => false, send } },
  };
  service.entries = new Map([["s", entry]]);
  const state = stageState(emptyStream, false, "", "light");
  service.updateStage(parent, "s", state);
  expect(send).toHaveBeenCalledWith("pal.frontend.changed");
  expect(() => service.updateStage({ id: 2 }, "s", state)).toThrow(
    "Surface unavailable",
  );
  entry.slot = "pal.ui.panel";
  expect(() => service.updateStage(parent, "s", state)).toThrow(
    "Stage surface required",
  );
});
