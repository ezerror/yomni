import { expect, test, vi } from "vitest";
vi.mock("electron", () => ({ BrowserWindow: {}, WebContentsView: class {}, dialog: {}, session: {} }));
import { SurfaceService } from "../apps/desktop/src/main/plugin-surfaces/surface-service";

function fixture() {
  const service = Object.create(SurfaceService.prototype);
  const sender = { isDestroyed: vi.fn(() => false) }, send = vi.fn();
  const parent = { isDestroyed: vi.fn(() => false), webContents: { send } };
  const entry = { id: "surface", owner: "plugin", projectId: "project", visible: true, request: { id: "plugin.canvas", projectId: "project", sessionId: "session", locale: "en" }, view: { webContents: sender }, parent };
  const descriptor = { id: "plugin.canvas", owner: "plugin", conversationView: { placement: "workbench", nativeRequests: true } };
  const plugins = { uiList: vi.fn(() => [descriptor]), canReadHistory: vi.fn(() => true), composerList: vi.fn(() => [{ id: "plugin.drafts", owner: "plugin" }]) };
  const entries = new Map([[entry.id, entry]]);
  const input = { workspaceKey: "canvas", draftId: "22222222-2222-4222-8222-222222222222", revision: 3 };
  const draft = { id: input.draftId, revision: input.revision, reference: { providerId: "plugin.drafts", resourceId: "source", title: "Draft context" } };
  const view = { conversationView: { workspaceKey: "canvas", composerDrafts: [draft] } };
  const requestUi = vi.fn(async () => view);
  Object.assign(service, { entries, plugins, requestUi });
  return { service, sender, send, parent, entry, entries, descriptor, plugins, input, draft, view, requestUi };
}

test("draft focus binds only authoritative host identities and registered context", async () => {
  const f = fixture();
  await f.service.focusComposerDraft(f.sender as never, f.input);
  expect(f.requestUi).toHaveBeenCalledTimes(2);
  expect(f.send).toHaveBeenCalledExactlyOnceWith("surfaces:focus-composer-draft", { ...f.input, projectId: "project", workbenchId: "plugin.canvas", surfaceId: "surface", reference: f.draft.reference });
});

test("unavailable surfaces, stale drafts and foreign providers cannot bind the native composer", async () => {
  for (const reason of ["unknown", "hidden", "closed", "capability", "grant", "workspace", "missing", "revision", "provider"] as const) {
    const f = fixture();
    if (reason === "unknown") f.entries.clear();
    if (reason === "hidden") f.entry.visible = false;
    if (reason === "closed") f.sender.isDestroyed.mockReturnValue(true);
    if (reason === "capability") f.descriptor.conversationView.nativeRequests = false;
    if (reason === "grant") f.plugins.canReadHistory.mockReturnValue(false);
    if (reason === "workspace") f.view.conversationView.workspaceKey = "other";
    if (reason === "missing") f.view.conversationView.composerDrafts = [];
    if (reason === "revision") f.draft.revision++;
    if (reason === "provider") f.draft.reference.providerId = "foreign.drafts";
    await expect(f.service.focusComposerDraft(f.sender as never, f.input)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  }
});

test("async reference changes, revocation and workbench rebinding prevent dispatch", async () => {
  for (const reason of ["reference", "grant", "rebind", "remove"] as const) {
    const f = fixture();
    f.requestUi.mockImplementationOnce(async () => structuredClone(f.view));
    f.requestUi.mockImplementationOnce(async () => {
      if (reason === "reference") f.draft.reference.resourceId = "changed";
      if (reason === "grant") f.plugins.canReadHistory.mockReturnValue(false);
      if (reason === "rebind") f.entry.request = { ...f.entry.request, sessionId: "other" };
      if (reason === "remove") f.entries.clear();
      return f.view;
    });
    await expect(f.service.focusComposerDraft(f.sender as never, f.input)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  }
});
