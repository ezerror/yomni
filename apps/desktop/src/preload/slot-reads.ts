import { isBatchableSlotRequest, slotReadBatchLimit } from "../shared/slot-reads";
import {
  unwrapHostResult,
  type HostResult,
  type PluginUiHostApi,
} from "@yomni/contracts";

type Input = Parameters<PluginUiHostApi["slotCall"]>[0];
type Pending = {
  input: Input;
  resolve: (result: HostResult<unknown>) => void;
  reject: (reason: unknown) => void;
};

// A pull may wait indefinitely. Only combine dispatch, never wait for sibling replies.
export function createSlotCaller(
  ipc: Pick<Electron.IpcRenderer, "invoke" | "send" | "on">,
): PluginUiHostApi["slotCall"] {
  const waiting = new Map<string, Pending>();
  let queued: Pending[] = [];
  let listening = false;
  const single = ({ input, resolve, reject }: Pending) => {
    ipc.invoke("plugins:slot-call", input).then(resolve, reject);
  };
  const flush = () => {
    const batch = queued;
    queued = [];
    if (batch.length < 2) {
      if (batch[0]) single(batch[0]);
      return;
    }
    if (!listening) {
      listening = true;
      const settle = (id: string, result: HostResult<unknown>) => {
        const item = waiting.get(id);
        if (!item) return;
        waiting.delete(id);
        item.resolve(result);
      };
      ipc.on("plugins:slot-read-result", (_event, id, result) => settle(id, result));
      ipc.on(
        "plugins:slot-read-results",
        (_event, replies: { id: string; result: HostResult<unknown> }[]) => {
          for (const { id, result } of replies) settle(id, result);
        },
      );
    }
    const requests = batch.map((item) => {
      const id = crypto.randomUUID();
      waiting.set(id, item);
      return { id, input: item.input };
    });
    try {
      ipc.send("plugins:slot-reads", requests);
    } catch {
      // Serialization failed before dispatch. Isolate the offending input.
      for (const { id } of requests) waiting.delete(id);
      batch.forEach(single);
    }
  };
  return async (input) => {
    if (!isBatchableSlotRequest(input.request)) {
      if (queued.length) flush();
      return unwrapHostResult(await ipc.invoke("plugins:slot-call", input));
    }
    return new Promise<HostResult<unknown>>((resolve, reject) => {
      queued.push({ input, resolve, reject });
      if (queued.length === 1) queueMicrotask(flush);
      if (queued.length === slotReadBatchLimit) flush();
    }).then(unwrapHostResult);
  };
}
