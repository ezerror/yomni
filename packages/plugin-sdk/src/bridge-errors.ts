import { reviveHostBridgeError } from "@anypal/contracts";

const facades = new WeakMap<object, object>();
const sources = new WeakMap<object, object>();

function promise(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function apiValue(value: unknown): value is object {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !ArrayBuffer.isView(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null) &&
    Object.keys(value).some(
      (key) => typeof Reflect.get(value, key) === "function",
    )
  );
}
function returned(value: unknown): unknown {
  return typeof value === "function" || apiValue(value)
    ? bridgeErrorApi(value)
    : value;
}

/** A facade over an API graph; successful data and callback arguments pass through. */
export function bridgeErrorApi<T extends object>(api: T): T {
  const existing = facades.get(api);
  if (existing) return existing as T;
  let facade: object;
  if (typeof api === "function") {
    facade = function (this: unknown, ...args: unknown[]) {
      try {
        const receiver =
          this && (typeof this === "object" || typeof this === "function")
            ? (sources.get(this as object) ?? this)
            : this;
        const value = Reflect.apply(api, receiver, args);
        return promise(value)
          ? value.then(returned, (error: unknown) => {
              throw reviveHostBridgeError(error);
            })
          : returned(value);
      } catch (error) {
        throw reviveHostBridgeError(error);
      }
    };
  } else {
    // contextBridge freezes raw objects. An empty target avoids violating its
    // nonconfigurable-property invariants when a function needs a facade.
    facade = new Proxy(
      {},
      {
        get(_target, key) {
          const value = Reflect.get(api, key, api);
          return typeof value === "function" || apiValue(value)
            ? bridgeErrorApi(value)
            : value;
        },
        ownKeys: () => Reflect.ownKeys(api),
        has: (_target, key) => Reflect.has(api, key),
        getOwnPropertyDescriptor(_target, key) {
          const descriptor = Reflect.getOwnPropertyDescriptor(api, key);
          if (!descriptor) return undefined;
          const value = Reflect.get(api, key, api);
          return {
            configurable: true,
            enumerable: descriptor.enumerable ?? false,
            writable: false,
            value:
              typeof value === "function" || apiValue(value)
                ? bridgeErrorApi(value)
                : value,
          };
        },
        set: () => false,
      },
    );
  }
  facades.set(api, facade);
  sources.set(facade, api);
  return facade as T;
}
