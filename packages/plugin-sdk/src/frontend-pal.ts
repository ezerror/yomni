import type { PluginFrontendApi } from "@anypal/contracts";

/** The page bridge owns identity and binding epochs; imports never select an owner. */
export const pal: PluginFrontendApi = new Proxy({} as PluginFrontendApi, {
  get(_target, property) {
    const api = (
      globalThis as typeof globalThis & { palPlugin?: PluginFrontendApi }
    ).palPlugin;
    if (!api) throw new Error("PAL frontend bridge is not ready");
    const value = Reflect.get(api, property);
    return typeof value === "function" ? value.bind(api) : value;
  },
  set() {
    throw new Error("PAL frontend API is read-only");
  },
});
