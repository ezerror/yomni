/** Serialized into the main world before store scripts run. No Electron API crosses this boundary. */
export function installChromeStoreBindings(): void {
  type Callback = (...args: any[]) => void;
  type Reply = { ok: boolean; value?: any; error?: string };
  const scope = window as typeof window & {
    __yomniChromeStore: {
      call(method: string, value?: unknown): Promise<Reply>;
      listen(callback: (event: string, value: unknown) => void): void;
    };
    chrome?: any;
  };
  const bridge = scope.__yomniChromeStore;
  const chrome = (scope.chrome ??= {});
  if (chrome.webstorePrivate?.beginInstallWithManifest3) return;
  const runtime = (chrome.runtime ??= {});
  const extension = (chrome.extension ??= {});
  function invoke(
    method: string,
    value: unknown,
    callback?: Callback,
    begin = false,
  ) {
    const promise = bridge.call(method, value).then((reply) => {
      if (!reply.ok) {
        if (!callback)
          throw new Error(reply.error ?? "Extension operation failed");
        const error = { message: reply.error ?? "Extension operation failed" };
        runtime.lastError = error;
        extension.lastError = error;
        try {
          callback(begin ? "install_error" : undefined);
        } finally {
          delete runtime.lastError;
          delete extension.lastError;
        }
        return;
      }
      if (callback) callback(reply.value);
      return reply.value;
    });
    // Chrome callback APIs do not also return a rejecting promise.
    if (!callback) return promise;
    void promise.catch(() => {});
  }
  const listeners = new Map<string, Set<Callback>>();
  function event(name: string) {
    const set = new Set<Callback>();
    listeners.set(name, set);
    return {
      addListener: (callback: Callback) => set.add(callback),
      removeListener: (callback: Callback) => set.delete(callback),
      hasListener: (callback: Callback) => set.has(callback),
    };
  }
  // Electron refreshes native extension bindings after loadExtension. Keep the
  // store facade stable so that lifecycle events and confirmation cannot be bypassed.
  const management = {
    getAll: (callback?: Callback) => invoke("list", undefined, callback),
    uninstall: (id: string, options: unknown, callback?: Callback) =>
      invoke(
        "uninstall",
        { id },
        typeof options === "function" ? (options as Callback) : callback,
      ),
    setEnabled: (id: string, enabled: boolean, callback?: Callback) =>
      invoke("enable", { id, enabled }, callback),
    onInstalled: event("installed"),
    onUninstalled: event("uninstalled"),
    onEnabled: event("enabled"),
    onDisabled: event("disabled"),
  };
  const webstorePrivate = {
    getExtensionStatus: (id: string, manifest: unknown, callback?: Callback) =>
      invoke(
        "status",
        { id },
        typeof manifest === "function" ? (manifest as Callback) : callback,
      ),
    beginInstallWithManifest3: (details: { id: string }, callback?: Callback) =>
      invoke("begin", { id: details?.id }, callback, true),
    completeInstall: (id: string, callback?: Callback) =>
      invoke("complete", { id }, callback),
    getFullChromeVersion: (callback?: Callback) =>
      invoke("version", undefined, callback),
    isInIncognitoMode: (callback: Callback) => callback(false),
    shouldShowEnterprisePromotionBanner: (callback: Callback) =>
      callback("NONE"),
    getReferrerChain: (callback: Callback) => callback(""),
    logEnterprisePromoShown: () => {},
    onEnterprisePromoClick: () => {},
  };
  Object.defineProperty(chrome, "management", {
    value: Object.freeze(management),
    writable: false,
    configurable: false,
  });
  Object.defineProperty(chrome, "webstorePrivate", {
    value: Object.freeze(webstorePrivate),
    writable: false,
    configurable: false,
  });
  Object.defineProperty(chrome, "runtime", {
    value: runtime,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(chrome, "extension", {
    value: extension,
    writable: false,
    configurable: false,
  });
  bridge.listen((name, value) => {
    for (const callback of listeners.get(name) ?? []) {
      try {
        callback(value);
      } catch {
        /* Page listener errors cannot break delivery. */
      }
    }
  });
}
