import type { Client, ClientChannel } from "ssh2";

// Adapted from snow-app sshManager: single settlement, cancellation and late
// channel cleanup belong to the transport, not to individual plugin callers.
export class SshOperationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly sideEffect: "none" | "possible" = "none",
  ) {
    super(`[${code}] ${message}`);
    this.name = "SshOperationError";
  }
}

export function terminateChannel(channel?: ClientChannel, signal = "TERM") {
  if (channel && channel.listenerCount("error") === 0)
    channel.on("error", () => {});
  try {
    channel?.signal(signal);
  } catch {
    // A transport failure may already have destroyed the channel.
  }
  try {
    channel?.close();
  } catch {
    // Cleanup must not prevent callers from settling.
  }
}

export function openChannel(
  client: Client,
  start: (
    done: (error: Error | undefined, channel: ClientChannel) => void,
  ) => void,
  signal?: AbortSignal,
  timeoutMs = 20_000,
): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      client.removeListener("close", closed);
      client.removeListener("error", failed);
    };
    const failed = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const aborted = () =>
      failed(
        new SshOperationError(
          "SSH_OPERATION_CANCELLED",
          "远程操作已取消；进程是否终止尚未确认",
          "possible",
        ),
      );
    const closed = () =>
      failed(
        new SshOperationError(
          "SSH_CONNECTION_CLOSED",
          "SSH 连接在通道建立前断开；操作可能已执行",
          "possible",
        ),
      );
    if (signal?.aborted) {
      aborted();
      return;
    }
    signal?.addEventListener("abort", aborted, { once: true });
    client.once("close", closed);
    client.once("error", failed);
    timer = setTimeout(
      () =>
        failed(
          new SshOperationError(
            "SSH_CHANNEL_TIMED_OUT",
            "SSH 通道建立超时；操作可能已执行",
            "possible",
          ),
        ),
      timeoutMs,
    );
    try {
      start((error, channel) => {
        if (settled) {
          terminateChannel(channel);
          return;
        }
        if (error) {
          failed(error);
          return;
        }
        settled = true;
        cleanup();
        resolve(channel);
      });
    } catch (error) {
      failed(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
