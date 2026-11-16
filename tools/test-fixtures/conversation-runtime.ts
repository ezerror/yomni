import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  Conversation,
  PluginContext,
  PluginContributions,
  ServiceCallContext,
  SessionId,
} from "@yomni/contracts";
import {
  parsePluginManifest,
  PluginRuntime,
  type PluginSource,
} from "@yomni/plugin-host";
import {
  CONVERSATION_RECORDS_QUERY,
  CONVERSATION_RECORDS_WRITE,
  type ConversationRecordJson,
} from "@yomni/contracts/conversation-records";
import {
  CONVERSATION_WORKFLOW_QUERY,
  CONVERSATION_WORKFLOW_WRITE,
  CONVERSATION_WORKFLOW_RUNS,
  CONVERSATION_WORKFLOW_QUEUE,
  type ConversationWorkflowSnapshot,
} from "@yomni/contracts/conversation-workflow";
import {
  RUN_STATE_QUERY,
  RUN_STATE_WRITE,
  RUN_JOURNAL_QUERY,
  RUN_JOURNAL_WRITE,
} from "@yomni/contracts/run-state";
import {
  conversationRecordsClient,
  recordHistoryBase,
  type ConversationRecordsClient,
} from "@yomni/plugin-sdk/conversation-records";
import {
  conversationWorkflowClient,
  type ConversationWorkflowClient,
} from "@yomni/plugin-sdk/conversation-workflow";
import {
  runStateClient,
  type RunStateClient,
} from "@yomni/plugin-sdk/run-state";
import {
  AttachmentClient,
  ATTACHMENT_CONTENT_CONTRACT,
  ATTACHMENT_CATALOG_CONTRACT,
  ATTACHMENT_UPLOADS_CONTRACT,
  ATTACHMENT_IMPORTS_CONTRACT,
} from "@yomni/plugin-sdk/attachments";
import { builtSource } from "./run-owner";

export type ConversationOwnerFault = (
  input: unknown,
  perform: () => Promise<unknown>,
  context: ServiceCallContext,
) => Promise<unknown>;
export interface ConversationOwnerOptions {
  readonly root?: string;
  readonly seed?: readonly (Conversation | ConversationWorkflowSnapshot)[];
  readonly sources?: readonly PluginSource[];
  readonly content?: boolean;
  readonly workspaceResources?: {
    resolve(
      projectId: string,
      resourceId: string,
      path: string,
    ): Promise<string>;
  };
  readonly faults?: Readonly<
    Partial<
      Record<
        | "recordGet"
        | "recordCreate"
        | "recordCommit"
        | "recordRemove"
        | "runCommit"
        | "runPrepare"
        | "runAcknowledge"
        | "runErase"
        | "cleanupAcknowledge"
        | "contentGet"
        | "contentRemove"
        | "contentClone",
        ConversationOwnerFault
      >
    >
  >;
}

/** Real plugin activations and public service handles. No repository object is injected into the workflow owner. */
export async function startConversationRuntime(
  options: ConversationOwnerOptions = {},
) {
  const root =
    options.root ?? (await mkdtemp(join(tmpdir(), "yomni-conversation-owner-")));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  let domainClient!: ConversationWorkflowClient,
    records!: ConversationRecordsClient,
    runs!: RunStateClient;
  let consumer!: PluginContext, attachments!: AttachmentClient;
  const hooks = {
    "yomni.conversations.query.get": options.faults?.recordGet,
    "yomni.conversations.write.create": options.faults?.recordCreate,
    "yomni.conversations.write.commit": options.faults?.recordCommit,
    "yomni.conversations.write.remove": options.faults?.recordRemove,
    "yomni.run-state.write.commit": options.faults?.runCommit,
    "yomni.run-state.write.prepare": options.faults?.runPrepare,
    "yomni.run-state.write.acknowledge": options.faults?.runAcknowledge,
    "yomni.run-state.write.erase": options.faults?.runErase,
    "yomni.conversation-workflow.write.acknowledgePluginCleanup":
      options.faults?.cleanupAcknowledge,
    "yomni.content.catalog.get": options.faults?.contentGet,
    "yomni.content.attachments.remove": options.faults?.contentRemove,
    "yomni.content.attachments.clone": options.faults?.contentClone,
  };
  const ownerIds: string[] = [];
  for (const directory of [
    "conversations",
    "run-state",
    ...(options.content ? ["content"] : []),
    "conversation-workflow",
  ]) {
    const source = await builtSource(directory);
    ownerIds.push(source.manifest.id);
    runtime.add({
      ...source,
      load: async () => {
        const loaded = await source.load();
        return {
          ...loaded,
          activate: async (host) => {
            const contributions = await loaded.activate(host);
            const services = { ...contributions?.services };
            for (const [name, service] of Object.entries(services)) {
              const methods = { ...service.methods };
              for (const [operation, implementation] of Object.entries(
                methods,
              )) {
                const hook =
                  hooks[`${name}.${operation}` as keyof typeof hooks];
                if (hook)
                  methods[operation] = {
                    ...implementation,
                    call: (input, context) =>
                      hook(
                        input,
                        () => implementation.call(input, context),
                        context,
                      ),
                  };
              }
              services[name] = { ...service, methods };
            }
            return { ...contributions, services } as PluginContributions;
          },
        };
      },
    });
  }
  for (const source of options.sources ?? []) runtime.add(source);
  const owner = "example.conversation-test-consumer";
  runtime.add({
    manifest: parsePluginManifest({
      id: owner,
      name: "Conversation test consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        "yomni.conversation-workflow.read",
        "yomni.conversation-workflow.write",
        "yomni.conversations.read",
        "yomni.conversations.write",
        "yomni.run-state.read",
        "yomni.run-state.write",
        ...(options.content ? ["yomni.fs.read", "yomni.fs.write"] : []),
      ],
      declarations: {},
      consumes: {
        query: { ...CONVERSATION_WORKFLOW_QUERY, autoBind: true },
        write: { ...CONVERSATION_WORKFLOW_WRITE, autoBind: true },
        execution: { ...CONVERSATION_WORKFLOW_RUNS, autoBind: true },
        queue: { ...CONVERSATION_WORKFLOW_QUEUE, autoBind: true },
        recordsQuery: { ...CONVERSATION_RECORDS_QUERY, autoBind: true },
        recordsWrite: { ...CONVERSATION_RECORDS_WRITE, autoBind: true },
        runQuery: { ...RUN_STATE_QUERY, autoBind: true },
        runWrite: { ...RUN_STATE_WRITE, autoBind: true },
        journalQuery: { ...RUN_JOURNAL_QUERY, autoBind: true },
        journalWrite: { ...RUN_JOURNAL_WRITE, autoBind: true },
        ...(options.content
          ? {
              content: { ...ATTACHMENT_CONTENT_CONTRACT, autoBind: true },
              contentCatalog: {
                ...ATTACHMENT_CATALOG_CONTRACT,
                autoBind: true,
              },
              contentUploads: {
                ...ATTACHMENT_UPLOADS_CONTRACT,
                autoBind: true,
              },
              contentImports: {
                ...ATTACHMENT_IMPORTS_CONTRACT,
                autoBind: true,
              },
            }
          : {}),
      },
    }),
    load: async () => ({
      activate: async (context) => {
        consumer = context;
        const handles = context.services!;
        domainClient = conversationWorkflowClient({
          query: handles.query!,
          write: handles.write!,
          runs: handles.execution!,
          queue: handles.queue!,
        });
        records = conversationRecordsClient({
          query: handles.recordsQuery!,
          write: handles.recordsWrite!,
        });
        runs = runStateClient({
          query: handles.runQuery!,
          write: handles.runWrite!,
          journalQuery: handles.journalQuery!,
          journalWrite: handles.journalWrite!,
        });
        attachments = new AttachmentClient({
          content: handles.content,
          catalog: handles.contentCatalog,
          uploads: handles.contentUploads,
          imports: handles.contentImports,
        });
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      ...ownerIds,
      owner,
      ...(options.sources ?? []).map((source) => source.manifest.id),
    ]),
  );
  const failed = runtime.list().filter((entry) => entry.state !== "active");
  if (failed.length) {
    await runtime.close();
    throw new Error(
      failed
        .map((entry) => `${entry.manifest.id}: ${entry.error ?? entry.state}`)
        .join("\n"),
    );
  }
  const conversations = domainClient;
  async function seed(
    input: Conversation | ConversationWorkflowSnapshot,
  ): Promise<void> {
    const { projectId, ...rest } = input;
    const value: ConversationWorkflowSnapshot = {
      ...rest,
      ...(projectId && projectId !== "independent" ? { projectId } : {}),
    };
    const messages = value.messages.map(
      ({ id, role, content, createdAt, ...native }) => ({
        id,
        role,
        content,
        createdAt,
        ...(native.attachments?.length
          ? { attachmentRefs: native.attachments.map((item) => item.id) }
          : {}),
        ...(Object.keys(native).length
          ? { metadata: { native: json(native) } }
          : {}),
      }),
    );
    const preferences = {
      presentation: {
        workflow: json({
          hidden: value.hidden,
          pinScope: value.pinScope,
          bookmarkedMessageIds: value.bookmarkedMessageIds,
        }),
      },
      references: {
        workflow: json({
          workspaceBinding: value.workspaceBinding,
          scheduledSource: value.scheduledSource,
          delegationSource: value.delegationSource,
          delegateExecution: value.delegateExecution,
          branchedFrom: value.branchedFrom,
        }),
      },
      ...(value.executionBinding
        ? { executorSelection: { binding: json(value.executionBinding) } }
        : {}),
    };
    const record = await records.create({
      id: value.id,
      title: value.title,
      ...(value.projectId ? { projectId: value.projectId } : {}),
      initial: {
        messages,
        preferences,
        pinned: value.pinned ?? false,
        archived: value.archived ?? false,
      },
    });
    if (
      value.run ||
      value.pendingInputs?.length ||
      value.pendingObservations?.length ||
      value.contextCheckpoint ||
      value.toolExecution ||
      value.goal
    ) {
      const data = {
        ...(value.run ? { run: value.run } : {}),
        ...(value.toolExecution ? { toolExecution: value.toolExecution } : {}),
        ...(value.contextCheckpoint
          ? { contextCheckpoint: value.contextCheckpoint }
          : {}),
        ...(value.goal ? { goal: value.goal } : {}),
        pendingInputs: value.pendingInputs ?? [],
        pendingObservations: value.pendingObservations ?? [],
      };
      await runs.commit({
        sessionId: value.id,
        expectedRevision: 0,
        data: {
          ...data,
          ...(data.run
            ? { inputHistory: await recordHistoryBase(record.messages) }
            : {}),
        },
      });
    }
    if (value.deletedAt)
      await domainClient.delete(value.id, value.pendingPluginCleanup);
  }
  for (const value of options.seed ?? []) await seed(value);
  return {
    root,
    runtime,
    conversations,
    domainClient,
    records,
    runs,
    attachments,
    consumer,
    seed,
    close: () => runtime.close(),
    reopen: async (
      overrides: Omit<ConversationOwnerOptions, "root" | "seed"> = {},
    ) => {
      await runtime.close();
      return startConversationRuntime({
        ...options,
        ...overrides,
        root,
        seed: [],
      });
    },
    stored: (id: SessionId) => domainClient.get(id),
  };
}
export type ConversationOwnerFixture = Awaited<
  ReturnType<typeof startConversationRuntime>
>;

function json(value: unknown): ConversationRecordJson {
  return JSON.parse(JSON.stringify(value)) as ConversationRecordJson;
}

function ownerDirectory(directory: string): string {
  return join(
    process.env.YOMNI_PLUGINS_DIR ??
      process.env.YOMNI_PLUGINS_DIR ??
      resolve("../..", "plugins"),
    directory,
  );
}

/** Reads canonical record/run owners without activating workflow recovery before a crash assertion. */
export async function inspectConversationRuntime(root: string) {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  for (const directory of ["conversations", "run-state"])
    runtime.add(await builtSource(directory));
  let query!: import("@yomni/contracts").ServiceHandle;
  let state!: import("@yomni/contracts").ServiceHandle;
  const owner = "example.conversation-inspector";
  runtime.add({
    manifest: parsePluginManifest({
      id: owner,
      name: "Conversation inspector",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.conversations.read", "yomni.run-state.read"],
      declarations: {},
      consumes: {
        query: { ...CONVERSATION_RECORDS_QUERY, autoBind: true },
        state: { ...RUN_STATE_QUERY, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        query = host.services!.query!;
        state = host.services!.state!;
      },
    }),
  });
  await runtime.reconcile(
    new Set(["yomni.conversations", "yomni.run-state", owner]),
  );
  const failed = runtime.list().filter((entry) => entry.state !== "active");
  if (failed.length) {
    await runtime.close();
    throw new Error(
      failed.map((entry) => `${entry.manifest.id}: ${entry.error}`).join("\n"),
    );
  }
  return {
    read: async (id: SessionId) => ({
      record: (await query.call("get", { id, includeDeleted: true })) as
        | import("@yomni/contracts/conversation-records").ConversationRecordSnapshot
        | null,
      state: (await state.call("get", { sessionId: id })) as
        | import("@yomni/contracts/run-state").RunSessionSnapshot
        | null,
    }),
    close: () => runtime.close(),
  };
}
