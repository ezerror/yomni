import type {
  PluginDesktopActivity,
  PluginDesktopWindowOptions,
  RunEvent,
} from "@modera/contracts";

export function validateDesktopWindow(value: PluginDesktopWindowOptions): void {
  if (
    !value ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(value.id) ||
    typeof value.title !== "string" ||
    value.title.length > 200 ||
    typeof value.html !== "string" ||
    value.html.length > 12 * 1024 * 1024 ||
    !Number.isInteger(value.width) ||
    !Number.isInteger(value.height) ||
    value.width < 64 ||
    value.height < 64 ||
    value.width > 1024 ||
    value.height > 1024
  )
    throw new Error("Invalid desktop window options");
}

export function validateDesktopMessage(
  value: unknown,
  limit = 1024 * 1024,
): void {
  const json = JSON.stringify(value);
  if (json === undefined || json.length > limit)
    throw new Error("Desktop window message exceeds limit");
}

export function desktopDocument(html: string): string {
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html,body{margin:0;background:transparent!important;overflow:hidden}</style>${html}`;
}

/** Aggregate concurrent runs without exposing their text, identities or tools. */
export class DesktopActivityState {
  private readonly runs = new Map<
    string,
    { inputs: Set<string>; children: boolean }
  >();
  private terminal: PluginDesktopActivity = "idle";
  accept(event: RunEvent): PluginDesktopActivity {
    if (event.type === "run.started") {
      this.runs.set(event.runId, { inputs: new Set(), children: false });
      this.terminal = "idle";
    } else if (event.type === "run.input.wait") {
      const run = this.runs.get(event.runId);
      if (event.waiting) run?.inputs.add(event.toolCallId);
      else run?.inputs.delete(event.toolCallId);
    } else if (event.type === "run.delegation.wait") {
      const run = this.runs.get(event.runId);
      if (run) run.children = event.waiting;
    } else if (
      ["run.completed", "run.failed", "run.cancelled"].includes(event.type)
    ) {
      this.runs.delete(event.runId);
      this.terminal =
        event.type === "run.failed"
          ? "failed"
          : event.type === "run.completed"
            ? "review"
            : "idle";
    }
    if ([...this.runs.values()].some((run) => run.inputs.size))
      return "waiting";
    if (this.runs.size) return "running";
    return this.terminal;
  }
}
