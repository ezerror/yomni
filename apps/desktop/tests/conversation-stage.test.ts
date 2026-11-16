import { expect, it, vi } from "vitest";
import { stageStateSchema } from "../src/main/plugin-surfaces/policy";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";

it("accepts complete presentation data while rejecting execution or cross-session authority", () => {
  const state = { phase: "idle", runId: "", tools: [], theme: "dark" };
  expect(stageStateSchema.parse(state)).toEqual(state);
  expect(() =>
    stageStateSchema.parse({ ...state, sessionId: "foreign" }),
  ).toThrow();
  const tools = Array.from({ length: 64 }, (_, i) => ({
    id: String(i),
    name: "tool_" + i,
    title: "Tool " + i,
  }));
  expect(stageStateSchema.parse({ ...state, tools }).tools).toEqual(tools);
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
    slot: "yomni.conversation.stage",
    view: { webContents: { isDestroyed: () => false, send } },
  };
  service.entries = new Map([["s", entry]]);
  const state = { phase: "idle", tools: [], theme: "light" };
  service.updateStage(parent, "s", state);
  expect(send).toHaveBeenCalledWith("yomni.frontend.changed");
  expect(() => service.updateStage({ id: 2 }, "s", state)).toThrow(
    "Surface unavailable",
  );
  entry.slot = "yomni.ui.panel";
  expect(() => service.updateStage(parent, "s", state)).toThrow(
    "Stage surface required",
  );
});
