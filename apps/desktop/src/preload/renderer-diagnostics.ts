import { ipcRenderer } from "electron";
import { diagnosticError } from "@yomni/contracts";

// Observe without preventing the browser's own error reporting or recovery.
function report(
  operation: string,
  value: unknown,
  line?: number,
  column?: number,
) {
  try {
    const fields = diagnosticError(value);
    if (!fields.frames?.length && line)
      fields.frames = [String(line) + ":" + String(column ?? 0)];
    ipcRenderer.send("yomni.diagnostic.renderer", { operation, ...fields });
  } catch {
    // Navigating or closing a renderer may revoke the channel.
  }
}
window.addEventListener("error", (event) => {
  report(
    "renderer.error",
    event.error ?? event.message,
    event.lineno,
    event.colno,
  );
});
window.addEventListener("unhandledrejection", (event) =>
  report("renderer.rejection", event.reason),
);
