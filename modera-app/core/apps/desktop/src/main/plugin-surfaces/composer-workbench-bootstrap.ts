/** Runs only inside an opaque sandbox. No preload or application API is exposed. */
function bootstrap() {
  let token = "",
    sequence = 0;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const changed = new Set<() => void>();
  let initialized: () => void;
  const ready = new Promise<void>((resolve) => {
    initialized = resolve;
  });
  const call = async (input: unknown): Promise<unknown> => {
    await ready;
    if (pending.size >= 16)
      throw new Error("Workbench request capacity reached");
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new Error(
            "Workbench request timed out; do not automatically retry execution",
          ),
        );
      }, 45000);
      pending.set(id, { resolve, reject, timer });
      parent.postMessage(
        { type: "modera:workbench-call", token, id, call: input },
        "*",
      );
    });
  };
  window.addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const data = event.data;
    if (
      data?.type === "modera:workbench-init" &&
      !token &&
      typeof data.token === "string"
    ) {
      token = data.token;
      initialized();
    }
    if (!token || data?.token !== token) return;
    if (data.type === "modera:workbench-changed") {
      for (const listener of changed) listener();
    }
    if (data.type === "modera:workbench-reply") {
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      clearTimeout(request.timer);
      if (typeof data.error === "string") request.reject(new Error(data.error));
      else request.resolve(data.value);
    }
  });
  const unsupported = async () => {
    throw new Error(
      "This capability is not available in a native composer workbench",
    );
  };
  const api = Object.freeze({
    ready: () => call({ kind: "ready" }),
    snapshot: () => call({ kind: "snapshot" }),
    action: (id: string, value?: string) =>
      call({ kind: "action", id, ...(value !== undefined ? { value } : {}) }),
    focusComposerDraft: (input: unknown) => call({ kind: "focusDraft", input }),
    layoutComposerDraft: async (slot: unknown) => {
      await ready;
      parent.postMessage({ type: "modera:composer-slot", token, slot }, "*");
    },
    focusConversationMessage: (
      messageId: string,
      sessionId?: string,
      mode?: string,
    ) =>
      call({
        kind: "focusMessage",
        messageId,
        ...(sessionId ? { sessionId } : {}),
        ...(mode ? { mode } : {}),
      }),
    requestConversation: (input: unknown) =>
      call({ kind: "requestConversation", input }),
    extractConversationAttachment: (
      sessionId: string,
      messageId: string,
      attachmentId: string,
    ) =>
      call({ kind: "extractAttachment", sessionId, messageId, attachmentId }),
    materials: Object.freeze({
      upload: (files: unknown) => call({ kind: "uploadMaterials", files }),
      resolve: (ids: unknown) => call({ kind: "resolveMaterials", ids }),
      extract: (id: string) => call({ kind: "extractMaterial", id }),
    }),
    onChanged: (listener: () => void) => {
      changed.add(listener);
      return () => changed.delete(listener);
    },
    onThemeChanged: () => () => {},
    openSettings: unsupported,
    openConversation: unsupported,
    openPanel: unsupported,
    openFile: unsupported,
    copyText: unsupported,
    settings: Object.freeze({
      read: unsupported,
      save: unsupported,
      action: unsupported,
      pickFile: unsupported,
    }),
    notifications: Object.freeze({ publish: unsupported, update: unsupported }),
    terminal: Object.freeze({
      attach: unsupported,
      create: unsupported,
      write: unsupported,
      resize: unsupported,
      close: unsupported,
      onOutput: () => () => {},
      onExit: () => () => {},
    }),
    webPreview: Object.freeze({
      capture: unsupported,
      command: unsupported,
      layout: unsupported,
      onChanged: () => () => {},
    }),
  });
  Object.defineProperty(window, "moderaPlugin", {
    value: api,
    writable: false,
    configurable: false,
  });
  parent.postMessage({ type: "modera:workbench-ready" }, "*");
}
export const composerWorkbenchBootstrap = `(${bootstrap.toString()})();`;
