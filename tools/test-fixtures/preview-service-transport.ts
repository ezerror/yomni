import type {
  FrontendServiceCallRequest,
  FrontendServiceOpenRequest,
  FrontendServiceOptions,
  FrontendServiceTransport,
} from "@anypal/contracts/frontend-services";

/** Browser previews mock the public clone protocol, never the former desktop business API. */
export function previewServiceTransport(
  call: (request: FrontendServiceCallRequest) => unknown | Promise<unknown>,
  events: (
    request: FrontendServiceOpenRequest,
  ) => AsyncIterable<unknown> = async function* () {},
): FrontendServiceTransport {
  const channels = new Map<string, AsyncIterator<unknown>>();
  return {
    call: async <T>(
      alias: string,
      method: string,
      input: unknown,
      options?: FrontendServiceOptions,
    ) => (await call({ alias, method, input, ...options })) as T,
    async open(request) {
      const iterator =
        request.kind === "call"
          ? (async function* () {
              yield await call(request);
            })()
          : events(request)[Symbol.asyncIterator]();
      const id = crypto.randomUUID();
      channels.set(id, iterator);
      return { id };
    },
    async next(id) {
      const iterator = channels.get(id);
      if (!iterator) return { done: true };
      const result = await iterator.next();
      if (result.done) {
        channels.delete(id);
        return { done: true };
      }
      return { done: false, value: result.value };
    },
    async close(id) {
      const iterator = channels.get(id);
      channels.delete(id);
      await iterator?.return?.();
    },
  };
}
