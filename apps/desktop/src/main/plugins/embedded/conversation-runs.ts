import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  CONVERSATION_RUNS_CONTRACT,
  CONVERSATION_INTERACTIONS_CONTRACT,
  RUN_QUESTIONS_CONTRACT,
  type ConversationRunSnapshot,
  type ConversationRunInteraction,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
  type SessionId,
  type RunId,
  type ConversationRunAttachment,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { ConversationService } from "../../services/conversation-service";
import type { RunService } from "../../services/run-service";
import type { AttachmentService } from "../../extensions/attachment-service";
import type { ApprovalService } from "../../tools/approval-service";
import { readJson, writeJson } from "../../infrastructure/atomic-json";
import { redactHistory } from "../../services/history-redaction";
import {
  accessGroup,
  describeAccess,
  type AccessDescription,
} from "./access-presentation";

const OWNER = "pal.app-runs";
const GROUP = accessGroup("pal.runs", "Runs", "运行");
const descriptions: Record<string, AccessDescription> = {
  options: [
    "Read run options",
    "Read models and agents available for starting a conversation run",
    "读取运行选项",
    "读取启动会话运行时可用的模型与智能体",
  ],
  start: [
    "Start a conversation run",
    "Submit a message and attachments and start an agent run",
    "启动会话运行",
    "提交消息和附件并启动智能体运行",
  ],
  snapshot: [
    "Read a submitted run",
    "Read response text, status, tool activity and result attachments from a run submitted by this plugin",
    "读取已提交运行",
    "读取本插件提交的运行状态、回复、工具活动和结果附件",
  ],
  stop: [
    "Stop a submitted run",
    "Cancel an active run submitted by this plugin",
    "停止已提交运行",
    "取消本插件提交的活动运行",
  ],
  list: [
    "Read pending run interactions",
    "Read pending questions and approval requests for a run submitted by this plugin",
    "读取待处理运行交互",
    "读取本插件提交运行中的待回答问题和审批请求",
  ],
  respond: [
    "Respond to a run interaction",
    "Submit a user's answer or approval decision to a run submitted by this plugin",
    "回应运行交互",
    "向本插件提交的运行转交用户回答或审批决定",
  ],
};
export const RUN_EXECUTE = `${OWNER}.execute`;
export const RUN_OBSERVE = `${OWNER}.observe`;
export const RUN_RESPOND = `${OWNER}.respond`;
const permissions: PluginPermissionDefinition[] = [
  {
    id: RUN_EXECUTE,
    title: "Run conversations",
    description:
      "Submit messages and attachments to conversations and cancel submitted runs",
    scope: "project",
  },
  {
    id: RUN_OBSERVE,
    title: "Observe submitted runs",
    description: "Read responses from runs submitted by this plugin",
    scope: "project",
  },
  {
    id: RUN_RESPOND,
    title: "Respond to run interactions",
    description:
      "Answer questions and approval requests in runs submitted by this plugin",
    scope: "project",
  },
];
const target = z
  .object({ sessionId: z.string().uuid(), runId: z.string().uuid().optional() })
  .strict();
const selection = z
  .object({
    profileId: z.string().min(1),
    model: z.string().min(1),
    reasoningEffort: z.enum([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "default",
    ]),
    cliReasoning: z.string().optional(),
  })
  .strict();
const start = z
  .object({
    sessionId: z.string().uuid(),
    content: z.string().max(100000),
    selection,
    executor: z
      .object({ source: z.string().min(1), id: z.string().min(1) })
      .strict()
      .optional(),
    idempotencyKey: z.string().min(1).max(500),
    attachments: z
      .array(
        z
          .object({
            name: z.string().min(1).max(255),
            mimeType: z.string().max(200).optional(),
            bytes: z
              .array(z.number().int().min(0).max(255))
              .max(25 * 1024 * 1024),
          })
          .strict(),
      )
      .max(8)
      .optional(),
  })
  .strict()
  .refine(
    (value) => value.content.trim() || value.attachments?.length,
    "Message or attachment required",
  );
interface Receipt {
  key: string;
  owner: string;
  projectId: string;
  sessionId: string;
  fingerprint: string;
  runId?: string;
  createdAt: string;
}
export interface ConversationRunsPorts {
  conversations: Pick<ConversationService, "get">;
  attachments: Pick<AttachmentService, "uploadMany" | "remove" | "get">;
  runs(): Pick<RunService, "start" | "list" | "cancel" | "isSessionBusy">;
  approvals(): Pick<ApprovalService, "list" | "resolve">;
  project(id: string): unknown;
  models(projectId: string): Promise<
    readonly {
      profileId: string;
      name: string;
      models: readonly string[];
      efforts?: Readonly<Record<string, readonly string[]>>;
    }[]
  >;
  executors?(projectId: string, signal: AbortSignal): Promise<unknown>;
  receiptPath: string;
  ready?(): Promise<void>;
  /** Consumer/project revocation lifetime; never the short-lived service-call signal. */
  ownerSignal?(owner: string, projectId: string): AbortSignal;
}

function externalAttachmentName(
  file: NonNullable<z.infer<typeof start>["attachments"]>[number],
): string {
  if (/\.[a-z0-9]{1,12}$/i.test(file.name)) return file.name;
  const bytes = file.bytes;
  const mime =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
      ? "image/png"
      : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        ? "image/jpeg"
        : file.mimeType;
  const extension = (
    {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "application/pdf": ".pdf",
      "text/plain": ".txt",
      "text/markdown": ".md",
      "application/json": ".json",
    } as Record<string, string>
  )[mime ?? ""];
  return extension
    ? `${file.name.slice(0, 255 - extension.length)}${extension}`
    : file.name;
}

/** Durable transport receipts bind response and interaction access to the originating plugin. */
export class ConversationRunBridge {
  private receipts: Receipt[] = [];
  private serial: Promise<unknown> = Promise.resolve();
  private inFlight = new Map<string, Promise<{ runId: string }>>();
  private activeRuns = new Map<string, { receipt: Receipt; release(): void }>();
  private closed = false;
  constructor(private readonly ports: ConversationRunsPorts) {}
  async initialize() {
    this.closed = false;
    this.receipts = await readJson<Receipt[]>(this.ports.receiptPath, []);
  }
  private track(receipt: Receipt) {
    if (!receipt.runId) return;
    for (const [id, entry] of this.activeRuns)
      if (
        entry.receipt.owner === receipt.owner &&
        entry.receipt.sessionId === receipt.sessionId
      ) {
        entry.release();
        this.activeRuns.delete(id);
      }
    const runId = receipt.runId;
    const signal = this.ports.ownerSignal?.(receipt.owner, receipt.projectId);
    const revoke = () => {
      this.ports.runs().cancel(runId as RunId);
      this.release(runId);
    };
    if (this.closed || signal?.aborted) {
      revoke();
      throw new Error(
        "The submitting plugin was disabled before its run could start.",
      );
    }
    signal?.addEventListener("abort", revoke, { once: true });
    this.activeRuns.set(runId, {
      receipt,
      release: () => signal?.removeEventListener("abort", revoke),
    });
  }
  private release(runId: string) {
    this.activeRuns.get(runId)?.release();
    this.activeRuns.delete(runId);
  }
  async close() {
    this.closed = true;
    for (const [runId, entry] of this.activeRuns) {
      entry.release();
      this.ports.runs().cancel(runId as RunId);
    }
    this.activeRuns.clear();
    await Promise.allSettled(this.inFlight.values());
  }
  private persist() {
    const values = structuredClone(this.receipts);
    const write = this.serial
      .catch(() => {})
      .then(() => writeJson(this.ports.receiptPath, values));
    this.serial = write;
    return write;
  }
  private async conversation(sessionId: string, context: ServiceCallContext) {
    context.signal.throwIfAborted();
    if (this.closed) throw new Error("Conversation input service unavailable");
    if (!context.projectId || context.sessionId !== sessionId)
      throw new Error("Bound project and conversation required");
    this.ports.project(context.projectId);
    const item = await this.ports.conversations.get(sessionId as SessionId);
    context.signal.throwIfAborted();
    if (
      !item ||
      item.deletedAt ||
      item.archived ||
      item.projectId !== context.projectId
    )
      throw new Error("Conversation unavailable in this project");
    return item;
  }
  async options(context: ServiceCallContext) {
    if (!context.projectId) throw new Error("Project scope required");
    this.ports.project(context.projectId);
    const [models, executors] = await Promise.all([
      this.ports.models(context.projectId),
      this.ports.executors?.(context.projectId, context.signal),
    ]);
    context.signal.throwIfAborted();
    return { models, ...(executors ? { executors } : {}) };
  }
  async submit(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<{ runId: string }> {
    await this.ports.ready?.();
    const value = start.parse(raw);
    await this.conversation(value.sessionId, context);
    const key = JSON.stringify([
      context.caller,
      context.projectId,
      value.sessionId,
      value.idempotencyKey,
    ]);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex");
    const previous = this.receipts.find((entry) => entry.key === key);
    if (previous && previous.fingerprint !== fingerprint)
      throw new Error("Message identity was reused with different input");
    if (previous?.runId) return { runId: previous.runId };
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    if (previous)
      throw new Error(
        "Previous message submission is unresolved. Review its conversation before sending it again.",
      );
    const execute = async () => {
      if (this.ports.runs().isSessionBusy(value.sessionId))
        throw new Error("Conversation is busy. Wait for its current run.");
      const receipt: Receipt = {
        key,
        owner: context.caller,
        projectId: context.projectId!,
        sessionId: value.sessionId,
        fingerprint,
        createdAt: new Date().toISOString(),
      };
      this.receipts.push(receipt);
      try {
        await this.persist();
      } catch (error) {
        this.receipts = this.receipts.filter((entry) => entry !== receipt);
        throw error;
      }
      let uploaded: Awaited<ReturnType<AttachmentService["uploadMany"]>> = [];
      let accepted = false;
      try {
        uploaded = await this.ports.attachments.uploadMany(
          (value.attachments ?? []).map((file) => ({
            name: externalAttachmentName(file),
            bytes: Uint8Array.from(file.bytes),
          })),
        );
        await this.conversation(value.sessionId, context);
        const result = await this.ports.runs().start({
          sessionId: value.sessionId as SessionId,
          projectId: context.projectId!,
          content: value.content,
          selection: value.selection,
          executionMode: "default",
          ...(value.executor ? { executor: value.executor } : {}),
          ...(uploaded.length
            ? { attachmentIds: uploaded.map((file) => file.id) }
            : {}),
        });
        accepted = true;
        receipt.runId = result.runId;
        this.track(receipt);
        // Retain pending entries and the latest receipt for each conversation/owner.
        const latest = new Set<string>();
        this.receipts = [...this.receipts]
          .reverse()
          .filter((entry, index) => {
            const identity = JSON.stringify([
              entry.owner,
              entry.projectId,
              entry.sessionId,
            ]);
            const keep = !entry.runId || !latest.has(identity) || index < 2000;
            latest.add(identity);
            return keep;
          })
          .reverse();
        // A failed completion write leaves the pending receipt durable, preventing unsafe replay.
        await this.persist();
        context.signal.throwIfAborted();
        return { runId: result.runId };
      } catch (error) {
        if (accepted && receipt.runId) {
          this.ports.runs().cancel(receipt.runId as RunId);
          this.release(receipt.runId);
        }
        if (!accepted) {
          this.receipts = this.receipts.filter((entry) => entry !== receipt);
          const cleanup = await Promise.allSettled([
            this.persist(),
            this.ports.attachments.remove(uploaded.map((file) => file.id)),
          ]);
          for (const result of cleanup)
            if (result.status === "rejected")
              console.warn("External input rollback failed", result.reason);
        }
        throw error;
      }
    };
    const job = execute();
    this.inFlight.set(key, job);
    try {
      return await job;
    } finally {
      this.inFlight.delete(key);
    }
  }
  async owned(raw: unknown, context: ServiceCallContext) {
    const value = target.parse(raw);
    const conversation = await this.conversation(value.sessionId, context);
    const receipt = [...this.receipts]
      .reverse()
      .find(
        (entry) =>
          entry.owner === context.caller &&
          entry.projectId === context.projectId &&
          entry.sessionId === value.sessionId &&
          !!entry.runId &&
          (!value.runId || entry.runId === value.runId),
      );
    if (!receipt?.runId)
      throw new Error(
        "No submitted run belongs to this plugin and conversation",
      );
    return { conversation, runId: receipt.runId };
  }
  async snapshot(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<ConversationRunSnapshot> {
    const { conversation, runId } = await this.owned(raw, context);
    if (conversation.run?.runId !== runId)
      return { status: "unknown", text: "", runId };
    const live = (await this.ports.runs().list()).find(
      (item) => item.sessionId === conversation.id && item.runId === runId,
    );
    const run = live ?? conversation.run;
    const terminal = [
      "completed",
      "failed",
      "cancelled",
      "interrupted",
    ].includes(run.status);
    const final = conversation.messages.find(
      (message) =>
        message.id === conversation.run?.endMessageId &&
        message.role === "assistant",
    );
    const attachments: ConversationRunAttachment[] = [];
    if (terminal)
      for (const file of final?.attachments ?? []) {
        const metadata = await this.ports.attachments.get(file.id);
        attachments.push({
          name: metadata.name,
          mimeType: metadata.mimeType,
          bytes: [...(await readFile(metadata.path))],
        });
      }
    if (terminal) {
      const first = conversation.messages.findIndex(
        (message) => message.id === conversation.run?.startMessageId,
      );
      const last = conversation.messages.findIndex(
        (message) => message.id === conversation.run?.endMessageId,
      );
      if (first >= 0 && last >= first) {
        const seen = new Set<string>();
        for (const message of conversation.messages.slice(
          first + 1,
          last + 1,
        )) {
          if (message.role === "user") continue;
          for (const image of message.images ?? []) {
            const identity = createHash("sha256")
              .update(image.data)
              .digest("hex");
            if (seen.has(identity)) continue;
            seen.add(identity);
            const bytes = Buffer.from(image.data, "base64");
            attachments.push({
              name: `image-${seen.size}${image.mimeType === "image/jpeg" ? ".jpg" : ".png"}`,
              mimeType: image.mimeType,
              bytes: [...bytes],
            });
          }
        }
      }
      this.release(runId);
    }
    // Read again after asynchronous media access so a replaced run cannot leak its draft.
    const current = await this.conversation(conversation.id, context);
    if (current.run?.runId !== runId)
      return { status: "unknown", text: "", runId };
    return {
      runId,
      status: run.status,
      text: redactHistory(
        terminal ? (final?.content ?? "") : (run.content ?? ""),
      ).slice(0, 100000),
      ...(run.thinking
        ? { thinking: redactHistory(run.thinking).slice(0, 100000) }
        : {}),
      ...(live?.toolCalls?.length
        ? {
            toolHints: live.toolCalls.map((call) =>
              redactHistory(call.title ?? call.name),
            ),
          }
        : {}),
      ...(live?.awaitingInput?.length ? { waitingForInput: true } : {}),
      ...(attachments.length ? { attachments } : {}),
    };
  }
  async stop(raw: unknown, context: ServiceCallContext) {
    const { conversation, runId } = await this.owned(raw, context);
    if (conversation.run?.runId !== runId)
      throw new Error("The submitted run has been replaced");
    this.ports.runs().cancel(runId as RunId);
    this.release(runId);
  }
  async approvals(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<ConversationRunInteraction[]> {
    const { conversation, runId } = await this.owned(raw, context);
    if (conversation.run?.runId !== runId) return [];
    return this.ports
      .approvals()
      .list()
      .filter(
        (item) => item.sessionId === conversation.id && item.runId === runId,
      )
      .map((item) => ({
        id: item.id,
        kind: "approval",
        title: item.title,
        description: item.call.title ?? item.call.name,
        choices: [
          { id: "approve", title: "Approve once" },
          { id: "reject", title: "Reject" },
        ],
      }));
  }
  async respondApproval(raw: unknown, context: ServiceCallContext) {
    const value = target
      .extend({
        id: z.string().min(1).max(200),
        value: z.union([z.boolean(), z.string().max(40000), z.null()]),
      })
      .parse(raw);
    const { conversation, runId } = await this.owned(
      {
        sessionId: value.sessionId,
        ...(value.runId ? { runId: value.runId } : {}),
      },
      context,
    );
    const approval = this.ports
      .approvals()
      .list()
      .find(
        (item) =>
          item.id === value.id &&
          item.sessionId === conversation.id &&
          item.runId === runId,
      );
    if (!approval) return false;
    if (conversation.run?.runId !== runId)
      throw new Error("The submitted run has been replaced");
    if (
      ![true, false, "approve", "reject"].includes(
        value.value as boolean | string,
      )
    )
      throw new Error("Choose approve or reject");
    await this.ports
      .approvals()
      .resolve(approval.id, value.value === true || value.value === "approve");
    return true;
  }
}

export function conversationRunsSource(
  ports: ConversationRunsPorts,
): PluginSource {
  const bridge = new ConversationRunBridge(ports);
  const contracts = [
    CONVERSATION_RUNS_CONTRACT,
    CONVERSATION_INTERACTIONS_CONTRACT,
  ];
  const operations = [
    ["options", "start", "snapshot", "stop"],
    ["list", "respond"],
  ];
  return {
    manifest: {
      apiVersion: 1,
      id: OWNER,
      name: "Conversation Runs",
      version: "1.0.0",
      main: "embedded",
      activationScope: "global",
      category: "system",
      description:
        "Submit external conversation inputs and relay owner-bound run interactions",
      permissions: [RUN_EXECUTE, RUN_OBSERVE, RUN_RESPOND, "pal.runs.interact"],
      contributions: ["permissions"],
      consumes: {
        questions: {
          ...RUN_QUESTIONS_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
      },
      provides: Object.fromEntries(
        contracts.map((contract, index) => [
          `${OWNER}.${index ? "interactions" : "runs"}`,
          contract,
        ]),
      ),
      declarations: {
        consumes: {
          access: [
            {
              id: "pal.interaction.questions.list",
              reason: "Read questions for a run submitted by this plugin",
              optional: true,
            },
            {
              id: "pal.interaction.questions.respond",
              reason: "Relay a user's answer to a pending question",
              optional: true,
            },
          ],
        },
        provides: {
          permissions,
          access: [
            {
              id: RUN_EXECUTE,
              ...describeAccess(GROUP, [
                "Run conversations",
                "Submit messages and attachments and stop runs submitted by this plugin",
                "执行会话运行",
                "提交消息与附件，并停止本插件发起的运行",
              ]),
              effect: "execute",
              effects: ["execute", "write"],
              scope: "project",
              target: { kind: "permission", id: RUN_EXECUTE },
            },
            {
              id: RUN_OBSERVE,
              ...describeAccess(GROUP, [
                "Read submitted runs",
                "Read available run options and results from runs submitted by this plugin",
                "读取已提交运行",
                "读取可用运行选项以及本插件提交的运行结果",
              ]),
              effect: "read",
              scope: "project",
              target: { kind: "permission", id: RUN_OBSERVE },
            },
            {
              id: RUN_RESPOND,
              ...describeAccess(GROUP, [
                "Respond to run interactions",
                "Read and answer questions and approval requests in this plugin's submitted runs",
                "回应运行交互",
                "读取并回答本插件提交运行中的问题与审批请求",
              ]),
              effect: "write",
              effects: ["read", "write"],
              scope: "project",
              target: { kind: "permission", id: RUN_RESPOND },
            },
            ...contracts.flatMap((contract, index) =>
              operations[index]!.map((operation) => ({
                id: `${OWNER}.${index ? "interactions" : "runs"}.${operation}`,
                ...describeAccess(GROUP, descriptions[operation]!),
                effect:
                  operation === "respond"
                    ? ("write" as const)
                    : ["start", "stop"].includes(operation)
                      ? ("execute" as const)
                      : ("read" as const),
                ...(operation === "start"
                  ? { effects: ["execute", "write"] as const }
                  : {}),
                scope: "conversation" as const,
                target: {
                  kind: "service-method" as const,
                  contract: contract.contract,
                  operation,
                },
              })),
            ),
          ],
        },
      },
    },
    async load() {
      return {
        deactivate: () => bridge.close(),
        async activate(activation) {
          await bridge.initialize();
          const method = (
            permission: string,
            call: PluginServiceMethod["call"],
          ): PluginServiceMethod => ({
            requiredPermissions: [permission],
            timeoutMs: 120000,
            call,
          });
          return {
            permissions,
            services: {
              [`${OWNER}.runs`]: {
                ...CONVERSATION_RUNS_CONTRACT,
                methods: {
                  options: method(RUN_OBSERVE, (_input, context) =>
                    bridge.options(context),
                  ),
                  start: method(RUN_EXECUTE, (input, context) =>
                    bridge.submit(input, context),
                  ),
                  snapshot: method(RUN_OBSERVE, (input, context) =>
                    bridge.snapshot(input, context),
                  ),
                  stop: method(RUN_EXECUTE, (input, context) =>
                    bridge.stop(input, context),
                  ),
                },
              },
              [`${OWNER}.interactions`]: {
                ...CONVERSATION_INTERACTIONS_CONTRACT,
                methods: {
                  list: method(RUN_RESPOND, async (input, context) => {
                    const { conversation, runId } = await bridge.owned(
                      input,
                      context,
                    );
                    const approvals = await bridge.approvals(input, context);
                    if (conversation.run?.runId !== runId) return [];
                    const questions = activation.services?.questions;
                    const items = questions
                      ? ((await questions.call(
                          "list",
                          { sessionId: conversation.id, runId },
                          {
                            projectId: context.projectId!,
                            sessionId: conversation.id,
                            signal: context.signal,
                          },
                        )) as ConversationRunInteraction[])
                      : [];
                    return [...approvals, ...items];
                  }),
                  respond: method(RUN_RESPOND, async (input, context) => {
                    const value = target
                      .extend({
                        id: z.string().min(1).max(200),
                        value: z.union([
                          z.boolean(),
                          z.string().max(40000),
                          z.null(),
                        ]),
                      })
                      .strict()
                      .parse(input);
                    if (await bridge.respondApproval(value, context)) return;
                    const { conversation, runId } = await bridge.owned(
                      {
                        sessionId: value.sessionId,
                        ...(value.runId ? { runId: value.runId } : {}),
                      },
                      context,
                    );
                    if (conversation.run?.runId !== runId)
                      throw new Error("The submitted run has been replaced");
                    const questions = activation.services?.questions;
                    if (!questions)
                      throw new Error("Interaction provider unavailable");
                    await questions.call(
                      "respond",
                      { ...value, runId },
                      {
                        projectId: context.projectId!,
                        sessionId: conversation.id,
                        signal: context.signal,
                      },
                    );
                  }),
                },
              },
            },
          };
        },
      };
    },
  };
}
