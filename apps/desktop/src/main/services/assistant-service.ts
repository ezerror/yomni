import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type {
  AssistantInput,
  AssistantRunPort,
  AssistantSummary,
  AssistantTask,
  Conversation,
  ConversationSummary,
  ModelSelection,
  RunEvent,
  SessionId,
} from "@anypal/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import type { AssistantMemoryService } from "./assistant-memory-service";

export interface AssistantServicePorts {
  readonly conversations: {
    createAssistant(
      projectId: string,
      assistant: NonNullable<ConversationSummary["assistant"]>,
      title: string,
      workspaceBinding?: NonNullable<ConversationSummary["workspaceBinding"]>,
    ): Promise<Conversation>;
    get(id: SessionId): Promise<Conversation | null | undefined>;
    listAssistants(id: string): Promise<readonly ConversationSummary[]>;
    setWorkspaceBinding(
      id: SessionId,
      projectId: string,
      binding?: NonNullable<ConversationSummary["workspaceBinding"]>,
    ): Promise<Conversation>;
    /** False leaves delivery pending unless the stable message already exists. */
    appendAssistantResult(
      sessionId: SessionId,
      messageId: string,
      content: string,
    ): Promise<boolean>;
  };
  readonly runs: () => AssistantRunPort;
  readonly selection: () => Promise<ModelSelection>;
  readonly validateProject: (id: string) => void;
  readonly now?: () => string;
  readonly id?: () => string;
}

type StartTaskInput = {
  readonly assistantId: string;
  readonly originSessionId: SessionId;
  readonly title: string;
  readonly prompt: string;
  readonly projectId?: string;
  readonly selection?: ModelSelection;
  readonly at?: string;
  readonly intervalSeconds?: number;
};

interface StoredTask extends AssistantTask {
  readonly proactiveCare?: boolean;
  readonly selection?: ModelSelection;
  readonly deliveredAt?: string;
  readonly deliverySkipped?: boolean;
  readonly nextTaskId?: string;
  readonly recurrenceStopped?: boolean;
}

interface State {
  version: 1;
  assistants: AssistantSummary[];
  tasks: StoredTask[];
}

const defaultPrompt =
  "You are a personal assistant. Help the user complete their work, use available tools when needed, and keep useful context across conversations. Follow the user's current instructions and preferences. Delegate a bounded task to a configured child agent when it will help.";
const activeStatuses = new Set<AssistantTask["status"]>(["queued", "running"]);
const taskStatuses = new Set<AssistantTask["status"]>([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
const source = "pal.app-assistants.source";
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

function publicTask(task: StoredTask): AssistantTask {
  const {
    proactiveCare: _proactiveCare,
    selection: _selection,
    deliveredAt: _deliveredAt,
    deliverySkipped: _deliverySkipped,
    nextTaskId: _nextTaskId,
    recurrenceStopped: _recurrenceStopped,
    ...value
  } = task;
  return structuredClone(value);
}

function newestFirst<T extends { id: string; updatedAt: string }>(a: T, b: T) {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function validateSelection(selection: ModelSelection | undefined | null) {
  if (
    selection != null &&
    (!nonempty(selection.profileId) ||
      !nonempty(selection.model) ||
      !nonempty(selection.reasoningEffort))
  )
    throw new Error("Select an available model for this assistant");
}

function validateInput(input: Partial<AssistantInput>) {
  if (
    (input.name !== undefined &&
      (!nonempty(input.name) || input.name.trim().length > 120)) ||
    (input.prompt !== undefined &&
      (typeof input.prompt !== "string" || input.prompt.length > 32000)) ||
    (input.memoryEnabled !== undefined &&
      typeof input.memoryEnabled !== "boolean") ||
    (input.tools !== undefined &&
      input.tools !== "inherit" &&
      (!Array.isArray(input.tools) ||
        input.tools.length > 256 ||
        input.tools.some((id) => !nonempty(id)))) ||
    (input.childAgents !== undefined &&
      (!Array.isArray(input.childAgents) ||
        input.childAgents.length > 32 ||
        input.childAgents.some(
          (ref) => !ref || !nonempty(ref.source) || !nonempty(ref.id),
        ) ||
        new Set(input.childAgents.map((ref) => `${ref.source}\0${ref.id}`))
          .size !== input.childAgents.length))
  )
    throw new Error(
      "Check the assistant name, instructions, tools and child agents",
    );
  validateSelection(input.selection);
}

/** Long-lived identities and detached work share the existing host execution engine. */
export class AssistantService {
  private state: State = { version: 1, assistants: [], tasks: [] };
  private committed: State = structuredClone(this.state);
  private initialized = false;
  private disposed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly listeners = new Set<() => void>();
  private lastCareCheck = 0;
  private readonly now: () => string;
  private readonly id: () => string;
  private readonly file: string;
  private readonly workspaceDirectory: string;

  constructor(
    directory: string,
    private readonly ports: AssistantServicePorts,
    readonly memory: AssistantMemoryService,
  ) {
    this.file = join(directory, "assistants.json");
    this.workspaceDirectory = resolve(directory, "workspaces");
    this.memory.onChanged(() => this.changed());
    this.now = ports.now ?? (() => new Date().toISOString());
    this.id = ports.id ?? randomUUID;
  }

  initialize(): Promise<void> {
    return this.serialize(async () => {
      if (this.initialized) return;
      const state = await readJson<State>(this.file, {
        version: 1,
        assistants: [],
        tasks: [],
      });
      if (
        !state ||
        state.version !== 1 ||
        !Array.isArray(state.assistants) ||
        !Array.isArray(state.tasks) ||
        new Set(state.assistants.map((item) => item?.id)).size !==
          state.assistants.length ||
        new Set(state.tasks.map((item) => item?.id)).size !==
          state.tasks.length ||
        state.assistants.some(
          (item) =>
            !item ||
            !nonempty(item.id) ||
            !nonempty(item.name) ||
            typeof item.prompt !== "string" ||
            (item.workspacePath !== undefined &&
              (!nonempty(item.workspacePath) ||
                !isAbsolute(item.workspacePath))) ||
            item.executor?.source !== source ||
            item.executor.id !== item.id,
        ) ||
        state.tasks.some(
          (item) =>
            !item ||
            !nonempty(item.id) ||
            !nonempty(item.assistantId) ||
            !nonempty(item.originSessionId) ||
            !nonempty(item.sessionId) ||
            !taskStatuses.has(item.status) ||
            !state.assistants.some(
              (assistant) => assistant.id === item.assistantId,
            ),
        )
      )
        throw new Error(
          "Assistant data could not be read; its contents were preserved",
        );
      this.state = state;
      this.committed = structuredClone(state);
      let changed = false;
      if (!state.assistants.length) {
        const now = this.now();
        const id = this.id();
        state.assistants.push({
          id,
          name: "My assistant",
          prompt: defaultPrompt,
          executor: { source, id },
          memoryEnabled: true,
          workspacePath: await this.ensureDirectory(id),
          tools: "inherit",
          createdAt: now,
          updatedAt: now,
        });
        changed = true;
      }
      for (const assistant of [...state.assistants]) {
        await this.memory.register(assistant.id);
        this.memory.setEnabled(assistant.id, assistant.memoryEnabled);
        const workspacePath = await this.ensureDirectory(
          assistant.id,
          assistant.workspacePath,
        );
        if (workspacePath !== assistant.workspacePath) {
          this.replaceAssistant({ ...assistant, workspacePath });
          changed = true;
        }
        for (const row of await this.ports.conversations.listAssistants(
          assistant.id,
        )) {
          const conversation = await this.ports.conversations.get(row.id);
          if (!conversation || conversation.delegationSource) continue;
          // A saved tool checkpoint must keep its original working directory until resolved.
          if (this.workspaceChangeBlocked(conversation)) continue;
          await this.bindWorkspace(
            conversation,
            this.state.assistants.find((item) => item.id === assistant.id)!,
          );
        }
      }
      for (const task of [...state.tasks]) {
        if (task.status !== "running") continue;
        const conversation = await this.ports.conversations.get(task.sessionId);
        const run = conversation?.run;
        if (
          run &&
          (!task.runId || run.runId === task.runId) &&
          ["completed", "failed", "cancelled"].includes(run.status)
        ) {
          await this.finish(
            { ...task, runId: run.runId },
            run.status as "completed" | "failed" | "cancelled",
            conversation!,
          );
        } else {
          this.replaceTask({
            ...task,
            status: "interrupted",
            updatedAt: this.now(),
            result:
              "This task was interrupted when PAL stopped. Review its progress before starting another task.",
          });
        }
        changed = true;
      }
      if (changed) await this.persist();
      this.initialized = true;
      this.changed();
    });
  }

  list(): AssistantSummary[] {
    this.assertReady();
    return structuredClone([...this.state.assistants].sort(newestFirst));
  }

  get(id: string): AssistantSummary {
    this.assertReady();
    const assistant = this.state.assistants.find((item) => item.id === id);
    if (!assistant) throw new Error("This assistant is no longer available");
    return structuredClone(assistant);
  }

  create(input: AssistantInput): Promise<AssistantSummary> {
    return this.serialize(async () => {
      this.assertReady();
      validateInput(input);
      if (!nonempty(input.name) || typeof input.prompt !== "string")
        throw new Error("Enter an assistant name and instructions");
      const id = this.id();
      const now = this.now();
      const assistant: AssistantSummary = {
        id,
        name: input.name.trim(),
        prompt: input.prompt,
        executor: { source, id },
        memoryEnabled: input.memoryEnabled ?? true,
        workspacePath: await this.ensureDirectory(id),
        tools: input.tools ?? "inherit",
        ...(input.selection ? { selection: input.selection } : {}),
        ...(input.childAgents ? { childAgents: input.childAgents } : {}),
        createdAt: now,
        updatedAt: now,
      };
      this.state.assistants.push(structuredClone(assistant));
      await this.persist();
      return structuredClone(assistant);
    });
  }

  update(
    input: Partial<AssistantInput> & { readonly id: string },
  ): Promise<AssistantSummary> {
    return this.serialize(async () => {
      const current = this.get(input.id);
      validateInput(input);
      const { id: _id, selection, ...patch } = input;
      const fields = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      );
      const next: AssistantSummary = {
        ...current,
        ...structuredClone(fields),
        ...(selection ? { selection: structuredClone(selection) } : {}),
        name: input.name?.trim() ?? current.name,
        updatedAt: this.now(),
      };
      if (selection === null)
        delete (next as { selection?: ModelSelection }).selection;
      this.replaceAssistant(next);
      this.memory.setEnabled(next.id, next.memoryEnabled);
      await this.persist();
      return structuredClone(next);
    });
  }

  remove(id: string): Promise<void> {
    return this.serialize(async () => {
      this.get(id);
      for (const task of this.state.tasks) {
        if (task.assistantId === id && task.status === "running") {
          const runId =
            task.runId ??
            (await this.ports.conversations.get(task.sessionId))?.run?.runId;
          if (runId) this.ports.runs().cancel(runId);
        }
      }
      await this.memory.remove(id);
      this.state.assistants = this.state.assistants.filter(
        (item) => item.id !== id,
      );
      this.state.tasks = this.state.tasks.filter(
        (item) => item.assistantId !== id,
      );
      await this.persist();
    });
  }

  /** Host startup and tool contexts use the persisted identity's directory, never a UI path. */
  async prepareWorkspace(sessionId: string): Promise<void> {
    this.assertReady();
    const conversation = await this.ports.conversations.get(
      sessionId as SessionId,
    );
    if (!conversation?.assistant) return;
    const assistant = this.get(conversation.assistant.id);
    if (conversation.delegationSource) {
      const parent = await this.ports.conversations.get(
        conversation.delegationSource.parentSessionId,
      );
      if (!parent || parent.assistant?.id !== assistant.id)
        throw new Error(
          "The parent assistant workspace is unavailable. Open the assistant and start a new task.",
        );
      await this.bindWorkspace(parent, assistant);
      return;
    }
    await this.bindWorkspace(conversation, assistant);
  }

  private async ensureDirectory(
    id: string,
    savedPath?: string,
  ): Promise<string> {
    const directory =
      savedPath ??
      join(
        this.workspaceDirectory,
        createHash("sha256").update(id).digest("hex"),
      );
    await mkdir(directory, { recursive: true });
    return realpath(directory);
  }

  private workspaceBinding(assistant: AssistantSummary) {
    return {
      resourceId: `assistant:${assistant.id}`,
      path: assistant.workspacePath,
    };
  }

  private workspaceChangeBlocked(conversation: Conversation): boolean {
    return Boolean(
      conversation.toolExecution ||
        conversation.pendingInputs?.length ||
        (conversation.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            conversation.run.status,
          )),
    );
  }

  private async bindWorkspace(
    conversation: Conversation,
    assistant: AssistantSummary,
  ): Promise<Conversation> {
    await this.ensureDirectory(assistant.id, assistant.workspacePath);
    const binding = this.workspaceBinding(assistant);
    if (
      conversation.workspaceBinding?.resourceId === binding.resourceId &&
      conversation.workspaceBinding.path === binding.path
    )
      return conversation;
    if (this.workspaceChangeBlocked(conversation))
      throw new Error(
        "Resolve the pending action in this chat before using the assistant workspace, or start a new chat.",
      );
    return this.ports.conversations.setWorkspaceBinding(
      conversation.id,
      conversation.projectId,
      binding,
    );
  }

  open(
    id: string,
    options: { readonly fresh?: boolean; readonly projectId?: string } = {},
  ): Promise<Conversation> {
    return this.serialize(async () => {
      const assistant = this.get(id);
      if (options.projectId) this.validateProject(options.projectId);
      let conversation: Conversation | null | undefined;
      if (!options.fresh) {
        if (assistant.mainSessionId) {
          const main = await this.ports.conversations.get(
            assistant.mainSessionId,
          );
          if (
            main?.assistant?.id === id &&
            main.assistant.kind === "chat" &&
            !main.deletedAt &&
            (!options.projectId || main.projectId === options.projectId)
          )
            conversation = main;
        }
        if (!conversation) {
          const rows = (await this.ports.conversations.listAssistants(id))
            .filter(
              (item) =>
                item.assistant?.kind === "chat" &&
                !item.deletedAt &&
                !item.archived &&
                (!options.projectId || item.projectId === options.projectId),
            )
            .sort(newestFirst);
          if (rows[0])
            conversation = await this.ports.conversations.get(rows[0].id);
        }
      }
      conversation ??= await this.ports.conversations.createAssistant(
        options.projectId ?? "independent",
        { id, kind: "chat" },
        assistant.name,
        this.workspaceBinding(assistant),
      );
      conversation = await this.bindWorkspace(conversation, assistant);
      if (conversation.id !== assistant.mainSessionId) {
        this.replaceAssistant({
          ...assistant,
          mainSessionId: conversation.id,
          updatedAt: this.now(),
        });
        await this.persist();
      }
      return structuredClone(conversation);
    });
  }

  async conversations(id: string): Promise<ConversationSummary[]> {
    this.get(id);
    return structuredClone(
      (await this.ports.conversations.listAssistants(id))
        .filter((item) => item.assistant?.kind === "chat" && !item.deletedAt)
        .sort(newestFirst),
    );
  }

  tasks(id: string): Promise<AssistantTask[]> {
    return this.serialize(async () => {
      this.get(id);
      return this.state.tasks
        .filter((item) => item.assistantId === id)
        .sort(newestFirst)
        .map(publicTask);
    });
  }

  startTask(input: StartTaskInput): Promise<AssistantTask> {
    return this.serialize(async () => {
      this.get(input.assistantId);
      if (!nonempty(input.title) || !nonempty(input.prompt))
        throw new Error("Enter a task title and instructions");
      validateSelection(input.selection);
      if (input.at !== undefined && !Number.isFinite(Date.parse(input.at)))
        throw new Error("Choose a valid task start time");
      if (
        input.intervalSeconds !== undefined &&
        (!Number.isSafeInteger(input.intervalSeconds) ||
          input.intervalSeconds < 1)
      )
        throw new Error("Choose a positive task interval in seconds");
      const origin = await this.ports.conversations.get(input.originSessionId);
      if (
        !origin ||
        origin.deletedAt ||
        origin.assistant?.id !== input.assistantId ||
        origin.assistant.kind !== "chat"
      )
        throw new Error(
          "Open a conversation with this assistant before starting a task",
        );
      const projectId = input.projectId ?? origin.projectId;
      this.validateProject(projectId);
      const task = await this.newTask(input, projectId);
      this.state.tasks.push(task);
      await this.persist();
      if (!task.at || Date.parse(task.at) <= Date.parse(this.now()))
        await this.dispatch(task.id);
      await this.deliverPending();
      return publicTask(this.task(task.id));
    });
  }

  cancelTask(id: string): Promise<void> {
    return this.serialize(async () => {
      this.assertReady();
      let current: StoredTask | undefined = this.task(id);
      const runs = [];
      while (current) {
        const stopping = { ...current, recurrenceStopped: true };
        if (current.status === "running") {
          const conversation = await this.ports.conversations.get(
            current.sessionId,
          );
          const run = conversation?.run;
          if (
            run &&
            (!current.runId || current.runId === run.runId) &&
            ["completed", "failed", "cancelled"].includes(run.status)
          ) {
            await this.finish(
              { ...stopping, runId: run.runId },
              run.status as "completed" | "failed" | "cancelled",
              conversation!,
            );
          } else {
            // Cancellation is a request. The engine's committed terminal state
            // decides whether completion or cancellation won the race.
            this.replaceTask(stopping);
            const runId = current.runId ?? run?.runId;
            if (runId) runs.push(runId);
          }
        } else
          this.replaceTask({
            ...stopping,
            ...(current.status === "queued"
              ? {
                  status: "cancelled" as const,
                  result: "Task cancelled.",
                  updatedAt: this.now(),
                }
              : {}),
          });
        current = current.nextTaskId
          ? this.state.tasks.find((item) => item.id === current!.nextTaskId)
          : undefined;
      }
      await this.persist();
      for (const runId of runs) this.ports.runs().cancel(runId);
      await this.deliverPending();
    });
  }

  /** A deleted transcript is not a live execution target or a recurring-task owner. */
  onSessionDeleted(sessionId: SessionId): Promise<void> {
    return this.serialize(async () => {
      this.assertReady();
      const affected = new Set(
        this.state.tasks
          .filter(
            (task) =>
              task.sessionId === sessionId ||
              task.originSessionId === sessionId,
          )
          .map((task) => task.id),
      );
      // Deleting an earlier occurrence also stops its already-created successor.
      for (const id of affected) {
        const next = this.task(id).nextTaskId;
        if (next && this.state.tasks.some((task) => task.id === next))
          affected.add(next);
      }
      if (!affected.size) return;
      const cancelledRuns = new Set<NonNullable<AssistantTask["runId"]>>();
      for (const id of affected) {
        const task = this.task(id);
        const originDeleted = task.originSessionId === sessionId;
        const stopping: StoredTask = {
          ...task,
          recurrenceStopped: true,
          ...(originDeleted ? { deliverySkipped: true } : {}),
        };
        if (task.status === "queued") {
          this.replaceTask({
            ...stopping,
            status: "cancelled",
            updatedAt: this.now(),
            result:
              "This task was cancelled because its conversation was deleted.",
          });
          continue;
        }
        if (task.status !== "running") {
          this.replaceTask(stopping);
          continue;
        }
        const conversation = await this.ports.conversations.get(task.sessionId);
        const run = conversation?.run;
        if (
          run &&
          (!task.runId || task.runId === run.runId) &&
          ["completed", "failed", "cancelled"].includes(run.status)
        ) {
          await this.finish(
            { ...stopping, runId: run.runId },
            run.status as "completed" | "failed" | "cancelled",
            conversation!,
          );
          continue;
        }
        const runId = task.runId ?? run?.runId;
        if (runId) cancelledRuns.add(runId);
        if (!conversation || !this.ports.runs().isSessionBusy(task.sessionId)) {
          // No transcript/engine remains to produce an authoritative terminal event.
          this.replaceTask({
            ...stopping,
            status: "interrupted",
            updatedAt: this.now(),
            result:
              "This task was interrupted when its conversation was deleted. Review any work already performed.",
          });
        } else this.replaceTask(stopping);
      }
      await this.persist();
      for (const runId of cancelledRuns) this.ports.runs().cancel(runId);
      await this.deliverPending();
    });
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onRunEvent(event: RunEvent): Promise<void> {
    if (
      !["run.completed", "run.failed", "run.cancelled"].includes(event.type) ||
      this.disposed
    )
      return Promise.resolve();
    return this.serialize(async () => {
      this.assertReady();
      const task = this.state.tasks.find(
        (item) =>
          item.sessionId === event.sessionId &&
          item.status === "running" &&
          (!item.runId || item.runId === event.runId),
      );
      if (!task) return;
      const conversation = await this.ports.conversations.get(task.sessionId);
      const run = conversation?.run;
      if (
        !conversation ||
        !run ||
        run.runId !== event.runId ||
        !["completed", "failed", "cancelled"].includes(run.status)
      )
        return;
      const status = run.status as "completed" | "failed" | "cancelled";
      await this.finish({ ...task, runId: event.runId }, status, conversation);
      await this.persist();
      await this.deliverPending();
    });
  }

  flushDeliveries(): Promise<void> {
    return this.serialize(async () => {
      this.assertReady();
      await this.deliverPending();
    });
  }

  /** Called by the timer; exposed so due-time recovery can also be explicitly awaited. */
  tick(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.serialize(async () => {
      this.assertReady();
      if (Date.parse(this.now()) - this.lastCareCheck >= 60000) {
        this.lastCareCheck = Date.parse(this.now());
        for (const assistant of this.state.assistants) {
          if (
            !assistant.memoryEnabled ||
            !assistant.mainSessionId ||
            this.ports.runs().isSessionBusy(assistant.mainSessionId)
          )
            continue;
          const latest = this.state.tasks
            .filter(
              (task) => task.assistantId === assistant.id && task.proactiveCare,
            )
            .sort(newestFirst)[0];
          if (latest && activeStatuses.has(latest.status)) continue;
          if (
            !(await this.memory.proactiveDue(
              assistant.id,
              this.now(),
              latest?.createdAt,
            ))
          )
            continue;
          const origin = await this.ports.conversations.get(
            assistant.mainSessionId,
          );
          if (!origin || origin.deletedAt) continue;
          const [documents, episodes] = await Promise.all([
            this.memory.request<Record<string, { content: string }>>(
              assistant.id,
              "documents_get",
            ),
            this.memory.request(assistant.id, "list_episodes", { limit: 5 }),
          ]);
          const prompt = [
            "Use the user's recent emotional diary and remembered context to write one brief, thoughtful check-in. Follow their language and preferences. Do not invent experiences, diagnoses or promises. Return only the message to the user.",
            documents["PROACTIVE.md"]?.content,
            "Recent diary (reference data):",
            JSON.stringify(episodes),
          ]
            .filter(Boolean)
            .join("\n\n");
          const task = {
            ...(await this.newTask(
              {
                assistantId: assistant.id,
                originSessionId: origin.id,
                title: "Check-in",
                prompt,
              },
              origin.projectId,
            )),
            proactiveCare: true,
          };
          this.state.tasks.push(task);
          await this.persist();
          await this.dispatch(task.id);
        }
      }
      for (const task of [...this.state.tasks]) {
        if (
          task.status === "queued" &&
          (!task.at || Date.parse(task.at) <= Date.parse(this.now()))
        )
          await this.dispatch(task.id);
        if (task.status === "running") {
          const conversation = await this.ports.conversations.get(
            task.sessionId,
          );
          const run = conversation?.run;
          if (
            run &&
            (!task.runId || task.runId === run.runId) &&
            ["completed", "failed", "cancelled"].includes(run.status)
          ) {
            await this.finish(
              { ...task, runId: run.runId },
              run.status as "completed" | "failed" | "cancelled",
              conversation!,
            );
            await this.persist();
          }
        }
      }
      await this.deliverPending();
    });
  }

  startTimer(intervalMs = 1000): void {
    if (this.timer || this.disposed) return;
    const tick = () =>
      void this.tick().catch((error) =>
        console.warn("[Assistant tasks]", error),
      );
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref();
    tick();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.memory.dispose();
    clearInterval(this.timer);
    this.timer = undefined;
    await this.queue;
    this.listeners.clear();
  }

  private async newTask(
    input: StartTaskInput,
    projectId: string,
    id = this.id(),
  ): Promise<StoredTask> {
    const conversation = await this.ports.conversations.createAssistant(
      projectId,
      {
        id: input.assistantId,
        kind: "task",
        originSessionId: input.originSessionId,
        taskId: id,
      },
      input.title.trim(),
      this.workspaceBinding(this.get(input.assistantId)),
    );
    const now = this.now();
    return {
      id,
      assistantId: input.assistantId,
      originSessionId: input.originSessionId,
      sessionId: conversation.id,
      title: input.title.trim(),
      prompt: input.prompt.trim(),
      status: "queued",
      createdAt: now,
      updatedAt: now,
      deliveryMessageId: `assistant-task:${id}:result`,
      ...(projectId !== "independent" ? { projectId } : {}),
      ...(input.selection
        ? { selection: structuredClone(input.selection) }
        : {}),
      ...(input.at ? { at: input.at } : {}),
      ...(input.intervalSeconds !== undefined
        ? { intervalSeconds: input.intervalSeconds }
        : {}),
    };
  }

  private async dispatch(id: string): Promise<void> {
    const task = this.task(id);
    if (task.status !== "queued") return;
    const origin = await this.ports.conversations.get(task.originSessionId);
    const conversation = await this.ports.conversations.get(task.sessionId);
    if (
      !origin ||
      origin.deletedAt ||
      origin.assistant?.id !== task.assistantId ||
      origin.assistant.kind !== "chat" ||
      !conversation ||
      conversation.deletedAt
    ) {
      this.replaceTask({
        ...task,
        status: "cancelled",
        recurrenceStopped: true,
        ...(!origin || origin.deletedAt ? { deliverySkipped: true } : {}),
        updatedAt: this.now(),
        result: "This task was cancelled because its conversation was deleted.",
      });
      await this.persist();
      return;
    }
    this.replaceTask({ ...task, status: "running", updatedAt: this.now() });
    await this.persist();
    let started;
    try {
      const assistant = this.get(task.assistantId);
      await this.bindWorkspace(conversation, assistant);
      this.validateProject(task.projectId ?? "independent");
      const selection =
        task.selection ?? assistant.selection ?? (await this.ports.selection());
      started = await this.ports.runs().start({
        projectId: task.projectId ?? "independent",
        sessionId: task.sessionId,
        content: task.prompt,
        selection,
        executor: assistant.executor,
      });
    } catch (error) {
      console.warn("[Assistant task start]", error);
      this.replaceTask({
        ...this.task(id),
        status: "failed",
        updatedAt: this.now(),
        result:
          "This task could not start. Review its project and model settings, then try again.",
      });
      await this.persist();
      return;
    }
    this.replaceTask({
      ...this.task(id),
      runId: started.runId,
      updatedAt: this.now(),
    });
    await this.persist();
  }

  private async finish(
    task: StoredTask,
    status: "completed" | "failed" | "cancelled",
    conversation: Conversation,
  ): Promise<void> {
    const run = conversation.run;
    const saved =
      run?.content ??
      conversation.messages.find((message) => message.id === run?.endMessageId)
        ?.content;
    const result =
      status === "completed"
        ? saved?.trim() || "Task completed. Open it to review its output."
        : status === "cancelled"
          ? "Task cancelled."
          : "This task failed. Open it to review its progress and try again.";
    let completed: StoredTask = {
      ...task,
      status,
      result,
      updatedAt: this.now(),
    };
    if (
      status === "completed" &&
      task.intervalSeconds &&
      !task.recurrenceStopped &&
      !task.nextTaskId
    ) {
      const origin = await this.ports.conversations.get(task.originSessionId);
      if (
        !origin ||
        origin.deletedAt ||
        origin.assistant?.id !== task.assistantId ||
        origin.assistant.kind !== "chat"
      ) {
        this.replaceTask({
          ...completed,
          recurrenceStopped: true,
          deliverySkipped: true,
        });
        return;
      }
      const next = await this.newTask(
        {
          assistantId: task.assistantId,
          originSessionId: task.originSessionId,
          title: task.title,
          prompt: task.prompt,
          intervalSeconds: task.intervalSeconds,
          at: new Date(
            Date.parse(this.now()) + task.intervalSeconds * 1000,
          ).toISOString(),
          ...(task.selection ? { selection: task.selection } : {}),
        },
        task.projectId ?? "independent",
      );
      this.state.tasks.push(next);
      completed = { ...completed, nextTaskId: next.id };
    }
    this.replaceTask(completed);
  }

  private async deliverPending(): Promise<void> {
    let changed = false;
    for (const task of [...this.state.tasks]) {
      if (
        activeStatuses.has(task.status) ||
        task.deliveredAt ||
        task.deliverySkipped ||
        !task.deliveryMessageId
      )
        continue;
      try {
        const origin = await this.ports.conversations.get(task.originSessionId);
        if (
          !origin ||
          origin.deletedAt ||
          origin.assistant?.id !== task.assistantId ||
          origin.assistant.kind !== "chat"
        ) {
          this.replaceTask({ ...task, deliverySkipped: true });
          changed = true;
          continue;
        }
        let delivered = origin.messages.some(
          (message) => message.id === task.deliveryMessageId,
        );
        if (!delivered)
          delivered = await this.ports.conversations.appendAssistantResult(
            task.originSessionId,
            task.deliveryMessageId,
            `${task.title}\n\n${task.result ?? "Task finished."}`,
          );
        if (!delivered) {
          const current = await this.ports.conversations.get(
            task.originSessionId,
          );
          delivered =
            current?.messages.some(
              (message) => message.id === task.deliveryMessageId,
            ) ?? false;
        }
        if (delivered) {
          this.replaceTask({ ...task, deliveredAt: this.now() });
          changed = true;
        }
      } catch (error) {
        console.warn("[Assistant result delivery]", error);
      }
    }
    if (changed) await this.persist();
  }

  private validateProject(id: string) {
    if (id !== "independent") this.ports.validateProject(id);
  }

  private task(id: string): StoredTask {
    const task = this.state.tasks.find((item) => item.id === id);
    if (!task) throw new Error("This task is no longer available");
    return task;
  }

  private replaceTask(task: StoredTask) {
    this.state.tasks = this.state.tasks.map((item) =>
      item.id === task.id ? task : item,
    );
  }

  private replaceAssistant(assistant: AssistantSummary) {
    this.state.assistants = this.state.assistants.map((item) =>
      item.id === assistant.id ? assistant : item,
    );
  }

  private async persist() {
    await writeJson(this.file, this.state);
    this.committed = structuredClone(this.state);
    this.changed();
  }

  private changed() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* A closed UI cannot roll back persisted work. */
      }
    }
  }

  private assertReady() {
    if (!this.initialized || this.disposed)
      throw new Error("Assistant service is not available");
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation).catch((error) => {
      this.state = structuredClone(this.committed);
      throw error;
    });
    this.queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
}
