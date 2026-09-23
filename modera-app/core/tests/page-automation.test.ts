import { expect, it, vi } from "vitest";
import { PageAutomation } from "../apps/desktop/src/main/web-preview/page-automation";
import type {
  SurfaceService,
  Surface,
} from "../apps/desktop/src/main/plugin-surfaces/surface-service";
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
