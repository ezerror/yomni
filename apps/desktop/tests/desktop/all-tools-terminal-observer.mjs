import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";

/** Install before importing Yomni's main entry. This only observes the test app. */
export async function installTerminalIpcObserver({ ipcMain, outputPath }) {
  await mkdir(dirname(outputPath), { recursive: true });
  const originalHandle = ipcMain.handle;
  const terminalPanels = new Map();
  let sequence = 0;
  let writes = Promise.resolve();
  let writeFailure;
  const record = (value) => {
    const line =
      JSON.stringify({
        at: Date.now(),
        monotonicMs: performance.now(),
        ...value,
      }) + "\n";
    writes = writes
      .then(() => appendFile(outputPath, line))
      .catch((error) => {
        writeFailure ??= error;
      });
  };
  const errorDetail = (error) => ({
    name: typeof error?.name === "string" ? error.name : undefined,
    code: typeof error?.code === "string" ? error.code : undefined,
    message: typeof error?.message === "string" ? error.message : String(error),
    stack: typeof error?.stack === "string" ? error.stack : undefined,
  });
  const terminalId = (resource) => {
    if (typeof resource !== "string") return undefined;
    try {
      const id = JSON.parse(resource)?.tabId;
      return typeof id === "string" ? id : undefined;
    } catch {
      return undefined;
    }
  };
  const describe = (channel, raw) => {
    if (!raw || typeof raw !== "object") return undefined;
    if (
      channel === "plugins:host-panel-open" &&
      raw.id === "yomni.terminal.panel"
    )
      return { operation: "open", terminalId: terminalId(raw.resource) };
    const command =
      channel === "plugins:host-panel-call" &&
      raw.operation === "yomni.command.execute"
        ? raw.input
        : channel === "yomni.ui.command.execute"
          ? raw
          : undefined;
    if (
      command?.id === "yomni.terminal.input" ||
      command?.id === "yomni.terminal.close"
    ) {
      const input = command.input;
      return {
        operation: raw.operation ?? "command.execute",
        command: command.id,
        terminalId: typeof input?.tabId === "string" ? input.tabId : undefined,
        // JSON encoding preserves ESC/control bytes without printing them to stdout.
        ...(command.id === "yomni.terminal.input" &&
        typeof input?.data === "string"
          ? { data: input.data }
          : {}),
      };
    }
    if (
      channel === "plugins:host-panel-call" &&
      terminalPanels.has(raw.token) &&
      ["close", "suspend", "resume", "terminal-attach"].includes(raw.operation)
    )
      return {
        operation: raw.operation,
        terminalId: terminalPanels.get(raw.token),
      };
    return undefined;
  };
  const observedHandle = function (channel, handler) {
    if (
      ![
        "plugins:host-panel-open",
        "plugins:host-panel-call",
        "yomni.ui.command.execute",
      ].includes(channel)
    )
      return Reflect.apply(originalHandle, this, [channel, handler]);
    return Reflect.apply(originalHandle, this, [
      channel,
      async function (event, ...args) {
        const raw = args[0];
        const detail = describe(channel, raw);
        if (!detail) return Reflect.apply(handler, this, [event, ...args]);
        const call = ++sequence;
        record({
          phase: "start",
          call,
          channel,
          senderId: event.sender?.id,
          ...detail,
        });
        try {
          const value = await Reflect.apply(handler, this, [event, ...args]);
          if (
            channel === "plugins:host-panel-open" &&
            typeof value?.token === "string"
          )
            terminalPanels.set(value.token, detail.terminalId);
          record({
            phase: "return",
            call,
            channel,
            ...detail,
            ...(typeof value?.status === "string"
              ? { status: value.status }
              : {}),
            ...(value?.status === "error"
              ? { error: errorDetail(value.error) }
              : {}),
          });
          return value;
        } catch (error) {
          record({
            phase: "throw",
            call,
            channel,
            ...detail,
            error: errorDetail(error),
          });
          throw error;
        }
      },
    ]);
  };
  ipcMain.handle = observedHandle;
  record({ phase: "installed" });
  return {
    async flush() {
      await writes;
      if (writeFailure) throw writeFailure;
    },
    async restore() {
      if (ipcMain.handle === observedHandle) ipcMain.handle = originalHandle;
      await writes;
      if (writeFailure) throw writeFailure;
    },
  };
}
