import { TaskGateway } from "@yomni/plugin-host";
import type { PublicSource } from "./source";
export type { PublicSource } from "./source";
import { BrowserWindow, dialog, webContents } from "electron";
import {
  InteractionService,
  cancellable,
  type PluginRuntime,
} from "@yomni/plugin-host";
import { z } from "zod";
import {
  isInteractionPresenterCommand,
  publicCommandId,
} from "@yomni/contracts";
const text = z.string().min(1).max(4000);
const action = z
  .object({
    id: z.string().min(1).max(100),
    title: z.string().min(1).max(120),
    command: z.string().min(1).max(120),
    input: z.unknown(),
  })
  .strict();
const message = z
  .object({
    key: z.string().min(1).max(120).optional(),
    text,
    level: z
      .enum(["info", "success", "warning", "error", "loading"])
      .optional(),
    actions: z.array(action).max(8).optional(),
  })
  .strict();
const dialogInput = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().max(400).optional(),
    content: z.string().max(4000).optional(),
    confirmText: z.string().max(60).optional(),
    tone: z.literal("danger").optional(),
    label: z.string().max(200).optional(),
    initialValue: z.string().max(4000).optional(),
  })
  .strict();
const idInput = z.object({ id: z.string().min(1).max(200) }).strict();
/** Desktop adapter: all callers arrive with a host-resolved source, never an owner from input. */
export class PublicCapabilityService {
  private readonly taskGateway: TaskGateway;
  private accountController = new AbortController();
  get accountSignal() {
    return this.accountController.signal;
  }
  /** Native capabilities use the same task state, cancellation and presentation as plugins. */
  async runHostTask(
    title: string,
    run: (context: import("@yomni/contracts").TaskContext) => Promise<void>,
  ): Promise<void> {
    const signal = this.accountSignal;
    const id = this.runtime.tasks.start({
      owner: "yomni.host",
      title,
      scope: "project",
      binding: {},
      signal,
      run,
    });
    // Keep the caller pending until cancellation has finished cleaning up its resources.
    await this.runtime.tasks.result(id);
  }
  reset() {
    this.accountController.abort(new Error("Account changed"));
    this.accountController = new AbortController();
    this.taskGateway.reset();
  }
  private readonly windowControllers = new Map<number, AbortController>();
  windowSignal(window: BrowserWindow) {
    let controller = this.windowControllers.get(window.id);
    if (!controller) {
      controller = new AbortController();
      this.windowControllers.set(window.id, controller);
      const selected = controller;
      window.once("closed", () => {
        selected.abort(new Error("Source window closed"));
        this.windowControllers.delete(window.id);
      });
    }
    return controller.signal;
  }
  private readonly pickers = new Set<number>();
  private readonly windows = new Map<number, InteractionService>();
  private readonly presentationListeners = new Map<number, Set<() => void>>();
  /** The native adapter binds the actual invoking window before selecting this event source. */
  subscribe(window: BrowserWindow, listener: () => void): () => void {
    this.interactions(window);
    let listeners = this.presentationListeners.get(window.id);
    if (!listeners) {
      listeners = new Set();
      this.presentationListeners.set(window.id, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.presentationListeners.delete(window.id);
    };
  }

  constructor(private readonly runtime: PluginRuntime) {
    this.taskGateway = new TaskGateway(runtime);
  }
  private interactions(window: BrowserWindow) {
    let service = this.windows.get(window.id);
    if (!service) {
      const notify = () => {
        if (!window.isDestroyed()) {
          window.webContents.send("public:changed");
          for (const listener of this.presentationListeners.get(window.id) ??
            []) {
            try {
              listener();
            } catch (error) {
              console.warn("Platform interaction listener failed", error);
            }
          }
          for (const guest of webContents.getAllWebContents())
            if (!guest.isDestroyed()) guest.send("yomni.frontend.changed");
        }
      };
      const current = new InteractionService(notify);
      service = current;
      this.windows.set(window.id, current);
      // The renderer may retain DOM focus while its native window is hidden.
      // Re-read the existing queue on native focus, without recreating the
      // request or treating a focus change as consent.
      const onFocus = () => {
        if (
          current
            .list()
            .some(({ kind }) => kind !== "toast" && kind !== "message")
        )
          notify();
      };
      window.on("focus", onFocus);
      window.once("closed", () => {
        window.off("focus", onFocus);
        this.windows.delete(window.id);
        this.presentationListeners.delete(window.id);
      });
    }
    return service;
  }
  list(window: BrowserWindow) {
    return this.interactions(window)
      .list()
      .filter((i) => !i.viewId);
  }
  providerApproval(
    window: BrowserWindow,
    signal: AbortSignal,
    input: import("@yomni/contracts").DialogInput & {
      choices: readonly import("@yomni/contracts").ApprovalChoice[];
    },
  ) {
    return this.interactions(window).dialog(
      {
        id: "host.provider-approval",
        owner: "yomni.host",
        label: "",
        signal,
        visible: () => !window.isDestroyed() && window.isFocused(),
      },
      "approval",
      input,
    );
  }
  providerDenied(window: BrowserWindow, text: string): void {
    this.interactions(window).show(
      {
        id: "host.provider-approval",
        owner: "yomni.host",
        label: "",
        signal: AbortSignal.any([
          this.accountSignal,
          this.windowSignal(window),
        ]),
        visible: () => !window.isDestroyed(),
      },
      "toast",
      { text, level: "info" },
    );
  }
  respond(window: BrowserWindow, id: string, value: boolean | string | null) {
    this.interactions(window).respond(id, value);
  }
  async action(window: BrowserWindow, id: string, name: string) {
    const selected = this.interactions(window).action(id, name);
    const source = selected.source as PublicSource;
    await this.runtime.commands.executeBound(
      source.owner,
      selected.action.command,
      selected.action.input,
      { ...source.context, signal: source.signal },
      source.request,
      source.allowed ?? [selected.action.command],
      0,
      undefined,
      source.commandAuthority,
    );
  }
  async call(
    source: PublicSource,
    operation: string,
    input: unknown,
  ): Promise<unknown> {
    source.signal.throwIfAborted();
    if (JSON.stringify(input ?? null).length > 2100000)
      throw new Error("Public request too large");
    const capability = `yomni.${operation.split(".")[0]}`;
    if (
      !isInteractionPresenterCommand(publicCommandId(operation)) &&
      !source.admits(capability)
    )
      throw new Error("Undeclared host capability: " + capability);
    if (operation.startsWith("tasks."))
      return this.taskGateway.call(source, operation, input);
    const window = source.window;
    if (!window || window.isDestroyed())
      throw new Error("Source window unavailable");
    const service = this.interactions(window);
    if (operation === "interaction.list")
      return service
        .list()
        .filter((i) => i.owner === source.owner && i.viewId === source.viewId);
    if (
      operation === "interaction.respond" ||
      operation === "interaction.action"
    ) {
      const v = z
        .object({
          id: z.string().max(200),
          value: z
            .union([z.boolean(), z.string().max(4000), z.null()])
            .optional(),
          action: z.string().max(100).optional(),
        })
        .strict()
        .parse(input);
      if (
        !service
          .list()
          .some(
            (i) =>
              i.id === v.id &&
              i.owner === source.owner &&
              i.viewId === source.viewId,
          )
      )
        throw new Error("Interaction unavailable");
      if (operation === "interaction.respond")
        service.respond(v.id, v.value ?? null);
      else await this.action(window, v.id, v.action ?? "");
      return;
    }

    if (operation === "toast.show") {
      const value = message
        .omit({ actions: true })
        .extend({
          level: z.enum(["info", "success", "warning", "error"]).optional(),
          durationMs: z.number().int().min(500).max(15000).optional(),
        })
        .parse(input);
      return service.show(
        source,
        "toast",
        value as import("@yomni/contracts").MessageInput & {
          durationMs?: number;
        },
      );
    }
    if (operation === "message.show")
      return service.show(
        source,
        "message",
        message.parse(input) as import("@yomni/contracts").MessageInput,
      );
    if (operation === "interaction.close") {
      service.close(source, idInput.parse(input).id);
      return;
    }
    if (operation === "message.update") {
      const v = z
        .object({ id: z.string(), patch: message.partial() })
        .strict()
        .parse(input);
      service.update(
        source,
        v.id,
        v.patch as Partial<import("@yomni/contracts").MessageInput>,
      );
      return;
    }
    if (operation.startsWith("dialog.")) {
      const kind = z
        .enum(["alert", "confirm", "prompt"])
        .parse(operation.slice(7));
      const value = await service.dialog(
        source,
        kind,
        dialogInput.parse(input) as import("@yomni/contracts").DialogInput,
      );
      return kind === "confirm"
        ? value === true
        : kind === "alert"
          ? undefined
          : value;
    }
    if (operation.startsWith("picker.")) {
      const kind = z.enum(["directory", "files"]).parse(operation.slice(7));
      const value = z
        .object({
          title: z.string().max(200).optional(),
          multiple: z.boolean().optional(),
        })
        .strict()
        .parse(input);
      if (!source.visible()) throw new Error("Picker source inactive");
      if (this.pickers.has(window.id)) throw new Error("Picker already open");
      this.pickers.add(window.id);
      const picking = dialog
        .showOpenDialog(window, {
          ...(value.title ? { title: value.title } : {}),
          properties:
            kind === "directory"
              ? ["openDirectory"]
              : value.multiple
                ? ["openFile", "multiSelections"]
                : ["openFile"],
        })
        .finally(() => this.pickers.delete(window.id));
      try {
        const result = await cancellable(picking, source.signal);
        if (result.canceled) return null;
        return kind === "directory"
          ? (result.filePaths[0] ?? null)
          : result.filePaths;
      } catch (error) {
        if (source.signal.aborted) return null;
        throw error;
      }
    }
    throw new Error("Unknown public operation");
  }
}
