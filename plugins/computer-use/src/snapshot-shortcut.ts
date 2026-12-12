import type { PluginContext, ToolContext } from "@yomni/contracts";
import {
  GLOBAL_SHORTCUT_PERMISSION,
  GlobalShortcutsClient,
  type GlobalShortcutLease,
} from "@yomni/plugin-sdk/global-shortcuts";
import type { windowSnapshots } from "./window-snapshot";

const accelerator = "Control+Shift+F9";
export const shortcutCommand = "yomni.computer-use.snapshot-shortcut";
type Target = { pid: number; window_id: number; includeText: boolean };
interface Binding {
  projectId?: string | undefined;
  sessionId: string;
  target: Target;
  title: string;
  controller: AbortController;
  lease?: GlobalShortcutLease;
  capturing?: boolean;
  status?: string;
}

export function snapshotShortcut(
  host: PluginContext,
  snapshots: ReturnType<typeof windowSnapshots>,
) {
  let binding: Binding | undefined;
  const available = () =>
    !!host.services?.globalShortcuts &&
    host.grantedPermissions.has(GLOBAL_SHORTCUT_PERMISSION);
  function forget(projectId?: string, sessionId?: string) {
    const current = binding;
    if (
      !current ||
      (sessionId !== undefined &&
        (sessionId !== current.sessionId || projectId !== current.projectId))
    )
      return;
    binding = undefined;
    current.controller.abort();
    current.lease?.release();
    host.invalidateUi?.();
  }
  host.signal.addEventListener("abort", () => forget(), { once: true });

  function state(context: ToolContext) {
    const current = binding;
    const own =
      current &&
      current.sessionId === context.sessionId &&
      current.projectId === context.projectId;
    return {
      available: available(),
      keys: "Ctrl+Shift+F9",
      ...(own
        ? {
            target: current.target,
            title: current.title,
            status: current.status,
          }
        : {}),
      other: !!current && !own,
    };
  }
  async function configure(raw: unknown, context: ToolContext) {
    const input = raw as Target & { enabled: boolean };
    if (!input.enabled) {
      forget(context.projectId, context.sessionId);
      return state(context);
    }
    if (!available() || !host.services?.globalShortcuts || !context.sessionId)
      throw new Error("Enable global shortcuts in this conversation.");
    const window = (await snapshots.list(context)).find(
      (item) => item.pid === input.pid && item.window_id === input.window_id,
    );
    if (!window) throw new Error("Choose an open window.");
    context.signal.throwIfAborted();
    forget();
    const current: Binding = {
      projectId: context.projectId,
      sessionId: context.sessionId,
      controller: new AbortController(),
      target: {
        pid: window.pid,
        window_id: window.window_id,
        includeText: input.includeText === true,
      },
      title: window.title,
    };
    binding = current;
    try {
      const lease = await new GlobalShortcutsClient(
        host.services.globalShortcuts,
      ).register(
        {
          accelerator,
          async onPressed(signal) {
            if (binding !== current || signal.aborted || current.capturing)
              return;
            current.capturing = true;
            try {
              const result = await snapshots.capture(current.target, {
                projectId: current.projectId,
                sessionId: current.sessionId,
                runId: "",
                signal: AbortSignal.any([
                  signal,
                  current.controller.signal,
                  host.signal,
                ]),
              });
              current.status = result.status;
            } catch {
              current.status = "failed";
            } finally {
              current.capturing = false;
              if (binding === current) host.invalidateUi?.(current.sessionId);
            }
          },
        },
        {
          projectId: current.projectId,
          sessionId: current.sessionId,
          signal: current.controller.signal,
        },
      );
      if (binding !== current || lease.signal.aborted) {
        lease.release();
        throw new Error("Choose the window again.");
      }
      current.lease = lease;
      lease.signal.addEventListener(
        "abort",
        () => {
          if (binding === current) forget();
        },
        { once: true },
      );
      host.invalidateUi?.();
      return state(context);
    } catch (error) {
      if (binding === current) forget();
      throw error;
    }
  }
  return { available, state, configure, forget };
}
