import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";
import {
  actionSchema,
  assertUiRequestTransport,
} from "../apps/desktop/src/main/plugin-surfaces/policy";
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";
import type { PluginUiRequest } from "../packages/contracts/src/plugin-ui";

test("surface commands transport large escaped documents with explicit budgets while defaults stay bounded", async () => {
  const context = {
    projectId: "project",
    sessionId: "",
    runId: "ui",
    signal: new AbortController().signal,
  };
  const registry = new UiRegistry(() => true);
  let response = "";
  const contribution = {
    id: "example.editor",
    slot: "panel" as const,
    frontend: "editor",
    requiredPermissions: [],
    commands: ["save"],
    actions: ["save"],
    act: async (action: { id: string; value?: string }) => {
      response = JSON.parse(action.value!).content;
    },
    render: async () => ({
      title: "Editor",
      children: [],
      data: { commandResult: { content: response } },
    }),
  };
  registry.register("example", contribution, context.signal);
  registry.register(
    "example",
    {
      ...contribution,
      id: "example.large",
      actionLimits: { maxValueChars: 24 * 1024 * 1024 },
      viewLimits: { maxChars: 24 * 1024 * 1024, maxValues: 30000 },
    },
    context.signal,
  );
  const sender = {};
  const entry = {
    id: "surface",
    owner: "example",
    projectId: "project",
    slot: "panel",
    request: { id: "example.large", sessionId: "", locale: "en" },
    view: { webContents: sender },
  };
  const service = Object.create(SurfaceService.prototype) as SurfaceService;
  Object.assign(service, {
    entries: new Map([[entry.id, entry]]),
    workspaceGuest: () => entry,
    currentWorkspace: async () => ({ path: "project" }),
    beginRequest: async () => () => {},
    plugins: { uiList: () => registry.list("project") },
    requestUi: async (request: PluginUiRequest) => {
      // These are the same outer envelope/action gates used by requestUi IPC.
      assertUiRequestTransport(request);
      if (request.action) actionSchema.parse(request.action);
      return registry.request(request, context);
    },
  });
  // 10 MiB of newlines expands to 20 MiB in action.value and ~40 MiB in
  // the enclosing JSON request; the old 2.1 MiB envelope blocked this path.
  const content = "\n".repeat(10 * 1024 * 1024);
  await expect(
    service.executeCommand(sender as any, "save", { content }, 0),
  ).resolves.toEqual({ content });
  entry.request.id = "example.editor";
  await expect(
    service.executeCommand(
      sender as any,
      "save",
      { content: "x".repeat(2_000_001) },
      0,
    ),
  ).rejects.toThrow("declared input limit");
  response = "x".repeat(5_000_001);
  await expect(service.invoke(sender as any, undefined, 0)).rejects.toThrow(
    "large",
  );
});
