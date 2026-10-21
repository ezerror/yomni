import { isRemotePath } from "@modera/plugin-sdk/workspace-path";
import {
  remoteTransport,
  type WorkspacePty,
} from "@modera/plugin-sdk/workspace-transport";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import * as pty from "node-pty";
import type { PluginTerminalPort } from "@modera/contracts";
import type { PluginService } from "../plugins/plugin-service";
import type {
  Surface,
  SurfaceService,
} from "../plugin-surfaces/surface-service";
import { detectTerminalOptions } from "./terminal-detection";

function childEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (
      ["NODE_ENV", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(
        key.toUpperCase(),
      )
    )
      delete env[key];
  return env;
}

interface Session {
  id: string;
  owner: Surface;
  process: pty.IPty | WorkspacePty;
}

export class TerminalService {
  private sessions = new Map<string, Session>();
  private closed = new WeakSet<Surface>();
  private creating = new WeakSet<Surface>();
  private disposed = false;
  private bindings = new Map<
    Surface,
    { id: string; port: PluginTerminalPort; dispose: () => void }
  >();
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
          surface.slot === "pal.ui.panel" &&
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
        for (const session of [...this.sessions.values()])
          if (session.owner === surface) this.closeSession(session);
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
    if ("kind" in surface.request || surface.slot !== "pal.ui.panel")
      throw new Error("Terminal panel required");
    const existing = this.bindings.get(surface);
    if (existing) return existing.port.snapshot();
    const workspacePath = await this.projectPath(
      surface.projectId,
      surface.request.sessionId,
    );
    if (this.surfaces.nativeGuest(sender, "terminal") !== surface)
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
          sender.send("pal.frontend.terminal-output", event);
      },
      (event) => {
        if (!sender.isDestroyed())
          sender.send("pal.frontend.terminal-exit", event);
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
  private owned(
    sender: WebContents,
    id?: string,
  ): { surface: Surface; session?: Session } {
    const surface = this.surfaces.nativeGuest(sender, "terminal");
    if (!id) return { surface };
    const session = this.sessions.get(id);
    if (!session || session.owner !== surface)
      throw new Error("Terminal session unavailable");
    return { surface, session };
  }
  async create(sender: WebContents, cols: number, rows: number) {
    const { surface } = this.owned(sender);
    const check = () => {
      if (
        this.disposed ||
        this.closed.has(surface) ||
        sender.isDestroyed() ||
        this.surfaces.nativeGuest(sender, "terminal") !== surface
      )
        throw new Error("Terminal surface closed or changed");
    };
    check();
    if (this.creating.has(surface))
      throw new Error("Terminal already starting");
    this.creating.add(surface);
    try {
      if (
        [...this.sessions.values()].filter((item) => item.owner === surface)
          .length >= 1
      )
        throw new Error("Terminal already running");
      if ("kind" in surface.request)
        throw new Error("Terminal conversation required");
      const cwd = await this.projectPath(
        surface.projectId,
        surface.request.sessionId,
      );
      check();
      const config = this.plugins.config.read(surface.owner, null).values;
      let shell =
        typeof config.integratedShell === "string"
          ? config.integratedShell.trim()
          : "auto";
      if (isRemotePath(cwd)) shell = "/bin/sh";
      if (!shell || shell === "auto")
        shell = (await detectTerminalOptions())[0]?.path ?? "";
      if (!shell) throw new Error("No terminal shell was detected");
      if (!isRemotePath(cwd) && (shell.includes("/") || shell.includes("\\")))
        await access(shell, constants.X_OK);
      const name = basename(shell).toLowerCase();
      const isWsl = name === "wsl.exe" || name === "wsl";
      const args = isWsl
        ? [
            ...(typeof config.wslDistribution === "string" &&
            config.wslDistribution.trim()
              ? ["--distribution", config.wslDistribution.trim()]
              : []),
            "--cd",
            cwd,
          ]
        : process.platform === "win32"
          ? name.includes("bash")
            ? ["--login"]
            : []
          : ["-l"];
      const inherited = childEnvironment();
      const env = Object.fromEntries(
        Object.entries(inherited).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      check();
      const processHandle = isRemotePath(cwd)
        ? await remoteTransport().pty(cwd, cols, rows)
        : pty.spawn(shell, args, {
            name: "xterm-256color",
            cols,
            rows,
            ...(!isWsl ? { cwd } : {}),
            env: { ...env, TERM: "xterm-256color" },
            useConpty: process.platform === "win32",
          });
      try {
        check();
      } catch (error) {
        try {
          processHandle.kill();
        } catch {
          /* already exited */
        }
        throw error;
      }
      const id = randomUUID();
      const session: Session = { id, owner: surface, process: processHandle };
      // The surface clears its view while node-pty can still deliver a final
      // data/exit event. Keep the WebContents reference so those callbacks never
      // dereference the already-disposed surface view.
      const webContents = surface.view.webContents;
      this.sessions.set(id, session);
      processHandle.onData((data) => {
        if (!webContents.isDestroyed())
          webContents.send("pal.frontend.terminal-output", { id, data });
      });
      processHandle.onExit(({ exitCode, signal }) => {
        this.sessions.delete(id);
        if (!webContents.isDestroyed())
          webContents.send("pal.frontend.terminal-exit", {
            id,
            exitCode,
            signal,
          });
      });
      return { id, shell, cwd };
    } finally {
      this.creating.delete(surface);
    }
  }
  write(sender: WebContents, id: string, data: string): void {
    const binding = this.bound(sender, id);
    if (binding) {
      binding.port.write(data);
      return;
    }
    this.owned(sender, id).session!.process.write(data);
  }
  resize(sender: WebContents, id: string, cols: number, rows: number): void {
    const binding = this.bound(sender, id);
    if (binding) {
      binding.port.resize(cols, rows);
      return;
    }
    const process = this.owned(sender, id).session!.process;
    const safeCols = Math.max(2, Math.floor(cols));
    const safeRows = Math.max(1, Math.floor(rows));
    if (process.cols === safeCols && process.rows === safeRows) return;
    process.resize(safeCols, safeRows);
  }
  close(sender: WebContents, id: string): void {
    if (this.bound(sender, id)) {
      this.detach(this.surfaces.nativeGuest(sender, "terminal"));
      return;
    }
    this.closeSession(this.owned(sender, id).session!);
  }
  private closeSession(session: Session): void {
    if (!this.sessions.delete(session.id)) return;
    try {
      session.process.kill();
    } catch {
      /* already exited */
    }
  }
  dispose(): void {
    this.disposed = true;
    for (const [surface, binding] of [...this.bindings]) {
      this.detach(surface);
      binding.port.close?.();
    }
    for (const session of [...this.sessions.values()])
      this.closeSession(session);
  }
}
