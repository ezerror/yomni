import { expect, it, vi } from "vitest";
const clipboard = vi.hoisted(() => ({
  writeText: vi.fn<() => Promise<void>>(),
}));
vi.mock("electron", () => ({ clipboard, shell: {} }));
import { PageContextMenus } from "../src/main/web-preview/page-context-menu";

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

it("awaits copied link text and keeps native paste and copy-image actions", async () => {
  const menus = new PageContextMenus();
  const contents = {
    isDestroyed: () => false,
    getURL: () => "https://example.com/",
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    paste: vi.fn(),
    copyImageAt: vi.fn(),
  } as unknown as Electron.WebContents;
  const capture = () => {
    menus.capture(
      "page",
      contents,
      {
        x: 4,
        y: 5,
        linkURL: "https://example.com/link",
        srcURL: "https://example.com/image.png",
        selectionText: "",
        isEditable: true,
        mediaType: "image",
        hasImageContents: true,
        formControlType: "",
        editFlags: {
          canCut: true,
          canCopy: true,
          canPaste: true,
          canSelectAll: true,
        },
      } as unknown as Electron.ContextMenuParams,
      { x: 0, y: 0 },
      true,
    );
    return menus.view("page")!.token;
  };
  let finishWrite!: () => void;
  const write = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  clipboard.writeText.mockReturnValueOnce(write);
  const completion = menus.execute(
    "page",
    contents,
    capture(),
    "copy-link",
    vi.fn(),
  );
  let settled = false;
  void completion.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(clipboard.writeText).toHaveBeenCalledWith("https://example.com/link");
  finishWrite();
  await completion;
  await menus.execute("page", contents, capture(), "paste", vi.fn());
  expect(contents.paste).toHaveBeenCalledOnce();
  await menus.execute("page", contents, capture(), "copy-image", vi.fn());
  expect(contents.copyImageAt).toHaveBeenCalledWith(4, 5);
});
