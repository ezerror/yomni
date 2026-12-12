import type { PluginContext, ToolContext } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import { windowSnapshots } from "../src/window-snapshot";

const context: ToolContext = {
  sessionId: "selected-conversation",
  projectId: "project",
  runId: "",
  signal: new AbortController().signal,
};
function fixture() {
  const execute = vi.fn(async (_kind: string, raw: unknown) => {
    const { operation } = raw as { operation: string };
    return operation === "list_windows"
      ? { data: { windows: [{ pid: 3, window_id: 14, title: "Example" }] } }
      : {
          data: {
            elements: [
              { label: "Example" },
              { label: "Example button", value: "Ready" },
              { label: "Example button" },
            ],
          },
          images: [{ mimeType: "image/png", data: "YWJj" }],
        };
  });
  const uploads = vi.fn(async () => ({ id: "image" })),
    stage = vi.fn(async () => {}),
    edit = vi.fn(async () => {}),
    remove = vi.fn(async () => {});
  const api = windowSnapshots({ execute }, {
    services: {
      attachmentUploads: { call: uploads },
      attachmentContent: { call: remove },
      composerAttachments: { call: stage },
      draftEdits: { call: edit },
    },
  } as unknown as PluginContext);
  return { api, execute, uploads, stage, edit, remove };
}
const target = { pid: 3, window_id: 14, includeText: true };
it("adds the selected image and deduplicated optional labels to the originating draft", async () => {
  const f = fixture();
  expect(await f.api.capture(target, context)).toEqual({ status: "staged" });
  expect(f.stage).toHaveBeenCalledWith(
    "stage",
    { attachmentId: "image" },
    expect.objectContaining({ sessionId: context.sessionId }),
  );
  expect(f.edit).toHaveBeenCalledWith(
    "apply",
    { text: "Example\nExample button\nReady" },
    expect.objectContaining({
      projectId: context.projectId,
      sessionId: context.sessionId,
    }),
  );
  await f.api.capture({ ...target, includeText: false }, context);
  expect(f.edit).toHaveBeenCalledTimes(1);
});
it("requires the exact window still to be listed and cleans up an unstaged image", async () => {
  const f = fixture();
  await expect(f.api.capture({ ...target, pid: 4 }, context)).rejects.toThrow();
  expect(f.uploads).not.toHaveBeenCalled();
  f.stage.mockRejectedValueOnce(new Error("draft closed"));
  await expect(f.api.capture(target, context)).rejects.toThrow("draft closed");
  expect(f.remove).toHaveBeenCalledWith(
    "remove",
    { ids: ["image"] },
    expect.objectContaining({ sessionId: context.sessionId }),
  );
  expect(f.edit).not.toHaveBeenCalled();
});
it("preserves the staged image when text delivery fails", async () => {
  const f = fixture();
  f.edit.mockRejectedValueOnce(new Error("draft closed"));
  expect(await f.api.capture(target, context)).toEqual({
    status: "textFailed",
  });
  expect(f.remove).not.toHaveBeenCalled();
});
