import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ clipboard: {}, shell: {} }));
import { PageContextMenus } from "../apps/desktop/src/main/web-preview/page-context-menu";

it("inspect opens detached tools on the captured page and consumes its target once", async () => {
  const menus = new PageContextMenus();
  const openDevTools = vi.fn();
  const inspectElement = vi.fn();
  const contents = {
    isDestroyed: () => false,
    openDevTools,
    inspectElement,
    getURL: () => "https://example.com/",
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
  } as unknown as Electron.WebContents;
  menus.capture(
    "page",
    contents,
    {
      x: 20,
      y: 30,
      linkURL: "",
      selectionText: "",
      isEditable: false,
      mediaType: "none",
      formControlType: "",
    } as unknown as Electron.ContextMenuParams,
    { x: 0, y: 80 },
    true,
  );
  const token = menus.view("page")!.token;
  await menus.execute("page", contents, token, "inspect", vi.fn());
  expect(openDevTools).toHaveBeenCalledWith({ mode: "detach" });
  expect(inspectElement).toHaveBeenCalledWith(20, 30);
  expect(openDevTools.mock.invocationCallOrder[0]).toBeLessThan(
    inspectElement.mock.invocationCallOrder[0]!,
  );
  await expect(
    menus.execute("page", contents, token, "inspect", vi.fn()),
  ).rejects.toThrow("expired");
  expect(inspectElement).toHaveBeenCalledTimes(1);
});
