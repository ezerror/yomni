import { expect, it, vi } from "vitest";
import { PageAutomation } from "../apps/desktop/src/main/web-preview/page-automation";
import type {
  SurfaceService,
  Surface,
} from "../apps/desktop/src/main/plugin-surfaces/surface-service";

it("project navigation reuses only the trusted shell conversation, not a project-wide page", async () => {
  const signal = new AbortController().signal;
  const context = { projectId: "project", sessionId: "", runId: "r", signal };
  const currentPageContext = vi.fn(async () => ({
    ...context,
    sessionId: "current",
  }));
  const page = { id: "page" } as Surface;
  const owner = { id: "container" } as Surface;
  const pageScope = vi.fn(async () => [owner]);
  const openPage = vi.fn();
  const create = vi.fn(() => page);
  const api = new PageAutomation(
    { currentPageContext, pageScope, openPage } as unknown as SurfaceService,
    () =>
      ({
        getURL: () => "https://example.com/",
        getTitle: () => "Page",
        isLoading: () => false,
      }) as Electron.WebContents,
    { list: () => [], active: () => true, create, tab: vi.fn() },
  );
  await api.execute(
    "provider",
    {
      type: "create",
      panel: "panel",
      resource: "opaque",
      url: "https://example.com/",
    },
    context,
  );
  expect(pageScope).toHaveBeenCalledWith(
    "provider",
    expect.objectContaining({ projectId: "project", sessionId: "current" }),
  );
  expect(create).toHaveBeenCalledWith(
    [owner],
    expect.objectContaining({ type: "create" }),
  );
  expect(openPage).not.toHaveBeenCalled();
});

it("a shell without a conversation keeps the delayed panel-open path", async () => {
  const openPluginPanel = vi.fn(async () => {});
  const pageScope = vi.fn();
  const api = new PageAutomation(
    {
      currentPageContext: async () => undefined,
      openPluginPanel,
      pageScope,
    } as unknown as SurfaceService,
    vi.fn(),
  );
  const context = {
    projectId: "project",
    sessionId: "",
    runId: "r",
    signal: new AbortController().signal,
  };
  await expect(
    api.execute(
      "provider",
      { type: "create", panel: "panel", resource: "opaque" },
      context,
    ),
  ).resolves.toEqual({ opened: true });
  expect(openPluginPanel).toHaveBeenCalledWith(
    "provider",
    context,
    "panel",
    "opaque",
  );
  expect(pageScope).not.toHaveBeenCalled();
});
it("only resolves pages returned by the owner/conversation scope and restricts CDP methods", async () => {
  const contents = vi.fn(
    () =>
      ({
        getTitle: () => "test",
        getURL: () => "https://example.com",
        isLoading: () => false,
      }) as unknown as Electron.WebContents,
  );
  const scope = vi.fn(async () => [
    { id: "owned", view: { getVisible: () => true } } as unknown as Surface,
  ]);
  const api = new PageAutomation(
    { pageScope: scope } as unknown as SurfaceService,
    contents,
  );
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  await expect(
    api.execute(
      "plugin",
      { type: "navigate", instanceId: "foreign", url: "https://example.com" },
      context,
    ),
  ).rejects.toThrow("unavailable");
  await expect(
    api.execute(
      "plugin",
      { type: "cookies", instanceId: "foreign", showValues: true },
      context,
    ),
  ).rejects.toThrow("unavailable");
  expect(contents).not.toHaveBeenCalled();
  await expect(
    api.execute(
      "plugin",
      { type: "cdp", instanceId: "owned", method: "Browser.close" },
      context,
    ),
  ).rejects.toThrow("unavailable");
  expect(scope).toHaveBeenCalledWith(
    "plugin",
    expect.objectContaining({ projectId: "p", sessionId: "s" }),
  );
});
