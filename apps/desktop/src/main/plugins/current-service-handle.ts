import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";

/** Resolve a current declared handle at the start of each operation; never cache provider state. */
export function currentServiceHandle(
  resolve: () => ServiceHandle,
  admit?: (scope?: ServiceCallScope) => ServiceHandle | Promise<ServiceHandle>,
): ServiceHandle {
  async function* admittedStream(
    open: (handle: ServiceHandle) => AsyncIterableIterator<unknown>,
    scope?: ServiceCallScope,
  ) {
    const connection = admit!(scope);
    yield* open(connection instanceof Promise ? await connection : connection);
  }
  return {
    get apiVersion() {
      return resolve().apiVersion;
    },
    async call(method, input, scope) {
      const connection = admit ? admit(scope) : resolve();
      const handle =
        connection instanceof Promise ? await connection : connection;
      return handle.call(method, input, scope);
    },
    stream(method, input, scope) {
      return admit
        ? admittedStream((handle) => handle.stream(method, input, scope), scope)
        : resolve().stream(method, input, scope);
    },
    subscribe(event, scope) {
      return admit
        ? admittedStream((handle) => handle.subscribe(event, scope), scope)
        : resolve().subscribe(event, scope);
    },
  };
}
