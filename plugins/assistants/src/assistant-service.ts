import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type {
  ConversationPatch,
  SessionId,
  ConversationWorkspaceBinding,
} from "@yomni/contracts";
import type {
  ConversationWorkflowSnapshot as NativeConversation,
  ConversationWorkflowSummary as NativeConversationSummary,
} from "@yomni/contracts/conversation-workflow";
import type {
  AssistantInput,
  AssistantSummary,
  AssistantConversationIdentity,
  Conversation,
  ConversationSummary,
} from "../shared/types";
import { readJson, writeJson } from "./atomic-json";
import type { AssistantMemoryService } from "./assistant-memory-service";

export interface AssistantServicePorts {
  readonly conversations: {
    create(
      projectId: string | undefined,
      binding: ConversationWorkspaceBinding,
    ): Promise<NativeConversation>;
    get(id: SessionId): Promise<NativeConversation | null>;
    getForDisplay?(id: SessionId): Promise<NativeConversation | null>;
    list(): Promise<readonly NativeConversationSummary[]>;
    update(
      id: SessionId,
      patch: ConversationPatch,
    ): Promise<NativeConversation>;
    bind(
      id: SessionId,
      projectId: string | undefined,
      binding: ConversationWorkspaceBinding,
    ): Promise<NativeConversation>;
  };
  readonly projects: { get(id: string): Promise<unknown> };
  readonly resources: {
    register(
      path: string,
      label: string,
    ): Promise<ConversationWorkspaceBinding>;
  };
  readonly now?: () => string;
  readonly id?: () => string;
}
interface State {
  version: 1;
  assistants: AssistantSummary[];
  sessions: Record<string, AssistantConversationIdentity>;
}
const source = "yomni.app-assistants.source";
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim();
const pathKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const validIdentity = (
  value: unknown,
): value is AssistantConversationIdentity => {
  const identity = value as AssistantConversationIdentity | undefined;
  return (
    !!identity &&
    nonempty(identity.id) &&
    ["chat", "task"].includes(identity.kind)
  );
};
function validateInput(input: Partial<AssistantInput>) {
  if (
    (input.name !== undefined && !nonempty(input.name)) ||
    (input.avatar !== undefined && !nonempty(input.avatar)) ||
    (input.prompt !== undefined && typeof input.prompt !== "string") ||
    (input.memoryEnabled !== undefined &&
      typeof input.memoryEnabled !== "boolean") ||
    (input.tools !== undefined &&
      input.tools !== "inherit" &&
      (!Array.isArray(input.tools) ||
        input.tools.some((id) => !nonempty(id)))) ||
    (input.childAgents !== undefined &&
      (!Array.isArray(input.childAgents) ||
        input.childAgents.some(
          (ref) => !ref || !nonempty(ref.id) || !nonempty(ref.source),
        ) ||
        new Set(input.childAgents.map((ref) => `${ref.source}\0${ref.id}`))
          .size !== input.childAgents.length)) ||
    (input.selection != null &&
      (!nonempty(input.selection.profileId) ||
        !nonempty(input.selection.model) ||
        !nonempty(input.selection.reasoningEffort)))
  )
    throw new Error(
      "Check the assistant name, instructions, model, tools and subagents.",
    );
}

/** Owns assistant identities and navigation; chats belong to the conversation workflow provider. */
export class AssistantService {
  private state: State = {
    version: 1,
    assistants: [],
    sessions: {},
  };
  private committed = structuredClone(this.state);
  private queue: Promise<unknown> = Promise.resolve();
  private initialized = false;
  private disposed = false;
  private stopping?: Promise<void>;
  private mappingDirty = false;
  private readonly listeners = new Set<() => void>();
  private readonly deletionListeners = new Set<
    (id: SessionId) => Promise<void>
  >();
  private readonly stoppingListeners = new Set<() => Promise<void>>();
  private readonly file: string;
  private readonly workspaceDirectory: string;
  private readonly now: () => string;
  private readonly id: () => string;
  constructor(
    directory: string,
    private readonly ports: AssistantServicePorts,
    readonly memory: AssistantMemoryService,
  ) {
    this.file = join(directory, "assistants.json");
    this.workspaceDirectory = resolve(directory, "workspaces");
    this.now = ports.now ?? (() => new Date().toISOString());
    this.id = ports.id ?? randomUUID;
    memory.onChanged(() => this.changed());
  }

  initialize(): Promise<void> {
    return this.serialize(async () => {
      if (this.initialized) return;
      const loaded = await readJson<Partial<State> | null>(this.file, null);
      const saved = loaded ?? { version: 1, assistants: [], sessions: {} };
      if (
        saved.version !== 1 ||
        !Array.isArray(saved.assistants) ||
        saved.assistants.some(
          (item) =>
            !item ||
            !nonempty(item.id) ||
            !nonempty(item.name) ||
            typeof item.prompt !== "string" ||
            item.executor?.source !== source ||
            item.executor.id !== item.id,
        ) ||
        new Set(saved.assistants.map((item) => item.id)).size !==
          saved.assistants.length
      )
        throw new Error(
          "Assistant data could not be loaded. Restore the saved assistant data and reopen the plugin.",
        );
      this.state = {
        version: 1,
        assistants: saved.assistants,
        sessions: {},
      };
      for (const [sessionId, identity] of Object.entries(saved.sessions ?? {}))
        if (
          validIdentity(identity) &&
          this.state.assistants.some((item) => item.id === identity.id)
        )
          this.state.sessions[sessionId] = structuredClone(identity);
      if (!loaded)
        this.state.assistants.push(
          await this.newIdentity({
            name: "My companion",
            prompt:
              "You are a personal companion. Help the user complete their work and follow their current instructions and preferences.",
          }),
        );
      for (const assistant of this.state.assistants) {
        const workspacePath = await this.ensureDirectory(
          assistant.id,
          assistant.workspacePath,
        );
        if (workspacePath !== assistant.workspacePath)
          this.replace({ ...assistant, workspacePath });
        await this.memory.register(assistant.id);
        this.memory.setEnabled(assistant.id, assistant.memoryEnabled);
      }
      await this.persist();
      this.initialized = true;
      this.changed();
    });
  }

  list(): readonly AssistantSummary[] {
    this.assertReady();
    return structuredClone(
      [...this.state.assistants].sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      ),
    );
  }
  get(id: string): AssistantSummary {
    this.assertReady();
    const item = this.state.assistants.find((entry) => entry.id === id);
    if (!item)
      throw new Error(
        "This assistant is unavailable. Select another assistant or create one.",
      );
    return structuredClone(item);
  }
  sessionIdentity(id: string): AssistantConversationIdentity | undefined {
    const identity = this.state.sessions[id];
    return identity ? structuredClone(identity) : undefined;
  }
  assistantForWorkspace(
    path: string | undefined,
  ): AssistantSummary | undefined {
    const item = path
      ? this.state.assistants.find(
          (entry) => pathKey(entry.workspacePath) === pathKey(path),
        )
      : undefined;
    return item ? structuredClone(item) : undefined;
  }
  identifyConversation(
    conversation: NativeConversationSummary,
  ): AssistantConversationIdentity | undefined {
    const known = this.sessionIdentity(conversation.id);
    if (known) return known;
    const parent = conversation.delegationSource
      ? this.state.sessions[conversation.delegationSource.parentSessionId]
      : undefined;
    if (parent) return { id: parent.id, kind: "task" };
    const byPath = this.assistantForWorkspace(
      conversation.workspaceBinding?.path,
    );
    if (!byPath) return undefined;
    return {
      id: byPath.id,
      kind:
        conversation.delegationSource ||
        (conversation as NativeConversation).scheduledSource ||
        (conversation as NativeConversation).delegateExecution
          ? "task"
          : "chat",
    };
  }

  create(input: AssistantInput): Promise<AssistantSummary> {
    return this.serialize(async () => {
      this.assertReady();
      validateInput(input);
      const assistant = await this.newIdentity(input);
      this.state.assistants.push(assistant);
      await this.memory.register(assistant.id);
      this.memory.setEnabled(assistant.id, assistant.memoryEnabled);
      await this.persist();
      return structuredClone(assistant);
    });
  }
  update(
    input: Partial<AssistantInput> & { id: string },
  ): Promise<AssistantSummary> {
    return this.serialize(async () => {
      this.assertReady();
      validateInput(input);
      const current = this.get(input.id);
      const { id: _id, selection, ...patch } = input;
      const next: AssistantSummary = {
        ...current,
        ...structuredClone(patch),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(selection ? { selection: structuredClone(selection) } : {}),
        updatedAt: this.now(),
      };
      if (selection === null)
        delete (next as { selection?: unknown }).selection;
      this.replace(next);
      this.memory.setEnabled(next.id, next.memoryEnabled);
      await this.persist();
      return structuredClone(next);
    });
  }
  remove(id: string): Promise<void> {
    return this.serialize(async () => {
      this.get(id);
      await this.memory.remove(id);
      this.state.assistants = this.state.assistants.filter(
        (item) => item.id !== id,
      );
      for (const [sessionId, identity] of Object.entries(this.state.sessions))
        if (identity.id === id) delete this.state.sessions[sessionId];
      await this.persist();
    });
  }
  open(
    id: string,
    options: { readonly fresh?: boolean; readonly projectId?: string } = {},
  ): Promise<Conversation> {
    return this.serialize(async () => {
      const assistant = this.get(id);
      const projectId = options.projectId;
      if (projectId) await this.ports.projects.get(projectId);
      let conversation =
        !options.fresh && assistant.mainSessionId
          ? await this.readConversation(assistant.mainSessionId)
          : null;
      if (
        conversation &&
        (conversation.assistant?.id !== id ||
          conversation.assistant.kind !== "chat" ||
          conversation.deletedAt ||
          (options.projectId && conversation.projectId !== options.projectId))
      )
        conversation = null;
      if (!conversation && !options.fresh) {
        const rows = await this.ownedConversations(id);
        const recent = rows.find(
          (item) =>
            !item.archived &&
            (!options.projectId || item.projectId === options.projectId),
        );
        if (recent) conversation = await this.readConversation(recent.id);
      }
      if (!conversation) {
        const created = await this.ports.conversations.create(
          projectId,
          await this.workspaceBinding(assistant),
        );
        this.remember(created.id, { id, kind: "chat" });
        await this.persist();
        conversation = this.projectConversation(
          await this.ports.conversations.update(created.id, {
            title: assistant.name,
            hidden: true,
          }),
        );
      } else {
        conversation = await this.bindWorkspace(conversation, assistant);
        if (!conversation.hidden)
          conversation = this.projectConversation(
            await this.ports.conversations.update(conversation.id, {
              hidden: true,
            }),
          );
      }
      this.replace({
        ...assistant,
        mainSessionId: conversation.id,
        updatedAt: this.now(),
      });
      await this.persist();
      return structuredClone(conversation);
    });
  }
  conversations(id: string): Promise<ConversationSummary[]> {
    return this.serialize(async () => {
      this.get(id);
      const entries = await this.ownedConversations(id);
      if (this.mappingDirty) await this.persist();
      return structuredClone(entries);
    });
  }
  conversation(id: SessionId, display = false): Promise<Conversation | null> {
    return this.serialize(async () => {
      this.assertReady();
      const result = await this.readConversation(id, display);
      if (this.mappingDirty) await this.persist();
      return result;
    });
  }
  async onSessionDeleted(id: SessionId): Promise<void> {
    await Promise.all(
      [...this.deletionListeners].map((listener) => listener(id)),
    );
    return this.serialize(async () => {
      if (!this.state.sessions[id]) return;
      delete this.state.sessions[id];
      await this.persist();
    });
  }
  onDeletingSession(listener: (id: SessionId) => Promise<void>): () => void {
    this.deletionListeners.add(listener);
    return () => this.deletionListeners.delete(listener);
  }
  onStopping(listener: () => Promise<void>): () => void {
    this.stoppingListeners.add(listener);
    return () => this.stoppingListeners.delete(listener);
  }
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  dispose(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.disposed = true;
    this.stopping = Promise.all(
      [...this.stoppingListeners].map((listener) => listener()),
    )
      .then(() => this.queue)
      .then(async () => {
        await this.memory.dispose();
        this.listeners.clear();
        this.deletionListeners.clear();
        this.stoppingListeners.clear();
      });
    return this.stopping;
  }

  private async newIdentity(input: AssistantInput): Promise<AssistantSummary> {
    const id = this.id(),
      now = this.now();
    return {
      id,
      name: input.name.trim(),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
      prompt: input.prompt,
      memoryEnabled: input.memoryEnabled ?? true,
      executor: { source, id },
      workspacePath: await this.ensureDirectory(id),
      createdAt: now,
      updatedAt: now,
      ...(input.selection
        ? { selection: structuredClone(input.selection) }
        : {}),
      ...(input.tools !== undefined
        ? { tools: structuredClone(input.tools) }
        : {}),
      ...(input.childAgents
        ? { childAgents: structuredClone(input.childAgents) }
        : {}),
    };
  }
  private async ensureDirectory(id: string, saved?: string): Promise<string> {
    if (saved !== undefined && (!saved || !isAbsolute(saved)))
      throw new Error("The saved assistant workspace is unavailable.");
    const directory =
      saved ??
      join(
        this.workspaceDirectory,
        createHash("sha256").update(id).digest("hex"),
      );
    await mkdir(directory, { recursive: true });
    return realpath(directory);
  }
  private workspaceBinding(
    assistant: AssistantSummary,
  ): Promise<ConversationWorkspaceBinding> {
    return this.ports.resources.register(
      assistant.workspacePath,
      assistant.name,
    );
  }
  private remember(id: string, identity: AssistantConversationIdentity) {
    if (JSON.stringify(this.state.sessions[id]) === JSON.stringify(identity))
      return;
    this.state.sessions[id] = structuredClone(identity);
    this.mappingDirty = true;
  }
  private projectConversation(raw: NativeConversation): Conversation {
    const identity = this.identifyConversation(raw);
    if (identity) this.remember(raw.id, identity);
    return { ...raw, ...(identity ? { assistant: identity } : {}) };
  }
  private async readConversation(
    id: SessionId,
    display = false,
    visited = new Set<string>(),
  ): Promise<Conversation | null> {
    if (visited.has(id)) return null;
    visited.add(id);
    const read = display ? this.ports.conversations.getForDisplay : undefined;
    const raw = await (read?.(id) ?? this.ports.conversations.get(id));
    if (!raw || raw.deletedAt) return null;
    if (
      raw.delegationSource &&
      !this.state.sessions[raw.delegationSource.parentSessionId]
    )
      await this.readConversation(
        raw.delegationSource.parentSessionId,
        display,
        visited,
      );
    return this.projectConversation(raw);
  }
  private async ownedConversations(id: string): Promise<ConversationSummary[]> {
    const rows = await this.ports.conversations.list();
    return rows
      .flatMap((row) => {
        const identity = this.identifyConversation(row);
        if (
          !identity ||
          identity.id !== id ||
          identity.kind !== "chat" ||
          row.deletedAt
        )
          return [];
        this.remember(row.id, identity);
        return [{ ...row, assistant: identity }];
      })
      .sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      );
  }
  private async bindWorkspace(
    conversation: Conversation,
    assistant: AssistantSummary,
  ): Promise<Conversation> {
    const binding = await this.workspaceBinding(assistant);
    if (
      conversation.workspaceBinding?.resourceId === binding.resourceId &&
      pathKey(conversation.workspaceBinding.path) === pathKey(binding.path)
    )
      return conversation;
    if (
      conversation.delegationSource ||
      conversation.scheduledSource ||
      conversation.delegateExecution ||
      conversation.toolExecution ||
      conversation.pendingInputs?.length ||
      (conversation.run &&
        ["starting", "running", "pause-requested", "paused"].includes(
          conversation.run.status,
        ))
    )
      throw new Error(
        "Resolve the pending action in this chat or start a new chat before changing its workspace.",
      );
    return this.projectConversation(
      await this.ports.conversations.bind(
        conversation.id,
        conversation.projectId,
        binding,
      ),
    );
  }
  private replace(value: AssistantSummary) {
    this.state.assistants = this.state.assistants.map((item) =>
      item.id === value.id ? value : item,
    );
  }
  private async persist() {
    await writeJson(this.file, this.state);
    this.committed = structuredClone(this.state);
    this.mappingDirty = false;
    this.changed();
  }
  private changed() {
    for (const listener of this.listeners)
      try {
        listener();
      } catch {
        /* Observers cannot roll back saved data. */
      }
  }
  private assertReady() {
    if (!this.initialized || this.disposed)
      throw new Error("Assistant service is unavailable.");
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation).catch((error) => {
      this.state = structuredClone(this.committed);
      this.mappingDirty = false;
      throw error;
    });
    this.queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
}
