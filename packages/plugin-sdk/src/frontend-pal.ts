import type { PluginFrontendApi } from "@anypal/contracts";
import { bridgeErrorApi } from "./bridge-errors";

const methods = new WeakMap<object, (...args: unknown[]) => unknown>();

/** The page bridge owns identity and binding epochs; imports never select an owner. */
export const pal: PluginFrontendApi = new Proxy({} as PluginFrontendApi, {
  get(_target, property) {
    const api = (
      globalThis as typeof globalThis & { palPlugin?: PluginFrontendApi }
    ).palPlugin;
    if (!api) throw new Error("PAL frontend bridge is not ready");
    const facade = bridgeErrorApi(api);
    const value = Reflect.get(facade, property);
    if (typeof value !== "function") return value;
    let method = methods.get(value);
    if (!method) {
      method = (...args) => Reflect.apply(value, facade, args);
      methods.set(value, method);
    }
    return method;
  },
  set() {
    throw new Error("PAL frontend API is read-only");
  },
});
