import type { WebContents } from "electron";
import type { PluginTerminalPort } from "@yomni/contracts";
import type { PluginService } from "../plugins/plugin-service";
import {
  terminalResourceBinding,
  type TerminalResourceBinding,
} from "./resource-binding";
import type {
  Surface,
  SurfaceService,
} from "../plugin-surfaces/surface-service";

export class TerminalService {
  private closed = new WeakSet<Surface>();
  private disposed = false;
  private bindings = new Map<
    Surface,
    { id: string; port: PluginTerminalPort; dispose: () => void }
  >();
  resourcePanels() {
    const panels = new Map<string, TerminalResourceBinding>();
    for (const [surface, binding] of this.bindings) {
      if (!binding.port.processId || "kind" in surface.request) continue;
      panels.set(
        binding.port.processId,
        terminalResourceBinding(
          surface.request,
          surface.owner,
          binding.id,
          surface.projectId,
        ),
      );
    }
    return panels;
  }
  nativeBindings(): readonly import("@yomni/contracts/ui-frames").NativeUiBinding[] {
    return [...this.bindings.keys()].map((surface) => ({
      owner: surface.owner,
      capability: "terminal",
      ...(surface.request.sessionId
        ? { sessionId: surface.request.sessionId }
        : {}),
      ...(surface.projectId && surface.projectId !== "independent"
        ? { projectId: surface.projectId }
        : {}),
    }));
  }
  constructor(
    private surfaces: SurfaceService,
    private plugins: PluginService,
    private projectPath: (
      id: string,
      sessionId: string,
    ) => string | Promise<string>,
  ) {
    surfaces.attach({
      layout() {},
      close: (surface) => {
        this.closed.add(surface);
        const binding = this.bindings.get(surface);
        this.detach(surface);
        if (binding) binding.port.close?.();
        else if (
          surface.slot === "yomni.ui.panel" &&
          !("kind" in surface.request) &&
          surface.workspacePath
        ) {
          // Closing before the renderer attaches must also release the allocated PTY.
          try {
            this.plugins
              .bindTerminal(surface.request, {
                sessionId: surface.request.sessionId,
                projectId: surface.projectId,
                workspacePath: surface.workspacePath,
                runId: "terminal-close",
                signal: new AbortController().signal,
              })
              .close?.();
          } catch {
            /* Not a terminal panel, or already revoked and cleaned by its scope. */
          }
        }
      },
    });
  }
  private detach(surface: Surface) {
    const binding = this.bindings.get(surface);
    if (!binding) return;
    this.bindings.delete(surface);
    binding.dispose();
  }
  async attach(sender: WebContents) {
    const surface = this.surfaces.nativeGuest(sender, "terminal");
    if ("kind" in surface.request || surface.slot !== "yomni.ui.panel")
      throw new Error("Terminal panel required");
    if (this.disposed || this.closed.has(surface))
      throw new Error("Terminal surface closed");
    const existing = this.bindings.get(surface);
    if (existing) return existing.port.snapshot();
    const workspacePath = await this.projectPath(
      surface.projectId,
      surface.request.sessionId,
    );
    if (
      this.disposed ||
      this.closed.has(surface) ||
      this.surfaces.nativeGuest(sender, "terminal") !== surface
    )
      throw new Error("Terminal surface changed");
    const concurrent = this.bindings.get(surface);
    if (concurrent) return concurrent.port.snapshot();
    const controller = new AbortController();
    const port = this.plugins.bindTerminal(surface.request, {
      sessionId: surface.request.sessionId,
      projectId: surface.projectId,
      workspacePath,
      runId: "terminal-stream",
      signal: controller.signal,
    });
    const snapshot = port.snapshot();
    const stop = port.subscribe(
      (event) => {
        if (!sender.isDestroyed())
          sender.send("yomni.frontend.terminal-output", event);
      },
      (event) => {
        if (!sender.isDestroyed())
          sender.send("yomni.frontend.terminal-exit", event);
      },
    );
    this.bindings.set(surface, {
      id: snapshot.id,
      port,
      dispose: () => {
        controller.abort();
        stop();
      },
    });
    return snapshot;
  }
  private bound(sender: WebContents, id: string) {
    const surface = this.surfaces.nativeGuest(sender, "terminal");
    const binding = this.bindings.get(surface);
    return binding?.id === id ? binding : undefined;
  }
  write(sender: WebContents, id: string, data: string): void {
    const binding = this.bound(sender, id);
    if (binding) {
      binding.port.write(data);
      return;
    }
    throw new Error("Terminal session unavailable");
  }
  resize(sender: WebContents, id: string, cols: number, rows: number): void {
    const binding = this.bound(sender, id);
    if (binding) {
      binding.port.resize(cols, rows);
      return;
    }
    throw new Error("Terminal session unavailable");
  }
  close(sender: WebContents, id: string): void {
    if (this.bound(sender, id)) {
      this.detach(this.surfaces.nativeGuest(sender, "terminal"));
      return;
    }
    throw new Error("Terminal session unavailable");
  }
  dispose(): void {
    this.disposed = true;
    for (const [surface, binding] of [...this.bindings]) {
      this.detach(surface);
      binding.port.close?.();
    }
  }
}
