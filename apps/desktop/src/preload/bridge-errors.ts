import { encodeHostBridgeError } from "@anypal/contracts";

function promise(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/** Only API values are copied. Ordinary successful data stays untouched. */
export function encodeBridgeApi<T extends object>(api: T): T {
  const facades = new WeakMap<object, object>();
  const sources = new WeakMap<object, object>();
  const apiValue = (value: unknown): value is object =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !ArrayBuffer.isView(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null) &&
    Object.keys(value).some(
      (key) => typeof Reflect.get(value, key) === "function",
    );
  const returned = (value: unknown): unknown =>
    typeof value === "function" || apiValue(value) ? wrap(value) : value;
  function wrap(value: object): object {
    const existing = facades.get(value);
    if (existing) return existing;
    let facade: object;
    if (typeof value === "function") {
      facade = function (this: unknown, ...args: unknown[]) {
        const receiver =
          this && (typeof this === "object" || typeof this === "function")
            ? (sources.get(this as object) ?? this)
            : this;
        // Keep synchronous operations (including callback registration/off)
        // synchronous. Electron's promise rejection path carries plain DTOs.
        const result = Reflect.apply(value, receiver, args);
        return promise(result)
          ? result.then(returned, (error: unknown) => {
              throw encodeHostBridgeError(error);
            })
          : returned(result);
      };
    } else {
      facade = {};
      facades.set(value, facade);
      sources.set(facade, value);
      for (const key of Object.keys(value))
        Reflect.set(facade, key, returned(Reflect.get(value, key, value)));
      return facade;
    }
    facades.set(value, facade);
    sources.set(facade, value);
    return facade;
  }
  return wrap(api) as T;
}
