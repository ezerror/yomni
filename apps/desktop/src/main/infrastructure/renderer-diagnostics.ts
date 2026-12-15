import type { WebContents } from "electron";
import { diagnosticError } from "@yomni/contracts";
import type { DiagnosticLog } from "./diagnostic-log";

export function observeRenderer(
  contents: WebContents,
  log: DiagnosticLog,
  resolve: (
    contents: WebContents,
  ) => { owner: string; component: "application" | "plugin" } | undefined,
) {
  // Foreign pages, window titles, script URLs and console arguments are never copied.
  const target = () => {
    try {
      return resolve(contents);
    } catch {
      return undefined;
    }
  };
  contents.ipc.on("yomni.diagnostic.renderer", (event, data) => {
    const source = target();
    if (
      !source ||
      event.senderFrame !== contents.mainFrame ||
      !data ||
      !["renderer.error", "renderer.rejection"].includes(data.operation)
    )
      return;
    void log.record(source.owner, {
      component: source.component,
      operation: data.operation,
      level: "error",
      code: data.code,
      causes: data.causes,
      frames: data.frames,
      reason: data.reason,
      status: data.status,
      syscall: data.syscall,
    });
  });
  contents.on("console-message", (event) => {
    if (event.level !== "error" && !(log.verbose && event.level === "warning"))
      return;
    const source = target();
    const error = diagnosticError(event.message);
    void log.record(source?.owner ?? "desktop", {
      component: source?.component ?? "other",
      operation: /^Uncaught \(in promise\)/.test(event.message)
        ? "renderer.rejection"
        : "renderer.console",
      level: event.level === "error" ? "error" : "warn",
      ...error,
      frames: event.lineNumber ? [String(event.lineNumber) + ":0"] : [],
    });
  });
  contents.on("preload-error", (_event, _path, error) => {
    void log.record(target()?.owner ?? "desktop", {
      operation: "renderer.preload",
      component: "preload",
      level: "error",
      ...diagnosticError(error),
    });
  });
  contents.on("did-fail-load", (_event, code, _description, _url, main) => {
    const source = target();
    if (!main || !source || code === -3) return;
    void log.record(source.owner, {
      operation: "renderer.load",
      level: "error",
      component: source.component,
      exitCode: code,
    });
  });
  contents.on("unresponsive", () => {
    const source = target();
    void log.record(source?.owner ?? "desktop", {
      operation: "renderer.unresponsive",
      level: "error",
      component: source?.component ?? "other",
    });
  });
}
