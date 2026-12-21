import { cancellable } from "../lifecycle";
import { ServiceError } from "../service-channel";
import { randomUUID } from "node:crypto";
import type {
  PluginSlotRequest,
  PluginSlotSnapshot,
  PluginUiRequest,
  ToolContext,
} from "@yomni/contracts";
import type { CommandRegistry } from "../command-registry";
import type { SlotRegistry, SlotMatch } from "./slot-registry";
import {
  FrontendServiceBroker,
  type FrontendServiceSource,
} from "../frontend-service-broker";
type ServiceHandleSource = (
  owner: string,
  alias: string,
  scope?: import("@yomni/contracts").ServiceCallScope,
  binding?: import("@yomni/contracts").ServiceBinding,
) =>
  | import("@yomni/contracts").ServiceHandle
  | Promise<import("@yomni/contracts").ServiceHandle>;
interface Source {
  key: string;
  owner: string;
  context: ToolContext;
  request: PluginUiRequest;
  /** Server-only consumer policy; never accepted from serialized slot input. */
  accept?: (match: SlotMatch) => boolean;
  readOnly?: boolean;
}
interface Instance {
  source: Source;
  slot: string;
  context: Readonly<Record<string, unknown>>;
  revision: number;
  fingerprint: string;
  controller: AbortController;
  handles: Map<string, SlotMatch>;
  views: Map<string, PluginUiRequest>;
  contributors: Map<
    string,
    { source: Source; services: FrontendServiceSource }
  >;
  snapshot: PluginSlotSnapshot | undefined;
  cleanup: () => void;
}
/** One bound instance implementation for all transports and content modes. */
export class SlotInstanceService {
  private readonly instances = new Map<string, Instance>();
  private readonly frontendServices = new FrontendServiceBroker();
  constructor(
    private readonly registry: SlotRegistry,
    private readonly commands: CommandRegistry,
    private readonly resourceSignal?: (
      owner: string,
      context: import("@yomni/contracts").ToolContext,
    ) => AbortSignal,
    private readonly ui?: () => Pick<
      import("../ui-registry").UiRegistry,
      "request" | "unmount" | "actionChangesState"
    >,
    private readonly prepareContributions?: (
      slot: string,
    ) => Promise<void> | undefined,
    private readonly prepareCommandOwner?: (
      owner: string,
    ) => Promise<void> | undefined,
  ) {}
  private releaseViews(entry: Instance) {
    for (const request of entry.views.values())
      void this.ui?.()
        .unmount(request)
        .catch(() => {});
    entry.views.clear();
  }
  private get(source: Source, id: string): Instance {
    const entry = this.instances.get(id);
    if (
      !entry ||
      entry.source.key !== source.key ||
      entry.source.owner !== source.owner
    )
      throw new ServiceError("UNAVAILABLE", "Slot instance unavailable");
    entry.source.context.signal.throwIfAborted();
    // A trusted transport may rehydrate a running call's authoritative result.
    entry.source.request = source.request;
    if (source.accept) entry.source.accept = source.accept;
    entry.source.readOnly = source.readOnly === true;
    return entry;
  }
  private read(entry: Instance): PluginSlotSnapshot {
    const resolved = this.registry.resolve(
      entry.source.owner,
      entry.slot,
      entry.context,
      entry.source.context.projectId ?? "",
    );
    resolved.matches = resolved.matches.filter(
      (match) => entry.source.accept?.(match) ?? true,
    );
    const fingerprint = JSON.stringify([
      resolved.mode,
      resolved.diagnostics,
      resolved.matches.map((m) => [m.contribution.id, m.generation]),
    ]);
    if (fingerprint !== entry.fingerprint || !entry.snapshot) {
      entry.controller.abort(
        new ServiceError("CANCELLED", "Slot context changed"),
      );
      entry.controller = new AbortController();
      entry.fingerprint = fingerprint;
      this.releaseViews(entry);
      entry.handles.clear();
      entry.contributors.clear();
      ++entry.revision;
      entry.snapshot = {
        revision: entry.revision,
        mode: resolved.mode,
        context: structuredClone(entry.context),
        diagnostics: resolved.diagnostics,
        contributions: resolved.matches.map((match) => {
          const handle = randomUUID();
          entry.handles.set(handle, match);
          return {
            handle,
            id: match.contribution.id,
            owner: match.owner,
            content: structuredClone(match.contribution.content),
          };
        }),
      };
    }
    return structuredClone(entry.snapshot);
  }
  private dispose(id: string, entry: Instance): void {
    entry.controller.abort(new ServiceError("CANCELLED", "Slot disposed"));
    this.releaseViews(entry);
    entry.cleanup();
    this.instances.delete(id);
  }
  private contributor(
    entry: Instance,
    handle: string,
    match: SlotMatch,
    serviceHandle?: ServiceHandleSource,
  ) {
    let contributor = entry.contributors.get(handle);
    if (!contributor) {
      const context = {
        ...entry.source.context,
        signal: AbortSignal.any([
          entry.source.context.signal,
          entry.controller.signal,
          ...(this.resourceSignal
            ? [this.resourceSignal(match.owner, entry.source.context)]
            : []),
        ]),
      };
      const source: Source = {
        key: handle,
        owner: match.owner,
        context,
        request: entry.source.request,
        ...(entry.source.readOnly === undefined
          ? {}
          : { readOnly: entry.source.readOnly }),
      };
      contributor = {
        source,
        services: {
          key: source,
          signal: context.signal,
          scope: {
            ...(context.projectId ? { projectId: context.projectId } : {}),
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          },
          handle: (alias, binding, scope) => {
            if (!serviceHandle) throw new Error("Slot services unavailable");
            return serviceHandle(match.owner, alias, scope, binding);
          },
        },
      };
      entry.contributors.set(handle, contributor);
    }
    return contributor;
  }
  async call(
    source: Source,
    input: PluginSlotRequest,
    moduleSource: (owner: string, module: string) => Promise<string>,
    serviceHandle?: ServiceHandleSource,
  ): Promise<unknown> {
    if (input.operation === "mount") {
      source.context.signal.throwIfAborted();
      source = {
        ...source,
        context: {
          ...source.context,
          signal: AbortSignal.any([
            source.context.signal,
            ...(this.resourceSignal
              ? [this.resourceSignal(source.owner, source.context)]
              : []),
          ]),
        },
      };
      if (this.registry.owner(input.slot) === source.owner) {
        const preparing = this.prepareContributions?.(input.slot);
        if (preparing) {
          await cancellable(preparing, source.context.signal);
          source.context.signal.throwIfAborted();
        }
      }
      const id = randomUUID();
      const entry: Instance = {
        source,
        slot: input.slot,
        context: structuredClone(input.context),
        revision: 0,
        fingerprint: "",
        controller: new AbortController(),
        handles: new Map(),
        views: new Map(),
        contributors: new Map(),
        snapshot: undefined,
        cleanup: () => {},
      };
      const snapshot = this.read(entry);
      const abort = () => this.dispose(id, entry);
      source.context.signal.addEventListener("abort", abort, { once: true });
      const stop = this.registry.subscribe(() => {
        try {
          this.read(entry);
        } catch {
          this.dispose(id, entry);
        }
      });
      entry.cleanup = () => {
        stop();
        source.context.signal.removeEventListener("abort", abort);
      };
      this.instances.set(id, entry);
      // A preloading consumer immediately requests this one component. Keep
      // the same module admission, lifetime and revision checks as a later
      // request. Data slots and multi-provider lists remain demand loaded.
      const item = snapshot.contributions[0];
      if (
        input.preload &&
        snapshot.mode === "ui" &&
        snapshot.contributions.length === 1 &&
        item?.content.component
      ) {
        // If a module fails to load, the normal loader will handle its error.
        const module = await this.call(
          source,
          { operation: "module", mount: id, handle: item.handle },
          moduleSource,
          serviceHandle,
        ).catch(() => undefined);
        try {
          const current = this.read(this.get(source, id));
          if (module && current.revision === snapshot.revision)
            return {
              id,
              snapshot: current,
              initialModule: { handle: item.handle, module },
            };
          return { id, snapshot: current };
        } catch (error) {
          if (this.instances.get(id) === entry) this.dispose(id, entry);
          throw error;
        }
      }
      return { id, snapshot };
    }
    // The source lifetime or registry may have already released this instance.
    // Repeated cleanup is harmless; live instances still require their owner.
    if (input.operation === "dispose" && !this.instances.has(input.mount))
      return null;
    const entry = this.get(source, input.mount);
    if (input.operation === "dispose") {
      this.dispose(input.mount, entry);
      return null;
    }
    if (input.operation === "update") {
      entry.controller.abort(
        new ServiceError("CANCELLED", "Slot context changed"),
      );
      entry.handles.clear();
      entry.context = structuredClone(input.context);
      entry.snapshot = undefined;
      return this.read(entry);
    }
    const snapshot = this.read(entry);
    if (input.operation === "snapshot") return snapshot;
    const match = entry.handles.get(input.handle);
    if (!match)
      throw new ServiceError("UNAVAILABLE", "Stale slot contribution");
    const revision = entry.revision;
    const signal = AbortSignal.any([
      entry.source.context.signal,
      entry.controller.signal,
    ]);
    if (input.operation === "renderView") {
      const role = match.presentation?.role;
      const ui = this.ui?.();
      if (!role || !ui) throw new Error("Slot renderer unavailable");
      if (
        (role === "yomni.tool.approval" || role === "yomni.tool.result") &&
        (!entry.source.accept || !entry.source.request.tool)
      )
        throw new Error(
          "Tool presentation requires an authoritative tool binding",
        );
      if (
        input.action &&
        entry.source.readOnly &&
        ui.actionChangesState(match.contribution.id, input.action.id)
      )
        throw new Error("Read-only slot cannot execute a writing action");
      const bound = entry.source.request;
      const tool =
        entry.source.accept &&
        (role === "yomni.tool.approval" || role === "yomni.tool.result")
          ? bound.tool
          : undefined;
      const request: PluginUiRequest = {
        id: match.contribution.id,
        mountId: input.handle,
        sessionId: entry.source.context.sessionId,
        locale: bound.locale,
        ...(entry.source.context.projectId
          ? { projectId: entry.source.context.projectId }
          : {}),
        ...(tool
          ? {
              tool:
                role === "yomni.tool.approval"
                  ? { name: tool.name, input: tool.input }
                  : tool,
              ...(bound.toolCallId ? { toolCallId: bound.toolCallId } : {}),
              ...(bound.approvalId ? { approvalId: bound.approvalId } : {}),
            }
          : {}),
        ...(input.action ? { action: input.action } : {}),
      };
      const view = await ui.request(request, {
        ...entry.source.context,
        signal,
      });
      if (signal.aborted) {
        await ui.unmount(request);
        signal.throwIfAborted();
      }
      entry.views.set(input.handle, request);
      return view;
    }
    if (input.operation === "nested") {
      const contributor = this.contributor(
        entry,
        input.handle,
        match,
        serviceHandle,
      );
      return this.call(
        {
          ...contributor.source,
          request: entry.source.request,
          ...(entry.source.readOnly === undefined
            ? {}
            : { readOnly: entry.source.readOnly }),
        },
        input.request,
        moduleSource,
        serviceHandle,
      );
    }
    if (input.operation === "service") {
      const { services } = this.contributor(
        entry,
        input.handle,
        match,
        serviceHandle,
      );
      const request = input.request;
      switch (request.operation) {
        case "call":
          return this.frontendServices.call(services, request);
        case "open":
          return this.frontendServices.open(services, request);
        case "next":
          return this.frontendServices.next(services, request.id);
        case "close":
          this.frontendServices.close(services, request.id);
          return null;
      }
    }
    if (input.operation === "module") {
      if (snapshot.mode !== "ui")
        throw new Error("Data slots cannot load components");
      const descriptor = match.contribution.content.descriptor as
        | import("@yomni/contracts").PluginUiDescriptor
        | undefined;
      const toolRenderer =
        entry.source.accept &&
        entry.source.request.tool &&
        match.presentation &&
        ["yomni.tool.approval", "yomni.tool.result"].includes(
          match.presentation.role,
        ) &&
        descriptor?.hostRenderer;
      const component = (
        toolRenderer
          ? { module: toolRenderer, export: "default" }
          : match.contribution.content.component
      ) as { module?: unknown; export?: unknown } | undefined;
      if (
        !component ||
        typeof component.module !== "string" ||
        typeof component.export !== "string"
      )
        throw new Error("Invalid UI component reference");
      const source = await cancellable(
        moduleSource(match.owner, component.module),
        signal,
      );
      signal.throwIfAborted();
      this.read(entry);
      if (revision !== entry.revision)
        throw new ServiceError("CANCELLED", "Slot changed");
      return { source, export: component.export };
    }
    if (!(match.contribution.commands ?? []).includes(input.command))
      throw new Error("Command not admitted by contribution");
    const preparing = this.prepareCommandOwner?.(match.owner);
    if (preparing) {
      await cancellable(preparing, signal);
      signal.throwIfAborted();
      this.read(entry);
      if (entry.revision !== revision)
        throw new ServiceError("CANCELLED", "Slot changed");
    }
    if (
      (entry.source.readOnly || input.readOnly === true) &&
      !this.commands.bound(match.owner, input.command).readOnly
    )
      throw new Error("Read-only slot cannot execute a writing command");
    const { resource: _resource, ...request } = entry.source.request;
    const result = await this.commands.executeBound(
      match.owner,
      input.command,
      input.input,
      { ...entry.source.context, signal },
      request,
      match.contribution.commands ?? [],
    );
    signal.throwIfAborted();
    this.read(entry);
    if (entry.revision !== revision)
      throw new ServiceError("CANCELLED", "Slot changed");
    return result;
  }
}
