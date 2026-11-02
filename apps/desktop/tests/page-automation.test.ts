import { expect, it, vi } from "vitest";
import { PageAutomation } from "../src/main/web-preview/page-automation";
import type {
  SurfaceService,
  Surface,
} from "../src/main/plugin-surfaces/surface-service";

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

it("waits for page work without a default deadline, preserves large results and still cancels", async () => {
  vi.useFakeTimers();
  const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("implicit deadline")), ms);
    return controller.signal;
  });
  try {
    let release!: () => void;
    const navigation = new Promise<void>((resolve) => {
      release = resolve;
    });
    const content = "x".repeat(110000);
    const wc = {
      getURL: () => "https://example.test/",
      getTitle: () => "Page",
      isLoading: () => false,
      loadURL: vi.fn(() => navigation),
      executeJavaScript: vi.fn(async () => content),
      isDestroyed: () => false,
      stop: vi.fn(),
    };
    const page = { id: "page", view: { getVisible: () => true } } as Surface;
    const api = new PageAutomation(
      { pageScope: async () => [page] } as unknown as SurfaceService,
      () => wc as unknown as Electron.WebContents,
    );
    const controller = new AbortController();
    const context = {
      sessionId: "chat",
      runId: "run",
      signal: controller.signal,
    };
    let settled = false;
    const pending = api
      .execute(
        "provider",
        { type: "navigate", url: "https://example.test/" },
        context,
      )
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(60000);
    expect(settled).toBe(false);
    release();
    await pending;
    await expect(
      api.execute(
        "provider",
        { type: "evaluate", expression: content },
        context,
      ),
    ).resolves.toBe(content);
    const cancelled = api.execute(
      "provider",
      { type: "navigate", url: "https://example.test/" },
      context,
    );
    controller.abort(new Error("user cancelled"));
    await expect(cancelled).rejects.toThrow("user cancelled");
  } finally {
    deadline.mockRestore();
    vi.useRealTimers();
  }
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

it("exposes native annotation capture bytes and verifies the same saved page without attachment or draft work", async () => {
  let url = "https://example.test/";
  const saved = {
    id: "comment",
    token: "selection",
    url,
    screenshot: "native-preview",
    number: 1,
    comment: "Keep this",
  };
  const annotations = {
    refreshCapture: vi.fn(async () => {}),
    take: vi.fn(() => ({ image: Buffer.from([1, 2, 3]) })),
    save: vi.fn(() => saved),
    state: vi.fn(() => ({ comments: [saved] })),
    edit: vi.fn(() => saved),
    remove: vi.fn(() => true),
  };
  const page = { id: "page", view: { getVisible: () => true } } as Surface;
  const api = new PageAutomation(
    { pageScope: async () => [page] } as unknown as SurfaceService,
    () => ({ getURL: () => url }) as Electron.WebContents,
    undefined,
    annotations as unknown as import("../src/main/web-preview/page-annotations").PageAnnotations,
  );
  const context = {
    sessionId: "chat",
    runId: "",
    signal: new AbortController().signal,
  };
  await expect(
    api.execute(
      "example.browser",
      {
        type: "annotation-capture",
        instanceId: "page",
        token: "selection",
        comment: "Keep this",
      },
      context,
    ),
  ).resolves.toEqual({
    pageId: "page",
    annotation: {
      id: "comment",
      token: "selection",
      url,
      number: 1,
      comment: "Keep this",
    },
    image: new Uint8Array([1, 2, 3]),
  });
  expect(annotations.refreshCapture).toHaveBeenCalledBefore(annotations.save);
  await expect(
    api.execute(
      "example.browser",
      {
        type: "annotation-validate",
        instanceId: "page",
        id: "comment",
        token: "selection",
        url,
      },
      context,
    ),
  ).resolves.toEqual({ current: true });
  url = "https://example.test/next";
  await expect(
    api.execute(
      "example.browser",
      {
        type: "annotation-validate",
        instanceId: "page",
        id: "comment",
        token: "selection",
        url: saved.url,
      },
      context,
    ),
  ).rejects.toThrow("expired");
});
