import { randomUUID } from "node:crypto";
import type { BrowserWindow, WebContents } from "electron";
import type {
  PluginSurfaceBounds,
  PluginUiRequest,
  ToolContext,
  WebPreviewState,
} from "@yomni/contracts";
import type {
  Surface,
  SurfaceService,
} from "../plugin-surfaces/surface-service";

/** Presentation adapter shared by legacy native frontends and host-rendered panels. */
export interface PageContainer {
  id: string;
  owner: string;
  projectId: string;
  parent: BrowserWindow;
  request: PluginUiRequest;
  persistentSession?: boolean | undefined;
  nativeHandlers?: { readonly browserExtensions?: string } | undefined;
  signal?: AbortSignal | undefined;
  view: { getVisible(): boolean };
  /** Panel activation is independent of hiding its guest viewport for a management view. */
  isActive?(): boolean;
  bounds(): Electron.Rectangle;
  scale(): number;
  assert(): void;
  send(state: WebPreviewState): void;
  tab(close: boolean, title?: string): void;
  prepare(resources: string[]): Promise<PageContainer[]>;
  legacy?: Surface;
}
interface HostContainer extends PageContainer {
  pendingTransfer?: boolean;
  token?: string;
  active: boolean;
  visible: boolean;
  release?: () => void;
}
export interface HostPageBinding {
  parent: BrowserWindow;
  owner: string;
  projectId: string;
  request: PluginUiRequest;
  persistentSession?: boolean | undefined;
  nativeHandlers?: { readonly browserExtensions?: string } | undefined;
  signal?: AbortSignal | undefined;
  assert(): void;
  release(): void;
}

/** Host bindings own authority and cleanup; no extra renderer is created as a native anchor. */
export class PageContainers {
  private legacyEntries = new WeakMap<Surface, PageContainer>();
  private hosts = new Map<string, HostContainer>();
  private tokens = new Map<
    string,
    { owner: HostContainer; active: boolean; binding: HostPageBinding }
  >();
  private windows = new WeakSet<BrowserWindow>();
  onLayout: (owner: PageContainer) => void = () => {};
  onClose: (owner: PageContainer) => void = () => {};
  constructor(private surfaces: SurfaceService) {
    surfaces.attach({
      layout: (entry) => {
        if (!("kind" in entry.request)) this.onLayout(this.wrap(entry));
      },
      close: (entry) => {
        if (!("kind" in entry.request)) this.onClose(this.wrap(entry));
      },
    });
  }
  wrap(entry: Surface): PageContainer {
    const cached = this.legacyEntries.get(entry);
    if (cached) return cached;
    if ("kind" in entry.request) throw new Error("Page panel required");
    const surfaces = this.surfaces;
    const owner: PageContainer = {
      id: entry.id,
      owner: entry.owner,
      projectId: entry.projectId,
      parent: entry.parent,
      get request() {
        return entry.request as PluginUiRequest;
      },
      persistentSession: entry.persistentSession,
      get nativeHandlers() {
        return surfaces.pageNativeScope(entry).descriptor?.nativeHandlers;
      },
      get signal() {
        return surfaces.pageNativeScope(entry).signal;
      },
      view: entry.view,
      bounds: () => entry.view.getBounds(),
      scale: () => 1,
      assert: () => {
        this.surfaces.nativeGuest(entry.view.webContents, "web-preview");
      },
      send: (state) => {
        if (!entry.view.webContents.isDestroyed())
          entry.view.webContents.send("yomni.frontend.web-changed", state);
      },
      tab: (close, title) => this.surfaces.pageTab(entry, close, title),
      prepare: async (resources) =>
        (await this.surfaces.preparePageTabs(entry, resources)).map((item) =>
          this.wrap(item),
        ),
      legacy: entry,
    };
    this.legacyEntries.set(entry, owner);
    return owner;
  }
  fromLegacy(sender: WebContents): PageContainer {
    return this.wrap(this.surfaces.nativeGuest(sender, "web-preview"));
  }
  private key(
    owner: Pick<PageContainer, "parent" | "owner" | "projectId" | "request">,
  ): string {
    return JSON.stringify([
      owner.parent.id,
      owner.owner,
      owner.projectId,
      owner.request.sessionId,
      owner.request.id,
      owner.request.resource ?? "",
    ]);
  }
  bind(token: string, binding: HostPageBinding): void {
    binding.assert();
    const key = this.key(binding);
    const prepared = [...this.hosts.values()].find(
      (item) => this.key(item) === key,
    );
    const owner = prepared ?? this.create(binding);
    owner.token = token;
    owner.active = true;
    owner.assert = binding.assert;
    owner.nativeHandlers = binding.nativeHandlers;
    owner.signal = binding.signal;
    this.tokens.set(token, { owner, active: true, binding });
  }
  get(token: string): PageContainer {
    const reference = this.tokens.get(token);
    if (!reference?.active) throw new Error("Browser panel unavailable");
    const owner = reference.owner;
    reference.binding.assert();
    owner.assert();
    return owner;
  }
  private create(
    binding: HostPageBinding,
    pendingTransfer = false,
  ): HostContainer {
    let owner: HostContainer;
    owner = {
      ...binding,
      id: randomUUID(),
      active: true,
      visible: false,
      pendingTransfer,
      view: {
        getVisible: () =>
          owner.active && owner.visible && !owner.parent.isDestroyed(),
      },
      scale: () => owner.parent.webContents.getZoomFactor(),
      isActive: () => owner.active && !owner.parent.isDestroyed(),
      bounds: () => {
        const { width, height } = owner.parent.getContentBounds(),
          scale = owner.scale();
        return { x: 0, y: 0, width: width / scale, height: height / scale };
      },
      send: (state) => {
        if (owner.token && !owner.parent.isDestroyed())
          owner.parent.webContents.send("plugins:host-panel-web", {
            token: owner.token,
            state,
          });
      },
      tab: (close, title) => {
        if (owner.parent.isDestroyed()) return;
        owner.parent.webContents.send(
          close ? "surfaces:close-panel" : "surfaces:open-panel",
          {
            id: owner.request.id,
            sessionId: owner.request.sessionId,
            projectId: owner.projectId,
            resource: owner.request.resource,
            title: title || "",
            nativeSurfaceId: owner.id,
          },
        );
        if (close) this.close(owner);
      },
      prepare: async (resources) => {
        owner.assert();
        if (
          new Set(resources).size !== resources.length ||
          resources.includes(owner.request.resource ?? "")
        )
          throw new Error("Distinct page resources required");
        const prepared: HostContainer[] = [];
        try {
          for (const resource of resources)
            prepared.push(
              this.create(
                {
                  ...binding,
                  request: { ...owner.request, resource },
                  release: () => {},
                },
                true,
              ),
            );
          return prepared;
        } catch (error) {
          for (const item of prepared) this.close(item);
          throw error;
        }
      },
    };
    this.hosts.set(owner.id, owner);
    this.surfaces.registerNativePanel(owner.id, owner.parent, () =>
      this.close(owner),
    );
    if (!this.windows.has(owner.parent)) {
      this.windows.add(owner.parent);
      owner.parent.once("closed", () => {
        for (const item of [...this.hosts.values()])
          if (item.parent === owner.parent) this.close(item);
      });
    }
    return owner;
  }
  layout(token: string, bounds: PluginSurfaceBounds): PageContainer {
    const owner = this.get(token) as HostContainer;
    owner.visible = bounds.visible;
    if (bounds.visible) owner.pendingTransfer = false;
    return owner;
  }
  suspend(token: string, active: boolean): void {
    const reference = this.tokens.get(token);
    if (!reference) return;
    const owner = reference.owner;
    reference.active = active;
    if (active) {
      owner.token = token;
      owner.assert = reference.binding.assert;
      owner.nativeHandlers = reference.binding.nativeHandlers;
      owner.signal = reference.binding.signal;
    } else if (owner.token !== token) return;
    owner.active = active;
    if (!active) owner.visible = false;
    this.onLayout(owner);
  }
  hide(token: string): void {
    const reference = this.tokens.get(token);
    if (!reference || reference.owner.token !== token) return;
    reference.owner.visible = false;
    this.onLayout(reference.owner);
  }
  release(token: string): void {
    const reference = this.tokens.get(token);
    if (!reference) return;
    this.tokens.delete(token);
    const remaining = [...this.tokens].filter(
      ([, item]) => item.owner === reference.owner,
    );
    if (!remaining.length) {
      if (reference.owner.pendingTransfer) {
        delete reference.owner.token;
        reference.owner.visible = false;
        reference.owner.active = false;
        this.onLayout(reference.owner);
      } else this.close(reference.owner);
      return;
    }
    if (reference.owner.token === token) {
      const next = remaining.find(([, item]) => item.active) ?? remaining[0]!;
      reference.owner.token = next[0];
      reference.owner.active = next[1].active;
      reference.owner.assert = next[1].binding.assert;
      reference.owner.nativeHandlers = next[1].binding.nativeHandlers;
      reference.owner.signal = next[1].binding.signal;
      this.onLayout(reference.owner);
    }
  }
  private close(owner: HostContainer): void {
    if (!this.hosts.delete(owner.id)) return;
    const references = [...this.tokens].filter(
      ([, item]) => item.owner === owner,
    );
    for (const [token] of references) this.tokens.delete(token);
    this.surfaces.unregisterNativePanel(owner.id);
    this.onClose(owner);
    for (const [, item] of references) item.binding.release();
  }
  async scope(owner: string, context: ToolContext): Promise<PageContainer[]> {
    const legacy = (await this.surfaces.pageScope(owner, context)).map(
      (entry) => this.wrap(entry),
    );
    const hosts = [...this.hosts.values()].filter(
      (entry) =>
        entry.owner === owner &&
        entry.projectId === context.projectId &&
        entry.request.sessionId === context.sessionId,
    );
    return [
      ...legacy,
      ...hosts.filter((entry) => {
        try {
          entry.assert();
          return true;
        } catch {
          return false;
        }
      }),
    ];
  }
}
