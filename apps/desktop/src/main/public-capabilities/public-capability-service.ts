import { TaskGateway } from "./task-gateway";
import type { PublicSource } from "./source";
export type { PublicSource } from "./source";
import { BrowserWindow, dialog, webContents } from "electron";
import {
  InteractionService,
  cancellable,
  type PluginRuntime,
} from "@anypal/plugin-host";
import { z } from "zod";
import {
  isInteractionPresenterCommand,
  publicCommandId,
} from "@anypal/contracts";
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
  private readonly pendingNotifications = new Map<
    string,
    { owner: string; release(): void }
  >();
  private accountController = new AbortController();
  get accountSignal() {
    return this.accountController.signal;
  }
  /** Native capabilities use the same task state, cancellation and presentation as plugins. */
  async runHostTask(
    title: string,
    run: (context: import("@anypal/contracts").TaskContext) => Promise<void>,
  ): Promise<void> {
    const signal = this.accountSignal;
    const id = this.runtime.tasks.start({
      owner: "pal.host",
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
  constructor(
    private readonly runtime: PluginRuntime,
    notify: (
      owner: string,
      label: string,
      input: import("@anypal/contracts").NotificationInput,
      projectId?: string,
    ) => Promise<unknown>,
    private readonly notifications: () =>
      | import("../notifications/notification-service").NotificationService
      | undefined,
  ) {
    this.taskGateway = new TaskGateway(runtime, notify);
  }
  private interactions(window: BrowserWindow) {
    let service = this.windows.get(window.id);
    if (!service) {
      service = new InteractionService(() => {
        if (!window.isDestroyed()) {
          window.webContents.send("public:changed");
          for (const guest of webContents.getAllWebContents())
            if (!guest.isDestroyed()) guest.send("pal.frontend.changed");
        }
      });
      this.windows.set(window.id, service);
      window.once("closed", () => this.windows.delete(window.id));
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
    input: import("@anypal/contracts").DialogInput & {
      choices: readonly import("@anypal/contracts").ApprovalChoice[];
    },
  ) {
    return this.interactions(window).dialog(
      {
        id: "host.provider-approval",
        owner: "pal.host",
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
        owner: "pal.host",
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
    const capability = `pal.${operation.split(".")[0]}`;
    if (
      !isInteractionPresenterCommand(publicCommandId(operation)) &&
      !source.admits(capability)
    )
      throw new Error("Undeclared host capability: " + capability);
    if (operation.startsWith("tasks."))
      return this.taskGateway.call(source, operation, input);
    if (operation === "notification.publish") {
      const notifications = this.notifications();
      if (!notifications) throw new Error("Notifications unavailable");
      const value = input as import("@anypal/contracts").NotificationInput;
      const result = await notifications.publish(
        source.owner,
        source.label,
        value,
        source.context.projectId,
      );
      this.pendingNotifications.get(result.id)?.release();
      if (value.pending) {
        const release = () => {
          source.signal.removeEventListener("abort", aborted);
          if (this.pendingNotifications.get(result.id) === record)
            this.pendingNotifications.delete(result.id);
        };
        const record = { owner: source.owner, release };
        const aborted = () => {
          if (this.pendingNotifications.get(result.id) !== record) return;
          release();
          // Host cleanup only closes this source's pending state; it cannot edit content or republish.
          void notifications
            .update(
              source.owner,
              result.id,
              { pending: false },
              source.context.projectId,
            )
            .catch((error) =>
              console.warn("[Pending notification cleanup]", error),
            );
        };
        this.pendingNotifications.set(result.id, record);
        source.signal.addEventListener("abort", aborted, { once: true });
        if (source.signal.aborted) aborted();
      }
      return result;
    }
    if (operation === "notification.update") {
      const v = z
        .object({
          id: z.string().uuid(),
          patch: z
            .object({
              title: z.string().max(200).optional(),
              body: z.string().max(4000).optional(),
              pending: z.boolean().optional(),
            })
            .strict(),
        })
        .strict()
        .parse(input);
      const notifications = this.notifications();
      if (!notifications) throw new Error("Notifications unavailable");
      await notifications.update(
        source.owner,
        v.id,
        JSON.parse(JSON.stringify(v.patch)),
        source.context.projectId,
      );
      if (
        v.patch.pending === false &&
        this.pendingNotifications.get(v.id)?.owner === source.owner
      )
        this.pendingNotifications.get(v.id)?.release();
      return;
    }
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
        value as import("@anypal/contracts").MessageInput & {
          durationMs?: number;
        },
      );
    }
    if (operation === "message.show")
      return service.show(
        source,
        "message",
        message.parse(input) as import("@anypal/contracts").MessageInput,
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
        v.patch as Partial<import("@anypal/contracts").MessageInput>,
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
        dialogInput.parse(input) as import("@anypal/contracts").DialogInput,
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
