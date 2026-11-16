import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({
  BrowserWindow: {},
  WebContentsView: class {},
  dialog: {},
  session: {},
}));
import { SurfaceService } from "../src/main/plugin-surfaces/surface-service";
import { actionSchema } from "../src/main/plugin-surfaces/policy";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import type { PluginUiRequest } from "../../../packages/contracts/src/plugin-ui";

test("surface commands transport large documents without default quotas and honor explicit plugin limits", async () => {
  const context = {
    projectId: "project",
    sessionId: "",
    runId: "ui",
    signal: new AbortController().signal,
  };
  const commands = new CommandRegistry(() => true);
  commands.register(
    "example",
    [
      {
        id: "example.save",
        title: "Save",
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: async (input) => {
          response = (input as { content: string }).content;
          return { content: response };
        },
      },
    ],
    context.signal,
  );
  const registry = new UiRegistry(
    () => true,
    (owner, id, input, current, request, authority) =>
      commands.executeBound(
        owner,
        id,
        input,
        current,
        request,
        [id],
        0,
        [],
        authority,
      ),
  );
  let response = "";
  const contribution = {
    id: "example.editor",
    slot: "yomni.ui.panel" as const,
    frontend: "editor",
    requiredPermissions: [],
    commands: ["example.save"],
    render: async () => ({
      title: "Editor",
      children: [],
      data: { content: response },
    }),
  };
  registry.register("example", contribution, context.signal);
  registry.register(
    "example",
    {
      ...contribution,
      id: "example.large",
      commandLimits: {
        maxInputChars: 24 * 1024 * 1024,
        maxResultChars: 24 * 1024 * 1024,
      },
      viewLimits: { maxChars: 24 * 1024 * 1024, maxValues: 30000 },
    },
    context.signal,
  );
  const sender = {};
  const entry = {
    id: "surface",
    owner: "example",
    projectId: "project",
    slot: "yomni.ui.panel",
    request: { id: "example.large", sessionId: "", locale: "en" },
    view: { webContents: sender },
  };
  const service = Object.create(SurfaceService.prototype) as SurfaceService;
  Object.assign(service, {
    entries: new Map([[entry.id, entry]]),
    workspaceGuest: () => entry,
    currentWorkspace: async () => ({ path: "project" }),
    beginRequest: async () => () => {},
    plugins: {
      uiList: () => registry.list("project"),
      uiCommand: (
        request: PluginUiRequest,
        current: typeof context,
        id: string,
        input: unknown,
      ) => registry.command(request, current, id, input),
    },
    requestUi: async (request: PluginUiRequest) => {
      // These are the same outer envelope/action gates used by requestUi IPC.
      if (request.action) actionSchema.parse(request.action);
      return registry.request(request, context);
    },
  });
  // Escaped document data travels without an action or view envelope.
  const content = "\n".repeat(10 * 1024 * 1024);
  await expect(
    service.executeCommand(sender as any, "example.save", { content }, 0),
  ).resolves.toEqual({ content });
  entry.request.id = "example.editor";
  await expect(
    service.executeCommand(
      sender as any,
      "example.save",
      { content: "x".repeat(2_000_001) },
      0,
    ),
  ).resolves.toEqual({ content: "x".repeat(2_000_001) });
  response = "x".repeat(5_000_001);
  await expect(
    service.invoke(sender as any, undefined, 0),
  ).resolves.toMatchObject({ view: { data: { content: response } } });
});

test("accepts large actions through the ordinary schema", () => {
  expect(
    actionSchema.parse({ id: "save", value: "x".repeat(4001) }).value,
  ).toHaveLength(4001);
});
