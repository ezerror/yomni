import { app } from "electron";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Temporary, bounded development log. No commands, paths or terminal text are accepted.
let record:
  | ((stage: string, fields: Record<string, number>, at?: number) => void)
  | undefined;
export function traceTerminalResize(
  stage: string,
  fields: Record<string, number>,
) {
  record?.(stage, fields);
}
export function installTerminalResizeDiagnostics() {
  if (app.isPackaged || record) return;
  const file = join(
    app.getPath("userData"),
    "diagnostics",
    "terminal-resize.jsonl",
  );
  let pending: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let count = 0;
  let writing = false;
  const ready = mkdir(join(app.getPath("userData"), "diagnostics"), {
    recursive: true,
  }).then(() => writeFile(file, ""));
  void ready.catch(() => {});
  const flush = async () => {
    timer = undefined;
    if (writing) return;
    writing = true;
    const batch = pending;
    pending = [];
    try {
      await ready;
      await appendFile(file, batch.join(""));
    } catch {
      /* Diagnostics must not interrupt work. */
    } finally {
      writing = false;
      if (pending.length && !timer) timer = setTimeout(() => void flush(), 200);
    }
  };
  record = (stage, fields, at = performance.timeOrigin + performance.now()) => {
    if (
      count >= 50000 ||
      pending.length >= 2048 ||
      !/^[a-z.]{1,40}$/.test(stage)
    )
      return;
    const values: Record<string, number> = {};
    for (const [key, value] of Object.entries(fields).slice(0, 16))
      if (/^[a-zA-Z]{1,30}$/.test(key) && Number.isFinite(value))
        values[key] = value;
    pending.push(
      JSON.stringify({
        stage,
        at,
        receivedAt: performance.timeOrigin + performance.now(),
        ...values,
      }) + "\n",
    );
    count++;
    timer ??= setTimeout(() => void flush(), 200);
  };
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() !== "window") return;
    contents.on("console-message", (event) => {
      if (!event.message.startsWith("[pal-terminal-resize]")) return;
      const text = event.message.slice(21);
      if (text.length > 200000) return;
      try {
        const batch: unknown = JSON.parse(text);
        if (!Array.isArray(batch)) return;
        for (const value of batch.slice(0, 512))
          if (
            value &&
            typeof value.stage === "string" &&
            Number.isFinite(value.at) &&
            value.fields &&
            typeof value.fields === "object"
          )
            record?.(
              value.stage,
              { ...value.fields, renderer: contents.id },
              value.at,
            );
      } catch {
        /* Ignore malformed diagnostic batches. */
      }
    });
  });
}
