import { conversationPageContext } from "./conversation-page-context";
import { randomUUID } from "node:crypto";
import { stat } from "@anypal/plugin-sdk/workspace-fs";
import { isAbsolute, join } from "@anypal/plugin-sdk/workspace-path";
import { GuestPageView } from "../web-preview/guest-page-view";
import { guestPageHost } from "../web-preview/guest-page-host";
import { bindSurfaceParent } from "./parent-listeners";
import {
  BrowserWindow,
  app,
  WebContentsView,
  dialog,
  clipboard,
  type WebContents,
} from "electron";
import type {
  PluginUiRequest,
  PluginSettingsRequest,
  PluginUiView,
  PluginSurfaceBounds,
  PluginSurfaceSnapshot,
  PluginTerminalPort,
} from "@anypal/contracts";
import {
  isPublicCommand,
  publicCommandOperation,
  isFrontendCommand,
} from "@anypal/contracts";
import type { PluginService } from "../plugins/plugin-service";
import type { ConversationService } from "../services/conversation-service";
import {
  createFrontendView,
  replaceDevelopmentFrontendAssets,
} from "./create-frontend-view";
import { ResizeGuideService } from "./resize-guide";
import { redactHistory } from "../services/history-redaction";
import { NativeConversationRequests } from "./native-conversation-requests";
import { ComposerStartJournal } from "./composer-start-journal";
import {
  modelDefaultEffort,
  modelEfforts,
  modelLabel,
} from "@anypal/model-catalog";
import { composerDraftBindingSchema } from "./composer-draft-binding-policy";
import { PanelBinding } from "./panel-binding";
import { cancellable, FrontendServiceBroker } from "@anypal/plugin-host";
import type {
  FrontendServiceCallRequest,
  FrontendServiceOpenRequest,
} from "@anypal/contracts/frontend-services";
import { localizeMetadata } from "@anypal/contracts";

// Ordinary page snapshots/actions can be expensive and must have bounded queues.
// Terminal output uses a stream; terminal input uses registered commands.
const UI_REQUESTS_PER_SECOND = 20;
const UI_MAX_QUEUED_REQUESTS = 64;

export interface Surface {
  publicController?: AbortController;
  workspacePath?: string | undefined;
  panelBinding?: PanelBinding;
  panelGroup?: string;
  cachedAt?: number;
  pickedWorkspaceDirectories?: Set<string>;
  /** No plugin code is loaded in the control view; actual frontend is an opaque frame. */
  composerFrame?: boolean;
  composerBindings?: Map<
    string,
    import("@anypal/contracts").NativeComposerDraftBinding
  >;
  composerFocusSequence?: number;
  conversation?: import("@anypal/contracts").ConversationViewState;
  visible?: boolean;
  disposeVisibility?: () => void;
  stage?: import("@anypal/contracts").ConversationStageState;
  id: string;
  parent: BrowserWindow;
  view: WebContentsView | GuestPageView;
  request: PluginUiRequest | PluginSettingsRequest;
  owner: string;
  projectId: string;
  slot: string;
  persistentSession?: boolean;
  pendingNativeMount?: boolean;
  startNativeFrontend?: () => void;
  ready?: boolean;
  accent?: string;
  themeSignature?: string;
  themeRevision?: number;
  themeRetry?: ReturnType<typeof setTimeout> | undefined;
  themeRetryCount?: number;
  themeReady?: boolean;
  themePendingSignature?: string;
  pendingBounds?: PluginSurfaceBounds;
  presenting?: boolean;
  requestTail?: Promise<void>;
  queuedRequests?: number;
  lastCall: number;
  calls: number;
  lastPong: number;
  unresponsiveSince?: number;
}
/** UI guests have their own renderer/session. Only this service owns native view geometry and IPC bindings. */
export class SurfaceService {
  private servicesBroker: FrontendServiceBroker | undefined;
  private get frontendServices(): FrontendServiceBroker {
    return (this.servicesBroker ??= new FrontendServiceBroker());
  }
  private readonly serviceNavigation = new WeakSet<WebContents>();
  registerHostCommands(
    owner: string,
    commands: readonly import("@anypal/contracts").PluginCommandContribution[],
  ) {
    this.plugins.registerHostCommands(owner, commands);
  }
  commandOwner(sender: WebContents): string {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.parent.isDestroyed() || sender.isDestroyed())
      throw new Error("Frontend unavailable");
    return entry.owner;
  }
  async executeRegisteredHostCommand(
    sender: WebContents,
    id: string,
    input: unknown,
    epoch: number,
  ) {
    const source = await this.publicCommandSource(sender, epoch);
    return this.plugins.sourceCommand(source, id, input);
  }
  private nativePanels = new Map<
    string,
    { parent: BrowserWindow; close(): void }
  >();
  registerNativePanel(
    id: string,
    parent: BrowserWindow,
    close: () => void,
  ): void {
    this.nativePanels.set(id, { parent, close });
  }
  unregisterNativePanel(id: string): void {
    this.nativePanels.delete(id);
  }
  private nativeRequests = new NativeConversationRequests();
  reloadDevelopmentViews(owners: readonly string[]): void {
    for (const entry of this.entries.values()) {
      if (!owners.includes(entry.owner) || entry.view.webContents.isDestroyed())
        continue;
      const settings = "kind" in entry.request;
      const descriptor = settings
        ? this.plugins
            .settingsList(entry.projectId || null)
            .find((item) => item.id === entry.request.id)
        : this.plugins
            .uiList(entry.projectId)
            .find((item) => item.id === entry.request.id);
      if (!descriptor?.frontend) continue;
      replaceDevelopmentFrontendAssets(
        entry.owner,
        entry.projectId,
        this.plugins.frontend(
          entry.owner,
          entry.projectId,
          descriptor.frontend,
          settings,
        ),
      );
      entry.view.webContents.reloadIgnoringCache();
    }
  }

  private frontendChanged(entry: Surface): void {
    if (entry.panelBinding?.active === false) return;
    if (entry.composerFrame) {
      if (!entry.parent.isDestroyed())
        entry.parent.webContents.send("surfaces:frontend-changed", entry.id);
    } else entry.view.webContents.send("pal.frontend.changed");
  }
  private composerWorkbench(parent: BrowserWindow, id: string): Surface {
    const entry = this.owned(parent, id);
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    if (
      !entry.composerFrame ||
      "kind" in entry.request ||
      !descriptor?.conversationView?.nativeComposer ||
      !descriptor.conversationView.nativeRequests ||
      descriptor.conversationView.placement !== "workbench" ||
      !this.plugins.canReadHistory(entry.owner, entry.projectId) ||
      entry.view.webContents.isDestroyed()
    )
      throw new Error("Native composer frame unavailable");
    return entry;
  }
  async composerWorkbenchCall(
    parent: BrowserWindow,
    id: string,
    call: import("@anypal/contracts").ComposerWorkbenchCall,
  ): Promise<unknown> {
    const entry = this.composerWorkbench(parent, id);
    if (entry.visible === false)
      throw new Error("Native composer frame hidden");
    const sender = entry.view.webContents;
    switch (call.kind) {
      case "ready":
        this.ready(sender);
        return;
      case "snapshot":
        return this.invoke(sender);
      case "action":
        return this.invoke(sender, {
          id: call.id,
          ...(call.value !== undefined ? { value: call.value } : {}),
        });
      case "focusDraft":
        return this.focusComposerDraft(sender, call.input);
      case "focusMessage":
        return this.focusConversationMessage(
          sender,
          call.messageId,
          call.sessionId,
          call.mode ?? "open",
        );
      case "requestConversation":
        return this.requestConversation(sender, call.input);
      case "uploadMaterials":
        return this.uploadMaterials(sender, call.files);
      case "resolveMaterials":
        return this.resolveMaterials(sender, call.ids);
      case "extractMaterial":
        return this.extractMaterial(sender, call.id);
      case "extractAttachment":
        return this.extractConversationAttachment(
          sender,
          call.sessionId,
          call.messageId,
          call.attachmentId,
        );
    }
  }
  async focusComposerDraft(
    sender: WebContents,
    input: import("@anypal/contracts").NativeComposerDraftInput,
  ): Promise<void> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || "kind" in entry.request)
      throw new Error("Native composer workbench unavailable");
    const sourceRequest = entry.request;
    const sequence = (entry.composerFocusSequence =
      (entry.composerFocusSequence ?? 0) + 1);
    const valid = () => {
      const descriptor = this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find(
          (item) => item.id === sourceRequest.id && item.owner === entry.owner,
        );
      if (
        this.entries.get(entry.id) !== entry ||
        entry.composerFocusSequence !== sequence ||
        entry.request !== sourceRequest ||
        entry.visible === false ||
        entry.parent.isDestroyed() ||
        sender.isDestroyed() ||
        descriptor?.conversationView?.placement !== "workbench" ||
        !descriptor.conversationView.nativeRequests ||
        !this.plugins.canReadHistory(entry.owner, entry.projectId)
      )
        throw new Error("Native composer workbench unavailable");
    };
    valid();
    const read = async () => {
      const view = await this.requestUi({
        ...sourceRequest,
        projectId: entry.projectId,
      });
      valid();
      const draft = view.conversationView?.composerDrafts?.find(
        (item) => item.id === input.draftId,
      );
      if (
        view.conversationView?.workspaceKey !== input.workspaceKey ||
        !draft ||
        draft.revision !== input.revision
      )
        throw new Error("Composer draft changed; refresh and retry");
      if (
        !this.plugins
          .composerList(entry.projectId)
          .some(
            (provider) =>
              provider.id === draft.reference.providerId &&
              provider.owner === entry.owner,
          )
      )
        throw new Error("Composer draft reference outside plugin scope");
      if (
        draft.consumedReferences?.some(
          (reference) =>
            !this.plugins
              .composerList(entry.projectId)
              .some(
                (provider) =>
                  provider.id === reference.providerId &&
                  provider.owner === entry.owner,
              ),
        )
      )
        throw new Error("Consumed draft reference outside plugin scope");
      return draft;
    };
    const draft = await read(),
      current = await read();
    if (JSON.stringify(draft) !== JSON.stringify(current))
      throw new Error("Composer draft changed; refresh and retry");
    valid();
    const binding = {
      ...input,
      projectId: entry.projectId,
      workbenchId: sourceRequest.id,
      surfaceId: entry.id,
      reference: current.reference,
      ...(current.consumedReferences
        ? { consumedReferences: current.consumedReferences }
        : {}),
    } satisfies import("@anypal/contracts").NativeComposerDraftBinding;
    (entry.composerBindings ??= new Map()).set(
      input.draftId,
      structuredClone(binding),
    );
    entry.parent.webContents.send("surfaces:focus-composer-draft", binding);
  }
  private async validateComposerStartup(parent: BrowserWindow, raw: unknown) {
    const binding = composerDraftBindingSchema.parse(
      raw,
    ) as import("@anypal/contracts").NativeComposerDraftBinding;
    const entry = this.composerWorkbench(parent, binding.surfaceId);
    const valid = () => {
      const providers = this.plugins.composerList(entry.projectId);
      const available = (providerId: string) =>
        providers.some(
          (provider) =>
            provider.id === providerId && provider.owner === entry.owner,
        );
      if (
        entry.visible === false ||
        entry.parent.isDestroyed() ||
        binding.projectId !== entry.projectId ||
        binding.workbenchId !== entry.request.id ||
        this.composerWorkbench(parent, binding.surfaceId) !== entry ||
        JSON.stringify(entry.composerBindings?.get(binding.draftId)) !==
          JSON.stringify(binding) ||
        !available(binding.reference.providerId) ||
        binding.consumedReferences?.some(
          (reference) => !available(reference.providerId),
        )
      )
        throw new Error("Composer startup binding changed");
    };
    valid();
    const view = await this.requestUi({ ...entry.request });
    valid();
    const draft = view.conversationView?.composerDrafts?.find(
      (draft) => draft.id === binding.draftId,
    );
    if (
      view.conversationView?.workspaceKey !== binding.workspaceKey ||
      !draft ||
      draft.revision !== binding.revision ||
      JSON.stringify(draft.reference) !== JSON.stringify(binding.reference)
    )
      throw new Error("Composer startup draft changed");
    if (
      JSON.stringify(draft.consumedReferences ?? []) !==
      JSON.stringify(binding.consumedReferences ?? [])
    )
      throw new Error("Composer startup consumed references changed");
    return {
      binding,
      entry,
      scope: {
        owner: entry.owner,
        projectId: entry.projectId,
        workbenchId: binding.workbenchId,
        workspaceKey: binding.workspaceKey,
        draftId: binding.draftId,
        revision: binding.revision,
      },
    };
  }
  async startComposerDraft(
    parent: BrowserWindow,
    raw: unknown,
    projectId: string,
    workbenchId: string | undefined,
    execute: () => Promise<{ sessionId: string; runId: string }>,
  ) {
    if (!this.composerStartJournal)
      throw new Error("Composer startup journal unavailable");
    const { binding, scope } = await this.validateComposerStartup(parent, raw);
    if (
      projectId !== scope.projectId ||
      (workbenchId !== undefined && workbenchId !== scope.workbenchId)
    )
      throw new Error("Composer startup execution scope changed");
    return this.composerStartJournal.start(
      scope,
      async () => {
        await this.validateComposerStartup(parent, binding);
      },
      async () => {
        const started = await execute();
        const conversation = await this.conversations.get(
          started.sessionId as import("@anypal/contracts").SessionId,
        );
        const messageId = conversation?.run?.startMessageId;
        if (
          !conversation ||
          conversation.projectId !== scope.projectId ||
          conversation.deletedAt ||
          conversation.run?.runId !== started.runId ||
          !messageId ||
          !conversation.messages.some(
            (message) =>
              message.id === messageId &&
              message.role === "user" &&
              message.contextMode === "compiled",
          )
        )
          throw new Error(
            "Exact native startup receipt unavailable; do not resend",
          );
        return { ...started, messageId };
      },
    );
  }
  async composerDraftReceipt(parent: BrowserWindow, raw: unknown) {
    if (!this.composerStartJournal)
      throw new Error("Composer startup journal unavailable");
    const { scope } = await this.validateComposerStartup(parent, raw);
    const record = await this.composerStartJournal.lookup(scope);
    await this.validateComposerStartup(parent, raw);
    if (record && record.revision !== scope.revision)
      throw new Error(
        "Draft sources changed after startup; inspect native conversations without resending",
      );
    return record;
  }
  async commitComposerDraft(
    parent: BrowserWindow,
    binding: import("@anypal/contracts").NativeComposerDraftBinding,
    started: { sessionId: string; runId: string },
  ): Promise<import("@anypal/contracts").NativeConversationReceipt> {
    const entry = this.composerWorkbench(parent, binding.surfaceId);
    const validate = () => {
      if (
        this.composerWorkbench(parent, binding.surfaceId) !== entry ||
        JSON.stringify(entry.composerBindings?.get(binding.draftId)) !==
          JSON.stringify(binding)
      )
        throw new Error("Composer draft binding changed");
      const descriptor = this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find(
          (item) =>
            item.id === binding.workbenchId && item.owner === entry.owner,
        );
      if (!descriptor?.conversationView?.draftCommitAction)
        throw new Error("Composer draft commit action unavailable");
      return descriptor.conversationView.draftCommitAction;
    };
    validate();
    const record = this.composerStartJournal
      ? await this.composerStartJournal.lookup({
          owner: entry.owner,
          projectId: entry.projectId,
          workbenchId: binding.workbenchId,
          workspaceKey: binding.workspaceKey,
          draftId: binding.draftId,
          revision: binding.revision,
        })
      : undefined;
    validate();
    if (
      this.composerStartJournal &&
      (!record?.receipt ||
        record.revision !== binding.revision ||
        record.receipt.sessionId !== started.sessionId ||
        record.receipt.runId !== started.runId)
    )
      throw new Error(
        "Authoritative draft startup receipt unavailable; do not resend",
      );
    const conversation = await this.conversations.get(
      started.sessionId as import("@anypal/contracts").SessionId,
    );
    const messageId =
      record?.receipt?.messageId ?? conversation?.run?.startMessageId;
    if (
      !conversation ||
      conversation.projectId !== entry.projectId ||
      conversation.deletedAt ||
      (!record?.receipt && conversation.run?.runId !== started.runId) ||
      !messageId ||
      !conversation.messages.some(
        (message) =>
          message.id === messageId &&
          message.role === "user" &&
          message.contextMode === "compiled",
      )
    )
      throw new Error(
        "Exact native draft startup receipt unavailable; do not resend",
      );
    const action = validate();
    await this.invoke(entry.view.webContents, {
      id: action,
      value: JSON.stringify({
        canvasId: binding.workspaceKey,
        draftId: binding.draftId,
        revision: binding.revision,
        sessionId: started.sessionId,
        messageId,
      }),
    });
    validate();
    entry.composerBindings?.delete(binding.draftId);
    return { ...started, messageId };
  }
  async requestConversation(
    sender: WebContents,
    input: import("@anypal/contracts").NativeConversationInput,
  ): Promise<import("@anypal/contracts").NativeConversationReceipt> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || "kind" in entry.request)
      throw new Error("Native conversation workbench unavailable");
    const sourceRequest = entry.request;
    const initialDescriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    if (
      entry.visible === false ||
      entry.parent.isDestroyed() ||
      initialDescriptor?.conversationView?.placement !== "workbench" ||
      !initialDescriptor.conversationView.nativeRequests ||
      !this.plugins.canReadHistory(entry.owner, entry.projectId)
    )
      throw new Error("Native conversation workbench unavailable");
    if (
      input.workspacePath &&
      (!isAbsolute(input.workspacePath) ||
        !(await stat(input.workspacePath).catch(() => null))?.isDirectory())
    )
      throw new Error("Workspace directory is unavailable");
    if (
      input.workspacePath &&
      !entry.pickedWorkspaceDirectories?.has(input.workspacePath)
    ) {
      const confirmation = await dialog.showMessageBox(entry.parent, {
        type: "question",
        buttons: ["取消", "允许本次会话"],
        defaultId: 0,
        cancelId: 0,
        title: "确认画布工作目录",
        message: "允许画布会话使用此工作目录？",
        detail: input.workspacePath,
      });
      if (confirmation.response !== 1)
        throw new Error("Workspace directory was not authorized");
      (entry.pickedWorkspaceDirectories ??= new Set()).add(input.workspacePath);
    }
    if (input.workspaceGuard === "allow") {
      const profileId = input.modelId?.split("::", 1)[0];
      const profile = (await this.modelCatalog?.())?.find(
        (item) => item.id === profileId && item.enabled,
      );
      if (profile?.connection?.kind !== "agent")
        throw new Error("Direct execution is only available for Agent models");
      const confirmation = await dialog.showMessageBox(entry.parent, {
        type: "warning",
        buttons: ["取消", "允许本次执行"],
        defaultId: 0,
        cancelId: 0,
        title: "确认画布执行权限",
        message: "允许本次画布会话在所选目录之外直接执行操作？",
        detail:
          "这会为本次 Agent 执行放行工具权限请求；Codex 还会关闭工作区沙箱。请仅在信任当前请求时允许。",
      });
      if (confirmation.response !== 1)
        throw new Error("Workspace permission was not granted");
    }
    const validateScope = () => {
      const descriptor = this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find(
          (item) => item.id === entry.request.id && item.owner === entry.owner,
        );
      if (
        this.entries.get(entry.id) !== entry ||
        entry.visible === false ||
        entry.parent.isDestroyed() ||
        descriptor?.conversationView?.placement !== "workbench" ||
        !descriptor.conversationView.nativeRequests ||
        !this.plugins.canReadHistory(entry.owner, entry.projectId)
      )
        throw new Error("Native conversation workbench unavailable");
      if (
        input.sourceMaterial &&
        (!descriptor.conversationView.materials || !this.attachmentFiles)
      )
        throw new Error("Native material source unavailable");
      const providers = this.plugins.composerList(entry.projectId);
      if (
        input.references.some(
          (reference) =>
            !providers.some(
              (provider) =>
                provider.id === reference.providerId &&
                provider.owner === entry.owner,
            ),
        )
      )
        throw new Error("Native conversation reference outside plugin scope");
    };
    const validate = async () => {
      validateScope();
      if (input.sourceMaterial) {
        const source = await this.attachmentFiles!.extractMaterial(
          { owner: entry.owner, projectId: entry.projectId },
          input.sourceMaterial.id,
        );
        if (source.revision !== input.sourceMaterial.revision)
          throw new Error(
            "Material source changed; reopen the reader before asking",
          );
        validateScope();
      }
      const view = await this.requestUi({
        id: sourceRequest.id,
        projectId: entry.projectId,
        sessionId: sourceRequest.sessionId,
        locale: sourceRequest.locale,
      });
      validateScope();
      if (view.conversationView?.workspaceKey !== input.workspaceKey)
        throw new Error("Native conversation workspace changed");
    };
    const workspacePath = input.workspacePath;
    const receipt = await this.nativeRequests.request(
      entry.parent.id,
      {
        ...input,
        ...(workspacePath ? { workspacePath } : {}),
        projectId: entry.projectId,
        workbenchId: entry.request.id,
      },
      validate,
      (request) =>
        entry.parent.webContents.send("surfaces:conversation-request", request),
    );
    if (!receipt)
      throw new Error(
        "Native conversation startup identity unavailable; do not automatically retry",
      );
    return receipt;
  }
  async pickWorkspaceDirectory(sender: WebContents): Promise<string | null> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (
      !entry ||
      "kind" in entry.request ||
      (entry.slot !== "pal.ui.workbench" && entry.slot !== "pal.ui.panel") ||
      entry.visible === false
    )
      throw new Error("Native conversation workbench unavailable");
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    if (
      descriptor?.conversationView?.placement !== "workbench" ||
      !descriptor.conversationView.nativeRequests ||
      !this.plugins.canReadHistory(entry.owner, entry.projectId)
    )
      throw new Error("Native conversation workbench unavailable");
    const result = await dialog.showOpenDialog(entry.parent, {
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    if (this.entries.get(entry.id) !== entry)
      throw new Error("Native conversation workbench changed");
    (entry.pickedWorkspaceDirectories ??= new Set()).add(result.filePaths[0]);
    return result.filePaths[0];
  }
  claimConversationRequest(
    parent: BrowserWindow,
    requestId: string,
  ): Promise<void> {
    return this.nativeRequests.claim(parent.id, requestId);
  }
  async listModels(sender: WebContents): Promise<
    readonly {
      id: string;
      name: string;
      provider: string;
      vision: boolean;
      efforts: readonly import("@anypal/contracts").ReasoningEffort[];
      defaultEffort: import("@anypal/contracts").ReasoningEffort;
      agentRuntime?: string;
    }[]
  > {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (
      !entry ||
      "kind" in entry.request ||
      !this.modelCatalog ||
      !this.plugins.canReadHistory(entry.owner, entry.projectId)
    )
      throw new Error("Model catalog unavailable");
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    if (!descriptor?.conversationView?.nativeRequests)
      throw new Error("Model catalog unavailable");
    const profiles = await this.modelCatalog();
    return profiles
      .filter((profile) => profile.enabled)
      .flatMap((profile) =>
        [...new Set([profile.defaultModel, ...profile.models])]
          .filter(Boolean)
          .map((model) => ({
            id: `${profile.id}::${model}`,
            name: modelLabel(profile, model),
            provider: profile.name,
            vision:
              profile.modelConfigurations?.[model]?.supportsImages === true,
            efforts: modelEfforts(profile, model),
            defaultEffort: modelDefaultEffort(profile, model),
            ...(profile.connection?.kind === "agent"
              ? { agentRuntime: profile.connection.adapterId }
              : {}),
          })),
      );
  }
  async completeConversationRequest(
    parent: BrowserWindow,
    requestId: string,
    error?: string,
    started?: { sessionId: string; runId: string },
  ): Promise<void> {
    if (error) {
      this.nativeRequests.complete(parent.id, requestId, error);
      return;
    }
    const request = this.nativeRequests.claimedRequest(parent.id, requestId);
    if (!started)
      throw new Error("Native conversation startup identity required");
    const source = await this.conversations.get(
      started.sessionId as import("@anypal/contracts").SessionId,
    );
    if (
      !source ||
      source.deletedAt ||
      source.projectId !== request.projectId ||
      source.run?.runId !== started.runId ||
      !source.run.startMessageId ||
      !source.messages.some(
        (message) =>
          message.id === source.run!.startMessageId && message.role === "user",
      )
    )
      throw new Error("Native conversation startup identity unavailable");
    this.nativeRequests.complete(parent.id, requestId, undefined, {
      sessionId: source.id,
      runId: started.runId,
      messageId: source.run.startMessageId,
    });
  }
  private materialDrops = new Set<number>();
  async importMaterials(
    parent: BrowserWindow,
    input: {
      id: string;
      projectId: string;
      locale: string;
      files: readonly { name: string; bytes: Uint8Array }[];
    },
  ): Promise<void> {
    this.validateProject(input.projectId);
    const descriptor = this.plugins
      .uiList(input.projectId)
      .find((item) => item.id === input.id);
    const action = descriptor?.conversationView?.materialDropAction;
    const validate = () => {
      const current = this.plugins
        .uiList(input.projectId)
        .find(
          (item) => item.id === input.id && item.owner === descriptor?.owner,
        );
      if (
        parent.isDestroyed() ||
        !descriptor ||
        !action ||
        current?.conversationView?.placement !== "workbench" ||
        !current.conversationView.materials ||
        current.conversationView.materialDropAction !== action ||
        !this.plugins.canReadHistory(descriptor.owner, input.projectId)
      )
        throw new Error("Material workbench unavailable");
    };
    validate();
    if (!this.attachmentFiles) throw new Error("Material storage unavailable");
    if (this.materialDrops.has(parent.id))
      throw new Error("Material import already pending");
    this.materialDrops.add(parent.id);
    let uploaded: import("@anypal/contracts").Attachment[] = [],
      handedOff = false;
    try {
      const request = {
        id: input.id,
        projectId: input.projectId,
        sessionId: "",
        locale: input.locale,
      };
      const view = await this.requestUi(request);
      const canvasId = view.conversationView?.workspaceKey;
      if (!canvasId) throw new Error("Material workspace unavailable");
      validate();
      uploaded = await this.attachmentFiles.uploadMaterials(
        { owner: descriptor!.owner, projectId: input.projectId },
        input.files,
      );
      validate();
      // An action may commit before a reply fails. Retain handed-off source files.
      handedOff = true;
      await this.requestUi({
        ...request,
        action: {
          id: action!,
          value: JSON.stringify({
            canvasId,
            attachmentIds: uploaded.map((item) => item.id),
            x: 0,
            y: 0,
          }),
        },
      });
    } catch (cause) {
      if (!handedOff && uploaded.length)
        await this.attachmentFiles.remove(uploaded.map((item) => item.id));
      throw cause;
    } finally {
      this.materialDrops.delete(parent.id);
    }
  }
  onMounted?: (window: BrowserWindow) => void;
  readonly resizeGuide = new ResizeGuideService();
  private navigationWindow(): BrowserWindow | undefined {
    let window =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    while (window?.getParentWindow()) window = window.getParentWindow()!;
    return window;
  }
  private pageScopeRequests = new Map<
    string,
    { sender: WebContents; finish: (sessionId: string) => void }
  >();
  resolvePageScope(
    sender: WebContents,
    requestId: string,
    sessionId: string,
  ): void {
    const pending = this.pageScopeRequests.get(requestId);
    if (!pending) return;
    if (pending.sender !== sender)
      throw new Error("Page scope request unavailable");
    pending.finish(sessionId);
  }
  /** Resolve project-only navigation using the trusted shell, never a plugin's guess at a conversation. */
  async currentPageContext(
    context: import("@anypal/contracts").ToolContext,
  ): Promise<import("@anypal/contracts").ToolContext | undefined> {
    context.signal.throwIfAborted();
    const parent = this.navigationWindow();
    if (!parent || !context.projectId) return undefined;
    const requestId = randomUUID();
    const sessionId = await new Promise<string>((resolve) => {
      const done = (value = "") => {
        clearTimeout(timer);
        context.signal.removeEventListener("abort", aborted);
        parent.webContents.off("destroyed", aborted);
        this.pageScopeRequests.delete(requestId);
        resolve(value);
      };
      const aborted = () => done();
      const timer = setTimeout(aborted, 3000);
      this.pageScopeRequests.set(requestId, {
        sender: parent.webContents,
        finish: done,
      });
      context.signal.addEventListener("abort", aborted, { once: true });
      parent.webContents.once("destroyed", aborted);
      parent.webContents.send("surfaces:page-scope", {
        requestId,
        projectId: context.projectId,
      });
    });
    context.signal.throwIfAborted();
    if (!sessionId) return undefined;
    const conversation = await this.conversations.get(
      sessionId as import("@anypal/contracts").SessionId,
    );
    context.signal.throwIfAborted();
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.projectId !== context.projectId
    )
      throw new Error("Browser conversation scope mismatch");
    return { ...context, sessionId };
  }
  pageContext(context: import("@anypal/contracts").ToolContext) {
    return conversationPageContext(context, (id) => this.conversations.get(id));
  }
  async pageScope(
    owner: string,
    context: import("@anypal/contracts").ToolContext,
  ): Promise<Surface[]> {
    context.signal.throwIfAborted();
    const conversation = await this.conversations.get(
      context.sessionId as import("@anypal/contracts").SessionId,
    );
    if (!conversation || conversation.projectId !== context.projectId)
      throw new Error("Browser conversation scope mismatch");
    const allowed = this.plugins
      .uiList(conversation.projectId, conversation.id)
      .filter(
        (item) =>
          item.owner === owner &&
          item.nativeCapabilities?.includes("web-preview"),
      );
    return [...this.entries.values()].filter(
      (entry) =>
        entry.owner === owner &&
        !entry.startNativeFrontend &&
        !("kind" in entry.request) &&
        entry.request.sessionId === context.sessionId &&
        allowed.some((item) => item.id === entry.request.id),
    );
  }
  async openPage(
    owner: string,
    context: import("@anypal/contracts").ToolContext,
    id: string,
    resource: string,
  ): Promise<void> {
    await this.pageScope(owner, context);
    const descriptor = this.plugins
      .uiList(context.projectId!, context.sessionId)
      .find(
        (item) =>
          item.owner === owner &&
          item.id === id &&
          item.slot === "pal.ui.panel" &&
          item.nativeCapabilities?.includes("web-preview"),
      );
    if (!descriptor)
      throw new Error("Browser panel must belong to this plugin");
    const parent = this.navigationWindow();
    if (!parent) throw new Error("Application window unavailable");
    const view = await this.requestUi({
      id,
      resource,
      sessionId: context.sessionId,
      locale: this.plugins.commandLocale(context) ?? app.getLocale(),
    });
    context.signal.throwIfAborted();
    parent.webContents.send("surfaces:open-panel", {
      id,
      resource,
      sessionId: context.sessionId,
      title: view.title,
    });
  }
  async openPluginPanel(
    owner: string,
    context: import("@anypal/contracts").ToolContext,
    id: string,
    resource?: string,
  ): Promise<void> {
    context.signal.throwIfAborted();
    const conversation = context.sessionId
      ? await this.conversations.get(
          context.sessionId as import("@anypal/contracts").SessionId,
        )
      : undefined;
    if (
      context.sessionId &&
      (!conversation ||
        conversation.deletedAt ||
        conversation.projectId !== context.projectId)
    )
      throw new Error("Panel conversation scope mismatch");
    const projectId = context.projectId;
    if (!projectId) throw new Error("Panel project unavailable");
    const descriptor = this.plugins
      .uiList(projectId, context.sessionId || undefined)
      .find(
        (item) =>
          item.owner === owner &&
          item.id === id &&
          item.slot === "pal.ui.panel",
      );
    if (!descriptor)
      throw new Error(
        "Panel must belong to this plugin and support the source scope",
      );
    const parent = this.navigationWindow();
    if (!parent) throw new Error("Application window unavailable");
    // Conversation-bound panels opened from a project surface use the same
    // renderer-side session creation as the launcher, before any page is mounted.
    if (!context.sessionId && descriptor.scope !== "project") {
      context.signal.throwIfAborted();
      parent.webContents.send("surfaces:open-panel", {
        id,
        resource,
        projectId,
        sessionId: "",
        title: descriptor.launcher
          ? localizeMetadata(
              descriptor.launcher,
              this.plugins.commandLocale(context) ?? app.getLocale(),
            ).title
          : "",
      });
      return;
    }
    const view = await this.requestUi({
      id,
      ...(!context.sessionId ? { projectId } : {}),
      ...(resource ? { resource } : {}),
      sessionId: context.sessionId,
      locale: this.plugins.commandLocale(context) ?? app.getLocale(),
    });
    context.signal.throwIfAborted();
    parent.webContents.send("surfaces:open-panel", {
      id,
      ...(resource ? { resource } : {}),
      sessionId: context.sessionId,
      title: view.title,
    });
  }
  async closePluginPanel(
    owner: string,
    context: import("@anypal/contracts").ToolContext,
    id: string,
    resource?: string,
  ): Promise<void> {
    context.signal.throwIfAborted();
    const conversation = await this.conversations.get(
      context.sessionId as import("@anypal/contracts").SessionId,
    );
    const descriptor = this.plugins
      .uiList(context.projectId ?? "", context.sessionId)
      .find(
        (item) =>
          item.owner === owner &&
          item.id === id &&
          item.slot === "pal.ui.panel",
      );
    if (
      !conversation ||
      conversation.projectId !== context.projectId ||
      !descriptor
    )
      throw new Error("Panel conversation scope mismatch");
    const parent =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!parent) throw new Error("Application window unavailable");
    parent.webContents.send("surfaces:close-panel", {
      id,
      ...(resource ? { resource } : {}),
      sessionId: context.sessionId,
    });
  }
  pageTab(entry: Surface, close: boolean, title?: string): void {
    if ("kind" in entry.request) throw new Error("Conversation page required");
    if (!close && entry.startNativeFrontend) {
      const start = entry.startNativeFrontend;
      delete entry.startNativeFrontend;
      start();
    }
    const launcher = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find((item) => item.id === entry.request.id)?.launcher;
    entry.parent.webContents.send(
      close ? "surfaces:close-panel" : "surfaces:open-panel",
      {
        ...entry.request,
        nativeSurfaceId: entry.id,
        title:
          title ||
          (launcher
            ? localizeMetadata(launcher, entry.request.locale).title
            : entry.view.webContents.getTitle() || "Browser"),
      },
    );
    if (close) this.dispose(entry);
  }
  /** Prepare independent host tabs before handing over live native pages. */
  async preparePageTabs(
    source: Surface,
    resources: string[],
  ): Promise<Surface[]> {
    if ("kind" in source.request) throw new Error("Conversation page required");
    this.nativeGuest(source.view.webContents, "web-preview");
    if (
      new Set(resources).size !== resources.length ||
      resources.includes(source.request.resource ?? "")
    )
      throw new Error("Distinct page resources required");
    const prepared: Surface[] = [];
    try {
      for (const resource of resources) {
        const id = await this.create(
          source.parent,
          { ...source.request, resource },
          true,
        );
        const entry = this.entries.get(id);
        if (!entry) throw new Error("Page target closed");
        prepared.push(entry);
        entry.pendingNativeMount = true;
        this.nativeGuest(source.view.webContents, "web-preview");
        if (this.entries.get(source.id) !== source)
          throw new Error("Source page closed");
      }
      return prepared;
    } catch (error) {
      for (const entry of prepared) this.dispose(entry);
      throw error;
    }
  }
  private attachments = new Set<{
    layout(entry: Surface): void;
    close(entry: Surface): void;
  }>();
  attach(observer: {
    layout(entry: Surface): void;
    close(entry: Surface): void;
  }): () => void {
    this.attachments.add(observer);
    return () => {
      this.attachments.delete(observer);
    };
  }
  /** Derive ownership from the sender, not a guest-supplied surface or plugin ID. */
  nativeGuest(
    sender: WebContents,
    capability: "web-preview" | "terminal",
  ): Surface {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    const descriptor =
      entry &&
      this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find((item) => item.id === entry.request.id);
    if (!entry || !descriptor?.nativeCapabilities?.includes(capability))
      throw new Error("Native capability unavailable");
    return entry;
  }
  private entries = new Map<string, Surface>();
  private pending = new Map<string, number>();
  private pendingOwners = new Set<string>();
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setInterval>;
  constructor(
    private plugins: PluginService,
    private conversations: ConversationService,
    private requestUi: (
      input: unknown,
      signal?: AbortSignal,
    ) => Promise<PluginUiView>,
    private validateProject: (id: string) => void = () => {},
    private readonly attachmentFiles?: import("../extensions/attachment-service").AttachmentService,
    private readonly composerStartJournal?: ComposerStartJournal,
    private readonly modelCatalog?: () => Promise<
      readonly import("@anypal/contracts").ModelProfile[]
    >,
  ) {
    this.watchdog = setInterval(() => {
      for (const entry of this.entries.values()) {
        if (entry.view.webContents.isDestroyed()) continue;
        if (entry.composerFrame) continue;
        const active =
          !entry.parent.isDestroyed() &&
          entry.parent.isVisible() &&
          !entry.parent.isMinimized() &&
          entry.view.getVisible();
        const stalledAt = Math.min(
          entry.lastPong,
          entry.unresponsiveSince ?? Number.POSITIVE_INFINITY,
        );
        if (active && Date.now() - stalledAt > 60000) {
          this.dispose(entry);
          continue;
        }
        entry.view.webContents.send("pal.frontend.ping");
      }
    }, 2000);
    this.watchdog.unref();
    plugins.onUiChanged((event) => {
      for (const entry of this.entries.values())
        if (
          !(
            entry.slot === "pal.ui.settings"
              ? plugins.settingsList(
                  entry.projectId || null,
                  entry.request.sessionId,
                )
              : plugins.uiList(entry.projectId, entry.request.sessionId)
          ).some((item) => item.id === entry.request.id)
        )
          this.dispose(entry);
      this.pendingOwners.add(event.owner ?? "*");
      if (!this.notifyTimer)
        this.notifyTimer = setTimeout(() => {
          this.notifyTimer = undefined;
          const owners = new Set(this.pendingOwners);
          this.pendingOwners.clear();
          for (const entry of this.entries.values())
            if (
              !entry.view.webContents.isDestroyed() &&
              (owners.has("*") || owners.has(entry.owner))
            )
              this.frontendChanged(entry);
        }, 150);
    });
  }
  async mount(
    parent: BrowserWindow,
    request: PluginUiRequest | PluginSettingsRequest,
  ): Promise<string> {
    const prepared = [...this.entries.values()].find(
      (entry) =>
        entry.pendingNativeMount &&
        entry.parent === parent &&
        entry.request.id === request.id &&
        entry.request.sessionId === request.sessionId &&
        entry.request.projectId === request.projectId &&
        "resource" in entry.request &&
        "resource" in request &&
        entry.request.resource === request.resource,
    );
    if (prepared) {
      this.nativeGuest(prepared.view.webContents, "web-preview");
      delete prepared.pendingNativeMount;
      return prepared.id;
    }
    // Resolve the slot from host descriptors; guests cannot select a quota.
    const conversation =
      "kind" in request || request.projectId !== undefined
        ? null
        : await this.conversations.get(
            request.sessionId as import("@anypal/contracts").SessionId,
          );
    const slot =
      "kind" in request
        ? "pal.ui.settings"
        : this.plugins
            .uiList(
              request.projectId ?? conversation?.projectId ?? "",
              request.sessionId,
            )
            .find((item) => item.id === request.id)?.slot;
    if (slot === "pal.ui.workbench")
      throw new Error(
        "Workbenches render directly in the host; frontend surfaces are unsupported",
      );
    const bucket = (value: string | undefined) =>
      value === "pal.ui.panel"
        ? "panel"
        : value === "pal.ui.settings"
          ? "settings"
          : "inline";
    const group = bucket(slot);
    const settingsRequest = "kind" in request ? request : undefined;
    if (settingsRequest) {
      const cached = [...this.entries.values()].find(
        (entry) =>
          entry.parent === parent &&
          entry.slot === "pal.ui.settings" &&
          entry.owner === request.id &&
          "kind" in entry.request &&
          entry.request.projectId === settingsRequest.projectId,
      );
      if (cached && !cached.view.webContents.isDestroyed()) {
        cached.request = settingsRequest;
        cached.view.webContents.send("pal.frontend.changed");
        if (settingsRequest.page !== undefined)
          void cached.view.webContents
            .executeJavaScript(
              `if (location.hash !== ${JSON.stringify(`#${settingsRequest.page}`)}) location.hash = ${JSON.stringify(`#${settingsRequest.page}`)}`,
            )
            .catch(() => {});
        return cached.id;
      }
    }
    // Settings are user-selected pages and are cached by identity above. They
    // have no arbitrary count ceiling; inline UI retains a burst guard because
    // model/tool output can create it without direct navigation.
    const limit = group === "inline" ? 8 : Infinity;
    const reservation = `${parent.id}:${group}`;
    const occupied = [...this.entries.values()].filter(
      (item) => item.parent === parent && bucket(item.slot) === group,
    ).length;
    if (occupied + (this.pending.get(reservation) ?? 0) >= limit)
      throw new Error(
        `Plugin surface capacity reached: ${group} (${occupied} mounted, ${this.pending.get(reservation) ?? 0} pending, limit ${limit})`,
      );
    this.pending.set(reservation, (this.pending.get(reservation) ?? 0) + 1);
    try {
      return await this.create(parent, request);
    } finally {
      this.pending.set(
        reservation,
        Math.max(0, (this.pending.get(reservation) ?? 1) - 1),
      );
    }
  }
  private async create(
    parent: BrowserWindow,
    request: PluginUiRequest | PluginSettingsRequest,
    deferNativeLoad = false,
  ): Promise<string> {
    const settings = "kind" in request;
    const conversation =
      settings || request.projectId !== undefined
        ? null
        : await this.conversations.get(
            request.sessionId as import("@anypal/contracts").SessionId,
          );
    if (!settings && !conversation && !request.projectId)
      throw new Error("Conversation unavailable");
    if (!settings && request.projectId) this.validateProject(request.projectId);
    if (settings && request.projectId !== null)
      this.validateProject(request.projectId);
    const projectId = settings
      ? (request.projectId ?? "")
      : (request.projectId ?? conversation!.projectId);
    const descriptor = settings
      ? this.plugins
          .settingsList(request.projectId, request.sessionId)
          .map((item) => ({ ...item, owner: item.id, slot: "pal.ui.settings" }))
          .find((item) => item.id === request.id)
      : this.plugins
          .uiList(projectId, request.sessionId)
          .find((item) => item.id === request.id);
    if (!descriptor?.frontend) throw new Error("Custom frontend unavailable");
    if (
      descriptor.slot === "pal.tool.result" &&
      !("toolCallId" in request && request.toolCallId)
    )
      throw new Error("Stored tool binding required");
    // Capture the terminal allocated by render until the surface takes ownership.
    // Failed asset/view/window setup must release resources even before attach.
    const workspacePath =
      descriptor.slot === "pal.ui.panel"
        ? await this.plugins.configurationDirectory(
            projectId,
            request.sessionId,
          )
        : undefined;
    let terminal: PluginTerminalPort | undefined;
    let createdView: WebContentsView | GuestPageView | undefined;
    let createdEntry: Surface | undefined;
    try {
      // Reuse the authoritative path: approvals/results are hydrated from host state, never from guest input.
      if (settings) await this.plugins.config.fresh(request.id);
      else await this.requestUi(request);
      if (
        !settings &&
        descriptor.slot === "pal.ui.panel" &&
        workspacePath &&
        "nativeCapabilities" in descriptor &&
        descriptor.nativeCapabilities?.includes("terminal")
      ) {
        try {
          terminal = this.plugins.bindTerminal(request, {
            projectId,
            sessionId: request.sessionId,
            workspacePath,
            runId: "terminal-surface-create",
            signal: new AbortController().signal,
          });
        } catch {
          // Legacy native-created terminals have no plugin port to release.
        }
      }
      const assets = this.plugins.frontend(
        descriptor.owner,
        projectId,
        descriptor.frontend,
        settings,
      );
      const id = randomUUID();
      const { view, url } = await createFrontendView(
        descriptor.owner,
        projectId,
        assets,
        this.plugins
          .list(projectId, request.sessionId)
          .plugins.some(
            (plugin) =>
              plugin.manifest.id === descriptor.owner &&
              !!plugin.manifest.lightweight,
          )
          ? {
              id,
              parent,
              assert: () => {
                const current = this.entries.get(id);
                const binding = current?.request ?? request;
                const scope = current?.projectId ?? projectId;
                if (
                  parent.isDestroyed() ||
                  !(
                    settings
                      ? this.plugins.settingsList(
                          scope || null,
                          binding.sessionId,
                        )
                      : this.plugins.uiList(scope, binding.sessionId)
                  ).some((item) => item.id === binding.id)
                )
                  throw new Error("Window closed or frontend disabled");
              },
            }
          : undefined,
      );
      createdView = view;
      if (
        parent.isDestroyed() ||
        !(
          settings
            ? this.plugins.settingsList(projectId || null, request.sessionId)
            : this.plugins.uiList(projectId, request.sessionId)
        ).some((item) => item.id === request.id)
      ) {
        throw new Error("Window closed or frontend disabled");
      }
      // Re-enablement does not revive the terminal captured before view creation.
      terminal?.snapshot();
      const entry: Surface = {
        id,
        parent,
        view,
        request,
        owner: descriptor.owner,
        projectId,
        slot: descriptor.slot,
        ...(descriptor.slot === "pal.ui.panel"
          ? {
              panelBinding: new PanelBinding(),
              panelGroup: id,
              workspacePath,
            }
          : {}),
        persistentSession:
          "persistentSession" in descriptor &&
          descriptor.persistentSession === true,
        ready: !("waitForReady" in descriptor && descriptor.waitForReady),
        lastCall: 0,
        calls: 0,
        lastPong: Date.now(),
      };
      createdEntry = entry;
      this.entries.set(id, entry);
      view.setVisible(false);
      if (entry.slot === "pal.conversation.stage") {
        const changed = () => this.notifyVisibility(entry);
        parent.on("show", changed);
        parent.on("hide", changed);
        parent.on("minimize", changed);
        parent.on("restore", changed);
        entry.disposeVisibility = () => {
          parent.off("show", changed);
          parent.off("hide", changed);
          parent.off("minimize", changed);
          parent.off("restore", changed);
        };
        this.notifyVisibility(entry);
      }
      if (!entry.composerFrame && view instanceof WebContentsView)
        parent.contentView.addChildView(view);
      this.onMounted?.(parent);
      const closed = () => this.dispose(entry);
      bindSurfaceParent(parent, view.webContents, closed);
      view.webContents.on("render-process-gone", closed);
      view.webContents.on("unresponsive", () => {
        entry.unresponsiveSince ??= Date.now();
      });
      view.webContents.on("responsive", () => {
        delete entry.unresponsiveSince;
        entry.lastPong = Date.now();
      });
      view.webContents.on(
        "did-start-navigation",
        (_event, _url, inPlace, mainFrame) => {
          if (mainFrame && !inPlace) {
            entry.publicController?.abort(new Error("Frontend reloaded"));
            entry.publicController = new AbortController();
          }
        },
      );
      view.webContents.on("did-finish-load", () => {
        delete entry.themeSignature;
        delete entry.themeReady;
        delete entry.themePendingSignature;
        entry.themeRevision = (entry.themeRevision ?? 0) + 1;
        entry.view.setVisible(false);
        if (entry.pendingBounds && this.entries.get(entry.id) === entry)
          this.layout(entry.parent, entry.id, entry.pendingBounds);
      });
      // Loading errors stay local. No failed plugin promise may tear down the application window.
      if (!entry.composerFrame) {
        const load = () => {
          void view.webContents
            .loadURL(
              url +
                ("kind" in request && request.page ? "#" + request.page : ""),
            )
            .catch(closed);
        };
        if (deferNativeLoad) entry.startNativeFrontend = load;
        else load();
      }
      return id;
    } catch (error) {
      if (createdEntry && this.entries.has(createdEntry.id)) {
        this.dispose(createdEntry);
      } else {
        try {
          terminal?.close?.();
        } catch {
          /* Cleanup must preserve the creation error. */
        }
        if (createdView && !createdView.webContents.isDestroyed())
          createdView.webContents.close();
      }
      throw error;
    }
  }
  ready(sender: WebContents): void {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry) throw new Error("Frontend unavailable");
    entry.ready = true;
    if (entry.pendingBounds)
      this.layout(entry.parent, entry.id, entry.pendingBounds);
  }
  layout(parent: BrowserWindow, id: string, bounds: PluginSurfaceBounds): void {
    const entry = this.owned(parent, id);
    entry.pendingBounds = bounds;
    if (entry.slot === "pal.ui.panel" && entry.panelBinding?.active) {
      // A pending handoff must obey tab/modal visibility and geometry too.
      for (const other of this.entries.values()) {
        if (
          other !== entry &&
          other.parent === parent &&
          other.panelGroup === entry.panelGroup &&
          other.presenting
        )
          this.layout(parent, other.id, bounds);
      }
    }
    if (entry.panelBinding?.active === false && !entry.presenting) {
      entry.view.setVisible(false);
      return;
    }
    if (entry.composerFrame) {
      const [width = 0, height = 0] = parent.getContentSize();
      const zoom = parent.webContents.getZoomFactor();
      entry.visible =
        Number.isFinite(zoom) &&
        zoom > 0 &&
        bounds.visible &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.x >= 0 &&
        bounds.y >= 0 &&
        (bounds.x + bounds.width) * zoom <= width &&
        (bounds.y + bounds.height) * zoom <= height;
      return;
    }
    if (
      entry.themeReady !== true &&
      !entry.themeRetry &&
      (entry.themeRetryCount ?? 0) < 30
    ) {
      entry.themeRetryCount = (entry.themeRetryCount ?? 0) + 1;
      entry.themeRetry = setTimeout(() => {
        entry.themeRetry = undefined;
        if (
          this.entries.get(entry.id) === entry &&
          entry.pendingBounds &&
          !entry.themeReady
        )
          this.layout(entry.parent, entry.id, entry.pendingBounds);
      }, 100);
    }
    const themeSignature = JSON.stringify({
      mode: bounds.mode,
      accent: bounds.accent,
      colors: bounds.colors,
      themePluginId: bounds.themePluginId,
      components: bounds.components,
    });
    if (
      bounds.accent &&
      (entry.themeSignature !== themeSignature || entry.themeReady !== true) &&
      entry.themePendingSignature !== themeSignature &&
      !entry.view.webContents.isLoadingMainFrame()
    ) {
      const initialTheme = entry.themeReady !== true;
      if (initialTheme) entry.view.setVisible(false);
      const revision = (entry.themeRevision = (entry.themeRevision ?? 0) + 1);
      entry.view.setBackgroundColor(
        bounds.components?.surface === "glass"
          ? "#00000000"
          : (bounds.colors?.page ?? "#ffffff"),
      );
      entry.accent = bounds.accent;
      entry.themeSignature = themeSignature;
      entry.themePendingSignature = themeSignature;
      void entry.view.webContents
        .executeJavaScript(
          `(() => {
            const revision = ${revision};
            if ((globalThis.__palThemeRevision ?? 0) > revision) return;
            globalThis.__palThemeRevision = revision;
            const theme = ${JSON.stringify({ mode: bounds.mode ?? "light", accent: bounds.accent, colors: bounds.colors ?? {}, themePluginId: bounds.themePluginId, components: bounds.components })};
            const map = { page: ['--mu-page','--bg'], card: ['--mu-card','--surface'], control: ['--mu-control','--surface2'], ink: ['--mu-ink','--text'], muted: ['--mu-muted','--text-secondary','--text-muted','--muted'], line: ['--mu-line','--border','--border-strong'], soft: ['--mu-soft','--surface-hover','--hover','--selected'] };
            Object.assign(map, { sidebar: ['--mu-theme-sidebar'], sidebarActive: ['--mu-theme-sidebar-active'], project: ['--mu-theme-project'], chatTint: ['--mu-theme-chat-tint'], thinking: ['--mu-theme-thinking'], tool: ['--mu-theme-tool'], settings: ['--mu-theme-settings'] });
            const declarations = ['color-scheme:' + theme.mode + '!important', ...['--accent','--mu-accent','--settings-primary','--settings-focus'].map(name => name + ':' + theme.accent + '!important')];
            for (const [token, names] of Object.entries(map)) if (theme.colors[token]) for (const name of names) declarations.push(name + ':' + theme.colors[token] + '!important');
            const transparent = theme.components?.surface === 'glass';
            if (transparent) {
              for (const name of map.page) declarations.push(name + ':transparent!important');
              for (const name of map.card) declarations.push(name + ':color-mix(in srgb,' + theme.colors.card + ' 28%,transparent)!important');
              for (const name of map.control) declarations.push(name + ':color-mix(in srgb,' + theme.colors.control + ' 38%,transparent)!important');
              for (const name of map.soft) declarations.push(name + ':color-mix(in srgb,' + theme.colors.soft + ' 22%,transparent)!important');
            }

            if (theme.components) {
              declarations.push('--mu-theme-radius:' + theme.components.radius + 'px!important');
              declarations.push('--mu-theme-border-width:' + theme.components.borderWidth + 'px!important');
              declarations.push('--mu-theme-shadow:' + (theme.components.surface !== 'flat' ? '0 8px 24px color-mix(in srgb, var(--mu-ink) 14%, transparent)' : 'none') + '!important');
            }
            let style = document.getElementById('__pal-host-theme');
            if (!style) { style = document.createElement('style'); style.id = '__pal-host-theme'; document.head.append(style); }
            const glass = theme.components?.surface === 'glass'
              ? ' :root,body,.mu-scope,#root{background-color:transparent!important} :root,body{background-image:linear-gradient(135deg,color-mix(in srgb,' + theme.colors.page + ' 16%,transparent),color-mix(in srgb,' + theme.colors.soft + ' 22%,transparent))!important}' +
                ' :is(.mu-card,.pal-sdk-card,.pal-sdk-list-row,.pal-sdk-stat,.mu-panel-dock-surface,.mu-settings-panel-body,input,textarea,select,button){background-color:color-mix(in srgb,' + theme.colors.card + ' 28%,transparent)!important;border-color:color-mix(in srgb,' + theme.colors.line + ' 60%,transparent)!important;border-radius:' + theme.components.radius + 'px;box-shadow:none!important;backdrop-filter:blur(16px) saturate(140%)} .mu-settings-panel{background:transparent!important;box-shadow:none!important}'
              : '';
            style.textContent = ':root,body,.mu-scope{' + declarations.join(';') + '} :root,body{background-color:' + theme.colors.page + '!important} body{color:' + theme.colors.ink + '!important}' + glass;
            // Hidden native views may receive no animation frames. Acknowledge
            // the style update synchronously so visibility never waits on itself.
          })()`,
        )
        .then(() => {
          if (
            entry.themeRevision !== revision ||
            this.entries.get(entry.id) !== entry
          )
            return;
          entry.themeReady = true;
          delete entry.themePendingSignature;
          entry.themeRetryCount = 0;
          entry.view.webContents.send("pal.frontend.theme-changed", {
            mode: bounds.mode ?? "light",
            accent: bounds.accent!,
            colors: bounds.colors ?? {},
            ...(bounds.themePluginId ? { pluginId: bounds.themePluginId } : {}),
            ...(bounds.components ? { components: bounds.components } : {}),
          });
          if (entry.pendingBounds && this.entries.get(entry.id) === entry)
            this.layout(entry.parent, entry.id, entry.pendingBounds);
        })
        .catch((cause) => {
          if (
            entry.themeRevision !== revision ||
            this.entries.get(entry.id) !== entry
          )
            return;
          console.error("Plugin theme injection failed", cause);
          delete entry.accent;
          delete entry.themeSignature;
          delete entry.themePendingSignature;
        });
    }
    const [width = 0, height = 0] = parent.getContentSize();
    if (
      !bounds.visible ||
      bounds.x + bounds.width > width ||
      bounds.y + bounds.height > height ||
      bounds.width < 1 ||
      bounds.height < 1
    ) {
      entry.view.setVisible(false);
      this.notifyVisibility(entry);
      for (const attachment of this.attachments) attachment.layout(entry);
      return;
    }
    const becomingVisible = !entry.view.getVisible();
    entry.view.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
    if (becomingVisible) entry.lastPong = Date.now();
    entry.view.setVisible(
      entry.ready !== false &&
        ((entry.themeReady === true && !entry.themePendingSignature) ||
          entry.view.getVisible()),
    );
    if (
      entry.slot === "pal.ui.panel" &&
      entry.panelBinding?.active &&
      entry.view.getVisible()
    ) {
      // Commit presentation only after the destination has usable geometry,
      // its initial theme and (when requested) the frontend ready handshake.
      for (const other of this.entries.values()) {
        if (
          other !== entry &&
          other.parent === parent &&
          other.panelGroup === entry.panelGroup
        ) {
          delete other.presenting;
          other.view.setVisible(false);
          for (const attachment of this.attachments) attachment.layout(other);
        }
      }
      this.evictIdlePanels(parent);
    }
    this.notifyVisibility(entry);
    for (const attachment of this.attachments) attachment.layout(entry);
  }
  private notifyVisibility(entry: Surface): void {
    if (
      entry.slot !== "pal.conversation.stage" ||
      entry.parent.isDestroyed() ||
      entry.view.webContents.isDestroyed()
    )
      return;
    const visible =
      entry.parent.isVisible() &&
      !entry.parent.isMinimized() &&
      entry.view.getVisible();
    if (visible === entry.visible) return;
    entry.visible = visible;
    this.frontendChanged(entry);
  }
  updateStage(
    parent: BrowserWindow,
    id: string,
    state: import("@anypal/contracts").ConversationStageState,
  ): void {
    const entry = this.owned(parent, id);
    if (entry.slot !== "pal.conversation.stage")
      throw new Error("Stage surface required");
    entry.stage = state;
    this.frontendChanged(entry);
  }
  updateConversation(
    parent: BrowserWindow,
    id: string,
    state: import("@anypal/contracts").ConversationViewState,
  ): void {
    const entry = this.owned(parent, id);
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) =>
          item.id === entry.request.id &&
          item.owner === entry.owner &&
          item.conversationView,
      );
    if (
      !descriptor ||
      "kind" in entry.request ||
      state.sessionId !== entry.request.sessionId
    )
      throw new Error("Native conversation view binding required");
    entry.conversation = {
      ...state,
      messages: state.messages.map((message) => ({
        ...message,
        text: redactHistory(message.text),
      })),
      ...(state.live
        ? {
            live: {
              ...state.live,
              text: redactHistory(state.live.text),
              thinking: redactHistory(state.live.thinking),
            },
          }
        : {}),
    };
    this.frontendChanged(entry);
  }
  async rebindConversation(
    parent: BrowserWindow,
    id: string,
    sessionId: string,
  ): Promise<void> {
    const entry = this.owned(parent, id);
    const validate = () => {
      const descriptor = this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find(
          (item) => item.id === entry.request.id && item.owner === entry.owner,
        );
      if (
        this.owned(parent, id) !== entry ||
        "kind" in entry.request ||
        descriptor?.conversationView?.placement !== "workbench" ||
        !this.plugins.canReadHistory(entry.owner, entry.projectId)
      )
        throw new Error("Native conversation workbench binding required");
    };
    validate();
    if (sessionId) {
      const source = await this.conversations.get(
        sessionId as import("@anypal/contracts").SessionId,
      );
      if (!source || source.deletedAt || source.projectId !== entry.projectId)
        throw new Error("Native conversation outside workbench project");
    }
    validate();
    if ("kind" in entry.request)
      throw new Error("Native conversation workbench binding required");
    this.frontendServices.revoke(entry);
    entry.request = { ...entry.request, sessionId };
    delete entry.conversation;
    this.frontendChanged(entry);
  }
  close(parent: BrowserWindow, id: string): void {
    const native = this.nativePanels.get(id);
    if (native?.parent === parent) {
      native.close();
      return;
    }
    const entry = this.entries.get(id);
    if (!entry || entry.parent !== parent) return;
    if (entry.slot === "pal.ui.panel" && entry.panelGroup) {
      for (const item of [...this.entries.values()])
        if (item.parent === parent && item.panelGroup === entry.panelGroup)
          this.dispose(item);
    } else this.dispose(entry);
  }
  assertGuestActive(sender: WebContents): void {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.parent.isDestroyed() || sender.isDestroyed())
      throw new Error("Frontend unavailable");
    if (entry.panelBinding) entry.panelBinding.assert(entry.panelBinding.epoch);
  }
  suspendPanel(
    parent: BrowserWindow,
    id: string,
    retainPresentation = false,
  ): void {
    const entry = this.owned(parent, id);
    if (entry.slot !== "pal.ui.panel") throw new Error("Panel required");
    entry.panelBinding?.suspend();
    entry.presenting = retainPresentation;
    entry.cachedAt = Date.now();
    if (!retainPresentation) entry.view.setVisible(false);
    // A retained picture has no authority and must not accept local UI edits.
    void entry.view.webContents
      .executeJavaScript?.("document.documentElement.inert = true")
      .catch(() => {});
    for (const attachment of this.attachments) attachment.layout(entry);
    entry.view.webContents.send("pal.frontend.workspace-changed", {
      epoch: entry.panelBinding?.epoch ?? 0,
      active: false,
      projectId: entry.projectId,
      sessionId: entry.request.sessionId ?? "",
    });
  }
  async switchPanel(
    parent: BrowserWindow,
    id: string,
    request: PluginUiRequest,
  ): Promise<string> {
    const previous = this.owned(parent, id);
    if (
      previous.slot !== "pal.ui.panel" ||
      "kind" in previous.request ||
      request.id !== previous.request.id ||
      request.resource !== previous.request.resource
    )
      throw new Error(
        "Panel identity cannot change while switching workspaces",
      );
    if (
      previous.panelBinding?.active &&
      JSON.stringify(previous.request) === JSON.stringify(request)
    )
      return id;
    // Revocation is immediate; removing the old pixels waits for a prepared
    // destination. This also covers cold projects, not just cache hits.
    this.suspendPanel(parent, id, previous.view.getVisible());
    try {
      const conversation = request.sessionId
        ? await this.conversations.get(
            request.sessionId as import("@anypal/contracts").SessionId,
          )
        : null;
      const projectId = request.projectId ?? conversation?.projectId;
      if (
        !projectId ||
        (request.sessionId &&
          (!conversation ||
            conversation.deletedAt ||
            conversation.projectId !== projectId))
      )
        throw new Error("Conversation unavailable in this project");
      this.validateProject(projectId);
      const descriptor = this.plugins
        .uiList(projectId, request.sessionId)
        .find(
          (item) =>
            item.id === request.id &&
            item.owner === previous.owner &&
            item.slot === "pal.ui.panel",
        );
      if (!descriptor?.frontend)
        throw new Error("Panel unavailable in this project");
      const group = previous.panelGroup ?? previous.id;
      const workspacePath = await this.plugins.configurationDirectory(
        projectId,
        request.sessionId,
      );
      const cached = [...this.entries.values()].find(
        (item) =>
          item.parent === parent &&
          item.panelGroup === group &&
          item.projectId === projectId &&
          item.workspacePath === workspacePath &&
          (descriptor.scope === "project" ||
            item.request.sessionId === request.sessionId) &&
          !item.view.webContents.isDestroyed(),
      );
      await this.requestUi(request);
      if (this.owned(parent, id) !== previous) throw new Error("Panel closed");
      const nextId = cached ? cached.id : await this.mount(parent, request);
      const next = this.owned(parent, nextId);
      if (this.entries.get(id) !== previous || parent.isDestroyed()) {
        this.dispose(next);
        throw new Error("Panel closed during workspace switch");
      }
      next.panelGroup = group;
      next.workspacePath = workspacePath;
      next.request = { ...request };
      next.panelBinding?.resume();
      delete next.presenting;
      void next.view.webContents
        .executeJavaScript?.("document.documentElement.inert = false")
        .catch(() => {});
      delete next.cachedAt;
      delete next.conversation;
      next.view.webContents.send("pal.frontend.workspace-changed", {
        epoch: next.panelBinding?.epoch ?? 0,
        active: true,
        projectId,
        sessionId: request.sessionId,
      });
      this.frontendChanged(next);
      if (previous.pendingBounds)
        this.layout(parent, nextId, previous.pendingBounds);
      this.evictIdlePanels(parent);
      return nextId;
    } catch (cause) {
      for (const item of this.entries.values()) {
        if (
          item.parent === parent &&
          item.panelGroup === previous.panelGroup &&
          item.presenting
        ) {
          delete item.presenting;
          item.view.setVisible(false);
        }
      }
      throw cause;
    }
  }
  private evictIdlePanels(parent: BrowserWindow): void {
    const idle = [...this.entries.values()]
      .filter(
        (item) =>
          item.parent === parent &&
          item.panelBinding?.active === false &&
          !item.presenting,
      )
      .sort((a, b) => (a.cachedAt ?? 0) - (b.cachedAt ?? 0));
    for (const item of idle.slice(0, Math.max(0, idle.length - 8)))
      this.dispose(item);
  }
  private owned(parent: BrowserWindow, id: string): Surface {
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.parent !== parent ||
      entry.view.webContents.isDestroyed()
    )
      throw new Error("Surface unavailable");
    return entry;
  }
  async invoke(
    sender: WebContents,
    action?: { id: string; value?: string },
    epoch = 0,
  ): Promise<PluginSurfaceSnapshot> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry) throw new Error("Unknown frontend");
    const lease = entry.panelBinding?.capture(epoch);
    const request = { ...entry.request };
    const release = await this.beginRequest(entry);
    try {
      if (lease) entry.panelBinding!.assert(lease.epoch);
      // The frontend only supplies action/value. Owner, session and tool binding cannot be replaced.
      if ("kind" in entry.request && action)
        throw new Error("Use settings actions");
      const operation =
        "kind" in entry.request
          ? this.plugins.settingsSnapshot(
              entry.owner,
              entry.request.projectId,
              entry.request.locale,
              entry.request.sessionId,
            )
          : this.requestUi(
              {
                ...request,
                ...(action ? { action } : {}),
              },
              lease?.signal,
            );
      const view = await (lease
        ? cancellable(Promise.resolve(operation), lease.signal)
        : operation);
      if (lease) entry.panelBinding!.assert(lease.epoch);
      if (!this.entries.has(entry.id)) throw new Error("Frontend closed");
      return {
        locale: entry.request.locale,
        slot: entry.slot,
        view,
        ...(entry.pendingBounds
          ? {
              theme: {
                mode: entry.pendingBounds.mode ?? "light",
                accent: entry.pendingBounds.accent ?? "#3978f6",
                colors: entry.pendingBounds.colors ?? {},
                ...(entry.pendingBounds.themePluginId
                  ? { pluginId: entry.pendingBounds.themePluginId }
                  : {}),
                ...(entry.pendingBounds.components
                  ? { components: entry.pendingBounds.components }
                  : {}),
              },
            }
          : {}),
        ...(entry.stage ? { stage: entry.stage } : {}),
        ...(entry.conversation ? { conversation: entry.conversation } : {}),
        ...(entry.visible === undefined ? {} : { visible: entry.visible }),
      };
    } finally {
      release();
    }
  }
  async publicCall(
    sender: WebContents,
    operation: string,
    input: unknown,
    epoch: number,
  ) {
    const source = await this.publicCommandSource(sender, epoch);
    return this.plugins.publicCall(source, operation, input);
  }
  private async publicCommandSource(sender: WebContents, epoch: number) {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.parent.isDestroyed())
      throw new Error("Frontend unavailable");
    const workspace = entry.panelBinding
      ? await this.currentWorkspace(sender, epoch, false)
      : null;
    const lease = entry.panelBinding?.capture(epoch);
    entry.publicController ??= new AbortController();
    const descriptor =
      "kind" in entry.request
        ? undefined
        : this.plugins
            .uiList(entry.projectId, entry.request.sessionId)
            .find((d) => d.id === entry.request.id && d.owner === entry.owner);
    const source = this.plugins.publicSource(
      entry.owner,
      {
        projectId: entry.projectId,
        sessionId: entry.request.sessionId ?? "",
        runId: "user-interface",
        ...(workspace ? { workspacePath: workspace.path } : {}),
        signal: AbortSignal.any([
          ...(lease ? [lease.signal] : []),
          entry.publicController.signal,
        ]),
      },
      "kind" in entry.request
        ? {
            id: entry.request.id,
            sessionId: entry.request.sessionId ?? "",
            locale: entry.request.locale,
            ...(entry.projectId ? { projectId: entry.projectId } : {}),
          }
        : { ...entry.request },
      entry.parent,
      `surface:${entry.id}:${epoch}`,
      descriptor?.commands ?? [],
    );
    return source;
  }
  async providerCall(
    sender: WebContents,
    value: {
      operation: "available" | "execute";
      id: string;
      version: number;
      input?: unknown;
    },
    epoch: number,
  ): Promise<unknown> {
    const entry = this.workspaceGuest(sender, false);
    const lease = entry.panelBinding?.capture(epoch);
    const request = { ...entry.request };
    if ("kind" in request || !lease)
      throw new Error("Provider source unavailable");
    const descriptor = this.plugins
      .uiList(entry.projectId, request.sessionId)
      .find((item) => item.id === request.id && item.owner === entry.owner);
    const workspace = await this.currentWorkspace(sender, epoch, false);
    entry.panelBinding!.assert(lease.epoch);
    const context = {
      projectId: entry.projectId,
      sessionId: request.sessionId,
      runId: "user-interface",
      ...(workspace ? { workspacePath: workspace.path } : {}),
      signal: lease.signal,
    };
    if (value.operation === "available")
      return this.plugins.providerAvailable(
        entry.owner,
        value.id,
        value.version,
        context,
        request,
        descriptor?.capabilities ?? [],
        descriptor?.requiredPermissions,
      );
    if (
      (JSON.stringify(value.input) ?? "").length >
      (descriptor?.actionLimits?.maxValueChars ?? 4000)
    )
      throw new Error("Provider input too large");
    const result = await this.plugins.providerExecute(
      entry.owner,
      value.id,
      value.version,
      value.input,
      context,
      request,
      descriptor?.capabilities ?? [],
      descriptor?.requiredPermissions,
    );
    entry.panelBinding!.assert(lease.epoch);
    if (
      JSON.stringify(result ?? null).length >
      (descriptor?.viewLimits?.maxChars ?? 100000)
    )
      throw new Error("Provider result too large");
    return result;
  }
  async serviceCall(
    sender: WebContents,
    value: FrontendServiceCallRequest,
    epoch: number,
  ): Promise<unknown> {
    const { entry, source } = this.frontendServiceSource(sender, epoch);
    const release = await this.beginRequest(entry);
    try {
      return await this.frontendServices.call(source, value);
    } finally {
      release();
    }
  }
  serviceOpen(
    sender: WebContents,
    value: FrontendServiceOpenRequest,
    epoch: number,
  ) {
    const { source } = this.frontendServiceSource(sender, epoch);
    return this.frontendServices.open(source, value);
  }
  serviceNext(sender: WebContents, id: string, epoch: number) {
    const { source } = this.frontendServiceSource(sender, epoch);
    return this.frontendServices.next(source, id);
  }
  serviceClose(sender: WebContents, id: string, epoch: number): void {
    const { source } = this.frontendServiceSource(sender, epoch);
    this.frontendServices.close(source, id);
  }
  private frontendServiceSource(sender: WebContents, epoch: number) {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.parent.isDestroyed() || sender.isDestroyed())
      throw new Error("Plugin surface unavailable");
    if (epoch !== (entry.panelBinding?.epoch ?? 0))
      throw new Error("Plugin surface binding expired");
    if (!this.serviceNavigation.has(sender)) {
      this.serviceNavigation.add(sender);
      sender.on?.(
        "did-start-navigation",
        (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) this.frontendServices.revoke(entry);
        },
      );
    }
    const projectId = entry.projectId || undefined;
    const signal =
      entry.panelBinding?.capture(epoch).signal ??
      (entry.publicController ??= new AbortController()).signal;
    return {
      entry,
      source: {
        key: entry,
        signal: AbortSignal.any([
          signal,
          this.plugins.resourceSignal(entry.owner),
        ]),
        scope: {
          ...(projectId ? { projectId } : {}),
          ...(!("kind" in entry.request) && entry.request.sessionId
            ? { sessionId: entry.request.sessionId }
            : {}),
        },
        handle: (alias: string) =>
          this.plugins.cloneServiceHandle(entry.owner, alias, projectId),
      },
    };
  }
  async commandAvailable(
    sender: WebContents,
    id: string,
    epoch: number,
  ): Promise<boolean> {
    if (isPublicCommand(id) || isFrontendCommand(id)) {
      const source = await this.publicCommandSource(sender, epoch);
      return this.plugins.commandAvailable(
        source.owner,
        id,
        { ...source.context, signal: source.signal },
        source.request,
        [id],
      );
    }
    const entry = this.workspaceGuest(sender, false);
    entry.publicController ??= new AbortController();
    const lease = entry.panelBinding?.capture(epoch);
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    const workspace = await this.currentWorkspace(sender, epoch, false);
    if (lease) entry.panelBinding!.assert(lease.epoch);
    if ("kind" in entry.request) return false;
    return this.plugins.commandAvailable(
      entry.owner,
      id,
      {
        projectId: entry.projectId,
        sessionId: entry.request.sessionId,
        runId: "user-interface",
        ...(workspace ? { workspacePath: workspace.path } : {}),
        signal:
          lease?.signal ??
          (entry.publicController ??= new AbortController()).signal,
      },
      entry.request,
      descriptor?.commands ?? [],
    );
  }
  async executeCommand(
    sender: WebContents,
    id: string,
    input: unknown,
    epoch: number,
  ): Promise<unknown> {
    if (isPublicCommand(id))
      return this.publicCall(sender, publicCommandOperation(id), input, epoch);
    const source = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (source && "kind" in source.request) {
      if (
        source.parent.isDestroyed() ||
        sender.isDestroyed() ||
        epoch !== (source.panelBinding?.epoch ?? 0)
      )
        throw new Error("Settings source expired");
      return this.settingsCommand(sender, id, input);
    }
    const entry = this.workspaceGuest(sender, false);
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    if (!descriptor?.commands?.includes(id))
      throw new Error("Command not admitted by this surface");
    const lease = entry.panelBinding?.capture(epoch);
    const request = { ...entry.request };
    if ("kind" in request) throw new Error("Use settings commands");
    const release = await this.beginRequest(entry);
    try {
      if (lease) entry.panelBinding!.assert(lease.epoch);
      const workspace = await this.currentWorkspace(sender, epoch, false);
      const result = await this.plugins.uiCommand(
        request,
        {
          projectId: entry.projectId,
          sessionId: request.sessionId,
          runId: "user-interface",
          ...(workspace ? { workspacePath: workspace.path } : {}),
          signal:
            lease?.signal ??
            (entry.publicController ??= new AbortController()).signal,
        },
        id,
        input,
      );
      if (lease) entry.panelBinding!.assert(lease.epoch);
      if (this.entries.get(entry.id) !== entry)
        throw new Error("Frontend closed");
      return result;
    } finally {
      release();
    }
  }

  async slotCall(
    sender: WebContents,
    input: import("@anypal/contracts").PluginSlotRequest,
    epoch: number,
  ): Promise<unknown> {
    const entry = this.workspaceGuest(sender, false);
    const lease = entry.panelBinding?.capture(epoch);
    const request = { ...entry.request };
    if ("kind" in request) throw new Error("Slot unavailable");
    const workspace = await this.currentWorkspace(sender, epoch);
    if (!workspace || !lease) throw new Error("Workspace unavailable");
    const result = await this.plugins.slotCall(
      `surface:${entry.id}:${epoch}`,
      entry.owner,
      input,
      {
        projectId: entry.projectId,
        sessionId: request.sessionId,
        workspacePath: workspace.path,
        runId: "user-interface",
        signal: lease.signal,
      },
      request,
    );
    entry.panelBinding!.assert(lease.epoch);
    return result;
  }
  pong(sender: WebContents): void {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (entry) entry.lastPong = Date.now();
  }
  async openConversation(
    sender: WebContents,
    sessionId: string,
  ): Promise<void> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (
      !entry ||
      (entry.slot !== "pal.ui.workbench" && entry.slot !== "pal.ui.panel") ||
      !this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .some((item) => item.id === entry.request.id)
    )
      throw new Error("Conversation navigation unavailable");
    const conversation = await this.conversations.get(
      sessionId as import("@anypal/contracts").SessionId,
    );
    if (!conversation || conversation.deletedAt || !this.entries.has(entry.id))
      throw new Error("Conversation unavailable");
    if (
      conversation.projectId !== entry.projectId &&
      (entry.slot !== "pal.ui.workbench" ||
        (conversation.projectId === "independent"
          ? !this.plugins.canSchedule(entry.owner, entry.projectId)
          : !this.plugins.canSchedule(entry.owner, conversation.projectId) ||
            !this.plugins
              .uiList(conversation.projectId, conversation.id)
              .some(
                (item) =>
                  item.id === entry.request.id && item.owner === entry.owner,
              )))
    )
      throw new Error("Conversation outside surface scope");
    entry.parent.webContents.send("surfaces:open-conversation", {
      projectId: conversation.projectId,
      sessionId,
    });
  }
  async extractConversationAttachment(
    sender: WebContents,
    sessionId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<import("@anypal/contracts").AttachmentExtraction> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    const validate = async () => {
      if (
        !entry ||
        this.entries.get(entry.id) !== entry ||
        "kind" in entry.request ||
        !this.plugins.canReadHistory(entry.owner, entry.projectId)
      )
        throw new Error("Native attachment history unavailable");
      const descriptor = this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find(
          (item) =>
            item.id === entry.request.id &&
            item.owner === entry.owner &&
            item.conversationView,
        );
      if (
        !descriptor ||
        (sessionId !== entry.request.sessionId &&
          descriptor.conversationView?.placement !== "workbench")
      )
        throw new Error("Attachment outside conversation view scope");
      const conversation = await this.conversations.get(
        sessionId as import("@anypal/contracts").SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== entry.projectId ||
        !conversation.messages
          .find((message) => message.id === messageId)
          ?.attachments?.some((attachment) => attachment.id === attachmentId)
      )
        throw new Error("Native attachment source unavailable");
      if (
        this.entries.get(entry.id) !== entry ||
        !this.plugins.canReadHistory(entry.owner, entry.projectId)
      )
        throw new Error("Native attachment history revoked");
    };
    await validate();
    if (!this.attachmentFiles)
      throw new Error("Native attachment extraction unavailable");
    const result = await this.attachmentFiles.extract(attachmentId);
    await validate();
    return result;
  }
  setTheme(sender: WebContents, mode: "system" | "light" | "dark"): void {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.parent.isDestroyed())
      throw new Error("Frontend unavailable");
    entry.parent.webContents.send("app:plugin-theme-request", mode);
  }
  private materialGuest(sender: WebContents): Surface {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    const descriptor =
      entry &&
      this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .find(
          (item) => item.id === entry.request.id && item.owner === entry.owner,
        );
    if (
      !entry ||
      "kind" in entry.request ||
      entry.slot !== "pal.ui.workbench" ||
      descriptor?.conversationView?.placement !== "workbench" ||
      !descriptor.conversationView.materials ||
      !this.plugins.canReadHistory(entry.owner, entry.projectId)
    )
      throw new Error("Material workbench unavailable");
    return entry;
  }
  async uploadMaterials(
    sender: WebContents,
    files: readonly { name: string; bytes: Uint8Array }[],
  ): Promise<import("@anypal/contracts").Attachment[]> {
    const entry = this.materialGuest(sender);
    if (!this.attachmentFiles) throw new Error("Material storage unavailable");
    const release = await this.beginRequest(entry);
    let uploaded: import("@anypal/contracts").Attachment[] = [];
    try {
      if (this.materialGuest(sender) !== entry)
        throw new Error("Material workbench changed");
      uploaded = await this.attachmentFiles.uploadMaterials(
        { owner: entry.owner, projectId: entry.projectId },
        files,
      );
      if (this.materialGuest(sender) !== entry)
        throw new Error("Material workbench changed");
      return uploaded;
    } catch (cause) {
      if (uploaded.length)
        await this.attachmentFiles.remove(uploaded.map((item) => item.id));
      throw cause;
    } finally {
      release();
    }
  }
  async resolveMaterials(
    sender: WebContents,
    ids: readonly string[],
  ): Promise<import("@anypal/contracts").Attachment[]> {
    const entry = this.materialGuest(sender);
    if (!this.attachmentFiles) throw new Error("Material storage unavailable");
    const release = await this.beginRequest(entry);
    try {
      if (this.materialGuest(sender) !== entry)
        throw new Error("Material workbench changed");
      const result = await this.attachmentFiles.resolveMaterials(
        { owner: entry.owner, projectId: entry.projectId },
        ids,
      );
      if (this.materialGuest(sender) !== entry)
        throw new Error("Material workbench changed");
      return result;
    } finally {
      release();
    }
  }
  async extractMaterial(
    sender: WebContents,
    id: string,
  ): Promise<import("@anypal/contracts").AttachmentExtraction> {
    const entry = this.materialGuest(sender);
    if (!this.attachmentFiles)
      throw new Error("Material extraction unavailable");
    const release = await this.beginRequest(entry);
    try {
      if (this.materialGuest(sender) !== entry)
        throw new Error("Material workbench changed");
      const result = await this.attachmentFiles.extractMaterial(
        { owner: entry.owner, projectId: entry.projectId },
        id,
      );
      if (this.materialGuest(sender) !== entry)
        throw new Error("Material workbench changed");
      return result;
    } finally {
      release();
    }
  }
  async focusConversationMessage(
    sender: WebContents,
    messageId: string,
    sessionId?: string,
    mode: "open" | "select" = "open",
  ): Promise<void> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (
      !entry ||
      "kind" in entry.request ||
      !this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .some(
          (item) =>
            item.id === entry.request.id &&
            item.owner === entry.owner &&
            item.conversationView,
        )
    )
      throw new Error("Native conversation view unavailable");
    const descriptor = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) => item.id === entry.request.id && item.owner === entry.owner,
      );
    if (
      sessionId &&
      sessionId !== entry.request.sessionId &&
      descriptor?.conversationView?.placement !== "workbench"
    )
      throw new Error("Cross-session focus requires a conversation workbench");
    const conversation = await this.conversations.get(
      (sessionId ??
        entry.request.sessionId) as import("@anypal/contracts").SessionId,
    );
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.projectId !== entry.projectId ||
      !conversation.messages.some((message) => message.id === messageId)
    )
      throw new Error("Native message unavailable");
    if (
      !this.entries.has(entry.id) ||
      !this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .some(
          (item) =>
            item.id === entry.request.id &&
            item.owner === entry.owner &&
            item.conversationView,
        )
    )
      throw new Error("Native conversation view revoked");
    entry.parent.webContents.send("surfaces:focus-conversation-message", {
      projectId: entry.projectId,
      sessionId: conversation.id,
      messageId,
      mode,
    });
  }
  openSettings(sender: WebContents, page = ""): void {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.slot === "pal.tool.approval")
      throw new Error("Settings unavailable");
    const hostPages = new Set([
      "host-general",
      "host-theme",
      "host-models",
      "host-models-embedding",
      "host-storage",
      "host-notifications",
      "host-accounts",
    ]);
    if (
      page.startsWith("host-")
        ? !hostPages.has(page)
        : !this.plugins
            .settingsList(entry.projectId || null, entry.request.sessionId)
            .some((item) => item.id === entry.owner)
    )
      throw new Error("Settings unavailable");
    if (
      page.startsWith("plugin-details:") &&
      !this.plugins
        .list(entry.projectId)
        .plugins.some(
          (item) => item.manifest.id === page.slice("plugin-details:".length),
        )
    )
      throw new Error("Plugin unavailable");
    entry.parent.webContents.send("surfaces:open-settings", {
      id: entry.owner,
      page,
    });
  }
  async openPanel(
    sender: WebContents,
    id: string,
    resource?: string,
  ): Promise<void> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.slot === "pal.tool.approval" || "kind" in entry.request)
      throw new Error("Panel action unavailable");
    const target = this.plugins
      .uiList(entry.projectId, entry.request.sessionId)
      .find(
        (item) =>
          item.id === id &&
          item.owner === entry.owner &&
          item.slot === "pal.ui.panel",
      );
    if (!target) throw new Error("Panel must belong to this plugin");
    const release = await this.beginRequest(entry);
    try {
      const view = await this.requestUi({
        id,
        ...(resource ? { resource } : {}),
        sessionId: entry.request.sessionId,
        locale: entry.request.locale,
      });
      if (!this.entries.has(entry.id)) throw new Error("Frontend closed");
      entry.parent.webContents.send("surfaces:open-panel", {
        id,
        sessionId: entry.request.sessionId,
        title: view.title,
        ...(resource ? { resource } : {}),
      });
    } finally {
      release();
    }
  }
  async openFile(sender: WebContents, path: string): Promise<void> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.slot === "pal.tool.approval" || "kind" in entry.request)
      throw new Error("File navigation unavailable");
    if (
      /^(?:[A-Za-z]:|[\\/])/.test(path) ||
      path.includes("\0") ||
      path
        .split(/[\\/]/)
        .some((part) => part === ".." || part.toLowerCase() === ".git")
    )
      throw new Error("Expected a workspace-relative file path");
    const descriptors = this.plugins.uiList(
      entry.projectId,
      entry.request.sessionId,
    );
    if (
      !descriptors.some(
        (item) => item.owner === entry.owner && item.id === entry.request.id,
      )
    )
      throw new Error("Source plugin unavailable");
    const target = descriptors.find(
      (item) => item.slot === "pal.ui.panel" && item.accepts === "file",
    );
    if (!target)
      throw new Error("没有可用的文件浏览器 / No file viewer enabled");
    const release = await this.beginRequest(entry);
    try {
      const resource = JSON.stringify({ path });
      const view = await this.requestUi({
        id: target.id,
        resource,
        sessionId: entry.request.sessionId,
        locale: entry.request.locale,
      });
      if (!this.entries.has(entry.id)) throw new Error("Frontend closed");
      entry.parent.webContents.send("surfaces:open-panel", {
        id: target.id,
        resource,
        sessionId: entry.request.sessionId,
        title: view.title,
      });
    } finally {
      release();
    }
  }
  private workspaceGuest(sender: WebContents, requireFileRead = true): Surface {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (
      !entry ||
      entry.slot !== "pal.ui.panel" ||
      "kind" in entry.request ||
      entry.parent.isDestroyed() ||
      sender.isDestroyed() ||
      (requireFileRead &&
        !this.plugins.canReadWorkspace(entry.owner, entry.projectId)) ||
      !this.plugins
        .uiList(entry.projectId, entry.request.sessionId)
        .some(
          (item) => item.id === entry.request.id && item.owner === entry.owner,
        )
    )
      throw new Error("Workspace access unavailable");
    return entry;
  }
  async currentContext(sender: WebContents, epoch = 0) {
    const entry = this.workspaceGuest(sender, false);
    const workspace = await this.currentWorkspace(sender, epoch, false);
    return {
      active: true,
      revision: entry.panelBinding?.epoch ?? 0,
      project: { id: entry.projectId },
      session: entry.request.sessionId ? { id: entry.request.sessionId } : null,
      workspace: workspace ? { path: workspace.path } : null,
    };
  }
  async currentWorkspace(
    sender: WebContents,
    epoch = 0,
    requireFileRead = true,
  ) {
    const entry = this.workspaceGuest(sender, false);
    const lease = entry.panelBinding?.capture(epoch);
    const operation = this.plugins.configurationDirectory(
      entry.projectId,
      entry.request.sessionId,
    );
    const path = await (lease
      ? cancellable(operation, lease.signal)
      : operation);
    this.workspaceGuest(sender, requireFileRead);
    if (lease) entry.panelBinding!.assert(lease.epoch);
    if (entry.workspacePath !== undefined && path !== entry.workspacePath)
      throw new Error("Workspace directory changed; reopen this panel");
    return path ? { projectId: entry.projectId, path } : null;
  }
  copyText(sender: WebContents, text: string): void {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || entry.parent.isDestroyed() || sender.isDestroyed())
      throw Error("Unknown plugin surface");
    clipboard.writeText(text);
  }
  disposeAll(): void {
    clearInterval(this.watchdog);
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    for (const entry of [...this.entries.values()]) this.dispose(entry);
    this.resizeGuide.dispose();
  }
  async settingsCommand(
    sender: WebContents,
    id: string,
    input: unknown,
  ): Promise<unknown> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || !("kind" in entry.request))
      throw new Error("Settings surface required");
    const request = entry.request;
    if (request.projectId !== null) this.validateProject(request.projectId);
    const encoded = JSON.stringify(input);
    if (encoded === undefined || encoded.length > 4000)
      throw new Error("Settings command input too large");
    const signal = (entry.publicController ??= new AbortController()).signal;
    const release = await this.beginRequest(entry);
    try {
      signal.throwIfAborted();
      const result = await this.plugins.settingsCommand(
        entry.owner,
        request.projectId,
        id,
        input,
        { signal, locale: request.locale },
      );
      signal.throwIfAborted();
      if (this.entries.get(entry.id) !== entry)
        throw new Error("Settings surface closed");
      if (JSON.stringify(result ?? null).length > 100000)
        throw new Error("Settings response too large");
      return result;
    } finally {
      release();
    }
  }
  async settings(
    sender: WebContents,
    operation: "read" | "save" | "pickFile",
    value?: {
      revision?: number;
      overrides?: import("@anypal/contracts").PluginConfigValues;
    },
  ): Promise<unknown> {
    const entry = [...this.entries.values()].find(
      (item) => item.view.webContents === sender,
    );
    if (!entry || !("kind" in entry.request))
      throw new Error("Settings surface required");
    const release = await this.beginRequest(entry);
    try {
      if (operation === "read")
        return await this.plugins.config.fresh(entry.owner);
      if (operation === "save")
        return await this.plugins.updateConfig({
          id: entry.owner,

          revision: value!.revision!,
          overrides: value!.overrides!,
        });
      if (operation === "pickFile") {
        const result = await dialog.showOpenDialog(entry.parent, {
          properties: ["openFile"],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
      }
      throw new Error("Unknown settings operation");
    } finally {
      release();
    }
  }
  private async beginRequest(entry: Surface): Promise<() => void> {
    // Serialize actions and reads: normal overlap is not abusive traffic.
    // Bound queued work and pace bursts instead of rejecting ordinary refreshes.
    if ((entry.queuedRequests ?? 0) >= UI_MAX_QUEUED_REQUESTS)
      throw new Error("Frontend request queue full");
    entry.queuedRequests = (entry.queuedRequests ?? 0) + 1;
    const previous = entry.requestTail;
    let unlock!: () => void;
    entry.requestTail = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const release = () => {
      entry.queuedRequests!--;
      unlock();
    };
    await previous;
    try {
      if (
        entry.calls >= UI_REQUESTS_PER_SECOND &&
        Date.now() - entry.lastCall < 1000
      )
        await new Promise((resolve) =>
          setTimeout(resolve, 1000 - (Date.now() - entry.lastCall)),
        );
      if (!this.entries.has(entry.id)) throw new Error("Frontend closed");
      if (Date.now() - entry.lastCall >= 1000) {
        entry.calls = 0;
        entry.lastCall = Date.now();
      }
      entry.calls++;
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }
  private dispose(entry: Surface): void {
    this.frontendServices.revoke(entry);
    entry.publicController?.abort(new Error("Frontend closed"));
    if (entry.panelBinding?.active) {
      for (const other of this.entries.values()) {
        if (
          other !== entry &&
          other.parent === entry.parent &&
          other.panelGroup === entry.panelGroup &&
          other.presenting
        ) {
          delete other.presenting;
          other.view.setVisible(false);
          for (const attachment of this.attachments) attachment.layout(other);
        }
      }
    }
    entry.panelBinding?.suspend();
    if (!this.entries.delete(entry.id)) return;
    clearTimeout(entry.themeRetry);
    entry.disposeVisibility?.();
    for (const attachment of this.attachments) attachment.close(entry);
    if (!entry.parent.isDestroyed()) {
      if (!entry.composerFrame && entry.view instanceof WebContentsView)
        entry.parent.contentView.removeChildView(entry.view);
      entry.parent.webContents.send("surfaces:closed", entry.id);
    }
    const contents = entry.view.webContents;
    if (entry.view instanceof GuestPageView) guestPageHost().remove(entry.id);
    if (!contents.isDestroyed()) {
      contents.close();
    }
  }
}
