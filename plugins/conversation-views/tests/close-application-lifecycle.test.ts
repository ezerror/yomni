import { afterEach, beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: new Map<
    number,
    { deps: unknown[]; stop?: (() => void) | undefined }
  >(),
  pending: [] as (() => void)[],
  listeners: new Map<string, (value?: any) => void>(),
  platform: {} as any,
  services: {} as any,
  behavior: vi.fn(),
  saveBehavior: vi.fn(),
  translate: (key: string) => key,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] =
          typeof value === "function" ? value(hooks.values[index]) : value;
      },
    ];
  },
  useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
    const index = hooks.cursor++;
    const previous = hooks.effects.get(index);
    if (
      previous &&
      deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      return;
    hooks.pending.push(() => {
      previous?.stop?.();
      hooks.effects.set(index, { deps, stop: effect() });
    });
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: hooks.translate }),
}));
vi.mock("@yomni/ui/primitives", () => ({ Button: "button" }));
vi.mock("@yomni/ui/dialog", () => ({
  Dialog: "dialog",
  DialogNotice: "notice",
}));
vi.mock("@yomni/plugin-sdk/application", () => ({
  applicationPlatform: () => hooks.platform,
}));
const listen = (name: string, listener: (value?: any) => void) => {
  hooks.listeners.set(name, listener);
  return () => {
    hooks.listeners.delete(name);
  };
};
vi.mock("@yomni/plugin-sdk/application-clients", () => ({
  applicationServices: () => hooks.services,
  observeAccountSession: (listener: () => void) => listen("accounts", listener),
  observePluginChanges: (listener: () => void) => listen("plugins", listener),
}));
vi.mock("../ui/app/run-api", () => ({
  runApi: {
    onEvent: (listener: (value: unknown) => void) => listen("runs", listener),
  },
}));
vi.mock("../ui/app/window-preferences", () => ({
  closeBehavior: () => hooks.behavior(),
  saveCloseBehavior: (value: string) => hooks.saveBehavior(value),
}));
import { CloseApplicationDialog } from "../ui/app/CloseApplicationDialog";

function render(workspaceAvailable = true) {
  hooks.cursor = 0;
  hooks.pending = [];
  const result = CloseApplicationDialog({ workspaceAvailable });
  for (const effect of hooks.pending) effect();
  return result;
}
function dispose() {
  for (const effect of hooks.effects.values()) effect.stop?.();
  hooks.effects.clear();
}
async function flush() {
  for (let index = 0; index < 10; index++) await Promise.resolve();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.spyOn(console, "warn").mockImplementation(() => {});
  hooks.values = [];
  hooks.behavior.mockReset().mockResolvedValue("ask");
  hooks.saveBehavior.mockReset().mockResolvedValue(undefined);
  hooks.platform = {
    window: {
      restore: vi.fn(async () => {}),
      show: vi.fn(async () => {}),
      completeClose: vi.fn(async () => {}),
      onCloseRequested: (listener: () => void) => listen("close", listener),
    },
    tray: {
      set: vi.fn(async () => true),
      onActivate: (listener: () => void) => listen("activate", listener),
      onAction: (listener: (value: { id: string }) => void) =>
        listen("action", listener),
    },
  };
  hooks.services = {
    userAccounts: {
      session: vi.fn(async () => ({ user: { id: "user" } })),
      snapshot: vi.fn(async () => ({
        revision: 0,
        session: { user: { id: "user" } },
      })),
    },
    conversations: {
      catalog: vi.fn(async () => [
        { id: "chat", title: "Chat", updatedAt: "now" },
      ]),
      onChanged: (listener: () => void) => listen("conversations", listener),
    },
    application: { quit: vi.fn(async () => {}) },
  };
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("starts, refreshes and unmounts the tray with no Jump List platform API", async () => {
  render();
  await flush();
  expect(hooks.platform.tray.set).toHaveBeenCalledTimes(1);
  expect(hooks.platform.tray.set.mock.calls[0][0].menu).toContainEqual({
    id: "new-conversation",
    label: "tray.newConversation",
  });
  for (const name of ["plugins", "conversations"]) hooks.listeners.get(name)!();
  hooks.listeners.get("runs")!({ type: "run.completed" });
  await vi.advanceTimersByTimeAsync(150);
  expect(hooks.platform.tray.set).toHaveBeenCalledTimes(2);
  hooks.listeners.get("conversations")!();
  dispose();
  expect(hooks.listeners.size).toBe(0);
  await vi.advanceTimersByTimeAsync(150);
  expect(hooks.platform.tray.set).toHaveBeenCalledTimes(2);
  expect(console.warn).not.toHaveBeenCalled();
});

it("keeps tray activation, new/open conversation, close preferences and quit actions", async () => {
  const newConversation = vi.fn();
  const openConversation = vi.fn();
  window.addEventListener("yomni.new-conversation", newConversation);
  window.addEventListener("yomni.workbench.open-conversation", (event) =>
    openConversation((event as CustomEvent).detail),
  );
  render();
  await flush();
  hooks.listeners.get("activate")!();
  await flush();
  hooks.listeners.get("action")!({ id: "show" });
  await flush();
  hooks.listeners.get("action")!({ id: "new-conversation" });
  await flush();
  hooks.listeners.get("action")!({ id: "conversation:chat" });
  await flush();
  expect(hooks.platform.window.restore).not.toHaveBeenCalled();
  expect(hooks.platform.window.show).toHaveBeenCalledTimes(4);
  expect(newConversation).toHaveBeenCalledTimes(1);
  expect(openConversation).toHaveBeenCalledWith({ sessionId: "chat" });
  hooks.listeners.get("action")!({ id: "close:hide" });
  await flush();
  expect(hooks.saveBehavior).toHaveBeenCalledWith("hide");
  expect(hooks.platform.tray.set).toHaveBeenCalledTimes(2);
  hooks.listeners.get("action")!({ id: "quit" });
  await flush();
  expect(hooks.services.application.quit).toHaveBeenCalledTimes(1);
  expect(console.warn).not.toHaveBeenCalled();
});

it("preserves ask, hide, exit and signed-out close policies", async () => {
  render();
  await flush();
  hooks.listeners.get("close")!();
  await flush();
  const dialog = render();
  expect(dialog.props.open).toBe(true);
  dialog.props.onOpenChange(false);
  await flush();
  expect(hooks.platform.window.completeClose).toHaveBeenLastCalledWith(
    "cancel",
  );
  hooks.behavior.mockResolvedValue("hide");
  hooks.listeners.get("close")!();
  await flush();
  expect(hooks.platform.window.completeClose).toHaveBeenLastCalledWith("hide");
  hooks.behavior.mockResolvedValue("exit");
  hooks.listeners.get("close")!();
  await flush();
  expect(hooks.services.application.quit).toHaveBeenCalledTimes(1);
  render(false);
  await flush();
  hooks.listeners.get("close")!();
  await flush();
  expect(hooks.platform.window.completeClose).toHaveBeenLastCalledWith("close");
  expect(console.warn).not.toHaveBeenCalled();
});

it("opens confirmation without waiting for refreshed OAuth login methods", async () => {
  hooks.services.userAccounts.session.mockImplementation(
    () => new Promise(() => {}),
  );
  render();
  await flush();
  hooks.listeners.get("close")!();
  await flush();
  expect(render().props.open).toBe(true);
  expect(hooks.services.userAccounts.session).not.toHaveBeenCalled();
});

it("supports an available workspace without an account provider", async () => {
  delete hooks.services.userAccounts;
  render();
  await flush();
  hooks.listeners.get("close")!();
  await flush();
  expect(render().props.open).toBe(true);
  expect(console.warn).not.toHaveBeenCalled();
});

it("removes workspace actions while the account gate is closed and restores them on entry", async () => {
  delete hooks.services.userAccounts;
  render(false);
  await flush();
  expect(hooks.services.conversations.catalog).not.toHaveBeenCalled();
  expect(hooks.platform.tray.set.mock.calls.at(-1)[0].menu).not.toContainEqual({
    id: "new-conversation",
    label: "tray.newConversation",
  });
  render(true);
  await flush();
  expect(hooks.services.conversations.catalog).toHaveBeenCalledTimes(1);
  expect(hooks.platform.tray.set.mock.calls.at(-1)[0].menu).toContainEqual({
    id: "new-conversation",
    label: "tray.newConversation",
  });
  expect(console.warn).not.toHaveBeenCalled();
});
