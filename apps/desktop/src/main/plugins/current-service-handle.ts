import type { ServiceHandle } from "@anypal/contracts/plugin";

/** Resolve a current declared handle at the start of each operation; never cache provider state. */
export function currentServiceHandle(
  resolve: () => ServiceHandle,
): ServiceHandle {
  return {
    get apiVersion() {
      return resolve().apiVersion;
    },
    async call(method, input, scope) {
      return resolve().call(method, input, scope);
    },
    stream(method, input, scope) {
      return resolve().stream(method, input, scope);
    },
    subscribe(event, scope) {
      return resolve().subscribe(event, scope);
    },
  };
}
