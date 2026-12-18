import { slotBatchKind, slotReadBatchLimit } from "../shared/slot-reads";
import {
  unwrapHostResult,
  type HostResult,
  type PluginUiHostApi,
  type PluginUiView,
} from "@yomni/contracts";

type Input = Parameters<PluginUiHostApi["slotCall"]>[0];
type Request =
  | { channel: "plugins:slot-call"; input: Input }
  | { channel: "plugins:ui-request"; input: Parameters<PluginUiHostApi["uiRequest"]>[0] };
type Pending = Request & {
  resolve: (result: HostResult<unknown>) => void;
  reject: (reason: unknown) => void;
};

// A pull may wait indefinitely. Only combine dispatch, never wait for sibling replies.
export function createPluginCallers(
  ipc: Pick<Electron.IpcRenderer, "invoke" | "send" | "on">,
): Pick<PluginUiHostApi, "slotCall" | "uiRequest" | "uiUnmount"> {
  const waiting = new Map<string, Pending>();
  let queued: Pending[] = [];
  let listening = false;
  const single = ({ channel, input, resolve, reject }: Pending) => {
    ipc.invoke(channel, input).then(resolve, reject);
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
      return { id, input: item.input, channel: item.channel };
    });
    try {
      ipc.send("plugins:slot-reads", requests);
    } catch {
      // Serialization failed before dispatch. Isolate the offending input.
      for (const { id } of requests) waiting.delete(id);
      batch.forEach(single);
    }
  };
  // Pulls resume in separate Electron callbacks. A posted task collects the
  // already arriving siblings without imposing a timer on streaming data.
  let wake: MessageChannel | undefined;
  let posted = false;
  const post = () => {
    if (posted) return;
    if (!wake) {
      wake = new MessageChannel();
      wake.port1.onmessage = () => {
        posted = false;
        if (queued.length) flush();
      };
    }
    posted = true;
    wake.port2.postMessage(null);
  };
  function dispatch<T>(request: Request, kind?: "read" | "pull") {
    if (!kind) {
      if (queued.length) flush();
      return ipc.invoke(request.channel, request.input).then(unwrapHostResult<T>);
    }
    return new Promise<HostResult<unknown>>((resolve, reject) => {
      queued.push({ ...request, resolve, reject });
      if (queued.length === slotReadBatchLimit) flush();
      else if (kind === "pull") post();
      else if (!scheduled) {
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (queued.length) flush();
        });
      }
    }).then(result => unwrapHostResult(result as HostResult<T>));
  }
  let scheduled = false;
  return {
    slotCall: input => dispatch({ channel: "plugins:slot-call", input }, slotBatchKind(input.request)),
    uiRequest: input => dispatch<PluginUiView>(
      { channel: "plugins:ui-request", input },
      input.action ? undefined : "read",
    ),
    uiUnmount: input => {
      if (queued.length) flush();
      return ipc.invoke("plugins:ui-unmount", input);
    },
  };
}
