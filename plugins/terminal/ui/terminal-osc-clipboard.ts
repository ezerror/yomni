const maxClipboardPayloadLength = 128 * 1024;

export function terminalOscClipboardText(data: string): string | undefined {
  const separator = data.indexOf(";");
  if (separator < 0 || !/^[cpqs0-7]*$/.test(data.slice(0, separator))) return;
  const payload = data.slice(separator + 1);
  if (!payload || payload === "?" || payload.length > maxClipboardPayloadLength) return;
  try {
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes) || undefined;
  } catch {
    return;
  }
}

export function createTerminalOscClipboard(options: {
  enabled(): boolean;
  replaying(): boolean;
  write(text: string): Promise<void>;
  blocked(): void;
  failed(): void;
}) {
  let notified = false;
  let scheduled = false;
  let pending: string | undefined;
  async function flush() {
    scheduled = false;
    const text = pending;
    pending = undefined;
    if (text === undefined || !options.enabled()) return;
    try {
      await options.write(text);
    } catch {
      options.failed();
    }
  }
  return (data: string): boolean => {
    // xterm parses retained bytes again on attachment and on recovery.
    if (options.replaying()) return true;
    const text = terminalOscClipboardText(data);
    if (text === undefined) return true;
    if (!options.enabled()) {
      if (!notified) options.blocked();
      notified = true;
      return true;
    }
    notified = false;
    pending = text;
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => void flush());
    }
    return true;
  };
}
