import { BrowserExtensions as ExtensionOwner } from "../src/extensions/browser-extensions";
/** Native probes adapt the real Electron session to the plugin's public primitive port. */
export class BrowserExtensions extends ExtensionOwner {
  private port(value: any): any {
    if (typeof value.loaded === "function") return value;
    const session = value;
    return {
      loaded: async () => session.extensions.getAllExtensions(),
      load: (directory: string) => session.extensions.loadExtension(directory),
      unload: async (id: string) => {
        session.extensions.removeExtension(id);
      },
      fetch: (...args: Parameters<typeof fetch>) =>
        session.fetch(
          args[0] instanceof URL
            ? args[0].href
            : typeof args[0] === "string"
              ? args[0]
              : args[0].url,
          args[1],
        ),
    };
  }
  override restore(session: any) {
    return super.restore(this.port(session));
  }
  override list(session: any) {
    return super.list(this.port(session));
  }
  override install(
    session: any,
    source: Parameters<ExtensionOwner["install"]>[1],
    options?: Parameters<ExtensionOwner["install"]>[2],
  ) {
    return super.install(this.port(session), source, options);
  }
  override setEnabled(session: any, id: string, enabled: boolean) {
    return super.setEnabled(this.port(session), id, enabled);
  }
  override setPinned(session: any, id: string, pinned: boolean) {
    return super.setPinned(this.port(session), id, pinned);
  }
  override remove(session: any, id: string) {
    return super.remove(this.port(session), id);
  }
}
