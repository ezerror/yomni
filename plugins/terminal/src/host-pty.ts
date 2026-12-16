import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import type { PluginContext } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type { ProcessSnapshot } from "@yomni/plugin-sdk/desktop";

import { TerminalReplayBuffer } from "./terminal-replay-buffer";
import { notifyTerminalListeners } from "./terminal-listeners";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;

export interface HostPty {
  processId: string;
  pid: number;
  remoteConnection?(): object | undefined;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  pauseOutput?(): (() => void) | undefined;
  kill(): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
}
/** Terminal business state observes the host resource; it never owns a raw PTY. */
export async function createHostPty(
  host: DomainPluginContext,
  context: ToolContext,
  input: {
    executable: string;
    args: string[];
    env?: Readonly<Record<string, string | null>>;
    cwd: string;
    cols: number;
    rows: number;
  },
): Promise<HostPty> {
  const commands = host.command?.(context);
  if (!commands || !host.processPort)
    throw new Error("Host process commands unavailable");
  const resource = (await commands.execute("yomni.process.start", {
    ...input,
    mode: "pty",
    scope: "session",
  })) as ProcessSnapshot;
  let port;
  const stop = () =>
    commands
      .execute("yomni.process.stop", { processId: resource.processId })
      .catch(() => {});
  try {
    port = host.processPort(context, resource.processId);
  } catch (error) {
    await stop();
    throw error;
  }
  const data = new Set<(data: string) => void>();
  const exits = new Set<(event: { exitCode: number }) => void>();
  let pending: TerminalReplayBuffer | undefined = new TerminalReplayBuffer();
  let cursor = 0;
  let closed = false;
  let ended: number | undefined;
  let unsubscribe: (() => void) | undefined;
  const detach = () => {
    const dispose = unsubscribe;
    unsubscribe = undefined;
    dispose?.();
  };
  const deliverExit = () => {
    if (closed || pending || ended === undefined) return;
    const exitCode = ended;
    notifyTerminalListeners(exits, (listener) => listener({ exitCode }));
    exits.clear();
  };
  const flush = () => {
    if (closed) return;
    if (pending) {
      const text = pending.replay();
      pending = undefined;
      if (text) notifyTerminalListeners(data, (listener) => listener(text));
    }
    deliverExit();
  };
  const kill = () => {
    if (closed) return;
    closed = true;
    pending = undefined;
    data.clear();
    exits.clear();
    try {
      detach();
    } finally {
      if (port.close) port.close();
      else void stop();
    }
  };
  try {
    context.signal.throwIfAborted();
    host.signal.throwIfAborted();
    // The synchronous snapshot is authoritative through nextCursor. Buffer
    // the live tail until control installs both listeners after its await.
    let beforeSnapshot: Array<{ offset: number; data: string }> | undefined =
      [];
    const append = (value: string, offset = cursor) => {
      const text = value.slice(Math.max(0, cursor - offset));
      if (!text) return;
      cursor = offset + value.length;
      if (pending) pending.append(text);
      else notifyTerminalListeners(data, (listener) => listener(text));
    };
    unsubscribe = port.subscribe(
      (event) => {
        if (closed || ended !== undefined) return;
        if (beforeSnapshot) {
          if (event.offset !== undefined)
            beforeSnapshot.push({ data: event.data, offset: event.offset });
        } else append(event.data, event.offset);
      },
      (event) => {
        if (closed || ended !== undefined) return;
        ended = event.exitCode;
        detach();
        deliverExit();
      },
    );
    const initial = port.snapshot();
    cursor = initial.nextCursor;
    pending.append(initial.raw);
    for (const event of beforeSnapshot) append(event.data, event.offset);
    beforeSnapshot = undefined;
    if (!initial.alive) ended ??= initial.exitCode ?? -1;
    if (ended !== undefined) detach();
    context.signal.throwIfAborted();
  } catch (error) {
    try {
      kill();
    } catch {
      await stop();
    }
    throw error;
  }
  return {
    processId: resource.processId,
    pid: resource.pid ?? 0,
    remoteConnection: () => port.remoteConnection?.(),
    write: (value) => {
      if (closed || ended !== undefined)
        throw new Error("Terminal process has exited");
      port.write(value);
    },
    resize: (cols, rows) => {
      if (!closed && ended === undefined) port.resize(cols, rows);
    },
    pauseOutput: () =>
      closed || ended !== undefined ? undefined : port.pauseOutput?.(),
    kill,
    onData: (listener) => {
      if (!closed) data.add(listener);
      if (pending) queueMicrotask(flush);
      return {
        dispose: () => {
          data.delete(listener);
        },
      };
    },
    onExit: (listener) => {
      if (!closed) exits.add(listener);
      if (pending || ended !== undefined) queueMicrotask(flush);
      return {
        dispose: () => {
          exits.delete(listener);
        },
      };
    },
  };
}
